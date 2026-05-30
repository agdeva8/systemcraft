import { useState } from 'react'
import { C } from '../theme'
import { ALL_CONCEPTS as STATIC_ALL_CONCEPTS } from '../data'

// Tier badge helpers — not hex, just class-mapped labels
const TIER_CLASS = { T1: 'sc-badge--t1', T2: 'sc-badge--t2', T3: 'sc-badge--t3' }
const TIER_INFO = { T1: { label: 'Beginner' }, T2: { label: 'Intermediate' }, T3: { label: 'Advanced' } }
const SEARCH_PLACEHOLDERS = ['Search concepts…', 'Search scenarios…', 'Search technologies…']

function matchesQuery(text, query) {
  return text?.toLowerCase().includes(query)
}

function filterConcept(c, query) {
  if (!query) return true
  return (
    matchesQuery(c.title, query) ||
    matchesQuery(c.desc, query) ||
    matchesQuery(c.slug, query) ||
    c.stack?.some(s => matchesQuery(s, query))
  )
}

function filterScenario(sc, query) {
  if (!query) return true
  return (
    matchesQuery(sc.name, query) ||
    matchesQuery(sc.id, query) ||
    matchesQuery(sc.vehicle, query) ||
    matchesQuery(sc.target, query) ||
    sc.stack?.some(s => matchesQuery(s, query))
  )
}

function filterTechnology(tech, query) {
  if (!query) return true
  return (
    matchesQuery(tech.name, query) ||
    matchesQuery(tech.id, query) ||
    matchesQuery(tech.tagline, query) ||
    tech.facts?.some(f => matchesQuery(f, query)) ||
    tech.concepts?.some(slug => matchesQuery(slug, query))
  )
}

function SearchEmpty({ query, label }) {
  return (
    <div className="sc-card py-14 px-6 text-center">
      <div className="sc-h2 mb-2">No {label} match &ldquo;{query}&rdquo;</div>
      <div className="sc-body-sm max-w-md mx-auto">
        Try another keyword — title, stack tag, vehicle, or description.
      </div>
    </div>
  )
}

/* ── Pill-style tab bar (segmented control) ───────────────────────────── */
function TabBar({ tabs, value, onChange }) {
  return (
    <div className="flex gap-[3px] p-[3px]" style={{
      background: 'var(--surface-2)', border: '1px solid var(--border)',
      borderRadius: 'var(--radius-md)',
    }}>
      {tabs.map((tab, i) => (
        <button
          key={tab}
          onClick={() => onChange(i)}
          style={{
            fontFamily: 'var(--font-sans)', fontSize: '0.8125rem', fontWeight: 600,
            padding: '7px 14px', borderRadius: 7, border: 'none', cursor: 'pointer',
            transition: 'all var(--dur) var(--ease)', whiteSpace: 'nowrap',
            background: value === i ? 'var(--surface)' : 'transparent',
            color: value === i ? 'var(--ink)' : 'var(--ink-3)',
            boxShadow: value === i ? 'var(--shadow-xs)' : 'none',
          }}
        >
          {tab}
        </button>
      ))}
    </div>
  )
}

/* ── Tech tag: colored-dot capsule (sc-tag pattern) ──────────────────── */
function TechTag({ tag }) {
  const tech = tag.toLowerCase()
  return (
    <span className="sc-tag" data-tech={tech}>{tag}</span>
  )
}

