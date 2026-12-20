import type { PDFOutlineItem, PDFPageSize } from '../types/model';
import { diagnosticsLogger } from '../utils/diagnosticsLogger';
import { base64ToBytes } from './wbCodec';

const ZOOM_BUCKETS = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0] as const;
export const DEFAULT_MAX_TILE_LRU_ENTRIES = 14;
export const DEFAULT_MAX_TILE_LRU_BYTES = 160 * 1024 * 1024; // 160 MB RGBA canvas backing budget
export const DEFAULT_MAX_THUMBNAIL_LRU_ENTRIES = 120;
export const DEFAULT_MAX_THUMBNAIL_LRU_BYTES = 32 * 1024 * 1024; // 32 MB data-URL budget
const MAX_TILE_DIMENSION_PX = 4096;
const THUMBNAIL_TARGET_WIDTH = 120;
const MAX_SESSION_PASSWORDS = 64;
const MAX_CONCURRENT_TILE_RENDERS = 2;
const MAX_CONCURRENT_THUMB_RENDERS = 2;
const MAX_CACHED_PAGE_ANNOTATIONS = 24;
const OUTLINE_RESOLVE_BATCH_SIZE = 16;

// MARK: - Compact Content-Hash Keys & Session Password Store

const HASH_FULL_THRESHOLD = 65_536;
const HASH_EDGE_SAMPLE = 8_192;
const HASH_STRIDE_WINDOWS = 64;
const HASH_STRIDE_LEN = 512;

/**
 * Computes a fast, compact (~28–36 char) deterministic content key for a base64 PDF payload
 * so caches and `sessionPDFPasswords` never retain multi-megabyte base64 strings as Map keys.
 */
export function computePDFKeyFromBase64(pdfDataBase64: string): string {
  const len = pdfDataBase64.length;
  let h1 = 0x811c9dc5 ^ len;
  let h2 = 0x01000193 ^ (len >>> 1);

  const feedRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const c = pdfDataBase64.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193);
      h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x85ebca6b);
    }
  };

  if (len <= HASH_FULL_THRESHOLD) {
    feedRange(0, len);
  } else {
    feedRange(0, HASH_EDGE_SAMPLE);
    const midStart = HASH_EDGE_SAMPLE;
    const midSpan = len - HASH_EDGE_SAMPLE * 2;
    const step = Math.max(HASH_STRIDE_LEN, Math.floor(midSpan / HASH_STRIDE_WINDOWS));
    for (let s = 0; s < HASH_STRIDE_WINDOWS; s++) {
      const pos = midStart + s * step;
      if (pos >= len - HASH_EDGE_SAMPLE) break;
      feedRange(pos, Math.min(pos + HASH_STRIDE_LEN, len - HASH_EDGE_SAMPLE));
    }
    feedRange(len - HASH_EDGE_SAMPLE, len);
  }

  return `b64:${len}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Computes a fast, compact deterministic content key for raw PDF bytes.
 */
export function computePDFKeyFromBytes(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  let h1 = 0x811c9dc5 ^ len;
  let h2 = 0x01000193 ^ (len >>> 1);

  const feedRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const b = bytes[i];
      h1 = Math.imul(h1 ^ b, 0x01000193);
      h2 = Math.imul(h2 ^ ((b + i) & 0xff), 0x85ebca6b);
    }
  };

  if (len <= HASH_FULL_THRESHOLD) {
    feedRange(0, len);
  } else {
    feedRange(0, HASH_EDGE_SAMPLE);
    const midStart = HASH_EDGE_SAMPLE;
    const midSpan = len - HASH_EDGE_SAMPLE * 2;
    const step = Math.max(HASH_STRIDE_LEN, Math.floor(midSpan / HASH_STRIDE_WINDOWS));
    for (let s = 0; s < HASH_STRIDE_WINDOWS; s++) {
      const pos = midStart + s * step;
      if (pos >= len - HASH_EDGE_SAMPLE) break;
      feedRange(pos, Math.min(pos + HASH_STRIDE_LEN, len - HASH_EDGE_SAMPLE));
    }
    feedRange(len - HASH_EDGE_SAMPLE, len);
  }

  return `bin:${len}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

const sessionPDFPasswords = new Map<string, string>();

/** Returns the compact short hash key used by `sessionPDFPasswords` for a PDF base64 payload. */
export function getPDFSessionPasswordKey(pdfDataBase64: string): string {
  return computePDFKeyFromBase64(pdfDataBase64);
}

/** Stores a verified in-memory password for an encrypted PDF base64 payload using a compact hash key. */
export function setPDFSessionPassword(pdfDataBase64: string, password: string): void {
  if (!pdfDataBase64 || !password) return;
  const key = computePDFKeyFromBase64(pdfDataBase64);
  if (sessionPDFPasswords.has(key)) {
    sessionPDFPasswords.delete(key);
  }
  sessionPDFPasswords.set(key, password);
  while (sessionPDFPasswords.size > MAX_SESSION_PASSWORDS) {
    const oldest = sessionPDFPasswords.keys().next().value;
    if (oldest === undefined) break;
    sessionPDFPasswords.delete(oldest);
  }
}

/** Retrieves any verified in-memory session password for an encrypted PDF base64 payload. */
export function getPDFSessionPassword(pdfDataBase64: string): string | undefined {
  if (!pdfDataBase64) return undefined;
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const pw = sessionPDFPasswords.get(key);
  if (pw !== undefined) {
    sessionPDFPasswords.delete(key);
    sessionPDFPasswords.set(key, pw);
  }
  return pw;
}

