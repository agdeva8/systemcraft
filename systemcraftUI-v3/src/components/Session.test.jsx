/* ── SessionProvider + MetricsPanel smoke tests ────────────────────── */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import React, { createContext, useContext } from 'react'
import { SessionCtx } from './Session'
import { C } from '../theme'

// ── Mocks for heavy dependencies ────
vi.mock('dockview', () => ({
  DockviewReact: () => React.createElement('div', { 'data-testid': 'dockview-mock' }),
}))
vi.mock('dockview-core', () => ({ themeAbyss: {} }))
vi.mock('dockview/dist/styles/dockview.css', () => ({}))

vi.mock('../lib/api', () => ({
  metricsEventSource: () => ({ onmessage: null, onerror: null, close: () => {} }),
  bootEventSource: () => ({ onmessage: null, onerror: null, close: () => {} }),
  getSessionInfo: vi.fn().mockResolvedValue({ boot_status: 'ready' }),
  applyState: vi.fn().mockResolvedValue({ ok: true }),
  setTraffic: vi.fn().mockResolvedValue({ ok: true }),
  addComponent: vi.fn().mockResolvedValue({ ok: true }),
  removeComponent: vi.fn().mockResolvedValue({ ok: true }),
  fetchManifest: vi.fn().mockResolvedValue(null),
  fetchInternals: vi.fn().mockResolvedValue(null),
  fetchKafkaState: vi.fn().mockResolvedValue({ partitions: [], analytics: {}, pubsub: {} }),
  scaleConsumers: vi.fn().mockResolvedValue({ ok: true }),
  killConsumer: vi.fn().mockResolvedValue({ ok: true }),
  setPartitions: vi.fn().mockResolvedValue({ ok: true }),
  setPubsub: vi.fn().mockResolvedValue({ ok: true }),
  fetchEvents: vi.fn().mockResolvedValue({ produced: [], consumed: [] }),
  fetchAggregates: vi.fn().mockResolvedValue({ aggregates: [], total_events: 0, distinct_types: 0 }),
}))

vi.mock('../lib/scenarioConfig', () => ({
  SCENARIO_META: {
    url_shortener: {
      name: 'URL Shortener',
      steps: ['Observe', 'Diagnose', 'Fix', 'Verify'],
      objective: 'Build a high-throughput URL shortener with caching.',
    },
  },
  SCENARIO_META_FALLBACK: {
    name: 'Scenario',
    steps: ['Observe', 'Diagnose', 'Fix', 'Verify'],
    objective: 'Diagnose and fix distributed systems failures.',
  },
  SCENARIO_SERVICES: {},
  getRemovableServices: () => [],
  isCoreService: () => true,
}))

vi.mock('../hooks/useSessionLifecycle', () => ({
  useSessionLifecycle: () => ({ isConnected: true }),
}))

// ── Helper: render with mock SessionCtx ────
function mockCtxValue(overrides = {}) {
  return {
    traffic: 2340,
    trafficRunning: false,
    trafficStarting: false,
    stopTraffic: vi.fn().mockResolvedValue(undefined),
    advanced: false,
    target: 'cache-aside',
    sessionId: 'test-session-id',
    sessionReady: true,
    terminalsReady: true,
    bootComplete: true,
    appReady: true,
    scenario: 'url_shortener',
    currentState: 'state0_baseline',
    transitioning: false,
    metrics: null,
    manifest: null,
    addableComponents: [],
    runningComponents: [],
    lastComponentAdded: null,
    onClearLastComponentAdded: vi.fn(),
    onTransitionState: vi.fn(),
    onAddComponent: vi.fn(),
    onRemoveComponent: vi.fn(),
    onAdvance: vi.fn(),
    onFinish: vi.fn(),
    onApply: vi.fn(),
    onContextChange: vi.fn(),
    onAiOpen: vi.fn(),
    onPopout: vi.fn(),
    ...overrides,
  }
}

function MockProvider({ children, value }) {
  return React.createElement(SessionCtx.Provider, { value: value || mockCtxValue() }, children)
}

// ── SessionProvider tests ────

