import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, shell } from 'electron';
import {
  APP_ORIGIN,
  installRendererOfflineFirewall,
  registerAppProtocolHandler,
  registerAppScheme,
} from './protocol';
import type {
  DesktopDiagnosticLogEntry,
  DesktopDictionaryLookupResponse,
  DesktopMarkdownChangedPayload,
  DesktopMarkdownWriteResult,
  DesktopMeta,
  DesktopOpenFilePayload,
  DesktopSaveFileRequest,
  DesktopSaveFileResult,
  DesktopUpdateSettings,
} from './types';
import { DesktopDiagnosticsController } from './diagnostics';
import { DesktopUpdaterController, detectPackageType } from './updater';
import {
  discoverDesktopPKCS11Drivers,
  listDesktopPKCS11Identities,
  listWindowsCertStoreIdentities,
  requestRFC3161TimestampMain,
  signWithDesktopPKCS11,
  signWithWindowsCertStore,
  verifyCertificateChainWithOS,
} from './dscBridge';
import type {
  DesktopPKCS11SignRequest,
  DesktopTSARequest,
  DesktopWindowsSignRequest,
} from './types';

const SUPPORTED_EXTENSIONS = new Set(['.wb', '.pdf', '.md', '.markdown']);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown']);
const LOCAL_ASSET_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};
const MAX_LOCAL_ASSET_BYTES = 20 * 1024 * 1024;
const SELF_WRITE_SUPPRESS_MS = 2000;

interface MarkdownWatchEntry {
  filePath: string;
  watcher: FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval>;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  lastMtimeMs: number;
  lastSize: number;
  lastContent: string;
}

const markdownWatchersByWindow = new WeakMap<BrowserWindow, Map<string, MarkdownWatchEntry>>();
const recentSelfWrites = new Map<string, { content: string; at: number }>();

function disposeMarkdownWatchEntry(entry: MarkdownWatchEntry): void {
  if (entry.debounceTimer !== null) {
    clearTimeout(entry.debounceTimer);
    entry.debounceTimer = null;
  }
  clearInterval(entry.pollTimer);
  try {
    entry.watcher?.close();
  } catch {
    // ignore watcher close errors
  }
  entry.watcher = null;
}

function unwatchMarkdownForWindow(win: BrowserWindow, filePath?: string): void {
  const map = markdownWatchersByWindow.get(win);
  if (!map) return;
  if (filePath) {
    const abs = resolve(filePath);
    const entry = map.get(abs);
    if (entry) {
      disposeMarkdownWatchEntry(entry);
      map.delete(abs);
    }
    return;
  }
  for (const entry of map.values()) {
    disposeMarkdownWatchEntry(entry);
  }
  map.clear();
}

