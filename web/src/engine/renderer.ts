import type {
  CanvasBackground,
  CanvasScene,
  CanvasShape,
  CodableColor,
  ConnectorArrowhead,
  FillShape,
  PDFCanvasDocument,
  PDFPageAppearance,
  PlacedImage,
  Point,
  Rect,
  Stroke,
  TextLabel,
} from '../types/model';
import {
  colorToCss,
  DEFAULT_HIGHLIGHTER_LIGHT_PRESETS,
  strokeHighlighterOpacity,
} from '../types/model';
import {
  boundingBox,
  connectorCubicControlPoints,
  connectorElbowPoints,
  connectorEndTangents,
  connectorMidpoint,
  effectiveEndArrowhead,
  effectiveStartArrowhead,
  fillBoundingBox,
  getCachedParsedMarkdown,
  imageRotatedBoundingBox,
  isLineLikeShape,
  rectsIntersect,
  SHAPE_LABEL_FONT_FAMILY,
  shapeCenter,
  shapeRect,
  shapeRotatedBoundingBox,
  singleDotCenter,
  strokeBounds,
  textLabelCenter,
  textLabelRotatedBoundingBox,
  wrapShapeLabelLines,
} from './geometry';
import { clampPDFPageIndex, pdfPageRect } from './pdfLayout';
import { renderPDFPageSnapshot } from './pdfRenderer';
import { getCachedStrokePath2D, traceStrokeToContext } from './floodFill';
import {
  codeBlockHeaderHeight,
  MARKDOWN_CODE_BLOCK_GAP_Y,
  MARKDOWN_CODE_BLOCK_PADDING_X,
  MARKDOWN_CODE_BLOCK_PADDING_Y,
  MARKDOWN_CODE_PADDING_X,
  MARKDOWN_GUTTER_GAP_AFTER_DIVIDER,
  MARKDOWN_GUTTER_PAD_RIGHT,
  MARKDOWN_HORIZONTAL_INSET,
  MARKDOWN_LINE_HEIGHT_MULT,
  MARKDOWN_VERTICAL_INSET,
  measureCodeGutterWidth,
  measureMarkdownPrefixWidth,
  monospaceCanvasFont,
  syntaxColorRgb,
  tokenizeCodeBlock,
  type SyntaxToken,
} from './markdown';
import { imageBase64ToDataUrl } from './wbCodec';

export function resolveStrokeColor(
  stroke: Stroke,
  penPresets: CodableColor[],
  sharpiePresets: CodableColor[],
  highlighterPresets: CodableColor[] = DEFAULT_HIGHLIGHTER_LIGHT_PRESETS
): CodableColor {
  if (stroke.isHighlighter) {
    if (stroke.presetIndex >= 0) {
      if (stroke.presetIndex < highlighterPresets.length) {
        const p = highlighterPresets[stroke.presetIndex];
        return { r: p.r, g: p.g, b: p.b, a: 1 };
      }
      if (stroke.presetIndex < DEFAULT_HIGHLIGHTER_LIGHT_PRESETS.length) {
        const p = DEFAULT_HIGHLIGHTER_LIGHT_PRESETS[stroke.presetIndex];
        return { r: p.r, g: p.g, b: p.b, a: 1 };
      }
    }
    return { r: stroke.color.r, g: stroke.color.g, b: stroke.color.b, a: 1 };
  }
  if (stroke.presetIndex >= 0) {
    if (stroke.isSharpie) {
      if (stroke.presetIndex < sharpiePresets.length) return sharpiePresets[stroke.presetIndex];
    } else if (stroke.presetIndex < penPresets.length) {
      return penPresets[stroke.presetIndex];
    }
  }
  return stroke.color;
}

export type ZOrderRank = readonly [number, number, number];

/**
 * Deterministic Z-order rank matching Swift `DrawingModel.effectiveZOrderRank`:
 * explicit zOrder sorts above legacy `undefined` items (which preserve images < fills < shapes < strokes < text).
 */
export function effectiveZOrderRank(
  explicit: number | undefined,
  legacyBucket: number,
  arrayIndex: number
): ZOrderRank {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return [1, Math.trunc(explicit), arrayIndex];
  }
  return [0, legacyBucket, arrayIndex];
}

export function compareZOrderRank(a: ZOrderRank, b: ZOrderRank): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function resolveFillColor(fill: FillShape, fillPresets: CodableColor[]): string {
  const base =
    fill.presetIndex >= 0 && fill.presetIndex < fillPresets.length
      ? fillPresets[fill.presetIndex]
      : fill.color;
  return colorToCss(base, fill.opacity);
}

export function resolveShapeColor(shape: CanvasShape, shapePresets: CodableColor[]): CodableColor {
  if (shape.presetIndex >= 0 && shape.presetIndex < shapePresets.length) {
    return shapePresets[shape.presetIndex];
  }
  return shape.color;
}

export function resolveTextColor(label: TextLabel, textPresets: CodableColor[]): CodableColor {
  if (label.presetIndex >= 0 && label.presetIndex < textPresets.length) {
    return textPresets[label.presetIndex];
  }
  return label.color;
}

export function drawCanvasShape(
  ctx: CanvasRenderingContext2D,
  shape: CanvasShape,
  shapePresets: CodableColor[],
  canvasBgCss?: string
): void {
  const resolved = resolveShapeColor(shape, shapePresets);
  const strokeCss = colorToCss(resolved);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = shape.lineWidth;
  ctx.strokeStyle = strokeCss;

  if (isLineLikeShape(shape.kind)) {
    const style = shape.connectorStyle ?? 'straight';
    const lw = shape.lineWidth;

    ctx.beginPath();
    if (style === 'curved') {
      const [cp1, cp2] = connectorCubicControlPoints(shape);
      ctx.moveTo(shape.start.x, shape.start.y);
      ctx.bezierCurveTo(cp1.x, cp1.y, cp2.x, cp2.y, shape.end.x, shape.end.y);
    } else if (style === 'elbow') {
      const pts = connectorElbowPoints(shape);
      if (pts.length >= 2) {
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 2) {
          ctx.lineTo(pts[1].x, pts[1].y);
        } else {
          for (let i = 1; i < pts.length - 1; i++) {
            const prev = pts[i - 1];
            const curr = pts[i];
            const next = pts[i + 1];
            const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
            const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
            const radius = Math.min(10, d1 * 0.45, d2 * 0.45);
            if (radius > 1) {
              ctx.arcTo(curr.x, curr.y, next.x, next.y, radius);
            } else {
              ctx.lineTo(curr.x, curr.y);
            }
          }
          ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
        }
      }
    } else {
      ctx.moveTo(shape.start.x, shape.start.y);
      ctx.lineTo(shape.end.x, shape.end.y);
    }

    const dash = shape.strokeDash ?? 'solid';
    if (dash === 'dashed') {
      ctx.setLineDash([Math.max(8, lw * 3.2), Math.max(6, lw * 2.4)]);
    } else if (dash === 'dotted') {
      ctx.setLineDash([Math.max(1.5, lw * 0.5), Math.max(6, lw * 2.5)]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.stroke();

    // Reset line dash before drawing arrowheads/caps
    ctx.setLineDash([]);
    const totalLen = Math.hypot(shape.end.x - shape.start.x, shape.end.y - shape.start.y);
    const { startFrom, endFrom } = connectorEndTangents(shape);

    const drawCap = (tip: Point, from: Point, cap: ConnectorArrowhead) => {
      if (cap === 'none') return;
      const dx = tip.x - from.x;
      const dy = tip.y - from.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen <= 0.5 || totalLen <= 1) return;
      const angle = Math.atan2(dy, dx);
      const headLen = Math.min(Math.max(12, lw * 4.5), totalLen * 0.45);
      const spread = Math.PI / 6;
      ctx.fillStyle = strokeCss;

      if (cap === 'arrow') {
        ctx.beginPath();
        ctx.moveTo(
          tip.x - headLen * Math.cos(angle - spread),
          tip.y - headLen * Math.sin(angle - spread)
        );
        ctx.lineTo(tip.x, tip.y);
        ctx.lineTo(
          tip.x - headLen * Math.cos(angle + spread),
          tip.y - headLen * Math.sin(angle + spread)
        );
        ctx.stroke();
      } else if (cap === 'filledArrow') {
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(
          tip.x - headLen * Math.cos(angle - spread),
          tip.y - headLen * Math.sin(angle - spread)
        );
        ctx.lineTo(
          tip.x - headLen * Math.cos(angle + spread),
          tip.y - headLen * Math.sin(angle + spread)
        );
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (cap === 'dot') {
        const radius = Math.max(4.5, lw * 1.8);
        ctx.beginPath();
        ctx.arc(tip.x, tip.y, radius, 0, Math.PI * 2);
        ctx.fill();
      } else if (cap === 'diamond') {
        const len = headLen * 1.1;
        const halfW = headLen * 0.45;
        const ux = Math.cos(angle);
        const uy = Math.sin(angle);
        const px = -uy;
        const py = ux;
        const midX = tip.x - ux * (len * 0.5);
        const midY = tip.y - uy * (len * 0.5);
        const tailX = tip.x - ux * len;
        const tailY = tip.y - uy * len;
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(midX + px * halfW, midY + py * halfW);
        ctx.lineTo(tailX, tailY);
        ctx.lineTo(midX - px * halfW, midY - py * halfW);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    };

    drawCap(shape.start, startFrom, effectiveStartArrowhead(shape));
    drawCap(shape.end, endFrom, effectiveEndArrowhead(shape));

    const label = shape.label?.trim();
    if (label) {
      const mid = connectorMidpoint(shape);
      const fontSize = 14;
      const lineH = fontSize * 1.28;
      ctx.font = `500 ${fontSize}px ${SHAPE_LABEL_FONT_FAMILY}`;
      const lines = label.split('\n');
      let maxW = 0;
      for (const l of lines) {
        const w = ctx.measureText(l).width;
        if (w > maxW) maxW = w;
      }
      const paddingX = 6;
      const paddingY = 3;
      const pillW = Math.max(18, maxW + paddingX * 2);
      const pillH = lines.length * lineH + paddingY * 2;
      traceRoundedRect(ctx, mid.x - pillW / 2, mid.y - pillH / 2, pillW, pillH, 5);
      ctx.fillStyle = canvasBgCss ?? '#ffffff';
      ctx.fill();

      ctx.fillStyle = strokeCss;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const firstY = mid.y - ((lines.length - 1) * lineH) / 2;
      for (let i = 0; i < lines.length; i++) {
        ctx.fillText(lines[i], mid.x, firstY + i * lineH);
      }
    }

    ctx.restore();
    return;
  }

  const r = shapeRect(shape);
  if (r.width < 0.5 && r.height < 0.5) {
    ctx.restore();
    return;
  }
  const c = shapeCenter(shape);
  if (shape.rotation) {
    ctx.translate(c.x, c.y);
    ctx.rotate(shape.rotation);
    ctx.translate(-c.x, -c.y);
  }

  ctx.beginPath();
  if (shape.kind === 'rectangle') {
    ctx.rect(r.x, r.y, r.width, r.height);
  } else if (shape.kind === 'ellipse') {
    ctx.ellipse(
      r.x + r.width / 2,
      r.y + r.height / 2,
      Math.max(0.5, r.width / 2),
      Math.max(0.5, r.height / 2),
      0,
      0,
      Math.PI * 2
    );
  } else if (shape.kind === 'triangle') {
    ctx.moveTo(r.x + r.width / 2, r.y);
    ctx.lineTo(r.x + r.width, r.y + r.height);
    ctx.lineTo(r.x, r.y + r.height);
    ctx.closePath();
  } else if (shape.kind === 'diamond') {
    ctx.moveTo(r.x + r.width / 2, r.y);
    ctx.lineTo(r.x + r.width, r.y + r.height / 2);
    ctx.lineTo(r.x + r.width / 2, r.y + r.height);
    ctx.lineTo(r.x, r.y + r.height / 2);
    ctx.closePath();
  }

  if (shape.isFilled) {
    ctx.fillStyle = colorToCss(resolved, 0.2);
    ctx.fill();
  }
  ctx.stroke();

  const label = shape.label?.trim();
  if (label) {
    const maxW = Math.max(36, r.width * (shape.kind === 'rectangle' ? 0.86 : 0.68));
    let fontSize = r.width < 70 || r.height < 42 ? 11 : 14;
    ctx.font = `500 ${fontSize}px ${SHAPE_LABEL_FONT_FAMILY}`;
    let lines = wrapShapeLabelLines(label, maxW, (s) => ctx.measureText(s).width);
    if (fontSize > 11 && lines.length * fontSize * 1.28 > r.height * 0.82) {
      fontSize = 11;
      ctx.font = `500 ${fontSize}px ${SHAPE_LABEL_FONT_FAMILY}`;
      lines = wrapShapeLabelLines(label, maxW, (s) => ctx.measureText(s).width);
    }
    const lineH = fontSize * 1.28;
    ctx.fillStyle = strokeCss;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const firstY = c.y - ((lines.length - 1) * lineH) / 2;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], c.x, firstY + i * lineH);
    }
  }

  ctx.restore();
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

