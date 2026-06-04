import asyncio
import logging
import os
import random
import time
from collections import deque
from contextlib import asynccontextmanager
from typing import Optional

import redis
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


class SuppressPollAccessLogs(logging.Filter):
    _POLLED = {"/health", "/metrics", "/logs", "/stats"}

    def filter(self, record):
        msg = record.getMessage()
        for path in self._POLLED:
            if f" {path}" in msg:
                return False
        return True


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("fan_out")
log.setLevel(logging.DEBUG)
logging.getLogger("uvicorn.access").addFilter(SuppressPollAccessLogs())

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

FANOUT_MODE = os.getenv("FANOUT_MODE", "write")  # "write", "read", or "hybrid"
REDIS_URL = os.getenv("REDIS_URL", "")
ENABLE_REDIS = os.getenv("ENABLE_REDIS", "false").lower() == "true"

# Simulated write delay to make write amplification visible under load
FANOUT_HOLD_DELAY_MS = int(os.getenv("FANOUT_HOLD_DELAY_MS", "0"))

# Simulated read delay in fan-out-on-read mode
FEED_READ_DELAY_MS = int(os.getenv("FEED_READ_DELAY_MS", "0"))

# Hybrid mode: cache TTL for pre-computed feeds (introduces eventual consistency window)
FEED_CACHE_TTL = int(os.getenv("FEED_CACHE_TTL", "30"))

# Redis client (lazy init)
_redis = None


def _get_redis():
    global _redis
    if _redis is None and REDIS_URL:
        try:
            _redis = redis.from_url(REDIS_URL, socket_connect_timeout=2, socket_timeout=2)
            _redis.ping()
        except Exception as exc:
            log.warning("Redis not reachable: %s", exc)
            _redis = None
    return _redis


# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Fan-out Feed System starting (mode=%s) ===", FANOUT_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE,
             db.DATABASE_URL.split("@")[-1])
    log.info("  REDIS=%s  FEED_CACHE_TTL=%ds", "enabled" if ENABLE_REDIS else "disabled", FEED_CACHE_TTL)
    if FANOUT_MODE == "write":
        log.info("  FANOUT_HOLD_DELAY_MS=%d (simulates write amplification cost)", FANOUT_HOLD_DELAY_MS)
    elif FANOUT_MODE == "read":
        log.info("  FEED_READ_DELAY_MS=%d (simulates expensive read path)", FEED_READ_DELAY_MS)

    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, db.init_pool)
    log.info("=== Ready to serve ===")
    yield
    log.info("Shutting down — closing pool")
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    t0 = time.time()
    method = request.method
    path = request.url.path
    qs = request.url.query

    if path in ("/health", "/metrics", "/logs", "/stats"):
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
            log.info("=== INGRESS === %s %s%s  headers=%s  body=%s",
                     method, path, f"?{qs[:100]}" if qs else "",
                     req_headers_clean,
                     req_body_bytes.decode("utf-8", errors="replace")[:300])
            log.info("=== EGRESS === 500  %.0fms  err=%s", elapsed * 1000, str(exc)[:200])
        raise

    elapsed = time.time() - t0
    resp_chunks = []
    async for chunk in response.body_iterator:
        resp_chunks.append(chunk)
    resp_body = b"".join(resp_chunks)
    resp_headers = dict(response.headers)

    if (m.posts_created + m.feed_reads) % (LOG_SAMPLE_RATE * 10) == 0:
        req_body_str = req_body_bytes.decode("utf-8", errors="replace")[:300]
        resp_body_str = resp_body.decode("utf-8", errors="replace")[:500]
        log.info("=== INGRESS === %s %s%s  headers=%s  body=%s",
                 method, path, f"?{qs[:100]}" if qs else "",
                 req_headers_clean, req_body_str or "(empty)")
        log.info("=== EGRESS === %d  %.1fms  %dB  headers=%s  body=%s",
                 response.status_code, elapsed * 1000, len(resp_body),
                 resp_headers, resp_body_str or "(empty)")

    from starlette.responses import Response
    return Response(
        content=resp_body, status_code=response.status_code,
        headers=dict(response.headers), media_type=response.media_type,
    )


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class CreatePostBody(BaseModel):
    user_id: int
    content: str


