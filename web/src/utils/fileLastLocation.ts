import type { PDFCanvasDocument, PDFScrollMode, PDFZoomMode } from '../types/model';
import {
  clampPDFPageIndex,
  clampPDFViewport,
  PDF_MAX_SCALE,
  PDF_MIN_SCALE_FLOOR,
  pdfViewportForZoomMode,
} from '../engine/pdfLayout';

export interface PDFFileLastLocation {
  kind: 'pdf';
  pageIndex: number;
  centerX: number;
  centerY: number;
  scale: number;
  scrollMode?: PDFScrollMode;
  zoomMode?: PDFZoomMode;
  updatedAt: number;
}

export interface MarkdownFileLastLocation {
  kind: 'markdown';
  scrollRatio: number;
  scrollTop?: number;
  maxScroll?: number;
  editorScrollRatio?: number;
  editorSelectionStart?: number;
  updatedAt: number;
}

export interface CanvasFileLastLocation {
  kind: 'canvas';
  centerX: number;
  centerY: number;
  scale: number;
  updatedAt: number;
}

export type FileLastLocation =
  | PDFFileLastLocation
  | MarkdownFileLastLocation
  | CanvasFileLastLocation;

const STORAGE_KEY = 'tissuebox.fileLastLocations.v1';
const MAX_ENTRIES = 500;
const SAVE_DEBOUNCE_MS = 180;

const VALID_PDF_SCROLL_MODES = new Set<PDFScrollMode>([
  'continuous',
  'continuousHorizontal',
  'singlePage',
  'twoPage',
]);
const VALID_PDF_ZOOM_MODES = new Set<PDFZoomMode>(['fitWidth', 'fitHeight', 'free']);

let memoryMap: Map<string, FileLastLocation> | null = null;
const pendingSaves = new Map<string, FileLastLocation>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function sanitizeLocation(raw: unknown): FileLastLocation | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
      ? obj.updatedAt
      : Date.now();

  if (obj.kind === 'pdf') {
    const pageIndex =
      typeof obj.pageIndex === 'number' && Number.isFinite(obj.pageIndex)
        ? Math.max(0, Math.floor(obj.pageIndex))
        : 0;
    const centerX = typeof obj.centerX === 'number' && Number.isFinite(obj.centerX) ? obj.centerX : 0;
    const centerY = typeof obj.centerY === 'number' && Number.isFinite(obj.centerY) ? obj.centerY : 0;
    const scale =
      typeof obj.scale === 'number' && Number.isFinite(obj.scale)
        ? clamp(obj.scale, PDF_MIN_SCALE_FLOOR, PDF_MAX_SCALE)
        : 1;
    const scrollMode =
      typeof obj.scrollMode === 'string' && VALID_PDF_SCROLL_MODES.has(obj.scrollMode as PDFScrollMode)
        ? (obj.scrollMode as PDFScrollMode)
        : undefined;
    const zoomMode =
      typeof obj.zoomMode === 'string' && VALID_PDF_ZOOM_MODES.has(obj.zoomMode as PDFZoomMode)
        ? (obj.zoomMode as PDFZoomMode)
        : undefined;
    return {
      kind: 'pdf',
      pageIndex,
      centerX,
      centerY,
      scale,
      ...(scrollMode ? { scrollMode } : {}),
      ...(zoomMode ? { zoomMode } : {}),
      updatedAt,
    };
  }

  if (obj.kind === 'markdown') {
    const scrollRatio =
      typeof obj.scrollRatio === 'number' && Number.isFinite(obj.scrollRatio)
        ? clamp(obj.scrollRatio, 0, 1)
        : 0;
    const scrollTop =
      typeof obj.scrollTop === 'number' && Number.isFinite(obj.scrollTop)
        ? Math.max(0, obj.scrollTop)
        : undefined;
    const maxScroll =
      typeof obj.maxScroll === 'number' && Number.isFinite(obj.maxScroll)
        ? Math.max(0, obj.maxScroll)
        : undefined;
    const editorScrollRatio =
      typeof obj.editorScrollRatio === 'number' && Number.isFinite(obj.editorScrollRatio)
        ? clamp(obj.editorScrollRatio, 0, 1)
        : undefined;
    const editorSelectionStart =
      typeof obj.editorSelectionStart === 'number' && Number.isFinite(obj.editorSelectionStart)
        ? Math.max(0, Math.floor(obj.editorSelectionStart))
        : undefined;
    return {
      kind: 'markdown',
      scrollRatio,
      ...(scrollTop !== undefined ? { scrollTop } : {}),
      ...(maxScroll !== undefined ? { maxScroll } : {}),
      ...(editorScrollRatio !== undefined ? { editorScrollRatio } : {}),
      ...(editorSelectionStart !== undefined ? { editorSelectionStart } : {}),
      updatedAt,
    };
  }

  if (obj.kind === 'canvas') {
    if (
      typeof obj.centerX !== 'number' ||
      !Number.isFinite(obj.centerX) ||
      typeof obj.centerY !== 'number' ||
      !Number.isFinite(obj.centerY) ||
      typeof obj.scale !== 'number' ||
      !Number.isFinite(obj.scale)
    ) {
      return null;
    }
    return {
      kind: 'canvas',
      centerX: obj.centerX,
      centerY: obj.centerY,
      scale: clamp(obj.scale, 0.15, 8.0),
      updatedAt,
    };
  }

  return null;
}

