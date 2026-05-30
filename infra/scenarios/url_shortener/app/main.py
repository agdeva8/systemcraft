import asyncio
import logging
import os
import random
import string
import time
from collections import deque
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

import db
import metrics as m
from integrations.cache import get_cached_url, set_cached_url, get_cache_stats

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


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("urlshortener")
log.setLevel(logging.DEBUG)

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

REDIS_URL = os.getenv("REDIS_URL", "")
HOT_KEY = os.getenv("HOT_KEY", "")

# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== URL Shortener starting ===")
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])
    log.info("  REDIS_URL=%s  HOT_KEY=%s", REDIS_URL or "(disabled)", HOT_KEY or "(none)")

    async def _init_pool():
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, db.init_pool)
        if REDIS_URL:
            if HOT_KEY:
                from backends.redis_cache import preseed_hot_key
                preseed_hot_key(HOT_KEY, "https://viral-content.example.com/trending")
            cache_ttl = int(os.getenv("CACHE_TTL", "300"))
            log.info("  Cache: REDIS active (TTL=%ds)", cache_ttl)
        else:
            log.info("  Cache: passthrough (no REDIS_URL)")
        log.info("=== Ready to serve ===")

    init_task = asyncio.create_task(_init_pool())
    yield
    init_task.cancel()
    try:
        await init_task
    except asyncio.CancelledError:
        pass
    log.info("Shutting down — closing pool")
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    """Capture full request/response at sample rate and log ingress + egress."""
    t0 = time.time()
    method = request.method
    path = request.url.path
    qs = request.url.query

    # Skip internal endpoints
    if path in ("/health", "/metrics", "/logs"):
        return await call_next(request)

    # Ingress: read request body (FastAPI buffers it)
    req_body_bytes = await request.body()
    req_headers = dict(request.headers)
    # Filter out cookie/auth for brevity in the log line
    req_headers_clean = {k: v for k, v in req_headers.items()
                         if k.lower() not in ("authorization", "cookie", "set-cookie")}

    try:
        response = await call_next(request)
    except Exception as exc:
        elapsed = time.time() - t0
        if m.request_count % LOG_SAMPLE_RATE == 0:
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

    if m.request_count % LOG_SAMPLE_RATE == 0:
        req_body_str = req_body_bytes.decode("utf-8", errors="replace")[:300]
        resp_body_str = resp_body.decode("utf-8", errors="replace")[:500]
        log.info(
            "=== INGRESS === %s %s%s  headers=%s  body=%s",
            method, path, f"?{qs[:100]}" if qs else "",
            req_headers_clean,
            req_body_str or "(empty)",
        )
        log.info(
            "=== EGRESS === %d  %.1fms  %dB  headers=%s  body=%s",
            response.status_code, elapsed * 1000, len(resp_body),
            resp_headers,
            resp_body_str or "(empty)",
        )

    # Reconstruct response (body_iterator was consumed)
    from starlette.responses import Response
    return Response(
        content=resp_body,
        status_code=response.status_code,
        headers=dict(response.headers),
        media_type=response.media_type,
    )


class ShortenBody(BaseModel):
    url: str


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/health")
def health():
    if db.pool is None:
        return {"status": "starting", "pool_used": 0, "pool_size": db.DB_POOL_SIZE}
    pool_stats = db.get_pool_stats()
    resp = {
        "status": "ok",
        "pool_size": db.DB_POOL_SIZE,
        "pool_min": db.DB_MIN_POOL_SIZE,
        "pool_used": pool_stats["used"],
    }
    if REDIS_URL:
        stats = get_cache_stats()
        resp["cache_hit_ratio"] = round(stats["hit_ratio"] * 100, 1)
        resp["cache_ttl"] = int(os.getenv("CACHE_TTL", "300"))
    if HOT_KEY:
        resp["hot_key"] = HOT_KEY
        resp["hot_key_requests"] = m.hot_key_count
        resp["hot_key_pct"] = round(m.hot_key_count / max(m.request_count, 1) * 100, 1)
    return resp


