# SystemCraft Learning Experience Design

> Created by Learning Experience Designer agent — how users discover, investigate, and understand each distributed systems concept.

## Design Principles

1. **Discovery before explanation** — User sees the failure, THEN the Tutor asks about it
2. **Specific metrics, not vague descriptions** — "p99 at 847ms" not "latency is high"
3. **Investigation path is guided, not given** — Terminal commands, Inspector panels, Code view — user chooses the tool
4. **Aha moment is earned** — User connects the dots from multiple data sources (diagram, metrics, terminal, code)
5. **Fix is applied, not explained** — User changes code, sees system recover, confirms understanding

---

## Concept Experiences

### 1. connection-pool-exhaustion (url_shortener / state0_baseline)

**Discovery Moment:** User drags traffic to 3000 VUs. p99 latency spikes from 12ms to 847ms. Postgres node pulses orange → red showing "94/100 conn." App Server shows "82% cpu." Tutor: "DB shows 94 active connections but CPU is only 12%. Where's the bottleneck?"

**Traffic Pattern:** 3000 req/s (90% reads, 10% writes). Each request acquires a psycopg2 connection from pool(maxconn=95). At 3000 concurrent, pool exhausts.

**Investigation Path:**
1. LoadConsole: p99 847ms, error rate 3.2%, rps plateau at ~2800
2. Postgres Inspector: 94/100 conns, 23 waiting, CPU at 12%
3. Terminal: `SELECT count(*) FROM pg_stat_activity` → 94. `SELECT wait_event, count(*) ... GROUP BY wait_event` → most in ClientRead (idle)
4. Code panel: `DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "95"))` — pool is 95, all held open

**Aha Moment:** Connections are bottleneck, not CPU. Postgres can handle more work but can't accept >max_connections clients. 95 pool connections all checked out but most waiting idle on ClientRead. **Connection pooling is about concurrency limits, not compute.**

**Fix:** Change DB_POOL_SIZE from 95 → 30, DB_MIN_POOL_SIZE from 5 → 10. Apply. p99 drops 847ms → 45ms. Postgres node turns green.

### 2. cache-aside (url_shortener / state1_cache)

**Discovery Moment:** User clicks ghost "+ Add" Redis node. Node pulses amber "starting..." then green "95% hit." Diagram reroutes: App → Redis (cache lookup branch). p99 drops 12ms → 2ms. Postgres connections drop 22 → 3. Tutor: "Every read used to hit Postgres. Now 94% never touch the database."

**Traffic Pattern:** 500 RPS, 95% reads. k6 tracks cache_hits custom metric. Hit rate climbs: 0% → 72% → 91% → 94%.

**Investigation Path:**
1. LoadConsole: cache_hits at 94%, p99 at 2ms
2. Redis Inspector: hit_ratio 94%, memory 12MB/64MB, 1000 keys all with TTL ~287-295s
3. Terminal: `redis-cli TTL url:abc123` → 287s. `redis-cli TTL url:e4d2f1` → 288s. All nearly identical
4. Code panel: `redis.setex(key, CACHE_TTL, value)` where CACHE_TTL=300

**Aha Moment:** All 1000 keys were populated at startup (t=0) with TTL=300. At t=300, all expire simultaneously. **Uniform TTLs create a scheduled stampede.**

**Fix:** Change to `ttl=random.randint(240, 360)`. Apply. Keyspace shows varied TTLs: 187s → 354s. Prevents state2 failure.

### 3. thundering-herd (url_shortener / state2_thundering_herd)

**Discovery Moment:** At t=4:00 elapsed, p99 shoots from 2ms → 2,347ms. Postgres active connections jump 3 → 19 in one 2s tick. Redis hit ratio plummets 94% → 8%. Error rate spikes 1.8%. Over 30s, everything recovers. Tutor: "What happened at t=4:00? Every key had exactly 300 seconds to live."

**Traffic Pattern:** Same 500 RPS as state1. k6 tracks thundering_herd_latency_spike Trend metric (t=240-360s window). At t=240: all 1000 cached keys expire simultaneously.

**Investigation Path:**
1. Postgres Inspector: connections 3→19, CPU 4%→78%, 18 concurrent SELECT queries
2. Redis Inspector: hit ratio 94%→8%, keyspace nearly empty, then keys reappear one by one
3. Terminal: `SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%short_code%'` → 18 concurrent. `redis-cli DBSIZE` → 12 (was 1000)
4. ElapsedTimer: spike at exactly 4:00. CACHE_TTL=300. All keys set at t=0 → all expire at t=300.

