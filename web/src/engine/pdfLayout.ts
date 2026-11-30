import type { PDFCanvasDocument, Point, Rect } from '../types/model';
import { rectContainsPoint, rectsIntersect } from './geometry';

export const PDF_MIN_SCALE_FLOOR = 0.15;
export const PDF_MAX_SCALE = 6.0;
export const PDF_DEFAULT_PAGE_GAP = 24;

export function clampPDFPageIndex(doc: PDFCanvasDocument, index: number): number {
  if (doc.pageSizes.length === 0) return 0;
  return Math.max(0, Math.min(Math.floor(index), doc.pageSizes.length - 1));
}

/**
 * Computes the canvas-space rectangle of PDF page `index`.
 * Matches Native contract byte-for-byte:
 * - x = -pageSizes[index].width / 2
 * - y = sum_{k=0..index-1}(pageSizes[k].height + doc.pageGap)
 * - width = pageSizes[index].width, height = pageSizes[index].height
 */
export function pdfPageRect(doc: PDFCanvasDocument, index: number): Rect {
  if (index < 0 || index >= doc.pageSizes.length) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  let y = 0;
  for (let k = 0; k < index; k++) {
    y += doc.pageSizes[k].height + doc.pageGap;
  }
  const sz = doc.pageSizes[index];
  return {
    x: -sz.width / 2,
    y,
    width: sz.width,
    height: sz.height,
  };
}

/**
 * Computes the union bounding box of all vertically stacked PDF pages.
 */
