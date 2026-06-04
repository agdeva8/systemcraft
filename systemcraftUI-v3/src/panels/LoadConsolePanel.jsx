import { useState, useCallback, useEffect, useContext } from 'react'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { fetchEvents, fetchAggregates } from '../lib/api'

const MONO = { fontFamily: '"JetBrains Mono", monospace' }

function InspectorSection({ title, children }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6, borderBottom: `1px solid ${C.line1}`, paddingBottom: 4 }}>{title}</div>
      {children}
    </div>
  )
}

function StatRow({ label, value, valueColor }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
      <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>{label}</span>
      <span style={{ fontSize: '0.6875rem', color: valueColor || C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{value}</span>
    </div>
  )
}

// Small colored badge/tag for event_type
function EventBadge({ type, style: extraStyle }) {
  const colorMap = {
    page_view: C.accent,
    view: C.accent,
    add_to_cart: C.warn,
    checkout: C.warn,
    purchase: C.ok,
    login: C.ink3,
    search: C.ink4,
  }
  const bgMap = {
    page_view: 'var(--accent-soft)',
    view: 'var(--accent-soft)',
    add_to_cart: 'var(--warn-soft)',
    checkout: 'var(--warn-soft)',
    purchase: 'var(--ok-soft)',
    login: 'var(--surface-3)',
    search: 'var(--surface-2)',
  }
  const color = colorMap[type] || C.ink3
  const bg = bgMap[type] || 'var(--surface-2)'
  return (
    <span style={{
      display: 'inline-block',
      fontSize: '0.4375rem',
      fontFamily: MONO.fontFamily,
      fontWeight: 600,
      textTransform: 'uppercase',
      letterSpacing: '0.06em',
      padding: '1px 5px',
      borderRadius: 3,
      color,
      background: bg,
      border: `1px solid ${color}22`,
      flexShrink: 0,
      ...extraStyle,
    }}>{type || '—'}</span>
  )
}

// Horizontal bar for aggregate counts
function AggBar({ count, maxCount, color }) {
  const pct = maxCount > 0 ? (count / maxCount) * 100 : 0
  return (
    <div style={{ flex: 1, marginLeft: 8, height: 10, background: 'var(--surface-2)', borderRadius: 2, overflow: 'hidden' }}>
      <div style={{
        width: `${pct}%`,
        height: '100%',
        background: color || C.accent,
        borderRadius: 2,
        transition: 'width 0.3s ease',
        opacity: 0.7,
      }} />
    </div>
  )
}

// Consistent color per event_type for aggregate rows
function eventTypeColor(type) {
  const map = {
    page_view: C.accent,
    view: C.accent,
    add_to_cart: C.warn,
    checkout: C.warn,
    purchase: C.ok,
    login: 'var(--surface-3)',
    search: C.ink3,
  }
  return map[type] || C.accent
}

export default function LoadConsolePanel() {
  const ctx = useContext(SessionCtx)
  const { metrics, trafficRunning, trafficStarting, stopTraffic, sessionId, scenario, runningComponents } = ctx
  const m = metrics || {}
  const traffic = m.traffic || {}
  const isStreamProc = scenario === 'stream_proc'
  const hasKafka = Array.isArray(runningComponents) && runningComponents.includes('kafka')
  const [stoppingPhase, setStoppingPhase] = useState(null) // null | "stopping" | "stopped"
  const [events, setEvents] = useState({ produced: [], consumed: [] })
  const [aggregates, setAggregates] = useState({ aggregates: [], total_events: 0, distinct_types: 0 })

  // Poll /api/session/{sessionId}/events and /aggregates every ~1.5s
  useEffect(() => {
    if (!sessionId) return
    let active = true
    const poll = async () => {
      const [evData, aggData] = await Promise.all([
        fetchEvents(sessionId),
        fetchAggregates(sessionId),
      ])
      if (active) {
        setEvents(evData)
        setAggregates(aggData)
      }
    }
    poll()
    const interval = setInterval(poll, 1500)
    return () => { active = false; clearInterval(interval) }
  }, [sessionId])

  // Determine effective running state
  const isRunning = Boolean(trafficRunning && traffic.running !== false)
  const isStarting = Boolean(trafficStarting)
  const isStopping = stoppingPhase === 'stopping'
  const isStopped = stoppingPhase === 'stopped'

  // Watch metrics.traffic.running to transition stopping -> stopped
  useEffect(() => {
    if (stoppingPhase === 'stopping' && traffic.running === false) {
      setStoppingPhase('stopped')
    }
  }, [stoppingPhase, traffic.running])

  // Reset stoppingPhase when traffic starts running again
  useEffect(() => {
    if (stoppingPhase && traffic.running === true) {
      setStoppingPhase(null)
    }
  }, [stoppingPhase, traffic.running])

  useEffect(() => {
    if (stoppingPhase && trafficRunning && traffic.running !== false) {
      setStoppingPhase(null)
    }
  }, [stoppingPhase, trafficRunning, traffic.running])

  const handleStop = useCallback(() => {
    if (isRunning) {
      setStoppingPhase('stopping')
      stopTraffic()
    }
  }, [isRunning, stopTraffic])

  // Derive the status pill
  let statusPill = null
  if (isStarting) {
    statusPill = { label: 'starting…', color: C.accent }
  } else if (isStopping) {
    statusPill = { label: 'stopping…', color: C.warn }
  } else if (isStopped) {
    statusPill = { label: 'stopped', color: C.ink3 }
  } else if (isRunning) {
    statusPill = { label: 'running', color: C.ok }
  } else {
    statusPill = { label: 'stopped', color: C.ink3 }
  }

  // Error rate color
  const errRate = m.error_rate
  let errColor = C.ok
  if (errRate != null) {
    if (errRate > 1.5) errColor = C.crit
    else if (errRate > 0.5) errColor = C.warn
  }

  // p99 color
  const p99 = m.latency_p99
  let p99Color = C.ink1
  if (p99 != null) {
    if (p99 > 400) p99Color = C.crit
    else if (p99 > 200) p99Color = C.warn
  }

  // Pipeline metrics
  const hasMessagesProduced = m.messages_produced != null
  const hasMessagesConsumed = m.messages_consumed != null
  const hasProduceRate = m.produce_rate != null
  const hasConsumeRate = m.consume_rate != null
  const hasPipelineData = hasMessagesProduced || hasMessagesConsumed || hasProduceRate || hasConsumeRate

  const backlog = (hasMessagesProduced && hasMessagesConsumed)
    ? m.messages_produced - m.messages_consumed
    : null

  // Backlog color: green if small/shrinking, amber if moderate, red if large
  let backlogColor = C.ok
  if (backlog !== null) {
    if (backlog > 5000) backlogColor = C.crit
    else if (backlog > 500) backlogColor = C.warn
  }

  // Partition / consumer counts
  const partitionCount = m.kafka_partition_count || 6
  const consumerCount = m.kafka_consumer_count || 6
  const consumerLag = m.kafka_consumer_lag

  // k6 output tail
  const outputLines = traffic.output?.length ? traffic.output.slice(-10) : []

  // Aggregate bar max
  const aggMaxCount = aggregates.aggregates.length > 0
    ? Math.max(...aggregates.aggregates.map(a => a.count))
    : 1

  return (
    <div className="h-full overflow-auto" style={{ background: C.bg0, padding: '12px 14px' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', display: 'inline-block', background: statusPill.color, flexShrink: 0 }} />
          <span style={{ fontSize: '0.6875rem', color: C.ink1, ...MONO, fontWeight: 600 }}>k6 load: {statusPill.label}</span>
        </div>
        <button
          onClick={handleStop}
          disabled={!isRunning}
          style={{
            fontFamily: MONO.fontFamily,
            fontSize: '0.625rem',
            fontWeight: 600,
            padding: '4px 12px',
            borderRadius: 4,
            border: `1px solid ${isRunning ? C.crit : C.line1}`,
            background: isRunning ? 'var(--crit-soft)' : 'var(--surface-2)',
            color: isRunning ? C.crit : C.ink4,
            cursor: isRunning ? 'pointer' : 'default',
            opacity: isRunning ? 1 : 0.45,
            transition: 'background 0.12s, color 0.12s',
          }}
          onMouseEnter={e => {
            if (!isRunning) return
            e.currentTarget.style.background = C.crit
            e.currentTarget.style.color = '#fff'
          }}
          onMouseLeave={e => {
            if (!isRunning) return
            e.currentTarget.style.background = 'var(--crit-soft)'
            e.currentTarget.style.color = C.crit
          }}
        >
          {isStopping ? 'stopping…' : isStopped ? 'stopped' : 'Stop load'}
        </button>
      </div>

      {/* Pipeline legend (compact one-liner) -- only for stream_proc or when kafka is active */}
      {(isStreamProc || hasKafka) && (
      <div style={{
        fontSize: '0.5rem',
        color: C.ink4,
        ...MONO,
        lineHeight: 1.5,
        marginBottom: 14,
        padding: '5px 8px',
        background: 'var(--surface-2)',
        borderRadius: 4,
        border: `1px solid ${C.line1}`,
      }}>
        k6 → App → Kafka (topic <span style={{ color: C.ink2, fontWeight: 600 }}>events</span>, {partitionCount} partitions) → {consumerCount} consumer workers → Postgres
      </div>
      )}

      {/* Traffic in */}
      <InspectorSection title="Traffic in">
        <StatRow label="virtual users" value={traffic.display_vus ?? 0} />
        <StatRow label="estimated RPS" value={traffic.estimated_rps ?? 0} />
        <StatRow label="actual req/s" value={m.rps != null ? m.rps : 'no traffic'} />
        <StatRow label="error rate" value={errRate != null ? `${errRate}%` : '0%'} valueColor={errRate != null ? errColor : C.ok} />
        <StatRow label="p99 latency" value={p99 != null ? `${p99}ms` : 'no data'} valueColor={p99Color} />
      </InspectorSection>

      {/* Pipeline */}
      {hasPipelineData && (
        <InspectorSection title="Pipeline">
          <div style={{ fontSize: '0.4375rem', color: C.ink4, ...MONO, marginBottom: 6, lineHeight: 1.4 }}>
            backlog = produced − consumed waiting in Kafka; drains as consumers catch up
          </div>
          {hasMessagesProduced && <StatRow label="events produced" value={m.messages_produced} />}
          {hasMessagesConsumed && <StatRow label="events consumed" value={m.messages_consumed} />}
          {backlog !== null && (
            <StatRow
              label="kafka backlog"
              value={backlog}
              valueColor={backlogColor}
            />
          )}
          {hasProduceRate && <StatRow label="produce rate/s" value={m.produce_rate} />}
          {hasConsumeRate && <StatRow label="consume rate/s" value={m.consume_rate} />}
        </InspectorSection>
      )}

      {/* Postgres aggregate — the payoff */}
      <InspectorSection title="Postgres aggregate — analytics result">
        {aggregates.aggregates.length > 0 ? (
          <>
            <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginBottom: 6 }}>
              {aggregates.total_events} events · {aggregates.distinct_types} distinct types
            </div>
            <div style={{ maxHeight: 200, overflowY: 'auto' }}>
              {aggregates.aggregates.map((row, i) => {
                const barColor = eventTypeColor(row.event_type)
                return (
                  <div key={i} style={{
                    display: 'flex',
                    alignItems: 'center',
                    marginBottom: 4,
                    gap: 6,
                  }}>
                    <EventBadge type={row.event_type} style={{ minWidth: 60, textAlign: 'center' }} />
                    <AggBar count={row.count} maxCount={aggMaxCount} color={barColor} />
                    <span style={{ fontSize: '0.5625rem', color: C.ink1, ...MONO, fontWeight: 600, minWidth: 36, textAlign: 'right' }}>{row.count}</span>
                  </div>
                )
              })}
            </div>
          </>
        ) : (
          <div style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, fontStyle: 'italic' }}>
            no aggregates yet — start load; the consumer writes counts here
          </div>
        )}
      </InspectorSection>

      {/* Producing to Kafka (recent) */}
      {events.produced.length > 0 && (
        <InspectorSection title="Producing to Kafka (recent)">
          <div style={{ maxHeight: 150, overflowY: 'auto', background: C.bg0, borderRadius: 4, padding: '4px 6px', border: `1px solid ${C.line1}` }}>
            {events.produced.slice(0, 10).map((ev, i) => (
              <div key={i} style={{ fontSize: '0.5rem', ...MONO, lineHeight: 1.6, display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
                <EventBadge type={ev.event_type} />
                <span style={{ color: C.ink2 }}>{(ev.user_id || ev.visitor || '—').slice(0, 20)}</span>
                <span style={{ color: C.ink4 }}>{(ev.page || '—').slice(0, 24)}</span>
                <span style={{ color: C.ink4, opacity: 0.6 }}>{ev.category ? ev.category.slice(0, 14) : ''}</span>
              </div>
            ))}
          </div>
        </InspectorSection>
      )}

      {/* Consumer workers */}
      {hasPipelineData && (
        <InspectorSection title="Consumer workers">
          <div style={{ fontSize: '0.4375rem', color: C.ink4, ...MONO, marginBottom: 4, lineHeight: 1.4 }}>
            {consumerCount} workers draining {partitionCount} partitions — each worker pulls a partition and batch-writes to Postgres
          </div>
          {consumerLag != null && (
            <StatRow
              label="consumer lag"
              value={consumerLag}
              valueColor={consumerLag > 5000 ? C.crit : consumerLag > 500 ? C.warn : C.ok}
            />
          )}
          {hasConsumeRate && <StatRow label="consume rate/s" value={m.consume_rate} />}
          {events.consumed.length > 0 && (
            <div style={{ maxHeight: 100, overflowY: 'auto', background: C.bg0, borderRadius: 4, padding: '4px 6px', border: `1px solid ${C.line1}`, marginTop: 6 }}>
              {events.consumed.slice(0, 6).map((ev, i) => (
                <div key={i} style={{ fontSize: '0.5rem', color: C.ink3, ...MONO, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <EventBadge type={ev.event_type} style={{ marginRight: 4 }} />
                  <span style={{ color: C.ink4 }}>{ev.user_id || ev.visitor || '—'}</span>
                </div>
              ))}
            </div>
          )}
        </InspectorSection>
      )}

      {/* k6 output tail */}
      {outputLines.length > 0 && (
        <InspectorSection title="k6 output">
          <div style={{ maxHeight: 120, overflowY: 'auto', background: C.bg0, borderRadius: 4, padding: '4px 6px', border: `1px solid ${C.line1}` }}>
            {outputLines.map((line, i) => (
              <div key={i} style={{ fontSize: '0.5rem', color: C.ink3, ...MONO, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {line}
              </div>
            ))}
          </div>
        </InspectorSection>
      )}

      {/* log path */}
      {traffic.log_path && (
        <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginTop: 4 }}>
          log: {traffic.log_path}
        </div>
      )}
    </div>
  )
}
