import asyncio
import logging
import os
import time
from typing import Optional

import httpx

from catalog_data import scenario_db_name

logger = logging.getLogger(__name__)

# Estimated average event JSON payload size in bytes (including Kafka overhead).
# Used to derive throughput_bytes_per_sec from produce/consume message rates.
_AVG_EVENT_BYTES = 250

_prev: dict = {}  # session_id → {total, errors, ts}
_cpu_prev: dict = {}  # f"{session_id}:{component}" → {total, idle, ts}
_dead_until: dict = {}  # (session_id, component) → float timestamp; retry after this time


async def _exec_in_backend(backend, session_id: str, component: str, cmd: list[str]) -> Optional[str]:
    """Run a command inside a component via the backend, return stdout as string."""
    try:
        handle = await backend.exec_in_component(session_id, component, cmd, tty=False)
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
        return b"".join(chunks).decode(errors="replace")
    except Exception as e:
        logger.debug("exec error in %s: %s", component, e)
        return None


def _parse_prometheus(text: str) -> dict:
    result = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) >= 2:
            try:
                result[parts[0]] = float(parts[1])
            except ValueError:
                pass
    return result


def _parse_redis_info(text: str) -> dict:
    result = {}
    for line in text.splitlines():
        line = line.strip()
        if ":" in line and not line.startswith("#"):
            k, _, v = line.partition(":")
            result[k.strip()] = v.strip()
    return result


async def _read_cpu(backend, session_id: str, component: str) -> Optional[float]:
    """Compute CPU usage % for a component via /proc/stat delta between calls.

    Returns a float 0-100, or None if reading fails.
    Uses the formula: 100 - (idle_delta / total_delta * 100)
    """
    key = f"{session_id}:{component}"
    out = await _exec_in_backend(backend, session_id, component, ["cat", "/proc/stat"])
    if not out:
        return None
    first_line = out.splitlines()[0] if out.splitlines() else ""
    parts = first_line.split()
    if len(parts) < 5:
        return None
    # /proc/stat cpu line: cpu user nice system idle iowait ...
    try:
        user, nice, system, idle = int(parts[1]), int(parts[2]), int(parts[3]), int(parts[4])
    except (ValueError, IndexError):
        return None
    total = user + nice + system + idle
    now = time.time()

    prev = _cpu_prev.get(key)
    _cpu_prev[key] = {"total": total, "idle": idle, "ts": now}

    if prev is None:
        return None  # need two samples

    elapsed = now - prev["ts"]
    if elapsed < 0.5:
        return None  # too soon, use cached value on next call

    total_delta = total - prev["total"]
    idle_delta = idle - prev["idle"]
    if total_delta <= 0:
        return None

    cpu_pct = 100.0 - (idle_delta / total_delta * 100.0)
    return round(max(0.0, min(cpu_pct, 100.0)), 1)


async def _fetch_app_metrics(
    backend, session_id: str, app_port: Optional[int], app_host: str = "localhost"
) -> Optional[str]:
    """Fetch Prometheus text from the app, via host port or in-container curl."""
    if app_port is not None:
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    resp = await client.get(f"http://{app_host}:{app_port}/metrics")
                    if resp.status_code == 200 and resp.text.strip():
                        return resp.text
            except Exception:
                if attempt < 2:
                    await asyncio.sleep(0.5)

    raw = await _exec_in_backend(
        backend,
        session_id,
        "app",
        ["curl", "-sf", "--max-time", "2", "http://127.0.0.1:8080/metrics"],
    )
    if raw and "http_request" in raw:
        return raw
    return None


