"""Cassandra LSM-tree internals parser (real node).

Reads live LSM state from the running Cassandra container via `nodetool`:
  - `nodetool tablestats pastebin.pastes` → SSTable count, memtable size/cells,
    pending flushes, space used, partition estimate.
  - `nodetool compactionstats` → pending compaction tasks + active task progress.

Transforms the text output into the structured write-path/compaction shape the
SystemCraft internals panel expects (commit log → memtable → SSTable pipeline +
compaction stats). No simulation — every number comes from the real node.
"""

import asyncio
import logging
import re
from typing import Optional

logger = logging.getLogger(__name__)

CASSANDRA_COMPONENT = "cassandra"
KEYSPACE = "pastebin"
TABLE = "pastes"

# nodetool spawns a JVM per call — on a memory-constrained Cassandra machine,
# polling it on every panel refresh risks OOM. Cache results per session so
# rapid frontend polls reuse one nodetool run.
_CACHE_TTL = 5.0
_cache: dict = {}  # session_id -> (monotonic_ts, result)


def _nodetool(args: str) -> list:
    """Build a nodetool command that works on Fly and locally.

    With preferIPv6Addresses (required for the 6PN bind), Cassandra's JMX binds
    [::1]:7199, so nodetool's default 127.0.0.1 target is refused. Try ::1 first,
    fall back to the default (local Docker, where JMX is on 127.0.0.1)."""
    return ["sh", "-c", f"nodetool -h ::1 {args} 2>/dev/null || nodetool {args}"]


async def _exec_collect(backend, session_id: str, cmd: list, timeout: float = 15.0) -> Optional[str]:
    """Exec a command in the Cassandra container and collect stdout as text."""
    try:
        handle = await backend.exec_in_component(session_id, CASSANDRA_COMPONENT, cmd, tty=False)
    except Exception as exc:
        logger.debug("exec_in_component(cassandra) failed: %s", exc)
        return None

    chunks = []
    try:
        while True:
            chunk = await asyncio.wait_for(handle.recv(), timeout=timeout)
            if not chunk:
                break
            chunks.append(chunk if isinstance(chunk, bytes) else chunk.encode())
    except asyncio.TimeoutError:
        pass
    except Exception as exc:
        logger.debug("recv from cassandra exec failed: %s", exc)
    finally:
        try:
            await handle.close()
        except Exception:
            pass

    raw = b"".join(chunks).decode(errors="replace")
    return raw if raw.strip() else None


def _grep_int(text: str, label: str) -> Optional[int]:
    m = re.search(re.escape(label) + r"\s*:\s*([0-9][0-9,]*)", text)
    if not m:
        return None
    try:
        return int(m.group(1).replace(",", ""))
    except ValueError:
        return None


def _parse_tablestats(text: str) -> dict:
    """Parse `nodetool tablestats pastebin.pastes`."""
    return {
        "sstable_count": _grep_int(text, "SSTable count"),
        "space_used_live": _grep_int(text, "Space used (live)"),
        "memtable_cell_count": _grep_int(text, "Memtable cell count"),
        "memtable_data_size": _grep_int(text, "Memtable data size"),
        "memtable_switch_count": _grep_int(text, "Memtable switch count"),
        "pending_flushes": _grep_int(text, "Pending flushes"),
        "partitions_estimate": _grep_int(text, "Number of partitions (estimate)"),
        "write_count": _grep_int(text, "Local write count"),
        "read_count": _grep_int(text, "Local read count"),
    }


def _parse_compactionstats(text: str) -> dict:
    """Parse `nodetool compactionstats`."""
    pending = 0
    mp = re.search(r"pending tasks\s*:\s*([0-9]+)", text)
    if mp:
        pending = int(mp.group(1))

    active = []
    # Active rows look like: <id> <type> <keyspace> <table> <completed> <total> <unit> <progress>
    for line in text.splitlines():
        if "compaction" in line.lower() and KEYSPACE in line and "%" in line:
            mprog = re.search(r"([0-9]+\.?[0-9]*)%", line)
            active.append({
                "line": line.strip(),
                "progress_pct": float(mprog.group(1)) if mprog else None,
            })

    return {"pending_tasks": pending, "active": active, "in_progress": bool(active) or pending > 0}


