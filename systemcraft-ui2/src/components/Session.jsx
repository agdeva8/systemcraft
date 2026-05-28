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
import { metricsEventSource, applyState, setTraffic as apiSetTraffic, addComponent as apiAddComponent, saveSession, renameSavedSession } from '../lib/api'
import { useSessionLifecycle } from '../hooks/useSessionLifecycle'
import SessionManager from './SessionManager'
import { getUsername } from '../lib/user'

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

function MetricCell({ label, value, raw, metricKey, unit, flashing }) {
  const t = tone(raw ?? 0, metricKey)
  const color = t === 'bad' ? C.crit : t === 'warn' ? C.warn : t === 'ok' ? C.ok : C.ink2
  const thr = THRESHOLDS[metricKey]

  return (
    <div
      title={thr ? `warn ≥ ${thr.warn}  ·  critical ≥ ${thr.bad}` : ''}
      className="flex flex-col gap-0.5 px-4 py-2 border-r border-line1 last:border-r-0 min-w-[88px]"
      style={{
        cursor: thr ? 'help' : 'default',
        animation: flashing ? 'flashCell 0.7s ease-out' : 'none',
      }}
    >
      <div className="font-mono text-[0.5625rem] font-bold text-ink3 tracking-[0.1em] uppercase">{label}</div>
      <div className="font-mono text-[1.05rem] font-bold leading-none" style={{ color }}>{value}</div>
      {unit && <div className="font-mono text-[0.5rem] text-ink3">{unit}</div>}
    </div>
  )
}

