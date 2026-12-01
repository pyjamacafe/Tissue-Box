import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, release as osRelease } from 'node:os';
import { dirname, join } from 'node:path';
import { app, shell } from 'electron';
import type { DesktopDiagnosticsStatus, DiagnosticLogLevel } from './types';
import { detectPackageType } from './updater';

export const DIAGNOSTIC_LOG_FILENAME = 'tissue-box-diagnostics.log';
const MAX_LOG_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB rotation ceiling
const MAX_MESSAGE_CHARS = 4096;

interface PersistedDiagnosticsConfig {
  enabled?: boolean;
}

function sanitizeLine(input: string, maxLen = MAX_MESSAGE_CHARS): string {
  const cleaned = input.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen)}… [truncated ${cleaned.length - maxLen} chars]`;
}

export class DesktopDiagnosticsController {
  private enabled = false;
  private initialized = false;
  private readonly logPath: string;
  private readonly rotatedLogPath: string;

  constructor() {
    this.logPath = join(homedir(), DIAGNOSTIC_LOG_FILENAME);
    this.rotatedLogPath = `${this.logPath}.1`;
  }

  private getConfigPath(): string {
    return join(app.getPath('userData'), 'diagnostics-settings.json');
  }

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.enabled = this.loadPersistedEnabled();
    if (this.enabled) {
      this.writeSessionHeader('App launch (diagnostic logging was previously enabled)');
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getLogPath(): string {
    return this.logPath;
  }

  getStatus(): DesktopDiagnosticsStatus {
    let exists = false;
    let sizeBytes = 0;
    try {
      if (existsSync(this.logPath)) {
        const st = statSync(this.logPath);
        if (st.isFile()) {
          exists = true;
          sizeBytes = st.size;
        }
      }
    } catch {
      // ignore stat errors
    }
    return {
      enabled: this.enabled,
      logPath: this.logPath,
      exists,
      sizeBytes,
    };
  }

  setEnabled(nextEnabled: boolean): DesktopDiagnosticsStatus {
    const normalized = Boolean(nextEnabled);
    if (this.enabled === normalized) {
      this.persistEnabled(normalized);
      return this.getStatus();
    }

    if (normalized) {
      this.enabled = true;
      this.persistEnabled(true);
      this.writeSessionHeader('Diagnostic logging enabled in Settings');
    } else {
      if (existsSync(this.logPath)) {
        this.appendRawLine(
          `[${new Date().toISOString()}] [INFO] [diagnostics] Diagnostic logging disabled by user.\n`
        );
      }
      this.enabled = false;
      this.persistEnabled(false);
    }

    return this.getStatus();
  }

  log(level: DiagnosticLogLevel, scope: string, message: string, details?: string): void {
    if (!this.enabled) return;
    const safeScope = (scope || 'app').replace(/[^\w.:/-]/g, '_').slice(0, 64);
    const safeLevel = (level || 'info').toUpperCase();
    const safeMsg = sanitizeLine(String(message ?? ''));
    let line = `[${new Date().toISOString()}] [${safeLevel}] [${safeScope}] ${safeMsg}\n`;
    if (details && details.trim().length > 0) {
      const safeDetails = sanitizeLine(details.trim())
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n');
      line += `${safeDetails}\n`;
    }
    this.appendRawLine(line);
  }

  clearLog(): DesktopDiagnosticsStatus {
    try {
      if (existsSync(this.logPath)) unlinkSync(this.logPath);
    } catch {
      // ignore
    }
    try {
      if (existsSync(this.rotatedLogPath)) unlinkSync(this.rotatedLogPath);
    } catch {
      // ignore
    }
    if (this.enabled) {
      this.writeSessionHeader('Diagnostic log cleared by user');
    }
    return this.getStatus();
  }

  async revealLogFile(): Promise<boolean> {
    try {
      if (existsSync(this.logPath)) {
        shell.showItemInFolder(this.logPath);
        return true;
      }
      const err = await shell.openPath(homedir());
      return err.length === 0;
    } catch {
      return false;
    }
  }

  private writeSessionHeader(reason: string): void {
    const header = [
      '',
      '========================================================================',
      `Tissue Box Diagnostic Log — ${new Date().toISOString()}`,
      `Reason:   ${reason}`,
      `Version:  ${app.getVersion()} (${detectPackageType()})`,
      `Platform: ${process.platform} ${process.arch} (OS ${osRelease()})`,
      `Runtime:  Electron ${process.versions.electron ?? 'unknown'} · Chromium ${process.versions.chrome ?? 'unknown'} · Node ${process.versions.node ?? 'unknown'}`,
      `Log File: ${this.logPath}`,
      '========================================================================',
      '',
    ].join('\n');
    this.appendRawLine(header);
  }

  private appendRawLine(text: string): void {
    try {
      this.rotateIfNeeded();
      appendFileSync(this.logPath, text, 'utf8');
    } catch {
      // Never crash the app if home directory is temporarily unwritable
    }
  }

  private rotateIfNeeded(): void {
    try {
      if (!existsSync(this.logPath)) return;
      const st = statSync(this.logPath);
      if (st.size < MAX_LOG_SIZE_BYTES) return;
      if (existsSync(this.rotatedLogPath)) {
        unlinkSync(this.rotatedLogPath);
      }
      renameSync(this.logPath, this.rotatedLogPath);
    } catch {
      // ignore rotation errors
    }
  }

  private loadPersistedEnabled(): boolean {
    try {
      const cfgPath = this.getConfigPath();
      if (!existsSync(cfgPath)) return false;
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as PersistedDiagnosticsConfig;
      return parsed.enabled === true;
    } catch {
      return false;
    }
  }

  private persistEnabled(enabled: boolean): void {
    try {
      const cfgPath = this.getConfigPath();
      mkdirSync(dirname(cfgPath), { recursive: true });
      writeFileSync(cfgPath, JSON.stringify({ enabled }, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }
}
