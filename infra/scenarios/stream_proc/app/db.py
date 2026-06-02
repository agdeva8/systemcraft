import logging
import os
import threading
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("stream_proc")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/analytics")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "5"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))
POOL_CHECKOUT_TIMEOUT = float(os.getenv("POOL_CHECKOUT_TIMEOUT", "2.0"))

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
            log.info("Postgres pool ready: min=%d max=%d (semaphore=%d)",
                     DB_MIN_POOL_SIZE, DB_POOL_SIZE, DB_POOL_SIZE)
            return
        except psycopg2.OperationalError as e:
            last_err = e
            if attempt < POOL_RETRY_MAX - 1:
                log.warning("DB pool init attempt %d/%d failed: %s — retrying in %.1fs",
                            attempt + 1, POOL_RETRY_MAX, e, POOL_RETRY_DELAY)
                time.sleep(POOL_RETRY_DELAY)
    raise last_err


def close_pool():
    global pool
    if pool:
        pool.closeall()


def _acquire_conn(timeout: float = None) -> psycopg2.extensions.connection:
    """Get a connection from the pool with a bounded timeout.

    Uses a semaphore to gate access. If all connections are in use, blocks up
    to *timeout* seconds (default POOL_CHECKOUT_TIMEOUT). While blocked the
    `_waiting_count` gauge is incremented so the /metrics endpoint can report
    db_connections_waiting.

    Raises TimeoutError when no connection becomes available within the timeout.
    """
    global _waiting_count
    if _conn_semaphore is None:
        raise RuntimeError("Pool not initialized")
    if timeout is None:
        timeout = POOL_CHECKOUT_TIMEOUT

    # Fast path — try without blocking first
    if _conn_semaphore.acquire(blocking=False):
        return pool.getconn()

    # Slow path — all connections are checked out; we must wait
    with _wait_lock:
        _waiting_count += 1
    try:
        acquired = _conn_semaphore.acquire(timeout=timeout)
        if not acquired:
            raise TimeoutError(
                f"DB connection pool exhausted: no connection available after {timeout:.1f}s"
            )
        return pool.getconn()
    finally:
        with _wait_lock:
            _waiting_count -= 1


def _release_conn(conn):
    """Return a connection to the pool and release the semaphore permit."""
    if pool and conn:
        pool.putconn(conn)
    if _conn_semaphore:
        try:
            _conn_semaphore.release()
        except ValueError:
            pass  # already at max (should not happen with bounded semaphore)


def get_waiting_count() -> int:
    """Return the number of threads currently blocked waiting for a DB connection."""
    return _waiting_count


def upsert_event(event_type: str, hold_delay_ms: int = 0) -> None:
    """Synchronous UPSERT event_type count into Postgres (for INGEST_MODE=sync).

    If *hold_delay_ms* > 0 the connection is held for that many milliseconds
    AFTER the commit (simulating expensive per-event work) — this is the lever
    that creates pool exhaustion under load.
    """
    if not pool:
        log.warning("DB pool not available — skipping upsert for %s", event_type)
        return
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO event_counts (event_type, cnt) VALUES (%s, 1) "
            "ON CONFLICT (event_type) DO UPDATE SET cnt = event_counts.cnt + 1",
            (event_type,),
        )
        conn.commit()
        # Hold the connection for the specified delay to simulate expensive work.
        # The connection stays checked out → shows in pool_used / pg_stat_activity.
        if hold_delay_ms > 0:
            time.sleep(hold_delay_ms / 1000.0)
        cur.close()
    except TimeoutError:
        log.warning("DB upsert pool timeout for %s (waiters=%d)", event_type, _waiting_count)
        raise
    except Exception as exc:
        if conn:
            conn.rollback()
        log.error("DB upsert failed for %s: %s", event_type, exc)
        raise
    finally:
        if conn:
            _release_conn(conn)


def get_pool_stats():
    if not pool:
        return {"used": 0, "size": DB_POOL_SIZE}
    used = len(pool._used) if hasattr(pool, "_used") else (DB_POOL_SIZE - len(pool._pool))
    return {"used": used, "size": DB_POOL_SIZE}


def get_aggregate_table():
    """Return aggregate rows from event_counts as list of dicts, ordered by cnt desc."""
    if not pool:
        return []
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT event_type, cnt FROM event_counts ORDER BY cnt DESC")
        rows = [{"event_type": r[0], "count": r[1]} for r in cur.fetchall()]
        cur.close()
        return rows
    except TimeoutError:
        log.warning("get_aggregate_table pool timeout")
        return []
    except Exception as exc:
        log.warning("get_aggregate_table error: %s", exc)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_aggregate_rows():
    """Return total row count from event_counts table."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM event_counts")
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except TimeoutError:
        log.warning("get_aggregate_rows pool timeout")
        return 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)
