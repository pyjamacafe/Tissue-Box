export interface PanOverscanLayout {
  marginX: number;
  marginY: number;
  pixelWidth: number;
  pixelHeight: number;
  effectiveDpr: number;
  reanchorThresholdX: number;
  reanchorThresholdY: number;
}

const HARD_CANVAS_DIM_CAP = 8192;

export function shouldUsePanSnapshot(opts: {
  visibleStrokeCount: number;
  shapeCount: number;
  fillCount: number;
  imageCount: number;
  textCount: number;
  isPDFMode: boolean;
  threshold?: number;
  visiblePointCount?: number;
}): boolean {
  if (opts.isPDFMode || opts.imageCount >= 6 || (opts.visiblePointCount ?? 0) >= 3000) {
    return true;
  }
  const threshold = opts.threshold ?? 250;
  const weightedCost =
    opts.visibleStrokeCount +
    opts.shapeCount * 2 +
    opts.fillCount * 3 +
    opts.textCount * 2 +
    opts.imageCount * 25;
  return weightedCost > threshold;
}

export function computePanOverscanLayout(
  viewWidth: number,
  viewHeight: number,
  dpr: number,
  preferredMargin = 256,
  maxPixels = 4096
): PanOverscanLayout | null {
  if (
    !Number.isFinite(viewWidth) ||
    !Number.isFinite(viewHeight) ||
    !Number.isFinite(dpr) ||
    viewWidth <= 0 ||
    viewHeight <= 0 ||
    dpr <= 0 ||
    maxPixels <= 0
  ) {
    return null;
  }

  const safeDpr = Math.min(Math.max(dpr, 1), 3);
  const effectiveMaxPixels = Math.max(
    maxPixels,
    Math.max(viewWidth, viewHeight) > 3500 ? 6144 : maxPixels
  );

  let marginX = Math.min(preferredMargin, Math.max(64, Math.ceil(viewWidth * 0.3)));
  let marginY = Math.min(preferredMargin, Math.max(64, Math.ceil(viewHeight * 0.3)));

  if ((viewWidth + 2 * marginX) * safeDpr > effectiveMaxPixels) {
    marginX = Math.max(32, Math.floor((effectiveMaxPixels / safeDpr - viewWidth) / 2));
  }
  if ((viewHeight + 2 * marginY) * safeDpr > effectiveMaxPixels) {
    marginY = Math.max(32, Math.floor((effectiveMaxPixels / safeDpr - viewHeight) / 2));
  }

  const totalW = viewWidth + 2 * marginX;
  const totalH = viewHeight + 2 * marginY;
  const maxDim = Math.max(totalW, totalH);
  if (maxDim <= 0 || !Number.isFinite(maxDim)) return null;

  const effectiveDpr = Math.min(safeDpr, HARD_CANVAS_DIM_CAP / maxDim);
  const pixelWidth = Math.round(totalW * effectiveDpr);
  const pixelHeight = Math.round(totalH * effectiveDpr);

  if (
    pixelWidth <= 0 ||
    pixelHeight <= 0 ||
    pixelWidth > HARD_CANVAS_DIM_CAP ||
    pixelHeight > HARD_CANVAS_DIM_CAP
  ) {
    return null;
  }

  return {
    marginX,
    marginY,
    pixelWidth,
    pixelHeight,
    effectiveDpr,
    reanchorThresholdX: Math.max(16, marginX - 16),
    reanchorThresholdY: Math.max(16, marginY - 16),
  };
}

const MIN_VIEWPORT_ZOOM_RATIO = 0.65;
const MAX_VIEWPORT_ZOOM_RATIO = 1.25;
const VIEWPORT_CORNER_SAFETY_PX = 4;

export class PanSnapshotCache {
  private canvas: HTMLCanvasElement | null = null;
  private anchorOffsetX = 0;
  private anchorOffsetY = 0;
  private anchorScale = 1;
  private signature = '';
  private layout: PanOverscanLayout | null = null;

  get hasSnapshot(): boolean {
    return this.canvas !== null && this.layout !== null;
  }

  get currentLayout(): PanOverscanLayout | null {
    return this.layout;
  }

  get currentAnchorScale(): number {
    return this.anchorScale;
  }

  isValidFor(signature: string, offsetX: number, offsetY: number, scale: number): boolean {
    if (!this.canvas || !this.layout || this.signature !== signature) return false;
    if (Math.abs(scale - this.anchorScale) > 1e-6) return false;
    const dx = offsetX - this.anchorOffsetX;
    const dy = offsetY - this.anchorOffsetY;
    return (
      Math.abs(dx) < this.layout.reanchorThresholdX &&
      Math.abs(dy) < this.layout.reanchorThresholdY
    );
  }

