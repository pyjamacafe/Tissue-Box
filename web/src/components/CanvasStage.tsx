import React, { useEffect, useMemo, useRef, useState } from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import { isExternalFileDrag, markDropEventHandled } from '../utils/fileDrop';
import {
  canvasBackgroundFill,
  drawBackgroundGrid,
  drawCanvasItemsInZOrder,
  drawCanvasShape,
  drawPDFDeskBackdrop,
  drawStroke,
  loadHtmlImage,
} from '../engine/renderer';
import { imageBase64ToDataUrl } from '../engine/wbCodec';
import {
  boundingBox,
  CONNECTOR_EDGE_ANCHORS,
  distanceSquared,
  imageRotatedCorners,
  isLineLikeShape,
  shapeAnchorPoint,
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
import { extractPDFFormWidgets, type PDFFormWidget } from '../engine/pdfFormsAndSecurity';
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
  type ActiveRichTextState,
  type CodableColor,
  type Point,
  type RichTextFormatCommand,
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

function drawSmoothPolygon(
  ctx: CanvasRenderingContext2D,
  pts: Point[],
  close: boolean
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  let prev = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const pt = pts[i];
    ctx.quadraticCurveTo(prev.x, prev.y, (prev.x + pt.x) / 2, (prev.y + pt.y) / 2);
    prev = pt;
  }
  if (close) ctx.closePath();
}

