import { useState, useEffect, useRef } from 'react'
import { SCENARIO_META, SCENARIO_META_FALLBACK } from '../lib/scenarioConfig'
import { fetchScorecard } from '../lib/api'

// ── Demo fallback data (used when no sessionId or API unavailable) ─────
const DEMO_CONCEPTS = [
  { name: 'Cache-Aside', ok: true },
  { name: 'Connection Pool Exhaustion', ok: true },
  { name: 'Thundering Herd', ok: true },
  { name: 'TTL Jitter', ok: true },
  { name: 'Hot Key Problem', ok: false },
]

const DEMO_DELTAS = [
  { k: 'p99 latency', before: '847ms', after: '11ms', ok: true },
  { k: 'error rate', before: '2.4%', after: '0.0%', ok: true },
  { k: 'db cpu', before: '98%', after: '14%', ok: true },
  { k: 'redis hit ratio', before: '—', after: '92.3%', ok: true },
]

const DEMO_TIERS = [
  { t: 'T1', name: 'Baseline', done: true, sub: 'Identified pool exhaustion. Added Redis cache-aside.' },
  { t: 'T2', name: 'Thundering herd', done: true, sub: 'Spotted aligned TTLs. Added TTL jitter.' },
  { t: 'T3', name: 'Hot key', done: false, sub: 'In progress' },
  { t: 'T4', name: 'L1 cache', done: false, sub: 'Locked' },
]

const DEMO_NEXT = [
  { title: 'Hot Key Problem', desc: 'Finish the URL Shortener arc — what happens when one key dominates.' },
  { title: 'Async Queues', desc: 'Different vehicle. Decouple writes from the request thread.' },
  { title: 'Token Bucket', desc: "Atomic Redis ops protect what's behind the gateway." },
]

function useDemoData(scenario) {
  const meta = SCENARIO_META[scenario] || SCENARIO_META_FALLBACK
  const TIERS = DEMO_TIERS.map(t =>
    t.t === 'T3' ? { ...t, sub: meta.subline || 'In progress' } : t
  )
  return {
    score: 94,
    headline: 'You diagnosed thundering herd.',
    headlineSub: 'A cache layer won\'t save you when every key expires at once.',
    subline: '3 of 4 tiers cleared in 6:18.',
    durationFormatted: '6:18',
    deltas: DEMO_DELTAS,
    tiers: TIERS,
    conceptsTouched: DEMO_CONCEPTS,
    nextConcepts: DEMO_NEXT,
    tutorTurns: 12,
    fixesApplied: 3,
    opusCost: '$0.34',
    tiersCleared: 3,
    totalStates: 4,
  }
}

// ── Sub-components ────────────────────────────────────────────────────────

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" strokeWidth="2.5">
      <path d="M20 6 9 17l-5-5"/>
    </svg>
  )
}

function ScoreRing({ score }) {
  return (
    <div style={{
      width: 54, height: 54, borderRadius: '50%',
      background: `conic-gradient(var(--ok) ${score}%, var(--surface-3) 0)`,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CheckIcon />
      </div>
    </div>
  )
}

function ConceptRow({ concept }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 'var(--radius-sm)', background: 'var(--surface-2)' }}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={concept.ok ? 'var(--ok)' : 'var(--ink-4)'} strokeWidth="2.5">
        {concept.ok
          ? <path d="M20 6 9 17l-5-5"/>
          : <><path d="M18 6 6 18"/><path d="m6 6 12 12"/></>
        }
      </svg>
      <span className="sc-body-sm" style={{ flex: 1, color: concept.ok ? 'var(--ink)' : 'var(--ink-3)', fontWeight: 500 }}>
        {concept.name}
      </span>
    </div>
  )
}

function TierRow({ tier }) {
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      <span
        className={`sc-badge ${tier.done ? 'sc-badge--t1' : ''}`}
        style={!tier.done ? { color: 'var(--ink-4)', borderColor: 'var(--border)', background: 'var(--surface-2)' } : {}}
      >
        {tier.t}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span className="sc-card-title" style={{ fontSize: '0.9375rem', color: tier.done ? 'var(--ink)' : 'var(--ink-3)' }}>
            {tier.name}
          </span>
        </div>
        <p className="sc-body-sm" style={{ marginTop: 2 }}>{tier.sub}</p>
      </div>
    </div>
  )
}

