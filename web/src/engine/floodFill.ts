import type { CanvasShape, FillShape, Point, Rect, Stroke } from '../types/model';
import {
  ensureTissueCoreSync,
  wasm_compute_fill_contours,
  wasm_subtract_fill_contours,
} from '../wasm/tissueCore';
import {
  connectorSampledPoints,
  fillBoundingBox,
  isLineLikeShape,
  rectContainsPoint,
  rectInset,
  rectsIntersect,
  rectUnion,
  rotatePoint,
  shapeCenter,
  shapeRect,
  shapeRotatedBoundingBox,
  smoothCatmullRom,
  SpatialHashGrid,
  strokeBounds,
} from './geometry';

function unpackContours(flat: Float64Array, startIdx = 0): Point[][] | null {
  if (flat.length <= startIdx) return null;
  const contourCount = flat[startIdx] | 0;
  if (contourCount <= 0) return null;
  let pos = startIdx + 1;
  const contours: Point[][] = [];
  for (let c = 0; c < contourCount && pos < flat.length; c++) {
    const ptCount = flat[pos++] | 0;
    const pts: Point[] = [];
    for (let i = 0; i < ptCount && pos + 1 < flat.length; i++) {
      pts.push({ x: flat[pos++], y: flat[pos++] });
    }
    if (pts.length >= 3) contours.push(pts);
  }
  return contours.length === 0 ? null : contours;
}

/**
 * Fast local-region scanline flood fill with contour vectorization,
 * backed by the shared Rust `tissue-core` WASM engine.
 */
