FROM sc/consistency-base:latest

# State 2 (saga): Saga pattern with compensating transactions for eventual consistency.
# Each transfer is two independent local transactions:
#   1. Debit from source account (commits immediately)
#   2. Credit to dest account (commits separately)
#
# If step 2 fails, a compensating transaction reverses step 1 (credit back to source).
# Between step 1 commit and step 2 completion, balances are TEMPORARILY inconsistent.
# The saga_log table tracks every step for recovery.
#
# SAGA_CREDIT_FAILURE_RATE=0.15 — 15% of credit steps fail deliberately,
#   triggering compensating transactions. This demonstrates:
#   1. Compensating rollback (debit reversed when credit fails)
#   2. Temporary inconsistency (balance gap while saga is in progress)
#   3. Eventual consistency (system balances recover after compensation)
# DB_POOL_SIZE=30 — saga pattern uses multiple connections per transfer
#   (debit conn + credit conn, potentially + compensation conn).

ENV TRANSFER_MODE=saga \
    DB_POOL_SIZE=30 \
    PG_MAX_CONNECTIONS=100 \
    SAGA_CREDIT_FAILURE_RATE=0.15

COPY infra/scenarios/consistency/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
