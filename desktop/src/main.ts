import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell } from 'electron';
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
const WINDOW_CASCADE_OFFSET = 28;
const COLD_LAUNCH_REUSE_WINDOW_MS = 1200;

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

const openWindows = new Set<BrowserWindow>();
const pendingFilesByWindow = new WeakMap<BrowserWindow, string[]>();
const readyWindows = new WeakSet<BrowserWindow>();
const windowLaunchTime = new WeakMap<BrowserWindow, number>();
const windowHasAssignedFile = new WeakSet<BrowserWindow>();
const startupFilePaths: string[] = [];
let appIsReady = false;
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

function extractSupportedFilesFromArgv(argv: string[], workingDirectory?: string): string[] {
  const results: string[] = [];
  // Skip electron binary (and script path when unpackaged)
  const startIndex = app.isPackaged ? 1 : 2;
  for (let i = startIndex; i < argv.length; i++) {
    let arg = argv[i]?.trim();
    if (!arg || arg.startsWith('-')) continue;
    // Strip surrounding quotes if passed by shell/registry handlers
    if (
      (arg.startsWith('"') && arg.endsWith('"')) ||
      (arg.startsWith("'") && arg.endsWith("'"))
    ) {
      arg = arg.slice(1, -1);
    }
    if (arg.startsWith('file://')) {
      try {
        arg = fileURLToPath(arg);
      } catch {
        continue;
      }
    }
    const ext = extname(arg).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
    const abs = workingDirectory ? resolve(workingDirectory, arg) : resolve(arg);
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
    // Standalone slice avoids sharing Node's internal Buffer slab across IPC structured clone
    const bytes = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    return {
      name: basename(filePath),
      filePath,
      bytes,
    };
  } catch {
    return null;
  }
}

function getAnchorWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed() && openWindows.has(focused)) {
    return focused;
  }
  let latest: BrowserWindow | null = null;
  for (const win of openWindows) {
    if (!win.isDestroyed()) {
      latest = win;
    }
  }
  return latest;
}

