#!/bin/bash
set -e

export POSTGRES_HOST_AUTH_METHOD=trust
export POSTGRES_DB=${POSTGRES_DB:-urlshortener}

python3 /term_service.py &

exec docker-entrypoint.sh postgres \
    -c max_connections=${PG_MAX_CONNECTIONS:-100} \
    -c shared_buffers=${PG_SHARED_BUFFERS:-32MB} \
    -c listen_addresses='*'