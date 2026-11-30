import React, { useEffect, useMemo, useRef, useState } from 'react';
import { renderPDFPageSnapshot } from '../engine/pdfRenderer';
import type { PDFCanvasDocument, PDFNormalizedRect } from '../types/model';
import { Icon } from './Icons';

export interface PDFCropOverlayProps {
  pdfDocument: PDFCanvasDocument;
  pageIndex: number;
  selectedPages?: number[];
  onApply: (targetIndices: number[], cropRect: PDFNormalizedRect) => void | Promise<void>;
  onClose: () => void;
}

type DragMode = 'move' | 'nw' | 'ne' | 'se' | 'sw' | 'n' | 'e' | 's' | 'w';

interface DragSession {
  mode: DragMode;
  startClientX: number;
  startClientY: number;
  stageWidth: number;
  stageHeight: number;
  startCrop: PDFNormalizedRect;
}

const MIN_CROP_FRACTION = 0.05;
const FULL_CROP: PDFNormalizedRect = { x: 0, y: 0, width: 1, height: 1 };

export const PDFCropOverlay: React.FC<PDFCropOverlayProps> = ({
  pdfDocument,
  pageIndex,
  selectedPages,
  onApply,
  onClose,
}) => {
  const pageCount = pdfDocument.pageSizes.length;
  const safeIndex = Math.max(0, Math.min(pageIndex, Math.max(0, pageCount - 1)));
  const pageSize = pdfDocument.pageSizes[safeIndex] ?? { width: 612, height: 792 };
  const aspectRatio = pageSize.height > 0 ? pageSize.width / pageSize.height : 612 / 792;

  const [cropRect, setCropRect] = useState<PDFNormalizedRect>(FULL_CROP);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isApplying, setIsApplying] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);

  const validSelectedPages = useMemo(() => {
    const raw = selectedPages && selectedPages.length > 0 ? selectedPages : [safeIndex];
    const dedup = Array.from(
      new Set(raw.filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount))
    ).sort((a, b) => a - b);
    return dedup.length > 0 ? dedup : [safeIndex];
  }, [selectedPages, safeIndex, pageCount]);

  // Render high-res snapshot of the target page via pdf.js
  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setPreviewUrl(null);

    void (async () => {
      try {
        const canvas = await renderPDFPageSnapshot(pdfDocument.pdfDataBase64, safeIndex, 1100);
        if (cancelled) {
          if (canvas) {
            canvas.width = 0;
            canvas.height = 0;
          }
          return;
        }
        if (canvas) {
          const url = canvas.toDataURL('image/png');
          canvas.width = 0;
          canvas.height = 0;
          setPreviewUrl(url);
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfDocument.pdfDataBase64, safeIndex]);

  // Escape closes crop overlay (capture phase so parent modal stays open)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const isFullPage =
    cropRect.x <= 0.0005 &&
    cropRect.y <= 0.0005 &&
    cropRect.width >= 0.999 &&
    cropRect.height >= 0.999;

  const croppedW = Math.max(1, Math.round(pageSize.width * cropRect.width));
  const croppedH = Math.max(1, Math.round(pageSize.height * cropRect.height));
  const wPct = Math.round(cropRect.width * 100);
  const hPct = Math.round(cropRect.height * 100);
  const croppedAspect = (croppedW / Math.max(1, croppedH)).toFixed(2);

  const startDrag = (mode: DragMode, e: React.PointerEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      stageWidth: rect.width,
      stageHeight: rect.height,
      startCrop: { ...cropRect },
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const session = dragRef.current;
    if (!session) return;
    e.preventDefault();
    e.stopPropagation();

    const dx = (e.clientX - session.startClientX) / session.stageWidth;
    const dy = (e.clientY - session.startClientY) / session.stageHeight;
    const s = session.startCrop;

    if (session.mode === 'move') {
      const nx = Math.min(Math.max(s.x + dx, 0), 1 - s.width);
      const ny = Math.min(Math.max(s.y + dy, 0), 1 - s.height);
      setCropRect({ x: nx, y: ny, width: s.width, height: s.height });
      return;
    }

    let left = s.x;
    let top = s.y;
    let right = s.x + s.width;
    let bottom = s.y + s.height;

    if (session.mode.includes('w')) {
      left = Math.min(Math.max(0, s.x + dx), right - MIN_CROP_FRACTION);
    }
    if (session.mode.includes('e')) {
      right = Math.max(Math.min(1, s.x + s.width + dx), left + MIN_CROP_FRACTION);
    }
    if (session.mode.includes('n')) {
      top = Math.min(Math.max(0, s.y + dy), bottom - MIN_CROP_FRACTION);
    }
    if (session.mode.includes('s')) {
      bottom = Math.max(Math.min(1, s.y + s.height + dy), top + MIN_CROP_FRACTION);
    }

    setCropRect({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    });
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    dragRef.current = null;
  };

  const applySymmetricInset = (inset: number) => {
    const c = Math.min(Math.max(inset, 0), 0.4);
    setCropRect({ x: c, y: c, width: 1 - c * 2, height: 1 - c * 2 });
  };

  const handleApply = async (targets: number[]) => {
    if (isFullPage || isApplying) return;
    setIsApplying(true);
    try {
      await onApply(targets, cropRect);
      onClose();
    } finally {
      setIsApplying(false);
    }
  };

  const imgFilter =
    pdfDocument.appearance === 'smartInvert'
      ? 'invert(0.92) hue-rotate(180deg)'
      : pdfDocument.appearance === 'dim'
        ? 'brightness(0.88)'
        : undefined;

  const pctX = cropRect.x * 100;
  const pctY = cropRect.y * 100;
  const pctW = cropRect.width * 100;
  const pctH = cropRect.height * 100;

  const handleStyleBase: React.CSSProperties = {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9999,
    background: '#ffffff',
    border: '2.5px solid var(--accent)',
    boxShadow: '0 2px 6px rgba(0,0,0,0.4)',
    transform: 'translate(-50%, -50%)',
    touchAction: 'none',
    zIndex: 4,
  };

  const edgeBarBase: React.CSSProperties = {
    position: 'absolute',
    touchAction: 'none',
    zIndex: 3,
  };

  return (
    <div
      className="modal-backdrop pdf-crop-backdrop"
      style={{ zIndex: 80 }}
      role="dialog"
      aria-modal="true"
      aria-label={`Crop PDF Page ${safeIndex + 1}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="glass-surface modal-card pdf-crop-modal"
        style={{
          maxWidth: 740,
          width: '94vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '14px 18px',
            borderBottom: '1px solid var(--surface-border)',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650 }}>
              Crop Page {safeIndex + 1}
            </h2>
            <p
              style={{
                margin: '2px 0 0',
                fontSize: 12,
                color: 'var(--text-secondary)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {croppedW} × {croppedH} pt · {wPct}% × {hPct}% · {croppedAspect}:1
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12 }}
              onClick={() => applySymmetricInset(0.05)}
            >
              Trim 5%
            </button>
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12 }}
              onClick={() => applySymmetricInset(0.1)}
            >
              Trim 10%
            </button>
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12, opacity: isFullPage ? 0.45 : 1 }}
              disabled={isFullPage}
              onClick={() => setCropRect(FULL_CROP)}
            >
              Reset
            </button>
            <button
              type="button"
              className="toolbar-btn"
              style={{ minWidth: 30, height: 30, padding: 0 }}
              aria-label="Close crop dialog"
              onClick={onClose}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>

        {/* Interactive Crop Stage */}
        <div
          style={{
            flex: 1,
            minHeight: 280,
            padding: 22,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(128, 128, 136, 0.08)',
            overflow: 'hidden',
          }}
        >
          <div
            ref={stageRef}
            style={{
              position: 'relative',
              aspectRatio: String(aspectRatio),
              height: aspectRatio < 1 ? 'min(56vh, 520px)' : undefined,
              width: aspectRatio >= 1 ? 'min(640px, 82vw)' : undefined,
              maxWidth: '100%',
              maxHeight: '56vh',
              background: pdfDocument.appearance === 'smartInvert' ? '#141416' : '#ffffff',
              borderRadius: 4,
              boxShadow: '0 10px 30px rgba(0, 0, 0, 0.25)',
              userSelect: 'none',
              touchAction: 'none',
            }}
          >
            {previewUrl ? (
              <img
                src={previewUrl}
                alt={`Page ${safeIndex + 1} preview`}
                draggable={false}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'fill',
                  borderRadius: 4,
                  pointerEvents: 'none',
                  filter: imgFilter,
                }}
              />
            ) : (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--text-secondary)',
                  fontSize: 13,
                }}
              >
                {isLoading ? 'Rendering page…' : 'Preview unavailable'}
              </div>
            )}

            {/* Darkened outside-crop mask (even-odd SVG) */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                borderRadius: 4,
                zIndex: 1,
              }}
            >
              <path
                fill="rgba(0, 0, 0, 0.56)"
                fillRule="evenodd"
                d={`M0 0 H100 V100 H0 Z M${pctX} ${pctY} H${pctX + pctW} V${pctY + pctH} H${pctX} Z`}
              />
            </svg>

            {/* Draggable interior crop box + rule-of-thirds guides */}
            <div
              role="presentation"
              onPointerDown={(e) => startDrag('move', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{
                position: 'absolute',
                left: `${pctX}%`,
                top: `${pctY}%`,
                width: `${pctW}%`,
                height: `${pctH}%`,
                border: '2px solid #ffffff',
                boxShadow: '0 0 0 1px rgba(0,0,0,0.35), inset 0 0 0 1px rgba(0,0,0,0.2)',
                cursor: 'move',
                touchAction: 'none',
                zIndex: 2,
              }}
            >
              {/* Rule-of-thirds grid lines */}
              <div
                style={{
                  position: 'absolute',
                  left: '33.333%',
                  top: 0,
                  bottom: 0,
                  width: 1,
                  background: 'rgba(255,255,255,0.35)',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: '66.666%',
                  top: 0,
                  bottom: 0,
                  width: 1,
                  background: 'rgba(255,255,255,0.35)',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: '33.333%',
                  left: 0,
                  right: 0,
                  height: 1,
                  background: 'rgba(255,255,255,0.35)',
                  pointerEvents: 'none',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: '66.666%',
                  left: 0,
                  right: 0,
                  height: 1,
                  background: 'rgba(255,255,255,0.35)',
                  pointerEvents: 'none',
                }}
              />
            </div>

            {/* Edge resize zones (N / S / W / E) */}
            <div
              role="presentation"
              onPointerDown={(e) => startDrag('n', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{
                ...edgeBarBase,
                left: `${pctX}%`,
                top: `${pctY}%`,
                width: `${pctW}%`,
                height: 12,
                transform: 'translateY(-50%)',
                cursor: 'ns-resize',
              }}
            />
            <div
              role="presentation"
              onPointerDown={(e) => startDrag('s', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{
                ...edgeBarBase,
                left: `${pctX}%`,
                top: `${pctY + pctH}%`,
                width: `${pctW}%`,
                height: 12,
                transform: 'translateY(-50%)',
                cursor: 'ns-resize',
              }}
            />
            <div
              role="presentation"
              onPointerDown={(e) => startDrag('w', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{
                ...edgeBarBase,
                left: `${pctX}%`,
                top: `${pctY}%`,
                width: 12,
                height: `${pctH}%`,
                transform: 'translateX(-50%)',
                cursor: 'ew-resize',
              }}
            />
            <div
              role="presentation"
              onPointerDown={(e) => startDrag('e', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{
                ...edgeBarBase,
                left: `${pctX + pctW}%`,
                top: `${pctY}%`,
                width: 12,
                height: `${pctH}%`,
                transform: 'translateX(-50%)',
                cursor: 'ew-resize',
              }}
            />

            {/* 4 Draggable Corner Handles */}
            <div
              role="slider"
              aria-label="Top-left crop handle"
              aria-valuetext={`${Math.round(pctX)}%, ${Math.round(pctY)}%`}
              tabIndex={0}
              onPointerDown={(e) => startDrag('nw', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{ ...handleStyleBase, left: `${pctX}%`, top: `${pctY}%`, cursor: 'nwse-resize' }}
            />
            <div
              role="slider"
              aria-label="Top-right crop handle"
              aria-valuetext={`${Math.round(pctX + pctW)}%, ${Math.round(pctY)}%`}
              tabIndex={0}
              onPointerDown={(e) => startDrag('ne', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{ ...handleStyleBase, left: `${pctX + pctW}%`, top: `${pctY}%`, cursor: 'nesw-resize' }}
            />
            <div
              role="slider"
              aria-label="Bottom-right crop handle"
              aria-valuetext={`${Math.round(pctX + pctW)}%, ${Math.round(pctY + pctH)}%`}
              tabIndex={0}
              onPointerDown={(e) => startDrag('se', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{ ...handleStyleBase, left: `${pctX + pctW}%`, top: `${pctY + pctH}%`, cursor: 'nwse-resize' }}
            />
            <div
              role="slider"
              aria-label="Bottom-left crop handle"
              aria-valuetext={`${Math.round(pctX)}%, ${Math.round(pctY + pctH)}%`}
              tabIndex={0}
              onPointerDown={(e) => startDrag('sw', e)}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              style={{ ...handleStyleBase, left: `${pctX}%`, top: `${pctY + pctH}%`, cursor: 'nesw-resize' }}
            />
          </div>
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '12px 18px',
            borderTop: '1px solid var(--surface-border)',
            flexWrap: 'wrap',
          }}
        >
          <button type="button" className="secondary-pill-btn" onClick={onClose}>
            Cancel
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {validSelectedPages.length > 1 && (
              <button
                type="button"
                className="secondary-pill-btn"
                disabled={isFullPage || isApplying}
                style={{ opacity: isFullPage || isApplying ? 0.45 : 1 }}
                onClick={() => void handleApply(validSelectedPages)}
              >
                Apply to {validSelectedPages.length} Selected Pages
              </button>
            )}
            <button
              type="button"
              className="primary-pill-btn"
              disabled={isFullPage || isApplying}
              style={{ opacity: isFullPage || isApplying ? 0.45 : 1 }}
              onClick={() => void handleApply([safeIndex])}
            >
              {isApplying ? 'Cropping…' : 'Apply to Current Page'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
