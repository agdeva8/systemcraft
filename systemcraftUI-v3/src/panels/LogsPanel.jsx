import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  X, Play, Pause, ChevronUp, ChevronDown,
  CaseSensitive, Regex, WholeWord, Trash2,
} from 'lucide-react'
import { logsEventSource } from '../lib/api'
import { C } from '../theme'

const LEVEL_COLORS = {
  ERROR: 'var(--crit)',
  WARNING: 'var(--warn)',
  WARN: 'var(--warn)',
  INFO: 'var(--accent)',
  DEBUG: 'var(--ink-4)',
}
const LEVEL_BG = {
  ERROR: 'color-mix(in srgb, var(--crit) 12%, transparent)',
  WARNING: 'color-mix(in srgb, var(--warn) 10%, transparent)',
  WARN: 'color-mix(in srgb, var(--warn) 10%, transparent)',
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildMatcher(query, caseSensitive, regexMode, wholeWord) {
  const q = query.trim()
  if (!q) return null
  if (regexMode) {
    try {
      const flags = caseSensitive ? 'g' : 'gi'
      return { kind: 'regex', re: new RegExp(q, flags) }
    } catch {
      return null
    }
  }
  if (wholeWord) {
    const escaped = escapeRegex(q)
    try {
      const flags = caseSensitive ? 'g' : 'gi'
      return { kind: 'regex', re: new RegExp('\\b' + escaped + '\\b', flags) }
    } catch {
      // fall through to plain if regex construction fails
    }
  }
  return {
    kind: 'plain',
    term: caseSensitive ? q : q.toLowerCase(),
    caseSensitive,
  }
}

function lineMatches(text, matcher) {
  if (!matcher) return true
  if (matcher.kind === 'regex') {
    const re = new RegExp(matcher.re.source, matcher.re.flags)
    return re.test(text)
  }
  const hay = matcher.caseSensitive ? text : text.toLowerCase()
  return hay.includes(matcher.term)
}

function highlightText(text, matcher, activeRange) {
  if (!matcher) return text
  const parts = []
  if (matcher.kind === 'regex') {
    const re = new RegExp(matcher.re.source, matcher.re.flags)
    let last = 0
    let m
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) parts.push({ text: text.slice(last, m.index), hit: false })
      const start = m.index
      const end = m.index + m[0].length
      const active = activeRange && activeRange.start === start && activeRange.end === end
      parts.push({ text: m[0], hit: true, active })
      last = end
      if (m[0].length === 0) {
        re.lastIndex++
        if (re.lastIndex > text.length) break
      }
    }
    if (last < text.length) parts.push({ text: text.slice(last), hit: false })
    return parts
  }
  const term = matcher.term
  const hay = matcher.caseSensitive ? text : text.toLowerCase()
  let idx = 0
  let pos = hay.indexOf(term, idx)
  while (pos !== -1) {
    if (pos > idx) parts.push({ text: text.slice(idx, pos), hit: false })
    const end = pos + term.length
    const active = activeRange && activeRange.start === pos && activeRange.end === end
    parts.push({ text: text.slice(pos, end), hit: true, active })
    idx = end
    pos = hay.indexOf(term, idx)
  }
  if (idx < text.length) parts.push({ text: text.slice(idx), hit: false })
  return parts.length ? parts : [{ text, hit: false }]
}

function collectMatches(logs, matcher) {
  if (!matcher) return []
  const out = []
  logs.forEach((entry, lineIdx) => {
    const text = entry.t || entry.level || ''
    if (matcher.kind === 'regex') {
      const re = new RegExp(matcher.re.source, matcher.re.flags)
      let m
      while ((m = re.exec(text)) !== null) {
        out.push({ lineIdx, start: m.index, end: m.index + m[0].length })
        if (m[0].length === 0) {
          re.lastIndex++
          if (re.lastIndex > text.length) break
        }
      }
    } else {
      const hay = matcher.caseSensitive ? text : text.toLowerCase()
      let pos = hay.indexOf(matcher.term)
      while (pos !== -1) {
        out.push({ lineIdx, start: pos, end: pos + matcher.term.length })
        pos = hay.indexOf(matcher.term, pos + 1)
      }
    }
  })
  return out
}

