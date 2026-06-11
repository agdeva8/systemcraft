import asyncio
import logging
import os
import time
from collections import deque
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel

import metrics as m
from rate_limiter import (
    RATE_LIMITER,
    BACKEND_LATENCY_MS,
    check_rate_limit,
    get_redis_info,
)

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

LOG_BUFFER = deque(maxlen=500)


class BufferHandler(logging.Handler):
    def emit(self, record):
        LOG_BUFFER.append({
            "ts": record.created,
            "t": self.format(record),
            "level": record.levelname,
        })


class SuppressPollAccessLogs(logging.Filter):
    """Drop uvicorn.access records for polled endpoints."""
    _POLLED = {"/health", "/metrics", "/logs", "/recent-requests"}

    def filter(self, record):
        msg = record.getMessage()
        for path in self._POLLED:
            if f"GET {path} " in msg or f"GET {path}?" in msg:
                return False
        return True


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("rate_limiting")
log.setLevel(logging.DEBUG)

logging.getLogger("uvicorn.access").addFilter(SuppressPollAccessLogs())

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter(
    "%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"
))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")

# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class ProcessBody(BaseModel):
    client_id: str = "default"
    payload: str = ""


# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== API Gateway starting ===")
    log.info("  RATE_LIMITER=%s  BACKEND_LATENCY_MS=%d  REDIS_URL=%s",
             RATE_LIMITER, BACKEND_LATENCY_MS, REDIS_URL)

    # Verify Redis connectivity if rate limiter uses it
    if RATE_LIMITER in ("token_bucket", "sliding_window"):
        import redis as redis_lib
        max_retries = 30
        for attempt in range(max_retries):
            try:
                r = redis_lib.Redis.from_url(REDIS_URL)
                r.ping()
                log.info("Redis reachable at %s (attempt %d)", REDIS_URL, attempt + 1)
                break
            except Exception:
                if attempt < max_retries - 1:
                    log.info("Waiting for Redis... attempt %d/%d", attempt + 1, max_retries)
                    await asyncio.sleep(2)
                else:
                    log.warning("Redis not reachable after %d attempts — rate limiter will fail open", max_retries)

    log.info("=== Ready to serve ===")
    yield
    log.info("Shutting down API Gateway")


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    t0 = time.time()
    method = request.method
    path = request.url.path
    qs = request.url.query

    # Skip internal endpoints
    if path in ("/health", "/metrics", "/logs", "/recent-requests"):
        return await call_next(request)

    # Read request body
    req_body_bytes = await request.body()
    req_headers = dict(request.headers)
    req_headers_clean = {
        k: v for k, v in req_headers.items()
        if k.lower() not in ("authorization", "cookie", "set-cookie")
    }

    try:
        response = await call_next(request)
    except Exception as exc:
        elapsed = time.time() - t0
        if m.request_count % (LOG_SAMPLE_RATE * 10) == 0:
            log.info(
                "=== INGRESS === %s %s%s  headers=%s  body=%s",
                method, path, f"?{qs[:100]}" if qs else "",
                req_headers_clean,
                req_body_bytes.decode("utf-8", errors="replace")[:300],
            )
            log.info("=== EGRESS === 500  %.0fms  err=%s", elapsed * 1000, str(exc)[:200])
        raise

    elapsed = time.time() - t0

    # Egress: consume response body so we can log it
    resp_chunks = []
    async for chunk in response.body_iterator:
        resp_chunks.append(chunk)
    resp_body = b"".join(resp_chunks)
    resp_headers = dict(response.headers)

    if m.request_count % (LOG_SAMPLE_RATE * 10) == 0:
        req_body_str = req_body_bytes.decode("utf-8", errors="replace")[:200]
        resp_body_str = resp_body.decode("utf-8", errors="replace")[:300]
        log.info(
            "=== INGRESS === %s %s%s  headers=%s  body=%s",
            method, path, f"?{qs[:100]}" if qs else "",
            req_headers_clean,
            req_body_str or "(empty)",
        )
        log.info(
            "=== EGRESS === %d  %.1fms  body=%s",
            response.status_code, elapsed * 1000,
            resp_body_str or "(empty)",
        )

    # Reconstruct response
    from starlette.responses import Response
    return Response(
        content=resp_body,
        status_code=response.status_code,
        headers=dict(response.headers),
        media_type=response.media_type,
    )


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/")
def root():
    """Root endpoint returns gateway status."""
    redis_ok = False
    if RATE_LIMITER != "noop":
        try:
            from rate_limiter import _get_redis
            _get_redis().ping()
            redis_ok = True
        except Exception:
            pass

    return {
        "service": "api-gateway",
        "rate_limiter": RATE_LIMITER,
        "redis_connected": redis_ok,
        "requests_total": m.request_count,
        "requests_allowed": m.request_allowed,
        "requests_denied": m.request_denied,
        "backend_latency_ms": BACKEND_LATENCY_MS,
    }


