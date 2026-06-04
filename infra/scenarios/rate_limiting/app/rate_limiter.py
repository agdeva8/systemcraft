"""
Rate limiter backends for the API Gateway scenario.

Three implementations share a common Protocol so the app can
swap them at boot time via the RATE_LIMITER env var:

  noop            — pass-through, no rate limiting (state0_baseline)
  token_bucket    — Redis DECR + TTL per-client bucket (state1_token_bucket)
  sliding_window  — Redis sorted-set per-client log (state2_sliding_window)
"""

import logging
import os
import time
from typing import Optional, Tuple

import redis

log = logging.getLogger("rate_limiting")

# ── Config from env ──────────────────────────────────────────────────────

RATE_LIMITER = os.getenv("RATE_LIMITER", "noop")
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
TOKEN_BUCKET_SIZE = int(os.getenv("TOKEN_BUCKET_SIZE", "50"))          # tokens per window
TOKEN_BUCKET_WINDOW_S = int(os.getenv("TOKEN_BUCKET_WINDOW_S", "1"))  # seconds
SLIDING_WINDOW_SIZE = int(os.getenv("SLIDING_WINDOW_SIZE", "100"))    # max requests per window
SLIDING_WINDOW_MS = int(os.getenv("SLIDING_WINDOW_MS", "1000"))       # window in ms
BACKEND_LATENCY_MS = int(os.getenv("BACKEND_LATENCY_MS", "100"))      # simulated backend work

# ── Shared Redis client ──────────────────────────────────────────────────

_redis_client: Optional[redis.Redis] = None


def _get_redis() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        _redis_client = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    return _redis_client


# ── Result struct ────────────────────────────────────────────────────────


class RateLimitResult:
    """Outcome of a rate-limit check."""

    def __init__(
        self,
        allowed: bool,
        limit_type: str = "noop",
        remaining: int = -1,
        limit: int = -1,
        reset_at: float = 0.0,
        detail: str = "",
    ):
        self.allowed = allowed
        self.limit_type = limit_type
        self.remaining = remaining
        self.limit = limit
        self.reset_at = reset_at
        self.detail = detail

    def asdict(self):
        return {
            "allowed": self.allowed,
            "limit_type": self.limit_type,
            "remaining": self.remaining,
            "limit": self.limit,
            "reset_at": self.reset_at,
            "detail": self.detail,
        }


# ── Noop backend ─────────────────────────────────────────────────────────

_NOOP_RESULT = RateLimitResult(allowed=True, limit_type="noop")


def check_rate_limit_noop(client_id: str) -> RateLimitResult:
    """No rate limiting — every request passes through."""
    return _NOOP_RESULT


# ── Token bucket backend ─────────────────────────────────────────────────
#
# Algorithm:
#   1. Key = rate_limit:{client_id}:{window_key}
#      where window_key = floor(now_seconds / TOKEN_BUCKET_WINDOW_S)
#   2. DECR the key (atomic counter)
#   3. First request in each window initializes via SETEX with TTL
#   4. After DECR, if result < 0 → rate limited (429)
#
# Edge cases handled:
#   - Redis unavailable → fail open (allow + log warning)
#   - Key deleted between INIT and DECR → retry init once
#   - Clock skew between instances → window boundary fuzz already
#     present from fixed-window nature; this is the intended weakness
#     the student diagnoses and fixes in state2.


def _token_bucket_key(client_id: str) -> str:
    """Return the Redis key for this client's current window."""
    window = int(time.time() / TOKEN_BUCKET_WINDOW_S)
    return f"rate_limit:{client_id}:{window}"


def check_rate_limit_token_bucket(client_id: str) -> RateLimitResult:
    r = _get_redis()
    key = _token_bucket_key(client_id)

    try:
        remaining = r.decr(key)

        # If the key was missing, DECR creates it with value 0 then decrements → -1.
        # Initialize the bucket with correct capacity and retry.
        if remaining == -1:
            # SET key=TOKEN_BUCKET_SIZE-1 with TTL covering the window +
            # 2x buffer so stale keys auto-expire.
            ttl = TOKEN_BUCKET_WINDOW_S * 2 + 5
            # Use SET NX to avoid a race where two requests initialize simultaneously
            was_set = r.set(key, TOKEN_BUCKET_SIZE, nx=True, ex=ttl)
            if was_set:
                # We created the bucket — decrement again to consume our token
                remaining = r.decr(key)
            else:
                # Another request just created the key; re-decrement
                remaining = r.decr(key)

        reset_at = (int(time.time() / TOKEN_BUCKET_WINDOW_S) + 1) * TOKEN_BUCKET_WINDOW_S

        if remaining >= 0:
            return RateLimitResult(
                allowed=True,
                limit_type="token_bucket",
                remaining=remaining,
                limit=TOKEN_BUCKET_SIZE,
                reset_at=reset_at,
            )
        else:
            return RateLimitResult(
                allowed=False,
                limit_type="token_bucket",
                remaining=0,
                limit=TOKEN_BUCKET_SIZE,
                reset_at=reset_at,
                detail=f"rate limit exceeded: {TOKEN_BUCKET_SIZE} req/{TOKEN_BUCKET_WINDOW_S}s",
            )
    except redis.RedisError as exc:
        log.warning("Redis error in token_bucket check: %s — failing open", exc)
        return RateLimitResult(
            allowed=True,
            limit_type="token_bucket",
            detail=f"redis_unavailable: {exc}",
        )


