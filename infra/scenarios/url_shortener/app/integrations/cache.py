import os

if os.getenv("REDIS_URL"):
    from backends.redis_cache import (
        get_cached_url,
        set_cached_url,
        delete_cached_url,
        get_cache_stats,
    )
else:
    from backends.no_cache import (
        get_cached_url,
        set_cached_url,
        delete_cached_url,
        get_cache_stats,
    )
