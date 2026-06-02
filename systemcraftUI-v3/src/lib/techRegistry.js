/**
 * Per-tech registry — single source of truth for how each datastore renders in
 * the architecture diagram. Adding a new tech to a scenario = add ONE entry
 * here (defaults + a state formatter). No edits to DiagramPanel's node loops.
 *
 * Each entry:
 *   name, port, meta   → static node labels (DATASORE_DEFAULTS)
 *   role               → 'queue' | 'cache' | 'store' (fallback when the manifest
 *                        topology.roles map doesn't specify one)
 *   state(metrics)     → { state, status } shown as the node's live metric line.
 *                        status ∈ 'ok' | 'warn' | 'crit' | 'pending'.
 *                        Omit to show a plain "running" node.
 */

function pctStatus(used, max, warn = 0.6, crit = 0.9) {
  if (used == null) return 'ok'
  const pct = used / max
  if (pct >= crit) return 'crit'
  if (pct >= warn) return 'warn'
  return 'ok'
}

export const TECH = {
  postgres: {
    name: 'Postgres', port: ':5432', meta: ['primary', '10M rows'], role: 'store',
    state: (m) => {
      const active = m.db_pool_used ?? m.db_connections_active
      const max = m.db_pool_size ?? 100
      return {
        state: active != null ? `${active}/${max} conn` : `0/${max} conn`,
        status: pctStatus(active, max),
      }
    },
  },

  redis: {
    name: 'Redis', port: ':6379', meta: ['cache', '64MB'], role: 'cache',
    state: (m) => {
      const hr = m.redis_hit_ratio
      return {
        state: hr != null ? `${hr}% hit` : 'running',
        status: hr != null ? (hr >= 80 ? 'ok' : 'warn') : 'ok',
      }
    },
  },

  kafka: {
    name: 'Kafka', port: ':9092', meta: ['broker', '3 partitions'], role: 'queue',
    state: (m) => {
      const rate = m.produce_rate ?? m.consume_rate
      const lag = m.kafka_consumer_lag
      if (rate != null && rate > 0) return { state: `${Math.round(rate)} msg/s`, status: 'ok' }
      if (lag != null) return { state: `lag ${lag}`, status: lag > 1000 ? 'crit' : lag > 100 ? 'warn' : 'ok' }
      return { state: 'running', status: 'ok' }
    },
  },

  cassandra: {
    name: 'Cassandra', port: ':9042', meta: ['LSM', 'write-opt'], role: 'store',
  },

  elasticsearch: {
    name: 'Elasticsearch', port: ':9200', meta: ['search', '1 shard'], role: 'store',
  },

  s3: {
    name: 'S3 (LocalStack)', port: ':4566', meta: ['object store', 'local'], role: 'store',
  },
}

/** Static defaults map (name/port/meta) — drop-in for the old DATASORE_DEFAULTS. */
export const TECH_DEFAULTS = Object.fromEntries(
  Object.entries(TECH).map(([id, t]) => [id, { name: t.name, port: t.port, meta: t.meta }])
)

/** Live metric line for a datastore node. Falls back to a plain running node. */
export function techState(dsId, m) {
  const fn = TECH[dsId]?.state
  return fn ? fn(m) : { state: 'running', status: 'ok' }
}

/** Role fallback when manifest topology.roles doesn't specify one. */
export function techRole(dsId) {
  return TECH[dsId]?.role || 'store'
}
