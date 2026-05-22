import logging
import os

import redis

log = logging.getLogger("urlshortener")

# CACHE_TTL is tunable via env var. All keys expire at the same time when TTL is
# identical — this is what causes the thundering herd in state2_thundering_herd.
CACHE_TTL = int(os.getenv("CACHE_TTL", "300"))

_client = None
_hits = 0
_misses = 0


def _get_client():
    global _client
    if _client is None:
        url = os.getenv("REDIS_URL")
        _client = redis.Redis.from_url(url, decode_responses=True)
    return _client


def get_cached_url(short_code):
    global _hits, _misses
    try:
        val = _get_client().get(short_code)
        if val is not None:
            _hits += 1
            return val
        _misses += 1
        return None
    except redis.RedisError as e:
        log.warning("Redis get failed for %s: %s — treating as cache miss", short_code, e)
        _misses += 1
        return None


def set_cached_url(short_code, url):
    try:
        _get_client().setex(short_code, CACHE_TTL, url)
    except redis.RedisError as e:
        log.warning("Redis set failed for %s: %s", short_code, e)


def delete_cached_url(short_code):
    try:
        _get_client().delete(short_code)
    except redis.RedisError as e:
        log.warning("Redis delete failed for %s: %s", short_code, e)


def get_cache_stats():
    total = _hits + _misses
    hit_ratio = (_hits / total) if total > 0 else 0.0
    memory_mb = 0
    total_keys = 0
    server_hit_ratio = None
    try:
        client = _get_client()
        info_mem = client.info("memory")
        memory_mb = info_mem.get("used_memory", 0) / (1024 * 1024)
        info_keyspace = client.info("keyspace")
        for db_info in info_keyspace.values():
            total_keys += db_info.get("keys", 0)
        info_stats = client.info("stats")
        h = int(info_stats.get("keyspace_hits", 0))
        m = int(info_stats.get("keyspace_misses", 0))
        if h + m > 0:
            server_hit_ratio = h / (h + m)
    except redis.RedisError:
        pass
    return {
        "hit_ratio": hit_ratio,
        "memory_mb": memory_mb,
        "total_keys": total_keys,
        "hits": _hits,
        "misses": _misses,
        "server_hit_ratio": server_hit_ratio,
    }


def get_redis_cpu():
    try:
        cpu_info = _get_client().info("cpu")
        return cpu_info.get("used_cpu_sys", 0)
    except redis.RedisError:
        return 0


def preseed_hot_key(short_code, url):
    """Pre-seed a key with the standard TTL — used by state3_hotkey startup."""
    try:
        _get_client().setex(short_code, CACHE_TTL, url)
        log.info("Pre-seeded hot key '%s' (TTL=%ds)", short_code, CACHE_TTL)
    except redis.RedisError as e:
        log.warning("Failed to pre-seed hot key %s: %s", short_code, e)
