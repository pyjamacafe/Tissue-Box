import { useCallback, useRef, useSyncExternalStore } from 'react';
import { diagnosticsLogger } from '../utils/diagnosticsLogger';
import type {
  ActiveRichTextState,
  AppSettings,
  CanvasBackground,
  CanvasScene,
  CanvasShape,
  CodableColor,
  ConnectorAnchor,
  ConnectorArrowhead,
  ConnectorSnapTarget,
  ConnectorStyle,
  EraserMode,
  EraserSettings,
  EraseTarget,
  FillOverlapMode,
  FillSettings,
  FillShape,
  HighlighterSettings,
  MarkdownBookmark,
  MarkdownDocument,
  PDFBookmark,
  PDFCanvasDocument,
  PDFDocumentMetadata,
  PDFJumpLocation,
  PDFLoupe,
  PDFNormalizedRect,
  PDFNoteStyle,
  PDFPageAppearance,
  PDFRedaction,
  PDFRedactionDraft,
  PDFReturnPillState,
  PDFScrollMode,
  PDFSearchMatch,
  PDFStickyNote,
  PDFStoredFormField,
  PDFTextMarkup,
  PDFTextMarkupKind,
  PDFZoomMode,
  PenSettings,
  PlacedImage,
  Point,
  QuickConnectHandle,
  Rect,
  RichTextFormatCommand,
  SaveData,
  SavedSignature,
  ShapeKind,
  ShapeSettings,
  Stroke,
  StrokeDashStyle,
  TextLabel,
  TextSettings,
  ThemeMode,
  Tool,
  ToolbarDockEdge,
  ToolbarItemID,
  ToolbarPresetID,
} from '../types/model';
import {
  ALL_TOOLBAR_ITEMS,
  clampCanvasBackgroundSize,
  clampStrokeSmoothing,
  CONNECTOR_ARROWHEADS,
  DEFAULT_CANVAS_BACKGROUND_SIZE,
  DEFAULT_STROKE_SMOOTHING,
  DEFAULT_PINNED_TOOLBAR_ITEMS,
  STROKE_DASH_STYLES,
  TOOLBAR_PRESETS,
  defaultAppSettings,
  defaultEraserSettings,
  isValidTabbedSwipeAction,
  defaultFillSettings,
  defaultHighlighterSettings,
  defaultPenSettings,
  defaultSharpieSettings,
  defaultShapeSettings,
  defaultTextSettings,
  generateId,
  isSelectionTool,
  strokeHighlighterOpacity,
} from '../types/model';
import { compareZOrderRank, effectiveZOrderRank, type ZOrderRank } from '../engine/renderer';
import {
  boundingBox,
  CONNECTOR_EDGE_ANCHORS,
  constrainShapeEnd,
  distanceSquared,
  effectiveEndArrowhead,
  effectiveStartArrowhead,
  eraseFills,
  eraseStrokes,
  fillBoundingBox,
  fillContainsPoint,
  imageCenter,
  imageContainsPoint,
  imageRotatedBoundingBox,
  imageRotatedCorners,
  isLineLikeShape,
  normalizeAngle,
  paddedBoundingPolygon,
  pointInPolygon,
  pointSegmentDistanceSquared,
  recognizeShape,
  rectsIntersect,
  resizedFreeRect,
  resizedRect,
  rotatePoint,
  shapeAnchorPoint,
  shapeCenter,
  shapeContainsInteriorPoint,
  shapeContainsPoint,
  shapeOutlineContainsPoint,
  shapeQuickConnectHandles,
  shapeRect,
  shapeRotatedBoundingBox,
  shapeRotatedCorners,
  snapRotationAngle,
  smoothStrokePoints,
  SpatialHashGrid,
  strokeBounds,
  textLabelCenter,
  textLabelContainsPoint,
  textLabelRotatedBoundingBox,
  textLabelRotatedCorners,
  textLabelSize,
} from '../engine/geometry';
import { computeFillContours, subtractFillContours } from '../engine/floodFill';
import {
  clampPDFPageIndex,
  pdfOwningPageIndex,
  pdfPageIndexAtPoint,
  pdfPageRect,
  pdfPageTranslationDeltas,
} from '../engine/pdfLayout';
import { applyColorTag, toggleMarkdownWrap } from '../engine/markdown';
import { CanvasHistory, type CanvasSnapshot } from '../engine/history';
import { stripDataUrlPrefix } from '../engine/wbCodec';
import { signatureToCanvasStrokes } from '../engine/signatureStore';
import type { PDFPageEditResult } from '../engine/pdfPageEditor';

const SETTINGS_KEY = 'tissuebox.settings.v1';
const TOOLBAR_KEY = 'tissuebox.toolbar.v1';
const MIN_POINT_DIST_SQ = 1.25 * 1.25;

export interface RotationHandleGeometry {
  pivot: Point;
  stemStart: Point;
  handleCenter: Point;
  displayAngleRadians: number;
}

export type LiveSelectionTransform =
  | {
      kind: 'move';
      dx: number;
      dy: number;
      boundConnectorIds: ReadonlySet<string>;
    }
  | {
      kind: 'rotate';
      pivot: Point;
      deltaAngle: number;
      snappedTotalAngle: number;
      isSnapped: boolean;
      boundConnectorIds: ReadonlySet<string>;
    };

export const TISSUE_BOX_CLIPBOARD_PREFIX = '__TISSUE_BOX_CLIPBOARD_V1__:';

export interface ClipboardPayload {
  strokes: Stroke[];
  fills: FillShape[];
  placedImages: PlacedImage[];
  shapes: CanvasShape[];
  textLabels: TextLabel[];
  boundary: Point[];
}

export function serializeClipboardPayload(clip: ClipboardPayload): string {
  return `${TISSUE_BOX_CLIPBOARD_PREFIX}${JSON.stringify(clip)}`;
}

export function parseClipboardPayload(raw: string): ClipboardPayload | null {
  if (!raw || !raw.startsWith(TISSUE_BOX_CLIPBOARD_PREFIX)) return null;
  try {
    const parsed = JSON.parse(raw.slice(TISSUE_BOX_CLIPBOARD_PREFIX.length)) as Partial<ClipboardPayload>;
    if (!parsed || typeof parsed !== 'object') return null;
    const strokes = Array.isArray(parsed.strokes) ? parsed.strokes : [];
    const fills = Array.isArray(parsed.fills) ? parsed.fills : [];
    const placedImages = Array.isArray(parsed.placedImages) ? parsed.placedImages : [];
    const shapes = Array.isArray(parsed.shapes) ? parsed.shapes : [];
    const textLabels = Array.isArray(parsed.textLabels) ? parsed.textLabels : [];
    const boundary = Array.isArray(parsed.boundary) ? parsed.boundary : [];
    if (
      strokes.length === 0 &&
      fills.length === 0 &&
      placedImages.length === 0 &&
      shapes.length === 0 &&
      textLabels.length === 0
    ) {
      return null;
    }
    return { strokes, fills, placedImages, shapes, textLabels, boundary };
  } catch {
    return null;
  }
}

export interface DrawingState {
  strokes: Stroke[];
  fills: FillShape[];
  placedImages: PlacedImage[];
  shapes: CanvasShape[];
  textLabels: TextLabel[];
  scenes: CanvasScene[];
  activeSceneId: string | null;
  pendingSceneNavigation: (CanvasScene & { immediate?: boolean }) | null;
  needsRecenter: boolean;
  needsFitToContent: boolean;
  needsResetZoom: boolean;

  pdfDocument: PDFCanvasDocument | null;
  markdownDocument: MarkdownDocument | null;
  currentPDFPageIndex: number;
  activeDrawingPDFPageIndex: number | null;
  pendingPDFPageJump: {
    pageIndex: number;
    fit: boolean;
    nonce: number;
    restoreViewport?: { offsetX: number; offsetY: number; scale: number };
    restoreCenter?: {
      centerX: number;
      centerY: number;
      scale: number;
      scrollMode?: PDFScrollMode;
      zoomMode?: PDFZoomMode;
    };
  } | null;
  pendingPDFZoomStep: { factor: number; nonce: number } | null;
  pdfZoomMode: PDFZoomMode;
  pendingPDFZoomModeApply: { mode: PDFZoomMode; nonce: number } | null;
  pendingViewportPan: { dx: number; dy: number; nonce: number } | null;
  pdfBackStack: PDFJumpLocation[];
  pdfForwardStack: PDFJumpLocation[];
  pdfReturnPill: PDFReturnPillState | null;
  showPDFJumpHistoryPill: boolean;
  isPDFZoomLocked: boolean;
  isPDFAnnotationMode: boolean;
  pdfSearchMatches: PDFSearchMatch[];
  pdfActiveSearchMatchIndex: number;
  activePDFOverlayTool: 'none' | 'stickyNote' | 'redaction' | 'loupe';
  activePDFStickyNoteId: string | null;
  activePDFRedactionDrag: PDFRedactionDraft | null;
  selectionMarqueeRect: Rect | null;
  selectedPDFRedactionId: string | null;
  selectedPDFLoupeId: string | null;
  pendingRichTextCommand: { id: number; command: RichTextFormatCommand } | null;
  activeRichTextState: ActiveRichTextState;

  currentStroke: Stroke | null;
  currentShape: CanvasShape | null;
  activeSnapTarget: ConnectorSnapTarget | null;
  isQuickConnecting: boolean;
  currentTool: Tool;
  previousTool: Tool;
  lastSelectionTool: 'pointer' | 'select';

  isEditingText: boolean;
  editingTextId: string | null;
  editingTextPosition: Point;
  editingTextDraft: string;
  editingTextFontSize: number;
  editingTextIsBold: boolean;
  editingTextPresetIndex: number;
  editingTextColor: CodableColor;
  editingTextRotation: number;
  editingTextSelection: { start: number; end: number };
  editingTextSelectionRevision: number;
  editingShapeLabelId: string | null;

  selectionLasso: Point[];
  fillDrawPoints: Point[];
  selectionBoundary: Point[];
  selectedStrokeIds: string[];
  selectedImageIds: string[];
  selectedFillIds: string[];
  selectedShapeIds: string[];
  selectedTextIds: string[];
  isMovingSelection: boolean;
  isActivelyTransformingSelection: boolean;
  isRotating: boolean;
  selectionRotationAngle: number;
  isRotationSnapped: boolean;
  showQuickMenu: boolean;
  quickMenuLocation: Point;

  penPresetIndex: number;
  sharpiePresetIndex: number;
  highlighterPresetIndex: number;
  fillPresetIndex: number;
  shapePresetIndex: number;
  textPresetIndex: number;
  penSettings: PenSettings;
  sharpieSettings: PenSettings;
  highlighterSettings: HighlighterSettings;
  fillSettings: FillSettings;
  shapeSettings: ShapeSettings;
  textSettings: TextSettings;
  eraserSettings: EraserSettings;
  appSettings: AppSettings;
  pinnedToolbarItems: ToolbarItemID[];

  canUndo: boolean;
  canRedo: boolean;
  hasClipboardContent: boolean;
  committedRevision: number;
  isToolbarVisible: boolean;
  isToolbarTucked: boolean;
  sessionStylusMode: boolean;
  lastErrorMessage: string | null;
  zoomDisplayScale: number;
  zoomHUDTriggerCount: number;
  currentViewportCenter: Point;
  currentViewportScale: number;
  showWelcomeWalkthrough: boolean;
  welcomeWalkthroughStep: number;
  showCanvasWalkthrough: boolean;
  canvasWalkthroughStep: number;
}

export class DrawingStore {
  private listeners = new Set<() => void>();
  private liveListeners = new Set<() => void>();
  private history = new CanvasHistory(100);
  readonly spatialGrid = new SpatialHashGrid(256);
  private state: DrawingState;
  private onAutoSaveHook: ((data: SaveData) => void) | null = null;
  private onContentModifiedHook: (() => void) | null = null;
  private autoSaveTimer: number | null = null;

  // Non-reactive interaction tracking
  isMoving = false;
  isResizing = false;
  resizeCorner = 0;
  resizeImageId: string | null = null;
  resizeShapeId: string | null = null;
  resizeStartRect: Rect = { x: 0, y: 0, width: 0, height: 0 };
  lastMovePoint: Point = { x: 0, y: 0 };
  lastCanvasTapLocation: Point = { x: 0, y: 0 };
  pendingDeselectPoint: Point | null = null;
  needsDefaultSceneCapture = false;
  private moveSnapshotTaken = false;
  private liveMoveDelta = { dx: 0, dy: 0 };
  private liveRotateDelta = 0;
  private liveBoundConnectorIds = new Set<string>();
  private rotHandleCache: {
    selectedStrokeIds: string[];
    selectedFillIds: string[];
    selectedImageIds: string[];
    selectedShapeIds: string[];
    selectedTextIds: string[];
    strokes: Stroke[];
    fills: FillShape[];
    placedImages: PlacedImage[];
    shapes: CanvasShape[];
    textLabels: TextLabel[];
    selectionBoundary: Point[];
    selectionRotationAngle: number;
    selectionRotationPivot: Point | null;
    result: { pivot: Point; up: Point; maxExtent: number; displayAngleRadians: number } | null;
  } | null = null;

  private selectionRotationPivot: Point | null = null;
  private rotatePivot: Point = { x: 0, y: 0 };
  private rotateStartPointerAngle = 0;
  private rotateInitialSelectionAngle = 0;
  private rotateSnapshotTaken = false;
  private internalClipboard: ClipboardPayload | null = null;
  private preferInternalClipboard = false;

  constructor(loadPersisted = true) {
    this.state = {
      strokes: [],
      fills: [],
      placedImages: [],
      shapes: [],
      textLabels: [],
      scenes: [],
      activeSceneId: null,
      pendingSceneNavigation: null,
      needsRecenter: false,
      needsFitToContent: false,
      needsResetZoom: false,
      pdfDocument: null,
      markdownDocument: null,
      currentPDFPageIndex: 0,
      activeDrawingPDFPageIndex: null,
      pendingPDFPageJump: null,
      pendingPDFZoomStep: null,
      pdfZoomMode: 'fitWidth',
      pendingPDFZoomModeApply: null,
      pendingViewportPan: null,
      pdfBackStack: [],
      pdfForwardStack: [],
      pdfReturnPill: null,
      showPDFJumpHistoryPill: false,
      isPDFZoomLocked: false,
      isPDFAnnotationMode: false,
      pdfSearchMatches: [],
      pdfActiveSearchMatchIndex: 0,
      activePDFOverlayTool: 'none',
      activePDFStickyNoteId: null,
      activePDFRedactionDrag: null,
      selectionMarqueeRect: null,
      selectedPDFRedactionId: null,
      selectedPDFLoupeId: null,
      pendingRichTextCommand: null,
      activeRichTextState: {
        isBold: false,
        isItalic: false,
        isUnderline: false,
        isStrikethrough: false,
        isCode: false,
        isSuperscript: false,
        isSubscript: false,
      },
      currentStroke: null,
      currentShape: null,
      activeSnapTarget: null,
      isQuickConnecting: false,
      currentTool: 'pen',
      previousTool: 'pen',
      lastSelectionTool: 'pointer',
      isEditingText: false,
      editingTextId: null,
      editingTextPosition: { x: 0, y: 0 },
      editingTextDraft: '',
      editingTextFontSize: 16,
      editingTextIsBold: false,
      editingTextPresetIndex: 0,
      editingTextColor: { r: 0.05, g: 0.05, b: 0.05, a: 1 },
      editingTextRotation: 0,
      editingTextSelection: { start: 0, end: 0 },
      editingTextSelectionRevision: 0,
      editingShapeLabelId: null,
      selectionLasso: [],
      fillDrawPoints: [],
      selectionBoundary: [],
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      isMovingSelection: false,
      isActivelyTransformingSelection: false,
      isRotating: false,
      selectionRotationAngle: 0,
      isRotationSnapped: false,
      showQuickMenu: false,
      quickMenuLocation: { x: 0, y: 0 },
      penPresetIndex: 0,
      sharpiePresetIndex: 0,
      highlighterPresetIndex: 0,
      fillPresetIndex: 5,
      shapePresetIndex: 0,
      textPresetIndex: 0,
      penSettings: defaultPenSettings(),
      sharpieSettings: defaultSharpieSettings(),
      highlighterSettings: defaultHighlighterSettings(),
      fillSettings: defaultFillSettings(),
      shapeSettings: defaultShapeSettings(),
      textSettings: defaultTextSettings(),
      eraserSettings: defaultEraserSettings(),
      appSettings: defaultAppSettings(),
      pinnedToolbarItems: [...DEFAULT_PINNED_TOOLBAR_ITEMS],
      canUndo: false,
      canRedo: false,
      hasClipboardContent: false,
      committedRevision: 0,
      isToolbarVisible: true,
      isToolbarTucked: false,
      sessionStylusMode: false,
      lastErrorMessage: null,
      zoomDisplayScale: 1,
      zoomHUDTriggerCount: 0,
      currentViewportCenter: { x: 0, y: 0 },
      currentViewportScale: 1,
      showWelcomeWalkthrough: false,
      welcomeWalkthroughStep: 0,
      showCanvasWalkthrough: false,
      canvasWalkthroughStep: 0,
    };
    this.initSystemThemeListener();
    if (loadPersisted) {
      this.loadPersistedSettings();
    }
  }

  private systemIsDark = false;

  private detectSystemDark(): boolean {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  }

  private resolveDarkMode(mode: ThemeMode): boolean {
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    return this.systemIsDark;
  }