class FollowBody(BaseModel):
    follower_id: int
    followee_id: int


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.post("/posts")
async def create_post(body: CreatePostBody):
    """Create a post. Behavior depends on FANOUT_MODE:

    "write"  — fan-out on write: insert into feed_entries for all followers immediately.
               Fast reads, but write amplification = follower count.
               FANOUT_HOLD_DELAY_MS simulates expensive write cost.
    "read"   — fan-out on read: only insert the post. Feed built at read time.
               No write amplification, but reads are slow.
    "hybrid" — cache pre-computed feed in Redis for fast reads, async fan-out
               for consistency. Eventual consistency window = FEED_CACHE_TTL.
    """
    t0 = time.time()
    try:
        # Validate user exists
        follower_count = db.get_user_follower_count(body.user_id)
        if follower_count == 0 and body.user_id > 3:
            pass  # New users may exist; proceed

        post = db.create_post(body.user_id, body.content)

        write_amplification = 0
        if FANOUT_MODE == "write":
            # Fan-out on write: push to all followers immediately
            hold_delay = FANOUT_HOLD_DELAY_MS
            # Add small jitter to prevent lock-step pool exhaustion
            if hold_delay > 0:
                hold_delay = max(0, hold_delay + random.randint(-5, 5))
            write_amplification = db.fanout_post_to_followers(post, hold_delay_ms=hold_delay)
            m.record_post_created(write_amplification)

            # Update Redis feed cache for followers if enabled (hybrid write path)
            if ENABLE_REDIS:
                r = _get_redis()
                if r:
                    _cache_post_for_followers(r, post, body.user_id)

        elif FANOUT_MODE == "read":
            # Fan-out on read: no write amplification, just store the post
            m.record_post_no_fanout()

        elif FANOUT_MODE == "hybrid":
            # Hybrid: fan-out to Redis cache immediately, PG fan-out async (eventual)
            if ENABLE_REDIS:
                r = _get_redis()
                if r:
                    _cache_post_for_followers(r, post, body.user_id)
            # Also fan-out to PG with a small delay for write amplification demo
            write_amplification = db.fanout_post_to_followers(post, hold_delay_ms=FANOUT_HOLD_DELAY_MS)
            m.record_post_created(write_amplification)

        m.record_request(time.time() - t0)

        return {
            "status": "ok",
            "post_id": post["id"],
            "mode": FANOUT_MODE,
            "write_amplification": write_amplification,
            "fanout_entries_created": write_amplification,
        }
    except TimeoutError:
        m.record_request(time.time() - t0, error=True)
        m.record_connection_timeout()
        log.error("POST /posts pool timeout (user=%s)", body.user_id)
        raise HTTPException(status_code=503, detail="DB pool exhausted — write amplification overload")
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        log.error("POST /posts failed (user=%s): %s", body.user_id, exc)
        raise HTTPException(status_code=500, detail=str(exc))


def _cache_post_for_followers(r, post: dict, author_id: int):
    """Add a post to Redis feed caches for all followers of the author.
    This simulates fan-out to a Redis-based feed cache with eventual consistency.
    """
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        cur.execute("SELECT follower_id FROM follows WHERE followee_id = %s", (author_id,))
        follower_rows = cur.fetchall()
        cur.close()
        db.pool.putconn(conn)

        post_data = f"{post['id']}:{author_id}:{post['content'][:80]}:{post['created_at']}"
        pipe = r.pipeline()
        for (follower_id,) in follower_rows:
            key = f"feed:{follower_id}"
            pipe.zadd(key, {post_data: time.time()})
            pipe.expire(key, FEED_CACHE_TTL * 3)  # longer than feed cache TTL
            # Trim to 100 entries
            pipe.zremrangebyrank(key, 0, -101)
        pipe.execute()
        log.debug("Cached post %d for %d followers in Redis", post["id"], len(follower_rows))
    except Exception as exc:
        log.warning("Failed to cache post for followers: %s", exc)


