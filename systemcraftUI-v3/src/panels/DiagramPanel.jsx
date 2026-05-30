import { useState, useCallback, useRef, useEffect, useMemo, useContext } from 'react'
import { X, Plus, Undo2, Redo2, Pencil, Check } from 'lucide-react'
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  useNodesState,
  useEdgesState,
  MarkerType,
  addEdge,
  BaseEdge,
  getBezierPath,
  EdgeLabelRenderer,
  ConnectionMode,
  useInternalNode,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { getAddableServices, getRemovableServices, isCoreSevice } from '../lib/scenarioConfig'
import { fetchInternals } from '../lib/api'

/* ── helper: resolve a real color from a CSS variable ───────────── */
function readCSSVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#242838'
}

/* ── Floating edge helpers — auto-route to closest side ─────────── */
function getNodeIntersection(intersectionNode, targetNode) {
  const w = intersectionNode.measured.width / 2
  const h = intersectionNode.measured.height / 2
  const x2 = intersectionNode.internals.positionAbsolute.x + w
  const y2 = intersectionNode.internals.positionAbsolute.y + h
  const x1 = targetNode.internals.positionAbsolute.x + targetNode.measured.width / 2
  const y1 = targetNode.internals.positionAbsolute.y + targetNode.measured.height / 2
  const xx1 = (x1 - x2) / (2 * w) - (y1 - y2) / (2 * h)
  const yy1 = (x1 - x2) / (2 * w) + (y1 - y2) / (2 * h)
  const a = 1 / (Math.abs(xx1) + Math.abs(yy1) || 1)
  const xx3 = a * xx1
  const yy3 = a * yy1
  return { x: w * (xx3 + yy3) + x2, y: h * (-xx3 + yy3) + y2 }
}

function getEdgePosition(node, point) {
  const nx = Math.round(node.internals.positionAbsolute.x)
  const ny = Math.round(node.internals.positionAbsolute.y)
  const px = Math.round(point.x)
  const py = Math.round(point.y)
  if (px <= nx + 1) return Position.Left
  if (px >= nx + node.measured.width - 1) return Position.Right
  if (py <= ny + 1) return Position.Top
  if (py >= ny + node.measured.height - 1) return Position.Bottom
  return Position.Top
}

function getEdgeParams(source, target) {
  const sourceIntersect = getNodeIntersection(source, target)
  const targetIntersect = getNodeIntersection(target, source)
  return {
    sx: sourceIntersect.x, sy: sourceIntersect.y,
    tx: targetIntersect.x, ty: targetIntersect.y,
    sourcePos: getEdgePosition(source, sourceIntersect),
    targetPos: getEdgePosition(target, targetIntersect),
  }
}

/* ── Floating animated edge ─────────────────────────────────────── */
function CustomEdge({ id, source, target, style, selected, data, markerEnd }) {
  const [hovered, setHovered] = useState(false)
  const sourceNode = useInternalNode(source)
  const targetNode = useInternalNode(target)

  if (!sourceNode || !targetNode) return null

  const { sx, sy, tx, ty, sourcePos, targetPos } = getEdgeParams(sourceNode, targetNode)
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX: sx, sourceY: sy, sourcePosition: sourcePos,
    targetX: tx, targetY: ty, targetPosition: targetPos,
  })
  const active = hovered || selected

  const stroke = style?.stroke || C.line3
  const strokeWidth = active ? 3 : (style?.strokeWidth || 1.5)

  return (
    <>
      <BaseEdge
        path={edgePath}
        markerEnd={markerEnd}
        style={{ stroke, strokeWidth, strokeDasharray: '6 4', animation: 'dashflow 1.2s linear infinite' }}
      />
      <path
        d={edgePath} fill="none" stroke="transparent" strokeWidth={20}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{ cursor: 'pointer' }}
      />
      <EdgeLabelRenderer>
        {data?.label && (
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
              zIndex: 10,
            }}
          >
            <span style={{
              fontSize: '0.625rem',
              color: active ? C.ink1 : C.ink3,
              fontFamily: '"JetBrains Mono", monospace',
              letterSpacing: '0.04em',
              whiteSpace: 'nowrap',
              background: C.bg0,
              border: '1px solid var(--border)',
              borderRadius: 3,
              padding: '1px 6px',
              transition: 'color 120ms, border-color 120ms',
            }}>
              {data.label} →
            </span>
          </div>
        )}
        {active && null}
      </EdgeLabelRenderer>
    </>
  )
}

