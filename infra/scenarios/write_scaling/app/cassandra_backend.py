"""Real Cassandra backend for the LSM compaction scenario (state2_lsm_compaction).

This is a *real* single-node Cassandra 4.1 instance (no simulation). Writes go
through the genuine LSM write path: commit log → memtable → SSTable flush →
SizeTieredCompactionStrategy compaction. The table is created with an aggressive
compaction config (min_threshold=2) so that under sustained write load,
compaction fires frequently and produces the teachable periodic I/O spike —
visible as read p99 degradation and write-queue backpressure.

Connection is established lazily in a background thread because Cassandra takes
~60-90s to become CQL-ready. Until connected, reads/writes raise so the caller
can surface a 503.

Live internals (memtable bytes, SSTable count, pending/completed compactions)
are read by the backend via `nodetool` inside the Cassandra container
(see backend/cassandra_parser.py). This module exposes the lighter set of
counters that the app /metrics + /health endpoints need, sourced over CQL from
Cassandra's system virtual tables.
"""

import logging
import os
import threading
import time

log = logging.getLogger("pastebin")

# The cassandra-driver logs ERROR for every failed connect attempt during
# startup retries (Cassandra boots in ~73s). Suppress so "Control connection
# failed to connect" doesn't alarm readers — our retry loop handles recovery.
logging.getLogger("cassandra.cluster").setLevel(logging.CRITICAL)
logging.getLogger("cassandra.connection").setLevel(logging.CRITICAL)

# ── Configuration ───────────────────────────────────────────────────────────
# The backend wraps IPv6 hostnames in brackets (for URL contexts like
# postgresql://[::1]:5432). The cassandra-driver wants a BARE address, so strip
# the brackets — otherwise Cluster() treats "[fdaa:...]" as a hostname and never
# connects (keyspace never gets created).
CASSANDRA_HOSTS = [h.strip().strip("[]") for h in os.getenv("CASSANDRA_HOSTS", "cassandra").split(",") if h.strip()]
CASSANDRA_PORT = int(os.getenv("CASSANDRA_PORT", "9042"))
KEYSPACE = os.getenv("CASSANDRA_KEYSPACE", "pastebin")
# Aggressive STCS so compaction is frequent enough to observe on the demo timeline.
COMPACTION_MIN_THRESHOLD = int(os.getenv("CAS_COMPACTION_MIN_THRESHOLD", "2"))
COMPACTION_MAX_THRESHOLD = int(os.getenv("CAS_COMPACTION_MAX_THRESHOLD", "4"))
STATS_CACHE_TTL = 2.0  # seconds — /metrics is scraped ~every 2s

# ── Module state ──────────────────────────────────────────────────────────────
_cluster = None
_session = None
_connected = threading.Event()
_connect_thread = None
_connect_stop = threading.Event()
_insert_stmt = None
_select_stmt = None

_write_count = 0
_write_count_lock = threading.Lock()
_baseline_compactions = 0  # compaction_history count at connect → report delta

# get_stats cache
_stats_cache = {}
_stats_cache_ts = 0.0
_stats_lock = threading.Lock()


def _schema_cql():
    return [
        (
            f"CREATE KEYSPACE IF NOT EXISTS {KEYSPACE} "
            "WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}"
        ),
        (
            f"CREATE TABLE IF NOT EXISTS {KEYSPACE}.pastes ("
            "  paste_id text PRIMARY KEY,"
            "  title text,"
            "  content text,"
            "  created_at timestamp"
            ") WITH compaction = {"
            "  'class': 'SizeTieredCompactionStrategy',"
            f"  'min_threshold': {COMPACTION_MIN_THRESHOLD},"
            f"  'max_threshold': {COMPACTION_MAX_THRESHOLD}"
            "}"
        ),
    ]


def _do_connect():
    """Blocking connect + schema bootstrap. Runs in the background thread."""
    global _cluster, _session, _insert_stmt, _select_stmt, _baseline_compactions

    from cassandra.cluster import Cluster
    from cassandra.policies import DCAwareRoundRobinPolicy

    attempt = 0
    while not _connect_stop.is_set():
        attempt += 1
        try:
            cluster = Cluster(
                CASSANDRA_HOSTS,
                port=CASSANDRA_PORT,
                connect_timeout=10,
                load_balancing_policy=DCAwareRoundRobinPolicy(),
            )
            session = cluster.connect()
            session.default_timeout = 15.0

            for stmt in _schema_cql():
                session.execute(stmt)
            session.set_keyspace(KEYSPACE)

            insert_stmt = session.prepare(
                "INSERT INTO pastes (paste_id, title, content, created_at) "
                "VALUES (?, ?, ?, toTimestamp(now()))"
            )
            select_stmt = session.prepare(
                "SELECT paste_id, title, content, created_at FROM pastes WHERE paste_id = ?"
            )

            # Baseline compaction count so the session starts at 0.
            try:
                row = session.execute("SELECT COUNT(*) FROM system.compaction_history").one()
                _baseline_compactions = int(row[0]) if row else 0
            except Exception:
                _baseline_compactions = 0

            _cluster = cluster
            _session = session
            _insert_stmt = insert_stmt
            _select_stmt = select_stmt
            _connected.set()
            log.info("Cassandra connected (hosts=%s, keyspace=%s, baseline_compactions=%d)",
                     CASSANDRA_HOSTS, KEYSPACE, _baseline_compactions)
            return
        except Exception as e:
            if attempt % 5 == 1:
                log.warning("Cassandra connect attempt %d failed: %s — retrying", attempt, e)
            _connect_stop.wait(3.0)


