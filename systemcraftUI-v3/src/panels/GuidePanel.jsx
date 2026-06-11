import { useState, useContext, useCallback } from 'react'
import { Copy, Check, Terminal, Boxes, Code, Activity, BookOpen, ArrowLeft } from 'lucide-react'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { getGuide } from '../lib/guides'

const MONO = { fontFamily: 'var(--font-mono)' }

const STATUS_STYLE = {
  broken:   { label: 'broken',   color: 'var(--crit)', bg: 'var(--crit-soft)' },
  tradeoff: { label: 'tradeoff', color: 'var(--warn)', bg: 'var(--warn-soft)' },
  healthy:  { label: 'healthy',  color: 'var(--ok)',   bg: 'var(--ok-soft)' },
}

// Terminal-tab badge colors per target console
const WHERE_COLOR = {
  app: 'var(--accent)',
  postgres: '#4a9eda',
  redis: '#d8544f',
  kafka: '#b08968',
  elasticsearch: '#43a047',
  s3: '#e8a33d',
}

function SectionLabel({ children }) {
  return (
    <div style={{
      fontSize: '0.5625rem', color: C.ink4, ...MONO, letterSpacing: '0.1em',
      textTransform: 'uppercase', margin: '16px 0 8px',
      borderBottom: '1px solid var(--border)', paddingBottom: 4,
    }}>{children}</div>
  )
}

function CmdRow({ step }) {
  const [copied, setCopied] = useState(false)
  const onCopy = useCallback(() => {
    navigator.clipboard?.writeText(step.cmd).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }, [step.cmd])

  const whereColor = WHERE_COLOR[step.where] || C.ink3

  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
        <span style={{
          fontSize: '0.5rem', ...MONO, fontWeight: 700, textTransform: 'uppercase',
          letterSpacing: '0.06em', padding: '1px 6px', borderRadius: 3, flexShrink: 0,
          color: whereColor,
          background: `color-mix(in srgb, ${whereColor} 12%, transparent)`,
          border: `1px solid color-mix(in srgb, ${whereColor} 30%, transparent)`,
        }}>{step.where}</span>
        <span style={{ fontSize: '0.6875rem', color: C.ink2, fontFamily: 'var(--font-sans)' }}>{step.do}</span>
      </div>
      <div style={{
        display: 'flex', alignItems: 'flex-start', gap: 6,
        background: 'var(--surface-2)', border: '1px solid var(--border)',
        borderRadius: 4, padding: '6px 8px',
      }}>
        <code style={{
          flex: 1, minWidth: 0, fontSize: '0.625rem', ...MONO, color: C.ink1,
          whiteSpace: 'pre-wrap', wordBreak: 'break-all', lineHeight: 1.5,
        }}>{step.cmd}</code>
        <button
          onClick={onCopy}
          title="Copy command"
          style={{
            border: 'none', background: 'none', cursor: 'pointer', padding: 2,
            color: copied ? 'var(--ok)' : C.ink4, flexShrink: 0,
          }}
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
    </div>
  )
}

const NAV_ITEMS = [
  { icon: Terminal, text: 'Live Console — tabs per service: run the commands above (app shell, psql, redis-cli, kafka, es>, s3>)' },
  { icon: Activity, text: 'Load row (top) — press start and drag the slider to push real traffic at the system' },
  { icon: Boxes, text: 'Architecture — click + nodes to add components (the fix), click any node for live internals' },
  { icon: Code, text: 'Code Editor — real app code; fix the # TODO spots and hit Apply to hot-reload' },
  { icon: BookOpen, text: 'Socratic Tutor — describe what you observe; it asks questions until you reach the root cause' },
  { icon: ArrowLeft, text: '← catalog (top-left) — jump to any other concept or scenario state' },
]

