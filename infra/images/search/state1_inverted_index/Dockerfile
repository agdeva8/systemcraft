FROM sc/search-base:latest

# State 1 (inverted_index): Elasticsearch added with 1s refresh interval.
# ES builds inverted index from all 5000 jobs at startup.
# Full-text search via multi_match with relevance scoring (BM25).
# Fast sub-50ms queries, no more Postgres ILIKE scans.
# DB pool is larger because ES handles search; Postgres only for writes + lookup.
ENV SEARCH_MODE=elasticsearch \
    DB_POOL_SIZE=20 \
    PG_MAX_CONNECTIONS=100 \
    ES_REFRESH_INTERVAL=1s

COPY infra/scenarios/search/app/init.sql /docker-entrypoint-initdb.d/init.sql
RUN /preinit-postgres.sh
