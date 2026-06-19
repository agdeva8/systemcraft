import { useState, useEffect, useRef, useCallback } from 'react'
import { BrowserRouter, Routes, Route, useNavigate, useParams, useLocation } from 'react-router-dom'
import { C } from './theme'
import ErrorBoundary from './components/ErrorBoundary'
import ThemeToggle from './components/ThemeToggle'
import Landing from './components/Landing'
import ConceptBootPage from './components/ConceptBootPage'
import Session from './components/Session'
import Scorecard from './components/Scorecard'
import { getUserTag, getUsername } from './lib/user'
import { fetchCatalog, createSession, destroySession, getSessionInfo, registerUser, waitForBoot } from './lib/api'

let _isPageRefreshing = false

// ── Shared catalog context via prop drilling ──────────────────────────────────

function LoadingScreen() {
  return (
    <div className="flex h-full items-center justify-center bg-bg0">
      <div className="font-mono text-[0.8125rem] text-ink3">
        Loading...
      </div>
    </div>
  )
}

// ── Header ────────────────────────────────────────────────────────────────────

function Header() {
  const location = useLocation()
  const navigate = useNavigate()
  const isLanding = location.pathname === '/' || location.pathname === ''
  const isScorecard = location.pathname === '/scorecard'
  const isSession = location.pathname.startsWith('/concept') || location.pathname.startsWith('/scenario')

  // Session route renders its own compact header (with theme toggle); avoid a duplicate.
  if (isSession) return null

  return (
    <div className="h-12 shrink-0 flex items-center gap-4 px-6 border-b border-line1 bg-bg1 z-10">
      <button
        onClick={() => navigate('/')}
        className="flex items-center gap-3 bg-transparent border-none cursor-pointer p-0"
      >
        <svg width={22} height={22} viewBox="0 0 40 40" fill="none" className="shrink-0"><rect width="40" height="40" rx="11" fill="var(--accent)"/><circle cx="20" cy="9.5" r="3.1" fill="var(--accent-ink)"/><circle cx="10" cy="29" r="3.1" fill="var(--accent-ink)"/><circle cx="30" cy="29" r="3.1" fill="var(--accent-ink)"/><path d="M20 9.5 10 29M20 9.5 30 29M10 29h20" stroke="var(--accent-ink)" strokeWidth="2" strokeOpacity="0.62"/></svg>
        <div className="font-mono text-[0.8125rem] font-medium text-ink1 tracking-[0.02em]">
          SystemCraft
        </div>
        <div className="font-mono text-[0.6875rem] text-ink3 hidden sm:block">
          / distributed systems trainer
        </div>
      </button>

      {isLanding && (
        <>
          <div className="flex-1" />
          <ThemeToggle />
          <div className="flex items-center gap-3">
            <button
                disabled
                title="coming soon"
                className="font-mono text-[0.6875rem] text-ink3 bg-transparent border-none cursor-not-allowed opacity-60 hidden sm:block"
              >
                docs
              </button>
          </div>
        </>
      )}

      {isScorecard && (
        <>
          <div className="ml-auto flex items-center gap-3">
            <ThemeToggle />
            <div className="font-mono text-[0.6875rem] text-ink3 tracking-[0.06em] uppercase">
              scorecard
            </div>
          </div>
        </>
      )}

      {!isLanding && !isScorecard && (
        <div className="ml-auto">
          <ThemeToggle />
        </div>
      )}
    </div>
  )
}

// ── Route: Landing ────────────────────────────────────────────────────────────

function LandingRoute({ catalog }) {
  const navigate = useNavigate()
  if (catalog === null) return <LoadingScreen />
  const launch = (concept) => navigate(`/concept/${concept.slug}`)
  return <Landing onLaunch={launch} catalog={catalog} />
}

// ── Route: Concept session (background boot with fallback chain, immediate UI) ──

