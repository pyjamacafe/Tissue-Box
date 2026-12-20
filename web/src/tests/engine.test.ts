import { describe, expect, it } from 'vitest';
import {
  clampRadialCenter,
  computeRadialSectors,
  hitTestRadialSector,
  RADIAL_COLOR_SLOT_ANGLE,
  RADIAL_FLICK_DEADZONE,
  RADIAL_SHELL_SIZE,
  resolveRadialToolbarItems,
} from '../components/RadialPalette';
import {
  boundingBox,
  connectorEndTangents,
  connectorMidpoint,
  constrainShapeEnd,
  effectiveEndArrowhead,
  effectiveStartArrowhead,
  eraseStrokes,
  fillContainsPoint,
  imageRotatedCorners,
  pointInPolygon,
  recognizeShape,
  resizedRect,
  shapeContainsPoint,
  shapeLabelAnchor,
  simplifyRDP,
  smoothCatmullRom,
  smoothStrokePoints,
  snapRotationAngle,
  SpatialHashGrid,
  textLabelCenter,
  textLabelContainsPoint,
  textLabelSize,
} from '../engine/geometry';
import { computeFillContours } from '../engine/floodFill';
import { CanvasHistory } from '../engine/history';
import {
  applyColorTag,
  editableDomToMarkdown,
  isInsideUnclosedCodeFence,
  markdownPlainText,
  markdownToEditableHtml,
  parseMarkdown,
  toggleMarkdownWrap,
  tokenizeCodeBlock,
  type RichDomNode,
} from '../engine/markdown';
import { PDFDocument, degrees } from 'pdf-lib';
import {
  bytesToBase64,
  decodeWBFile,
  decodeWBJson,
  decodeWBBinary,
  encodeWBBinary,
  encodeWBJson,
  isBinaryWB,
} from '../engine/wbCodec';
import {
  clampFinderColumnWidth,
  DEFAULT_FINDER_COLUMN_WIDTHS,
  FINDER_COLUMN_WIDTHS_STORAGE_KEY,
  loadFinderColumnWidths,
  sanitizeFinderColumnWidths,
  saveFinderColumnWidths,
} from '../utils/finderListColumns';
import {
  clickFinderItem,
  emptyFinderSelection,
  moveFinderSelection,
  orderedSelectedFinderIds,
  pruneFinderSelection,
  selectAllFinderItems,
} from '../utils/finderListSelection';
import {
  exportAnnotatedPDFBytes,
  exportCanvasPDFBytes,
  exportScenesPDFBytes,
} from '../engine/pdfExport';
import {
  clampPDFViewport,
  computePDFAnnotatedPages,
  pdfClosestPageIndex,
  pdfFitHeightViewport,
  pdfFitWidthViewport,
  pdfPageIndexAtPoint,
  pdfPageRect,
  pdfTotalBounds,
  pdfViewportForZoomMode,
  pdfVisiblePageIndices,
  shouldAutoCollapsePDFSidebarOnHorizontalShrink,
} from '../engine/pdfLayout';
import { extractPDFPageSizes } from '../engine/pdfRenderer';
import {
  cropPDFPages,
  deletePDFPages,
  extractPDFPages,
  insertBlankPDFPage,
  mergePDFPages,
  reorderPDFPages,
  rotatePDFPages,
  type PDFEditableState,
} from '../engine/pdfPageEditor';
import {
  applyFormFieldsAndMetadataToPDF,
  encryptPDFBytesWeb,
  inspectPDFDocument,
} from '../engine/pdfFormsAndSecurity';
import {
  estimateFilteredPDFBytes,
} from '../engine/pdfExportFiltersAndOCR';
import { parsePDFPageQuery } from '../components/PDFNavigation';
import { drawSmoothPolygon } from '../components/CanvasStage';
import { signatureToCanvasStrokes } from '../engine/signatureStore';
import { createStarterTissueSaveData } from '../engine/starterTissue';
import { BoardStore, computePDFContentHash } from '../store/boardStore';
import { DrawingStore } from '../store/drawingStore';
import { buildBoardUrl, parseBoardIdFromLocation } from '../utils/boardUrl';
import {
  formatDesktopPlatformLabel,
  getDesktopBridge,
  isDesktopApp,
  type TissueBoxDesktopBridge,
} from '../utils/desktopBridge';
import {
  buildGitHubIssueUrl,
  diagnosticsLogger,
  GITHUB_ISSUES_NEW_URL,
} from '../utils/diagnosticsLogger';
import {
  boardKindLabel,
  defaultSortDirection,
  groupBoardsByFolderForListView,
  sortBoardsForLibrary,
} from '../utils/boardListSort';
import {
  buildReleaseDownloadGroups,
  detectUserOS,
  dismissPrivacyBannerForVersion,
  shouldShowPrivacyBanner,
} from '../utils/appDownloads';
import {
  clampStrokeSmoothing,
  DEFAULT_LIGHT_PRESETS,
  DEFAULT_STROKE_SMOOTHING,
  describeStrokeSmoothing,
  generateId,
  type CanvasShape,
  type FillShape,
  type PDFCanvasDocument,
  type PlacedImage,
  type Point,
  type SaveData,
  type Stroke,
  type TextLabel,
} from '../types/model';

const black = { r: 0, g: 0, b: 0, a: 1 };

function makeStroke(points: Point[], opts?: Partial<Stroke>): Stroke {
  return {
    id: generateId(),
    points,
    color: black,
    lineWidth: 2,
    isEraser: false,
    presetIndex: 0,
    isCatmullRom: true,
    isSharpie: false,
    ...opts,
  };
}

describe('GeometryEngine', () => {
  it('simplifies collinear points via RDP', () => {
    const pts: Point[] = [];
    for (let i = 0; i <= 20; i++) pts.push({ x: i * 5, y: 0 });
    const simplified = simplifyRDP(pts, 0.3);
    expect(simplified.length).toBe(2);
    expect(simplified[0]).toEqual({ x: 0, y: 0 });
    expect(simplified[1]).toEqual({ x: 100, y: 0 });
  });

  it('produces Catmull-Rom cubic control points and preserves sharp corners & endpoints', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 20, y: 0 },
      { x: 30, y: 5 },
    ];
    const smooth = smoothCatmullRom(pts);
    expect(smooth.length).toBe(1 + (pts.length - 1) * 3);
    expect(smooth[0]).toEqual(pts[0]);
    expect(smooth[smooth.length - 1]).toEqual(pts[pts.length - 1]);

    // Crisp 90-degree L-corner must not be melted/rounded off
    const cornerPts = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 50 },
    ];
    const cornerSmooth = smoothCatmullRom(cornerPts);
    // Vertex index 1 sits at result[3]
    expect(cornerSmooth[3].x).toBeCloseTo(50, 4);
    expect(cornerSmooth[3].y).toBeCloseTo(0, 4);

    // 55° curved bend must remain C1 tangent-continuous (no polygonal edge/kink)
    const angle = (55 * Math.PI) / 180;
    const arcPts: Point[] = [
      { x: 0, y: 0 },
      { x: 12, y: 0 },
      { x: 12 + 12 * Math.cos(angle), y: 12 * Math.sin(angle) },
      {
        x: 12 + 12 * Math.cos(angle) + 12 * Math.cos(2 * angle),
        y: 12 * Math.sin(angle) + 12 * Math.sin(2 * angle),
      },
    ];
    const arcBez = smoothCatmullRom(arcPts);
    const vInX = arcBez[3].x - arcBez[2].x;
    const vInY = arcBez[3].y - arcBez[2].y;
    const vOutX = arcBez[4].x - arcBez[3].x;
    const vOutY = arcBez[4].y - arcBez[3].y;
    const cosJoin = (vInX * vOutX + vInY * vOutY) / (Math.hypot(vInX, vInY) * Math.hypot(vOutX, vOutY));
    expect(cosJoin).toBeGreaterThan(0.999);
  });

  it('smooths jitter with shrink-free Taubin pass while preserving corners, endpoints, and settings', () => {
    expect(DEFAULT_STROKE_SMOOTHING).toBeCloseTo(0.5, 6);
    expect(clampStrokeSmoothing(-1)).toBe(0);
    expect(clampStrokeSmoothing(2)).toBe(1);
    expect(clampStrokeSmoothing(Number.NaN)).toBeCloseTo(0.5, 6);
    expect(describeStrokeSmoothing(0)).toBe('Light');
    expect(describeStrokeSmoothing(0.25)).toBe('Natural');
    expect(describeStrokeSmoothing(0.5)).toBe('Smooth');
    expect(describeStrokeSmoothing(0.75)).toBe('Silky');
    expect(describeStrokeSmoothing(0.95)).toBe('Ultra');

    const jitter: Point[] = Array.from({ length: 16 }, (_, i) => ({
      x: i * 4,
      y: i % 2 === 0 ? 0 : 1.5,
    }));
    const yEnergy = (pts: Point[]) =>
      pts.slice(1).reduce((acc, p, idx) => acc + Math.abs(p.y - pts[idx].y), 0);

    const s0 = smoothStrokePoints(jitter, 0);
    const s50 = smoothStrokePoints(jitter, 0.5);
    const s100 = smoothStrokePoints(jitter, 1.0);
    for (const res of [s0, s50, s100]) {
      expect(res[0]).toEqual(jitter[0]);
      expect(res[res.length - 1]).toEqual(jitter[jitter.length - 1]);
    }
    expect(yEnergy(s0)).toBeLessThan(yEnergy(jitter));
    expect(yEnergy(s50)).toBeLessThan(yEnergy(s0));
    expect(yEnergy(s100)).toBeLessThan(yEnergy(s50));

    // Medium-frequency hand wobble reduces substantially above 50%
    const wobble: Point[] = Array.from({ length: 36 }, (_, i) => ({
      x: i * 4,
      y: 3.0 * Math.sin((i * Math.PI) / 3.0),
    }));
    const w0 = smoothStrokePoints(wobble, 0);
    const w50 = smoothStrokePoints(wobble, 0.5);
    const w100 = smoothStrokePoints(wobble, 1.0);
    expect(yEnergy(w0)).toBeLessThan(yEnergy(wobble));
    expect(yEnergy(w50)).toBeLessThan(yEnergy(w0));
    expect(yEnergy(w100)).toBeLessThan(yEnergy(w50) * 0.8);

    // 90° sharp corner remains crisp
    const corner: Point[] = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 10 },
      { x: 30, y: 20 },
      { x: 30, y: 30 },
    ];
    const cornerS = smoothStrokePoints(corner, 1.0);
    expect(cornerS[3].x).toBeCloseTo(30, 8);
    expect(cornerS[3].y).toBeCloseTo(0, 8);

    // Circle stays shrink-free even at 100%
    const r = 40;
    const circle: Point[] = Array.from({ length: 36 }, (_, i) => {
      const a = (i / 35) * 2 * Math.PI;
      return { x: 100 + r * Math.cos(a), y: 100 + r * Math.sin(a) };
    });
    const circleS = smoothStrokePoints(circle, 1.0);
    const avgR = circleS.reduce((acc, p) => acc + Math.hypot(p.x - 100, p.y - 100), 0) / circleS.length;
    expect(avgR).toBeGreaterThan(r * 0.92);

    // DrawingStore end-to-end smoothing + portable settings round-trip
    const store = new DrawingStore();
    expect(store.getSnapshot().appSettings.strokeSmoothing).toBeCloseTo(0.5, 6);
    store.setAppSettings({ strokeSmoothing: 0.75 });
    const exported = store.exportSettingsJson();
    store.setAppSettings({ strokeSmoothing: 0.1 });
    store.importSettingsJson(exported);
    expect(store.getSnapshot().appSettings.strokeSmoothing).toBeCloseTo(0.75, 6);

    const drawWobble = (amount: number) => {
      store.setAppSettings({ strokeSmoothing: amount });
      store.beginStroke(wobble[0], false);
      for (const p of wobble.slice(1)) store.addStrokePoint(p);
      store.endStroke();
      return store.getSnapshot().strokes[store.getSnapshot().strokes.length - 1];
    };
    const st0 = drawWobble(0);
    const st50 = drawWobble(0.5);
    const st100 = drawWobble(1.0);
    expect(yEnergy(st0.points)).toBeLessThan(yEnergy(wobble));
    expect(yEnergy(st50.points)).toBeLessThan(yEnergy(st0.points));
    expect(yEnergy(st100.points)).toBeLessThan(yEnergy(st50.points));
    for (const st of [st0, st50, st100]) {
      expect(st.points[0].x).toBeCloseTo(wobble[0].x, 6);
      expect(st.points[0].y).toBeCloseTo(wobble[0].y, 6);
      expect(st.points[st.points.length - 1].x).toBeCloseTo(wobble[wobble.length - 1].x, 6);
      expect(st.points[st.points.length - 1].y).toBeCloseTo(wobble[wobble.length - 1].y, 6);
    }
  });

  it('supports SpatialHashGrid incremental sync and query', () => {
    const grid = new SpatialHashGrid(256);
    const s1 = makeStroke([
      { x: 0, y: 0 },
      { x: 40, y: 40 },
    ]);
    const s2 = makeStroke([
      { x: 1000, y: 1000 },
      { x: 1050, y: 1050 },
    ]);
    grid.sync([s1]);
    expect(grid.queryIndices({ x: -10, y: -10, width: 80, height: 80 })).toEqual([0]);
    grid.sync([s1, s2]);
    expect(grid.queryIndices({ x: 990, y: 990, width: 80, height: 80 })).toEqual([1]);
  });

  it('erases strokes in full and partial modes with target filters', () => {
    const pen = makeStroke(
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
        { x: 150, y: 0 },
      ],
      { isSharpie: false }
    );
    const sharpie = makeStroke(
      [
        { x: 0, y: 0 },
        { x: 150, y: 0 },
      ],
      { isSharpie: true }
    );
    const eraser = makeStroke(
      [
        { x: 75, y: -10 },
        { x: 75, y: 10 },
      ],
      { isEraser: true, lineWidth: 16 }
    );

    const penOnly = eraseStrokes([pen, sharpie], eraser, 'full', 'pen', generateId);
    expect(penOnly.map((s) => s.id)).toEqual([sharpie.id]);

    const partial = eraseStrokes([pen], eraser, 'partial', 'all', generateId);
    expect(partial.length).toBe(2);
  });

  it('snaps line, circle, and rectangle in recognizeShape', () => {
    const linePts = Array.from({ length: 11 }, (_, i) => ({ x: i * 15, y: Math.sin(i) * 1.5 }));
    const snappedLine = recognizeShape(linePts);
    expect(snappedLine).not.toBeNull();
    expect(snappedLine![0].x).toBeCloseTo(0, 1);
    expect(snappedLine![snappedLine!.length - 1].x).toBeCloseTo(150, 1);

    const circlePts = Array.from({ length: 33 }, (_, i) => {
      const a = (i / 32) * Math.PI * 2;
      return { x: 100 + Math.cos(a) * 50, y: 100 + Math.sin(a) * 50 };
    });
    const snappedCircle = recognizeShape(circlePts);
    expect(snappedCircle?.length).toBe(65);
  });

  it('ignores trailing pointer moves after Draw & Hold snaps a loop to a circle (no extra chord)', () => {
    const store = new DrawingStore(false);
    // Draw a loop starting & ending at 12-o'clock (top of circle)
    const loopPts = Array.from({ length: 33 }, (_, i) => {
      const a = -Math.PI / 2 + (i / 32) * Math.PI * 2;
      return { x: 100 + Math.cos(a) * 50, y: 100 + Math.sin(a) * 50 };
    });
    store.beginStroke(loopPts[0], false);
    for (let i = 1; i < loopPts.length; i++) {
      store.addStrokePoint(loopPts[i]);
    }
    expect(store.snapCurrentStrokeToShape()).toBe(true);
    const snappedLen = store.getSnapshot().currentStroke!.points.length;

    // Simulate cursor nudge at 12-o'clock before release (far from circle's 3-o'clock end point)
    store.addStrokePoint({ x: 102, y: 49 });
    store.addStrokePoint({ x: 104, y: 50 });
    store.endStroke(1);

    const committed = store.getSnapshot().strokes[0];
    expect(committed.points.length).toBe(snappedLen);
    expect(committed.points[committed.points.length - 1].x).toBeCloseTo(committed.points[0].x, 5);
    expect(committed.points[committed.points.length - 1].y).toBeCloseTo(committed.points[0].y, 5);
  });

  it('subtracts overlap without blending and preserves outer fills in replace mode', () => {
    const store = new DrawingStore(false);
    // Draw two overlapping rectangles using the Fill tool (with outline)
    const drawRectFill = (x: number, y: number, w: number, h: number, presetIdx: number) => {
      store.selectFillPreset(presetIdx);
      store.beginFillDraw({ x, y });
      store.addFillDrawPoint({ x: x + w, y });
      store.addFillDrawPoint({ x: x + w, y: y + h });
      store.addFillDrawPoint({ x, y: y + h });
      store.endFillDraw(1);
    };

    drawRectFill(0, 0, 120, 120, 1);    // Shape A: [0..120, 0..120]
    drawRectFill(60, 0, 120, 120, 2);   // Shape B: [60..180, 0..120] (replaces overlap in A)
    expect(store.getSnapshot().fills.length).toBe(2);

    // Tap inside the overlapping region [60..120, 0..120] with a 3rd color in replace mode
    store.selectFillPreset(3);
    expect(store.floodFill({ x: 90, y: 60 })).toBe(true);
    const fillsAfter = store.getSnapshot().fills;
    expect(fillsAfter.length).toBe(3);

    // Every point should belong to exactly ONE fill (zero double-blending, no outer fill lost)
    const countAt = (pt: { x: number; y: number }) =>
      fillsAfter.filter((f) => fillContainsPoint(f, pt)).length;
    expect(countAt({ x: 25, y: 60 })).toBe(1);   // Left crescent of A preserved
    expect(countAt({ x: 155, y: 60 })).toBe(1);  // Right crescent of B preserved
    expect(countAt({ x: 90, y: 60 })).toBe(1);   // Common region has ONLY the new fill (no blend)

    // Re-tapping the same overlapping region replaces only the overlap fill
    store.selectFillPreset(4);
    expect(store.floodFill({ x: 90, y: 60 })).toBe(true);
    expect(store.getSnapshot().fills.length).toBe(3);
  });

  it('builds a rectangular selection boundary around lassoed items instead of the raw lasso arc', () => {
    const store = new DrawingStore(false);
    store.beginStroke({ x: 50, y: 50 }, false);
    store.addStrokePoint({ x: 150, y: 50 });
    store.addStrokePoint({ x: 150, y: 150 });
    store.addStrokePoint({ x: 50, y: 150 });
    store.endStroke(1);

    // Draw a wide semicircular lasso enclosing the stroke
    store.beginLasso({ x: 0, y: 180 });
    for (let i = 1; i <= 16; i++) {
      const a = Math.PI - (i / 16) * Math.PI;
      store.addLassoPoint({ x: 100 + Math.cos(a) * 140, y: 180 - Math.sin(a) * 180 });
    }
    store.endLasso(1);

    const snap = store.getSnapshot();
    expect(snap.selectedStrokeIds.length).toBe(1);
    // Rounded-rectangle paddedBoundingPolygon has 9 vertices tightly wrapping [50..150, 50..150]
    expect(snap.selectionBoundary.length).toBe(9);
    const minX = Math.min(...snap.selectionBoundary.map((p) => p.x));
    const maxX = Math.max(...snap.selectionBoundary.map((p) => p.x));
    const minY = Math.min(...snap.selectionBoundary.map((p) => p.y));
    const maxY = Math.max(...snap.selectionBoundary.map((p) => p.y));
    expect(minX).toBeGreaterThan(30);
    expect(maxX).toBeLessThan(170);
    expect(minY).toBeGreaterThan(30);
    expect(maxY).toBeLessThan(170);
  });

  it('handles cardinal magnetic snap and 15-degree step snap', () => {
    const near90 = ((90 - 2.5) * Math.PI) / 180;
    const s90 = snapRotationAngle(near90, false);
    expect(s90.snapped).toBe(true);
    expect(s90.angle).toBeCloseTo(Math.PI / 2, 5);

    const step = snapRotationAngle((37 * Math.PI) / 180, true);
    expect(step.snapped).toBe(true);
    expect(step.angle).toBeCloseTo((30 * Math.PI) / 180, 5);
  });

  it('guards resizedRect against invalid dimensions and computes rotated image bounds', () => {
    expect(resizedRect({ x: 0, y: 0, width: 0, height: 50 }, 2, { width: 10, height: 10 })).toBeNull();
    const img: PlacedImage = {
      id: generateId(),
      position: { x: 0, y: 0 },
      size: { width: 100, height: 40 },
      imageDataBase64: '',
      rotation: Math.PI / 2,
    };
    const corners = imageRotatedCorners(img);
    expect(corners.length).toBe(4);
    const box = boundingBox([], [img]);
    expect(box?.width).toBeCloseTo(40, 1);
    expect(box?.height).toBeCloseTo(100, 1);
  });
});

describe('FloodFillEngine', () => {
  it('fills a closed rectangle and aborts without bleeding on open shapes', () => {
    const closedBox = makeStroke(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
        { x: 0, y: 0 },
      ],
      { lineWidth: 3 }
    );
    const contours = computeFillContours({ x: 50, y: 50 }, [closedBox], 2.5);
    expect(contours).not.toBeNull();
    expect(contours!.length).toBeGreaterThanOrEqual(1);
    expect(pointInPolygon({ x: 50, y: 50 }, contours![0])).toBe(true);

    // Open U-shape should abort cleanly
    const openShape = makeStroke(
      [
        { x: 0, y: 0 },
        { x: 0, y: 100 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
      ],
      { lineWidth: 3 }
    );
    expect(computeFillContours({ x: 50, y: 50 }, [openShape], 2.5)).toBeNull();
  });

  it('supports interior holes with even-odd fill containment', () => {
    const outer = makeStroke([
      { x: 0, y: 0 },
      { x: 120, y: 0 },
      { x: 120, y: 120 },
      { x: 0, y: 120 },
      { x: 0, y: 0 },
    ]);
    const inner = makeStroke([
      { x: 40, y: 40 },
      { x: 80, y: 40 },
      { x: 80, y: 80 },
      { x: 40, y: 80 },
      { x: 40, y: 40 },
    ]);
    const contours = computeFillContours({ x: 20, y: 20 }, [outer, inner], 1.5);
    expect(contours).not.toBeNull();
    expect(contours!.length).toBe(2);
    const fill: FillShape = {
      id: generateId(),
      contours: contours!,
      color: black,
      opacity: 0.5,
      presetIndex: 0,
    };
    expect(fillContainsPoint(fill, { x: 20, y: 20 })).toBe(true);
    expect(fillContainsPoint(fill, { x: 60, y: 60 })).toBe(false);
  });
});

