FROM sc/url_shortener-base:latest

# State 0: Postgres + App (no Redis)
# Postgres max_connections=100, app DB_POOL_SIZE=95 → connection exhaustion at ~3000 req/s
ENV PG_MAX_CONNECTIONS=100 \
    PG_SHARED_BUFFERS=32MB \
    DB_POOL_SIZE=95 \
    DB_MAX_OVERFLOW=0 \
    ENABLE_REDIS=false \
    CACHE_TTL=300

COPY infra/shared/postgres/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
