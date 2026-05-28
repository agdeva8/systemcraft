import { useState, useEffect, useCallback } from 'react'
import { Box } from '@mui/material'
import { C } from '../theme'
import { listSavedSessions, resumeSession, deleteSavedSession, renameSavedSession } from '../lib/api'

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
      const info = await resumeSession(s.saved_id)
      if (info && info.session_id) {
        const targetPath = s.concept_slug
          ? '/concept/' + s.concept_slug
          : '/scenario/' + s.scenario
        window.location.href = targetPath
      }
    } catch {}
  }, [])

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
    <Box sx={{
      position: 'fixed', top: 0, right: 0,
      width: 320, height: '100vh',
      bgcolor: C.bg1, borderLeft: '1px solid ' + C.line1,
      zIndex: 1000,
      display: 'flex', flexDirection: 'column',
      '@keyframes slideInRight': {
        from: { transform: 'translateX(100%)' },
        to: { transform: 'translateX(0)' },
      },
      animation: 'slideInRight 0.18s ease-out',
    }}>
      <Box sx={{
        height: 48, flexShrink: 0,
        display: 'flex', alignItems: 'center', px: 2,
        borderBottom: '1px solid ' + C.line1,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: C.ok, flexShrink: 0 }} />
          <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem', color: C.ink1, fontWeight: 600 }}>{username}</Box>
        </Box>
        <Box
          component="button"
          onClick={onClose}
          sx={{
            ml: 'auto', width: 24, height: 24,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontFamily: '"JetBrains Mono", monospace', fontSize: '1rem', color: C.ink4,
            background: 'none', border: 'none', cursor: 'pointer',
            '&:hover': { color: C.crit },
          }}
        >×</Box>
      </Box>

      <Box sx={{ px: 2, py: 1.5, borderBottom: '1px solid ' + C.line1 }}>
        <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', fontWeight: 700, color: C.ink3, letterSpacing: '0.1em', textTransform: 'uppercase', mb: 0.5 }}>
          current
        </Box>
        <Box sx={{
          fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink1,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}>
          {currentLabel}
        </Box>
        <Box
          component="button"
          onClick={handleSave}
          sx={{
            display: 'block', width: '100%', mt: 1, py: 0.5,
            fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem',
            color: saved ? C.ok : C.ink2,
            bgcolor: C.bg2,
            border: '1px solid ' + (saved ? C.ok + '44' : C.line2),
            borderRadius: 1, cursor: 'pointer',
            '&:hover': { bgcolor: C.bg2, color: C.ink1 },
          }}
        >
          {saved ? 'saved ✓' : '💾 Save progress'}
        </Box>
      </Box>

      <Box sx={{ flex: 1, overflowY: 'auto' }}>
        <Box sx={{
          fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', fontWeight: 700,
          color: C.ink3, letterSpacing: '0.1em', textTransform: 'uppercase',
          px: 2, py: 1, borderBottom: '1px solid ' + C.line1,
        }}>
          saved sessions
        </Box>

        {loading ? (
          <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, textAlign: 'center', py: 4 }}>
            loading...
          </Box>
        ) : filtered.length === 0 ? (
          <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.6875rem', color: C.ink3, px: 2, py: 2 }}>
            no saved sessions
          </Box>
        ) : (
          filtered.map(s => (
            <Box key={s.saved_id} sx={{
              display: 'flex', alignItems: 'center',
              borderBottom: '1px solid ' + C.line1,
            }}>
              <Box
                component="button"
                onClick={() => handleResume(s)}
                sx={{
                  flex: 1, textAlign: 'left', px: 2, py: 1,
                  background: 'none', border: 'none', cursor: 'pointer',
                  '&:hover': { bgcolor: C.bg2 },
                }}
              >
                {editingId === s.saved_id ? (
                  <Box
                    component="input"
                    value={editLabel}
                    autoFocus
                    onChange={e => setEditLabel(e.target.value)}
                    onBlur={() => handleRenameCommit(s.saved_id)}
                    onKeyDown={e => { if (e.key === 'Enter') handleRenameCommit(s.saved_id); if (e.key === 'Escape') setEditingId(null) }}
                    onClick={e => e.stopPropagation()}
                    sx={{
                      fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', fontWeight: 600,
                      color: C.ink1, bgcolor: C.bg3, border: `1px solid ${C.accentLine}`,
                      borderRadius: 0.5, px: 0.5, py: 0.125, width: '100%', outline: 'none',
                    }}
                  />
                ) : (
                  <Box
                    onDoubleClick={() => handleRenameStart(s)}
                    title="Double-click to rename"
                    sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', fontWeight: 600, color: C.ink1, cursor: 'text' }}
                  >
                    {s.label || s.concept_slug}
                  </Box>
                )}
                <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', color: C.ink3, mt: 0.125 }}>
                  {s.scenario} / {s.state}
                </Box>
                <Box sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', color: C.ink4, mt: 0.125 }}>
                  {s.saved_at ? timeAgo(new Date(s.saved_at).getTime() / 1000) : ''}
                </Box>
              </Box>
              <Box
                component="button"
                onClick={(e) => handleDelete(e, s)}
                sx={{
                  width: 32, flexShrink: 0,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontFamily: '"JetBrains Mono", monospace', fontSize: '0.75rem', color: C.ink4,
                  background: 'none', border: 'none', cursor: 'pointer',
                  '&:hover': { color: C.crit },
                }}
              >×</Box>
            </Box>
          ))
        )}
      </Box>

      <Box sx={{ px: 2, py: 1.5, borderTop: '1px solid ' + C.line1 }}>
        {atCap ? (
          <Box sx={{
            fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem',
            color: C.ink4, textAlign: 'center', py: 0.75,
            border: '1px solid ' + C.line2, borderRadius: 1, bgcolor: C.bg2,
          }}>
            5/5 sessions — delete one to free a slot
          </Box>
        ) : (
          <Box
            component="button"
            onClick={onNewSession}
            sx={{
              display: 'block', width: '100%', py: 0.75,
              fontFamily: '"JetBrains Mono", monospace', fontSize: '0.5625rem', fontWeight: 700,
              color: C.accent, bgcolor: C.accentSoft,
              border: '1px solid ' + C.accentLine, borderRadius: 1, cursor: 'pointer',
              '&:hover': { bgcolor: C.accent, color: C.bg0 },
            }}
          >
            + New session
          </Box>
        )}
      </Box>
    </Box>
  )
}
