"""
Elasticsearch client wrapper for Job Board search.

SEARCH_MODE env var controls behavior:
  - "postgres" → ES not initialized
  - "elasticsearch" → ES with default 1s refresh_interval (near-real-time)
  - "elasticsearch_stale" → ES with 60s refresh_interval (stale results demo)
"""
import logging
import os
import time

log = logging.getLogger("search")

ELASTICSEARCH_URL = os.getenv("ELASTICSEARCH_URL", "http://localhost:9200")
SEARCH_MODE = os.getenv("SEARCH_MODE", "postgres")
ES_INDEX = "jobs"
ES_REFRESH_INTERVAL = os.getenv("ES_REFRESH_INTERVAL", "1s")

_es_client = None
_index_exists = False


def _get_client():
    """Lazy-init Elasticsearch client."""
    global _es_client
    if _es_client is None:
        from elasticsearch import Elasticsearch
        _es_client = Elasticsearch(ELASTICSEARCH_URL)
    return _es_client


def is_available() -> bool:
    """Check if Elasticsearch is reachable."""
    try:
        es = _get_client()
        return es.ping()
    except Exception:
        return False


def wait_for_es(max_attempts: int = 60, delay: float = 2.0) -> bool:
    """Block until Elasticsearch is reachable or max_attempts exhausted."""
    for attempt in range(max_attempts):
        try:
            es = _get_client()
            if es.ping():
                log.info("Elasticsearch reachable after %d attempt(s)", attempt + 1)
                return True
        except Exception:
            pass
        if attempt < max_attempts - 1:
            log.info("Waiting for Elasticsearch... attempt %d/%d", attempt + 1, max_attempts)
            time.sleep(delay)
    log.error("Elasticsearch not reachable after %d attempts", max_attempts)
    return False


def create_index():
    """Create the jobs index with appropriate mappings.

    refresh_interval is set from ES_REFRESH_INTERVAL env var:
      - "1s" (default, state1): near-real-time search
      - "60s" (state2): delayed refresh → stale search results
    """
    global _index_exists
    es = _get_client()

    if es.indices.exists(index=ES_INDEX):
        log.info("Index '%s' already exists", ES_INDEX)
        _index_exists = True
        return

    mapping = {
        "settings": {
            "number_of_shards": 1,
            "number_of_replicas": 0,
            "refresh_interval": ES_REFRESH_INTERVAL,
        },
        "mappings": {
            "properties": {
                "title": {"type": "text", "analyzer": "standard"},
                "company": {"type": "text", "fields": {"keyword": {"type": "keyword"}}},
                "location": {"type": "text", "fields": {"keyword": {"type": "keyword"}}},
                "description": {"type": "text", "analyzer": "standard"},
                "salary_range": {"type": "keyword"},
                "posted_at": {"type": "date"},
            }
        },
    }

    es.indices.create(index=ES_INDEX, body=mapping)
    _index_exists = True
    log.info("Created index '%s' with refresh_interval=%s", ES_INDEX, ES_REFRESH_INTERVAL)


def get_refresh_interval() -> str:
    """Return current refresh interval from index settings."""
    try:
        es = _get_client()
        settings = es.indices.get_settings(index=ES_INDEX)
        return settings[ES_INDEX]["settings"]["index"].get("refresh_interval", "1s")
    except Exception:
        return ES_REFRESH_INTERVAL


def set_refresh_interval(interval: str):
    """Update the refresh interval. Accepts values like '1s', '60s', '-1' (disable)."""
    es = _get_client()
    es.indices.put_settings(index=ES_INDEX, body={"refresh_interval": interval})
    log.info("Set refresh_interval=%s on index '%s'", interval, ES_INDEX)


def index_job(job: dict):
    """Index a single job document into Elasticsearch."""
    es = _get_client()
    es.index(index=ES_INDEX, id=job["id"], body={
        "title": job["title"],
        "company": job["company"],
        "location": job.get("location", ""),
        "description": job.get("description", ""),
        "salary_range": job.get("salary_range", ""),
        "posted_at": job.get("posted_at"),
    })


def index_all_jobs_from_postgres(conn_func):
    """Bulk-index all jobs from Postgres into Elasticsearch.

    conn_func is a callable that returns a psycopg2 connection (from the pool).
    """
    es = _get_client()
    conn = None
    try:
        conn = conn_func()
        cur = conn.cursor()
        cur.execute("SELECT id, title, company, location, description, salary_range, posted_at FROM jobs ORDER BY id")
        batch = []
        count = 0
        for row in cur:
            doc = {
                "_index": ES_INDEX,
                "_id": str(row[0]),
                "_source": {
                    "title": row[1],
                    "company": row[2],
                    "location": row[3] or "",
                    "description": row[4] or "",
                    "salary_range": row[5] or "",
                    "posted_at": row[6].isoformat() if row[6] else None,
                },
            }
            batch.append(doc)
            if len(batch) >= 500:
                _bulk_index(es, batch)
                count += len(batch)
                log.info("  Indexed %d jobs into ES", count)
                batch = []

        if batch:
            _bulk_index(es, batch)
            count += len(batch)

        cur.close()
        # Force refresh so newly indexed docs are immediately searchable
        es.indices.refresh(index=ES_INDEX)
        log.info("Indexed all %d jobs into Elasticsearch (refresh forced)", count)
    except Exception as exc:
        log.error("Failed to index jobs into ES: %s", exc)
        raise
    finally:
        if conn:
            conn_fn = None  # caller manages connection lifecycle
            # Note: conn_func returns a conn from DB pool; caller handles release
            pass