function dispatchOrQueueFile(filePath: string): void {
  const ext = extname(filePath).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) return;

  if (!appIsReady) {
    if (!startupFilePaths.includes(filePath)) {
      startupFilePaths.push(filePath);
    }
    return;
  }

  // On cold launch (e.g. macOS open-file arriving right after initial window creation),
  // reuse that single brand-new empty window if it has no assigned/pending files yet.
  if (openWindows.size === 1) {
    const onlyWin = Array.from(openWindows)[0];
    const launchedAt = windowLaunchTime.get(onlyWin) ?? 0;
    const pending = pendingFilesByWindow.get(onlyWin) ?? [];
    if (
      onlyWin &&
      !onlyWin.isDestroyed() &&
      Date.now() - launchedAt <= COLD_LAUNCH_REUSE_WINDOW_MS &&
      !windowHasAssignedFile.has(onlyWin) &&
      pending.length === 0
    ) {
      windowHasAssignedFile.add(onlyWin);
      if (readyWindows.has(onlyWin)) {
        const payload = readOpenFilePayload(filePath);
        if (payload) {
          onlyWin.webContents.send('desktop:open-file', payload);
        }
        if (onlyWin.isMinimized()) onlyWin.restore();
        onlyWin.focus();
      } else {
        pendingFilesByWindow.set(onlyWin, [filePath]);
      }
      return;
    }
  }

  // Otherwise spawn a dedicated new cascaded window for this file so open documents are never replaced.
  const anchor = getAnchorWindow();
  createMainWindow([filePath], anchor);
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

  ipcMain.handle('desktop:consume-pending-files', (event): DesktopOpenFilePayload[] => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return [];
    readyWindows.add(win);
    const queue = pendingFilesByWindow.get(win);
    if (!queue || queue.length === 0) return [];
    const files = queue.splice(0, queue.length);
    const payloads: DesktopOpenFilePayload[] = [];
    for (const filePath of files) {
      const payload = readOpenFilePayload(filePath);
      if (payload) payloads.push(payload);
    }
    return payloads;
  });

  ipcMain.handle('desktop:open-file-dialog', async (event): Promise<DesktopOpenFilePayload[]> => {
    try {
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      const win =
        (senderWin && !senderWin.isDestroyed() ? senderWin : null) ??
        BrowserWindow.getFocusedWindow() ??
        getAnchorWindow();
      const dialogOptions: Electron.OpenDialogOptions = {
        title: 'Open Tissue or PDF',
        properties: ['openFile'],
        filters: [
          { name: 'Tissue Box & PDF Files', extensions: ['pdf', 'wb'] },
          { name: 'PDF Documents', extensions: ['pdf'] },
          { name: 'Tissue Box Documents', extensions: ['wb'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      };
      const result = win
        ? await dialog.showOpenDialog(win, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return [];
      }
      const payloads: DesktopOpenFilePayload[] = [];
      for (const filePath of result.filePaths) {
        const payload = readOpenFilePayload(filePath);
        if (payload) payloads.push(payload);
      }
      return payloads;
    } catch (err) {
      console.error('[desktop] open-file-dialog failed:', err);
      return [];
    }
  });

  ipcMain.handle('desktop:save-file', async (event, req: DesktopSaveFileRequest): Promise<DesktopSaveFileResult> => {
    try {
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      const win =
        (senderWin && !senderWin.isDestroyed() ? senderWin : null) ??
        BrowserWindow.getFocusedWindow() ??
        getAnchorWindow();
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

      const bytes = ArrayBuffer.isView(req.bytes)
        ? new Uint8Array(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength)
        : new Uint8Array(req.bytes);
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
      const bytes = ArrayBuffer.isView(req.bytes)
        ? new Uint8Array(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength)
        : new Uint8Array(req.bytes);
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

function createMainWindow(
  initialFiles: string[] = [],
  cascadeFrom?: BrowserWindow | null
): BrowserWindow {
  const saved = loadWindowState();
  const isDev = Boolean(process.env.TISSUEBOX_DEV_URL);

  let width = saved.width;
  let height = saved.height;
  let x = saved.x;
  let y = saved.y;
  let shouldMaximize = Boolean(saved.isMaximized);

  if (cascadeFrom && !cascadeFrom.isDestroyed()) {
    const baseBounds = cascadeFrom.isMaximized()
      ? cascadeFrom.getNormalBounds()
      : cascadeFrom.getBounds();
    width = Math.max(MIN_WIDTH, baseBounds.width);
    height = Math.max(MIN_HEIGHT, baseBounds.height);
    const workArea = screen.getDisplayMatching(baseBounds).workArea;
    let nextX = baseBounds.x + WINDOW_CASCADE_OFFSET;
    let nextY = baseBounds.y + WINDOW_CASCADE_OFFSET;
    const maxX = workArea.x + Math.max(0, workArea.width - width);
    const maxY = workArea.y + Math.max(0, workArea.height - height);
    if (nextX > maxX) nextX = workArea.x + WINDOW_CASCADE_OFFSET;
    if (nextY > maxY) nextY = workArea.y + WINDOW_CASCADE_OFFSET;
    x = nextX;
    y = nextY;
    shouldMaximize = false;
  }

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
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

  openWindows.add(win);
  windowLaunchTime.set(win, Date.now());
  if (initialFiles.length > 0) {
    pendingFilesByWindow.set(win, [...initialFiles]);
    windowHasAssignedFile.add(win);
  } else {
    pendingFilesByWindow.set(win, []);
  }

  if (shouldMaximize) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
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

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error('[desktop] Renderer failed to load:', {
      errorCode,
      errorDescription,
      validatedURL,
    });
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[desktop] Renderer process gone:', details);
  });

  win.on('close', () => {
    saveWindowState(win);
  });

  win.on('closed', () => {
    openWindows.delete(win);
    readyWindows.delete(win);
    pendingFilesByWindow.delete(win);
    windowLaunchTime.delete(win);
    windowHasAssignedFile.delete(win);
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

app.on('second-instance', (_event, commandLine, workingDirectory) => {
  const incomingFiles = extractSupportedFilesFromArgv(commandLine, workingDirectory);
  if (incomingFiles.length > 0) {
    for (const filePath of incomingFiles) {
      dispatchOrQueueFile(filePath);
    }
    return;
  }
  const existing = getAnchorWindow();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
  } else if (appIsReady) {
    createMainWindow();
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

    appIsReady = true;
    const initialFiles = startupFilePaths.splice(0, startupFilePaths.length);
    if (initialFiles.length === 0) {
      createMainWindow();
    } else {
      let prevWin: BrowserWindow | null = null;
      for (const filePath of initialFiles) {
        prevWin = createMainWindow([filePath], prevWin);
      }
    }
    updaterController.initialize();

    app.on('activate', () => {
      if (openWindows.size === 0) {
        createMainWindow();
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
