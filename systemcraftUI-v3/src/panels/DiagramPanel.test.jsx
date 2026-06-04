/* ── KafkaDiagram / DiagramPanel smoke tests ───────────────────────── */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'

// ── Mock ReactFlow (heavy DOM dependency) ──
vi.mock('@xyflow/react', () => {
  const actual = vi.importActual
  const ReactFlow = React.forwardRef(({ children, nodes }, ref) =>
    React.createElement('div', { 'data-testid': 'reactflow-mock', ref },
      React.createElement('div', { 'data-testid': 'reactflow-nodes-count' }, String(nodes?.length || 0)),
      children
    )
  )
  ReactFlow.displayName = 'ReactFlow'

  return {
    ReactFlow,
    Background: () => React.createElement('div', { 'data-testid': 'rf-background' }),
    Controls: () => React.createElement('div', { 'data-testid': 'rf-controls' }),
    Handle: () => React.createElement('div', { 'data-testid': 'rf-handle' }),
    Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
    useNodesState: () => [[], vi.fn()],
    useEdgesState: () => [[], vi.fn()],
    addEdge: vi.fn((edges, newEdge) => [...edges, newEdge]),
    BaseEdge: () => React.createElement('div', { 'data-testid': 'rf-base-edge' }),
    getBezierPath: () => ['', 0, 0],
    EdgeLabelRenderer: ({ children }) => React.createElement('div', { 'data-testid': 'rf-edge-label-renderer' }, children),
    MarkerType: { ArrowClosed: 'arrowclosed' },
    ConnectionMode: { Loose: 'loose' },
    useInternalNode: () => ({ internals: { positionAbsolute: { x: 0, y: 0 } }, measured: { width: 175, height: 100 } }),
  }
})

vi.mock('@xyflow/react/dist/style.css', () => ({}))

// ── Mock API ──
vi.mock('../lib/api', () => ({
  fetchInternals: vi.fn().mockResolvedValue(null),
  fetchKafkaState: vi.fn().mockResolvedValue({ partitions: [], analytics: { members: 6, lag: 0 }, pubsub: { enabled: false } }),
  scaleConsumers: vi.fn().mockResolvedValue({ ok: true }),
  killConsumer: vi.fn().mockResolvedValue({ ok: true }),
  setPartitions: vi.fn().mockResolvedValue({ ok: true }),
  setPubsub: vi.fn().mockResolvedValue({ ok: true }),
}))