/* ── Boot checklist ─────────────────────────────────────────────── */
function BootChecklist({ bootPhase, sessionLoading, isConnected }) {
  const [subStep, setSubStep] = useState(0)

  useEffect(() => {
    if (bootPhase !== 'booting' || !sessionLoading) return
    setSubStep(0)
    const t1 = setTimeout(() => setSubStep(1), 1800)
    const t2 = setTimeout(() => setSubStep(2), 3800)
    const t3 = setTimeout(() => setSubStep(3), 5500)
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3) }
  }, [bootPhase, sessionLoading])

  const steps = [
    { label: 'checked history',      done: bootPhase !== 'checking',                   active: bootPhase === 'checking' },
    { label: 'launching containers', done: !sessionLoading && subStep >= 0,            active: bootPhase === 'booting' && sessionLoading && subStep === 0 },
    { label: 'postgres',             done: !sessionLoading,                             active: bootPhase === 'booting' && sessionLoading && subStep === 1 },
    { label: 'app server',           done: !sessionLoading,                             active: bootPhase === 'booting' && sessionLoading && subStep === 2 },
    { label: 'health checks',        done: !sessionLoading,                             active: bootPhase === 'booting' && sessionLoading && subStep >= 3 },
    { label: 'metrics',              done: isConnected,                                 active: !sessionLoading && !isConnected },
  ]

  return (
    <div className="flex items-center gap-2">
      {steps.map((step, i) => {
        if (!step.done && !step.active) return null
        const color = step.done ? C.ok : C.warn
        return (
          <div key={step.label} className="flex items-center gap-1">
            <div
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background: color,
                animation: step.active ? 'bdp 0.9s ease-in-out infinite' : 'none',
              }}
            />
            <div className="font-mono text-[0.5rem] whitespace-nowrap" style={{ color: step.done ? C.ink4 : C.ink2 }}>
              {step.label}{step.active ? '...' : ''}
            </div>
            {i < steps.length - 1 && (step.done || step.active) && (
              <div className="ml-0.5 text-line3 text-[0.5rem] font-mono">·</div>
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
export default function Session({ view, liveSessionId, sessionLoading, sessionError, bootPhase = 'booting', onRetry, onBack, onFinish, userTag }) {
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
  const [currentState, setCurrentState] = useState(view?.state || 'state0_baseline')
  const [transitioning, setTransitioning] = useState(false)
  const [addableComponents, setAddableComponents] = useState(view?.addable_components || [])
  const [runningComponents, setRunningComponents] = useState(view?.running_components || [])
  const [lastComponentAdded, setLastComponentAdded] = useState(null)
  const [floatingPanels, setFloatingPanels] = useState([])
  const [sessionLabel, setSessionLabel] = useState(() => {
    const saved = view?.session_id ? localStorage.getItem(`sc_slabel_${view.session_id}`) : null
    return saved || view?.title || view?.slug || 'session'
  })
  const [sessionSavedId, setSessionSavedId] = useState(view?.saved_id || null)
  const [editingLabel, setEditingLabel] = useState(false)
  const [showSessionMgr, setShowSessionMgr] = useState(false)
  const apiRef = useRef(null)

  const username = getUsername()

  const target = view?.target || view?.slug || 'cache-aside'
  const sessionId = liveSessionId ?? view?.session_id
  const scenario = view?.scenario || 'url_shortener'
  const { isConnected } = useSessionLifecycle(sessionId)
  const OBJECTIVE = 'Diagnose connection pool exhaustion then add a Redis cache layer — cache hit ratio must exceed 85%.'

  const onAddComponent = useCallback(async (component) => {
    if (!sessionId) return
    try {
      await apiAddComponent(sessionId, component)
      setRunningComponents(prev => prev.includes(component) ? prev : [...prev, `${component}:booting`])
    } catch (e) {
      console.error('addComponent failed:', e)
    }
  }, [sessionId])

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

  // ── Session management handlers ──────────────────────────────────────────────
  const handleSaveSession = useCallback(async () => {
    if (!sessionId || !userTag) return
    try {
      const entry = await saveSession(sessionId, userTag, sessionLabel)
      setSessionSavedId(entry.saved_id)
      localStorage.setItem(`sc_slabel_${sessionId}`, sessionLabel)
    } catch (e) {
      console.error('saveSession failed:', e)
    }
  }, [sessionId, userTag, sessionLabel])

  const handleRenameSession = useCallback(async () => {
    if (editingLabel) {
      setEditingLabel(false)
      if (sessionId) {
        localStorage.setItem(`sc_slabel_${sessionId}`, sessionLabel)
      }
      if (sessionSavedId && userTag) {
        try {
          await renameSavedSession(sessionSavedId, sessionLabel)
        } catch (e) {
          console.error('renameSession failed:', e)
        }
      }
    } else {
      setEditingLabel(true)
    }
  }, [editingLabel, sessionSavedId, sessionLabel, userTag, sessionId])

  const handleNewSession = useCallback(() => {
    window.location.href = window.location.pathname
  }, [])

  // SSE metrics stream
  useEffect(() => {
    if (!sessionId) return
    const es = metricsEventSource(sessionId)
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.error) return

        if (data.type === 'component_added') {
          const { component, opens_file } = data
          setRunningComponents(prev => [...prev.filter(c => c !== `${component}:booting` && c !== component), component])
          setAddableComponents(prev => prev.filter(c => c !== component))
          if (opens_file) setLastComponentAdded({ component, opens_file })
          return
        }
        if (data.type === 'component_removed') {
          const { component } = data
          setRunningComponents(prev => prev.filter(c => c !== component))
          setAddableComponents(prev => prev.includes(component) ? prev : [...prev, component])
          return
        }

        if (data.running_components != null) setRunningComponents(data.running_components)
        if (data.addable_components != null) setAddableComponents(data.addable_components)
        setMetrics(data)
      } catch {}
    }
    return () => es.close()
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
        <div className="h-[30px] shrink-0 flex items-center px-4 bg-bg1 border-b border-line1 overflow-x-auto">
          <button
            onClick={onBack}
            className="font-mono text-[0.625rem] font-bold text-ink3 bg-transparent border-none cursor-pointer px-2 py-1 mr-3 rounded-lg whitespace-nowrap hover:text-ink1 hover:bg-bg2"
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
                  <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg opacity-60">
                    <div
                      className="w-[15px] h-[15px] rounded-full shrink-0 flex items-center justify-center font-mono text-[0.4375rem] text-bg0 font-bold"
                      style={{ background: C.line3 }}
                    >
                      {i + 1}
                    </div>
                    <div className="font-mono text-[0.6875rem] font-medium text-ink2 whitespace-nowrap">
                      {s}
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setCurrentStep(i + 1)}
                    className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-transparent border-none cursor-pointer transition-all hover:bg-bg2"
                  >
                    <div
                      className="w-[15px] h-[15px] rounded-full shrink-0 flex items-center justify-center font-mono text-[0.4375rem] text-bg0 font-bold"
                      style={{ background: done ? C.ok : active ? C.accent : C.line3 }}
                    >
                      {done ? '✓' : i + 1}
                    </div>
                    <div
                      className="font-mono text-[0.6875rem] whitespace-nowrap"
                      style={{ color: active ? C.ink1 : done ? C.ok : C.ink2, fontWeight: active ? 700 : 500 }}
                    >
                      {s}
                    </div>
                  </button>
                )}
                {i < STEPS.length - 1 && <div className="w-2.5 h-px bg-line2 shrink-0" />}
              </div>
            )
          })}
          <div className="ml-auto flex items-center gap-2 pl-4">
            {sessionError ? (
              <button
                onClick={onRetry}
                className="font-mono text-[0.5625rem] font-bold whitespace-nowrap rounded-lg px-3 py-0.5 cursor-pointer"
                style={{
                  color: C.crit,
                  background: C.critSoft,
                  border: `1px solid ${C.crit}44`,
                }}
                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(248,113,113,0.18)' }}
                onMouseLeave={e => { e.currentTarget.style.background = C.critSoft }}
              >
                session error — retry
              </button>
            ) : (sessionLoading || !isConnected) ? (
              <BootChecklist bootPhase={bootPhase} sessionLoading={sessionLoading} isConnected={isConnected} />
            ) : (
              <>
                <div className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: isConnected ? C.ok : C.crit }} />
                <button
                  onClick={() => setShowSessionMgr(o => !o)}
                  className="inline-flex items-center gap-1.5 font-mono text-[0.5625rem] font-bold rounded-md px-2 py-0.5 cursor-pointer transition-all hover:bg-bg2 hover:text-ink1"
                  style={{
                    color: showSessionMgr ? C.accent : C.ink2,
                    background: showSessionMgr ? C.accentSoft : 'transparent',
                    border: `1px solid ${showSessionMgr ? C.accentLine : C.line2}`,
                  }}
                  onMouseEnter={e => {
                    if (!showSessionMgr) {
                      e.currentTarget.style.borderColor = C.line3
                    }
                  }}
                  onMouseLeave={e => {
                    if (!showSessionMgr) {
                      e.currentTarget.style.borderColor = C.line2
                    }
                  }}
                >
                  ≡ Sessions
                </button>
                <div className="font-mono text-[0.625rem] text-ink2 rounded-md px-2 py-0.5" style={{ border: `1px solid ${C.line3}` }}>$0.18</div>
                <button
                  onClick={() => setAiOpen(o => !o)}
                  className="inline-flex items-center gap-1.5 font-['IBM_Plex_Sans'] text-sm font-bold rounded-lg px-3 py-0.5 cursor-pointer transition-all leading-none"
                  style={{
                    color: aiOpen ? C.bg0 : C.accent,
                    background: aiOpen ? C.accent : C.accentSoft,
                    border: `1.5px solid ${C.accent}`,
                  }}
                  onMouseEnter={aiOpen ? undefined : e => {
                    e.currentTarget.style.background = C.accent
                    e.currentTarget.style.color = C.bg0
                  }}
                  onMouseLeave={aiOpen ? undefined : e => {
                    e.currentTarget.style.background = C.accentSoft
                    e.currentTarget.style.color = C.accent
                  }}
                >
                  <Sparkles size={17} />
                  AI
                </button>
              </>
            )}
          </div>
        </div>

        {/* ── Mission strip ─────────────────────────────────────── */}
        <div
          className="shrink-0 px-4 py-1.5 bg-bg0 flex items-center gap-4 border-b border-line1"
          style={{ borderLeft: `3px solid ${C.accent}` }}
        >
          <div className="font-mono text-[0.5rem] font-bold text-accent tracking-[0.1em] uppercase shrink-0">◆ Mission</div>
          <div className="text-[0.8125rem] font-semibold text-ink1 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{OBJECTIVE}</div>
          <span
            className="shrink-0 font-mono text-[0.5625rem] font-bold"
            style={{ color: C.accent, background: C.accentSoft, border: `1px solid ${C.accentLine}` }}
          >
            fix: {target.replace(/-/g, ' ')}
          </span>
        </div>

        {/* ── Metrics bar ───────────────────────────────────────── */}
        <div className="shrink-0 flex items-stretch border-b border-line1 bg-bg1 overflow-x-auto">
          <div className="px-4 py-1.5 border-r border-line1 flex flex-col gap-1 min-w-[240px]">
            <div className="flex items-center justify-between">
              <div className="font-mono text-[0.5625rem] font-bold text-ink3 tracking-[0.08em] uppercase">↑ Load — drag to stress test</div>
              <div className="flex items-center gap-2">
                <div className="font-mono text-sm font-bold" style={{ color: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.ink1) : C.ink3 }}>
                  {Math.round(traffic * 1.5).toLocaleString()} <span className="text-[0.5rem] text-ink3">req/s</span>
                </div>
                <button
                  onClick={async () => {
                    if (!sessionId) return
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
                  className="font-mono text-[0.5625rem] font-bold px-1.5 py-0.5 border rounded-sm tracking-[0.08em] uppercase leading-[1.4] transition-opacity hover:opacity-80"
                  style={{
                    borderColor: trafficRunning ? C.crit : C.accentLine,
                    background: trafficRunning ? 'rgba(255,80,80,0.1)' : C.accentSoft,
                    color: trafficRunning ? C.crit : C.accent,
                    cursor: sessionLoading ? 'not-allowed' : 'pointer',
                    opacity: sessionLoading ? 0.35 : 1,
                    pointerEvents: sessionLoading ? 'none' : 'auto',
                  }}
                >
                  {trafficRunning ? '■ stop' : '▶ start'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="font-mono text-[0.5rem] font-bold text-ink3 shrink-0">100</div>
              <input
                type="range"
                min={100}
                max={10000}
                value={traffic}
                onChange={async e => {
                  const v = +e.target.value
                  setTraffic(v)
                  if (!trafficRunning || !sessionId) return
                  clearTimeout(trafficDebounce.current)
                  trafficDebounce.current = setTimeout(async () => {
                    const res = await apiSetTraffic(sessionId, v)
                    if (!res.ok) setTrafficError(res.error || 'traffic update failed')
                    else setTrafficError(null)
                  }, 300)
                }}
                className="flex-1 h-1 cursor-pointer"
                style={{
                  accentColor: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.accent) : C.ink3,
                  opacity: trafficRunning ? 1 : 0.5,
                }}
              />
              <div className="font-mono text-[0.5rem] font-bold text-ink3 shrink-0">10k</div>
            </div>
          </div>
          <MetricCell label="P99 latency"
            value={metrics ? `${metrics.latency_p99 ?? 0}ms` : '…'}
            raw={metrics?.latency_p99 ?? 0} metricKey="p99" flashing={flashing.p99} />
          <MetricCell label="Error rate"
            value={metrics ? `${metrics.error_rate ?? 0}%` : '…'}
            raw={metrics?.error_rate ?? 0} metricKey="errorRate" />
          <MetricCell label="DB conn"
            value={metrics ? `${metrics.db_pool_used ?? metrics.db_connections_active ?? 0}/${metrics.db_pool_size ?? 100}` : '…'}
            raw={metrics?.db_pool_used ?? metrics?.db_connections_active ?? 0} metricKey="dbConn"
            unit={metrics ? `${Math.round((metrics.db_pool_used ?? metrics.db_connections_active ?? 0) / (metrics.db_pool_size ?? 100) * 100)}% pool used` : ''}
            flashing={flashing.dbConn} />
          <MetricCell label="Cache hit"
            value={metrics?.redis_hit_ratio != null ? `${metrics.redis_hit_ratio}%` : '—'}
            unit={metrics?.redis_hit_ratio == null ? 'no cache yet' : ''} />
          <MetricCell label="DB cpu"
            value={metrics ? `${metrics.db_cpu ?? 0}%` : '…'} />
          {/* ── traffic error ─────────────────────────────────── */}
          {trafficError && (
            <div className="px-3 py-1.5 min-w-[160px] border-r border-line1 flex items-center gap-1 font-mono text-[0.5625rem] text-crit">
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

        {showSessionMgr && (
          <SessionManager
            userTag={userTag}
            username={username}
            currentSessionId={sessionId}
            currentConceptSlug={view?.slug}
            currentLabel={sessionLabel}
            onSave={handleSaveSession}
            onNewSession={handleNewSession}
            onClose={() => setShowSessionMgr(false)}
          />
        )}

        {/* Animation keyframes */}
        <style>{`
          @keyframes flashCell {
            0% { background: transparent; }
            25% { background: ${tone(0, 'fake')} }
            100% { background: transparent; }
          }
          @keyframes bdp {
            0% { opacity: 0.3; }
            50% { opacity: 1; }
            100% { opacity: 0.3; }
          }
        `}</style>

      </div>
    </SessionCtx.Provider>
  )
}
