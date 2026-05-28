import { useState, useCallback, useEffect, useContext, createContext, useRef } from 'react'
import { DockviewReact } from 'dockview'
import { themeAbyss } from 'dockview-core'
import 'dockview/dist/styles/dockview.css'
import { Sparkles } from 'lucide-react'
import { C } from '../theme'
import DiagramPanel from '../panels/DiagramPanel'
import TutorPanel from '../panels/TutorPanel'
import TerminalPanel from '../panels/TerminalPanel'
import CodePanel from '../panels/CodePanel'
import AiPanel from '../panels/AiPanel'
import FloatingWrapper from './FloatingWrapper'
import { metricsEventSource, bootEventSource, getSessionInfo, applyState, setTraffic as apiSetTraffic, addComponent as apiAddComponent, removeComponent as apiRemoveComponent } from '../lib/api'
import { useSessionLifecycle } from '../hooks/useSessionLifecycle'

/* ── Shared context so panel components get live props ─────────── */
export const SessionCtx = createContext({})

/* ── Panel components registered with dockview ─────────────────── */
function DvTerminal() {
  return <div className="h-full overflow-hidden"><TerminalPanel /></div>
}
function DvDiagram() {
  const { traffic } = useContext(SessionCtx)
  return <div className="h-full overflow-hidden"><DiagramPanel traffic={traffic} /></div>
}
function DvTutor() {
  const { target, advanced, onAdvance, onFinish } = useContext(SessionCtx)
  return (
    <div className="h-full overflow-hidden">
      <TutorPanel target={target} advanced={advanced} onAdvance={onAdvance} onFinish={onFinish} />
    </div>
  )
}
function DvCode() {
  const { onApply, onContextChange, onAiOpen } = useContext(SessionCtx)
  return <div className="h-full overflow-hidden"><CodePanel onApply={onApply} onContextChange={onContextChange} onAiOpen={onAiOpen} /></div>
}
const DV_COMPONENTS = {
  terminal: DvTerminal,
  diagram: DvDiagram,
  tutor: DvTutor,
  code: DvCode,
}

/* ── Panel content renderers for floating mode ─────────────────── */
function FloatingTerminal() { return <TerminalPanel /> }
function FloatingDiagram() {
  const { traffic } = useContext(SessionCtx)
  return <DiagramPanel traffic={traffic} />
}
function FloatingTutor() {
  const { target, advanced, onAdvance, onFinish } = useContext(SessionCtx)
  return <TutorPanel target={target} advanced={advanced} onAdvance={onAdvance} onFinish={onFinish} />
}
function FloatingCode() {
  const { onApply, onContextChange, onAiOpen } = useContext(SessionCtx)
  return <CodePanel onApply={onApply} onContextChange={onContextChange} onAiOpen={onAiOpen} />
}
const FLOATING_RENDERERS = {
  terminal: FloatingTerminal,
  diagram: FloatingDiagram,
  tutor: FloatingTutor,
  code: FloatingCode,
}

/* ── Tab title renderer ─────────────────────────────────────────── */
const PANEL_META = {
  terminal: { title: 'Live Console',    step: '①', sub: 'Observe',    color: C.crit   },
  diagram:  { title: 'Architecture',   step: '②', sub: 'Diagnose',   color: C.warn   },
  tutor:    { title: 'Socratic Tutor', step: '③', sub: 'Understand', color: C.accent },
  code:     { title: 'Code Editor',    step: '④', sub: 'Fix',        color: C.ok     },
}

function CustomTab({ api }) {
  const m = PANEL_META[api.id]
  if (!m) return <span style={{ padding: '0 8px', fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}>{api.id}</span>
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '0 12px', height: '100%' }}>
      <span style={{
        width: 20, height: 20, borderRadius: '50%',
        background: m.color + '22', border: `1.5px solid ${m.color}66`,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: '"JetBrains Mono", monospace', fontSize: 10, color: m.color, fontWeight: 700,
        flexShrink: 0,
      }}>{m.step}</span>
      <span style={{ lineHeight: 1.2 }}>
        <span style={{ display: 'block', fontFamily: '"JetBrains Mono", monospace', fontSize: 13, fontWeight: 700, letterSpacing: '0.03em', color: '#f0f2f8' }}>{m.title}</span>
        <span style={{ display: 'block', fontFamily: '"JetBrains Mono", monospace', fontSize: 10, color: m.color, letterSpacing: '0.04em' }}>{m.sub}</span>
      </span>
    </span>
  )
}

