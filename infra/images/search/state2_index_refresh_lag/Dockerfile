FROM sc/search-base:latest

# State 2 (index_refresh_lag): ES with 60s refresh interval.
# Newly posted jobs are NOT searchable until the next periodic refresh.
# Users see stale search results missing recent postings.
# The /control/refresh-interval endpoint allows users to reduce to 1s.
# Fix: POST /control/refresh-interval {"interval": "1s"} restores NRT.
ENV SEARCH_MODE=elasticsearch_stale \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100 \
    ES_REFRESH_INTERVAL=60s

COPY infra/scenarios/search/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
