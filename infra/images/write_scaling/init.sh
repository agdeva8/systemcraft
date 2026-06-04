#!/bin/bash
set -e

# ── PostgreSQL config ──────────────────────────────────────────────────────────
PG_CONFIG=/etc/postgresql/postgresql.conf
cat > $PG_CONFIG <<EOFPG
listen_addresses = '127.0.0.1'
port = 5432
max_connections = ${PG_MAX_CONNECTIONS:-25}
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
    su - postgres -c "psql -c \"CREATE DATABASE pastebin;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d pastebin -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── Redis config ──────────────────────────────────────────────────────────────
REDIS_ENABLED="${REDIS_ENABLED:-false}"
WRITE_MODE="${WRITE_MODE:-sync}"

if [ "$WRITE_MODE" = "async" ] || [ "$WRITE_MODE" = "lsm" ]; then
    REDIS_ENABLED=true
fi

if [ "$REDIS_ENABLED" = "true" ]; then
    REDIS_MAXMEMORY="${REDIS_MAXMEMORY:-64mb}"
    REDIS_CONFIG=/etc/redis/redis.conf
    cat > $REDIS_CONFIG <<EOFREDIS
bind 127.0.0.1
port 6379
maxmemory ${REDIS_MAXMEMORY}
maxmemory-policy allkeys-lru
save ""
appendonly no
daemonize no
EOFREDIS
    echo "Redis configured: maxmemory=$REDIS_MAXMEMORY"
else
    echo "Redis disabled"
fi

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

# All-in-one Docker container: services are on localhost
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/pastebin}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/pastebin"
fi

REDIS_CONN="${REDIS_URL:-redis://localhost:6379}"

cat > /etc/app_env <<EOFENV
export WRITE_MODE="${WRITE_MODE:-sync}"
export DATABASE_URL="${DB_URL}"
export REDIS_URL="${REDIS_CONN}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-20}"
export DB_MIN_POOL_SIZE="${DB_MIN_POOL_SIZE:-5}"
export QUEUE_BATCH_SIZE="${QUEUE_BATCH_SIZE:-20}"
export QUEUE_POLL_INTERVAL_MS="${QUEUE_POLL_INTERVAL_MS:-50}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
export ENABLE_LSM="${ENABLE_LSM:-false}"
export CAS_MEMTABLE_FLUSH_SIZE="${CAS_MEMTABLE_FLUSH_SIZE:-1000}"
export CAS_MINOR_COMPACTION_INTERVAL="${CAS_MINOR_COMPACTION_INTERVAL:-5000}"
export CAS_MAJOR_COMPACTION_INTERVAL="${CAS_MAJOR_COMPACTION_INTERVAL:-20000}"
export CAS_COMPACTION_IO_DELAY_MS="${CAS_COMPACTION_IO_DELAY_MS:-200}"
export CAS_MAJOR_COMPACTION_IO_DELAY_MS="${CAS_MAJOR_COMPACTION_IO_DELAY_MS:-800}"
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

# Redis — priority=10, autostart only when enabled
REDIS_AUTOSTART="true"
if [ "$REDIS_ENABLED" != "true" ]; then
    REDIS_AUTOSTART="false"
fi
cat > /etc/supervisor/conf.d/redis.conf <<EOFREDISSUP
[program:redis]
command=redis-server ${REDIS_CONFIG:-/etc/redis/redis.conf}
user=root
autostart=${REDIS_AUTOSTART}
autorestart=true
priority=10
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/redis.log
stderr_logfile=/var/log/supervisor/redis.log
EOFREDISSUP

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