const MAX_CODE_TOKEN_CACHE = 256;
const codeTokenCache = new Map<string, SyntaxToken[][]>();

function getCachedTokenizedCodeBlock(lines: string[], lang: string | null): SyntaxToken[][] {
  const key = `${lang ?? ''}\0${lines.join('\n')}`;
  const cached = codeTokenCache.get(key);
  if (cached) {
    codeTokenCache.delete(key);
    codeTokenCache.set(key, cached);
    return cached;
  }
  const tokens = tokenizeCodeBlock(lines, lang);
  if (codeTokenCache.size >= MAX_CODE_TOKEN_CACHE) {
    const oldest = codeTokenCache.keys().next().value;
    if (oldest !== undefined) codeTokenCache.delete(oldest);
  }
  codeTokenCache.set(key, tokens);
  return tokens;
}

export function drawTextLabel(
  ctx: CanvasRenderingContext2D,
  label: TextLabel,
  textPresets: CodableColor[],
  isDarkMode = false
): void {
  if (!label.text) return;
  const resolved = resolveTextColor(label, textPresets);
  const parsed = getCachedParsedMarkdown(label.text);
  const fullColor = colorToCss(resolved);
  const mutedColor = colorToCss(resolved, 0.75);
  const langColor = colorToCss(resolved, 0.55);
  const lineNumColor = colorToCss(resolved, 0.42);
  const barColor = colorToCss(resolved, 0.45);
  const codeBgColor = colorToCss(resolved, 0.13);
  const blockBgColor = colorToCss(resolved, 0.08);
  const blockBorderColor = colorToCss(resolved, 0.22);
  const dividerColor = colorToCss(resolved, 0.16);
  const checkBgColor = colorToCss(resolved, 0.18);

  ctx.save();
  if (label.rotation) {
    const c = textLabelCenter(label);
    ctx.translate(c.x, c.y);
    ctx.rotate(label.rotation);
    ctx.translate(-c.x, -c.y);
  }

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const measureText = (text: string, size: number, bold: boolean, italic: boolean): number => {
    ctx.font = monospaceCanvasFont(size, bold, italic);
    return ctx.measureText(text).width;
  };

  let cursorY = label.position.y + MARKDOWN_VERTICAL_INSET;
  const startX = label.position.x + MARKDOWN_HORIZONTAL_INSET;
  let i = 0;

  while (i < parsed.length) {
    const line = parsed[i];

    // Fenced code block group with line numbers + syntax highlighting
    if (line.kind.type === 'codeBlock' && line.kind.isFirst) {
      const lang = line.kind.language;
      const codeFontSize = label.fontSize * line.fontScale;
      const codeLineH = codeFontSize * MARKDOWN_LINE_HEIGHT_MULT;
      const headerH = codeBlockHeaderHeight(lang, label.fontSize);
      const langFontSize = Math.max(9, label.fontSize * 0.65);
      const langW = lang ? measureText(lang, langFontSize, true, false) : 0;
      const blockLines: string[] = [];
      let blockMaxW = 0;
      let j = i;
      while (j < parsed.length) {
        const k = parsed[j].kind;
        if (k.type !== 'codeBlock') break;
        const raw = parsed[j].spans.map((s) => s.text).join('');
        blockLines.push(raw);
        const w = measureText(raw || ' ', codeFontSize, label.isBold, false);
        if (w > blockMaxW) blockMaxW = w;
        j += 1;
        if (k.isLast) break;
      }

      const gutter = measureCodeGutterWidth(blockLines.length, codeFontSize, measureText);
      const contentW = Math.max(langW, gutter.totalW + blockMaxW);
      const boxW = Math.max(48, contentW + MARKDOWN_CODE_BLOCK_PADDING_X * 2);
      const boxH = MARKDOWN_CODE_BLOCK_PADDING_Y * 2 + headerH + blockLines.length * codeLineH;
      const boxY = cursorY + 1;

      traceRoundedRect(ctx, startX, boxY, boxW, boxH, 6);
      ctx.fillStyle = blockBgColor;
      ctx.fill();
      ctx.strokeStyle = blockBorderColor;
      ctx.lineWidth = 1;
      ctx.stroke();

      let innerY = boxY + MARKDOWN_CODE_BLOCK_PADDING_Y;
      if (lang) {
        ctx.font = monospaceCanvasFont(langFontSize, true, false);
        ctx.fillStyle = langColor;
        ctx.fillText(lang, startX + MARKDOWN_CODE_BLOCK_PADDING_X, innerY);
        const sepY = innerY + headerH - 3;
        ctx.save();
        ctx.strokeStyle = dividerColor;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(startX + 1, sepY);
        ctx.lineTo(startX + boxW - 1, sepY);
        ctx.stroke();
        ctx.restore();
        innerY += headerH;
      }

      const dividerX = startX + MARKDOWN_CODE_BLOCK_PADDING_X + gutter.textW + MARKDOWN_GUTTER_PAD_RIGHT;
      ctx.save();
      ctx.strokeStyle = dividerColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(dividerX, innerY);
      ctx.lineTo(dividerX, innerY + blockLines.length * codeLineH);
      ctx.stroke();
      ctx.restore();

      const tokenizedLines = getCachedTokenizedCodeBlock(blockLines, lang);
      const codeStartX = dividerX + 1 + MARKDOWN_GUTTER_GAP_AFTER_DIVIDER;

      for (let lineIdx = 0; lineIdx < tokenizedLines.length; lineIdx++) {
        const numStr = String(lineIdx + 1);
        ctx.font = monospaceCanvasFont(codeFontSize, false, false);
        const numW = ctx.measureText(numStr).width;
        ctx.fillStyle = lineNumColor;
        ctx.fillText(numStr, dividerX - MARKDOWN_GUTTER_PAD_RIGHT - numW, innerY);

        let tokX = codeStartX;
        for (const tok of tokenizedLines[lineIdx]) {
          const tokItalic = tok.kind === 'comment';
          const tokBold = label.isBold || tok.kind === 'keyword';
          ctx.font = monospaceCanvasFont(codeFontSize, tokBold, tokItalic);
          const rgb = syntaxColorRgb(tok.kind, isDarkMode);
          ctx.fillStyle = rgb
            ? `rgb(${Math.round(rgb.r * 255)}, ${Math.round(rgb.g * 255)}, ${Math.round(rgb.b * 255)})`
            : fullColor;
          ctx.fillText(tok.text, tokX, innerY);
          tokX += ctx.measureText(tok.text).width;
        }
        innerY += codeLineH;
      }

      cursorY += boxH + MARKDOWN_CODE_BLOCK_GAP_Y;
      i = j;
      continue;
    }

    const lineFontSize = label.fontSize * line.fontScale;
    const lineHeight = lineFontSize * MARKDOWN_LINE_HEIGHT_MULT;
    const prefixW = measureMarkdownPrefixWidth(line.kind, lineFontSize, measureText, label.isBold);

    // Draw block prefix decoration
    if (line.kind.type === 'blockquote') {
      ctx.fillStyle = barColor;
      traceRoundedRect(
        ctx,
        startX + 2,
        cursorY + lineFontSize * 0.12,
        Math.max(2, lineFontSize * 0.12),
        lineHeight * 0.78,
        1.5
      );
      ctx.fill();
    } else if (line.kind.type === 'bullet') {
      const bx = startX + line.kind.indentLevel * lineFontSize * 1.1 + lineFontSize * 0.35;
      const by = cursorY + lineFontSize * 0.62;
      const r = Math.max(2, lineFontSize * 0.14);
      ctx.fillStyle = fullColor;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
    } else if (line.kind.type === 'numbered') {
      const mx = startX + line.kind.indentLevel * lineFontSize * 1.1;
      ctx.font = monospaceCanvasFont(lineFontSize, label.isBold, false);
      ctx.fillStyle = fullColor;
      ctx.fillText(line.kind.marker, mx, cursorY);
    } else if (line.kind.type === 'checklist') {
      const boxSize = Math.max(10, lineFontSize * 0.76);
      const bx = startX + line.kind.indentLevel * lineFontSize * 1.1 + lineFontSize * 0.1;
      const by = cursorY + (lineFontSize * 1.15 - boxSize) / 2;
      traceRoundedRect(ctx, bx, by, boxSize, boxSize, Math.max(2, boxSize * 0.2));
      if (line.kind.checked) {
        ctx.fillStyle = checkBgColor;
        ctx.fill();
      }
      ctx.strokeStyle = fullColor;
      ctx.lineWidth = Math.max(1.2, lineFontSize * 0.08);
      ctx.stroke();
      if (line.kind.checked) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(bx + boxSize * 0.22, by + boxSize * 0.52);
        ctx.lineTo(bx + boxSize * 0.44, by + boxSize * 0.74);
        ctx.lineTo(bx + boxSize * 0.80, by + boxSize * 0.28);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw inline spans
    let cursorX = startX + prefixW;
    const isCheckedChecklist = line.kind.type === 'checklist' && line.kind.checked;
    const isMuted = line.kind.type === 'blockquote' || isCheckedChecklist;

    for (const span of line.spans) {
      const isBold = label.isBold || line.forcesBold || span.isBold;
      const isItalic = line.defaultsItalic || span.isItalic;
      const spanFontSize =
        span.isSuperscript || span.isSubscript ? Math.max(7, lineFontSize * 0.72) : lineFontSize;
      const scriptOffsetY = span.isSuperscript
        ? -lineFontSize * 0.14
        : span.isSubscript
          ? lineFontSize * 0.34
          : 0;
      const drawY = cursorY + scriptOffsetY;
      ctx.font = monospaceCanvasFont(spanFontSize, isBold, isItalic);
      const metrics = ctx.measureText(span.text);
      const runW = metrics.width;

      if (span.isCode) {
        // Measure actual glyph box when supported so ascenders never poke above the pill
        const padY = Math.max(2, spanFontSize * 0.08);
        const topOffset =
          typeof metrics.actualBoundingBoxAscent === 'number' &&
          Number.isFinite(metrics.actualBoundingBoxAscent) &&
          typeof metrics.actualBoundingBoxDescent === 'number' &&
          Number.isFinite(metrics.actualBoundingBoxDescent)
            ? -metrics.actualBoundingBoxAscent - padY
            : -spanFontSize * 0.08;
        const pillH =
          typeof metrics.actualBoundingBoxAscent === 'number' &&
          Number.isFinite(metrics.actualBoundingBoxAscent) &&
          typeof metrics.actualBoundingBoxDescent === 'number' &&
          Number.isFinite(metrics.actualBoundingBoxDescent)
            ? Math.max(
                spanFontSize * 1.18,
                metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent + padY * 2
              )
            : spanFontSize * 1.24;
        ctx.fillStyle = codeBgColor;
        traceRoundedRect(
          ctx,
          cursorX,
          drawY + topOffset,
          runW + MARKDOWN_CODE_PADDING_X * 2,
          pillH,
          4
        );
        ctx.fill();
        cursorX += MARKDOWN_CODE_PADDING_X;
      }

      let spanColor = resolved;
      if (
        typeof span.colorPresetIndex === 'number' &&
        span.colorPresetIndex >= 0 &&
        span.colorPresetIndex < textPresets.length
      ) {
        spanColor = textPresets[span.colorPresetIndex];
      }
      const ink =
        spanColor === resolved
          ? isMuted
            ? mutedColor
            : fullColor
          : colorToCss(spanColor, isMuted ? 0.75 : 1);
      ctx.fillStyle = ink;
      ctx.fillText(span.text, cursorX, drawY);

      if (span.isUnderline) {
        ctx.save();
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(1, spanFontSize * 0.065);
        const uy = drawY + spanFontSize * 1.06;
        ctx.beginPath();
        ctx.moveTo(cursorX, uy);
        ctx.lineTo(cursorX + runW, uy);
        ctx.stroke();
        ctx.restore();
      }

      if (span.isStrikethrough || isCheckedChecklist) {
        ctx.save();
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(1, spanFontSize * 0.065);
        const sy = drawY + spanFontSize * 0.56;
        ctx.beginPath();
        ctx.moveTo(cursorX, sy);
        ctx.lineTo(cursorX + runW, sy);
        ctx.stroke();
        ctx.restore();
      }

      cursorX += runW + (span.isCode ? MARKDOWN_CODE_PADDING_X : 0);
    }

    cursorY += lineHeight;
    i += 1;
  }

  ctx.restore();
}

export function pdfDeskBackdropFill(isDarkMode: boolean): string {
  return isDarkMode ? '#17181b' : '#e7e8ec';
}

export function drawPDFDeskBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  isDarkMode: boolean
): void {
  ctx.fillStyle = pdfDeskBackdropFill(isDarkMode);
  ctx.fillRect(0, 0, width, height);
}

