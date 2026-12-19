import type { Point, Tool } from '../types/model';

export const TOOL_SHADOW_DEFAULT_AZIMUTH = 0.68; // ~39 deg natural right-handed down-right angle
export const TOOL_SHADOW_DEFAULT_ALTITUDE = 0.72; // ~41 deg tilt
export const TOOL_SHADOW_SPRITE_WIDTH = 208;
export const TOOL_SHADOW_SPRITE_HEIGHT = 96;
export const TOOL_SHADOW_TIP_X = 28;
export const TOOL_SHADOW_TIP_Y = 48;
export const TOOL_SHADOW_FOCUS_BUCKETS = 4;

export type ShadowBearingTool = 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'eraser';

export interface ToolPointerShadowLayout {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  focusBucket: number;
}

export interface PointerAngleInput {
  pointerType: string;
  tiltX?: number;
  tiltY?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
}

export function supportsToolPointerShadow(tool: Tool): tool is ShadowBearingTool {
  return (
    tool === 'pen' ||
    tool === 'sharpie' ||
    tool === 'highlighter' ||
    tool === 'fill' ||
    tool === 'eraser'
  );
}

/**
 * Extracts hardware azimuth/altitude angles from Pointer Events (Apple Pencil / stylus),
 * falling back to natural right-handed Freeform defaults for mouse / non-tilt input.
 */
export function anglesFromPointerEvent(e: PointerAngleInput): { azimuth: number; altitude: number } {
  if (e.pointerType !== 'pen') {
    return {
      azimuth: TOOL_SHADOW_DEFAULT_AZIMUTH,
      altitude: TOOL_SHADOW_DEFAULT_ALTITUDE,
    };
  }

  // Prefer W3C Pointer Events Level 3 altitudeAngle / azimuthAngle when provided.
  if (
    typeof e.altitudeAngle === 'number' &&
    typeof e.azimuthAngle === 'number' &&
    Number.isFinite(e.altitudeAngle) &&
    Number.isFinite(e.azimuthAngle) &&
    e.altitudeAngle > 0
  ) {
    const az = e.altitudeAngle < 1.52 ? e.azimuthAngle : TOOL_SHADOW_DEFAULT_AZIMUTH;
    return { azimuth: az, altitude: e.altitudeAngle };
  }

  // Fall back to tiltX / tiltY (degrees, -90..90).
  const tx = e.tiltX ?? 0;
  const ty = e.tiltY ?? 0;
  const mag = Math.hypot(tx, ty);
  if (mag < 1.5) {
    return {
      azimuth: TOOL_SHADOW_DEFAULT_AZIMUTH,
      altitude: TOOL_SHADOW_DEFAULT_ALTITUDE,
    };
  }
  const rad = Math.PI / 180;
  const tanX = Math.tan(Math.max(-85, Math.min(85, tx)) * rad);
  const tanY = Math.tan(Math.max(-85, Math.min(85, ty)) * rad);
  const azimuth = Math.atan2(tanY, tanX);
  const altitude = Math.atan(1 / Math.max(Math.hypot(tanX, tanY), 1e-4));
  return { azimuth, altitude };
}

export function computeToolPointerShadowLayout(
  tip: Point,
  azimuthAngle: number,
  altitudeAngle: number,
  zOffset: number
): ToolPointerShadowLayout {
  const z = Math.min(Math.max(zOffset, 0), 1);
  const alt = Math.min(Math.max(altitudeAngle, 0.12), Math.PI / 2);

  let effAzimuth = azimuthAngle;
  if (alt > 1.48) {
    const t = Math.min(Math.max((alt - 1.48) / (Math.PI / 2 - 1.48), 0), 1);
    effAzimuth = azimuthAngle + (TOOL_SHADOW_DEFAULT_AZIMUTH - azimuthAngle) * t;
  }

  const scaleX = Math.min(Math.max(0.42 + 0.72 * Math.cos(alt), 0.42), 1.14);
  const scaleY = 1.0 + z * 0.22;
  const tipOffset = z * 11.0;
  const opacity = Math.max(0.48, 1.0 - z * 0.52);
  const maxBucket = Math.max(TOOL_SHADOW_FOCUS_BUCKETS - 1, 1);
  const focusBucket = Math.min(maxBucket, Math.max(0, Math.round(z * maxBucket)));

  return {
    x: tip.x + Math.cos(effAzimuth) * tipOffset,
    y: tip.y + Math.sin(effAzimuth) * tipOffset,
    rotation: effAzimuth,
    scaleX,
    scaleY,
    opacity,
    focusBucket,
  };
}

const spriteCache = new Map<string, HTMLCanvasElement>();

