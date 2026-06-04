import asyncio
import json
import logging
import os
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

import db
import metrics as m
from backends.kafka_admin import get_partition_count, get_consumer_group_lag, get_consumer_group_state, add_partitions

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

LOG_BUFFER = deque(maxlen=500)


class BufferHandler(logging.Handler):
    def emit(self, record):
        LOG_BUFFER.append({
            "ts": record.created,
            "t": self.format(record),
            "level": record.levelname,
        })


class SuppressPollAccessLogs(logging.Filter):
    """Drop uvicorn.access records for endpoints that are polled frequently."""
    _POLLED = {"/recent-events", "/health", "/metrics", "/logs", "/aggregates",
               "/kafka-state", "/control"}

    def filter(self, record):
        msg = record.getMessage()
        # uvicorn.access format: "GET /path HTTP/1.1 200 OK"
        for path in self._POLLED:
            if f"GET {path} " in msg or f"GET {path}?" in msg:
                return False
            # Also match POST/DELETE etc for /control and /kafka-state
            if f" {path}" in msg:
                return False
        return True


logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("stream_proc")
log.setLevel(logging.DEBUG)

# Attach filter to uvicorn.access so polled endpoints don't spam stdout
logging.getLogger("uvicorn.access").addFilter(SuppressPollAccessLogs())

LOG_SAMPLE_RATE = int(os.getenv("LOG_SAMPLE_RATE", "1"))
_bh = BufferHandler()
_bh.setLevel(logging.DEBUG)
_bh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s", datefmt="%H:%M:%S"))
log.addHandler(_bh)

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------

INGEST_MODE = os.getenv("INGEST_MODE", "async")  # "sync" or "async"
KAFKA_BOOTSTRAP = os.getenv("KAFKA_BOOTSTRAP", "localhost:9092")
KAFKA_PARTITIONS = int(os.getenv("KAFKA_PARTITIONS", "1"))
KAFKA_CONSUMERS = int(os.getenv("KAFKA_CONSUMERS", "1"))
EVENT_PROCESS_DELAY_MS = int(os.getenv("EVENT_PROCESS_DELAY_MS", "0"))

# ---------------------------------------------------------------------------
# Sample event dataset (loaded from file, used when /ingest receives no body)
# ---------------------------------------------------------------------------

_EVENTS_DATASET = []
_EVENTS_INDEX = 0


def _load_events_dataset():
    """Load events from data/events.ndjson relative to this file's directory.
    Gracefully falls back to empty list if the file is missing or malformed."""
    global _EVENTS_DATASET, _EVENTS_INDEX
    dataset_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "events.ndjson")
    try:
        with open(dataset_path) as f:
            _EVENTS_DATASET = [json.loads(line) for line in f if line.strip()]
        log.info("Loaded %d events from %s", len(_EVENTS_DATASET), dataset_path)
    except Exception as exc:
        log.warning("Could not load events dataset from %s: %s — falling back to synthetic-only",
                    dataset_path, exc)
        _EVENTS_DATASET = []
    _EVENTS_INDEX = 0


# ---------------------------------------------------------------------------
# Kafka topic creation (retry until broker is up)
# ---------------------------------------------------------------------------

def _ensure_topic():
    """Create the 'events' topic with KAFKA_PARTITIONS if it doesn't exist."""
    from confluent_kafka import TopicPartition
    from confluent_kafka.admin import AdminClient, NewTopic

    admin = AdminClient({"bootstrap.servers": KAFKA_BOOTSTRAP})

    for attempt in range(60):
        try:
            md = admin.list_topics(timeout=10)
            # If we got metadata, broker is alive
            log.info("Kafka broker reachable after %d attempt(s)", attempt + 1)
            break
        except Exception:
            if attempt < 59:
                log.info("Waiting for Kafka broker... attempt %d/60", attempt + 1)
                time.sleep(2)
            else:
                raise RuntimeError("Kafka broker not reachable after 60 attempts")

    md = admin.list_topics(timeout=10)
    if "events" in md.topics:
        actual = len(md.topics["events"].partitions)
        log.info("Topic 'events' already exists with %d partitions", actual)
        return

    topics = [NewTopic("events", num_partitions=KAFKA_PARTITIONS, replication_factor=1)]
    fs = admin.create_topics(topics)
    for t, f in fs.items():
        try:
            f.result()
            log.info("Created topic '%s' with %d partitions", t, KAFKA_PARTITIONS)
        except Exception as e:
            log.warning("Topic creation result for %s: %s", t, e)


