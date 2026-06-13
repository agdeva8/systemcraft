import { useState, useCallback, useEffect, useContext, createContext, useRef, useMemo } from 'react'
import { DockviewReact } from 'dockview'
import { themeAbyss } from 'dockview-core'
import 'dockview/dist/styles/dockview.css'
import { Sparkles, Terminal, Boxes, BookOpen, Code, Play, Activity, Compass, X } from 'lucide-react'
import ThemeToggle from './ThemeToggle'
import { C } from '../theme'
import DiagramPanel from '../panels/DiagramPanel'
import TutorPanel from '../panels/TutorPanel'
import TerminalPanel from '../panels/TerminalPanel'
import CodePanel from '../panels/CodePanel'
import LoadConsolePanel from '../panels/LoadConsolePanel'
import GuidePanel from '../panels/GuidePanel'
import AiPanel from '../panels/AiPanel'
import FloatingWrapper from './FloatingWrapper'
import ErrorBoundary from './ErrorBoundary'
import { metricsEventSource, bootEventSource, getSessionInfo, applyState, setTraffic as apiSetTraffic, addComponent as apiAddComponent, removeComponent as apiRemoveComponent, fetchManifest } from '../lib/api'
import { SCENARIO_META, SCENARIO_META_FALLBACK, SCENARIO_SERVICES } from '../lib/scenarioConfig'
import { useSessionLifecycle } from '../hooks/useSessionLifecycle'

/* ── Shared context so panel components get live props ─────────── */
export const SessionCtx = createContext({})

/* ── Panel components registered with dockview ─────────────────── */
function DvTerminal() {
  return <div className="h-full overflow-hidden"><ErrorBoundary name="Terminal"><TerminalPanel /></ErrorBoundary></div>
}
function DvDiagram() {
  const { traffic } = useContext(SessionCtx)
  return <div className="h-full overflow-hidden"><ErrorBoundary name="Diagram"><DiagramPanel traffic={traffic} /></ErrorBoundary></div>
}
function DvTutor() {
  const { target, advanced, onAdvance, onFinish } = useContext(SessionCtx)
  return (
    <div className="h-full overflow-hidden">
      <ErrorBoundary name="Tutor"><TutorPanel target={target} advanced={advanced} onAdvance={onAdvance} onFinish={onFinish} /></ErrorBoundary>
    </div>
  )
}
function DvCode() {
  const { onApply, onContextChange, onAiOpen } = useContext(SessionCtx)
  return <div className="h-full overflow-hidden"><ErrorBoundary name="Code"><CodePanel onApply={onApply} onContextChange={onContextChange} onAiOpen={onAiOpen} /></ErrorBoundary></div>
}
function DvLoad() {
  return <div className="h-full overflow-hidden"><ErrorBoundary name="Load"><LoadConsolePanel /></ErrorBoundary></div>
}
const DV_COMPONENTS = {
  terminal: DvTerminal,
  diagram: DvDiagram,
  tutor: DvTutor,
  code: DvCode,
  load: DvLoad,
}

/* ── Tab icons (lucide) ────────────────────────────────────────── */
const TAB_ICONS = { terminal: Terminal, diagram: Boxes, tutor: BookOpen, code: Code, load: Activity }

/* ── Panel metadata ─────────────────────────────────────────────── */
const PANEL_META = {
  terminal: { title: 'Live Console',    verb: 'Observe',    ring: C.crit   },
  diagram:  { title: 'Architecture',    verb: 'Diagnose',   ring: C.warn   },
  tutor:    { title: 'Socratic Tutor',  verb: 'Understand', ring: C.accent },
  code:     { title: 'Code Editor',     verb: 'Fix',        ring: C.ok     },
  load:     { title: 'Load',            verb: 'Traffic',    ring: C.accent },
}

/* ── Tab renderer (dual-mode TabBtn pattern) ────────────────────── */
function CustomTab({ api }) {
  const m = PANEL_META[api.id]
  const Icon = TAB_ICONS[api.id]
  const [active, setActive] = useState(api.isActive ?? false)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    const sub = api.onDidActiveChange?.((e) => {
      if (mounted.current) setActive(e.isActive)
    })
    return () => {
      mounted.current = false
      sub?.dispose?.()
    }
  }, [api])

  if (!m) return <span style={{ padding: '0 8px', fontFamily: 'var(--font-mono)', fontSize: 11, color: C.ink3 }}>{api.id}</span>

  return (
    <span style={{
      display: 'flex', alignItems: 'center', gap: 9, padding: '0 16px', height: '100%',
      borderBottom: active ? `2px solid var(--accent)` : '2px solid transparent',
      background: active ? 'var(--surface)' : 'transparent',
    }}>
      <span style={{
        width: 20, height: 20, borderRadius: '50%',
        border: `1.5px solid ${active ? m.ring : 'var(--border-strong)'}`,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: active ? m.ring : C.ink4, flexShrink: 0,
      }}>
        <Icon size={11} strokeWidth={2} />
      </span>
      <span style={{ textAlign: 'left', lineHeight: 1.15 }}>
        <span style={{
          display: 'block', fontFamily: 'var(--font-mono)', fontSize: '0.8125rem',
          fontWeight: 600, whiteSpace: 'nowrap',
          color: active ? C.ink1 : C.ink3,
        }}>{m.title}</span>
        <span style={{
          display: 'block', fontFamily: 'var(--font-mono)', fontSize: '0.5625rem',
          whiteSpace: 'nowrap',
          color: active ? m.ring : C.ink4,
        }}>{m.verb}</span>
      </span>
    </span>
  )
}

