import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  drawingStore,
  shallowEqual,
  useDrawingSelector,
  type LiveSelectionTransform,
} from '../store/drawingStore';
import { isExternalFileDrag, markDropEventHandled } from '../utils/fileDrop';
import {
  anglesFromPointerEvent,
  drawFreeformToolShadow,
  supportsToolPointerShadow,
} from '../engine/toolPointerShadow';
import { PanSnapshotCache, shouldUsePanSnapshot } from '../engine/panCache';
import {
  canvasBackgroundFill,
  clearSmartInvertTileCache,
  drawBackgroundGrid,
  drawCanvasItemsInZOrder,
  drawCanvasShape,
  drawHighlighterBatch,
  drawPDFDeskBackdrop,
  drawPDFPageBackdropSheet,
  drawStroke,
  getSmartInvertedTileCanvas,
  loadHtmlImage,
  pruneFeatheredCanvasCache,
} from '../engine/renderer';
import { imageBase64ToDataUrl } from '../engine/wbCodec';
import {
  boundingBox,
  CONNECTOR_EDGE_ANCHORS,
  distanceSquared,
  imageRotatedCorners,
  isIntentionalPinchZoom,
  isLineLikeShape,
  normalizeAngle,
  rotatePoint,
  shapeAnchorPoint,
  shapeCenter,
  shapeContainsInteriorPoint,
  shapeContainsPoint,
  shapeRotatedCorners,
  textLabelRotatedCorners,
} from '../engine/geometry';
import {
  clampPDFViewport,
  PDF_MAX_SCALE,
  pdfClosestPageIndex,
  pdfFitPageViewport,
  pdfPageIndexAtPoint,
  pdfPageRect,
  pdfSpreadRect,
  pdfViewportForZoomMode,
  pdfVisiblePageIndices,
  shouldAutoCollapsePDFSidebarOnHorizontalShrink,
} from '../engine/pdfLayout';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import {
  acquireSharedPDFTextIndex,
  drawPDFSearchHighlights,
  drawPDFTextMarkups,
  releaseSharedPDFTextIndex,
  type PDFTextIndex,
} from '../engine/pdfTextEngine';
import type { PDFFormWidget } from '../engine/pdfFormsAndSecurity';
import { PDFTextLayer } from './PDFTextLayer';
import {
  drawPDFLoupes,
  drawPDFRedactions,
  PDFMarkupOverlays,
} from './PDFMarkupOverlays';
import { PDFFormLayer } from './PDFFormLayer';
import {
  colorToCss,
  isSelectionTool,
  strokeHighlighterOpacity,
  type ActiveRichTextState,
  type CanvasShape,
  type CodableColor,
  type Point,
  type Rect,
  type RichTextFormatCommand,
  type Stroke,
} from '../types/model';
import {
  editableDomToMarkdown,
  markdownPlainText,
  markdownToEditableHtml,
} from '../engine/markdown';
import { ToolSettingsPill } from './ToolSettingsPill';
import { SelectionPill } from './SelectionPill';
import {
  computeRestoredPDFViewport,
  saveFileLastLocation,
  scheduleSaveFileLastLocation,
} from '../utils/fileLastLocation';

function findEditorAncestor(
  node: Node | null,
  root: HTMLElement,
  predicate: (el: HTMLElement) => boolean
): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === 1 && predicate(cur as HTMLElement)) {
      return cur as HTMLElement;
    }
    cur = cur.parentNode;
  }
  return null;
}

function unwrapEditorElement(el: HTMLElement, sel: Selection | null): void {
  const parent = el.parentNode;
  if (!parent) return;
  const firstMoved = el.firstChild;
  const lastMoved = el.lastChild;
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
  if (sel && firstMoved && lastMoved) {
    const r = document.createRange();
    r.setStartBefore(firstMoved);
    r.setEndAfter(lastMoved);
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

function readEditorRichState(
  root: HTMLElement,
  baseBold: boolean
): { fmt: ActiveRichTextState; hasRangeSelection: boolean } {
  const sel = window.getSelection();
  const inside = Boolean(
    sel &&
      sel.rangeCount > 0 &&
      sel.anchorNode &&
      root.contains(sel.anchorNode) &&
      sel.focusNode &&
      root.contains(sel.focusNode)
  );
  const hasRangeSelection = Boolean(inside && sel && !sel.isCollapsed);

  let isBold = baseBold;
  let isItalic = false;
  let isUnderline = false;
  let isStrikethrough = false;
  let isCode = false;
  let isSuperscript = false;
  let isSubscript = false;

  if (inside && sel) {
    let cur: Node | null = sel.anchorNode;
    while (cur && cur !== root) {
      if (cur.nodeType === 1) {
        const el = cur as HTMLElement;
        const tag = el.tagName.toUpperCase();
        if (tag === 'STRONG' || tag === 'B') isBold = true;
        if (tag === 'EM' || tag === 'I') isItalic = true;
        if (tag === 'U') isUnderline = true;
        if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') isStrikethrough = true;
        if (tag === 'CODE') isCode = true;
        if (tag === 'SUP') isSuperscript = true;
        if (tag === 'SUB') isSubscript = true;
        const fw = (el.style.fontWeight || '').toLowerCase();
        if (fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 600) isBold = true;
        const fs = (el.style.fontStyle || '').toLowerCase();
        if (fs === 'italic' || fs === 'oblique') isItalic = true;
        const td = `${el.style.textDecorationLine || ''} ${el.style.textDecoration || ''}`.toLowerCase();
        if (td.includes('underline')) isUnderline = true;
        if (td.includes('line-through')) isStrikethrough = true;
      }
      cur = cur.parentNode;
    }

    try {
      if (document.queryCommandState('bold')) isBold = true;
      if (document.queryCommandState('italic')) isItalic = true;
      if (document.queryCommandState('underline')) isUnderline = true;
      if (document.queryCommandState('strikeThrough')) isStrikethrough = true;
      if (document.queryCommandState('superscript')) isSuperscript = true;
      if (document.queryCommandState('subscript')) isSubscript = true;
    } catch {
      // Ignore unsupported queryCommandState in non-interactive contexts
    }
  }

  return {
    fmt: {
      isBold,
      isItalic,
      isUnderline,
      isStrikethrough,
      isCode,
      isSuperscript,
      isSubscript,
    },
    hasRangeSelection,
  };
}

function executeRichTextCommand(
  root: HTMLElement,
  cmd: RichTextFormatCommand,
  presets: CodableColor[],
  baseBold: boolean
): void {
  root.focus();
  const sel = window.getSelection();
  if (!sel) return;
  if (sel.rangeCount === 0 || !root.contains(sel.anchorNode)) {
    const endRange = document.createRange();
    endRange.selectNodeContents(root);
    endRange.collapse(false);
    sel.removeAllRanges();
    sel.addRange(endRange);
  }

  try {
    document.execCommand('styleWithCSS', false, 'false');
  } catch {
    // Ignore
  }

  switch (cmd.kind) {
    case 'bold':
      document.execCommand('bold');
      return;
    case 'italic':
      document.execCommand('italic');
      return;
    case 'underline':
      document.execCommand('underline');
      return;
    case 'strikethrough':
      document.execCommand('strikeThrough');
      return;
    case 'superscript': {
      const { fmt } = readEditorRichState(root, baseBold);
      if (fmt.isSubscript) {
        document.execCommand('subscript');
      }
      document.execCommand('superscript');
      return;
    }
    case 'subscript': {
      const { fmt } = readEditorRichState(root, baseBold);
      if (fmt.isSuperscript) {
        document.execCommand('superscript');
      }
      document.execCommand('subscript');
      return;
    }
    case 'code': {
      const range = sel.getRangeAt(0);
      const existingCode = findEditorAncestor(
        range.commonAncestorContainer,
        root,
        (el) => el.tagName.toUpperCase() === 'CODE'
      );
      if (existingCode) {
        if (range.collapsed) {
          // Exit <code> cleanly by moving caret to a zero-width anchor right after it
          const anchor = document.createTextNode('\u200B');
          if (existingCode.nextSibling) {
            existingCode.parentNode?.insertBefore(anchor, existingCode.nextSibling);
          } else {
            existingCode.parentNode?.appendChild(anchor);
          }
          const nextRange = document.createRange();
          nextRange.setStart(anchor, 1);
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
        } else {
          unwrapEditorElement(existingCode, sel);
        }
      } else if (!range.collapsed) {
        const codeEl = document.createElement('code');
        codeEl.appendChild(range.extractContents());
        range.insertNode(codeEl);
        const nextRange = document.createRange();
        nextRange.selectNodeContents(codeEl);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      } else {
        const codeEl = document.createElement('code');
        const zw = document.createTextNode('\u200B');
        codeEl.appendChild(zw);
        range.insertNode(codeEl);
        const nextRange = document.createRange();
        nextRange.setStart(zw, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      return;
    }
    case 'colorPreset': {
      const preset = presets[cmd.presetIndex];
      if (!preset) return;
      const css = colorToCss(preset);
      const range = sel.getRangeAt(0);
      const existingColor = findEditorAncestor(
        range.commonAncestorContainer,
        root,
        (el) => el.hasAttribute('data-tb-color')
      );
      if (existingColor) {
        const curIdx = parseInt(existingColor.getAttribute('data-tb-color') ?? '-1', 10);
        if (curIdx === cmd.presetIndex) {
          unwrapEditorElement(existingColor, sel);
        } else {
          existingColor.setAttribute('data-tb-color', String(cmd.presetIndex));
          existingColor.style.color = css;
        }
      } else if (!range.collapsed) {
        const span = document.createElement('span');
        span.setAttribute('data-tb-color', String(cmd.presetIndex));
        span.style.color = css;
        span.appendChild(range.extractContents());
        range.insertNode(span);
        const nextRange = document.createRange();
        nextRange.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      } else {
        const span = document.createElement('span');
        span.setAttribute('data-tb-color', String(cmd.presetIndex));
        span.style.color = css;
        const zw = document.createTextNode('\u200B');
        span.appendChild(zw);
        range.insertNode(span);
        const nextRange = document.createRange();
        nextRange.setStart(zw, 1);
        nextRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nextRange);
      }
      return;
    }
  }
}

interface CanvasStageProps {
  boardId?: string | null;
  showPDFSidebar?: boolean;
  onAutoCollapsePDFSidebar?: () => void;
  onBeginDraw?: () => void;
  onEditImageCaption?: () => void;
  onOpenRadialPalette?: (pos: { x: number; y: number; flickGesture?: boolean }) => void;
  onDropFiles?: (dataTransfer: DataTransfer, canvasDropPoint: { x: number; y: number }) => void;
}

function resizeCssCursor(corner: number, rotation: number): string {
  const baseAngles = [(-3 * Math.PI) / 4, -Math.PI / 4, Math.PI / 4, (3 * Math.PI) / 4];
  let a = ((baseAngles[corner] ?? 0) + rotation) % Math.PI;
  if (a < 0) a += Math.PI;
  if (a < Math.PI / 8 || a >= (7 * Math.PI) / 8) return 'ew-resize';
  if (a < (3 * Math.PI) / 8) return 'nwse-resize';
  if (a < (5 * Math.PI) / 8) return 'ns-resize';
  return 'nesw-resize';
}

export function drawSmoothPolygon(
  ctx: CanvasRenderingContext2D,
  pts: Point[],
  close: boolean
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.moveTo(pts[0].x, pts[0].y);
    return;
  }
  if (close && pts.length >= 3) {
    const firstMidX = (pts[0].x + pts[1].x) / 2;
    const firstMidY = (pts[0].y + pts[1].y) / 2;
    ctx.moveTo(firstMidX, firstMidY);
    for (let i = 1; i < pts.length; i++) {
      const pt = pts[i];
      const next = pts[(i + 1) % pts.length];
      ctx.quadraticCurveTo(pt.x, pt.y, (pt.x + next.x) / 2, (pt.y + next.y) / 2);
    }
    ctx.quadraticCurveTo(pts[0].x, pts[0].y, firstMidX, firstMidY);
    ctx.closePath();
    return;
  }
  ctx.moveTo(pts[0].x, pts[0].y);
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const pt = pts[i];
    ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + pt.x) / 2, (prev.y + pt.y) / 2);
    prev = pt;
  }
  ctx.lineTo(prev.x, prev.y);
  if (close) ctx.closePath();
}

function resolveLiveBoundConnectors(
  shapes: CanvasShape[],
  selectedShapeIds: string[],
  transform: LiveSelectionTransform
): CanvasShape[] {
  if (transform.boundConnectorIds.size === 0 || selectedShapeIds.length === 0) return [];
  const selSet = new Set(selectedShapeIds);
  const transformedTargets = new Map<string, CanvasShape>();
  const cosA = transform.kind === 'rotate' ? Math.cos(transform.deltaAngle) : 1;
  const sinA = transform.kind === 'rotate' ? Math.sin(transform.deltaAngle) : 0;

  for (const sh of shapes) {
    if (!selSet.has(sh.id) || isLineLikeShape(sh.kind)) continue;
    if (transform.kind === 'move') {
      transformedTargets.set(sh.id, {
        ...sh,
        start: { x: sh.start.x + transform.dx, y: sh.start.y + transform.dy },
        end: { x: sh.end.x + transform.dx, y: sh.end.y + transform.dy },
      });
    } else {
      const oc = shapeCenter(sh);
      const dxp = oc.x - transform.pivot.x;
      const dyp = oc.y - transform.pivot.y;
      const nc = {
        x: transform.pivot.x + dxp * cosA - dyp * sinA,
        y: transform.pivot.y + dxp * sinA + dyp * cosA,
      };
      const dx = nc.x - oc.x;
      const dy = nc.y - oc.y;
      transformedTargets.set(sh.id, {
        ...sh,
        start: { x: sh.start.x + dx, y: sh.start.y + dy },
        end: { x: sh.end.x + dx, y: sh.end.y + dy },
        rotation: normalizeAngle(sh.rotation + transform.deltaAngle),
      });
    }
  }

  const out: CanvasShape[] = [];
  for (const sh of shapes) {
    if (!transform.boundConnectorIds.has(sh.id)) continue;
    let start = sh.start;
    let end = sh.end;
    if (sh.startBinding) {
      const t = transformedTargets.get(sh.startBinding.shapeId);
      if (t) start = shapeAnchorPoint(t, sh.startBinding.anchor);
    }
    if (sh.endBinding) {
      const t = transformedTargets.get(sh.endBinding.shapeId);
      if (t) end = shapeAnchorPoint(t, sh.endBinding.anchor);
    }
    out.push({ ...sh, start, end });
  }
  return out;
}