describe('CanvasHistory & Swift-compatible .wb codec', () => {
  it('enforces bounded undo/redo stack', () => {
    const history = new CanvasHistory(3);
    for (let i = 0; i < 5; i++) {
      history.record({
        strokes: [makeStroke([{ x: i, y: i }, { x: i + 10, y: i + 10 }])],
        placedImages: [],
        fills: [],
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectionBoundary: [],
      });
    }
    expect(history.undoCount).toBe(3);
    const restored = history.undo({
      strokes: [],
      placedImages: [],
      fills: [],
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectionBoundary: [],
    });
    expect(restored?.strokes[0].points[0].x).toBe(4);
    expect(history.canRedo).toBe(true);
  });

  it('round-trips Swift-compatible .wb JSON ([x,y] CGPoints and {x,y} CodablePoints)', () => {
    const swiftJson = JSON.stringify({
      strokes: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          points: [
            [10, 20],
            [30, 40],
          ],
          color: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
          lineWidth: 3,
          isEraser: false,
          presetIndex: 2,
          isCatmullRom: true,
          isSharpie: true,
        },
      ],
      placedImages: [
        {
          id: '22222222-2222-2222-2222-222222222222',
          position: { x: 50, y: 60 },
          size: { x: 120, y: 80 },
          imageData: 'AQID',
          rotation: 0.5,
        },
      ],
      fills: [
        {
          id: '33333333-3333-3333-3333-333333333333',
          contours: [[[0, 0], [10, 0], [10, 10]]],
          color: { r: 0, g: 0.35, b: 1, a: 1 },
          opacity: 0.25,
          presetIndex: 5,
        },
      ],
      scenes: [
        {
          id: '44444444-4444-4444-4444-444444444444',
          name: 'Scene 1',
          centerX: 100,
          centerY: 200,
          scale: 1.5,
        },
      ],
    });

    const decoded = decodeWBJson(swiftJson);
    expect(decoded.strokes[0].points[1]).toEqual({ x: 30, y: 40 });
    expect(decoded.placedImages[0].size).toEqual({ width: 120, height: 80 });
    expect(decoded.placedImages[0].rotation).toBe(0.5);
    expect(decoded.fills[0].contours[0][2]).toEqual({ x: 10, y: 10 });
    expect(decoded.scenes[0].name).toBe('Scene 1');

    const reencoded = JSON.parse(encodeWBJson(decoded));
    expect(reencoded.strokes[0].points[0]).toEqual([10, 20]);
    expect(reencoded.placedImages[0].size).toEqual({ x: 120, y: 80 });
  });
});

