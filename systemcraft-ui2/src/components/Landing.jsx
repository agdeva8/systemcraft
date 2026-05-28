import { useState } from 'react'
import { C } from '../theme'
import { ALL_CONCEPTS as STATIC_ALL_CONCEPTS } from '../data'

// Color-coded tech tag palette
const TECH_COLORS = {
  redis:         { bg: 'rgba(220,38,38,0.12)',  border: 'rgba(220,38,38,0.28)',  text: '#fca5a5' },
  kafka:         { bg: 'rgba(37,99,235,0.12)',   border: 'rgba(37,99,235,0.28)',   text: '#93c5fd' },
  postgres:      { bg: 'rgba(3,105,161,0.12)',   border: 'rgba(3,105,161,0.28)',   text: '#7dd3fc' },
  cassandra:     { bg: 'rgba(124,58,237,0.12)',  border: 'rgba(124,58,237,0.28)',  text: '#c4b5fd' },
  elasticsearch: { bg: 'rgba(5,150,105,0.12)',   border: 'rgba(5,150,105,0.28)',   text: '#6ee7b7' },
  s3:            { bg: 'rgba(217,119,6,0.12)',   border: 'rgba(217,119,6,0.28)',   text: '#fcd34d' },
  flink:         { bg: 'rgba(180,83,9,0.12)',    border: 'rgba(180,83,9,0.28)',    text: '#fed7aa' },
  queue:         { bg: 'rgba(234,88,12,0.12)',   border: 'rgba(234,88,12,0.28)',   text: '#fdba74' },
  queues:        { bg: 'rgba(234,88,12,0.12)',   border: 'rgba(234,88,12,0.28)',   text: '#fdba74' },
  lua:           { bg: 'rgba(22,163,74,0.12)',   border: 'rgba(22,163,74,0.28)',   text: '#86efac' },
  api:           { bg: 'rgba(99,102,241,0.12)',  border: 'rgba(99,102,241,0.28)',  text: '#a5b4fc' },
}
const techStyle = (tag) => TECH_COLORS[tag.toLowerCase()] || { bg: C.bg3, border: C.line2, text: C.ink3 }

// Tier metadata
const TIER_INFO = {
  T1: { label: 'Beginner',      color: C.ok },
  T2: { label: 'Intermediate',  color: C.warn },
  T3: { label: 'Advanced',      color: C.accent },
}

function TabBar({ tabs, value, onChange }) {
  return (
    <div className="flex gap-1">
      {tabs.map((tab, i) => (
        <button
          key={tab}
          onClick={() => onChange(i)}
          className={`font-mono text-[0.75rem] tracking-[0.04em] px-4 py-2.5 border-b-2 transition-colors ${
            value === i
              ? 'border-accent text-ink1 font-medium'
              : 'border-transparent text-ink4 hover:text-ink2'
          }`}
        >
          {tab}
        </button>
      ))}
    </div>
  )
}

function TechTag({ tag }) {
  const s = techStyle(tag)
  return (
    <span
      className="font-mono text-[0.5625rem] whitespace-nowrap rounded-md px-1.5 py-px inline-block"
      style={{ color: s.text, background: s.bg, border: `1px solid ${s.border}` }}
    >
      {tag}
    </span>
  )
}

