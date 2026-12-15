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
    return { x: Number(raw[0]) || 0, y: Number(raw[1]) || 0 };
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    return { x: Number(obj.x) || 0, y: Number(obj.y) || 0 };
  }
  return { x: 0, y: 0 };
}

function encodeCGPoint(p: Point): [number, number] {
  return [p.x, p.y];
}

function decodeColor(raw: unknown): CodableColor {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    return {
      r: Number(obj.r) || 0,
      g: Number(obj.g) || 0,
      b: Number(obj.b) || 0,
      a: obj.a !== undefined ? Number(obj.a) : 1,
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
  // Detect JPEG magic (/9j/) vs WebP (UklGR) vs PNG default
  if (b64.startsWith('/9j/')) return `data:image/jpeg;base64,${b64}`;
  if (b64.startsWith('UklGR')) return `data:image/webp;base64,${b64}`;
  return `data:image/png;base64,${b64}`;
}

// ============================================================================
// Lossless, Image-Optimized Binary Container Codec (`TBWB` v2)
// 100% byte-compatible with Swift `WBBinaryCodec`.
// ============================================================================

const TBWB_MAGIC = [0x54, 0x42, 0x57, 0x42] as const; // "TBWB"
const TBWB_VERSION = 2;
const TBWB_HEADER_SIZE = 16;
const TBWB_FLAG_VECTOR_DEFLATE = 0x0001;
const TBWB_FLAG_IMAGE_STYLES = 0x0002;
const TBWB_FLAG_PDF_DOCUMENT = 0x0004;
const TBWB_FLAG_PDF_EXTRAS = 0x0008;
export const TBWB_FLAG_MARKDOWN_DOCUMENT = 0x0010;
export const TBWB_FLAG_Z_ORDER = 0x0020;
const TBWB_Z_ORDER_NONE = -2147483648; // Int32.min sentinel matching Swift WBBinaryCodec
const TBWB_EMPTY_BLOB_INDEX = 0xffffffff;
const TBWB_MAX_UNCOMPRESSED_VECTOR_BYTES = 256 * 1024 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export function isBinaryWB(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === TBWB_MAGIC[0] &&
    bytes[1] === TBWB_MAGIC[1] &&
    bytes[2] === TBWB_MAGIC[2] &&
    bytes[3] === TBWB_MAGIC[3]
  );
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

function fnv1aKey(bytes: Uint8Array): string {
  // Fast deterministic hash + length bucket; exact byte comparison resolves any collision.
  const len = bytes.length;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  if (len <= 65536) {
    for (let i = 0; i < len; i++) {
      const b = bytes[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b;
      h2 = Math.imul(h2, 0x01000193) ^ (i & 0xff);
    }
  } else {
    // Sample head + tail + strided interior so multi-MB PDFs bucket in <0.1ms (exact bytesEqual resolves collisions)
    const edge = 4096;
    for (let i = 0; i < edge; i++) {
      const b = bytes[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b;
      h2 = Math.imul(h2, 0x01000193) ^ (i & 0xff);
    }
    const step = Math.max(1, Math.floor((len - edge * 2) / 4096));
    for (let i = edge; i < len - edge; i += step) {
      const b = bytes[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b;
      h2 = Math.imul(h2, 0x01000193) ^ (i & 0xff);
    }
    for (let i = len - edge; i < len; i++) {
      const b = bytes[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= b;
      h2 = Math.imul(h2, 0x01000193) ^ (i & 0xff);
    }
  }
  return `${len}:${h1 >>> 0}:${h2 >>> 0}`;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  const len = a.length;
  if (len !== b.length) return false;
  let i = 0;
  if (len >= 16) {
    const viewA = new DataView(a.buffer, a.byteOffset, len);
    const viewB = new DataView(b.buffer, b.byteOffset, len);
    const wordEnd = len & ~3;
    for (; i < wordEnd; i += 4) {
      if (viewA.getUint32(i, true) !== viewB.getUint32(i, true)) return false;
    }
  }
  for (; i < len; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function deflateRaw(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const chunk =
      input.buffer instanceof ArrayBuffer
        ? (input as Uint8Array<ArrayBuffer>)
        : input.slice();
    const writePromise = writer.write(chunk).then(() => writer.close());
    const resp = new Response(cs.readable);
    const [buf] = await Promise.all([resp.arrayBuffer(), writePromise]);
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

async function inflateRaw(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream for compressed .wb files.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const chunk =
    input.buffer instanceof ArrayBuffer
      ? (input as Uint8Array<ArrayBuffer>)
      : input.slice();
  const writePromise = writer.write(chunk).then(() => writer.close());
  const resp = new Response(ds.readable);
  const [buf] = await Promise.all([resp.arrayBuffer(), writePromise]);
  return new Uint8Array(buf);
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
  const strokes = data.strokes ?? [];
  const placedImages = data.placedImages ?? [];
  const fills = data.fills ?? [];
  const scenes = data.scenes ?? [];
  const shapes = data.shapes ?? [];
  const textLabels = data.textLabels ?? [];

  // 1. Deduplicate raw image & PDF blobs losslessly.
  const uniqueBlobs: Uint8Array[] = [];
  const bucketMap = new Map<string, number[]>();
  const addBlob = (b64: string): number => {
    const raw = base64ToBytes(b64);
    if (raw.length === 0) return TBWB_EMPTY_BLOB_INDEX;
    const key = fnv1aKey(raw);
    const candidates = bucketMap.get(key);
    if (candidates) {
      for (const idx of candidates) {
        if (bytesEqual(uniqueBlobs[idx], raw)) {
          return idx;
        }
      }
    }
    const nextIdx = uniqueBlobs.length;
    uniqueBlobs.push(raw);
    if (candidates) {
      candidates.push(nextIdx);
    } else {
      bucketMap.set(key, [nextIdx]);
    }
    return nextIdx;
  };

  const imageBlobIndices: number[] = new Array(placedImages.length);
  for (let i = 0; i < placedImages.length; i++) {
    imageBlobIndices[i] = addBlob(placedImages[i].imageDataBase64);
  }
  const pdfDoc = data.pdfDocument ?? null;
  const pdfBlobIndex = pdfDoc ? addBlob(pdfDoc.pdfDataBase64) : TBWB_EMPTY_BLOB_INDEX;

  // 2. Pack vector & metadata section losslessly (pre-estimate capacity to avoid repeated doublings).
  let estimatedPointCount = 0;
  for (let i = 0; i < strokes.length; i++) estimatedPointCount += strokes[i].points.length;
  for (let i = 0; i < fills.length; i++) {
    const contours = fills[i].contours;
    for (let c = 0; c < contours.length; c++) estimatedPointCount += contours[c].length;
  }
  const estimatedVectorCapacity = Math.max(
    4096,
    64 +
      estimatedPointCount * 16 +
      strokes.length * 96 +
      placedImages.length * 96 +
      fills.length * 96 +
      scenes.length * 80 +
      shapes.length * 144 +
      textLabels.length * 144
  );
  const writer = new BinaryWriter(estimatedVectorCapacity);
  writer.writeUInt32(strokes.length);
  writer.writeUInt32(placedImages.length);
  writer.writeUInt32(fills.length);
  writer.writeUInt32(scenes.length);
  writer.writeUInt32(shapes.length);
  writer.writeUInt32(textLabels.length);

  for (const s of strokes) {
    writer.writeString(s.id);
    writer.writeColor(s.color);
    writer.writeFloat64(s.lineWidth);
    writer.writeInt32(s.presetIndex);
    let flags = 0;
    if (s.isEraser) flags |= 1 << 0;
    if (s.isCatmullRom) flags |= 1 << 1;
    if (s.isSharpie) flags |= 1 << 2;
    if (s.isHighlighter) flags |= 1 << 3;
    writer.writeUInt8(flags);
    writer.writePointArray(s.points);
  }

  for (let i = 0; i < placedImages.length; i++) {
    const img = placedImages[i];
    writer.writeString(img.id);
    writer.writeFloat64(img.position.x);
    writer.writeFloat64(img.position.y);
    writer.writeFloat64(img.size.width);
    writer.writeFloat64(img.size.height);
    writer.writeFloat64(img.rotation || 0);
    writer.writeUInt32(imageBlobIndices[i]);
  }

  for (const f of fills) {
    writer.writeString(f.id);
    writer.writeColor(f.color);
    writer.writeFloat64(f.opacity);
    writer.writeInt32(f.presetIndex);
    writer.writeUInt32(f.contours.length);
    for (const loop of f.contours) {
      writer.writePointArray(loop);
    }
  }

  for (const sc of scenes) {
    writer.writeString(sc.id);
    writer.writeString(sc.name);
    writer.writeFloat64(sc.centerX);
    writer.writeFloat64(sc.centerY);
    writer.writeFloat64(sc.scale);
  }

  for (const sh of shapes) {
    writer.writeString(sh.id);
    writer.writeUInt8(shapeKindToCode(sh.kind));
    writer.writeFloat64(sh.start.x);
    writer.writeFloat64(sh.start.y);
    writer.writeFloat64(sh.end.x);
    writer.writeFloat64(sh.end.y);
    writer.writeColor(sh.color);
    writer.writeInt32(sh.presetIndex);
    writer.writeFloat64(sh.lineWidth);
    const startArrow: ConnectorArrowhead = sh.startArrowhead ?? 'none';
    const defaultEnd: ConnectorArrowhead = sh.kind === 'arrow' ? 'arrow' : 'none';
    const endArrow: ConnectorArrowhead = sh.endArrowhead ?? defaultEnd;
    const dash: StrokeDashStyle = sh.strokeDash ?? 'solid';
    const trimmedLabel = sh.label?.trim() ?? '';
    const hasConnectorExtras =
      startArrow !== 'none' || endArrow !== defaultEnd || dash !== 'solid';
    const hasLabel = trimmedLabel.length > 0;
    let flags = sh.isFilled ? 1 : 0;
    if (sh.startBinding) flags |= 1 << 1;
    if (sh.endBinding) flags |= 1 << 2;
    flags |= (connectorStyleToCode(sh.connectorStyle) & 0x03) << 3;
    if (hasConnectorExtras) flags |= 1 << 5;
    if (hasLabel) flags |= 1 << 6;
    writer.writeUInt8(flags);
    writer.writeFloat64(sh.rotation || 0);
    if (sh.startBinding) {
      writer.writeString(sh.startBinding.shapeId);
      writer.writeUInt8(connectorAnchorToCode(sh.startBinding.anchor));
    }
    if (sh.endBinding) {
      writer.writeString(sh.endBinding.shapeId);
      writer.writeUInt8(connectorAnchorToCode(sh.endBinding.anchor));
    }
    if (hasConnectorExtras) {
      const arrowByte =
        (arrowheadToCode(startArrow) & 0x0f) | ((arrowheadToCode(endArrow) & 0x0f) << 4);
      writer.writeUInt8(arrowByte);
      writer.writeUInt8(strokeDashToCode(dash));
    }
    if (hasLabel) {
      writer.writeString(trimmedLabel);
    }
  }

  for (const t of textLabels) {
    writer.writeString(t.id);
    writer.writeString(t.text);
    writer.writeFloat64(t.position.x);
    writer.writeFloat64(t.position.y);
    writer.writeFloat64(t.fontSize);
    writer.writeColor(t.color);
    writer.writeInt32(t.presetIndex);
    writer.writeUInt8(t.isBold ? 1 : 0);
    writer.writeFloat64(t.rotation || 0);
  }

  // Optional trailing image styles section (only emitted when any image uses border/blur/caption)
  const hasImageStyles = data.placedImages.some(
    (img) => Boolean(img.hasBorder || img.blurEdges || (img.caption && img.caption.trim().length > 0))
  );
  if (hasImageStyles) {
    for (const img of data.placedImages) {
      let imgFlags = 0;
      if (img.hasBorder) imgFlags |= 1 << 0;
      if (img.blurEdges) imgFlags |= 1 << 1;
      writer.writeUInt8(imgFlags);
      writer.writeString(img.caption?.trim() ?? '');
    }
  }

  // Optional trailing PDF document canvas section (immediately after imageStyles)
  const hasPDFDocument = pdfDoc !== null;
  let hasPDFExtras = false;
  if (pdfDoc) {
    writer.writeUInt32(pdfBlobIndex);
    writer.writeFloat64(pdfDoc.pageGap);
    writer.writeUInt8(
      pdfDoc.scrollMode === 'singlePage'
        ? 1
        : pdfDoc.scrollMode === 'twoPage'
          ? 2
          : pdfDoc.scrollMode === 'continuousHorizontal'
            ? 3
            : 0
    );
    writer.writeUInt8(
      pdfDoc.appearance === 'dim' ? 1 : pdfDoc.appearance === 'smartInvert' ? 2 : 0
    );
    writer.writeUInt32(pdfDoc.pageSizes.length);
    for (const ps of pdfDoc.pageSizes) {
      writer.writeFloat64(ps.width);
      writer.writeFloat64(ps.height);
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
    if (hasAnyExtras) {
      writer.writeString(
        JSON.stringify({
          textMarkups: pdfDoc.textMarkups ?? [],
          stickyNotes: pdfDoc.stickyNotes ?? [],
          bookmarks: pdfDoc.bookmarks ?? [],
          redactions: pdfDoc.redactions ?? [],
          loupes: pdfDoc.loupes ?? [],
          formFields: pdfDoc.formFields ?? [],
          ...(hasMeta ? { metadata: meta } : {}),
        })
      );
      hasPDFExtras = true;
    }
  }

  // Optional trailing Markdown document section (immediately after PDF section)
  const mdDoc = data.markdownDocument ?? null;
  const hasMarkdownDocument = mdDoc !== null;
  if (mdDoc) {
    writer.writeString(JSON.stringify(toPortableMarkdownDocument(mdDoc)));
  }

  // Optional trailing Z-order section (immediately after Markdown section)
  const hasZOrder =
    strokes.some((s) => typeof s.zOrder === 'number') ||
    placedImages.some((i) => typeof i.zOrder === 'number') ||
    fills.some((f) => typeof f.zOrder === 'number') ||
    shapes.some((sh) => typeof sh.zOrder === 'number') ||
    textLabels.some((t) => typeof t.zOrder === 'number');
  if (hasZOrder) {
    const writeZ = (z?: number) => {
      if (typeof z === 'number' && Number.isFinite(z)) {
        const clamped = Math.max(-2147483647, Math.min(2147483647, Math.trunc(z)));
        writer.writeInt32(clamped);
      } else {
        writer.writeInt32(TBWB_Z_ORDER_NONE);
      }
    };
    for (const s of strokes) writeZ(s.zOrder);
    for (const img of placedImages) writeZ(img.zOrder);
    for (const f of fills) writeZ(f.zOrder);
    for (const sh of shapes) writeZ(sh.zOrder);
    for (const t of textLabels) writeZ(t.zOrder);
  }

  const uncompressedVector = writer.finish();
  const uncompressedLen = uncompressedVector.length;

  // 3. Compress vector section with raw RFC 1951 deflate if it shrinks the payload.
  let headerFlags =
    (hasImageStyles ? TBWB_FLAG_IMAGE_STYLES : 0) |
    (hasPDFDocument ? TBWB_FLAG_PDF_DOCUMENT : 0) |
    (hasPDFExtras ? TBWB_FLAG_PDF_EXTRAS : 0) |
    (hasMarkdownDocument ? TBWB_FLAG_MARKDOWN_DOCUMENT : 0) |
    (hasZOrder ? TBWB_FLAG_Z_ORDER : 0);
  let vectorPayload = uncompressedVector;
  if (uncompressedLen > 0) {
    const compressed = await deflateRaw(uncompressedVector);
    if (compressed && compressed.length < uncompressedLen) {
      headerFlags |= TBWB_FLAG_VECTOR_DEFLATE;
      vectorPayload = compressed;
    }
  }

  // 4. Assemble container: [Header] + [Vector Payload] + [Uncompressed Image Blob Table]
  let blobTableSize = 4;
  for (const blob of uniqueBlobs) {
    blobTableSize += 4 + blob.length;
  }
  const out = new BinaryWriter(TBWB_HEADER_SIZE + vectorPayload.length + blobTableSize);
  out.writeBytes(TBWB_MAGIC);
  out.writeUInt16(TBWB_VERSION);
  out.writeUInt16(headerFlags);
  out.writeUInt32(vectorPayload.length);
  out.writeUInt32(uncompressedLen);
  out.writeBytes(vectorPayload);

  out.writeUInt32(uniqueBlobs.length);
  for (const blob of uniqueBlobs) {
    out.writeUInt32(blob.length);
    out.writeBytes(blob);
  }

  return out.finish();
}

/**
 * Decodes a `TBWB` v2 binary `.wb` file into `SaveData`.
 */
export async function decodeWBBinary(bytes: Uint8Array): Promise<SaveData> {
  if (!isBinaryWB(bytes)) {
    throw new Error('Not a binary Tissue Box (.wb) file.');
  }

  const container = new BinaryReader(bytes);
  container.skip(4); // magic
  const version = container.readUInt16();
  if (version !== TBWB_VERSION) {
    throw new Error(`Unsupported binary .wb version ${version}.`);
  }
  const headerFlags = container.readUInt16();
  const vectorPayloadLen = container.readUInt32();
  const vectorUncompressedLen = container.readUInt32();

  if (vectorUncompressedLen > TBWB_MAX_UNCOMPRESSED_VECTOR_BYTES) {
    throw new Error('The .wb file contains an invalid section size.');
  }

  const vectorPayload = container.readSlice(vectorPayloadLen);

  // Read trailing uncompressed image blob table & convert unique blobs to Base64 once.
  const blobCount = container.readUInt32();
  const blobBase64: string[] = new Array(blobCount);
  for (let i = 0; i < blobCount; i++) {
    const blobLen = container.readUInt32();
    const rawBlob = container.readSlice(blobLen);
    blobBase64[i] = bytesToBase64(rawBlob);
  }

  let vectorBytes: Uint8Array;
  if ((headerFlags & TBWB_FLAG_VECTOR_DEFLATE) !== 0) {
    vectorBytes = await inflateRaw(vectorPayload);
    if (vectorBytes.length !== vectorUncompressedLen) {
      throw new Error('Failed to decompress vector data in .wb file.');
    }
  } else {
    if (vectorPayload.length !== vectorUncompressedLen) {
      throw new Error('The .wb file contains an invalid section size.');
    }
    vectorBytes = vectorPayload;
  }

  const reader = new BinaryReader(vectorBytes);
  const strokeCount = reader.readUInt32();
  const imageCount = reader.readUInt32();
  const fillCount = reader.readUInt32();
  const sceneCount = reader.readUInt32();
  const shapeCount = reader.readUInt32();
  const textLabelCount = reader.readUInt32();

  const strokes: Stroke[] = new Array(strokeCount);
  for (let i = 0; i < strokeCount; i++) {
    const id = reader.readString() || generateId();
    const color = reader.readColor();
    const lineWidth = reader.readFloat64();
    const presetIndex = reader.readInt32();
    const flags = reader.readUInt8();
    const pointCount = reader.readUInt32();
    const points = reader.readPointArray(pointCount);
    const isHighlighter = (flags & (1 << 3)) !== 0;
    strokes[i] = {
      id,
      points,
      color,
      lineWidth,
      isEraser: (flags & (1 << 0)) !== 0,
      presetIndex,
      isCatmullRom: (flags & (1 << 1)) !== 0,
      isSharpie: (flags & (1 << 2)) !== 0,
      ...(isHighlighter ? { isHighlighter: true } : {}),
    };
  }

  const placedImages: PlacedImage[] = new Array(imageCount);
  for (let i = 0; i < imageCount; i++) {
    const id = reader.readString() || generateId();
    const x = reader.readFloat64();
    const y = reader.readFloat64();
    const width = reader.readFloat64();
    const height = reader.readFloat64();
    const rotation = reader.readFloat64();
    const blobIndex = reader.readUInt32();
    let imageDataBase64 = '';
    if (blobIndex !== TBWB_EMPTY_BLOB_INDEX) {
      if (blobIndex >= blobBase64.length) {
        throw new Error('The .wb file references a missing image blob.');
      }
      imageDataBase64 = blobBase64[blobIndex];
    }
    placedImages[i] = {
      id,
      position: { x, y },
      size: { width, height },
      imageDataBase64,
      rotation: Number.isFinite(rotation) ? rotation : 0,
    };
  }

  const fills: FillShape[] = new Array(fillCount);
  for (let i = 0; i < fillCount; i++) {
    const id = reader.readString() || generateId();
    const color = reader.readColor();
    const opacity = reader.readFloat64();
    const presetIndex = reader.readInt32();
    const contourCount = reader.readUInt32();
    const contours: Point[][] = new Array(contourCount);
    for (let c = 0; c < contourCount; c++) {
      const ptCount = reader.readUInt32();
      contours[c] = reader.readPointArray(ptCount);
    }
    fills[i] = { id, contours, color, opacity, presetIndex };
  }

  const scenes: CanvasScene[] = new Array(sceneCount);
  for (let i = 0; i < sceneCount; i++) {
    const id = reader.readString() || generateId();
    const name = reader.readString() || 'Scene';
    const centerX = reader.readFloat64();
    const centerY = reader.readFloat64();
    const rawScale = reader.readFloat64();
    scenes[i] = {
      id,
      name,
      centerX,
      centerY,
      scale: rawScale > 0 ? rawScale : 1,
    };
  }

  const shapes: CanvasShape[] = new Array(shapeCount);
  for (let i = 0; i < shapeCount; i++) {
    const id = reader.readString() || generateId();
    const kind = codeToShapeKind(reader.readUInt8());
    const start = { x: reader.readFloat64(), y: reader.readFloat64() };
    const end = { x: reader.readFloat64(), y: reader.readFloat64() };
    const color = reader.readColor();
    const presetIndex = reader.readInt32();
    const lineWidth = reader.readFloat64();
    const flags = reader.readUInt8();
    const hasStartBinding = (flags & (1 << 1)) !== 0;
    const hasEndBinding = (flags & (1 << 2)) !== 0;
    const connectorStyle = codeToConnectorStyle((flags >> 3) & 0x03);
    const hasConnectorExtras = (flags & (1 << 5)) !== 0;
    const hasLabel = (flags & (1 << 6)) !== 0;
    const rotation = reader.readFloat64();
    let startBinding: ConnectorBinding | undefined;
    if (hasStartBinding) {
      const targetId = reader.readString();
      const anchor = codeToConnectorAnchor(reader.readUInt8());
      if (targetId) startBinding = { shapeId: targetId, anchor };
    }
    let endBinding: ConnectorBinding | undefined;
    if (hasEndBinding) {
      const targetId = reader.readString();
      const anchor = codeToConnectorAnchor(reader.readUInt8());
      if (targetId) endBinding = { shapeId: targetId, anchor };
    }
    const defaultEnd: ConnectorArrowhead = kind === 'arrow' ? 'arrow' : 'none';
    let startArrowhead: ConnectorArrowhead | undefined;
    let endArrowhead: ConnectorArrowhead | undefined;
    let strokeDash: StrokeDashStyle | undefined;
    if (hasConnectorExtras) {
      const arrowByte = reader.readUInt8();
      const dashByte = reader.readUInt8();
      const decStart = codeToArrowhead(arrowByte & 0x0f);
      const decEnd = codeToArrowhead((arrowByte >> 4) & 0x0f);
      const decDash = codeToStrokeDash(dashByte);
      if (decStart !== 'none') startArrowhead = decStart;
      if (decEnd !== defaultEnd) endArrowhead = decEnd;
      if (decDash !== 'solid') strokeDash = decDash;
    }
    let label: string | undefined;
    if (hasLabel) {
      const trimmed = reader.readString().trim();
      if (trimmed.length > 0) label = trimmed;
    }
    shapes[i] = {
      id,
      kind,
      start,
      end,
      color,
      presetIndex,
      lineWidth,
      isFilled: (flags & 1) !== 0,
      rotation: Number.isFinite(rotation) ? rotation : 0,
      ...(connectorStyle !== 'straight' ? { connectorStyle } : {}),
      ...(startBinding ? { startBinding } : {}),
      ...(endBinding ? { endBinding } : {}),
      ...(startArrowhead !== undefined ? { startArrowhead } : {}),
      ...(endArrowhead !== undefined ? { endArrowhead } : {}),
      ...(strokeDash !== undefined ? { strokeDash } : {}),
      ...(label !== undefined ? { label } : {}),
    };
  }

  const textLabels: TextLabel[] = new Array(textLabelCount);
  for (let i = 0; i < textLabelCount; i++) {
    const id = reader.readString() || generateId();
    const text = reader.readString();
    const position = { x: reader.readFloat64(), y: reader.readFloat64() };
    const rawFontSize = reader.readFloat64();
    const color = reader.readColor();
    const presetIndex = reader.readInt32();
    const flags = reader.readUInt8();
    const rotation = reader.readFloat64();
    textLabels[i] = {
      id,
      text,
      position,
      fontSize: rawFontSize > 0 ? rawFontSize : 22,
      color,
      presetIndex,
      isBold: (flags & 1) !== 0,
      rotation: Number.isFinite(rotation) ? rotation : 0,
    };
  }

  if ((headerFlags & TBWB_FLAG_IMAGE_STYLES) !== 0) {
    for (let i = 0; i < imageCount; i++) {
      const imgFlags = reader.readUInt8();
      const rawCaption = reader.readString().trim();
      if ((imgFlags & (1 << 0)) !== 0) placedImages[i].hasBorder = true;
      if ((imgFlags & (1 << 1)) !== 0) placedImages[i].blurEdges = true;
      if (rawCaption.length > 0) placedImages[i].caption = rawCaption;
    }
  }

  let pdfDocument: PDFCanvasDocument | undefined;
  if ((headerFlags & TBWB_FLAG_PDF_DOCUMENT) !== 0) {
    const pdfBlobIndex = reader.readUInt32();
    const pageGap = reader.readFloat64();
    const scrollModeCode = reader.readUInt8();
    const appearanceCode = reader.readUInt8();
    const pageCount = reader.readUInt32();
    const pageSizes: PDFPageSize[] = new Array(pageCount);
    for (let i = 0; i < pageCount; i++) {
      pageSizes[i] = {
        width: reader.readFloat64(),
        height: reader.readFloat64(),
      };
    }
    let pdfDataBase64 = '';
    if (pdfBlobIndex !== TBWB_EMPTY_BLOB_INDEX) {
      if (pdfBlobIndex >= blobBase64.length) {
        throw new Error('The .wb file references a missing PDF blob.');
      }
      pdfDataBase64 = blobBase64[pdfBlobIndex];
    }
    const scrollMode: PDFScrollMode =
      scrollModeCode === 1
        ? 'singlePage'
        : scrollModeCode === 2
          ? 'twoPage'
          : scrollModeCode === 3
            ? 'continuousHorizontal'
            : 'continuous';
    const appearance: PDFPageAppearance =
      appearanceCode === 1 ? 'dim' : appearanceCode === 2 ? 'smartInvert' : 'original';
    pdfDocument = {
      pdfDataBase64,
      pageSizes,
      pageGap: Number.isFinite(pageGap) ? pageGap : 24,
      scrollMode,
      appearance,
    };
    if ((headerFlags & TBWB_FLAG_PDF_EXTRAS) !== 0) {
      try {
        const extrasStr = reader.readString();
        const parsed = JSON.parse(extrasStr) as Partial<{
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
  if ((headerFlags & TBWB_FLAG_MARKDOWN_DOCUMENT) !== 0) {
    try {
      const mdStr = reader.readString();
      markdownDocument = decodeMarkdownDocument(JSON.parse(mdStr));
    } catch {
      // Ignore malformed optional Markdown document payload
    }
  }

  if ((headerFlags & TBWB_FLAG_Z_ORDER) !== 0) {
    const readZ = (): number | undefined => {
      const raw = reader.readInt32();
      return raw === TBWB_Z_ORDER_NONE ? undefined : raw;
    };
    for (let i = 0; i < strokeCount; i++) {
      const z = readZ();
      if (z !== undefined) strokes[i].zOrder = z;
    }
    for (let i = 0; i < imageCount; i++) {
      const z = readZ();
      if (z !== undefined) placedImages[i].zOrder = z;
    }
    for (let i = 0; i < fillCount; i++) {
      const z = readZ();
      if (z !== undefined) fills[i].zOrder = z;
    }
    for (let i = 0; i < shapeCount; i++) {
      const z = readZ();
      if (z !== undefined) shapes[i].zOrder = z;
    }
    for (let i = 0; i < textLabelCount; i++) {
      const z = readZ();
      if (z !== undefined) textLabels[i].zOrder = z;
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