function startWatchingMarkdownForWindow(win: BrowserWindow, rawPath: string): boolean {
  const absPath = resolve(rawPath);
  const ext = extname(absPath).toLowerCase();
  if (!MARKDOWN_EXTENSIONS.has(ext)) return false;

  let map = markdownWatchersByWindow.get(win);
  if (!map) {
    map = new Map();
    markdownWatchersByWindow.set(win, map);
  }
  if (map.has(absPath)) {
    return true;
  }

  let initialMtime = 0;
  let initialSize = 0;
  let initialContent = '';
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return false;
    initialMtime = st.mtimeMs;
    initialSize = st.size;
    initialContent = readFileSync(absPath, 'utf8');
  } catch {
    return false;
  }

  const checkDiskChange = () => {
    if (win.isDestroyed()) {
      unwatchMarkdownForWindow(win, absPath);
      return;
    }
    try {
      if (!existsSync(absPath)) return;
      const st = statSync(absPath);
      if (!st.isFile()) return;
      if (st.mtimeMs === entry.lastMtimeMs && st.size === entry.lastSize) {
        return;
      }
      const nextContent = readFileSync(absPath, 'utf8');
      entry.lastMtimeMs = st.mtimeMs;
      entry.lastSize = st.size;

      const selfWrite = recentSelfWrites.get(absPath);
      if (selfWrite && Date.now() - selfWrite.at < SELF_WRITE_SUPPRESS_MS && selfWrite.content === nextContent) {
        entry.lastContent = nextContent;
        return;
      }
      if (nextContent === entry.lastContent) {
        return;
      }
      entry.lastContent = nextContent;
      const payload: DesktopMarkdownChangedPayload = {
        filePath: rawPath,
        content: nextContent,
        mtimeMs: st.mtimeMs,
      };
      win.webContents.send('desktop:markdown-file-changed', payload);
    } catch {
      // Transient atomic-save window (file temporarily absent during rename)
    }
  };

  const scheduleCheck = () => {
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      checkDiskChange();
    }, 180);
  };

  const targetName = basename(absPath);
  const parentDir = dirname(absPath);
  let watcher: FSWatcher | null = null;
  try {
    // Watch parent directory so atomic editors (VSCode, vim, Sublime) that replace files via rename keep triggering!
    watcher = watch(parentDir, (_eventType, changedName) => {
      if (!changedName || changedName === targetName) {
        scheduleCheck();
      }
    });
    watcher.on('error', () => {
      // Polling fallback stays active
    });
  } catch {
    watcher = null;
  }

  const pollTimer = setInterval(checkDiskChange, 1500);
  const entry: MarkdownWatchEntry = {
    filePath: absPath,
    watcher,
    pollTimer,
    debounceTimer: null,
    lastMtimeMs: initialMtime,
    lastSize: initialSize,
    lastContent: initialContent,
  };
  map.set(absPath, entry);
  return true;
}
const MIN_WIDTH = 520;
const MIN_HEIGHT = 480;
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
const dedicatedBoardWindows = new Map<string, BrowserWindow>();
const pendingFilesByWindow = new WeakMap<BrowserWindow, string[]>();
const readyWindows = new WeakSet<BrowserWindow>();
const windowLaunchTime = new WeakMap<BrowserWindow, number>();
const windowHasAssignedFile = new WeakSet<BrowserWindow>();
const standaloneExternalWindows = new WeakSet<BrowserWindow>();
const startupFilePaths: string[] = [];
let appIsReady = false;
const diagnosticsController = new DesktopDiagnosticsController();
const updaterController = new DesktopUpdaterController();

process.on('uncaughtException', (err) => {
  diagnosticsController.log(
    'error',
    'main:uncaughtException',
    err.message || String(err),
    err.stack
  );
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : null;
  diagnosticsController.log(
    'error',
    'main:unhandledRejection',
    err ? err.message : String(reason),
    err?.stack
  );
});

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

