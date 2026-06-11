import asyncio
import json
import logging
import os
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

import db
import es_client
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


class SuppressPollAccessLogs(logging.Filter):
    _POLLED = {"/health", "/metrics", "/logs", "/es-stats"}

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
log = logging.getLogger("search")
log.setLevel(logging.DEBUG)
logging.getLogger("uvicorn.access").addFilter(SuppressPollAccessLogs())
logging.getLogger("elasticsearch").setLevel(logging.WARNING)

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

SEARCH_MODE = os.getenv("SEARCH_MODE", "postgres")
ES_URL = os.getenv("ELASTICSEARCH_URL", "http://localhost:9200")

# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Job Board Search starting (mode=%s) ===", SEARCH_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])

    # Init Postgres pool synchronously
    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, db.init_pool)

    # Seed job listings to 5000 rows (idempotent — postgres only ships the
    # 20-row init.sql seed; in the per-component model there is no image-build
    # preinit phase, so the app tops up the table on first boot)
    def _seed_jobs():
        import generate_jobs as gj
        conn = db._acquire_conn()
        try:
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM jobs")
            count = cur.fetchone()[0]
            cur.close()
            gj.generate_jobs(conn, count, gj.TOTAL_JOBS)
        finally:
            db._release_conn(conn)

    try:
        await loop.run_in_executor(None, _seed_jobs)
    except Exception as exc:
        log.error("Job seeding failed (continuing): %s", exc)

    # Elasticsearch init (background — must not block uvicorn startup)
    async def _es_init():
        if SEARCH_MODE in ("elasticsearch", "elasticsearch_stale"):
            try:
                ok = await loop.run_in_executor(None, es_client.wait_for_es)
                if not ok:
                    log.error("ES never became reachable")
                    return
                await loop.run_in_executor(None, es_client.create_index)
                # Index all jobs from Postgres into ES
                await loop.run_in_executor(None, es_client.index_all_jobs_from_postgres, db._acquire_conn)
                log.info("=== Elasticsearch init complete ===")
            except Exception as exc:
                log.error("ES init failed: %s", exc)

    if SEARCH_MODE in ("elasticsearch", "elasticsearch_stale"):
        asyncio.create_task(_es_init())

    log.info("=== Ready to serve ===")
    yield
    log.info("Shutting down — closing pool and ES client")
    es_client.close()
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    t0 = time.time()
    method = request.method
    path = request.url.path

    if path in ("/health", "/metrics", "/logs", "/es-stats"):
        return await call_next(request)

    try:
        response = await call_next(request)
    except Exception as exc:
        elapsed = time.time() - t0
        log.info("=== %s %s → 500  %.0fms  err=%s", method, path, elapsed * 1000, str(exc)[:200])
        raise

    elapsed = time.time() - t0
    if m.search_count % 10 == 0:
        log.info("=== %s %s → %d  %.1fms", method, path, response.status_code, elapsed * 1000)

    return response


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class JobPost(BaseModel):
    title: str
    company: str
    location: str = ""
    description: str = ""
    salary_range: str = ""


