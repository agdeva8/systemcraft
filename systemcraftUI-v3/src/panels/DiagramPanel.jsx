import { useState, useCallback, useRef, useEffect, useMemo, useContext } from 'react'
import { X, Plus, Pencil, Check } from 'lucide-react'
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
import { getRemovableServices, isCoreSevice } from '../lib/scenarioConfig'
import { TECH_DEFAULTS, techState, techRole } from '../lib/techRegistry'
import { fetchInternals, fetchKafkaState, scaleConsumers, killConsumer, setPartitions, setPubsub } from '../lib/api'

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

  // Booting state → prominent amber, not faint ghost
  const bootStyle = booting ? {
    bg: 'var(--warn-soft)',
    borderColor: 'var(--warn-line)',
    borderStyle: '2px solid',
    textColor: C.warn,
    opacity: 1,
    spinnerTrack: 'rgba(251,191,36,0.2)',
    spinnerHead: C.warn,
    label: 'starting…',
  } : null

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        width: 175, borderRadius: 'var(--radius-lg)',
        backgroundColor: bootStyle?.bg || 'color-mix(in srgb, var(--surface-3) 53%, transparent)',
        border: bootStyle?.borderStyle || '2px dashed color-mix(in srgb, var(--ink-4) 33%, transparent)',
        borderColor: bootStyle?.borderColor || (hovered && !booting ? 'color-mix(in srgb, var(--accent) 40%, transparent)' : 'color-mix(in srgb, var(--ink-4) 33%, transparent)'),
        padding: '10px 13px',
        display: 'flex', flexDirection: 'column', gap: '6px',
        position: 'relative', fontFamily: '"JetBrains Mono", monospace',
        cursor: booting ? 'default' : 'pointer',
        userSelect: 'none',
        opacity: bootStyle?.opacity ?? (hovered ? 0.7 : 0.4),
        transition: 'opacity 0.2s ease, border-color 0.2s ease',
        boxShadow: booting ? '0 0 18px var(--warn-soft), 0 2px 8px rgba(0,0,0,0.3)' : 'none',
      }}
      onClick={(e) => { e.stopPropagation(); if (!booting && onAdd) onAdd(id) }}
      title={booting ? `${name} is starting…` : `Click to add ${name}`}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8125rem', color: bootStyle?.textColor || C.ink3, fontWeight: 700 }}>{name}</div>
        <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4 }}>{port}</div>
      </div>
      <div style={{ fontSize: '1.25rem', fontWeight: 700, color: C.ink4, lineHeight: 1.1, letterSpacing: '-0.02em' }}>
        {booting
          ? <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', fontWeight: 700 }}>
              <div
                className="inline-block w-2.5 h-2.5 rounded-full animate-spin"
                style={{
                  border: `2px solid ${bootStyle?.spinnerTrack || 'rgba(128,136,168,0.2)'}`,
                  borderTopColor: bootStyle?.spinnerHead || C.ink4,
                }}
              />
              <span style={{ color: C.warn }}>starting…</span>
            </span>
          : <span style={{ color: hovered ? C.accent : C.ink4, fontSize: '0.875rem', transition: 'color 0.15s' }}>
              + Add
            </span>
        }
      </div>
      <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4, paddingTop: '6px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
        <span>{meta?.[0]}</span><span>{meta?.[1]}</span>
      </div>

      <Handle id="left" type="source" position={Position.Left} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="right" type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="top" type="source" position={Position.Top} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
    </div>
  )
}

