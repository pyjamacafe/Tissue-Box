import {
  formatDesktopPlatformLabel,
  getDesktopBridge,
  type DiagnosticLogLevel,
} from './desktopBridge';

export const GITHUB_ISSUES_NEW_URL = 'https://github.com/pyjamacafe/Tissue-Box/issues/new';
export const DIAGNOSTIC_LOG_FILENAME = 'tissue-box-diagnostics.log';
const MAX_WEB_BUFFER_ENTRIES = 2000;
const MAX_LINE_CHARS = 4096;

function safeAppVersion(): string {
  try {
    return typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : 'unknown';
  } catch {
    return 'unknown';
  }
}

function truncateText(text: string, maxLen = MAX_LINE_CHARS): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen)}… [truncated ${normalized.length - maxLen} chars]`;
}

function formatUnknownArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) {
    return arg.stack || `${arg.name}: ${arg.message}`;
  }
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

/**
 * Builds a GitHub "New Issue" URL pre-populated with safe, non-private environment metadata
 * (app version, platform, and a reminder that optional diagnostic logs live in the user's home directory).
 */
export function buildGitHubIssueUrl(): string {
  const desktop = getDesktopBridge();
  const version = desktop?.version || safeAppVersion();
  const platformLine = desktop
    ? `Desktop (${formatDesktopPlatformLabel(desktop)}, ${desktop.packageType})`
    : typeof navigator !== 'undefined'
      ? `Web / PWA (${navigator.userAgent})`
      : 'Web / PWA';

  const body = [
    '### Describe the issue',
    '<!-- What happened, and what did you expect to happen? -->',
    '',
    '### Steps to reproduce',
    '1. ',
    '2. ',
    '',
    '### Environment',
    `- **Tissue Box Version:** v${version}`,
    `- **Platform:** ${platformLine}`,
    '',
    '### Diagnostic logs (optional)',
    '<!-- If the app is misbehaving, enable "Diagnostic Logs" in Settings, reproduce the issue, and attach `~/tissue-box-diagnostics.log` here. -->',
  ].join('\n');

  const params = new URLSearchParams({ body });
  return `${GITHUB_ISSUES_NEW_URL}?${params.toString()}`;
}

class DiagnosticsLogger {
  private enabled = false;
  private hooksInstalled = false;
  private buffer: string[] = [];

  isEnabled(): boolean {
    return this.enabled;
  }

  getBufferedLineCount(): number {
    return this.buffer.length;
  }

  setEnabled(next: boolean, syncDesktop = true): void {
    const normalized = Boolean(next);
    const wasEnabled = this.enabled;
    this.enabled = normalized;

    const desktop = getDesktopBridge();
    if (syncDesktop && desktop && typeof desktop.setDiagnosticsEnabled === 'function') {
      void desktop.setDiagnosticsEnabled(normalized).catch(() => {});
    }

    if (normalized && !wasEnabled && !desktop) {
      this.appendWebHeader('Diagnostic logging enabled in Settings');
    } else if (!normalized && wasEnabled && !desktop && this.buffer.length > 0) {
      this.pushWebLine(
        `[${new Date().toISOString()}] [INFO] [diagnostics] Diagnostic logging disabled by user.`
      );
    }
  }

  log(level: DiagnosticLogLevel, scope: string, message: string, details?: string): void {
    if (!this.enabled) return;

    const safeScope = (scope || 'app').replace(/[^\w.:/-]/g, '_').slice(0, 64);
    const safeMessage = truncateText(String(message ?? ''));
    const safeDetails = details && details.trim().length > 0 ? truncateText(details.trim()) : undefined;

    const desktop = getDesktopBridge();
    if (desktop && typeof desktop.writeDiagnosticLog === 'function') {
      try {
        desktop.writeDiagnosticLog({
          level,
          scope: safeScope,
          message: safeMessage,
          ...(safeDetails ? { details: safeDetails } : {}),
        });
      } catch {
        // Never disrupt app flow on IPC failure
      }
      return;
    }

    let line = `[${new Date().toISOString()}] [${level.toUpperCase()}] [${safeScope}] ${safeMessage}`;
    if (safeDetails) {
      line += `\n${safeDetails
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n')}`;
    }
    this.pushWebLine(line);
  }

  getBufferedLogsText(): string {
    return this.buffer.join('\n') + (this.buffer.length > 0 ? '\n' : '');
  }

  clearBufferedLogs(): void {
    this.buffer = [];
    if (this.enabled && !getDesktopBridge()) {
      this.appendWebHeader('Diagnostic log cleared by user');
    }
  }

  downloadBufferedLogs(): void {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    if (this.buffer.length === 0) {
      this.appendWebHeader('Manual diagnostic log snapshot');
    }
    const blob = new Blob([this.getBufferedLogsText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = DIAGNOSTIC_LOG_FILENAME;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  installGlobalErrorHooks(): void {
    if (this.hooksInstalled || typeof window === 'undefined') return;
    this.hooksInstalled = true;

    window.addEventListener('error', (event) => {
      if (!this.enabled) return;
      const err = event.error instanceof Error ? event.error : null;
      const loc = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined;
      const details = [loc, err?.stack].filter(Boolean).join('\n') || undefined;
      this.log('error', 'window:error', event.message || err?.message || 'Uncaught error', details);
    });

    window.addEventListener('unhandledrejection', (event) => {
      if (!this.enabled) return;
      const reason = event.reason;
      const err = reason instanceof Error ? reason : null;
      this.log(
        'error',
        'window:unhandledrejection',
        err ? `${err.name}: ${err.message}` : formatUnknownArg(reason),
        err?.stack
      );
    });

    const origError = console.error.bind(console);
    const origWarn = console.warn.bind(console);

    console.error = (...args: unknown[]) => {
      origError(...args);
      if (this.enabled) {
        this.log('error', 'console:error', args.map(formatUnknownArg).join(' '));
      }
    };

    console.warn = (...args: unknown[]) => {
      origWarn(...args);
      if (this.enabled) {
        this.log('warn', 'console:warn', args.map(formatUnknownArg).join(' '));
      }
    };

    // Sync initial toggle state from Desktop main process if running in Electron
    const desktop = getDesktopBridge();
    if (desktop && typeof desktop.getDiagnosticsStatus === 'function') {
      void desktop
        .getDiagnosticsStatus()
        .then((status) => {
          if (status && typeof status.enabled === 'boolean') {
            this.enabled = status.enabled;
          }
        })
        .catch(() => {});
    }
  }

  private appendWebHeader(reason: string): void {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
    const header = [
      '========================================================================',
      `Tissue Box Diagnostic Log — ${new Date().toISOString()}`,
      `Reason:   ${reason}`,
      `Version:  v${safeAppVersion()} (Web / PWA)`,
      `Agent:    ${ua}`,
      '========================================================================',
    ].join('\n');
    this.pushWebLine(header);
  }

  private pushWebLine(line: string): void {
    this.buffer.push(line);
    if (this.buffer.length > MAX_WEB_BUFFER_ENTRIES) {
      this.buffer.splice(0, this.buffer.length - MAX_WEB_BUFFER_ENTRIES);
    }
  }
}

export const diagnosticsLogger = new DiagnosticsLogger();
