import type {
  CanvasShape,
  ConnectorAnchor,
  ConnectorArrowhead,
  EraserMode,
  EraseTarget,
  FillShape,
  PlacedImage,
  Point,
  QuickConnectHandle,
  Rect,
  ShapeKind,
  Stroke,
  TextLabel,
} from '../types/model';
import {
  codeBlockHeaderHeight,
  MARKDOWN_CODE_BLOCK_GAP_Y,
  MARKDOWN_CODE_BLOCK_PADDING_X,
  MARKDOWN_CODE_BLOCK_PADDING_Y,
  MARKDOWN_CODE_PADDING_X,
  MARKDOWN_HORIZONTAL_INSET,
  MARKDOWN_LINE_HEIGHT_MULT,
  MARKDOWN_VERTICAL_INSET,
  measureCodeGutterWidth,
  measureMarkdownPrefixWidth,
  monospaceCanvasFont,
  parseMarkdown,
  type MarkdownLine,
} from './markdown';

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.width < b.x ||
    b.x + b.width < a.x ||
    a.y + a.height < b.y ||
    b.y + b.height < a.y
  );
}

export function rectContainsPoint(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

export function rectUnion(a: Rect, b: Rect): Rect {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function rectInset(r: Rect, dx: number, dy: number): Rect {
  return {
    x: r.x + dx,
    y: r.y + dy,
    width: Math.max(0, r.width - dx * 2),
    height: Math.max(0, r.height - dy * 2),
  };
}

export function imageCenter(img: PlacedImage): Point {
  return {
    x: img.position.x + img.size.width / 2,
    y: img.position.y + img.size.height / 2,
  };
}

export function imageRotatedCorners(img: PlacedImage): Point[] {
  const { x, y } = img.position;
  const { width, height } = img.size;
  const raw: Point[] = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];
  if (!img.rotation) return raw;
  const center = imageCenter(img);
  const cosA = Math.cos(img.rotation);
  const sinA = Math.sin(img.rotation);
  return raw.map((p) => {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    return {
      x: center.x + dx * cosA - dy * sinA,
      y: center.y + dx * sinA + dy * cosA,
    };
  });
}

export function imageRotatedBoundingBox(img: PlacedImage): Rect {
  if (!img.rotation) {
    return { x: img.position.x, y: img.position.y, width: img.size.width, height: img.size.height };
  }
  const corners = imageRotatedCorners(img);
  let minX = corners[0].x;
  let maxX = corners[0].x;
  let minY = corners[0].y;
  let maxY = corners[0].y;
  for (let i = 1; i < corners.length; i++) {
    const c = corners[i];
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function imageContainsPoint(img: PlacedImage, point: Point): boolean {
  if (!img.rotation) {
    return rectContainsPoint(
      { x: img.position.x, y: img.position.y, width: img.size.width, height: img.size.height },
      point
    );
  }
  const center = imageCenter(img);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const cosA = Math.cos(-img.rotation);
  const sinA = Math.sin(-img.rotation);
  const lx = dx * cosA - dy * sinA;
  const ly = dx * sinA + dy * cosA;
  return Math.abs(lx) <= img.size.width / 2 && Math.abs(ly) <= img.size.height / 2;
}

const fillBoundsCache = new WeakMap<Point[][], Rect | null>();

export function fillBoundingBox(fill: FillShape): Rect | null {
  if (fillBoundsCache.has(fill.contours)) {
    return fillBoundsCache.get(fill.contours) ?? null;
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let found = false;
  for (const loop of fill.contours) {
    for (const p of loop) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      found = true;
    }
  }
  const rect = found ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
  fillBoundsCache.set(fill.contours, rect);
  return rect;
}

export function fillContainsPoint(fill: FillShape, point: Point): boolean {
  const box = fillBoundingBox(fill);
  if (!box || !rectContainsPoint(box, point)) return false;
  // Even-odd rule across all contour loops (outer + holes)
  let inside = false;
  for (const loop of fill.contours) {
    if (loop.length >= 3 && pointInPolygon(point, loop)) {
      inside = !inside;
    }
  }
  return inside;
}

const SPATIAL_CELL_BIAS = 0x2000000; // 2^25 = 33,554,432 (supports +/-8.5B px at cellSize=256)
const SPATIAL_CELL_STRIDE = 0x4000000; // 2^26 = 67,108,864 (max key = 2^52 - 1 < MAX_SAFE_INTEGER)
const SPATIAL_CELL_MIN = -SPATIAL_CELL_BIAS;
const SPATIAL_CELL_MAX = SPATIAL_CELL_BIAS - 1;

/** 2D uniform-grid spatial hash for O(1)-bucket queries over dense boards with zero per-query Set/string churn. */
export class SpatialHashGrid {
  readonly cellSize: number;
  private buckets = new Map<number, number[]>();
  private oversizedIndices: number[] = [];
  private boundsByIndex: (Rect | null)[] = [];
  private seenStamp = new Uint32Array(0);
  private queryGen = 0;
  private indexedCount = 0;
  private firstId: string | null = null;
  private lastId: string | null = null;

  constructor(cellSize = 256) {
    this.cellSize = Math.max(cellSize, 32);
  }

  private cellKey(cx: number, cy: number): number {
    const bx =
      cx < SPATIAL_CELL_MIN ? 0 : cx > SPATIAL_CELL_MAX ? SPATIAL_CELL_STRIDE - 1 : cx + SPATIAL_CELL_BIAS;
    const by =
      cy < SPATIAL_CELL_MIN ? 0 : cy > SPATIAL_CELL_MAX ? SPATIAL_CELL_STRIDE - 1 : cy + SPATIAL_CELL_BIAS;
    return bx * SPATIAL_CELL_STRIDE + by;
  }

  private ensureStampCapacity(count: number): void {
    if (this.seenStamp.length >= count) return;
    let next = Math.max(64, this.seenStamp.length * 2);
    while (next < count) next *= 2;
    this.seenStamp = new Uint32Array(next);
    this.queryGen = 0;
  }

  getBounds(index: number): Rect | null {
    return this.boundsByIndex[index] ?? null;
  }

  sync(strokes: Stroke[]): void {
    const first = strokes[0]?.id ?? null;
    const last = strokes[strokes.length - 1]?.id ?? null;
    if (strokes.length === this.indexedCount && first === this.firstId && last === this.lastId) {
      return;
    }

    if (
      strokes.length === this.indexedCount + 1 &&
      this.indexedCount > 0 &&
      first === this.firstId &&
      strokes[this.indexedCount - 1].id === this.lastId
    ) {
      const idx = this.indexedCount;
      const b = strokeBounds(strokes[idx]);
      this.boundsByIndex.push(b);
      this.ensureStampCapacity(strokes.length);
      if (b) this.insert(idx, b);
      this.indexedCount = strokes.length;
      this.lastId = last;
      return;
    }

    this.rebuild(strokes);
  }

  rebuild(strokes: Stroke[]): void {
    this.buckets.clear();
    this.oversizedIndices.length = 0;
    this.boundsByIndex = new Array(strokes.length);
    this.ensureStampCapacity(strokes.length);
    for (let idx = 0; idx < strokes.length; idx++) {
      const b = strokeBounds(strokes[idx]);
      this.boundsByIndex[idx] = b;
      if (b) this.insert(idx, b);
    }
    this.indexedCount = strokes.length;
    this.firstId = strokes[0]?.id ?? null;
    this.lastId = strokes[strokes.length - 1]?.id ?? null;
  }

  invalidate(): void {
    this.buckets.clear();
    this.oversizedIndices.length = 0;
    this.boundsByIndex = [];
    this.indexedCount = 0;
    this.firstId = null;
    this.lastId = null;
  }

  queryIndices(rect: Rect): number[] {
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      !Number.isFinite(rect.x) ||
      !Number.isFinite(rect.y) ||
      this.indexedCount === 0
    ) {
      return [];
    }
    const minCX = Math.floor(rect.x / this.cellSize);
    const maxCX = Math.floor((rect.x + rect.width) / this.cellSize);
    const minCY = Math.floor(rect.y / this.cellSize);
    const maxCY = Math.floor((rect.y + rect.height) / this.cellSize);
    if (minCX > maxCX || minCY > maxCY) return [];

    const spanX = maxCX - minCX + 1;
    const spanY = maxCY - minCY + 1;
    if (spanX > 64 || spanY > 64 || spanX * spanY > 2048) {
      const result: number[] = [];
      for (let i = 0; i < this.boundsByIndex.length; i++) {
        const b = this.boundsByIndex[i];
        if (b && rectsIntersect(b, rect)) result.push(i);
      }
      return result;
    }

    let gen = (this.queryGen + 1) >>> 0;
    if (gen === 0) {
      this.seenStamp.fill(0);
      gen = 1;
    }
    this.queryGen = gen;
    const stamps = this.seenStamp;
    const result: number[] = [];

    for (let cx = minCX; cx <= maxCX; cx++) {
      const bx =
        cx < SPATIAL_CELL_MIN
          ? 0
          : cx > SPATIAL_CELL_MAX
            ? SPATIAL_CELL_STRIDE - 1
            : cx + SPATIAL_CELL_BIAS;
      const rowBase = bx * SPATIAL_CELL_STRIDE;
      for (let cy = minCY; cy <= maxCY; cy++) {
        const by =
          cy < SPATIAL_CELL_MIN
            ? 0
            : cy > SPATIAL_CELL_MAX
              ? SPATIAL_CELL_STRIDE - 1
              : cy + SPATIAL_CELL_BIAS;
        const list = this.buckets.get(rowBase + by);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const idx = list[k];
          if (stamps[idx] !== gen) {
            stamps[idx] = gen;
            const b = this.boundsByIndex[idx];
            if (b && rectsIntersect(b, rect)) result.push(idx);
          }
        }
      }
    }

    for (let k = 0; k < this.oversizedIndices.length; k++) {
      const idx = this.oversizedIndices[k];
      if (stamps[idx] !== gen) {
        stamps[idx] = gen;
        const b = this.boundsByIndex[idx];
        if (b && rectsIntersect(b, rect)) result.push(idx);
      }
    }

    if (result.length > 1) {
      result.sort((a, b) => a - b);
    }
    return result;
  }

  private insert(index: number, bounds: Rect): void {
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const minCX = Math.floor(bounds.x / this.cellSize);
    const maxCX = Math.floor((bounds.x + bounds.width) / this.cellSize);
    const minCY = Math.floor(bounds.y / this.cellSize);
    const maxCY = Math.floor((bounds.y + bounds.height) / this.cellSize);
    if (minCX > maxCX || minCY > maxCY) return;

    if (maxCX - minCX > 64 || maxCY - minCY > 64) {
      this.oversizedIndices.push(index);
      return;
    }

    for (let cx = minCX; cx <= maxCX; cx++) {
      for (let cy = minCY; cy <= maxCY; cy++) {
        const k = this.cellKey(cx, cy);
        let arr = this.buckets.get(k);
        if (!arr) {
          arr = [];
          this.buckets.set(k, arr);
        }
        arr.push(index);
      }
    }
  }
}

export function simplifyRDP(points: Point[], tolerance = 0.3): Point[] {
  if (points.length <= 2 || tolerance <= 0) return points;
  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const a = points[start];
    const b = points[end];
    let maxDistSq = 0;
    let maxIdx = start;
    for (let i = start + 1; i < end; i++) {
      const dSq = pointSegmentDistanceSquared(points[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > tolSq) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const result: Point[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) result.push(points[i]);
  }
  return result;
}

/**
 * Corner- & spacing-aware light pre-filtering followed by centripetal Catmull-Rom (α = 0.5)
 * cubic Bézier control-point generation.
 * - Pins start and end points exactly.
 * - Preserves sharp corners/turns (> ~35° bend) so handwriting and arrows stay crisp.
 * - Scales down smoothing on sparse/fast browser pointer samples to avoid shrinking strokes.
 * - Uses centripetal parameterization + handle clamping to eliminate overshoot/bulging.
 */
export function smoothCatmullRom(points: Point[]): Point[] {
  const n = points.length;
  if (n < 3) return points;

  // 1. Light, corner-preserving, spacing-aware 3-point filter (endpoints pinned)
  const smoothed: Point[] = new Array(n);
  smoothed[0] = points[0];
  smoothed[n - 1] = points[n - 1];

  const cosSharp = Math.cos((35 * Math.PI) / 180); // ~0.819
  const cosGentle = Math.cos((15 * Math.PI) / 180); // ~0.966

  for (let i = 1; i < n - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const d1 = Math.hypot(v1x, v1y);
    const d2 = Math.hypot(v2x, v2y);

    if (d1 < 1e-4 || d2 < 1e-4) {
      smoothed[i] = curr;
      continue;
    }

    const cosTheta = (v1x * v2x + v1y * v2y) / (d1 * d2);
    // Corner preservation: 0 smoothing at sharp bends (>35°), smoothly ramping to 1 on gentle curves
    const cornerFactor = Math.max(0, Math.min(1, (cosTheta - cosSharp) / (cosGentle - cosSharp)));
    // Spacing awareness: full light smoothing on dense points (<=6pt), fading on sparse fast points
    const avgDist = (d1 + d2) * 0.5;
    const spacingFactor = Math.max(0.12, Math.min(1, 1 - (avgDist - 6) / 14));
    const w = 0.22 * cornerFactor * spacingFactor;

    if (w <= 1e-4) {
      smoothed[i] = curr;
    } else {
      const centerW = 1 - 2 * w;
      smoothed[i] = {
        x: prev.x * w + curr.x * centerW + next.x * w,
        y: prev.y * w + curr.y * centerW + next.y * w,
      };
    }
  }

  // 2. Centripetal Catmull-Rom (α = 0.5) to cubic Bézier control points with corner-tangent preservation
  const result: Point[] = [smoothed[0]];
  const cornerTangentCos = Math.cos((45 * Math.PI) / 180); // ~0.707

  const isSharpVertex = (idx: number): boolean => {
    if (idx <= 0 || idx >= n - 1) return false;
    const a = smoothed[idx - 1];
    const b = smoothed[idx];
    const c = smoothed[idx + 1];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-4 || l2 < 1e-4) return false;
    return (v1x * v2x + v1y * v2y) / (l1 * l2) < cornerTangentCos;
  };

  const clampHandle = (anchor: Point, handle: Point, maxLen: number): Point => {
    const dx = handle.x - anchor.x;
    const dy = handle.y - anchor.y;
    const len = Math.hypot(dx, dy);
    if (len <= maxLen || len < 1e-6) return handle;
    const s = maxLen / len;
    return { x: anchor.x + dx * s, y: anchor.y + dy * s };
  };

  for (let i = 0; i < n - 1; i++) {
    const p1 = smoothed[i];
    const p2 = smoothed[i + 1];
    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const d12 = Math.max(Math.sqrt(segLen), 1e-4);
    const maxHandleLen = segLen * 0.35;

    let cp1: Point;
    if (i === 0 || isSharpVertex(i)) {
      cp1 = { x: p1.x + (p2.x - p1.x) / 3, y: p1.y + (p2.y - p1.y) / 3 };
    } else {
      const p0 = smoothed[i - 1];
      const d01 = Math.max(Math.sqrt(Math.hypot(p1.x - p0.x, p1.y - p0.y)), 1e-4);
      const denom = d01 + d12;
      const t1x = ((p1.x - p0.x) / d01) * (d12 / denom) + ((p2.x - p1.x) / d12) * (d01 / denom);
      const t1y = ((p1.y - p0.y) / d01) * (d12 / denom) + ((p2.y - p1.y) / d12) * (d01 / denom);
      cp1 = clampHandle(
        p1,
        { x: p1.x + (t1x * d12) / 3, y: p1.y + (t1y * d12) / 3 },
        maxHandleLen
      );
    }

    let cp2: Point;
    if (i + 2 >= n || isSharpVertex(i + 1)) {
      cp2 = { x: p2.x - (p2.x - p1.x) / 3, y: p2.y - (p2.y - p1.y) / 3 };
    } else {
      const p3 = smoothed[i + 2];
      const d23 = Math.max(Math.sqrt(Math.hypot(p3.x - p2.x, p3.y - p2.y)), 1e-4);
      const denom = d12 + d23;
      const t2x = ((p2.x - p1.x) / d12) * (d23 / denom) + ((p3.x - p2.x) / d23) * (d12 / denom);
      const t2y = ((p2.y - p1.y) / d12) * (d23 / denom) + ((p3.y - p2.y) / d23) * (d12 / denom);
      cp2 = clampHandle(
        p2,
        { x: p2.x - (t2x * d12) / 3, y: p2.y - (t2y * d12) / 3 },
        maxHandleLen
      );
    }

    result.push(cp1, cp2, p2);
  }
  return result;
}

const strokeBoundsCache = new WeakMap<
  Point[],
  { len: number; lineWidth: number; isSharpie: boolean; bounds: Rect | null }
>();

export function strokeBounds(stroke: Stroke): Rect | null {
  const pts = stroke.points;
  const len = pts.length;
  if (len === 0) return null;
  const cached = strokeBoundsCache.get(pts);
  if (
    cached &&
    cached.len === len &&
    cached.lineWidth === stroke.lineWidth &&
    cached.isSharpie === stroke.isSharpie
  ) {
    return cached.bounds;
  }
  let minX = pts[0].x;
  let maxX = minX;
  let minY = pts[0].y;
  let maxY = minY;
  for (let i = 1; i < len; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const margin = (stroke.isSharpie ? stroke.lineWidth + 3 : stroke.lineWidth) / 2 + 2;
  const bounds: Rect = {
    x: minX - margin,
    y: minY - margin,
    width: maxX - minX + margin * 2,
    height: maxY - minY + margin * 2,
  };
  strokeBoundsCache.set(pts, {
    len,
    lineWidth: stroke.lineWidth,
    isSharpie: stroke.isSharpie,
    bounds,
  });
  return bounds;
}

export function isLineLikeShape(kind: ShapeKind): boolean {
  return kind === 'line' || kind === 'arrow';
}

export function shapeRect(shape: CanvasShape): Rect {
  const minX = Math.min(shape.start.x, shape.end.x);
  const minY = Math.min(shape.start.y, shape.end.y);
  return {
    x: minX,
    y: minY,
    width: Math.abs(shape.end.x - shape.start.x),
    height: Math.abs(shape.end.y - shape.start.y),
  };
}

export function shapeCenter(shape: CanvasShape): Point {
  return {
    x: (shape.start.x + shape.end.x) / 2,
    y: (shape.start.y + shape.end.y) / 2,
  };
}

export function shapeRotatedCorners(shape: CanvasShape): Point[] {
  if (isLineLikeShape(shape.kind)) {
    return [{ ...shape.start }, { ...shape.end }];
  }
  const r = shapeRect(shape);
  const raw: Point[] = [
    { x: r.x, y: r.y },
    { x: r.x + r.width, y: r.y },
    { x: r.x + r.width, y: r.y + r.height },
    { x: r.x, y: r.y + r.height },
  ];
  if (!shape.rotation) return raw;
  const c = shapeCenter(shape);
  return raw.map((p) => rotatePoint(p, c, shape.rotation));
}

export const CONNECTOR_EDGE_ANCHORS: readonly ConnectorAnchor[] = [
  'top',
  'right',
  'bottom',
  'left',
];

export function connectorAnchorOutwardNormal(anchor: ConnectorAnchor): Point {
  switch (anchor) {
    case 'top':
      return { x: 0, y: -1 };
    case 'right':
      return { x: 1, y: 0 };
    case 'bottom':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
    case 'center':
      return { x: 0, y: 0 };
  }
}

export function shapeAnchorPoint(shape: CanvasShape, anchor: ConnectorAnchor): Point {
  const r = shapeRect(shape);
  const midX = r.x + r.width / 2;
  const midY = r.y + r.height / 2;
  let local: Point;
  switch (anchor) {
    case 'top':
      local = { x: midX, y: r.y };
      break;
    case 'right':
      local =
        shape.kind === 'triangle'
          ? { x: midX + r.width * 0.25, y: midY }
          : { x: r.x + r.width, y: midY };
      break;
    case 'bottom':
      local = { x: midX, y: r.y + r.height };
      break;
    case 'left':
      local =
        shape.kind === 'triangle'
          ? { x: midX - r.width * 0.25, y: midY }
          : { x: r.x, y: midY };
      break;
    case 'center':
      local = { x: midX, y: midY };
      break;
  }
  if (!shape.rotation) return local;
  return rotatePoint(local, shapeCenter(shape), shape.rotation);
}

export function shapeAnchorOutwardNormal(shape: CanvasShape, anchor: ConnectorAnchor): Point {
  const base = connectorAnchorOutwardNormal(anchor);
  if (!shape.rotation || (base.x === 0 && base.y === 0)) return base;
  const c = Math.cos(shape.rotation);
  const s = Math.sin(shape.rotation);
  return { x: base.x * c - base.y * s, y: base.x * s + base.y * c };
}

export function shapeQuickConnectHandles(
  shape: CanvasShape,
  scale = 1
): QuickConnectHandle[] {
  if (isLineLikeShape(shape.kind)) return [];
  const offsetDist = 18 / Math.max(scale, 0.25);
  return CONNECTOR_EDGE_ANCHORS.map((anchor) => {
    const ap = shapeAnchorPoint(shape, anchor);
    const n = shapeAnchorOutwardNormal(shape, anchor);
    return {
      shapeId: shape.id,
      anchor,
      anchorPoint: ap,
      handlePoint: { x: ap.x + n.x * offsetDist, y: ap.y + n.y * offsetDist },
    };
  });
}

function resolvedConnectorNormals(shape: CanvasShape): { startNormal: Point; endNormal: Point } {
  const dx = shape.end.x - shape.start.x;
  const dy = shape.end.y - shape.start.y;
  const defaultStart: Point =
    Math.abs(dx) >= Math.abs(dy)
      ? { x: dx >= 0 ? 1 : -1, y: 0 }
      : { x: 0, y: dy >= 0 ? 1 : -1 };
  const defaultEnd: Point = { x: -defaultStart.x, y: -defaultStart.y };

  const startNormal =
    shape.startBinding && shape.startBinding.anchor !== 'center'
      ? connectorAnchorOutwardNormal(shape.startBinding.anchor)
      : defaultStart;
  const endNormal =
    shape.endBinding && shape.endBinding.anchor !== 'center'
      ? connectorAnchorOutwardNormal(shape.endBinding.anchor)
      : defaultEnd;
  return { startNormal, endNormal };
}

export function connectorCubicControlPoints(shape: CanvasShape): [Point, Point] {
  const p0 = shape.start;
  const p3 = shape.end;
  const dist = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  const handle = dist < 24 ? dist * 0.45 : Math.min(Math.max(dist * 0.42, 36), 220);
  const { startNormal: n1, endNormal: n2 } = resolvedConnectorNormals(shape);
  return [
    { x: p0.x + n1.x * handle, y: p0.y + n1.y * handle },
    { x: p3.x + n2.x * handle, y: p3.y + n2.y * handle },
  ];
}

export function connectorElbowPoints(shape: CanvasShape): Point[] {
  const s = shape.start;
  const e = shape.end;
  const dx = e.x - s.x;
  const dy = e.y - s.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 2) return [s, e];

  const { startNormal: n1, endNormal: n2 } = resolvedConnectorNormals(shape);
  const stub = Math.min(28, Math.max(12, dist * 0.22));
  const s1 = { x: s.x + n1.x * stub, y: s.y + n1.y * stub };
  const e1 = { x: e.x + n2.x * stub, y: e.y + n2.y * stub };

  const n1Horiz = Math.abs(n1.x) > 0.5;
  const n2Horiz = Math.abs(n2.x) > 0.5;

  const raw: Point[] = [s];
  if (n1Horiz && n2Horiz) {
    const sameDir = n1.x * n2.x > 0;
    if (!sameDir && (e1.x - s1.x) * n1.x >= 0) {
      const midX = (s1.x + e1.x) / 2;
      raw.push({ x: midX, y: s.y }, { x: midX, y: e.y });
    } else if (sameDir) {
      const outerX = n1.x > 0 ? Math.max(s1.x, e1.x) : Math.min(s1.x, e1.x);
      raw.push({ x: outerX, y: s.y }, { x: outerX, y: e.y });
    } else {
      const midY = Math.abs(e.y - s.y) < 36 ? s.y - 44 : (s.y + e.y) / 2;
      raw.push(s1, { x: s1.x, y: midY }, { x: e1.x, y: midY }, e1);
    }
  } else if (!n1Horiz && !n2Horiz) {
    const sameDir = n1.y * n2.y > 0;
    if (!sameDir && (e1.y - s1.y) * n1.y >= 0) {
      const midY = (s1.y + e1.y) / 2;
      raw.push({ x: s.x, y: midY }, { x: e.x, y: midY });
    } else if (sameDir) {
      const outerY = n1.y > 0 ? Math.max(s1.y, e1.y) : Math.min(s1.y, e1.y);
      raw.push({ x: s.x, y: outerY }, { x: e.x, y: outerY });
    } else {
      const midX = Math.abs(e.x - s.x) < 36 ? s.x + 44 : (s.x + e.x) / 2;
      raw.push(s1, { x: midX, y: s1.y }, { x: midX, y: e1.y }, e1);
    }
  } else if (n1Horiz) {
    const corner = { x: e.x, y: s.y };
    const okStart = (corner.x - s.x) * n1.x >= stub * 0.5;
    const okEnd = (corner.y - e.y) * n2.y >= stub * 0.5;
    if (okStart && okEnd) {
      raw.push(corner);
    } else {
      raw.push(s1, { x: s1.x, y: e1.y }, e1);
    }
  } else {
    const corner = { x: s.x, y: e.y };
    const okStart = (corner.y - s.y) * n1.y >= stub * 0.5;
    const okEnd = (corner.x - e.x) * n2.x >= stub * 0.5;
    if (okStart && okEnd) {
      raw.push(corner);
    } else {
      raw.push(s1, { x: e1.x, y: s1.y }, e1);
    }
  }
  raw.push(e);

  const cleaned: Point[] = [];
  for (const pt of raw) {
    const last = cleaned[cleaned.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.5) continue;
    cleaned.push(pt);
  }
  return cleaned.length >= 2 ? cleaned : [s, e];
}

export function connectorSampledPoints(shape: CanvasShape): Point[] {
  const style = shape.connectorStyle ?? 'straight';
  if (style === 'straight') return [shape.start, shape.end];
  if (style === 'elbow') return connectorElbowPoints(shape);
  const p0 = shape.start;
  const p3 = shape.end;
  const [p1, p2] = connectorCubicControlPoints(shape);
  const steps = 24;
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return pts;
}

export function effectiveStartArrowhead(shape: CanvasShape): ConnectorArrowhead {
  return shape.startArrowhead ?? 'none';
}

export function effectiveEndArrowhead(shape: CanvasShape): ConnectorArrowhead {
  return shape.endArrowhead ?? (shape.kind === 'arrow' ? 'arrow' : 'none');
}

export function connectorEndTangents(shape: CanvasShape): { startFrom: Point; endFrom: Point } {
  const style = shape.connectorStyle ?? 'straight';
  if (style === 'curved') {
    const [cp1, cp2] = connectorCubicControlPoints(shape);
    const startFrom =
      Math.hypot(cp1.x - shape.start.x, cp1.y - shape.start.y) > 0.5 ? cp1 : shape.end;
    const endFrom =
      Math.hypot(cp2.x - shape.end.x, cp2.y - shape.end.y) > 0.5 ? cp2 : shape.start;
    return { startFrom, endFrom };
  }
  if (style === 'elbow') {
    const pts = connectorElbowPoints(shape);
    return {
      startFrom: pts[1] ?? shape.end,
      endFrom: pts[pts.length - 2] ?? shape.start,
    };
  }
  return { startFrom: shape.end, endFrom: shape.start };
}

export function connectorMidpoint(shape: CanvasShape): Point {
  const style = shape.connectorStyle ?? 'straight';
  if (style === 'curved') {
    const p0 = shape.start;
    const p3 = shape.end;
    const [p1, p2] = connectorCubicControlPoints(shape);
    return {
      x: 0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x,
      y: 0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y,
    };
  }
  if (style === 'elbow') {
    const pts = connectorElbowPoints(shape);
    if (pts.length < 2) {
      return { x: (shape.start.x + shape.end.x) / 2, y: (shape.start.y + shape.end.y) / 2 };
    }
    let totalLen = 0;
    const segLens: number[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      segLens.push(len);
      totalLen += len;
    }
    if (totalLen <= 1e-6) {
      return { x: (shape.start.x + shape.end.x) / 2, y: (shape.start.y + shape.end.y) / 2 };
    }
    const target = totalLen / 2;
    let accum = 0;
    for (let i = 0; i < segLens.length; i++) {
      const seg = segLens[i];
      if (accum + seg >= target && seg > 1e-6) {
        const t = (target - accum) / seg;
        return {
          x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
          y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
        };
      }
      accum += seg;
    }
    return { ...pts[pts.length - 1] };
  }
  return {
    x: (shape.start.x + shape.end.x) / 2,
    y: (shape.start.y + shape.end.y) / 2,
  };
}

export function shapeLabelAnchor(shape: CanvasShape): Point {
  return isLineLikeShape(shape.kind) ? connectorMidpoint(shape) : shapeCenter(shape);
}

let measureCanvasCtx: CanvasRenderingContext2D | null = null;

export const SHAPE_LABEL_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';

export function measureShapeLabelWidth(text: string, fontSize = 14): number {
  if (!text) return 0;
  if (typeof document !== 'undefined') {
    if (!measureCanvasCtx) {
      const c = document.createElement('canvas');
      measureCanvasCtx = c.getContext('2d');
    }
    if (measureCanvasCtx) {
      measureCanvasCtx.font = `500 ${fontSize}px ${SHAPE_LABEL_FONT_FAMILY}`;
      return measureCanvasCtx.measureText(text).width;
    }
  }
  return text.length * fontSize * 0.58;
}

export function wrapShapeLabelLines(
  text: string,
  maxWidth: number,
  measure: (s: string) => number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  const limit = Math.max(24, maxWidth);
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (measure(candidate) <= limit) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

export function connectorLabelPillRect(shape: CanvasShape): Rect | null {
  if (!isLineLikeShape(shape.kind)) return null;
  const trimmed = shape.label?.trim();
  if (!trimmed) return null;
  const lines = trimmed.split('\n');
  const fontSize = 14;
  const lineH = fontSize * 1.28;
  let maxW = 0;
  for (const line of lines) {
    const w = measureShapeLabelWidth(line, fontSize);
    if (w > maxW) maxW = w;
  }
  const paddingX = 6;
  const paddingY = 3;
  const pillW = Math.max(18, maxW + paddingX * 2);
  const pillH = lines.length * lineH + paddingY * 2;
  const mid = connectorMidpoint(shape);
  return {
    x: mid.x - pillW / 2,
    y: mid.y - pillH / 2,
    width: pillW,
    height: pillH,
  };
}

export function shapeContainsInteriorPoint(
  shape: CanvasShape,
  point: Point,
  padding = 0
): boolean {
  if (isLineLikeShape(shape.kind)) return false;
  const c = shapeCenter(shape);
  const localPt = shape.rotation ? rotatePoint(point, c, -shape.rotation) : point;
  const r = rectInset(shapeRect(shape), -padding, -padding);
  if (r.width < 1 || r.height < 1) return false;
  const midX = r.x + r.width / 2;
  const midY = r.y + r.height / 2;
  if (shape.kind === 'rectangle') {
    return rectContainsPoint(r, localPt);
  }
  if (shape.kind === 'ellipse') {
    const rx = Math.max(r.width / 2, 1);
    const ry = Math.max(r.height / 2, 1);
    const nx = (localPt.x - midX) / rx;
    const ny = (localPt.y - midY) / ry;
    return nx * nx + ny * ny <= 1;
  }
  const poly: Point[] =
    shape.kind === 'triangle'
      ? [
          { x: midX, y: r.y },
          { x: r.x + r.width, y: r.y + r.height },
          { x: r.x, y: r.y + r.height },
        ]
      : [
          { x: midX, y: r.y },
          { x: r.x + r.width, y: midY },
          { x: midX, y: r.y + r.height },
          { x: r.x, y: midY },
        ];
  return pointInPolygon(localPt, poly);
}

const shapeBoundsCache = new WeakMap<CanvasShape, Rect>();

export function shapeRotatedBoundingBox(shape: CanvasShape): Rect {
  const cached = shapeBoundsCache.get(shape);
  if (cached) return cached;
  const hasCap =
    isLineLikeShape(shape.kind) &&
    (effectiveStartArrowhead(shape) !== 'none' || effectiveEndArrowhead(shape) !== 'none');
  const pad = shape.lineWidth / 2 + (hasCap ? Math.max(12, shape.lineWidth * 4.5) : 2);
  let rect: Rect;
  if (isLineLikeShape(shape.kind)) {
    const pts = connectorSampledPoints(shape);
    let minX = pts[0].x;
    let maxX = pts[0].x;
    let minY = pts[0].y;
    let maxY = pts[0].y;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const baseRect: Rect = {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(1, maxX - minX + pad * 2),
      height: Math.max(1, maxY - minY + pad * 2),
    };
    const pill = connectorLabelPillRect(shape);
    rect = pill ? rectUnion(baseRect, pill) : baseRect;
  } else {
    const corners = shapeRotatedCorners(shape);
    let minX = corners[0].x;
    let maxX = corners[0].x;
    let minY = corners[0].y;
    let maxY = corners[0].y;
    for (let i = 1; i < corners.length; i++) {
      const c = corners[i];
      if (c.x < minX) minX = c.x;
      if (c.x > maxX) maxX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.y > maxY) maxY = c.y;
    }
    rect = {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(1, maxX - minX) + pad * 2,
      height: Math.max(1, maxY - minY) + pad * 2,
    };
  }
  shapeBoundsCache.set(shape, rect);
  return rect;
}

export function shapeContainsPoint(shape: CanvasShape, point: Point, tolerance = 10): boolean {
  const tol = Math.max(tolerance, shape.lineWidth / 2 + 6);
  const tolSq = tol * tol;
  if (isLineLikeShape(shape.kind)) {
    const pill = connectorLabelPillRect(shape);
    if (pill && rectContainsPoint(rectInset(pill, -4, -4), point)) {
      return true;
    }
    const pts = connectorSampledPoints(shape);
    for (let i = 0; i < pts.length - 1; i++) {
      if (pointSegmentDistanceSquared(point, pts[i], pts[i + 1]) <= tolSq) {
        return true;
      }
    }
    return false;
  }
  const c = shapeCenter(shape);
  const localPt = shape.rotation ? rotatePoint(point, c, -shape.rotation) : point;
  const r = shapeRect(shape);
  if (r.width < 1 || r.height < 1) return false;
  const midX = r.x + r.width / 2;
  const midY = r.y + r.height / 2;

  if (shape.kind === 'rectangle') {
    const outer = rectInset(r, -tol, -tol);
    if (!rectContainsPoint(outer, localPt)) return false;
    if (shape.isFilled) return true;
    const inner = rectInset(r, tol, tol);
    return inner.width <= 0 || inner.height <= 0 || !rectContainsPoint(inner, localPt);
  }

  if (shape.kind === 'ellipse') {
    const rx = Math.max(r.width / 2, 1);
    const ry = Math.max(r.height / 2, 1);
    const nx = (localPt.x - midX) / (rx + tol);
    const ny = (localPt.y - midY) / (ry + tol);
    if (nx * nx + ny * ny > 1) return false;
    if (shape.isFilled) return true;
    const irx = Math.max(rx - tol, 0);
    const iry = Math.max(ry - tol, 0);
    if (irx <= 1 || iry <= 1) return true;
    const inx = (localPt.x - midX) / irx;
    const iny = (localPt.y - midY) / iry;
    return inx * inx + iny * iny >= 1;
  }

  const poly: Point[] =
    shape.kind === 'triangle'
      ? [
          { x: midX, y: r.y },
          { x: r.x + r.width, y: r.y + r.height },
          { x: r.x, y: r.y + r.height },
        ]
      : [
          { x: midX, y: r.y },
          { x: r.x + r.width, y: midY },
          { x: midX, y: r.y + r.height },
          { x: r.x, y: midY },
        ];

  if (shape.isFilled && pointInPolygon(localPt, poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    if (pointSegmentDistanceSquared(localPt, poly[i], poly[(i + 1) % poly.length]) <= tolSq) {
      return true;
    }
  }
  return false;
}

export function constrainShapeEnd(start: Point, end: Point, kind: ShapeKind): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (isLineLikeShape(kind)) {
    const len = Math.hypot(dx, dy);
    if (len <= 0.001) return end;
    const angle = Math.atan2(dy, dx);
    const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    return { x: start.x + Math.cos(snapped) * len, y: start.y + Math.sin(snapped) * len };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  return {
    x: start.x + (dx >= 0 ? side : -side),
    y: start.y + (dy >= 0 ? side : -side),
  };
}

export function resizedFreeRect(
  start: Rect,
  corner: number,
  offset: { width: number; height: number },
  minSize = 10,
  lockAspect = false
): Rect | null {
  if (lockAspect) return resizedRect(start, corner, offset, minSize);
  if (!Number.isFinite(start.width) || !Number.isFinite(start.height)) return null;
  let minX = start.x;
  let maxX = start.x + start.width;
  let minY = start.y;
  let maxY = start.y + start.height;
  switch (corner) {
    case 0:
      minX = Math.min(maxX - minSize, minX + offset.width);
      minY = Math.min(maxY - minSize, minY + offset.height);
      break;
    case 1:
      maxX = Math.max(minX + minSize, maxX + offset.width);
      minY = Math.min(maxY - minSize, minY + offset.height);
      break;
    case 2:
      maxX = Math.max(minX + minSize, maxX + offset.width);
      maxY = Math.max(minY + minSize, maxY + offset.height);
      break;
    case 3:
      minX = Math.min(maxX - minSize, minX + offset.width);
      maxY = Math.max(minY + minSize, maxY + offset.height);
      break;
    default:
      return null;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

const MAX_PARSED_MARKDOWN_CACHE = 256;
const parsedMarkdownCache = new Map<string, MarkdownLine[]>();

export function getCachedParsedMarkdown(rawText: string): MarkdownLine[] {
  const cached = parsedMarkdownCache.get(rawText);
  if (cached) {
    parsedMarkdownCache.delete(rawText);
    parsedMarkdownCache.set(rawText, cached);
    return cached;
  }
  const parsed = parseMarkdown(rawText);
  if (parsedMarkdownCache.size >= MAX_PARSED_MARKDOWN_CACHE) {
    const oldest = parsedMarkdownCache.keys().next().value;
    if (oldest !== undefined) parsedMarkdownCache.delete(oldest);
  }
  parsedMarkdownCache.set(rawText, parsed);
  return parsed;
}

const MAX_TEXT_LABEL_SIZE_CACHE = 512;
const textLabelSizeCache = new Map<string, { width: number; height: number }>();
let fontInvalidationAttached = false;

export function clearTextLabelMeasureCache(): void {
  textLabelSizeCache.clear();
}

function attachFontLoadInvalidation(): void {
  if (fontInvalidationAttached || typeof document === 'undefined' || !document.fonts) return;
  fontInvalidationAttached = true;
  document.fonts.ready.then(() => {
    textLabelSizeCache.clear();
  }).catch(() => {});
  if (typeof document.fonts.addEventListener === 'function') {
    document.fonts.addEventListener('loadingdone', () => {
      textLabelSizeCache.clear();
    });
  }
}

export function textLabelSize(label: TextLabel): { width: number; height: number } {
  attachFontLoadInvalidation();
  const cacheKey = `${label.fontSize}|${label.isBold ? 1 : 0}|${label.text}`;
  const cached = textLabelSizeCache.get(cacheKey);
  if (cached) {
    textLabelSizeCache.delete(cacheKey);
    textLabelSizeCache.set(cacheKey, cached);
    return { width: cached.width, height: cached.height };
  }

  const parsed = getCachedParsedMarkdown(label.text);
  let ctx: CanvasRenderingContext2D | null = null;

  if (typeof document !== 'undefined') {
    if (!measureCanvasCtx) {
      const c = document.createElement('canvas');
      measureCanvasCtx = c.getContext('2d');
    }
    ctx = measureCanvasCtx;
  }

  const measureText = (text: string, size: number, bold: boolean, italic: boolean): number => {
    if (!text) return 0;
    if (ctx) {
      ctx.font = monospaceCanvasFont(size, bold, italic);
      return ctx.measureText(text).width;
    }
    return text.length * size * 0.6;
  };

  let maxW = 0;
  let totalH = 0;
  let i = 0;

  while (i < parsed.length) {
    const line = parsed[i];
    if (line.kind.type === 'codeBlock' && line.kind.isFirst) {
      const lang = line.kind.language;
      const codeFontSize = label.fontSize * line.fontScale;
      const codeLineH = codeFontSize * MARKDOWN_LINE_HEIGHT_MULT;
      const headerH = codeBlockHeaderHeight(lang, label.fontSize);
      const langFontSize = Math.max(9, label.fontSize * 0.65);
      const langW = lang ? measureText(lang, langFontSize, true, false) : 0;
      let blockMaxW = 0;
      let lineCount = 0;
      let j = i;
      while (j < parsed.length) {
        const k = parsed[j].kind;
        if (k.type !== 'codeBlock') break;
        const raw = parsed[j].spans.map((s) => s.text).join('');
        const w = measureText(raw || ' ', codeFontSize, label.isBold, false);
        if (w > blockMaxW) blockMaxW = w;
        lineCount += 1;
        j += 1;
        if (k.isLast) break;
      }
      const gutter = measureCodeGutterWidth(lineCount, codeFontSize, measureText);
      const contentW = Math.max(langW, gutter.totalW + blockMaxW);
      const boxW = Math.max(48, contentW + MARKDOWN_CODE_BLOCK_PADDING_X * 2);
      if (boxW > maxW) maxW = boxW;
      totalH += MARKDOWN_CODE_BLOCK_PADDING_Y * 2 + headerH + lineCount * codeLineH + MARKDOWN_CODE_BLOCK_GAP_Y;
      i = j;
      continue;
    }

    const lineFontSize = label.fontSize * line.fontScale;
    const lineHeight = lineFontSize * MARKDOWN_LINE_HEIGHT_MULT;
    let lineW = measureMarkdownPrefixWidth(line.kind, lineFontSize, measureText, label.isBold);

    if (line.spans.length === 0) {
      lineW = Math.max(
        lineW,
        measureText(' ', lineFontSize, label.isBold || line.forcesBold, line.defaultsItalic)
      );
    } else {
      for (const span of line.spans) {
        const isBold = label.isBold || line.forcesBold || span.isBold;
        const isItalic = line.defaultsItalic || span.isItalic;
        const spanFontSize =
          span.isSuperscript || span.isSubscript ? Math.max(7, lineFontSize * 0.72) : lineFontSize;
        const w = measureText(span.text, spanFontSize, isBold, isItalic);
        lineW += w + (span.isCode ? MARKDOWN_CODE_PADDING_X * 2 : 0);
      }
    }

    if (lineW > maxW) maxW = lineW;
    totalH += lineHeight;
    i += 1;
  }

  const minLineH = label.fontSize * MARKDOWN_LINE_HEIGHT_MULT;
  const measured = {
    width: Math.max(24, Math.ceil(maxW) + MARKDOWN_HORIZONTAL_INSET * 2),
    height: Math.max(minLineH, Math.ceil(totalH) + MARKDOWN_VERTICAL_INSET * 2),
  };
  if (textLabelSizeCache.size >= MAX_TEXT_LABEL_SIZE_CACHE) {
    const oldest = textLabelSizeCache.keys().next().value;
    if (oldest !== undefined) textLabelSizeCache.delete(oldest);
  }
  textLabelSizeCache.set(cacheKey, measured);
  return { width: measured.width, height: measured.height };
}

export function textLabelCenter(label: TextLabel): Point {
  const s = textLabelSize(label);
  return { x: label.position.x + s.width / 2, y: label.position.y + s.height / 2 };
}

export function textLabelRotatedCorners(label: TextLabel): Point[] {
  const s = textLabelSize(label);
  const { x, y } = label.position;
  const raw: Point[] = [
    { x, y },
    { x: x + s.width, y },
    { x: x + s.width, y: y + s.height },
    { x, y: y + s.height },
  ];
  if (!label.rotation) return raw;
  const c = { x: x + s.width / 2, y: y + s.height / 2 };
  return raw.map((p) => rotatePoint(p, c, label.rotation));
}

export function textLabelRotatedBoundingBox(label: TextLabel): Rect {
  const corners = textLabelRotatedCorners(label);
  let minX = corners[0].x;
  let maxX = corners[0].x;
  let minY = corners[0].y;
  let maxY = corners[0].y;
  for (let i = 1; i < corners.length; i++) {
    const c = corners[i];
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function textLabelContainsPoint(label: TextLabel, point: Point, padding = 6): boolean {
  const s = textLabelSize(label);
  const c = { x: label.position.x + s.width / 2, y: label.position.y + s.height / 2 };
  const localPt = label.rotation ? rotatePoint(point, c, -label.rotation) : point;
  return (
    Math.abs(localPt.x - c.x) <= s.width / 2 + padding &&
    Math.abs(localPt.y - c.y) <= s.height / 2 + padding
  );
}

export function boundingBox(
  strokes: Stroke[],
  images: PlacedImage[],
  fills: FillShape[] = [],
  padding = 0,
  shapes: CanvasShape[] = [],
  textLabels: TextLabel[] = []
): Rect | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hasContent = false;

  for (const s of strokes) {
    if (s.isEraser || s.points.length === 0) continue;
    const halfWidth = (s.isSharpie ? s.lineWidth + 3 : s.lineWidth) / 2;
    for (const p of s.points) {
      if (p.x - halfWidth < minX) minX = p.x - halfWidth;
      if (p.x + halfWidth > maxX) maxX = p.x + halfWidth;
      if (p.y - halfWidth < minY) minY = p.y - halfWidth;
      if (p.y + halfWidth > maxY) maxY = p.y + halfWidth;
      hasContent = true;
    }
  }

  for (const img of images) {
    const r = imageRotatedBoundingBox(img);
    if (r.width <= 0 || r.height <= 0) continue;
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.width);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.height);
    hasContent = true;
  }

  for (const fill of fills) {
    const r = fillBoundingBox(fill);
    if (!r) continue;
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.width);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.height);
    hasContent = true;
  }

  for (const shape of shapes) {
    const r = shapeRotatedBoundingBox(shape);
    if (r.width <= 0 || r.height <= 0) continue;
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.width);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.height);
    hasContent = true;
  }

  for (const label of textLabels) {
    if (!label.text) continue;
    const r = textLabelRotatedBoundingBox(label);
    if (r.width <= 0 || r.height <= 0) continue;
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.width);
    minY = Math.min(minY, r.y);
    maxY = Math.max(maxY, r.y + r.height);
    hasContent = true;
  }

  if (!hasContent || maxX < minX || maxY < minY) return null;
  return {
    x: minX - padding,
    y: minY - padding,
    width: Math.max(1, maxX - minX) + padding * 2,
    height: Math.max(1, maxY - minY) + padding * 2,
  };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distanceSquared(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  let j = polygon.length - 1;
  for (let i = 0; i < polygon.length; i++) {
    const pi = polygon[i];
    const pj = polygon[j];
    if (
      pi.y > point.y !== pj.y > point.y &&
      point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x
    ) {
      inside = !inside;
    }
    j = i;
  }
  return inside;
}

