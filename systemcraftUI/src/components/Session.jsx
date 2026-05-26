import { useState, useCallback, useEffect, useContext, createContext, useRef } from 'react'
import { Box, Chip, Tooltip } from '@mui/material'
import { DockviewReact } from 'dockview'
import { themeAbyss } from 'dockview-core'
import 'dockview/dist/styles/dockview.css'
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome'
import { C } from '../theme'
import DiagramPanel from '../panels/DiagramPanel'
import TutorPanel from '../panels/TutorPanel'
import TerminalPanel from '../panels/TerminalPanel'
import CodePanel from '../panels/CodePanel'
import AiPanel from '../panels/AiPanel'
import FloatingWrapper from './FloatingWrapper'
import { metricsEventSource, applyState, setTraffic as apiSetTraffic, addComponent as apiAddComponent, saveSession, listSavedSessions, resumeSession, renameSavedSession, deleteSavedSession } from '../lib/api'
import { useSessionLifecycle } from '../hooks/useSessionLifecycle'

/* ── Shared context so panel components get live props ─────────── */
export const SessionCtx = createContext({})

/* ── Panel components registered with dockview ─────────────────── */
function DvTerminal() {
  return <Box sx={{ height: '100%', overflow: 'hidden' }}><TerminalPanel /></Box>
}
function DvDiagram() {
  const { traffic } = useContext(SessionCtx)
  return <Box sx={{ height: '100%', overflow: 'hidden' }}><DiagramPanel traffic={traffic} /></Box>
}
function DvTutor() {
  const { target, advanced, onAdvance, onFinish } = useContext(SessionCtx)
  return (
    <Box sx={{ height: '100%', overflow: 'hidden' }}>
      <TutorPanel target={target} advanced={advanced} onAdvance={onAdvance} onFinish={onFinish} />
    </Box>
  )
}
function DvCode() {
  const { onApply, onContextChange, onAiOpen } = useContext(SessionCtx)
  return <Box sx={{ height: '100%', overflow: 'hidden' }}><CodePanel onApply={onApply} onContextChange={onContextChange} onAiOpen={onAiOpen} /></Box>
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
    <Tooltip title={thr ? `warn ≥ ${thr.warn}  ·  critical ≥ ${thr.bad}` : ''} arrow placement="bottom" disableHoverListener={!thr}>
      <Box sx={{
        display: 'flex', flexDirection: 'column', gap: 0.3,
        px: 2, py: 1,
        borderRight: `1px solid ${C.line1}`, '&:last-child': { borderRight: 'none' },
        minWidth: 88, cursor: thr ? 'help' : 'default',
        '@keyframes flashCell': { '0%': { background: 'transparent' }, '25%': { background: t === 'bad' ? C.critSoft : C.warnSoft }, '100%': { background: 'transparent' } },
        animation: flashing ? 'flashCell 0.7s ease-out' : 'none',
      }}>
        <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700, color: C.ink3, letterSpacing: '0.1em', textTransform: 'uppercase' }}>{label}</Box>
        <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '1.05rem', fontWeight: 700, color, lineHeight: 1 }}>{value}</Box>
        {unit && <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', color: C.ink3 }}>{unit}</Box>}
      </Box>
    </Tooltip>
  )
}

/* ── Progress steps ─────────────────────────────────────────────── */
const STEPS = ['Baseline', 'Cache layer', 'Thundering herd', 'Hot key']

