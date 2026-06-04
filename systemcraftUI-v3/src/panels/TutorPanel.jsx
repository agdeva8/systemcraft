import { useState, useRef, useEffect, useContext, useMemo } from 'react'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { sendDiagnose } from '../lib/api'
import { getAnswerChips } from '../lib/scenarioConfig'

function Bubble({ who, text, meta }) {
  const isAi = who === 'ai'
  return (
    <div className={`flex flex-col gap-1.5 ${isAi ? 'items-start' : 'items-end'}`}>
      <div className="font-mono text-[0.5625rem] tracking-[0.08em] uppercase"
        style={{ color: isAi ? C.accent : C.ink4 }}>
        {isAi ? 'Tutor' : 'You'}
      </div>
      <div
        className="px-4 py-3 rounded-xl max-w-[86%]"
        style={{
          fontFamily: 'var(--font-sans)', fontSize: '0.875rem', lineHeight: 1.55,
          ...(isAi
            ? { background: 'var(--surface-2)', color: C.ink2, border: '1px solid var(--border)', borderTopLeftRadius: 5 }
            : { background: 'var(--accent)', color: 'var(--accent-ink)', borderTopRightRadius: 5, boxShadow: 'var(--shadow-accent)' }
          )
        }}
      >
        {text}
      </div>
      {meta && (
        <div className="font-mono text-[0.5625rem]" style={{ color: C.ink4 }}>{meta}</div>
      )}
    </div>
  )
}

function ElapsedTimer() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return (
    <div className="font-mono text-[0.625rem] text-ink4 tracking-[0.04em]">
      {m}:{String(s).padStart(2, '0')} elapsed
    </div>
  )
}

