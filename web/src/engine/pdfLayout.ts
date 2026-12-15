import type {
  CanvasShape,
  FillShape,
  PDFCanvasDocument,
  PDFPageSize,
  PDFScrollMode,
  PDFZoomMode,
  PlacedImage,
  Point,
  Rect,
  Stroke,
  TextLabel,
} from '../types/model';
import { rectContainsPoint, rectsIntersect } from './geometry';

export const PDF_MIN_SCALE_FLOOR = 0.15;
export const PDF_MAX_SCALE = 6.0;
export const PDF_DEFAULT_PAGE_GAP = 24;

export function clampPDFPageIndex(doc: PDFCanvasDocument, index: number): number {
  if (doc.pageSizes.length === 0) return 0;
  return Math.max(0, Math.min(Math.floor(index), doc.pageSizes.length - 1));
}

interface PDFLayoutIndex {
  readonly count: number;
  readonly scrollMode: PDFScrollMode;
  readonly pageGap: number;
  readonly rects: readonly Rect[];
  readonly totalBounds: Rect;
  readonly rowCount: number;
  readonly rowStarts: Float64Array;
  readonly rowEnds: Float64Array;
  readonly rowCenters: Float64Array;
  readonly isMonotonic: boolean;
}

const pdfLayoutIndexCache = new WeakMap<PDFPageSize[], Map<string, PDFLayoutIndex>>();

