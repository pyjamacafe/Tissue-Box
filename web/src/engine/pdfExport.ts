import {
  PDFDocument,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  PDFPage,
  StandardFonts,
  degrees,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  moveTo,
  lineTo,
  appendBezierCurve,
  closePath,
  fill,
  stroke,
  clip,
  endPath,
  rectangle,
  concatTransformationMatrix,
  setGraphicsState,
  setLineWidth,
  setLineCap,
  setLineJoin,
  setDashPattern,
  LineCapStyle,
  LineJoinStyle,
  setStrokingColor,
  setFillingColor,
  type PDFFont,
  type PDFImage,
} from 'pdf-lib';
import type {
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
  rotatePoint,
  shapeCenter,
  shapeRect,
  shapeRotatedBoundingBox,
  simplifyRDP,
  smoothCatmullRom,
  strokeBounds,
  textLabelCenter,
  textLabelRotatedBoundingBox,
  wrapShapeLabelLines,
} from './geometry';
import { pdfPageRect } from './pdfLayout';
import { applyFormFieldsAndMetadataToPDFDoc } from './pdfFormsAndSecurity';
import { computePDFKeyFromBase64 } from './pdfRenderer';
import {
  DEFAULT_HIGHLIGHTER_LIGHT_PRESETS,
  strokeHighlighterOpacity,
} from '../types/model';
import {
  compareZOrderRank,
  effectiveZOrderRank,
  resolveShapeColor,
  resolveStrokeColor,
  resolveTextColor,
} from './renderer';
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
  parseMarkdown,
  syntaxColorRgb,
  tokenizeCodeBlock,
} from './markdown';
import { base64ToBytes, stripDataUrlPrefix } from './wbCodec';

function toPdfRgb(c: CodableColor) {
  return rgb(
    Math.max(0, Math.min(1, c.r)),
    Math.max(0, Math.min(1, c.g)),
    Math.max(0, Math.min(1, c.b))
  );
}

function blendRgbOnBg(c: CodableColor, alpha: number, bgR: number, bgG: number, bgB: number) {
  const a = Math.max(0, Math.min(1, alpha));
  return rgb(
    Math.max(0, Math.min(1, c.r * a + bgR * (1 - a))),
    Math.max(0, Math.min(1, c.g * a + bgG * (1 - a))),
    Math.max(0, Math.min(1, c.b * a + bgB * (1 - a)))
  );
}

function sanitizePdfText(s: string): string {
  return s.replace(/[^\x20-\xFF]/g, '?');
}

function base64ToUint8Array(b64: string): Uint8Array {
  return base64ToBytes(stripDataUrlPrefix(b64));
}

/**
 * Per-PDFDocument resource cache deduplicating repeated image embeds and standard font embeds
 * across scenes and multi-page annotated PDF exports.
 */
interface PDFExportResourceCache {
  images: Map<string, PDFImage>;
  fonts: Map<StandardFonts, PDFFont>;
}

function createPDFExportResourceCache(): PDFExportResourceCache {
  return {
    images: new Map(),
    fonts: new Map(),
  };
}

async function getCachedFont(
  doc: PDFDocument,
  cache: PDFExportResourceCache,
  fontName: StandardFonts
): Promise<PDFFont> {
  const hit = cache.fonts.get(fontName);
  if (hit) return hit;
  const embedded = await doc.embedFont(fontName);
  cache.fonts.set(fontName, embedded);
  return embedded;
}

