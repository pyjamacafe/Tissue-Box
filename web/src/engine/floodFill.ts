import type { CanvasShape, FillShape, Point, Rect, Stroke } from '../types/model';
import {
  fillBoundingBox,
  isLineLikeShape,
  pointSegmentDistanceSquared,
  rectContainsPoint,
  rectInset,
  rectsIntersect,
  rectUnion,
  rotatePoint,
  shapeCenter,
  shapeRect,
  shapeRotatedBoundingBox,
  simplifyRDP,
  smoothCatmullRom,
  SpatialHashGrid,
  strokeBounds,
} from './geometry';

const MAX_GRID_DIMENSION = 1024;

/**
 * Fast local-region scanline flood fill with contour vectorization
 * (1:1 port of FloodFillEngine.swift).
 * - Rasterizes only nearby strokes into a bounded 1-byte-per-pixel mask.
 * - Aborts cleanly if fill reaches outer margin (zero bleeding on open shapes).
 * - Separable dilation expands slightly under stroke centerline (zero anti-alias halo).
 * - Traces closed outer + hole contours, smooths with distance-capped Chaikin, simplifies via RDP.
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

  // Precompute shape bounding boxes once so expansion pass never re-samples curved connectors/labels
  const shapeBoxes: Rect[] = new Array(shapes.length);
  for (let i = 0; i < shapes.length; i++) {
    shapeBoxes[i] = shapeRotatedBoundingBox(shapes[i]);
  }

  const collectLocalBarriers = (rect: Rect): {
    localStrokes: Stroke[];
    localShapes: CanvasShape[];
    unionBounds: Rect | null;
  } => {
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

  // Pull in neighbors once more if any extended outside initial searchRect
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

  const maxDim = Math.max(region.width, region.height);
  const gridScale = Math.min(2.0, MAX_GRID_DIMENSION / maxDim);
  const w = Math.ceil(region.width * gridScale);
  const h = Math.ceil(region.height * gridScale);
  if (w < 4 || h < 4) return null;

  // 1. Rasterize barrier strokes and shapes into a 1-byte-per-pixel mask
  const barrier = rasterizeBarriers(localStrokes, localShapes, region, gridScale, w, h, gapTolerance);
  if (!barrier) return null;

  // 2. Locate open seed pixel (nudging slightly if tap landed directly on a stroke)
  const rawSeedX = Math.round((tapPoint.x - region.x) * gridScale);
  const rawSeedY = Math.round((tapPoint.y - region.y) * gridScale);
  const seed = findOpenSeed(rawSeedX, rawSeedY, barrier, w, h);
  if (!seed) return null;

  // 3. Scanline flood fill with bleed guard (flat typed-array stack, zero per-span allocations)
  const filled = new Uint8Array(w * h);
  let minFX = seed[0];
  let maxFX = seed[0];
  let minFY = seed[1];
  let maxFY = seed[1];

  let stackCap = Math.max(256, Math.min(w * h, 4096));
  let stackX = new Int32Array(stackCap);
  let stackY = new Int32Array(stackCap);
  let sp = 1;
  stackX[0] = seed[0];
  stackY[0] = seed[1];

  const pushSeed = (px: number, py: number) => {
    if (sp >= stackCap) {
      stackCap *= 2;
      const nextX = new Int32Array(stackCap);
      const nextY = new Int32Array(stackCap);
      nextX.set(stackX);
      nextY.set(stackY);
      stackX = nextX;
      stackY = nextY;
    }
    stackX[sp] = px;
    stackY[sp] = py;
    sp += 1;
  };

  while (sp > 0) {
    sp -= 1;
    const sx = stackX[sp];
    const sy = stackY[sp];
    const rowOffset = sy * w;
    if (filled[rowOffset + sx] !== 0 || barrier[rowOffset + sx] >= 64) continue;

    let lx = sx;
    while (lx > 0 && filled[rowOffset + lx - 1] === 0 && barrier[rowOffset + lx - 1] < 64) {
      lx -= 1;
    }
    let rx = sx;
    while (rx < w - 1 && filled[rowOffset + rx + 1] === 0 && barrier[rowOffset + rx + 1] < 64) {
      rx += 1;
    }

    // Bleed check: touching edge of raster region means shape is open -> abort
    if (lx === 0 || rx === w - 1 || sy === 0 || sy === h - 1) {
      return null;
    }

    filled.fill(1, rowOffset + lx, rowOffset + rx + 1);
    if (lx < minFX) minFX = lx;
    if (rx > maxFX) maxFX = rx;
    if (sy < minFY) minFY = sy;
    if (sy > maxFY) maxFY = sy;

    // Scan above (sy - 1) and below (sy + 1)
    const upRow = (sy - 1) * w;
    let inSpanUp = false;
    for (let x = lx; x <= rx; x++) {
      const idx = upRow + x;
      if (filled[idx] === 0 && barrier[idx] < 64) {
        if (!inSpanUp) {
          pushSeed(x, sy - 1);
          inSpanUp = true;
        }
      } else {
        inSpanUp = false;
      }
    }

    const downRow = (sy + 1) * w;
    let inSpanDown = false;
    for (let x = lx; x <= rx; x++) {
      const idx = downRow + x;
      if (filled[idx] === 0 && barrier[idx] < 64) {
        if (!inSpanDown) {
          pushSeed(x, sy + 1);
          inSpanDown = true;
        }
      } else {
        inSpanDown = false;
      }
    }
  }

  // 4. Expand filled mask slightly under stroke centerline so there is zero halo
  const expandRadius = Math.min(Math.max(Math.ceil((gapTolerance + 1.0) * gridScale), 1), 24);
  const cropMinX = Math.max(0, minFX - expandRadius - 1);
  const cropMaxX = Math.min(w - 1, maxFX + expandRadius + 1);
  const cropMinY = Math.max(0, minFY - expandRadius - 1);
  const cropMaxY = Math.min(h - 1, maxFY + expandRadius + 1);
  const cw = cropMaxX - cropMinX + 1;
  const ch = cropMaxY - cropMinY + 1;
  if (cw < 3 || ch < 3) return null;

  const pw = cw + 2;
  const ph = ch + 2;
  let mask: Uint8Array = new Uint8Array(pw * ph);
  for (let y = 0; y < ch; y++) {
    const srcRow = (cropMinY + y) * w + cropMinX;
    const dstRow = (y + 1) * pw + 1;
    for (let x = 0; x < cw; x++) {
      mask[dstRow + x] = filled[srcRow + x];
    }
  }

  if (expandRadius > 0) {
    mask = dilateSeparable(mask, pw, ph, expandRadius);
  }

  // 5. Trace closed vector contours (outer boundary + interior holes) directly into canvas space
  const originX = region.x + (cropMinX - 1) / gridScale;
  const originY = region.y + (cropMinY - 1) / gridScale;
  const invScale = 1.0 / gridScale;
  const rawLoops = traceContoursToPoints(mask, pw, ph, originX, originY, invScale);
  if (rawLoops.length === 0) return null;

  // 6. Lightly smooth staircases and simplify via RDP
  const contours: Point[][] = [];
  for (let li = 0; li < rawLoops.length; li++) {
    let pts = rawLoops[li];
    if (pts.length >= 4) {
      pts = chaikinClosed(pts, 0.5 * invScale);
    }
    if (pts.length > 4) {
      const closed = [...pts, pts[0]];
      const simplified = simplifyRDP(closed, Math.max(0.45, 0.7 * invScale));
      if (
        simplified.length > 1 &&
        simplified[simplified.length - 1].x === simplified[0].x &&
        simplified[simplified.length - 1].y === simplified[0].y
      ) {
        simplified.pop();
      }
      pts = simplified;
    }
    if (pts.length >= 3) {
      if (clipRect) {
        const minX = clipRect.x;
        const maxX = clipRect.x + clipRect.width;
        const minY = clipRect.y;
        const maxY = clipRect.y + clipRect.height;
        pts = pts.map((p) => ({
          x: Math.min(maxX, Math.max(minX, p.x)),
          y: Math.min(maxY, Math.max(minY, p.y)),
        }));
      }
      contours.push(pts);
    }
  }

  return contours.length === 0 ? null : contours;
}

/**
 * Subtracts `cut` from `existing` (`existing \ cut`) using an exact scanline even-odd
 * bitmap difference + contour vectorization. Used in Replace fill mode so re-coloring
 * an overlapping sub-region never double-blends and never deletes the outer shape.
 * Returns `null` when `existing` is completely covered by `cut`.
 */
