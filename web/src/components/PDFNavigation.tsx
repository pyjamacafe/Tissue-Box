import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  computePDFAnnotatedPages,
  type PDFPageAnnotationSummary,
} from '../engine/pdfLayout';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import type { PDFJumpLocation, PDFOutlineItem, PDFReturnPillState } from '../types/model';
import { Icon } from './Icons';

// MARK: - Shared Helpers

export function parsePDFPageQuery(
  raw: string,
  currentPageIndex: number,
  pageCount: number
): number | null {
  if (pageCount <= 0) return null;
  const s = raw.trim();
  if (!s) return null;
  if (/^\+\d+$/.test(s)) {
    const delta = Number(s.slice(1));
    return Math.min(Math.max(currentPageIndex + delta, 0), pageCount - 1);
  }
  if (/^-\d+$/.test(s)) {
    const delta = Number(s.slice(1));
    return Math.min(Math.max(currentPageIndex - delta, 0), pageCount - 1);
  }
  if (/^\d+$/.test(s)) {
    const oneBased = Number(s);
    return Math.min(Math.max(oneBased - 1, 0), pageCount - 1);
  }
  return null;
}

export function findActiveOutlineId(
  items: PDFOutlineItem[],
  currentPage: number
): string | null {
  let bestId: string | null = null;
  let bestPage = -1;
  const visit = (list: PDFOutlineItem[]) => {
    for (const item of list) {
      if (item.pageIndex !== null && item.pageIndex <= currentPage && item.pageIndex >= bestPage) {
        bestPage = item.pageIndex;
        bestId = item.id;
      }
      if (item.children.length > 0) visit(item.children);
    }
  };
  visit(items);
  return bestId;
}

export function findOutlineTitleForPage(
  items: PDFOutlineItem[],
  pageIndex: number
): string | null {
  let bestTitle: string | null = null;
  let bestPage = -1;
  const visit = (list: PDFOutlineItem[]) => {
    for (const item of list) {
      if (item.pageIndex !== null && item.pageIndex <= pageIndex && item.pageIndex >= bestPage) {
        bestPage = item.pageIndex;
        bestTitle = item.title;
      }
      if (item.children.length > 0) visit(item.children);
    }
  };
  visit(items);
  return bestTitle;
}

function formatAnnotationSummary(summary: PDFPageAnnotationSummary): string {
  const parts: string[] = [];
  if (summary.drawingCount > 0) {
    parts.push(`${summary.drawingCount} ${summary.drawingCount === 1 ? 'drawing' : 'drawings'}`);
  }
  if (summary.markupCount > 0) {
    parts.push(`${summary.markupCount} ${summary.markupCount === 1 ? 'markup' : 'markups'}`);
  }
  if (summary.noteCount > 0) {
    parts.push(`${summary.noteCount} ${summary.noteCount === 1 ? 'note' : 'notes'}`);
  }
  if (summary.redactionCount > 0) {
    parts.push(`${summary.redactionCount} ${summary.redactionCount === 1 ? 'redaction' : 'redactions'}`);
  }
  return parts.join(' · ');
}

interface PDFHistoryStackButtonProps {
  direction: 'back' | 'forward';
  stack: PDFJumpLocation[];
  outline?: PDFOutlineItem[];
  preferAbove?: boolean;
  className: string;
  disabled: boolean;
  ariaLabel: string;
  title?: string;
  dataTooltip?: string;
  dataShortcut?: string;
  onStep: () => void;
  onJumpToStackIndex: (stackIndex: number) => void;
  children: React.ReactNode;
}