/* ── Panel content renderers for floating mode ─────────────────── */
function FloatingTerminal() { return <ErrorBoundary name="Terminal"><TerminalPanel /></ErrorBoundary> }
function FloatingDiagram() {
  const { traffic } = useContext(SessionCtx)
  return <ErrorBoundary name="Diagram"><DiagramPanel traffic={traffic} /></ErrorBoundary>
}
function FloatingTutor() {
  const { target, advanced, onAdvance, onFinish } = useContext(SessionCtx)
  return <ErrorBoundary name="Tutor"><TutorPanel target={target} advanced={advanced} onAdvance={onAdvance} onFinish={onFinish} /></ErrorBoundary>
}
function FloatingCode() {
  const { onApply, onContextChange, onAiOpen } = useContext(SessionCtx)
  return <ErrorBoundary name="Code"><CodePanel onApply={onApply} onContextChange={onContextChange} onAiOpen={onAiOpen} /></ErrorBoundary>
}
function FloatingLoad() {
  return <ErrorBoundary name="Load"><LoadConsolePanel /></ErrorBoundary>
}
const FLOATING_RENDERERS = {
  terminal: FloatingTerminal,
  diagram: FloatingDiagram,
  tutor: FloatingTutor,
  code: FloatingCode,
  load: FloatingLoad,
}

const DV_TAB_COMPONENTS = {
  terminal: CustomTab,
  diagram: CustomTab,
  tutor: CustomTab,
  code: CustomTab,
  load: CustomTab,
}

/* ── Per-group header action buttons ────────────────────────────── */
const BTN = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 22, height: 22, borderRadius: 3, border: 'none', background: 'none',
  cursor: 'pointer', color: C.ink3, flexShrink: 0,
  transition: 'color 0.12s, background 0.12s',
  fontFamily: 'var(--font-mono)', fontSize: 11,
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
        onMouseEnter={e => { e.currentTarget.style.color = C.accent; e.currentTarget.style.background = 'color-mix(in srgb, var(--surface-3) 60%, transparent)' }}
        onMouseLeave={e => { e.currentTarget.style.color = C.ink3; e.currentTarget.style.background = 'none' }}
        onClick={handlePopout}
      >↗</button>
      <button
        title={isMax ? 'Restore' : 'Maximize'}
        style={{ ...BTN, color: isMax ? C.accent : C.ink3 }}
        onMouseEnter={e => { e.currentTarget.style.color = C.ink1; e.currentTarget.style.background = 'color-mix(in srgb, var(--surface-3) 60%, transparent)' }}
        onMouseLeave={e => { e.currentTarget.style.color = isMax ? C.accent : C.ink3; e.currentTarget.style.background = 'none' }}
        onClick={handleMax}
      >{isMax ? '⊟' : '⊞'}</button>
    </div>
  )
}

/* ── Boot progress (inline strip for load row) ──────────────────── */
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

const BOOT_COMP_LABEL = {
  postgres: 'bringing up postgres',
  redis: 'bringing up redis',
  cassandra: 'bringing up cassandra',
  localstack: 'bringing up s3',
  s3: 'bringing up s3',
  kafka: 'bringing up kafka',
  elasticsearch: 'bringing up elasticsearch',
}

function BootProgressInline({ bootPhase, bootProgress, sessionError, waitingForSession, runningComponents = [] }) {
  if (sessionError) {
    return (
      <div className="flex items-center gap-3 flex-1 min-w-0">
        <span className="font-mono text-[0.5625rem]" style={{ color: C.crit }}>{sessionError}</span>
      </div>
    )
  }

  if (waitingForSession) {
    return (
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <div className="w-2 h-2 rounded-full border-2 border-accent border-t-transparent animate-spin shrink-0" />
        <span className="font-mono text-[0.5625rem]" style={{ color: C.ink3 }}>creating session…</span>
      </div>
    )
  }

  const step = bootProgress?.step || 'starting'

  // Data-driven: the backend emits step=<component> as each component becomes
  // ready (redis, cassandra, postgres, localstack, …) in boot order, then 'app',
  // then 'ready'. Build the chip list from the session's real components so the
  // strip reflects the actual scenario, not a hardcoded postgres/app pipeline.
  const comps = (runningComponents && runningComponents.length) ? runningComponents : ['app']
  const nonApp = comps.filter(c => c !== 'app')
  const order = ['starting', 'image', 'container', ...nonApp, 'app', 'ready']
  let stepIdx = order.indexOf(step)
  // keepalive / unknown step (heartbeat after components) → treat as late-boot
  if (stepIdx === -1) stepIdx = order.indexOf('app')
  const idxOf = (k) => order.indexOf(k)

  const pipeline = [
    { key: 'container', label: 'creating container', done: stepIdx > idxOf('container'), active: stepIdx >= 0 && stepIdx <= idxOf('container') },
    ...nonApp.map(c => ({ key: c, label: BOOT_COMP_LABEL[c] || `bringing up ${c}`, done: stepIdx > idxOf(c), active: step === c })),
    { key: 'app', label: 'starting app server', done: step === 'ready' || stepIdx > idxOf('app'), active: step === 'app' },
    { key: 'metrics', label: 'metrics streaming', done: false, active: step === 'ready' },
  ]

  return (
    <div className="flex items-center gap-0 flex-1 min-w-0 overflow-x-auto">
      {pipeline.map((s, i) => {
        const isActive = s.active && !s.done
        const dotColor = s.done ? C.ok : isActive ? C.accent : C.ink4
        const textColor = s.done ? C.ok : isActive ? C.ink1 : C.ink4
        return (
          <span key={s.key} className="flex items-center gap-1 shrink-0">
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background: dotColor,
                animation: isActive ? 'bdp 0.9s ease-in-out infinite' : 'none',
              }}
            />
            <span
              className="font-mono text-[0.5625rem] whitespace-nowrap"
              style={{ color: textColor, fontWeight: isActive ? 600 : 400 }}
            >
              {s.label}{isActive ? '…' : s.done ? ' ✓' : ''}
            </span>
            {i < pipeline.length - 1 && (
              <span className="font-mono text-[0.5rem] px-1" style={{ color: C.ink4 }}>·</span>
            )}
          </span>
        )
      })}
    </div>
  )
}