export function subtractFillContours(existing: FillShape, cut: FillShape): Point[][] | null {
  const oldBox = fillBoundingBox(existing);
  const cutBox = fillBoundingBox(cut);
  if (!oldBox || !cutBox || !rectsIntersect(oldBox, cutBox)) {
    return existing.contours;
  }

  const region = rectInset(oldBox, -4, -4);
  const maxDim = Math.max(region.width, region.height);
  if (maxDim <= 0.5) return null;

  const gridScale = Math.min(2.0, 640 / maxDim);
  const w = Math.max(4, Math.ceil(region.width * gridScale));
  const h = Math.max(4, Math.ceil(region.height * gridScale));
  const pw = w + 2;
  const ph = h + 2;
  const mask = new Uint8Array(pw * ph);

  rasterizeEvenOddPolygons(existing.contours, mask, pw, w, h, region.x, region.y, gridScale, 1);
  rasterizeEvenOddPolygons(cut.contours, mask, pw, w, h, region.x, region.y, gridScale, 0);

  let remainingPixels = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) remainingPixels++;
  }
  if (remainingPixels < 4) return null;

  const invScale = 1.0 / gridScale;
  const originX = region.x - invScale;
  const originY = region.y - invScale;
  const rawLoops = traceContoursToPoints(mask, pw, ph, originX, originY, invScale);
  if (rawLoops.length === 0) return null;

  const contours: Point[][] = [];

  for (let li = 0; li < rawLoops.length; li++) {
    let pts = rawLoops[li];
    if (pts.length >= 4) {
      pts = chaikinClosed(pts, 0.5 * invScale);
    }
    if (pts.length > 4) {
      const closed = [...pts, pts[0]];
      const simplified = simplifyRDP(closed, Math.max(0.45, 0.7 * invScale));
      if (
        simplified.length > 1 &&
        simplified[simplified.length - 1].x === simplified[0].x &&
        simplified[simplified.length - 1].y === simplified[0].y
      ) {
        simplified.pop();
      }
      pts = simplified;
    }
    if (pts.length >= 3) {
      contours.push(pts);
    }
  }

  return contours.length === 0 ? null : contours;
}

