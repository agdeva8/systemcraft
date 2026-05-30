/** Unique default label for a saved session. */
export function defaultSessionLabel(conceptTitle, conceptSlug) {
  const base = conceptTitle || conceptSlug || 'session'
  const stamp = new Date().toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `${base} · ${stamp}`
}