def connect():
    """Start the background connect thread (non-blocking)."""
    global _connect_thread
    if _connect_thread is not None and _connect_thread.is_alive():
        return
    _connect_stop.clear()
    _connect_thread = threading.Thread(target=_do_connect, daemon=True, name="cassandra-connect")
    _connect_thread.start()
    log.info("Cassandra connect thread started (hosts=%s)", CASSANDRA_HOSTS)


def close():
    """Tear down the Cassandra connection."""
    global _cluster, _session
    _connect_stop.set()
    if _cluster is not None:
        try:
            _cluster.shutdown()
        except Exception:
            pass
    _cluster = None
    _session = None
    _connected.clear()


def is_ready() -> bool:
    return _connected.is_set()


def write_paste_with_lsm(paste_id: str, title: str, content: str) -> dict:
    """Write a paste via a real CQL INSERT (commit log → memtable → SSTable).

    Returns timing info. Keeps the historical key shape (lsm_write_time_ms,
    compaction_delay_ms, compacting) so the rest of the app is unchanged.
    """
    global _write_count
    if not _connected.is_set() or _session is None:
        raise RuntimeError("Cassandra not ready")

    t0 = time.time()
    _session.execute(_insert_stmt, (paste_id, title, content))
    elapsed_ms = (time.time() - t0) * 1000.0

    with _write_count_lock:
        _write_count += 1

    return {
        "paste_id": paste_id,
        "lsm_write_time_ms": round(elapsed_ms, 2),
        "compaction_delay_ms": 0.0,
        "compacting": False,
    }


def write_paste_batch(batch: list) -> int:
    """Batch write — used by the Redis queue worker. batch = [(id, title, content)]."""
    if not _connected.is_set() or _session is None:
        raise RuntimeError("Cassandra not ready")
    n = 0
    for paste_id, title, content in batch:
        _session.execute(_insert_stmt, (paste_id, title, content))
        n += 1
    with _write_count_lock:
        global _write_count
        _write_count += n
    return n


def get_paste(paste_id: str):
    """Read a paste by ID. Returns dict or None."""
    if not _connected.is_set() or _session is None:
        return None
    row = _session.execute(_select_stmt, (paste_id,)).one()
    if row is None:
        return None
    return {
        "paste_id": row.paste_id,
        "title": row.title,
        "content": row.content,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def _refresh_stats() -> dict:
    """Query Cassandra system views for live LSM state. Never raises."""
    with _write_count_lock:
        wc = _write_count

    compacting = False
    active_progress = 0.0
    compaction_count = 0

    if _connected.is_set() and _session is not None:
        # Active flush/compaction tasks
        try:
            rows = _session.execute(
                "SELECT keyspace_name, table_name, kind, progress, total, unit "
                "FROM system_views.sstable_tasks"
            )
            for r in rows:
                if getattr(r, "keyspace_name", None) != KEYSPACE:
                    continue
                kind = (getattr(r, "kind", "") or "").lower()
                if "compaction" in kind:
                    compacting = True
                    total = getattr(r, "total", 0) or 0
                    prog = getattr(r, "progress", 0) or 0
                    if total:
                        active_progress = round(min(prog / total, 1.0) * 100, 1)
        except Exception:
            pass

        # Completed compactions (delta from session baseline)
        try:
            row = _session.execute("SELECT COUNT(*) FROM system.compaction_history").one()
            total_comp = int(row[0]) if row else 0
            compaction_count = max(0, total_comp - _baseline_compactions)
        except Exception:
            pass

    return {
        "write_count": wc,
        "compaction_count": compaction_count,
        "compacting": compacting,
        "compaction_progress_pct": active_progress,
        "connected": _connected.is_set(),
        # memtable_size / sstable_count come from nodetool (backend parser);
        # not cheaply available over CQL.
        "memtable_size": 0,
        "sstable_count": 0,
        "flush_count": 0,
        "last_compaction_latency_ms": 0,
    }


def get_stats() -> dict:
    """Cached LSM stats (TTL ~2s) so /metrics scrapes don't hammer system tables."""
    global _stats_cache, _stats_cache_ts
    now = time.time()
    with _stats_lock:
        if now - _stats_cache_ts < STATS_CACHE_TTL and _stats_cache:
            return _stats_cache
    fresh = _refresh_stats()
    with _stats_lock:
        _stats_cache = fresh
        _stats_cache_ts = now
    return fresh


# ── Backwards-compatible aliases (main.py lifespan called these) ───────────────
def start_compaction_thread():
    """Deprecated name — now starts the real Cassandra connection."""
    connect()


def stop_compaction_thread():
    """Deprecated name — now closes the real Cassandra connection."""
    close()