  private initSystemThemeListener(): void {
    this.systemIsDark = this.detectSystemDark();
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      this.systemIsDark = e.matches;
      if (this.state.appSettings.themeMode === 'system') {
        this.emit(
          {
            appSettings: {
              ...this.state.appSettings,
              isDarkMode: e.matches,
            },
          },
          true
        );
      }
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
    }
  }

  setAutoSaveHook(hook: ((data: SaveData) => void) | null): void {
    this.onAutoSaveHook = hook;
  }

  setContentModifiedHook(hook: (() => void) | null): void {
    this.onContentModifiedHook = hook;
  }

  private scheduleAutoSave(isContentModification = true): void {
    if (isContentModification && this.onContentModifiedHook) {
      this.onContentModifiedHook();
    }
    if (!this.onAutoSaveHook) return;
    if (typeof window === 'undefined') {
      this.onAutoSaveHook(this.exportSaveData());
      return;
    }
    if (this.autoSaveTimer !== null) {
      window.clearTimeout(this.autoSaveTimer);
    }
    this.autoSaveTimer = window.setTimeout(() => {
      this.autoSaveTimer = null;
      this.onAutoSaveHook?.(this.exportSaveData());
    }, 350);
  }

  hasPendingAutoSave(): boolean {
    return this.autoSaveTimer !== null;
  }

  flushAutoSave(): void {
    if (this.state.isEditingText) this.commitTextEditing();
    if (this.autoSaveTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    this.onAutoSaveHook?.(this.exportSaveData());
  }

  exportSaveData(): SaveData {
    return {
      strokes: this.state.strokes,
      placedImages: this.state.placedImages,
      fills: this.state.fills,
      scenes: this.state.scenes,
      shapes: this.state.shapes,
      textLabels: this.state.textLabels,
      ...(this.state.pdfDocument ? { pdfDocument: this.state.pdfDocument } : {}),
      ...(this.state.markdownDocument ? { markdownDocument: this.state.markdownDocument } : {}),
    };
  }

  loadSaveData(data: SaveData, options?: { preserveMarkdownViewMode?: boolean }): void {
    this.history.clear();
    this.spatialGrid.rebuild(data.strokes);
    this.resetSelectionRotationTracking();
    this.pendingDeselectPoint = null;
    this.needsDefaultSceneCapture = false;
    const pdfDoc = data.pdfDocument ?? null;
    const rawMdDoc = data.markdownDocument ?? null;
    const defaultMdViewMode = this.state.appSettings.defaultMarkdownViewMode ?? 'read';
    const preservedMdViewMode =
      options?.preserveMarkdownViewMode ? this.state.markdownDocument?.viewMode : undefined;
    const mdDoc = rawMdDoc
      ? {
          ...rawMdDoc,
          viewMode: preservedMdViewMode ?? defaultMdViewMode,
        }
      : null;
    const defaultZoomMode = this.state.appSettings.defaultPDFZoomMode ?? 'fitWidth';
    const defaultZoomLocked = Boolean(this.state.appSettings.defaultPDFZoomLocked);
    this.emit(
      {
        strokes: data.strokes,
        fills: data.fills,
        placedImages: data.placedImages,
        shapes: data.shapes ?? [],
        textLabels: data.textLabels ?? [],
        scenes: data.scenes,
        activeSceneId: data.scenes[0]?.id ?? null,
        pdfDocument: pdfDoc,
        markdownDocument: mdDoc,
        currentPDFPageIndex: 0,
        activeDrawingPDFPageIndex: null,
        pendingPDFPageJump: pdfDoc
          ? { pageIndex: 0, fit: true, nonce: Date.now() }
          : null,
        pdfZoomMode: defaultZoomMode,
        pdfBackStack: [],
        pdfForwardStack: [],
        pdfReturnPill: null,
        showPDFJumpHistoryPill: false,
        isPDFZoomLocked: pdfDoc ? defaultZoomLocked : false,
        isPDFAnnotationMode: false,
        currentStroke: null,
        currentShape: null,
        isEditingText: false,
        editingTextId: null,
        editingTextDraft: '',
        editingShapeLabelId: null,
        selectionLasso: [],
        fillDrawPoints: [],
        selectionBoundary: [],
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        showQuickMenu: false,
        canUndo: false,
        canRedo: false,
      },
      true
    );
  }

  // MARK: - Markdown Document Controls

  setMarkdownDocument(doc: MarkdownDocument | null): void {
    this.emit({ markdownDocument: doc }, true);
    this.scheduleAutoSave(false);
  }

  updateMarkdownSource(source: string, options?: { isExternalReload?: boolean }): void {
    const doc = this.state.markdownDocument;
    if (!doc || doc.source === source) return;
    this.emit({ markdownDocument: { ...doc, source } }, true);
    this.scheduleAutoSave(!options?.isExternalReload);
  }

  updateMarkdownSettings(
    patch: Partial<
      Pick<
        MarkdownDocument,
        | 'fileName'
        | 'viewMode'
        | 'fontSize'
        | 'fontFamily'
        | 'pageWidth'
        | 'warmPaper'
        | 'embeddedAssets'
        | 'linkedFilePath'
      >
    >
  ): void {
    const doc = this.state.markdownDocument;
    if (!doc) return;
    const nextDoc: MarkdownDocument = { ...doc, ...patch };
    if (patch.fontSize !== undefined) {
      nextDoc.fontSize = Math.max(12, Math.min(26, Math.round(patch.fontSize)));
    }
    this.emit({ markdownDocument: nextDoc }, true);
    const isContentChange =
      patch.embeddedAssets !== undefined ||
      patch.fileName !== undefined ||
      patch.linkedFilePath !== undefined;
    this.scheduleAutoSave(isContentChange);
  }

  toggleMarkdownBookmark(heading: { headingId: string; title: string; line: number }): void {
    const doc = this.state.markdownDocument;
    if (!doc) return;
    const existing = doc.bookmarks ?? [];
    const found = existing.find((b) => b.headingId === heading.headingId);
    const nextBookmarks: MarkdownBookmark[] = found
      ? existing.filter((b) => b.headingId !== heading.headingId)
      : [
          ...existing,
          {
            id: generateId(),
            headingId: heading.headingId,
            title: heading.title,
            line: heading.line,
            createdAt: Date.now(),
          },
        ];
    this.emit({ markdownDocument: { ...doc, bookmarks: nextBookmarks } }, true);
    this.scheduleAutoSave();
  }

  deleteMarkdownBookmark(bookmarkId: string): void {
    const doc = this.state.markdownDocument;
    if (!doc || !doc.bookmarks) return;
    const nextBookmarks = doc.bookmarks.filter((b) => b.id !== bookmarkId);
    this.emit({ markdownDocument: { ...doc, bookmarks: nextBookmarks } }, true);
    this.scheduleAutoSave();
  }

  // MARK: - PDF Document Canvas Controls

  private pdfJumpCounter = 1;
  private lastViewport = { offsetX: 0, offsetY: 0, scale: 1 };

  updateCurrentViewport(vp: { offsetX: number; offsetY: number; scale: number }): void {
    this.lastViewport = vp;
  }

  loadPDFDocument(doc: PDFCanvasDocument | null): void {
    const defaultZoomMode = this.state.appSettings.defaultPDFZoomMode ?? 'fitWidth';
    const defaultZoomLocked = Boolean(this.state.appSettings.defaultPDFZoomLocked);
    this.emit(
      {
        pdfDocument: doc,
        currentPDFPageIndex: 0,
        activeDrawingPDFPageIndex: null,
        pendingPDFPageJump: doc
          ? { pageIndex: 0, fit: true, nonce: ++this.pdfJumpCounter }
          : null,
        pdfZoomMode: defaultZoomMode,
        pdfBackStack: [],
        pdfForwardStack: [],
        pdfReturnPill: null,
        showPDFJumpHistoryPill: false,
        isPDFZoomLocked: doc ? defaultZoomLocked : false,
        isPDFAnnotationMode: false,
        pdfSearchMatches: [],
        pdfActiveSearchMatchIndex: 0,
        activePDFOverlayTool: 'none',
        activePDFStickyNoteId: null,
      },
      true
    );
    this.scheduleAutoSave(false);
  }

  setPDFScrollMode(scrollMode: PDFScrollMode): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.scrollMode === scrollMode) return;
    if (this.state.isEditingText) this.commitTextEditing();
    const nextDoc: PDFCanvasDocument = { ...doc, scrollMode };
    const idx = clampPDFPageIndex(nextDoc, this.state.currentPDFPageIndex);
    const deltas = pdfPageTranslationDeltas(doc, nextDoc);
    const hasShift = deltas.some((d) => Math.abs(d.dx) > 0.001 || Math.abs(d.dy) > 0.001);

    if (hasShift) {
      const deltaFor = (bounds: Rect | null): { dx: number; dy: number } => {
        if (!bounds) return { dx: 0, dy: 0 };
        const pageIdx = pdfOwningPageIndex(doc, bounds);
        if (pageIdx === null || pageIdx < 0 || pageIdx >= deltas.length) {
          return { dx: 0, dy: 0 };
        }
        return deltas[pageIdx];
      };
      const translateStrokes = (list: Stroke[]): Stroke[] =>
        list.map((s) => {
          const { dx, dy } = deltaFor(strokeBounds(s));
          if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return s;
          return { ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
        });
      const translateImages = (list: PlacedImage[]): PlacedImage[] =>
        list.map((img) => {
          const { dx, dy } = deltaFor(imageRotatedBoundingBox(img));
          if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return img;
          return { ...img, position: { x: img.position.x + dx, y: img.position.y + dy } };
        });
      const translateFills = (list: FillShape[]): FillShape[] =>
        list.map((f) => {
          const { dx, dy } = deltaFor(fillBoundingBox(f));
          if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return f;
          return {
            ...f,
            contours: f.contours.map((loop) => loop.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
          };
        });
      const translateShapes = (list: CanvasShape[]): CanvasShape[] =>
        list.map((sh) => {
          const { dx, dy } = deltaFor(shapeRotatedBoundingBox(sh));
          if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return sh;
          return {
            ...sh,
            start: { x: sh.start.x + dx, y: sh.start.y + dy },
            end: { x: sh.end.x + dx, y: sh.end.y + dy },
          };
        });
      const translateTexts = (list: TextLabel[]): TextLabel[] =>
        list.map((lbl) => {
          const { dx, dy } = deltaFor(textLabelRotatedBoundingBox(lbl));
          if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return lbl;
          return { ...lbl, position: { x: lbl.position.x + dx, y: lbl.position.y + dy } };
        });
      const translateBoundary = (pts: Point[]): Point[] => {
        if (pts.length === 0) return pts;
        let minX = pts[0].x;
        let maxX = pts[0].x;
        let minY = pts[0].y;
        let maxY = pts[0].y;
        for (let i = 1; i < pts.length; i++) {
          if (pts[i].x < minX) minX = pts[i].x;
          if (pts[i].x > maxX) maxX = pts[i].x;
          if (pts[i].y < minY) minY = pts[i].y;
          if (pts[i].y > maxY) maxY = pts[i].y;
        }
        const { dx, dy } = deltaFor({
          x: minX,
          y: minY,
          width: Math.max(1, maxX - minX),
          height: Math.max(1, maxY - minY),
        });
        if (Math.abs(dx) <= 0.001 && Math.abs(dy) <= 0.001) return pts;
        return pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      };

      const nextStrokes = translateStrokes(this.state.strokes);
      const nextImages = translateImages(this.state.placedImages);
      const nextFills = translateFills(this.state.fills);
      const nextShapes = translateShapes(this.state.shapes);
      const nextTexts = translateTexts(this.state.textLabels);
      const nextBoundary = translateBoundary(this.state.selectionBoundary);

      this.history.mapSnapshots((snap) => ({
        ...snap,
        strokes: translateStrokes(snap.strokes),
        placedImages: translateImages(snap.placedImages),
        fills: translateFills(snap.fills),
        shapes: translateShapes(snap.shapes ?? []),
        textLabels: translateTexts(snap.textLabels ?? []),
        selectionBoundary: translateBoundary(snap.selectionBoundary),
      }));

      this.spatialGrid.rebuild(nextStrokes);
      this.resetSelectionRotationTracking();

      const nextBack = this.state.pdfBackStack.map((loc) => ({
        ...loc,
        offsetX: 0,
        offsetY: 0,
        scale: 0,
      }));
      const nextForward = this.state.pdfForwardStack.map((loc) => ({
        ...loc,
        offsetX: 0,
        offsetY: 0,
        scale: 0,
      }));

      this.emit(
        {
          pdfDocument: nextDoc,
          strokes: nextStrokes,
          placedImages: nextImages,
          fills: nextFills,
          shapes: nextShapes,
          textLabels: nextTexts,
          selectionBoundary: nextBoundary,
          pdfBackStack: nextBack,
          pdfForwardStack: nextForward,
          currentPDFPageIndex: idx,
          pendingPDFPageJump: {
            pageIndex: idx,
            fit: !this.state.isPDFZoomLocked,
            nonce: ++this.pdfJumpCounter,
          },
        },
        true
      );
      this.scheduleAutoSave(false);
      return;
    }

    this.emit(
      {
        pdfDocument: nextDoc,
        currentPDFPageIndex: idx,
        pendingPDFPageJump: {
          pageIndex: idx,
          fit: !this.state.isPDFZoomLocked,
          nonce: ++this.pdfJumpCounter,
        },
      },
      true
    );
    this.scheduleAutoSave(false);
  }

  setPDFAppearance(appearance: PDFPageAppearance): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.appearance === appearance) return;
    this.emit({ pdfDocument: { ...doc, appearance } }, true);
    this.scheduleAutoSave(false);
  }

  setCurrentPDFPageIndex(idx: number): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    const clamped = clampPDFPageIndex(doc, idx);
    if (clamped === this.state.currentPDFPageIndex) return;
    this.emit({ currentPDFPageIndex: clamped });
  }

  goToPDFPage(idx: number, fit?: boolean, recordHistory = true): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    const clamped = clampPDFPageIndex(doc, idx);
    const shouldFit = this.state.isPDFZoomLocked ? false : (fit ?? doc.scrollMode === 'singlePage');
    const originPage = this.state.currentPDFPageIndex;

    let nextBack = this.state.pdfBackStack;
    let nextForward = this.state.pdfForwardStack;
    let nextPill = this.state.pdfReturnPill;
    let nextShowPill = this.state.showPDFJumpHistoryPill;

    if (recordHistory && clamped !== originPage) {
      const origin: PDFJumpLocation = {
        pageIndex: originPage,
        offsetX: this.lastViewport.offsetX,
        offsetY: this.lastViewport.offsetY,
        scale: this.lastViewport.scale,
      };
      const prev = nextBack[nextBack.length - 1];
      const isDuplicate =
        prev &&
        prev.pageIndex === origin.pageIndex &&
        Math.abs(prev.offsetX - origin.offsetX) < 1 &&
        Math.abs(prev.offsetY - origin.offsetY) < 1 &&
        Math.abs(prev.scale - origin.scale) < 0.001;
      if (!isDuplicate) {
        nextBack = [...nextBack.slice(-49), origin];
      }
      nextForward = [];
      nextPill = { direction: 'back', targetPageIndex: originPage };
      nextShowPill = true;
    }

    this.emit({
      currentPDFPageIndex: clamped,
      pendingPDFPageJump: { pageIndex: clamped, fit: shouldFit, nonce: ++this.pdfJumpCounter },
      pdfBackStack: nextBack,
      pdfForwardStack: nextForward,
      pdfReturnPill: nextPill,
      showPDFJumpHistoryPill: nextShowPill,
    });
  }

  goBackPDFHistory(): void {
    if (this.state.pdfBackStack.length === 0) return;
    this.jumpBackPDFHistory(this.state.pdfBackStack.length - 1);
  }

  jumpBackPDFHistory(stackIndex: number): void {
    const doc = this.state.pdfDocument;
    const stack = this.state.pdfBackStack;
    if (!doc || doc.pageSizes.length === 0 || stackIndex < 0 || stackIndex >= stack.length) return;
    const target = stack[stackIndex];
    const skipped = stack.slice(stackIndex + 1).reverse();
    const nextBack = stack.slice(0, stackIndex);
    const originPage = this.state.currentPDFPageIndex;
    const origin: PDFJumpLocation = {
      pageIndex: originPage,
      offsetX: this.lastViewport.offsetX,
      offsetY: this.lastViewport.offsetY,
      scale: this.lastViewport.scale,
    };
    const nextForward = [...this.state.pdfForwardStack, origin, ...skipped].slice(-50);
    const clampedTarget = clampPDFPageIndex(doc, target.pageIndex);

    this.emit({
      currentPDFPageIndex: clampedTarget,
      pendingPDFPageJump: {
        pageIndex: clampedTarget,
        fit: false,
        nonce: ++this.pdfJumpCounter,
        restoreViewport: {
          offsetX: target.offsetX,
          offsetY: target.offsetY,
          scale: target.scale,
        },
      },
      pdfBackStack: nextBack,
      pdfForwardStack: nextForward,
      pdfReturnPill: { direction: 'forward', targetPageIndex: originPage },
      showPDFJumpHistoryPill: true,
    });
  }

  goForwardPDFHistory(): void {
    if (this.state.pdfForwardStack.length === 0) return;
    this.jumpForwardPDFHistory(this.state.pdfForwardStack.length - 1);
  }

  jumpForwardPDFHistory(stackIndex: number): void {
    const doc = this.state.pdfDocument;
    const stack = this.state.pdfForwardStack;
    if (!doc || doc.pageSizes.length === 0 || stackIndex < 0 || stackIndex >= stack.length) return;
    const target = stack[stackIndex];
    const skipped = stack.slice(stackIndex + 1).reverse();
    const nextForward = stack.slice(0, stackIndex);
    const originPage = this.state.currentPDFPageIndex;
    const origin: PDFJumpLocation = {
      pageIndex: originPage,
      offsetX: this.lastViewport.offsetX,
      offsetY: this.lastViewport.offsetY,
      scale: this.lastViewport.scale,
    };
    const nextBack = [...this.state.pdfBackStack, origin, ...skipped].slice(-50);
    const clampedTarget = clampPDFPageIndex(doc, target.pageIndex);

    this.emit({
      currentPDFPageIndex: clampedTarget,
      pendingPDFPageJump: {
        pageIndex: clampedTarget,
        fit: false,
        nonce: ++this.pdfJumpCounter,
        restoreViewport: {
          offsetX: target.offsetX,
          offsetY: target.offsetY,
          scale: target.scale,
        },
      },
      pdfBackStack: nextBack,
      pdfForwardStack: nextForward,
      pdfReturnPill: { direction: 'back', targetPageIndex: originPage },
      showPDFJumpHistoryPill: true,
    });
  }

  dismissPDFReturnPill(): void {
    if (this.state.pdfReturnPill || this.state.showPDFJumpHistoryPill) {
      this.emit({ pdfReturnPill: null, showPDFJumpHistoryPill: false });
    }
  }

  get isCanvasZoomLocked(): boolean {
    return this.state.isPDFZoomLocked;
  }

  toggleZoomLock(): void {
    this.emit({
      isPDFZoomLocked: !this.state.isPDFZoomLocked,
      zoomHUDTriggerCount: this.state.zoomHUDTriggerCount + 1,
    });
  }

  setCanvasZoomLocked(locked: boolean): void {
    if (this.state.isPDFZoomLocked === locked) return;
    this.emit({
      isPDFZoomLocked: locked,
      zoomHUDTriggerCount: this.state.zoomHUDTriggerCount + 1,
    });
  }

  notifyZoomInteraction(): void {
    this.emit({ zoomHUDTriggerCount: this.state.zoomHUDTriggerCount + 1 });
  }

  togglePDFZoomLock(): void {
    this.toggleZoomLock();
  }

  setPDFZoomLocked(locked: boolean): void {
    this.setCanvasZoomLocked(locked);
  }

  togglePDFAnnotationMode(): void {
    if (!this.state.pdfDocument) return;
    this.setPDFAnnotationMode(!this.state.isPDFAnnotationMode);
  }

  setPDFAnnotationMode(active: boolean): void {
    if (!this.state.pdfDocument || this.state.isPDFAnnotationMode === active) return;
    if (!active) {
      if (this.state.isEditingText) this.commitTextEditing();
      this.clearLassoSelection();
    }
    this.emit({ isPDFAnnotationMode: active });
  }

  cyclePDFAppearance(): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    const order: PDFPageAppearance[] = ['original', 'dim', 'smartInvert'];
    const next = order[(order.indexOf(doc.appearance) + 1) % order.length];
    this.setPDFAppearance(next);
  }

  nextPDFPage(): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    if (doc.scrollMode === 'twoPage') {
      const spreadLeft = Math.floor(clampPDFPageIndex(doc, this.state.currentPDFPageIndex) / 2) * 2;
      if (spreadLeft + 2 < doc.pageSizes.length) {
        this.goToPDFPage(spreadLeft + 2, undefined, false);
      }
      return;
    }
    const target = Math.min(this.state.currentPDFPageIndex + 1, doc.pageSizes.length - 1);
    if (target !== this.state.currentPDFPageIndex) {
      this.goToPDFPage(target, undefined, false);
    }
  }

  previousPDFPage(): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    if (doc.scrollMode === 'twoPage') {
      const spreadLeft = Math.floor(clampPDFPageIndex(doc, this.state.currentPDFPageIndex) / 2) * 2;
      if (spreadLeft - 2 >= 0) {
        this.goToPDFPage(spreadLeft - 2, undefined, false);
      }
      return;
    }
    const target = Math.max(this.state.currentPDFPageIndex - 1, 0);
    if (target !== this.state.currentPDFPageIndex) {
      this.goToPDFPage(target, undefined, false);
    }
  }

  zoomInPDF(): void {
    if (!this.state.pdfDocument || this.state.isPDFZoomLocked) return;
    this.emit({
      pdfZoomMode: 'free',
      pendingPDFZoomStep: { factor: 1.25, nonce: ++this.pdfJumpCounter },
    });
  }

  zoomOutPDF(): void {
    if (!this.state.pdfDocument || this.state.isPDFZoomLocked) return;
    this.emit({
      pdfZoomMode: 'free',
      pendingPDFZoomStep: { factor: 0.8, nonce: ++this.pdfJumpCounter },
    });
  }

  markPDFZoomFree(): void {
    if (!this.state.pdfDocument || this.state.isPDFZoomLocked) return;
    if (this.state.pdfZoomMode !== 'free') {
      this.emit({ pdfZoomMode: 'free' });
    }
  }

  setPDFZoomMode(mode: PDFZoomMode): void {
    if (!this.state.pdfDocument || this.state.isPDFZoomLocked) return;
    this.emit({
      pdfZoomMode: mode,
      pendingPDFZoomModeApply: { mode, nonce: ++this.pdfJumpCounter },
    });
  }

  cyclePDFZoomMode(): void {
    if (!this.state.pdfDocument || this.state.isPDFZoomLocked) return;
    const next: PDFZoomMode =
      this.state.pdfZoomMode === 'free'
        ? 'fitHeight'
        : this.state.pdfZoomMode === 'fitHeight'
          ? 'fitWidth'
          : 'free';
    this.setPDFZoomMode(next);
  }

  consumePendingPDFZoomModeApply(): void {
    if (this.state.pendingPDFZoomModeApply) {
      this.emit({ pendingPDFZoomModeApply: null });
    }
  }

  panViewportBy(dx: number, dy: number): void {
    this.emit({ pendingViewportPan: { dx, dy, nonce: ++this.pdfJumpCounter } });
  }

  consumePendingViewportPan(): void {
    if (this.state.pendingViewportPan) {
      this.emit({ pendingViewportPan: null });
    }
  }

  consumePendingPDFZoomStep(): void {
    if (this.state.pendingPDFZoomStep) {
      this.emit({ pendingPDFZoomStep: null });
    }
  }

  requestFitPDFPage(): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0 || this.state.isPDFZoomLocked) return;
    const idx = clampPDFPageIndex(doc, this.state.currentPDFPageIndex);
    this.emit({
      pendingPDFPageJump: { pageIndex: idx, fit: true, nonce: ++this.pdfJumpCounter },
    });
  }

  consumePendingPDFPageJump(): void {
    if (this.state.pendingPDFPageJump) {
      this.emit({ pendingPDFPageJump: null });
    }
  }

  // MARK: - PDF Features (Phases 1–5)

  setPDFSearchState(matches: PDFSearchMatch[], activeIndex = 0): void {
    const safeIdx = matches.length > 0 ? Math.min(Math.max(activeIndex, 0), matches.length - 1) : 0;
    this.emit({ pdfSearchMatches: matches, pdfActiveSearchMatchIndex: safeIdx }, true);
  }

  nextPDFSearchMatch(): void {
    const matches = this.state.pdfSearchMatches;
    if (matches.length === 0) return;
    const nextIdx = (this.state.pdfActiveSearchMatchIndex + 1) % matches.length;
    this.emit({ pdfActiveSearchMatchIndex: nextIdx }, true);
    this.goToPDFPage(matches[nextIdx].pageIndex, undefined, true);
  }

  prevPDFSearchMatch(): void {
    const matches = this.state.pdfSearchMatches;
    if (matches.length === 0) return;
    const prevIdx = (this.state.pdfActiveSearchMatchIndex - 1 + matches.length) % matches.length;
    this.emit({ pdfActiveSearchMatchIndex: prevIdx }, true);
    this.goToPDFPage(matches[prevIdx].pageIndex, undefined, true);
  }

  jumpToPDFSearchMatch(match: PDFSearchMatch): void {
    const idx = this.state.pdfSearchMatches.findIndex((m) => m.id === match.id);
    if (idx >= 0) {
      this.emit({ pdfActiveSearchMatchIndex: idx }, true);
    }
    this.goToPDFPage(match.pageIndex, undefined, true);
  }

  addPDFTextMarkup(
    pageIndex: number,
    kind: PDFTextMarkupKind,
    rects: PDFNormalizedRect[],
    color: CodableColor,
    quotedText?: string
  ): void {
    const doc = this.state.pdfDocument;
    if (!doc || rects.length === 0) return;
    this.recordUndo();
    const markup: PDFTextMarkup = {
      id: generateId(),
      pageIndex: clampPDFPageIndex(doc, pageIndex),
      kind,
      rects,
      color,
      ...(quotedText ? { quotedText } : {}),
      createdAt: Date.now(),
    };
    const nextDoc: PDFCanvasDocument = {
      ...doc,
      textMarkups: [...(doc.textMarkups ?? []), markup],
    };
    this.emit({ pdfDocument: nextDoc, ...this.syncUndoFlags() }, true);
    this.scheduleAutoSave();
  }

  deletePDFTextMarkup(id: string): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    this.recordUndo();
    const nextDoc: PDFCanvasDocument = {
      ...doc,
      textMarkups: (doc.textMarkups ?? []).filter((m) => m.id !== id),
    };
    this.emit({ pdfDocument: nextDoc, ...this.syncUndoFlags() }, true);
    this.scheduleAutoSave();
  }

  toggleBookmarkCurrentPDFPage(): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    const idx = clampPDFPageIndex(doc, this.state.currentPDFPageIndex);
    const existing = (doc.bookmarks ?? []).find((b) => b.pageIndex === idx);
    if (existing) {
      this.deletePDFBookmark(existing.id);
    } else {
      this.addPDFBookmark(idx, `Page ${idx + 1}`);
    }
  }

  addPDFBookmark(pageIndex: number, title?: string): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    const idx = clampPDFPageIndex(doc, pageIndex);
    const current = doc.bookmarks ?? [];
    if (current.some((b) => b.pageIndex === idx)) return;
    const label = title?.trim() || `Page ${idx + 1}`;
    const bm: PDFBookmark = {
      id: generateId(),
      pageIndex: idx,
      title: label,
      createdAt: Date.now(),
    };
    this.emit({ pdfDocument: { ...doc, bookmarks: [...current, bm] } }, true);
    this.scheduleAutoSave();
  }

  renamePDFBookmark(id: string, title: string): void {
    const doc = this.state.pdfDocument;
    const trimmed = title.trim();
    if (!doc || !trimmed) return;
    const next = (doc.bookmarks ?? []).map((b) => (b.id === id ? { ...b, title: trimmed } : b));
    this.emit({ pdfDocument: { ...doc, bookmarks: next } }, true);
    this.scheduleAutoSave();
  }

  deletePDFBookmark(id: string): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    const next = (doc.bookmarks ?? []).filter((b) => b.id !== id);
    this.emit({ pdfDocument: { ...doc, bookmarks: next } }, true);
    this.scheduleAutoSave();
  }

  setActivePDFOverlayTool(tool: 'none' | 'stickyNote' | 'redaction' | 'loupe'): void {
    this.emit({ activePDFOverlayTool: tool, activePDFRedactionDrag: null });
  }

  setActivePDFStickyNoteId(id: string | null): void {
    this.emit({ activePDFStickyNoteId: id });
  }

  selectPDFRedaction(id: string | null): void {
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectionBoundary: [],
      selectedPDFRedactionId: id,
      selectedPDFLoupeId: null,
      showQuickMenu: false,
    }, true);
  }

  selectPDFLoupe(id: string | null): void {
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectionBoundary: [],
      selectedPDFRedactionId: null,
      selectedPDFLoupeId: id,
      showQuickMenu: false,
    }, true);
  }

  recordUndoForOverlayDrag(): void {
    this.recordUndo();
    this.emit({ ...this.syncUndoFlags() });
  }

  addPDFStickyNote(
    pageIndex: number,
    x: number,
    y: number,
    style: PDFNoteStyle = 'sticky'
  ): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    this.recordUndo();
    const note: PDFStickyNote = {
      id: generateId(),
      pageIndex: clampPDFPageIndex(doc, pageIndex),
      x: Math.min(Math.max(x, 0.02), 0.98),
      y: Math.min(Math.max(y, 0.02), 0.98),
      text: '',
      color: { r: 1, g: 0.85, b: 0.25, a: 1 },
      style,
      createdAt: Date.now(),
    };
    this.emit(
      {
        pdfDocument: { ...doc, stickyNotes: [...(doc.stickyNotes ?? []), note] },
        activePDFStickyNoteId: note.id,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  updatePDFStickyNote(note: PDFStickyNote, recordUndo = false): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    if (recordUndo) this.recordUndo();
    const next = (doc.stickyNotes ?? []).map((n) => (n.id === note.id ? note : n));
    this.emit({ pdfDocument: { ...doc, stickyNotes: next }, ...(recordUndo ? this.syncUndoFlags() : {}) }, true);
    this.scheduleAutoSave();
  }

  deletePDFStickyNote(id: string): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    this.recordUndo();
    const next = (doc.stickyNotes ?? []).filter((n) => n.id !== id);
    this.emit(
      {
        pdfDocument: { ...doc, stickyNotes: next },
        activePDFStickyNoteId: this.state.activePDFStickyNoteId === id ? null : this.state.activePDFStickyNoteId,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  insertSavedSignature(sig: SavedSignature): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    const idx = clampPDFPageIndex(doc, this.state.currentPDFPageIndex);
    const pr = pdfPageRect(doc, idx);
    const vc = this.state.currentViewportCenter;
    const inPage =
      vc.x >= pr.x && vc.x <= pr.x + pr.width && vc.y >= pr.y && vc.y <= pr.y + pr.height;
    const center = inPage ? vc : { x: pr.x + pr.width / 2, y: pr.y + pr.height / 2 };
    const targetWidth = Math.min(Math.max(pr.width * 0.28, 110), 220);
    const sigStrokes = signatureToCanvasStrokes(sig, center, targetWidth, this.activePenColor);
    if (sigStrokes.length === 0) return;
    this.recordUndo();
    const nextStrokes = [...this.state.strokes, ...sigStrokes];
    this.spatialGrid.rebuild(nextStrokes);
    this.emit(
      {
        strokes: nextStrokes,
        isPDFAnnotationMode: true,
        activePDFOverlayTool: 'none',
        currentTool: 'pointer',
        selectedStrokeIds: sigStrokes.map((s) => s.id),
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectedPDFRedactionId: null,
        selectedPDFLoupeId: null,
        selectionBoundary: [],
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  beginPDFRedactionDrag(pageIndex: number, startNorm: Point): void {
    const clamped: Point = {
      x: Math.min(Math.max(startNorm.x, 0), 1),
      y: Math.min(Math.max(startNorm.y, 0), 1),
    };
    this.emit({
      activePDFRedactionDrag: { pageIndex, startNorm: clamped, currentNorm: clamped },
    });
  }

  updatePDFRedactionDrag(currentNorm: Point): void {
    const drag = this.state.activePDFRedactionDrag;
    if (!drag) return;
    this.emitLive({
      activePDFRedactionDrag: {
        ...drag,
        currentNorm: {
          x: Math.min(Math.max(currentNorm.x, 0), 1),
          y: Math.min(Math.max(currentNorm.y, 0), 1),
        },
      },
    });
  }

  commitPDFRedactionDrag(): void {
    const drag = this.state.activePDFRedactionDrag;
    if (!drag) return;
    const minX = Math.min(drag.startNorm.x, drag.currentNorm.x);
    const minY = Math.min(drag.startNorm.y, drag.currentNorm.y);
    const width = Math.abs(drag.currentNorm.x - drag.startNorm.x);
    const height = Math.abs(drag.currentNorm.y - drag.startNorm.y);
    this.emit({ activePDFRedactionDrag: null });
    if (width >= 0.008 && height >= 0.006) {
      this.addPDFRedaction(drag.pageIndex, { x: minX, y: minY, width, height });
    }
  }

  addPDFRedaction(pageIndex: number, rect: PDFNormalizedRect, label?: string): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    this.recordUndo();
    const redaction: PDFRedaction = {
      id: generateId(),
      pageIndex: clampPDFPageIndex(doc, pageIndex),
      rect,
      ...(label ? { label } : {}),
    };
    this.emit(
      {
        pdfDocument: { ...doc, redactions: [...(doc.redactions ?? []), redaction] },
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  updatePDFRedaction(redaction: PDFRedaction, recordUndo = false): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    if (recordUndo) this.recordUndo();
    const next = (doc.redactions ?? []).map((r) => (r.id === redaction.id ? redaction : r));
    this.emit({ pdfDocument: { ...doc, redactions: next }, ...(recordUndo ? this.syncUndoFlags() : {}) }, true);
    this.scheduleAutoSave();
  }

  deletePDFRedaction(id: string): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    this.recordUndo();
    const next = (doc.redactions ?? []).filter((r) => r.id !== id);
    this.emit(
      {
        pdfDocument: { ...doc, redactions: next },
        selectedPDFRedactionId: this.state.selectedPDFRedactionId === id ? null : this.state.selectedPDFRedactionId,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  addPDFLoupe(pageIndex: number, centerX: number, centerY: number): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    this.recordUndo();
    const loupe: PDFLoupe = {
      id: generateId(),
      pageIndex: clampPDFPageIndex(doc, pageIndex),
      centerX: Math.min(Math.max(centerX, 0.06), 0.94),
      centerY: Math.min(Math.max(centerY, 0.06), 0.94),
      radius: 0.13,
      magnification: 2.0,
    };
    this.emit(
      {
        pdfDocument: { ...doc, loupes: [...(doc.loupes ?? []), loupe] },
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  updatePDFLoupe(loupe: PDFLoupe, recordUndo = false): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    if (recordUndo) this.recordUndo();
    const next = (doc.loupes ?? []).map((l) => (l.id === loupe.id ? loupe : l));
    this.emit({ pdfDocument: { ...doc, loupes: next }, ...(recordUndo ? this.syncUndoFlags() : {}) }, true);
    this.scheduleAutoSave();
  }

  deletePDFLoupe(id: string): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    this.recordUndo();
    const next = (doc.loupes ?? []).filter((l) => l.id !== id);
    this.emit(
      {
        pdfDocument: { ...doc, loupes: next },
        selectedPDFLoupeId: this.state.selectedPDFLoupeId === id ? null : this.state.selectedPDFLoupeId,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  private richTextCommandSeq = 0;

  dispatchRichTextCommand(command: RichTextFormatCommand): void {
    this.richTextCommandSeq += 1;
    this.emit({ pendingRichTextCommand: { id: this.richTextCommandSeq, command } });
  }

  setActiveRichTextState(next: ActiveRichTextState): void {
    const prev = this.state.activeRichTextState;
    if (
      prev.isBold === next.isBold &&
      prev.isItalic === next.isItalic &&
      prev.isUnderline === next.isUnderline &&
      prev.isStrikethrough === next.isStrikethrough &&
      prev.isCode === next.isCode &&
      prev.isSuperscript === next.isSuperscript &&
      prev.isSubscript === next.isSubscript
    ) {
      return;
    }
    this.emit({ activeRichTextState: next });
  }

  applyPDFPageEdit(result: PDFPageEditResult): void {
    if (this.state.isEditingText) this.commitTextEditing();
    this.history.clear();
    this.spatialGrid.rebuild(result.strokes);
    this.resetSelectionRotationTracking();
    const targetIdx = clampPDFPageIndex(result.pdfDocument, result.suggestedPageIndex);
    this.emit(
      {
        pdfDocument: result.pdfDocument,
        strokes: result.strokes,
        placedImages: result.placedImages,
        fills: result.fills,
        shapes: result.shapes,
        textLabels: result.textLabels,
        currentPDFPageIndex: targetIdx,
        pendingPDFPageJump: { pageIndex: targetIdx, fit: true, nonce: ++this.pdfJumpCounter },
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectionBoundary: [],
        selectionLasso: [],
        pdfBackStack: [],
        pdfForwardStack: [],
        pdfReturnPill: null,
        showPDFJumpHistoryPill: false,
        pdfSearchMatches: [],
        pdfActiveSearchMatchIndex: 0,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  updatePDFFormField(field: PDFStoredFormField): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    const current = doc.formFields ?? [];
    const exists = current.some((f) => f.fieldName === field.fieldName);
    const next = exists
      ? current.map((f) => (f.fieldName === field.fieldName ? field : f))
      : [...current, field];
    this.emit({ pdfDocument: { ...doc, formFields: next } }, true);
    this.scheduleAutoSave();
  }

  updatePDFMetadata(metadata: PDFDocumentMetadata): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    this.emit({ pdfDocument: { ...doc, metadata } }, true);
    this.scheduleAutoSave();
  }

  applySignedPDFBytes(signedBase64: string, clearAnnotations: boolean): void {
    const doc = this.state.pdfDocument;
    if (!doc) return;
    if (clearAnnotations) {
      if (this.state.isEditingText) this.commitTextEditing();
      this.history.clear();
      this.spatialGrid.rebuild([]);
      this.resetSelectionRotationTracking();
      this.emit(
        {
          pdfDocument: {
            ...doc,
            pdfDataBase64: signedBase64,
            isUnimported: false,
            textMarkups: [],
            stickyNotes: [],
            redactions: [],
            formFields: [],
          },
          strokes: [],
          placedImages: [],
          fills: [],
          shapes: [],
          textLabels: [],
          selectedStrokeIds: [],
          selectedImageIds: [],
          selectedFillIds: [],
          selectedShapeIds: [],
          selectedTextIds: [],
          ...this.syncUndoFlags(),
        },
        true
      );
    } else {
      this.emit(
        {
          pdfDocument: {
            ...doc,
            pdfDataBase64: signedBase64,
            isUnimported: false,
          },
        },
        true
      );
    }
    this.scheduleAutoSave();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeLive = (listener: () => void): (() => void) => {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  };

  getSnapshot = (): DrawingState => this.state;

  get liveSelectionTransform(): LiveSelectionTransform | null {
    if (this.isMoving && this.state.isMovingSelection) {
      return {
        kind: 'move',
        dx: this.liveMoveDelta.dx,
        dy: this.liveMoveDelta.dy,
        boundConnectorIds: this.liveBoundConnectorIds,
      };
    }
    if (this.state.isRotating) {
      return {
        kind: 'rotate',
        pivot: this.rotatePivot,
        deltaAngle: this.liveRotateDelta,
        snappedTotalAngle: this.state.selectionRotationAngle,
        isSnapped: this.state.isRotationSnapped,
        boundConnectorIds: this.liveBoundConnectorIds,
      };
    }
    return null;
  }

  private emit(patch: Partial<DrawingState>, bumpCommitted = false): void {
    this.state = {
      ...this.state,
      ...patch,
      committedRevision: bumpCommitted
        ? this.state.committedRevision + 1
        : this.state.committedRevision,
    };
    for (const l of this.listeners) l();
  }

  private emitLive(patch?: Partial<DrawingState>): void {
    if (patch) {
      this.state = {
        ...this.state,
        ...patch,
      };
    }
    for (const l of this.liveListeners) l();
  }

  private persistSettings(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const s = this.state;
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({
          penSettings: s.penSettings,
          sharpieSettings: s.sharpieSettings,
          highlighterSettings: s.highlighterSettings,
          fillSettings: s.fillSettings,
          shapeSettings: s.shapeSettings,
          textSettings: s.textSettings,
          eraserSettings: s.eraserSettings,
          appSettings: s.appSettings,
          penPresetIndex: s.penPresetIndex,
          sharpiePresetIndex: s.sharpiePresetIndex,
          highlighterPresetIndex: s.highlighterPresetIndex,
          fillPresetIndex: s.fillPresetIndex,
          shapePresetIndex: s.shapePresetIndex,
          textPresetIndex: s.textPresetIndex,
          currentTool: s.currentTool,
        })
      );
    } catch {
      // ignore
    }
  }

  private normalizePinnedToolbarItems(items: unknown[]): ToolbarItemID[] {
    const valid = new Set<string>(ALL_TOOLBAR_ITEMS);
    const seen = new Set<string>();
    const filtered: ToolbarItemID[] = [];
    for (const raw of items) {
      if (typeof raw !== 'string') continue;
      const mapped = raw === 'select' ? 'pointer' : raw;
      if (valid.has(mapped) && !seen.has(mapped)) {
        seen.add(mapped);
        filtered.push(mapped as ToolbarItemID);
      }
    }
    return filtered;
  }

  private persistToolbarLayout(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(TOOLBAR_KEY, JSON.stringify(this.state.pinnedToolbarItems));
    } catch {
      // ignore
    }
  }

  private normalizeAppSettings(raw?: Partial<AppSettings>): AppSettings {
    const base = defaultAppSettings();
    if (!raw || typeof raw !== 'object') return base;
    const merged: AppSettings = { ...base, ...raw };
    const mode: ThemeMode =
      raw.themeMode === 'light' || raw.themeMode === 'dark' || raw.themeMode === 'system'
        ? raw.themeMode
        : merged.isDarkMode
          ? 'dark'
          : 'light';
    merged.themeMode = mode;
    merged.isDarkMode = this.resolveDarkMode(mode);
    merged.autoHideToolOptionsOnDraw =
      typeof raw.autoHideToolOptionsOnDraw === 'boolean'
        ? raw.autoHideToolOptionsOnDraw
        : base.autoHideToolOptionsOnDraw;
    merged.showPDFPageShadow =
      typeof raw.showPDFPageShadow === 'boolean' ? raw.showPDFPageShadow : base.showPDFPageShadow;
    merged.defaultPDFScrollMode =
      raw.defaultPDFScrollMode === 'continuous' ||
      raw.defaultPDFScrollMode === 'continuousHorizontal' ||
      raw.defaultPDFScrollMode === 'singlePage' ||
      raw.defaultPDFScrollMode === 'twoPage'
        ? raw.defaultPDFScrollMode
        : base.defaultPDFScrollMode;
    merged.defaultPDFZoomMode =
      raw.defaultPDFZoomMode === 'fitWidth' ||
      raw.defaultPDFZoomMode === 'fitHeight' ||
      raw.defaultPDFZoomMode === 'free'
        ? raw.defaultPDFZoomMode
        : base.defaultPDFZoomMode;
    merged.defaultPDFAppearance =
      raw.defaultPDFAppearance === 'original' ||
      raw.defaultPDFAppearance === 'dim' ||
      raw.defaultPDFAppearance === 'smartInvert'
        ? raw.defaultPDFAppearance
        : base.defaultPDFAppearance;
    merged.defaultPDFZoomLocked =
      typeof raw.defaultPDFZoomLocked === 'boolean'
        ? raw.defaultPDFZoomLocked
        : base.defaultPDFZoomLocked;
    merged.defaultShowPDFSidebar =
      typeof raw.defaultShowPDFSidebar === 'boolean'
        ? raw.defaultShowPDFSidebar
        : base.defaultShowPDFSidebar;
    merged.defaultMarkdownViewMode =
      raw.defaultMarkdownViewMode === 'read' ||
      raw.defaultMarkdownViewMode === 'split' ||
      raw.defaultMarkdownViewMode === 'edit'
        ? raw.defaultMarkdownViewMode
        : base.defaultMarkdownViewMode;
    merged.markdownDoubleClickToEdit =
      typeof raw.markdownDoubleClickToEdit === 'boolean'
        ? raw.markdownDoubleClickToEdit
        : base.markdownDoubleClickToEdit;
    merged.tabbedSwipeLeftAction = isValidTabbedSwipeAction(raw.tabbedSwipeLeftAction)
      ? raw.tabbedSwipeLeftAction
      : base.tabbedSwipeLeftAction;
    merged.tabbedSwipeLeftSecondaryAction = isValidTabbedSwipeAction(
      raw.tabbedSwipeLeftSecondaryAction
    )
      ? raw.tabbedSwipeLeftSecondaryAction
      : base.tabbedSwipeLeftSecondaryAction;
    merged.tabbedSwipeRightAction = isValidTabbedSwipeAction(raw.tabbedSwipeRightAction)
      ? raw.tabbedSwipeRightAction
      : base.tabbedSwipeRightAction;
    merged.tabbedSwipeRightSecondaryAction = isValidTabbedSwipeAction(
      raw.tabbedSwipeRightSecondaryAction
    )
      ? raw.tabbedSwipeRightSecondaryAction
      : base.tabbedSwipeRightSecondaryAction;
    merged.touchPanMode =
      raw.touchPanMode === 'singleFinger' || raw.touchPanMode === 'twoFingers'
        ? raw.touchPanMode
        : base.touchPanMode;
    merged.showToolPointerShadow =
      typeof raw.showToolPointerShadow === 'boolean'
        ? raw.showToolPointerShadow
        : base.showToolPointerShadow;
    merged.showZoomIndicator =
      typeof raw.showZoomIndicator === 'boolean'
        ? raw.showZoomIndicator
        : base.showZoomIndicator;
    merged.canvasBackgroundSize = clampCanvasBackgroundSize(
      raw.canvasBackgroundSize,
      base.canvasBackgroundSize ?? DEFAULT_CANVAS_BACKGROUND_SIZE
    );
    merged.enableShapeDetection =
      typeof raw.enableShapeDetection === 'boolean'
        ? raw.enableShapeDetection
        : base.enableShapeDetection;
    merged.strokeSmoothing = clampStrokeSmoothing(
      raw.strokeSmoothing,
      base.strokeSmoothing ?? DEFAULT_STROKE_SMOOTHING
    );
    merged.enableDiagnosticLogs =
      typeof raw.enableDiagnosticLogs === 'boolean'
        ? raw.enableDiagnosticLogs
        : base.enableDiagnosticLogs;
    return merged;
  }

  private loadPersistedSettings(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const ensurePresets = (loaded: unknown, fallback: CodableColor[]): CodableColor[] => {
          if (!Array.isArray(loaded) || loaded.length === 0) return fallback.map((c) => ({ ...c }));
          const list = loaded.slice() as CodableColor[];
          while (list.length < fallback.length) {
            list.push({ ...fallback[list.length] });
          }
          return list;
        };
        if (parsed.penSettings) {
          this.state.penSettings = {
            ...this.state.penSettings,
            ...parsed.penSettings,
            lightPresets: ensurePresets(parsed.penSettings.lightPresets, this.state.penSettings.lightPresets),
            darkPresets: ensurePresets(parsed.penSettings.darkPresets, this.state.penSettings.darkPresets),
          };
        }
        if (parsed.sharpieSettings) {
          this.state.sharpieSettings = {
            ...this.state.sharpieSettings,
            ...parsed.sharpieSettings,
            lightPresets: ensurePresets(parsed.sharpieSettings.lightPresets, this.state.sharpieSettings.lightPresets),
            darkPresets: ensurePresets(parsed.sharpieSettings.darkPresets, this.state.sharpieSettings.darkPresets),
          };
        }
        if (parsed.highlighterSettings) {
          this.state.highlighterSettings = {
            ...this.state.highlighterSettings,
            ...parsed.highlighterSettings,
            lightPresets: ensurePresets(
              parsed.highlighterSettings.lightPresets,
              this.state.highlighterSettings.lightPresets
            ),
            darkPresets: ensurePresets(
              parsed.highlighterSettings.darkPresets,
              this.state.highlighterSettings.darkPresets
            ),
          };
        }
        if (parsed.fillSettings) {
          this.state.fillSettings = {
            ...this.state.fillSettings,
            ...parsed.fillSettings,
            lightPresets: ensurePresets(parsed.fillSettings.lightPresets, this.state.fillSettings.lightPresets),
            darkPresets: ensurePresets(parsed.fillSettings.darkPresets, this.state.fillSettings.darkPresets),
          };
        }
        if (parsed.shapeSettings) {
          this.state.shapeSettings = {
            ...this.state.shapeSettings,
            ...parsed.shapeSettings,
            lightPresets: ensurePresets(parsed.shapeSettings.lightPresets, this.state.shapeSettings.lightPresets),
            darkPresets: ensurePresets(parsed.shapeSettings.darkPresets, this.state.shapeSettings.darkPresets),
          };
        }
        if (parsed.textSettings) {
          this.state.textSettings = {
            ...this.state.textSettings,
            ...parsed.textSettings,
            lightPresets: ensurePresets(parsed.textSettings.lightPresets, this.state.textSettings.lightPresets),
            darkPresets: ensurePresets(parsed.textSettings.darkPresets, this.state.textSettings.darkPresets),
          };
        }
        if (parsed.eraserSettings) this.state.eraserSettings = { ...this.state.eraserSettings, ...parsed.eraserSettings };
        if (parsed.appSettings) {
          this.state.appSettings = this.normalizeAppSettings(parsed.appSettings);
          this.state.pdfZoomMode = this.state.appSettings.defaultPDFZoomMode ?? 'fitWidth';
          diagnosticsLogger.setEnabled(Boolean(this.state.appSettings.enableDiagnosticLogs), false);
        }
        if (typeof parsed.penPresetIndex === 'number') this.state.penPresetIndex = parsed.penPresetIndex;
        if (typeof parsed.sharpiePresetIndex === 'number') this.state.sharpiePresetIndex = parsed.sharpiePresetIndex;
        if (typeof parsed.highlighterPresetIndex === 'number') {
          this.state.highlighterPresetIndex = parsed.highlighterPresetIndex;
        }
        if (typeof parsed.fillPresetIndex === 'number') this.state.fillPresetIndex = parsed.fillPresetIndex;
        if (typeof parsed.shapePresetIndex === 'number') this.state.shapePresetIndex = parsed.shapePresetIndex;
        if (typeof parsed.textPresetIndex === 'number') this.state.textPresetIndex = parsed.textPresetIndex;
        if (parsed.currentTool) {
          this.state.currentTool = parsed.currentTool;
          if (isSelectionTool(parsed.currentTool)) {
            this.state.lastSelectionTool = parsed.currentTool as 'pointer' | 'select';
          }
        }
      }
      const rawTb = localStorage.getItem(TOOLBAR_KEY);
      if (rawTb) {
        const arr = JSON.parse(rawTb);
        if (Array.isArray(arr)) {
          const filtered = this.normalizePinnedToolbarItems(arr);
          if (filtered.length > 0) this.state.pinnedToolbarItems = filtered;
        }
      }
    } catch {
      // ignore
    }
  }

  private makeSnapshot(): CanvasSnapshot {
    const doc = this.state.pdfDocument;
    return {
      strokes: this.state.strokes,
      placedImages: this.state.placedImages,
      fills: this.state.fills,
      shapes: this.state.shapes,
      textLabels: this.state.textLabels,
      selectedStrokeIds: this.state.selectedStrokeIds,
      selectedImageIds: this.state.selectedImageIds,
      selectedFillIds: this.state.selectedFillIds,
      selectedShapeIds: this.state.selectedShapeIds,
      selectedTextIds: this.state.selectedTextIds,
      selectionBoundary: this.state.selectionBoundary,
      ...(doc
        ? {
            pdfTextMarkups: doc.textMarkups ?? [],
            pdfStickyNotes: doc.stickyNotes ?? [],
            pdfRedactions: doc.redactions ?? [],
            pdfLoupes: doc.loupes ?? [],
            pdfFormFields: doc.formFields ?? [],
          }
        : {}),
    };
  }

  private recordUndo(): void {
    this.history.record(this.makeSnapshot());
  }

  private syncUndoFlags(): { canUndo: boolean; canRedo: boolean } {
    return { canUndo: this.history.canUndo, canRedo: this.history.canRedo };
  }

  // MARK: - Presets & Active Colors

  get penPresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.penSettings.darkPresets
      : this.state.penSettings.lightPresets;
  }

  get sharpiePresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.sharpieSettings.darkPresets
      : this.state.sharpieSettings.lightPresets;
  }

  get highlighterPresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.highlighterSettings.darkPresets
      : this.state.highlighterSettings.lightPresets;
  }

  get fillPresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.fillSettings.darkPresets
      : this.state.fillSettings.lightPresets;
  }

  get shapePresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.shapeSettings.darkPresets
      : this.state.shapeSettings.lightPresets;
  }

  get textPresets(): CodableColor[] {
    return this.state.appSettings.isDarkMode
      ? this.state.textSettings.darkPresets
      : this.state.textSettings.lightPresets;
  }

  get activePenColor(): CodableColor {
    return this.penPresets[this.state.penPresetIndex] ?? this.penPresets[0];
  }

  get activeSharpieColor(): CodableColor {
    return this.sharpiePresets[this.state.sharpiePresetIndex] ?? this.sharpiePresets[0];
  }

  get activeHighlighterColor(): CodableColor {
    return this.highlighterPresets[this.state.highlighterPresetIndex] ?? this.highlighterPresets[0];
  }

  get activeFillColor(): CodableColor {
    return this.fillPresets[this.state.fillPresetIndex] ?? this.fillPresets[0];
  }

  get activeShapeColor(): CodableColor {
    return this.shapePresets[this.state.shapePresetIndex] ?? this.shapePresets[0];
  }

  get activeTextColor(): CodableColor {
    return this.textPresets[this.state.textPresetIndex] ?? this.textPresets[0];
  }

  get editingTextDisplayColor(): CodableColor {
    const idx = this.state.editingTextPresetIndex;
    if (idx >= 0 && idx < this.textPresets.length) return this.textPresets[idx];
    return this.state.editingTextColor;
  }

  get hasSelection(): boolean {
    return (
      this.state.selectedStrokeIds.length > 0 ||
      this.state.selectedImageIds.length > 0 ||
      this.state.selectedFillIds.length > 0 ||
      this.state.selectedShapeIds.length > 0 ||
      this.state.selectedTextIds.length > 0 ||
      this.state.selectedPDFRedactionId !== null ||
      this.state.selectedPDFLoupeId !== null
    );
  }

  get hasAnySelectionOrLasso(): boolean {
    return (
      this.hasSelection ||
      this.state.selectionBoundary.length > 0 ||
      this.state.selectionLasso.length > 0 ||
      this.state.selectionMarqueeRect !== null
    );
  }

  get effectiveSelectionRotation(): number {
    const s = this.state;
    if (s.isRotating) {
      return normalizeAngle(s.selectionRotationAngle);
    }
    if (
      s.selectedStrokeIds.length === 0 &&
      s.selectedFillIds.length === 0 &&
      s.selectedShapeIds.length === 0 &&
      s.selectedTextIds.length === 0 &&
      s.selectedImageIds.length === 1
    ) {
      const img = s.placedImages.find((im) => im.id === s.selectedImageIds[0]);
      if (img) return normalizeAngle(img.rotation);
    }
    if (
      s.selectedStrokeIds.length === 0 &&
      s.selectedImageIds.length === 0 &&
      s.selectedTextIds.length === 0 &&
      s.selectedShapeIds.length === 1 &&
      this.onlyGroupedFillsForSingleShape(s.selectedShapeIds[0])
    ) {
      const sh = s.shapes.find((x) => x.id === s.selectedShapeIds[0]);
      if (sh && !isLineLikeShape(sh.kind)) return normalizeAngle(sh.rotation);
    }
    if (
      s.selectedStrokeIds.length === 0 &&
      s.selectedFillIds.length === 0 &&
      s.selectedImageIds.length === 0 &&
      s.selectedShapeIds.length === 0 &&
      s.selectedTextIds.length === 1
    ) {
      const lbl = s.textLabels.find((x) => x.id === s.selectedTextIds[0]);
      if (lbl) return normalizeAngle(lbl.rotation);
    }
    return normalizeAngle(s.selectionRotationAngle);
  }

  get canResetSelectionRotation(): boolean {
    if (Math.abs(this.effectiveSelectionRotation) > 0.001) return true;
    const selImgSet = new Set(this.state.selectedImageIds);
    for (const img of this.state.placedImages) {
      if (selImgSet.has(img.id) && Math.abs(normalizeAngle(img.rotation)) > 0.001) return true;
    }
    const selShSet = new Set(this.state.selectedShapeIds);
    for (const sh of this.state.shapes) {
      if (selShSet.has(sh.id) && !isLineLikeShape(sh.kind) && Math.abs(normalizeAngle(sh.rotation)) > 0.001) {
        return true;
      }
    }
    const selTxtSet = new Set(this.state.selectedTextIds);
    for (const lbl of this.state.textLabels) {
      if (selTxtSet.has(lbl.id) && Math.abs(normalizeAngle(lbl.rotation)) > 0.001) return true;
    }
    return false;
  }

  get activeRotationLabel(): string {
    let deg = Math.round((this.effectiveSelectionRotation * 180) / Math.PI);
    if (deg === -180) deg = 180;
    if (Object.is(deg, -0)) deg = 0;
    return `${deg}°`;
  }

  // MARK: - Configurable Toolbar

  get unpinnedToolbarItems(): ToolbarItemID[] {
    const pinned = new Set(this.state.pinnedToolbarItems);
    return ALL_TOOLBAR_ITEMS.filter((id) => !pinned.has(id));
  }

  pinToolbarItem(item: ToolbarItemID, before?: ToolbarItemID): void {
    if (item === before) return;
    const next = this.state.pinnedToolbarItems.filter((x) => x !== item);
    if (before) {
      const idx = next.indexOf(before);
      if (idx >= 0) next.splice(idx, 0, item);
      else next.push(item);
    } else {
      next.push(item);
    }
    this.emit({ pinnedToolbarItems: next });
    this.persistToolbarLayout();
  }

  unpinToolbarItem(item: ToolbarItemID): void {
    this.emit({ pinnedToolbarItems: this.state.pinnedToolbarItems.filter((x) => x !== item) });
    this.persistToolbarLayout();
  }

  applyToolbarPreset(presetId: ToolbarPresetID): void {
    const preset = TOOLBAR_PRESETS[presetId];
    if (!preset) return;
    this.emit({ pinnedToolbarItems: [...preset.items] });
    this.persistToolbarLayout();
  }

  resetToolbarLayout(): void {
    this.emit({
      pinnedToolbarItems: [...DEFAULT_PINNED_TOOLBAR_ITEMS],
      appSettings: { ...this.state.appSettings, toolbarDockEdge: 'top' },
    });
    this.persistSettings();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(TOOLBAR_KEY);
      } catch {
        // ignore
      }
    }
  }

  // MARK: - Tools & Settings

  selectTool(tool: Tool): void {
    if (this.state.isEditingText) this.commitTextEditing();
    const prev = this.state.currentTool !== tool ? this.state.currentTool : this.state.previousTool;
    const autoAnnotate = this.state.pdfDocument ? true : this.state.isPDFAnnotationMode;
    if (!isSelectionTool(tool)) {
      this.resetSelectionRotationTracking();
      this.pendingDeselectPoint = null;
      this.emit({
        currentTool: tool,
        previousTool: prev,
        isPDFAnnotationMode: autoAnnotate,
        activePDFOverlayTool: 'none',
        activePDFRedactionDrag: null,
        selectionMarqueeRect: null,
        editingShapeLabelId: null,
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectedPDFRedactionId: null,
        selectedPDFLoupeId: null,
        selectionBoundary: [],
        selectionLasso: [],
        showQuickMenu: false,
      });
    } else {
      this.emit({
        currentTool: tool,
        previousTool: prev,
        lastSelectionTool: tool as 'pointer' | 'select',
        isPDFAnnotationMode: autoAnnotate,
        activePDFOverlayTool: 'none',
        activePDFRedactionDrag: null,
        editingShapeLabelId: null,
        showQuickMenu: false,
      });
    }
    this.persistSettings();
  }

  toggleEraserFromStylus(): void {
    if (this.state.currentTool === 'eraser') {
      const target = this.state.previousTool === 'eraser' ? 'pen' : this.state.previousTool;
      this.selectTool(target);
    } else {
      const prior = this.state.currentTool;
      const target: EraseTarget =
        prior === 'pen' ? 'pen' : prior === 'sharpie' ? 'sharpie' : prior === 'fill' ? 'fill' : 'all';
      this.selectTool('eraser');
      this.setEraserSettings({ eraseTarget: target });
    }
  }

  selectPenPreset(index: number): void {
    if (index < 0 || index >= this.penPresets.length) return;
    const color = this.penPresets[index];
    this.emit({
      penPresetIndex: index,
      penSettings: {
        ...this.state.penSettings,
        ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
      },
    });
    this.persistSettings();
  }

  updatePenPresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const nextPresets = (isDark ? this.state.penSettings.darkPresets : this.state.penSettings.lightPresets).map(
      (c, i) => (i === index ? color : c)
    );
    this.emit(
      {
        penSettings: {
          ...this.state.penSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.penPresetIndex === index
            ? isDark
              ? { darkColor: color }
              : { lightColor: color }
            : {}),
        },
      },
      true
    );
    this.persistSettings();
  }

  setPenThickness(thickness: number): void {
    this.emit({ penSettings: { ...this.state.penSettings, thickness } });
    this.persistSettings();
  }

  selectSharpiePreset(index: number): void {
    if (index < 0 || index >= this.sharpiePresets.length) return;
    const color = this.sharpiePresets[index];
    this.emit({
      sharpiePresetIndex: index,
      sharpieSettings: {
        ...this.state.sharpieSettings,
        ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
      },
    });
    this.persistSettings();
  }

  updateSharpiePresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const nextPresets = (
      isDark ? this.state.sharpieSettings.darkPresets : this.state.sharpieSettings.lightPresets
    ).map((c, i) => (i === index ? color : c));
    this.emit(
      {
        sharpieSettings: {
          ...this.state.sharpieSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.sharpiePresetIndex === index
            ? isDark
              ? { darkColor: color }
              : { lightColor: color }
            : {}),
        },
      },
      true
    );
    this.persistSettings();
  }

  setSharpieThickness(thickness: number): void {
    this.emit({ sharpieSettings: { ...this.state.sharpieSettings, thickness } });
    this.persistSettings();
  }

  selectHighlighterPreset(index: number): void {
    if (index < 0 || index >= this.highlighterPresets.length) return;
    const color = this.highlighterPresets[index];
    this.emit({
      highlighterPresetIndex: index,
      highlighterSettings: {
        ...this.state.highlighterSettings,
        ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
      },
    });
    this.persistSettings();
  }

  updateHighlighterPresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const opaque: CodableColor = { r: color.r, g: color.g, b: color.b, a: 1 };
    const nextPresets = (
      isDark ? this.state.highlighterSettings.darkPresets : this.state.highlighterSettings.lightPresets
    ).map((c, i) => (i === index ? opaque : c));
    this.emit(
      {
        highlighterSettings: {
          ...this.state.highlighterSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.highlighterPresetIndex === index
            ? isDark
              ? { darkColor: opaque }
              : { lightColor: opaque }
            : {}),
        },
      },
      true
    );
    this.persistSettings();
  }

  setHighlighterThickness(thickness: number): void {
    this.emit({ highlighterSettings: { ...this.state.highlighterSettings, thickness } });
    this.persistSettings();
  }

  setHighlighterOpacity(opacity: number): void {
    const clamped = Math.max(0.15, Math.min(0.75, opacity));
    this.emit({ highlighterSettings: { ...this.state.highlighterSettings, opacity: clamped } });
    this.persistSettings();
  }

  cycleHighlighterOpacity(): void {
    const opts = this.state.highlighterSettings.opacityOptions;
    const cur = this.state.highlighterSettings.opacity;
    const idx = opts.findIndex((v) => Math.abs(v - cur) < 0.02);
    const next = opts[(idx + 1) % opts.length] ?? opts[0];
    this.setHighlighterOpacity(next);
  }

  selectFillPreset(index: number): void {
    if (index < 0 || index >= this.fillPresets.length) return;
    const color = this.fillPresets[index];
    this.emit({
      fillPresetIndex: index,
      fillSettings: {
        ...this.state.fillSettings,
        ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
      },
    });
    this.persistSettings();
  }

  updateFillPresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const nextPresets = (
      isDark ? this.state.fillSettings.darkPresets : this.state.fillSettings.lightPresets
    ).map((c, i) => (i === index ? color : c));
    this.emit(
      {
        fillSettings: {
          ...this.state.fillSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.fillPresetIndex === index
            ? isDark
              ? { darkColor: color }
              : { lightColor: color }
            : {}),
        },
      },
      true
    );
    this.persistSettings();
  }

  setFillOpacity(opacity: number): void {
    this.emit({ fillSettings: { ...this.state.fillSettings, opacity } });
    this.persistSettings();
  }

  cycleFillOpacity(): void {
    const opts = this.state.fillSettings.opacityOptions;
    const cur = this.state.fillSettings.opacity;
    const idx = opts.findIndex((v) => Math.abs(v - cur) < 0.01);
    const next = opts[(idx + 1) % opts.length];
    this.emit({ fillSettings: { ...this.state.fillSettings, opacity: next } });
    this.persistSettings();
  }

  setFillGapTolerance(gapTolerance: number): void {
    this.emit({ fillSettings: { ...this.state.fillSettings, gapTolerance } });
    this.persistSettings();
  }

  cycleFillGapTolerance(): void {
    const cur = this.state.fillSettings.gapTolerance;
    const next = cur < 1.0 ? 2.5 : cur < 4.0 ? 5.0 : 0;
    this.emit({ fillSettings: { ...this.state.fillSettings, gapTolerance: next } });
    this.persistSettings();
  }

  toggleFillOverlapMode(): void {
    const next: FillOverlapMode =
      this.state.fillSettings.overlapMode === 'replace' ? 'blend' : 'replace';
    this.emit({ fillSettings: { ...this.state.fillSettings, overlapMode: next } });
    this.persistSettings();
  }

  toggleFillAutoClose(): void {
    const cur = this.state.fillSettings.autoCloseDrawnShape !== false;
    this.emit({ fillSettings: { ...this.state.fillSettings, autoCloseDrawnShape: !cur } });
    this.persistSettings();
  }

  toggleFillDrawOutline(): void {
    const cur = this.state.fillSettings.drawOutline !== false;
    this.emit({ fillSettings: { ...this.state.fillSettings, drawOutline: !cur } });
    this.persistSettings();
  }

  setFillSettings(patch: Partial<FillSettings>): void {
    this.emit({ fillSettings: { ...this.state.fillSettings, ...patch } }, true);
    this.persistSettings();
  }

  setEraserSettings(patch: Partial<EraserSettings>): void {
    this.emit({ eraserSettings: { ...this.state.eraserSettings, ...patch } });
    this.persistSettings();
  }

  cycleEraseTarget(): void {
    const order: EraseTarget[] = ['all', 'pen', 'sharpie', 'highlighter', 'fill'];
    const idx = order.indexOf(this.state.eraserSettings.eraseTarget);
    this.setEraserSettings({ eraseTarget: order[(idx + 1) % order.length] });
  }

  setEraserMode(mode: EraserMode): void {
    this.setEraserSettings({ mode });
  }

  selectShapePreset(index: number): void {
    if (index < 0 || index >= this.shapePresets.length) return;
    const color = this.shapePresets[index];
    this.emit({
      shapePresetIndex: index,
      shapeSettings: {
        ...this.state.shapeSettings,
        ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
      },
    });
    this.persistSettings();
  }

  updateShapePresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const nextPresets = (
      isDark ? this.state.shapeSettings.darkPresets : this.state.shapeSettings.lightPresets
    ).map((c, i) => (i === index ? color : c));
    this.emit(
      {
        shapeSettings: {
          ...this.state.shapeSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.shapePresetIndex === index
            ? isDark
              ? { darkColor: color }
              : { lightColor: color }
            : {}),
        },
      },
      true
    );
    this.persistSettings();
  }

  setShapeSettings(patch: Partial<ShapeSettings>): void {
    this.emit({ shapeSettings: { ...this.state.shapeSettings, ...patch } });
    this.persistSettings();
  }

  setShapeKind(kind: ShapeKind): void {
    if (kind === 'line') {
      this.setShapeSettings({ kind, startArrowhead: 'none', endArrowhead: 'none' });
      return;
    }
    if (kind === 'arrow') {
      const ss = this.state.shapeSettings;
      const curStart = ss.startArrowhead ?? 'none';
      const curEnd = ss.endArrowhead ?? 'none';
      if (curStart === 'none' && curEnd === 'none') {
        this.setShapeSettings({ kind, endArrowhead: 'arrow' });
        return;
      }
    }
    this.setShapeSettings({ kind });
  }

  setEditingTextSelection(start: number, end: number): void {
    this.state.editingTextSelection = { start, end };
  }

  get activeTextFontSize(): number {
    if (this.state.isEditingText) return this.state.editingTextFontSize;
    if (this.state.selectedTextIds.length > 0) {
      const lbl = this.state.textLabels.find((l) => l.id === this.state.selectedTextIds[0]);
      if (lbl) return lbl.fontSize;
    }
    return this.state.textSettings.fontSize;
  }

  get activeTextIsBold(): boolean {
    if (this.state.isEditingText) return this.state.editingTextIsBold;
    if (this.state.selectedTextIds.length > 0) {
      const lbl = this.state.textLabels.find((l) => l.id === this.state.selectedTextIds[0]);
      if (lbl) return lbl.isBold;
    }
    return this.state.textSettings.isBold;
  }

  selectTextPreset(index: number): void {
    if (index < 0 || index >= this.textPresets.length) return;
    const color = this.textPresets[index];
    const nextSettings: TextSettings = {
      ...this.state.textSettings,
      ...(this.state.appSettings.isDarkMode ? { darkColor: color } : { lightColor: color }),
    };

    if (this.state.isEditingText) {
      const sel = this.state.editingTextSelection;
      if (sel.end > sel.start) {
        const res = applyColorTag(this.state.editingTextDraft, sel.start, sel.end, index);
        this.emit({
          textPresetIndex: index,
          textSettings: nextSettings,
          editingTextDraft: res.text,
          editingTextSelection: { start: res.selectionStart, end: res.selectionEnd },
          editingTextSelectionRevision: this.state.editingTextSelectionRevision + 1,
        });
      } else {
        this.emit({
          textPresetIndex: index,
          textSettings: nextSettings,
          editingTextPresetIndex: index,
          editingTextColor: { ...color },
        });
      }
      this.persistSettings();
      return;
    }

    if (this.state.selectedTextIds.length > 0) {
      const selSet = new Set(this.state.selectedTextIds);
      this.recordUndo();
      this.emit(
        {
          textPresetIndex: index,
          textSettings: nextSettings,
          textLabels: this.state.textLabels.map((l) =>
            selSet.has(l.id) ? { ...l, color: { ...color }, presetIndex: index } : l
          ),
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
      this.persistSettings();
      return;
    }

    this.emit({
      textPresetIndex: index,
      textSettings: nextSettings,
    });
    this.persistSettings();
  }

  updateTextPresetColor(index: number, color: CodableColor): void {
    const isDark = this.state.appSettings.isDarkMode;
    const nextPresets = (
      isDark ? this.state.textSettings.darkPresets : this.state.textSettings.lightPresets
    ).map((c, i) => (i === index ? color : c));
    this.emit(
      {
        textSettings: {
          ...this.state.textSettings,
          ...(isDark ? { darkPresets: nextPresets } : { lightPresets: nextPresets }),
          ...(this.state.textPresetIndex === index
            ? isDark
              ? { darkColor: color }
              : { lightColor: color }
            : {}),
        },
        ...(this.state.isEditingText && this.state.editingTextPresetIndex === index
          ? { editingTextColor: { ...color } }
          : {}),
      },
      true
    );
    this.persistSettings();
  }

  setTextFontSize(fontSize: number): void {
    if (!this.state.isEditingText && this.state.selectedTextIds.length > 0) {
      const selSet = new Set(this.state.selectedTextIds);
      this.recordUndo();
      this.emit(
        {
          textSettings: { ...this.state.textSettings, fontSize },
          textLabels: this.state.textLabels.map((l) =>
            selSet.has(l.id) ? { ...l, fontSize } : l
          ),
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
      this.persistSettings();
      return;
    }
    this.emit({
      textSettings: { ...this.state.textSettings, fontSize },
      ...(this.state.isEditingText ? { editingTextFontSize: fontSize } : {}),
    });
    this.persistSettings();
  }

  get exportIsDarkMode(): boolean {
    return this.state.appSettings.exportThemeMode === 'alwaysLight'
      ? false
      : this.state.appSettings.isDarkMode;
  }

  get exportIsWarmPaper(): boolean {
    return this.state.appSettings.exportThemeMode === 'alwaysLight'
      ? false
      : this.exportIsDarkMode
        ? false
        : this.state.appSettings.isWarmPaper;
  }

  get exportPresets() {
    const dark = this.exportIsDarkMode;
    return {
      penPresets: dark ? this.state.penSettings.darkPresets : this.state.penSettings.lightPresets,
      sharpiePresets: dark
        ? this.state.sharpieSettings.darkPresets
        : this.state.sharpieSettings.lightPresets,
      highlighterPresets: dark
        ? this.state.highlighterSettings.darkPresets
        : this.state.highlighterSettings.lightPresets,
      fillPresets: dark ? this.state.fillSettings.darkPresets : this.state.fillSettings.lightPresets,
      shapePresets: dark
        ? this.state.shapeSettings.darkPresets
        : this.state.shapeSettings.lightPresets,
      textPresets: dark ? this.state.textSettings.darkPresets : this.state.textSettings.lightPresets,
    };
  }

  cycleCanvasBackground(): void {
    const order: CanvasBackground[] = ['none', 'grid', 'dots', 'ruled'];
    const idx = order.indexOf(this.state.appSettings.canvasBackground);
    this.setCanvasBackground(order[(idx + 1) % order.length]);
  }

  get selectedImagesHaveBorder(): boolean {
    if (this.state.selectedImageIds.length === 0) return false;
    const set = new Set(this.state.selectedImageIds);
    return this.state.placedImages.filter((i) => set.has(i.id)).every((i) => Boolean(i.hasBorder));
  }

  get selectedImagesHaveBlurEdges(): boolean {
    if (this.state.selectedImageIds.length === 0) return false;
    const set = new Set(this.state.selectedImageIds);
    return this.state.placedImages.filter((i) => set.has(i.id)).every((i) => Boolean(i.blurEdges));
  }

  get selectedImageCaption(): string {
    const firstId = this.state.selectedImageIds[0];
    if (!firstId) return '';
    return this.state.placedImages.find((i) => i.id === firstId)?.caption ?? '';
  }

  toggleSelectedImagesBorder(): void {
    if (this.state.selectedImageIds.length === 0) return;
    const set = new Set(this.state.selectedImageIds);
    const next = !this.selectedImagesHaveBorder;
    this.recordUndo();
    this.emit(
      {
        placedImages: this.state.placedImages.map((img) =>
          set.has(img.id) ? { ...img, hasBorder: next } : img
        ),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  toggleSelectedImagesBlurEdges(): void {
    if (this.state.selectedImageIds.length === 0) return;
    const set = new Set(this.state.selectedImageIds);
    const next = !this.selectedImagesHaveBlurEdges;
    this.recordUndo();
    this.emit(
      {
        placedImages: this.state.placedImages.map((img) =>
          set.has(img.id) ? { ...img, blurEdges: next } : img
        ),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  setSelectedImagesCaption(caption: string): void {
    if (this.state.selectedImageIds.length === 0) return;
    const set = new Set(this.state.selectedImageIds);
    const trimmed = caption.trim();
    this.recordUndo();
    this.emit(
      {
        placedImages: this.state.placedImages.map((img) =>
          set.has(img.id) ? { ...img, caption: trimmed || undefined } : img
        ),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  toggleTextBold(): void {
    if (
      this.state.isEditingText &&
      this.state.editingTextSelection.end > this.state.editingTextSelection.start
    ) {
      this.applyTextMarkdownFormat('**', '**');
      return;
    }
    const nextBold = !this.activeTextIsBold;
    if (!this.state.isEditingText && this.state.selectedTextIds.length > 0) {
      const selSet = new Set(this.state.selectedTextIds);
      this.recordUndo();
      this.emit(
        {
          textSettings: { ...this.state.textSettings, isBold: nextBold },
          textLabels: this.state.textLabels.map((l) =>
            selSet.has(l.id) ? { ...l, isBold: nextBold } : l
          ),
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
      this.persistSettings();
      return;
    }
    this.emit({
      textSettings: { ...this.state.textSettings, isBold: nextBold },
      ...(this.state.isEditingText ? { editingTextIsBold: nextBold } : {}),
    });
    this.persistSettings();
  }

  applyTextMarkdownFormat(open: string, close: string): void {
    if (!this.state.isEditingText) return;
    const sel = this.state.editingTextSelection;
    const res = toggleMarkdownWrap(this.state.editingTextDraft, sel.start, sel.end, open, close);
    this.emit({
      editingTextDraft: res.text,
      editingTextSelection: { start: res.selectionStart, end: res.selectionEnd },
      editingTextSelectionRevision: this.state.editingTextSelectionRevision + 1,
    });
  }

  // MARK: - Shapes, Smart Connectors & Text Creation

  findConnectorSnapTarget(
    point: Point,
    scale = 1,
    excludingShapeId?: string,
    otherEndpoint?: Point
  ): ConnectorSnapTarget | null {
    const snapRadius = 18 / Math.max(scale, 0.25);
    const snapRadiusSq = snapRadius * snapRadius;
    let bestTarget: ConnectorSnapTarget | null = null;
    let bestDistSq = snapRadiusSq;

    for (const sh of this.state.shapes) {
      if (isLineLikeShape(sh.kind)) continue;
      if (excludingShapeId && sh.id === excludingShapeId) continue;
      const box = shapeRotatedBoundingBox(sh);
      if (
        point.x < box.x - snapRadius ||
        point.x > box.x + box.width + snapRadius ||
        point.y < box.y - snapRadius ||
        point.y > box.y + box.height + snapRadius
      ) {
        continue;
      }
      for (const anchor of CONNECTOR_EDGE_ANCHORS) {
        const ap = shapeAnchorPoint(sh, anchor);
        const dSq = distanceSquared(point, ap);
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          bestTarget = { shapeId: sh.id, anchor, point: ap };
        }
      }
    }
    if (bestTarget) return bestTarget;

    const reference = otherEndpoint ?? point;
    for (let i = this.state.shapes.length - 1; i >= 0; i--) {
      const sh = this.state.shapes[i];
      if (isLineLikeShape(sh.kind)) continue;
      if (excludingShapeId && sh.id === excludingShapeId) continue;
      if (!shapeContainsInteriorPoint(sh, point, 4)) continue;
      let closestAnchor: ConnectorAnchor = 'top';
      let closestPoint = shapeAnchorPoint(sh, 'top');
      let minDistSq = Infinity;
      for (const anchor of CONNECTOR_EDGE_ANCHORS) {
        const ap = shapeAnchorPoint(sh, anchor);
        const dSq = distanceSquared(reference, ap);
        if (dSq < minDistSq) {
          minDistSq = dSq;
          closestAnchor = anchor;
          closestPoint = ap;
        }
      }
      return { shapeId: sh.id, anchor: closestAnchor, point: closestPoint };
    }
    return null;
  }

  activeQuickConnectHandles(scale = 1): QuickConnectHandle[] {
    if (
      !isSelectionTool(this.state.currentTool) ||
      this.isMoving ||
      this.isResizing ||
      this.state.isRotating ||
      this.state.isQuickConnecting ||
      this.state.selectedShapeIds.length !== 1 ||
      this.state.selectedStrokeIds.length > 0 ||
      this.state.selectedImageIds.length > 0 ||
      this.state.selectedTextIds.length > 0 ||
      !this.onlyGroupedFillsForSingleShape(this.state.selectedShapeIds[0])
    ) {
      return [];
    }
    const id = this.state.selectedShapeIds[0];
    const sh = this.state.shapes.find((x) => x.id === id && !isLineLikeShape(x.kind));
    if (!sh) return [];
    return shapeQuickConnectHandles(sh, scale);
  }

  hitTestQuickConnectHandle(point: Point, scale = 1): QuickConnectHandle | null {
    const handles = this.activeQuickConnectHandles(scale);
    if (handles.length === 0) return null;
    const hitRadius = Math.max(11, 13 / Math.max(scale, 0.25));
    const hitRadiusSq = hitRadius * hitRadius;
    for (const h of handles) {
      if (distanceSquared(point, h.handlePoint) <= hitRadiusSq) {
        return h;
      }
    }
    return null;
  }

  beginQuickConnect(handle: QuickConnectHandle, point: Point, scale = 1): void {
    const ss = this.state.shapeSettings;
    const connectorKind: ShapeKind = ss.kind === 'line' ? 'line' : 'arrow';
    const startArrow: ConnectorArrowhead = ss.startArrowhead ?? 'none';
    let endArrow: ConnectorArrowhead =
      ss.endArrowhead ?? (connectorKind === 'arrow' ? 'arrow' : 'none');
    if (connectorKind === 'arrow' && startArrow === 'none' && endArrow === 'none') {
      endArrow = 'arrow';
    }
    const snapEnd = this.findConnectorSnapTarget(point, scale, handle.shapeId, handle.anchorPoint);
    this.emit({
      isQuickConnecting: true,
      activeSnapTarget: snapEnd,
      currentShape: {
        id: generateId(),
        kind: connectorKind,
        start: { ...handle.anchorPoint },
        end: snapEnd ? { ...snapEnd.point } : { ...point },
        color: { ...this.activeShapeColor },
        presetIndex: this.state.shapePresetIndex,
        lineWidth: ss.lineWidth,
        isFilled: false,
        rotation: 0,
        connectorStyle: ss.connectorStyle ?? 'straight',
        startBinding: { shapeId: handle.shapeId, anchor: handle.anchor },
        endBinding: snapEnd ? { shapeId: snapEnd.shapeId, anchor: snapEnd.anchor } : null,
        startArrowhead: startArrow,
        endArrowhead: endArrow,
        strokeDash: ss.strokeDash ?? 'solid',
      },
      showQuickMenu: false,
    });
  }

  private resolveBoundConnectors(shapes: CanvasShape[]): CanvasShape[] {
    let hasAnyBinding = false;
    for (const sh of shapes) {
      if (isLineLikeShape(sh.kind) && (sh.startBinding || sh.endBinding)) {
        hasAnyBinding = true;
        break;
      }
    }
    if (!hasAnyBinding) return shapes;

    const targets = new Map<string, CanvasShape>();
    for (const sh of shapes) {
      if (!isLineLikeShape(sh.kind)) targets.set(sh.id, sh);
    }

    let changed = false;
    const updated = shapes.map((sh) => {
      if (!isLineLikeShape(sh.kind) || (!sh.startBinding && !sh.endBinding)) return sh;
      let start = sh.start;
      let end = sh.end;
      let startBinding = sh.startBinding ?? null;
      let endBinding = sh.endBinding ?? null;
      let localChanged = false;

      if (startBinding) {
        const target = targets.get(startBinding.shapeId);
        if (target) {
          const nextStart = shapeAnchorPoint(target, startBinding.anchor);
          if (Math.abs(nextStart.x - start.x) > 0.01 || Math.abs(nextStart.y - start.y) > 0.01) {
            start = nextStart;
            localChanged = true;
          }
        } else {
          startBinding = null;
          localChanged = true;
        }
      }
      if (endBinding) {
        const target = targets.get(endBinding.shapeId);
        if (target) {
          const nextEnd = shapeAnchorPoint(target, endBinding.anchor);
          if (Math.abs(nextEnd.x - end.x) > 0.01 || Math.abs(nextEnd.y - end.y) > 0.01) {
            end = nextEnd;
            localChanged = true;
          }
        } else {
          endBinding = null;
          localChanged = true;
        }
      }
      if (!localChanged) return sh;
      changed = true;
      return { ...sh, start, end, startBinding, endBinding };
    });
    return changed ? updated : shapes;
  }

  get hasSelectedConnectors(): boolean {
    const sel = new Set(this.state.selectedShapeIds);
    return this.state.shapes.some((sh) => sel.has(sh.id) && isLineLikeShape(sh.kind));
  }

  get activeSelectedConnectorStyle(): ConnectorStyle | null {
    const sel = new Set(this.state.selectedShapeIds);
    const styles = new Set<ConnectorStyle>();
    for (const sh of this.state.shapes) {
      if (sel.has(sh.id) && isLineLikeShape(sh.kind)) {
        styles.add(sh.connectorStyle ?? 'straight');
      }
    }
    return styles.size === 1 ? Array.from(styles)[0] : null;
  }

  setSelectedConnectorsStyle(style: ConnectorStyle): void {
    if (!this.hasSelectedConnectors) return;
    this.recordUndo();
    const sel = new Set(this.state.selectedShapeIds);
    const nextShapes = this.state.shapes.map((sh) =>
      sel.has(sh.id) && isLineLikeShape(sh.kind) ? { ...sh, connectorStyle: style } : sh
    );
    this.emit(
      {
        shapes: nextShapes,
        shapeSettings: { ...this.state.shapeSettings, connectorStyle: style },
        ...this.syncUndoFlags(),
      },
      true
    );
    this.persistSettings();
    this.scheduleAutoSave();
  }

  get activeSelectedStartArrowhead(): ConnectorArrowhead | null {
    const sel = new Set(this.state.selectedShapeIds);
    const caps = new Set<ConnectorArrowhead>();
    for (const sh of this.state.shapes) {
      if (sel.has(sh.id) && isLineLikeShape(sh.kind)) {
        caps.add(effectiveStartArrowhead(sh));
      }
    }
    return caps.size === 1 ? Array.from(caps)[0] : null;
  }

  get activeSelectedEndArrowhead(): ConnectorArrowhead | null {
    const sel = new Set(this.state.selectedShapeIds);
    const caps = new Set<ConnectorArrowhead>();
    for (const sh of this.state.shapes) {
      if (sel.has(sh.id) && isLineLikeShape(sh.kind)) {
        caps.add(effectiveEndArrowhead(sh));
      }
    }
    return caps.size === 1 ? Array.from(caps)[0] : null;
  }

  get activeSelectedStrokeDash(): StrokeDashStyle | null {
    const sel = new Set(this.state.selectedShapeIds);
    const dashes = new Set<StrokeDashStyle>();
    for (const sh of this.state.shapes) {
      if (sel.has(sh.id) && isLineLikeShape(sh.kind)) {
        dashes.add(sh.strokeDash ?? 'solid');
      }
    }
    return dashes.size === 1 ? Array.from(dashes)[0] : null;
  }

  setSelectedConnectorArrowheads(
    start?: ConnectorArrowhead,
    end?: ConnectorArrowhead
  ): void {
    if (!this.hasSelectedConnectors) return;
    if (start === undefined && end === undefined) return;
    this.recordUndo();
    const sel = new Set(this.state.selectedShapeIds);
    const nextShapes = this.state.shapes.map((sh) => {
      if (!sel.has(sh.id) || !isLineLikeShape(sh.kind)) return sh;
      return {
        ...sh,
        startArrowhead: start !== undefined ? start : effectiveStartArrowhead(sh),
        endArrowhead: end !== undefined ? end : effectiveEndArrowhead(sh),
      };
    });
    this.emit(
      {
        shapes: nextShapes,
        shapeSettings: {
          ...this.state.shapeSettings,
          ...(start !== undefined ? { startArrowhead: start } : {}),
          ...(end !== undefined ? { endArrowhead: end } : {}),
        },
        ...this.syncUndoFlags(),
      },
      true
    );
    this.persistSettings();
    this.scheduleAutoSave();
  }

  cycleSelectedStartArrowhead(): void {
    if (!this.hasSelectedConnectors) return;
    const cur = this.activeSelectedStartArrowhead ?? 'none';
    const idx = CONNECTOR_ARROWHEADS.indexOf(cur);
    const next = CONNECTOR_ARROWHEADS[(idx + 1) % CONNECTOR_ARROWHEADS.length];
    this.setSelectedConnectorArrowheads(next, undefined);
  }

  cycleSelectedEndArrowhead(): void {
    if (!this.hasSelectedConnectors) return;
    const cur = this.activeSelectedEndArrowhead ?? 'none';
    const idx = CONNECTOR_ARROWHEADS.indexOf(cur);
    const next = CONNECTOR_ARROWHEADS[(idx + 1) % CONNECTOR_ARROWHEADS.length];
    this.setSelectedConnectorArrowheads(undefined, next);
  }

  swapSelectedConnectorDirection(): void {
    if (!this.hasSelectedConnectors) return;
    this.recordUndo();
    const sel = new Set(this.state.selectedShapeIds);
    const nextShapes = this.state.shapes.map((sh) => {
      if (!sel.has(sh.id) || !isLineLikeShape(sh.kind)) return sh;
      const curStart = effectiveStartArrowhead(sh);
      const curEnd = effectiveEndArrowhead(sh);
      return {
        ...sh,
        startArrowhead: curEnd,
        endArrowhead: curStart,
      };
    });
    const firstSwapped = nextShapes.find((sh) => sel.has(sh.id) && isLineLikeShape(sh.kind));
    this.emit(
      {
        shapes: nextShapes,
        ...(firstSwapped
          ? {
              shapeSettings: {
                ...this.state.shapeSettings,
                startArrowhead: effectiveStartArrowhead(firstSwapped),
                endArrowhead: effectiveEndArrowhead(firstSwapped),
              },
            }
          : {}),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.persistSettings();
    this.scheduleAutoSave();
  }

  setSelectedStrokeDash(dash: StrokeDashStyle): void {
    if (!this.hasSelectedConnectors) return;
    this.recordUndo();
    const sel = new Set(this.state.selectedShapeIds);
    const nextShapes = this.state.shapes.map((sh) =>
      sel.has(sh.id) && isLineLikeShape(sh.kind) ? { ...sh, strokeDash: dash } : sh
    );
    this.emit(
      {
        shapes: nextShapes,
        shapeSettings: { ...this.state.shapeSettings, strokeDash: dash },
        ...this.syncUndoFlags(),
      },
      true
    );
    this.persistSettings();
    this.scheduleAutoSave();
  }

  cycleSelectedStrokeDash(): void {
    if (!this.hasSelectedConnectors) return;
    const cur = this.activeSelectedStrokeDash ?? 'solid';
    const idx = STROKE_DASH_STYLES.indexOf(cur);
    const next = STROKE_DASH_STYLES[(idx + 1) % STROKE_DASH_STYLES.length];
    this.setSelectedStrokeDash(next);
  }

  get selectedSingleShape(): CanvasShape | null {
    const s = this.state;
    if (
      s.selectedShapeIds.length !== 1 ||
      s.selectedStrokeIds.length > 0 ||
      s.selectedImageIds.length > 0 ||
      s.selectedTextIds.length > 0 ||
      !this.onlyGroupedFillsForSingleShape(s.selectedShapeIds[0])
    ) {
      return null;
    }
    return s.shapes.find((sh) => sh.id === s.selectedShapeIds[0]) ?? null;
  }

  get selectedShapeLabel(): string {
    if (this.state.editingShapeLabelId) {
      return (
        this.state.shapes.find((sh) => sh.id === this.state.editingShapeLabelId)?.label ?? ''
      );
    }
    return this.selectedSingleShape?.label ?? '';
  }

  openShapeLabelEditor(shapeId?: string): void {
    const targetId = shapeId ?? this.selectedSingleShape?.id ?? null;
    if (!targetId) return;
    if (!this.state.shapes.some((sh) => sh.id === targetId)) return;
    this.emit({ editingShapeLabelId: targetId, showQuickMenu: false });
  }

  closeShapeLabelEditor(): void {
    if (this.state.editingShapeLabelId !== null) {
      this.emit({ editingShapeLabelId: null });
    }
  }

  setShapeLabel(shapeId: string, text: string): void {
    const existing = this.state.shapes.find((sh) => sh.id === shapeId);
    if (!existing) return;
    const trimmed = text.trim();
    const nextLabel = trimmed.length > 0 ? trimmed : undefined;
    const curLabel = existing.label?.trim() || undefined;
    if (curLabel === nextLabel) {
      if (this.state.editingShapeLabelId === shapeId) {
        this.emit({ editingShapeLabelId: null });
      }
      return;
    }
    this.recordUndo();
    const nextShapes = this.state.shapes.map((sh) =>
      sh.id === shapeId ? { ...sh, label: nextLabel } : sh
    );
    this.emit(
      {
        shapes: nextShapes,
        ...(this.state.editingShapeLabelId === shapeId ? { editingShapeLabelId: null } : {}),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  setSelectedShapeLabel(text: string): void {
    const targetId = this.state.editingShapeLabelId ?? this.selectedSingleShape?.id ?? null;
    if (!targetId) return;
    this.setShapeLabel(targetId, text);
  }

  beginShape(point: Point, scale = 1): void {
    let activePageIdx: number | null = null;
    if (this.state.pdfDocument) {
      activePageIdx = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        point,
        this.state.currentPDFPageIndex
      );
      if (activePageIdx === null) return;
    }
    const ss = this.state.shapeSettings;
    const isLine = isLineLikeShape(ss.kind);
    const startSnap = isLine ? this.findConnectorSnapTarget(point, scale) : null;
    const startPt = startSnap ? { ...startSnap.point } : { ...point };
    this.emit({
      activeDrawingPDFPageIndex: activePageIdx,
      activeSnapTarget: startSnap,
      currentShape: {
        id: generateId(),
        kind: ss.kind,
        start: startPt,
        end: { ...startPt },
        color: { ...this.activeShapeColor },
        presetIndex: this.state.shapePresetIndex,
        lineWidth: ss.lineWidth,
        isFilled: isLine ? false : ss.isFilled,
        rotation: 0,
        connectorStyle: isLine ? (ss.connectorStyle ?? 'straight') : 'straight',
        startBinding: startSnap ? { shapeId: startSnap.shapeId, anchor: startSnap.anchor } : null,
        endBinding: null,
        ...(isLine
          ? {
              startArrowhead: ss.startArrowhead ?? 'none',
              endArrowhead: ss.endArrowhead ?? (ss.kind === 'arrow' ? 'arrow' : 'none'),
              strokeDash: ss.strokeDash ?? 'solid',
            }
          : {}),
      },
      showQuickMenu: false,
    });
  }

  updateShape(point: Point, constrain = false, scale = 1): void {
    const cur = this.state.currentShape;
    if (!cur) return;
    if (isLineLikeShape(cur.kind)) {
      const endSnap = this.findConnectorSnapTarget(
        point,
        scale,
        cur.startBinding?.shapeId,
        cur.start
      );
      if (endSnap) {
        this.emitLive({
          activeSnapTarget: endSnap,
          currentShape: {
            ...cur,
            end: { ...endSnap.point },
            endBinding: { shapeId: endSnap.shapeId, anchor: endSnap.anchor },
          },
        });
      } else {
        const end = constrain ? constrainShapeEnd(cur.start, point, cur.kind) : { ...point };
        this.emitLive({
          activeSnapTarget: null,
          currentShape: { ...cur, end, endBinding: null },
        });
      }
      return;
    }
    const end = constrain ? constrainShapeEnd(cur.start, point, cur.kind) : { ...point };
    this.emitLive({ activeSnapTarget: null, currentShape: { ...cur, end } });
  }

  endShape(): void {
    const wasQuickConnecting = this.state.isQuickConnecting;
    const cur = this.state.currentShape;
    if (!cur) {
      if (wasQuickConnecting || this.state.activeSnapTarget || this.state.activeDrawingPDFPageIndex !== null) {
        this.emit({ isQuickConnecting: false, activeSnapTarget: null, activeDrawingPDFPageIndex: null });
      }
      return;
    }
    const dx = cur.end.x - cur.start.x;
    const dy = cur.end.y - cur.start.y;
    if (Math.hypot(dx, dy) < 4) {
      this.emit({ currentShape: null, isQuickConnecting: false, activeSnapTarget: null, activeDrawingPDFPageIndex: null });
      return;
    }
    let finalShape: CanvasShape;
    if (isLineLikeShape(cur.kind)) {
      finalShape = { ...cur, start: { ...cur.start }, end: { ...cur.end }, rotation: 0, zOrder: this.nextZOrder() };
    } else {
      const r = shapeRect(cur);
      if (r.width < 4 && r.height < 4) {
        this.emit({ currentShape: null, isQuickConnecting: false, activeSnapTarget: null, activeDrawingPDFPageIndex: null });
        return;
      }
      finalShape = {
        ...cur,
        start: { x: r.x, y: r.y },
        end: { x: r.x + r.width, y: r.y + r.height },
        rotation: 0,
        zOrder: this.nextZOrder(),
      };
    }
    this.recordUndo();
    const nextPatch: Partial<DrawingState> = {
      shapes: [...this.state.shapes, finalShape],
      currentShape: null,
      activeDrawingPDFPageIndex: null,
      isQuickConnecting: false,
      activeSnapTarget: null,
      ...this.syncUndoFlags(),
    };
    if (wasQuickConnecting) {
      nextPatch.selectedStrokeIds = [];
      nextPatch.selectedImageIds = [];
      nextPatch.selectedFillIds = [];
      nextPatch.selectedTextIds = [];
      nextPatch.selectionBoundary = [];
      nextPatch.selectedShapeIds = [finalShape.id];
    }
    this.emit(nextPatch, true);
    this.scheduleAutoSave();
  }

  beginTextEditing(point: Point, existingId?: string): void {
    if (this.state.isEditingText) {
      if (existingId && this.state.editingTextId === existingId) return;
      this.commitTextEditing();
    }
    if (!existingId && this.state.pdfDocument) {
      const pageIdx = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        point,
        this.state.currentPDFPageIndex
      );
      if (pageIdx === null) return;
    }
    if (existingId) {
      const existing = this.state.textLabels.find((l) => l.id === existingId);
      if (existing) {
        const nextPresetIdx =
          existing.presetIndex >= 0 && existing.presetIndex < this.textPresets.length
            ? existing.presetIndex
            : this.state.textPresetIndex;
        this.emit({
          isEditingText: true,
          editingTextId: existing.id,
          editingTextPosition: { ...existing.position },
          editingTextDraft: existing.text,
          editingTextFontSize: existing.fontSize,
          editingTextIsBold: existing.isBold,
          editingTextPresetIndex: existing.presetIndex,
          editingTextColor: { ...existing.color },
          editingTextRotation: existing.rotation,
          editingTextSelection: { start: existing.text.length, end: existing.text.length },
          editingTextSelectionRevision: this.state.editingTextSelectionRevision + 1,
          textPresetIndex: nextPresetIdx,
          textSettings: {
            ...this.state.textSettings,
            fontSize: existing.fontSize,
            isBold: existing.isBold,
          },
          showQuickMenu: false,
        });
        return;
      }
    }
    this.emit({
      isEditingText: true,
      editingTextId: null,
      editingTextPosition: { ...point },
      editingTextDraft: '',
      editingTextFontSize: this.state.textSettings.fontSize,
      editingTextIsBold: this.state.textSettings.isBold,
      editingTextPresetIndex: this.state.textPresetIndex,
      editingTextColor: { ...this.activeTextColor },
      editingTextRotation: 0,
      editingTextSelection: { start: 0, end: 0 },
      editingTextSelectionRevision: this.state.editingTextSelectionRevision + 1,
      showQuickMenu: false,
    });
  }

  setEditingTextDraft(draft: string): void {
    if (!this.state.isEditingText) return;
    this.emit({ editingTextDraft: draft });
  }

  commitTextEditing(): void {
    if (!this.state.isEditingText) return;
    const draft = this.state.editingTextDraft;
    const trimmed = draft.trim();
    const targetId = this.state.editingTextId;
    const pos = { ...this.state.editingTextPosition };
    const fontSize = this.state.editingTextFontSize;
    const isBold = this.state.editingTextIsBold;
    const presetIndex = this.state.editingTextPresetIndex;
    const color = { ...this.state.editingTextColor };
    const rotation = this.state.editingTextRotation;

    const resetPatch: Partial<DrawingState> = {
      isEditingText: false,
      editingTextId: null,
      editingTextDraft: '',
    };

    if (targetId) {
      if (!trimmed) {
        if (this.state.textLabels.some((l) => l.id === targetId)) {
          this.recordUndo();
          this.emit(
            {
              ...resetPatch,
              textLabels: this.state.textLabels.filter((l) => l.id !== targetId),
              selectedTextIds: this.state.selectedTextIds.filter((id) => id !== targetId),
              ...this.syncUndoFlags(),
            },
            true
          );
          this.scheduleAutoSave();
          return;
        }
      } else {
        const existing = this.state.textLabels.find((l) => l.id === targetId);
        if (
          existing &&
          (existing.text !== draft ||
            existing.fontSize !== fontSize ||
            existing.isBold !== isBold ||
            existing.presetIndex !== presetIndex ||
            existing.color.r !== color.r ||
            existing.color.g !== color.g ||
            existing.color.b !== color.b)
        ) {
          this.recordUndo();
          const nextLabels = this.state.textLabels.map((l) =>
            l.id === targetId
              ? { ...l, text: draft, position: pos, fontSize, isBold, presetIndex, color, rotation }
              : l
          );
          this.emit({ ...resetPatch, textLabels: nextLabels, ...this.syncUndoFlags() }, true);
          this.scheduleAutoSave();
          return;
        }
      }
      this.emit(resetPatch, true);
      return;
    }

    if (trimmed) {
      this.recordUndo();
      const newLabel: TextLabel = {
        id: generateId(),
        text: draft,
        position: pos,
        fontSize,
        color,
        presetIndex,
        isBold,
        rotation,
        zOrder: this.nextZOrder(),
      };
      this.emit(
        {
          ...resetPatch,
          textLabels: [...this.state.textLabels, newLabel],
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
    } else {
      this.emit(resetPatch);
    }
  }

  cancelTextEditing(): void {
    if (!this.state.isEditingText) return;
    this.emit({ isEditingText: false, editingTextId: null, editingTextDraft: '' }, true);
  }

  /**
   * Discards any uncommitted in-progress stroke, shape, or lasso without pushing
   * to undo history (used on `pointercancel` palm rejection or when a 2nd finger
   * lands for pinch-zoom).
   */
  cancelActiveInteraction(): void {
    this.pendingDeselectPoint = null;
    const wasMoving = this.isMoving || this.state.isMovingSelection;
    this.isMoving = false;
    this.isResizing = false;
    this.resizeImageId = null;
    this.resizeShapeId = null;
    this.moveSnapshotTaken = false;
    this.liveMoveDelta = { dx: 0, dy: 0 };
    this.liveRotateDelta = 0;
    this.rotateSnapshotTaken = false;
    this.liveBoundConnectorIds.clear();
    const hasActive =
      wasMoving ||
      this.state.currentStroke !== null ||
      this.state.currentShape !== null ||
      this.state.activeSnapTarget !== null ||
      this.state.activeDrawingPDFPageIndex !== null ||
      this.state.isQuickConnecting ||
      this.state.selectionLasso.length > 0 ||
      this.state.fillDrawPoints.length > 0 ||
      this.state.selectionMarqueeRect !== null ||
      this.state.activePDFRedactionDrag !== null ||
      this.state.isRotating;
    if (!hasActive) return;
    this.emit({
      currentStroke: null,
      currentShape: null,
      activeSnapTarget: null,
      activeDrawingPDFPageIndex: null,
      isQuickConnecting: false,
      selectionLasso: [],
      fillDrawPoints: [],
      selectionMarqueeRect: null,
      activePDFRedactionDrag: null,
      isMovingSelection: false,
      isActivelyTransformingSelection: false,
      isRotating: false,
      selectionRotationAngle: 0,
      isRotationSnapped: false,
    });
  }

  setAppSettings(patch: Partial<AppSettings>): void {
    const next: AppSettings = { ...this.state.appSettings, ...patch };
    if (patch.canvasBackgroundSize !== undefined) {
      next.canvasBackgroundSize = clampCanvasBackgroundSize(patch.canvasBackgroundSize);
    }
    if (patch.strokeSmoothing !== undefined) {
      next.strokeSmoothing = clampStrokeSmoothing(patch.strokeSmoothing);
    }
    if (patch.themeMode !== undefined) {
      next.themeMode = patch.themeMode;
      next.isDarkMode = this.resolveDarkMode(patch.themeMode);
    } else if (patch.isDarkMode !== undefined) {
      next.themeMode = patch.isDarkMode ? 'dark' : 'light';
      next.isDarkMode = patch.isDarkMode;
    }
    if (patch.enableDiagnosticLogs !== undefined) {
      diagnosticsLogger.setEnabled(Boolean(patch.enableDiagnosticLogs));
    }
    this.emit({ appSettings: next }, true);
    this.persistSettings();
  }

  setThemeMode(mode: ThemeMode): void {
    const resolvedDark = this.resolveDarkMode(mode);
    this.setAppSettings({
      themeMode: mode,
      isDarkMode: resolvedDark,
      ...(resolvedDark ? { isWarmPaper: false } : {}),
    });
  }

  cycleThemeMode(): void {
    const cur = this.state.appSettings.themeMode;
    const next: ThemeMode = cur === 'light' ? 'dark' : cur === 'dark' ? 'system' : 'light';
    this.setThemeMode(next);
  }

  get isStylusModeActive(): boolean {
    return this.state.appSettings.pencilOnly || this.state.sessionStylusMode;
  }

  activateSessionStylusMode(): void {
    if (!this.state.sessionStylusMode) {
      this.emit({ sessionStylusMode: true });
    }
  }

  toggleStylusMode(): void {
    if (this.isStylusModeActive) {
      this.emit(
        {
          sessionStylusMode: false,
          appSettings: { ...this.state.appSettings, pencilOnly: false },
        },
        true
      );
      this.persistSettings();
    } else {
      this.setAppSettings({ pencilOnly: true });
    }
  }

  toggleDarkMode(): void {
    this.cycleThemeMode();
  }

  toggleWarmPaper(): void {
    const next = !this.state.appSettings.isWarmPaper;
    this.setAppSettings({
      isWarmPaper: next,
      ...(next && this.state.appSettings.isDarkMode ? { themeMode: 'light', isDarkMode: false } : {}),
    });
  }

  setCanvasBackground(bg: CanvasBackground): void {
    this.setAppSettings({ canvasBackground: bg });
  }

  cycleToolbarDockEdge(): void {
    const edges: ToolbarDockEdge[] = ['top', 'bottom', 'left', 'right'];
    const idx = edges.indexOf(this.state.appSettings.toolbarDockEdge);
    this.setAppSettings({ toolbarDockEdge: edges[(idx + 1) % edges.length] });
  }

  updateToolPresetColor(
    tool: 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'shape' | 'text',
    index: number,
    dark: boolean,
    color: CodableColor
  ): void {
    const updateList = (list: CodableColor[]) =>
      list.map((c, i) => (i === index ? { ...color } : c));
    const colorPatch = (activeIdx: number) =>
      activeIdx === index ? (dark ? { darkColor: { ...color } } : { lightColor: { ...color } }) : {};

    switch (tool) {
      case 'pen': {
        const s = this.state.penSettings;
        const presets = dark ? updateList(s.darkPresets) : updateList(s.lightPresets);
        this.emit(
          {
            penSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...colorPatch(this.state.penPresetIndex),
            },
          },
          true
        );
        break;
      }
      case 'sharpie': {
        const s = this.state.sharpieSettings;
        const presets = dark ? updateList(s.darkPresets) : updateList(s.lightPresets);
        this.emit(
          {
            sharpieSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...colorPatch(this.state.sharpiePresetIndex),
            },
          },
          true
        );
        break;
      }
      case 'highlighter': {
        const s = this.state.highlighterSettings;
        const opaque: CodableColor = { r: color.r, g: color.g, b: color.b, a: 1 };
        const presets = (dark ? s.darkPresets : s.lightPresets).map((c, i) => (i === index ? opaque : c));
        this.emit(
          {
            highlighterSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...(this.state.highlighterPresetIndex === index
                ? dark
                  ? { darkColor: opaque }
                  : { lightColor: opaque }
                : {}),
            },
          },
          true
        );
        break;
      }
      case 'fill': {
        const s = this.state.fillSettings;
        const presets = dark ? updateList(s.darkPresets) : updateList(s.lightPresets);
        this.emit(
          {
            fillSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...colorPatch(this.state.fillPresetIndex),
            },
          },
          true
        );
        break;
      }
      case 'shape': {
        const s = this.state.shapeSettings;
        const presets = dark ? updateList(s.darkPresets) : updateList(s.lightPresets);
        this.emit(
          {
            shapeSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...colorPatch(this.state.shapePresetIndex),
            },
          },
          true
        );
        break;
      }
      case 'text': {
        const s = this.state.textSettings;
        const presets = dark ? updateList(s.darkPresets) : updateList(s.lightPresets);
        this.emit(
          {
            textSettings: {
              ...s,
              ...(dark ? { darkPresets: presets } : { lightPresets: presets }),
              ...colorPatch(this.state.textPresetIndex),
            },
          },
          true
        );
        break;
      }
    }
    this.persistSettings();
  }

  resetToolPresets(
    tool: 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'shape' | 'text',
    dark: boolean
  ): void {
    const freshList = () => {
      switch (tool) {
        case 'pen':
          return (dark ? defaultPenSettings().darkPresets : defaultPenSettings().lightPresets).map((c) => ({ ...c }));
        case 'sharpie':
          return (dark ? defaultSharpieSettings().darkPresets : defaultSharpieSettings().lightPresets).map((c) => ({ ...c }));
        case 'highlighter':
          return (dark ? defaultHighlighterSettings().darkPresets : defaultHighlighterSettings().lightPresets).map((c) => ({ ...c }));
        case 'fill':
          return (dark ? defaultFillSettings().darkPresets : defaultFillSettings().lightPresets).map((c) => ({ ...c }));
        case 'shape':
          return (dark ? defaultShapeSettings().darkPresets : defaultShapeSettings().lightPresets).map((c) => ({ ...c }));
        case 'text':
          return (dark ? defaultTextSettings().darkPresets : defaultTextSettings().lightPresets).map((c) => ({ ...c }));
      }
    };
    const presets = freshList();

    switch (tool) {
      case 'pen': {
        const s = this.state.penSettings;
        const active = presets[this.state.penPresetIndex] ?? presets[0];
        this.emit(
          {
            penSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
      case 'sharpie': {
        const s = this.state.sharpieSettings;
        const active = presets[this.state.sharpiePresetIndex] ?? presets[0];
        this.emit(
          {
            sharpieSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
      case 'highlighter': {
        const s = this.state.highlighterSettings;
        const active = presets[this.state.highlighterPresetIndex] ?? presets[0];
        this.emit(
          {
            highlighterSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
      case 'fill': {
        const s = this.state.fillSettings;
        const active = presets[this.state.fillPresetIndex] ?? presets[5] ?? presets[0];
        this.emit(
          {
            fillSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
      case 'shape': {
        const s = this.state.shapeSettings;
        const active = presets[this.state.shapePresetIndex] ?? presets[0];
        this.emit(
          {
            shapeSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
      case 'text': {
        const s = this.state.textSettings;
        const active = presets[this.state.textPresetIndex] ?? presets[0];
        this.emit(
          {
            textSettings: {
              ...s,
              ...(dark ? { darkPresets: presets, darkColor: active } : { lightPresets: presets, lightColor: active }),
            },
          },
          true
        );
        break;
      }
    }
    this.persistSettings();
  }

  // MARK: - Portable Settings Export / Import & Factory Reset

  exportSettingsJson(): string {
    const s = this.state;
    const payload = {
      format: 'tissue-box-settings',
      version: 1,
      exportedAt: new Date().toISOString(),
      appSettings: {
        canvasBackground: s.appSettings.canvasBackground,
        canvasBackgroundSize: s.appSettings.canvasBackgroundSize ?? DEFAULT_CANVAS_BACKGROUND_SIZE,
        isDarkMode: s.appSettings.isDarkMode,
        themeMode: s.appSettings.themeMode,
        isWarmPaper: s.appSettings.isWarmPaper,
        toolbarDockEdge: s.appSettings.toolbarDockEdge,
        revealSettingsOnSingleTap: s.appSettings.revealSettingsOnSingleTap,
        autoHideToolOptionsOnDraw: s.appSettings.autoHideToolOptionsOnDraw ?? true,
        pencilOnly: s.appSettings.pencilOnly,
        exportThemeMode: s.appSettings.exportThemeMode,
        showPDFPageShadow: s.appSettings.showPDFPageShadow ?? true,
        defaultPDFScrollMode: s.appSettings.defaultPDFScrollMode ?? 'continuous',
        defaultPDFZoomMode: s.appSettings.defaultPDFZoomMode ?? 'fitWidth',
        defaultPDFAppearance: s.appSettings.defaultPDFAppearance ?? 'original',
        defaultPDFZoomLocked: s.appSettings.defaultPDFZoomLocked ?? false,
        defaultShowPDFSidebar: s.appSettings.defaultShowPDFSidebar ?? false,
        defaultMarkdownViewMode: s.appSettings.defaultMarkdownViewMode ?? 'read',
        markdownDoubleClickToEdit: s.appSettings.markdownDoubleClickToEdit ?? true,
        tabbedSwipeLeftAction: s.appSettings.tabbedSwipeLeftAction ?? 'trash',
        tabbedSwipeLeftSecondaryAction: s.appSettings.tabbedSwipeLeftSecondaryAction ?? 'none',
        tabbedSwipeRightAction: s.appSettings.tabbedSwipeRightAction ?? 'pin',
        tabbedSwipeRightSecondaryAction: s.appSettings.tabbedSwipeRightSecondaryAction ?? 'none',
        touchPanMode: s.appSettings.touchPanMode ?? 'singleFinger',
        showToolPointerShadow: s.appSettings.showToolPointerShadow ?? false,
        showZoomIndicator: s.appSettings.showZoomIndicator !== false,
        enableShapeDetection: s.appSettings.enableShapeDetection !== false,
        strokeSmoothing: clampStrokeSmoothing(s.appSettings.strokeSmoothing),
        enableDiagnosticLogs: s.appSettings.enableDiagnosticLogs ?? false,
      },
      currentTool: s.currentTool,
      pen: {
        lightColor: s.penSettings.lightColor,
        darkColor: s.penSettings.darkColor,
        thickness: s.penSettings.thickness,
        presetIndex: s.penPresetIndex,
        lightPresets: s.penSettings.lightPresets,
        darkPresets: s.penSettings.darkPresets,
      },
      sharpie: {
        lightColor: s.sharpieSettings.lightColor,
        darkColor: s.sharpieSettings.darkColor,
        thickness: s.sharpieSettings.thickness,
        presetIndex: s.sharpiePresetIndex,
        lightPresets: s.sharpieSettings.lightPresets,
        darkPresets: s.sharpieSettings.darkPresets,
      },
      highlighter: {
        lightColor: s.highlighterSettings.lightColor,
        darkColor: s.highlighterSettings.darkColor,
        thickness: s.highlighterSettings.thickness,
        opacity: s.highlighterSettings.opacity,
        presetIndex: s.highlighterPresetIndex,
        lightPresets: s.highlighterSettings.lightPresets,
        darkPresets: s.highlighterSettings.darkPresets,
      },
      fill: {
        lightColor: s.fillSettings.lightColor,
        darkColor: s.fillSettings.darkColor,
        opacity: s.fillSettings.opacity,
        gapTolerance: s.fillSettings.gapTolerance,
        overlapMode: s.fillSettings.overlapMode,
        autoCloseDrawnShape: s.fillSettings.autoCloseDrawnShape !== false,
        drawOutline: s.fillSettings.drawOutline !== false,
        presetIndex: s.fillPresetIndex,
        lightPresets: s.fillSettings.lightPresets,
        darkPresets: s.fillSettings.darkPresets,
      },
      shape: {
        kind: s.shapeSettings.kind,
        lightColor: s.shapeSettings.lightColor,
        darkColor: s.shapeSettings.darkColor,
        lineWidth: s.shapeSettings.lineWidth,
        isFilled: s.shapeSettings.isFilled,
        connectorStyle: s.shapeSettings.connectorStyle,
        startArrowhead: s.shapeSettings.startArrowhead,
        endArrowhead: s.shapeSettings.endArrowhead,
        strokeDash: s.shapeSettings.strokeDash,
        presetIndex: s.shapePresetIndex,
        lightPresets: s.shapeSettings.lightPresets,
        darkPresets: s.shapeSettings.darkPresets,
      },
      text: {
        lightColor: s.textSettings.lightColor,
        darkColor: s.textSettings.darkColor,
        fontSize: s.textSettings.fontSize,
        isBold: s.textSettings.isBold,
        presetIndex: s.textPresetIndex,
        lightPresets: s.textSettings.lightPresets,
        darkPresets: s.textSettings.darkPresets,
      },
      eraser: {
        mode: s.eraserSettings.mode,
        size: s.eraserSettings.size,
        eraseTarget: s.eraserSettings.eraseTarget,
      },
      pinnedToolbarItems: s.pinnedToolbarItems,
    };
    return JSON.stringify(payload, null, 2);
  }

  importSettingsJson(raw: string): void {
    let parsed: Record<string, unknown>;
    try {
      const val = JSON.parse(raw);
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        throw new Error('Invalid JSON object');
      }
      parsed = val as Record<string, unknown>;
    } catch {
      throw new Error('The selected file is not a valid Whiteboard settings JSON file.');
    }

    if (typeof parsed.format === 'string' && parsed.format !== 'tissue-box-settings') {
      throw new Error(`Unsupported settings file format (${parsed.format}).`);
    }
    if (typeof parsed.version === 'number' && parsed.version > 1) {
      throw new Error(`This settings file was created by a newer version (schema v${parsed.version}).`);
    }

    const recognizedKeys = [
      'appSettings',
      'currentTool',
      'pen',
      'sharpie',
      'fill',
      'shape',
      'text',
      'eraser',
      'pinnedToolbarItems',
    ];
    if (!recognizedKeys.some((k) => parsed[k] !== undefined)) {
      throw new Error('This file does not contain any recognizable Whiteboard settings.');
    }

    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
    const parseColor = (v: unknown): CodableColor | null => {
      if (!v || typeof v !== 'object') return null;
      const o = v as Record<string, unknown>;
      if (
        typeof o.r !== 'number' ||
        typeof o.g !== 'number' ||
        typeof o.b !== 'number' ||
        typeof o.a !== 'number' ||
        !Number.isFinite(o.r) ||
        !Number.isFinite(o.g) ||
        !Number.isFinite(o.b) ||
        !Number.isFinite(o.a)
      ) {
        return null;
      }
      return {
        r: clamp(o.r, 0, 1),
        g: clamp(o.g, 0, 1),
        b: clamp(o.b, 0, 1),
        a: clamp(o.a, 0, 1),
      };
    };
    const parseColorArray = (v: unknown): CodableColor[] | null => {
      if (!Array.isArray(v)) return null;
      const list = v.map(parseColor).filter((c): c is CodableColor => c !== null);
      return list.length > 0 ? list : null;
    };

    const nextApp: AppSettings = { ...this.state.appSettings };
    if (parsed.appSettings && typeof parsed.appSettings === 'object') {
      const a = parsed.appSettings as Record<string, unknown>;
      if (typeof a.canvasBackground === 'string') {
        const bg = a.canvasBackground.toLowerCase();
        if (bg === 'none' || bg === 'grid' || bg === 'dots' || bg === 'ruled') {
          nextApp.canvasBackground = bg;
        }
      }
      if (typeof a.canvasBackgroundSize === 'number') {
        nextApp.canvasBackgroundSize = clampCanvasBackgroundSize(a.canvasBackgroundSize);
      }
      if (typeof a.themeMode === 'string') {
        const tm = a.themeMode.toLowerCase();
        if (tm === 'light' || tm === 'dark' || tm === 'system') {
          nextApp.themeMode = tm;
          nextApp.isDarkMode = this.resolveDarkMode(tm);
        }
      } else if (typeof a.isDarkMode === 'boolean') {
        nextApp.themeMode = a.isDarkMode ? 'dark' : 'light';
        nextApp.isDarkMode = a.isDarkMode;
      }
      if (typeof a.isWarmPaper === 'boolean') nextApp.isWarmPaper = a.isWarmPaper;
      if (typeof a.toolbarDockEdge === 'string') {
        const edge = a.toolbarDockEdge.toLowerCase();
        if (edge === 'top' || edge === 'bottom' || edge === 'left' || edge === 'right') {
          nextApp.toolbarDockEdge = edge;
        }
      }
      if (typeof a.revealSettingsOnSingleTap === 'boolean') {
        nextApp.revealSettingsOnSingleTap = a.revealSettingsOnSingleTap;
      }
      if (typeof a.autoHideToolOptionsOnDraw === 'boolean') {
        nextApp.autoHideToolOptionsOnDraw = a.autoHideToolOptionsOnDraw;
      }
      if (typeof a.pencilOnly === 'boolean') nextApp.pencilOnly = a.pencilOnly;
      if (a.exportThemeMode === 'matchTheme' || a.exportThemeMode === 'alwaysLight') {
        nextApp.exportThemeMode = a.exportThemeMode;
      }
      if (typeof a.showPDFPageShadow === 'boolean') {
        nextApp.showPDFPageShadow = a.showPDFPageShadow;
      }
      if (
        a.defaultPDFScrollMode === 'continuous' ||
        a.defaultPDFScrollMode === 'continuousHorizontal' ||
        a.defaultPDFScrollMode === 'singlePage' ||
        a.defaultPDFScrollMode === 'twoPage'
      ) {
        nextApp.defaultPDFScrollMode = a.defaultPDFScrollMode;
      }
      if (
        a.defaultPDFZoomMode === 'fitWidth' ||
        a.defaultPDFZoomMode === 'fitHeight' ||
        a.defaultPDFZoomMode === 'free'
      ) {
        nextApp.defaultPDFZoomMode = a.defaultPDFZoomMode;
      }
      if (
        a.defaultPDFAppearance === 'original' ||
        a.defaultPDFAppearance === 'dim' ||
        a.defaultPDFAppearance === 'smartInvert'
      ) {
        nextApp.defaultPDFAppearance = a.defaultPDFAppearance;
      }
      if (typeof a.defaultPDFZoomLocked === 'boolean') {
        nextApp.defaultPDFZoomLocked = a.defaultPDFZoomLocked;
      }
      if (typeof a.defaultShowPDFSidebar === 'boolean') {
        nextApp.defaultShowPDFSidebar = a.defaultShowPDFSidebar;
      }
      if (
        a.defaultMarkdownViewMode === 'read' ||
        a.defaultMarkdownViewMode === 'split' ||
        a.defaultMarkdownViewMode === 'edit'
      ) {
        nextApp.defaultMarkdownViewMode = a.defaultMarkdownViewMode;
      }
      if (typeof a.markdownDoubleClickToEdit === 'boolean') {
        nextApp.markdownDoubleClickToEdit = a.markdownDoubleClickToEdit;
      }
      if (isValidTabbedSwipeAction(a.tabbedSwipeLeftAction)) {
        nextApp.tabbedSwipeLeftAction = a.tabbedSwipeLeftAction;
      }
      if (isValidTabbedSwipeAction(a.tabbedSwipeLeftSecondaryAction)) {
        nextApp.tabbedSwipeLeftSecondaryAction = a.tabbedSwipeLeftSecondaryAction;
      }
      if (isValidTabbedSwipeAction(a.tabbedSwipeRightAction)) {
        nextApp.tabbedSwipeRightAction = a.tabbedSwipeRightAction;
      }
      if (isValidTabbedSwipeAction(a.tabbedSwipeRightSecondaryAction)) {
        nextApp.tabbedSwipeRightSecondaryAction = a.tabbedSwipeRightSecondaryAction;
      }
      if (a.touchPanMode === 'singleFinger' || a.touchPanMode === 'twoFingers') {
        nextApp.touchPanMode = a.touchPanMode;
      }
      if (typeof a.showToolPointerShadow === 'boolean') {
        nextApp.showToolPointerShadow = a.showToolPointerShadow;
      }
      if (typeof a.showZoomIndicator === 'boolean') {
        nextApp.showZoomIndicator = a.showZoomIndicator;
      }
      if (typeof a.enableShapeDetection === 'boolean') {
        nextApp.enableShapeDetection = a.enableShapeDetection;
      }
      if (typeof a.strokeSmoothing === 'number') {
        nextApp.strokeSmoothing = clampStrokeSmoothing(a.strokeSmoothing);
      }
      if (typeof a.enableDiagnosticLogs === 'boolean') {
        nextApp.enableDiagnosticLogs = a.enableDiagnosticLogs;
        diagnosticsLogger.setEnabled(a.enableDiagnosticLogs);
      }
    }

    const nextPen: PenSettings = { ...this.state.penSettings };
    let nextPenIdx = this.state.penPresetIndex;
    if (parsed.pen && typeof parsed.pen === 'object') {
      const p = parsed.pen as Record<string, unknown>;
      const lp = parseColorArray(p.lightPresets);
      const dp = parseColorArray(p.darkPresets);
      if (lp) nextPen.lightPresets = lp;
      if (dp) nextPen.darkPresets = dp;
      const lc = parseColor(p.lightColor);
      const dc = parseColor(p.darkColor);
      if (lc) nextPen.lightColor = lc;
      if (dc) nextPen.darkColor = dc;
      if (typeof p.thickness === 'number' && p.thickness > 0) {
        nextPen.thickness = clamp(p.thickness, 1, 24);
      }
      if (typeof p.presetIndex === 'number' && p.presetIndex >= 0 && p.presetIndex < nextPen.lightPresets.length) {
        nextPenIdx = Math.floor(p.presetIndex);
      }
    }

    const nextSharpie: PenSettings = { ...this.state.sharpieSettings };
    let nextSharpieIdx = this.state.sharpiePresetIndex;
    if (parsed.sharpie && typeof parsed.sharpie === 'object') {
      const p = parsed.sharpie as Record<string, unknown>;
      const lp = parseColorArray(p.lightPresets);
      const dp = parseColorArray(p.darkPresets);
      if (lp) nextSharpie.lightPresets = lp;
      if (dp) nextSharpie.darkPresets = dp;
      const lc = parseColor(p.lightColor);
      const dc = parseColor(p.darkColor);
      if (lc) nextSharpie.lightColor = lc;
      if (dc) nextSharpie.darkColor = dc;
      if (typeof p.thickness === 'number' && p.thickness > 0) {
        nextSharpie.thickness = clamp(p.thickness, 1, 24);
      }
      if (typeof p.presetIndex === 'number' && p.presetIndex >= 0 && p.presetIndex < nextSharpie.lightPresets.length) {
        nextSharpieIdx = Math.floor(p.presetIndex);
      }
    }

    const nextHighlighter: HighlighterSettings = { ...this.state.highlighterSettings };
    let nextHighlighterIdx = this.state.highlighterPresetIndex;
    if (parsed.highlighter && typeof parsed.highlighter === 'object') {
      const h = parsed.highlighter as Record<string, unknown>;
      const lp = parseColorArray(h.lightPresets);
      const dp = parseColorArray(h.darkPresets);
      if (lp) nextHighlighter.lightPresets = lp;
      if (dp) nextHighlighter.darkPresets = dp;
      const lc = parseColor(h.lightColor);
      const dc = parseColor(h.darkColor);
      if (lc) nextHighlighter.lightColor = lc;
      if (dc) nextHighlighter.darkColor = dc;
      if (typeof h.thickness === 'number' && h.thickness > 0) {
        nextHighlighter.thickness = clamp(h.thickness, 6, 60);
      }
      if (typeof h.opacity === 'number' && h.opacity > 0) {
        nextHighlighter.opacity = clamp(h.opacity, 0.15, 0.75);
      }
      if (typeof h.presetIndex === 'number' && h.presetIndex >= 0 && h.presetIndex < nextHighlighter.lightPresets.length) {
        nextHighlighterIdx = Math.floor(h.presetIndex);
      }
    }

    const nextFill: FillSettings = { ...this.state.fillSettings };
    let nextFillIdx = this.state.fillPresetIndex;
    if (parsed.fill && typeof parsed.fill === 'object') {
      const f = parsed.fill as Record<string, unknown>;
      const lp = parseColorArray(f.lightPresets);
      const dp = parseColorArray(f.darkPresets);
      if (lp) nextFill.lightPresets = lp;
      if (dp) nextFill.darkPresets = dp;
      const lc = parseColor(f.lightColor);
      const dc = parseColor(f.darkColor);
      if (lc) nextFill.lightColor = lc;
      if (dc) nextFill.darkColor = dc;
      if (typeof f.opacity === 'number') nextFill.opacity = clamp(f.opacity, 0.1, 1);
      if (typeof f.gapTolerance === 'number') nextFill.gapTolerance = clamp(f.gapTolerance, 0, 20);
      if (typeof f.overlapMode === 'string') {
        const om = f.overlapMode.toLowerCase();
        if (om === 'replace' || om === 'blend') nextFill.overlapMode = om;
      }
      if (typeof f.autoCloseDrawnShape === 'boolean') nextFill.autoCloseDrawnShape = f.autoCloseDrawnShape;
      if (typeof f.drawOutline === 'boolean') nextFill.drawOutline = f.drawOutline;
      if (typeof f.presetIndex === 'number' && f.presetIndex >= 0 && f.presetIndex < nextFill.lightPresets.length) {
        nextFillIdx = Math.floor(f.presetIndex);
      }
    }

    const nextShape: ShapeSettings = { ...this.state.shapeSettings };
    let nextShapeIdx = this.state.shapePresetIndex;
    if (parsed.shape && typeof parsed.shape === 'object') {
      const sh = parsed.shape as Record<string, unknown>;
      const lp = parseColorArray(sh.lightPresets);
      const dp = parseColorArray(sh.darkPresets);
      if (lp) nextShape.lightPresets = lp;
      if (dp) nextShape.darkPresets = dp;
      const lc = parseColor(sh.lightColor);
      const dc = parseColor(sh.darkColor);
      if (lc) nextShape.lightColor = lc;
      if (dc) nextShape.darkColor = dc;
      if (typeof sh.kind === 'string') {
        const k = sh.kind.toLowerCase();
        if (k === 'rectangle' || k === 'ellipse' || k === 'triangle' || k === 'diamond' || k === 'line' || k === 'arrow') {
          nextShape.kind = k;
        }
      }
      if (typeof sh.lineWidth === 'number' && sh.lineWidth > 0) {
        nextShape.lineWidth = clamp(sh.lineWidth, 1, 24);
      }
      if (typeof sh.isFilled === 'boolean') nextShape.isFilled = sh.isFilled;
      if (sh.connectorStyle === 'straight' || sh.connectorStyle === 'curved' || sh.connectorStyle === 'elbow') {
        nextShape.connectorStyle = sh.connectorStyle;
      }
      if (
        typeof sh.startArrowhead === 'string' &&
        (CONNECTOR_ARROWHEADS as readonly string[]).includes(sh.startArrowhead)
      ) {
        nextShape.startArrowhead = sh.startArrowhead as ConnectorArrowhead;
      }
      if (
        typeof sh.endArrowhead === 'string' &&
        (CONNECTOR_ARROWHEADS as readonly string[]).includes(sh.endArrowhead)
      ) {
        nextShape.endArrowhead = sh.endArrowhead as ConnectorArrowhead;
      }
      if (
        typeof sh.strokeDash === 'string' &&
        (STROKE_DASH_STYLES as readonly string[]).includes(sh.strokeDash)
      ) {
        nextShape.strokeDash = sh.strokeDash as StrokeDashStyle;
      }
      if (typeof sh.presetIndex === 'number' && sh.presetIndex >= 0 && sh.presetIndex < nextShape.lightPresets.length) {
        nextShapeIdx = Math.floor(sh.presetIndex);
      }
    }

    const nextText: TextSettings = { ...this.state.textSettings };
    let nextTextIdx = this.state.textPresetIndex;
    if (parsed.text && typeof parsed.text === 'object') {
      const tx = parsed.text as Record<string, unknown>;
      const lp = parseColorArray(tx.lightPresets);
      const dp = parseColorArray(tx.darkPresets);
      if (lp) nextText.lightPresets = lp;
      if (dp) nextText.darkPresets = dp;
      const lc = parseColor(tx.lightColor);
      const dc = parseColor(tx.darkColor);
      if (lc) nextText.lightColor = lc;
      if (dc) nextText.darkColor = dc;
      if (typeof tx.fontSize === 'number' && tx.fontSize > 0) {
        nextText.fontSize = clamp(tx.fontSize, 10, 96);
      }
      if (typeof tx.isBold === 'boolean') nextText.isBold = tx.isBold;
      if (typeof tx.presetIndex === 'number' && tx.presetIndex >= 0 && tx.presetIndex < nextText.lightPresets.length) {
        nextTextIdx = Math.floor(tx.presetIndex);
      }
    }

    const nextEraser: EraserSettings = { ...this.state.eraserSettings };
    if (parsed.eraser && typeof parsed.eraser === 'object') {
      const er = parsed.eraser as Record<string, unknown>;
      if (typeof er.mode === 'string') {
        const m = er.mode.toLowerCase();
        if (m === 'partial') nextEraser.mode = 'partial';
        else if (m === 'full' || m === 'full stroke') nextEraser.mode = 'full';
      }
      if (typeof er.size === 'number' && er.size > 0) {
        nextEraser.size = clamp(er.size, 2, 64);
      }
      if (typeof er.eraseTarget === 'string') {
        const t = er.eraseTarget.toLowerCase();
        if (t === 'all' || t === 'pen' || t === 'sharpie' || t === 'highlighter' || t === 'fill') {
          nextEraser.eraseTarget = t;
        }
      }
    }

    let nextTool: Tool = this.state.currentTool;
    if (typeof parsed.currentTool === 'string') {
      const tl = parsed.currentTool.toLowerCase();
      if (
        tl === 'pen' ||
        tl === 'sharpie' ||
        tl === 'highlighter' ||
        tl === 'fill' ||
        tl === 'shape' ||
        tl === 'text' ||
        tl === 'eraser' ||
        tl === 'pointer' ||
        tl === 'select'
      ) {
        nextTool = tl;
      }
    }

    let nextPinned = this.state.pinnedToolbarItems;
    if (Array.isArray(parsed.pinnedToolbarItems)) {
      const filtered = this.normalizePinnedToolbarItems(parsed.pinnedToolbarItems);
      if (filtered.length > 0) nextPinned = filtered;
    }

    this.emit(
      {
        appSettings: nextApp,
        penSettings: nextPen,
        sharpieSettings: nextSharpie,
        highlighterSettings: nextHighlighter,
        fillSettings: nextFill,
        shapeSettings: nextShape,
        textSettings: nextText,
        eraserSettings: nextEraser,
        penPresetIndex: nextPenIdx,
        sharpiePresetIndex: nextSharpieIdx,
        highlighterPresetIndex: nextHighlighterIdx,
        fillPresetIndex: nextFillIdx,
        shapePresetIndex: nextShapeIdx,
        textPresetIndex: nextTextIdx,
        currentTool: nextTool,
        lastSelectionTool: isSelectionTool(nextTool)
          ? (nextTool as 'pointer' | 'select')
          : this.state.lastSelectionTool,
        pinnedToolbarItems: nextPinned,
      },
      true
    );
    this.persistSettings();
    this.persistToolbarLayout();
  }

  resetAllSettingsToFactory(): void {
    diagnosticsLogger.setEnabled(false);
    this.emit(
      {
        appSettings: defaultAppSettings(),
        penSettings: defaultPenSettings(),
        sharpieSettings: defaultSharpieSettings(),
        highlighterSettings: defaultHighlighterSettings(),
        fillSettings: defaultFillSettings(),
        shapeSettings: defaultShapeSettings(),
        textSettings: defaultTextSettings(),
        eraserSettings: defaultEraserSettings(),
        penPresetIndex: 0,
        sharpiePresetIndex: 0,
        highlighterPresetIndex: 0,
        fillPresetIndex: 5,
        shapePresetIndex: 0,
        textPresetIndex: 0,
        currentTool: 'pen',
        previousTool: 'pen',
        pinnedToolbarItems: [...DEFAULT_PINNED_TOOLBAR_ITEMS],
        isToolbarTucked: false,
      },
      true
    );
    this.persistSettings();
    this.persistToolbarLayout();
  }

  toggleToolbarVisibility(): void {
    const nextVisible = !this.state.isToolbarVisible;
    this.emit({
      isToolbarVisible: nextVisible,
      ...(nextVisible ? { isToolbarTucked: false } : {}),
    });
  }

  toggleToolbarVisible(): void {
    this.toggleToolbarVisibility();
  }

  toggleToolbarTucked(): void {
    this.emit({ isToolbarTucked: !this.state.isToolbarTucked });
  }

  setToolbarTucked(tucked: boolean): void {
    if (this.state.isToolbarTucked === tucked) return;
    this.emit({ isToolbarTucked: tucked });
  }

  requestDefaultSceneCapture(): void {
    this.needsDefaultSceneCapture = true;
  }

  captureDefaultSceneIfNeeded(): void {
    if (!this.needsDefaultSceneCapture || this.state.scenes.length === 0) return;
    this.needsDefaultSceneCapture = false;
    const nextScenes = this.state.scenes.map((sc, idx) =>
      idx === 0
        ? {
            ...sc,
            centerX: this.state.currentViewportCenter.x,
            centerY: this.state.currentViewportCenter.y,
            scale: Math.max(this.state.currentViewportScale, 0.1),
          }
        : sc
    );
    this.emit({ scenes: nextScenes });
    this.scheduleAutoSave();
  }

  reportViewport(center: Point, scale: number): void {
    this.state.currentViewportCenter = center;
    this.state.currentViewportScale = scale;
    this.captureDefaultSceneIfNeeded();
    if (Math.abs(this.state.zoomDisplayScale - scale) > 0.005) {
      this.emit({ zoomDisplayScale: scale });
    }
  }

  requestRecenter(): void {
    if (this.state.pdfDocument) {
      this.requestFitPDFPage();
      return;
    }
    this.emit({ needsRecenter: true });
  }
  requestRestorePDFLocation(loc: {
    pageIndex: number;
    centerX: number;
    centerY: number;
    scale: number;
    scrollMode?: PDFScrollMode;
    zoomMode?: PDFZoomMode;
  }): void {
    const doc = this.state.pdfDocument;
    if (!doc || doc.pageSizes.length === 0) return;
    const clampedPage = clampPDFPageIndex(doc, loc.pageIndex);
    const nextZoomMode = loc.zoomMode ?? this.state.pdfZoomMode;
    this.emit({
      currentPDFPageIndex: clampedPage,
      pdfZoomMode: nextZoomMode,
      pendingPDFPageJump: {
        pageIndex: clampedPage,
        fit: false,
        nonce: ++this.pdfJumpCounter,
        restoreCenter: {
          centerX: loc.centerX,
          centerY: loc.centerY,
          scale: loc.scale,
          scrollMode: loc.scrollMode,
          zoomMode: nextZoomMode,
        },
      },
    });
  }
  requestRestoreCanvasLocation(loc: { centerX: number; centerY: number; scale: number }): void {
    if (this.state.pdfDocument) return;
    this.emit({
      needsRecenter: false,
      pendingSceneNavigation: {
        id: '__restore_last_location__',
        name: 'Last Location',
        centerX: loc.centerX,
        centerY: loc.centerY,
        scale: loc.scale,
        immediate: true,
      },
    });
  }
  consumeRecenter(): void {
    if (this.state.needsRecenter) this.emit({ needsRecenter: false });
  }
  requestFitToContent(): void {
    if (this.state.isPDFZoomLocked) return;
    if (this.state.pdfDocument) {
      this.requestFitPDFPage();
      return;
    }
    this.emit({ needsFitToContent: true });
  }
  consumeFitToContent(): void {
    if (this.state.needsFitToContent) this.emit({ needsFitToContent: false });
  }
  requestResetZoom(): void {
    if (this.state.isPDFZoomLocked) return;
    this.emit({ needsResetZoom: true });
  }
  consumeResetZoom(): void {
    if (this.state.needsResetZoom) this.emit({ needsResetZoom: false });
  }
  consumePendingSceneNavigation(): void {
    if (this.state.pendingSceneNavigation) this.emit({ pendingSceneNavigation: null });
  }

  setQuickMenu(show: boolean, location?: Point): void {
    this.emit({
      showQuickMenu: show,
      ...(location ? { quickMenuLocation: location } : {}),
    });
  }

  setError(msg: string | null): void {
    if (msg) {
      diagnosticsLogger.log('error', 'app:error', msg);
    }
    this.emit({ lastErrorMessage: msg });
  }

  // MARK: - Drawing Strokes & Erasing

  beginStroke(point: Point, isEraser: boolean): void {
    let activePageIdx: number | null = null;
    if (this.state.pdfDocument && !isEraser) {
      activePageIdx = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        point,
        this.state.currentPDFPageIndex
      );
      if (activePageIdx === null) return;
    }
    const isSharpie = !isEraser && this.state.currentTool === 'sharpie';
    const isHighlighter = !isEraser && this.state.currentTool === 'highlighter';
    const color: CodableColor = isEraser
      ? { r: 1, g: 0, b: 0, a: 0.25 }
      : isHighlighter
        ? {
            r: this.activeHighlighterColor.r,
            g: this.activeHighlighterColor.g,
            b: this.activeHighlighterColor.b,
            a: this.state.highlighterSettings.opacity,
          }
        : isSharpie
          ? this.activeSharpieColor
          : this.activePenColor;
    const lineWidth = isEraser
      ? this.state.eraserSettings.size
      : isHighlighter
        ? this.state.highlighterSettings.thickness
        : isSharpie
          ? this.state.sharpieSettings.thickness
          : this.state.penSettings.thickness;
    const presetIndex = isEraser
      ? -1
      : isHighlighter
        ? this.state.highlighterPresetIndex
        : isSharpie
          ? this.state.sharpiePresetIndex
          : this.state.penPresetIndex;

    this.isCurrentStrokeSnapped = false;
    this.lastRawStrokePoint = point;
    this.emit({
      activeDrawingPDFPageIndex: activePageIdx,
      currentStroke: {
        id: generateId(),
        points: [point],
        color,
        lineWidth,
        isEraser,
        presetIndex,
        isCatmullRom: !isEraser,
        isSharpie,
        ...(isHighlighter ? { isHighlighter: true } : {}),
        ...(isEraser ? {} : { zOrder: this.nextZOrder() }),
      },
      showQuickMenu: false,
    });
  }

  private isCurrentStrokeSnapped = false;
  private lastRawStrokePoint: Point | null = null;

  private stabilizeStrokePoint(last: Point, point: Point, isEraser: boolean): Point {
    if (isEraser) return point;
    const s = clampStrokeSmoothing(this.state.appSettings.strokeSmoothing);
    const d = Math.hypot(point.x - last.x, point.y - last.y);
    let alphaMin: number;
    let dMax: number;
    if (s <= 0.5) {
      const eff = 0.5 + s;
      alphaMin = 1.0 - 0.5 * eff;
      dMax = 24.0;
    } else {
      const extra = (s - 0.5) * 2.0;
      alphaMin = 0.5 - 0.28 * extra;
      dMax = 24.0 + 16.0 * extra;
    }
    if (d >= dMax) return point;
    const t = Math.min(Math.max((d - 3.0) / (dMax - 3.0), 0.0), 1.0);
    const alpha = alphaMin * (1.0 - t) + t;
    const stabilized: Point = {
      x: last.x + (point.x - last.x) * alpha,
      y: last.y + (point.y - last.y) * alpha,
    };
    return distanceSquared(last, stabilized) >= 0.25 * 0.25 ? stabilized : point;
  }

  addStrokePoint(point: Point): void {
    if (this.isCurrentStrokeSnapped) return;
    const cur = this.state.currentStroke;
    if (!cur) return;
    const last = cur.points[cur.points.length - 1];
    if (last && distanceSquared(last, point) < MIN_POINT_DIST_SQ) return;
    this.lastRawStrokePoint = point;
    cur.points.push(last ? this.stabilizeStrokePoint(last, point, cur.isEraser) : point);
    this.emitLive();
  }

  addStrokePoints(points: Point[]): void {
    if (this.isCurrentStrokeSnapped || points.length === 0) return;
    const cur = this.state.currentStroke;
    if (!cur) return;
    let added = false;
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      const last = cur.points[cur.points.length - 1];
      if (last && distanceSquared(last, point) < MIN_POINT_DIST_SQ) continue;
      this.lastRawStrokePoint = point;
      cur.points.push(last ? this.stabilizeStrokePoint(last, point, cur.isEraser) : point);
      added = true;
    }
    if (added) {
      this.emitLive();
    }
  }

  snapCurrentStrokeToShape(): boolean {
    if (this.state.appSettings.enableShapeDetection === false) return false;
    if (this.isCurrentStrokeSnapped) return false;
    const cur = this.state.currentStroke;
    if (!cur || cur.isEraser) return false;
    const snapped = recognizeShape(cur.points);
    if (!snapped) return false;
    this.isCurrentStrokeSnapped = true;
    this.lastRawStrokePoint = null;
    this.emit({
      currentStroke: { ...cur, points: snapped, isCatmullRom: false },
    });
    this.emitLive();
    return true;
  }

  endStroke(viewScale = 1): void {
    const wasSnapped = this.isCurrentStrokeSnapped;
    const finalRawPoint = this.lastRawStrokePoint;
    this.isCurrentStrokeSnapped = false;
    this.lastRawStrokePoint = null;
    const stroke = this.state.currentStroke;
    if (!stroke) return;

    if (stroke.isEraser) {
      const scaledEraser: Stroke = {
        ...stroke,
        lineWidth: this.state.eraserSettings.size / Math.max(viewScale, 0.01),
      };
      const nextStrokes = eraseStrokes(
        this.state.strokes,
        scaledEraser,
        this.state.eraserSettings.mode,
        this.state.eraserSettings.eraseTarget,
        generateId,
        this.spatialGrid
      );
      const nextFills = eraseFills(
        this.state.fills,
        scaledEraser,
        this.state.eraserSettings.eraseTarget
      );
      const eraserRadius = Math.max(scaledEraser.lineWidth / 2, 6);
      const eraserRawBounds = strokeBounds(scaledEraser);
      const eraserTextBounds: Rect | null = eraserRawBounds
        ? {
            x: eraserRawBounds.x - eraserRadius - 2,
            y: eraserRawBounds.y - eraserRadius - 2,
            width: eraserRawBounds.width + (eraserRadius + 2) * 2,
            height: eraserRawBounds.height + (eraserRadius + 2) * 2,
          }
        : null;
      const nextShapes =
        this.state.eraserSettings.eraseTarget === 'all'
          ? this.state.shapes.filter((sh) => {
              if (eraserRawBounds) {
                const pad = Math.max(eraserRadius, sh.lineWidth / 2 + 6) + 6;
                const sb = shapeRotatedBoundingBox(sh);
                const expandedEraser: Rect = {
                  x: eraserRawBounds.x - pad,
                  y: eraserRawBounds.y - pad,
                  width: eraserRawBounds.width + pad * 2,
                  height: eraserRawBounds.height + pad * 2,
                };
                if (!rectsIntersect(sb, expandedEraser)) return true;
              }
              return !scaledEraser.points.some((pt) => shapeContainsPoint(sh, pt, eraserRadius));
            })
          : this.state.shapes;
      const nextTexts =
        this.state.eraserSettings.eraseTarget === 'all'
          ? this.state.textLabels.filter((lbl) => {
              if (eraserTextBounds && !rectsIntersect(textLabelRotatedBoundingBox(lbl), eraserTextBounds)) {
                return true;
              }
              return !scaledEraser.points.some((pt) => textLabelContainsPoint(lbl, pt, eraserRadius));
            })
          : this.state.textLabels;
      const changed =
        nextStrokes.length !== this.state.strokes.length ||
        nextFills.length !== this.state.fills.length ||
        nextShapes.length !== this.state.shapes.length ||
        nextTexts.length !== this.state.textLabels.length ||
        nextStrokes.some((s, i) => s !== this.state.strokes[i]);
      if (changed) {
        this.recordUndo();
        this.spatialGrid.rebuild(nextStrokes);
        this.emit(
          {
            strokes: nextStrokes,
            fills: nextFills,
            shapes: nextShapes,
            textLabels: nextTexts,
            currentStroke: null,
            activeDrawingPDFPageIndex: null,
            ...this.syncUndoFlags(),
          },
          true
        );
        this.scheduleAutoSave();
      } else {
        this.emit({ currentStroke: null, activeDrawingPDFPageIndex: null });
      }
      return;
    }

    if (stroke.points.length === 0) {
      this.emit({ currentStroke: null, activeDrawingPDFPageIndex: null });
      return;
    }

    let committedPoints = stroke.points.map((p) => ({ x: p.x, y: p.y }));
    if (!wasSnapped) {
      if (finalRawPoint && committedPoints.length > 0) {
        const lastIdx = committedPoints.length - 1;
        const dSq = distanceSquared(committedPoints[lastIdx], finalRawPoint);
        if (dSq > MIN_POINT_DIST_SQ) {
          committedPoints.push({ x: finalRawPoint.x, y: finalRawPoint.y });
        } else if (dSq > 1e-4 && committedPoints.length >= 2) {
          committedPoints[lastIdx] = { x: finalRawPoint.x, y: finalRawPoint.y };
        }
      }
      const s = clampStrokeSmoothing(this.state.appSettings.strokeSmoothing);
      if (committedPoints.length >= 4) {
        committedPoints = smoothStrokePoints(committedPoints, s);
      }
    }

    const finalStroke: Stroke = {
      ...stroke,
      points: committedPoints,
      zOrder: stroke.zOrder ?? this.nextZOrder(),
    };
    this.recordUndo();
    const nextStrokes = [...this.state.strokes, finalStroke];
    this.spatialGrid.sync(nextStrokes);
    this.emit(
      {
        strokes: nextStrokes,
        currentStroke: null,
        activeDrawingPDFPageIndex: null,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  // MARK: - Flood Fill

  floodFill(tapPoint: Point): boolean {
    let clipRect: Rect | undefined;
    if (this.state.pdfDocument) {
      const pageIdx = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        tapPoint,
        this.state.currentPDFPageIndex
      );
      if (pageIdx === null) return false;
      clipRect = pdfPageRect(this.state.pdfDocument, pageIdx);
    }
    const contours = computeFillContours(
      tapPoint,
      this.state.strokes,
      this.state.fillSettings.gapTolerance,
      this.state.shapes,
      clipRect
    );
    if (!contours || contours.length === 0) return false;

    this.recordUndo();

    const newFill: FillShape = {
      id: generateId(),
      contours,
      color: this.activeFillColor,
      opacity: this.state.fillSettings.opacity,
      presetIndex: this.state.fillPresetIndex,
    };

    let nextShapes = this.state.shapes;
    let nextStrokes = this.state.strokes;
    const boundary = this.findEnclosingBoundaryForFill(newFill, nextShapes, nextStrokes);
    if (boundary.shapeId || boundary.strokeIds.size > 0) {
      const existingGroup =
        (boundary.shapeId
          ? nextShapes.find((sh) => sh.id === boundary.shapeId)?.groupId
          : undefined) ??
        nextStrokes.find((st) => boundary.strokeIds.has(st.id) && st.groupId)?.groupId;
      const gid = existingGroup ?? generateId();
      newFill.groupId = gid;
      if (boundary.shapeId) {
        nextShapes = nextShapes.map((sh) =>
          sh.id === boundary.shapeId ? { ...sh, groupId: gid } : sh
        );
      }
      if (boundary.strokeIds.size > 0) {
        nextStrokes = nextStrokes.map((st) =>
          boundary.strokeIds.has(st.id) ? { ...st, groupId: gid } : st
        );
      }
    }

    let nextFills = this.state.fills;
    if (this.state.fillSettings.overlapMode === 'replace') {
      nextFills = this.applyReplaceFillSubtraction(nextFills, newFill);
    }

    this.emit(
      {
        fills: [...nextFills, newFill],
        ...(nextShapes !== this.state.shapes ? { shapes: nextShapes } : {}),
        ...(nextStrokes !== this.state.strokes ? { strokes: nextStrokes } : {}),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
    return true;
  }

  // MARK: - Shape & Fill Grouping

  private sampleContourPoints(contour: Point[], maxSamples = 24): Point[] {
    if (contour.length <= maxSamples) return contour;
    const out: Point[] = [];
    const step = contour.length / maxSamples;
    for (let i = 0; i < maxSamples; i++) {
      out.push(contour[Math.min(contour.length - 1, Math.floor(i * step))]);
    }
    return out;
  }

  private strokeMinDistSq(point: Point, stroke: Stroke): number {
    if (stroke.points.length === 0) return Infinity;
    if (stroke.points.length === 1) return distanceSquared(point, stroke.points[0]);
    let best = Infinity;
    for (let i = 0; i < stroke.points.length - 1; i++) {
      const d2 = pointSegmentDistanceSquared(point, stroke.points[i], stroke.points[i + 1]);
      if (d2 < best) best = d2;
    }
    return best;
  }

  private findEnclosingBoundaryForFill(
    fill: FillShape,
    shapes: CanvasShape[],
    strokes: Stroke[]
  ): { shapeId: string | null; strokeIds: Set<string> } {
    const fillBox = fillBoundingBox(fill);
    if (!fillBox || fillBox.width <= 1 || fillBox.height <= 1) {
      return { shapeId: null, strokeIds: new Set() };
    }
    let outer: Point[] = [];
    for (const loop of fill.contours) {
      if (loop.length > outer.length) outer = loop;
    }
    if (outer.length < 3) return { shapeId: null, strokeIds: new Set() };
    const samples = this.sampleContourPoints(outer, 24);
    if (samples.length === 0) return { shapeId: null, strokeIds: new Set() };

    const rectContainsRect = (outerR: Rect, innerR: Rect) =>
      innerR.x >= outerR.x &&
      innerR.y >= outerR.y &&
      innerR.x + innerR.width <= outerR.x + outerR.width &&
      innerR.y + innerR.height <= outerR.y + outerR.height;

    const expandRect = (r: Rect, pad: number): Rect => ({
      x: r.x - pad,
      y: r.y - pad,
      width: r.width + pad * 2,
      height: r.height + pad * 2,
    });

    // 1. Prefer smallest enclosing non-line CanvasShape whose perimeter hugs the fill contour.
    let bestShapeId: string | null = null;
    let bestShapeArea = Infinity;
    for (const sh of shapes) {
      if (isLineLikeShape(sh.kind)) continue;
      const pad = Math.max(14, sh.lineWidth + 8);
      const shBox = shapeRotatedBoundingBox(sh);
      if (!rectContainsRect(expandRect(shBox, pad), fillBox)) continue;
      if (fillBox.width < shBox.width * 0.55 || fillBox.height < shBox.height * 0.55) continue;
      let nearCount = 0;
      for (const pt of samples) {
        if (shapeOutlineContainsPoint(sh, pt, pad)) nearCount += 1;
      }
      if (nearCount / samples.length >= 0.65) {
        const area = shBox.width * shBox.height;
        if (area < bestShapeArea) {
          bestShapeArea = area;
          bestShapeId = sh.id;
        }
      }
    }
    if (bestShapeId) {
      return { shapeId: bestShapeId, strokeIds: new Set() };
    }

    // 2. Otherwise check non-eraser, non-highlighter strokes (single closed or multi-stroke enclosure).
    let singleMatch: { id: string; area: number } | null = null;
    const multiCandidates: Array<{ id: string; hitIndices: Set<number> }> = [];
    const paddedFill = expandRect(fillBox, 24);

    for (const s of strokes) {
      if (s.isEraser || s.isHighlighter || s.points.length < 2) continue;
      const sBox = strokeBounds(s);
      if (!sBox || !rectsIntersect(sBox, paddedFill)) continue;
      const pad = Math.max(14, s.lineWidth + 8);
      const padSq = pad * pad;

      const hitIndices = new Set<number>();
      for (let i = 0; i < samples.length; i++) {
        if (this.strokeMinDistSq(samples[i], s) <= padSq) {
          hitIndices.add(i);
        }
      }
      const coverage = hitIndices.size / samples.length;
      if (
        rectContainsRect(expandRect(sBox, pad), fillBox) &&
        fillBox.width >= sBox.width * 0.55 &&
        fillBox.height >= sBox.height * 0.55 &&
        coverage >= 0.65
      ) {
        const area = sBox.width * sBox.height;
        if (!singleMatch || area < singleMatch.area) {
          singleMatch = { id: s.id, area };
        }
      }

      const strokeSamples = this.sampleContourPoints(s.points, 16);
      let onFill = 0;
      for (const sp of strokeSamples) {
        for (let i = 0; i < outer.length; i++) {
          const a = outer[i];
          const b = outer[(i + 1) % outer.length];
          if (pointSegmentDistanceSquared(sp, a, b) <= padSq) {
            onFill += 1;
            break;
          }
        }
      }
      if (strokeSamples.length > 0 && onFill / strokeSamples.length >= 0.4 && hitIndices.size > 0) {
        multiCandidates.push({ id: s.id, hitIndices });
      }
    }

    if (singleMatch) {
      return { shapeId: null, strokeIds: new Set([singleMatch.id]) };
    }

    if (multiCandidates.length >= 2 && multiCandidates.length <= 6) {
      const union = new Set<number>();
      const ids = new Set<string>();
      for (const c of multiCandidates) {
        for (const idx of c.hitIndices) union.add(idx);
        ids.add(c.id);
      }
      if (union.size / samples.length >= 0.7) {
        return { shapeId: null, strokeIds: ids };
      }
    }

    return { shapeId: null, strokeIds: new Set() };
  }

  private expandSelectionWithGroupedShapeFills(
    strokeIds: string[],
    fillIds: string[],
    shapeIds: string[]
  ): { strokeIds: string[]; fillIds: string[]; shapeIds: string[] } {
    const sSet = new Set(strokeIds);
    const fSet = new Set(fillIds);
    const shSet = new Set(shapeIds);

    // Pass 1: explicit groupId closure.
    const activeGroups = new Set<string>();
    for (const s of this.state.strokes) {
      if (sSet.has(s.id) && s.groupId) activeGroups.add(s.groupId);
    }
    for (const f of this.state.fills) {
      if (fSet.has(f.id) && f.groupId) activeGroups.add(f.groupId);
    }
    for (const sh of this.state.shapes) {
      if (shSet.has(sh.id) && sh.groupId) activeGroups.add(sh.groupId);
    }
    if (activeGroups.size > 0) {
      for (const s of this.state.strokes) {
        if (s.groupId && activeGroups.has(s.groupId)) sSet.add(s.id);
      }
      for (const f of this.state.fills) {
        if (f.groupId && activeGroups.has(f.groupId)) fSet.add(f.id);
      }
      for (const sh of this.state.shapes) {
        if (sh.groupId && activeGroups.has(sh.groupId)) shSet.add(sh.id);
      }
    }

    // Pass 2: geometric fallback for fills without groupId (e.g. binary .wb reloads).
    const ungroupedFills = this.state.fills.filter((f) => !f.groupId);
    if (ungroupedFills.length > 0) {
      const boundaryCache = new Map<string, { shapeId: string | null; strokeIds: Set<string> }>();
      const getBoundary = (f: FillShape) => {
        let hit = boundaryCache.get(f.id);
        if (!hit) {
          hit = this.findEnclosingBoundaryForFill(f, this.state.shapes, this.state.strokes);
          boundaryCache.set(f.id, hit);
        }
        return hit;
      };

      const expandRect = (r: Rect, pad: number): Rect => ({
        x: r.x - pad,
        y: r.y - pad,
        width: r.width + pad * 2,
        height: r.height + pad * 2,
      });
      const rectContainsRect = (outerR: Rect, innerR: Rect) =>
        innerR.x >= outerR.x &&
        innerR.y >= outerR.y &&
        innerR.x + innerR.width <= outerR.x + outerR.width &&
        innerR.y + innerR.height <= outerR.y + outerR.height;

      for (const f of ungroupedFills) {
        if (!fSet.has(f.id)) continue;
        const b = getBoundary(f);
        if (b.shapeId) shSet.add(b.shapeId);
        for (const sid of b.strokeIds) sSet.add(sid);
      }

      for (const sh of this.state.shapes) {
        if (isLineLikeShape(sh.kind) || !shSet.has(sh.id)) continue;
        const pad = Math.max(14, sh.lineWidth + 8);
        const shPadded = expandRect(shapeRotatedBoundingBox(sh), pad);
        for (const f of ungroupedFills) {
          if (fSet.has(f.id)) continue;
          const fb = fillBoundingBox(f);
          if (!fb || !rectContainsRect(shPadded, fb)) continue;
          if (getBoundary(f).shapeId === sh.id) fSet.add(f.id);
        }
      }

      const candidateStrokes = this.state.strokes.filter(
        (s) => sSet.has(s.id) && !s.isEraser && !s.isHighlighter
      );
      for (const s of candidateStrokes) {
        const sb = strokeBounds(s);
        if (!sb) continue;
        const pad = Math.max(14, s.lineWidth + 8);
        const sPadded = expandRect(sb, pad);
        for (const f of ungroupedFills) {
          if (fSet.has(f.id)) continue;
          const fb = fillBoundingBox(f);
          if (!fb || !rectsIntersect(sPadded, fb)) continue;
          const b = getBoundary(f);
          if (b.strokeIds.has(s.id)) {
            fSet.add(f.id);
            for (const sid of b.strokeIds) sSet.add(sid);
          }
        }
      }
    }

    return {
      strokeIds: Array.from(sSet),
      fillIds: Array.from(fSet),
      shapeIds: Array.from(shSet),
    };
  }

  private onlyGroupedFillsForSingleShape(shapeId: string): boolean {
    if (this.state.selectedFillIds.length === 0) return true;
    const sh = this.state.shapes.find((x) => x.id === shapeId);
    if (!sh) return false;
    const fSet = new Set(this.state.selectedFillIds);
    for (const f of this.state.fills) {
      if (!fSet.has(f.id)) continue;
      if (f.groupId && sh.groupId && f.groupId === sh.groupId) continue;
      if (!f.groupId && this.findEnclosingBoundaryForFill(f, [sh], []).shapeId === shapeId) {
        continue;
      }
      return false;
    }
    return true;
  }

  private applyReplaceFillSubtraction(
    existingFills: FillShape[],
    incoming: FillShape
  ): FillShape[] {
    const newBox = fillBoundingBox(incoming);
    if (!newBox) return existingFills;
    const out: FillShape[] = [];
    for (const existing of existingFills) {
      const oldBox = fillBoundingBox(existing);
      if (!oldBox || !rectsIntersect(oldBox, newBox)) {
        out.push(existing);
        continue;
      }
      const remaining = subtractFillContours(existing, incoming);
      if (remaining && remaining.length > 0) {
        out.push({ ...existing, contours: remaining });
      }
    }
    return out;
  }

  // MARK: - Freehand Fill Draw (Tap to Flood-Fill, Drag to Draw & Fill)

  fillLoopCloseThreshold(scale = 1): number {
    return Math.max(24 / Math.max(scale, 0.25), 18);
  }

  beginFillDraw(point: Point): void {
    if (this.state.pdfDocument) {
      const pageIdx = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        point,
        this.state.currentPDFPageIndex
      );
      if (pageIdx === null) {
        this.emit({ fillDrawPoints: [], activeDrawingPDFPageIndex: null });
        return;
      }
      this.emit({ fillDrawPoints: [point], activeDrawingPDFPageIndex: pageIdx });
      return;
    }
    this.emit({ fillDrawPoints: [point] });
  }

  addFillDrawPoint(point: Point): void {
    const cur = this.state.fillDrawPoints;
    if (cur.length === 0) return;
    if (distanceSquared(cur[cur.length - 1], point) < 4) return;
    cur.push(point);
    this.emitLive();
  }

  cancelFillDraw(): void {
    if (this.state.fillDrawPoints.length === 0) return;
    this.emit({ fillDrawPoints: [], activeDrawingPDFPageIndex: null });
  }

  endFillDraw(scale = 1): boolean {
    const pts = this.state.fillDrawPoints;
    if (pts.length === 0) return false;
    this.emit({ fillDrawPoints: [], activeDrawingPDFPageIndex: null });

    const first = pts[0];
    const tapThreshold = 10 / Math.max(scale, 0.25);
    let maxDistSq = 0;
    for (const p of pts) {
      const d2 = distanceSquared(first, p);
      if (d2 > maxDistSq) maxDistSq = d2;
    }

    if (pts.length < 3 || maxDistSq <= tapThreshold * tapThreshold) {
      return this.floodFill(first);
    }

    const last = pts[pts.length - 1];
    const endDist = Math.hypot(last.x - first.x, last.y - first.y);

    // If the user swiped a nearly linear open stroke across/inside an existing enclosed shape
    // (rather than drawing a 2D closed polygon/loop), prefer flood-filling that shape instead
    // of auto-closing the swipe diagonally into a thin wedge.
    let pathLen = 0;
    let signedArea2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      if (i + 1 < pts.length) {
        pathLen += Math.hypot(b.x - a.x, b.y - a.y);
      }
      signedArea2 += a.x * b.y - b.x * a.y;
    }
    const polyArea = Math.abs(signedArea2) * 0.5;
    const isLinearOpenSwipe =
      endDist >= Math.max(tapThreshold, pathLen * 0.55) &&
      polyArea < Math.max(24, pathLen * (4 / Math.max(scale, 0.25)));
    if (isLinearOpenSwipe) {
      const mid = pts[Math.floor(pts.length / 2)];
      if (this.floodFill(mid) || this.floodFill(first)) {
        return true;
      }
    }

    const autoClose = this.state.fillSettings.autoCloseDrawnShape !== false;
    if (!autoClose && endDist > this.fillLoopCloseThreshold(scale)) {
      return false;
    }

    const contour = endDist > 1.5 ? [...pts, first] : [...pts];
    this.recordUndo();

    const drawOutline = this.state.fillSettings.drawOutline !== false;
    const groupId = drawOutline ? generateId() : undefined;

    const newFill: FillShape = {
      id: generateId(),
      contours: [contour],
      color: this.activeFillColor,
      opacity: this.state.fillSettings.opacity,
      presetIndex: this.state.fillPresetIndex,
      ...(groupId ? { groupId } : {}),
    };

    const baseFills =
      this.state.fillSettings.overlapMode === 'replace'
        ? this.applyReplaceFillSubtraction(this.state.fills, newFill)
        : this.state.fills;

    if (drawOutline) {
      const outlineStroke: Stroke = {
        id: generateId(),
        points: contour,
        color: this.activePenColor,
        lineWidth: this.state.penSettings.thickness,
        isEraser: false,
        presetIndex: this.state.penPresetIndex,
        isCatmullRom: true,
        isSharpie: false,
        ...(groupId ? { groupId } : {}),
      };
      this.emit(
        {
          fills: [...baseFills, newFill],
          strokes: [...this.state.strokes, outlineStroke],
          ...this.syncUndoFlags(),
        },
        true
      );
    } else {
      this.emit({ fills: [...baseFills, newFill], ...this.syncUndoFlags() }, true);
    }

    this.scheduleAutoSave();
    return true;
  }

  // MARK: - Lasso & Tap-to-Select

  beginLasso(point: Point): void {
    this.emit({ selectionLasso: [point], showQuickMenu: false });
  }

  addLassoPoint(point: Point): void {
    const cur = this.state.selectionLasso;
    if (cur.length > 0 && distanceSquared(cur[cur.length - 1], point) < 25) return;
    cur.push(point);
    this.emitLive();
  }

  endLasso(scale = 1): void {
    const lasso = this.state.selectionLasso;
    if (lasso.length < 3) {
      const tapPoint = lasso[0];
      this.emit({ selectionLasso: [] });
      if (tapPoint) {
        this.selectElement(tapPoint, scale);
      }
      return;
    }

    // Lasso bounding box for spatial query
    let minX = lasso[0].x;
    let maxX = minX;
    let minY = lasso[0].y;
    let maxY = minY;
    for (const p of lasso) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const lassoBox: Rect = { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };

    const hitStrokes: string[] = [];
    this.spatialGrid.sync(this.state.strokes);
    for (const idx of this.spatialGrid.queryIndices(lassoBox)) {
      const s = this.state.strokes[idx];
      if (s.isEraser) continue;
      if (s.points.some((p) => pointInPolygon(p, lasso))) {
        hitStrokes.push(s.id);
      }
    }

    const hitFills: string[] = [];
    for (const f of this.state.fills) {
      const fb = fillBoundingBox(f);
      if (!fb) continue;
      const center = { x: fb.x + fb.width / 2, y: fb.y + fb.height / 2 };
      if (
        pointInPolygon(center, lasso) ||
        (f.contours[0] && f.contours[0].some((p) => pointInPolygon(p, lasso)))
      ) {
        hitFills.push(f.id);
      }
    }

    const hitImages: string[] = [];
    for (const img of this.state.placedImages) {
      if (
        pointInPolygon(imageCenter(img), lasso) ||
        imageRotatedCorners(img).some((c) => pointInPolygon(c, lasso))
      ) {
        hitImages.push(img.id);
      }
    }

    const hitShapes: string[] = [];
    for (const sh of this.state.shapes) {
      if (
        pointInPolygon(shapeCenter(sh), lasso) ||
        shapeRotatedCorners(sh).some((c) => pointInPolygon(c, lasso))
      ) {
        hitShapes.push(sh.id);
      }
    }

    const hitTexts: string[] = [];
    for (const lbl of this.state.textLabels) {
      if (
        pointInPolygon(textLabelCenter(lbl), lasso) ||
        textLabelRotatedCorners(lbl).some((c) => pointInPolygon(c, lasso))
      ) {
        hitTexts.push(lbl.id);
      }
    }

    if (
      hitStrokes.length === 0 &&
      hitFills.length === 0 &&
      hitImages.length === 0 &&
      hitShapes.length === 0 &&
      hitTexts.length === 0
    ) {
      this.clearSelection();
      this.emit({ selectionLasso: [] });
      return;
    }

    const expanded = this.expandSelectionWithGroupedShapeFills(hitStrokes, hitFills, hitShapes);
    const bounds = this.selectionBoundsRect(
      expanded.strokeIds,
      expanded.fillIds,
      hitImages,
      expanded.shapeIds,
      hitTexts,
      8
    );
    const isSingle2DShapeGroup =
      hitImages.length === 0 &&
      hitTexts.length === 0 &&
      expanded.strokeIds.length === 0 &&
      expanded.shapeIds.length === 1 &&
      !isLineLikeShape(
        this.state.shapes.find((x) => x.id === expanded.shapeIds[0])?.kind ?? 'line'
      );

    this.recordUndo();
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: expanded.strokeIds,
      selectedFillIds: expanded.fillIds,
      selectedImageIds: hitImages,
      selectedShapeIds: expanded.shapeIds,
      selectedTextIds: hitTexts,
      selectionBoundary: isSingle2DShapeGroup
        ? []
        : bounds
        ? paddedBoundingPolygon(bounds)
        : lasso,
      selectionLasso: [],
      ...this.syncUndoFlags(),
    });
  }

  private selectionBoundsRect(
    strokeIds: string[],
    fillIds: string[],
    imageIds: string[],
    shapeIds: string[],
    textIds: string[],
    padding = 8
  ): Rect | null {
    const sSet = new Set(strokeIds);
    const fSet = new Set(fillIds);
    const iSet = new Set(imageIds);
    const shSet = new Set(shapeIds);
    const tSet = new Set(textIds);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (r: Rect | null) => {
      if (!r || r.width < 0 || r.height < 0) return;
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxX) maxX = r.x + r.width;
      if (r.y + r.height > maxY) maxY = r.y + r.height;
    };

    for (const s of this.state.strokes) {
      if (sSet.has(s.id)) include(strokeBounds(s));
    }
    for (const f of this.state.fills) {
      if (fSet.has(f.id)) include(fillBoundingBox(f));
    }
    for (const img of this.state.placedImages) {
      if (iSet.has(img.id)) include(imageRotatedBoundingBox(img));
    }
    for (const sh of this.state.shapes) {
      if (shSet.has(sh.id)) include(shapeRotatedBoundingBox(sh));
    }
    for (const lbl of this.state.textLabels) {
      if (tSet.has(lbl.id)) include(textLabelRotatedBoundingBox(lbl));
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
    return {
      x: minX - padding,
      y: minY - padding,
      width: Math.max(1, maxX - minX + padding * 2),
      height: Math.max(1, maxY - minY + padding * 2),
    };
  }

  /**
   * Tight canvas-space bounding box enclosing all currently selected canvas objects
   * (with `padding` pt margin), or `null` when nothing is selected.
   */
  getSelectionBoundsRect(padding = 6): Rect | null {
    const s = this.state;
    if (
      s.selectedStrokeIds.length === 0 &&
      s.selectedFillIds.length === 0 &&
      s.selectedImageIds.length === 0 &&
      s.selectedShapeIds.length === 0 &&
      s.selectedTextIds.length === 0
    ) {
      return null;
    }
    return this.selectionBoundsRect(
      s.selectedStrokeIds,
      s.selectedFillIds,
      s.selectedImageIds,
      s.selectedShapeIds,
      s.selectedTextIds,
      padding
    );
  }

  private hitTestStroke(point: Point, scale: number): Stroke | null {
    const baseRadius = Math.max(10, 12 / Math.max(scale, 0.1));
    const qR = baseRadius + 24;
    const queryRect: Rect = { x: point.x - qR, y: point.y - qR, width: qR * 2, height: qR * 2 };
    this.spatialGrid.sync(this.state.strokes);
    const candidates = this.spatialGrid.queryIndices(queryRect).sort((a, b) =>
      compareZOrderRank(
        effectiveZOrderRank(this.state.strokes[b].zOrder, 3, b),
        effectiveZOrderRank(this.state.strokes[a].zOrder, 3, a)
      )
    );
    for (const idx of candidates) {
      const s = this.state.strokes[idx];
      if (s.isEraser || s.points.length === 0) continue;
      const halfW = (s.isSharpie ? s.lineWidth + 3 : s.lineWidth) / 2;
      const hitR = baseRadius + halfW;
      const hitRSq = hitR * hitR;
      if (s.points.length === 1) {
        if (distanceSquared(point, s.points[0]) <= hitRSq) return s;
      } else {
        for (let i = 0; i < s.points.length - 1; i++) {
          if (pointSegmentDistanceSquared(point, s.points[i], s.points[i + 1]) <= hitRSq) {
            return s;
          }
        }
      }
    }
    return null;
  }

  private hitTestFill(point: Point): FillShape | null {
    for (let i = this.state.fills.length - 1; i >= 0; i--) {
      const f = this.state.fills[i];
      if (fillContainsPoint(f, point)) return f;
    }
    return null;
  }

  hitTestImage(point: Point): string | null {
    for (let i = this.state.placedImages.length - 1; i >= 0; i--) {
      const img = this.state.placedImages[i];
      if (imageContainsPoint(img, point)) return img.id;
    }
    return null;
  }

  hitTestShape(point: Point, scale = 1): CanvasShape | null {
    const tol = Math.max(10, 12 / Math.max(scale, 0.1));
    for (let i = this.state.shapes.length - 1; i >= 0; i--) {
      const sh = this.state.shapes[i];
      if (shapeContainsPoint(sh, point, tol)) return sh;
    }
    return null;
  }

  hitTestTextLabel(point: Point): TextLabel | null {
    for (let i = this.state.textLabels.length - 1; i >= 0; i--) {
      const lbl = this.state.textLabels[i];
      if (textLabelContainsPoint(lbl, point, 6)) return lbl;
    }
    return null;
  }

  /**
   * Hit-tests currently selected text labels and distinguishes between hovering near the border
   * ('edge' -> move) versus over the text content ('interior' -> I-beam / edit).
   */
  hitTestSelectedTextZone(
    point: Point,
    scale = 1
  ): { label: TextLabel; zone: 'edge' | 'interior' } | null {
    if (this.state.selectedTextIds.length === 0) return null;
    const selSet = new Set(this.state.selectedTextIds);
    const safeScale = Math.max(scale, 0.2);
    const outerPad = Math.max(10, 12 / safeScale);
    const innerBandX = Math.max(5, 6 / safeScale);
    const innerBandY = Math.max(4, 5 / safeScale);
    for (let i = this.state.textLabels.length - 1; i >= 0; i--) {
      const lbl = this.state.textLabels[i];
      if (!selSet.has(lbl.id)) continue;
      const s = textLabelSize(lbl);
      const c = textLabelCenter(lbl);
      const localPt = lbl.rotation ? rotatePoint(point, c, -lbl.rotation) : point;
      const dx = Math.abs(localPt.x - c.x);
      const dy = Math.abs(localPt.y - c.y);
      if (dx <= s.width / 2 + outerPad && dy <= s.height / 2 + outerPad) {
        const insetX = Math.min(innerBandX, s.width * 0.22);
        const insetY = Math.min(innerBandY, s.height * 0.24);
        if (dx <= Math.max(0, s.width / 2 - insetX) && dy <= Math.max(0, s.height / 2 - insetY)) {
          return { label: lbl, zone: 'interior' };
        }
        return { label: lbl, zone: 'edge' };
      }
    }
    return null;
  }

  hasElement(point: Point, scale = 1): boolean {
    return (
      this.hitTestTextLabel(point) !== null ||
      this.hitTestStroke(point, scale) !== null ||
      this.hitTestShape(point, scale) !== null ||
      this.hitTestFill(point) !== null ||
      this.hitTestImage(point) !== null
    );
  }

  selectElement(point: Point, scale = 1): boolean {
    type Candidate =
      | { kind: 'text'; item: TextLabel }
      | { kind: 'stroke'; item: Stroke }
      | { kind: 'shape'; item: CanvasShape }
      | { kind: 'fill'; item: FillShape }
      | { kind: 'image'; id: string };

    let best: { rank: ZOrderRank; candidate: Candidate } | null = null;
    const consider = (rank: ZOrderRank, candidate: Candidate) => {
      if (!best || compareZOrderRank(rank, best.rank) > 0) {
        best = { rank, candidate };
      }
    };

    for (let i = 0; i < this.state.textLabels.length; i++) {
      const lbl = this.state.textLabels[i];
      if (textLabelContainsPoint(lbl, point, 6)) {
        consider(effectiveZOrderRank(lbl.zOrder, 4, i), { kind: 'text', item: lbl });
      }
    }

    const stroke = this.hitTestStroke(point, scale);
    if (stroke) {
      const idx = this.state.strokes.findIndex((s) => s.id === stroke.id);
      if (idx >= 0) {
        consider(effectiveZOrderRank(stroke.zOrder, 3, idx), { kind: 'stroke', item: stroke });
      }
    }

    const shapeTol = Math.max(10, 12 / Math.max(scale, 0.1));
    for (let i = 0; i < this.state.shapes.length; i++) {
      const sh = this.state.shapes[i];
      if (shapeContainsPoint(sh, point, shapeTol)) {
        consider(effectiveZOrderRank(sh.zOrder, 2, i), { kind: 'shape', item: sh });
      }
    }

    for (let i = 0; i < this.state.fills.length; i++) {
      const f = this.state.fills[i];
      if (fillContainsPoint(f, point)) {
        consider(effectiveZOrderRank(f.zOrder, 1, i), { kind: 'fill', item: f });
      }
    }

    for (let i = 0; i < this.state.placedImages.length; i++) {
      const img = this.state.placedImages[i];
      if (imageContainsPoint(img, point)) {
        consider(effectiveZOrderRank(img.zOrder, 0, i), { kind: 'image', id: img.id });
      }
    }

    if (!best) return false;
    const winner = (best as { rank: ZOrderRank; candidate: Candidate }).candidate;

    this.recordUndo();
    this.resetSelectionRotationTracking();
    if (winner.kind === 'text') {
      this.emit({
        selectedStrokeIds: [],
        selectedFillIds: [],
        selectedImageIds: [],
        selectedShapeIds: [],
        selectedTextIds: [winner.item.id],
        selectionBoundary: [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      });
    } else if (winner.kind === 'stroke') {
      const expanded = this.expandSelectionWithGroupedShapeFills([winner.item.id], [], []);
      const box = this.selectionBoundsRect(expanded.strokeIds, expanded.fillIds, [], expanded.shapeIds, [], 8);
      this.emit({
        selectedStrokeIds: expanded.strokeIds,
        selectedFillIds: expanded.fillIds,
        selectedImageIds: [],
        selectedShapeIds: expanded.shapeIds,
        selectedTextIds: [],
        selectionBoundary: box ? paddedBoundingPolygon(box) : [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      });
    } else if (winner.kind === 'shape') {
      const expanded = this.expandSelectionWithGroupedShapeFills([], [], [winner.item.id]);
      const box =
        expanded.strokeIds.length > 0
          ? this.selectionBoundsRect(expanded.strokeIds, expanded.fillIds, [], expanded.shapeIds, [], 8)
          : null;
      this.emit({
        selectedStrokeIds: expanded.strokeIds,
        selectedFillIds: expanded.fillIds,
        selectedImageIds: [],
        selectedShapeIds: expanded.shapeIds,
        selectedTextIds: [],
        selectionBoundary: box ? paddedBoundingPolygon(box) : [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      });
    } else if (winner.kind === 'fill') {
      const expanded = this.expandSelectionWithGroupedShapeFills([], [winner.item.id], []);
      const isSingle2DShapeGroup =
        expanded.strokeIds.length === 0 &&
        expanded.shapeIds.length === 1 &&
        !isLineLikeShape(
          this.state.shapes.find((x) => x.id === expanded.shapeIds[0])?.kind ?? 'line'
        );
      const box = isSingle2DShapeGroup
        ? null
        : this.selectionBoundsRect(expanded.strokeIds, expanded.fillIds, [], expanded.shapeIds, [], 8);
      this.emit({
        selectedStrokeIds: expanded.strokeIds,
        selectedFillIds: expanded.fillIds,
        selectedImageIds: [],
        selectedShapeIds: expanded.shapeIds,
        selectedTextIds: [],
        selectionBoundary: box ? paddedBoundingPolygon(box) : [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      });
    } else {
      this.emit({
        selectedStrokeIds: [],
        selectedFillIds: [],
        selectedImageIds: [winner.id],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectionBoundary: [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      });
    }
    return true;
  }

  resetSelectionRotationTracking(): void {
    this.selectionRotationPivot = null;
    this.liveRotateDelta = 0;
    this.rotateSnapshotTaken = false;
    this.liveBoundConnectorIds.clear();
    this.rotHandleCache = null;
    if (
      this.state.isRotating ||
      this.state.selectionRotationAngle !== 0 ||
      this.state.isRotationSnapped
    ) {
      this.emit({
        isRotating: false,
        selectionRotationAngle: 0,
        isRotationSnapped: false,
      });
    }
  }

  beginMarqueeSelection(point: Point): void {
    this.emit({ selectionMarqueeRect: { x: point.x, y: point.y, width: 0, height: 0 } });
  }

  updateMarqueeSelection(start: Point, current: Point): void {
    this.emitLive({
      selectionMarqueeRect: {
        x: Math.min(start.x, current.x),
        y: Math.min(start.y, current.y),
        width: Math.abs(current.x - start.x),
        height: Math.abs(current.y - start.y),
      },
    });
  }

  endMarqueeSelection(scale = 1): void {
    const rect = this.state.selectionMarqueeRect;
    if (!rect) return;
    this.emit({ selectionMarqueeRect: null });
    const minDrag = 6 / Math.max(scale, 0.1);
    if (rect.width < minDrag && rect.height < minDrag) {
      this.selectElement({ x: rect.x, y: rect.y }, scale);
      return;
    }

    const inRect = (p: Point) =>
      p.x >= rect.x && p.x <= rect.x + rect.width && p.y >= rect.y && p.y <= rect.y + rect.height;
    const boxesOverlap = (a: Rect, b: Rect) =>
      a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;

    const hitStrokes: string[] = [];
    this.spatialGrid.sync(this.state.strokes);
    for (const idx of this.spatialGrid.queryIndices(rect)) {
      const s = this.state.strokes[idx];
      if (s.isEraser) continue;
      if (s.points.some(inRect)) hitStrokes.push(s.id);
    }

    const hitFills: string[] = [];
    for (const f of this.state.fills) {
      const fb = fillBoundingBox(f);
      if (fb && boxesOverlap(fb, rect)) hitFills.push(f.id);
    }

    const hitImages: string[] = [];
    for (const img of this.state.placedImages) {
      if (boxesOverlap(imageRotatedBoundingBox(img), rect)) hitImages.push(img.id);
    }

    const hitShapes: string[] = [];
    for (const sh of this.state.shapes) {
      if (boxesOverlap(shapeRotatedBoundingBox(sh), rect)) hitShapes.push(sh.id);
    }

    const hitTexts: string[] = [];
    for (const lbl of this.state.textLabels) {
      if (boxesOverlap(textLabelRotatedBoundingBox(lbl), rect)) hitTexts.push(lbl.id);
    }

    if (
      hitStrokes.length === 0 &&
      hitFills.length === 0 &&
      hitImages.length === 0 &&
      hitShapes.length === 0 &&
      hitTexts.length === 0
    ) {
      this.clearSelection();
      return;
    }

    const expanded = this.expandSelectionWithGroupedShapeFills(hitStrokes, hitFills, hitShapes);
    const bounds = this.selectionBoundsRect(
      expanded.strokeIds,
      expanded.fillIds,
      hitImages,
      expanded.shapeIds,
      hitTexts,
      8
    );
    const isSingle2DShapeGroup =
      hitImages.length === 0 &&
      hitTexts.length === 0 &&
      expanded.strokeIds.length === 0 &&
      expanded.shapeIds.length === 1 &&
      !isLineLikeShape(
        this.state.shapes.find((x) => x.id === expanded.shapeIds[0])?.kind ?? 'line'
      );

    this.recordUndo();
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: expanded.strokeIds,
      selectedFillIds: expanded.fillIds,
      selectedImageIds: hitImages,
      selectedShapeIds: expanded.shapeIds,
      selectedTextIds: hitTexts,
      selectedPDFRedactionId: null,
      selectedPDFLoupeId: null,
      selectionBoundary: isSingle2DShapeGroup ? [] : paddedBoundingPolygon(bounds ?? rect),
      ...this.syncUndoFlags(),
    });
  }

  clearSelection(): void {
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectedPDFRedactionId: null,
      selectedPDFLoupeId: null,
      selectionBoundary: [],
      isActivelyTransformingSelection: false,
      showQuickMenu: false,
    });
  }

  clearLassoSelection(): void {
    if (this.state.isRotating) this.commitRotate();
    if (this.isMoving || this.isResizing) this.commitMove();
    this.pendingDeselectPoint = null;
    this.resetSelectionRotationTracking();
    this.emit({
      selectedStrokeIds: [],
      selectedImageIds: [],
      selectedFillIds: [],
      selectedShapeIds: [],
      selectedTextIds: [],
      selectedPDFRedactionId: null,
      selectedPDFLoupeId: null,
      selectionBoundary: [],
      selectionLasso: [],
      selectionMarqueeRect: null,
      isActivelyTransformingSelection: false,
      showQuickMenu: false,
    });
  }

  isPointInSelectionBoundary(point: Point): boolean {
    return pointInPolygon(point, this.state.selectionBoundary);
  }

  isPointOnSelectedItem(point: Point): boolean {
    if (this.state.selectedStrokeIds.length > 0) {
      const selS = new Set(this.state.selectedStrokeIds);
      const thresh = 15;
      const threshSq = thresh * thresh;
      for (const s of this.state.strokes) {
        if (!selS.has(s.id) || s.points.length === 0) continue;
        if (s.points.length === 1) {
          if (distanceSquared(point, s.points[0]) < threshSq) return true;
          continue;
        }
        const sb = strokeBounds(s);
        if (
          !sb ||
          point.x < sb.x - thresh ||
          point.x > sb.x + sb.width + thresh ||
          point.y < sb.y - thresh ||
          point.y > sb.y + sb.height + thresh
        ) {
          continue;
        }
        for (let i = 0; i < s.points.length - 1; i++) {
          if (pointSegmentDistanceSquared(point, s.points[i], s.points[i + 1]) < threshSq) {
            return true;
          }
        }
      }
    }
    if (this.state.selectedImageIds.length > 0) {
      const selI = new Set(this.state.selectedImageIds);
      for (const img of this.state.placedImages) {
        if (selI.has(img.id) && imageContainsPoint(img, point)) return true;
      }
    }
    if (this.state.selectedShapeIds.length > 0) {
      const selSh = new Set(this.state.selectedShapeIds);
      for (const sh of this.state.shapes) {
        if (!selSh.has(sh.id)) continue;
        const rb = shapeRotatedBoundingBox(sh);
        const pad = Math.max(14, sh.lineWidth / 2 + 6) + 4;
        if (
          point.x < rb.x - pad ||
          point.x > rb.x + rb.width + pad ||
          point.y < rb.y - pad ||
          point.y > rb.y + rb.height + pad
        ) {
          continue;
        }
        if (shapeContainsPoint(sh, point, 14)) return true;
        if (!isLineLikeShape(sh.kind)) {
          const local = sh.rotation ? rotatePoint(point, shapeCenter(sh), -sh.rotation) : point;
          const r = shapeRect(sh);
          if (local.x >= r.x && local.x <= r.x + r.width && local.y >= r.y && local.y <= r.y + r.height) {
            return true;
          }
        }
      }
    }
    if (this.state.selectedTextIds.length > 0) {
      const selT = new Set(this.state.selectedTextIds);
      for (const lbl of this.state.textLabels) {
        if (selT.has(lbl.id) && textLabelContainsPoint(lbl, point, 8)) return true;
      }
    }
    if (this.state.selectedFillIds.length > 0) {
      const selF = new Set(this.state.selectedFillIds);
      for (const f of this.state.fills) {
        if (selF.has(f.id) && fillContainsPoint(f, point)) return true;
      }
    }
    return false;
  }

  // MARK: - Rotation Handle & Resize Handles

  private getBaseRotationHandleGeometry(): {
    pivot: Point;
    up: Point;
    maxExtent: number;
    displayAngleRadians: number;
  } | null {
    if (!this.hasSelection) return null;
    const st = this.state;
    const baseAngle = st.isRotating ? this.rotateInitialSelectionAngle : st.selectionRotationAngle;
    const c = this.rotHandleCache;
    if (
      c &&
      c.selectedStrokeIds === st.selectedStrokeIds &&
      c.selectedFillIds === st.selectedFillIds &&
      c.selectedImageIds === st.selectedImageIds &&
      c.selectedShapeIds === st.selectedShapeIds &&
      c.selectedTextIds === st.selectedTextIds &&
      c.strokes === st.strokes &&
      c.fills === st.fills &&
      c.placedImages === st.placedImages &&
      c.shapes === st.shapes &&
      c.textLabels === st.textLabels &&
      c.selectionBoundary === st.selectionBoundary &&
      c.selectionRotationAngle === baseAngle &&
      c.selectionRotationPivot === this.selectionRotationPivot
    ) {
      return c.result;
    }

    let result: { pivot: Point; up: Point; maxExtent: number; displayAngleRadians: number } | null = null;

    if (
      st.selectedStrokeIds.length === 0 &&
      st.selectedFillIds.length === 0 &&
      st.selectedShapeIds.length === 0 &&
      st.selectedTextIds.length === 0 &&
      st.selectedImageIds.length === 1
    ) {
      const img = st.placedImages.find((im) => im.id === st.selectedImageIds[0]);
      if (img) {
        const pivot = imageCenter(img);
        const angle = normalizeAngle(img.rotation);
        const up = { x: Math.sin(angle), y: -Math.cos(angle) };
        result = { pivot, up, maxExtent: img.size.height / 2, displayAngleRadians: angle };
      }
    } else if (
      st.selectedStrokeIds.length === 0 &&
      st.selectedImageIds.length === 0 &&
      st.selectedTextIds.length === 0 &&
      st.selectedShapeIds.length === 1 &&
      this.onlyGroupedFillsForSingleShape(st.selectedShapeIds[0])
    ) {
      const sh = st.shapes.find((x) => x.id === st.selectedShapeIds[0]);
      if (sh && !isLineLikeShape(sh.kind)) {
        const pivot = shapeCenter(sh);
        const angle = normalizeAngle(sh.rotation);
        const up = { x: Math.sin(angle), y: -Math.cos(angle) };
        result = { pivot, up, maxExtent: shapeRect(sh).height / 2, displayAngleRadians: angle };
      }
    } else if (
      st.selectedStrokeIds.length === 0 &&
      st.selectedFillIds.length === 0 &&
      st.selectedImageIds.length === 0 &&
      st.selectedShapeIds.length === 0 &&
      st.selectedTextIds.length === 1
    ) {
      const lbl = st.textLabels.find((x) => x.id === st.selectedTextIds[0]);
      if (lbl) {
        const sz = textLabelSize(lbl);
        const pivot = { x: lbl.position.x + sz.width / 2, y: lbl.position.y + sz.height / 2 };
        const angle = normalizeAngle(lbl.rotation);
        const up = { x: Math.sin(angle), y: -Math.cos(angle) };
        result = { pivot, up, maxExtent: sz.height / 2, displayAngleRadians: angle };
      }
    }

    if (!result) {
      const selS = st.selectedStrokeIds.length > 0 ? new Set(st.selectedStrokeIds) : null;
      const selI = st.selectedImageIds.length > 0 ? new Set(st.selectedImageIds) : null;
      const selF = st.selectedFillIds.length > 0 ? new Set(st.selectedFillIds) : null;
      const selSh = st.selectedShapeIds.length > 0 ? new Set(st.selectedShapeIds) : null;
      const selT = st.selectedTextIds.length > 0 ? new Set(st.selectedTextIds) : null;
      const selStrokes = selS ? st.strokes.filter((s) => selS.has(s.id)) : [];
      const selImages = selI ? st.placedImages.filter((im) => selI.has(im.id)) : [];
      const selFills = selF ? st.fills.filter((f) => selF.has(f.id)) : [];
      const selShapes = selSh ? st.shapes.filter((sh) => selSh.has(sh.id)) : [];
      const selTexts = selT ? st.textLabels.filter((lbl) => selT.has(lbl.id)) : [];
      const box = boundingBox(selStrokes, selImages, selFills, 0, selShapes, selTexts);
      if (box) {
        const pivot =
          this.selectionRotationPivot ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const angle = normalizeAngle(baseAngle);
        const up = { x: Math.sin(angle), y: -Math.cos(angle) };

        let maxExtent = 0;
        const consider = (p: Point) => {
          const proj = (p.x - pivot.x) * up.x + (p.y - pivot.y) * up.y;
          if (proj > maxExtent) maxExtent = proj;
        };
        for (const s of selStrokes) for (const p of s.points) consider(p);
        for (const f of selFills) for (const loop of f.contours) for (const p of loop) consider(p);
        for (const img of selImages) for (const pt of imageRotatedCorners(img)) consider(pt);
        for (const sh of selShapes) for (const pt of shapeRotatedCorners(sh)) consider(pt);
        for (const lbl of selTexts) for (const pt of textLabelRotatedCorners(lbl)) consider(pt);
        for (const p of st.selectionBoundary) consider(p);

        result = { pivot, up, maxExtent, displayAngleRadians: angle };
      }
    }

    this.rotHandleCache = {
      selectedStrokeIds: st.selectedStrokeIds,
      selectedFillIds: st.selectedFillIds,
      selectedImageIds: st.selectedImageIds,
      selectedShapeIds: st.selectedShapeIds,
      selectedTextIds: st.selectedTextIds,
      strokes: st.strokes,
      fills: st.fills,
      placedImages: st.placedImages,
      shapes: st.shapes,
      textLabels: st.textLabels,
      selectionBoundary: st.selectionBoundary,
      selectionRotationAngle: baseAngle,
      selectionRotationPivot: this.selectionRotationPivot,
      result,
    };
    return result;
  }

  rotationHandleGeometry(scale: number): RotationHandleGeometry | null {
    const base = this.getBaseRotationHandleGeometry();
    if (!base) return null;
    const stemLength = 28 / Math.max(scale, 0.1);
    const st = this.state;

    if (st.isRotating) {
      const pivot = this.rotatePivot;
      const angle = normalizeAngle(st.selectionRotationAngle);
      const up = { x: Math.sin(angle), y: -Math.cos(angle) };
      return {
        pivot,
        stemStart: { x: pivot.x + up.x * base.maxExtent, y: pivot.y + up.y * base.maxExtent },
        handleCenter: {
          x: pivot.x + up.x * (base.maxExtent + stemLength),
          y: pivot.y + up.y * (base.maxExtent + stemLength),
        },
        displayAngleRadians: angle,
      };
    }

    const dx = this.isMoving && st.isMovingSelection ? this.liveMoveDelta.dx : 0;
    const dy = this.isMoving && st.isMovingSelection ? this.liveMoveDelta.dy : 0;
    const pivot = dx !== 0 || dy !== 0 ? { x: base.pivot.x + dx, y: base.pivot.y + dy } : base.pivot;

    return {
      pivot,
      stemStart: {
        x: pivot.x + base.up.x * base.maxExtent,
        y: pivot.y + base.up.y * base.maxExtent,
      },
      handleCenter: {
        x: pivot.x + base.up.x * (base.maxExtent + stemLength),
        y: pivot.y + base.up.y * (base.maxExtent + stemLength),
      },
      displayAngleRadians: base.displayAngleRadians,
    };
  }

  hitTestRotateHandle(point: Point, scale = 1): boolean {
    const geom = this.rotationHandleGeometry(scale);
    if (!geom) return false;
    const r = 16 / Math.max(scale, 0.1);
    return distanceSquared(point, geom.handleCenter) <= r * r;
  }

  hitTestResizeHandle(point: Point, scale = 1): { imgId: string; corner: number } | null {
    const r = Math.max(10, 12 / Math.max(scale, 0.1));
    const rSq = r * r;
    const selI = new Set(this.state.selectedImageIds);
    for (const img of this.state.placedImages) {
      if (!selI.has(img.id)) continue;
      const corners = imageRotatedCorners(img);
      for (let c = 0; c < corners.length; c++) {
        if (distanceSquared(point, corners[c]) <= rSq) {
          return { imgId: img.id, corner: c };
        }
      }
    }
    return null;
  }

  hitTestShapeHandle(point: Point, scale = 1): { shapeId: string; handleIndex: number } | null {
    const r = Math.max(10, 12 / Math.max(scale, 0.1));
    const rSq = r * r;
    const selSh = new Set(this.state.selectedShapeIds);
    for (const sh of this.state.shapes) {
      if (!selSh.has(sh.id)) continue;
      const handles = shapeRotatedCorners(sh);
      for (let i = 0; i < handles.length; i++) {
        if (distanceSquared(point, handles[i]) <= rSq) {
          return { shapeId: sh.id, handleIndex: i };
        }
      }
    }
    return null;
  }

  private computeLiveBoundConnectorIds(): Set<string> {
    const ids = new Set<string>();
    if (this.state.selectedShapeIds.length === 0) return ids;
    const selSh = new Set(this.state.selectedShapeIds);
    for (const sh of this.state.shapes) {
      if (selSh.has(sh.id) || !isLineLikeShape(sh.kind)) continue;
      if (
        (sh.startBinding && selSh.has(sh.startBinding.shapeId)) ||
        (sh.endBinding && selSh.has(sh.endBinding.shapeId))
      ) {
        ids.add(sh.id);
      }
    }
    return ids;
  }

  beginRotate(point: Point, scale = 1): void {
    const geom = this.rotationHandleGeometry(scale);
    if (!geom) return;
    this.isMoving = false;
    this.isResizing = false;
    this.liveMoveDelta = { dx: 0, dy: 0 };
    this.rotatePivot = geom.pivot;
    this.selectionRotationPivot = geom.pivot;
    this.rotateStartPointerAngle = Math.atan2(point.y - geom.pivot.y, point.x - geom.pivot.x);
    this.rotateInitialSelectionAngle = this.effectiveSelectionRotation;
    this.liveRotateDelta = 0;
    this.rotateSnapshotTaken = false;
    this.liveBoundConnectorIds = this.computeLiveBoundConnectorIds();

    this.emit({
      isMovingSelection: false,
      isActivelyTransformingSelection: true,
      isRotating: true,
      selectionRotationAngle: this.rotateInitialSelectionAngle,
      isRotationSnapped: false,
      showQuickMenu: false,
    });
  }

  updateRotate(point: Point, snapTo15Degrees = false): void {
    if (!this.state.isRotating) return;
    const curPointer = Math.atan2(point.y - this.rotatePivot.y, point.x - this.rotatePivot.x);
    const rawDelta = curPointer - this.rotateStartPointerAngle;
    const { angle: snappedTotal, snapped } = snapRotationAngle(
      this.rotateInitialSelectionAngle + rawDelta,
      snapTo15Degrees
    );
    const appliedDelta = snappedTotal - this.rotateInitialSelectionAngle;

    if (Math.abs(appliedDelta) > 1e-6 && !this.rotateSnapshotTaken) {
      this.recordUndo();
      this.rotateSnapshotTaken = true;
    }

    this.liveRotateDelta = appliedDelta;
    this.emitLive({
      selectionRotationAngle: snappedTotal,
      isRotationSnapped: snapped,
    });
  }

  commitRotate(): void {
    const didMutate = this.rotateSnapshotTaken;
    const appliedDelta = this.liveRotateDelta;
    const pivot = this.rotatePivot;
    this.liveRotateDelta = 0;
    this.rotateSnapshotTaken = false;
    this.liveBoundConnectorIds.clear();

    if (didMutate && Math.abs(appliedDelta) > 1e-6) {
      const cosA = Math.cos(appliedDelta);
      const sinA = Math.sin(appliedDelta);
      const rot = (p: Point): Point => {
        const dx = p.x - pivot.x;
        const dy = p.y - pivot.y;
        return { x: pivot.x + dx * cosA - dy * sinA, y: pivot.y + dx * sinA + dy * cosA };
      };

      const selS = this.state.selectedStrokeIds.length > 0 ? new Set(this.state.selectedStrokeIds) : null;
      const selF = this.state.selectedFillIds.length > 0 ? new Set(this.state.selectedFillIds) : null;
      const selI = this.state.selectedImageIds.length > 0 ? new Set(this.state.selectedImageIds) : null;
      const selSh = this.state.selectedShapeIds.length > 0 ? new Set(this.state.selectedShapeIds) : null;
      const selT = this.state.selectedTextIds.length > 0 ? new Set(this.state.selectedTextIds) : null;

      const nextStrokes = selS
        ? this.state.strokes.map((s) => (selS.has(s.id) ? { ...s, points: s.points.map(rot) } : s))
        : this.state.strokes;

      const nextFills = selF
        ? this.state.fills.map((f) =>
            selF.has(f.id) ? { ...f, contours: f.contours.map((loop) => loop.map(rot)) } : f
          )
        : this.state.fills;

      const nextImages = selI
        ? this.state.placedImages.map((img) => {
            if (!selI.has(img.id)) return img;
            const newCenter = rot(imageCenter(img));
            return {
              ...img,
              position: {
                x: newCenter.x - img.size.width / 2,
                y: newCenter.y - img.size.height / 2,
              },
              rotation: normalizeAngle(img.rotation + appliedDelta),
            };
          })
        : this.state.placedImages;

      const nextShapes = selSh
        ? this.resolveBoundConnectors(
            this.state.shapes.map((sh) => {
              if (!selSh.has(sh.id)) return sh;
              if (isLineLikeShape(sh.kind)) {
                const keepStart =
                  sh.startBinding && selSh.has(sh.startBinding.shapeId) ? sh.startBinding : null;
                const keepEnd =
                  sh.endBinding && selSh.has(sh.endBinding.shapeId) ? sh.endBinding : null;
                return {
                  ...sh,
                  start: rot(sh.start),
                  end: rot(sh.end),
                  rotation: 0,
                  startBinding: keepStart,
                  endBinding: keepEnd,
                };
              }
              const oc = shapeCenter(sh);
              const nc = rot(oc);
              const dx = nc.x - oc.x;
              const dy = nc.y - oc.y;
              return {
                ...sh,
                start: { x: sh.start.x + dx, y: sh.start.y + dy },
                end: { x: sh.end.x + dx, y: sh.end.y + dy },
                rotation: normalizeAngle(sh.rotation + appliedDelta),
              };
            })
          )
        : this.state.shapes;

      const nextTexts = selT
        ? this.state.textLabels.map((lbl) => {
            if (!selT.has(lbl.id)) return lbl;
            const sz = textLabelSize(lbl);
            const nc = rot({ x: lbl.position.x + sz.width / 2, y: lbl.position.y + sz.height / 2 });
            return {
              ...lbl,
              position: { x: nc.x - sz.width / 2, y: nc.y - sz.height / 2 },
              rotation: normalizeAngle(lbl.rotation + appliedDelta),
            };
          })
        : this.state.textLabels;

      const nextBoundary =
        this.state.selectionBoundary.length > 0
          ? this.state.selectionBoundary.map(rot)
          : this.state.selectionBoundary;

      this.spatialGrid.rebuild(nextStrokes);
      this.emit(
        {
          strokes: nextStrokes,
          fills: nextFills,
          placedImages: nextImages,
          shapes: nextShapes,
          textLabels: nextTexts,
          selectionBoundary: nextBoundary,
          isRotating: false,
          isActivelyTransformingSelection: false,
          isRotationSnapped: false,
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
    } else if (didMutate) {
      this.emit({ isRotating: false, isActivelyTransformingSelection: false, isRotationSnapped: false, ...this.syncUndoFlags() });
      this.scheduleAutoSave();
    } else {
      this.emit({ isRotating: false, isActivelyTransformingSelection: false, isRotationSnapped: false });
    }
  }

  resetSelectionRotation(): void {
    if (!this.canResetSelectionRotation) return;
    this.recordUndo();

    const selI = new Set(this.state.selectedImageIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);
    const hasLineShapes = this.state.shapes.some((sh) => selSh.has(sh.id) && isLineLikeShape(sh.kind));

    if (this.state.selectedStrokeIds.length === 0 && this.state.selectedFillIds.length === 0 && !hasLineShapes) {
      const nextImages = this.state.placedImages.map((img) =>
        selI.has(img.id) ? { ...img, rotation: 0 } : img
      );
      const nextShapes = this.resolveBoundConnectors(
        this.state.shapes.map((sh) => (selSh.has(sh.id) ? { ...sh, rotation: 0 } : sh))
      );
      const nextTexts = this.state.textLabels.map((lbl) =>
        selT.has(lbl.id) ? { ...lbl, rotation: 0 } : lbl
      );
      this.resetSelectionRotationTracking();
      this.emit(
        { placedImages: nextImages, shapes: nextShapes, textLabels: nextTexts, ...this.syncUndoFlags() },
        true
      );
      this.scheduleAutoSave();
      return;
    }

    const sessionAngle = normalizeAngle(this.state.selectionRotationAngle);
    let nextStrokes = this.state.strokes;
    let nextFills = this.state.fills;
    let nextImages = this.state.placedImages;
    let nextShapes = this.state.shapes;
    let nextTexts = this.state.textLabels;
    let nextBoundary = this.state.selectionBoundary;

    if (Math.abs(sessionAngle) > 0.001) {
      const delta = -sessionAngle;
      const selS = new Set(this.state.selectedStrokeIds);
      const selF = new Set(this.state.selectedFillIds);
      const box = boundingBox(
        this.state.strokes.filter((s) => selS.has(s.id)),
        this.state.placedImages.filter((im) => selI.has(im.id)),
        this.state.fills.filter((f) => selF.has(f.id)),
        0,
        this.state.shapes.filter((sh) => selSh.has(sh.id)),
        this.state.textLabels.filter((lbl) => selT.has(lbl.id))
      );
      const pivot =
        this.selectionRotationPivot ??
        (box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : { x: 0, y: 0 });
      const cosA = Math.cos(delta);
      const sinA = Math.sin(delta);
      const rot = (p: Point): Point => {
        const dx = p.x - pivot.x;
        const dy = p.y - pivot.y;
        return { x: pivot.x + dx * cosA - dy * sinA, y: pivot.y + dx * sinA + dy * cosA };
      };

      if (selS.size > 0) {
        nextStrokes = nextStrokes.map((s) => (selS.has(s.id) ? { ...s, points: s.points.map(rot) } : s));
      }
      if (selF.size > 0) {
        nextFills = nextFills.map((f) =>
          selF.has(f.id) ? { ...f, contours: f.contours.map((loop) => loop.map(rot)) } : f
        );
      }
      if (selI.size > 0) {
        nextImages = nextImages.map((img) => {
          if (!selI.has(img.id)) return img;
          const nc = rot(imageCenter(img));
          return {
            ...img,
            position: { x: nc.x - img.size.width / 2, y: nc.y - img.size.height / 2 },
            rotation: normalizeAngle(img.rotation + delta),
          };
        });
      }
      if (selSh.size > 0) {
        nextShapes = nextShapes.map((sh) => {
          if (!selSh.has(sh.id)) return sh;
          if (isLineLikeShape(sh.kind)) {
            return { ...sh, start: rot(sh.start), end: rot(sh.end), rotation: 0 };
          }
          const oc = shapeCenter(sh);
          const nc = rot(oc);
          const dx = nc.x - oc.x;
          const dy = nc.y - oc.y;
          return {
            ...sh,
            start: { x: sh.start.x + dx, y: sh.start.y + dy },
            end: { x: sh.end.x + dx, y: sh.end.y + dy },
            rotation: normalizeAngle(sh.rotation + delta),
          };
        });
      }
      if (selT.size > 0) {
        nextTexts = nextTexts.map((lbl) => {
          if (!selT.has(lbl.id)) return lbl;
          const sz = textLabelSize(lbl);
          const nc = rot(textLabelCenter(lbl));
          return {
            ...lbl,
            position: { x: nc.x - sz.width / 2, y: nc.y - sz.height / 2 },
            rotation: normalizeAngle(lbl.rotation + delta),
          };
        });
      }
      if (nextBoundary.length > 0) nextBoundary = nextBoundary.map(rot);
    } else {
      if (selI.size > 0) nextImages = nextImages.map((img) => (selI.has(img.id) ? { ...img, rotation: 0 } : img));
      if (selSh.size > 0) {
        nextShapes = nextShapes.map((sh) =>
          selSh.has(sh.id) && !isLineLikeShape(sh.kind) ? { ...sh, rotation: 0 } : sh
        );
      }
      if (selT.size > 0) nextTexts = nextTexts.map((lbl) => (selT.has(lbl.id) ? { ...lbl, rotation: 0 } : lbl));
    }

    this.resetSelectionRotationTracking();
    this.spatialGrid.rebuild(nextStrokes);
    this.emit(
      {
        strokes: nextStrokes,
        fills: nextFills,
        placedImages: nextImages,
        shapes: nextShapes,
        textLabels: nextTexts,
        selectionBoundary: nextBoundary,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  // MARK: - Move & Resize

  beginMove(point: Point, scale = 1): void {
    const qh = this.hitTestQuickConnectHandle(point, scale);
    if (qh) {
      this.beginQuickConnect(qh, point, scale);
      return;
    }
    const hit = this.hitTestResizeHandle(point, scale);
    if (hit) {
      this.isResizing = true;
      this.isMoving = false;
      this.resizeCorner = hit.corner;
      this.resizeImageId = hit.imgId;
      this.resizeShapeId = null;
      this.lastMovePoint = point;
      this.moveSnapshotTaken = false;
      const img = this.state.placedImages.find((im) => im.id === hit.imgId);
      if (img) {
        this.resizeStartRect = {
          x: img.position.x,
          y: img.position.y,
          width: img.size.width,
          height: img.size.height,
        };
      }
      this.emit({ isActivelyTransformingSelection: true, showQuickMenu: false });
      return;
    }

    const shapeHit = this.hitTestShapeHandle(point, scale);
    if (shapeHit) {
      this.isResizing = true;
      this.isMoving = false;
      this.resizeCorner = shapeHit.handleIndex;
      this.resizeShapeId = shapeHit.shapeId;
      this.resizeImageId = null;
      this.lastMovePoint = point;
      this.moveSnapshotTaken = false;
      const sh = this.state.shapes.find((x) => x.id === shapeHit.shapeId);
      if (sh) {
        this.resizeStartRect = shapeRect(sh);
      }
      this.emit({ isActivelyTransformingSelection: true, showQuickMenu: false });
      return;
    }

    this.isMoving = true;
    this.isResizing = false;
    this.lastMovePoint = point;
    this.moveSnapshotTaken = false;
    this.liveMoveDelta = { dx: 0, dy: 0 };
    this.liveBoundConnectorIds = this.computeLiveBoundConnectorIds();
    this.emit({ isMovingSelection: true, isActivelyTransformingSelection: true, showQuickMenu: false });
  }

  moveSelected(offset: { width: number; height: number }, lockAspect = false, scale = 1): void {
    if (offset.width === 0 && offset.height === 0) return;

    if (this.isResizing) {
      if (this.resizeShapeId) {
        const existing = this.state.shapes.find((x) => x.id === this.resizeShapeId);
        if (!existing) return;

        if (isLineLikeShape(existing.kind)) {
          let newStart = { ...existing.start };
          let newEnd = { ...existing.end };
          let newStartBinding = existing.startBinding ?? null;
          let newEndBinding = existing.endBinding ?? null;
          let snapTarget: ConnectorSnapTarget | null = null;
          if (this.resizeCorner === 0) {
            const raw = { x: newStart.x + offset.width, y: newStart.y + offset.height };
            const snap = this.findConnectorSnapTarget(
              raw,
              scale,
              existing.endBinding?.shapeId,
              newEnd
            );
            snapTarget = snap;
            if (snap) {
              newStart = { ...snap.point };
              newStartBinding = { shapeId: snap.shapeId, anchor: snap.anchor };
            } else {
              newStart = lockAspect ? constrainShapeEnd(newEnd, raw, existing.kind) : raw;
              newStartBinding = null;
            }
          } else {
            const raw = { x: newEnd.x + offset.width, y: newEnd.y + offset.height };
            const snap = this.findConnectorSnapTarget(
              raw,
              scale,
              existing.startBinding?.shapeId,
              newStart
            );
            snapTarget = snap;
            if (snap) {
              newEnd = { ...snap.point };
              newEndBinding = { shapeId: snap.shapeId, anchor: snap.anchor };
            } else {
              newEnd = lockAspect ? constrainShapeEnd(newStart, raw, existing.kind) : raw;
              newEndBinding = null;
            }
          }
          if (!this.moveSnapshotTaken) {
            this.recordUndo();
            this.moveSnapshotTaken = true;
          }
          const nextShapes = this.state.shapes.map((sh) =>
            sh.id === this.resizeShapeId
              ? {
                  ...sh,
                  start: newStart,
                  end: newEnd,
                  rotation: 0,
                  startBinding: newStartBinding,
                  endBinding: newEndBinding,
                }
              : sh
          );
          this.emit({ shapes: nextShapes, activeSnapTarget: snapTarget }, true);
          return;
        }

        const rot = existing.rotation || 0;
        let localOffset = offset;
        if (rot !== 0) {
          const cosA = Math.cos(-rot);
          const sinA = Math.sin(-rot);
          localOffset = {
            width: offset.width * cosA - offset.height * sinA,
            height: offset.width * sinA + offset.height * cosA,
          };
        }
        const newLocal = resizedFreeRect(this.resizeStartRect, this.resizeCorner, localOffset, 12, lockAspect);
        if (!newLocal) return;

        let finalRect = newLocal;
        if (rot !== 0) {
          const oldCx = this.resizeStartRect.x + this.resizeStartRect.width / 2;
          const oldCy = this.resizeStartRect.y + this.resizeStartRect.height / 2;
          const ldx = newLocal.x + newLocal.width / 2 - oldCx;
          const ldy = newLocal.y + newLocal.height / 2 - oldCy;
          const cosA = Math.cos(rot);
          const sinA = Math.sin(rot);
          const newCx = oldCx + ldx * cosA - ldy * sinA;
          const newCy = oldCy + ldx * sinA + ldy * cosA;
          finalRect = {
            x: newCx - newLocal.width / 2,
            y: newCy - newLocal.height / 2,
            width: newLocal.width,
            height: newLocal.height,
          };
        }

        if (!this.moveSnapshotTaken) {
          this.recordUndo();
          this.moveSnapshotTaken = true;
        }
        const nextShapes = this.resolveBoundConnectors(
          this.state.shapes.map((sh) =>
            sh.id === this.resizeShapeId
              ? {
                  ...sh,
                  start: { x: finalRect.x, y: finalRect.y },
                  end: { x: finalRect.x + finalRect.width, y: finalRect.y + finalRect.height },
                }
              : sh
          )
        );
        // Scale grouped fills in lockstep with the resized 2D shape in its unrotated local frame.
        let nextFills = this.state.fills;
        const oldRect = this.resizeStartRect;
        if (oldRect.width > 0.5 && oldRect.height > 0.5) {
          const sx = finalRect.width / oldRect.width;
          const sy = finalRect.height / oldRect.height;
          const oldCx = oldRect.x + oldRect.width / 2;
          const oldCy = oldRect.y + oldRect.height / 2;
          const newCx = finalRect.x + finalRect.width / 2;
          const newCy = finalRect.y + finalRect.height / 2;
          const cosNeg = Math.cos(-rot);
          const sinNeg = Math.sin(-rot);
          const cosPos = Math.cos(rot);
          const sinPos = Math.sin(rot);
          const selFillSet = new Set(this.state.selectedFillIds);
          const targetGroup = existing.groupId;
          const hasGroupedFill = nextFills.some(
            (f) => selFillSet.has(f.id) || (targetGroup && f.groupId === targetGroup)
          );
          if (hasGroupedFill) {
            nextFills = nextFills.map((f) => {
              if (!selFillSet.has(f.id) && !(targetGroup && f.groupId === targetGroup)) {
                return f;
              }
              return {
                ...f,
                contours: f.contours.map((loop) =>
                  loop.map((pt) => {
                    let lx = pt.x;
                    let ly = pt.y;
                    if (rot !== 0) {
                      const dx = pt.x - oldCx;
                      const dy = pt.y - oldCy;
                      lx = oldCx + dx * cosNeg - dy * sinNeg;
                      ly = oldCy + dx * sinNeg + dy * cosNeg;
                    }
                    const nx = finalRect.x + (lx - oldRect.x) * sx;
                    const ny = finalRect.y + (ly - oldRect.y) * sy;
                    if (rot !== 0) {
                      const dx = nx - newCx;
                      const dy = ny - newCy;
                      return {
                        x: newCx + dx * cosPos - dy * sinPos,
                        y: newCy + dx * sinPos + dy * cosPos,
                      };
                    }
                    return { x: nx, y: ny };
                  })
                ),
              };
            });
          }
        }
        this.resizeStartRect = finalRect;
        this.emit(
          {
            shapes: nextShapes,
            ...(nextFills !== this.state.fills ? { fills: nextFills } : {}),
          },
          true
        );
        return;
      }

      if (!this.resizeImageId) return;
      const existing = this.state.placedImages.find((im) => im.id === this.resizeImageId);
      if (!existing) return;

      const rot = existing.rotation || 0;
      let localOffset = offset;
      if (rot !== 0) {
        const cosA = Math.cos(-rot);
        const sinA = Math.sin(-rot);
        localOffset = {
          width: offset.width * cosA - offset.height * sinA,
          height: offset.width * sinA + offset.height * cosA,
        };
      }
      const newLocal = resizedRect(this.resizeStartRect, this.resizeCorner, localOffset);
      if (!newLocal) return;

      let finalRect = newLocal;
      if (rot !== 0) {
        const oldCx = this.resizeStartRect.x + this.resizeStartRect.width / 2;
        const oldCy = this.resizeStartRect.y + this.resizeStartRect.height / 2;
        const ldx = newLocal.x + newLocal.width / 2 - oldCx;
        const ldy = newLocal.y + newLocal.height / 2 - oldCy;
        const cosA = Math.cos(rot);
        const sinA = Math.sin(rot);
        const newCx = oldCx + ldx * cosA - ldy * sinA;
        const newCy = oldCy + ldx * sinA + ldy * cosA;
        finalRect = {
          x: newCx - newLocal.width / 2,
          y: newCy - newLocal.height / 2,
          width: newLocal.width,
          height: newLocal.height,
        };
      }

      if (!this.moveSnapshotTaken) {
        this.recordUndo();
        this.moveSnapshotTaken = true;
      }
      const nextImages = this.state.placedImages.map((img) =>
        img.id === this.resizeImageId
          ? {
              ...img,
              position: { x: finalRect.x, y: finalRect.y },
              size: { width: finalRect.width, height: finalRect.height },
            }
          : img
      );
      this.resizeStartRect = finalRect;
      this.emit({ placedImages: nextImages }, true);
      return;
    }

    if (!this.isMoving) return;
    if (!this.moveSnapshotTaken) {
      this.recordUndo();
      this.moveSnapshotTaken = true;
    }
    this.liveMoveDelta = {
      dx: this.liveMoveDelta.dx + offset.width,
      dy: this.liveMoveDelta.dy + offset.height,
    };
    this.emitLive();
  }

  commitMove(): void {
    if (this.state.isQuickConnecting) {
      this.endShape();
      return;
    }
    const wasMoving = this.isMoving;
    const didMutate = this.moveSnapshotTaken;
    const { dx, dy } = this.liveMoveDelta;
    const hadSnap = this.state.activeSnapTarget !== null;
    this.isMoving = false;
    this.isResizing = false;
    this.resizeImageId = null;
    this.resizeShapeId = null;
    this.moveSnapshotTaken = false;
    this.liveMoveDelta = { dx: 0, dy: 0 };
    this.liveBoundConnectorIds.clear();

    if (wasMoving && didMutate && (dx !== 0 || dy !== 0)) {
      const selS = this.state.selectedStrokeIds.length > 0 ? new Set(this.state.selectedStrokeIds) : null;
      const selI = this.state.selectedImageIds.length > 0 ? new Set(this.state.selectedImageIds) : null;
      const selF = this.state.selectedFillIds.length > 0 ? new Set(this.state.selectedFillIds) : null;
      const selSh = this.state.selectedShapeIds.length > 0 ? new Set(this.state.selectedShapeIds) : null;
      const selT = this.state.selectedTextIds.length > 0 ? new Set(this.state.selectedTextIds) : null;

      const nextStrokes = selS
        ? this.state.strokes.map((s) =>
            selS.has(s.id)
              ? { ...s, points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) }
              : s
          )
        : this.state.strokes;

      const nextImages = selI
        ? this.state.placedImages.map((img) =>
            selI.has(img.id)
              ? { ...img, position: { x: img.position.x + dx, y: img.position.y + dy } }
              : img
          )
        : this.state.placedImages;

      const nextFills = selF
        ? this.state.fills.map((f) =>
            selF.has(f.id)
              ? {
                  ...f,
                  contours: f.contours.map((loop) =>
                    loop.map((p) => ({ x: p.x + dx, y: p.y + dy }))
                  ),
                }
              : f
          )
        : this.state.fills;

      const nextShapes = selSh
        ? this.resolveBoundConnectors(
            this.state.shapes.map((sh) => {
              if (!selSh.has(sh.id)) return sh;
              const keepStart =
                sh.startBinding && selSh.has(sh.startBinding.shapeId) ? sh.startBinding : null;
              const keepEnd =
                sh.endBinding && selSh.has(sh.endBinding.shapeId) ? sh.endBinding : null;
              return {
                ...sh,
                start: { x: sh.start.x + dx, y: sh.start.y + dy },
                end: { x: sh.end.x + dx, y: sh.end.y + dy },
                ...(isLineLikeShape(sh.kind) ? { startBinding: keepStart, endBinding: keepEnd } : {}),
              };
            })
          )
        : this.state.shapes;

      const nextTexts = selT
        ? this.state.textLabels.map((lbl) =>
            selT.has(lbl.id)
              ? { ...lbl, position: { x: lbl.position.x + dx, y: lbl.position.y + dy } }
              : lbl
          )
        : this.state.textLabels;

      const nextBoundary = this.state.selectionBoundary.map((p) => ({
        x: p.x + dx,
        y: p.y + dy,
      }));

      if (this.selectionRotationPivot) {
        this.selectionRotationPivot = {
          x: this.selectionRotationPivot.x + dx,
          y: this.selectionRotationPivot.y + dy,
        };
      }

      this.spatialGrid.rebuild(nextStrokes);
      this.emit(
        {
          strokes: nextStrokes,
          placedImages: nextImages,
          fills: nextFills,
          shapes: nextShapes,
          textLabels: nextTexts,
          selectionBoundary: nextBoundary,
          isMovingSelection: false,
          isActivelyTransformingSelection: false,
          activeSnapTarget: null,
          ...this.syncUndoFlags(),
        },
        true
      );
      this.scheduleAutoSave();
    } else if (didMutate) {
      this.spatialGrid.rebuild(this.state.strokes);
      this.emit({ isMovingSelection: false, isActivelyTransformingSelection: false, activeSnapTarget: null, ...this.syncUndoFlags() });
      this.scheduleAutoSave();
    } else if (wasMoving || hadSnap || this.state.isActivelyTransformingSelection) {
      this.emit({ isMovingSelection: false, isActivelyTransformingSelection: false, activeSnapTarget: null });
    }
  }

  // MARK: - Unified Z-Order Layer Arrangement & Selection Actions

  nextZOrder(): number {
    let maxZ = -1;
    for (const s of this.state.strokes) if (typeof s.zOrder === 'number' && s.zOrder > maxZ) maxZ = s.zOrder;
    for (const im of this.state.placedImages) if (typeof im.zOrder === 'number' && im.zOrder > maxZ) maxZ = im.zOrder;
    for (const f of this.state.fills) if (typeof f.zOrder === 'number' && f.zOrder > maxZ) maxZ = f.zOrder;
    for (const sh of this.state.shapes) if (typeof sh.zOrder === 'number' && sh.zOrder > maxZ) maxZ = sh.zOrder;
    for (const lbl of this.state.textLabels) if (typeof lbl.zOrder === 'number' && lbl.zOrder > maxZ) maxZ = lbl.zOrder;
    const total =
      this.state.strokes.length +
      this.state.placedImages.length +
      this.state.fills.length +
      this.state.shapes.length +
      this.state.textLabels.length;
    return Math.max(maxZ + 1, total);
  }

  private sortedZOrderEntries() {
    type Ref =
      | { kind: 'image'; index: number }
      | { kind: 'fill'; index: number }
      | { kind: 'shape'; index: number }
      | { kind: 'stroke'; index: number }
      | { kind: 'text'; index: number };

    const selS = new Set(this.state.selectedStrokeIds);
    const selI = new Set(this.state.selectedImageIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);

    const entries: { ref: Ref; isSelected: boolean; rank: ZOrderRank }[] = [];
    this.state.placedImages.forEach((im, i) =>
      entries.push({ ref: { kind: 'image', index: i }, isSelected: selI.has(im.id), rank: effectiveZOrderRank(im.zOrder, 0, i) })
    );
    this.state.fills.forEach((f, i) =>
      entries.push({ ref: { kind: 'fill', index: i }, isSelected: selF.has(f.id), rank: effectiveZOrderRank(f.zOrder, 1, i) })
    );
    this.state.shapes.forEach((sh, i) =>
      entries.push({ ref: { kind: 'shape', index: i }, isSelected: selSh.has(sh.id), rank: effectiveZOrderRank(sh.zOrder, 2, i) })
    );
    this.state.strokes.forEach((s, i) => {
      if (!s.isEraser) {
        entries.push({ ref: { kind: 'stroke', index: i }, isSelected: selS.has(s.id), rank: effectiveZOrderRank(s.zOrder, 3, i) });
      }
    });
    this.state.textLabels.forEach((lbl, i) =>
      entries.push({ ref: { kind: 'text', index: i }, isSelected: selT.has(lbl.id), rank: effectiveZOrderRank(lbl.zOrder, 4, i) })
    );
    entries.sort((a, b) => compareZOrderRank(a.rank, b.rank));
    return entries;
  }

  private applyCompactZOrders(
    orderedRefs: Array<
      | { kind: 'image'; index: number }
      | { kind: 'fill'; index: number }
      | { kind: 'shape'; index: number }
      | { kind: 'stroke'; index: number }
      | { kind: 'text'; index: number }
    >
  ): void {
    const nextImages = this.state.placedImages.map((im) => ({ ...im }));
    const nextFills = this.state.fills.map((f) => ({ ...f }));
    const nextShapes = this.state.shapes.map((sh) => ({ ...sh }));
    const nextStrokes = this.state.strokes.map((s) => ({ ...s }));
    const nextTexts = this.state.textLabels.map((lbl) => ({ ...lbl }));

    orderedRefs.forEach((ref, z) => {
      switch (ref.kind) {
        case 'image':
          nextImages[ref.index].zOrder = z;
          break;
        case 'fill':
          nextFills[ref.index].zOrder = z;
          break;
        case 'shape':
          nextShapes[ref.index].zOrder = z;
          break;
        case 'stroke':
          nextStrokes[ref.index].zOrder = z;
          break;
        case 'text':
          nextTexts[ref.index].zOrder = z;
          break;
      }
    });

    this.emit(
      {
        placedImages: nextImages,
        fills: nextFills,
        shapes: nextShapes,
        strokes: nextStrokes,
        textLabels: nextTexts,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  bringSelectedToFront(): void {
    if (!this.hasSelection) return;
    const entries = this.sortedZOrderEntries();
    if (entries.length < 2) return;
    const unselected = entries.filter((e) => !e.isSelected);
    const selected = entries.filter((e) => e.isSelected);
    if (selected.length === 0 || unselected.length === 0) return;
    this.recordUndo();
    this.applyCompactZOrders([...unselected.map((e) => e.ref), ...selected.map((e) => e.ref)]);
  }

  sendSelectedToBack(): void {
    if (!this.hasSelection) return;
    const entries = this.sortedZOrderEntries();
    if (entries.length < 2) return;
    const selected = entries.filter((e) => e.isSelected);
    const unselected = entries.filter((e) => !e.isSelected);
    if (selected.length === 0 || unselected.length === 0) return;
    this.recordUndo();
    this.applyCompactZOrders([...selected.map((e) => e.ref), ...unselected.map((e) => e.ref)]);
  }

  bringSelectedForward(): void {
    if (!this.hasSelection) return;
    const entries = this.sortedZOrderEntries();
    if (entries.length < 2) return;
    let moved = false;
    for (let i = entries.length - 2; i >= 0; i--) {
      if (entries[i].isSelected && !entries[i + 1].isSelected) {
        const tmp = entries[i];
        entries[i] = entries[i + 1];
        entries[i + 1] = tmp;
        moved = true;
      }
    }
    if (!moved) return;
    this.recordUndo();
    this.applyCompactZOrders(entries.map((e) => e.ref));
  }

  sendSelectedBackward(): void {
    if (!this.hasSelection) return;
    const entries = this.sortedZOrderEntries();
    if (entries.length < 2) return;
    let moved = false;
    for (let i = 1; i < entries.length; i++) {
      if (entries[i].isSelected && !entries[i - 1].isSelected) {
        const tmp = entries[i];
        entries[i] = entries[i - 1];
        entries[i - 1] = tmp;
        moved = true;
      }
    }
    if (!moved) return;
    this.recordUndo();
    this.applyCompactZOrders(entries.map((e) => e.ref));
  }

  cutSelected(): string | null {
    if (!this.hasSelection) return null;
    const payload = this.copySelected();
    this.deleteSelected();
    return payload;
  }

  deleteSelected(): void {
    if (!this.hasSelection && this.state.selectionBoundary.length === 0) return;
    this.recordUndo();
    let nextPdfDoc = this.state.pdfDocument;
    if (nextPdfDoc && this.state.selectedPDFRedactionId) {
      nextPdfDoc = {
        ...nextPdfDoc,
        redactions: (nextPdfDoc.redactions ?? []).filter((r) => r.id !== this.state.selectedPDFRedactionId),
      };
    }
    if (nextPdfDoc && this.state.selectedPDFLoupeId) {
      nextPdfDoc = {
        ...nextPdfDoc,
        loupes: (nextPdfDoc.loupes ?? []).filter((l) => l.id !== this.state.selectedPDFLoupeId),
      };
    }
    const selS = new Set(this.state.selectedStrokeIds);
    const selI = new Set(this.state.selectedImageIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);
    const nextStrokes = this.state.strokes.filter((s) => !selS.has(s.id));
    const nextImages = this.state.placedImages.filter((im) => !selI.has(im.id));
    const nextFills = this.state.fills.filter((f) => !selF.has(f.id));
    const nextShapes = this.resolveBoundConnectors(this.state.shapes.filter((sh) => !selSh.has(sh.id)));
    const nextTexts = this.state.textLabels.filter((lbl) => !selT.has(lbl.id));
    this.spatialGrid.rebuild(nextStrokes);
    this.resetSelectionRotationTracking();
    this.emit(
      {
        ...(nextPdfDoc !== this.state.pdfDocument ? { pdfDocument: nextPdfDoc } : {}),
        strokes: nextStrokes,
        placedImages: nextImages,
        fills: nextFills,
        shapes: nextShapes,
        textLabels: nextTexts,
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectedPDFRedactionId: null,
        selectedPDFLoupeId: null,
        selectionBoundary: [],
        editingShapeLabelId:
          this.state.editingShapeLabelId && selSh.has(this.state.editingShapeLabelId)
            ? null
            : this.state.editingShapeLabelId,
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  duplicateSelected(): void {
    if (!this.hasSelection) return;
    this.recordUndo();
    const dx = 24;
    const dy = 24;
    const selS = new Set(this.state.selectedStrokeIds);
    const selI = new Set(this.state.selectedImageIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);

    let nextZ = this.nextZOrder();
    const dupGroupMap = new Map<string, string>();
    const remapDupGroup = (g?: string): string | undefined => {
      if (!g) return undefined;
      let fresh = dupGroupMap.get(g);
      if (!fresh) {
        fresh = generateId();
        dupGroupMap.set(g, fresh);
      }
      return fresh;
    };

    const newStrokes: Stroke[] = [];
    const newStrokeIds: string[] = [];
    for (const s of this.state.strokes) {
      if (!selS.has(s.id)) continue;
      const copy: Stroke = {
        ...s,
        id: generateId(),
        points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        isEraser: false,
        zOrder: nextZ++,
        groupId: remapDupGroup(s.groupId),
      };
      newStrokes.push(copy);
      newStrokeIds.push(copy.id);
    }

    const newImages: PlacedImage[] = [];
    const newImageIds: string[] = [];
    for (const img of this.state.placedImages) {
      if (!selI.has(img.id)) continue;
      const copy: PlacedImage = {
        ...img,
        id: generateId(),
        position: { x: img.position.x + dx, y: img.position.y + dy },
        size: { ...img.size },
        zOrder: nextZ++,
      };
      newImages.push(copy);
      newImageIds.push(copy.id);
    }

    const newFills: FillShape[] = [];
    const newFillIds: string[] = [];
    for (const f of this.state.fills) {
      if (!selF.has(f.id)) continue;
      const copy: FillShape = {
        ...f,
        id: generateId(),
        contours: f.contours.map((loop) => loop.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
        zOrder: nextZ++,
        groupId: remapDupGroup(f.groupId),
      };
      newFills.push(copy);
      newFillIds.push(copy.id);
    }

    const newShapes: CanvasShape[] = [];
    const newShapeIds: string[] = [];
    const dupShapeMap = new Map<string, string>();
    for (const sh of this.state.shapes) {
      if (selSh.has(sh.id)) dupShapeMap.set(sh.id, generateId());
    }
    for (const sh of this.state.shapes) {
      if (!selSh.has(sh.id)) continue;
      const newId = dupShapeMap.get(sh.id) ?? generateId();
      const remappedStart =
        sh.startBinding && dupShapeMap.has(sh.startBinding.shapeId)
          ? { shapeId: dupShapeMap.get(sh.startBinding.shapeId)!, anchor: sh.startBinding.anchor }
          : null;
      const remappedEnd =
        sh.endBinding && dupShapeMap.has(sh.endBinding.shapeId)
          ? { shapeId: dupShapeMap.get(sh.endBinding.shapeId)!, anchor: sh.endBinding.anchor }
          : null;
      const copy: CanvasShape = {
        ...sh,
        id: newId,
        start: { x: sh.start.x + dx, y: sh.start.y + dy },
        end: { x: sh.end.x + dx, y: sh.end.y + dy },
        color: { ...sh.color },
        zOrder: nextZ++,
        groupId: remapDupGroup(sh.groupId),
        ...(isLineLikeShape(sh.kind) ? { startBinding: remappedStart, endBinding: remappedEnd } : {}),
      };
      newShapes.push(copy);
      newShapeIds.push(copy.id);
    }

    const newTexts: TextLabel[] = [];
    const newTextIds: string[] = [];
    for (const lbl of this.state.textLabels) {
      if (!selT.has(lbl.id)) continue;
      const copy: TextLabel = {
        ...lbl,
        id: generateId(),
        position: { x: lbl.position.x + dx, y: lbl.position.y + dy },
        color: { ...lbl.color },
        zOrder: nextZ++,
      };
      newTexts.push(copy);
      newTextIds.push(copy.id);
    }

    const nextStrokes = [...this.state.strokes, ...newStrokes];
    this.spatialGrid.rebuild(nextStrokes);
    if (this.selectionRotationPivot) {
      this.selectionRotationPivot = {
        x: this.selectionRotationPivot.x + dx,
        y: this.selectionRotationPivot.y + dy,
      };
    }

    this.emit(
      {
        strokes: nextStrokes,
        placedImages: [...this.state.placedImages, ...newImages],
        fills: [...this.state.fills, ...newFills],
        shapes: [...this.state.shapes, ...newShapes],
        textLabels: [...this.state.textLabels, ...newTexts],
        selectedStrokeIds: newStrokeIds,
        selectedImageIds: newImageIds,
        selectedFillIds: newFillIds,
        selectedShapeIds: newShapeIds,
        selectedTextIds: newTextIds,
        selectionBoundary: this.state.selectionBoundary.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  recolorSelected(color: CodableColor, presetIndex = -1): void {
    if (
      this.state.selectedStrokeIds.length === 0 &&
      this.state.selectedFillIds.length === 0 &&
      this.state.selectedShapeIds.length === 0 &&
      this.state.selectedTextIds.length === 0
    ) {
      return;
    }
    const matchingPresetIndex = (presets: CodableColor[]): number => {
      if (presetIndex < 0 || presetIndex >= presets.length) return -1;
      const p = presets[presetIndex];
      const eps = 0.025;
      if (
        Math.abs(p.r - color.r) <= eps &&
        Math.abs(p.g - color.g) <= eps &&
        Math.abs(p.b - color.b) <= eps
      ) {
        return presetIndex;
      }
      return -1;
    };

    const penIdx = matchingPresetIndex(this.penPresets);
    const sharpieIdx = matchingPresetIndex(this.sharpiePresets);
    const highlighterIdx = matchingPresetIndex(this.highlighterPresets);
    const fillIdx = matchingPresetIndex(this.fillPresets);
    const shapeIdx = matchingPresetIndex(this.shapePresets);
    const textIdx = matchingPresetIndex(this.textPresets);

    this.recordUndo();
    const selS = new Set(this.state.selectedStrokeIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);
    const nextStrokes = this.state.strokes.map((s) => {
      if (!selS.has(s.id)) return s;
      if (s.isHighlighter) {
        return {
          ...s,
          color: { r: color.r, g: color.g, b: color.b, a: strokeHighlighterOpacity(s) },
          presetIndex: highlighterIdx,
        };
      }
      return {
        ...s,
        color: { ...color },
        presetIndex: s.isSharpie ? sharpieIdx : penIdx,
      };
    });
    const nextFills = this.state.fills.map((f) =>
      selF.has(f.id) ? { ...f, color: { ...color }, presetIndex: fillIdx } : f
    );
    const nextShapes = this.state.shapes.map((sh) =>
      selSh.has(sh.id) ? { ...sh, color: { ...color }, presetIndex: shapeIdx } : sh
    );
    const nextTexts = this.state.textLabels.map((lbl) =>
      selT.has(lbl.id) ? { ...lbl, color: { ...color }, presetIndex: textIdx } : lbl
    );
    this.emit(
      { strokes: nextStrokes, fills: nextFills, shapes: nextShapes, textLabels: nextTexts, ...this.syncUndoFlags() },
      true
    );
    this.scheduleAutoSave();
  }

  transformSelected(scale = 1, rotation = 0): void {
    if (!this.hasSelection) return;
    const selS = new Set(this.state.selectedStrokeIds);
    const selI = new Set(this.state.selectedImageIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);
    const box = boundingBox(
      this.state.strokes.filter((s) => selS.has(s.id)),
      this.state.placedImages.filter((im) => selI.has(im.id)),
      this.state.fills.filter((f) => selF.has(f.id)),
      0,
      this.state.shapes.filter((sh) => selSh.has(sh.id)),
      this.state.textLabels.filter((lbl) => selT.has(lbl.id))
    );
    if (!box) return;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const cosA = Math.cos(rotation);
    const sinA = Math.sin(rotation);
    const xform = (p: Point): Point => {
      const dx = (p.x - cx) * scale;
      const dy = (p.y - cy) * scale;
      return { x: cx + dx * cosA - dy * sinA, y: cy + dx * sinA + dy * cosA };
    };

    this.recordUndo();
    const nextStrokes =
      selS.size > 0
        ? this.state.strokes.map((s) =>
            selS.has(s.id)
              ? { ...s, points: s.points.map(xform), lineWidth: Math.max(0.5, s.lineWidth * scale) }
              : s
          )
        : this.state.strokes;

    const nextFills =
      selF.size > 0
        ? this.state.fills.map((f) =>
            selF.has(f.id) ? { ...f, contours: f.contours.map((loop) => loop.map(xform)) } : f
          )
        : this.state.fills;

    const nextImages =
      selI.size > 0
        ? this.state.placedImages.map((img) => {
            if (!selI.has(img.id)) return img;
            const nc = xform(imageCenter(img));
            const nw = Math.max(10, img.size.width * scale);
            const nh = Math.max(10, img.size.height * scale);
            return {
              ...img,
              position: { x: nc.x - nw / 2, y: nc.y - nh / 2 },
              size: { width: nw, height: nh },
              rotation: normalizeAngle(img.rotation + rotation),
            };
          })
        : this.state.placedImages;

    const nextShapes =
      selSh.size > 0
        ? this.resolveBoundConnectors(
            this.state.shapes.map((sh) => {
              if (!selSh.has(sh.id)) return sh;
              const newLW = Math.max(0.5, sh.lineWidth * scale);
              if (isLineLikeShape(sh.kind)) {
                const keepStart =
                  sh.startBinding && selSh.has(sh.startBinding.shapeId) ? sh.startBinding : null;
                const keepEnd =
                  sh.endBinding && selSh.has(sh.endBinding.shapeId) ? sh.endBinding : null;
                return {
                  ...sh,
                  start: xform(sh.start),
                  end: xform(sh.end),
                  lineWidth: newLW,
                  rotation: 0,
                  startBinding: keepStart,
                  endBinding: keepEnd,
                };
              }
              const r = shapeRect(sh);
              const nc = xform(shapeCenter(sh));
              const nw = Math.max(12, r.width * scale);
              const nh = Math.max(12, r.height * scale);
              return {
                ...sh,
                start: { x: nc.x - nw / 2, y: nc.y - nh / 2 },
                end: { x: nc.x + nw / 2, y: nc.y + nh / 2 },
                lineWidth: newLW,
                rotation: normalizeAngle(sh.rotation + rotation),
              };
            })
          )
        : this.state.shapes;

    const nextTexts =
      selT.size > 0
        ? this.state.textLabels.map((lbl) => {
            if (!selT.has(lbl.id)) return lbl;
            const nc = xform(textLabelCenter(lbl));
            const newFontSize = Math.min(Math.max(lbl.fontSize * scale, 10), 160);
            const nextRot = normalizeAngle(lbl.rotation + rotation);
            const sz = textLabelSize({ ...lbl, fontSize: newFontSize });
            return {
              ...lbl,
              position: { x: nc.x - sz.width / 2, y: nc.y - sz.height / 2 },
              fontSize: newFontSize,
              rotation: nextRot,
            };
          })
        : this.state.textLabels;

    const nextBoundary = this.state.selectionBoundary.map(xform);
    const nextRot =
      rotation !== 0
        ? normalizeAngle(this.state.selectionRotationAngle + rotation)
        : this.state.selectionRotationAngle;
    if (rotation !== 0 && !this.selectionRotationPivot) {
      this.selectionRotationPivot = { x: cx, y: cy };
    }

    this.spatialGrid.rebuild(nextStrokes);
    this.emit(
      {
        strokes: nextStrokes,
        fills: nextFills,
        placedImages: nextImages,
        shapes: nextShapes,
        textLabels: nextTexts,
        selectionBoundary: nextBoundary,
        selectionRotationAngle: nextRot,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  resizeSelectedImages(factor: number): void {
    if (this.state.selectedImageIds.length === 0 || factor <= 0) return;
    this.recordUndo();
    const selI = new Set(this.state.selectedImageIds);
    const nextImages = this.state.placedImages.map((img) => {
      if (!selI.has(img.id)) return img;
      const nw = Math.max(10, img.size.width * factor);
      const nh = Math.max(10, img.size.height * factor);
      return { ...img, size: { width: nw, height: nh } };
    });
    this.emit({ placedImages: nextImages, ...this.syncUndoFlags() }, true);
    this.scheduleAutoSave();
  }

  private hasInternalClipboardItems(): boolean {
    const clip = this.internalClipboard;
    if (!clip) return false;
    return (
      clip.strokes.length > 0 ||
      clip.fills.length > 0 ||
      clip.placedImages.length > 0 ||
      clip.shapes.length > 0 ||
      clip.textLabels.length > 0
    );
  }

  shouldPreferInternalClipboard(): boolean {
    return this.preferInternalClipboard && this.hasInternalClipboardItems();
  }

  markWindowBlurredForClipboard(): void {
    this.preferInternalClipboard = false;
  }

  private isPointWithinCurrentSelection(point: Point): boolean {
    if (!this.hasSelection && this.state.selectionBoundary.length === 0) return false;
    if (this.state.selectionBoundary.length >= 3 && pointInPolygon(point, this.state.selectionBoundary)) {
      return true;
    }
    if (this.isPointOnSelectedItem(point)) {
      return true;
    }
    const selBox = this.selectionBoundsRect(
      this.state.selectedStrokeIds,
      this.state.selectedFillIds,
      this.state.selectedImageIds,
      this.state.selectedShapeIds,
      this.state.selectedTextIds,
      8
    );
    if (
      selBox &&
      point.x >= selBox.x &&
      point.x <= selBox.x + selBox.width &&
      point.y >= selBox.y &&
      point.y <= selBox.y + selBox.height
    ) {
      return true;
    }
    return false;
  }

  copySelected(): string | null {
    if (!this.hasSelection) return null;
    const selS = new Set(this.state.selectedStrokeIds);
    const selI = new Set(this.state.selectedImageIds);
    const selF = new Set(this.state.selectedFillIds);
    const selSh = new Set(this.state.selectedShapeIds);
    const selT = new Set(this.state.selectedTextIds);
    const payload: ClipboardPayload = {
      strokes: this.state.strokes
        .filter((s) => selS.has(s.id))
        .map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })), color: { ...s.color } })),
      fills: this.state.fills
        .filter((f) => selF.has(f.id))
        .map((f) => ({
          ...f,
          contours: f.contours.map((l) => l.map((p) => ({ ...p }))),
          color: { ...f.color },
        })),
      placedImages: this.state.placedImages
        .filter((im) => selI.has(im.id))
        .map((im) => ({ ...im, position: { ...im.position }, size: { ...im.size } })),
      shapes: this.state.shapes
        .filter((sh) => selSh.has(sh.id))
        .map((sh) => ({
          ...sh,
          start: { ...sh.start },
          end: { ...sh.end },
          color: { ...sh.color },
        })),
      textLabels: this.state.textLabels
        .filter((lbl) => selT.has(lbl.id))
        .map((lbl) => ({ ...lbl, position: { ...lbl.position }, color: { ...lbl.color } })),
      boundary: this.state.selectionBoundary.map((p) => ({ ...p })),
    };
    if (
      payload.strokes.length === 0 &&
      payload.fills.length === 0 &&
      payload.placedImages.length === 0 &&
      payload.shapes.length === 0 &&
      payload.textLabels.length === 0
    ) {
      return null;
    }
    this.internalClipboard = payload;
    this.preferInternalClipboard = true;
    if (!this.state.hasClipboardContent) {
      this.emit({ hasClipboardContent: true });
    }
    const serialized = serializeClipboardPayload(payload);
    // Best-effort sync to system clipboard so stale OS clipboard images are overwritten
    // and copying works seamlessly across tabs/windows.
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        void navigator.clipboard.writeText(serialized).catch(() => {});
      }
    } catch {
      // ignore permission/environment errors — internalClipboard remains authoritative
    }
    return serialized;
  }

  pasteFromSerialized(raw: string, anchorOverride?: Point): boolean {
    const parsed = parseClipboardPayload(raw);
    if (!parsed) return false;
    this.internalClipboard = parsed;
    this.preferInternalClipboard = true;
    return this.pastePayload(parsed, anchorOverride);
  }

  pasteInternal(anchorOverride?: Point): boolean {
    return this.pastePayload(this.internalClipboard, anchorOverride);
  }

  private pastePayload(clip: ClipboardPayload | null, anchorOverride?: Point): boolean {
    if (!clip) return false;
    if (
      clip.strokes.length === 0 &&
      clip.fills.length === 0 &&
      clip.placedImages.length === 0 &&
      clip.shapes.length === 0 &&
      clip.textLabels.length === 0
    ) {
      return false;
    }

    const box = boundingBox(clip.strokes, clip.placedImages, clip.fills, 0, clip.shapes, clip.textLabels);
    let dx = 24;
    let dy = 24;
    const tap = anchorOverride ?? this.lastCanvasTapLocation;
    if (
      box &&
      (tap.x !== 0 || tap.y !== 0) &&
      !this.isPointWithinCurrentSelection(tap)
    ) {
      dx = tap.x - box.x;
      dy = tap.y - box.y;
    }
    if (this.state.pdfDocument && this.state.pdfDocument.pageSizes.length > 0 && box) {
      const targetOrigin = { x: box.x + dx, y: box.y + dy };
      const hitPage = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        targetOrigin,
        this.state.currentPDFPageIndex
      );
      if (hitPage === null) {
        const pr = pdfPageRect(
          this.state.pdfDocument,
          clampPDFPageIndex(this.state.pdfDocument, this.state.currentPDFPageIndex)
        );
        dx = pr.x + Math.min(40, pr.width * 0.15) - box.x;
        dy = pr.y + Math.min(40, pr.height * 0.15) - box.y;
      }
    }

    this.recordUndo();
    let nextZ = this.nextZOrder();
    const pasteGroupMap = new Map<string, string>();
    const remapPasteGroup = (g?: string): string | undefined => {
      if (!g) return undefined;
      let fresh = pasteGroupMap.get(g);
      if (!fresh) {
        fresh = generateId();
        pasteGroupMap.set(g, fresh);
      }
      return fresh;
    };
    const newStrokes = clip.strokes.map((s) => ({
      ...s,
      id: generateId(),
      points: s.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      color: { ...s.color },
      isEraser: false,
      zOrder: nextZ++,
      groupId: remapPasteGroup(s.groupId),
    }));
    const newFills = clip.fills.map((f) => ({
      ...f,
      id: generateId(),
      contours: f.contours.map((loop) => loop.map((p) => ({ x: p.x + dx, y: p.y + dy }))),
      color: { ...f.color },
      zOrder: nextZ++,
      groupId: remapPasteGroup(f.groupId),
    }));
    const newImages = clip.placedImages.map((img) => ({
      ...img,
      id: generateId(),
      position: { x: img.position.x + dx, y: img.position.y + dy },
      size: { ...img.size },
      zOrder: nextZ++,
    }));
    const pasteShapeMap = new Map<string, string>();
    for (const sh of clip.shapes) {
      pasteShapeMap.set(sh.id, generateId());
    }
    const newShapes = clip.shapes.map((sh) => {
      const remappedStart =
        sh.startBinding && pasteShapeMap.has(sh.startBinding.shapeId)
          ? { shapeId: pasteShapeMap.get(sh.startBinding.shapeId)!, anchor: sh.startBinding.anchor }
          : null;
      const remappedEnd =
        sh.endBinding && pasteShapeMap.has(sh.endBinding.shapeId)
          ? { shapeId: pasteShapeMap.get(sh.endBinding.shapeId)!, anchor: sh.endBinding.anchor }
          : null;
      return {
        ...sh,
        id: pasteShapeMap.get(sh.id) ?? generateId(),
        start: { x: sh.start.x + dx, y: sh.start.y + dy },
        end: { x: sh.end.x + dx, y: sh.end.y + dy },
        color: { ...sh.color },
        zOrder: nextZ++,
        groupId: remapPasteGroup(sh.groupId),
        ...(isLineLikeShape(sh.kind) ? { startBinding: remappedStart, endBinding: remappedEnd } : {}),
      };
    });
    const newTexts = clip.textLabels.map((lbl) => ({
      ...lbl,
      id: generateId(),
      position: { x: lbl.position.x + dx, y: lbl.position.y + dy },
      color: { ...lbl.color },
      zOrder: nextZ++,
    }));

    const nextStrokes = [...this.state.strokes, ...newStrokes];
    this.spatialGrid.rebuild(nextStrokes);
    this.resetSelectionRotationTracking();
    const nextTool: Tool = isSelectionTool(this.state.currentTool)
      ? this.state.currentTool
      : 'select';
    this.emit(
      {
        strokes: nextStrokes,
        fills: [...this.state.fills, ...newFills],
        placedImages: [...this.state.placedImages, ...newImages],
        shapes: [...this.state.shapes, ...newShapes],
        textLabels: [...this.state.textLabels, ...newTexts],
        selectedStrokeIds: newStrokes.map((s) => s.id),
        selectedFillIds: newFills.map((f) => f.id),
        selectedImageIds: newImages.map((im) => im.id),
        selectedShapeIds: newShapes.map((sh) => sh.id),
        selectedTextIds: newTexts.map((lbl) => lbl.id),
        selectionBoundary: clip.boundary.map((p) => ({ x: p.x + dx, y: p.y + dy })),
        selectionLasso: [],
        selectionMarqueeRect: null,
        hasClipboardContent: true,
        currentTool: nextTool,
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
    return true;
  }

  // MARK: - Images

  addImageFromDataUrl(
    dataUrl: string,
    naturalWidth: number,
    naturalHeight: number,
    staggerIndex = 0,
    centerOverride?: Point
  ): PlacedImage {
    const maxDim = 400;
    const scaleDown = Math.min(1, maxDim / Math.max(naturalWidth, naturalHeight, 1));
    const width = Math.max(20, Math.round(naturalWidth * scaleDown));
    const height = Math.max(20, Math.round(naturalHeight * scaleDown));
    const stagger = staggerIndex * 24;
    let anchor = centerOverride ?? this.state.currentViewportCenter;
    let targetPageRect: Rect | null = null;
    if (this.state.pdfDocument && this.state.pdfDocument.pageSizes.length > 0) {
      const hitPage = pdfPageIndexAtPoint(
        this.state.pdfDocument,
        anchor,
        this.state.currentPDFPageIndex
      );
      if (hitPage !== null) {
        targetPageRect = pdfPageRect(this.state.pdfDocument, hitPage);
      } else {
        const pr = pdfPageRect(
          this.state.pdfDocument,
          clampPDFPageIndex(this.state.pdfDocument, this.state.currentPDFPageIndex)
        );
        anchor = { x: pr.x + pr.width / 2, y: pr.y + pr.height / 2 };
        targetPageRect = pr;
      }
    }
    const pos = {
      x: anchor.x - width / 2 + stagger,
      y: anchor.y - height / 2 + stagger,
    };
    if (targetPageRect) {
      const maxX = Math.max(targetPageRect.x, targetPageRect.x + targetPageRect.width - width);
      const maxY = Math.max(targetPageRect.y, targetPageRect.y + targetPageRect.height - height);
      pos.x = Math.min(Math.max(pos.x, targetPageRect.x), maxX);
      pos.y = Math.min(Math.max(pos.y, targetPageRect.y), maxY);
    }

    this.recordUndo();
    const img: PlacedImage = {
      id: generateId(),
      position: pos,
      size: { width, height },
      imageDataBase64: stripDataUrlPrefix(dataUrl),
      rotation: 0,
      zOrder: this.nextZOrder(),
    };

    this.resetSelectionRotationTracking();
    this.emit(
      {
        placedImages: [...this.state.placedImages, img],
        currentTool: 'select',
        selectedImageIds: [img.id],
        selectedStrokeIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectionBoundary: [],
        editingShapeLabelId: null,
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
    return img;
  }

  async addImageFromBlob(blob: Blob, staggerIndex = 0, centerOverride?: Point): Promise<boolean> {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      const el = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = dataUrl;
      });
      // Downsample very large images to max 1200px (3x retina of 400pt visual size),
      // and transcode non-PNG/non-JPEG formats (WebP, SVG, GIF, BMP, AVIF) to PNG so PDF export preserves them.
      let finalDataUrl = dataUrl;
      const mime = (blob.type || '').toLowerCase();
      const isNativePdfImage =
        mime === 'image/png' ||
        mime === 'image/jpeg' ||
        dataUrl.startsWith('data:image/png;') ||
        dataUrl.startsWith('data:image/jpeg;');
      const maxPx = 1200;
      if (el.naturalWidth > maxPx || el.naturalHeight > maxPx || !isNativePdfImage) {
        const sc = Math.min(1, maxPx / Math.max(1, el.naturalWidth, el.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(el.naturalWidth * sc));
        c.height = Math.max(1, Math.round(el.naturalHeight * sc));
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(el, 0, 0, c.width, c.height);
          finalDataUrl = c.toDataURL('image/png');
        }
        c.width = 0;
        c.height = 0;
      }
      this.addImageFromDataUrl(finalDataUrl, el.naturalWidth, el.naturalHeight, staggerIndex, centerOverride);
      return true;
    } catch {
      this.setError('Could not load image file.');
      return false;
    }
  }

  // MARK: - Scenes

  addScene(name?: string): CanvasScene {
    const trimmed = name?.trim();
    const scene: CanvasScene = {
      id: generateId(),
      name: trimmed && trimmed.length > 0 ? trimmed : `Scene ${this.state.scenes.length + 1}`,
      centerX: this.state.currentViewportCenter.x,
      centerY: this.state.currentViewportCenter.y,
      scale: Math.max(this.state.currentViewportScale, 0.1),
    };
    this.emit({ scenes: [...this.state.scenes, scene], activeSceneId: scene.id });
    this.scheduleAutoSave();
    return scene;
  }

  updateSceneToCurrentView(id: string): void {
    const next = this.state.scenes.map((sc) =>
      sc.id === id
        ? {
            ...sc,
            centerX: this.state.currentViewportCenter.x,
            centerY: this.state.currentViewportCenter.y,
            scale: Math.max(this.state.currentViewportScale, 0.1),
          }
        : sc
    );
    this.emit({ scenes: next, activeSceneId: id });
    this.scheduleAutoSave();
  }

  renameScene(id: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.emit({
      scenes: this.state.scenes.map((sc) => (sc.id === id ? { ...sc, name: trimmed } : sc)),
    });
    this.scheduleAutoSave();
  }

  deleteScene(id: string): void {
    const next = this.state.scenes.filter((sc) => sc.id !== id);
    this.emit({
      scenes: next,
      activeSceneId: this.state.activeSceneId === id ? next[0]?.id ?? null : this.state.activeSceneId,
    });
    this.scheduleAutoSave();
  }

  moveScene(fromIndex: number, toIndex: number): void {
    const list = [...this.state.scenes];
    if (fromIndex < 0 || fromIndex >= list.length || toIndex < 0 || toIndex >= list.length || fromIndex === toIndex) {
      return;
    }
    const [item] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, item);
    this.emit({ scenes: list });
    this.scheduleAutoSave();
  }

  navigateToScene(id: string): void {
    const sc = this.state.scenes.find((s) => s.id === id);
    if (!sc) return;
    this.emit({ activeSceneId: sc.id, pendingSceneNavigation: { ...sc } });
  }

  goToPreviousScene(): void {
    const list = this.state.scenes;
    if (list.length === 0) return;
    const idx = list.findIndex((s) => s.id === this.state.activeSceneId);
    const nextIdx = idx <= 0 ? list.length - 1 : idx - 1;
    this.navigateToScene(list[nextIdx].id);
  }

  goToNextScene(): void {
    const list = this.state.scenes;
    if (list.length === 0) return;
    const idx = list.findIndex((s) => s.id === this.state.activeSceneId);
    const nextIdx = idx < 0 || idx >= list.length - 1 ? 0 : idx + 1;
    this.navigateToScene(list[nextIdx].id);
  }

  // MARK: - Undo / Redo / Clear

  undo(): void {
    if (this.state.isEditingText) this.cancelTextEditing();
    const prev = this.history.undo(this.makeSnapshot());
    if (!prev) return;
    this.spatialGrid.rebuild(prev.strokes);
    this.resetSelectionRotationTracking();
    const nextPdfDoc =
      this.state.pdfDocument && prev.pdfRedactions !== undefined
        ? {
            ...this.state.pdfDocument,
            textMarkups: prev.pdfTextMarkups ?? [],
            stickyNotes: prev.pdfStickyNotes ?? [],
            redactions: prev.pdfRedactions ?? [],
            loupes: prev.pdfLoupes ?? [],
            ...(prev.pdfFormFields !== undefined ? { formFields: prev.pdfFormFields } : {}),
          }
        : this.state.pdfDocument;
    const nextStickyNoteId =
      this.state.activePDFStickyNoteId &&
      nextPdfDoc &&
      !(nextPdfDoc.stickyNotes ?? []).some((n) => n.id === this.state.activePDFStickyNoteId)
        ? null
        : this.state.activePDFStickyNoteId;
    this.emit(
      {
        ...(nextPdfDoc !== this.state.pdfDocument ? { pdfDocument: nextPdfDoc } : {}),
        activePDFStickyNoteId: nextStickyNoteId,
        strokes: prev.strokes,
        placedImages: prev.placedImages,
        fills: prev.fills,
        shapes: prev.shapes ?? [],
        textLabels: prev.textLabels ?? [],
        selectedStrokeIds: prev.selectedStrokeIds,
        selectedImageIds: prev.selectedImageIds,
        selectedFillIds: prev.selectedFillIds,
        selectedShapeIds: prev.selectedShapeIds ?? [],
        selectedTextIds: prev.selectedTextIds ?? [],
        selectedPDFRedactionId: null,
        selectedPDFLoupeId: null,
        selectionBoundary: prev.selectionBoundary,
        currentStroke: null,
        currentShape: null,
        editingShapeLabelId: null,
        selectionLasso: [],
        selectionMarqueeRect: null,
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  redo(): void {
    if (this.state.isEditingText) this.cancelTextEditing();
    const next = this.history.redo(this.makeSnapshot());
    if (!next) return;
    this.spatialGrid.rebuild(next.strokes);
    this.resetSelectionRotationTracking();
    const nextPdfDoc =
      this.state.pdfDocument && next.pdfRedactions !== undefined
        ? {
            ...this.state.pdfDocument,
            textMarkups: next.pdfTextMarkups ?? [],
            stickyNotes: next.pdfStickyNotes ?? [],
            redactions: next.pdfRedactions ?? [],
            loupes: next.pdfLoupes ?? [],
            ...(next.pdfFormFields !== undefined ? { formFields: next.pdfFormFields } : {}),
          }
        : this.state.pdfDocument;
    const nextStickyNoteId =
      this.state.activePDFStickyNoteId &&
      nextPdfDoc &&
      !(nextPdfDoc.stickyNotes ?? []).some((n) => n.id === this.state.activePDFStickyNoteId)
        ? null
        : this.state.activePDFStickyNoteId;
    this.emit(
      {
        ...(nextPdfDoc !== this.state.pdfDocument ? { pdfDocument: nextPdfDoc } : {}),
        activePDFStickyNoteId: nextStickyNoteId,
        strokes: next.strokes,
        placedImages: next.placedImages,
        fills: next.fills,
        shapes: next.shapes ?? [],
        textLabels: next.textLabels ?? [],
        selectedStrokeIds: next.selectedStrokeIds,
        selectedImageIds: next.selectedImageIds,
        selectedFillIds: next.selectedFillIds,
        selectedShapeIds: next.selectedShapeIds ?? [],
        selectedTextIds: next.selectedTextIds ?? [],
        selectedPDFRedactionId: null,
        selectedPDFLoupeId: null,
        selectionBoundary: next.selectionBoundary,
        currentStroke: null,
        currentShape: null,
        editingShapeLabelId: null,
        selectionLasso: [],
        selectionMarqueeRect: null,
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  clearCanvas(): void {
    if (this.state.isEditingText) this.cancelTextEditing();
    if (
      this.state.strokes.length === 0 &&
      this.state.fills.length === 0 &&
      this.state.placedImages.length === 0 &&
      this.state.shapes.length === 0 &&
      this.state.textLabels.length === 0
    ) {
      return;
    }
    this.recordUndo();
    this.spatialGrid.invalidate();
    this.resetSelectionRotationTracking();
    this.emit(
      {
        strokes: [],
        fills: [],
        placedImages: [],
        shapes: [],
        textLabels: [],
        currentStroke: null,
        currentShape: null,
        editingShapeLabelId: null,
        selectedStrokeIds: [],
        selectedImageIds: [],
        selectedFillIds: [],
        selectedShapeIds: [],
        selectedTextIds: [],
        selectionBoundary: [],
        selectionLasso: [],
        showQuickMenu: false,
        ...this.syncUndoFlags(),
      },
      true
    );
    this.scheduleAutoSave();
  }

  // MARK: - First-Time Walkthrough & Starter Tissue

  private continueWalkthroughOnCanvas = false;
  private walkthroughMemoryFlags = {
    welcomeDone: false,
    canvasDone: false,
    starterSeeded: false,
    starterId: null as string | null,
  };

  private readWalkthroughFlag(key: string, fallback: boolean): boolean {
    try {
      if (typeof localStorage !== 'undefined') {
        const v = localStorage.getItem(key);
        if (v !== null) return v === '1';
      }
    } catch {
      // ignore storage errors in restricted environments
    }
    return fallback;
  }

  private writeWalkthroughFlag(key: string, val: boolean): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, val ? '1' : '0');
      }
    } catch {
      // ignore
    }
  }

  get hasCompletedWelcomeWalkthrough(): boolean {
    return this.readWalkthroughFlag('tissuebox.walkthrough.welcome.v1', this.walkthroughMemoryFlags.welcomeDone);
  }

  get hasCompletedCanvasWalkthrough(): boolean {
    return this.readWalkthroughFlag('tissuebox.walkthrough.canvas.v1', this.walkthroughMemoryFlags.canvasDone);
  }

  get hasSeededStarterTissue(): boolean {
    return this.readWalkthroughFlag('tissuebox.starter.seeded.v1', this.walkthroughMemoryFlags.starterSeeded);
  }

  get starterTissueBoardId(): string | null {
    try {
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('tissuebox.starter.id.v1') ?? this.walkthroughMemoryFlags.starterId;
      }
    } catch {
      // ignore
    }
    return this.walkthroughMemoryFlags.starterId;
  }

  setStarterTissueBoardId(id: string): void {
    this.walkthroughMemoryFlags.starterId = id;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('tissuebox.starter.id.v1', id);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Evaluates first-launch onboarding state. Returns `true` if a brand-new install
   * (0 existing boards, never seeded) should seed the "Getting Started" sample tissue.
   */
  prepareFirstLaunchOnboarding(existingBoardCount: number): { shouldSeedStarter: boolean } {
    if (!this.hasSeededStarterTissue) {
      if (existingBoardCount > 0) {
        // Existing user upgrading — mark onboarding complete without interrupting.
        this.walkthroughMemoryFlags.starterSeeded = true;
        this.walkthroughMemoryFlags.welcomeDone = true;
        this.walkthroughMemoryFlags.canvasDone = true;
        this.writeWalkthroughFlag('tissuebox.starter.seeded.v1', true);
        this.writeWalkthroughFlag('tissuebox.walkthrough.welcome.v1', true);
        this.writeWalkthroughFlag('tissuebox.walkthrough.canvas.v1', true);
        return { shouldSeedStarter: false };
      }
      this.walkthroughMemoryFlags.starterSeeded = true;
      this.writeWalkthroughFlag('tissuebox.starter.seeded.v1', true);
      this.continueWalkthroughOnCanvas = true;
      this.emit({ showWelcomeWalkthrough: true, welcomeWalkthroughStep: 0 });
      return { shouldSeedStarter: true };
    }

    if (!this.hasCompletedWelcomeWalkthrough && !this.state.showWelcomeWalkthrough) {
      this.emit({ showWelcomeWalkthrough: true, welcomeWalkthroughStep: 0 });
    }
    return { shouldSeedStarter: false };
  }

  setWelcomeWalkthroughStep(step: number): void {
    this.emit({ welcomeWalkthroughStep: Math.max(0, step) });
  }

  setCanvasWalkthroughStep(step: number): void {
    this.emit({ canvasWalkthroughStep: Math.max(0, step) });
  }

  startWalkthroughFromHelp(isOnWelcome: boolean): void {
    if (isOnWelcome) {
      this.continueWalkthroughOnCanvas = true;
      this.emit({ showWelcomeWalkthrough: true, welcomeWalkthroughStep: 0 });
    } else {
      this.emit({ showCanvasWalkthrough: true, canvasWalkthroughStep: 0 });
    }
  }

  skipWelcomeWalkthrough(): void {
    this.walkthroughMemoryFlags.welcomeDone = true;
    this.walkthroughMemoryFlags.canvasDone = true;
    this.writeWalkthroughFlag('tissuebox.walkthrough.welcome.v1', true);
    this.writeWalkthroughFlag('tissuebox.walkthrough.canvas.v1', true);
    this.continueWalkthroughOnCanvas = false;
    this.emit({ showWelcomeWalkthrough: false });
  }

  finishWelcomeWalkthroughForCanvas(): void {
    this.walkthroughMemoryFlags.welcomeDone = true;
    this.writeWalkthroughFlag('tissuebox.walkthrough.welcome.v1', true);
    this.continueWalkthroughOnCanvas = true;
    this.emit({ showWelcomeWalkthrough: false });
  }

  notifyEnteredCanvasForWalkthrough(): void {
    if (this.continueWalkthroughOnCanvas || !this.hasCompletedCanvasWalkthrough) {
      this.continueWalkthroughOnCanvas = false;
      this.emit({ showCanvasWalkthrough: true, canvasWalkthroughStep: 0 });
    }
  }

  completeCanvasWalkthrough(): void {
    this.walkthroughMemoryFlags.canvasDone = true;
    this.writeWalkthroughFlag('tissuebox.walkthrough.canvas.v1', true);
    this.continueWalkthroughOnCanvas = false;
    this.emit({ showCanvasWalkthrough: false });
  }
}

export const drawingStore = new DrawingStore(true);

export function shallowEqual<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) {
      return false;
    }
  }
  return true;
}

export function useDrawingState(): DrawingState {
  return useSyncExternalStore(drawingStore.subscribe, drawingStore.getSnapshot);
}

export function useDrawingSelector<T>(
  selector: (state: DrawingState) => T,
  isEqual: (a: T, b: T) => boolean = Object.is
): T {
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;

  const cacheRef = useRef<{
    hasValue: boolean;
    state: DrawingState;
    selector: (state: DrawingState) => T;
    selected: T;
  }>({
    hasValue: false,
    state: drawingStore.getSnapshot(),
    selector,
    selected: undefined as unknown as T,
  });

  const getSelection = useCallback((): T => {
    const nextState = drawingStore.getSnapshot();
    const curSelector = selectorRef.current;
    const cache = cacheRef.current;
    if (cache.hasValue && cache.state === nextState && cache.selector === curSelector) {
      return cache.selected;
    }
    const nextSelected = curSelector(nextState);
    if (cache.hasValue && isEqualRef.current(cache.selected, nextSelected)) {
      cache.state = nextState;
      cache.selector = curSelector;
      return cache.selected;
    }
    cache.hasValue = true;
    cache.state = nextState;
    cache.selector = curSelector;
    cache.selected = nextSelected;
    return nextSelected;
  }, []);

  return useSyncExternalStore(drawingStore.subscribe, getSelection, getSelection);
}
