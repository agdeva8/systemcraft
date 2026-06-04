/* ── TerminalPanel smoke tests ────────────────────────────────────── */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'

// ── Mock xterm + addons BEFORE importing the component ──
vi.mock('xterm', () => {
  const MockTerminal = vi.fn(function () {
    this.loadAddon = vi.fn()
    this.open = vi.fn()
    this.onData = vi.fn()
    this.dispose = vi.fn()
    this.focus = vi.fn()
    this.refresh = vi.fn()
    this.write = vi.fn()
    this.options = { theme: {} }
    this.rows = 24
  })
  MockTerminal.prototype.loadAddon = vi.fn()
  MockTerminal.prototype.open = vi.fn()
  MockTerminal.prototype.dispose = vi.fn()
  return { Terminal: MockTerminal }
})

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: vi.fn(function () {
    this.fit = vi.fn()
    this.activate = vi.fn()
    this.dispose = vi.fn()
  }),
}))

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: vi.fn(),
}))

vi.mock('xterm/css/xterm.css', () => ({}))

// ── Mock SessionCtx provider ──
vi.mock('../components/Session', () => ({
  SessionCtx: React.createContext({}),
}))

// Import SessionCtx AFTER mock
import { SessionCtx } from '../components/Session'
import TerminalPanel from './TerminalPanel'

// ── Mock LogsPane ──
vi.mock('./LogsPanel', () => ({
  default: () => React.createElement('div', { 'data-testid': 'logs-pane-mock' }, 'Logs Panel'),
}))

// Helper to wrap component with mock context
function MockCtxProvider({ children, value }) {
  return React.createElement(SessionCtx.Provider, { value }, children)
}

function defaultCtx() {
  return {
    sessionId: 'test-session-id',
    manifest: { terminals: ['app', 'postgres'] },
    terminalsReady: true,
    bootComplete: true,
  }
}

describe('TerminalPanel', () => {
  it('renders the terminal container without crashing', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: defaultCtx() },
        React.createElement(TerminalPanel)
      )
    )
    // The panel should render and have a container for the xterm.js output
    expect(container).toBeTruthy()
    // The terminal panel contains a flex container
    expect(container.querySelector('.h-full.flex.flex-col')).toBeTruthy()
  })

  it('renders tab buttons for terminal services in manifest', () => {
    render(
      React.createElement(MockCtxProvider, { value: defaultCtx() },
        React.createElement(TerminalPanel)
      )
    )
    // Manifest terminals are ['app', 'postgres']; logs is always added
    expect(screen.getByText('app shell')).toBeInTheDocument()
    expect(screen.getByText('postgres')).toBeInTheDocument()
    expect(screen.getByText('app logs')).toBeInTheDocument()
  })

  it('renders tabs from manifest when terminals list is provided', () => {
    render(
      React.createElement(MockCtxProvider, { value: {
        ...defaultCtx(),
        manifest: { terminals: ['app', 'postgres', 'redis'] },
      }}),
      React.createElement(TerminalPanel)
    )
    expect(screen.getByText('app shell')).toBeInTheDocument()
    expect(screen.getByText('postgres')).toBeInTheDocument()
    expect(screen.getByText('redis')).toBeInTheDocument()
    expect(screen.getByText('app logs')).toBeInTheDocument()
  })

  it('shows logs tab even when manifest has no terminals', () => {
    render(
      React.createElement(MockCtxProvider, { value: {
        ...defaultCtx(),
        manifest: null,
      }}),
      React.createElement(TerminalPanel)
    )
    // When manifest is null, only logs tab should appear
    expect(screen.getByText('app logs')).toBeInTheDocument()
  })

  it('renders the xterm container div for active tab', () => {
    render(
      React.createElement(MockCtxProvider, { value: defaultCtx() },
        React.createElement(TerminalPanel)
      )
    )
    // The terminal tabs create absolute-positioned containers for each terminal service
    const tabContainers = document.querySelectorAll('[style*="absolute"]')
    expect(tabContainers.length).toBeGreaterThan(0)
  })

  it('renders logs pane when logs tab is present', () => {
    render(
      React.createElement(MockCtxProvider, { value: defaultCtx() },
        React.createElement(TerminalPanel)
      )
    )
    // Logs pane mock uses data-testid
    expect(screen.getByTestId('logs-pane-mock')).toBeInTheDocument()
  })

  it('has scroll buttons for tab navigation', () => {
    render(
      React.createElement(MockCtxProvider, { value: defaultCtx() },
        React.createElement(TerminalPanel)
      )
    )
    // ChevronLeft and ChevronRight are lucide-react icons rendered as SVG
    const buttons = document.querySelectorAll('button')
    const scrollTitles = Array.from(buttons).map(b => b.getAttribute('title'))
    expect(scrollTitles).toContain('Scroll left')
    expect(scrollTitles).toContain('Scroll right')
  })

  it('renders without crash when sessionId is null', () => {
    const { container } = render(
      React.createElement(MockCtxProvider, { value: {
        ...defaultCtx(),
        sessionId: null,
        manifest: null,
      }}),
      React.createElement(TerminalPanel)
    )
    expect(container).toBeTruthy()
    expect(screen.getByText('app logs')).toBeInTheDocument()
  })
})