const DV_TAB_COMPONENTS = {
  terminal: CustomTab,
  diagram: CustomTab,
  tutor: CustomTab,
  code: CustomTab,
}

/* ── Per-group header action buttons ────────────────────────────── */
const BTN = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 22, height: 22, borderRadius: 3, border: 'none', background: 'none',
  cursor: 'pointer', color: '#aab4d0', flexShrink: 0,
  transition: 'color 0.12s, background 0.12s',
  fontFamily: '"JetBrains Mono", monospace', fontSize: 11,
}

function PanelHeaderActions({ containerApi, activePanel, api }) {
  const [isMax, setIsMax] = useState(false)
  const { onPopout } = useContext(SessionCtx)

  useEffect(() => {
    const unsub = api.onDidActiveChange?.(() => setIsMax(api.isMaximized()))
    return () => unsub?.dispose()
  }, [api])

  const handleMax = () => {
    if (api.isMaximized()) {
      containerApi.exitMaximizedGroup()
      setIsMax(false)
    } else if (activePanel) {
      containerApi.maximizeGroup(activePanel)
      setIsMax(true)
    }
  }

  const handlePopout = () => {
    if (!activePanel) return
    const panelId = activePanel.id
    const panel = containerApi.getPanel(panelId)
    if (panel) {
      panel.api.close()
      onPopout(panelId)
    }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 2, paddingRight: 6, height: '100%' }}>
      <button
        title="Float panel"
        style={BTN}
        onMouseEnter={e => { e.currentTarget.style.color = '#60a5fa'; e.currentTarget.style.background = '#222639' }}
        onMouseLeave={e => { e.currentTarget.style.color = '#aab4d0'; e.currentTarget.style.background = 'none' }}
        onClick={handlePopout}
      >↗</button>
      <button
        title={isMax ? 'Restore' : 'Maximize'}
        style={{ ...BTN, color: isMax ? '#60a5fa' : '#aab4d0' }}
        onMouseEnter={e => { e.currentTarget.style.color = '#f0f2f8'; e.currentTarget.style.background = '#222639' }}
        onMouseLeave={e => { e.currentTarget.style.color = isMax ? '#60a5fa' : '#aab4d0'; e.currentTarget.style.background = 'none' }}
        onClick={handleMax}
      >{isMax ? '⊟' : '⊞'}</button>
    </div>
  )
}

/* ── Metric thresholds ──────────────────────────────────────────── */
const THRESHOLDS = {
  p99:       { warn: 200, bad: 400 },
  errorRate: { warn: 0.5, bad: 1.5 },
  dbConn:    { warn: 12,  bad: 18  },
}
function tone(val, key) {
  const t = THRESHOLDS[key]
  if (!t) return 'neutral'
  if (val >= t.bad) return 'bad'
  if (val >= t.warn) return 'warn'
  return 'ok'
}

function MetricCell({ label, value, raw, metricKey, unit, flashing, loading }) {
  const t = tone(raw ?? 0, metricKey)
  const color = loading ? C.ink3 : t === 'bad' ? C.crit : t === 'warn' ? C.warn : t === 'ok' ? C.ok : C.ink1
  const thr = THRESHOLDS[metricKey]
  const flashBg = t === 'bad' ? C.critSoft : C.warnSoft

  const titleParts = [thr ? `warn ≥ ${thr.warn}  ·  critical ≥ ${thr.bad}` : '', unit].filter(Boolean)
  return (
    <div
      title={titleParts.length ? titleParts.join('  ·  ') : ''}
      className="flex flex-col justify-center gap-0.5 px-3 py-2 h-full border-r border-line1 last:border-r-0 min-w-[80px] shrink-0 bg-bg2/50"
      style={{
        cursor: thr || unit ? 'help' : 'default',
        animation: flashing ? 'flashCell 0.7s ease-out' : 'none',
        ['--flash-bg']: flashBg,
      }}
    >
      <span className="font-mono text-[0.5625rem] font-medium text-ink3 tracking-[0.06em] uppercase leading-none whitespace-nowrap">{label}</span>
      {loading ? (
        <span className="inline-flex items-center gap-1.5 min-h-[1.25rem]">
          <span className="w-3.5 h-3.5 rounded-full border-2 border-ink4 border-t-ink2 animate-spin shrink-0" aria-hidden />
          <span className="font-mono text-base font-bold tabular-nums text-ink3">—</span>
        </span>
      ) : (
        <span className="font-mono text-base font-bold leading-tight tabular-nums min-h-[1.25rem] flex items-center" style={{ color }}>{value}</span>
      )}
    </div>
  )
}

