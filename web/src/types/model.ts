export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CodableColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Stroke {
  id: string;
  points: Point[];
  color: CodableColor;
  lineWidth: number;
  isEraser: boolean;
  presetIndex: number;
  isCatmullRom: boolean;
  isSharpie: boolean;
  isHighlighter?: boolean;
  zOrder?: number;
  groupId?: string;
}

export interface FillShape {
  id: string;
  contours: Point[][];
  color: CodableColor;
  opacity: number;
  presetIndex: number;
  zOrder?: number;
  groupId?: string;
}

export interface PlacedImage {
  id: string;
  position: Point;
  size: { width: number; height: number };
  /** Base64-encoded image bytes (PNG/JPEG) or data URL payload compatible with Swift .wb */
  imageDataBase64: string;
  /** Radians, clockwise in canvas (y-down) coordinates */
  rotation: number;
  /** Optional 1pt theme-adaptive border (black in light mode, white in dark mode) */
  hasBorder?: boolean;
  /** Optional soft feathered edges blending into the canvas on all sides */
  blurEdges?: boolean;
  /** Optional tiny monospace caption rendered centered below the image */
  caption?: string;
  zOrder?: number;
}

export interface CanvasScene {
  id: string;
  name: string;
  centerX: number;
  centerY: number;
  scale: number;
}

export type ShapeKind = 'rectangle' | 'ellipse' | 'triangle' | 'diamond' | 'line' | 'arrow';

export type ConnectorAnchor = 'top' | 'right' | 'bottom' | 'left' | 'center';

export interface ConnectorBinding {
  shapeId: string;
  anchor: ConnectorAnchor;
}

export type ConnectorStyle = 'straight' | 'curved' | 'elbow';

export type ConnectorArrowhead = 'none' | 'arrow' | 'filledArrow' | 'dot' | 'diamond';

export type StrokeDashStyle = 'solid' | 'dashed' | 'dotted';

export const CONNECTOR_ARROWHEADS: readonly ConnectorArrowhead[] = [
  'none',
  'arrow',
  'filledArrow',
  'dot',
  'diamond',
];

export const STROKE_DASH_STYLES: readonly StrokeDashStyle[] = [
  'solid',
  'dashed',
  'dotted',
];

export interface ConnectorSnapTarget {
  shapeId: string;
  anchor: ConnectorAnchor;
  point: Point;
}

export interface QuickConnectHandle {
  shapeId: string;
  anchor: ConnectorAnchor;
  anchorPoint: Point;
  handlePoint: Point;
}

export interface CanvasShape {
  id: string;
  kind: ShapeKind;
  start: Point;
  end: Point;
  color: CodableColor;
  presetIndex: number;
  lineWidth: number;
  isFilled: boolean;
  /** Radians, clockwise in canvas (y-down) coordinates (for 2D shapes) */
  rotation: number;
  connectorStyle?: ConnectorStyle;
  startBinding?: ConnectorBinding | null;
  endBinding?: ConnectorBinding | null;
  startArrowhead?: ConnectorArrowhead;
  endArrowhead?: ConnectorArrowhead;
  strokeDash?: StrokeDashStyle;
  label?: string;
  zOrder?: number;
  groupId?: string;
}

export interface TextLabel {
  id: string;
  text: string;
  position: Point;
  fontSize: number;
  color: CodableColor;
  presetIndex: number;
  isBold: boolean;
  /** Radians, clockwise in canvas (y-down) coordinates */
  rotation: number;
  zOrder?: number;
}

export type PDFScrollMode = 'continuous' | 'continuousHorizontal' | 'singlePage' | 'twoPage';

export type PDFZoomMode = 'fitWidth' | 'fitHeight' | 'free';

export type PDFPageAppearance = 'original' | 'dim' | 'smartInvert';

export interface PDFPageSize {
  width: number;
  height: number;
}

export interface PDFNormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PDFTextMarkupKind = 'highlight' | 'underline' | 'strikethrough';

export interface PDFTextMarkup {
  id: string;
  pageIndex: number;
  kind: PDFTextMarkupKind;
  rects: PDFNormalizedRect[];
  color: CodableColor;
  quotedText?: string;
  note?: string;
  createdAt: number;
}

export type PDFNoteStyle = 'sticky' | 'callout';

export interface PDFStickyNote {
  id: string;
  pageIndex: number;
  x: number;
  y: number;
  text: string;
  color: CodableColor;
  style: PDFNoteStyle;
  createdAt: number;
}