describe('DrawingStore Phase 2 (Lasso, Rotation Handle, Images, Scenes)', () => {
  it('supports tap-to-select for Pen, Sharpie, Fill, and clearLassoSelection', () => {
    const store = new DrawingStore(false);
    const pen = makeStroke(
      [
        { x: 0, y: 0 },
        { x: 80, y: 0 },
      ],
      { isSharpie: false }
    );
    const sharpie = makeStroke(
      [
        { x: 0, y: 100 },
        { x: 80, y: 100 },
      ],
      { isSharpie: true }
    );
    const fill: FillShape = {
      id: generateId(),
      contours: [
        [
          { x: 200, y: 0 },
          { x: 280, y: 0 },
          { x: 280, y: 80 },
          { x: 200, y: 80 },
        ],
      ],
      color: { r: 0, g: 0.35, b: 1, a: 1 },
      opacity: 0.5,
      presetIndex: 5,
    };
    store.loadSaveData({ strokes: [pen, sharpie], fills: [fill], placedImages: [], scenes: [] });
    store.selectTool('select');

    // Tap pen via beginLasso + endLasso
    store.beginLasso({ x: 40, y: 2 });
    store.endLasso(1);
    expect(store.getSnapshot().selectedStrokeIds).toEqual([pen.id]);
    expect(store.getSnapshot().selectionBoundary.length).toBeGreaterThan(0);

    // Tap sharpie
    expect(store.selectElement({ x: 40, y: 100 }, 1)).toBe(true);
    expect(store.getSnapshot().selectedStrokeIds).toEqual([sharpie.id]);

    // Tap fill
    expect(store.selectElement({ x: 240, y: 40 }, 1)).toBe(true);
    expect(store.getSnapshot().selectedFillIds).toEqual([fill.id]);

    // Esc / clearLassoSelection stays in select tool
    store.clearLassoSelection();
    expect(store.getSnapshot().currentTool).toBe('select');
    expect(store.hasAnySelectionOrLasso).toBe(false);

    // Empty lasso leaves no stale boundary
    store.beginLasso({ x: 450, y: 450 });
    store.addLassoPoint({ x: 550, y: 450 });
    store.addLassoPoint({ x: 550, y: 550 });
    store.addLassoPoint({ x: 450, y: 550 });
    store.endLasso(1);
    expect(store.getSnapshot().selectionBoundary).toEqual([]);
  });

  it('rotates strokes and placed images via handle, supports single undo and reset', () => {
    const store = new DrawingStore(false);
    const s = makeStroke([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
    store.loadSaveData({ strokes: [s], fills: [], placedImages: [], scenes: [] });
    store.selectTool('select');
    store.selectElement({ x: 50, y: 0 }, 1);
    expect(store.canResetSelectionRotation).toBe(false);

    const geom = store.rotationHandleGeometry(1)!;
    expect(geom).not.toBeNull();
    expect(store.hitTestRotateHandle(geom.handleCenter, 1)).toBe(true);

    // Drag 90° clockwise
    store.beginRotate(geom.handleCenter, 1);
    store.updateRotate({ x: geom.pivot.x + 15, y: geom.pivot.y - 25 }, false);
    store.updateRotate({ x: geom.pivot.x + 28, y: geom.pivot.y }, false);
    store.commitRotate();

    expect(store.canResetSelectionRotation).toBe(true);
    expect(store.activeRotationLabel).toBe('90°');
    const rotated = store.getSnapshot().strokes[0].points;
    expect(rotated[0].x).toBeCloseTo(50, 0);
    expect(rotated[0].y).toBeCloseTo(-50, 0);

    // Reset Rotation
    store.resetSelectionRotation();
    expect(store.canResetSelectionRotation).toBe(false);
    expect(store.getSnapshot().strokes[0].points[0].x).toBeCloseTo(0, 0);

    // PlacedImage rotation persists across re-select
    store.addImageFromDataUrl('data:image/png;base64,AQID', 80, 40, 0, { x: 300, y: 300 });
    const imgGeom = store.rotationHandleGeometry(1)!;
    store.beginRotate(imgGeom.handleCenter, 1);
    store.updateRotate({ x: imgGeom.pivot.x + 40, y: imgGeom.pivot.y - 40 }, true);
    store.commitRotate();
    expect(store.getSnapshot().placedImages[0].rotation).toBeCloseTo(Math.PI / 4, 4);

    store.clearSelection();
    store.selectElement({ x: 300, y: 300 }, 1);
    expect(store.canResetSelectionRotation).toBe(true);
    expect(store.activeRotationLabel).toBe('45°');
    store.resetSelectionRotation();
    expect(store.getSnapshot().placedImages[0].rotation).toBeCloseTo(0, 5);
  });

  it('supports Scenes CRUD, reorder, and navigation', () => {
    const store = new DrawingStore(false);
    store.reportViewport({ x: 10, y: 20 }, 1.2);
    const s1 = store.addScene('Intro');
    store.reportViewport({ x: 300, y: 400 }, 2.0);
    const s2 = store.addScene('Diagram');

    expect(store.getSnapshot().scenes.length).toBe(2);
    store.renameScene(s1.id, 'Overview');
    expect(store.getSnapshot().scenes[0].name).toBe('Overview');
    store.moveScene(0, 1);
    expect(store.getSnapshot().scenes[0].id).toBe(s2.id);

    store.goToNextScene();
    expect(store.getSnapshot().activeSceneId).toBe(s1.id);
    store.deleteScene(s1.id);
    expect(store.getSnapshot().scenes.length).toBe(1);
  });

  it('captures actual initial viewport center for default Scene 1', () => {
    const store = new DrawingStore(false);
    const defaultScene = { id: generateId(), name: 'Scene 1', centerX: 0, centerY: 0, scale: 1 };
    store.loadSaveData({ strokes: [], fills: [], placedImages: [], shapes: [], textLabels: [], scenes: [defaultScene] });
    store.requestDefaultSceneCapture();
    store.reportViewport({ x: 720, y: 450 }, 1);

    expect(store.getSnapshot().scenes[0].centerX).toBe(720);
    expect(store.getSnapshot().scenes[0].centerY).toBe(450);
    expect(store.getSnapshot().scenes[0].scale).toBe(1);

    // Subsequent panning must NOT overwrite Scene 1
    store.reportViewport({ x: 1500, y: 1200 }, 1);
    expect(store.getSnapshot().scenes[0].centerX).toBe(720);
    expect(store.getSnapshot().scenes[0].centerY).toBe(450);
  });
});

describe('Phase 3 (BoardStore Trash/Restore & Vector PDF Export)', () => {
  it('persists boards, folders, thumbnails, and 30-day trash restore/purge', async () => {
    const bs = new BoardStore(true);
    const s = makeStroke([
      { x: 0, y: 0 },
      { x: 50, y: 50 },
    ]);
    await bs.saveBoard('b1', { strokes: [s], fills: [], placedImages: [], scenes: [] });
    await bs.saveIndex({
      boards: [{ id: 'b1', name: 'Napkin 1', created: 1000, modified: 2000, isPinned: true }],
      folders: [{ id: 'f1', name: 'Work', boardIds: ['b1'] }],
    });

    const idx = await bs.loadIndex();
    expect(idx.boards[0].isPinned).toBe(true);
    expect(idx.folders[0].name).toBe('Work');

    const now = Date.now();
    const trash = await bs.trashBoard('b1', 'Napkin 1', now);
    expect(trash.length).toBe(1);
    expect(await bs.loadBoard('b1')).toBeNull();

    const restored = await bs.restoreBoard('b1', 'b2');
    expect(restored?.name).toBe('Napkin 1');
    expect(restored?.data.strokes.length).toBe(1);
    expect((await bs.loadBoard('b2'))?.strokes.length).toBe(1);
    expect((await bs.loadTrash()).length).toBe(0);

    // Entries older than 30 days are auto-purged
    await bs.trashBoard('old', 'Ancient', now - 31 * 24 * 3600 * 1000);
    expect((await bs.loadTrash(now)).length).toBe(0);
  });

  it('exports valid vector PDF for single canvas and multi-page scenes', async () => {
    const s = makeStroke([
      { x: 0, y: 0 },
      { x: 100, y: 50 },
      { x: 200, y: 10 },
    ]);
    const pdfBytes = await exportCanvasPDFBytes({
      strokes: [s],
      fills: [],
      placedImages: [],
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: false,
      isWarmPaper: true,
    });
    expect(pdfBytes).not.toBeNull();
    expect(new TextDecoder().decode(pdfBytes!.slice(0, 5))).toBe('%PDF-');

    const deckBytes = await exportScenesPDFBytes({
      scenes: [
        { id: generateId(), name: 'Slide 1', centerX: 50, centerY: 25, scale: 1 },
        { id: generateId(), name: 'Slide 2', centerX: 150, centerY: 25, scale: 1.5 },
      ],
      strokes: [s],
      fills: [],
      placedImages: [],
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: true,
      isWarmPaper: false,
    });
    expect(deckBytes).not.toBeNull();
    expect(deckBytes!.length).toBeGreaterThan(300);
  });
});

describe('Shapes & TextLabels Phase 1 (Geometry, FloodFill, .wb Codec)', () => {
  it('hit-tests shapes/text, constrains drag proportions, fills inside shapes, and round-trips .wb JSON', () => {
    const rect: CanvasShape = {
      id: generateId(),
      kind: 'rectangle',
      start: { x: 20, y: 20 },
      end: { x: 120, y: 100 },
      color: { r: 0, g: 0.35, b: 1, a: 1 },
      presetIndex: 5,
      lineWidth: 3,
      isFilled: false,
      rotation: 0,
    };
    const arrow: CanvasShape = {
      id: generateId(),
      kind: 'arrow',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      color: { r: 0.95, g: 0, b: 0.1, a: 1 },
      presetIndex: 1,
      lineWidth: 2.5,
      isFilled: false,
      rotation: 0,
    };
    const label: TextLabel = {
      id: generateId(),
      text: 'Hello\nTissue Box',
      position: { x: 150, y: 50 },
      fontSize: 24,
      color: black,
      presetIndex: 0,
      isBold: true,
      rotation: Math.PI / 6,
    };

    expect(shapeContainsPoint(rect, { x: 20, y: 60 })).toBe(true);
    expect(shapeContainsPoint(rect, { x: 70, y: 60 })).toBe(false);
    expect(shapeContainsPoint(arrow, { x: 50, y: 1 })).toBe(true);
    expect(textLabelContainsPoint(label, textLabelCenter(label))).toBe(true);

    const sq = constrainShapeEnd({ x: 10, y: 10 }, { x: 90, y: 40 }, 'rectangle');
    expect(sq).toEqual({ x: 90, y: 90 });

    const contours = computeFillContours({ x: 70, y: 60 }, [], 2.0, [rect]);
    expect(contours).not.toBeNull();
    expect(contours!.length).toBeGreaterThanOrEqual(1);

    const encoded = encodeWBJson({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      shapes: [rect, arrow],
      textLabels: [label],
    });
    const decoded = decodeWBJson(encoded);
    expect(decoded.shapes?.length).toBe(2);
    expect(decoded.shapes?.[0].kind).toBe('rectangle');
    expect(decoded.shapes?.[1].kind).toBe('arrow');
    expect(decoded.textLabels?.length).toBe(1);
    expect(decoded.textLabels?.[0].text).toBe('Hello\nTissue Box');
    expect(decoded.textLabels?.[0].isBold).toBe(true);
  });

  it('supports DrawingStore shape/text creation, resize, rotate, recolor, undo, and vector PDF export', async () => {
    const store = new DrawingStore(false);

    // 1) Draw a Shift-constrained square with translucent fill
    store.selectTool('shape');
    store.setShapeKind('rectangle');
    store.setShapeSettings({ isFilled: true, lineWidth: 3 });
    store.selectShapePreset(5);
    store.beginShape({ x: 20, y: 20 });
    store.updateShape({ x: 120, y: 70 }, true);
    store.endShape();
    expect(store.getSnapshot().shapes.length).toBe(1);
    const rectId = store.getSnapshot().shapes[0].id;
    expect(store.getSnapshot().shapes[0].end).toEqual({ x: 120, y: 120 });

    // 2) Draw an arrow
    store.setShapeKind('arrow');
    store.beginShape({ x: 200, y: 20 });
    store.updateShape({ x: 320, y: 20 }, true);
    store.endShape();
    expect(store.getSnapshot().shapes.length).toBe(2);
    const arrowId = store.getSnapshot().shapes[1].id;

    // 3) Create and re-edit a multi-line TextLabel
    store.selectTool('text');
    store.setTextFontSize(30);
    store.toggleTextBold();
    store.selectTextPreset(1);
    store.beginTextEditing({ x: 40, y: 160 });
    store.setEditingTextDraft('System\nOverview');
    store.commitTextEditing();
    expect(store.getSnapshot().isEditingText).toBe(false);
    expect(store.getSnapshot().textLabels.length).toBe(1);
    const lblId = store.getSnapshot().textLabels[0].id;
    expect(store.getSnapshot().textLabels[0].isBold).toBe(true);

    store.beginTextEditing(store.getSnapshot().textLabels[0].position, lblId);
    store.setEditingTextDraft('Updated Label');
    store.commitTextEditing();
    expect(store.getSnapshot().textLabels[0].text).toBe('Updated Label');

    // 4) Select rectangle, resize via bottom-right handle, rotate 45°, reset rotation
    store.selectTool('select');
    expect(store.selectElement({ x: 20, y: 60 }, 1)).toBe(true);
    expect(store.getSnapshot().selectedShapeIds).toEqual([rectId]);
    const hit = store.hitTestShapeHandle({ x: 120, y: 120 }, 1);
    expect(hit).toEqual({ shapeId: rectId, handleIndex: 2 });
    store.beginMove({ x: 120, y: 120 }, 1);
    store.moveSelected({ width: 40, height: 20 });
    store.commitMove();
    expect(store.getSnapshot().shapes[0].end).toEqual({ x: 160, y: 140 });

    const geom = store.rotationHandleGeometry(1)!;
    expect(geom).not.toBeNull();
    store.beginRotate(geom.handleCenter, 1);
    store.updateRotate({ x: geom.pivot.x + 50, y: geom.pivot.y - 50 }, true);
    store.commitRotate();
    expect(store.getSnapshot().shapes[0].rotation).toBeCloseTo(Math.PI / 4, 4);
    expect(store.canResetSelectionRotation).toBe(true);
    store.resetSelectionRotation();
    expect(store.getSnapshot().shapes[0].rotation).toBeCloseTo(0, 5);

    // 5) Drag arrow endpoint handle
    expect(store.selectElement({ x: 260, y: 20 }, 1)).toBe(true);
    expect(store.getSnapshot().selectedShapeIds).toEqual([arrowId]);
    store.beginMove({ x: 320, y: 20 }, 1);
    store.moveSelected({ width: 30, height: 40 });
    store.commitMove();
    expect(store.getSnapshot().shapes[1].end).toEqual({ x: 350, y: 60 });

    // 6) Select text label, scale, recolor, duplicate, undo
    const lblCenter = textLabelCenter(store.getSnapshot().textLabels[0]);
    expect(store.selectElement(lblCenter, 1)).toBe(true);
    expect(store.getSnapshot().selectedTextIds).toEqual([lblId]);
    store.transformSelected(1.2, 0);
    expect(store.getSnapshot().textLabels[0].fontSize).toBeCloseTo(36, 1);
    store.recolorSelected(store.textPresets[4], 4);
    expect(store.getSnapshot().textLabels[0].presetIndex).toBe(4);
    store.duplicateSelected();
    expect(store.getSnapshot().textLabels.length).toBe(2);
    store.undo();
    expect(store.getSnapshot().textLabels.length).toBe(1);

    // 7) Export vector PDF containing shapes and selectable text
    const save = store.exportSaveData();
    const pdfBytes = await exportCanvasPDFBytes({
      strokes: save.strokes,
      placedImages: save.placedImages,
      fills: save.fills,
      shapes: save.shapes,
      textLabels: save.textLabels,
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      shapePresets: DEFAULT_LIGHT_PRESETS,
      textPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: false,
      isWarmPaper: false,
    });
    expect(pdfBytes).not.toBeNull();
    expect(new TextDecoder().decode(pdfBytes!.slice(0, 5))).toBe('%PDF-');
    expect(pdfBytes!.length).toBeGreaterThan(800);
  });

  it('parses Markdown blocks/inline spans, toggles formatting shortcuts, and exports Markdown vector PDF', async () => {
    const md = [
      '# Title',
      '## Subheading',
      'Plain **bold** *italic* <u>under</u> ~~strike~~ `code` snake_case',
      '- Bullet item',
      '1. Numbered item',
      '- [ ] Todo',
      '- [x] Done',
      '> Quoted note',
      '```ts',
      'const x = **literal**;',
      'console.log(x);',
      '```',
    ].join('\n');

    const lines = parseMarkdown(md);
    expect(lines.length).toBe(10);
    expect(lines[0].kind).toEqual({ type: 'heading', level: 1 });
    expect(lines[1].kind).toEqual({ type: 'heading', level: 2 });
    expect(lines[2].kind).toEqual({ type: 'paragraph' });
    expect(lines[2].spans.some((s) => s.text === 'bold' && s.isBold)).toBe(true);
    expect(lines[2].spans.some((s) => s.text === 'italic' && s.isItalic)).toBe(true);
    expect(lines[2].spans.some((s) => s.text === 'under' && s.isUnderline)).toBe(true);
    expect(lines[2].spans.some((s) => s.text === 'strike' && s.isStrikethrough)).toBe(true);
    expect(lines[2].spans.some((s) => s.text === 'code' && s.isCode)).toBe(true);
    expect(lines[2].spans.some((s) => s.text.includes('snake_case') && !s.isItalic)).toBe(true);
    expect(lines[3].kind).toEqual({ type: 'bullet', indentLevel: 0 });
    expect(lines[4].kind).toEqual({ type: 'numbered', marker: '1.', indentLevel: 0 });
    expect(lines[5].kind).toEqual({ type: 'checklist', checked: false, indentLevel: 0 });
    expect(lines[6].kind).toEqual({ type: 'checklist', checked: true, indentLevel: 0 });
    expect(lines[7].kind).toEqual({ type: 'blockquote' });
    expect(lines[8].kind).toEqual({ type: 'codeBlock', language: 'ts', isFirst: true, isLast: false });
    expect(lines[8].spans[0]?.text).toBe('const x = **literal**;');
    expect(lines[9].kind).toEqual({ type: 'codeBlock', language: null, isFirst: false, isLast: true });
    expect(isInsideUnclosedCodeFence('```ts\nconst x = 1')).toBe(true);
    expect(isInsideUnclosedCodeFence('```ts\nconst x = 1\n```')).toBe(false);

    // Syntax tokenizer & multi-line block comment handling
    const tokenized = tokenizeCodeBlock(
      ['@MainActor func greet(name: String) -> Int {', '  let msg = "hi" /* block', '  comment */ return 42 // end', '}'],
      'swift'
    );
    expect(tokenized.length).toBe(4);
    expect(tokenized[0].some((t) => t.text === '@MainActor' && t.kind === 'annotation')).toBe(true);
    expect(tokenized[0].some((t) => t.text === 'func' && t.kind === 'keyword')).toBe(true);
    expect(tokenized[0].some((t) => t.text === 'String' && t.kind === 'type')).toBe(true);
    expect(tokenized[1].some((t) => t.text === '"hi"' && t.kind === 'string')).toBe(true);
    expect(tokenized[2].some((t) => t.text.includes('comment */') && t.kind === 'comment')).toBe(true);
    expect(tokenized[2].some((t) => t.text === '42' && t.kind === 'number')).toBe(true);
    expect(tokenized[2].some((t) => t.text === '// end' && t.kind === 'comment')).toBe(true);

    // Formatting shortcut wrap/unwrap
    const wrapped = toggleMarkdownWrap('hello world', 6, 11, '**', '**');
    expect(wrapped).toEqual({ text: 'hello **world**', selectionStart: 8, selectionEnd: 13 });
    const unwrapped = toggleMarkdownWrap(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, '**', '**');
    expect(unwrapped).toEqual({ text: 'hello world', selectionStart: 6, selectionEnd: 11 });
    const collapsed = toggleMarkdownWrap('abc', 3, 3, '*', '*');
    expect(collapsed).toEqual({ text: 'abc**', selectionStart: 4, selectionEnd: 4 });
    const collapsedUnwrap = toggleMarkdownWrap(collapsed.text, 4, 4, '*', '*');
    expect(collapsedUnwrap).toEqual({ text: 'abc', selectionStart: 3, selectionEnd: 3 });

    // Heading measures taller than plain text
    const plain: TextLabel = {
      id: generateId(),
      text: 'Title',
      position: { x: 20, y: 20 },
      fontSize: 22,
      color: DEFAULT_LIGHT_PRESETS[0],
      presetIndex: 0,
      isBold: false,
      rotation: 0,
    };
    const heading: TextLabel = { ...plain, id: generateId(), text: '# Title' };
    expect(textLabelSize(heading).height).toBeGreaterThan(textLabelSize(plain).height);

    // Export vector PDF with Markdown text label
    const mdLabel: TextLabel = { ...plain, id: generateId(), text: md };
    const pdfBytes = await exportCanvasPDFBytes({
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [mdLabel],
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      shapePresets: DEFAULT_LIGHT_PRESETS,
      textPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: false,
      isWarmPaper: false,
    });
    expect(pdfBytes).not.toBeNull();
    expect(new TextDecoder().decode(pdfBytes!.slice(0, 5))).toBe('%PDF-');
    expect(pdfBytes!.length).toBeGreaterThan(1000);
  });

  it('discards uncommitted strokes, shapes, and lassos on cancelActiveInteraction without affecting history', () => {
    const store = new DrawingStore(false);
    store.selectTool('pen');
    store.beginStroke({ x: 10, y: 10 }, false);
    store.addStrokePoint({ x: 40, y: 40 });
    expect(store.getSnapshot().currentStroke).not.toBeNull();

    store.cancelActiveInteraction();
    expect(store.getSnapshot().currentStroke).toBeNull();
    expect(store.getSnapshot().strokes.length).toBe(0);
    expect(store.getSnapshot().canUndo).toBe(false);

    store.selectTool('shape');
    store.beginShape({ x: 20, y: 20 });
    store.updateShape({ x: 80, y: 80 });
    expect(store.getSnapshot().currentShape).not.toBeNull();
    store.cancelActiveInteraction();
    expect(store.getSnapshot().currentShape).toBeNull();
    expect(store.getSnapshot().shapes.length).toBe(0);

    store.selectTool('select');
    store.beginLasso({ x: 0, y: 0 });
    store.addLassoPoint({ x: 50, y: 50 });
    expect(store.getSnapshot().selectionLasso.length).toBe(2);
    store.cancelActiveInteraction();
    expect(store.getSnapshot().selectionLasso.length).toBe(0);

    // Session stylus mode activates on pen use and toggles cleanly back to finger-draw
    expect(store.isStylusModeActive).toBe(false);
    store.activateSessionStylusMode();
    expect(store.isStylusModeActive).toBe(true);
    expect(store.getSnapshot().sessionStylusMode).toBe(true);
    store.toggleStylusMode();
    expect(store.isStylusModeActive).toBe(false);
    expect(store.getSnapshot().sessionStylusMode).toBe(false);
    expect(store.getSnapshot().appSettings.pencilOnly).toBe(false);
  });

  it('parses and builds per-board deep-link URLs cleanly (with legacy tissue fallback)', () => {
    expect(parseBoardIdFromLocation('?board=abc-123', '')).toBe('abc-123');
    expect(parseBoardIdFromLocation('', '#/board/xyz-789')).toBe('xyz-789');
    expect(parseBoardIdFromLocation('', '#board=foo_42')).toBe('foo_42');
    expect(parseBoardIdFromLocation('?tissue=abc-123', '')).toBe('abc-123');
    expect(parseBoardIdFromLocation('', '#/tissue/xyz-789')).toBe('xyz-789');
    expect(parseBoardIdFromLocation('', '#tissue=foo_42')).toBe('foo_42');
    expect(parseBoardIdFromLocation('', '')).toBeNull();

    expect(buildBoardUrl('https://tissuebox.pyjamacafe.com/', 'abc-123')).toBe('/?board=abc-123');
    expect(buildBoardUrl('https://tissuebox.pyjamacafe.com/?board=abc-123', null)).toBe('/');
    expect(buildBoardUrl('https://tissuebox.pyjamacafe.com/?tissue=old', 'new-1')).toBe('/?board=new-1');
    expect(buildBoardUrl('https://tissuebox.pyjamacafe.com/?tissue=abc-123', null)).toBe('/');
    expect(buildBoardUrl('https://tissuebox.pyjamacafe.com/#/tissue/old', 'new-1')).toBe('/?board=new-1');
  });

  it('exports, imports, validates, and resets portable cross-platform settings JSON', () => {
    const src = new DrawingStore(false);
    src.setAppSettings({
      isDarkMode: true,
      isWarmPaper: false,
      canvasBackground: 'ruled',
      toolbarDockEdge: 'right',
      revealSettingsOnSingleTap: true,
      pencilOnly: true,
    });
    src.selectTool('text');
    src.setPenThickness(3.5);
    src.selectPenPreset(4);
    src.setSharpieThickness(4);
    src.selectSharpiePreset(2);
    src.setFillSettings({ opacity: 0.75, gapTolerance: 5, overlapMode: 'blend' });
    src.setShapeSettings({ kind: 'arrow', lineWidth: 3, isFilled: true });
    src.setTextFontSize(30);
    src.setEraserSettings({ mode: 'partial', size: 22, eraseTarget: 'pen' });
    src.unpinToolbarItem('sharpie');

    const json = src.exportSettingsJson();
    const parsed = JSON.parse(json);
    expect(parsed.format).toBe('tissue-box-settings');
    expect(parsed.version).toBe(1);

    const dest = new DrawingStore(false);
    dest.importSettingsJson(json);
    const snap = dest.getSnapshot();
    expect(snap.appSettings.isDarkMode).toBe(true);
    expect(snap.appSettings.canvasBackground).toBe('ruled');
    expect(snap.appSettings.toolbarDockEdge).toBe('right');
    expect(snap.appSettings.revealSettingsOnSingleTap).toBe(true);
    expect(snap.appSettings.pencilOnly).toBe(true);
    expect(snap.currentTool).toBe('text');
    expect(snap.penSettings.thickness).toBe(3.5);
    expect(snap.penPresetIndex).toBe(4);
    expect(snap.sharpieSettings.thickness).toBe(4);
    expect(snap.sharpiePresetIndex).toBe(2);
    expect(snap.fillSettings.opacity).toBe(0.75);
    expect(snap.fillSettings.overlapMode).toBe('blend');
    expect(snap.shapeSettings.kind).toBe('arrow');
    expect(snap.shapeSettings.isFilled).toBe(true);
    expect(snap.textSettings.fontSize).toBe(30);
    expect(snap.eraserSettings.mode).toBe('partial');
    expect(snap.eraserSettings.eraseTarget).toBe('pen');
    expect(snap.pinnedToolbarItems).not.toContain('sharpie');

    // Cross-platform compatibility: ignores iOS-only toolbar items and accepts capitalized Swift strings
    dest.importSettingsJson(
      JSON.stringify({
        format: 'tissue-box-settings',
        version: 1,
        appSettings: { toolbarDockEdge: 'Bottom', canvasBackground: 'Dots' },
        eraser: { mode: 'Full Stroke', eraseTarget: 'Fill' },
        pinnedToolbarItems: ['pen', 'importPhoto', 'home'],
      })
    );
    expect(dest.getSnapshot().appSettings.toolbarDockEdge).toBe('bottom');
    expect(dest.getSnapshot().appSettings.canvasBackground).toBe('dots');
    expect(dest.getSnapshot().eraserSettings.mode).toBe('full');
    expect(dest.getSnapshot().eraserSettings.eraseTarget).toBe('fill');
    expect(dest.getSnapshot().pinnedToolbarItems).toEqual(['pen', 'home']);

    // Validation rejects invalid files
    expect(() => dest.importSettingsJson('not-json')).toThrow();
    expect(() => dest.importSettingsJson('{}')).toThrow();
    expect(() => dest.importSettingsJson(JSON.stringify({ format: 'wrong', version: 1 }))).toThrow();
    expect(() => dest.importSettingsJson(JSON.stringify({ format: 'tissue-box-settings', version: 99 }))).toThrow();

    // Factory reset restores defaults (including Small 16pt default text font size)
    dest.resetAllSettingsToFactory();
    expect(dest.getSnapshot().appSettings.isDarkMode).toBe(false);
    expect(dest.getSnapshot().appSettings.canvasBackground).toBe('grid');
    expect(dest.getSnapshot().appSettings.toolbarDockEdge).toBe('top');
    expect(dest.getSnapshot().currentTool).toBe('pen');
    expect(dest.getSnapshot().textSettings.fontSize).toBe(16);

    // Tabs expand cleanly to 4 spaces in Markdown paragraphs & code blocks
    const tabParsed = parseMarkdown('col1\tcol2\n```\n\tindented\n```');
    expect(tabParsed[0].spans[0].text).toBe('col1    col2');
    expect(tabParsed[1].spans[0].text).toBe('    indented');

    // Per-tool palette customization and reset (Light & Dark independently)
    const customSwatch = { r: 0.2, g: 0.8, b: 0.4, a: 1 };
    dest.updateToolPresetColor('shape', 1, true, customSwatch);
    expect(dest.getSnapshot().shapeSettings.darkPresets[1]).toEqual(customSwatch);
    dest.resetToolPresets('shape', true);
    expect(dest.getSnapshot().shapeSettings.darkPresets[1]).not.toEqual(customSwatch);

    // Default toolbar layout and 3-way theme cycle (light -> dark -> system -> light)
    expect(dest.getSnapshot().pinnedToolbarItems).toEqual([
      'pen',
      'sharpie',
      'highlighter',
      'fill',
      'eraser',
      'pointer',
      'scenes',
    ]);
    expect(dest.getSnapshot().appSettings.themeMode).toBe('light');
    dest.cycleThemeMode();
    expect(dest.getSnapshot().appSettings.themeMode).toBe('dark');
    expect(dest.getSnapshot().appSettings.isDarkMode).toBe(true);
    dest.cycleThemeMode();
    expect(dest.getSnapshot().appSettings.themeMode).toBe('system');
    dest.cycleThemeMode();
    expect(dest.getSnapshot().appSettings.themeMode).toBe('light');
    expect(dest.getSnapshot().appSettings.isDarkMode).toBe(false);

    // Substring text coloring via <c:N>...</c> without overriding entire text box
    const wrapped = applyColorTag('Hello world!', 6, 11, 1);
    expect(wrapped.text).toBe('Hello <c:2>world</c>!');
    const switched = applyColorTag(wrapped.text, wrapped.selectionStart, wrapped.selectionEnd, 5);
    expect(switched.text).toBe('Hello <c:6>world</c>!');
    const unwrapped = applyColorTag(switched.text, switched.selectionStart, switched.selectionEnd, 5);
    expect(unwrapped.text).toBe('Hello world!');

    const colorParsed = parseMarkdown('Hello <c:2>**world**</c>!');
    expect(colorParsed[0].spans.length).toBe(3);
    expect(colorParsed[0].spans[0].colorPresetIndex).toBeNull();
    expect(colorParsed[0].spans[1].text).toBe('world');
    expect(colorParsed[0].spans[1].isBold).toBe(true);
    expect(colorParsed[0].spans[1].colorPresetIndex).toBe(1);
    expect(colorParsed[0].spans[2].colorPresetIndex).toBeNull();

    dest.beginTextEditing({ x: 0, y: 0 });
    dest.setEditingTextDraft('Alpha Beta');
    dest.setEditingTextSelection(6, 10);
    dest.selectTextPreset(2);
    expect(dest.getSnapshot().editingTextDraft).toBe('Alpha <c:3>Beta</c>');
    expect(dest.getSnapshot().editingTextPresetIndex).toBe(0);
  });

  it('encodes and decodes lossless TBWB v2 binary .wb with image deduplication and JSON fallback', async () => {
    // Synthetic 32 KB high-entropy PNG-like image payload
    const rawImgA = new Uint8Array(32768);
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    rawImgA.set(pngSig, 0);
    let state = 0x12345678;
    for (let i = pngSig.length; i < rawImgA.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      rawImgA[i] = (state >>> 24) & 0xff;
    }
    const toB64 = (arr: Uint8Array) => {
      let s = '';
      for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
      return btoa(s);
    };
    const imgAB64 = toB64(rawImgA);
    const imgBB64 = toB64(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));

    const original = {
      strokes: [
        {
          id: '11111111-2222-3333-4444-555555555555',
          points: [
            { x: 12.345678901234567, y: -98.76543210987654 },
            { x: 100.125, y: 200.875 },
            { x: 333.3333333333333, y: 444.4444444444444 },
          ],
          color: { r: 0.25471553206443787, g: 0.5019488334655762, b: 1, a: 0.95 },
          lineWidth: 3.75,
          isEraser: false,
          presetIndex: 5,
          isCatmullRom: true,
          isSharpie: true,
        },
      ],
      placedImages: [
        {
          id: 'img-1',
          position: { x: 10.5, y: 20.25 },
          size: { width: 400, height: 300 },
          imageDataBase64: imgAB64,
          rotation: 0.42,
        },
        {
          id: 'img-2',
          position: { x: 500, y: 60 },
          size: { width: 200, height: 150 },
          imageDataBase64: imgAB64, // Duplicate image blob — deduplicated losslessly!
          rotation: -1.15,
        },
        {
          id: 'img-3',
          position: { x: -50, y: 400 },
          size: { width: 64, height: 64 },
          imageDataBase64: imgBB64,
          rotation: 0,
        },
      ],
      fills: [
        {
          id: 'fill-1',
          contours: [
            [
              { x: 0, y: 0 },
              { x: 100, y: 0 },
              { x: 100, y: 100 },
              { x: 0, y: 100 },
            ],
            [
              { x: 25, y: 25 },
              { x: 75, y: 25 },
              { x: 75, y: 75 },
              { x: 25, y: 75 },
            ],
          ],
          color: { r: 0.1907230019569397, g: 0.9801076054573059, b: 0.47457998991012573, a: 1 },
          opacity: 0.35,
          presetIndex: 4,
        },
      ],
      scenes: [
        {
          id: 'scene-1',
          name: 'Architecture Overview 🎯',
          centerX: 123.456,
          centerY: -789.012,
          scale: 1.75,
        },
      ],
      shapes: [
        {
          id: 'shape-1',
          kind: 'arrow' as const,
          start: { x: 1.25, y: 2.5 },
          end: { x: 250.75, y: 180.125 },
          color: { r: 1, g: 0.15, b: 0, a: 1 },
          presetIndex: 1,
          lineWidth: 4,
          isFilled: true,
          rotation: 0.7853981633974483,
        },
      ],
      textLabels: [
        {
          id: 'text-1',
          text: '# Notes\nHello <c:2>**World**</c> — 日本語 🚀',
          position: { x: 88.88, y: 99.99 },
          fontSize: 16,
          color: { r: 0.05, g: 0.05, b: 0.05, a: 1 },
          presetIndex: 0,
          isBold: true,
          rotation: -0.25,
        },
      ],
    };

    const binary = await encodeWBBinary(original);
    const jsonBytes = new TextEncoder().encode(encodeWBJson(original));

    expect(isBinaryWB(binary)).toBe(true);
    // Deduplicated raw binary images + deflate-raw vectors must be < 50% of Base64 JSON size
    expect(binary.length).toBeLessThan(jsonBytes.length / 2);
    expect(binary.length).toBeLessThan(36000);

    // Lossless round-trip via decodeWBFile auto-dispatch
    const decoded = await decodeWBFile(binary);
    expect(decoded).toEqual(original);
    expect(decoded.strokes[0].points[0].x).toBe(12.345678901234567);
    expect(decoded.placedImages[0].imageDataBase64).toBe(imgAB64);
    expect(decoded.placedImages[1].imageDataBase64).toBe(imgAB64);
    expect(decoded.placedImages[2].imageDataBase64).toBe(imgBB64);

    // Backwards compatibility: legacy JSON bytes still decode via decodeWBFile
    const legacyDecoded = await decodeWBFile(jsonBytes);
    expect(legacyDecoded).toEqual(original);

    // Truncated binary rejects cleanly
    await expect(decodeWBBinary(binary.slice(0, 20))).rejects.toThrow();
  });

  it('parses superscript/subscript Markdown, applies inline formats, and distinguishes selected textbox edge vs interior', () => {
    const parsed = parseMarkdown('E = mc<sup>2</sup> + H<sub>2</sub>O');
    expect(parsed.length).toBe(1);
    expect(parsed[0].spans.some((s) => s.text === '2' && s.isSuperscript && !s.isSubscript)).toBe(true);
    expect(parsed[0].spans.some((s) => s.text === '2' && s.isSubscript && !s.isSuperscript)).toBe(true);

    const store = new DrawingStore();
    store.beginTextEditing({ x: 100, y: 100 });
    store.setEditingTextDraft('x2 + y0');
    store.setEditingTextSelection(1, 2);
    store.applyTextMarkdownFormat('<sup>', '</sup>');
    expect(store.getSnapshot().editingTextDraft).toBe('x<sup>2</sup> + y0');
    store.commitTextEditing();

    const lbl = store.getSnapshot().textLabels[0];
    expect(lbl).toBeDefined();
    store.selectElement({ x: lbl.position.x + 20, y: lbl.position.y + 10 }, 1);
    expect(store.getSnapshot().selectedTextIds).toEqual([lbl.id]);

    const size = textLabelSize(lbl);
    const centerPt = { x: lbl.position.x + size.width / 2, y: lbl.position.y + size.height / 2 };
    const edgePt = { x: lbl.position.x - 3, y: lbl.position.y + size.height / 2 };
    expect(store.hitTestSelectedTextZone(centerPt, 1)?.zone).toBe('interior');
    expect(store.hitTestSelectedTextZone(edgePt, 1)?.zone).toBe('edge');
  });

  it('persists image border/blur/caption in TBWB v2, cycles background, and respects exportThemeMode', async () => {
    const store = new DrawingStore();
    expect(store.getSnapshot().appSettings.canvasBackground).toBe('grid');
    store.cycleCanvasBackground();
    expect(store.getSnapshot().appSettings.canvasBackground).toBe('dots');
    store.cycleCanvasBackground();
    expect(store.getSnapshot().appSettings.canvasBackground).toBe('ruled');
    store.cycleCanvasBackground();
    expect(store.getSnapshot().appSettings.canvasBackground).toBe('none');
    store.cycleCanvasBackground();
    expect(store.getSnapshot().appSettings.canvasBackground).toBe('grid');

    // Export theme mode toggles dark export cleanly
    store.setAppSettings({ themeMode: 'dark', isDarkMode: true, exportThemeMode: 'matchTheme' });
    expect(store.exportIsDarkMode).toBe(true);
    store.setAppSettings({ exportThemeMode: 'alwaysLight' });
    expect(store.exportIsDarkMode).toBe(false);

    // Image border, blurEdges, and caption round-trip cleanly through binary TBWB v2
    const sample: SaveData = {
      strokes: [],
      placedImages: [
        {
          id: 'img-styled',
          position: { x: 10, y: 20 },
          size: { width: 120, height: 80 },
          imageDataBase64: 'iVBORw0KGgo=',
          rotation: 0,
          hasBorder: true,
          blurEdges: true,
          caption: 'fig 1. architecture',
        },
      ],
      fills: [],
      scenes: [{ id: 'sc-1', name: 'Overview', centerX: 0, centerY: 0, scale: 1 }],
      shapes: [],
      textLabels: [],
    };
    const bin = await encodeWBBinary(sample);
    const decoded = await decodeWBFile(bin);
    expect(decoded.placedImages[0].hasBorder).toBe(true);
    expect(decoded.placedImages[0].blurEdges).toBe(true);
    expect(decoded.placedImages[0].caption).toBe('fig 1. architecture');
  });

  it('seeds starter tissue with 3 scenes and runs first-time walkthrough lifecycle', () => {
    const starter = createStarterTissueSaveData();
    expect(starter.scenes.length).toBe(3);
    expect(starter.strokes.length).toBeGreaterThanOrEqual(2);
    expect(starter.fills.length).toBeGreaterThanOrEqual(1);
    expect((starter.shapes ?? []).length).toBeGreaterThanOrEqual(3);
    expect((starter.textLabels ?? []).length).toBe(3);
    expect(starter.placedImages.length).toBe(1);
    expect(starter.placedImages[0].hasBorder).toBe(true);

    // Brand-new install (0 existing boards) triggers starter seeding + Welcome walkthrough directly
    const freshStore = new DrawingStore(false);
    const res = freshStore.prepareFirstLaunchOnboarding(0);
    expect(res.shouldSeedStarter).toBe(true);
    expect(freshStore.getSnapshot().showWelcomeWalkthrough).toBe(true);

    // Finishing welcome transitions cleanly into Canvas walkthrough
    freshStore.finishWelcomeWalkthroughForCanvas();
    expect(freshStore.getSnapshot().showWelcomeWalkthrough).toBe(false);
    freshStore.notifyEnteredCanvasForWalkthrough();
    expect(freshStore.getSnapshot().showCanvasWalkthrough).toBe(true);
    expect(freshStore.getSnapshot().canvasWalkthroughStep).toBe(0);

    // Completing canvas walkthrough prevents re-triggering
    freshStore.completeCanvasWalkthrough();
    expect(freshStore.getSnapshot().showCanvasWalkthrough).toBe(false);
    freshStore.notifyEnteredCanvasForWalkthrough();
    expect(freshStore.getSnapshot().showCanvasWalkthrough).toBe(false);

    // Replay from Help re-opens at step 0
    freshStore.setCanvasWalkthroughStep(3);
    freshStore.startWalkthroughFromHelp(false);
    expect(freshStore.getSnapshot().showCanvasWalkthrough).toBe(true);
    expect(freshStore.getSnapshot().canvasWalkthroughStep).toBe(0);

    // Existing user (>0 boards) is not interrupted
    const existingStore = new DrawingStore(false);
    const existingRes = existingStore.prepareFirstLaunchOnboarding(2);
    expect(existingRes.shouldSeedStarter).toBe(false);
    expect(existingStore.getSnapshot().showWelcomeWalkthrough).toBe(false);
    expect(existingStore.hasCompletedCanvasWalkthrough).toBe(true);
  });

  it('snaps, binds, live-follows, routes (curved/elbow), quick-connects, and round-trips smart connectors', async () => {
    const store = new DrawingStore(false);

    // 1. Create Rectangle A (0,0 -> 100,80) and Ellipse B (260,100 -> 360,180)
    store.setShapeKind('rectangle');
    store.beginShape({ x: 0, y: 0 }, 1);
    store.updateShape({ x: 100, y: 80 }, false, 1);
    store.endShape();

    store.setShapeKind('ellipse');
    store.beginShape({ x: 260, y: 100 }, 1);
    store.updateShape({ x: 360, y: 180 }, false, 1);
    store.endShape();

    const [boxA, boxB] = store.getSnapshot().shapes;
    expect(boxA).toBeDefined();
    expect(boxB).toBeDefined();

    // 2. Draw curved arrow snapping A.right -> B.left
    store.setShapeKind('arrow');
    store.setShapeSettings({ connectorStyle: 'curved' });
    store.beginShape({ x: 104, y: 41 }, 1);
    store.updateShape({ x: 256, y: 139 }, false, 1);
    store.endShape();

    const conn = store.getSnapshot().shapes[2];
    expect(conn.kind).toBe('arrow');
    expect(conn.connectorStyle).toBe('curved');
    expect(conn.startBinding).toEqual({ shapeId: boxA.id, anchor: 'right' });
    expect(conn.endBinding).toEqual({ shapeId: boxB.id, anchor: 'left' });
    expect(conn.start.x).toBeCloseTo(100, 1);
    expect(conn.start.y).toBeCloseTo(40, 1);
    expect(conn.end.x).toBeCloseTo(260, 1);
    expect(conn.end.y).toBeCloseTo(140, 1);

    // 3. Move Box A -> bound connector start follows automatically
    store.selectTool('select');
    store.selectElement({ x: 0, y: 40 }, 1);
    expect(store.getSnapshot().selectedShapeIds).toEqual([boxA.id]);
    store.beginMove({ x: 50, y: 40 }, 1);
    store.moveSelected({ width: 20, height: 30 }, false, 1);
    store.commitMove();

    const movedConn = store.getSnapshot().shapes.find((s) => s.id === conn.id)!;
    expect(movedConn.start.x).toBeCloseTo(120, 1);
    expect(movedConn.start.y).toBeCloseTo(70, 1);
    expect(movedConn.end.x).toBeCloseTo(260, 1);
    expect(movedConn.end.y).toBeCloseTo(140, 1);

    // 4. Quick-connect from Box B top handle -> Box A top anchor
    store.selectElement({ x: 360, y: 140 }, 1);
    const qcHandles = store.activeQuickConnectHandles(1);
    expect(qcHandles.length).toBe(4);
    const topHandle = qcHandles.find((h) => h.anchor === 'top')!;
    store.beginQuickConnect(topHandle, topHandle.handlePoint, 1);
    store.updateShape({ x: 70, y: 29 }, false, 1);
    store.endShape();

    expect(store.getSnapshot().shapes.length).toBe(4);
    const qcConn = store.getSnapshot().shapes[3];
    expect(qcConn.startBinding).toEqual({ shapeId: boxB.id, anchor: 'top' });
    expect(qcConn.endBinding).toEqual({ shapeId: boxA.id, anchor: 'top' });

    // 5. Switch style to elbow, verify routing, hit-testing, and vector PDF export
    store.selectElement(movedConn.start, 1);
    // Explicitly select conn by toggling style on conn directly via selection
    const snapBefore = store.getSnapshot();
    const connMid = { x: (movedConn.start.x + movedConn.end.x) / 2, y: (movedConn.start.y + movedConn.end.y) / 2 };
    store.selectElement(connMid, 1);
    expect(snapBefore.shapes.length).toBe(4);
    expect(store.hasSelectedConnectors).toBe(true);
    store.setSelectedConnectorsStyle('elbow');
    const elbowConn = store.getSnapshot().shapes.find((s) => s.id === conn.id)!;
    expect(elbowConn.connectorStyle).toBe('elbow');
    expect(shapeContainsPoint(elbowConn, { x: 190, y: 70 }, 12)).toBe(true);

    const pdfBytes = await exportCanvasPDFBytes({
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: store.getSnapshot().shapes,
      textLabels: [],
      isDarkMode: false,
      isWarmPaper: false,
      penPresets: store.penPresets,
      sharpiePresets: store.sharpiePresets,
      fillPresets: store.fillPresets,
      shapePresets: store.shapePresets,
      textPresets: store.textPresets,
    });
    expect(pdfBytes).not.toBeNull();
    expect(pdfBytes!.byteLength).toBeGreaterThan(200);

    // 6. TBWB v2 binary + JSON round-trip preserves connectorStyle and bindings
    const saveData = store.exportSaveData();
    const bin = await encodeWBBinary(saveData);
    const decodedBin = await decodeWBBinary(bin);
    const binConn = decodedBin.shapes?.find((s) => s.id === conn.id);
    expect(binConn?.connectorStyle).toBe('elbow');
    expect(binConn?.startBinding).toEqual({ shapeId: boxA.id, anchor: 'right' });
    expect(binConn?.endBinding).toEqual({ shapeId: boxB.id, anchor: 'left' });

    const json = encodeWBJson(saveData);
    const decodedJson = decodeWBJson(json);
    const jsonConn = decodedJson.shapes?.find((s) => s.id === conn.id);
    expect(jsonConn?.connectorStyle).toBe('elbow');
    expect(jsonConn?.startBinding).toEqual({ shapeId: boxA.id, anchor: 'right' });

    // 7. Deleting Box A detaches connector startBinding cleanly
    store.selectElement({ x: 20, y: 70 }, 1);
    store.deleteSelected();
    const detached = store.getSnapshot().shapes.find((s) => s.id === conn.id)!;
    expect(detached.startBinding).toBeNull();
    expect(detached.endBinding).toEqual({ shapeId: boxB.id, anchor: 'left' });
  });

  it('edits connector arrowheads, flips direction, cycles dash styles, and supports undo', () => {
    const store = new DrawingStore(false);

    // Selecting 'line' resets caps to none; selecting 'arrow' restores endArrowhead to 'arrow'
    store.setShapeKind('line');
    expect(store.getSnapshot().shapeSettings.startArrowhead).toBe('none');
    expect(store.getSnapshot().shapeSettings.endArrowhead).toBe('none');

    store.setShapeKind('arrow');
    expect(store.getSnapshot().shapeSettings.startArrowhead).toBe('none');
    expect(store.getSnapshot().shapeSettings.endArrowhead).toBe('arrow');

    // Draw an arrow connector
    store.beginShape({ x: 0, y: 0 }, 1);
    store.updateShape({ x: 200, y: 0 }, false, 1);
    store.endShape();

    const connId = store.getSnapshot().shapes[0].id;
    store.selectTool('select');
    store.selectElement({ x: 100, y: 0 }, 1);
    expect(store.hasSelectedConnectors).toBe(true);
    expect(store.activeSelectedStartArrowhead).toBe('none');
    expect(store.activeSelectedEndArrowhead).toBe('arrow');
    expect(store.activeSelectedStrokeDash).toBe('solid');

    // Cycle start arrowhead: none -> arrow -> filledArrow -> dot
    store.cycleSelectedStartArrowhead();
    expect(store.activeSelectedStartArrowhead).toBe('arrow');
    store.cycleSelectedStartArrowhead();
    expect(store.activeSelectedStartArrowhead).toBe('filledArrow');
    store.cycleSelectedStartArrowhead();
    expect(store.activeSelectedStartArrowhead).toBe('dot');

    // Cycle end arrowhead: arrow -> filledArrow -> dot -> diamond
    store.cycleSelectedEndArrowhead();
    expect(store.activeSelectedEndArrowhead).toBe('filledArrow');
    store.cycleSelectedEndArrowhead();
    expect(store.activeSelectedEndArrowhead).toBe('dot');
    store.cycleSelectedEndArrowhead();
    expect(store.activeSelectedEndArrowhead).toBe('diamond');

    // Swap direction: dot <-> diamond
    store.swapSelectedConnectorDirection();
    expect(store.activeSelectedStartArrowhead).toBe('diamond');
    expect(store.activeSelectedEndArrowhead).toBe('dot');

    // Undo restores pre-swap caps
    store.undo();
    expect(store.activeSelectedStartArrowhead).toBe('dot');
    expect(store.activeSelectedEndArrowhead).toBe('diamond');

    // Cycle stroke dash: solid -> dashed -> dotted -> solid
    store.cycleSelectedStrokeDash();
    expect(store.activeSelectedStrokeDash).toBe('dashed');
    store.cycleSelectedStrokeDash();
    expect(store.activeSelectedStrokeDash).toBe('dotted');
    store.undo();
    expect(store.activeSelectedStrokeDash).toBe('dashed');

    const finalConn = store.getSnapshot().shapes.find((s) => s.id === connId)!;
    expect(finalConn.startArrowhead).toBe('dot');
    expect(finalConn.endArrowhead).toBe('diamond');
    expect(finalConn.strokeDash).toBe('dashed');
  });

  it('adds, edits, clears, hit-tests, and preserves shape & connector labels across transforms', () => {
    const store = new DrawingStore(false);

    // 1. Draw a 2D rectangle and a curved connector
    store.setShapeKind('rectangle');
    store.beginShape({ x: 0, y: 0 }, 1);
    store.updateShape({ x: 140, y: 80 }, false, 1);
    store.endShape();

    store.setShapeKind('arrow');
    store.setShapeSettings({
      connectorStyle: 'curved',
      startArrowhead: 'dot',
      endArrowhead: 'filledArrow',
      strokeDash: 'dashed',
    });
    store.beginShape({ x: 140, y: 40 }, 1);
    store.updateShape({ x: 340, y: 140 }, false, 1);
    store.endShape();

    const [rect, conn] = store.getSnapshot().shapes;

    // 2. Label 2D shape via editor lifecycle
    store.selectTool('select');
    store.selectElement({ x: 0, y: 40 }, 1);
    expect(store.selectedSingleShape?.id).toBe(rect.id);
    expect(store.selectedShapeLabel).toBe('');

    store.openShapeLabelEditor();
    expect(store.getSnapshot().editingShapeLabelId).toBe(rect.id);
    store.setSelectedShapeLabel('  API Gateway  ');
    expect(store.getSnapshot().editingShapeLabelId).toBeNull();
    expect(store.selectedShapeLabel).toBe('API Gateway');
    expect(store.getSnapshot().shapes[0].label).toBe('API Gateway');

    // Undo and redo label edit
    store.undo();
    expect(store.getSnapshot().shapes[0].label).toBeUndefined();
    store.redo();
    expect(store.getSnapshot().shapes[0].label).toBe('API Gateway');

    // Clear label with whitespace
    store.setShapeLabel(rect.id, '   ');
    expect(store.getSnapshot().shapes[0].label).toBeUndefined();
    store.undo();
    expect(store.getSnapshot().shapes[0].label).toBe('API Gateway');

    // 3. Label connector & verify midpoint, tangents, label anchor, and pill hit-testing
    const mid = connectorMidpoint(conn);
    expect(shapeLabelAnchor(conn)).toEqual(mid);
    const tangents = connectorEndTangents(conn);
    expect(tangents.startFrom).toBeDefined();
    expect(tangents.endFrom).toBeDefined();

    store.setShapeLabel(conn.id, 'HTTPS / JSON');
    const labeledConn = store.getSnapshot().shapes.find((s) => s.id === conn.id)!;
    expect(labeledConn.label).toBe('HTTPS / JSON');
    // Clicking inside the label pill at the midpoint hits the connector
    expect(shapeContainsPoint(labeledConn, { x: mid.x + 12, y: mid.y }, 6)).toBe(true);

    // 4. Preserve label + arrowheads + dash across move and duplicate
    store.selectElement(mid, 1);
    expect(store.selectedSingleShape?.id).toBe(conn.id);
    store.beginMove(mid, 1);
    store.moveSelected({ width: 30, height: -20 }, false, 1);
    store.commitMove();

    const movedConn = store.getSnapshot().shapes.find((s) => s.id === conn.id)!;
    expect(movedConn.label).toBe('HTTPS / JSON');
    expect(movedConn.startArrowhead).toBe('dot');
    expect(movedConn.endArrowhead).toBe('filledArrow');
    expect(movedConn.strokeDash).toBe('dashed');

    store.duplicateSelected();
    expect(store.getSnapshot().shapes.length).toBe(3);
    const dupConn = store.getSnapshot().shapes[2];
    expect(dupConn.label).toBe('HTTPS / JSON');
    expect(dupConn.startArrowhead).toBe('dot');
    expect(dupConn.endArrowhead).toBe('filledArrow');
    expect(dupConn.strokeDash).toBe('dashed');
  });

  it('round-trips arrowheads, strokeDash, and labels through JSON, TBWB v2 binary, portable settings, and vector PDF', async () => {
    const rect: CanvasShape = {
      id: 'RECT-1',
      kind: 'rectangle',
      start: { x: 0, y: 0 },
      end: { x: 160, y: 90 },
      color: { r: 0.1, g: 0.2, b: 0.8, a: 1 },
      presetIndex: 5,
      lineWidth: 2.5,
      isFilled: true,
      rotation: 0.2,
      label: 'Auth Service',
    };
    const connCustom: CanvasShape = {
      id: 'CONN-CUSTOM',
      kind: 'arrow',
      start: { x: 160, y: 45 },
      end: { x: 380, y: 120 },
      color: { r: 0.9, g: 0.2, b: 0.1, a: 1 },
      presetIndex: 1,
      lineWidth: 3,
      isFilled: false,
      rotation: 0,
      connectorStyle: 'elbow',
      startBinding: { shapeId: 'RECT-1', anchor: 'right' },
      startArrowhead: 'diamond',
      endArrowhead: 'filledArrow',
      strokeDash: 'dashed',
      label: 'gRPC',
    };
    const connArrowNoCap: CanvasShape = {
      id: 'CONN-NOCAP',
      kind: 'arrow',
      start: { x: 10, y: 180 },
      end: { x: 220, y: 240 },
      color: { r: 0, g: 0, b: 0, a: 1 },
      presetIndex: 0,
      lineWidth: 2,
      isFilled: false,
      rotation: 0,
      connectorStyle: 'curved',
      startArrowhead: 'dot',
      endArrowhead: 'none',
      strokeDash: 'dotted',
    };
    const legacyArrow: CanvasShape = {
      id: 'CONN-LEGACY',
      kind: 'arrow',
      start: { x: 0, y: 300 },
      end: { x: 150, y: 300 },
      color: { r: 0, g: 0, b: 0, a: 1 },
      presetIndex: 0,
      lineWidth: 2,
      isFilled: false,
      rotation: 0,
    };

    const data: SaveData = {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      shapes: [rect, connCustom, connArrowNoCap, legacyArrow],
      textLabels: [],
    };

    // JSON round-trip & omission of defaults
    const json = encodeWBJson(data);
    const rawJson = JSON.parse(json) as { shapes: Record<string, unknown>[] };
    const rawLegacy = rawJson.shapes.find((s) => s.id === 'CONN-LEGACY')!;
    expect(rawLegacy.startArrowhead).toBeUndefined();
    expect(rawLegacy.endArrowhead).toBeUndefined();
    expect(rawLegacy.strokeDash).toBeUndefined();
    expect(rawLegacy.label).toBeUndefined();

    const decJson = decodeWBJson(json);
    expect(decJson.shapes?.find((s) => s.id === 'RECT-1')?.label).toBe('Auth Service');
    const jCustom = decJson.shapes?.find((s) => s.id === 'CONN-CUSTOM')!;
    expect(jCustom.startArrowhead).toBe('diamond');
    expect(jCustom.endArrowhead).toBe('filledArrow');
    expect(jCustom.strokeDash).toBe('dashed');
    expect(jCustom.label).toBe('gRPC');
    const jNoCap = decJson.shapes?.find((s) => s.id === 'CONN-NOCAP')!;
    expect(jNoCap.startArrowhead).toBe('dot');
    expect(jNoCap.endArrowhead).toBe('none');
    expect(jNoCap.strokeDash).toBe('dotted');
    const jLegacy = decJson.shapes?.find((s) => s.id === 'CONN-LEGACY')!;
    expect(effectiveStartArrowhead(jLegacy)).toBe('none');
    expect(effectiveEndArrowhead(jLegacy)).toBe('arrow');

    // TBWB v2 binary round-trip
    const bin = await encodeWBBinary(data);
    expect(isBinaryWB(bin)).toBe(true);
    const decBin = await decodeWBBinary(bin);
    expect(decBin.shapes?.find((s) => s.id === 'RECT-1')?.label).toBe('Auth Service');
    const bCustom = decBin.shapes?.find((s) => s.id === 'CONN-CUSTOM')!;
    expect(bCustom.connectorStyle).toBe('elbow');
    expect(bCustom.startBinding).toEqual({ shapeId: 'RECT-1', anchor: 'right' });
    expect(bCustom.startArrowhead).toBe('diamond');
    expect(bCustom.endArrowhead).toBe('filledArrow');
    expect(bCustom.strokeDash).toBe('dashed');
    expect(bCustom.label).toBe('gRPC');
    const bNoCap = decBin.shapes?.find((s) => s.id === 'CONN-NOCAP')!;
    expect(bNoCap.startArrowhead).toBe('dot');
    expect(bNoCap.endArrowhead).toBe('none');
    expect(bNoCap.strokeDash).toBe('dotted');
    const bLegacy = decBin.shapes?.find((s) => s.id === 'CONN-LEGACY')!;
    expect(effectiveStartArrowhead(bLegacy)).toBe('none');
    expect(effectiveEndArrowhead(bLegacy)).toBe('arrow');

    // Portable settings export/import
    const srcStore = new DrawingStore(false);
    srcStore.setShapeSettings({
      kind: 'arrow',
      connectorStyle: 'elbow',
      startArrowhead: 'diamond',
      endArrowhead: 'filledArrow',
      strokeDash: 'dotted',
    });
    const exportedSettings = srcStore.exportSettingsJson();
    const dstStore = new DrawingStore(false);
    dstStore.importSettingsJson(exportedSettings);
    const dstSS = dstStore.getSnapshot().shapeSettings;
    expect(dstSS.connectorStyle).toBe('elbow');
    expect(dstSS.startArrowhead).toBe('diamond');
    expect(dstSS.endArrowhead).toBe('filledArrow');
    expect(dstSS.strokeDash).toBe('dotted');

    // Vector PDF export with arrowheads, dashed/dotted connectors, and shape/connector labels
    const pdfBytes = await exportCanvasPDFBytes({
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: data.shapes,
      textLabels: [],
      isDarkMode: false,
      isWarmPaper: true,
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      shapePresets: DEFAULT_LIGHT_PRESETS,
      textPresets: DEFAULT_LIGHT_PRESETS,
    });
    expect(pdfBytes).not.toBeNull();
    expect(pdfBytes!.byteLength).toBeGreaterThan(400);
  });

  it('resolves JPEG export background theme vs pure white from exportThemeMode', () => {
    const store = new DrawingStore(false);

    // Dark + matchTheme -> dark background
    store.setAppSettings({ themeMode: 'dark', isDarkMode: true, isWarmPaper: false, exportThemeMode: 'matchTheme' });
    expect(store.exportIsDarkMode).toBe(true);
    expect(store.exportIsWarmPaper).toBe(false);

    // Dark + alwaysLight -> pure white (neither dark nor warm paper)
    store.setAppSettings({ exportThemeMode: 'alwaysLight' });
    expect(store.exportIsDarkMode).toBe(false);
    expect(store.exportIsWarmPaper).toBe(false);

    // Light + Warm Paper + matchTheme -> warm paper background
    store.setAppSettings({ themeMode: 'light', isDarkMode: false, isWarmPaper: true, exportThemeMode: 'matchTheme' });
    expect(store.exportIsDarkMode).toBe(false);
    expect(store.exportIsWarmPaper).toBe(true);

    // Light + Warm Paper + alwaysLight -> pure white background
    store.setAppSettings({ exportThemeMode: 'alwaysLight' });
    expect(store.exportIsDarkMode).toBe(false);
    expect(store.exportIsWarmPaper).toBe(false);
  });
});

describe('Bounded PDF Document Canvas Mode', () => {
  const sampleDoc: PDFCanvasDocument = {
    pdfDataBase64: '',
    pageSizes: [
      { width: 600, height: 800 },
      { width: 800, height: 600 },
      { width: 600, height: 800 },
    ],
    pageGap: 24,
    scrollMode: 'continuous',
    appearance: 'original',
  };

  it('computes pdfPageRect, pdfTotalBounds, pdfPageIndexAtPoint, pdfVisiblePageIndices, and clampPDFViewport in continuous & singlePage modes', () => {
    // Page rects centered on x = 0 and stacked vertically with pageGap
    expect(pdfPageRect(sampleDoc, 0)).toEqual({ x: -300, y: 0, width: 600, height: 800 });
    expect(pdfPageRect(sampleDoc, 1)).toEqual({ x: -400, y: 824, width: 800, height: 600 });
    expect(pdfPageRect(sampleDoc, 2)).toEqual({ x: -300, y: 1448, width: 600, height: 800 });

    // Total stacked bounds
    expect(pdfTotalBounds(sampleDoc)).toEqual({ x: -400, y: 0, width: 800, height: 2248 });

    // Continuous hit-testing (inside pages vs gutter/desk)
    expect(pdfPageIndexAtPoint(sampleDoc, { x: 0, y: 400 }, 0)).toBe(0);
    expect(pdfPageIndexAtPoint(sampleDoc, { x: 0, y: 812 }, 0)).toBeNull(); // inside 24pt gutter
    expect(pdfPageIndexAtPoint(sampleDoc, { x: -350, y: 400 }, 0)).toBeNull(); // desk outside page 0 width
    expect(pdfPageIndexAtPoint(sampleDoc, { x: -350, y: 1000 }, 0)).toBe(1); // inside wider page 1
    expect(pdfPageIndexAtPoint(sampleDoc, { x: 100, y: 1600 }, 0)).toBe(2);

    // Single-page hit-testing ONLY accepts activeSinglePage
    const singleDoc: PDFCanvasDocument = { ...sampleDoc, scrollMode: 'singlePage' };
    expect(pdfPageIndexAtPoint(singleDoc, { x: 0, y: 400 }, 1)).toBeNull(); // page 0 inactive
    expect(pdfPageIndexAtPoint(singleDoc, { x: -350, y: 1000 }, 1)).toBe(1); // page 1 active
    expect(pdfPageIndexAtPoint(singleDoc, { x: 100, y: 1600 }, 1)).toBeNull(); // page 2 inactive

    // Visible page indices
    expect(
      pdfVisiblePageIndices(sampleDoc, { x: -500, y: 700, width: 1000, height: 300 }, 0)
    ).toEqual([0, 1]);
    expect(
      pdfVisiblePageIndices(singleDoc, { x: -500, y: 0, width: 1000, height: 2500 }, 2)
    ).toEqual([2]);

    // Viewport clamping in continuous mode
    const canvasSize = { width: 1000, height: 800 };
    const clampedCont = clampPDFViewport(
      sampleDoc,
      { offsetX: 5000, offsetY: 5000, scale: 0.02 },
      canvasSize,
      0
    );
    expect(clampedCont.scale).toBeGreaterThanOrEqual(0.15);
    expect(clampedCont.scale).toBeLessThanOrEqual(6.0);
    expect(clampedCont.offsetX).toBeCloseTo(500, 1); // centered horizontally when narrower than viewport

    const clampedMaxZoom = clampPDFViewport(
      sampleDoc,
      { offsetX: -99999, offsetY: -99999, scale: 20 },
      canvasSize,
      0
    );
    expect(clampedMaxZoom.scale).toBe(6.0);
    // Clamped to bottom-right edge of total bounds rather than drifting into infinite void
    expect(clampedMaxZoom.offsetX).toBeGreaterThan(-5000);
    expect(clampedMaxZoom.offsetY).toBeGreaterThan(-20000);

    // Viewport clamping in singlePage mode locks to active page rect only
    const clampedSingle = clampPDFViewport(
      singleDoc,
      { offsetX: 0, offsetY: 9999, scale: 1.0 },
      canvasSize,
      1
    );
    const page1 = pdfPageRect(singleDoc, 1);
    const screenCenterY = (page1.y + page1.height / 2) * clampedSingle.scale + clampedSingle.offsetY;
    expect(screenCenterY).toBeGreaterThan(0);
    expect(screenCenterY).toBeLessThan(canvasSize.height);
  });

  it('round-trips pdfDocument through TBWB v2 binary (TBWB_FLAG_PDF_DOCUMENT = 0x0004) and JSON codecs', async () => {
    const rawPdf = await PDFDocument.create();
    rawPdf.addPage([612, 792]);
    rawPdf.addPage([595, 842]);
    const pdfBytes = await rawPdf.save();
    const pdfB64 = bytesToBase64(pdfBytes);

    const saveData: SaveData = {
      strokes: [makeStroke([{ x: -50, y: 100 }, { x: 50, y: 120 }], { isSharpie: true })],
      placedImages: [
        {
          id: generateId(),
          position: { x: 10, y: 20 },
          size: { width: 100, height: 80 },
          imageDataBase64: 'AQIDBA==',
          rotation: 0,
          hasBorder: true,
          caption: 'Figure 1',
        },
      ],
      fills: [],
      scenes: [],
      shapes: [],
      textLabels: [],
      pdfDocument: {
        pdfDataBase64: pdfB64,
        pageSizes: [
          { width: 612, height: 792 },
          { width: 595, height: 842 },
        ],
        pageGap: 24,
        scrollMode: 'singlePage',
        appearance: 'smartInvert',
      },
    };

    // TBWB v2 Binary round-trip (with both TBWB_FLAG_IMAGE_STYLES and TBWB_FLAG_PDF_DOCUMENT set!)
    const binary = await encodeWBBinary(saveData);
    expect(isBinaryWB(binary)).toBe(true);
    const headerFlags = new DataView(binary.buffer, binary.byteOffset, binary.byteLength).getUint16(6, true);
    expect(headerFlags & 0x0004).toBe(0x0004);
    expect(headerFlags & 0x0002).toBe(0x0002);

    const decodedBin = await decodeWBBinary(binary);
    expect(decodedBin.pdfDocument).toBeDefined();
    expect(decodedBin.pdfDocument!.pdfDataBase64).toBe(pdfB64);
    expect(decodedBin.pdfDocument!.pageGap).toBe(24);
    expect(decodedBin.pdfDocument!.scrollMode).toBe('singlePage');
    expect(decodedBin.pdfDocument!.appearance).toBe('smartInvert');
    expect(decodedBin.pdfDocument!.pageSizes).toEqual([
      { width: 612, height: 792 },
      { width: 595, height: 842 },
    ]);
    expect(decodedBin.placedImages[0].hasBorder).toBe(true);
    expect(decodedBin.placedImages[0].caption).toBe('Figure 1');

    // Auto-dispatch decodeWBFile
    const decodedAuto = await decodeWBFile(binary);
    expect(decodedAuto.pdfDocument?.pageSizes.length).toBe(2);

    // JSON round-trip (Swift {x,y} encoding + accepting both {x,y} and {width,height} on decode)
    const jsonText = encodeWBJson(saveData);
    const parsedJson = JSON.parse(jsonText);
    expect(parsedJson.pdfDocument.pdfData).toBe(pdfB64);
    expect(parsedJson.pdfDocument.pageSizes[0]).toEqual({ x: 612, y: 792 });

    const decodedFromSwiftJson = decodeWBJson(jsonText);
    expect(decodedFromSwiftJson.pdfDocument?.pageSizes).toEqual([
      { width: 612, height: 792 },
      { width: 595, height: 842 },
    ]);
    expect(decodedFromSwiftJson.pdfDocument?.appearance).toBe('smartInvert');

    // Also accepts {width, height} on JSON decode
    const altJson = JSON.stringify({
      ...parsedJson,
      pdfDocument: {
        ...parsedJson.pdfDocument,
        pageSizes: [
          { width: 400, height: 500 },
          { width: 500, height: 400 },
        ],
      },
    });
    const decodedAlt = decodeWBJson(altJson);
    expect(decodedAlt.pdfDocument?.pageSizes).toEqual([
      { width: 400, height: 500 },
      { width: 500, height: 400 },
    ]);
  });

  it('extracts PDF page sizes (respecting rotation) and exports lossless multi-page annotated PDF', async () => {
    const srcPdf = await PDFDocument.create();
    const p1 = srcPdf.addPage([600, 800]);
    p1.drawText('Original Page 1 Text', { x: 50, y: 720, size: 18 });
    const p2 = srcPdf.addPage([600, 800]);
    p2.setRotation(degrees(90));
    p2.drawText('Original Page 2 Rotated', { x: 50, y: 720, size: 18 });
    const srcBytes = await srcPdf.save();

    const pageSizes = await extractPDFPageSizes(srcBytes);
    expect(pageSizes).toEqual([
      { width: 600, height: 800 },
      { width: 800, height: 600 }, // swapped due to 90-degree rotation
    ]);

    const pdfDoc: PDFCanvasDocument = {
      pdfDataBase64: bytesToBase64(srcBytes),
      pageSizes,
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };

    // Annotate page 1 (stroke + sharpie + shape + text) and page 2 (stroke)
    const p1Rect = pdfPageRect(pdfDoc, 0);
    const p2Rect = pdfPageRect(pdfDoc, 1);

    const outBytes = await exportAnnotatedPDFBytes({
      pdfDocument: pdfDoc,
      strokes: [
        makeStroke([
          { x: p1Rect.x + 40, y: p1Rect.y + 60 },
          { x: p1Rect.x + 200, y: p1Rect.y + 60 },
        ]),
        makeStroke(
          [
            { x: p1Rect.x + 40, y: p1Rect.y + 100 },
            { x: p1Rect.x + 220, y: p1Rect.y + 100 },
          ],
          { isSharpie: true, presetIndex: 3 }
        ),
        makeStroke([
          { x: p2Rect.x + 50, y: p2Rect.y + 50 },
          { x: p2Rect.x + 250, y: p2Rect.y + 150 },
        ]),
      ],
      placedImages: [],
      fills: [],
      shapes: [
        {
          id: generateId(),
          kind: 'rectangle',
          start: { x: p1Rect.x + 100, y: p1Rect.y + 200 },
          end: { x: p1Rect.x + 240, y: p1Rect.y + 300 },
          color: black,
          presetIndex: 0,
          lineWidth: 2,
          isFilled: false,
          rotation: 0,
        },
      ],
      textLabels: [
        {
          id: generateId(),
          text: 'Margin note',
          position: { x: p1Rect.x + 60, y: p1Rect.y + 340 },
          fontSize: 16,
          color: black,
          presetIndex: 0,
          isBold: false,
          rotation: 0,
        },
      ],
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      shapePresets: DEFAULT_LIGHT_PRESETS,
      textPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: false,
      isWarmPaper: false,
    });

    expect(outBytes).not.toBeNull();
    expect(new TextDecoder().decode(outBytes!.slice(0, 5))).toBe('%PDF-');
    expect(outBytes!.byteLength).toBeGreaterThan(srcBytes.byteLength);

    // Reload annotated PDF and confirm page count & dimensions are preserved intact
    const reloadedSizes = await extractPDFPageSizes(outBytes!);
    expect(reloadedSizes).toEqual(pageSizes);
  });

  it('enforces strict PDF page containment for drawing, shapes, text, and bounded flood fill in DrawingStore', () => {
    const store = new DrawingStore(false);
    store.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      shapes: [],
      textLabels: [],
      pdfDocument: { ...sampleDoc },
    });

    // Stroke outside page (desk gutter) is ignored
    store.beginStroke({ x: -500, y: 100 }, false);
    expect(store.getSnapshot().currentStroke).toBeNull();
    expect(store.getSnapshot().activeDrawingPDFPageIndex).toBeNull();

    // Stroke inside page 0 succeeds and tracks activeDrawingPDFPageIndex = 0
    store.beginStroke({ x: 0, y: 100 }, false);
    expect(store.getSnapshot().currentStroke).not.toBeNull();
    expect(store.getSnapshot().activeDrawingPDFPageIndex).toBe(0);
    store.addStrokePoint({ x: 100, y: 100 });
    store.endStroke(1);
    expect(store.getSnapshot().strokes.length).toBe(1);
    expect(store.getSnapshot().activeDrawingPDFPageIndex).toBeNull();

    // Shape & Text outside page ignored; inside page accepted
    store.selectTool('shape');
    store.beginShape({ x: 0, y: 812 }, 1); // gutter
    expect(store.getSnapshot().currentShape).toBeNull();
    store.beginShape({ x: -100, y: 200 }, 1);
    store.updateShape({ x: 100, y: 350 }, false, 1);
    store.endShape();
    expect(store.getSnapshot().shapes.length).toBe(1);

    store.selectTool('text');
    store.beginTextEditing({ x: 0, y: 812 }); // gutter
    expect(store.getSnapshot().isEditingText).toBe(false);
    store.beginTextEditing({ x: 0, y: 250 });
    expect(store.getSnapshot().isEditingText).toBe(true);
    store.setEditingTextDraft('Note');
    store.commitTextEditing();
    expect(store.getSnapshot().textLabels.length).toBe(1);

    // Flood fill outside page ignored; inside closed rectangle on page 0 succeeds
    expect(store.floodFill({ x: 0, y: 812 })).toBe(false);
    expect(store.floodFill({ x: 0, y: 275 })).toBe(true);
    expect(store.getSnapshot().fills.length).toBe(1);

    // Page navigation, scrollMode, appearance & clearCanvas preserving pdfDocument
    store.nextPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(1);
    store.setPDFScrollMode('singlePage');
    expect(store.getSnapshot().pdfDocument?.scrollMode).toBe('singlePage');
    store.setPDFAppearance('dim');
    expect(store.getSnapshot().pdfDocument?.appearance).toBe('dim');
    store.clearCanvas();
    expect(store.getSnapshot().strokes.length).toBe(0);
    expect(store.getSnapshot().fills.length).toBe(0);
    expect(store.getSnapshot().pdfDocument).not.toBeNull();
    expect(store.getSnapshot().pdfDocument?.pageSizes.length).toBe(3);
  });

  it('tracks PDF jump history, restores exact viewport on back/forward, and ignores adjacent next/prev', () => {
    const store = new DrawingStore();
    const doc: PDFCanvasDocument = {
      pdfDataBase64: '',
      pageSizes: Array.from({ length: 15 }, () => ({ width: 612, height: 792 })),
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };
    store.loadPDFDocument(doc);
    store.updateCurrentViewport({ offsetX: 120, offsetY: -900, scale: 1.75 });

    // Adjacent nextPDFPage should not push to jump history
    store.nextPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(1);
    expect(store.getSnapshot().pdfBackStack.length).toBe(0);
    expect(store.getSnapshot().pdfReturnPill).toBeNull();

    // Jump to page 11 records origin & shows return pill
    store.goToPDFPage(11, undefined, true);
    expect(store.getSnapshot().currentPDFPageIndex).toBe(11);
    expect(store.getSnapshot().pdfBackStack.length).toBe(1);
    expect(store.getSnapshot().pdfReturnPill).toEqual({ direction: 'back', targetPageIndex: 1 });

    // Back restores page 1 + exact viewport and flips pill to forward
    store.goBackPDFHistory();
    const afterBack = store.getSnapshot();
    expect(afterBack.currentPDFPageIndex).toBe(1);
    expect(afterBack.pendingPDFPageJump?.restoreViewport).toEqual({
      offsetX: 120,
      offsetY: -900,
      scale: 1.75,
    });
    expect(afterBack.pdfForwardStack.length).toBe(1);
    expect(afterBack.pdfReturnPill).toEqual({ direction: 'forward', targetPageIndex: 11 });

    // Forward returns to page 11
    store.goForwardPDFHistory();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(11);
    expect(store.getSnapshot().pdfReturnPill).toEqual({ direction: 'back', targetPageIndex: 1 });

    // Dismissing return pill clears it without touching history
    store.dismissPDFReturnPill();
    expect(store.getSnapshot().pdfReturnPill).toBeNull();
    expect(store.getSnapshot().pdfBackStack.length).toBe(1);
  });

  it('translates PDF annotations + undo/redo across Two-Page mode, fixes spread navigation, and auto-annotates on Select', () => {
    const store = new DrawingStore(false);
    const doc: PDFCanvasDocument = {
      pdfDataBase64: '',
      pageSizes: [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };
    store.loadPDFDocument(doc);
    expect(store.getSnapshot().isPDFAnnotationMode).toBe(false);

    // Selecting 'select' tool (Shift+S) must auto-enter PDF Annotation Mode
    store.selectTool('select');
    expect(store.getSnapshot().currentTool).toBe('select');
    expect(store.getSnapshot().isPDFAnnotationMode).toBe(true);

    const contR0 = pdfPageRect(doc, 0);
    const contR1 = pdfPageRect(doc, 1);

    // Stroke on Page 0 at relative offset (+100, +120)
    store.selectTool('pen');
    store.beginStroke({ x: contR0.x + 100, y: contR0.y + 120 }, false);
    store.addStrokePoint({ x: contR0.x + 200, y: contR0.y + 160 });
    store.endStroke(1);

    // Shape on Page 1 at relative offset (+80, +90)
    store.selectTool('shape');
    store.setShapeKind('rectangle');
    store.beginShape({ x: contR1.x + 80, y: contR1.y + 90 }, 1);
    store.updateShape({ x: contR1.x + 180, y: contR1.y + 190 }, false, 1);
    store.endShape();

    // Text on Page 1 at relative offset (+50, +300)
    store.selectTool('text');
    store.beginTextEditing({ x: contR1.x + 50, y: contR1.y + 300 });
    store.setEditingTextDraft('Page 2 Note');
    store.commitTextEditing();

    // Switch to Two-Page mode: annotations translate into new pageRect origins
    store.setPDFScrollMode('twoPage');
    const twoDoc = store.getSnapshot().pdfDocument!;
    expect(twoDoc.scrollMode).toBe('twoPage');
    const twoR0 = pdfPageRect(twoDoc, 0);
    const twoR1 = pdfPageRect(twoDoc, 1);

    const sAfter = store.getSnapshot().strokes[0];
    expect(sAfter.points[0].x - twoR0.x).toBeCloseTo(100, 1);
    expect(sAfter.points[0].y - twoR0.y).toBeCloseTo(120, 1);

    const shAfter = store.getSnapshot().shapes[0];
    expect(shAfter.start.x - twoR1.x).toBeCloseTo(80, 1);
    expect(shAfter.start.y - twoR1.y).toBeCloseTo(90, 1);

    const txtAfter = store.getSnapshot().textLabels[0];
    expect(txtAfter.position.x - twoR1.x).toBeCloseTo(50, 1);
    expect(txtAfter.position.y - twoR1.y).toBeCloseTo(300, 1);

    // Undo in Two-Page mode keeps prior annotations aligned in Two-Page coordinates
    store.undo();
    expect(store.getSnapshot().textLabels.length).toBe(0);
    const shAfterUndo = store.getSnapshot().shapes[0];
    expect(shAfterUndo.start.x - twoR1.x).toBeCloseTo(80, 1);
    expect(shAfterUndo.start.y - twoR1.y).toBeCloseTo(90, 1);

    // Switch back to Continuous + Redo restores exact Continuous coordinates
    store.setPDFScrollMode('continuous');
    store.redo();
    const restoredTxt = store.getSnapshot().textLabels[0];
    expect(restoredTxt.position.x - contR1.x).toBeCloseTo(50, 1);
    expect(restoredTxt.position.y - contR1.y).toBeCloseTo(300, 1);

    // Spread-aligned next/prev in Two-Page mode never stalls on the same spread
    store.setPDFScrollMode('twoPage');
    store.setCurrentPDFPageIndex(0);
    store.nextPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(2);
    store.nextPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(2);
    store.setCurrentPDFPageIndex(3);
    store.previousPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(0);
    store.setCurrentPDFPageIndex(1);
    store.previousPDFPage();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(1);
  });

  it('round-trips Phase 1–5 PDF extras through TBWB v2 (0x0008) binary and JSON codecs', async () => {
    const pdfLibDoc = await PDFDocument.create();
    pdfLibDoc.addPage([612, 792]);
    pdfLibDoc.addPage([612, 792]);
    const pdfBytes = await pdfLibDoc.save();

    const doc: PDFCanvasDocument = {
      pdfDataBase64: bytesToBase64(pdfBytes),
      pageSizes: [
        { width: 612, height: 792 },
        { width: 612, height: 792 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
      textMarkups: [
        {
          id: 'mk-1',
          pageIndex: 0,
          kind: 'highlight',
          rects: [{ x: 0.1, y: 0.2, width: 0.35, height: 0.04 }],
          color: { r: 1, g: 0.92, b: 0.23, a: 0.45 },
          quotedText: 'Executive Summary',
          createdAt: 1700000000000,
        },
      ],
      stickyNotes: [
        {
          id: 'sn-1',
          pageIndex: 1,
          x: 0.42,
          y: 0.31,
          text: 'Double check Q4 figures',
          color: { r: 1, g: 0.85, b: 0.25, a: 1 },
          style: 'callout',
          createdAt: 1700000000001,
        },
      ],
      bookmarks: [
        { id: 'bm-1', pageIndex: 1, title: 'Financials', createdAt: 1700000000002 },
      ],
      redactions: [
        { id: 'rd-1', pageIndex: 0, rect: { x: 0.2, y: 0.5, width: 0.25, height: 0.05 }, label: 'SSN' },
      ],
      loupes: [
        { id: 'lp-1', pageIndex: 0, centerX: 0.65, centerY: 0.45, radius: 0.14, magnification: 2.5 },
      ],
      formFields: [
        { fieldName: 'full_name', kind: 'text', textValue: 'Ada Lovelace', boolValue: false },
      ],
      metadata: {
        title: 'Annual Report',
        author: 'Tissue Box',
        subject: 'Finance',
        keywords: 'q4, summary',
      },
    };

    const saveData: SaveData = {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: doc,
    };

    // Binary TBWB v2 must set flagPDFDocument (0x0004) + flagPDFExtras (0x0008)
    const binary = await encodeWBBinary(saveData);
    expect(isBinaryWB(binary)).toBe(true);
    const flags = binary[6] | (binary[7] << 8);
    expect(flags & 0x0004).not.toBe(0);
    expect(flags & 0x0008).not.toBe(0);

    const decodedBin = await decodeWBFile(binary);
    expect(decodedBin.pdfDocument?.textMarkups).toEqual(doc.textMarkups);
    expect(decodedBin.pdfDocument?.stickyNotes).toEqual(doc.stickyNotes);
    expect(decodedBin.pdfDocument?.bookmarks).toEqual(doc.bookmarks);
    expect(decodedBin.pdfDocument?.redactions).toEqual(doc.redactions);
    expect(decodedBin.pdfDocument?.loupes).toEqual(doc.loupes);
    expect(decodedBin.pdfDocument?.formFields).toEqual(doc.formFields);
    expect(decodedBin.pdfDocument?.metadata).toEqual(doc.metadata);

    // JSON round-trip preserves all Phase 1–5 extras identically
    const jsonDecoded = decodeWBJson(encodeWBJson(saveData));
    expect(jsonDecoded.pdfDocument?.textMarkups).toEqual(doc.textMarkups);
    expect(jsonDecoded.pdfDocument?.stickyNotes).toEqual(doc.stickyNotes);
    expect(jsonDecoded.pdfDocument?.bookmarks).toEqual(doc.bookmarks);
    expect(jsonDecoded.pdfDocument?.redactions).toEqual(doc.redactions);
    expect(jsonDecoded.pdfDocument?.loupes).toEqual(doc.loupes);
    expect(jsonDecoded.pdfDocument?.formFields).toEqual(doc.formFields);
    expect(jsonDecoded.pdfDocument?.metadata).toEqual(doc.metadata);

    // Backward compatibility: plain PDF without extras omits 0x0008 bit
    const plainBinary = await encodeWBBinary({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: doc.pdfDataBase64,
        pageSizes: doc.pageSizes,
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    });
    const plainFlags = plainBinary[6] | (plainBinary[7] << 8);
    expect(plainFlags & 0x0008).toBe(0);
  });

  it('Phase 3 pdfPageEditor rotates, reorders, deletes, inserts blank, merges, extracts, and crops pages with annotation remapping', async () => {
    const srcPdf = await PDFDocument.create();
    srcPdf.addPage([600, 800]);
    srcPdf.addPage([600, 800]);
    srcPdf.addPage([600, 800]);
    const srcBytes = await srcPdf.save();

    const baseDoc: PDFCanvasDocument = {
      pdfDataBase64: bytesToBase64(srcBytes),
      pageSizes: [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
      bookmarks: [
        { id: 'b0', pageIndex: 0, title: 'Start', createdAt: 1 },
        { id: 'b2', pageIndex: 2, title: 'End', createdAt: 2 },
      ],
      stickyNotes: [
        { id: 'n1', pageIndex: 1, x: 0.25, y: 0.25, text: 'Middle', color: { r: 1, g: 0.85, b: 0.25, a: 1 }, style: 'sticky', createdAt: 3 },
      ],
    };
    const r0 = pdfPageRect(baseDoc, 0);
    const state0: PDFEditableState = {
      pdfDocument: baseDoc,
      strokes: [
        {
          id: 's0',
          points: [{ x: r0.x + 100, y: r0.y + 120 }, { x: r0.x + 200, y: r0.y + 120 }],
          color: { r: 0, g: 0, b: 0, a: 1 },
          lineWidth: 3,
          isEraser: false,
          presetIndex: 0,
          isCatmullRom: false,
          isSharpie: false,
        },
      ],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
    };

    // 1. Rotate page 0 clockwise: 600×800 -> 800×600
    const rotated = await rotatePDFPages([0], true, state0);
    expect(rotated).not.toBeNull();
    expect(rotated!.pdfDocument.pageSizes[0].width).toBeCloseTo(800, 0);
    expect(rotated!.pdfDocument.pageSizes[0].height).toBeCloseTo(600, 0);

    // 2. Reorder [2, 0, 1]
    const reordered = await reorderPDFPages([2, 0, 1], rotated!);
    expect(reordered).not.toBeNull();
    expect(reordered!.pdfDocument.bookmarks?.find((b) => b.title === 'End')?.pageIndex).toBe(0);
    expect(reordered!.pdfDocument.bookmarks?.find((b) => b.title === 'Start')?.pageIndex).toBe(1);
    expect(reordered!.pdfDocument.stickyNotes?.[0]?.pageIndex).toBe(2);

    // 3. Delete page 2 -> 2 pages remain, sticky note removed; deleting all pages returns null
    const deleted = await deletePDFPages([2], reordered!);
    expect(deleted).not.toBeNull();
    expect(deleted!.pdfDocument.pageSizes.length).toBe(2);
    expect(deleted!.pdfDocument.stickyNotes?.length ?? 0).toBe(0);
    expect(await deletePDFPages([0, 1], deleted!)).toBeNull();

    // 4. Insert blank page at index 0 -> shifts bookmarks by +1
    const inserted = await insertBlankPDFPage(0, deleted!);
    expect(inserted).not.toBeNull();
    expect(inserted!.pdfDocument.pageSizes.length).toBe(3);
    expect(inserted!.pdfDocument.bookmarks?.find((b) => b.title === 'End')?.pageIndex).toBe(1);

    // 5. Merge a 2-page PDF -> 5 pages total
    const otherPdf = await PDFDocument.create();
    otherPdf.addPage([500, 700]);
    otherPdf.addPage([500, 700]);
    const merged = await mergePDFPages(await otherPdf.save(), 3, inserted!);
    expect(merged).not.toBeNull();
    expect(merged!.pdfDocument.pageSizes.length).toBe(5);

    // 6. Extract subset [0, 3] -> valid 2-page PDF
    const extractedBytes = await extractPDFPages([0, 3], merged!.pdfDocument.pdfDataBase64);
    expect(extractedBytes).not.toBeNull();
    const extractedSizes = await extractPDFPageSizes(extractedBytes!);
    expect(extractedSizes.length).toBe(2);

    // 7. Crop page 0 to inner 50% × 50% -> dimensions halved
    const orig0 = merged!.pdfDocument.pageSizes[0];
    const cropped = await cropPDFPages([0], { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, merged!);
    expect(cropped).not.toBeNull();
    expect(cropped!.pdfDocument.pageSizes[0].width).toBeCloseTo(orig0.width * 0.5, 0);
    expect(cropped!.pdfDocument.pageSizes[0].height).toBeCloseTo(orig0.height * 0.5, 0);
  });

  it('supports Phase 1–5 DrawingStore actions, signatures, metadata export, encryption fallback, and filtered PDF estimation', async () => {
    const pdfLibDoc = await PDFDocument.create();
    pdfLibDoc.addPage([612, 792]);
    const pdfBytes = await pdfLibDoc.save();
    const pdfB64 = bytesToBase64(pdfBytes);

    const store = new DrawingStore(false);
    store.loadPDFDocument({
      pdfDataBase64: pdfB64,
      pageSizes: [{ width: 612, height: 792 }],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    });

    // Markups, Bookmarks, Sticky Notes, Redactions, Loupes, Form Fields, Metadata
    store.addPDFTextMarkup(0, 'highlight', [{ x: 0.1, y: 0.1, width: 0.3, height: 0.04 }], { r: 1, g: 0.9, b: 0.2, a: 0.5 }, 'Key');
    store.toggleBookmarkCurrentPDFPage();
    store.addPDFStickyNote(0, 0.5, 0.5, 'sticky');
    store.addPDFRedaction(0, { x: 0.1, y: 0.4, width: 0.25, height: 0.05 }, 'SECRET');
    store.addPDFLoupe(0, 0.6, 0.6);
    store.updatePDFFormField({ fieldName: 'email', kind: 'text', textValue: 'ada@example.com', boolValue: false });
    store.updatePDFMetadata({ title: 'Design Spec', author: 'Piyush', subject: 'PDF', keywords: 'preview' });

    const snap = store.getSnapshot();
    expect(snap.pdfDocument?.textMarkups?.length).toBe(1);
    expect(snap.pdfDocument?.bookmarks?.length).toBe(1);
    expect(snap.pdfDocument?.stickyNotes?.length).toBe(1);
    expect(snap.pdfDocument?.redactions?.length).toBe(1);
    expect(snap.pdfDocument?.loupes?.length).toBe(1);
    expect(snap.pdfDocument?.formFields?.length).toBe(1);
    expect(snap.pdfDocument?.metadata?.title).toBe('Design Spec');

    // Saved signature converts to editable canvas strokes and inserts cleanly
    const sigStrokes = signatureToCanvasStrokes(
      {
        id: 'sig-1',
        name: 'Piyush',
        strokes: [[{ x: 0, y: 0.2 }, { x: 0.5, y: 0.1 }, { x: 1, y: 0.3 }]],
        aspectRatio: 3.0,
        createdAt: 1,
      },
      { x: 0, y: 300 },
      180,
      { r: 0, g: 0, b: 0, a: 1 }
    );
    expect(sigStrokes.length).toBe(1);
    expect(sigStrokes[0].points.length).toBe(3);

    // Phase 4: Metadata writes cleanly to PDF bytes and inspectPDFDocument reads it back
    const updatedBytes = await applyFormFieldsAndMetadataToPDF(pdfBytes, [], {
      title: 'Design Spec',
      author: 'Piyush',
      subject: 'PDF',
      keywords: 'preview',
    });
    const inspected = await inspectPDFDocument(bytesToBase64(updatedBytes));
    expect(inspected.pageCount).toBe(1);
    expect(inspected.metadata.title).toBe('Design Spec');
    expect(inspected.metadata.author).toBe('Piyush');

    // Phase 4: Web encryption fallback returns valid bytes with honest note
    const encRes = await encryptPDFBytesWeb(updatedBytes, {
      userPassword: 'pw',
      ownerPassword: 'pw',
      allowPrinting: true,
      allowCopying: true,
      allowModifying: true,
    });
    expect(encRes.bytes.length).toBeGreaterThan(0);
    expect(encRes.encrypted).toBe(false);
    expect(encRes.note).toBeTruthy();

    // Phase 5: Filter size estimation & inline page jump / bookmark toggle behavior
    expect(estimateFilteredPDFBytes(1_000_000, 4, 'reduceSize', 0, false)).toBeLessThan(1_000_000);
    expect(parsePDFPageQuery('1', 0, 12)).toBe(0);
    expect(parsePDFPageQuery('12', 0, 12)).toBe(11);
    expect(parsePDFPageQuery('99', 0, 12)).toBe(11);
    expect(parsePDFPageQuery('+3', 2, 12)).toBe(5);
    expect(parsePDFPageQuery('-5', 2, 12)).toBe(0);
    expect(parsePDFPageQuery('abc', 2, 12)).toBeNull();
    expect(parsePDFPageQuery('', 2, 12)).toBeNull();

    // Toggling bookmark again removes it, then re-adding restores it
    store.toggleBookmarkCurrentPDFPage();
    expect(store.getSnapshot().pdfDocument?.bookmarks?.length ?? 0).toBe(0);
    store.toggleBookmarkCurrentPDFPage();
    expect(store.getSnapshot().pdfDocument?.bookmarks?.length).toBe(1);

    // Export annotated PDF with Phase 1–5 overlays succeeds and stays valid
    const exported = await exportAnnotatedPDFBytes({
      pdfDocument: snap.pdfDocument!,
      strokes: snap.strokes,
      placedImages: snap.placedImages,
      fills: snap.fills,
      shapes: snap.shapes,
      textLabels: snap.textLabels,
      penPresets: DEFAULT_LIGHT_PRESETS,
      sharpiePresets: DEFAULT_LIGHT_PRESETS,
      fillPresets: DEFAULT_LIGHT_PRESETS,
      shapePresets: DEFAULT_LIGHT_PRESETS,
      textPresets: DEFAULT_LIGHT_PRESETS,
      isDarkMode: false,
      isWarmPaper: false,
    });
    expect(exported).not.toBeNull();
    expect(exported!.length).toBeGreaterThan(pdfBytes.length);
  });

  it('supports pointer marquee selection, drag-to-redact, persistent overlay tools, overlay undo/redo, and WYSIWYG Markdown round-trip', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([612, 792]);
    const pdfBytes = await doc.save();

    const store = new DrawingStore();
    store.loadPDFDocument({
      pdfDataBase64: bytesToBase64(pdfBytes),
      pageSizes: [{ width: 612, height: 792 }],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    });
    store.setPDFAnnotationMode(true);

    // 1. Rectangular drag-to-redact creates exact normalized rect and keeps tool active
    store.setActivePDFOverlayTool('redaction');
    store.beginPDFRedactionDrag(0, { x: 0.4, y: 0.3 });
    store.updatePDFRedactionDrag({ x: 0.1, y: 0.15 });
    store.commitPDFRedactionDrag();
    expect(store.getSnapshot().activePDFOverlayTool).toBe('redaction');
    expect(store.getSnapshot().pdfDocument?.redactions?.length).toBe(1);
    const red = store.getSnapshot().pdfDocument!.redactions![0];
    expect(red.rect.x).toBeCloseTo(0.1, 3);
    expect(red.rect.y).toBeCloseTo(0.15, 3);
    expect(red.rect.width).toBeCloseTo(0.3, 3);
    expect(red.rect.height).toBeCloseTo(0.15, 3);

    // Tiny accidental click drag is ignored
    store.beginPDFRedactionDrag(0, { x: 0.5, y: 0.5 });
    store.updatePDFRedactionDrag({ x: 0.502, y: 0.502 });
    store.commitPDFRedactionDrag();
    expect(store.getSnapshot().pdfDocument?.redactions?.length).toBe(1);

    // Loupe & sticky note stay active across placements
    store.setActivePDFOverlayTool('loupe');
    store.addPDFLoupe(0, 0.5, 0.5);
    expect(store.getSnapshot().activePDFOverlayTool).toBe('loupe');
    expect(store.getSnapshot().pdfDocument?.loupes?.length).toBe(1);

    store.setActivePDFOverlayTool('stickyNote');
    store.addPDFStickyNote(0, 0.25, 0.25, 'sticky');
    expect(store.getSnapshot().activePDFOverlayTool).toBe('stickyNote');
    expect(store.getSnapshot().pdfDocument?.stickyNotes?.length).toBe(1);

    store.addPDFTextMarkup(0, 'highlight', [{ x: 0.1, y: 0.1, width: 0.2, height: 0.04 }], { r: 1, g: 0.9, b: 0.2, a: 0.5 }, 'Text');
    expect(store.getSnapshot().pdfDocument?.textMarkups?.length).toBe(1);

    // 2. Undo / Redo across all 4 overlay types
    store.undo(); // text markup
    expect(store.getSnapshot().pdfDocument?.textMarkups?.length ?? 0).toBe(0);
    store.undo(); // sticky note
    expect(store.getSnapshot().pdfDocument?.stickyNotes?.length ?? 0).toBe(0);
    store.undo(); // loupe
    expect(store.getSnapshot().pdfDocument?.loupes?.length ?? 0).toBe(0);
    store.undo(); // redaction
    expect(store.getSnapshot().pdfDocument?.redactions?.length ?? 0).toBe(0);

    store.redo(); // redaction back
    expect(store.getSnapshot().pdfDocument?.redactions?.length).toBe(1);
    store.redo(); // loupe back
    expect(store.getSnapshot().pdfDocument?.loupes?.length).toBe(1);

    // 3. Pointer tool marquee selection & deleting selected redaction with undo
    store.selectTool('pointer');
    expect(store.getSnapshot().currentTool).toBe('pointer');
    expect(store.getSnapshot().activePDFOverlayTool).toBe('none');

    store.selectTool('pen');
    store.beginStroke({ x: 120, y: 120 }, false);
    store.addStrokePoint({ x: 160, y: 160 });
    store.endStroke();
    store.beginStroke({ x: 500, y: 500 }, false);
    store.addStrokePoint({ x: 540, y: 540 });
    store.endStroke();
    const [insideStroke] = store.getSnapshot().strokes;

    store.selectTool('pointer');
    store.beginMarqueeSelection({ x: 100, y: 100 });
    store.updateMarqueeSelection({ x: 100, y: 100 }, { x: 200, y: 200 });
    store.endMarqueeSelection(1);
    expect(store.getSnapshot().selectedStrokeIds).toEqual([insideStroke.id]);

    const redId = store.getSnapshot().pdfDocument!.redactions![0].id;
    store.selectPDFRedaction(redId);
    store.deleteSelected();
    expect(store.getSnapshot().pdfDocument?.redactions?.length ?? 0).toBe(0);
    store.undo();
    expect(store.getSnapshot().pdfDocument?.redactions?.length).toBe(1);

    // 4. WYSIWYG rich HTML <-> canonical Markdown conversion (no raw tokens shown)
    const sampleMd = 'Plain **bold** *italic* <u>under</u> ~~strike~~ `code` <sup>2</sup> <sub>n</sub> <c:2>red</c>';
    expect(markdownPlainText(sampleMd)).toBe('Plain bold italic under strike code 2 n red');

    const html = markdownToEditableHtml(sampleMd, DEFAULT_LIGHT_PRESETS, false);
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<u>under</u>');
    expect(html).toContain('<s>strike</s>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<sup>2</sup>');
    expect(html).toContain('<sub>n</sub>');
    expect(html).toContain('data-tb-color="1"');
    expect(html).not.toContain('**');

    // Serialize a representative WYSIWYG DOM tree back to canonical Markdown
    const makeText = (v: string): RichDomNode => ({ nodeType: 3, nodeValue: v });
    const makeEl = (
      tag: string,
      children: RichDomNode[],
      attrs?: Record<string, string>
    ): RichDomNode => {
      const node: RichDomNode = {
        nodeType: 1,
        tagName: tag,
        childNodes: children,
        getAttribute: (k: string) => attrs?.[k] ?? null,
      };
      for (let i = 0; i < children.length; i++) {
        children[i].parentNode = node;
        children[i].nextSibling = children[i + 1] ?? null;
      }
      return node;
    };

    const root = makeEl('DIV', [
      makeText('Plain '),
      makeEl('STRONG', [makeText('bold')]),
      makeText(' '),
      makeEl('EM', [makeText('italic')]),
      makeText(' '),
      makeEl('U', [makeText('under')]),
      makeText(' '),
      makeEl('S', [makeText('strike')]),
      makeText(' '),
      makeEl('CODE', [makeText('code')]),
      makeText(' '),
      makeEl('SUP', [makeText('2')]),
      makeText(' '),
      makeEl('SUB', [makeText('n')]),
      makeText(' '),
      makeEl('SPAN', [makeText('red')], { 'data-tb-color': '1' }),
      makeEl('DIV', [makeText('Line 2')]),
    ]);
    expect(editableDomToMarkdown(root, false)).toBe(`${sampleMd}\nLine 2`);

    // 5. PDF Zoom Mode 3-way toggle (Free Zoom -> Vertical Fit -> Horizontal Fit -> Free Zoom)
    const pdfDoc = store.getSnapshot().pdfDocument!;
    const fitW = pdfFitWidthViewport(pdfDoc, 0, { width: 1200, height: 800 });
    const fitH = pdfFitHeightViewport(pdfDoc, 0, { width: 1200, height: 800 });
    expect(fitW.scale).toBeGreaterThan(fitH.scale);
    const freeVp = pdfViewportForZoomMode(pdfDoc, 'free', 0, { width: 1200, height: 800 });
    expect(freeVp.scale).toBeCloseTo(1.0, 2);

    store.setPDFZoomMode('free');
    expect(store.getSnapshot().pdfZoomMode).toBe('free');
    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitHeight');
    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('free');
    store.setPDFZoomMode('fitWidth');
    store.zoomInPDF();
    expect(store.getSnapshot().pdfZoomMode).toBe('free');

    // 6. Arrow-key viewport pan helper queues delta cleanly
    store.panViewportBy(0, -200);
    expect(store.getSnapshot().pendingViewportPan?.dy).toBe(-200);
    store.consumePendingViewportPan();
    expect(store.getSnapshot().pendingViewportPan).toBeNull();
  });

  it('enforces PDF Zoom Lock across all zoom actions, restores zooming on unlock, persists PDFs locally, and toggles toolbar visibility', async () => {
    const store = new DrawingStore();
    const pdfBase64 = 'JVBERi0xLjQKJSB0ZXN0IHBkZg==';
    const doc: PDFCanvasDocument = {
      pdfDataBase64: pdfBase64,
      pageSizes: [
        { width: 612, height: 792 },
        { width: 612, height: 792 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };
    store.loadSaveData({ strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: doc });
    store.consumePendingPDFPageJump();
    store.setPDFZoomMode('fitWidth');
    store.consumePendingPDFZoomModeApply();
    store.reportViewport({ x: 0, y: 120 }, 1.35);

    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().currentViewportScale).toBeCloseTo(1.35, 3);
    expect(store.getSnapshot().isPDFZoomLocked).toBe(false);

    // Lock zoom and verify EVERY zoom mutation entry point is a no-op
    store.togglePDFZoomLock();
    expect(store.getSnapshot().isPDFZoomLocked).toBe(true);

    store.zoomInPDF();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomStep).toBeNull();
    expect(store.getSnapshot().currentViewportScale).toBeCloseTo(1.35, 3);

    store.zoomOutPDF();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomStep).toBeNull();
    expect(store.getSnapshot().currentViewportScale).toBeCloseTo(1.35, 3);

    store.setPDFZoomMode('fitHeight');
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomModeApply).toBeNull();

    store.setPDFZoomMode('free');
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomModeApply).toBeNull();

    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomModeApply).toBeNull();

    store.markPDFZoomFree();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');

    store.requestResetZoom();
    expect(store.getSnapshot().needsResetZoom).toBe(false);

    store.requestFitPDFPage();
    expect(store.getSnapshot().pendingPDFPageJump).toBeNull();

    store.requestFitToContent();
    expect(store.getSnapshot().pendingPDFPageJump).toBeNull();

    // Unlocking restores all zoom actions cleanly
    store.setPDFZoomLocked(false);
    expect(store.getSnapshot().isPDFZoomLocked).toBe(false);

    store.setPDFZoomMode('fitHeight');
    expect(store.getSnapshot().pdfZoomMode).toBe('fitHeight');
    expect(store.getSnapshot().pendingPDFZoomModeApply?.mode).toBe('fitHeight');
    store.consumePendingPDFZoomModeApply();

    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('fitWidth');
    expect(store.getSnapshot().pendingPDFZoomModeApply?.mode).toBe('fitWidth');
    store.consumePendingPDFZoomModeApply();

    store.cyclePDFZoomMode();
    expect(store.getSnapshot().pdfZoomMode).toBe('free');
    expect(store.getSnapshot().pendingPDFZoomModeApply?.mode).toBe('free');
    store.consumePendingPDFZoomModeApply();

    store.zoomInPDF();
    expect(store.getSnapshot().pendingPDFZoomStep?.factor).toBeCloseTo(1.25, 3);
    store.consumePendingPDFZoomStep();

    store.zoomOutPDF();
    expect(store.getSnapshot().pendingPDFZoomStep?.factor).toBeCloseTo(0.8, 3);
    store.consumePendingPDFZoomStep();

    // Direct View Options setters (layout & appearance)
    store.setPDFScrollMode('twoPage');
    expect(store.getSnapshot().pdfDocument?.scrollMode).toBe('twoPage');
    store.setPDFScrollMode('singlePage');
    expect(store.getSnapshot().pdfDocument?.scrollMode).toBe('singlePage');
    store.setPDFScrollMode('continuous');
    expect(store.getSnapshot().pdfDocument?.scrollMode).toBe('continuous');

    store.setPDFAppearance('dim');
    expect(store.getSnapshot().pdfDocument?.appearance).toBe('dim');
    store.setPDFAppearance('smartInvert');
    expect(store.getSnapshot().pdfDocument?.appearance).toBe('smartInvert');
    store.setPDFAppearance('original');
    expect(store.getSnapshot().pdfDocument?.appearance).toBe('original');

    // Toolbar visibility toggle (Tab shortcut target)
    expect(store.getSnapshot().isToolbarVisible).toBe(true);
    store.toggleToolbarVisibility();
    expect(store.getSnapshot().isToolbarVisible).toBe(false);
    store.toggleToolbarVisibility();
    expect(store.getSnapshot().isToolbarVisible).toBe(true);

    // Local persistence always saves full PDF bytes (even for legacy isUnimported entries)
    const localBoardStore = new BoardStore(true);
    await localBoardStore.saveBoard('pdf-legacy-1', {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: { ...doc, isUnimported: true },
    });
    const reloaded = await localBoardStore.loadBoard('pdf-legacy-1');
    expect(reloaded?.pdfDocument?.pdfDataBase64).toBe(pdfBase64);
    expect(reloaded?.pdfDocument?.isUnimported).toBeUndefined();
  });
});

