import { DisclosureSummary } from './ui/Chevron'
import React from 'react'

interface State {
  error: Error | null
  componentStack: string | null
}

interface Props {
  children: React.ReactNode
  /** Rendered in place of a failed child instead of the full-screen error: for
   *  small surfaces (a toolbar chip) whose loss should not cover the app. */
  fallback?: React.ReactNode
  /** Clears a caught error when it changes: a boundary around a full-window
   *  screen starts clean when the app moves to another screen or project. */
  resetKey?: string
  /** A way out of the failed screen, so one screen's error never strands the
   *  whole app behind "Try again" re-running the same failing render. */
  leave?: { label: string; onLeave: () => void }
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, componentStack: null }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null, componentStack: null })
    }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary] Render error caught:', error)
    console.error('[ErrorBoundary] Component stack:', info.componentStack)
    this.setState({ componentStack: info.componentStack ?? null })
  }

  render() {
    const { error, componentStack } = this.state
    if (!error) return this.props.children
    if (this.props.fallback !== undefined) return this.props.fallback

    const button: React.CSSProperties = {
      background: 'transparent', border: '1px solid light-dark(#52615c, var(--dark-stroke))', borderRadius: 0,
      color: '#e6e3d8', padding: '8px 14px', fontSize: 13, cursor: 'pointer',
    }
    return (
      <div role="alert" style={{
        position: 'fixed', inset: 0,
        background: 'light-dark(#1b2421, var(--dark-surface-inset))',
        color: '#e6e3d8',
        padding: 40,
        fontFamily: 'system-ui, sans-serif',
        fontSize: 14,
        overflowY: 'auto',
        zIndex: 99999,
      }}>
        <div style={{ maxWidth: 720 }}>
          <div style={{ fontSize: 11, letterSpacing: '0.08em', color: '#9fb3ab', marginBottom: 8, fontFamily: 'monospace' }}>
            SOMETHING WENT WRONG
          </div>
          <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 12 }}>
            This view hit an error and stopped drawing.
          </div>
          <p style={{ lineHeight: 1.55, color: '#c3cbc6', margin: '0 0 20px' }}>
            Your code and your project map are safe - nothing was changed. Try again to redraw it. If this keeps
            happening, reporting it helps get it fixed.
          </p>

          <div style={{ display: 'flex', gap: 8, marginBottom: 28 }}>
            <button
              onClick={() => this.setState({ error: null, componentStack: null })}
              style={{ ...button, background: 'light-dark(#2f5f56, var(--dark-action))', borderColor: 'light-dark(#4f8279, var(--dark-focus))' }}
            >
              Try again
            </button>
            {this.props.leave && (
              <button
                onClick={() => {
                  this.setState({ error: null, componentStack: null })
                  this.props.leave?.onLeave()
                }}
                style={button}
              >
                {this.props.leave.label}
              </button>
            )}
            {window.ambio?.reportBug && (
              <button onClick={() => void window.ambio.reportBug()} style={button}>Report a bug</button>
            )}
            {window.ambio?.copyDiagnostics && (
              <button onClick={() => void window.ambio.copyDiagnostics()} style={button}>Copy diagnostics</button>
            )}
          </div>

          <details style={{ fontFamily: 'monospace', fontSize: 12 }}>
            <DisclosureSummary style={{ cursor: 'pointer', color: '#9fb3ab', marginBottom: 10 }}>Technical details</DisclosureSummary>
            <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: '#f2b8ae', margin: '0 0 16px' }}>
              {error.message}
            </pre>
            {error.stack && (
              <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: '#94a39d', margin: '0 0 16px', fontSize: 11 }}>
                {error.stack}
              </pre>
            )}
            {componentStack && (
              <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: '#94a39d', margin: 0, fontSize: 11 }}>
                {componentStack}
              </pre>
            )}
          </details>
        </div>
      </div>
    )
  }
}