/* ── Concept card: surface card with hover lift ──────────────────────── */
function ConceptCard({ c, onLaunch }) {
  const disabled = c.enabled === false
  const [hovered, setHovered] = useState(false)
  const tClass = TIER_CLASS[c.tier] || ''
  const tier = TIER_INFO[c.tier]

  const card = (
    <button
      onClick={disabled ? undefined : () => onLaunch(c)}
      disabled={disabled}
      style={{
        textAlign: 'left', cursor: disabled ? 'default' : 'pointer',
        display: 'flex', flexDirection: 'column', gap: 9, padding: 16,
        background: 'var(--surface)',
        border: `1px solid var(--border)`,
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-sm)',
        transform: !disabled && hovered ? 'translateY(-2px)' : 'none',
        transition: 'all var(--dur) var(--ease)',
        opacity: disabled ? 0.7 : 1,
      }}
      onMouseEnter={() => { if (!disabled) setHovered(true) }}
      onMouseLeave={() => { if (!disabled) setHovered(false) }}
    >
      <div className="flex justify-between items-center">
        <span className={`sc-badge ${tClass}`} title={tier ? `${c.tier} — ${tier.label}` : c.tier}>
          {c.tier}
        </span>
        {disabled ? (
          <span className="sc-meta" style={{ fontSize: '0.5625rem' }}>Soon</span>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-4)" strokeWidth="2"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
        )}
      </div>
      <div className="sc-card-title">{c.title}</div>
      <div className="sc-body-sm" style={{ flex: 1 }}>{c.desc}</div>
      <div style={{ display: 'flex', gap: 6, paddingTop: 10, borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
        {c.stack.map(s => <TechTag key={s} tag={s} />)}
      </div>
    </button>
  )

  if (!disabled) return card

  return (
    <div className="relative h-full" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      {card}
      {hovered && (
        <div style={{ position: 'absolute', left: '50%', transform: 'translateX(-50%)', zIndex: 50, pointerEvents: 'none', bottom: 'calc(100% + 8px)', minWidth: 180 }}>
          <div style={{ borderRadius: 'var(--radius-xl)', padding: '12px 16px', textAlign: 'center', background: 'var(--surface)', border: '1px solid var(--accent-line)', boxShadow: 'var(--shadow-lg)' }}>
            <div className="sc-label" style={{ color: 'var(--accent)', marginBottom: 4, letterSpacing: '0.06em' }}>coming soon</div>
            <div className="sc-meta" style={{ fontSize: '0.5625rem', lineHeight: 1.6 }}>This concept is in development.<br />Check back soon.</div>
          </div>
          {/* Arrow tail */}
          <div style={{
            position: 'absolute', left: '50%', transform: 'translateX(-50%)',
            width: 10, height: 10, rotate: '45deg', bottom: -6,
            background: 'var(--surface)',
            borderRight: '1px solid var(--accent-line)', borderBottom: '1px solid var(--accent-line)',
          }} />
        </div>
      )}
    </div>
  )
}