async function drawPageContent(
  doc: PDFDocument,
  page: PDFPage,
  params: {
    pageWidth: number;
    pageHeight: number;
    offsetX: number;
    offsetY: number;
    scale: number;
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
    skipBackground?: boolean;
    isPDFOverlay?: boolean;
    sharpieExtGStateName?: string;
    resourceCache?: PDFExportResourceCache;
  }
): Promise<void> {
  const { pageWidth, pageHeight, offsetX, offsetY, scale } = params;
  const resourceCache = params.resourceCache ?? createPDFExportResourceCache();
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];
  const highlighterPresets = params.highlighterPresets ?? DEFAULT_HIGHLIGHTER_LIGHT_PRESETS;
  const shapePresets = params.shapePresets ?? params.penPresets;
  const textPresets = params.textPresets ?? params.penPresets;
  const bgR = params.isPDFOverlay ? 1 : params.isDarkMode ? 0 : params.isWarmPaper ? 250 / 255 : 1;
  const bgG = params.isPDFOverlay ? 1 : params.isDarkMode ? 0 : params.isWarmPaper ? 245 / 255 : 1;
  const bgB = params.isPDFOverlay ? 1 : params.isDarkMode ? 0 : params.isWarmPaper ? 235 / 255 : 1;

  // Background fill
  const bgColor = rgb(bgR, bgG, bgB);
  if (!params.skipBackground) {
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: bgColor });
  }

  // Coordinate helper: canvas (y-down) -> PDF (y-up)
  const mapX = (cx: number) => cx * scale + offsetX;
  const mapY = (cy: number) => pageHeight - (cy * scale + offsetY);

  const highlighterGsCache = new Map<string, string>();
  const getHighlighterExtGState = (opacity: number): string => {
    const pct = Math.round(Math.max(0.1, Math.min(0.9, opacity)) * 100);
    const bm = params.isDarkMode && !params.isPDFOverlay ? 'Screen' : 'Multiply';
    const key = `${bm}_${pct}`;
    const cached = highlighterGsCache.get(key);
    if (cached) return cached;
    const name = `TBHL_${key}`;
    const gsDict = doc.context.obj({
      Type: 'ExtGState',
      BM: PDFName.of(bm),
      CA: pct / 100,
      ca: pct / 100,
    });
    page.node.setExtGState(PDFName.of(name), doc.context.register(gsDict));
    highlighterGsCache.set(key, name);
    return name;
  };

  // Sort strokes by Z-order with highlighters always behind pen and sharpie strokes
  const sortedStrokes = [...params.strokes]
    .map((s, idx) => ({ s, rank: effectiveZOrderRank(s.zOrder, 3, idx) }))
    .sort((a, b) => {
      const aH = a.s.isHighlighter && !a.s.isEraser ? 0 : 1;
      const bH = b.s.isHighlighter && !b.s.isEraser ? 0 : 1;
      if (aH !== bH) return aH - bH;
      return compareZOrderRank(a.rank, b.rank);
    })
    .map((e) => e.s);

  // 1. Placed images (with rotation, optional feathered edges, 1pt theme border & tiny monospace caption)
  for (const img of params.placedImages) {
    if (!img.imageDataBase64) continue;
    try {
      const imgCacheKey = img.blurEdges
        ? `blur:${img.id}:${computePDFKeyFromBase64(img.imageDataBase64)}`
        : computePDFKeyFromBase64(img.imageDataBase64);
      let embedded = resourceCache.images.get(imgCacheKey);
      if (!embedded) {
        let bytes = base64ToUint8Array(img.imageDataBase64);
        const isPng =
          bytes.length >= 8 &&
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47;
        let isJpeg = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
        if ((img.blurEdges || (!isPng && !isJpeg)) && typeof document !== 'undefined') {
          try {
            const { loadHtmlImage, getFeatheredImageCanvas } = await import('./renderer');
            const { imageBase64ToDataUrl } = await import('./wbCodec');
            const htmlImg = await loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64));
            if (img.blurEdges) {
              const feathered = getFeatheredImageCanvas(img.id, htmlImg);
              if (feathered) {
                const dataUrl = feathered.toDataURL('image/png');
                const comma = dataUrl.indexOf(',');
                if (comma >= 0) {
                  bytes = base64ToUint8Array(dataUrl.slice(comma + 1));
                  isJpeg = false;
                }
              }
            } else {
              const tmp = document.createElement('canvas');
              tmp.width = Math.max(1, htmlImg.naturalWidth || Math.round(img.size.width));
              tmp.height = Math.max(1, htmlImg.naturalHeight || Math.round(img.size.height));
              const tCtx = tmp.getContext('2d');
              if (tCtx) {
                tCtx.drawImage(htmlImg, 0, 0, tmp.width, tmp.height);
                const dataUrl = tmp.toDataURL('image/png');
                const comma = dataUrl.indexOf(',');
                if (comma >= 0) {
                  bytes = base64ToUint8Array(dataUrl.slice(comma + 1));
                  isJpeg = false;
                }
              }
              tmp.width = 0;
              tmp.height = 0;
            }
          } catch {
            // fallback to original bytes in headless / Node test environments
          }
        }
        embedded = isJpeg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
        resourceCache.images.set(imgCacheKey, embedded);
      }
      const w = img.size.width * scale;
      const h = img.size.height * scale;
      const centerX = mapX(img.position.x + img.size.width / 2);
      const centerY = mapY(img.position.y + img.size.height / 2);
      // Clockwise in canvas y-down == negative angle in PDF y-up
      const rotRad = -(img.rotation || 0);
      const cosA = Math.cos(rotRad);
      const sinA = Math.sin(rotRad);
      // Bottom-left of image relative to center rotated by rotRad
      const blX = centerX + (-w / 2) * cosA - (-h / 2) * sinA;
      const blY = centerY + (-w / 2) * sinA + (-h / 2) * cosA;
      page.drawImage(embedded, {
        x: blX,
        y: blY,
        width: w,
        height: h,
        rotate: degrees((rotRad * 180) / Math.PI),
      });

      // Optional 1pt theme-adaptive border (black in light mode, white in dark mode)
      if (img.hasBorder) {
        const borderColor = params.isDarkMode ? rgb(1, 1, 1) : rgb(0, 0, 0);
        const cornersLocal = [
          { x: -w / 2, y: -h / 2 },
          { x: w / 2, y: -h / 2 },
          { x: w / 2, y: h / 2 },
          { x: -w / 2, y: h / 2 },
        ];
        const pts = cornersLocal.map((p) => ({
          x: centerX + p.x * cosA - p.y * sinA,
          y: centerY + p.x * sinA + p.y * cosA,
        }));
        page.pushOperators(
          pushGraphicsState(),
          setStrokingColor(borderColor),
          setLineWidth(1 * scale),
          moveTo(pts[0].x, pts[0].y),
          lineTo(pts[1].x, pts[1].y),
          lineTo(pts[2].x, pts[2].y),
          lineTo(pts[3].x, pts[3].y),
          closePath(),
          stroke(),
          popGraphicsState()
        );
      }

      // Optional tiny monospace caption centered below the image
      const caption = img.caption?.trim();
      if (caption) {
        const captionFont = await getCachedFont(doc, resourceCache, StandardFonts.Courier);
        const captionSize = 10.5 * scale;
        const capColor = params.isDarkMode
          ? rgb(0.78, 0.78, 0.78)
          : rgb(0.25, 0.25, 0.25);
        const lines = caption.split('\n');
        const lineH = captionSize * 1.32;
        lines.forEach((rawLine, lineIdx) => {
          const safe = sanitizePdfText(rawLine);
          if (!safe) return;
          const tw = captionFont.widthOfTextAtSize(safe, captionSize);
          // In PDF local coords (y-up), below bottom edge (-h/2) is negative y
          const lx = -tw / 2;
          const ly = -h / 2 - 5 * scale - captionSize * 0.85 - lineIdx * lineH;
          const px = centerX + lx * cosA - ly * sinA;
          const py = centerY + lx * sinA + ly * cosA;
          try {
            page.drawText(safe, {
              x: px,
              y: py,
              size: captionSize,
              font: captionFont,
              color: capColor,
              rotate: degrees((rotRad * 180) / Math.PI),
            });
          } catch {
            // ignore unencodable glyphs
          }
        });
      }
    } catch {
      // skip invalid image bytes
    }
  }

  // 2. Vector Fills (even-odd fill rule)
  let fillGsCounter = 0;
  for (const f of params.fills) {
    if (f.contours.length === 0) continue;
    const base =
      f.presetIndex >= 0 && f.presetIndex < params.fillPresets.length
        ? params.fillPresets[f.presetIndex]
        : f.color;
    const alpha = Math.max(0, Math.min(1, f.opacity * base.a));

    const ops: PDFOperator[] = [pushGraphicsState()];
    if (params.isPDFOverlay && alpha < 0.999) {
      const gsName = `TBFillGS${fillGsCounter++}`;
      const gsDict = doc.context.obj({
        Type: 'ExtGState',
        ca: alpha,
        CA: alpha,
        BM: PDFName.of('Multiply'),
      });
      page.node.setExtGState(PDFName.of(gsName), doc.context.register(gsDict));
      ops.push(setGraphicsState(PDFName.of(gsName)), setFillingColor(toPdfRgb(base)));
    } else {
      // Blend opacity onto background color for crisp universal PDF viewer rendering
      const blended = rgb(
        base.r * alpha + bgR * (1 - alpha),
        base.g * alpha + bgG * (1 - alpha),
        base.b * alpha + bgB * (1 - alpha)
      );
      ops.push(setFillingColor(blended));
    }
    for (const loop of f.contours) {
      if (loop.length < 3) continue;
      ops.push(moveTo(mapX(loop[0].x), mapY(loop[0].y)));
      for (let i = 1; i < loop.length; i++) {
        ops.push(lineTo(mapX(loop[i].x), mapY(loop[i].y)));
      }
      ops.push(closePath());
    }
    ops.push(PDFOperator.of(PDFOperatorNames.FillEvenOdd), popGraphicsState());
    page.pushOperators(...ops);
  }

  // 3. Vector Shapes (Rectangle, Ellipse, Triangle, Diamond, Line, Arrow)
  const hasAnyShapeLabel = shapes.some((sh) => Boolean(sh.label?.trim()));
  const shapeLabelFont = hasAnyShapeLabel
    ? await getCachedFont(doc, resourceCache, StandardFonts.Helvetica)
    : null;

  for (const sh of shapes) {
    const resolved = resolveShapeColor(sh, shapePresets);
    const strokePdfColor = toPdfRgb(resolved);
    const fillAlpha = 0.2 * Math.max(0, Math.min(1, resolved.a));
    const blendedFill = rgb(
      resolved.r * fillAlpha + bgR * (1 - fillAlpha),
      resolved.g * fillAlpha + bgG * (1 - fillAlpha),
      resolved.b * fillAlpha + bgB * (1 - fillAlpha)
    );

    if (isLineLikeShape(sh.kind)) {
      const style = sh.connectorStyle ?? 'straight';
      const lw = sh.lineWidth;
      const pathOps: PDFOperator[] = [];

      if (style === 'curved') {
        const [cp1, cp2] = connectorCubicControlPoints(sh);
        pathOps.push(
          moveTo(mapX(sh.start.x), mapY(sh.start.y)),
          appendBezierCurve(
            mapX(cp1.x),
            mapY(cp1.y),
            mapX(cp2.x),
            mapY(cp2.y),
            mapX(sh.end.x),
            mapY(sh.end.y)
          )
        );
      } else if (style === 'elbow') {
        const pts = connectorElbowPoints(sh);
        if (pts.length >= 2) {
          pathOps.push(moveTo(mapX(pts[0].x), mapY(pts[0].y)));
          for (let i = 1; i < pts.length - 1; i++) {
            const prev = pts[i - 1];
            const curr = pts[i];
            const next = pts[i + 1];
            const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
            const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
            const radius = Math.min(10, d1 * 0.45, d2 * 0.45);
            if (radius > 1 && d1 > 0 && d2 > 0) {
              const pIn = {
                x: curr.x - ((curr.x - prev.x) / d1) * radius,
                y: curr.y - ((curr.y - prev.y) / d1) * radius,
              };
              const pOut = {
                x: curr.x + ((next.x - curr.x) / d2) * radius,
                y: curr.y + ((next.y - curr.y) / d2) * radius,
              };
              const k = 0.5522847498;
              const c1 = { x: pIn.x + (curr.x - pIn.x) * k, y: pIn.y + (curr.y - pIn.y) * k };
              const c2 = { x: pOut.x + (curr.x - pOut.x) * k, y: pOut.y + (curr.y - pOut.y) * k };
              pathOps.push(
                lineTo(mapX(pIn.x), mapY(pIn.y)),
                appendBezierCurve(
                  mapX(c1.x),
                  mapY(c1.y),
                  mapX(c2.x),
                  mapY(c2.y),
                  mapX(pOut.x),
                  mapY(pOut.y)
                )
              );
            } else {
              pathOps.push(lineTo(mapX(curr.x), mapY(curr.y)));
            }
          }
          pathOps.push(lineTo(mapX(pts[pts.length - 1].x), mapY(pts[pts.length - 1].y)));
        }
      } else {
        pathOps.push(
          moveTo(mapX(sh.start.x), mapY(sh.start.y)),
          lineTo(mapX(sh.end.x), mapY(sh.end.y))
        );
      }

      const dash = sh.strokeDash ?? 'solid';
      const dashPattern =
        dash === 'dashed'
          ? [Math.max(8, lw * 3.2) * scale, Math.max(6, lw * 2.4) * scale]
          : dash === 'dotted'
            ? [Math.max(1.5, lw * 0.5) * scale, Math.max(6, lw * 2.5) * scale]
            : [];

      // Stroke connector shaft (with dash pattern if applicable)
      page.pushOperators(
        pushGraphicsState(),
        setLineCap(LineCapStyle.Round),
        setLineJoin(LineJoinStyle.Round),
        setStrokingColor(strokePdfColor),
        setLineWidth(lw * scale),
        ...(dashPattern.length > 0 ? [setDashPattern(dashPattern, 0)] : []),
        ...pathOps,
        stroke(),
        popGraphicsState()
      );

      // Draw solid start and end arrowheads/caps
      const totalLen = Math.hypot(sh.end.x - sh.start.x, sh.end.y - sh.start.y);
      const { startFrom, endFrom } = connectorEndTangents(sh);

      const drawPdfCap = (tip: Point, from: Point, cap: ConnectorArrowhead) => {
        if (cap === 'none') return;
        const dx = tip.x - from.x;
        const dy = tip.y - from.y;
        const segLen = Math.hypot(dx, dy);
        if (segLen <= 0.5 || totalLen <= 1) return;
        const headLen = Math.min(Math.max(12, lw * 4.5), totalLen * 0.45);
        const angle = Math.atan2(dy, dx);
        const spread = Math.PI / 6;

        if (cap === 'arrow') {
          const lx = tip.x - headLen * Math.cos(angle - spread);
          const ly = tip.y - headLen * Math.sin(angle - spread);
          const rx = tip.x - headLen * Math.cos(angle + spread);
          const ry = tip.y - headLen * Math.sin(angle + spread);
          page.pushOperators(
            pushGraphicsState(),
            setDashPattern([], 0),
            setLineCap(LineCapStyle.Round),
            setLineJoin(LineJoinStyle.Round),
            setStrokingColor(strokePdfColor),
            setLineWidth(lw * scale),
            moveTo(mapX(lx), mapY(ly)),
            lineTo(mapX(tip.x), mapY(tip.y)),
            lineTo(mapX(rx), mapY(ry)),
            stroke(),
            popGraphicsState()
          );
        } else if (cap === 'filledArrow') {
          const lx = tip.x - headLen * Math.cos(angle - spread);
          const ly = tip.y - headLen * Math.sin(angle - spread);
          const rx = tip.x - headLen * Math.cos(angle + spread);
          const ry = tip.y - headLen * Math.sin(angle + spread);
          const triOps: PDFOperator[] = [
            moveTo(mapX(tip.x), mapY(tip.y)),
            lineTo(mapX(lx), mapY(ly)),
            lineTo(mapX(rx), mapY(ry)),
            closePath(),
          ];
          page.pushOperators(
            pushGraphicsState(),
            setDashPattern([], 0),
            setLineCap(LineCapStyle.Round),
            setLineJoin(LineJoinStyle.Round),
            setFillingColor(strokePdfColor),
            setStrokingColor(strokePdfColor),
            setLineWidth(lw * scale),
            ...triOps,
            PDFOperator.of(PDFOperatorNames.FillNonZeroAndStroke),
            popGraphicsState()
          );
        } else if (cap === 'dot') {
          const rad = Math.max(4.5, lw * 1.8);
          const k = 0.5522847498;
          const kr = rad * k;
          const cx = tip.x;
          const cy = tip.y;
          page.pushOperators(
            pushGraphicsState(),
            setDashPattern([], 0),
            setFillingColor(strokePdfColor),
            moveTo(mapX(cx), mapY(cy - rad)),
            appendBezierCurve(
              mapX(cx + kr),
              mapY(cy - rad),
              mapX(cx + rad),
              mapY(cy - kr),
              mapX(cx + rad),
              mapY(cy)
            ),
            appendBezierCurve(
              mapX(cx + rad),
              mapY(cy + kr),
              mapX(cx + kr),
              mapY(cy + rad),
              mapX(cx),
              mapY(cy + rad)
            ),
            appendBezierCurve(
              mapX(cx - kr),
              mapY(cy + rad),
              mapX(cx - rad),
              mapY(cy + kr),
              mapX(cx - rad),
              mapY(cy)
            ),
            appendBezierCurve(
              mapX(cx - rad),
              mapY(cy - kr),
              mapX(cx - kr),
              mapY(cy - rad),
              mapX(cx),
              mapY(cy - rad)
            ),
            closePath(),
            PDFOperator.of(PDFOperatorNames.FillNonZero),
            popGraphicsState()
          );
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
          const diaOps: PDFOperator[] = [
            moveTo(mapX(tip.x), mapY(tip.y)),
            lineTo(mapX(midX + px * halfW), mapY(midY + py * halfW)),
            lineTo(mapX(tailX), mapY(tailY)),
            lineTo(mapX(midX - px * halfW), mapY(midY - py * halfW)),
            closePath(),
          ];
          page.pushOperators(
            pushGraphicsState(),
            setDashPattern([], 0),
            setLineCap(LineCapStyle.Round),
            setLineJoin(LineJoinStyle.Round),
            setFillingColor(strokePdfColor),
            setStrokingColor(strokePdfColor),
            setLineWidth(lw * scale),
            ...diaOps,
            PDFOperator.of(PDFOperatorNames.FillNonZeroAndStroke),
            popGraphicsState()
          );
        }
      };

      drawPdfCap(sh.start, startFrom, effectiveStartArrowhead(sh));
      drawPdfCap(sh.end, endFrom, effectiveEndArrowhead(sh));

      const labelText = sh.label?.trim();
      if (labelText && shapeLabelFont) {
        const mid = connectorMidpoint(sh);
        const fontSize = 14;
        const lineH = fontSize * 1.28;
        const lines = labelText.split('\n').map(sanitizePdfText);
        let maxW = 0;
        for (const l of lines) {
          const w = shapeLabelFont.widthOfTextAtSize(l || ' ', fontSize);
          if (w > maxW) maxW = w;
        }
        const paddingX = 6;
        const paddingY = 3;
        const pillW = Math.max(18, maxW + paddingX * 2);
        const pillH = lines.length * lineH + paddingY * 2;
        const px = mid.x - pillW / 2;
        const py = mid.y - pillH / 2;
        const rad = Math.min(5, pillW / 2, pillH / 2);
        const k = 0.5522847498;
        const kr = rad * k;

        // Rounded pill filled with canvas background color
        page.pushOperators(
          pushGraphicsState(),
          setFillingColor(bgColor),
          moveTo(mapX(px + rad), mapY(py)),
          lineTo(mapX(px + pillW - rad), mapY(py)),
          appendBezierCurve(
            mapX(px + pillW - rad + kr),
            mapY(py),
            mapX(px + pillW),
            mapY(py + rad - kr),
            mapX(px + pillW),
            mapY(py + rad)
          ),
          lineTo(mapX(px + pillW), mapY(py + pillH - rad)),
          appendBezierCurve(
            mapX(px + pillW),
            mapY(py + pillH - rad + kr),
            mapX(px + pillW - rad + kr),
            mapY(py + pillH),
            mapX(px + pillW - rad),
            mapY(py + pillH)
          ),
          lineTo(mapX(px + rad), mapY(py + pillH)),
          appendBezierCurve(
            mapX(px + rad - kr),
            mapY(py + pillH),
            mapX(px),
            mapY(py + pillH - rad + kr),
            mapX(px),
            mapY(py + pillH - rad)
          ),
          lineTo(mapX(px), mapY(py + rad)),
          appendBezierCurve(
            mapX(px),
            mapY(py + rad - kr),
            mapX(px + rad - kr),
            mapY(py),
            mapX(px + rad),
            mapY(py)
          ),
          closePath(),
          PDFOperator.of(PDFOperatorNames.FillNonZero),
          popGraphicsState()
        );

        const firstY = mid.y - ((lines.length - 1) * lineH) / 2;
        for (let i = 0; i < lines.length; i++) {
          const safe = lines[i];
          if (!safe) continue;
          const tw = shapeLabelFont.widthOfTextAtSize(safe, fontSize);
          const baselineY = firstY + i * lineH + fontSize * 0.35;
          try {
            page.drawText(safe, {
              x: mapX(mid.x - tw / 2),
              y: mapY(baselineY),
              size: fontSize * scale,
              font: shapeLabelFont,
              color: strokePdfColor,
            });
          } catch {
            // ignore unencodable glyphs
          }
        }
      }
      continue;
    }

    const r = shapeRect(sh);
    if (r.width < 0.5 && r.height < 0.5) continue;
    const center = shapeCenter(sh);
    const rot = sh.rotation || 0;
    const xformPt = (p: Point): Point => (rot ? rotatePoint(p, center, rot) : p);

    const buildShapeOps = (): PDFOperator[] => {
      if (sh.kind === 'ellipse') {
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const rx = r.width / 2;
        const ry = r.height / 2;
        const k = 0.5522847498;
        const kx = rx * k;
        const ky = ry * k;
        const p0 = xformPt({ x: cx, y: cy - ry });
        const p1 = xformPt({ x: cx + rx, y: cy });
        const p2 = xformPt({ x: cx, y: cy + ry });
        const p3 = xformPt({ x: cx - rx, y: cy });
        const c0a = xformPt({ x: cx + kx, y: cy - ry });
        const c0b = xformPt({ x: cx + rx, y: cy - ky });
        const c1a = xformPt({ x: cx + rx, y: cy + ky });
        const c1b = xformPt({ x: cx + kx, y: cy + ry });
        const c2a = xformPt({ x: cx - kx, y: cy + ry });
        const c2b = xformPt({ x: cx - rx, y: cy + ky });
        const c3a = xformPt({ x: cx - rx, y: cy - ky });
        const c3b = xformPt({ x: cx - kx, y: cy - ry });
        return [
          moveTo(mapX(p0.x), mapY(p0.y)),
          appendBezierCurve(mapX(c0a.x), mapY(c0a.y), mapX(c0b.x), mapY(c0b.y), mapX(p1.x), mapY(p1.y)),
          appendBezierCurve(mapX(c1a.x), mapY(c1a.y), mapX(c1b.x), mapY(c1b.y), mapX(p2.x), mapY(p2.y)),
          appendBezierCurve(mapX(c2a.x), mapY(c2a.y), mapX(c2b.x), mapY(c2b.y), mapX(p3.x), mapY(p3.y)),
          appendBezierCurve(mapX(c3a.x), mapY(c3a.y), mapX(c3b.x), mapY(c3b.y), mapX(p0.x), mapY(p0.y)),
          closePath(),
        ];
      }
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
          { x: r.x + r.width / 2, y: r.y },
          { x: r.x + r.width, y: r.y + r.height },
          { x: r.x, y: r.y + r.height },
        ];
      } else {
        pts = [
          { x: r.x + r.width / 2, y: r.y },
          { x: r.x + r.width, y: r.y + r.height / 2 },
          { x: r.x + r.width / 2, y: r.y + r.height },
          { x: r.x, y: r.y + r.height / 2 },
        ];
      }
      const mapped = pts.map(xformPt);
      const ops: PDFOperator[] = [moveTo(mapX(mapped[0].x), mapY(mapped[0].y))];
      for (let i = 1; i < mapped.length; i++) {
        ops.push(lineTo(mapX(mapped[i].x), mapY(mapped[i].y)));
      }
      ops.push(closePath());
      return ops;
    };

    const shapeOps = buildShapeOps();
    if (sh.isFilled) {
      page.pushOperators(
        pushGraphicsState(),
        setFillingColor(blendedFill),
        ...shapeOps,
        PDFOperator.of(PDFOperatorNames.FillNonZero),
        popGraphicsState()
      );
    }
    page.pushOperators(
      pushGraphicsState(),
      setLineCap(LineCapStyle.Round),
      setLineJoin(LineJoinStyle.Round),
      setStrokingColor(strokePdfColor),
      setLineWidth(sh.lineWidth * scale),
      ...shapeOps,
      stroke(),
      popGraphicsState()
    );

    const labelText = sh.label?.trim();
    if (labelText && shapeLabelFont) {
      const maxW = Math.max(36, r.width * (sh.kind === 'rectangle' ? 0.86 : 0.68));
      let fontSize = r.width < 70 || r.height < 42 ? 11 : 14;
      const safeFull = sanitizePdfText(labelText);
      let lines = wrapShapeLabelLines(safeFull, maxW, (s) =>
        shapeLabelFont.widthOfTextAtSize(s, fontSize)
      );
      if (fontSize > 11 && lines.length * fontSize * 1.28 > r.height * 0.82) {
        fontSize = 11;
        lines = wrapShapeLabelLines(safeFull, maxW, (s) =>
          shapeLabelFont.widthOfTextAtSize(s, fontSize)
        );
      }
      const lineH = fontSize * 1.28;
      const firstY = center.y - ((lines.length - 1) * lineH) / 2;
      const pdfRotDeg = (-rot * 180) / Math.PI;
      for (let i = 0; i < lines.length; i++) {
        const lineStr = lines[i];
        if (!lineStr) continue;
        const tw = shapeLabelFont.widthOfTextAtSize(lineStr, fontSize);
        const pt = xformPt({
          x: center.x - tw / 2,
          y: firstY + i * lineH + fontSize * 0.35,
        });
        try {
          page.drawText(lineStr, {
            x: mapX(pt.x),
            y: mapY(pt.y),
            size: fontSize * scale,
            font: shapeLabelFont,
            color: strokePdfColor,
            rotate: degrees(pdfRotDeg),
          });
        } catch {
          // ignore unencodable glyphs
        }
      }
    }
  }

  // 4. Vector Strokes (Pen, two-pass Sharpie, and translucent Highlighter)
  for (let si = 0; si < sortedStrokes.length; si++) {
    const s = sortedStrokes[si];
    if (s.isEraser || s.points.length < 2) continue;

    const buildPathOpsFor = (st: Stroke) => {
      const pathOps = [];
      if (st.isCatmullRom && st.points.length >= 3) {
        const sm = smoothCatmullRom(st.points);
        pathOps.push(moveTo(mapX(sm[0].x), mapY(sm[0].y)));
        let i = 1;
        while (i + 2 < sm.length) {
          pathOps.push(
            appendBezierCurve(
              mapX(sm[i].x),
              mapY(sm[i].y),
              mapX(sm[i + 1].x),
              mapY(sm[i + 1].y),
              mapX(sm[i + 2].x),
              mapY(sm[i + 2].y)
            )
          );
          i += 3;
        }
        while (i < sm.length) {
          pathOps.push(lineTo(mapX(sm[i].x), mapY(sm[i].y)));
          i += 1;
        }
      } else {
        pathOps.push(moveTo(mapX(st.points[0].x), mapY(st.points[0].y)));
        for (let i = 1; i < st.points.length; i++) {
          pathOps.push(lineTo(mapX(st.points[i].x), mapY(st.points[i].y)));
        }
      }
      return pathOps;
    };
    const buildPathOps = () => buildPathOpsFor(s);

    const resolved = resolveStrokeColor(s, params.penPresets, params.sharpiePresets, highlighterPresets);
    if (s.isHighlighter) {
      const op = strokeHighlighterOpacity(s);
      const gsName = getHighlighterExtGState(op);
      const colKey = `${resolved.r.toFixed(3)}_${resolved.g.toFixed(3)}_${resolved.b.toFixed(3)}_${s.lineWidth.toFixed(2)}_${Math.round(op * 100)}`;
      const combinedPathOps: PDFOperator[] = [...buildPathOps()];
      while (si + 1 < sortedStrokes.length) {
        const nextS = sortedStrokes[si + 1];
        if (!nextS.isHighlighter || nextS.isEraser || nextS.points.length < 2) break;
        const nr = resolveStrokeColor(nextS, params.penPresets, params.sharpiePresets, highlighterPresets);
        const nop = strokeHighlighterOpacity(nextS);
        const nKey = `${nr.r.toFixed(3)}_${nr.g.toFixed(3)}_${nr.b.toFixed(3)}_${nextS.lineWidth.toFixed(2)}_${Math.round(nop * 100)}`;
        if (nKey !== colKey) break;
        combinedPathOps.push(...buildPathOpsFor(nextS));
        si += 1;
      }
      page.pushOperators(
        pushGraphicsState(),
        setGraphicsState(PDFName.of(gsName)),
        setLineCap(LineCapStyle.Round),
        setLineJoin(LineJoinStyle.Round),
        setStrokingColor(toPdfRgb(resolved)),
        setLineWidth(s.lineWidth * scale),
        ...combinedPathOps,
        stroke(),
        popGraphicsState()
      );
      continue;
    }
    if (s.isSharpie) {
      const sharpieOps = buildPathOps();
      const coreColor = params.isDarkMode ? rgb(0, 0, 0) : rgb(1, 1, 1);
      page.pushOperators(
        pushGraphicsState(),
        setLineCap(LineCapStyle.Round),
        setLineJoin(LineJoinStyle.Round),
        setStrokingColor(toPdfRgb(resolved)),
        setLineWidth((s.lineWidth + 3) * scale),
        ...sharpieOps,
        stroke(),
        setStrokingColor(coreColor),
        setLineWidth(s.lineWidth * scale),
        ...sharpieOps,
        stroke(),
        popGraphicsState()
      );
    } else {
      page.pushOperators(
        pushGraphicsState(),
        setLineCap(LineCapStyle.Round),
        setLineJoin(LineJoinStyle.Round),
        setStrokingColor(toPdfRgb(resolved)),
        setLineWidth(s.lineWidth * scale),
        ...buildPathOps(),
        stroke(),
        popGraphicsState()
      );
    }
  }

  // 5. Selectable Vector Text Labels (Monospace + Markdown)
  if (textLabels.length > 0) {
    // Parse once & embed only the Courier font variants actually referenced by these labels.
    const parsedByLabel = textLabels.map((lbl) => (lbl.text ? parseMarkdown(lbl.text) : null));
    let needsBold = false;
    let needsItalic = false;
    let needsBoldItalic = false;
    for (let idx = 0; idx < textLabels.length; idx++) {
      const lbl = textLabels[idx];
      const parsed = parsedByLabel[idx];
      if (!parsed) continue;
      if (lbl.isBold) needsBold = true;
      for (const line of parsed) {
        if (line.kind.type === 'codeBlock') {
          if (line.kind.isFirst && line.kind.language) needsBold = true;
          // Code tokens can contain keywords (bold) and comments (italic / bold-italic).
          needsBold = true;
          needsItalic = true;
          if (lbl.isBold) needsBoldItalic = true;
          continue;
        }
        for (const span of line.spans) {
          const b = lbl.isBold || line.forcesBold || span.isBold;
          const it = line.defaultsItalic || span.isItalic;
          if (b && it) needsBoldItalic = true;
          else if (b) needsBold = true;
          else if (it) needsItalic = true;
        }
      }
    }

    const monoRegular = await getCachedFont(doc, resourceCache, StandardFonts.Courier);
    const monoBold = needsBold
      ? await getCachedFont(doc, resourceCache, StandardFonts.CourierBold)
      : monoRegular;
    const monoItalic = needsItalic
      ? await getCachedFont(doc, resourceCache, StandardFonts.CourierOblique)
      : monoRegular;
    const monoBoldItalic = needsBoldItalic
      ? await getCachedFont(doc, resourceCache, StandardFonts.CourierBoldOblique)
      : monoRegular;

    const pickFont = (bold: boolean, italic: boolean) => {
      if (bold && italic) return monoBoldItalic;
      if (bold) return monoBold;
      if (italic) return monoItalic;
      return monoRegular;
    };

    for (let lblIdx = 0; lblIdx < textLabels.length; lblIdx++) {
      const lbl = textLabels[lblIdx];
      const parsed = parsedByLabel[lblIdx];
      if (!lbl.text || !parsed) continue;
      const resolved = resolveTextColor(lbl, textPresets);
      const color = toPdfRgb(resolved);
      const mutedColor = blendRgbOnBg(resolved, 0.75, bgR, bgG, bgB);
      const langColor = blendRgbOnBg(resolved, 0.55, bgR, bgG, bgB);
      const lineNumColor = blendRgbOnBg(resolved, 0.42, bgR, bgG, bgB);
      const codeBgColor = blendRgbOnBg(resolved, 0.13, bgR, bgG, bgB);
      const blockBgColor = blendRgbOnBg(resolved, 0.08, bgR, bgG, bgB);
      const blockBorderColor = blendRgbOnBg(resolved, 0.22, bgR, bgG, bgB);
      const dividerColor = blendRgbOnBg(resolved, 0.16, bgR, bgG, bgB);
      const barColor = blendRgbOnBg(resolved, 0.45, bgR, bgG, bgB);
      const checkBgColor = blendRgbOnBg(resolved, 0.18, bgR, bgG, bgB);
      const center = textLabelCenter(lbl);
      const rot = lbl.rotation || 0;
      const pdfRotDeg = (-rot * 180) / Math.PI;
      const xformPt = (pt: Point): Point => (rot ? rotatePoint(pt, center, rot) : pt);

      const drawCanvasLine = (a: Point, b: Point, lineWidthCanvas: number, strokeCol = color) => {
        const pa = xformPt(a);
        const pb = xformPt(b);
        page.pushOperators(
          pushGraphicsState(),
          setLineCap(LineCapStyle.Round),
          setLineJoin(LineJoinStyle.Round),
          setStrokingColor(strokeCol),
          setLineWidth(lineWidthCanvas * scale),
          moveTo(mapX(pa.x), mapY(pa.y)),
          lineTo(mapX(pb.x), mapY(pb.y)),
          stroke(),
          popGraphicsState()
        );
      };

      const drawCanvasRect = (
        x: number,
        y: number,
        w: number,
        h: number,
        fillCol?: ReturnType<typeof rgb>,
        strokeCol?: ReturnType<typeof rgb>,
        strokeW = 1.2
      ) => {
        const pts = [
          xformPt({ x, y }),
          xformPt({ x: x + w, y }),
          xformPt({ x: x + w, y: y + h }),
          xformPt({ x, y: y + h }),
        ];
        const ops: PDFOperator[] = [
          moveTo(mapX(pts[0].x), mapY(pts[0].y)),
          lineTo(mapX(pts[1].x), mapY(pts[1].y)),
          lineTo(mapX(pts[2].x), mapY(pts[2].y)),
          lineTo(mapX(pts[3].x), mapY(pts[3].y)),
          closePath(),
        ];
        if (fillCol) {
          page.pushOperators(
            pushGraphicsState(),
            setFillingColor(fillCol),
            ...ops,
            PDFOperator.of(PDFOperatorNames.FillNonZero),
            popGraphicsState()
          );
        }
        if (strokeCol) {
          page.pushOperators(
            pushGraphicsState(),
            setLineJoin(LineJoinStyle.Round),
            setStrokingColor(strokeCol),
            setLineWidth(strokeW * scale),
            ...ops,
            stroke(),
            popGraphicsState()
          );
        }
      };

      const measurePdfText = (text: string, size: number, bold: boolean, italic: boolean) => {
        const safe = sanitizePdfText(text);
        return pickFont(bold, italic).widthOfTextAtSize(safe, size);
      };

      let cursorY = lbl.position.y + MARKDOWN_VERTICAL_INSET;
      const startX = lbl.position.x + MARKDOWN_HORIZONTAL_INSET;
      let li = 0;

      while (li < parsed.length) {
        const line = parsed[li];

        if (line.kind.type === 'codeBlock' && line.kind.isFirst) {
          const lang = line.kind.language;
          const codeFontSize = lbl.fontSize * line.fontScale;
          const codeLineH = codeFontSize * MARKDOWN_LINE_HEIGHT_MULT;
          const headerH = codeBlockHeaderHeight(lang, lbl.fontSize);
          const langFontSize = Math.max(9, lbl.fontSize * 0.65);
          const langW = lang ? measurePdfText(lang, langFontSize, true, false) : 0;
          const blockLines: string[] = [];
          let blockMaxW = 0;
          let j = li;
          while (j < parsed.length) {
            const k = parsed[j].kind;
            if (k.type !== 'codeBlock') break;
            const raw = parsed[j].spans.map((s) => s.text).join('');
            blockLines.push(raw);
            const w = measurePdfText(raw || ' ', codeFontSize, lbl.isBold, false);
            if (w > blockMaxW) blockMaxW = w;
            j += 1;
            if (k.isLast) break;
          }

          const gutter = measureCodeGutterWidth(blockLines.length, codeFontSize, measurePdfText);
          const contentW = Math.max(langW, gutter.totalW + blockMaxW);
          const boxW = Math.max(48, contentW + MARKDOWN_CODE_BLOCK_PADDING_X * 2);
          const boxH = MARKDOWN_CODE_BLOCK_PADDING_Y * 2 + headerH + blockLines.length * codeLineH;
          const boxY = cursorY + 1;
          drawCanvasRect(startX, boxY, boxW, boxH, blockBgColor, blockBorderColor, 1);

          let innerY = boxY + MARKDOWN_CODE_BLOCK_PADDING_Y;
          if (lang) {
            const pt = xformPt({ x: startX + MARKDOWN_CODE_BLOCK_PADDING_X, y: innerY + langFontSize * 0.88 });
            try {
              page.drawText(sanitizePdfText(lang), {
                x: mapX(pt.x),
                y: mapY(pt.y),
                size: langFontSize * scale,
                font: pickFont(true, false),
                color: langColor,
                rotate: degrees(pdfRotDeg),
              });
            } catch {
              // ignore
            }
            const sepY = innerY + headerH - 3;
            drawCanvasLine({ x: startX + 1, y: sepY }, { x: startX + boxW - 1, y: sepY }, 1, dividerColor);
            innerY += headerH;
          }

          const dividerX = startX + MARKDOWN_CODE_BLOCK_PADDING_X + gutter.textW + MARKDOWN_GUTTER_PAD_RIGHT;
          drawCanvasLine(
            { x: dividerX, y: innerY },
            { x: dividerX, y: innerY + blockLines.length * codeLineH },
            1,
            dividerColor
          );

          const tokenizedLines = tokenizeCodeBlock(blockLines, lang);
          const codeStartX = dividerX + 1 + MARKDOWN_GUTTER_GAP_AFTER_DIVIDER;
          const lineNumFont = pickFont(false, false);

          for (let lineIdx = 0; lineIdx < tokenizedLines.length; lineIdx++) {
            const numStr = String(lineIdx + 1);
            const numW = lineNumFont.widthOfTextAtSize(numStr, codeFontSize);
            const numPt = xformPt({
              x: dividerX - MARKDOWN_GUTTER_PAD_RIGHT - numW,
              y: innerY + codeFontSize * 0.88,
            });
            try {
              page.drawText(numStr, {
                x: mapX(numPt.x),
                y: mapY(numPt.y),
                size: codeFontSize * scale,
                font: lineNumFont,
                color: lineNumColor,
                rotate: degrees(pdfRotDeg),
              });
            } catch {
              // ignore
            }

            let tokX = codeStartX;
            for (const tok of tokenizedLines[lineIdx]) {
              const safe = sanitizePdfText(tok.text);
              if (!safe) continue;
              const tokItalic = tok.kind === 'comment';
              const tokBold = lbl.isBold || tok.kind === 'keyword';
              const tokFont = pickFont(tokBold, tokItalic);
              const syn = syntaxColorRgb(tok.kind, params.isDarkMode);
              const tokColor = syn ? rgb(syn.r, syn.g, syn.b) : color;
              const pt = xformPt({ x: tokX, y: innerY + codeFontSize * 0.88 });
              try {
                page.drawText(safe, {
                  x: mapX(pt.x),
                  y: mapY(pt.y),
                  size: codeFontSize * scale,
                  font: tokFont,
                  color: tokColor,
                  rotate: degrees(pdfRotDeg),
                });
              } catch {
                // ignore
              }
              tokX += tokFont.widthOfTextAtSize(safe, codeFontSize);
            }
            innerY += codeLineH;
          }

          cursorY += boxH + MARKDOWN_CODE_BLOCK_GAP_Y;
          li = j;
          continue;
        }

        const lineFontSize = lbl.fontSize * line.fontScale;
        const lineHeight = lineFontSize * MARKDOWN_LINE_HEIGHT_MULT;
        const prefixW = measureMarkdownPrefixWidth(line.kind, lineFontSize, measurePdfText, lbl.isBold);

        if (line.kind.type === 'blockquote') {
          drawCanvasRect(
            startX + 2,
            cursorY + lineFontSize * 0.12,
            Math.max(2, lineFontSize * 0.12),
            lineHeight * 0.78,
            barColor
          );
        } else if (line.kind.type === 'bullet') {
          const bx = startX + line.kind.indentLevel * lineFontSize * 1.1 + lineFontSize * 0.35;
          const by = cursorY + lineFontSize * 0.62;
          const r = Math.max(2, lineFontSize * 0.14);
          drawCanvasRect(bx - r, by - r, r * 2, r * 2, color);
        } else if (line.kind.type === 'numbered') {
          const mx = startX + line.kind.indentLevel * lineFontSize * 1.1;
          const pt = xformPt({ x: mx, y: cursorY + lineFontSize * 0.88 });
          try {
            page.drawText(sanitizePdfText(line.kind.marker), {
              x: mapX(pt.x),
              y: mapY(pt.y),
              size: lineFontSize * scale,
              font: pickFont(lbl.isBold, false),
              color,
              rotate: degrees(pdfRotDeg),
            });
          } catch {
            // ignore
          }
        } else if (line.kind.type === 'checklist') {
          const boxSize = Math.max(10, lineFontSize * 0.76);
          const bx = startX + line.kind.indentLevel * lineFontSize * 1.1 + lineFontSize * 0.1;
          const by = cursorY + (lineFontSize * 1.15 - boxSize) / 2;
          drawCanvasRect(
            bx,
            by,
            boxSize,
            boxSize,
            line.kind.checked ? checkBgColor : undefined,
            color,
            Math.max(1.2, lineFontSize * 0.08)
          );
          if (line.kind.checked) {
            const lw = Math.max(1.2, lineFontSize * 0.08);
            const p1 = { x: bx + boxSize * 0.22, y: by + boxSize * 0.52 };
            const p2 = { x: bx + boxSize * 0.44, y: by + boxSize * 0.74 };
            const p3 = { x: bx + boxSize * 0.80, y: by + boxSize * 0.28 };
            drawCanvasLine(p1, p2, lw, color);
            drawCanvasLine(p2, p3, lw, color);
          }
        }

        let cursorX = startX + prefixW;
        const isCheckedChecklist = line.kind.type === 'checklist' && line.kind.checked;
        const isMutedLine = line.kind.type === 'blockquote' || isCheckedChecklist;
        const baseInk = isMutedLine ? mutedColor : color;

        for (const span of line.spans) {
          const safeSpan = sanitizePdfText(span.text);
          if (!safeSpan) continue;
          const isBold = lbl.isBold || line.forcesBold || span.isBold;
          const isItalic = line.defaultsItalic || span.isItalic;
          const spanFontSize =
            span.isSuperscript || span.isSubscript ? Math.max(7, lineFontSize * 0.72) : lineFontSize;
          const scriptOffsetY = span.isSuperscript
            ? -lineFontSize * 0.14
            : span.isSubscript
              ? lineFontSize * 0.34
              : 0;
          const drawY = cursorY + scriptOffsetY;
          const font = pickFont(isBold, isItalic);
          const runW = font.widthOfTextAtSize(safeSpan, spanFontSize);
          let spanInk = baseInk;
          if (
            typeof span.colorPresetIndex === 'number' &&
            span.colorPresetIndex >= 0 &&
            span.colorPresetIndex < textPresets.length
          ) {
            const spCol = textPresets[span.colorPresetIndex];
            spanInk = isMutedLine
              ? blendRgbOnBg(spCol, 0.75, bgR, bgG, bgB)
              : rgb(spCol.r, spCol.g, spCol.b);
          }

          if (span.isCode) {
            drawCanvasRect(
              cursorX,
              drawY - spanFontSize * 0.04,
              runW + MARKDOWN_CODE_PADDING_X * 2,
              spanFontSize * 1.24,
              codeBgColor
            );
            cursorX += MARKDOWN_CODE_PADDING_X;
          }

          const basePt = xformPt({ x: cursorX, y: drawY + spanFontSize * 0.88 });
          try {
            page.drawText(safeSpan, {
              x: mapX(basePt.x),
              y: mapY(basePt.y),
              size: spanFontSize * scale,
              font,
              color: spanInk,
              rotate: degrees(pdfRotDeg),
            });
          } catch {
            // ignore unencodable glyphs
          }

          if (span.isUnderline) {
            const uy = drawY + spanFontSize * 1.06;
            drawCanvasLine({ x: cursorX, y: uy }, { x: cursorX + runW, y: uy }, Math.max(1, spanFontSize * 0.065), spanInk);
          }
          if (span.isStrikethrough || isCheckedChecklist) {
            const sy = drawY + spanFontSize * 0.56;
            drawCanvasLine({ x: cursorX, y: sy }, { x: cursorX + runW, y: sy }, Math.max(1, spanFontSize * 0.065), spanInk);
          }

          cursorX += runW + (span.isCode ? MARKDOWN_CODE_PADDING_X : 0);
        }

        cursorY += lineHeight;
        li += 1;
      }
    }
  }
}

