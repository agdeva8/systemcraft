import { useState, useEffect, useRef, useCallback } from 'react'
import { Box } from '@mui/material'
import { BrowserRouter, Routes, Route, useNavigate, useParams, useLocation } from 'react-router-dom'
import { C } from './theme'
import Landing from './components/Landing'
import Session from './components/Session'
import Scorecard from './components/Scorecard'
import { getUserTag, getUsername } from './lib/user'
import { fetchCatalog, createSession, saveSession, listSavedSessions, resumeSession, registerUser } from './lib/api'
import { SHELVES, SCENARIOS, TECHNOLOGIES, ALL_CONCEPTS } from './data'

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
    <Box sx={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', bgcolor: C.bg0 }}>
      <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.8125rem', color: C.ink3 }}>
        Loading...
      </Box>
    </Box>
  )
}

// ── Header ────────────────────────────────────────────────────────────────────

function Header() {
  const location = useLocation()
  const navigate = useNavigate()
  const isLanding = location.pathname === '/' || location.pathname === ''
  const isSession = location.pathname.startsWith('/concept/') || location.pathname.startsWith('/scenario/')
  const isScorecard = location.pathname === '/scorecard'

  return (
    <Box sx={{
      height: 48, flexShrink: 0,
      display: 'flex', alignItems: 'center', gap: 2,
      px: 2.5, borderBottom: `1px solid ${C.line1}`,
      bgcolor: C.bg1, zIndex: 10,
    }}>
      <Box
        component="button"
        onClick={() => navigate('/')}
        sx={{ display: 'flex', alignItems: 'center', gap: 1.5, background: 'none', border: 'none', cursor: 'pointer', p: 0 }}
      >
        <Box sx={{ width: 10, height: 10, background: C.accent, transform: 'rotate(45deg)', flexShrink: 0 }} />
        <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.8125rem', fontWeight: 500, color: C.ink1, letterSpacing: '0.02em' }}>
          SystemCraft
        </Box>
        <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, display: { xs: 'none', sm: 'block' } }}>
          / distributed systems trainer
        </Box>
      </Box>

      {isLanding && (
        <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Box component="button" sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, background: 'none', border: 'none', cursor: 'pointer', '&:hover': { color: C.ink1 }, display: { xs: 'none', sm: 'block' } }}>
            docs
          </Box>
          <Box component="button" sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.accent, background: C.accentSoft, border: `1px solid ${C.accentLine}`, borderRadius: 1, px: 1.5, py: 0.75, cursor: 'pointer', '&:hover': { background: 'rgba(96,165,250,0.18)' } }}>
            sign in
          </Box>
        </Box>
      )}

      {isScorecard && (
        <Box sx={{ ml: 'auto', fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, letterSpacing: '0.06em', textTransform: 'uppercase' }}>
          scorecard
        </Box>
      )}
    </Box>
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
  const [isClosing, setIsClosing] = useState(false)
  const bootingRef = useRef(false)
  const userTag = useRef(getUserTag()).current

  const bootSession = useCallback(() => {
    if (!concept || bootingRef.current) return
    bootingRef.current = true
    setSessionLoading(true)
    setSessionError(null)
    setLiveSessionId(null)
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

      for (const saved of savedList) {
        try {
          const info = await resumeSession(saved.saved_id)
          if (info && info.session_id) {
            setConceptSession(slug, info.session_id)
            setLiveSessionId(info.session_id)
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

      try {
        const s = await createSession({
          scenario: concept.scenario,
          boot_state: concept.state,
          concept_target: concept.slug,
          user_tag: userTag,
        })
        setConceptSession(slug, s.session_id)
        setLiveSessionId(s.session_id)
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

  useEffect(() => {
    if (!catalog) return
    const c = catalog.all_concepts?.find(c => c.slug === slug)
    if (!c) {
      setSessionError(`Unknown concept: ${slug}`)
      return
    }
    setConcept(c)
  }, [slug, catalog])

  useEffect(() => {
    if (!concept || bootingRef.current || liveSessionId || sessionError) return
    bootSession()
  }, [concept, liveSessionId, sessionError, bootSession])

  const handleBack = useCallback(async () => {
    setIsClosing(true)
    const sid = liveSessionId
    if (sid) {
      const API_BASE = import.meta.env.VITE_API_URL || ''
      // stop traffic
      fetch(`${API_BASE}/api/session/${sid}/traffic`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ virtual_users: 0 })
      }).catch(() => {})
      // destroy session
      fetch(`${API_BASE}/api/session/${sid}`, { method: 'DELETE' }).catch(() => {})
    }
    // show closing state for 1.2s then navigate
    await new Promise(r => setTimeout(r, 1200))
    navigate('/')
  }, [navigate, liveSessionId])

  const handleRetry = useCallback(() => {
    bootingRef.current = false
    setSessionError(null)
    setSessionLoading(true)
  }, [])

  if (!catalog || (!concept && !sessionError)) return <LoadingScreen />
  if (!concept && sessionError) return (
    <Box sx={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', bgcolor: C.bg0 }}>
      <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.8125rem', color: C.crit }}>{sessionError}</Box>
    </Box>
  )

  return (
    <Session
      view={{ ...concept, session_id: null, saved_id: sessionSavedId }}
      liveSessionId={liveSessionId}
      sessionLoading={sessionLoading}
      sessionError={sessionError}
      bootPhase={isClosing ? 'closing' : bootPhase}
      onRetry={handleRetry}
      onBack={handleBack}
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
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', bgcolor: C.bg0 }}>
      <Header />
      <Box sx={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        <Routes>
          <Route path="/"              element={<LandingRoute catalog={catalog} />} />
          <Route path="/concept/:slug" element={<ConceptRoute catalog={catalog} />} />
          <Route path="/scenario/:id"  element={<ScenarioRoute catalog={catalog} />} />
          <Route path="/scorecard"     element={<Scorecard onBack={() => {}} />} />
          <Route path="*"              element={<LandingRoute catalog={catalog} />} />
        </Routes>
      </Box>
    </Box>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AppInner />
    </BrowserRouter>
  )
}