/** Internal/test helper returning the currently stored compact password keys (never full base64). */
export function getPDFSessionPasswordKeys(): string[] {
  return Array.from(sessionPDFPasswords.keys());
}

/** Internal/test helper clearing stored in-memory session PDF passwords. */
export function clearPDFSessionPasswords(): void {
  sessionPDFPasswords.clear();
}

// MARK: - Byte-Budgeted LRU Cache

export interface ByteBudgetLRUOptions<K, V> {
  maxEntries: number;
  maxBytes: number;
  onEvict?: (key: K, value: V, byteSize: number) => void;
}

interface ByteBudgetLRUEntry<V> {
  value: V;
  byteSize: number;
}

/**
 * Insertion-order LRU cache enforcing BOTH an entry count limit and a strict byte budget,
 * with optional pinning (e.g. visible pages) that still yields if pinned entries alone breach budget.
 */
export class ByteBudgetLRU<K, V> {
  private readonly entriesMap = new Map<K, ByteBudgetLRUEntry<V>>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly onEvict?: (key: K, value: V, byteSize: number) => void;

  constructor(options: ByteBudgetLRUOptions<K, V>) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.maxBytes = Math.max(1, Math.floor(options.maxBytes));
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.entriesMap.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  has(key: K): boolean {
    return this.entriesMap.has(key);
  }

  peek(key: K): V | undefined {
    return this.entriesMap.get(key)?.value;
  }

  get(key: K): V | undefined {
    const entry = this.entriesMap.get(key);
    if (!entry) return undefined;
    this.entriesMap.delete(key);
    this.entriesMap.set(key, entry);
    return entry.value;
  }

  touch(key: K): boolean {
    const entry = this.entriesMap.get(key);
    if (!entry) return false;
    this.entriesMap.delete(key);
    this.entriesMap.set(key, entry);
    return true;
  }

  set(
    key: K,
    value: V,
    byteSize: number,
    isPinned?: (key: K, value: V) => boolean
  ): void {
    const safeBytes = Math.max(0, Math.floor(byteSize));
    const existing = this.entriesMap.get(key);
    if (existing) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.byteSize);
      if (existing.value !== value) {
        this.onEvict?.(key, existing.value, existing.byteSize);
      }
      this.entriesMap.delete(key);
    }

    this.entriesMap.set(key, { value, byteSize: safeBytes });
    this.totalBytes += safeBytes;

    this.evictIfNeeded(key, isPinned);
  }

  private evictIfNeeded(
    keepKey: K,
    isPinned?: (key: K, value: V) => boolean
  ): void {
    // Pass 1: Evict oldest unpinned entries first.
    while (
      (this.entriesMap.size > this.maxEntries || this.totalBytes > this.maxBytes) &&
      this.entriesMap.size > 1
    ) {
      let victimKey: K | undefined;
      let victimEntry: ByteBudgetLRUEntry<V> | undefined;

      for (const [k, entry] of this.entriesMap.entries()) {
        if (k === keepKey) continue;
        if (isPinned && isPinned(k, entry.value)) continue;
        victimKey = k;
        victimEntry = entry;
        break;
      }

      // Pass 2: If all remaining entries are pinned, still honor the strict byte/entry ceiling.
      if (victimKey === undefined) {
        for (const [k, entry] of this.entriesMap.entries()) {
          if (k === keepKey) continue;
          victimKey = k;
          victimEntry = entry;
          break;
        }
      }

      if (victimKey === undefined || !victimEntry) break;
      this.entriesMap.delete(victimKey);
      this.totalBytes = Math.max(0, this.totalBytes - victimEntry.byteSize);
      this.onEvict?.(victimKey, victimEntry.value, victimEntry.byteSize);
    }
  }

  delete(key: K): boolean {
    const existing = this.entriesMap.get(key);
    if (!existing) return false;
    this.entriesMap.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.byteSize);
    this.onEvict?.(key, existing.value, existing.byteSize);
    return true;
  }

  clear(): void {
    for (const [k, entry] of this.entriesMap.entries()) {
      this.onEvict?.(k, entry.value, entry.byteSize);
    }
    this.entriesMap.clear();
    this.totalBytes = 0;
  }

  *entries(): IterableIterator<[K, V]> {
    for (const [k, entry] of this.entriesMap.entries()) {
      yield [k, entry.value];
    }
  }

  *values(): IterableIterator<V> {
    for (const entry of this.entriesMap.values()) {
      yield entry.value;
    }
  }

  keys(): IterableIterator<K> {
    return this.entriesMap.keys();
  }
}

// MARK: - Lazily Loaded pdf.js Runtime

type PdfJsModule = typeof import('pdfjs-dist');
type PDFDocumentLoadingTask = import('pdfjs-dist/types/src/display/api').PDFDocumentLoadingTask;
type PDFDocumentProxy = import('pdfjs-dist/types/src/display/api').PDFDocumentProxy;
type RenderTask = import('pdfjs-dist/types/src/display/api').RenderTask;

let pdfJsPromise: Promise<PdfJsModule> | null = null;
let pdfJsBlobWorkerUrl: string | null = null;

/**
 * Resolves offline local URLs for `pdfjs-dist` v6 runtime assets (`cmaps/`, `standard_fonts/`,
 * `wasm/`, and `iccs/`) against `import.meta.env.BASE_URL` and `window.location.href` so the
 * pdf.js Web Worker always fetches bundled local assets in Web, subpath PWA, and Electron builds.
 */
