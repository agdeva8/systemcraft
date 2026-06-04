FROM sc/write_scaling-base:latest

# State0: synchronous writes to Postgres — no Redis, no LSM.
# Connection pool exhausts under concurrent write load at ~2000 req/s.
ENV WRITE_MODE=sync
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pastebin
ENV DB_POOL_SIZE=20
ENV DB_MIN_POOL_SIZE=5
ENV PG_MAX_CONNECTIONS=25
ENV PG_SHARED_BUFFERS=32MB
ENV REDIS_ENABLED=false
ENV ENABLE_LSM=false
ENV LOG_SAMPLE_RATE=1
