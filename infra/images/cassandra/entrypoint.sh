#!/bin/bash
set -e

# ── Heap sizing ───────────────────────────────────────────────────────────────
# Single-node demo on a constrained Fly machine (~2GB). Cassandra's auto-calc
# would grab too much; pin it so we leave room for off-heap + OS. Overridable
# via failure_spec env (MAX_HEAP_SIZE / HEAP_NEWSIZE).
export MAX_HEAP_SIZE="${MAX_HEAP_SIZE:-1024M}"
export HEAP_NEWSIZE="${HEAP_NEWSIZE:-256M}"

# ── In-container PTY bridge (cqlsh / nodetool live console) ─────────────────────
echo "Starting term_service on port 8765..."
python3 /term_service.py &

# ── Hand off to the official Cassandra entrypoint ───────────────────────────────
# docker-entrypoint.sh applies CASSANDRA_* env to cassandra.yaml, then execs the
# CMD (cassandra -f). Schema + keyspace are created by the app on first connect
# (idempotent CREATE ... IF NOT EXISTS), so no cqlsh race here.
echo "Starting Cassandra (heap=${MAX_HEAP_SIZE}/${HEAP_NEWSIZE})..."
exec docker-entrypoint.sh "$@"