/* ── Cache node (cylinder shape for Redis and cache-role services) ── */
function CacheNode({ id, data, isConnectable, selected }) {
  const [hovered, setHovered] = useState(false)
  const { name, port, state, status, meta, onAdd, booting, fixLabel, deletable } = data
  const isPending = !!onAdd

  const s = isPending ? (booting ? {
    borderColor: 'var(--warn-line)',
    bg: 'var(--warn-soft)',
    text: C.warn,
  } : {
    borderColor: hovered && !booting ? 'color-mix(in srgb, var(--accent) 40%, transparent)' : 'color-mix(in srgb, var(--ink-4) 33%, transparent)',
    bg: 'color-mix(in srgb, var(--surface-3) 53%, transparent)',
    text: C.ink4,
  }) : ({
    ok:      { borderColor: 'var(--ok-line)',   bg: 'var(--ok-soft)',   text: C.ok },
    warn:    { borderColor: 'var(--warn-line)', bg: 'var(--warn-soft)', text: C.warn },
    crit:    { borderColor: 'var(--crit-line)', bg: 'var(--crit-soft)', text: C.crit },
    pending: { borderColor: 'color-mix(in srgb, var(--ink-4) 40%, transparent)', bg: 'var(--surface-2)', text: C.ink4 },
  }[status] || { borderColor: 'var(--border-strong)', bg: C.bg3, text: C.ink3 })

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

  const rimH = 7
  const bodyStyle = {
    width: 175,
    backgroundColor: s.bg,
    borderLeft: `1px solid ${s.borderColor}`,
    borderRight: `1px solid ${s.borderColor}`,
    borderTop: 'none',
    borderBottom: 'none',
    padding: '2px 13px 8px',
    display: 'flex', flexDirection: 'column', gap: '6px',
    position: 'relative', fontFamily: '"JetBrains Mono", monospace',
    cursor: isPending ? (booting ? 'default' : 'pointer') : 'grab',
    userSelect: 'none',
    opacity: isPending ? (booting ? 1 : (hovered ? 0.7 : 0.4)) : 1,
    transition: 'opacity 0.2s ease',
  }

  const rimStyle = (pos) => ({
    width: 175,
    height: rimH * 2,
    backgroundColor: s.bg,
    border: `1px solid ${s.borderColor}`,
    borderRadius: '50%',
    position: 'relative',
    flexShrink: 0,
    ...(pos === 'top' ? { marginBottom: -rimH } : { marginTop: -rimH }),
    boxShadow: !isPending && selected ? '0 0 0 2px var(--accent)' : undefined,
  })

  const content = (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8125rem', color: isPending ? (booting ? C.warn : C.ink3) : C.ink1, fontWeight: 700 }}>{name}</div>
        <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4 }}>{port}</div>
      </div>
      <div style={{ fontSize: isPending ? '0.875rem' : '1.25rem', fontWeight: 700, color: s.text, lineHeight: 1.1, letterSpacing: '-0.02em' }}>
        {isPending
          ? booting
            ? <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', fontWeight: 700 }}>
                <div className="inline-block w-2.5 h-2.5 rounded-full animate-spin"
                  style={{ border: '2px solid rgba(251,191,36,0.2)', borderTopColor: C.warn }} />
                <span style={{ color: C.warn }}>starting…</span>
              </span>
            : <span style={{ color: hovered ? C.accent : C.ink4, transition: 'color 0.15s' }}>+ Add</span>
          : state
        }
      </div>
      <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4, paddingTop: '6px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
        <span>{isPending ? (fixLabel || '') : meta[0]}</span>
        <span>{meta?.[1]}</span>
      </div>
    </>
  )

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ display: 'flex', flexDirection: 'column', position: 'relative',
        filter: booting ? 'drop-shadow(0 0 12px var(--warn-soft))' : undefined }}
      onClick={isPending ? (e) => { e.stopPropagation(); if (!booting && onAdd) onAdd(id) } : undefined}
      title={isPending ? (booting ? `${name} is starting…` : `Click to add ${name}`) : undefined}
    >
      {/* top rim */}
      <div style={rimStyle('top')} />
      {/* body */}
      <div style={bodyStyle}>
        {content}

        {showAffordances && !isPending && deletable && (
          <div
            className="nodrag"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); data.onDelete?.(id) }}
            style={{
              position: 'absolute', top: -10, right: -10, width: 22, height: 22,
              background: C.crit, border: '2px solid #fff', borderRadius: '50%',
              color: '#fff', fontSize: 14, fontWeight: 'bold',
              cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
              zIndex: 10, boxShadow: '0 2px 8px rgba(0,0,0,0.4)', lineHeight: 1,
            }}
            title="Remove service"
          >×</div>
        )}

        <Handle id="left"   type="source" position={Position.Left}   isConnectable={isConnectable && !isPending} style={isPending ? { opacity: 0, pointerEvents: 'none' } : handleStyle} />
        <Handle id="right"  type="source" position={Position.Right}  isConnectable={isConnectable && !isPending} style={isPending ? { opacity: 0, pointerEvents: 'none' } : handleStyle} />
        <Handle id="top"    type="source" position={Position.Top}    isConnectable={isConnectable && !isPending} style={isPending ? { opacity: 0, pointerEvents: 'none' } : handleStyle} />
        <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={isConnectable && !isPending} style={isPending ? { opacity: 0, pointerEvents: 'none' } : handleStyle} />
      </div>
      {/* bottom rim */}
      <div style={rimStyle('bottom')} />
    </div>
  )
}

/* ── Queue node (inline between app and store) ──────────────────── */
function QueueNode({ id, data, isConnectable, selected }) {
  const [hovered, setHovered] = useState(false)
  const { name, port, state, status, meta, onAdd, booting, fixLabel, deletable } = data
  const isPending = !!onAdd

  const s = isPending ? (booting ? {
    border: '2px solid var(--warn-line)',
    bg: 'var(--warn-soft)',
    text: C.warn,
    borderHover: '2px solid var(--warn-line)',
  } : {
    border: '2px dashed color-mix(in srgb, var(--ink-4) 33%, transparent)',
    bg: 'color-mix(in srgb, var(--surface-3) 53%, transparent)',
    text: C.ink4,
    borderHover: 'color-mix(in srgb, var(--accent) 40%, transparent)',
  }) : ({
    ok:      { border: '1px solid var(--ok-line)',   bg: 'var(--ok-soft)',   text: C.ok,   borderHover: '1px solid var(--ok-line)' },
    warn:    { border: '1px solid var(--warn-line)', bg: 'var(--warn-soft)', text: C.warn, borderHover: '1px solid var(--warn-line)' },
    crit:    { border: '1px solid var(--crit-line)', bg: 'var(--crit-soft)', text: C.crit, borderHover: '1px solid var(--crit-line)' },
    pending: { border: '2px dashed color-mix(in srgb, var(--ink-4) 40%, transparent)', bg: 'var(--surface-2)', text: C.ink4, borderHover: '2px dashed color-mix(in srgb, var(--ink-4) 40%, transparent)' },
  }[status] || { border: '1px solid var(--border-strong)', bg: C.bg3, text: C.ink3, borderHover: '1px solid var(--border-strong)' })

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

  // Queue glyph: horizontal row of segmented partition bars (stylised ||||)
  const numBars = 5
  const barW = 7
  const barGap = 3
  const barBaseH = 12
  const queueGlyph = (
    <div style={{ display: 'flex', gap: barGap, alignItems: 'flex-end', justifyContent: 'center', height: 24, margin: '2px 0' }}>
      {Array.from({ length: numBars }, (_, i) => (
        <div key={i} style={{
          width: barW,
          height: barBaseH + i * 3,
          background: isPending
            ? 'color-mix(in srgb, var(--ink-4) 25%, transparent)'
            : s.text,
          borderRadius: 1.5,
          opacity: isPending ? 0.5 : 0.85,
        }} />
      ))}
    </div>
  )

  if (isPending) {
    return (
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          width: 175, borderRadius: 'var(--radius-lg)',
          backgroundColor: s.bg,
          border: s.border,
          borderColor: hovered && !booting ? s.borderHover : undefined,
          padding: '10px 13px',
          display: 'flex', flexDirection: 'column', gap: '6px',
          position: 'relative', fontFamily: '"JetBrains Mono", monospace',
          cursor: booting ? 'default' : 'pointer',
          userSelect: 'none',
          opacity: booting ? 1 : (hovered ? 0.7 : 0.4),
          transition: 'opacity 0.2s ease, border-color 0.2s ease',
          boxShadow: booting ? '0 0 18px var(--warn-soft), 0 2px 8px rgba(0,0,0,0.3)' : 'none',
        }}
        onClick={(e) => { e.stopPropagation(); if (!booting && onAdd) onAdd(id) }}
        title={booting ? `${name} is starting…` : `Click to add ${name}`}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ fontSize: '0.8125rem', color: booting ? C.warn : C.ink3, fontWeight: 700 }}>{name}</div>
          <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4 }}>{port}</div>
        </div>
        {queueGlyph}
        <div style={{ fontSize: '1.25rem', fontWeight: 700, color: C.ink4, lineHeight: 1.1, letterSpacing: '-0.02em' }}>
          {booting
            ? <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.75rem', fontWeight: 700 }}>
                <div className="inline-block w-2.5 h-2.5 rounded-full animate-spin"
                  style={{ border: '2px solid rgba(251,191,36,0.2)', borderTopColor: C.warn }} />
                <span style={{ color: C.warn }}>starting…</span>
              </span>
            : <span style={{ color: hovered ? C.accent : C.ink4, fontSize: '0.875rem', transition: 'color 0.15s' }}>
                + Add
              </span>
          }
        </div>
        <div style={{ fontSize: '0.5rem', color: booting ? C.warn : C.ink4, paddingTop: '6px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between' }}>
          <span>{fixLabel || ''}</span><span>{meta?.[1]}</span>
        </div>
        <Handle id="left" type="source" position={Position.Left} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
        <Handle id="right" type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
        <Handle id="top" type="source" position={Position.Top} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
        <Handle id="bottom" type="source" position={Position.Bottom} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      </div>
    )
  }

  // Running queue node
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
      {queueGlyph}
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