function rasterizeEvenOddPolygons(
  contours: Point[][],
  mask: Uint8Array,
  pw: number,
  w: number,
  h: number,
  originX: number,
  originY: number,
  gridScale: number,
  fillValue: number
): void {
  // Pre-convert contour segments into grid space
  const edges: Array<{ x0: number; y0: number; x1: number; y1: number; minY: number; maxY: number }> = [];
  for (const loop of contours) {
    if (loop.length < 3) continue;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const x0 = (a.x - originX) * gridScale;
      const y0 = (a.y - originY) * gridScale;
      const x1 = (b.x - originX) * gridScale;
      const y1 = (b.y - originY) * gridScale;
      if (y0 === y1) continue;
      edges.push({
        x0,
        y0,
        x1,
        y1,
        minY: Math.min(y0, y1),
        maxY: Math.max(y0, y1),
      });
    }
  }
  if (edges.length === 0) return;

  const xs: number[] = [];
  for (let y = 0; y < h; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (sy >= e.minY && sy < e.maxY) {
        const t = (sy - e.y0) / (e.y1 - e.y0);
        xs.push(e.x0 + t * (e.x1 - e.x0));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const dstRow = (y + 1) * pw + 1;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xStart = Math.max(0, Math.floor(xs[i]));
      const xEnd = Math.min(w - 1, Math.ceil(xs[i + 1]) - 1);
      for (let x = xStart; x <= xEnd; x++) {
        mask[dstRow + x] = fillValue;
      }
    }
  }
}