/* ── Boot progress inside metrics bar ───────────────────────────── */
const BOOT_STEP_ORDER = ['starting', 'image', 'container', 'starting_container', 'postgres', 'app', 'ready']

const BOOT_STEP_LABELS = {
  starting: 'preparing environment',
  image: 'building image',
  container: 'creating container',
  starting_container: 'starting container',
  postgres: 'bringing up postgres',
  app: 'starting app server',
  ready: 'health checks passed',
  keepalive: 'still booting',
}

function MetricsBootPanel({ bootPhase, bootProgress, sessionError, onRetry, waitingForSession }) {
  if (sessionError) {
    return (
      <div className="flex items-center gap-3 flex-1 min-w-0 px-3 h-full">
        <span className="font-mono text-[0.5625rem] text-crit truncate">⚠ {sessionError}</span>
        <button
          onClick={onRetry}
          className="font-mono text-[0.5625rem] font-bold whitespace-nowrap rounded px-2 py-0.5 cursor-pointer shrink-0"
          style={{ color: C.crit, background: C.critSoft, border: `1px solid ${C.crit}44` }}
        >
          retry
        </button>
      </div>
    )
  }

  if (waitingForSession) {
    return (
      <div className="flex items-center gap-2 flex-1 min-w-0 px-3 h-full">
        <div className="w-2 h-2 rounded-full border-2 border-accent border-t-transparent animate-spin shrink-0" />
        <span className="font-mono text-[0.5625rem] text-ink2">creating session…</span>
      </div>
    )
  }

  const step = bootProgress?.step || (bootPhase === 'checking' ? 'starting' : 'starting')
  const stepIdx = BOOT_STEP_ORDER.indexOf(step)

  const pipeline = [
    {
      key: 'infra',
      label: stepIdx < BOOT_STEP_ORDER.indexOf('postgres')
        ? (BOOT_STEP_LABELS[step] || bootProgress?.message || 'preparing')
        : 'environment ready',
      done: stepIdx >= BOOT_STEP_ORDER.indexOf('postgres'),
      active: stepIdx < BOOT_STEP_ORDER.indexOf('postgres'),
    },
    {
      key: 'postgres',
      label: 'bringing up postgres',
      done: stepIdx > BOOT_STEP_ORDER.indexOf('postgres'),
      active: step === 'postgres',
    },
    {
      key: 'app',
      label: 'starting app server',
      done: stepIdx > BOOT_STEP_ORDER.indexOf('app') || step === 'ready',
      active: step === 'app' || (step === 'keepalive' && stepIdx < BOOT_STEP_ORDER.indexOf('ready')),
    },
    {
      key: 'metrics',
      label: 'metrics streaming',
      done: false,
      active: step === 'ready' || step === 'keepalive',
    },
  ]

  return (
    <div className="flex items-center gap-1.5 flex-1 min-w-0 px-3 h-full overflow-x-auto">
      {pipeline.map((s, i) => {
        const isActive = s.active && !s.done
        const color = s.done ? C.ok : isActive ? C.warn : C.ink4
        return (
          <div key={s.key} className="flex items-center gap-1 shrink-0">
            <div
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background: color,
                animation: isActive ? 'bdp 0.9s ease-in-out infinite' : 'none',
              }}
            />
            <span
              className="font-mono text-[0.5625rem] whitespace-nowrap"
              style={{ color: s.done ? C.ok : isActive ? C.ink1 : C.ink4, fontWeight: isActive ? 600 : 400 }}
            >
              {s.label}{isActive ? '…' : s.done ? ' ✓' : ''}
            </span>
            {i < pipeline.length - 1 && (
              <span className="font-mono text-[0.5rem] text-line3 mx-0.5">·</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

/* ── Progress steps ─────────────────────────────────────────────── */
const STEPS = ['Baseline', 'Cache layer', 'Thundering herd', 'Hot key']

/* ── Main Session ────────────────────────────────────────────────── */
export default function Session({ view, liveSessionId, sessionLoading, sessionError, bootPhase = 'booting', bootProgress = null, onRetry, onBack, onNewSession, onCancelBoot, onFinish, userTag }) {
  const [traffic, setTraffic]         = useState(2340)
  const [trafficRunning, setTrafficRunning] = useState(false)
  const [trafficError, setTrafficError]     = useState(null)
  const trafficDebounce = useRef(null)
  const [advanced, setAdvanced]       = useState(false)
  const [currentStep, setCurrentStep] = useState(1)
  const [flashing, setFlashing]       = useState({})
  const [aiOpen, setAiOpen]           = useState(false)
  const [aiFloating, setAiFloating]   = useState(false)
  const [codeContext, setCodeContext]  = useState(null)
  const [metrics, setMetrics]         = useState(null)
  const [localBootProgress, setLocalBootProgress] = useState(null)
  const [currentState, setCurrentState] = useState(view?.state || 'state0_baseline')
  const [transitioning, setTransitioning] = useState(false)
  const [addableComponents, setAddableComponents] = useState(view?.addable_components || [])
  const [runningComponents, setRunningComponents] = useState(view?.running_components || [])
  const [lastComponentAdded, setLastComponentAdded] = useState(null)
  const [floatingPanels, setFloatingPanels] = useState([])
  const apiRef = useRef(null)
  const pendingRemoval = useRef(new Set())

  const target = view?.target || view?.slug || 'cache-aside'
  const sessionId = liveSessionId ?? view?.session_id
  const bootProgressEffective = bootProgress || localBootProgress
  const bootComplete = Boolean(
    bootProgressEffective?.done ||
    bootProgressEffective?.step === 'ready'
  )
  const sessionReady = Boolean(sessionId) && !sessionError
  const terminalsReady = Boolean(sessionId) && !sessionError
  const metricsLive = Boolean(metrics && !metrics.error && metrics.ts)
  const appReady = Boolean(sessionId && !sessionError && metricsLive)
  const showBootInMetrics = !appReady
  const scenario = view?.scenario || 'url_shortener'
  const { isConnected } = useSessionLifecycle(sessionId)
  const OBJECTIVE = 'Diagnose connection pool exhaustion then add a Redis cache layer — cache hit ratio must exceed 85%.'

  const onAddComponent = useCallback(async (component) => {
    if (!sessionId || !appReady) return
    setRunningComponents(prev => prev.includes(component) ? prev : [...prev, `${component}:booting`])
    try {
      await apiAddComponent(sessionId, component)
    } catch (e) {
      console.error('addComponent failed:', e)
      setRunningComponents(prev => prev.filter(c => c !== component && c !== `${component}:booting`))
    }
  }, [sessionId, appReady])

  const onRemoveComponent = useCallback(async (component) => {
    if (!sessionId || !appReady) return
    pendingRemoval.current.add(component)
    setRunningComponents(prev => prev.map(c =>
      c === component || c === `${component}:booting` ? `${component}:removing` : c
    ))
    try {
      await apiRemoveComponent(sessionId, component)
      setRunningComponents(prev => prev.filter(c => c !== `${component}:removing`))
      setAddableComponents(prev => prev.includes(component) ? prev : [...prev, component])
    } catch (e) {
      console.error('removeComponent failed:', e)
      pendingRemoval.current.delete(component)
      setRunningComponents(prev => prev.map(c => c === `${component}:removing` ? component : c))
    }
  }, [sessionId, appReady])

  const onTransitionState = useCallback(async (newState) => {
    if (!sessionId || transitioning) return
    const prevState = currentState
    setCurrentState(newState)
    setTransitioning(true)
    try {
      const res = await applyState(sessionId, newState)
      if (!res.ok) {
        console.error('State transition rejected, reverting')
        setCurrentState(prevState)
      }
    } catch (e) {
      console.error('State transition failed:', e)
      setCurrentState(prevState)
    } finally {
      setTransitioning(false)
    }
  }, [sessionId, transitioning, currentState])

  const handleNewSession = useCallback(() => {
    if (onNewSession) {
      onNewSession()
    } else {
      window.location.href = window.location.pathname
    }
  }, [onNewSession])

  // Boot SSE — keep metrics-bar progress live until app metrics arrive
  useEffect(() => {
    if (!sessionId || metricsLive) return
    const es = bootEventSource(sessionId)
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.type === 'boot') setLocalBootProgress(data)
      } catch {}
    }
    return () => es.close()
  }, [sessionId, metricsLive])

  // Poll boot_status as fallback if SSE missed the ready event
  useEffect(() => {
    if (!sessionId || bootComplete || metricsLive) return
    let cancelled = false
    const poll = async () => {
      const info = await getSessionInfo(sessionId)
      if (cancelled || !info) return
      if (info.boot_status === 'ready') {
        setLocalBootProgress({ type: 'boot', step: 'ready', message: 'Session ready', done: true })
      } else if (info.boot_status === 'error') {
        setLocalBootProgress({ type: 'boot', step: 'error', message: info.boot_message || 'Boot failed', done: true, error: info.boot_message })
      }
    }
    poll()
    const t = setInterval(poll, 2000)
    return () => { cancelled = true; clearInterval(t) }
  }, [sessionId, bootComplete, metricsLive])

  // SSE metrics stream (retry on disconnect; accept partial payloads while app boots)
  useEffect(() => {
    setMetrics(null)
    if (!sessionId) return
    let es = null
    let retryTimer = null
    let closed = false

    const connect = () => {
      if (closed) return
      es = metricsEventSource(sessionId)

      es.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data)

          if (data.error === 'session not found' || data.error === 'session destroyed') {
            es?.close()
            return
          }

          if (data.type === 'component_added') {
            const { component, opens_file } = data
            setRunningComponents(prev => [...prev.filter(c => c !== `${component}:booting` && c !== component), component])
            setAddableComponents(prev => prev.filter(c => c !== component))
            if (opens_file) setLastComponentAdded({ component, opens_file })
            return
          }
          if (data.type === 'component_removed') {
            const { component } = data
            pendingRemoval.current.delete(component)
            setRunningComponents(prev => prev.filter(c => c !== component && c !== `${component}:removing`))
            setAddableComponents(prev => prev.includes(component) ? prev : [...prev, component])
            return
          }

          if (data.running_components != null) {
            setRunningComponents(prev => {
              const booting = prev.filter(c => c.endsWith(':booting') || c.endsWith(':removing'))
              const next = data.running_components.filter(c => !pendingRemoval.current.has(c))
              const extra = booting.filter(b => !next.includes(b.replace(':booting', '')))
              return [...new Set([...next, ...extra])]
            })
          }
          if (data.addable_components != null) setAddableComponents(data.addable_components)
          if (!data.error || data.latency_p99 != null) {
            setMetrics(prev => ({ ...(prev || {}), ...data }))
          }
        } catch {}
      }

      es.onerror = () => {
        es?.close()
        if (!closed) {
          retryTimer = setTimeout(connect, 2000)
        }
      }
    }

    connect()
    return () => {
      closed = true
      clearTimeout(retryTimer)
      es?.close()
    }
  }, [sessionId])

  // Flash cells when they cross thresholds
  useEffect(() => {
    if (!metrics) return
    const bad = {}
    if (metrics.latency_p99 >= 400) bad.p99 = true
    if ((metrics.db_pool_used ?? metrics.db_connections_active ?? 0) >= 18) bad.dbConn = true
    if (Object.keys(bad).length) {
      setFlashing(bad)
      const t = setTimeout(() => setFlashing({}), 800)
      return () => clearTimeout(t)
    }
  }, [metrics])

  const onPopout = useCallback((panelId) => {
    setFloatingPanels(prev => prev.includes(panelId) ? prev : [...prev, panelId])
  }, [])

  const onDockBack = useCallback((panelId) => {
    setFloatingPanels(prev => prev.filter(id => id !== panelId))
    const api = apiRef.current
    if (!api) return
    const meta = PANEL_META[panelId]
    if (!meta) return
    const existingPanels = api.panels.map(p => p.id)
    const refPanel = existingPanels[0]
    if (refPanel) {
      api.addPanel({
        id: panelId, component: panelId, tabComponent: panelId, title: meta.title,
        position: { direction: 'within', referencePanel: refPanel },
      })
    } else {
      api.addPanel({ id: panelId, component: panelId, tabComponent: panelId, title: meta.title })
    }
  }, [])

  const onReady = useCallback((event) => {
    apiRef.current = event.api
    event.api.addPanel({ id: 'tutor', component: 'tutor', tabComponent: 'tutor', title: 'Tutor' })
    event.api.addPanel({
      id: 'terminal', component: 'terminal', tabComponent: 'terminal', title: 'Live Console',
      position: { direction: 'within', referencePanel: 'tutor' },
    })
    event.api.addPanel({
      id: 'code', component: 'code', tabComponent: 'code', title: 'Code Editor',
      position: { direction: 'within', referencePanel: 'tutor' },
    })
    event.api.addPanel({
      id: 'diagram', component: 'diagram', tabComponent: 'diagram', title: 'Architecture',
      position: { direction: 'right', referencePanel: 'tutor' },
    })
  }, [])

  const ctxValue = {
    traffic,
    advanced,
    target,
    sessionId,
    sessionReady,
    terminalsReady,
    bootComplete,
    appReady,
    scenario,
    currentState,
    transitioning,
    metrics,
    addableComponents,
    runningComponents,
    lastComponentAdded,
    onClearLastComponentAdded: () => setLastComponentAdded(null),
    onTransitionState,
    onAddComponent,
    onRemoveComponent,
    onAdvance: () => setAdvanced(true),
    onFinish,
    onApply: () => setAdvanced(true),
    onContextChange: setCodeContext,
    onAiOpen: () => setAiOpen(true),
    onPopout,
  }

  return (
    <SessionCtx.Provider value={ctxValue}>
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">

        {/* ── Progress bar ──────────────────────────────────────── */}
        <div className="h-[3px] shrink-0 bg-line1">
          <div className="h-full bg-accent transition-[width] duration-600 ease" style={{ width: `${(currentStep / STEPS.length) * 100}%` }} />
        </div>

        {/* ── Step tracker ──────────────────────────────────────── */}
        <div className="h-9 shrink-0 flex items-center px-4 bg-bg1 border-b border-line1 overflow-x-auto">
          <button
            onClick={onBack}
            className="font-mono text-[0.5625rem] font-medium text-ink4 bg-transparent border-none cursor-pointer px-2 py-1 mr-2 rounded whitespace-nowrap hover:text-ink2 hover:bg-bg2"
          >
            ← catalog
          </button>
          {STEPS.map((s, i) => {
            const done  = i < currentStep - 1
            const active = i === currentStep - 1
            const locked = i > currentStep - 1
            return (
              <div key={s} className="flex items-center">
                {locked ? (
                  <div className="flex items-center gap-1.5 px-2 py-1.5 rounded opacity-45">
                    <div
                      className="w-[14px] h-[14px] rounded-full shrink-0 flex items-center justify-center font-mono text-[0.4375rem] text-bg0 font-bold"
                      style={{ background: C.line3 }}
                    >
                      {i + 1}
                    </div>
                    <div className="font-mono text-[0.625rem] font-medium text-ink4 whitespace-nowrap">
                      {s}
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setCurrentStep(i + 1)}
                    className="flex items-center gap-1.5 px-2 py-1.5 rounded bg-transparent border-none cursor-pointer transition-all hover:bg-bg2"
                  >
                    <div
                      className="w-[14px] h-[14px] rounded-full shrink-0 flex items-center justify-center font-mono text-[0.4375rem] text-bg0 font-bold"
                      style={{ background: done ? C.ok : active ? C.accent : C.line3 }}
                    >
                      {done ? '✓' : i + 1}
                    </div>
                    <div
                      className="font-mono whitespace-nowrap"
                      style={{
                        fontSize: active ? '0.75rem' : '0.6875rem',
                        color: active ? C.ink1 : done ? C.ok : C.ink3,
                        fontWeight: active ? 700 : 500,
                      }}
                    >
                      {s}
                    </div>
                  </button>
                )}
                {i < STEPS.length - 1 && <div className="w-2.5 h-px bg-line2 shrink-0" />}
              </div>
            )
          })}

          <div className="ml-auto flex items-center gap-2 pl-4 shrink-0">
            {sessionReady && (
              <div className="w-1.5 h-1.5 rounded-full shrink-0" title={isConnected ? 'connected' : 'disconnected'} style={{ background: isConnected ? C.ok : C.crit }} />
            )}
            {sessionReady && (
              <div className="font-mono text-[0.5rem] text-ink4 rounded px-1.5 py-0.5 hidden sm:block" style={{ border: `1px solid ${C.line2}` }}>$0.18</div>
            )}
            {bootComplete && (
              <button
                onClick={handleNewSession}
                className="inline-flex items-center font-mono text-[0.625rem] font-medium rounded-md px-2 py-1 cursor-pointer transition-all"
                style={{
                  color: C.ink3,
                  background: 'transparent',
                  border: `1px solid ${C.line2}`,
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.color = C.crit
                  e.currentTarget.style.borderColor = C.crit + '66'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.color = C.ink3
                  e.currentTarget.style.borderColor = C.line2
                }}
              >
                Restart
              </button>
            )}
            {bootComplete && (
              <button
                onClick={() => setAiOpen(o => !o)}
                className="inline-flex items-center gap-1 font-['IBM_Plex_Sans'] text-[0.6875rem] font-semibold rounded-md px-2.5 py-1 cursor-pointer transition-all leading-none"
                style={{
                  color: aiOpen ? C.bg0 : C.accent,
                  background: aiOpen ? C.accent : C.accentSoft,
                  border: `1px solid ${C.accentLine}`,
                }}
              >
                <Sparkles size={14} />
                AI
              </button>
            )}
          </div>
        </div>

        {/* ── Mission strip ─────────────────────────────────────── */}
        <div
          className="shrink-0 px-4 py-2 bg-bg0 flex items-center gap-3 border-b border-line1"
          style={{ borderLeft: `3px solid ${C.accent}` }}
        >
          <div className="font-mono text-[0.5625rem] font-medium text-ink3 tracking-[0.08em] uppercase shrink-0">Mission</div>
          <div className="text-[0.9375rem] font-medium text-ink1 leading-snug flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{OBJECTIVE}</div>
          <span
            className="inline-flex items-center justify-center min-h-8 shrink-0 font-mono text-[0.5rem] font-semibold rounded-md px-2.5 py-1.5 text-ink3"
            style={{ background: C.bg2, border: `1px solid ${C.line2}` }}
          >
            fix · {target.replace(/-/g, ' ')}
          </span>
        </div>

        {/* ── Metrics bar ───────────────────────────────────────── */}
        <div className="shrink-0 h-11 flex items-stretch w-full border-b border-line1 bg-bg1 overflow-x-auto">
          <div className="px-3 border-r border-line1 flex items-center gap-2 h-full shrink-0 max-w-[240px]" title="100 – stress · 10k req/s">
            <span className="font-mono text-[0.4375rem] font-medium text-ink4 uppercase tracking-[0.05em] leading-none">Load</span>
            <span
              className="inline-flex items-center gap-0.5 h-6 font-mono text-[0.8125rem] font-bold leading-none tabular-nums whitespace-nowrap rounded px-1.5"
              style={{
                color: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.ink1) : C.ink2,
                background: C.accentSoft,
                border: `1px solid ${C.accentLine}`,
              }}
            >
              {Math.round(traffic * 1.5).toLocaleString()}
              <span className="text-[0.4375rem] font-medium text-ink3">req/s</span>
            </span>
            <input
              type="range"
              min={100}
              max={10000}
              value={traffic}
              onChange={async (e) => {
                const v = +e.target.value
                setTraffic(v)
                if (!trafficRunning || !appReady) return
                clearTimeout(trafficDebounce.current)
                trafficDebounce.current = setTimeout(async () => {
                  const res = await apiSetTraffic(sessionId, v)
                  if (!res.ok) setTrafficError(res.error || 'traffic update failed')
                  else setTrafficError(null)
                }, 300)
              }}
              className="w-14 h-0.5 cursor-pointer shrink-0 self-center"
              style={{
                accentColor: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.accent) : C.ink3,
                opacity: trafficRunning ? 1 : 0.45,
              }}
            />
            <button
              onClick={async () => {
                if (!appReady) return
                const next = !trafficRunning
                setTrafficError(null)
                setTrafficRunning(next)
                try {
                  const res = await apiSetTraffic(sessionId, next ? traffic : 0)
                  if (!res.ok) {
                    setTrafficError(res.error || 'traffic start failed')
                    setTrafficRunning(false)
                  }
                } catch (e) {
                  setTrafficError(e.message)
                  setTrafficRunning(false)
                }
              }}
              className="inline-flex items-center justify-center h-6 max-h-7 self-center font-mono text-[0.5625rem] font-bold px-2 rounded shrink-0 tracking-wide uppercase leading-none"
              style={{
                border: trafficRunning ? `1px solid ${C.crit}66` : 'none',
                background: trafficRunning ? 'rgba(248,113,113,0.15)' : C.accent,
                color: trafficRunning ? C.crit : C.bg0,
                cursor: !appReady ? 'not-allowed' : 'pointer',
                opacity: !appReady ? 0.35 : 1,
                pointerEvents: !appReady ? 'none' : 'auto',
              }}
              onMouseEnter={e => {
                if (!appReady) return
                if (trafficRunning) e.currentTarget.style.background = 'rgba(248,113,113,0.25)'
                else e.currentTarget.style.filter = 'brightness(1.08)'
              }}
              onMouseLeave={e => {
                if (trafficRunning) e.currentTarget.style.background = 'rgba(248,113,113,0.15)'
                else e.currentTarget.style.filter = 'none'
              }}
            >
              {trafficRunning ? '■ stop' : '▶ start'}
            </button>
          </div>
          {showBootInMetrics ? (
            <MetricsBootPanel
              bootPhase={bootPhase}
              bootProgress={bootProgressEffective}
              sessionError={sessionError}
              onRetry={onRetry}
              waitingForSession={sessionLoading && !sessionId}
            />
          ) : (
          <div className="flex items-center h-full min-w-0 flex-1">
          <MetricCell
            label="P99 latency"
            loading={!metrics}
            value={`${metrics?.latency_p99 ?? 0}ms`}
            raw={metrics?.latency_p99 ?? 0}
            metricKey="p99"
            flashing={flashing.p99}
          />
          <MetricCell
            label="Error rate"
            loading={!metrics}
            value={`${metrics?.error_rate ?? 0}%`}
            raw={metrics?.error_rate ?? 0}
            metricKey="errorRate"
          />
          <MetricCell
            label="DB conn"
            loading={!metrics}
            value={`${metrics?.db_pool_used ?? metrics?.db_connections_active ?? 0}/${metrics?.db_pool_size ?? 100}`}
            raw={metrics?.db_pool_used ?? metrics?.db_connections_active ?? 0}
            metricKey="dbConn"
            unit={metrics ? `${Math.round((metrics.db_pool_used ?? metrics.db_connections_active ?? 0) / (metrics.db_pool_size ?? 100) * 100)}% pool used` : ''}
            flashing={flashing.dbConn}
          />
          <MetricCell
            label="Cache hit"
            loading={!metrics}
            value={metrics?.redis_hit_ratio != null ? `${metrics.redis_hit_ratio}%` : '—'}
            unit={metrics && metrics.redis_hit_ratio == null ? 'no cache yet' : ''}
          />
          <MetricCell label="DB cpu" loading={!metrics} value={`${metrics?.db_cpu ?? 0}%`} />
          </div>
          )}
          {trafficError && (
            <div className="px-2 py-0.5 min-w-[120px] border-r border-line1 flex items-center gap-1 font-mono text-[0.5625rem] text-crit shrink-0">
              <span className="font-bold">⚠</span>
              {trafficError}
            </div>
          )}
        </div>

        {/* ── Dockview workspace + docked AI sidebar ──────────── */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 relative">
            <DockviewReact
              components={DV_COMPONENTS}
              tabComponents={DV_TAB_COMPONENTS}
              rightHeaderActionsComponent={PanelHeaderActions}
              onReady={onReady}
              theme={themeAbyss}
              style={{ height: '100%', width: '100%' }}
            />
          </div>

          {/* AI panel — docked sidebar (default) */}
          {aiOpen && !aiFloating && (
            <AiPanel
              sessionId={sessionId}
              codeContext={codeContext}
              onClose={() => setAiOpen(false)}
              floating={false}
              onToggleFloat={() => setAiFloating(true)}
            />
          )}
        </div>

        {/* AI panel — floating overlay */}
        {aiOpen && aiFloating && (
          <AiPanel
            sessionId={sessionId}
            codeContext={codeContext}
            onClose={() => { setAiOpen(false); setAiFloating(false) }}
            floating
            onToggleFloat={() => setAiFloating(false)}
          />
        )}

        {/* Floating dockview panels */}
        {floatingPanels.map((panelId, idx) => {
          const meta = PANEL_META[panelId]
          const Renderer = FLOATING_RENDERERS[panelId]
          if (!meta || !Renderer) return null
          return (
            <FloatingWrapper
              key={panelId}
              title={meta.title}
              color={meta.color}
              defaultW={500}
              defaultH={400}
              defaultX={80 + idx * 30}
              defaultY={120 + idx * 30}
              onClose={() => onDockBack(panelId)}
              onDock={() => onDockBack(panelId)}
            >
              <Renderer />
            </FloatingWrapper>
          )
        })}

      </div>
    </SessionCtx.Provider>
  )
}
