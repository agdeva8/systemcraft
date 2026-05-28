FROM sc/url_shortener-base:latest

# State 2: Same as state1 but CACHE_TTL=300 is already the trigger
# The fix: add TTL jitter (randomize TTL between 240-360 instead of fixed 300)
ENV PG_MAX_CONNECTIONS=20 \
    PG_SHARED_BUFFERS=32MB \
    DB_POOL_SIZE=5 \
    DB_MAX_OVERFLOW=0 \
    ENABLE_REDIS=true \
    REDIS_URL="redis://localhost:6379" \
    REDIS_MAXMEMORY=64mb \
    CACHE_TTL=300

COPY infra/shared/postgres/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