export interface PDFBookmark {
  id: string;
  pageIndex: number;
  title: string;
  createdAt: number;
}

export interface PDFRedaction {
  id: string;
  pageIndex: number;
  rect: PDFNormalizedRect;
  label?: string;
}

export interface PDFLoupe {
  id: string;
  pageIndex: number;
  centerX: number;
  centerY: number;
  radius: number;
  magnification: number;
}

export type PDFFormFieldKind = 'text' | 'checkbox' | 'radio' | 'choice';

export interface PDFStoredFormField {
  fieldName: string;
  kind: PDFFormFieldKind;
  textValue?: string;
  boolValue?: boolean;
}

export interface PDFDocumentMetadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
}

export type PDFExportFilter = 'none' | 'reduceSize' | 'grayscale' | 'blackAndWhite' | 'sepia';

export interface PDFSecurityOptions {
  userPassword: string;
  ownerPassword: string;
  allowPrinting: boolean;
  allowCopying: boolean;
  allowModifying: boolean;
}

export interface SavedSignature {
  id: string;
  name: string;
  strokes: Point[][];
  aspectRatio: number;
  createdAt: number;
}

export interface PDFSearchMatch {
  id: string;
  pageIndex: number;
  snippet: string;
  rects: PDFNormalizedRect[];
}

export interface PDFExtrasPayload {
  textMarkups: PDFTextMarkup[];
  stickyNotes: PDFStickyNote[];
  bookmarks: PDFBookmark[];
  redactions: PDFRedaction[];
  loupes: PDFLoupe[];
  formFields: PDFStoredFormField[];
  metadata?: PDFDocumentMetadata;
}

export interface PDFCanvasDocument {
  pdfDataBase64: string;
  pageSizes: PDFPageSize[];
  pageGap: number;
  scrollMode: PDFScrollMode;
  appearance: PDFPageAppearance;
  /** @deprecated Kept optional for backward compatibility with older localStorage/IndexedDB entries. */
  isUnimported?: boolean;
  /** @deprecated Kept optional for backward compatibility with older localStorage/IndexedDB entries. */
  linkedFileName?: string;
  textMarkups?: PDFTextMarkup[];
  stickyNotes?: PDFStickyNote[];
  bookmarks?: PDFBookmark[];
  redactions?: PDFRedaction[];
  loupes?: PDFLoupe[];
  formFields?: PDFStoredFormField[];
  metadata?: PDFDocumentMetadata;
}

export interface PDFOutlineItem {
  id: string;
  title: string;
  pageIndex: number | null;
  children: PDFOutlineItem[];
}

export interface PDFJumpLocation {
  pageIndex: number;
  offsetX: number;
  offsetY: number;
  scale: number;
}

export interface PDFReturnPillState {
  direction: 'back' | 'forward';
  targetPageIndex: number;
}

export type MarkdownViewMode = 'read' | 'split' | 'edit';
export type MarkdownFontFamily = 'sans' | 'serif' | 'mono';
export type MarkdownPageWidth = 'narrow' | 'comfortable' | 'wide';

export interface MarkdownBookmark {
  id: string;
  headingId: string;
  title: string;
  line: number;
  createdAt: number;
}

export interface MarkdownDocument {
  source: string;
  fileName?: string;
  viewMode?: MarkdownViewMode;
  fontSize?: number;
  fontFamily?: MarkdownFontFamily;
  pageWidth?: MarkdownPageWidth;
  warmPaper?: boolean;
  bookmarks?: MarkdownBookmark[];
  embeddedAssets?: Record<string, string>;
  linkedFilePath?: string;
}

