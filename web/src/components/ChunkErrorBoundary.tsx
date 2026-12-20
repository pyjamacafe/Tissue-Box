import React from 'react';

interface ChunkErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
  onClose?: () => void;
  inline?: boolean;
  resetKey?: string | number | boolean;
}

interface ChunkErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

function isChunkLoadFailure(error: Error | null): boolean {
  if (!error) return false;
  const msg = `${error.name} ${error.message}`.toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('loading chunk') ||
    msg.includes('loading css chunk') ||
    msg.includes('unable to preload css')
  );
}

export class ChunkErrorBoundary extends React.Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  state: ChunkErrorBoundaryState = {
    hasError: false,
    error: null,
  };

  static getDerivedStateFromError(error: unknown): ChunkErrorBoundaryState {
    return {
      hasError: true,
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[ChunkErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ChunkErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, error: null });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const chunkFailure = isChunkLoadFailure(this.state.error);
    const title = this.props.fallbackTitle ?? 'Unable to load feature';
    const description = chunkFailure
      ? 'This module could not be loaded (you may be offline or a newer version of CafeScribble was deployed). Try again or reload the app.'
      : this.state.error?.message || 'An unexpected error occurred while loading this view.';

    if (this.props.inline) {
      return (
        <div
          role="alert"
          style={{
            padding: '12px 14px',
            borderRadius: 10,
            border: '1px solid var(--glass-border, rgba(128,128,128,0.25))',
            background: 'var(--glass-surface-bg, rgba(128,128,128,0.08))',
            fontSize: 13,
          }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div>
          <div style={{ opacity: 0.8, marginBottom: 10, lineHeight: 1.4 }}>{description}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="secondary-btn" onClick={this.handleRetry}>
              Retry
            </button>
            <button type="button" className="primary-btn" onClick={this.handleReload}>
              Reload App
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        className="modal-overlay"
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={() => this.props.onClose?.()}
      >
        <div
          className="modal-card glass-surface"
          style={{ maxWidth: 420 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="modal-header">
            <h2>{title}</h2>
            {this.props.onClose && (
              <button
                type="button"
                className="modal-close-btn"
                onClick={this.props.onClose}
                aria-label="Close"
              >
                ×
              </button>
            )}
          </div>
          <div className="modal-body">
            <p className="confirm-message" style={{ marginBottom: 16 }}>
              {description}
            </p>
            <div className="modal-actions">
              {this.props.onClose && (
                <button type="button" className="secondary-btn" onClick={this.props.onClose}>
                  Close
                </button>
              )}
              <button type="button" className="secondary-btn" onClick={this.handleRetry}>
                Retry
              </button>
              <button type="button" className="primary-btn" onClick={this.handleReload}>
                Reload App
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
