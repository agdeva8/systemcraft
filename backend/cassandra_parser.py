"""Cassandra LSM-tree internals parser.

Fetches simulated Cassandra LSM-tree state from the write_scaling (Pastebin)
application's /internals/lsm endpoint and transforms it into a structured
representation of the LSM write path suitable for the SystemCraft UI internals
panel.

Exposed internals:
  - Write path pipeline: commit log → memtable → SSTable (size/health per stage)
  - Compaction: minor vs major cycle counts, in-progress flag, last I/O spike latency
  - Read repair probability: derived from compaction frequency and memtable churn

The write_scaling app simulates Cassandra via in-process LSM semantics backed by
Postgres. No actual Cassandra node runs; the simulation models:
  - memtable (in-memory sorted buffer, flushed at CAS_MEMTABLE_FLUSH_SIZE writes)
  - SSTable (counted, "compacted" every N writes with injected I/O delay)
  - Compaction storms (periodic write stalls simulating major compaction I/O)
"""

import asyncio
import json
import logging
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

# ── Default configuration (mirrors cassandra_backend.py defaults) ───────────
_DEFAULT_MEMTABLE_FLUSH_SIZE = 1000
_DEFAULT_MINOR_COMPACTION_INTERVAL = 5000
_DEFAULT_MAJOR_COMPACTION_INTERVAL = 20000


async def _fetch_app_internals_lsm(
    backend, session_id: str, app_port: Optional[int], app_host: str = "localhost"
) -> Optional[dict]:
    """Fetch raw LSM internals from the Pastebin app's /internals/lsm endpoint.

    Returns the parsed JSON dict on success, or None if the app is unreachable
    or the LSM backend is not enabled.
    """
    if app_port is not None:
        host_part = f"[{app_host}]" if ":" in app_host else app_host
        url = f"http://{host_part}:{app_port}/internals/lsm"
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    resp = await client.get(url)
                    if resp.status_code == 200:
                        return resp.json()
                    if resp.status_code == 404:
                        # Endpoint exists but LSM not enabled
                        data = resp.json() if resp.text else {}
                        return data
            except Exception:
                if attempt < 2:
                    await asyncio.sleep(0.5)

    # Fallback: try in-container curl
    try:
        handle = await backend.exec_in_component(
            session_id, "app",
            ["curl", "-sf", "--max-time", "2", "http://127.0.0.1:8080/internals/lsm"],
            tty=False,
        )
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
        raw = b"".join(chunks).decode(errors="replace")
        if raw.strip():
            return json.loads(raw)
    except Exception as exc:
        logger.debug("In-container curl to /internals/lsm failed: %s", exc)

    return None


def _compute_read_repair_probability(
    compaction_count: int,
    flush_count: int,
    sstable_count: int,
    total_writes: int,
) -> float:
    """Estimate read repair probability from LSM churn.

    In real Cassandra, read repair is triggered when a read encounters
    inconsistent replicas. The probability rises with:
      - More SSTables (wider read path → more chance stale data is encountered)
      - Higher compaction frequency (compaction stress correlates with stale replicas)
      - Higher write throughput (more un-compacted data)

    Returns a value between 0.0 and 1.0 representing the approximate
    probability that a read will need repair.
    """
    if total_writes <= 0:
        return 0.0

    # Base probability scales with sstable_count (more SSTables = wider read)
    sstable_factor = min(sstable_count / 10.0, 0.5)

    # Compaction frequency factor: frequent compaction cycles suggest
    # high write pressure and more opportunities for stale reads
    max_compactions = 100
    compaction_factor = min(compaction_count / max_compactions, 0.3)

    # Flush frequency factor: frequent memtable flushes = high write throughput
    flush_rate = flush_count / max(total_writes, 1)
    flush_factor = min(flush_rate * 8.0, 0.2)

    return round(sstable_factor + compaction_factor + flush_factor, 4)