/** Returns the smallest index `r` in `[0, values.length]` with `values[r] >= target`. */
function lowerBound(values: Float64Array, target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function buildPDFLayoutIndex(
  pageSizes: PDFPageSize[],
  scrollMode: PDFScrollMode,
  pageGap: number
): PDFLayoutIndex {
  const count = pageSizes.length;
  if (count === 0) {
    const empty = new Float64Array(0);
    return {
      count: 0,
      scrollMode,
      pageGap,
      rects: [],
      totalBounds: { x: 0, y: 0, width: 0, height: 0 },
      rowCount: 0,
      rowStarts: empty,
      rowEnds: empty,
      rowCenters: empty,
      isMonotonic: true,
    };
  }

  if (scrollMode === 'continuousHorizontal') {
    const rects = new Array<Rect>(count);
    const rowStarts = new Float64Array(count);
    const rowEnds = new Float64Array(count);
    const rowCenters = new Float64Array(count);
    let x = 0;
    let totalW = 0;
    let maxH = 0;
    let isMonotonic = true;
    for (let i = 0; i < count; i++) {
      const sz = pageSizes[i];
      const start = x;
      const end = x + sz.width;
      rects[i] = { x: start, y: -sz.height / 2, width: sz.width, height: sz.height };
      rowStarts[i] = start;
      rowEnds[i] = end;
      rowCenters[i] = start + sz.width / 2;
      if (sz.width < 0 || (i > 0 && start < rowEnds[i - 1])) {
        isMonotonic = false;
      }
      x += sz.width + pageGap;
      totalW += sz.width;
      if (sz.height > maxH) maxH = sz.height;
      if (i < count - 1) totalW += pageGap;
    }
    return {
      count,
      scrollMode,
      pageGap,
      rects,
      totalBounds: { x: 0, y: -maxH / 2, width: totalW, height: maxH },
      rowCount: count,
      rowStarts,
      rowEnds,
      rowCenters,
      isMonotonic,
    };
  }

  if (scrollMode === 'twoPage') {
    const spreadGap = Math.min(pageGap, 16);
    const rowCount = Math.ceil(count / 2);
    const rects = new Array<Rect>(count);
    const rowStarts = new Float64Array(rowCount);
    const rowEnds = new Float64Array(rowCount);
    const rowCenters = new Float64Array(rowCount);
    let rowY = 0;
    let maxW = 0;
    let totalH = 0;
    let isMonotonic = true;
    for (let r = 0; r < rowCount; r++) {
      const leftIdx = r * 2;
      const rightIdx = leftIdx + 1;
      const leftSz = pageSizes[leftIdx];
      const hasRight = rightIdx < count;
      const rightSz = hasRight ? pageSizes[rightIdx] : { width: 0, height: 0 };
      const rowW = hasRight ? leftSz.width + spreadGap + rightSz.width : leftSz.width;
      const rowH = Math.max(leftSz.height, rightSz.height);
      const start = rowY;
      const end = rowY + rowH;
      rowStarts[r] = start;
      rowEnds[r] = end;
      rowCenters[r] = start + rowH / 2;
      if (leftSz.height < 0 || rightSz.height < 0 || rowH < 0 || (r > 0 && start < rowEnds[r - 1])) {
        isMonotonic = false;
      }
      rects[leftIdx] = {
        x: -rowW / 2,
        y: rowY + (rowH - leftSz.height) / 2,
        width: leftSz.width,
        height: leftSz.height,
      };
      if (hasRight) {
        rects[rightIdx] = {
          x: -rowW / 2 + leftSz.width + spreadGap,
          y: rowY + (rowH - rightSz.height) / 2,
          width: rightSz.width,
          height: rightSz.height,
        };
      }
      rowY += rowH + pageGap;
      if (rowW > maxW) maxW = rowW;
      totalH += rowH;
      if (r < rowCount - 1) totalH += pageGap;
    }
    return {
      count,
      scrollMode,
      pageGap,
      rects,
      totalBounds: { x: -maxW / 2, y: 0, width: maxW, height: totalH },
      rowCount,
      rowStarts,
      rowEnds,
      rowCenters,
      isMonotonic,
    };
  }

  const rects = new Array<Rect>(count);
  const rowStarts = new Float64Array(count);
  const rowEnds = new Float64Array(count);
  const rowCenters = new Float64Array(count);
  let y = 0;
  let maxW = 0;
  let totalH = 0;
  let isMonotonic = true;
  for (let i = 0; i < count; i++) {
    const sz = pageSizes[i];
    const start = y;
    const end = y + sz.height;
    rects[i] = { x: -sz.width / 2, y: start, width: sz.width, height: sz.height };
    rowStarts[i] = start;
    rowEnds[i] = end;
    rowCenters[i] = start + sz.height / 2;
    if (sz.height < 0 || (i > 0 && start < rowEnds[i - 1])) {
      isMonotonic = false;
    }
    y += sz.height + pageGap;
    if (sz.width > maxW) maxW = sz.width;
    totalH += sz.height;
    if (i < count - 1) totalH += pageGap;
  }
  return {
    count,
    scrollMode,
    pageGap,
    rects,
    totalBounds: { x: -maxW / 2, y: 0, width: maxW, height: totalH },
    rowCount: count,
    rowStarts,
    rowEnds,
    rowCenters,
    isMonotonic,
  };
}

function getPDFLayoutIndex(doc: PDFCanvasDocument): PDFLayoutIndex {
  const { pageSizes, scrollMode, pageGap } = doc;
  const count = pageSizes.length;
  // 'singlePage' and 'continuous' share identical page rects, row intervals, and totalBounds.
  const geometryMode: PDFScrollMode = scrollMode === 'singlePage' ? 'continuous' : scrollMode;
  const key = `${geometryMode}:${pageGap}`;

  let modeMap = pdfLayoutIndexCache.get(pageSizes);
  if (modeMap) {
    const cached = modeMap.get(key);
    if (cached && cached.count === count) {
      return cached;
    }
  } else {
    modeMap = new Map();
    pdfLayoutIndexCache.set(pageSizes, modeMap);
  }

  const built = buildPDFLayoutIndex(pageSizes, geometryMode, pageGap);
  modeMap.set(key, built);
  return built;
}

/**
 * Computes the canvas-space rectangle of PDF page `index`.
 * Matches Native contract byte-for-byte:
 * - `'continuous'` / `'singlePage'`: single column centered on X=0
 * - `'continuousHorizontal'`: single horizontal strip centered on Y=0
 * - `'twoPage'`: side-by-side 2-page spreads `(0,1), (2,3), ...` centered horizontally
 */
export function pdfPageRect(doc: PDFCanvasDocument, index: number): Rect {
  if (index < 0 || index >= doc.pageSizes.length) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const r = getPDFLayoutIndex(doc).rects[index];
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

/**
 * Computes the bounding box of the spread containing `index` (union of paired pages in `'twoPage'` mode).
 */
export function pdfSpreadRect(doc: PDFCanvasDocument, index: number): Rect {
  const idx = clampPDFPageIndex(doc, index);
  if (doc.pageSizes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const rects = getPDFLayoutIndex(doc).rects;
  if (doc.scrollMode !== 'twoPage') {
    const r = rects[idx];
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }
  const leftIdx = Math.floor(idx / 2) * 2;
  const rightIdx = leftIdx + 1;
  const left = rects[leftIdx];
  if (rightIdx >= doc.pageSizes.length) {
    return { x: left.x, y: left.y, width: left.width, height: left.height };
  }
  const right = rects[rightIdx];
  const minX = Math.min(left.x, right.x);
  const minY = Math.min(left.y, right.y);
  const maxX = Math.max(left.x + left.width, right.x + right.width);
  const maxY = Math.max(left.y + left.height, right.y + right.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Computes the union bounding box of all PDF pages (single-column or two-page spreads).
 */
export function pdfTotalBounds(doc: PDFCanvasDocument): Rect {
  if (doc.pageSizes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const tb = getPDFLayoutIndex(doc).totalBounds;
  return { x: tb.x, y: tb.y, width: tb.width, height: tb.height };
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
  const count = doc.pageSizes.length;
  if (count === 0) return null;
  const layout = getPDFLayoutIndex(doc);
  if (doc.scrollMode === 'singlePage') {
    const idx = clampPDFPageIndex(doc, activeSinglePage);
    return rectContainsPoint(layout.rects[idx], pt) ? idx : null;
  }
  if (!layout.isMonotonic) {
    for (let i = 0; i < count; i++) {
      if (rectContainsPoint(layout.rects[i], pt)) {
        return i;
      }
    }
    return null;
  }
  const isHorizontal = doc.scrollMode === 'continuousHorizontal';
  const isTwoPage = doc.scrollMode === 'twoPage';
  const axis = isHorizontal ? pt.x : pt.y;
  const startRow = lowerBound(layout.rowEnds, axis);
  for (let r = startRow; r < layout.rowCount && layout.rowStarts[r] <= axis; r++) {
    if (isTwoPage) {
      const left = r * 2;
      if (rectContainsPoint(layout.rects[left], pt)) return left;
      const right = left + 1;
      if (right < count && rectContainsPoint(layout.rects[right], pt)) return right;
    } else if (rectContainsPoint(layout.rects[r], pt)) {
      return r;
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
  const count = doc.pageSizes.length;
  if (count === 0) return [];
  if (doc.scrollMode === 'singlePage') {
    return [clampPDFPageIndex(doc, activeSinglePage)];
  }
  const layout = getPDFLayoutIndex(doc);
  const indices: number[] = [];
  if (!layout.isMonotonic) {
    for (let i = 0; i < count; i++) {
      if (rectsIntersect(layout.rects[i], viewRect)) {
        indices.push(i);
      }
    }
    return indices;
  }
  const isHorizontal = doc.scrollMode === 'continuousHorizontal';
  const isTwoPage = doc.scrollMode === 'twoPage';
  const axisMin = isHorizontal ? viewRect.x : viewRect.y;
  const axisMax = isHorizontal ? viewRect.x + viewRect.width : viewRect.y + viewRect.height;
  const startRow = lowerBound(layout.rowEnds, axisMin);
  for (let r = startRow; r < layout.rowCount && layout.rowStarts[r] <= axisMax; r++) {
    if (isTwoPage) {
      const left = r * 2;
      if (rectsIntersect(layout.rects[left], viewRect)) indices.push(left);
      const right = left + 1;
      if (right < count && rectsIntersect(layout.rects[right], viewRect)) indices.push(right);
    } else if (rectsIntersect(layout.rects[r], viewRect)) {
      indices.push(r);
    }
  }
  return indices;
}

/**
 * Finds the active page index for continuous or two-page scroll tracking:
 * - When `visibleRange` (`{ top, bottom }` in canvas Y) is provided, selects the page (or spread
 *   row in `'twoPage'` mode) covering the largest visible vertical height of the viewport,
 *   breaking ties by whether the row contains `canvasY` and proximity to `canvasY`.
 * - When `visibleRange` is omitted, selects the page/row strictly containing `canvasY`, falling
 *   back to the closest page/row interval to `canvasY`.
 */
export function pdfClosestPageIndex(
  doc: PDFCanvasDocument,
  canvasAxisPos: number,
  visibleRange?: { top: number; bottom: number }
): number {
  const count = doc.pageSizes.length;
  if (count === 0) return 0;

  const layout = getPDFLayoutIndex(doc);
  const isTwoPage = doc.scrollMode === 'twoPage';
  const rowCount = layout.rowCount;

  const hasRange =
    visibleRange !== undefined &&
    Number.isFinite(visibleRange.top) &&
    Number.isFinite(visibleRange.bottom) &&
    visibleRange.bottom > visibleRange.top;

  if (hasRange && layout.isMonotonic) {
    let bestRow = 0;
    let bestOverlap = -1;
    let bestContainsCenter = false;
    let bestCenterDist = Infinity;

    const startRow = lowerBound(layout.rowEnds, visibleRange.top);
    for (let r = startRow; r < rowCount && layout.rowStarts[r] < visibleRange.bottom; r++) {
      const rowStart = layout.rowStarts[r];
      const rowEnd = layout.rowEnds[r];
      const overlap = Math.max(
        0,
        Math.min(rowEnd, visibleRange.bottom) - Math.max(rowStart, visibleRange.top)
      );
      if (overlap > 0 || bestOverlap > 0) {
        const centerPos = layout.rowCenters[r];
        const containsCenter = canvasAxisPos >= rowStart && canvasAxisPos <= rowEnd;
        const centerDist = Math.abs(canvasAxisPos - centerPos);
        const significantlyMoreVisible = overlap > bestOverlap + 1;
        const tiedVisible = Math.abs(overlap - bestOverlap) <= 1;
        if (
          significantlyMoreVisible ||
          (tiedVisible &&
            ((containsCenter && !bestContainsCenter) ||
              (containsCenter === bestContainsCenter && centerDist < bestCenterDist)))
        ) {
          bestOverlap = overlap;
          bestContainsCenter = containsCenter;
          bestCenterDist = centerDist;
          bestRow = r;
        }
      }
    }
    if (bestOverlap > 1) {
      return isTwoPage ? bestRow * 2 : bestRow;
    }
  }

  let bestRow = 0;
  let bestOverlap = -1;
  let bestContainsCenter = false;
  let bestEdgeDist = Infinity;
  let bestCenterDist = Infinity;

  for (let r = 0; r < rowCount; r++) {
    const rowStart = layout.rowStarts[r];
    const rowEnd = layout.rowEnds[r];
    const centerPos = layout.rowCenters[r];
    const containsCenter = canvasAxisPos >= rowStart && canvasAxisPos <= rowEnd;
    const edgeDist =
      canvasAxisPos < rowStart
        ? rowStart - canvasAxisPos
        : canvasAxisPos > rowEnd
          ? canvasAxisPos - rowEnd
          : 0;
    const centerDist = Math.abs(canvasAxisPos - centerPos);

    if (hasRange) {
      const overlap = Math.max(
        0,
        Math.min(rowEnd, visibleRange.bottom) - Math.max(rowStart, visibleRange.top)
      );
      if (overlap > 0 || bestOverlap > 0) {
        const significantlyMoreVisible = overlap > bestOverlap + 1;
        const tiedVisible = Math.abs(overlap - bestOverlap) <= 1;
        if (
          significantlyMoreVisible ||
          (tiedVisible &&
            ((containsCenter && !bestContainsCenter) ||
              (containsCenter === bestContainsCenter && centerDist < bestCenterDist)))
        ) {
          bestOverlap = overlap;
          bestContainsCenter = containsCenter;
          bestEdgeDist = edgeDist;
          bestCenterDist = centerDist;
          bestRow = r;
        }
        continue;
      }
    }

    if (
      edgeDist < bestEdgeDist - 0.5 ||
      (Math.abs(edgeDist - bestEdgeDist) <= 0.5 && centerDist < bestCenterDist)
    ) {
      bestEdgeDist = edgeDist;
      bestCenterDist = centerDist;
      bestContainsCenter = containsCenter;
      bestRow = r;
    }
  }

  return isTwoPage ? bestRow * 2 : bestRow;
}

/**
 * Computes the fit scale and centered viewport for a given PDF page (or spread in `'twoPage'` mode).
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
  const pr = pdfSpreadRect(doc, idx);
  const availW = Math.max(80, canvasSize.width - 72);
  const availH = Math.max(80, canvasSize.height - 112);
  const fitScale = Math.min(availW / Math.max(pr.width, 1), availH / Math.max(pr.height, 1));
  const scale = Math.min(Math.max(fitScale, PDF_MIN_SCALE_FLOOR), PDF_MAX_SCALE);
  const offsetX = canvasSize.width / 2 - (pr.x + pr.width / 2) * scale;
  const offsetY = canvasSize.height / 2 - (pr.y + pr.height / 2) * scale;
  return clampPDFViewport(doc, { offsetX, offsetY, scale }, canvasSize, idx);
}

/**
 * Computes the fit-to-width viewport for the active PDF page or spread.
 */
export function pdfFitWidthViewport(
  doc: PDFCanvasDocument,
  pageIndex: number,
  canvasSize: { width: number; height: number },
  currentViewport?: { offsetX: number; offsetY: number; scale: number }
): { offsetX: number; offsetY: number; scale: number } {
  if (doc.pageSizes.length === 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return { offsetX: 0, offsetY: 0, scale: 1 };
  }
  const idx = clampPDFPageIndex(doc, pageIndex);
  const pr = pdfSpreadRect(doc, idx);
  const padX = Math.min(36, canvasSize.width * 0.08);
  const availW = Math.max(40, canvasSize.width - padX);
  const scale = Math.min(Math.max(availW / Math.max(pr.width, 1), PDF_MIN_SCALE_FLOOR), PDF_MAX_SCALE);
  const offsetX = canvasSize.width / 2 - (pr.x + pr.width / 2) * scale;
  let offsetY: number;
  if (doc.scrollMode === 'continuousHorizontal') {
    offsetY = canvasSize.height / 2 - (pr.y + pr.height / 2) * scale;
  } else if (currentViewport && currentViewport.scale > 0.01 && doc.scrollMode !== 'singlePage') {
    const centerCanvasY = (canvasSize.height / 2 - currentViewport.offsetY) / currentViewport.scale;
    offsetY = canvasSize.height / 2 - centerCanvasY * scale;
  } else {
    const topMargin = Math.min(72, canvasSize.height * 0.16);
    offsetY = topMargin - pr.y * scale;
  }
  return clampPDFViewport(doc, { offsetX, offsetY, scale }, canvasSize, idx);
}

/**
 * Computes the fit-to-height viewport for the active PDF page or spread.
 */
export function pdfFitHeightViewport(
  doc: PDFCanvasDocument,
  pageIndex: number,
  canvasSize: { width: number; height: number }
): { offsetX: number; offsetY: number; scale: number } {
  if (doc.pageSizes.length === 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return { offsetX: 0, offsetY: 0, scale: 1 };
  }
  const idx = clampPDFPageIndex(doc, pageIndex);
  const pr = pdfSpreadRect(doc, idx);
  const padY = Math.min(104, canvasSize.height * 0.22);
  const availH = Math.max(40, canvasSize.height - padY);
  const scale = Math.min(Math.max(availH / Math.max(pr.height, 1), PDF_MIN_SCALE_FLOOR), PDF_MAX_SCALE);
  const offsetX = canvasSize.width / 2 - (pr.x + pr.width / 2) * scale;
  const topMargin = Math.min(72, canvasSize.height * 0.16);
  const offsetY =
    doc.scrollMode === 'singlePage' || doc.scrollMode === 'continuousHorizontal'
      ? canvasSize.height / 2 - (pr.y + pr.height / 2) * scale
      : topMargin - pr.y * scale;
  return clampPDFViewport(doc, { offsetX, offsetY, scale }, canvasSize, idx);
}

/**
 * Computes the viewport for a given `PDFZoomMode` (`'fitWidth' | 'fitHeight' | 'free'`).
 */
export function pdfViewportForZoomMode(
  doc: PDFCanvasDocument,
  zoomMode: PDFZoomMode,
  pageIndex: number,
  canvasSize: { width: number; height: number },
  currentViewport?: { offsetX: number; offsetY: number; scale: number }
): { offsetX: number; offsetY: number; scale: number } {
  if (zoomMode === 'fitWidth') {
    return pdfFitWidthViewport(doc, pageIndex, canvasSize, currentViewport);
  }
  if (zoomMode === 'fitHeight') {
    return pdfFitHeightViewport(doc, pageIndex, canvasSize);
  }
  // Free zoom (actual size 100%, preserving current reading position)
  const idx = clampPDFPageIndex(doc, pageIndex);
  const pr = pdfSpreadRect(doc, idx);
  const scale = 1.0;
  let offsetX = canvasSize.width / 2 - (pr.x + pr.width / 2) * scale;
  let offsetY: number;
  if (doc.scrollMode === 'continuousHorizontal') {
    if (currentViewport && currentViewport.scale > 0.01) {
      const centerCanvasX = (canvasSize.width / 2 - currentViewport.offsetX) / currentViewport.scale;
      offsetX = canvasSize.width / 2 - centerCanvasX * scale;
    }
    offsetY = canvasSize.height / 2 - (pr.y + pr.height / 2) * scale;
  } else if (currentViewport && currentViewport.scale > 0.01 && doc.scrollMode !== 'singlePage') {
    const centerCanvasY = (canvasSize.height / 2 - currentViewport.offsetY) / currentViewport.scale;
    offsetY = canvasSize.height / 2 - centerCanvasY * scale;
  } else {
    const topMargin = Math.min(72, canvasSize.height * 0.16);
    offsetY = topMargin - pr.y * scale;
  }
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
  const activePage = pdfSpreadRect(doc, idx);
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
  const marginSide = doc.scrollMode === 'continuousHorizontal' ? Math.min(56, canvasSize.width * 0.1) : 0;

  const scaledW = bounds.width * scale;
  const scaledH = bounds.height * scale;

  let offsetX: number;
  // Strictly center horizontally whenever the content fits within the viewport width (zero side wobble)
  if (scaledW + marginSide * 2 <= canvasSize.width + 1) {
    offsetX = canvasSize.width / 2 - (bounds.x + bounds.width / 2) * scale;
  } else {
    const minOffsetX = canvasSize.width - marginSide - (bounds.x + bounds.width) * scale;
    const maxOffsetX = marginSide - bounds.x * scale;
    offsetX = Math.min(Math.max(viewport.offsetX, minOffsetX), maxOffsetX);
  }

  let offsetY: number;
  if (doc.scrollMode === 'continuousHorizontal') {
    const activeH = activePage.height * scale;
    // Strictly lock vertically whenever the active page fits within the viewport height (zero vertical wobble)
    if (activeH <= canvasSize.height + 1) {
      const topShift = Math.min(12, Math.max(0, (canvasSize.height - scaledH) / 2));
      offsetY = canvasSize.height / 2 + topShift - (activePage.y + activePage.height / 2) * scale;
    } else {
      const minOffsetY = canvasSize.height - marginBottom - (activePage.y + activePage.height) * scale;
      const maxOffsetY = marginTop - activePage.y * scale;
      offsetY = Math.min(Math.max(viewport.offsetY, minOffsetY), maxOffsetY);
    }
  } else if (scaledH + marginTop + marginBottom <= canvasSize.height) {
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

/**
 * Returns the best-matching page index for an annotation whose canvas bounding box is `bounds`
 * (preferring exact center containment, then largest overlap area, then nearest page center).
 */
export function pdfOwningPageIndex(doc: PDFCanvasDocument, bounds: Rect): number | null {
  const count = doc.pageSizes.length;
  if (count === 0) return null;
  const layout = getPDFLayoutIndex(doc);
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;

  if (!layout.isMonotonic) {
    let bestOverlapIdx: number | null = null;
    let bestOverlapArea = 0;
    let nearestIdx = 0;
    let nearestDistSq = Infinity;

    for (let i = 0; i < count; i++) {
      const r = layout.rects[i];
      if (cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height) {
        return i;
      }
      const ix0 = Math.max(r.x, bounds.x);
      const iy0 = Math.max(r.y, bounds.y);
      const ix1 = Math.min(r.x + r.width, bounds.x + bounds.width);
      const iy1 = Math.min(r.y + r.height, bounds.y + bounds.height);
      if (ix1 > ix0 && iy1 > iy0) {
        const area = (ix1 - ix0) * (iy1 - iy0);
        if (area > bestOverlapArea) {
          bestOverlapArea = area;
          bestOverlapIdx = i;
        }
      }
      const dx = cx - (r.x + r.width / 2);
      const dy = cy - (r.y + r.height / 2);
      const distSq = dx * dx + dy * dy;
      if (distSq < nearestDistSq) {
        nearestDistSq = distSq;
        nearestIdx = i;
      }
    }
    return bestOverlapIdx ?? nearestIdx;
  }

  const isHorizontal = doc.scrollMode === 'continuousHorizontal';
  const isTwoPage = doc.scrollMode === 'twoPage';
  const centerAxis = isHorizontal ? cx : cy;

  // 1. Exact center containment (O(log N), lowest-index tie-breaking)
  const cRow = lowerBound(layout.rowEnds, centerAxis);
  for (let r = cRow; r < layout.rowCount && layout.rowStarts[r] <= centerAxis; r++) {
    const startIdx = isTwoPage ? r * 2 : r;
    const endIdx = isTwoPage ? Math.min(startIdx + 2, count) : startIdx + 1;
    for (let i = startIdx; i < endIdx; i++) {
      const pr = layout.rects[i];
      if (cx >= pr.x && cx <= pr.x + pr.width && cy >= pr.y && cy <= pr.y + pr.height) {
        return i;
      }
    }
  }

  // 2. Largest positive overlap area (O(log N + K), lowest-index tie-breaking)
  const bMin = isHorizontal ? bounds.x : bounds.y;
  const bMax = isHorizontal ? bounds.x + bounds.width : bounds.y + bounds.height;
  if (bMax > bMin) {
    let bestOverlapIdx: number | null = null;
    let bestOverlapArea = 0;
    const oRow = lowerBound(layout.rowEnds, bMin);
    for (let r = oRow; r < layout.rowCount && layout.rowStarts[r] < bMax; r++) {
      const startIdx = isTwoPage ? r * 2 : r;
      const endIdx = isTwoPage ? Math.min(startIdx + 2, count) : startIdx + 1;
      for (let i = startIdx; i < endIdx; i++) {
        const pr = layout.rects[i];
        const ix0 = Math.max(pr.x, bounds.x);
        const iy0 = Math.max(pr.y, bounds.y);
        const ix1 = Math.min(pr.x + pr.width, bounds.x + bounds.width);
        const iy1 = Math.min(pr.y + pr.height, bounds.y + bounds.height);
        if (ix1 > ix0 && iy1 > iy0) {
          const area = (ix1 - ix0) * (iy1 - iy0);
          if (area > bestOverlapArea) {
            bestOverlapArea = area;
            bestOverlapIdx = i;
          }
        }
      }
    }
    if (bestOverlapIdx !== null) return bestOverlapIdx;
  }

  // 3. Nearest page center fallback (O(log N) outward expansion along monotonic row centers)
  let nearestIdx = 0;
  let nearestDistSq = Infinity;
  const pivot = Math.min(lowerBound(layout.rowCenters, centerAxis), layout.rowCount - 1);

  const considerRow = (r: number) => {
    const startIdx = isTwoPage ? r * 2 : r;
    const endIdx = isTwoPage ? Math.min(startIdx + 2, count) : startIdx + 1;
    for (let i = startIdx; i < endIdx; i++) {
      const pr = layout.rects[i];
      const dx = cx - (pr.x + pr.width / 2);
      const dy = cy - (pr.y + pr.height / 2);
      const distSq = dx * dx + dy * dy;
      if (distSq < nearestDistSq || (distSq === nearestDistSq && i < nearestIdx)) {
        nearestDistSq = distSq;
        nearestIdx = i;
      }
    }
  };

  for (let r = pivot; r < layout.rowCount; r++) {
    const dAxis = layout.rowCenters[r] - centerAxis;
    if (dAxis > 1e-6 && (dAxis - 1e-6) * (dAxis - 1e-6) > nearestDistSq) break;
    considerRow(r);
  }
  for (let r = pivot - 1; r >= 0; r--) {
    const dAxis = centerAxis - layout.rowCenters[r];
    if (dAxis > 1e-6 && (dAxis - 1e-6) * (dAxis - 1e-6) > nearestDistSq) break;
    considerRow(r);
  }
  return nearestIdx;
}

/**
 * Computes the `(dx, dy)` origin shift from `oldDoc`'s layout to `newDoc`'s layout for each page.
 */
export function pdfPageTranslationDeltas(
  oldDoc: PDFCanvasDocument,
  newDoc: PDFCanvasDocument
): Array<{ dx: number; dy: number }> {
  const count = Math.min(oldDoc.pageSizes.length, newDoc.pageSizes.length);
  if (count === 0) return [];
  const oldRects = getPDFLayoutIndex(oldDoc).rects;
  const newRects = getPDFLayoutIndex(newDoc).rects;
  const deltas: Array<{ dx: number; dy: number }> = new Array(count);
  for (let i = 0; i < count; i++) {
    const oldR = oldRects[i];
    const newR = newRects[i];
    deltas[i] = { dx: newR.x - oldR.x, dy: newR.y - oldR.y };
  }
  return deltas;
}

export interface PDFPageAnnotationSummary {
  pageIndex: number;
  drawingCount: number;
  markupCount: number;
  noteCount: number;
  redactionCount: number;
  totalCount: number;
}

function pointsBounds(points: Point[]): Rect | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function contoursBounds(contours: Point[][]): Rect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasAny = false;
  for (let c = 0; c < contours.length; c++) {
    const loop = contours[c];
    for (let i = 0; i < loop.length; i++) {
      const p = loop[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      hasAny = true;
    }
  }
  if (!hasAny) return null;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/**
 * Computes per-page annotation summaries across all PDF pages, tracking freehand drawings
 * (strokes, fills, shapes, text boxes, placed images/signatures) as well as text markups,
 * sticky notes, and redactions.
 */
export function computePDFAnnotatedPages(
  doc: PDFCanvasDocument,
  canvasItems: {
    strokes: Stroke[];
    fills: FillShape[];
    shapes: CanvasShape[];
    textLabels: TextLabel[];
    placedImages: PlacedImage[];
  }
): PDFPageAnnotationSummary[] {
  const count = doc.pageSizes.length;
  if (count === 0) return [];

  const drawings = new Array<number>(count).fill(0);
  const markups = new Array<number>(count).fill(0);
  const notes = new Array<number>(count).fill(0);
  const redactions = new Array<number>(count).fill(0);

  for (const s of canvasItems.strokes) {
    if (s.isEraser) continue;
    const b = pointsBounds(s.points);
    if (!b) continue;
    const owner = pdfOwningPageIndex(doc, b);
    if (owner !== null && owner >= 0 && owner < count) drawings[owner]++;
  }

  for (const f of canvasItems.fills) {
    const b = contoursBounds(f.contours);
    if (!b) continue;
    const owner = pdfOwningPageIndex(doc, b);
    if (owner !== null && owner >= 0 && owner < count) drawings[owner]++;
  }

  for (const sh of canvasItems.shapes) {
    const minX = Math.min(sh.start.x, sh.end.x);
    const minY = Math.min(sh.start.y, sh.end.y);
    const b: Rect = {
      x: minX,
      y: minY,
      width: Math.max(1, Math.abs(sh.end.x - sh.start.x)),
      height: Math.max(1, Math.abs(sh.end.y - sh.start.y)),
    };
    const owner = pdfOwningPageIndex(doc, b);
    if (owner !== null && owner >= 0 && owner < count) drawings[owner]++;
  }

  for (const t of canvasItems.textLabels) {
    const b: Rect = { x: t.position.x, y: t.position.y, width: 20, height: Math.max(12, t.fontSize) };
    const owner = pdfOwningPageIndex(doc, b);
    if (owner !== null && owner >= 0 && owner < count) drawings[owner]++;
  }

  for (const img of canvasItems.placedImages) {
    const b: Rect = {
      x: img.position.x,
      y: img.position.y,
      width: Math.max(1, img.size.width),
      height: Math.max(1, img.size.height),
    };
    const owner = pdfOwningPageIndex(doc, b);
    if (owner !== null && owner >= 0 && owner < count) drawings[owner]++;
  }

  for (const m of doc.textMarkups ?? []) {
    if (m.pageIndex >= 0 && m.pageIndex < count) markups[m.pageIndex]++;
  }
  for (const n of doc.stickyNotes ?? []) {
    if (n.pageIndex >= 0 && n.pageIndex < count) notes[n.pageIndex]++;
  }
  for (const r of doc.redactions ?? []) {
    if (r.pageIndex >= 0 && r.pageIndex < count) redactions[r.pageIndex]++;
  }

  const result: PDFPageAnnotationSummary[] = [];
  for (let i = 0; i < count; i++) {
    const total = drawings[i] + markups[i] + notes[i] + redactions[i];
    if (total > 0) {
      result.push({
        pageIndex: i,
        drawingCount: drawings[i],
        markupCount: markups[i],
        noteCount: notes[i],
        redactionCount: redactions[i],
        totalCount: total,
      });
    }
  }
  return result;
}

/**
 * Returns true when the outer window is shrinking horizontally and the active PDF
 * page/spread's right edge has no margin left on the right side of the canvas pane.
 */
export function shouldAutoCollapsePDFSidebarOnHorizontalShrink(params: {
  doc: PDFCanvasDocument;
  pageIndex: number;
  zoomMode: PDFZoomMode;
  isZoomLocked: boolean;
  currentViewport: { offsetX: number; offsetY: number; scale: number };
  prevOuterWidth: number;
  newOuterWidth: number;
  newCanvasSize: { width: number; height: number };
  marginThreshold?: number;
}): boolean {
  const {
    doc,
    pageIndex,
    zoomMode,
    isZoomLocked,
    currentViewport,
    prevOuterWidth,
    newOuterWidth,
    newCanvasSize,
    marginThreshold = 1.5,
  } = params;
  if (doc.pageSizes.length === 0 || newCanvasSize.height <= 0) {
    return false;
  }
  if (prevOuterWidth <= 0 || newOuterWidth >= prevOuterWidth - 0.5) {
    return false;
  }
  if (newCanvasSize.width <= 0) {
    return true;
  }
  const idx = clampPDFPageIndex(doc, pageIndex);
  const effectiveVp =
    zoomMode !== 'free' && !isZoomLocked
      ? pdfViewportForZoomMode(doc, zoomMode, idx, newCanvasSize, currentViewport)
      : clampPDFViewport(doc, currentViewport, newCanvasSize, idx);
  const pr = pdfSpreadRect(doc, idx);
  const pageScreenRight = (pr.x + pr.width) * effectiveVp.scale + effectiveVp.offsetX;
  const rightMargin = newCanvasSize.width - pageScreenRight;
  return rightMargin <= marginThreshold;
}
