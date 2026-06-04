"""Pastebin — SystemCraft write_scaling scenario application.

Three write modes, selected via WRITE_MODE env var:
  - sync:      Synchronous Postgres INSERT (state0_baseline)
  - async:     Redis queue → batch worker → Postgres (state1_async_queue)
  - lsm:       Simulated LSM-tree write path with compaction I/O spikes (state2_lsm_compaction)
"""

import asyncio
import logging
import os
import time
import uuid
from collections import deque
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

import db
import metrics as m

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
log = logging.getLogger("pastebin")
log.setLevel(logging.DEBUG)

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
WRITE_MODE = os.getenv("WRITE_MODE", "sync")  # "sync" | "async" | "lsm"
REDIS_URL = os.getenv("REDIS_URL", "")
ENABLE_LSM = os.getenv("ENABLE_LSM", "false").lower() == "true"

# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Pastebin starting (write_mode=%s) ===", WRITE_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])
    log.info("  REDIS_URL=%s", REDIS_URL or "(disabled)")
    log.info("  ENABLE_LSM=%s", ENABLE_LSM)

    # Init PG pool
    async def _init_pool():
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, db.init_pool)

    init_task = asyncio.create_task(_init_pool())

    # Start Redis queue worker in async mode
    if WRITE_MODE == "async":
        import redis_queue
        redis_queue.start_worker()
        log.info("  Redis queue worker started")

    # Start LSM compaction simulation thread
    if WRITE_MODE == "lsm":
        import cassandra_backend
        cassandra_backend.start_compaction_thread()
        log.info("  LSM compaction simulation started")

    log.info("=== Ready to serve ===")
    yield

    init_task.cancel()
    try:
        await init_task
    except asyncio.CancelledError:
        pass

    log.info("Shutting down — closing pool")
    if WRITE_MODE == "async":
        import redis_queue
        redis_queue.stop_worker()
    if WRITE_MODE == "lsm":
        import cassandra_backend
        cassandra_backend.stop_compaction_thread()
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    t0 = time.time()
    method = request.method
    path = request.url.path
    qs = request.url.query

    if path in ("/health", "/metrics", "/logs"):
        return await call_next(request)

    req_body_bytes = await request.body()
    req_headers = dict(request.headers)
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

    from starlette.responses import Response
    return Response(
        content=resp_body,
        status_code=response.status_code,
        headers=dict(response.headers),
        media_type=response.media_type,
    )


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------
class CreatePasteBody(BaseModel):
    content: str
    title: str = ""


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/health")
def health():
    """Health check with connection pool and write mode status."""
    if db.pool is None:
        return {"status": "starting", "pool_used": 0, "pool_size": db.DB_POOL_SIZE}

    pool_stats = db.get_pool_stats()
    resp = {
        "status": "ok",
        "write_mode": WRITE_MODE,
        "pool_size": db.DB_POOL_SIZE,
        "pool_used": pool_stats["used"],
        "requests_total": m.request_count,
        "errors_total": m.request_errors,
        "writes_total": m.writes_total,
    }

    if WRITE_MODE == "async":
        import redis_queue
        worker_stats = redis_queue.get_worker_stats()
        resp["queue_depth"] = worker_stats["queue_depth"]
        resp["batches_processed"] = worker_stats["batches_processed"]
        resp["items_processed"] = worker_stats["items_processed"]

    if WRITE_MODE == "lsm":
        import cassandra_backend
        lsm_stats = cassandra_backend.get_stats()
        resp["lsm_memtable_size"] = lsm_stats["memtable_size"]
        resp["lsm_sstable_count"] = lsm_stats["sstable_count"]
        resp["lsm_compaction_count"] = lsm_stats["compaction_count"]
        resp["lsm_compacting"] = lsm_stats["compacting"]
        resp["lsm_last_compaction_ms"] = lsm_stats["last_compaction_latency_ms"]

    return resp


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    """Prometheus-style metrics endpoint."""
    pool_stats = db.get_pool_stats()
    paste_count = db.get_paste_count()

    lines = [
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"http_request_latency_seconds {m.p99_latency():.4f}",
        f"http_request_latency_avg_seconds {m.avg_latency():.4f}",
        f"http_request_latency_p95_seconds {m.p95_latency():.4f}",
        f"db_pool_connections_used {pool_stats['used']}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_connections_active {pool_stats['used']}",
        f"db_connections_waiting {db.get_waiting_count()}",
        f"db_rows_total {paste_count}",
        f"writes_total {m.writes_total}",
        f"writes_sync_total {m.writes_sync}",
        f"writes_async_queued_total {m.writes_async_queued}",
        f"writes_lsm_total {m.writes_lsm}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
    ]

    if WRITE_MODE == "async":
        import redis_queue
        worker_stats = redis_queue.get_worker_stats()
        queue_depth = worker_stats["queue_depth"]
        lines.extend([
            f"queue_depth {queue_depth}",
            f"queue_batches_processed_total {worker_stats['batches_processed']}",
            f"queue_items_processed_total {worker_stats['items_processed']}",
            f"avg_queue_depth {m.avg_queue_depth():.2f}",
        ])

    if WRITE_MODE == "lsm":
        import cassandra_backend
        lsm_stats = cassandra_backend.get_stats()
        lines.extend([
            f"lsm_memtable_size {lsm_stats['memtable_size']}",
            f"lsm_sstable_count {lsm_stats['sstable_count']}",
            f"lsm_compaction_count_total {lsm_stats['compaction_count']}",
            f"lsm_flush_count_total {lsm_stats['flush_count']}",
            f"lsm_last_compaction_latency_ms {lsm_stats['last_compaction_latency_ms']}",
        ])

    return "\n".join(lines) + "\n"


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    """Retrieve buffered application logs."""
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


