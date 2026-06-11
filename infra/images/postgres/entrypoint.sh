#!/bin/bash
set -e

export POSTGRES_HOST_AUTH_METHOD=trust
export POSTGRES_DB=${POSTGRES_DB:-urlshortener}

# Select the scenario seed SQL (runs via initdb.d on first boot, PGDATA empty)
SC_SCENARIO=${SC_SCENARIO:-url_shortener}
if [ -f "/sc-init/${SC_SCENARIO}.sql" ]; then
    cp "/sc-init/${SC_SCENARIO}.sql" /docker-entrypoint-initdb.d/01_init.sql
else
    echo "WARNING: no seed SQL for scenario '${SC_SCENARIO}' — booting with empty ${POSTGRES_DB}"
fi

python3 /term_service.py &

exec docker-entrypoint.sh postgres \
    -c max_connections=${PG_MAX_CONNECTIONS:-100} \
    -c shared_buffers=${PG_SHARED_BUFFERS:-32MB} \
    -c listen_addresses='*'