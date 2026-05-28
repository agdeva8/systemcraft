import { useState, useRef, useEffect, useContext } from 'react'
import { C } from '../theme'
import { SessionCtx } from '../components/Session'
import { sendDiagnose } from '../lib/api'

const ANSWER_CHIPS = ['TTLs aligned', 'Cold cache stampede', 'Lock contention', 'Pool exhaustion']

function Bubble({ who, text, meta }) {
  const isAi = who === 'ai'
  return (
    <div className={`flex flex-col gap-1.5 ${isAi ? 'items-start' : 'items-end'}`}>
      <div className="font-mono text-[0.5625rem] tracking-[0.06em] uppercase"
        style={{ color: isAi ? C.accent : C.ink4 }}>
        {isAi ? 'Tutor' : 'You'}
      </div>
      <div
        className="px-4 py-3 rounded-xl text-base font-semibold leading-[1.7] text-ink1 max-w-[86%]"
        style={{
          backgroundColor: isAi ? C.accentSoft : C.bg2,
          border: `1px solid ${isAi ? C.accentLine : C.line1}`,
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
  const { sessionId, metrics } = useContext(SessionCtx)
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [apiHistory, setApiHistory] = useState([])
  const scrollRef = useRef(null)

  // Seed opening question on mount
  useEffect(() => {
    const fallbackMsg = 'DB shows 94 active connections but CPU is at 31%. What does that combination tell you about where the bottleneck lives?'
    if (!sessionId) {
      setMessages([{ who: 'ai', text: fallbackMsg }])
      setLoading(false)
      return
    }
    setLoading(true)
    const ctx = {
      current_state: 'state0_baseline',
      current_metrics: metrics ?? {},
      tier: 1,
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
      current_state: 'state0_baseline',
      current_metrics: metrics ?? {},
      tier: 1,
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
        <div className="w-1.5 h-1.5 rounded-full bg-accent" style={{ boxShadow: `0 0 6px ${C.accent}` }} />
        <div className="font-mono text-[0.6875rem] text-ink2">Socratic Tutor</div>
        <div className="font-mono text-[0.5625rem] text-ink4">· {target}</div>
        <div className="ml-auto flex items-center gap-4">
          <ElapsedTimer />
          <div className="font-mono text-[0.5625rem] text-ink4">opus</div>
        </div>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 flex flex-col gap-5 min-h-0">
        {messages.map((m, i) => <Bubble key={i} {...m} />)}
        {loading && (
          <div className="flex items-start gap-2">
            <div className="font-mono text-[0.5625rem] tracking-[0.06em] uppercase text-accent">Tutor</div>
            <div className="px-4 py-3 rounded-xl flex gap-1.5 items-center"
              style={{ backgroundColor: C.accentSoft, border: `1px solid ${C.accentLine}` }}>
              {[0, 1, 2].map(i => (
                <div key={i} className="w-1.5 h-1.5 rounded-full bg-accent animate-bounce"
                  style={{ animationDelay: `${i * 0.2}s` }} />
              ))}
            </div>
          </div>
        )}
        {advanced && (
          <div className="p-4 rounded-xl" style={{ backgroundColor: C.okSoft, border: `1px solid ${C.ok}44` }}>
            <div className="font-mono text-[0.5625rem] tracking-[0.06em] uppercase text-ok mb-1.5">Concept understood</div>
            <div className="text-sm text-ok mb-4">TTL jitter applied. Cache hit rate stabilized at 92%. Thundering herd resolved.</div>
            <button
              onClick={onFinish}
              className="block w-full font-mono text-xs font-medium text-bg0 bg-ok border-0 rounded py-2 cursor-pointer hover:opacity-[0.88] transition-opacity"
            >
              View scorecard →
            </button>
          </div>
        )}
      </div>

      {/* Quick answer chips */}
      <div className="px-4 pt-2 pb-1 flex flex-wrap gap-1.5 shrink-0">
        <div className="font-mono text-[0.5rem] text-ink4 tracking-[0.06em] uppercase w-full mb-0.5">Quick answer</div>
        {ANSWER_CHIPS.map(s => (
          <button
            key={s}
            onClick={() => send(s)}
            className="bg-bg2 text-ink2 border border-line2 cursor-pointer text-[0.6875rem] rounded-full px-3 py-1 transition-colors hover:border-accent hover:text-accent font-mono"
            style={{ borderColor: C.line2 }}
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
            style={{
              fontFamily: '"IBM Plex Sans", system-ui, sans-serif',
            }}
          />
          <button
            onClick={() => send()}
            disabled={loading}
            className="font-mono text-[0.6875rem] font-medium shrink-0 self-stretch px-[1.75rem] rounded cursor-pointer transition-colors"
            style={{
              color: C.accent,
              backgroundColor: C.accentSoft,
              border: `1px solid ${C.accentLine}`,
              opacity: loading ? 0.6 : 1,
              cursor: loading ? 'wait' : 'pointer',
            }}
            onMouseEnter={e => { if (!loading) e.currentTarget.style.backgroundColor = 'rgba(96,165,250,0.18)' }}
            onMouseLeave={e => { if (!loading) e.currentTarget.style.backgroundColor = C.accentSoft }}
          >
            Send
          </button>
        </div>
        <div className="flex justify-center">
          <button
            onClick={() => send('Can you give me a hint?')}
            className="bg-transparent text-ink4 border border-dashed border-line2 cursor-pointer text-[0.625rem] rounded-full px-3 py-1 font-mono hover:text-ink2 hover:border-line3 transition-colors"
          >
            💡 Hint, please
          </button>
        </div>
      </div>
    </div>
  )
}