function LogLine({ entry, matcher, activeRange }) {
  const ts = new Date(entry.ts * 1000)
  const time = ts.toLocaleTimeString('en-US', { hour12: false })
  const ms = String(ts.getMilliseconds()).padStart(3, '0')
  const level = entry.level || 'INFO'
  const color = LEVEL_COLORS[level] || LEVEL_COLORS.INFO
  const bg = LEVEL_BG[level]
  const text = entry.t || entry.level
  const chunks = highlightText(text, matcher, activeRange)

  return (
    <div
      data-log-line
      className="flex gap-2 px-3 py-[0.15rem] font-mono text-[0.64rem] leading-[1.55] min-h-[20px] bg-[var(--row-bg)] hover:bg-bg2"
      style={{
        '--row-bg': bg || 'transparent',
        borderBottom: '1px solid color-mix(in srgb, var(--border) 25%, transparent)',
      }}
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
        {Array.isArray(chunks)
          ? chunks.map((c, i) =>
              c.hit ? (
                <mark
                  key={i}
                  className="rounded-sm px-0"
                  style={{
                    background: c.active
                      ? 'color-mix(in srgb, var(--warn) 55%, transparent)'
                      : 'color-mix(in srgb, var(--accent) 35%, transparent)',
                    color: 'inherit',
                  }}
                >
                  {c.text}
                </mark>
              ) : (
                <span key={i}>{c.text}</span>
              )
            )
          : chunks}
      </div>
    </div>
  )
}

const FIND_BTN =
  'p-0.5 rounded shrink-0 flex items-center justify-center transition-colors hover:bg-bg2 disabled:opacity-35 disabled:pointer-events-none'