function ConceptCard({ c, onLaunch }) {
  const tier = TIER_INFO[c.tier]
  const disabled = c.enabled === false
  const tierColor = tier?.color || C.ink3

  const card = (
    <button
      onClick={disabled ? undefined : () => onLaunch(c)}
      disabled={disabled}
      className={`text-left rounded-2xl p-4 flex flex-col gap-1.5 h-full transition-all duration-200 ${
        disabled
          ? 'cursor-not-allowed'
          : 'cursor-pointer hover:bg-bg2 hover:border-accent/30 hover:shadow-[0_0_16px_rgba(96,165,250,0.08)] hover:-translate-y-px'
      }`}
      style={{
        background: C.bg1,
        border: `1px solid ${C.line1}`,
        opacity: disabled ? 0.4 : 1,
        filter: disabled ? 'grayscale(0.3)' : 'none',
        pointerEvents: disabled ? 'none' : 'auto',
      }}
      onMouseEnter={disabled ? undefined : (e) => {
        e.currentTarget.style.borderColor = C.accentLine
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = C.line1
      }}
    >
      <div className="flex justify-between items-center">
        <div
          className="font-mono text-[0.5625rem] rounded px-1.5 py-1 cursor-help"
          style={{
            color: tierColor,
            border: `1px solid ${tierColor}44`,
          }}
          title={`${c.tier} — ${tier?.label}`}
        >
          {c.tier}
        </div>
        {disabled ? (
          <div className="font-mono text-[0.625rem] text-ink4">Soon</div>
        ) : (
          <div className="font-mono text-[0.625rem] text-ink4">→</div>
        )}
      </div>
      <div className="text-[0.9375rem] font-medium text-ink1 leading-[1.3]">{c.title}</div>
      <div className="line-clamp-3 text-[0.8125rem] text-ink3 leading-[1.55] flex-1">{c.desc}</div>
      <div className="flex flex-wrap gap-1 pt-2" style={{ borderTop: `1px solid ${C.line1}` }}>
        {c.stack.map(s => <TechTag key={s} tag={s} />)}
      </div>
    </button>
  )

  return disabled ? (
    <div title={c.disabledMsg}>{card}</div>
  ) : card
}

