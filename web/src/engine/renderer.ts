import type {
  CanvasBackground,
  CanvasScene,
  CanvasShape,
  CodableColor,
  ConnectorArrowhead,
  FillShape,
  PDFCanvasDocument,
  PlacedImage,
  Point,
  Stroke,
  TextLabel,
} from '../types/model';
import { colorToCss } from '../types/model';
import {
  boundingBox,
  connectorCubicControlPoints,
  connectorElbowPoints,
  connectorEndTangents,
  connectorMidpoint,
  effectiveEndArrowhead,
  effectiveStartArrowhead,
  fillBoundingBox,
  imageRotatedBoundingBox,
  isLineLikeShape,
  rectsIntersect,
  SHAPE_LABEL_FONT_FAMILY,
  shapeCenter,
  shapeRect,
  shapeRotatedBoundingBox,
  strokeBounds,
  textLabelCenter,
  textLabelRotatedBoundingBox,
  wrapShapeLabelLines,
} from './geometry';
import { clampPDFPageIndex, pdfPageRect } from './pdfLayout';
import { renderPDFPageSnapshot } from './pdfRenderer';
import { traceStrokeToContext } from './floodFill';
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
  parseMarkdown,
  syntaxColorRgb,
  tokenizeCodeBlock,
} from './markdown';
import { imageBase64ToDataUrl } from './wbCodec';