function shapeBarrierPolylines(shape: CanvasShape): Point[][] {
  if (isLineLikeShape(shape.kind)) {
    return [[shape.start, shape.end]];
  }
  const r = shapeRect(shape);
  const midX = r.x + r.width / 2;
  const midY = r.y + r.height / 2;
  let pts: Point[] = [];
  if (shape.kind === 'rectangle') {
    pts = [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
      { x: r.x, y: r.y },
    ];
  } else if (shape.kind === 'triangle') {
    pts = [
      { x: midX, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
      { x: midX, y: r.y },
    ];
  } else if (shape.kind === 'diamond') {
    pts = [
      { x: midX, y: r.y },
      { x: r.x + r.width, y: midY },
      { x: midX, y: r.y + r.height },
      { x: r.x, y: midY },
      { x: midX, y: r.y },
    ];
  } else {
    const segs = 48;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ x: midX + Math.cos(a) * (r.width / 2), y: midY + Math.sin(a) * (r.height / 2) });
    }
  }
  if (shape.rotation) {
    const c = shapeCenter(shape);
    pts = pts.map((p) => rotatePoint(p, c, shape.rotation));
  }
  return [pts];
}

function rasterizeBarriers(
  strokes: Stroke[],
  shapes: CanvasShape[],
  region: Rect,
  gridScale: number,
  w: number,
  h: number,
  gapTolerance: number
): Uint8Array | null {
  const extraWidth = Math.max(0, gapTolerance) * 2;

  // Fast browser Canvas2D path
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.scale(gridScale, gridScale);
      ctx.translate(-region.x, -region.y);
      ctx.strokeStyle = '#ffffff';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const s of strokes) {
        ctx.lineWidth = Math.max(s.lineWidth + extraWidth, 1.5 / gridScale);
        ctx.beginPath();
        traceStrokeToContext(ctx, s);
        ctx.stroke();
      }
      for (const sh of shapes) {
        ctx.lineWidth = Math.max(sh.lineWidth + extraWidth, 1.5 / gridScale);
        for (const poly of shapeBarrierPolylines(sh)) {
          if (poly.length < 2) continue;
          ctx.beginPath();
          ctx.moveTo(poly[0].x, poly[0].y);
          for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
          ctx.stroke();
        }
      }
      ctx.restore();

      const img = ctx.getImageData(0, 0, w, h).data;
      const out = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        out[i] = img[i * 4 + 3];
      }
      return out;
    }
  }

  // Pure software rasterizer fallback (used in Vitest / headless Node environments)
  const out = new Uint8Array(w * h);
  const rasterPolyline = (pts: Point[], baseWidth: number) => {
    const lineW = Math.max(baseWidth + extraWidth, 1.5 / gridScale);
    const radiusPx = Math.max(0.75, (lineW * gridScale) / 2);
    const rCeil = Math.ceil(radiusPx);
    const rSq = radiusPx * radiusPx;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = (pts[i].x - region.x) * gridScale;
      const ay = (pts[i].y - region.y) * gridScale;
      const bx = (pts[i + 1].x - region.x) * gridScale;
      const by = (pts[i + 1].y - region.y) * gridScale;
      const minX = Math.max(0, Math.floor(Math.min(ax, bx)) - rCeil);
      const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx)) + rCeil);
      const minY = Math.max(0, Math.floor(Math.min(ay, by)) - rCeil);
      const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by)) + rCeil);
      const a = { x: ax, y: ay };
      const b = { x: bx, y: by };
      for (let py = minY; py <= maxY; py++) {
        const row = py * w;
        for (let px = minX; px <= maxX; px++) {
          if (out[row + px] === 255) continue;
          if (pointSegmentDistanceSquared({ x: px + 0.5, y: py + 0.5 }, a, b) <= rSq) {
            out[row + px] = 255;
          }
        }
      }
    }
  };

  for (const s of strokes) rasterPolyline(s.points, s.lineWidth);
  for (const sh of shapes) {
    for (const poly of shapeBarrierPolylines(sh)) rasterPolyline(poly, sh.lineWidth);
  }
  return out;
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

