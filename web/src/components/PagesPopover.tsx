import React, { useEffect, useRef, useState } from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import type { PDFPageAppearance, PDFScrollMode } from '../types/model';
import { Icon } from './Icons';

interface PagesPopoverProps {
  onClose: () => void;
  onExportAnnotatedPDF?: () => void;
  onOpenGoToPage?: () => void;
  onImportCurrentPDF?: () => void;
  onOpenPageOrganizer?: () => void;
  onOpenContactSheet?: () => void;
  onOpenSlideshow?: () => void;
  onRotateCurrentPage?: () => void;
  onOpenInspector?: () => void;
  onRunOCR?: () => void;
  onPrintPDF?: () => void;
  onOpenExportOptions?: () => void;
}

export const PagesPopover: React.FC<PagesPopoverProps> = ({
  onClose,
  onExportAnnotatedPDF,
  onOpenGoToPage,
  onImportCurrentPDF,
  onOpenPageOrganizer,
  onOpenContactSheet,
  onOpenSlideshow,
  onRotateCurrentPage,
  onOpenInspector,
  onRunOCR,
  onPrintPDF,
  onOpenExportOptions,
}) => {
  const state = useDrawingState();
  const pdfDoc = state.pdfDocument;
  const pageCount = pdfDoc?.pageSizes.length ?? 0;
  const activePage = state.currentPDFPageIndex;

  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [statusMessage, setStatusMessage] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const cacheRef = useRef<PDFPageTileCache | null>(null);

  const pdfKey = pdfDoc?.pdfDataBase64 ?? null;

  useEffect(() => {
    if (!pdfKey) {
      cacheRef.current = null;
      return;
    }
    const cache = acquireSharedPDFTileCache(pdfKey);
    cacheRef.current = cache;

    // Seed any already-cached thumbnails synchronously
    const seeded: Record<number, string> = {};
    for (let i = 0; i < pageCount; i++) {
      const hit = cache.getCachedThumbnail(i);
      if (hit) seeded[i] = hit;
    }
    setThumbs(seeded);

    return () => {
      cacheRef.current = null;
      releaseSharedPDFTileCache(pdfKey);
    };
  }, [pdfKey, pageCount]);

  // Lazily render page thumbnails as rows scroll near the popover viewport
  useEffect(() => {
    const root = listRef.current;
    const cache = cacheRef.current;
    if (!root || !cache || pageCount === 0) return;

    let cancelled = false;
    const requestPageThumb = (idx: number) => {
      cache.requestThumbnail(idx, (url) => {
        if (!cancelled) {
          setThumbs((prev) => (prev[idx] === url ? prev : { ...prev, [idx]: url }));
        }
      });
    };

    // Always kick off the first 6 visible thumbnails + active page immediately
    const immediateEnd = Math.min(pageCount, 6);
    for (let i = 0; i < immediateEnd; i++) requestPageThumb(i);
    if (activePage >= immediateEnd && activePage < pageCount) {
      requestPageThumb(activePage);
    }

    if (typeof IntersectionObserver === 'undefined') {
      for (let i = immediateEnd; i < pageCount; i++) requestPageThumb(i);
      return () => {
        cancelled = true;
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const idxStr = (entry.target as HTMLElement).dataset.pageIndex;
          if (idxStr !== undefined) {
            const idx = Number(idxStr);
            if (Number.isInteger(idx) && idx >= 0 && idx < pageCount) {
              requestPageThumb(idx);
            }
          }
        }
      },
      { root, rootMargin: '160px 0px' }
    );

    const items = root.querySelectorAll<HTMLElement>('[data-page-index]');
    items.forEach((el) => observer.observe(el));

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdfKey, pageCount, activePage]);

  if (!pdfDoc) return null;

  const handleSelectPage = (idx: number) => {
    drawingStore.goToPDFPage(idx);
    setStatusMessage(`Page ${idx + 1} of ${pageCount}`);
  };

  const handleScrollMode = (mode: PDFScrollMode) => {
    drawingStore.setPDFScrollMode(mode);
    setStatusMessage(
      mode === 'continuous'
        ? 'Continuous scroll mode'
        : mode === 'singlePage'
          ? 'Single page mode'
          : 'Two-page spread mode'
    );
  };

  const handleAppearance = (appearance: PDFPageAppearance) => {
    drawingStore.setPDFAppearance(appearance);
    const label =
      appearance === 'original'
        ? 'Original appearance'
        : appearance === 'dim'
          ? 'Dim appearance'
          : 'Smart Invert appearance';
    setStatusMessage(label);
  };

  const appearanceClass =
    pdfDoc.appearance === 'smartInvert'
      ? 'pdf-thumb-smart-invert'
      : pdfDoc.appearance === 'dim'
        ? 'pdf-thumb-dim'
        : '';

  return (
    <div
      className="glass-surface pages-popover"
      role="region"
      aria-label="PDF Pages and Display Options"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <p role="status" className="visually-hidden">
        {statusMessage}
      </p>

      <div className="popover-header">
        <div className="pages-header-title-group">
          <span className="popover-title">Pages</span>
          <span className="pages-counter-pill">
            {activePage + 1} / {pageCount}
          </span>
        </div>
        <div className="popover-header-actions">
          {onOpenGoToPage && (
            <button
              type="button"
              className="mini-icon-btn"
              aria-label="Go to Page or Section"
              data-tooltip="Go to Page or Section"
              data-shortcut="⌘G"
              onClick={() => {
                onClose();
                onOpenGoToPage();
              }}
            >
              <Icon name="search" size={14} />
            </button>
          )}
          {onExportAnnotatedPDF && (
            <button
              type="button"
              className="mini-icon-btn pages-export-icon-btn"
              aria-label="Export Annotated PDF"
              data-tooltip="Export Annotated PDF"
              onClick={() => {
                onClose();
                onExportAnnotatedPDF();
              }}
            >
              <Icon name="exportPDF" size={14} />
            </button>
          )}
        </div>
      </div>

      {onImportCurrentPDF && (
        <div className="pages-unimported-banner">
          <span className="pages-unimported-label">
            <Icon name="externalLink" size={13} />
            <span>Unimported PDF</span>
          </span>
          <button
            type="button"
            className="pages-unimported-import-pill"
            aria-label="Import PDF into All Tissues"
            onClick={() => {
              onImportCurrentPDF();
              setStatusMessage('PDF imported into All Tissues');
            }}
          >
            Import
          </button>
        </div>
      )}

      <div className="pages-controls">
        <div className="pages-control-row">
          <span className="pages-control-label">Scroll</span>
          <div className="pages-segmented" role="group" aria-label="Scroll Mode">
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.scrollMode === 'continuous'}
              onClick={() => handleScrollMode('continuous')}
            >
              <Icon name="scrollContinuous" size={13} />
              <span>Continuous</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.scrollMode === 'singlePage'}
              onClick={() => handleScrollMode('singlePage')}
            >
              <Icon name="scrollSingle" size={13} />
              <span>Single</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.scrollMode === 'twoPage'}
              onClick={() => handleScrollMode('twoPage')}
            >
              <Icon name="scrollTwoPage" size={13} />
              <span>Two Page</span>
            </button>
          </div>
        </div>

        <div className="pages-control-row">
          <span className="pages-control-label">Paper</span>
          <div className="pages-segmented" role="group" aria-label="Page Appearance">
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.appearance === 'original'}
              onClick={() => handleAppearance('original')}
            >
              <span>Original</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.appearance === 'dim'}
              onClick={() => handleAppearance('dim')}
            >
              <span>Dim</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={pdfDoc.appearance === 'smartInvert'}
              onClick={() => handleAppearance('smartInvert')}
            >
              <span>Smart Invert</span>
            </button>
          </div>
        </div>
        <div className="pages-control-row">
          <span className="pages-control-label">Edge</span>
          <div className="pages-segmented" role="group" aria-label="PDF Page Edge Style">
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={state.appSettings.showPDFPageShadow !== false}
              onClick={() => {
                drawingStore.setAppSettings({ showPDFPageShadow: true });
                setStatusMessage('Page shadow enabled');
              }}
            >
              <span>Shadow</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={state.appSettings.showPDFPageShadow === false}
              onClick={() => {
                drawingStore.setAppSettings({ showPDFPageShadow: false });
                setStatusMessage('Page border-only mode');
              }}
            >
              <span>Border</span>
            </button>
          </div>
        </div>

        <div className="pages-control-row">
          <span className="pages-control-label">Zoom</span>
          <div className="pages-segmented" role="group" aria-label="PDF Zoom Lock">
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={!state.isPDFZoomLocked}
              onClick={() => {
                drawingStore.setPDFZoomLocked(false);
                setStatusMessage('PDF zoom unlocked');
              }}
            >
              <Icon name="lockOpen" size={12} />
              <span>Unlocked</span>
            </button>
            <button
              type="button"
              className="pages-seg-btn"
              aria-pressed={state.isPDFZoomLocked}
              onClick={() => {
                drawingStore.setPDFZoomLocked(true);
                setStatusMessage('PDF zoom locked with single-finger scroll');
              }}
            >
              <Icon name="lock" size={12} />
              <span>Locked</span>
            </button>
          </div>
        </div>

        {(onOpenPageOrganizer ||
          onOpenContactSheet ||
          onOpenSlideshow ||
          onRotateCurrentPage ||
          onOpenInspector ||
          onRunOCR ||
          onPrintPDF ||
          onOpenExportOptions) && (
          <div className="pages-quick-actions-strip" role="group" aria-label="PDF Tools and Actions">
            {onOpenPageOrganizer && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onOpenPageOrganizer();
                }}
              >
                <Icon name="layers" size={12} />
                <span>Organize</span>
              </button>
            )}
            {onOpenContactSheet && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onOpenContactSheet();
                }}
              >
                <Icon name="thumbnails" size={12} />
                <span>Grid</span>
              </button>
            )}
            {onOpenSlideshow && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onOpenSlideshow();
                }}
              >
                <Icon name="scenes" size={12} />
                <span>Present</span>
              </button>
            )}
            {onRotateCurrentPage && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onRotateCurrentPage();
                  setStatusMessage('Rotated page 90° clockwise');
                }}
              >
                <Icon name="rotateCw" size={12} />
                <span>Rotate</span>
              </button>
            )}
            {onOpenInspector && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onOpenInspector();
                }}
              >
                <Icon name="about" size={12} />
                <span>Inspect</span>
              </button>
            )}
            {onRunOCR && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onRunOCR();
                }}
              >
                <Icon name="sparkles" size={12} />
                <span>Extract Text</span>
              </button>
            )}
            {onPrintPDF && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onPrintPDF();
                }}
              >
                <Icon name="exportPDF" size={12} />
                <span>Print</span>
              </button>
            )}
            {onOpenExportOptions && (
              <button
                type="button"
                className="pages-quick-chip"
                onClick={() => {
                  onClose();
                  onOpenExportOptions();
                }}
              >
                <Icon name="sliders" size={12} />
                <span>Export…</span>
              </button>
            )}
          </div>
        )}
      </div>

      <ol ref={listRef} role="list" className="pages-list" aria-label="PDF page thumbnails">
        {pdfDoc.pageSizes.map((sz, idx) => {
          const isActive = idx === activePage;
          const aspect = sz.height > 0 ? Math.max(0.45, Math.min(1.6, sz.width / sz.height)) : 0.77;
          const thumbUrl = thumbs[idx];
          return (
            <li
              key={idx}
              data-page-index={idx}
              className={`page-thumb-li ${idx >= 6 ? 'page-thumb-deferred' : ''}`}
            >
              <button
                type="button"
                className={`page-thumb-btn ${isActive ? 'active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleSelectPage(idx)}
              >
                <div
                  className={`page-thumb-frame ${appearanceClass}`}
                  style={{ aspectRatio: `${aspect}` }}
                >
                  {thumbUrl ? (
                    <img src={thumbUrl} alt={`Page ${idx + 1}`} />
                  ) : (
                    <span className="page-thumb-placeholder">{idx + 1}</span>
                  )}
                </div>
                <div className="page-thumb-meta">
                  <span className="page-thumb-title">Page {idx + 1}</span>
                  <span className="page-thumb-dims">
                    {Math.round(sz.width)} × {Math.round(sz.height)} pt
                  </span>
                </div>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