class RefreshIntervalBody(BaseModel):
    interval: str  # e.g. "1s", "60s", "-1"


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/health")
def health():
    pool_stats = db.get_pool_stats()
    es_stats = {"available": False, "doc_count": 0, "refresh_interval": "0s"}

    if SEARCH_MODE in ("elasticsearch", "elasticsearch_stale"):
        try:
            es_stats = es_client.get_index_stats()
        except Exception:
            pass

    return {
        "status": "ok",
        "search_mode": SEARCH_MODE,
        "pool_used": pool_stats["used"],
        "pool_size": db.DB_POOL_SIZE,
        "es_available": es_stats["available"],
        "es_doc_count": es_stats["doc_count"],
        "es_refresh_interval": es_stats.get("refresh_interval", "0s"),
        "search_count": m.search_count,
        "postgres_searches": m.postgres_search_count,
        "es_searches": m.es_search_count,
    }


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    pool_stats = db.get_pool_stats()
    es_stats = {"available": False, "doc_count": 0, "refresh_interval": "0s"}

    if SEARCH_MODE in ("elasticsearch", "elasticsearch_stale"):
        try:
            es_stats = es_client.get_index_stats()
        except Exception:
            pass

    lines = [
        f"http_request_latency_seconds {m.p99_latency():.4f}",
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"db_connections_active {pool_stats['used']}",
        f"db_connections_waiting {db.get_waiting_count()}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_pool_connections_used {pool_stats['used']}",
        f"search_requests_total {m.search_count}",
        f"search_results_avg {m.search_results_total / max(m.search_count, 1):.1f}",
        f"postgres_searches_total {m.postgres_search_count}",
        f"es_searches_total {m.es_search_count}",
        f"es_query_latency_ms_avg {m.avg_es_latency_ms():.2f}",
        f"es_index_doc_count {es_stats['doc_count']}",
        f"es_index_refresh_interval_sec {es_stats['refresh_interval']}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
        f"job_count_total {db.get_job_count()}",
    ]

    return "\n".join(lines) + "\n"


