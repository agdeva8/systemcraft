FROM sc/consistency-base:latest

# State 1 (2PC): PREPARE TRANSACTION + COMMIT PREPARED for atomic transfers.
# Both account UPDATEs happen inside one transaction with PostgreSQL 2PC.
# Row-level locks are acquired at UPDATE time and held until COMMIT PREPARED.
#
# Under high contention (many concurrent transfers on the same hot accounts),
# row locks cause serialization — other transactions block waiting for
# the lock. Throughput drops and p99 latency spikes.
#
# TWO_PC_HOLD_MS=100 — holds locks for 100ms after PREPARE, simulating
#   coordinator round-trip latency and amplifying lock contention.
# HOT_ACCOUNTS — the 4 accounts that 70% of transfers target, creating
#   deliberate hot-spot contention.
# PG_MAX_PREPARED_TXNS=50 — required for PREPARE TRANSACTION to work.
# DB_POOL_SIZE=40 — larger pool so pool exhaustion is not the bottleneck;
#   the bottleneck is row lock contention.

ENV TRANSFER_MODE=2pc \
    DB_POOL_SIZE=40 \
    PG_MAX_CONNECTIONS=100 \
    PG_MAX_PREPARED_TXNS=50 \
    TWO_PC_HOLD_MS=100 \
    HOT_ACCOUNTS=account_A,account_B,account_C,account_D

COPY infra/scenarios/consistency/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
