/* ── Test setup: DOM polyfills, CSS variable mocks, environment stubs ── */

import '@testing-library/jest-dom/vitest'

// ── CSS custom properties — simulate the design-tokens.css cascade ──
// The theme system resolves colors via var(--accent), var(--bg), etc.
// Without these, every component renders with '' for all colors.
const CSS_VARS = {
  '--bg': '#0d1117',
  '--surface': '#161b22',
  '--surface-2': '#21262d',
  '--surface-3': '#2a3038',
  '--border': '#30363d',
  '--border-2': '#484f58',
  '--border-strong': '#6e7681',
  '--ink': '#e6edf3',
  '--ink-2': '#c9d1d9',
  '--ink-3': '#8b949e',
  '--ink-4': '#6e7681',
  '--accent': '#7c3aed',
  '--accent-ink': '#ffffff',
  '--accent-soft': 'rgba(124, 58, 237, 0.12)',
  '--accent-line': 'rgba(124, 58, 237, 0.25)',
  '--ok': '#3fb950',
  '--ok-line': 'rgba(63, 185, 80, 0.4)',
  '--ok-soft': 'rgba(63, 185, 80, 0.12)',
  '--warn': '#d29922',
  '--warn-line': 'rgba(210, 153, 34, 0.4)',
  '--warn-soft': 'rgba(210, 153, 34, 0.12)',
  '--crit': '#f85149',
  '--crit-line': 'rgba(248, 81, 73, 0.4)',
  '--crit-soft': 'rgba(248, 81, 73, 0.12)',
  '--radius-sm': '4px',
  '--radius-lg': '8px',
  '--shadow-sm': '0 1px 4px rgba(0,0,0,0.3)',
  '--shadow-lg': '0 8px 32px rgba(0,0,0,0.5)',
  '--shadow-accent': '0 0 12px rgba(124, 58, 237, 0.3)',
  '--font-sans': '"IBM Plex Sans", system-ui, sans-serif',
  '--font-mono': '"JetBrains Mono", monospace',
}

// Apply CSS vars to the root element so getComputedStyle returns real values
function seedCSSVars() {
  const root = document.documentElement
  root.setAttribute('data-theme', 'dark')
  for (const [key, val] of Object.entries(CSS_VARS)) {
    root.style.setProperty(key, val)
  }
}
seedCSSVars()

// Re-seed after each test (DOM gets reset between tests)
afterEach(() => {
  seedCSSVars()
})

// ── Browser APIs missing in jsdom ──
if (typeof ResizeObserver === 'undefined') {
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

if (typeof MutationObserver === 'undefined') {
  // jsdom provides MutationObserver, but guard just in case
  global.MutationObserver = class MutationObserver {
    observe() {}
    disconnect() {}
  }
}

global.matchMedia = global.matchMedia || (() => ({
  matches: false,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}))

// ── Network stubs — no Docker / real backend needed ──
global.EventSource = class EventSource {
  constructor() {
    this.onmessage = null
    this.onerror = null
  }
  close() {}
}

global.WebSocket = class WebSocket {
  static OPEN = 1
  static CONNECTING = 0
  constructor() {
    this.readyState = WebSocket.CONNECTING
    this.onopen = null
    this.onmessage = null
    this.onerror = null
    this.onclose = null
    this.binaryType = 'arraybuffer'
  }
  send() {}
  close() {}
}

// ── Suppress React Flow / dockview warnings in test output ──
const originalWarn = console.warn
console.warn = (...args) => {
  const msg = args[0]
  if (typeof msg === 'string' && (
    msg.includes('React Flow') ||
    msg.includes('dockview') ||
    msg.includes('xterm') ||
    msg.includes('ResizeObserver')
  )) return
  originalWarn(...args)
}

const originalError = console.error
console.error = (...args) => {
  const msg = args[0]
  if (typeof msg === 'string' && (
    msg.includes('React Flow') ||
    msg.includes('Not implemented') ||
    msg.includes('Error: Uncaught')
  )) return
  originalError(...args)
}