function traceSilhouette(ctx: CanvasRenderingContext2D, tool: ShadowBearingTool): void {
  const tx = TOOL_SHADOW_TIP_X;
  const cy = TOOL_SHADOW_TIP_Y;
  ctx.beginPath();

  switch (tool) {
    case 'pen':
      ctx.moveTo(tx, cy - 1.2);
      ctx.quadraticCurveTo(tx, cy - 1.5, tx + 1.2, cy - 1.5);
      ctx.lineTo(tx + 30, cy - 9.0);
      ctx.lineTo(tx + 158, cy - 10.5);
      ctx.arc(tx + 158, cy, 10.5, -Math.PI / 2, Math.PI / 2, false);
      ctx.lineTo(tx + 30, cy + 9.0);
      ctx.lineTo(tx + 1.2, cy + 1.5);
      ctx.quadraticCurveTo(tx, cy + 1.5, tx, cy + 1.2);
      ctx.closePath();
      break;

    case 'sharpie':
      ctx.moveTo(tx, cy - 1.8);
      ctx.quadraticCurveTo(tx + 1.5, cy - 3.2, tx + 6, cy - 3.2);
      ctx.bezierCurveTo(tx + 13, cy - 3.2, tx + 16, cy - 11.5, tx + 22, cy - 11.5);
      ctx.lineTo(tx + 154, cy - 12.5);
      ctx.arc(tx + 154, cy, 12.5, -Math.PI / 2, Math.PI / 2, false);
      ctx.lineTo(tx + 22, cy + 11.5);
      ctx.bezierCurveTo(tx + 16, cy + 11.5, tx + 13, cy + 3.2, tx + 6, cy + 3.2);
      ctx.quadraticCurveTo(tx + 1.5, cy + 3.2, tx, cy + 1.8);
      ctx.closePath();
      break;

    case 'highlighter':
      ctx.moveTo(tx, cy - 7.5);
      ctx.lineTo(tx + 7, cy + 7.5);
      ctx.lineTo(tx + 18, cy + 13.5);
      ctx.lineTo(tx + 156, cy + 15.0);
      ctx.arc(tx + 156, cy, 15.0, Math.PI / 2, -Math.PI / 2, true);
      ctx.lineTo(tx + 18, cy - 13.5);
      ctx.closePath();
      break;

    case 'fill':
      ctx.moveTo(tx, cy);
      ctx.bezierCurveTo(tx + 14, cy - 2.5, tx + 22, cy - 11.0, tx + 38, cy - 11.0);
      ctx.lineTo(tx + 118, cy - 12.0);
      ctx.arc(tx + 118, cy, 12.0, -Math.PI / 2, Math.PI / 2, false);
      ctx.lineTo(tx + 38, cy + 11.0);
      ctx.bezierCurveTo(tx + 22, cy + 11.0, tx + 14, cy + 2.5, tx, cy);
      ctx.closePath();
      break;

    case 'eraser': {
      const r = 6.0;
      const x0 = tx - 2;
      const x1 = tx + 108;
      ctx.moveTo(x0 + r, cy - 12.5);
      ctx.lineTo(x1 - r, cy - 13.5);
      ctx.quadraticCurveTo(x1, cy - 13.5, x1, cy - 13.5 + r);
      ctx.lineTo(x1, cy + 13.5 - r);
      ctx.quadraticCurveTo(x1, cy + 13.5, x1 - r, cy + 13.5);
      ctx.lineTo(x0 + r, cy + 12.5);
      ctx.quadraticCurveTo(x0, cy + 12.5, x0, cy + 12.5 - r);
      ctx.lineTo(x0, cy - 12.5 + r);
      ctx.quadraticCurveTo(x0, cy - 12.5, x0 + r, cy - 12.5);
      ctx.closePath();
      break;
    }
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(Math.max((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0), 1);
  return t * t * (3 - 2 * t);
}

/**
 * Generates ONE smooth continuous variable-radius Gaussian shadow sprite via 3-pass separable
 * 1D prefix-sum box blur — zero overlapping shapes, zero seams, zero double edges.
 */
function getOrCreateSprite(
  tool: ShadowBearingTool,
  isDarkSurface: boolean,
  focusBucket: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const clampedBucket = Math.min(Math.max(focusBucket, 0), TOOL_SHADOW_FOCUS_BUCKETS - 1);
  const key = `${tool}:${isDarkSurface ? 'd' : 'l'}:${clampedBucket}`;
  const cached = spriteCache.get(key);
  if (cached) return cached;

  const scale = 2;
  const width = TOOL_SHADOW_SPRITE_WIDTH * scale;   // 416
  const height = TOOL_SHADOW_SPRITE_HEIGHT * scale; // 192
  const pixelCount = width * height;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.save();
  ctx.scale(scale, scale);
  traceSilhouette(ctx, tool);
  ctx.fillStyle = '#000';
  ctx.fill();
  ctx.restore();

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const src = new Float32Array(pixelCount);
  const dst = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    src[i] = data[i * 4 + 3] / 255;
  }

  const maxBucket = Math.max(TOOL_SHADOW_FOCUS_BUCKETS - 1, 1);
  const zNorm = clampedBucket / maxBucket;
  const tipRadius = 2.0 + zNorm * 7.5;
  const tailRadius = 22.0 + zNorm * 10.0;
  const tipXPx = TOOL_SHADOW_TIP_X * scale;
  const spanPx = Math.max(width - tipXPx, 1);

  const colRadii = new Int32Array(width);
  const colT = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const t = Math.min(Math.max((x - tipXPx) / spanPx, 0), 1);
    colT[x] = t;
    colRadii[x] = Math.max(1, Math.round(tipRadius + (tailRadius - tipRadius) * Math.pow(t, 1.35)));
  }

  const hPrefix = new Float32Array(width + 1);
  const vPrefix = new Float32Array(height + 1);

  for (let pass = 0; pass < 3; pass++) {
    // Horizontal prefix-sum variable-radius blur
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      hPrefix[0] = 0;
      for (let x = 0; x < width; x++) {
        hPrefix[x + 1] = hPrefix[x] + src[rowOff + x];
      }
      for (let x = 0; x < width; x++) {
        const r = colRadii[x];
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(width - 1, x + r);
        dst[rowOff + x] = (hPrefix[x1 + 1] - hPrefix[x0]) / (x1 - x0 + 1);
      }
    }
    // Vertical prefix-sum variable-radius blur
    for (let x = 0; x < width; x++) {
      const r = colRadii[x];
      vPrefix[0] = 0;
      for (let y = 0; y < height; y++) {
        vPrefix[y + 1] = vPrefix[y] + dst[y * width + x];
      }
      for (let y = 0; y < height; y++) {
        const y0 = Math.max(0, y - r);
        const y1 = Math.min(height - 1, y + r);
        src[y * width + x] = (vPrefix[y1 + 1] - vPrefix[y0]) / (y1 - y0 + 1);
      }
    }
  }

  const baseAlpha = isDarkSurface ? 0.56 : 0.34;
  const peakAlpha = baseAlpha * (1.0 - zNorm * 0.22);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const fade = 1.0 - smoothstep(0.45, 1.0, colT[x]);
      const a = Math.min(Math.max(src[rowOff + x] * fade * peakAlpha, 0), 1);
      const p = (rowOff + x) * 4;
      data[p] = 0;
      data[p + 1] = 0;
      data[p + 2] = 0;
      data[p + 3] = Math.round(a * 255);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  spriteCache.set(key, canvas);
  return canvas;
}

