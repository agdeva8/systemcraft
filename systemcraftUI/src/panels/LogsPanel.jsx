import { useState, useEffect, useRef, useCallback } from 'react'
import { Box, TextField, IconButton, Tooltip, FormControlLabel, Checkbox } from '@mui/material'
import SearchIcon from '@mui/icons-material/Search'
import ClearIcon from '@mui/icons-material/Clear'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import PauseIcon from '@mui/icons-material/Pause'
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

function LogLine({ entry, maxTs }) {
  const ts = new Date(entry.ts * 1000)
  const time = ts.toLocaleTimeString('en-US', { hour12: false })
  const ms = String(ts.getMilliseconds()).padStart(3, '0')
  const level = entry.level || 'INFO'
  const color = LEVEL_COLORS[level] || LEVEL_COLORS.INFO
  const bg = LEVEL_BG[level]

  return (
    <Box sx={{
      display: 'flex', gap: 1, px: 1.5, py: 0.15,
      fontFamily: '"JetBrains Mono", monospace', fontSize: '0.64rem',
      lineHeight: 1.55, minHeight: 20,
      bgcolor: bg || 'transparent',
      borderBottom: '1px solid rgba(255,255,255,0.02)',
      '&:hover': { bgcolor: 'rgba(255,255,255,0.04)' },
    }}>
      <Box sx={{ color: C.ink3, flexShrink: 0, minWidth: 72, userSelect: 'none' }}>
        {time}.<span style={{ fontSize: '0.52rem' }}>{ms}</span>
      </Box>
      <Box sx={{
        color, flexShrink: 0, minWidth: 52, fontWeight: 700,
        fontSize: '0.58rem', letterSpacing: '0.06em',
        userSelect: 'none',
      }}>
        {level}
      </Box>
      <Box sx={{ color: C.ink1, wordBreak: 'break-all', flex: 1 }}>
        {entry.t || entry.level}
      </Box>
    </Box>
  )
}

export default function LogsPane({ sessionId }) {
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
    setLogs([])   // clear stale logs before reconnecting with new filter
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

  // Reconnect on grep change
  const handleGrepChange = useCallback((val) => {
    setGrepInput(val)
  }, [])

  const applyGrep = useCallback(() => {
    setGrep(grepInput.trim())
  }, [grepInput])

  const clearGrep = useCallback(() => {
    setGrepInput('')
    setGrep('')
    setLogs([])
  }, [])

  const handleKeyDown = useCallback((e) => {
    if (e.key === 'Enter') applyGrep()
    if (e.key === 'Escape') { setGrepInput(''); setGrep(''); setLogs([]) }
  }, [applyGrep])

  const togglePause = useCallback(() => {
    setPaused(p => !p)
  }, [])

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: '#0b0d14' }}>
      {/* Toolbar */}
      <Box sx={{
        flexShrink: 0, display: 'flex', alignItems: 'center', gap: 1,
        px: 1.5, py: 0.75, borderBottom: `1px solid ${C.line1}`,
        bgcolor: C.bg1,
      }}>
        <SearchIcon sx={{ fontSize: 14, color: C.ink3, flexShrink: 0 }} />
        <TextField
          size="small"
          value={grepInput}
          onChange={e => handleGrepChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="grep logs… (enter)"
          variant="outlined"
          InputProps={{
            endAdornment: grepInput ? (
              <IconButton size="small" onClick={clearGrep} sx={{ p: 0.25 }}>
                <ClearIcon sx={{ fontSize: 12 }} />
              </IconButton>
            ) : null,
          }}
          sx={{
            flex: 1, minWidth: 120,
            '& .MuiInputBase-root': {
              fontFamily: '"JetBrains Mono", monospace', fontSize: '0.68rem',
              bgcolor: C.bg0, color: C.ink1, height: 28,
            },
            '& .MuiOutlinedInput-notchedOutline': { borderColor: C.line2 },
            '& .MuiInputBase-input': { py: 0.5 },
          }}
        />

        {grep && (
          <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.55rem', color: C.accent, flexShrink: 0, whiteSpace: 'nowrap' }}>
            {regexMode ? `~${grep}` : grep}
          </Box>
        )}

        <FormControlLabel
          control={<Checkbox size="small" checked={caseSensitive} onChange={e => setCaseSensitive(e.target.checked)} sx={{ color: C.ink3, '&.Mui-checked': { color: C.accent } }} />}
          label={<span style={{ fontFamily: '"JetBrains Mono"', fontSize: '0.6rem', color: caseSensitive ? C.accent : C.ink3 }}>Aa</span>}
          sx={{ m: 0, flexShrink: 0 }}
        />
        <FormControlLabel
          control={<Checkbox size="small" checked={regexMode} onChange={e => setRegexMode(e.target.checked)} sx={{ color: C.ink3, '&.Mui-checked': { color: C.accent } }} />}
          label={<span style={{ fontFamily: '"JetBrains Mono"', fontSize: '0.6rem', color: regexMode ? C.accent : C.ink3 }}>.*</span>}
          sx={{ m: 0, mr: 0.5, flexShrink: 0 }}
        />

        <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.55rem', color: C.ink3, flexShrink: 0 }}>
          {logs.length.toLocaleString()} lines
        </Box>

        <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: streamActive ? C.ok : C.crit, flexShrink: 0 }} />

        <Tooltip title={paused ? 'Resume' : 'Pause'} arrow>
          <IconButton onClick={togglePause} size="small" sx={{ p: 0.25, color: paused ? C.warn : C.ink3 }}>
            {paused ? <PlayArrowIcon sx={{ fontSize: 16 }} /> : <PauseIcon sx={{ fontSize: 16 }} />}
          </IconButton>
        </Tooltip>
      </Box>

      {/* Log lines */}
      <Box ref={containerRef} sx={{
        flex: 1, overflow: 'auto', minHeight: 0,
        '&::-webkit-scrollbar': { width: 6 },
        '&::-webkit-scrollbar-track': { bgcolor: 'transparent' },
        '&::-webkit-scrollbar-thumb': { bgcolor: C.line2, borderRadius: 3 },
      }}>
        {logs.length === 0 && (
          <Box sx={{ p: 3, fontFamily: '"JetBrains Mono"', fontSize: '0.7rem', color: C.ink3, textAlign: 'center' }}>
            waiting for logs…
          </Box>
        )}
        {logs.map((entry, i) => (
          <LogLine key={`${entry.ts}-${i}`} entry={entry} />
        ))}
      </Box>

      {paused && bufferRef.current.length > 0 && (
        <Box sx={{
          flexShrink: 0, px: 1.5, py: 0.4,
          fontFamily: '"JetBrains Mono"', fontSize: '0.6rem', color: C.bg0,
          bgcolor: C.warn, fontWeight: 700, cursor: 'pointer',
        }} onClick={togglePause}>
          PAUSED — {bufferRef.current.length} new lines buffered (click to resume)
        </Box>
      )}
    </Box>
  )
}
