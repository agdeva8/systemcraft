export const SCENARIO_SERVICES = {
  url_shortener: {
    core: ['client', 'app', 'postgres'],
    addable: [
      {
        id: 'redis',
        name: 'Redis',
        port: ':6379',
        meta: ['cache', '64MB'],
        addState: 'state1_cache',
        removeState: 'state0_baseline',
        presentIn: ['state1_cache', 'state2_thundering_herd', 'state3_hotkey'],
      },
    ],
  },

  write_scaling: {
    core: ['client', 'app', 'postgres'],
    addable: [
      {
        id: 'redis',
        name: 'Redis',
        port: ':6379',
        meta: ['queue', '64MB'],
        addState: 'state1_async_queue',
        removeState: 'state0_baseline',
        presentIn: ['state1_async_queue', 'state2_lsm_compaction'],
      },
      {
        id: 'cassandra',
        name: 'Cassandra',
        port: ':9042',
        meta: ['LSM', 'write-opt'],
        addState: 'state2_lsm_compaction',
        removeState: 'state1_async_queue',
        presentIn: ['state2_lsm_compaction'],
      },
    ],
  },

  fan_out: {
    core: ['client', 'app', 'postgres'],
    addable: [
      {
        id: 'redis',
        name: 'Redis',
        port: ':6379',
        meta: ['fan-out', '64MB'],
        addState: 'state1_fan_out_read',
        removeState: 'state0_baseline',
        presentIn: ['state1_fan_out_read', 'state2_write_amplification'],
      },
    ],
  },

  rate_limiting: {
    core: ['client', 'app', 'redis'],
    addable: [],
  },

  blob_store: {
    // s3 runs in every state — state transitions switch the upload mode
    // (direct → presigned → CDN), not the component set.
    core: ['client', 'app', 'postgres', 's3'],
    addable: [],
  },

  stream_proc: {
    core: ['client', 'app', 'postgres'],
    addable: [
      {
        id: 'kafka',
        name: 'Kafka',
        port: ':9092',
        meta: ['broker', '6 partitions'],
        addState: 'state1_kafka',
        removeState: 'state0_baseline',
        presentIn: ['state1_kafka', 'state2_at_least_once', 'state3_consumer_lag'],
      },
    ],
  },

  search: {
    core: ['client', 'app', 'postgres'],
    addable: [
      {
        id: 'elasticsearch',
        name: 'Elasticsearch',
        port: ':9200',
        meta: ['search', '1 shard'],
        addState: 'state1_inverted_index',
        removeState: 'state0_baseline',
        presentIn: ['state1_inverted_index', 'state2_index_refresh_lag'],
      },
    ],
  },

  consistency: {
    core: ['client', 'app', 'postgres'],
    addable: [],
  },
}

/* ── Per-scenario metadata (objective, steps, scorecard subline) ──── */
export const SCENARIO_META = {
  url_shortener: {
    objective: 'Diagnose connection pool exhaustion then add a Redis cache layer — cache hit ratio must exceed 85%.',
    steps: ['Baseline', 'Cache layer', 'Thundering herd', 'Hot key'],
    subline: "Cache layer won't save you when 80% of traffic is one URL.",
  },
  stream_proc: {
    objective: 'Diagnose synchronous DB-write pool exhaustion, then add Kafka to decouple writes — ingest p99 must drop below 50ms with consumer lag draining.',
    steps: ['Sync overload', 'Kafka decoupled', 'At-least-once', 'Consumer lag'],
    subline: 'Synchronous writes exhaust the pool — a queue decouples producers from consumers.',
  },
  write_scaling: {
    objective: 'Sync writes exhaust the DB pool — add a Redis queue to decouple the write path, then survive LSM compaction stalls.',
    steps: ['Sync writes', 'Async queue', 'LSM compaction'],
    subline: 'Writes cannot be cached away — they have to be decoupled.',
  },
  fan_out: {
    objective: 'Feel write amplification when posts fan out to every follower, then trade it against slow reads and stale caches.',
    steps: ['Fan-out write', 'Fan-out read', 'Hybrid + staleness'],
    subline: 'Precompute on write, compute on read, or cache and go stale — pick your poison.',
  },
  rate_limiting: {
    objective: 'Protect a slow backend: no limiter melts it, a token bucket bursts at window edges, a sliding window races without atomicity.',
    steps: ['No limiter', 'Token bucket', 'Sliding window'],
    subline: 'Rate limiting is easy until two gateways count the same request.',
  },
  blob_store: {
    objective: 'Stop proxying blob bytes through app memory — sign uploads with presigned URLs, then shield the origin with a CDN and master multipart upload.',
    steps: ['Direct upload', 'Presigned URLs', 'CDN + multipart'],
    subline: 'The app should broker metadata, never bytes.',
  },
  search: {
    objective: 'Replace ILIKE table scans with an Elasticsearch inverted index, then handle the refresh lag that makes new documents invisible.',
    steps: ['ILIKE scan', 'Inverted index', 'Refresh lag'],
    subline: 'Indexed is not the same as searchable.',
  },
  consistency: {
    objective: 'Keep the bank honest: unlocked UPDATEs let accounts double-spend, 2PC serializes on locks, sagas compensate.',
    steps: ['No transaction', '2PC', 'Saga'],
    subline: 'Atomicity, latency, availability — you only get to pick two.',
  },
}

export const SCENARIO_META_FALLBACK = {
  objective: 'Diagnose the failure, then add the missing component to fix it.',
  steps: ['Baseline', 'Fixed'],
  subline: 'Diagnose and resolve the root cause to restore system health.',
}

/* ── Per-scenario diagnostic answer chips shown in Socratic Tutor panel.
   Derived from concept_catalog.json concepts per scenario. ─────────── */
export const SCENARIO_CHIPS = {
  url_shortener: ['TTLs aligned', 'Cold cache stampede', 'Lock contention', 'Pool exhaustion'],
  stream_proc:   ['Partition imbalance', 'Offset not committed', 'Consumer rebalance', 'Backpressure'],
  write_scaling: ['Queue backlog', 'Write contention', 'Compaction spike', 'Load shedding'],
  fan_out:       ['Write amplification', 'Stale reads', 'Fan-out mismatch', 'Hot partition'],
  rate_limiting: ['Token starvation', 'Window boundary burst', 'Race condition', 'Distributed drift'],
  blob_store:    ['Pre-signed expiry', 'Part upload failure', 'Origin overwhelmed', 'Cache miss'],
  search:        ['Search not returning', 'Stale results', 'Relevance off', 'Shard skew'],
  consistency:   ['Double charge', 'Partial commit', 'Lock timeout', 'Compensation missing'],
}

export function getAnswerChips(scenario) {
  return SCENARIO_CHIPS[scenario] || SCENARIO_CHIPS.url_shortener
}

export function getAddableServices(scenario, currentState) {
  const cfg = SCENARIO_SERVICES[scenario]
  if (!cfg) return []
  return cfg.addable.filter(svc => !svc.presentIn.includes(currentState))
}

export function getRemovableServices(scenario, currentState) {
  const cfg = SCENARIO_SERVICES[scenario]
  if (!cfg) return []
  return cfg.addable.filter(svc => svc.presentIn.includes(currentState))
}

export function isCoreSevice(scenario, nodeId) {
  const cfg = SCENARIO_SERVICES[scenario]
  if (!cfg) return true
  return cfg.core.includes(nodeId)
}
