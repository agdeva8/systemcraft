FROM sc/stream_proc-base:latest

# State 0 (baseline): sync writes to Postgres — NO kafka. Small pool exhausts under load.
# EVENT_PROCESS_DELAY_MS=30 holds each DB connection for 30ms → at ~375 rps with
# pool=5 the demand exceeds capacity, creating measurable pool exhaustion.
ENV INGEST_MODE=sync \
    ENABLE_KAFKA=false \
    DB_POOL_SIZE=5 \
    PG_MAX_CONNECTIONS=20 \
    EVENT_PROCESS_DELAY_MS=30

COPY infra/scenarios/stream_proc/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh