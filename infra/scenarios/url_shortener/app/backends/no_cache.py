# No-op cache — all requests go directly to Postgres.
# Active when REDIS_URL is not set (state0_baseline).

def get_cached_url(short_code):
    return None  # always a cache miss


def set_cached_url(short_code, url):
    pass  # nothing to store


def delete_cached_url(short_code):
    pass


def get_cache_stats():
    return {"hit_ratio": 0.0, "memory_mb": 0, "total_keys": 0, "hits": 0, "misses": 0}