function findOpenSeed(
  sx: number,
  sy: number,
  barrier: Uint8Array,
  w: number,
  h: number
): [number, number] | null {
  if (sx > 0 && sx < w - 1 && sy > 0 && sy < h - 1 && barrier[sy * w + sx] < 64) {
    return [sx, sy];
  }
  for (let r = 1; r <= 4; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const nx = sx + dx;
        const ny = sy + dy;
        if (nx > 0 && nx < w - 1 && ny > 0 && ny < h - 1 && barrier[ny * w + nx] < 64) {
          return [nx, ny];
        }
      }
    }
  }
  return null;
}

function dilateSeparable(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const horiz = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    let count = 0;
    const initEnd = Math.min(w - 1, 1 + r);
    for (let x = 1; x < initEnd; x++) count += src[row + x];
    for (let x = 1; x < w - 1; x++) {
      const addX = x + r;
      if (addX < w - 1) count += src[row + addX];
      const remX = x - r - 1;
      if (remX >= 1) count -= src[row + remX];
      if (count > 0) horiz[row + x] = 1;
    }
  }

  const dst = new Uint8Array(w * h);
  for (let x = 1; x < w - 1; x++) {
    let count = 0;
    const initEnd = Math.min(h - 1, 1 + r);
    for (let y = 1; y < initEnd; y++) count += horiz[y * w + x];
    for (let y = 1; y < h - 1; y++) {
      const addY = y + r;
      if (addY < h - 1) count += horiz[addY * w + x];
      const remY = y - r - 1;
      if (remY >= 1) count -= horiz[remY * w + x];
      if (count > 0) dst[y * w + x] = 1;
    }
  }
  return dst;
}

// Cardinal edge directions: 0 = Right (+1,0), 1 = Down (0,+1), 2 = Left (-1,0), 3 = Up (0,-1).
// Right-turn at checkerboard saddle points is `(prevDir + 1) & 3`.
const DIR_DX = new Int8Array([1, 0, -1, 0]);
const DIR_DY = new Int8Array([0, 1, 0, -1]);

/**
 * Flat bitmask contour tracer: encodes directed boundary edges in a 4-bit-per-vertex
 * `Uint8Array` (zero `Map` / zero `[x, y]` tuple allocations) while preserving exact
 * saddle right-turn even-odd hole winding and collinear collapse.
 */
