#!/bin/bash
# Bake PostgreSQL data + schema into the image so container start skips initdb.
set -e

PGDATA=/var/lib/postgresql/15/main
PG_CONFIG=/etc/postgresql/postgresql.conf

mkdir -p /etc/postgresql
cat > "$PG_CONFIG" <<EOFPG
listen_addresses = '*'
port = 5432
max_connections = ${PG_MAX_CONNECTIONS:-100}
shared_buffers = '${PG_SHARED_BUFFERS:-64MB}'
effective_cache_size = '${PG_EFFECTIVE_CACHE:-256MB}'
work_mem = '${PG_WORK_MEM:-4MB}'
maintenance_work_mem = '${PG_MAINTENANCE_WORK_MEM:-32MB}'
max_prepared_transactions = ${PG_MAX_PREPARED_TXNS:-50}
EOFPG

if [ -f "$PGDATA/PG_VERSION" ]; then
  echo "Postgres data directory already initialized — skipping preinit"
  exit 0
fi

mkdir -p "$PGDATA"
chown -R postgres:postgres "$PGDATA"

su - postgres -c "/usr/lib/postgresql/15/bin/initdb -D $PGDATA --auth-host=trust --auth-local=trust"

cat > "$PGDATA/pg_hba.conf" <<EOFHBA
local   all             postgres                                trust
local   all             all                                     trust
host    all             all             127.0.0.1/32            trust
host    all             all             ::1/128                 trust
EOFHBA

su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA -o '-c config_file=$PG_CONFIG' -w start"

for i in $(seq 1 20); do
  if su - postgres -c "psql -c 'SELECT 1'" &>/dev/null; then break; fi
  sleep 0.25
done

su - postgres -c "psql -c \"CREATE DATABASE consistency;\""

if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
  echo "Loading init.sql at image build time..."
  su - postgres -c "psql -d consistency -f /docker-entrypoint-initdb.d/init.sql"
fi

su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA -w stop"
echo "Postgres preinit complete"