export function resolveStrokeColor(
  stroke: Stroke,
  penPresets: CodableColor[],
  sharpiePresets: CodableColor[]
): CodableColor {
  if (stroke.presetIndex >= 0) {
    if (stroke.isSharpie) {
      if (stroke.presetIndex < sharpiePresets.length) return sharpiePresets[stroke.presetIndex];
    } else if (stroke.presetIndex < penPresets.length) {
      return penPresets[stroke.presetIndex];
    }
  }
  return stroke.color;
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

export function drawTextLabel(
  ctx: CanvasRenderingContext2D,
  label: TextLabel,
  textPresets: CodableColor[],
  isDarkMode = false
): void {
  if (!label.text) return;
  const resolved = resolveTextColor(label, textPresets);
  const parsed = parseMarkdown(label.text);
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

      const tokenizedLines = tokenizeCodeBlock(blockLines, lang);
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

export function drawBackgroundGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  background: CanvasBackground,
  isDarkMode: boolean,
  isWarmPaper: boolean,
  offsetX: number,
  offsetY: number,
  scale: number
): void {
  ctx.fillStyle = canvasBackgroundFill(isDarkMode, isWarmPaper);
  ctx.fillRect(0, 0, width, height);

  if (background === 'none') return;

  const spacing = 40 * Math.max(scale, 0.1);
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
    ctx.fillStyle = isDarkMode
      ? 'rgba(255, 255, 255, 0.18)'
      : isWarmPaper
      ? 'rgba(130, 105, 70, 0.22)'
      : 'rgba(0, 0, 0, 0.18)';
    const r = Math.max(1.1, Math.min(2.0, scale * 1.4));
    for (let x = startX; x < width; x += spacing) {
      for (let y = startY; y < height; y += spacing) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (background === 'ruled') {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = startY; y < height; y += spacing) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.stroke();
  } else if (background === 'grid') {
    ctx.strokeStyle = isDarkMode
      ? 'rgba(255, 255, 255, 0.14)'
      : isWarmPaper
      ? 'rgba(118, 92, 58, 0.18)'
      : 'rgba(0, 0, 0, 0.14)';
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

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  penPresets: CodableColor[],
  sharpiePresets: CodableColor[],
  isDarkMode: boolean,
  eraserWidthOverride?: number,
  pdfSharpieMode?: 'multiply' | 'translucent'
): void {
  if (stroke.points.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  traceStrokeToContext(ctx, stroke);

  if (stroke.isEraser) {
    ctx.strokeStyle = 'rgba(255, 59, 48, 0.25)';
    ctx.lineWidth = eraserWidthOverride ?? stroke.lineWidth;
    ctx.stroke();
  } else if (stroke.isSharpie) {
    const glow = resolveStrokeColor(stroke, penPresets, sharpiePresets);
    if (pdfSharpieMode) {
      ctx.globalCompositeOperation = pdfSharpieMode === 'multiply' ? 'multiply' : 'source-over';
      ctx.strokeStyle = colorToCss(glow, pdfSharpieMode === 'multiply' ? 0.36 : 0.32);
      ctx.lineWidth = stroke.lineWidth * 3 + 6;
      ctx.stroke();
    } else {
      ctx.strokeStyle = colorToCss(glow);
      ctx.lineWidth = stroke.lineWidth + 3;
      ctx.stroke();

      ctx.strokeStyle = isDarkMode ? '#000000' : '#ffffff';
      ctx.lineWidth = stroke.lineWidth;
      ctx.stroke();
    }
  } else {
    const c = resolveStrokeColor(stroke, penPresets, sharpiePresets);
    ctx.strokeStyle = colorToCss(c);
    ctx.lineWidth = stroke.lineWidth;
    ctx.stroke();
  }
  ctx.restore();
}

const featheredCanvasCache = new Map<string, HTMLCanvasElement>();

/**
 * Generates (and caches) a soft 4-sided alpha-feathered canvas for an image
 * so it blends smoothly into any canvas background (light, warm paper, dark, or grid).
 */
export function getFeatheredImageCanvas(
  cacheKey: string,
  htmlImg: HTMLImageElement | ImageBitmap
): HTMLCanvasElement | null {
  const cached = featheredCanvasCache.get(cacheKey);
  if (cached) return cached;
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

  if (featheredCanvasCache.size > 48) {
    featheredCanvasCache.clear();
  }
  featheredCanvasCache.set(cacheKey, off);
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

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-bounds.x, -bounds.y);

  for (const img of params.placedImages) {
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      drawPlacedImage(ctx, img, el, params.isDarkMode);
    } catch {
      // skip undecodable image
    }
  }
  for (const f of params.fills) {
    drawFillShape(ctx, f, params.fillPresets);
  }
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);
  for (const sh of shapes) {
    drawCanvasShape(ctx, sh, shapePresets, canvasBgCss);
  }
  for (const s of params.strokes) {
    if (!s.isEraser) {
      drawStroke(ctx, s, params.penPresets, params.sharpiePresets, params.isDarkMode);
    }
  }
  for (const lbl of textLabels) {
    drawTextLabel(ctx, lbl, textPresets, params.isDarkMode);
  }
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

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-bounds.x, -bounds.y);

  for (const img of params.placedImages) {
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      drawPlacedImage(ctx, img, el, params.isDarkMode);
    } catch {
      // skip undecodable image
    }
  }
  for (const f of params.fills) {
    drawFillShape(ctx, f, params.fillPresets);
  }
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;
  for (const sh of shapes) {
    drawCanvasShape(ctx, sh, shapePresets, canvasBgCss);
  }
  for (const s of params.strokes) {
    if (!s.isEraser) {
      drawStroke(ctx, s, params.penPresets, params.sharpiePresets, params.isDarkMode);
    }
  }
  for (const lbl of textLabels) {
    drawTextLabel(ctx, lbl, textPresets, params.isDarkMode);
  }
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
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;

  ctx.save();
  ctx.scale(exportScale, exportScale);
  ctx.translate(-pr.x, -pr.y);
  ctx.beginPath();
  ctx.rect(pr.x, pr.y, pr.width, pr.height);
  ctx.clip();

  for (const img of params.placedImages) {
    if (!rectsIntersect(imageRotatedBoundingBox(img), pr)) continue;
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      drawPlacedImage(ctx, img, el, false);
    } catch {
      // skip undecodable image
    }
  }
  for (const f of params.fills) {
    const fb = fillBoundingBox(f);
    if (fb && !rectsIntersect(fb, pr)) continue;
    drawFillShape(ctx, f, params.fillPresets);
  }
  for (const sh of shapes) {
    if (!rectsIntersect(shapeRotatedBoundingBox(sh), pr)) continue;
    drawCanvasShape(ctx, sh, shapePresets, '#ffffff');
  }
  for (const s of params.strokes) {
    if (s.isEraser) continue;
    const sb = strokeBounds(s);
    if (sb && !rectsIntersect(sb, pr)) continue;
    drawStroke(ctx, s, params.penPresets, params.sharpiePresets, false, undefined, 'multiply');
  }
  for (const lbl of textLabels) {
    if (!rectsIntersect(textLabelRotatedBoundingBox(lbl), pr)) continue;
    drawTextLabel(ctx, lbl, textPresets, false);
  }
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
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;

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

    // Clip and render annotations intersecting page 1
    ctx.save();
    ctx.beginPath();
    ctx.rect(pr.x, pr.y, pr.width, pr.height);
    ctx.clip();

    const pdfSharpieMode = pdfDoc.appearance === 'smartInvert' ? 'translucent' : 'multiply';
    const pageBgCss = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';

    for (const img of params.placedImages) {
      if (!rectsIntersect(imageRotatedBoundingBox(img), pr)) continue;
      try {
        const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
        drawPlacedImage(ctx, img, el, params.isDarkMode);
      } catch {
        // ignore
      }
    }
    for (const f of params.fills) {
      const fb = fillBoundingBox(f);
      if (fb && !rectsIntersect(fb, pr)) continue;
      drawFillShape(ctx, f, params.fillPresets);
    }
    for (const sh of shapes) {
      if (!rectsIntersect(shapeRotatedBoundingBox(sh), pr)) continue;
      drawCanvasShape(ctx, sh, shapePresets, pageBgCss);
    }
    for (const s of params.strokes) {
      if (s.isEraser) continue;
      const sb = strokeBounds(s);
      if (sb && !rectsIntersect(sb, pr)) continue;
      drawStroke(ctx, s, params.penPresets, params.sharpiePresets, params.isDarkMode, undefined, pdfSharpieMode);
    }
    for (const lbl of textLabels) {
      if (!rectsIntersect(textLabelRotatedBoundingBox(lbl), pr)) continue;
      drawTextLabel(ctx, lbl, textPresets, params.isDarkMode);
    }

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

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(sc, sc);

  for (const img of params.placedImages) {
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      drawPlacedImage(ctx, img, el, params.isDarkMode);
    } catch {
      // ignore
    }
  }
  for (const f of params.fills) {
    drawFillShape(ctx, f, params.fillPresets);
  }
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);
  for (const sh of shapes) {
    drawCanvasShape(ctx, sh, shapePresets, canvasBgCss);
  }
  for (const s of params.strokes) {
    if (!s.isEraser) {
      drawStroke(ctx, s, params.penPresets, params.sharpiePresets, params.isDarkMode);
    }
  }
  for (const lbl of textLabels) {
    drawTextLabel(ctx, lbl, textPresets, params.isDarkMode);
  }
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
  ctx.save();
  ctx.translate(
    w / 2 - params.scene.centerX * refScale,
    h / 2 - params.scene.centerY * refScale
  );
  ctx.scale(refScale, refScale);

  for (const img of params.placedImages) {
    try {
      const el = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
      drawPlacedImage(ctx, img, el, params.isDarkMode);
    } catch {
      // ignore
    }
  }
  for (const f of params.fills) {
    drawFillShape(ctx, f, params.fillPresets);
  }
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;
  const canvasBgCss = canvasBackgroundFill(params.isDarkMode, params.isWarmPaper ?? false);
  for (const sh of shapes) {
    drawCanvasShape(ctx, sh, shapePresets, canvasBgCss);
  }
  for (const s of params.strokes) {
    if (!s.isEraser) {
      drawStroke(ctx, s, params.penPresets, params.sharpiePresets, params.isDarkMode);
    }
  }
  for (const lbl of textLabels) {
    drawTextLabel(ctx, lbl, textPresets, params.isDarkMode);
  }
  ctx.restore();

  return canvas.toDataURL('image/png');
}