/* ── Custom node ────────────────────────────────────────────────── */
function ServiceNode({ id, data, isConnectable, selected }) {
  const [hovered, setHovered] = useState(false)
  const { name, port, state, status, meta, deletable } = data
  const s = {
    ok:      { border: '1px solid var(--ok-line)',   bg: 'var(--ok-soft)',   text: C.ok },
    warn:    { border: '1px solid var(--warn-line)', bg: 'var(--warn-soft)', text: C.warn },
    crit:    { border: '1px solid var(--crit-line)', bg: 'var(--crit-soft)', text: C.crit },
    pending: { border: '2px dashed color-mix(in srgb, var(--ink-4) 40%, transparent)', bg: 'var(--surface-2)', text: C.ink4 },
  }[status] || { border: '1px solid var(--border-strong)', bg: C.bg3, text: C.ink3 }

  const showAffordances = hovered || selected
  const handleStyle = {
    width: 12, height: 12,
    backgroundColor: C.accent,
    border: `2px solid ${C.bg0}`,
    opacity: showAffordances ? 1 : 0,
    pointerEvents: showAffordances ? 'auto' : 'none',
    transition: 'opacity 100ms ease, transform 100ms ease',
    transform: showAffordances ? 'scale(1.1)' : 'scale(0.6)',
  }

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 175, borderRadius: 'var(--radius-lg)', backgroundColor: s.bg, border: s.border,
        padding: '10px 13px', display: 'flex', flexDirection: 'column', gap: '6px',
        position: 'relative', fontFamily: '"JetBrains Mono", monospace', cursor: 'grab', userSelect: 'none',
        boxShadow: selected ? '0 0 0 2px var(--accent)' : (status === 'crit' ? '0 0 16px var(--crit-soft)' : status === 'warn' ? '0 4px 16px var(--warn-soft)' : 'var(--shadow-sm)'),
      }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8125rem', color: C.ink1, fontWeight: 700 }}>{name}</div>
        <div style={{ fontSize: '0.5rem', color: C.ink4 }}>{port}</div>
      </div>
      <div style={{ fontSize: '1.25rem', fontWeight: 700, color: s.text, lineHeight: 1.1, letterSpacing: '-0.02em' }}>{state}</div>
      <div style={{ fontSize: '0.5rem', color: C.ink4, paddingTop: '6px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
        <span>{meta[0]}</span><span>{meta[1]}</span>
      </div>

      {showAffordances && deletable && (
        <div
          className="nodrag"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            data.onDelete?.(id)
          }}
          style={{
            position: 'absolute', top: -10, right: -10, width: 22, height: 22,
            background: C.crit, border: '2px solid #fff', borderRadius: '50%',
            color: '#fff', fontSize: 14, fontWeight: 'bold',
            cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 10, boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
            lineHeight: 1,
          }}
          title="Remove service"
        >
          ×
        </div>
      )}

      <Handle id="left" type="source" position={Position.Left} isConnectable={isConnectable} style={handleStyle} />
      <Handle id="right" type="source" position={Position.Right} isConnectable={isConnectable} style={handleStyle} />
      <Handle id="top" type="source" position={Position.Top} isConnectable={isConnectable} style={handleStyle} />
      <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={isConnectable} style={handleStyle} />
    </div>
  )
}

/* ── Ghost node — addable but not yet running ───────────────────── */
function GhostNode({ id, data }) {
  const [hovered, setHovered] = useState(false)
  const { name, port, meta, onAdd, booting } = data

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 175, borderRadius: 'var(--radius-lg)',
        backgroundColor: 'color-mix(in srgb, var(--surface-3) 53%, transparent)',
        border: '2px dashed color-mix(in srgb, var(--ink-4) 33%, transparent)',
        borderColor: hovered && !booting ? 'color-mix(in srgb, var(--accent) 40%, transparent)' : 'color-mix(in srgb, var(--ink-4) 33%, transparent)',
        padding: '10px 13px',
        display: 'flex', flexDirection: 'column', gap: '6px',
        position: 'relative', fontFamily: '"JetBrains Mono", monospace',
        cursor: booting ? 'default' : 'pointer',
        userSelect: 'none',
        opacity: booting ? 0.6 : (hovered ? 0.7 : 0.4),
        transition: 'opacity 0.2s ease, border-color 0.2s ease',
        boxShadow: 'none',
      }}
      onClick={(e) => { e.stopPropagation(); if (!booting && onAdd) onAdd(id) }}
      title={booting ? `${name} is starting…` : `Click to add ${name}`}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8125rem', color: C.ink3, fontWeight: 700 }}>{name}</div>
        <div style={{ fontSize: '0.5rem', color: C.ink4 }}>{port}</div>
      </div>
      <div style={{ fontSize: '1.25rem', fontWeight: 700, color: C.ink4, lineHeight: 1.1, letterSpacing: '-0.02em' }}>
        {booting
          ? <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem' }}>
              <div
                className="inline-block w-2.5 h-2.5 rounded-full animate-spin"
                style={{
                  border: '2px solid rgba(128,136,168,0.2)',
                  borderTopColor: C.ink4,
                }}
              />
              starting…
            </span>
          : <span style={{ color: hovered ? C.accent : C.ink4, fontSize: '0.875rem', transition: 'color 0.15s' }}>
              + Add
            </span>
        }
      </div>
      <div style={{ fontSize: '0.5rem', color: C.ink4, paddingTop: '6px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
        <span>{meta?.[0]}</span><span>{meta?.[1]}</span>
      </div>

      <Handle id="left" type="source" position={Position.Left} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="right" type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="top" type="source" position={Position.Top} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
    </div>
  )
}

const nodeTypes = { service: ServiceNode, ghost: GhostNode }
const edgeTypes = { custom: CustomEdge }

/* ── Shared inspector styles ───────────────────────────────────── */
const MONO = { fontFamily: '"JetBrains Mono", monospace' }

function PoolBar({ used, max, label }) {
  const pct = max > 0 ? Math.min(used / max, 1) * 100 : 0
  const color = pct >= 90 ? C.crit : pct >= 60 ? C.warn : C.ok
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: 2 }}>
        <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>{label}</span>
        <span style={{ fontSize: '0.6875rem', color, textAlign: 'right', ...MONO, fontWeight: 600 }}>{used} / {max}</span>
      </div>
      <div style={{ height: 6, borderRadius: 3, background: C.bg3, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 3, transition: 'width 0.4s ease' }} />
      </div>
    </div>
  )
}

