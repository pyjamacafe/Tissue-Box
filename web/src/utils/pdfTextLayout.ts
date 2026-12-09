import type { PDFNormalizedRect } from '../types/model';

export interface PDFSpanGeometryInput {
  str: string;
  /** Target advance width along the text baseline in CSS screen pixels. */
  targetWidthPx: number;
  /** Target font em-height in CSS screen pixels. */
  fontSizePx: number;
  /** Normalized CSS font family (`serif`, `sans-serif`, `monospace`, etc.). */
  fontFamily: string;
  /** Baseline rotation angle in radians (0 for upright horizontal text). */
  angleRad?: number;
  /** Browser enforced minimum font size in CSS px (default 1 = no clamping). */
  minFontSizePx?: number;
  /** Optional custom width measurement function (defaults to cached Canvas 2D measureText). */
  measureTextWidth?: (str: string, fontSizePx: number, fontFamily: string) => number;
}

export interface PDFSpanComputedLayout {
  cssFontSizePx: number;
  scaleX: number;
  uniformScale: number;
  angleDeg: number;
  transform: string | undefined;
}

const VALID_GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
]);

let sharedMeasureCtx: CanvasRenderingContext2D | null | undefined;
let lastMeasureFont = '';
let cachedMinFontSize: number | null = null;
const ascentRatioCache = new Map<string, number>();
const textWidthCache = new Map<string, number>();
const MAX_WIDTH_CACHE_ENTRIES = 6000;

/**
 * Normalizes the PDF.js `TextStyle.fontFamily` string into a safe CSS font family.
 */
export function normalizePdfFontFamily(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') return 'sans-serif';
  const trimmed = raw.trim();
  if (!trimmed) return 'sans-serif';
  const lower = trimmed.toLowerCase();
  if (VALID_GENERIC_FAMILIES.has(lower)) return lower;
  if (lower.includes('mono') || lower.includes('courier') || lower.includes('consolas')) {
    return 'monospace';
  }
  if (lower.includes('serif') && !lower.includes('sans')) {
    return 'serif';
  }
  return 'sans-serif';
}

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (sharedMeasureCtx !== undefined) return sharedMeasureCtx;
  if (typeof document === 'undefined') {
    sharedMeasureCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    sharedMeasureCtx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  } catch {
    sharedMeasureCtx = null;
  }
  return sharedMeasureCtx;
}

/**
 * Measures the browser's enforced minimum CSS font size (1px normally, larger if the user
 * configured a browser minimum font size such as Safari's "Never use font sizes smaller than").
 */
export function detectBrowserMinFontSize(): number {
  if (cachedMinFontSize !== null) return cachedMinFontSize;
  if (typeof document === 'undefined' || !document.body) return 1;
  try {
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:absolute;top:-9999px;left:-9999px;opacity:0;pointer-events:none;line-height:1;font-size:1px;';
    probe.textContent = 'X';
    document.body.appendChild(probe);
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    cachedMinFontSize = Number.isFinite(h) && h > 1 ? h : 1;
  } catch {
    cachedMinFontSize = 1;
  }
  return cachedMinFontSize;
}

/**
 * Measures the browser font's `ascent / (ascent + descent)` ratio for `fontFamily` so that
 * `top = baselineY - fontSize * ascentRatio` aligns the DOM span's text baseline directly
 * on top of the rendered PDF baseline (matching official PDF.js `TextLayer`).
 */
export function measureBrowserFontAscentRatio(fontFamily: string, fallback = 0.82): number {
  const family = normalizePdfFontFamily(fontFamily);
  const cached = ascentRatioCache.get(family);
  if (cached !== undefined) return cached;

  const ctx = getMeasureContext();
  if (ctx) {
    try {
      const font = `100px ${family}`;
      if (lastMeasureFont !== font) {
        ctx.font = font;
        lastMeasureFont = font;
      }
      const metrics = ctx.measureText('Hg');
      const ascent = metrics.fontBoundingBoxAscent;
      const descent = Math.abs(metrics.fontBoundingBoxDescent);
      if (Number.isFinite(ascent) && Number.isFinite(descent) && ascent > 0 && ascent + descent > 0) {
        const ratio = ascent / (ascent + descent);
        if (ratio >= 0.5 && ratio <= 1.0) {
          ascentRatioCache.set(family, ratio);
          return ratio;
        }
      }
    } catch {
      // Fall back below
    }
  }

  return fallback;
}

/**
 * Measures the natural CSS width of `str` at `fontSizePx` in `fontFamily` using a shared
 * offscreen 2D canvas context with bounded LRU caching.
 */
export function measurePdfTextWidth(str: string, fontSizePx: number, fontFamily: string): number {
  if (!str || fontSizePx <= 0) return 0;
  const family = normalizePdfFontFamily(fontFamily);
  // Quantize to 0.25px steps for cache reuse, then scale back proportionally to exact fontSizePx
  const quantizedSize = Math.max(1, Math.round(fontSizePx * 4) / 4);
  const key = `${family}|${quantizedSize}|${str}`;
  const cached = textWidthCache.get(key);
  if (cached !== undefined) {
    return cached * (fontSizePx / quantizedSize);
  }

  const ctx = getMeasureContext();
  if (!ctx) return 0;

  const font = `${quantizedSize}px ${family}`;
  if (lastMeasureFont !== font) {
    ctx.font = font;
    lastMeasureFont = font;
  }
  const measured = ctx.measureText(str).width;
  if (!Number.isFinite(measured) || measured <= 0) return 0;

  if (textWidthCache.size >= MAX_WIDTH_CACHE_ENTRIES) {
    const oldest = textWidthCache.keys().next().value;
    if (oldest !== undefined) textWidthCache.delete(oldest);
  }
  textWidthCache.set(key, measured);
  return measured * (fontSizePx / quantizedSize);
}