**Aha Moment:** Uniform TTL = synchronized failure. 500 requests hit Postgres simultaneously because they share the same expiry clock. **TTL jitter distributes expiry across time, preventing stampedes.** This is the "thundering herd" / "cache stampede" anti-pattern.

**Fix:** `redis.setex(key, random.randint(240, 360), value)`. Apply. Restart load. Keys expire gradually over 2-minute window. Hit ratio stays ≥88%. No spike. Tutor confirms.

### 4. hot-key (url_shortener / state3_hotkey)

**Discovery Moment:** Cache working (88% hit, 4ms p99). But Redis node slowly pulses amber → orange. Inspector: command `get` at 487 ops/sec but one key `url:abc123` has 62,400 hits vs 12 for `url:e4d2f1`. LoadConsole: `hot_key_request_pct: 79.8%`. Redis CPU: 92%. Tutor: "80% of traffic hits one key. What happens to a single-threaded Redis?"

**Traffic Pattern:** 500 RPS. k6 sends 80% `GET /r/abc123` (HOT_KEY), 20% across 500 other shortcodes. `HOT_KEY=abc123` pre-seeded in Redis.

**Investigation Path:**
1. LoadConsole: hot_key_requests at 48,200, p99 creeping 4→18→22ms
2. Redis Inspector: CPU 92%, commands/sec: get 481, memory only 8MB/64MB
3. Terminal: `redis-cli --latency-history` → sustained 3-4ms (normally <1ms). `redis-cli INFO cpu` → used_cpu_sys: 0.92
4. Code panel: every `/r/{shortcode}` does `redis.get(f"url:{shortcode}")` — 400 req/s for same key, all serialized on single-threaded event loop

**Aha Moment:** Redis single-threaded = usually a feature. But 80% traffic → one key = 400 serialized ops/sec on one thread. **Even with cache, access patterns matter. Hot key saturates single-threaded cache despite moderate overall load.**

**Fix:** Add in-process L1 cache (`functools.lru_cache(maxsize=5)`) for top-N hottest keys. Apply. Hot key served from app memory (0.001ms). Redis CPU drops 92%→8%. Commands/sec drops 481→96. p99 drops 22ms→2ms.

### 5. kafka-partitions (stream_proc / state0_baseline → state1_kafka)

**Discovery Moment:** State0: 200 RPS writes, Postgres "5/5 conn" (red), p99 847ms. Each /ingest holds DB connection for 50ms. User clicks ghost "+ Add" Kafka. Diagram transforms: App→Kafka→Consumer→Postgres pipeline appears. p99 drops 847ms→38ms. Postgres turns green. Tutor: "What changed? The ingest still hits Postgres — but now it's async."

**Traffic Pattern:** 200 RPS POST /ingest. State0: sync write → acquire connection → INSERT → hold 50ms → release. State1: async → producer.send(topic='events', value=json) → return immediately. 6 consumer workers pull from 6 partitions, batch-write (200 msgs/txn).

**Investigation Path:**
1. State0 LoadConsole: p99 847ms, error 4.2%, db_connections_waiting 34
2. State0 Postgres Inspector: 5/5 conns (full), waiting 34, CPU 18%
3. Click ghost Kafka node → boots → diagram transforms
4. State1 Kafka Inspector: 6 partitions, 6 workers, total_lag 847 (draining)
5. Terminal: `kafka-consumer-groups --describe` → LAG dropping: 847→423→87→3 per partition

**Aha Moment:** State0: endpoint blocked waiting for DB connection + INSERT + 50ms hold. State1: producer.send() in <1ms, returns immediately. **Kafka decouples write path from HTTP request. Producers append to log fast. Consumers read at their own pace, batch-write. System absorbs bursts without queueing on DB.**

**Fix:** Add Kafka (click ghost node). State transitions state0→state1. Pipeline appears, metrics shift green.

### 6. at-least-once-delivery (stream_proc / state1_kafka)