export function getPdfJsAssetOptions(): {
  cMapUrl?: string;
  cMapPacked?: boolean;
  standardFontDataUrl?: string;
  wasmUrl?: string;
  iccUrl?: string;
} {
  if (typeof window === 'undefined' || !window.location?.href || window.location.href === 'about:blank') {
    return {};
  }
  const rawBase =
    (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  try {
    return {
      cMapUrl: new URL(`${base}pdfjs/cmaps/`, window.location.href).href,
      cMapPacked: true,
      standardFontDataUrl: new URL(`${base}pdfjs/standard_fonts/`, window.location.href).href,
      wasmUrl: new URL(`${base}pdfjs/wasm/`, window.location.href).href,
      iccUrl: new URL(`${base}pdfjs/iccs/`, window.location.href).href,
    };
  } catch {
    return {};
  }
}

/**
 * Shared `pdfjs-dist` loader across renderer, text index, and forms/security modules.
 *
 * Uses Mozilla's official `legacy/build/` entry points (`pdf.mjs` + `pdf.worker.min.mjs`)
 * which include built-in polyfills for ES2025/ES2026 APIs (`Uint8Array.prototype.toHex`,
 * `toBase64`/`fromBase64`, `Map.prototype.getOrInsert`/`getOrInsertComputed`, `Math.sumPrecise`,
 * `Promise.try`) required for Electron 35 (Chromium 134) on Windows/Linux and Safari/Firefox.
 *
 * On Electron custom protocols (`app://tissuebox/`), wraps the bundled worker script into a
 * same-origin `blob:` URL so Chromium's sandboxed module Worker loader always initializes cleanly
 * on Windows and Linux without hitting custom-scheme Worker restrictions.
 */
export async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      try {
        const [pdfjs, workerUrlMod] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ]);
        let workerSrc = workerUrlMod.default;
        if (
          workerSrc &&
          typeof window !== 'undefined' &&
          typeof fetch === 'function' &&
          typeof Blob !== 'undefined' &&
          typeof URL !== 'undefined' &&
          typeof URL.createObjectURL === 'function' &&
          window.location?.protocol &&
          window.location.protocol !== 'http:' &&
          window.location.protocol !== 'https:'
        ) {
          if (pdfJsBlobWorkerUrl) {
            workerSrc = pdfJsBlobWorkerUrl;
          } else {
            try {
              const absUrl = new URL(workerSrc, window.location.href).href;
              const resp = await fetch(absUrl);
              if (resp.ok) {
                const code = await resp.text();
                pdfJsBlobWorkerUrl = URL.createObjectURL(
                  new Blob([code], { type: 'text/javascript' })
                );
                workerSrc = pdfJsBlobWorkerUrl;
              }
            } catch {
              // Fall back to resolved URL if blob wrap is unavailable
            }
          }
        }
        if (pdfjs.GlobalWorkerOptions && workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
        }
        return pdfjs;
      } catch (err) {
        pdfJsPromise = null;
        diagnosticsLogger.log(
          'error',
          'pdf:loader',
          err instanceof Error ? err.message : String(err),
          err instanceof Error ? err.stack : undefined
        );
        throw err;
      }
    })();
  }
  return pdfJsPromise;
}

function isRenderCancellationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return name === 'RenderingCancelledException' || name === 'AbortException';
}

// MARK: - Ref-Counted Shared PDFDocumentProxy Registry

export interface SharedPDFDocumentHandle {
  readonly key: string;
  getDocument(): Promise<PDFDocumentProxy | null>;
  getPageAnnotations(pageIndex: number): Promise<unknown[]>;
  release(): void;
}

interface SharedPDFDocumentEntry {
  readonly key: string;
  refs: number;
  disposed: boolean;
  bytesProvider: (() => Uint8Array) | null;
  password?: string;
  loadingTask: PDFDocumentLoadingTask | null;
  docPromise: Promise<PDFDocumentProxy> | null;
  docProxy: PDFDocumentProxy | null;
  annotationsCache: Map<number, Promise<unknown[]>>;
}

const sharedPDFDocuments = new Map<string, SharedPDFDocumentEntry>();

function getOrCreateSharedDocumentEntry(
  key: string,
  bytesProvider: () => Uint8Array,
  password?: string
): SharedPDFDocumentEntry {
  const existing = sharedPDFDocuments.get(key);
  if (existing && !existing.disposed) {
    existing.refs += 1;
    if (!existing.password && password) {
      existing.password = password;
    }
    return existing;
  }

  const entry: SharedPDFDocumentEntry = {
    key,
    refs: 1,
    disposed: false,
    bytesProvider,
    password,
    loadingTask: null,
    docPromise: null,
    docProxy: null,
    annotationsCache: new Map(),
  };
  sharedPDFDocuments.set(key, entry);
  return entry;
}

