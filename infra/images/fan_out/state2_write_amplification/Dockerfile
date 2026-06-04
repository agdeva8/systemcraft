FROM sc/fan_out-base:latest

# State 2 (hybrid / write amplification): Fan-out on write to pre-computed
# feed_entries + Redis cache for feeds. Eventual consistency tradeoff.
# Redis caches pre-computed feeds with FEED_CACHE_TTL=30s — followers may see
# stale feeds for up to 30s. Write amplification still present but reads are fast.
# FANOUT_HOLD_DELAY_MS=10 keeps writes moderately expensive.
# DB_POOL_SIZE=20 accommodates concurrent writes + read fallbacks.

ENV FANOUT_MODE=hybrid \
    ENABLE_REDIS=true \
    REDIS_URL=redis://localhost:6379/0 \
    DB_POOL_SIZE=20 \
    DB_MIN_POOL_SIZE=10 \
    PG_MAX_CONNECTIONS=60 \
    FANOUT_HOLD_DELAY_MS=10 \
    FEED_READ_DELAY_MS=0 \
    FEED_CACHE_TTL=30

COPY infra/scenarios/fan_out/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
