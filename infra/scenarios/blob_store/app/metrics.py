import logging
import os
import time
from collections import deque

log = logging.getLogger("blob_store")

# In-process counters
request_count = 0
request_errors = 0
upload_count = 0
upload_bytes_total = 0
download_count = 0
download_bytes_total = 0
presigned_url_count = 0
direct_upload_count = 0
presigned_download_count = 0
cdn_cache_hits = 0
cdn_cache_misses = 0

latency_sum = 0.0
latency_count = 0

# Memory pressure tracking
_memory_peaks = deque(maxlen=100)

# Cumulative process CPU seconds
_cpu_start = os.times()


def record_request(elapsed: float, error: bool = False):
    global request_count, request_errors, latency_sum, latency_count
    request_count += 1
    latency_sum += elapsed
    latency_count += 1
    if error:
        request_errors += 1


def record_upload(bytes_size: int):
    global upload_count, upload_bytes_total
    upload_count += 1
    upload_bytes_total += bytes_size


def record_download(bytes_size: int):
    global download_count, download_bytes_total
    download_count += 1
    download_bytes_total += bytes_size


def record_presigned_url():
    global presigned_url_count
    presigned_url_count += 1


def record_direct_upload():
    global direct_upload_count
    direct_upload_count += 1


def record_presigned_download():
    global presigned_download_count
    presigned_download_count += 1


def record_cdn_cache_hit():
    global cdn_cache_hits
    cdn_cache_hits += 1


def record_cdn_cache_miss():
    global cdn_cache_misses
    cdn_cache_misses += 1


def record_memory_pressure(mem_mb: float):
    _memory_peaks.append({"ts": time.time(), "mem_mb": mem_mb})


def avg_latency() -> float:
    if latency_count == 0:
        return 0.0
    return latency_sum / latency_count


def p99_latency() -> float:
    """Return approximate p99 — uses recent average * 2 as proxy."""
    avg = avg_latency()
    return avg * 2.0


def upload_rate() -> float:
    """Approximate rate per second."""
    return upload_count / max(time.time() - _cpu_start.user, 1)


def download_rate() -> float:
    return download_count / max(time.time() - _cpu_start.user, 1)


def process_cpu_seconds_total() -> float:
    t = os.times()
    return (t.user - _cpu_start.user) + (t.system - _cpu_start.system)


def get_memory_usage_mb() -> float:
    """Get current process memory usage in MB."""
    try:
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0
    except Exception:
        return 0.0


def cdn_hit_ratio() -> float:
    total = cdn_cache_hits + cdn_cache_misses
    if total == 0:
        return 0.0
    return cdn_cache_hits / total
