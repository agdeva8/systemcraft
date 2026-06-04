import logging
import os
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("blob_store")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/blobstore")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "20"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))

POOL_RETRY_MAX = 40
POOL_RETRY_DELAY = 3.0

pool = None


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


def get_connection():
    """Get a connection from the pool with timeout tracking."""
    t0 = time.time()
    try:
        conn = pool.getconn()
        elapsed_ms = (time.time() - t0) * 1000
        if elapsed_ms > 50:
            log.warning("Slow pool getconn: %.0fms  pool=%d/%d",
                        elapsed_ms, get_pool_stats()["used"], DB_POOL_SIZE)
        return conn
    except Exception:
        raise


def insert_blob_metadata(conn, key: str, filename: str, size_bytes: int,
                         content_type: str, bucket: str = "blobs") -> int:
    cur = conn.cursor()
    cur.execute(
        """INSERT INTO blobs (key, filename, size_bytes, content_type, s3_bucket)
           VALUES (%s, %s, %s, %s, %s) RETURNING id""",
        (key, filename, size_bytes, content_type, bucket),
    )
    row = cur.fetchone()
    conn.commit()
    cur.close()
    return row[0]


def get_blob_metadata(conn, key: str) -> dict | None:
    cur = conn.cursor()
    cur.execute(
        "SELECT id, key, filename, size_bytes, content_type, s3_bucket, created_at FROM blobs WHERE key = %s AND deleted_at IS NULL",
        (key,),
    )
    row = cur.fetchone()
    cur.close()
    if not row:
        return None
    return {
        "id": row[0], "key": row[1], "filename": row[2], "size_bytes": row[3],
        "content_type": row[4], "s3_bucket": row[5], "created_at": row[6].isoformat(),
    }


def list_blobs(conn, limit: int = 50, offset: int = 0) -> list[dict]:
    cur = conn.cursor()
    cur.execute(
        "SELECT id, key, filename, size_bytes, content_type, s3_bucket, created_at FROM blobs WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT %s OFFSET %s",
        (limit, offset),
    )
    rows = cur.fetchall()
    cur.close()
    return [
        {
            "id": r[0], "key": r[1], "filename": r[2], "size_bytes": r[3],
            "content_type": r[4], "s3_bucket": r[5], "created_at": r[6].isoformat(),
        }
        for r in rows
    ]


def get_waiting_count() -> int:
    """Return count of waiting pg_stat_activity rows."""
    if not pool:
        return 0
    conn = None
    try:
        conn = pool.getconn()
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'")
        val = cur.fetchone()[0]
        cur.close()
        return val
    except Exception:
        return 0
    finally:
        if conn:
            pool.putconn(conn)
