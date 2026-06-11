import logging
import os
import time
from collections import deque

log = logging.getLogger("rate_limiting")

# ── HTTP request counters ─────────────────────────────────────────────────
request_count = 0
request_allowed = 0
request_denied = 0
request_errors = 0
backend_timeouts = 0

# ── Rate-limit 429 counters per backend ───────────────────────────────────
rate_limited_429 = 0

# ── Latency tracking ──────────────────────────────────────────────────────
latency_sum = 0.0
latency_count = 0

# Latency history for p99 approximation (circular buffer, last 1000 requests)
_LATENCY_HISTORY: list[float] = []
_LATENCY_HISTORY_SIZE = 1000

# ── Rate tracking via sliding window timestamps ───────────────────────────
_request_timestamps: list[float] = []
_RATE_WINDOW = 100

# ── CPU tracking ──────────────────────────────────────────────────────────
_cpu_start = os.times()

# ── Recent request log for debug endpoint ─────────────────────────────────
recent_requests = deque(maxlen=20)


def record_request(elapsed: float, allowed: bool, denied: bool, error: bool):
    global request_count, request_allowed, request_denied, request_errors
    global latency_sum, latency_count, rate_limited_429

    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    _LATENCY_HISTORY.append(elapsed)
    if len(_LATENCY_HISTORY) > _LATENCY_HISTORY_SIZE:
        _LATENCY_HISTORY.pop(0)

    _request_timestamps.append(time.time())
    if len(_request_timestamps) > _RATE_WINDOW:
        _request_timestamps.pop(0)

    if allowed:
        request_allowed += 1
    if denied:
        request_denied += 1
        rate_limited_429 += 1
    if error:
        request_errors += 1


def record_backend_timeout():
    global backend_timeouts, request_errors
    backend_timeouts += 1
    request_errors += 1


def avg_latency() -> float:
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def p99_latency() -> float:
    """Return approximate p99 latency (seconds) from recent history buffer."""
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def current_rps() -> float:
    """Estimate current requests/second from the sliding window."""
    if len(_request_timestamps) < 2:
        return 0.0
    window = time.time() - _request_timestamps[0]
    if window <= 0:
        return 0.0
    return (len(_request_timestamps) - 1) / window


def process_cpu_seconds_total() -> float:
    """Cumulative CPU seconds used by this process (user + system)."""
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)


def error_rate_pct() -> float:
    """Error rate as a percentage of total requests."""
    if request_count == 0:
        return 0.0
    return (request_errors / request_count) * 100.0


def deny_rate_pct() -> float:
    """Rate-limit denial rate as a percentage of total requests."""
    if request_count == 0:
        return 0.0
    return (request_denied / request_count) * 100.0
