import React, { Component } from 'react';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('[CivicReflex ErrorBoundary caught exception]:', error, errorInfo);
    this.setState({ errorInfo });
  }

  handleReload = () => {
    window.location.reload();
  };

  handleGoHome = () => {
    window.location.href = '/';
  };

  handleReset = () => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="portal-container" style={{ padding: '3rem 1rem', maxWidth: '750px', margin: '0 auto' }}>
          <div
            style={{
              backgroundColor: '#FFFFFF',
              border: '1px solid #DC2626',
              borderTop: '5px solid #DC2626',
              borderRadius: '2px',
              padding: '2rem',
              boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem' }}>
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '50%',
                  backgroundColor: '#FEE2E2',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#DC2626',
                  fontWeight: 700,
                  fontSize: '1.25rem'
                }}
              >
                !
              </div>
              <h2
                style={{
                  margin: 0,
                  fontFamily: 'var(--font-serif, "Merriweather", serif)',
                  fontSize: '1.35rem',
                  color: 'var(--color-primary-navy, #0B2545)'
                }}
              >
                CivicReflex Portal Notice — Module Recovery
              </h2>
            </div>

            <p style={{ color: '#4B5563', lineHeight: 1.6, fontSize: '0.925rem', marginBottom: '1.25rem' }}>
              An unexpected interface error occurred while rendering this civic service page.
              Your account session and queued data remain secure. You may attempt to recover this view or navigate back to the portal homepage.
            </p>

            {this.state.error && (
              <div
                style={{
                  backgroundColor: '#F9FAFB',
                  border: '1px solid #E5E7EB',
                  borderRadius: '2px',
                  padding: '0.75rem 1rem',
                  fontSize: '0.8rem',
                  fontFamily: 'monospace',
                  color: '#991B1B',
                  marginBottom: '1.5rem',
                  overflowX: 'auto',
                  whiteSpace: 'pre-wrap'
                }}
              >
                <strong>Error:</strong> {this.state.error?.message || String(this.state.error)}
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={this.handleReload}
                style={{
                  backgroundColor: 'var(--color-primary-navy, #0B2545)',
                  color: '#FFFFFF',
                  border: 'none',
                  padding: '0.5rem 1.25rem',
                  fontWeight: 600,
                  borderRadius: '2px',
                  cursor: 'pointer'
                }}
              >
                Reload Portal
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                style={{
                  backgroundColor: '#FFFFFF',
                  color: 'var(--color-primary-navy, #0B2545)',
                  border: '1px solid var(--color-primary-navy, #0B2545)',
                  padding: '0.5rem 1.25rem',
                  fontWeight: 600,
                  borderRadius: '2px',
                  cursor: 'pointer'
                }}
              >
                Return to Homepage
              </button>
              <button
                type="button"
                onClick={this.handleReset}
                style={{
                  backgroundColor: '#F3F4F6',
                  color: '#374151',
                  border: '1px solid #D1D5DB',
                  padding: '0.5rem 1rem',
                  fontWeight: 500,
                  borderRadius: '2px',
                  cursor: 'pointer'
                }}
              >
                Try Again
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
