FROM sc/rate_limiting-base:latest

# State 1 (token_bucket): Redis atomic DECR + per-window TTL per client.
# 50 tokens/sec/client. At 200 req/s with 6 clients, all pass in steady state.
# Fixed-window boundary (floor(now_s)) allows burst unfairness:
# client sends 50 at t=0.99s (window 0) + 50 at t=1.01s (window 1) →
# 100 req in 20ms effective, bypassing the limit.
# Hard cutoff: DECR returns < 0 → immediate 429 response.
ENV RATE_LIMITER=token_bucket \
    REDIS_URL=redis://localhost:6379 \
    TOKEN_BUCKET_SIZE=50 \
    TOKEN_BUCKET_WINDOW_S=1 \
    BACKEND_LATENCY_MS=10 \
    SLIDING_WINDOW_SIZE=100 \
    SLIDING_WINDOW_MS=1000 \
    REDIS_MAXMEMORY=64mb \
    LOG_SAMPLE_RATE=200