async def get_cassandra_internals(
    backend, session_id: str,
    app_port: Optional[int] = None,
    app_host: str = "localhost",
) -> dict:
    """Collect Cassandra LSM-tree internals and return structured data.

    Parameters:
        backend: The SessionBackend instance for exec operations.
        session_id: SystemCraft session ID.
        app_port: Optional mapped host port for the app container.
        app_host: App container host (defaults to localhost; use IPv6 on Fly).

    Returns:
        A dict with keys:
          - available (bool): Whether Cassandra/LSM data was successfully retrieved.
          - enabled (bool): Whether LSM mode is active on the Pastebin app.
          - write_path (dict): commit_log, memtable, sstable pipeline stages.
          - compaction (dict): Compaction cycle stats + I/O spike info.
          - read_repair_probability (float): Estimated 0.0-1.0.
          - parameters (dict): Current LSM configuration constants.
          - error (str, optional): Error message on failure.
    """
    ts = asyncio.get_running_loop().time()

    raw = await _fetch_app_internals_lsm(backend, session_id, app_port, app_host)

    if raw is None:
        logger.warning("Cassandra internals unavailable for session %s", session_id[:8])
        return {
            "available": False,
            "enabled": False,
            "error": "unable to reach Pastebin app /internals/lsm",
            "ts": int(ts * 1000),
        }

    enabled = raw.get("enabled", False)
    if not enabled:
        return {
            "available": True,
            "enabled": False,
            "message": "LSM write mode is not active on this session",
            "ts": int(ts * 1000),
        }

    # Extract stats from the app's response
    memtable_size = raw.get("memtable_size", 0)
    memtable_flush_size = raw.get("memtable_flush_size", _DEFAULT_MEMTABLE_FLUSH_SIZE)
    sstable_count = raw.get("sstable_count", 0)
    flush_count = raw.get("flush_count", 0)
    compaction_count = raw.get("compaction_count", 0)
    compacting = raw.get("compacting", False)
    last_compaction_latency_ms = raw.get("last_compaction_latency_ms", 0)
    minor_interval = raw.get("minor_compaction_interval", _DEFAULT_MINOR_COMPACTION_INTERVAL)
    major_interval = raw.get("major_compaction_interval", _DEFAULT_MAJOR_COMPACTION_INTERVAL)

    # Derive total writes from flush_count * memtable_flush_size + current memtable
    total_writes = flush_count * memtable_flush_size + memtable_size

    read_repair_prob = _compute_read_repair_probability(
        compaction_count=compaction_count,
        flush_count=flush_count,
        sstable_count=sstable_count,
        total_writes=total_writes,
    )

    # Determine compaction urgency (for frontend visual state)
    if compacting:
        compaction_urgency = "in_progress"
    elif sstable_count >= 6:
        compaction_urgency = "high"
    elif sstable_count >= 3:
        compaction_urgency = "medium"
    else:
        compaction_urgency = "low"

    # Determine memtable fill percentage
    memtable_fill_pct = round(min(memtable_size / max(memtable_flush_size, 1), 1.0) * 100, 1)

    return {
        "available": True,
        "enabled": True,
        "ts": int(ts * 1000),
        "write_path": {
            "commit_log": {
                "enabled": True,
                "description": "Sequential append log — all writes land here first for durability.",
                "status": "healthy",
            },
            "memtable": {
                "size": memtable_size,
                "max_size": memtable_flush_size,
                "fill_percent": memtable_fill_pct,
                "description": (
                    f"In-memory sorted buffer ({memtable_size}/{memtable_flush_size} writes). "
                    "Flushed to SSTable when full."
                ),
                "status": "warning" if memtable_fill_pct > 80 else "healthy",
            },
            "sstable": {
                "count": sstable_count,
                "description": (
                    f"{sstable_count} immutable on-disk file(s). "
                    "Compaction merges them periodically to bound read amplification."
                ),
                "status": "warning" if sstable_count >= 5 else ("critical" if sstable_count >= 8 else "healthy"),
            },
        },
        "compaction": {
            "total_compaction_count": compaction_count,
            "in_progress": compacting,
            "last_latency_ms": last_compaction_latency_ms,
            "minor_interval_writes": minor_interval,
            "major_interval_writes": major_interval,
            "flush_count": flush_count,
            "urgency": compaction_urgency,
            "description": (
                f"{compaction_count} compactions completed. "
                f"Minor every ~{minor_interval} writes, major every ~{major_interval} writes."
            ),
        },
        "read_repair_probability": read_repair_prob,
        "parameters": {
            "memtable_flush_size": memtable_flush_size,
            "minor_compaction_interval": minor_interval,
            "major_compaction_interval": major_interval,
        },
    }
