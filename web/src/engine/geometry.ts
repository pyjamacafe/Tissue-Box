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
import {
  ensureTissueCoreSync,
  isTissueCoreInitialized,
  WasmSpatialHashGrid,
  wasm_constrain_shape_end,
  wasm_erase_fills_kept_indices,
  wasm_erase_strokes_ops,
  wasm_erase_strokes_ops_with_grid,
  wasm_normalize_angle,
  wasm_point_in_polygon,
  wasm_recognize_shape,
  wasm_resized_free_rect,
  wasm_resized_rect,
  wasm_segment_segment_distance_squared,
  wasm_simplify_rdp,
  wasm_smooth_catmull_rom,
  wasm_smooth_stroke_points,
  wasm_snap_rotation_angle,
  wasm_stroke_bounds,
} from '../wasm/tissueCore';

function flattenPoints(points: Point[]): Float64Array {
  const flat = new Float64Array(points.length * 2);
  for (let i = 0; i < points.length; i++) {
    flat[i * 2] = points[i].x;
    flat[i * 2 + 1] = points[i].y;
  }
  return flat;
}

function unflattenPoints(flat: Float64Array): Point[] {
  const count = flat.length >>> 1;
  const out: Point[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = { x: flat[i * 2], y: flat[i * 2 + 1] };
  }
  return out;
}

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

/** 2D uniform-grid spatial hash backed by the shared Rust `tissue-core` WASM grid. */
export class SpatialHashGrid {
  readonly cellSize: number;
  private wasmGrid: WasmSpatialHashGrid | null = null;
  private indexedCount = 0;
  private firstId: string | null = null;
  private lastId: string | null = null;

  constructor(cellSize = 256) {
    this.cellSize = Math.max(cellSize, 32);
  }

  private ensureWasmGrid(): WasmSpatialHashGrid {
    if (!this.wasmGrid) {
      ensureTissueCoreSync();
      this.wasmGrid = new WasmSpatialHashGrid(this.cellSize);
    }
    return this.wasmGrid;
  }

  dispose(): void {
    if (this.wasmGrid) {
      this.wasmGrid.free();
      this.wasmGrid = null;
    }
    this.indexedCount = 0;
    this.firstId = null;
    this.lastId = null;
  }

  getBounds(index: number): Rect | null {
    if (index < 0 || index >= this.indexedCount || !this.wasmGrid) return null;
    const arr = this.wasmGrid.bounds_at(index);
    if (arr.length < 4) return null;
    return { x: arr[0], y: arr[1], width: arr[2], height: arr[3] };
  }

  sync(strokes: Stroke[]): void {
    const first = strokes[0]?.id ?? null;
    const last = strokes[strokes.length - 1]?.id ?? null;
    if (strokes.length === this.indexedCount && first === this.firstId && last === this.lastId) {
      return;
    }

    if (
      strokes.length > this.indexedCount &&
      this.indexedCount > 0 &&
      first === this.firstId &&
      strokes[this.indexedCount - 1].id === this.lastId
    ) {
      const added = strokes.length - this.indexedCount;
      const flat = new Float64Array(added * 4);
      for (let i = 0; i < added; i++) {
        const b = strokeBounds(strokes[this.indexedCount + i]);
        const off = i * 4;
        if (b) {
          flat[off] = b.x;
          flat[off + 1] = b.y;
          flat[off + 2] = b.width;
          flat[off + 3] = b.height;
        }
      }
      this.ensureWasmGrid().append_flat(flat);
      this.indexedCount = strokes.length;
      this.lastId = last;
      return;
    }

    this.rebuild(strokes);
  }

  rebuild(strokes: Stroke[]): void {
    if (strokes.length === 0) {
      this.wasmGrid?.invalidate();
      this.indexedCount = 0;
      this.firstId = null;
      this.lastId = null;
      return;
    }
    const flat = new Float64Array(strokes.length * 4);
    for (let i = 0; i < strokes.length; i++) {
      const b = strokeBounds(strokes[i]);
      const off = i * 4;
      if (b) {
        flat[off] = b.x;
        flat[off + 1] = b.y;
        flat[off + 2] = b.width;
        flat[off + 3] = b.height;
      }
    }
    this.ensureWasmGrid().rebuild_flat(flat);
    this.indexedCount = strokes.length;
    this.firstId = strokes[0]?.id ?? null;
    this.lastId = strokes[strokes.length - 1]?.id ?? null;
  }

