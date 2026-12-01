import { PDFDocument } from 'pdf-lib';
import type { PDFOutlineItem, PDFPageSize } from '../types/model';
import { diagnosticsLogger } from '../utils/diagnosticsLogger';
import { base64ToBytes } from './wbCodec';

const ZOOM_BUCKETS = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0] as const;
const MAX_TILE_LRU_ENTRIES = 14;
const MAX_TILE_DIMENSION_PX = 4096;
const THUMBNAIL_TARGET_WIDTH = 120;

const sessionPDFPasswords = new Map<string, string>();

/** Stores a verified in-memory password for an encrypted PDF base64 payload during this session only. */
export function setPDFSessionPassword(pdfDataBase64: string, password: string): void {
  if (!pdfDataBase64 || !password) return;
  sessionPDFPasswords.set(pdfDataBase64, password);
}

/** Retrieves any verified in-memory session password for an encrypted PDF base64 payload. */
export function getPDFSessionPassword(pdfDataBase64: string): string | undefined {
  return sessionPDFPasswords.get(pdfDataBase64);
}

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

/**
 * Fast, workerless extraction of PDF page dimensions (in PDF points) via `pdf-lib`,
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

interface InFlightTask {
  callbacks: Set<() => void>;
  cancel: () => void;
}

/**
 * Zoom-aware LRU tile + thumbnail renderer backed by lazily loaded `pdfjs-dist`.
 */
export class PDFPageTileCache {
  private readonly pdfKey: string;
  private readonly pdfBytes: Uint8Array;
  private loadingTask: PDFDocumentLoadingTask | null = null;
  private docPromise: Promise<PDFDocumentProxy> | null = null;
  private docProxy: PDFDocumentProxy | null = null;
  private disposed = false;

  // Map insertion order is LRU order (oldest first, most-recent last).
  private readonly tiles = new Map<string, { pageIndex: number; bucket: number; canvas: HTMLCanvasElement }>();
  private readonly inFlightTiles = new Map<string, InFlightTask>();

  private readonly thumbnails = new Map<number, string>();
  private readonly inFlightThumbs = new Map<number, Set<(dataUrl: string) => void>>();
  private outlineCache: PDFOutlineItem[] | null = null;
  private outlinePromise: Promise<PDFOutlineItem[]> | null = null;

  constructor(pdfDataBase64: string) {
    this.pdfKey = pdfDataBase64;
    this.pdfBytes = base64ToBytes(pdfDataBase64);
  }

  private async ensureDocument(): Promise<PDFDocumentProxy | null> {
    if (this.disposed || this.pdfBytes.length === 0) return null;
    if (this.docProxy) return this.docProxy;
    if (!this.docPromise) {
      this.docPromise = (async () => {
        const pdfjs = await loadPdfJs();
        // Copy bytes so pdf.js worker transfer doesn't detach our buffer
        const dataCopy = new Uint8Array(this.pdfBytes.byteLength);
        dataCopy.set(this.pdfBytes);
        const password = getPDFSessionPassword(this.pdfKey);
        const loadingTask = pdfjs.getDocument({
          data: dataCopy,
          ...getPdfJsAssetOptions(),
          ...(password ? { password } : {}),
        });
        this.loadingTask = loadingTask;
        const proxy = await loadingTask.promise;
        if (this.disposed) {
          void loadingTask.destroy();
          throw new Error('disposed');
        }
        this.docProxy = proxy;
        return proxy;
      })();
    }
    try {
      return await this.docPromise;
    } catch (err) {
      // Reset failed promise so subsequent render requests can retry instead of staying blank
      this.docPromise = null;
      this.loadingTask = null;
      if (!this.disposed) {
        console.warn('[PDFPageTileCache] Failed to load PDF document:', err);
        diagnosticsLogger.log(
          'error',
          'pdf:tile-cache',
          err instanceof Error ? err.message : String(err),
          err instanceof Error ? err.stack : undefined
        );
      }
      return null;
    }
  }

  private tileKey(pageIndex: number, bucket: number): string {
    return `${pageIndex}@${bucket}`;
  }

  private touchTile(key: string): void {
    const existing = this.tiles.get(key);
    if (!existing) return;
    this.tiles.delete(key);
    this.tiles.set(key, existing);
  }

