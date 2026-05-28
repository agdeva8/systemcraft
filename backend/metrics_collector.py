import asyncio
import logging
import time
from typing import Optional

logger = logging.getLogger(__name__)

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
    import httpx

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
        "session",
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

    hit_ratio_raw = m.get("cache_hit_ratio")
    redis_hit_ratio = round(hit_ratio_raw * 100, 1) if hit_ratio_raw is not None else None
    redis_mem = m.get("redis_memory_used_mb")
    redis_memory_mb = round(redis_mem, 1) if redis_mem is not None else None

    db_cpu = await _read_cpu(backend, session_id, "postgres")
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
        "app_cpu": app_cpu,
        "rps": rps,
    }


async def postgres_internals(backend, session_id: str) -> dict:
    psql = ["psql", "-U", "postgres", "-d", "urlshortener", "-t", "-c"]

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