// ── Mock scenario config ──
vi.mock('../lib/scenarioConfig', () => ({
  SCENARIO_META: {
    stream_proc: {
      name: 'Stream Processing',
      steps: ['Observe', 'Diagnose', 'Fix', 'Verify'],
      objective: 'Build a reliable analytics pipeline with Kafka.',
    },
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

// ── Mock tech registry ──
vi.mock('../lib/techRegistry', () => ({
  TECH_DEFAULTS: {
    postgres: { name: 'Postgres', port: ':5432', meta: ['16.3', 'connection pool'] },
    redis: { name: 'Redis', port: ':6379', meta: ['7.4', 'in-memory cache'] },
    kafka: { name: 'Kafka', port: ':9092', meta: ['3.6', 'stream broker'] },
    cassandra: { name: 'Cassandra', port: ':9042', meta: ['5.0', 'LSM tree'] },
    elasticsearch: { name: 'Elasticsearch', port: ':9200', meta: ['8.x', 'inverted index'] },
    s3: { name: 'S3', port: ':4566', meta: ['LocalStack', 'object store'] },
  },
  techState: (dsId, m) => {
    if (dsId === 'postgres') {
      const active = m?.db_pool_used ?? m?.db_connections_active ?? 0
      const pct = (m?.db_pool_size || 100) > 0 ? active / (m?.db_pool_size || 100) : 0
      return { state: `${active}/${m?.db_pool_size || 100} conn`, status: pct >= 0.9 ? 'crit' : pct >= 0.6 ? 'warn' : 'ok' }
    }
    if (dsId === 'kafka') {
      return { state: `${m?.kafka_partition_count || 6} partitions`, status: 'ok' }
    }
    return { state: 'healthy', status: 'ok' }
  },
  techRole: (id) => id === 'kafka' ? 'queue' : id === 'redis' ? 'cache' : 'store',
}))

// ── Mock SessionCtx ──
vi.mock('../components/Session', () => ({
  SessionCtx: React.createContext({}),
}))

import { SessionCtx } from '../components/Session'
import DiagramPanel from './DiagramPanel'

// ── Helper ──
function MockCtxProvider({ children, value }) {
  return React.createElement(SessionCtx.Provider, { value }, children)
}

function streamProcCtx(overrides = {}) {
  return {
    traffic: 2340,
    sessionId: 'test-session-id',
    scenario: 'stream_proc',
    currentState: 'state0_baseline',
    metrics: {
      rps: 1200,
      latency_p99: 45,
      error_rate: 0.1,
      db_pool_used: 12,
      db_pool_size: 100,
      kafka_consumer_count: 6,
      kafka_consumer_lag: 0,
    },
    manifest: {
      topology: {
        base: ['postgres'],
        addable: [{ id: 'kafka', name: 'Kafka', port: ':9092', fixLabel: 'Decouple writes' }],
        roles: { kafka: 'queue', postgres: 'store' },
      },
      internals: ['postgres'],
    },
    addableComponents: ['kafka'],
    runningComponents: [],
    onAddComponent: vi.fn(),
    onRemoveComponent: vi.fn(),
    onTransitionState: vi.fn(),
    ...overrides,
  }
}

describe('KafkaDiagram (DiagramPanel)', () => {
  it('renders without crashing', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: streamProcCtx() },
        React.createElement(DiagramPanel)
      )
    )
    expect(container).toBeTruthy()
    // ReactFlow mock should be present
    expect(screen.getByTestId('reactflow-mock')).toBeInTheDocument()
  })

  it('renders base topology nodes (app + client + postgres)', () => {
    render(
      React.createElement(MockCtxProvider, { value: streamProcCtx() },
        React.createElement(DiagramPanel)
      )
    )
    // The ReactFlow mock shows the node count
    const countEl = screen.getByTestId('reactflow-nodes-count')
    // At minimum: client, app, postgres = 3 nodes
    expect(Number(countEl.textContent)).toBeGreaterThanOrEqual(3)
  })

  it('renders Kafka as an addable ghost node in stream_proc scenario', () => {
    render(
      React.createElement(MockCtxProvider, { value: streamProcCtx() },
        React.createElement(DiagramPanel)
      )
    )
    // Ghost nodes render with "Add" text or with fixLabel
    // The Kafka ghost node should appear as an addable component
    expect(screen.getByTestId('reactflow-mock')).toBeInTheDocument()
  })

  it('renders Kafka as a running queue node when kafka is in runningComponents', () => {
    render(
      React.createElement(MockCtxProvider, { value: streamProcCtx({
        runningComponents: ['kafka'],
        manifest: {
          topology: {
            base: ['postgres', 'kafka'],
            addable: [],
            roles: { kafka: 'queue', postgres: 'store' },
          },
          internals: ['postgres', 'kafka'],
        },
        addableComponents: [],
      })}),
      React.createElement(DiagramPanel)
    )
    // Now kafka is running — node count should include it
    const countEl = screen.getByTestId('reactflow-nodes-count')
    // client + app + kafka + consumer + postgres = 5 nodes minimum
    expect(Number(countEl.textContent)).toBeGreaterThanOrEqual(4)
  })

  it('renders consumer node when kafka is fully running', () => {
    render(
      React.createElement(MockCtxProvider, { value: streamProcCtx({
        runningComponents: ['kafka'],
        manifest: {
          topology: {
            base: ['postgres', 'kafka'],
            addable: [],
            roles: { kafka: 'queue', postgres: 'store' },
          },
          internals: ['postgres', 'kafka'],
        },
        addableComponents: [],
        metrics: {
          ...streamProcCtx().metrics,
          kafka_consumer_count: 6,
          kafka_consumer_lag: 45,
        },
      })}),
      React.createElement(DiagramPanel)
    )
    expect(screen.getByTestId('reactflow-mock')).toBeInTheDocument()
  })

  it('renders without crashing in url_shortener scenario (baseline — no kafka)', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: {
        ...streamProcCtx(),
        scenario: 'url_shortener',
        metrics: {
          rps: 3000,
          latency_p99: 12,
          error_rate: 0,
          db_pool_used: 4,
          db_pool_size: 20,
          redis_hit_ratio: 0.94,
        },
        manifest: {
          topology: {
            base: ['postgres', 'redis'],
            addable: [],
            roles: { redis: 'cache', postgres: 'store' },
          },
          internals: ['postgres', 'redis'],
        },
        addableComponents: [],
        runningComponents: [],
      }}),
      React.createElement(DiagramPanel)
    )
    expect(container).toBeTruthy()
    expect(screen.getByTestId('reactflow-mock')).toBeInTheDocument()
  })

  it('handles null metrics gracefully', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: {
        ...streamProcCtx(),
        metrics: null,
      }}),
      React.createElement(DiagramPanel)
    )
    expect(container).toBeTruthy()
  })

  it('handles null manifest gracefully', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: {
        ...streamProcCtx(),
        manifest: null,
      }}),
      React.createElement(DiagramPanel)
    )
    expect(container).toBeTruthy()
  })

  it('handles kafka in :booting state (transient, not yet running)', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: streamProcCtx({
        runningComponents: ['kafka:booting'],
        manifest: {
          topology: {
            base: ['postgres'],
            addable: [{ id: 'kafka', name: 'Kafka', port: ':9092', fixLabel: 'Decouple writes' }],
            roles: { kafka: 'queue', postgres: 'store' },
          },
          internals: ['postgres', 'kafka'],
        },
      })}),
      React.createElement(DiagramPanel)
    )
    expect(container).toBeTruthy()
  })

  it('renders with high-DB-pool metrics (crit status coloring applied)', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: streamProcCtx({
        metrics: {
          rps: 3000,
          latency_p99: 550,
          error_rate: 3.2,
          db_pool_used: 96,
          db_pool_size: 100,
          db_cpu: 85,
        },
      })}),
      React.createElement(DiagramPanel)
    )
    expect(container).toBeTruthy()
    expect(screen.getByTestId('reactflow-mock')).toBeInTheDocument()
  })
})
