#!/bin/sh
set -e

python3 /term_service.py &

exec redis-server \
    --bind 0.0.0.0 :: \
    --maxmemory ${REDIS_MAXMEMORY:-100mb} \
    --maxmemory-policy ${REDIS_MAXMEMORY_POLICY:-allkeys-lru}