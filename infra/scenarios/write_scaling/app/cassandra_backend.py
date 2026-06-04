"""Cassandra backend for LSM compaction I/O spike simulation (state2_lsm_compaction).

This module simulates Cassandra's LSM-tree write path and the periodic I/O
spikes caused by SSTable compaction. Instead of running a full Cassandra
instance, we use Postgres as the backing store and inject artificial delays
that mimic the LSM compaction behavior:

- Memtable flush: every N writes, simulate a memtable flush (small delay)
- Minor compaction: every M writes, simulate minor compaction (medium delay)
- Major compaction: every K writes, simulate major compaction (large I/O spike)

This produces observable p99 latency spikes that correlate with "compaction"
cycles, teaching the user how LSM-tree write amplification manifests as
periodic latency degradation.
"""

import logging
import os
import threading
import time

log = logging.getLogger("pastebin")

# Configuration
MEMTABLE_FLUSH_SIZE = int(os.getenv("CAS_MEMTABLE_FLUSH_SIZE", "1000"))
MINOR_COMPACTION_INTERVAL = int(os.getenv("CAS_MINOR_COMPACTION_INTERVAL", "5000"))
MAJOR_COMPACTION_INTERVAL = int(os.getenv("CAS_MAJOR_COMPACTION_INTERVAL", "20000"))
COMPACTION_IO_DELAY_MS = int(os.getenv("CAS_COMPACTION_IO_DELAY_MS", "200"))
MAJOR_COMPACTION_IO_DELAY_MS = int(os.getenv("CAS_MAJOR_COMPACTION_IO_DELAY_MS", "800"))

# State
_write_count = 0
_write_count_lock = threading.Lock()
_compacting = False
_compaction_lock = threading.Lock()
_compaction_count = 0
_flush_count = 0
_memtable_size = 0
_memtable_lock = threading.Lock()
_sstable_count = 0
_compaction_in_progress = False
_last_compaction_latency_ms = 0

# Background compaction thread state
_compaction_thread = None
_compaction_stop = threading.Event()


def get_stats() -> dict:
    """Return current LSM tree state for metrics."""
    with _write_count_lock:
        wc = _write_count
    with _compaction_lock:
        cc = _compaction_count
        fc = _flush_count
        compacting = _compacting
        last_lat = _last_compaction_latency_ms
    with _memtable_lock:
        mt = _memtable_size
        sst = _sstable_count
    return {
        "write_count": wc,
        "memtable_size": mt,
        "sstable_count": sst,
        "flush_count": fc,
        "compaction_count": cc,
        "compacting": compacting,
        "last_compaction_latency_ms": last_lat,
        "compaction_in_progress": _compaction_in_progress,
    }


def write_paste_with_lsm(paste_id: str, title: str, content: str) -> dict:
    """Write a paste through the simulated LSM write path.

    1. Write to commit log (fast — always returns immediately)
    2. Insert into memtable (in-memory)
    3. When memtable is full, trigger flush to SSTable
    4. Every N SSTables, trigger compaction (I/O spike)

    Returns a dict with timing info for observability.
    """
    global _write_count, _memtable_size, _flush_count, _sstable_count
    global _compaction_count, _last_compaction_latency_ms, _compaction_in_progress

    t0 = time.time()
    compaction_delay = 0.0

    # Step 1: Commit log write (simulated — always fast)
    # In real Cassandra, this is a sequential disk write.

    # Step 2: Memtable insert
    with _memtable_lock:
        _memtable_size += 1

    # Step 3: Check if memtable needs flush
    needs_flush = False
    with _memtable_lock:
        if _memtable_size >= MEMTABLE_FLUSH_SIZE:
            needs_flush = True

    if needs_flush:
        _compaction_in_progress = True
        with _memtable_lock:
            _memtable_size = 0
            _sstable_count += 1

        # Simulate flush I/O delay
        flush_delay = COMPACTION_IO_DELAY_MS / 1000.0
        time.sleep(flush_delay)
        compaction_delay += flush_delay

        with _compaction_lock:
            _flush_count += 1
            _compacting = False

        log.info("LSM: Memtable flushed to SSTable (delay=%.0fms, sstable_count=%d)",
                 flush_delay * 1000, _sstable_count)

        # Step 4: Check if compaction is needed
        needs_compaction = False
        is_major = False
        with _write_count_lock:
            if _write_count > 0 and _write_count % MAJOR_COMPACTION_INTERVAL == 0:
                needs_compaction = True
                is_major = True
            elif _write_count > 0 and _write_count % MINOR_COMPACTION_INTERVAL == 0:
                needs_compaction = True

        if needs_compaction:
            delay_ms = MAJOR_COMPACTION_IO_DELAY_MS if is_major else COMPACTION_IO_DELAY_MS
            comp_label = "major" if is_major else "minor"

            with _compaction_lock:
                _compacting = True
                _last_compaction_latency_ms = delay_ms

            log.warning("LSM: %s compaction starting (delay=%.0fms, sstables=%d)",
                        comp_label, delay_ms, _sstable_count)

            # Simulate I/O spike during compaction
            time.sleep(delay_ms / 1000.0)
            compaction_delay += delay_ms / 1000.0

            with _compaction_lock:
                _compaction_count += 1
                _compacting = False
                _sstable_count = max(0, _sstable_count - 4)

            log.info("LSM: %s compaction complete (latency=%.0fms)", comp_label, delay_ms)

        _compaction_in_progress = False

    with _write_count_lock:
        _write_count += 1

    total_time = time.time() - t0
    return {
        "paste_id": paste_id,
        "lsm_write_time_ms": round(total_time * 1000, 2),
        "compaction_delay_ms": round(compaction_delay * 1000, 2),
        "compacting": compaction_delay > 0,
    }


def _compaction_loop():
    """Background thread: simulate periodic compaction cycles."""
    global _compaction_count, _compacting, _last_compaction_latency_ms
    global _compaction_in_progress, _sstable_count

    while not _compaction_stop.is_set():
        _compaction_stop.wait(30.0)
        if _compaction_stop.is_set():
            break

        with _memtable_lock:
            sst = _sstable_count

        if sst >= 4:
            with _compaction_lock:
                _compacting = True
                _compaction_in_progress = True

            delay_ms = MAJOR_COMPACTION_IO_DELAY_MS
            with _compaction_lock:
                _last_compaction_latency_ms = delay_ms

            log.warning("LSM: Background major compaction triggered (sstables=%d, delay=%dms)",
                        sst, delay_ms)
            time.sleep(delay_ms / 1000.0)

            with _compaction_lock:
                _compaction_count += 1
                _compacting = False
                _compaction_in_progress = False
                _sstable_count = max(0, _sstable_count - 4)

            log.info("LSM: Background compaction complete")


def start_compaction_thread():
    """Start the background compaction simulation thread."""
    global _compaction_thread
    if _compaction_thread is not None and _compaction_thread.is_alive():
        return
    _compaction_stop.clear()
    _compaction_thread = threading.Thread(target=_compaction_loop, daemon=True, name="lsm-compaction")
    _compaction_thread.start()
    log.info("LSM compaction simulation thread started")


def stop_compaction_thread():
    """Stop the background compaction simulation thread."""
    global _compaction_thread
    _compaction_stop.set()
    if _compaction_thread is not None:
        _compaction_thread.join(timeout=5)
        _compaction_thread = None
