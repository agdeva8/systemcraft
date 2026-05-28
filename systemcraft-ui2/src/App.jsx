import { useState, useEffect, useRef, useCallback } from 'react'
import { BrowserRouter, Routes, Route, useNavigate, useParams, useLocation } from 'react-router-dom'
import { C } from './theme'
import Landing from './components/Landing'
import Session from './components/Session'
import Scorecard from './components/Scorecard'
import { getUserTag, getUsername } from './lib/user'
import { fetchCatalog, createSession, destroySession, saveSession, listSavedSessions, resumeSession, registerUser } from './lib/api'
import { SHELVES, SCENARIOS, TECHNOLOGIES, ALL_CONCEPTS } from './data'

let _isPageRefreshing = false

const STATIC_CATALOG = { shelves: SHELVES, scenarios: SCENARIOS, technologies: TECHNOLOGIES, all_concepts: ALL_CONCEPTS }

// ── Concept → session mapping (survives refresh) ───────────────────────────────
function getConceptSession(conceptSlug) {
  try {
    const map = JSON.parse(localStorage.getItem('sc_concept_sessions') || '{}')
    return map[conceptSlug] || null
  } catch { return null }
}

function setConceptSession(conceptSlug, sessionId) {
  try {
    const map = JSON.parse(localStorage.getItem('sc_concept_sessions') || '{}')
    if (sessionId) {
      map[conceptSlug] = sessionId
    } else {
      delete map[conceptSlug]
    }
    localStorage.setItem('sc_concept_sessions', JSON.stringify(map))
  } catch {}
}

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

  return (
    <div className="h-12 shrink-0 flex items-center gap-4 px-6 border-b border-line1 bg-bg1 z-10">
      <button
        onClick={() => navigate('/')}
        className="flex items-center gap-3 bg-transparent border-none cursor-pointer p-0"
      >
        <div className="w-3 h-3 bg-accent rotate-45 shrink-0" style={{ boxShadow: '0 0 8px rgba(96,165,250,0.4)' }} />
        <div className="font-mono text-[0.8125rem] font-medium text-ink1 tracking-[0.02em]">
          SystemCraft
        </div>
        <div className="font-mono text-[0.6875rem] text-ink3 hidden sm:block">
          / distributed systems trainer
        </div>
      </button>

      {isLanding && (
        <div className="ml-auto flex items-center gap-3">
          <button className="font-mono text-[0.6875rem] text-ink3 bg-transparent border-none cursor-pointer hover:text-ink1 hidden sm:block">
            docs
          </button>
          <button
            className="font-mono text-[0.6875rem] text-accent rounded-lg px-3 py-1.5 cursor-pointer"
            style={{ background: C.accentSoft, border: `1px solid ${C.accentLine}` }}
          >
            sign in
          </button>
        </div>
      )}

      {isScorecard && (
        <div className="ml-auto font-mono text-[0.6875rem] text-ink3 tracking-[0.06em] uppercase">
          scorecard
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
  const [sessionSavedId, setSessionSavedId] = useState(null)
  const [sessionLoading, setSessionLoading] = useState(true)
  const [sessionError, setSessionError] = useState(null)
  const [bootPhase, setBootPhase] = useState('checking')
  const bootingRef = useRef(false)
  const userTag = useRef(getUserTag()).current
  const liveSessionIdRef = useRef(null)
  const conceptTitleRef = useRef('')
  const forceNewRef = useRef(false)

  const bootSession = useCallback(() => {
    if (!concept || bootingRef.current) return
    bootingRef.current = true
    setSessionLoading(true)
    setSessionError(null)
    setLiveSessionId(null)
    liveSessionIdRef.current = null
    setSessionSavedId(null)
    setBootPhase('checking')

    const runFallback = async () => {
      let savedList = []
      try {
        const data = await listSavedSessions(userTag)
        savedList = (data.saved || [])
          .filter(s => s.concept_slug === slug)
          .sort((a, b) => new Date(b.saved_at) - new Date(a.saved_at))
      } catch {}

      setBootPhase('booting')

      if (!forceNewRef.current) {
        for (const saved of savedList) {
          try {
            const info = await resumeSession(saved.saved_id)
            if (info && info.session_id) {
              setConceptSession(slug, info.session_id)
              setLiveSessionId(info.session_id)
              liveSessionIdRef.current = info.session_id
              setSessionSavedId(saved.saved_id)
              setSessionLoading(false)
              bootingRef.current = false
              return
            }
          } catch {}
        }

        if (savedList.length >= 5) {
          setSessionError('5 sessions saved for this concept. Delete one in Sessions to continue.')
          setSessionLoading(false)
          bootingRef.current = false
          return
        }
      }
      forceNewRef.current = false

      try {
        const s = await createSession({
          scenario: concept.scenario,
          boot_state: concept.state,
          concept_target: concept.slug,
          user_tag: userTag,
        })
        setConceptSession(slug, s.session_id)
        setLiveSessionId(s.session_id)
        liveSessionIdRef.current = s.session_id
        setSessionSavedId(s.saved_id || null)
        saveSession(s.session_id, userTag, concept.title || concept.slug).catch(() => {})
        setSessionLoading(false)
        bootingRef.current = false
      } catch (err) {
        setSessionError(err.message || 'Session creation failed')
        setSessionLoading(false)
        bootingRef.current = false
      }
    }

    runFallback()
  }, [concept, slug, userTag])

  // auto-save on tab-close/refresh (keepalive — no destroy; containers stay alive)
  useEffect(() => {
    const apiBase = import.meta.env.VITE_API_URL || ''
    const onUnload = () => {
      _isPageRefreshing = true
      const sid = liveSessionIdRef.current
      if (!sid) return
      fetch(apiBase + '/api/session/' + sid + '/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Tag': userTag },
        body: JSON.stringify({ label: conceptTitleRef.current }),
        keepalive: true,
      }).catch(() => {})
    }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [userTag])

  // save + destroy on React Router navigation away (clears concurrent slot)
  useEffect(() => {
    return () => {
      const sid = liveSessionIdRef.current
      if (!sid) return
      const apiBase = import.meta.env.VITE_API_URL || ''
      fetch(apiBase + '/api/session/' + sid + '/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-User-Tag': userTag },
        body: JSON.stringify({ label: conceptTitleRef.current }),
        keepalive: true,
      }).catch(() => {})
      if (_isPageRefreshing) return
      fetch(apiBase + '/api/session/' + sid, {
        method: 'DELETE',
        keepalive: true,
      }).catch(() => {})
    }
  }, [])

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
    if (!concept || bootingRef.current || liveSessionId || sessionError) return
    bootSession()
  }, [concept, liveSessionId, sessionError, bootSession])

  const handleBack = useCallback(() => {
    navigate('/')
  }, [navigate])

  const handleRetry = useCallback(() => {
    bootingRef.current = false
    setSessionError(null)
    setSessionLoading(true)
  }, [])

  const handleNewSession = useCallback(async () => {
    const sid = liveSessionIdRef.current
    if (sid) {
      try { await destroySession(sid) } catch {}
      liveSessionIdRef.current = null
    }
    forceNewRef.current = true
    bootingRef.current = false
    setLiveSessionId(null)
    setSessionSavedId(null)
    setSessionError(null)
    setSessionLoading(true)
    setBootPhase('booting')
  }, [])

  if (!catalog || (!concept && !sessionError)) return <LoadingScreen />
  if (!concept && sessionError) return (
    <div className="flex h-full items-center justify-center bg-bg0">
      <div className="font-mono text-[0.8125rem] text-crit">{sessionError}</div>
    </div>
  )

  return (
    <Session
      view={{ ...concept, session_id: null, saved_id: sessionSavedId }}
      liveSessionId={liveSessionId}
      sessionLoading={sessionLoading}
      sessionError={sessionError}
      bootPhase={bootPhase}
      onRetry={handleRetry}
      onBack={handleBack}
      onNewSession={handleNewSession}
      onFinish={() => navigate('/scorecard')}
      userTag={userTag}
    />
  )
}

