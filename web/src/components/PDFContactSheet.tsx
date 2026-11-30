import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import type { PDFCanvasDocument } from '../types/model';
import { Icon } from './Icons';

export interface PDFContactSheetProps {
  pdfDocument: PDFCanvasDocument;
  currentPageIndex: number;
  annotationCountForPage?: (pageIndex: number) => number;
  onSelectPage: (pageIndex: number) => void;
  onToggleBookmark?: (pageIndex: number) => void;
  onOrganizePages?: (selectedPageIndices: number[]) => void;
  onClose: () => void;
}

export const PDFContactSheet: React.FC<PDFContactSheetProps> = ({
  pdfDocument,
  currentPageIndex,
  annotationCountForPage,
  onSelectPage,
  onToggleBookmark,
  onOrganizePages,
  onClose,
}) => {
  const pageCount = pdfDocument.pageSizes.length;
  const pdfKey = pdfDocument.pdfDataBase64;
  const appearance = pdfDocument.appearance;

  const [thumbSize, setThumbSize] = useState<number>(172);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [bookmarksOnly, setBookmarksOnly] = useState(false);
  const [isSelecting, setIsSelecting] = useState(false);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(() => new Set());

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const cacheRef = useRef<PDFPageTileCache | null>(null);

  const bookmarkedSet = useMemo(() => {
    const set = new Set<number>();
    for (const bm of pdfDocument.bookmarks ?? []) {
      set.add(bm.pageIndex);
    }
    return set;
  }, [pdfDocument.bookmarks]);

  const displayedPages = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < pageCount; i++) {
      if (!bookmarksOnly || bookmarkedSet.has(i)) out.push(i);
    }
    return out;
  }, [pageCount, bookmarksOnly, bookmarkedSet]);

  const builtInCounts = useMemo(() => {
    const map = new Map<number, number>();
    const bump = (idx: number) => map.set(idx, (map.get(idx) ?? 0) + 1);
    for (const m of pdfDocument.textMarkups ?? []) bump(m.pageIndex);
    for (const n of pdfDocument.stickyNotes ?? []) bump(n.pageIndex);
    for (const r of pdfDocument.redactions ?? []) bump(r.pageIndex);
    for (const l of pdfDocument.loupes ?? []) bump(l.pageIndex);
    return map;
  }, [
    pdfDocument.textMarkups,
    pdfDocument.stickyNotes,
    pdfDocument.redactions,
    pdfDocument.loupes,
  ]);

  // Escape key closes (or cancels multi-select first)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (isSelecting) {
          setIsSelecting(false);
          setSelectedPages(new Set());
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSelecting, onClose]);

  // Acquire shared PDF tile cache & seed already-cached thumbnails
  useEffect(() => {
    if (!pdfKey) {
      cacheRef.current = null;
      return;
    }
    const cache = acquireSharedPDFTileCache(pdfKey);
    cacheRef.current = cache;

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

  // Lazily render visible thumbnails via IntersectionObserver
  useEffect(() => {
    const root = scrollContainerRef.current;
    const cache = cacheRef.current;
    if (!root || !cache || pageCount === 0) return;

    let cancelled = false;
    const requestThumb = (idx: number) => {
      cache.requestThumbnail(idx, (dataUrl) => {
        if (!cancelled) {
          setThumbs((prev) => (prev[idx] === dataUrl ? prev : { ...prev, [idx]: dataUrl }));
        }
      });
    };

    const eagerCount = Math.min(pageCount, 12);
    for (let i = 0; i < eagerCount; i++) requestThumb(i);
    if (currentPageIndex >= eagerCount && currentPageIndex < pageCount) {
      requestThumb(currentPageIndex);
    }

    if (typeof IntersectionObserver === 'undefined') {
      for (let i = eagerCount; i < pageCount; i++) requestThumb(i);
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
              requestThumb(idx);
            }
          }
        }
      },
      { root, rootMargin: '240px 0px' }
    );

    const nodes = root.querySelectorAll<HTMLElement>('[data-page-index]');
    nodes.forEach((el) => observer.observe(el));

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdfKey, pageCount, currentPageIndex, bookmarksOnly, thumbSize]);

  // Scroll active page into view on mount
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root) return;
    const activeEl = root.querySelector<HTMLElement>(`[data-page-index="${currentPageIndex}"]`);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }, [currentPageIndex]);

  const handleTileClick = (idx: number) => {
    if (isSelecting) {
      setSelectedPages((prev) => {
        const next = new Set(prev);
        if (next.has(idx)) next.delete(idx);
        else next.add(idx);
        return next;
      });
      return;
    }
    onSelectPage(idx);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="PDF Contact Sheet"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1150,
        display: 'flex',
        flexDirection: 'column',
        background: 'rgba(18, 19, 22, 0.78)',
        backdropFilter: 'blur(26px) saturate(160%)',
        WebkitBackdropFilter: 'blur(26px) saturate(160%)',
        color: '#f5f5f7',
      }}
    >
      {/* Top Toolbar */}
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 14,
          padding: '12px 20px',
          background: 'rgba(28, 28, 32, 0.86)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Icon name="thumbnails" size={18} />
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Contact Sheet</h2>
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              padding: '3px 9px',
              borderRadius: 999,
              background: 'rgba(255, 255, 255, 0.12)',
              color: 'rgba(245, 245, 247, 0.8)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {pageCount} {pageCount === 1 ? 'page' : 'pages'}
          </span>

          {bookmarkedSet.size > 0 && (
            <button
              type="button"
              onClick={() => setBookmarksOnly((v) => !v)}
              style={{
                border: 'none',
                borderRadius: 999,
                padding: '5px 11px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                background: bookmarksOnly
                  ? 'rgba(255, 204, 0, 0.24)'
                  : 'rgba(255, 255, 255, 0.10)',
                color: bookmarksOnly ? '#ffd60a' : '#f5f5f7',
              }}
            >
              <span aria-hidden="true">{bookmarksOnly ? '★' : '☆'}</span>
              Bookmarked ({bookmarkedSet.size})
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {/* Zoom slider */}
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 12px',
              borderRadius: 999,
              background: 'rgba(255, 255, 255, 0.09)',
              fontSize: 11.5,
              color: 'rgba(245, 245, 247, 0.75)',
            }}
          >
            <Icon name="zoomOut" size={14} />
            <input
              type="range"
              aria-label="Thumbnail size"
              min={110}
              max={280}
              step={8}
              value={thumbSize}
              onChange={(e) => setThumbSize(Number(e.target.value))}
              style={{ width: 116, accentColor: 'var(--accent, #4aa8ff)' }}
            />
            <Icon name="zoomIn" size={14} />
          </label>

          {onOrganizePages && (
            <button
              type="button"
              onClick={() => {
                if (isSelecting && selectedPages.size > 0) {
                  onOrganizePages(Array.from(selectedPages).sort((a, b) => a - b));
                  onClose();
                } else {
                  setIsSelecting((prev) => {
                    if (prev) setSelectedPages(new Set());
                    return !prev;
                  });
                }
              }}
              style={{
                border: 'none',
                borderRadius: 999,
                padding: '6px 13px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                background: isSelecting ? 'var(--accent, #007aff)' : 'rgba(255, 255, 255, 0.12)',
                color: '#ffffff',
              }}
            >
              {isSelecting
                ? selectedPages.size > 0
                  ? `Organize Pages (${selectedPages.size})`
                  : 'Done Selecting'
                : 'Select'}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            style={{
              border: 'none',
              borderRadius: 999,
              padding: '6px 13px',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              background: 'rgba(255, 255, 255, 0.14)',
              color: '#ffffff',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <Icon name="close" size={14} />
            Close
          </button>
        </div>
      </header>

      {/* Responsive Thumbnail Grid */}
      <div
        ref={scrollContainerRef}
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 24,
        }}
      >
        {displayedPages.length === 0 ? (
          <div
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: 'rgba(245, 245, 247, 0.65)',
            }}
          >
            <span style={{ fontSize: 14, fontWeight: 600 }}>
              {bookmarksOnly ? 'No bookmarked pages' : 'No PDF pages to display'}
            </span>
            {bookmarksOnly && (
              <button
                type="button"
                onClick={() => setBookmarksOnly(false)}
                style={{
                  border: 'none',
                  borderRadius: 999,
                  padding: '6px 14px',
                  background: 'var(--accent, #007aff)',
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Show All Pages
              </button>
            )}
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(auto-fill, minmax(${thumbSize}px, 1fr))`,
              gap: 20,
              alignItems: 'end',
            }}
          >
            {displayedPages.map((idx) => {
              const sz = pdfDocument.pageSizes[idx];
              const aspect =
                sz && sz.height > 0
                  ? Math.min(Math.max(sz.width / sz.height, 0.5), 1.8)
                  : 0.77;
              const isCurrent = idx === currentPageIndex;
              const isSelected = selectedPages.has(idx);
              const isBookmarked = bookmarkedSet.has(idx);
              const annCount = annotationCountForPage
                ? annotationCountForPage(idx)
                : builtInCounts.get(idx) ?? 0;
              const thumbUrl = thumbs[idx];

              return (
                <div
                  key={idx}
                  data-page-index={idx}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 8,
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={`Page ${idx + 1}`}
                    onClick={() => handleTileClick(idx)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleTileClick(idx);
                      }
                    }}
                    style={{
                      position: 'relative',
                      width: '100%',
                      aspectRatio: `${aspect}`,
                      borderRadius: 10,
                      overflow: 'hidden',
                      background: appearance === 'smartInvert' ? '#18181b' : '#ffffff',
                      border:
                        isSelected || isCurrent
                          ? '2.5px solid var(--accent, #4aa8ff)'
                          : '1px solid rgba(255, 255, 255, 0.16)',
                      boxShadow: isCurrent
                        ? '0 0 0 3px rgba(74, 168, 255, 0.35), 0 10px 26px rgba(0,0,0,0.45)'
                        : '0 8px 22px rgba(0, 0, 0, 0.38)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={`Page ${idx + 1}`}
                        draggable={false}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'contain',
                          display: 'block',
                          filter:
                            appearance === 'smartInvert'
                              ? 'invert(0.92) hue-rotate(180deg)'
                              : appearance === 'dim'
                              ? 'brightness(0.87)'
                              : undefined,
                        }}
                      />
                    ) : (
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: appearance === 'smartInvert' ? '#888' : '#999',
                        }}
                      >
                        {idx + 1}
                      </span>
                    )}

                    {/* Top-left annotation count badge */}
                    {annCount > 0 && (
                      <span
                        title={`${annCount} annotations on page ${idx + 1}`}
                        style={{
                          position: 'absolute',
                          top: 7,
                          left: 7,
                          padding: '2px 7px',
                          borderRadius: 999,
                          background: 'rgba(0, 122, 255, 0.92)',
                          color: '#ffffff',
                          fontSize: 10,
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums',
                          boxShadow: '0 2px 6px rgba(0,0,0,0.35)',
                        }}
                      >
                        {annCount}
                      </span>
                    )}

                    {/* Top-right selection checkbox or bookmark star */}
                    {isSelecting ? (
                      <span
                        style={{
                          position: 'absolute',
                          top: 7,
                          right: 7,
                          width: 22,
                          height: 22,
                          borderRadius: '50%',
                          background: isSelected
                            ? 'var(--accent, #007aff)'
                            : 'rgba(0, 0, 0, 0.48)',
                          border: '1.5px solid #ffffff',
                          color: '#ffffff',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {isSelected && <Icon name="check" size={13} />}
                      </span>
                    ) : (
                      (isBookmarked || onToggleBookmark) && (
                        <button
                          type="button"
                          aria-label={
                            isBookmarked
                              ? `Remove bookmark on page ${idx + 1}`
                              : `Bookmark page ${idx + 1}`
                          }
                          title={isBookmarked ? 'Bookmarked' : 'Toggle bookmark'}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleBookmark?.(idx);
                          }}
                          style={{
                            position: 'absolute',
                            top: 7,
                            right: 7,
                            width: 24,
                            height: 24,
                            borderRadius: '50%',
                            border: 'none',
                            background: isBookmarked
                              ? 'rgba(0, 0, 0, 0.62)'
                              : 'rgba(0, 0, 0, 0.30)',
                            color: isBookmarked ? '#ffd60a' : 'rgba(255, 255, 255, 0.8)',
                            opacity: isBookmarked ? 1 : 0.6,
                            fontSize: 13,
                            lineHeight: 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            cursor: onToggleBookmark ? 'pointer' : 'default',
                          }}
                        >
                          {isBookmarked ? '★' : '☆'}
                        </button>
                      )
                    )}
                  </div>

                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: isCurrent ? 700 : 500,
                      color: isCurrent ? 'var(--accent, #4aa8ff)' : 'rgba(245, 245, 247, 0.85)',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    Page {idx + 1}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
