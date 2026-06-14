#!/bin/bash
set -e

# ── Heap sizing ───────────────────────────────────────────────────────────────
# Single-node demo on a constrained Fly machine (~2GB). Cassandra's auto-calc
# would grab too much; pin it so we leave room for off-heap + OS. Overridable
# via failure_spec env (MAX_HEAP_SIZE / HEAP_NEWSIZE).
export MAX_HEAP_SIZE="${MAX_HEAP_SIZE:-1024M}"
export HEAP_NEWSIZE="${HEAP_NEWSIZE:-256M}"

# ── Fly 6PN IPv6 binding ────────────────────────────────────────────────────
# On Fly, the app reaches Cassandra over the private 6PN IPv6 (fdaa:...).
# Cassandra's default rpc_address binds IPv4 (0.0.0.0) only, so the IPv6 client
# can't connect. Detect the 6PN address and bind listen/rpc/seeds to it. On
# local Docker (IPv4 bridge, no fdaa: address) we skip this and the image's
# default auto-detection works.
SIXPN=$(ip -6 addr show scope global 2>/dev/null | grep -oE 'fdaa:[0-9a-f:]+' | head -1)
if [ -n "$SIXPN" ]; then
    echo "Fly 6PN detected ($SIXPN) — binding Cassandra to IPv6"
    # Bind everything to the concrete 6PN address. NOT "::" — a bare "::" written
    # unquoted into cassandra.yaml is invalid YAML (SnakeYAML reads it as a
    # mapping indicator → ConfigurationException → exit 3 crash loop). A full
    # IPv6 literal (colons not followed by a space) is a valid YAML plain scalar.
    export CASSANDRA_LISTEN_ADDRESS="$SIXPN"
    export CASSANDRA_BROADCAST_ADDRESS="$SIXPN"
    export CASSANDRA_RPC_ADDRESS="$SIXPN"
    export CASSANDRA_BROADCAST_RPC_ADDRESS="$SIXPN"
    export CASSANDRA_SEEDS="$SIXPN"
    # Cassandra's default jvm options set -Djava.net.preferIPv4Stack=true, which
    # disables the IPv6 stack → binding the 6PN address fails with "Address family
    # not supported by protocol" → exit 1. Override it (last -D wins) so the IPv6
    # stack is enabled, and prefer IPv6 addresses. cassandra-env.sh appends
    # JVM_EXTRA_OPTS to JVM_OPTS, so these land last on the command line.
    export JVM_EXTRA_OPTS="${JVM_EXTRA_OPTS} -Djava.net.preferIPv4Stack=false -Djava.net.preferIPv6Addresses=true"
fi

# ── Force frequent memtable flushes (the state2 teaching signal) ────────────────
# The whole point of state2 is the LSM compaction I/O spike. With the default
# memtable space (~256MiB at our heap), small pastes never fill it, so nothing
# flushes and compaction never fires. Shrink it so the memtable flushes every few
# thousand writes → SSTables accumulate → SizeTieredCompactionStrategy
# (min_threshold=4) compacts them → observable spike. Overridable.
MEMTABLE_SPACE="${CAS_MEMTABLE_HEAP_SPACE:-32MiB}"
sed -i "s/^# *memtable_heap_space:.*/memtable_heap_space: ${MEMTABLE_SPACE}/" /etc/cassandra/cassandra.yaml || true

# ── In-container PTY bridge (cqlsh / nodetool live console) ─────────────────────
echo "Starting term_service on port 8765..."
python3 /term_service.py &

# ── Hand off to the official Cassandra entrypoint ───────────────────────────────
# docker-entrypoint.sh applies CASSANDRA_* env to cassandra.yaml, then execs the
# CMD (cassandra -f). Schema + keyspace are created by the app on first connect
# (idempotent CREATE ... IF NOT EXISTS), so no cqlsh race here.
echo "Starting Cassandra (heap=${MAX_HEAP_SIZE}/${HEAP_NEWSIZE})..."
exec docker-entrypoint.sh "$@"
