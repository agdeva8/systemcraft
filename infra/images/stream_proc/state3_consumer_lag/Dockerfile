FROM sc/stream_proc-base:latest

# State 3 (consumer_lag): async produce+consume. 6 partitions, ONLY 1 consumer.
# The single consumer must drain all 6 partitions — at high ingest rates it
# cannot keep up, and consumer lag accumulates monotonically.
# Fix: scale consumers back to 6 via POST /control/consumers {"count": 6}
ENV INGEST_MODE=async \
    ENABLE_KAFKA=true \
    KAFKA_PARTITIONS=6 \
    KAFKA_CONSUMERS=1 \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100

COPY infra/scenarios/stream_proc/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
