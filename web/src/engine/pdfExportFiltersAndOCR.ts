import { PDFDocument } from 'pdf-lib';
import type {
  PDFExportFilter,
  PDFRedaction,
} from '../types/model';
import {
  acquireSharedPDFDocumentFromBytes,
  renderPDFPageCanvasFromDoc,
} from './pdfRenderer';
import { base64ToBytes } from './wbCodec';
import { getDesktopBridge } from '../utils/desktopBridge';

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

  // Open a single PDFDocumentProxy directly from raw Uint8Array bytes (zero Base64 round-trip!).
  const sharedDoc = acquireSharedPDFDocumentFromBytes(pdfBytes);
  try {
    const docProxy = await sharedDoc.getDocument();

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

      // Dedicated uncached export canvas (pre-filled with #ffffff and willReadFrequently: true).
      // Safe to filter & bake redactions in-place — NEVER touches PDFPageTileCache tiles.
      const renderedCanvas = docProxy
        ? await renderPDFPageCanvasFromDoc(docProxy, pageIndex, targetWidth, {
            willReadFrequently: true,
          })
        : null;
      if (!renderedCanvas) {
        // Fallback: only copy unmodified page if no redactions needed baking (never leak unredacted text).
        if (!hasRedactions) {
          const [copiedPage] = await outDoc.copyPages(srcDoc, [pageIndex]);
          outDoc.addPage(copiedPage);
        }
        onProgress?.(pageIndex + 1, totalPages);
        continue;
      }

      try {
        const ctx = renderedCanvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          // Step 1: Apply requested color filter directly in-place on the dedicated export canvas.
          applyPixelFilter(ctx, renderedCanvas.width, renderedCanvas.height, filter);

          // Step 2: Paint permanent `#000000` redaction boxes directly onto pixels.
          if (hasRedactions) {
            paintBakedRedactions(ctx, renderedCanvas.width, renderedCanvas.height, pageRedactions);
          }
        }

        const imageBytes = await encodeCanvasToImageBytes(renderedCanvas, 'image/jpeg', jpegQuality);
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
      }

      onProgress?.(pageIndex + 1, totalPages);
      if (totalPages > 1 && pageIndex + 1 < totalPages) {
        // Yield briefly between pages so progress UI stays responsive.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    sharedDoc.release();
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

  const desktop = getDesktopBridge();
  if (desktop) {
    return await desktop.printPDF(pdfBytes, title);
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