export async function exportCanvasPDFBytes(params: {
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
}): Promise<Uint8Array | null> {
  const bounds = boundingBox(
    params.strokes,
    params.placedImages,
    params.fills,
    24,
    params.shapes ?? [],
    params.textLabels ?? []
  );
  if (!bounds) return null;

  const doc = await PDFDocument.create();
  const resourceCache = createPDFExportResourceCache();
  const pageWidth = Math.max(100, bounds.width);
  const pageHeight = Math.max(100, bounds.height);
  const page = doc.addPage([pageWidth, pageHeight]);

  await drawPageContent(doc, page, {
    ...params,
    pageWidth,
    pageHeight,
    offsetX: -bounds.x,
    offsetY: -bounds.y,
    scale: 1,
    resourceCache,
  });

  return doc.save({ useObjectStreams: true });
}

export async function exportScenesPDFBytes(params: {
  scenes: CanvasScene[];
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
}): Promise<Uint8Array | null> {
  if (params.scenes.length === 0) return null;
  const doc = await PDFDocument.create();
  const resourceCache = createPDFExportResourceCache();
  const pageWidth = 1200;
  const pageHeight = 900;

  for (const scene of params.scenes) {
    const page = doc.addPage([pageWidth, pageHeight]);
    const s = Math.min(Math.max(scene.scale, 0.3), 5.0);
    await drawPageContent(doc, page, {
      ...params,
      pageWidth,
      pageHeight,
      offsetX: pageWidth / 2 - scene.centerX * s,
      offsetY: pageHeight / 2 - scene.centerY * s,
      scale: s,
      resourceCache,
    });
  }

  return doc.save({ useObjectStreams: true });
}

