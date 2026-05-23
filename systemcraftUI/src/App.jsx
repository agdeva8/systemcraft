import { useState, useEffect, useRef, useCallback } from 'react'
import { Box } from '@mui/material'
import { BrowserRouter, Routes, Route, useNavigate, useParams, useLocation } from 'react-router-dom'
import { C } from './theme'
import Landing from './components/Landing'
import Session from './components/Session'
import Scorecard from './components/Scorecard'
import { fetchCatalog, createSession, destroySession, findSessionByConcept } from './lib/api'
import { SHELVES, SCENARIOS, TECHNOLOGIES, ALL_CONCEPTS } from './data'

const STATIC_CATALOG = { shelves: SHELVES, scenarios: SCENARIOS, technologies: TECHNOLOGIES, all_concepts: ALL_CONCEPTS }

// ── User identity ──────────────────────────────────────────────────────────────
function getUserTag() {
  let tag = localStorage.getItem('sc_user_tag')
  if (!tag) {
    tag = 'u_' + crypto.randomUUID().slice(0, 12)
    localStorage.setItem('sc_user_tag', tag)
  }
  return tag
}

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

// ── Route: Concept session (resumes on refresh, boots at mapped state) ─────────

function ConceptRoute({ catalog }) {
  const { slug } = useParams()
  const navigate = useNavigate()
  const [view, setView] = useState(null)
  const [error, setError] = useState(null)
  const [resuming, setResuming] = useState(false)
  const creatingRef = useRef(false)
  const userTag = useRef(getUserTag()).current

  useEffect(() => {
    if (!catalog || creatingRef.current) return
    const concept = catalog.all_concepts?.find(c => c.slug === slug)
    if (!concept) { setError(`Unknown concept: ${slug}`); return }
    creatingRef.current = true

    async function boot() {
      // 1. Check localStorage for existing session_id for this concept
      const cachedSessionId = getConceptSession(slug)

      // 2. If found, check if it's still alive on the backend
      if (cachedSessionId) {
        try {
          const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/session/${cachedSessionId}`)
          if (res.ok) {
            const info = await res.json()
            setView({ ...concept, session_id: cachedSessionId, saved_id: info.saved_id || null })
            return
          }
          // Session is dead — clear stale localStorage mapping
          console.log(`Session ${cachedSessionId.slice(0,8)} is dead, will create new`)
          setConceptSession(slug, null)
        } catch {
          setConceptSession(slug, null)
        }
      }

      // 3. Also try backend saved sessions
      setResuming(true)
      try {
        const found = await findSessionByConcept(userTag, slug)
        if (found && found.alive) {
          const sid = found.saved.session_id
          setConceptSession(slug, sid)
          console.log(`Resumed saved session ${sid.slice(0,8)} for concept "${slug}"`)
          setView({ ...concept, session_id: sid, saved_id: found.saved.saved_id })
          setResuming(false)
          return
        }
      } catch {}

      // 4. No existing session — create new one
      setResuming(false)
      console.log(`Creating new session for concept "${slug}"`)
      createSession({
        scenario: concept.scenario,
        boot_state: concept.state,
        concept_target: concept.slug,
        user_tag: userTag,
      })
        .then(s => {
          setConceptSession(slug, s.session_id)
          setView({ ...concept, session_id: s.session_id, saved_id: s.saved_id || null })
        })
        .catch(() => { setView({ ...concept, session_id: null }); creatingRef.current = false })
    }

    boot()
  }, [slug, catalog, userTag])

  const handleBack = useCallback(() => {
    if (view?.session_id) destroySession(view.session_id).catch(() => {})
    navigate('/')
  }, [view, navigate])

  if (!catalog || !view) return resuming ? <LoadingScreen /> : <LoadingScreen />
  if (error) return (
    <Box sx={{ display: 'flex', height: '100%', alignItems: 'center', justifyContent: 'center', bgcolor: C.bg0 }}>
      <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.8125rem', color: C.crit }}>{error}</Box>
    </Box>
  )
  return <Session view={view} onBack={handleBack} onFinish={() => navigate('/scorecard')} userTag={userTag} />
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
      // Check localStorage first for existing session for this scenario
      const cachedSessionId = getConceptSession(scenario.target)
      if (cachedSessionId) {
        try {
          const res = await fetch(`${import.meta.env.VITE_API_URL || ''}/api/session/${cachedSessionId}`)
          if (res.ok) {
            const concept = catalog.all_concepts?.find(c => c.slug === scenario.target)
            const launchConcept = concept ?? { slug: scenario.target, scenario: id, state: 'state0_baseline', title: scenario.name }
            setView({ ...launchConcept, session_id: cachedSessionId })
            return
          }
          setConceptSession(scenario.target, null)
        } catch {
          setConceptSession(scenario.target, null)
        }
      }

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
    if (view?.session_id) destroySession(view.session_id).catch(() => {})
    navigate('/')
  }, [view, navigate])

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
