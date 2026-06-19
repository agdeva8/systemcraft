import { useState, useRef, useEffect, useCallback } from 'react'
import { Send, Trash2, X, ExternalLink, Sparkles } from 'lucide-react'
import { C } from '../theme'
import { streamAssist } from '../lib/api'
import FloatingWrapper from '../components/FloatingWrapper'

function AiMessage({ content }) {
  const parts = content.split(/(```[\s\S]*?```)/g)
  return (
    <div className="text-[0.8125rem] text-ink1 leading-[1.65] whitespace-pre-wrap break-words font-mono">
      {parts.map((part, i) => {
        if (part.startsWith('```')) {
          const inner = part.slice(3).trimEnd().slice(0, -3)
          const nl = inner.indexOf('\n')
          const code = nl > -1 ? inner.slice(nl + 1) : inner
          return (
            <pre key={i} className="bg-bg0 border border-line2 rounded px-3 py-2 my-2 font-mono text-[0.8125rem] text-ok overflow-auto whitespace-pre">
              {code}
            </pre>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </div>
  )
}

function AiBody({ messages, setMessages, input, setInput, loading, send, codeContext, terminalContext, bottomRef }) {
  return (
    <>
      {/* Context indicator */}
      {(codeContext?.path || terminalContext) && (
        <div className="px-3 py-1 border-b border-line1 flex gap-1 flex-wrap shrink-0">
          {codeContext?.path && (
            <div
              className="font-mono text-[0.6875rem] rounded-[4px] px-[0.75rem] py-0.5"
              style={{
                color: C.accent,
                backgroundColor: 'var(--accent-soft)',
                border: `1px solid var(--accent-line)`,
              }}
            >
              {codeContext.path}
            </div>
          )}
          {terminalContext && (
            <div
              className="font-mono text-[0.6875rem] rounded-[4px] px-[0.75rem] py-0.5"
              style={{
                color: C.ok,
                backgroundColor: 'var(--ok-soft)',
                border: `1px solid color-mix(in srgb, var(--ok) 20%, transparent)`,
              }}
            >
              terminal output
            </div>
          )}
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 min-h-0">
        {messages.length === 0 && (
          <div className="text-ink4 font-mono text-[0.8125rem] leading-[1.75] mt-1">
            Ask anything — code, shell, infra.<br /><br />
            Context auto-included:<br />
            · Active file in Code Editor<br />
            · Terminal output<br /><br />
            <span className="text-ink3">Enter to send</span>
          </div>
        )}
        {messages.map((msg, i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="font-mono text-[0.5625rem] uppercase tracking-[0.08em] font-medium"
              style={{ color: msg.role === 'user' ? C.ink4 : C.accent }}>
              {msg.role === 'user' ? 'You' : 'Assistant'}
            </div>
            <div
              className="rounded px-3 py-2.5"
              style={{
                ...(msg.role === 'user'
                  ? { background: 'var(--accent)', color: 'var(--accent-ink)', borderTopRightRadius: 5, boxShadow: 'var(--shadow-accent)' }
                  : { background: 'var(--surface-2)', color: C.ink2, border: '1px solid var(--border)', borderTopLeftRadius: 5 }
                ),
                fontFamily: 'var(--font-sans)', fontSize: '0.875rem', lineHeight: 1.55,
              }}
            >
              <AiMessage content={msg.content} />
            </div>
          </div>
        ))}
        {loading && messages[messages.length - 1]?.content === '' && (
          <div className="flex items-center gap-2 text-ink4 font-mono text-[0.8125rem]">
            <div
              className="w-3.5 h-3.5 rounded-full animate-spin"
              style={{
                border: '2px solid color-mix(in srgb, var(--accent) 20%, transparent)',
                borderTopColor: 'var(--accent)',
              }}
            />
            thinking…
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <div className="border-t border-line1 p-2 shrink-0">
        <div className="flex gap-1.5 items-end">
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
            }}
            placeholder="Ask about code or terminal…"
            rows={2}
            className="flex-1 bg-bg2 border border-line2 rounded px-2 py-1.5 text-[0.8125rem] text-ink1 font-mono resize-none outline-none leading-[1.55] focus:border-accent transition-colors"
          />
          <button
            onClick={send}
            disabled={!input.trim() || loading}
            className="rounded p-[0.875rem] shrink-0 flex items-center justify-center transition-opacity"
            style={{
              backgroundColor: (!input.trim() || loading) ? 'var(--border-2)' : 'var(--accent)',
              color: (!input.trim() || loading) ? C.ink4 : 'var(--accent-ink)',
              cursor: (!input.trim() || loading) ? 'not-allowed' : 'pointer',
              boxShadow: (input.trim() && !loading) ? 'var(--shadow-accent)' : 'none',
            }}
            onMouseEnter={e => { if (input.trim() && !loading) e.currentTarget.style.opacity = '0.85' }}
            onMouseLeave={e => { if (input.trim() && !loading) e.currentTarget.style.opacity = '1' }}
          >
            <Send size={18} />
          </button>
        </div>
        <div className="font-mono text-[0.625rem] text-ink4 mt-1">
          Enter to send · Shift+Enter for newline
        </div>
      </div>
    </>
  )
}

const DOCK_W = 360
const MIN_W = 260
const MAX_W = 700

export default function AiPanel({ sessionId, codeContext, terminalContext, onClose, floating, onToggleFloat }) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [width, setWidth] = useState(DOCK_W)
  const dragging = useRef(false)
  const startX = useRef(0)
  const startW = useRef(0)
  const bottomRef = useRef(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const onResizeStart = useCallback((e) => {
    dragging.current = true
    startX.current = e.clientX
    startW.current = width
    document.body.style.cursor = 'ew-resize'
    document.body.style.userSelect = 'none'
  }, [width])

  useEffect(() => {
    const onMove = (e) => {
      if (!dragging.current) return
      const delta = startX.current - e.clientX
      setWidth(Math.min(MAX_W, Math.max(MIN_W, startW.current + delta)))
    }
    const onUp = () => {
      if (!dragging.current) return
      dragging.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  const abortRef = useRef(null)
  const mountedRef = useRef(true)

  const send = useCallback(() => {
    if (!input.trim() || loading) return
    const userMsg = { role: 'user', content: input }
    const history = [...messages, userMsg]
    setMessages([...history, { role: 'assistant', content: '' }])
    setInput('')
    setLoading(true)

    const apiHistory = history.slice(0, -1).map(m => ({ role: m.role, content: m.content }))
    abortRef.current = streamAssist(sessionId, userMsg.content, apiHistory, codeContext, terminalContext, {
      onToken: (token) => {
        if (!mountedRef.current) return
        setMessages(h => {
          const updated = [...h]
          const last = updated[updated.length - 1]
          updated[updated.length - 1] = { ...last, content: last.content + token }
          return updated
        })
      },
      onDone: () => {
        if (mountedRef.current) setLoading(false)
      },
      onError: (err) => {
        if (!mountedRef.current) return
        setMessages(h => {
          const updated = [...h]
          updated[updated.length - 1] = { role: 'assistant', content: `Error: ${err}` }
          return updated
        })
        setLoading(false)
      },
    })
  }, [input, loading, messages, sessionId, codeContext, terminalContext])

  useEffect(() => {
    return () => {
      mountedRef.current = false
      abortRef.current?.()
    }
  }, [])

  const bodyProps = { messages, setMessages, input, setInput, loading, send, codeContext, terminalContext, bottomRef }

  /* ── Floating mode ─── */
  if (floating) {
    return (
      <FloatingWrapper
        title="AI Assistant"
        color={C.ink1}
        defaultW={400}
        defaultH={500}
        onClose={onClose}
        onDock={onToggleFloat}
      >
        <div className="h-full flex flex-col overflow-hidden">
          <AiBody {...bodyProps} />
        </div>
      </FloatingWrapper>
    )
  }

  /* ── Docked sidebar mode ─── */
  return (
    <div
      className="shrink-0 border-l border-line1 flex flex-row bg-bg0 overflow-hidden relative"
      style={{ width }}
    >
      {/* Resize handle */}
      <div
        onMouseDown={onResizeStart}
        className="w-[5px] shrink-0 cursor-ew-resize bg-transparent transition-colors z-10 hover:bg-accent"
        style={{ '--hover-bg': C.accentLine }}
      />

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Header */}
        <div className="h-[36px] shrink-0 px-3 border-b border-line1 flex items-center gap-2 bg-bg1">
          <Sparkles size={15} style={{ color: 'var(--accent)' }} />
          <div className="font-mono text-[0.8125rem] font-semibold text-ink1 flex-1 tracking-[0.02em]">
            AI Assistant
          </div>
          {codeContext?.path && (
            <div
              className="font-mono text-[0.6875rem] text-ink4 bg-bg2 border border-line2 rounded px-2 py-0.5 max-w-[120px] overflow-hidden text-ellipsis whitespace-nowrap"
            >
              {codeContext.path.split('/').pop()}
            </div>
          )}
          {messages.length > 0 && (
            <button
              onClick={() => setMessages([])}
              className="text-ink4 p-1 hover:text-crit transition-colors"
              title="Clear chat"
            >
              <Trash2 size={16} />
            </button>
          )}
          <button
            onClick={onToggleFloat}
            className="text-ink4 p-1 hover:text-accent transition-colors"
            title="Undock to floating"
          >
            <ExternalLink size={16} />
          </button>
          <button
            onClick={onClose}
            className="text-ink4 p-1 hover:text-ink1 transition-colors"
            title="Close"
          >
            <X size={16} />
          </button>
        </div>

        <AiBody {...bodyProps} />
      </div>
    </div>
  )
}
