import { useState, useEffect, useRef } from 'react'
import { C } from '../theme'

export default function ConceptBootPage({ concept, sessionId, bootError, onRetry, onLaunch, onBack }) {
  const [logLines, setLogLines] = useState([])
  const flushedRef = useRef(false)
  const timeoutsRef = useRef([])

  const steps = [
    { key: 'init', text: '▶  initializing session...', color: C.ink3 },
    { key: 'postgres', text: '✓  postgres         up', color: C.ok },
    { key: 'app', text: '✓  app server        up', color: C.ok },
  ]
  if (concept?.stack?.includes('redis')) {
    steps.push({ key: 'redis', text: '✓  redis            up', color: C.ok })
  }
  steps.push({ key: 'metrics', text: '✓  metrics           streaming', color: C.ok })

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
    const delays = [0, 1200, 2200, 3000, 4000]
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
    <div className="flex h-full items-center justify-center" style={{ background: C.bg0 }}>
      <div className="w-full max-w-[680px] relative px-4">
        <button
          onClick={onBack}
          className="bg-transparent border-none cursor-pointer text-ink3 font-mono text-[0.8125rem] p-0 mb-5 block hover:text-ink1"
        >
          ← back to catalog
        </button>

        <div className="rounded-xl p-6 sm:p-7" style={{ background: C.bg1, border: `1px solid ${C.line1}` }}>
          <div className="flex items-center gap-3 mb-2">
            <div className="font-['IBM_Plex_Sans'] text-2xl font-semibold text-ink1 leading-tight">
              {concept?.title || concept?.slug}
            </div>
            {concept?.tier && (
              <div
                className="font-mono text-[0.6875rem] uppercase rounded px-2 leading-5"
                style={{ color: C.accent, background: C.accentSoft, border: `1px solid ${C.accentLine}` }}
              >
                {concept.tier}
              </div>
            )}
          </div>
          <div className="font-['IBM_Plex_Sans'] text-[0.9375rem] text-ink2 leading-relaxed mb-4">
            {concept?.desc}
          </div>
          {concept?.stack && concept.stack.length > 0 && (
            <div className="flex gap-1.5 mb-3 flex-wrap">
              {concept.stack.map(s => (
                <span
                  key={s}
                  className="font-mono text-[0.6875rem] uppercase rounded px-2 leading-5"
                  style={{ color: C.ink3, background: C.bg2, border: `1px solid ${C.line2}` }}
                >
                  {s}
                </span>
              ))}
            </div>
          )}
          <div className="font-mono text-[0.6875rem] text-ink4">
            vehicle: {concept?.vehicle}  ·  scenario: {concept?.scenario}
          </div>
        </div>

        <div
          className="rounded-lg mt-3 overflow-hidden"
          style={{ background: C.bg2, border: `1px solid ${C.line2}` }}
        >
          <div
            className="flex items-center justify-between px-3 py-2"
            style={{ borderBottom: `1px solid ${C.line1}` }}
          >
            <div className="font-mono text-[0.6875rem] text-ink3 uppercase">
              session boot
            </div>
            <div
              className="w-2 h-2 rounded-full"
              style={{
                background: bootError ? C.crit : C.ok,
                animation: booting ? 'bootPulse 1s ease-in-out infinite' : 'none',
              }}
            />
          </div>
          <div className="font-mono text-xs text-ink2 leading-[1.8] p-4">
            {logLines.map((line, i) => (
              <div key={i} className="whitespace-pre" style={{ color: line.color }}>
                {line.key === 'init' && booting ? `${line.text}▮` : line.text}
              </div>
            ))}
          </div>
        </div>

        <button
          onClick={sessionId ? onLaunch : bootError ? onRetry : undefined}
          disabled={!sessionId && !bootError}
          className="mt-3 w-full font-mono text-sm font-medium py-3 rounded-lg text-center border-none transition-colors duration-150"
          style={{
            cursor: sessionId ? 'pointer' : bootError ? 'pointer' : 'not-allowed',
            background: sessionId ? C.accent : bootError ? C.crit : C.line1,
            color: sessionId ? '#fff' : bootError ? '#fff' : C.ink4,
            border: sessionId ? 'none' : bootError ? 'none' : `1px solid ${C.line2}`,
          }}
          onMouseEnter={sessionId ? (e) => { e.currentTarget.style.background = '#4b8fd9' } : bootError ? (e) => { e.currentTarget.style.background = '#e06060' } : undefined}
          onMouseLeave={sessionId ? (e) => { e.currentTarget.style.background = C.accent } : bootError ? (e) => { e.currentTarget.style.background = C.crit } : undefined}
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
