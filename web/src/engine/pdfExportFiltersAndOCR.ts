import { PDFDocument } from 'pdf-lib';
import type {
  PDFExportFilter,
  PDFNormalizedRect,
  PDFOCRTextBlock,
  PDFRedaction,
} from '../types/model';
import { generateId } from '../types/model';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  renderPDFPageSnapshot,
} from './pdfRenderer';
import { base64ToBytes, bytesToBase64 } from './wbCodec';

// ============================================================================
// Filtered PDF Export & Permanent Redaction Baking
// ============================================================================

export interface PDFExportFilterOptions {
  filter: PDFExportFilter;
  redactions: PDFRedaction[];
  bakeRedactions: boolean;
  onProgress?: (completedPages: number, totalPages: number) => void;
}

const MAX_RASTER_EDGE_PX = 3600;
const MAX_REDUCE_SIZE_EDGE_PX = 2200;

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

/**
 * Applies pixel-level color filter directly onto Canvas2D ImageData so output is 100% consistent
 * across Chrome, Firefox, and Safari/WebKit (even where `ctx.filter` is unsupported or differs).
 */
function applyPixelFilter(ctx: CanvasRenderingContext2D, width: number, height: number, filter: PDFExportFilter): void {
  if (filter === 'none' || filter === 'reduceSize') return;

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  if (filter === 'grayscale') {
    for (let i = 0; i < data.length; i += 4) {
      const lum = clampByte(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] + 0.5);
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
      data[i + 3] = 255;
    }
  } else if (filter === 'blackAndWhite') {
    // High-contrast B&W pass: snaps paper white to 255 and dark ink to 0 while preserving crisp anti-aliased edges.
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      let bw: number;
      if (lum >= 205) {
        bw = 255;
      } else if (lum <= 125) {
        bw = 0;
      } else {
        // Steep ramp across [125..205] keeps text sharp without jagged aliasing artifacts.
        bw = clampByte(((lum - 125) / 80) * 255 + 0.5);
      }
      data[i] = bw;
      data[i + 1] = bw;
      data[i + 2] = bw;
      data[i + 3] = 255;
    }
  } else if (filter === 'sepia') {
    // Standard W3C CSS `sepia(90%)` color matrix (`amount = 0.9`, `inv = 0.1`).
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const nr = 0.4537 * r + 0.6921 * g + 0.1701 * b;
      const ng = 0.3141 * r + 0.7174 * g + 0.1512 * b;
      const nb = 0.2448 * r + 0.4806 * g + 0.2179 * b;
      data[i] = clampByte(nr + 0.5);
      data[i + 1] = clampByte(ng + 0.5);
      data[i + 2] = clampByte(nb + 0.5);
      data[i + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

/**
 * Paints solid opaque `#000000` redaction rectangles (and optional subtle centered labels) directly
 * into the rasterized canvas pixels so zero underlying text or vectors survive.
 */
function paintBakedRedactions(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  redactions: PDFRedaction[]
): void {
  if (redactions.length === 0) return;

  ctx.save();
  for (const red of redactions) {
    const rx = red.rect.x * width;
    const ry = red.rect.y * height;
    const rw = red.rect.width * width;
    const rh = red.rect.height * height;
    if (rw <= 0.5 || rh <= 0.5) continue;

    ctx.fillStyle = '#000000';
    ctx.fillRect(rx, ry, rw, rh);

    const label = red.label?.trim();
    if (label) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();

      const maxWidth = Math.max(4, rw - 8);
      let fontSize = Math.max(8, Math.min(rh * 0.5, 30));
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", Helvetica, Arial, sans-serif`;
      const measured = ctx.measureText(label).width;
      if (measured > maxWidth && measured > 0) {
        fontSize = Math.max(7, fontSize * (maxWidth / measured));
        ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", Helvetica, Arial, sans-serif`;
      }

      ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, rx + rw / 2, ry + rh / 2);
      ctx.restore();
    }
  }
  ctx.restore();
}

async function encodeCanvasToImageBytes(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png',
  quality: number
): Promise<Uint8Array> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), mimeType, mimeType === 'image/jpeg' ? quality : undefined);
    });
    if (blob) {
      const buf = await blob.arrayBuffer();
      return new Uint8Array(buf);
    }
  }
  const dataUrl = canvas.toDataURL(mimeType, mimeType === 'image/jpeg' ? quality : undefined);
  return base64ToBytes(dataUrl);
}