function traceContoursToPoints(
  mask: Uint8Array,
  w: number,
  h: number,
  originX: number,
  originY: number,
  invScale: number
): Point[][] {
  const vw = w + 1;
  const outMask = new Uint8Array(vw * (h + 1));

  let activeCap = Math.max(256, (w + h) * 4);
  let activeVerts = new Int32Array(activeCap);
  let activeCount = 0;

  const addEdge = (vx: number, vy: number, bit: number) => {
    const idx = vy * vw + vx;
    const prev = outMask[idx];
    if (prev === 0) {
      if (activeCount >= activeCap) {
        activeCap *= 2;
        const next = new Int32Array(activeCap);
        next.set(activeVerts);
        activeVerts = next;
      }
      activeVerts[activeCount++] = idx;
    }
    outMask[idx] = prev | bit;
  };

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      if (mask[row + x] === 0) continue;
      if (mask[(y - 1) * w + x] === 0) addEdge(x, y, 1); // Right: (x,y) -> (x+1,y)
      if (mask[row + (x + 1)] === 0) addEdge(x + 1, y, 2); // Down:  (x+1,y) -> (x+1,y+1)
      if (mask[(y + 1) * w + x] === 0) addEdge(x + 1, y + 1, 4); // Left:  (x+1,y+1) -> (x,y+1)
      if (mask[row + (x - 1)] === 0) addEdge(x, y + 1, 8); // Up:    (x,y+1) -> (x,y)
    }
  }

  let loopCap = 256;
  let loopX = new Int32Array(loopCap);
  let loopY = new Int32Array(loopCap);

  const loops: Point[][] = [];
  for (let ai = 0; ai < activeCount; ai++) {
    const startIdx = activeVerts[ai];
    while (outMask[startIdx] !== 0) {
      const startX = startIdx % vw;
      const startY = (startIdx - startX) / vw;
      let loopLen = 1;
      loopX[0] = startX;
      loopY[0] = startY;

      let currX = startX;
      let currY = startY;
      let currIdx = startIdx;
      let prevDir = -1;

      while (true) {
        const bits = outMask[currIdx];
        if (bits === 0) break;

        let dir: number;
        if (prevDir >= 0 && (bits & (bits - 1)) !== 0) {
          // Saddle vertex with >1 outgoing edges: prefer right turn `(prevDir + 1) & 3`
          const rightDir = (prevDir + 1) & 3;
          if ((bits & (1 << rightDir)) !== 0) {
            dir = rightDir;
          } else {
            dir = (bits & 1) !== 0 ? 0 : (bits & 2) !== 0 ? 1 : (bits & 4) !== 0 ? 2 : 3;
          }
        } else {
          dir = (bits & 1) !== 0 ? 0 : (bits & 2) !== 0 ? 1 : (bits & 4) !== 0 ? 2 : 3;
        }

        outMask[currIdx] = bits & ~(1 << dir);

        const nextX = currX + DIR_DX[dir];
        const nextY = currY + DIR_DY[dir];
        prevDir = dir;

        if (nextX === startX && nextY === startY) break;

        if (loopLen >= 2) {
          const ax = loopX[loopLen - 2];
          const ay = loopY[loopLen - 2];
          const bx = loopX[loopLen - 1];
          const by = loopY[loopLen - 1];
          if ((bx - ax) * (nextY - by) === (by - ay) * (nextX - bx)) {
            loopX[loopLen - 1] = nextX;
            loopY[loopLen - 1] = nextY;
          } else {
            if (loopLen >= loopCap) {
              loopCap *= 2;
              const nx = new Int32Array(loopCap);
              const ny = new Int32Array(loopCap);
              nx.set(loopX);
              ny.set(loopY);
              loopX = nx;
              loopY = ny;
            }
            loopX[loopLen] = nextX;
            loopY[loopLen] = nextY;
            loopLen += 1;
          }
        } else {
          loopX[loopLen] = nextX;
          loopY[loopLen] = nextY;
          loopLen += 1;
        }

        currX = nextX;
        currY = nextY;
        currIdx = currY * vw + currX;
      }

      if (loopLen >= 3) {
        const pts: Point[] = new Array(loopLen);
        for (let i = 0; i < loopLen; i++) {
          pts[i] = {
            x: originX + loopX[i] * invScale,
            y: originY + loopY[i] * invScale,
          };
        }
        loops.push(pts);
      }
    }
  }
  return loops;
}

function chaikinClosed(pts: Point[], maxInset: number): Point[] {
  const n = pts.length;
  if (n < 3) return pts;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) {
      out.push(p0);
      continue;
    }
    const t = Math.min(0.25, maxInset / len);
    out.push({ x: p0.x + dx * t, y: p0.y + dy * t });
    out.push({ x: p1.x - dx * t, y: p1.y - dy * t });
  }
  return out;
}