export default function LogsPane({ sessionId }) {
  const [logs, setLogs] = useState([])
  const [query, setQuery] = useState('')
  const [grep, setGrep] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [regexMode, setRegexMode] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [paused, setPaused] = useState(false)
  const [streamActive, setStreamActive] = useState(false)
  const searchInputRef = useRef(null)
  const [matchIdx, setMatchIdx] = useState(0)
  const [bufferCount, setBufferCount] = useState(0)

  const containerRef = useRef(null)
  const bufferRef = useRef([])
  const pausedRef = useRef(false)
  const MAX_LINES = 2000

  useEffect(() => { pausedRef.current = paused }, [paused])

  const matcher = useMemo(
    () => buildMatcher(grep, caseSensitive, regexMode, wholeWord),
    [grep, caseSensitive, regexMode, wholeWord]
  )

  const displayLogs = useMemo(() => {
    if (!matcher) return logs
    return logs.filter(entry => lineMatches(entry.t || entry.level || '', matcher))
  }, [logs, matcher])

  const matches = useMemo(
    () => collectMatches(displayLogs, matcher),
    [displayLogs, matcher]
  )

  const activeMatch = matches.length ? matches[matchIdx % matches.length] : null

  // Debounced server filter (live search like VS Code)
  useEffect(() => {
    const next = query.trim()
    const t = setTimeout(() => {
      setGrep(prev => {
        if (prev !== next) {
          if (next) setLogs([])
          setMatchIdx(0)
        }
        return next
      })
    }, 280)
    return () => clearTimeout(t)
  }, [query, caseSensitive, regexMode, wholeWord])

  useEffect(() => {
    if (!sessionId) return
    setLogs([])
    setStreamActive(true)
    const es = logsEventSource(sessionId, grep, caseSensitive, regexMode)

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.error || !Array.isArray(data.logs) || data.logs.length === 0) return
        if (pausedRef.current) {
          bufferRef.current.push(...data.logs)
          setBufferCount(bufferRef.current.length)
        } else {
          setLogs(prev => {
            const merged = [...prev, ...data.logs]
            return merged.slice(-MAX_LINES)
          })
        }
      } catch (err) {
        console.warn('logs event parse failed', err, e.data)
      }
    }
    es.onerror = () => setStreamActive(false)
    es.onopen = () => setStreamActive(true)
    return () => es.close()
  }, [sessionId, grep, caseSensitive, regexMode])

  useEffect(() => {
    if (!paused && bufferRef.current.length) {
      setLogs(prev => {
        const merged = [...prev, ...bufferRef.current]
        bufferRef.current = []
        setBufferCount(0)
        return merged.slice(-MAX_LINES)
      })
    }
  }, [paused])

  // Tail-follow only when not searching (VS Code output behavior)
  useEffect(() => {
    if (paused || grep || matches.length) return
    const el = containerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [logs, paused, grep, matches.length])

  useEffect(() => {
    if (matchIdx >= matches.length && matches.length > 0) {
      setMatchIdx(0)
    }
  }, [matches.length, matchIdx])

  const scrollToMatch = useCallback((m) => {
    if (!m || !containerRef.current) return
    const rows = containerRef.current.querySelectorAll('[data-log-line]')
    const row = rows[m.lineIdx]
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (activeMatch) scrollToMatch(activeMatch)
  }, [activeMatch, scrollToMatch])

  const applyQueryNow = useCallback(() => {
    const next = query.trim()
    setGrep(next)
    if (next) setLogs([])
    setMatchIdx(0)
  }, [query])

  const clearSearch = useCallback(() => {
    setQuery('')
    setGrep('')
    setMatchIdx(0)
    searchInputRef.current?.blur()
  }, [])

  const clearLogs = useCallback(() => {
    setLogs([])
    bufferRef.current = []
    setBufferCount(0)
    setMatchIdx(0)
  }, [])

  const goMatch = useCallback((dir) => {
    if (!matches.length) return
    setMatchIdx(i => {
      const next = dir === 'next'
        ? (i + 1) % matches.length
        : (i - 1 + matches.length) % matches.length
      return next
    })
  }, [matches.length])

  const togglePause = useCallback(() => {
    setPaused(p => !p)
  }, [])

  const focusSearch = useCallback(() => {
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault()
        focusSearch()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focusSearch])

  const handleSearchKeyDown = useCallback((e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) goMatch('prev')
      else if (matches.length) goMatch('next')
      else applyQueryNow()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      if (query || grep) clearSearch()
      else searchInputRef.current?.blur()
    }
  }, [goMatch, matches.length, applyQueryNow, clearSearch, query, grep])

  const matchLabel = matcher
    ? matches.length
      ? `${(matchIdx % matches.length) + 1} of ${matches.length}`
      : 'No results'
    : null

  const filterBadge = grep
    ? (regexMode ? `~${grep}` : wholeWord ? `"${grep}"` : grep)
    : null

  return (
    <div className="h-full flex flex-col bg-bg0">
      {/* Docked find bar — always above log list (Ctrl+F to focus) */}
      <div
        className="shrink-0 flex items-center gap-1 px-2 py-1 border-b border-line1 bg-bg1"
      >
          <button
            type="button"
            className={FIND_BTN}
            style={{ color: C.ink3 }}
            onClick={() => goMatch('prev')}
            disabled={!matches.length}
            title="Previous match (Shift+Enter)"
          >
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className={FIND_BTN}
            style={{ color: C.ink3 }}
            onClick={() => goMatch('next')}
            disabled={!matches.length}
            title="Next match (Enter)"
          >
            <ChevronDown size={14} />
          </button>

          <div className="relative flex-1 min-w-0">
            <input
              ref={searchInputRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Find in logs"
              aria-label="Find in logs"
              className="w-full h-6 pl-2 pr-6 font-mono text-[0.68rem] bg-bg0 text-ink1 border border-line2 outline-none focus:border-accent"
              style={{ borderRadius: 'var(--radius-sm)' }}
            />
            {query && (
              <button
                type="button"
                className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded flex items-center justify-center transition-colors hover:bg-bg2"
                style={{ color: C.ink4, lineHeight: 1 }}
                onClick={clearSearch}
                title="Clear search (Escape)"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {matchLabel && (
            <span
              className="font-mono text-[0.6rem] shrink-0 px-1"
              style={{ color: matches.length ? C.ink3 : C.crit, minWidth: 52, textAlign: 'center' }}
            >
              {matchLabel}
            </span>
          )}

          <button
            type="button"
            className={FIND_BTN}
            style={{
              color: caseSensitive ? C.accent : C.ink4,
              background: caseSensitive ? C.accentSoft : 'transparent',
            }}
            onClick={() => setCaseSensitive(v => !v)}
            title="Match case"
          >
            <CaseSensitive size={14} />
          </button>
          <button
            type="button"
            className={FIND_BTN}
            style={{
              color: wholeWord ? C.accent : C.ink4,
              background: wholeWord ? C.accentSoft : 'transparent',
            }}
            onClick={() => setWholeWord(v => !v)}
            title="Match whole word"
          >
            <WholeWord size={14} />
          </button>
          <button
            type="button"
            className={FIND_BTN}
            style={{
              color: regexMode ? C.accent : C.ink4,
              background: regexMode ? C.accentSoft : 'transparent',
            }}
            onClick={() => setRegexMode(v => !v)}
            title="Use regular expression"
          >
            <Regex size={14} />
          </button>

          <button
            type="button"
            className={FIND_BTN}
            style={{ color: paused ? C.warn : C.ink4 }}
            onClick={togglePause}
            title={paused ? 'Resume stream' : 'Pause stream'}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
          </button>

          <button
            type="button"
            className={FIND_BTN}
            style={{ color: C.ink4 }}
            onClick={clearLogs}
            title="Clear logs"
          >
            <Trash2 size={14} />
          </button>
      </div>

      {/* Status bar */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-1 border-b border-line1 bg-bg0 min-h-[24px]">
        {filterBadge && (
          <span className="font-mono text-[0.55rem] text-accent shrink-0 truncate max-w-[140px]" title={filterBadge}>
            {filterBadge}
          </span>
        )}
        <div className="font-mono text-[0.55rem] text-ink3 shrink-0 ml-auto">
          {displayLogs.length.toLocaleString()}
          {grep && logs.length !== displayLogs.length ? ` / ${logs.length.toLocaleString()}` : ''} lines
        </div>
        <div
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{ backgroundColor: streamActive ? C.ok : C.crit }}
          title={streamActive ? 'Stream connected' : 'Stream disconnected'}
        />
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
        {displayLogs.length === 0 && (
          <div className="p-3 font-mono text-[0.7rem] text-ink3 text-center">
            {grep ? 'No matching logs' : 'waiting for logs…'}
          </div>
        )}
        {displayLogs.map((entry, i) => {
          const isActiveLine = activeMatch?.lineIdx === i
          const activeRange = isActiveLine
            ? { start: activeMatch.start, end: activeMatch.end }
            : null
          return (
            <LogLine
              key={`${entry.ts}-${i}`}
              entry={entry}
              matcher={matcher}
              activeRange={activeRange}
            />
          )
        })}
      </div>

      {paused && bufferCount > 0 && (
        <div
          className="shrink-0 px-3 py-1 font-mono text-[0.6rem] text-bg0 bg-warn font-bold cursor-pointer"
          onClick={togglePause}
        >
          PAUSED — {bufferCount} new lines buffered (click to resume)
        </div>
      )}
    </div>
  )
}