# ---------------------------------------------------------------------------
# Background lag refresher — avoids blocking /health + /metrics on Kafka probes
# ---------------------------------------------------------------------------

_lag_cache = {
    "sum_lag": 0,
    "partition_count": 0,
    "consumer_count": 0,
    "partitions": [],
    "available": False,
    "error": None,
}
_lag_cache_lock = threading.Lock()
_lag_refresh_stop = threading.Event()
_lag_refresh_thread = None


def _lag_refresh_loop():
    """Background daemon thread: poll consumer-group lag every ~2 s.
    Swallows all exceptions so a warming / unreachable broker never kills
    the thread.  Updates the module-global _lag_cache under a lock for
    lock-free reads from /health and /metrics."""
    while not _lag_refresh_stop.is_set():
        _lag_refresh_stop.wait(2.0)
        if _lag_refresh_stop.is_set():
            break
        try:
            lag_info = get_consumer_group_lag()
            with _lag_cache_lock:
                _lag_cache.update(lag_info)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Producer
# ---------------------------------------------------------------------------

from confluent_kafka import Producer

_producer = None
_producer_lock = threading.Lock()
_producer_flush_thread = None
_producer_flush_stop = threading.Event()


def _get_producer():
    global _producer, _producer_flush_thread
    if _producer is None:
        with _producer_lock:
            if _producer is None:
                _producer = Producer({"bootstrap.servers": KAFKA_BOOTSTRAP})
                # Start a background thread that periodically flushes the producer
                _producer_flush_stop.clear()
                _producer_flush_thread = threading.Thread(
                    target=_producer_flush_loop, daemon=True, name="producer-flush"
                )
                _producer_flush_thread.start()
    return _producer


def _producer_flush_loop():
    """Background thread: periodically poll and flush the producer queue."""
    while not _producer_flush_stop.is_set():
        _producer_flush_stop.wait(2.0)
        if _producer_flush_stop.is_set():
            break
        try:
            if _producer:
                _producer.poll(0)
                _producer.flush(timeout=0.5)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Startup / shutdown
# ---------------------------------------------------------------------------


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("=== Stream Proc starting (mode=%s) ===", INGEST_MODE)
    log.info("  DB_POOL_SIZE=%d  DATABASE=%s", db.DB_POOL_SIZE, db.DATABASE_URL.split("@")[-1])
    if INGEST_MODE == "async":
        log.info("  KAFKA_BOOTSTRAP=%s  PARTITIONS=%d  CONSUMERS=%d  DELAY_MS=%d",
                 KAFKA_BOOTSTRAP, KAFKA_PARTITIONS, KAFKA_CONSUMERS, EVENT_PROCESS_DELAY_MS)

    # Load sample event dataset (non-fatal on failure)
    _load_events_dataset()

    # Init PG pool synchronously — fast and required to serve anything.
    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, db.init_pool)

    # Kafka init (topic creation + consumer start) must NOT block uvicorn
    # startup: _ensure_topic retries until the broker is up, and blocking here
    # would keep /health and /metrics unreachable the whole time the broker is
    # warming. That makes the frontend think the app is dead (appReady=false)
    # and disables the load button. Run it as a background task instead so the
    # app serves immediately and consumers attach once the broker is ready.
    async def _kafka_init():
        try:
            await loop.run_in_executor(None, _ensure_topic)
            import consumer
            consumer.start_consumers()
            log.info("=== Kafka init complete — consumers running ===")
        except Exception as exc:
            log.error("Kafka init failed: %s", exc)

    kafka_init_task = None
    if INGEST_MODE == "async":
        kafka_init_task = asyncio.create_task(_kafka_init())
        # Start background lag refresher — self-tolerates broker-not-ready
        _lag_refresh_stop.clear()
        _lag_refresh_thread = threading.Thread(
            target=_lag_refresh_loop, daemon=True, name="lag-refresh"
        )
        _lag_refresh_thread.start()
    log.info("=== Ready to serve ===")
    yield
    log.info("Shutting down — stopping consumers, flushing producer, closing pool")
    if INGEST_MODE == "async":
        if kafka_init_task and not kafka_init_task.done():
            kafka_init_task.cancel()
        import consumer
        consumer.stop_consumers()
        # Stop background threads and do a final flush
        _lag_refresh_stop.set()
        _producer_flush_stop.set()
        if _producer:
            _producer.flush(timeout=5)
    db.close_pool()