export function pdfTotalBounds(doc: PDFCanvasDocument): Rect {
  const count = doc.pageSizes.length;
  if (count === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let maxW = 0;
  let totalH = 0;
  for (let i = 0; i < count; i++) {
    const sz = doc.pageSizes[i];
    if (sz.width > maxW) maxW = sz.width;
    totalH += sz.height;
    if (i < count - 1) totalH += doc.pageGap;
  }
  return {
    x: -maxW / 2,
    y: 0,
    width: maxW,
    height: totalH,
  };
}

/**
 * Returns the eligible page index containing `pt`, or `null` if `pt` lies in dead desk/gutter space.
 * In `'singlePage'` mode, ONLY checks `activeSinglePage`.
 */
export function pdfPageIndexAtPoint(
  doc: PDFCanvasDocument,
  pt: Point,
  activeSinglePage: number
): number | null {
  if (doc.pageSizes.length === 0) return null;
  if (doc.scrollMode === 'singlePage') {
    const idx = clampPDFPageIndex(doc, activeSinglePage);
    return rectContainsPoint(pdfPageRect(doc, idx), pt) ? idx : null;
  }
  for (let i = 0; i < doc.pageSizes.length; i++) {
    if (rectContainsPoint(pdfPageRect(doc, i), pt)) {
      return i;
    }
  }
  return null;
}

/**
 * Returns the ordered list of page indices visible within `viewRect`.
 * In `'singlePage'` mode, returns only `[clampedActiveSinglePage]`.
 */
export function pdfVisiblePageIndices(
  doc: PDFCanvasDocument,
  viewRect: Rect,
  activeSinglePage: number
): number[] {
  if (doc.pageSizes.length === 0) return [];
  if (doc.scrollMode === 'singlePage') {
    return [clampPDFPageIndex(doc, activeSinglePage)];
  }
  const indices: number[] = [];
  for (let i = 0; i < doc.pageSizes.length; i++) {
    if (rectsIntersect(pdfPageRect(doc, i), viewRect)) {
      indices.push(i);
    }
  }
  return indices;
}

/**
 * Finds the page index whose vertical center is closest to `canvasY` (for continuous scroll tracking).
 */
export function pdfClosestPageIndex(doc: PDFCanvasDocument, canvasY: number): number {
  const count = doc.pageSizes.length;
  if (count === 0) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  let y = 0;
  for (let i = 0; i < count; i++) {
    const h = doc.pageSizes[i].height;
    const centerY = y + h / 2;
    const dist = Math.abs(canvasY - centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
    y += h + doc.pageGap;
  }
  return bestIdx;
}

/**
 * Computes the fit scale and centered viewport for a given PDF page inside `canvasSize`.
 */
export function pdfFitPageViewport(
  doc: PDFCanvasDocument,
  pageIndex: number,
  canvasSize: { width: number; height: number }
): { offsetX: number; offsetY: number; scale: number } {
  if (doc.pageSizes.length === 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return { offsetX: 0, offsetY: 0, scale: 1 };
  }
  const idx = clampPDFPageIndex(doc, pageIndex);
  const pr = pdfPageRect(doc, idx);
  const availW = Math.max(80, canvasSize.width - 72);
  const availH = Math.max(80, canvasSize.height - 112);
  const fitScale = Math.min(availW / Math.max(pr.width, 1), availH / Math.max(pr.height, 1));
  const scale = Math.min(Math.max(fitScale, PDF_MIN_SCALE_FLOOR), PDF_MAX_SCALE);
  const offsetX = canvasSize.width / 2 - (pr.x + pr.width / 2) * scale;
  const offsetY = canvasSize.height / 2 - (pr.y + pr.height / 2) * scale;
  return clampPDFViewport(doc, { offsetX, offsetY, scale }, canvasSize, idx);
}

/**
 * Strictly clamps viewport scale and pan offsets to the PDF document bounds:
 * - `'continuous'`: full stacked bounds (`pdfTotalBounds`)
 * - `'singlePage'`: active page rect only (`pdfPageRect(doc, activeSinglePage)`)
 */
export function clampPDFViewport(
  doc: PDFCanvasDocument,
  viewport: { offsetX: number; offsetY: number; scale: number },
  canvasSize: { width: number; height: number },
  activeSinglePage: number
): { offsetX: number; offsetY: number; scale: number } {
  if (doc.pageSizes.length === 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return {
      offsetX: viewport.offsetX,
      offsetY: viewport.offsetY,
      scale: Math.min(Math.max(viewport.scale, PDF_MIN_SCALE_FLOOR), PDF_MAX_SCALE),
    };
  }

  const idx = clampPDFPageIndex(doc, activeSinglePage);
  const activePage = pdfPageRect(doc, idx);
  const bounds = doc.scrollMode === 'singlePage' ? activePage : pdfTotalBounds(doc);

  const availW = Math.max(80, canvasSize.width - 72);
  const availH = Math.max(80, canvasSize.height - 112);
  const fitPageScale = Math.min(
    availW / Math.max(activePage.width, 1),
    availH / Math.max(activePage.height, 1)
  );
  const minScale = Math.min(PDF_MAX_SCALE, Math.max(PDF_MIN_SCALE_FLOOR, fitPageScale * 0.85));
  const scale = Math.min(Math.max(viewport.scale, minScale), PDF_MAX_SCALE);

  const marginTop = Math.min(84, canvasSize.height * 0.14);
  const marginBottom = Math.min(56, canvasSize.height * 0.12);

  const scaledW = bounds.width * scale;
  const scaledH = bounds.height * scale;

  let offsetX: number;
  // Strictly center horizontally whenever the page fits within the viewport width (zero side wobble)
  if (scaledW <= canvasSize.width + 1) {
    offsetX = canvasSize.width / 2 - (bounds.x + bounds.width / 2) * scale;
  } else {
    const minOffsetX = canvasSize.width - (bounds.x + bounds.width) * scale;
    const maxOffsetX = -bounds.x * scale;
    offsetX = Math.min(Math.max(viewport.offsetX, minOffsetX), maxOffsetX);
  }

  let offsetY: number;
  if (scaledH + marginTop + marginBottom <= canvasSize.height) {
    offsetY =
      (canvasSize.height + marginTop - marginBottom) / 2 -
      (bounds.y + bounds.height / 2) * scale;
  } else {
    const minOffsetY = canvasSize.height - marginBottom - (bounds.y + bounds.height) * scale;
    const maxOffsetY = marginTop - bounds.y * scale;
    offsetY = Math.min(Math.max(viewport.offsetY, minOffsetY), maxOffsetY);
  }

  return { offsetX, offsetY, scale };
}
