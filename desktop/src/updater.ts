import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import {
  AppImageUpdater,
  AppUpdater,
  autoUpdater,
  DebUpdater,
} from 'electron-updater';
import type { DesktopUpdateSettings, DesktopUpdateStatus } from './types';

const UPDATER_SESSION_PARTITION = 'electron-updater';
const INITIAL_CHECK_DELAY_MS = 8_000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

const ALLOWED_UPDATER_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

const DEFAULT_SETTINGS: DesktopUpdateSettings = {
  autoCheck: true,
  autoDownload: true,
};

function isAllowedUpdaterHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_UPDATER_HOSTS.has(host)) return true;
    return host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

export function detectPackageType(): string {
  if (!app.isPackaged) return 'dev';
  if (process.platform === 'win32') return 'nsis';
  if (process.platform === 'darwin') return 'dmg';
  if (process.env.APPIMAGE) return 'AppImage';
  try {
    const markerPath = join(process.resourcesPath, 'package-type');
    if (existsSync(markerPath)) {
      const value = readFileSync(markerPath, 'utf8').trim();
      if (value) return value;
    }
  } catch {
    // ignore
  }
  return 'linux';
}

export class DesktopUpdaterController {
  private readonly settingsPath: string;
  private settings: DesktopUpdateSettings;
  private status: DesktopUpdateStatus;
  private updater: AppUpdater | null = null;
  private initialTimer: NodeJS.Timeout | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private checkInFlight = false;
  private lastCheckUserInitiated = false;

  constructor() {
    this.settingsPath = join(app.getPath('userData'), 'desktop-update-settings.json');
    this.settings = this.loadSettings();
    this.status = app.isPackaged
      ? { state: 'idle' }
      : { state: 'unsupported', message: 'Automatic updates are available in packaged releases.' };
  }

  private loadSettings(): DesktopUpdateSettings {
    try {
      if (existsSync(this.settingsPath)) {
        const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8')) as Partial<DesktopUpdateSettings>;
        return {
          autoCheck: typeof parsed.autoCheck === 'boolean' ? parsed.autoCheck : DEFAULT_SETTINGS.autoCheck,
          autoDownload:
            typeof parsed.autoDownload === 'boolean' ? parsed.autoDownload : DEFAULT_SETTINGS.autoDownload,
        };
      }
    } catch {
      // fall back to defaults
    }
    return { ...DEFAULT_SETTINGS };
  }

  private saveSettings(): void {
    try {
      mkdirSync(dirname(this.settingsPath), { recursive: true });
      writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  private setStatus(next: DesktopUpdateStatus): void {
    this.status = next;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('desktop:update-status', next);
      }
    }
  }

  public getStatus(): DesktopUpdateStatus {
    return this.status;
  }

  public getSettings(): DesktopUpdateSettings {
    return { ...this.settings };
  }

  public setSettings(patch: Partial<DesktopUpdateSettings>): DesktopUpdateSettings {
    this.settings = {
      ...this.settings,
      ...(typeof patch.autoCheck === 'boolean' ? { autoCheck: patch.autoCheck } : {}),
      ...(typeof patch.autoDownload === 'boolean' ? { autoDownload: patch.autoDownload } : {}),
    };
    this.saveSettings();
    if (this.updater) {
      this.updater.autoDownload = this.settings.autoDownload;
    }
    this.rescheduleTimers();
    return this.getSettings();
  }

  private installUpdaterSessionAllowlist(): void {
    const updaterSession = session.fromPartition(UPDATER_SESSION_PARTITION, { cache: false });
    updaterSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isAllowedUpdaterHost(details.url) });
    });
  }

  private resolveUpdater(): AppUpdater {
    if (process.platform === 'linux') {
      if (process.env.APPIMAGE) {
        return new AppImageUpdater();
      }
      if (detectPackageType() === 'deb') {
        return new DebUpdater();
      }
    }
    return autoUpdater;
  }

  public initialize(): void {
    if (!app.isPackaged) {
      return;
    }

    this.installUpdaterSessionAllowlist();

    const updater = this.resolveUpdater();
    updater.autoDownload = this.settings.autoDownload;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    updater.disableWebInstaller = true;

    updater.on('checking-for-update', () => {
      this.setStatus({ state: 'checking', message: 'Checking GitHub Releases for updates…' });
    });

    updater.on('update-available', (info) => {
      this.setStatus({
        state: 'available',
        version: info.version,
        releaseDate: info.releaseDate,
        message: this.settings.autoDownload
          ? `Version ${info.version} found — downloading in background…`
          : `Version ${info.version} is available.`,
      });
    });

    updater.on('update-not-available', (info) => {
      this.setStatus({
        state: 'not-available',
        version: info.version,
        message: `You are up to date (v${app.getVersion()}).`,
      });
    });

    updater.on('download-progress', (progress) => {
      this.setStatus({
        state: 'downloading',
        version: this.status.version,
        percent: Math.round(progress.percent),
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
        message: `Downloading update… ${Math.round(progress.percent)}%`,
      });
    });

    updater.on('update-downloaded', (info) => {
      this.setStatus({
        state: 'downloaded',
        version: info.version,
        releaseDate: info.releaseDate,
        percent: 100,
        message: `CafeScribble v${info.version} is ready to install.`,
      });
    });

    updater.on('error', (err) => {
      if (!this.lastCheckUserInitiated) {
        this.setStatus({ state: 'idle' });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus({
        state: 'error',
        message: msg || 'Update check failed.',
      });
    });

    this.updater = updater;
    this.rescheduleTimers();
  }

  private clearTimers(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  private rescheduleTimers(): void {
    this.clearTimers();
    if (!this.updater || !this.settings.autoCheck) {
      return;
    }

    this.initialTimer = setTimeout(() => {
      this.initialTimer = null;
      void this.checkForUpdates(true);
    }, INITIAL_CHECK_DELAY_MS);

    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates(true);
    }, PERIODIC_CHECK_INTERVAL_MS);
  }

  public async checkForUpdates(silentOnOffline = false): Promise<void> {
    if (!this.updater) {
      this.setStatus({
        state: 'unsupported',
        message: 'Automatic updates are available in packaged releases.',
      });
      return;
    }
    if (this.checkInFlight) return;

    this.checkInFlight = true;
    this.lastCheckUserInitiated = !silentOnOffline;
    try {
      this.updater.autoDownload = this.settings.autoDownload;
      await this.updater.checkForUpdates();
    } catch (err) {
      if (!this.lastCheckUserInitiated) {
        // Stay quietly idle if user is offline during background check
        this.setStatus({ state: 'idle' });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        this.setStatus({ state: 'error', message: msg || 'Could not check for updates.' });
      }
    } finally {
      this.checkInFlight = false;
    }
  }

  public async downloadUpdate(): Promise<void> {
    if (!this.updater) return;
    this.lastCheckUserInitiated = true;
    try {
      await this.updater.downloadUpdate();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus({ state: 'error', message: msg || 'Could not download update.' });
    }
  }

  public quitAndInstall(): void {
    if (!this.updater) return;
    // isSilent = true (NSIS /S silent upgrade on Windows), isForceRunAfter = true (relaunch after install)
    this.updater.quitAndInstall(true, true);
  }

  public dispose(): void {
    this.clearTimers();
  }
}