function NextCard({ item, onBack }) {
  return (
    <button
      onClick={onBack}
      className="sc-card"
      style={{
        textAlign: 'left', cursor: 'pointer', padding: 15,
        display: 'flex', flexDirection: 'column', gap: 8,
        transition: 'all var(--dur) var(--ease)',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'var(--accent-line)'; e.currentTarget.style.boxShadow = 'var(--shadow-md)'; e.currentTarget.style.transform = 'translateY(-2px)' }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.boxShadow = 'var(--shadow-sm)'; e.currentTarget.style.transform = 'none' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="sc-badge sc-badge--t1">T1</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-4)" strokeWidth="2">
          <path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>
        </svg>
      </div>
      <div className="sc-card-title" style={{ fontSize: '0.9375rem' }}>{item.title}</div>
      <div className="sc-body-sm">{item.desc}</div>
    </button>
  )
}

function LoadingSkeleton() {
  return (
    <main style={{ maxWidth: 880, margin: '0 auto', padding: 'clamp(36px,6vw,64px) clamp(20px,5vw,40px)' }}>
      <div style={{ marginBottom: 18, height: 26, width: 140, borderRadius: 'var(--radius-sm)', background: 'var(--surface-2)' }} />
      <div style={{ marginBottom: 8, height: 32, width: 300, borderRadius: 'var(--radius-sm)', background: 'var(--surface-2)' }} />
      <div style={{ marginBottom: 36, height: 20, width: 220, borderRadius: 'var(--radius-sm)', background: 'var(--surface-2)' }} />
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 28 }}>
        <div className="sc-card" style={{ flex: '1 1 200px', padding: 20, minHeight: 100 }} />
        <div className="sc-card" style={{ flex: '1 1 200px', padding: 20, minHeight: 100 }} />
      </div>
    </main>
  )
}

// ── Main component ───────────────────────────────────────────────────────