function InspectorSection({ title, children }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6, borderBottom: `1px solid ${C.line1}`, paddingBottom: 4 }}>{title}</div>
      {children}
    </div>
  )
}

function ClientInspector({ metrics }) {
  const m = metrics || {}
  const traffic = m.traffic || {}
  return (
    <>
      <InspectorSection title="Traffic">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>requests/sec</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.rps ?? '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>p99 latency</span><span style={{ fontSize: '0.6875rem', color: m.latency_p99 > 400 ? C.crit : m.latency_p99 > 200 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.latency_p99 != null ? `${m.latency_p99}ms` : '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>error rate</span><span style={{ fontSize: '0.6875rem', color: m.error_rate > 1.5 ? C.crit : m.error_rate > 0.5 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.error_rate != null ? `${m.error_rate}%` : '—'}</span></div>
      </InspectorSection>
      <InspectorSection title="Request Flow">
        <div style={{ fontSize: '0.625rem', color: C.ink3, ...MONO, lineHeight: 1.7 }}>
          <div>→ HTTPS GET /r/:slug</div>
          <div style={{ paddingLeft: 12, color: C.ink4 }}>→ FastAPI :8080</div>
          <div style={{ paddingLeft: 24, color: C.ink4 }}>→ {m.redis_hit_ratio != null ? 'Redis lookup → miss → ' : ''}Postgres query</div>
          <div style={{ paddingLeft: 12, color: C.ink4 }}>← 302 redirect</div>
          <div>← follow Location header</div>
        </div>
      </InspectorSection>
      <InspectorSection title="k6 Load Generator">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>status</span>
          <span style={{ fontSize: '0.6875rem', color: traffic.running ? C.ok : C.ink3, textAlign: 'right', ...MONO, fontWeight: 600 }}>
            ● {traffic.running ? 'running' : 'stopped'}
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>virtual users</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{traffic.display_vus ?? 0}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>estimated RPS</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{traffic.estimated_rps ?? 0}</span></div>
        {(traffic.output?.length ?? 0) > 0 && (
          <div style={{ marginTop: 4 }}>
            <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 3 }}>output</div>
            <div style={{ maxHeight: 120, overflowY: 'auto', background: C.bg0, borderRadius: 4, padding: '4px 6px', border: `1px solid ${C.line1}` }}>
              {traffic.output.map((line, i) => (
                <div key={i} style={{ fontSize: '0.5rem', color: C.ink3, ...MONO, lineHeight: 1.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}
        {traffic.log_path && (
          <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginTop: 4 }}>
            log: {traffic.log_path}
          </div>
        )}
      </InspectorSection>
    </>
  )
}

function AppInspector({ metrics }) {
  const m = metrics || {}
  return (
    <>
      <InspectorSection title="Process">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>CPU</span><span style={{ fontSize: '0.6875rem', color: m.app_cpu >= 70 ? C.crit : m.app_cpu >= 40 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.app_cpu != null ? `${m.app_cpu}%` : '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>throughput</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.rps ?? '—'} req/s</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>error rate</span><span style={{ fontSize: '0.6875rem', color: m.error_rate > 1.5 ? C.crit : m.error_rate > 0.5 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.error_rate != null ? `${m.error_rate}%` : '—'}</span></div>
      </InspectorSection>
      <InspectorSection title="Connections">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>DB pool active</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.db_connections_active ?? '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>DB pool waiting</span><span style={{ fontSize: '0.6875rem', color: m.db_connections_waiting > 0 ? C.warn : C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.db_connections_waiting ?? '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>cache mode</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.redis_hit_ratio != null ? 'cache-aside' : 'direct'}</span></div>
      </InspectorSection>
    </>
  )
}

function PostgresInspector({ internals, loading }) {
  if (loading) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.ink4, padding: '8px 0' }}>loading internals…</div>
  if (!internals || internals.error) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.warn, padding: '8px 0' }}>{internals?.error || 'no data'}</div>
  const conn = internals.connections || {}
  return (
    <>
      <InspectorSection title="Connection Pool">
        <PoolBar used={conn.active ?? 0} max={conn.max ?? 100} label="active connections" />
        {conn.waiting > 0 && <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem', marginTop: -4 }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>waiting for connection</span><span style={{ fontSize: '0.6875rem', color: C.warn, textAlign: 'right', ...MONO, fontWeight: 600 }}>{conn.waiting}</span></div>}
      </InspectorSection>
      <InspectorSection title="Performance">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>CPU</span><span style={{ fontSize: '0.6875rem', color: internals.cpu_percent >= 70 ? C.crit : internals.cpu_percent >= 40 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{internals.cpu_percent != null ? `${internals.cpu_percent}%` : '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>index hit rate</span><span style={{ fontSize: '0.6875rem', color: internals.index_hit_rate >= 0.99 ? C.ok : internals.index_hit_rate >= 0.9 ? C.warn : C.crit, textAlign: 'right', ...MONO, fontWeight: 600 }}>{internals.index_hit_rate != null ? `${(internals.index_hit_rate * 100).toFixed(1)}%` : '—'}</span></div>
      </InspectorSection>
      {internals.active_queries?.length > 0 && (
        <InspectorSection title="Active Queries">
          {internals.active_queries.map((q, i) => (
            <div key={i} style={{ marginBottom: 6, padding: '4px 8px', background: C.bg3, borderRadius: 4, border: `1px solid ${C.line1}` }}>
              <div style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, wordBreak: 'break-all', lineHeight: 1.4 }}>{q.query?.slice(0, 80)}{q.query?.length > 80 ? '…' : ''}</div>
              <div style={{ display: 'flex', gap: 12, marginTop: 3 }}>
                <span style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO }}>×{q.count}</span>
                <span style={{ fontSize: '0.5625rem', color: q.avg_ms > 100 ? C.warn : C.ink4, ...MONO }}>{q.avg_ms}ms avg</span>
              </div>
            </div>
          ))}
        </InspectorSection>
      )}
    </>
  )
}