export interface SaveData {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  scenes: CanvasScene[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  pdfDocument?: PDFCanvasDocument | null;
  markdownDocument?: MarkdownDocument | null;
}

export interface BoardMeta {
  id: string;
  name: string;
  created: number; // epoch ms
  modified: number; // epoch ms
  lastOpened?: number; // epoch ms
  isPinned: boolean;
  isPDF?: boolean;
  pdfPageCount?: number;
  /** Deterministic SHA-256 content fingerprint of the source PDF bytes for deduplication. */
  sourcePDFHash?: string;
  isMarkdown?: boolean;
  markdownWordCount?: number;
  sourceMarkdownHash?: string;
  linkedMarkdownPath?: string;
  /** Deterministic SHA-256 content fingerprint of an imported/promoted .wb file for double-click deduplication. */
  sourceWBHash?: string;
  /** Original disk path of an imported/promoted .wb file (Desktop) for double-click deduplication. */
  linkedWBPath?: string;
  /** @deprecated Kept optional for backward compatibility with older localStorage/IndexedDB entries. */
  isUnimported?: boolean;
  /** @deprecated Kept optional for backward compatibility with older localStorage/IndexedDB entries. */
  linkedPDFName?: string;
}

export interface BoardFolder {
  id: string;
  name: string;
  boardIds: string[];
}

export interface TrashEntry {
  id: string;
  name: string;
  deletedAt: number; // epoch ms
  data?: SaveData;
}

export type Tool = 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'shape' | 'text' | 'eraser' | 'pointer' | 'select';

export function isSelectionTool(tool: Tool): boolean {
  return tool === 'select' || tool === 'pointer';
}

export interface PDFRedactionDraft {
  pageIndex: number;
  startNorm: Point;
  currentNorm: Point;
}

export type RichTextFormatCommand =
  | { kind: 'bold' }
  | { kind: 'italic' }
  | { kind: 'underline' }
  | { kind: 'strikethrough' }
  | { kind: 'code' }
  | { kind: 'superscript' }
  | { kind: 'subscript' }
  | { kind: 'colorPreset'; presetIndex: number };

export interface ActiveRichTextState {
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrikethrough: boolean;
  isCode: boolean;
  isSuperscript: boolean;
  isSubscript: boolean;
}

export type ToolbarDockEdge = 'top' | 'bottom' | 'left' | 'right';

export type CanvasBackground = 'none' | 'grid' | 'dots' | 'ruled';

export type FillOverlapMode = 'replace' | 'blend';

export type EraserMode = 'partial' | 'full';

export type EraseTarget = 'all' | 'pen' | 'sharpie' | 'highlighter' | 'fill';

export type ToolbarItemID =
  | 'pen'
  | 'sharpie'
  | 'highlighter'
  | 'fill'
  | 'shape'
  | 'text'
  | 'eraser'
  | 'pointer'
  | 'select'
  | 'scenes'
  | 'home'
  | 'undo'
  | 'redo'
  | 'clear'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'bringToFront'
  | 'sendToBack'
  | 'importImage'
  | 'center'
  | 'fitContent'
  | 'darkMode'
  | 'warmPaper'
  | 'renameTissue'
  | 'singleTapOptions'
  | 'pencilOnly'
  | 'exportWB'
  | 'exportPNG'
  | 'exportJPEG'
  | 'exportPDF'
  | 'openFile'
  | 'help'
  | 'about';

export const ALL_TOOLBAR_ITEMS: ToolbarItemID[] = [
  'pen',
  'sharpie',
  'highlighter',
  'fill',
  'shape',
  'text',
  'pointer',
  'eraser',
  'scenes',
  'home',
  'undo',
  'redo',
  'clear',
  'cut',
  'copy',
  'paste',
  'bringToFront',
  'sendToBack',
  'importImage',
  'center',
  'fitContent',
  'darkMode',
  'warmPaper',
  'renameTissue',
  'singleTapOptions',
  'pencilOnly',
  'exportWB',
  'exportPNG',
  'exportJPEG',
  'exportPDF',
  'openFile',
  'help',
  'about',
];

export const DEFAULT_PINNED_TOOLBAR_ITEMS: ToolbarItemID[] = [
  'pen',
  'sharpie',
  'highlighter',
  'fill',
  'eraser',
  'pointer',
  'scenes',
];

export type ToolbarItemCategory = 'drawing' | 'edit' | 'canvas' | 'export';

export type ToolbarPresetID = 'minimal' | 'sketching' | 'diagramming' | 'presentation';

export type ToolbarDragAction =
  | { kind: 'none' }
  | { kind: 'dock'; edge: ToolbarDockEdge }
  | { kind: 'tuck'; edge: ToolbarDockEdge };

export const TOOLBAR_PRESETS: Record<ToolbarPresetID, { label: string; items: ToolbarItemID[] }> = {
  minimal: {
    label: 'Minimal',
    items: ['pen', 'highlighter', 'eraser', 'pointer'],
  },
  sketching: {
    label: 'Sketching',
    items: [...DEFAULT_PINNED_TOOLBAR_ITEMS],
  },
  diagramming: {
    label: 'Diagramming',
    items: ['pointer', 'pen', 'shape', 'text', 'fill', 'eraser', 'scenes'],
  },
  presentation: {
    label: 'Presentation',
    items: ['pointer', 'highlighter', 'pen', 'eraser', 'scenes'],
  },
};

export type CanvasTouchPanMode = 'singleFinger' | 'twoFingers';

export const CANVAS_TOUCH_PAN_MODES: readonly CanvasTouchPanMode[] = [
  'singleFinger',
  'twoFingers',
] as const;

export type ThemeMode = 'light' | 'dark' | 'system';
export type ExportThemeMode = 'matchTheme' | 'alwaysLight';

export type TabbedSwipeAction =
  | 'none'
  | 'trash'
  | 'pin'
  | 'rename'
  | 'openWindow'
  | 'moveToFolder'
  | 'exportPDF';

export const TABBED_SWIPE_ACTIONS: readonly TabbedSwipeAction[] = [
  'none',
  'trash',
  'pin',
  'rename',
  'openWindow',
  'moveToFolder',
  'exportPDF',
] as const;

export function isValidTabbedSwipeAction(value: unknown): value is TabbedSwipeAction {
  return (
    typeof value === 'string' &&
    (TABBED_SWIPE_ACTIONS as readonly string[]).includes(value)
  );
}

export interface TabbedSwipeActionMeta {
  value: TabbedSwipeAction;
  settingsLabel: string;
  shortLabel: string;
  tone: 'neutral' | 'danger' | 'amber' | 'blue' | 'indigo' | 'purple' | 'teal';
}

export const TABBED_SWIPE_ACTION_OPTIONS: readonly TabbedSwipeActionMeta[] = [
  { value: 'none', settingsLabel: 'None', shortLabel: 'None', tone: 'neutral' },
  { value: 'trash', settingsLabel: 'Delete (Move to Trash)', shortLabel: 'Delete', tone: 'danger' },
  { value: 'pin', settingsLabel: 'Pin / Unpin', shortLabel: 'Pin', tone: 'amber' },
  { value: 'rename', settingsLabel: 'Rename', shortLabel: 'Rename', tone: 'blue' },
  { value: 'openWindow', settingsLabel: 'Open in New Window', shortLabel: 'Window', tone: 'indigo' },
  { value: 'moveToFolder', settingsLabel: 'Move to Folder', shortLabel: 'Move', tone: 'purple' },
  { value: 'exportPDF', settingsLabel: 'Export PDF', shortLabel: 'PDF', tone: 'teal' },
] as const;

export const CANVAS_BACKGROUND_SIZE_MIN = 16;
export const CANVAS_BACKGROUND_SIZE_MAX = 80;
export const DEFAULT_CANVAS_BACKGROUND_SIZE = 40;

export function clampCanvasBackgroundSize(
  value: unknown,
  fallback = DEFAULT_CANVAS_BACKGROUND_SIZE
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), CANVAS_BACKGROUND_SIZE_MIN), CANVAS_BACKGROUND_SIZE_MAX);
}