function TechCard({ tech, onLaunch }) {
  const concept = STATIC_ALL_CONCEPTS.find(c => c.slug === tech.launchSlug)
  const disabled = tech.enabled === false

  const card = (
    <div
      className="rounded-2xl p-5 flex flex-col gap-4 h-full transition-colors duration-150"
      style={{
        background: C.bg1,
        border: `1px solid ${C.line1}`,
        opacity: disabled ? 0.45 : 1,
      }}
      onMouseEnter={disabled ? undefined : (e) => {
        e.currentTarget.style.borderColor = tech.color + '55'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = C.line1
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center text-[1.25rem]"
          style={{ background: tech.color + '18', border: `1px solid ${tech.color}33` }}
        >
          {tech.emoji}
        </div>
        <div>
          <div className="text-[1.0625rem] font-medium text-ink1">{tech.name}</div>
          <div className="text-[0.875rem] text-ink3 leading-[1.4] mt-0.5">{tech.tagline}</div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        {tech.facts.map((f, i) => (
          <div key={i} className="flex gap-2 items-start">
            <div
              className="w-[5px] h-[5px] rounded-full shrink-0 mt-[0.5rem]"
              style={{ background: tech.color }}
            />
            <div className="text-[0.8125rem] text-ink2" style={{ lineHeight: 1.6 }}>{f}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-1">
        {tech.concepts.slice(0, 4).map(slug => {
          const c = STATIC_ALL_CONCEPTS.find(x => x.slug === slug)
          return c ? <TechTag key={slug} tag={c.title.length > 20 ? slug.replace(/-/g, ' ') : c.title} /> : null
        })}
        {tech.concepts.length > 4 && (
          <span
            className="font-mono text-[0.5625rem] rounded-md px-1.5 py-px inline-block"
            style={{ color: C.ink4, background: C.bg2, border: `1px solid ${C.line1}` }}
          >
            +{tech.concepts.length - 4} more
          </span>
        )}
      </div>

      <button
        onClick={disabled ? undefined : () => concept && onLaunch(concept)}
        disabled={disabled}
        className={`mt-auto font-mono text-[0.75rem] rounded-lg px-4 py-2 text-center transition-colors duration-150 ${
          disabled ? 'cursor-not-allowed text-ink4' : 'cursor-pointer'
        }`}
        style={{
          color: disabled ? C.ink4 : tech.color,
          background: disabled ? C.bg2 : tech.color + '14',
          border: `1px solid ${disabled ? C.line1 : tech.color + '33'}`,
        }}
        onMouseEnter={disabled ? undefined : (e) => {
          e.currentTarget.style.background = tech.color + '26'
        }}
        onMouseLeave={disabled ? undefined : (e) => {
          e.currentTarget.style.background = tech.color + '14'
        }}
      >
        Practice → {tech.concepts.length} concept{tech.concepts.length !== 1 ? 's' : ''}
      </button>
    </div>
  )

  return disabled ? (
    <div title={tech.disabledMsg}>{card}</div>
  ) : card
}

export default function Landing({ onLaunch, catalog }) {
  const SHELVES = catalog?.shelves ?? []
  const SCENARIOS = catalog?.scenarios ?? []
  const TECHNOLOGIES = catalog?.technologies ?? []
  const ALL_CONCEPTS = catalog?.all_concepts ?? []

  const [tab, setTab] = useState(0)
  const [search, setSearch] = useState('')
  const totalConcepts = SHELVES.reduce((a, s) => a + s.concepts.length, 0)
  const firstConcept = SHELVES[0]?.concepts[0]

  return (
    <div className="flex-1 overflow-y-auto flex flex-col">
      {/* Hero */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-8 lg:gap-16 px-6 sm:px-10 lg:px-16 pt-6 pb-10 lg:pt-8 lg:pb-12 border-b border-line1 items-center" style={{ background: 'radial-gradient(ellipse 55% 60% at 15% 50%, rgba(96,165,250,0.08) 0%, transparent 65%)' }}>
        <div className="flex flex-col gap-6">
          <div className="flex items-center gap-3">
            <div className="w-1.5 h-1.5 rounded-full" style={{ background: C.ok, boxShadow: `0 0 8px ${C.ok}` }} />
            <div className="font-mono text-[0.6875rem] text-ink3 tracking-[0.08em] uppercase">
              live infrastructure · docker
            </div>
          </div>

          <h1 className="text-ink1 leading-[1.04] text-[2rem] sm:text-[2.5rem] lg:text-[3.25rem] font-extrabold tracking-tight">
            Real Docker infrastructure.<br />
            <span style={{
              background: 'linear-gradient(135deg, #aab4d0, #8088a8)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              backgroundClip: 'text',
            }}>Engineered to break.</span>
          </h1>

          <div className="flex flex-col gap-2.5">
            {[
              'Boot broken infrastructure. Watch real metrics turn red.',
              'Form a hypothesis. Get a Socratic question back (never an answer).',
              'Edit real code in the editor. Verify the fix holds.',
            ].map(line => (
              <div key={line} className="flex items-start gap-3">
                <div className="w-[5px] h-[5px] rounded-full shrink-0 mt-[0.55rem]" style={{ background: C.accent, boxShadow: '0 0 6px rgba(96,165,250,0.5)' }} />
                <div className="text-[0.9375rem] text-ink2 leading-[1.55]">{line}</div>
              </div>
            ))}
          </div>

          {/* Primary CTA */}
          <div className="flex items-center gap-4 flex-wrap">
            <button
              onClick={() => firstConcept && onLaunch(firstConcept)}
              className="inline-flex items-center gap-3 font-mono font-semibold text-bg0 rounded-xl cursor-pointer border-none transition-all duration-150 hover:opacity-90 hover:-translate-y-px"
              style={{ background: C.accent, boxShadow: '0 4px 20px rgba(96,165,250,0.35)', transition: 'box-shadow 0.2s, transform 0.15s', fontSize: '0.9375rem', paddingLeft: 28, paddingRight: 28, paddingTop: 12, paddingBottom: 12, letterSpacing: '0.01em' }}
              onMouseEnter={(e) => { e.currentTarget.style.boxShadow = '0 6px 28px rgba(96,165,250,0.5)' }}
              onMouseLeave={(e) => { e.currentTarget.style.boxShadow = '0 4px 20px rgba(96,165,250,0.35)' }}
            >
              Start learning →
            </button>
            <div className="font-mono text-[0.6875rem] text-ink4">
              {totalConcepts} concepts · {SCENARIOS.length} scenarios · no setup needed
            </div>
          </div>
        </div>

        {/* Mini arch preview */}
        <div
          className="hidden lg:flex flex-col rounded-2xl overflow-hidden relative"
          style={{
            border: `1px solid rgba(96,165,250,0.2)`,
            background: C.bg1,
            minHeight: 0,
          }}
        >
          {/* Radial glow overlay */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'radial-gradient(ellipse at 50% 0%, rgba(96,165,250,0.06) 0%, transparent 70%)' }}
          />

          {/* Header row */}
          <div className="flex items-center gap-2 px-4 pt-3 pb-0 relative z-10" style={{ flexShrink: 0 }}>
            <div className="font-mono text-[0.625rem] text-ink4 tracking-[0.02em]">url_shortener · state0_baseline</div>
            <div className="ml-auto flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full animate-[pulse-dot_1.5s_ease-in-out_infinite]" style={{ background: C.crit }} />
              <div className="font-mono text-[0.5625rem] text-crit uppercase">degraded</div>
            </div>
          </div>

          {/* Diagram nodes */}
          <div style={{display:'flex', alignItems:'center', justifyContent:'center', flex:1, padding:'8px 0'}} className="relative z-10">
            {['client', 'app', 'postgres'].map((n, i) => {
              const statusLabels = [
                { text: 'healthy', color: C.ok },
                { text: 'nominal', color: C.ink4 },
                { text: 'CRITICAL', color: C.crit },
              ]
              return (
                <div key={n} className="flex items-center">
                  <div style={{display:'flex', flexDirection:'column', alignItems:'center'}}>
                    <div
                      className="px-5 py-2.5 rounded-lg text-center"
                      style={{
                        background: C.bg1,
                        border: `1px solid ${i === 2 ? C.crit + '66' : C.ok + '44'}`,
                        boxShadow: i === 2 ? '0 0 12px rgba(248,113,113,0.2)' : 'none',
                      }}
                    >
                      <div className="font-mono text-[0.5625rem] text-ink3">{n}</div>
                    </div>
                    <div style={{fontSize:'9px', color: statusLabels[i].color, textAlign:'center', marginTop:4}}>{statusLabels[i].text}</div>
                  </div>
                  {i < 2 && (
                    <div className="w-7 h-px mx-1 relative" style={{ background: i === 1 ? C.crit + '66' : C.line2, alignSelf:'flex-start', marginTop:10 }}>
                      <div
                        className="absolute -right-px -top-[3px] w-0 h-0"
                        style={{
                          borderTop: '3px solid transparent',
                          borderBottom: '3px solid transparent',
                          borderLeft: `5px solid ${i === 1 ? C.crit : C.line2}`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* 3-metric grid */}
          <div className="grid grid-cols-3 gap-2 px-4 pb-3 relative z-10" style={{ flexShrink: 0 }}>
            <div className="rounded-md p-2 flex flex-col items-center" style={{ background: C.bg2, border: `1px solid ${C.line2}` }}>
              <div className="font-mono text-[0.5625rem] text-ink4 uppercase tracking-[0.04em] mb-0.5">p99 latency</div>
              <div className="font-mono text-[1rem] font-bold" style={{ color: C.crit }}>847ms</div>
            </div>
            <div className="rounded-md p-2 flex flex-col items-center" style={{ background: C.bg2, border: `1px solid ${C.line2}` }}>
              <div className="font-mono text-[0.5625rem] text-ink4 uppercase tracking-[0.04em] mb-0.5">connections</div>
              <div className="font-mono text-[1rem] font-bold" style={{ color: C.crit }}>94/100</div>
            </div>
            <div className="rounded-md p-2 flex flex-col items-center" style={{ background: C.bg2, border: `1px solid ${C.line2}` }}>
              <div className="font-mono text-[0.5625rem] text-ink4 uppercase tracking-[0.04em] mb-0.5">error rate</div>
              <div className="font-mono text-[1rem] font-bold" style={{ color: C.warn }}>3.2%</div>
            </div>
          </div>
        </div>
      </div>

      {/* Loop steps */}
      <div className="px-6 sm:px-10 lg:px-16 py-3.5 border-b border-line1 bg-bg1">
        <div className="flex items-center flex-nowrap gap-0 overflow-hidden">
          {['Boot broken infra', 'Watch metrics turn red', 'Form hypothesis', 'Socratic question back', 'Apply fix in editor', 'Verify → advance'].map((step, i, arr) => (
            <div key={step} className="flex items-center">
              <div className="flex items-center gap-2 px-2 py-3 rounded-lg transition-colors duration-150" style={{ cursor: 'default' }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(255,255,255,0.02)' }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
              >
                <div
                  className="w-5 h-5 rounded-full flex items-center justify-center font-mono text-[0.5rem] shrink-0"
                  style={i === 0
                    ? { color: C.accent, border: '1px solid rgba(96,165,250,0.4)', background: 'rgba(96,165,250,0.08)' }
                    : { background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.18)', color: C.ink3 }
                  }
                >
                  {i + 1}
                </div>
                <div className="text-[0.6875rem] text-ink2" style={{ fontWeight: 500 }}>{step}</div>
              </div>
              {i < arr.length - 1 && <div className="text-ink4 text-xs">→</div>}
            </div>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-line1 bg-bg0 sticky top-0 z-20 px-6 sm:px-10 lg:px-16 flex items-center">
        <TabBar tabs={['By Concept', 'By Scenario', 'By Technology']} value={tab} onChange={setTab} />
        <div style={{
          display:'flex', alignItems:'center', gap:6,
          background:'rgba(255,255,255,0.04)', border:'1px solid rgba(255,255,255,0.08)',
          borderRadius:8, padding:'5px 10px', marginLeft:'auto'
        }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#8088a8" strokeWidth="2">
            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
          </svg>
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search concepts..."
            style={{background:'none', border:'none', outline:'none', fontSize:'12px', color:'#f0f2f8', width:140, fontFamily:'inherit'}}
          />
        </div>
        <div className="flex items-center gap-4 ml-4">
          {/* Tier legend */}
          {tab === 0 && (
            <div className="hidden md:flex items-center gap-4">
              {Object.entries(TIER_INFO).map(([t, { label, color }]) => (
                <div key={t} className="flex items-center gap-1.5">
                  <div className="w-1.5 h-1.5 rounded-full" style={{ background: color }} />
                  <div className="font-mono text-[0.5625rem] text-ink4">{t} = {label}</div>
                </div>
              ))}
            </div>
          )}
          <div className="font-mono text-[0.625rem] text-ink4 hidden sm:block pl-4" style={{ borderLeft: `1px solid ${C.line2}` }}>
            {tab === 0 && `${totalConcepts} concepts · ${SHELVES.length} groups`}
            {tab === 1 && `${SCENARIOS.length} scenarios`}
            {tab === 2 && `${TECHNOLOGIES.length} technologies`}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="px-6 sm:px-10 lg:px-16 py-10 flex-1">

        {/* By Concept */}
        {tab === 0 && (
          <div className="flex flex-col gap-12">
            {SHELVES.map(shelf => {
              const filteredConcepts = search
                ? shelf.concepts.filter(c =>
                    c.title?.toLowerCase().includes(search.toLowerCase()) ||
                    c.desc?.toLowerCase().includes(search.toLowerCase()) ||
                    c.slug?.toLowerCase().includes(search.toLowerCase())
                  )
                : shelf.concepts
              if (search && filteredConcepts.length === 0) return null
              return (
              <div key={shelf.id}>
                <div className="flex items-baseline justify-between gap-4 mb-5 pb-3" style={{ borderBottom: `1px solid ${C.line1}` }}>
                  <div>
                    <div className="flex items-center gap-3">
                      <div style={{width:3, height:20, borderRadius:2, background:'#60a5fa', flexShrink:0}} />
                      <span className="text-2xl font-medium text-ink1">{shelf.title}</span>
                    </div>
                    <div className="text-sm text-ink3 mt-1">{shelf.sub}</div>
                  </div>
                  <div className="font-mono text-[0.625rem] text-ink4 whitespace-nowrap hidden sm:block">
                    {shelf.concepts.length} concepts
                  </div>
                </div>
                {/* 3-column grid at wide viewports, uniform card height */}
                <div className="grid gap-3 items-stretch" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
                  {filteredConcepts.map(c => <ConceptCard key={c.slug} c={c} onLaunch={onLaunch} />)}
                </div>
              </div>
              )
            })}
          </div>
        )}

        {/* By Scenario */}
        {tab === 1 && (
          <div className="rounded-2xl overflow-hidden" style={{ border: `1px solid ${C.line1}`, background: C.bg1 }}>
            <div
              className="hidden md:grid px-5 py-3 font-mono text-[0.625rem] text-ink4 tracking-[0.06em] uppercase border-b border-line1"
              style={{ gridTemplateColumns: '56px 1.4fr 1.8fr 1fr 80px', background: C.bg0 }}
            >
              <span>#</span><span>Scenario</span><span>Vehicle</span><span>Stack</span><span className="text-right">States</span>
            </div>
            {SCENARIOS.map(sc => {
              const disabled = sc.enabled === false
              const row = (
                <button
                  key={sc.id}
                  onClick={disabled ? undefined : () => onLaunch({ scenario: sc.id, slug: sc.target, title: sc.name, vehicle: sc.vehicle, state: 'state0_baseline', tier: 'T1', stack: sc.stack })}
                  disabled={disabled}
                  className={`w-full text-left grid grid-cols-1 md:grid-cols-[56px_1.4fr_1.8fr_1fr_80px] gap-2 px-5 py-4 items-center border-b border-line1 last:border-b-0 transition-colors duration-150 ${
                    disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-bg2'
                  }`}
                  style={{ background: 'transparent', opacity: disabled ? 0.4 : 1, filter: disabled ? 'grayscale(0.3)' : 'none', pointerEvents: disabled ? 'none' : 'auto' }}
                >
                  <div className="font-mono text-[0.75rem] text-ink4">{sc.num}</div>
                  <div className="text-[0.9375rem] font-medium text-ink1">{sc.name}</div>
                  <div className="text-[0.8125rem] text-ink3">{sc.vehicle}</div>
                  <div className="flex flex-wrap gap-1">
                    {sc.stack.map(s => <TechTag key={s} tag={s} />)}
                  </div>
                  <div className="flex items-center gap-2 md:justify-end">
                    <div className="font-mono text-[0.75rem] text-ink3">{sc.states} states</div>
                    {disabled && (
                      <span className="font-mono text-[0.5625rem] h-5 rounded px-1.5 py-0.5" style={{ color: '#f87171', background: 'rgba(248,113,113,0.08)', border: '1px solid rgba(248,113,113,0.25)' }}>
                        Coming Soon
                      </span>
                    )}
                  </div>
                </button>
              )
              return disabled ? (
                <div key={sc.id} title={sc.disabledMsg}>{row}</div>
              ) : row
            })}
          </div>
        )}

        {/* By Technology */}
        {tab === 2 && (
          <div>
            <div className="mb-8">
              <div className="flex items-center gap-3 mb-1.5">
                <div style={{width:3, height:20, borderRadius:2, background:'#60a5fa', flexShrink:0}} />
                <h2 className="text-2xl font-medium text-ink1">Practice by technology</h2>
              </div>
              <div className="text-[0.9375rem] text-ink3 max-w-[600px]">
                Pick a datastore. Learn what breaks it, why, and how to fix it — through live failure on real infrastructure.
              </div>
            </div>
            <div className="grid gap-4 items-stretch" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
              {TECHNOLOGIES.map(tech => <TechCard key={tech.id} tech={tech} onLaunch={onLaunch} />)}
            </div>
          </div>
        )}

      </div>
    </div>
  )
}