/**
 * Applies Quartz-equivalent export filters (`reduceSize`, `grayscale`, `blackAndWhite`, `sepia`)
 * and/or permanently bakes redactions into PDF bytes.
 *
 * - Returns `pdfBytes` unchanged when `filter === 'none'` and no redactions are baked (zero quality loss).
 * - Preserves untouched vector pages via `copyPages` when `filter === 'none'` and a page has no redactions.
 * - For filtered or redacted pages, renders to an offscreen `<canvas>`, applies pixel filtering,
 *   paints solid `#000000` redaction boxes directly onto the pixels (permanently stripping underlying text),
 *   and embeds the flattened JPEG into the output PDF preserving exact PDF point dimensions.
 */
export async function applyExportFiltersAndRedactions(
  pdfBytes: Uint8Array,
  options: PDFExportFilterOptions
): Promise<Uint8Array> {
  const { filter, redactions, bakeRedactions, onProgress } = options;
  const shouldBake = bakeRedactions && redactions.length > 0;

  if (filter === 'none' && !shouldBake) {
    return pdfBytes;
  }
  if (pdfBytes.length === 0 || typeof document === 'undefined') {
    return pdfBytes;
  }

  const redactionsByPage = new Map<number, PDFRedaction[]>();
  if (shouldBake) {
    for (const r of redactions) {
      const list = redactionsByPage.get(r.pageIndex);
      if (list) list.push(r);
      else redactionsByPage.set(r.pageIndex, [r]);
    }
  }

  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();

  // Preserve core PDF metadata when rebuilding the document.
  const srcTitle = srcDoc.getTitle();
  const srcAuthor = srcDoc.getAuthor();
  const srcSubject = srcDoc.getSubject();
  const srcKeywords = srcDoc.getKeywords();
  const srcCreator = srcDoc.getCreator();
  if (srcTitle) outDoc.setTitle(srcTitle);
  if (srcAuthor) outDoc.setAuthor(srcAuthor);
  if (srcSubject) outDoc.setSubject(srcSubject);
  if (srcKeywords) outDoc.setKeywords([srcKeywords]);
  if (srcCreator) outDoc.setCreator(srcCreator);

  const srcPages = srcDoc.getPages();
  const totalPages = srcPages.length;
  const pdfBase64 = bytesToBase64(pdfBytes);

  // Acquire shared tile cache once so `renderPDFPageSnapshot` reuses a single pdf.js document across all pages.
  acquireSharedPDFTileCache(pdfBase64);
  try {
    for (let pageIndex = 0; pageIndex < totalPages; pageIndex++) {
      const pageRedactions = redactionsByPage.get(pageIndex) ?? [];
      const needsRaster = filter !== 'none' || pageRedactions.length > 0;

      if (!needsRaster) {
        const [copiedPage] = await outDoc.copyPages(srcDoc, [pageIndex]);
        outDoc.addPage(copiedPage);
        onProgress?.(pageIndex + 1, totalPages);
        continue;
      }

      const srcPage = srcPages[pageIndex];
      const crop = srcPage.getCropBox();
      const media = srcPage.getMediaBox();
      const rawW = crop && crop.width > 0 ? crop.width : media.width;
      const rawH = crop && crop.height > 0 ? crop.height : media.height;
      const rot = (((srcPage.getRotation()?.angle ?? 0) % 360) + 360) % 360;
      const pageWidth = Math.max(1, rot === 90 || rot === 270 ? rawH : rawW);
      const pageHeight = Math.max(1, rot === 90 || rot === 270 ? rawW : rawH);

      const hasRedactions = pageRedactions.length > 0;
      let desiredScale = 2.5;
      let maxEdge = MAX_RASTER_EDGE_PX;
      let jpegQuality = 0.88;

      if (filter === 'reduceSize') {
        desiredScale = hasRedactions ? 2.0 : 1.5;
        maxEdge = hasRedactions ? 2800 : MAX_REDUCE_SIZE_EDGE_PX;
        jpegQuality = hasRedactions ? 0.68 : 0.65;
      } else if (filter === 'none') {
        // Redaction baking only
        desiredScale = 2.5;
        maxEdge = MAX_RASTER_EDGE_PX;
        jpegQuality = 0.9;
      }

      const longestPt = Math.max(pageWidth, pageHeight, 1);
      const effectiveScale = Math.min(desiredScale, maxEdge / longestPt);
      const targetWidth = Math.max(64, Math.round(pageWidth * effectiveScale));

      const renderedCanvas = await renderPDFPageSnapshot(pdfBase64, pageIndex, targetWidth);
      if (!renderedCanvas) {
        // Fallback: only copy unmodified page if no redactions needed baking (never leak unredacted text).
        if (!hasRedactions) {
          const [copiedPage] = await outDoc.copyPages(srcDoc, [pageIndex]);
          outDoc.addPage(copiedPage);
        }
        onProgress?.(pageIndex + 1, totalPages);
        continue;
      }

      const outCanvas = document.createElement('canvas');
      outCanvas.width = renderedCanvas.width;
      outCanvas.height = renderedCanvas.height;
      const ctx = outCanvas.getContext('2d', { willReadFrequently: true });

      try {
        if (ctx) {
          // Composite on opaque white paper before filtering/JPEG encoding.
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
          ctx.drawImage(renderedCanvas, 0, 0);

          // Step 1: Apply requested color filter.
          applyPixelFilter(ctx, outCanvas.width, outCanvas.height, filter);

          // Step 2: Paint permanent `#000000` redaction boxes directly onto pixels.
          if (hasRedactions) {
            paintBakedRedactions(ctx, outCanvas.width, outCanvas.height, pageRedactions);
          }
        }

        const imageBytes = await encodeCanvasToImageBytes(outCanvas, 'image/jpeg', jpegQuality);
        const embedded = await outDoc.embedJpg(imageBytes);
        const outPage = outDoc.addPage([pageWidth, pageHeight]);
        outPage.drawImage(embedded, {
          x: 0,
          y: 0,
          width: pageWidth,
          height: pageHeight,
        });
      } finally {
        renderedCanvas.width = 0;
        renderedCanvas.height = 0;
        outCanvas.width = 0;
        outCanvas.height = 0;
      }

      onProgress?.(pageIndex + 1, totalPages);
    }
  } finally {
    releaseSharedPDFTileCache(pdfBase64);
  }

  return await outDoc.save({ useObjectStreams: true });
}