app = FastAPI(lifespan=lifespan)


# ── Ingress/Egress logging middleware ──────────────────────────────────


@app.middleware("http")
async def log_ingress_egress(request, call_next):
    t0 = time.time()
    method = request.method
    path = request.url.path
    qs = request.url.query

    if path in ("/health", "/metrics", "/logs", "/recent-events", "/aggregates", "/kafka-state", "/ingest") or path.startswith("/control"):
        return await call_next(request)

    req_body_bytes = await request.body()
    req_headers = dict(request.headers)
    req_headers_clean = {k: v for k, v in req_headers.items()
                         if k.lower() not in ("authorization", "cookie", "set-cookie")}

    try:
        response = await call_next(request)
    except Exception as exc:
        elapsed = time.time() - t0
        if m.messages_produced % LOG_SAMPLE_RATE == 0:
            log.info(
                "=== INGRESS === %s %s%s  headers=%s  body=%s",
                method, path, f"?{qs[:100]}" if qs else "",
                req_headers_clean,
                req_body_bytes.decode("utf-8", errors="replace")[:300],
            )
            log.info("=== EGRESS === 500  %.0fms  err=%s", elapsed * 1000, str(exc)[:200])
        raise

    elapsed = time.time() - t0

    resp_chunks = []
    async for chunk in response.body_iterator:
        resp_chunks.append(chunk)
    resp_body = b"".join(resp_chunks)
    resp_headers = dict(response.headers)

    if (m.messages_produced + m.messages_consumed) % (LOG_SAMPLE_RATE * 10) == 0:
        req_body_str = req_body_bytes.decode("utf-8", errors="replace")[:300]
        resp_body_str = resp_body.decode("utf-8", errors="replace")[:500]
        log.info(
            "=== INGRESS === %s %s%s  headers=%s  body=%s",
            method, path, f"?{qs[:100]}" if qs else "",
            req_headers_clean,
            req_body_str or "(empty)",
        )
        log.info(
            "=== EGRESS === %d  %.1fms  %dB  headers=%s  body=%s",
            response.status_code, elapsed * 1000, len(resp_body),
            resp_headers,
            resp_body_str or "(empty)",
        )

    from starlette.responses import Response
    return Response(
        content=resp_body,
        status_code=response.status_code,
        headers=dict(response.headers),
        media_type=response.media_type,
    )


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


