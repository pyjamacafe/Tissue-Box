import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  fillBoundingBox,
  imageRotatedBoundingBox,
  rectsIntersect,
  shapeRotatedBoundingBox,
  strokeBounds,
  textLabelRotatedBoundingBox,
} from '../engine/geometry';
import { clampPDFPageIndex, pdfPageRect } from '../engine/pdfLayout';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import {
  drawCanvasShape,
  drawFillShape,
  drawPlacedImage,
  drawStroke,
  drawTextLabel,
  loadHtmlImage,
} from '../engine/renderer';
import { imageBase64ToDataUrl } from '../engine/wbCodec';
import {
  colorToCss,
  type CanvasShape,
  type CodableColor,
  type FillShape,
  type PDFCanvasDocument,
  type PlacedImage,
  type Stroke,
  type TextLabel,
} from '../types/model';
import { Icon } from './Icons';
import {
  drawPDFLoupes,
  drawPDFRedactions,
  drawPDFStickyNotesStatic,
} from './PDFMarkupOverlays';

export interface PDFSlideshowProps {
  pdfDocument: PDFCanvasDocument;
  initialPageIndex: number;
  strokes?: Stroke[];
  fills?: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  placedImages?: PlacedImage[];
  penPresets?: CodableColor[];
  sharpiePresets?: CodableColor[];
  fillPresets?: CodableColor[];
  shapePresets?: CodableColor[];
  textPresets?: CodableColor[];
  onPageChange?: (pageIndex: number) => void;
  onClose: () => void;
}

const EMPTY_STROKES: Stroke[] = [];
const EMPTY_FILLS: FillShape[] = [];
const EMPTY_SHAPES: CanvasShape[] = [];
const EMPTY_LABELS: TextLabel[] = [];
const EMPTY_IMAGES: PlacedImage[] = [];
const EMPTY_PRESETS: CodableColor[] = [];

