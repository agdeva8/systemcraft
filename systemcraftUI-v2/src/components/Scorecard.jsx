import { C } from '../theme'

const CONCEPTS = [
  { name: 'Cache-Aside', at: '00:42', ok: true },
  { name: 'Connection Pool Exhaustion', at: '01:08', ok: true },
  { name: 'Thundering Herd', at: '04:12', ok: true },
  { name: 'TTL Jitter', at: '04:55', ok: true },
  { name: 'Hot Key Problem', at: '—', ok: false },
]

const DELTAS = [
  { k: 'p99 latency', before: '847ms', after: '11ms', ok: true },
  { k: 'error rate', before: '2.4%', after: '0.0%', ok: true },
  { k: 'db cpu', before: '98%', after: '14%', ok: true },
  { k: 'redis hit ratio', before: '—', after: '92.3%', ok: true },
]

const TIERS = [
  { t: 'T1', name: 'Baseline → cache', at: '00:42', done: true, sub: 'Identified pool exhaustion. Added Redis cache-aside.' },
  { t: 'T2', name: 'Thundering herd', at: '04:12', done: true, sub: 'Spotted aligned TTLs. Added TTL jitter.' },
  { t: 'T3', name: 'Hot key (in progress)', at: '—', done: false, sub: "Cache layer won't save you when 80% of traffic is one URL." },
  { t: 'T4', name: 'L1 cache', at: '—', done: false, sub: 'Locked' },
]

const NEXT = [
  { title: 'Hot Key Problem', desc: 'Finish the URL Shortener arc — what happens when one key dominates.' },
  { title: 'Async Queues', desc: 'Different vehicle. Decouple writes from the request thread.' },
  { title: 'Token Bucket', desc: "Atomic Redis ops protect what's behind the gateway." },
]

export default function Scorecard({ onBack }) {
  return (
    <div className="flex-1 overflow-y-auto px-6 sm:px-10 lg:px-16 py-10">
      <div className="max-w-[960px] mx-auto flex flex-col gap-10">

        {/* Title */}
        <div>
          <button
            onClick={onBack}
            className="font-mono text-[0.6875rem] text-ink3 bg-transparent border-none cursor-pointer mb-6 p-0 hover:text-ink1"
          >
            ← back to catalog
          </button>
          <div className="font-mono text-[0.6875rem] text-ink3 tracking-[0.08em] uppercase mb-3">
            Run complete · url_shortener
          </div>
          <div className="text-[1.875rem] sm:text-[2.625rem] font-semibold text-ink1 leading-[1.1] tracking-[-0.02em]">
            You diagnosed thundering herd.<br />
            <span className="text-ink3">3 of 4 tiers cleared in 6:18.</span>
          </div>
        </div>

        {/* Before / After deltas */}
        <div>
          <div className="font-mono text-[0.625rem] text-ink3 tracking-[0.08em] uppercase mb-4">
            System health · before vs after
          </div>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
            {DELTAS.map(d => (
              <div key={d.k} className="rounded-2xl p-5" style={{ background: C.bg1, border: `1px solid ${C.line1}` }}>
                <div className="font-mono text-[0.6875rem] text-ink3 tracking-[0.06em] uppercase mb-3">{d.k}</div>
                <div className="flex items-baseline gap-2 mb-1">
                  <div className="font-mono text-sm" style={{ color: C.crit, textDecoration: 'line-through', opacity: 0.6 }}>{d.before}</div>
                  <div className="text-ink4 text-xs">→</div>
                </div>
                <div className="font-mono text-2xl font-medium text-ok">{d.after}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Tier ladder + Concepts touched */}
        <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-6">
          {/* Tier ladder */}
          <div className="rounded-2xl p-6" style={{ background: C.bg1, border: `1px solid ${C.line1}` }}>
            <div className="font-mono text-[0.625rem] text-ink3 tracking-[0.08em] uppercase mb-6">Tier ladder</div>
            <div className="flex flex-col gap-5">
              {TIERS.map(tier => (
                <div key={tier.t} className="flex gap-4 items-start">
                  <div
                    className="w-10 h-10 rounded-lg shrink-0 flex items-center justify-center font-mono text-[0.6875rem] font-medium"
                    style={{
                      border: `1px solid ${tier.done ? C.ok + '55' : C.line2}`,
                      background: tier.done ? C.okSoft : C.bg2,
                      color: tier.done ? C.ok : C.ink4,
                    }}
                  >
                    {tier.t}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-baseline gap-4">
                      <div className="font-medium text-[0.9375rem]" style={{ color: tier.done ? C.ink1 : C.ink3 }}>{tier.name}</div>
                      <div className="font-mono text-[0.6875rem] text-ink4 whitespace-nowrap">{tier.at}</div>
                    </div>
                    <div className="text-[0.8125rem] text-ink3 mt-0.5 leading-[1.5]">{tier.sub}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Concepts */}
          <div className="rounded-2xl p-6" style={{ background: C.bg1, border: `1px solid ${C.line1}` }}>
            <div className="font-mono text-[0.625rem] text-ink3 tracking-[0.08em] uppercase mb-6">Concepts touched</div>
            <div className="flex flex-col">
              {CONCEPTS.map(c => (
                <div key={c.name} className="flex items-center gap-4 py-3 border-b border-line1 last:border-b-0">
                  <div className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: c.ok ? C.ok : C.line2 }} />
                  <div className="flex-1 text-sm" style={{ color: c.ok ? C.ink1 : C.ink3 }}>{c.name}</div>
                  <div className="font-mono text-[0.6875rem] text-ink4">{c.at}</div>
                </div>
              ))}
            </div>
            <div className="mt-6 pt-5 grid grid-cols-3 gap-2 text-center" style={{ borderTop: `1px solid ${C.line1}` }}>
              {[['12', 'tutor turns'], ['3', 'fixes applied'], ['$0.34', 'opus cost']].map(([v, l]) => (
                <div key={l}>
                  <div className="font-mono text-xl font-medium text-ink1">{v}</div>
                  <div className="font-mono text-[0.5625rem] text-ink3 tracking-[0.06em] uppercase mt-0.5">{l}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Next up */}
        <div>
          <div className="font-mono text-[0.625rem] text-ink3 tracking-[0.08em] uppercase mb-4">
            Next up · adjacent concepts
          </div>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {NEXT.map(n => (
              <button
                key={n.title}
                onClick={onBack}
                className="text-left rounded-2xl p-5 cursor-pointer transition-colors duration-150 hover:bg-bg2"
                style={{ background: C.bg1, border: `1px solid ${C.line1}` }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.borderColor = C.accentLine
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.borderColor = C.line1
                }}
              >
                <div className="text-[0.9375rem] font-medium text-ink1 mb-1.5">{n.title}</div>
                <div className="text-[0.8125rem] text-ink3 leading-[1.55]">{n.desc}</div>
              </button>
            ))}
          </div>
        </div>

      </div>
    </div>
  )
}
