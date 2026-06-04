"""Elasticsearch internals parser.

Fetches Elasticsearch state from the search (Job Board) application container.
ES runs as a sidecar inside the same container (single-node, security disabled
for development). The parser gathers:

  - Index stats: document count, refresh interval (and derived lag)
  - Shard assignment: count, state, distribution across nodes
  - Query explain: sample query against the jobs index with Lucene explanation
  - Cluster health: green/yellow/red status

The search app's /es-stats endpoint provides basic index-level info. Additional
detail (shard map, cluster health, query explain) is gathered by exec'ing curl
against the local ES HTTP API (port 9200) inside the app container.
"""

import asyncio
import json
import logging
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

# ── Constants ───────────────────────────────────────────────────────────────
_ES_HOST = "http://127.0.0.1:9200"
_ES_INDEX = "jobs"
_DEFAULT_REFRESH_INTERVAL_SEC = 1.0


def _parse_refresh_interval_seconds(interval_str: str) -> float:
    """Convert ES refresh_interval string to seconds.

    Accepts values like '1s', '30s', '60s', '-1' (disabled → returns infinity).
    """
    if not interval_str:
        return _DEFAULT_REFRESH_INTERVAL_SEC
    interval_str = interval_str.strip()
    if interval_str == "-1":
        return float("inf")
    if interval_str.endswith("s"):
        try:
            return float(interval_str[:-1])
        except (ValueError, TypeError):
            pass
    if interval_str.endswith("ms"):
        try:
            return float(interval_str[:-2]) / 1000.0
        except (ValueError, TypeError):
            pass
    try:
        return float(interval_str)
    except (ValueError, TypeError):
        return _DEFAULT_REFRESH_INTERVAL_SEC


async def _exec_es_api(backend, session_id: str, path: str) -> Optional[dict]:
    """Perform an ES HTTP API GET request inside the app container.

    Executes `curl -sf` against local ES (localhost:9200) and returns parsed JSON.
    """
    cmd = ["curl", "-sf", "--max-time", "3", f"{_ES_HOST}{path}"]
    try:
        handle = await backend.exec_in_component(session_id, "app", cmd, tty=False)
        chunks = []
        while True:
            try:
                chunk = await asyncio.wait_for(handle.recv(), timeout=5.0)
                if not chunk:
                    break
                chunks.append(chunk)
            except asyncio.TimeoutError:
                break
        await handle.close()
        raw = b"".join(chunks).decode(errors="replace")
        if raw.strip():
            return json.loads(raw)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.debug("ES API call %s failed: %s", path, exc)
    return None


async def _fetch_app_es_stats(
    backend, session_id: str, app_port: Optional[int], app_host: str
) -> Optional[dict]:
    """Fetch basic ES index stats from the Job Board app's /es-stats endpoint."""
    if app_port is not None:
        host_part = f"[{app_host}]" if ":" in app_host else app_host
        url = f"http://{host_part}:{app_port}/es-stats"
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    resp = await client.get(url)
                    if resp.status_code == 200:
                        return resp.json()
            except Exception:
                if attempt < 2:
                    await asyncio.sleep(0.5)

    # Fallback: in-container curl
    try:
        handle = await backend.exec_in_component(
            session_id, "app",
            ["curl", "-sf", "--max-time", "2", "http://127.0.0.1:8080/es-stats"],
            tty=False,
        )
        chunks = []
        while True:
            try:
                chunk = await asyncio.wait_for(handle.recv(), timeout=5.0)
                if not chunk:
                    break
                chunks.append(chunk)
            except asyncio.TimeoutError:
                break
        await handle.close()
        raw = b"".join(chunks).decode(errors="replace")
        if raw.strip():
            return json.loads(raw)
    except Exception as exc:
        logger.debug("In-container curl to /es-stats failed: %s", exc)

    return None