/**
 * Rough output byte-size estimate for UI previews in `PDFExportOptionsModal`.
 */
export function estimateFilteredPDFBytes(
  baseByteCount: number,
  pageCount: number,
  filter: PDFExportFilter,
  redactedPageCount: number,
  bakeRedactions: boolean
): number {
  if (baseByteCount <= 0) return 0;
  const safePages = Math.max(1, pageCount);
  const bakedPages = bakeRedactions ? Math.min(safePages, Math.max(0, redactedPageCount)) : 0;

  switch (filter) {
    case 'none': {
      if (bakedPages === 0) return baseByteCount;
      const untouchedRatio = (safePages - bakedPages) / safePages;
      return Math.max(Math.round(baseByteCount * untouchedRatio) + bakedPages * 320_000, 16_384);
    }
    case 'reduceSize':
      return Math.min(Math.round(baseByteCount * 0.45), Math.max(safePages * 115_000, 24_576));
    case 'grayscale':
      return Math.max(safePages * 240_000, Math.round(baseByteCount * 0.65));
    case 'blackAndWhite':
      return Math.max(safePages * 180_000, Math.round(baseByteCount * 0.55));
    case 'sepia':
      return Math.max(safePages * 310_000, Math.round(baseByteCount * 0.85));
  }
}

// ============================================================================
// Browser Print Helper
// ============================================================================

/**
 * Prints raw PDF bytes using a hidden `<iframe>` with Blob URL (and falls back cleanly
 * to opening a dedicated print tab if browser PDF iframe printing is blocked).
 */