**Discovery Moment:** Kafka running, lag 3-5. User clicks "Kill a worker" in Kafka Inspector. Consumer count drops 6→5. Partition 3 reassigned: member — → worker2. Lag spikes: 5→47→132. Drains slower (5 workers for 6 partitions). Tutor: "Consumer crashed mid-processing. Consumed 200 messages, committed offset at 150. What happens to 151-200?"

**Traffic Pattern:** Same 200 RPS ingest. Kill one consumer. Kafka rebalances, reassigns partition. Messages consumed-but-not-committed are re-delivered to new consumer.

**Investigation Path:**
1. Kafka Inspector: consumer count 6→5, partition 3 reassignment, lag spike
2. Terminal: `SELECT count(*) FROM analytics.events` before/after kill — no loss but some processed twice
3. Code panel: `consumer.py` — manual offset commit after batch-write. Flow: poll → INSERT → commit. Crash between INSERT and commit = reprocess.
4. No idempotency: same event_type/count UPSERTed twice → count doubles

**Aha Moment:** Kafka guarantees no loss (durability) but NOT exactly-once. Crash after INSERT before commit = messages replayed. **At-least-once delivery requires idempotent consumers. Without idempotency, retries corrupt data.**

**Fix:** Add `ON CONFLICT (message_id) DO NOTHING` to batch INSERT. Apply. Kill worker again. Duplicate INSERTs silently rejected. Counts stay correct.

---

## Critical Gaps Found

### Missing State: stream_proc/state2_consumer-lag

Concept `offset-management` maps to this state but it doesn't exist on disk.

**Design:**
- 500 RPS ingest, KAFKA_PARTITIONS=1, KAFKA_CONSUMERS=1, EVENT_PROCESS_DELAY_MS=100
- Consumer handles ~10 msg/s, lag grows ~490 msg/s
- User sees lag counter climbing: "1,247" → "3,892" → "12,456"
- Consumer node pulses amber → red
- Investigation: Kafka Inspector partitions table shows current_offset << log_end_offset
- Aha: Kafka parallelism bounded by partition count. Max throughput = 1 / processing_delay per partition
- Fix: Increase partitions 1→6, consumers 1→6, lag drains

### Concept Catalog Mapping Errors

| Concept | Current Mapping | Should Map To | Reason |
|---------|----------------|---------------|--------|
| `cache-aside` | state0_baseline | state1_cache | state0 has no Redis, no cache layer |
| `kafka-partitions` | state0_baseline | state1_kafka | state0 has no Kafka |
| `db-indexing-btree` | state0_baseline | needs dedicated state | state0 doesn't demo indexing at all |
| `offset-management` | state2_consumer-lag | file doesn't exist | needs creation |

### Missing Scenarios (6 of 8)

write_scaling, fan_out, rate_limiting, blob_store, search, consistency — no infrastructure on disk.

---

## UI Improvements Needed

1. **Node tooltips** — Crit/warn nodes should show "Connection pool at 94/100 — click to investigate"
2. **Tutor metric interpolation** — Questions should use live metric values, not hardcoded numbers
3. **LoadConsole SSE** — Switch from 1.5s polling to SSE stream for real-time failure visibility
4. **Edge weight by throughput** — Thicker/pulsing edges when traffic is high, labels on hover
5. **Thundering herd replay** — "Rewind to spike" button to replay the 30s failure window
6. **Code line highlighting** — Amber highlight on the line most relevant to current failure
7. **Contextual cheatsheet** — Inspector panels show 2-3 relevant terminal commands

---

## Concept Learning Paths

### Path 1: Caching (Tier 1→3)
`cache-aside` → `thundering-herd` → `hot-key`
Pattern → temporal failure → spatial failure. All url_shortener, sequential states.

### Path 2: Connection Management (Tier 1)
`connection-pool-exhaustion` (url_shortener reads) → (stream_proc writes)
Same pattern, different access type. Reinforces pool limits are workload-agnostic.

### Path 3: Kafka Deep Dive (Tier 1→3)
`kafka-partitions` → `at-least-once-delivery` → `offset-management`
Foundation → reliability → operations. All stream_proc, sequential states.

### Path 4: Redis Under Load (Tier 2→3)
`thundering-herd` → `hot-key`
Temporal distribution → spatial distribution. Two axes of single-threaded saturation.

### Path 5: Data Integrity (Future)
`at-least-once-delivery` → `idempotency-keys` → `two-phase-commit` → `saga-pattern`
Requires consistency scenario (not yet built).
