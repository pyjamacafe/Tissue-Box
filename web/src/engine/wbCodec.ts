import type {
  CanvasScene,
  CanvasShape,
  CodableColor,
  ConnectorAnchor,
  ConnectorArrowhead,
  ConnectorBinding,
  ConnectorStyle,
  FillShape,
  MarkdownBookmark,
  MarkdownDocument,
  MarkdownFontFamily,
  MarkdownPageWidth,
  MarkdownViewMode,
  PDFCanvasDocument,
  PDFPageAppearance,
  PDFPageSize,
  PDFScrollMode,
  PlacedImage,
  Point,
  SaveData,
  ShapeKind,
  Stroke,
  StrokeDashStyle,
  TextLabel,
} from '../types/model';
import { CONNECTOR_ARROWHEADS, generateId, STROKE_DASH_STYLES } from '../types/model';
import {
  ensureTissueCoreSync,
  initTissueCoreWasm,
  isTissueCoreInitialized,
  wasm_decode_wb,
  wasm_encode_wb,
  wasm_is_binary_wb,
} from '../wasm/tissueCore';

/**
 * Portable `.wb` JSON codec 100% compatible with macOS & iPadOS Tissue Box (`SaveData`).
 *
 * Swift's `JSONEncoder` encodes:
 * - `CGPoint` as `[x, y]` (2-element array)
 * - `CodablePoint` (`PlacedImage.position`, `PlacedImage.size`) as `{ "x": ..., "y": ... }`
 * - `Data` (`PlacedImage.imageData`) as standard Base64 string
 * - `CodableColor` as `{ "r": ..., "g": ..., "b": ..., "a": ... }`
 *
 * We encode in that exact Swift-compatible format and accept both `[x, y]` and `{x, y}` on decode.
 */

function decodePoint(raw: unknown): Point {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
  }
  return { x: 0, y: 0 };
}

function encodeCGPoint(p: Point): [number, number] {
  return [p.x, p.y];
}

function decodeColor(raw: unknown): CodableColor {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const r = Number(obj.r);
    const g = Number(obj.g);
    const b = Number(obj.b);
    const a = obj.a !== undefined ? Number(obj.a) : 1;
    return {
      r: Number.isFinite(r) ? r : 0,
      g: Number.isFinite(g) ? g : 0,
      b: Number.isFinite(b) ? b : 0,
      a: Number.isFinite(a) ? a : 1,
    };
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

function toPortableMarkdownDocument(doc: MarkdownDocument): Omit<MarkdownDocument, 'linkedFilePath'> {
  const portable: Omit<MarkdownDocument, 'linkedFilePath'> = {
    source: doc.source ?? '',
  };
  if (doc.fileName !== undefined) portable.fileName = doc.fileName;
  if (doc.viewMode !== undefined) portable.viewMode = doc.viewMode;
  if (doc.fontSize !== undefined && Number.isFinite(doc.fontSize)) portable.fontSize = doc.fontSize;
  if (doc.fontFamily !== undefined) portable.fontFamily = doc.fontFamily;
  if (doc.pageWidth !== undefined) portable.pageWidth = doc.pageWidth;
  if (doc.warmPaper !== undefined) portable.warmPaper = Boolean(doc.warmPaper);
  if (doc.bookmarks && doc.bookmarks.length > 0) {
    portable.bookmarks = doc.bookmarks.map((b) => ({
      id: b.id,
      headingId: b.headingId,
      title: b.title,
      line: b.line,
      createdAt: b.createdAt,
    }));
  }
  if (doc.embeddedAssets && Object.keys(doc.embeddedAssets).length > 0) {
    portable.embeddedAssets = { ...doc.embeddedAssets };
  }
  return portable;
}

function decodeMarkdownDocument(raw: unknown): MarkdownDocument | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.source !== 'string') return undefined;

  const doc: MarkdownDocument = {
    source: o.source,
  };
  if (typeof o.fileName === 'string') doc.fileName = o.fileName;
  if (o.viewMode === 'read' || o.viewMode === 'split' || o.viewMode === 'edit') {
    doc.viewMode = o.viewMode as MarkdownViewMode;
  }
  if (typeof o.fontSize === 'number' && Number.isFinite(o.fontSize) && o.fontSize > 0) {
    doc.fontSize = o.fontSize;
  }
  if (o.fontFamily === 'sans' || o.fontFamily === 'serif' || o.fontFamily === 'mono') {
    doc.fontFamily = o.fontFamily as MarkdownFontFamily;
  }
  if (o.pageWidth === 'narrow' || o.pageWidth === 'comfortable' || o.pageWidth === 'wide') {
    doc.pageWidth = o.pageWidth as MarkdownPageWidth;
  }
  if (typeof o.warmPaper === 'boolean') {
    doc.warmPaper = o.warmPaper;
  }
  if (Array.isArray(o.bookmarks)) {
    const bookmarks: MarkdownBookmark[] = [];
    for (const item of o.bookmarks) {
      if (!item || typeof item !== 'object') continue;
      const b = item as Record<string, unknown>;
      if (typeof b.headingId === 'string' && typeof b.title === 'string') {
        bookmarks.push({
          id: typeof b.id === 'string' ? b.id : generateId(),
          headingId: b.headingId,
          title: b.title,
          line: typeof b.line === 'number' && Number.isFinite(b.line) ? b.line : 1,
          createdAt: typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : Date.now(),
        });
      }
    }
    if (bookmarks.length > 0) doc.bookmarks = bookmarks;
  }
  if (o.embeddedAssets && typeof o.embeddedAssets === 'object' && !Array.isArray(o.embeddedAssets)) {
    const assets: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.embeddedAssets as Record<string, unknown>)) {
      if (typeof v === 'string') assets[k] = v;
    }
    if (Object.keys(assets).length > 0) doc.embeddedAssets = assets;
  }
  return doc;
}

