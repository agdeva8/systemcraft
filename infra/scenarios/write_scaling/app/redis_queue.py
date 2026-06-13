"""Redis queue for async write decoupling (state1_async_queue).

Writes are pushed to a Redis list (pastebin_write_queue). A background worker
thread polls the list and batch-writes to Postgres. This decouples the
synchronous request path from database writes, keeping p99 latency under 50ms.
"""

import json
import logging
import os
import threading
import time

import redis

log = logging.getLogger("pastebin")

REDIS_URL = os.getenv("REDIS_URL", "")
QUEUE_KEY = "pastebin:write_queue"
QUEUE_BATCH_SIZE = int(os.getenv("QUEUE_BATCH_SIZE", "20"))
QUEUE_POLL_INTERVAL_MS = int(os.getenv("QUEUE_POLL_INTERVAL_MS", "50"))

_redis_client = None
_worker_thread = None
_worker_stop = threading.Event()
# Pluggable batch writer. Default (state1_async_queue) drains to Postgres;
# state2_lsm_compaction sets this to the real Cassandra batch writer.
_write_batch_fn = None
_queue_depth = 0
_queue_depth_lock = threading.Lock()
_batches_processed = 0
_items_processed = 0
_sink_fail_count = 0


def get_redis() -> redis.Redis | None:
    """Return the Redis client, or None if Redis is not configured."""
    global _redis_client
    if not REDIS_URL:
        return None
    if _redis_client is None:
        _redis_client = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    return _redis_client


def enqueue_paste(paste_id: str, title: str, content: str) -> bool:
    """Push a paste to the Redis write queue. Returns True if queued."""
    global _queue_depth
    r = get_redis()
    if r is None:
        return False
    payload = json.dumps({"paste_id": paste_id, "title": title, "content": content})
    r.rpush(QUEUE_KEY, payload)
    with _queue_depth_lock:
        _queue_depth += 1
    return True


def get_queue_depth() -> int:
    """Return the current queue depth (approximate)."""
    global _queue_depth
    r = get_redis()
    if r is None:
        return 0
    # Sync with Redis for accuracy
    try:
        real_depth = r.llen(QUEUE_KEY)
        with _queue_depth_lock:
            _queue_depth = real_depth
        return real_depth
    except Exception:
        with _queue_depth_lock:
            return _queue_depth


def get_worker_stats() -> dict:
    """Return worker processing statistics."""
    return {
        "batches_processed": _batches_processed,
        "items_processed": _items_processed,
        "queue_depth": get_queue_depth(),
    }


def start_worker(write_batch_fn=None):
    """Start the background worker thread that drains the Redis queue.

    write_batch_fn(batch) is the sink for drained items, where batch is a list
    of (paste_id, title, content) tuples. Defaults to Postgres batch insert
    (state1_async_queue); state2_lsm_compaction passes the Cassandra writer.
    """
    global _worker_thread, _worker_stop, _write_batch_fn
    if write_batch_fn is not None:
        _write_batch_fn = write_batch_fn
    if _worker_thread is not None and _worker_thread.is_alive():
        return

    r = get_redis()
    if r is None:
        log.warning("Worker not started: no Redis URL configured")
        return

    _worker_stop.clear()
    _worker_thread = threading.Thread(target=_worker_loop, daemon=True, name="redis-worker")
    _worker_thread.start()
    log.info("Redis queue worker started (batch=%d, poll=%dms)", QUEUE_BATCH_SIZE, QUEUE_POLL_INTERVAL_MS)


def stop_worker():
    """Stop the background worker thread."""
    global _worker_thread
    _worker_stop.set()
    if _worker_thread is not None:
        _worker_thread.join(timeout=10)
        _worker_thread = None
    log.info("Redis queue worker stopped")


def _worker_loop():
    """Main worker loop: poll Redis list, batch-write to Postgres.

    Uses BLPOP with a timeout so the thread can be stopped cleanly.
    Falls back to LRANGE+LPOP for compatibility if needed.
    """
    global _batches_processed, _items_processed, _queue_depth

    import db
    # Default sink is Postgres batch insert; lsm mode overrides via start_worker.
    write_batch = _write_batch_fn or db.insert_paste_batch

    r = get_redis()
    poll_timeout = max(1, QUEUE_POLL_INTERVAL_MS // 1000)

    while not _worker_stop.is_set():
        batch = []
        try:
            # Drain up to QUEUE_BATCH_SIZE items from the queue
            for _ in range(QUEUE_BATCH_SIZE):
                if _worker_stop.is_set():
                    break
                result = r.blpop(QUEUE_KEY, timeout=1)
                if result is None:
                    break
                _, payload = result
                try:
                    data = json.loads(payload)
                    batch.append((data["paste_id"], data.get("title", ""), data.get("content", "")))
                except json.JSONDecodeError:
                    log.warning("Worker: malformed queue entry, skipping")

            if batch:
                try:
                    write_batch(batch)
                except Exception as werr:
                    # Sink not ready (e.g. Cassandra still connecting / restarting).
                    # Re-queue the drained items at the head and back off, rather
                    # than dropping them and hot-spinning.
                    try:
                        payloads = [json.dumps({"paste_id": p[0], "title": p[1], "content": p[2]})
                                    for p in batch]
                        r.lpush(QUEUE_KEY, *reversed(payloads))
                    except Exception:
                        pass
                    global _sink_fail_count
                    _sink_fail_count += 1
                    if _sink_fail_count % 50 == 1:
                        log.warning("Worker: sink not ready — re-queued %d item(s): %s",
                                    len(batch), werr)
                    time.sleep(1.0)
                    continue

                _batches_processed += 1
                _items_processed += len(batch)
                with _queue_depth_lock:
                    _queue_depth = max(0, _queue_depth - len(batch))

        except redis.ConnectionError as e:
            log.warning("Worker: Redis connection lost — retrying: %s", e)
            time.sleep(1)
        except Exception as e:
            log.error("Worker: unexpected error: %s", e)
            time.sleep(0.5)

    # Final drain on stop
    log.info("Worker loop exiting — processed %d items in %d batches", _items_processed, _batches_processed)
