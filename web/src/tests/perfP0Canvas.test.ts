import { describe, expect, it } from 'vitest';
import { CanvasHistory, type CanvasSnapshot } from '../engine/history';
import {
  clampPDFPageIndex,
  computePDFAnnotatedPages,
  pdfClosestPageIndex,
  pdfOwningPageIndex,
  pdfPageIndexAtPoint,
  pdfPageRect,
  pdfPageTranslationDeltas,
  pdfSpreadRect,
  pdfTotalBounds,
  pdfVisiblePageIndices,
} from '../engine/pdfLayout';
import { rectContainsPoint, rectsIntersect } from '../engine/geometry';
import {
  checkAndUnlockPDF,
  encryptPDFBytesWeb,
  isPDFSecurityEnabled,
} from '../engine/pdfFormsAndSecurity';
import type {
  CanvasShape,
  FillShape,
  PDFCanvasDocument,
  PDFLoupe,
  PDFPageSize,
  PDFRedaction,
  PDFScrollMode,
  PDFStickyNote,
  PDFTextMarkup,
  PlacedImage,
  Point,
  Rect,
  Stroke,
  TextLabel,
} from '../types/model';

// MARK: - Reference Brute-Force PDF Layout Implementations (Parity Oracle)

function refPageRect(doc: PDFCanvasDocument, index: number): Rect {
  if (index < 0 || index >= doc.pageSizes.length) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  if (doc.scrollMode === 'continuousHorizontal') {
    let x = 0;
    for (let k = 0; k < index; k++) {
      x += doc.pageSizes[k].width + doc.pageGap;
    }
    const sz = doc.pageSizes[index];
    return { x, y: -sz.height / 2, width: sz.width, height: sz.height };
  }
  if (doc.scrollMode === 'twoPage') {
    const spreadGap = Math.min(doc.pageGap, 16);
    const row = Math.floor(index / 2);
    let rowY = 0;
    for (let r = 0; r < row; r++) {
      const l = r * 2;
      const rt = l + 1;
      const lh = doc.pageSizes[l].height;
      const rh = rt < doc.pageSizes.length ? doc.pageSizes[rt].height : 0;
      rowY += Math.max(lh, rh) + doc.pageGap;
    }
    const leftIdx = row * 2;
    const rightIdx = leftIdx + 1;
    const leftSz = doc.pageSizes[leftIdx];
    const hasRight = rightIdx < doc.pageSizes.length;
    const rightSz = hasRight ? doc.pageSizes[rightIdx] : { width: 0, height: 0 };
    const rowW = hasRight ? leftSz.width + spreadGap + rightSz.width : leftSz.width;
    const rowH = Math.max(leftSz.height, rightSz.height);
    const sz = doc.pageSizes[index];
    const x = index === leftIdx ? -rowW / 2 : -rowW / 2 + leftSz.width + spreadGap;
    const y = rowY + (rowH - sz.height) / 2;
    return { x, y, width: sz.width, height: sz.height };
  }
  let y = 0;
  for (let k = 0; k < index; k++) {
    y += doc.pageSizes[k].height + doc.pageGap;
  }
  const sz = doc.pageSizes[index];
  return { x: -sz.width / 2, y, width: sz.width, height: sz.height };
}

function refTotalBounds(doc: PDFCanvasDocument): Rect {
  const count = doc.pageSizes.length;
  if (count === 0) return { x: 0, y: 0, width: 0, height: 0 };
  if (doc.scrollMode === 'continuousHorizontal') {
    let totalW = 0;
    let maxH = 0;
    for (let i = 0; i < count; i++) {
      const sz = doc.pageSizes[i];
      totalW += sz.width;
      if (sz.height > maxH) maxH = sz.height;
      if (i < count - 1) totalW += doc.pageGap;
    }
    return { x: 0, y: -maxH / 2, width: totalW, height: maxH };
  }
  if (doc.scrollMode === 'twoPage') {
    const spreadGap = Math.min(doc.pageGap, 16);
    const rowCount = Math.ceil(count / 2);
    let maxW = 0;
    let totalH = 0;
    for (let r = 0; r < rowCount; r++) {
      const l = r * 2;
      const rt = l + 1;
      const leftSz = doc.pageSizes[l];
      const hasRight = rt < count;
      const rightSz = hasRight ? doc.pageSizes[rt] : { width: 0, height: 0 };
      const rowW = hasRight ? leftSz.width + spreadGap + rightSz.width : leftSz.width;
      const rowH = Math.max(leftSz.height, rightSz.height);
      if (rowW > maxW) maxW = rowW;
      totalH += rowH;
      if (r < rowCount - 1) totalH += doc.pageGap;
    }
    return { x: -maxW / 2, y: 0, width: maxW, height: totalH };
  }
  let maxW = 0;
  let totalH = 0;
  for (let i = 0; i < count; i++) {
    const sz = doc.pageSizes[i];
    if (sz.width > maxW) maxW = sz.width;
    totalH += sz.height;
    if (i < count - 1) totalH += doc.pageGap;
  }
  return { x: -maxW / 2, y: 0, width: maxW, height: totalH };
}

