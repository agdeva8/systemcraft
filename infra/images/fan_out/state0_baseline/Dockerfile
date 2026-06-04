FROM sc/fan_out-base:latest

# State 0 (baseline): Fan-out on write — fast reads, high write amplification.
# Each post fans out to ALL followers immediately via feed_entries insert.
# FANOUT_HOLD_DELAY_MS=20 simulates expensive per-row write cost.
# DB_POOL_SIZE=10 is intentionally small to exhaust under concurrent fan-out writes.
# At 50 writes/s with 1000 followers each = 50,000 feed entries/s → pool exhaustion.

ENV FANOUT_MODE=write \
    ENABLE_REDIS=false \
    REDIS_URL= \
    DB_POOL_SIZE=10 \
    DB_MIN_POOL_SIZE=5 \
    PG_MAX_CONNECTIONS=30 \
    FANOUT_HOLD_DELAY_MS=20 \
    FEED_READ_DELAY_MS=0 \
    FEED_CACHE_TTL=30

COPY infra/scenarios/fan_out/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