describe('Desktop Bridge helpers', () => {
  it('returns null outside Electron and formats Windows/Linux x64/ARM64 labels', () => {
    expect(getDesktopBridge()).toBeNull();
    expect(isDesktopApp()).toBe(false);

    const mk = (platform: string, arch: string) =>
      ({ isDesktop: true, platform, arch, version: '2.24.0', packageType: 'deb' }) as TissueBoxDesktopBridge;

    expect(formatDesktopPlatformLabel(mk('win32', 'x64'))).toBe('Windows x64');
    expect(formatDesktopPlatformLabel(mk('win32', 'arm64'))).toBe('Windows ARM64');
    expect(formatDesktopPlatformLabel(mk('linux', 'x64'))).toBe('Linux x64');
    expect(formatDesktopPlatformLabel(mk('linux', 'arm64'))).toBe('Linux ARM64');
  });
});

describe('PDF Jump History Stack, Deduplication, Scroll Sync & Universal PDF Settings', () => {
  it('maintains full multi-step Back and Forward jump history stacks with exact viewport restoration', () => {
    const store = new DrawingStore(false);
    const doc: PDFCanvasDocument = {
      pdfDataBase64: '',
      pageSizes: Array.from({ length: 25 }, () => ({ width: 612, height: 792 })),
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };
    store.loadPDFDocument(doc);
    expect(store.getSnapshot().showPDFJumpHistoryPill).toBe(false);

    // 0 -> 5 -> 12 -> 20 with distinct viewport positions
    store.updateCurrentViewport({ offsetX: 10, offsetY: -100, scale: 1.0 });
    store.goToPDFPage(5, undefined, true);
    store.updateCurrentViewport({ offsetX: 20, offsetY: -4200, scale: 1.25 });
    store.goToPDFPage(12, undefined, true);
    store.updateCurrentViewport({ offsetX: 30, offsetY: -9800, scale: 1.5 });
    store.goToPDFPage(20, undefined, true);
    store.updateCurrentViewport({ offsetX: 40, offsetY: -16200, scale: 1.75 });

    let snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(20);
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5, 12]);
    expect(snap.pdfForwardStack).toEqual([]);
    expect(snap.showPDFJumpHistoryPill).toBe(true);

    // Back #1: 20 -> 12 (retaining 0, 5 in backStack and pushing 20 to forwardStack)
    store.goBackPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(12);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 30, offsetY: -9800, scale: 1.5 });
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5]);
    expect(snap.pdfForwardStack.map((x) => x.pageIndex)).toEqual([20]);
    expect(snap.showPDFJumpHistoryPill).toBe(true);
    store.updateCurrentViewport({ offsetX: 30, offsetY: -9800, scale: 1.5 });

    // Back #2: 12 -> 5
    store.goBackPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(5);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 20, offsetY: -4200, scale: 1.25 });
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0]);
    expect(snap.pdfForwardStack.map((x) => x.pageIndex)).toEqual([20, 12]);
    expect(snap.showPDFJumpHistoryPill).toBe(true);
    store.updateCurrentViewport({ offsetX: 20, offsetY: -4200, scale: 1.25 });

    // Back #3: 5 -> 0
    store.goBackPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(0);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 10, offsetY: -100, scale: 1.0 });
    expect(snap.pdfBackStack).toEqual([]);
    expect(snap.pdfForwardStack.map((x) => x.pageIndex)).toEqual([20, 12, 5]);
    expect(snap.showPDFJumpHistoryPill).toBe(true);
    store.updateCurrentViewport({ offsetX: 10, offsetY: -100, scale: 1.0 });

    // Forward #1: 0 -> 5
    store.goForwardPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(5);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 20, offsetY: -4200, scale: 1.25 });
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0]);
    expect(snap.pdfForwardStack.map((x) => x.pageIndex)).toEqual([20, 12]);
    expect(snap.showPDFJumpHistoryPill).toBe(true);
    store.updateCurrentViewport({ offsetX: 20, offsetY: -4200, scale: 1.25 });

    // Forward #2: 5 -> 12
    store.goForwardPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(12);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 30, offsetY: -9800, scale: 1.5 });
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5]);
    expect(snap.pdfForwardStack.map((x) => x.pageIndex)).toEqual([20]);
    store.updateCurrentViewport({ offsetX: 30, offsetY: -9800, scale: 1.5 });

    // Forward #3: 12 -> 20
    store.goForwardPDFHistory();
    snap = store.getSnapshot();
    expect(snap.currentPDFPageIndex).toBe(20);
    expect(snap.pendingPDFPageJump?.restoreViewport).toEqual({ offsetX: 40, offsetY: -16200, scale: 1.75 });
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5, 12]);
    expect(snap.pdfForwardStack).toEqual([]);

    // Dismissing pill hides it without clearing history stacks
    store.dismissPDFReturnPill();
    snap = store.getSnapshot();
    expect(snap.showPDFJumpHistoryPill).toBe(false);
    expect(snap.pdfReturnPill).toBeNull();
    expect(snap.pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5, 12]);

    // Search match stepping across pages records onto pdfBackStack
    store.setPDFSearchState(
      [
        { id: 'm1', pageIndex: 20, snippet: 'first', rects: [] },
        { id: 'm2', pageIndex: 3, snippet: 'second', rects: [] },
      ],
      0
    );
    store.nextPDFSearchMatch();
    expect(store.getSnapshot().currentPDFPageIndex).toBe(3);
    expect(store.getSnapshot().pdfBackStack.map((x) => x.pageIndex)).toEqual([0, 5, 12, 20]);
    expect(store.getSnapshot().showPDFJumpHistoryPill).toBe(true);
  });

  it('computes deterministic PDF content hashes and deduplicates PDFs including legacy backfill', async () => {
    const pdfA = await PDFDocument.create();
    pdfA.addPage([612, 792]);
    const bytesA = await pdfA.save();

    const pdfB = await PDFDocument.create();
    pdfB.addPage([500, 700]);
    pdfB.addPage([500, 700]);
    const bytesB = await pdfB.save();

    const hashA1 = await computePDFContentHash(bytesA);
    const hashA2 = await computePDFContentHash(new Uint8Array(bytesA));
    const hashB = await computePDFContentHash(bytesB);

    expect(hashA1).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA1).toBe(hashA2);
    expect(hashA1).not.toBe(hashB);

    const store = new BoardStore(true);
    const now = Date.now();
    // Save PDF A with explicit sourcePDFHash
    await store.saveBoard('board-a', {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: bytesToBase64(bytesA),
        pageSizes: [{ width: 612, height: 792 }],
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    });
    // Save legacy PDF B WITHOUT sourcePDFHash to verify lazy backfill
    await store.saveBoard('board-b-legacy', {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: bytesToBase64(bytesB),
        pageSizes: [
          { width: 500, height: 700 },
          { width: 500, height: 700 },
        ],
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    });
    await store.saveIndex({
      boards: [
        {
          id: 'board-a',
          name: 'Spec A',
          created: now,
          modified: now,
          isPinned: false,
          isPDF: true,
          pdfPageCount: 1,
          sourcePDFHash: hashA1,
        },
        {
          id: 'board-b-legacy',
          name: 'Legacy Spec B',
          created: now - 1000,
          modified: now - 1000,
          isPinned: false,
          isPDF: true,
          pdfPageCount: 2,
        },
      ],
      folders: [],
    });

    // Direct hash match finds existing PDF A without creating a duplicate
    const matchA = await store.findExistingPDFBoardByHash(hashA2, bytesA.byteLength);
    expect(matchA?.id).toBe('board-a');

    // Legacy PDF B is matched by blob content and backfilled with sourcePDFHash
    const matchB = await store.findExistingPDFBoardByHash(hashB, bytesB.byteLength);
    expect(matchB?.id).toBe('board-b-legacy');
    expect(matchB?.sourcePDFHash).toBe(hashB);

    const refreshedBoards = await store.listBoards();
    expect(refreshedBoards.find((b) => b.id === 'board-b-legacy')?.sourcePDFHash).toBe(hashB);

    // Unseen hash returns null
    const noMatch = await store.findExistingPDFBoardByHash('0'.repeat(64), 123);
    expect(noMatch).toBeNull();
  });

  it('round-trips Universal PDF settings through JSON export/import, applies on load, and resets cleanly', () => {
    const store = new DrawingStore(false);
    store.setAppSettings({
      defaultPDFScrollMode: 'twoPage',
      defaultPDFZoomMode: 'fitHeight',
      defaultPDFAppearance: 'smartInvert',
      defaultPDFZoomLocked: true,
      defaultShowPDFSidebar: true,
      showPDFPageShadow: false,
    });

    const exported = store.exportSettingsJson();
    const parsed = JSON.parse(exported);
    expect(parsed.appSettings.defaultPDFScrollMode).toBe('twoPage');
    expect(parsed.appSettings.defaultPDFZoomMode).toBe('fitHeight');
    expect(parsed.appSettings.defaultPDFAppearance).toBe('smartInvert');
    expect(parsed.appSettings.defaultPDFZoomLocked).toBe(true);
    expect(parsed.appSettings.defaultShowPDFSidebar).toBe(true);
    expect(parsed.appSettings.showPDFPageShadow).toBe(false);

    // Importing into a fresh store restores all 6 Universal PDF settings
    const importedStore = new DrawingStore(false);
    importedStore.importSettingsJson(exported);
    const app = importedStore.getSnapshot().appSettings;
    expect(app.defaultPDFScrollMode).toBe('twoPage');
    expect(app.defaultPDFZoomMode).toBe('fitHeight');
    expect(app.defaultPDFAppearance).toBe('smartInvert');
    expect(app.defaultPDFZoomLocked).toBe(true);
    expect(app.defaultShowPDFSidebar).toBe(true);
    expect(app.showPDFPageShadow).toBe(false);

    // Loading a PDF board applies defaultPDFZoomMode & defaultPDFZoomLocked automatically
    importedStore.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: '',
        pageSizes: [{ width: 612, height: 792 }],
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    });
    expect(importedStore.getSnapshot().pdfZoomMode).toBe('fitHeight');
    expect(importedStore.getSnapshot().isPDFZoomLocked).toBe(true);

    // Factory reset restores all 6 PDF defaults
    importedStore.resetAllSettingsToFactory();
    const resetApp = importedStore.getSnapshot().appSettings;
    expect(resetApp.defaultPDFScrollMode).toBe('continuous');
    expect(resetApp.defaultPDFZoomMode).toBe('fitWidth');
    expect(resetApp.defaultPDFAppearance).toBe('original');
    expect(resetApp.defaultPDFZoomLocked).toBe(false);
    expect(resetApp.defaultShowPDFSidebar).toBe(false);
    expect(resetApp.showPDFPageShadow).toBe(true);
  });

  it('picks the page covering the largest visible viewport height in continuous and two-page modes', () => {
    const mixedDoc: PDFCanvasDocument = {
      pdfDataBase64: '',
      pageSizes: [
        { width: 612, height: 2000 }, // y: 0..2000
        { width: 612, height: 300 },  // y: 2024..2324
        { width: 612, height: 800 },  // y: 2348..3148
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };

    // Viewport center at y=1900 is clearly inside tall page 0 (old center-distance would wrongly pick page 1!)
    expect(pdfClosestPageIndex(mixedDoc, 1900)).toBe(0);
    expect(pdfClosestPageIndex(mixedDoc, 1900, { top: 1500, bottom: 2300 })).toBe(0);

    // Viewport spanning mostly page 2 (500pt of page 2 vs 200pt of page 1) picks page 2
    expect(pdfClosestPageIndex(mixedDoc, 2500, { top: 2124, bottom: 2848 })).toBe(2);

    // Two-page mode returns left page index of the most-visible spread row
    const twoPageDoc: PDFCanvasDocument = {
      pdfDataBase64: '',
      pageSizes: [
        { width: 600, height: 800 }, // row 0: 0..800
        { width: 600, height: 800 },
        { width: 600, height: 800 }, // row 1: 824..1624
        { width: 600, height: 800 },
        { width: 600, height: 800 }, // row 2: 1648..2448
      ],
      pageGap: 24,
      scrollMode: 'twoPage',
      appearance: 'original',
    };
    expect(pdfClosestPageIndex(twoPageDoc, 1200, { top: 900, bottom: 1550 })).toBe(2);
    expect(pdfClosestPageIndex(twoPageDoc, 2000, { top: 1680, bottom: 2420 })).toBe(4);
  });

  it('keeps diagnostic logging disabled by default, records only when enabled, round-trips settings, and builds GitHub issue URLs', () => {
    const store = new DrawingStore(false);
    expect(store.getSnapshot().appSettings.enableDiagnosticLogs).toBe(false);

    // Ensure logger is clean and disabled before logging
    diagnosticsLogger.setEnabled(false);
    diagnosticsLogger.clearBufferedLogs();
    diagnosticsLogger.log('error', 'test', 'should be ignored while disabled');
    expect(diagnosticsLogger.getBufferedLineCount()).toBe(0);

    // Enabling via settings starts capturing errors and round-trips through JSON export/import
    store.setAppSettings({ enableDiagnosticLogs: true });
    expect(diagnosticsLogger.isEnabled()).toBe(true);
    store.setError('Sample diagnostic failure');
    expect(diagnosticsLogger.getBufferedLogsText()).toContain('Sample diagnostic failure');

    const exported = store.exportSettingsJson();
    expect(JSON.parse(exported).appSettings.enableDiagnosticLogs).toBe(true);

    const imported = new DrawingStore(false);
    imported.importSettingsJson(exported);
    expect(imported.getSnapshot().appSettings.enableDiagnosticLogs).toBe(true);

    // Factory reset disables diagnostic logging again
    imported.resetAllSettingsToFactory();
    expect(imported.getSnapshot().appSettings.enableDiagnosticLogs).toBe(false);
    expect(diagnosticsLogger.isEnabled()).toBe(false);
    diagnosticsLogger.clearBufferedLogs();

    // GitHub issue report link targets the repo's new-issue page with prefilled template
    const issueUrl = buildGitHubIssueUrl();
    expect(issueUrl.startsWith(`${GITHUB_ISSUES_NEW_URL}?`)).toBe(true);
    const parsedUrl = new URL(issueUrl);
    expect(parsedUrl.searchParams.get('body')).toContain('tissue-box-diagnostics.log');
  });

  it('sorts Finder list view columns (Name, Date Modified, Date Created, Kind, Folder) ascending and descending while keeping pinned items first', () => {
    const boards = [
      { id: 't10', name: 'Tissue 10', created: 100, modified: 500, isPinned: false },
      { id: 't2', name: 'Tissue 2', created: 300, modified: 200, isPinned: false },
      { id: 'pdf1', name: 'Architecture Spec', created: 200, modified: 400, isPinned: false, isPDF: true, pdfPageCount: 12 },
      { id: 'pin', name: 'Zeta Pinned', created: 50, modified: 50, isPinned: true },
    ];
    const folders = new Map<string, string>([
      ['t10', 'Work'],
      ['pdf1', 'Design'],
    ]);

    expect(defaultSortDirection('modified')).toBe('desc');
    expect(defaultSortDirection('created')).toBe('desc');
    expect(defaultSortDirection('name')).toBe('asc');
    expect(defaultSortDirection('kind')).toBe('asc');
    expect(defaultSortDirection('folder')).toBe('asc');
    expect(boardKindLabel(boards[0])).toBe('Board');
    expect(boardKindLabel(boards[2])).toBe('PDF · 12p');

    // Name ascending sorts by folder name first (Design -> Work -> unfiled), then filename within folder
    expect(sortBoardsForLibrary(boards, folders, 'name', 'asc').map((b) => b.id)).toEqual([
      'pin',
      'pdf1',
      't10',
      't2',
    ]);
    // Name descending sorts folders Z->A (Work -> Design -> unfiled), then filename Z->A within folder
    expect(sortBoardsForLibrary(boards, folders, 'name', 'desc').map((b) => b.id)).toEqual([
      'pin',
      't10',
      'pdf1',
      't2',
    ]);
    // Date Modified descending vs ascending
    expect(sortBoardsForLibrary(boards, folders, 'modified', 'desc').map((b) => b.id)).toEqual([
      'pin',
      't10',
      'pdf1',
      't2',
    ]);
    expect(sortBoardsForLibrary(boards, folders, 'modified', 'asc').map((b) => b.id)).toEqual([
      'pin',
      't2',
      'pdf1',
      't10',
    ]);
    // Date Created descending
    expect(sortBoardsForLibrary(boards, folders, 'created', 'desc').map((b) => b.id)).toEqual([
      'pin',
      't2',
      'pdf1',
      't10',
    ]);
    // Kind ascending (Tissues first, then PDFs) vs descending (PDFs first)
    expect(sortBoardsForLibrary(boards, folders, 'kind', 'asc').map((b) => b.id)).toEqual([
      'pin',
      't2',
      't10',
      'pdf1',
    ]);
    expect(sortBoardsForLibrary(boards, folders, 'kind', 'desc').map((b) => b.id)).toEqual([
      'pin',
      'pdf1',
      't2',
      't10',
    ]);
    // Folder ascending (Design -> Work -> unfiled)
    expect(sortBoardsForLibrary(boards, folders, 'folder', 'asc').map((b) => b.id)).toEqual([
      'pin',
      'pdf1',
      't10',
      't2',
    ]);
  });

  it('persists and clamps Finder list view adjustable column widths across sessions/instances', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    // Defaults when storage is empty
    expect(loadFinderColumnWidths(fakeStorage)).toEqual(DEFAULT_FINDER_COLUMN_WIDTHS);

    // Clamping enforces min/max bounds and falls back on non-finite values
    expect(clampFinderColumnWidth('name', 20)).toBe(110);
    expect(clampFinderColumnWidth('name', 2000)).toBe(900);
    expect(clampFinderColumnWidth('modified', Number.NaN)).toBe(DEFAULT_FINDER_COLUMN_WIDTHS.modified);
    expect(clampFinderColumnWidth('kind', 123.6)).toBe(124);

    // Round-trip save & load across simulated sessions/instances
    saveFinderColumnWidths(
      { name: 410, modified: 185, created: 162, kind: 96, folder: 175 },
      fakeStorage
    );
    expect(store.has(FINDER_COLUMN_WIDTHS_STORAGE_KEY)).toBe(true);
    expect(loadFinderColumnWidths(fakeStorage)).toEqual({
      name: 410,
      modified: 185,
      created: 162,
      kind: 96,
      folder: 175,
    });

    // Sanitization handles partial/corrupted JSON safely
    expect(sanitizeFinderColumnWidths({ name: 50, folder: 9999 })).toEqual({
      name: 110,
      modified: DEFAULT_FINDER_COLUMN_WIDTHS.modified,
      created: DEFAULT_FINDER_COLUMN_WIDTHS.created,
      kind: DEFAULT_FINDER_COLUMN_WIDTHS.kind,
      folder: 340,
    });
    store.set(FINDER_COLUMN_WIDTHS_STORAGE_KEY, '{broken json');
    expect(loadFinderColumnWidths(fakeStorage)).toEqual(DEFAULT_FINDER_COLUMN_WIDTHS);
  });

  it('tracks annotated PDF pages, supports multi-step jump history stacks, and auto-collapses PDF sidebar when right page margin reaches zero', () => {
    const doc: PDFCanvasDocument = {
      pdfDataBase64: 'JVBERi0xLjQ=',
      pageSizes: [
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
        { width: 600, height: 800 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
      textMarkups: [
        {
          id: 'm1',
          pageIndex: 2,
          kind: 'highlight',
          rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.05 }],
          color: { r: 1, g: 0.9, b: 0, a: 1 },
          quotedText: 'Important',
          createdAt: 1,
        },
      ],
      stickyNotes: [
        {
          id: 'n1',
          pageIndex: 4,
          x: 0.2,
          y: 0.2,
          style: 'sticky',
          text: 'Check later',
          color: { r: 1, g: 0.85, b: 0.3, a: 1 },
          createdAt: 2,
        },
      ],
      redactions: [
        {
          id: 'r1',
          pageIndex: 2,
          rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.06 },
        },
      ],
    };

    // Put a freehand stroke on page 1 (index 1) and a text label on page 2 (index 2)
    const p1Rect = pdfPageRect(doc, 1);
    const p2Rect = pdfPageRect(doc, 2);
    const annotated = computePDFAnnotatedPages(doc, {
      strokes: [
        {
          id: 's1',
          points: [
            { x: p1Rect.x + 40, y: p1Rect.y + 40 },
            { x: p1Rect.x + 120, y: p1Rect.y + 80 },
          ],
          color: { r: 0, g: 0, b: 0, a: 1 },
          lineWidth: 2,
          isEraser: false,
          presetIndex: 0,
          isCatmullRom: false,
          isSharpie: false,
        },
      ],
      fills: [],
      shapes: [],
      textLabels: [
        {
          id: 't1',
          text: 'Margin note',
          position: { x: p2Rect.x + 50, y: p2Rect.y + 50 },
          fontSize: 16,
          color: { r: 0, g: 0, b: 0, a: 1 },
          presetIndex: 0,
          isBold: false,
          rotation: 0,
        },
      ],
      placedImages: [],
    });

    expect(annotated.map((a) => a.pageIndex)).toEqual([1, 2, 4]);
    expect(annotated[0]).toMatchObject({ pageIndex: 1, drawingCount: 1, totalCount: 1 });
    expect(annotated[1]).toMatchObject({
      pageIndex: 2,
      drawingCount: 1,
      markupCount: 1,
      redactionCount: 1,
      totalCount: 3,
    });
    expect(annotated[2]).toMatchObject({ pageIndex: 4, noteCount: 1, totalCount: 1 });

    // Multi-step back/forward history jumps preserve skipped entries in order
    const store = new DrawingStore();
    store.loadSaveData({ strokes: [], placedImages: [], fills: [], scenes: [], pdfDocument: doc });
    store.consumePendingPDFPageJump();
    store.goToPDFPage(2, undefined, true); // back: [0], current: 2
    store.goToPDFPage(4, undefined, true); // back: [0, 2], current: 4
    store.goToPDFPage(1, undefined, true); // back: [0, 2, 4], current: 1
    expect(store.getSnapshot().pdfBackStack.map((j) => j.pageIndex)).toEqual([0, 2, 4]);

    // Jump straight back to index 0 (page 0), skipping pages 4 and 2 into forward stack
    store.jumpBackPDFHistory(0);
    expect(store.getSnapshot().currentPDFPageIndex).toBe(0);
    expect(store.getSnapshot().pdfBackStack.map((j) => j.pageIndex)).toEqual([]);
    expect(store.getSnapshot().pdfForwardStack.map((j) => j.pageIndex)).toEqual([1, 4, 2]);

    // Jump straight forward to index 0 (page 1), restoring pages 2 and 4 onto back stack
    store.jumpForwardPDFHistory(0);
    expect(store.getSnapshot().currentPDFPageIndex).toBe(1);
    expect(store.getSnapshot().pdfBackStack.map((j) => j.pageIndex)).toEqual([0, 2, 4]);
    expect(store.getSnapshot().pdfForwardStack.map((j) => j.pageIndex)).toEqual([]);

    // Horizontal window shrink sidebar auto-collapse check
    const baseVp = { offsetX: 0, offsetY: 0, scale: 1.0 };
    // Plenty of right margin (page 600px in 760px pane => 80px margin) -> keep sidebar open
    expect(
      shouldAutoCollapsePDFSidebarOnHorizontalShrink({
        doc,
        pageIndex: 0,
        zoomMode: 'free',
        isZoomLocked: false,
        currentViewport: baseVp,
        prevOuterWidth: 1100,
        newOuterWidth: 1008,
        newCanvasSize: { width: 760, height: 900 },
      })
    ).toBe(false);

    // Horizontal shrink leaves zero right margin (page 600px in 600px pane => 0px margin) -> auto-collapse
    expect(
      shouldAutoCollapsePDFSidebarOnHorizontalShrink({
        doc,
        pageIndex: 0,
        zoomMode: 'free',
        isZoomLocked: false,
        currentViewport: baseVp,
        prevOuterWidth: 900,
        newOuterWidth: 848,
        newCanvasSize: { width: 600, height: 900 },
      })
    ).toBe(true);

    // Same outer width (e.g. user manually opened sidebar while zoomed in) -> NEVER auto-collapse
    expect(
      shouldAutoCollapsePDFSidebarOnHorizontalShrink({
        doc,
        pageIndex: 0,
        zoomMode: 'free',
        isZoomLocked: false,
        currentViewport: { offsetX: 0, offsetY: 0, scale: 1.5 },
        prevOuterWidth: 900,
        newOuterWidth: 900,
        newCanvasSize: { width: 652, height: 900 },
      })
    ).toBe(false);
  });

  it('supports horizontal continuous PDF scrolling layout, clamping, annotation re-mapping, and binary .wb codec round-trip', async () => {
    const doc: PDFCanvasDocument = {
      pdfDataBase64: 'JVBERi0xLjQ=',
      pageSizes: [
        { width: 600, height: 800 },
        { width: 500, height: 700 },
        { width: 600, height: 800 },
      ],
      pageGap: 24,
      scrollMode: 'continuousHorizontal',
      appearance: 'original',
    };

    // Pages laid out left-to-right centered vertically on Y=0
    expect(pdfPageRect(doc, 0)).toEqual({ x: 0, y: -400, width: 600, height: 800 });
    expect(pdfPageRect(doc, 1)).toEqual({ x: 624, y: -350, width: 500, height: 700 });
    expect(pdfPageRect(doc, 2)).toEqual({ x: 1148, y: -400, width: 600, height: 800 });
    expect(pdfTotalBounds(doc)).toEqual({ x: 0, y: -400, width: 1748, height: 800 });

    // Horizontal page tracking picks page with largest visible horizontal overlap
    expect(pdfClosestPageIndex(doc, 250, { top: 0, bottom: 600 })).toBe(0);
    expect(pdfClosestPageIndex(doc, 860, { top: 600, bottom: 1150 })).toBe(1);
    expect(pdfClosestPageIndex(doc, 1450, { top: 1120, bottom: 1800 })).toBe(2);

    // Clamping allows horizontal panning across full strip while locking Y with zero vertical wobble in Fit Height
    const fitH = pdfFitHeightViewport(doc, 0, { width: 900, height: 800 });
    const clampedUp = clampPDFViewport(
      doc,
      { offsetX: fitH.offsetX - 200, offsetY: fitH.offsetY + 240, scale: fitH.scale },
      { width: 900, height: 800 },
      0
    );
    const clampedDown = clampPDFViewport(
      doc,
      { offsetX: fitH.offsetX - 200, offsetY: fitH.offsetY - 240, scale: fitH.scale },
      { width: 900, height: 800 },
      0
    );
    expect(clampedUp.offsetY).toBeCloseTo(fitH.offsetY, 4);
    expect(clampedDown.offsetY).toBeCloseTo(fitH.offsetY, 4);
    expect(clampedUp.offsetX).toBeCloseTo(fitH.offsetX - 200, 1);

    // Switching continuous -> continuousHorizontal translates stroke anchored to page 1
    const store = new DrawingStore();
    const vertDoc: PDFCanvasDocument = { ...doc, scrollMode: 'continuous' };
    const p1Vert = pdfPageRect(vertDoc, 1);
    store.loadSaveData({
      strokes: [
        makeStroke([
          { x: p1Vert.x + 50, y: p1Vert.y + 60 },
          { x: p1Vert.x + 150, y: p1Vert.y + 120 },
        ]),
      ],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: vertDoc,
    });
    store.setPDFScrollMode('continuousHorizontal');
    const afterDoc = store.getSnapshot().pdfDocument!;
    expect(afterDoc.scrollMode).toBe('continuousHorizontal');
    const p1Horiz = pdfPageRect(afterDoc, 1);
    const movedStroke = store.getSnapshot().strokes[0];
    expect(movedStroke.points[0].x).toBeCloseTo(p1Horiz.x + 50, 2);
    expect(movedStroke.points[0].y).toBeCloseTo(p1Horiz.y + 60, 2);

    // Binary .wb round-trip preserves continuousHorizontal scroll mode
    const encoded = await encodeWBBinary({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: doc,
    });
    const decoded = await decodeWBBinary(encoded);
    expect(decoded.pdfDocument?.scrollMode).toBe('continuousHorizontal');
  });

  it('groups list view files by collapsible folder and sorts by folder name then filename within each folder', () => {
    const boards = [
      { id: 'w2', name: 'Notes 10', created: 100, modified: 500, isPinned: false },
      { id: 'w1', name: 'Notes 2', created: 200, modified: 300, isPinned: false },
      { id: 'd2', name: 'Wireframe', created: 300, modified: 400, isPinned: false },
      { id: 'd1', name: 'Architecture', created: 400, modified: 200, isPinned: false },
      { id: 'u1', name: 'Scratchpad', created: 50, modified: 600, isPinned: false },
    ];
    const folders = [
      { id: 'f-work', name: 'Work', boardIds: ['w2', 'w1'] },
      { id: 'f-design', name: 'Design', boardIds: ['d2', 'd1'] },
    ];

    const ascGroups = groupBoardsByFolderForListView(boards, folders, 'name', 'asc');
    expect(ascGroups.map((g) => g.name)).toEqual(['Design', 'Work', 'Unfiled']);
    expect(ascGroups[0].boards.map((b) => b.name)).toEqual(['Architecture', 'Wireframe']);
    expect(ascGroups[1].boards.map((b) => b.name)).toEqual(['Notes 2', 'Notes 10']);
    expect(ascGroups[2].boards.map((b) => b.name)).toEqual(['Scratchpad']);

    const descGroups = groupBoardsByFolderForListView(boards, folders, 'name', 'desc');
    expect(descGroups.map((g) => g.name)).toEqual(['Work', 'Design', 'Unfiled']);
    expect(descGroups[0].boards.map((b) => b.name)).toEqual(['Notes 10', 'Notes 2']);
    expect(descGroups[1].boards.map((b) => b.name)).toEqual(['Wireframe', 'Architecture']);
  });

  it('hides green banner on desktop, dismisses per version on web until update arrives, and resolves OS download packages', () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    // Never shown on Linux/Windows desktop app
    expect(shouldShowPrivacyBanner('2.32.0', true, fakeStorage)).toBe(false);

    // Shown on web until dismissed for current version, then reappears on next update
    expect(shouldShowPrivacyBanner('2.32.0', false, fakeStorage)).toBe(true);
    dismissPrivacyBannerForVersion('2.32.0', fakeStorage);
    expect(shouldShowPrivacyBanner('2.32.0', false, fakeStorage)).toBe(false);
    expect(shouldShowPrivacyBanner('2.33.0', false, fakeStorage)).toBe(true);

    // OS detection
    expect(detectUserOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe('macos');
    expect(detectUserOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe('windows');
    expect(detectUserOS('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')).toBe('linux');

    // Direct release package resolution (never redirects to HTML release page)
    const live = buildReleaseDownloadGroups(
      'v2.32.0',
      [
        {
          name: 'TissueBox-2.32.0-macOS-arm64.dmg',
          browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v2.32.0/TissueBox-2.32.0-macOS-arm64.dmg',
          size: 18_500_000,
        },
        {
          name: 'TissueBox-2.32.0-Windows-x64.exe',
          browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v2.32.0/TissueBox-2.32.0-Windows-x64.exe',
          size: 82_000_000,
        },
        {
          name: 'TissueBox-2.32.0-Linux-amd64.deb',
          browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v2.32.0/TissueBox-2.32.0-Linux-amd64.deb',
          size: 74_000_000,
        },
      ],
      true
    );
    expect(live.tagName).toBe('v2.32.0');
    expect(live.groups.map((g) => g.os)).toEqual(['macos', 'windows', 'linux', 'ios']);
    for (const g of live.groups) {
      for (const pkg of g.packages) {
        expect(pkg.downloadUrl).toContain('/releases/download/v2.32.0/');
        expect(pkg.downloadUrl).not.toContain('/releases/latest');
      }
    }
    const macDmg = live.groups[0].packages[0];
    expect(macDmg.sizeBytes).toBe(18_500_000);
  });

  it('supports Finder-like list multi-select via click, Cmd/Ctrl+click, Shift+click, Shift+Up/Down, Select All, and prune', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    let sel = emptyFinderSelection();

    // Single click selects one row
    sel = clickFinderItem(sel, 'b', ids, { toggleModifier: false, rangeModifier: false });
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['b']);
    expect(sel.anchorId).toBe('b');
    expect(sel.cursorId).toBe('b');

    // Cmd/Ctrl+Click adds non-contiguous row
    sel = clickFinderItem(sel, 'd', ids, { toggleModifier: true, rangeModifier: false });
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['b', 'd']);

    // Cmd/Ctrl+Click removes already-selected row
    sel = clickFinderItem(sel, 'b', ids, { toggleModifier: true, rangeModifier: false });
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['d']);

    // Shift+Click selects contiguous range
    sel = clickFinderItem(sel, 'b', ids, { toggleModifier: false, rangeModifier: false });
    sel = clickFinderItem(sel, 'e', ids, { toggleModifier: false, rangeModifier: true });
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['b', 'c', 'd', 'e']);

    // Shift+ArrowUp shrinks range from cursor toward anchor
    sel = moveFinderSelection(sel, -1, true, ids);
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['b', 'c', 'd']);
    expect(sel.cursorId).toBe('d');

    // Plain ArrowDown collapses to single row
    sel = moveFinderSelection(sel, 1, false, ids);
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['e']);

    // Plain ArrowUp moves up one row, then Shift+ArrowUp extends upward
    sel = moveFinderSelection(sel, -1, false, ids);
    sel = moveFinderSelection(sel, -1, true, ids);
    sel = moveFinderSelection(sel, -1, true, ids);
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['b', 'c', 'd']);

    // Select All and prune removed rows
    sel = selectAllFinderItems(ids);
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(ids);
    sel = pruneFinderSelection(sel, new Set(['a', 'c', 'e']));
    expect(orderedSelectedFinderIds(sel, ids)).toEqual(['a', 'c', 'e']);
  });

  it('computes pinned 10:30 color sectors, infinite-radius flick hit-testing, and symmetric clamping for RadialPalette', () => {
    // 1. Pinned color slot stays at 10:30 (-3pi/4) regardless of sub-ring item count (6, 7, 8, 9)
    for (const count of [6, 7, 8, 9]) {
      const sectors = computeRadialSectors(count, true);
      expect(sectors).toHaveLength(count);
      const colorSec = sectors[count - 1];
      expect(colorSec.midAngle).toBeCloseTo(RADIAL_COLOR_SLOT_ANGLE, 5);
      // Verify hit-test at 10:30 far outside the ring (marking-menu infinite outer radius)
      const farX = Math.cos(RADIAL_COLOR_SLOT_ANGLE) * 260;
      const farY = Math.sin(RADIAL_COLOR_SLOT_ANGLE) * 260;
      expect(hitTestRadialSector(farX, farY, sectors)).toBe(count - 1);
    }

    // 2. Center dead-zone returns -1 so short right-click release stays open in tap mode
    const toolSectors = computeRadialSectors(8, true);
    expect(hitTestRadialSector(0, 0, toolSectors)).toBe(-1);
    expect(hitTestRadialSector(RADIAL_FLICK_DEADZONE - 5, 0, toolSectors)).toBe(-1);

    // 3. Top slot (12:00 / -pi/2) hits index 0 (Pen)
    expect(hitTestRadialSector(0, -90, toolSectors)).toBe(0);

    // 4. Symmetric orbital clamping keeps the 292x292 shell inside viewport
    const clamped = clampRadialCenter({ x: 10, y: 12 }, { width: 1000, height: 700 });
    expect(clamped.x).toBeGreaterThanOrEqual(RADIAL_SHELL_SIZE / 2 + 14);
    expect(clamped.y).toBeGreaterThanOrEqual(RADIAL_SHELL_SIZE / 2 + 14);

    // 5. Ring tool order mirrors visible pinnedToolbarItems (7-item default without Lasso/Select)
    const store = new DrawingStore(false);
    expect(resolveRadialToolbarItems(store.getSnapshot().pinnedToolbarItems, false)).toEqual([
      'pen',
      'sharpie',
      'highlighter',
      'fill',
      'eraser',
      'pointer',
      'scenes',
    ]);
    // Excludes scenes in PDF mode and respects custom toolbar ordering & hidden items
    expect(resolveRadialToolbarItems(['eraser', 'pen', 'undo', 'scenes', 'pointer'], true)).toEqual([
      'eraser',
      'pen',
      'pointer',
    ]);

    // 6. 9th custom color preset slot exists and is selectable via index 8 (shortcut 9)
    expect(store.penPresets).toHaveLength(9);
    store.updatePenPresetColor(8, { r: 0.2, g: 0.8, b: 0.4, a: 1 });
    store.selectPenPreset(8);
    expect(store.getSnapshot().penPresetIndex).toBe(8);
    expect(store.activePenColor.g).toBeCloseTo(0.8, 3);
  });

  it('fills full shape interiors cleanly without diagonal cutoffs on flood-fill, fill-swipe, or smooth polygon preview', () => {
    const black = { r: 0, g: 0, b: 0, a: 1 };
    const fillColor = { r: 0.2, g: 0.5, b: 0.9, a: 1 };
    const rotateAround = (pt: Point, center: Point, rad: number): Point => {
      const dx = pt.x - center.x;
      const dy = pt.y - center.y;
      return {
        x: center.x + dx * Math.cos(rad) - dy * Math.sin(rad),
        y: center.y + dx * Math.sin(rad) + dy * Math.cos(rad),
      };
    };

    // 1. All closed shape kinds (including rotated shapes) flood-fill every interior quadrant
    const cases: Array<{ kind: CanvasShape['kind']; seed: Point; samples: Point[] }> = [
      {
        kind: 'rectangle',
        seed: { x: 200, y: 200 },
        samples: [
          { x: 120, y: 120 },
          { x: 280, y: 120 },
          { x: 280, y: 280 },
          { x: 120, y: 280 },
        ],
      },
      {
        kind: 'ellipse',
        seed: { x: 200, y: 200 },
        samples: [
          { x: 150, y: 150 },
          { x: 250, y: 150 },
          { x: 250, y: 250 },
          { x: 150, y: 250 },
        ],
      },
      {
        kind: 'triangle',
        seed: { x: 200, y: 220 },
        samples: [
          { x: 200, y: 145 },
          { x: 140, y: 280 },
          { x: 260, y: 280 },
        ],
      },
      {
        kind: 'diamond',
        seed: { x: 200, y: 200 },
        samples: [
          { x: 200, y: 130 },
          { x: 270, y: 200 },
          { x: 200, y: 270 },
          { x: 130, y: 200 },
        ],
      },
    ];

    for (const c of cases) {
      const sh: CanvasShape = {
        id: `sh-${c.kind}`,
        kind: c.kind,
        start: { x: 100, y: 100 },
        end: { x: 300, y: 300 },
        color: black,
        presetIndex: 0,
        lineWidth: 3,
        isFilled: false,
        rotation: 0.35,
      };
      const contours = computeFillContours(c.seed, [], 2.5, [sh]);
      expect(contours).not.toBeNull();
      const fill: FillShape = {
        id: `f-${c.kind}`,
        contours: contours!,
        color: fillColor,
        opacity: 1,
        presetIndex: 0,
      };
      for (const sample of c.samples) {
        const rotatedSample = rotateAround(sample, { x: 200, y: 200 }, 0.35);
        expect(fillContainsPoint(fill, rotatedSample)).toBe(true);
      }
    }

    // 2. DrawingStore.endFillDraw: slight pointer drift (~9px) or diagonal open swipe inside an enclosed shape
    // must flood-fill the entire shape rather than creating a diagonal wedge + outline.
    const store = new DrawingStore(false);
    store.selectTool('shape');
    store.setShapeKind('rectangle');
    store.setShapeSettings({ isFilled: false });
    store.beginShape({ x: 100, y: 100 });
    store.updateShape({ x: 300, y: 300 });
    store.endShape();
    expect(store.getSnapshot().shapes).toHaveLength(1);

    // Slight click-drag (~9px) inside rectangle
    store.selectTool('fill');
    store.beginFillDraw({ x: 150, y: 150 });
    store.addFillDrawPoint({ x: 155, y: 154 });
    store.addFillDrawPoint({ x: 158, y: 156 });
    expect(store.endFillDraw(1)).toBe(true);
    expect(store.getSnapshot().fills).toHaveLength(1);
    expect(store.getSnapshot().strokes).toHaveLength(0);
    expect(fillContainsPoint(store.getSnapshot().fills[0], { x: 270, y: 270 })).toBe(true);
    expect(fillContainsPoint(store.getSnapshot().fills[0], { x: 130, y: 270 })).toBe(true);

    // Diagonal open swipe across rectangle interior
    store.undo();
    expect(store.getSnapshot().fills).toHaveLength(0);
    store.beginFillDraw({ x: 140, y: 140 });
    store.addFillDrawPoint({ x: 200, y: 200 });
    store.addFillDrawPoint({ x: 260, y: 260 });
    expect(store.endFillDraw(1)).toBe(true);
    expect(store.getSnapshot().fills).toHaveLength(1);
    expect(store.getSnapshot().strokes).toHaveLength(0);
    expect(fillContainsPoint(store.getSnapshot().fills[0], { x: 270, y: 130 })).toBe(true);
    expect(fillContainsPoint(store.getSnapshot().fills[0], { x: 130, y: 270 })).toBe(true);

    // Intentional 2D polygon on open canvas still draws a fill + outline
    store.undo();
    store.beginFillDraw({ x: 500, y: 100 });
    store.addFillDrawPoint({ x: 620, y: 100 });
    store.addFillDrawPoint({ x: 620, y: 220 });
    expect(store.endFillDraw(1)).toBe(true);
    expect(store.getSnapshot().fills).toHaveLength(1);
    expect(store.getSnapshot().strokes).toHaveLength(1);

    // 3. drawSmoothPolygon(ctx, pts, true) must visit every vertex/corner symmetrically
    // instead of stopping at mid(last-1, last) and closing diagonally to pts[0].
    const ops: Array<{ op: string; args: number[] }> = [];
    const mockCtx = {
      beginPath: () => ops.push({ op: 'begin', args: [] }),
      moveTo: (x: number, y: number) => ops.push({ op: 'M', args: [x, y] }),
      lineTo: (x: number, y: number) => ops.push({ op: 'L', args: [x, y] }),
      quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
        ops.push({ op: 'Q', args: [cx, cy, x, y] }),
      closePath: () => ops.push({ op: 'Z', args: [] }),
    } as unknown as CanvasRenderingContext2D;

    const tri: Point[] = [
      { x: 100, y: 0 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ];
    drawSmoothPolygon(mockCtx, tri, true);
    const quadControls = ops.filter((o) => o.op === 'Q').map((o) => ({ x: o.args[0], y: o.args[1] }));
    // Every triangle vertex (including the last vertex {0, 200}) must be used as a curve control point.
    expect(quadControls).toEqual([
      { x: 200, y: 200 },
      { x: 0, y: 200 },
      { x: 100, y: 0 },
    ]);

    ops.length = 0;
    drawSmoothPolygon(mockCtx, tri, false);
    const lastOp = ops[ops.length - 1];
    expect(lastOp).toEqual({ op: 'L', args: [0, 200] });
  });

  it('preserves groupId across binary .wb round-trip, sanitizes malicious HTML/links, and resolves multi-release downloads', async () => {
    const { isSafeLinkHref, sanitizeHtml } = await import('../engine/markdownDocument');
    const { buildReleaseDownloadGroupsFromReleases } = await import('../utils/appDownloads');

    // 1. TBWB v2 groupId round-trip on Stroke, FillShape, and CanvasShape
    const gid = 'GRP-AUDIT-3-0-0';
    const encoded = await encodeWBBinary({
      strokes: [
        {
          id: 'st-grp-1',
          points: [
            { x: 10, y: 10 },
            { x: 50, y: 50 },
          ],
          color: { r: 0, g: 0, b: 0, a: 1 },
          lineWidth: 2,
          isEraser: false,
          presetIndex: 0,
          isCatmullRom: false,
          isSharpie: false,
          groupId: gid,
        },
      ],
      placedImages: [],
      fills: [
        {
          id: 'fl-grp-1',
          contours: [
            [
              { x: 10, y: 10 },
              { x: 50, y: 10 },
              { x: 50, y: 50 },
            ],
          ],
          color: { r: 1, g: 0, b: 0, a: 1 },
          opacity: 0.8,
          presetIndex: 0,
          groupId: gid,
        },
      ],
      scenes: [],
      shapes: [
        {
          id: 'sh-grp-1',
          kind: 'rectangle',
          start: { x: 10, y: 10 },
          end: { x: 50, y: 50 },
          color: { r: 0, g: 0, b: 1, a: 1 },
          presetIndex: 0,
          lineWidth: 2,
          isFilled: false,
          rotation: 0,
          groupId: gid,
        },
      ],
      textLabels: [],
    });
    const decoded = await decodeWBBinary(encoded);
    expect(decoded.strokes[0].groupId).toBe(gid);
    expect(decoded.fills[0].groupId).toBe(gid);
    expect(decoded.shapes?.[0].groupId).toBe(gid);

    // 2. HTML sanitizer & URL protocol allowlist block XSS/smuggled schemes
    const dirty = sanitizeHtml(
      '<p>Hello <img/onerror=alert(1) src=x><svg onload=alert(1)></svg><a href="javascript:alert(1)">bad</a></p>'
    );
    expect(dirty.toLowerCase()).not.toContain('onerror');
    expect(dirty.toLowerCase()).not.toContain('onload');
    expect(dirty.toLowerCase()).not.toContain('javascript:');
    expect(dirty).toContain('Hello');

    expect(isSafeLinkHref('https://example.com')).toBe(true);
    expect(isSafeLinkHref('mailto:test@example.com')).toBe(true);
    expect(isSafeLinkHref('#section-1')).toBe(true);
    expect(isSafeLinkHref('//evil.tld')).toBe(false);
    expect(isSafeLinkHref('javascript:alert(1)')).toBe(false);
    expect(isSafeLinkHref('smb://server/share')).toBe(false);

    // 3. Multi-release download resolution falls back to newest release carrying each platform
    const multi = buildReleaseDownloadGroupsFromReleases(
      [
        {
          tag_name: 'v3.1.0',
          assets: [
            {
              name: 'Whiteboard-3.1.0-macOS-arm64.dmg',
              browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v3.1.0/Whiteboard-3.1.0-macOS-arm64.dmg',
            },
          ],
        },
        {
          tag_name: 'v3.0.0',
          assets: [
            {
              name: 'Whiteboard-3.0.0-Windows-x64.exe',
              browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v3.0.0/Whiteboard-3.0.0-Windows-x64.exe',
            },
            {
              name: 'Whiteboard-3.0.0-Linux-amd64.deb',
              browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v3.0.0/Whiteboard-3.0.0-Linux-amd64.deb',
            },
            {
              name: 'Whiteboard-3.0.0-iOS-arm64.ipa',
              browser_download_url: 'https://github.com/pyjamacafe/Tissue-Box/releases/download/v3.0.0/Whiteboard-3.0.0-iOS-arm64.ipa',
            },
          ],
        },
      ],
      '3.1.0',
      true
    );
    const macPkg = multi.groups.find((g) => g.os === 'macos')?.packages[0];
    const winPkg = multi.groups.find((g) => g.os === 'windows')?.packages[0];
    const iosPkg = multi.groups.find((g) => g.os === 'ios')?.packages[0];
    expect(macPkg?.releaseTag).toBe('v3.1.0');
    expect(winPkg?.releaseTag).toBe('v3.0.0');
    expect(iosPkg?.releaseTag).toBe('v3.0.0');
  });
});