export async function printPDFBytes(pdfBytes: Uint8Array, title?: string): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined' || pdfBytes.length === 0) {
    return false;
  }

  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const blobUrl = URL.createObjectURL(blob);

  const openFallbackWindow = (): boolean => {
    const popup = window.open(blobUrl, '_blank', 'noopener');
    window.setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, 60_000);
    return popup !== null;
  };

  return await new Promise<boolean>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';

    const previousTitle = document.title;
    let settled = false;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (title && document.title === title) {
        document.title = previousTitle;
      }
      iframe.remove();
      URL.revokeObjectURL(blobUrl);
    };

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const safetyTimer = window.setTimeout(() => {
      cleanup();
    }, 90_000);

    const loadTimeout = window.setTimeout(() => {
      if (!settled) {
        iframe.remove();
        window.clearTimeout(safetyTimer);
        finish(openFallbackWindow());
      }
    }, 8_000);

    iframe.onload = () => {
      window.clearTimeout(loadTimeout);
      if (settled) return;

      // Give the browser's embedded PDF viewer a brief tick to initialize before calling print().
      window.setTimeout(() => {
        if (settled) return;
        try {
          const win = iframe.contentWindow;
          if (!win) {
            iframe.remove();
            window.clearTimeout(safetyTimer);
            finish(openFallbackWindow());
            return;
          }

          if (title) {
            document.title = title;
          }

          const handleAfterPrint = () => {
            window.removeEventListener('afterprint', handleAfterPrint);
            window.clearTimeout(safetyTimer);
            window.setTimeout(cleanup, 1_500);
          };
          window.addEventListener('afterprint', handleAfterPrint, { once: true });

          win.focus();
          win.print();
          finish(true);
        } catch {
          iframe.remove();
          window.clearTimeout(safetyTimer);
          finish(openFallbackWindow());
        }
      }, 220);
    };

    iframe.onerror = () => {
      window.clearTimeout(loadTimeout);
      window.clearTimeout(safetyTimer);
      iframe.remove();
      finish(openFallbackWindow());
    };

    iframe.src = blobUrl;
    document.body.appendChild(iframe);
  });
}

// ============================================================================
// Web On-Demand Text Extraction & Optional Browser OCR Helper
// ============================================================================

type PdfJsModule = typeof import('pdfjs-dist');
let cachedPdfJs: Promise<PdfJsModule> | null = null;

async function loadPdfJsForOCR(): Promise<PdfJsModule> {
  if (!cachedPdfJs) {
    cachedPdfJs = (async () => {
      const [pdfjs, workerUrlMod] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
      ]);
      if (pdfjs.GlobalWorkerOptions && workerUrlMod.default) {
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;
      }
      return pdfjs;
    })();
  }
  return cachedPdfJs;
}

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL?: boolean;
}

function isTextItemLike(item: unknown): item is TextItemLike {
  if (!item || typeof item !== 'object') return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.str === 'string' &&
    Array.isArray(candidate.transform) &&
    candidate.transform.length >= 6
  );
}

function textItemToNormalizedRect(
  item: TextItemLike,
  viewportTransform: number[],
  viewportWidth: number,
  viewportHeight: number
): PDFNormalizedRect {
  const [t0, t1, t2, t3, t4, t5] = item.transform;
  const uLen = Math.hypot(t0, t1) || 1;
  const vLen = Math.hypot(t2, t3) || item.height || uLen || 12;
  const itemW = item.width > 0 ? item.width : Math.max(vLen * 0.5 * item.str.length, 4);

  const wx = (t0 / uLen) * itemW;
  const wy = (t1 / uLen) * itemW;

  const hasAscentVec = Math.hypot(t2, t3) > 1e-4;
  const hx = hasAscentVec ? t2 : (-t1 / uLen) * vLen;
  const hy = hasAscentVec ? t3 : (t0 / uLen) * vLen;

  const corners: [number, number][] = [
    [t4 - 0.18 * hx, t5 - 0.18 * hy],
    [t4 + wx - 0.18 * hx, t5 + wy - 0.18 * hy],
    [t4 + wx + 0.92 * hx, t5 + wy + 0.92 * hy],
    [t4 + 0.92 * hx, t5 + 0.92 * hy],
  ];

  const [va, vb, vc, vd, ve, vf] = viewportTransform;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const [px, py] of corners) {
    const sx = va * px + vc * py + ve;
    const sy = vb * px + vd * py + vf;
    if (sx < minX) minX = sx;
    if (sy < minY) minY = sy;
    if (sx > maxX) maxX = sx;
    if (sy > maxY) maxY = sy;
  }

  const safeW = Math.max(viewportWidth, 1);
  const safeH = Math.max(viewportHeight, 1);
  const x = clamp01(minX / safeW);
  const y = clamp01(minY / safeH);
  const right = clamp01(maxX / safeW);
  const bottom = clamp01(maxY / safeH);

  return {
    x,
    y,
    width: Math.max(0.002, right - x),
    height: Math.max(0.004, bottom - y),
  };
}

