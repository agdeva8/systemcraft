FROM sc/stream_proc-base:latest

# State 1 (kafka): async produce+consume. 6 partitions, 6 consumers decouple writes.
ENV INGEST_MODE=async \
    ENABLE_KAFKA=true \
    KAFKA_PARTITIONS=6 \
    KAFKA_CONSUMERS=6 \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100

COPY infra/scenarios/stream_proc/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh