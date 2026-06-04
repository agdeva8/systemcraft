FROM sc/rate_limiting-base:latest

# State 2 (sliding_window): Redis sorted set per client tracks request
# timestamps in a 1-second window. More accurate than fixed window, but
# the ZADD+ZREMRANGEBYSCORE+ZCARD sequence is NOT atomic.
#
# Race condition (the intended failure):
#   Instance A: ZADD key t=1500 → ZCARD → count=100 → allowed
#   Instance B: ZADD key t=1501 → ZCARD → count=100 → allowed
#   (both see count=100 before the other's ZADD is visible)
#   → effective rate > 100/s even though limit=100
#
# The student fixes this with Redis Lua scripting (EVAL) or MULTI/EXEC
# to make the check-and-increment atomic.
ENV RATE_LIMITER=sliding_window \
    REDIS_URL=redis://localhost:6379 \
    SLIDING_WINDOW_SIZE=100 \
    SLIDING_WINDOW_MS=1000 \
    BACKEND_LATENCY_MS=10 \
    TOKEN_BUCKET_SIZE=50 \
    TOKEN_BUCKET_WINDOW_S=1 \
    REDIS_MAXMEMORY=64mb \
    LOG_SAMPLE_RATE=200