function mergeLineBlocks(pageIndex: number, rawBlocks: PDFOCRTextBlock[]): PDFOCRTextBlock[] {
  if (rawBlocks.length <= 1) return rawBlocks;

  const lines = groupOCRBlocksIntoLines(rawBlocks);
  const merged: PDFOCRTextBlock[] = [];

  for (const line of lines) {
    if (line.length === 0) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const parts: string[] = [];

    for (const blk of line) {
      const t = blk.text.trim();
      if (!t) continue;
      parts.push(t);
      minX = Math.min(minX, blk.rect.x);
      minY = Math.min(minY, blk.rect.y);
      maxX = Math.max(maxX, blk.rect.x + blk.rect.width);
      maxY = Math.max(maxY, blk.rect.y + blk.rect.height);
    }

    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!joined || !Number.isFinite(minX)) continue;
    merged.push({
      id: generateId(),
      pageIndex,
      text: joined,
      rect: {
        x: clamp01(minX),
        y: clamp01(minY),
        width: clamp01(maxX - minX),
        height: clamp01(maxY - minY),
      },
    });
  }

  return merged;
}

function groupOCRBlocksIntoLines(pageBlocks: PDFOCRTextBlock[]): PDFOCRTextBlock[][] {
  const sorted = [...pageBlocks].sort((a, b) => {
    if (a.rect.y !== b.rect.y) return a.rect.y - b.rect.y;
    return a.rect.x - b.rect.x;
  });

  const lines: PDFOCRTextBlock[][] = [];
  const lineMidYs: number[] = [];
  const lineHeights: number[] = [];

  for (const blk of sorted) {
    const midY = blk.rect.y + blk.rect.height * 0.5;
    const h = Math.max(blk.rect.height, 0.008);
    const lastIdx = lines.length - 1;

    if (lastIdx >= 0) {
      const tol = Math.max(0.008, Math.min(lineHeights[lastIdx], h) * 0.55);
      if (Math.abs(midY - lineMidYs[lastIdx]) <= tol) {
        lines[lastIdx].push(blk);
        const count = lines[lastIdx].length;
        lineMidYs[lastIdx] = (lineMidYs[lastIdx] * (count - 1) + midY) / count;
        lineHeights[lastIdx] = (lineHeights[lastIdx] * (count - 1) + h) / count;
        continue;
      }
    }

    lines.push([blk]);
    lineMidYs.push(midY);
    lineHeights.push(h);
  }

  for (const line of lines) {
    line.sort((a, b) => a.rect.x - b.rect.x);
  }
  return lines;
}

interface GlobalTesseractResult {
  data?: {
    lines?: Array<{
      text?: string;
      bbox?: { x0: number; y0: number; x1: number; y1: number };
    }>;
    words?: Array<{
      text?: string;
      bbox?: { x0: number; y0: number; x1: number; y1: number };
    }>;
  };
}

interface GlobalTesseractAPI {
  recognize?: (
    image: HTMLCanvasElement,
    lang?: string,
    options?: { logger?: (info: { status?: string; progress?: number }) => void }
  ) => Promise<GlobalTesseractResult>;
}

/**
 * Extracts selectable text from a PDF page via `pdf.js` `getTextContent()`, or if the page is a
 * scanned image with no embedded text layer, attempts optional browser `Tesseract` OCR when
 * available (without requiring a static `tesseract.js` dependency in the bundle).
 */
