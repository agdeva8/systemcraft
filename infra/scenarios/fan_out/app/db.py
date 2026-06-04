import logging
import os
import threading
import time

import psycopg2
import psycopg2.pool

log = logging.getLogger("fan_out")

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/fanout")
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "10"))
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
                log.warning("DB pool init attempt %d/%d failed: %s — retrying in %.1fs",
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
            raise TimeoutError(
                f"DB connection pool exhausted: no connection available after {timeout:.1f}s"
            )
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


# ---------------------------------------------------------------------------
# Fan-out data operations
# ---------------------------------------------------------------------------

def create_post(user_id: int, content: str) -> dict:
    """Insert a post and return it. Used by all states."""
    if not pool:
        raise RuntimeError("DB pool not available")
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO posts (user_id, content) VALUES (%s, %s) RETURNING id, created_at",
            (user_id, content),
        )
        post_row = cur.fetchone()
        conn.commit()
        cur.close()
        return {"id": post_row[0], "user_id": user_id, "content": content,
                "created_at": post_row[1].isoformat()}
    except TimeoutError:
        raise
    except Exception as exc:
        if conn:
            conn.rollback()
        log.error("create_post failed for user %s: %s", user_id, exc)
        raise
    finally:
        if conn:
            _release_conn(conn)


def fanout_post_to_followers(post: dict, hold_delay_ms: int = 0) -> int:
    """Fan-out a post to all followers of the author (fan-out-on-write).
    Returns the number of feed entries created (write amplification count).

    If hold_delay_ms > 0, the connection is held for that many ms AFTER the
    insert — simulating expensive write amplification that exhausts the pool.
    """
    if not pool:
        raise RuntimeError("DB pool not available")
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()

        post_id = post["id"]
        author_id = post["user_id"]

        # Fan-out: insert one feed_entry per follower
        cur.execute(
            """INSERT INTO feed_entries (owner_id, post_id, author_id, created_at)
               SELECT follower_id, %s, %s, %s
               FROM follows WHERE followee_id = %s
               RETURNING id""",
            (post_id, author_id, post["created_at"], author_id),
        )
        inserted_count = cur.rowcount
        conn.commit()

        # Hold the connection to simulate expensive write amplification
        if hold_delay_ms > 0:
            time.sleep(hold_delay_ms / 1000.0)

        cur.close()
        return inserted_count
    except TimeoutError:
        raise
    except Exception as exc:
        if conn:
            conn.rollback()
        log.error("fanout_post_to_followers failed for post %s: %s", post.get("id"), exc)
        raise
    finally:
        if conn:
            _release_conn(conn)


def get_feed_fanout_read(user_id: int, limit: int = 20) -> list:
    """Fan-out on read: join follows + posts to build feed at read time.
    This is the expensive read path — queries all followed users' posts.
    """
    if not pool:
        return []
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            """SELECT p.id, p.user_id, u.username, p.content, p.created_at
               FROM posts p
               JOIN follows f ON f.followee_id = p.user_id
               JOIN users u ON u.id = p.user_id
               WHERE f.follower_id = %s
               ORDER BY p.created_at DESC
               LIMIT %s""",
            (user_id, limit),
        )
        rows = cur.fetchall()
        cur.close()
        return [
            {"post_id": r[0], "author_id": r[1], "author_name": r[2],
             "content": r[3], "created_at": r[4].isoformat()}
            for r in rows
        ]
    except TimeoutError:
        log.warning("get_feed_fanout_read pool timeout for user %s", user_id)
        return []
    except Exception as exc:
        log.warning("get_feed_fanout_read error for user %s: %s", user_id, exc)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_feed_fanout_write(user_id: int, limit: int = 20) -> list:
    """Fan-out on write: feed is pre-computed in feed_entries table.
    Fast read — single index scan on feed_entries.
    """
    if not pool:
        return []
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            """SELECT fe.post_id, fe.author_id, u.username, p.content, fe.created_at
               FROM feed_entries fe
               JOIN users u ON u.id = fe.author_id
               JOIN posts p ON p.id = fe.post_id
               WHERE fe.owner_id = %s
               ORDER BY fe.created_at DESC
               LIMIT %s""",
            (user_id, limit),
        )
        rows = cur.fetchall()
        cur.close()
        return [
            {"post_id": r[0], "author_id": r[1], "author_name": r[2],
             "content": r[3], "created_at": r[4].isoformat()}
            for r in rows
        ]
    except TimeoutError:
        log.warning("get_feed_fanout_write pool timeout for user %s", user_id)
        return []
    except Exception as exc:
        log.warning("get_feed_fanout_write error for user %s: %s", exc)
        return []
    finally:
        if conn:
            _release_conn(conn)


def get_user_follower_count(user_id: int) -> int:
    """Get follower count for a user."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT follower_count FROM users WHERE id = %s", (user_id,))
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)


def get_user_following_count(user_id: int) -> int:
    """Get following count for a user."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT following_count FROM users WHERE id = %s", (user_id,))
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)


def get_feed_entry_count(user_id: int = None) -> int:
    """Count feed entries (total or for a specific user)."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        if user_id:
            cur.execute("SELECT count(*) FROM feed_entries WHERE owner_id = %s", (user_id,))
        else:
            cur.execute("SELECT count(*) FROM feed_entries")
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)


def get_post_count() -> int:
    """Count total posts."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM posts")
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)


def get_feed_entry_count_recent(seconds: int = 60) -> int:
    """Count feed entries created in the last N seconds (write throughput gauge)."""
    if not pool:
        return 0
    conn = None
    try:
        conn = _acquire_conn()
        cur = conn.cursor()
        cur.execute(
            "SELECT count(*) FROM feed_entries WHERE created_at > NOW() - INTERVAL '%s seconds'",
            (str(seconds),),
        )
        row = cur.fetchone()
        cur.close()
        return row[0] if row else 0
    except Exception:
        return 0
    finally:
        if conn:
            _release_conn(conn)
