import { useState, useRef, useEffect, useContext, useCallback } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Terminal } from 'xterm'
import { FitAddon } from '@xterm/addon-fit'
import 'xterm/css/xterm.css'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import LogsPane from './LogsPanel'

// ── CSS var resolver (for xterm — needs real color strings, not var()) ──
function readVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** Convert a 6-digit hex (#rrggbb) to rgba(r,g,b,alpha) */
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

/** Build xterm ITheme from currently-resolved CSS tokens */
function buildXtermTheme() {
  const bg      = readVar('--bg')
  const ink     = readVar('--ink')
  const accent  = readVar('--accent')
  const ok      = readVar('--ok')
  const warn    = readVar('--warn')
  const crit    = readVar('--crit')

  return {
    background: bg,
    foreground: ink,
    cursor: accent,
    selectionBackground: hexToRgba(accent, 0.3),
    black: bg,
    red: crit,
    green: ok,
    yellow: warn,
    blue: accent,
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: ink,
  }
}

const API_BASE = import.meta.env.VITE_API_URL || ''
const WS_BASE = API_BASE
  ? API_BASE.replace(/^http/, 'ws')
  : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`

function ConnectionStatus({ status }) {
  if (!status || status.level === 'connected') return null
  const color = status.level === 'error' ? C.crit : C.ink3
  return (
    <div
      className="absolute top-0 left-0 right-0 z-10 px-3 py-1 font-mono text-[0.6875rem] border-b border-line1 bg-bg1/95 pointer-events-none"
      style={{ color }}
    >
      {status.level === 'error' ? '✕ ' : '◌ '}{status.message}
    </div>
  )
}

function useTerminalWs(sessionId, service, containerRef, active, canConnect, onOutput) {
  const termRef = useRef(null)
  const fitRef = useRef(null)
  const wsRef = useRef(null)
  const mountedRef = useRef(false)
  const closingRef = useRef(false)
  const retryRef = useRef(null)
  const retriesRef = useRef(0)
  const connectGenRef = useRef(0)
  const [connStatus, setConnStatus] = useState(null)

  // Keep a ref to the latest onOutput so the ws.onmessage handler
  // (captured at connect time) always calls the current callback.
  const onOutputRef = useRef(onOutput)
  useEffect(() => { onOutputRef.current = onOutput }, [onOutput])

  const outputTimerRef = useRef(null)

  const connectWs = useCallback(() => {
    if (!termRef.current || !sessionId || !canConnect || closingRef.current) return

    const gen = ++connectGenRef.current
    if (wsRef.current?.readyState === WebSocket.OPEN || wsRef.current?.readyState === WebSocket.CONNECTING) return

    if (wsRef.current) {
      try {
        wsRef.current.onclose = null
        wsRef.current.onmessage = null
        wsRef.current.onerror = null
        wsRef.current.close()
      } catch {}
      wsRef.current = null
    }

    setConnStatus({ level: 'info', message: `connecting to ${service}…` })

    const url = `${WS_BASE}/api/session/${sessionId}/terminal/${service}`
    const ws = new WebSocket(url)
    ws.binaryType = 'arraybuffer'
    wsRef.current = ws

    ws.onopen = () => {
      if (gen !== connectGenRef.current || closingRef.current) return
      retriesRef.current = 0
    }

    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          const msg = JSON.parse(e.data)
          if (msg.type === 'ping') return
          if (msg.type === 'status') {
            if (msg.level === 'connected') {
              setConnStatus(null)
            } else if (msg.level === 'error') {
              setConnStatus({ level: 'error', message: msg.message })
            } else {
              setConnStatus({ level: 'info', message: msg.message })
            }
            return
          }
        } catch {}
      }
      setConnStatus(null)
      const data = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : e.data
      termRef.current?.write(data)

      // Debounce terminal context extraction for AI panel
      if (onOutputRef.current) {
        clearTimeout(outputTimerRef.current)
        outputTimerRef.current = setTimeout(() => {
          const term = termRef.current
          if (!term) return
          try {
            const buffer = term.buffer.active
            const totalRows = buffer.length
            const maxLines = 100
            const startRow = Math.max(0, totalRows - maxLines)
            const lines = []
            for (let i = startRow; i < totalRows; i++) {
              const line = buffer.getLine(i)
              if (line) {
                const text = line.translateToString()
                // Only include non-empty lines to keep context dense
                if (text.trim()) lines.push(text)
              }
            }
            if (lines.length > 0) {
              onOutputRef.current({ output: lines.join('\n'), service })
            }
          } catch {}
        }, 400)
      }
    }

    ws.onclose = (e) => {
      if (gen !== connectGenRef.current || closingRef.current) return
      if (wsRef.current === ws) wsRef.current = null

      // Application-level close codes (4000–4999) and normal closure (1000)
      // are intentional from the backend — do NOT retry as if they were
      // network errors.  Wait for canConnect to flip; the connect effect
      // will reconnect once the session is truly ready.
      const intentional = (e.code >= 4000 && e.code <= 4999) || e.code === 1000
      if (intentional || !canConnect) {
        setConnStatus({ level: 'error', message: 'connection closed \u2014 waiting for session readiness' })
        return
      }

      // Network-level close (1006, 0, etc.) — retry with backoff
      if (retriesRef.current < 8) {
        retriesRef.current++
        const delay = Math.min(1000 * Math.pow(1.5, retriesRef.current - 1), 15000)
        setConnStatus({ level: 'info', message: `reconnecting in ${Math.round(delay / 1000)}s…` })
        retryRef.current = setTimeout(connectWs, delay)
      } else {
        setConnStatus({ level: 'error', message: 'connection lost' })
      }
    }

    ws.onerror = () => {}
  }, [sessionId, service, canConnect])

  const attach = useCallback(() => {
    if (!containerRef.current || mountedRef.current) return
    closingRef.current = false

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: 13,
      fontFamily: '"JetBrains Mono", monospace',
      theme: buildXtermTheme(),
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

    containerRef.current.addEventListener('focus', () => term.focus(), true)
  }, [containerRef])

  // Mount xterm once per tab instance
  useEffect(() => {
    if (!active) return
    attach()
    requestAnimationFrame(() => {
      try { fitRef.current?.fit() } catch {}
      termRef.current?.focus()
    })
  }, [active, attach])

  // Connect when session is ready; keep socket alive across tab switches
  useEffect(() => {
    if (!active || !sessionId || !canConnect) return
    // Already connected/connecting — reuse existing socket, don't tear down
    if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) return
    retriesRef.current = 0
    connectWs()
    // No cleanup — socket survives tab visibility toggles; unmount cleanup handles real teardown
  }, [active, sessionId, canConnect, connectWs])

  // Refit on container resize
  useEffect(() => {
    if (!active || !fitRef.current) return
    const ro = new ResizeObserver(() => {
      try { fitRef.current?.fit() } catch {}
    })
    if (containerRef.current) ro.observe(containerRef.current)
    return () => ro.disconnect()
  }, [active, containerRef])

  // Live-update xterm theme when <html data-theme> changes
  useEffect(() => {
    const observer = new MutationObserver(() => {
      if (termRef.current) {
        termRef.current.options.theme = buildXtermTheme()
        try { termRef.current.refresh(0, termRef.current.rows) } catch {}
      }
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      closingRef.current = true
      connectGenRef.current++
      clearTimeout(retryRef.current)
      clearTimeout(outputTimerRef.current)
      if (wsRef.current) {
        try { wsRef.current.onclose = null; wsRef.current.onmessage = null; wsRef.current.onerror = null; wsRef.current.close() } catch {}
      }
      termRef.current?.dispose()
      mountedRef.current = false
    }
  }, [])

  return { termRef, connStatus }
}

function TerminalTab({ sessionId, service, active, canConnect, onOutput }) {
  const containerRef = useRef(null)
  const { connStatus } = useTerminalWs(sessionId, service, containerRef, active, canConnect, onOutput)

  return (
    <div
      className="absolute inset-0 outline-none focus:outline-none"
      style={{ display: active ? 'block' : 'none' }}
    >
      <ConnectionStatus status={connStatus} />
      <div
        ref={containerRef}
        tabIndex={-1}
        className="absolute inset-0 outline-none focus:outline-none"
        style={{ paddingTop: connStatus && connStatus.level !== 'connected' ? 28 : 0 }}
      />
      <style>{`
        .xterm { height: 100% !important; padding: 4px 8px !important; }
        .xterm-viewport { overflow: hidden !important; }
      `}</style>
    </div>
  )
}

export default function TerminalPanel() {
  const { sessionId, manifest, terminalsReady, bootComplete, onTerminalContextChange } = useContext(SessionCtx)

  // Derive terminal tabs from manifest; always include 'logs' as a pseudo-tab
  const terminalNames = manifest?.terminals || []
  const tabs = [
    ...terminalNames.map(id => ({ id, label: id === 'app' ? 'app shell' : id })),
    { id: 'logs', label: 'app logs' },
  ]
  const TERMINAL_SERVICES = new Set(terminalNames)

  const [activeTab, setActiveTab] = useState('')
  const tabsScrollRef = useRef(null)
  const userPickedRef = useRef(false)

  // Set default active tab when tabs change. Before the manifest loads only
  // the 'logs' pseudo-tab exists, so activeTab starts as 'logs'; once real
  // terminal names arrive, move to the first one unless the user picked a
  // tab themselves ('logs' is always present, so the not-found check alone
  // never fires).
  useEffect(() => {
    if (!tabs.length) return
    if (!tabs.find(t => t.id === activeTab)) {
      setActiveTab(tabs[0]?.id || '')
      return
    }
    if (!userPickedRef.current && activeTab === 'logs' && terminalNames.length) {
      setActiveTab(terminalNames[0])
    }
  }, [tabs, activeTab, terminalNames])

  const scrollTabs = (dir) => {
    if (tabsScrollRef.current) tabsScrollRef.current.scrollLeft += dir * 100
  }

  return (
    <div className="h-full flex flex-col bg-bg0">
      <div className="h-[34px] shrink-0 flex items-stretch border-b border-line1 bg-bg1">
        <button
          onClick={() => scrollTabs(-1)}
          className="text-ink4 rounded-none px-[0.75rem] shrink-0 hover:bg-bg2 transition-colors"
          title="Scroll left"
        >
          <ChevronLeft size={14} />
        </button>

        <div ref={tabsScrollRef} className="flex-1 flex overflow-x-auto flex-nowrap" style={{ scrollBehavior: 'smooth', scrollbarWidth: 'none' }}>
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => { userPickedRef.current = true; setActiveTab(t.id) }}
              className="px-[1.75rem] h-full font-mono text-[0.8125rem] flex items-center gap-[0.875rem] cursor-pointer whitespace-nowrap bg-transparent border-0 border-r border-line1 relative shrink-0 transition-colors"
              style={{
                color: activeTab === t.id ? C.ink1 : C.ink3,
                backgroundColor: activeTab === t.id ? C.bg0 : 'transparent',
              }}
              onMouseEnter={e => {
                if (activeTab !== t.id) e.currentTarget.style.color = C.ink2
              }}
              onMouseLeave={e => {
                if (activeTab !== t.id) e.currentTarget.style.color = C.ink3
              }}
            >
              <div className="w-1.5 h-1.5 rounded-full bg-ok" />
              {t.label}
              {activeTab === t.id && (
                <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-accent" />
              )}
            </button>
          ))}
        </div>

        <button
          onClick={() => scrollTabs(1)}
          className="text-ink4 rounded-none px-[0.75rem] shrink-0 hover:bg-bg2 transition-colors"
          title="Scroll right"
        >
          <ChevronRight size={14} />
        </button>
      </div>

      <div className="flex-1 min-h-0 relative">
        {tabs.map(t =>
          TERMINAL_SERVICES.has(t.id) ? (
            <TerminalTab
              key={t.id}
              sessionId={sessionId}
              service={t.id}
              active={activeTab === t.id}
              canConnect={terminalsReady && bootComplete}
              onOutput={activeTab === t.id ? onTerminalContextChange : undefined}
            />
          ) : t.id === 'logs' ? (
            <div key={t.id} className="h-full" style={{ display: activeTab === t.id ? 'block' : 'none' }}>
              <LogsPane sessionId={sessionId} />
            </div>
          ) : null
        )}
      </div>
    </div>
  )
}
