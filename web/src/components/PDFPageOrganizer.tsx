import React, { useEffect, useMemo, useRef, useState } from 'react';
import { extractPDFPages } from '../engine/pdfPageEditor';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import type { PDFCanvasDocument, PDFNormalizedRect } from '../types/model';
import { Icon } from './Icons';
import { PDFCropOverlay } from './PDFCropOverlay';

export interface PDFPageOrganizerProps {
  pdfDocument: PDFCanvasDocument;
  currentPageIndex: number;
  boardName?: string;
  onRotate: (indices: number[], clockwise: boolean) => void | Promise<void>;
  onDelete: (indices: number[]) => void | Promise<void>;
  onReorder: (newOrder: number[]) => void | Promise<void>;
  onInsertBlank: (insertIndex: number) => void | Promise<void>;
  onMergePDF: (otherBytes: Uint8Array, insertIndex: number) => void | Promise<void>;
  onExtractPages?: (indices: number[]) => void | Promise<void>;
  onCropPages: (indices: number[], cropRect: PDFNormalizedRect) => void | Promise<void>;
  onSelectPage: (pageIndex: number) => void;
  onClose: () => void;
}

const RotateLeftIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.85}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 5L4.5 9.5L9 14" />
    <path d="M4.5 9.5H14C17.3 9.5 19.5 11.7 19.5 15C19.5 18 17.3 20 14 20H11" />
  </svg>
);

const RotateRightIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.85}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M15 5L19.5 9.5L15 14" />
    <path d="M19.5 9.5H10C6.7 9.5 4.5 11.7 4.5 15C4.5 18 6.7 20 10 20H13" />
  </svg>
);

const CropIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.85}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6.5 3V17.5H21" />
    <path d="M3 6.5H17.5V21" />
  </svg>
);