/**
 * Lossless vector export for PDF Document Canvas mode.
 * Loads the original PDF bytes intact (keeping all original text selectable & searchable)
 * and stamps every annotation intersecting each page as true PDF vectors clipped to that page's box.
 */
export async function exportAnnotatedPDFBytes(params: {
  pdfDocument: PDFCanvasDocument;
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
}): Promise<Uint8Array | null> {
  const { pdfDocument } = params;
  if (!pdfDocument.pdfDataBase64) return null;

  const rawBytes = base64ToUint8Array(pdfDocument.pdfDataBase64);
  if (rawBytes.length === 0) return null;

  const doc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
  const resourceCache = createPDFExportResourceCache();
  const pages = doc.getPages();
  const shapes = params.shapes ?? [];
  const textLabels = params.textLabels ?? [];

  // Precompute annotation bounding boxes & page-keyed overlay buckets ONCE (avoids O(P * M) recomputation).
  const indexedStrokes = params.strokes
    .filter((s) => !s.isEraser)
    .map((s) => {
      const bbox = strokeBounds(s);
      if (!bbox) return null;
      const simplified = s.points.length > 4 ? { ...s, points: simplifyRDP(s.points, 0.4) } : s;
      return { item: simplified, bbox };
    })
    .filter((e): e is { item: Stroke; bbox: NonNullable<ReturnType<typeof strokeBounds>> } => e !== null);

  const indexedImages = params.placedImages.map((item) => ({
    item,
    bbox: imageRotatedBoundingBox(item),
  }));

  const indexedFills = params.fills
    .map((item) => {
      const bbox = fillBoundingBox(item);
      return bbox ? { item, bbox } : null;
    })
    .filter((e): e is { item: FillShape; bbox: NonNullable<ReturnType<typeof fillBoundingBox>> } => e !== null);

  const indexedShapes = shapes.map((item) => ({
    item,
    bbox: shapeRotatedBoundingBox(item),
  }));

  const indexedTexts = textLabels.map((item) => ({
    item,
    bbox: textLabelRotatedBoundingBox(item),
  }));

  const markupsByPage = new Map<number, NonNullable<PDFCanvasDocument['textMarkups']>>();
  for (const m of pdfDocument.textMarkups ?? []) {
    const list = markupsByPage.get(m.pageIndex);
    if (list) list.push(m);
    else markupsByPage.set(m.pageIndex, [m]);
  }
  const notesByPage = new Map<number, NonNullable<PDFCanvasDocument['stickyNotes']>>();
  for (const n of pdfDocument.stickyNotes ?? []) {
    const list = notesByPage.get(n.pageIndex);
    if (list) list.push(n);
    else notesByPage.set(n.pageIndex, [n]);
  }
  const redactionsByPage = new Map<number, NonNullable<PDFCanvasDocument['redactions']>>();
  for (const r of pdfDocument.redactions ?? []) {
    const list = redactionsByPage.get(r.pageIndex);
    if (list) list.push(r);
    else redactionsByPage.set(r.pageIndex, [r]);
  }

  for (let i = 0; i < pages.length && i < pdfDocument.pageSizes.length; i++) {
    const page = pages[i];
    const pr = pdfPageRect(pdfDocument, i);
    if (pr.width <= 0 || pr.height <= 0) continue;

    const pageStrokes: Stroke[] = [];
    for (const e of indexedStrokes) {
      if (rectsIntersect(e.bbox, pr)) pageStrokes.push(e.item);
    }
    const pageImages: PlacedImage[] = [];
    for (const e of indexedImages) {
      if (rectsIntersect(e.bbox, pr)) pageImages.push(e.item);
    }
    const pageFills: FillShape[] = [];
    for (const e of indexedFills) {
      if (rectsIntersect(e.bbox, pr)) pageFills.push(e.item);
    }
    const pageShapes: CanvasShape[] = [];
    for (const e of indexedShapes) {
      if (rectsIntersect(e.bbox, pr)) pageShapes.push(e.item);
    }
    const pageTexts: TextLabel[] = [];
    for (const e of indexedTexts) {
      if (rectsIntersect(e.bbox, pr)) pageTexts.push(e.item);
    }

    const pageTextMarkups = markupsByPage.get(i) ?? [];
    const pageStickyNotes = notesByPage.get(i) ?? [];
    const pageRedactions = redactionsByPage.get(i) ?? [];

    if (
      pageStrokes.length === 0 &&
      pageImages.length === 0 &&
      pageFills.length === 0 &&
      pageShapes.length === 0 &&
      pageTexts.length === 0 &&
      pageTextMarkups.length === 0 &&
      pageStickyNotes.length === 0 &&
      pageRedactions.length === 0
    ) {
      continue;
    }

    const crop = page.getCropBox();
    const media = page.getMediaBox();
    const box = crop && crop.width > 0 && crop.height > 0 ? crop : media;
    const bx = box.x;
    const by = box.y;
    const bw = box.width;
    const bh = box.height;
    const rot = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;

    let sharpieExtGStateName: string | undefined;
    if (pageStrokes.some((s) => s.isSharpie) || pageTextMarkups.some((m) => m.kind === 'highlight')) {
      sharpieExtGStateName = 'TBSharpieHL';
      const gsDict = doc.context.obj({
        Type: 'ExtGState',
        BM: PDFName.of('Multiply'),
        CA: 0.36,
        ca: 0.36,
      });
      page.node.setExtGState(PDFName.of(sharpieExtGStateName), doc.context.register(gsDict));
    }

    // Build CTM mapping visual y-up space [0, pr.width] x [0, pr.height] onto page CropBox
    let ctm: [number, number, number, number, number, number];
    if (rot === 90) {
      const sx = bh / pr.width;
      const sy = bw / pr.height;
      ctm = [0, sx, -sy, 0, bx + bw, by];
    } else if (rot === 180) {
      const sx = bw / pr.width;
      const sy = bh / pr.height;
      ctm = [-sx, 0, 0, -sy, bx + bw, by + bh];
    } else if (rot === 270) {
      const sx = bh / pr.width;
      const sy = bw / pr.height;
      ctm = [0, -sx, sy, 0, bx, by + bh];
    } else {
      const sx = bw / pr.width;
      const sy = bh / pr.height;
      ctm = [sx, 0, 0, sy, bx, by];
    }

    page.pushOperators(
      pushGraphicsState(),
      rectangle(bx, by, bw, bh),
      clip(),
      endPath(),
      concatTransformationMatrix(ctm[0], ctm[1], ctm[2], ctm[3], ctm[4], ctm[5])
    );

    // Phase 1: Text-snapped markups (highlight / underline / strikethrough)
    for (const m of pageTextMarkups) {
      const col = rgb(m.color.r, m.color.g, m.color.b);
      for (const nr of m.rects) {
        const rx = nr.x * pr.width;
        const rw = nr.width * pr.width;
        const rh = nr.height * pr.height;
        const ryTop = pr.height - nr.y * pr.height;
        const ryBottom = ryTop - rh;
        if (m.kind === 'highlight') {
          page.pushOperators(
            pushGraphicsState(),
            ...(sharpieExtGStateName ? [setGraphicsState(PDFName.of(sharpieExtGStateName))] : []),
            setFillingColor(col),
            rectangle(rx, ryBottom, rw, rh),
            fill(),
            popGraphicsState()
          );
        } else if (m.kind === 'underline') {
          page.pushOperators(
            pushGraphicsState(),
            setStrokingColor(col),
            setLineWidth(Math.max(1.2, rh * 0.11)),
            moveTo(rx, ryBottom + 1),
            lineTo(rx + rw, ryBottom + 1),
            stroke(),
            popGraphicsState()
          );
        } else {
          const midY = ryBottom + rh * 0.5;
          page.pushOperators(
            pushGraphicsState(),
            setStrokingColor(col),
            setLineWidth(Math.max(1.2, rh * 0.11)),
            moveTo(rx, midY),
            lineTo(rx + rw, midY),
            stroke(),
            popGraphicsState()
          );
        }
      }
    }

    await drawPageContent(doc, page, {
      ...params,
      strokes: pageStrokes,
      placedImages: pageImages,
      fills: pageFills,
      shapes: pageShapes,
      textLabels: pageTexts,
      pageWidth: pr.width,
      pageHeight: pr.height,
      offsetX: -pr.x,
      offsetY: -pr.y,
      scale: 1,
      skipBackground: true,
      isPDFOverlay: true,
      sharpieExtGStateName,
      resourceCache,
    });

    // Phase 2: Sticky Notes (badge) & Redactions (opaque black)
    for (const note of pageStickyNotes) {
      const nx = note.x * pr.width;
      const ny = pr.height - note.y * pr.height;
      const sz = 18;
      page.pushOperators(
        pushGraphicsState(),
        setFillingColor(rgb(note.color.r, note.color.g, note.color.b)),
        setStrokingColor(rgb(0.25, 0.22, 0.1)),
        setLineWidth(0.75),
        rectangle(nx - sz / 2, ny - sz / 2, sz, sz),
        fill(),
        rectangle(nx - sz / 2, ny - sz / 2, sz, sz),
        stroke(),
        popGraphicsState()
      );
    }
    for (const red of pageRedactions) {
      const rx = red.rect.x * pr.width;
      const rw = red.rect.width * pr.width;
      const rh = red.rect.height * pr.height;
      const ryBottom = pr.height - (red.rect.y + red.rect.height) * pr.height;
      page.pushOperators(
        pushGraphicsState(),
        setFillingColor(rgb(0, 0, 0)),
        rectangle(rx, ryBottom, rw, rh),
        fill(),
        popGraphicsState()
      );
    }

    page.pushOperators(popGraphicsState());
  }

  // Apply form values & document metadata in-place BEFORE saving (single pdf-lib serialize pass).
  if ((pdfDocument.formFields?.length ?? 0) > 0 || pdfDocument.metadata) {
    await applyFormFieldsAndMetadataToPDFDoc(
      doc,
      pdfDocument.formFields ?? [],
      pdfDocument.metadata ?? null
    );
  }
  return await doc.save({ useObjectStreams: true });
}

export { downloadBlob } from '../utils/downloadBlob';
