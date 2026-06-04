FROM sc/consistency-base:latest

# State 0 (baseline): NO transaction wrapping — deliberate double-spend race.
# Debit and credit are separate auto-committed UPDATEs with an intentional
# race window (RACE_WINDOW_MS=15). Under concurrent transfers targeting the
# same accounts, two transfers can both read the old balance and both debit,
# causing a double-spend. The credit step can also fail after debit commits,
# permanently losing money.
#
# DB_POOL_SIZE=20 — enough for concurrent transfers but pool exhaustion can
# amplify the race condition when connections are scarce.
# TRANSFER_MODE=no_txn — the critical env var. No BEGIN/COMMIT wrapping.

ENV TRANSFER_MODE=no_txn \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100 \
    RACE_WINDOW_MS=15

COPY infra/scenarios/consistency/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
