import React, { useEffect, useMemo, useRef, useState } from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import {
  canvasBackgroundFill,
  drawBackgroundGrid,
  drawCanvasShape,
  drawFillShape,
  drawPDFDeskBackdrop,
  drawPlacedImage,
  drawStroke,
  drawTextLabel,
  loadHtmlImage,
} from '../engine/renderer';
import { imageBase64ToDataUrl } from '../engine/wbCodec';
import {
  boundingBox,
  CONNECTOR_EDGE_ANCHORS,
  distanceSquared,
  fillBoundingBox,
  imageRotatedBoundingBox,
  imageRotatedCorners,
  isLineLikeShape,
  rectsIntersect,
  shapeAnchorPoint,
  shapeContainsInteriorPoint,
  shapeContainsPoint,
  shapeRotatedBoundingBox,
  shapeRotatedCorners,
  strokeBounds,
  textLabelRotatedBoundingBox,
  textLabelRotatedCorners,
} from '../engine/geometry';
import {
  clampPDFViewport,
  PDF_MAX_SCALE,
  pdfClosestPageIndex,
  pdfFitPageViewport,
  pdfPageRect,
  pdfSpreadRect,
  pdfVisiblePageIndices,
} from '../engine/pdfLayout';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import { colorToCss, type Point } from '../types/model';
import { toggleMarkdownWrap } from '../engine/markdown';
import { ToolSettingsPill } from './ToolSettingsPill';
import { SelectionPill } from './SelectionPill';

