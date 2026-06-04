FROM sc/rate_limiting-base:latest

# State 0 (baseline): No rate limiting. Backend latency 100ms per request.
# At ~200 req/s with ~40 default threadpool threads, backend saturates →
# p99 latency > 200ms, timeouts > 1%.
# Redis is running but RATE_LIMITER=noop — all traffic passes through.
ENV RATE_LIMITER=noop \
    REDIS_URL=redis://localhost:6379 \
    BACKEND_LATENCY_MS=100 \
    TOKEN_BUCKET_SIZE=50 \
    TOKEN_BUCKET_WINDOW_S=1 \
    SLIDING_WINDOW_SIZE=100 \
    SLIDING_WINDOW_MS=1000 \
    REDIS_MAXMEMORY=64mb \
    LOG_SAMPLE_RATE=200