async function resolveSharedDocument(entry: SharedPDFDocumentEntry): Promise<PDFDocumentProxy | null> {
  if (entry.disposed) return null;
  if (entry.docProxy) return entry.docProxy;
  if (!entry.docPromise) {
    entry.docPromise = (async () => {
      const pdfjs = await loadPdfJs();
      if (entry.disposed) throw new Error('disposed');
      const rawBytes = entry.bytesProvider ? entry.bytesProvider() : new Uint8Array(0);
      if (rawBytes.byteLength === 0) {
        throw new Error('empty-pdf');
      }
      // Copy bytes so pdf.js worker transfer doesn't detach the caller's buffer.
      const dataCopy = new Uint8Array(rawBytes.byteLength);
      dataCopy.set(rawBytes);

      const loadingTask = pdfjs.getDocument({
        data: dataCopy,
        ...getPdfJsAssetOptions(),
        ...(entry.password ? { password: entry.password } : {}),
      });
      entry.loadingTask = loadingTask;
      const proxy = await loadingTask.promise;
      if (entry.disposed) {
        void loadingTask.destroy();
        throw new Error('disposed');
      }
      entry.docProxy = proxy;
      // Release closure holding source base64/bytes now that pdf.js owns the parsed document.
      entry.bytesProvider = null;
      return proxy;
    })();
  }

  try {
    return await entry.docPromise;
  } catch (err) {
    entry.docPromise = null;
    entry.loadingTask = null;
    if (!entry.disposed && !(err instanceof Error && err.message === 'empty-pdf')) {
      console.warn('[SharedPDFDocument] Failed to load PDF document:', err);
      diagnosticsLogger.log(
        'error',
        'pdf:shared-doc',
        err instanceof Error ? err.message : String(err),
        err instanceof Error ? err.stack : undefined
      );
    }
    return null;
  }
}

async function getSharedPageAnnotations(
  entry: SharedPDFDocumentEntry,
  pageIndex: number
): Promise<unknown[]> {
  if (entry.disposed || pageIndex < 0) return [];
  const cached = entry.annotationsCache.get(pageIndex);
  if (cached) {
    entry.annotationsCache.delete(pageIndex);
    entry.annotationsCache.set(pageIndex, cached);
    return cached;
  }

  const promise = (async (): Promise<unknown[]> => {
    const doc = await resolveSharedDocument(entry);
    if (!doc || entry.disposed || pageIndex >= doc.numPages) return [];
    const page = await doc.getPage(pageIndex + 1);
    if (entry.disposed) return [];
    const annots = await page.getAnnotations({ intent: 'display' }).catch(() => [] as unknown[]);
    return Array.isArray(annots) ? annots : [];
  })();

  entry.annotationsCache.set(pageIndex, promise);
  while (entry.annotationsCache.size > MAX_CACHED_PAGE_ANNOTATIONS) {
    const oldest = entry.annotationsCache.keys().next().value;
    if (oldest === undefined) break;
    entry.annotationsCache.delete(oldest);
  }
  return promise;
}

function releaseSharedDocumentEntry(entry: SharedPDFDocumentEntry): void {
  if (entry.disposed) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;

  entry.disposed = true;
  if (sharedPDFDocuments.get(entry.key) === entry) {
    sharedPDFDocuments.delete(entry.key);
  }
  entry.bytesProvider = null;
  entry.annotationsCache.clear();
  if (entry.docProxy) {
    void entry.docProxy.cleanup().catch(() => {});
    entry.docProxy = null;
  }
  if (entry.loadingTask) {
    void entry.loadingTask.destroy().catch(() => {});
    entry.loadingTask = null;
  }
  entry.docPromise = null;
}

function createSharedHandle(entry: SharedPDFDocumentEntry): SharedPDFDocumentHandle {
  let released = false;
  return {
    key: entry.key,
    getDocument: () => (released ? Promise.resolve(null) : resolveSharedDocument(entry)),
    getPageAnnotations: (pageIndex: number) =>
      released ? Promise.resolve([]) : getSharedPageAnnotations(entry, pageIndex),
    release: () => {
      if (released) return;
      released = true;
      releaseSharedDocumentEntry(entry);
    },
  };
}

/**
 * Acquires a ref-counted handle to a single shared `PDFDocumentProxy` keyed by compact
 * content hash so `PDFPageTileCache`, `PDFTextIndex`, and `pdfFormsAndSecurity` share ONE
 * parsed PDF.js document and ONE base64 decode per open PDF.
 */
export function acquireSharedPDFDocument(
  pdfDataBase64: string,
  password?: string
): SharedPDFDocumentHandle {
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const resolvedPassword = password ?? getPDFSessionPassword(pdfDataBase64);
  const entry = getOrCreateSharedDocumentEntry(
    key,
    () => (pdfDataBase64 ? base64ToBytes(pdfDataBase64) : new Uint8Array(0)),
    resolvedPassword
  );
  return createSharedHandle(entry);
}

/**
 * Acquires a ref-counted handle to a shared `PDFDocumentProxy` directly from raw `Uint8Array`
 * bytes without any Base64 round-trip.
 */
export function acquireSharedPDFDocumentFromBytes(
  bytes: Uint8Array,
  password?: string
): SharedPDFDocumentHandle {
  const key = computePDFKeyFromBytes(bytes);
  const entry = getOrCreateSharedDocumentEntry(key, () => bytes, password);
  return createSharedHandle(entry);
}

/**
 * Renders a single PDF page onto a freshly allocated, uncached `<canvas>` from an open
 * `PDFDocumentProxy`. Callers own the returned canvas and may filter/mutate it in-place safely.
 */
export async function renderPDFPageCanvasFromDoc(
  doc: PDFDocumentProxy,
  pageIndex: number,
  targetWidth: number,
  options?: { willReadFrequently?: boolean }
): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined') return null;
  if (pageIndex < 0 || pageIndex >= doc.numPages) return null;
  try {
    const pdfjs = await loadPdfJs();
    const page = await doc.getPage(pageIndex + 1);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.max(0.05, Math.min(targetWidth / Math.max(baseVp.width, 1), 4));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));

    const ctx = options?.willReadFrequently
      ? canvas.getContext('2d', { willReadFrequently: true })
      : canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const task = page.render({
      canvasContext: ctx,
      canvas,
      viewport,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
    });
    await task.promise;
    page.cleanup?.();
    return canvas;
  } catch (err) {
    if (!isRenderCancellationError(err)) {
      console.warn(`[PDFPageTileCache] Failed to render snapshot for page ${pageIndex + 1}:`, err);
    }
    return null;
  }
}