export function canvasBackgroundFill(isDarkMode: boolean, isWarmPaper: boolean): string {
  if (isDarkMode) return '#000000';
  if (isWarmPaper) return 'rgb(250, 245, 235)';
  return '#ffffff';
}

interface DotPatternTileEntry {
  canvas: HTMLCanvasElement;
}

const MAX_DOT_PATTERN_TILES = 12;
const dotPatternTileCache = new Map<string, DotPatternTileEntry>();
const dotPatternByCtx = new WeakMap<
  CanvasRenderingContext2D,
  { key: string; pattern: CanvasPattern }
>();

export function clearBackgroundDotPatternCache(): void {
  for (const entry of dotPatternTileCache.values()) {
    entry.canvas.width = 0;
    entry.canvas.height = 0;
  }
  dotPatternTileCache.clear();
}

function getOrCreateDotPattern(
  ctx: CanvasRenderingContext2D,
  fillColor: string,
  tileSize: number,
  quantizedTileRadius: number
): CanvasPattern | null {
  if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') {
    return null;
  }
  const key = `${fillColor}|${tileSize}|${quantizedTileRadius}`;
  const cachedForCtx = dotPatternByCtx.get(ctx);
  if (cachedForCtx && cachedForCtx.key === key) {
    return cachedForCtx.pattern;
  }

  let entry = dotPatternTileCache.get(key);
  if (entry) {
    // LRU touch
    dotPatternTileCache.delete(key);
    dotPatternTileCache.set(key, entry);
  } else {
    const tile = document.createElement('canvas');
    tile.width = tileSize;
    tile.height = tileSize;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;
    tctx.fillStyle = fillColor;
    tctx.beginPath();
    tctx.arc(tileSize * 0.5, tileSize * 0.5, quantizedTileRadius, 0, Math.PI * 2);
    tctx.fill();

    if (dotPatternTileCache.size >= MAX_DOT_PATTERN_TILES) {
      const oldestKey = dotPatternTileCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = dotPatternTileCache.get(oldestKey);
        dotPatternTileCache.delete(oldestKey);
        if (evicted) {
          evicted.canvas.width = 0;
          evicted.canvas.height = 0;
        }
      }
    }
    entry = { canvas: tile };
    dotPatternTileCache.set(key, entry);
  }

  const pattern = ctx.createPattern(entry.canvas, 'repeat');
  if (!pattern || typeof pattern.setTransform !== 'function') {
    return null;
  }
  dotPatternByCtx.set(ctx, { key, pattern });
  return pattern;
}

interface SmartInvertCacheEntry {
  canvas: HTMLCanvasElement;
  sourceWidth: number;
  sourceHeight: number;
  bytes: number;
}

const MAX_SMART_INVERT_ENTRIES = 12;
const MAX_SMART_INVERT_BYTES = 96 * 1024 * 1024;
const smartInvertTileCache = new Map<HTMLCanvasElement, SmartInvertCacheEntry>();
let smartInvertCacheBytes = 0;

function releaseSmartInvertEntry(entry: SmartInvertCacheEntry): void {
  smartInvertCacheBytes = Math.max(0, smartInvertCacheBytes - entry.bytes);
  entry.canvas.width = 0;
  entry.canvas.height = 0;
}

export function clearSmartInvertTileCache(): void {
  for (const entry of smartInvertTileCache.values()) {
    releaseSmartInvertEntry(entry);
  }
  smartInvertTileCache.clear();
  smartInvertCacheBytes = 0;
}

/**
 * Bakes the PDF `smartInvert` filter (`invert(0.92) hue-rotate(180deg)`) once per
 * `(sourceCanvas, width, height)` into a bounded byte-budgeted offscreen LRU cache
 * so panning/zooming/annotating never re-runs `ctx.filter` over multi-megapixel tiles.
 * Strictly transforms ONLY the PDF page bitmap — never annotations drawn above it.
 */
export function getSmartInvertedTileCanvas(
  sourceCanvas: HTMLCanvasElement
): HTMLCanvasElement | null {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w <= 0 || h <= 0 || typeof document === 'undefined') return null;

  const existing = smartInvertTileCache.get(sourceCanvas);
  if (existing && existing.sourceWidth === w && existing.sourceHeight === h) {
    // LRU touch
    smartInvertTileCache.delete(sourceCanvas);
    smartInvertTileCache.set(sourceCanvas, existing);
    return existing.canvas;
  }
  if (existing) {
    smartInvertTileCache.delete(sourceCanvas);
    releaseSmartInvertEntry(existing);
  }

  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const octx = off.getContext('2d');
  if (!octx) {
    off.width = 0;
    off.height = 0;
    return null;
  }
  octx.filter = 'invert(0.92) hue-rotate(180deg)';
  octx.drawImage(sourceCanvas, 0, 0, w, h);

  const bytes = w * h * 4;
  while (
    smartInvertTileCache.size > 0 &&
    (smartInvertTileCache.size >= MAX_SMART_INVERT_ENTRIES ||
      smartInvertCacheBytes + bytes > MAX_SMART_INVERT_BYTES)
  ) {
    const oldestKey = smartInvertTileCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = smartInvertTileCache.get(oldestKey);
    smartInvertTileCache.delete(oldestKey);
    if (evicted) releaseSmartInvertEntry(evicted);
  }

  smartInvertTileCache.set(sourceCanvas, {
    canvas: off,
    sourceWidth: w,
    sourceHeight: h,
    bytes,
  });
  smartInvertCacheBytes += bytes;
  return off;
}

const PDF_SHADOW_PAD = 28;
const PDF_SHADOW_CORNER_INSET = 8;
const PDF_SHADOW_SLICE = PDF_SHADOW_PAD + PDF_SHADOW_CORNER_INSET; // 36
const PDF_SHADOW_MID = 24;
const PDF_SHADOW_SPRITE_SIZE = PDF_SHADOW_SLICE * 2 + PDF_SHADOW_MID; // 96
const pdfShadowSpriteCache: Record<'light' | 'dark', HTMLCanvasElement | null> = {
  light: null,
  dark: null,
};

function getPDFShadowSprite(isDarkMode: boolean): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const mode = isDarkMode ? 'dark' : 'light';
  if (pdfShadowSpriteCache[mode]) return pdfShadowSpriteCache[mode];

  const off = document.createElement('canvas');
  off.width = PDF_SHADOW_SPRITE_SIZE;
  off.height = PDF_SHADOW_SPRITE_SIZE;
  const octx = off.getContext('2d');
  if (!octx) return null;

  const inner = PDF_SHADOW_SPRITE_SIZE - PDF_SHADOW_PAD * 2;
  octx.shadowColor = isDarkMode ? 'rgba(0, 0, 0, 0.55)' : 'rgba(0, 0, 0, 0.16)';
  octx.shadowBlur = 18;
  octx.shadowOffsetX = 0;
  octx.shadowOffsetY = 5;
  octx.fillStyle = '#000000';
  octx.fillRect(PDF_SHADOW_PAD, PDF_SHADOW_PAD, inner, inner);

  // Punch out interior so only the exterior Gaussian shadow halo remains
  octx.shadowColor = 'transparent';
  octx.shadowBlur = 0;
  octx.shadowOffsetY = 0;
  octx.globalCompositeOperation = 'destination-out';
  octx.fillRect(PDF_SHADOW_PAD, PDF_SHADOW_PAD, inner, inner);

  pdfShadowSpriteCache[mode] = off;
  return off;
}