async def collect(backend, session_id: str, app_port: Optional[int] = None, app_host: str = "localhost") -> dict:
    """Collect metrics from the app container via its /metrics endpoint.
    app_host defaults to localhost (Docker). On Fly, pass the app's private IPv6."""
    ts = int(time.time() * 1000)
    now = time.time()

    dead_key = (session_id, "app")
    # Only honour dead cache when caller doesn't already have a port
    caller_provided_port = app_port is not None
    if not caller_provided_port and _dead_until.get(dead_key, 0) > now:
        return {"error": "containers not ready", "ts": ts}

    if app_port is None:
        try:
            app_port = await backend.get_container_port(session_id, "app", 8080)
        except Exception:
            pass
    if app_port is None:
        _dead_until[dead_key] = now + 5.0
        return {"error": "containers not ready", "ts": ts}
    _dead_until.pop(dead_key, None)

    raw = await _fetch_app_metrics(backend, session_id, app_port, app_host)
    if raw is None:
        return {"error": "app metrics unreachable", "ts": ts}

    m = _parse_prometheus(raw)
    latency_s = m.get("http_request_latency_seconds", 0)

    total_count = m.get("http_requests_total", 0) or 0
    error_count = m.get("http_request_errors_total", 0) or 0

    prev = _prev.get(session_id)
    if prev is None:
        rps = 0
        error_rate = 0.0
    else:
        elapsed = (ts - prev["ts"]) / 1000.0
        delta_total = max(0, total_count - prev["total"])
        delta_errors = max(0, error_count - prev["errors"])
        if elapsed > 0 and delta_total > 0:
            rps = int(delta_total / elapsed)
            error_rate = round((delta_errors / delta_total) * 100, 2)
        else:
            rps = 0
            error_rate = 0.0
    _prev[session_id] = {"total": total_count, "errors": error_count, "ts": ts}

    db_active = None
    db_waiting = None
    db_pool_size = None
    db_pool_used = None
    raw_active = m.get("db_connections_active")
    raw_waiting = m.get("db_connections_waiting")
    raw_pool_size = m.get("db_pool_size")
    raw_pool_used = m.get("db_pool_connections_used")
    if raw_active is not None:
        db_active = int(raw_active)
    if raw_waiting is not None:
        db_waiting = int(raw_waiting)
    if raw_pool_size is not None:
        db_pool_size = int(raw_pool_size)
    if raw_pool_used is not None:
        db_pool_used = int(raw_pool_used)

    messages_produced = None
    messages_consumed = None
    produce_rate = None
    consume_rate = None
    raw_produced = m.get("messages_produced_total")
    raw_consumed = m.get("messages_consumed_total")
    raw_produce_rate = m.get("produce_rate_per_sec")
    raw_consume_rate = m.get("consume_rate_per_sec")
    if raw_produced is not None:
        messages_produced = int(raw_produced)
    if raw_consumed is not None:
        messages_consumed = int(raw_consumed)
    if raw_produce_rate is not None:
        produce_rate = raw_produce_rate
    if raw_consume_rate is not None:
        consume_rate = raw_consume_rate

    kafka_consumer_lag = None
    kafka_consumer_count = None
    raw_kafka_lag = m.get("kafka_consumer_lag")
    raw_kafka_count = m.get("kafka_consumer_count")
    if raw_kafka_lag is not None:
        kafka_consumer_lag = int(raw_kafka_lag)
    if raw_kafka_count is not None:
        kafka_consumer_count = int(raw_kafka_count)

    # At-least-once delivery demo counters
    at_least_once_crashes = None
    at_least_once_duplicates = None
    raw_crashes = m.get("at_least_once_crash_total")
    raw_duplicates = m.get("at_least_once_duplicate_msgs_total")
    if raw_crashes is not None:
        at_least_once_crashes = int(raw_crashes)
    if raw_duplicates is not None:
        at_least_once_duplicates = int(raw_duplicates)

    hit_ratio_raw = m.get("cache_hit_ratio")
    redis_hit_ratio = round(hit_ratio_raw * 100, 1) if hit_ratio_raw is not None else None
    redis_mem = m.get("redis_memory_used_mb")
    redis_memory_mb = round(redis_mem, 1) if redis_mem is not None else None

    # CPU: prefer platform stats() API (reliable native), fall back to /proc/stat exec
    db_cpu = None
    app_cpu = None
    try:
        db_stats = await backend.stats(session_id, "postgres")
        if db_stats and db_stats.get("cpu_percent") is not None:
            db_cpu = db_stats["cpu_percent"]
    except Exception:
        pass
    if db_cpu is None:
        db_cpu = await _read_cpu(backend, session_id, "postgres")

    try:
        app_stats = await backend.stats(session_id, "app")
        if app_stats and app_stats.get("cpu_percent") is not None:
            app_cpu = app_stats["cpu_percent"]
    except Exception:
        pass
    if app_cpu is None:
        app_cpu = await _read_cpu(backend, session_id, "app")

    return {
        "ts": ts,
        "latency_p99": round(latency_s * 1000, 1),
        "error_rate": error_rate,
        "db_cpu": db_cpu,
        "db_connections_active": db_active,
        "db_connections_waiting": db_waiting,
        "db_pool_size": db_pool_size,
        "db_pool_used": db_pool_used,
        "redis_hit_ratio": redis_hit_ratio,
        "redis_memory_mb": redis_memory_mb,
        "messages_produced": messages_produced,
        "messages_consumed": messages_consumed,
        "produce_rate": produce_rate,
        "consume_rate": consume_rate,
        "kafka_consumer_lag": kafka_consumer_lag,
        "kafka_consumer_count": kafka_consumer_count,
        "at_least_once_crashes": at_least_once_crashes,
        "at_least_once_duplicates": at_least_once_duplicates,
        "app_cpu": app_cpu,
        "rps": rps,
    }


