#!/bin/bash
set -e

# ── PostgreSQL config ──────────────────────────────────────────────────────────
PG_CONFIG=/etc/postgresql/postgresql.conf
cat > $PG_CONFIG <<EOFPG
listen_addresses = '*'
port = 5432
max_connections = ${PG_MAX_CONNECTIONS:-100}
shared_buffers = '${PG_SHARED_BUFFERS:-64MB}'
effective_cache_size = '${PG_EFFECTIVE_CACHE:-256MB}'
work_mem = '${PG_WORK_MEM:-4MB}'
maintenance_work_mem = '${PG_MAINTENANCE_WORK_MEM:-32MB}'
max_prepared_transactions = ${PG_MAX_PREPARED_TXNS:-50}
log_min_duration_statement = ${PG_LOG_DURATION:-50}
log_connections = ${PG_LOG_CONNECTIONS:-on}
log_disconnections = ${PG_LOG_DISCONNECTIONS:-on}
log_lock_waits = ${PG_LOG_LOCK_WAITS:-on}
deadlock_timeout = ${PG_DEADLOCK_TIMEOUT:-1s}
EOFPG

# ── PostgreSQL init (first run only) ──────────────────────────────────────────
PGDATA=/var/lib/postgresql/15/main
if [ ! -f "$PGDATA/PG_VERSION" ]; then
    mkdir -p "$PGDATA"
    chown -R postgres:postgres "$PGDATA"
    su - postgres -c "/usr/lib/postgresql/15/bin/initdb -D $PGDATA --auth-host=trust --auth-local=trust"
    cat > $PGDATA/pg_hba.conf <<EOFHBA
local   all             postgres                                trust
local   all             all                                     trust
host    all             all             127.0.0.1/32            trust
host    all             all             ::1/128                 trust
EOFHBA
    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA -o '-c config_file=$PG_CONFIG' start"

    for i in $(seq 1 10); do
        if su - postgres -c "psql -c 'SELECT 1'" &>/dev/null; then break; fi
        sleep 0.5
    done

    # Create database
    su - postgres -c "psql -c \"CREATE DATABASE consistency;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d consistency -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

# All-in-one Docker container: postgres is always on localhost
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/consistency}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/consistency"
fi
cat > /etc/app_env <<EOFENV
export TRANSFER_MODE="${TRANSFER_MODE:-no_txn}"
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-20}"
export POOL_CHECKOUT_TIMEOUT="${POOL_CHECKOUT_TIMEOUT:-5.0}"
export PG_MAX_CONNECTIONS="${PG_MAX_CONNECTIONS:-100}"
export PG_MAX_PREPARED_TXNS="${PG_MAX_PREPARED_TXNS:-50}"
export TWO_PC_HOLD_MS="${TWO_PC_HOLD_MS:-100}"
export RACE_WINDOW_MS="${RACE_WINDOW_MS:-15}"
export SAGA_CREDIT_FAILURE_RATE="${SAGA_CREDIT_FAILURE_RATE:-0.15}"
export HOT_ACCOUNTS="${HOT_ACCOUNTS:-account_A,account_B,account_C,account_D}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
EOFENV
chmod 644 /etc/app_env

# ── Generate supervisor program configs from env ──────────────────────────────

# Postgres — priority=10
cat > /etc/supervisor/conf.d/postgres.conf <<EOFPGSUP
[program:postgres]
command=/usr/lib/postgresql/15/bin/postgres -D $PGDATA -c config_file=$PG_CONFIG
user=postgres
autostart=true
autorestart=true
priority=10
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/postgres.log
stderr_logfile=/var/log/supervisor/postgres.log
EOFPGSUP

# App — priority=30 (sources /etc/app_env for reliable env injection)
cat > /etc/supervisor/conf.d/app.conf <<EOFAPPSUP
[program:app]
command=/bin/bash -c ". /etc/app_env && exec uvicorn main:app --host :: --port 8080"
user=root
autostart=true
autorestart=true
priority=30
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/app.log
stderr_logfile=/var/log/supervisor/app.log
EOFAPPSUP

# ── PTY bridge for interactive terminals ───────────────────────────────────────
cat > /etc/supervisor/conf.d/term_service.conf <<'EOFTERM'
[program:term_service]
command=python3 /term_service.py
user=root
autostart=true
autorestart=true
priority=5
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/term_service.log
stderr_logfile=/var/log/supervisor/term_service.log
EOFTERM

# ── Start supervisord ─────────────────────────────────────────────────────────
exec supervisord -c /etc/supervisor/supervisord.conf -n