function refPageIndexAtPoint(
  doc: PDFCanvasDocument,
  pt: Point,
  activeSinglePage: number
): number | null {
  if (doc.pageSizes.length === 0) return null;
  if (doc.scrollMode === 'singlePage') {
    const idx = clampPDFPageIndex(doc, activeSinglePage);
    return rectContainsPoint(refPageRect(doc, idx), pt) ? idx : null;
  }
  for (let i = 0; i < doc.pageSizes.length; i++) {
    if (rectContainsPoint(refPageRect(doc, i), pt)) return i;
  }
  return null;
}

function refVisiblePageIndices(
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
    if (rectsIntersect(refPageRect(doc, i), viewRect)) indices.push(i);
  }
  return indices;
}

function refOwningPageIndex(doc: PDFCanvasDocument, bounds: Rect): number | null {
  const count = doc.pageSizes.length;
  if (count === 0) return null;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  let bestOverlapIdx: number | null = null;
  let bestOverlapArea = 0;
  let nearestIdx = 0;
  let nearestDistSq = Infinity;
  for (let i = 0; i < count; i++) {
    const r = refPageRect(doc, i);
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

function refClosestPageIndex(
  doc: PDFCanvasDocument,
  canvasAxisPos: number,
  visibleRange?: { top: number; bottom: number }
): number {
  const count = doc.pageSizes.length;
  if (count === 0) return 0;
  const isHorizontal = doc.scrollMode === 'continuousHorizontal';
  const isTwoPage = doc.scrollMode === 'twoPage';
  const rowCount = isTwoPage ? Math.ceil(count / 2) : count;
  let bestRow = 0;
  let bestOverlap = -1;
  let bestContainsCenter = false;
  let bestEdgeDist = Infinity;
  let bestCenterDist = Infinity;
  const hasRange =
    visibleRange !== undefined &&
    Number.isFinite(visibleRange.top) &&
    Number.isFinite(visibleRange.bottom) &&
    visibleRange.bottom > visibleRange.top;

  let cursor = 0;
  for (let r = 0; r < rowCount; r++) {
    const span = isHorizontal
      ? doc.pageSizes[r].width
      : isTwoPage
        ? Math.max(
            doc.pageSizes[r * 2].height,
            r * 2 + 1 < count ? doc.pageSizes[r * 2 + 1].height : 0
          )
        : doc.pageSizes[r].height;
    const rowStart = cursor;
    const rowEnd = cursor + span;
    const centerPos = cursor + span / 2;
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
        cursor += span + doc.pageGap;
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
    cursor += span + doc.pageGap;
  }
  return isTwoPage ? bestRow * 2 : bestRow;
}

// MARK: - Fixtures

function makeMixed200PageSizes(count = 200): PDFPageSize[] {
  const presets: PDFPageSize[] = [
    { width: 612, height: 792 }, // US Letter portrait
    { width: 792, height: 612 }, // US Letter landscape
    { width: 595, height: 842 }, // A4 portrait
    { width: 420, height: 595 }, // A5 portrait
    { width: 842, height: 595 }, // A4 landscape
    { width: 500, height: 900 }, // Tall narrow slide
  ];
  return Array.from({ length: count }, (_, i) => ({
    width: presets[i % presets.length].width + (i % 7) * 5,
    height: presets[i % presets.length].height + (i % 5) * 7,
  }));
}

function makePDFDoc(
  pageSizes: PDFPageSize[],
  scrollMode: PDFScrollMode,
  pageGap = 24
): PDFCanvasDocument {
  return {
    pdfDataBase64: '',
    pageSizes,
    pageGap,
    scrollMode,
    appearance: 'original',
  };
}

function makeStroke(id: string, x: number, y: number): Stroke {
  return {
    id,
    points: [
      { x, y },
      { x: x + 20, y: y + 15 },
      { x: x + 40, y: y + 5 },
    ],
    color: { r: 0.1, g: 0.2, b: 0.8, a: 1 },
    lineWidth: 3,
    isEraser: false,
    isSharpie: false,
    presetIndex: 0,
    isCatmullRom: true,
    zOrder: 1,
  };
}

function makeFill(id: string, x: number, y: number): FillShape {
  return {
    id,
    contours: [
      [
        { x, y },
        { x: x + 30, y },
        { x: x + 30, y: y + 30 },
        { x, y: y + 30 },
      ],
    ],
    color: { r: 0.9, g: 0.3, b: 0.2, a: 0.8 },
    opacity: 0.8,
    presetIndex: 0,
    zOrder: 2,
  };
}

function makeImage(id: string, x: number, y: number): PlacedImage {
  return {
    id,
    position: { x, y },
    size: { width: 100, height: 60 },
    imageDataBase64: 'AQID',
    rotation: 0,
    zOrder: 3,
  };
}

function makeShape(id: string, x: number, y: number): CanvasShape {
  return {
    id,
    kind: 'rectangle',
    start: { x, y },
    end: { x: x + 80, y: y + 50 },
    color: { r: 0, g: 0, b: 0, a: 1 },
    lineWidth: 2,
    isFilled: false,
    presetIndex: 0,
    rotation: 0,
    zOrder: 4,
  };
}

function makeTextLabel(id: string, x: number, y: number): TextLabel {
  return {
    id,
    text: 'Note',
    position: { x, y },
    fontSize: 16,
    isBold: false,
    color: { r: 0, g: 0, b: 0, a: 1 },
    presetIndex: 0,
    rotation: 0,
    zOrder: 5,
  };
}

// MARK: - Tests

describe('P0 #2 — Structural-sharing CanvasHistory', () => {
  it('structurally shares immutable entity references across record/undo/redo while isolating top-level arrays', () => {
    const history = new CanvasHistory(10);
    const s1 = makeStroke('s1', 10, 20);
    const s2 = makeStroke('s2', 100, 120);
    const f1 = makeFill('f1', 5, 5);
    const img1 = makeImage('img1', 40, 50);
    const sh1 = makeShape('sh1', 15, 25);
    const t1 = makeTextLabel('t1', 30, 35);
    const markup1: PDFTextMarkup = {
      id: 'm1',
      kind: 'highlight',
      pageIndex: 0,
      rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }],
      color: { r: 1, g: 0.9, b: 0.2, a: 0.4 },
      createdAt: 1700000000000,
    };
    const note1: PDFStickyNote = {
      id: 'n1',
      pageIndex: 0,
      x: 0.2,
      y: 0.3,
      text: 'Sticky',
      color: { r: 1, g: 0.85, b: 0.2, a: 1 },
      style: 'sticky',
      createdAt: 1700000000000,
    };
    const redaction1: PDFRedaction = {
      id: 'r1',
      pageIndex: 0,
      rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.1 },
    };
    const loupe1: PDFLoupe = {
      id: 'l1',
      pageIndex: 0,
      centerX: 0.5,
      centerY: 0.5,
      radius: 0.12,
      magnification: 2,
    };

    const strokesArr = [s1];
    const selectedIdsArr = ['s1'];
    const redactionsArr = [redaction1];

    const snap0: CanvasSnapshot = {
      strokes: strokesArr,
      placedImages: [img1],
      fills: [f1],
      shapes: [sh1],
      textLabels: [t1],
      selectedStrokeIds: selectedIdsArr,
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectionBoundary: [{ x: 0, y: 0 }],
      pdfTextMarkups: [markup1],
      pdfStickyNotes: [note1],
      pdfRedactions: redactionsArr,
      pdfLoupes: [loupe1],
    };

    history.record(snap0);

    // Mutate caller's top-level arrays after record — stored snapshot must stay isolated.
    strokesArr.push(s2);
    selectedIdsArr.push('s2');
    redactionsArr.push({ id: 'r2', pageIndex: 1, rect: { x: 0, y: 0, width: 0.1, height: 0.1 } });

    const current: CanvasSnapshot = {
      strokes: [s1, s2],
      placedImages: [img1],
      fills: [f1],
      shapes: [sh1],
      textLabels: [t1],
      selectedStrokeIds: ['s1', 's2'],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectionBoundary: [],
      pdfTextMarkups: [markup1],
      pdfStickyNotes: [note1],
      pdfRedactions: [redaction1],
      pdfLoupes: [loupe1],
    };

    const restored = history.undo(current);
    expect(restored).not.toBeNull();
    expect(restored!.strokes).toHaveLength(1);
    expect(restored!.selectedStrokeIds).toEqual(['s1']);
    expect(restored!.pdfRedactions).toHaveLength(1);

    // Structural sharing: unchanged item references are identical (not deep-cloned).
    expect(restored!.strokes[0]).toBe(s1);
    expect(restored!.strokes[0].points).toBe(s1.points);
    expect(restored!.fills[0]).toBe(f1);
    expect(restored!.fills[0].contours).toBe(f1.contours);
    expect(restored!.placedImages[0]).toBe(img1);
    expect(restored!.shapes![0]).toBe(sh1);
    expect(restored!.textLabels![0]).toBe(t1);
    expect(restored!.pdfTextMarkups![0]).toBe(markup1);
    expect(restored!.pdfStickyNotes![0]).toBe(note1);
    expect(restored!.pdfRedactions![0]).toBe(redaction1);
    expect(restored!.pdfLoupes![0]).toBe(loupe1);

    // Redo restores `current` with preserved shared references and isolated top-level arrays.
    const redone = history.redo(restored!);
    expect(redone).not.toBeNull();
    expect(redone!.strokes).toHaveLength(2);
    expect(redone!.strokes[0]).toBe(s1);
    expect(redone!.strokes[1]).toBe(s2);
    expect(redone!.strokes).not.toBe(current.strokes);
  });

  it('preserves undefined PDF overlay fields on non-PDF snapshots and isolates mapSnapshots', () => {
    const history = new CanvasHistory(5);
    const s1 = makeStroke('s1', 0, 0);
    const s2 = makeStroke('s2', 50, 50);

    history.record({
      strokes: [s1],
      placedImages: [],
      fills: [],
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectionBoundary: [],
    });
    history.record({
      strokes: [s1, s2],
      placedImages: [],
      fills: [],
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectionBoundary: [],
    });

    // Move one entry to redoStack so mapSnapshots covers both stacks.
    const afterUndo = history.undo({
      strokes: [s1, s2],
      placedImages: [],
      fills: [],
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectionBoundary: [],
    })!;
    expect(afterUndo.pdfRedactions).toBeUndefined();
    expect(afterUndo.pdfTextMarkups).toBeUndefined();
    expect(afterUndo.pdfStickyNotes).toBeUndefined();
    expect(afterUndo.pdfLoupes).toBeUndefined();

    // Translate all strokes in both undo and redo stacks via mapSnapshots.
    history.mapSnapshots((snap) => ({
      ...snap,
      strokes: snap.strokes.map((st) => ({
        ...st,
        points: st.points.map((p) => ({ x: p.x + 100, y: p.y + 200 })),
      })),
    }));

    // Original s1 object must not have been mutated.
    expect(s1.points[0]).toEqual({ x: 0, y: 0 });

    const mappedUndo = history.undo(afterUndo)!;
    expect(mappedUndo.strokes[0].points[0]).toEqual({ x: 100, y: 200 });
    expect(mappedUndo.pdfRedactions).toBeUndefined();

    // Redo twice: first returns afterUndo (pushed during the undo above), second returns the mapped redo entry.
    const step1 = history.redo(mappedUndo)!;
    expect(step1.strokes[0].points[0]).toEqual({ x: 0, y: 0 });
    const step2 = history.redo(step1)!;
    expect(step2.strokes).toHaveLength(2);
    expect(step2.strokes[1].points[0]).toEqual({ x: 150, y: 250 });
  });
});