/**
 * Fast, workerless extraction of PDF page dimensions (in PDF points) via lazily loaded `pdf-lib`,
 * with automatic fallback to `pdfjs-dist` when `pdf-lib` throws (e.g. encrypted or xref-stream
 * edge cases) or yields zero/invalid dimensions.
 * Respects CropBox (falling back to MediaBox) and 90°/270° page rotation.
 * Works identically in browser and headless Node/Vitest environments.
 */
export async function extractPDFPageSizes(
  bytes: Uint8Array,
  password?: string
): Promise<PDFPageSize[]> {
  try {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = doc.getPages();
    if (pages.length > 0) {
      const sizes = pages.map((page) => {
        const crop = page.getCropBox();
        const media = page.getMediaBox();
        const rawW = crop && crop.width > 0 ? crop.width : media.width;
        const rawH = crop && crop.height > 0 ? crop.height : media.height;
        const rot = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;
        if (rot === 90 || rot === 270) {
          return { width: rawH, height: rawW };
        }
        return { width: rawW, height: rawH };
      });
      if (
        sizes.every(
          (s) =>
            Number.isFinite(s.width) &&
            Number.isFinite(s.height) &&
            s.width > 0 &&
            s.height > 0
        )
      ) {
        return sizes;
      }
    }
  } catch {
    // Fall through to pdfjs-dist fallback below
  }

  const pdfjs = await loadPdfJs();
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);
  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    ...getPdfJsAssetOptions(),
    ...(password ? { password } : {}),
  });
  let proxy: PDFDocumentProxy | null = null;
  try {
    proxy = await loadingTask.promise;
    const sizes: PDFPageSize[] = [];
    for (let i = 1; i <= proxy.numPages; i++) {
      const page = await proxy.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const w = Number.isFinite(vp.width) && vp.width > 0 ? vp.width : 612;
      const h = Number.isFinite(vp.height) && vp.height > 0 ? vp.height : 792;
      sizes.push({ width: w, height: h });
    }
    return sizes;
  } finally {
    if (proxy) {
      await proxy.cleanup().catch(() => {});
    }
    await loadingTask.destroy().catch(() => {});
  }
}

export function quantizePDFZoomBucket(targetScale: number): number {
  const safe = Math.max(0.1, targetScale);
  for (const b of ZOOM_BUCKETS) {
    if (safe <= b + 0.01) return b;
  }
  return ZOOM_BUCKETS[ZOOM_BUCKETS.length - 1];
}

export interface CachedPDFTile {
  canvas: HTMLCanvasElement;
  bucket: number;
  isExact: boolean;
}

interface TileCacheEntry {
  pageIndex: number;
  bucket: number;
  canvas: HTMLCanvasElement;
}

interface TileRenderJob {
  key: string;
  pageIndex: number;
  bucket: number;
  priority: number;
  callbacks: Set<() => void>;
  started: boolean;
  cancelled: boolean;
  renderTask: RenderTask | null;
  cancel: () => void;
}

interface ThumbRenderJob {
  pageIndex: number;
  callbacks: Set<(dataUrl: string) => void>;
}

/**
 * Zoom-aware byte-budgeted LRU tile + thumbnail renderer backed by the shared `PDFDocumentProxy`.
 */
export class PDFPageTileCache {
  private readonly sharedDoc: SharedPDFDocumentHandle;
  private disposed = false;

  private readonly tiles: ByteBudgetLRU<string, TileCacheEntry>;
  private readonly inFlightTiles = new Map<string, TileRenderJob>();
  private readonly tileQueue: TileRenderJob[] = [];
  private activeTileRenders = 0;
  private pinnedPages = new Set<number>();

  private readonly thumbnails: ByteBudgetLRU<number, string>;
  private readonly inFlightThumbs = new Map<number, ThumbRenderJob>();
  private readonly thumbQueue: ThumbRenderJob[] = [];
  private activeThumbRenders = 0;

  private outlineCache: PDFOutlineItem[] | null = null;
  private outlinePromise: Promise<PDFOutlineItem[]> | null = null;

  constructor(
    pdfDataBase64: string,
    options?: {
      maxTileEntries?: number;
      maxTileBytes?: number;
      maxThumbnailEntries?: number;
      maxThumbnailBytes?: number;
    }
  ) {
    this.sharedDoc = acquireSharedPDFDocument(pdfDataBase64);
    this.tiles = new ByteBudgetLRU<string, TileCacheEntry>({
      maxEntries: options?.maxTileEntries ?? DEFAULT_MAX_TILE_LRU_ENTRIES,
      maxBytes: options?.maxTileBytes ?? DEFAULT_MAX_TILE_LRU_BYTES,
      onEvict: (_k, entry) => {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      },
    });
    this.thumbnails = new ByteBudgetLRU<number, string>({
      maxEntries: options?.maxThumbnailEntries ?? DEFAULT_MAX_THUMBNAIL_LRU_ENTRIES,
      maxBytes: options?.maxThumbnailBytes ?? DEFAULT_MAX_THUMBNAIL_LRU_BYTES,
    });
  }

  private async ensureDocument(): Promise<PDFDocumentProxy | null> {
    if (this.disposed) return null;
    return this.sharedDoc.getDocument();
  }

  private tileKey(pageIndex: number, bucket: number): string {
    return `${pageIndex}@${bucket}`;
  }

