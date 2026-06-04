"""Metrics counters for the Pastebin application.

Tracks HTTP request volume, latency, errors, and write-mode-specific counters
(queue depth, LSM compaction cycles, etc.).
"""

import logging
import os
import time

log = logging.getLogger("pastebin")

# ── HTTP request counters ──────────────────────────────────────────────────
request_count = 0
request_errors = 0
latency_sum = 0.0
latency_count = 0

# Latency history for p99 approximation (circular buffer)
_LATENCY_HISTORY = []
_LATENCY_HISTORY_SIZE = 1000

# ── Write counters ─────────────────────────────────────────────────────────
writes_total = 0
writes_async_queued = 0
writes_sync = 0
writes_lsm = 0
lsm_compaction_events = 0

# ── Queue counters (state1_async_queue) ────────────────────────────────────
queue_depths = []  # sampled queue depths
_MAX_QUEUE_SAMPLES = 100

# ── Process CPU ────────────────────────────────────────────────────────────
_cpu_start = os.times()


def process_cpu_seconds_total() -> float:
    """Cumulative CPU seconds used by this process (user + system)."""
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)


def record_request(elapsed: float, error: bool = False):
    """Record a single HTTP request with its latency."""
    global request_count, request_errors, latency_sum, latency_count
    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    _LATENCY_HISTORY.append(elapsed)
    if len(_LATENCY_HISTORY) > _LATENCY_HISTORY_SIZE:
        _LATENCY_HISTORY.pop(0)
    if error:
        request_errors += 1


def record_sync_write():
    """Record a synchronous write to Postgres."""
    global writes_total, writes_sync
    writes_total += 1
    writes_sync += 1


def record_async_write():
    """Record a write queued to Redis."""
    global writes_total, writes_async_queued
    writes_total += 1
    writes_async_queued += 1


def record_lsm_write():
    """Record a write through the LSM tree path."""
    global writes_total, writes_lsm
    writes_total += 1
    writes_lsm += 1


def record_compaction_event():
    """Record a compaction event (for tracking LSM I/O spikes)."""
    global lsm_compaction_events
    lsm_compaction_events += 1


def avg_latency() -> float:
    """Return average latency in seconds."""
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def p99_latency() -> float:
    """Return approximate p99 latency in seconds."""
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.99)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def p95_latency() -> float:
    """Return approximate p95 latency in seconds."""
    if not _LATENCY_HISTORY:
        return 0.0
    sorted_hist = sorted(_LATENCY_HISTORY)
    idx = int(len(sorted_hist) * 0.95)
    if idx >= len(sorted_hist):
        idx = len(sorted_hist) - 1
    return sorted_hist[idx]


def record_queue_depth(depth: int):
    """Sample queue depth for trend tracking."""
    queue_depths.append(depth)
    if len(queue_depths) > _MAX_QUEUE_SAMPLES:
        queue_depths.pop(0)


def avg_queue_depth() -> float:
    """Average queue depth over the sampling window."""
    if not queue_depths:
        return 0.0
    return sum(queue_depths) / len(queue_depths)
