FROM sc/search-base:latest

# State 0 (baseline): Postgres-only, no Elasticsearch.
# All searches are Postgres ILIKE queries → full table scan on 5000 rows.
# Small DB pool (10 connections) exhausts under concurrent searches at ~150 req/s.
# Each ILIKE with wildcards (%keyword%) cannot use a btree index → seq scan.
ENV SEARCH_MODE=postgres \
    DB_POOL_SIZE=10 \
    PG_MAX_CONNECTIONS=30

COPY infra/scenarios/search/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