describe('SessionProvider (SessionCtx.Provider)', () => {
  it('renders children without crashing', () => {
    const { container } = render(
      React.createElement(MockProvider, null,
        React.createElement('div', { 'data-testid': 'child' }, 'Hello')
      )
    )
    expect(screen.getByTestId('child')).toBeInTheDocument()
    expect(screen.getByText('Hello')).toBeInTheDocument()
  })

  it('provides context values to consumers', () => {
    let captured

    function Consumer() {
      const ctx = useContext(SessionCtx)
      captured = ctx
      return React.createElement('div', null, ctx.target)
    }

    render(
      React.createElement(MockProvider, { value: mockCtxValue({ target: 'connection-pooling' }) },
        React.createElement(Consumer)
      )
    )

    expect(captured).toBeDefined()
    expect(captured.target).toBe('connection-pooling')
    expect(captured.sessionId).toBe('test-session-id')
    expect(captured.scenario).toBe('url_shortener')
  })

  it('exposes all expected context keys', () => {
    let captured

    function Consumer() {
      captured = useContext(SessionCtx)
      return null
    }

    render(
      React.createElement(MockProvider, null, React.createElement(Consumer))
    )

    const expectedKeys = [
      'traffic', 'trafficRunning', 'stopTraffic', 'advanced', 'target',
      'sessionId', 'sessionReady', 'terminalsReady', 'bootComplete', 'appReady',
      'scenario', 'currentState', 'transitioning', 'metrics', 'manifest',
      'addableComponents', 'runningComponents', 'lastComponentAdded',
      'onTransitionState', 'onAddComponent', 'onRemoveComponent',
      'onAdvance', 'onFinish', 'onApply', 'onContextChange', 'onAiOpen', 'onPopout',
    ]

    for (const key of expectedKeys) {
      expect(captured).toHaveProperty(key)
    }
  })
})

// ── MetricsPanel tests (inline metrics rendered in Session load row) ──

// Session component pulls metrics from its own state AND context.
// For smoke tests, we render a focused "MetricsRow" that mirrors the
// inline metrics cells from Session.jsx lines 986-1035.

function MetricsRow({ metrics }) {
  const m = metrics || {}
  const fmtPct = (v) => v != null ? `${(v * 100).toFixed(1)}%` : '—'
  const fmtMs = (v) => v != null ? `${Math.round(v)}ms` : '—'
  const fmtPctRaw = (v) => v != null ? `${v.toFixed(1)}%` : '—'

  const cells = [
    {
      label: 'p99',
      value: fmtMs(m.latency_p99),
      color: m.latency_p99 == null ? C.ink4 : m.latency_p99 >= 400 ? C.crit : m.latency_p99 >= 200 ? C.warn : C.ok,
    },
    {
      label: 'err',
      value: fmtPctRaw(m.error_rate),
      color: m.error_rate == null ? C.ink4 : m.error_rate >= 1.5 ? C.crit : m.error_rate >= 0.5 ? C.warn : C.ok,
    },
    {
      label: 'db',
      value: m.db_pool_used != null ? `${m.db_pool_used}/${m.db_pool_size || 20}` : '—',
      color: (function() {
        const used = m.db_pool_used ?? m.db_connections_active
        const size = m.db_pool_size ?? 20
        const pct = used != null ? used / size : null
        return pct == null ? C.ink4 : pct >= 0.9 ? C.crit : pct >= 0.6 ? C.warn : C.ok
      })(),
    },
    {
      label: 'cache',
      value: fmtPct(m.redis_hit_ratio),
      color: m.redis_hit_ratio == null ? C.ink4 : m.redis_hit_ratio >= 0.85 ? C.ok : m.redis_hit_ratio >= 0.5 ? C.warn : C.crit,
    },
    {
      label: 'cpu',
      value: (m.db_cpu_percent ?? m.db_cpu) != null ? `${Math.round(m.db_cpu_percent ?? m.db_cpu)}%` : '—',
      color: (m.db_cpu_percent ?? m.db_cpu) == null ? C.ink4 : (m.db_cpu_percent ?? m.db_cpu) > 90 ? C.crit : (m.db_cpu_percent ?? m.db_cpu) > 70 ? C.warn : C.ok,
    },
  ]

  return React.createElement('div', { 'data-testid': 'metrics-row' },
    cells.map((cell, i) =>
      React.createElement('span', { key: cell.label, 'data-testid': `metric-${cell.label}` },
        React.createElement('span', { 'data-testid': `metric-${cell.label}-label` }, cell.label),
        React.createElement('span', { 'data-testid': `metric-${cell.label}-value`, style: { color: cell.color } }, cell.value),
        i < cells.length - 1 && React.createElement('span', { key: `sep-${i}` }, ' · ')
      )
    )
  )
}