function PubsubConsumerNode({ id, data }) {
  const { name, consumed, lag, status, subtitle } = data
  const borderColor = status === 'crit' ? C.crit : status === 'warn' ? C.warn : C.accent
  const bgColor = status === 'crit' ? 'var(--crit-soft)' : status === 'warn' ? 'var(--warn-soft)' : 'var(--accent-soft)'
  return (
    <div style={{
      width: 175, borderRadius: 'var(--radius-lg)',
      backgroundColor: bgColor,
      border: `1px solid ${borderColor}`,
      padding: '10px 13px', display: 'flex', flexDirection: 'column', gap: '6px',
      fontFamily: '"JetBrains Mono", monospace',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8125rem', color: C.ink1, fontWeight: 700 }}>{name}</div>
      </div>
      <div style={{ fontSize: '0.625rem', color: C.accent }}>consumed {consumed != null ? consumed.toLocaleString() : '—'}</div>
      <div style={{ fontSize: '0.625rem', color: (lag || 0) > 100 ? C.warn : C.ok }}>lag {lag ?? '—'}</div>
      <div style={{ fontSize: '0.5rem', color: C.ink4, paddingTop: '4px', borderTop: '1px solid var(--border)' }}>{subtitle || 'pub/sub group'}</div>
      <Handle id="left" type="source" position={Position.Left} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
      <Handle id="right" type="source" position={Position.Right} isConnectable={false} style={{ opacity: 0, pointerEvents: 'none' }} />
    </div>
  )
}

const nodeTypes = { service: ServiceNode, ghost: GhostNode, queue: QueueNode, cache: CacheNode, pubsubConsumer: PubsubConsumerNode }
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
          <div style={{ paddingLeft: 12, color: C.ink4 }}>→ App Server :8080</div>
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

// Registry-driven fallback inspector for any tech without a bespoke one.
function GenericInspector({ dsId, metrics }) {
  const def = TECH_DEFAULTS[dsId] || { name: dsId, port: '', meta: [] }
  const { state, status } = techState(dsId, metrics || {})
  const color = status === 'crit' ? C.crit : status === 'warn' ? C.warn : C.ok
  return (
    <InspectorSection title={def.name}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
        <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>status</span>
        <span style={{ fontSize: '0.6875rem', color, textAlign: 'right', ...MONO, fontWeight: 600 }}>{state}</span>
      </div>
      {(def.meta || []).filter(Boolean).map((mt, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>{i === 0 ? 'type' : 'config'}</span>
          <span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{mt}</span>
        </div>
      ))}
    </InspectorSection>
  )
}

function ConsumerInspector({ metrics }) {
  const m = metrics || {}
  return (
    <>
      <InspectorSection title="Workers">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>workers</span>
          <span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.kafka_consumer_count ?? 6}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>consumer lag</span>
          <span style={{ fontSize: '0.6875rem', color: (m.kafka_consumer_lag ?? 0) > 1000 ? C.crit : (m.kafka_consumer_lag ?? 0) > 100 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.kafka_consumer_lag ?? 0}</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.75rem', marginBottom: '0.4rem' }}>
          <span style={{ fontSize: '0.6875rem', color: C.ink4, ...MONO }}>consume rate</span>
          <span style={{ fontSize: '0.6875rem', color: C.ink1, textAlign: 'right', ...MONO, fontWeight: 600 }}>{m.consume_rate ?? '—'}/s</span>
        </div>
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

/* ── Kafka internals inspector with interactive controls ────── */
function KafkaInspector({ internals, loading: loadingInternals, sessionId, onKafkaStateChange }) {
  const [kafkaState, setKafkaState] = useState(null)
  const [loadingKafka, setLoadingKafka] = useState(false)
  const [actionLoading, setActionLoading] = useState(null)

  // Fetch kafka state on mount and poll every ~1.5s while inspector is open
  useEffect(() => {
    if (!sessionId) return
    let active = true
    let interval

    const fetch = async () => {
      if (!active) return
      setLoadingKafka(true)
      try {
        const state = await fetchKafkaState(sessionId)
        if (active) {
          setKafkaState(state)
          onKafkaStateChange?.(state)
        }
      } catch {
        // keep previous state on error
      } finally {
        if (active) setLoadingKafka(false)
      }
    }

    fetch()
    interval = setInterval(fetch, 1500)

    return () => {
      active = false
      clearInterval(interval)
    }
  }, [sessionId, onKafkaStateChange])

  if (loadingInternals && !kafkaState) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.ink4, padding: '8px 0' }}>loading internals…</div>
  if ((!internals || internals.error) && !kafkaState) return <div style={{ ...MONO, fontSize: '0.6875rem', color: C.warn, padding: '8px 0' }}>{internals?.error || 'no data'}</div>

  const ks = kafkaState || {}
  const partitions = ks.partitions || []
  const analytics = ks.analytics || {}
  const pubsub = ks.pubsub || {}
  const totalLag = analytics.lag ?? (internals?.total_lag ?? partitions.reduce((sum, p) => sum + (p.lag || 0), 0))
  const partitionCount = partitions.length || internals?.partition_count || 0
  const consumerCount = analytics.members ?? internals?.consumer_count ?? 0

  const doAction = async (label, actionFn, ...args) => {
    setActionLoading(label)
    try {
      await actionFn(sessionId, ...args)
      // refetch state immediately after action
      const state = await fetchKafkaState(sessionId)
      setKafkaState(state)
      onKafkaStateChange?.(state)
    } catch {
      // action failed — backend may not support the endpoint yet
    } finally {
      setActionLoading(null)
    }
  }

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

      {/* ── Interactive Controls ───────────────────────────────────── */}
      <InspectorSection title="Controls">
        {/* Partitions stepper — increase only */}
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontSize: '0.6875rem', color: C.ink3, ...MONO }}>Partitions</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                onClick={() => doAction('addPartition', setPartitions, partitionCount + 1)}
                disabled={!!actionLoading}
                style={{
                  background: C.bg3, border: `1px solid ${C.line2}`, color: C.ink2, borderRadius: 4,
                  width: 24, height: 24, cursor: 'pointer', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  opacity: actionLoading ? 0.5 : 1,
                }}
              >+</button>
              <span style={{ fontSize: '0.75rem', color: C.ink1, ...MONO, fontWeight: 600, minWidth: 20, textAlign: 'center' }}>{partitionCount}</span>
              <button
                disabled
                style={{
                  background: C.bg3, border: `1px solid ${C.line1}`, color: C.ink4, borderRadius: 4,
                  width: 24, height: 24, cursor: 'not-allowed', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  opacity: 0.35,
                }}
              >−</button>
            </div>
          </div>
          <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, paddingLeft: 2 }}>Kafka partitions can only increase, not decrease.</div>
        </div>

        {/* Consumers stepper + kill worker */}
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontSize: '0.6875rem', color: C.ink3, ...MONO }}>Consumers</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                onClick={() => consumerCount > 1 && doAction('scaleDown', scaleConsumers, consumerCount - 1)}
                disabled={!!actionLoading || consumerCount <= 1}
                style={{
                  background: C.bg3, border: `1px solid ${C.line2}`, color: consumerCount <= 1 ? C.ink4 : C.ink2, borderRadius: 4,
                  width: 24, height: 24, cursor: consumerCount <= 1 ? 'not-allowed' : 'pointer', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  opacity: consumerCount <= 1 ? 0.35 : 1,
                }}
              >−</button>
              <span style={{ fontSize: '0.75rem', color: C.ink1, ...MONO, fontWeight: 600, minWidth: 20, textAlign: 'center' }}>{consumerCount}</span>
              <button
                onClick={() => consumerCount < 8 && doAction('scaleUp', scaleConsumers, consumerCount + 1)}
                disabled={!!actionLoading || consumerCount >= 8}
                style={{
                  background: C.bg3, border: `1px solid ${C.line2}`, color: consumerCount >= 8 ? C.ink4 : C.ink2, borderRadius: 4,
                  width: 24, height: 24, cursor: consumerCount >= 8 ? 'not-allowed' : 'pointer', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  opacity: consumerCount >= 8 ? 0.35 : 1,
                }}
              >+</button>
            </div>
          </div>
          <button
            onClick={() => doAction('kill', killConsumer)}
            disabled={!!actionLoading || consumerCount <= 1}
            style={{
              background: 'transparent', border: `1px solid ${C.crit}`, color: C.crit, borderRadius: 4,
              padding: '3px 8px', cursor: consumerCount <= 1 ? 'not-allowed' : 'pointer',
              fontSize: '0.625rem', ...MONO, opacity: consumerCount <= 1 ? 0.35 : 1,
              width: '100%',
            }}
          >
            Kill a worker (rebalance demo)
          </button>
          <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginTop: 3, paddingLeft: 2 }}>
            Kill a worker → Kafka reassigns its partitions to the survivors (rebalance).
          </div>
        </div>

        {/* Pub/Sub toggle */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
            <span style={{ fontSize: '0.6875rem', color: C.ink3, ...MONO }}>Add 2nd consumer group (pub/sub)</span>
            <button
              onClick={() => doAction('pubsub', setPubsub, !pubsub.enabled)}
              disabled={!!actionLoading}
              style={{
                background: pubsub.enabled ? C.accent : C.bg3,
                border: `1px solid ${pubsub.enabled ? C.accent : C.line2}`,
                color: pubsub.enabled ? '#fff' : C.ink2,
                borderRadius: 4,
                padding: '2px 10px',
                cursor: 'pointer',
                fontSize: '0.625rem', ...MONO,
                opacity: actionLoading ? 0.5 : 1,
              }}
            >
              {pubsub.enabled ? 'ON' : 'OFF'}
            </button>
          </div>
          {pubsub.enabled && (
            <div style={{ marginTop: 4, padding: '4px 8px', background: C.bg3, borderRadius: 4, border: `1px solid ${C.line1}` }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.5rem', marginBottom: 2 }}>
                <span style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO }}>consumed</span>
                <span style={{ fontSize: '0.5625rem', color: C.accent, ...MONO, fontWeight: 600 }}>{pubsub.consumed ?? 0}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '0.5rem' }}>
                <span style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO }}>lag</span>
                <span style={{ fontSize: '0.5625rem', color: (pubsub.lag || 0) > 100 ? C.warn : C.ok, ...MONO, fontWeight: 600 }}>{pubsub.lag ?? 0}</span>
              </div>
            </div>
          )}
          <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginTop: 3, paddingLeft: 2 }}>
            2nd consumer group reads the same topic independently (pub/sub fan-out).
          </div>
        </div>
      </InspectorSection>

      {/* ── Partitions table with member column for rebalance viz ──── */}
      {partitions.length > 0 && (
        <InspectorSection title={`Partitions (${partitions.length})`}>
          <div style={{ fontSize: '0.5rem', color: C.ink4, ...MONO, marginBottom: 4 }}>
            Watch the <strong style={{ color: C.ink3 }}>member</strong> column — when a worker is killed, partitions reassign to survivors (rebalance).
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${C.line1}` }}>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'left', padding: '2px 6px' }}>#</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>current offset</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>log end</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'right', padding: '2px 6px' }}>lag</th>
                  <th style={{ fontSize: '0.5625rem', color: C.ink4, ...MONO, textAlign: 'left', padding: '2px 6px' }}>member</th>
                </tr>
              </thead>
              <tbody>
                {partitions.map((p, i) => (
                  <tr key={i} style={{ borderBottom: `1px solid ${C.line1}` }}>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, padding: '2px 6px' }}>{p.partition}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, textAlign: 'right', padding: '2px 6px' }}>{p.current_offset ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink2, ...MONO, textAlign: 'right', padding: '2px 6px' }}>{p.log_end_offset ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: (p.lag || 0) > 500 ? C.crit : (p.lag || 0) > 50 ? C.warn : C.ok, textAlign: 'right', ...MONO, fontWeight: 600, padding: '2px 6px' }}>{p.lag ?? '—'}</td>
                    <td style={{ fontSize: '0.6rem', color: C.ink3, ...MONO, padding: '2px 6px' }}>{p.member || p.consumer || '—'}</td>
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
function Inspector({ node, onClose, onRename, sessionId, metrics, manifest, onKafkaStateChange }) {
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
      case 'kafka':    return <KafkaInspector internals={internals} loading={loadingInternals} sessionId={sessionId} onKafkaStateChange={onKafkaStateChange} />
      case 'consumer': return <ConsumerInspector metrics={metrics} />
      // Any tech without a bespoke inspector (cassandra/es/s3/…) gets a generic
      // one driven by the tech registry — no edit needed to add a new tech.
      default:         return <GenericInspector dsId={node.id} metrics={metrics} />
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

// Per-tech node display lives in the tech registry — adding a tech = one entry
// in src/lib/techRegistry.js, no edits to the node loops below.
const DATASORE_DEFAULTS = TECH_DEFAULTS
const dsState = techState

/* ── Role helper ────────────────────────────────────────────────── */
function nodeRole(id, roles) {
  if (id === 'client') return 'client'
  if (id === 'app') return 'app'
  return roles[id] || techRole(id)
}

function buildNodes(traffic, metrics, manifest, onTransitionState, onAddComponent, runningComponents, kafkaState) {
  const m = metrics || {}
  const rps = m.rps ?? 0
  const appCpu = m.app_cpu
  const topology = manifest?.topology
  const baseIds = topology?.base || []
  const bootingIds = new Set(
    (runningComponents || []).filter(c => c.endsWith(':booting')).map(c => c.replace(':booting', ''))
  )
  const removingIds = new Set(
    (runningComponents || []).filter(c => c.endsWith(':removing')).map(c => c.replace(':removing', ''))
  )
  const fullyRunningIds = new Set(
    (runningComponents || []).filter(c => !c.endsWith(':booting') && !c.endsWith(':removing'))
  )
  const addables = (topology?.addable || []).filter(a => !fullyRunningIds.has(a.id))
  const roles = topology?.roles || {}

  // Separate running datastores by role. Union base with fullyRunning so a
  // just-added component (e.g. kafka) still renders as a running node during
  // the window where the manifest hasn't folded it into `base` yet — otherwise
  // it's filtered out of `addables` AND absent from `base`, vanishing entirely.
  const datastoreIds = [...new Set([...baseIds, ...fullyRunningIds])]
    .filter(id => id !== 'client' && id !== 'app')
  const queueIds = datastoreIds.filter(id => nodeRole(id, roles) === 'queue')
  const cacheIds = datastoreIds.filter(id => nodeRole(id, roles) === 'cache')
  const storeIds = datastoreIds.filter(id => id !== 'client' && id !== 'app'
    && nodeRole(id, roles) !== 'queue' && nodeRole(id, roles) !== 'cache')

  // Check addables for pending queues and caches
  const pendingQueues = (addables || []).filter(a => nodeRole(a.id, roles) === 'queue')
  const pendingCaches = (addables || []).filter(a => nodeRole(a.id, roles) === 'cache')
  const pendingOthers = (addables || []).filter(a =>
    nodeRole(a.id, roles) !== 'queue' && nodeRole(a.id, roles) !== 'cache')

  const hasAnyQueue = queueIds.length > 0 || pendingQueues.length > 0
  const hasRedisMetrics = m.redis_hit_ratio != null || m.redis_memory_mb != null
  const hasRedis = cacheIds.length > 0 || hasRedisMetrics

  const appX = 290
  const queueX = 560
  const storeX = hasAnyQueue ? 830 : 560
  // Consumer only exists once kafka is fully running — not while it is still
  // booting or being removed (consumers are torn down with the broker).
  const hasKafkaConsumer = queueIds.includes('kafka')
    && !bootingIds.has('kafka') && !removingIds.has('kafka')
  const consumerX = queueX + 170
  // Push store right when consumer node is present
  const actualStoreX = hasKafkaConsumer ? consumerX + 170 : storeX

  const nodes = [
    { id: 'client', type: 'service', position: { x: 30, y: 80 },
      data: {
        name: 'Client', port: ':443',
        state: `${(rps ?? 0).toLocaleString()} req/s`,
        status: (m.error_rate > 1.5 || m.latency_p99 > 400) ? 'crit' : (m.error_rate > 0.5 || m.latency_p99 > 200) ? 'warn' : 'ok',
        meta: [
          m.latency_p99 != null ? `p99 ${m.latency_p99}ms` : 'p99 —',
          m.error_rate != null ? (m.error_rate > 0 ? `${m.error_rate}% err` : '0% err') : 'err —',
        ],
      } },
    { id: 'app', type: 'service', position: { x: appX, y: 80 },
      data: { name: 'App Server', port: ':8080', state: appCpu != null ? `${appCpu}% cpu` : '0% cpu', status: cpuStatus(appCpu), meta: ['uvicorn', hasRedis ? 'cache-aside' : hasAnyQueue ? 'queued' : 'direct'] } },
  ]

  // Running queues (inline between app and store, queue glyph)
  queueIds.forEach((dsId, index) => {
    const def = DATASORE_DEFAULTS[dsId] || { name: dsId, port: '', meta: ['', ''] }
    const y = 80 + index * 130
    const { state, status } = dsState(dsId, m)
    const isRemoving = removingIds.has(dsId)
    const isBooting = bootingIds.has(dsId)
    const nodeState = isRemoving ? 'removing…' : isBooting ? 'starting…' : state
    const nodeStatus = (isRemoving || isBooting) ? 'pending' : status
    nodes.push({ id: dsId, type: 'queue', position: { x: queueX, y },
      data: { name: def.name, port: def.port, state: nodeState, status: nodeStatus, meta: def.meta } })
  })

  // Running stores (shifted right if a queue exists)
  storeIds.forEach((dsId, index) => {
    const def = DATASORE_DEFAULTS[dsId] || { name: dsId, port: '', meta: ['', ''] }
    const y = 80 + queueIds.length * 130 + index * 130
    const { state, status } = dsState(dsId, m)
    const isRemoving = removingIds.has(dsId)
    const isBooting = bootingIds.has(dsId)
    const nodeState = isRemoving ? 'removing…' : isBooting ? 'starting…' : state
    const nodeStatus = (isRemoving || isBooting) ? 'pending' : status
    nodes.push({ id: dsId, type: 'service', position: { x: actualStoreX, y },
      data: { name: def.name, port: def.port, state: nodeState, status: nodeStatus, meta: def.meta } })
  })

  // Consumer node (kafka → consumer → store)
  // Drive worker count from analytics.members (live) when kafkaState is available
  if (hasKafkaConsumer) {
    const lag = kafkaState?.analytics?.lag ?? m.kafka_consumer_lag
    const count = kafkaState?.analytics?.members ?? m.kafka_consumer_count ?? 6
    const consumerState = lag != null && lag > 0 ? `lag: ${lag}` : `${count} workers`
    const consumerStatus = lag > 1000 ? 'crit' : lag > 100 ? 'warn' : 'ok'
    nodes.push({
      id: 'consumer',
      type: 'service',
      position: { x: consumerX, y: 80 },
      data: {
        name: 'Consumer',
        port: '',
        state: consumerState,
        status: consumerStatus,
        meta: [`${count} workers`, 'drain to pg'],
      },
    })

    // Pub/sub consumer group 2 (fan-out) — only when pubsub is enabled
    const pubsubEnabled = kafkaState?.pubsub?.enabled
    if (pubsubEnabled) {
      const ps = kafkaState.pubsub
      const psLag = ps.lag ?? 0
      const psConsumed = ps.consumed ?? 0
      const psStatus = psLag > 1000 ? 'crit' : psLag > 100 ? 'warn' : 'ok'
      nodes.push({
        id: 'pubsub-consumer',
        type: 'pubsubConsumer',
        position: { x: consumerX, y: 80 + 130 },
        data: {
          name: 'Consumer Group 2',
          consumed: psConsumed,
          lag: psLag,
          status: psStatus,
          subtitle: 'pub/sub fan-out',
        },
      })
    }
  }

  // Running caches (cylinder shape, side branch)
  cacheIds.forEach((dsId, index) => {
    const def = DATASORE_DEFAULTS[dsId] || { name: dsId, port: '', meta: ['', ''] }
    const y = 80 + queueIds.length * 130 + storeIds.length * 130 + index * 130
    const { state, status } = dsState(dsId, m)
    const isRemoving = removingIds.has(dsId)
    const isBooting = bootingIds.has(dsId)
    const nodeState = isRemoving ? 'removing…' : isBooting ? 'starting…' : state
    const nodeStatus = (isRemoving || isBooting) ? 'pending' : status
    nodes.push({ id: dsId, type: 'cache', position: { x: queueX, y },
      data: { name: def.name, port: def.port, state: nodeState, status: nodeStatus, meta: def.meta } })
  })

  // Pending queues (inline dashed queue glyph — placed at queueX even if addable)
  pendingQueues.forEach((a, idx) => {
    const def = DATASORE_DEFAULTS[a.id] || { name: a.name, port: a.port, meta: ['', ''] }
    nodes.push({ id: a.id, type: 'queue', position: { x: queueX, y: 80 },
      data: {
        name: a.name, port: a.port,
        meta: [a.fixLabel || '', def.meta[1] || ''],
        fixLabel: a.fixLabel,
        booting: bootingIds.has(a.id),
        onAdd: (id) => onAddComponent(id),
      } })
  })

  // Pending caches (cylinder ghost)
  let pendingY = 80 + queueIds.length * 130 + storeIds.length * 130 + cacheIds.length * 130
  pendingCaches.forEach((a, idx) => {
    const def = DATASORE_DEFAULTS[a.id] || { name: a.name, port: a.port, meta: ['', ''] }
    nodes.push({ id: a.id, type: 'cache', position: { x: queueX, y: pendingY + idx * 130 },
      data: {
        name: a.name, port: a.port,
        meta: [a.fixLabel || '', def.meta[1] || ''],
        fixLabel: a.fixLabel,
        booting: bootingIds.has(a.id),
        onAdd: (id) => onAddComponent(id),
      } })
  })

  // Other pending (non-cache, non-queue) — stacked after everything
  pendingY = 80 + queueIds.length * 130 + storeIds.length * 130 + cacheIds.length * 130 + pendingCaches.length * 130
  pendingOthers.forEach((a, idx) => {
    const def = DATASORE_DEFAULTS[a.id] || { name: a.name, port: a.port, meta: ['', ''] }
    nodes.push({ id: a.id, type: 'ghost', position: { x: actualStoreX, y: pendingY + idx * 130 },
      data: {
        name: a.name, port: a.port,
        meta: [a.fixLabel || '', def.meta[1] || ''],
        booting: bootingIds.has(a.id),
        onAdd: (id) => onAddComponent(id),
      } })
  })

  return nodes
}

function buildEdges(metrics, manifest, scenario, runningComponents, kafkaState) {
  const pubsubEnabled = kafkaState?.pubsub?.enabled
  const m = metrics || {}
  const topology = manifest?.topology
  const baseIds = topology?.base || []
  const addables = topology?.addable || []
  const roles = topology?.roles || {}
  const kafkaTransient = (runningComponents || []).some(
    c => c === 'kafka:booting' || c === 'kafka:removing')
  const fullyRunningIds = (runningComponents || [])
    .filter(c => !c.endsWith(':booting') && !c.endsWith(':removing'))

  // Separate by role. Union base with fullyRunning to mirror buildNodes so the
  // edge to a just-added component renders even before the manifest catches up.
  const datastoreIds = [...new Set([...baseIds, ...fullyRunningIds])]
    .filter(id => id !== 'client' && id !== 'app')
  const queueIds = datastoreIds.filter(id => nodeRole(id, roles) === 'queue')
  const cacheIds = datastoreIds.filter(id => nodeRole(id, roles) === 'cache')
  const storeIds = datastoreIds.filter(id => id !== 'client' && id !== 'app'
    && nodeRole(id, roles) !== 'queue' && nodeRole(id, roles) !== 'cache')

  // Mirror buildNodes: a fullyRunning component is no longer "pending", so it
  // must not also get a dashed pending edge alongside its live edge.
  const pendingAddables = (addables || []).filter(a => !fullyRunningIds.includes(a.id))
  const pendingQueues = pendingAddables.filter(a => nodeRole(a.id, roles) === 'queue')
  const pendingCaches = pendingAddables.filter(a => nodeRole(a.id, roles) === 'cache')
  const pendingOthers = pendingAddables.filter(a =>
    nodeRole(a.id, roles) !== 'queue' && nodeRole(a.id, roles) !== 'cache')

  const hasAnyQueue = queueIds.length > 0 || pendingQueues.length > 0

  const dbActive = m.db_pool_used ?? m.db_connections_active
  const dbMax = m.db_pool_size ?? 100
  const dbStat = dbStatus(dbActive, dbMax)
  const dbEdgeColor = dbStat === 'crit' ? C.crit : dbStat === 'warn' ? C.warn : C.line3

  // stream_proc state0: direct sync writes label makes pool exhaustion obvious
  const streamProcSyncWrite = scenario === 'stream_proc' && queueIds.length === 0 && pendingQueues.length > 0
  const DS_EDGE_LABELS = {
    postgres: streamProcSyncWrite ? 'sync write (blocks pool)' : 'all queries',
    redis: 'cache lookup', kafka: 'events', cassandra: 'writes', elasticsearch: 'search', s3: 'objects',
  }

  const edges = [
    { id: 'c-a', source: 'client', target: 'app', type: 'custom', data: { label: 'HTTPS' }, style: { stroke: C.line3, strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed } },
  ]

  if (hasAnyQueue) {
    // ── Queue-inline pipeline: app → queue → store ──

    // Running queue edges
    for (const qId of queueIds) {
      edges.push({
        id: `a-${qId}`, source: 'app', target: qId, type: 'custom',
        data: { label: 'produce events' },
        style: { stroke: C.line3, strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed },
      })
      if (qId === 'kafka' && !kafkaTransient) {
        // Kafka → Consumer → stores (batch write). Skipped while kafka is
        // still booting / being removed — the consumer node isn't rendered then.
        edges.push({
          id: `${qId}-consumer`, source: qId, target: 'consumer', type: 'custom',
          data: { label: 'events' },
          style: { stroke: C.line3, strokeWidth: 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed },
        })
        for (const sId of storeIds) {
          edges.push({
            id: `consumer-${sId}`, source: 'consumer', target: sId, type: 'custom',
            data: { label: 'batch write' },
            style: { stroke: dbEdgeColor, strokeWidth: 1.5 },
            markerEnd: { type: MarkerType.ArrowClosed },
          })
        }
        // Pub/sub consumer group 2 (fan-out) — same topic, independent consumer group
        if (pubsubEnabled) {
          edges.push({
            id: `${qId}-pubsub-consumer`, source: qId, target: 'pubsub-consumer', type: 'custom',
            data: { label: 'events (fan-out)' },
            style: { stroke: C.accent, strokeWidth: 1.5, strokeDasharray: '4 3' },
            markerEnd: { type: MarkerType.ArrowClosed },
          })
          for (const sId of storeIds) {
            edges.push({
              id: `pubsub-consumer-${sId}`, source: 'pubsub-consumer', target: sId, type: 'custom',
              data: { label: 'batch write' },
              style: { stroke: C.accent, strokeWidth: 1, strokeDasharray: '4 3' },
              markerEnd: { type: MarkerType.ArrowClosed },
            })
          }
        }
      } else if (qId !== 'kafka') {
        for (const sId of storeIds) {
          edges.push({
            id: `${qId}-${sId}`, source: qId, target: sId, type: 'custom',
            data: { label: 'consumer drains' },
            style: { stroke: dbEdgeColor, strokeWidth: 1.5 },
            markerEnd: { type: MarkerType.ArrowClosed },
          })
        }
      }
    }

    // Pending queue (dashed) inline edges
    for (const pq of pendingQueues) {
      edges.push({
        id: `a-${pq.id}-pending`, source: 'app', target: pq.id, type: 'custom',
        data: { label: pq.fixLabel || 'Add' },
        style: { stroke: C.line3, strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed },
      })
      for (const sId of storeIds) {
        edges.push({
          id: `${pq.id}-${sId}-pending`, source: pq.id, target: sId, type: 'custom',
          data: { label: '' },
          style: { stroke: C.line3, strokeWidth: 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed },
        })
      }
    }

    // Omit direct app→store edges (data flows through the queue)
  } else {
    // ── No queue: direct app→store, existing behaviour ──

    // Edges from app to each running datastore (generic, topology-driven)
    for (const dsId of datastoreIds) {
      const isPostgres = dsId === 'postgres'
      const hasRedisInTopo = datastoreIds.includes('redis')
      const label = isPostgres ? (hasRedisInTopo ? 'cache miss' : 'all queries') : (DS_EDGE_LABELS[dsId] || 'data')
      const strokeWidth = isPostgres && !hasRedisInTopo ? 2 : 1.5
      edges.push({ id: `a-${dsId}`, source: 'app', target: dsId, type: 'custom',
        data: { label },
        style: { stroke: isPostgres ? dbEdgeColor : C.line3, strokeWidth },
        markerEnd: { type: MarkerType.ArrowClosed } })
    }

    // Pending edges for addable components (dashed, labeled pipe)
    for (const a of addables) {
      edges.push({ id: `a-${a.id}-pending`, source: 'app', target: a.id, type: 'custom',
        data: { label: a.fixLabel || 'Add' },
        style: { stroke: C.line3, strokeWidth: 1.5 },
        markerEnd: { type: MarkerType.ArrowClosed } })
    }
  }

  // ── Cache edges (always direct from app — side branch, regardless of queue) ──
  for (const cId of cacheIds) {
    edges.push({
      id: `a-${cId}`, source: 'app', target: cId, type: 'custom',
      data: { label: 'cache lookup' },
      style: { stroke: C.line3, strokeWidth: 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed },
    })
  }

  // Pending cache edges (side branch dashed)
  for (const pc of pendingCaches) {
    edges.push({
      id: `a-${pc.id}-pending`, source: 'app', target: pc.id, type: 'custom',
      data: { label: pc.fixLabel || 'Add' },
      style: { stroke: C.line3, strokeWidth: 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed },
    })
  }

  return edges
}

function footerMessage(metrics, scenario) {
  if (!metrics) return { text: 'waiting for metrics…', color: C.ink4 }
  if (metrics.error) return { text: metrics.error, color: C.warn }
  const dbPct = (metrics.db_pool_used ?? metrics.db_connections_active ?? 0) / (metrics.db_pool_size ?? 100)
  const dbWaiting = metrics.db_connections_waiting ?? 0

  // Stream processing scenario: show kafka-aware messages
  if (scenario === 'stream_proc') {
    const lag = metrics.kafka_consumer_lag
    if (lag != null) {
      // Kafka is running
      if (lag > 5000) return { text: `consumer lag ${lag} — falling behind`, color: C.crit }
      if (lag > 500) return { text: `consumer lag ${lag} — draining`, color: C.warn }
      return { text: lag === 0 ? 'kafka draining — lag zero' : `kafka healthy — lag ${lag}`, color: C.ok }
    }
    // No kafka yet (state0_baseline)
    if (dbPct >= 0.9 || dbWaiting > 0) return { text: 'sync writes blocking — add Kafka to decouple', color: C.crit }
    if (dbPct >= 0.6) return { text: 'pool pressure — each write holds a connection', color: C.warn }
    return { text: 'sync writes to Postgres — pool will saturate under load', color: C.ink3 }
  }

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
  const [kafkaState, setKafkaState] = useState(null)

  // keep background dot color in sync with data-theme changes
  useEffect(() => {
    const update = () => setBgDotColor(readCSSVar('--border'))
    const mo = new MutationObserver(update)
    mo.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => mo.disconnect()
  }, [])

  const removable = getRemovableServices(scenario, currentState)

  const initNodes = buildNodes(traffic, metrics, manifest, onTransitionState, onAddComponent, runningComponents, kafkaState)
  const initEdges = buildEdges(metrics, manifest, scenario, runningComponents, kafkaState)
  const [nodes, setNodes, onNodesChange] = useNodesState(initNodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState(initEdges)

  useEffect(() => {
    setNodes(prev => {
      const fresh = buildNodes(traffic, metrics, manifest, onTransitionState, onAddComponent, runningComponents, kafkaState)
      return fresh.map(fn => {
        const existing = prev.find(p => p.id === fn.id)
        // Replace data wholesale — do NOT merge stale keys. A node that
        // transitions ghost→running drops fixLabel/onAdd/booting because the
        // fresh data omits them; a shallow merge would leak them and keep
        // showing "Add …"/starting affordances on a live node.
        if (existing) return { ...existing, type: fn.type, position: existing.position, data: fn.data }
        return fn
      })
    })
    setEdges(buildEdges(metrics, manifest, scenario, runningComponents, kafkaState))
  }, [metrics, traffic, currentState, addableComponents, runningComponents, manifest, onTransitionState, onAddComponent, scenario, kafkaState])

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
    // Dynamically-added components (in-place add) use in-place removal
    const isDynamic = runningComponents.some(c => c === id || c.startsWith(id + ':'))
    if (isDynamic && onRemoveComponent) {
      onRemoveComponent(id)
      setNodes(curr => curr.filter(n => n.id !== id))
      setEdges(curr => curr.filter(e => e.source !== id && e.target !== id))
      return
    }
    // State-transition-based services use full teardown
    const svc = removable.find(s => s.id === id)
    if (svc) {
      onTransitionState(svc.removeState)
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
      },
    })),
    [nodes, handleNodeDelete, currentState, fullyRunning, scenario]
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


  return (
    <div className="h-full flex flex-col bg-bg0">
      {/* Toolbar */}
      <div className="px-4 py-2 bg-bg1 border-b border-line1 flex gap-2 items-center">
        {(manifest?.topology?.addable?.length > 0) && (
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
                  {(manifest?.topology?.addable || []).map(a => (
                    <button
                      key={a.id}
                      onClick={() => {
                        setAddAnchor(null)
                        onAddComponent(a.id)
                      }}
                      className="flex items-center gap-3 px-4 py-2 w-full text-left hover:bg-bg2 transition-colors"
                    >
                      <span className="font-mono text-[0.8125rem] text-ink2">{a.name}</span>
                      <span className="font-mono text-[0.625rem] text-ink4">{a.port}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {transitioning && (
          <div className="font-mono text-[0.625rem] text-warn flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 rounded-full animate-spin" style={{ border: '2px solid rgba(251,191,36,0.2)', borderTopColor: C.warn }} />
            switching infrastructure…
          </div>
        )}
        <div className="ml-auto font-mono text-[0.625rem] text-ink4">
          {(manifest?.topology?.addable?.length > 0) ? 'add service to fix · × to remove' : 'live infrastructure · click to inspect'}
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
        {(() => { const f = footerMessage(metrics, scenario); return (<>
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
        onKafkaStateChange={setKafkaState}
      />
    </div>
  )
}