  private putTile(key: string, pageIndex: number, bucket: number, canvas: HTMLCanvasElement): void {
    if (this.tiles.has(key)) {
      this.tiles.delete(key);
    }
    this.tiles.set(key, { pageIndex, bucket, canvas });
    while (this.tiles.size > MAX_TILE_LRU_ENTRIES) {
      const oldestKey = this.tiles.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.tiles.get(oldestKey);
      if (evicted) {
        evicted.canvas.width = 0;
        evicted.canvas.height = 0;
      }
      this.tiles.delete(oldestKey);
    }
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
      this.touchTile(exactKey);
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
    this.touchTile(best.key);
    return { canvas: best.canvas, bucket: best.bucket, isExact: false };
  }

  /**
   * Requests an asynchronous high-DPI render for `pageIndex` at `targetScale`.
   * Deduplicates concurrent requests for the same `(pageIndex, bucket)` key.
   */
  requestRender(pageIndex: number, targetScale: number, onReady: () => void): void {
    if (this.disposed || typeof document === 'undefined') return;
    const bucket = quantizePDFZoomBucket(targetScale);
    const key = this.tileKey(pageIndex, bucket);
    if (this.tiles.has(key)) {
      this.touchTile(key);
      return;
    }

    const existing = this.inFlightTiles.get(key);
    if (existing) {
      existing.callbacks.add(onReady);
      return;
    }

    let renderTask: RenderTask | null = null;
    let cancelled = false;
    const callbacks = new Set<() => void>([onReady]);
    const taskRecord: InFlightTask = {
      callbacks,
      cancel: () => {
        cancelled = true;
        try {
          renderTask?.cancel();
        } catch {
          // ignore
        }
      },
    };
    this.inFlightTiles.set(key, taskRecord);

    void (async () => {
      try {
        const [pdfjs, doc] = await Promise.all([loadPdfJs(), this.ensureDocument()]);
        if (!doc || cancelled || this.disposed) return;
        if (pageIndex < 0 || pageIndex >= doc.numPages) return;

        const page = await doc.getPage(pageIndex + 1);
        if (cancelled || this.disposed) return;

        const baseVp = page.getViewport({ scale: 1 });
        const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;
        let effectiveScale = bucket * dpr;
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

        renderTask = page.render({
          canvasContext: ctx,
          canvas,
          viewport,
          annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
        });
        await renderTask.promise;
        if (cancelled || this.disposed) {
          canvas.width = 0;
          canvas.height = 0;
          return;
        }

        this.putTile(key, pageIndex, bucket, canvas);
        const cbs = Array.from(callbacks);
        for (const cb of cbs) cb();
      } catch (err) {
        if (!cancelled && !this.disposed && !isRenderCancellationError(err)) {
          console.warn(`[PDFPageTileCache] Failed to render page ${pageIndex + 1}:`, err);
        }
      } finally {
        if (this.inFlightTiles.get(key) === taskRecord) {
          this.inFlightTiles.delete(key);
        }
      }
    })();
  }

  getCachedThumbnail(pageIndex: number): string | null {
    return this.thumbnails.get(pageIndex) ?? null;
  }

  /**
   * Background-prefetches neighboring pages (`max+1`, `min-1`, `max+2`) at `targetScale`
   * so scrolling lands on already-rendered crisp tiles.
   */
  prefetchAdjacentPages(visiblePages: number[], targetScale: number, pageCount: number): void {
    if (this.disposed || visiblePages.length === 0 || pageCount <= 1) return;
    const first = visiblePages[0];
    const last = visiblePages[visiblePages.length - 1];
    const candidates = [last + 1, first - 1, last + 2].filter(
      (idx) => idx >= 0 && idx < pageCount
    );
    const noop = () => {};
    for (const idx of candidates) {
      this.requestRender(idx, targetScale, noop);
    }
  }

