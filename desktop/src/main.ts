import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell } from 'electron';
import {
  APP_ORIGIN,
  installRendererOfflineFirewall,
  registerAppProtocolHandler,
  registerAppScheme,
} from './protocol';
import type {
  DesktopMeta,
  DesktopOpenFilePayload,
  DesktopSaveFileRequest,
  DesktopSaveFileResult,
  DesktopUpdateSettings,
} from './types';
import { DesktopUpdaterController, detectPackageType } from './updater';

const SUPPORTED_EXTENSIONS = new Set(['.wb', '.pdf']);
const MIN_WIDTH = 800;
const MIN_HEIGHT = 560;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 820;

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

// Must run before app.whenReady()
registerAppScheme();

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let rendererReady = false;
const pendingFilePaths: string[] = [];
const updaterController = new DesktopUpdaterController();

function getWindowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState(): WindowState {
  try {
    const statePath = getWindowStatePath();
    if (existsSync(statePath)) {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<WindowState>;
      return {
        width: Math.max(MIN_WIDTH, Number(parsed.width) || DEFAULT_WIDTH),
        height: Math.max(MIN_HEIGHT, Number(parsed.height) || DEFAULT_HEIGHT),
        x: typeof parsed.x === 'number' ? parsed.x : undefined,
        y: typeof parsed.y === 'number' ? parsed.y : undefined,
        isMaximized: Boolean(parsed.isMaximized),
      };
    }
  } catch {
    // ignore malformed state
  }
  return { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
}

function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const statePath = getWindowStatePath();
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify(
        {
          width: Math.max(MIN_WIDTH, bounds.width),
          height: Math.max(MIN_HEIGHT, bounds.height),
          x: bounds.x,
          y: bounds.y,
          isMaximized,
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // non-fatal
  }
}

function extractSupportedFilesFromArgv(argv: string[]): string[] {
  const results: string[] = [];
  // Skip electron binary (and script path when unpackaged)
  const startIndex = app.isPackaged ? 1 : 2;
  for (let i = startIndex; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    const ext = extname(arg).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
    const abs = resolve(arg);
    try {
      if (existsSync(abs) && statSync(abs).isFile()) {
        results.push(abs);
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return results;
}

function readOpenFilePayload(filePath: string): DesktopOpenFilePayload | null {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return null;
    const buf = readFileSync(filePath);
    return {
      name: basename(filePath),
      filePath,
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    };
  } catch {
    return null;
  }
}

function dispatchOrQueueFile(filePath: string): void {
  const ext = extname(filePath).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) return;

  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
    const payload = readOpenFilePayload(filePath);
    if (payload) {
      mainWindow.webContents.send('desktop:open-file', payload);
    }
    return;
  }

  if (!pendingFilePaths.includes(filePath)) {
    pendingFilePaths.push(filePath);
  }
}

function buildSaveFilters(defaultName: string, mimeType?: string): Electron.FileFilter[] {
  const ext = extname(defaultName).toLowerCase();
  if (ext === '.pdf' || mimeType === 'application/pdf') {
    return [{ name: 'PDF Document', extensions: ['pdf'] }];
  }
  if (ext === '.wb') {
    return [{ name: 'Tissue Box Document', extensions: ['wb'] }];
  }
  if (ext === '.png' || mimeType === 'image/png') {
    return [{ name: 'PNG Image', extensions: ['png'] }];
  }
  if (ext === '.jpg' || ext === '.jpeg' || mimeType === 'image/jpeg') {
    return [{ name: 'JPEG Image', extensions: ['jpg', 'jpeg'] }];
  }
  if (ext === '.json' || mimeType === 'application/json') {
    return [{ name: 'JSON File', extensions: ['json'] }];
  }
  return [{ name: 'All Files', extensions: ['*'] }];
}

function resolveAppIcon(): Electron.NativeImage | undefined {
  const candidates = [
    join(__dirname, '..', 'build', 'icon.png'),
    join(__dirname, '..', 'web-dist', 'icons', 'icon-512.png'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) return img;
    }
  }
  return undefined;
}

