-- Pastebin schema for write_scaling scenario
-- Creates the pastes table with B-tree index on paste_id (primary key)

CREATE TABLE IF NOT EXISTS pastes (
    paste_id    VARCHAR(12) PRIMARY KEY,
    title       VARCHAR(255) NOT NULL DEFAULT 'Untitled',
    content     TEXT NOT NULL,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- Index on created_at for recent paste queries
CREATE INDEX IF NOT EXISTS idx_pastes_created_at ON pastes (created_at DESC);

-- Partial index for title search
CREATE INDEX IF NOT EXISTS idx_pastes_title ON pastes (title);

-- Insert seed data: some initial pastes so reads have data to serve
INSERT INTO pastes (paste_id, title, content, created_at) VALUES
    ('seed00000001', 'Welcome to Pastebin', 'This is a SystemCraft write_scaling demo. Write-heavy Pastebin app that demonstrates connection pool exhaustion, async queue decoupling, and LSM-tree compaction I/O spikes.', NOW() - INTERVAL '1 hour'),
    ('seed00000002', 'Distributed Systems Notes', 'Distributed systems are hard. They fail in ways you would never expect: network partitions, clock skew, process pauses, partial failures.', NOW() - INTERVAL '55 minutes'),
    ('seed00000003', 'PostgreSQL Connection Pooling', 'Connection pooling reduces the overhead of establishing new database connections. Each connection consumes memory on the database server. Too many connections cause exhaustion.', NOW() - INTERVAL '50 minutes'),
    ('seed00000004', 'Redis Queue Pattern', 'Redis lists can be used as a reliable message queue. LPUSH to enqueue, BRPOP to dequeue. This decouples write acceptance from persistence, keeping request latency low.', NOW() - INTERVAL '45 minutes'),
    ('seed00000005', 'LSM Tree Compaction', 'LSM trees optimize for writes by buffering in memory (memtable) and flushing sorted runs to disk (SSTables). Periodic compaction merges SSTables, causing I/O spikes.', NOW() - INTERVAL '40 minutes'),
    ('seed00000006', 'async/await in Python', 'async def functions return coroutines. Use await to suspend execution until the coroutine completes. FastAPI routes can be async for non-blocking I/O.', NOW() - INTERVAL '35 minutes'),
    ('seed00000007', 'Docker Compose Patterns', 'Docker Compose orchestrates multi-service applications. Each service runs in an isolated container. Networks, volumes, and dependencies are declaratively defined.', NOW() - INTERVAL '30 minutes'),
    ('seed00000008', 'Latency Percentiles', 'p99 latency is the value below which 99% of requests fall. It is more useful than average for detecting tail latency issues. A single slow request can dominate user experience.', NOW() - INTERVAL '25 minutes'),
    ('seed00000009', 'Connection Exhaustion', 'When all database connections are in use, new requests queue up waiting for a free connection. This causes latency spikes and eventually errors. The fix: queue writes or increase pool size.', NOW() - INTERVAL '20 minutes'),
    ('seed00000010', 'k6 Load Testing', 'k6 is a modern load testing tool. It uses JavaScript for test scripts and Go for execution. Constant arrival rate executors simulate realistic traffic patterns.', NOW() - INTERVAL '15 minutes')
ON CONFLICT (paste_id) DO NOTHING;