interface CanvasStageProps {
  onBeginDraw?: () => void;
  onEditImageCaption?: () => void;
  onOpenRadialPalette?: (pos: { x: number; y: number }) => void;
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
  onBeginDraw,
  onEditImageCaption,
  onOpenRadialPalette,
}) => {
  const state = useDrawingState();
  const containerRef = useRef<HTMLDivElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const committedCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveCanvasRef = useRef<HTMLCanvasElement>(null);
  const inlineTextRef = useRef<HTMLTextAreaElement>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const [viewport, setViewport] = useState({ offsetX: 0, offsetY: 0, scale: 1 });
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  drawingStore.updateCurrentViewport(viewport);

  const [canvasSize, setCanvasSize] = useState({ width: 1024, height: 768 });
  const [hasMeasuredSize, setHasMeasuredSize] = useState(false);
  const canvasSizeRef = useRef(canvasSize);
  canvasSizeRef.current = canvasSize;

  const pdfDocRef = useRef(state.pdfDocument);
  pdfDocRef.current = state.pdfDocument;
  const pdfZoomLockedRef = useRef(Boolean(state.pdfDocument && state.isPDFZoomLocked));
  pdfZoomLockedRef.current = Boolean(state.pdfDocument && state.isPDFZoomLocked);
  const pdfReadingModeRef = useRef(Boolean(state.pdfDocument && !state.isPDFAnnotationMode));
  pdfReadingModeRef.current = Boolean(state.pdfDocument && !state.isPDFAnnotationMode);
  const currentPDFPageRef = useRef(state.currentPDFPageIndex);
  currentPDFPageRef.current = state.currentPDFPageIndex;

  const pdfCacheRef = useRef<PDFPageTileCache | null>(null);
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

  const stopScrollInertia = () => {
    if (inertiaRafRef.current !== null) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = null;
    }
    if (isPDFScrollingFastRef.current) {
      isPDFScrollingFastRef.current = false;
    }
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
        if (Math.abs(next.offsetX - clamped.offsetX) > 0.5) vx = 0;

        let nextY = clamped.offsetY;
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

        const nextSpeed = Math.hypot(vx, vy);
        const wasFast = isPDFScrollingFastRef.current;
        isPDFScrollingFastRef.current = nextSpeed > 900;

        setViewport({ offsetX: clamped.offsetX, offsetY: nextY, scale: clamped.scale });

        if (nextSpeed < 22 && Math.abs(nextY - clamped.offsetY) < 0.8) {
          inertiaRafRef.current = null;
          isPDFScrollingFastRef.current = false;
          setClampedViewport((v) => v);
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

  // Manage shared lazy PDFPageTileCache lifecycle
  const pdfDataKey = state.pdfDocument?.pdfDataBase64 ?? null;
  useEffect(() => {
    if (!pdfDataKey) {
      pdfCacheRef.current = null;
      pdfInitializedKeyRef.current = null;
      return;
    }
    const cache = acquireSharedPDFTileCache(pdfDataKey);
    pdfCacheRef.current = cache;
    setPdfTileRevision((r) => r + 1);
    return () => {
      if (pdfRenderDebounceRef.current !== null) {
        window.clearTimeout(pdfRenderDebounceRef.current);
        pdfRenderDebounceRef.current = null;
      }
      pdfCacheRef.current = null;
      releaseSharedPDFTileCache(pdfDataKey);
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
    if (isPDFReadingMode) return 'grab';
    switch (state.currentTool) {
      case 'shape':
        return 'crosshair';
      case 'text':
        return 'text';
      case 'select':
      case 'pen':
      case 'sharpie':
      case 'eraser':
      case 'fill':
        return 'default';
    }
  }, [state.currentTool, isPDFReadingMode]);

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

  // Track canvas container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        const nextSize = { width: el.clientWidth, height: el.clientHeight };
        canvasSizeRef.current = nextSize;
        setCanvasSize(nextSize);
        setHasMeasuredSize(true);
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Spacebar panning support
  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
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
      isPenActiveRef.current = false;
      touchPoints.current.clear();
      ignoredTouchIdsRef.current.clear();
      lastPinchDist.current = null;
      lastPinchCenter.current = null;
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Report viewport center & scale to store (+ continuous PDF page tracking)
  useEffect(() => {
    if (!hasMeasuredSize) return;
    const safeScale = Math.max(viewport.scale, 0.01);
    const center = {
      x: (canvasSize.width / 2 - viewport.offsetX) / safeScale,
      y: (canvasSize.height / 2 - viewport.offsetY) / safeScale,
    };
    drawingStore.reportViewport(center, safeScale);

    const doc = pdfDocRef.current;
    if (doc && doc.scrollMode !== 'singlePage' && !isAnimatingJumpRef.current) {
      const closest = pdfClosestPageIndex(doc, center.y);
      if (closest !== currentPDFPageRef.current) {
        drawingStore.setCurrentPDFPageIndex(closest);
      }
    }
  }, [viewport, canvasSize, hasMeasuredSize]);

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

  const animateTo = (targetCenter: Point, targetScale: number) => {
    const maxS = pdfDocRef.current ? PDF_MAX_SCALE : 8;
    const clampedScale = Math.min(Math.max(targetScale, 0.15), maxS);
    const sz = canvasSizeRef.current;
    animateToViewport({
      offsetX: sz.width / 2 - targetCenter.x * clampedScale,
      offsetY: sz.height / 2 - targetCenter.y * clampedScale,
      scale: clampedScale,
    });
  };

  // Handle explicit toolbar PDF zoom in/out steps
  useEffect(() => {
    const doc = state.pdfDocument;
    const step = state.pendingPDFZoomStep;
    if (!hasMeasuredSize || !doc || !step) return;
    drawingStore.consumePendingPDFZoomStep();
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
  }, [hasMeasuredSize, state.pdfDocument, state.pendingPDFZoomStep]);

  // Handle PDF initial fit, page jumps, and scroll-mode toggles
  useEffect(() => {
    const doc = state.pdfDocument;
    if (!hasMeasuredSize || !doc || doc.pageSizes.length === 0) return;

    const isFirstInit = pdfInitializedKeyRef.current !== doc.pdfDataBase64;
    if (state.pendingPDFPageJump) {
      const jump = state.pendingPDFPageJump;
      drawingStore.consumePendingPDFPageJump();
      pdfInitializedKeyRef.current = doc.pdfDataBase64;
      if (jump.restoreViewport && jump.restoreViewport.scale > 0.05) {
        const clamped = clampPDFViewport(
          doc,
          jump.restoreViewport,
          canvasSizeRef.current,
          jump.pageIndex
        );
        animateToViewport(clamped, isFirstInit || doc.scrollMode === 'singlePage');
      } else if (jump.fit || doc.scrollMode === 'singlePage') {
        const fitted = pdfFitPageViewport(doc, jump.pageIndex, canvasSizeRef.current);
        animateToViewport(fitted, isFirstInit);
      } else {
        const pr = pdfSpreadRect(doc, jump.pageIndex);
        const curScale = Math.max(viewportRef.current.scale, 0.15);
        const sz = canvasSizeRef.current;
        const marginTop = Math.min(84, sz.height * 0.14);
        const target = clampPDFViewport(
          doc,
          {
            offsetX: sz.width / 2 - (pr.x + pr.width / 2) * curScale,
            offsetY: marginTop - pr.y * curScale,
            scale: curScale,
          },
          sz,
          jump.pageIndex
        );
        animateToViewport(target, isFirstInit);
      }
    } else if (isFirstInit) {
      pdfInitializedKeyRef.current = doc.pdfDataBase64;
      const fitted = pdfFitPageViewport(doc, state.currentPDFPageIndex, canvasSizeRef.current);
      animateToViewport(fitted, true);
    }
  }, [hasMeasuredSize, state.pdfDocument, state.pendingPDFPageJump]);

  // Respond to store navigation flags (Scene jump, Recenter, Fit All, Reset Zoom)
  useEffect(() => {
    if (state.pendingSceneNavigation) {
      const sc = state.pendingSceneNavigation;
      drawingStore.consumePendingSceneNavigation();
      animateTo({ x: sc.centerX, y: sc.centerY }, sc.scale);
    }
  }, [state.pendingSceneNavigation]);

  // Auto-focus inline text editor whenever it opens
  useEffect(() => {
    if (state.isEditingText && inlineTextRef.current) {
      const el = inlineTextRef.current;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
      drawingStore.setEditingTextSelection(len, len);
    }
  }, [state.isEditingText, state.editingTextId]);

  // Restore focus & selection after programmatic formatting (e.g. clicking a text color swatch)
  useEffect(() => {
    if (!state.isEditingText || !inlineTextRef.current) return;
    const sel = state.editingTextSelection;
    requestAnimationFrame(() => {
      if (!inlineTextRef.current) return;
      inlineTextRef.current.focus();
      const maxLen = inlineTextRef.current.value.length;
      const start = Math.max(0, Math.min(sel.start, maxLen));
      const end = Math.max(start, Math.min(sel.end, maxLen));
      inlineTextRef.current.setSelectionRange(start, end);
    });
  }, [state.editingTextSelectionRevision]);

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
  }, [state.needsRecenter, hasMeasuredSize]);

  useEffect(() => {
    if (!hasMeasuredSize || !state.needsFitToContent) return;
    drawingStore.consumeFitToContent();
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
      animateTo(state.currentViewportCenter, 1);
    }
  }, [state.needsResetZoom]);

  // Layer 1: Background Grid (or Desk Backdrop in PDF mode)
  useEffect(() => {
    const canvas = bgCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(canvasSize.width * dpr));
    canvas.height = Math.max(1, Math.round(canvasSize.height * dpr));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    canvas.width = Math.max(1, Math.round(canvasSize.width * dpr));
    canvas.height = Math.max(1, Math.round(canvasSize.height * dpr));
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
    const fillPresets = drawingStore.fillPresets;
    const shapePresets = drawingStore.shapePresets;
    const textPresets = drawingStore.textPresets;

    const pdfDoc = state.pdfDocument;
    if (pdfDoc && pdfDoc.pageSizes.length > 0) {
      const visiblePages = pdfVisiblePageIndices(pdfDoc, visibleRect, state.currentPDFPageIndex);
      const cache = pdfCacheRef.current;
      const pdfSharpieMode = pdfDoc.appearance === 'smartInvert' ? 'translucent' : 'multiply';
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

        for (const img of state.placedImages) {
          if (!rectsIntersect(imageRotatedBoundingBox(img), pr)) continue;
          const cached = imageCacheRef.current.get(img.id);
          if (cached) {
            drawPlacedImage(ctx, img, cached, state.appSettings.isDarkMode);
          } else {
            loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64))
              .then((el) => {
                imageCacheRef.current.set(img.id, el);
                setViewport((v) => ({ ...v }));
              })
              .catch(() => {});
          }
        }

        for (const fill of state.fills) {
          const fb = fillBoundingBox(fill);
          if (fb && !rectsIntersect(fb, pr)) continue;
          drawFillShape(ctx, fill, fillPresets);
        }

        for (const sh of state.shapes) {
          if (!rectsIntersect(shapeRotatedBoundingBox(sh), pr)) continue;
          drawCanvasShape(ctx, sh, shapePresets, pageBgCss);
        }

        const pageStrokeIndices = drawingStore.spatialGrid.queryIndices(pr);
        for (const idx of pageStrokeIndices) {
          const s = state.strokes[idx];
          if (!s.isEraser) {
            const sb = strokeBounds(s);
            if (sb && !rectsIntersect(sb, pr)) continue;
            drawStroke(
              ctx,
              s,
              penPresets,
              sharpiePresets,
              state.appSettings.isDarkMode,
              undefined,
              pdfSharpieMode
            );
          }
        }

        for (const lbl of state.textLabels) {
          if (state.isEditingText && state.editingTextId === lbl.id) continue;
          if (!rectsIntersect(textLabelRotatedBoundingBox(lbl), pr)) continue;
          drawTextLabel(ctx, lbl, textPresets, state.appSettings.isDarkMode);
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

    for (const img of state.placedImages) {
      if (!rectsIntersect(imageRotatedBoundingBox(img), visibleRect)) continue;
      const cached = imageCacheRef.current.get(img.id);
      if (cached) {
        drawPlacedImage(ctx, img, cached, state.appSettings.isDarkMode);
      } else {
        loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64))
          .then((el) => {
            imageCacheRef.current.set(img.id, el);
            setViewport((v) => ({ ...v }));
          })
          .catch(() => {});
      }
    }

    for (const fill of state.fills) {
      drawFillShape(ctx, fill, fillPresets);
    }

    const canvasBgCss = canvasBackgroundFill(
      state.appSettings.isDarkMode,
      state.appSettings.isWarmPaper
    );
    for (const sh of state.shapes) {
      if (!rectsIntersect(shapeRotatedBoundingBox(sh), visibleRect)) continue;
      drawCanvasShape(ctx, sh, shapePresets, canvasBgCss);
    }

    drawingStore.spatialGrid.sync(state.strokes);
    const visibleIndices = drawingStore.spatialGrid.queryIndices(visibleRect);
    for (const idx of visibleIndices) {
      const s = state.strokes[idx];
      if (!s.isEraser) {
        drawStroke(ctx, s, penPresets, sharpiePresets, state.appSettings.isDarkMode);
      }
    }

    for (const lbl of state.textLabels) {
      if (state.isEditingText && state.editingTextId === lbl.id) continue;
      if (!rectsIntersect(textLabelRotatedBoundingBox(lbl), visibleRect)) continue;
      drawTextLabel(ctx, lbl, textPresets, state.appSettings.isDarkMode);
    }
    ctx.restore();
  }, [
    canvasSize,
    viewport,
    pdfTileRevision,
    state.pdfDocument,
    state.currentPDFPageIndex,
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
      if (state.currentStroke) {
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

      // Rotation handle + live angle readout pill
      if (state.currentTool === 'select') {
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
    state.selectionLasso,
    state.selectionBoundary,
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
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      if (e.ctrlKey || e.metaKey) {
        stopScrollInertia();
        if (pdfZoomLockedRef.current) return;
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
          }, 70);
        }
        if (wheelRafRef.current === null) {
          wheelRafRef.current = requestAnimationFrame(() => {
            wheelRafRef.current = null;
            const { dx, dy } = pendingWheelDeltaRef.current;
            pendingWheelDeltaRef.current.dx = 0;
            pendingWheelDeltaRef.current.dy = 0;
            if (dx === 0 && dy === 0) return;
            setClampedViewport((v) => ({
              ...v,
              offsetX: v.offsetX - dx,
              offsetY: v.offsetY - dy,
            }));
          });
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const toCanvas = (clientX: number, clientY: number): Point => {
    const rect = containerRef.current!.getBoundingClientRect();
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
    if (state.currentTool !== 'select') {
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

  const isLargePalmContact = (e: React.PointerEvent<HTMLDivElement>): boolean =>
    e.pointerType === 'touch' && (e.width > PALM_CONTACT_THRESHOLD || e.height > PALM_CONTACT_THRESHOLD);

  const abortActiveGesture = (revertPan = false) => {
    clearShapeHold();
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

    const nowMs = performance.now();
    const stylusModeActive = state.appSettings.pencilOnly || state.sessionStylusMode;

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
      if (isPenActiveRef.current || isLargePalmContact(e)) {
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
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // ignore if browser rejects capture on transient pointer
      }
    }

    const isMiddleClick = e.button === 1;
    if (pdfReadingModeRef.current && e.pointerType === 'pen') {
      drawingStore.setPDFAnnotationMode(true);
    }
    const isPDFReadingPan =
      pdfReadingModeRef.current &&
      (e.pointerType === 'touch' || (e.pointerType === 'mouse' && e.button === 0));
    // In PDF Annotation Mode, Zoom Lock only locks pinch/wheel zoom without hijacking touch drawing.
    const isPDFSingleFingerScroll = isPDFReadingPan;
    const isFingerPan =
      isPDFSingleFingerScroll ||
      (stylusModeActive &&
        e.pointerType === 'touch' &&
        state.currentTool !== 'select' &&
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
      (e.button === 2 || (e.pointerType === 'mouse' && e.ctrlKey && e.button === 0))
    ) {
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
      if (existing && (state.currentTool === 'text' || state.currentTool === 'select')) {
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

    if (state.currentTool === 'select') {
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
        drawingStore.pendingDeselectPoint = cp;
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
      drawingStore.beginLasso(cp);
      return;
    }

    if (state.currentTool === 'fill') {
      drawingStore.floodFill(cp);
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
      (state.currentTool === 'pen' || state.currentTool === 'sharpie') &&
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
      // If a touch flattens into a giant palm slab mid-gesture, discard it immediately
      if (isLargePalmContact(e)) {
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

    const rect = containerRef.current?.getBoundingClientRect();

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

    if (state.currentTool === 'select') {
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

    if (state.currentTool === 'fill') return;

    if (state.currentTool === 'shape') {
      drawingStore.updateShape(cp, e.shiftKey, scale);
      return;
    }

    const nativeEvt = e.nativeEvent;
    const coalesced =
      typeof nativeEvt.getCoalescedEvents === 'function'
        ? nativeEvt.getCoalescedEvents()
        : [nativeEvt];
    const eventsToProcess = coalesced.length > 0 ? coalesced : [nativeEvt];

    for (const ev of eventsToProcess) {
      const pt = toCanvas(ev.clientX, ev.clientY);
      if (state.currentTool === 'pen' || state.currentTool === 'sharpie') {
        if (Math.hypot(pt.x - shapeHoldAnchor.current.x, pt.y - shapeHoldAnchor.current.y) > 6 / Math.max(scale, 0.1)) {
          scheduleShapeHold(pt);
        }
      }
      drawingStore.addStrokePoint(pt);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      !state.isEditingText &&
      (e.button === 2 || (e.pointerType === 'mouse' && e.ctrlKey && e.button === 0))
    ) {
      onOpenRadialPalette?.({ x: e.clientX, y: e.clientY });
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

    const scale = Math.max(viewportRef.current.scale, 0.01);
    if (state.currentTool === 'select') {
      if (state.isQuickConnecting) {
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

    if (state.currentTool !== 'fill') {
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

  // Drag-and-drop images onto canvas
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault();
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    const dropPt = toCanvas(e.clientX, e.clientY);
    for (let i = 0; i < files.length; i++) {
      await drawingStore.addImageFromBlob(files[i], i, dropPt);
    }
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
        if (!state.isEditingText) {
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
        }
      }}
      onPointerLeave={() => {
        applyCursor(defaultToolCursorRef.current);
      }}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <canvas ref={bgCanvasRef} className="canvas-layer" />
      <canvas ref={committedCanvasRef} className="canvas-layer" />
      <canvas ref={liveCanvasRef} className="canvas-layer" />
      {state.isToolbarVisible &&
        state.currentTool === 'select' &&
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
        const lines = state.editingTextDraft.split('\n');
        const longest = lines.reduce((m, l) => Math.max(m, l.replace(/\t/g, '    ').length), 0);
        const minW = Math.max(120 * safeScale, scaledFont * 6.8, (longest + 2) * scaledFont * 0.65 + 24);
        const minH = Math.max(scaledFont * 1.4, lines.length * scaledFont * 1.28 + 10);
        const left = state.editingTextPosition.x * safeScale + viewport.offsetX;
        const top = state.editingTextPosition.y * safeScale + viewport.offsetY;
        const approxBarHalfW = 190;
        const barCenterX = Math.max(
          approxBarHalfW + 12,
          Math.min(left + minW / 2, canvasSize.width - approxBarHalfW - 12)
        );
        const showBelow = top < 108;
        const barTop = showBelow ? Math.min(top + minH + 10, canvasSize.height - 92) : top - 10;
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
            <textarea
            ref={inlineTextRef}
            className="inline-text-editor"
            value={state.editingTextDraft}
            placeholder="Type text…"
            spellCheck={false}
            style={{
              left,
              top,
              width: minW,
              height: minH,
              fontSize: scaledFont,
              lineHeight: 1.28,
              fontWeight: state.editingTextIsBold ? 700 : 400,
              color: colorToCss(drawingStore.editingTextDisplayColor),
              transform: state.editingTextRotation
                ? `rotate(${state.editingTextRotation}rad)`
                : undefined,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => {
              drawingStore.setEditingTextDraft(e.target.value);
              drawingStore.setEditingTextSelection(
                e.target.selectionStart ?? e.target.value.length,
                e.target.selectionEnd ?? e.target.value.length
              );
            }}
            onSelect={(e) => {
              const el = e.currentTarget;
              drawingStore.setEditingTextSelection(
                el.selectionStart ?? el.value.length,
                el.selectionEnd ?? el.value.length
              );
            }}
            onKeyUp={(e) => {
              const el = e.currentTarget;
              drawingStore.setEditingTextSelection(
                el.selectionStart ?? el.value.length,
                el.selectionEnd ?? el.value.length
              );
            }}
            onMouseUp={(e) => {
              const el = e.currentTarget;
              drawingStore.setEditingTextSelection(
                el.selectionStart ?? el.value.length,
                el.selectionEnd ?? el.value.length
              );
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              const mod = e.metaKey || e.ctrlKey;
              if (mod && !e.altKey) {
                const k = e.key.toLowerCase();
                let markers: [string, string] | null = null;
                if (k === 'b' && !e.shiftKey) markers = ['**', '**'];
                else if (k === 'i' && !e.shiftKey) markers = ['*', '*'];
                else if (k === 'u' && !e.shiftKey) markers = ['<u>', '</u>'];
                else if (k === 'x' && e.shiftKey) markers = ['~~', '~~'];
                else if ((k === 'e' || k === '`') && !e.shiftKey) markers = ['`', '`'];
                else if ((k === '.' || k === '>') && e.shiftKey) markers = ['<sup>', '</sup>'];
                else if ((k === ',' || k === '<') && e.shiftKey) markers = ['<sub>', '</sub>'];
                if (markers) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const res = toggleMarkdownWrap(
                    el.value,
                    el.selectionStart ?? el.value.length,
                    el.selectionEnd ?? el.value.length,
                    markers[0],
                    markers[1]
                  );
                  drawingStore.setEditingTextDraft(res.text);
                  requestAnimationFrame(() => {
                    if (inlineTextRef.current) {
                      inlineTextRef.current.setSelectionRange(res.selectionStart, res.selectionEnd);
                    }
                  });
                  return;
                }
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                drawingStore.commitTextEditing();
              } else if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
                e.preventDefault();
                const el = e.currentTarget;
                const start = el.selectionStart ?? el.value.length;
                const end = el.selectionEnd ?? el.value.length;
                const nextText = el.value.slice(0, start) + '\t' + el.value.slice(end);
                drawingStore.setEditingTextDraft(nextText);
                requestAnimationFrame(() => {
                  if (inlineTextRef.current) {
                    inlineTextRef.current.setSelectionRange(start + 1, start + 1);
                  }
                });
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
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