  private putTile(key: string, pageIndex: number, bucket: number, canvas: HTMLCanvasElement): void {
    const byteSize = Math.max(4, canvas.width * canvas.height * 4);
    this.tiles.set(
      key,
      { pageIndex, bucket, canvas },
      byteSize,
      (_k, entry) => this.pinnedPages.has(entry.pageIndex)
    );
  }

  getCacheStats(): {
    tileCount: number;
    tileBytes: number;
    thumbnailCount: number;
    thumbnailBytes: number;
  } {
    return {
      tileCount: this.tiles.size,
      tileBytes: this.tiles.bytes,
      thumbnailCount: this.thumbnails.size,
      thumbnailBytes: this.thumbnails.bytes,
    };
  }

  /**
   * Synchronously returns the best already-rendered tile for `pageIndex` at `targetScale`
   * (exact bucket match preferred, otherwise nearest cached bucket) so zoom/pan never flashes.
   */
  getBestCachedTile(pageIndex: number, targetScale: number): CachedPDFTile | null {
    const targetBucket = quantizePDFZoomBucket(targetScale);
    const exactKey = this.tileKey(pageIndex, targetBucket);
    const exact = this.tiles.get(exactKey);
    if (exact) {
      return { canvas: exact.canvas, bucket: exact.bucket, isExact: true };
    }

    let best: { key: string; bucket: number; canvas: HTMLCanvasElement; diff: number } | null = null;
    for (const [k, entry] of this.tiles.entries()) {
      if (entry.pageIndex !== pageIndex) continue;
      const diff = Math.abs(entry.bucket - targetBucket);
      if (
        !best ||
        diff < best.diff ||
        (diff === best.diff && entry.bucket > best.bucket)
      ) {
        best = { key: k, bucket: entry.bucket, canvas: entry.canvas, diff };
      }
    }
    if (!best) return null;
    this.tiles.touch(best.key);
    return { canvas: best.canvas, bucket: best.bucket, isExact: false };
  }

  /**
   * Cancels queued or in-flight tile renders for pages outside `keepPages` or superseded zoom buckets.
   */
  cancelStaleRenders(keepPages: Iterable<number>, targetScale: number): void {
    const keepSet = keepPages instanceof Set ? keepPages : new Set(keepPages);
    const targetBucket = quantizePDFZoomBucket(targetScale);

    for (const [key, job] of Array.from(this.inFlightTiles.entries())) {
      if (!keepSet.has(job.pageIndex) || job.bucket !== targetBucket) {
        job.cancel();
        this.inFlightTiles.delete(key);
      }
    }
    for (let i = this.tileQueue.length - 1; i >= 0; i--) {
      if (this.tileQueue[i].cancelled) {
        this.tileQueue.splice(i, 1);
      }
    }
  }

  /**
   * Requests an asynchronous high-DPI render for `pageIndex` at `targetScale`.
   * Deduplicates concurrent requests for the same `(pageIndex, bucket)` key and bounds
   * concurrent PDF.js page renders (visible pages prioritized ahead of prefetch).
   */
  requestRender(
    pageIndex: number,
    targetScale: number,
    onReady: () => void,
    priority = 1
  ): void {
    if (this.disposed || typeof document === 'undefined') return;
    const bucket = quantizePDFZoomBucket(targetScale);
    const key = this.tileKey(pageIndex, bucket);
    if (this.tiles.has(key)) {
      this.tiles.touch(key);
      return;
    }

    const existing = this.inFlightTiles.get(key);
    if (existing) {
      existing.callbacks.add(onReady);
      if (priority > existing.priority) {
        existing.priority = priority;
      }
      return;
    }

    const job: TileRenderJob = {
      key,
      pageIndex,
      bucket,
      priority,
      callbacks: new Set<() => void>([onReady]),
      started: false,
      cancelled: false,
      renderTask: null,
      cancel: () => {
        job.cancelled = true;
        try {
          job.renderTask?.cancel();
        } catch {
          // ignore
        }
      },
    };
    this.inFlightTiles.set(key, job);
    this.tileQueue.push(job);
    this.pumpTileQueue();
  }