@app.get("/r/{short_code}")
def redirect(short_code: str):
    m.request_count += 1
    t0 = time.time()

    if HOT_KEY and short_code == HOT_KEY:
        m.record_hot_key()

    cached = get_cached_url(short_code)
    if cached is not None:
        elapsed = time.time() - t0
        m.latency_sum += elapsed
        m.latency_count += 1
        if m.request_count % LOG_SAMPLE_RATE == 0:
            log.info("GET /r/%s  cache=HIT  %.1fms", short_code, elapsed * 1000)
        return {"long_url": cached, "short_code": short_code, "cache": "hit"}

    conn = None
    pool_used_at_start = db.get_pool_stats()["used"]
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        cur.execute("SELECT long_url FROM urls WHERE short_code = %s", (short_code,))
        row = cur.fetchone()
        cur.close()
        if not row:
            log.warning("GET /r/%s  404 not found", short_code)
            raise HTTPException(status_code=404, detail="not found")
        set_cached_url(short_code, row[0])
        elapsed = time.time() - t0
        cache_label = "miss" if REDIS_URL else "none"
        if elapsed > 0.1:
            log.warning("SLOW GET /r/%s  %.0fms  pool=%d/%d  cache=%s",
                        short_code, elapsed * 1000, pool_used_at_start, db.DB_POOL_SIZE, cache_label)
        elif m.request_count % LOG_SAMPLE_RATE == 0:
            log.info("GET /r/%s  %.1fms  pool=%d/%d  cache=%s",
                     short_code, elapsed * 1000, pool_used_at_start, db.DB_POOL_SIZE, cache_label)
        if m.request_count % 200 == 0:
            stats = get_cache_stats()
            log.info("req #%d  avg=%.1fms  hits=%d  misses=%d  errs=%d  pool=%d/%d",
                     m.request_count, m.avg_latency() * 1000, stats["hits"], stats["misses"],
                     m.request_errors, db.get_pool_stats()["used"], db.DB_POOL_SIZE)
        return {"long_url": row[0], "short_code": short_code, "cache": cache_label}
    except HTTPException:
        raise
    except Exception as e:
        m.request_errors += 1
        pool_used = db.get_pool_stats()["used"]
        log.error("GET /r/%s  FAILED: %s  pool=%d/%d", short_code, e, pool_used, db.DB_POOL_SIZE)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        elapsed = time.time() - t0
        m.latency_sum += elapsed
        m.latency_count += 1
        if conn:
            db.pool.putconn(conn)


@app.post("/shorten")
def shorten(body: ShortenBody):
    short_code = "".join(random.choices(string.ascii_lowercase + string.digits, k=6))
    conn = None
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO urls (short_code, long_url) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (short_code, body.url),
        )
        conn.commit()
        cur.close()
        log.info("POST /shorten  code=%s  url=%.60s", short_code, body.url)
        return {"short_code": short_code, "short_url": f"http://localhost:8080/r/{short_code}"}
    except Exception as e:
        log.error("POST /shorten  FAILED: %s", e)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            db.pool.putconn(conn)


def _query_pg_stat() -> tuple[int, int]:
    """Return (active, waiting) counts from pg_stat_activity. Raises on pool exhaustion."""
    conn = db.pool.getconn()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT count(*) FROM pg_stat_activity WHERE state='active' AND pid != pg_backend_pid()"
        )
        active = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'")
        waiting = cur.fetchone()[0]
        cur.close()
        return active, waiting
    finally:
        db.pool.putconn(conn)


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    pool_stats = db.get_pool_stats()
    pool_used = pool_stats["used"]

    db_active = 0
    db_waiting = 0
    try:
        db_active, db_waiting = await asyncio.wait_for(
            asyncio.to_thread(_query_pg_stat), timeout=1.0
        )
    except Exception:
        pass

    lines = [
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"http_request_latency_seconds {m.avg_latency():.4f}",
        f"db_pool_connections_used {pool_used}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_connections_active {db_active}",
        f"db_connections_waiting {db_waiting}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
    ]

    if REDIS_URL:
        stats = get_cache_stats()
        cache_ttl = int(os.getenv("CACHE_TTL", "300"))
        lines.extend([
            f"cache_hit_ratio {stats['hit_ratio']:.4f}",
            f"cache_ttl_seconds {cache_ttl}",
            f"redis_memory_used_mb {stats['memory_mb']:.2f}",
        ])
        if stats.get("server_hit_ratio") is not None:
            lines.append(f"redis_hit_ratio_server {stats['server_hit_ratio']:.4f}")
        if HOT_KEY:
            from backends.redis_cache import get_redis_cpu
            lines.extend([
                f"hot_key_requests_total {m.hot_key_count}",
                f"redis_cpu_sys {get_redis_cpu():.4f}",
            ])

    return "\n".join(lines) + "\n"


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
