import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { release as osRelease } from 'node:os';
import { dirname, join } from 'node:path';
import { app, shell } from 'electron';
import type { DesktopDiagnosticsStatus, DiagnosticLogLevel } from './types';
import { detectPackageType } from './updater';

export const DIAGNOSTIC_LOG_FILENAME = 'cafescribble-diagnostics.log';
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

function assertNotSymlinkSync(targetPath: string): void {
  try {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Diagnostic log target is a symbolic link or non-regular file.');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
}

async function assertNotSymlinkAsync(targetPath: string): Promise<void> {
  try {
    const st = await lstat(targetPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Diagnostic log target is a symbolic link or non-regular file.');
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
}

export class DesktopDiagnosticsController {
  private enabled = false;
  private initialized = false;
  private packageType: string | null = null;
  private cachedLogPath: string | null = null;
  private pendingLines: string[] = [];
  private approxLogSizeBytes: number | null = null;
  private flushScheduled = false;
  private writeQueue: Promise<void> = Promise.resolve();

  private resolveLogPath(): string {
    if (this.cachedLogPath === null) {
      this.cachedLogPath = join(app.getPath('logs'), DIAGNOSTIC_LOG_FILENAME);
    }
    return this.cachedLogPath;
  }

  private resolveRotatedLogPath(): string {
    return `${this.resolveLogPath()}.1`;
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
    return this.resolveLogPath();
  }

  async getStatus(): Promise<DesktopDiagnosticsStatus> {
    await this.writeQueue;
    const logPath = this.resolveLogPath();
    let exists = false;
    let sizeBytes = 0;
    try {
      const st = await lstat(logPath);
      if (!st.isSymbolicLink() && st.isFile()) {
        exists = true;
        sizeBytes = st.size;
        this.approxLogSizeBytes = st.size;
      }
    } catch {
      this.approxLogSizeBytes = 0;
    }
    return {
      enabled: this.enabled,
      logPath,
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
      const logPath = this.resolveLogPath();
      let logExists = false;
      try {
        const st = await lstat(logPath);
        logExists = !st.isSymbolicLink() && st.isFile();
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
      const logPath = this.resolveLogPath();
      mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
      assertNotSymlinkSync(logPath);
      this.rotateIfNeededSync();
      assertNotSymlinkSync(logPath);
      appendFileSync(logPath, batch, { encoding: 'utf8', mode: 0o600 });
      this.approxLogSizeBytes = (this.approxLogSizeBytes ?? 0) + Buffer.byteLength(batch, 'utf8');
    } catch {
      // Never crash the app if logs directory is temporarily unwritable
    }
  }

  async clearLog(): Promise<DesktopDiagnosticsStatus> {
    await this.writeQueue;
    const logPath = this.resolveLogPath();
    const rotatedLogPath = this.resolveRotatedLogPath();
    this.pendingLines.length = 0;
    this.approxLogSizeBytes = 0;
    try {
      await unlink(logPath);
    } catch {
      // ignore ENOENT or permission errors
    }
    try {
      await unlink(rotatedLogPath);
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
      const logPath = this.resolveLogPath();
      const st = await lstat(logPath).catch(() => null);
      if (st && !st.isSymbolicLink() && st.isFile()) {
        shell.showItemInFolder(logPath);
        return true;
      }
      const logsDir = dirname(logPath);
      await mkdir(logsDir, { recursive: true, mode: 0o700 }).catch(() => {});
      const err = await shell.openPath(logsDir);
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
    const logPath = this.resolveLogPath();
    return [
      '',
      '========================================================================',
      `CafeScribble Diagnostic Log — ${new Date().toISOString()}`,
      `Reason:   ${reason}`,
      `Version:  ${app.getVersion()} (${this.getPackageType()})`,
      `Platform: ${process.platform} ${process.arch} (OS ${osRelease()})`,
      `Runtime:  Electron ${process.versions.electron ?? 'unknown'} · Chromium ${process.versions.chrome ?? 'unknown'} · Node ${process.versions.node ?? 'unknown'}`,
      `Log File: ${logPath}`,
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
    const logPath = this.resolveLogPath();
    while (this.pendingLines.length > 0) {
      const batch = this.pendingLines.splice(0, this.pendingLines.length).join('');
      try {
        await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
        await assertNotSymlinkAsync(logPath);
        await this.rotateIfNeededAsync();
        await assertNotSymlinkAsync(logPath);
        await appendFile(logPath, batch, { encoding: 'utf8', mode: 0o600 });
        this.approxLogSizeBytes = (this.approxLogSizeBytes ?? 0) + Buffer.byteLength(batch, 'utf8');
      } catch {
        // Never crash the app if logs directory is temporarily unwritable
      }
    }
  }

  private async rotateIfNeededAsync(): Promise<void> {
    try {
      const logPath = this.resolveLogPath();
      const rotatedLogPath = this.resolveRotatedLogPath();
      if (this.approxLogSizeBytes === null) {
        try {
          const st = await stat(logPath);
          this.approxLogSizeBytes = st.size;
        } catch {
          this.approxLogSizeBytes = 0;
          return;
        }
      }
      if (this.approxLogSizeBytes < MAX_LOG_SIZE_BYTES) return;
      // Confirm actual file size on disk before rotating
      const st = await stat(logPath);
      if (st.size < MAX_LOG_SIZE_BYTES) {
        this.approxLogSizeBytes = st.size;
        return;
      }
      await assertNotSymlinkAsync(rotatedLogPath);
      await unlink(rotatedLogPath).catch(() => {});
      await rename(logPath, rotatedLogPath);
      this.approxLogSizeBytes = 0;
    } catch {
      // ignore rotation errors
    }
  }

  private rotateIfNeededSync(): void {
    try {
      const logPath = this.resolveLogPath();
      const rotatedLogPath = this.resolveRotatedLogPath();
      if (this.approxLogSizeBytes !== null && this.approxLogSizeBytes < MAX_LOG_SIZE_BYTES) {
        return;
      }
      const st = statSync(logPath);
      this.approxLogSizeBytes = st.size;
      if (st.size < MAX_LOG_SIZE_BYTES) return;
      assertNotSymlinkSync(rotatedLogPath);
      try {
        unlinkSync(rotatedLogPath);
      } catch {
        // ignore if rotated file does not exist
      }
      renameSync(logPath, rotatedLogPath);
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
      await writeFile(cfgPath, JSON.stringify({ enabled }, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // non-fatal
    }
  }
}