export function pointSegmentDistanceSquared(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const rx = p.x - projX;
  const ry = p.y - projY;
  return rx * rx + ry * ry;
}

function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (o: Point, u: Point, v: Point) =>
    (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function segmentSegmentDistanceSquared(a: Point, b: Point, c: Point, d: Point): number {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistanceSquared(a, c, d),
    pointSegmentDistanceSquared(b, c, d),
    pointSegmentDistanceSquared(c, a, b),
    pointSegmentDistanceSquared(d, a, b)
  );
}

export function eraseStrokes(
  strokes: Stroke[],
  eraser: Stroke,
  mode: EraserMode,
  target: EraseTarget,
  generateNewId: () => string,
  spatialGrid?: SpatialHashGrid
): Stroke[] {
  if (eraser.points.length === 0 || target === 'fill') return strokes;
  const radius = Math.max(eraser.lineWidth / 2, 0.5);
  const radiusSq = radius * radius;
  const eb = strokeBounds(eraser);
  if (!eb) return strokes;
  const eraserBounds = rectInset(eb, -radius, -radius);

  let candidates: Set<number> | null = null;
  if (spatialGrid) {
    spatialGrid.sync(strokes);
    candidates = new Set(spatialGrid.queryIndices(eraserBounds));
  }

  const isTargeted = (s: Stroke) => {
    if (target === 'all') return true;
    if (target === 'pen') return !s.isSharpie && !s.isHighlighter;
    if (target === 'sharpie') return s.isSharpie;
    if (target === 'highlighter') return Boolean(s.isHighlighter);
    return false;
  };

  const eraserSegments: { a: Point; b: Point; minX: number; maxX: number; minY: number; maxY: number }[] =
    eraser.points.length >= 2
      ? eraser.points.slice(0, -1).map((pt, i) => {
          const next = eraser.points[i + 1];
          return {
            a: pt,
            b: next,
            minX: Math.min(pt.x, next.x) - radius,
            maxX: Math.max(pt.x, next.x) + radius,
            minY: Math.min(pt.y, next.y) - radius,
            maxY: Math.max(pt.y, next.y) + radius,
          };
        })
      : [
          {
            a: eraser.points[0],
            b: eraser.points[0],
            minX: eraser.points[0].x - radius,
            maxX: eraser.points[0].x + radius,
            minY: eraser.points[0].y - radius,
            maxY: eraser.points[0].y + radius,
          },
        ];

  const ebMinX = eraserBounds.x;
  const ebMaxX = eraserBounds.x + eraserBounds.width;
  const ebMinY = eraserBounds.y;
  const ebMaxY = eraserBounds.y + eraserBounds.height;

  const pointHit = (p: Point): boolean => {
    if (p.x < ebMinX || p.x > ebMaxX || p.y < ebMinY || p.y > ebMaxY) return false;
    for (let i = 0; i < eraserSegments.length; i++) {
      const seg = eraserSegments[i];
      if (p.x < seg.minX || p.x > seg.maxX || p.y < seg.minY || p.y > seg.maxY) continue;
      if (pointSegmentDistanceSquared(p, seg.a, seg.b) < radiusSq) return true;
    }
    return false;
  };

  const edgeHit = (pa: Point, pb: Point): boolean => {
    const sMinX = pa.x < pb.x ? pa.x : pb.x;
    const sMaxX = pa.x > pb.x ? pa.x : pb.x;
    if (sMaxX < ebMinX || sMinX > ebMaxX) return false;
    const sMinY = pa.y < pb.y ? pa.y : pb.y;
    const sMaxY = pa.y > pb.y ? pa.y : pb.y;
    if (sMaxY < ebMinY || sMinY > ebMaxY) return false;
    for (let i = 0; i < eraserSegments.length; i++) {
      const seg = eraserSegments[i];
      if (sMaxX < seg.minX || sMinX > seg.maxX || sMaxY < seg.minY || sMinY > seg.maxY) continue;
      if (segmentSegmentDistanceSquared(pa, pb, seg.a, seg.b) < radiusSq) return true;
    }
    return false;
  };

  const strokeHit = (pen: Stroke): boolean => {
    const sb = strokeBounds(pen);
    if (!sb || !rectsIntersect(sb, eraserBounds)) return false;
    if (pen.points.length === 1) return pointHit(pen.points[0]);
    for (let i = 0; i < pen.points.length - 1; i++) {
      if (edgeHit(pen.points[i], pen.points[i + 1])) return true;
    }
    return false;
  };

  if (mode === 'full') {
    const kept: Stroke[] = [];
    for (let idx = 0; idx < strokes.length; idx++) {
      const pen = strokes[idx];
      if (candidates && !candidates.has(idx)) {
        kept.push(pen);
        continue;
      }
      if (pen.isEraser || !isTargeted(pen) || !strokeHit(pen)) {
        kept.push(pen);
      }
    }
    return kept;
  }

  const result: Stroke[] = [];
  for (let idx = 0; idx < strokes.length; idx++) {
    const pen = strokes[idx];
    if (candidates && !candidates.has(idx)) {
      result.push(pen);
      continue;
    }
    const sb = strokeBounds(pen);
    if (pen.isEraser || !isTargeted(pen) || !sb || !rectsIntersect(sb, eraserBounds)) {
      result.push(pen);
      continue;
    }

    let segment: Point[] = [];
    for (let i = 0; i < pen.points.length; i++) {
      const pp = pen.points[i];
      const erasedPoint = pointHit(pp);
      const erasedEdge = i > 0 && !erasedPoint && segment.length > 0 && edgeHit(pen.points[i - 1], pp);
      if (erasedPoint || erasedEdge) {
        if (segment.length >= 2) {
          result.push({ ...pen, id: generateNewId(), points: segment, isEraser: false });
        }
        segment = erasedPoint ? [] : [pp];
      } else {
        segment.push(pp);
      }
    }
    if (segment.length >= 2) {
      result.push({ ...pen, id: generateNewId(), points: segment, isEraser: false });
    }
  }
  return result;
}