export default function Scorecard({ sessionId, onBack }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const mountedRef = useRef(true)

  const scenario = typeof window !== 'undefined'
    ? sessionStorage.getItem('scenario') || 'url_shortener'
    : 'url_shortener'

  const demo = useDemoData(scenario)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!sessionId) {
      setLoading(false)
      setData(null)
      return
    }

    let cancelled = false
    setLoading(true)
    setError(null)

    fetchScorecard(sessionId).then(result => {
      if (cancelled || !mountedRef.current) return
      setLoading(false)
      if (result) {
        setData(result)
      } else {
        setError('Could not load scorecard data')
      }
    }).catch(err => {
      if (cancelled || !mountedRef.current) return
      setLoading(false)
      setError(err.message || 'Failed to fetch scorecard')
    })

    return () => { cancelled = true }
  }, [sessionId])

  // ── Loading state ──────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto" style={{ background: 'var(--bg)' }}>
        <LoadingSkeleton />
      </div>
    )
  }

  // ── Merge real data with demo fallback ─────────────────────────────────
  const d = data || demo
  const isReal = Boolean(data)
  const score = d.score ?? demo.score
  const headline = d.headline || demo.headline
  const headlineSub = d.headlineSub || ''
  const subline = d.subline || demo.subline
  const deltas = d.deltas || demo.deltas
  const tiers = d.tiers || demo.tiers
  const conceptsTouched = d.conceptsTouched || demo.conceptsTouched
  const nextConcepts = d.nextConcepts || demo.nextConcepts
  const tutorTurns = d.tutorTurns ?? demo.tutorTurns
  const fixesApplied = d.fixesApplied ?? demo.fixesApplied
  const opusCost = d.opusCost || demo.opusCost
  const tiersCleared = d.tiersCleared ?? demo.tiersCleared
  const totalStates = d.totalStates ?? demo.totalStates

  return (
    <div className="flex-1 overflow-y-auto" style={{ background: 'var(--bg)' }}>
      <main style={{ maxWidth: 880, margin: '0 auto', padding: 'clamp(36px,6vw,64px) clamp(20px,5vw,40px)' }}>

        {/* Run complete badge */}
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '5px 11px', borderRadius: 'var(--radius-pill)', background: 'var(--ok-soft)', border: '1px solid var(--ok-line)', marginBottom: 18 }}>
          <CheckIcon />
          <span className="sc-label" style={{ color: 'var(--ok)', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>
            run complete
            {!isReal && <span style={{ opacity: 0.5, marginLeft: 4 }}>(demo)</span>}
          </span>
        </div>

        {/* Headline */}
        <h1 className="sc-h1" style={{ marginBottom: 8 }}>{headline}</h1>
        <p className="sc-body" style={{ fontSize: '1.0625rem', maxWidth: 600, marginBottom: 36 }}>
          {headlineSub && <>{headlineSub}<br /></>}
          {subline}
        </p>

        {/* Score + tier ladder row */}
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 28 }}>
          {/* Score ring */}
          <div className="sc-card" style={{ flex: '1 1 200px', padding: '20px 22px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <div className="sc-label" style={{ marginBottom: 6 }}>Score</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '2.4rem', color: 'var(--ink)', letterSpacing: '-0.02em' }}>
                {score}<span style={{ color: 'var(--ink-4)', fontSize: '1.2rem' }}>/100</span>
              </div>
            </div>
            <ScoreRing score={score} />
          </div>

          {/* Tier ladder */}
          <div className="sc-card" style={{ flex: '1 1 200px', padding: '20px 22px' }}>
            <div className="sc-label" style={{ marginBottom: 6 }}>Tier ladder</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {tiers.map((t, i) => (
                <span key={t.t} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    className={`sc-badge ${t.done ? 'sc-badge--t1' : ''}`}
                    style={!t.done ? { color: 'var(--ink-4)', borderColor: 'var(--border)', background: 'var(--surface-2)' } : {}}
                  >
                    {t.t}
                  </span>
                  {i < tiers.length - 1 && <span style={{ color: 'var(--ink-4)' }}>→</span>}
                </span>
              ))}
              <span className="sc-meta" style={{ marginLeft: 6 }}>
                cleared to T{tiersCleared}
              </span>
            </div>
            <p className="sc-body-sm" style={{ margin: '10px 0 0' }}>
              {tutorTurns} tutor turns · {fixesApplied} fix{fixesApplied !== 1 ? 'es' : ''} applied
            </p>
          </div>
        </div>

        {/* Before -> After metric deltas */}
        <div className="sc-label" style={{ marginBottom: 12, letterSpacing: '0.10em' }}>Before → after</div>
        <div className="sc-card" style={{ overflow: 'hidden', marginBottom: 32 }}>
          {deltas.map((d, i) => (
            <div key={d.k} style={{
              display: 'flex', alignItems: 'center', padding: '14px 20px',
              borderBottom: i < deltas.length - 1 ? '1px solid var(--border)' : 'none',
            }}>
              <span className="sc-label" style={{ flex: 1, letterSpacing: '0.06em', textTransform: 'uppercase' }}>{d.k}</span>
              <span className="sc-metric" style={{ color: 'var(--ink-4)', textDecoration: 'line-through' }}>{d.before}</span>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ink-4)" strokeWidth="2" style={{ margin: '0 14px' }}><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
              <span className="sc-metric" style={{ color: 'var(--ok)' }}>{d.after}</span>
            </div>
          ))}
        </div>

        {/* Concepts touched */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 32 }}>
          {/* Tier ladder detail */}
          <div className="sc-card" style={{ padding: 20 }}>
            <div className="sc-label" style={{ marginBottom: 16, letterSpacing: '0.10em' }}>Tier ladder</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {tiers.map(tier => (
                <TierRow key={tier.t} tier={tier} />
              ))}
            </div>
          </div>

          {/* Concepts */}
          <div className="sc-card" style={{ padding: 20 }}>
            <div className="sc-label" style={{ marginBottom: 16, letterSpacing: '0.10em' }}>Concepts touched</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {conceptsTouched.map(c => (
                <ConceptRow key={c.name} concept={c} />
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              {[
                [String(tutorTurns), 'tutor turns'],
                [String(fixesApplied), 'fixes applied'],
                [opusCost, 'opus cost'],
              ].map(([v, l]) => (
                <div key={l} style={{ textAlign: 'center' }}>
                  <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '1.25rem', color: 'var(--ink)' }}>{v}</div>
                  <div className="sc-meta" style={{ fontSize: '0.5625rem', marginTop: 2, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{l}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Next up */}
        <div className="sc-label" style={{ marginBottom: 12, letterSpacing: '0.10em' }}>Next up · adjacent concepts</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12, marginBottom: 40 }}>
          {nextConcepts.map(n => (
            <NextCard key={n.title} item={n} onBack={onBack} />
          ))}
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button className="sc-btn sc-btn--primary" style={{ gap: 8 }} onClick={onBack}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M1 12h22"/><path d="M22 12l-7-7 7 7-7 7"/></svg>
            Run it again
          </button>
          <button className="sc-btn sc-btn--secondary" style={{ gap: 8 }} onClick={onBack}>
            Back to catalog
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
          </button>
        </div>

      </main>
    </div>
  )
}