export interface AppSettings {
  canvasBackground: CanvasBackground;
  canvasBackgroundSize?: number;
  revealSettingsOnSingleTap: boolean;
  autoHideToolOptionsOnDraw?: boolean;
  pencilOnly: boolean;
  isWarmPaper: boolean;
  toolbarDockEdge: ToolbarDockEdge;
  isDarkMode: boolean;
  themeMode: ThemeMode;
  exportThemeMode: ExportThemeMode;
  showPDFPageShadow?: boolean;
  defaultPDFScrollMode?: PDFScrollMode;
  defaultPDFZoomMode?: PDFZoomMode;
  defaultPDFAppearance?: PDFPageAppearance;
  defaultPDFZoomLocked?: boolean;
  defaultShowPDFSidebar?: boolean;
  defaultMarkdownViewMode?: MarkdownViewMode;
  markdownDoubleClickToEdit?: boolean;
  tabbedSwipeLeftAction?: TabbedSwipeAction;
  tabbedSwipeLeftSecondaryAction?: TabbedSwipeAction;
  tabbedSwipeRightAction?: TabbedSwipeAction;
  tabbedSwipeRightSecondaryAction?: TabbedSwipeAction;
  touchPanMode?: CanvasTouchPanMode;
  showToolPointerShadow?: boolean;
  showZoomIndicator?: boolean;
  enableShapeDetection?: boolean;
  strokeSmoothing?: number;
  enableDiagnosticLogs?: boolean;
}

