import { useState, useEffect, useCallback } from 'react'
import { C } from '../theme'
import { listSavedSessions, resumeSession, deleteSavedSession, renameSavedSession, destroySession } from '../lib/api'

function timeAgo(unixSec) {
  const diff = Math.floor((Date.now() / 1000) - unixSec)
  if (diff < 3600) return Math.floor(diff / 60) + 'm ago'
  if (diff < 86400) return Math.floor(diff / 3600) + 'h ago'
  return Math.floor(diff / 86400) + 'd ago'
}

export default function SessionManager({ userTag, username, currentSessionId, currentConceptSlug, currentLabel, onSave, onNewSession, onClose }) {
  const [sessions, setSessions] = useState([])
  const [loading, setLoading] = useState(true)
  const [saved, setSaved] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [editLabel, setEditLabel] = useState('')
  const [conflictSession, setConflictSession] = useState(null)

  useEffect(() => {
    listSavedSessions(userTag)
      .then(data => setSessions(data.saved || []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [userTag])

  const handleSave = useCallback(async () => {
    setSaved(true)
    await onSave()
    setTimeout(() => setSaved(false), 2000)
  }, [onSave])

  const handleResume = useCallback(async (s) => {
    try {
      const info = await resumeSession(s.saved_id, userTag)
      if (info && info.session_id) {
        const targetPath = s.concept_slug
          ? '/concept/' + s.concept_slug
          : '/scenario/' + s.scenario
        window.location.href = targetPath
      }
    } catch (err) {
      if (err && err.status === 409) {
        setConflictSession({ saved: s })
      }
    }
  }, [userTag])

  const handleConflictConfirm = useCallback(async () => {
    if (!conflictSession) return
    const s = conflictSession.saved
    try {
      await destroySession(currentSessionId)
      const info = await resumeSession(s.saved_id, userTag)
      if (info && info.session_id) {
        const targetPath = s.concept_slug
          ? '/concept/' + s.concept_slug
          : '/scenario/' + s.scenario
        window.location.href = targetPath
      }
    } catch {}
    setConflictSession(null)
  }, [conflictSession, currentSessionId, userTag])

  const handleDelete = useCallback(async (e, s) => {
    e.stopPropagation()
    try {
      await deleteSavedSession(s.saved_id)
      setSessions(prev => prev.filter(x => x.saved_id !== s.saved_id))
    } catch {}
  }, [])

  const handleRenameStart = (s) => {
    setEditingId(s.saved_id)
    setEditLabel(s.label || s.concept_slug || '')
  }
  const handleRenameCommit = useCallback(async (savedId) => {
    try {
      await renameSavedSession(savedId, editLabel)
      setSessions(prev => prev.map(x => x.saved_id === savedId ? { ...x, label: editLabel } : x))
    } catch {}
    setEditingId(null)
  }, [editLabel])

  const filtered = sessions.filter(s => s.session_id !== currentSessionId)
  const conceptSessions = currentConceptSlug
    ? sessions.filter(s => s.concept_slug === currentConceptSlug)
    : sessions
  const atCap = conceptSessions.length >= 5

  return (
    <div
      className="fixed top-0 right-0 w-80 h-screen z-[1000] flex flex-col"
      style={{
        background: C.bg1,
        borderLeft: `1px solid ${C.line1}`,
        animation: 'slideInRight 0.18s ease-out',
      }}
    >
      <style>{`
        @keyframes slideInRight {
          from { transform: translateX(100%); }
          to { transform: translateX(0); }
        }
      `}</style>

      <div
        className="h-12 shrink-0 flex items-center px-4"
        style={{ borderBottom: `1px solid ${C.line1}` }}
      >
        <div className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-ok shrink-0" />
          <div className="font-mono text-xs text-ink1 font-semibold">{username}</div>
        </div>
        <button
          onClick={onClose}
          className="ml-auto w-6 h-6 flex items-center justify-center font-mono text-base text-ink4 bg-transparent border-none cursor-pointer hover:text-crit"
        >×</button>
      </div>

      <div className="px-4 py-3" style={{ borderBottom: `1px solid ${C.line1}` }}>
        <div className="font-mono text-[0.5625rem] font-bold text-ink3 tracking-[0.1em] uppercase mb-1">
          current
        </div>
        <div className="font-mono text-[0.6875rem] text-ink1 overflow-hidden text-ellipsis whitespace-nowrap">
          {currentLabel}
        </div>
        <button
          onClick={handleSave}
          className="block w-full mt-2 py-1 font-mono text-[0.5625rem] rounded-lg cursor-pointer hover:bg-bg2 hover:text-ink1"
          style={{
            color: saved ? C.ok : C.ink2,
            background: C.bg2,
            border: `1px solid ${saved ? C.ok + '44' : C.line2}`,
          }}
        >
          {saved ? 'saved ✓' : '💾 Save progress'}
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {conflictSession && (
          <div className="px-4 py-3" style={{ borderBottom: `1px solid ${C.line1}`, background: C.bg2 }}>
            <div className="font-mono text-[0.625rem] text-ink1 mb-2">
              Active session running. End it and resume &ldquo;{conflictSession.saved.label || conflictSession.saved.concept_slug}&rdquo;?
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleConflictConfirm}
                className="flex-1 py-1 font-mono text-[0.5625rem] font-bold rounded-lg cursor-pointer"
                style={{ background: C.crit, color: '#fff', border: 'none' }}
              >
                End &amp; Resume
              </button>
              <button
                onClick={() => setConflictSession(null)}
                className="flex-1 py-1 font-mono text-[0.5625rem] rounded-lg cursor-pointer"
                style={{ background: 'transparent', color: C.ink3, border: `1px solid ${C.line2}` }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        <div
          className="font-mono text-[0.5625rem] font-bold text-ink3 tracking-[0.1em] uppercase px-4 py-2"
          style={{ borderBottom: `1px solid ${C.line1}` }}
        >
          saved sessions
        </div>

        {loading ? (
          <div className="font-mono text-[0.6875rem] text-ink3 text-center py-8">
            loading...
          </div>
        ) : filtered.length === 0 ? (
          <div className="font-mono text-[0.6875rem] text-ink3 px-4 py-4">
            no saved sessions
          </div>
        ) : (
          filtered.map(s => (
            <div key={s.saved_id} className="flex items-center" style={{ borderBottom: `1px solid ${C.line1}` }}>
              <button
                onClick={() => handleResume(s)}
                className="flex-1 text-left px-4 py-2 bg-transparent border-none cursor-pointer hover:bg-bg2"
              >
                {editingId === s.saved_id ? (
                  <input
                    value={editLabel}
                    autoFocus
                    onChange={e => setEditLabel(e.target.value)}
                    onBlur={() => handleRenameCommit(s.saved_id)}
                    onKeyDown={e => { if (e.key === 'Enter') handleRenameCommit(s.saved_id); if (e.key === 'Escape') setEditingId(null) }}
                    onClick={e => e.stopPropagation()}
                    className="font-mono text-[0.5625rem] font-semibold text-ink1 rounded px-1 py-0.5 w-full outline-none"
                    style={{ background: C.bg3, border: `1px solid ${C.accentLine}` }}
                  />
                ) : (
                  <div
                    onDoubleClick={() => handleRenameStart(s)}
                    title="Double-click to rename"
                    className="font-mono text-[0.5625rem] font-semibold text-ink1 cursor-text"
                  >
                    {s.label || s.concept_slug}
                  </div>
                )}
                <div className="font-mono text-[0.5625rem] text-ink3 mt-0.5">
                  {s.scenario} / {s.state}
                </div>
                <div className="font-mono text-[0.5625rem] text-ink4 mt-0.5">
                  {s.saved_at ? timeAgo(new Date(s.saved_at).getTime() / 1000) : ''}
                </div>
              </button>
              <button
                onClick={(e) => handleDelete(e, s)}
                className="w-8 shrink-0 flex items-center justify-center font-mono text-xs text-ink4 bg-transparent border-none cursor-pointer hover:text-crit"
              >×</button>
            </div>
          ))
        )}
      </div>

      <div className="px-4 py-3" style={{ borderTop: `1px solid ${C.line1}` }}>
        {atCap ? (
          <div
            className="font-mono text-[0.5625rem] text-ink4 text-center py-1.5 rounded-lg"
            style={{ border: `1px solid ${C.line2}`, background: C.bg2 }}
          >
            5/5 sessions — delete one to free a slot
          </div>
        ) : (
          <button
            onClick={onNewSession}
            className="block w-full py-1.5 font-mono text-[0.5625rem] font-bold rounded-lg cursor-pointer hover:bg-accent hover:text-bg0"
            style={{
              color: C.accent,
              background: C.accentSoft,
              border: `1px solid ${C.accentLine}`,
            }}
          >
            + New session
          </button>
        )}
      </div>
    </div>
  )
}