  private pumpTileQueue(): void {
    if (this.disposed) return;
    while (this.activeTileRenders < MAX_CONCURRENT_TILE_RENDERS && this.tileQueue.length > 0) {
      // Pick highest-priority non-cancelled job (visible pages ahead of prefetch).
      let bestIdx = -1;
      for (let i = 0; i < this.tileQueue.length; i++) {
        const candidate = this.tileQueue[i];
        if (candidate.cancelled) {
          this.tileQueue.splice(i, 1);
          i--;
          continue;
        }
        if (bestIdx === -1 || candidate.priority > this.tileQueue[bestIdx].priority) {
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      const [job] = this.tileQueue.splice(bestIdx, 1);
      if (job.cancelled) continue;
      this.startTileJob(job);
    }
  }

  private startTileJob(job: TileRenderJob): void {
    job.started = true;
    this.activeTileRenders += 1;

    void (async () => {
      try {
        const [pdfjs, doc] = await Promise.all([loadPdfJs(), this.ensureDocument()]);
        if (!doc || job.cancelled || this.disposed) return;
        if (job.pageIndex < 0 || job.pageIndex >= doc.numPages) return;

        const page = await doc.getPage(job.pageIndex + 1);
        if (job.cancelled || this.disposed) return;

        const baseVp = page.getViewport({ scale: 1 });
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;
        let effectiveScale = job.bucket * dpr;
        const maxDim = Math.max(baseVp.width, baseVp.height, 1);
        if (maxDim * effectiveScale > MAX_TILE_DIMENSION_PX) {
          effectiveScale = MAX_TILE_DIMENSION_PX / maxDim;
        }
        const viewport = page.getViewport({ scale: effectiveScale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          canvas.width = 0;
          canvas.height = 0;
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        job.renderTask = page.render({
          canvasContext: ctx,
          canvas,
          viewport,
          annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
        });
        await job.renderTask.promise;
        if (job.cancelled || this.disposed) {
          canvas.width = 0;
          canvas.height = 0;
          page.cleanup?.();
          return;
        }

        this.putTile(job.key, job.pageIndex, job.bucket, canvas);
        page.cleanup?.();
        const cbs = Array.from(job.callbacks);
        for (const cb of cbs) cb();
      } catch (err) {
        if (!job.cancelled && !this.disposed && !isRenderCancellationError(err)) {
          console.warn(`[PDFPageTileCache] Failed to render page ${job.pageIndex + 1}:`, err);
        }
      } finally {
        if (this.inFlightTiles.get(job.key) === job) {
          this.inFlightTiles.delete(job.key);
        }
        this.activeTileRenders = Math.max(0, this.activeTileRenders - 1);
        this.pumpTileQueue();
      }
    })();
  }

  getCachedThumbnail(pageIndex: number): string | null {
    return this.thumbnails.get(pageIndex) ?? null;
  }

  /**
   * Background-prefetches neighboring pages (`max+1`, `min-1`, `max+2`) at `targetScale`
   * while cancelling stale offscreen / superseded-zoom renders on fast scroll/zoom.
   */
  prefetchAdjacentPages(visiblePages: number[], targetScale: number, pageCount: number): void {
    if (this.disposed || visiblePages.length === 0 || pageCount <= 1) return;
    this.pinnedPages = new Set(visiblePages);
    const first = visiblePages[0];
    const last = visiblePages[visiblePages.length - 1];
    const candidates = [last + 1, first - 1, last + 2].filter(
      (idx) => idx >= 0 && idx < pageCount
    );
    const keepSet = new Set<number>([...visiblePages, ...candidates]);
    this.cancelStaleRenders(keepSet, targetScale);

    const noop = () => {};
    for (const idx of candidates) {
      this.requestRender(idx, targetScale, noop, 0);
    }
  }

  /**
   * Lazily renders a small (~120px wide) JPEG thumbnail data URL (LRU + byte-budgeted)
   * with bounded concurrency so contact sheets & sidebars don't flood the worker.
   */
  requestThumbnail(pageIndex: number, onReady: (dataUrl: string) => void): void {
    if (this.disposed || typeof document === 'undefined') return;
    const hit = this.thumbnails.get(pageIndex);
    if (hit) {
      onReady(hit);
      return;
    }

    const existing = this.inFlightThumbs.get(pageIndex);
    if (existing) {
      existing.callbacks.add(onReady);
      return;
    }

    const job: ThumbRenderJob = {
      pageIndex,
      callbacks: new Set<(dataUrl: string) => void>([onReady]),
    };
    this.inFlightThumbs.set(pageIndex, job);
    this.thumbQueue.push(job);
    this.pumpThumbQueue();
  }

  private pumpThumbQueue(): void {
    if (this.disposed) return;
    while (this.activeThumbRenders < MAX_CONCURRENT_THUMB_RENDERS && this.thumbQueue.length > 0) {
      const job = this.thumbQueue.shift();
      if (!job) break;
      this.activeThumbRenders += 1;
      void (async () => {
        try {
          const canvas = await this.renderPageCanvas(job.pageIndex, THUMBNAIL_TARGET_WIDTH);
          if (!canvas || this.disposed) return;
          let dataUrl = '';
          try {
            dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          } catch {
            // fallback below
          }
          if (!dataUrl || dataUrl === 'data:,') {
            dataUrl = canvas.toDataURL('image/png');
          }
          canvas.width = 0;
          canvas.height = 0;
          this.thumbnails.set(job.pageIndex, dataUrl, dataUrl.length * 2);
          for (const cb of job.callbacks) cb(dataUrl);
        } catch {
          // ignore thumbnail render failures
        } finally {
          this.inFlightThumbs.delete(job.pageIndex);
          this.activeThumbRenders = Math.max(0, this.activeThumbRenders - 1);
          this.pumpThumbQueue();
        }
      })();
    }
  }

  /**
   * Renders a single page onto a dedicated, uncached `<canvas>` (never inserted into `this.tiles`).
   */
  async renderPageCanvas(
    pageIndex: number,
    targetWidth: number,
    options?: { willReadFrequently?: boolean }
  ): Promise<HTMLCanvasElement | null> {
    if (this.disposed || typeof document === 'undefined') return null;
    const doc = await this.ensureDocument();
    if (!doc || this.disposed) return null;
    const canvas = await renderPDFPageCanvasFromDoc(doc, pageIndex, targetWidth, options);
    if (this.disposed && canvas) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    return canvas;
  }

  /**
   * Lazily extracts and caches the hierarchical Table of Contents (outline) from the PDF via `pdfjs-dist`,
   * resolving destination pages in parallel chunks instead of serial worker round-trips.
   */
  async getOutline(): Promise<PDFOutlineItem[]> {
    if (this.disposed) return [];
    if (this.outlineCache !== null) return this.outlineCache;
    if (this.outlinePromise) return this.outlinePromise;

    this.outlinePromise = (async () => {
      try {
        const doc = await this.ensureDocument();
        if (!doc || this.disposed) return [];
        const raw = await doc.getOutline();
        if (!raw || raw.length === 0 || this.disposed) {
          this.outlineCache = [];
          return [];
        }

        const resolveDestPage = async (dest: string | unknown[] | null | undefined): Promise<number | null> => {
          if (!dest) return null;
          let resolved: unknown[] | null = null;
          if (typeof dest === 'string') {
            try {
              resolved = (await doc.getDestination(dest)) as unknown[] | null;
            } catch {
              resolved = null;
            }
          } else if (Array.isArray(dest)) {
            resolved = dest;
          }
          if (!resolved || resolved.length === 0) return null;
          const ref = resolved[0];
          if (typeof ref === 'number' && Number.isInteger(ref)) {
            return ref >= 0 && ref < doc.numPages ? ref : null;
          }
          if (ref && typeof ref === 'object') {
            try {
              const idx = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
              return Number.isInteger(idx) && idx >= 0 && idx < doc.numPages ? idx : null;
            } catch {
              return null;
            }
          }
          return null;
        };

        type RawOutlineNode = {
          title?: string;
          dest?: string | unknown[] | null;
          items?: RawOutlineNode[];
        };

        // Flatten tree to resolve all destinations in bounded parallel batches, then assemble hierarchy.
        interface FlatEntry {
          node: RawOutlineNode;
          item: PDFOutlineItem;
        }
        const flat: FlatEntry[] = [];

        const buildSkeleton = (
          nodes: RawOutlineNode[],
          prefix: string,
          depth: number
        ): PDFOutlineItem[] => {
          if (depth >= 16) return [];
          const out: PDFOutlineItem[] = [];
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (!node) continue;
            const id = prefix ? `${prefix}.${i}` : `${i}`;
            const item: PDFOutlineItem = {
              id,
              title: (node.title ?? '').trim() || 'Untitled',
              pageIndex: null,
              children:
                Array.isArray(node.items) && node.items.length > 0
                  ? buildSkeleton(node.items, id, depth + 1)
                  : [],
            };
            flat.push({ node, item });
            out.push(item);
          }
          return out;
        };

        const parsed = buildSkeleton(raw as unknown as RawOutlineNode[], '', 0);

        for (let start = 0; start < flat.length; start += OUTLINE_RESOLVE_BATCH_SIZE) {
          if (this.disposed) return [];
          const batch = flat.slice(start, start + OUTLINE_RESOLVE_BATCH_SIZE);
          await Promise.all(
            batch.map(async ({ node, item }) => {
              const pageIndex = await resolveDestPage(node.dest);
              item.pageIndex = pageIndex;
              if (!(node.title ?? '').trim() && pageIndex !== null) {
                item.title = `Page ${pageIndex + 1}`;
              }
            })
          );
        }

        this.outlineCache = parsed;
        return parsed;
      } catch {
        this.outlineCache = [];
        return [];
      } finally {
        this.outlinePromise = null;
      }
    })();

    return this.outlinePromise;
  }

  dispose(): void {
    this.disposed = true;
    for (const job of this.inFlightTiles.values()) {
      job.cancel();
    }
    this.inFlightTiles.clear();
    this.tileQueue.length = 0;
    this.inFlightThumbs.clear();
    this.thumbQueue.length = 0;
    this.pinnedPages.clear();
    this.tiles.clear();
    this.thumbnails.clear();
    this.sharedDoc.release();
  }
}

// Ref-counted shared cache keyed by compact PDF content hash (never retaining raw multi-MB base64 keys)
const sharedCaches = new Map<string, { cache: PDFPageTileCache; refs: number }>();

export function acquireSharedPDFTileCache(pdfDataBase64: string): PDFPageTileCache {
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const existing = sharedCaches.get(key);
  if (existing) {
    existing.refs += 1;
    return existing.cache;
  }
  const cache = new PDFPageTileCache(pdfDataBase64);
  sharedCaches.set(key, { cache, refs: 1 });
  return cache;
}

export function releaseSharedPDFTileCache(pdfDataBase64: string): void {
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const existing = sharedCaches.get(key);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.cache.dispose();
    sharedCaches.delete(key);
  }
}

/**
 * Renders a single PDF page to a dedicated, uncached canvas for Welcome screen board thumbnails,
 * reusing an active shared document when present or disposing cleanly afterward.
 */
export async function renderPDFPageSnapshot(
  pdfDataBase64: string,
  pageIndex: number,
  targetWidth: number
): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined' || !pdfDataBase64) return null;
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const existing = sharedCaches.get(key);
  if (existing) {
    return existing.cache.renderPageCanvas(pageIndex, targetWidth);
  }
  const handle = acquireSharedPDFDocument(pdfDataBase64);
  try {
    const doc = await handle.getDocument();
    if (!doc) return null;
    return await renderPDFPageCanvasFromDoc(doc, pageIndex, targetWidth);
  } finally {
    handle.release();
  }
}

/**
 * Renders a single PDF page directly from raw `Uint8Array` bytes onto a dedicated, uncached
 * `<canvas>` (never touching `PDFPageTileCache.tiles` or Base64 encoding).
 */
export async function renderPDFPageSnapshotFromBytes(
  pdfBytes: Uint8Array,
  pageIndex: number,
  targetWidth: number,
  options?: { password?: string; willReadFrequently?: boolean }
): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined' || !pdfBytes || pdfBytes.byteLength === 0) return null;
  const handle = acquireSharedPDFDocumentFromBytes(pdfBytes, options?.password);
  try {
    const doc = await handle.getDocument();
    if (!doc) return null;
    return await renderPDFPageCanvasFromDoc(doc, pageIndex, targetWidth, options);
  } finally {
    handle.release();
  }
}