export const PDFSlideshow: React.FC<PDFSlideshowProps> = ({
  pdfDocument,
  initialPageIndex,
  strokes = EMPTY_STROKES,
  fills = EMPTY_FILLS,
  shapes = EMPTY_SHAPES,
  textLabels = EMPTY_LABELS,
  placedImages = EMPTY_IMAGES,
  penPresets = EMPTY_PRESETS,
  sharpiePresets = EMPTY_PRESETS,
  fillPresets = EMPTY_PRESETS,
  shapePresets = EMPTY_PRESETS,
  textPresets = EMPTY_PRESETS,
  onPageChange,
  onClose,
}) => {
  const pageCount = Math.max(pdfDocument.pageSizes.length, 1);
  const pdfKey = pdfDocument.pdfDataBase64;
  const appearance = pdfDocument.appearance;

  const [currentPage, setCurrentPage] = useState<number>(() =>
    clampPDFPageIndex(pdfDocument, initialPageIndex)
  );
  const [tileCache, setTileCache] = useState<PDFPageTileCache | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [hudVisible, setHudVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const hudTimerRef = useRef<number | null>(null);
  const enteredFullscreenRef = useRef(false);
  const closingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const onPageChangeRef = useRef(onPageChange);
  const lastReportedPageRef = useRef<number>(clampPDFPageIndex(pdfDocument, initialPageIndex));

  onCloseRef.current = onClose;
  onPageChangeRef.current = onPageChange;

  const getFullscreenElement = () => {
    if (typeof document === 'undefined') return null;
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
  };

  const exitBrowserFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return;
    const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> | void };
    if (!getFullscreenElement()) return;
    try {
      const p = doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.();
      if (p && typeof (p as Promise<void>).catch === 'function') {
        void (p as Promise<void>).catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  const enterBrowserFullscreen = useCallback(() => {
    const el = containerRef.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    if (!el) return;
    try {
      const res =
        typeof el.requestFullscreen === 'function'
          ? el.requestFullscreen()
          : typeof el.webkitRequestFullscreen === 'function'
            ? el.webkitRequestFullscreen()
            : undefined;
      if (res && typeof (res as Promise<void>).then === 'function') {
        (res as Promise<void>)
          .then(() => {
            enteredFullscreenRef.current = true;
            setIsFullscreen(true);
          })
          .catch(() => {
            // Fullscreen blocked by browser policy; fixed full-viewport overlay still works seamlessly
          });
      }
    } catch {
      // ignore
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (getFullscreenElement()) {
      enteredFullscreenRef.current = false;
      exitBrowserFullscreen();
      setIsFullscreen(false);
    } else {
      enterBrowserFullscreen();
    }
  }, [enterBrowserFullscreen, exitBrowserFullscreen]);

  const safeClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    enteredFullscreenRef.current = false;
    if (getFullscreenElement() === containerRef.current) {
      exitBrowserFullscreen();
    }
    onCloseRef.current();
  }, [exitBrowserFullscreen]);

  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
    }
    hudTimerRef.current = window.setTimeout(() => {
      setHudVisible(false);
    }, 2800);
  }, []);

  // Attempt native Fullscreen ONCE on mount (never re-run on parent re-renders!).
  useEffect(() => {
    let disposed = false;
    closingRef.current = false;
    const el = containerRef.current;
    enterBrowserFullscreen();

    const syncViewportSize = () => {
      if (disposed) return;
      if (el) {
        setViewport({
          width: el.clientWidth || window.innerWidth,
          height: el.clientHeight || window.innerHeight,
        });
      } else if (typeof window !== 'undefined') {
        setViewport({ width: window.innerWidth, height: window.innerHeight });
      }
    };

    const onFullscreenChange = () => {
      if (disposed) return;
      const active = getFullscreenElement();
      const isNowFullscreen = Boolean(active && active === el);
      setIsFullscreen(isNowFullscreen);
      if (isNowFullscreen) {
        enteredFullscreenRef.current = true;
        requestAnimationFrame(syncViewportSize);
      } else if (enteredFullscreenRef.current && !closingRef.current) {
        // User exited OS fullscreen (e.g. via native Esc) -> close slideshow cleanly
        enteredFullscreenRef.current = false;
        safeClose();
      } else {
        requestAnimationFrame(syncViewportSize);
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    return () => {
      disposed = true;
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current);
      }
      if (getFullscreenElement() === el) {
        enteredFullscreenRef.current = false;
        exitBrowserFullscreen();
      }
    };
  }, [enterBrowserFullscreen, exitBrowserFullscreen, safeClose]);

  // Track viewport & container resize (including entering/exiting fullscreen)
  useEffect(() => {
    const el = containerRef.current;
    const updateSize = () => {
      if (el) {
        setViewport({
          width: el.clientWidth || window.innerWidth,
          height: el.clientHeight || window.innerHeight,
        });
      } else if (typeof window !== 'undefined') {
        setViewport({ width: window.innerWidth, height: window.innerHeight });
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(updateSize) : null;
    if (ro && el) ro.observe(el);
    return () => {
      window.removeEventListener('resize', updateSize);
      ro?.disconnect();
    };
  }, []);

  // Acquire shared PDF tile cache
  useEffect(() => {
    if (!pdfKey) {
      setTileCache(null);
      return;
    }
    const cache = acquireSharedPDFTileCache(pdfKey);
    setTileCache(cache);
    setRenderTick((t) => t + 1);
    return () => {
      setTileCache(null);
      releaseSharedPDFTileCache(pdfKey);
    };
  }, [pdfKey]);

  // Notify parent ONLY when the user actually navigates to a different slide
  useEffect(() => {
    if (currentPage !== lastReportedPageRef.current) {
      lastReportedPageRef.current = currentPage;
      onPageChangeRef.current?.(currentPage);
    }
  }, [currentPage]);

  // Preload placed images for smooth slide rendering
  useEffect(() => {
    if (placedImages.length === 0) return;
    let cancelled = false;
    for (const img of placedImages) {
      if (imageCacheRef.current.has(img.id)) continue;
      void loadHtmlImage(imageBase64ToDataUrl(img.imageDataBase64))
        .then((el) => {
          if (!cancelled) {
            imageCacheRef.current.set(img.id, el);
            setRenderTick((t) => t + 1);
          }
        })
        .catch(() => {
          // ignore bad images
        });
    }
    return () => {
      cancelled = true;
    };
  }, [placedImages]);

  const goPrev = useCallback(() => {
    setCurrentPage((p) => (p > 0 ? p - 1 : p));
    bumpHud();
  }, [bumpHud]);

  const goNext = useCallback(() => {
    setCurrentPage((p) => (p + 1 < pageCount ? p + 1 : p));
    bumpHud();
  }, [pageCount, bumpHud]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        safeClose();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ' || e.key === 'Enter' || e.key === 'PageDown') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
      } else if (e.key === 'Home') {
        e.preventDefault();
        setCurrentPage(0);
        bumpHud();
      } else if (e.key === 'End') {
        e.preventDefault();
        setCurrentPage(Math.max(0, pageCount - 1));
        bumpHud();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [safeClose, goNext, goPrev, toggleFullscreen, bumpHud, pageCount]);

  // Trigger initial HUD auto-hide timer
  useEffect(() => {
    bumpHud();
  }, [bumpHud]);

  // Request high-DPI tile + prefetch adjacent slides
  useEffect(() => {
    if (!tileCache || viewport.width <= 0 || viewport.height <= 0) return;
    const pr = pdfPageRect(pdfDocument, currentPage);
    if (pr.width <= 0 || pr.height <= 0) return;

    const padX = Math.min(40, viewport.width * 0.05);
    const padY = Math.min(48, viewport.height * 0.06);
    const fitScale = Math.min(
      Math.max(viewport.width - padX * 2, 40) / pr.width,
      Math.max(viewport.height - padY * 2, 40) / pr.height
    );
    const targetScale = Math.max(fitScale, 1.0);

    let cancelled = false;
    tileCache.requestRender(currentPage, targetScale, () => {
      if (!cancelled) setRenderTick((t) => t + 1);
    });
    tileCache.prefetchAdjacentPages([currentPage], targetScale, pdfDocument.pageSizes.length);

    return () => {
      cancelled = true;
    };
  }, [tileCache, pdfDocument, currentPage, viewport.width, viewport.height, pdfKey]);

  // Render active slide + annotations to crisp high-DPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewport.width <= 0 || viewport.height <= 0) return;
    const pr = pdfPageRect(pdfDocument, currentPage);
    if (pr.width <= 0 || pr.height <= 0) return;

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;
    const targetPxW = Math.max(1, Math.round(viewport.width * dpr));
    const targetPxH = Math.max(1, Math.round(viewport.height * dpr));
    if (canvas.width !== targetPxW || canvas.height !== targetPxH) {
      canvas.width = targetPxW;
      canvas.height = targetPxH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure dark backdrop
    ctx.fillStyle = '#09090c';
    ctx.fillRect(0, 0, viewport.width, viewport.height);

    const padX = Math.min(40, viewport.width * 0.05);
    const padY = Math.min(48, viewport.height * 0.06);
    const availW = Math.max(viewport.width - padX * 2, 40);
    const availH = Math.max(viewport.height - padY * 2, 40);
    const scale = Math.min(availW / pr.width, availH / pr.height);
    const drawW = pr.width * scale;
    const drawH = pr.height * scale;
    const drawX = (viewport.width - drawW) * 0.5;
    const drawY = (viewport.height - drawH) * 0.5;

    const isSmartInvert = appearance === 'smartInvert';
    const pageBgCss =
      appearance === 'smartInvert'
        ? '#18181b'
        : appearance === 'dim'
        ? '#e4e1dc'
        : '#ffffff';

    // 1. Page shadow & paper sheet
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = pageBgCss;
    ctx.fillRect(drawX, drawY, drawW, drawH);
    ctx.restore();

    // 2. Crisp PDF tile
    const tile = tileCache?.getBestCachedTile(currentPage, Math.max(scale, 1.0)) ?? null;
    if (tile) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(drawX, drawY, drawW, drawH);
      ctx.clip();
      if (isSmartInvert) {
        ctx.filter = 'invert(0.92) hue-rotate(180deg)';
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(tile.canvas, drawX, drawY, drawW, drawH);
      ctx.restore();
    } else {
      ctx.save();
      ctx.fillStyle = isSmartInvert ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.4)';
      ctx.font = '500 13px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Rendering page ${currentPage + 1}…`, drawX + drawW / 2, drawY + drawH / 2);
      ctx.restore();
    }

    if (appearance === 'dim') {
      ctx.save();
      ctx.fillStyle = 'rgba(36, 30, 26, 0.13)';
      ctx.fillRect(drawX, drawY, drawW, drawH);
      ctx.restore();
    }

    // 3. Clipped annotations transformed from canvas pageRect into slide rect
    ctx.save();
    ctx.beginPath();
    ctx.rect(drawX, drawY, drawW, drawH);
    ctx.clip();
    ctx.translate(drawX, drawY);
    ctx.scale(scale, scale);
    ctx.translate(-pr.x, -pr.y);

    const resolvedFillPresets = fillPresets.length > 0 ? fillPresets : penPresets;
    const resolvedShapePresets = shapePresets.length > 0 ? shapePresets : penPresets;
    const resolvedTextPresets = textPresets.length > 0 ? textPresets : penPresets;
    const sharpieMode: 'multiply' | 'translucent' = isSmartInvert ? 'translucent' : 'multiply';

    // Phase 1 text markups
    for (const markup of pdfDocument.textMarkups ?? []) {
      if (markup.pageIndex !== currentPage) continue;
      ctx.save();
      if (markup.kind === 'highlight' && !isSmartInvert) {
        ctx.globalCompositeOperation = 'multiply';
      }
      const alpha =
        markup.kind === 'highlight'
          ? isSmartInvert
            ? 0.34
            : 0.38
          : Math.max(markup.color.a, 0.9);
      const css = colorToCss(markup.color, alpha);
      for (const nr of markup.rects) {
        const rx = pr.x + nr.x * pr.width;
        const ry = pr.y + nr.y * pr.height;
        const rw = nr.width * pr.width;
        const rh = nr.height * pr.height;
        if (markup.kind === 'highlight') {
          ctx.fillStyle = css;
          ctx.fillRect(rx, ry, rw, rh);
        } else if (markup.kind === 'underline') {
          ctx.strokeStyle = css;
          ctx.lineWidth = Math.max(1.2, rh * 0.1);
          ctx.beginPath();
          ctx.moveTo(rx, ry + rh - 1);
          ctx.lineTo(rx + rw, ry + rh - 1);
          ctx.stroke();
        } else {
          ctx.strokeStyle = css;
          ctx.lineWidth = Math.max(1.2, rh * 0.1);
          ctx.beginPath();
          ctx.moveTo(rx, ry + rh * 0.5);
          ctx.lineTo(rx + rw, ry + rh * 0.5);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Placed images
    for (const img of placedImages) {
      if (!rectsIntersect(imageRotatedBoundingBox(img), pr)) continue;
      const htmlImg = imageCacheRef.current.get(img.id);
      if (htmlImg) {
        drawPlacedImage(ctx, img, htmlImg, isSmartInvert);
      }
    }

    // Fills
    for (const fill of fills) {
      const fb = fillBoundingBox(fill);
      if (fb && !rectsIntersect(fb, pr)) continue;
      drawFillShape(ctx, fill, resolvedFillPresets);
    }

    // Shapes
    for (const shape of shapes) {
      if (!rectsIntersect(shapeRotatedBoundingBox(shape), pr)) continue;
      drawCanvasShape(ctx, shape, resolvedShapePresets, pageBgCss);
    }

    // Ink & Sharpie strokes
    for (const stroke of strokes) {
      if (stroke.isEraser) continue;
      const sb = strokeBounds(stroke);
      if (sb && !rectsIntersect(sb, pr)) continue;
      drawStroke(ctx, stroke, penPresets, sharpiePresets, isSmartInvert, undefined, sharpieMode);
    }

    // Text labels
    for (const label of textLabels) {
      if (!label.text || !rectsIntersect(textLabelRotatedBoundingBox(label), pr)) continue;
      drawTextLabel(ctx, label, resolvedTextPresets, isSmartInvert);
    }

    // Phase 2 Markup Overlays (Loupes -> Sticky Notes -> Opaque Applied Redactions)
    drawPDFLoupes(ctx, pdfDocument.loupes ?? [], currentPage, pr, tile?.canvas ?? null);
    drawPDFStickyNotesStatic(ctx, pdfDocument.stickyNotes ?? [], currentPage, pr);
    drawPDFRedactions(ctx, pdfDocument.redactions ?? [], currentPage, pr, false);

    ctx.restore();
  }, [
    tileCache,
    pdfDocument,
    currentPage,
    viewport.width,
    viewport.height,
    appearance,
    renderTick,
    strokes,
    fills,
    shapes,
    textLabels,
    placedImages,
    penPresets,
    sharpiePresets,
    fillPresets,
    shapePresets,
    textPresets,
  ]);

  const progressPct = ((currentPage + 1) / pageCount) * 100;

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label="PDF Slideshow Presentation"
      onMouseMove={bumpHud}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: '#09090c',
        overflow: 'hidden',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        onClick={goNext}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          cursor: currentPage + 1 < pageCount ? 'pointer' : 'default',
        }}
      />

      {/* Subtle edge click zones for click-to-advance / go back */}
      <div
        aria-hidden="true"
        onClick={goPrev}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: '14%',
          minWidth: 56,
          cursor: currentPage > 0 ? 'w-resize' : 'default',
        }}
      />
      <div
        aria-hidden="true"
        onClick={goNext}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          right: 0,
          width: '14%',
          minWidth: 56,
          cursor: currentPage + 1 < pageCount ? 'e-resize' : 'default',
        }}
      />

      {/* Minimal Auto-Hiding Bottom HUD */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 26,
          transform: hudVisible ? 'translate(-50%, 0)' : 'translate(-50%, 16px)',
          opacity: hudVisible ? 1 : 0,
          pointerEvents: hudVisible ? 'auto' : 'none',
          transition: 'opacity 220ms ease, transform 220ms ease',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '8px 14px',
          borderRadius: 999,
          background: 'rgba(22, 22, 26, 0.86)',
          backdropFilter: 'blur(20px) saturate(180%)',
          WebkitBackdropFilter: 'blur(20px) saturate(180%)',
          border: '1px solid rgba(255, 255, 255, 0.16)',
          boxShadow: '0 14px 38px rgba(0, 0, 0, 0.58)',
          color: '#ffffff',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          aria-label="Previous slide"
          title="Previous Page (←)"
          disabled={currentPage <= 0}
          onClick={goPrev}
          style={{
            width: 32,
            height: 32,
            borderRadius: '50%',
            border: 'none',
            background: currentPage > 0 ? 'rgba(255, 255, 255, 0.13)' : 'rgba(255, 255, 255, 0.04)',
            color: currentPage > 0 ? '#ffffff' : 'rgba(255, 255, 255, 0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: currentPage > 0 ? 'pointer' : 'default',
          }}
        >
          <Icon name="chevronLeft" size={16} />
        </button>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 4,
            minWidth: 96,
          }}
        >
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              letterSpacing: '0.01em',
            }}
          >
            Page {currentPage + 1} / {pageCount}
          </span>
          <div
            style={{
              width: 96,
              height: 3,
              borderRadius: 999,
              background: 'rgba(255, 255, 255, 0.18)',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: '100%',
                borderRadius: 999,
                background: 'var(--accent, #4aa8ff)',
                transition: 'width 180ms ease',
              }}
            />
          </div>
        </div>

        <button
          type="button"
          aria-label="Next slide"
          title="Next Page (→ or Space)"
          disabled={currentPage + 1 >= pageCount}
          onClick={goNext}
          style={{
            width: 32,
            height: 32,
            borderRadius: '50%',
            border: 'none',
            background:
              currentPage + 1 < pageCount
                ? 'rgba(255, 255, 255, 0.13)'
                : 'rgba(255, 255, 255, 0.04)',
            color: currentPage + 1 < pageCount ? '#ffffff' : 'rgba(255, 255, 255, 0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: currentPage + 1 < pageCount ? 'pointer' : 'default',
          }}
        >
          <Icon name="chevronRight" size={16} />
        </button>

        <div
          aria-hidden="true"
          style={{ width: 1, height: 18, background: 'rgba(255, 255, 255, 0.2)' }}
        />

        <button
          type="button"
          aria-label={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
          title={isFullscreen ? 'Exit Full Screen (F)' : 'Full Screen (F)'}
          onClick={toggleFullscreen}
          style={{
            width: 32,
            height: 32,
            borderRadius: '50%',
            border: 'none',
            background: isFullscreen ? 'rgba(74, 168, 255, 0.28)' : 'rgba(255, 255, 255, 0.13)',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="fit" size={14} />
        </button>

        <button
          type="button"
          aria-label="Exit slideshow"
          title="Exit Slideshow (Esc)"
          onClick={safeClose}
          style={{
            border: 'none',
            borderRadius: 999,
            padding: '7px 13px',
            background: 'rgba(255, 255, 255, 0.14)',
            color: '#ffffff',
            fontSize: 12,
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            cursor: 'pointer',
          }}
        >
          <Icon name="close" size={14} />
          Exit
        </button>
      </div>
    </div>
  );
};