/* ── Technology card ──────────────────────────────────────────────────── */
function TechCard({ tech, onLaunch }) {
  const concept = STATIC_ALL_CONCEPTS.find(c => c.slug === tech.launchSlug)
  const disabled = tech.enabled === false
  const [hover, setHover] = useState(false)
  const techKey = tech.id?.toLowerCase() || ''

  return (
    <button
      onClick={disabled ? undefined : () => concept && onLaunch(concept)}
      disabled={disabled}
      onMouseEnter={() => { if (!disabled) setHover(true) }}
      onMouseLeave={() => setHover(false)}
      style={{
        textAlign: 'left', cursor: disabled ? 'default' : 'pointer',
        display: 'flex', flexDirection: 'column', gap: 14, padding: 18,
        background: 'var(--surface)',
        border: `1px solid ${hover && !disabled ? 'var(--accent-line)' : 'var(--border)'}`,
        borderRadius: 'var(--radius-lg)',
        boxShadow: hover && !disabled ? 'var(--shadow-md)' : 'var(--shadow-sm)',
        transform: hover && !disabled ? 'translateY(-2px)' : 'none',
        transition: 'all var(--dur) var(--ease)',
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <div style={{
          width: 38, height: 38, borderRadius: 11,
          background: 'var(--accent-soft)', border: '1px solid var(--accent-line)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <span style={{ width: 11, height: 11, borderRadius: '50%', background: `var(--tech-${techKey})` }} />
        </div>
        <div>
          <div className="sc-card-title" style={{ fontSize: '1.05rem' }}>{tech.name}</div>
          <div className="sc-body-sm" style={{ marginTop: 1 }}>{tech.tagline}</div>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {tech.facts.map((f, i) => (
          <div key={i} style={{ display: 'flex', gap: 9 }}>
            <span style={{ width: 5, height: 5, borderRadius: '50%', background: `var(--tech-${techKey})`, marginTop: 8, flexShrink: 0 }} />
            <span className="sc-body-sm" style={{ color: 'var(--ink-2)' }}>{f}</span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {tech.concepts.slice(0, 4).map(slug => {
          const c = STATIC_ALL_CONCEPTS.find(x => x.slug === slug)
          return c ? <TechTag key={slug} tag={c.title.length > 20 ? slug.replace(/-/g, ' ') : c.title} /> : null
        })}
        {tech.concepts.length > 4 && (
          <span className="sc-badge" style={{ color: 'var(--ink-4)', borderColor: 'var(--border)' }}>
            +{tech.concepts.length - 4} more
          </span>
        )}
      </div>

      <div style={{
        fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--accent)',
        background: 'var(--accent-soft)', border: '1px solid var(--accent-line)',
        borderRadius: 10, padding: '9px', textAlign: 'center', marginTop: 'auto',
      }}>
        Practice → {tech.concepts.length} concept{tech.concepts.length !== 1 ? 's' : ''}
      </div>
    </button>
  )
}

export default function Landing({ onLaunch, catalog }) {
  const SHELVES = catalog?.shelves ?? []
  const SCENARIOS = catalog?.scenarios ?? []
  const TECHNOLOGIES = catalog?.technologies ?? []
  const ALL_CONCEPTS = catalog?.all_concepts ?? []

  const [tab, setTab] = useState(0)
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const totalConcepts = SHELVES.reduce((a, s) => a + s.concepts.length, 0)
  const firstConcept = SHELVES[0]?.concepts[0]
  const filteredScenarios = SCENARIOS.filter(sc => filterScenario(sc, query))
  const filteredTechnologies = TECHNOLOGIES.filter(tech => filterTechnology(tech, query))
  const conceptMatchCount = query
    ? SHELVES.reduce((n, shelf) => n + shelf.concepts.filter(c => filterConcept(c, query)).length, 0)
    : totalConcepts

  const handleTabChange = (nextTab) => {
    setTab(nextTab)
    setSearch('')
  }

  const loopSteps = [
    'Boot broken infra', 'Watch metrics turn red', 'Form hypothesis',
    'Socratic question back', 'Apply fix in editor', 'Verify → advance',
  ]

  return (
    <div className="flex-1 overflow-y-auto flex flex-col">

      {/* ── Hero ────────────────────────────────────────────────────────── */}
      <section style={{ background: 'var(--wash)', padding: 'clamp(32px,6vw,64px) clamp(20px,5vw,64px)', borderBottom: '1px solid var(--border)' }}>
        <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-8 lg:gap-16 items-center">
          {/* Left column */}
          <div className="flex flex-col gap-6">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '5px 11px', borderRadius: 'var(--radius-pill)', background: 'var(--surface)', border: '1px solid var(--border)', boxShadow: 'var(--shadow-xs)', width: 'fit-content' }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--ok)', boxShadow: '0 0 0 0 var(--ok)', animation: 'sc-pulse 2s ease-in-out infinite' }} />
              <span className="sc-label" style={{ letterSpacing: '0.06em' }}>live infrastructure · real failures</span>
            </div>

            <h1 className="sc-display" style={{ fontSize: 'clamp(2.2rem,5.5vw,3.5rem)' }}>
              Real distributed systems.<br />
              <span style={{ color: 'var(--ink-2)' }}>Engineered to break.</span>
            </h1>

            <div className="flex flex-col gap-2.5">
              {[
                'Boot live infrastructure. Watch real metrics turn red.',
                'Form a hypothesis. Get a Socratic question back — never the answer.',
                'Edit real code. Verify the fix holds. Advance.',
              ].map(line => (
                <div key={line} className="flex items-start gap-3">
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--accent)', marginTop: 9, flexShrink: 0, boxShadow: '0 0 0 2px var(--accent-soft)' }} />
                  <div className="sc-body">{line}</div>
                </div>
              ))}
            </div>

            {/* Primary CTA */}
            <div className="flex items-center gap-4 flex-wrap">
              <button
                onClick={() => firstConcept && onLaunch(firstConcept)}
                className="sc-btn sc-btn--primary"
                style={{ fontSize: '0.9375rem', padding: '11px 28px', boxShadow: 'var(--shadow-accent)' }}
              >
                Start learning
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>
              </button>
              <span className="sc-meta">
                {totalConcepts} concepts · {SCENARIOS.length} scenarios · no setup needed
              </span>
            </div>
          </div>

          {/* Mini arch preview */}
          <div className="hidden lg:flex" style={{ flex: '0 1 420px', justifyContent: 'center' }}>
            <div style={{
              width: '100%', maxWidth: 420, padding: 18,
              background: 'var(--surface-2)', border: '1px solid var(--border)',
              borderRadius: 'var(--radius-xl)', boxShadow: 'var(--shadow-md)',
            }}>
              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', color: 'var(--ink-3)' }}>url_shortener · state0_baseline</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--crit)', animation: 'sc-pulse 2s ease-in-out infinite' }} />
                  <span className="sc-label" style={{ color: 'var(--crit)', letterSpacing: '0.06em', fontSize: '0.5625rem' }}>degraded</span>
                </div>
              </div>
              {/* Nodes */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 6 }}>
                {['client', 'app', 'postgres'].map((n, i) => {
                  const tones = ['ok', 'ok', 'crit']
                  const statuses = [
                    { text: 'healthy', color: 'var(--ok)' },
                    { text: 'nominal', color: 'var(--ink-4)' },
                    { text: 'critical', color: 'var(--crit)' },
                  ]
                  return (
                    <div key={n} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                      <div style={{
                        padding: '7px 18px', borderRadius: 8, background: 'var(--surface)',
                        border: `1px solid ${i === 2 ? 'var(--crit-line)' : 'var(--ok-line)'}`,
                        fontFamily: 'var(--font-mono)', fontSize: '0.75rem', fontWeight: 500, color: 'var(--ink)',
                        boxShadow: i === 2 ? '0 0 0 2px var(--crit-soft)' : 'var(--shadow-xs)',
                        textAlign: 'center', whiteSpace: 'nowrap',
                      }}>
                        {n}
                      </div>
                      <span style={{
                        fontFamily: 'var(--font-mono)', fontSize: '0.5625rem', fontWeight: 600,
                        textTransform: 'uppercase', letterSpacing: '0.06em', marginTop: 4,
                        color: statuses[i].color,
                      }}>{statuses[i].text}</span>
                    </div>
                  )
                }).reduce((acc, node, i, arr) => {
                  if (i < arr.length - 1) {
                    acc.push(node)
                    acc.push(
                      <span key={`arrow-${i}`} style={{ fontFamily: 'var(--font-mono)', fontSize: '0.625rem', color: i === 1 ? 'var(--crit)' : 'var(--ink-4)', margin: '0 2px' }}>→</span>
                    )
                  } else {
                    acc.push(node)
                  }
                  return acc
                }, [])}
              </div>
              {/* Metrics */}
              <div style={{ display: 'flex', gap: 6, marginTop: 14 }}>
                {[
                  { label: 'p99 latency', value: '847ms', color: 'var(--crit)' },
                  { label: 'connections', value: '94/100', color: 'var(--crit)' },
                  { label: 'error rate', value: '3.2%', color: 'var(--warn)' },
                ].map(m => (
                  <div key={m.label} style={{
                    flex: 1, padding: '10px 14px', background: 'var(--surface)',
                    border: '1px solid var(--border)', borderRadius: 10, textAlign: 'center',
                  }}>
                    <div className="sc-label" style={{ fontSize: '0.5625rem', marginBottom: 4 }}>{m.label}</div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '1.15rem', color: m.color, letterSpacing: '-0.02em' }}>{m.value}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Loop steps ──────────────────────────────────────────────────── */}
      <section style={{ padding: '0 clamp(20px,5vw,64px)', borderBottom: '1px solid var(--border)' }}>
        <div style={{
          display: 'flex', alignItems: 'center', gap: 0, padding: '14px clamp(12px,2vw,20px)',
          background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-xs)', overflowX: 'auto', margin: '14px 0',
        }}>
          {loopSteps.map((step, i, arr) => (
            <div key={step} style={{ display: 'flex', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexShrink: 0 }}>
                <span style={{
                  fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', fontWeight: 600,
                  color: i === 0 ? 'var(--accent)' : 'var(--ink-3)',
                  width: 22, height: 22, borderRadius: '50%',
                  background: i === 0 ? 'var(--accent-soft)' : 'var(--surface-2)',
                  border: `1px solid ${i === 0 ? 'var(--accent-line)' : 'var(--border)'}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                }}>
                  {i + 1}
                </span>
                <span style={{
                  fontFamily: 'var(--font-mono)', fontSize: '0.75rem', fontWeight: 500,
                  color: 'var(--ink-2)', whiteSpace: 'nowrap',
                }}>
                  {step}
                </span>
              </div>
              {i < arr.length - 1 && (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', color: 'var(--ink-4)', margin: '0 10px', flexShrink: 0 }}>→</span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* ── Tabs + search ───────────────────────────────────────────────── */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 20,
        background: 'var(--bg)',
        borderBottom: '1px solid var(--border)',
        padding: '8px clamp(20px,5vw,64px)',
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        flexWrap: 'wrap', gap: 14,
      }}>
        <TabBar tabs={['By Concept', 'By Scenario', 'By Technology']} value={tab} onChange={handleTabChange} />

        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          {/* Search */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px',
            borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', width: 200,
          }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-4)" strokeWidth="2" style={{ flexShrink: 0 }}>
              <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
            </svg>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={SEARCH_PLACEHOLDERS[tab]}
              aria-label={SEARCH_PLACEHOLDERS[tab]}
              style={{
                flex: 1, border: 'none', background: 'transparent', outline: 'none',
                fontFamily: 'var(--font-mono)', fontSize: '0.75rem', color: 'var(--ink)', minWidth: 0,
              }}
            />
            {search && (
              <button onClick={() => setSearch('')} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--ink-4)', padding: 0, display: 'flex' }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
              </button>
            )}
          </div>

          {/* Tier legend */}
          {tab === 0 && (
            <div className="hidden md:flex items-center gap-4">
              {[['T1', 'Beginner', 'var(--ok)'], ['T2', 'Intermediate', 'var(--warn)'], ['T3', 'Advanced', 'var(--accent)']].map(([t, label, color]) => (
                <div key={t} className="flex items-center gap-1.5">
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: color }} />
                  <span className="sc-meta">{t} = {label}</span>
                </div>
              ))}
            </div>
          )}

          {/* Count */}
          <span className="sc-meta">
            {tab === 0 && (query ? `${conceptMatchCount} of ${totalConcepts} concepts` : `${totalConcepts} concepts · ${SHELVES.length} groups`)}
            {tab === 1 && (query ? `${filteredScenarios.length} of ${SCENARIOS.length} scenarios` : `${SCENARIOS.length} scenarios`)}
            {tab === 2 && (query ? `${filteredTechnologies.length} of ${TECHNOLOGIES.length} technologies` : `${TECHNOLOGIES.length} technologies`)}
          </span>
        </div>
      </div>

      {/* ── Content ─────────────────────────────────────────────────────── */}
      <div style={{ padding: 'clamp(24px,4vw,48px) clamp(20px,5vw,64px)', flex: 1 }}>

        {/* By Concept */}
        {tab === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 36 }}>
            {query && conceptMatchCount === 0 && (
              <SearchEmpty query={search.trim()} label="concepts" />
            )}
            {SHELVES.map(shelf => {
              const filteredConcepts = query
                ? shelf.concepts.filter(c => filterConcept(c, query))
                : shelf.concepts
              if (query && filteredConcepts.length === 0) return null
              return (
              <div key={shelf.id}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 14 }}>
                  <div>
                    <h3 style={{
                      fontFamily: 'var(--font-sans)', fontWeight: 700, fontSize: '1.25rem',
                      color: 'var(--ink)', letterSpacing: '-0.02em', margin: 0,
                      display: 'flex', alignItems: 'center', gap: 8,
                    }}>
                      <span style={{ width: 3, height: 20, borderRadius: 2, background: 'var(--accent)', flexShrink: 0 }} />
                      {shelf.title}
                    </h3>
                    <p className="sc-body-sm" style={{ margin: '4px 0 0 11px' }}>{shelf.sub}</p>
                  </div>
                  <span className="sc-meta" style={{ flexShrink: 0 }}>{shelf.concepts.length} concepts</span>
                </div>
                <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(248px, 1fr))' }}>
                  {filteredConcepts.map(c => <ConceptCard key={c.slug} c={c} onLaunch={onLaunch} />)}
                </div>
              </div>
              )
            })}
          </div>
        )}

        {/* By Scenario */}
        {tab === 1 && (
          filteredScenarios.length === 0 && query ? (
            <SearchEmpty query={search.trim()} label="scenarios" />
          ) : (
          <div className="rounded-2xl overflow-hidden" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
            <div
              className="hidden md:grid px-5 py-3"
              style={{
                gridTemplateColumns: '56px 1.4fr 1.8fr 1fr 80px',
                background: 'var(--bg)',
                borderBottom: '1px solid var(--border)',
              }}
            >
              <span className="sc-label" style={{ fontSize: '0.625rem' }}>#</span>
              <span className="sc-label" style={{ fontSize: '0.625rem' }}>Scenario</span>
              <span className="sc-label" style={{ fontSize: '0.625rem' }}>Vehicle</span>
              <span className="sc-label" style={{ fontSize: '0.625rem' }}>Stack</span>
              <span className="sc-label" style={{ fontSize: '0.625rem', textAlign: 'right' }}>States</span>
            </div>
            {filteredScenarios.map(sc => {
              const disabled = sc.enabled === false
              const row = (
                <button
                  key={sc.id}
                  onClick={disabled ? undefined : () => onLaunch({ scenario: sc.id, slug: sc.target, title: sc.name, vehicle: sc.vehicle, state: 'state0_baseline', tier: 'T1', stack: sc.stack })}
                  disabled={disabled}
                  className="w-full text-left"
                  style={{
                    display: 'grid', gridTemplateColumns: '1fr',
                    gap: 4, padding: '14px 20px', alignItems: 'center',
                    borderBottom: '1px solid var(--border)',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.4 : 1,
                    background: 'transparent',
                    transition: 'background var(--dur) var(--ease)',
                  }}
                  onMouseEnter={e => { if (!disabled) e.currentTarget.style.background = 'var(--surface-2)' }}
                  onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
                >
                  <div className="md:grid" style={{ gridTemplateColumns: '56px 1.4fr 1.8fr 1fr 80px', gap: 4, alignItems: 'center', display: 'grid' }}>
                    <div className="sc-meta">{sc.num}</div>
                    <div className="sc-card-title" style={{ fontSize: '0.9375rem' }}>{sc.name}</div>
                    <div className="sc-body-sm">{sc.vehicle}</div>
                    <div className="flex flex-wrap gap-1">
                      {sc.stack.map(s => <TechTag key={s} tag={s} />)}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                      <span className="sc-meta">{sc.states} states</span>
                      {disabled && (
                        <span className="sc-badge" style={{ color: 'var(--crit)', borderColor: 'var(--crit-line)', background: 'var(--crit-soft)' }}>
                          coming soon
                        </span>
                      )}
                    </div>
                  </div>
                  {/* Mobile friendly: render info inline on small screens */}
                  <div className="md:hidden flex flex-wrap items-center gap-2 mt-1">
                    <span className="sc-body-sm">{sc.vehicle}</span>
                    <span className="sc-meta">·</span>
                    <div className="flex gap-1">{sc.stack.map(s => <TechTag key={s} tag={s} />)}</div>
                  </div>
                </button>
              )
              return disabled ? (
                <div key={sc.id} title={sc.disabledMsg}>{row}</div>
              ) : row
            })}
          </div>
          )
        )}

        {/* By Technology */}
        {tab === 2 && (
          <div>
            <div style={{ marginBottom: 24 }}>
              <h3 style={{
                fontFamily: 'var(--font-sans)', fontWeight: 700, fontSize: '1.25rem',
                color: 'var(--ink)', letterSpacing: '-0.02em', margin: 0,
                display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4,
              }}>
                <span style={{ width: 3, height: 20, borderRadius: 2, background: 'var(--accent)', flexShrink: 0 }} />
                Practice by technology
              </h3>
              <p className="sc-body-sm" style={{ maxWidth: 600, marginLeft: 11 }}>
                Pick a datastore. Learn what breaks it, why, and how to fix it — through live failure on real infrastructure.
              </p>
            </div>
            {filteredTechnologies.length === 0 && query ? (
              <SearchEmpty query={search.trim()} label="technologies" />
            ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
              {filteredTechnologies.map(tech => <TechCard key={tech.id} tech={tech} onLaunch={onLaunch} />)}
            </div>
            )}
          </div>
        )}

      </div>
    </div>
  )
}
