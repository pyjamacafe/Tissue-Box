import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
} from 'electron';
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
const FALLBACK_POLL_INTERVAL_MS = 1500;
const TRANSIENT_RENAME_RETRY_MS = 350;
const DESKTOP_META_ARG_PREFIX = '--tissuebox-meta=';
const LEGACY_MIGRATION_MARKER = '.migrated-from-legacy';
const PREVIOUS_MIGRATION_MARKER = '.migrated-from-tissue-box';
const PRINT_SANDBOX_PARTITION = 'print-sandbox';
const PRINT_HTML_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:;">';
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);

const approvedPkcs11Paths = new Set<string>();
const authorizedMarkdownPaths = new Set<string>();
const allowedPrintFileUrls = new Set<string>();
let printSandboxSessionInitialized = false;

function migrateLegacyUserDataIfNeeded(): void {
  try {
    const appData = app.getPath('appData');
    const currentDir = app.getPath('userData');
    if (
      existsSync(join(currentDir, 'IndexedDB')) ||
      existsSync(join(currentDir, LEGACY_MIGRATION_MARKER)) ||
      existsSync(join(currentDir, PREVIOUS_MIGRATION_MARKER))
    ) {
      return;
    }
    const legacyCandidates = [join(appData, 'CafeScribble'), join(appData, 'Tissue Box')];
    const legacyDir = legacyCandidates.find((dir) => dir !== currentDir && existsSync(dir));
    if (legacyDir) {
      try {
        mkdirSync(currentDir, { recursive: true });
        cpSync(legacyDir, currentDir, {
          recursive: true,
          force: false,
          errorOnExist: false,
        });
        writeFileSync(
          join(currentDir, LEGACY_MIGRATION_MARKER),
          `${new Date().toISOString()}\n`,
          { encoding: 'utf8', mode: 0o600 }
        );
      } catch {
        try {
          app.setPath('userData', legacyDir);
        } catch {
          // ignore path fallback edge cases
        }
      }
    }
  } catch {
    // never crash startup on permission edge cases
  }
}

function seedSystemPkcs11Drivers(): void {
  try {
    for (const drv of discoverDesktopPKCS11Drivers()) {
      try {
        const canonical = realpathSync(drv.path);
        approvedPkcs11Paths.add(canonical);
      } catch {
        // ignore inaccessible candidate
      }
    }
  } catch {
    // ignore driver discovery errors
  }
}

function resolveApprovedPkcs11Path(rawPath: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  try {
    const canonical = realpathSync(rawPath.trim());
    return approvedPkcs11Paths.has(canonical) ? canonical : null;
  } catch {
    return null;
  }
}

function authorizeMarkdownPath(rawPath: string): void {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return;
  const absPath = resolve(rawPath);
  const ext = extname(absPath).toLowerCase();
  if (!MARKDOWN_EXTENSIONS.has(ext)) return;
  try {
    const real = realpathSync(absPath);
    if (MARKDOWN_EXTENSIONS.has(extname(real).toLowerCase())) {
      authorizedMarkdownPaths.add(real);
      return;
    }
  } catch {
    // File may not exist on disk yet; authorize canonical parent + basename
  }
  try {
    const realParent = realpathSync(dirname(absPath));
    authorizedMarkdownPaths.add(join(realParent, basename(absPath)));
  } catch {
    authorizedMarkdownPaths.add(absPath);
  }
}

function isAuthorizedMarkdownPath(rawPath: string): boolean {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  const absPath = resolve(rawPath);
  const ext = extname(absPath).toLowerCase();
  if (!MARKDOWN_EXTENSIONS.has(ext)) return false;
  try {
    const real = realpathSync(absPath);
    if (!MARKDOWN_EXTENSIONS.has(extname(real).toLowerCase())) return false;
    return authorizedMarkdownPaths.has(real);
  } catch {
    try {
      const realParent = realpathSync(dirname(absPath));
      return authorizedMarkdownPaths.has(join(realParent, basename(absPath)));
    } catch {
      return false;
    }
  }
}

function extractCanonicalOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === 'app:') {
      return parsed.host ? `${parsed.protocol}//${parsed.host.toLowerCase()}` : null;
    }
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function isAllowedAppUrlOrigin(rawUrl: string): boolean {
  const origin = extractCanonicalOrigin(rawUrl);
  if (!origin) return false;
  if (origin === APP_ORIGIN) return true;
  const devUrl = process.env.TISSUEBOX_DEV_URL;
  if (devUrl) {
    const devOrigin = extractCanonicalOrigin(devUrl);
    if (devOrigin && origin === devOrigin) {
      return true;
    }
  }
  return false;
}

function installDefaultSessionPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return ALLOWED_PERMISSIONS.has(permission);
  });
}

