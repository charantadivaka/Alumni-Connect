import React from 'react';
import { captureFrontendException } from '../../utils/telemetry';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[ErrorBoundary]', error, errorInfo);
    captureFrontendException(error, { componentStack: errorInfo?.componentStack });
  }

  handleReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    this.setState({ hasError: false, error: null });
    window.location.assign('/');
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            background: 'var(--clr-bg, #0f172a)',
            color: 'var(--clr-text, #f8fafc)',
          }}
        >
          <div
            style={{
              maxWidth: '460px',
              width: '100%',
              background: 'var(--clr-surface, #1e293b)',
              border: '1px solid rgba(148, 163, 184, 0.2)',
              borderRadius: '14px',
              padding: '32px 28px',
              textAlign: 'center',
              boxShadow: '0 20px 45px rgba(0, 0, 0, 0.35)',
            }}
          >
            <div style={{ fontSize: '2.25rem', marginBottom: '12px' }} aria-hidden="true">
              ⚠️
            </div>
            <h1 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: '10px' }}>
              Something went wrong
            </h1>
            <p
              style={{
                fontSize: '0.95rem',
                color: 'var(--clr-muted, #94a3b8)',
                marginBottom: '20px',
                lineHeight: 1.5,
              }}
            >
              An unexpected error occurred. Try reloading the page or returning to the home page.
            </p>
            {import.meta.env.DEV && this.state.error?.message && (
              <pre
                style={{
                  fontSize: '0.8rem',
                  textAlign: 'left',
                  background: 'rgba(15, 23, 42, 0.6)',
                  color: '#fca5a5',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  overflowX: 'auto',
                  marginBottom: '20px',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {this.state.error.message}
              </pre>
            )}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={this.handleReload}
                style={{
                  background: 'var(--grad-primary, linear-gradient(135deg, #6366f1, #8b5cf6))',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '8px',
                  padding: '10px 18px',
                  fontSize: '0.92rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Reload Page
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                style={{
                  background: 'transparent',
                  color: 'var(--clr-text, #f8fafc)',
                  border: '1px solid rgba(148, 163, 184, 0.35)',
                  borderRadius: '8px',
                  padding: '10px 18px',
                  fontSize: '0.92rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Go Home
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