export const CanvasStage: React.FC<CanvasStageProps> = React.memo(({
  boardId = null,
  showPDFSidebar = false,
  onAutoCollapsePDFSidebar,
  onBeginDraw,
  onEditImageCaption,
  onOpenRadialPalette,
  onDropFiles,
}) => {
  const stageSlice = useDrawingSelector(
    (s) => ({
      activeDrawingPDFPageIndex: s.activeDrawingPDFPageIndex,
      activePDFOverlayTool: s.activePDFOverlayTool,
      activePDFStickyNoteId: s.activePDFStickyNoteId,
      appSettings: s.appSettings,
      committedRevision: s.committedRevision,
      currentPDFPageIndex: s.currentPDFPageIndex,
      currentTool: s.currentTool,
      editingTextDraft: s.editingTextDraft,
      editingTextFontSize: s.editingTextFontSize,
      editingTextId: s.editingTextId,
      editingTextIsBold: s.editingTextIsBold,
      editingTextPosition: s.editingTextPosition,
      editingTextRotation: s.editingTextRotation,
      eraserSize: s.eraserSettings.size,
      fillAutoClose: s.fillSettings.autoCloseDrawnShape,
      fillDrawOutline: s.fillSettings.drawOutline,
      fillOpacity: s.fillSettings.opacity,
      fillPresetIndex: s.fillPresetIndex,
      hasLiveHighlighter: Boolean(s.currentStroke?.isHighlighter),
      hasLiveGesture: Boolean(
        s.currentStroke ||
          s.currentShape ||
          s.fillDrawPoints.length > 0 ||
          s.selectionLasso.length > 0 ||
          s.selectionMarqueeRect ||
          s.activePDFRedactionDrag ||
          s.activeSnapTarget
      ),
      isActivelyTransformingSelection: s.isActivelyTransformingSelection,
      isEditingText: s.isEditingText,
      isMovingSelection: s.isMovingSelection,
      isPDFAnnotationMode: s.isPDFAnnotationMode,
      isPDFZoomLocked: s.isPDFZoomLocked,
      isQuickConnecting: s.isQuickConnecting,
      isRotating: s.isRotating,
      isToolbarTucked: s.isToolbarTucked,
      isToolbarVisible: s.isToolbarVisible,
      needsFitToContent: s.needsFitToContent,
      needsRecenter: s.needsRecenter,
      needsResetZoom: s.needsResetZoom,
      pdfActiveSearchMatchIndex: s.pdfActiveSearchMatchIndex,
      pdfDocument: s.pdfDocument,
      pdfSearchMatches: s.pdfSearchMatches,
      pdfZoomMode: s.pdfZoomMode,
      penPresetIndex: s.penPresetIndex,
      penThickness: s.penSettings.thickness,
      pendingPDFPageJump: s.pendingPDFPageJump,
      pendingPDFZoomModeApply: s.pendingPDFZoomModeApply,
      pendingPDFZoomStep: s.pendingPDFZoomStep,
      pendingRichTextCommand: s.pendingRichTextCommand,
      pendingSceneNavigation: s.pendingSceneNavigation,
      pendingViewportPan: s.pendingViewportPan,
      placedImages: s.placedImages,
      selectedFillIds: s.selectedFillIds,
      selectedImageIds: s.selectedImageIds,
      selectedPDFLoupeId: s.selectedPDFLoupeId,
      selectedPDFRedactionId: s.selectedPDFRedactionId,
      selectedShapeIds: s.selectedShapeIds,
      selectedStrokeIds: s.selectedStrokeIds,
      selectedTextIds: s.selectedTextIds,
      selectionBoundary: s.selectionBoundary,
      selectionRotationAngle: s.isRotating ? 0 : s.selectionRotationAngle,
      sessionStylusMode: s.sessionStylusMode,
      shapes: s.shapes,
      strokes: s.strokes,
      fills: s.fills,
      textLabels: s.textLabels,
    }),
    shallowEqual
  );
  const state = drawingStore.getSnapshot();
  const boardIdRef = useRef<string | null>(boardId);
  boardIdRef.current = boardId;
  const canRecordLocationRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const containerRectRef = useRef<DOMRect | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const committedCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const pdfOverlayContainerRef = useRef<HTMLDivElement>(null);
  const inlineTextRef = useRef<HTMLDivElement>(null);
  const lastRichCmdIdRef = useRef<number>(0);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const inFlightImagesRef = useRef<Set<string>>(new Set());
  const highlighterSnapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const highlighterInkOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const highlighterBackingMetaRef = useRef<{
    opacityKey: number;
    pageIdx: number | null;
    pageRect: Rect | null;
    trailingStrokes: Stroke[];
    hasInkOverlay: boolean;
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    scale: number;
  } | null>(null);

  const [viewport, setViewport] = useState({ offsetX: 0, offsetY: 0, scale: 1 });
  const settledViewportRef = useRef(viewport);
  const prevSettledViewportRef = useRef(viewport);
  const viewportRef = useRef(viewport);
  settledViewportRef.current = viewport;
  if (prevSettledViewportRef.current !== viewport) {
    prevSettledViewportRef.current = viewport;
    viewportRef.current = viewport;
    drawingStore.updateCurrentViewport(viewport);
  }
  const settledVisiblePagesKeyRef = useRef<string>('');
  const viewportRafRef = useRef<number | null>(null);
  const viewportSettleTimerRef = useRef<number | null>(null);
  const panCacheIdleTimerRef = useRef<number | null>(null);
  const pendingWheelZoomRef = useRef<{ factor: number; mx: number; my: number } | null>(null);
  const paintBgRef = useRef<(vp: { offsetX: number; offsetY: number; scale: number }) => void>(() => {});
  const paintCommittedRef = useRef<
    (vp: { offsetX: number; offsetY: number; scale: number }, opts?: { interactivePan?: boolean }) => void
  >(() => {});
  const paintLiveRef = useRef<(vp: { offsetX: number; offsetY: number; scale: number }) => void>(() => {});
  const panSnapshotCacheRef = useRef<PanSnapshotCache>(new PanSnapshotCache());
  const liveCanvasHasContentRef = useRef<boolean>(true);
  const paintLiveHighlighterFrameRef = useRef<() => void>(() => {});
  const liveChannelRafRef = useRef<number | null>(null);
  const liveHighlighterRafRef = useRef<number | null>(null);

  const [canvasSize, setCanvasSize] = useState({ width: 1024, height: 768 });
  const [hasMeasuredSize, setHasMeasuredSize] = useState(false);
  const hasMeasuredSizeRef = useRef(false);
  hasMeasuredSizeRef.current = hasMeasuredSize;
  const canvasSizeRef = useRef(canvasSize);
  canvasSizeRef.current = canvasSize;

  const pdfDocRef = useRef(state.pdfDocument);
  pdfDocRef.current = state.pdfDocument;
  const pdfZoomModeRef = useRef(state.pdfZoomMode);
  pdfZoomModeRef.current = state.pdfZoomMode;
  const pdfZoomLockedRef = useRef(Boolean(state.isPDFZoomLocked));
  pdfZoomLockedRef.current = Boolean(state.isPDFZoomLocked);
  const lastZoomHudNotifyRef = useRef(0);
  const notifyZoomHudThrottled = () => {
    const now = performance.now();
    if (now - lastZoomHudNotifyRef.current >= 140) {
      lastZoomHudNotifyRef.current = now;
      drawingStore.notifyZoomInteraction();
    }
  };
  const eraserPointerCanvasRef = useRef<Point | null>(null);
  const toolShadowPointerRef = useRef<{
    screenPt: Point;
    azimuth: number;
    altitude: number;
    zOffset: number;
    isStylus: boolean;
    isDown: boolean;
  } | null>(null);
  const [floatingSelSize, setFloatingSelSize] = useState({ width: 370, height: 42 });
  const floatingSelAnchorRef = useRef<HTMLDivElement | null>(null);
  const hasFloatingSel =
    !state.isEditingText &&
    !state.isActivelyTransformingSelection &&
    isSelectionTool(state.currentTool) &&
    (state.selectedStrokeIds.length > 0 ||
      state.selectedFillIds.length > 0 ||
      state.selectedImageIds.length > 0 ||
      state.selectedShapeIds.length > 0 ||
      state.selectedTextIds.length > 0);
  useEffect(() => {
    const el = floatingSelAnchorRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setFloatingSelSize((prev) =>
          Math.abs(prev.width - r.width) > 1 || Math.abs(prev.height - r.height) > 1
            ? { width: r.width, height: r.height }
            : prev
        );
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [
    hasFloatingSel,
    state.selectedStrokeIds.length,
    state.selectedFillIds.length,
    state.selectedImageIds.length,
    state.selectedShapeIds.length,
    state.selectedTextIds.length,
  ]);
  const showPDFSidebarRef = useRef(showPDFSidebar);
  showPDFSidebarRef.current = showPDFSidebar;
  const onAutoCollapsePDFSidebarRef = useRef(onAutoCollapsePDFSidebar);
  onAutoCollapsePDFSidebarRef.current = onAutoCollapsePDFSidebar;
  const prevOuterWidthRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerWidth : 0
  );
  const pdfReadingModeRef = useRef(Boolean(state.pdfDocument && !state.isPDFAnnotationMode));
  pdfReadingModeRef.current = Boolean(state.pdfDocument && !state.isPDFAnnotationMode);
  const currentPDFPageRef = useRef(state.currentPDFPageIndex);
  currentPDFPageRef.current = state.currentPDFPageIndex;

  const pdfCacheRef = useRef<PDFPageTileCache | null>(null);
  const [pdfTextIndex, setPdfTextIndex] = useState<PDFTextIndex | null>(null);
  const [pdfFormWidgets, setPdfFormWidgets] = useState<PDFFormWidget[]>([]);
  const [pdfTileRevision, setPdfTileRevision] = useState(0);
  const pdfRenderDebounceRef = useRef<number | null>(null);
  const pdfInitializedKeyRef = useRef<string | null>(null);
  const isAnimatingJumpRef = useRef(false);
  const inertiaRafRef = useRef<number | null>(null);
  const panVelocityRef = useRef({ vx: 0, vy: 0, lastTs: 0 });
  const pendingWheelDeltaRef = useRef({ dx: 0, dy: 0 });
  const wheelRafRef = useRef<number | null>(null);
  const isPDFScrollingFastRef = useRef(false);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const marqueeStartRef = useRef<Point | null>(null);
  const draggingPDFOverlayRef = useRef<
    | { kind: 'loupe'; id: string; pageIndex: number; offsetNorm: Point }
    | { kind: 'redaction'; id: string; pageIndex: number; offsetNorm: Point }
    | null
  >(null);

  const syncCurrentPDFPageFromViewport = (
    vpOverride?: { offsetX: number; offsetY: number; scale: number }
  ) => {
    const doc = pdfDocRef.current;
    if (!doc || doc.scrollMode === 'singlePage' || isAnimatingJumpRef.current) return;
    const vp = vpOverride ?? viewportRef.current;
    const sz = canvasSizeRef.current;
    if (sz.width <= 0 || sz.height <= 0) return;
    const safeScale = Math.max(vp.scale, 0.01);
    let closest: number;
    if (doc.scrollMode === 'continuousHorizontal') {
      const viewLeft = -vp.offsetX / safeScale;
      const viewRight = (sz.width - vp.offsetX) / safeScale;
      const centerX = (sz.width / 2 - vp.offsetX) / safeScale;
      closest = pdfClosestPageIndex(doc, centerX, { top: viewLeft, bottom: viewRight });
    } else {
      const viewTop = -vp.offsetY / safeScale;
      const viewBottom = (sz.height - vp.offsetY) / safeScale;
      const centerY = (sz.height / 2 - vp.offsetY) / safeScale;
      closest = pdfClosestPageIndex(doc, centerY, { top: viewTop, bottom: viewBottom });
    }
    if (closest !== currentPDFPageRef.current) {
      currentPDFPageRef.current = closest;
      drawingStore.setCurrentPDFPageIndex(closest);
    }
  };

  const stopScrollInertia = () => {
    if (inertiaRafRef.current !== null) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
      isAnimatingJumpRef.current = false;
    }
    if (isPDFScrollingFastRef.current) {
      isPDFScrollingFastRef.current = false;
    }
    syncCurrentPDFPageFromViewport();
  };

  // Clear imperative CSS transform on PDF DOM overlay right as React commits settled viewport (zero 1-frame jump)
  useLayoutEffect(() => {
    const el = pdfOverlayContainerRef.current;
    if (el && el.style.transform) {
      el.style.transform = '';
    }
  }, [viewport]);

  // Prune removed images from imageCacheRef + featheredCanvasCache; release backing caches on unmount
  useEffect(() => {
    const keepIds = new Set<string>();
    for (const img of state.placedImages) keepIds.add(img.id);
    for (const key of imageCacheRef.current.keys()) {
      if (!keepIds.has(key)) {
        imageCacheRef.current.delete(key);
      }
    }
    pruneFeatheredCanvasCache(keepIds);
  }, [state.placedImages]);

  useEffect(() => {
    return () => {
      imageCacheRef.current.clear();
      inFlightImagesRef.current.clear();
      if (highlighterSnapshotCanvasRef.current) {
        highlighterSnapshotCanvasRef.current.width = 0;
        highlighterSnapshotCanvasRef.current.height = 0;
        highlighterSnapshotCanvasRef.current = null;
      }
      if (highlighterInkOverlayCanvasRef.current) {
        highlighterInkOverlayCanvasRef.current.width = 0;
        highlighterInkOverlayCanvasRef.current.height = 0;
        highlighterInkOverlayCanvasRef.current = null;
      }
      panSnapshotCacheRef.current.invalidate();
      if (viewportRafRef.current !== null) {
        cancelAnimationFrame(viewportRafRef.current);
        viewportRafRef.current = null;
      }
      if (viewportSettleTimerRef.current !== null) {
        window.clearTimeout(viewportSettleTimerRef.current);
        viewportSettleTimerRef.current = null;
      }
      if (panCacheIdleTimerRef.current !== null) {
        window.clearTimeout(panCacheIdleTimerRef.current);
        panCacheIdleTimerRef.current = null;
      }
      if (liveChannelRafRef.current !== null) {
        cancelAnimationFrame(liveChannelRafRef.current);
        liveChannelRafRef.current = null;
      }
      if (liveHighlighterRafRef.current !== null) {
        cancelAnimationFrame(liveHighlighterRafRef.current);
        liveHighlighterRafRef.current = null;
      }
    };
  }, []);

  const commitSettledViewport = useCallback((vpOverride?: { offsetX: number; offsetY: number; scale: number }) => {
    if (viewportSettleTimerRef.current !== null) {
      window.clearTimeout(viewportSettleTimerRef.current);
      viewportSettleTimerRef.current = null;
    }
    const next = vpOverride ?? viewportRef.current;
    const isNonPDF = !pdfDocRef.current;
    if (panCacheIdleTimerRef.current !== null) {
      window.clearTimeout(panCacheIdleTimerRef.current);
      panCacheIdleTimerRef.current = null;
    }
    const hadPanSnapshot = panSnapshotCacheRef.current.hasSnapshot;
    panSnapshotCacheRef.current.invalidate();
    if (isNonPDF && hadPanSnapshot) {
      paintCommittedRef.current(next, { interactivePan: false });
    }
    viewportRef.current = next;
    drawingStore.updateCurrentViewport(next);
    setViewport((prev) => {
      if (
        prev.offsetX === next.offsetX &&
        prev.offsetY === next.offsetY &&
        prev.scale === next.scale
      ) {
        const el = pdfOverlayContainerRef.current;
        if (el && el.style.transform) el.style.transform = '';
        return prev;
      }
      return { offsetX: next.offsetX, offsetY: next.offsetY, scale: next.scale };
    });
  }, []);

  const applyImperativeViewport = useCallback(
    (nextVp: { offsetX: number; offsetY: number; scale: number }, settleDelayMs = 110) => {
      if (panCacheIdleTimerRef.current !== null) {
        window.clearTimeout(panCacheIdleTimerRef.current);
        panCacheIdleTimerRef.current = null;
      }
      viewportRef.current = nextVp;
      drawingStore.updateCurrentViewport(nextVp);

      const s = drawingStore.getSnapshot();
      // Keep inline text editor DOM locked in sync if actively editing text
      if (s.isEditingText) {
        commitSettledViewport(nextVp);
        return;
      }

      const isInteractiveViewport =
        !s.currentStroke?.isHighlighter &&
        !drawingStore.liveSelectionTransform;

      // Immediately repaint Layers 1, 2 (overscanned snapshot during interactive pan/zoom), and 3 (skipped when idle)
      paintBgRef.current(nextVp);
      paintCommittedRef.current(nextVp, { interactivePan: isInteractiveViewport });
      const hasLiveContent =
        Boolean(s.currentStroke && !s.currentStroke.isHighlighter) ||
        Boolean(s.currentShape) ||
        Boolean(s.activeSnapTarget) ||
        Boolean(drawingStore.liveSelectionTransform) ||
        s.fillDrawPoints.length > 0 ||
        s.selectionBoundary.length > 0 ||
        s.selectionLasso.length > 0 ||
        s.selectedStrokeIds.length > 0 ||
        s.selectedFillIds.length > 0 ||
        s.selectedImageIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0 ||
        s.selectionMarqueeRect !== null ||
        s.activePDFRedactionDrag !== null ||
        s.selectedPDFRedactionId !== null ||
        s.selectedPDFLoupeId !== null ||
        (s.currentTool === 'eraser' && Boolean(eraserPointerCanvasRef.current)) ||
        (s.appSettings.showToolPointerShadow === true &&
          supportsToolPointerShadow(s.currentTool) &&
          Boolean(toolShadowPointerRef.current));
      if (hasLiveContent || liveCanvasHasContentRef.current) {
        paintLiveRef.current(nextVp);
      }

      // Apply GPU-composited CSS translate3d / scale to PDF overlay container relative to settled viewport
      const overlayEl = pdfOverlayContainerRef.current;
      if (overlayEl) {
        const sv = settledViewportRef.current;
        const safeSvScale = Math.max(sv.scale, 0.01);
        if (Math.abs(nextVp.scale - sv.scale) < 1e-6) {
          const dx = nextVp.offsetX - sv.offsetX;
          const dy = nextVp.offsetY - sv.offsetY;
          overlayEl.style.transformOrigin = '0 0';
          overlayEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
        } else {
          const ratio = nextVp.scale / safeSvScale;
          const tx = nextVp.offsetX - sv.offsetX * ratio;
          const ty = nextVp.offsetY - sv.offsetY * ratio;
          overlayEl.style.transformOrigin = '0 0';
          overlayEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${ratio})`;
        }
      }

      const sz = canvasSizeRef.current;
      if (sz.width > 0 && sz.height > 0) {
        const safeScale = Math.max(nextVp.scale, 0.01);
        drawingStore.reportViewport(
          {
            x: (sz.width / 2 - nextVp.offsetX) / safeScale,
            y: (sz.height / 2 - nextVp.offsetY) / safeScale,
          },
          safeScale
        );
      }
      syncCurrentPDFPageFromViewport(nextVp);

      // If visible PDF pages changed during a long scroll, sync React immediately so newly visible page text/forms mount
      const doc = pdfDocRef.current;
      if (doc && sz.width > 0 && sz.height > 0 && !isAnimatingJumpRef.current) {
        const safeScale = Math.max(nextVp.scale, 0.01);
        const visRect = {
          x: -nextVp.offsetX / safeScale,
          y: -nextVp.offsetY / safeScale,
          width: sz.width / safeScale,
          height: sz.height / safeScale,
        };
        const visKey = pdfVisiblePageIndices(doc, visRect, currentPDFPageRef.current).join(',');
        if (visKey !== settledVisiblePagesKeyRef.current) {
          commitSettledViewport(nextVp);
          return;
        }
      }

      if (settleDelayMs > 0) {
        if (viewportSettleTimerRef.current !== null) {
          window.clearTimeout(viewportSettleTimerRef.current);
        }
        viewportSettleTimerRef.current = window.setTimeout(() => {
          viewportSettleTimerRef.current = null;
          commitSettledViewport();
        }, settleDelayMs);
      }
    },
    [commitSettledViewport]
  );

  const scheduleInteractiveViewport = useCallback(
    (nextVp: { offsetX: number; offsetY: number; scale: number }, settleDelayMs = 110) => {
      viewportRef.current = nextVp;
      drawingStore.updateCurrentViewport(nextVp);
      if (viewportRafRef.current === null) {
        viewportRafRef.current = requestAnimationFrame(() => {
          viewportRafRef.current = null;
          applyImperativeViewport(viewportRef.current, settleDelayMs);
        });
      }
    },
    [applyImperativeViewport]
  );

  const applyInteractivePDFPan = (dx: number, dy: number) => {
    const doc = pdfDocRef.current;
    const v = viewportRef.current;
    if (!doc || doc.scrollMode === 'singlePage') {
      const next = clampViewportForMode({ offsetX: v.offsetX + dx, offsetY: v.offsetY + dy, scale: v.scale });
      scheduleInteractiveViewport(next);
      return;
    }
    const proposed = { offsetX: v.offsetX + dx, offsetY: v.offsetY + dy, scale: v.scale };
    const clamped = clampPDFViewport(doc, proposed, canvasSizeRef.current, currentPDFPageRef.current);
    if (doc.scrollMode === 'continuousHorizontal') {
      let nextX = clamped.offsetX;
      if (Math.abs(proposed.offsetX - clamped.offsetX) > 0.5) {
        const maxOverscroll = 120;
        const candidateX = v.offsetX + dx * 0.32;
        nextX = Math.min(Math.max(candidateX, clamped.offsetX - maxOverscroll), clamped.offsetX + maxOverscroll);
      }
      scheduleInteractiveViewport({ offsetX: nextX, offsetY: clamped.offsetY, scale: clamped.scale });
      return;
    }
    let nextY = clamped.offsetY;
    // Gentle elastic rubber-band overscroll on Y while keeping X strictly clamped
    if (Math.abs(proposed.offsetY - clamped.offsetY) > 0.5) {
      const maxOverscroll = 120;
      const candidateY = v.offsetY + dy * 0.32;
      nextY = Math.min(Math.max(candidateY, clamped.offsetY - maxOverscroll), clamped.offsetY + maxOverscroll);
    }
    scheduleInteractiveViewport({ offsetX: clamped.offsetX, offsetY: nextY, scale: clamped.scale });
  };

  const startScrollInertia = () => {
    stopScrollInertia();
    let { vx, vy } = panVelocityRef.current;
    const staleMs = performance.now() - panVelocityRef.current.lastTs;
    if (staleMs > 90) {
      vx = 0;
      vy = 0;
    }
    const speed = Math.hypot(vx, vy);
    const doc = pdfDocRef.current;
    const needsSpringBack = (() => {
      if (!doc) return false;
      const v = viewportRef.current;
      const clamped = clampPDFViewport(doc, v, canvasSizeRef.current, currentPDFPageRef.current);
      return Math.abs(v.offsetY - clamped.offsetY) > 0.5 || Math.abs(v.offsetX - clamped.offsetX) > 0.5;
    })();
    if (speed < 55 && !needsSpringBack) {
      if (doc) setClampedViewport((v) => v);
      return;
    }

    isPDFScrollingFastRef.current = speed > 900;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05);
      lastTime = now;

      const activeDoc = pdfDocRef.current;
      const cur = viewportRef.current;
      if (activeDoc) {
        const next = {
          offsetX: cur.offsetX + vx * dt,
          offsetY: cur.offsetY + vy * dt,
          scale: cur.scale,
        };
        const clamped = clampPDFViewport(activeDoc, next, canvasSizeRef.current, currentPDFPageRef.current);
        let nextX = clamped.offsetX;
        let nextY = clamped.offsetY;
        if (activeDoc.scrollMode === 'continuousHorizontal') {
          if (Math.abs(next.offsetY - clamped.offsetY) > 0.5) vy = 0;
          const overX = next.offsetX - clamped.offsetX;
          if (Math.abs(overX) > 0.5) {
            const springFactor = 1 - Math.exp(-16 * dt);
            nextX = next.offsetX - overX * springFactor;
            vx *= Math.pow(0.82, dt * 60);
            if (Math.abs(nextX - clamped.offsetX) < 0.8 && Math.abs(vx) < 35) {
              nextX = clamped.offsetX;
              vx = 0;
              vy = 0;
            }
          } else {
            const decay = Math.pow(0.998, dt * 1000);
            vx *= decay;
            vy *= decay;
          }
        } else {
          if (Math.abs(next.offsetX - clamped.offsetX) > 0.5) vx = 0;
          const overY = next.offsetY - clamped.offsetY;
          if (Math.abs(overY) > 0.5 && activeDoc.scrollMode !== 'singlePage') {
            const springFactor = 1 - Math.exp(-16 * dt);
            nextY = next.offsetY - overY * springFactor;
            vy *= Math.pow(0.82, dt * 60);
            if (Math.abs(nextY - clamped.offsetY) < 0.8 && Math.abs(vy) < 35) {
              nextY = clamped.offsetY;
              vx = 0;
              vy = 0;
            }
          } else {
            const decay = Math.pow(0.998, dt * 1000);
            vx *= decay;
            vy *= decay;
          }
        }

        const nextSpeed = Math.hypot(vx, vy);
        const wasFast = isPDFScrollingFastRef.current;
        isPDFScrollingFastRef.current = nextSpeed > 900;

        const nextVp = { offsetX: nextX, offsetY: nextY, scale: clamped.scale };
        applyImperativeViewport(nextVp, 0);

        if (
          nextSpeed < 22 &&
          Math.abs(nextX - clamped.offsetX) < 0.8 &&
          Math.abs(nextY - clamped.offsetY) < 0.8
        ) {
          inertiaRafRef.current = null;
          isPDFScrollingFastRef.current = false;
          const settled = clampPDFViewport(activeDoc, nextVp, canvasSizeRef.current, currentPDFPageRef.current);
          commitSettledViewport(settled);
          syncCurrentPDFPageFromViewport(settled);
          setPdfTileRevision((r) => r + 1);
          return;
        }
        if (wasFast && !isPDFScrollingFastRef.current) {
          setPdfTileRevision((r) => r + 1);
        }
      } else {
        const decay = Math.pow(0.998, dt * 1000);
        vx *= decay;
        vy *= decay;
        const nextVp = {
          offsetX: cur.offsetX + vx * dt,
          offsetY: cur.offsetY + vy * dt,
          scale: cur.scale,
        };
        applyImperativeViewport(nextVp, 0);
        if (Math.hypot(vx, vy) < 22) {
          inertiaRafRef.current = null;
          commitSettledViewport(nextVp);
          return;
        }
      }
      inertiaRafRef.current = requestAnimationFrame(step);
    };

    inertiaRafRef.current = requestAnimationFrame(step);
  };

  const clampViewportForMode = (
    next: { offsetX: number; offsetY: number; scale: number },
    pageIdxOverride?: number
  ) => {
    const doc = pdfDocRef.current;
    if (!doc) return next;
    return clampPDFViewport(
      doc,
      next,
      canvasSizeRef.current,
      pageIdxOverride ?? currentPDFPageRef.current
    );
  };

  const setClampedViewport = (
    updater:
      | { offsetX: number; offsetY: number; scale: number }
      | ((prev: { offsetX: number; offsetY: number; scale: number }) => {
          offsetX: number;
          offsetY: number;
          scale: number;
        })
  ) => {
    const prev = viewportRef.current;
    const candidate = typeof updater === 'function' ? updater(prev) : updater;
    const clamped = clampViewportForMode(candidate);
    commitSettledViewport(clamped);
  };

  // Manage shared lazy PDFPageTileCache, PDFTextIndex & Form Widgets lifecycle
  const pdfDataKey = state.pdfDocument?.pdfDataBase64 ?? null;
  useEffect(() => {
    if (!pdfDataKey) {
      pdfCacheRef.current = null;
      pdfInitializedKeyRef.current = null;
      setPdfTextIndex(null);
      setPdfFormWidgets([]);
      return;
    }
    let cancelled = false;
    const cache = acquireSharedPDFTileCache(pdfDataKey);
    const textIdx = acquireSharedPDFTextIndex(pdfDataKey);
    pdfCacheRef.current = cache;
    setPdfTextIndex(textIdx);
    setPdfTileRevision((r) => r + 1);
    void import('../engine/pdfFormsAndSecurity')
      .then(({ extractPDFFormWidgets }) => extractPDFFormWidgets(pdfDataKey))
      .then((widgets) => {
        if (!cancelled) setPdfFormWidgets(widgets);
      });
    return () => {
      cancelled = true;
      if (pdfRenderDebounceRef.current !== null) {
        window.clearTimeout(pdfRenderDebounceRef.current);
        pdfRenderDebounceRef.current = null;
      }
      pdfCacheRef.current = null;
      clearSmartInvertTileCache();
      setPdfTextIndex(null);
      setPdfFormWidgets([]);
      releaseSharedPDFTileCache(pdfDataKey);
      releaseSharedPDFTextIndex(pdfDataKey);
    };
  }, [pdfDataKey]);

  const lastCursorRef = useRef<string>('default');
  const applyCursor = (next: string) => {
    if (lastCursorRef.current === next) return;
    lastCursorRef.current = next;
    if (containerRef.current) {
      containerRef.current.style.cursor = next;
    }
  };

  const isPDFReadingMode = Boolean(state.pdfDocument && !state.isPDFAnnotationMode);
  const defaultToolCursor = useMemo(() => {
    if (state.activePDFOverlayTool !== 'none') return 'crosshair';
    if (isPDFReadingMode) return 'grab';
    switch (state.currentTool) {
      case 'shape':
        return 'crosshair';
      case 'text':
        return 'text';
      case 'pointer':
      case 'select':
      case 'pen':
      case 'sharpie':
      case 'highlighter':
      case 'eraser':
      case 'fill':
        return 'default';
    }
  }, [state.currentTool, state.activePDFOverlayTool, isPDFReadingMode]);

  const defaultToolCursorRef = useRef(defaultToolCursor);
  defaultToolCursorRef.current = defaultToolCursor;

  useEffect(() => {
    if (!isPanning.current && !spaceHeld.current) {
      applyCursor(defaultToolCursor);
    }
  }, [defaultToolCursor]);

  const activePointerId = useRef<number | null>(null);
  const activePointerTypeRef = useRef<string | null>(null);
  const isPanning = useRef(false);
  const spaceHeld = useRef(false);
  const lastPanPos = useRef<Point>({ x: 0, y: 0 });
  const panStartViewportRef = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const panStartClientPosRef = useRef<Point>({ x: 0, y: 0 });
  const panMovedPastDeadzoneRef = useRef(true);
  const isPenActiveRef = useRef(false);
  const lastPenEndTimeRef = useRef(0);
  const activeTouchStartTimeRef = useRef(0);
  const ignoredTouchIdsRef = useRef<Set<number>>(new Set());
  const touchPoints = useRef<Map<number, Point>>(new Map());
  const lastPinchDist = useRef<number | null>(null);
  const lastPinchCenter = useRef<Point | null>(null);
  const pinchInitialDistRef = useRef<number | null>(null);
  const pinchZoomAttemptedRef = useRef(false);
  const resetPinchGestureState = useCallback(() => {
    lastPinchDist.current = null;
    lastPinchCenter.current = null;
    pinchInitialDistRef.current = null;
    pinchZoomAttemptedRef.current = false;
  }, []);
  const shapeHoldTimer = useRef<number | null>(null);
  const shapeHoldAnchor = useRef<Point>({ x: 0, y: 0 });
  const lastSelectTapRef = useRef(0);
  const lastTextTapRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const lastShapeTapRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const lastEmptyTapRef = useRef(0);
  const animRafRef = useRef<number | null>(null);
  const dashPhaseRef = useRef(0);

  // Track canvas container size (+ auto-collapse PDF sidebar when horizontal window shrink eliminates right page margin)
  useEffect(() => {
    if (!stageSlice.appSettings.showToolPointerShadow && toolShadowPointerRef.current !== null) {
      toolShadowPointerRef.current = null;
      paintLiveRef.current(viewportRef.current);
    }
  }, [stageSlice.appSettings.showToolPointerShadow]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateRect = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        containerRectRef.current = el.getBoundingClientRect();
      }
    };
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        containerRectRef.current = el.getBoundingClientRect();
        const nextSize = { width: el.clientWidth, height: el.clientHeight };
        canvasSizeRef.current = nextSize;
        setCanvasSize(nextSize);
        setHasMeasuredSize(true);

        const outerW = typeof window !== 'undefined' ? window.innerWidth : 0;
        const prevOuterW = prevOuterWidthRef.current;
        prevOuterWidthRef.current = outerW;

        const doc = pdfDocRef.current;
        if (
          doc &&
          showPDFSidebarRef.current &&
          shouldAutoCollapsePDFSidebarOnHorizontalShrink({
            doc,
            pageIndex: currentPDFPageRef.current,
            zoomMode: pdfZoomModeRef.current,
            isZoomLocked: pdfZoomLockedRef.current,
            currentViewport: viewportRef.current,
            prevOuterWidth: prevOuterW,
            newOuterWidth: outerW,
            newCanvasSize: nextSize,
          })
        ) {
          onAutoCollapsePDFSidebarRef.current?.();
        }
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', updateRect, { passive: true });
    window.addEventListener('scroll', updateRect, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect);
    };
  }, []);

  // Spacebar panning support
  useEffect(() => {
    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') {
        return true;
      }
      if (target.isContentEditable) return true;
      return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
    };
    const onDown = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !isInteractiveTarget(e.target)
      ) {
        spaceHeld.current = true;
        applyCursor('grab');
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceHeld.current = false;
        if (!isPanning.current) applyCursor(defaultToolCursorRef.current);
      }
    };
    const onBlur = () => {
      spaceHeld.current = false;
      isPenActiveRef.current = false;
      touchPoints.current.clear();
      ignoredTouchIdsRef.current.clear();
      resetPinchGestureState();
      if (activePointerId.current !== null || isPanning.current) {
        abortActiveGesture(false);
      }
      applyCursor(defaultToolCursorRef.current);
    };
    const onVisibilityChange = () => {
      if (document.hidden) onBlur();
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // Report viewport center & scale to store (+ continuous PDF page tracking & last-location persistence)
  useEffect(() => {
    if (!hasMeasuredSize) return;
    const safeScale = Math.max(viewport.scale, 0.01);
    const center = {
      x: (canvasSize.width / 2 - viewport.offsetX) / safeScale,
      y: (canvasSize.height / 2 - viewport.offsetY) / safeScale,
    };
    drawingStore.reportViewport(center, safeScale);
    syncCurrentPDFPageFromViewport(viewport);

    if (canRecordLocationRef.current && boardIdRef.current) {
      const doc = pdfDocRef.current;
      if (doc) {
        scheduleSaveFileLastLocation(boardIdRef.current, {
          kind: 'pdf',
          pageIndex: currentPDFPageRef.current,
          centerX: center.x,
          centerY: center.y,
          scale: safeScale,
          scrollMode: doc.scrollMode,
          zoomMode: pdfZoomModeRef.current,
          updatedAt: Date.now(),
        });
      } else {
        scheduleSaveFileLastLocation(boardIdRef.current, {
          kind: 'canvas',
          centerX: center.x,
          centerY: center.y,
          scale: safeScale,
          updatedAt: Date.now(),
        });
      }
    }
  }, [viewport, canvasSize, hasMeasuredSize, state.pdfZoomMode, state.pdfDocument?.scrollMode]);

  // Synchronously persist final viewport location on unmount, pagehide, or tab close
  useEffect(() => {
    const persistFinalLocation = () => {
      const id = boardIdRef.current;
      if (!id || !canRecordLocationRef.current || !hasMeasuredSizeRef.current) return;
      const vp = viewportRef.current;
      const sz = canvasSizeRef.current;
      if (sz.width <= 0 || sz.height <= 0) return;
      const safeScale = Math.max(vp.scale, 0.01);
      const centerX = (sz.width / 2 - vp.offsetX) / safeScale;
      const centerY = (sz.height / 2 - vp.offsetY) / safeScale;
      const doc = pdfDocRef.current;
      if (doc) {
        saveFileLastLocation(id, {
          kind: 'pdf',
          pageIndex: currentPDFPageRef.current,
          centerX,
          centerY,
          scale: safeScale,
          scrollMode: doc.scrollMode,
          zoomMode: pdfZoomModeRef.current,
          updatedAt: Date.now(),
        });
      } else {
        saveFileLastLocation(id, {
          kind: 'canvas',
          centerX,
          centerY,
          scale: safeScale,
          updatedAt: Date.now(),
        });
      }
    };

    window.addEventListener('pagehide', persistFinalLocation);
    window.addEventListener('beforeunload', persistFinalLocation);
    return () => {
      window.removeEventListener('pagehide', persistFinalLocation);
      window.removeEventListener('beforeunload', persistFinalLocation);
      persistFinalLocation();
    };
  }, []);

  // Re-clamp viewport when container resizes in PDF mode
  useEffect(() => {
    if (!hasMeasuredSize || !state.pdfDocument) return;
    setViewport((prev) => clampPDFViewport(state.pdfDocument!, prev, canvasSize, currentPDFPageRef.current));
  }, [canvasSize, hasMeasuredSize, state.pdfDocument?.scrollMode]);

  // Smooth animate viewport to target viewport or center & scale
  const animateToViewport = (
    target: { offsetX: number; offsetY: number; scale: number },
    immediate = false
  ) => {
    if (animRafRef.current !== null) cancelAnimationFrame(animRafRef.current);
    const clampedTarget = clampViewportForMode(target);
    if (immediate) {
      isAnimatingJumpRef.current = false;
      setViewport(clampedTarget);
      return;
    }
    const start = { ...viewportRef.current };
    const t0 = performance.now();
    const duration = 300;
    isAnimatingJumpRef.current = true;

    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      const nextVp = {
        offsetX: start.offsetX + (clampedTarget.offsetX - start.offsetX) * ease,
        offsetY: start.offsetY + (clampedTarget.offsetY - start.offsetY) * ease,
        scale: start.scale + (clampedTarget.scale - start.scale) * ease,
      };
      if (p < 1) {
        applyImperativeViewport(nextVp, 0);
        animRafRef.current = requestAnimationFrame(step);
      } else {
        animRafRef.current = null;
        isAnimatingJumpRef.current = false;
        commitSettledViewport(clampedTarget);
      }
    };
    animRafRef.current = requestAnimationFrame(step);
  };

  const animateTo = (targetCenter: Point, targetScale: number, immediate = false) => {
    const maxS = pdfDocRef.current ? PDF_MAX_SCALE : 8;
    const clampedScale = Math.min(Math.max(targetScale, 0.15), maxS);
    const sz = canvasSizeRef.current;
    animateToViewport(
      {
        offsetX: sz.width / 2 - targetCenter.x * clampedScale,
        offsetY: sz.height / 2 - targetCenter.y * clampedScale,
        scale: clampedScale,
      },
      immediate
    );
  };

  // Handle explicit toolbar PDF zoom in/out steps
  useEffect(() => {
    const doc = state.pdfDocument;
    const step = state.pendingPDFZoomStep;
    if (!hasMeasuredSize || !doc || !step) return;
    drawingStore.consumePendingPDFZoomStep();
    if (state.isPDFZoomLocked || pdfZoomLockedRef.current) return;
    stopScrollInertia();
    const cur = viewportRef.current;
    const sz = canvasSizeRef.current;
    const oldScale = Math.max(cur.scale, 0.01);
    const nextScale = Math.min(Math.max(oldScale * step.factor, 0.15), PDF_MAX_SCALE);
    const ratio = nextScale / oldScale;
    const mx = sz.width / 2;
    const my = sz.height / 2;
    const target = clampPDFViewport(
      doc,
      {
        offsetX: mx - (mx - cur.offsetX) * ratio,
        offsetY: my - (my - cur.offsetY) * ratio,
        scale: nextScale,
      },
      sz,
      currentPDFPageRef.current
    );
    animateToViewport(target, false);
  }, [hasMeasuredSize, state.pdfDocument, state.pendingPDFZoomStep, state.isPDFZoomLocked]);

  // Handle Fit Width / Fit Height / Free Zoom mode toggles
  useEffect(() => {
    const doc = state.pdfDocument;
    const req = state.pendingPDFZoomModeApply;
    if (!hasMeasuredSize || !doc || !req) return;
    drawingStore.consumePendingPDFZoomModeApply();
    if (state.isPDFZoomLocked || pdfZoomLockedRef.current) return;
    stopScrollInertia();
    const target = pdfViewportForZoomMode(
      doc,
      req.mode,
      currentPDFPageRef.current,
      canvasSizeRef.current,
      viewportRef.current
    );
    animateToViewport(target, false);
  }, [hasMeasuredSize, state.pdfDocument, state.pendingPDFZoomModeApply, state.isPDFZoomLocked]);

  // Re-apply Fit Width / Fit Height smoothly on viewport resize (disabled while PDF Zoom Lock is active)
  useEffect(() => {
    const doc = state.pdfDocument;
    if (
      !hasMeasuredSize ||
      !doc ||
      pdfInitializedKeyRef.current !== doc.pdfDataBase64 ||
      state.pdfZoomMode === 'free' ||
      pdfZoomLockedRef.current
    ) {
      return;
    }
    const target = pdfViewportForZoomMode(
      doc,
      state.pdfZoomMode,
      currentPDFPageRef.current,
      canvasSize,
      viewportRef.current
    );
    setViewport(target);
  }, [canvasSize.width, canvasSize.height]);

  // Handle arrow-key viewport pan deltas (continuous PDF scroll & Tissue canvas pan)
  useEffect(() => {
    const pan = state.pendingViewportPan;
    if (!pan) return;
    drawingStore.consumePendingViewportPan();
    stopScrollInertia();
    setClampedViewport((v) => ({
      ...v,
      offsetX: v.offsetX + pan.dx,
      offsetY: v.offsetY + pan.dy,
    }));
  }, [state.pendingViewportPan]);

  // Handle PDF initial fit, page jumps, and scroll-mode toggles
  useEffect(() => {
    const doc = state.pdfDocument;
    if (!hasMeasuredSize || !doc || doc.pageSizes.length === 0) return;

    const isFirstInit = pdfInitializedKeyRef.current !== doc.pdfDataBase64;
    if (state.pendingPDFPageJump) {
      const jump = state.pendingPDFPageJump;
      drawingStore.consumePendingPDFPageJump();
      pdfInitializedKeyRef.current = doc.pdfDataBase64;
      if (jump.restoreCenter) {
        const restored = computeRestoredPDFViewport({
          doc,
          saved: {
            pageIndex: jump.pageIndex,
            ...jump.restoreCenter,
          },
          canvasSize: canvasSizeRef.current,
          fallbackZoomMode: state.pdfZoomMode,
        });
        currentPDFPageRef.current = restored.pageIndex;
        drawingStore.setCurrentPDFPageIndex(restored.pageIndex);
        animateToViewport(restored.viewport, true);
        canRecordLocationRef.current = true;
      } else if (jump.restoreViewport && jump.restoreViewport.scale > 0.05) {
        const curScale = Math.max(viewportRef.current.scale, 0.15);
        const sz = canvasSizeRef.current;
        const restoreTarget =
          !isFirstInit && pdfZoomLockedRef.current
            ? (() => {
                const centerX = (sz.width / 2 - jump.restoreViewport!.offsetX) / jump.restoreViewport!.scale;
                const centerY = (sz.height / 2 - jump.restoreViewport!.offsetY) / jump.restoreViewport!.scale;
                return {
                  offsetX: sz.width / 2 - centerX * curScale,
                  offsetY: sz.height / 2 - centerY * curScale,
                  scale: curScale,
                };
              })()
            : jump.restoreViewport;
        const clamped = clampPDFViewport(
          doc,
          restoreTarget,
          sz,
          jump.pageIndex
        );
        animateToViewport(clamped, isFirstInit || doc.scrollMode === 'singlePage');
        canRecordLocationRef.current = true;
      } else if ((jump.fit || doc.scrollMode === 'singlePage') && (isFirstInit || !pdfZoomLockedRef.current)) {
        const fitted = isFirstInit
          ? pdfViewportForZoomMode(doc, state.pdfZoomMode, jump.pageIndex, canvasSizeRef.current)
          : pdfFitPageViewport(doc, jump.pageIndex, canvasSizeRef.current);
        animateToViewport(fitted, isFirstInit);
        canRecordLocationRef.current = true;
      } else {
        const pr = pdfSpreadRect(doc, jump.pageIndex);
        const curScale = Math.max(viewportRef.current.scale, 0.15);
        const sz = canvasSizeRef.current;
        const marginTop = Math.min(84, sz.height * 0.14);
        const offsetY =
          doc.scrollMode === 'singlePage' || doc.scrollMode === 'continuousHorizontal'
            ? sz.height / 2 - (pr.y + pr.height / 2) * curScale
            : marginTop - pr.y * curScale;
        const target = clampPDFViewport(
          doc,
          {
            offsetX: sz.width / 2 - (pr.x + pr.width / 2) * curScale,
            offsetY,
            scale: curScale,
          },
          sz,
          jump.pageIndex
        );
        animateToViewport(target, isFirstInit || doc.scrollMode === 'singlePage');
        canRecordLocationRef.current = true;
      }
    } else if (isFirstInit) {
      pdfInitializedKeyRef.current = doc.pdfDataBase64;
      const fitted = pdfViewportForZoomMode(
        doc,
        state.pdfZoomMode,
        state.currentPDFPageIndex,
        canvasSizeRef.current
      );
      animateToViewport(fitted, true);
      canRecordLocationRef.current = true;
    }
  }, [hasMeasuredSize, state.pdfDocument, state.pendingPDFPageJump]);

  // Respond to store navigation flags (Scene jump, Recenter, Fit All, Reset Zoom)
  useEffect(() => {
    if (!hasMeasuredSize || !state.pendingSceneNavigation) return;
    const sc = state.pendingSceneNavigation;
    drawingStore.consumePendingSceneNavigation();
    animateTo({ x: sc.centerX, y: sc.centerY }, sc.scale, Boolean(sc.immediate));
    canRecordLocationRef.current = true;
  }, [state.pendingSceneNavigation, hasMeasuredSize]);

  // Enable canvas location recording once measured if no initial scene/recenter jump is pending
  useEffect(() => {
    if (!hasMeasuredSize || state.pdfDocument) return;
    if (!state.pendingSceneNavigation && !state.needsRecenter) {
      canRecordLocationRef.current = true;
    }
  }, [hasMeasuredSize, state.pdfDocument, state.pendingSceneNavigation, state.needsRecenter]);

  const syncInlineEditorState = (el: HTMLDivElement) => {
    const snap = drawingStore.getSnapshot();
    const { fmt, hasRangeSelection } = readEditorRichState(el, snap.editingTextIsBold);
    drawingStore.setActiveRichTextState(fmt);
    drawingStore.setEditingTextSelection(0, hasRangeSelection ? 1 : 0);
  };

  const applyRichCommandAndSync = (cmd: RichTextFormatCommand) => {
    const el = inlineTextRef.current;
    if (!el) return;
    const snap = drawingStore.getSnapshot();
    executeRichTextCommand(el, cmd, drawingStore.textPresets, snap.editingTextIsBold);
    const md = editableDomToMarkdown(el, snap.editingTextIsBold);
    drawingStore.setEditingTextDraft(md);
    syncInlineEditorState(el);
  };

  // Initialize WYSIWYG rich HTML and focus whenever a text editing session opens
  useEffect(() => {
    if (!state.isEditingText) {
      drawingStore.setActiveRichTextState({
        isBold: false,
        isItalic: false,
        isUnderline: false,
        isStrikethrough: false,
        isCode: false,
        isSuperscript: false,
        isSubscript: false,
      });
      return;
    }
    const el = inlineTextRef.current;
    if (!el) return;
    const snap = drawingStore.getSnapshot();
    el.innerHTML = markdownToEditableHtml(
      snap.editingTextDraft,
      drawingStore.textPresets,
      snap.editingTextIsBold
    );
    el.focus();
    const sel = window.getSelection();
    if (sel) {
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    syncInlineEditorState(el);
  }, [state.isEditingText, state.editingTextId]);

  // Execute toolbar-dispatched WYSIWYG rich-text formatting commands
  useEffect(() => {
    if (!state.isEditingText || !state.pendingRichTextCommand) return;
    if (state.pendingRichTextCommand.id === lastRichCmdIdRef.current) return;
    lastRichCmdIdRef.current = state.pendingRichTextCommand.id;
    applyRichCommandAndSync(state.pendingRichTextCommand.command);
  }, [state.isEditingText, state.pendingRichTextCommand]);

  // Keep toolbar active formatting state in sync as user moves caret or selects text
  useEffect(() => {
    if (!state.isEditingText) return;
    const handleSelectionChange = () => {
      const el = inlineTextRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || !sel.anchorNode || !el.contains(sel.anchorNode)) return;
      syncInlineEditorState(el);
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
    };
  }, [state.isEditingText]);

  useEffect(() => {
    if (!hasMeasuredSize || !state.needsRecenter) return;
    drawingStore.consumeRecenter();
    const box = boundingBox(state.strokes, state.placedImages, state.fills, 60, state.shapes, state.textLabels);
    if (box) {
      animateTo({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 1);
    } else if (state.scenes.length > 0) {
      animateTo({ x: state.scenes[0].centerX, y: state.scenes[0].centerY }, state.scenes[0].scale);
    } else {
      animateTo({ x: 0, y: 0 }, 1);
    }
    canRecordLocationRef.current = true;
  }, [state.needsRecenter, hasMeasuredSize]);

  useEffect(() => {
    if (!hasMeasuredSize || !state.needsFitToContent) return;
    drawingStore.consumeFitToContent();
    if (pdfZoomLockedRef.current) return;
    const box = boundingBox(state.strokes, state.placedImages, state.fills, 60, state.shapes, state.textLabels);
    if (box) {
      const sz = canvasSizeRef.current;
      const fitScale = Math.min(sz.width / box.width, sz.height / box.height, 2);
      animateTo({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, Math.max(fitScale, 0.2));
    } else if (state.scenes.length > 0) {
      animateTo({ x: state.scenes[0].centerX, y: state.scenes[0].centerY }, state.scenes[0].scale);
    } else {
      animateTo({ x: 0, y: 0 }, 1);
    }
  }, [state.needsFitToContent, hasMeasuredSize]);

  useEffect(() => {
    if (state.needsResetZoom) {
      drawingStore.consumeResetZoom();
      if (pdfZoomLockedRef.current) return;
      animateTo(state.currentViewportCenter, 1);
    }
  }, [state.needsResetZoom]);

  // Layer 1: Background Grid (or Desk Backdrop in PDF mode)
  const paintBackgroundCanvas = useCallback(
    (vp: { offsetX: number; offsetY: number; scale: number }) => {
      const canvas = bgCanvasRef.current;
      if (!canvas) return;
      const sz = canvasSizeRef.current;
      const s = drawingStore.getSnapshot();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(sz.width * dpr));
      const h = Math.max(1, Math.round(sz.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, sz.width, sz.height);
      if (s.pdfDocument) {
        drawPDFDeskBackdrop(ctx, sz.width, sz.height, s.appSettings.isDarkMode);
      } else {
        drawBackgroundGrid(
          ctx,
          sz.width,
          sz.height,
          s.appSettings.canvasBackground,
          s.appSettings.isDarkMode,
          s.appSettings.isWarmPaper,
          vp.offsetX,
          vp.offsetY,
          vp.scale,
          s.appSettings.canvasBackgroundSize ?? 40
        );
      }
    },
    []
  );
  paintBgRef.current = paintBackgroundCanvas;

  useEffect(() => {
    paintBackgroundCanvas(viewportRef.current);
  }, [
    paintBackgroundCanvas,
    canvasSize,
    viewport,
    state.pdfDocument,
    state.appSettings.canvasBackground,
    state.appSettings.canvasBackgroundSize,
    state.appSettings.isDarkMode,
    state.appSettings.isWarmPaper,
  ]);

  const lookupCachedImage = useCallback((img: (typeof state.placedImages)[number]) => {
    const cached = imageCacheRef.current.get(img.id);
    if (cached) return cached;
    if (inFlightImagesRef.current.has(img.id)) return null;
    inFlightImagesRef.current.add(img.id);
    loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64))
      .then((el) => {
        inFlightImagesRef.current.delete(img.id);
        imageCacheRef.current.set(img.id, el);
        paintCommittedRef.current(viewportRef.current);
      })
      .catch(() => {
        inFlightImagesRef.current.delete(img.id);
      });
    return null;
  }, []);

  // Layer 2 Fast-Path: Blit frozen backing snapshot + composite trailing same-opacity highlighter batch + live stroke
  const paintLiveHighlighterFrame = useCallback(() => {
    const s = drawingStore.getSnapshot();
    const liveH = s.currentStroke?.isHighlighter ? s.currentStroke : null;
    if (!liveH) return;
    const canvas = committedCanvasRef.current;
    const snapCanvas = highlighterSnapshotCanvasRef.current;
    const meta = highlighterBackingMetaRef.current;
    if (!canvas || !snapCanvas || !meta) {
      paintCommittedRef.current(viewportRef.current);
      return;
    }
    const vp = viewportRef.current;
    const safeScale = Math.max(vp.scale, 0.01);
    const dpr = window.devicePixelRatio || 1;
    const sz = canvasSizeRef.current;
    const w = Math.max(1, Math.round(sz.width * dpr));
    const h = Math.max(1, Math.round(sz.height * dpr));
    if (
      meta.width !== w ||
      meta.height !== h ||
      meta.offsetX !== vp.offsetX ||
      meta.offsetY !== vp.offsetY ||
      meta.scale !== safeScale
    ) {
      paintCommittedRef.current(vp);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(snapCanvas, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(vp.offsetX, vp.offsetY);
    ctx.scale(safeScale, safeScale);

    if (meta.pageRect) {
      ctx.beginPath();
      ctx.rect(meta.pageRect.x, meta.pageRect.y, meta.pageRect.width, meta.pageRect.height);
      ctx.clip();
    }

    const pdfDoc = s.pdfDocument;
    drawHighlighterBatch(
      ctx,
      [...meta.trailingStrokes, liveH],
      drawingStore.penPresets,
      drawingStore.sharpiePresets,
      drawingStore.highlighterPresets,
      pdfDoc ? pdfDoc.appearance === 'smartInvert' : s.appSettings.isDarkMode,
      {
        pdfAppearance: pdfDoc ? pdfDoc.appearance : undefined,
      }
    );
    const inkOverlay = highlighterInkOverlayCanvasRef.current;
    if (meta.hasInkOverlay && inkOverlay) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(inkOverlay, 0, 0);
    }
    ctx.restore();
  }, []);
  paintLiveHighlighterFrameRef.current = paintLiveHighlighterFrame;

  // Layer 2: Committed Strokes, Fills & Placed Images (plus Bounded PDF Pages when active)
  const paintCommittedCanvas = useCallback(
    (vp: { offsetX: number; offsetY: number; scale: number }, opts?: { interactivePan?: boolean }) => {
      const canvas = committedCanvasRef.current;
      if (!canvas) return;
      const sz = canvasSizeRef.current;
      const s = drawingStore.getSnapshot();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(sz.width * dpr));
      const h = Math.max(1, Math.round(sz.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const safeScale = Math.max(vp.scale, 0.01);
      const liveHighlighterStroke = s.currentStroke?.isHighlighter ? s.currentStroke : null;
      const liveTransform = drawingStore.liveSelectionTransform;
      const pdfDoc = s.pdfDocument;

      // Adaptive fast-path: light/medium non-PDF boards draw razor-sharp live vectors on every
      // frame, while dense scenes and PDFs blit from an overscanned offscreen snapshot.
      const pad = 60 / safeScale;
      const visibleRect = {
        x: -vp.offsetX / safeScale - pad,
        y: -vp.offsetY / safeScale - pad,
        width: sz.width / safeScale + pad * 2,
        height: sz.height / safeScale + pad * 2,
      };
      const baseCanUseSnapshot =
        !liveHighlighterStroke &&
        !liveTransform &&
        !s.isEditingText &&
        sz.width > 0 &&
        sz.height > 0;
      const shouldUseSnapshot = (() => {
        if (!baseCanUseSnapshot) return false;
        if (pdfDoc) return true;
        if (opts?.interactivePan && panSnapshotCacheRef.current.hasSnapshot) return true;
        drawingStore.spatialGrid.sync(s.strokes);
        const visibleIndices = drawingStore.spatialGrid.queryIndices(visibleRect);
        let visiblePointCount = 0;
        for (const idx of visibleIndices) {
          visiblePointCount += s.strokes[idx].points.length;
          if (visiblePointCount >= 3000) break;
        }
        return shouldUsePanSnapshot({
          visibleStrokeCount: visibleIndices.length,
          shapeCount: s.shapes.length,
          fillCount: s.fills.length,
          imageCount: s.placedImages.length,
          textCount: s.textLabels.length,
          isPDFMode: Boolean(pdfDoc),
          visiblePointCount,
        });
      })();
      const canUsePanSnapshot = baseCanUseSnapshot && shouldUseSnapshot;
      const cache = panSnapshotCacheRef.current;
      const viewportSnapshotSig = canUsePanSnapshot
        ? [
            s.committedRevision,
            pdfTileRevision,
            s.currentPDFPageIndex,
            s.appSettings.isDarkMode ? 1 : 0,
            s.appSettings.isWarmPaper ? 1 : 0,
            s.appSettings.showPDFPageShadow !== false ? 1 : 0,
            pdfDoc ? `${pdfDoc.scrollMode}|${pdfDoc.appearance}|${pdfDoc.pageSizes.length}` : 'wb',
            s.pdfSearchMatches.length,
            s.pdfActiveSearchMatchIndex,
            Math.round(sz.width),
            Math.round(sz.height),
            Math.round(dpr * 100),
          ].join('|')
        : '';
      const hasWarmOneToOneSnapshot =
        canUsePanSnapshot &&
        !pdfDoc &&
        cache.hasSnapshot &&
        cache.currentLayout !== null &&
        Math.abs(cache.currentLayout.effectiveDpr - dpr) < 1e-3 &&
        Math.abs(cache.currentAnchorScale - safeScale) < 1e-6 &&
        cache.isValidFor(viewportSnapshotSig, vp.offsetX, vp.offsetY, safeScale);

      if (canUsePanSnapshot && (opts?.interactivePan || hasWarmOneToOneSnapshot)) {
        if (
          cache.isValidForViewport(
            viewportSnapshotSig,
            vp.offsetX,
            vp.offsetY,
            safeScale,
            sz.width,
            sz.height
          )
        ) {
          if (cache.blitViewportTo(ctx, w, h, dpr, vp.offsetX, vp.offsetY, safeScale)) {
            return;
          }
        }
        const prepared = opts?.interactivePan
          ? cache.prepareCanvas(
              viewportSnapshotSig,
              vp.offsetX,
              vp.offsetY,
              safeScale,
              sz.width,
              sz.height,
              dpr
            )
          : null;
        if (prepared) {
          const snapCtx = prepared.canvas.getContext('2d');
          if (snapCtx) {
            const { layout } = prepared;
            const snapVp = {
              offsetX: vp.offsetX + layout.marginX,
              offsetY: vp.offsetY + layout.marginY,
              scale: safeScale,
            };
            const snapSize = {
              width: layout.pixelWidth / layout.effectiveDpr,
              height: layout.pixelHeight / layout.effectiveDpr,
            };
            snapCtx.setTransform(layout.effectiveDpr, 0, 0, layout.effectiveDpr, 0, 0);
            snapCtx.clearRect(0, 0, snapSize.width, snapSize.height);
            const snapPad = 60 / safeScale;
            const snapVisibleRect = {
              x: -snapVp.offsetX / safeScale - snapPad,
              y: -snapVp.offsetY / safeScale - snapPad,
              width: snapSize.width / safeScale + snapPad * 2,
              height: snapSize.height / safeScale + snapPad * 2,
            };
            snapCtx.save();
            snapCtx.translate(snapVp.offsetX, snapVp.offsetY);
            snapCtx.scale(safeScale, safeScale);
            const pPresets = drawingStore.penPresets;
            const shPresets = drawingStore.sharpiePresets;
            const hlPresets = drawingStore.highlighterPresets;
            const flPresets = drawingStore.fillPresets;
            const shpPresets = drawingStore.shapePresets;
            const txPresets = drawingStore.textPresets;
            if (pdfDoc && pdfDoc.pageSizes.length > 0) {
              const visiblePages = pdfVisiblePageIndices(pdfDoc, snapVisibleRect, s.currentPDFPageIndex);
              const tileCache = pdfCacheRef.current;
              const pageBgCss = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';
              drawingStore.spatialGrid.sync(s.strokes);
              for (const pageIdx of visiblePages) {
                const pr = pdfPageRect(pdfDoc, pageIdx);
                if (pr.width <= 0 || pr.height <= 0) continue;
                drawPDFPageBackdropSheet(
                  snapCtx,
                  pr,
                  safeScale,
                  pageBgCss,
                  s.appSettings.showPDFPageShadow !== false,
                  s.appSettings.isDarkMode
                );
                const tile = tileCache ? tileCache.getBestCachedTile(pageIdx, safeScale) : null;
                if (tile) {
                  if (pdfDoc.appearance === 'smartInvert') {
                    const inverted = getSmartInvertedTileCanvas(tile.canvas);
                    if (inverted) {
                      snapCtx.drawImage(inverted, pr.x, pr.y, pr.width, pr.height);
                    } else {
                      snapCtx.save();
                      snapCtx.filter = 'invert(0.92) hue-rotate(180deg)';
                      snapCtx.drawImage(tile.canvas, pr.x, pr.y, pr.width, pr.height);
                      snapCtx.restore();
                    }
                  } else {
                    snapCtx.drawImage(tile.canvas, pr.x, pr.y, pr.width, pr.height);
                  }
                } else if (tileCache) {
                  tileCache.requestRender(pageIdx, safeScale, () => {
                    setPdfTileRevision((r) => r + 1);
                  });
                }
                if (pdfDoc.appearance === 'dim') {
                  snapCtx.fillStyle = 'rgba(0, 0, 0, 0.14)';
                  snapCtx.fillRect(pr.x, pr.y, pr.width, pr.height);
                }
                snapCtx.save();
                snapCtx.strokeStyle = s.appSettings.isDarkMode
                  ? 'rgba(255, 255, 255, 0.12)'
                  : 'rgba(0, 0, 0, 0.08)';
                snapCtx.lineWidth = 1 / safeScale;
                snapCtx.strokeRect(pr.x, pr.y, pr.width, pr.height);
                snapCtx.restore();
                snapCtx.save();
                snapCtx.beginPath();
                snapCtx.rect(pr.x, pr.y, pr.width, pr.height);
                snapCtx.clip();
                if (pdfDoc.textMarkups && pdfDoc.textMarkups.length > 0) {
                  drawPDFTextMarkups(snapCtx, pdfDoc.textMarkups, pageIdx, pr, pdfDoc.appearance);
                }
                if (s.pdfSearchMatches.length > 0) {
                  const activeMatchId = s.pdfSearchMatches[s.pdfActiveSearchMatchIndex]?.id ?? null;
                  drawPDFSearchHighlights(snapCtx, s.pdfSearchMatches, activeMatchId, pageIdx, pr);
                }
                const pageStrokeIndices = drawingStore.spatialGrid.queryIndices(pr);
                const pageStrokes = pageStrokeIndices
                  .map((idx) => s.strokes[idx])
                  .filter((st) => !st.isEraser);
                drawCanvasItemsInZOrder(snapCtx, {
                  strokes: pageStrokes,
                  placedImages: s.placedImages,
                  fills: s.fills,
                  shapes: s.shapes,
                  textLabels: s.textLabels,
                  penPresets: pPresets,
                  sharpiePresets: shPresets,
                  highlighterPresets: hlPresets,
                  fillPresets: flPresets,
                  shapePresets: shpPresets,
                  textPresets: txPresets,
                  isDarkMode: pdfDoc.appearance === 'smartInvert',
                  canvasBgCss: pageBgCss,
                  pdfAppearance: pdfDoc.appearance,
                  visibleRect: pr,
                  imageLookup: lookupCachedImage,
                  skipTextId: null,
                  skipEraserStrokes: true,
                });
                if (pdfDoc.loupes && pdfDoc.loupes.length > 0) {
                  drawPDFLoupes(snapCtx, pdfDoc.loupes, pageIdx, pr, tile?.canvas ?? null);
                }
                if (pdfDoc.redactions && pdfDoc.redactions.length > 0) {
                  drawPDFRedactions(snapCtx, pdfDoc.redactions, pageIdx, pr, true);
                }
                snapCtx.restore();
              }
            } else {
              const canvasBgCss = canvasBackgroundFill(
                s.appSettings.isDarkMode,
                s.appSettings.isWarmPaper
              );
              drawingStore.spatialGrid.sync(s.strokes);
              const visibleIndices = drawingStore.spatialGrid.queryIndices(snapVisibleRect);
              const visibleStrokes = visibleIndices.map((idx) => s.strokes[idx]);
              drawCanvasItemsInZOrder(snapCtx, {
                strokes: visibleStrokes,
                placedImages: s.placedImages,
                fills: s.fills,
                shapes: s.shapes,
                textLabels: s.textLabels,
                penPresets: pPresets,
                sharpiePresets: shPresets,
                highlighterPresets: hlPresets,
                fillPresets: flPresets,
                shapePresets: shpPresets,
                textPresets: txPresets,
                isDarkMode: s.appSettings.isDarkMode,
                canvasBgCss,
                visibleRect: snapVisibleRect,
                imageLookup: lookupCachedImage,
                skipTextId: null,
                skipEraserStrokes: true,
              });
            }
            snapCtx.restore();
            if (cache.blitViewportTo(ctx, w, h, dpr, vp.offsetX, vp.offsetY, safeScale)) {
              return;
            }
          }
        }
      } else if (
        !canUsePanSnapshot ||
        Boolean(pdfDoc) ||
        (cache.hasSnapshot && !cache.isValidFor(viewportSnapshotSig, vp.offsetX, vp.offsetY, safeScale))
      ) {
        cache.invalidate();
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, sz.width, sz.height);

      ctx.save();
      ctx.translate(vp.offsetX, vp.offsetY);
      ctx.scale(safeScale, safeScale);

      const penPresets = drawingStore.penPresets;
      const sharpiePresets = drawingStore.sharpiePresets;
      const highlighterPresets = drawingStore.highlighterPresets;
      const fillPresets = drawingStore.fillPresets;
      const shapePresets = drawingStore.shapePresets;
      const textPresets = drawingStore.textPresets;

      // During live move/rotate, exclude selected items + bound connectors so Layer 2 renders once
      const excludeIds = liveTransform
        ? {
            strokes: s.selectedStrokeIds.length > 0 ? new Set(s.selectedStrokeIds) : undefined,
            images: s.selectedImageIds.length > 0 ? new Set(s.selectedImageIds) : undefined,
            fills: s.selectedFillIds.length > 0 ? new Set(s.selectedFillIds) : undefined,
            shapes:
              s.selectedShapeIds.length > 0 || liveTransform.boundConnectorIds.size > 0
                ? new Set([...s.selectedShapeIds, ...liveTransform.boundConnectorIds])
                : undefined,
            textLabels: s.selectedTextIds.length > 0 ? new Set(s.selectedTextIds) : undefined,
          }
        : undefined;

      const liveHighlighterOpacityKey = liveHighlighterStroke
        ? Math.round(strokeHighlighterOpacity(liveHighlighterStroke) * 100)
        : null;
      const collectedTrailingHighlighters: Stroke[] = [];
      let collectedPageRect: Rect | null = null;
      let collectedPageIdx: number | null = null;
      let collectedPageHasInkAbove = false;
      let collectedPageStrokes: Stroke[] = [];
      let collectedPageBgCss = '#ffffff';
      let collectedPageTileCanvas: HTMLCanvasElement | null = null;
      if (pdfDoc && pdfDoc.pageSizes.length > 0) {
        const visiblePages = pdfVisiblePageIndices(pdfDoc, visibleRect, s.currentPDFPageIndex);
        const cache = pdfCacheRef.current;
        const pageBgCss = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';
        const pagesNeedingUpgrade: number[] = [];

        drawingStore.spatialGrid.sync(s.strokes);

        for (const pageIdx of visiblePages) {
          const pr = pdfPageRect(pdfDoc, pageIdx);
          if (pr.width <= 0 || pr.height <= 0) continue;

          // 1. Optional drop shadow (pre-baked 9-slice sprite) + paper sheet
          drawPDFPageBackdropSheet(
            ctx,
            pr,
            safeScale,
            pageBgCss,
            s.appSettings.showPDFPageShadow !== false,
            s.appSettings.isDarkMode
          );

          // 2. Cached PDF page bitmap (applying cached smartInvert bitmap strictly to PDF layer)
          const tile = cache ? cache.getBestCachedTile(pageIdx, safeScale) : null;
          if (tile) {
            if (pdfDoc.appearance === 'smartInvert') {
              const inverted = getSmartInvertedTileCanvas(tile.canvas);
              if (inverted) {
                ctx.drawImage(inverted, pr.x, pr.y, pr.width, pr.height);
              } else {
                ctx.save();
                ctx.filter = 'invert(0.92) hue-rotate(180deg)';
                ctx.drawImage(tile.canvas, pr.x, pr.y, pr.width, pr.height);
                ctx.restore();
              }
            } else {
              ctx.drawImage(tile.canvas, pr.x, pr.y, pr.width, pr.height);
            }
            if (!tile.isExact) {
              pagesNeedingUpgrade.push(pageIdx);
            }
          } else if (cache) {
            cache.requestRender(pageIdx, safeScale, () => {
              setPdfTileRevision((r) => r + 1);
            });
          }

          if (pdfDoc.appearance === 'dim') {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
            ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
          }

          // Crisp hairline border
          ctx.save();
          ctx.strokeStyle = s.appSettings.isDarkMode
            ? 'rgba(255, 255, 255, 0.12)'
            : 'rgba(0, 0, 0, 0.08)';
          ctx.lineWidth = 1 / safeScale;
          ctx.strokeRect(pr.x, pr.y, pr.width, pr.height);
          ctx.restore();

          // 3. Strictly clip annotations to this page rect
          ctx.save();
          ctx.beginPath();
          ctx.rect(pr.x, pr.y, pr.width, pr.height);
          ctx.clip();

          if (pdfDoc.textMarkups && pdfDoc.textMarkups.length > 0) {
            drawPDFTextMarkups(ctx, pdfDoc.textMarkups, pageIdx, pr, pdfDoc.appearance);
          }
          if (s.pdfSearchMatches.length > 0) {
            const activeMatchId =
              s.pdfSearchMatches[s.pdfActiveSearchMatchIndex]?.id ?? null;
            drawPDFSearchHighlights(ctx, s.pdfSearchMatches, activeMatchId, pageIdx, pr);
          }

          const pageStrokeIndices = drawingStore.spatialGrid.queryIndices(pr);
          const pageStrokes = pageStrokeIndices
            .map((idx) => s.strokes[idx])
            .filter((st) => !st.isEraser);
          const isLiveHighlighterPage =
            liveHighlighterOpacityKey !== null && s.activeDrawingPDFPageIndex === pageIdx;
          const pageHasInkAbove =
            isLiveHighlighterPage && pageStrokes.some((st) => !st.isHighlighter && !st.isEraser);
          if (isLiveHighlighterPage) {
            collectedPageRect = pr;
            collectedPageIdx = pageIdx;
            collectedPageHasInkAbove = pageHasInkAbove;
            collectedPageStrokes = pageStrokes;
            collectedPageBgCss = pageBgCss;
            collectedPageTileCanvas = tile?.canvas ?? null;
          }
          drawCanvasItemsInZOrder(ctx, {
            strokes: pageStrokes,
            placedImages: s.placedImages,
            fills: s.fills,
            shapes: s.shapes,
            textLabels: s.textLabels,
            penPresets,
            sharpiePresets,
            highlighterPresets,
            fillPresets,
            shapePresets,
            textPresets,
            isDarkMode: pdfDoc.appearance === 'smartInvert',
            canvasBgCss: pageBgCss,
            pdfAppearance: pdfDoc.appearance,
            visibleRect: pr,
            imageLookup: lookupCachedImage,
            skipTextId: s.isEditingText ? s.editingTextId : null,
            skipEraserStrokes: true,
            excludeIds,
            renderSlice: isLiveHighlighterPage ? 'belowLiveHighlighter' : 'all',
            collectTrailingHighlighterBatch: isLiveHighlighterPage
              ? {
                  opacityKey: liveHighlighterOpacityKey!,
                  outStrokes: collectedTrailingHighlighters,
                }
              : undefined,
          });

          if (!pageHasInkAbove) {
            if (pdfDoc.loupes && pdfDoc.loupes.length > 0) {
              drawPDFLoupes(ctx, pdfDoc.loupes, pageIdx, pr, tile?.canvas ?? null);
            }
            if (pdfDoc.redactions && pdfDoc.redactions.length > 0) {
              drawPDFRedactions(ctx, pdfDoc.redactions, pageIdx, pr, true);
            }
          }

          ctx.restore();
        }

        // Debounced lazy high-DPI tile upgrade after zoom/scroll settles
        if (pdfRenderDebounceRef.current !== null) {
          window.clearTimeout(pdfRenderDebounceRef.current);
          pdfRenderDebounceRef.current = null;
        }
        if (cache && pagesNeedingUpgrade.length > 0 && !isPDFScrollingFastRef.current) {
          const upgradeScale = safeScale;
          const targetPages = [...pagesNeedingUpgrade];
          pdfRenderDebounceRef.current = window.setTimeout(() => {
            pdfRenderDebounceRef.current = null;
            for (const pIdx of targetPages) {
              cache.requestRender(pIdx, upgradeScale, () => {
                setPdfTileRevision((r) => r + 1);
              });
            }
          }, 50);
        }

        if (cache && visiblePages.length > 0 && !isPDFScrollingFastRef.current) {
          cache.prefetchAdjacentPages(visiblePages, safeScale, pdfDoc.pageSizes.length);
        }

        ctx.restore();

        if (liveHighlighterStroke && collectedPageRect !== null) {
          if (!highlighterSnapshotCanvasRef.current) {
            highlighterSnapshotCanvasRef.current = document.createElement('canvas');
          }
          const snapCanvas = highlighterSnapshotCanvasRef.current;
          if (snapCanvas.width !== w || snapCanvas.height !== h) {
            snapCanvas.width = w;
            snapCanvas.height = h;
          }
          const sctx = snapCanvas.getContext('2d');
          if (sctx) {
            sctx.setTransform(1, 0, 0, 1, 0, 0);
            sctx.clearRect(0, 0, w, h);
            sctx.drawImage(canvas, 0, 0);
          }
          let hasPdfInkOverlay = false;
          if (collectedPageHasInkAbove && collectedPageIdx !== null) {
            if (!highlighterInkOverlayCanvasRef.current) {
              highlighterInkOverlayCanvasRef.current = document.createElement('canvas');
            }
            const overlayCanvas = highlighterInkOverlayCanvasRef.current;
            if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
              overlayCanvas.width = w;
              overlayCanvas.height = h;
            }
            const octx = overlayCanvas.getContext('2d');
            if (octx) {
              octx.save();
              octx.setTransform(1, 0, 0, 1, 0, 0);
              octx.clearRect(0, 0, w, h);
              octx.setTransform(dpr, 0, 0, dpr, 0, 0);
              octx.translate(vp.offsetX, vp.offsetY);
              octx.scale(safeScale, safeScale);
              octx.beginPath();
              octx.rect(
                collectedPageRect.x,
                collectedPageRect.y,
                collectedPageRect.width,
                collectedPageRect.height
              );
              octx.clip();
              drawCanvasItemsInZOrder(octx, {
                strokes: collectedPageStrokes,
                placedImages: s.placedImages,
                fills: s.fills,
                shapes: s.shapes,
                textLabels: s.textLabels,
                penPresets,
                sharpiePresets,
                highlighterPresets,
                fillPresets,
                shapePresets,
                textPresets,
                isDarkMode: pdfDoc.appearance === 'smartInvert',
                canvasBgCss: collectedPageBgCss,
                pdfAppearance: pdfDoc.appearance,
                visibleRect: collectedPageRect,
                imageLookup: lookupCachedImage,
                skipTextId: s.isEditingText ? s.editingTextId : null,
                skipEraserStrokes: true,
                excludeIds,
                renderSlice: 'aboveLiveHighlighter',
              });
              if (pdfDoc.loupes && pdfDoc.loupes.length > 0) {
                drawPDFLoupes(
                  octx,
                  pdfDoc.loupes,
                  collectedPageIdx,
                  collectedPageRect,
                  collectedPageTileCanvas
                );
              }
              if (pdfDoc.redactions && pdfDoc.redactions.length > 0) {
                drawPDFRedactions(octx, pdfDoc.redactions, collectedPageIdx, collectedPageRect, true);
              }
              octx.restore();
              hasPdfInkOverlay = true;
            }
          }
          highlighterBackingMetaRef.current = {
            opacityKey: liveHighlighterOpacityKey!,
            pageIdx: collectedPageIdx,
            pageRect: collectedPageRect,
            trailingStrokes: collectedTrailingHighlighters,
            hasInkOverlay: hasPdfInkOverlay,
            width: w,
            height: h,
            offsetX: vp.offsetX,
            offsetY: vp.offsetY,
            scale: safeScale,
          };
          paintLiveHighlighterFrame();
        } else {
          highlighterBackingMetaRef.current = null;
        }
        return;
      }

      const canvasBgCss = canvasBackgroundFill(
        s.appSettings.isDarkMode,
        s.appSettings.isWarmPaper
      );
      drawingStore.spatialGrid.sync(s.strokes);
      const visibleIndices = drawingStore.spatialGrid.queryIndices(visibleRect);
      const visibleStrokes = visibleIndices.map((idx) => s.strokes[idx]);

      drawCanvasItemsInZOrder(ctx, {
        strokes: visibleStrokes,
        placedImages: s.placedImages,
        fills: s.fills,
        shapes: s.shapes,
        textLabels: s.textLabels,
        penPresets,
        sharpiePresets,
        highlighterPresets,
        fillPresets,
        shapePresets,
        textPresets,
        isDarkMode: s.appSettings.isDarkMode,
        canvasBgCss,
        visibleRect,
        imageLookup: lookupCachedImage,
        skipTextId: s.isEditingText ? s.editingTextId : null,
        skipEraserStrokes: true,
        excludeIds,
        renderSlice: liveHighlighterStroke ? 'belowLiveHighlighter' : 'all',
        collectTrailingHighlighterBatch:
          liveHighlighterOpacityKey !== null
            ? {
                opacityKey: liveHighlighterOpacityKey,
                outStrokes: collectedTrailingHighlighters,
              }
            : undefined,
      });
      ctx.restore();

      if (liveHighlighterStroke) {
        if (!highlighterSnapshotCanvasRef.current) {
          highlighterSnapshotCanvasRef.current = document.createElement('canvas');
        }
        const snapCanvas = highlighterSnapshotCanvasRef.current;
        if (snapCanvas.width !== w || snapCanvas.height !== h) {
          snapCanvas.width = w;
          snapCanvas.height = h;
        }
        const sctx = snapCanvas.getContext('2d');
        if (sctx) {
          sctx.setTransform(1, 0, 0, 1, 0, 0);
          sctx.clearRect(0, 0, w, h);
          sctx.drawImage(canvas, 0, 0);
        }
        const hasInkAbove = visibleStrokes.some((st) => !st.isHighlighter && !st.isEraser);
        let hasInkOverlay = false;
        if (hasInkAbove) {
          if (!highlighterInkOverlayCanvasRef.current) {
            highlighterInkOverlayCanvasRef.current = document.createElement('canvas');
          }
          const overlayCanvas = highlighterInkOverlayCanvasRef.current;
          if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
            overlayCanvas.width = w;
            overlayCanvas.height = h;
          }
          const octx = overlayCanvas.getContext('2d');
          if (octx) {
            octx.save();
            octx.setTransform(1, 0, 0, 1, 0, 0);
            octx.clearRect(0, 0, w, h);
            octx.setTransform(dpr, 0, 0, dpr, 0, 0);
            octx.translate(vp.offsetX, vp.offsetY);
            octx.scale(safeScale, safeScale);
            drawCanvasItemsInZOrder(octx, {
              strokes: visibleStrokes,
              placedImages: s.placedImages,
              fills: s.fills,
              shapes: s.shapes,
              textLabels: s.textLabels,
              penPresets,
              sharpiePresets,
              highlighterPresets,
              fillPresets,
              shapePresets,
              textPresets,
              isDarkMode: s.appSettings.isDarkMode,
              canvasBgCss,
              visibleRect,
              imageLookup: lookupCachedImage,
              skipTextId: s.isEditingText ? s.editingTextId : null,
              skipEraserStrokes: true,
              excludeIds,
              renderSlice: 'aboveLiveHighlighter',
            });
            octx.restore();
            hasInkOverlay = true;
          }
        }
        highlighterBackingMetaRef.current = {
          opacityKey: liveHighlighterOpacityKey!,
          pageIdx: null,
          pageRect: null,
          trailingStrokes: collectedTrailingHighlighters,
          hasInkOverlay,
          width: w,
          height: h,
          offsetX: vp.offsetX,
          offsetY: vp.offsetY,
          scale: safeScale,
        };
        paintLiveHighlighterFrame();
      } else {
        highlighterBackingMetaRef.current = null;
      }
    },
    [lookupCachedImage, paintLiveHighlighterFrame, pdfTileRevision]
  );
  paintCommittedRef.current = paintCommittedCanvas;

  useEffect(() => {
    paintCommittedCanvas(viewportRef.current);
  }, [
    paintCommittedCanvas,
    canvasSize,
    viewport,
    pdfTileRevision,
    stageSlice.pdfDocument,
    stageSlice.currentPDFPageIndex,
    stageSlice.activeDrawingPDFPageIndex,
    stageSlice.pdfSearchMatches,
    stageSlice.pdfActiveSearchMatchIndex,
    stageSlice.appSettings.showPDFPageShadow,
    stageSlice.committedRevision,
    stageSlice.strokes,
    stageSlice.fills,
    stageSlice.placedImages,
    stageSlice.shapes,
    stageSlice.textLabels,
    stageSlice.isEditingText,
    stageSlice.editingTextId,
    stageSlice.appSettings.isDarkMode,
    stageSlice.appSettings.isWarmPaper,
    stageSlice.hasLiveHighlighter,
    stageSlice.isMovingSelection,
    stageSlice.isRotating,
    stageSlice.selectedStrokeIds,
    stageSlice.selectedFillIds,
    stageSlice.selectedImageIds,
    stageSlice.selectedShapeIds,
    stageSlice.selectedTextIds,
  ]);

  // Layer 3: Live Stroke + Active Shape + Live Move/Rotate Preview + Selection Lasso / Boundary / Handles / Rotation Handle & Badge
  const hasSelectionOverlay =
    stageSlice.selectionBoundary.length > 0 ||
    stageSlice.selectedImageIds.length > 0 ||
    stageSlice.selectedStrokeIds.length > 0 ||
    stageSlice.selectedFillIds.length > 0 ||
    stageSlice.selectedShapeIds.length > 0 ||
    stageSlice.selectedTextIds.length > 0 ||
    stageSlice.selectedPDFRedactionId !== null ||
    stageSlice.selectedPDFLoupeId !== null;

  const paintLiveCanvas = useCallback(
    (vp: { offsetX: number; offsetY: number; scale: number }) => {
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      const sz = canvasSizeRef.current;
      const s = drawingStore.getSnapshot();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(sz.width * dpr));
      const h = Math.max(1, Math.round(sz.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, sz.width, sz.height);

      const safeScale = Math.max(vp.scale, 0.01);
      const hasAnyLiveOverlay =
        Boolean(s.currentStroke && !s.currentStroke.isHighlighter) ||
        Boolean(s.currentShape) ||
        Boolean(s.activeSnapTarget) ||
        Boolean(drawingStore.liveSelectionTransform) ||
        s.fillDrawPoints.length > 0 ||
        s.selectionBoundary.length > 0 ||
        s.selectionLasso.length > 0 ||
        s.selectedStrokeIds.length > 0 ||
        s.selectedFillIds.length > 0 ||
        s.selectedImageIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0 ||
        s.selectionMarqueeRect !== null ||
        s.activePDFRedactionDrag !== null ||
        s.selectedPDFRedactionId !== null ||
        s.selectedPDFLoupeId !== null ||
        (s.currentTool === 'eraser' &&
          Boolean(eraserPointerCanvasRef.current) &&
          (!s.pdfDocument || s.isPDFAnnotationMode)) ||
        (s.appSettings.showToolPointerShadow === true &&
          supportsToolPointerShadow(s.currentTool) &&
          Boolean(toolShadowPointerRef.current) &&
          (!s.pdfDocument || s.isPDFAnnotationMode) &&
          s.activePDFOverlayTool === 'none' &&
          !s.isEditingText);
      liveCanvasHasContentRef.current = hasAnyLiveOverlay;
      if (!hasAnyLiveOverlay) {
        return;
      }
      const toScreen = (p: Point): Point => ({
        x: p.x * safeScale + vp.offsetX,
        y: p.y * safeScale + vp.offsetY,
      });

      const liveTransform = drawingStore.liveSelectionTransform;
      const transformSelectionPoint = (p: Point): Point => {
        if (!liveTransform) return p;
        if (liveTransform.kind === 'move') {
          return { x: p.x + liveTransform.dx, y: p.y + liveTransform.dy };
        }
        return rotatePoint(p, liveTransform.pivot, liveTransform.deltaAngle);
      };

      const pdfDoc = s.pdfDocument;

      // Live Move / Rotate preview of selected items + live rubber-banding of bound connectors
      if (liveTransform) {
        const selS = s.selectedStrokeIds.length > 0 ? new Set(s.selectedStrokeIds) : null;
        const selI = s.selectedImageIds.length > 0 ? new Set(s.selectedImageIds) : null;
        const selF = s.selectedFillIds.length > 0 ? new Set(s.selectedFillIds) : null;
        const selSh = s.selectedShapeIds.length > 0 ? new Set(s.selectedShapeIds) : null;
        const selT = s.selectedTextIds.length > 0 ? new Set(s.selectedTextIds) : null;

        const movingStrokes = selS ? s.strokes.filter((st) => selS.has(st.id)) : [];
        const movingImages = selI ? s.placedImages.filter((im) => selI.has(im.id)) : [];
        const movingFills = selF ? s.fills.filter((f) => selF.has(f.id)) : [];
        const movingShapes = selSh ? s.shapes.filter((sh) => selSh.has(sh.id)) : [];
        const movingTexts = selT ? s.textLabels.filter((lbl) => selT.has(lbl.id)) : [];

        const liveBgCss = pdfDoc
          ? pdfDoc.appearance === 'smartInvert'
            ? '#141416'
            : '#ffffff'
          : canvasBackgroundFill(s.appSettings.isDarkMode, s.appSettings.isWarmPaper);

        ctx.save();
        ctx.translate(vp.offsetX, vp.offsetY);
        ctx.scale(safeScale, safeScale);
        if (liveTransform.kind === 'move') {
          ctx.translate(liveTransform.dx, liveTransform.dy);
        } else {
          ctx.translate(liveTransform.pivot.x, liveTransform.pivot.y);
          ctx.rotate(liveTransform.deltaAngle);
          ctx.translate(-liveTransform.pivot.x, -liveTransform.pivot.y);
        }
        drawCanvasItemsInZOrder(ctx, {
          strokes: movingStrokes,
          placedImages: movingImages,
          fills: movingFills,
          shapes: movingShapes,
          textLabels: movingTexts,
          penPresets: drawingStore.penPresets,
          sharpiePresets: drawingStore.sharpiePresets,
          highlighterPresets: drawingStore.highlighterPresets,
          fillPresets: drawingStore.fillPresets,
          shapePresets: drawingStore.shapePresets,
          textPresets: drawingStore.textPresets,
          isDarkMode: pdfDoc ? pdfDoc.appearance === 'smartInvert' : s.appSettings.isDarkMode,
          canvasBgCss: liveBgCss,
          pdfAppearance: pdfDoc ? pdfDoc.appearance : undefined,
          imageLookup: lookupCachedImage,
          skipTextId: s.isEditingText ? s.editingTextId : null,
          skipEraserStrokes: true,
        });
        ctx.restore();

        const liveBoundConnectors = resolveLiveBoundConnectors(
          s.shapes,
          s.selectedShapeIds,
          liveTransform
        );
        if (liveBoundConnectors.length > 0) {
          ctx.save();
          ctx.translate(vp.offsetX, vp.offsetY);
          ctx.scale(safeScale, safeScale);
          for (const conn of liveBoundConnectors) {
            drawCanvasShape(ctx, conn, drawingStore.shapePresets, liveBgCss);
          }
          ctx.restore();
        }
      }

      const activePdfPageRect =
        pdfDoc && s.activeDrawingPDFPageIndex !== null
          ? pdfPageRect(pdfDoc, s.activeDrawingPDFPageIndex)
          : null;
      const livePdfSharpieMode = pdfDoc
        ? pdfDoc.appearance === 'smartInvert'
          ? 'translucent'
          : 'multiply'
        : undefined;

      // Active drawing / erasing stroke
      // (Live highlighter strokes render inside Layer 2's unified no-overlap transparency layer.)
      if (s.currentStroke && !s.currentStroke.isHighlighter) {
        ctx.save();
        ctx.translate(vp.offsetX, vp.offsetY);
        ctx.scale(safeScale, safeScale);
        if (activePdfPageRect && !s.currentStroke.isEraser) {
          ctx.beginPath();
          ctx.rect(
            activePdfPageRect.x,
            activePdfPageRect.y,
            activePdfPageRect.width,
            activePdfPageRect.height
          );
          ctx.clip();
        }
        drawStroke(
          ctx,
          s.currentStroke,
          drawingStore.penPresets,
          drawingStore.sharpiePresets,
          pdfDoc ? pdfDoc.appearance === 'smartInvert' : s.appSettings.isDarkMode,
          s.eraserSettings.size / safeScale,
          livePdfSharpieMode
        );
        ctx.restore();
      }

      // Active shape preview
      if (s.currentShape) {
        const liveBgCss = pdfDoc
          ? pdfDoc.appearance === 'smartInvert'
            ? '#141416'
            : '#ffffff'
          : canvasBackgroundFill(s.appSettings.isDarkMode, s.appSettings.isWarmPaper);
        ctx.save();
        ctx.translate(vp.offsetX, vp.offsetY);
        ctx.scale(safeScale, safeScale);
        if (activePdfPageRect) {
          ctx.beginPath();
          ctx.rect(
            activePdfPageRect.x,
            activePdfPageRect.y,
            activePdfPageRect.width,
            activePdfPageRect.height
          );
          ctx.clip();
        }
        drawCanvasShape(ctx, s.currentShape, drawingStore.shapePresets, liveBgCss);
        ctx.restore();
      }

      // Magnetic connector snap target highlight + anchor dots
      if (s.activeSnapTarget) {
        const snap = s.activeSnapTarget;
        const target = s.shapes.find((sh) => sh.id === snap.shapeId);
        if (target) {
          ctx.save();
          ctx.translate(vp.offsetX, vp.offsetY);
          ctx.scale(safeScale, safeScale);
          const highlightShape = {
            ...target,
            color: { r: 0, g: 0.48, b: 1, a: 0.55 },
            presetIndex: -1,
            lineWidth: 3 / safeScale,
            isFilled: false,
            label: undefined,
          };
          drawCanvasShape(ctx, highlightShape, []);
          ctx.restore();

          ctx.save();
          for (const anchor of CONNECTOR_EDGE_ANCHORS) {
            const ap = toScreen(shapeAnchorPoint(target, anchor));
            const isSnapped = anchor === snap.anchor;
            if (isSnapped) {
              ctx.beginPath();
              ctx.arc(ap.x, ap.y, 12, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(0, 122, 255, 0.22)';
              ctx.fill();
            }
            ctx.beginPath();
            ctx.arc(ap.x, ap.y, isSnapped ? 6.5 : 4.5, 0, Math.PI * 2);
            ctx.fillStyle = isSnapped ? '#007aff' : '#ffffff';
            ctx.fill();
            ctx.strokeStyle = isSnapped ? '#ffffff' : '#007aff';
            ctx.lineWidth = 1.75;
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      const phase = dashPhaseRef.current;

      // Active freehand Fill draw preview
      if (s.fillDrawPoints.length >= 2) {
        const pts = s.fillDrawPoints;
        const first = pts[0];
        const last = pts[pts.length - 1];
        const endDist = Math.hypot(last.x - first.x, last.y - first.y);
        const autoClose = s.fillSettings.autoCloseDrawnShape !== false;
        const drawOutline = s.fillSettings.drawOutline !== false;
        const isReadyToFill = autoClose || endDist <= drawingStore.fillLoopCloseThreshold(safeScale);
        const screenPts = pts.map(toScreen);

        ctx.save();
        if (screenPts.length >= 3 && isReadyToFill) {
          drawSmoothPolygon(ctx, screenPts, true);
          ctx.fillStyle = colorToCss(drawingStore.activeFillColor, s.fillSettings.opacity);
          ctx.fill();
        }

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (drawOutline) {
          drawSmoothPolygon(ctx, screenPts, false);
          ctx.strokeStyle = colorToCss(drawingStore.activePenColor, 1);
          ctx.lineWidth = s.penSettings.thickness * safeScale;
          ctx.stroke();

          if (autoClose && endDist > 4 / safeScale) {
            ctx.beginPath();
            ctx.moveTo(screenPts[screenPts.length - 1].x, screenPts[screenPts.length - 1].y);
            ctx.lineTo(screenPts[0].x, screenPts[0].y);
            ctx.strokeStyle = colorToCss(drawingStore.activePenColor, 0.45);
            ctx.lineWidth = Math.max(1.2, s.penSettings.thickness * safeScale * 0.7);
            ctx.setLineDash([5, 4]);
            ctx.stroke();
          }
        } else {
          drawSmoothPolygon(ctx, screenPts, false);
          ctx.strokeStyle = colorToCss(drawingStore.activeFillColor, 0.75);
          ctx.lineWidth = 1.5;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Active lasso drawing
      if (s.selectionLasso.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 122, 255, 0.65)';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -phase;
        drawSmoothPolygon(ctx, s.selectionLasso.map(toScreen), false);
        ctx.stroke();
        ctx.restore();
      }

      // Committed selection boundary
      if (s.selectionBoundary.length >= 3) {
        ctx.save();
        ctx.strokeStyle = '#007aff';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -phase;
        drawSmoothPolygon(
          ctx,
          s.selectionBoundary.map((pt) => toScreen(transformSelectionPoint(pt))),
          true
        );
        ctx.stroke();
        ctx.restore();
      }

      // Selected PlacedImage rotated bounding borders & corner handles
      if (s.selectedImageIds.length > 0) {
        const selI = new Set(s.selectedImageIds);
        for (const img of s.placedImages) {
          if (!selI.has(img.id)) continue;
          const corners = imageRotatedCorners(img).map((pt) => toScreen(transformSelectionPoint(pt)));
          ctx.save();
          ctx.strokeStyle = '#007aff';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 5]);
          ctx.lineDashOffset = -phase;
          ctx.beginPath();
          ctx.moveTo(corners[0].x, corners[0].y);
          ctx.lineTo(corners[1].x, corners[1].y);
          ctx.lineTo(corners[2].x, corners[2].y);
          ctx.lineTo(corners[3].x, corners[3].y);
          ctx.closePath();
          ctx.stroke();

          ctx.setLineDash([]);
          for (const c of corners) {
            ctx.beginPath();
            ctx.arc(c.x, c.y, 4.8, 0, Math.PI * 2);
            ctx.fillStyle = '#007aff';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // Selected CanvasShape borders & corner/endpoint handles
      if (s.selectedShapeIds.length > 0) {
        const selSh = new Set(s.selectedShapeIds);
        for (const sh of s.shapes) {
          if (!selSh.has(sh.id)) continue;
          const handles = shapeRotatedCorners(sh).map((pt) => toScreen(transformSelectionPoint(pt)));
          ctx.save();
          if (!isLineLikeShape(sh.kind) && handles.length === 4) {
            ctx.strokeStyle = '#007aff';
            ctx.lineWidth = 2;
            ctx.setLineDash([8, 5]);
            ctx.lineDashOffset = -phase;
            ctx.beginPath();
            ctx.moveTo(handles[0].x, handles[0].y);
            ctx.lineTo(handles[1].x, handles[1].y);
            ctx.lineTo(handles[2].x, handles[2].y);
            ctx.lineTo(handles[3].x, handles[3].y);
            ctx.closePath();
            ctx.stroke();
          }
          ctx.setLineDash([]);
          handles.forEach((pt, idx) => {
            const isBound =
              isLineLikeShape(sh.kind) &&
              ((idx === 0 && Boolean(sh.startBinding)) || (idx === 1 && Boolean(sh.endBinding)));
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, isBound ? 5.6 : 4.8, 0, Math.PI * 2);
            ctx.fillStyle = isBound ? '#34c759' : '#007aff';
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.6;
            ctx.stroke();
          });
          ctx.restore();
        }
      }

      // Quick-connect handles around a single selected 2D shape
      const qcHandles = drawingStore.activeQuickConnectHandles(safeScale);
      if (qcHandles.length > 0) {
        ctx.save();
        for (const qh of qcHandles) {
          const hp = toScreen(qh.handlePoint);
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, 7.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(0, 122, 255, 0.16)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(0, 122, 255, 0.85)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(hp.x - 3.2, hp.y);
          ctx.lineTo(hp.x + 3.2, hp.y);
          ctx.moveTo(hp.x, hp.y - 3.2);
          ctx.lineTo(hp.x, hp.y + 3.2);
          ctx.strokeStyle = '#007aff';
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Selected TextLabel dashed borders
      if (s.selectedTextIds.length > 0) {
        const selT = new Set(s.selectedTextIds);
        for (const lbl of s.textLabels) {
          if (!selT.has(lbl.id)) continue;
          if (s.isEditingText && s.editingTextId === lbl.id) continue;
          const corners = textLabelRotatedCorners(lbl).map((pt) => toScreen(transformSelectionPoint(pt)));
          ctx.save();
          ctx.strokeStyle = '#007aff';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 5]);
          ctx.lineDashOffset = -phase;
          ctx.beginPath();
          ctx.moveTo(corners[0].x, corners[0].y);
          ctx.lineTo(corners[1].x, corners[1].y);
          ctx.lineTo(corners[2].x, corners[2].y);
          ctx.lineTo(corners[3].x, corners[3].y);
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
        }
      }

      // Live rectangular marquee selection (Pointer tool), drag-to-redact preview, and selected PDF overlay rings
      if (
        s.selectionMarqueeRect &&
        (s.selectionMarqueeRect.width > 0.5 || s.selectionMarqueeRect.height > 0.5)
      ) {
        const mr = s.selectionMarqueeRect;
        const tl = toScreen({ x: mr.x, y: mr.y });
        const mw = mr.width * safeScale;
        const mh = mr.height * safeScale;
        ctx.save();
        ctx.fillStyle = 'rgba(0, 122, 255, 0.12)';
        ctx.fillRect(tl.x, tl.y, mw, mh);
        ctx.strokeStyle = 'rgba(0, 122, 255, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(tl.x, tl.y, mw, mh);
        ctx.restore();
      }

      if (s.activePDFRedactionDrag && s.pdfDocument) {
        const drag = s.activePDFRedactionDrag;
        const pr = pdfPageRect(s.pdfDocument, drag.pageIndex);
        const nx = Math.min(drag.startNorm.x, drag.currentNorm.x);
        const ny = Math.min(drag.startNorm.y, drag.currentNorm.y);
        const nw = Math.abs(drag.currentNorm.x - drag.startNorm.x);
        const nh = Math.abs(drag.currentNorm.y - drag.startNorm.y);
        const tl = toScreen({ x: pr.x + nx * pr.width, y: pr.y + ny * pr.height });
        const rw = nw * pr.width * safeScale;
        const rh = nh * pr.height * safeScale;
        ctx.save();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.fillRect(tl.x, tl.y, rw, rh);
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(tl.x, tl.y, rw, rh);
        ctx.restore();
      }

      if (s.pdfDocument) {
        if (s.selectedPDFRedactionId) {
          const red = (s.pdfDocument.redactions ?? []).find(
            (r) => r.id === s.selectedPDFRedactionId
          );
          if (red) {
            const pr = pdfPageRect(s.pdfDocument, red.pageIndex);
            const tl = toScreen({
              x: pr.x + red.rect.x * pr.width,
              y: pr.y + red.rect.y * pr.height,
            });
            const rw = red.rect.width * pr.width * safeScale;
            const rh = red.rect.height * pr.height * safeScale;
            ctx.save();
            ctx.strokeStyle = '#007aff';
            ctx.lineWidth = 2.2;
            ctx.setLineDash([6, 4]);
            ctx.lineDashOffset = -phase;
            ctx.strokeRect(tl.x - 2, tl.y - 2, rw + 4, rh + 4);
            ctx.restore();
          }
        }
        if (s.selectedPDFLoupeId) {
          const loupe = (s.pdfDocument.loupes ?? []).find(
            (l) => l.id === s.selectedPDFLoupeId
          );
          if (loupe) {
            const pr = pdfPageRect(s.pdfDocument, loupe.pageIndex);
            const center = toScreen({
              x: pr.x + loupe.centerX * pr.width,
              y: pr.y + loupe.centerY * pr.height,
            });
            const r = loupe.radius * Math.min(pr.width, pr.height) * safeScale + 3;
            ctx.save();
            ctx.strokeStyle = '#007aff';
            ctx.lineWidth = 2.4;
            ctx.setLineDash([6, 4]);
            ctx.lineDashOffset = -phase;
            ctx.beginPath();
            ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // Rotation handle + live angle readout pill
      if (isSelectionTool(s.currentTool)) {
        const geom = drawingStore.rotationHandleGeometry(safeScale);
        if (geom) {
          const stemStart = toScreen(geom.stemStart);
          const handleCenter = toScreen(geom.handleCenter);
          const accent = s.isRotating && s.isRotationSnapped ? '#ff9500' : '#007aff';

          ctx.save();
          // Stem
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.6;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(stemStart.x, stemStart.y);
          ctx.lineTo(handleCenter.x, handleCenter.y);
          ctx.stroke();

          // Knob
          const radius = s.isRotating ? 10 : 9;
          ctx.beginPath();
          ctx.arc(handleCenter.x, handleCenter.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = s.isRotating
            ? accent
            : s.appSettings.isDarkMode
            ? '#242426'
            : '#ffffff';
          ctx.fill();
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.8;
          ctx.stroke();

          // Rotation arc glyph inside knob
          const glyphColor = s.isRotating ? '#ffffff' : accent;
          ctx.strokeStyle = glyphColor;
          ctx.lineWidth = 1.45;
          const arcR = radius * 0.48;
          ctx.beginPath();
          ctx.arc(handleCenter.x, handleCenter.y, arcR, -Math.PI * 0.75, Math.PI * 0.55, false);
          ctx.stroke();
          const tipAngle = Math.PI * 0.55;
          const tx = handleCenter.x + Math.cos(tipAngle) * arcR;
          const ty = handleCenter.y + Math.sin(tipAngle) * arcR;
          ctx.beginPath();
          ctx.moveTo(tx + 3, ty - 1.8);
          ctx.lineTo(tx, ty);
          ctx.lineTo(tx + 1.2, ty + 3);
          ctx.stroke();

          // Live angle badge while rotating
          if (s.isRotating) {
            const dx = handleCenter.x - stemStart.x;
            const dy = handleCenter.y - stemStart.y;
            const len = Math.max(Math.hypot(dx, dy), 0.001);
            const bx = handleCenter.x + (dx / len) * 26;
            const by = handleCenter.y + (dy / len) * 26;
            const label = drawingStore.activeRotationLabel;
            ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "SF Pro Rounded", sans-serif';
            const metrics = ctx.measureText(label);
            const pillW = metrics.width + 14;
            const pillH = 20;
            ctx.fillStyle = s.isRotationSnapped ? '#ff9500' : 'rgba(0, 0, 0, 0.78)';
            ctx.beginPath();
            ctx.roundRect(bx - pillW / 2, by - pillH / 2, pillW, pillH, pillH / 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, bx, by + 0.5);
          }
          ctx.restore();
        }
      }

      // Freeform-style cast shadow beneath drawing tool pointer
      if (
        s.appSettings.showToolPointerShadow === true &&
        supportsToolPointerShadow(s.currentTool) &&
        toolShadowPointerRef.current &&
        (!pdfDoc || s.isPDFAnnotationMode) &&
        s.activePDFOverlayTool === 'none' &&
        !s.isEditingText
      ) {
        const ts = toolShadowPointerRef.current;
        const cpShadow = {
          x: (ts.screenPt.x - vp.offsetX) / safeScale,
          y: (ts.screenPt.y - vp.offsetY) / safeScale,
        };
        const isDarkSurface =
          pdfDoc && pdfPageIndexAtPoint(pdfDoc, cpShadow, s.currentPDFPageIndex) !== null
            ? pdfDoc.appearance === 'smartInvert'
            : s.appSettings.isDarkMode;
        const nibPreviewColor =
          s.currentTool === 'pen'
            ? colorToCss(drawingStore.activePenColor, 1)
            : s.currentTool === 'sharpie'
              ? colorToCss(drawingStore.activeSharpieColor, 1)
              : s.currentTool === 'highlighter'
                ? colorToCss(drawingStore.activeHighlighterColor, s.highlighterSettings.opacity)
                : s.currentTool === 'fill'
                  ? colorToCss(drawingStore.activeFillColor, s.fillSettings.opacity)
                  : undefined;
        const nibPreviewDiameter =
          s.currentTool === 'pen'
            ? Math.max(s.penSettings.thickness, 4)
            : s.currentTool === 'sharpie'
              ? Math.max(s.sharpieSettings.thickness, 5)
              : s.currentTool === 'highlighter'
                ? Math.min(Math.max(s.highlighterSettings.thickness * 0.55, 7), 18)
                : s.currentTool === 'fill'
                  ? 9
                  : 0;
        drawFreeformToolShadow(ctx, {
          tip: ts.screenPt,
          tool: s.currentTool,
          isDarkSurface,
          azimuth: ts.azimuth,
          altitude: ts.altitude,
          zOffset: ts.zOffset,
          nibPreviewColor,
          nibPreviewDiameter,
          showNibDot: ts.isStylus && !ts.isDown && s.currentTool !== 'eraser',
        });
      }

      // Live circular eraser pointer + hover indicator
      if (
        s.currentTool === 'eraser' &&
        eraserPointerCanvasRef.current &&
        (!pdfDoc || s.isPDFAnnotationMode)
      ) {
        const ep = toScreen(eraserPointerCanvasRef.current);
        const radius = Math.max(s.eraserSettings.size, 12) * 0.5;
        const activelyErasing = Boolean(s.currentStroke?.isEraser);
        ctx.save();
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = activelyErasing ? 'rgba(255, 59, 48, 0.14)' : 'rgba(255, 59, 48, 0.08)';
        ctx.fill();
        ctx.strokeStyle = s.appSettings.isDarkMode
          ? 'rgba(0, 0, 0, 0.45)'
          : 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = activelyErasing
          ? 'rgba(255, 59, 48, 0.92)'
          : s.appSettings.isDarkMode
            ? 'rgba(255, 255, 255, 0.88)'
            : 'rgba(20, 20, 24, 0.82)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    },
    [lookupCachedImage]
  );
  paintLiveRef.current = paintLiveCanvas;

  // Imperative live channel: repaints Layer 3 (or Layer 2 live highlighter fast-path) via RAF with 0 React re-renders
  useEffect(() => {
    return drawingStore.subscribeLive(() => {
      const snap = drawingStore.getSnapshot();
      if (snap.currentStroke?.isHighlighter) {
        if (liveHighlighterRafRef.current === null) {
          liveHighlighterRafRef.current = requestAnimationFrame(() => {
            liveHighlighterRafRef.current = null;
            paintLiveHighlighterFrameRef.current();
          });
        }
        return;
      }
      if (liveChannelRafRef.current === null) {
        liveChannelRafRef.current = requestAnimationFrame(() => {
          liveChannelRafRef.current = null;
          paintLiveRef.current(viewportRef.current);
        });
      }
    });
  }, []);

  // Layer 3 effect + capped idle marching-ants loop (~28fps when idle, paused when document.hidden, full rate when active)
  useEffect(() => {
    let rafId: number | null = null;
    let lastTick = performance.now();
    let lastIdlePaint = 0;

    paintLiveCanvas(viewportRef.current);

    if (!hasSelectionOverlay && !stageSlice.hasLiveGesture) {
      return;
    }

    const tick = (now: number) => {
      rafId = null;
      if (typeof document !== 'undefined' && document.hidden) return;
      const s = drawingStore.getSnapshot();
      const needsMarchingAnts =
        s.selectionLasso.length > 1 ||
        s.selectionBoundary.length >= 3 ||
        s.selectedImageIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0 ||
        s.selectedPDFRedactionId !== null ||
        s.selectedPDFLoupeId !== null;
      if (!needsMarchingAnts) return;

      const isActivelyInteracting = Boolean(
        s.currentStroke ||
          s.currentShape ||
          s.selectionLasso.length > 0 ||
          s.fillDrawPoints.length > 0 ||
          s.selectionMarqueeRect ||
          s.activePDFRedactionDrag ||
          s.isRotating ||
          s.isMovingSelection
      );

      // Throttle idle marching ants to ~28fps (~36ms interval); active gestures paint at full vsync
      if (!isActivelyInteracting && now - lastIdlePaint < 36) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const dtMs = Math.min(Math.max(now - lastTick, 0), 100);
      lastTick = now;
      lastIdlePaint = now;
      dashPhaseRef.current = (dashPhaseRef.current + dtMs * 0.027) % 26;
      paintLiveCanvas(viewportRef.current);
      rafId = requestAnimationFrame(tick);
    };

    const scheduleIfVisible = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        return;
      }
      if (rafId === null && hasSelectionOverlay) {
        lastTick = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    scheduleIfVisible();
    document.addEventListener('visibilitychange', scheduleIfVisible);
    return () => {
      document.removeEventListener('visibilitychange', scheduleIfVisible);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    paintLiveCanvas,
    canvasSize,
    viewport,
    stageSlice.hasLiveGesture,
    stageSlice.pdfDocument,
    stageSlice.activeDrawingPDFPageIndex,
    stageSlice.isQuickConnecting,
    stageSlice.fillAutoClose,
    stageSlice.fillDrawOutline,
    stageSlice.fillOpacity,
    stageSlice.fillPresetIndex,
    stageSlice.penPresetIndex,
    stageSlice.penThickness,
    stageSlice.selectionBoundary,
    stageSlice.selectedPDFRedactionId,
    stageSlice.selectedPDFLoupeId,
    stageSlice.selectedStrokeIds,
    stageSlice.selectedFillIds,
    stageSlice.selectedImageIds,
    stageSlice.selectedShapeIds,
    stageSlice.selectedTextIds,
    stageSlice.placedImages,
    stageSlice.shapes,
    stageSlice.textLabels,
    stageSlice.isEditingText,
    stageSlice.editingTextId,
    stageSlice.currentTool,
    stageSlice.isMovingSelection,
    stageSlice.isRotating,
    stageSlice.selectionRotationAngle,
    stageSlice.appSettings.isDarkMode,
    stageSlice.appSettings.isWarmPaper,
    stageSlice.eraserSize,
    hasSelectionOverlay,
  ]);

  // Wheel pan & pinch-zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const flushWheelFrame = () => {
      wheelRafRef.current = null;
      let cur = viewportRef.current;
      let changed = false;

      const z = pendingWheelZoomRef.current;
      pendingWheelZoomRef.current = null;
      if (z) {
        const maxScale = pdfDocRef.current ? PDF_MAX_SCALE : 8;
        const nextScale = Math.min(Math.max(cur.scale * z.factor, 0.15), maxScale);
        const ratio = nextScale / cur.scale;
        cur = clampViewportForMode({
          offsetX: z.mx - (z.mx - cur.offsetX) * ratio,
          offsetY: z.my - (z.my - cur.offsetY) * ratio,
          scale: nextScale,
        });
        changed = true;
      }

      let { dx, dy } = pendingWheelDeltaRef.current;
      pendingWheelDeltaRef.current.dx = 0;
      pendingWheelDeltaRef.current.dy = 0;
      if (dx !== 0 || dy !== 0) {
        const activeDoc = pdfDocRef.current;
        if (activeDoc && activeDoc.scrollMode === 'continuousHorizontal') {
          const sz = canvasSizeRef.current;
          const activePage = pdfSpreadRect(activeDoc, currentPDFPageRef.current);
          if (activePage.height * cur.scale <= sz.height + 1) {
            if (Math.abs(dy) > Math.abs(dx)) {
              dx = dy;
            }
            dy = 0;
          }
        }
        cur = clampViewportForMode({
          offsetX: cur.offsetX - dx,
          offsetY: cur.offsetY - dy,
          scale: cur.scale,
        });
        changed = true;
      }

      if (changed) {
        applyImperativeViewport(cur, 120);
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const modeScale =
        e.deltaMode === 1
          ? 16
          : e.deltaMode === 2
            ? Math.max(canvasSizeRef.current.height * 0.85, 400)
            : 1;
      const normDx = e.deltaX * modeScale;
      const normDy = e.deltaY * modeScale;
      if (e.ctrlKey || e.metaKey) {
        let rect = containerRectRef.current;
        if (!rect) {
          rect = el.getBoundingClientRect();
          containerRectRef.current = rect;
        }
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        stopScrollInertia();
        notifyZoomHudThrottled();
        if (pdfZoomLockedRef.current) return;
        if (pdfDocRef.current) {
          drawingStore.markPDFZoomFree();
        }
        const factor = Math.exp(-normDy * 0.008);
        if (pendingWheelZoomRef.current) {
          pendingWheelZoomRef.current.factor *= factor;
          pendingWheelZoomRef.current.mx = mx;
          pendingWheelZoomRef.current.my = my;
        } else {
          pendingWheelZoomRef.current = { factor, mx, my };
        }
        if (wheelRafRef.current === null) {
          wheelRafRef.current = requestAnimationFrame(flushWheelFrame);
        }
      } else {
        stopScrollInertia();
        // Vsync-batched wheel scrolling: coalesce high-frequency trackpad events into 1 update per frame
        pendingWheelDeltaRef.current.dx += normDx;
        pendingWheelDeltaRef.current.dy += normDy;
        if (pdfDocRef.current) {
          const fast = Math.hypot(normDx, normDy) > 32;
          isPDFScrollingFastRef.current = fast;
          if (scrollSettleTimerRef.current !== null) {
            window.clearTimeout(scrollSettleTimerRef.current);
          }
          scrollSettleTimerRef.current = window.setTimeout(() => {
            scrollSettleTimerRef.current = null;
            if (isPDFScrollingFastRef.current) {
              isPDFScrollingFastRef.current = false;
              setPdfTileRevision((r) => r + 1);
            }
            commitSettledViewport();
            syncCurrentPDFPageFromViewport();
          }, 90);
        }
        if (wheelRafRef.current === null) {
          wheelRafRef.current = requestAnimationFrame(flushWheelFrame);
        }
      }
    };
    const onGesture = (e: Event) => {
      if (pdfZoomLockedRef.current) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', onGesture, { passive: false });
    el.addEventListener('gesturechange', onGesture, { passive: false });
    el.addEventListener('gestureend', onGesture, { passive: false });
    return () => {
      if (scrollSettleTimerRef.current !== null) {
        window.clearTimeout(scrollSettleTimerRef.current);
        scrollSettleTimerRef.current = null;
      }
      if (wheelRafRef.current !== null) {
        cancelAnimationFrame(wheelRafRef.current);
        wheelRafRef.current = null;
      }
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGesture);
      el.removeEventListener('gesturechange', onGesture);
      el.removeEventListener('gestureend', onGesture);
    };
  }, []);

  const toCanvas = (clientX: number, clientY: number): Point => {
    let rect = containerRectRef.current;
    if (!rect) {
      const el = containerRef.current;
      if (!el) return { x: 0, y: 0 };
      rect = el.getBoundingClientRect();
      containerRectRef.current = rect;
    }
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const v = viewportRef.current;
    const safeScale = Math.max(v.scale, 0.01);
    return { x: (sx - v.offsetX) / safeScale, y: (sy - v.offsetY) / safeScale };
  };

  const clearShapeHold = () => {
    if (shapeHoldTimer.current !== null) {
      window.clearTimeout(shapeHoldTimer.current);
      shapeHoldTimer.current = null;
    }
  };

  const scheduleShapeHold = (pt: Point) => {
    clearShapeHold();
    if (drawingStore.getSnapshot().appSettings.enableShapeDetection === false) return;
    shapeHoldAnchor.current = pt;
    shapeHoldTimer.current = window.setTimeout(() => {
      drawingStore.snapCurrentStrokeToShape();
    }, 500);
  };

  const scheduleLiveRepaint = () => {
    if (liveChannelRafRef.current === null) {
      liveChannelRafRef.current = requestAnimationFrame(() => {
        liveChannelRafRef.current = null;
        paintLiveRef.current(viewportRef.current);
      });
    }
  };

  const syncToolShadowPointer = (
    clientX: number | null,
    clientY: number | null,
    nativeEvt?: PointerEvent,
    isDown = false
  ) => {
    const snapShadow = drawingStore.getSnapshot();
    const shouldShow =
      clientX !== null &&
      clientY !== null &&
      !isPanning.current &&
      !spaceHeld.current &&
      !pdfReadingModeRef.current &&
      snapShadow.appSettings.showToolPointerShadow === true &&
      supportsToolPointerShadow(snapShadow.currentTool) &&
      !snapShadow.isEditingText &&
      snapShadow.activePDFOverlayTool === 'none' &&
      (!pdfDocRef.current || snapShadow.isPDFAnnotationMode) &&
      nativeEvt?.pointerType !== 'touch';
    if (!shouldShow || clientX === null || clientY === null) {
      if (toolShadowPointerRef.current !== null) {
        toolShadowPointerRef.current = null;
        scheduleLiveRepaint();
      }
      return;
    }
    let rect = containerRectRef.current;
    if (!rect && containerRef.current) {
      rect = containerRef.current.getBoundingClientRect();
      containerRectRef.current = rect;
    }
    const screenPt = {
      x: clientX - (rect?.left ?? 0),
      y: clientY - (rect?.top ?? 0),
    };
    const angles = anglesFromPointerEvent({
      pointerType: nativeEvt?.pointerType ?? 'mouse',
      tiltX: nativeEvt?.tiltX,
      tiltY: nativeEvt?.tiltY,
      altitudeAngle: (nativeEvt as PointerEvent & { altitudeAngle?: number })?.altitudeAngle,
      azimuthAngle: (nativeEvt as PointerEvent & { azimuthAngle?: number })?.azimuthAngle,
    });
    toolShadowPointerRef.current = {
      screenPt,
      azimuth: angles.azimuth,
      altitude: angles.altitude,
      zOffset: isDown ? 0 : 0.18,
      isStylus: nativeEvt?.pointerType === 'pen',
      isDown,
    };
    scheduleLiveRepaint();
  };

  const updateDynamicCursor = (clientX: number, clientY: number, nativeEvt?: PointerEvent) => {
    syncToolShadowPointer(clientX, clientY, nativeEvt, false);
    const snapCursor = drawingStore.getSnapshot();
    const showEraserPtr =
      snapCursor.currentTool === 'eraser' &&
      !snapCursor.isEditingText &&
      (!pdfDocRef.current || snapCursor.isPDFAnnotationMode);
    if (showEraserPtr) {
      eraserPointerCanvasRef.current = toCanvas(clientX, clientY);
      scheduleLiveRepaint();
    } else if (eraserPointerCanvasRef.current !== null) {
      eraserPointerCanvasRef.current = null;
      scheduleLiveRepaint();
    }

    if (isPanning.current) {
      applyCursor('grabbing');
      return;
    }
    if (spaceHeld.current || pdfReadingModeRef.current) {
      applyCursor('grab');
      return;
    }
    if (state.isEditingText) {
      applyCursor('default');
      return;
    }
    if (state.currentTool === 'text') {
      const cpText = toCanvas(clientX, clientY);
      const scaleText = Math.max(viewportRef.current.scale, 0.01);
      if (state.isRotating) {
        applyCursor('grabbing');
      } else if (drawingStore.isMoving) {
        applyCursor('move');
      } else if (state.selectedTextIds.length > 0 && drawingStore.hitTestRotateHandle(cpText, scaleText)) {
        applyCursor('grab');
      } else {
        const textZone = drawingStore.hitTestSelectedTextZone(cpText, scaleText);
        if (textZone) {
          applyCursor(textZone.zone === 'edge' ? 'move' : 'text');
        } else {
          applyCursor('text');
        }
      }
      return;
    }
    if (state.activePDFOverlayTool !== 'none') {
      applyCursor('crosshair');
      return;
    }
    if (!isSelectionTool(state.currentTool)) {
      applyCursor(defaultToolCursorRef.current);
      return;
    }

    const cp = toCanvas(clientX, clientY);
    const scale = Math.max(viewportRef.current.scale, 0.01);

    if (drawingStore.isResizing) {
      if (drawingStore.resizeImageId) {
        const img = state.placedImages.find((im) => im.id === drawingStore.resizeImageId);
        applyCursor(resizeCssCursor(drawingStore.resizeCorner, img?.rotation ?? 0));
        return;
      }
      if (drawingStore.resizeShapeId) {
        const sh = state.shapes.find((x) => x.id === drawingStore.resizeShapeId);
        if (sh) {
          applyCursor(
            isLineLikeShape(sh.kind) ? 'move' : resizeCssCursor(drawingStore.resizeCorner, sh.rotation ?? 0)
          );
          return;
        }
      }
    }
    if (state.isRotating) {
      applyCursor('grabbing');
      return;
    }
    if (state.isQuickConnecting) {
      applyCursor('crosshair');
      return;
    }
    if (drawingStore.isMoving) {
      applyCursor('move');
      return;
    }

    if (drawingStore.hitTestQuickConnectHandle(cp, scale)) {
      applyCursor('crosshair');
      return;
    }

    const resizeHit = drawingStore.hitTestResizeHandle(cp, scale);
    if (resizeHit) {
      const img = state.placedImages.find((im) => im.id === resizeHit.imgId);
      applyCursor(resizeCssCursor(resizeHit.corner, img?.rotation ?? 0));
      return;
    }

    const shapeHit = drawingStore.hitTestShapeHandle(cp, scale);
    if (shapeHit) {
      const sh = state.shapes.find((x) => x.id === shapeHit.shapeId);
      if (sh) {
        applyCursor(
          isLineLikeShape(sh.kind) ? 'move' : resizeCssCursor(shapeHit.handleIndex, sh.rotation ?? 0)
        );
        return;
      }
    }

    if (drawingStore.hitTestRotateHandle(cp, scale)) {
      applyCursor('grab');
      return;
    }

    const textZone = drawingStore.hitTestSelectedTextZone(cp, scale);
    if (textZone) {
      applyCursor(textZone.zone === 'edge' ? 'move' : 'text');
      return;
    }

    if (
      drawingStore.hasSelection &&
      (drawingStore.isPointOnSelectedItem(cp) ||
        (state.selectionBoundary.length > 0 && drawingStore.isPointInSelectionBoundary(cp)))
    ) {
      applyCursor('move');
      return;
    }

    applyCursor('default');
  };

  const PALM_CONTACT_THRESHOLD = 100; // CSS px — iPadOS fingertips report ~40-65px; only reject giant palm slabs
  const PEN_COOLDOWN_MS = 450;
  const PRE_PEN_ROLLBACK_MS = 280;
  const FINGER_PAN_DEADZONE_PX = 8;

  // Only treat large touch contacts as palm rejection when a stylus is active or was recently used,
  // because some Linux libinput / Windows touchscreen drivers report raw hardware width/height > 100
  // for ordinary fingertips.
  const isLargePalmContact = (
    e: React.PointerEvent<HTMLDivElement>,
    stylusPresent: boolean
  ): boolean =>
    stylusPresent &&
    e.pointerType === 'touch' &&
    (e.width > PALM_CONTACT_THRESHOLD || e.height > PALM_CONTACT_THRESHOLD);

  const abortActiveGesture = (revertPan = false) => {
    clearShapeHold();
    drawingStore.cancelFillDraw();
    const wasFast = isPDFScrollingFastRef.current;
    stopScrollInertia();
    if (isPanning.current) {
      isPanning.current = false;
      if (revertPan && panStartViewportRef.current) {
        const saved = panStartViewportRef.current;
        setClampedViewport((v) => ({ ...v, offsetX: saved.offsetX, offsetY: saved.offsetY }));
      } else if (pdfDocRef.current) {
        // Snap back any rubber-band overscroll if a touch pan was cancelled mid-overscroll
        setClampedViewport((v) => v);
      }
      panStartViewportRef.current = null;
      panMovedPastDeadzoneRef.current = true;
    }
    if (wasFast) {
      setPdfTileRevision((r) => r + 1);
    }
    drawingStore.cancelActiveInteraction();
    activePointerId.current = null;
    activePointerTypeRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current;
    if (!el) return;
    containerRectRef.current = el.getBoundingClientRect();

    const nowMs = performance.now();
    const stylusModeActive = state.appSettings.pencilOnly || state.sessionStylusMode;
    const stylusPresent =
      stylusModeActive ||
      isPenActiveRef.current ||
      (lastPenEndTimeRef.current > 0 && nowMs - lastPenEndTimeRef.current < 30_000);

    // Recover cleanly if a previous non-touch gesture lost its pointerup/pointercancel
    // (common on Windows/Linux Wayland/X11 when releasing outside the window or during focus shifts).
    if (
      e.pointerType !== 'touch' &&
      ((activePointerId.current !== null && activePointerId.current !== e.pointerId) ||
        isPanning.current)
    ) {
      abortActiveGesture(false);
    }

    if (e.pointerType === 'pen') {
      drawingStore.activateSessionStylusMode();
      isPenActiveRef.current = true;
      // Roll back any accidental palm/finger stroke or pan started right before the stylus landed
      if (activePointerTypeRef.current === 'touch') {
        const elapsed = nowMs - activeTouchStartTimeRef.current;
        abortActiveGesture(elapsed < PRE_PEN_ROLLBACK_MS);
      }
      // Clear any lingering touch points so a dropped palm touch can never cause phantom pinch-zoom later
      touchPoints.current.clear();
      ignoredTouchIdsRef.current.clear();
      resetPinchGestureState();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore if browser rejects capture on transient pointer
      }
    } else if (e.pointerType === 'touch') {
      // Ignore stray palm touches while stylus is actively down or with huge palm contact area
      if (isPenActiveRef.current || isLargePalmContact(e, stylusPresent)) {
        ignoredTouchIdsRef.current.add(e.pointerId);
        return;
      }

      // Per W3C Pointer Events, `isPrimary` on touch pointerdown means this is finger #1:
      // clear any stale ghost touch IDs that Safari may have dropped without firing pointerup/cancel.
      if (e.isPrimary) {
        touchPoints.current.clear();
        ignoredTouchIdsRef.current.clear();
        resetPinchGestureState();
      }

      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore if browser rejects capture on transient pointer
      }

      // Always track touch points so 2-finger pan/pinch works immediately
      touchPoints.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPoints.current.size >= 2) {
        for (const id of touchPoints.current.keys()) {
          ignoredTouchIdsRef.current.delete(id);
        }
        // Cancel any single-finger stroke/shape/pan started by finger #1 before entering pinch-zoom
        if (activePointerTypeRef.current === 'touch') {
          abortActiveGesture(true);
        }
        const pts = Array.from(touchPoints.current.values());
        const initialDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        lastPinchDist.current = initialDist;
        pinchInitialDistRef.current = initialDist;
        pinchZoomAttemptedRef.current = false;
        lastPinchCenter.current = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        return;
      }

      // When finger-drawing (not in stylus mode), block single-finger marks during brief post-pen cooldown
      if (!stylusModeActive && nowMs - lastPenEndTimeRef.current < PEN_COOLDOWN_MS) {
        ignoredTouchIdsRef.current.add(e.pointerId);
        return;
      }
    } else {
      // In PDF Reading Mode, let right-click / Ctrl+click pass through naturally for browser context menu
      if (
        pdfReadingModeRef.current &&
        (e.button === 2 || (e.pointerType === 'mouse' && e.ctrlKey && e.button === 0))
      ) {
        return;
      }
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore if browser rejects capture on transient pointer
      }
    }

    const isMiddleClick = e.button === 1;
    // Some Windows Ink / Linux Wacom drivers emit button === -1 with primary contact bit (buttons & 1)
    const isPrimaryContact =
      e.button === 0 || (e.pointerType === 'pen' && e.button === -1 && (e.buttons & 1) !== 0);

    // Phase 2: Active PDF overlay tool (Sticky Note / Redaction drag / Loupe)
    if (
      state.pdfDocument &&
      state.activePDFOverlayTool !== 'none' &&
      !isMiddleClick &&
      isPrimaryContact
    ) {
      const cpClick = toCanvas(e.clientX, e.clientY);
      const hitPage = pdfPageIndexAtPoint(
        state.pdfDocument,
        cpClick,
        state.currentPDFPageIndex
      );
      if (hitPage !== null) {
        const pr = pdfPageRect(state.pdfDocument, hitPage);
        const nx = (cpClick.x - pr.x) / Math.max(pr.width, 1);
        const ny = (cpClick.y - pr.y) / Math.max(pr.height, 1);
        if (state.activePDFOverlayTool === 'stickyNote') {
          drawingStore.addPDFStickyNote(hitPage, nx, ny);
        } else if (state.activePDFOverlayTool === 'redaction') {
          activePointerId.current = e.pointerId;
          activePointerTypeRef.current = e.pointerType;
          drawingStore.beginPDFRedactionDrag(hitPage, { x: nx, y: ny });
        } else if (state.activePDFOverlayTool === 'loupe') {
          drawingStore.addPDFLoupe(hitPage, nx, ny);
        }
        return;
      }
    }

    // Pointer tool dragging/selecting PDF Loupes and Redactions
    if (
      state.pdfDocument &&
      state.currentTool === 'pointer' &&
      state.activePDFOverlayTool === 'none' &&
      !isMiddleClick &&
      isPrimaryContact
    ) {
      const cpClick = toCanvas(e.clientX, e.clientY);
      const hitPage = pdfPageIndexAtPoint(
        state.pdfDocument,
        cpClick,
        state.currentPDFPageIndex
      );
      if (hitPage !== null) {
        const pr = pdfPageRect(state.pdfDocument, hitPage);
        const nx = (cpClick.x - pr.x) / Math.max(pr.width, 1);
        const ny = (cpClick.y - pr.y) / Math.max(pr.height, 1);
        const loupes = state.pdfDocument.loupes ?? [];
        for (let i = loupes.length - 1; i >= 0; i--) {
          const l = loupes[i];
          if (l.pageIndex !== hitPage) continue;
          const cx = pr.x + l.centerX * pr.width;
          const cy = pr.y + l.centerY * pr.height;
          const r = l.radius * Math.min(pr.width, pr.height);
          if (Math.hypot(cpClick.x - cx, cpClick.y - cy) <= r + 8) {
            activePointerId.current = e.pointerId;
            activePointerTypeRef.current = e.pointerType;
            drawingStore.selectPDFLoupe(l.id);
            drawingStore.recordUndoForOverlayDrag();
            draggingPDFOverlayRef.current = {
              kind: 'loupe',
              id: l.id,
              pageIndex: hitPage,
              offsetNorm: { x: nx - l.centerX, y: ny - l.centerY },
            };
            return;
          }
        }
        const redactions = state.pdfDocument.redactions ?? [];
        for (let i = redactions.length - 1; i >= 0; i--) {
          const r = redactions[i];
          if (r.pageIndex !== hitPage) continue;
          if (
            nx >= r.rect.x - 0.01 &&
            nx <= r.rect.x + r.rect.width + 0.01 &&
            ny >= r.rect.y - 0.01 &&
            ny <= r.rect.y + r.rect.height + 0.01
          ) {
            activePointerId.current = e.pointerId;
            activePointerTypeRef.current = e.pointerType;
            drawingStore.selectPDFRedaction(r.id);
            drawingStore.recordUndoForOverlayDrag();
            draggingPDFOverlayRef.current = {
              kind: 'redaction',
              id: r.id,
              pageIndex: hitPage,
              offsetNorm: { x: nx - r.rect.x, y: ny - r.rect.y },
            };
            return;
          }
        }
      }
    }
    if (pdfReadingModeRef.current && e.pointerType === 'pen') {
      drawingStore.setPDFAnnotationMode(true);
      pdfReadingModeRef.current = false;
    }
    const touchPanMode = state.appSettings.touchPanMode ?? 'singleFinger';
    const isPDFReadingPan =
      pdfReadingModeRef.current &&
      ((e.pointerType === 'mouse' && e.button === 0 && !e.ctrlKey) ||
        (e.pointerType === 'touch' && touchPanMode === 'singleFinger'));
    if (
      e.pointerType === 'touch' &&
      touchPanMode === 'twoFingers' &&
      (pdfReadingModeRef.current ||
        (stylusModeActive && !isSelectionTool(state.currentTool) && state.currentTool !== 'text'))
    ) {
      return;
    }
    // When touchPanMode is 'singleFinger', stylus mode lets 1 finger pan canvas/PDF cleanly;
    // when 'twoFingers', 1-finger touch pan is disabled and 2-finger pan handles movement.
    const isPDFSingleFingerScroll = isPDFReadingPan;
    const isFingerPan =
      isPDFSingleFingerScroll ||
      (stylusModeActive &&
        touchPanMode === 'singleFinger' &&
        e.pointerType === 'touch' &&
        !isSelectionTool(state.currentTool) &&
        state.currentTool !== 'text');

    if (isMiddleClick || isFingerPan || spaceHeld.current) {
      stopScrollInertia();
      isPanning.current = true;
      activePointerId.current = e.pointerId;
      activePointerTypeRef.current = e.pointerType;
      lastPanPos.current = { x: e.clientX, y: e.clientY };
      panVelocityRef.current = { vx: 0, vy: 0, lastTs: nowMs };
      panStartClientPosRef.current = { x: e.clientX, y: e.clientY };
      panStartViewportRef.current = {
        offsetX: viewportRef.current.offsetX,
        offsetY: viewportRef.current.offsetY,
      };
      // Require small deadzone for stylus-mode finger pan; single-finger PDF scroll starts immediately
      panMovedPastDeadzoneRef.current = !isFingerPan || isPDFSingleFingerScroll;
      if (e.pointerType === 'touch') {
        activeTouchStartTimeRef.current = nowMs;
      }
      applyCursor('grabbing');
      return;
    }

    stopScrollInertia();

    if (
      !state.isEditingText &&
      !pdfReadingModeRef.current &&
      (e.button === 2 || (e.pointerType === 'mouse' && e.ctrlKey && e.button === 0))
    ) {
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // ignore if not captured
      }
      drawingStore.lastCanvasTapLocation = toCanvas(e.clientX, e.clientY);
      onOpenRadialPalette?.({ x: e.clientX, y: e.clientY, flickGesture: true });
      return;
    }

    if (e.button !== 0 && e.pointerType === 'mouse') return;

    if (e.pointerType === 'pen' && (e.button === 5 || (e.buttons & 32) !== 0)) {
      drawingStore.toggleEraserFromStylus();
    }

    onBeginDraw?.();
    const cp = toCanvas(e.clientX, e.clientY);
    const scale = Math.max(viewportRef.current.scale, 0.01);
    drawingStore.lastCanvasTapLocation = cp;

    if (state.isEditingText) {
      drawingStore.commitTextEditing();
      const existing = drawingStore.hitTestTextLabel(cp);
      if (existing && (state.currentTool === 'text' || isSelectionTool(state.currentTool))) {
        drawingStore.selectElement(cp, scale);
        lastTextTapRef.current = { id: existing.id, time: Date.now() };
        lastSelectTapRef.current = Date.now();
        activePointerId.current = e.pointerId;
        activePointerTypeRef.current = e.pointerType;
        drawingStore.beginMove(cp, scale);
      }
      return;
    }

    activePointerId.current = e.pointerId;
    activePointerTypeRef.current = e.pointerType;
    if (e.pointerType === 'touch') {
      activeTouchStartTimeRef.current = nowMs;
    }

    if (isSelectionTool(state.currentTool)) {
      const hasSel = drawingStore.hasSelection || state.selectionBoundary.length > 0;
      if (hasSel) {
        if (drawingStore.hitTestRotateHandle(cp, scale)) {
          drawingStore.beginRotate(cp, scale);
          updateDynamicCursor(e.clientX, e.clientY);
          return;
        }
        const qcHit = drawingStore.hitTestQuickConnectHandle(cp, scale);
        if (qcHit) {
          drawingStore.beginQuickConnect(qcHit, cp, scale);
          updateDynamicCursor(e.clientX, e.clientY);
          return;
        }
        if (
          drawingStore.hitTestResizeHandle(cp, scale) !== null ||
          drawingStore.hitTestShapeHandle(cp, scale) !== null
        ) {
          drawingStore.beginMove(cp, scale);
          updateDynamicCursor(e.clientX, e.clientY);
          return;
        }
        const selectedTextZone = drawingStore.hitTestSelectedTextZone(cp, scale);
        if (selectedTextZone) {
          if (selectedTextZone.zone === 'interior') {
            lastSelectTapRef.current = 0;
            lastTextTapRef.current = { id: '', time: 0 };
            drawingStore.beginTextEditing(selectedTextZone.label.position, selectedTextZone.label.id);
            activePointerId.current = null;
            return;
          }
          const now = Date.now();
          lastSelectTapRef.current = now;
          lastTextTapRef.current = { id: selectedTextZone.label.id, time: now };
          drawingStore.beginMove(cp, scale);
          updateDynamicCursor(e.clientX, e.clientY);
          return;
        }
        const onSelected =
          drawingStore.isPointOnSelectedItem(cp) ||
          (state.selectionBoundary.length > 0 && drawingStore.isPointInSelectionBoundary(cp));
        if (onSelected) {
          const now = Date.now();
          const hitLbl = drawingStore.hitTestTextLabel(cp);
          if (
            hitLbl &&
            state.selectedTextIds.includes(hitLbl.id) &&
            ((lastTextTapRef.current.id === hitLbl.id && now - lastTextTapRef.current.time < 380) ||
              now - lastSelectTapRef.current < 380)
          ) {
            lastSelectTapRef.current = 0;
            lastTextTapRef.current = { id: '', time: 0 };
            drawingStore.beginTextEditing(hitLbl.position, hitLbl.id);
            activePointerId.current = null;
            return;
          }
          const selShapeSet = new Set(state.selectedShapeIds);
          let hitSelectedShape = null;
          if (selShapeSet.size > 0) {
            const shapeTol = Math.max(12, 14 / Math.max(scale, 0.1));
            for (let i = state.shapes.length - 1; i >= 0; i--) {
              const sh = state.shapes[i];
              if (!selShapeSet.has(sh.id)) continue;
              if (
                shapeContainsPoint(sh, cp, shapeTol) ||
                (!isLineLikeShape(sh.kind) && shapeContainsInteriorPoint(sh, cp, 6))
              ) {
                hitSelectedShape = sh;
                break;
              }
            }
          }
          if (
            hitSelectedShape &&
            ((lastShapeTapRef.current.id === hitSelectedShape.id &&
              now - lastShapeTapRef.current.time < 380) ||
              now - lastSelectTapRef.current < 380)
          ) {
            lastSelectTapRef.current = 0;
            lastShapeTapRef.current = { id: '', time: 0 };
            drawingStore.openShapeLabelEditor(hitSelectedShape.id);
            activePointerId.current = null;
            return;
          }
          if (now - lastSelectTapRef.current < 360) {
            lastSelectTapRef.current = 0;
            drawingStore.setQuickMenu(true, { x: e.clientX + 20, y: e.clientY - 12 });
            return;
          }
          lastSelectTapRef.current = now;
          if (hitLbl) {
            lastTextTapRef.current = { id: hitLbl.id, time: now };
          }
          if (hitSelectedShape) {
            lastShapeTapRef.current = { id: hitSelectedShape.id, time: now };
          }
          drawingStore.beginMove(cp, scale);
          return;
        }
        if (state.currentTool === 'pointer' && drawingStore.hasElement(cp, scale)) {
          drawingStore.selectElement(cp, scale);
          lastSelectTapRef.current = Date.now();
          drawingStore.beginMove(cp, scale);
          return;
        }
        const hitOtherText = drawingStore.hitTestTextLabel(cp);
        if (hitOtherText) {
          const now = Date.now();
          drawingStore.selectElement(cp, scale);
          lastSelectTapRef.current = now;
          lastTextTapRef.current = { id: hitOtherText.id, time: now };
          drawingStore.beginMove(cp, scale);
          return;
        }
        drawingStore.clearSelection();
        if (state.currentTool === 'pointer') {
          marqueeStartRef.current = cp;
          drawingStore.beginMarqueeSelection(cp);
        } else {
          drawingStore.pendingDeselectPoint = cp;
        }
        return;
      }

      if (state.currentTool === 'pointer' && drawingStore.hasElement(cp, scale)) {
        drawingStore.selectElement(cp, scale);
        lastSelectTapRef.current = Date.now();
        drawingStore.beginMove(cp, scale);
        return;
      }

      const hitText = drawingStore.hitTestTextLabel(cp);
      if (hitText) {
        const now = Date.now();
        drawingStore.selectElement(cp, scale);
        lastSelectTapRef.current = now;
        lastTextTapRef.current = { id: hitText.id, time: now };
        drawingStore.beginMove(cp, scale);
        return;
      }

      const now = Date.now();
      const onElement = drawingStore.hasElement(cp, scale);
      if (!onElement && now - lastEmptyTapRef.current < 360) {
        lastEmptyTapRef.current = 0;
        drawingStore.setQuickMenu(true, { x: e.clientX + 20, y: e.clientY - 12 });
        return;
      }
      lastEmptyTapRef.current = onElement ? 0 : now;
      if (state.currentTool === 'pointer') {
        marqueeStartRef.current = cp;
        drawingStore.beginMarqueeSelection(cp);
      } else {
        drawingStore.beginLasso(cp);
      }
      return;
    }

    if (state.currentTool === 'fill') {
      syncToolShadowPointer(e.clientX, e.clientY, e.nativeEvent, true);
      drawingStore.beginFillDraw(cp);
      return;
    }

    if (state.currentTool === 'shape') {
      drawingStore.beginShape(cp, scale);
      return;
    }

    if (state.currentTool === 'text') {
      if (state.selectedTextIds.length > 0 && drawingStore.hitTestRotateHandle(cp, scale)) {
        drawingStore.beginRotate(cp, scale);
        updateDynamicCursor(e.clientX, e.clientY);
        return;
      }
      const selectedTextZone = drawingStore.hitTestSelectedTextZone(cp, scale);
      if (selectedTextZone) {
        if (selectedTextZone.zone === 'interior') {
          lastTextTapRef.current = { id: '', time: 0 };
          activePointerId.current = null;
          drawingStore.beginTextEditing(selectedTextZone.label.position, selectedTextZone.label.id);
          return;
        }
        lastTextTapRef.current = { id: selectedTextZone.label.id, time: Date.now() };
        drawingStore.beginMove(cp, scale);
        updateDynamicCursor(e.clientX, e.clientY);
        return;
      }
      const existing = drawingStore.hitTestTextLabel(cp);
      if (existing) {
        const now = Date.now();
        if (lastTextTapRef.current.id === existing.id && now - lastTextTapRef.current.time < 380) {
          lastTextTapRef.current = { id: '', time: 0 };
          activePointerId.current = null;
          drawingStore.beginTextEditing(existing.position, existing.id);
          return;
        }
        lastTextTapRef.current = { id: existing.id, time: now };
        if (!state.selectedTextIds.includes(existing.id) || state.selectedTextIds.length !== 1) {
          drawingStore.selectElement(cp, scale);
        }
        drawingStore.beginMove(cp, scale);
        updateDynamicCursor(e.clientX, e.clientY);
        return;
      }
      lastTextTapRef.current = { id: '', time: 0 };
      if (drawingStore.hasSelection) {
        drawingStore.clearSelection();
        activePointerId.current = null;
        return;
      }
      activePointerId.current = null;
      drawingStore.beginTextEditing(cp);
      return;
    }

    if (state.currentTool === 'eraser') {
      eraserPointerCanvasRef.current = cp;
    }
    syncToolShadowPointer(e.clientX, e.clientY, e.nativeEvent, true);
    drawingStore.beginStroke(cp, state.currentTool === 'eraser');
    if (
      (state.currentTool === 'pen' || state.currentTool === 'sharpie' || state.currentTool === 'highlighter') &&
      drawingStore.getSnapshot().currentStroke !== null
    ) {
      scheduleShapeHold(cp);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'pen') {
      // If stylus moves with no buttons pressed, ensure active-pen lock is released
      if (e.buttons === 0) {
        isPenActiveRef.current = false;
      }
      // Keep palm-rejection cooldown fresh while hovering with a stylus (without locking out finger drawing)
      lastPenEndTimeRef.current = performance.now();
    }

    if (e.pointerType === 'touch') {
      if (isPenActiveRef.current) {
        return;
      }
      const stylusPresent =
        state.appSettings.pencilOnly ||
        state.sessionStylusMode ||
        (lastPenEndTimeRef.current > 0 && performance.now() - lastPenEndTimeRef.current < 30_000);
      // If a touch flattens into a giant palm slab mid-gesture, discard it immediately
      if (isLargePalmContact(e, stylusPresent)) {
        ignoredTouchIdsRef.current.add(e.pointerId);
        touchPoints.current.delete(e.pointerId);
        if (activePointerId.current === e.pointerId) {
          abortActiveGesture(true);
        }
        return;
      }
      // Keep tracked finger position updated even if finger #1 landed during cooldown so 2-finger pinch stays accurate
      if (touchPoints.current.has(e.pointerId) && ignoredTouchIdsRef.current.has(e.pointerId)) {
        touchPoints.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        return;
      }
      if (ignoredTouchIdsRef.current.has(e.pointerId)) {
        return;
      }
    }

    let rect = containerRectRef.current;
    if (!rect && containerRef.current) {
      rect = containerRef.current.getBoundingClientRect();
      containerRectRef.current = rect;
    }

    if (e.pointerType === 'touch' && touchPoints.current.has(e.pointerId)) {
      touchPoints.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPoints.current.size >= 2) {
        const pts = Array.from(touchPoints.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const center = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        if (lastPinchDist.current && lastPinchCenter.current && rect) {
          const factor = dist / Math.max(lastPinchDist.current, 1);
          const cumulativeRatio = pinchInitialDistRef.current
            ? dist / Math.max(pinchInitialDistRef.current, 1)
            : factor;
          if (!pinchZoomAttemptedRef.current && isIntentionalPinchZoom(cumulativeRatio)) {
            pinchZoomAttemptedRef.current = true;
          }
          const prevMx = lastPinchCenter.current.x - rect.left;
          const prevMy = lastPinchCenter.current.y - rect.top;
          const dx = center.x - lastPinchCenter.current.x;
          const dy = center.y - lastPinchCenter.current.y;
          const mx = center.x - rect.left;
          const my = center.y - rect.top;
          if (
            pinchZoomAttemptedRef.current &&
            (Math.abs(factor - 1) > 0.004 || pdfZoomLockedRef.current)
          ) {
            notifyZoomHudThrottled();
          }
          const allowZoomScale = pinchZoomAttemptedRef.current && !pdfZoomLockedRef.current;
          if (pdfDocRef.current && allowZoomScale && Math.abs(factor - 1) > 0.004) {
            drawingStore.markPDFZoomFree();
          }
          const v = viewportRef.current;
          const next = clampViewportForMode(
            !allowZoomScale
              ? { offsetX: v.offsetX + dx, offsetY: v.offsetY + dy, scale: v.scale }
              : (() => {
                  const maxScale = pdfDocRef.current ? PDF_MAX_SCALE : 8;
                  const nextScale = Math.min(Math.max(v.scale * factor, 0.15), maxScale);
                  const ratio = nextScale / v.scale;
                  return {
                    offsetX: mx - (prevMx - v.offsetX) * ratio,
                    offsetY: my - (prevMy - v.offsetY) * ratio,
                    scale: nextScale,
                  };
                })()
          );
          scheduleInteractiveViewport(next, 120);
        }
        lastPinchDist.current = dist;
        lastPinchCenter.current = center;
        return;
      }
    }

    if (activePointerId.current !== e.pointerId) {
      updateDynamicCursor(e.clientX, e.clientY, e.nativeEvent);
      return;
    }

    // Recover cleanly if a mouse button was released outside the Electron/browser window
    // and Chromium on Windows/Linux (X11/Wayland) did not deliver `pointerup`.
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      handlePointerUp(e);
      return;
    }

    if (isPanning.current) {
      if (!panMovedPastDeadzoneRef.current) {
        const dist = Math.hypot(
          e.clientX - panStartClientPosRef.current.x,
          e.clientY - panStartClientPosRef.current.y
        );
        if (dist < FINGER_PAN_DEADZONE_PX) return;
        panMovedPastDeadzoneRef.current = true;
        lastPanPos.current = { x: e.clientX, y: e.clientY };
        return;
      }
      const dx = e.clientX - lastPanPos.current.x;
      const dy = e.clientY - lastPanPos.current.y;
      lastPanPos.current = { x: e.clientX, y: e.clientY };
      const now = performance.now();
      const rawDt = (now - panVelocityRef.current.lastTs) / 1000;
      if (rawDt > 0.12) {
        panVelocityRef.current = { vx: 0, vy: 0, lastTs: now };
      } else if (rawDt >= 0.003) {
        const instVx = dx / rawDt;
        const instVy = dy / rawDt;
        // Exponential smoothing for stable flick velocity
        panVelocityRef.current = {
          vx: panVelocityRef.current.vx * 0.45 + instVx * 0.55,
          vy: panVelocityRef.current.vy * 0.45 + instVy * 0.55,
          lastTs: now,
        };
      }
      isPDFScrollingFastRef.current = Math.hypot(panVelocityRef.current.vx, panVelocityRef.current.vy) > 900;
      applyInteractivePDFPan(dx, dy);
      return;
    }

    const snap = drawingStore.getSnapshot();
    const cp = toCanvas(e.clientX, e.clientY);
    const scale = Math.max(viewportRef.current.scale, 0.01);

    if (snap.activePDFRedactionDrag && snap.pdfDocument) {
      const pr = pdfPageRect(snap.pdfDocument, snap.activePDFRedactionDrag.pageIndex);
      drawingStore.updatePDFRedactionDrag({
        x: (cp.x - pr.x) / Math.max(pr.width, 1),
        y: (cp.y - pr.y) / Math.max(pr.height, 1),
      });
      return;
    }

    if (draggingPDFOverlayRef.current && snap.pdfDocument) {
      const drag = draggingPDFOverlayRef.current;
      const pr = pdfPageRect(snap.pdfDocument, drag.pageIndex);
      const nx = (cp.x - pr.x) / Math.max(pr.width, 1) - drag.offsetNorm.x;
      const ny = (cp.y - pr.y) / Math.max(pr.height, 1) - drag.offsetNorm.y;
      if (drag.kind === 'loupe') {
        const existing = (snap.pdfDocument.loupes ?? []).find((l) => l.id === drag.id);
        if (existing) {
          drawingStore.updatePDFLoupe(
            {
              ...existing,
              centerX: Math.min(Math.max(nx, 0.04), 0.96),
              centerY: Math.min(Math.max(ny, 0.04), 0.96),
            },
            false
          );
        }
      } else {
        const existing = (snap.pdfDocument.redactions ?? []).find((r) => r.id === drag.id);
        if (existing) {
          drawingStore.updatePDFRedaction(
            {
              ...existing,
              rect: {
                ...existing.rect,
                x: Math.min(Math.max(nx, 0), Math.max(0, 1 - existing.rect.width)),
                y: Math.min(Math.max(ny, 0), Math.max(0, 1 - existing.rect.height)),
              },
            },
            false
          );
        }
      }
      return;
    }

    if (isSelectionTool(snap.currentTool)) {
      if (marqueeStartRef.current) {
        drawingStore.updateMarqueeSelection(marqueeStartRef.current, cp);
        return;
      }
      if (snap.isQuickConnecting) {
        drawingStore.updateShape(cp, e.shiftKey, scale);
        return;
      }
      if (drawingStore.pendingDeselectPoint) {
        const thresh = 6 / Math.max(scale, 0.1);
        if (distanceSquared(drawingStore.pendingDeselectPoint, cp) > thresh * thresh) {
          const start = drawingStore.pendingDeselectPoint;
          drawingStore.pendingDeselectPoint = null;
          drawingStore.beginLasso(start);
          drawingStore.addLassoPoint(cp);
        }
        return;
      }
      if (snap.isRotating) {
        drawingStore.updateRotate(cp, e.shiftKey);
        return;
      }
      if (drawingStore.isMoving || drawingStore.isResizing) {
        const delta = {
          width: cp.x - drawingStore.lastMovePoint.x,
          height: cp.y - drawingStore.lastMovePoint.y,
        };
        drawingStore.moveSelected(delta, e.shiftKey, scale);
        drawingStore.lastMovePoint = cp;
        return;
      }
      if (snap.selectionLasso.length > 0) {
        drawingStore.addLassoPoint(cp);
      }
      return;
    }

    if (snap.currentTool === 'text') {
      if (snap.isRotating) {
        drawingStore.updateRotate(cp, e.shiftKey);
        return;
      }
      if (drawingStore.isMoving) {
        const delta = {
          width: cp.x - drawingStore.lastMovePoint.x,
          height: cp.y - drawingStore.lastMovePoint.y,
        };
        drawingStore.moveSelected(delta, e.shiftKey);
        drawingStore.lastMovePoint = cp;
      }
      return;
    }

    if (snap.currentTool === 'fill') {
      syncToolShadowPointer(e.clientX, e.clientY, e.nativeEvent, true);
      drawingStore.addFillDrawPoint(cp);
      return;
    }

    if (snap.currentTool === 'shape') {
      drawingStore.updateShape(cp, e.shiftKey, scale);
      return;
    }

    const nativeEvt = e.nativeEvent;
    let eventsToProcess: PointerEvent[] = [nativeEvt];
    if (typeof nativeEvt.getCoalescedEvents === 'function') {
      try {
        const coalesced = nativeEvt.getCoalescedEvents();
        if (coalesced && coalesced.length > 0) {
          const nativeFarFromOrigin = Math.hypot(nativeEvt.clientX, nativeEvt.clientY) > 10;
          const valid = coalesced.filter(
            (ev) =>
              Number.isFinite(ev.clientX) &&
              Number.isFinite(ev.clientY) &&
              !(nativeFarFromOrigin && ev.clientX === 0 && ev.clientY === 0)
          );
          if (valid.length > 0) {
            eventsToProcess = valid;
          }
        }
      } catch {
        eventsToProcess = [nativeEvt];
      }
    }

    const batchPts: Point[] = [];
    for (let i = 0; i < eventsToProcess.length; i++) {
      const ev = eventsToProcess[i];
      const pt = toCanvas(ev.clientX, ev.clientY);
      if (Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        batchPts.push(pt);
      }
    }
    if (batchPts.length > 0) {
      syncToolShadowPointer(e.clientX, e.clientY, nativeEvt, true);
      if (snap.currentTool === 'pen' || snap.currentTool === 'sharpie' || snap.currentTool === 'highlighter') {
        const lastPt = batchPts[batchPts.length - 1];
        if (Math.hypot(lastPt.x - shapeHoldAnchor.current.x, lastPt.y - shapeHoldAnchor.current.y) > 6 / Math.max(scale, 0.1)) {
          scheduleShapeHold(lastPt);
        }
      }
      if (batchPts.length > 0 && snap.currentTool === 'eraser') {
        eraserPointerCanvasRef.current = batchPts[batchPts.length - 1];
      }
      drawingStore.addStrokePoints(batchPts);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const isPDFReading = Boolean(state.pdfDocument && !state.isPDFAnnotationMode);
    if (
      !state.isEditingText &&
      !isPDFReading &&
      (e.button === 2 || (e.pointerType === 'mouse' && e.ctrlKey && e.button === 0))
    ) {
      return;
    }
    if (e.pointerType === 'pen') {
      isPenActiveRef.current = false;
      lastPenEndTimeRef.current = performance.now();
    } else if (e.pointerType === 'touch') {
      ignoredTouchIdsRef.current.delete(e.pointerId);
      touchPoints.current.delete(e.pointerId);
      if (touchPoints.current.size < 2) {
        resetPinchGestureState();
      }
    }
    if (activePointerId.current !== e.pointerId) return;
    activePointerId.current = null;
    activePointerTypeRef.current = null;
    clearShapeHold();

    if (isPanning.current) {
      isPanning.current = false;
      panStartViewportRef.current = null;
      panMovedPastDeadzoneRef.current = true;
      updateDynamicCursor(e.clientX, e.clientY);
      startScrollInertia();
      return;
    }

    const upSnap = drawingStore.getSnapshot();
    if (upSnap.activePDFRedactionDrag) {
      drawingStore.commitPDFRedactionDrag();
      updateDynamicCursor(e.clientX, e.clientY);
      return;
    }
    if (draggingPDFOverlayRef.current) {
      draggingPDFOverlayRef.current = null;
      updateDynamicCursor(e.clientX, e.clientY);
      return;
    }

    const scale = Math.max(viewportRef.current.scale, 0.01);
    if (isSelectionTool(upSnap.currentTool)) {
      if (marqueeStartRef.current) {
        marqueeStartRef.current = null;
        drawingStore.endMarqueeSelection(scale);
      } else if (upSnap.isQuickConnecting) {
        drawingStore.endShape();
      } else if (drawingStore.pendingDeselectPoint) {
        const tap = drawingStore.pendingDeselectPoint;
        drawingStore.pendingDeselectPoint = null;
        drawingStore.selectElement(tap, scale);
      } else if (upSnap.isRotating) {
        drawingStore.commitRotate();
      } else if (drawingStore.isMoving || drawingStore.isResizing) {
        drawingStore.commitMove();
      } else if (upSnap.selectionLasso.length > 0) {
        const wasTap = upSnap.selectionLasso.length < 3;
        drawingStore.endLasso(scale);
        if (wasTap) {
          const single = drawingStore.selectedSingleShape;
          if (single) {
            const now = Date.now();
            lastSelectTapRef.current = now;
            lastShapeTapRef.current = { id: single.id, time: now };
          }
        }
      }
      updateDynamicCursor(e.clientX, e.clientY);
      return;
    }

    if (upSnap.currentTool === 'shape') {
      drawingStore.endShape();
      return;
    }

    if (upSnap.currentTool === 'text') {
      if (upSnap.isRotating) {
        drawingStore.commitRotate();
      } else if (drawingStore.isMoving) {
        drawingStore.commitMove();
      }
      updateDynamicCursor(e.clientX, e.clientY);
      return;
    }

    if (upSnap.currentTool === 'fill') {
      drawingStore.endFillDraw(scale);
    } else {
      drawingStore.endStroke(scale);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'pen') {
      isPenActiveRef.current = false;
      lastPenEndTimeRef.current = performance.now();
    } else if (e.pointerType === 'touch') {
      ignoredTouchIdsRef.current.delete(e.pointerId);
      touchPoints.current.delete(e.pointerId);
      if (touchPoints.current.size < 2) {
        resetPinchGestureState();
      }
    }
    if (activePointerId.current === e.pointerId) {
      abortActiveGesture(true);
      updateDynamicCursor(e.clientX, e.clientY);
    }
  };

  // Drag-and-drop files & images onto canvas
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (isExternalFileDrag(e.dataTransfer)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    markDropEventHandled(e.nativeEvent);
    const dropPt = toCanvas(e.clientX, e.clientY);
    onDropFiles?.(e.dataTransfer, dropPt);
  };

  return (
    <div
      ref={containerRef}
      className="canvas-stage"
      style={{ cursor: defaultToolCursor }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(e) => {
        const isPDFReading = Boolean(state.pdfDocument && !state.isPDFAnnotationMode);
        if (!state.isEditingText && !isPDFReading) {
          e.preventDefault();
        }
      }}
      onLostPointerCapture={(e) => {
        if (e.pointerType === 'pen') {
          isPenActiveRef.current = false;
        } else if (e.pointerType === 'touch') {
          ignoredTouchIdsRef.current.delete(e.pointerId);
          touchPoints.current.delete(e.pointerId);
          if (touchPoints.current.size < 2) {
            resetPinchGestureState();
          }
          if (activePointerId.current === e.pointerId) {
            abortActiveGesture(false);
          }
        } else if (activePointerId.current === e.pointerId && e.buttons === 0) {
          handlePointerUp(e);
        }
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'pen') {
          isPenActiveRef.current = false;
        }
        let needsRepaint = false;
        if (eraserPointerCanvasRef.current !== null) {
          eraserPointerCanvasRef.current = null;
          needsRepaint = true;
        }
        if (toolShadowPointerRef.current !== null) {
          toolShadowPointerRef.current = null;
          needsRepaint = true;
        }
        if (needsRepaint) {
          paintLiveRef.current(viewportRef.current);
        }
        applyCursor(defaultToolCursorRef.current);
      }}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <canvas ref={bgCanvasRef} className="canvas-layer" />
      <canvas ref={committedCanvasRef} className="canvas-layer" />
      <canvas ref={liveCanvasRef} className="canvas-layer" />
      {state.pdfDocument && (() => {
        const safeScale = Math.max(viewport.scale, 0.01);
        const visRect = {
          x: -viewport.offsetX / safeScale,
          y: -viewport.offsetY / safeScale,
          width: canvasSize.width / safeScale,
          height: canvasSize.height / safeScale,
        };
        const visiblePages = pdfVisiblePageIndices(
          state.pdfDocument,
          visRect,
          state.currentPDFPageIndex
        );
        settledVisiblePagesKeyRef.current = visiblePages.join(',');
        return (
          <div
            ref={pdfOverlayContainerRef}
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              willChange: 'transform',
            }}
          >
            <PDFTextLayer
              pdfDocument={state.pdfDocument}
              textIndex={pdfTextIndex}
              visiblePages={visiblePages}
              viewport={viewport}
              enableTextSelection={!state.isPDFAnnotationMode}
              enableLinks={!state.isPDFAnnotationMode}
              onJumpToPage={(idx) => drawingStore.goToPDFPage(idx, undefined, true)}
              onCreateMarkup={(pageIndex, kind, rects, color, quotedText) =>
                drawingStore.addPDFTextMarkup(pageIndex, kind, rects, color, quotedText)
              }
            />
            {pdfFormWidgets.length > 0 && !state.isPDFAnnotationMode && (
              <PDFFormLayer
                pdfDocument={state.pdfDocument}
                widgets={pdfFormWidgets}
                storedFields={state.pdfDocument.formFields ?? []}
                visiblePageIndices={visiblePages}
                viewport={viewport}
                interactive={!state.isPDFAnnotationMode}
                onUpdateField={(field) => drawingStore.updatePDFFormField(field)}
              />
            )}
            <PDFMarkupOverlays
              pdfDocument={state.pdfDocument}
              offsetX={viewport.offsetX}
              offsetY={viewport.offsetY}
              scale={safeScale}
              viewportWidth={canvasSize.width}
              viewportHeight={canvasSize.height}
              activeSinglePage={state.currentPDFPageIndex}
              activeNoteId={state.activePDFStickyNoteId}
              onActiveNoteIdChange={(id) => drawingStore.setActivePDFStickyNoteId(id)}
              onUpdateStickyNote={(n) => drawingStore.updatePDFStickyNote(n)}
              onDeleteStickyNote={(id) => drawingStore.deletePDFStickyNote(id)}
              onDeleteRedaction={(id) => drawingStore.deletePDFRedaction(id)}
              onUpdateLoupe={(l) => drawingStore.updatePDFLoupe(l)}
              onDeleteLoupe={(id) => drawingStore.deletePDFLoupe(id)}
              interactive
            />
          </div>
        );
      })()}
      {state.isToolbarVisible &&
        hasFloatingSel &&
        (() => {
          const bounds = drawingStore.getSelectionBoundsRect(6);
          if (!bounds) return null;
          const safeScale = Math.max(viewport.scale, 0.1);
          const minX = bounds.x * safeScale + viewport.offsetX;
          const minY = bounds.y * safeScale + viewport.offsetY;
          const maxX = (bounds.x + bounds.width) * safeScale + viewport.offsetX;
          const maxY = (bounds.y + bounds.height) * safeScale + viewport.offsetY;
          if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
          const pillHalfW = Math.min(
            Math.max(floatingSelSize.width * 0.5, 90),
            Math.max(90, canvasSize.width * 0.5 - 12)
          );
          const pillH = Math.max(floatingSelSize.height, 40);
          const topClearance =
            !state.isToolbarTucked && state.appSettings.toolbarDockEdge === 'top' ? 68 : 14;
          const bottomClearance =
            !state.isToolbarTucked && state.appSettings.toolbarDockEdge === 'bottom' ? 68 : 14;
          const centerX = Math.max(
            pillHalfW + 12,
            Math.min((minX + maxX) / 2, canvasSize.width - pillHalfW - 12)
          );
          // Clear top rotation handle (~34px above selection bounds)
          const showBelow = minY < pillH + 34 + topClearance;
          const top = showBelow
            ? Math.min(maxY + 16, Math.max(topClearance, canvasSize.height - pillH - bottomClearance))
            : Math.max(topClearance, minY - pillH - 34);
          return (
            <div
              ref={floatingSelAnchorRef}
              className={`floating-text-toolbar-anchor ${showBelow ? 'below' : 'above'}`}
              style={{ left: centerX, top }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <SelectionPill mode="floating" onEditImageCaption={onEditImageCaption} />
            </div>
          );
        })()}
      {state.isEditingText && (() => {
        const safeScale = Math.max(viewport.scale, 0.1);
        const scaledFont = Math.max(10, state.editingTextFontSize * safeScale);
        const visiblePlain = markdownPlainText(state.editingTextDraft);
        const lines = visiblePlain.split('\n');
        const longest = lines.reduce((m, l) => Math.max(m, l.replace(/\t/g, '    ').length), 0);
        const minW = Math.max(120 * safeScale, scaledFont * 6.8, (longest + 2) * scaledFont * 0.65 + 24);
        const minH = Math.max(scaledFont * 1.4, lines.length * scaledFont * 1.28 + 10);
        const left = state.editingTextPosition.x * safeScale + viewport.offsetX;
        const top = state.editingTextPosition.y * safeScale + viewport.offsetY;
        const approxBarHalfW = 195;
        const barCenterX = Math.max(
          approxBarHalfW + 12,
          Math.min(left + minW / 2, canvasSize.width - approxBarHalfW - 12)
        );
        const showBelow = top < 118;
        const barTop = showBelow ? Math.min(top + minH + 16, canvasSize.height - 96) : top - 16;
        return (
          <>
            <div
              className={`floating-text-toolbar-anchor ${showBelow ? 'below' : 'above'}`}
              style={{ left: barCenterX, top: barTop }}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <ToolSettingsPill tool="text" />
            </div>
            <div
              ref={inlineTextRef}
              contentEditable
              suppressContentEditableWarning
              className={`inline-text-editor rich-text-editor ${
                state.editingTextDraft.length === 0 ? 'is-empty' : ''
              }`}
              data-placeholder="Type text…"
              spellCheck={false}
              style={{
                left,
                top,
                minWidth: minW,
                minHeight: minH,
                fontSize: scaledFont,
                lineHeight: 1.28,
                fontWeight: state.editingTextIsBold ? 700 : 400,
                color: colorToCss(drawingStore.editingTextDisplayColor),
                transform: state.editingTextRotation
                  ? `rotate(${state.editingTextRotation}rad)`
                  : undefined,
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onInput={(e) => {
                const el = e.currentTarget;
                const md = editableDomToMarkdown(el, state.editingTextIsBold);
                drawingStore.setEditingTextDraft(md);
                syncInlineEditorState(el);
              }}
              onKeyUp={(e) => {
                syncInlineEditorState(e.currentTarget);
              }}
              onMouseUp={(e) => {
                syncInlineEditorState(e.currentTarget);
              }}
              onPaste={(e) => {
                e.preventDefault();
                const plain = e.clipboardData.getData('text/plain');
                if (plain) {
                  document.execCommand('insertText', false, plain);
                  const el = e.currentTarget;
                  drawingStore.setEditingTextDraft(editableDomToMarkdown(el, state.editingTextIsBold));
                  syncInlineEditorState(el);
                }
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                const mod = e.metaKey || e.ctrlKey;
                if (mod && !e.altKey) {
                  const k = e.key.toLowerCase();
                  let cmd: RichTextFormatCommand | null = null;
                  if (k === 'b' && !e.shiftKey) cmd = { kind: 'bold' };
                  else if (k === 'i' && !e.shiftKey) cmd = { kind: 'italic' };
                  else if (k === 'u' && !e.shiftKey) cmd = { kind: 'underline' };
                  else if (k === 'x' && e.shiftKey) cmd = { kind: 'strikethrough' };
                  else if ((k === 'e' || k === '`') && !e.shiftKey) cmd = { kind: 'code' };
                  else if ((k === '.' || k === '>') && e.shiftKey) cmd = { kind: 'superscript' };
                  else if ((k === ',' || k === '<') && e.shiftKey) cmd = { kind: 'subscript' };
                  if (cmd) {
                    e.preventDefault();
                    applyRichCommandAndSync(cmd);
                    return;
                  }
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  const el = e.currentTarget;
                  drawingStore.setEditingTextDraft(editableDomToMarkdown(el, state.editingTextIsBold));
                  drawingStore.commitTextEditing();
                } else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
                  e.preventDefault();
                  document.execCommand('insertText', false, '\t');
                  const el = e.currentTarget;
                  drawingStore.setEditingTextDraft(editableDomToMarkdown(el, state.editingTextIsBold));
                  syncInlineEditorState(el);
                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  drawingStore.setEditingTextDraft(editableDomToMarkdown(el, state.editingTextIsBold));
                  drawingStore.commitTextEditing();
                }
              }}
            />
          </>
        );
      })()}
    </div>
  );
});