@app.get("/search")
async def search_jobs(
    q: str = Query(..., min_length=1, description="Search keyword"),
    limit: int = Query(50, ge=1, le=200),
):
    """Search for jobs by keyword.

    state0 (SEARCH_MODE=postgres): Full table scan via ILIKE — slow under load.
    state1 (SEARCH_MODE=elasticsearch): ES inverted index — fast sub-50ms.
    state2 (SEARCH_MODE=elasticsearch_stale): ES with 60s refresh — stale results.
    """
    t0 = time.time()
    try:
        if SEARCH_MODE == "postgres":
            # Synchronous Postgres ILIKE → full table scan
            loop = asyncio.get_running_loop()
            results = await loop.run_in_executor(
                None, db.search_jobs_postgres, q, limit
            )
            elapsed_ms = (time.time() - t0) * 1000
            m.record_search(len(results), elapsed_ms, "postgres")
            m.record_request(time.time() - t0)
            return {"results": results, "count": len(results), "backend": "postgres",
                    "query_ms": round(elapsed_ms, 1)}
        else:
            # Elasticsearch search
            loop = asyncio.get_running_loop()
            results, es_latency_ms = await loop.run_in_executor(
                None, es_client.search_jobs_es, q, limit
            )
            elapsed_ms = (time.time() - t0) * 1000
            m.record_search(len(results), es_latency_ms, "elasticsearch")
            m.record_request(time.time() - t0)
            return {"results": results, "count": len(results), "backend": "elasticsearch",
                    "query_ms": round(es_latency_ms, 1)}
    except TimeoutError:
        m.record_request(time.time() - t0, error=True)
        log.error("Search pool timeout (keyword=%s)", q)
        raise HTTPException(status_code=503, detail="DB pool exhausted — retry later")
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        log.error("Search failed for '%s': %s", q, exc)
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/jobs")
async def create_job(job: JobPost):
    """Create a new job listing. Always writes to Postgres.

    In ES modes, also indexes into Elasticsearch. In state2 (stale refresh),
    the document is indexed but won't appear in search results until the next
    refresh cycle (60s) — demonstrating index refresh lag.
    """
    t0 = time.time()
    conn = None
    try:
        loop = asyncio.get_running_loop()

        def _insert():
            nonlocal conn
            conn = db._acquire_conn()
            cur = conn.cursor()
            cur.execute(
                """INSERT INTO jobs (title, company, location, description, salary_range)
                   VALUES (%s, %s, %s, %s, %s) RETURNING id, posted_at""",
                (job.title, job.company, job.location, job.description, job.salary_range),
            )
            row = cur.fetchone()
            conn.commit()
            cur.close()
            return {"id": row[0], "posted_at": row[1].isoformat()}

        result = await loop.run_in_executor(None, _insert)

        # Index into ES if available (non-blocking, best-effort)
        if SEARCH_MODE in ("elasticsearch", "elasticsearch_stale"):
            try:
                await loop.run_in_executor(
                    None,
                    es_client.index_job,
                    {**job.model_dump(), "id": result["id"], "posted_at": result["posted_at"]},
                )
                log.info("Job #%d indexed in ES (refresh=%s)", result["id"], es_client.ES_REFRESH_INTERVAL)
            except Exception as exc:
                log.warning("ES indexing failed for job #%d: %s", result["id"], exc)

        m.record_request(time.time() - t0)
        return {
            "status": "created",
            "job": {**job.model_dump(), **result},
            "note": (
                "Indexed in ES — visible after next refresh cycle"
                if SEARCH_MODE == "elasticsearch_stale" else None
            ),
        }
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        log.error("Create job failed: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        if conn:
            db._release_conn(conn)


@app.get("/jobs/recent")
async def recent_jobs(limit: int = Query(20, ge=1, le=100)):
    """Get most recently posted jobs from Postgres."""
    t0 = time.time()
    conn = None
    try:
        loop = asyncio.get_running_loop()

        def _fetch():
            nonlocal conn
            conn = db._acquire_conn()
            cur = conn.cursor()
            cur.execute(
                """SELECT id, title, company, location, posted_at
                   FROM jobs ORDER BY posted_at DESC LIMIT %s""",
                (limit,),
            )
            rows = [
                {"id": r[0], "title": r[1], "company": r[2], "location": r[3],
                 "posted_at": r[4].isoformat() if r[4] else None}
                for r in cur.fetchall()
            ]
            cur.close()
            return rows

        results = await loop.run_in_executor(None, _fetch)
        m.record_request(time.time() - t0)
        return {"jobs": results}
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        if conn:
            db._release_conn(conn)


@app.get("/es-stats")
def es_stats():
    """Return Elasticsearch index statistics."""
    if SEARCH_MODE not in ("elasticsearch", "elasticsearch_stale"):
        return {"available": False, "reason": f"SEARCH_MODE={SEARCH_MODE}"}
    return es_client.get_index_stats()


@app.get("/internals/es")
def internals_es():
    """Return richer Elasticsearch internals for the SystemCraft internals panel.

    Exposes: index doc count, refresh interval, shard assignment, cluster health,
    query explain sample, and query-level statistics.
    """
    if SEARCH_MODE not in ("elasticsearch", "elasticsearch_stale"):
        return {"available": False, "reason": f"SEARCH_MODE={SEARCH_MODE}"}
    return es_client.get_internals()


@app.post("/control/refresh-interval")
def set_refresh_interval(body: RefreshIntervalBody):
    """Change the ES index refresh interval at runtime.

    Accepts values like '1s', '30s', '60s', '-1' (disable periodic refresh).
    This is the fix for state2 — reduce from 60s to 1s for near-real-time search.
    """
    if SEARCH_MODE not in ("elasticsearch", "elasticsearch_stale"):
        raise HTTPException(status_code=400, detail="ES not available in this search mode")

    try:
        es_client.set_refresh_interval(body.interval)
        return {"status": "ok", "refresh_interval": body.interval}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/control/force-refresh")
def force_refresh():
    """Force an immediate refresh of the ES index. Makes all recent writes searchable."""
    if SEARCH_MODE not in ("elasticsearch", "elasticsearch_stale"):
        raise HTTPException(status_code=400, detail="ES not available in this search mode")

    try:
        from elasticsearch import Elasticsearch
        es = Elasticsearch(ES_URL)
        es.indices.refresh(index=es_client.ES_INDEX)
        return {"status": "ok", "message": "Index refreshed — all documents now searchable"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="::", port=8080)