@app.post("/paste")
async def create_paste(body: CreatePasteBody):
    """Create a new paste.

    Write path depends on WRITE_MODE:
    - sync:  direct Postgres INSERT (connection held → pool exhaustion risk)
    - async: push to Redis queue, return immediately
    - lsm:   LSM-tree simulated write path with compaction I/O spikes
    """
    t0 = time.time()
    paste_id = uuid.uuid4().hex[:12]
    title = body.title or "Untitled"
    content = body.content

    if not content:
        raise HTTPException(status_code=400, detail="content is required")

    try:
        if WRITE_MODE == "sync":
            # Synchronous Postgres write — connection held for entire write
            loop = asyncio.get_running_loop()
            try:
                await asyncio.wait_for(
                    loop.run_in_executor(None, db.insert_paste_sync, paste_id, content, title),
                    timeout=10.0,
                )
            except asyncio.TimeoutError:
                m.record_request(time.time() - t0, error=True)
                log.error("POST /paste timeout — pool exhausted (mode=sync)")
                raise HTTPException(status_code=503, detail="DB pool exhausted — try async mode")

            m.record_sync_write()
            elapsed = time.time() - t0
            m.record_request(elapsed)

            if elapsed > 0.5:
                log.warning("SLOW POST /paste  pid=%s  %.0fms  pool=%d/%d  mode=sync",
                            paste_id, elapsed * 1000,
                            db.get_pool_stats()["used"], db.DB_POOL_SIZE)
            elif m.request_count % LOG_SAMPLE_RATE == 0:
                log.info("POST /paste  pid=%s  %.1fms  mode=sync", paste_id, elapsed * 1000)

            return {
                "paste_id": paste_id,
                "title": title,
                "write_mode": "sync",
                "elapsed_ms": round(elapsed * 1000, 2),
            }

        elif WRITE_MODE == "async":
            # Async: push to Redis queue, return immediately
            import redis_queue
            if not redis_queue.get_redis():
                raise HTTPException(status_code=500, detail="Redis not available")

            try:
                success = redis_queue.enqueue_paste(paste_id, title, content)
            except Exception as e:
                m.record_request(time.time() - t0, error=True)
                raise HTTPException(status_code=500, detail=f"Queue error: {e}")

            m.record_async_write()
            elapsed = time.time() - t0
            m.record_request(elapsed)

            if m.request_count % LOG_SAMPLE_RATE == 0:
                log.info("POST /paste  pid=%s  %.1fms  mode=async  queue_depth=%d",
                         paste_id, elapsed * 1000, redis_queue.get_queue_depth())

            return {
                "paste_id": paste_id,
                "title": title,
                "write_mode": "async",
                "queued": True,
                "elapsed_ms": round(elapsed * 1000, 2),
            }

        elif WRITE_MODE == "lsm":
            # LSM-tree write path with compaction I/O spike simulation
            import cassandra_backend

            try:
                result = cassandra_backend.write_paste_with_lsm(paste_id, title, content)
            except Exception as e:
                m.record_request(time.time() - t0, error=True)
                raise HTTPException(status_code=500, detail=f"LSM write error: {e}")

            # Also persist to Postgres for read consistency
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, db.insert_paste_sync, paste_id, content, title)

            m.record_lsm_write()
            elapsed = time.time() - t0
            m.record_request(elapsed)

            if result.get("compacting"):
                log.warning("POST /paste  pid=%s  %.0fms  mode=lsm  COMPACTION SPIKE  compaction_delay=%.0fms",
                            paste_id, elapsed * 1000, result["compaction_delay_ms"])
            elif m.request_count % LOG_SAMPLE_RATE == 0:
                log.info("POST /paste  pid=%s  %.1fms  mode=lsm  lsm_time=%.1fms",
                         paste_id, elapsed * 1000, result["lsm_write_time_ms"])

            return {
                "paste_id": paste_id,
                "title": title,
                "write_mode": "lsm",
                "lsm_write_time_ms": result["lsm_write_time_ms"],
                "compaction_delay_ms": result["compaction_delay_ms"],
                "compacting": result["compacting"],
                "elapsed_ms": round(elapsed * 1000, 2),
            }

        else:
            raise HTTPException(status_code=500, detail=f"Unknown WRITE_MODE: {WRITE_MODE}")

    except HTTPException:
        raise
    except Exception as e:
        m.record_request(time.time() - t0, error=True)
        log.error("POST /paste  FAILED: %s", e)
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/paste/{paste_id}")
def get_paste(paste_id: str):
    """Read a paste by ID."""
    t0 = time.time()
    paste = db.get_paste(paste_id)
    if paste is None:
        m.record_request(time.time() - t0, error=False)
        raise HTTPException(status_code=404, detail="paste not found")

    elapsed = time.time() - t0
    m.record_request(elapsed)

    if m.request_count % LOG_SAMPLE_RATE == 0:
        log.info("GET /paste/%s  %.1fms", paste_id, elapsed * 1000)

    return paste


@app.get("/pastes/recent")
def recent_pastes(limit: int = 20):
    """Get recent public pastes."""
    t0 = time.time()
    pastes = db.get_recent_pastes(limit)
    elapsed = time.time() - t0
    m.record_request(elapsed)
    return {"pastes": pastes, "count": len(pastes)}


@app.get("/internals/lsm")
def lsm_internals():
    """Return current LSM tree state for the internals panel."""
    if WRITE_MODE != "lsm":
        return {"enabled": False}

    import cassandra_backend
    stats = cassandra_backend.get_stats()
    return {
        "enabled": True,
        "memtable_size": stats["memtable_size"],
        "sstable_count": stats["sstable_count"],
        "flush_count": stats["flush_count"],
        "compaction_count": stats["compaction_count"],
        "compacting": stats["compacting"],
        "last_compaction_latency_ms": stats["last_compaction_latency_ms"],
        "memtable_flush_size": int(os.getenv("CAS_MEMTABLE_FLUSH_SIZE", "1000")),
        "minor_compaction_interval": int(os.getenv("CAS_MINOR_COMPACTION_INTERVAL", "5000")),
        "major_compaction_interval": int(os.getenv("CAS_MAJOR_COMPACTION_INTERVAL", "20000")),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
