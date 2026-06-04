FROM sc/fan_out-base:latest

# State 1 (fan-out on read): No pre-computation at write time.
# Post writes are fast (no amplification), but reads are slow.
# At read time, join follows→posts for all followed users.
# FEED_READ_DELAY_MS=30 simulates expensive query per followed user.
# With 1000 follows, a feed read queries 1000 users' posts.
# DB_POOL_SIZE=15 allows reads to proceed but p99 spikes under concurrent reads.

ENV FANOUT_MODE=read \
    ENABLE_REDIS=false \
    REDIS_URL= \
    DB_POOL_SIZE=15 \
    DB_MIN_POOL_SIZE=5 \
    PG_MAX_CONNECTIONS=40 \
    FANOUT_HOLD_DELAY_MS=0 \
    FEED_READ_DELAY_MS=30 \
    FEED_CACHE_TTL=30

COPY infra/scenarios/fan_out/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