const BookmarkBadgeIcon: React.FC<{ size?: number }> = ({ size = 11 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d="M6 3.5C6 2.67 6.67 2 7.5 2H16.5C17.33 2 18 2.67 18 3.5V21.5L12 17.5L6 21.5V3.5Z" />
  </svg>
);

export const PDFPageOrganizer: React.FC<PDFPageOrganizerProps> = ({
  pdfDocument,
  currentPageIndex,
  boardName,
  onRotate,
  onDelete,
  onReorder,
  onInsertBlank,
  onMergePDF,
  onExtractPages,
  onCropPages,
  onSelectPage,
  onClose,
}) => {
  const pageCount = pdfDocument.pageSizes.length;
  const pdfKey = pdfDocument.pdfDataBase64;
  const clampedCurrent = Math.max(0, Math.min(currentPageIndex, Math.max(0, pageCount - 1)));

  const [selectedSet, setSelectedSet] = useState<Set<number>>(() =>
    pageCount > 0 ? new Set([clampedCurrent]) : new Set()
  );
  const [anchorIndex, setAnchorIndex] = useState<number>(clampedCurrent);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dropTargetIdx, setDropTargetIdx] = useState<number | null>(null);
  const [cropPageIdx, setCropPageIdx] = useState<number | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const gridRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cacheRef = useRef<PDFPageTileCache | null>(null);

  const bookmarkedPages = useMemo(
    () => new Set((pdfDocument.bookmarks ?? []).map((b) => b.pageIndex)),
    [pdfDocument.bookmarks]
  );

  const selectedList = useMemo(
    () =>
      Array.from(selectedSet)
        .filter((i) => i >= 0 && i < pageCount)
        .sort((a, b) => a - b),
    [selectedSet, pageCount]
  );

  // Clamp selection cleanly whenever pageCount changes after edit operations
  useEffect(() => {
    setSelectedSet((prev) => {
      if (pageCount === 0) return new Set();
      const filtered = Array.from(prev).filter((i) => i >= 0 && i < pageCount);
      if (filtered.length > 0) return new Set(filtered);
      return new Set([Math.max(0, Math.min(currentPageIndex, pageCount - 1))]);
    });
    setConfirmingDelete(false);
  }, [pageCount, currentPageIndex]);

  // Acquire shared pdf.js cache and seed cached thumbnails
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

  // Lazy-render thumbnails as cards enter the organizer grid viewport
  useEffect(() => {
    const root = gridRef.current;
    const cache = cacheRef.current;
    if (!root || !cache || pageCount === 0) return;

    let cancelled = false;
    const requestThumb = (idx: number) => {
      cache.requestThumbnail(idx, (url) => {
        if (!cancelled) {
          setThumbs((prev) => (prev[idx] === url ? prev : { ...prev, [idx]: url }));
        }
      });
    };

    const eagerCount = Math.min(pageCount, 12);
    for (let i = 0; i < eagerCount; i++) requestThumb(i);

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
          const raw = (entry.target as HTMLElement).dataset.pageIndex;
          if (raw === undefined) continue;
          const idx = Number(raw);
          if (Number.isInteger(idx) && idx >= 0 && idx < pageCount) {
            requestThumb(idx);
          }
        }
      },
      { root, rootMargin: '220px 0px' }
    );

    const cards = root.querySelectorAll<HTMLElement>('[data-page-index]');
    cards.forEach((el) => observer.observe(el));

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdfKey, pageCount]);

  // Keyboard shortcuts (Esc closes, Cmd/Ctrl+A selects all)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (cropPageIdx !== null) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmingDelete) {
          setConfirmingDelete(false);
        } else {
          onClose();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedSet(new Set(Array.from({ length: pageCount }, (_, i) => i)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cropPageIdx, confirmingDelete, onClose, pageCount]);

  const canDelete = selectedList.length > 0 && selectedList.length < pageCount;
  const canMoveLeft = pageCount > 1 && selectedList.length > 0 && selectedList[0] > 0;
  const canMoveRight =
    pageCount > 1 &&
    selectedList.length > 0 &&
    selectedList[selectedList.length - 1] < pageCount - 1;
  const insertAfterIndex =
    selectedList.length > 0
      ? selectedList[selectedList.length - 1] + 1
      : Math.min(clampedCurrent + 1, pageCount);

  const runAction = async (fn: () => void | Promise<void>, message?: string) => {
    if (isBusy) return;
    setIsBusy(true);
    setConfirmingDelete(false);
    try {
      await fn();
      if (message) setStatusMessage(message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleCardClick = (idx: number, e: React.MouseEvent) => {
    setConfirmingDelete(false);
    if (e.shiftKey) {
      const lo = Math.min(anchorIndex, idx);
      const hi = Math.max(anchorIndex, idx);
      setSelectedSet((prev) => {
        const next = new Set(prev);
        for (let i = lo; i <= hi; i++) next.add(i);
        return next;
      });
    } else if (e.metaKey || e.ctrlKey) {
      setSelectedSet((prev) => {
        const next = new Set(prev);
        if (next.has(idx)) {
          next.delete(idx);
        } else {
          next.add(idx);
        }
        return next;
      });
      setAnchorIndex(idx);
    } else {
      setSelectedSet(new Set([idx]));
      setAnchorIndex(idx);
    }
  };

  const toggleSingleCheck = (idx: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmingDelete(false);
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
    setAnchorIndex(idx);
  };

  const handleMoveSelection = (delta: -1 | 1) => {
    if (pageCount <= 1 || selectedList.length === 0) return;
    const order = Array.from({ length: pageCount }, (_, i) => i);
    const sel = new Set(selectedList);

    if (delta < 0) {
      for (let i = 1; i < pageCount; i++) {
        if (sel.has(order[i]) && !sel.has(order[i - 1])) {
          const tmp = order[i];
          order[i] = order[i - 1];
          order[i - 1] = tmp;
        }
      }
    } else {
      for (let i = pageCount - 2; i >= 0; i--) {
        if (sel.has(order[i]) && !sel.has(order[i + 1])) {
          const tmp = order[i];
          order[i] = order[i + 1];
          order[i + 1] = tmp;
        }
      }
    }

    const changed = order.some((oldIdx, newIdx) => oldIdx !== newIdx);
    if (!changed) return;

    const newSelected = new Set<number>();
    for (let newIdx = 0; newIdx < order.length; newIdx++) {
      if (sel.has(order[newIdx])) newSelected.add(newIdx);
    }
    setSelectedSet(newSelected);
    const first = Math.min(...newSelected);
    if (Number.isFinite(first)) setAnchorIndex(first);
    void runAction(() => onReorder(order));
  };

  const handleDropOnCard = (targetIdx: number) => {
    const fromIdx = dragFromIdx;
    setDragFromIdx(null);
    setDropTargetIdx(null);
    if (fromIdx === null || fromIdx === targetIdx || fromIdx < 0 || fromIdx >= pageCount) {
      return;
    }
    const order = Array.from({ length: pageCount }, (_, i) => i);
    const [moved] = order.splice(fromIdx, 1);
    order.splice(targetIdx, 0, moved);
    setSelectedSet(new Set([targetIdx]));
    setAnchorIndex(targetIdx);
    void runAction(() => onReorder(order), `Moved page ${fromIdx + 1} to position ${targetIdx + 1}.`);
  };

  const handleMergeFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (bytes.length === 0) return;
      const target = insertAfterIndex;
      await runAction(
        () => onMergePDF(bytes, target),
        `Merged "${file.name}" after page ${target}.`
      );
    } catch {
      setStatusMessage('Could not read the selected PDF file.');
    }
  };

  const handleExtractSelected = async () => {
    if (selectedList.length === 0 || isBusy) return;
    if (onExtractPages) {
      await runAction(() => onExtractPages(selectedList));
      return;
    }
    await runAction(async () => {
      const extracted = await extractPDFPages(selectedList, pdfDocument.pdfDataBase64);
      if (!extracted) {
        setStatusMessage('Failed to extract selected pages.');
        return;
      }
      const copy = new Uint8Array(extracted.byteLength);
      copy.set(extracted);
      const blob = new Blob([copy], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const safeBase = (boardName || 'document')
        .replace(/\.pdf$/i, '')
        .replace(/[^a-z0-9\-_ ]+/gi, '_')
        .trim() || 'document';
      const rangeLabel =
        selectedList.length === 1
          ? `p${selectedList[0] + 1}`
          : `p${selectedList[0] + 1}-${selectedList[selectedList.length - 1] + 1}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeBase}-${rangeLabel}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, `Extracted ${selectedList.length} ${selectedList.length === 1 ? 'page' : 'pages'}.`);
  };

  const handleConfirmDelete = () => {
    if (!canDelete) return;
    const targets = [...selectedList];
    const nextFocus = Math.min(targets[0], Math.max(0, pageCount - targets.length - 1));
    void runAction(async () => {
      await onDelete(targets);
      setSelectedSet(new Set([nextFocus]));
      setAnchorIndex(nextFocus);
    }, `Deleted ${targets.length} ${targets.length === 1 ? 'page' : 'pages'}.`);
  };

  const imgFilter =
    pdfDocument.appearance === 'smartInvert'
      ? 'invert(0.92) hue-rotate(180deg)'
      : pdfDocument.appearance === 'dim'
        ? 'brightness(0.88)'
        : undefined;

  const toolBtnStyle = (enabled: boolean, destructive = false): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 32,
    padding: '0 11px',
    borderRadius: 9,
    border: '1px solid var(--surface-border)',
    background: destructive
      ? enabled
        ? 'rgba(255, 59, 48, 0.14)'
        : 'transparent'
      : 'var(--hover)',
    color: !enabled
      ? 'var(--text-secondary)'
      : destructive
        ? 'var(--danger)'
        : 'var(--text)',
    opacity: enabled ? 1 : 0.42,
    fontSize: 12.5,
    fontWeight: 550,
    cursor: enabled ? 'pointer' : 'default',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  });

  return (
    <div
      className="modal-backdrop pdf-organizer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Organize PDF Pages"
      onClick={onClose}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="glass-surface modal-card pdf-organizer-modal"
        style={{
          maxWidth: 960,
          width: '94vw',
          height: '86vh',
          maxHeight: 760,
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
            <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 650 }}>Organize Pages</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
              {pageCount} {pageCount === 1 ? 'page' : 'pages'} · {selectedList.length} selected · Drag pages to reorder · Shift/⌘-click to multi-select
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12 }}
              onClick={() =>
                setSelectedSet(new Set(Array.from({ length: pageCount }, (_, i) => i)))
              }
            >
              Select All
            </button>
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 11px', fontSize: 12 }}
              disabled={selectedList.length === 0}
              onClick={() => {
                setSelectedSet(new Set());
                setConfirmingDelete(false);
              }}
            >
              Clear
            </button>
            <button
              type="button"
              className="primary-pill-btn"
              style={{ minHeight: 32, padding: '0 15px', fontSize: 13 }}
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </div>

        {/* Action Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            padding: '10px 18px',
            borderBottom: '1px solid var(--surface-border)',
            overflowX: 'auto',
            background: 'rgba(128, 128, 136, 0.05)',
          }}
        >
          <button
            type="button"
            style={toolBtnStyle(selectedList.length > 0 && !isBusy)}
            disabled={selectedList.length === 0 || isBusy}
            title="Rotate selected pages 90° counter-clockwise"
            onClick={() => void runAction(() => onRotate(selectedList, false))}
          >
            <RotateLeftIcon />
            <span>Rotate Left</span>
          </button>

          <button
            type="button"
            style={toolBtnStyle(selectedList.length > 0 && !isBusy)}
            disabled={selectedList.length === 0 || isBusy}
            title="Rotate selected pages 90° clockwise"
            onClick={() => void runAction(() => onRotate(selectedList, true))}
          >
            <RotateRightIcon />
            <span>Rotate Right</span>
          </button>

          <div className="toolbar-divider" />

          <button
            type="button"
            style={toolBtnStyle(canMoveLeft && !isBusy)}
            disabled={!canMoveLeft || isBusy}
            title="Move selected pages earlier"
            onClick={() => handleMoveSelection(-1)}
          >
            <Icon name="chevronLeft" size={14} />
            <span>Move Left</span>
          </button>

          <button
            type="button"
            style={toolBtnStyle(canMoveRight && !isBusy)}
            disabled={!canMoveRight || isBusy}
            title="Move selected pages later"
            onClick={() => handleMoveSelection(1)}
          >
            <span>Move Right</span>
            <Icon name="chevronRight" size={14} />
          </button>

          <div className="toolbar-divider" />

          <button
            type="button"
            style={toolBtnStyle(pageCount > 0 && !isBusy)}
            disabled={pageCount === 0 || isBusy}
            title="Insert a blank page after the selection"
            onClick={() => {
              const target = insertAfterIndex;
              void runAction(async () => {
                await onInsertBlank(target);
                setSelectedSet(new Set([target]));
                setAnchorIndex(target);
              }, `Inserted blank page at position ${target + 1}.`);
            }}
          >
            <Icon name="plus" size={14} />
            <span>Insert Blank</span>
          </button>

          <button
            type="button"
            style={toolBtnStyle(pageCount > 0 && !isBusy)}
            disabled={pageCount === 0 || isBusy}
            title="Insert pages from another PDF file"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="upload" size={14} />
            <span>Merge PDF</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf"
            style={{ display: 'none' }}
            onChange={(e) => void handleMergeFileChange(e)}
          />

          <button
            type="button"
            style={toolBtnStyle(selectedList.length > 0 && !isBusy)}
            disabled={selectedList.length === 0 || isBusy}
            title="Export selected pages as a standalone PDF"
            onClick={() => void handleExtractSelected()}
          >
            <Icon name="download" size={14} />
            <span>Extract</span>
          </button>

          <button
            type="button"
            style={toolBtnStyle(selectedList.length > 0 && !isBusy)}
            disabled={selectedList.length === 0 || isBusy}
            title="Non-destructively crop selected pages"
            onClick={() => setCropPageIdx(selectedList[0] ?? clampedCurrent)}
          >
            <CropIcon />
            <span>Crop</span>
          </button>

          <div className="toolbar-divider" />

          {confirmingDelete ? (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="danger-pill-btn"
                style={{ minHeight: 32, padding: '0 12px', fontSize: 12.5 }}
                disabled={!canDelete || isBusy}
                onClick={handleConfirmDelete}
              >
                Confirm Delete ({selectedList.length})
              </button>
              <button
                type="button"
                className="secondary-pill-btn"
                style={{ minHeight: 32, padding: '0 10px', fontSize: 12 }}
                onClick={() => setConfirmingDelete(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              style={toolBtnStyle(canDelete && !isBusy, true)}
              disabled={!canDelete || isBusy}
              title={
                selectedList.length >= pageCount
                  ? 'Keep at least 1 page'
                  : 'Delete selected pages'
              }
              onClick={() => setConfirmingDelete(true)}
            >
              <Icon name="trash" size={14} />
              <span>Delete</span>
            </button>
          )}
        </div>

        {/* Status banner */}
        {statusMessage && (
          <div
            role="status"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '7px 18px',
              background: 'rgba(0, 122, 255, 0.09)',
              borderBottom: '1px solid var(--surface-border)',
              fontSize: 12,
              color: 'var(--text)',
            }}
          >
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                padding: 2,
              }}
              aria-label="Dismiss message"
            >
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        {/* Thumbnail Grid */}
        <div
          ref={gridRef}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 18,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(144px, 1fr))',
            gap: 16,
            alignContent: 'start',
          }}
        >
          {pdfDocument.pageSizes.map((sz, idx) => {
            const isSelected = selectedSet.has(idx);
            const isCurrent = idx === clampedCurrent;
            const isBookmarked = bookmarkedPages.has(idx);
            const isDropTarget = dropTargetIdx === idx && dragFromIdx !== idx;
            const isDragging = dragFromIdx === idx;
            const aspect = sz.height > 0 ? Math.max(0.55, Math.min(1.65, sz.width / sz.height)) : 0.77;
            const thumbUrl = thumbs[idx];

            return (
              <div
                key={idx}
                data-page-index={idx}
                draggable={!isBusy}
                onDragStart={(e) => {
                  setDragFromIdx(idx);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', String(idx));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropTargetIdx !== idx) setDropTargetIdx(idx);
                }}
                onDragLeave={() => {
                  if (dropTargetIdx === idx) setDropTargetIdx(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnCard(idx);
                }}
                onDragEnd={() => {
                  setDragFromIdx(null);
                  setDropTargetIdx(null);
                }}
                onClick={(e) => handleCardClick(idx, e)}
                onDoubleClick={() => {
                  onSelectPage(idx);
                  onClose();
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 7,
                  padding: 8,
                  borderRadius: 12,
                  background: isSelected ? 'rgba(0, 122, 255, 0.11)' : 'transparent',
                  outline: isDropTarget ? '2.5px dashed #ff9500' : 'none',
                  opacity: isDragging ? 0.45 : 1,
                  cursor: 'grab',
                  transition: 'background-color 0.12s ease, opacity 0.12s ease',
                }}
              >
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    maxHeight: 176,
                    aspectRatio: String(aspect),
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: pdfDocument.appearance === 'smartInvert' ? '#141416' : '#ffffff',
                    border: isDropTarget
                      ? '2.5px solid #ff9500'
                      : isSelected
                        ? '2.5px solid var(--accent)'
                        : '1px solid var(--surface-border)',
                    boxShadow: isSelected
                      ? '0 6px 18px rgba(0, 122, 255, 0.2)'
                      : '0 2px 8px rgba(0, 0, 0, 0.1)',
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
                        pointerEvents: 'none',
                        filter: imgFilter,
                      }}
                    />
                  ) : (
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>…</span>
                  )}

                  {/* Top-left multi-select checkbox */}
                  <button
                    type="button"
                    aria-label={isSelected ? `Deselect page ${idx + 1}` : `Select page ${idx + 1}`}
                    aria-pressed={isSelected}
                    onClick={(e) => toggleSingleCheck(idx, e)}
                    style={{
                      position: 'absolute',
                      top: 6,
                      left: 6,
                      width: 22,
                      height: 22,
                      borderRadius: 9999,
                      border: isSelected ? 'none' : '1.5px solid rgba(0,0,0,0.35)',
                      background: isSelected ? 'var(--accent)' : 'rgba(255,255,255,0.88)',
                      color: '#ffffff',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                    }}
                  >
                    {isSelected && <Icon name="check" size={13} />}
                  </button>

                  {/* Top-right bookmark indicator */}
                  {isBookmarked && (
                    <span
                      title="Bookmarked page"
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 22,
                        height: 22,
                        borderRadius: 9999,
                        background: 'rgba(0, 0, 0, 0.58)',
                        color: '#ff9f0a',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <BookmarkBadgeIcon />
                    </span>
                  )}

                  {/* Bottom-left current page pill */}
                  {isCurrent && (
                    <span
                      style={{
                        position: 'absolute',
                        bottom: 6,
                        left: 6,
                        padding: '2px 7px',
                        borderRadius: 9999,
                        background: 'var(--accent)',
                        color: '#ffffff',
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      Current
                    </span>
                  )}
                </div>

                {/* Page label + dimensions */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 4,
                    fontSize: 12,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <span
                    style={{
                      fontWeight: isSelected ? 650 : 500,
                      color: isSelected ? 'var(--accent)' : 'var(--text)',
                    }}
                  >
                    Page {idx + 1}
                  </span>
                  <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                    · {Math.round(sz.width)}×{Math.round(sz.height)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '10px 18px',
            borderTop: '1px solid var(--surface-border)',
            fontSize: 12,
            color: 'var(--text-secondary)',
          }}
        >
          {selectedList.length === 1 ? (
            <button
              type="button"
              className="secondary-pill-btn"
              style={{ minHeight: 30, padding: '0 12px', fontSize: 12 }}
              onClick={() => {
                onSelectPage(selectedList[0]);
                onClose();
              }}
            >
              Jump to Page {selectedList[0] + 1}
            </button>
          ) : (
            <span>Double-click any page thumbnail to jump directly to it.</span>
          )}
          <span>{isBusy ? 'Updating PDF…' : 'All edits are undoable (⌘Z)'}</span>
        </div>
      </div>

      {/* Embedded interactive crop modal */}
      {cropPageIdx !== null && (
        <PDFCropOverlay
          pdfDocument={pdfDocument}
          pageIndex={cropPageIdx}
          selectedPages={selectedList}
          onApply={async (targets, cropRect) => {
            await runAction(
              () => onCropPages(targets, cropRect),
              `Cropped ${targets.length} ${targets.length === 1 ? 'page' : 'pages'}.`
            );
          }}
          onClose={() => setCropPageIdx(null)}
        />
      )}
    </div>
  );
};