async def postgres_internals(backend, session_id: str, scenario: str = "url_shortener") -> dict:
    db_name = scenario_db_name(scenario)
    psql = ["psql", "-U", "postgres", "-d", db_name, "-t", "-c"]

    active_sql = "SELECT count(*) FROM pg_stat_activity WHERE state='active';"
    waiting_sql = "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock';"
    max_sql = "SHOW max_connections;"
    queries_sql = (
        "SELECT query, count(*), round(avg(extract(epoch from now()-query_start)*1000)::numeric,1) as avg_ms "
        "FROM pg_stat_activity WHERE state='active' AND query NOT LIKE '%pg_stat%' "
        "GROUP BY query ORDER BY count DESC LIMIT 5;"
    )
    hit_rate_sql = (
        "SELECT round(sum(heap_blks_hit)::numeric / nullif(sum(heap_blks_hit) + sum(heap_blks_read), 0), 4) "
        "FROM pg_statio_user_tables;"
    )

    active_out, waiting_out, max_out, queries_out, hit_rate_out = await asyncio.gather(
        _exec_in_backend(backend, session_id, "postgres", psql + [active_sql]),
        _exec_in_backend(backend, session_id, "postgres", psql + [waiting_sql]),
        _exec_in_backend(backend, session_id, "postgres", psql + [max_sql]),
        _exec_in_backend(backend, session_id, "postgres", psql + [queries_sql]),
        _exec_in_backend(backend, session_id, "postgres", psql + [hit_rate_sql]),
    )

    if active_out is None:
        return {"error": "postgres unreachable"}

    def safe_int(s, default=None):
        try:
            return int(s.strip()) if s else default
        except (ValueError, AttributeError):
            return default

    def safe_float(s, default=None):
        try:
            return float(s.strip()) if s else default
        except (ValueError, AttributeError):
            return default

    queries = []
    if queries_out:
        for line in queries_out.strip().splitlines():
            parts = [p.strip() for p in line.split("|")]
            if len(parts) >= 3:
                try:
                    queries.append({"query": parts[0], "count": int(parts[1]), "avg_ms": float(parts[2])})
                except (ValueError, IndexError):
                    pass

    return {
        "connections": {"active": safe_int(active_out), "waiting": safe_int(waiting_out, 0), "max": safe_int(max_out, 100)},
        "active_queries": queries,
        "cpu_percent": None,
        "index_hit_rate": safe_float(hit_rate_out),
    }