export function eraseFills(
  fills: FillShape[],
  eraser: Stroke,
  target: EraseTarget
): FillShape[] {
  if (eraser.points.length === 0 || (target !== 'all' && target !== 'fill')) return fills;
  const radius = Math.max(eraser.lineWidth / 2, 0.5);
  const radiusSq = radius * radius;
  const eb = strokeBounds(eraser);
  if (!eb) return fills;
  const eraserBounds = rectInset(eb, -radius, -radius);

  return fills.filter((fill) => {
    const fb = fillBoundingBox(fill);
    if (!fb || !rectsIntersect(fb, eraserBounds)) return true;
    const fMinX = fb.x - radius;
    const fMaxX = fb.x + fb.width + radius;
    const fMinY = fb.y - radius;
    const fMaxY = fb.y + fb.height + radius;
    // Hit if any eraser point falls inside the fill or near any contour edge
    for (const ep of eraser.points) {
      if (ep.x < fMinX || ep.x > fMaxX || ep.y < fMinY || ep.y > fMaxY) continue;
      if (rectContainsPoint(fb, ep)) {
        let inside = false;
        for (const loop of fill.contours) {
          if (loop.length >= 3 && pointInPolygon(ep, loop)) inside = !inside;
        }
        if (inside) return false;
      }
      for (const loop of fill.contours) {
        for (let i = 0; i < loop.length; i++) {
          const a = loop[i];
          const b = loop[(i + 1) % loop.length];
          if (pointSegmentDistanceSquared(ep, a, b) < radiusSq) return false;
        }
      }
    }
    return true;
  });
}