class EventBody(BaseModel):
    event_type: str
    user_id: str


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.post("/ingest")
async def ingest(event: Optional[EventBody] = Body(None)):
    """Ingest an event.

    If a JSON body with event_type + user_id is provided, use it (backward compatible).
    If NO body is provided, pop the next event from the loaded dataset (round-robin).

    sync  mode: synchronous PG upsert into event_counts (NO kafka).
                Holds DB connection for EVENT_PROCESS_DELAY_MS to simulate
                expensive work → pool exhaustion under load.
                Offloaded to the default threadpool via run_in_executor so the
                identical pool-exhaustion lesson is preserved.
    async mode: produce to kafka topic 'events'.  Runs directly on the event
                loop because produce()+poll(0) are non-blocking.
    """
    global _EVENTS_INDEX
    t0 = time.time()
    try:
        if event is not None and event.event_type and event.user_id:
            event_type = event.event_type
            user_id = event.user_id
            event_dict = {"event_type": event_type, "user_id": user_id}
        elif _EVENTS_DATASET:
            ev = _EVENTS_DATASET[_EVENTS_INDEX % len(_EVENTS_DATASET)]
            _EVENTS_INDEX += 1
            event_type = ev["event_type"]
            user_id = ev["user_id"]
            event_dict = ev
        else:
            m.record_request(time.time() - t0, error=True)
            raise HTTPException(status_code=400, detail="No event body provided and no dataset loaded")

        if INGEST_MODE == "sync":
            # Synchronous PG upsert — holds a pooled connection for EVENT_PROCESS_DELAY_MS.
            # Offloaded to the default threadpool to preserve the pool-exhaustion lesson.
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(
                None, db.upsert_event, event_type, EVENT_PROCESS_DELAY_MS,
            )
            m.record_produced(event_dict)
            m.record_request(time.time() - t0)
            return {"status": "accepted", "event_type": event_type, "user_id": user_id}
        else:
            # Async: produce to Kafka directly on the event loop (non-blocking).
            # p.poll(0) services delivery callbacks without blocking;
            # a background thread flushes periodically to ensure delivery.
            p = _get_producer()
            payload = json.dumps({"event_type": event_type, "user_id": user_id})
            p.produce(
                "events",
                key=user_id.encode("utf-8"),
                value=payload.encode("utf-8"),
            )
            p.poll(0)
            m.record_produced(event_dict)
            m.record_request(time.time() - t0)
            return {"status": "accepted", "event_type": event_type, "user_id": user_id}
    except HTTPException:
        m.record_request(time.time() - t0, error=True)
        raise
    except TimeoutError:
        m.record_request(time.time() - t0, error=True)
        m.record_produce_error()
        log.error("Ingest pool timeout (%s mode)", INGEST_MODE)
        raise HTTPException(status_code=503, detail="DB pool exhausted")
    except Exception as exc:
        m.record_request(time.time() - t0, error=True)
        m.record_produce_error()
        log.error("Ingest failed (%s mode): %s", INGEST_MODE, exc)
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/health")
def health():
    if db.pool is None:
        return {"status": "starting", "partitions": 0, "consumers": 0, "lag": 0,
                "produced": m.messages_produced, "consumed": m.messages_consumed}

    pool_stats = db.get_pool_stats()

    if INGEST_MODE == "async":
        # Read from the background-refreshed cache — never blocks on Kafka
        with _lag_cache_lock:
            partitions = _lag_cache.get("partition_count", 0)
            consumers = _lag_cache.get("consumer_count", 0)
            lag = _lag_cache.get("sum_lag", 0)
    else:
        partitions = 0
        consumers = 0
        lag = 0

    return {
        "status": "ok",
        "partitions": partitions,
        "consumers": consumers,
        "lag": lag,
        "produced": m.messages_produced,
        "consumed": m.messages_consumed,
        "pool_used": pool_stats["used"],
        "pool_size": db.DB_POOL_SIZE,
        "at_least_once_crashes": m.at_least_once_crash_total,
        "at_least_once_duplicates": m.at_least_once_duplicate_msgs_total,
    }


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics_endpoint():
    # ── Kafka-specific fields (for async mode) ──────────────────────────
    # Read from the background-refreshed cache — never blocks on Kafka
    if INGEST_MODE == "async":
        with _lag_cache_lock:
            lag = _lag_cache.get("sum_lag", 0)
            partition_count = _lag_cache.get("partition_count", 0)
            consumer_count = _lag_cache.get("consumer_count", 0)
    else:
        lag = 0
        partition_count = 0
        consumer_count = 0

    pg_rows = db.get_aggregate_rows()
    pool_stats = db.get_pool_stats()

    # ── The 7 metric names the backend collector reads ──────────────────
    # http_request_latency_seconds  → p99 of recent request durations in SECONDS
    # http_requests_total           → cumulative count
    # http_request_errors_total     → cumulative count of failed/5xx requests
    # db_connections_active         → int (connections currently checked out)
    # db_connections_waiting        → int (threads blocked waiting for a connection)
    # db_pool_size                  → int
    # db_pool_connections_used      → int
    lines = [
        f"http_request_latency_seconds {m.p99_latency():.4f}",
        f"http_requests_total {m.request_count}",
        f"http_request_errors_total {m.request_errors}",
        f"db_connections_active {pool_stats['used']}",
        f"db_connections_waiting {db.get_waiting_count()}",
        f"db_pool_size {db.DB_POOL_SIZE}",
        f"db_pool_connections_used {pool_stats['used']}",
        # ── Existing kafka / app-level fields ───────────────────────────
        f"messages_produced_total {m.messages_produced}",
        f"messages_consumed_total {m.messages_consumed}",
        f"kafka_consumer_lag {lag}",
        f"kafka_partition_count {partition_count}",
        f"kafka_consumer_count {consumer_count}",
        f"produce_rate_per_sec {m.produce_rate():.2f}",
        f"consume_rate_per_sec {m.consume_rate():.2f}",
        f"pg_aggregate_rows {pg_rows}",
        f"process_cpu_seconds_total {m.process_cpu_seconds_total():.4f}",
        # ── At-least-once delivery demo counters ─────────────────────────
        f"at_least_once_crash_total {m.at_least_once_crash_total}",
        f"at_least_once_duplicate_msgs_total {m.at_least_once_duplicate_msgs_total}",
    ]

    return "\n".join(lines) + "\n"


