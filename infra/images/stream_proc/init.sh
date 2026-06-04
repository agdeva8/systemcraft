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
    su - postgres -c "psql -c \"CREATE DATABASE analytics;\""

    # Run init.sql if present
    if [ -f /docker-entrypoint-initdb.d/init.sql ]; then
        echo "Running init.sql..."
        su - postgres -c "psql -d analytics -f /docker-entrypoint-initdb.d/init.sql"
    fi

    su - postgres -c "/usr/lib/postgresql/15/bin/pg_ctl -D $PGDATA stop"
fi

# ── Kafka KRaft single-node bootstrap ────────────────────────────────────────
ENABLE_KAFKA="${ENABLE_KAFKA:-false}"

if [ "${INGEST_MODE:-async}" = "async" ] && [ "$ENABLE_KAFKA" != "true" ]; then
    ENABLE_KAFKA=true
fi

if [ "$ENABLE_KAFKA" = "true" ]; then
    KAFKA_DATA=/var/lib/kafka/data
    mkdir -p "$KAFKA_DATA"

    # Always write server.properties — idempotent, safe to overwrite on every boot
    cat > /opt/kafka/config/kraft/server.properties <<EOFKAFKA
process.roles=broker,controller
node.id=1
controller.quorum.voters=1@localhost:9093
listeners=PLAINTEXT://:9092,CONTROLLER://:9093
advertised.listeners=PLAINTEXT://localhost:9092
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
controller.listener.names=CONTROLLER
log.dirs=/var/lib/kafka/data
num.partitions=${KAFKA_PARTITIONS:-1}
offsets.topic.replication.factor=1
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
EOFKAFKA

    # Format KRaft storage only on first boot — meta.properties is the sentinel
    if [ ! -f "$KAFKA_DATA/meta.properties" ]; then
        KAFKA_CLUSTER_ID=$(/opt/kafka/bin/kafka-storage.sh random-uuid)
        echo "Generated Kafka cluster ID: $KAFKA_CLUSTER_ID"
        /opt/kafka/bin/kafka-storage.sh format -t "$KAFKA_CLUSTER_ID" -c /opt/kafka/config/kraft/server.properties
        echo "Kafka storage formatted"
    else
        echo "Kafka storage already formatted (meta.properties exists — skipping format)"
    fi
else
    echo "Kafka disabled (ENABLE_KAFKA=false, INGEST_MODE=${INGEST_MODE:-async})"
fi

# ── App environment ────────────────────────────────────────────────────────────
rm -f /etc/supervisor/conf.d/app_env.conf

# All-in-one Docker container: postgres is always on localhost
DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@localhost:5432/analytics}"
if echo "$DB_URL" | grep -q '\.internal'; then
    DB_URL="postgresql://postgres:postgres@localhost:5432/analytics"
fi
cat > /etc/app_env <<EOFENV
export INGEST_MODE="${INGEST_MODE:-async}"
export DATABASE_URL="${DB_URL}"
export DB_POOL_SIZE="${DB_POOL_SIZE:-5}"
export KAFKA_BOOTSTRAP="${KAFKA_BOOTSTRAP:-localhost:9092}"
export KAFKA_PARTITIONS="${KAFKA_PARTITIONS:-1}"
export KAFKA_CONSUMERS="${KAFKA_CONSUMERS:-1}"
export EVENT_PROCESS_DELAY_MS="${EVENT_PROCESS_DELAY_MS:-0}"
export LOG_SAMPLE_RATE="${LOG_SAMPLE_RATE:-1}"
export ENABLE_KAFKA="${ENABLE_KAFKA:-false}"
export ENABLE_AT_LEAST_ONCE_DEMO="${ENABLE_AT_LEAST_ONCE_DEMO:-false}"
export CONSUMER_CRASH_EVERY_N="${CONSUMER_CRASH_EVERY_N:-500}"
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

# Kafka — priority=10 (autostart=false in sync mode)
KAFKA_AUTOSTART="true"
if [ "$ENABLE_KAFKA" != "true" ]; then
    KAFKA_AUTOSTART="false"
fi
cat > /etc/supervisor/conf.d/kafka.conf <<EOFKAFKASUP
[program:kafka]
command=/opt/kafka/bin/kafka-server-start.sh /opt/kafka/config/kraft/server.properties
environment=KAFKA_HEAP_OPTS="-Xmx512m -Xms256m"
user=root
autostart=${KAFKA_AUTOSTART}
autorestart=true
priority=10
startretries=5
stopasgroup=true
killasgroup=true
stdout_logfile=/var/log/supervisor/kafka.log
stderr_logfile=/var/log/supervisor/kafka.log
EOFKAFKASUP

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
