import {
  appendFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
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
  private packageType: string | null = null;
  private readonly logPath: string;
  private readonly rotatedLogPath: string;
  private pendingLines: string[] = [];
  private approxLogSizeBytes: number | null = null;
  private flushScheduled = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor() {
    this.logPath = join(homedir(), DIAGNOSTIC_LOG_FILENAME);
    this.rotatedLogPath = `${this.logPath}.1`;
  }

  private getConfigPath(): string {
    return join(app.getPath('userData'), 'diagnostics-settings.json');
  }

  private getPackageType(): string {
    if (this.packageType === null) {
      this.packageType = detectPackageType();
    }
    return this.packageType;
  }

  async initialize(packageType?: string): Promise<void> {
    if (packageType) {
      this.packageType = packageType;
    }
    if (this.initialized) return;
    this.initialized = true;
    this.enabled = await this.loadPersistedEnabled();
    if (this.enabled) {
      this.enqueueRawLine(this.buildSessionHeader('App launch (diagnostic logging was previously enabled)'));
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getLogPath(): string {
    return this.logPath;
  }

  async getStatus(): Promise<DesktopDiagnosticsStatus> {
    await this.writeQueue;
    let exists = false;
    let sizeBytes = 0;
    try {
      const st = await stat(this.logPath);
      if (st.isFile()) {
        exists = true;
        sizeBytes = st.size;
        this.approxLogSizeBytes = st.size;
      }
    } catch {
      this.approxLogSizeBytes = 0;
    }
    return {
      enabled: this.enabled,
      logPath: this.logPath,
      exists,
      sizeBytes,
    };
  }

  async setEnabled(nextEnabled: boolean): Promise<DesktopDiagnosticsStatus> {
    const normalized = Boolean(nextEnabled);
    if (this.enabled === normalized) {
      await this.persistEnabled(normalized);
      return this.getStatus();
    }

    if (normalized) {
      this.enabled = true;
      await this.persistEnabled(true);
      this.enqueueRawLine(this.buildSessionHeader('Diagnostic logging enabled in Settings'));
      await this.writeQueue;
    } else {
      let logExists = false;
      try {
        const st = await stat(this.logPath);
        logExists = st.isFile();
      } catch {
        logExists = false;
      }
      if (logExists) {
        this.enqueueRawLine(
          `[${new Date().toISOString()}] [INFO] [diagnostics] Diagnostic logging disabled by user.\n`
        );
      }
      this.enabled = false;
      await this.persistEnabled(false);
      await this.writeQueue;
    }

    return this.getStatus();
  }

  log(level: DiagnosticLogLevel, scope: string, message: string, details?: string): void {
    if (!this.enabled) return;
    this.enqueueRawLine(this.formatLogLine(level, scope, message, details));
  }

  /**
   * Synchronous crash-safe logging for uncaughtException / unhandledRejection handlers.
   * Flushes any queued async lines along with this crash entry immediately to disk.
   */
  logSync(level: DiagnosticLogLevel, scope: string, message: string, details?: string): void {
    if (!this.enabled) return;
    this.pendingLines.push(this.formatLogLine(level, scope, message, details));
    this.flushSync();
  }

  /**
   * Synchronously drains any buffered diagnostic lines to disk.
   * Reserved strictly for crash handlers and `before-quit` so logs are never truncated on exit.
   */
  flushSync(): void {
    if (this.pendingLines.length === 0) return;
    const batch = this.pendingLines.splice(0, this.pendingLines.length).join('');
    try {
      this.rotateIfNeededSync();
      appendFileSync(this.logPath, batch, 'utf8');
      this.approxLogSizeBytes = (this.approxLogSizeBytes ?? 0) + Buffer.byteLength(batch, 'utf8');
    } catch {
      // Never crash the app if home directory is temporarily unwritable
    }
  }

  async clearLog(): Promise<DesktopDiagnosticsStatus> {
    await this.writeQueue;
    this.pendingLines.length = 0;
    this.approxLogSizeBytes = 0;
    try {
      await unlink(this.logPath);
    } catch {
      // ignore ENOENT or permission errors
    }
    try {
      await unlink(this.rotatedLogPath);
    } catch {
      // ignore
    }
    if (this.enabled) {
      this.enqueueRawLine(this.buildSessionHeader('Diagnostic log cleared by user'));
      await this.writeQueue;
    }
    return this.getStatus();
  }

  async revealLogFile(): Promise<boolean> {
    try {
      const st = await stat(this.logPath).catch(() => null);
      if (st?.isFile()) {
        shell.showItemInFolder(this.logPath);
        return true;
      }
      const err = await shell.openPath(homedir());
      return err.length === 0;
    } catch {
      return false;
    }
  }

  private formatLogLine(
    level: DiagnosticLogLevel,
    scope: string,
    message: string,
    details?: string
  ): string {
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
    return line;
  }

  private buildSessionHeader(reason: string): string {
    return [
      '',
      '========================================================================',
      `Tissue Box Diagnostic Log — ${new Date().toISOString()}`,
      `Reason:   ${reason}`,
      `Version:  ${app.getVersion()} (${this.getPackageType()})`,
      `Platform: ${process.platform} ${process.arch} (OS ${osRelease()})`,
      `Runtime:  Electron ${process.versions.electron ?? 'unknown'} · Chromium ${process.versions.chrome ?? 'unknown'} · Node ${process.versions.node ?? 'unknown'}`,
      `Log File: ${this.logPath}`,
      '========================================================================',
      '',
    ].join('\n');
  }

  private enqueueRawLine(text: string): void {
    this.pendingLines.push(text);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    this.writeQueue = this.writeQueue
      .then(() => this.drainQueueAsync())
      .catch(() => {
        // Never allow an unhandled rejection to break the write chain
      });
  }

  private async drainQueueAsync(): Promise<void> {
    this.flushScheduled = false;
    while (this.pendingLines.length > 0) {
      const batch = this.pendingLines.splice(0, this.pendingLines.length).join('');
      try {
        await this.rotateIfNeededAsync();
        await appendFile(this.logPath, batch, 'utf8');
        this.approxLogSizeBytes = (this.approxLogSizeBytes ?? 0) + Buffer.byteLength(batch, 'utf8');
      } catch {
        // Never crash the app if home directory is temporarily unwritable
      }
    }
  }

  private async rotateIfNeededAsync(): Promise<void> {
    try {
      if (this.approxLogSizeBytes === null) {
        try {
          const st = await stat(this.logPath);
          this.approxLogSizeBytes = st.size;
        } catch {
          this.approxLogSizeBytes = 0;
          return;
        }
      }
      if (this.approxLogSizeBytes < MAX_LOG_SIZE_BYTES) return;
      // Confirm actual file size on disk before rotating
      const st = await stat(this.logPath);
      if (st.size < MAX_LOG_SIZE_BYTES) {
        this.approxLogSizeBytes = st.size;
        return;
      }
      await unlink(this.rotatedLogPath).catch(() => {});
      await rename(this.logPath, this.rotatedLogPath);
      this.approxLogSizeBytes = 0;
    } catch {
      // ignore rotation errors
    }
  }

  private rotateIfNeededSync(): void {
    try {
      if (this.approxLogSizeBytes !== null && this.approxLogSizeBytes < MAX_LOG_SIZE_BYTES) {
        return;
      }
      const st = statSync(this.logPath);
      this.approxLogSizeBytes = st.size;
      if (st.size < MAX_LOG_SIZE_BYTES) return;
      try {
        unlinkSync(this.rotatedLogPath);
      } catch {
        // ignore if rotated file does not exist
      }
      renameSync(this.logPath, this.rotatedLogPath);
      this.approxLogSizeBytes = 0;
    } catch {
      // ignore rotation errors (e.g. ENOENT when log doesn't exist yet)
    }
  }

  private async loadPersistedEnabled(): Promise<boolean> {
    try {
      const cfgPath = this.getConfigPath();
      const raw = await readFile(cfgPath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedDiagnosticsConfig;
      return parsed.enabled === true;
    } catch {
      return false;
    }
  }

  private async persistEnabled(enabled: boolean): Promise<void> {
    try {
      const cfgPath = this.getConfigPath();
      await mkdir(dirname(cfgPath), { recursive: true });
      await writeFile(cfgPath, JSON.stringify({ enabled }, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }
}