/* ── Progress steps (replaced below from scenario config) ─────── */

/* ── Dockview CSS overrides — dual-mode tab strip ───────────────── */
const DV_STYLE = `
  .dockview-theme-abyss {
    --dv-group-view-background-color: var(--bg);
    --dv-tabs-and-actions-container-background-color: var(--surface-2);
    --dv-activegroup-visiblepanel-tab-background-color: transparent;
    --dv-activegroup-hiddenpanel-tab-background-color: transparent;
    --dv-inactivegroup-visiblepanel-tab-background-color: transparent;
    --dv-inactivegroup-hiddenpanel-tab-background-color: transparent;
    --dv-tab-divider-color: var(--border);
    --dv-activegroup-visiblepanel-tab-color: var(--ink);
    --dv-activegroup-hiddenpanel-tab-color: var(--ink-3);
    --dv-inactivegroup-visiblepanel-tab-color: var(--ink-3);
    --dv-inactivegroup-hiddenpanel-tab-color: var(--ink-4);
    --dv-separator-border: var(--border);
    --dv-paneview-header-border-color: var(--border);
    --dv-scrollbar-background-color: var(--border-2);
    --dv-icon-hover-background-color: var(--surface-3);
    --dv-tabs-and-actions-container-height: auto;
  }
  .dockview-theme-abyss .dv-tabs-and-actions-container {
    border-bottom: 1px solid var(--border);
  }
  .dockview-theme-abyss .dv-groupview .dv-tabs-and-actions-container {
    padding: 0;
  }
  .dockview-theme-abyss .dv-tab {
    background: transparent !important;
  }
  .dockview-theme-abyss .dv-tab.dv-active-tab {
    background: transparent !important;
  }
  .dockview-theme-abyss .dv-tab.dv-inactive-tab {
    background: transparent !important;
  }
  .dockview-theme-abyss .dv-groupview .dv-content-container {
    background: var(--bg);
  }
`