/**
 * Draws the PDF page drop shadow and paper sheet using a pre-baked 9-slice shadow sprite
 * (eliminating per-frame full-page Gaussian `ctx.shadowBlur` compositor passes while
 * matching `shadowBlur = 18 / safeScale, shadowOffsetY = 5 / safeScale`).
 */
export function drawPDFPageBackdropSheet(
  ctx: CanvasRenderingContext2D,
  pr: Rect,
  safeScale: number,
  pageBgCss: string,
  showShadow: boolean,
  isDarkMode: boolean
): void {
  if (showShadow) {
    const sprite = getPDFShadowSprite(isDarkMode);
    if (sprite) {
      const p = PDF_SHADOW_PAD / safeScale;
      const cX = Math.min(PDF_SHADOW_CORNER_INSET / safeScale, pr.width * 0.5);
      const cY = Math.min(PDF_SHADOW_CORNER_INSET / safeScale, pr.height * 0.5);
      const x0 = pr.x - p;
      const x1 = pr.x + cX;
      const x2 = pr.x + pr.width - cX;
      const x3 = pr.x + pr.width + p;
      const y0 = pr.y - p;
      const y1 = pr.y + cY;
      const y2 = pr.y + pr.height - cY;
      const y3 = pr.y + pr.height + p;
      const s = PDF_SHADOW_SLICE;
      const m = PDF_SHADOW_MID;
      const sEnd = s + m;

      // 4 corners
      ctx.drawImage(sprite, 0, 0, s, s, x0, y0, x1 - x0, y1 - y0);
      ctx.drawImage(sprite, sEnd, 0, s, s, x2, y0, x3 - x2, y1 - y0);
      ctx.drawImage(sprite, 0, sEnd, s, s, x0, y2, x1 - x0, y3 - y2);
      ctx.drawImage(sprite, sEnd, sEnd, s, s, x2, y2, x3 - x2, y3 - y2);

      // 4 edges (skipped if page is narrower than 2 * cornerInset)
      if (x2 > x1) {
        ctx.drawImage(sprite, s, 0, m, s, x1, y0, x2 - x1, y1 - y0);
        ctx.drawImage(sprite, s, sEnd, m, s, x1, y2, x2 - x1, y3 - y2);
      }
      if (y2 > y1) {
        ctx.drawImage(sprite, 0, s, s, m, x0, y1, x1 - x0, y2 - y1);
        ctx.drawImage(sprite, sEnd, s, s, m, x2, y1, x3 - x2, y2 - y1);
      }

      ctx.fillStyle = pageBgCss;
      ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
      return;
    }

    // Headless/non-DOM fallback
    ctx.save();
    ctx.shadowColor = isDarkMode ? 'rgba(0, 0, 0, 0.55)' : 'rgba(0, 0, 0, 0.16)';
    ctx.shadowBlur = 18 / safeScale;
    ctx.shadowOffsetY = 5 / safeScale;
    ctx.fillStyle = pageBgCss;
    ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
    ctx.restore();
    return;
  }

  ctx.fillStyle = pageBgCss;
  ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
}

const MAX_LINE_PATTERN_TILES = 32;
const gridPatternTileCache = new Map<string, { canvas: HTMLCanvasElement }>();
const gridPatternByCtx = new WeakMap<
  CanvasRenderingContext2D,
  { key: string; pattern: CanvasPattern }
>();
const ruledPatternTileCache = new Map<string, { canvas: HTMLCanvasElement }>();
const ruledPatternByCtx = new WeakMap<
  CanvasRenderingContext2D,
  { key: string; pattern: CanvasPattern }
>();

function getOrCreateRuledPattern(
  ctx: CanvasRenderingContext2D,
  strokeColor: string,
  tileSize: number,
  effectiveDpr: number
): CanvasPattern | null {
  if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') {
    return null;
  }
  const lineWidthPx = Math.max(1, Math.round(effectiveDpr));
  const key = `${strokeColor}|${tileSize}|${lineWidthPx}`;
  const cachedForCtx = ruledPatternByCtx.get(ctx);
  if (cachedForCtx && cachedForCtx.key === key) {
    return cachedForCtx.pattern;
  }

  let entry = ruledPatternTileCache.get(key);
  if (entry) {
    ruledPatternTileCache.delete(key);
    ruledPatternTileCache.set(key, entry);
  } else {
    const tile = document.createElement('canvas');
    tile.width = Math.max(4, Math.min(256, tileSize));
    tile.height = tileSize;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;
    tctx.strokeStyle = strokeColor;
    tctx.lineWidth = lineWidthPx;
    tctx.beginPath();
    tctx.moveTo(0, lineWidthPx * 0.5);
    tctx.lineTo(tile.width, lineWidthPx * 0.5);
    tctx.stroke();

    if (ruledPatternTileCache.size >= MAX_LINE_PATTERN_TILES) {
      const oldestKey = ruledPatternTileCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = ruledPatternTileCache.get(oldestKey);
        ruledPatternTileCache.delete(oldestKey);
        if (evicted) {
          evicted.canvas.width = 0;
          evicted.canvas.height = 0;
        }
      }
    }
    entry = { canvas: tile };
    ruledPatternTileCache.set(key, entry);
  }

  const pattern = ctx.createPattern(entry.canvas, 'repeat');
  if (!pattern) return null;
  ruledPatternByCtx.set(ctx, { key, pattern });
  return pattern;
}

function getOrCreateGridPattern(
  ctx: CanvasRenderingContext2D,
  strokeColor: string,
  tileSize: number,
  effectiveDpr: number,
  dashCountPerCell: number
): CanvasPattern | null {
  if (typeof document === 'undefined' || typeof ctx.createPattern !== 'function') {
    return null;
  }
  const lineWidthPx = Math.max(1, Math.round(effectiveDpr));
  const key = `${strokeColor}|${tileSize}|${lineWidthPx}|${dashCountPerCell}`;
  const cachedForCtx = gridPatternByCtx.get(ctx);
  if (cachedForCtx && cachedForCtx.key === key) {
    return cachedForCtx.pattern;
  }

  let entry = gridPatternTileCache.get(key);
  if (entry) {
    gridPatternTileCache.delete(key);
    gridPatternTileCache.set(key, entry);
  } else {
    const tile = document.createElement('canvas');
    tile.width = tileSize;
    tile.height = tileSize;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;
    const period = tileSize / Math.max(1, dashCountPerCell);
    const dash = period * 0.5;
    tctx.strokeStyle = strokeColor;
    tctx.lineWidth = lineWidthPx;
    tctx.setLineDash([dash, dash]);
    tctx.beginPath();
    tctx.moveTo(lineWidthPx * 0.5, 0);
    tctx.lineTo(lineWidthPx * 0.5, tileSize);
    tctx.moveTo(0, lineWidthPx * 0.5);
    tctx.lineTo(tileSize, lineWidthPx * 0.5);
    tctx.stroke();

    if (gridPatternTileCache.size >= MAX_LINE_PATTERN_TILES) {
      const oldestKey = gridPatternTileCache.keys().next().value;
      if (oldestKey !== undefined) {
        const evicted = gridPatternTileCache.get(oldestKey);
        gridPatternTileCache.delete(oldestKey);
        if (evicted) {
          evicted.canvas.width = 0;
          evicted.canvas.height = 0;
        }
      }
    }
    entry = { canvas: tile };
    gridPatternTileCache.set(key, entry);
  }

  const pattern = ctx.createPattern(entry.canvas, 'repeat');
  if (!pattern) return null;
  gridPatternByCtx.set(ctx, { key, pattern });
  return pattern;
}