def parse_kafka_consumer_groups(text: str) -> dict:
    """Parse stdout from kafka-consumer-groups.sh --describe --group <name>.

    Returns a dict with 'partitions' list and metadata, or an error dict.
    """
    lines = [l.strip() for l in text.splitlines() if l.strip()]

    if not lines:
        return {"available": False, "error": "no output from kafka-consumer-groups.sh"}

    header = lines[0].upper()
    if "CONSUMER GROUP" in header and "HAS NO ACTIVE MEMBERS" in header:
        # Group exists but has no members
        return {"available": False, "error": "group has no active members"}

    # Find the column header line (starts with GROUP or contains TOPIC PARTITION)
    data_start = 0
    for i, line in enumerate(lines):
        if "GROUP" in line.upper() and "TOPIC" in line.upper():
            data_start = i + 1
            # Build column map from header
            cols = line.split()
            break
    else:
        # No header found — maybe error text
        joined = " ".join(lines[:3])
        if "not available" in joined.lower() or "can't connect" in joined.lower() or "could not" in joined.lower():
            return {"available": False, "error": joined[:200]}
        if "consumer group" in joined.lower() and ("not exist" in joined.lower() or "not ready" in joined.lower() or "does not exist" in joined.lower()):
            return {"available": False, "error": "consumer group not ready or does not exist"}
        return {"available": False, "error": joined[:200] if joined else "unrecognized output format"}

    def _col_index(heading: str, col_names: list[str]) -> int:
        """Find index of a column by its heading."""
        for idx, c in enumerate(col_names):
            if c.upper() == heading.upper():
                return idx
        return -1

    idx_partition = _col_index("PARTITION", cols)
    idx_current_offset = _col_index("CURRENT-OFFSET", cols)
    idx_log_end_offset = _col_index("LOG-END-OFFSET", cols)
    idx_lag = _col_index("LAG", cols)
    idx_consumer = _col_index("CONSUMER-ID", cols)

    # Guard against missing columns — _col_index returns -1 for not found.
    # Using -1 as a list index silently grabs the last element, producing garbled data.
    if idx_partition < 0 or idx_current_offset < 0 or idx_log_end_offset < 0 or idx_lag < 0:
        return {"available": False, "error": "unexpected kafka column format"}

    partitions = []
    consumer_ids: set[str] = set()

    for line in lines[data_start:]:
        parts = line.split()
        if len(parts) < max(
            idx_partition, idx_current_offset, idx_log_end_offset, idx_lag, idx_consumer
        ) + 1:
            continue

        def _int(idx: int) -> int:
            try:
                return int(parts[idx])
            except (ValueError, IndexError):
                return 0

        consumer = parts[idx_consumer] if idx_consumer >= 0 and idx_consumer < len(parts) else "-"
        if consumer and consumer != "-":
            consumer_ids.add(consumer)

        partitions.append({
            "partition": _int(idx_partition),
            "current_offset": _int(idx_current_offset),
            "log_end_offset": _int(idx_log_end_offset),
            "lag": _int(idx_lag),
            "consumer": consumer,
        })

    total_lag = sum(p["lag"] for p in partitions)

    return {
        "available": True,
        "partitions": partitions,
        "total_lag": total_lag,
        "partition_count": len(partitions),
        "consumer_count": len(consumer_ids),
    }


async def kafka_internals(backend, session_id: str, group: str = "", topic: str = "") -> dict:
    """Collect Kafka internals: consumer group lag, partitions, consumer count."""
    group = group or os.getenv("KAFKA_CONSUMER_GROUP", "analytics")
    topic = topic or os.getenv("KAFKA_TOPIC", "events")
    desc_cmd = [
        "/opt/kafka/bin/kafka-consumer-groups.sh",
        "--bootstrap-server", "localhost:9092",
        "--describe", "--group", group,
    ]
    topics_cmd = [
        "/opt/kafka/bin/kafka-topics.sh",
        "--bootstrap-server", "localhost:9092",
        "--describe", "--topic", topic,
    ]

    desc_out, topics_out = await asyncio.gather(
        _exec_in_backend(backend, session_id, "kafka", desc_cmd),
        _exec_in_backend(backend, session_id, "kafka", topics_cmd),
    )

    if desc_out is None:
        return {"available": False, "error": "kafka unreachable"}

    parsed = parse_kafka_consumer_groups(desc_out)

    if not parsed.get("available"):
        return parsed

    # Determine topic from topics output
    topic = "events"
    if topics_out:
        for line in topics_out.splitlines():
            line = line.strip()
            if line.startswith("Topic:") and not line.startswith("\t"):
                parts = line.split()
                if len(parts) >= 2:
                    topic = parts[1] if len(parts) >= 2 else "events"
                break

    parsed["topic"] = topic
    parsed["group"] = "analytics"
    return parsed