async def _fetch_shard_assignment(backend, session_id: str) -> Optional[list]:
    """Fetch shard assignment from ES _cat/shards API.

    Returns a list of shard dicts with keys:
      index, shard, prirep, state, docs, store, node.
    """
    raw = await _exec_es_api(backend, session_id, f"/_cat/shards/{_ES_INDEX}?format=json")
    if raw is None:
        return None

    shards = []
    if isinstance(raw, list):
        for entry in raw:
            shards.append({
                "index": entry.get("index", _ES_INDEX),
                "shard": int(entry.get("shard", 0)),
                "prirep": entry.get("prirep", "p"),
                "state": entry.get("state", "UNKNOWN"),
                "docs": int(entry.get("docs", 0)),
                "store": entry.get("store", "0b"),
                "node": entry.get("node", "node-1"),
            })
    return shards


async def _fetch_cluster_health(backend, session_id: str) -> Optional[dict]:
    """Fetch cluster health from ES _cluster/health API."""
    return await _exec_es_api(backend, session_id, "/_cluster/health")


async def _fetch_index_stats_detailed(backend, session_id: str) -> Optional[dict]:
    """Fetch detailed index stats from ES _stats API for the jobs index."""
    return await _exec_es_api(backend, session_id, f"/{_ES_INDEX}/_stats")


async def _fetch_query_explain(
    backend, session_id: str, query_text: str = "engineer"
) -> Optional[dict]:
    """Execute an ES _validate/query?explain to demonstrate how queries match.

    Uses bool:true to expose Lucene scoring explanation.
    """
    payload = json.dumps({
        "query": {
            "multi_match": {
                "query": query_text,
                "fields": ["title^3", "description^2", "company^1", "location"],
                "type": "best_fields",
            }
        }
    })
    encoded = payload.replace("'", "'\\''")
    cmd = [
        "sh", "-c",
        f"curl -sf --max-time 3 -X POST '{_ES_HOST}/{_ES_INDEX}/_validate/query?explain=true' "
        f"-H 'Content-Type: application/json' -d '{encoded}'",
    ]
    try:
        handle = await backend.exec_in_component(session_id, "app", cmd, tty=False)
        chunks = []
        while True:
            try:
                chunk = await asyncio.wait_for(handle.recv(), timeout=5.0)
                if not chunk:
                    break
                chunks.append(chunk)
            except asyncio.TimeoutError:
                break
        await handle.close()
        raw = b"".join(chunks).decode(errors="replace")
        if raw.strip():
            return json.loads(raw)
    except Exception as exc:
        logger.debug("ES query explain failed: %s", exc)
    return None