@app.get("/logs")
def get_logs(since: float = 0, limit: int = 100, grep: str = ""):
    entries = [e for e in LOG_BUFFER if e["ts"] > since]
    if grep:
        term = grep.lower()
        entries = [e for e in entries if term in e["t"].lower() or term in e.get("level", "").lower()]
    return {"logs": entries[-limit:], "total": len(LOG_BUFFER), "filtered": len(entries)}


@app.get("/recent-events")
def recent_events():
    return {
        "produced": m.get_recent_produced(),
        "consumed": m.get_recent_consumed(),
    }


@app.get("/aggregates")
def get_aggregates():
    """Return the live aggregate table from Postgres event_counts."""
    try:
        rows = db.get_aggregate_table()
    except Exception:
        rows = []
    total = sum(r["count"] for r in rows)
    distinct = len(rows)
    return {"aggregates": rows, "total_events": total, "distinct_types": distinct}


# ---------------------------------------------------------------------------
# Control endpoints — interactive partition/consumer/rebalance exploration
# ---------------------------------------------------------------------------

class ScalConsumersBody(BaseModel):
    count: int


class AddPartitionsBody(BaseModel):
    count: int


class PubsubBody(BaseModel):
    enabled: bool


@app.post("/control/consumers")
def control_scale_consumers(body: ScalConsumersBody):
    """Scale analytics consumer pool to exactly <count> workers."""
    if INGEST_MODE != "async":
        return {"count": 0}
    import consumer
    new_count = consumer.scale_consumers(body.count)
    return {"count": new_count}


@app.post("/control/consumers/kill")
def control_kill_one_consumer():
    """Kill ONE analytics consumer (triggers rebalance)."""
    if INGEST_MODE != "async":
        return {"count": 0}
    import consumer
    new_count = consumer.kill_one_consumer()
    return {"count": new_count}


@app.post("/control/partitions")
def control_add_partitions(body: AddPartitionsBody):
    """Increase Kafka topic partition count (only increase allowed)."""
    if INGEST_MODE != "async":
        return {"partitions": 0}
    new_count = add_partitions(topic="events", count=body.count)
    return {"partitions": new_count}


@app.post("/control/pubsub")
def control_pubsub(body: PubsubBody):
    """Enable/disable the pubsub-demo consumer group."""
    if INGEST_MODE != "async":
        return {"enabled": False}
    import consumer
    if body.enabled:
        consumer.start_pubsub_group()
    else:
        consumer.stop_pubsub_group()
    return {"enabled": consumer.is_pubsub_enabled()}


@app.get("/kafka-state")
def kafka_state():
    """Full Kafka state: partition details with member assignments + group summaries."""
    if INGEST_MODE != "async":
        return {
            "partitions": [],
            "analytics": {"members": 0, "lag": 0},
            "pubsub": {"enabled": False, "members": 0, "lag": 0, "consumed": 0},
        }
    import consumer

    # Analytics group state
    analytics_state = get_consumer_group_state(group="analytics", topic="events")

    # Pubsub group state
    pubsub_enabled = consumer.is_pubsub_enabled()
    pubsub_members = consumer.pubsub_member_count() if pubsub_enabled else 0
    pubsub_consumed = consumer.pubsub_consumed_count() if pubsub_enabled else 0
    pubsub_lag = 0
    if pubsub_enabled and pubsub_members > 0:
        try:
            pubsub_state = get_consumer_group_state(group="pubsub-demo", topic="events")
            pubsub_lag = pubsub_state.get("sum_lag", 0)
        except Exception:
            pubsub_lag = 0

    # Partition details come from analytics group
    partitions = analytics_state.get("partitions", [])

    return {
        "partitions": partitions,
        "analytics": {
            "members": analytics_state.get("consumer_count", 0),
            "lag": analytics_state.get("sum_lag", 0),
        },
        "pubsub": {
            "enabled": pubsub_enabled,
            "members": pubsub_members,
            "lag": pubsub_lag,
            "consumed": pubsub_consumed,
        },
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8080)