function ConceptRoute({ catalog }) {
  const { slug } = useParams()
  const navigate = useNavigate()
  const [concept, setConcept] = useState(null)
  const [liveSessionId, setLiveSessionId] = useState(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [sessionError, setSessionError] = useState(null)
  const [bootPhase, setBootPhase] = useState('booting')
  const [bootProgress, setBootProgress] = useState(null)
  const [bootCancelled, setBootCancelled] = useState(false)
  const [launched, setLaunched] = useState(false)
  const [toast, setToast] = useState(null)
  const bootingRef = useRef(false)
  const userTag = useRef(getUserTag()).current
  const liveSessionIdRef = useRef(null)
  const conceptTitleRef = useRef('')
  const bootAbortRef = useRef(false)

  // auto-dismiss toast after 3s
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 3000)
    return () => clearTimeout(t)
  }, [toast])

  const bootSession = useCallback(() => {
    if (!concept || bootingRef.current) return
    bootingRef.current = true
    bootAbortRef.current = false
    setBootCancelled(false)
    setSessionLoading(true)
    setSessionError(null)
    setBootProgress(null)
    setLiveSessionId(null)
    liveSessionIdRef.current = null
    setBootPhase('booting')

    const runBoot = async () => {
      const lastSessionId = localStorage.getItem('sc_last_concept_' + slug)
      let wasDeadSession = false

      // Try to resume the last session for this concept
      if (lastSessionId) {
        try {
          const info = await getSessionInfo(lastSessionId)
          if (info) {
            if (bootAbortRef.current) {
              bootingRef.current = false
              setSessionLoading(false)
              return
            }
            setLiveSessionId(lastSessionId)
            liveSessionIdRef.current = lastSessionId
            setSessionLoading(false)
            bootingRef.current = false

            if (info.boot_status === 'booting') {
              waitForBoot(lastSessionId, {
                onProgress: (ev) => {
                  if (!bootAbortRef.current) setBootProgress(ev)
                },
              }).catch((err) => {
                if (!bootAbortRef.current) setSessionError(err.message || 'Session boot failed')
              })
            }
            return
          }
        } catch {}
        // Session is dead
        wasDeadSession = true
      }

      // Create new session
      try {
        const s = await createSession({
          scenario: concept.scenario,
          boot_state: concept.state,
          concept_target: concept.slug,
          user_tag: userTag,
        })
        if (bootAbortRef.current) {
          await destroySession(s.session_id).catch(() => {})
          bootingRef.current = false
          setSessionLoading(false)
          return
        }

        // Persist to localStorage
        localStorage.setItem('sc_last_concept_' + slug, s.session_id)

        setLiveSessionId(s.session_id)
        liveSessionIdRef.current = s.session_id
        setSessionLoading(false)
        bootingRef.current = false

        if (wasDeadSession) {
          setToast('old session removed — starting fresh')
        }

        if (s.status === 'booting') {
          waitForBoot(s.session_id, {
            onProgress: (ev) => {
              if (!bootAbortRef.current) setBootProgress(ev)
            },
          }).catch((err) => {
            if (!bootAbortRef.current) setSessionError(err.message || 'Session boot failed')
          })
        }
      } catch (err) {
        if (!bootAbortRef.current) {
          setSessionError(err.message || 'Session creation failed')
        }
        setSessionLoading(false)
        bootingRef.current = false
      }
    }

    runBoot()
  }, [concept, slug, userTag])

  // Session intentionally NOT destroyed on navigate away — user expects it to persist on back-nav.

  useEffect(() => {
    if (!catalog) return
    const c = catalog.all_concepts?.find(c => c.slug === slug)
    if (!c) {
      setSessionError(`Unknown concept: ${slug}`)
      return
    }
    setConcept(c)
    conceptTitleRef.current = c.title || c.slug
  }, [slug, catalog])

  useEffect(() => {
    if (!concept || bootingRef.current || liveSessionId || sessionError || bootCancelled) return
    bootSession()
  }, [concept, liveSessionId, sessionError, bootCancelled, bootSession])

  const handleBack = useCallback(() => {
    navigate('/')
  }, [navigate])

  const handleRetry = useCallback(() => {
    bootingRef.current = false
    setBootCancelled(false)
    setSessionError(null)
    setSessionLoading(true)
  }, [])

  const handleCancelBoot = useCallback(async () => {
    bootAbortRef.current = true
    const sid = liveSessionIdRef.current
    if (sid) {
      try { await destroySession(sid) } catch {}
      liveSessionIdRef.current = null
    }
    bootingRef.current = false
    setLiveSessionId(null)
    setSessionError(null)
    setBootProgress(null)
    setSessionLoading(false)
    setBootPhase('idle')
    setBootCancelled(true)
  }, [])

  const handleNewSession = useCallback(async () => {
    const sid = liveSessionIdRef.current
    if (sid) {
      try { await destroySession(sid) } catch {}
      liveSessionIdRef.current = null
    }
    // Clear localStorage entry — next boot creates fresh
    localStorage.removeItem('sc_last_concept_' + slug)
    bootingRef.current = false
    setBootCancelled(false)
    setLiveSessionId(null)
    setSessionError(null)
    setSessionLoading(true)
    setBootProgress(null)
    setBootPhase('booting')
  }, [slug])

  const handleLaunch = useCallback(() => {
    setLaunched(true)
  }, [])

  if (!catalog || (!concept && !sessionError)) return <LoadingScreen />
  if (!concept && sessionError) return (
    <div className="flex h-full items-center justify-center bg-bg0">
      <div className="font-mono text-[0.8125rem] text-crit">{sessionError}</div>
    </div>
  )

  if (!launched) {
    return (
      <>
        <ConceptBootPage
          concept={concept}
          sessionId={liveSessionId}
          bootError={sessionError}
          onRetry={handleRetry}
          onLaunch={handleLaunch}
          onBack={handleBack}
        />
        {toast && (
          <div style={{
            position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)',
            zIndex: 9999, background: '#1e2235', border: '1px solid #3a4060',
            borderRadius: 8, padding: '8px 16px',
            fontFamily: '"JetBrains Mono", monospace', fontSize: 11, color: '#aab4d0',
          }}>
            {toast}
          </div>
        )}
      </>
    )
  }

  return (
    <>
      <Session
        view={{ ...concept, session_id: null }}
        liveSessionId={liveSessionId}
        sessionLoading={sessionLoading}
        sessionError={sessionError}
        bootPhase={bootPhase}
        bootProgress={bootProgress}
        onRetry={handleRetry}
        onBack={handleBack}
        onNewSession={handleNewSession}
        onCancelBoot={handleCancelBoot}
        onFinish={() => navigate('/scorecard')}
        userTag={userTag}
      />
      {toast && (
        <div style={{
          position: 'fixed', bottom: 16, left: '50%', transform: 'translateX(-50%)',
          zIndex: 9999, background: '#1e2235', border: '1px solid #3a4060',
          borderRadius: 8, padding: '8px 16px',
          fontFamily: '"JetBrains Mono", monospace', fontSize: 11, color: '#aab4d0',
        }}>
          {toast}
        </div>
      )}
    </>
  )
}

