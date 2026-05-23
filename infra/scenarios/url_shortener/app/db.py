import logging
import os
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("urlshortener")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/urlshortener")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "18"))
DB_MIN_POOL_SIZE = int(os.getenv("DB_MIN_POOL_SIZE", "5"))

POOL_RETRY_MAX = 12
POOL_RETRY_DELAY = 2.0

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
    # _used is the set of connections currently checked out
    used = len(pool._used) if hasattr(pool, "_used") else (DB_POOL_SIZE - len(pool._pool))
    return {"used": used, "size": DB_POOL_SIZE}