function registerIpcHandlers(): void {
  ipcMain.on('desktop:get-meta', (event) => {
    const meta: DesktopMeta = {
      isDesktop: true,
      platform: process.platform,
      arch: process.arch,
      version: app.getVersion(),
      packageType: detectPackageType(),
    };
    event.returnValue = meta;
  });

  ipcMain.handle('desktop:consume-pending-files', (): DesktopOpenFilePayload[] => {
    rendererReady = true;
    const files = pendingFilePaths.splice(0, pendingFilePaths.length);
    const payloads: DesktopOpenFilePayload[] = [];
    for (const filePath of files) {
      const payload = readOpenFilePayload(filePath);
      if (payload) payloads.push(payload);
    }
    return payloads;
  });

  ipcMain.handle('desktop:save-file', async (_event, req: DesktopSaveFileRequest): Promise<DesktopSaveFileResult> => {
    try {
      const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
      const dialogOptions: Electron.SaveDialogOptions = {
        defaultPath: req.defaultName || 'Tissue',
        filters: buildSaveFilters(req.defaultName || '', req.mimeType),
      };
      const result = win
        ? await dialog.showSaveDialog(win, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions);

      if (result.canceled || !result.filePath) {
        return { saved: false, canceled: true };
      }

      const bytes = req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array(req.bytes);
      writeFileSync(result.filePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return { saved: true, filePath: result.filePath };
    } catch (err) {
      return {
        saved: false,
        error: err instanceof Error ? err.message : 'Failed to save file.',
      };
    }
  });

  ipcMain.handle(
    'desktop:print-pdf',
    async (_event, req: { bytes: Uint8Array; title?: string }): Promise<boolean> => {
      const bytes = req.bytes instanceof Uint8Array ? req.bytes : new Uint8Array(req.bytes);
      if (bytes.byteLength === 0) return false;

      const tmpName = `tissue-box-print-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`;
      const tmpPath = join(app.getPath('temp'), tmpName);
      writeFileSync(tmpPath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Tissue Box',
        webPreferences: {
          plugins: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      const cleanup = () => {
        if (!printWin.isDestroyed()) {
          printWin.destroy();
        }
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      };

      try {
        await printWin.loadFile(tmpPath);
        // Brief pause so Chromium's PDF plugin initializes before opening the print dialog
        await new Promise((r) => setTimeout(r, 350));
        return await new Promise<boolean>((resolvePrint) => {
          printWin.webContents.print(
            { silent: false, printBackground: true },
            (success, failureReason) => {
              cleanup();
              if (!success && failureReason && failureReason !== 'cancelled') {
                resolvePrint(false);
              } else {
                resolvePrint(true);
              }
            }
          );
        });
      } catch {
        cleanup();
        return false;
      }
    }
  );

  ipcMain.handle('desktop:open-external', async (_event, rawUrl: string): Promise<void> => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        await shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore invalid URLs
    }
  });

  ipcMain.handle('desktop:get-update-status', () => updaterController.getStatus());
  ipcMain.handle('desktop:get-update-settings', () => updaterController.getSettings());
  ipcMain.handle('desktop:set-update-settings', (_event, patch: Partial<DesktopUpdateSettings>) =>
    updaterController.setSettings(patch)
  );
  ipcMain.handle('desktop:check-for-updates', () => updaterController.checkForUpdates(false));
  ipcMain.handle('desktop:download-update', () => updaterController.downloadUpdate());
  ipcMain.handle('desktop:quit-and-install-update', () => {
    updaterController.quitAndInstall();
  });
}

function createMainWindow(): BrowserWindow {
  const saved = loadWindowState();
  const isDev = Boolean(process.env.TISSUEBOX_DEV_URL);

  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'Tissue Box',
    icon: resolveAppIcon(),
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      devTools: isDev || process.env.TISSUEBOX_DEVTOOLS === '1',
    },
  });

  if (saved.isMaximized) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    win.show();
  });

  // Never allow popups or external navigation inside the app window; open https links in OS browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.TISSUEBOX_DEV_URL;
    if (url.startsWith(`${APP_ORIGIN}/`) || url === APP_ORIGIN) return;
    if (devUrl && url.startsWith(devUrl)) return;
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
  });

  win.on('close', () => {
    saveWindowState(win);
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
      rendererReady = false;
    }
  });

  if (process.env.TISSUEBOX_DEV_URL) {
    void win.loadURL(process.env.TISSUEBOX_DEV_URL);
  } else {
    void win.loadURL(`${APP_ORIGIN}/index.html`);
  }

  return win;
}

for (const filePath of extractSupportedFilesFromArgv(process.argv)) {
  dispatchOrQueueFile(filePath);
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  dispatchOrQueueFile(filePath);
});

app.on('second-instance', (_event, commandLine) => {
  for (const filePath of extractSupportedFilesFromArgv(commandLine)) {
    dispatchOrQueueFile(filePath);
  }
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    const isDev = Boolean(process.env.TISSUEBOX_DEV_URL);
    const webDistDir = resolve(__dirname, '..', 'web-dist');

    // Keep Windows & Linux clean without a menu bar hijacking canvas shortcuts (Ctrl+Z/C/V/O/N/S)
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
    }

    registerAppProtocolHandler(webDistDir);
    installRendererOfflineFirewall(isDev);
    registerIpcHandlers();

    mainWindow = createMainWindow();
    updaterController.initialize();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    updaterController.dispose();
  });
}