export const DEFAULT_STROKE_SMOOTHING = 0.5;
export const STROKE_SMOOTHING_MIN = 0;
export const STROKE_SMOOTHING_MAX = 1;

export function clampStrokeSmoothing(
  value: unknown,
  fallback: number = DEFAULT_STROKE_SMOOTHING
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(value, STROKE_SMOOTHING_MIN), STROKE_SMOOTHING_MAX);
}

export function describeStrokeSmoothing(value: number): string {
  const pct = Math.round(clampStrokeSmoothing(value) * 100);
  if (pct === 0) return 'Light';
  if (pct <= 35) return 'Natural';
  if (pct <= 65) return 'Smooth';
  if (pct <= 85) return 'Silky';
  return 'Ultra';
}

export interface PenSettings {
  lightColor: CodableColor;
  darkColor: CodableColor;
  thickness: number;
  widthOptions: number[];
  lightPresets: CodableColor[];
  darkPresets: CodableColor[];
}

export interface HighlighterSettings {
  lightColor: CodableColor;
  darkColor: CodableColor;
  thickness: number;
  widthOptions: number[];
  opacity: number;
  opacityOptions: number[];
  lightPresets: CodableColor[];
  darkPresets: CodableColor[];
}

export const DEFAULT_HIGHLIGHTER_OPACITY = 0.38;

export const DEFAULT_HIGHLIGHTER_LIGHT_PRESETS: CodableColor[] = [
  { r: 1.0, g: 0.92, b: 0.18, a: 1 },  // Yellow
  { r: 0.46, g: 0.94, b: 0.4, a: 1 },  // Lime Green
  { r: 0.36, g: 0.84, b: 1.0, a: 1 },  // Sky Blue
  { r: 1.0, g: 0.52, b: 0.78, a: 1 },  // Pink
  { r: 1.0, g: 0.68, b: 0.26, a: 1 },  // Orange
  { r: 0.78, g: 0.56, b: 1.0, a: 1 },  // Lavender
  { r: 1.0, g: 0.45, b: 0.42, a: 1 },  // Coral Red
  { r: 0.35, g: 0.92, b: 0.78, a: 1 }, // Mint
  { r: 0.95, g: 0.84, b: 0.35, a: 1 }, // Custom slot 9
];

export const DEFAULT_HIGHLIGHTER_DARK_PRESETS: CodableColor[] = [
  { r: 1.0, g: 0.92, b: 0.25, a: 1 },
  { r: 0.42, g: 0.95, b: 0.46, a: 1 },
  { r: 0.38, g: 0.85, b: 1.0, a: 1 },
  { r: 1.0, g: 0.52, b: 0.8, a: 1 },
  { r: 1.0, g: 0.7, b: 0.3, a: 1 },
  { r: 0.8, g: 0.58, b: 1.0, a: 1 },
  { r: 1.0, g: 0.48, b: 0.46, a: 1 },
  { r: 0.38, g: 0.94, b: 0.82, a: 1 },
  { r: 0.96, g: 0.86, b: 0.4, a: 1 },
];

export function strokeHighlighterOpacity(stroke: Stroke): number {
  const a = stroke.color?.a;
  if (typeof a === 'number' && Number.isFinite(a) && a >= 0.1 && a < 0.95) {
    return a;
  }
  return DEFAULT_HIGHLIGHTER_OPACITY;
}

export interface FillSettings {
  lightColor: CodableColor;
  darkColor: CodableColor;
  opacity: number;
  opacityOptions: number[];
  gapTolerance: number;
  overlapMode: FillOverlapMode;
  autoCloseDrawnShape: boolean;
  drawOutline: boolean;
  lightPresets: CodableColor[];
  darkPresets: CodableColor[];
}

export interface EraserSettings {
  mode: EraserMode;
  size: number;
  eraseTarget: EraseTarget;
}

export interface ShapeSettings {
  kind: ShapeKind;
  lightColor: CodableColor;
  darkColor: CodableColor;
  lineWidth: number;
  widthOptions: number[];
  isFilled: boolean;
  connectorStyle: ConnectorStyle;
  startArrowhead: ConnectorArrowhead;
  endArrowhead: ConnectorArrowhead;
  strokeDash: StrokeDashStyle;
  lightPresets: CodableColor[];
  darkPresets: CodableColor[];
}