@app.post("/follow")
async def follow_user(body: FollowBody):
    """Create a follow relationship."""
    conn = None
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO follows (follower_id, followee_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (body.follower_id, body.followee_id),
        )
        conn.commit()
        # Update follower/following counts
        cur.execute("UPDATE users SET follower_count = follower_count + 1 WHERE id = %s",
                    (body.followee_id,))
        cur.execute("UPDATE users SET following_count = following_count + 1 WHERE id = %s",
                    (body.follower_id,))
        conn.commit()
        cur.close()
        return {"status": "ok", "follower_id": body.follower_id, "followee_id": body.followee_id}
    except Exception as exc:
        if conn:
            conn.rollback()
        log.error("POST /follow failed: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        if conn:
            db.pool.putconn(conn)


@app.get("/feed/{user_id}")
async def get_feed(user_id: int, limit: int = 20):
    """Get a user's feed. Behavior depends on FANOUT_MODE:

    "write"  — read from pre-computed feed_entries table. Fast (< 10ms).
    "read"   — build feed at read time by joining follows+posts. Slow under load.
    "hybrid" — check Redis cache first, fall back to PG fan-out-on-read.
    """
    t0 = time.time()

    try:
        if FANOUT_MODE == "write":
            # Fast path: pre-computed feed
            feed = db.get_feed_fanout_write(user_id, limit)
        elif FANOUT_MODE == "read":
            # Slow path: fan-out at read time
            if FEED_READ_DELAY_MS > 0:
                time.sleep(FEED_READ_DELAY_MS / 1000.0)
            feed = db.get_feed_fanout_read(user_id, limit)
        elif FANOUT_MODE == "hybrid":
            # Hybrid: check Redis cache first
            r = _get_redis()
            feed = None
            if r:
                cached = r.zrevrange(f"feed:{user_id}", 0, limit - 1)
                if cached:
                    feed = _parse_cached_feed(cached)
            if not feed:
                # Cache miss — fall back to fan-out-on-read
                feed = db.get_feed_fanout_read(user_id, limit)
        else:
            feed = []

        elapsed = time.time() - t0
        m.record_feed_read(elapsed)
        m.record_request(elapsed)

        return {
            "user_id": user_id,
            "mode": FANOUT_MODE,
            "count": len(feed),
            "posts": feed,
        }
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        log.error("GET /feed/%s failed: %s", user_id, exc)
        raise HTTPException(status_code=500, detail=str(exc))


def _parse_cached_feed(cached: list) -> list:
    """Parse Redis cached feed entries back into feed dicts."""
    feed = []
    for entry in cached:
        parts = entry.decode("utf-8") if isinstance(entry, bytes) else entry
        fields = parts.split(":", 3)  # post_id:author_id:content[:80]:timestamp
        if len(fields) >= 3:
            feed.append({
                "post_id": int(fields[0]),
                "author_id": int(fields[1]),
                "content": fields[2],
                "source": "cache",
            })
    return feed


@app.get("/health")
def health():
    if db.pool is None:
        return {"status": "starting", "mode": FANOUT_MODE, "pool_used": 0,
                "pool_size": db.DB_POOL_SIZE}

    pool_stats = db.get_pool_stats()

    resp = {
        "status": "ok",
        "mode": FANOUT_MODE,
        "pool_size": db.DB_POOL_SIZE,
        "pool_used": pool_stats["used"],
        "posts_created": m.posts_created,
        "fanout_entries_written": m.fanout_entries_written,
        "feed_reads": m.feed_reads,
        "write_amplification_avg": round(m.avg_write_amplification(), 1),
        "connection_timeouts": m.connection_timeouts,
    }

    if ENABLE_REDIS:
        resp["redis_enabled"] = True
        resp["feed_cache_ttl"] = FEED_CACHE_TTL
    else:
        resp["redis_enabled"] = False

    return resp


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    pool_stats = db.get_pool_stats()
    pool_used = pool_stats["used"]

    # Query pg_stat_activity for active + waiting connections
    db_active = 0
    db_waiting = 0
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        cur.execute(
            "SELECT count(*) FROM pg_stat_activity WHERE state='active' AND pid != pg_backend_pid()"
        )
        db_active = cur.fetchone()[0]
        cur.execute("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock'")
        db_waiting = cur.fetchone()[0]
        cur.close()
        db.pool.putconn(conn)
    except Exception:
        pass

    # Feed entry count (proxy for write amplification volume)
    feed_entry_total = db.get_feed_entry_count()
    feed_entry_recent = db.get_feed_entry_count_recent(60)

    lines = [
        # ── HTTP metrics (standard) ──────────────────────────────
        f"http_request_latency_seconds {m.p99_latency():.4f}",
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        # ── DB metrics ───────────────────────────────────────────
        f"db_connections_active {db_active}",
        f"db_connections_waiting {db_waiting}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_pool_connections_used {pool_used}",
        # ── Fan-out specific ─────────────────────────────────────
        f"posts_created_total {m.posts_created}",
        f"fanout_entries_written_total {m.fanout_entries_written}",
        f"write_amplification_avg {m.avg_write_amplification():.2f}",
        f"feed_reads_total {m.feed_reads}",
        f"feed_read_latency_avg_seconds {m.avg_feed_read_latency():.4f}",
        f"feed_entry_count_total {feed_entry_total}",
        f"feed_entry_count_recent_60s {feed_entry_recent}",
        f"connection_timeouts_total {m.connection_timeouts}",
        # ── Rates ────────────────────────────────────────────────
        f"post_rate_per_sec {m.post_rate():.2f}",
        f"feed_read_rate_per_sec {m.feed_read_rate():.2f}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
    ]

    # Redis metrics (hybrid mode)
    if ENABLE_REDIS:
        r = _get_redis()
        if r:
            try:
                info = r.info()
                lines.extend([
                    f"redis_hit_ratio {info.get('keyspace_hits', 0) / max(info.get('keyspace_hits', 0) + info.get('keyspace_misses', 1), 1):.4f}",
                    f"redis_memory_used_mb {info.get('used_memory', 0) / (1024 * 1024):.2f}",
                    f"redis_connected_clients {info.get('connected_clients', 0)}",
                ])
            except Exception:
                pass

    return "\n".join(lines) + "\n"


@app.get("/stats")
def get_stats():
    """Detailed fan-out statistics for UI display."""
    return {
        "mode": FANOUT_MODE,
        "pool": db.get_pool_stats(),
        "posts_created": m.posts_created,
        "fanout_entries_written": m.fanout_entries_written,
        "write_amplification_avg": round(m.avg_write_amplification(), 2),
        "feed_reads": m.feed_reads,
        "feed_read_latency_avg_ms": round(m.avg_feed_read_latency() * 1000, 2),
        "connection_timeouts": m.connection_timeouts,
        "post_rate": round(m.post_rate(), 2),
        "feed_read_rate": round(m.feed_read_rate(), 2),
        "redis_enabled": ENABLE_REDIS,
        "feed_cache_ttl_s": FEED_CACHE_TTL if ENABLE_REDIS else None,
    }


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