export function encodeWBJson(data: SaveData): string {
  const payload = {
    strokes: data.strokes.map((s) => ({
      id: s.id,
      points: s.points.map(encodeCGPoint),
      color: s.color,
      lineWidth: s.lineWidth,
      isEraser: s.isEraser,
      presetIndex: s.presetIndex,
      isCatmullRom: s.isCatmullRom,
      isSharpie: s.isSharpie,
      ...(s.isHighlighter ? { isHighlighter: true } : {}),
      ...(typeof s.zOrder === 'number' && Number.isFinite(s.zOrder) ? { zOrder: Math.trunc(s.zOrder) } : {}),
      ...(s.groupId ? { groupId: s.groupId } : {}),
    })),
    placedImages: data.placedImages.map((img) => ({
      id: img.id,
      position: { x: img.position.x, y: img.position.y },
      size: { x: img.size.width, y: img.size.height },
      imageData: stripDataUrlPrefix(img.imageDataBase64),
      rotation: img.rotation || 0,
      ...(img.hasBorder ? { hasBorder: true } : {}),
      ...(img.blurEdges ? { blurEdges: true } : {}),
      ...(img.caption?.trim() ? { caption: img.caption.trim() } : {}),
      ...(typeof img.zOrder === 'number' && Number.isFinite(img.zOrder) ? { zOrder: Math.trunc(img.zOrder) } : {}),
    })),
    fills: data.fills.map((f) => ({
      id: f.id,
      contours: f.contours.map((loop) => loop.map(encodeCGPoint)),
      color: f.color,
      opacity: f.opacity,
      presetIndex: f.presetIndex,
      ...(typeof f.zOrder === 'number' && Number.isFinite(f.zOrder) ? { zOrder: Math.trunc(f.zOrder) } : {}),
      ...(f.groupId ? { groupId: f.groupId } : {}),
    })),
    scenes: data.scenes.map((sc) => ({
      id: sc.id,
      name: sc.name,
      centerX: sc.centerX,
      centerY: sc.centerY,
      scale: sc.scale,
    })),
    shapes: (data.shapes ?? []).map((sh) => {
      const startArrow: ConnectorArrowhead = sh.startArrowhead ?? 'none';
      const defaultEnd: ConnectorArrowhead = sh.kind === 'arrow' ? 'arrow' : 'none';
      const endArrow: ConnectorArrowhead = sh.endArrowhead ?? defaultEnd;
      const dash: StrokeDashStyle = sh.strokeDash ?? 'solid';
      const trimmedLabel = sh.label?.trim() ?? '';
      return {
        id: sh.id,
        kind: sh.kind,
        start: { x: sh.start.x, y: sh.start.y },
        end: { x: sh.end.x, y: sh.end.y },
        color: sh.color,
        presetIndex: sh.presetIndex,
        lineWidth: sh.lineWidth,
        isFilled: sh.isFilled,
        rotation: sh.rotation || 0,
        ...(sh.connectorStyle && sh.connectorStyle !== 'straight'
          ? { connectorStyle: sh.connectorStyle }
          : {}),
        ...(sh.startBinding ? { startBinding: sh.startBinding } : {}),
        ...(sh.endBinding ? { endBinding: sh.endBinding } : {}),
        ...(startArrow !== 'none' ? { startArrowhead: startArrow } : {}),
        ...(endArrow !== defaultEnd ? { endArrowhead: endArrow } : {}),
        ...(dash !== 'solid' ? { strokeDash: dash } : {}),
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        ...(typeof sh.zOrder === 'number' && Number.isFinite(sh.zOrder) ? { zOrder: Math.trunc(sh.zOrder) } : {}),
        ...(sh.groupId ? { groupId: sh.groupId } : {}),
      };
    }),
    textLabels: (data.textLabels ?? []).map((t) => ({
      id: t.id,
      text: t.text,
      position: { x: t.position.x, y: t.position.y },
      fontSize: t.fontSize,
      color: t.color,
      presetIndex: t.presetIndex,
      isBold: t.isBold,
      rotation: t.rotation || 0,
      ...(typeof t.zOrder === 'number' && Number.isFinite(t.zOrder) ? { zOrder: Math.trunc(t.zOrder) } : {}),
    })),
    ...(data.pdfDocument
      ? {
          pdfDocument: {
            pdfData: stripDataUrlPrefix(data.pdfDocument.pdfDataBase64),
            pageSizes: data.pdfDocument.pageSizes.map((s) => ({ x: s.width, y: s.height })),
            pageGap: data.pdfDocument.pageGap,
            scrollMode: data.pdfDocument.scrollMode,
            appearance: data.pdfDocument.appearance,
            ...(data.pdfDocument.textMarkups?.length ? { textMarkups: data.pdfDocument.textMarkups } : {}),
            ...(data.pdfDocument.stickyNotes?.length ? { stickyNotes: data.pdfDocument.stickyNotes } : {}),
            ...(data.pdfDocument.bookmarks?.length ? { bookmarks: data.pdfDocument.bookmarks } : {}),
            ...(data.pdfDocument.redactions?.length ? { redactions: data.pdfDocument.redactions } : {}),
            ...(data.pdfDocument.loupes?.length ? { loupes: data.pdfDocument.loupes } : {}),
            ...(data.pdfDocument.formFields?.length ? { formFields: data.pdfDocument.formFields } : {}),
            ...(data.pdfDocument.metadata ? { metadata: data.pdfDocument.metadata } : {}),
          },
        }
      : {}),
    ...(data.markdownDocument
      ? {
          markdownDocument: toPortableMarkdownDocument(data.markdownDocument),
        }
      : {}),
  };
  return JSON.stringify(payload);
}