const PDFHistoryStackButton: React.FC<PDFHistoryStackButtonProps> = ({
  direction,
  stack,
  outline = [],
  preferAbove = false,
  className,
  disabled,
  ariaLabel,
  title,
  dataTooltip,
  dataShortcut,
  onStep,
  onJumpToStackIndex,
  children,
}) => {
  const [menuPos, setMenuPos] = useState<{ left: number; top?: number; bottom?: number } | null>(
    null
  );
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);

  const openMenu = () => {
    if (disabled || stack.length === 0) return;
    const rect = btnRef.current?.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const menuW = 244;
    const left = Math.max(8, Math.min((rect?.left ?? 16), vw - menuW - 8));
    if (preferAbove && rect) {
      setMenuPos({ left, bottom: Math.max(8, vh - rect.top + 8) });
    } else if (rect) {
      const spaceBelow = vh - rect.bottom;
      if (spaceBelow < 180 && rect.top > spaceBelow) {
        setMenuPos({ left, bottom: Math.max(8, vh - rect.top + 8) });
      } else {
        setMenuPos({ left, top: rect.bottom + 6 });
      }
    } else {
      setMenuPos({ left, top: 48 });
    }
  };

  useEffect(() => {
    if (!menuPos) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        menuRef.current?.contains(target) ||
        btnRef.current?.contains(target)
      ) {
        return;
      }
      setMenuPos(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuPos(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuPos]);

  useEffect(() => {
    return () => {
      if (pressTimerRef.current !== null) {
        window.clearTimeout(pressTimerRef.current);
      }
    };
  }, []);

  const clearPressTimer = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const orderedEntries = useMemo(() => {
    const out: Array<{ stackIndex: number; location: PDFJumpLocation; step: number }> = [];
    for (let i = stack.length - 1, step = 1; i >= 0; i--, step++) {
      out.push({ stackIndex: i, location: stack[i], step });
    }
    return out;
  }, [stack]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={className}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={Boolean(menuPos)}
        title={title}
        data-tooltip={menuPos ? undefined : dataTooltip}
        data-shortcut={menuPos ? undefined : dataShortcut}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          longPressFiredRef.current = false;
          clearPressTimer();
          pressTimerRef.current = window.setTimeout(() => {
            pressTimerRef.current = null;
            longPressFiredRef.current = true;
            openMenu();
          }, 360);
        }}
        onPointerUp={clearPressTimer}
        onPointerLeave={clearPressTimer}
        onPointerCancel={clearPressTimer}
        onClick={(e) => {
          e.stopPropagation();
          if (longPressFiredRef.current) {
            longPressFiredRef.current = false;
            return;
          }
          setMenuPos(null);
          onStep();
        }}
        onContextMenu={(e) => {
          if (disabled || stack.length === 0) return;
          e.preventDefault();
          e.stopPropagation();
          clearPressTimer();
          openMenu();
        }}
      >
        {children}
      </button>

      {menuPos && orderedEntries.length > 0 && (
        <div
          ref={menuRef}
          className="glass-surface pdf-history-stack-menu"
          role="menu"
          aria-label={direction === 'back' ? 'Back Jump History' : 'Forward Jump History'}
          style={{ left: menuPos.left, top: menuPos.top, bottom: menuPos.bottom }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="pdf-history-stack-header">
            <Icon name={direction === 'back' ? 'returnBack' : 'returnForward'} size={12} />
            <span>{direction === 'back' ? 'Back History' : 'Forward History'}</span>
            <span className="pdf-history-stack-badge">{stack.length}</span>
          </div>
          <div className="pdf-history-stack-list">
            {orderedEntries.map((entry) => {
              const section = findOutlineTitleForPage(outline, entry.location.pageIndex);
              return (
                <button
                  key={`${entry.stackIndex}-${entry.location.pageIndex}`}
                  type="button"
                  role="menuitem"
                  className="pdf-history-stack-item"
                  onClick={() => {
                    setMenuPos(null);
                    onJumpToStackIndex(entry.stackIndex);
                  }}
                >
                  <span className="pdf-history-stack-page">p. {entry.location.pageIndex + 1}</span>
                  {section && (
                    <span className="pdf-history-stack-section" title={section}>
                      {section}
                    </span>
                  )}
                  <span className="pdf-history-stack-step">
                    {direction === 'back' ? `-${entry.step}` : `+${entry.step}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
};

export function flattenOutlineWithPages(items: PDFOutlineItem[]): PDFOutlineItem[] {
  const out: PDFOutlineItem[] = [];
  const walk = (list: PDFOutlineItem[]) => {
    for (const item of list) {
      if (item.pageIndex !== null) out.push(item);
      if (item.children.length > 0) walk(item.children);
    }
  };
  walk(items);
  return out;
}

// MARK: - Hook to Load PDF Outline from Shared Tile Cache

export function usePDFOutline(pdfKey: string | null): {
  outline: PDFOutlineItem[];
  loading: boolean;
} {
  const [outline, setOutline] = useState<PDFOutlineItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!pdfKey) {
      setOutline([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const cache = acquireSharedPDFTileCache(pdfKey);
    setLoading(true);

    void cache.getOutline().then((items) => {
      if (!cancelled) {
        setOutline(items);
        setLoading(false);
      }
    });

    return () => {
      cancelled = true;
      releaseSharedPDFTileCache(pdfKey);
    };
  }, [pdfKey]);

  return { outline, loading };
}

// MARK: - macOS Preview–Style Docked PDF Sidebar (Thumbnails + ToC + Highlights + Bookmarks + Search)

interface PDFSidebarProps {
  outline: PDFOutlineItem[];
  outlineLoading: boolean;
  searchQuery?: string;
  onClose: () => void;
  onOpenFind?: () => void;
}

type SidebarTab = 'pages' | 'contents' | 'annotations' | 'bookmarks' | 'search';

const SIDEBAR_TAB_LABELS: Record<SidebarTab, string> = {
  pages: 'Thumbnails',
  contents: 'Table of Contents',
  annotations: 'Annotations',
  bookmarks: 'Bookmarks',
  search: 'Search Results',
};

interface FlattenedRow {
  id: string;
  item: PDFOutlineItem;
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
}

export const PDFSidebar: React.FC<PDFSidebarProps> = ({
  outline,
  outlineLoading,
  searchQuery: externalSearchQuery = '',
  onClose,
  onOpenFind,
}) => {
  const state = useDrawingState();
  const pdfDoc = state.pdfDocument;
  const pageCount = pdfDoc?.pageSizes.length ?? 0;
  const activePage = state.currentPDFPageIndex;
  const pdfKey = pdfDoc?.pdfDataBase64 ?? null;

  // Default to Thumbnails ('pages') like macOS Preview
  const [tab, setTab] = useState<SidebarTab>('pages');
  const [showAnnotatedOnly, setShowAnnotatedOnly] = useState(false);
  const [tocFilterQuery, setTocFilterQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null);
  const [editingBookmarkTitle, setEditingBookmarkTitle] = useState('');

  const thumbListRef = useRef<HTMLOListElement>(null);
  const cacheRef = useRef<PDFPageTileCache | null>(null);
  const prevExternalSearchRef = useRef('');
  const prevTabBeforeSearchRef = useRef<SidebarTab>('pages');

  // Auto-expand top-level outline nodes once loaded (never overriding the default Thumbnails tab)
  useEffect(() => {
    if (outlineLoading || outline.length === 0) return;
    setExpandedIds((prev) => {
      if (prev.size > 0) return prev;
      const next = new Set<string>();
      for (const item of outline.slice(0, 6)) {
        if (item.children.length > 0) next.add(item.id);
      }
      return next;
    });
  }, [outline, outlineLoading]);

  // Reset sidebar view to Thumbnails when PDF changes
  useEffect(() => {
    setTab('pages');
    setShowAnnotatedOnly(false);
    prevTabBeforeSearchRef.current = 'pages';
    setExpandedIds(new Set());
    setTocFilterQuery('');
  }, [pdfKey]);

  // Auto-switch to Search Results when searching; restore prior tab when search clears
  const trimmedExternalSearch = externalSearchQuery.trim();
  useEffect(() => {
    const prev = prevExternalSearchRef.current;
    prevExternalSearchRef.current = trimmedExternalSearch;
    if (trimmedExternalSearch.length > 0 && trimmedExternalSearch !== prev) {
      setTab((cur) => {
        if (cur !== 'search') prevTabBeforeSearchRef.current = cur;
        return 'search';
      });
    } else if (trimmedExternalSearch.length === 0 && prev.length > 0) {
      setTab((cur) => (cur === 'search' ? prevTabBeforeSearchRef.current : cur));
    }
  }, [trimmedExternalSearch]);

  // Shared thumbnail cache for Thumbnails tab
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

  // Lazy thumbnail rendering via IntersectionObserver when Thumbnails tab is visible
  // (decoupled from activePage so fast scrolling never tears down/rebuilds the observer)
  useEffect(() => {
    if (tab !== 'pages') return;
    const root = thumbListRef.current;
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

    const immediateEnd = Math.min(pageCount, 8);
    for (let i = 0; i < immediateEnd; i++) requestPageThumb(i);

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
      { root, rootMargin: '240px 0px' }
    );

    const items = root.querySelectorAll<HTMLElement>('[data-page-index]');
    items.forEach((el) => observer.observe(el));

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [tab, pdfKey, pageCount]);

  // Eagerly render thumbnail for the active page & its immediate neighbors during jumps/fast scroll
  useEffect(() => {
    if (tab !== 'pages') return;
    const cache = cacheRef.current;
    if (!cache || pageCount === 0) return;
    let cancelled = false;
    const start = Math.max(0, activePage - 2);
    const end = Math.min(pageCount - 1, activePage + 2);
    for (let idx = start; idx <= end; idx++) {
      cache.requestThumbnail(idx, (url) => {
        if (!cancelled) {
          setThumbs((prev) => (prev[idx] === url ? prev : { ...prev, [idx]: url }));
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [tab, pdfKey, pageCount, activePage]);

  // Keep active page thumbnail synced and centered during fast scroll without smooth-scroll stalling
  useEffect(() => {
    if (tab !== 'pages') return;
    const root = thumbListRef.current;
    if (!root) return;

    const scrollToActive = (behavior: ScrollBehavior, forceCenter: boolean) => {
      const activeEl = root.querySelector<HTMLElement>(`[data-page-index="${activePage}"]`);
      if (!activeEl) return;
      const rootRect = root.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      if (rootRect.height > 0 && elRect.height > 0) {
        const margin = Math.min(28, rootRect.height * 0.14);
        const isComfortablyVisible =
          elRect.top >= rootRect.top + margin && elRect.bottom <= rootRect.bottom - margin;
        if (!isComfortablyVisible || forceCenter) {
          const elTopInScroll = elRect.top - rootRect.top + root.scrollTop;
          const maxScrollTop = Math.max(0, root.scrollHeight - root.clientHeight);
          const targetTop = Math.max(
            0,
            Math.min(elTopInScroll - (rootRect.height - elRect.height) / 2, maxScrollTop)
          );
          if (Math.abs(root.scrollTop - targetTop) > 1) {
            if (typeof root.scrollTo === 'function') {
              root.scrollTo({ top: targetTop, behavior });
            } else {
              root.scrollTop = targetTop;
            }
          }
        }
      } else if (typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ behavior, block: 'center' });
      }
    };

    // Instant sync while actively scrolling so rapid updates never fall behind
    scrollToActive('auto', false);

    // Smoothly center once fast scrolling settles (also covers async thumbnail image layout shifts)
    const settleTimer = window.setTimeout(() => {
      scrollToActive('smooth', true);
    }, 110);

    return () => {
      window.clearTimeout(settleTimer);
    };
  }, [tab, activePage]);

  const bookmarkedPages = useMemo(() => {
    const set = new Set<number>();
    for (const bm of pdfDoc?.bookmarks ?? []) {
      set.add(bm.pageIndex);
    }
    return set;
  }, [pdfDoc?.bookmarks]);

  const annotatedPages = useMemo(() => {
    if (!pdfDoc) return [];
    return computePDFAnnotatedPages(pdfDoc, {
      strokes: state.strokes,
      fills: state.fills,
      shapes: state.shapes,
      textLabels: state.textLabels,
      placedImages: state.placedImages,
    });
  }, [pdfDoc, state.strokes, state.fills, state.shapes, state.textLabels, state.placedImages]);

  const annotatedByPage = useMemo(() => {
    const map = new Map<number, PDFPageAnnotationSummary>();
    for (const entry of annotatedPages) {
      map.set(entry.pageIndex, entry);
    }
    return map;
  }, [annotatedPages]);

  const activeOutlineId = useMemo(
    () => findActiveOutlineId(outline, activePage),
    [outline, activePage]
  );

  const visibleRows = useMemo<FlattenedRow[]>(() => {
    const q = tocFilterQuery.trim().toLowerCase();
    const out: FlattenedRow[] = [];
    if (!q) {
      const appendTree = (items: PDFOutlineItem[], depth: number) => {
        for (const item of items) {
          const hasKids = item.children.length > 0;
          const isExp = expandedIds.has(item.id);
          out.push({ id: item.id, item, depth, hasChildren: hasKids, isExpanded: isExp });
          if (hasKids && isExp) appendTree(item.children, depth + 1);
        }
      };
      appendTree(outline, 0);
    } else {
      const appendFiltered = (items: PDFOutlineItem[], depth: number) => {
        for (const item of items) {
          if (item.title.toLowerCase().includes(q)) {
            out.push({
              id: item.id,
              item,
              depth: Math.min(depth, 2),
              hasChildren: false,
              isExpanded: false,
            });
          }
          if (item.children.length > 0) appendFiltered(item.children, depth + 1);
        }
      };
      appendFiltered(outline, 0);
    }
    return out;
  }, [outline, tocFilterQuery, expandedIds]);

  if (!pdfDoc) return null;

  const canGoBack = state.pdfBackStack.length > 0;
  const canGoForward = state.pdfForwardStack.length > 0;
  const backTargetPage = canGoBack
    ? state.pdfBackStack[state.pdfBackStack.length - 1].pageIndex
    : null;
  const forwardTargetPage = canGoForward
    ? state.pdfForwardStack[state.pdfForwardStack.length - 1].pageIndex
    : null;
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';
  const bookmarkCount = pdfDoc.bookmarks?.length ?? 0;
  const searchCount = state.pdfSearchMatches.length;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const appearanceClass =
    pdfDoc.appearance === 'smartInvert'
      ? 'pdf-thumb-smart-invert'
      : pdfDoc.appearance === 'dim'
        ? 'pdf-thumb-dim'
        : '';

  return (
    <>
      <div
        className="pdf-sidebar-mobile-backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className="pdf-sidebar"
        aria-label="PDF Sidebar"
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="pdf-sidebar-header">
          <div className="pdf-sidebar-top-row">
            <div className="pdf-history-group">
              <PDFHistoryStackButton
                direction="back"
                stack={state.pdfBackStack}
                outline={outline}
                className="mini-icon-btn"
                disabled={!canGoBack}
                ariaLabel={
                  backTargetPage !== null
                    ? `Back to p. ${backTargetPage + 1} (hold for history)`
                    : 'Back to previous jump'
                }
                dataTooltip={
                  backTargetPage !== null
                    ? `Back to p. ${backTargetPage + 1} · Hold for history`
                    : 'Back to Previous Jump'
                }
                dataShortcut={`${modKey}[`}
                onStep={() => drawingStore.goBackPDFHistory()}
                onJumpToStackIndex={(idx) => drawingStore.jumpBackPDFHistory(idx)}
              >
                <Icon name="chevronLeft" size={14} />
              </PDFHistoryStackButton>
              <PDFHistoryStackButton
                direction="forward"
                stack={state.pdfForwardStack}
                outline={outline}
                className="mini-icon-btn"
                disabled={!canGoForward}
                ariaLabel={
                  forwardTargetPage !== null
                    ? `Forward to p. ${forwardTargetPage + 1} (hold for history)`
                    : 'Forward jump'
                }
                dataTooltip={
                  forwardTargetPage !== null
                    ? `Forward to p. ${forwardTargetPage + 1} · Hold for history`
                    : 'Forward Jump'
                }
                dataShortcut={`${modKey}]`}
                onStep={() => drawingStore.goForwardPDFHistory()}
                onJumpToStackIndex={(idx) => drawingStore.jumpForwardPDFHistory(idx)}
              >
                <Icon name="chevronRight" size={14} />
              </PDFHistoryStackButton>
            </div>

            <span className="pdf-sidebar-title">{SIDEBAR_TAB_LABELS[tab]}</span>

            <div className="pdf-sidebar-right-actions">
              <button
                type="button"
                className="mini-icon-btn"
                aria-label="Close sidebar"
                data-tooltip="Hide Sidebar"
                data-shortcut="⌘\"
                onClick={onClose}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          </div>

          <div className="pdf-sidebar-tabs pdf-sidebar-tabs-5" role="tablist" aria-label="Sidebar View">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'pages'}
              className={`pdf-sidebar-tab ${tab === 'pages' ? 'active' : ''}`}
              data-tooltip="Thumbnails"
              aria-label="Thumbnails"
              onClick={() => setTab('pages')}
            >
              <Icon name="thumbnails" size={14} />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'contents'}
              className={`pdf-sidebar-tab ${tab === 'contents' ? 'active' : ''}`}
              data-tooltip="Table of Contents"
              aria-label="Table of Contents"
              onClick={() => setTab('contents')}
            >
              <Icon name="list" size={14} />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'annotations'}
              className={`pdf-sidebar-tab ${tab === 'annotations' ? 'active' : ''}`}
              data-tooltip={
                annotatedPages.length > 0
                  ? `Annotations (${annotatedPages.length} annotated ${annotatedPages.length === 1 ? 'page' : 'pages'})`
                  : 'Annotations'
              }
              aria-label="Annotations"
              onClick={() => setTab('annotations')}
            >
              <Icon name="sharpie" size={14} />
              {annotatedPages.length > 0 && (
                <span className="pdf-sidebar-tab-dot is-annotated" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'bookmarks'}
              className={`pdf-sidebar-tab ${tab === 'bookmarks' ? 'active' : ''}`}
              data-tooltip={`Bookmarks (${bookmarkCount})`}
              aria-label="Bookmarks"
              onClick={() => setTab('bookmarks')}
            >
              <Icon name={bookmarkCount > 0 ? 'bookmarkFilled' : 'bookmark'} size={14} />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'search'}
              className={`pdf-sidebar-tab ${tab === 'search' ? 'active' : ''}`}
              data-tooltip={`Search Results (${searchCount})`}
              aria-label="Search Results"
              onClick={() => setTab('search')}
            >
              <Icon name="search" size={14} />
              {searchCount > 0 && <span className="pdf-sidebar-tab-dot" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {tab === 'pages' ? (
          <div className="pdf-sidebar-body">
            {annotatedPages.length > 0 && (
              <div className="pdf-sidebar-thumb-filter" role="tablist" aria-label="Filter pages">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!showAnnotatedOnly}
                  className={`pdf-sidebar-thumb-filter-btn ${!showAnnotatedOnly ? 'active' : ''}`}
                  onClick={() => setShowAnnotatedOnly(false)}
                >
                  All ({pageCount})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={showAnnotatedOnly}
                  className={`pdf-sidebar-thumb-filter-btn is-annotated ${showAnnotatedOnly ? 'active' : ''}`}
                  onClick={() => setShowAnnotatedOnly(true)}
                >
                  <Icon name="scribble" size={11} />
                  <span>Annotated ({annotatedPages.length})</span>
                </button>
              </div>
            )}
            <ol ref={thumbListRef} className="pdf-sidebar-thumb-list" aria-label="PDF page thumbnails">
              {(showAnnotatedOnly && annotatedPages.length > 0
                ? annotatedPages.map((p) => p.pageIndex)
                : pdfDoc.pageSizes.map((_, i) => i)
              ).map((idx) => {
                const sz = pdfDoc.pageSizes[idx];
                const isActive = idx === activePage;
                const isBookmarked = bookmarkedPages.has(idx);
                const annotationSummary = annotatedByPage.get(idx);
                const aspect = sz.height > 0 ? Math.max(0.5, Math.min(1.6, sz.width / sz.height)) : 0.77;
                const thumbUrl = thumbs[idx];
                return (
                  <li key={idx} data-page-index={idx} className="pdf-sidebar-thumb-item">
                    <button
                      type="button"
                      className={`pdf-sidebar-thumb-card ${isActive ? 'active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => drawingStore.goToPDFPage(idx, undefined, true)}
                    >
                      <div
                        className={`pdf-sidebar-thumb-frame ${appearanceClass}`}
                        style={{ aspectRatio: `${aspect}` }}
                      >
                        {thumbUrl ? (
                          <img src={thumbUrl} alt={`Page ${idx + 1}`} />
                        ) : (
                          <span className="page-thumb-placeholder">{idx + 1}</span>
                        )}
                        {annotationSummary && (
                          <span
                            className="pdf-sidebar-thumb-annotated"
                            title={`Page ${idx + 1}: ${formatAnnotationSummary(annotationSummary)}`}
                            aria-label={`${annotationSummary.totalCount} annotations`}
                          >
                            <Icon name="scribble" size={10} />
                            {annotationSummary.totalCount > 1 && (
                              <span>{annotationSummary.totalCount}</span>
                            )}
                          </span>
                        )}
                        {isBookmarked && (
                          <span
                            className="pdf-sidebar-thumb-bookmark"
                            title="Bookmarked page"
                            aria-label="Bookmarked"
                          >
                            <Icon name="bookmarkFilled" size={11} />
                          </span>
                        )}
                      </div>
                      <span className="pdf-sidebar-thumb-num">{idx + 1}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        ) : tab === 'contents' ? (
          <div className="pdf-sidebar-body">
            {outlineLoading ? (
              <div className="pdf-sidebar-empty">
                <span>Loading table of contents…</span>
              </div>
            ) : outline.length === 0 ? (
              <div className="pdf-sidebar-empty">
                <Icon name="list" size={26} />
                <strong>No Table of Contents</strong>
                <p>This PDF doesn&apos;t include embedded outline bookmarks.</p>
                <div className="pdf-sidebar-empty-actions">
                  <button
                    type="button"
                    className="pdf-sidebar-pill-btn primary"
                    onClick={() => setTab('pages')}
                  >
                    View Thumbnails
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="pdf-sidebar-search">
                  <Icon name="search" size={13} />
                  <input
                    type="text"
                    value={tocFilterQuery}
                    onChange={(e) => setTocFilterQuery(e.target.value)}
                    placeholder="Filter contents…"
                    aria-label="Filter table of contents"
                  />
                  {tocFilterQuery && (
                    <button
                      type="button"
                      className="pdf-search-clear"
                      aria-label="Clear filter"
                      onClick={() => setTocFilterQuery('')}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </div>

                {visibleRows.length === 0 ? (
                  <div className="pdf-sidebar-empty">
                    <span>No matching sections</span>
                  </div>
                ) : (
                  <ul className="pdf-toc-list" role="tree" aria-label="Table of Contents">
                    {visibleRows.map((row) => {
                      const isActive = row.id === activeOutlineId;
                      const indentPx = Math.min(row.depth, 5) * 14;
                      return (
                        <li
                          key={row.id}
                          role="treeitem"
                          aria-expanded={row.hasChildren ? row.isExpanded : undefined}
                          className={`pdf-toc-row ${isActive ? 'active' : ''}`}
                          style={{ paddingLeft: `${indentPx + 4}px` }}
                        >
                          {row.hasChildren ? (
                            <button
                              type="button"
                              className="pdf-toc-chevron"
                              aria-label={row.isExpanded ? 'Collapse section' : 'Expand section'}
                              onClick={() => toggleExpand(row.id)}
                            >
                              <Icon name={row.isExpanded ? 'chevronDown' : 'chevronRight'} size={12} />
                            </button>
                          ) : (
                            <span className="pdf-toc-chevron-spacer" />
                          )}
                          <button
                            type="button"
                            className="pdf-toc-item-btn"
                            onClick={() => {
                              if (row.item.pageIndex !== null) {
                                drawingStore.goToPDFPage(row.item.pageIndex, undefined, true);
                              } else if (row.hasChildren) {
                                toggleExpand(row.id);
                              }
                            }}
                          >
                            <span className="pdf-toc-title">{row.item.title}</span>
                            {row.item.pageIndex !== null && (
                              <span className="pdf-toc-page">{row.item.pageIndex + 1}</span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </div>
        ) : tab === 'bookmarks' ? (
          <div className="pdf-sidebar-body">
            <div className="pdf-sidebar-subtoolbar">
              <button
                type="button"
                className="pdf-sidebar-pill-btn primary"
                style={{ width: '100%' }}
                onClick={() => drawingStore.toggleBookmarkCurrentPDFPage()}
              >
                {(pdfDoc.bookmarks ?? []).some((b) => b.pageIndex === activePage)
                  ? `Remove Bookmark (Page ${activePage + 1})`
                  : `+ Bookmark Page ${activePage + 1}`}
              </button>
            </div>
            {(pdfDoc.bookmarks ?? []).length === 0 ? (
              <div className="pdf-sidebar-empty">
                <strong>No Bookmarks Yet</strong>
                <p>Press ⌘D or click above to bookmark pages for quick return.</p>
              </div>
            ) : (
              <ul className="pdf-sidebar-item-list" aria-label="PDF Bookmarks">
                {[...(pdfDoc.bookmarks ?? [])]
                  .sort((a, b) => a.pageIndex - b.pageIndex)
                  .map((bm) => (
                    <li
                      key={bm.id}
                      className={`pdf-sidebar-item-row ${bm.pageIndex === activePage ? 'active' : ''}`}
                    >
                      {editingBookmarkId === bm.id ? (
                        <form
                          className="pdf-bookmark-edit-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            drawingStore.renamePDFBookmark(bm.id, editingBookmarkTitle);
                            setEditingBookmarkId(null);
                          }}
                        >
                          <input
                            type="text"
                            value={editingBookmarkTitle}
                            autoFocus
                            onChange={(e) => setEditingBookmarkTitle(e.target.value)}
                            onBlur={() => {
                              drawingStore.renamePDFBookmark(bm.id, editingBookmarkTitle);
                              setEditingBookmarkId(null);
                            }}
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          className="pdf-sidebar-item-main"
                          onClick={() => drawingStore.goToPDFPage(bm.pageIndex, undefined, true)}
                          onDoubleClick={() => {
                            setEditingBookmarkId(bm.id);
                            setEditingBookmarkTitle(bm.title);
                          }}
                        >
                          <span className="pdf-sidebar-item-title">{bm.title}</span>
                          <span className="pdf-sidebar-item-meta">p. {bm.pageIndex + 1}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="mini-icon-btn"
                        aria-label="Rename bookmark"
                        onClick={() => {
                          setEditingBookmarkId(bm.id);
                          setEditingBookmarkTitle(bm.title);
                        }}
                      >
                        <Icon name="rename" size={12} />
                      </button>
                      <button
                        type="button"
                        className="mini-icon-btn"
                        aria-label="Delete bookmark"
                        onClick={() => drawingStore.deletePDFBookmark(bm.id)}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        ) : tab === 'annotations' ? (
          <div className="pdf-sidebar-body">
            {(() => {
              const markups = pdfDoc.textMarkups ?? [];
              const notes = pdfDoc.stickyNotes ?? [];
              const redactions = pdfDoc.redactions ?? [];
              const detailedTotal = markups.length + notes.length + redactions.length;
              if (detailedTotal === 0 && annotatedPages.length === 0) {
                return (
                  <div className="pdf-sidebar-empty">
                    <strong>No Annotations Yet</strong>
                    <p>Draw, highlight, or add notes on any PDF page — annotated pages will be tracked here for quick return.</p>
                  </div>
                );
              }
              return (
                <div className="pdf-sidebar-annotations-stack">
                  {annotatedPages.length > 0 && (
                    <div className="pdf-sidebar-annotated-section">
                      <div className="pdf-sidebar-section-heading">
                        <Icon name="scribble" size={11} />
                        <span>Annotated Pages</span>
                        <span className="pdf-sidebar-section-count">{annotatedPages.length}</span>
                      </div>
                      <ul className="pdf-sidebar-item-list" aria-label="Annotated PDF Pages">
                        {annotatedPages.map((summary) => {
                          const isCurrent = summary.pageIndex === activePage;
                          return (
                            <li
                              key={`ap-${summary.pageIndex}`}
                              className={`pdf-sidebar-item-row ${isCurrent ? 'active' : ''}`}
                            >
                              <button
                                type="button"
                                className="pdf-sidebar-item-main"
                                onClick={() =>
                                  drawingStore.goToPDFPage(summary.pageIndex, undefined, true)
                                }
                              >
                                <span className="pdf-sidebar-annotated-page-num">
                                  Page {summary.pageIndex + 1}
                                </span>
                                <span
                                  className="pdf-sidebar-item-title pdf-sidebar-annotated-summary"
                                  title={formatAnnotationSummary(summary)}
                                >
                                  {formatAnnotationSummary(summary)}
                                </span>
                                <span className="pdf-sidebar-item-meta">{summary.totalCount}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {detailedTotal > 0 && (
                    <ul className="pdf-sidebar-item-list" aria-label="PDF Annotations">
                      {markups.map((m) => (
                        <li key={m.id} className="pdf-sidebar-item-row">
                          <button
                            type="button"
                            className="pdf-sidebar-item-main"
                            onClick={() => drawingStore.goToPDFPage(m.pageIndex, undefined, true)}
                          >
                            <span
                              className="pdf-sidebar-color-dot"
                              style={{
                                backgroundColor: `rgba(${Math.round(m.color.r * 255)}, ${Math.round(m.color.g * 255)}, ${Math.round(m.color.b * 255)}, 0.9)`,
                              }}
                            />
                            <span className="pdf-sidebar-item-title">
                              {m.quotedText?.trim() || `${m.kind[0].toUpperCase()}${m.kind.slice(1)}`}
                            </span>
                            <span className="pdf-sidebar-item-meta">p. {m.pageIndex + 1}</span>
                          </button>
                          <button
                            type="button"
                            className="mini-icon-btn"
                            aria-label="Delete markup"
                            onClick={() => drawingStore.deletePDFTextMarkup(m.id)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </li>
                      ))}
                      {notes.map((n) => (
                        <li key={n.id} className="pdf-sidebar-item-row">
                          <button
                            type="button"
                            className="pdf-sidebar-item-main"
                            onClick={() => {
                              drawingStore.goToPDFPage(n.pageIndex, undefined, true);
                              drawingStore.setActivePDFStickyNoteId(n.id);
                            }}
                          >
                            <span className="pdf-sidebar-color-dot" style={{ backgroundColor: '#f5c542' }} />
                            <span className="pdf-sidebar-item-title">
                              {n.text.trim() || (n.style === 'callout' ? 'Callout Note' : 'Sticky Note')}
                            </span>
                            <span className="pdf-sidebar-item-meta">p. {n.pageIndex + 1}</span>
                          </button>
                          <button
                            type="button"
                            className="mini-icon-btn"
                            aria-label="Delete sticky note"
                            onClick={() => drawingStore.deletePDFStickyNote(n.id)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </li>
                      ))}
                      {redactions.map((r) => (
                        <li key={r.id} className="pdf-sidebar-item-row">
                          <button
                            type="button"
                            className="pdf-sidebar-item-main"
                            onClick={() => drawingStore.goToPDFPage(r.pageIndex, undefined, true)}
                          >
                            <span className="pdf-sidebar-color-dot" style={{ backgroundColor: '#111111' }} />
                            <span className="pdf-sidebar-item-title">{r.label || 'Redacted Area'}</span>
                            <span className="pdf-sidebar-item-meta">p. {r.pageIndex + 1}</span>
                          </button>
                          <button
                            type="button"
                            className="mini-icon-btn"
                            aria-label="Remove redaction"
                            onClick={() => drawingStore.deletePDFRedaction(r.id)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })()}
          </div>
        ) : (
          <div className="pdf-sidebar-body">
            {onOpenFind && (
              <div className="pdf-sidebar-subtoolbar">
                <button
                  type="button"
                  className="pdf-sidebar-pill-btn primary"
                  style={{ width: '100%' }}
                  onClick={onOpenFind}
                >
                  Find in Document (⌘F)
                </button>
              </div>
            )}
            {state.pdfSearchMatches.length === 0 ? (
              <div className="pdf-sidebar-empty">
                <Icon name="search" size={24} />
                <strong>No Search Results</strong>
                <p>Press ⌘F to search text across every page of this PDF.</p>
              </div>
            ) : (
              <ul className="pdf-sidebar-item-list" aria-label="PDF Search Results">
                {state.pdfSearchMatches.map((match, idx) => {
                  const isActive = idx === state.pdfActiveSearchMatchIndex;
                  return (
                    <li
                      key={match.id}
                      className={`pdf-sidebar-item-row ${isActive ? 'active' : ''}`}
                    >
                      <button
                        type="button"
                        className="pdf-sidebar-item-main"
                        onClick={() => drawingStore.jumpToPDFSearchMatch(match)}
                      >
                        <span className="pdf-sidebar-item-title" title={match.snippet}>
                          {match.snippet}
                        </span>
                        <span className="pdf-sidebar-item-meta">p. {match.pageIndex + 1}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </aside>
    </>
  );
};

// MARK: - Quick "Go to Page / Section" Palette (⌘G)

interface PDFGoToPageModalProps {
  outline: PDFOutlineItem[];
  onClose: () => void;
}

interface JumpCandidate {
  id: string;
  title: string;
  subtitle: string;
  pageIndex: number;
  kind: 'direct' | 'toc';
}

export const PDFGoToPageModal: React.FC<PDFGoToPageModalProps> = ({
  outline,
  onClose,
}) => {
  const state = useDrawingState();
  const pageCount = state.pdfDocument?.pageSizes.length ?? 0;
  const activePage = state.currentPDFPageIndex;
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const flatOutline = useMemo(() => flattenOutlineWithPages(outline), [outline]);

  const candidates = useMemo<JumpCandidate[]>(() => {
    const trimmed = query.trim();
    const list: JumpCandidate[] = [];

    const parsed = parsePDFPageQuery(trimmed, activePage, pageCount);
    if (parsed !== null) {
      const isRelative = trimmed.startsWith('+') || trimmed.startsWith('-');
      list.push({
        id: `direct-${parsed}`,
        title: isRelative
          ? `Jump ${trimmed} → Page ${parsed + 1}`
          : `Jump to Page ${parsed + 1}`,
        subtitle: `of ${pageCount}`,
        pageIndex: parsed,
        kind: 'direct',
      });
    }

    const lower = trimmed.toLowerCase();
    const matches = lower
      ? flatOutline.filter((it) => it.title.toLowerCase().includes(lower)).slice(0, 10)
      : flatOutline.slice(0, 8);

    for (const item of matches) {
      if (item.pageIndex === null) continue;
      list.push({
        id: `toc-${item.id}`,
        title: item.title,
        subtitle: `Page ${item.pageIndex + 1}`,
        pageIndex: item.pageIndex,
        kind: 'toc',
      });
    }
    return list;
  }, [query, activePage, pageCount, flatOutline]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const commit = (idx: number) => {
    const chosen = candidates[idx];
    if (!chosen) return;
    drawingStore.goToPDFPage(chosen.pageIndex, undefined, true);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (candidates.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % candidates.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (candidates.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + candidates.length) % candidates.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(Math.min(selectedIndex, Math.max(0, candidates.length - 1)));
    }
  };

  return (
    <div
      className="pdf-goto-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="glass-surface pdf-goto-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Go to Page or Section"
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="pdf-goto-input-row">
          <Icon name="search" size={16} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Go to page (e.g. 42, +10) or section…"
            aria-label="Page number or section title"
          />
          <span className="pages-counter-pill">
            {activePage + 1} / {pageCount}
          </span>
          <button
            type="button"
            className="mini-icon-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </button>
        </div>

        {candidates.length > 0 && (
          <ul className="pdf-goto-results" role="listbox">
            {candidates.map((cand, idx) => {
              const isSel = idx === Math.min(selectedIndex, candidates.length - 1);
              return (
                <li key={cand.id} role="option" aria-selected={isSel}>
                  <button
                    type="button"
                    className={`pdf-goto-result-btn ${isSel ? 'selected' : ''}`}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => commit(idx)}
                  >
                    <Icon name={cand.kind === 'direct' ? 'chevronRight' : 'list'} size={13} />
                    <span className="pdf-goto-result-title">{cand.title}</span>
                    <span className="pdf-goto-result-sub">{cand.subtitle}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="pdf-goto-footer">
          <span>↵ Jump</span>
          <span>↑↓ Navigate</span>
          <span>Esc Close</span>
          {state.pdfBackStack.length > 0 && <span className="pdf-goto-footer-right">⌘[ Back</span>}
        </div>
      </div>
    </div>
  );
};

// MARK: - Floating Dual Back / Forward Jump History Pill ("↩ p. 14 | p. 92 ↪")

interface PDFReturnPillProps {
  /** @deprecated Pill now reads full `pdfBackStack` & `pdfForwardStack` from store directly. */
  pill?: PDFReturnPillState | null;
  outline?: PDFOutlineItem[];
}

export const PDFReturnPill: React.FC<PDFReturnPillProps> = ({ outline = [] }) => {
  const state = useDrawingState();
  const dock = state.appSettings.toolbarDockEdge;
  const backCount = state.pdfBackStack.length;
  const fwdCount = state.pdfForwardStack.length;
  if (backCount === 0 && fwdCount === 0) return null;

  const backTarget = backCount > 0 ? state.pdfBackStack[backCount - 1].pageIndex : null;
  const fwdTarget = fwdCount > 0 ? state.pdfForwardStack[fwdCount - 1].pageIndex : null;
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';

  return (
    <div
      className={`glass-surface pdf-return-pill dock-${dock}`}
      role="status"
      aria-label="PDF Jump History"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <PDFHistoryStackButton
        direction="back"
        stack={state.pdfBackStack}
        outline={outline}
        preferAbove
        className="pdf-return-pill-action pdf-return-pill-back"
        disabled={backTarget === null}
        ariaLabel={backTarget !== null ? `Back to page ${backTarget + 1} (hold for history)` : 'No back history'}
        title={backTarget !== null ? `Back to p. ${backTarget + 1} (${modKey}[) · Hold for history` : 'No back history'}
        dataTooltip={backTarget !== null ? `Back to p. ${backTarget + 1} · Hold for history` : undefined}
        dataShortcut={backTarget !== null ? `${modKey}[` : undefined}
        onStep={() => drawingStore.goBackPDFHistory()}
        onJumpToStackIndex={(idx) => drawingStore.jumpBackPDFHistory(idx)}
      >
        <Icon name="returnBack" size={13} />
        <span>{backTarget !== null ? `p. ${backTarget + 1}` : 'Back'}</span>
        {backCount > 1 && (
          <span className="pdf-return-pill-count" aria-label={`${backCount} back steps`}>
            {backCount}
          </span>
        )}
      </PDFHistoryStackButton>

      <div className="pdf-return-pill-divider" aria-hidden="true" />

      <PDFHistoryStackButton
        direction="forward"
        stack={state.pdfForwardStack}
        outline={outline}
        preferAbove
        className="pdf-return-pill-action pdf-return-pill-forward"
        disabled={fwdTarget === null}
        ariaLabel={fwdTarget !== null ? `Forward to page ${fwdTarget + 1} (hold for history)` : 'No forward history'}
        title={fwdTarget !== null ? `Forward to p. ${fwdTarget + 1} (${modKey}]) · Hold for history` : 'No forward history'}
        dataTooltip={fwdTarget !== null ? `Forward to p. ${fwdTarget + 1} · Hold for history` : undefined}
        dataShortcut={fwdTarget !== null ? `${modKey}]` : undefined}
        onStep={() => drawingStore.goForwardPDFHistory()}
        onJumpToStackIndex={(idx) => drawingStore.jumpForwardPDFHistory(idx)}
      >
        {fwdCount > 1 && (
          <span className="pdf-return-pill-count" aria-label={`${fwdCount} forward steps`}>
            {fwdCount}
          </span>
        )}
        <span>{fwdTarget !== null ? `p. ${fwdTarget + 1}` : 'Forward'}</span>
        <Icon name="returnForward" size={13} />
      </PDFHistoryStackButton>

      <div className="pdf-return-pill-divider" aria-hidden="true" />

      <button
        type="button"
        className="pdf-return-pill-dismiss"
        aria-label="Dismiss jump history bar"
        data-tooltip="Dismiss"
        onClick={() => drawingStore.dismissPDFReturnPill()}
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  );
};