@app.post("/process")
async def process_request(body: ProcessBody = None):
    """Process an API request through the rate limiter then simulated backend.

    If no body provided, uses client_id="default".
    The rate limiter check is synchronous (fast Redis ops).
    If allowed, simulates backend work with BACKEND_LATENCY_MS sleep.
    If denied, returns 429 immediately (no backend work).
    """
    t0 = time.time()
    client_id = body.client_id if body else "default"

    # ── Rate limit check ──────────────────────────────────────────────────
    result = check_rate_limit(client_id)

    if not result.allowed:
        elapsed = time.time() - t0
        m.record_request(elapsed, allowed=False, denied=True, error=False)

        if m.request_count % (LOG_SAMPLE_RATE * 100) == 0:
            log.warning(
                "RATE LIMITED  client=%s  type=%s  limit=%d  remaining=%d  %.1fms",
                client_id, result.limit_type, result.limit, result.remaining, elapsed * 1000,
            )

        return JSONResponse(
            status_code=429,
            content={
                "status": "rate_limited",
                "client_id": client_id,
                "rate_limit": result.asdict(),
                "latency_ms": round(elapsed * 1000, 2),
            },
        )

    # ── Simulated backend work ────────────────────────────────────────────
    #
    # In state0_baseline (noop limiter), ALL requests reach the backend.
    # With BACKEND_LATENCY_MS=100 and many concurrent requests, the
    # async event loop + threadpool get saturated → high p99 latency,
    # timeouts, errors. This is the "backend overload" failure mode.
    #
    # The backend work is offloaded to the default threadpool executor
    # via run_in_executor so it does NOT block the event loop — but the
    # threadpool has finite threads (~40 by default in Python 3.11+).
    # At high concurrency, threads are exhausted and requests queue up.
    try:
        loop = asyncio.get_running_loop()

        # Use a timeout for the backend work to simulate backend overloading
        backend_timeout = max(5.0, BACKEND_LATENCY_MS / 1000.0 * 3)

        await asyncio.wait_for(
            loop.run_in_executor(None, _simulate_backend_work),
            timeout=backend_timeout,
        )
    except asyncio.TimeoutError:
        elapsed = time.time() - t0
        m.record_backend_timeout()
        log.error("BACKEND TIMEOUT client=%s  %.0fms", client_id, elapsed * 1000)
        raise HTTPException(status_code=503, detail="backend timeout")

    elapsed = time.time() - t0
    m.record_request(elapsed, allowed=True, denied=False, error=False)

    # Periodic summary log
    if m.request_count % 500 == 0:
        log.info(
            "req #%d  avg=%.1fms  p99=%.1fms  allowed=%d  denied=%d  errs=%d  rps=%.1f",
            m.request_count, m.avg_latency() * 1000, m.p99_latency() * 1000,
            m.request_allowed, m.request_denied, m.request_errors, m.current_rps(),
        )

    return {
        "status": "processed",
        "client_id": client_id,
        "rate_limit": result.asdict(),
        "latency_ms": round(elapsed * 1000, 2),
    }


def _simulate_backend_work():
    """Simulate backend processing — intentionally slow.

    In state0_baseline (no rate limiting), this delay causes backend
    overload under high concurrency. The thread pool saturates and
    request latency skyrockets — exactly the failure mode students
    diagnose and fix by adding rate limiting in state1.
    """
    if BACKEND_LATENCY_MS > 0:
        time.sleep(BACKEND_LATENCY_MS / 1000.0)


@app.get("/health")
def health():
    """Health check with rate limiter + Redis stats."""
    redis_info = {}
    if RATE_LIMITER != "noop":
        redis_info = get_redis_info()

    return {
        "status": "ok",
        "rate_limiter": RATE_LIMITER,
        "backend_latency_ms": BACKEND_LATENCY_MS,
        "requests_total": m.request_count,
        "requests_allowed": m.request_allowed,
        "requests_denied": m.request_denied,
        "requests_errors": m.request_errors,
        "backend_timeouts": m.backend_timeouts,
        "avg_latency_ms": round(m.avg_latency() * 1000, 2),
        "p99_latency_ms": round(m.p99_latency() * 1000, 2),
        "current_rps": round(m.current_rps(), 1),
        "deny_rate_pct": round(m.deny_rate_pct(), 1),
        "redis": redis_info,
    }


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    """Prometheus-style metrics endpoint.

    Backend collector reads these metric names:
      http_requests_total
      http_request_errors_total
      http_request_latency_seconds
      rate_limited_429_total
      backend_timeout_total
      process_cpu_seconds_total
    """
    redis_info = {}
    if RATE_LIMITER != "noop":
        redis_info = get_redis_info()

    lines = [
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"http_request_latency_seconds {m.avg_latency():.4f}",
        f"rate_limited_429_total {m.rate_limited_429}",
        f"backend_timeout_total {m.backend_timeouts}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
        f"current_requests_per_second {m.current_rps():.2f}",
        f"redis_memory_used_mb {redis_info.get('memory_used_mb', 0):.2f}",
        f"redis_commands_per_sec {redis_info.get('commands_per_sec', 0)}",
        f"redis_connected_clients {redis_info.get('connected_clients', 0)}",
    ]

    return "\n".join(lines) + "\n"


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    """Return recent log entries for the debug panel."""
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


@app.get("/recent-requests")
def recent_requests():
    """Return recent request outcomes for the debug panel."""
    return {"requests": list(m.recent_requests)}


@app.get("/rate-limiter-info")
def rate_limiter_info():
    """Return configuration details about the current rate limiter."""
    from rate_limiter import (
        TOKEN_BUCKET_SIZE,
        TOKEN_BUCKET_WINDOW_S,
        SLIDING_WINDOW_SIZE,
        SLIDING_WINDOW_MS,
    )
    return {
        "type": RATE_LIMITER,
        "backend_latency_ms": BACKEND_LATENCY_MS,
        "token_bucket": {
            "size": TOKEN_BUCKET_SIZE,
            "window_s": TOKEN_BUCKET_WINDOW_S,
        },
        "sliding_window": {
            "size": SLIDING_WINDOW_SIZE,
            "window_ms": SLIDING_WINDOW_MS,
        },
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
