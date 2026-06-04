import logging
import os
import time

log = logging.getLogger("search")

# ── HTTP request metrics ──────────────────────────────────────────────
request_count = 0
request_errors = 0
latency_sum = 0.0
latency_count = 0

_LATENCY_HISTORY = []
_LATENCY_HISTORY_SIZE = 1000

# ── Search-specific metrics ───────────────────────────────────────────
search_count = 0
search_results_total = 0
es_query_latency_ms_sum = 0.0
es_query_latency_count = 0
postgres_search_count = 0  # state0 — LIKE queries
es_search_count = 0         # state1/2 — ES queries
es_refresh_interval_sec = 1.0  # updated from ES client

# Cumulative process CPU seconds (user + system)
_cpu_start = os.times()


def record_request(elapsed: float, error: bool = False):
    global request_count, request_errors, latency_sum, latency_count
    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    _LATENCY_HISTORY.append(elapsed)
    if len(_LATENCY_HISTORY) > _LATENCY_HISTORY_SIZE:
        _LATENCY_HISTORY.pop(0)
    if error:
        request_errors += 1


def p99_latency() -> float:
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def avg_latency() -> float:
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def record_search(results_count: int, query_latency_ms: float, backend: str):
    global search_count, search_results_total
    global es_query_latency_ms_sum, es_query_latency_count
    global postgres_search_count, es_search_count

    search_count += 1
    search_results_total += results_count

    if backend == "elasticsearch":
        es_query_latency_ms_sum += query_latency_ms
        es_query_latency_count += 1
        es_search_count += 1
    elif backend == "postgres":
        postgres_search_count += 1


def record_es_counter(counter_name: str, value: int = 1):
    """Increment an ES-related counter by value."""
    global es_search_count
    if counter_name == "es_search":
        es_search_count += value


def avg_es_latency_ms() -> float:
    if es_query_latency_count == 0:
        return 0.0
    return es_query_latency_ms_sum / es_query_latency_count


def process_cpu_seconds_total() -> float:
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)
