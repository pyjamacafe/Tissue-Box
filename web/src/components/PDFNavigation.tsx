import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  acquireSharedPDFTileCache,
  releaseSharedPDFTileCache,
  type PDFPageTileCache,
} from '../engine/pdfRenderer';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import type { PDFOutlineItem, PDFReturnPillState } from '../types/model';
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
  annotations: 'Highlights & Notes',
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
              <button
                type="button"
                className="mini-icon-btn"
                disabled={!canGoBack}
                aria-label={
                  backTargetPage !== null
                    ? `Back to p. ${backTargetPage + 1}`
                    : 'Back to previous jump'
                }
                data-tooltip={
                  backTargetPage !== null
                    ? `Back to p. ${backTargetPage + 1}`
                    : 'Back to Previous Jump'
                }
                data-shortcut={`${modKey}[`}
                onClick={() => drawingStore.goBackPDFHistory()}
              >
                <Icon name="chevronLeft" size={14} />
              </button>
              <button
                type="button"
                className="mini-icon-btn"
                disabled={!canGoForward}
                aria-label={
                  forwardTargetPage !== null
                    ? `Forward to p. ${forwardTargetPage + 1}`
                    : 'Forward jump'
                }
                data-tooltip={
                  forwardTargetPage !== null
                    ? `Forward to p. ${forwardTargetPage + 1}`
                    : 'Forward Jump'
                }
                data-shortcut={`${modKey}]`}
                onClick={() => drawingStore.goForwardPDFHistory()}
              >
                <Icon name="chevronRight" size={14} />
              </button>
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
              data-tooltip="Highlights & Notes"
              aria-label="Highlights & Notes"
              onClick={() => setTab('annotations')}
            >
              <Icon name="sharpie" size={14} />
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
            <ol ref={thumbListRef} className="pdf-sidebar-thumb-list" aria-label="PDF page thumbnails">
              {pdfDoc.pageSizes.map((sz, idx) => {
                const isActive = idx === activePage;
                const isBookmarked = bookmarkedPages.has(idx);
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
              const total = markups.length + notes.length + redactions.length;
              if (total === 0) {
                return (
                  <div className="pdf-sidebar-empty">
                    <strong>No Highlights or Notes</strong>
                    <p>Select PDF text to highlight, underline, or strikethrough, or drop Sticky Notes and Redactions from the Annotate bar.</p>
                  </div>
                );
              }
              return (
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
}

export const PDFReturnPill: React.FC<PDFReturnPillProps> = () => {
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
      <button
        type="button"
        className="pdf-return-pill-action pdf-return-pill-back"
        disabled={backTarget === null}
        aria-label={backTarget !== null ? `Back to page ${backTarget + 1}` : 'No back history'}
        title={backTarget !== null ? `Back to p. ${backTarget + 1} (${modKey}[)` : 'No back history'}
        data-tooltip={backTarget !== null ? `Back to p. ${backTarget + 1}` : undefined}
        data-shortcut={backTarget !== null ? `${modKey}[` : undefined}
        onClick={() => drawingStore.goBackPDFHistory()}
      >
        <Icon name="returnBack" size={13} />
        <span>{backTarget !== null ? `p. ${backTarget + 1}` : 'Back'}</span>
        {backCount > 1 && (
          <span className="pdf-return-pill-count" aria-label={`${backCount} back steps`}>
            {backCount}
          </span>
        )}
      </button>

      <div className="pdf-return-pill-divider" aria-hidden="true" />

      <button
        type="button"
        className="pdf-return-pill-action pdf-return-pill-forward"
        disabled={fwdTarget === null}
        aria-label={fwdTarget !== null ? `Forward to page ${fwdTarget + 1}` : 'No forward history'}
        title={fwdTarget !== null ? `Forward to p. ${fwdTarget + 1} (${modKey}])` : 'No forward history'}
        data-tooltip={fwdTarget !== null ? `Forward to p. ${fwdTarget + 1}` : undefined}
        data-shortcut={fwdTarget !== null ? `${modKey}]` : undefined}
        onClick={() => drawingStore.goForwardPDFHistory()}
      >
        {fwdCount > 1 && (
          <span className="pdf-return-pill-count" aria-label={`${fwdCount} forward steps`}>
            {fwdCount}
          </span>
        )}
        <span>{fwdTarget !== null ? `p. ${fwdTarget + 1}` : 'Forward'}</span>
        <Icon name="returnForward" size={13} />
      </button>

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
