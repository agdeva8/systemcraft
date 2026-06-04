import logging
import os
import time
from collections import deque

log = logging.getLogger("fan_out")

# ── HTTP request metrics ──────────────────────────────────────────────────
request_count = 0
request_errors = 0
latency_sum = 0.0
latency_count = 0

_LATENCY_HISTORY = []
_LATENCY_HISTORY_SIZE = 1000

# ── Fan-out specific metrics ──────────────────────────────────────────────
posts_created = 0
fanout_entries_written = 0      # total feed entries created (write amplification)
fanout_operations = 0           # number of fan-out operations (posts)
write_amplification_sum = 0     # cumulative sum of fanout_entries / post
write_amplification_count = 0   # number of writes with amplification measured
feed_reads = 0                  # number of feed read operations
feed_read_latency_sum = 0.0     # cumulative read latency
feed_read_latency_count = 0     # number of feed read latency samples

# ── Connection exhaustion tracking ────────────────────────────────────────
connection_timeouts = 0

# ── Rate calculation ──────────────────────────────────────────────────────
_post_timestamps = []
_feed_read_timestamps = []
_RATE_WINDOW = 100

# ── CPU tracking ──────────────────────────────────────────────────────────
_cpu_start = os.times()

# ── Recent activity (for UI display) ──────────────────────────────────────
recent_posts = deque(maxlen=20)
recent_feed_accesses = deque(maxlen=20)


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


def record_post_created(entry_count: int = 1):
    """Record a post creation with its write amplification (fanout entries created)."""
    global posts_created, fanout_entries_written, fanout_operations
    global write_amplification_sum, write_amplification_count
    posts_created += 1
    fanout_entries_written += entry_count
    fanout_operations += 1
    write_amplification_sum += entry_count
    write_amplification_count += 1
    _post_timestamps.append(time.time())
    if len(_post_timestamps) > _RATE_WINDOW:
        _post_timestamps.pop(0)


def record_post_no_fanout():
    """Record a post creation without fanout (for fan-out-on-read mode)."""
    global posts_created
    posts_created += 1
    _post_timestamps.append(time.time())
    if len(_post_timestamps) > _RATE_WINDOW:
        _post_timestamps.pop(0)


def record_feed_read(elapsed: float):
    """Record a feed read with its latency."""
    global feed_reads, feed_read_latency_sum, feed_read_latency_count
    feed_reads += 1
    feed_read_latency_sum += elapsed
    feed_read_latency_count += 1
    _feed_read_timestamps.append(time.time())
    if len(_feed_read_timestamps) > _RATE_WINDOW:
        _feed_read_timestamps.pop(0)


def record_connection_timeout():
    global connection_timeouts
    connection_timeouts += 1


def avg_write_amplification() -> float:
    """Average fanout entries per post (write amplification factor)."""
    if write_amplification_count == 0:
        return 0.0
    return write_amplification_sum / write_amplification_count


def avg_feed_read_latency() -> float:
    """Average feed read latency in seconds."""
    if feed_read_latency_count == 0:
        return 0.0
    return feed_read_latency_sum / feed_read_latency_count


def post_rate() -> float:
    if len(_post_timestamps) < 2:
        return 0.0
    window = time.time() - _post_timestamps[0]
    if window == 0:
        return 0.0
    return (len(_post_timestamps) - 1) / window


def feed_read_rate() -> float:
    if len(_feed_read_timestamps) < 2:
        return 0.0
    window = time.time() - _feed_read_timestamps[0]
    if window == 0:
        return 0.0
    return (len(_feed_read_timestamps) - 1) / window


def avg_latency() -> float:
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def p99_latency() -> float:
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def p99_feed_read_latency() -> float:
    """Approximate p99 feed read latency from HTTP latency buffer (proxy metric)."""
    return p99_latency()


def process_cpu_seconds_total() -> float:
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)