function ensureLoaded(): Map<string, FileLastLocation> {
  if (memoryMap !== null) return memoryMap;
  const map = new Map<string, FileLastLocation>();
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') {
          for (const [id, val] of Object.entries(parsed)) {
            if (!id) continue;
            const clean = sanitizeLocation(val);
            if (clean) map.set(id, clean);
          }
        }
      }
    } catch {
      // Ignore corrupt or restricted storage
    }
  }
  memoryMap = map;
  return map;
}

function persistMap(map: Map<string, FileLastLocation>): void {
  // Evict oldest entries by Map insertion/touch order beyond MAX_ENTRIES
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  if (typeof localStorage === 'undefined') return;
  try {
    const obj: Record<string, FileLastLocation> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

/**
 * Loads the last remembered reading/viewing location for `boardId`, or `null` if none exists.
 */
export function loadFileLastLocation(boardId: string | null | undefined): FileLastLocation | null {
  if (!boardId) return null;
  const pending = pendingSaves.get(boardId);
  if (pending) return pending;
  const map = ensureLoaded();
  return map.get(boardId) ?? null;
}

/**
 * Immediately saves the last location for `boardId` into memory and persistent storage.
 */
export function saveFileLastLocation(boardId: string | null | undefined, loc: FileLastLocation): void {
  if (!boardId) return;
  const clean = sanitizeLocation(loc);
  if (!clean) return;
  pendingSaves.delete(boardId);
  const map = ensureLoaded();
  map.delete(boardId);
  map.set(boardId, clean);
  persistMap(map);
}

/**
 * Schedules a debounced save for `boardId` (coalescing rapid scroll/pan events).
 */
export function scheduleSaveFileLastLocation(
  boardId: string | null | undefined,
  loc: FileLastLocation
): void {
  if (!boardId) return;
  const clean = sanitizeLocation(loc);
  if (!clean) return;
  pendingSaves.set(boardId, clean);
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushPendingFileLocations();
  }, SAVE_DEBOUNCE_MS);
}

/**
 * Synchronously flushes any debounced last-location saves (call on board switch, close, or pagehide).
 */
export function flushPendingFileLocations(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingSaves.size === 0) return;
  const map = ensureLoaded();
  for (const [id, loc] of pendingSaves.entries()) {
    map.delete(id);
    map.set(id, loc);
  }
  pendingSaves.clear();
  persistMap(map);
}

/**
 * Removes any remembered location for a permanently deleted board.
 */