export interface TextSettings {
  lightColor: CodableColor;
  darkColor: CodableColor;
  fontSize: number;
  sizeOptions: number[];
  isBold: boolean;
  lightPresets: CodableColor[];
  darkPresets: CodableColor[];
}

/** Index of the 9th (custom / eyedropper) color preset slot (keyboard shortcut 9). */
export const CUSTOM_COLOR_PRESET_INDEX = 8;

export const DEFAULT_LIGHT_PRESETS: CodableColor[] = [
  { r: 0.05, g: 0.05, b: 0.05, a: 1 },
  { r: 1.0, g: 0.1491, b: 0.0, a: 1 },
  { r: 1.0, g: 0.45, b: 0.0, a: 1 },
  { r: 1.0, g: 0.8, b: 0.0, a: 1 },
  { r: 0.1907, g: 0.9801, b: 0.4746, a: 1 },
  { r: 0.2547, g: 0.5019, b: 1.0, a: 1 },
  { r: 0.6716, g: 0.3365, b: 1.0, a: 1 },
  { r: 0.8439, g: 0.4791, b: 0.0, a: 1 },
  { r: 0.0, g: 0.65, b: 0.72, a: 1 },
];

export const DEFAULT_PEN_LIGHT_PRESETS: CodableColor[] = [
  { r: 0.05, g: 0.05, b: 0.05, a: 1 },
  { r: 1.0, g: 0.1491, b: 0.0, a: 1 },
  { r: 1.0, g: 0.4863, b: 0.0, a: 1 },
  { r: 1.0, g: 0.8, b: 0.0, a: 1 },
  { r: 0.1907, g: 0.9801, b: 0.4746, a: 1 },
  { r: 0.2547, g: 0.5019, b: 1.0, a: 1 },
  { r: 0.6716, g: 0.3365, b: 1.0, a: 1 },
  { r: 0.8439, g: 0.4791, b: 0.0, a: 1 },
  { r: 0.0, g: 0.65, b: 0.72, a: 1 },
];

export const DEFAULT_TEXT_LIGHT_PRESETS: CodableColor[] = [
  { r: 0.05, g: 0.05, b: 0.05, a: 1 },
  { r: 0.95, g: 0.0, b: 0.1, a: 1 },
  { r: 1.0, g: 0.45, b: 0.0, a: 1 },
  { r: 1.0, g: 0.8, b: 0.0, a: 1 },
  { r: 0.0, g: 0.7, b: 0.15, a: 1 },
  { r: 0.0, g: 0.35, b: 1.0, a: 1 },
  { r: 0.55, g: 0.15, b: 1.0, a: 1 },
  { r: 0.6, g: 0.35, b: 0.1, a: 1 },
  { r: 0.0, g: 0.65, b: 0.72, a: 1 },
];

export const DEFAULT_DARK_PRESETS: CodableColor[] = [
  { r: 1.0, g: 1.0, b: 1.0, a: 1 },
  { r: 1.0, g: 0.3, b: 0.3, a: 1 },
  { r: 1.0, g: 0.6, b: 0.15, a: 1 },
  { r: 1.0, g: 0.9, b: 0.25, a: 1 },
  { r: 0.3, g: 1.0, b: 0.45, a: 1 },
  { r: 0.3, g: 0.6, b: 1.0, a: 1 },
  { r: 0.7, g: 0.4, b: 1.0, a: 1 },
  { r: 1.0, g: 0.4, b: 0.7, a: 1 },
  { r: 0.25, g: 0.85, b: 0.92, a: 1 },
];

export function colorToCss(c: CodableColor, opacityMultiplier = 1): string {
  const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255);
  const a = Math.max(0, Math.min(1, c.a * opacityMultiplier));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export function colorToHex(c: CodableColor): string {
  const hex = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
}

export function hexToColor(hex: string, alpha = 1): CodableColor {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 6) {
    return {
      r: parseInt(clean.slice(0, 2), 16) / 255,
      g: parseInt(clean.slice(2, 4), 16) / 255,
      b: parseInt(clean.slice(4, 6), 16) / 255,
      a: alpha,
    };
  }
  return { r: 0, g: 0, b: 0, a: alpha };
}

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().toUpperCase();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
    .replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    })
    .toUpperCase();
}