  isValidForViewport(
    signature: string,
    offsetX: number,
    offsetY: number,
    scale: number,
    viewWidth: number,
    viewHeight: number
  ): boolean {
    if (!this.canvas || !this.layout || this.signature !== signature) return false;
    if (this.anchorScale <= 0 || scale <= 0) return false;
    const ratio = scale / this.anchorScale;
    if (!Number.isFinite(ratio) || ratio < MIN_VIEWPORT_ZOOM_RATIO || ratio > MAX_VIEWPORT_ZOOM_RATIO) {
      return false;
    }
    const minX = -this.layout.marginX + VIEWPORT_CORNER_SAFETY_PX;
    const maxX = viewWidth + this.layout.marginX - VIEWPORT_CORNER_SAFETY_PX;
    const minY = -this.layout.marginY + VIEWPORT_CORNER_SAFETY_PX;
    const maxY = viewHeight + this.layout.marginY - VIEWPORT_CORNER_SAFETY_PX;
    const corners: [number, number][] = [
      [0, 0],
      [viewWidth, 0],
      [0, viewHeight],
      [viewWidth, viewHeight],
    ];
    for (const [vx, vy] of corners) {
      const ax = (vx - offsetX) / ratio + this.anchorOffsetX;
      const ay = (vy - offsetY) / ratio + this.anchorOffsetY;
      if (ax < minX || ax > maxX || ay < minY || ay > maxY) {
        return false;
      }
    }
    return true;
  }

  prepareCanvas(
    signature: string,
    offsetX: number,
    offsetY: number,
    scale: number,
    viewWidth: number,
    viewHeight: number,
    dpr: number
  ): { canvas: HTMLCanvasElement; layout: PanOverscanLayout } | null {
    if (typeof document === 'undefined') return null;
    const layout = computePanOverscanLayout(viewWidth, viewHeight, dpr);
    if (!layout) {
      this.invalidate();
      return null;
    }
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
    }
    if (this.canvas.width !== layout.pixelWidth || this.canvas.height !== layout.pixelHeight) {
      this.canvas.width = layout.pixelWidth;
      this.canvas.height = layout.pixelHeight;
    }
    this.anchorOffsetX = offsetX;
    this.anchorOffsetY = offsetY;
    this.anchorScale = scale;
    this.signature = signature;
    this.layout = layout;
    return { canvas: this.canvas, layout };
  }

  blitTo(
    ctx: CanvasRenderingContext2D,
    targetWidthPx: number,
    targetHeightPx: number,
    dpr: number,
    offsetX: number,
    offsetY: number
  ): boolean {
    if (!this.canvas || !this.layout) return false;
    const dx = offsetX - this.anchorOffsetX;
    const dy = offsetY - this.anchorOffsetY;
    const drawW = (this.layout.pixelWidth / this.layout.effectiveDpr) * dpr;
    const drawH = (this.layout.pixelHeight / this.layout.effectiveDpr) * dpr;
    const isOneToOneDpr = Math.abs(this.layout.effectiveDpr - dpr) < 1e-3;
    const rawDestX = (dx - this.layout.marginX) * dpr;
    const rawDestY = (dy - this.layout.marginY) * dpr;
    const destX = isOneToOneDpr ? Math.round(rawDestX) : rawDestX;
    const destY = isOneToOneDpr ? Math.round(rawDestY) : rawDestY;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, targetWidthPx, targetHeightPx);
    ctx.drawImage(this.canvas, destX, destY, drawW, drawH);
    ctx.restore();
    return true;
  }

  blitViewportTo(
    ctx: CanvasRenderingContext2D,
    targetWidthPx: number,
    targetHeightPx: number,
    dpr: number,
    offsetX: number,
    offsetY: number,
    scale: number
  ): boolean {
    if (!this.canvas || !this.layout || this.anchorScale <= 0 || scale <= 0) return false;
    const ratio = scale / this.anchorScale;
    if (Math.abs(ratio - 1) < 1e-6) {
      return this.blitTo(ctx, targetWidthPx, targetHeightPx, dpr, offsetX, offsetY);
    }
    const exactW = this.layout.pixelWidth / this.layout.effectiveDpr;
    const exactH = this.layout.pixelHeight / this.layout.effectiveDpr;
    const drawX = (-this.layout.marginX - this.anchorOffsetX) * ratio + offsetX;
    const drawY = (-this.layout.marginY - this.anchorOffsetY) * ratio + offsetY;
    const drawW = exactW * ratio;
    const drawH = exactH * ratio;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, targetWidthPx / dpr, targetHeightPx / dpr);
    ctx.drawImage(this.canvas, drawX, drawY, drawW, drawH);
    ctx.restore();
    return true;
  }

  invalidate(): void {
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas = null;
    }
    this.layout = null;
    this.signature = '';
    this.anchorOffsetX = 0;
    this.anchorOffsetY = 0;
    this.anchorScale = 1;
  }
}
