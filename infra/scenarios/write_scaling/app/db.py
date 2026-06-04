import logging
import os
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("pastebin")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/pastebin")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "20"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))

POOL_RETRY_MAX = 40
POOL_RETRY_DELAY = 3.0

pool = None

# Track waiting connections for metrics
_waiting_count = 0


def init_pool():
    global pool
    last_err = None
    for attempt in range(POOL_RETRY_MAX):
        try:
            pool = psycopg2.pool.ThreadedConnectionPool(
                minconn=DB_MIN_POOL_SIZE,
                maxconn=DB_POOL_SIZE,
                dsn=DATABASE_URL,
            )
            log.info("Postgres pool ready: min=%d max=%d", DB_MIN_POOL_SIZE, DB_POOL_SIZE)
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


def get_pool_stats():
    if not pool:
        return {"used": 0, "size": DB_POOL_SIZE}
    used = len(pool._used) if hasattr(pool, "_used") else (DB_POOL_SIZE - len(pool._pool))
    return {"used": used, "size": DB_POOL_SIZE}


def get_waiting_count():
    """Return the number of threads waiting for a connection from the pool."""
    return _waiting_count


def insert_paste_sync(paste_id: str, content: str, title: str = "") -> None:
    """Synchronous INSERT into Postgres — holds a connection for the entire write.

    For state0_baseline: small pool (20) means this blocks under >2000 req/s,
    producing connection exhaustion as the failure mode.
    """
    global _waiting_count
    conn = None
    try:
        # Track that we are about to wait for a connection
        _waiting_count += 1
        conn = pool.getconn()
        _waiting_count -= 1

        cur = conn.cursor()
        cur.execute(
            "INSERT INTO pastes (paste_id, title, content, created_at) VALUES (%s, %s, %s, NOW())",
            (paste_id, title, content),
        )
        conn.commit()
        cur.close()
    except Exception:
        _waiting_count -= 1
        raise
    finally:
        if conn:
            pool.putconn(conn)


def insert_paste_batch(pastes: list[tuple[str, str, str]]) -> None:
    """Batch INSERT into Postgres — used by the Redis queue worker.

    Writes multiple pastes in a single transaction, reducing connection churn.
    """
    if not pastes:
        return
    conn = None
    try:
        conn = pool.getconn()
        cur = conn.cursor()
        for paste_id, title, content in pastes:
            cur.execute(
                "INSERT INTO pastes (paste_id, title, content, created_at) VALUES (%s, %s, %s, NOW()) ON CONFLICT DO NOTHING",
                (paste_id, title, content),
            )
        conn.commit()
        cur.close()
        log.debug("Batch inserted %d pastes", len(pastes))
    finally:
        if conn:
            pool.putconn(conn)


def get_paste(paste_id: str) -> dict | None:
    """Read a paste by ID. Returns None if not found."""
    conn = None
    try:
        conn = pool.getconn()
        cur = conn.cursor()
        cur.execute(
            "SELECT paste_id, title, content, created_at FROM pastes WHERE paste_id = %s",
            (paste_id,),
        )
        row = cur.fetchone()
        cur.close()
        if not row:
            return None
        return {
            "paste_id": row[0],
            "title": row[1],
            "content": row[2],
            "created_at": row[3].isoformat() if row[3] else None,
        }
    finally:
        if conn:
            pool.putconn(conn)


def get_recent_pastes(limit: int = 20) -> list[dict]:
    """Get the most recent pastes — used for the public listing."""
    conn = None
    try:
        conn = pool.getconn()
        cur = conn.cursor()
        cur.execute(
            "SELECT paste_id, title, LEFT(content, 200) as snippet, created_at FROM pastes ORDER BY created_at DESC LIMIT %s",
            (limit,),
        )
        rows = cur.fetchall()
        cur.close()
        return [
            {
                "paste_id": r[0],
                "title": r[1],
                "snippet": r[2],
                "created_at": r[3].isoformat() if r[3] else None,
            }
            for r in rows
        ]
    finally:
        if conn:
            pool.putconn(conn)


def get_paste_count() -> int:
    """Return total number of pastes stored."""
    conn = None
    try:
        conn = pool.getconn()
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM pastes")
        count = cur.fetchone()[0]
        cur.close()
        return count
    except Exception:
        return 0
    finally:
        if conn:
            pool.putconn(conn)