function readOpenFilePayload(
  filePath: string,
  isExternalLaunch = false
): DesktopOpenFilePayload | null {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return null;
    const buf = readFileSync(filePath);
    // Standalone slice avoids sharing Node's internal Buffer slab across IPC structured clone
    const bytes = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    return {
      name: basename(filePath),
      filePath,
      bytes,
      ...(isExternalLaunch ? { isExternalLaunch: true } : {}),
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
      standaloneExternalWindows.add(onlyWin);
      if (readyWindows.has(onlyWin)) {
        const payload = readOpenFilePayload(filePath, true);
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
  if (ext === '.md' || ext === '.markdown' || mimeType === 'text/markdown') {
    return [{ name: 'Markdown Document', extensions: ['md', 'markdown'] }];
  }
  if (ext === '.html' || ext === '.htm' || mimeType === 'text/html') {
    return [{ name: 'HTML Document', extensions: ['html', 'htm'] }];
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
    const isExternal = standaloneExternalWindows.has(win);
    const payloads: DesktopOpenFilePayload[] = [];
    for (const filePath of files) {
      const payload = readOpenFilePayload(filePath, isExternal);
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
        title: 'Open Tissue, PDF, or Markdown',
        properties: ['openFile'],
        filters: [
          { name: 'Tissue Box, PDF & Markdown Files', extensions: ['pdf', 'wb', 'md', 'markdown'] },
          { name: 'Markdown Documents', extensions: ['md', 'markdown'] },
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
        if (payload) {
          payloads.push(payload);
          diagnosticsController.log(
            'info',
            'main:open-dialog',
            `Opened ${extname(filePath).toLowerCase() || 'file'} (${payload.bytes.byteLength} bytes)`
          );
        } else {
          diagnosticsController.log('warn', 'main:open-dialog', `Failed to read selected file`);
        }
      }
      return payloads;
    } catch (err) {
      console.error('[desktop] open-file-dialog failed:', err);
      diagnosticsController.log(
        'error',
        'main:open-dialog',
        err instanceof Error ? err.message : String(err),
        err instanceof Error ? err.stack : undefined
      );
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
      diagnosticsController.log(
        'error',
        'main:save-file',
        err instanceof Error ? err.message : String(err),
        err instanceof Error ? err.stack : undefined
      );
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

  ipcMain.handle('desktop:open-board-window', (event, rawBoardId: string): boolean => {
    if (typeof rawBoardId !== 'string') return false;
    const boardId = rawBoardId.trim();
    if (!boardId || boardId.length > 128) return false;
    const existing = dedicatedBoardWindows.get(boardId);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return true;
    }
    const senderWin = BrowserWindow.fromWebContents(event.sender) ?? getAnchorWindow();
    createMainWindow([], senderWin, { boardId, dedicated: true });
    return true;
  });

  ipcMain.handle('desktop:close-current-window', (event): boolean => {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (!senderWin || senderWin.isDestroyed()) return false;
    const isExternal = standaloneExternalWindows.has(senderWin);
    if (!isExternal && openWindows.size <= 1) return false;
    senderWin.close();
    return true;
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

  ipcMain.handle('desktop:get-diagnostics-status', () => diagnosticsController.getStatus());
  ipcMain.handle('desktop:set-diagnostics-enabled', (_event, enabled: boolean) =>
    diagnosticsController.setEnabled(Boolean(enabled))
  );
  ipcMain.on('desktop:write-diagnostic-log', (_event, entry: DesktopDiagnosticLogEntry) => {
    if (!entry || typeof entry !== 'object') return;
    const level =
      entry.level === 'error' || entry.level === 'warn' || entry.level === 'info'
        ? entry.level
        : 'info';
    diagnosticsController.log(level, entry.scope || 'renderer', entry.message || '', entry.details);
  });
  ipcMain.handle('desktop:clear-diagnostic-log', () => diagnosticsController.clearLog());
  ipcMain.handle('desktop:reveal-diagnostic-log', () => diagnosticsController.revealLogFile());

  // Digital Signature & DSC USB Token IPC Handlers
  ipcMain.handle('desktop:dsc-discover-drivers', (_event, customPath?: string) =>
    discoverDesktopPKCS11Drivers(customPath)
  );
  ipcMain.handle('desktop:dsc-pick-driver-file', async (event): Promise<string | null> => {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    const win =
      (senderWin && !senderWin.isDestroyed() ? senderWin : null) ??
      BrowserWindow.getFocusedWindow() ??
      getAnchorWindow();
    const filters: Electron.FileFilter[] =
      process.platform === 'win32'
        ? [
            { name: 'PKCS#11 Driver Libraries', extensions: ['dll'] },
            { name: 'All Files', extensions: ['*'] },
          ]
        : process.platform === 'darwin'
          ? [
              { name: 'PKCS#11 Driver Libraries', extensions: ['dylib', 'so'] },
              { name: 'All Files', extensions: ['*'] },
            ]
          : [
              { name: 'PKCS#11 Driver Libraries', extensions: ['so'] },
              { name: 'All Files', extensions: ['*'] },
            ];
    const opts: Electron.OpenDialogOptions = {
      title: 'Select PKCS#11 DSC Token Driver Library',
      properties: ['openFile'],
      filters,
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  });
  ipcMain.handle('desktop:dsc-list-windows-certs', () => listWindowsCertStoreIdentities());
  ipcMain.handle('desktop:dsc-sign-windows', (_event, req: DesktopWindowsSignRequest) =>
    signWithWindowsCertStore(req)
  );
  ipcMain.handle(
    'desktop:dsc-list-pkcs11',
    (_event, req?: { customDriverPath?: string; pin?: string }) =>
      listDesktopPKCS11Identities(req?.customDriverPath, req?.pin)
  );
  ipcMain.handle('desktop:dsc-sign-pkcs11', (_event, req: DesktopPKCS11SignRequest) =>
    signWithDesktopPKCS11(req)
  );
  ipcMain.handle('desktop:dsc-verify-os-trust', (_event, chainDerBase64: string[]) =>
    verifyCertificateChainWithOS(chainDerBase64)
  );
  ipcMain.handle('desktop:dsc-request-tsa', (_event, req: DesktopTSARequest) =>
    requestRFC3161TimestampMain(req)
  );

  // Markdown Live Reload, Disk Write, Local Asset Resolution, & HTML Print/PDF
  ipcMain.handle('desktop:watch-markdown', (event, filePath: string): boolean => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || typeof filePath !== 'string' || !filePath.trim()) {
      return false;
    }
    return startWatchingMarkdownForWindow(win, filePath);
  });

  ipcMain.handle('desktop:unwatch-markdown', (event, filePath: string): void => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    unwatchMarkdownForWindow(win, typeof filePath === 'string' && filePath.trim() ? filePath : undefined);
  });

  ipcMain.handle(
    'desktop:write-markdown',
    (event, req: { filePath: string; content: string }): DesktopMarkdownWriteResult => {
      try {
        if (!req || typeof req.filePath !== 'string' || typeof req.content !== 'string') {
          return { ok: false, error: 'Invalid write request.' };
        }
        const absPath = resolve(req.filePath);
        if (!isAbsolute(absPath) || !MARKDOWN_EXTENSIONS.has(extname(absPath).toLowerCase())) {
          return { ok: false, error: 'Only .md and .markdown files can be written directly.' };
        }
        recentSelfWrites.set(absPath, { content: req.content, at: Date.now() });
        writeFileSync(absPath, req.content, 'utf8');
        const st = statSync(absPath);
        const win = BrowserWindow.fromWebContents(event.sender);
        const map = win ? markdownWatchersByWindow.get(win) : undefined;
        const entry = map?.get(absPath);
        if (entry) {
          entry.lastContent = req.content;
          entry.lastMtimeMs = st.mtimeMs;
          entry.lastSize = st.size;
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to write Markdown file.',
        };
      }
    }
  );

  ipcMain.handle(
    'desktop:resolve-local-asset',
    (_event, req: { markdownFilePath: string; relativeSrc: string }): string | null => {
      try {
        if (!req || typeof req.markdownFilePath !== 'string' || typeof req.relativeSrc !== 'string') {
          return null;
        }
        const cleanSrc = decodeURIComponent(req.relativeSrc.split(/[?#]/)[0]).trim();
        if (!cleanSrc) return null;
        const baseDir = dirname(resolve(req.markdownFilePath));
        const candidate = resolve(baseDir, cleanSrc);
        const ext = extname(candidate).toLowerCase();
        const mime = LOCAL_ASSET_MIMES[ext];
        if (!mime || !existsSync(candidate)) return null;
        const st = statSync(candidate);
        if (!st.isFile() || st.size > MAX_LOCAL_ASSET_BYTES) return null;
        const buf = readFileSync(candidate);
        return `data:${mime};base64,${buf.toString('base64')}`;
      } catch {
        return null;
      }
    }
  );

  ipcMain.handle(
    'desktop:print-html-to-pdf',
    async (_event, req: { html: string; title?: string }): Promise<Uint8Array | null> => {
      if (!req || typeof req.html !== 'string' || req.html.length === 0) return null;
      const tmpName = `tissue-box-md-pdf-${Date.now()}-${Math.random().toString(36).slice(2)}.html`;
      const tmpPath = join(app.getPath('temp'), tmpName);
      writeFileSync(tmpPath, req.html, 'utf8');

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Tissue Box',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      const cleanup = () => {
        if (!printWin.isDestroyed()) printWin.destroy();
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath);
        } catch {
          // ignore cleanup errors
        }
      };

      try {
        await printWin.loadFile(tmpPath);
        await new Promise((r) => setTimeout(r, 320));
        const pdfBuf = await printWin.webContents.printToPDF({
          printBackground: true,
          pageSize: 'Letter',
          margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
        });
        const out = new Uint8Array(
          pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.byteLength)
        );
        cleanup();
        return out;
      } catch {
        cleanup();
        return null;
      }
    }
  );

  ipcMain.handle(
    'desktop:print-html',
    async (_event, req: { html: string; title?: string }): Promise<boolean> => {
      if (!req || typeof req.html !== 'string' || req.html.length === 0) return false;
      const tmpName = `tissue-box-md-print-${Date.now()}-${Math.random().toString(36).slice(2)}.html`;
      const tmpPath = join(app.getPath('temp'), tmpName);
      writeFileSync(tmpPath, req.html, 'utf8');

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Tissue Box',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });

      const cleanup = () => {
        if (!printWin.isDestroyed()) printWin.destroy();
        try {
          if (existsSync(tmpPath)) unlinkSync(tmpPath);
        } catch {
          // ignore cleanup errors
        }
      };

      try {
        await printWin.loadFile(tmpPath);
        await new Promise((r) => setTimeout(r, 300));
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

  // Dictionary Look Up: macOS native system popover (offline) + Windows/Linux on-demand main-process lookup
  ipcMain.handle('desktop:show-definition-for-selection', (event): boolean => {
    if (process.platform !== 'darwin') return false;
    try {
      event.sender.showDefinitionForSelection();
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle(
    'desktop:lookup-word',
    async (_event, word: string): Promise<DesktopDictionaryLookupResponse> => {
      const clean = typeof word === 'string' ? word.trim() : '';
      if (!clean || clean.length > 64) {
        return { status: 'not_found' };
      }
      try {
        const res = await fetch(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`,
          {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(6000),
          }
        );
        if (res.status === 404) {
          return { status: 'not_found' };
        }
        if (!res.ok) {
          return {
            status: 'error',
            message: `Dictionary service returned HTTP ${res.status}.`,
          };
        }
        const data: unknown = await res.json();
        return { status: 'ok', data };
      } catch {
        return {
          status: 'error',
          message: 'Unable to reach dictionary. Check your internet connection and try again.',
        };
      }
    }
  );
}

function createMainWindow(
  initialFiles: string[] = [],
  cascadeFrom?: BrowserWindow | null,
  options?: { boardId?: string; dedicated?: boolean }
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
    standaloneExternalWindows.add(win);
  } else {
    pendingFilesByWindow.set(win, []);
  }
  const dedicatedBoardId = options?.dedicated && options.boardId ? options.boardId : null;
  if (dedicatedBoardId) {
    windowHasAssignedFile.add(win);
    dedicatedBoardWindows.set(dedicatedBoardId, win);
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
    diagnosticsController.log(
      'error',
      'renderer:did-fail-load',
      `${errorDescription} (code ${errorCode})`,
      validatedURL
    );
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[desktop] Renderer process gone:', details);
    diagnosticsController.log(
      'error',
      'renderer:process-gone',
      `reason=${details.reason} exitCode=${details.exitCode}`
    );
  });

  win.webContents.on('console-message', (details) => {
    if (!diagnosticsController.isEnabled()) return;
    if (details.level !== 'warning' && details.level !== 'error') return;
    const loc = details.sourceId ? `${details.sourceId}:${details.lineNumber}` : undefined;
    diagnosticsController.log(
      details.level === 'error' ? 'error' : 'warn',
      'renderer:console',
      details.message,
      loc
    );
  });

  win.on('close', () => {
    saveWindowState(win);
  });

  win.on('closed', () => {
    const wasStandaloneExternal = standaloneExternalWindows.has(win);
    unwatchMarkdownForWindow(win);
    openWindows.delete(win);
    if (dedicatedBoardId && dedicatedBoardWindows.get(dedicatedBoardId) === win) {
      dedicatedBoardWindows.delete(dedicatedBoardId);
    }
    readyWindows.delete(win);
    pendingFilesByWindow.delete(win);
    windowLaunchTime.delete(win);
    windowHasAssignedFile.delete(win);
    standaloneExternalWindows.delete(win);
    if (wasStandaloneExternal && openWindows.size === 0) {
      app.quit();
    }
  });

  const baseUrl = process.env.TISSUEBOX_DEV_URL
    ? process.env.TISSUEBOX_DEV_URL
    : `${APP_ORIGIN}/index.html`;
  if (options?.boardId) {
    const targetUrl = new URL(baseUrl);
    targetUrl.searchParams.set('tissue', options.boardId);
    if (options.dedicated) {
      targetUrl.searchParams.set('window', 'dedicated');
    }
    void win.loadURL(targetUrl.toString());
  } else if (initialFiles.length > 0) {
    const targetUrl = new URL(baseUrl);
    targetUrl.searchParams.set('external', '1');
    void win.loadURL(targetUrl.toString());
  } else {
    void win.loadURL(baseUrl);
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

    diagnosticsController.initialize();
    registerAppProtocolHandler(webDistDir, (msg, details) => {
      diagnosticsController.log('error', 'protocol', msg, details);
    });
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
    for (const win of openWindows) {
      unwatchMarkdownForWindow(win);
    }
    updaterController.dispose();
  });
}