/**
 * Computes exact CSS `fontSize` and `transform` (`rotate`, `scaleX`, `scale`) for a transparent
 * PDF text span so every glyph aligns pixel-for-pixel with the rendered PDF canvas behind it.
 */
export function computePdfSpanLayout(input: PDFSpanGeometryInput): PDFSpanComputedLayout {
  const {
    str,
    targetWidthPx,
    fontSizePx,
    fontFamily,
    angleRad = 0,
    minFontSizePx = 1,
    measureTextWidth = measurePdfTextWidth,
  } = input;

  const safeFontSize = Math.max(0.5, Number.isFinite(fontSizePx) ? fontSizePx : 10);
  const safeMin = Math.max(1, Number.isFinite(minFontSizePx) ? minFontSizePx : 1);

  let cssFontSizePx = safeFontSize;
  let uniformScale = 1;
  if (safeFontSize < safeMin) {
    cssFontSizePx = safeMin;
    uniformScale = safeFontSize / safeMin;
  }

  let scaleX = 1;
  if (str.length > 0 && Number.isFinite(targetWidthPx) && targetWidthPx > 0.25) {
    const measuredAtCss = measureTextWidth(str, cssFontSizePx, fontFamily);
    const naturalRenderedWidth = measuredAtCss * uniformScale;
    if (naturalRenderedWidth > 0.25) {
      const rawRatio = targetWidthPx / naturalRenderedWidth;
      // Always calibrate multi-character runs and spaces; for single glyphs only calibrate
      // when the font proportion diverges meaningfully to avoid micro-jitter.
      const shouldCalibrate =
        str.length > 1 || str === ' ' || rawRatio < 0.78 || rawRatio > 1.28;
      if (shouldCalibrate && Number.isFinite(rawRatio) && rawRatio > 0) {
        scaleX = Math.max(0.2, Math.min(5.0, rawRatio));
      }
    }
  }

  const angleDeg = Math.abs(angleRad) > 1e-4 ? angleRad * (180 / Math.PI) : 0;

  const parts: string[] = [];
  if (angleDeg !== 0) {
    parts.push(`rotate(${angleDeg.toFixed(3)}deg)`);
  }
  if (Math.abs(scaleX - 1) > 0.002) {
    parts.push(`scaleX(${scaleX.toFixed(5)})`);
  }
  if (Math.abs(uniformScale - 1) > 0.002) {
    parts.push(`scale(${uniformScale.toFixed(5)})`);
  }

  return {
    cssFontSizePx,
    scaleX,
    uniformScale,
    angleDeg,
    transform: parts.length > 0 ? parts.join(' ') : undefined,
  };
}

export type PDFSpanSeparatorKind = 'none' | 'space' | 'break';

/**
 * Classifies the reading-order boundary between two consecutive PDF text spans:
 * - `'none'`: contiguous pieces of the same word (kerning/ligature splits) or explicit whitespace already present
 * - `'space'`: same line with a normal word space gap (inserts a non-interactive gap space so double-click stops at word boundaries)
 * - `'break'`: line break, explicit EOL, column jump, or backwards jump (inserts `<br>` so double-click never crosses lines or columns)
 */
export function classifyPdfSpanSeparator(params: {
  prevRect: PDFNormalizedRect;
  currRect: PDFNormalizedRect;
  prevEndedWithSpace: boolean;
  currStartsWithSpace: boolean;
  prevHadEOL: boolean;
  prevAngle?: number;
  currAngle?: number;
}): PDFSpanSeparatorKind {
  const {
    prevRect,
    currRect,
    prevEndedWithSpace,
    currStartsWithSpace,
    prevHadEOL,
    prevAngle = 0,
    currAngle = 0,
  } = params;

  if (prevHadEOL) return 'break';
  if (Math.abs(prevAngle - currAngle) > 0.15) return 'break';

  const prevMidY = prevRect.y + prevRect.height * 0.5;
  const currMidY = currRect.y + currRect.height * 0.5;
  const minH = Math.max(0.0005, Math.min(prevRect.height, currRect.height));
  const lineDelta = Math.abs(currMidY - prevMidY);
  if (lineDelta > minH * 0.5) return 'break';

  const horizGap = currRect.x - (prevRect.x + prevRect.width);
  const maxWordGap = Math.max(prevRect.height * 2.4, 0.045);
  if (horizGap > maxWordGap || horizGap < -minH * 0.8) {
    return 'break';
  }

  if (prevEndedWithSpace || currStartsWithSpace) {
    return 'none';
  }

  const spaceThreshold = Math.max(prevRect.height * 0.16, 0.0022);
  return horizGap > spaceThreshold ? 'space' : 'none';
}