export function removeFileLastLocation(boardId: string | null | undefined): void {
  if (!boardId) return;
  pendingSaves.delete(boardId);
  const map = ensureLoaded();
  if (map.delete(boardId)) {
    persistMap(map);
  }
}

/**
 * Clears all remembered locations (used in tests).
 */
export function clearFileLastLocations(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pendingSaves.clear();
  memoryMap = new Map();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * Computes the restored screen viewport for a PDF document given a saved canvas-space location
 * and the current canvas viewport dimensions. Adapts seamlessly to window resizes, sidebar toggles,
 * deleted pages, or scroll-mode changes.
 */
export function computeRestoredPDFViewport(params: {
  doc: PDFCanvasDocument;
  saved: {
    pageIndex: number;
    centerX: number;
    centerY: number;
    scale: number;
    scrollMode?: PDFScrollMode;
    zoomMode?: PDFZoomMode;
  };
  canvasSize: { width: number; height: number };
  fallbackZoomMode: PDFZoomMode;
}): {
  pageIndex: number;
  viewport: { offsetX: number; offsetY: number; scale: number };
  zoomMode: PDFZoomMode;
} {
  const { doc, saved, canvasSize, fallbackZoomMode } = params;
  const pageIndex = clampPDFPageIndex(doc, saved.pageIndex);
  const zoomMode: PDFZoomMode = saved.zoomMode ?? fallbackZoomMode;

  // If the PDF's scroll mode changed since the location was recorded, fall back to fitting the saved page
  if (saved.scrollMode && saved.scrollMode !== doc.scrollMode) {
    return {
      pageIndex,
      viewport: pdfViewportForZoomMode(doc, zoomMode, pageIndex, canvasSize),
      zoomMode,
    };
  }

  const hasValidCoords =
    Number.isFinite(saved.centerX) &&
    Number.isFinite(saved.centerY) &&
    Number.isFinite(saved.scale) &&
    saved.scale > 0.05;
  if (!hasValidCoords) {
    return {
      pageIndex,
      viewport: pdfViewportForZoomMode(doc, zoomMode, pageIndex, canvasSize),
      zoomMode,
    };
  }

  let targetScale = clamp(saved.scale, PDF_MIN_SCALE_FLOOR, PDF_MAX_SCALE);
  if (zoomMode === 'fitWidth' || zoomMode === 'fitHeight') {
    // Recompute crisp fit scale for the current window size while preserving the exact reading spot
    const fitVp = pdfViewportForZoomMode(doc, zoomMode, pageIndex, canvasSize);
    targetScale = fitVp.scale;
  }

  const rawViewport = {
    offsetX: canvasSize.width / 2 - saved.centerX * targetScale,
    offsetY: canvasSize.height / 2 - saved.centerY * targetScale,
    scale: targetScale,
  };

  return {
    pageIndex,
    viewport: clampPDFViewport(doc, rawViewport, canvasSize, pageIndex),
    zoomMode,
  };
}

/**
 * Computes the restored Markdown scroll offset (px) for a container with current scrollable range `curMaxScroll`.
 * Uses exact `scrollTop` when the document layout height hasn't materially changed, otherwise maps proportionally via `scrollRatio`.
 */
export function computeRestoredMarkdownScrollTop(
  saved: Pick<MarkdownFileLastLocation, 'scrollRatio' | 'scrollTop' | 'maxScroll'>,
  curMaxScroll: number
): number {
  const safeMax = Math.max(0, Number.isFinite(curMaxScroll) ? curMaxScroll : 0);
  if (safeMax <= 0) return 0;
  if (
    typeof saved.scrollTop === 'number' &&
    Number.isFinite(saved.scrollTop) &&
    typeof saved.maxScroll === 'number' &&
    Number.isFinite(saved.maxScroll) &&
    saved.maxScroll > 0 &&
    Math.abs(safeMax - saved.maxScroll) <= 60
  ) {
    return clamp(saved.scrollTop, 0, safeMax);
  }
  return clamp(saved.scrollRatio, 0, 1) * safeMax;
}
