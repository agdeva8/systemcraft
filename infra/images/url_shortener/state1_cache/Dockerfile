FROM sc/url_shortener-base:latest

# State 1: Postgres + App + Redis (cache-aside pattern)
# Postgres max_connections=20, app DB_POOL_SIZE=5 → minimal DB load with cache
# Fixed CACHE_TTL=300 → all keys expire at once at t=4min (seeds thundering herd)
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