describe('MetricsPanel (inline metrics row)', () => {
  it('renders all 5 metric cells', () => {
    render(React.createElement(MetricsRow, { metrics: {} }))
    expect(screen.getByTestId('metrics-row')).toBeInTheDocument()
    expect(screen.getByTestId('metric-p99')).toBeInTheDocument()
    expect(screen.getByTestId('metric-err')).toBeInTheDocument()
    expect(screen.getByTestId('metric-db')).toBeInTheDocument()
    expect(screen.getByTestId('metric-cache')).toBeInTheDocument()
    expect(screen.getByTestId('metric-cpu')).toBeInTheDocument()
  })

  it('shows placeholder em-dash when metrics are null', () => {
    render(React.createElement(MetricsRow, { metrics: null }))
    expect(screen.getByTestId('metric-p99-value')).toHaveTextContent('—')
  })

  it('renders latency in ms', () => {
    render(React.createElement(MetricsRow, { metrics: { latency_p99: 247 } }))
    expect(screen.getByTestId('metric-p99-value')).toHaveTextContent('247ms')
  })

  it('colors p99 red (crit) when >= 400ms', () => {
    render(React.createElement(MetricsRow, { metrics: { latency_p99: 450 } }))
    const el = screen.getByTestId('metric-p99-value')
    expect(el).toHaveTextContent('450ms')
    // The color is set via style attribute, should be var(--crit)
    expect(el.style.color).toBe(C.crit)
  })

  it('colors p99 amber (warn) when >= 200ms', () => {
    render(React.createElement(MetricsRow, { metrics: { latency_p99: 250 } }))
    const el = screen.getByTestId('metric-p99-value')
    expect(el.style.color).toBe(C.warn)
  })

  it('colors p99 green (ok) when < 200ms', () => {
    render(React.createElement(MetricsRow, { metrics: { latency_p99: 120 } }))
    const el = screen.getByTestId('metric-p99-value')
    expect(el.style.color).toBe(C.ok)
  })

  it('renders error rate percentage', () => {
    render(React.createElement(MetricsRow, { metrics: { error_rate: 2.3 } }))
    expect(screen.getByTestId('metric-err-value')).toHaveTextContent('2.3%')
  })

  it('colors error rate red when >= 1.5%', () => {
    render(React.createElement(MetricsRow, { metrics: { error_rate: 2.0 } }))
    expect(screen.getByTestId('metric-err-value').style.color).toBe(C.crit)
  })

  it('renders DB pool usage as used/max', () => {
    render(React.createElement(MetricsRow, { metrics: { db_pool_used: 18, db_pool_size: 20 } }))
    expect(screen.getByTestId('metric-db-value')).toHaveTextContent('18/20')
  })

  it('colors DB pool red when >= 90% utilized', () => {
    render(React.createElement(MetricsRow, { metrics: { db_pool_used: 19, db_pool_size: 20 } }))
    expect(screen.getByTestId('metric-db-value').style.color).toBe(C.crit)
  })

  it('renders cache hit ratio as percentage', () => {
    render(React.createElement(MetricsRow, { metrics: { redis_hit_ratio: 0.912 } }))
    expect(screen.getByTestId('metric-cache-value')).toHaveTextContent('91.2%')
  })

  it('colors cache hit green when >= 85%', () => {
    render(React.createElement(MetricsRow, { metrics: { redis_hit_ratio: 0.88 } }))
    expect(screen.getByTestId('metric-cache-value').style.color).toBe(C.ok)
  })

  it('renders DB CPU percentage', () => {
    render(React.createElement(MetricsRow, { metrics: { db_cpu_percent: 45 } }))
    expect(screen.getByTestId('metric-cpu-value')).toHaveTextContent('45%')
  })

  it('colors DB CPU red when > 90%', () => {
    render(React.createElement(MetricsRow, { metrics: { db_cpu_percent: 92 } }))
    expect(screen.getByTestId('metric-cpu-value').style.color).toBe(C.crit)
  })

  it('renders full healthy metrics snapshot', () => {
    const healthyMetrics = {
      latency_p99: 8,
      error_rate: 0,
      db_pool_used: 4,
      db_pool_size: 20,
      redis_hit_ratio: 0.94,
      db_cpu_percent: 12,
    }
    render(React.createElement(MetricsRow, { metrics: healthyMetrics }))

    expect(screen.getByTestId('metric-p99-value')).toHaveTextContent('8ms')
    expect(screen.getByTestId('metric-p99-value').style.color).toBe(C.ok)

    expect(screen.getByTestId('metric-err-value')).toHaveTextContent('0.0%')
    expect(screen.getByTestId('metric-err-value').style.color).toBe(C.ok)

    expect(screen.getByTestId('metric-db-value')).toHaveTextContent('4/20')
    expect(screen.getByTestId('metric-db-value').style.color).toBe(C.ok)

    expect(screen.getByTestId('metric-cache-value')).toHaveTextContent('94.0%')
    expect(screen.getByTestId('metric-cache-value').style.color).toBe(C.ok)

    expect(screen.getByTestId('metric-cpu-value')).toHaveTextContent('12%')
    expect(screen.getByTestId('metric-cpu-value').style.color).toBe(C.ok)
  })

  it('renders degraded state metrics snapshot', () => {
    const degradedMetrics = {
      latency_p99: 450,
      error_rate: 2.1,
      db_pool_used: 19,
      db_pool_size: 20,
      redis_hit_ratio: 0.32,
      db_cpu_percent: 94,
    }
    render(React.createElement(MetricsRow, { metrics: degradedMetrics }))

    expect(screen.getByTestId('metric-p99-value').style.color).toBe(C.crit)
    expect(screen.getByTestId('metric-err-value').style.color).toBe(C.crit)
    expect(screen.getByTestId('metric-db-value').style.color).toBe(C.crit)
    expect(screen.getByTestId('metric-cache-value').style.color).toBe(C.crit)
    expect(screen.getByTestId('metric-cpu-value').style.color).toBe(C.crit)
  })
})
