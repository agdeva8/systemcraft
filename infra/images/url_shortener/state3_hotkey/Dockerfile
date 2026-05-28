FROM sc/url_shortener-base:latest

# State 3: Postgres + App + Redis with HOT_KEY pattern
# One URL gets disproportionate traffic, Redis CPU spikes
ENV PG_MAX_CONNECTIONS=20 \
    PG_SHARED_BUFFERS=32MB \
    DB_POOL_SIZE=5 \
    DB_MAX_OVERFLOW=0 \
    ENABLE_REDIS=true \
    REDIS_URL="redis://localhost:6379" \
    REDIS_MAXMEMORY=64mb \
    CACHE_TTL=3600 \
    HOT_KEY="abc123"

COPY infra/shared/postgres/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
