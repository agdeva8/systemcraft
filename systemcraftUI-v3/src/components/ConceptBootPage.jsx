import { useState, useEffect, useRef } from 'react'
import { C } from '../theme'

export default function ConceptBootPage({ concept, sessionId, bootError, onRetry, onLaunch, onBack }) {
  const [logLines, setLogLines] = useState([])
  const flushedRef = useRef(false)
  const timeoutsRef = useRef([])

  const steps = [
    { key: 'init', text: '▶  initializing session...', color: C.ink3 },
    { key: 'app', text: '✓  app server        up', color: C.ok },
    ...(concept?.stack || []).map(s => ({ key: s, text: `✓  ${s.padEnd(17)}up`, color: C.ok })),
    { key: 'metrics', text: '✓  metrics           streaming', color: C.ok },
  ]

  const clearPending = () => {
    timeoutsRef.current.forEach(clearTimeout)
    timeoutsRef.current = []
  }

  const flushRemaining = () => {
    if (flushedRef.current) return
    flushedRef.current = true
    clearPending()
    setLogLines(prev => {
      const existing = new Set(prev.map(l => l.key))
      const missing = steps.filter(s => !existing.has(s.key))
      return [...prev, ...missing, { key: 'ready', text: '─── ready ──────────────────', color: C.accent }]
    })
  }

  useEffect(() => {
    if (flushedRef.current) return
    const delays = steps.map((_, i) => i * 1000 + (i > 0 ? 200 : 0))
    steps.forEach((step, i) => {
      const tid = setTimeout(() => {
        if (flushedRef.current) return
        setLogLines(prev => prev.some(l => l.key === step.key) ? prev : [...prev, step])
      }, delays[i])
      timeoutsRef.current.push(tid)
    })
    return clearPending
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (sessionId && !flushedRef.current) {
      flushRemaining()
    }
  }, [sessionId]) // eslint-disable-line react-hooks/exhaustive-deps

  const booting = !sessionId && !bootError

  return (
    <div className="flex h-full justify-center" style={{ background: 'var(--bg)' }}>
      <div className="w-full max-w-[680px] h-full flex flex-col px-4 py-6">
        {/* Scrollable content */}
        <div className="flex-1 min-h-0 overflow-y-auto">
        <button
          onClick={onBack}
          className="bg-transparent border-none cursor-pointer sc-meta p-0 mb-5 block hover:text-ink1"
          style={{ color: 'var(--ink-3)' }}
        >
          ← back to catalog
        </button>

        {/* Concept info card */}
        <div className="sc-card p-5 sm:p-6" style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
            <div className="sc-card-title" style={{ fontSize: '1.25rem' }}>
              {concept?.title || concept?.slug}
            </div>
            {concept?.tier && (
              <span className={`sc-badge ${concept.tier === 'T1' ? 'sc-badge--t1' : concept.tier === 'T2' ? 'sc-badge--t2' : 'sc-badge--t3'}`}>
                {concept.tier}
              </span>
            )}
          </div>
          <div className="sc-body-sm" style={{ color: 'var(--ink-2)', marginBottom: 12 }}>
            {concept?.desc}
          </div>
          {concept?.blurb && (
            <div className="sc-body-sm" style={{ color: 'var(--ink-2)', marginBottom: 10, lineHeight: 1.6 }}>
              {concept.blurb}
            </div>
          )}
          {concept?.sample_event && Object.keys(concept.sample_event).length > 0 && (
            <div className="sc-card" style={{
              padding: '10px 12px', marginBottom: 10,
              background: 'var(--surface-2)', border: '1px solid var(--border)',
            }}>
              <div className="sc-label" style={{ fontSize: '0.6875rem', letterSpacing: '0.06em', marginBottom: 6 }}>
                Sample event
              </div>
              <pre className="sc-code" style={{
                fontSize: '0.6875rem', lineHeight: 1.6, margin: 0,
                whiteSpace: 'pre-wrap', color: 'var(--ink-2)',
              }}>{JSON.stringify(concept.sample_event, null, 2)}</pre>
            </div>
          )}
          {concept?.stack && concept.stack.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              {concept.stack.map(s => (
                <span key={s} className="sc-tag" data-tech={s.toLowerCase()}>{s}</span>
              ))}
            </div>
          )}
          <div className="sc-meta" style={{ fontSize: '0.6875rem' }}>
            vehicle: {concept?.vehicle}  ·  scenario: {concept?.scenario}
          </div>
        </div>

        {/* Boot terminal */}
        <div style={{
          borderRadius: 'var(--radius-md)', overflow: 'hidden',
          background: 'var(--surface-2)', border: '1px solid var(--border)',
        }}>
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '8px 12px', borderBottom: '1px solid var(--border)',
          }}>
            <span className="sc-label" style={{ fontSize: '0.6875rem', letterSpacing: '0.06em' }}>session boot</span>
            <span style={{
              width: 8, height: 8, borderRadius: '50%',
              background: bootError ? 'var(--crit)' : 'var(--ok)',
              animation: booting ? 'sc-pulse 1s ease-in-out infinite' : 'none',
              flexShrink: 0,
            }} />
          </div>
          <div className="sc-code" style={{ fontSize: '0.75rem', lineHeight: 1.8, padding: 16 }}>
            {logLines.map((line, i) => (
              <div key={i} className="whitespace-pre" style={{ color: line.color }}>
                {line.key === 'init' && booting ? `${line.text}▮` : line.text}
              </div>
            ))}
          </div>
        </div>
        </div>
        {/* /Scrollable content */}

        {/* Action button — pinned to bottom */}
        <button
          onClick={sessionId ? onLaunch : bootError ? onRetry : undefined}
          disabled={!sessionId && !bootError}
          className="sc-btn shrink-0"
          style={{
            width: '100%', marginTop: 12, justifyContent: 'center', fontSize: '0.875rem',
            cursor: sessionId || bootError ? 'pointer' : 'not-allowed',
            background: sessionId ? 'var(--accent)' : bootError ? 'var(--crit)' : 'var(--border)',
            color: sessionId || bootError ? 'var(--accent-ink)' : 'var(--ink-4)',
            border: sessionId || bootError ? 'none' : '1px solid var(--border-2)',
            boxShadow: sessionId ? 'var(--shadow-accent)' : 'none',
          }}
          onMouseEnter={(e) => {
            if (sessionId) e.currentTarget.style.background = 'var(--accent-hover)'
            else if (bootError) e.currentTarget.style.background = 'color-mix(in srgb, var(--crit) 80%, white)'
          }}
          onMouseLeave={(e) => {
            if (sessionId) e.currentTarget.style.background = 'var(--accent)'
            else if (bootError) e.currentTarget.style.background = 'var(--crit)'
          }}
        >
          {sessionId ? 'Launch Scenario →' : bootError ? 'session failed — Retry' : '⏳  launching environment...'}
        </button>

        <style>{`
          @keyframes bootPulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.2; }
          }
        `}</style>
      </div>
    </div>
  )
}
