"""
Consumer module — managed consumer pool for group 'analytics' + pub/sub demo group.

Registry-based worker pool (analytics group):
- scale_consumers(n): grow/shrink the pool to n workers
- kill_one_consumer(): stop+close ONE worker → triggers Kafka rebalance
- current_consumer_count(): live count of running workers
- start_consumers() / stop_consumers() preserved for lifespan entry points

Pub/sub demo group ('pubsub-demo'):
- Independent consumers on the same 'events' topic from earliest
- Read-only in-memory counter (NO PG writes)
- start_pubsub_group() / stop_pubsub_group()
"""

import json
import logging
import os
import threading
import time

from confluent_kafka import Consumer, KafkaError, KafkaException

import db
import metrics as m

log = logging.getLogger("stream_proc")

KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "localhost:9092")
KAFKA_CONSUMERS = int(os.getenv("KAFKA_CONSUMERS", "1"))

BATCH_SIZE = 200
BATCH_TIMEOUT_S = 0.2

# ── At-least-once demo mode ────────────────────────────────────────────────
# When enabled, the analytics consumer pool deliberately crashes one worker
# after processing CONSUMER_CRASH_EVERY_N messages — BEFORE committing the
# offset.  On restart the worker re-reads uncommitted messages from Kafka and
# writes them again → duplicate event_counts rows → demonstrates at-least-once
# delivery semantics.
ENABLE_AT_LEAST_ONCE_DEMO = os.getenv("ENABLE_AT_LEAST_ONCE_DEMO", "false").lower() in ("true", "1", "yes")
CONSUMER_CRASH_EVERY_N = int(os.getenv("CONSUMER_CRASH_EVERY_N", "500"))

# Tracking counters (thread-safe)
_at_least_once_crash_count = 0
_at_least_once_crash_lock = threading.Lock()
_at_least_once_duplicate_msgs = 0
_at_least_once_duplicate_lock = threading.Lock()

# Per-worker state: tracks whether the worker just restarted from a crash
_worker_was_crashed: dict[int, bool] = {}
_worker_was_crashed_lock = threading.Lock()
_worker_msg_count: dict[int, int] = {}
_worker_msg_count_lock = threading.Lock()

# ---------------------------------------------------------------------------
# Live partition assignments per group — maintained by on_assign/on_revoke
# rebalance callbacks (which run inside each worker's own poll thread).
# This is the source of truth for member→partition maps: querying the broker
# via AdminClient.describe_consumer_groups crashes librdkafka hard (process
# death, no traceback) when it races coordinator election (NOT_COORDINATOR).
# ---------------------------------------------------------------------------

_assignment_lock = threading.Lock()
_group_assignments: dict = {}  # group -> {partition: client_id}


def _record_assignment(group: str, client_id: str, partitions: list) -> None:
    with _assignment_lock:
        ga = {p: cid for p, cid in _group_assignments.get(group, {}).items() if cid != client_id}
        for p in partitions:
            ga[p] = client_id
        _group_assignments[group] = ga


def _clear_assignment(group: str, client_id: str) -> None:
    with _assignment_lock:
        ga = _group_assignments.get(group, {})
        _group_assignments[group] = {p: cid for p, cid in ga.items() if cid != client_id}


def get_group_assignment(group: str) -> dict:
    """Return {partition: client_id} for a locally-running consumer group."""
    with _assignment_lock:
        return dict(_group_assignments.get(group, {}))


def get_group_member_count(group: str) -> int:
    """Live member count for a locally-running consumer group."""
    if group == "analytics":
        return current_consumer_count()
    if group == "pubsub-demo":
        return pubsub_member_count()
    with _assignment_lock:
        return len(set(_group_assignments.get(group, {}).values()))


def _rebalance_callbacks(group: str, client_id: str):
    """Build (on_assign, on_revoke) for subscribe()."""
    def on_assign(_c, tps):
        _record_assignment(group, client_id, [tp.partition for tp in tps])
        log.info("%s assigned partitions %s", client_id, sorted(tp.partition for tp in tps))

    def on_revoke(_c, _tps):
        _clear_assignment(group, client_id)

    return on_assign, on_revoke