# ── Sliding window backend ───────────────────────────────────────────────
#
# Algorithm:
#   1. Key = sliding_window:{client_id}  (Redis sorted set)
#   2. now_ms = current time in milliseconds
#   3. ZADD key now_ms now_ms        (score=now_ms, member=now_ms)
#   4. ZREMRANGEBYSCORE key 0 (now_ms - SLIDING_WINDOW_MS)  → trim old
#   5. ZCARD key  → count entries in current window
#   6. If count > SLIDING_WINDOW_SIZE → 429
#
# Race condition (intended failure mode for state2):
#   Between ZADD of process A and ZREMRANGEBYSCORE of process B,
#   process B does not see A's entry yet, so both pass. Under concurrent
#   multi-instance deployment, the effective rate can exceed the limit.
#   This is what students diagnose and fix with Lua scripting or
#   Redis MULTI/EXEC transactions.


def _sliding_window_key(client_id: str) -> str:
    return f"sliding_window:{client_id}"


def check_rate_limit_sliding_window(client_id: str) -> RateLimitResult:
    r = _get_redis()
    key = _sliding_window_key(client_id)
    now_ms = int(time.time() * 1000)
    cutoff = now_ms - SLIDING_WINDOW_MS

    try:
        # Add current request timestamp to the sorted set
        r.zadd(key, {str(now_ms): now_ms})

        # Trim entries outside the sliding window
        r.zremrangebyscore(key, 0, cutoff)

        # Count entries remaining in the window
        count = r.zcard(key)

        # Set TTL on the key so idle clients don't accumulate
        r.expire(key, SLIDING_WINDOW_MS * 2 // 1000 + 5)

        if count <= SLIDING_WINDOW_SIZE:
            return RateLimitResult(
                allowed=True,
                limit_type="sliding_window",
                remaining=SLIDING_WINDOW_SIZE - count,
                limit=SLIDING_WINDOW_SIZE,
                reset_at=(now_ms + SLIDING_WINDOW_MS) / 1000.0,
            )
        else:
            return RateLimitResult(
                allowed=False,
                limit_type="sliding_window",
                remaining=0,
                limit=SLIDING_WINDOW_SIZE,
                reset_at=(now_ms + SLIDING_WINDOW_MS) / 1000.0,
                detail=f"sliding window exceeded: {SLIDING_WINDOW_SIZE} per {SLIDING_WINDOW_MS}ms",
            )
    except redis.RedisError as exc:
        log.warning("Redis error in sliding_window check: %s — failing open", exc)
        return RateLimitResult(
            allowed=True,
            limit_type="sliding_window",
            detail=f"redis_unavailable: {exc}",
        )


# ── Dispatcher ───────────────────────────────────────────────────────────

_LIMITER_MAP = {
    "noop": check_rate_limit_noop,
    "token_bucket": check_rate_limit_token_bucket,
    "sliding_window": check_rate_limit_sliding_window,
}


def check_rate_limit(client_id: str) -> RateLimitResult:
    """Dispatch to the configured rate limiter backend."""
    fn = _LIMITER_MAP.get(RATE_LIMITER)
    if fn is None:
        log.warning("Unknown RATE_LIMITER=%s, defaulting to noop", RATE_LIMITER)
        fn = check_rate_limit_noop
    return fn(client_id)


# ── Stats helpers (called by /health and /metrics) ───────────────────────


def get_redis_info() -> dict:
    """Return Redis server stats for metrics / health endpoints.

    Resilient: returns zero/defaults if Redis is unreachable.
    """
    try:
        r = _get_redis()
        info_mem = r.info("memory")
        info_stats = r.info("stats")
        info_keyspace = r.info("keyspace")
        info_cpu = r.info("cpu")

        total_keys = sum(db.get("keys", 0) for db in info_keyspace.values())

        h = int(info_stats.get("keyspace_hits", 0))
        m = int(info_stats.get("keyspace_misses", 0))
        hit_ratio = h / (h + m) if (h + m) > 0 else 0.0

        connected_clients = int(info_stats.get("connected_clients", 1))

        # Count rate-limit keys specifically
        rate_keys = 0
        sliding_keys = 0
        try:
            for key in r.scan_iter("rate_limit:*", count=100):
                rate_keys += 1
                if rate_keys > 5000:
                    break
        except Exception:
            pass
        try:
            for key in r.scan_iter("sliding_window:*", count=100):
                sliding_keys += 1
                if sliding_keys > 5000:
                    break
        except Exception:
            pass

        return {
            "memory_used_mb": info_mem.get("used_memory", 0) / (1024 * 1024),
            "total_keys": total_keys,
            "rate_limit_keys": rate_keys,
            "sliding_window_keys": sliding_keys,
            "hit_ratio": hit_ratio,
            "connected_clients": connected_clients,
            "cpu_sys": info_cpu.get("used_cpu_sys", 0),
            "commands_per_sec": info_stats.get("instantaneous_ops_per_sec", 0),
        }
    except redis.RedisError as exc:
        log.warning("get_redis_info failed: %s", exc)
        return {
            "memory_used_mb": 0,
            "total_keys": 0,
            "rate_limit_keys": 0,
            "sliding_window_keys": 0,
            "hit_ratio": 0.0,
            "connected_clients": 0,
            "cpu_sys": 0.0,
            "commands_per_sec": 0,
        }