describe('P0 #5 — O(1)/O(log N) Cached pdfLayout Parity (200-page mixed-size doc)', () => {
  const modes: PDFScrollMode[] = [
    'continuous',
    'singlePage',
    'continuousHorizontal',
    'twoPage',
  ];
  const pageSizes200 = makeMixed200PageSizes(200);
  const pageSizes201 = makeMixed200PageSizes(201);

  for (const mode of modes) {
    it(`matches brute-force layout parity across all 200 pages in '${mode}' mode`, () => {
      const doc = makePDFDoc(pageSizes200, mode, 24);
      const oddDoc = makePDFDoc(pageSizes201, mode, 24);

      // 1. pdfTotalBounds parity
      expect(pdfTotalBounds(doc)).toEqual(refTotalBounds(doc));
      expect(pdfTotalBounds(oddDoc)).toEqual(refTotalBounds(oddDoc));

      // 2. pdfPageRect parity across all 200 pages + out-of-bounds
      expect(pdfPageRect(doc, -1)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      expect(pdfPageRect(doc, 200)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      for (let i = 0; i < 200; i++) {
        expect(pdfPageRect(doc, i)).toEqual(refPageRect(doc, i));
      }

      // Guard against external mutation of returned rect corrupting the cache
      const r0 = pdfPageRect(doc, 0);
      r0.x = 999999;
      r0.width = -1;
      expect(pdfPageRect(doc, 0)).toEqual(refPageRect(doc, 0));

      // 3. pdfSpreadRect parity (including trailing odd page in twoPage mode)
      for (const idx of [0, 1, 50, 51, 198, 199, 200]) {
        const clamped = clampPDFPageIndex(oddDoc, idx);
        const expected =
          mode === 'twoPage'
            ? (() => {
                const l = Math.floor(clamped / 2) * 2;
                const rt = l + 1;
                const lr = refPageRect(oddDoc, l);
                if (rt >= oddDoc.pageSizes.length) return lr;
                const rr = refPageRect(oddDoc, rt);
                const minX = Math.min(lr.x, rr.x);
                const minY = Math.min(lr.y, rr.y);
                const maxX = Math.max(lr.x + lr.width, rr.x + rr.width);
                const maxY = Math.max(lr.y + lr.height, rr.y + rr.height);
                return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
              })()
            : refPageRect(oddDoc, clamped);
        expect(pdfSpreadRect(oddDoc, idx)).toEqual(expected);
      }

      // 4. pdfPageIndexAtPoint parity (interiors, corners, gutters, desk margins)
      const samplePages = [0, 1, 2, 75, 132, 133, 198, 199];
      const probePoints: Point[] = [
        { x: -5000, y: -5000 },
        { x: 5000, y: 5000 },
      ];
      for (const p of samplePages) {
        const r = refPageRect(doc, p);
        probePoints.push(
          { x: r.x + r.width / 2, y: r.y + r.height / 2 }, // center
          { x: r.x, y: r.y }, // top-left corner
          { x: r.x + r.width, y: r.y + r.height }, // bottom-right corner
          { x: r.x + r.width / 2, y: r.y + r.height + 12 }, // vertical gutter
          { x: r.x + r.width + 12, y: r.y + r.height / 2 }, // horizontal gutter / desk
          { x: r.x - 50, y: r.y + r.height / 2 } // left desk margin
        );
      }
      for (const pt of probePoints) {
        expect(pdfPageIndexAtPoint(doc, pt, 75)).toBe(refPageIndexAtPoint(doc, pt, 75));
      }

      // 5. pdfVisiblePageIndices parity across viewport slices
      const viewRects: Rect[] = [
        { x: -2000, y: -2000, width: 500, height: 500 }, // completely before
        { x: -1000, y: 0, width: 2000, height: 1800 }, // top pages
        { x: -1000, y: 50000, width: 2000, height: 2200 }, // mid-doc
        { x: 40000, y: -1000, width: 2500, height: 2000 }, // mid-doc horizontal
        { x: -1000, y: 120000, width: 2000, height: 5000 }, // near end
      ];
      const p99 = refPageRect(doc, 99);
      viewRects.push(
        // Exact touching edge rect
        { x: p99.x - 50, y: p99.y + p99.height, width: p99.width + 100, height: 10 },
        // Pure gutter rect (no intersection)
        mode === 'continuousHorizontal'
          ? { x: p99.x + p99.width + 4, y: -100, width: 10, height: 200 }
          : { x: -100, y: p99.y + p99.height + 4, width: 200, height: 10 }
      );
      for (const vr of viewRects) {
        expect(pdfVisiblePageIndices(doc, vr, 99)).toEqual(refVisiblePageIndices(doc, vr, 99));
      }

      // 6. pdfOwningPageIndex parity across all 3 priority paths
      const p40 = refPageRect(doc, 40);
      const p41 = refPageRect(doc, 41);
      const p150 = refPageRect(doc, 150);
      const boundsProbes: Rect[] = [
        // Priority 1: center inside page
        { x: p40.x + 10, y: p40.y + 10, width: 50, height: 50 },
        { x: p150.x + p150.width - 20, y: p150.y + 20, width: 100, height: 40 },
        // Priority 2: center in gutter/desk, box overlaps two adjacent pages
        {
          x: (p40.x + p41.x) / 2,
          y: p40.y + p40.height - 5,
          width: 400,
          height: 60,
        },
        // Priority 3: zero overlap, nearest page center fallback (near gutter, far desk, extremes)
        { x: p40.x + p40.width + 200, y: p40.y + p40.height + 12, width: 10, height: 10 },
        { x: -3000, y: p150.y + p150.height / 2, width: 20, height: 20 },
        { x: 3000, y: p150.y + p150.height / 2, width: 20, height: 20 },
        { x: -99999, y: -99999, width: 10, height: 10 },
        { x: 999999, y: 999999, width: 10, height: 10 },
      ];
      for (const b of boundsProbes) {
        expect(pdfOwningPageIndex(doc, b)).toBe(refOwningPageIndex(doc, b));
      }

      // 7. pdfClosestPageIndex parity with and without visibleRange
      const tb = refTotalBounds(doc);
      const axisSpan = mode === 'continuousHorizontal' ? tb.width : tb.height;
      const axisPositions = [
        -500,
        0,
        axisSpan * 0.25,
        axisSpan * 0.5,
        axisSpan * 0.75,
        axisSpan,
        axisSpan + 500,
      ];
      for (const pos of axisPositions) {
        expect(pdfClosestPageIndex(doc, pos)).toBe(refClosestPageIndex(doc, pos));
        const wideRange = { top: pos - 400, bottom: pos + 400 };
        expect(pdfClosestPageIndex(doc, pos, wideRange)).toBe(
          refClosestPageIndex(doc, pos, wideRange)
        );
        // Grazing tiny overlap (<= 1pt) edge case
        const grazingRange = { top: pos - 0.4, bottom: pos + 0.4 };
        expect(pdfClosestPageIndex(doc, pos, grazingRange)).toBe(
          refClosestPageIndex(doc, pos, grazingRange)
        );
      }
    });
  }

  it('preserves exact lowest-index tie-breaking when pageGap is 0 and caches per (pageSizes, scrollMode, pageGap)', () => {
    const uniformSizes: PDFPageSize[] = Array.from({ length: 10 }, () => ({
      width: 600,
      height: 800,
    }));
    const gap0Doc = makePDFDoc(uniformSizes, 'continuous', 0);
    const gap24Doc = makePDFDoc(uniformSizes, 'continuous', 24);
    const twoPageGap0 = makePDFDoc(uniformSizes, 'twoPage', 0);

    // Touching boundary y=800 belongs to page 0 (lowest index) in continuous gap=0
    expect(pdfPageIndexAtPoint(gap0Doc, { x: 0, y: 800 }, 0)).toBe(0);
    expect(pdfPageIndexAtPoint(gap0Doc, { x: 0, y: 800 }, 0)).toBe(
      refPageIndexAtPoint(gap0Doc, { x: 0, y: 800 }, 0)
    );
    // Same pageSizes array with different pageGap must NOT return stale gap=0 rects
    expect(pdfPageRect(gap0Doc, 1).y).toBe(800);
    expect(pdfPageRect(gap24Doc, 1).y).toBe(824);
    // Same pageSizes array with different scrollMode must NOT return stale continuous rects
    expect(pdfPageRect(twoPageGap0, 1).y).toBe(0);
    expect(pdfPageRect(twoPageGap0, 1).x).toBe(0);

    // Equal-area overlap tie between page 0 and page 1 breaks to page 0
    const tieBounds: Rect = { x: -100, y: 750, width: 200, height: 100 };
    expect(pdfOwningPageIndex(gap0Doc, tieBounds)).toBe(0);

    // Equidistant nearest-center tie in gap=24 gutter between page 0 (center y=400) and page 1 (center y=1224)
    // Midpoint is y=812; a tiny box outside both pages horizontally at y=812 is equidistant to page 0 and page 1
    const gutterTie: Rect = { x: 500, y: 811, width: 2, height: 2 };
    expect(pdfOwningPageIndex(gap24Doc, gutterTie)).toBe(refOwningPageIndex(gap24Doc, gutterTie));
    expect(pdfOwningPageIndex(gap24Doc, gutterTie)).toBe(0);
  });

  it('computes pdfPageTranslationDeltas and computePDFAnnotatedPages accurately on 200-page docs', () => {
    const contDoc = makePDFDoc(pageSizes200, 'continuous', 24);
    const twoDoc = makePDFDoc(pageSizes200, 'twoPage', 24);
    const horizDoc = makePDFDoc(pageSizes200, 'continuousHorizontal', 16);

    const deltasContToTwo = pdfPageTranslationDeltas(contDoc, twoDoc);
    expect(deltasContToTwo).toHaveLength(200);
    for (let i = 0; i < 200; i++) {
      const oldR = refPageRect(contDoc, i);
      const newR = refPageRect(twoDoc, i);
      expect(deltasContToTwo[i]).toEqual({ dx: newR.x - oldR.x, dy: newR.y - oldR.y });
    }

    const deltasTwoToHoriz = pdfPageTranslationDeltas(twoDoc, horizDoc);
    expect(deltasTwoToHoriz).toHaveLength(200);
    for (let i = 0; i < 200; i++) {
      const oldR = refPageRect(twoDoc, i);
      const newR = refPageRect(horizDoc, i);
      expect(deltasTwoToHoriz[i]).toEqual({ dx: newR.x - oldR.x, dy: newR.y - oldR.y });
    }

    // Place annotations on pages 0, 99, and 199 and verify computePDFAnnotatedPages
    const r0 = pdfPageRect(contDoc, 0);
    const r99 = pdfPageRect(contDoc, 99);
    const r199 = pdfPageRect(contDoc, 199);

    const summaries = computePDFAnnotatedPages(contDoc, {
      strokes: [makeStroke('s0', r0.x + 20, r0.y + 20)],
      fills: [makeFill('f99', r99.x + 20, r99.y + 20)],
      shapes: [makeShape('sh99', r99.x + 100, r99.y + 100)],
      textLabels: [makeTextLabel('t199', r199.x + 20, r199.y + 20)],
      placedImages: [makeImage('img199', r199.x + 100, r199.y + 100)],
    });

    expect(summaries).toEqual([
      { pageIndex: 0, drawingCount: 1, markupCount: 0, noteCount: 0, redactionCount: 0, totalCount: 1 },
      { pageIndex: 99, drawingCount: 2, markupCount: 0, noteCount: 0, redactionCount: 0, totalCount: 2 },
      { pageIndex: 199, drawingCount: 2, markupCount: 0, noteCount: 0, redactionCount: 0, totalCount: 2 },
    ]);
  });
});

describe('P0 #8 — pdfFormsAndSecurity checkAndUnlockPDF dead load removal guardrails', () => {
  it('handles empty PDF bytes and preserves web security helpers', async () => {
    const emptyRes = await checkAndUnlockPDF(new Uint8Array(0));
    expect(emptyRes).toEqual({ status: 'error', message: 'Empty PDF data.' });

    expect(isPDFSecurityEnabled(null)).toBe(false);
    expect(
      isPDFSecurityEnabled({
        userPassword: '',
        ownerPassword: '',
        allowPrinting: true,
        allowCopying: true,
        allowModifying: true,
      }),
    ).toBe(false);
    expect(
      isPDFSecurityEnabled({
        userPassword: 'secret',
        ownerPassword: '',
        allowPrinting: true,
        allowCopying: true,
        allowModifying: true,
      }),
    ).toBe(true);

    const sampleBytes = new Uint8Array([1, 2, 3, 4]);
    const enc = await encryptPDFBytesWeb(sampleBytes, {
      userPassword: 'secret',
      ownerPassword: '',
      allowPrinting: true,
      allowCopying: true,
      allowModifying: true,
    });
    expect(enc.bytes).toBe(sampleBytes);
    expect(enc.encrypted).toBe(false);
    expect(enc.note).toBeTruthy();
  });
});