export function resizedRect(
  start: Rect,
  corner: number,
  offset: { width: number; height: number },
  minSize = 10
): Rect | null {
  if (
    start.width <= 0 ||
    start.height <= 0 ||
    !Number.isFinite(start.width) ||
    !Number.isFinite(start.height) ||
    !Number.isFinite(offset.width) ||
    !Number.isFinite(offset.height)
  ) {
    return null;
  }
  const aspect = start.width / start.height;
  const dragX = Math.abs(offset.width) >= Math.abs(offset.height);
  const maxX = start.x + start.width;
  const maxY = start.y + start.height;
  let newRect = start;

  switch (corner) {
    case 0:
      if (dragX) {
        const newW = Math.max(minSize, start.width - offset.width);
        const newH = newW / aspect;
        newRect = { x: maxX - newW, y: maxY - newH, width: newW, height: newH };
      } else {
        const newH = Math.max(minSize, start.height - offset.height);
        const newW = newH * aspect;
        newRect = { x: maxX - newW, y: maxY - newH, width: newW, height: newH };
      }
      break;
    case 1:
      if (dragX) {
        const newW = Math.max(minSize, start.width + offset.width);
        const newH = newW / aspect;
        newRect = { x: start.x, y: maxY - newH, width: newW, height: newH };
      } else {
        const newH = Math.max(minSize, start.height - offset.height);
        const newW = newH * aspect;
        newRect = { x: start.x, y: maxY - newH, width: newW, height: newH };
      }
      break;
    case 2:
      if (dragX) {
        const newW = Math.max(minSize, start.width + offset.width);
        const newH = newW / aspect;
        newRect = { x: start.x, y: start.y, width: newW, height: newH };
      } else {
        const newH = Math.max(minSize, start.height + offset.height);
        const newW = newH * aspect;
        newRect = { x: start.x, y: start.y, width: newW, height: newH };
      }
      break;
    case 3:
      if (dragX) {
        const newW = Math.max(minSize, start.width - offset.width);
        const newH = newW / aspect;
        newRect = { x: maxX - newW, y: start.y, width: newW, height: newH };
      } else {
        const newH = Math.max(minSize, start.height + offset.height);
        const newW = newH * aspect;
        newRect = { x: maxX - newW, y: start.y, width: newW, height: newH };
      }
      break;
    default:
      return null;
  }

  if (
    newRect.width < minSize ||
    newRect.height < minSize ||
    !Number.isFinite(newRect.x) ||
    !Number.isFinite(newRect.y)
  ) {
    return null;
  }
  return newRect;
}

