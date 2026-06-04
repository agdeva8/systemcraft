FROM sc/write_scaling-base:latest

# State1: Redis async queue decouples writes from the request path.
# Writes push to Redis list and return immediately (p99 < 50ms).
# Background worker batch-writes to Postgres.
ENV WRITE_MODE=async
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pastebin
ENV REDIS_URL=redis://localhost:6379
ENV DB_POOL_SIZE=5
ENV DB_MIN_POOL_SIZE=2
ENV PG_MAX_CONNECTIONS=20
ENV PG_SHARED_BUFFERS=32MB
ENV REDIS_ENABLED=true
ENV REDIS_MAXMEMORY=64mb
ENV QUEUE_BATCH_SIZE=20
ENV QUEUE_POLL_INTERVAL_MS=50
ENV ENABLE_LSM=false
ENV LOG_SAMPLE_RATE=1