export function decodeWBJson(jsonText: string): SaveData {
  const raw = JSON.parse(jsonText) as Record<string, unknown>;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid .wb file format.');
  }

  const rawStrokes = Array.isArray(raw.strokes) ? raw.strokes : [];
  const strokes: Stroke[] = rawStrokes.map((item) => {
    const o = item as Record<string, unknown>;
    const pts = Array.isArray(o.points) ? o.points.map(decodePoint) : [];
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      points: pts,
      color: decodeColor(o.color),
      lineWidth: typeof o.lineWidth === 'number' ? o.lineWidth : 2,
      isEraser: Boolean(o.isEraser),
      presetIndex: typeof o.presetIndex === 'number' ? o.presetIndex : -1,
      isCatmullRom: Boolean(o.isCatmullRom),
      isSharpie: Boolean(o.isSharpie),
      ...(o.isHighlighter ? { isHighlighter: true } : {}),
      ...(typeof o.zOrder === 'number' && Number.isFinite(o.zOrder) ? { zOrder: Math.trunc(o.zOrder) } : {}),
      ...(typeof o.groupId === 'string' && o.groupId ? { groupId: o.groupId } : {}),
    };
  });

  const rawImages = Array.isArray(raw.placedImages) ? raw.placedImages : [];
  const placedImages: PlacedImage[] = rawImages.map((item) => {
    const o = item as Record<string, unknown>;
    const pos = decodePoint(o.position);
    const sz = decodePoint(o.size);
    const rawData = typeof o.imageData === 'string' ? o.imageData : '';
    const rawCaption = typeof o.caption === 'string' ? o.caption.trim() : '';
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      position: pos,
      size: { width: sz.x, height: sz.y },
      imageDataBase64: stripDataUrlPrefix(rawData),
      rotation: typeof o.rotation === 'number' && Number.isFinite(o.rotation) ? o.rotation : 0,
      ...(o.hasBorder ? { hasBorder: true } : {}),
      ...(o.blurEdges ? { blurEdges: true } : {}),
      ...(rawCaption ? { caption: rawCaption } : {}),
      ...(typeof o.zOrder === 'number' && Number.isFinite(o.zOrder) ? { zOrder: Math.trunc(o.zOrder) } : {}),
    };
  });

  const rawFills = Array.isArray(raw.fills) ? raw.fills : [];
  const fills: FillShape[] = rawFills.map((item) => {
    const o = item as Record<string, unknown>;
    const rawContours = Array.isArray(o.contours) ? o.contours : [];
    const contours = rawContours.map((loop) =>
      Array.isArray(loop) ? loop.map(decodePoint) : []
    );
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      contours,
      color: decodeColor(o.color),
      opacity: typeof o.opacity === 'number' ? o.opacity : 1.0,
      presetIndex: typeof o.presetIndex === 'number' ? o.presetIndex : -1,
      ...(typeof o.zOrder === 'number' && Number.isFinite(o.zOrder) ? { zOrder: Math.trunc(o.zOrder) } : {}),
      ...(typeof o.groupId === 'string' && o.groupId ? { groupId: o.groupId } : {}),
    };
  });

  const rawScenes = Array.isArray(raw.scenes) ? raw.scenes : [];
  const scenes: CanvasScene[] = rawScenes.map((item) => {
    const o = item as Record<string, unknown>;
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      name: typeof o.name === 'string' ? o.name : 'Scene',
      centerX: typeof o.centerX === 'number' ? o.centerX : 0,
      centerY: typeof o.centerY === 'number' ? o.centerY : 0,
      scale: typeof o.scale === 'number' && o.scale > 0 ? o.scale : 1,
    };
  });

  const validShapeKinds = new Set<ShapeKind>([
    'rectangle',
    'ellipse',
    'triangle',
    'diamond',
    'line',
    'arrow',
  ]);
  const validAnchors = new Set<ConnectorAnchor>(['top', 'right', 'bottom', 'left', 'center']);
  const validStyles = new Set<ConnectorStyle>(['straight', 'curved', 'elbow']);
  const validArrowheads = new Set<ConnectorArrowhead>(CONNECTOR_ARROWHEADS);
  const validDashes = new Set<StrokeDashStyle>(STROKE_DASH_STYLES);
  const decodeBinding = (rawBinding: unknown): ConnectorBinding | undefined => {
    if (!rawBinding || typeof rawBinding !== 'object') return undefined;
    const b = rawBinding as Record<string, unknown>;
    if (typeof b.shapeId !== 'string' || !b.shapeId) return undefined;
    const anchor =
      typeof b.anchor === 'string' && validAnchors.has(b.anchor as ConnectorAnchor)
        ? (b.anchor as ConnectorAnchor)
        : 'top';
    return { shapeId: b.shapeId, anchor };
  };
  const rawShapes = Array.isArray(raw.shapes) ? raw.shapes : [];
  const shapes: CanvasShape[] = rawShapes.map((item) => {
    const o = item as Record<string, unknown>;
    const rawKind = typeof o.kind === 'string' && validShapeKinds.has(o.kind as ShapeKind)
      ? (o.kind as ShapeKind)
      : 'rectangle';
    const style =
      typeof o.connectorStyle === 'string' && validStyles.has(o.connectorStyle as ConnectorStyle)
        ? (o.connectorStyle as ConnectorStyle)
        : 'straight';
    const startBinding = decodeBinding(o.startBinding);
    const endBinding = decodeBinding(o.endBinding);
    const defaultEnd: ConnectorArrowhead = rawKind === 'arrow' ? 'arrow' : 'none';
    const startArrowhead =
      typeof o.startArrowhead === 'string' &&
      validArrowheads.has(o.startArrowhead as ConnectorArrowhead)
        ? (o.startArrowhead as ConnectorArrowhead)
        : undefined;
    const endArrowhead =
      typeof o.endArrowhead === 'string' &&
      validArrowheads.has(o.endArrowhead as ConnectorArrowhead)
        ? (o.endArrowhead as ConnectorArrowhead)
        : undefined;
    const strokeDash =
      typeof o.strokeDash === 'string' && validDashes.has(o.strokeDash as StrokeDashStyle)
        ? (o.strokeDash as StrokeDashStyle)
        : undefined;
    const rawLabel = typeof o.label === 'string' ? o.label.trim() : '';
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      kind: rawKind,
      start: decodePoint(o.start),
      end: decodePoint(o.end),
      color: decodeColor(o.color),
      presetIndex: typeof o.presetIndex === 'number' ? o.presetIndex : -1,
      lineWidth: typeof o.lineWidth === 'number' ? o.lineWidth : 2.5,
      isFilled: Boolean(o.isFilled),
      rotation: typeof o.rotation === 'number' && Number.isFinite(o.rotation) ? o.rotation : 0,
      ...(style !== 'straight' ? { connectorStyle: style } : {}),
      ...(startBinding ? { startBinding } : {}),
      ...(endBinding ? { endBinding } : {}),
      ...(startArrowhead && startArrowhead !== 'none' ? { startArrowhead } : {}),
      ...(endArrowhead && endArrowhead !== defaultEnd ? { endArrowhead } : {}),
      ...(strokeDash && strokeDash !== 'solid' ? { strokeDash } : {}),
      ...(rawLabel ? { label: rawLabel } : {}),
      ...(typeof o.zOrder === 'number' && Number.isFinite(o.zOrder) ? { zOrder: Math.trunc(o.zOrder) } : {}),
      ...(typeof o.groupId === 'string' && o.groupId ? { groupId: o.groupId } : {}),
    };
  });

  const rawTextLabels = Array.isArray(raw.textLabels) ? raw.textLabels : [];
  const textLabels: TextLabel[] = rawTextLabels.map((item) => {
    const o = item as Record<string, unknown>;
    return {
      id: typeof o.id === 'string' ? o.id : generateId(),
      text: typeof o.text === 'string' ? o.text : '',
      position: decodePoint(o.position),
      fontSize: typeof o.fontSize === 'number' && o.fontSize > 0 ? o.fontSize : 22,
      color: decodeColor(o.color),
      presetIndex: typeof o.presetIndex === 'number' ? o.presetIndex : -1,
      isBold: Boolean(o.isBold),
      rotation: typeof o.rotation === 'number' && Number.isFinite(o.rotation) ? o.rotation : 0,
      ...(typeof o.zOrder === 'number' && Number.isFinite(o.zOrder) ? { zOrder: Math.trunc(o.zOrder) } : {}),
    };
  });

  let pdfDocument: PDFCanvasDocument | undefined;
  if (raw.pdfDocument && typeof raw.pdfDocument === 'object') {
    const pd = raw.pdfDocument as Record<string, unknown>;
    const rawPdfData =
      typeof pd.pdfData === 'string'
        ? pd.pdfData
        : typeof pd.pdfDataBase64 === 'string'
          ? pd.pdfDataBase64
          : '';
    const rawSizes = Array.isArray(pd.pageSizes) ? pd.pageSizes : [];
    const pageSizes: PDFPageSize[] = rawSizes.map((entry) => {
      if (Array.isArray(entry) && entry.length >= 2) {
        return { width: Number(entry[0]) || 0, height: Number(entry[1]) || 0 };
      }
      if (entry && typeof entry === 'object') {
        const s = entry as Record<string, unknown>;
        const width =
          typeof s.width === 'number' ? s.width : typeof s.x === 'number' ? s.x : Number(s.width ?? s.x) || 0;
        const height =
          typeof s.height === 'number' ? s.height : typeof s.y === 'number' ? s.y : Number(s.height ?? s.y) || 0;
        return { width, height };
      }
      return { width: 0, height: 0 };
    });
    const scrollMode: PDFScrollMode =
      pd.scrollMode === 'singlePage'
        ? 'singlePage'
        : pd.scrollMode === 'twoPage'
          ? 'twoPage'
          : pd.scrollMode === 'continuousHorizontal'
            ? 'continuousHorizontal'
            : 'continuous';
    const appearance: PDFPageAppearance =
      pd.appearance === 'dim' || pd.appearance === 'smartInvert' ? pd.appearance : 'original';
    const pageGap =
      typeof pd.pageGap === 'number' && Number.isFinite(pd.pageGap) ? pd.pageGap : 24;
    pdfDocument = {
      pdfDataBase64: stripDataUrlPrefix(rawPdfData),
      pageSizes,
      pageGap,
      scrollMode,
      appearance,
      ...(Array.isArray(pd.textMarkups) && pd.textMarkups.length > 0
        ? { textMarkups: pd.textMarkups as PDFCanvasDocument['textMarkups'] }
        : {}),
      ...(Array.isArray(pd.stickyNotes) && pd.stickyNotes.length > 0
        ? { stickyNotes: pd.stickyNotes as PDFCanvasDocument['stickyNotes'] }
        : {}),
      ...(Array.isArray(pd.bookmarks) && pd.bookmarks.length > 0
        ? { bookmarks: pd.bookmarks as PDFCanvasDocument['bookmarks'] }
        : {}),
      ...(Array.isArray(pd.redactions) && pd.redactions.length > 0
        ? { redactions: pd.redactions as PDFCanvasDocument['redactions'] }
        : {}),
      ...(Array.isArray(pd.loupes) && pd.loupes.length > 0
        ? { loupes: pd.loupes as PDFCanvasDocument['loupes'] }
        : {}),
      ...(Array.isArray(pd.formFields) && pd.formFields.length > 0
        ? { formFields: pd.formFields as PDFCanvasDocument['formFields'] }
        : {}),
      ...(pd.metadata && typeof pd.metadata === 'object'
        ? { metadata: pd.metadata as PDFCanvasDocument['metadata'] }
        : {}),
    };
  }

  const markdownDocument = decodeMarkdownDocument(raw.markdownDocument);

  return {
    strokes,
    placedImages,
    fills,
    scenes,
    shapes,
    textLabels,
    ...(pdfDocument ? { pdfDocument } : {}),
    ...(markdownDocument ? { markdownDocument } : {}),
  };
}

