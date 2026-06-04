#!/bin/bash
set -e

# ── PostgreSQL config ──────────────────────────────────────────────────────────
PG_CONFIG=/etc/postgresql/postgresql.conf
cat > $PG_CONFIG <<EOFPG
listen_addresses = '*'
port = 5432
max_connections = ${PG_MAX_CONNECTIONS:-100}
shared_buffers = '${PG_SHARED_BUFFERS:-32MB}'
effective_cache_size = '${PG_EFFECTIVE_CACHE:-128MB}'
work_mem = '${PG_WORK_MEM:-2MB}'
maintenance_work_mem = '${PG_MAINTENANCE_WORK_MEM:-16MB}'
log_min_duration_statement = ${PG_LOG_DURATION:-100}
log_connections = ${PG_LOG_CONNECTIONS:-on}
log_disconnections = ${PG_LOG_DISCONNECTIONS:-on}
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
    su - postgres -c "psql -c \"CREATE DATABASE fanout;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d fanout -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── Redis config ───────────────────────────────────────────────────────────────
cat > /etc/redis/redis.conf <<EOFREDIS
port 6379
bind 127.0.0.1
maxmemory ${REDIS_MAXMEMORY:-100mb}
maxmemory-policy ${REDIS_MAXMEMORY_POLICY:-allkeys-lru}
loglevel notice
EOFREDIS

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

# Build DATABASE_URL with localhost (all-in-one container model)
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/fanout}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/fanout"
fi

# Build REDIS_URL
REDIS_CONN="${REDIS_URL:-redis://localhost:6379/0}"

cat > /etc/app_env <<EOFENV
export FANOUT_MODE="${FANOUT_MODE:-write}"
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-10}"
export DB_MIN_POOL_SIZE="${DB_MIN_POOL_SIZE:-5}"
export POOL_CHECKOUT_TIMEOUT="${POOL_CHECKOUT_TIMEOUT:-3.0}"
export REDIS_URL="${REDIS_CONN}"
export ENABLE_REDIS="${ENABLE_REDIS:-false}"
export FANOUT_HOLD_DELAY_MS="${FANOUT_HOLD_DELAY_MS:-0}"
export FEED_READ_DELAY_MS="${FEED_READ_DELAY_MS:-0}"
export FEED_CACHE_TTL="${FEED_CACHE_TTL:-30}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
EOFENV
chmod 644 /etc/app_env

# ── Generate supervisor program configs ────────────────────────────────────────

# Postgres — always enabled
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

# App — always enabled (sources /etc/app_env for reliable env injection)
cat > /etc/supervisor/conf.d/app.conf <<EOFAPPSUP
[program:app]
command=/bin/bash -c ". /etc/app_env && exec uvicorn main:app --host 0.0.0.0 --port 8080"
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

# Redis — enabled only when ENABLE_REDIS=true
if [ "${ENABLE_REDIS:-false}" = "true" ]; then
    REDIS_AUTOSTART="true"
else
    REDIS_AUTOSTART="false"
fi
cat > /etc/supervisor/conf.d/redis.conf <<EOFREDSUP
[program:redis]
command=redis-server /etc/redis/redis.conf
user=root
autostart=${REDIS_AUTOSTART}
autorestart=true
priority=20
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/redis.log
stderr_logfile=/var/log/supervisor/redis.log
EOFREDSUP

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
