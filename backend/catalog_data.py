SHELVES = [
    {
        "id": "caching",
        "title": "Caching",
        "sub": "Read-path scaling — when one slow query melts the database",
        "concepts": [
            {"slug": "cache-aside", "title": "Cache-Aside Pattern", "desc": "App misses cache → reads DB → writes back. The default read pattern.", "tier": "T1", "stack": ["redis", "postgres"], "scenario": "url_shortener", "state": "state0_baseline", "vehicle": "URL Shortener", "enabled": True, "disabledMsg": ""},
            {"slug": "thundering-herd", "title": "Thundering Herd", "desc": "TTLs expire in lockstep. 500 requests slam Postgres at the same instant.", "tier": "T2", "stack": ["redis", "ttl-jitter"], "scenario": "url_shortener", "state": "state2_thundering_herd", "vehicle": "URL Shortener", "enabled": True, "disabledMsg": ""},
            {"slug": "hot-key", "title": "Hot Key Problem", "desc": "One viral key gets 80% of traffic. Redis CPU saturates a single core.", "tier": "T3", "stack": ["redis", "l1-cache"], "scenario": "url_shortener", "state": "state3_hotkey", "vehicle": "URL Shortener", "enabled": True, "disabledMsg": ""},
            {"slug": "connection-pool-exhaustion", "title": "Connection Pool Exhaustion", "desc": "max_connections saturated. Requests queue. CPU stays calm.", "tier": "T1", "stack": ["postgres"], "scenario": "url_shortener", "state": "state0_baseline", "vehicle": "URL Shortener", "enabled": True, "disabledMsg": ""},
            {"slug": "db-indexing-btree", "title": "B-Tree Indexing", "desc": "How Postgres B-tree indexes accelerate point lookups and range scans.", "tier": "T1", "stack": ["postgres"], "scenario": None, "state": None, "vehicle": "URL Shortener", "enabled": False, "disabledMsg": "Coming soon"},
            {"slug": "read-replicas", "title": "Read Replicas", "desc": "Route reads to replica, writes to primary. Replica lag means stale reads possible.", "tier": "T3", "stack": ["postgres"], "scenario": None, "state": None, "vehicle": "URL Shortener", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
    {
        "id": "writes",
        "title": "Write Scaling",
        "sub": "Decouple the hot path. Move heavy writes off the request thread.",
        "concepts": [
            {"slug": "async-queues", "title": "Async Queues", "desc": "Accept → enqueue → 202. Workers drain. Decouple latency from throughput.", "tier": "T1", "stack": ["redis", "queue"], "scenario": "write_scaling", "state": "state1_async_queue", "vehicle": "Pastebin", "enabled": True, "disabledMsg": ""},
            {"slug": "lsm-tree", "title": "LSM Tree & Compaction", "desc": "Memtable flush → SSTable → compaction I/O spike. The Cassandra story.", "tier": "T2", "stack": ["cassandra"], "scenario": "write_scaling", "state": "state2_lsm_compaction", "vehicle": "Pastebin", "enabled": True, "disabledMsg": ""},
            {"slug": "fan-out-on-write", "title": "Fan-out on Write vs Read", "desc": "Pre-push to N inboxes vs pull at read time. Latency vs storage tradeoff.", "tier": "T2", "stack": ["redis"], "scenario": "fan_out", "state": "state0_baseline", "vehicle": "Notifications", "enabled": True, "disabledMsg": ""},
            {"slug": "backpressure", "title": "Backpressure & Load Shedding", "desc": "Producer slows or sheds load when consumer queue fills. Protects from unbounded queue growth and cascading failure.", "tier": "T2", "stack": ["redis"], "scenario": None, "state": None, "vehicle": "Pastebin", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
    {
        "id": "rate-limiting",
        "title": "Rate Limiting",
        "sub": "Atomic counters, sliding windows, distributed coordination.",
        "concepts": [
            {"slug": "token-bucket", "title": "Token Bucket", "desc": "Atomic DECR + TTL. Smooth bursty clients without blocking sustained load.", "tier": "T1", "stack": ["redis"], "scenario": "rate_limiting", "state": "state1_token_bucket", "vehicle": "API Gateway", "enabled": True, "disabledMsg": ""},
            {"slug": "sliding-window", "title": "Sliding Window", "desc": "Sorted set of timestamps. No fixed-window edge artifacts.", "tier": "T2", "stack": ["redis"], "scenario": "rate_limiting", "state": "state2_sliding_window", "vehicle": "API Gateway", "enabled": True, "disabledMsg": ""},
            {"slug": "distributed-rate-limiting", "title": "Distributed Rate Limiting", "desc": "Rate limit across nodes via a shared Redis counter. Non-atomic read-check-write races — fix with Lua (EVAL) or MULTI/EXEC.", "tier": "T3", "stack": ["redis"], "scenario": None, "state": None, "vehicle": "API Gateway", "enabled": False, "disabledMsg": "Coming soon"},
            {"slug": "consistent-hashing", "title": "Consistent Hashing", "desc": "Distribute keys across nodes so adding/removing a node remaps minimal keys. Scales stateful services without full redistribution.", "tier": "T3", "stack": ["redis"], "scenario": None, "state": None, "vehicle": "API Gateway", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
    {
        "id": "stream",
        "title": "Stream Processing",
        "sub": "Partitions, consumer groups, offset management.",
        "concepts": [
            {"slug": "kafka-partitions", "title": "Kafka Partitions", "desc": "Consumer groups divide partitions. Parallelism = partition count ceiling.", "tier": "T1", "stack": ["kafka"], "scenario": "stream_proc", "state": "state1_kafka", "vehicle": "Analytics Pipeline", "enabled": True, "disabledMsg": ""},
            {"slug": "at-least-once-delivery", "title": "At-Least-Once Delivery", "desc": "Retries duplicate messages. Idempotency keys downstream.", "tier": "T2", "stack": ["kafka"], "scenario": "stream_proc", "state": "state2_at_least_once", "vehicle": "Analytics Pipeline", "enabled": True, "disabledMsg": ""},
            {"slug": "offset-management", "title": "Consumer Lag", "desc": "One consumer owns all partitions and can't drain them — lag grows monotonically as producers outpace.", "tier": "T3", "stack": ["kafka"], "scenario": "stream_proc", "state": "state3_consumer_lag", "vehicle": "Analytics Pipeline", "enabled": True, "disabledMsg": ""},
        ],
    },
    {
        "id": "search",
        "title": "Search",
        "sub": "Inverted indexes, relevance scoring, refresh lag.",
        "concepts": [
            {"slug": "inverted-index", "title": "Inverted Index", "desc": "Terms map to doc IDs. Refresh interval = write-to-read delay.", "tier": "T1", "stack": ["elasticsearch"], "scenario": "search", "state": "state1_inverted_index", "vehicle": "Job Board", "enabled": True, "disabledMsg": ""},
            {"slug": "relevance-scoring", "title": "Relevance Scoring (BM25)", "desc": "TF-IDF weighting determines result order. Tune for your domain.", "tier": "T2", "stack": ["elasticsearch"], "scenario": "search", "state": "state1_inverted_index", "vehicle": "Job Board", "enabled": True, "disabledMsg": ""},
            {"slug": "index-refresh-lag", "title": "Index Refresh Lag & Shard Routing", "desc": "ES refreshes segments ~1s by default — new writes not instantly searchable. Uneven shard routing creates hot shards.", "tier": "T3", "stack": ["elasticsearch"], "scenario": None, "state": None, "vehicle": "Job Board", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
    {
        "id": "consistency",
        "title": "Consistency",
        "sub": "Distributed transactions when atomicity matters.",
        "concepts": [
            {"slug": "two-phase-commit", "title": "Two-Phase Commit", "desc": "Coordinator + prepare + commit. Blocks indefinitely on coordinator failure.", "tier": "T1", "stack": ["postgres"], "scenario": "consistency", "state": "state1_two_phase_commit", "vehicle": "Bank Transfer", "enabled": True, "disabledMsg": ""},
            {"slug": "saga-pattern", "title": "Saga Pattern", "desc": "Local transactions + compensating rollbacks. No global lock.", "tier": "T2", "stack": ["postgres"], "scenario": "consistency", "state": "state2_saga_pattern", "vehicle": "Bank Transfer", "enabled": True, "disabledMsg": ""},
            {"slug": "idempotency-keys", "title": "Idempotency Keys", "desc": "Client sends a unique key per request. Server dedupes retries via DB check-and-insert. Prevents double-charging.", "tier": "T3", "stack": ["postgres"], "scenario": None, "state": None, "vehicle": "Bank Transfer", "enabled": False, "disabledMsg": "Coming soon"},
            {"slug": "eventual-consistency", "title": "Eventual Consistency", "desc": "Replicas converge without synchronous coordination. Stale reads possible during the convergence window.", "tier": "T2", "stack": ["postgres"], "scenario": None, "state": None, "vehicle": "Bank Transfer", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
    {
        "id": "storage",
        "title": "Storage at Scale",
        "sub": "Get the blob off your application server.",
        "concepts": [
            {"slug": "presigned-urls", "title": "Presigned URLs", "desc": "Client uploads direct to S3. App server never touches the blob.", "tier": "T1", "stack": ["s3"], "scenario": "blob_store", "state": "state1_presigned_url", "vehicle": "Blob Store", "enabled": True, "disabledMsg": ""},
            {"slug": "multipart-upload", "title": "Multipart Upload", "desc": "Split → parallel parts → server assembles. Resumable.", "tier": "T2", "stack": ["s3"], "scenario": "blob_store", "state": "state2_cdn_cache", "vehicle": "Blob Store", "enabled": True, "disabledMsg": ""},
            {"slug": "cdn-caching", "title": "CDN Edge Caching & Origin Protection", "desc": "Cache blobs at edge nodes worldwide. Signed URLs prevent cache-bypass. Staggered TTLs prevent edge-wide stampedes.", "tier": "T3", "stack": ["s3"], "scenario": None, "state": None, "vehicle": "Blob Store", "enabled": False, "disabledMsg": "Coming soon"},
        ],
    },
]

SCENARIOS = [
    {"num": "01", "id": "url_shortener", "name": "URL Shortener", "vehicle": "Read-heavy caching patterns under viral traffic", "stack": ["postgres", "redis"], "states": 4, "target": "cache-aside", "enabled": True, "disabledMsg": "",
     "blurb": "You run a URL shortener like bit.ly. Every visit to a short link hits your API, which looks up the long URL in Postgres and issues a 302 redirect. Under load, repeated lookups for popular links saturate Postgres connections and latency spikes. Add a Redis cache so hot links are served from memory instead of hitting the database every time.",
     "sample_event": {"method":"GET","path":"/r/abc123","resolves_to":"https://example.com/very/long/url","response":"302 Redirect"}},
    {"num": "02", "id": "write_scaling", "name": "Pastebin / File Upload", "vehicle": "Write-heavy scaling — async queues, LSM trees, backpressure", "stack": ["postgres", "redis", "cassandra"], "states": 3, "target": "async-queues", "enabled": True, "disabledMsg": "",
     "blurb": "Diagnose the failure this system hits under load, then add the missing component to fix it.", "sample_event": {}},
    {"num": "03", "id": "fan_out", "name": "Notifications / Twitter", "vehicle": "Fan-out trade-offs and eventual consistency", "stack": ["postgres", "redis"], "states": 3, "target": "fan-out-on-write", "enabled": True, "disabledMsg": "",
     "blurb": "Diagnose the failure this system hits under load, then add the missing component to fix it.", "sample_event": {}},
    {"num": "04", "id": "rate_limiting", "name": "API Gateway", "vehicle": "Rate limiting — token bucket, sliding window, distributed", "stack": ["redis"], "states": 3, "target": "token-bucket", "enabled": True, "disabledMsg": "",
     "blurb": "Diagnose the failure this system hits under load, then add the missing component to fix it.", "sample_event": {}},
    {"num": "05", "id": "blob_store", "name": "S3-like Blob Store", "vehicle": "Storage at scale — presigned URLs, multipart, CDN", "stack": ["s3", "postgres"], "states": 3, "target": "presigned-urls", "enabled": True, "disabledMsg": "",
     "blurb": "Diagnose the failure this system hits under load, then add the missing component to fix it.", "sample_event": {}},
    {"num": "06", "id": "stream_proc", "name": "Analytics Pipeline", "vehicle": "Stream processing — Kafka partitions, consumers, offsets", "stack": ["kafka", "postgres"], "states": 4, "target": "kafka-partitions", "enabled": True, "disabledMsg": "",
     "blurb": "You run the analytics pipeline for an e-commerce site. Every visitor action — page views, product views, clicks — fires an event your service must count into Postgres. During a sale, thousands of events/sec pour in. Your endpoint writes each event synchronously, holding a DB connection per write, so the pool (size 5) exhausts and ingest stalls. Add Kafka to absorb the firehose: the app produces events to Kafka and returns instantly, while a consumer drains them into Postgres in batches.",
     "sample_event": {"event_type":"page_view","user_id":"visitor_0038","product_id":"item_0017","page":"/account","category":"clothing","ts":"2024-06-15T09:02:40Z"}},
    {"num": "07", "id": "search", "name": "Job Board", "vehicle": "Search — inverted index, BM25 scoring, shard routing", "stack": ["elasticsearch", "postgres"], "states": 3, "target": "inverted-index", "enabled": True, "disabledMsg": "",
     "blurb": "Diagnose the failure this system hits under load, then add the missing component to fix it.", "sample_event": {}},
    {"num": "08", "id": "consistency", "name": "Bank Transfer", "vehicle": "Distributed consistency — 2PC, sagas, idempotency", "stack": ["postgres"], "states": 3, "target": "two-phase-commit", "enabled": True, "disabledMsg": "",
     "blurb": "You run a bank transfer system handling money movement between accounts. Transfers must be atomic — you cannot debit one account without crediting the other. Without transactions, concurrent transfers on the same account cause double-spends. Add PostgreSQL transactions to guarantee atomicity, but watch out for lock contention under high throughput. Finally, explore the saga pattern with compensating transactions for eventual consistency when distributed across services.",
     "sample_event": {"from_account": "account_A", "to_account": "account_B", "amount": 42.50}},
]

TECHNOLOGIES = [
    {"id": "redis", "name": "Redis", "emoji": "⚡", "color": "#dc2626", "tagline": "In-memory key-value. Caching, pub/sub, Lua atomic ops.", "facts": ["Single-threaded — one hot key saturates an entire core", "RESP protocol handles ~100k ops/sec per CPU core", "SETEX + Lua scripts for atomic check-and-decrement"], "concepts": ["cache-aside", "thundering-herd", "hot-key", "token-bucket", "sliding-window", "fan-out-on-write"], "launchSlug": "cache-aside", "scenario": "url_shortener", "enabled": True, "disabledMsg": ""},
    {"id": "kafka", "name": "Apache Kafka", "emoji": "🌊", "color": "#2563eb", "tagline": "Distributed commit log. Partitions = parallelism ceiling.", "facts": ["Consumers per group ≤ partition count — extra consumers idle", "Consumer group rebalance triggers a lag spike every time", "Committing offsets after processing = at-least-once delivery"], "concepts": ["kafka-partitions", "at-least-once-delivery", "offset-management"], "launchSlug": "kafka-partitions", "scenario": "stream_proc", "enabled": True, "disabledMsg": ""},
    {"id": "postgres", "name": "PostgreSQL", "emoji": "🐘", "color": "#0369a1", "tagline": "MVCC + B-tree indexes. Pool exhaustion shows up before CPU.", "facts": ["max_connections is hard process limit — pgBouncer sits in front", "EXPLAIN ANALYZE: seq scan vs index scan shows the bottleneck", "VACUUM required for dead tuple reclaim after heavy deletes"], "concepts": ["connection-pool-exhaustion", "two-phase-commit", "saga-pattern"], "launchSlug": "connection-pool-exhaustion", "scenario": "url_shortener", "enabled": True, "disabledMsg": ""},
    {"id": "cassandra", "name": "Cassandra", "emoji": "💎", "color": "#7c3aed", "tagline": "LSM trees. Write path: memtable → SSTable → compaction storm.", "facts": ["Writes always land in memtable first — fast by design", "Compaction merges SSTables periodically — I/O spike is expected", "Tunable consistency: ONE / QUORUM / ALL per operation"], "concepts": ["lsm-tree"], "launchSlug": "lsm-tree", "scenario": "write_scaling", "enabled": True, "disabledMsg": ""},
    {"id": "elasticsearch", "name": "Elasticsearch", "emoji": "🔍", "color": "#059669", "tagline": "Inverted index + BM25. Refresh interval = write-to-read lag.", "facts": ["Shards are immutable — plan count before indexing, you cannot split later", "Default refresh_interval=1s means 1s write-to-search latency", "BM25 scoring weights by TF-IDF across all shards"], "concepts": ["inverted-index", "relevance-scoring"], "launchSlug": "inverted-index", "scenario": "search", "enabled": True, "disabledMsg": ""},
    {"id": "s3", "name": "S3 / Object Store", "emoji": "🪣", "color": "#d97706", "tagline": "Get blobs off your app server. Presigned URLs + multipart.", "facts": ["Presigned URL = time-limited auth token for direct client upload", "Multipart parts must be ≥5MB each, parallelizable across threads", "Block direct S3 access — route everything through signed URLs"], "concepts": ["presigned-urls", "multipart-upload"], "launchSlug": "presigned-urls", "scenario": "blob_store", "enabled": True, "disabledMsg": ""},
]

# Build flat concept list with scenario metadata injected
_SCENARIO_LOOKUP = {s["id"]: s for s in SCENARIOS}
ALL_CONCEPTS = []
for shelf in SHELVES:
    for c in shelf["concepts"]:
        scenario = _SCENARIO_LOOKUP.get(c["scenario"])
        if scenario:
            c["blurb"] = scenario.get("blurb", "")
            c["sample_event"] = scenario.get("sample_event", {})
        ALL_CONCEPTS.append(c)

# ── Per-scenario Postgres database name ────────────────────────────────────────
_SCENARIO_DB_MAP = {
    "url_shortener": "urlshortener",
    "stream_proc": "analytics",
    "consistency": "consistency",
    "write_scaling": "pastebin",
    "fan_out": "fanout",
    "search": "analytics",
}


def scenario_db_name(scenario: str) -> str:
    """Return the Postgres database name for a given scenario ID."""
    return _SCENARIO_DB_MAP.get(scenario, "postgres")


# Datastores that have an /internals/... endpoint
INTERNALS_SERVICES = {"postgres", "redis", "kafka", "cassandra", "elasticsearch"}


# ── Per-scenario topology (source of truth for diagram) ───────────────────────

# ── Component roles for generic diagram layout ──────────────────────────────
# Roles: "app" (application), "store" (primary database / persistence),
#        "cache" (side-branch cache), "queue" (inline message queue between app and store)
COMPONENT_ROLES = {
    "app":            "app",
    "postgres":       "store",
    "redis":          "cache",
    "kafka":          "queue",
    "cassandra":      "store",
    "elasticsearch":  "store",
    "s3":             "store",
}


SCENARIO_TOPOLOGY = {
    "url_shortener": {
        "state0_baseline": {"base": ["app", "postgres"],
                            "addable": [{"id": "redis", "name": "Redis", "port": ":6379", "addsState": "state1_cache", "fixLabel": "Add Redis cache", "role": "cache"}]},
        "state1_cache":   {"base": ["app", "postgres", "redis"], "addable": []},
        "state2_thundering_herd": {"base": ["app", "postgres", "redis"], "addable": []},
        "state3_hotkey":  {"base": ["app", "postgres", "redis"], "addable": []},
    },
    "stream_proc": {
        "state0_baseline": {"base": ["app", "postgres"],
                            "addable": [{"id": "kafka", "name": "Kafka", "port": ":9092", "addsState": "state1_kafka", "fixLabel": "Add Kafka — decouple writes", "role": "queue"}]},
        "state1_kafka":   {"base": ["app", "postgres", "kafka"], "addable": []},
        "state2_at_least_once": {"base": ["app", "postgres", "kafka"], "addable": []},
        "state3_consumer_lag": {"base": ["app", "postgres", "kafka"], "addable": []},
    },
    "rate_limiting": {
        "state0_baseline": {"base": ["app", "redis"],
                            "addable": []},
        "state1_token_bucket": {"base": ["app", "redis"],
                                "addable": []},
        "state2_sliding_window": {"base": ["app", "redis"],
                                  "addable": []},
    },
    "consistency": {
        "state0_baseline": {"base": ["app", "postgres"], "addable": []},
        "state1_two_phase_commit": {"base": ["app", "postgres"], "addable": []},
        "state2_saga_pattern": {"base": ["app", "postgres"], "addable": []},
    },
    "write_scaling": {
        "state0_baseline": {"base": ["app", "postgres"],
                            "addable": [{"id": "redis", "name": "Redis", "port": ":6379", "addsState": "state1_async_queue", "fixLabel": "Add async queue", "role": "cache"}]},
        "state1_async_queue": {"base": ["app", "postgres", "redis"],
                               "addable": [{"id": "cassandra", "name": "Cassandra", "port": ":9042", "addsState": "state2_lsm_compaction", "fixLabel": "Add Cassandra LSM", "role": "store"}]},
        "state2_lsm_compaction": {"base": ["app", "postgres", "redis", "cassandra"], "addable": []},
    },
    "fan_out": {
        "state0_baseline": {"base": ["app", "postgres"],
                            "addable": [{"id": "redis", "name": "Redis", "port": ":6379", "addsState": "state1_fan_out_read", "fixLabel": "Add fan-out cache", "role": "cache"}]},
        "state1_fan_out_read": {"base": ["app", "postgres", "redis"], "addable": []},
        "state2_write_amplification": {"base": ["app", "postgres", "redis"], "addable": []},
    },
    "blob_store": {
        "state0_baseline": {"base": ["app", "postgres", "s3"], "addable": []},
        "state1_presigned_url": {"base": ["app", "postgres", "s3"], "addable": []},
        "state2_cdn_cache": {"base": ["app", "postgres", "s3"], "addable": []},
    },
    "search": {
        "state0_baseline": {"base": ["app", "postgres"],
                            "addable": [{"id": "elasticsearch", "name": "Elasticsearch", "port": ":9200", "addsState": "state1_inverted_index", "fixLabel": "Add Elasticsearch", "role": "store"}]},
        "state1_inverted_index": {"base": ["app", "postgres", "elasticsearch"], "addable": []},
        "state2_index_refresh_lag": {"base": ["app", "postgres", "elasticsearch"], "addable": []},
    },
}


def get_topology(scenario, state):
    sc = SCENARIO_TOPOLOGY.get(scenario, {})
    topo = sc.get(state, {"base": ["app", "postgres"], "addable": []})
    # Every topology dict gets the full component roles map injected
    topo["roles"] = dict(COMPONENT_ROLES)
    # Ensure each addable entry carries its role (backfill from COMPONENT_ROLES if missing)
    for a in topo.get("addable", []):
        if "role" not in a:
            a["role"] = COMPONENT_ROLES.get(a["id"], "store")
    return topo