export function normalizeAngle(radians: number): number {
  let a = radians % (2 * Math.PI);
  if (a <= -Math.PI) a += 2 * Math.PI;
  if (a > Math.PI) a -= 2 * Math.PI;
  if (Math.abs(a) < 1e-6) return 0;
  return a;
}

export function rotatePoint(point: Point, pivot: Point, radians: number): Point {
  if (radians === 0) return point;
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  const cosA = Math.cos(radians);
  const sinA = Math.sin(radians);
  return {
    x: pivot.x + dx * cosA - dy * sinA,
    y: pivot.y + dx * sinA + dy * cosA,
  };
}

export function snapRotationAngle(
  radians: number,
  snapToStep: boolean,
  stepRadians = Math.PI / 12,
  cardinalThreshold = (4 * Math.PI) / 180
): { angle: number; snapped: boolean } {
  const normalized = normalizeAngle(radians);
  if (snapToStep && stepRadians > 0) {
    const stepped = Math.round(normalized / stepRadians) * stepRadians;
    return { angle: normalizeAngle(stepped), snapped: true };
  }
  const cardinals = [-Math.PI, -Math.PI / 2, 0, Math.PI / 2, Math.PI];
  for (const c of cardinals) {
    if (Math.abs(normalized - c) <= cardinalThreshold) {
      return { angle: normalizeAngle(c), snapped: true };
    }
  }
  return { angle: normalized, snapped: false };
}

