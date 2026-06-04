FROM sc/write_scaling-base:latest

# State2: LSM-tree write path with simulated compaction I/O spikes.
# Writes go through commit log -> memtable -> SSTable flush -> periodic compaction.
# Under sustained write load, compaction triggers cause p99 latency spikes.
ENV WRITE_MODE=lsm
ENV DATABASE_URL=postgresql://postgres:postgres@localhost:5432/pastebin
ENV REDIS_URL=redis://localhost:6379
ENV DB_POOL_SIZE=10
ENV DB_MIN_POOL_SIZE=3
ENV PG_MAX_CONNECTIONS=30
ENV PG_SHARED_BUFFERS=32MB
ENV REDIS_ENABLED=true
ENV REDIS_MAXMEMORY=64mb
ENV ENABLE_LSM=true
ENV CAS_MEMTABLE_FLUSH_SIZE=1000
ENV CAS_MINOR_COMPACTION_INTERVAL=5000
ENV CAS_MAJOR_COMPACTION_INTERVAL=20000
ENV CAS_COMPACTION_IO_DELAY_MS=200
ENV CAS_MAJOR_COMPACTION_IO_DELAY_MS=800
ENV LOG_SAMPLE_RATE=1
