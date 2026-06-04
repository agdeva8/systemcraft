FROM sc/stream_proc-base:latest

# State 2 (at-least-once demo): async produce+consume with deliberate consumer
# crashes BEFORE committing offsets.  On restart the consumer re-reads
# uncommitted messages — duplicates appear in event_counts.
#
# ENABLE_AT_LEAST_ONCE_DEMO=true  — consumer crashes deliberately every N msgs
# CONSUMER_CRASH_EVERY_N=500      — crash after 500 messages (before commit)
# KAFKA_PARTITIONS=6              — 6 partitions for parallel consumption
# KAFKA_CONSUMERS=6               — 6 consumers (one per partition)
# DB_POOL_SIZE=20                 — enough for batch writes from 6 consumers

ENV INGEST_MODE=async \
    ENABLE_KAFKA=true \
    ENABLE_AT_LEAST_ONCE_DEMO=true \
    CONSUMER_CRASH_EVERY_N=500 \
    KAFKA_PARTITIONS=6 \
    KAFKA_CONSUMERS=6 \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100

COPY infra/scenarios/stream_proc/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
