import logging
import os
import time
from collections import deque

log = logging.getLogger("stream_proc")

# ── Kafka counters (existing, kept for async mode) ──────────────────────
messages_produced = 0
messages_consumed = 0
produce_errors = 0
consume_errors = 0

# ── At-least-once delivery demo counters ─────────────────────────────────
# Populated by consumer.py when ENABLE_AT_LEAST_ONCE_DEMO=true
at_least_once_crash_total = 0
at_least_once_duplicate_msgs_total = 0

# For rate calculation — sliding window via last N timestamps (N=100)
_produce_timestamps = []
_consume_timestamps = []
_RATE_WINDOW = 100

# Cumulative process CPU seconds (user + system).
_cpu_start = os.times()

# ── HTTP request metrics (matched to backend collector expectations) ───
request_count = 0
request_errors = 0
latency_sum = 0.0
latency_count = 0

# Latency history for p99 approximation (circular buffer, last 1000 requests)
_LATENCY_HISTORY = []
_LATENCY_HISTORY_SIZE = 1000


recent_produced = deque(maxlen=20)
recent_consumed = deque(maxlen=20)


def record_produced(event_dict=None):
    global messages_produced
    messages_produced += 1
    _produce_timestamps.append(time.time())
    if len(_produce_timestamps) > _RATE_WINDOW:
        _produce_timestamps.pop(0)
    if event_dict is not None:
        recent_produced.appendleft(event_dict)


def record_consumed(event_dict=None):
    global messages_consumed
    messages_consumed += 1
    _consume_timestamps.append(time.time())
    if len(_consume_timestamps) > _RATE_WINDOW:
        _consume_timestamps.pop(0)
    if event_dict is not None:
        recent_consumed.appendleft(event_dict)


def get_recent_produced():
    return list(recent_produced)


def get_recent_consumed():
    return list(recent_consumed)


def record_produce_error():
    global produce_errors
    produce_errors += 1


def record_consume_error():
    global consume_errors
    consume_errors += 1


def produce_rate():
    if len(_produce_timestamps) < 2:
        return 0.0
    window = time.time() - _produce_timestamps[0]
    if window == 0:
        return 0.0
    return (len(_produce_timestamps) - 1) / window


def consume_rate():
    if len(_consume_timestamps) < 2:
        return 0.0
    window = time.time() - _consume_timestamps[0]
    if window == 0:
        return 0.0
    return (len(_consume_timestamps) - 1) / window


def process_cpu_seconds_total() -> float:
    """Cumulative CPU seconds used by this process (user + system)."""
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)


def record_request(elapsed: float, error: bool = False):
    """Record a single HTTP request with its latency.  Backend collector uses
    latency_p99 = http_request_latency_seconds * 1000."""
    global request_count, request_errors, latency_sum, latency_count
    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    _LATENCY_HISTORY.append(elapsed)
    if len(_LATENCY_HISTORY) > _LATENCY_HISTORY_SIZE:
        _LATENCY_HISTORY.pop(0)
    if error:
        request_errors += 1


def avg_latency() -> float:
    """Return average latency in seconds."""
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def p99_latency() -> float:
    """Return approximate p99 latency in seconds from the recent history buffer."""
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]