export const CanvasStage: React.FC<CanvasStageProps> = ({
  boardId = null,
  showPDFSidebar = false,
  onAutoCollapsePDFSidebar,
  onBeginDraw,
  onEditImageCaption,
  onOpenRadialPalette,
  onDropFiles,
}) => {
  const state = useDrawingState();
  const boardIdRef = useRef<string | null>(boardId);
  boardIdRef.current = boardId;
  const canRecordLocationRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const containerRectRef = useRef<DOMRect | null>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const committedCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const inlineTextRef = useRef<HTMLDivElement>(null);
  const lastRichCmdIdRef = useRef<number>(0);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const [viewport, setViewport] = useState({ offsetX: 0, offsetY: 0, scale: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  drawingStore.updateCurrentViewport(viewport);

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
  const pdfZoomLockedRef = useRef(Boolean(state.pdfDocument && state.isPDFZoomLocked));
  pdfZoomLockedRef.current = Boolean(state.pdfDocument && state.isPDFZoomLocked);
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

  const applyInteractivePDFPan = (dx: number, dy: number) => {
    const doc = pdfDocRef.current;
    if (!doc || doc.scrollMode === 'singlePage') {
      setClampedViewport((v) => ({ ...v, offsetX: v.offsetX + dx, offsetY: v.offsetY + dy }));
      return;
    }
    setViewport((v) => {
      const proposed = { offsetX: v.offsetX + dx, offsetY: v.offsetY + dy, scale: v.scale };
      const clamped = clampPDFViewport(doc, proposed, canvasSizeRef.current, currentPDFPageRef.current);
      if (doc.scrollMode === 'continuousHorizontal') {
        let nextX = clamped.offsetX;
        if (Math.abs(proposed.offsetX - clamped.offsetX) > 0.5) {
          const maxOverscroll = 120;
          const candidateX = v.offsetX + dx * 0.32;
          nextX = Math.min(Math.max(candidateX, clamped.offsetX - maxOverscroll), clamped.offsetX + maxOverscroll);
        }
        return { offsetX: nextX, offsetY: clamped.offsetY, scale: clamped.scale };
      }
      let nextY = clamped.offsetY;
      // Gentle elastic rubber-band overscroll on Y while keeping X strictly clamped
      if (Math.abs(proposed.offsetY - clamped.offsetY) > 0.5) {
        const maxOverscroll = 120;
        const candidateY = v.offsetY + dy * 0.32;
        nextY = Math.min(Math.max(candidateY, clamped.offsetY - maxOverscroll), clamped.offsetY + maxOverscroll);
      }
      return { offsetX: clamped.offsetX, offsetY: nextY, scale: clamped.scale };
    });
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
        viewportRef.current = nextVp;
        setViewport(nextVp);
        syncCurrentPDFPageFromViewport(nextVp);

        if (
          nextSpeed < 22 &&
          Math.abs(nextX - clamped.offsetX) < 0.8 &&
          Math.abs(nextY - clamped.offsetY) < 0.8
        ) {
          inertiaRafRef.current = null;
          isPDFScrollingFastRef.current = false;
          const settled = clampPDFViewport(activeDoc, nextVp, canvasSizeRef.current, currentPDFPageRef.current);
          viewportRef.current = settled;
          setViewport(settled);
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
        setViewport((v) => ({ ...v, offsetX: v.offsetX + vx * dt, offsetY: v.offsetY + vy * dt }));
        if (Math.hypot(vx, vy) < 22) {
          inertiaRafRef.current = null;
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
    setViewport((prev) => {
      const candidate = typeof updater === 'function' ? updater(prev) : updater;
      return clampViewportForMode(candidate);
    });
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
    void extractPDFFormWidgets(pdfDataKey).then((widgets) => {
      if (!cancelled) setPdfFormWidgets(widgets);
    });
    return () => {
      cancelled = true;
      if (pdfRenderDebounceRef.current !== null) {
        window.clearTimeout(pdfRenderDebounceRef.current);
        pdfRenderDebounceRef.current = null;
      }
      pdfCacheRef.current = null;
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
      lastPinchDist.current = null;
      lastPinchCenter.current = null;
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
      setViewport({
        offsetX: start.offsetX + (clampedTarget.offsetX - start.offsetX) * ease,
        offsetY: start.offsetY + (clampedTarget.offsetY - start.offsetY) * ease,
        scale: start.scale + (clampedTarget.scale - start.scale) * ease,
      });
      if (p < 1) {
        animRafRef.current = requestAnimationFrame(step);
      } else {
        animRafRef.current = null;
        isAnimatingJumpRef.current = false;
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
  useEffect(() => {
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvasSize.width * dpr));
    const h = Math.max(1, Math.round(canvasSize.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
    if (state.pdfDocument) {
      drawPDFDeskBackdrop(ctx, canvasSize.width, canvasSize.height, state.appSettings.isDarkMode);
    } else {
      drawBackgroundGrid(
        ctx,
        canvasSize.width,
        canvasSize.height,
        state.appSettings.canvasBackground,
        state.appSettings.isDarkMode,
        state.appSettings.isWarmPaper,
        viewport.offsetX,
        viewport.offsetY,
        viewport.scale
      );
    }
  }, [
    canvasSize,
    viewport,
    state.pdfDocument,
    state.appSettings.canvasBackground,
    state.appSettings.isDarkMode,
    state.appSettings.isWarmPaper,
  ]);

  // Layer 2: Committed Strokes, Fills & Placed Images (plus Bounded PDF Pages when active)
  useEffect(() => {
    const canvas = committedCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvasSize.width * dpr));
    const h = Math.max(1, Math.round(canvasSize.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);

    const safeScale = Math.max(viewport.scale, 0.01);
    const pad = 60 / safeScale;
    const visibleRect = {
      x: -viewport.offsetX / safeScale - pad,
      y: -viewport.offsetY / safeScale - pad,
      width: canvasSize.width / safeScale + pad * 2,
      height: canvasSize.height / safeScale + pad * 2,
    };

    ctx.save();
    ctx.translate(viewport.offsetX, viewport.offsetY);
    ctx.scale(safeScale, safeScale);

    const penPresets = drawingStore.penPresets;
    const sharpiePresets = drawingStore.sharpiePresets;
    const highlighterPresets = drawingStore.highlighterPresets;
    const fillPresets = drawingStore.fillPresets;
    const shapePresets = drawingStore.shapePresets;
    const textPresets = drawingStore.textPresets;

    const lookupCachedImage = (img: (typeof state.placedImages)[number]) => {
      const cached = imageCacheRef.current.get(img.id);
      if (cached) return cached;
      loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64))
        .then((el) => {
          imageCacheRef.current.set(img.id, el);
          setViewport((v) => ({ ...v }));
        })
        .catch(() => {});
      return null;
    };

    const pdfDoc = state.pdfDocument;
    if (pdfDoc && pdfDoc.pageSizes.length > 0) {
      const visiblePages = pdfVisiblePageIndices(pdfDoc, visibleRect, state.currentPDFPageIndex);
      const cache = pdfCacheRef.current;
      const pageBgCss = pdfDoc.appearance === 'smartInvert' ? '#141416' : '#ffffff';
      const pagesNeedingUpgrade: number[] = [];

      drawingStore.spatialGrid.sync(state.strokes);

      for (const pageIdx of visiblePages) {
        const pr = pdfPageRect(pdfDoc, pageIdx);
        if (pr.width <= 0 || pr.height <= 0) continue;

        // 1. Optional drop shadow + paper sheet
        ctx.save();
        if (state.appSettings.showPDFPageShadow !== false) {
          ctx.shadowColor = state.appSettings.isDarkMode
            ? 'rgba(0, 0, 0, 0.55)'
            : 'rgba(0, 0, 0, 0.16)';
          ctx.shadowBlur = 18 / safeScale;
          ctx.shadowOffsetY = 5 / safeScale;
        }
        ctx.fillStyle = pageBgCss;
        ctx.fillRect(pr.x, pr.y, pr.width, pr.height);
        ctx.restore();

        // 2. Cached PDF page bitmap (applying appearance filter)
        const tile = cache ? cache.getBestCachedTile(pageIdx, safeScale) : null;
        if (tile) {
          ctx.save();
          if (pdfDoc.appearance === 'smartInvert') {
            ctx.filter = 'invert(0.92) hue-rotate(180deg)';
          }
          ctx.drawImage(tile.canvas, pr.x, pr.y, pr.width, pr.height);
          ctx.restore();
          if (!tile.isExact) {
            pagesNeedingUpgrade.push(pageIdx);
          }
        } else if (cache) {
          // Kick off immediate first-paint render when no tile exists yet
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
        ctx.strokeStyle = state.appSettings.isDarkMode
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
        if (state.pdfSearchMatches.length > 0) {
          const activeMatchId =
            state.pdfSearchMatches[state.pdfActiveSearchMatchIndex]?.id ?? null;
          drawPDFSearchHighlights(ctx, state.pdfSearchMatches, activeMatchId, pageIdx, pr);
        }

        const pageStrokeIndices = drawingStore.spatialGrid.queryIndices(pr);
        const pageStrokes = pageStrokeIndices
          .map((idx) => state.strokes[idx])
          .filter((s) => !s.isEraser);
        const livePageHighlighter =
          state.currentStroke?.isHighlighter && state.activeDrawingPDFPageIndex === pageIdx
            ? state.currentStroke
            : null;
        drawCanvasItemsInZOrder(ctx, {
          strokes: pageStrokes,
          placedImages: state.placedImages,
          fills: state.fills,
          shapes: state.shapes,
          textLabels: state.textLabels,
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
          skipTextId: state.isEditingText ? state.editingTextId : null,
          skipEraserStrokes: true,
          extraLiveHighlighterStroke: livePageHighlighter,
        });

        if (pdfDoc.loupes && pdfDoc.loupes.length > 0) {
          drawPDFLoupes(ctx, pdfDoc.loupes, pageIdx, pr, tile?.canvas ?? null);
        }
        if (pdfDoc.redactions && pdfDoc.redactions.length > 0) {
          drawPDFRedactions(ctx, pdfDoc.redactions, pageIdx, pr, true);
        }

        ctx.restore();
      }

      // Debounced (~120ms) lazy high-DPI tile upgrade after zoom/scroll settles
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
      return;
    }

    const canvasBgCss = canvasBackgroundFill(
      state.appSettings.isDarkMode,
      state.appSettings.isWarmPaper
    );
    drawingStore.spatialGrid.sync(state.strokes);
    const visibleIndices = drawingStore.spatialGrid.queryIndices(visibleRect);
    const visibleStrokes = visibleIndices.map((idx) => state.strokes[idx]);
    const liveHighlighterStroke = state.currentStroke?.isHighlighter ? state.currentStroke : null;

    drawCanvasItemsInZOrder(ctx, {
      strokes: visibleStrokes,
      placedImages: state.placedImages,
      fills: state.fills,
      shapes: state.shapes,
      textLabels: state.textLabels,
      penPresets,
      sharpiePresets,
      highlighterPresets,
      fillPresets,
      shapePresets,
      textPresets,
      isDarkMode: state.appSettings.isDarkMode,
      canvasBgCss,
      visibleRect,
      imageLookup: lookupCachedImage,
      skipTextId: state.isEditingText ? state.editingTextId : null,
      skipEraserStrokes: true,
      extraLiveHighlighterStroke: liveHighlighterStroke,
    });
    ctx.restore();
  }, [
    canvasSize,
    viewport,
    pdfTileRevision,
    state.pdfDocument,
    state.currentPDFPageIndex,
    state.activeDrawingPDFPageIndex,
    state.pdfSearchMatches,
    state.pdfActiveSearchMatchIndex,
    state.appSettings.showPDFPageShadow,
    state.committedRevision,
    state.strokes,
    state.fills,
    state.placedImages,
    state.shapes,
    state.textLabels,
    state.isEditingText,
    state.editingTextId,
    state.appSettings.isDarkMode,
    state.appSettings.isWarmPaper,
    state.currentStroke?.isHighlighter ? state.currentStroke : null,
  ]);

  // Layer 3: Live Stroke + Active Shape + Selection Lasso / Boundary / Handles / Rotation Handle & Badge
  const hasSelectionOverlay =
    state.selectionLasso.length > 0 ||
    state.selectionBoundary.length > 0 ||
    state.selectedImageIds.length > 0 ||
    state.selectedStrokeIds.length > 0 ||
    state.selectedFillIds.length > 0 ||
    state.selectedShapeIds.length > 0 ||
    state.selectedTextIds.length > 0;

  useEffect(() => {
    let rafId: number | null = null;

    const renderLive = () => {
      const canvas = liveCanvasRef.current;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(canvasSize.width * dpr));
      const h = Math.max(1, Math.round(canvasSize.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);

      const safeScale = Math.max(viewport.scale, 0.01);
      const toScreen = (p: Point): Point => ({
        x: p.x * safeScale + viewport.offsetX,
        y: p.y * safeScale + viewport.offsetY,
      });

      const pdfDoc = state.pdfDocument;
      const activePdfPageRect =
        pdfDoc && state.activeDrawingPDFPageIndex !== null
          ? pdfPageRect(pdfDoc, state.activeDrawingPDFPageIndex)
          : null;
      const livePdfSharpieMode = pdfDoc
        ? pdfDoc.appearance === 'smartInvert'
          ? 'translucent'
          : 'multiply'
        : undefined;

      // Active drawing / erasing stroke
      // (Live highlighter strokes render inside Layer 2's unified no-overlap transparency layer.)
      if (state.currentStroke && !state.currentStroke.isHighlighter) {
        ctx.save();
        ctx.translate(viewport.offsetX, viewport.offsetY);
        ctx.scale(safeScale, safeScale);
        if (activePdfPageRect && !state.currentStroke.isEraser) {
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
          state.currentStroke,
          drawingStore.penPresets,
          drawingStore.sharpiePresets,
          state.appSettings.isDarkMode,
          state.eraserSettings.size / safeScale,
          livePdfSharpieMode
        );
        ctx.restore();
      }

      // Active shape preview
      if (state.currentShape) {
        const liveBgCss = pdfDoc
          ? pdfDoc.appearance === 'smartInvert'
            ? '#141416'
            : '#ffffff'
          : canvasBackgroundFill(state.appSettings.isDarkMode, state.appSettings.isWarmPaper);
        ctx.save();
        ctx.translate(viewport.offsetX, viewport.offsetY);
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
        drawCanvasShape(ctx, state.currentShape, drawingStore.shapePresets, liveBgCss);
        ctx.restore();
      }

      // Magnetic connector snap target highlight + anchor dots
      if (state.activeSnapTarget) {
        const snap = state.activeSnapTarget;
        const target = state.shapes.find((sh) => sh.id === snap.shapeId);
        if (target) {
          ctx.save();
          ctx.translate(viewport.offsetX, viewport.offsetY);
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
      if (state.fillDrawPoints.length >= 2) {
        const pts = state.fillDrawPoints;
        const first = pts[0];
        const last = pts[pts.length - 1];
        const endDist = Math.hypot(last.x - first.x, last.y - first.y);
        const autoClose = state.fillSettings.autoCloseDrawnShape !== false;
        const drawOutline = state.fillSettings.drawOutline !== false;
        const isReadyToFill = autoClose || endDist <= drawingStore.fillLoopCloseThreshold(safeScale);
        const screenPts = pts.map(toScreen);

        ctx.save();
        if (screenPts.length >= 3 && isReadyToFill) {
          drawSmoothPolygon(ctx, screenPts, true);
          ctx.fillStyle = colorToCss(drawingStore.activeFillColor, state.fillSettings.opacity);
          ctx.fill();
        }

        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (drawOutline) {
          drawSmoothPolygon(ctx, screenPts, false);
          ctx.strokeStyle = colorToCss(drawingStore.activePenColor, 1);
          ctx.lineWidth = state.penSettings.thickness * safeScale;
          ctx.stroke();

          if (autoClose && endDist > 4 / safeScale) {
            ctx.beginPath();
            ctx.moveTo(screenPts[screenPts.length - 1].x, screenPts[screenPts.length - 1].y);
            ctx.lineTo(screenPts[0].x, screenPts[0].y);
            ctx.strokeStyle = colorToCss(drawingStore.activePenColor, 0.45);
            ctx.lineWidth = Math.max(1.2, state.penSettings.thickness * safeScale * 0.7);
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
      if (state.selectionLasso.length > 1) {
        ctx.save();
        ctx.strokeStyle = 'rgba(0, 122, 255, 0.65)';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -phase;
        drawSmoothPolygon(ctx, state.selectionLasso.map(toScreen), false);
        ctx.stroke();
        ctx.restore();
      }

      // Committed selection boundary
      if (state.selectionBoundary.length >= 3) {
        ctx.save();
        ctx.strokeStyle = '#007aff';
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([8, 5]);
        ctx.lineDashOffset = -phase;
        drawSmoothPolygon(ctx, state.selectionBoundary.map(toScreen), true);
        ctx.stroke();
        ctx.restore();
      }

      // Selected PlacedImage rotated bounding borders & corner handles
      if (state.selectedImageIds.length > 0) {
        const selI = new Set(state.selectedImageIds);
        for (const img of state.placedImages) {
          if (!selI.has(img.id)) continue;
          const corners = imageRotatedCorners(img).map(toScreen);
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
      if (state.selectedShapeIds.length > 0) {
        const selSh = new Set(state.selectedShapeIds);
        for (const sh of state.shapes) {
          if (!selSh.has(sh.id)) continue;
          const handles = shapeRotatedCorners(sh).map(toScreen);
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
      if (state.selectedTextIds.length > 0) {
        const selT = new Set(state.selectedTextIds);
        for (const lbl of state.textLabels) {
          if (!selT.has(lbl.id)) continue;
          if (state.isEditingText && state.editingTextId === lbl.id) continue;
          const corners = textLabelRotatedCorners(lbl).map(toScreen);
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
        state.selectionMarqueeRect &&
        (state.selectionMarqueeRect.width > 0.5 || state.selectionMarqueeRect.height > 0.5)
      ) {
        const mr = state.selectionMarqueeRect;
        const tl = toScreen({ x: mr.x, y: mr.y });
        const w = mr.width * safeScale;
        const h = mr.height * safeScale;
        ctx.save();
        ctx.fillStyle = 'rgba(0, 122, 255, 0.12)';
        ctx.fillRect(tl.x, tl.y, w, h);
        ctx.strokeStyle = 'rgba(0, 122, 255, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(tl.x, tl.y, w, h);
        ctx.restore();
      }

      if (state.activePDFRedactionDrag && state.pdfDocument) {
        const drag = state.activePDFRedactionDrag;
        const pr = pdfPageRect(state.pdfDocument, drag.pageIndex);
        const nx = Math.min(drag.startNorm.x, drag.currentNorm.x);
        const ny = Math.min(drag.startNorm.y, drag.currentNorm.y);
        const nw = Math.abs(drag.currentNorm.x - drag.startNorm.x);
        const nh = Math.abs(drag.currentNorm.y - drag.startNorm.y);
        const tl = toScreen({ x: pr.x + nx * pr.width, y: pr.y + ny * pr.height });
        const w = nw * pr.width * safeScale;
        const h = nh * pr.height * safeScale;
        ctx.save();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.fillRect(tl.x, tl.y, w, h);
        ctx.strokeStyle = '#ff3b30';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(tl.x, tl.y, w, h);
        ctx.restore();
      }

      if (state.pdfDocument) {
        if (state.selectedPDFRedactionId) {
          const red = (state.pdfDocument.redactions ?? []).find(
            (r) => r.id === state.selectedPDFRedactionId
          );
          if (red) {
            const pr = pdfPageRect(state.pdfDocument, red.pageIndex);
            const tl = toScreen({
              x: pr.x + red.rect.x * pr.width,
              y: pr.y + red.rect.y * pr.height,
            });
            const w = red.rect.width * pr.width * safeScale;
            const h = red.rect.height * pr.height * safeScale;
            ctx.save();
            ctx.strokeStyle = '#007aff';
            ctx.lineWidth = 2.2;
            ctx.setLineDash([6, 4]);
            ctx.lineDashOffset = -phase;
            ctx.strokeRect(tl.x - 2, tl.y - 2, w + 4, h + 4);
            ctx.restore();
          }
        }
        if (state.selectedPDFLoupeId) {
          const loupe = (state.pdfDocument.loupes ?? []).find(
            (l) => l.id === state.selectedPDFLoupeId
          );
          if (loupe) {
            const pr = pdfPageRect(state.pdfDocument, loupe.pageIndex);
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
      if (isSelectionTool(state.currentTool)) {
        const geom = drawingStore.rotationHandleGeometry(safeScale);
        if (geom) {
          const stemStart = toScreen(geom.stemStart);
          const handleCenter = toScreen(geom.handleCenter);
          const accent = state.isRotating && state.isRotationSnapped ? '#ff9500' : '#007aff';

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
          const radius = state.isRotating ? 10 : 9;
          ctx.beginPath();
          ctx.arc(handleCenter.x, handleCenter.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = state.isRotating
            ? accent
            : state.appSettings.isDarkMode
            ? '#242426'
            : '#ffffff';
          ctx.fill();
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1.8;
          ctx.stroke();

          // Rotation arc glyph inside knob
          const glyphColor = state.isRotating ? '#ffffff' : accent;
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
          if (state.isRotating) {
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
            ctx.fillStyle = state.isRotationSnapped ? '#ff9500' : 'rgba(0, 0, 0, 0.78)';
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

      if (hasSelectionOverlay) {
        dashPhaseRef.current = (dashPhaseRef.current + 0.45) % 26;
        rafId = requestAnimationFrame(renderLive);
      }
    };

    renderLive();
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [
    canvasSize,
    viewport,
    state.currentStroke,
    state.currentShape,
    state.pdfDocument,
    state.activeDrawingPDFPageIndex,
    state.activeSnapTarget,
    state.isQuickConnecting,
    state.fillDrawPoints,
    state.fillSettings.autoCloseDrawnShape,
    state.fillSettings.drawOutline,
    state.fillSettings.opacity,
    state.fillPresetIndex,
    state.penPresetIndex,
    state.penSettings.thickness,
    state.selectionLasso,
    state.selectionBoundary,
    state.selectionMarqueeRect,
    state.activePDFRedactionDrag,
    state.selectedPDFRedactionId,
    state.selectedPDFLoupeId,
    state.selectedStrokeIds,
    state.selectedFillIds,
    state.selectedImageIds,
    state.selectedShapeIds,
    state.selectedTextIds,
    state.placedImages,
    state.shapes,
    state.textLabels,
    state.isEditingText,
    state.editingTextId,
    state.currentTool,
    state.isRotating,
    state.selectionRotationAngle,
    state.isRotationSnapped,
    state.appSettings.isDarkMode,
    state.appSettings.isWarmPaper,
    state.eraserSettings.size,
    hasSelectionOverlay,
  ]);

  // Wheel pan & pinch-zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        let rect = containerRectRef.current;
        if (!rect) {
          rect = el.getBoundingClientRect();
          containerRectRef.current = rect;
        }
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        stopScrollInertia();
        if (pdfZoomLockedRef.current) return;
        if (pdfDocRef.current) {
          drawingStore.markPDFZoomFree();
        }
        const factor = Math.exp(-e.deltaY * 0.008);
        setClampedViewport((v) => {
          const maxScale = pdfDocRef.current ? PDF_MAX_SCALE : 8;
          const nextScale = Math.min(Math.max(v.scale * factor, 0.15), maxScale);
          const ratio = nextScale / v.scale;
          return {
            offsetX: mx - (mx - v.offsetX) * ratio,
            offsetY: my - (my - v.offsetY) * ratio,
            scale: nextScale,
          };
        });
      } else {
        stopScrollInertia();
        // Vsync-batched wheel scrolling: coalesce high-frequency trackpad events into 1 update per frame
        pendingWheelDeltaRef.current.dx += e.deltaX;
        pendingWheelDeltaRef.current.dy += e.deltaY;
        if (pdfDocRef.current) {
          const fast = Math.hypot(e.deltaX, e.deltaY) > 32;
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
            syncCurrentPDFPageFromViewport();
          }, 70);
        }
        if (wheelRafRef.current === null) {
          wheelRafRef.current = requestAnimationFrame(() => {
            wheelRafRef.current = null;
            let { dx, dy } = pendingWheelDeltaRef.current;
            pendingWheelDeltaRef.current.dx = 0;
            pendingWheelDeltaRef.current.dy = 0;
            if (dx === 0 && dy === 0) return;
            const activeDoc = pdfDocRef.current;
            if (activeDoc && activeDoc.scrollMode === 'continuousHorizontal') {
              const cur = viewportRef.current;
              const sz = canvasSizeRef.current;
              const activePage = pdfSpreadRect(activeDoc, currentPDFPageRef.current);
              if (activePage.height * cur.scale <= sz.height + 1) {
                if (Math.abs(dy) > Math.abs(dx)) {
                  dx = dy;
                }
                dy = 0;
              }
            }
            setClampedViewport((v) => ({
              ...v,
              offsetX: v.offsetX - dx,
              offsetY: v.offsetY - dy,
            }));
          });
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
    shapeHoldAnchor.current = pt;
    shapeHoldTimer.current = window.setTimeout(() => {
      drawingStore.snapCurrentStrokeToShape();
    }, 500);
  };

  const updateDynamicCursor = (clientX: number, clientY: number) => {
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
      lastPinchDist.current = null;
      lastPinchCenter.current = null;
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
        lastPinchDist.current = null;
        lastPinchCenter.current = null;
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
        lastPinchDist.current = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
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
    const isPDFReadingPan =
      pdfReadingModeRef.current &&
      (e.pointerType === 'touch' || (e.pointerType === 'mouse' && e.button === 0 && !e.ctrlKey));
    // In PDF Annotation Mode, Zoom Lock only locks pinch/wheel zoom without hijacking touch drawing.
    const isPDFSingleFingerScroll = isPDFReadingPan;
    const isFingerPan =
      isPDFSingleFingerScroll ||
      (stylusModeActive &&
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
          const dx = center.x - lastPinchCenter.current.x;
          const dy = center.y - lastPinchCenter.current.y;
          const mx = center.x - rect.left;
          const my = center.y - rect.top;
          if (pdfDocRef.current && !pdfZoomLockedRef.current && Math.abs(factor - 1) > 0.005) {
            drawingStore.markPDFZoomFree();
          }
          setClampedViewport((v) => {
            if (pdfZoomLockedRef.current) {
              return {
                offsetX: v.offsetX + dx,
                offsetY: v.offsetY + dy,
                scale: v.scale,
              };
            }
            const maxScale = pdfDocRef.current ? PDF_MAX_SCALE : 8;
            const nextScale = Math.min(Math.max(v.scale * factor, 0.15), maxScale);
            const ratio = nextScale / v.scale;
            return {
              offsetX: mx - (mx - v.offsetX) * ratio + dx,
              offsetY: my - (my - v.offsetY) * ratio + dy,
              scale: nextScale,
            };
          });
        }
        lastPinchDist.current = dist;
        lastPinchCenter.current = center;
        return;
      }
    }

    updateDynamicCursor(e.clientX, e.clientY);

    if (activePointerId.current !== e.pointerId) return;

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
      const dt = Math.max((now - panVelocityRef.current.lastTs) / 1000, 0.004);
      const instVx = dx / dt;
      const instVy = dy / dt;
      // Exponential smoothing for stable flick velocity
      panVelocityRef.current = {
        vx: panVelocityRef.current.vx * 0.45 + instVx * 0.55,
        vy: panVelocityRef.current.vy * 0.45 + instVy * 0.55,
        lastTs: now,
      };
      isPDFScrollingFastRef.current = Math.hypot(panVelocityRef.current.vx, panVelocityRef.current.vy) > 900;
      applyInteractivePDFPan(dx, dy);
      return;
    }

    const cp = toCanvas(e.clientX, e.clientY);
    const scale = Math.max(viewportRef.current.scale, 0.01);

    if (state.activePDFRedactionDrag && state.pdfDocument) {
      const pr = pdfPageRect(state.pdfDocument, state.activePDFRedactionDrag.pageIndex);
      drawingStore.updatePDFRedactionDrag({
        x: (cp.x - pr.x) / Math.max(pr.width, 1),
        y: (cp.y - pr.y) / Math.max(pr.height, 1),
      });
      return;
    }

    if (draggingPDFOverlayRef.current && state.pdfDocument) {
      const drag = draggingPDFOverlayRef.current;
      const pr = pdfPageRect(state.pdfDocument, drag.pageIndex);
      const nx = (cp.x - pr.x) / Math.max(pr.width, 1) - drag.offsetNorm.x;
      const ny = (cp.y - pr.y) / Math.max(pr.height, 1) - drag.offsetNorm.y;
      if (drag.kind === 'loupe') {
        const existing = (state.pdfDocument.loupes ?? []).find((l) => l.id === drag.id);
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
        const existing = (state.pdfDocument.redactions ?? []).find((r) => r.id === drag.id);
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

    if (isSelectionTool(state.currentTool)) {
      if (marqueeStartRef.current) {
        drawingStore.updateMarqueeSelection(marqueeStartRef.current, cp);
        return;
      }
      if (state.isQuickConnecting) {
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
      if (state.isRotating) {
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
      if (state.selectionLasso.length > 0) {
        drawingStore.addLassoPoint(cp);
      }
      return;
    }

    if (state.currentTool === 'text') {
      if (state.isRotating) {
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

    if (state.currentTool === 'fill') {
      drawingStore.addFillDrawPoint(cp);
      return;
    }

    if (state.currentTool === 'shape') {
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

    for (const ev of eventsToProcess) {
      const pt = toCanvas(ev.clientX, ev.clientY);
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      if (state.currentTool === 'pen' || state.currentTool === 'sharpie' || state.currentTool === 'highlighter') {
        if (Math.hypot(pt.x - shapeHoldAnchor.current.x, pt.y - shapeHoldAnchor.current.y) > 6 / Math.max(scale, 0.1)) {
          scheduleShapeHold(pt);
        }
      }
      drawingStore.addStrokePoint(pt);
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
        lastPinchDist.current = null;
        lastPinchCenter.current = null;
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

    if (state.activePDFRedactionDrag) {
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
    if (isSelectionTool(state.currentTool)) {
      if (marqueeStartRef.current) {
        marqueeStartRef.current = null;
        drawingStore.endMarqueeSelection(scale);
      } else if (state.isQuickConnecting) {
        drawingStore.endShape();
      } else if (drawingStore.pendingDeselectPoint) {
        const tap = drawingStore.pendingDeselectPoint;
        drawingStore.pendingDeselectPoint = null;
        drawingStore.selectElement(tap, scale);
      } else if (state.isRotating) {
        drawingStore.commitRotate();
      } else if (drawingStore.isMoving || drawingStore.isResizing) {
        drawingStore.commitMove();
      } else if (state.selectionLasso.length > 0) {
        const wasTap = state.selectionLasso.length < 3;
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

    if (state.currentTool === 'shape') {
      drawingStore.endShape();
      return;
    }

    if (state.currentTool === 'text') {
      if (state.isRotating) {
        drawingStore.commitRotate();
      } else if (drawingStore.isMoving) {
        drawingStore.commitMove();
      }
      updateDynamicCursor(e.clientX, e.clientY);
      return;
    }

    if (state.currentTool === 'fill') {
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
        lastPinchDist.current = null;
        lastPinchCenter.current = null;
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
            lastPinchDist.current = null;
            lastPinchCenter.current = null;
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
        return (
          <>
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
          </>
        );
      })()}
      {state.isToolbarVisible &&
        isSelectionTool(state.currentTool) &&
        !state.isEditingText &&
        state.selectedImageIds.length > 0 &&
        state.selectedStrokeIds.length === 0 &&
        state.selectedFillIds.length === 0 &&
        state.selectedShapeIds.length === 0 &&
        state.selectedTextIds.length === 0 &&
        (() => {
          const safeScale = Math.max(viewport.scale, 0.1);
          const selSet = new Set(state.selectedImageIds);
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const img of state.placedImages) {
            if (!selSet.has(img.id)) continue;
            for (const pt of imageRotatedCorners(img)) {
              const sx = pt.x * safeScale + viewport.offsetX;
              const sy = pt.y * safeScale + viewport.offsetY;
              if (sx < minX) minX = sx;
              if (sy < minY) minY = sy;
              if (sx > maxX) maxX = sx;
              if (sy > maxY) maxY = sy;
            }
          }
          if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
          const approxHalfW = 185;
          const centerX = Math.max(
            approxHalfW + 12,
            Math.min((minX + maxX) / 2, canvasSize.width - approxHalfW - 12)
          );
          // Clear rotation handle (~30px above image top)
          const showBelow = minY < 104;
          const top = showBelow
            ? Math.min(maxY + 14, canvasSize.height - 56)
            : Math.max(52, minY - 40);
          return (
            <div
              className={`floating-text-toolbar-anchor ${showBelow ? 'below' : 'above'}`}
              style={{ left: centerX, top }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <SelectionPill mode="floatingImage" onEditImageCaption={onEditImageCaption} />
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
};