export function computeFillContours(
  tapPoint: Point,
  strokes: Stroke[],
  gapTolerance = 2.5,
  shapes: CanvasShape[] = [],
  clipRect?: Rect,
  spatialGrid?: SpatialHashGrid
): Point[][] | null {
  if (clipRect && !rectContainsPoint(clipRect, tapPoint)) return null;
  if (strokes.length === 0 && shapes.length === 0) return null;

  ensureTissueCoreSync();

  const initialRadius = 600;
  let searchRect: Rect = {
    x: tapPoint.x - initialRadius,
    y: tapPoint.y - initialRadius,
    width: initialRadius * 2,
    height: initialRadius * 2,
  };
  if (clipRect) {
    const x0 = Math.max(searchRect.x, clipRect.x);
    const y0 = Math.max(searchRect.y, clipRect.y);
    const x1 = Math.min(searchRect.x + searchRect.width, clipRect.x + clipRect.width);
    const y1 = Math.min(searchRect.y + searchRect.height, clipRect.y + clipRect.height);
    if (x1 <= x0 || y1 <= y0) return null;
    searchRect = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  if (spatialGrid && strokes.length > 0) {
    spatialGrid.sync(strokes);
  }

  const shapeBoxes: Rect[] = new Array(shapes.length);
  for (let i = 0; i < shapes.length; i++) {
    shapeBoxes[i] = shapeRotatedBoundingBox(shapes[i]);
  }

  const collectLocalBarriers = (rect: Rect) => {
    const localStrokes: Stroke[] = [];
    const localShapes: CanvasShape[] = [];
    let unionBounds: Rect | null = null;

    if (spatialGrid && strokes.length > 0) {
      const candidateIndices = spatialGrid.queryIndices(rect);
      for (let i = 0; i < candidateIndices.length; i++) {
        const idx = candidateIndices[i];
        const s = strokes[idx];
        if (!s || s.isEraser || s.points.length < 2) continue;
        const b = spatialGrid.getBounds(idx) ?? strokeBounds(s);
        if (b && rectsIntersect(b, rect)) {
          localStrokes.push(s);
          unionBounds = unionBounds ? rectUnion(unionBounds, b) : b;
        }
      }
    } else {
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        if (s.isEraser || s.points.length < 2) continue;
        const b = strokeBounds(s);
        if (b && rectsIntersect(b, rect)) {
          localStrokes.push(s);
          unionBounds = unionBounds ? rectUnion(unionBounds, b) : b;
        }
      }
    }

    for (let i = 0; i < shapes.length; i++) {
      const b = shapeBoxes[i];
      if (rectsIntersect(b, rect)) {
        localShapes.push(shapes[i]);
        unionBounds = unionBounds ? rectUnion(unionBounds, b) : b;
      }
    }

    return { localStrokes, localShapes, unionBounds };
  };

  let { localStrokes, localShapes, unionBounds } = collectLocalBarriers(searchRect);
  if ((localStrokes.length === 0 && localShapes.length === 0) || !unionBounds) return null;

  if (
    unionBounds.x < searchRect.x ||
    unionBounds.y < searchRect.y ||
    unionBounds.x + unionBounds.width > searchRect.x + searchRect.width ||
    unionBounds.y + unionBounds.height > searchRect.y + searchRect.height
  ) {
    searchRect = rectInset(unionBounds, -20, -20);
    ({ localStrokes, localShapes, unionBounds } = collectLocalBarriers(searchRect));
  }

  if (!unionBounds || !rectContainsPoint(unionBounds, tapPoint)) return null;

  const margin = Math.max(12, gapTolerance * 2 + 6);
  let region = rectInset(unionBounds, -margin, -margin);
  if (clipRect) {
    const x0 = Math.max(region.x, clipRect.x);
    const y0 = Math.max(region.y, clipRect.y);
    const x1 = Math.min(region.x + region.width, clipRect.x + clipRect.width);
    const y1 = Math.min(region.y + region.height, clipRect.y + clipRect.height);
    region = { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
  }
  if (region.width <= 2 || region.height <= 2) return null;

  const polyFlatPts: number[] = [];
  const polyCounts: number[] = [];
  const polyWidths: number[] = [];
  const polyModes: number[] = [];
  const ellipsesFlat: number[] = [];

  for (const s of localStrokes) {
    if (s.points.length >= 3 && s.isCatmullRom) {
      const smoothed = getCachedSmoothedCatmullRom(s.points);
      if (smoothed.length >= 4) {
        polyModes.push(4);
        polyWidths.push(s.lineWidth);
        polyCounts.push(smoothed.length);
        for (const p of smoothed) {
          polyFlatPts.push(p.x, p.y);
        }
        continue;
      }
    }
    const mode = s.points.length >= 3 ? 3 : 0;
    polyModes.push(mode);
    polyWidths.push(s.lineWidth);
    polyCounts.push(s.points.length);
    for (const p of s.points) {
      polyFlatPts.push(p.x, p.y);
    }
  }

  for (const sh of localShapes) {
    if (isLineLikeShape(sh.kind)) {
      const pts = connectorSampledPoints(sh);
      if (pts.length >= 2) {
        polyModes.push(0);
        polyWidths.push(sh.lineWidth);
        polyCounts.push(pts.length);
        for (const p of pts) polyFlatPts.push(p.x, p.y);
      }
      continue;
    }

    const r = shapeRect(sh);
    if (sh.kind === 'ellipse') {
      ellipsesFlat.push(
        r.x + r.width * 0.5,
        r.y + r.height * 0.5,
        r.width * 0.5,
        r.height * 0.5,
        sh.rotation || 0,
        sh.lineWidth
      );
      continue;
    }

    const midX = r.x + r.width / 2;
    const midY = r.y + r.height / 2;
    let pts: Point[];
    if (sh.kind === 'rectangle') {
      pts = [
        { x: r.x, y: r.y },
        { x: r.x + r.width, y: r.y },
        { x: r.x + r.width, y: r.y + r.height },
        { x: r.x, y: r.y + r.height },
      ];
    } else if (sh.kind === 'triangle') {
      pts = [
        { x: midX, y: r.y },
        { x: r.x + r.width, y: r.y + r.height },
        { x: r.x, y: r.y + r.height },
      ];
    } else {
      pts = [
        { x: midX, y: r.y },
        { x: r.x + r.width, y: midY },
        { x: midX, y: r.y + r.height },
        { x: r.x, y: midY },
      ];
    }
    if (sh.rotation) {
      const c = shapeCenter(sh);
      pts = pts.map((p) => rotatePoint(p, c, sh.rotation!));
    }
    polyModes.push(1);
    polyWidths.push(sh.lineWidth);
    polyCounts.push(pts.length);
    for (const p of pts) polyFlatPts.push(p.x, p.y);
  }

  const clipXywh = clipRect
    ? new Float64Array([clipRect.x, clipRect.y, clipRect.width, clipRect.height])
    : new Float64Array(0);

  const flatOut = wasm_compute_fill_contours(
    tapPoint.x,
    tapPoint.y,
    region.x,
    region.y,
    region.width,
    region.height,
    gapTolerance,
    clipXywh,
    new Float64Array(polyFlatPts),
    new Uint32Array(polyCounts),
    new Float64Array(polyWidths),
    new Uint8Array(polyModes),
    new Float64Array(ellipsesFlat)
  );
  return unpackContours(flatOut, 0);
}

/**
 * Subtracts `cut` from `existing` (`existing \ cut`) via Rust `tissue-core` WASM.
 * Returns `null` when `existing` is completely covered by `cut`.
 */
export function subtractFillContours(existing: FillShape, cut: FillShape): Point[][] | null {
  const oldBox = fillBoundingBox(existing);
  const cutBox = fillBoundingBox(cut);
  if (!oldBox || !cutBox || !rectsIntersect(oldBox, cutBox)) {
    return existing.contours;
  }

  ensureTissueCoreSync();

  const existingFlatPts: number[] = [];
  const existingCounts: number[] = [];
  for (const loop of existing.contours) {
    existingCounts.push(loop.length);
    for (const p of loop) existingFlatPts.push(p.x, p.y);
  }

  const cutFlatPts: number[] = [];
  const cutCounts: number[] = [];
  for (const loop of cut.contours) {
    cutCounts.push(loop.length);
    for (const p of loop) cutFlatPts.push(p.x, p.y);
  }

  const out = wasm_subtract_fill_contours(
    new Float64Array(existingFlatPts),
    new Uint32Array(existingCounts),
    new Float64Array(cutFlatPts),
    new Uint32Array(cutCounts)
  );
  if (out.length === 0) return existing.contours;
  const status = out[0] | 0;
  if (status === 0) return existing.contours;
  if (status === 1) return null;
  return unpackContours(out, 1);
}

const smoothedCatmullRomCache = new WeakMap<Point[], { len: number; smoothed: Point[] }>();
const strokePath2DCache = new WeakMap<
  Point[],
  { len: number; isCatmullRom: boolean; path: Path2D }
>();

function getCachedSmoothedCatmullRom(pts: Point[]): Point[] {
  const cached = smoothedCatmullRomCache.get(pts);
  if (cached && cached.len === pts.length) {
    return cached.smoothed;
  }
  const smoothed = smoothCatmullRom(pts);
  smoothedCatmullRomCache.set(pts, { len: pts.length, smoothed });
  return smoothed;
}

type PathTraceTarget = Pick<
  CanvasRenderingContext2D,
  'moveTo' | 'lineTo' | 'bezierCurveTo' | 'quadraticCurveTo'
>;

function traceStrokeToTarget(target: PathTraceTarget, stroke: Stroke): void {
  const pts = stroke.points;
  if (pts.length < 2) return;

  if (stroke.isCatmullRom) {
    const smoothed = getCachedSmoothedCatmullRom(pts);
    if (smoothed.length >= 4) {
      target.moveTo(smoothed[0].x, smoothed[0].y);
      let i = 1;
      while (i + 2 < smoothed.length) {
        target.bezierCurveTo(
          smoothed[i].x,
          smoothed[i].y,
          smoothed[i + 1].x,
          smoothed[i + 1].y,
          smoothed[i + 2].x,
          smoothed[i + 2].y
        );
        i += 3;
      }
      while (i < smoothed.length) {
        target.lineTo(smoothed[i].x, smoothed[i].y);
        i += 1;
      }
      return;
    }
  }

  target.moveTo(pts[0].x, pts[0].y);
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const pt = pts[i];
    const midX = (prev.x + pt.x) * 0.5;
    const midY = (prev.y + pt.y) * 0.5;
    target.quadraticCurveTo(prev.x, prev.y, midX, midY);
    prev = pt;
  }
  const last = pts[pts.length - 1];
  target.lineTo(last.x, last.y);
}

/**
 * Returns a cached `Path2D` for committed strokes (or null in headless/Node environments
 * where `Path2D` is unavailable, or for strokes with fewer than 2 points).
 * Automatically invalidates if `stroke.points.length` grows during live drawing.
 */
export function getCachedStrokePath2D(stroke: Stroke): Path2D | null {
  if (typeof Path2D === 'undefined') return null;
  const pts = stroke.points;
  if (pts.length < 2) return null;
  const isCatmullRom = Boolean(stroke.isCatmullRom);
  const cached = strokePath2DCache.get(pts);
  if (cached && cached.len === pts.length && cached.isCatmullRom === isCatmullRom) {
    return cached.path;
  }
  const path = new Path2D();
  traceStrokeToTarget(path, stroke);
  strokePath2DCache.set(pts, { len: pts.length, isCatmullRom, path });
  return path;
}

export function traceStrokeToContext(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  traceStrokeToTarget(ctx, stroke);
}