function RedisInspector({ internals, loading }) {
  if (loading) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.ink4, padding: '8px 0' }}>loading internals…</div>
  if (!internals || !internals.available) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.warn, padding: '8px 0' }}>{internals?.error || 'redis not running'}</div>
  return (
    <>
      <InspectorSection title="Memory">
        <PoolBar used={internals.memory_used_mb ?? 0} max={internals.memory_limit_mb ?? 64} label="memory" />
      </InspectorSection>
      <InspectorSection title="Performance">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>hit ratio</span><span style={{ fontSize: '0.6875rem', color: internals.hit_ratio >= 80 ? C.ok : internals.hit_ratio >= 50 ? C.warn : C.crit, textAlign: 'right', ...MONO, fontWeight: 600 }}>{internals.hit_ratio != null ? `${internals.hit_ratio}%` : '—'}</span></div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}><span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>ops/sec</span><span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{internals.commands_per_sec?.get ?? '—'}</span></div>
      </InspectorSection>
      {internals.keyspace?.length > 0 && (
        <InspectorSection title={`Keyspace (${internals.keyspace.length} shown)`}>
          <div style={{ maxHeight: 140, overflowY: 'auto' }}>
            {internals.keyspace.map((k, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 180 }}>{k.key}</span>
                <span style={{ fontSize: '0.6rem', ...MONO, color: k.ttl_seconds < 0 ? C.ink4 : k.ttl_seconds < 30 ? C.warn : C.ok, flexShrink: 0, marginLeft: 8 }}>
                  {k.ttl_seconds < 0 ? 'no TTL' : `${k.ttl_seconds}s`}
                </span>
              </div>
            ))}
          </div>
        </InspectorSection>
      )}
    </>
  )
}

