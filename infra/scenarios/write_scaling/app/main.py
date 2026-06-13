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

    # Postgres pool — only the sync/async modes use Postgres. The lsm mode
    # writes to a real Cassandra node and has no Postgres at all.
    init_task = None
    if WRITE_MODE in ("sync", "async"):
        async def _init_pool():
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(None, db.init_pool)
        init_task = asyncio.create_task(_init_pool())

    # Start Redis queue worker in async mode (drains to Postgres)
    if WRITE_MODE == "async":
        import redis_queue
        redis_queue.start_worker()
        log.info("  Redis queue worker started (sink=postgres)")

    # lsm mode: connect to the real Cassandra node + drain the queue into it
    if WRITE_MODE == "lsm":
        import cassandra_backend
        import redis_queue
        cassandra_backend.connect()
        redis_queue.start_worker(write_batch_fn=cassandra_backend.write_paste_batch)
        log.info("  Cassandra connect started + queue worker (sink=cassandra)")

    log.info("=== Ready to serve ===")
    yield

    if init_task is not None:
        init_task.cancel()
        try:
            await init_task
        except asyncio.CancelledError:
            pass

    log.info("Shutting down")
    if WRITE_MODE in ("async", "lsm"):
        import redis_queue
        redis_queue.stop_worker()
    if WRITE_MODE == "lsm":
        import cassandra_backend
        cassandra_backend.close()
    if WRITE_MODE in ("sync", "async"):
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
    # lsm mode has no Postgres — readiness is driven by Cassandra, but the
    # process is healthy immediately so Fly's health check passes during the
    # ~60-90s Cassandra warmup.
    if WRITE_MODE != "lsm" and db.pool is None:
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
        import redis_queue
        lsm_stats = cassandra_backend.get_stats()
        resp["cassandra_connected"] = lsm_stats["connected"]
        resp["lsm_compaction_count"] = lsm_stats["compaction_count"]
        resp["lsm_compacting"] = lsm_stats["compacting"]
        resp["lsm_write_count"] = lsm_stats["write_count"]
        resp["queue_depth"] = redis_queue.get_queue_depth()

    return resp


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    """Prometheus-style metrics endpoint."""
    if WRITE_MODE == "lsm":
        # No Postgres in lsm mode — row count comes from the Cassandra write counter.
        import cassandra_backend
        pool_stats = {"used": 0, "size": 0}
        paste_count = cassandra_backend.get_stats()["write_count"]
    else:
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
        import redis_queue
        lsm_stats = cassandra_backend.get_stats()
        lines.extend([
            f"lsm_compaction_count_total {lsm_stats['compaction_count']}",
            f"lsm_compacting {1 if lsm_stats['compacting'] else 0}",
            f"lsm_compaction_progress_pct {lsm_stats['compaction_progress_pct']}",
            f"lsm_write_count_total {lsm_stats['write_count']}",
            f"cassandra_connected {1 if lsm_stats['connected'] else 0}",
            f"queue_depth {redis_queue.get_queue_depth()}",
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
            # Real Cassandra (LSM) store. Writes are enqueued to Redis and
            # drained into Cassandra by the worker — the queue from state1
            # carries over. User-facing p99 stays low; LSM compaction shows up
            # as queue backpressure + read p99 spikes during compaction storms.
            import redis_queue
            if not redis_queue.get_redis():
                raise HTTPException(status_code=500, detail="Redis not available")

            try:
                redis_queue.enqueue_paste(paste_id, title, content)
            except Exception as e:
                m.record_request(time.time() - t0, error=True)
                raise HTTPException(status_code=500, detail=f"Queue error: {e}")

            m.record_lsm_write()
            elapsed = time.time() - t0
            m.record_request(elapsed)

            if m.request_count % LOG_SAMPLE_RATE == 0:
                log.info("POST /paste  pid=%s  %.1fms  mode=lsm  queue_depth=%d",
                         paste_id, elapsed * 1000, redis_queue.get_queue_depth())

            return {
                "paste_id": paste_id,
                "title": title,
                "write_mode": "lsm",
                "queued": True,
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
    if WRITE_MODE == "lsm":
        import cassandra_backend
        paste = cassandra_backend.get_paste(paste_id)
    else:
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
    if WRITE_MODE == "lsm":
        # Cassandra pastes table is keyed by paste_id with no time-ordered
        # clustering — a "recent" listing isn't a cheap query, so it's omitted.
        pastes = []
    else:
        pastes = db.get_recent_pastes(limit)
    elapsed = time.time() - t0
    m.record_request(elapsed)
    return {"pastes": pastes, "count": len(pastes)}


@app.get("/internals/lsm")
def lsm_internals():
    """Lightweight live LSM counters (CQL system views). The rich pipeline view
    (memtable bytes, SSTable counts, per-table compaction stats) is served by
    the backend via nodetool — see /api/session/{id}/internals/cassandra."""
    if WRITE_MODE != "lsm":
        return {"enabled": False}

    import cassandra_backend
    import redis_queue
    stats = cassandra_backend.get_stats()
    return {
        "enabled": True,
        "connected": stats["connected"],
        "write_count": stats["write_count"],
        "compaction_count": stats["compaction_count"],
        "compacting": stats["compacting"],
        "compaction_progress_pct": stats["compaction_progress_pct"],
        "queue_depth": redis_queue.get_queue_depth(),
        "compaction_strategy": "SizeTieredCompactionStrategy",
        "compaction_min_threshold": int(os.getenv("CAS_COMPACTION_MIN_THRESHOLD", "2")),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