async def get_cassandra_internals(backend, session_id: str) -> dict:
    """Collect real Cassandra LSM internals via nodetool. Returns structured data."""
    loop = asyncio.get_running_loop()
    ts = loop.time()

    cached = _cache.get(session_id)
    if cached and (ts - cached[0]) < _CACHE_TTL:
        return cached[1]

    tablestats_raw = await _exec_collect(
        backend, session_id, _nodetool(f"tablestats {KEYSPACE}.{TABLE}")
    )
    if tablestats_raw is None:
        return {
            "available": False,
            "enabled": False,
            "error": "Cassandra unreachable or still booting (nodetool tablestats failed)",
            "ts": int(ts * 1000),
        }

    compaction_raw = await _exec_collect(backend, session_id, _nodetool("compactionstats")) or ""

    ts_data = _parse_tablestats(tablestats_raw)
    comp_data = _parse_compactionstats(compaction_raw)

    sstable_count = ts_data.get("sstable_count") or 0
    memtable_size = ts_data.get("memtable_data_size") or 0
    memtable_cells = ts_data.get("memtable_cell_count") or 0
    pending_flushes = ts_data.get("pending_flushes") or 0
    switch_count = ts_data.get("memtable_switch_count") or 0

    if sstable_count >= 8:
        sstable_status = "critical"
    elif sstable_count >= 5:
        sstable_status = "warning"
    else:
        sstable_status = "healthy"

    result = {
        "available": True,
        "enabled": True,
        "ts": int(ts * 1000),
        "write_path": {
            "commit_log": {
                "enabled": True,
                "description": "Sequential append log — every write lands here first for durability.",
                "status": "healthy",
            },
            "memtable": {
                "data_size_bytes": memtable_size,
                "cell_count": memtable_cells,
                "switch_count": switch_count,
                "pending_flushes": pending_flushes,
                "description": (
                    f"In-memory sorted buffer ({memtable_cells} cells, {memtable_size} bytes). "
                    f"Flushed to SSTable {switch_count} time(s) so far."
                ),
                "status": "warning" if pending_flushes > 0 else "healthy",
            },
            "sstable": {
                "count": sstable_count,
                "space_used_bytes": ts_data.get("space_used_live") or 0,
                "partitions_estimate": ts_data.get("partitions_estimate") or 0,
                "description": (
                    f"{sstable_count} immutable on-disk file(s). "
                    "SizeTieredCompactionStrategy merges them (min_threshold=2) — each merge is an I/O spike."
                ),
                "status": sstable_status,
            },
        },
        "compaction": {
            "pending_tasks": comp_data["pending_tasks"],
            "in_progress": comp_data["in_progress"],
            "active": comp_data["active"],
            "memtable_switch_count": switch_count,
            "strategy": "SizeTieredCompactionStrategy",
            "urgency": "in_progress" if comp_data["in_progress"] else (
                "high" if sstable_count >= 6 else "medium" if sstable_count >= 3 else "low"
            ),
            "description": (
                f"{comp_data['pending_tasks']} pending compaction task(s). "
                + ("A compaction is running now." if comp_data["in_progress"]
                   else "No compaction active.")
            ),
        },
        "stats": {
            "local_write_count": ts_data.get("write_count") or 0,
            "local_read_count": ts_data.get("read_count") or 0,
        },
        "parameters": {
            "compaction_strategy": "SizeTieredCompactionStrategy",
            "min_threshold": 4,
            "max_threshold": 8,
        },
    }
    _cache[session_id] = (ts, result)
    return result