async def get_elasticsearch_internals(
    backend, session_id: str,
    app_port: Optional[int] = None,
    app_host: str = "localhost",
) -> dict:
    """Collect Elasticsearch internals and return structured data.

    Gathers index statistics, shard assignment, cluster health, and a sample
    query explanation. All data is sourced from the Job Board app container
    (ES runs inside the same container).

    Parameters:
        backend: The SessionBackend instance for exec operations.
        session_id: SystemCraft session ID.
        app_port: Optional mapped host port for the app container.
        app_host: App container host (defaults to localhost; use IPv6 on Fly).

    Returns:
        A dict with keys:
          - available (bool): Whether ES data was successfully retrieved.
          - index (dict): Document count, refresh interval (raw + seconds).
          - shards (dict): Shard count, state summary, assignment list.
          - cluster_health (str | None): green/yellow/red.
          - query_explain (dict | None): Sample query explain output.
          - error (str, optional): Error message on failure.
    """
    ts = asyncio.get_running_loop().time()

    # Phase 1: Basic index stats from the app endpoint
    es_stats = await _fetch_app_es_stats(backend, session_id, app_port, app_host)

    if es_stats is None:
        logger.warning("Elasticsearch internals unavailable for session %s", session_id[:8])
        return {
            "available": False,
            "error": "unable to reach Job Board app /es-stats",
            "ts": int(ts * 1000),
        }

    available = es_stats.get("available", False)
    if not available:
        reason = es_stats.get("reason", es_stats.get("error", "ES not enabled or not reachable"))
        return {
            "available": False,
            "error": str(reason),
            "ts": int(ts * 1000),
        }

    # Phase 2: Collect detailed ES internals in parallel
    shard_assignment_task = asyncio.create_task(
        _fetch_shard_assignment(backend, session_id)
    )
    cluster_health_task = asyncio.create_task(
        _fetch_cluster_health(backend, session_id)
    )
    index_stats_detailed_task = asyncio.create_task(
        _fetch_index_stats_detailed(backend, session_id)
    )

    shards_raw, cluster_health, index_stats_detailed = await asyncio.gather(
        shard_assignment_task,
        cluster_health_task,
        index_stats_detailed_task,
        return_exceptions=True,
    )

    # Handle gather exceptions gracefully
    if isinstance(shards_raw, BaseException):
        logger.debug("Shard assignment fetch failed: %s", shards_raw)
        shards_raw = None
    if isinstance(cluster_health, BaseException):
        logger.debug("Cluster health fetch failed: %s", cluster_health)
        cluster_health = None
    if isinstance(index_stats_detailed, BaseException):
        logger.debug("Index stats detailed fetch failed: %s", index_stats_detailed)
        index_stats_detailed = None

    # Phase 3: Query explain (sample query against the jobs index)
    query_explain = await _fetch_query_explain(backend, session_id)

    # ── Build response ──────────────────────────────────────────────────
    doc_count = es_stats.get("doc_count", 0)
    refresh_interval_str = es_stats.get("refresh_interval", "1s")
    refresh_interval_sec = _parse_refresh_interval_seconds(refresh_interval_str)

    # Shard summary
    shards_list = shards_raw if isinstance(shards_raw, list) else []
    primary_count = sum(1 for s in shards_list if s.get("prirep") == "p")
    replica_count = sum(1 for s in shards_list if s.get("prirep") == "r")
    started_count = sum(1 for s in shards_list if s.get("state") == "STARTED")
    unassigned_count = len(shards_list) - started_count

    shard_summary = {
        "primary": primary_count,
        "replica": replica_count,
        "total": len(shards_list),
        "active": started_count,
        "unassigned": unassigned_count,
        "assignment": shards_list,
    }

    # Query stats from detailed index stats
    query_stats = None
    if index_stats_detailed:
        try:
            idx_data = index_stats_detailed.get("indices", {}).get(_ES_INDEX, {})
            qs = idx_data.get("total", {}).get("search", {})
            query_stats = {
                "query_total": qs.get("query_total", 0),
                "query_time_millis": qs.get("query_time_in_millis", 0),
                "fetch_total": qs.get("fetch_total", 0),
            }
        except Exception:
            pass

    # Build query explain summary
    explain_summary = None
    if query_explain and query_explain.get("valid"):
        explanations = query_explain.get("explanations", [])
        if explanations:
            exp = explanations[0]
            explain_summary = {
                "index": exp.get("index", _ES_INDEX),
                "valid": exp.get("valid", False),
                "explanation": exp.get("explanation", ""),
            }

    # Determine cluster health status
    health_status = None
    if cluster_health:
        health_status = cluster_health.get("status")

    # Refresh lag description
    if refresh_interval_sec == float("inf"):
        refresh_lag_description = "Periodic refresh disabled (-1). Documents are not searchable until a manual refresh is triggered."
        refresh_lag_level = "critical"
    elif refresh_interval_sec > 30:
        refresh_lag_description = f"Refresh interval is {refresh_interval_str}. New documents take up to {refresh_interval_str} to become searchable."
        refresh_lag_level = "warning"
    elif refresh_interval_sec > 1:
        refresh_lag_description = f"Refresh interval is {refresh_interval_str}. Near-real-time with some delay."
        refresh_lag_level = "info"
    else:
        refresh_lag_description = f"Refresh interval is {refresh_interval_str}. Near-real-time search (sub-second visibility)."
        refresh_lag_level = "healthy"

    return {
        "available": True,
        "ts": int(ts * 1000),
        "index": {
            "name": _ES_INDEX,
            "doc_count": doc_count,
            "refresh_interval": refresh_interval_str,
            "refresh_interval_seconds": (
                refresh_interval_sec if refresh_interval_sec != float("inf") else None
            ),
            "refresh_lag": {
                "description": refresh_lag_description,
                "level": refresh_lag_level,
            },
        },
        "shards": shard_summary,
        "cluster_health": health_status,
        "query_explain": explain_summary,
        "query_stats": query_stats,
    }
