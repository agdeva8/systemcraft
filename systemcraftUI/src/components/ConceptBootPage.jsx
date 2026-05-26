import { useState, useEffect, useRef } from 'react'
import { Box } from '@mui/material'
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
    <Box sx={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', bgcolor: C.bg0 }}>
      <Box sx={{ width: '100%', maxWidth: 680, position: 'relative', px: 2 }}>
        <Box
          component="button"
          onClick={onBack}
          sx={{ background: 'none', border: 'none', cursor: 'pointer', color: C.ink4, fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem', p: 0, mb: 2, display: 'block', '&:hover': { color: C.ink2 } }}
        >
          ← back
        </Box>

        <Box sx={{ bgcolor: C.bg1, border: `1px solid ${C.line1}`, borderRadius: 1, p: 3 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1 }}>
            <Box sx={{ fontFamily: '"IBM Plex Sans", sans-serif', fontSize: '1.25rem', fontWeight: 500, color: C.ink1 }}>
              {concept?.title || concept?.slug}
            </Box>
            {concept?.tier && (
              <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.accent, bgcolor: C.accentSoft, border: `1px solid ${C.accentLine}`, borderRadius: 0.5, px: 1, lineHeight: '20px', textTransform: 'uppercase' }}>
                {concept.tier}
              </Box>
            )}
          </Box>
          <Box sx={{ fontFamily: '"IBM Plex Sans", sans-serif', fontSize: '0.875rem', color: C.ink3, mb: 2 }}>
            {concept?.desc}
          </Box>
          {concept?.stack && concept.stack.length > 0 && (
            <Box sx={{ display: 'flex', gap: 0.75, mb: 1.5, flexWrap: 'wrap' }}>
              {concept.stack.map(s => (
                <Box key={s} sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, bgcolor: C.bg2, border: `1px solid ${C.line2}`, borderRadius: 0.5, px: 1, lineHeight: '20px', textTransform: 'uppercase' }}>
                  {s}
                </Box>
              ))}
            </Box>
          )}
          <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink4 }}>
            vehicle: {concept?.vehicle}  ·  scenario: {concept?.scenario}
          </Box>
        </Box>

        <Box sx={{ bgcolor: C.bg2, border: `1px solid ${C.line2}`, borderRadius: 1, mt: 1.5, overflow: 'hidden' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 1.5, py: 1, borderBottom: `1px solid ${C.line1}` }}>
            <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, textTransform: 'uppercase' }}>
              session boot
            </Box>
            <Box sx={{
              width: 8, height: 8, borderRadius: '50%',
              bgcolor: bootError ? C.crit : C.ok,
              animation: booting ? 'bootPulse 1s ease-in-out infinite' : 'none',
            }} />
          </Box>
          <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem', color: C.ink2, lineHeight: 1.8, p: 2 }}>
            {logLines.map((line, i) => (
              <Box key={i} sx={{ color: line.color, whiteSpace: 'pre' }}>
                {line.key === 'init' && booting ? `${line.text}▮` : line.text}
              </Box>
            ))}
          </Box>
        </Box>

        <Box
          component="button"
          onClick={sessionId ? onLaunch : bootError ? onRetry : undefined}
          sx={{
            mt: 1, width: '100%', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem',
            py: 1.25, borderRadius: 1, textAlign: 'center', border: 'none',
            cursor: sessionId ? 'pointer' : bootError ? 'pointer' : 'not-allowed',
            bgcolor: sessionId ? C.accent : bootError ? C.crit : C.line1,
            color: sessionId ? '#fff' : bootError ? '#fff' : C.ink4,
            border: sessionId ? 'none' : bootError ? 'none' : `1px solid ${C.line2}`,
            '&:hover': sessionId ? { bgcolor: '#4b8fd9' } : bootError ? { bgcolor: '#e06060' } : undefined,
          }}
        >
          {sessionId ? 'Launch Scenario →' : bootError ? 'session failed — Retry' : '⏳  launching environment...'}
        </Box>

        <style>{`
          @keyframes bootPulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.2; }
          }
        `}</style>
      </Box>
    </Box>
  )
}