  invalidate(): void {
    this.wasmGrid?.invalidate();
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
      this.indexedCount === 0 ||
      !this.wasmGrid
    ) {
      return [];
    }
    const indices = this.wasmGrid.query_indices(rect.x, rect.y, rect.width, rect.height);
    return Array.from(indices);
  }

  /** @internal */
  getWasmGrid(): WasmSpatialHashGrid {
    return this.ensureWasmGrid();
  }
}

export function simplifyRDP(points: Point[], tolerance = 0.3): Point[] {
  if (points.length <= 2 || tolerance <= 0) return points;
  ensureTissueCoreSync();
  return unflattenPoints(wasm_simplify_rdp(flattenPoints(points), tolerance));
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
  if (isTissueCoreInitialized()) {
    return unflattenPoints(wasm_smooth_catmull_rom(flattenPoints(points)));
  }

  // 1. Light, corner-preserving, spacing-aware 3-point filter (endpoints pinned)
  const smoothed: Point[] = new Array(n);
  smoothed[0] = points[0];
  smoothed[n - 1] = points[n - 1];

  const cosSharp = Math.cos((72 * Math.PI) / 180);
  const cosGentle = Math.cos((25 * Math.PI) / 180);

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

    const distRatio = Math.max(d1, d2) / Math.min(d1, d2);
    const ratioFactor = Math.max(0, Math.min(1, (4.5 - distRatio) / 2.3));
    const cosTheta = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (d1 * d2)));
    // Corner preservation: 0 smoothing at sharp bends (>=72°), smoothly ramping to 1 on curves (<=25°)
    const cornerFactor = Math.max(0, Math.min(1, (cosTheta - cosSharp) / (cosGentle - cosSharp)));
    // Spacing awareness: full smoothing up to 12pt, gently easing down to 0.35 on fast strokes
    const avgDist = (d1 + d2) * 0.5;
    const spacingFactor = Math.max(0.35, Math.min(1, 1 - (avgDist - 12) / 24));
    const w = 0.25 * cornerFactor * ratioFactor * spacingFactor;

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
  const cornerTangentCos = Math.cos((78 * Math.PI) / 180);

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
    const maxHandleLen = segLen * 0.38;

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

/**
 * Shrink-free corner-preserving Taubin polyline smoother with strictly pinned endpoints
 * and spacing/ratio guards. Delegates to Rust/WASM when initialized.
 *
 * Recalibrated slider scale (`amount` clamped to `[0, 1]`):
 * - `0.0` maps to previous `0.5` baseline (2 passes: `lambda = 0.24, mu = -0.16`).
 * - `0.5` maps to previous `1.0` level (2 passes: `lambda = 0.48, mu = -0.32`).
 * - `0.5..1.0` adds up to 14 zero-overshoot shrink-free Taubin passes (`lambda = 0.45, mu = -0.45`).
 */
export function smoothStrokePoints(points: Point[], amount: number): Point[] {
  const n = points.length;
  if (n < 4 || !Number.isFinite(amount)) return points;
  if (isTissueCoreInitialized()) {
    return unflattenPoints(wasm_smooth_stroke_points(flattenPoints(points), amount));
  }

  const s = Math.max(0, Math.min(1, amount));
  const base = Math.min(0.5 + s, 1.0);
  const cosSharp = Math.cos((70 * Math.PI) / 180);
  const cosGentle = Math.cos((20 * Math.PI) / 180);
  const lockWeight = new Float64Array(n);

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
    if (!(d1 >= 1e-4 && d2 >= 1e-4 && Number.isFinite(d1) && Number.isFinite(d2))) continue;
    const cosTheta = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (d1 * d2)));
    const cornerF = Math.max(0, Math.min(1, (cosTheta - cosSharp) / (cosGentle - cosSharp)));
    const distRatio = Math.max(d1, d2) / Math.min(d1, d2);
    const ratioF = Math.max(0, Math.min(1, (4.0 - distRatio) / 2.0));
    const avgD = 0.5 * (d1 + d2);
    const sparseF = Math.max(0, Math.min(1, (44.0 - avgD) / 16.0));
    lockWeight[i] = cornerF * ratioF * sparseF;
  }

  let cur: Point[] = points.map((p) => ({ x: p.x, y: p.y }));
  let nextBuf: Point[] = cur.map((p) => ({ x: p.x, y: p.y }));

  const applyTaubinPass = (lambda: number, mu: number) => {
    for (const k of [lambda, mu]) {
      nextBuf[0] = points[0];
      nextBuf[n - 1] = points[n - 1];
      for (let i = 1; i < n - 1; i++) {
        const w = lockWeight[i] * k;
        if (Math.abs(w) <= 1e-6) {
          nextBuf[i] = cur[i];
        } else {
          const mx = 0.5 * (cur[i - 1].x + cur[i + 1].x);
          const my = 0.5 * (cur[i - 1].y + cur[i + 1].y);
          nextBuf[i] = {
            x: cur[i].x + w * (mx - cur[i].x),
            y: cur[i].y + w * (my - cur[i].y),
          };
        }
      }
      const tmp = cur;
      cur = nextBuf;
      nextBuf = tmp;
    }
  };

  const baseLambda = 0.48 * base;
  const baseMu = -0.32 * base;
  for (let pass = 0; pass < 2; pass++) {
    applyTaubinPass(baseLambda, baseMu);
  }

  if (s > 0.5) {
    const extra = (s - 0.5) * 2.0;
    const total = extra * 14.0;
    const full = Math.floor(total);
    const rem = total - full;
    for (let pass = 0; pass < full; pass++) {
      applyTaubinPass(0.45, -0.45);
    }
    if (rem > 1e-4) {
      applyTaubinPass(0.45 * rem, -0.45 * rem);
    }
  }
  return cur;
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
  ensureTissueCoreSync();
  const arr = wasm_stroke_bounds(flattenPoints(pts), stroke.lineWidth, Boolean(stroke.isSharpie));
  if (arr.length < 4) return null;
  const bounds: Rect = { x: arr[0], y: arr[1], width: arr[2], height: arr[3] };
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