/* ── Main Session ────────────────────────────────────────────────── */
export default function Session({ view, liveSessionId, sessionLoading, sessionError, onRetry, onBack, onFinish, userTag }) {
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
  const [savedSessions, setSavedSessions] = useState([])
  const [showSessionMenu, setShowSessionMenu] = useState(false)
  const [editingLabel, setEditingLabel] = useState(false)
  const sessionMenuRef = useRef(null)
  const apiRef = useRef(null)

  const target = view?.target || view?.slug || 'cache-aside'
  const sessionId = liveSessionId ?? view?.session_id
  const scenario = view?.scenario || 'url_shortener'
  const { isConnected } = useSessionLifecycle(sessionId)
  const OBJECTIVE = 'Diagnose connection pool exhaustion then add a Redis cache layer — cache hit ratio must exceed 85%.'

  const onAddComponent = useCallback(async (component) => {
    if (!sessionId) return
    try {
      await apiAddComponent(sessionId, component)
      // Optimistically mark as booting — SSE component_added will finalize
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

  const handleLoadSessions = useCallback(async () => {
    if (!userTag) return
    try {
      const data = await listSavedSessions(userTag)
      setSavedSessions(data.saved || [])
      setShowSessionMenu(prev => !prev)
    } catch (e) {
      console.error('loadSessions failed:', e)
    }
  }, [userTag])

  const handleResumeSession = useCallback(async (savedEntry) => {
    try {
      const info = await resumeSession(savedEntry.saved_id)
      if (info && info.session_id) {
        // Persist session label as user alias before navigating
        if (savedEntry.label) {
          try {
            localStorage.setItem(`sc_slabel_${info.session_id}`, savedEntry.label)
          } catch {}
        }
        // Store the concept→session mapping for the resumed session's concept
        if (savedEntry.concept_slug) {
          try {
            const map = JSON.parse(localStorage.getItem('sc_concept_sessions') || '{}')
            map[savedEntry.concept_slug] = info.session_id
            localStorage.setItem('sc_concept_sessions', JSON.stringify(map))
          } catch {}
        }
        // Navigate to the concept page for this session
        const targetPath = savedEntry.concept_slug
          ? `/concept/${savedEntry.concept_slug}`
          : `/scenario/${savedEntry.scenario}`
        window.location.href = targetPath
      }
    } catch (e) {
      console.error('resumeSession failed:', e)
    }
  }, [])

  const handleNewSession = useCallback(() => {
    window.location.href = window.location.pathname
  }, [])

  // Close session menu on outside click
  useEffect(() => {
    if (!showSessionMenu) return
    const handler = (e) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target)) {
        setShowSessionMenu(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showSessionMenu])

  // SSE metrics stream
  useEffect(() => {
    if (!sessionId) return
    const es = metricsEventSource(sessionId)
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        if (data.error) return

        // Component lifecycle events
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

        // Regular metrics update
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
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minHeight: 0 }}>

        {/* ── Progress bar ──────────────────────────────────────── */}
        <Box sx={{ height: 3, flexShrink: 0, bgcolor: C.line1 }}>
          <Box sx={{ width: `${(currentStep / STEPS.length) * 100}%`, height: '100%', bgcolor: C.accent, transition: 'width 0.6s ease' }} />
        </Box>

        {/* ── Step tracker ──────────────────────────────────────── */}
        <Box sx={{ height: 30, flexShrink: 0, display: 'flex', alignItems: 'center', px: 2, bgcolor: C.bg1, borderBottom: `1px solid ${C.line1}`, overflowX: 'auto' }}>
          <Box component="button" onClick={onBack} sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.625rem', fontWeight: 700, color: C.ink3, background: 'none', border: 'none', cursor: 'pointer', px: 1, py: 0.5, mr: 1.5, borderRadius: 1, whiteSpace: 'nowrap', '&:hover': { color: C.ink1, bgcolor: C.bg2 } }}>
            ← catalog
          </Box>
          {STEPS.map((s, i) => {
            const done  = i < currentStep - 1
            const active = i === currentStep - 1
            const locked = i > currentStep - 1
            return (
              <Box key={s} sx={{ display: 'flex', alignItems: 'center' }}>
                <Box
                  component={locked ? 'div' : 'button'}
                  onClick={locked ? undefined : () => setCurrentStep(i + 1)}
                  sx={{
                    display: 'flex', alignItems: 'center', gap: 0.75, px: 1, py: 0.375,
                    borderRadius: 1, border: 'none', background: 'none',
                    cursor: locked ? 'default' : 'pointer',
                    opacity: locked ? 0.6 : 1,
                    transition: 'opacity 0.15s, background 0.15s',
                    '&:hover': locked ? {} : { bgcolor: C.bg2 },
                  }}
                >
                  <Box sx={{
                    width: 15, height: 15, borderRadius: '50%', flexShrink: 0,
                    bgcolor: done ? C.ok : active ? C.accent : C.line3,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontFamily: '"JetBrains Mono"', fontSize: '0.4375rem', color: C.bg0, fontWeight: 700,
                  }}>
                    {done ? '✓' : i + 1}
                  </Box>
                  <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.6875rem', fontWeight: active ? 700 : 500, color: active ? C.ink1 : done ? C.ok : C.ink2, whiteSpace: 'nowrap' }}>
                    {s}
                  </Box>
                </Box>
                {i < STEPS.length - 1 && <Box sx={{ width: 10, height: 1, bgcolor: C.line2, flexShrink: 0 }} />}
              </Box>
            )
          })}
          <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 1, pl: 2 }}>
            {/* Session label + status */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: isConnected ? C.ok : C.crit, flexShrink: 0 }} />
              {editingLabel ? (
                <Box
                  component="input"
                  value={sessionLabel}
                  onChange={e => setSessionLabel(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleRenameSession() }}
                  onBlur={() => { setEditingLabel(false) }}
                  autoFocus
                  sx={{
                    fontFamily: '"JetBrains Mono"', fontSize: '0.625rem', color: C.ink1,
                    bgcolor: C.bg2, border: `1px solid ${C.accentLine}`, borderRadius: 0.5,
                    px: 0.5, py: 0.125, width: 120, outline: 'none',
                  }}
                />
              ) : (
                <Box
                  component="button"
                  onClick={handleRenameSession}
                  title="Click to rename"
                  sx={{
                    fontFamily: '"JetBrains Mono"', fontSize: '0.625rem', color: C.ink2,
                    background: 'none', border: 'none', cursor: 'pointer',
                    px: 0.5, borderRadius: 0.5, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    '&:hover': { color: C.ink1, bgcolor: C.bg2 },
                  }}
                >{sessionLabel}</Box>
              )}
              <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', color: C.ink3 }}>· sc_{sessionId?.slice(0,8) ?? '…'}</Box>
            </Box>

            {sessionLoading ? (
              <Box sx={{
                fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', color: C.ink3,
                bgcolor: C.bg2, border: `1px solid ${C.line2}`, borderRadius: 1,
                px: 1.5, py: 0.125,
                '@keyframes pulseBoot': {
                  '0%': { opacity: 0.4 },
                  '50%': { opacity: 1 },
                  '100%': { opacity: 0.4 },
                },
                animation: 'pulseBoot 0.8s ease-in-out infinite',
              }}>
                booting session...
              </Box>
            ) : sessionError ? (
              <Box
                component="button"
                onClick={onRetry}
                sx={{
                  fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700,
                  color: C.crit, bgcolor: C.critSoft,
                  border: `1px solid ${C.crit}44`, borderRadius: 1,
                  px: 1.5, py: 0.125, cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  '&:hover': { bgcolor: 'rgba(248,113,113,0.18)' },
                }}
              >
                session error — retry
              </Box>
            ) : (
              <>
                {/* Save button */}
                <Box
                  component="button"
                  onClick={handleSaveSession}
                  title="Save session"
                  sx={{
                    fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700,
                    color: sessionSavedId ? C.ok : C.ink3,
                    bgcolor: 'transparent',
                    border: `1px solid ${sessionSavedId ? C.ok + '44' : C.line3}`,
                    borderRadius: 0.75, px: 1, py: 0.125, cursor: 'pointer',
                    '&:hover': { bgcolor: C.bg2, color: C.ink1 },
                  }}
                >{sessionSavedId ? 'saved' : 'save'}</Box>

                {/* Load sessions dropdown */}
                <Box ref={sessionMenuRef} sx={{ position: 'relative' }}>
                  <Box
                    component="button"
                    onClick={handleLoadSessions}
                    title="Load saved session"
                    sx={{
                      fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700,
                      color: showSessionMenu ? C.accent : C.ink3, bgcolor: showSessionMenu ? C.accentSoft : 'transparent',
                      border: `1px solid ${showSessionMenu ? C.accentLine : C.line3}`, borderRadius: 0.75, px: 1, py: 0.125, cursor: 'pointer',
                      display: 'inline-flex', alignItems: 'center', gap: 0.5,
                      '&:hover': { bgcolor: C.bg2, color: C.ink1 },
                    }}
                  >load <Box component="span" sx={{ fontSize: '0.4rem', opacity: 0.6 }}>▼</Box></Box>
                  {showSessionMenu && (
                    <Box sx={{
                      position: 'absolute', top: '100%', right: 0, mt: 0.5,
                      bgcolor: C.bg1, border: `1px solid ${C.line2}`, borderRadius: 1,
                      minWidth: 200, maxHeight: 240, overflowY: 'auto', zIndex: 1000,
                      boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
                    }}>
                      <Box sx={{ px: 1.5, py: 0.75, fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', fontWeight: 700, color: C.ink3, letterSpacing: '0.1em', textTransform: 'uppercase', borderBottom: `1px solid ${C.line1}` }}>
                        saved sessions
                      </Box>
                      {savedSessions.length === 0 ? (
                        <Box sx={{ px: 1.5, py: 1, fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', color: C.ink3 }}>no saved sessions</Box>
                      ) : (
                        savedSessions.map(s => (
                          <Box key={s.saved_id} sx={{ display: 'flex', alignItems: 'center', borderBottom: `1px solid ${C.line0}`, '&:last-child': { borderBottom: 'none' } }}>
                            <Box
                              component="button"
                              onClick={() => {
                                setShowSessionMenu(false)
                                handleResumeSession(s)
                              }}
                              sx={{
                                flex: 1, textAlign: 'left',
                                fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', color: C.ink2,
                                bgcolor: 'transparent', border: 'none', cursor: 'pointer',
                                px: 1.5, py: 0.75, minWidth: 0,
                                '&:hover': { bgcolor: C.bg2, color: C.ink1 },
                              }}
                            >
                              <Box sx={{ fontWeight: 700, color: C.ink1 }}>{s.label}</Box>
                              <Box sx={{ fontSize: '0.5rem', color: C.ink3, mt: 0.25 }}>
                                {s.scenario} / {s.state} · sc_{s.session_id?.slice(0,8)}
                              </Box>
                            </Box>
                            <Box
                              component="button"
                              onClick={async (e) => {
                                e.stopPropagation()
                                try {
                                  await deleteSavedSession(s.saved_id)
                                  setSavedSessions(prev => prev.filter(x => x.saved_id !== s.saved_id))
                                } catch (e2) {
                                  console.error('delete failed:', e2)
                                }
                              }}
                              title="Delete saved session"
                              sx={{
                                fontFamily: '"JetBrains Mono"', fontSize: '0.625rem', color: C.ink4,
                                background: 'none', border: 'none', cursor: 'pointer',
                                px: 1, py: 0.5, flexShrink: 0, lineHeight: 1,
                                '&:hover': { color: C.crit },
                              }}
                            >×</Box>
                          </Box>
                        ))
                      )}
                      <Box
                        component="button"
                        onClick={() => { setShowSessionMenu(false); handleNewSession() }}
                        sx={{
                          display: 'block', width: '100%', textAlign: 'center',
                          fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700,
                          color: C.accent, bgcolor: C.accentSoft,
                          border: 'none', borderTop: `1px solid ${C.accentLine}`,
                          cursor: 'pointer', px: 1.5, py: 0.75,
                          '&:hover': { bgcolor: C.accent, color: C.bg0 },
                        }}
                      >+ new session</Box>
                    </Box>
                  )}
                </Box>

                <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.625rem', color: C.ink2, border: `1px solid ${C.line3}`, borderRadius: 0.75, px: 1, py: 0.25 }}>$0.18</Box>
                <Box
                  component="button"
                  onClick={() => setAiOpen(o => !o)}
                  sx={{
                    display: 'inline-flex', alignItems: 'center', gap: 0.75,
                    fontFamily: '"IBM Plex Sans", sans-serif', fontSize: '0.875rem', fontWeight: 700,
                    color: aiOpen ? C.bg0 : C.accent,
                    bgcolor: aiOpen ? C.accent : C.accentSoft,
                    border: `1.5px solid ${C.accent}`,
                    borderRadius: 1, px: 1.5, py: 0.25, cursor: 'pointer',
                    transition: 'all 0.15s', lineHeight: 1,
                    '&:hover': { bgcolor: C.accent, color: C.bg0 },
                  }}
                >
                  <AutoAwesomeIcon sx={{ fontSize: 17 }} />
                  AI
                </Box>
              </>
            )}
          </Box>
        </Box>

        {/* ── Mission strip ─────────────────────────────────────── */}
        <Box sx={{
          flexShrink: 0, px: 2, py: 0.625,
          bgcolor: C.bg0, borderBottom: `1px solid ${C.line1}`,
          borderLeft: `3px solid ${C.accent}`,
          display: 'flex', alignItems: 'center', gap: 2,
        }}>
          <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', fontWeight: 700, color: C.accent, letterSpacing: '0.1em', textTransform: 'uppercase', flexShrink: 0 }}>◆ Mission</Box>
          <Box sx={{ fontSize: '0.8125rem', fontWeight: 600, color: C.ink1, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{OBJECTIVE}</Box>
          <Chip label={`fix: ${target.replace(/-/g, ' ')}`} size="small" sx={{ flexShrink: 0, bgcolor: C.accentSoft, color: C.accent, border: `1px solid ${C.accentLine}`, fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700 }} />
        </Box>

        {/* ── Metrics bar ───────────────────────────────────────── */}
        <Box sx={{ flexShrink: 0, display: 'flex', alignItems: 'stretch', borderBottom: `1px solid ${C.line1}`, bgcolor: C.bg1, overflowX: 'auto' }}>
          <Box sx={{ px: 2, py: 0.75, borderRight: `1px solid ${C.line1}`, display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 240 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700, color: C.ink3, letterSpacing: '0.08em', textTransform: 'uppercase' }}>↑ Load — drag to stress test</Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.875rem', fontWeight: 700, color: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.ink1) : C.ink3 }}>
                  {Math.round(traffic * 1.5).toLocaleString()} <Box component="span" sx={{ fontSize: '0.5rem', color: C.ink3 }}>req/s</Box>
                </Box>
                <Box
                  component="button"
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
                  sx={{
                    fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', fontWeight: 700,
                    px: 0.75, py: 0.25, border: '1px solid',
                    borderColor: trafficRunning ? C.crit : C.accentLine,
                    bgcolor: trafficRunning ? 'rgba(255,80,80,0.1)' : C.accentSoft,
                    color: trafficRunning ? C.crit : C.accent,
                    borderRadius: '3px', cursor: sessionLoading ? 'not-allowed' : 'pointer', letterSpacing: '0.08em',
                    textTransform: 'uppercase', lineHeight: 1.4,
                    opacity: sessionLoading ? 0.35 : 1,
                    pointerEvents: sessionLoading ? 'none' : 'auto',
                    '&:hover': { opacity: 0.8 },
                  }}
                >
                  {trafficRunning ? '■ stop' : '▶ start'}
                </Box>
              </Box>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', fontWeight: 700, color: C.ink3, flexShrink: 0 }}>100</Box>
              <Box component="input" type="range" min={100} max={10000} value={traffic}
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
                sx={{ flex: 1, accentColor: trafficRunning ? (traffic > 7000 ? C.crit : traffic > 4000 ? C.warn : C.accent) : C.ink3, height: 4, cursor: 'pointer', opacity: trafficRunning ? 1 : 0.5 }} />
              <Box sx={{ fontFamily: '"JetBrains Mono"', fontSize: '0.5rem', fontWeight: 700, color: C.ink3, flexShrink: 0 }}>10k</Box>
            </Box>
          </Box>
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
            <Box sx={{
              px: 1.5, py: 0.75, minWidth: 160,
              borderRight: `1px solid ${C.line1}`,
              display: 'flex', alignItems: 'center', gap: 0.5,
              fontFamily: '"JetBrains Mono"', fontSize: '0.5625rem', color: C.crit,
            }}>
              <Box component="span" sx={{ fontWeight: 700 }}>⚠</Box>
              {trafficError}
            </Box>
          )}
        </Box>

        {/* ── Dockview workspace + docked AI sidebar ──────────── */}
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
          <Box sx={{ flex: 1, minWidth: 0, position: 'relative' }}>
            <DockviewReact
              components={DV_COMPONENTS}
              tabComponents={DV_TAB_COMPONENTS}
              rightHeaderActionsComponent={PanelHeaderActions}
              onReady={onReady}
              theme={themeAbyss}
              style={{ height: '100%', width: '100%' }}
            />
          </Box>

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
        </Box>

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

      </Box>
    </SessionCtx.Provider>
  )
}