# ---------------------------------------------------------------------------
# Analytics consumer pool (group 'analytics')
# ---------------------------------------------------------------------------

_workers = []
_workers_lock = threading.Lock()
_next_worker_index = 0
_next_worker_lock = threading.Lock()


def _allocate_index() -> int:
    global _next_worker_index
    with _next_worker_lock:
        idx = _next_worker_index
        _next_worker_index += 1
        return idx


def create_consumer(consumer_index: int, group: str = "analytics", client_prefix: str = "analytics-consumer") -> Consumer:
    """Create a confluent-kafka Consumer."""
    conf = {
        "bootstrap.servers": KAFKA_BOOTSTRAP,
        "group.id": group,
        "auto.offset.reset": "earliest",
        "enable.auto.commit": False,
        "client.id": f"{client_prefix}-{consumer_index}",
        "session.timeout.ms": 30000,
        "max.poll.interval.ms": 300000,
    }
    return Consumer(conf)


def _batch_upsert(counts: dict) -> None:
    """Write aggregated event_type counts to Postgres in a single transaction."""
    if db.pool is None:
        log.warning("DB pool not available — skipping batch upsert")
        return
    conn = None
    try:
        conn = db.pool.getconn()
        cur = conn.cursor()
        for event_type, cnt in counts.items():
            cur.execute(
                "INSERT INTO event_counts (event_type, cnt) VALUES (%s, %s) "
                "ON CONFLICT (event_type) DO UPDATE SET cnt = event_counts.cnt + EXCLUDED.cnt",
                (event_type, cnt),
            )
        conn.commit()
        cur.close()
    except Exception as exc:
        if conn:
            conn.rollback()
        m.record_consume_error()
        log.error("Consumer batch upsert failed: %s", exc)
    finally:
        if conn:
            db.pool.putconn(conn)


