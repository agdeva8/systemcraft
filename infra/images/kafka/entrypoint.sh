#!/bin/bash
set -e

# ── KRaft single-node bootstrap ─────────────────────────────────────────────────
KAFKA_DATA=/var/lib/kafka/data
mkdir -p "$KAFKA_DATA"

# Hostname clients use to reach this broker after bootstrap metadata.
# Docker: DNS alias "kafka"; Fly: 6PN hostname. Injected via machine_config env.
KAFKA_ADVERTISED_HOST=${KAFKA_ADVERTISED_HOST:-localhost}

# Always write server.properties — idempotent, safe to overwrite on every boot
cat > /opt/kafka/config/kraft/server.properties <<EOFKAFKA
process.roles=broker,controller
node.id=1
controller.quorum.voters=1@localhost:9093
listeners=PLAINTEXT://:9092,CONTROLLER://:9093
advertised.listeners=PLAINTEXT://${KAFKA_ADVERTISED_HOST}:9092
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
controller.listener.names=CONTROLLER
log.dirs=/var/lib/kafka/data
num.partitions=6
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

# ── Start term_service in background ────────────────────────────────────────────
echo "Starting term_service on port 8765..."
python3 /term_service.py &
TERM_PID=$!

# ── Start Kafka broker ──────────────────────────────────────────────────────────
echo "Starting Kafka broker (KRaft)..."
export KAFKA_HEAP_OPTS="-Xmx512m -Xms256m"
/opt/kafka/bin/kafka-server-start.sh /opt/kafka/config/kraft/server.properties &
KAFKA_PID=$!

# ── Wait for Kafka broker to be ready ───────────────────────────────────────────
echo "Waiting for Kafka broker on port 9092..."
for i in $(seq 1 60); do
    if nc -z localhost 9092 2>/dev/null; then
        echo "Kafka broker is ready (port 9092)"
        break
    fi
    if [ $i -eq 60 ]; then
        echo "ERROR: Kafka broker did not reach port 9092 within 60s"
        exit 1
    fi
    sleep 1
done

# ── Create topics ───────────────────────────────────────────────────────────────
echo "Creating 'events' topic (6 partitions, replication-factor 1)..."
/opt/kafka/bin/kafka-topics.sh --create \
    --topic events \
    --bootstrap-server localhost:9092 \
    --partitions 6 \
    --replication-factor 1 \
    --if-not-exists
echo "Topics ready."

# ── Wait on both processes ──────────────────────────────────────────────────────
echo "Kafka broker running. PID: $KAFKA_PID"
wait $KAFKA_PID