export interface DrawToolShadowOptions {
  tip: Point;
  tool: Tool;
  isDarkSurface: boolean;
  azimuth: number;
  altitude: number;
  zOffset: number;
  nibPreviewColor?: string;
  nibPreviewDiameter?: number;
  showNibDot?: boolean;
}

export function drawFreeformToolShadow(
  ctx: CanvasRenderingContext2D,
  opts: DrawToolShadowOptions
): void {
  if (!supportsToolPointerShadow(opts.tool)) return;
  const layout = computeToolPointerShadowLayout(
    opts.tip,
    opts.azimuth,
    opts.altitude,
    opts.zOffset
  );
  const sprite = getOrCreateSprite(opts.tool, opts.isDarkSurface, layout.focusBucket);
  if (!sprite) return;

  ctx.save();
  ctx.translate(layout.x, layout.y);
  ctx.rotate(layout.rotation);
  ctx.scale(layout.scaleX, layout.scaleY);
  ctx.globalAlpha = layout.opacity;
  ctx.drawImage(
    sprite,
    -TOOL_SHADOW_TIP_X,
    -TOOL_SHADOW_TIP_Y,
    TOOL_SHADOW_SPRITE_WIDTH,
    TOOL_SHADOW_SPRITE_HEIGHT
  );
  ctx.restore();

  if (opts.showNibDot && opts.tool !== 'eraser' && opts.nibPreviewColor) {
    const diam = Math.min(Math.max(opts.nibPreviewDiameter ?? 6, 4), 22);
    ctx.save();
    ctx.globalAlpha = Math.max(0.45, 0.92 - Math.min(Math.max(opts.zOffset, 0), 1) * 0.4);
    ctx.beginPath();
    ctx.arc(opts.tip.x, opts.tip.y, diam / 2, 0, Math.PI * 2);
    ctx.fillStyle = opts.nibPreviewColor;
    ctx.fill();
    ctx.strokeStyle = opts.isDarkSurface
      ? 'rgba(255, 255, 255, 0.45)'
      : 'rgba(0, 0, 0, 0.25)';
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.restore();
  }
}