  /**
   * Lazily renders a small (~120px wide) PNG thumbnail data URL for the Pages popover.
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
      existing.add(onReady);
      return;
    }

    const cbs = new Set<(dataUrl: string) => void>([onReady]);
    this.inFlightThumbs.set(pageIndex, cbs);

    void (async () => {
      try {
        const canvas = await this.renderPageCanvas(pageIndex, THUMBNAIL_TARGET_WIDTH);
        if (!canvas || this.disposed) return;
        const dataUrl = canvas.toDataURL('image/png');
        canvas.width = 0;
        canvas.height = 0;
        this.thumbnails.set(pageIndex, dataUrl);
        for (const cb of cbs) cb(dataUrl);
      } catch {
        // ignore thumbnail render failures
      } finally {
        this.inFlightThumbs.delete(pageIndex);
      }
    })();
  }

  async renderPageCanvas(pageIndex: number, targetWidth: number): Promise<HTMLCanvasElement | null> {
    if (this.disposed || typeof document === 'undefined') return null;
    try {
      const [pdfjs, doc] = await Promise.all([loadPdfJs(), this.ensureDocument()]);
      if (!doc || this.disposed) return null;
      if (pageIndex < 0 || pageIndex >= doc.numPages) return null;

      const page = await doc.getPage(pageIndex + 1);
      if (this.disposed) return null;

      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.max(0.05, Math.min(targetWidth / Math.max(baseVp.width, 1), 4));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));

      const ctx = canvas.getContext('2d');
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
      if (this.disposed) {
        canvas.width = 0;
        canvas.height = 0;
        return null;
      }
      return canvas;
    } catch (err) {
      if (!this.disposed && !isRenderCancellationError(err)) {
        console.warn(`[PDFPageTileCache] Failed to render snapshot for page ${pageIndex + 1}:`, err);
      }
      return null;
    }
  }

  /**
   * Lazily extracts and caches the hierarchical Table of Contents (outline) from the PDF via `pdfjs-dist`.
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

        const walk = async (
          nodes: RawOutlineNode[],
          prefix: string,
          depth: number
        ): Promise<PDFOutlineItem[]> => {
          if (depth >= 16 || this.disposed) return [];
          const out: PDFOutlineItem[] = [];
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (!node) continue;
            const id = prefix ? `${prefix}.${i}` : `${i}`;
            const pageIndex = await resolveDestPage(node.dest);
            const children =
              Array.isArray(node.items) && node.items.length > 0
                ? await walk(node.items, id, depth + 1)
                : [];
            const rawTitle = (node.title ?? '').trim();
            const title =
              rawTitle || (pageIndex !== null ? `Page ${pageIndex + 1}` : 'Untitled');
            out.push({ id, title, pageIndex, children });
          }
          return out;
        };

        const parsed = await walk(raw as unknown as RawOutlineNode[], '', 0);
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
    for (const task of this.inFlightTiles.values()) {
      task.cancel();
    }
    this.inFlightTiles.clear();
    this.inFlightThumbs.clear();
    for (const entry of this.tiles.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.tiles.clear();
    this.thumbnails.clear();
    if (this.docProxy) {
      void this.docProxy.cleanup();
      this.docProxy = null;
    }
    if (this.loadingTask) {
      void this.loadingTask.destroy();
      this.loadingTask = null;
    }
    this.docPromise = null;
  }
}

// Ref-counted shared cache so CanvasStage and PagesPopover share one PDFDocumentProxy
const sharedCaches = new Map<string, { cache: PDFPageTileCache; refs: number }>();

export function acquireSharedPDFTileCache(pdfDataBase64: string): PDFPageTileCache {
  const existing = sharedCaches.get(pdfDataBase64);
  if (existing) {
    existing.refs += 1;
    return existing.cache;
  }
  const cache = new PDFPageTileCache(pdfDataBase64);
  sharedCaches.set(pdfDataBase64, { cache, refs: 1 });
  return cache;
}

export function releaseSharedPDFTileCache(pdfDataBase64: string): void {
  const existing = sharedCaches.get(pdfDataBase64);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.cache.dispose();
    sharedCaches.delete(pdfDataBase64);
  }
}

/**
 * Renders a single PDF page to a canvas for Welcome screen board thumbnails,
 * reusing an active shared cache when present or disposing cleanly afterward.
 */
export async function renderPDFPageSnapshot(
  pdfDataBase64: string,
  pageIndex: number,
  targetWidth: number
): Promise<HTMLCanvasElement | null> {
  if (typeof document === 'undefined' || !pdfDataBase64) return null;
  const existing = sharedCaches.get(pdfDataBase64);
  if (existing) {
    return existing.cache.renderPageCanvas(pageIndex, targetWidth);
  }
  const temp = new PDFPageTileCache(pdfDataBase64);
  try {
    return await temp.renderPageCanvas(pageIndex, targetWidth);
  } finally {
    temp.dispose();
  }
}