// ── Route: Scenario session (resumes on refresh, boots at state0_baseline) ─────

function ScenarioRoute({ catalog }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const [view, setView] = useState(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [sessionError, setSessionError] = useState(null)
  const [bootProgress, setBootProgress] = useState(null)
  const creatingRef = useRef(false)
  const userTag = useRef(getUserTag()).current

  useEffect(() => {
    if (!catalog || creatingRef.current) return
    const scenario = catalog.scenarios?.find(s => s.id === id)
    if (!scenario) return
    creatingRef.current = true

    async function boot() {
      const concept = catalog.all_concepts?.find(c => c.slug === scenario.target)
      const launchConcept = concept ?? { slug: scenario.target, scenario: id, state: 'state0_baseline', title: scenario.name }

      const lastSessionId = localStorage.getItem('sc_last_scenario_' + id)
      if (lastSessionId) {
        try {
          const info = await getSessionInfo(lastSessionId)
          if (info) {
            setView({ ...launchConcept, session_id: lastSessionId })
            setSessionLoading(false)
            if (info.boot_status === 'booting') {
              waitForBoot(lastSessionId, { onProgress: setBootProgress }).catch((err) => {
                setSessionError(err.message || 'Session boot failed')
              })
            }
            return
          }
        } catch {}
      }

      try {
        const s = await createSession({
          scenario: id,
          boot_state: 'state0_baseline',
          concept_target: scenario.target,
          user_tag: userTag,
        })
        localStorage.setItem('sc_last_scenario_' + id, s.session_id)
        setView({ ...launchConcept, session_id: s.session_id })
        setSessionLoading(false)
        if (s.status === 'booting') {
          waitForBoot(s.session_id, { onProgress: setBootProgress }).catch((err) => {
            setSessionError(err.message || 'Session boot failed')
          })
        }
      } catch (err) {
        setSessionError(err.message || 'Session creation failed')
        setView({ ...launchConcept, session_id: null })
        creatingRef.current = false
        setSessionLoading(false)
      }
    }

    boot()
  }, [id, catalog, userTag])

  const handleBack = useCallback(() => {
    navigate('/')
  }, [navigate])

  if (!catalog || !view) return <LoadingScreen />
  return (
    <Session
      view={view}
      liveSessionId={view.session_id}
      sessionLoading={sessionLoading}
      sessionError={sessionError}
      bootPhase="booting"
      bootProgress={bootProgress}
      onBack={handleBack}
      onFinish={() => navigate('/scorecard')}
      userTag={userTag}
    />
  )
}

// ── Route: Scorecard ────────────────────────────────────────────────────────────

function ScorecardRoute() {
  const navigate = useNavigate()
  const sessionId = typeof window !== 'undefined' ? sessionStorage.getItem('lastSessionId') || null : null
  return <Scorecard sessionId={sessionId} onBack={() => navigate('/')} />
}

// ── Root App ──────────────────────────────────────────────────────────────────

function AppInner() {
  const [catalog, setCatalog] = useState(null)

  useEffect(() => {
    fetchCatalog()
      .then(setCatalog)
      .catch((err) => {
        console.error('fetchCatalog failed', err)
      })
  }, [])

  useEffect(() => {
    const tag = getUserTag()
    const name = getUsername()
    registerUser(tag, name)
  }, [])

  return (
    <div className="flex flex-col h-full overflow-hidden bg-bg0">
      <Header />
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        <ErrorBoundary name="Routes">
          <Routes>
            <Route path="/"              element={<LandingRoute catalog={catalog} />} />
            <Route path="/concept/:slug" element={<ConceptRoute catalog={catalog} />} />
            <Route path="/scenario/:id"  element={<ScenarioRoute catalog={catalog} />} />
            <Route path="/scorecard"     element={<ScorecardRoute />} />
            <Route path="*"              element={<LandingRoute catalog={catalog} />} />
          </Routes>
        </ErrorBoundary>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppInner />
    </BrowserRouter>
  )
}
