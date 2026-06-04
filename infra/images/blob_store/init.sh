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
    su - postgres -c "psql -c \"CREATE DATABASE blobstore;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d blobstore -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

# All-in-one Docker container: postgres + localstack are always on localhost
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/blobstore}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/blobstore"
fi
cat > /etc/app_env <<EOFENV
export UPLOAD_MODE="${UPLOAD_MODE:-direct}"
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-20}"
export DB_MIN_POOL_SIZE="${DB_MIN_POOL_SIZE:-5}"
export S3_ENDPOINT="${S3_ENDPOINT:-http://localhost:4566}"
export S3_BUCKET="${S3_BUCKET:-blobs}"
export S3_REGION="${S3_REGION:-us-east-1}"
export PRESIGNED_URL_EXPIRY="${PRESIGNED_URL_EXPIRY:-3600}"
export CDN_BASE_URL="${CDN_BASE_URL:-}"
export CDN_CACHE_TTL="${CDN_CACHE_TTL:-300}"
export MAX_UPLOAD_SIZE_MB="${MAX_UPLOAD_SIZE_MB:-50}"
export MEMORY_OOM_THRESHOLD_MB="${MEMORY_OOM_THRESHOLD_MB:-200}"
export SIMULATE_UPLOAD_DELAY_MS="${SIMULATE_UPLOAD_DELAY_MS:-0}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
export ENABLE_CDN="${ENABLE_CDN:-false}"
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

# LocalStack — priority=20
cat > /etc/supervisor/conf.d/localstack.conf <<EOFLS_SUP
[program:localstack]
command=localstack start --host
environment=LOCALSTACK_HOST=0.0.0.0,SERVICES=s3,EDGE_PORT=4566,GATEWAY_LISTEN=0.0.0.0:4566
user=root
autostart=true
autorestart=true
priority=20
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/localstack.log
stderr_logfile=/var/log/supervisor/localstack.log
EOFLS_SUP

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

# CDN (nginx reverse proxy) — enabled only when ENABLE_CDN=true
if [ "${ENABLE_CDN:-false}" = "true" ]; then
    CDN_AUTOSTART="true"
else
    CDN_AUTOSTART="false"
fi

# Always write nginx config so it can be started on-demand via supervisorctl
cat > /etc/nginx/nginx.conf <<'EOFNGINX'
user root;
worker_processes 2;
pid /var/run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    sendfile on;
    tcp_nopush on;
    keepalive_timeout 65;

    # Simulate CDN — cache blobs fetched from S3
    proxy_cache_path /var/cache/nginx levels=1:2 keys_zone=cdn_cache:10m max_size=100m inactive=10m;
    proxy_cache_key "$scheme$request_method$host$request_uri";
    proxy_cache_valid 200 5m;
    proxy_cache_valid 404 1m;

    # CORS — allow direct client requests
    add_header Access-Control-Allow-Origin *;
    add_header Access-Control-Allow-Methods "GET,PUT,POST,DELETE,OPTIONS";
    add_header Access-Control-Allow-Headers "Content-Type,Authorization";

    # Origin S3 (LocalStack)
    upstream s3_origin {
        server 127.0.0.1:4566;
    }

    server {
        listen 80 default_server;

        # Blob download — cache and proxy to S3
        location /blobs/ {
            proxy_pass http://s3_origin/;
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_cache cdn_cache;
            proxy_cache_key "$request_uri";
            proxy_cache_valid 200 ${CDN_CACHE_TTL:-300}s;
            proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
            add_header X-CDN-Cache-Status $upstream_cache_status;
            add_header X-CDN-Origin-Protected "true";

            # Origin protection: block direct S3 access
            # Only the CDN (localhost) can reach S3
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        }

        # Health check for CDN
        location /cdn-health {
            return 200 "CDN OK\n";
            add_header Content-Type text/plain;
        }
    }
}
EOFNGINX

cat > /etc/supervisor/conf.d/nginx.conf <<EOFNGINXSUP
[program:nginx]
command=nginx -g "daemon off;"
user=root
autostart=${CDN_AUTOSTART}
autorestart=true
priority=25
startretries=3
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/nginx.log
stderr_logfile=/var/log/supervisor/nginx.log
EOFNGINXSUP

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