async def enrich_stream_proc_metrics(
    backend, session_id: str, base_metrics: dict, app_host: str = "localhost", app_port: Optional[int] = None
) -> dict:
    """Enrich base metrics with Kafka internals detail for stream_proc sessions.

    Fetches partition-level consumer lag from the kafka container and merges
    kafka-state (analytics/pubsub summaries) from the app server.

    Returns a copy of base_metrics with an added 'kafka' key containing:
      - consumer_lag:  {total, partitions[{partition, current_offset, log_end_offset, lag, member}]}
      - throughput_bytes_per_sec:  estimated bytes/sec based on message rates
      - active_consumers:  number of active consumer group members
      - partition_count:  number of kafka topic partitions
      - analytics:  {members, lag} summary from the analytics consumer group
      - pubsub:  {enabled, members, lag, consumed} pubsub-demo group status
    On failure (kafka not running, unreachable, etc.) logs a debug message and
    returns a minimal kafka dict with available=False so the frontend can
    degrade gracefully.
    """
    # Attempt to fetch kafka internals (partition-level lag from the broker)
    kafka_data = await kafka_internals(backend, session_id)
    available = kafka_data.get("available", False)

    if not available:
        return base_metrics

    # Default kafka detail structure
    kafka_detail = {
        "available": True,
        "consumer_lag": {
            "total": kafka_data.get("total_lag", 0),
            "partitions": kafka_data.get("partitions", []),
        },
        "partition_count": kafka_data.get("partition_count", 0),
        "active_consumers": kafka_data.get("consumer_count", 0),
        "throughput_bytes_per_sec": 0.0,
        "analytics": {"members": kafka_data.get("consumer_count", 0), "lag": kafka_data.get("total_lag", 0)},
        "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0},
    }

    # Try to fetch /kafka-state from the app for richer analytics+pubsub data
    if app_port is not None or app_host != "localhost":
        target_host = app_host
        target_port = app_port or 8080
    else:
        try:
            app_port = await backend.get_container_port(session_id, "app", 8080)
            target_host = "localhost"
            target_port = app_port
        except Exception:
            app_port = None
            target_port = None

    if target_port is not None:
        try:
            host_part = f"[{target_host}]" if ":" in target_host else target_host
            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.get(f"http://{host_part}:{target_port}/kafka-state")
                if resp.status_code == 200:
                    state_data = resp.json()
                    # Merge member assignments from kafka-state into partition entries
                    member_by_partition = {
                        p["partition"]: p.get("member", "-")
                        for p in state_data.get("partitions", [])
                    }
                    for p in kafka_detail["consumer_lag"]["partitions"]:
                        pn = p.get("partition")
                        if pn is not None:
                            p["member"] = member_by_partition.get(pn, p.get("consumer", "-"))
                    # Override analytics/pubsub with live data from the app
                    kafka_detail["analytics"] = state_data.get("analytics", kafka_detail["analytics"])
                    kafka_detail["pubsub"] = state_data.get("pubsub", kafka_detail["pubsub"])
                    kafka_detail["active_consumers"] = (
                        state_data.get("analytics", {}).get("members", 0)
                        or kafka_data.get("consumer_count", 0)
                    )
        except Exception as exc:
            logger.debug("Could not fetch /kafka-state for session %s: %s", session_id[:8], exc)

    # Compute throughput from produce + consume rates (messages/sec * estimated bytes/msg)
    produce_rate = base_metrics.get("produce_rate", 0) or 0
    consume_rate = base_metrics.get("consume_rate", 0) or 0
    kafka_detail["throughput_bytes_per_sec"] = round((produce_rate + consume_rate) * _AVG_EVENT_BYTES, 1)

    # ── Merge into base metrics ──
    enriched = dict(base_metrics)
    enriched["kafka"] = kafka_detail

    # Also ensure flat kafka fields are populated from internals if the app-level
    # metrics were unavailable (e.g. app metrics endpoint returned before kafka was ready)
    if enriched.get("kafka_consumer_lag") is None and kafka_data.get("total_lag") is not None:
        enriched["kafka_consumer_lag"] = kafka_data["total_lag"]
    if enriched.get("kafka_consumer_count") is None and kafka_data.get("consumer_count") is not None:
        enriched["kafka_consumer_count"] = kafka_data["consumer_count"]

    return enriched


async def redis_internals(backend, session_id: str) -> dict:
    out = await _exec_in_backend(backend, session_id, "redis", ["redis-cli", "INFO", "all"])
    if not out:
        return {"available": False, "error": "redis unreachable or not running"}

    info = _parse_redis_info(out)
    hits = int(info.get("keyspace_hits", 0))
    misses = int(info.get("keyspace_misses", 0))
    total = hits + misses
    hit_ratio = hits / total * 100 if total > 0 else None

    keys_out = await _exec_in_backend(backend, session_id, "redis", ["redis-cli", "KEYS", "*"])
    keys = []
    if keys_out:
        for k in keys_out.strip().splitlines()[:10]:
            k = k.strip()
            if k:
                ttl_out = await _exec_in_backend(backend, session_id, "redis", ["redis-cli", "TTL", k])
                ttl = int(ttl_out.strip()) if ttl_out and ttl_out.strip().lstrip("-").isdigit() else -1
                keys.append({"key": k, "ttl_seconds": ttl})

    mem_limit_mb = 64

    return {
        "available": True,
        "keyspace": keys,
        "commands_per_sec": {
            "get": float(info.get("instantaneous_ops_per_sec", 0)),
            "set": 0,
        },
        "hit_ratio": round(hit_ratio, 1) if hit_ratio is not None else None,
        "memory_used_mb": round(int(info.get("used_memory", 0)) / 1_048_576, 1),
        "memory_limit_mb": mem_limit_mb,
    }
