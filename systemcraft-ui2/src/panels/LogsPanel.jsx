import { useState, useEffect, useRef, useCallback } from 'react'
import { Search, X, Play, Pause } from 'lucide-react'
import { logsEventSource } from '../lib/api'
import { C } from '../theme'

const LEVEL_COLORS = {
  ERROR: '#ef4444',
  WARNING: '#f59e0b',
  WARN: '#f59e0b',
  INFO: '#93c5fd',
  DEBUG: '#6b7280',
}
const LEVEL_BG = {
  ERROR: 'rgba(239,68,68,0.12)',
  WARNING: 'rgba(245,158,11,0.10)',
  WARN: 'rgba(245,158,11,0.10)',
}

function LogLine({ entry }) {
  const ts = new Date(entry.ts * 1000)
  const time = ts.toLocaleTimeString('en-US', { hour12: false })
  const ms = String(ts.getMilliseconds()).padStart(3, '0')
  const level = entry.level || 'INFO'
  const color = LEVEL_COLORS[level] || LEVEL_COLORS.INFO
  const bg = LEVEL_BG[level]

  return (
    <div
      className="flex gap-2 px-3 py-[0.15rem] font-mono text-[0.64rem] leading-[1.55] min-h-[20px] border-b border-white/[0.02] hover:bg-white/[0.04]"
      style={{ backgroundColor: bg || 'transparent' }}
    >
      <div className="text-ink3 shrink-0 min-w-[72px] select-none">
        {time}.<span style={{ fontSize: '0.52rem' }}>{ms}</span>
      </div>
      <div
        className="shrink-0 min-w-[52px] font-bold text-[0.58rem] tracking-[0.06em] select-none"
        style={{ color }}
      >
        {level}
      </div>
      <div className="text-ink1 break-all flex-1">
        {entry.t || entry.level}
      </div>
    </div>
  )
}

export default function LogsPanel({ sessionId }) {
  const [logs, setLogs] = useState([])
  const [grep, setGrep] = useState('')
  const [grepInput, setGrepInput] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regexMode, setRegexMode] = useState(false)
  const [paused, setPaused] = useState(false)
  const [streamActive, setStreamActive] = useState(false)
  const containerRef = useRef(null)
  const esRef = useRef(null)
  const bufferRef = useRef([])
  const MAX_LINES = 2000
  const pausedRef = useRef(false)

  useEffect(() => { pausedRef.current = paused }, [paused])

  // Start log stream
  useEffect(() => {
    if (!sessionId) return
    setStreamActive(true)
    const es = logsEventSource(sessionId, grep, caseSensitive, regexMode)
    esRef.current = es

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.error || !data.logs?.length) return
        if (pausedRef.current) {
          bufferRef.current.push(...data.logs)
        } else {
          setLogs(prev => {
            const merged = [...prev, ...data.logs]
            return merged.slice(-MAX_LINES)
          })
        }
      } catch {}
    }
    es.onerror = () => setStreamActive(false)
    es.onopen = () => setStreamActive(true)
    return () => es.close()
  }, [sessionId, grep, caseSensitive, regexMode])

  // Flush buffer when unpausing
  useEffect(() => {
    if (!paused && bufferRef.current.length) {
      setLogs(prev => {
        const merged = [...prev, ...bufferRef.current]
        bufferRef.current = []
        return merged.slice(-MAX_LINES)
      })
    }
  }, [paused])

  // Auto-scroll
  useEffect(() => {
    if (paused) return
    const el = containerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [logs, paused])

  const applyGrep = useCallback(() => {
    setGrep(grepInput.trim())
  }, [grepInput])

  const clearGrep = useCallback(() => {
    setGrepInput('')
    setGrep('')
  }, [])

  const handleKeyDown = useCallback((e) => {
    if (e.key === 'Enter') applyGrep()
    if (e.key === 'Escape') { setGrepInput(''); setGrep('') }
  }, [applyGrep])

  const togglePause = useCallback(() => {
    setPaused(p => !p)
  }, [])

  return (
    <div className="h-full flex flex-col" style={{ backgroundColor: '#0b0d14' }}>
      {/* Toolbar */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-line1 bg-bg1">
        <Search size={14} className="text-ink3 shrink-0" />
        <div className="flex-1 min-w-[120px] relative">
          <input
            value={grepInput}
            onChange={e => setGrepInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="grep logs… (enter)"
            className="w-full font-mono text-[0.68rem] bg-bg0 text-ink1 h-7 px-2 border border-line2 rounded outline-none focus:border-accent transition-colors"
            style={{
              paddingRight: grepInput ? '24px' : undefined,
            }}
          />
          {grepInput && (
            <button
              onClick={clearGrep}
              className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-ink4 hover:text-ink2"
              title="Clear"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {grep && (
          <div className="font-mono text-[0.55rem] text-accent shrink-0 whitespace-nowrap">
            /{grep}/
          </div>
        )}

        <label className="flex items-center gap-1 shrink-0 cursor-pointer m-0 select-none">
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={e => setCaseSensitive(e.target.checked)}
            className="sr-only peer"
          />
          <div className="w-4 h-4 rounded border border-line2 flex items-center justify-center peer-checked:border-accent transition-colors"
            style={{ backgroundColor: caseSensitive ? C.accentSoft : 'transparent' }}
          />
          <span className="font-mono text-[0.6rem]" style={{ color: caseSensitive ? C.accent : C.ink3 }}>Aa</span>
        </label>

        <label className="flex items-center gap-1 shrink-0 cursor-pointer m-0 select-none">
          <input
            type="checkbox"
            checked={regexMode}
            onChange={e => setRegexMode(e.target.checked)}
            className="sr-only peer"
          />
          <div className="w-4 h-4 rounded border border-line2 flex items-center justify-center peer-checked:border-accent transition-colors"
            style={{ backgroundColor: regexMode ? C.accentSoft : 'transparent' }}
          />
          <span className="font-mono text-[0.6rem]" style={{ color: regexMode ? C.accent : C.ink3 }}>.*</span>
        </label>

        <div className="font-mono text-[0.55rem] text-ink3 shrink-0">
          {logs.length.toLocaleString()} lines
        </div>

        <div
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ backgroundColor: streamActive ? C.ok : C.crit }}
        />

        <button
          onClick={togglePause}
          className="p-0.5 rounded shrink-0"
          style={{ color: paused ? C.warn : C.ink3 }}
          title={paused ? 'Resume' : 'Pause'}
        >
          {paused ? <Play size={16} /> : <Pause size={16} />}
        </button>
      </div>

      {/* Log lines */}
      <div
        ref={containerRef}
        className="flex-1 overflow-auto min-h-0"
        style={{
          scrollbarWidth: 'thin',
          scrollbarColor: `${C.line2} transparent`,
        }}
      >
        {logs.length === 0 && (
          <div className="p-3 font-mono text-[0.7rem] text-ink3 text-center">
            waiting for logs…
          </div>
        )}
        {logs.map((entry, i) => (
          <LogLine key={`${entry.ts}-${i}`} entry={entry} />
        ))}
      </div>

      {paused && bufferRef.current.length > 0 && (
        <div
          className="shrink-0 px-3 py-1 font-mono text-[0.6rem] text-bg0 bg-warn font-bold cursor-pointer"
          onClick={togglePause}
        >
          PAUSED — {bufferRef.current.length} new lines buffered (click to resume)
        </div>
      )}
    </div>
  )
}