/** Returns whether `point` lies near the perimeter/outline of `shape` (ignoring `isFilled`). */
export function shapeOutlineContainsPoint(
  shape: CanvasShape,
  point: Point,
  tolerance = 10
): boolean {
  return shapeContainsPoint({ ...shape, isFilled: false }, point, tolerance);
}

export function constrainShapeEnd(start: Point, end: Point, kind: ShapeKind): Point {
  ensureTissueCoreSync();
  const out = wasm_constrain_shape_end(start.x, start.y, end.x, end.y, isLineLikeShape(kind));
  return { x: out[0], y: out[1] };
}

export function resizedFreeRect(
  start: Rect,
  corner: number,
  offset: { width: number; height: number },
  minSize = 10,
  lockAspect = false
): Rect | null {
  ensureTissueCoreSync();
  const out = wasm_resized_free_rect(
    start.x,
    start.y,
    start.width,
    start.height,
    corner,
    offset.width,
    offset.height,
    minSize,
    lockAspect
  );
  if (out.length < 4) return null;
  return { x: out[0], y: out[1], width: out[2], height: out[3] };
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
  ensureTissueCoreSync();
  return wasm_point_in_polygon(point.x, point.y, flattenPoints(polygon));
}

export function pointSegmentDistanceSquared(p: Point, a: Point, b: Point): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq <= 1e-12) return apx * apx + apy * apy;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq));
  const dx = p.x - (a.x + abx * t);
  const dy = p.y - (a.y + aby * t);
  return dx * dx + dy * dy;
}