export function stripDataUrlPrefix(b64: string): string {
  const idx = b64.indexOf(',');
  if (b64.startsWith('data:') && idx >= 0) {
    return b64.slice(idx + 1);
  }
  return b64;
}

export function imageBase64ToDataUrl(b64: string): string {
  if (b64.startsWith('data:')) return b64;
  // Detect JPEG magic (/9j/), WebP (UklGR), GIF (R0lGOD), SVG (PHN2Zy / PD94bW), BMP (Qk), else PNG default
  if (b64.startsWith('/9j/')) return `data:image/jpeg;base64,${b64}`;
  if (b64.startsWith('UklGR')) return `data:image/webp;base64,${b64}`;
  if (b64.startsWith('R0lGOD')) return `data:image/gif;base64,${b64}`;
  if (b64.startsWith('PHN2Zy') || b64.startsWith('PD94bW')) return `data:image/svg+xml;base64,${b64}`;
  if (b64.startsWith('Qk')) return `data:image/bmp;base64,${b64}`;
  return `data:image/png;base64,${b64}`;
}

// ============================================================================
// Lossless, Image-Optimized Binary Container Codec (`TBWB` v2)
// 100% byte-compatible with Swift `WBBinaryCodec`.
// ============================================================================

const TBWB_MAGIC = [0x54, 0x42, 0x57, 0x42] as const; // "TBWB"
export const TBWB_FLAG_MARKDOWN_DOCUMENT = 0x0010;
export const TBWB_FLAG_Z_ORDER = 0x0020;
export const TBWB_FLAG_GROUP_IDS = 0x0040;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function isBinaryWB(bytes: Uint8Array): boolean {
  if (isTissueCoreInitialized()) {
    return wasm_is_binary_wb(bytes);
  }
  try {
    ensureTissueCoreSync();
    return wasm_is_binary_wb(bytes);
  } catch {
    return (
      bytes.length >= 4 &&
      bytes[0] === TBWB_MAGIC[0] &&
      bytes[1] === TBWB_MAGIC[1] &&
      bytes[2] === TBWB_MAGIC[2] &&
      bytes[3] === TBWB_MAGIC[3]
    );
  }
}

function shapeKindToCode(kind: ShapeKind): number {
  switch (kind) {
    case 'rectangle':
      return 0;
    case 'ellipse':
      return 1;
    case 'triangle':
      return 2;
    case 'diamond':
      return 3;
    case 'line':
      return 4;
    case 'arrow':
      return 5;
  }
}

function connectorStyleToCode(style?: ConnectorStyle): number {
  switch (style) {
    case 'curved':
      return 1;
    case 'elbow':
      return 2;
    default:
      return 0;
  }
}

function codeToConnectorStyle(code: number): ConnectorStyle {
  switch (code) {
    case 1:
      return 'curved';
    case 2:
      return 'elbow';
    default:
      return 'straight';
  }
}

function connectorAnchorToCode(anchor: ConnectorAnchor): number {
  switch (anchor) {
    case 'top':
      return 0;
    case 'right':
      return 1;
    case 'bottom':
      return 2;
    case 'left':
      return 3;
    case 'center':
      return 4;
  }
}

function codeToConnectorAnchor(code: number): ConnectorAnchor {
  switch (code) {
    case 0:
      return 'top';
    case 1:
      return 'right';
    case 2:
      return 'bottom';
    case 3:
      return 'left';
    case 4:
      return 'center';
    default:
      return 'top';
  }
}

function arrowheadToCode(cap: ConnectorArrowhead): number {
  switch (cap) {
    case 'none':
      return 0;
    case 'arrow':
      return 1;
    case 'filledArrow':
      return 2;
    case 'dot':
      return 3;
    case 'diamond':
      return 4;
  }
}

function codeToArrowhead(code: number): ConnectorArrowhead {
  switch (code) {
    case 1:
      return 'arrow';
    case 2:
      return 'filledArrow';
    case 3:
      return 'dot';
    case 4:
      return 'diamond';
    default:
      return 'none';
  }
}

function strokeDashToCode(dash: StrokeDashStyle): number {
  switch (dash) {
    case 'dashed':
      return 1;
    case 'dotted':
      return 2;
    default:
      return 0;
  }
}

function codeToStrokeDash(code: number): StrokeDashStyle {
  switch (code) {
    case 1:
      return 'dashed';
    case 2:
      return 'dotted';
    default:
      return 'solid';
  }
}

