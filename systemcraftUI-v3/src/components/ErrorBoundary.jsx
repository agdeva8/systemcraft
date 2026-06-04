import { Component } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { C } from '../theme'

/**
 * ErrorBoundary — catches uncaught exceptions in child component subtrees,
 * renders a panel-specific fallback UI instead of a full-app white-screen.
 *
 * Usage:
 *   <ErrorBoundary name="Diagram">
 *     <DiagramPanel traffic={traffic} />
 *   </ErrorBoundary>
 *
 * Props:
 *   name           — human-readable label shown in the fallback (e.g. panel name)
 *   fallback       — optional render-prop function ({ error, retry }) => JSX
 *   onError        — optional callback invoked on error for logging/metrics
 *   showDetails    — when true, renders the error message string below the heading
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null, errorInfo: null }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, errorInfo) {
    this.setState({ error, errorInfo })
    console.error(
      `[ErrorBoundary${this.props.name ? ` | ${this.props.name}` : ''}]`,
      error,
      errorInfo?.componentStack ?? ''
    )
    this.props.onError?.(error, errorInfo)
  }

  // ── Reset error state, remount children ──────────────────────────
  handleRetry = () => {
    this.setState({ hasError: false, error: null, errorInfo: null })
  }

  render() {
    if (this.state.hasError) {
      // Allow a parent to supply a completely custom fallback
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback({
          error: this.state.error,
          retry: this.handleRetry,
        })
      }

      return (
        <div
          className="flex items-center justify-center h-full w-full"
          style={{ background: 'var(--surface)' }}
        >
          <div className="flex flex-col items-center gap-3 px-6 py-8 text-center max-w-[320px]">
            {/* Error icon */}
            <span
              className="inline-flex items-center justify-center rounded-full shrink-0"
              style={{
                width: 40,
                height: 40,
                background: 'var(--warn-soft)',
                border: '1px solid color-mix(in srgb, var(--warn) 30%, transparent)',
              }}
            >
              <AlertTriangle size={18} style={{ color: 'var(--warn)' }} />
            </span>

            {/* Message */}
            <div>
              <div
                className="font-mono text-[0.8125rem] font-semibold leading-snug"
                style={{ color: C.ink2 }}
              >
                Something went wrong
              </div>
              {this.props.name && (
                <div
                  className="font-mono text-[0.625rem] mt-0.5"
                  style={{ color: C.ink4 }}
                >
                  in {this.props.name}
                </div>
              )}
              {this.props.showDetails && this.state.error?.message && (
                <div
                  className="font-mono text-[0.5625rem] mt-1.5 leading-relaxed break-all px-2 py-1 rounded"
                  style={{
                    color: C.ink4,
                    background: 'var(--surface-2)',
                    border: '1px solid var(--border)',
                  }}
                >
                  {this.state.error.message}
                </div>
              )}
            </div>

            {/* Retry button */}
            <button
              onClick={this.handleRetry}
              className="inline-flex items-center gap-1.5 font-mono text-[0.6875rem] font-medium px-3 py-1.5 rounded-md cursor-pointer transition-colors shrink-0"
              style={{
                background: 'var(--surface-2)',
                color: C.ink1,
                border: '1px solid var(--border)',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'var(--surface-3)'
                e.currentTarget.style.color = C.ink1
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'var(--surface-2)'
                e.currentTarget.style.color = C.ink1
              }}
            >
              <RefreshCw size={11} />
              Retry
            </button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}