// ── Route: Scenario session (resumes on refresh, boots at state0_baseline) ─────

function ScenarioRoute({ catalog }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const [view, setView] = useState(null)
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
      createSession({
        scenario: id,
        boot_state: 'state0_baseline',
        concept_target: scenario.target,
        user_tag: userTag,
      })
        .then(s => {
          setConceptSession(scenario.target, s.session_id)
          setView({ ...launchConcept, session_id: s.session_id, saved_id: s.saved_id || null })
        })
        .catch(() => { setView({ ...launchConcept, session_id: null }); creatingRef.current = false })
    }

    boot()
  }, [id, catalog, userTag])

  const handleBack = useCallback(() => {
    navigate('/')
  }, [navigate])

  if (!catalog || !view) return <LoadingScreen />
  return <Session view={view} onBack={handleBack} onFinish={() => navigate('/scorecard')} userTag={userTag} />
}

// ── Root App ──────────────────────────────────────────────────────────────────

function AppInner() {
  const [catalog, setCatalog] = useState(STATIC_CATALOG)

  useEffect(() => {
    fetchCatalog()
      .then(setCatalog)
      .catch(() => {})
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
        <Routes>
          <Route path="/"              element={<LandingRoute catalog={catalog} />} />
          <Route path="/concept/:slug" element={<ConceptRoute catalog={catalog} />} />
          <Route path="/scenario/:id"  element={<ScenarioRoute catalog={catalog} />} />
          <Route path="/scorecard"     element={<Scorecard onBack={() => {}} />} />
          <Route path="*"              element={<LandingRoute catalog={catalog} />} />
        </Routes>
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
