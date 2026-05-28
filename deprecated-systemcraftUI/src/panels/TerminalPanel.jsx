import { useState, useRef, useEffect, useContext, useCallback } from 'react'
import { Box, IconButton } from '@mui/material'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import { Terminal } from 'xterm'
import { FitAddon } from '@xterm/addon-fit'
import 'xterm/css/xterm.css'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import LogsPane from './LogsPanel'


const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:8001'
const WS_BASE = API_BASE.replace(/^http/, 'ws')

const ALL_TABS = [
  { id: 'postgres', label: 'postgres' },
  { id: 'redis',    label: 'redis' },

  { id: 'app',      label: 'app shell' },
  { id: 'logs',     label: 'app logs' },
]

function getAvailableTabs(sessionState, runningComponents = []) {
  if (runningComponents.includes('redis') || runningComponents.includes('redis:booting')) {
    return ALL_TABS
  }
  const STATES_WITH_REDIS = ['state1_cache', 'state2_thundering_herd', 'state3_hotkey']
  if (sessionState && STATES_WITH_REDIS.some(s => sessionState.includes(s))) {
    return ALL_TABS
  }
  return ALL_TABS.filter(t => t.id !== 'redis')
}

const TERMINAL_SERVICES = new Set(['postgres', 'redis', 'app'])