/* ── Kafka internals inspector ───────────────────────────────── */
function KafkaInspector({ internals, loading }) {
  if (loading) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.ink4, padding: '8px 0' }}>loading internals…</div>
  if (!internals || internals.error) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.warn, padding: '8px 0' }}>{internals?.error || 'no data'}</div>

  const partitions = internals.partitions || []
  const totalLag = internals.total_lag ?? partitions.reduce((sum, p) => sum + (p.lag || 0), 0)
  const partitionCount = internals.partition_count ?? partitions.length
  const consumerCount = internals.consumer_count ?? 0

  return (
    <>
      <InspectorSection title="Overview">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>total lag</span>
          <span style={{ fontSize: '0.6875rem', color: totalLag > 1000 ? C.crit : totalLag > 100 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{totalLag}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>partitions</span>
          <span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{partitionCount}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>consumers</span>
          <span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{consumerCount}</span>
        </div>
      </InspectorSection>
      {partitions.length > 0 && (
        <InspectorSection title={`Partitions (${partitions.length})`}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.line1}` }}>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'left', padding: '2px 6px' }}>#</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>current offset</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>log end</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>lag</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'left', padding: '2px 6px' }}>consumer</th>
                </tr>
              </thead>
              <tbody>
                {partitions.map((p, i) => (
                  <tr key={i} style={{ borderBottom: `1px solid ${C.line1}` }}>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, padding: '2px 6px' }}>{p.partition}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, textAlign: 'right', padding: '2px 6px' }}>{p.current_offset ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, textAlign: 'right', padding: '2px 6px' }}>{p.log_end_offset ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: (p.lag || 0) > 500 ? C.crit : (p.lag || 0) > 50 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600, padding: '2px 6px' }}>{p.lag ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink3, ...MONO, padding: '2px 6px' }}>{p.consumer || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </InspectorSection>
      )}
    </>
  )
}

/* ── Inspector ──────────────────────────────────────────────────── */
function Inspector({ node, onClose, onRename, sessionId, metrics, manifest }) {
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [internals, setInternals] = useState(null)
  const [loadingInternals, setLoadingInternals] = useState(false)

  useEffect(() => {
    setEditing(false)
    setDraftName(node?.data?.name || '')
    setInternals(null)

    if (!node || !sessionId) return
    const nodeId = node.id
    // Only fetch internals for datastores declared in the manifest
    if (manifest?.internals?.includes(nodeId)) {
      setLoadingInternals(true)
      fetchInternals(sessionId, nodeId)
        .then(setInternals)
        .catch(() => setInternals({ error: 'fetch failed' }))
        .finally(() => setLoadingInternals(false))
    }
  }, [node?.id, sessionId, manifest?.internals])

  if (!node) return null
  const { name, port, state, status } = node.data
  const statusColor = { ok: C.ok, warn: C.warn, crit: C.crit }[status] || C.ink3
  const statusSoftBg = status === 'ok' ? 'var(--ok-soft)' : status === 'warn' ? 'var(--warn-soft)' : status === 'crit' ? 'var(--crit-soft)' : 'var(--surface-2)'
  const statusLineBorder = status === 'ok' ? 'var(--ok-line)' : status === 'warn' ? 'var(--warn-line)' : status === 'crit' ? 'var(--crit-line)' : 'var(--border)'

  const commitRename = () => {
    if (draftName.trim() && draftName !== name) onRename(node.id, draftName.trim())
    setEditing(false)
  }

  const renderBody = () => {
    switch (node.id) {
      case 'client':   return <ClientInspector metrics={metrics} />
      case 'app':      return <AppInspector metrics={metrics} />
      case 'postgres': return <PostgresInspector internals={internals} loading={loadingInternals} />
      case 'redis':    return <RedisInspector internals={internals} loading={loadingInternals} />
      case 'kafka':    return <KafkaInspector internals={internals} loading={loadingInternals} />
      default:         return null
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" onClick={onClose}>
      <div className="fixed inset-0 bg-black/50" />
      <div
        className="relative bg-bg1 rounded-lg shadow-2xl max-h-[80vh] overflow-auto w-full max-w-sm mx-4"
        style={{ boxShadow: 'var(--shadow-lg)' }}
        onClick={e => e.stopPropagation()}
      >
        {/* Title */}
        <div className="flex justify-between items-center px-6 pt-5 pb-1">
          {editing ? (
            <div className="flex items-center gap-2 flex-1">
              <input
                autoFocus
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setEditing(false) }}
                className="flex-1 bg-bg2 border border-line2 rounded px-2 py-1 font-mono text-sm text-ink1 outline-none focus:border-accent"
              />
              <button onClick={commitRename} className="text-ok p-1" title="Confirm">
                <Check size={18} />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 flex-1">
              <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: statusColor }} />
              <div className="font-mono text-ink1 font-bold text-base">{name}</div>
              <div className="font-mono text-ink4 text-[0.625rem]">{port}</div>
              <button
                onClick={() => { setDraftName(name); setEditing(true) }}
                className="text-ink3 p-0.5 hover:text-ink2"
                title="Rename"
              >
                <Pencil size={14} />
              </button>
            </div>
          )}
          <button onClick={onClose} className="p-0.5 hover:text-ink1 text-ink4">
            <X size={18} />
          </button>
        </div>

        {/* State badge */}
        <div className="px-6 py-1 mb-2">
          <span
            className="inline-block font-mono text-[0.6rem] rounded px-2 py-0.5"
            style={{
              color: statusColor,
              backgroundColor: statusSoftBg,
              border: `1px solid ${statusLineBorder}`,
            }}
          >
            {state}
          </span>
        </div>

        {/* Body */}
        <div className="px-6 pb-5 pt-0">
          {renderBody()}
        </div>
      </div>
    </div>
  )
}

/* ── Helpers for metric-driven nodes ───────────────────────────── */
function dbStatus(active, max) {
  if (active == null) return 'ok'
  const pct = active / max
  if (pct >= 0.9) return 'crit'
  if (pct >= 0.6) return 'warn'
  return 'ok'
}

function cpuStatus(cpu) {
  if (cpu == null) return 'ok'
  if (cpu >= 70) return 'crit'
  if (cpu >= 40) return 'warn'
  return 'ok'
}

function buildNodes(traffic, metrics, activeOptional = [], addableComps = [], runningComps = [], onAddComponent = null) {
  const m = metrics || {}
  const rps = m.rps ?? 0
  const appCpu = m.app_cpu
  const dbActive = m.db_pool_used ?? m.db_connections_active
  const dbMax = m.db_pool_size ?? 100
  const hitRatio = m.redis_hit_ratio
  const hasRedisMetrics = hitRatio != null || m.redis_memory_mb != null

  const redisExpectedLegacy = activeOptional.some(s => s.id === 'redis')
  const redisRunning = runningComps.includes('redis')
  const redisBooting = runningComps.includes('redis:booting')
  const redisRemoving = runningComps.includes('redis:removing')
  const redisAddable = addableComps.includes('redis')
  const redisExpected = redisExpectedLegacy || redisRunning || redisBooting || redisRemoving

  const nodes = [
    { id: 'client', type: 'service', position: { x: 30, y: 80 },
      data: {
        name: 'Client', port: ':443',
        state: `${(rps > 0 ? rps : traffic).toLocaleString()} req/s`,
        status: (m.error_rate > 1.5 || m.latency_p99 > 400) ? 'crit' : (m.error_rate > 0.5 || m.latency_p99 > 200) ? 'warn' : 'ok',
        meta: [
          m.latency_p99 != null ? `p99 ${m.latency_p99}ms` : 'p99 —',
          m.error_rate != null ? (m.error_rate > 0 ? `${m.error_rate}% err` : '0% err') : 'err —',
        ],
      } },
    { id: 'app', type: 'service', position: { x: 290, y: 80 },
      data: { name: 'FastAPI', port: ':8080', state: appCpu != null ? `${appCpu}% cpu` : '…', status: cpuStatus(appCpu), meta: ['uvicorn', (hasRedisMetrics || redisExpected) ? 'cache-aside' : 'no cache'] } },
    { id: 'postgres', type: 'service', position: { x: 560, y: 80 },
      data: { name: 'Postgres', port: ':5432', state: dbActive != null ? `${dbActive}/${dbMax} conn` : '…', status: dbStatus(dbActive, dbMax), meta: ['primary', '10M rows'] } },
  ]

  if (hasRedisMetrics || redisExpected) {
    const isBooting = redisBooting
    const isRemoving = redisRemoving
    const isPending = !redisBooting && !redisRemoving && redisExpected && !hasRedisMetrics && !redisRunning
    nodes.push({ id: 'redis', type: 'service', position: { x: 290, y: 240 },
      data: {
        name: 'Redis', port: ':6379',
        state: isBooting ? 'booting…' : isRemoving ? 'removing…' : isPending ? 'starting…' : (hitRatio != null ? `${hitRatio}% hit` : 'running'),
        status: isBooting ? 'pending' : isRemoving ? 'pending' : isPending ? 'pending' : (hitRatio != null && hitRatio >= 80 ? 'ok' : hitRatio != null ? 'warn' : 'ok'),
        meta: ['cache', hasRedisMetrics && m.redis_memory_mb != null ? `${m.redis_memory_mb}MB` : '64MB'],
      } })
  } else if (redisAddable) {
    nodes.push({ id: 'redis', type: 'ghost', position: { x: 290, y: 240 },
      data: {
        name: 'Redis', port: ':6379',
        meta: ['cache', '64MB'],
        booting: false,
        onAdd: onAddComponent,
      } })
  }

  return nodes
}

function buildEdges(metrics, activeOptional = [], addableComps = [], runningComps = []) {
  const m = metrics || {}
  const hasRedisMetrics = m.redis_hit_ratio != null || m.redis_memory_mb != null
  const redisExpectedLegacy = activeOptional.some(s => s.id === 'redis')
  const redisRunning = runningComps.includes('redis') || runningComps.includes('redis:booting') || runningComps.includes('redis:removing')
  const redisAddable = addableComps.includes('redis')
  const redisExpected = redisExpectedLegacy || redisRunning
  const showRedis = hasRedisMetrics || redisExpected
  const showGhostRedisEdge = !showRedis && redisAddable
  const redisPending = redisExpected && !hasRedisMetrics
  const dbActive = m.db_pool_used ?? m.db_connections_active
  const dbMax = m.db_pool_size ?? 100
  const dbStat = dbStatus(dbActive, dbMax)
  const dbEdgeColor = dbStat === 'crit' ? C.crit : dbStat === 'warn' ? C.warn : C.line3

  const edges = [
    { id: 'c-a', source: 'client', target: 'app', type: 'custom', data: { label: 'HTTPS' }, style: { stroke: C.line3, strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed } },
  ]

  if (showRedis) {
    edges.push({ id: 'a-r', source: 'app', target: 'redis', type: 'custom',
      data: { label: redisPending ? 'connecting…' : 'cache lookup' },
      style: { stroke: redisPending ? C.ink4 : C.ok, strokeWidth: redisPending ? 1 : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed } })
    edges.push({ id: 'a-p', source: 'app', target: 'postgres', type: 'custom', data: { label: 'cache miss' }, style: { stroke: dbEdgeColor, strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed } })
  } else if (showGhostRedisEdge) {
    edges.push({ id: 'a-r-ghost', source: 'app', target: 'redis', type: 'custom',
      data: { label: '' },
      style: { stroke: C.line1, strokeWidth: 0.5 },
      markerEnd: undefined })
    edges.push({ id: 'a-p', source: 'app', target: 'postgres', type: 'custom', data: { label: 'all queries' }, style: { stroke: dbEdgeColor, strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed } })
  } else {
    edges.push({ id: 'a-p', source: 'app', target: 'postgres', type: 'custom', data: { label: 'all queries' }, style: { stroke: dbEdgeColor, strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed } })
  }

  return edges
}

function footerMessage(metrics) {
  if (!metrics) return { text: 'waiting for metrics…', color: C.ink4 }
  if (metrics.error) return { text: metrics.error, color: C.warn }
  const dbPct = (metrics.db_pool_used ?? metrics.db_connections_active ?? 0) / (metrics.db_pool_size ?? 100)
  if (dbPct >= 0.9) return { text: 'pool saturated', color: C.crit }
  if (dbPct >= 0.6) return { text: 'pool pressure building', color: C.warn }
  if (metrics.redis_hit_ratio != null && metrics.redis_hit_ratio >= 85) return { text: 'cache healthy', color: C.ok }
  if (metrics.redis_hit_ratio != null) return { text: 'cache warming up', color: C.warn }
  return { text: 'system nominal', color: C.ok }
}

export default function DiagramPanel({ traffic = 2340 }) {
  const { metrics, scenario, currentState, transitioning, onTransitionState, sessionId, manifest, addableComponents, runningComponents, onAddComponent, onRemoveComponent } = useContext(SessionCtx)
  const [inspectedId, setInspectedId] = useState(null)
  const [addAnchor, setAddAnchor] = useState(null)
  const [bgDotColor, setBgDotColor] = useState(() => readCSSVar('--border'))

  // keep background dot color in sync with data-theme changes
  useEffect(() => {
    const update = () => setBgDotColor(readCSSVar('--border'))
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  const addable = getAddableServices(scenario, currentState)
  const removable = getRemovableServices(scenario, currentState)

  const effectiveAddable = addableComponents ?? []
  const effectiveRunning = runningComponents ?? []

  const initNodes = buildNodes(traffic, metrics, removable, effectiveAddable, effectiveRunning, onAddComponent)
  const initEdges = buildEdges(metrics, removable, effectiveAddable, effectiveRunning)
  const [nodes, setNodes, onNodesChange] = useNodesState(initNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initEdges)

  useEffect(() => {
    setNodes(prev => {
      const fresh = buildNodes(traffic, metrics, removable, effectiveAddable, effectiveRunning, onAddComponent)
      return fresh.map(fn => {
        const existing = prev.find(p => p.id === fn.id)
        if (existing) return { ...existing, type: fn.type, data: { ...existing.data, ...fn.data } }
        return fn
      })
    })
    setEdges(buildEdges(metrics, removable, effectiveAddable, effectiveRunning))
  }, [metrics, traffic, currentState, addableComponents, runningComponents])

  const historyRef = useRef([{ nodes: initNodes, edges: initEdges }])
  const indexRef = useRef(0)
  const [, forceRender] = useState(0)
  const tick = () => forceRender(x => x + 1)

  const pushHistory = useCallback((nextNodes, nextEdges) => {
    const stripped = nextNodes.map(n => ({ ...n, data: { ...n.data, onDelete: undefined } }))
    const stack = historyRef.current.slice(0, indexRef.current + 1)
    stack.push({ nodes: stripped, edges: nextEdges })
    historyRef.current = stack
    indexRef.current = stack.length - 1
    tick()
  }, [])

  const handleNodeDelete = useCallback((id) => {
    if (isCoreSevice(scenario, id)) return
    const svc = removable.find(s => s.id === id)
    if (svc) {
      onTransitionState(svc.removeState)
      return
    }
    const isDynamic = runningComponents.some(c => c === id || c.startsWith(id + ':'))
    if (isDynamic && onRemoveComponent) {
      onRemoveComponent(id)
      setNodes(curr => curr.filter(n => n.id !== id))
      setEdges(curr => curr.filter(e => e.source !== id && e.target !== id))
      return
    }
    setNodes(curr => {
      const updated = curr.filter(n => n.id !== id)
      setEdges(currE => {
        const filtered = currE.filter(e => e.source !== id && e.target !== id)
        pushHistory(updated, filtered)
        return filtered
      })
      return updated
    })
  }, [setNodes, setEdges, pushHistory, scenario, removable, runningComponents, onTransitionState, onRemoveComponent])

  const handleEdgeDelete = useCallback((id) => {
    setEdges(curr => {
      const updated = curr.filter(e => e.id !== id)
      pushHistory(nodes, updated)
      return updated
    })
  }, [setEdges, nodes, pushHistory])

  const removableIds = new Set(removable.map(s => s.id))
  const fullyRunning = new Set(
    (runningComponents ?? [])
      .filter(c => !c.endsWith(':booting'))
  )
  const decoratedNodes = useMemo(
    () => nodes.map(n => ({
      ...n,
      data: {
        ...n.data,
        onDelete: handleNodeDelete,
        deletable: removableIds.has(n.id) || (fullyRunning.has(n.id) && !isCoreSevice(scenario, n.id)),
        ...(n.type === 'ghost' ? { onAdd: onAddComponent ?? n.data.onAdd } : {}),
      },
    })),
    [nodes, handleNodeDelete, onAddComponent, currentState, fullyRunning, scenario]
  )
  const decoratedEdges = useMemo(
    () => edges.map(e => ({ ...e })),
    [edges]
  )

  const onConnect = useCallback((connection) => {
    const newEdge = { ...connection, id: `e-${Date.now()}`, type: 'custom', data: { label: 'data' }, style: { stroke: C.line3, strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed } }
    const updated = addEdge(newEdge, edges)
    setEdges(updated)
    pushHistory(nodes, updated)
  }, [edges, nodes, setEdges, pushHistory])

  const onNodesDelete = useCallback((deleted) => {
    for (const n of deleted) {
      if (isCoreSevice(scenario, n.id)) return
      const svc = removable.find(s => s.id === n.id)
      if (svc) { onTransitionState(svc.removeState); return }
    }
    const ids = deleted.map(n => n.id)
    const updatedNodes = nodes.filter(n => !ids.includes(n.id))
    const updatedEdges = edges.filter(e => !ids.includes(e.source) && !ids.includes(e.target))
    pushHistory(updatedNodes, updatedEdges)
  }, [nodes, edges, pushHistory, scenario, removable, onTransitionState])

  const onEdgesDelete = useCallback((deleted) => {
    const ids = deleted.map(e => e.id)
    const updated = edges.filter(e => !ids.includes(e.id))
    pushHistory(nodes, updated)
  }, [edges, nodes, pushHistory])

  const onNodeClick = useCallback((_, node) => {
    if (node.type === 'ghost') return
    setInspectedId(node.id)
  }, [])

  const handleRename = useCallback((id, newName) => {
    const updated = nodes.map(n => n.id === id ? { ...n, data: { ...n.data, name: newName } } : n)
    setNodes(updated)
    pushHistory(updated, edges)
  }, [nodes, edges, setNodes, pushHistory])

  const undo = useCallback(() => {
    if (indexRef.current > 0) {
      indexRef.current -= 1
      const snap = historyRef.current[indexRef.current]
      setNodes(snap.nodes)
      setEdges(snap.edges)
      tick()
    }
  }, [setNodes, setEdges])

  const redo = useCallback(() => {
    if (indexRef.current < historyRef.current.length - 1) {
      indexRef.current += 1
      const snap = historyRef.current[indexRef.current]
      setNodes(snap.nodes)
      setEdges(snap.edges)
      tick()
    }
  }, [setNodes, setEdges])

  useEffect(() => {
    const handler = (e) => {
      const cmd = e.metaKey || e.ctrlKey
      if (cmd && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo() }
      if (cmd && (e.key === 'z' && e.shiftKey || e.key === 'y')) { e.preventDefault(); redo() }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [undo, redo])

  const canUndo = indexRef.current > 0
  const canRedo = indexRef.current < historyRef.current.length - 1

  return (
    <div className="h-full flex flex-col bg-bg0">
      {/* Toolbar */}
      <div className="px-4 py-2 bg-bg1 border-b border-line1 flex gap-2 items-center">
        {addable.length > 0 && (
          <div className="relative">
            <button
              onClick={(e) => setAddAnchor(e.currentTarget)}
              disabled={transitioning}
              className="flex items-center gap-1 text-xs px-3 py-1 rounded border border-line2 text-ink2 bg-transparent cursor-pointer disabled:opacity-50 hover:bg-bg2 transition-colors"
              title="Add service to architecture"
            >
              {transitioning ? (
                <div className="w-3 h-3 rounded-full animate-spin" style={{ border: '2px solid rgba(160,170,208,0.2)', borderTopColor: C.ink3 }} />
              ) : (
                <Plus size={14} />
              )}
              Add
            </button>
            {addAnchor && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setAddAnchor(null)} />
                <div className="absolute top-full left-0 mt-1 z-50 bg-bg1 border border-line2 rounded shadow-lg min-w-[180px]">
                  {addable.map(svc => (
                    <button
                      key={svc.id}
                      onClick={() => {
                        setAddAnchor(null)
                        if (effectiveAddable.includes(svc.id) && onAddComponent) {
                          onAddComponent(svc.id)
                        } else {
                          onTransitionState(svc.addState)
                        }
                      }}
                      className="flex items-center gap-3 px-4 py-2 w-full text-left hover:bg-bg2 transition-colors"
                    >
                      <span className="font-mono text-[0.8125rem] text-ink2">{svc.name}</span>
                      <span className="font-mono text-[0.625rem] text-ink4">{svc.port}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        <button onClick={undo} disabled={!canUndo} className="p-1 text-ink3 disabled:text-ink4 disabled:cursor-not-allowed hover:text-ink2 transition-colors" title="Undo (⌘Z)">
          <Undo2 size={16} />
        </button>
        <button onClick={redo} disabled={!canRedo} className="p-1 text-ink3 disabled:text-ink4 disabled:cursor-not-allowed hover:text-ink2 transition-colors" title="Redo (⌘⇧Z)">
          <Redo2 size={16} />
        </button>
        {transitioning && (
          <div className="font-mono text-[0.625rem] text-warn flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full animate-spin" style={{ border: '2px solid rgba(251,191,36,0.2)', borderTopColor: C.warn }} />
            switching infrastructure…
          </div>
        )}
        <div className="ml-auto font-mono text-[0.625rem] text-ink4">
          {addable.length > 0 ? 'add service to fix · × to remove' : 'live infrastructure · click to inspect'}
        </div>
      </div>

      {/* Flow canvas */}
      <div className="flex-1 min-h-0" ref={(el) => {
        if (!el) return
        // Refit when container resizes (dockview may finish layout after initial render)
        const ro = new ResizeObserver(() => {
          if (window.__rfInstance) {
            window.__rfInstance.fitView({ padding: 0.25, duration: 200 })
          }
        })
        ro.observe(el)
        return () => ro.disconnect()
      }}>
        <ReactFlow
          nodes={decoratedNodes}
          edges={decoratedEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodesDelete={onNodesDelete}
          onEdgesDelete={onEdgesDelete}
          onConnect={onConnect}
          nodesConnectable={false}
          onNodeClick={onNodeClick}
          deleteKeyCode={null}
          panActivationKeyCode={null}
          connectionMode={ConnectionMode.Loose}
          proOptions={{ hideAttribution: true }}
          fitView
          fitViewOptions={{ padding: 0.25, includeHiddenNodes: false }}
          minZoom={0.3}
          maxZoom={2}
          onInit={(instance) => {
            window.__rfInstance = instance
            setTimeout(() => instance.fitView({ padding: 0.25, duration: 200 }), 100)
            setTimeout(() => instance.fitView({ padding: 0.25, duration: 200 }), 400)
            setTimeout(() => instance.fitView({ padding: 0.25, duration: 200 }), 900)
          }}
        >
          <Background
            color={bgDotColor}
            gap={20}
            size={1}
            variant="dots"
          />
          <Controls
            showInteractive={false}
            style={{ bottom: 8, right: 8 }}
          />
        </ReactFlow>
      </div>

      {/* Footer */}
      <div className="px-4 py-1.5 bg-bg1 border-t border-line1 flex items-center gap-2">
        {(() => { const f = footerMessage(metrics); return (<>
          <div className="w-[5px] h-[5px] rounded-full" style={{ backgroundColor: f.color, ...(f.color === C.crit ? { animation: 'pulse 1.2s infinite' } : {}) }} />
          <div className="font-mono text-[0.5625rem]" style={{ color: f.color }}>{f.text}</div>
        </>)})()}
      </div>

      <Inspector
        node={inspectedId ? nodes.find(n => n.id === inspectedId) : null}
        onClose={() => setInspectedId(null)}
        onRename={handleRename}
        sessionId={sessionId}
        metrics={metrics}
        manifest={manifest}
      />
    </div>
  )
}