def _collect_batch(c: Consumer, consumer_index: int) -> list:
    """Poll messages until BATCH_SIZE reached or BATCH_TIMEOUT_S elapsed.
    Returns list of valid (msg, payload_dict) tuples."""
    batch = []
    deadline = time.time() + BATCH_TIMEOUT_S

    while len(batch) < BATCH_SIZE:
        remaining = deadline - time.time()
        if remaining <= 0:
            break
        msg = c.poll(min(remaining, 0.05))
        if msg is None:
            continue
        if msg.error():
            if msg.error().code() == KafkaError._PARTITION_EOF:
                continue
            log.warning("Consumer %d poll error: %s", consumer_index, msg.error())
            continue

        try:
            payload = json.loads(msg.value().decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            log.warning("Consumer %d bad message: %s", consumer_index, exc)
            c.commit(message=msg)
            continue

        batch.append((msg, payload))

    return batch


def _worker_loop(worker_index: int, stop_event: threading.Event, worker_dict: dict) -> None:
    """Main consumer loop for one analytics worker thread — batched writes.

    In at-least-once demo mode, the worker deliberately crashes after
    CONSUMER_CRASH_EVERY_N messages, BEFORE committing the offset.  When it
    restarts, it re-reads uncommitted messages and writes duplicates to
    Postgres — demonstrating at-least-once delivery semantics."""
    backoff = 1.0
    max_backoff = 30.0
    my_consumer = None

    # Track per-worker processed count for at-least-once crash logic
    _per_worker_processed = 0
    _first_batch_after_restart = False

    while not stop_event.is_set():
        try:
            c = create_consumer(worker_index)
            my_consumer = c
            worker_dict["consumer"] = c
            on_assign, on_revoke = _rebalance_callbacks("analytics", f"analytics-consumer-{worker_index}")
            c.subscribe(["events"], on_assign=on_assign, on_revoke=on_revoke)
            log.info("Consumer %d subscribed to topic 'events'", worker_index)

            # ── At-least-once demo: detect restart-after-crash ───────────
            if ENABLE_AT_LEAST_ONCE_DEMO:
                with _worker_was_crashed_lock:
                    if _worker_was_crashed.get(worker_index, False):
                        _first_batch_after_restart = True
                        _worker_was_crashed[worker_index] = False
                        log.info("Consumer %d reconnected after crash — next batch will be duplicates",
                                 worker_index)
                with _worker_msg_count_lock:
                    _per_worker_processed = _worker_msg_count.pop(worker_index, 0)

            batch_count = 0
            while not stop_event.is_set():
                batch = _collect_batch(c, worker_index)
                if not batch:
                    continue

                counts = {}
                for msg, payload in batch:
                    event_type = payload.get("event_type", "unknown")
                    counts[event_type] = counts.get(event_type, 0) + 1
                    m.record_consumed(payload)

                _batch_upsert(counts)

                # ── At-least-once demo: track duplicates on restart ───
                if ENABLE_AT_LEAST_ONCE_DEMO and _first_batch_after_restart:
                    _first_batch_after_restart = False
                    dup_count = len(batch)
                    with _at_least_once_duplicate_lock:
                        _at_least_once_duplicate_msgs += dup_count
                    m.at_least_once_duplicate_msgs_total = _at_least_once_duplicate_msgs
                    log.warning(
                        "AT-LEAST-ONCE DEMO: Consumer %d re-processed %d duplicate messages "
                        "(at-least-once delivery — offset was not committed before crash)",
                        worker_index, dup_count,
                    )

                # ── At-least-once demo: crash before commit ──────────
                if ENABLE_AT_LEAST_ONCE_DEMO:
                    _per_worker_processed += len(batch)
                    if _per_worker_processed >= CONSUMER_CRASH_EVERY_N:
                        with _at_least_once_crash_lock:
                            _at_least_once_crash_count += 1
                            current_crash = _at_least_once_crash_count
                        m.at_least_once_crash_total = _at_least_once_crash_count
                        with _worker_was_crashed_lock:
                            _worker_was_crashed[worker_index] = True
                        with _worker_msg_count_lock:
                            _worker_msg_count[worker_index] = _per_worker_processed
                        # Save batch size for duplicate count on restart
                        _pending_batch_size = len(batch)
                        log.warning(
                            "AT-LEAST-ONCE DEMO: Consumer %d crashing after %d messages "
                            "(crash #%d, batch of %d msgs — offset NOT committed)",
                            worker_index, _per_worker_processed, current_crash, _pending_batch_size,
                        )
                        raise RuntimeError(
                            f"Simulated consumer crash after {_per_worker_processed} messages "
                            f"(offset NOT committed — messages will be replayed)"
                        )

                last_msg = batch[-1][0]
                c.commit(message=last_msg)

                batch_count += 1
                if batch_count % 50 == 0:
                    total_msgs = batch_count * BATCH_SIZE
                    log.info("Consumer %d processed ~%d messages (%d batches)",
                             worker_index, total_msgs, batch_count)

            # Graceful close — triggers rebalance
            try:
                c.close()
            except Exception:
                pass
            my_consumer = None
            worker_dict["consumer"] = None
            log.info("Consumer %d closed gracefully", worker_index)
            break

        except KafkaException as e:
            log.error("Consumer %d Kafka error: %s — reconnecting in %.1fs",
                      worker_index, e, backoff)
            try:
                c.close()
            except Exception:
                pass
            if stop_event.wait(backoff):
                break
            backoff = min(backoff * 2, max_backoff)
        except Exception as e:
            log.error("Consumer %d unexpected error: %s — reconnecting in %.1fs",
                      worker_index, e, backoff)
            if stop_event.wait(backoff):
                break
            backoff = min(backoff * 2, max_backoff)

    # Final cleanup
    if my_consumer is not None:
        try:
            my_consumer.close()
        except Exception:
            pass
        worker_dict["consumer"] = None


def scale_consumers(n: int) -> int:
    """Grow or shrink the analytics pool to exactly n workers.
    Returns the new target count (bounded by partition count)."""
    from backends.kafka_admin import get_partition_count
    partition_count = max(1, get_partition_count("events"))
    n = max(0, min(n, partition_count))

    # Phase 1: determine alive count, add/remove under lock
    to_start = []
    with _workers_lock:
        alive = [w for w in _workers if w["thread"] is not None and w["thread"].is_alive()]
        current = len(alive)

        if n > current:
            to_add = n - current
            for _ in range(to_add):
                idx = _allocate_index()
                stop_event = threading.Event()
                w = {"index": idx, "thread": None, "stop_event": stop_event, "consumer": None}
                t = threading.Thread(
                    target=_worker_loop, args=(idx, stop_event, w),
                    daemon=True, name=f"consumer-{idx}"
                )
                w["thread"] = t
                _workers.append(w)
                to_start.append((w, idx))
        elif n < current:
            to_stop = current - n
            stopped = 0
            for w in reversed(alive):
                if stopped >= to_stop:
                    break
                w["stop_event"].set()
                stopped += 1
                log.info("Scaled down: signalled consumer %d to stop", w["index"])

    # Phase 2: start threads OUTSIDE the lock (avoids deadlock with _worker_loop)
    for w, idx in to_start:
        w["thread"].start()
        log.info("Scaled up: started consumer thread %d (target=%d)", idx, n)

    # Let threads initialize / exit briefly, then clean up dead entries
    time.sleep(0.3)
    with _workers_lock:
        _workers[:] = [w for w in _workers if w["thread"] is not None and w["thread"].is_alive()]
    return n


def kill_one_consumer() -> int:
    """Stop+close ONE analytics worker (graceful close → Kafka rebalance).
    Returns the new count."""
    with _workers_lock:
        alive = [w for w in _workers if w["thread"].is_alive()]
        if not alive:
            return 0
        target = alive[-1]  # kill the most recently added
        target["stop_event"].set()
        log.info("Kill signal sent to consumer %d", target["index"])
        # Give the thread a moment to close its consumer
        time.sleep(0.5)
        # Purge dead (still under lock)
        _workers[:] = [w for w in _workers if w["thread"].is_alive()]
        new_count = sum(1 for w in _workers if w["thread"].is_alive())
    return new_count


def current_consumer_count() -> int:
    """Live count of running analytics workers."""
    with _workers_lock:
        return sum(1 for w in _workers if w["thread"].is_alive())


# ---------------------------------------------------------------------------
# Legacy entry points (used by lifespan)
# ---------------------------------------------------------------------------

def start_consumers():
    """Start KAFKA_CONSUMERS daemon threads (lifespan entry point)."""
    return scale_consumers(KAFKA_CONSUMERS)


def stop_consumers():
    """Signal all analytics consumers to stop (lifespan entry point)."""
    with _workers_lock:
        for w in _workers:
            w["stop_event"].set()
    time.sleep(0.5)
    with _workers_lock:
        _workers[:] = []


# ---------------------------------------------------------------------------
# At-least-once demo stats accessor
# ---------------------------------------------------------------------------

def get_at_least_once_stats() -> dict:
    """Return at-least-once demo counters for /metrics and /health endpoints."""
    with _at_least_once_crash_lock:
        crashes = _at_least_once_crash_count
    with _at_least_once_duplicate_lock:
        duplicates = _at_least_once_duplicate_msgs
    return {
        "enabled": ENABLE_AT_LEAST_ONCE_DEMO,
        "crash_every_n": CONSUMER_CRASH_EVERY_N,
        "crash_count": crashes,
        "duplicate_msgs": duplicates,
    }


# ---------------------------------------------------------------------------
# Pub/sub demo group ('pubsub-demo') — independent, read-only
# ---------------------------------------------------------------------------

_pubsub_workers = []
_pubsub_lock = threading.Lock()
_pubsub_consumed = 0
_pubsub_consumed_lock = threading.Lock()
_pubsub_enabled = False
_pubsub_next_index = 0


def _pubsub_worker_loop(worker_index: int, stop_event: threading.Event) -> None:
    """Consumer loop for pubsub-demo — same topic, separate group, no PG writes."""
    global _pubsub_consumed
    backoff = 1.0
    max_backoff = 30.0
    my_consumer = None

    while not stop_event.is_set():
        try:
            c = create_consumer(worker_index, group="pubsub-demo", client_prefix="pubsub-consumer")
            my_consumer = c
            on_assign, on_revoke = _rebalance_callbacks("pubsub-demo", f"pubsub-consumer-{worker_index}")
            c.subscribe(["events"], on_assign=on_assign, on_revoke=on_revoke)
            log.info("Pubsub consumer %d subscribed to topic 'events' (group=pubsub-demo)", worker_index)

            while not stop_event.is_set():
                batch = _collect_batch(c, worker_index)
                if not batch:
                    continue

                # Count consumed (in-memory only, NO DB write)
                count = len(batch)
                with _pubsub_consumed_lock:
                    _pubsub_consumed += count

                # Commit offsets so we progress
                last_msg = batch[-1][0]
                c.commit(message=last_msg)

            try:
                c.close()
            except Exception:
                pass
            my_consumer = None
            log.info("Pubsub consumer %d closed gracefully", worker_index)
            break

        except KafkaException as e:
            log.error("Pubsub consumer %d Kafka error: %s — reconnecting in %.1fs",
                      worker_index, e, backoff)
            try:
                c.close()
            except Exception:
                pass
            if stop_event.wait(backoff):
                break
            backoff = min(backoff * 2, max_backoff)
        except Exception as e:
            log.error("Pubsub consumer %d unexpected error: %s — reconnecting in %.1fs",
                      worker_index, e, backoff)
            if stop_event.wait(backoff):
                break
            backoff = min(backoff * 2, max_backoff)

    if my_consumer is not None:
        try:
            my_consumer.close()
        except Exception:
            pass


def start_pubsub_group(num_workers: int = 2) -> None:
    """Start pubsub-demo consumer group (separate from analytics)."""
    global _pubsub_enabled, _pubsub_workers, _pubsub_next_index
    with _pubsub_lock:
        if _pubsub_enabled:
            log.info("Pubsub group already running")
            return
        _pubsub_enabled = True
        for _ in range(max(1, num_workers)):
            idx = _pubsub_next_index
            _pubsub_next_index += 1
            stop_event = threading.Event()
            t = threading.Thread(
                target=_pubsub_worker_loop, args=(idx, stop_event),
                daemon=True, name=f"pubsub-consumer-{idx}"
            )
            w = {"index": idx, "thread": t, "stop_event": stop_event}
            _pubsub_workers.append(w)
            t.start()
            log.info("Started pubsub consumer thread %d", idx)


def stop_pubsub_group() -> None:
    """Stop all pubsub-demo consumers."""
    global _pubsub_enabled, _pubsub_workers, _pubsub_consumed
    with _pubsub_lock:
        if not _pubsub_enabled:
            return
        _pubsub_enabled = False
        for w in _pubsub_workers:
            w["stop_event"].set()
            log.info("Signalled pubsub consumer %d to stop", w["index"])
        time.sleep(0.5)
        _pubsub_workers[:] = []
        with _pubsub_consumed_lock:
            _pubsub_consumed = 0


def is_pubsub_enabled() -> bool:
    return _pubsub_enabled


def pubsub_consumed_count() -> int:
    with _pubsub_consumed_lock:
        return _pubsub_consumed


def pubsub_member_count() -> int:
    with _pubsub_lock:
        return sum(1 for w in _pubsub_workers if w["thread"].is_alive())