function useTerminalWs(sessionId, service, containerRef, active) {
  const termRef = useRef(null)
  const fitRef = useRef(null)
  const wsRef = useRef(null)
  const mountedRef = useRef(false)
  const closingRef = useRef(false)
  const retryRef = useRef(null)
  const retriesRef = useRef(0)

  const connectWs = useCallback(() => {
    if (!termRef.current || !sessionId || closingRef.current) return
    const term = termRef.current

    if (wsRef.current) {
      try { wsRef.current.onclose = null; wsRef.current.close() } catch {}
    }

    const url = `${WS_BASE}/api/session/${sessionId}/terminal/${service}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    ws.onopen = () => {
      retriesRef.current = 0
      term.writeln(`\x1b[90m--- connected to ${service} ---\x1b[0m`)
    }

    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          const msg = JSON.parse(e.data)
          if (msg.type === 'ping') return
        } catch {}
      }
      const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data
      term.write(data)
    }

    ws.onclose = (e) => {
      if (wsRef.current !== ws || closingRef.current) return
      if (e.code === 4004) {
        term.writeln('\x1b[31m--- session ended ---\x1b[0m')
        return
      }
      if (retriesRef.current < 30) {
        retriesRef.current++
        const base = Math.min(1000 * Math.pow(2, retriesRef.current - 1), 30000)
        const jitter = Math.random() * 1000
        const delay = base + jitter
        if (retriesRef.current === 1) term.writeln('\x1b[90m--- reconnecting… ---\x1b[0m')
        retryRef.current = setTimeout(connectWs, delay)
      } else {
        term.writeln('\x1b[31m--- connection lost ---\x1b[0m')
      }
    }

    ws.onerror = () => {}
  }, [sessionId, service])

  const attach = useCallback(() => {
    if (!containerRef.current || !sessionId || mountedRef.current) return
    closingRef.current = false

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: 13,
      fontFamily: '"JetBrains Mono", monospace',
      theme: {
        background: C.bg0,
        foreground: C.ink1,
        cursor: C.accent,
        selectionBackground: 'rgba(96,165,250,0.3)',
        black: C.bg0,
        red: C.crit,
        green: C.ok,
        yellow: C.warn,
        blue: C.accent,
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: C.ink1,
      },
      scrollback: 2000,
      convertEol: true,
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(containerRef.current)

    termRef.current = term
    fitRef.current = fit
    mountedRef.current = true

    term.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(new TextEncoder().encode(data))
      }
    })

    // Focus the xterm textarea whenever the container receives focus
    containerRef.current.addEventListener('focus', () => term.focus(), true)

    connectWs()
  }, [sessionId, service, containerRef, connectWs])

  // Initialize terminal when tab becomes active.
  // Double rAF ensures the container has real dimensions after display:none → block
  // before xterm.fit() measures and sizes the terminal.
  // A setTimeout fallback catches cases where rAF focus() is blocked by the browser.
  useEffect(() => {
    if (!active) return
    const raf = requestAnimationFrame(() => {
      attach()
      requestAnimationFrame(() => {
        try { fitRef.current?.fit() } catch {}
        termRef.current?.focus()
        // Fallback: some browsers ignore focus() in rAF without user gesture
        setTimeout(() => {
          try { termRef.current?.focus() } catch {}
        }, 150)
      })
    })
    return () => cancelAnimationFrame(raf)
  }, [active, attach])

  // Refit on container resize
  useEffect(() => {
    if (!active || !fitRef.current) return
    const ro = new ResizeObserver(() => {
      try { fitRef.current?.fit() } catch {}
    })
    if (containerRef.current) ro.observe(containerRef.current)
    return () => ro.disconnect()
  }, [active, containerRef])

  useEffect(() => {
    return () => {
      closingRef.current = true
      clearTimeout(retryRef.current)
      wsRef.current?.close()
      termRef.current?.dispose()
      mountedRef.current = false
    }
  }, [])

  return { termRef, wsRef }
}

function TerminalTab({ sessionId, service, active }) {
  const containerRef = useRef(null)
  const { termRef } = useTerminalWs(sessionId, service, containerRef, active)

  return (
    <Box
      ref={containerRef}
      tabIndex={-1}
      onMouseDown={() => {
        // Capture focus on mousedown so the terminal textarea gets it
        // before any other element can steal it
        setTimeout(() => termRef.current?.focus(), 0)
      }}
      sx={{
        position: 'absolute',
        inset: 0,
        display: active ? 'block' : 'none',
        outline: 'none',
        '&:focus': { outline: 'none' },
        '& .xterm': { height: '100%', padding: '4px 8px' },
        '& .xterm-viewport': { overflow: 'hidden !important' },
      }}
    />
  )
}


export default function TerminalPanel() {
  const { sessionId, currentState, runningComponents } = useContext(SessionCtx)
  const tabs = getAvailableTabs(currentState, runningComponents)
  const [activeTab, setActiveTab] = useState('postgres')
  const tabsScrollRef = useRef(null)

  // Reset activeTab when the available tab disappears (e.g. redis tab removed)
  useEffect(() => {
    if (!tabs.find(t => t.id === activeTab)) {
      setActiveTab(tabs[0]?.id || 'postgres')
    }
  }, [tabs, activeTab])

  const scrollTabs = (dir) => {
    if (tabsScrollRef.current) tabsScrollRef.current.scrollLeft += dir * 100
  }

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: C.bg0 }}>
      {/* Tab strip */}
      <Box sx={{
        height: 34, flexShrink: 0,
        display: 'flex', alignItems: 'stretch',
        borderBottom: `1px solid ${C.line1}`,
        bgcolor: C.bg1,
      }}>
        <IconButton size="small" onClick={() => scrollTabs(-1)} sx={{ color: C.ink4, borderRadius: 0, px: 0.75, flexShrink: 0, '&:hover': { bgcolor: C.bg2 } }}>
          <ChevronLeftIcon sx={{ fontSize: 14 }} />
        </IconButton>

        <Box ref={tabsScrollRef} sx={{ flex: 1, display: 'flex', overflow: 'hidden', scrollBehavior: 'smooth' }}>
          {tabs.map(t => (
            <Box
              key={t.id}
              component="button"
              onClick={() => setActiveTab(t.id)}
              sx={{
                px: 1.75, height: '100%',
                fontFamily: '"JetBrains Mono", monospace', fontSize: '0.8125rem',
                display: 'flex', alignItems: 'center', gap: 0.875,
                cursor: 'pointer', whiteSpace: 'nowrap',
                background: 'none', border: 'none',
                borderRight: `1px solid ${C.line1}`,
                color: activeTab === t.id ? C.ink1 : C.ink3,
                bgcolor: activeTab === t.id ? C.bg0 : 'transparent',
                position: 'relative', flexShrink: 0,
                '&:hover': { color: activeTab === t.id ? C.ink1 : C.ink2 },
                transition: 'color 0.15s',
              }}
            >
              <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: C.ok }} />
              {t.label}
              {activeTab === t.id && (
                <Box sx={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: 2, bgcolor: C.accent }} />
              )}
            </Box>
          ))}
        </Box>

        <IconButton size="small" onClick={() => scrollTabs(1)} sx={{ color: C.ink4, borderRadius: 0, px: 0.75, flexShrink: 0, '&:hover': { bgcolor: C.bg2 } }}>
          <ChevronRightIcon sx={{ fontSize: 14 }} />
        </IconButton>
      </Box>

      {/* Terminal + log instances — all mounted, only active visible */}
      <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {tabs.map(t =>
          TERMINAL_SERVICES.has(t.id) ? (
            <TerminalTab key={`${sessionId}-${t.id}`} sessionId={sessionId} service={t.id} active={activeTab === t.id} />
          ) : t.id === 'logs' ? (
            <Box key={t.id} sx={{ height: '100%', display: activeTab === t.id ? 'block' : 'none' }}>
              <LogsPane sessionId={sessionId} />
            </Box>
          ) : null
        )}
      </Box>
    </Box>
  )
}