export function drawBackgroundGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  background: CanvasBackground,
  isDarkMode: boolean,
  isWarmPaper: boolean,
  offsetX: number,
  offsetY: number,
  scale: number,
  baseSpacing = 40
): void {
  ctx.fillStyle = canvasBackgroundFill(isDarkMode, isWarmPaper);
  ctx.fillRect(0, 0, width, height);

  if (background === 'none') return;

  const spacing = Math.max(8, baseSpacing) * Math.max(scale, 0.1);
  if (spacing < 6) return;

  const strokeColor = isDarkMode
    ? 'rgba(255, 255, 255, 0.08)'
    : isWarmPaper
    ? 'rgba(130, 105, 70, 0.11)'
    : 'rgba(0, 0, 0, 0.08)';

  const startX = ((offsetX % spacing) + spacing) % spacing;
  const startY = ((offsetY % spacing) + spacing) % spacing;

  ctx.save();
  if (background === 'dots') {
    const dotFill = isDarkMode
      ? 'rgba(255, 255, 255, 0.18)'
      : isWarmPaper
      ? 'rgba(130, 105, 70, 0.22)'
      : 'rgba(0, 0, 0, 0.18)';
    const r = Math.max(1.1, Math.min(2.0, scale * 1.4));
    const approxCols = Math.ceil(width / spacing);
    const approxRows = Math.ceil(height / spacing);
    const approxDots = approxCols * approxRows;

    // For dense dot grids (e.g. zoomed out to 0.25x -> ~20k dots), use a scale-quantized
    // native-DPR CanvasPattern with exact floating-point DOMMatrix spacing (zero fractional drift,
    // crisp radius `r`, O(1) GPU draw call). For sparse grids or headless contexts without
    // DOMMatrix/createPattern, batch all dots into a single beginPath() + fill().
    let drewPattern = false;
    if (approxDots > 256 && typeof DOMMatrix !== 'undefined') {
      const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      const effectiveDpr = m ? Math.max(1, Math.hypot(m.a, m.b)) : 1;
      const tileSize = Math.max(16, Math.min(256, Math.round(spacing * effectiveDpr)));
      const tileScale = spacing / tileSize;
      const tileR = r / tileScale;
      const quantizedTileR = Math.round(tileR * 20) / 20;
      const pattern = getOrCreateDotPattern(ctx, dotFill, tileSize, quantizedTileR);
      if (pattern) {
        pattern.setTransform(
          new DOMMatrix()
            .translate(startX - spacing * 0.5, startY - spacing * 0.5)
            .scale(tileScale, tileScale)
        );
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
        drewPattern = true;
      }
    }

    if (!drewPattern) {
      ctx.fillStyle = dotFill;
      ctx.beginPath();
      const tau = Math.PI * 2;
      for (let x = startX; x < width; x += spacing) {
        for (let y = startY; y < height; y += spacing) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, tau);
        }
      }
      ctx.fill();
    }
  } else if (background === 'ruled') {
    let drewPattern = false;
    if (typeof DOMMatrix !== 'undefined') {
      const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      const effectiveDpr = m ? Math.max(1, Math.hypot(m.a, m.b)) : 1;
      const tileSize = Math.max(16, Math.min(256, Math.round(spacing * effectiveDpr)));
      const tileScale = spacing / tileSize;
      const pattern = getOrCreateRuledPattern(ctx, strokeColor, tileSize, effectiveDpr);
      if (pattern) {
        pattern.setTransform(
          new DOMMatrix().translate(0, startY).scale(tileScale, tileScale)
        );
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
        drewPattern = true;
      }
    }
    if (!drewPattern) {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = startY; y < height; y += spacing) {
        const py = Math.round(y) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(width, py);
      }
      ctx.stroke();
    }
  } else if (background === 'grid') {
    const gridStroke = isDarkMode
      ? 'rgba(255, 255, 255, 0.14)'
      : isWarmPaper
      ? 'rgba(118, 92, 58, 0.18)'
      : 'rgba(0, 0, 0, 0.14)';
    let drewPattern = false;
    if (typeof DOMMatrix !== 'undefined') {
      const m = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      const effectiveDpr = m ? Math.max(1, Math.hypot(m.a, m.b)) : 1;
      const tileSize = Math.max(16, Math.min(256, Math.round(spacing * effectiveDpr)));
      const tileScale = spacing / tileSize;
      const dashCountPerCell = Math.max(1, Math.round(spacing / 8));
      const pattern = getOrCreateGridPattern(
        ctx,
        gridStroke,
        tileSize,
        effectiveDpr,
        dashCountPerCell
      );
      if (pattern) {
        pattern.setTransform(
          new DOMMatrix().translate(startX, startY).scale(tileScale, tileScale)
        );
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, width, height);
        drewPattern = true;
      }
    }
    if (!drewPattern) {
      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (let x = startX; x < width; x += spacing) {
        const px = Math.round(x) + 0.5;
        ctx.moveTo(px, 0);
        ctx.lineTo(px, height);
      }
      for (let y = startY; y < height; y += spacing) {
        const py = Math.round(y) + 0.5;
        ctx.moveTo(0, py);
        ctx.lineTo(width, py);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function drawFillShape(
  ctx: CanvasRenderingContext2D,
  fill: FillShape,
  fillPresets: CodableColor[]
): void {
  if (fill.contours.length === 0) return;
  ctx.save();
  ctx.fillStyle = resolveFillColor(fill, fillPresets);
  ctx.beginPath();
  for (const loop of fill.contours) {
    if (loop.length < 3) continue;
    ctx.moveTo(loop[0].x, loop[0].y);
    for (let i = 1; i < loop.length; i++) {
      ctx.lineTo(loop[i].x, loop[i].y);
    }
    ctx.closePath();
  }
  ctx.fill('evenodd');
  ctx.restore();
}

let highlighterScratchCanvas: HTMLCanvasElement | null = null;
const MAX_PERSISTENT_SCRATCH_DIM = 2048;
const MAX_PERSISTENT_SCRATCH_PIXELS = 4 * 1024 * 1024;

function acquireHighlighterScratchCanvas(
  width: number,
  height: number
): { canvas: HTMLCanvasElement; disposable: boolean } | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  // Oversized exports (e.g. 8192x8192) use a disposable scratch canvas so we never retain 256MB VRAM
  if (
    width > MAX_PERSISTENT_SCRATCH_DIM ||
    height > MAX_PERSISTENT_SCRATCH_DIM ||
    width * height > MAX_PERSISTENT_SCRATCH_PIXELS
  ) {
    const temp = document.createElement('canvas');
    temp.width = width;
    temp.height = height;
    return { canvas: temp, disposable: true };
  }
  if (!highlighterScratchCanvas) {
    highlighterScratchCanvas = document.createElement('canvas');
  }
  const curW = highlighterScratchCanvas.width;
  const curH = highlighterScratchCanvas.height;
  // Shrink if previously over cap, or grow monotonically up to cap to avoid per-frame reallocs
  const oversized =
    curW > MAX_PERSISTENT_SCRATCH_DIM ||
    curH > MAX_PERSISTENT_SCRATCH_DIM ||
    curW * curH > MAX_PERSISTENT_SCRATCH_PIXELS;
  if (oversized || curW < width || curH < height) {
    const nextW = oversized ? width : Math.min(MAX_PERSISTENT_SCRATCH_DIM, Math.max(curW, width));
    const nextH = oversized ? height : Math.min(MAX_PERSISTENT_SCRATCH_DIM, Math.max(curH, height));
    highlighterScratchCanvas.width = nextW;
    highlighterScratchCanvas.height = nextH;
  }
  return { canvas: highlighterScratchCanvas, disposable: false };
}

export function releaseHighlighterScratchCanvas(): void {
  if (highlighterScratchCanvas) {
    highlighterScratchCanvas.width = 0;
    highlighterScratchCanvas.height = 0;
    highlighterScratchCanvas = null;
  }
}

/**
 * Renders a contiguous batch of same-opacity highlighter strokes at alpha = 1.0 onto an
 * offscreen transparency layer, then composites that layer once at `layerAlpha` using
 * multiply (Light/Warm/PDF) or screen (Dark/SmartInvert) so overlapping strokes NEVER darken.
 */
export function drawHighlighterBatch(
  ctx: CanvasRenderingContext2D,
  strokes: Stroke[],
  penPresets: CodableColor[],
  sharpiePresets: CodableColor[],
  highlighterPresets: CodableColor[] = DEFAULT_HIGHLIGHTER_LIGHT_PRESETS,
  isDarkMode = false,
  options?: {
    isTransparentBackground?: boolean;
    pdfAppearance?: PDFPageAppearance;
  }
): void {
  const valid = strokes.filter((s) => s.points.length >= 1 && !s.isEraser);
  if (valid.length === 0) return;

  const layerAlpha = Math.max(0.1, Math.min(0.9, strokeHighlighterOpacity(valid[0])));
  const compositeOp: GlobalCompositeOperation = options?.isTransparentBackground
    ? 'source-over'
    : options?.pdfAppearance
      ? options.pdfAppearance === 'smartInvert'
        ? 'screen'
        : 'multiply'
      : isDarkMode
        ? 'screen'
        : 'multiply';

  const drawOpaqueStroke = (targetCtx: CanvasRenderingContext2D, s: Stroke) => {
    const c = resolveStrokeColor(s, penPresets, sharpiePresets, highlighterPresets);
    targetCtx.strokeStyle = colorToCss({ r: c.r, g: c.g, b: c.b, a: 1 });
    targetCtx.fillStyle = targetCtx.strokeStyle;
    targetCtx.lineWidth = s.lineWidth;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';
    const dotCenter = singleDotCenter(s.points);
    if (dotCenter) {
      targetCtx.beginPath();
      targetCtx.arc(dotCenter.x, dotCenter.y, Math.max(0.5, s.lineWidth / 2), 0, Math.PI * 2);
      targetCtx.fill();
    } else {
      const cachedPath = getCachedStrokePath2D(s);
      if (cachedPath) {
        targetCtx.stroke(cachedPath);
      } else {
        targetCtx.beginPath();
        traceStrokeToContext(targetCtx, s);
        targetCtx.stroke();
      }
    }
  };

  const cw = ctx.canvas?.width ?? 0;
  const ch = ctx.canvas?.height ?? 0;

  if (cw <= 0 || ch <= 0 || typeof document === 'undefined' || typeof ctx.getTransform !== 'function') {
    ctx.save();
    ctx.globalAlpha = layerAlpha;
    ctx.globalCompositeOperation = compositeOp;
    for (const s of valid) drawOpaqueStroke(ctx, s);
    ctx.restore();
    return;
  }

  // Compute tight integer device-pixel dirty rect so scratch buffer stays small & bit-exact
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of valid) {
    const b = strokeBounds(s);
    if (!b) continue;
    const pad = Math.max(s.lineWidth, 8);
    if (b.x - pad < minX) minX = b.x - pad;
    if (b.y - pad < minY) minY = b.y - pad;
    if (b.x + b.width + pad > maxX) maxX = b.x + b.width + pad;
    if (b.y + b.height + pad > maxY) maxY = b.y + b.height + pad;
  }
  if (!Number.isFinite(minX)) return;

  const m = ctx.getTransform();
  const corners = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  let devMinX = Infinity;
  let devMinY = Infinity;
  let devMaxX = -Infinity;
  let devMaxY = -Infinity;
  for (const pt of corners) {
    const dx = m.a * pt.x + m.c * pt.y + m.e;
    const dy = m.b * pt.x + m.d * pt.y + m.f;
    if (dx < devMinX) devMinX = dx;
    if (dy < devMinY) devMinY = dy;
    if (dx > devMaxX) devMaxX = dx;
    if (dy > devMaxY) devMaxY = dy;
  }
  const rx = Math.max(0, Math.floor(devMinX) - 2);
  const ry = Math.max(0, Math.floor(devMinY) - 2);
  const rx2 = Math.min(cw, Math.ceil(devMaxX) + 2);
  const ry2 = Math.min(ch, Math.ceil(devMaxY) + 2);
  const rw = rx2 - rx;
  const rh = ry2 - ry;
  if (rw <= 0 || rh <= 0) return;

  const acquired = acquireHighlighterScratchCanvas(rw, rh);
  const hctx = acquired?.canvas.getContext('2d') ?? null;
  if (!acquired || !hctx) {
    ctx.save();
    ctx.globalAlpha = layerAlpha;
    ctx.globalCompositeOperation = compositeOp;
    for (const s of valid) drawOpaqueStroke(ctx, s);
    ctx.restore();
    return;
  }

  hctx.save();
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, rw, rh);
  // Exact integer device-pixel shift (-rx, -ry) preserves bit-identical subpixel alignment
  hctx.setTransform(m.a, m.b, m.c, m.d, m.e - rx, m.f - ry);
  hctx.globalAlpha = 1;
  hctx.globalCompositeOperation = 'source-over';
  for (const s of valid) {
    drawOpaqueStroke(hctx, s);
  }
  hctx.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = layerAlpha;
  ctx.globalCompositeOperation = compositeOp;
  ctx.drawImage(acquired.canvas, 0, 0, rw, rh, rx, ry, rw, rh);
  ctx.restore();

  if (acquired.disposable) {
    acquired.canvas.width = 0;
    acquired.canvas.height = 0;
  }
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  penPresets: CodableColor[],
  sharpiePresets: CodableColor[],
  isDarkMode: boolean,
  eraserWidthOverride?: number,
  pdfSharpieMode?: 'multiply' | 'translucent',
  highlighterPresets: CodableColor[] = DEFAULT_HIGHLIGHTER_LIGHT_PRESETS,
  isTransparentBackground = false
): void {
  if (stroke.isHighlighter && !stroke.isEraser) {
    drawHighlighterBatch(ctx, [stroke], penPresets, sharpiePresets, highlighterPresets, isDarkMode, {
      isTransparentBackground,
      pdfAppearance:
        pdfSharpieMode === 'translucent'
          ? 'smartInvert'
          : pdfSharpieMode === 'multiply'
            ? 'original'
            : undefined,
    });
    return;
  }
  if (stroke.points.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const dotCenter = singleDotCenter(stroke.points);
  if (dotCenter) {
    if (stroke.isEraser) {
      const diameter = Math.max(12, eraserWidthOverride ?? stroke.lineWidth);
      ctx.fillStyle = 'rgba(255, 59, 48, 0.28)';
      ctx.beginPath();
      ctx.arc(dotCenter.x, dotCenter.y, Math.max(0.5, diameter / 2), 0, Math.PI * 2);
      ctx.fill();
    } else if (stroke.isSharpie) {
      const glow = resolveStrokeColor(stroke, penPresets, sharpiePresets, highlighterPresets);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = colorToCss(glow, 1);
      ctx.beginPath();
      ctx.arc(dotCenter.x, dotCenter.y, Math.max(0.5, (stroke.lineWidth + 3) / 2), 0, Math.PI * 2);
      ctx.fill();

      const usesDarkCore = pdfSharpieMode ? pdfSharpieMode === 'translucent' : isDarkMode;
      ctx.fillStyle = usesDarkCore ? '#000000' : '#ffffff';
      ctx.beginPath();
      ctx.arc(dotCenter.x, dotCenter.y, Math.max(0.5, stroke.lineWidth / 2), 0, Math.PI * 2);
      ctx.fill();
    } else {
      const c = resolveStrokeColor(stroke, penPresets, sharpiePresets, highlighterPresets);
      ctx.fillStyle = colorToCss(c);
      ctx.beginPath();
      ctx.arc(dotCenter.x, dotCenter.y, Math.max(0.5, stroke.lineWidth / 2), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const cachedPath = getCachedStrokePath2D(stroke);
  const strokeCurrent = () => {
    if (cachedPath) {
      ctx.stroke(cachedPath);
    } else {
      ctx.stroke();
    }
  };
  if (!cachedPath) {
    ctx.beginPath();
    traceStrokeToContext(ctx, stroke);
  }

  if (stroke.isEraser) {
    ctx.strokeStyle = 'rgba(255, 59, 48, 0.28)';
    ctx.lineWidth = eraserWidthOverride ?? stroke.lineWidth;
    strokeCurrent();
  } else if (stroke.isSharpie) {
    const glow = resolveStrokeColor(stroke, penPresets, sharpiePresets, highlighterPresets);
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = colorToCss(glow, 1);
    ctx.lineWidth = stroke.lineWidth + 3;
    strokeCurrent();

    const usesDarkCore = pdfSharpieMode ? pdfSharpieMode === 'translucent' : isDarkMode;
    ctx.strokeStyle = usesDarkCore ? '#000000' : '#ffffff';
    ctx.lineWidth = stroke.lineWidth;
    strokeCurrent();
  } else {
    const c = resolveStrokeColor(stroke, penPresets, sharpiePresets, highlighterPresets);
    ctx.strokeStyle = colorToCss(c);
    ctx.lineWidth = stroke.lineWidth;
    strokeCurrent();
  }
  ctx.restore();
}

type ExtendedZSortRank = [number, number, number, number, number, number, number];

function clampHighlighterSortRank(natural: ZOrderRank, firstInkRank: ZOrderRank | null): ExtendedZSortRank {
  const eff = firstInkRank && compareZOrderRank(firstInkRank, natural) < 0 ? firstInkRank : natural;
  return [eff[0], eff[1], eff[2], 0, natural[0], natural[1], natural[2]];
}

function nonHighlighterSortRank(natural: ZOrderRank): ExtendedZSortRank {
  return [natural[0], natural[1], natural[2], 1, natural[0], natural[1], natural[2]];
}

function compareExtendedZSortRank(a: ExtendedZSortRank, b: ExtendedZSortRank): number {
  for (let i = 0; i < 7; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

type ZRenderEntry =
  | { kind: 'image'; item: PlacedImage; rank: ExtendedZSortRank }
  | { kind: 'fill'; item: FillShape; rank: ExtendedZSortRank }
  | { kind: 'shape'; item: CanvasShape; rank: ExtendedZSortRank }
  | { kind: 'stroke'; item: Stroke; rank: ExtendedZSortRank }
  | { kind: 'text'; item: TextLabel; rank: ExtendedZSortRank };

/**
 * Unified Z-order renderer used by live CanvasStage (canvas + PDF modes), exports (PNG/JPEG),
 * and board/scene thumbnails. Highlighters always clamp behind the earliest pen/sharpie stroke.
 * Contiguous same-opacity highlighter strokes (including an optional active live highlighter stroke)
 * batch into one no-overlap transparency layer.
 */
export function drawCanvasItemsInZOrder(
  ctx: CanvasRenderingContext2D,
  params: {
    strokes: Stroke[];
    placedImages: PlacedImage[];
    fills: FillShape[];
    shapes: CanvasShape[];
    textLabels: TextLabel[];
    penPresets: CodableColor[];
    sharpiePresets: CodableColor[];
    highlighterPresets?: CodableColor[];
    fillPresets: CodableColor[];
    shapePresets?: CodableColor[];
    textPresets?: CodableColor[];
    isDarkMode: boolean;
    canvasBgCss?: string;
    isTransparentBackground?: boolean;
    pdfAppearance?: PDFPageAppearance;
    visibleRect?: Rect;
    imageLookup: (img: PlacedImage) => HTMLImageElement | ImageBitmap | null | undefined;
    skipTextId?: string | null;
    skipEraserStrokes?: boolean;
    eraserWidthOverride?: number;
    extraLiveHighlighterStroke?: Stroke | null;
    renderSlice?: 'all' | 'belowLiveHighlighter' | 'aboveLiveHighlighter';
    excludeIds?: {
      strokes?: ReadonlySet<string>;
      images?: ReadonlySet<string>;
      fills?: ReadonlySet<string>;
      shapes?: ReadonlySet<string>;
      textLabels?: ReadonlySet<string>;
    };
    collectTrailingHighlighterBatch?: {
      opacityKey: number;
      outStrokes: Stroke[];
    };
  }
): void {
  const highlighterPresets = params.highlighterPresets ?? DEFAULT_HIGHLIGHTER_LIGHT_PRESETS;
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;
  const vis = params.visibleRect;
  const ex = params.excludeIds;
  const renderSlice = params.renderSlice ?? 'all';
  const pdfSharpieMode: 'multiply' | 'translucent' | undefined = params.pdfAppearance
    ? params.pdfAppearance === 'smartInvert'
      ? 'translucent'
      : 'multiply'
    : undefined;

  // Compute the minimum natural rank among visible non-eraser, non-highlighter strokes
  // (pen & sharpie). Every highlighter clamps strictly behind this boundary.
  let firstInkRank: ZOrderRank | null = null;
  for (let i = 0; i < params.strokes.length; i++) {
    const s = params.strokes[i];
    if (s.isEraser || s.isHighlighter) continue;
    if (ex?.strokes?.has(s.id)) continue;
    if (vis) {
      const sb = strokeBounds(s);
      if (sb && !rectsIntersect(sb, vis)) continue;
    }
    const r = effectiveZOrderRank(s.zOrder, 3, i);
    if (!firstInkRank || compareZOrderRank(r, firstInkRank) < 0) {
      firstInkRank = r;
    }
  }
  const sliceBoundary: ExtendedZSortRank | null = firstInkRank
    ? [firstInkRank[0], firstInkRank[1], firstInkRank[2], 1, 0, 0, 0]
    : null;

  const entries: ZRenderEntry[] = [];
  const pushIfInSlice = (entry: ZRenderEntry) => {
    if (renderSlice === 'belowLiveHighlighter') {
      if (sliceBoundary && compareExtendedZSortRank(entry.rank, sliceBoundary) >= 0) return;
    } else if (renderSlice === 'aboveLiveHighlighter') {
      if (!sliceBoundary || compareExtendedZSortRank(entry.rank, sliceBoundary) < 0) return;
    }
    entries.push(entry);
  };

  for (let i = 0; i < params.placedImages.length; i++) {
    const img = params.placedImages[i];
    if (ex?.images?.has(img.id)) continue;
    if (vis) {
      const captionPad = img.caption?.trim() ? 28 : 0;
      const b = imageRotatedBoundingBox(img);
      const padded: Rect = {
        x: b.x - captionPad,
        y: b.y - captionPad,
        width: b.width + captionPad * 2,
        height: b.height + captionPad * 2,
      };
      if (!rectsIntersect(padded, vis)) continue;
    }
    pushIfInSlice({
      kind: 'image',
      item: img,
      rank: nonHighlighterSortRank(effectiveZOrderRank(img.zOrder, 0, i)),
    });
  }

  for (let i = 0; i < params.fills.length; i++) {
    const f = params.fills[i];
    if (ex?.fills?.has(f.id)) continue;
    if (vis) {
      const fb = fillBoundingBox(f);
      if (fb && !rectsIntersect(fb, vis)) continue;
    }
    pushIfInSlice({
      kind: 'fill',
      item: f,
      rank: nonHighlighterSortRank(effectiveZOrderRank(f.zOrder, 1, i)),
    });
  }

  for (let i = 0; i < params.shapes.length; i++) {
    const sh = params.shapes[i];
    if (ex?.shapes?.has(sh.id)) continue;
    if (vis && !rectsIntersect(shapeRotatedBoundingBox(sh), vis)) continue;
    pushIfInSlice({
      kind: 'shape',
      item: sh,
      rank: nonHighlighterSortRank(effectiveZOrderRank(sh.zOrder, 2, i)),
    });
  }

  for (let i = 0; i < params.strokes.length; i++) {
    const s = params.strokes[i];
    if (params.skipEraserStrokes && s.isEraser) continue;
    if (ex?.strokes?.has(s.id)) continue;
    if (vis) {
      const sb = strokeBounds(s);
      if (sb && !rectsIntersect(sb, vis)) continue;
    }
    const natural = effectiveZOrderRank(s.zOrder, 3, i);
    const sortRank =
      s.isHighlighter && !s.isEraser
        ? clampHighlighterSortRank(natural, firstInkRank)
        : nonHighlighterSortRank(natural);
    pushIfInSlice({ kind: 'stroke', item: s, rank: sortRank });
  }

  const liveH = params.extraLiveHighlighterStroke;
  if (liveH && liveH.isHighlighter && !liveH.isEraser) {
    const sb = strokeBounds(liveH);
    if (!vis || !sb || rectsIntersect(sb, vis)) {
      const natural: ZOrderRank = [
        1,
        typeof liveH.zOrder === 'number' ? liveH.zOrder : Number.MAX_SAFE_INTEGER,
        params.strokes.length,
      ];
      pushIfInSlice({
        kind: 'stroke',
        item: liveH,
        rank: clampHighlighterSortRank(natural, firstInkRank),
      });
    }
  }

  for (let i = 0; i < params.textLabels.length; i++) {
    const lbl = params.textLabels[i];
    if (!lbl.text || lbl.id === params.skipTextId) continue;
    if (ex?.textLabels?.has(lbl.id)) continue;
    if (vis && !rectsIntersect(textLabelRotatedBoundingBox(lbl), vis)) continue;
    pushIfInSlice({
      kind: 'text',
      item: lbl,
      rank: nonHighlighterSortRank(effectiveZOrderRank(lbl.zOrder, 4, i)),
    });
  }

  entries.sort((a, b) => compareExtendedZSortRank(a.rank, b.rank));

  let renderLimit = entries.length;
  if (params.collectTrailingHighlighterBatch) {
    const targetKey = params.collectTrailingHighlighterBatch.opacityKey;
    let cutoff = entries.length;
    if (sliceBoundary && renderSlice === 'all') {
      const idxAtBoundary = entries.findIndex(
        (e) => compareExtendedZSortRank(e.rank, sliceBoundary) >= 0
      );
      if (idxAtBoundary >= 0) cutoff = idxAtBoundary;
    }
    const collected: Stroke[] = [];
    let end = cutoff;
    while (end > 0) {
      const e = entries[end - 1];
      if (
        e.kind === 'stroke' &&
        e.item.isHighlighter &&
        !e.item.isEraser &&
        Math.round(strokeHighlighterOpacity(e.item) * 100) === targetKey
      ) {
        collected.push(e.item);
        end -= 1;
      } else {
        break;
      }
    }
    collected.reverse();
    params.collectTrailingHighlighterBatch.outStrokes.push(...collected);
    if (cutoff < entries.length) {
      entries.splice(end, cutoff - end);
      renderLimit = entries.length;
    } else {
      renderLimit = end;
    }
  }

  let idx = 0;
  while (idx < renderLimit) {
    const entry = entries[idx];
    if (entry.kind === 'image') {
      const el = params.imageLookup(entry.item);
      if (el) drawPlacedImage(ctx, entry.item, el, params.isDarkMode);
      idx += 1;
    } else if (entry.kind === 'fill') {
      drawFillShape(ctx, entry.item, params.fillPresets);
      idx += 1;
    } else if (entry.kind === 'shape') {
      drawCanvasShape(ctx, entry.item, shapePresets, params.canvasBgCss);
      idx += 1;
    } else if (entry.kind === 'text') {
      drawTextLabel(ctx, entry.item, textPresets, params.isDarkMode);
      idx += 1;
    } else {
      const s = entry.item;
      if (s.isHighlighter && !s.isEraser) {
        const opacityKey = Math.round(strokeHighlighterOpacity(s) * 100);
        const batch: Stroke[] = [s];
        let next = idx + 1;
        while (next < renderLimit) {
          const ne = entries[next];
          if (
            ne.kind === 'stroke' &&
            ne.item.isHighlighter &&
            !ne.item.isEraser &&
            Math.round(strokeHighlighterOpacity(ne.item) * 100) === opacityKey
          ) {
            batch.push(ne.item);
            next += 1;
          } else {
            break;
          }
        }
        drawHighlighterBatch(ctx, batch, params.penPresets, params.sharpiePresets, highlighterPresets, params.isDarkMode, {
          isTransparentBackground: params.isTransparentBackground,
          pdfAppearance: params.pdfAppearance,
        });
        idx = next;
      } else {
        drawStroke(
          ctx,
          s,
          params.penPresets,
          params.sharpiePresets,
          params.isDarkMode,
          s.isEraser ? params.eraserWidthOverride : undefined,
          pdfSharpieMode,
          highlighterPresets,
          params.isTransparentBackground
        );
        idx += 1;
      }
    }
  }
}

interface FeatheredCacheEntry {
  canvas: HTMLCanvasElement;
  bytes: number;
}

const MAX_FEATHERED_CACHE_ENTRIES = 48;
const MAX_FEATHERED_CACHE_BYTES = 48 * 1024 * 1024;
const featheredCanvasCache = new Map<string, FeatheredCacheEntry>();
let featheredCacheBytes = 0;

function releaseFeatheredEntry(entry: FeatheredCacheEntry): void {
  featheredCacheBytes = Math.max(0, featheredCacheBytes - entry.bytes);
  entry.canvas.width = 0;
  entry.canvas.height = 0;
}

export function pruneFeatheredCanvasCache(keepKeys?: ReadonlySet<string>): void {
  if (!keepKeys) {
    for (const entry of featheredCanvasCache.values()) {
      releaseFeatheredEntry(entry);
    }
    featheredCanvasCache.clear();
    featheredCacheBytes = 0;
    return;
  }
  for (const [key, entry] of featheredCanvasCache.entries()) {
    if (!keepKeys.has(key)) {
      featheredCanvasCache.delete(key);
      releaseFeatheredEntry(entry);
    }
  }
}

/**
 * Generates (and caches) a soft 4-sided alpha-feathered canvas for an image
 * so it blends smoothly into any canvas background (light, warm paper, dark, or grid).
 */
export function getFeatheredImageCanvas(
  cacheKey: string,
  htmlImg: HTMLImageElement | ImageBitmap
): HTMLCanvasElement | null {
  const cached = featheredCanvasCache.get(cacheKey);
  if (cached) {
    // LRU touch
    featheredCanvasCache.delete(cacheKey);
    featheredCanvasCache.set(cacheKey, cached);
    return cached.canvas;
  }
  if (typeof document === 'undefined') return null;

  const srcW = 'naturalWidth' in htmlImg ? htmlImg.naturalWidth || htmlImg.width : htmlImg.width;
  const srcH = 'naturalHeight' in htmlImg ? htmlImg.naturalHeight || htmlImg.height : htmlImg.height;
  if (srcW <= 0 || srcH <= 0) return null;

  const scaleDown = Math.min(1, 1200 / Math.max(srcW, srcH, 1));
  const w = Math.max(2, Math.round(srcW * scaleDown));
  const h = Math.max(2, Math.round(srcH * scaleDown));

  const off = document.createElement('canvas');
  off.width = w;
  off.height = h;
  const octx = off.getContext('2d');
  if (!octx) return null;

  octx.drawImage(htmlImg, 0, 0, w, h);

  const feather = Math.min(Math.max(Math.min(w, h) * 0.12, 8), 48);
  octx.globalCompositeOperation = 'destination-out';

  const makeGrad = (x0: number, y0: number, x1: number, y1: number) => {
    const g = octx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.45)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    return g;
  };

  // Top
  octx.fillStyle = makeGrad(0, 0, 0, feather);
  octx.fillRect(0, 0, w, feather);
  // Bottom
  octx.fillStyle = makeGrad(0, h, 0, h - feather);
  octx.fillRect(0, h - feather, w, feather);
  // Left
  octx.fillStyle = makeGrad(0, 0, feather, 0);
  octx.fillRect(0, 0, feather, h);
  // Right
  octx.fillStyle = makeGrad(w, 0, w - feather, 0);
  octx.fillRect(w - feather, 0, feather, h);

  const bytes = w * h * 4;
  while (
    featheredCanvasCache.size > 0 &&
    (featheredCanvasCache.size >= MAX_FEATHERED_CACHE_ENTRIES ||
      featheredCacheBytes + bytes > MAX_FEATHERED_CACHE_BYTES)
  ) {
    const oldestKey = featheredCanvasCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = featheredCanvasCache.get(oldestKey);
    featheredCanvasCache.delete(oldestKey);
    if (evicted) releaseFeatheredEntry(evicted);
  }
  featheredCanvasCache.set(cacheKey, { canvas: off, bytes });
  featheredCacheBytes += bytes;
  return off;
}

export function drawPlacedImage(
  ctx: CanvasRenderingContext2D,
  img: PlacedImage,
  htmlImg: HTMLImageElement | ImageBitmap,
  isDarkMode = false
): void {
  const { width, height } = img.size;
  if (width <= 0 || height <= 0) return;
  ctx.save();
  const cx = img.position.x + width / 2;
  const cy = img.position.y + height / 2;
  ctx.translate(cx, cy);
  if (img.rotation) {
    ctx.rotate(img.rotation);
  }

  let drawSource: HTMLImageElement | ImageBitmap | HTMLCanvasElement = htmlImg;
  if (img.blurEdges) {
    const feathered = getFeatheredImageCanvas(`${img.id}`, htmlImg);
    if (feathered) drawSource = feathered;
  }
  ctx.drawImage(drawSource, -width / 2, -height / 2, width, height);

  // Optional 1pt theme-adaptive border (black in light mode, white in dark mode)
  if (img.hasBorder) {
    ctx.strokeStyle = isDarkMode ? '#ffffff' : '#000000';
    ctx.lineWidth = 1;
    ctx.strokeRect(-width / 2, -height / 2, width, height);
  }

  // Optional tiny monospace caption centered below the image
  const caption = img.caption?.trim();
  if (caption) {
    const captionSize = 10.5;
    ctx.font = monospaceCanvasFont(captionSize, false, false);
    ctx.fillStyle = isDarkMode ? 'rgba(255, 255, 255, 0.78)' : 'rgba(0, 0, 0, 0.75)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const lines = caption.split('\n');
    const lineH = captionSize * 1.32;
    let y = height / 2 + 5;
    for (const line of lines) {
      ctx.fillText(line, 0, y);
      y += lineH;
    }
  }

  ctx.restore();
}

export function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
}

async function preloadImagesMap(
  placedImages: PlacedImage[],
  visibleRect?: Rect
): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  for (const img of placedImages) {
    if (visibleRect && !rectsIntersect(imageRotatedBoundingBox(img), visibleRect)) continue;
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      map.set(img.id, el);
    } catch {
      // skip undecodable image
    }
  }
  return map;
}

/**
 * Renders transparent high-DPI PNG data URL matching StrokeRenderer.pngData.
 */
export async function renderPNGBlob(params: {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  penPresets: CodableColor[];
  sharpiePresets: CodableColor[];
  highlighterPresets?: CodableColor[];
  fillPresets: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  isDarkMode: boolean;
  isWarmPaper?: boolean;
  scale?: number;
}): Promise<Blob | null> {
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];
  const bounds = boundingBox(params.strokes, params.placedImages, params.fills, 24, shapes, textLabels);
  if (!bounds) return null;

  const exportScale = Math.min(params.scale ?? 3, 8192 / Math.max(bounds.width, bounds.height));
  const w = Math.max(1, Math.round(bounds.width * exportScale));
  const h = Math.max(1, Math.round(bounds.height * exportScale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imgMap = await preloadImagesMap(params.placedImages);
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-bounds.x, -bounds.y);
  drawCanvasItemsInZOrder(ctx, {
    strokes: params.strokes,
    placedImages: params.placedImages,
    fills: params.fills,
    shapes,
    textLabels,
    penPresets: params.penPresets,
    sharpiePresets: params.sharpiePresets,
    highlighterPresets: params.highlighterPresets,
    fillPresets: params.fillPresets,
    shapePresets: params.shapePresets,
    textPresets: params.textPresets,
    isDarkMode: params.isDarkMode,
    canvasBgCss,
    isTransparentBackground: true,
    imageLookup: (img) => imgMap.get(img.id),
    skipEraserStrokes: true,
  });
  ctx.restore();

  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
}

/**
 * Renders an opaque high-DPI JPEG Blob with the canvas background filled
 * using the active theme color (Dark, Warm Paper, or Light) or pure white
 * based on the user's Export Theme setting.
 */
export async function renderJPEGBlob(params: {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  penPresets: CodableColor[];
  sharpiePresets: CodableColor[];
  highlighterPresets?: CodableColor[];
  fillPresets: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  isDarkMode: boolean;
  isWarmPaper?: boolean;
  scale?: number;
  quality?: number;
}): Promise<Blob | null> {
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];
  const bounds = boundingBox(params.strokes, params.placedImages, params.fills, 24, shapes, textLabels);
  if (!bounds) return null;

  const exportScale = Math.min(params.scale ?? 3, 8192 / Math.max(bounds.width, bounds.height));
  const w = Math.max(1, Math.round(bounds.width * exportScale));
  const h = Math.max(1, Math.round(bounds.height * exportScale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);
  ctx.fillStyle = canvasBgCss;
  ctx.fillRect(0, 0, w, h);

  const imgMap = await preloadImagesMap(params.placedImages);

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-bounds.x, -bounds.y);
  drawCanvasItemsInZOrder(ctx, {
    strokes: params.strokes,
    placedImages: params.placedImages,
    fills: params.fills,
    shapes,
    textLabels,
    penPresets: params.penPresets,
    sharpiePresets: params.sharpiePresets,
    highlighterPresets: params.highlighterPresets,
    fillPresets: params.fillPresets,
    shapePresets: params.shapePresets,
    textPresets: params.textPresets,
    isDarkMode: params.isDarkMode,
    canvasBgCss,
    imageLookup: (img) => imgMap.get(img.id),
    skipEraserStrokes: true,
  });
  ctx.restore();

  const quality = Math.max(0.1, Math.min(1, params.quality ?? 0.92));
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
}

/**
 * Renders a single annotated PDF page as a crisp high-DPI PNG or JPEG Blob,
 * mirroring Native `StrokeRenderer.renderPDFPageImageData`.
 */
export async function renderPDFPageImageBlob(params: {
  pdfDocument: PDFCanvasDocument;
  pageIndex: number;
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  penPresets: CodableColor[];
  sharpiePresets: CodableColor[];
  highlighterPresets?: CodableColor[];
  fillPresets: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  format: 'image/png' | 'image/jpeg';
  scale?: number;
  quality?: number;
}): Promise<Blob | null> {
  const { pdfDocument } = params;
  if (!pdfDocument.pdfDataBase64 || pdfDocument.pageSizes.length === 0) return null;
  const safeIdx = clampPDFPageIndex(pdfDocument, params.pageIndex);
  const pr = pdfPageRect(pdfDocument, safeIdx);
  if (pr.width <= 0 || pr.height <= 0) return null;

  const exportScale = Math.min(params.scale ?? 2.5, 4096 / Math.max(pr.width, pr.height, 1));
  const w = Math.max(1, Math.round(pr.width * exportScale));
  const h = Math.max(1, Math.round(pr.height * exportScale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  const pageCanvas = await renderPDFPageSnapshot(pdfDocument.pdfDataBase64, safeIdx, w);
  if (pageCanvas) {
    ctx.drawImage(pageCanvas, 0, 0, w, h);
    pageCanvas.width = 0;
    pageCanvas.height = 0;
  }

  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];
  const imgMap = await preloadImagesMap(params.placedImages, pr);

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-pr.x, -pr.y);
  ctx.beginPath();
  ctx.rect(pr.x, pr.y, pr.width, pr.height);
  ctx.clip();

  drawCanvasItemsInZOrder(ctx, {
    strokes: params.strokes,
    placedImages: params.placedImages,
    fills: params.fills,
    shapes,
    textLabels,
    penPresets: params.penPresets,
    sharpiePresets: params.sharpiePresets,
    highlighterPresets: params.highlighterPresets,
    fillPresets: params.fillPresets,
    shapePresets: params.shapePresets,
    textPresets: params.textPresets,
    isDarkMode: false,
    canvasBgCss: '#ffffff',
    pdfAppearance: 'original',
    visibleRect: pr,
    imageLookup: (img) => imgMap.get(img.id),
    skipEraserStrokes: true,
  });
  ctx.restore();

  const quality = Math.max(0.1, Math.min(1, params.quality ?? 0.92));
  return new Promise((resolve) =>
    canvas.toBlob((b) => resolve(b), params.format, params.format === 'image/jpeg' ? quality : undefined)
  );
}

/**
 * Renders a board thumbnail PNG data URL for Welcome screen cards & list rows.
 */
export async function renderBoardThumbnailDataUrl(params: {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  pdfDocument?: PDFCanvasDocument | null;
  penPresets: CodableColor[];
  sharpiePresets: CodableColor[];
  highlighterPresets?: CodableColor[];
  fillPresets: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  isDarkMode: boolean;
  isWarmPaper: boolean;
  width?: number;
  height?: number;
}): Promise<string | null> {
  const isPDFThumb = Boolean(params.pdfDocument && params.pdfDocument.pageSizes.length > 0);
  const w = params.width ?? (isPDFThumb ? 312 : 372);
  const h = params.height ?? (isPDFThumb ? 420 : 372);
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];

  // PDF Document Canvas thumbnail: render page 1 + annotations clipped to page 1
  if (params.pdfDocument && params.pdfDocument.pageSizes.length > 0) {
    const pdfDoc = params.pdfDocument;
    const pr = pdfPageRect(pdfDoc, 0);
    if (pr.width <= 0 || pr.height <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    drawPDFDeskBackdrop(ctx, w, h, params.isDarkMode);

    const isPortraitPage = pr.height >= pr.width;
    const sc = isPortraitPage
      ? Math.max(w / pr.width, h / pr.height)
      : Math.min((w - 20) / pr.width, (h - 20) / pr.height);
    const ox = (w - pr.width * sc) / 2 - pr.x * sc;
    const oy = isPortraitPage
      ? -pr.y * sc
      : (h - pr.height * sc) / 2 - pr.y * sc;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sc, sc);

    // Page shadow & paper sheet
    ctx.save();
    if (!isPortraitPage) {
      ctx.shadowColor = params.isDarkMode ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.18)';
      ctx.shadowBlur = 14 / Math.max(sc, 0.1);
      ctx.shadowOffsetY = 4 / Math.max(sc, 0.1);
    }
    ctx.fillStyle = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';
    ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
    ctx.restore();

    try {
      const targetRenderW = Math.max(320, Math.round(pr.width * sc * 1.5));
      const snap = await renderPDFPageSnapshot(pdfDoc.pdfDataBase64, 0, targetRenderW);
      if (snap) {
        ctx.save();
        if (pdfDoc.appearance === 'smartInvert') {
          ctx.filter = 'invert(0.92) hue-rotate(180deg)';
        }
        ctx.drawImage(snap, pr.x, pr.y, pr.width, pr.height);
        ctx.restore();
      }
    } catch {
      // keep white sheet fallback
    }

    if (pdfDoc.appearance === 'dim') {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
      ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
    }

    const imgMap = await preloadImagesMap(params.placedImages, pr);

    // Clip and render annotations intersecting page 1
    ctx.save();
    ctx.beginPath();
    ctx.rect(pr.x, pr.y, pr.width, pr.height);
    ctx.clip();

    const pageBgCss = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';
    drawCanvasItemsInZOrder(ctx, {
      strokes: params.strokes,
      placedImages: params.placedImages,
      fills: params.fills,
      shapes,
      textLabels,
      penPresets: params.penPresets,
      sharpiePresets: params.sharpiePresets,
      highlighterPresets: params.highlighterPresets,
      fillPresets: params.fillPresets,
      shapePresets: params.shapePresets,
      textPresets: params.textPresets,
      isDarkMode: pdfDoc.appearance === 'smartInvert',
      canvasBgCss: pageBgCss,
      pdfAppearance: pdfDoc.appearance,
      visibleRect: pr,
      imageLookup: (img) => imgMap.get(img.id),
      skipEraserStrokes: true,
    });

    ctx.restore();
    ctx.restore();
    return canvas.toDataURL('image/png');
  }

  const bounds = boundingBox(params.strokes, params.placedImages, params.fills, 16, shapes, textLabels);
  if (!bounds) return null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper);
  ctx.fillRect(0, 0, w, h);

  const sc = Math.min(w / bounds.width, h / bounds.height) * 0.88;
  const ox = (w - bounds.width * sc) / 2 - bounds.x * sc;
  const oy = (h - bounds.height * sc) / 2 - bounds.y * sc;
  const imgMap = await preloadImagesMap(params.placedImages);
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(sc, sc);
  drawCanvasItemsInZOrder(ctx, {
    strokes: params.strokes,
    placedImages: params.placedImages,
    fills: params.fills,
    shapes,
    textLabels,
    penPresets: params.penPresets,
    sharpiePresets: params.sharpiePresets,
    highlighterPresets: params.highlighterPresets,
    fillPresets: params.fillPresets,
    shapePresets: params.shapePresets,
    textPresets: params.textPresets,
    isDarkMode: params.isDarkMode,
    canvasBgCss,
    imageLookup: (img) => imgMap.get(img.id),
    skipEraserStrokes: true,
  });
  ctx.restore();

  return canvas.toDataURL('image/png');
}