export async function extractOrRecognizePageText(
  pdfDataBase64: string,
  pageIndex: number,
  onStatus?: (msg: string) => void
): Promise<PDFOCRTextBlock[]> {
  if (!pdfDataBase64 || pageIndex < 0) {
    return [];
  }

  onStatus?.(`Reading text layer on page ${pageIndex + 1}…`);

  // Step 1: Extract embedded selectable text layer via pdf.js
  try {
    const pdfjs = await loadPdfJsForOCR();
    const bytes = base64ToBytes(pdfDataBase64);
    const dataCopy = new Uint8Array(bytes.byteLength);
    dataCopy.set(bytes);
    const loadingTask = pdfjs.getDocument({ data: dataCopy });

    try {
      const doc = await loadingTask.promise;
      if (pageIndex >= doc.numPages) {
        return [];
      }

      const page = await doc.getPage(pageIndex + 1);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const rawBlocks: PDFOCRTextBlock[] = [];
      for (const item of textContent.items) {
        if (!isTextItemLike(item)) continue;
        const trimmed = item.str.trim();
        if (!trimmed) continue;
        const rect = textItemToNormalizedRect(
          item,
          viewport.transform,
          viewport.width,
          viewport.height
        );
        rawBlocks.push({
          id: generateId(),
          pageIndex,
          text: trimmed,
          rect,
        });
      }

      if (rawBlocks.length > 0) {
        const merged = mergeLineBlocks(pageIndex, rawBlocks);
        onStatus?.(`Extracted ${merged.length} text ${merged.length === 1 ? 'line' : 'lines'} from page ${pageIndex + 1}.`);
        return merged;
      }
    } finally {
      void loadingTask.destroy();
    }
  } catch {
    // Fall through to OCR check if pdf.js text extraction fails.
  }

  // Step 2: Scanned / image-only page — check for an optional runtime browser Tesseract worker.
  if (typeof document === 'undefined') {
    onStatus?.('Scanned page OCR requires a browser canvas or the native macOS/iPadOS Tissue Box app.');
    return [];
  }

  const globalScope = globalThis as unknown as { Tesseract?: GlobalTesseractAPI };
  const tesseract = globalScope.Tesseract;

  if (tesseract && typeof tesseract.recognize === 'function') {
    onStatus?.(`Running browser OCR on scanned page ${pageIndex + 1}…`);
    const canvas = await renderPDFPageSnapshot(pdfDataBase64, pageIndex, 2000);
    if (!canvas) {
      onStatus?.('Could not render page image for OCR.');
      return [];
    }

    try {
      const result = await tesseract.recognize(canvas, 'eng', {
        logger: (info) => {
          if (info.status && typeof info.progress === 'number') {
            onStatus?.(`OCR (${Math.round(info.progress * 100)}%): ${info.status}`);
          }
        },
      });

      const entries = result.data?.lines?.length ? result.data.lines : result.data?.words ?? [];
      const w = Math.max(canvas.width, 1);
      const h = Math.max(canvas.height, 1);
      const blocks: PDFOCRTextBlock[] = [];

      for (const entry of entries) {
        const text = (entry.text ?? '').trim();
        const bbox = entry.bbox;
        if (!text || !bbox) continue;
        const x = clamp01(bbox.x0 / w);
        const y = clamp01(bbox.y0 / h);
        const width = clamp01((bbox.x1 - bbox.x0) / w);
        const height = clamp01((bbox.y1 - bbox.y0) / h);
        if (width <= 0 || height <= 0) continue;
        blocks.push({
          id: generateId(),
          pageIndex,
          text,
          rect: { x, y, width, height },
        });
      }

      onStatus?.(
        blocks.length > 0
          ? `Recognized ${blocks.length} text ${blocks.length === 1 ? 'block' : 'blocks'} via browser OCR.`
          : 'No text was detected on this page.'
      );
      return blocks;
    } catch {
      onStatus?.('Browser OCR worker encountered an error while processing this page.');
      return [];
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  // Honest, clean fallback when page is scanned and no browser OCR worker is attached.
  onStatus?.(
    'This page has no embedded text layer (scanned image). On-device Vision OCR is built into the native macOS & iPadOS Tissue Box apps, or attach a Tesseract.js worker on web.'
  );
  return [];
}

/**
 * Sorts recognized OCR blocks in reading order (page -> visual lines top-to-bottom -> left-to-right)
 * and joins them into clean copyable text.
 */
export function copyAllRecognizedText(blocks: PDFOCRTextBlock[]): string {
  if (blocks.length === 0) return '';

  const byPage = new Map<number, PDFOCRTextBlock[]>();
  for (const blk of blocks) {
    const list = byPage.get(blk.pageIndex);
    if (list) list.push(blk);
    else byPage.set(blk.pageIndex, [blk]);
  }

  const pageIndices = Array.from(byPage.keys()).sort((a, b) => a - b);
  const pageStrings: string[] = [];

  for (const pageIndex of pageIndices) {
    const lines = groupOCRBlocksIntoLines(byPage.get(pageIndex) ?? []);
    const joined = lines
      .map((line) =>
        line
          .map((b) => b.text.trim())
          .filter((s) => s.length > 0)
          .join(' ')
      )
      .filter((s) => s.length > 0)
      .join('\n');
    if (joined) {
      pageStrings.push(joined);
    }
  }

  return pageStrings.join('\n\n');
}