export default function TutorPanel({ target, advanced, onAdvance, onFinish }) {
  const { sessionId, metrics, currentState, scenario } = useContext(SessionCtx)
  const tier = currentState ? (parseInt(currentState.match(/state(\d+)/)?.[1] || '0') + 1) : 1
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [apiHistory, setApiHistory] = useState([])
  const scrollRef = useRef(null)

  const answerChips = useMemo(() => getAnswerChips(scenario), [scenario])

  // Seed opening question on mount
  useEffect(() => {
    const fallbackMsgs = {
      url_shortener: 'DB shows 94 active connections but CPU is at 31%. What does that combination tell you about where the bottleneck lives?',
      stream_proc: 'DB connection pool is saturated at 95/100. CPU is at 28%. Sync writes queue behind every request.',
    }
    const fallbackMsg = fallbackMsgs[scenario] || 'CPU is low but the system is slow — what does that tell you about where the bottleneck lives?'
    if (!sessionId) {
      setMessages([{ who: 'ai', text: fallbackMsg }])
      setLoading(false)
      return
    }
    setLoading(true)
    const ctx = {
      current_state: currentState,
      current_metrics: metrics ?? {},
      tier,
      concept_target: target ?? '',
      history: [],
    }
    sendDiagnose(sessionId, 'start', ctx)
      .then(r => {
        setMessages([{ who: 'ai', text: r.reply }])
        setApiHistory([
          { role: 'user', content: 'start' },
          { role: 'assistant', content: r.reply },
        ])
      })
      .catch(() => {
        setMessages([{ who: 'ai', text: fallbackMsg }])
      })
      .finally(() => setLoading(false))
  }, [sessionId])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [messages, advanced, loading])

  const send = async (text) => {
    const msg = (text || input).trim()
    if (!msg || loading) return
    setInput('')
    setMessages(m => [...m, { who: 'user', text: msg }])
    setLoading(true)

    const newHistory = [...apiHistory, { role: 'user', content: msg }]
    const ctx = {
      current_state: currentState,
      current_metrics: metrics ?? {},
      tier,
      concept_target: target ?? '',
      history: apiHistory,
    }

    try {
      const r = await sendDiagnose(sessionId, msg, ctx)
      setMessages(m => [...m, { who: 'ai', text: r.reply }])
      setApiHistory([...newHistory, { role: 'assistant', content: r.reply }])
    } catch {
      setMessages(m => [...m, { who: 'ai', text: 'What specific metric value catches your eye first?' }])
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="h-full flex flex-col bg-bg1">
      {/* Header */}
      <div className="px-4 py-[0.875rem] border-b border-line1 bg-bg0 shrink-0 flex items-center gap-3">
        <div className="w-2 h-2 rounded-full bg-accent" style={{ boxShadow: `0 0 6px var(--accent)` }} />
        <div className="font-mono text-[0.75rem] text-ink2 font-medium">Socratic Tutor</div>
        <div className="font-mono text-[0.625rem] text-ink4">· {target}</div>
        <div className="ml-auto flex items-center gap-4">
          <ElapsedTimer />
          <div className="font-mono text-[0.625rem] text-ink4">opus</div>
        </div>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 flex flex-col gap-5 min-h-0">
        {messages.map((m, i) => <Bubble key={i} {...m} />)}
        {loading && (
          <div className="flex items-start gap-2">
            <div className="font-mono text-[0.5625rem] tracking-[0.08em] uppercase text-accent">Tutor</div>
            <div className="px-4 py-3 rounded-xl flex gap-1.5 items-center"
              style={{ background: 'var(--surface-2)', border: `1px solid var(--border)` }}>
              {[0, 1, 2].map(i => (
                <div key={i} className="w-1.5 h-1.5 rounded-full bg-accent animate-bounce"
                  style={{ animationDelay: `${i * 0.2}s` }} />
              ))}
            </div>
          </div>
        )}
        {advanced && (() => {
            const bannerMsgs = {
              url_shortener: 'TTL jitter applied. Cache hit rate stabilized at 92%. Thundering herd resolved.',
              stream_proc: 'Kafka decoupling applied. Ingest p99 dropped. Consumer lag draining.',
            }
            const bannerMsg = bannerMsgs[scenario] || `Concept ${target?.replace(/-/g, ' ') || ''} resolved. System health restored.`
            return (
          <div className="p-4 rounded-xl" style={{ background: 'var(--ok-soft)', border: `1px solid color-mix(in srgb, var(--ok) 27%, transparent)` }}>
            <div className="font-mono text-[0.5625rem] tracking-[0.06em] uppercase text-ok mb-1.5">Concept understood</div>
            <div className="text-sm text-ok mb-4" style={{ fontFamily: 'var(--font-sans)' }}>{bannerMsg}</div>
            <button
              onClick={onFinish}
              className="block w-full font-mono text-xs font-medium text-bg0 bg-ok border-0 rounded py-2 cursor-pointer hover:opacity-[0.88] transition-opacity"
              style={{ background: 'var(--ok)', color: 'var(--bg)' }}
            >
              View scorecard →
            </button>
          </div>
            )
          })()}
      </div>

      {/* Quick answer chips */}
      <div className="px-4 pt-2 pb-1 flex flex-wrap gap-1.5 shrink-0">
        <div className="sc-label text-[0.5625rem] w-full mb-0.5">Quick answer</div>
        {answerChips.map(s => (
          <button
            key={s}
            onClick={() => send(s)}
            className="bg-transparent text-ink3 border border-dashed border-line2 cursor-pointer text-[0.6875rem] rounded-full px-3 py-1 transition-colors hover:text-accent hover:border-accent font-mono"
            style={{ borderStyle: 'dashed', borderColor: 'var(--border-2)' }}
          >
            {s}
          </button>
        ))}
      </div>

      {/* Input */}
      <div className="px-4 pt-1 pb-3 flex gap-2 shrink-0 flex-col">
        <div className="flex gap-2">
          <textarea
            rows={2}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }}
            placeholder="Type your hypothesis… (Enter to send, Shift+Enter for newline)"
            className="flex-1 bg-bg2 border border-line2 rounded px-3 py-2 text-[0.9375rem] text-ink1 font-sans resize-none outline-none focus:border-accent transition-colors"
            style={{ fontFamily: 'var(--font-sans)' }}
          />
          <button
            onClick={() => send()}
            disabled={loading}
            className="font-mono text-[0.6875rem] font-medium shrink-0 self-stretch px-[1.75rem] rounded cursor-pointer transition-colors"
            style={{
              color: C.accent,
              backgroundColor: 'var(--accent-soft)',
              border: `1px solid var(--accent-line)`,
              opacity: loading ? 0.6 : 1,
              cursor: loading ? 'wait' : 'pointer',
            }}
            onMouseEnter={e => { if (!loading) e.currentTarget.style.backgroundColor = 'color-mix(in srgb, var(--accent) 18%, transparent)' }}
            onMouseLeave={e => { if (!loading) e.currentTarget.style.backgroundColor = 'var(--accent-soft)' }}
          >
            Send
          </button>
        </div>
        <div className="flex justify-center">
          <button
            onClick={() => send('Can you give me a hint?')}
            className="bg-transparent text-ink4 cursor-pointer text-[0.625rem] rounded-full px-3 py-1 font-mono hover:text-ink2 transition-colors"
            style={{ border: '1px dashed var(--border-2)' }}
          >
            Hint, please
          </button>
        </div>
      </div>
    </div>
  )
}