function codeToShapeKind(code: number): ShapeKind {
  switch (code) {
    case 0:
      return 'rectangle';
    case 1:
      return 'ellipse';
    case 2:
      return 'triangle';
    case 3:
      return 'diamond';
    case 4:
      return 'line';
    case 5:
      return 'arrow';
    default:
      return 'rectangle';
  }
}

type Uint8ArrayConstructorWithBase64 = Uint8ArrayConstructor & {
  fromBase64?: (str: string) => Uint8Array;
};

type Uint8ArrayWithBase64 = Uint8Array & {
  toBase64?: () => string;
};

export function base64ToBytes(b64: string): Uint8Array {
  const stripped = stripDataUrlPrefix(b64);
  if (!stripped) return new Uint8Array(0);
  const nativeFromBase64 = (Uint8Array as Uint8ArrayConstructorWithBase64).fromBase64;
  if (typeof nativeFromBase64 === 'function') {
    try {
      return nativeFromBase64(stripped);
    } catch {
      // Fall through to whitespace-tolerant atob path
    }
  }
  let binary: string;
  try {
    binary = atob(stripped);
  } catch {
    const clean = stripped.replace(/\s+/g, '');
    if (!clean) return new Uint8Array(0);
    binary = atob(clean);
  }
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const withNative = bytes as Uint8ArrayWithBase64;
  if (typeof withNative.toBase64 === 'function') {
    return withNative.toBase64();
  }
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode.apply(null, sub as unknown as number[]));
  }
  return btoa(parts.join(''));
}

export class BinaryWriter {
  private buf: Uint8Array;
  private view: DataView;
  private offset = 0;

  constructor(initialCapacity = 4096) {
    const cap = Math.max(1, Math.trunc(initialCapacity));
    this.buf = new Uint8Array(cap);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    const needed = this.offset + extra;
    if (needed <= this.buf.length) return;
    let nextLen = this.buf.length;
    while (nextLen < needed) {
      nextLen *= 2;
    }
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.offset));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  writeUInt8(v: number): void {
    this.ensure(1);
    this.buf[this.offset++] = v & 0xff;
  }

  writeUInt16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.offset, v, true);
    this.offset += 2;
  }

  writeUInt32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.offset, v >>> 0, true);
    this.offset += 4;
  }

  writeInt32(v: number): void {
    this.ensure(4);
    this.view.setInt32(this.offset, v | 0, true);
    this.offset += 4;
  }

  writeFloat64(v: number): void {
    this.ensure(8);
    this.view.setFloat64(this.offset, v, true);
    this.offset += 8;
  }

  writeColor(c: CodableColor): void {
    this.ensure(32);
    const v = this.view;
    const o = this.offset;
    v.setFloat64(o, c.r, true);
    v.setFloat64(o + 8, c.g, true);
    v.setFloat64(o + 16, c.b, true);
    v.setFloat64(o + 24, c.a, true);
    this.offset = o + 32;
  }

  writePointArray(points: Point[]): void {
    const count = points.length;
    this.ensure(4 + count * 16);
    const v = this.view;
    let o = this.offset;
    v.setUint32(o, count >>> 0, true);
    o += 4;
    for (let i = 0; i < count; i++) {
      const pt = points[i];
      v.setFloat64(o, pt.x, true);
      v.setFloat64(o + 8, pt.y, true);
      o += 16;
    }
    this.offset = o;
  }

  writeString(str: string): void {
    const strLen = str.length;
    if (strLen === 0) {
      this.writeUInt32(0);
      return;
    }
    if (strLen <= 4096) {
      const maxBytes = strLen * 3;
      this.ensure(4 + maxBytes);
      const lenOffset = this.offset;
      const start = lenOffset + 4;
      const { written } = textEncoder.encodeInto(str, this.buf.subarray(start, start + maxBytes));
      const byteLen = written ?? 0;
      this.view.setUint32(lenOffset, byteLen >>> 0, true);
      this.offset = start + byteLen;
      return;
    }
    const utf8 = textEncoder.encode(str);
    this.writeUInt32(utf8.length);
    this.writeBytes(utf8);
  }

  writeBytes(bytes: ArrayLike<number>): void {
    const len = bytes.length;
    this.ensure(len);
    if (bytes instanceof Uint8Array) {
      this.buf.set(bytes, this.offset);
    } else {
      for (let i = 0; i < len; i++) {
        this.buf[this.offset + i] = bytes[i] & 0xff;
      }
    }
    this.offset += len;
  }

  finish(): Uint8Array {
    // Only zero-copy when the backing buffer is filled to exact capacity so oversized
    // backing ArrayBuffers never leak trailing bytes across Worker transfers or IPC.
    return this.offset === this.buf.length ? this.buf : this.buf.slice(0, this.offset);
  }
}

