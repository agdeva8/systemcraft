import logging
import os
import time

log = logging.getLogger("urlshortener")

# In-process counters — Prometheus scrapes /metrics which reads these directly.
# Names match what the backend scraper expects exactly.
request_count = 0
request_errors = 0
hot_key_count = 0
latency_sum = 0.0
latency_count = 0

# Cumulative process CPU seconds (user + system).
# Cross-platform: os.times() returns (user, system, children_user, children_system, elapsed).
_cpu_start = os.times()


def record_request(elapsed, error=False):
    global request_count, request_errors, latency_sum, latency_count
    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    if error:
        request_errors += 1


def record_hot_key():
    global hot_key_count
    hot_key_count += 1


def avg_latency():
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def process_cpu_seconds_total() -> float:
    """Cumulative CPU seconds used by this process (user + system)."""
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)