export function defaultPenSettings(): PenSettings {
  return {
    lightColor: { r: 0, g: 0, b: 0, a: 1 },
    darkColor: { ...DEFAULT_DARK_PRESETS[0] },
    thickness: 2,
    widthOptions: [2, 2.5, 3, 3.5, 4],
    lightPresets: DEFAULT_PEN_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultSharpieSettings(): PenSettings {
  return {
    lightColor: { r: 0, g: 0, b: 0, a: 1 },
    darkColor: { ...DEFAULT_DARK_PRESETS[0] },
    thickness: 2,
    widthOptions: [2, 2.5, 3, 3.5, 4],
    lightPresets: DEFAULT_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultHighlighterSettings(): HighlighterSettings {
  return {
    lightColor: { ...DEFAULT_HIGHLIGHTER_LIGHT_PRESETS[0] },
    darkColor: { ...DEFAULT_HIGHLIGHTER_DARK_PRESETS[0] },
    thickness: 18,
    widthOptions: [10, 14, 18, 26, 36],
    opacity: DEFAULT_HIGHLIGHTER_OPACITY,
    opacityOptions: [0.25, 0.38, 0.52],
    lightPresets: DEFAULT_HIGHLIGHTER_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_HIGHLIGHTER_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultFillSettings(): FillSettings {
  return {
    lightColor: { ...DEFAULT_LIGHT_PRESETS[5] },
    darkColor: { ...DEFAULT_DARK_PRESETS[5] },
    opacity: 0.25,
    opacityOptions: [0.25, 0.5, 0.75, 1.0],
    gapTolerance: 2.5,
    overlapMode: 'replace',
    autoCloseDrawnShape: true,
    drawOutline: true,
    lightPresets: DEFAULT_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultEraserSettings(): EraserSettings {
  return {
    mode: 'full',
    size: 10,
    eraseTarget: 'all',
  };
}

export function defaultShapeSettings(): ShapeSettings {
  return {
    kind: 'rectangle',
    lightColor: { r: 0, g: 0, b: 0, a: 1 },
    darkColor: { ...DEFAULT_DARK_PRESETS[0] },
    lineWidth: 2.5,
    widthOptions: [2, 2.5, 3, 3.5, 4],
    isFilled: false,
    connectorStyle: 'straight',
    startArrowhead: 'none',
    endArrowhead: 'arrow',
    strokeDash: 'solid',
    lightPresets: DEFAULT_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultTextSettings(): TextSettings {
  return {
    lightColor: { r: 0, g: 0, b: 0, a: 1 },
    darkColor: { ...DEFAULT_DARK_PRESETS[0] },
    fontSize: 16,
    sizeOptions: [16, 22, 30, 42],
    isBold: false,
    lightPresets: DEFAULT_TEXT_LIGHT_PRESETS.map((c) => ({ ...c })),
    darkPresets: DEFAULT_DARK_PRESETS.map((c) => ({ ...c })),
  };
}

export function defaultAppSettings(): AppSettings {
  return {
    canvasBackground: 'grid',
    canvasBackgroundSize: DEFAULT_CANVAS_BACKGROUND_SIZE,
    revealSettingsOnSingleTap: false,
    autoHideToolOptionsOnDraw: true,
    pencilOnly: false,
    isWarmPaper: false,
    toolbarDockEdge: 'top',
    isDarkMode: false,
    themeMode: 'light',
    exportThemeMode: 'matchTheme',
    showPDFPageShadow: true,
    defaultPDFScrollMode: 'continuous',
    defaultPDFZoomMode: 'fitWidth',
    defaultPDFAppearance: 'original',
    defaultPDFZoomLocked: false,
    defaultShowPDFSidebar: false,
    defaultMarkdownViewMode: 'read',
    markdownDoubleClickToEdit: true,
    tabbedSwipeLeftAction: 'trash',
    tabbedSwipeLeftSecondaryAction: 'none',
    tabbedSwipeRightAction: 'pin',
    tabbedSwipeRightSecondaryAction: 'none',
    touchPanMode: 'singleFinger',
    showToolPointerShadow: false,
    showZoomIndicator: true,
    enableShapeDetection: true,
    strokeSmoothing: DEFAULT_STROKE_SMOOTHING,
    enableDiagnosticLogs: false,
  };
}

export const DEFAULT_APP_SETTINGS: AppSettings = defaultAppSettings();