export function recognizeShape(points: Point[]): Point[] | null {
  if (points.length < 6) return null;
  const first = points[0];
  const last = points[points.length - 1];

  let minX = first.x;
  let maxX = first.x;
  let minY = first.y;
  let maxY = first.y;
  let totalLength = 0;

  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    totalLength += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const diag = Math.hypot(width, height);
  if (diag < 28 || totalLength < 28) return null;

  const endDist = Math.hypot(last.x - first.x, last.y - first.y);

  // 1. Straight line check
  if (endDist >= 28 && totalLength <= endDist * 1.18) {
    const ldx = last.x - first.x;
    const ldy = last.y - first.y;
    const lenSq = Math.max(ldx * ldx + ldy * ldy, 1e-6);
    let maxDev = 0;
    for (const p of points) {
      const t = Math.min(Math.max(((p.x - first.x) * ldx + (p.y - first.y) * ldy) / lenSq, 0), 1);
      const projX = first.x + t * ldx;
      const projY = first.y + t * ldy;
      const d = Math.hypot(p.x - projX, p.y - projY);
      if (d > maxDev) maxDev = d;
    }
    if (maxDev / endDist < 0.085) {
      const steps = 16;
      const out: Point[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        out.push({ x: first.x + (last.x - first.x) * t, y: first.y + (last.y - first.y) * t });
      }
      return out;
    }
  }

  // Closed shape threshold
  const isClosed = endDist <= Math.max(36, diag * 0.28);
  if (!isClosed || width < 18 || height < 18) return null;

  // 2. Circle / Ellipse check
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = width / 2;
  const ry = height / 2;
  let radialErrSum = 0;
  for (const p of points) {
    const nx = (p.x - cx) / rx;
    const ny = (p.y - cy) / ry;
    radialErrSum += Math.abs(Math.hypot(nx, ny) - 1.0);
  }
  if (radialErrSum / points.length < 0.14) {
    const aspect = rx / ry;
    const finalRx = aspect > 0.85 && aspect < 1.18 ? (rx + ry) / 2 : rx;
    const finalRy = aspect > 0.85 && aspect < 1.18 ? (rx + ry) / 2 : ry;
    const segments = 64;
    const out: Point[] = [];
    for (let i = 0; i <= segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      out.push({ x: cx + Math.cos(angle) * finalRx, y: cy + Math.sin(angle) * finalRy });
    }
    return out;
  }

  // 3. Axis-aligned Rectangle check
  let edgeErrSum = 0;
  for (const p of points) {
    const dMin = Math.min(
      Math.abs(p.x - minX),
      Math.abs(p.x - maxX),
      Math.abs(p.y - minY),
      Math.abs(p.y - maxY)
    );
    edgeErrSum += dMin;
  }
  const perimeter = 2 * (width + height);
  if (
    edgeErrSum / points.length / diag < 0.085 &&
    totalLength >= perimeter * 0.78 &&
    totalLength <= perimeter * 1.35
  ) {
    const corners: Point[] = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: minX, y: minY },
    ];
    const dense: Point[] = [];
    const stepsPerEdge = 8;
    for (let e = 0; e < 4; e++) {
      const a = corners[e];
      const b = corners[e + 1];
      for (let s = 0; s < stepsPerEdge; s++) {
        const t = s / stepsPerEdge;
        dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    dense.push(corners[0]);
    return dense;
  }

  return null;
}

export function paddedBoundingPolygon(rect: Rect): Point[] {
  if (rect.width <= 0 || rect.height <= 0) return [];
  const r = Math.min(8, rect.width * 0.25, rect.height * 0.25);
  const minX = rect.x;
  const minY = rect.y;
  const maxX = rect.x + rect.width;
  const maxY = rect.y + rect.height;
  return [
    { x: minX + r, y: minY },
    { x: maxX - r, y: minY },
    { x: maxX, y: minY + r },
    { x: maxX, y: maxY - r },
    { x: maxX - r, y: maxY },
    { x: minX + r, y: maxY },
    { x: minX, y: maxY - r },
    { x: minX, y: minY + r },
    { x: minX + r, y: minY },
  ];
}
