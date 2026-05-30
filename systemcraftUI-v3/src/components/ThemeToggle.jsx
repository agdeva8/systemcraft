import { useState } from 'react'
import { Sun, Moon } from 'lucide-react'

export default function ThemeToggle() {
  const [theme, setTheme] = useState(() =>
    document.documentElement.getAttribute('data-theme') || 'dark'
  )

  const apply = (t) => {
    document.documentElement.setAttribute('data-theme', t)
    try { localStorage.setItem('sc-theme', t) } catch (e) {}
    setTheme(t)
  }

  const containerStyle = {
    display: 'flex',
    gap: 2,
    padding: 3,
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface-2)',
    border: '1px solid var(--border)',
  }

  const btnBase = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 28,
    height: 24,
    borderRadius: 5,
    border: 'none',
    cursor: 'pointer',
    transition: 'all var(--dur) var(--ease)',
    background: 'transparent',
    color: 'var(--ink-4)',
    padding: 0,
  }

  const btnActive = {
    ...btnBase,
    background: 'var(--surface)',
    color: 'var(--accent)',
    boxShadow: 'var(--shadow-xs)',
  }

  return (
    <div style={containerStyle} title="Toggle theme">
      <button
        style={theme === 'light' ? btnActive : btnBase}
        onClick={() => apply('light')}
        aria-label="Light mode"
      >
        <Sun size={14} strokeWidth={1.8} />
      </button>
      <button
        style={theme === 'dark' ? btnActive : btnBase}
        onClick={() => apply('dark')}
        aria-label="Dark mode"
      >
        <Moon size={14} strokeWidth={1.8} />
      </button>
    </div>
  )
}