export class BinaryReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  skip(n: number): void {
    this.ensure(n);
    this.offset += n;
  }

  private ensure(n: number): void {
    if (n < 0 || this.offset + n > this.bytes.length) {
      throw new Error('The .wb file is truncated or corrupted.');
    }
  }

  readUInt8(): number {
    this.ensure(1);
    return this.bytes[this.offset++];
  }

  readUInt16(): number {
    this.ensure(2);
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  readUInt32(): number {
    this.ensure(4);
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readInt32(): number {
    this.ensure(4);
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readFloat64(): number {
    this.ensure(8);
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  readColor(): CodableColor {
    this.ensure(32);
    const v = this.view;
    const o = this.offset;
    const color: CodableColor = {
      r: v.getFloat64(o, true),
      g: v.getFloat64(o + 8, true),
      b: v.getFloat64(o + 16, true),
      a: v.getFloat64(o + 24, true),
    };
    this.offset = o + 32;
    return color;
  }

  readPointArray(count: number): Point[] {
    if (count > 0x0fffffff) {
      throw new Error('The .wb file is truncated or corrupted.');
    }
    this.ensure(count * 16);
    const points: Point[] = new Array(count);
    const v = this.view;
    let o = this.offset;
    for (let i = 0; i < count; i++) {
      points[i] = {
        x: v.getFloat64(o, true),
        y: v.getFloat64(o + 8, true),
      };
      o += 16;
    }
    this.offset = o;
    return points;
  }

  readSlice(len: number): Uint8Array {
    this.ensure(len);
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readString(): string {
    const len = this.readUInt32();
    const slice = this.readSlice(len);
    return textDecoder.decode(slice);
  }
}

/**
 * Encodes `SaveData` into the lossless, image-optimized binary `.wb` v2 container (`TBWB`).
 * - Vector coordinates & metadata use IEEE-754 little-endian Float64 + RFC 1951 deflate-raw.
 * - Image payloads are stored as exact lossless raw bytes, deduplicated, uncompressed (no Base64 bloat).
 */
export async function encodeWBBinary(data: SaveData): Promise<Uint8Array> {
  await initTissueCoreWasm();

  const strokes = data.strokes ?? [];
  const placedImages = data.placedImages ?? [];
  const fills = data.fills ?? [];
  const scenes = data.scenes ?? [];
  const shapes = data.shapes ?? [];
  const textLabels = data.textLabels ?? [];

  const floats: number[] = [];
  const rawBlobs: Uint8Array[] = [];

  const pushColor = (c: CodableColor) => {
    floats.push(c.r, c.g, c.b, c.a);
  };
  const pushZ = (z?: number): number | null =>
    typeof z === 'number' && Number.isFinite(z)
      ? Math.max(-2147483647, Math.min(2147483647, Math.trunc(z)))
      : null;

  const strokeMeta = strokes.map((s) => {
    pushColor(s.color);
    floats.push(s.lineWidth);
    for (let i = 0; i < s.points.length; i++) {
      floats.push(s.points[i].x, s.points[i].y);
    }
    return {
      id: s.id,
      presetIndex: s.presetIndex | 0,
      isEraser: Boolean(s.isEraser),
      isCatmullRom: Boolean(s.isCatmullRom),
      isSharpie: Boolean(s.isSharpie),
      isHighlighter: Boolean(s.isHighlighter),
      pointCount: s.points.length,
      zOrder: pushZ(s.zOrder),
      ...(s.groupId ? { groupId: s.groupId } : {}),
    };
  });

  const imageMeta = placedImages.map((img) => {
    floats.push(img.position.x, img.position.y, img.size.width, img.size.height, img.rotation || 0);
    const raw = base64ToBytes(img.imageDataBase64);
    let blobIndex: number | null = null;
    if (raw.length > 0) {
      blobIndex = rawBlobs.length;
      rawBlobs.push(raw);
    }
    return {
      id: img.id,
      blobIndex,
      hasBorder: Boolean(img.hasBorder),
      blurEdges: Boolean(img.blurEdges),
      caption: img.caption?.trim() ?? '',
      zOrder: pushZ(img.zOrder),
    };
  });

  const fillMeta = fills.map((f) => {
    pushColor(f.color);
    floats.push(f.opacity);
    const contourPointCounts: number[] = [];
    for (let c = 0; c < f.contours.length; c++) {
      const loop = f.contours[c];
      contourPointCounts.push(loop.length);
      for (let p = 0; p < loop.length; p++) {
        floats.push(loop[p].x, loop[p].y);
      }
    }
    return {
      id: f.id,
      presetIndex: f.presetIndex | 0,
      contourPointCounts,
      zOrder: pushZ(f.zOrder),
      ...(f.groupId ? { groupId: f.groupId } : {}),
    };
  });

  const sceneMeta = scenes.map((sc) => {
    floats.push(sc.centerX, sc.centerY, sc.scale);
    return { id: sc.id, name: sc.name };
  });

  const shapeMeta = shapes.map((sh) => {
    floats.push(sh.start.x, sh.start.y, sh.end.x, sh.end.y);
    pushColor(sh.color);
    floats.push(sh.lineWidth, sh.rotation || 0);
    const defaultEnd: ConnectorArrowhead = sh.kind === 'arrow' ? 'arrow' : 'none';
    const startArrow = sh.startArrowhead ?? 'none';
    const endArrow = sh.endArrowhead ?? defaultEnd;
    const dash = sh.strokeDash ?? 'solid';
    return {
      id: sh.id,
      kind: shapeKindToCode(sh.kind),
      presetIndex: sh.presetIndex | 0,
      isFilled: Boolean(sh.isFilled),
      startBinding: sh.startBinding
        ? { shapeId: sh.startBinding.shapeId, anchor: connectorAnchorToCode(sh.startBinding.anchor) }
        : null,
      endBinding: sh.endBinding
        ? { shapeId: sh.endBinding.shapeId, anchor: connectorAnchorToCode(sh.endBinding.anchor) }
        : null,
      connectorStyle: connectorStyleToCode(sh.connectorStyle),
      startArrowHead: arrowheadToCode(startArrow),
      endArrowHead: arrowheadToCode(endArrow),
      dashStyle: strokeDashToCode(dash),
      label: sh.label?.trim() ?? '',
      zOrder: pushZ(sh.zOrder),
      ...(sh.groupId ? { groupId: sh.groupId } : {}),
    };
  });

  const textLabelMeta = textLabels.map((lbl) => {
    floats.push(lbl.position.x, lbl.position.y, lbl.fontSize);
    pushColor(lbl.color);
    floats.push(lbl.rotation || 0);
    return {
      id: lbl.id,
      text: lbl.text,
      presetIndex: lbl.presetIndex | 0,
      isBold: Boolean(lbl.isBold),
      zOrder: pushZ(lbl.zOrder),
    };
  });

  let pdfDocumentMeta: Record<string, unknown> | null = null;
  const pdfDoc = data.pdfDocument ?? null;
  if (pdfDoc) {
    floats.push(pdfDoc.pageGap);
    for (let i = 0; i < pdfDoc.pageSizes.length; i++) {
      floats.push(pdfDoc.pageSizes[i].width, pdfDoc.pageSizes[i].height);
    }
    const pdfRaw = base64ToBytes(pdfDoc.pdfDataBase64);
    let pdfBlobIndex: number | null = null;
    if (pdfRaw.length > 0) {
      pdfBlobIndex = rawBlobs.length;
      rawBlobs.push(pdfRaw);
    }
    const meta = pdfDoc.metadata;
    const hasMeta = Boolean(meta && (meta.title || meta.author || meta.subject || meta.keywords));
    const hasAnyExtras = Boolean(
      (pdfDoc.textMarkups && pdfDoc.textMarkups.length > 0) ||
        (pdfDoc.stickyNotes && pdfDoc.stickyNotes.length > 0) ||
        (pdfDoc.bookmarks && pdfDoc.bookmarks.length > 0) ||
        (pdfDoc.redactions && pdfDoc.redactions.length > 0) ||
        (pdfDoc.loupes && pdfDoc.loupes.length > 0) ||
        (pdfDoc.formFields && pdfDoc.formFields.length > 0) ||
        hasMeta
    );
    const extrasJson = hasAnyExtras
      ? JSON.stringify({
          textMarkups: pdfDoc.textMarkups ?? [],
          stickyNotes: pdfDoc.stickyNotes ?? [],
          bookmarks: pdfDoc.bookmarks ?? [],
          redactions: pdfDoc.redactions ?? [],
          loupes: pdfDoc.loupes ?? [],
          formFields: pdfDoc.formFields ?? [],
          ...(hasMeta ? { metadata: meta } : {}),
        })
      : null;

    pdfDocumentMeta = {
      pdfBlobIndex,
      scrollMode:
        pdfDoc.scrollMode === 'singlePage'
          ? 1
          : pdfDoc.scrollMode === 'twoPage'
            ? 2
            : pdfDoc.scrollMode === 'continuousHorizontal'
              ? 3
              : 0,
      appearanceMode:
        pdfDoc.appearance === 'dim' ? 1 : pdfDoc.appearance === 'smartInvert' ? 2 : 0,
      pageCount: pdfDoc.pageSizes.length,
      extrasJson,
    };
  }

  const mdDoc = data.markdownDocument ?? null;
  const markdownJson = mdDoc ? JSON.stringify(toPortableMarkdownDocument(mdDoc)) : null;

  let totalBlobBytes = 0;
  const blobLens = new Uint32Array(rawBlobs.length);
  for (let i = 0; i < rawBlobs.length; i++) {
    blobLens[i] = rawBlobs[i].length;
    totalBlobBytes += rawBlobs[i].length;
  }
  const packedBlobs = new Uint8Array(totalBlobBytes);
  let blobOffset = 0;
  for (let i = 0; i < rawBlobs.length; i++) {
    packedBlobs.set(rawBlobs[i], blobOffset);
    blobOffset += rawBlobs[i].length;
  }

  const metaJson = JSON.stringify({
    strokes: strokeMeta,
    images: imageMeta,
    fills: fillMeta,
    scenes: sceneMeta,
    shapes: shapeMeta,
    textLabels: textLabelMeta,
    pdfDocument: pdfDocumentMeta,
    markdownJson,
  });

  const encoded = wasm_encode_wb(metaJson, new Float64Array(floats), packedBlobs, blobLens);
  return encoded.byteLength === encoded.buffer.byteLength && encoded.byteOffset === 0
    ? encoded
    : encoded.slice();
}

/**
 * Decodes a `TBWB` v2 binary `.wb` file into `SaveData`.
 */
interface DecodedWbMeta {
  strokes: Array<{
    id: string;
    presetIndex: number;
    isEraser: boolean;
    isCatmullRom: boolean;
    isSharpie: boolean;
    isHighlighter: boolean;
    pointCount: number;
    zOrder?: number | null;
    groupId?: string | null;
  }>;
  images: Array<{
    id: string;
    blobIndex?: number | null;
    hasBorder: boolean;
    blurEdges: boolean;
    caption: string;
    zOrder?: number | null;
  }>;
  fills: Array<{
    id: string;
    presetIndex: number;
    contourPointCounts: number[];
    zOrder?: number | null;
    groupId?: string | null;
  }>;
  scenes: Array<{
    id: string;
    name: string;
  }>;
  shapes: Array<{
    id: string;
    kind: number;
    presetIndex: number;
    isFilled: boolean;
    startBinding?: { shapeId: string; anchor: number } | null;
    endBinding?: { shapeId: string; anchor: number } | null;
    connectorStyle: number;
    startArrowHead: number;
    endArrowHead: number;
    dashStyle: number;
    label: string;
    zOrder?: number | null;
    groupId?: string | null;
  }>;
  textLabels: Array<{
    id: string;
    text: string;
    presetIndex: number;
    isBold: boolean;
    zOrder?: number | null;
  }>;
  pdfDocument?: {
    pdfBlobIndex?: number | null;
    scrollMode: number;
    appearanceMode: number;
    pageCount: number;
    extrasJson?: string | null;
  } | null;
  markdownJson?: string | null;
}

export async function decodeWBBinary(bytes: Uint8Array): Promise<SaveData> {
  if (!isBinaryWB(bytes)) {
    throw new Error('Not a binary Tissue Box (.wb) file.');
  }

  await initTissueCoreWasm();
  const decoded = wasm_decode_wb(bytes);
  try {
    const meta = JSON.parse(decoded.meta_json) as DecodedWbMeta;
    const floats = decoded.floats;
    const blobOffsets = decoded.blob_offsets;
    const blobLens = decoded.blob_lens;

    const blobBase64: string[] = new Array(blobOffsets.length);
    for (let i = 0; i < blobOffsets.length; i++) {
      const off = blobOffsets[i];
      const len = blobLens[i];
      blobBase64[i] = bytesToBase64(bytes.subarray(off, off + len));
    }

    let cursor = 0;
    const nextFloat = (): number => {
      if (cursor >= floats.length) {
        throw new Error('The .wb file contains a truncated float stream.');
      }
      return floats[cursor++];
    };
    const nextPoint = (): Point => ({ x: nextFloat(), y: nextFloat() });
    const nextColor = (): CodableColor => ({
      r: nextFloat(),
      g: nextFloat(),
      b: nextFloat(),
      a: nextFloat(),
    });

    const strokes: Stroke[] = meta.strokes.map((s) => {
      const color = nextColor();
      const lineWidth = nextFloat();
      const points: Point[] = new Array(s.pointCount);
      for (let i = 0; i < s.pointCount; i++) {
        points[i] = nextPoint();
      }
      return {
        id: s.id || generateId(),
        points,
        color,
        lineWidth,
        isEraser: s.isEraser,
        presetIndex: s.presetIndex,
        isCatmullRom: s.isCatmullRom,
        isSharpie: s.isSharpie,
        ...(s.isHighlighter ? { isHighlighter: true } : {}),
        ...(s.zOrder !== null && s.zOrder !== undefined ? { zOrder: s.zOrder } : {}),
        ...(typeof s.groupId === 'string' && s.groupId ? { groupId: s.groupId } : {}),
      };
    });

    const placedImages: PlacedImage[] = meta.images.map((img) => {
      const position = nextPoint();
      const width = nextFloat();
      const height = nextFloat();
      const rotation = nextFloat();
      let imageDataBase64 = '';
      if (img.blobIndex !== null && img.blobIndex !== undefined) {
        if (img.blobIndex < 0 || img.blobIndex >= blobBase64.length) {
          throw new Error('The .wb file references a missing image blob.');
        }
        imageDataBase64 = blobBase64[img.blobIndex];
      }
      const trimmedCaption = img.caption.trim();
      return {
        id: img.id || generateId(),
        position,
        size: { width, height },
        imageDataBase64,
        rotation: Number.isFinite(rotation) ? rotation : 0,
        ...(img.hasBorder ? { hasBorder: true } : {}),
        ...(img.blurEdges ? { blurEdges: true } : {}),
        ...(trimmedCaption.length > 0 ? { caption: trimmedCaption } : {}),
        ...(img.zOrder !== null && img.zOrder !== undefined ? { zOrder: img.zOrder } : {}),
      };
    });

    const fills: FillShape[] = meta.fills.map((f) => {
      const color = nextColor();
      const opacity = nextFloat();
      const contours: Point[][] = f.contourPointCounts.map((ptCount) => {
        const loop: Point[] = new Array(ptCount);
        for (let i = 0; i < ptCount; i++) {
          loop[i] = nextPoint();
        }
        return loop;
      });
      return {
        id: f.id || generateId(),
        contours,
        color,
        opacity,
        presetIndex: f.presetIndex,
        ...(f.zOrder !== null && f.zOrder !== undefined ? { zOrder: f.zOrder } : {}),
        ...(typeof f.groupId === 'string' && f.groupId ? { groupId: f.groupId } : {}),
      };
    });

    const scenes: CanvasScene[] = meta.scenes.map((sc) => {
      const centerX = nextFloat();
      const centerY = nextFloat();
      const rawScale = nextFloat();
      return {
        id: sc.id || generateId(),
        name: sc.name || 'Scene',
        centerX,
        centerY,
        scale: rawScale > 0 ? rawScale : 1,
      };
    });

    const shapes: CanvasShape[] = meta.shapes.map((sh) => {
      const kind = codeToShapeKind(sh.kind);
      const start = nextPoint();
      const end = nextPoint();
      const color = nextColor();
      const lineWidth = nextFloat();
      const rotation = nextFloat();
      const startBinding: ConnectorBinding | undefined =
        sh.startBinding && sh.startBinding.shapeId
          ? {
              shapeId: sh.startBinding.shapeId,
              anchor: codeToConnectorAnchor(sh.startBinding.anchor),
            }
          : undefined;
      const endBinding: ConnectorBinding | undefined =
        sh.endBinding && sh.endBinding.shapeId
          ? {
              shapeId: sh.endBinding.shapeId,
              anchor: codeToConnectorAnchor(sh.endBinding.anchor),
            }
          : undefined;
      const connectorStyle = codeToConnectorStyle(sh.connectorStyle);
      const defaultEnd: ConnectorArrowhead = kind === 'arrow' ? 'arrow' : 'none';
      const decStart = codeToArrowhead(sh.startArrowHead);
      const decEnd = codeToArrowhead(sh.endArrowHead);
      const decDash = codeToStrokeDash(sh.dashStyle);
      const startArrowhead = decStart !== 'none' ? decStart : undefined;
      const endArrowhead = decEnd !== defaultEnd ? decEnd : undefined;
      const strokeDash = decDash !== 'solid' ? decDash : undefined;
      const trimmedLabel = sh.label.trim();
      const label = trimmedLabel.length > 0 ? trimmedLabel : undefined;

      return {
        id: sh.id || generateId(),
        kind,
        start,
        end,
        color,
        presetIndex: sh.presetIndex,
        lineWidth,
        isFilled: sh.isFilled,
        rotation: Number.isFinite(rotation) ? rotation : 0,
        ...(connectorStyle !== 'straight' ? { connectorStyle } : {}),
        ...(startBinding ? { startBinding } : {}),
        ...(endBinding ? { endBinding } : {}),
        ...(startArrowhead !== undefined ? { startArrowhead } : {}),
        ...(endArrowhead !== undefined ? { endArrowhead } : {}),
        ...(strokeDash !== undefined ? { strokeDash } : {}),
        ...(label !== undefined ? { label } : {}),
        ...(typeof sh.groupId === 'string' && sh.groupId ? { groupId: sh.groupId } : {}),
        ...(sh.zOrder !== null && sh.zOrder !== undefined ? { zOrder: sh.zOrder } : {}),
      };
    });

    const textLabels: TextLabel[] = meta.textLabels.map((lbl) => {
      const position = nextPoint();
      const rawFontSize = nextFloat();
      const color = nextColor();
      const rotation = nextFloat();
      return {
        id: lbl.id || generateId(),
        text: lbl.text,
        position,
        fontSize: rawFontSize > 0 ? rawFontSize : 22,
        color,
        presetIndex: lbl.presetIndex,
        isBold: lbl.isBold,
        rotation: Number.isFinite(rotation) ? rotation : 0,
        ...(lbl.zOrder !== null && lbl.zOrder !== undefined ? { zOrder: lbl.zOrder } : {}),
      };
    });

    let pdfDocument: PDFCanvasDocument | undefined;
    if (meta.pdfDocument) {
      const pdfMeta = meta.pdfDocument;
      const pageGap = nextFloat();
      const pageSizes: PDFPageSize[] = new Array(pdfMeta.pageCount);
      for (let i = 0; i < pdfMeta.pageCount; i++) {
        pageSizes[i] = {
          width: nextFloat(),
          height: nextFloat(),
        };
      }
      let pdfDataBase64 = '';
      if (pdfMeta.pdfBlobIndex !== null && pdfMeta.pdfBlobIndex !== undefined) {
        if (pdfMeta.pdfBlobIndex < 0 || pdfMeta.pdfBlobIndex >= blobBase64.length) {
          throw new Error('The .wb file references a missing PDF blob.');
        }
        pdfDataBase64 = blobBase64[pdfMeta.pdfBlobIndex];
      }
      const scrollMode: PDFScrollMode =
        pdfMeta.scrollMode === 1
          ? 'singlePage'
          : pdfMeta.scrollMode === 2
            ? 'twoPage'
            : pdfMeta.scrollMode === 3
              ? 'continuousHorizontal'
              : 'continuous';
      const appearance: PDFPageAppearance =
        pdfMeta.appearanceMode === 1
          ? 'dim'
          : pdfMeta.appearanceMode === 2
            ? 'smartInvert'
            : 'original';
      pdfDocument = {
        pdfDataBase64,
        pageSizes,
        pageGap: Number.isFinite(pageGap) ? pageGap : 24,
        scrollMode,
        appearance,
      };
      if (pdfMeta.extrasJson) {
        try {
          const parsed = JSON.parse(pdfMeta.extrasJson) as Partial<{
            textMarkups: PDFCanvasDocument['textMarkups'];
            stickyNotes: PDFCanvasDocument['stickyNotes'];
            bookmarks: PDFCanvasDocument['bookmarks'];
            redactions: PDFCanvasDocument['redactions'];
            loupes: PDFCanvasDocument['loupes'];
            formFields: PDFCanvasDocument['formFields'];
            metadata: PDFCanvasDocument['metadata'];
          }>;
          if (parsed.textMarkups?.length) pdfDocument.textMarkups = parsed.textMarkups;
          if (parsed.stickyNotes?.length) pdfDocument.stickyNotes = parsed.stickyNotes;
          if (parsed.bookmarks?.length) pdfDocument.bookmarks = parsed.bookmarks;
          if (parsed.redactions?.length) pdfDocument.redactions = parsed.redactions;
          if (parsed.loupes?.length) pdfDocument.loupes = parsed.loupes;
          if (parsed.formFields?.length) pdfDocument.formFields = parsed.formFields;
          if (parsed.metadata) pdfDocument.metadata = parsed.metadata;
        } catch {
          // Ignore malformed optional PDF extras payload
        }
      }
    }

    let markdownDocument: MarkdownDocument | undefined;
    if (meta.markdownJson !== null && meta.markdownJson !== undefined) {
      try {
        markdownDocument = decodeMarkdownDocument(JSON.parse(meta.markdownJson));
      } catch {
        // Ignore malformed optional Markdown document payload
      }
    }

    return {
      strokes,
      placedImages,
      fills,
      scenes,
      shapes,
      textLabels,
      ...(pdfDocument ? { pdfDocument } : {}),
      ...(markdownDocument ? { markdownDocument } : {}),
    };
  } finally {
    decoded.free();
  }
}

/**
 * Decodes any `.wb` file payload — automatically supporting both `TBWB` v2 binary
 * and legacy UTF-8 JSON `.wb` files.
 */
export async function decodeWBFile(bytes: Uint8Array): Promise<SaveData> {
  if (isBinaryWB(bytes)) {
    return decodeWBBinary(bytes);
  }
  const text = textDecoder.decode(bytes);
  return decodeWBJson(text);
}