export default function GuidePanel() {
  const { scenario, currentState } = useContext(SessionCtx)
  const g = getGuide(scenario, currentState)
  const st = g.state
  const status = STATUS_STYLE[st.status] || STATUS_STYLE.tradeoff
  const stateKeys = Object.keys(g.states)

  return (
    <div className="h-full overflow-y-auto" style={{ background: 'var(--bg)', padding: '14px 16px' }}>
      {/* Scenario header */}
      <div style={{ fontSize: '0.875rem', fontWeight: 700, color: C.ink1, fontFamily: 'var(--font-sans)' }}>
        {g.title}
      </div>
      <p style={{ fontSize: '0.75rem', color: C.ink2, lineHeight: 1.55, margin: '6px 0 0', fontFamily: 'var(--font-sans)' }}>
        {g.about}
      </p>

      <SectionLabel>Data flow</SectionLabel>
      <div style={{
        fontSize: '0.625rem', ...MONO, color: C.ink2, background: 'var(--surface-2)',
        border: '1px solid var(--border)', borderRadius: 4, padding: '6px 10px',
      }}>{g.flow}</div>

      {/* State journey */}
      {stateKeys.length > 0 && (
        <>
          <SectionLabel>Journey — you are here</SectionLabel>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {stateKeys.map((k) => {
              const here = k === g.stateKey
              const sSt = STATUS_STYLE[g.states[k].status] || STATUS_STYLE.tradeoff
              return (
                <span key={k} style={{
                  fontSize: '0.5625rem', ...MONO, padding: '3px 8px', borderRadius: 4,
                  color: here ? C.ink1 : C.ink4,
                  background: here ? 'var(--surface-3)' : 'var(--surface-2)',
                  border: `1px solid ${here ? 'var(--accent)' : 'var(--border)'}`,
                  display: 'inline-flex', alignItems: 'center', gap: 5,
                }}>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: sSt.color, flexShrink: 0 }} />
                  {g.states[k].name}
                </span>
              )
            })}
          </div>
        </>
      )}

      {/* Current state */}
      <SectionLabel>Current state</SectionLabel>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: '0.8125rem', fontWeight: 600, color: C.ink1, fontFamily: 'var(--font-sans)' }}>{st.name}</span>
        <span style={{
          fontSize: '0.5rem', ...MONO, fontWeight: 700, textTransform: 'uppercase',
          letterSpacing: '0.08em', padding: '1px 7px', borderRadius: 3,
          color: status.color, background: status.bg,
        }}>{status.label}</span>
      </div>
      <p style={{ fontSize: '0.75rem', color: C.ink2, lineHeight: 1.55, margin: '6px 0 0', fontFamily: 'var(--font-sans)' }}>
        {st.whats}
      </p>
      {st.goal && (
        <p style={{ fontSize: '0.75rem', color: C.ink1, lineHeight: 1.5, margin: '8px 0 0', fontFamily: 'var(--font-sans)' }}>
          <strong style={{ color: 'var(--accent)' }}>Your goal:</strong> {st.goal}
        </p>
      )}

      {/* Hands-on */}
      {st.try?.length > 0 && (
        <>
          <SectionLabel>Hands-on — try it</SectionLabel>
          {st.try.map((step, i) => <CmdRow key={i} step={step} />)}
        </>
      )}

      {/* What to watch */}
      {st.watch?.length > 0 && (
        <>
          <SectionLabel>What to watch</SectionLabel>
          {st.watch.map((w, i) => (
            <p key={i} style={{ fontSize: '0.71875rem', color: C.ink2, lineHeight: 1.55, margin: '0 0 6px', fontFamily: 'var(--font-sans)' }}>
              {w}
            </p>
          ))}
        </>
      )}

      {/* The fix */}
      {st.fix && (
        <>
          <SectionLabel>Next step</SectionLabel>
          <p style={{
            fontSize: '0.71875rem', color: C.ink1, lineHeight: 1.55, margin: 0,
            fontFamily: 'var(--font-sans)', background: 'var(--accent-soft)',
            border: '1px solid var(--accent-line)', borderRadius: 4, padding: '8px 10px',
          }}>{st.fix}</p>
        </>
      )}

      {/* Panel navigation */}
      <SectionLabel>Finding your way around</SectionLabel>
      {NAV_ITEMS.map(({ icon: Icon, text }, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, marginBottom: 6 }}>
          <Icon size={12} style={{ color: C.ink3, flexShrink: 0, marginTop: 2 }} />
          <span style={{ fontSize: '0.6875rem', color: C.ink3, lineHeight: 1.5, fontFamily: 'var(--font-sans)' }}>{text}</span>
        </div>
      ))}
      <div style={{ height: 12 }} />
    </div>
  )
}