export function segmentSegmentDistanceSquared(a: Point, b: Point, c: Point, d: Point): number {
  ensureTissueCoreSync();
  return wasm_segment_segment_distance_squared(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y);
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
  ensureTissueCoreSync();

  if (spatialGrid) {
    spatialGrid.sync(strokes);
  }

  let totalPts = 0;
  for (let i = 0; i < strokes.length; i++) totalPts += strokes[i].points.length;
  const flatPts = new Float64Array(totalPts * 2);
  const ptCounts = new Uint32Array(strokes.length);
  const widths = new Float64Array(strokes.length);
  const flags = new Uint8Array(strokes.length);
  let ptr = 0;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    ptCounts[i] = s.points.length;
    widths[i] = s.lineWidth;
    let f = 0;
    if (s.isEraser) f |= 1;
    if (s.isSharpie) f |= 2;
    if (s.isHighlighter) f |= 4;
    flags[i] = f;
    for (let p = 0; p < s.points.length; p++) {
      flatPts[ptr++] = s.points[p].x;
      flatPts[ptr++] = s.points[p].y;
    }
  }

  const eraserFlat = flattenPoints(eraser.points);
  const modeCode = mode === 'full' ? 1 : 0;
  const targetCode =
    target === 'pen'
      ? 1
      : target === 'sharpie'
        ? 2
        : target === 'highlighter'
          ? 3
          : 0;

  const ops = spatialGrid
    ? wasm_erase_strokes_ops_with_grid(
        flatPts,
        ptCounts,
        widths,
        flags,
        eraserFlat,
        eraser.lineWidth,
        modeCode,
        targetCode,
        spatialGrid.getWasmGrid()
      )
    : wasm_erase_strokes_ops(
        flatPts,
        ptCounts,
        widths,
        flags,
        eraserFlat,
        eraser.lineWidth,
        modeCode,
        targetCode
      );

  const result: Stroke[] = [];
  let cursor = 0;
  while (cursor + 1 < ops.length) {
    const origIdx = ops[cursor] | 0;
    const opType = ops[cursor + 1] | 0;
    cursor += 2;
    const orig = strokes[origIdx];
    if (!orig) break;
    if (opType === 0) {
      result.push(orig);
    } else {
      const count = ops[cursor++] | 0;
      const pts: Point[] = new Array(count);
      for (let i = 0; i < count; i++) {
        pts[i] = { x: ops[cursor++], y: ops[cursor++] };
      }
      result.push({ ...orig, id: generateNewId(), points: pts, isEraser: false });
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
  ensureTissueCoreSync();

  const fillContourCounts = new Uint32Array(fills.length);
  let totalContours = 0;
  let totalPts = 0;
  for (let i = 0; i < fills.length; i++) {
    const contours = fills[i].contours;
    fillContourCounts[i] = contours.length;
    totalContours += contours.length;
    for (let c = 0; c < contours.length; c++) totalPts += contours[c].length;
  }

  const contourPtCounts = new Uint32Array(totalContours);
  const flatPts = new Float64Array(totalPts * 2);
  let cOff = 0;
  let pOff = 0;
  for (let i = 0; i < fills.length; i++) {
    const contours = fills[i].contours;
    for (let c = 0; c < contours.length; c++) {
      const loop = contours[c];
      contourPtCounts[cOff++] = loop.length;
      for (let p = 0; p < loop.length; p++) {
        flatPts[pOff++] = loop[p].x;
        flatPts[pOff++] = loop[p].y;
      }
    }
  }

  const targetCode = target === 'fill' ? 4 : 0;
  const keptIndices = wasm_erase_fills_kept_indices(
    flatPts,
    contourPtCounts,
    fillContourCounts,
    flattenPoints(eraser.points),
    eraser.lineWidth,
    targetCode
  );
  const out: FillShape[] = new Array(keptIndices.length);
  for (let i = 0; i < keptIndices.length; i++) {
    out[i] = fills[keptIndices[i]];
  }
  return out;
}

export function resizedRect(
  start: Rect,
  corner: number,
  offset: { width: number; height: number },
  minSize = 10
): Rect | null {
  ensureTissueCoreSync();
  const out = wasm_resized_rect(
    start.x,
    start.y,
    start.width,
    start.height,
    corner,
    offset.width,
    offset.height,
    minSize
  );
  if (out.length < 4) return null;
  return { x: out[0], y: out[1], width: out[2], height: out[3] };
}

export function normalizeAngle(radians: number): number {
  ensureTissueCoreSync();
  return wasm_normalize_angle(radians);
}

export function rotatePoint(point: Point, pivot: Point, radians: number): Point {
  if (radians === 0) return point;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  return {
    x: pivot.x + dx * cos - dy * sin,
    y: pivot.y + dx * sin + dy * cos,
  };
}

export function snapRotationAngle(
  radians: number,
  snapToStep: boolean,
  stepRadians = Math.PI / 12,
  cardinalThreshold = (4 * Math.PI) / 180
): { angle: number; snapped: boolean } {
  ensureTissueCoreSync();
  const out = wasm_snap_rotation_angle(radians, snapToStep, stepRadians, cardinalThreshold);
  return { angle: out[0], snapped: out[1] !== 0 };
}

export function recognizeShape(points: Point[]): Point[] | null {
  if (points.length < 6) return null;
  ensureTissueCoreSync();
  const out = wasm_recognize_shape(flattenPoints(points));
  return out.length > 0 ? unflattenPoints(out) : null;
}

/**
 * Returns the dot center when `points` represents a single-point tap (or <0.5px micro-jitter),
 * or `null` when it forms a multi-point path.
 */
export function singleDotCenter(points: Point[]): Point | null {
  if (points.length === 0) return null;
  if (points.length === 1) return points[0];
  const first = points[0];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - first.x;
    const dy = points[i].y - first.y;
    if (dx * dx + dy * dy >= 0.25) return null;
  }
  return first;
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

export const PINCH_ZOOM_INTENT_THRESHOLD = 0.06;

/** Returns true once a 2-finger pinch diverges enough from the initial span to indicate zoom intent rather than 2-finger pan. */
export function isIntentionalPinchZoom(cumulativeRatio: number): boolean {
  return Math.abs(cumulativeRatio - 1) >= PINCH_ZOOM_INTENT_THRESHOLD;
}