/**
 * Renders a mini preview thumbnail for a CanvasScene bookmark.
 */
export async function renderSceneThumbnailDataUrl(params: {
  scene: CanvasScene;
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  penPresets: CodableColor[];
  sharpiePresets: CodableColor[];
  highlighterPresets?: CodableColor[];
  fillPresets: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  isDarkMode: boolean;
  isWarmPaper: boolean;
  width?: number;
  height?: number;
}): Promise<string | null> {
  const w = params.width ?? 144;
  const h = params.height ?? 108;
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = params.isDarkMode
    ? 'rgb(20, 20, 23)'
    : params.isWarmPaper
    ? 'rgb(250, 245, 235)'
    : '#ffffff';
  ctx.fillRect(0, 0, w, h);

  const clampedScale = Math.min(Math.max(params.scene.scale, 0.3), 5.0);
  const refScale = (w / 1000.0) * clampedScale;
  const imgMap = await preloadImagesMap(params.placedImages);
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);

  ctx.save();
  ctx.translate(
    w / 2 - params.scene.centerX * refScale,
    h / 2 - params.scene.centerY * refScale
  );
  ctx.scale(refScale, refScale);
  drawCanvasItemsInZOrder(ctx, {
    strokes: params.strokes,
    placedImages: params.placedImages,
    fills: params.fills,
    shapes,
    textLabels,
    penPresets: params.penPresets,
    sharpiePresets: params.sharpiePresets,
    highlighterPresets: params.highlighterPresets,
    fillPresets: params.fillPresets,
    shapePresets: params.shapePresets,
    textPresets: params.textPresets,
    isDarkMode: params.isDarkMode,
    canvasBgCss,
    imageLookup: (img) => imgMap.get(img.id),
    skipEraserStrokes: true,
  });
  ctx.restore();

  return canvas.toDataURL('image/png');
}
