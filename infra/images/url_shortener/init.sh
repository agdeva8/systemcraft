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
    # Set postgres password and update pg_hba.conf for password auth
    cat > $PGDATA/pg_hba.conf <<EOFHBA
local   all             postgres                                trust
local   all             all                                     trust
host    all             all             127.0.0.1/32            trust
host    all             all             ::1/128                 trust
EOFHBA
    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA -o '-c config_file=$PG_CONFIG' start"

    # Wait for postgres to be ready
    for i in $(seq 1 10); do
        if su - postgres -c "psql -c 'SELECT 1'" &>/dev/null; then break; fi
        sleep 0.5
    done

    # Create database
    su - postgres -c "psql -c \"CREATE DATABASE urlshortener;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d urlshortener -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── App environment ────────────────────────────────────────────────────────────
# Remove stale app_env.conf from older image builds that could break supervisord
rm -f /etc/supervisor/conf.d/app_env.conf
# Environment is embedded directly in app.conf below.

# ── Redis config ───────────────────────────────────────────────────────────────
cat > /etc/redis/redis.conf <<EOFREDIS
port 6379
bind 127.0.0.1
maxmemory ${REDIS_MAXMEMORY:-100mb}
maxmemory-policy ${REDIS_MAXMEMORY_POLICY:-allkeys-lru}
loglevel notice
EOFREDIS

# ── Generate supervisor program configs from env ──────────────────────────────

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

# Write app env to a file — sourced by the app command so supervisord never
# has to parse environment= values with special characters (://, etc.)
# All-in-one Docker container: postgres is always on localhost (never Fly .internal)
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/urlshortener}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/urlshortener"
fi
cat > /etc/app_env <<EOFENV
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-5}"
export DB_MAX_OVERFLOW="${DB_MAX_OVERFLOW:-0}"
export REDIS_URL="${REDIS_URL:-}"
export CACHE_TTL="${CACHE_TTL:-300}"
export HOT_KEY="${HOT_KEY:-}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
EOFENV
chmod 644 /etc/app_env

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
    AUTOSTART="true"
else
    AUTOSTART="false"
fi
# Also write redis config so it can be started on-demand via supervisorctl
cat > /etc/supervisor/conf.d/redis.conf <<EOFREDSUP
[program:redis]
command=redis-server /etc/redis/redis.conf
user=root
autostart=${AUTOSTART}
autorestart=true
priority=20
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/redis.log
stderr_logfile=/var/log/supervisor/redis.log
EOFREDSUP

# ── PTY bridge for interactive terminals (used by Fly.io backend) ────────────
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
