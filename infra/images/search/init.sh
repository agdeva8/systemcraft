#!/bin/bash
set -e

# ── Shell config (created at runtime since .zshrc is a hidden file) ────────────
cat > /root/.zshrc <<'ZSHEOF'
HISTSIZE=10000
SAVEHIST=10000
HISTFILE=~/.zsh_history
setopt hist_ignore_dups share_history
autoload -Uz compinit && compinit
zstyle ':completion:*' menu select
PROMPT='%F{cyan}%m%f %F{yellow}%~%f %# '
alias logs='tail -f /var/log/supervisor/app.log'
alias pglogs='tail -f /var/log/supervisor/postgres.log'
alias eslogs='tail -f /var/log/supervisor/elasticsearch.log'
alias eshealth='curl -s localhost:9200/_cluster/health | python3 -m json.tool'
alias pgconn='psql -U postgres -d analytics'
alias svctl='supervisorctl'
alias svstat='supervisorctl status'
alias es_count='curl -s localhost:9200/jobs/_count | python3 -m json.tool'
export EDITOR=vim
ZSHEOF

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
    su - postgres -c "psql -c \"CREATE DATABASE analytics;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d analytics -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── Elasticsearch config ──────────────────────────────────────────────────────
SEARCH_MODE="${SEARCH_MODE:-postgres}"
ENABLE_ES="false"
if [ "$SEARCH_MODE" = "elasticsearch" ] || [ "$SEARCH_MODE" = "elasticsearch_stale" ]; then
    ENABLE_ES="true"
fi

ES_HEAP="${ES_HEAP:-512m}"

# Override ES config with heap size
cat > /opt/elasticsearch/config/jvm.options.d/heap.options <<EOFESJVM
-Xms${ES_HEAP}
-Xmx${ES_HEAP}
EOFESJVM

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/analytics}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/analytics"
fi
cat > /etc/app_env <<EOFENV
export SEARCH_MODE="${SEARCH_MODE}"
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-20}"
export ELASTICSEARCH_URL="${ELASTICSEARCH_URL:-http://localhost:9200}"
export ES_REFRESH_INTERVAL="${ES_REFRESH_INTERVAL:-1s}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
EOFENV
chmod 644 /etc/app_env

# ── Generate supervisor program configs ───────────────────────────────────────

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

# Elasticsearch — priority=15 (only if SEARCH_MODE requires it)
ES_AUTOSTART="true"
if [ "$ENABLE_ES" != "true" ]; then
    ES_AUTOSTART="false"
fi
cat > /etc/supervisor/conf.d/elasticsearch.conf <<EOFESSUP
[program:elasticsearch]
command=/opt/elasticsearch/bin/elasticsearch
user=elasticsearch
autostart=${ES_AUTOSTART}
autorestart=true
priority=15
startretries=10
startsecs=30
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/elasticsearch.log
stderr_logfile=/var/log/supervisor/elasticsearch.log
environment=ES_JAVA_HOME="${ES_JAVA_HOME}",JAVA_HOME="${JAVA_HOME}"
EOFESSUP

# App — priority=30 (sources /etc/app_env for env injection)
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

# PTY bridge for interactive terminals — priority=5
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
