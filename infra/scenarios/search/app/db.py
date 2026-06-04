import logging
import os
import threading
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("search")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/analytics")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "20"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))
POOL_CHECKOUT_TIMEOUT = float(os.getenv("POOL_CHECKOUT_TIMEOUT", "3.0"))

POOL_RETRY_MAX = 40
POOL_RETRY_DELAY = 3.0

pool = None
_conn_semaphore = None
_waiting_count = 0
_wait_lock = threading.Lock()


def init_pool():
    global pool, _conn_semaphore
    last_err = None
    for attempt in range(POOL_RETRY_MAX):
        try:
            pool = psycopg2.pool.ThreadedConnectionPool(
                minconn=DB_MIN_POOL_SIZE,
                maxconn=DB_POOL_SIZE,
                dsn=DATABASE_URL,
            )
            _conn_semaphore = threading.BoundedSemaphore(DB_POOL_SIZE)
            log.info("Postgres pool ready: min=%d max=%d", DB_MIN_POOL_SIZE, DB_POOL_SIZE)
            return
        except psycopg2.OperationalError as e:
            last_err = e
            if attempt < POOL_RETRY_MAX - 1:
                log.warning("DB pool init attempt %d/%d: %s — retrying in %.1fs",
                           attempt + 1, POOL_RETRY_MAX, e, POOL_RETRY_DELAY)
                time.sleep(POOL_RETRY_DELAY)
    raise last_err


def close_pool():
    global pool
    if pool:
        pool.closeall()


def _acquire_conn(timeout: float = None) -> psycopg2.extensions.connection:
    global _waiting_count
    if _conn_semaphore is None:
        raise RuntimeError("Pool not initialized")
    if timeout is None:
        timeout = POOL_CHECKOUT_TIMEOUT

    if _conn_semaphore.acquire(blocking=False):
        return pool.getconn()

    with _wait_lock:
        _waiting_count += 1
    try:
        acquired = _conn_semaphore.acquire(timeout=timeout)
        if not acquired:
            raise TimeoutError(f"DB pool exhausted after {timeout:.1f}s")
        return pool.getconn()
    finally:
        with _wait_lock:
            _waiting_count -= 1


def _release_conn(conn):
    if pool and conn:
        pool.putconn(conn)
    if _conn_semaphore:
        try:
            _conn_semaphore.release()
        except ValueError:
            pass


def get_waiting_count() -> int:
    return _waiting_count


def get_pool_stats():
    if not pool:
        return {"used": 0, "size": DB_POOL_SIZE}
    used = len(pool._used) if hasattr(pool, "_used") else (DB_POOL_SIZE - len(pool._pool))
    return {"used": used, "size": DB_POOL_SIZE}


def search_jobs_postgres(keyword: str, limit: int = 50) -> list:
    """Full-text search using Postgres ILIKE — state0 baseline (full table scan)."""
    if not pool:
        return []

    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        pattern = f"%{keyword}%"
        cur.execute(
            """SELECT id, title, company, location, description, salary_range, posted_at
               FROM jobs
               WHERE title ILIKE %s OR description ILIKE %s OR company ILIKE %s
               ORDER BY posted_at DESC
               LIMIT %s""",
            (pattern, pattern, pattern, limit),
        )
        rows = [
            {
                "id": r[0], "title": r[1], "company": r[2], "location": r[3],
                "description": r[4][:200], "salary_range": r[5],
                "posted_at": r[6].isoformat() if r[6] else None,
            }
            for r in cur.fetchall()
        ]
        cur.close()
        return rows
    except TimeoutError:
        log.warning("search_jobs_postgres pool timeout for keyword='%s'", keyword)
        raise
    except Exception as exc:
        if conn:
            conn.rollback()
        log.error("search_jobs_postgres error: %s", exc)
        raise
    finally:
        if conn:
            _release_conn(conn)


def get_job_count() -> int:
    """Return total job count."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM jobs")
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)