def _bulk_index(es, batch):
    """Helper: perform bulk indexing."""
    from elasticsearch.helpers import bulk
    success, errors = bulk(es, batch, raise_on_error=False)
    if errors:
        log.warning("Bulk index had %d errors", len(errors))


def search_jobs_es(keyword: str, limit: int = 50) -> tuple:
    """Search jobs using Elasticsearch full-text search.

    Returns (results_list, query_latency_ms).
    """
    es = _get_client()
    t0 = time.time()

    body = {
        "query": {
            "multi_match": {
                "query": keyword,
                "fields": ["title^3", "description^2", "company^1", "location"],
                "type": "best_fields",
                "fuzziness": "AUTO",
            }
        },
        "size": limit,
        "sort": [{"posted_at": {"order": "desc"}}],
    }

    try:
        resp = es.search(index=ES_INDEX, body=body)
        elapsed_ms = (time.time() - t0) * 1000

        results = []
        for hit in resp["hits"]["hits"]:
            src = hit["_source"]
            results.append({
                "id": int(hit["_id"]),
                "title": src.get("title", ""),
                "company": src.get("company", ""),
                "location": src.get("location", ""),
                "description": src.get("description", "")[:200],
                "salary_range": src.get("salary_range", ""),
                "posted_at": src.get("posted_at"),
                "_score": hit.get("_score"),
            })

        return results, elapsed_ms
    except Exception as exc:
        elapsed_ms = (time.time() - t0) * 1000
        log.error("ES search error for '%s': %s", keyword, exc)
        raise


def get_index_stats() -> dict:
    """Return stats about the ES index: doc count, refresh interval."""
    try:
        es = _get_client()
        stats = es.indices.stats(index=ES_INDEX)
        docs = stats["indices"].get(ES_INDEX, {}).get("total", {}).get("docs", {}).get("count", 0)
        refresh_interval = get_refresh_interval()
        return {
            "doc_count": docs,
            "refresh_interval": refresh_interval,
            "available": True,
        }
    except Exception as exc:
        return {"doc_count": 0, "refresh_interval": ES_REFRESH_INTERVAL, "available": False, "error": str(exc)}


def get_internals() -> dict:
    """Return richer ES internals for the SystemCraft internals panel.

    Includes: index doc count, refresh interval, shard assignment, cluster health,
    and a sample query explanation demonstrating how the inverted index matches.

    Returns:
        A dict with keys: available, index, shards, cluster_health, query_explain.
    """
    if not is_available():
        return {"available": False, "error": "Elasticsearch is not reachable"}

    try:
        es = _get_client()

        # ── Index stats ─────────────────────────────────────────────────
        stats = es.indices.stats(index=ES_INDEX)
        docs = stats["indices"].get(ES_INDEX, {}).get("total", {}).get("docs", {}).get("count", 0)
        refresh_interval = get_refresh_interval()

        # ── Cluster health ──────────────────────────────────────────────
        health = es.cluster.health()
        cluster_status = health.get("status", "unknown")

        # ── Shard assignment via _cat/shards ─────────────────────────────
        shards_raw = es.cat.shards(index=ES_INDEX, format="json")
        shards = []
        if isinstance(shards_raw, list):
            for entry in shards_raw:
                shards.append({
                    "index": entry.get("index", ES_INDEX),
                    "shard": int(entry.get("shard", 0)),
                    "prirep": entry.get("prirep", "p"),
                    "state": entry.get("state", "UNKNOWN"),
                    "docs": int(entry.get("docs", 0)),
                    "store": entry.get("store", "0b"),
                    "node": entry.get("node", "node-1"),
                })

        primary_count = sum(1 for s in shards if s.get("prirep") == "p")
        replica_count = sum(1 for s in shards if s.get("prirep") == "r")
        started_count = sum(1 for s in shards if s.get("state") == "STARTED")

        shard_summary = {
            "primary": primary_count,
            "replica": replica_count,
            "total": len(shards),
            "active": started_count,
            "unassigned": len(shards) - started_count,
            "assignment": shards,
        }

        # ── Query explain (sample multi_match against the jobs index) ──
        explain = None
        try:
            explain_resp = es.indices.validate_query(
                index=ES_INDEX,
                explain=True,
                body={
                    "query": {
                        "multi_match": {
                            "query": "engineer",
                            "fields": ["title^3", "description^2", "company^1", "location"],
                            "type": "best_fields",
                        }
                    }
                },
            )
            if explain_resp.get("valid") and explain_resp.get("explanations"):
                first = explain_resp["explanations"][0]
                explain = {
                    "index": first.get("index", ES_INDEX),
                    "valid": first.get("valid", False),
                    "explanation": first.get("explanation", ""),
                }
        except Exception as exc:
            log.info("Query explain failed (non-fatal): %s", exc)

        # ── Query stats ─────────────────────────────────────────────────
        query_total = 0
        query_time_ms = 0
        idx_stats = stats.get("indices", {}).get(ES_INDEX, {})
        search_stats = idx_stats.get("total", {}).get("search", {})
        query_total = search_stats.get("query_total", 0)
        query_time_ms = search_stats.get("query_time_in_millis", 0)

        return {
            "available": True,
            "index": {
                "name": ES_INDEX,
                "doc_count": docs,
                "refresh_interval": refresh_interval,
            },
            "shards": shard_summary,
            "cluster_health": cluster_status,
            "query_explain": explain,
            "query_stats": {
                "query_total": query_total,
                "query_time_millis": query_time_ms,
            },
        }
    except Exception as exc:
        log.error("Failed to collect ES internals: %s", exc)
        return {"available": False, "error": str(exc)}


def close():
    """Close ES client connections."""
    global _es_client
    if _es_client:
        try:
            _es_client.close()
        except Exception:
            pass
        _es_client = None
