/* ── Per-scenario / per-state hands-on guide content ─────────────────
   Rendered by GuidePanel. Every command verified against the real app
   endpoints and datastore console aliases:
     app tab        → zsh inside app container, app listens on :8080
     postgres tab   → psql
     redis tab      → redis-cli
     kafka tab      → topics / groups / consume aliases
     elasticsearch  → es> console (health/indices/count/search aliases)
     s3 tab         → s3> console (buckets/objects/usage, s3/s3api → awslocal)
*/

export const GUIDES = {
  url_shortener: {
    title: 'URL Shortener',
    about: 'A bit.ly clone. POST a long URL, get a short code, GET /r/{code} redirects. The journey: a bare Postgres setup that collapses under read traffic, then a Redis cache layer — and the new failure modes caching itself introduces.',
    flow: 'client → app :8080 → Redis (cache) → Postgres (urls table)',
    states: {
      state0_baseline: {
        name: 'Baseline — no cache',
        status: 'broken',
        whats: 'Every redirect is a Postgres query. The DB connection pool is the bottleneck — it exhausts at ~3,000 req/s while CPU stays low. Latency comes from requests queueing for a free connection, not from slow queries.',
        goal: 'Prove the pool (not CPU) is the bottleneck, then add Redis from the Architecture tab.',
        try: [
          { do: 'Create a short URL', where: 'app', cmd: `curl -s -X POST localhost:8080/shorten -H 'Content-Type: application/json' -d '{"url":"https://example.com"}' | jq` },
          { do: 'Follow a redirect (abc123 is pre-seeded)', where: 'app', cmd: 'curl -s -i localhost:8080/r/abc123 | head -4' },
          { do: 'Watch connections pile up — start Load first', where: 'postgres', cmd: "SELECT state, count(*) FROM pg_stat_activity GROUP BY state;" },
          { do: 'Confirm the data is real', where: 'postgres', cmd: 'SELECT count(*) FROM urls;' },
        ],
        watch: ['Start Load and raise the slider: the db gauge in the top bar fills toward the pool limit while cpu stays green — that mismatch is the diagnosis.'],
        fix: 'Architecture tab → click the + Redis node to add a cache-aside layer.',
      },
      state1_cache: {
        name: 'Cache-aside with Redis',
        status: 'tradeoff',
        whats: 'Reads now check Redis first; misses fall through to Postgres and backfill the cache. Hit ratio climbs above 88% and the DB barely works. But every key was cached with the same fixed TTL=300s — they will all expire at the same instant.',
        goal: 'Verify the cache is doing the work, then spot the time bomb in the TTLs.',
        try: [
          { do: 'See a cached URL (keys are the short codes)', where: 'redis', cmd: 'GET abc123' },
          { do: 'Check its TTL — run twice, compare keys', where: 'redis', cmd: 'TTL abc123' },
          { do: 'Hit ratio straight from Redis', where: 'redis', cmd: 'INFO stats' },
          { do: 'Generate traffic, then re-check hit ratio in the top bar', where: 'app', cmd: 'for i in 1 2 3 4 5; do curl -s -o /dev/null localhost:8080/r/abc123; done' },
        ],
        watch: ['Run TTL on a few keys — they all count down in lockstep. When they hit 0 together, every request stampedes Postgres at once: the thundering herd.'],
        fix: 'Code Editor → cache code → replace fixed CACHE_TTL with randomised jitter.',
      },
      state2_thundering_herd: {
        name: 'Thundering herd',
        status: 'broken',
        whats: 'Same setup as the cache state, but the fixed TTL is armed: ~4 minutes after boot every cached key expires simultaneously and 500+ requests hit Postgres in the same second. DB CPU and p99 spike, then recover as the cache rebuilds — and the cycle repeats.',
        goal: 'Catch the herd live, then defuse it with TTL jitter.',
        try: [
          { do: 'Watch the synchronized countdown', where: 'redis', cmd: 'TTL abc123' },
          { do: 'How many keys are still cached?', where: 'redis', cmd: 'DBSIZE' },
          { do: 'During the spike: connections storm the DB', where: 'postgres', cmd: "SELECT count(*) FROM pg_stat_activity WHERE state = 'active';" },
        ],
        watch: ['Start Load and keep an eye on the top bar around the 4-minute mark: p99 and cpu spike together, DBSIZE crashes to ~0, then everything recovers as keys re-cache.'],
        fix: 'Code Editor → find the # TODO at CACHE_TTL → use random.randint(240, 360) so expiries spread out. Apply, then watch the next cycle stay flat.',
      },
      state3_hotkey: {
        name: 'Hot key',
        status: 'broken',
        whats: '80% of all traffic asks for one key (abc123). Redis is single-threaded — that one key saturates a single Redis CPU core no matter how many total keys exist. The cache that saved you is now the bottleneck.',
        goal: 'Identify the skew, then short-circuit it with an in-process L1 cache.',
        try: [
          { do: 'Per-command load on Redis', where: 'redis', cmd: 'INFO commandstats' },
          { do: 'Live ops/sec while Load runs', where: 'redis', cmd: 'INFO stats' },
          { do: 'See the skew yourself (Ctrl+C to stop!)', where: 'redis', cmd: 'MONITOR' },
        ],
        watch: ['Run MONITOR for two seconds — it is almost all GET abc123. Total throughput plateaus while one key dominates.'],
        fix: 'Code Editor → add the L1 (in-process dict) cache at the # TODO so hot keys never leave the app.',
      },
    },
  },

  write_scaling: {
    title: 'Pastebin — Write Scaling',
    about: 'A pastebin where the problem is writes, not reads. Journey: synchronous Postgres inserts that exhaust the pool, an async Redis queue that decouples the write path, then a real Cassandra LSM write path with compaction stalls.',
    flow: 'client → app :8080 → Redis (queue) → worker → Postgres / LSM store',
    states: {
      state0_baseline: {
        name: 'Synchronous writes',
        status: 'broken',
        whats: 'Every POST /paste does a blocking INSERT inside the request. The pool (20 connections) exhausts under concurrent write load — requests queue, p99 explodes, errors appear.',
        goal: 'Watch sync writes choke, then add the Redis queue from the Architecture tab.',
        try: [
          { do: 'Create a paste', where: 'app', cmd: `curl -s -X POST localhost:8080/paste -H 'Content-Type: application/json' -d '{"title":"hello","content":"my first paste"}' | jq` },
          { do: 'Read it back (use the id from above)', where: 'app', cmd: 'curl -s localhost:8080/pastes/recent | jq ".pastes[0]"' },
          { do: 'Writers fighting for connections — start Load first', where: 'postgres', cmd: "SELECT state, count(*) FROM pg_stat_activity GROUP BY state;" },
        ],
        watch: ['Raise Load: db gauge pins at the pool limit, p99 climbs into hundreds of ms. Writes cannot be cached away — they need decoupling.'],
        fix: 'Architecture tab → + Redis to insert an async write queue.',
      },
      state1_async_queue: {
        name: 'Async queue',
        status: 'tradeoff',
        whats: 'POST /paste now pushes to a Redis list (pastebin:write_queue) and returns immediately — p99 under 50ms. A background worker drains the queue in batches of 20 into Postgres. The DB pool shrank to 5 and is still bored.',
        goal: 'Trace one write through the queue: in via the app, visible in Redis, landing in Postgres a moment later.',
        try: [
          { do: 'Write — note how fast it returns now', where: 'app', cmd: `curl -s -w '\\ntime: %{time_total}s\\n' -X POST localhost:8080/paste -H 'Content-Type: application/json' -d '{"title":"queued","content":"through the queue"}'` },
          { do: 'Queue depth (run while Load is on)', where: 'redis', cmd: 'LLEN pastebin:write_queue' },
          { do: 'Peek at queued payloads', where: 'redis', cmd: 'LRANGE pastebin:write_queue 0 2' },
          { do: 'Rows arrive in batches', where: 'postgres', cmd: 'SELECT count(*) FROM pastes;' },
        ],
        watch: ['With Load on, LLEN oscillates as the worker drains batches. If producers outrun the worker, depth grows — that is backpressure forming.'],
        fix: 'Healthy state. Next failure: Architecture tab → + Cassandra for the LSM write path.',
      },
      state2_lsm_compaction: {
        name: 'LSM compaction stalls',
        status: 'broken',
        whats: 'Writes move off Postgres onto a real single-node Cassandra (LSM store). Path: commit log → in-memory memtable → flushed SSTables → SizeTieredCompactionStrategy merges them. Writes enqueue to Redis and a worker drains them into Cassandra. Compaction is heavy sequential I/O — while it runs, read p99 spikes and the write queue backs up. Fast writes, periodic stalls: the LSM tradeoff.',
        goal: 'Correlate each read-latency spike (and queue-depth bump) with a real compaction cycle.',
        try: [
          { do: 'Open the Cassandra console', where: 'cassandra', cmd: 'compactionstats' },
          { do: 'See SSTable count, memtable size, pending flushes', where: 'cassandra', cmd: 'tablestats' },
          { do: 'Watch compactions live (Ctrl+C to stop)', where: 'cassandra', cmd: 'while true; do nodetool compactionstats; sleep 2; done' },
          { do: 'Inspect rows via CQL', where: 'cassandra', cmd: `cqlsh -e "SELECT count(*) FROM pastebin.pastes;"` },
          { do: 'Live LSM counters from the app', where: 'app', cmd: 'curl -s localhost:8080/internals/lsm | jq' },
        ],
        watch: ['When `nodetool compactionstats` shows a pending/active task, check the p99 chart and queue depth at that moment — they spike with compaction, not with traffic. `nodetool tablestats` SSTable count climbs, then drops when a compaction merges them.'],
        fix: 'Open the Cassandra console and ALTER the table compaction strategy (e.g. raise min_threshold so compactions are fewer/larger, or switch to LeveledCompactionStrategy) to trade write amplification for steadier read latency: `cqlsh -e "ALTER TABLE pastebin.pastes WITH compaction = {\'class\':\'LeveledCompactionStrategy\'};"`',
      },
    },
  },

  fan_out: {
    title: 'Social Feed — Fan-out',
    about: 'A Twitter-style feed. One question, three answers: do you build a user\'s feed when posts are written (fan-out on write), when the feed is read (fan-out on read), or a hybrid with a Redis feed cache — and what each choice costs.',
    flow: 'client → app :8080 → Postgres (posts, follows, feed_entries) → Redis (feed cache)',
    states: {
      state0_baseline: {
        name: 'Fan-out on write',
        status: 'broken',
        whats: 'When a user posts, the app inserts one feed_entries row per follower — a celebrity with ~1,000 followers means ~1,000 INSERTs for one post. Reads are instant; writes amplify brutally and exhaust the 10-connection pool.',
        goal: 'Measure write amplification with your own post.',
        try: [
          { do: 'Count feed rows before', where: 'postgres', cmd: 'SELECT count(*) FROM feed_entries;' },
          { do: 'Post as user 1 (a popular user)', where: 'app', cmd: `curl -s -X POST localhost:8080/posts -H 'Content-Type: application/json' -d '{"user_id":1,"content":"one post, many rows"}' | jq` },
          { do: 'Count again — one post, how many rows?', where: 'postgres', cmd: 'SELECT count(*) FROM feed_entries;' },
          { do: 'Read a follower feed — instant', where: 'app', cmd: 'curl -s localhost:8080/feed/5 | jq ".posts[0:2]"' },
        ],
        watch: ['The delta in feed_entries after one post = the author\'s follower count. Start Load: write p99 dies first while reads stay cheap.'],
        fix: 'Architecture tab → + Redis to move to the read-time / hybrid strategies.',
      },
      state1_fan_out_read: {
        name: 'Fan-out on read',
        status: 'tradeoff',
        whats: 'Nothing is precomputed. Writing a post is one INSERT. Reading a feed joins follows → posts on demand (plus a deliberate 30ms per read). Writes are cheap; reads got expensive — the exact inverse of state 0.',
        goal: 'Feel the inversion: time a write vs a read.',
        try: [
          { do: 'Write — one INSERT, fast', where: 'app', cmd: `curl -s -w '\\nwrite: %{time_total}s\\n' -o /dev/null -X POST localhost:8080/posts -H 'Content-Type: application/json' -d '{"user_id":1,"content":"cheap write"}'` },
          { do: 'Read — join at read time, slow', where: 'app', cmd: `curl -s -w '\\nread: %{time_total}s\\n' -o /dev/null localhost:8080/feed/5` },
          { do: 'The join the DB runs per read', where: 'postgres', cmd: 'EXPLAIN ANALYZE SELECT p.* FROM posts p JOIN follows f ON f.followee_id = p.user_id WHERE f.follower_id = 5 ORDER BY p.created_at DESC LIMIT 20;' },
        ],
        watch: ['Under Load, read p99 dominates. Neither extreme wins — real systems mix both.'],
        fix: 'The hybrid state adds a Redis feed cache: precompute into cheap storage, accept staleness.',
      },
      state2_write_amplification: {
        name: 'Hybrid + eventual consistency',
        status: 'tradeoff',
        whats: 'Posts fan out to both Postgres and a Redis feed cache (sorted set per follower, key feed:{user_id}, TTL 30s). Reads hit Redis first — fast. The price: followers can see a feed up to 30s stale. Welcome to eventual consistency.',
        goal: 'Catch a stale read in the act.',
        try: [
          { do: 'See a cached feed', where: 'redis', cmd: 'ZRANGE feed:5 0 3 REV' },
          { do: 'How stale can it get?', where: 'redis', cmd: 'TTL feed:5' },
          { do: 'Post, then immediately read the follower feed', where: 'app', cmd: `curl -s -X POST localhost:8080/posts -H 'Content-Type: application/json' -d '{"user_id":1,"content":"do you see me yet?"}' | jq -c; curl -s localhost:8080/feed/5 | jq '.posts[0].content'` },
          { do: 'Consistency counters', where: 'app', cmd: 'curl -s localhost:8080/stats | jq' },
        ],
        watch: ['If the cached feed was fresh, your new post may not appear in the read until the TTL expires — that gap is the eventual-consistency window.'],
        fix: 'Tune FEED_CACHE_TTL in the Code Editor: shorter = fresher but more DB load. There is no free lunch — that is the lesson.',
      },
    },
  },

  rate_limiting: {
    title: 'API Gateway — Rate Limiting',
    about: 'A gateway protecting a slow backend (100ms per request). Journey: no limiter (backend melts), a Redis token bucket (works, but bursts at window edges), then a sliding window log (accurate, but with a race in its multi-step Redis ops).',
    flow: 'client → app :8080 (gateway) → Redis (counters) → backend worker',
    states: {
      state0_baseline: {
        name: 'No rate limiting',
        status: 'broken',
        whats: 'Every request passes straight to a backend that takes 100ms each. Concurrency saturates the worker pool; p99 spikes and requests time out. Nothing protects the backend from its clients.',
        goal: 'Melt the backend, then add limiting via the state journey.',
        try: [
          { do: 'One request — note the ~100ms floor', where: 'app', cmd: `curl -s -w '\\ntime: %{time_total}s\\n' -X POST localhost:8080/process -H 'Content-Type: application/json' -d '{"client_id":"me"}'` },
          { do: 'Burst 30 at once — watch them queue', where: 'app', cmd: `for i in $(seq 1 30); do curl -s -o /dev/null -w '%{http_code} ' -X POST localhost:8080/process -H 'Content-Type: application/json' -d '{"client_id":"me"}' & done; wait; echo` },
          { do: 'What the gateway saw', where: 'app', cmd: 'curl -s localhost:8080/recent-requests | jq ".[0:5]"' },
        ],
        watch: ['All 200s — nothing is rejected, so under Load everything is slow instead. A limiter trades availability-for-all into fairness-per-client.'],
        fix: 'Pick the token-bucket concept from the catalog (← catalog) to boot the limited gateway.',
      },
      state1_token_bucket: {
        name: 'Token bucket',
        status: 'tradeoff',
        whats: 'Each client gets 50 tokens per second window, enforced by an atomic Redis DECR on key rate_limit:{client_id}:{window}. Over budget → 429. Weakness: windows are fixed — a client can burst 50 at the end of one window and 50 more at the start of the next.',
        goal: 'Hit your own limit, see the bucket in Redis, then reason about the boundary burst.',
        try: [
          { do: 'Burst 80 in parallel — exactly 50 pass, the rest get 429', where: 'app', cmd: `( for i in $(seq 1 80); do curl -s -o /dev/null -w '%{http_code}\\n' -X POST localhost:8080/process -H 'Content-Type: application/json' -d '{"client_id":"me"}' & done; wait ) | sort | uniq -c` },
          { do: 'Your bucket, live in Redis', where: 'redis', cmd: 'KEYS rate_limit:me:*' },
          { do: 'Remaining tokens (paste a key from above)', where: 'redis', cmd: 'GET rate_limit:me:<window>' },
          { do: 'Limiter config', where: 'app', cmd: 'curl -s localhost:8080/rate-limiter-info | jq' },
        ],
        watch: ['First ~50 requests return 200, the rest 429. Wait a second and the bucket refills — fixed windows reset all at once, which is exactly the burst problem.'],
        fix: 'Sliding window (next state) smooths the boundary — pick it from the catalog.',
      },
      state2_sliding_window: {
        name: 'Sliding window log',
        status: 'tradeoff',
        whats: 'Each client\'s requests are logged in a Redis sorted set scored by timestamp; the limiter counts entries in the last 1000ms. Accurate and burst-proof — but the ZADD + ZREMRANGEBYSCORE + ZCARD sequence is not atomic, so concurrent gateway instances can race and double-count.',
        goal: 'Inspect the window log, then find the non-atomic gap.',
        try: [
          { do: 'Fill your window', where: 'app', cmd: `for i in $(seq 1 20); do curl -s -o /dev/null -X POST localhost:8080/process -H 'Content-Type: application/json' -d '{"client_id":"me"}'; done` },
          { do: 'Your request log as a sorted set', where: 'redis', cmd: 'KEYS *me*' },
          { do: 'Entries in the current window (paste key)', where: 'redis', cmd: 'ZRANGE <key> 0 -1 WITHSCORES' },
          { do: 'Count = what the limiter compares against', where: 'redis', cmd: 'ZCARD <key>' },
        ],
        watch: ['Scores are timestamps — the window literally slides. Now imagine two gateways running ZCARD at the same moment before either ZADDs: both admit. That race is the lesson.'],
        fix: 'Code Editor → wrap the check-and-add in a Lua script (EVAL) so Redis executes it atomically.',
      },
    },
  },

  blob_store: {
    title: 'Blob Store — S3 at Scale',
    about: 'An image/file host backed by S3 (LocalStack). Journey: the app proxies every byte (memory bomb), presigned URLs take the app out of the data path, then a CDN layer protects the origin on downloads. Multipart upload is the hands-on in the final state.',
    flow: 'client → app :8080 (metadata → Postgres) → S3 (bucket: blobs) → CDN',
    states: {
      state0_baseline: {
        name: 'Direct upload (app proxies bytes)',
        status: 'broken',
        whats: 'POST /upload reads the entire file into app memory, PUTs it to S3, then writes metadata to Postgres. The app has 256MB — concurrent large uploads stack whole files in RAM. The logs literally print OOM_RISK.',
        goal: 'Upload through the app, see the object land in S3, then watch memory pressure under load.',
        try: [
          { do: 'Make a 5MB file and upload it through the app', where: 'app', cmd: 'head -c 5000000 /dev/urandom > /tmp/photo.bin && curl -s -X POST localhost:8080/upload -F "file=@/tmp/photo.bin" | jq' },
          { do: 'It landed in the bucket', where: 's3', cmd: 'objects' },
          { do: 'Metadata went to Postgres', where: 'app', cmd: 'curl -s localhost:8080/blobs | jq ".[0:3]"' },
          { do: 'Download — bytes proxy back through app RAM', where: 'app', cmd: 'curl -s -o /tmp/back.bin localhost:8080/download/<key-from-upload> && ls -la /tmp/back.bin' },
        ],
        watch: ['Start Load and open the Logs tab: every UPLOAD line prints MEM=…MB. Watch it climb toward the OOM threshold — each in-flight upload holds its full file in memory.'],
        fix: 'Presigned URLs (next state): the app signs, the client talks to S3 directly.',
      },
      state1_presigned_url: {
        name: 'Presigned URLs',
        status: 'healthy',
        whats: 'The app no longer touches bytes. POST /generate-upload-url returns a time-limited signed S3 PUT URL; the client uploads straight to S3. App memory stays flat regardless of file size or concurrency.',
        goal: 'Do the full presigned flow by hand: sign → PUT to S3 → verify in the bucket.',
        try: [
          { do: '1. Ask the app to sign an upload', where: 'app', cmd: `curl -s -X POST 'localhost:8080/generate-upload-url?filename=direct.bin' | jq -r '.upload_url'` },
          { do: '2. PUT the file straight to S3 (paste URL in quotes)', where: 'app', cmd: `head -c 3000000 /dev/urandom > /tmp/direct.bin && curl -s -X PUT --upload-file /tmp/direct.bin '<upload_url>' -w '%{http_code}\\n'` },
          { do: '3. Verify — S3 has it, app never saw a byte', where: 's3', cmd: 'objects' },
          { do: 'Check the logs: only PRESIGNED lines, no UPLOAD MEM lines', where: 'app', cmd: 'curl -s "localhost:8080/logs?grep=presigned" | jq ".logs[-3:]"' },
        ],
        watch: ['Run Load: memory stays flat and p99 stays low — the app only does signing and metadata now. The URL expires; try reusing one after expiry and S3 rejects it.'],
        fix: 'Healthy. Next: downloads still hit S3 directly every time — the CDN state fixes that.',
      },
      state2_cdn_cache: {
        name: 'CDN + multipart upload',
        status: 'healthy',
        whats: 'Downloads now 307-redirect to a CDN endpoint with cache-control headers, protecting the S3 origin from repeat reads. Uploads stay presigned. This state is also the multipart playground: big files upload as parallel parts that S3 assembles.',
        goal: 'Run a real multipart upload by hand in the s3 console — create it, push parts, list them, complete it.',
        try: [
          { do: '1. Make a 12MB file and split it into 5MB parts', where: 's3', cmd: 'head -c 12000000 /dev/urandom > /tmp/big.bin && split -b 5242880 /tmp/big.bin /tmp/part- && ls -la /tmp/part-*' },
          { do: '2. Start a multipart upload — note the UploadId', where: 's3', cmd: 's3api create-multipart-upload --bucket blobs --key demo/big.bin' },
          { do: '3. Upload each part (repeat for part-ab → 2, part-ac → 3); save each ETag', where: 's3', cmd: 's3api upload-part --bucket blobs --key demo/big.bin --upload-id <UploadId> --part-number 1 --body /tmp/part-aa' },
          { do: '4. See the parts S3 is holding — this is the concept, visible', where: 's3', cmd: 's3api list-parts --bucket blobs --key demo/big.bin --upload-id <UploadId>' },
          { do: '5. Stitch them into one object', where: 's3', cmd: `s3api complete-multipart-upload --bucket blobs --key demo/big.bin --upload-id <UploadId> --multipart-upload '{"Parts":[{"ETag":"<etag1>","PartNumber":1},{"ETag":"<etag2>","PartNumber":2},{"ETag":"<etag3>","PartNumber":3}]}'` },
          { do: '6. One 12MB object, assembled from 3 parts', where: 's3', cmd: 'objects' },
          { do: 'Shortcut: aws cli auto-multiparts files >8MB', where: 's3', cmd: 's3 cp /tmp/big.bin s3://blobs/demo/auto.bin' },
          { do: 'CDN: download redirects instead of proxying', where: 'app', cmd: 'curl -s -i "localhost:8080/download/demo/big.bin" | head -8' },
        ],
        watch: ['After step 4 the object does NOT appear in objects yet — parts are staged invisibly until complete-multipart-upload. That staging is why interrupted uploads can resume per-part instead of restarting.'],
        fix: 'Nothing to fix — this is the destination. Abort an upload with s3api abort-multipart-upload to see cleanup.',
      },
    },
  },

  stream_proc: {
    title: 'Analytics Pipeline — Stream Processing',
    about: 'An event-analytics ingest (clicks, carts, purchases). Journey: synchronous Postgres writes that collapse, Kafka decoupling with partitions and consumer groups, then the two classic stream failures — duplicate delivery and consumer lag.',
    flow: 'client → app :8080 /ingest → Kafka (topic: events, 6 partitions) → consumers → Postgres (event_counts)',
    states: {
      state0_baseline: {
        name: 'Synchronous ingest',
        status: 'broken',
        whats: 'Every event is a blocking INSERT with a tiny pool of 5 connections. Concurrent ingest queues on the pool; p99 explodes. Analytics traffic is bursty by nature — sync writes cannot absorb bursts.',
        goal: 'Choke the sync path, then add Kafka from the Architecture tab.',
        try: [
          { do: 'Send one event', where: 'app', cmd: `curl -s -X POST localhost:8080/ingest -H 'Content-Type: application/json' -d '{"event_type":"purchase","user_id":"u42"}' | jq` },
          { do: 'Recent events + aggregates', where: 'app', cmd: 'curl -s localhost:8080/aggregates | jq' },
          { do: 'Pool of 5 under pressure — start Load first', where: 'postgres', cmd: "SELECT state, count(*) FROM pg_stat_activity GROUP BY state;" },
        ],
        watch: ['The Load tab shows produced events live. With sync writes, raise the slider and watch p99 hit hundreds of ms while only 5 connections do all the work.'],
        fix: 'Architecture tab → + Kafka to decouple producers from the database.',
      },
      state1_kafka: {
        name: 'Kafka decoupled',
        status: 'healthy',
        whats: 'Ingest now produces to the events topic (6 partitions) and returns in microseconds. Six consumers batch-write to Postgres. Lag (produced minus consumed) is the one number that tells you if the pipeline is keeping up.',
        goal: 'Read the pipeline end to end: topic → consumer group lag → rows in Postgres.',
        try: [
          { do: 'The topic and its 6 partitions', where: 'kafka', cmd: 'topics --describe --topic events' },
          { do: 'Per-partition lag — THE stream metric', where: 'kafka', cmd: 'groups --describe --all-groups' },
          { do: 'Watch raw events flow (Ctrl+C to stop)', where: 'kafka', cmd: 'consume --from-beginning --max-messages 5' },
          { do: 'Consumed events landing in Postgres', where: 'postgres', cmd: 'SELECT * FROM event_counts ORDER BY count DESC LIMIT 5;' },
        ],
        watch: ['Start Load, then click the Kafka node in the Architecture tab — partition view, consumer controls (scale, kill) live there. The Load tab shows produced vs consumed side by side.'],
        fix: 'Healthy. Break it on purpose: kill a consumer from the Kafka node controls and watch lag pile onto the survivors.',
      },
      state2_at_least_once: {
        name: 'At-least-once delivery',
        status: 'broken',
        whats: 'A consumer is rigged to crash after processing 500 messages but BEFORE committing its offset. Kafka redelivers everything since the last commit — those events get counted twice. At-least-once means duplicates are your problem.',
        goal: 'Catch the crash-replay cycle and measure the overcount.',
        try: [
          { do: 'Watch lag sawtooth as the consumer dies and rejoins', where: 'kafka', cmd: 'groups --describe --all-groups' },
          { do: 'Aggregates inflate past what was produced', where: 'app', cmd: 'curl -s localhost:8080/aggregates | jq' },
          { do: 'Compare against produced totals in the Load tab', where: 'app', cmd: 'curl -s localhost:8080/recent-events | jq ".[0:3]"' },
        ],
        watch: ['Load tab: consumed climbs faster than produced after each crash — replays. CURRENT-OFFSET in the kafka tab jumps backwards on rebalance.'],
        fix: 'Code Editor → make processing idempotent (upsert keyed on event id) so replays are harmless.',
      },
      state3_consumer_lag: {
        name: 'Consumer lag',
        status: 'broken',
        whats: 'One lonely consumer owns all 6 partitions and cannot drain as fast as producers fill them. Lag grows monotonically — every event waits longer than the one before. The pipeline is not down; it is falling behind, which is worse because nothing alarms.',
        goal: 'Watch lag run away, then scale consumers to drain it.',
        try: [
          { do: 'One consumer, six partitions — see the assignment', where: 'kafka', cmd: 'groups --describe --all-groups' },
          { do: 'Run it again 10s later — LAG only grows', where: 'kafka', cmd: 'groups --describe --all-groups' },
          { do: 'Rows still arriving, just ever later', where: 'postgres', cmd: 'SELECT sum(count) FROM event_counts;' },
        ],
        watch: ['Top bar shows lag live. Architecture tab → click the Kafka node → scale consumers up — watch partition assignment rebalance and lag drain to ~0.'],
        fix: 'Scale the consumer group from the Kafka node controls. Match consumer count to partition count.',
      },
    },
  },

  search: {
    title: 'Job Board — Search',
    about: 'A job board with full-text search. Journey: Postgres ILIKE table scans that fall over, an Elasticsearch inverted index with BM25 relevance, then the catch — index refresh lag makes fresh documents invisible.',
    flow: 'client → app :8080 /search → Elasticsearch (index: jobs) + Postgres (source of truth)',
    states: {
      state0_baseline: {
        name: 'Postgres ILIKE',
        status: 'broken',
        whats: "Search is WHERE title ILIKE '%engineer%'. The leading wildcard defeats any btree index → full table scan per query, on a 10-connection pool. Concurrent searches exhaust the pool instantly.",
        goal: 'Prove the scan, then add Elasticsearch from the Architecture tab.',
        try: [
          { do: 'Search — note took_ms and backend', where: 'app', cmd: `curl -s 'localhost:8080/search?q=engineer' | jq '{count, backend, query_ms}'` },
          { do: 'The smoking gun: Seq Scan', where: 'postgres', cmd: "EXPLAIN ANALYZE SELECT * FROM jobs WHERE title ILIKE '%engineer%';" },
          { do: 'Post a job — writes are fine, reads are the problem', where: 'app', cmd: `curl -s -X POST localhost:8080/jobs -H 'Content-Type: application/json' -d '{"title":"Staff Engineer","company":"Acme","location":"Remote"}' | jq` },
        ],
        watch: ['EXPLAIN shows Seq Scan, never Index Scan — that is why an ordinary index cannot save you. Under Load, the db gauge pins at 10.'],
        fix: 'Architecture tab → + Elasticsearch. An inverted index maps term → documents, built for exactly this.',
      },
      state1_inverted_index: {
        name: 'Inverted index + relevance',
        status: 'healthy',
        whats: 'Search now hits an Elasticsearch inverted index with BM25 relevance scoring — milliseconds instead of table scans. Postgres remains the write path and source of truth; new jobs are dual-written to both.',
        goal: 'Compare the same query on both backends, then poke the index itself.',
        try: [
          { do: 'Same search, new backend — compare took_ms', where: 'app', cmd: `curl -s 'localhost:8080/search?q=engineer' | jq '{count, backend, query_ms}'` },
          { do: 'The index and its shards', where: 'elasticsearch', cmd: 'indices' },
          { do: 'Query ES directly — note _score ordering (BM25)', where: 'elasticsearch', cmd: 'search engineer' },
          { do: 'Document count', where: 'elasticsearch', cmd: 'count' },
        ],
        watch: ['took_ms drops from hundreds to single digits versus state 0. In search results, _score ranks matches — relevance, not just matching.'],
        fix: 'Healthy. The hidden cost arrives in the next state: refresh lag.',
      },
      state2_index_refresh_lag: {
        name: 'Index refresh lag',
        status: 'broken',
        whats: 'The index refresh interval was set to 60s. New documents are written to ES but live in an in-memory buffer until the next refresh — indexed yet invisible. Users post a job, search for it, find nothing for up to a minute.',
        goal: 'Make a document vanish, then force it visible. Best hands-on in the app.',
        try: [
          { do: '1. Post a uniquely named job', where: 'app', cmd: `curl -s -X POST localhost:8080/jobs -H 'Content-Type: application/json' -d '{"title":"Unicorn Wrangler","company":"MagicCorp"}' | jq -c '{status, note}'` },
          { do: '2. Search immediately — it is NOT there', where: 'app', cmd: `curl -s 'localhost:8080/search?q=unicorn' | jq '{count, query_ms}'` },
          { do: '3. Force a refresh', where: 'app', cmd: 'curl -s -X POST localhost:8080/control/force-refresh | jq' },
          { do: '4. Search again — now it exists', where: 'app', cmd: `curl -s 'localhost:8080/search?q=unicorn' | jq '.results[0].title'` },
          { do: 'See the refresh setting itself', where: 'elasticsearch', cmd: 'es /jobs/_settings?pretty' },
        ],
        watch: ['Steps 1→2→3→4 are the whole concept in 20 seconds: durable-but-invisible until refresh. Postgres has the row the entire time (source of truth vs index).'],
        fix: `Tune it: curl -s -X POST localhost:8080/control/refresh-interval -H 'Content-Type: application/json' -d '{"interval":"1s"}' — then redo steps 1-2 and the job appears within a second.`,
      },
    },
  },

  consistency: {
    title: 'Bank Transfer — Consistency',
    about: 'Ten accounts, $10,000 each — system total must always be $100,000 and no account may overdraft. Journey: naive unlocked UPDATEs that double-spend under concurrency, two-phase commit that fixes correctness but serializes on locks, then sagas with compensating transactions.',
    flow: 'client → app :8080 /transfer → Postgres (accounts, two UPDATEs per transfer)',
    states: {
      state0_baseline: {
        name: 'No transaction',
        status: 'broken',
        whats: 'A transfer is: SELECT balance (no lock) → check funds → UPDATE debit → 15ms gap → UPDATE credit, each auto-committed. Two races hide here: concurrent transfers ALL pass the same balance check before any debit lands (overdraft = double-spend), and anyone summing balances inside the 15ms gap sees money missing.',
        goal: 'Double-spend with your own hands: make several transfers pass a check that only one should survive.',
        try: [
          { do: 'How much does account_A actually have?', where: 'app', cmd: 'curl -s localhost:8080/accounts/account_A | jq' },
          { do: 'Fire 10 concurrent transfers that EACH need almost the full balance — only one should clear', where: 'app', cmd: `for i in $(seq 1 10); do curl -s -o /dev/null -X POST localhost:8080/transfer -H 'Content-Type: application/json' -d '{"from_account":"account_A","to_account":"account_B","amount":8000}' & done; wait` },
          { do: 'Negative balance = the double-spend, in writing', where: 'app', cmd: 'curl -s localhost:8080/accounts/account_A | jq' },
          { do: 'Catch the transient gap: poll total while Load runs (Ctrl+C to stop)', where: 'app', cmd: 'while true; do curl -s localhost:8080/total-balance | jq -c "{total_balance, gap, consistent}"; sleep 1; done' },
          { do: 'Ground truth in the ledger', where: 'postgres', cmd: 'SELECT id, balance FROM accounts ORDER BY id;' },
        ],
        watch: ['Several of the 10 transfers succeed even though account_A could only afford one — the balance goes deeply negative. Every one of them read the same balance before any debit committed. That read-check-write gap is the entire bug.'],
        fix: 'Atomicity. The 2PC state wraps both UPDATEs in PREPARE TRANSACTION / COMMIT PREPARED.',
      },
      state1_two_phase_commit: {
        name: 'Two-phase commit',
        status: 'tradeoff',
        whats: 'Transfers now use PREPARE TRANSACTION then COMMIT PREPARED — atomic, the invariant holds. The cost: row locks are held across both phases, and concurrent transfers between the same hot accounts serialize on those locks. Correct, but throughput pays.',
        goal: 'Re-run the exact double-spend attack from state 0 and watch it bounce off the locks.',
        try: [
          { do: 'The state-0 attack again: 10 concurrent near-full transfers — now only ONE can clear', where: 'app', cmd: `for i in $(seq 1 10); do curl -s -X POST localhost:8080/transfer -H 'Content-Type: application/json' -d '{"from_account":"account_C","to_account":"account_D","amount":8000}' | jq -c '{status}' & done; wait; curl -s localhost:8080/accounts/account_C | jq` },
          { do: 'In-flight prepared transactions (run during Load)', where: 'postgres', cmd: 'SELECT gid, prepared FROM pg_prepared_xacts;' },
          { do: 'Who is waiting on whom', where: 'postgres', cmd: 'SELECT count(*) FROM pg_locks WHERE NOT granted;' },
        ],
        watch: ['No overdraft this time: locks force the transfers to queue, the first drains the account, the rest fail their balance check. The price: run Load and p99 climbs from lock serialization on the hot accounts — correctness traded for latency.'],
        fix: 'Sagas (next state) drop the global lock and accept temporary inconsistency with compensation.',
      },
      state2_saga_pattern: {
        name: 'Saga with compensation',
        status: 'tradeoff',
        whats: 'Each transfer is two local transactions: commit the debit, then commit the credit. 15% of credits are rigged to fail — a compensating transaction reverses the debit. Between debit and compensation the total is temporarily wrong, by design.',
        goal: 'Watch compensations fire and catch the temporary inconsistency window.',
        try: [
          { do: 'Run transfers until some fail (15% will)', where: 'app', cmd: `for i in $(seq 1 20); do curl -s -X POST localhost:8080/transfer -H 'Content-Type: application/json' -d '{"from_account":"account_C","to_account":"account_D","amount":25}' | jq -c '{status}'; done` },
          { do: 'Saga events: debits, credits, compensations', where: 'app', cmd: 'curl -s localhost:8080/recent-events | jq ".[0:6]"' },
          { do: 'Compensation counters', where: 'app', cmd: 'curl -s localhost:8080/stats | jq' },
          { do: 'Poll total during Load — catch it mid-saga', where: 'app', cmd: 'while true; do curl -s localhost:8080/total-balance | jq -c; sleep 1; done' },
        ],
        watch: ['The polling loop occasionally shows ≠100000, then snaps back — that flicker IS eventual consistency with compensation. Logs print SAGA COMPENSATED lines.'],
        fix: 'Add idempotency keys in the Code Editor so retried sagas never apply a step twice.',
      },
    },
  },
}

export const GUIDE_FALLBACK = {
  title: 'SystemCraft Scenario',
  about: 'A real distributed system, booted broken on purpose. Diagnose the failure with the terminals and metrics, fix it via the Architecture or Code panels, and verify the fix in real time.',
  flow: 'client → app :8080 → datastores',
  states: {},
}

const STATE_FALLBACK = {
  name: 'Current state',
  status: 'tradeoff',
  whats: 'Use the metrics bar and the Live Console terminals to inspect what is happening right now.',
  goal: 'Diagnose the bottleneck, then apply the fix.',
  try: [
    { do: 'Check the app is alive', where: 'app', cmd: 'curl -s localhost:8080/health | jq' },
  ],
  watch: ['Start Load and watch p99 / err / db in the top bar.'],
  fix: 'Discuss with the Socratic Tutor if you are stuck.',
}

export function getGuide(scenario, state) {
  const g = GUIDES[scenario] || GUIDE_FALLBACK
  const s = g.states[state] || STATE_FALLBACK
  return { ...g, state: s, stateKey: state }
}