function getPrintSandboxSession(): Electron.Session {
  const printSession = session.fromPartition(PRINT_SANDBOX_PARTITION, { cache: false });
  if (!printSandboxSessionInitialized) {
    printSandboxSessionInitialized = true;
    printSession.setPermissionRequestHandler((_wc, _perm, callback) => {
      callback(false);
    });
    printSession.setPermissionCheckHandler(() => false);
    printSession.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url;
      if (allowedPrintFileUrls.has(url) || url.startsWith('data:')) {
        callback({ cancel: false });
        return;
      }
      callback({ cancel: true });
    });
  }
  return printSession;
}

function injectPrintHtmlCsp(html: string): string {
  if (
    /http-equiv\s*=\s*["']Content-Security-Policy["'][^>]*default-src\s+'none'/i.test(html)
  ) {
    return html;
  }
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}\n${PRINT_HTML_CSP_META}`);
  }
  return `${PRINT_HTML_CSP_META}\n${html}`;
}

interface MarkdownWatchEntry {
  filePath: string;
  watcher: FSWatcher | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  lastMtimeMs: number;
  lastSize: number;
  lastContent: string;
  checking: boolean;
  recheckRequested: boolean;
  disposed: boolean;
}

interface SelfWriteRecord {
  hash: string;
  length: number;
  at: number;
}

const markdownWatchersByWindow = new WeakMap<BrowserWindow, Map<string, MarkdownWatchEntry>>();
const recentSelfWrites = new Map<string, SelfWriteRecord>();
let recentSelfWritesPruneTimer: ReturnType<typeof setTimeout> | null = null;

function hashMarkdownContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function bufferToStandaloneUint8Array(buf: Buffer): Uint8Array {
  // Large Node Buffers own a dedicated ArrayBuffer (offset === 0 && length === buffer.byteLength).
  // Wrapping directly avoids copying multi-MB files/PDFs; small pooled Buffers are safely sliced.
  if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
    return new Uint8Array(buf.buffer, 0, buf.byteLength);
  }
  return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function pruneRecentSelfWrites(now = Date.now()): void {
  let nextExpiryMs = Number.POSITIVE_INFINITY;
  for (const [pathKey, rec] of recentSelfWrites) {
    const age = now - rec.at;
    if (age >= SELF_WRITE_SUPPRESS_MS) {
      recentSelfWrites.delete(pathKey);
    } else {
      const remaining = SELF_WRITE_SUPPRESS_MS - age;
      if (remaining < nextExpiryMs) nextExpiryMs = remaining;
    }
  }
  if (recentSelfWritesPruneTimer !== null) {
    clearTimeout(recentSelfWritesPruneTimer);
    recentSelfWritesPruneTimer = null;
  }
  if (recentSelfWrites.size > 0 && Number.isFinite(nextExpiryMs)) {
    recentSelfWritesPruneTimer = setTimeout(() => {
      recentSelfWritesPruneTimer = null;
      pruneRecentSelfWrites();
    }, nextExpiryMs + 25);
    recentSelfWritesPruneTimer.unref?.();
  }
}

function recordSelfWrite(absPath: string, content: string, precomputedHash?: string): string {
  const now = Date.now();
  const hash = precomputedHash ?? hashMarkdownContent(content);
  recentSelfWrites.set(absPath, {
    hash,
    length: content.length,
    at: now,
  });
  pruneRecentSelfWrites(now);
  return hash;
}

function disposeMarkdownWatchEntry(entry: MarkdownWatchEntry): void {
  entry.disposed = true;
  if (entry.debounceTimer !== null) {
    clearTimeout(entry.debounceTimer);
    entry.debounceTimer = null;
  }
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
  }
  if (entry.pollTimer !== null) {
    clearInterval(entry.pollTimer);
    entry.pollTimer = null;
  }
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

async function startWatchingMarkdownForWindow(win: BrowserWindow, rawPath: string): Promise<boolean> {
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
    const st = await stat(absPath);
    if (!st.isFile()) return false;
    initialMtime = st.mtimeMs;
    initialSize = st.size;
    initialContent = await readFile(absPath, 'utf8');
  } catch {
    return false;
  }

  if (win.isDestroyed()) return false;
  // Re-check after async I/O in case a concurrent watch request already registered this file
  if (map.has(absPath)) return true;

  const entry: MarkdownWatchEntry = {
    filePath: absPath,
    watcher: null,
    pollTimer: null,
    debounceTimer: null,
    retryTimer: null,
    lastMtimeMs: initialMtime,
    lastSize: initialSize,
    lastContent: initialContent,
    checking: false,
    recheckRequested: false,
    disposed: false,
  };

  const checkDiskChange = async (): Promise<void> => {
    if (entry.disposed || win.isDestroyed()) {
      unwatchMarkdownForWindow(win, absPath);
      return;
    }
    if (entry.checking) {
      entry.recheckRequested = true;
      return;
    }
    entry.checking = true;
    try {
      const st = await stat(absPath);
      if (entry.disposed || win.isDestroyed()) return;
      if (!st.isFile()) return;
      if (st.mtimeMs === entry.lastMtimeMs && st.size === entry.lastSize) {
        return;
      }
      const nextContent = await readFile(absPath, 'utf8');
      if (entry.disposed || win.isDestroyed()) return;
      entry.lastMtimeMs = st.mtimeMs;
      entry.lastSize = st.size;

      const now = Date.now();
      const selfWrite = recentSelfWrites.get(absPath);
      if (selfWrite) {
        if (now - selfWrite.at >= SELF_WRITE_SUPPRESS_MS) {
          recentSelfWrites.delete(absPath);
        } else if (
          selfWrite.length === nextContent.length &&
          selfWrite.hash === hashMarkdownContent(nextContent)
        ) {
          entry.lastContent = nextContent;
          return;
        }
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
      // Transient atomic-save window (file temporarily absent during rename):
      // schedule a single short retry so atomic rename-saves are detected without unconditional polling.
      if (!entry.disposed && !win.isDestroyed() && entry.retryTimer === null && entry.pollTimer === null) {
        entry.retryTimer = setTimeout(() => {
          entry.retryTimer = null;
          void checkDiskChange();
        }, TRANSIENT_RENAME_RETRY_MS);
      }
    } finally {
      entry.checking = false;
      if (entry.recheckRequested && !entry.disposed && !win.isDestroyed()) {
        entry.recheckRequested = false;
        void checkDiskChange();
      }
    }
  };

  const scheduleCheck = () => {
    if (entry.disposed) return;
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      void checkDiskChange();
    }, 180);
  };

  const enableFallbackPolling = () => {
    if (entry.disposed || entry.pollTimer !== null) return;
    entry.pollTimer = setInterval(() => {
      void checkDiskChange();
    }, FALLBACK_POLL_INTERVAL_MS);
  };

  const targetName = basename(absPath);
  const parentDir = dirname(absPath);
  try {
    // Watch parent directory so atomic editors (VSCode, vim, Sublime) that replace files via rename keep triggering.
    // While fs.watch is healthy, do NOT run unconditional polling.
    const watcher = watch(parentDir, (_eventType, changedName) => {
      if (!changedName || changedName === targetName) {
        scheduleCheck();
      }
    });
    watcher.on('error', () => {
      if (entry.watcher === watcher) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        entry.watcher = null;
      }
      enableFallbackPolling();
    });
    watcher.on('close', () => {
      if (!entry.disposed && entry.watcher === watcher) {
        entry.watcher = null;
        enableFallbackPolling();
      }
    });
    entry.watcher = watcher;
  } catch {
    entry.watcher = null;
    enableFallbackPolling();
  }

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

// Must run before app.whenReady(), before single-instance lock, and before controllers read userData
registerAppScheme();
migrateLegacyUserDataIfNeeded();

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

function assertTrustedIpcSender(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void {
  const sender = event.sender;
  const senderFrame = event.senderFrame;
  if (!sender || sender.isDestroyed() || !senderFrame) {
    throw new Error('Rejected IPC from destroyed or unknown sender frame.');
  }
  const mainFrame = sender.mainFrame;
  if (
    !mainFrame ||
    (senderFrame !== mainFrame &&
      (senderFrame.processId !== mainFrame.processId ||
        senderFrame.routingId !== mainFrame.routingId))
  ) {
    throw new Error('Rejected IPC from non-main frame.');
  }
  const win = BrowserWindow.fromWebContents(sender);
  if (!win || win.isDestroyed() || !openWindows.has(win)) {
    throw new Error('Rejected IPC from untrusted window.');
  }
  if (!isAllowedAppUrlOrigin(senderFrame.url)) {
    throw new Error('Rejected IPC from untrusted origin.');
  }
}

let cachedPackageType: string | null = null;
let cachedDesktopMetaArg: string | null = null;
let cachedAppIcon: Electron.NativeImage | undefined;
let cachedWindowState: WindowState | null = null;
let windowStateDirty = false;
let windowStateWriteQueue: Promise<void> = Promise.resolve();

function getCachedPackageType(): string {
  if (cachedPackageType === null) {
    cachedPackageType = detectPackageType();
  }
  return cachedPackageType;
}

function getDesktopMetaAdditionalArg(): string {
  if (cachedDesktopMetaArg === null) {
    const meta: DesktopMeta = {
      isDesktop: true,
      platform: process.platform,
      arch: process.arch,
      version: app.getVersion(),
      packageType: getCachedPackageType(),
    };
    cachedDesktopMetaArg = `${DESKTOP_META_ARG_PREFIX}${encodeURIComponent(JSON.stringify(meta))}`;
  }
  return cachedDesktopMetaArg;
}

process.on('uncaughtException', (err) => {
  diagnosticsController.logSync(
    'error',
    'main:uncaughtException',
    err.message || String(err),
    err.stack
  );
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : null;
  diagnosticsController.logSync(
    'error',
    'main:unhandledRejection',
    err ? err.message : String(reason),
    err?.stack
  );
});

function getWindowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

async function loadWindowStateOnce(): Promise<WindowState> {
  if (cachedWindowState !== null) return cachedWindowState;
  try {
    const statePath = getWindowStatePath();
    const raw = await readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    cachedWindowState = {
      width: Math.max(MIN_WIDTH, Number(parsed.width) || DEFAULT_WIDTH),
      height: Math.max(MIN_HEIGHT, Number(parsed.height) || DEFAULT_HEIGHT),
      x: typeof parsed.x === 'number' ? parsed.x : undefined,
      y: typeof parsed.y === 'number' ? parsed.y : undefined,
      isMaximized: Boolean(parsed.isMaximized),
    };
    return cachedWindowState;
  } catch {
    // ignore missing or malformed state
  }
  cachedWindowState = { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  return cachedWindowState;
}

function saveWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const nextState: WindowState = {
      width: Math.max(MIN_WIDTH, bounds.width),
      height: Math.max(MIN_HEIGHT, bounds.height),
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    };
    cachedWindowState = nextState;
    windowStateDirty = true;
    const statePath = getWindowStatePath();
    const serialized = JSON.stringify(nextState, null, 2);
    windowStateWriteQueue = windowStateWriteQueue
      .then(async () => {
        await mkdir(dirname(statePath), { recursive: true });
        await writeFile(statePath, serialized, 'utf8');
        if (cachedWindowState === nextState) {
          windowStateDirty = false;
        }
      })
      .catch(() => {
        // non-fatal
      });
  } catch {
    // non-fatal
  }
}

/**
 * Synchronous flush reserved strictly for `before-quit` if an async window-state write
 * has not yet completed before process exit.
 */
function flushWindowStateSync(): void {
  if (!windowStateDirty || !cachedWindowState) return;
  try {
    const statePath = getWindowStatePath();
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(cachedWindowState, null, 2), 'utf8');
    windowStateDirty = false;
  } catch {
    // non-fatal
  }
}

async function extractSupportedFilesFromArgv(
  argv: string[],
  workingDirectory?: string
): Promise<string[]> {
  const candidates: string[] = [];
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
    candidates.push(abs);
  }
  const results: string[] = [];
  for (const abs of candidates) {
    try {
      const st = await stat(abs);
      if (st.isFile()) {
        authorizeMarkdownPath(abs);
        results.push(abs);
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return results;
}

async function readOpenFilePayload(
  filePath: string,
  isExternalLaunch = false
): Promise<DesktopOpenFilePayload | null> {
  try {
    const st = await stat(filePath);
    if (!st.isFile()) return null;
    authorizeMarkdownPath(filePath);
    const buf = await readFile(filePath);
    const bytes = bufferToStandaloneUint8Array(buf);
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
  const absPath = resolve(filePath);
  const ext = extname(absPath).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(ext)) return;
  try {
    if (statSync(absPath).isFile()) {
      authorizeMarkdownPath(absPath);
    }
  } catch {
    // ignore if transiently unavailable
  }

  if (!appIsReady) {
    if (!startupFilePaths.includes(absPath)) {
      startupFilePaths.push(absPath);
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
        if (onlyWin.isMinimized()) onlyWin.restore();
        onlyWin.focus();
        void readOpenFilePayload(absPath, true).then((payload) => {
          if (payload && !onlyWin.isDestroyed()) {
            onlyWin.webContents.send('desktop:open-file', payload);
          }
        });
      } else {
        pendingFilesByWindow.set(onlyWin, [absPath]);
      }
      return;
    }
  }

  // Otherwise spawn a dedicated new cascaded window for this file so open documents are never replaced.
  const anchor = getAnchorWindow();
  createMainWindow([absPath], anchor);
}

function buildSaveFilters(defaultName: string, mimeType?: string): Electron.FileFilter[] {
  const ext = extname(defaultName).toLowerCase();
  if (ext === '.pdf' || mimeType === 'application/pdf') {
    return [{ name: 'PDF Document', extensions: ['pdf'] }];
  }
  if (ext === '.wb') {
    return [{ name: 'Whiteboard Document', extensions: ['wb'] }];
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

async function preloadAppIcon(): Promise<void> {
  if (cachedAppIcon !== undefined) return;
  const candidates = [
    join(__dirname, '..', 'build', 'icon.png'),
    join(__dirname, '..', 'web-dist', 'icons', 'icon-512.png'),
  ];
  for (const candidate of candidates) {
    try {
      const buf = await readFile(candidate);
      const img = nativeImage.createFromBuffer(buf);
      if (!img.isEmpty()) {
        cachedAppIcon = img;
        return;
      }
    } catch {
      // try next candidate
    }
  }
}

function registerIpcHandlers(): void {
  seedSystemPkcs11Drivers();

  ipcMain.on('desktop:authorize-dropped-markdown', (event, rawPath: unknown) => {
    try {
      assertTrustedIpcSender(event);
      if (typeof rawPath !== 'string' || !rawPath.trim()) return;
      const absPath = resolve(rawPath);
      if (!MARKDOWN_EXTENSIONS.has(extname(absPath).toLowerCase())) return;
      const st = statSync(absPath);
      if (st.isFile()) {
        authorizeMarkdownPath(absPath);
      }
    } catch {
      // ignore invalid or unauthorized sender
    }
  });

  ipcMain.handle('desktop:consume-pending-files', async (event): Promise<DesktopOpenFilePayload[]> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return [];
    readyWindows.add(win);
    const queue = pendingFilesByWindow.get(win);
    if (!queue || queue.length === 0) return [];
    const files = queue.splice(0, queue.length);
    const isExternal = standaloneExternalWindows.has(win);
    const payloads: DesktopOpenFilePayload[] = [];
    for (const filePath of files) {
      const payload = await readOpenFilePayload(filePath, isExternal);
      if (payload) payloads.push(payload);
    }
    return payloads;
  });

  ipcMain.handle('desktop:open-file-dialog', async (event): Promise<DesktopOpenFilePayload[]> => {
    assertTrustedIpcSender(event);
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
          { name: 'Whiteboard, PDF & Markdown Files', extensions: ['pdf', 'wb', 'md', 'markdown'] },
          { name: 'Markdown Documents', extensions: ['md', 'markdown'] },
          { name: 'PDF Documents', extensions: ['pdf'] },
          { name: 'Whiteboard Documents', extensions: ['wb'] },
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
        authorizeMarkdownPath(filePath);
        const payload = await readOpenFilePayload(filePath);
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
    assertTrustedIpcSender(event);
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
      await writeFile(result.filePath, bytes);
      authorizeMarkdownPath(result.filePath);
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
    async (event, req: { bytes: Uint8Array; title?: string }): Promise<boolean> => {
      assertTrustedIpcSender(event);
      if (!req || !req.bytes) return false;
      const bytes = ArrayBuffer.isView(req.bytes)
        ? new Uint8Array(req.bytes.buffer, req.bytes.byteOffset, req.bytes.byteLength)
        : new Uint8Array(req.bytes);
      if (bytes.byteLength === 0) return false;

      const tmpDir = await mkdtemp(join(app.getPath('temp'), 'whiteboard-print-'));
      await chmod(tmpDir, 0o700).catch(() => {});
      const tmpPath = join(tmpDir, 'document.pdf');
      await writeFile(tmpPath, bytes, { mode: 0o600 });

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Whiteboard',
        webPreferences: {
          plugins: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      printWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printWin.webContents.on('will-navigate', (navEvent) => {
        navEvent.preventDefault();
      });
      printWin.webContents.on('will-frame-navigate', (details) => {
        details.preventDefault();
      });

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (!printWin.isDestroyed()) {
          printWin.destroy();
        }
        void rm(tmpDir, { recursive: true, force: true }).catch(() => {
          // ignore cleanup failure
        });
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

  ipcMain.handle('desktop:open-external', async (event, rawUrl: string): Promise<void> => {
    assertTrustedIpcSender(event);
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
    assertTrustedIpcSender(event);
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
    assertTrustedIpcSender(event);
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (!senderWin || senderWin.isDestroyed()) return false;
    const isExternal = standaloneExternalWindows.has(senderWin);
    if (!isExternal && openWindows.size <= 1) return false;
    senderWin.close();
    return true;
  });

  ipcMain.handle('desktop:get-update-status', (event) => {
    assertTrustedIpcSender(event);
    return updaterController.getStatus();
  });
  ipcMain.handle('desktop:get-update-settings', (event) => {
    assertTrustedIpcSender(event);
    return updaterController.getSettings();
  });
  ipcMain.handle('desktop:set-update-settings', (event, patch: Partial<DesktopUpdateSettings>) => {
    assertTrustedIpcSender(event);
    return updaterController.setSettings(patch && typeof patch === 'object' ? patch : {});
  });
  ipcMain.handle('desktop:check-for-updates', (event) => {
    assertTrustedIpcSender(event);
    return updaterController.checkForUpdates(false);
  });
  ipcMain.handle('desktop:download-update', (event) => {
    assertTrustedIpcSender(event);
    return updaterController.downloadUpdate();
  });
  ipcMain.handle('desktop:quit-and-install-update', (event) => {
    assertTrustedIpcSender(event);
    updaterController.quitAndInstall();
  });

  ipcMain.handle('desktop:get-diagnostics-status', (event) => {
    assertTrustedIpcSender(event);
    return diagnosticsController.getStatus();
  });
  ipcMain.handle('desktop:set-diagnostics-enabled', (event, enabled: boolean) => {
    assertTrustedIpcSender(event);
    return diagnosticsController.setEnabled(Boolean(enabled));
  });
  ipcMain.on('desktop:write-diagnostic-log', (event, entry: DesktopDiagnosticLogEntry) => {
    try {
      assertTrustedIpcSender(event);
    } catch {
      return;
    }
    if (!entry || typeof entry !== 'object') return;
    const level =
      entry.level === 'error' || entry.level === 'warn' || entry.level === 'info'
        ? entry.level
        : 'info';
    diagnosticsController.log(level, entry.scope || 'renderer', entry.message || '', entry.details);
  });
  ipcMain.handle('desktop:clear-diagnostic-log', (event) => {
    assertTrustedIpcSender(event);
    return diagnosticsController.clearLog();
  });
  ipcMain.handle('desktop:reveal-diagnostic-log', (event) => {
    assertTrustedIpcSender(event);
    return diagnosticsController.revealLogFile();
  });

  // Digital Signature & DSC USB Token IPC Handlers
  ipcMain.handle('desktop:dsc-discover-drivers', (event, customPath?: string) => {
    assertTrustedIpcSender(event);
    seedSystemPkcs11Drivers();
    const approvedCustom =
      typeof customPath === 'string' && customPath.trim()
        ? resolveApprovedPkcs11Path(customPath)
        : null;
    return discoverDesktopPKCS11Drivers(approvedCustom ?? undefined);
  });
  ipcMain.handle('desktop:dsc-pick-driver-file', async (event): Promise<string | null> => {
    assertTrustedIpcSender(event);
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
    if (res.canceled || !res.filePaths[0]) return null;
    try {
      const canonical = realpathSync(res.filePaths[0]);
      approvedPkcs11Paths.add(canonical);
      return canonical;
    } catch {
      return null;
    }
  });
  ipcMain.handle('desktop:dsc-list-windows-certs', (event) => {
    assertTrustedIpcSender(event);
    return listWindowsCertStoreIdentities();
  });
  ipcMain.handle('desktop:dsc-sign-windows', (event, req: DesktopWindowsSignRequest) => {
    assertTrustedIpcSender(event);
    return signWithWindowsCertStore(req);
  });
  ipcMain.handle(
    'desktop:dsc-list-pkcs11',
    (event, req?: { customDriverPath?: string; pin?: string }) => {
      assertTrustedIpcSender(event);
      seedSystemPkcs11Drivers();
      const rawCustom = typeof req?.customDriverPath === 'string' ? req.customDriverPath.trim() : '';
      let approvedCustom: string | undefined;
      if (rawCustom) {
        const canonical = resolveApprovedPkcs11Path(rawCustom);
        if (!canonical) {
          return {
            items: [],
            error: 'Unapproved PKCS#11 driver library path. Please browse and select the driver file.',
          };
        }
        approvedCustom = canonical;
      }
      const safePin = typeof req?.pin === 'string' ? req.pin : undefined;
      return listDesktopPKCS11Identities(approvedCustom, safePin);
    }
  );
  ipcMain.handle('desktop:dsc-sign-pkcs11', (event, req: DesktopPKCS11SignRequest) => {
    assertTrustedIpcSender(event);
    seedSystemPkcs11Drivers();
    if (!req || typeof req !== 'object' || typeof req.libraryPath !== 'string') {
      return { ok: false, error: 'Invalid PKCS#11 signing request.' };
    }
    const approvedLib = resolveApprovedPkcs11Path(req.libraryPath);
    if (!approvedLib) {
      return { ok: false, error: 'Unapproved PKCS#11 driver library path.' };
    }
    return signWithDesktopPKCS11({ ...req, libraryPath: approvedLib });
  });
  ipcMain.handle('desktop:dsc-verify-os-trust', (event, chainDerBase64: string[]) => {
    assertTrustedIpcSender(event);
    return verifyCertificateChainWithOS(chainDerBase64);
  });
  ipcMain.handle('desktop:dsc-request-tsa', (event, req: DesktopTSARequest) => {
    assertTrustedIpcSender(event);
    return requestRFC3161TimestampMain(req);
  });

  // Markdown Live Reload, Disk Write, Local Asset Resolution, & HTML Print/PDF
  ipcMain.handle('desktop:watch-markdown', async (event, filePath: string): Promise<boolean> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (
      !win ||
      win.isDestroyed() ||
      typeof filePath !== 'string' ||
      !filePath.trim() ||
      !isAuthorizedMarkdownPath(filePath)
    ) {
      return false;
    }
    return startWatchingMarkdownForWindow(win, filePath);
  });

  ipcMain.handle('desktop:unwatch-markdown', (event, filePath: string): void => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    unwatchMarkdownForWindow(win, typeof filePath === 'string' && filePath.trim() ? filePath : undefined);
  });

  ipcMain.handle(
    'desktop:write-markdown',
    async (event, req: { filePath: string; content: string }): Promise<DesktopMarkdownWriteResult> => {
      assertTrustedIpcSender(event);
      try {
        if (!req || typeof req.filePath !== 'string' || typeof req.content !== 'string') {
          return { ok: false, error: 'Invalid write request.' };
        }
        const absPath = resolve(req.filePath);
        if (!isAbsolute(absPath) || !MARKDOWN_EXTENSIONS.has(extname(absPath).toLowerCase())) {
          return { ok: false, error: 'Only .md and .markdown files can be written directly.' };
        }
        if (!isAuthorizedMarkdownPath(absPath)) {
          return { ok: false, error: 'Unauthorized Markdown file path.' };
        }
        try {
          const existingStat = await lstat(absPath);
          if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
            return { ok: false, error: 'Refusing to write to a symbolic link or non-regular file.' };
          }
        } catch (statErr) {
          if ((statErr as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            throw statErr;
          }
        }
        const contentHash = recordSelfWrite(absPath, req.content);
        await writeFile(absPath, req.content, 'utf8');
        const st = await stat(absPath);
        // Refresh self-write timestamp after disk write completes so suppression window covers post-write fs.watch events
        recordSelfWrite(absPath, req.content, contentHash);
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
    async (event, req: { markdownFilePath: string; relativeSrc: string }): Promise<string | null> => {
      assertTrustedIpcSender(event);
      try {
        if (!req || typeof req.markdownFilePath !== 'string' || typeof req.relativeSrc !== 'string') {
          return null;
        }
        if (!isAuthorizedMarkdownPath(req.markdownFilePath)) {
          return null;
        }
        const cleanSrc = decodeURIComponent(req.relativeSrc.split(/[?#]/)[0]).trim();
        if (
          !cleanSrc ||
          isAbsolute(cleanSrc) ||
          cleanSrc.startsWith('/') ||
          cleanSrc.startsWith('\\') ||
          /^[a-zA-Z]:/.test(cleanSrc)
        ) {
          return null;
        }
        const baseDir = dirname(resolve(req.markdownFilePath));
        const candidate = resolve(baseDir, cleanSrc);
        const realBase = await realpath(baseDir);
        const realCand = await realpath(candidate);
        const basePrefix = realBase.endsWith(sep) ? realBase : realBase + sep;
        if (!realCand.startsWith(basePrefix)) {
          return null;
        }
        const ext = extname(realCand).toLowerCase();
        const mime = LOCAL_ASSET_MIMES[ext];
        if (!mime) return null;
        const st = await stat(realCand);
        if (!st.isFile() || st.size > MAX_LOCAL_ASSET_BYTES) return null;
        const buf = await readFile(realCand);
        // Keep inline data: URIs so standalone HTML export and file:// print-html-to-pdf remain self-contained
        return `data:${mime};base64,${buf.toString('base64')}`;
      } catch {
        return null;
      }
    }
  );

  ipcMain.handle(
    'desktop:print-html-to-pdf',
    async (event, req: { html: string; title?: string }): Promise<Uint8Array | null> => {
      assertTrustedIpcSender(event);
      if (!req || typeof req.html !== 'string' || req.html.length === 0) return null;

      const tmpDir = await mkdtemp(join(app.getPath('temp'), 'whiteboard-print-'));
      await chmod(tmpDir, 0o700).catch(() => {});
      const tmpPath = join(tmpDir, 'document.html');
      const safeHtml = injectPrintHtmlCsp(req.html);
      await writeFile(tmpPath, safeHtml, { encoding: 'utf8', mode: 0o600 });

      const allowedFileUrl = pathToFileURL(tmpPath).href;
      allowedPrintFileUrls.add(allowedFileUrl);
      const printSession = getPrintSandboxSession();

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Whiteboard',
        webPreferences: {
          session: printSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
        },
      });
      printWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printWin.webContents.on('will-navigate', (navEvent) => {
        navEvent.preventDefault();
      });
      printWin.webContents.on('will-frame-navigate', (details) => {
        details.preventDefault();
      });

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        allowedPrintFileUrls.delete(allowedFileUrl);
        if (!printWin.isDestroyed()) printWin.destroy();
        void rm(tmpDir, { recursive: true, force: true }).catch(() => {
          // ignore cleanup errors
        });
      };

      try {
        await printWin.loadURL(allowedFileUrl);
        await new Promise((r) => setTimeout(r, 320));
        const pdfBuf = await printWin.webContents.printToPDF({
          printBackground: true,
          pageSize: 'Letter',
          margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
        });
        const out = bufferToStandaloneUint8Array(pdfBuf);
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
    async (event, req: { html: string; title?: string }): Promise<boolean> => {
      assertTrustedIpcSender(event);
      if (!req || typeof req.html !== 'string' || req.html.length === 0) return false;

      const tmpDir = await mkdtemp(join(app.getPath('temp'), 'whiteboard-print-'));
      await chmod(tmpDir, 0o700).catch(() => {});
      const tmpPath = join(tmpDir, 'document.html');
      const safeHtml = injectPrintHtmlCsp(req.html);
      await writeFile(tmpPath, safeHtml, { encoding: 'utf8', mode: 0o600 });

      const allowedFileUrl = pathToFileURL(tmpPath).href;
      allowedPrintFileUrls.add(allowedFileUrl);
      const printSession = getPrintSandboxSession();

      const printWin = new BrowserWindow({
        show: false,
        title: req.title || 'Whiteboard',
        webPreferences: {
          session: printSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
        },
      });
      printWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      printWin.webContents.on('will-navigate', (navEvent) => {
        navEvent.preventDefault();
      });
      printWin.webContents.on('will-frame-navigate', (details) => {
        details.preventDefault();
      });

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        allowedPrintFileUrls.delete(allowedFileUrl);
        if (!printWin.isDestroyed()) printWin.destroy();
        void rm(tmpDir, { recursive: true, force: true }).catch(() => {
          // ignore cleanup errors
        });
      };

      try {
        await printWin.loadURL(allowedFileUrl);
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
    assertTrustedIpcSender(event);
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
    async (event, word: string): Promise<DesktopDictionaryLookupResponse> => {
      assertTrustedIpcSender(event);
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
  const isDev = Boolean(process.env.TISSUEBOX_DEV_URL);

  let width: number;
  let height: number;
  let x: number | undefined;
  let y: number | undefined;
  let shouldMaximize: boolean;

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
  } else {
    const saved = cachedWindowState ?? { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
    width = saved.width;
    height = saved.height;
    x = saved.x;
    y = saved.y;
    shouldMaximize = Boolean(saved.isMaximized);
  }

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    title: 'Whiteboard',
    icon: cachedAppIcon,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      additionalArguments: [getDesktopMetaAdditionalArg()],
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
    if (isAllowedAppUrlOrigin(url)) return;
    event.preventDefault();
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
  });

  win.webContents.on('will-frame-navigate', (details) => {
    if (isAllowedAppUrlOrigin(details.url)) return;
    details.preventDefault();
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

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  dispatchOrQueueFile(filePath);
});

app.on('second-instance', (_event, commandLine, workingDirectory) => {
  void (async () => {
    const incomingFiles = await extractSupportedFilesFromArgv(commandLine, workingDirectory);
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
  })();
});

if (gotSingleInstanceLock) {
  app
    .whenReady()
    .then(async () => {
      const isDev = Boolean(process.env.TISSUEBOX_DEV_URL);
      const webDistDir = resolve(__dirname, '..', 'web-dist');

      // Keep Windows & Linux clean without a menu bar hijacking canvas shortcuts (Ctrl+Z/C/V/O/N/S)
      if (process.platform !== 'darwin') {
        Menu.setApplicationMenu(null);
      }

      const packageType = getCachedPackageType();
      const [argvFiles] = await Promise.all([
        extractSupportedFilesFromArgv(process.argv),
        diagnosticsController.initialize(packageType),
        preloadAppIcon(),
        loadWindowStateOnce(),
      ]);
      for (const filePath of argvFiles) {
        if (!startupFilePaths.includes(filePath)) {
          startupFilePaths.push(filePath);
        }
      }

      registerAppProtocolHandler(webDistDir, (msg, details) => {
        diagnosticsController.log('error', 'protocol', msg, details);
      });
      installRendererOfflineFirewall(isDev);
      installDefaultSessionPermissions();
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
    })
    .catch((err) => {
      diagnosticsController.logSync(
        'error',
        'main:whenReady',
        err instanceof Error ? err.message : String(err),
        err instanceof Error ? err.stack : undefined
      );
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
    if (recentSelfWritesPruneTimer !== null) {
      clearTimeout(recentSelfWritesPruneTimer);
      recentSelfWritesPruneTimer = null;
    }
    updaterController.dispose();
    flushWindowStateSync();
    diagnosticsController.flushSync();
  });
}