/* ── Main Session ────────────────────────────────────────────────── */
export default function Session({ view, liveSessionId, sessionLoading, sessionError, bootPhase = 'booting', bootProgress = null, onRetry, onBack, onNewSession, onCancelBoot, onFinish, userTag }) {
  const [traffic, setTraffic]         = useState(2340)
  const [trafficRunning, setTrafficRunning] = useState(false)
  const [trafficStarting, setTrafficStarting] = useState(false)
  const [trafficError, setTrafficError]     = useState(null)
  const trafficDebounce = useRef(null)
  const [advanced, setAdvanced]       = useState(false)
  const [currentStep, setCurrentStep] = useState(1)
  const [flashing, setFlashing]       = useState({})
  const [aiOpen, setAiOpen]           = useState(false)
  const [guideOpen, setGuideOpen]     = useState(false)
  const [guideSeen, setGuideSeen]     = useState(false)
  const [aiFloating, setAiFloating]   = useState(false)
  const [codeContext, setCodeContext]  = useState(null)
  const [terminalContext, setTerminalContext] = useState(null)
  const [metrics, setMetrics]         = useState(null)
  const [localBootProgress, setLocalBootProgress] = useState(null)
  const [currentState, setCurrentState] = useState(view?.state || 'state0_baseline')
  const [transitioning, setTransitioning] = useState(false)
  const [addableComponents, setAddableComponents] = useState(view?.addable_components || [])
  const [runningComponents, setRunningComponents] = useState(view?.running_components || [])
  const [lastComponentAdded, setLastComponentAdded] = useState(null)
  const [floatingPanels, setFloatingPanels] = useState([])
  const [manifest, setManifest] = useState(null)
  const [manifestVersion, setManifestVersion] = useState(0)
  const apiRef = useRef(null)
  const pendingRemoval = useRef(new Set())
  const sessionId = liveSessionId ?? view?.session_id
  const sessionIdRef = useRef(sessionId)

  useEffect(() => { sessionIdRef.current = sessionId }, [sessionId])

  // Unmount cleanup — stop k6 traffic when leaving the session page
  useEffect(() => () => {
    const sid = sessionIdRef.current
    if (sid) apiSetTraffic(sid, 0).catch(() => {})
  }, [])

  const target = view?.target || view?.slug || 'cache-aside'
  const bootProgressEffective = bootProgress || localBootProgress
  const metricsLive = Boolean(metrics && !metrics.error && metrics.ts)
  // Boot is complete when the SSE says ready/done OR when metrics are streaming
  // (app is up). Relying on the SSE alone strands terminals if the 'ready'
  // event is missed — metricsLive is the safety net so canConnect still flips.
  const bootComplete = Boolean(
    bootProgressEffective?.done ||
    bootProgressEffective?.step === 'ready' ||
    metricsLive
  )
  const sessionReady = Boolean(sessionId) && !sessionError
  const terminalsReady = Boolean(sessionId) && !sessionError
  const appReady = Boolean(sessionId && !sessionError && metricsLive)
  const showBootInMetrics = !appReady
  const scenario = view?.scenario || 'url_shortener'
  const scenarioMeta = SCENARIO_META[scenario] || SCENARIO_META_FALLBACK
  const STEPS = scenarioMeta.steps
  const OBJECTIVE = scenarioMeta.objective
  const { isConnected } = useSessionLifecycle(sessionId)

  // Step tracker follows the actual infra state (stateN_… → step N+1) so
  // concept-first boots into deeper states show the right position.
  useEffect(() => {
    const m = /^state(\d+)/.exec(currentState || '')
    if (m) setCurrentStep(Math.min(parseInt(m[1], 10) + 1, STEPS.length))
  }, [currentState, STEPS.length])

  // Persist scenario + sessionId for downstream use (e.g. Scorecard)
  useEffect(() => { sessionStorage.setItem('scenario', scenario) }, [scenario])
  useEffect(() => { if (sessionId) sessionStorage.setItem('lastSessionId', sessionId) }, [sessionId])

  // Clear the transient "starting…" state once k6 actually reports running (or safety timeout).
  // Also clear if trafficRunning gets reset externally (e.g. stopTraffic by component add/remove).
  useEffect(() => {
    if (!trafficStarting) return
    // If traffic is confirmed running, we're done starting
    if (metrics?.traffic?.running) { setTrafficStarting(false); return }
    // If trafficRunning became false while we were starting, the attempt was aborted externally
    if (!trafficRunning) { setTrafficStarting(false); return }
    // Safety timeout: if k6 never reports running, reset both so the button goes back to 'start'
    const t = setTimeout(() => {
      setTrafficStarting(false)
      setTrafficRunning(false)
    }, 8000)
    return () => clearTimeout(t)
  }, [trafficStarting, trafficRunning, metrics])

  const onAddComponent = useCallback(async (component) => {
    stopTraffic()
    if (!sessionId || !appReady) return
    const prevState = currentState
    // Advance frontend state up-front so the topology-driven diagram reflects
    // the new component immediately (rendered as "starting…" while it boots)
    // instead of waiting on the full ~30-120s boot before the manifest moves.
    const targetState = manifest?.topology?.addable?.find(a => a.id === component)?.addsState
    if (targetState) setCurrentState(targetState)
    setRunningComponents(prev => prev.includes(component) ? prev : [...prev, `${component}:booting`])
    try {
      await apiAddComponent(sessionId, component)
    } catch (e) {
      console.error('addComponent failed:', e)
      setRunningComponents(prev => prev.filter(c => c !== component && c !== `${component}:booting`))
      if (targetState) setCurrentState(prevState)
    }
  }, [sessionId, appReady, manifest, currentState])

  const onRemoveComponent = useCallback(async (component) => {
    stopTraffic()
    if (!sessionId || !appReady) return
    pendingRemoval.current.add(component)
    setRunningComponents(prev => prev.map(c =>
      c === component || c === `${component}:booting` ? `${component}:removing` : c
    ))
    try {
      await apiRemoveComponent(sessionId, component)
      // Revert frontend state to the pre-add state so manifest refetch
      // picks up the reverted topology (kafka removed from base)
      const svcCfg = SCENARIO_SERVICES[scenario]
      const svcEntry = svcCfg?.addable?.find(a => a.id === component)
      if (svcEntry?.removeState) {
        setCurrentState(svcEntry.removeState)
      }
      setRunningComponents(prev => prev.filter(c => c !== `${component}:removing`))
      setAddableComponents(prev => prev.includes(component) ? prev : [...prev, component])
      pendingRemoval.current.delete(component)
    } catch (e) {
      console.error('removeComponent failed:', e)
      pendingRemoval.current.delete(component)
      setRunningComponents(prev => prev.map(c => c === `${component}:removing` ? component : c))
    }
  }, [sessionId, appReady, scenario])

  const onTransitionState = useCallback(async (newState) => {
    stopTraffic()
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

  // Stop k6 traffic before any session reload / infra change
  const stopTraffic = useCallback(async () => {
    if (!sessionId) return
    apiSetTraffic(sessionId, 0).catch(() => {})
    setTrafficRunning(false)
    if (trafficDebounce.current) {
      clearTimeout(trafficDebounce.current)
      trafficDebounce.current = null
    }
  }, [sessionId])

  const handleNewSession = useCallback(async () => {
    await stopTraffic()
    if (onNewSession) {
      onNewSession()
    } else {
      window.location.href = window.location.pathname
    }
  }, [onNewSession, stopTraffic])

  const handleBack = useCallback(async () => {
    await stopTraffic()
    onBack()
  }, [stopTraffic, onBack])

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
            // Backend state + running_components changed server-side; refetch
            // manifest so terminal tabs / internals pick up the new component
            setManifestVersion(v => v + 1)
            return
          }
          if (data.type === 'component_removed') {
            const { component } = data
            pendingRemoval.current.delete(component)
            setRunningComponents(prev => prev.filter(c => c !== component && c !== `${component}:removing`))
            setAddableComponents(prev => prev.includes(component) ? prev : [...prev, component])
            setManifestVersion(v => v + 1)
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

  // Fetch manifest once session is ready (scenario-aware panels depend on it)
  useEffect(() => {
    if (!sessionId || !appReady) return
    let cancelled = false
    fetchManifest(sessionId).then(m => { if (!cancelled) setManifest(m) }).catch(() => {})
    return () => { cancelled = true }
  }, [sessionId, appReady, currentState, manifestVersion])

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
      id: 'load', component: 'load', tabComponent: 'load', title: 'Load',
      position: { direction: 'within', referencePanel: 'terminal' },
    })
    event.api.addPanel({
      id: 'code', component: 'code', tabComponent: 'code', title: 'Code Editor',
      position: { direction: 'within', referencePanel: 'tutor' },
    })
    event.api.addPanel({
      id: 'diagram', component: 'diagram', tabComponent: 'diagram', title: 'Architecture',
      position: { direction: 'right', referencePanel: 'tutor' },
    })
    event.api.getPanel('terminal')?.api.setActive()
  }, [])

  // Stable callback references — prevents useMemo recomputation and consumer re-renders
  const onClearLastComponentAdded = useCallback(() => setLastComponentAdded(null), [])
  const onAdvance = useCallback(() => setAdvanced(true), [])
  const onApply = useCallback(() => { stopTraffic(); setAdvanced(true) }, [stopTraffic])
  const onAiOpen = useCallback(() => setAiOpen(true), [])

  // Context value memoized EXCLUDING `metrics` from deps so that consumers reading
  // only stable properties (scenario, currentState, sessionId, etc.) do NOT re-render
  // on every 2-second SSE metrics tick. The live metrics bar in this component reads
  // `metrics` from the state variable directly, not from context.
  const ctxValue = useMemo(() => ({
    traffic,
    trafficRunning,
    trafficStarting,
    stopTraffic,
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
    manifest,
    addableComponents,
    runningComponents,
    lastComponentAdded,
    onClearLastComponentAdded,
    onTransitionState,
    onAddComponent,
    onRemoveComponent,
    onAdvance,
    onFinish,
    onApply,
    onContextChange: setCodeContext,
    onTerminalContextChange: setTerminalContext,
    onAiOpen,
    onPopout,
  }), [
    traffic,
    trafficRunning,
    trafficStarting,
    stopTraffic,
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
    manifest,
    addableComponents,
    runningComponents,
    lastComponentAdded,
    onClearLastComponentAdded,
    onTransitionState,
    onAddComponent,
    onRemoveComponent,
    onAdvance,
    onFinish,
    onApply,
    onAiOpen,
    onPopout,
    // NOTE: `metrics` intentionally excluded — it changes every 2s on SSE tick.
    // Including it would create a new ctxValue object reference on every tick,
    // causing ALL context consumers to re-render regardless of which properties they read.
  ])

  // Slider fill percent for gradient styling
  const sliderMin = 100
  const sliderMax = 10000
  const sliderPct = useMemo(() => ((traffic - sliderMin) / (sliderMax - sliderMin)) * 100, [traffic])

  return (
    <SessionCtx.Provider value={ctxValue}>
      <style>{DV_STYLE}</style>
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">

        {/* ── Header ────────────────────────────────────────────── */}
        <div className="h-[38px] shrink-0 flex items-center gap-4 px-4 border-b"
          style={{ background: 'var(--surface)', borderBottomColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <svg width={24} height={24} viewBox="0 0 40 40" fill="none" className="shrink-0">
              <rect width="40" height="40" rx="11" fill="var(--accent)"/>
              <circle cx="20" cy="9.5" r="3.1" fill="var(--accent-ink)"/>
              <circle cx="10" cy="29" r="3.1" fill="var(--accent-ink)"/>
              <circle cx="30" cy="29" r="3.1" fill="var(--accent-ink)"/>
              <path d="M20 9.5 10 29M20 9.5 30 29M10 29h20" stroke="var(--accent-ink)" strokeWidth="2" strokeOpacity="0.62"/>
            </svg>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8125rem', fontWeight: 500, color: C.ink1, letterSpacing: '0.02em' }}>
              System<span style={{ color: 'var(--accent)' }}>Craft</span>
            </span>
            <span className="hidden sm:block" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', color: C.ink3 }}>
              / distributed systems trainer
            </span>
          </div>
          <div className="flex-1" />
          <ThemeToggle />
        </div>

        {/* ── Step tracker ──────────────────────────────────────── */}
        <div className="shrink-0 flex items-center px-4 py-1 border-b overflow-x-auto gap-2"
          style={{ background: 'var(--surface)', borderBottomColor: 'var(--border)' }}>
          <button
            onClick={handleBack}
            className="font-mono text-[0.625rem] font-medium whitespace-nowrap flex items-center gap-1 flex-shrink-0 cursor-pointer border-0 bg-transparent"
            style={{ color: C.ink4 }}
            onMouseEnter={e => { e.currentTarget.style.color = C.ink2 }}
            onMouseLeave={e => { e.currentTarget.style.color = C.ink4 }}
          >
            ← catalog
          </button>
          <span className="w-px h-3 shrink-0" style={{ background: 'var(--border)' }} />
          {STEPS.map((s, i) => {
            const done  = i < currentStep - 1
            const active = i === currentStep - 1
            const locked = i > currentStep - 1
            return (
              <span key={s} className="flex items-center gap-1 shrink-0">
                <span className="flex items-center gap-1" style={{ opacity: locked ? 0.35 : 1 }}>
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 flex items-center justify-center"
                    style={{
                      fontFamily: 'var(--font-mono)', fontSize: '0.5rem', fontWeight: 600,
                      background: done ? 'var(--ok)' : active ? 'var(--accent)' : 'var(--surface-3)',
                      color: done ? '#fff' : active ? 'var(--accent-ink)' : C.ink4,
                    }}
                  >
                    {done ? '✓' : i + 1}
                  </span>
                  <span
                    className="font-mono whitespace-nowrap"
                    style={{
                      fontSize: '0.6875rem',
                      fontWeight: active ? 500 : 400,
                      color: active ? C.ink3 : C.ink4,
                    }}
                  >
                    {s}
                  </span>
                </span>
                {i < STEPS.length - 1 && <span className="w-3 h-px mx-0.5 shrink-0" style={{ background: 'var(--border-2)' }} />}
              </span>
            )
          })}

          <span className="ml-auto flex items-center gap-2 pl-3 shrink-0">
            {sessionReady && (
              <span className="w-1 h-1 rounded-full shrink-0" title={isConnected ? 'connected' : 'disconnected'} style={{ background: isConnected ? 'var(--ok)' : 'var(--crit)' }} />
            )}
            {bootComplete && (
              <button
                onClick={handleNewSession}
                className="inline-flex items-center font-mono text-[0.625rem] font-medium rounded px-2 py-0.5 cursor-pointer transition-all shrink-0"
                style={{
                  color: C.ink4,
                  background: 'transparent',
                  border: `1px solid var(--border)`,
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.color = C.crit
                  e.currentTarget.style.borderColor = 'color-mix(in srgb, var(--crit) 40%, transparent)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.color = C.ink4
                  e.currentTarget.style.borderColor = 'var(--border)'
                }}
              >
                restart
              </button>
            )}
            <button
              onClick={() => { setGuideOpen(o => !o); setGuideSeen(true) }}
              className="inline-flex items-center gap-1 font-sans text-[0.6875rem] font-semibold rounded px-2 py-0.5 cursor-pointer transition-all leading-none shrink-0"
              style={{
                color: guideOpen ? 'var(--accent-ink)' : 'var(--ok)',
                background: guideOpen ? 'var(--ok)' : 'var(--ok-soft)',
                border: `1px solid color-mix(in srgb, var(--ok) 40%, transparent)`,
              }}
              title="Hands-on guide for this scenario state"
            >
              <Compass size={12} />
              {guideSeen ? 'Guide' : 'Guide · start here'}
            </button>
            {bootComplete && (
              <button
                onClick={() => setAiOpen(o => !o)}
                className="inline-flex items-center gap-1 font-sans text-[0.6875rem] font-semibold rounded px-2 py-0.5 cursor-pointer transition-all leading-none shrink-0"
                style={{
                  color: aiOpen ? 'var(--accent-ink)' : C.accent,
                  background: aiOpen ? C.accent : 'var(--accent-soft)',
                  border: `1px solid var(--accent-line)`,
                  boxShadow: aiOpen ? 'var(--shadow-accent)' : 'none',
                }}
              >
                <Sparkles size={12} />
                AI
              </button>
            )}
          </span>
        </div>

        {/* ── Progress bar ──────────────────────────────────────── */}
        <div className="h-[2px] shrink-0" style={{ background: 'var(--surface-3)' }}>
          <div className="h-full transition-[width] duration-600 ease" style={{ width: `${(currentStep / STEPS.length) * 100}%`, background: 'var(--accent)' }} />
        </div>

        {/* ── Mission strip ─────────────────────────────────────── */}
        <div
          className="shrink-0 px-4 py-0.5 flex items-center gap-2 border-b"
          style={{ background: 'var(--surface)', borderBottomColor: 'var(--border)' }}
        >
          <span className="sc-label flex-shrink-0" style={{ fontSize: '0.5rem', color: C.ink4 }}>Mission</span>
          <span className="text-[0.875rem] font-normal leading-snug flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"
            style={{ fontFamily: 'var(--font-sans)', color: C.ink2 }}>{OBJECTIVE}</span>
          <span
            className="inline-flex items-center justify-center shrink-0 font-mono text-[0.625rem] font-medium rounded px-2 py-0.5 whitespace-nowrap"
            style={{ color: C.ink4, background: 'var(--surface-2)', border: `1px solid var(--border)` }}
          >
            fix · {target.replace(/-/g, ' ')}
          </span>
        </div>

        {/* ── Load row ──────────────────────────────────────────── */}
        <div className="shrink-0 flex items-center gap-3 px-4 h-[38px] border-b overflow-x-auto"
          style={{ background: 'var(--surface)', borderBottomColor: 'var(--border)' }}>
          <span className="sc-label flex-shrink-0">Load</span>

          {/* Value chip — number horizontally centered, unit absolute right */}
          <span
            className="inline-flex items-center rounded shrink-0 box-border"
            style={{
              position: 'relative',
              fontFamily: 'var(--font-mono)',
              fontSize: '0.8125rem', fontWeight: 600, lineHeight: 1,
              color: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.ink1) : C.ink2,
              background: 'var(--surface-2)',
              border: `1px solid var(--border)`,
              borderRadius: 'var(--radius-sm)',
              padding: '0 10px', height: 28,
              width: 116,
            }}
          >
            <span style={{
              display: 'block', width: '100%', textAlign: 'center',
              fontVariantNumeric: 'tabular-nums',
            }}>{((metrics?.rps && metrics.rps > 0) ? metrics.rps : traffic).toLocaleString()}</span>
            <span style={{
              position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
              fontSize: '0.5rem', lineHeight: 1, fontWeight: 400, color: C.ink4,
              pointerEvents: 'none',
            }}>req/s</span>
          </span>

          {/* Styled slider */}
          <input
            type="range"
            min={sliderMin}
            max={sliderMax}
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
            className="shrink-0 cursor-pointer"
            style={{
              width: 150, height: 6,
              borderRadius: 3,
              appearance: 'none',
              WebkitAppearance: 'none',
              accentColor: 'var(--accent)',
              background: `linear-gradient(to right, var(--accent) ${sliderPct}%, var(--surface-3) ${sliderPct}%)`,
              opacity: trafficRunning ? 1 : 0.45,
            }}
          />

          {/* Ghost Start button — click toggles traffic on/off */}
          <button
            onClick={async () => {
              // Guard: require app ready; if currently starting, treat click as cancel
              if (!appReady) return
              const isStarting = trafficStarting
              const wasRunning = trafficRunning
              // If starting, cancel the start attempt
              // If running, stop traffic
              // If idle, start traffic
              const shouldStart = !wasRunning && !isStarting
              const shouldStop = wasRunning || isStarting
              if (!shouldStart && !shouldStop) return

              setTrafficError(null)

              if (shouldStart) {
                setTrafficRunning(true)
                setTrafficStarting(true)
              } else {
                // stopping or cancelling
                setTrafficRunning(false)
                setTrafficStarting(false)
              }

              try {
                const res = await apiSetTraffic(sessionId, shouldStart ? traffic : 0)
                if (!res.ok) {
                  setTrafficError(res.error || 'traffic start failed')
                  setTrafficRunning(false)
                  setTrafficStarting(false)
                }
              } catch (e) {
                setTrafficError(e.message)
                setTrafficRunning(false)
                setTrafficStarting(false)
              }
            }}
            className="inline-flex items-center gap-1.5 font-mono text-[0.6875rem] font-medium px-2.5 py-1 rounded-md cursor-pointer transition-colors shrink-0 leading-none uppercase"
            style={{
              background: 'var(--surface)',
              color: C.ink1,
              border: `1px solid var(--border-2)`,
              opacity: !appReady ? 0.35 : 1,
              pointerEvents: !appReady ? 'none' : 'auto',
            }}
            onMouseEnter={e => {
              if (!appReady) return
              e.currentTarget.style.background = 'var(--surface-2)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.background = 'var(--surface)'
            }}
          >
            {trafficStarting ? (
              <span className="inline-block w-3 h-3 rounded-full animate-spin shrink-0"
                style={{ border: '2px solid color-mix(in srgb, var(--ink-4) 30%, transparent)', borderTopColor: 'var(--ink-2)' }} />
            ) : (
              <Play size={12} strokeWidth={2.5} />
            )}
            {trafficStarting ? 'starting…' : trafficRunning ? 'stop' : 'start'}
          </button>

          <span className="w-px h-4 shrink-0" style={{ background: 'var(--border)' }} />

          {/* Inline metrics (when app ready) */}
          {appReady && metrics && (() => {
            const fmtPct = (v) => v != null ? `${(v * 100).toFixed(1)}%` : '—'
            const fmtMs = (v) => v != null ? `${Math.round(v)}ms` : '—'
            const fmtPctRaw = (v) => v != null ? `${v.toFixed(1)}%` : '—'
            const isStreamProc = scenario === 'stream_proc'

            const cells = []

            // p99 latency
            {
              const v = metrics.latency_p99
              const color = v == null ? C.ink4 : v >= 400 ? C.crit : v >= 200 ? C.warn : C.ok
              cells.push({ label: 'p99', value: fmtMs(v), color })
            }
            // error rate
            {
              const v = metrics.error_rate
              const color = v == null ? C.ink4 : v >= 1.5 ? C.crit : v >= 0.5 ? C.warn : C.ok
              cells.push({ label: 'err', value: fmtPctRaw(v), color })
            }
            // db conns
            {
              const used = metrics.db_pool_used ?? metrics.db_connections_active
              const size = metrics.db_pool_size ?? 20
              const pct = used != null ? used / size : null
              const color = pct == null ? C.ink4 : pct >= 0.9 ? C.crit : pct >= 0.6 ? C.warn : C.ok
              cells.push({ label: 'db', value: used != null ? `${used}/${size}` : '—', color })
            }
            // cache hit (only for non-stream_proc scenarios)
            if (!isStreamProc) {
              const v = metrics.redis_hit_ratio
              const color = v == null ? C.ink4 : v >= 0.85 ? C.ok : v >= 0.5 ? C.warn : C.crit
              cells.push({ label: 'cache', value: fmtPct(v), color })
            }
            // consumer lag (for stream_proc only)
            if (isStreamProc) {
              const v = metrics.kafka_consumer_lag
              const color = v == null ? C.ink4 : v > 5000 ? C.crit : v > 500 ? C.warn : C.ok
              cells.push({ label: 'lag', value: v != null ? v.toLocaleString() : '—', color })
            }
            // db cpu
            {
              const v = metrics.db_cpu_percent ?? metrics.db_cpu
              const color = v == null ? C.ink4 : v > 90 ? C.crit : v > 70 ? C.warn : C.ok
              cells.push({ label: 'cpu', value: v != null ? `${Math.round(v)}%` : '—', color })
            }

            return cells.map((cell, i) => (
              <span key={cell.label} className="flex items-center gap-1 shrink-0">
                <span className="font-mono text-[0.5rem] uppercase tracking-wider" style={{ color: C.ink3 }}>{cell.label}</span>
                <span className="font-mono text-[0.6875rem] font-semibold tabular-nums" style={{ color: cell.color }}>{cell.value}</span>
                {i < cells.length - 1 && (
                  <span className="font-mono text-[0.5rem] px-0.5" style={{ color: C.ink4 }}>·</span>
                )}
              </span>
            ))
          })()}

          {/* Boot progress inline (when booting) */}
          {showBootInMetrics && (
            <BootProgressInline
              bootPhase={bootPhase}
              bootProgress={bootProgressEffective}
              sessionError={sessionError}
              waitingForSession={sessionLoading && !sessionId}
              runningComponents={runningComponents}
            />
          )}

          {/* Retry button for errors */}
          {sessionError && (
            <button
              onClick={onRetry}
              className="font-mono text-[0.5625rem] font-bold whitespace-nowrap rounded px-2 py-0.5 cursor-pointer shrink-0"
              style={{ color: C.crit, background: 'var(--crit-soft)', border: `1px solid color-mix(in srgb, var(--crit) 27%, transparent)` }}
            >
              retry
            </button>
          )}

          {/* Traffic error */}
          {trafficError && (
            <span className="font-mono text-[0.5625rem] shrink-0" style={{ color: C.crit }}>
              {trafficError}
            </span>
          )}
        </div>

        {/* ── Dockview workspace + docked AI sidebar ──────────── */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 relative">
            <ErrorBoundary name="Workspace">
              <DockviewReact
                components={DV_COMPONENTS}
                tabComponents={DV_TAB_COMPONENTS}
                rightHeaderActionsComponent={PanelHeaderActions}
                onReady={onReady}
                theme={themeAbyss}
                style={{ height: '100%', width: '100%' }}
              />
            </ErrorBoundary>
          </div>

          {/* Guide — docked sidebar, separate from the workspace tabs */}
          {guideOpen && (
            <div
              className="shrink-0 border-l flex flex-col overflow-hidden"
              style={{ width: 420, borderLeftColor: 'var(--border)', background: 'var(--surface)' }}
            >
              <div
                className="h-[36px] shrink-0 px-3 border-b flex items-center gap-2"
                style={{ borderBottomColor: 'var(--border)', background: 'var(--surface-2)' }}
              >
                <Compass size={15} style={{ color: 'var(--ok)' }} />
                <div className="font-mono text-[0.8125rem] font-semibold flex-1 tracking-[0.02em]" style={{ color: C.ink1 }}>
                  Guide
                </div>
                <button
                  onClick={() => setGuideOpen(false)}
                  className="p-1 transition-colors cursor-pointer"
                  style={{ color: C.ink4 }}
                  onMouseEnter={e => { e.currentTarget.style.color = C.ink1 }}
                  onMouseLeave={e => { e.currentTarget.style.color = C.ink4 }}
                  title="Close"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <ErrorBoundary name="Guide"><GuidePanel /></ErrorBoundary>
              </div>
            </div>
          )}

          {/* AI panel — docked sidebar (default) */}
          {aiOpen && !aiFloating && (
            <AiPanel
              sessionId={sessionId}
              codeContext={codeContext}
              terminalContext={terminalContext}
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
            terminalContext={terminalContext}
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
              color={meta.ring}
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
