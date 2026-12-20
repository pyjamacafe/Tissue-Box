import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import 'katex/dist/katex.min.css';
import type {
  MarkdownDocument,
  MarkdownFontFamily,
  MarkdownPageWidth,
  MarkdownViewMode,
} from '../types/model';
import {
  extractMarkdownMetadata,
  renderMarkdownDocument,
  toggleTaskListItemInSource,
  type MarkdownHeading,
} from '../engine/markdownDocument';
import type { MermaidTheme } from '../engine/mermaidRenderer';
import { drawingStore } from '../store/drawingStore';
import { getDesktopBridge } from '../utils/desktopBridge';
import { getMarkdownWebHandle } from '../utils/markdownFileHandles';
import { extractLookupTerm } from '../utils/dictionaryLookup';
import {
  computeRestoredMarkdownScrollTop,
  loadFileLastLocation,
  saveFileLastLocation,
  scheduleSaveFileLastLocation,
  type MarkdownFileLastLocation,
} from '../utils/fileLastLocation';
import {
  DictionaryLookupPopover,
  triggerDictionaryLookup,
  type LookupAnchorRect,
} from './DictionaryLookupPopover';
import { Icon } from './Icons';

interface MarkdownWorkspaceProps {
  boardId: string;
  boardName: string;
  document: MarkdownDocument;
  isDarkMode: boolean;
  doubleClickToEdit?: boolean;
  isStandaloneExternal?: boolean;
  onClose: () => void;
  onExportWB: () => void;
  onOpenFilePicker: () => void;
  onRenameBoard: () => void;
}

type SidebarTab = 'outline' | 'bookmarks' | 'info';

interface HeadingHistoryEntry {
  id: string;
  title: string;
  scrollTop: number;
}

interface MarkdownPreviewSelection {
  text: string;
  lookupTerm: string | null;
  left: number;
  top: number;
  anchorRect: LookupAnchorRect;
}

async function copyMarkdownSelectionText(text: string): Promise<void> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  } catch {
    // ignore
  }
}

const WIDTH_MAX_PX: Record<MarkdownPageWidth, number> = {
  narrow: 620,
  comfortable: 780,
  wide: 1040,
};

export interface MarkdownHeadingOffset {
  id: string;
  top: number;
}

export function computeScrollRatio(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number
): { maxScroll: number; ratio: number } {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, scrollTop / maxScroll)) : 0;
  return { maxScroll, ratio };
}

export function computeSyncedScrollTop(
  sourceScrollTop: number,
  sourceScrollHeight: number,
  sourceClientHeight: number,
  targetScrollHeight: number,
  targetClientHeight: number
): number | null {
  const srcMax = sourceScrollHeight - sourceClientHeight;
  const dstMax = targetScrollHeight - targetClientHeight;
  if (srcMax <= 0 || dstMax <= 0) return null;
  const ratio = Math.min(1, Math.max(0, sourceScrollTop / srcMax));
  return ratio * dstMax;
}

export function findActiveHeadingId(
  headings: readonly MarkdownHeadingOffset[],
  scrollTop: number,
  threshold = 110
): string | null {
  if (headings.length === 0) return null;
  let currentId = headings[0].id;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].top - scrollTop <= threshold) {
      currentId = headings[i].id;
    } else {
      break;
    }
  }
  return currentId;
}

function clearSearchMarks(container: HTMLElement): void {
  const marks = container.querySelectorAll('mark.md-search-hit');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  });
}

function applySearchMarks(container: HTMLElement, query: string): HTMLElement[] {
  clearSearchMarks(container);
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      // Avoid mutating KaTeX math markup, Mermaid SVG internals, or code copy buttons
      if (
        parent.closest('.katex') ||
        parent.closest('svg') ||
        parent.closest('.md-code-header') ||
        parent.closest('.md-code-ln')
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return (node.nodeValue ?? '').toLowerCase().includes(needle)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP;
    },
  });

  let current = walker.nextNode();
  while (current) {
    textNodes.push(current as Text);
    current = walker.nextNode();
  }

  const hits: HTMLElement[] = [];
  const needleLen = needle.length;
  for (const node of textNodes) {
    const raw = node.nodeValue ?? '';
    const lower = raw.toLowerCase();
    let idx = lower.indexOf(needle);
    if (idx < 0) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    while (idx >= 0) {
      if (idx > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, idx)));
      }
      const mark = document.createElement('mark');
      mark.className = 'md-search-hit';
      mark.textContent = raw.slice(idx, idx + needleLen);
      frag.appendChild(mark);
      hits.push(mark);
      cursor = idx + needleLen;
      idx = lower.indexOf(needle, cursor);
    }
    if (cursor < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    node.parentNode?.replaceChild(frag, node);
  }
  return hits;
}

export const MarkdownWorkspace: React.FC<MarkdownWorkspaceProps> = ({
  boardId,
  boardName,
  document: mdDoc,
  isDarkMode,
  doubleClickToEdit = true,
  isStandaloneExternal = false,
  onClose,
  onExportWB,
  onOpenFilePicker,
  onRenameBoard,
}) => {
  const viewMode: MarkdownViewMode = mdDoc.viewMode ?? 'read';
  const fontSize = mdDoc.fontSize ?? 16;
  const fontFamily: MarkdownFontFamily = mdDoc.fontFamily ?? 'sans';
  const pageWidth: MarkdownPageWidth = mdDoc.pageWidth ?? 'comfortable';
  const warmPaper = Boolean(mdDoc.warmPaper);
  const bookmarks = mdDoc.bookmarks ?? [];
  const linkedFilePath = mdDoc.linkedFilePath;

  const effectiveTheme: MermaidTheme = isDarkMode
    ? 'dark'
    : warmPaper
      ? 'warmPaper'
      : 'light';

  // Responsive sidebar state (auto-collapse below 760px)
  const [showSidebar, setShowSidebar] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 760 : true
  );
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('outline');
  const [frontmatterOpen, setFrontmatterOpen] = useState(false);

  // Popovers & menus
  const [showTypography, setShowTypography] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  // Preview text selection & dictionary lookup popovers
  const [previewSelection, setPreviewSelection] = useState<MarkdownPreviewSelection | null>(null);
  const hasPreviewSelectionRef = useRef(false);
  hasPreviewSelectionRef.current = previewSelection !== null;
  const [didCopySelection, setDidCopySelection] = useState(false);
  const [lookupCard, setLookupCard] = useState<{
    term: string;
    anchorRect: LookupAnchorRect;
  } | null>(null);
  const isPointerSelectingPreviewRef = useRef(false);

  // Search state
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMatchCount, setSearchMatchCount] = useState(0);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchHitElementsRef = useRef<HTMLElement[]>([]);
  const editMatchOffsetsRef = useRef<number[]>([]);

  // Heading scroll-spy & Back/Forward history
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [backHistory, setBackHistory] = useState<HeadingHistoryEntry[]>([]);
  const [forwardHistory, setForwardHistory] = useState<HeadingHistoryEntry[]>([]);

  // Split view ratio
  const [splitRatio, setSplitRatio] = useState<number>(0.5);
  const [isResizingSplit, setIsResizingSplit] = useState(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  // Refs for preview, editor, and scroll sync
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewArticleRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const scrollSyncLockRef = useRef<{ source: 'editor' | 'preview' | null; until: number }>({
    source: null,
    until: 0,
  });
  const scrollSpyUpdateRef = useRef<((overrideScrollTop?: number) => void) | null>(null);
  const scrollSpyInvalidateRef = useRef<(() => void) | null>(null);
  const scrollFlushRafRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<{ editor: boolean; preview: boolean }>({
    editor: false,
    preview: false,
  });
  const viewModeRef = useRef<MarkdownViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const latestLocationRef = useRef<MarkdownFileLastLocation | null>(null);
  const hasRestoredScrollRef = useRef(false);
  const boardIdRef = useRef(boardId);
  boardIdRef.current = boardId;

  // Resolved local assets cache (Desktop relative images)
  const [resolvedLocalAssets, setResolvedLocalAssets] = useState<Record<string, string>>({});
  const resolvingAssetsRef = useRef<Set<string>>(new Set());

  // Live reload & disk sync state
  const lastDiskSourceRef = useRef<string>(mdDoc.source);
  const lastWebMtimeRef = useRef<number>(0);
  const [diskConflictContent, setDiskConflictContent] = useState<string | null>(null);
  const [isWatchingDisk, setIsWatchingDisk] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [isSavingPDF, setIsSavingPDF] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const webHandle = useMemo(() => getMarkdownWebHandle(boardId), [boardId]);
  const hasDiskLink = Boolean(linkedFilePath || webHandle);
  const hasUnsavedDiskEdits = hasDiskLink && mdDoc.source !== lastDiskSourceRef.current;

  const showToast = useCallback((msg: string) => {
    setStatusToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setStatusToast(null), 2800);
  }, []);

  // Reset disk baseline when switching boards (skip when promoting a transient external file into the library)
  const prevBoardIdForResetRef = useRef<string>(boardId);
  useEffect(() => {
    const prevId = prevBoardIdForResetRef.current;
    prevBoardIdForResetRef.current = boardId;
    if (prevId === boardId) return;
    if (prevId.startsWith('ext:') && !boardId.startsWith('ext:')) {
      return;
    }
    lastDiskSourceRef.current = mdDoc.source;
    setDiskConflictContent(null);
    setBackHistory([]);
    setForwardHistory([]);
    setResolvedLocalAssets({});
    resolvingAssetsRef.current.clear();
    setPreviewSelection(null);
    setLookupCard(null);
  }, [boardId]);

  // Clear preview text selection popup when switching into Edit-only mode
  useEffect(() => {
    if (viewMode === 'edit') {
      setPreviewSelection(null);
      setLookupCard(null);
    }
  }, [viewMode]);

  const clearPreviewSelection = useCallback(() => {
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    setPreviewSelection(null);
    setDidCopySelection(false);
  }, []);

  const syncPreviewSelection = useCallback((): boolean => {
    if (viewMode === 'edit') {
      setPreviewSelection(null);
      return false;
    }
    const article = previewArticleRef.current;
    if (!article) {
      setPreviewSelection(null);
      return false;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setPreviewSelection(null);
      return false;
    }
    const text = sel.toString().trim();
    if (!text) {
      setPreviewSelection(null);
      return false;
    }
    const range = sel.getRangeAt(0);
    const commonEl =
      range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? (range.commonAncestorContainer as Element)
        : range.commonAncestorContainer.parentElement;
    if (!commonEl || !article.contains(commonEl) || commonEl.closest('.md-frontmatter-bar')) {
      setPreviewSelection(null);
      return false;
    }

    let rect = range.getBoundingClientRect();
    if (rect.width < 1 && rect.height < 1) {
      const firstClientRect = Array.from(range.getClientRects()).find(
        (r) => r.width >= 1 || r.height >= 1
      );
      if (!firstClientRect) {
        setPreviewSelection(null);
        return false;
      }
      rect = firstClientRect;
    }

    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const halfClamp = Math.min(145, vw * 0.5 - 12);
    const left = Math.max(halfClamp, Math.min(vw - halfClamp, (rect.left + rect.right) * 0.5));
    // Prefer directly above the selected word; flip below when near the floating Markdown top bar
    const placeBelow = rect.top < 118;
    const top = placeBelow ? rect.bottom + 10 : Math.max(12, rect.top - 46);

    setDidCopySelection(false);
    setPreviewSelection({
      text,
      lookupTerm: extractLookupTerm(text),
      left,
      top,
      anchorRect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      },
    });
    return true;
  }, [viewMode]);

  // Track drag-selection & selection clearing in Markdown Read/Split preview
  useEffect(() => {
    if (viewMode === 'edit') return;

    const handlePointerUp = () => {
      if (isPointerSelectingPreviewRef.current) {
        isPointerSelectingPreviewRef.current = false;
        requestAnimationFrame(() => {
          syncPreviewSelection();
        });
      }
    };

    const handleSelectionChange = () => {
      if (isPointerSelectingPreviewRef.current) return;
      syncPreviewSelection();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key.startsWith('Arrow')) {
        syncPreviewSelection();
      }
    };

    const handleResize = () => {
      setPreviewSelection(null);
    };

    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('resize', handleResize);
    };
  }, [viewMode, syncPreviewSelection]);

  const handleCopyPreviewSelection = useCallback(() => {
    if (!previewSelection) return;
    void copyMarkdownSelectionText(previewSelection.text);
    setDidCopySelection(true);
    window.setTimeout(() => setDidCopySelection(false), 1100);
  }, [previewSelection]);

  const handleLookUpPreviewSelection = useCallback(() => {
    if (!previewSelection?.lookupTerm) return;
    const { lookupTerm, anchorRect } = previewSelection;
    void triggerDictionaryLookup(lookupTerm, anchorRect, (term, anchor) => {
      setLookupCard({ term, anchorRect: anchor });
    });
  }, [previewSelection]);

  const handleEditFromPreviewSelection = useCallback(() => {
    clearPreviewSelection();
    setLookupCard(null);
    drawingStore.updateMarkdownSettings({ viewMode: 'edit' });
    requestAnimationFrame(() => {
      editorRef.current?.focus();
    });
  }, [clearPreviewSelection]);

  // Auto-collapse sidebar on narrow window resize (< 760px)
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < 760) {
        setShowSidebar(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Close popovers when clicking outside
  useEffect(() => {
    if (!showTypography && !showExportMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        showTypography &&
        !target?.closest('.md-typography-bar, [data-md-typography-trigger]')
      ) {
        setShowTypography(false);
      }
      if (showExportMenu && !target?.closest('.md-popover-anchor')) {
        setShowExportMenu(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [showTypography, showExportMenu]);

  // Debounce live preview rendering during typing in Split/Edit modes (~200ms),
  // while flushing immediately on Read mode, board switches, or exiting Edit mode.
  const [debouncedSource, setDebouncedSource] = useState<string>(mdDoc.source);
  const prevViewModeForRenderRef = useRef<MarkdownViewMode>(viewMode);
  const prevBoardIdForRenderRef = useRef<string>(boardId);

  const isEnteringPreviewFromEdit =
    prevViewModeForRenderRef.current === 'edit' && viewMode !== 'edit';
  const isBoardChangedForRender = prevBoardIdForRenderRef.current !== boardId;
  const effectiveRenderSource =
    viewMode === 'read' || isEnteringPreviewFromEdit || isBoardChangedForRender
      ? mdDoc.source
      : debouncedSource;

  useEffect(() => {
    prevViewModeForRenderRef.current = viewMode;
    prevBoardIdForRenderRef.current = boardId;
  });

  useEffect(() => {
    if (viewMode === 'read' || isEnteringPreviewFromEdit || isBoardChangedForRender) {
      setDebouncedSource(mdDoc.source);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSource(mdDoc.source);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [mdDoc.source, viewMode, boardId, isEnteringPreviewFromEdit, isBoardChangedForRender]);

  // Render Markdown -> HTML, frontmatter, TOC headings, stats.
  // Skip preview HTML / KaTeX / Mermaid rendering completely while in Edit-only mode.
  const rendered = useMemo(() => {
    if (viewMode === 'edit') {
      const meta = extractMarkdownMetadata(effectiveRenderSource);
      return {
        html: '',
        ...meta,
      };
    }
    return renderMarkdownDocument(effectiveRenderSource, {
      theme: effectiveTheme,
      embeddedAssets: mdDoc.embeddedAssets,
      resolveAssetUrl: (src) => resolvedLocalAssets[src],
    });
  }, [viewMode, effectiveRenderSource, effectiveTheme, mdDoc.embeddedAssets, resolvedLocalAssets]);

  // Resolve any local relative <img data-md-local-src="..."> on Desktop
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.resolveLocalAsset || !linkedFilePath) return;
    const container = previewArticleRef.current;
    if (!container) return;

    const pendingImgs = Array.from(container.querySelectorAll<HTMLImageElement>('img[data-md-local-src]'));
    for (const img of pendingImgs) {
      const rel = img.getAttribute('data-md-local-src');
      if (!rel || resolvedLocalAssets[rel] || resolvingAssetsRef.current.has(rel)) continue;
      resolvingAssetsRef.current.add(rel);
      void desktop.resolveLocalAsset(linkedFilePath, rel).then((dataUrl) => {
        if (dataUrl) {
          setResolvedLocalAssets((prev) => (prev[rel] ? prev : { ...prev, [rel]: dataUrl }));
        }
      });
    }
  }, [rendered.html, linkedFilePath, resolvedLocalAssets, viewMode]);

  // Desktop live disk file watch
  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.watchMarkdownFile || !desktop.onMarkdownFileChanged || !linkedFilePath) {
      setIsWatchingDisk(false);
      return;
    }

    let active = true;
    void desktop.watchMarkdownFile(linkedFilePath).then((ok) => {
      if (active) setIsWatchingDisk(Boolean(ok));
    });

    const unsub = desktop.onMarkdownFileChanged((payload) => {
      if (payload.filePath !== linkedFilePath) return;
      const curDoc = drawingStore.getSnapshot().markdownDocument;
      if (!curDoc) return;
      if (payload.content === curDoc.source) {
        lastDiskSourceRef.current = payload.content;
        setDiskConflictContent(null);
        return;
      }
      const isDirty = curDoc.source !== lastDiskSourceRef.current;
      if (!isDirty) {
        lastDiskSourceRef.current = payload.content;
        drawingStore.updateMarkdownSource(payload.content, { isExternalReload: true });
        setDiskConflictContent(null);
        showToast('Reloaded from disk');
      } else {
        setDiskConflictContent(payload.content);
      }
    });

    return () => {
      active = false;
      unsub();
      setIsWatchingDisk(false);
      void desktop.unwatchMarkdownFile?.(linkedFilePath);
    };
  }, [linkedFilePath, showToast]);

  // Web PWA File System Access live disk polling fallback
  useEffect(() => {
    if (!webHandle || linkedFilePath) return;
    let active = true;
    setIsWatchingDisk(true);

    const checkFile = async () => {
      if (!active || document.visibilityState === 'hidden') return;
      try {
        const file = await webHandle.getFile();
        if (!active) return;
        if (lastWebMtimeRef.current === 0) {
          lastWebMtimeRef.current = file.lastModified;
          return;
        }
        if (file.lastModified <= lastWebMtimeRef.current) return;
        lastWebMtimeRef.current = file.lastModified;
        const text = await file.text();
        if (!active) return;
        const curDoc = drawingStore.getSnapshot().markdownDocument;
        if (!curDoc || text === curDoc.source) return;
        const isDirty = curDoc.source !== lastDiskSourceRef.current;
        if (!isDirty) {
          lastDiskSourceRef.current = text;
          drawingStore.updateMarkdownSource(text, { isExternalReload: true });
          setDiskConflictContent(null);
          showToast('Reloaded from disk');
        } else {
          setDiskConflictContent(text);
        }
      } catch {
        // Ignore transient permission/read errors
      }
    };

    void checkFile();
    const interval = window.setInterval(() => void checkFile(), 2000);
    return () => {
      active = false;
      window.clearInterval(interval);
      setIsWatchingDisk(false);
    };
  }, [webHandle, linkedFilePath, showToast]);

  // Scroll-spy active heading in preview (cached heading nodes & offsets, rAF-throttled)
  useEffect(() => {
    const scrollEl = previewScrollRef.current;
    const articleEl = previewArticleRef.current;
    if (!scrollEl || !articleEl || viewMode === 'edit') {
      scrollSpyUpdateRef.current = null;
      scrollSpyInvalidateRef.current = null;
      return;
    }

    const headingEls = Array.from(articleEl.querySelectorAll<HTMLElement>('.md-heading[id]'));
    let cachedOffsets: MarkdownHeadingOffset[] = [];
    let offsetsDirty = true;
    let resizeRafId: number | null = null;

    const refreshOffsetsIfNeeded = () => {
      if (!offsetsDirty) return;
      offsetsDirty = false;
      if (headingEls.length === 0) {
        cachedOffsets = [];
        return;
      }
      const containerTop = scrollEl.getBoundingClientRect().top;
      const baseScrollTop = scrollEl.scrollTop;
      cachedOffsets = headingEls.map((el) => ({
        id: el.id,
        top: el.getBoundingClientRect().top - containerTop + baseScrollTop,
      }));
    };

    const updateActiveHeading = (overrideScrollTop?: number) => {
      if (headingEls.length === 0) {
        setActiveHeadingId((prev) => (prev === null ? prev : null));
        return;
      }
      refreshOffsetsIfNeeded();
      const effectiveScrollTop = overrideScrollTop ?? scrollEl.scrollTop;
      const currentId = findActiveHeadingId(cachedOffsets, effectiveScrollTop, 110);
      setActiveHeadingId((prev) => (prev === currentId ? prev : currentId));
    };

    const invalidateAndSchedule = () => {
      offsetsDirty = true;
      if (resizeRafId === null) {
        resizeRafId = window.requestAnimationFrame(() => {
          resizeRafId = null;
          updateActiveHeading();
        });
      }
    };

    scrollSpyUpdateRef.current = updateActiveHeading;
    scrollSpyInvalidateRef.current = invalidateAndSchedule;

    updateActiveHeading();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(invalidateAndSchedule);
      ro.observe(articleEl);
      ro.observe(scrollEl);
    }

    return () => {
      scrollSpyUpdateRef.current = null;
      scrollSpyInvalidateRef.current = null;
      if (resizeRafId !== null) {
        window.cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      ro?.disconnect();
    };
  }, [rendered.html, viewMode]);

  // Invalidate cached heading offsets when typography/page width changes
  useEffect(() => {
    scrollSpyInvalidateRef.current?.();
  }, [fontSize, fontFamily, pageWidth]);

  // Jump to heading with Back/Forward history tracking
  const jumpToHeading = useCallback(
    (headingId: string, pushHistory = true) => {
      const targetHeading = rendered.headings.find((h) => h.id === headingId);
      if (viewMode === 'edit') {
        if (targetHeading && editorRef.current) {
          const lines = mdDoc.source.split('\n');
          let charOffset = 0;
          for (let i = 0; i < Math.min(targetHeading.line - 1, lines.length); i++) {
            charOffset += lines[i].length + 1;
          }
          editorRef.current.focus();
          editorRef.current.setSelectionRange(charOffset, charOffset);
          const ratio = Math.max(0, Math.min(1, (targetHeading.line - 1) / Math.max(1, lines.length)));
          editorRef.current.scrollTop = ratio * editorRef.current.scrollHeight;
          setActiveHeadingId(headingId);
        }
        return;
      }

      const scrollEl = previewScrollRef.current;
      const articleEl = previewArticleRef.current;
      if (!scrollEl || !articleEl) return;

      const targetEl = articleEl.querySelector<HTMLElement>(`[id="${CSS.escape(headingId)}"]`);
      if (!targetEl) return;

      if (pushHistory) {
        const prevHeading = rendered.headings.find((h) => h.id === activeHeadingId);
        setBackHistory((prev) => [
          ...prev.slice(-39),
          {
            id: activeHeadingId ?? rendered.headings[0]?.id ?? '',
            title: prevHeading?.text ?? boardName,
            scrollTop: scrollEl.scrollTop,
          },
        ]);
        setForwardHistory([]);
      }

      const offsetTop =
        targetEl.getBoundingClientRect().top -
        scrollEl.getBoundingClientRect().top +
        scrollEl.scrollTop -
        76;
      scrollEl.scrollTo({ top: Math.max(0, offsetTop), behavior: 'smooth' });
      setActiveHeadingId(headingId);
    },
    [rendered.headings, viewMode, mdDoc.source, activeHeadingId, boardName]
  );

  const handleHistoryBack = useCallback(() => {
    if (backHistory.length === 0) return;
    const prev = backHistory[backHistory.length - 1];
    const scrollEl = previewScrollRef.current;
    const curHeading = rendered.headings.find((h) => h.id === activeHeadingId);
    setBackHistory((stack) => stack.slice(0, -1));
    setForwardHistory((stack) => [
      ...stack.slice(-39),
      {
        id: activeHeadingId ?? '',
        title: curHeading?.text ?? boardName,
        scrollTop: scrollEl?.scrollTop ?? 0,
      },
    ]);
    if (scrollEl) {
      scrollEl.scrollTo({ top: prev.scrollTop, behavior: 'smooth' });
    }
    if (prev.id) setActiveHeadingId(prev.id);
  }, [backHistory, activeHeadingId, rendered.headings, boardName]);

  const handleHistoryForward = useCallback(() => {
    if (forwardHistory.length === 0) return;
    const next = forwardHistory[forwardHistory.length - 1];
    const scrollEl = previewScrollRef.current;
    const curHeading = rendered.headings.find((h) => h.id === activeHeadingId);
    setForwardHistory((stack) => stack.slice(0, -1));
    setBackHistory((stack) => [
      ...stack.slice(-39),
      {
        id: activeHeadingId ?? '',
        title: curHeading?.text ?? boardName,
        scrollTop: scrollEl?.scrollTop ?? 0,
      },
    ]);
    if (scrollEl) {
      scrollEl.scrollTo({ top: next.scrollTop, behavior: 'smooth' });
    }
    if (next.id) setActiveHeadingId(next.id);
  }, [forwardHistory, activeHeadingId, rendered.headings, boardName]);

  // Save back to disk (or save dialog / download when unlinked)
  const handleSaveToDisk = useCallback(async () => {
    drawingStore.flushAutoSave();
    const cur = drawingStore.getSnapshot().markdownDocument;
    if (!cur) return;

    const desktop = getDesktopBridge();
    if (desktop && cur.linkedFilePath && desktop.writeMarkdownFile) {
      const res = await desktop.writeMarkdownFile(cur.linkedFilePath, cur.source);
      if (res.ok) {
        lastDiskSourceRef.current = cur.source;
        setDiskConflictContent(null);
        showToast('Saved to disk');
      } else {
        drawingStore.setError(res.error || 'Could not save Markdown file to disk.');
      }
      return;
    }

    if (webHandle && typeof webHandle.createWritable === 'function') {
      try {
        if (typeof webHandle.queryPermission === 'function') {
          let perm = await webHandle.queryPermission({ mode: 'readwrite' });
          if (perm !== 'granted' && typeof webHandle.requestPermission === 'function') {
            perm = await webHandle.requestPermission({ mode: 'readwrite' });
          }
          if (perm !== 'granted') {
            const { exportMarkdownAsMD } = await import('../engine/markdownExport');
            exportMarkdownAsMD(cur.source, boardName);
            showToast('Downloaded .md copy');
            return;
          }
        }
        const writable = await webHandle.createWritable();
        await writable.write(cur.source);
        await writable.close();
        const f = await webHandle.getFile();
        lastWebMtimeRef.current = f.lastModified;
        lastDiskSourceRef.current = cur.source;
        setDiskConflictContent(null);
        showToast('Saved to disk');
        return;
      } catch {
        // Fall through to save dialog / download
      }
    }

    // Created in-app (unlinked): prompt Save dialog on Desktop and link it!
    const defaultName = `${(cur.fileName || boardName || 'Untitled').replace(/\.(md|markdown)$/i, '')}.md`;
    if (desktop) {
      const bytes = new TextEncoder().encode(cur.source);
      const res = await desktop.saveFile({
        defaultName,
        bytes,
        mimeType: 'text/markdown',
      });
      if (res.saved && res.filePath) {
        lastDiskSourceRef.current = cur.source;
        drawingStore.updateMarkdownSettings({
          linkedFilePath: res.filePath,
          fileName: res.filePath.split(/[/\\]/).pop() || defaultName,
        });
        showToast('Saved and linked to disk');
      }
      return;
    }

    const { exportMarkdownAsMD } = await import('../engine/markdownExport');
    exportMarkdownAsMD(cur.source, boardName);
    showToast('Saved .md file');
  }, [boardName, webHandle, showToast]);

  const handleManualReloadFromDisk = useCallback(async () => {
    if (diskConflictContent !== null) {
      lastDiskSourceRef.current = diskConflictContent;
      drawingStore.updateMarkdownSource(diskConflictContent, { isExternalReload: true });
      setDiskConflictContent(null);
      showToast('Reloaded from disk');
      return;
    }
    if (webHandle) {
      try {
        const f = await webHandle.getFile();
        const text = await f.text();
        lastWebMtimeRef.current = f.lastModified;
        lastDiskSourceRef.current = text;
        drawingStore.updateMarkdownSource(text, { isExternalReload: true });
        showToast('Reloaded from disk');
      } catch {
        drawingStore.setError('Could not read file from disk.');
      }
    }
  }, [diskConflictContent, webHandle, showToast]);

  // Export & Print helpers
  const buildExportOpts = useCallback(
    () => ({
      source: mdDoc.source,
      title: boardName,
      fontSize,
      fontFamily,
      pageWidth,
      theme: effectiveTheme,
      embeddedAssets: mdDoc.embeddedAssets,
      resolvedAssets: resolvedLocalAssets,
    }),
    [mdDoc.source, mdDoc.embeddedAssets, boardName, fontSize, fontFamily, pageWidth, effectiveTheme, resolvedLocalAssets]
  );

  const handlePrint = useCallback(async () => {
    const { printMarkdownDocument } = await import('../engine/markdownExport');
    const ok = await printMarkdownDocument(buildExportOpts());
    if (!ok) {
      drawingStore.setError('Could not open print dialog.');
    }
  }, [buildExportOpts]);

  const handleSaveAsPDF = useCallback(async () => {
    if (isSavingPDF) return;
    setIsSavingPDF(true);
    try {
      const { exportMarkdownAsPDF } = await import('../engine/markdownExport');
      const outcome = await exportMarkdownAsPDF(buildExportOpts());
      if (outcome === 'saved') {
        showToast('Saved PDF');
      }
    } catch (err) {
      drawingStore.setError(
        err instanceof Error ? err.message : 'Could not save Markdown as PDF.'
      );
    } finally {
      setIsSavingPDF(false);
    }
  }, [isSavingPDF, buildExportOpts, showToast]);

  // Preview interaction delegation (task checkbox toggle, code copy, anchors, external links)
  const handlePreviewClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // 1. Interactive GFM task checkbox
      const checkbox = target.closest<HTMLInputElement>('input.md-task-checkbox');
      if (checkbox) {
        const lineStr = checkbox.getAttribute('data-task-line');
        const lineNum = lineStr ? Number.parseInt(lineStr, 10) : 0;
        if (lineNum > 0) {
          const nextSrc = toggleTaskListItemInSource(mdDoc.source, lineNum);
          if (nextSrc !== mdDoc.source) {
            setDebouncedSource(nextSrc);
            drawingStore.updateMarkdownSource(nextSrc);
          }
        }
        return;
      }

      // 2. Code block one-click Copy button
      const copyBtn = target.closest<HTMLButtonElement>('button.md-code-copy-btn');
      if (copyBtn) {
        e.preventDefault();
        const codeBlock = copyBtn.closest('.md-code-block');
        const textLines = Array.from(codeBlock?.querySelectorAll('.md-code-text') ?? []).map(
          (el) => el.textContent ?? ''
        );
        const codeText = textLines.join('\n');
        void navigator.clipboard?.writeText(codeText).then(() => {
          copyBtn.textContent = 'Copied';
          copyBtn.classList.add('is-copied');
          window.setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('is-copied');
          }, 1500);
        });
        return;
      }

      // 3. Anchor & external link handling
      const anchor = target.closest<HTMLAnchorElement>('a');
      if (anchor) {
        const mdAnchor = anchor.getAttribute('data-md-anchor');
        if (mdAnchor) {
          e.preventDefault();
          jumpToHeading(mdAnchor, true);
          return;
        }
        const extHref = anchor.getAttribute('data-md-external-href') || anchor.getAttribute('href');
        if (!extHref) {
          e.preventDefault();
          return;
        }
        if (extHref.startsWith('#')) {
          return;
        }
        e.preventDefault();
        if (/^(https?:|mailto:)/i.test(extHref)) {
          const desktop = getDesktopBridge();
          if (desktop && /^https?:\/\//i.test(extHref)) {
            void desktop.openExternal(extHref);
          } else {
            window.open(extHref, '_blank', 'noopener,noreferrer');
          }
        }
      }
    },
    [mdDoc.source, jumpToHeading]
  );

  // In-document search highlighting (Preview & Editor)
  const searchTriggerSource = viewMode === 'edit' ? mdDoc.source : rendered.html;
  useEffect(() => {
    if (!showSearch || !searchQuery.trim()) {
      if (previewArticleRef.current) clearSearchMarks(previewArticleRef.current);
      searchHitElementsRef.current = [];
      editMatchOffsetsRef.current = [];
      setSearchMatchCount(0);
      setActiveMatchIndex(0);
      return;
    }

    if (viewMode === 'edit') {
      const needle = searchQuery.toLowerCase();
      const haystack = searchTriggerSource.toLowerCase();
      const offsets: number[] = [];
      let idx = haystack.indexOf(needle);
      while (idx >= 0) {
        offsets.push(idx);
        idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
      }
      editMatchOffsetsRef.current = offsets;
      setSearchMatchCount(offsets.length);
      setActiveMatchIndex(0);
      return;
    }

    const articleEl = previewArticleRef.current;
    if (!articleEl) return;
    const hits = applySearchMarks(articleEl, searchQuery);
    searchHitElementsRef.current = hits;
    setSearchMatchCount(hits.length);
    setActiveMatchIndex(0);
    if (hits.length > 0) {
      hits[0].classList.add('is-active');
      hits[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [showSearch, searchQuery, searchTriggerSource, viewMode]);

  const focusSearchMatch = useCallback(
    (nextIndex: number) => {
      if (searchMatchCount === 0) return;
      const wrapped = ((nextIndex % searchMatchCount) + searchMatchCount) % searchMatchCount;
      setActiveMatchIndex(wrapped);

      if (viewMode === 'edit') {
        const ta = editorRef.current;
        const offset = editMatchOffsetsRef.current[wrapped];
        if (ta && offset !== undefined) {
          ta.focus();
          ta.setSelectionRange(offset, offset + searchQuery.length);
          const beforeLines = mdDoc.source.slice(0, offset).split('\n').length;
          const totalLines = Math.max(1, mdDoc.source.split('\n').length);
          ta.scrollTop = Math.max(0, ((beforeLines - 3) / totalLines) * ta.scrollHeight);
        }
        return;
      }

      const hits = searchHitElementsRef.current;
      hits.forEach((h, i) => h.classList.toggle('is-active', i === wrapped));
      hits[wrapped]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [searchMatchCount, viewMode, searchQuery.length, mdDoc.source]
  );

  // Restore remembered Markdown scroll position on open (and sync across view mode switches)
  useEffect(() => {
    const savedRaw = !hasRestoredScrollRef.current
      ? loadFileLastLocation(boardIdRef.current)
      : latestLocationRef.current;
    const saved = savedRaw?.kind === 'markdown' ? savedRaw : null;
    if (saved) {
      latestLocationRef.current = saved;
    }

    let raf1: number | null = null;
    let raf2: number | null = null;
    const applyRestore = () => {
      if (!saved) {
        hasRestoredScrollRef.current = true;
        return;
      }
      const now = performance.now();
      scrollSyncLockRef.current = { source: 'preview', until: now + 180 };
      const pv = previewScrollRef.current;
      const ed = editorRef.current;

      // Read phase: measure both panes before any scrollTop write
      const pvMax = pv ? Math.max(0, pv.scrollHeight - pv.clientHeight) : 0;
      const pvTarget = pv && pvMax > 0 ? computeRestoredMarkdownScrollTop(saved, pvMax) : null;
      const edMax = ed ? Math.max(0, ed.scrollHeight - ed.clientHeight) : 0;
      const edRatio = saved.editorScrollRatio ?? saved.scrollRatio;
      const edTarget = ed && edMax > 0 ? Math.min(edMax, Math.max(0, edRatio * edMax)) : null;
      const edClampedPos =
        ed &&
        !hasRestoredScrollRef.current &&
        typeof saved.editorSelectionStart === 'number' &&
        document.activeElement !== ed
          ? Math.min(ed.value.length, Math.max(0, saved.editorSelectionStart))
          : null;

      // Write phase
      if (pv && pvTarget !== null) {
        pv.scrollTop = pvTarget;
      }
      if (ed && edTarget !== null) {
        ed.scrollTop = edTarget;
      }
      if (ed && edClampedPos !== null) {
        try {
          ed.setSelectionRange(edClampedPos, edClampedPos);
        } catch {
          // ignore
        }
      }
      hasRestoredScrollRef.current = true;
    };

    raf1 = requestAnimationFrame(() => {
      applyRestore();
      // Follow-up frame handles deferred KaTeX / layout expansion on initial render
      raf2 = requestAnimationFrame(applyRestore);
    });

    return () => {
      if (raf1 !== null) cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, [viewMode]);

  // Synchronously persist final Markdown scroll position on unmount, pagehide, or tab close
  useEffect(() => {
    const persistFinalMarkdownLocation = () => {
      const id = boardIdRef.current;
      if (!id || !hasRestoredScrollRef.current) return;
      const pv = previewScrollRef.current;
      const ed = editorRef.current;
      const prev = latestLocationRef.current;
      let scrollRatio = prev?.scrollRatio ?? 0;
      let scrollTop = prev?.scrollTop;
      let maxScroll = prev?.maxScroll;
      let editorScrollRatio = prev?.editorScrollRatio;
      let editorSelectionStart = prev?.editorSelectionStart;

      if (pv) {
        const pvMax = Math.max(0, pv.scrollHeight - pv.clientHeight);
        scrollTop = pv.scrollTop;
        maxScroll = pvMax;
        scrollRatio = pvMax > 0 ? Math.min(1, Math.max(0, pv.scrollTop / pvMax)) : 0;
      }
      if (ed) {
        const edMax = Math.max(0, ed.scrollHeight - ed.clientHeight);
        editorScrollRatio = edMax > 0 ? Math.min(1, Math.max(0, ed.scrollTop / edMax)) : 0;
        editorSelectionStart = ed.selectionStart;
        if (!pv) {
          scrollRatio = editorScrollRatio;
        }
      }

      const next: MarkdownFileLastLocation = {
        kind: 'markdown',
        scrollRatio,
        ...(scrollTop !== undefined ? { scrollTop } : {}),
        ...(maxScroll !== undefined ? { maxScroll } : {}),
        ...(editorScrollRatio !== undefined ? { editorScrollRatio } : {}),
        ...(editorSelectionStart !== undefined ? { editorSelectionStart } : {}),
        updatedAt: Date.now(),
      };
      latestLocationRef.current = next;
      saveFileLastLocation(id, next);
    };

    window.addEventListener('pagehide', persistFinalMarkdownLocation);
    window.addEventListener('beforeunload', persistFinalMarkdownLocation);
    return () => {
      window.removeEventListener('pagehide', persistFinalMarkdownLocation);
      window.removeEventListener('beforeunload', persistFinalMarkdownLocation);
      persistFinalMarkdownLocation();
    };
  }, []);

  // Split view proportional scroll sync + scroll-spy + last-location tracking (rAF-batched: reads before writes)
  const flushPendingScroll = useCallback(() => {
    scrollFlushRafRef.current = null;
    const { editor: editorScrolled, preview: previewScrolled } = pendingScrollRef.current;
    pendingScrollRef.current.editor = false;
    pendingScrollRef.current.preview = false;
    if (!editorScrolled && !previewScrolled) return;

    const currentViewMode = viewModeRef.current;
    const ed = editorRef.current;
    const pv = previewScrollRef.current;
    const now = performance.now();
    const lock = scrollSyncLockRef.current;

    const editorCanSync =
      editorScrolled &&
      currentViewMode === 'split' &&
      Boolean(ed && pv) &&
      !(lock.source === 'preview' && now < lock.until);
    const previewCanSync =
      previewScrolled &&
      currentViewMode === 'split' &&
      !editorCanSync &&
      Boolean(ed && pv) &&
      !(lock.source === 'editor' && now < lock.until);

    // 1. READ PHASE — batch all DOM geometry reads before any scrollTop write
    let edScrollTop = 0;
    let edScrollHeight = 0;
    let edClientHeight = 0;
    let edSelectionStart = 0;
    if (ed && (editorScrolled || previewCanSync)) {
      edScrollTop = ed.scrollTop;
      edScrollHeight = ed.scrollHeight;
      edClientHeight = ed.clientHeight;
      if (editorScrolled) {
        edSelectionStart = ed.selectionStart;
      }
    }

    let pvScrollTop = 0;
    let pvScrollHeight = 0;
    let pvClientHeight = 0;
    if (pv && (previewScrolled || editorCanSync)) {
      pvScrollTop = pv.scrollTop;
      pvScrollHeight = pv.scrollHeight;
      pvClientHeight = pv.clientHeight;
    }

    const targetPreviewScrollTop = editorCanSync
      ? computeSyncedScrollTop(edScrollTop, edScrollHeight, edClientHeight, pvScrollHeight, pvClientHeight)
      : null;
    const targetEditorScrollTop = previewCanSync
      ? computeSyncedScrollTop(pvScrollTop, pvScrollHeight, pvClientHeight, edScrollHeight, edClientHeight)
      : null;

    // Run rAF scroll-spy during read phase (before any sibling scrollTop write)
    if (previewScrolled || targetPreviewScrollTop !== null) {
      scrollSpyUpdateRef.current?.(targetPreviewScrollTop ?? pvScrollTop);
    }

    if (hasRestoredScrollRef.current) {
      if (editorScrolled && ed) {
        const { ratio: edRatio } = computeScrollRatio(edScrollTop, edScrollHeight, edClientHeight);
        const prev = latestLocationRef.current;
        const next: MarkdownFileLastLocation = {
          kind: 'markdown',
          scrollRatio: currentViewMode === 'edit' ? edRatio : (prev?.scrollRatio ?? edRatio),
          ...(prev?.scrollTop !== undefined && currentViewMode !== 'edit' ? { scrollTop: prev.scrollTop } : {}),
          ...(prev?.maxScroll !== undefined && currentViewMode !== 'edit' ? { maxScroll: prev.maxScroll } : {}),
          editorScrollRatio: edRatio,
          editorSelectionStart: edSelectionStart,
          updatedAt: Date.now(),
        };
        latestLocationRef.current = next;
        scheduleSaveFileLastLocation(boardIdRef.current, next);
      }
      if (previewScrolled && pv) {
        const { maxScroll: pvMax, ratio } = computeScrollRatio(pvScrollTop, pvScrollHeight, pvClientHeight);
        const prev = latestLocationRef.current;
        const next: MarkdownFileLastLocation = {
          kind: 'markdown',
          scrollRatio: ratio,
          scrollTop: pvScrollTop,
          maxScroll: pvMax,
          ...(prev?.editorScrollRatio !== undefined ? { editorScrollRatio: prev.editorScrollRatio } : {}),
          ...(prev?.editorSelectionStart !== undefined ? { editorSelectionStart: prev.editorSelectionStart } : {}),
          updatedAt: Date.now(),
        };
        latestLocationRef.current = next;
        scheduleSaveFileLastLocation(boardIdRef.current, next);
      }
    }

    // 2. WRITE PHASE — perform sibling scrollTop write after all layout reads
    if (targetPreviewScrollTop !== null && pv) {
      scrollSyncLockRef.current = { source: 'editor', until: now + 120 };
      pv.scrollTop = targetPreviewScrollTop;
    } else if (targetEditorScrollTop !== null && ed) {
      scrollSyncLockRef.current = { source: 'preview', until: now + 120 };
      ed.scrollTop = targetEditorScrollTop;
    }
  }, []);

  const scheduleScrollFlush = useCallback(() => {
    if (scrollFlushRafRef.current === null) {
      scrollFlushRafRef.current = window.requestAnimationFrame(flushPendingScroll);
    }
  }, [flushPendingScroll]);

  useEffect(() => {
    return () => {
      if (scrollFlushRafRef.current !== null) {
        window.cancelAnimationFrame(scrollFlushRafRef.current);
        scrollFlushRafRef.current = null;
      }
    };
  }, []);

  const handleEditorScroll = useCallback(() => {
    pendingScrollRef.current.editor = true;
    scheduleScrollFlush();
  }, [scheduleScrollFlush]);

  const handlePreviewScroll = useCallback(() => {
    if (hasPreviewSelectionRef.current) {
      setPreviewSelection(null);
    }
    pendingScrollRef.current.preview = true;
    scheduleScrollFlush();
  }, [scheduleScrollFlush]);

  // Split divider drag resize
  const handleStartSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const container = splitContainerRef.current;
    if (!container) return;
    setIsResizingSplit(true);
    const rect = container.getBoundingClientRect();

    const onMove = (ev: PointerEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
      setSplitRatio(Math.max(0.24, Math.min(0.76, ratio)));
    };
    const onUp = () => {
      setIsResizingSplit(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Per-document Markdown undo/redo stack (keeps toolbar formatting & typing cleanly undoable)
  const mdUndoStackRef = useRef<Array<{ source: string; start: number; end: number }>>([]);
  const mdRedoStackRef = useRef<Array<{ source: string; start: number; end: number }>>([]);
  const lastUndoBoardRef = useRef<string>(boardId);
  if (lastUndoBoardRef.current !== boardId) {
    lastUndoBoardRef.current = boardId;
    mdUndoStackRef.current = [];
    mdRedoStackRef.current = [];
  }

  const pushMarkdownUndo = useCallback((source: string, start: number, end: number) => {
    const stack = mdUndoStackRef.current;
    const prev = stack[stack.length - 1];
    if (prev && prev.source === source) return;
    stack.push({ source, start, end });
    if (stack.length > 100) stack.shift();
    mdRedoStackRef.current = [];
  }, []);

  // Editor formatting helpers
  const applyEditorEdit = useCallback(
    (
      transform: (
        text: string,
        selStart: number,
        selEnd: number
      ) => { text: string; start: number; end: number }
    ) => {
      const ta = editorRef.current;
      const curText = mdDoc.source;
      const s = ta ? ta.selectionStart : curText.length;
      const e = ta ? ta.selectionEnd : curText.length;
      const next = transform(curText, s, e);
      if (next.text !== curText) {
        pushMarkdownUndo(curText, s, e);
      }
      drawingStore.updateMarkdownSource(next.text);
      requestAnimationFrame(() => {
        if (!editorRef.current) return;
        editorRef.current.focus();
        editorRef.current.setSelectionRange(next.start, next.end);
      });
    },
    [mdDoc.source, pushMarkdownUndo]
  );

  const wrapSelection = useCallback(
    (prefix: string, suffix: string, placeholder: string) => {
      applyEditorEdit((text, s, e) => {
        const selected = text.slice(s, e) || placeholder;
        const nextText = text.slice(0, s) + prefix + selected + suffix + text.slice(e);
        return {
          text: nextText,
          start: s + prefix.length,
          end: s + prefix.length + selected.length,
        };
      });
    },
    [applyEditorEdit]
  );

  const prefixCurrentLine = useCallback(
    (prefix: string) => {
      applyEditorEdit((text, s, e) => {
        const lineStart = text.lastIndexOf('\n', s - 1) + 1;
        const nextText = text.slice(0, lineStart) + prefix + text.slice(lineStart);
        return { text: nextText, start: s + prefix.length, end: e + prefix.length };
      });
    },
    [applyEditorEdit]
  );

  const insertSnippet = useCallback(
    (snippet: string, selectOffsetStart = 0, selectLen = 0) => {
      applyEditorEdit((text, s, e) => {
        const needsLeadingNewline = s > 0 && text[s - 1] !== '\n';
        const lead = needsLeadingNewline ? '\n\n' : '';
        const inserted = lead + snippet;
        const nextText = text.slice(0, s) + inserted + text.slice(e);
        const caretStart = s + lead.length + selectOffsetStart;
        return { text: nextText, start: caretStart, end: caretStart + selectLen };
      });
    },
    [applyEditorEdit]
  );

  // Editor Tab indentation, Enter list continuation, and inline shortcuts
  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (mod && !e.altKey) {
      if (key === 'z' && !e.shiftKey) {
        const entry = mdUndoStackRef.current.pop();
        if (entry) {
          e.preventDefault();
          const ta = e.currentTarget;
          mdRedoStackRef.current.push({
            source: mdDoc.source,
            start: ta.selectionStart,
            end: ta.selectionEnd,
          });
          drawingStore.updateMarkdownSource(entry.source);
          requestAnimationFrame(() => {
            if (!editorRef.current) return;
            editorRef.current.focus();
            editorRef.current.setSelectionRange(entry.start, entry.end);
          });
          return;
        }
      }
      if ((key === 'z' && e.shiftKey) || key === 'y') {
        const entry = mdRedoStackRef.current.pop();
        if (entry) {
          e.preventDefault();
          const ta = e.currentTarget;
          mdUndoStackRef.current.push({
            source: mdDoc.source,
            start: ta.selectionStart,
            end: ta.selectionEnd,
          });
          drawingStore.updateMarkdownSource(entry.source);
          requestAnimationFrame(() => {
            if (!editorRef.current) return;
            editorRef.current.focus();
            editorRef.current.setSelectionRange(entry.start, entry.end);
          });
          return;
        }
      }
      if (key === 'b') {
        e.preventDefault();
        wrapSelection('**', '**', 'bold text');
        return;
      }
      if (key === 'i') {
        e.preventDefault();
        wrapSelection('*', '*', 'italic text');
        return;
      }
      if (key === 'e') {
        e.preventDefault();
        wrapSelection('`', '`', 'code');
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        applyEditorEdit((text, s, eIdx) => {
          const sel = text.slice(s, eIdx) || 'link text';
          const out = text.slice(0, s) + `[${sel}](https://)` + text.slice(eIdx);
          const urlStart = s + sel.length + 3;
          return { text: out, start: urlStart, end: urlStart + 8 };
        });
        return;
      }
    }

    if (e.key === 'Tab') {
      e.preventDefault();
      applyEditorEdit((text, s, eIdx) => {
        const lineStart = text.lastIndexOf('\n', s - 1) + 1;
        const block = text.slice(lineStart, eIdx);
        const lines = block.split('\n');
        if (e.shiftKey) {
          let removedFirst = 0;
          let removedTotal = 0;
          const outdent = lines.map((l, idx) => {
            if (l.startsWith('  ')) {
              if (idx === 0) removedFirst = 2;
              removedTotal += 2;
              return l.slice(2);
            }
            if (l.startsWith('\t') || l.startsWith(' ')) {
              if (idx === 0) removedFirst = 1;
              removedTotal += 1;
              return l.slice(1);
            }
            return l;
          });
          return {
            text: text.slice(0, lineStart) + outdent.join('\n') + text.slice(eIdx),
            start: Math.max(lineStart, s - removedFirst),
            end: Math.max(lineStart, eIdx - removedTotal),
          };
        }
        if (s === eIdx) {
          return {
            text: text.slice(0, s) + '  ' + text.slice(eIdx),
            start: s + 2,
            end: s + 2,
          };
        }
        const indented = lines.map((l) => '  ' + l);
        return {
          text: text.slice(0, lineStart) + indented.join('\n') + text.slice(eIdx),
          start: s + 2,
          end: eIdx + lines.length * 2,
        };
      });
      return;
    }

    if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
      const ta = e.currentTarget;
      const s = ta.selectionStart;
      const eIdx = ta.selectionEnd;
      if (s === eIdx) {
        const lineStart = mdDoc.source.lastIndexOf('\n', s - 1) + 1;
        const currentLine = mdDoc.source.slice(lineStart, s);
        const taskM = /^(\s*[-*+]\s+)\[[ xX]\]\s+(.*)$/.exec(currentLine);
        const ulM = !taskM ? /^(\s*[-*+]\s+)(.*)$/.exec(currentLine) : null;
        const olM = /^(\s*)(\d+)([.)]\s+)(.*)$/.exec(currentLine);
        const bqM = /^(\s*>\s?)(.*)$/.exec(currentLine);

        if (taskM || ulM || olM || bqM) {
          const contentAfter = taskM
            ? taskM[2]
            : ulM
              ? ulM[2]
              : olM
                ? olM[4]
                : bqM![2];
          e.preventDefault();
          if (contentAfter.trim().length === 0) {
            // Empty list item -> exit list cleanly
            applyEditorEdit((text, curS) => ({
              text: text.slice(0, lineStart) + text.slice(curS),
              start: lineStart,
              end: lineStart,
            }));
          } else {
            const nextPrefix = taskM
              ? `${taskM[1]}[ ] `
              : ulM
                ? ulM[1]
                : olM
                  ? `${olM[1]}${Number(olM[2]) + 1}${olM[3]}`
                  : bqM![1];
            applyEditorEdit((text, curS) => ({
              text: text.slice(0, curS) + '\n' + nextPrefix + text.slice(curS),
              start: curS + 1 + nextPrefix.length,
              end: curS + 1 + nextPrefix.length,
            }));
          }
        }
      }
    }
  };

  // Global Markdown workspace keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && !e.altKey) {
        if (key === 'f') {
          e.preventDefault();
          setShowSearch(true);
          requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          });
          return;
        }
        if (key === 's') {
          e.preventDefault();
          void handleSaveToDisk();
          return;
        }
        if (key === 'p') {
          e.preventDefault();
          void handlePrint();
          return;
        }
        if (key === 'o') {
          e.preventDefault();
          onOpenFilePicker();
          return;
        }
        if (key === 'w') {
          e.preventDefault();
          onClose();
          return;
        }
        if (key === '\\') {
          e.preventDefault();
          setShowSidebar((v) => !v);
          return;
        }
        if (key === '1') {
          e.preventDefault();
          drawingStore.updateMarkdownSettings({ viewMode: 'read' });
          return;
        }
        if (key === '2') {
          e.preventDefault();
          drawingStore.updateMarkdownSettings({ viewMode: 'split' });
          return;
        }
        if (key === '3') {
          e.preventDefault();
          drawingStore.updateMarkdownSettings({ viewMode: 'edit' });
          return;
        }
        if (key === '[' && backHistory.length > 0) {
          e.preventDefault();
          handleHistoryBack();
          return;
        }
        if (key === ']' && forwardHistory.length > 0) {
          e.preventDefault();
          handleHistoryForward();
          return;
        }
      }

      if (e.key === 'Escape') {
        if (e.defaultPrevented || e.isComposing) return;
        if (
          document.querySelector(
            '.modal-backdrop, .tabbed-context-menu, .tabbed-popover-menu'
          )
        ) {
          return;
        }
        if (
          e.target instanceof HTMLElement &&
          e.target.closest('.tabbed-sidebar, .tabbed-resize-handle, .tabbed-divider-toggle')
        ) {
          return;
        }
        if (previewSelection) {
          e.preventDefault();
          clearPreviewSelection();
        } else if (showSearch) {
          e.preventDefault();
          setShowSearch(false);
          setSearchQuery('');
        } else if (showTypography || showExportMenu) {
          e.preventDefault();
          setShowTypography(false);
          setShowExportMenu(false);
        } else if (doubleClickToEdit && viewMode === 'edit') {
          e.preventDefault();
          editorRef.current?.blur();
          drawingStore.updateMarkdownSettings({ viewMode: 'read' });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleSaveToDisk,
    handlePrint,
    onOpenFilePicker,
    onClose,
    backHistory.length,
    forwardHistory.length,
    handleHistoryBack,
    handleHistoryForward,
    previewSelection,
    clearPreviewSelection,
    showSearch,
    showTypography,
    showExportMenu,
    doubleClickToEdit,
    viewMode,
  ]);

  // Active heading bookmark state
  const currentBookmarkTarget: MarkdownHeading | null = useMemo(() => {
    if (rendered.headings.length === 0) return null;
    if (activeHeadingId) {
      const match = rendered.headings.find((h) => h.id === activeHeadingId);
      if (match) return match;
    }
    return rendered.headings[0];
  }, [rendered.headings, activeHeadingId]);

  const isCurrentHeadingBookmarked = Boolean(
    currentBookmarkTarget && bookmarks.some((b) => b.headingId === currentBookmarkTarget.id)
  );

  const handleToggleCurrentBookmark = () => {
    if (!currentBookmarkTarget) return;
    drawingStore.toggleMarkdownBookmark({
      headingId: currentBookmarkTarget.id,
      title: currentBookmarkTarget.text,
      line: currentBookmarkTarget.line,
    });
  };

  const themeClass = isDarkMode ? 'md-theme-dark' : warmPaper ? 'md-theme-warm' : 'md-theme-light';
  const fontClass = `md-font-${fontFamily}`;

  return (
    <div className={`md-workspace-shell ${themeClass}`}>
      {/* Collapsible Left Sidebar */}
      {showSidebar && (
        <>
          <div
            className="md-sidebar-mobile-backdrop"
            onClick={() => setShowSidebar(false)}
          />
          <aside className="md-sidebar" aria-label="Markdown document sidebar">
            <div className="md-sidebar-header">
              <div className="md-sidebar-top-row">
                <button
                  type="button"
                  className="md-sidebar-doc-title"
                  title="Rename Markdown Document"
                  onClick={onRenameBoard}
                >
                  <Icon name="markdown" size={14} />
                  <span>{boardName}</span>
                </button>
                <button
                  type="button"
                  className="row-icon-btn"
                  title="Close Sidebar (Ctrl/⌘\)"
                  onClick={() => setShowSidebar(false)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="md-sidebar-tabs" role="tablist" aria-label="Markdown Sidebar View">
                <button
                  type="button"
                  role="tab"
                  aria-selected={sidebarTab === 'outline'}
                  className={`md-sidebar-tab ${sidebarTab === 'outline' ? 'active' : ''}`}
                  data-tooltip="Outline"
                  aria-label="Outline"
                  onClick={() => setSidebarTab('outline')}
                >
                  <Icon name="list" size={14} />
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sidebarTab === 'bookmarks'}
                  className={`md-sidebar-tab ${sidebarTab === 'bookmarks' ? 'active' : ''}`}
                  data-tooltip={bookmarks.length > 0 ? `Bookmarks (${bookmarks.length})` : 'Bookmarks'}
                  aria-label="Bookmarks"
                  onClick={() => setSidebarTab('bookmarks')}
                >
                  <Icon name="bookmark" size={14} />
                  {bookmarks.length > 0 && <span className="md-sidebar-tab-dot" aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sidebarTab === 'info'}
                  className={`md-sidebar-tab ${sidebarTab === 'info' ? 'active' : ''}`}
                  data-tooltip="Document Info"
                  aria-label="Document Info"
                  onClick={() => setSidebarTab('info')}
                >
                  <Icon name="about" size={14} />
                </button>
              </div>
              <div className="md-sidebar-active-label">
                {sidebarTab === 'outline'
                  ? 'Outline'
                  : sidebarTab === 'bookmarks'
                    ? `Bookmarks${bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}`
                    : 'Document Info'}
              </div>
            </div>

            <div className="md-sidebar-body">
              {sidebarTab === 'outline' && (
                rendered.headings.length === 0 ? (
                  <div className="md-sidebar-empty">
                    <strong>No Headings</strong>
                    <p>Add Markdown headings (<code># Heading</code>) to build an outline.</p>
                  </div>
                ) : (
                  <nav className="md-outline-tree" aria-label="Table of contents">
                    {rendered.headings.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        className={`md-outline-item md-outline-l${h.level} ${
                          activeHeadingId === h.id ? 'active' : ''
                        }`}
                        title={h.text}
                        onClick={() => {
                          jumpToHeading(h.id, true);
                          if (window.innerWidth < 760) setShowSidebar(false);
                        }}
                      >
                        <span className="md-outline-text">{h.text}</span>
                      </button>
                    ))}
                  </nav>
                )
              )}

              {sidebarTab === 'bookmarks' && (
                bookmarks.length === 0 ? (
                  <div className="md-sidebar-empty">
                    <strong>No Bookmarks</strong>
                    <p>Click the bookmark button in the toolbar to save the active heading.</p>
                  </div>
                ) : (
                  <div className="md-bookmark-list">
                    {bookmarks.map((bm) => (
                      <div key={bm.id} className="md-bookmark-row">
                        <button
                          type="button"
                          className="md-bookmark-jump"
                          onClick={() => {
                            jumpToHeading(bm.headingId, true);
                            if (window.innerWidth < 760) setShowSidebar(false);
                          }}
                        >
                          <Icon name="bookmarkFilled" size={12} className="md-bookmark-icon" />
                          <span className="md-bookmark-title">{bm.title}</span>
                          <span className="md-bookmark-line">L{bm.line}</span>
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn destructive"
                          title="Remove Bookmark"
                          onClick={() => drawingStore.deleteMarkdownBookmark(bm.id)}
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )
              )}

              {sidebarTab === 'info' && (
                <div className="md-info-panel">
                  <div className="md-info-grid">
                    <div className="md-info-stat">
                      <span className="md-info-stat-val">{rendered.stats.words.toLocaleString()}</span>
                      <span className="md-info-stat-lbl">Words</span>
                    </div>
                    <div className="md-info-stat">
                      <span className="md-info-stat-val">
                        {rendered.stats.readingTimeMinutes === 0
                          ? '<1 min'
                          : `${rendered.stats.readingTimeMinutes} min`}
                      </span>
                      <span className="md-info-stat-lbl">Read time</span>
                    </div>
                    <div className="md-info-stat">
                      <span className="md-info-stat-val">{rendered.stats.characters.toLocaleString()}</span>
                      <span className="md-info-stat-lbl">Characters</span>
                    </div>
                    <div className="md-info-stat">
                      <span className="md-info-stat-val">{rendered.stats.lines.toLocaleString()}</span>
                      <span className="md-info-stat-lbl">Lines</span>
                    </div>
                  </div>

                  <div className="md-info-section">
                    <div className="md-info-section-title">Structure</div>
                    <div className="md-info-kv"><span>Headings</span><strong>{rendered.stats.headings}</strong></div>
                    <div className="md-info-kv"><span>Code blocks</span><strong>{rendered.stats.codeBlocks}</strong></div>
                    <div className="md-info-kv"><span>Tables</span><strong>{rendered.stats.tables}</strong></div>
                    {rendered.stats.taskTotal > 0 && (
                      <div className="md-info-kv">
                        <span>Tasks</span>
                        <strong>
                          {rendered.stats.taskCompleted} / {rendered.stats.taskTotal}
                        </strong>
                      </div>
                    )}
                  </div>

                  {rendered.frontmatter.length > 0 && (
                    <div className="md-info-section">
                      <div className="md-info-section-title">YAML Frontmatter</div>
                      {rendered.frontmatter.map((entry, idx) => (
                        <div key={`${entry.key}-${idx}`} className="md-info-kv">
                          <span>{entry.key}</span>
                          <strong title={entry.value}>{entry.value}</strong>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="md-info-section">
                    <div className="md-info-section-title">Disk Sync</div>
                    {linkedFilePath || webHandle ? (
                      <>
                        <div className="md-info-path" title={linkedFilePath ?? webHandle?.name}>
                          {linkedFilePath ?? webHandle?.name}
                        </div>
                        <div className="md-info-sync-status">
                          <span className={`md-live-dot ${isWatchingDisk ? 'is-live' : ''}`} />
                          <span>
                            {hasUnsavedDiskEdits
                              ? 'Unsaved edits (Ctrl/⌘S to write)'
                              : isWatchingDisk
                                ? 'Live reload active'
                                : 'Linked file'}
                          </span>
                        </div>
                        <div className="md-info-sync-actions">
                          <button
                            type="button"
                            className="md-mini-pill-btn"
                            onClick={() => void handleSaveToDisk()}
                          >
                            Save to Disk
                          </button>
                          {(diskConflictContent !== null || webHandle) && (
                            <button
                              type="button"
                              className="md-mini-pill-btn"
                              onClick={() => void handleManualReloadFromDisk()}
                            >
                              Reload
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="md-info-sync-muted">
                        Saved locally in Tissue Box library. Press Ctrl/⌘S to save a `.md` file to disk.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Main Content Area */}
      <div className="md-workspace-main">
        {/* Top Floating Glass Capsule Toolbar */}
        <header className="md-toolbar-wrap">
          <div className="glass-capsule md-toolbar" role="toolbar" aria-label="Markdown toolbar">
            {/* Left Group */}
            <div className="md-tb-group">
              <button
                type="button"
                className={`md-tb-btn ${showSidebar ? 'active' : ''}`}
                title="Toggle Sidebar (Ctrl/⌘\)"
                aria-label="Toggle Sidebar"
                aria-pressed={showSidebar}
                onClick={() => setShowSidebar((v) => !v)}
              >
                <Icon name="sidebarLeft" size={16} />
              </button>

              <div className="md-tb-divider" />

              <button
                type="button"
                data-md-typography-trigger
                className={`md-tb-btn ${showTypography ? 'active' : ''}`}
                title="Typography & View Options"
                aria-label="Typography and View Options"
                aria-pressed={showTypography}
                onClick={() => {
                  setShowExportMenu(false);
                  setShowTypography((v) => !v);
                }}
              >
                <Icon name="typography" size={16} />
              </button>

              <button
                type="button"
                className={`md-tb-btn ${showSearch ? 'active' : ''}`}
                title="Find in Document (Ctrl/⌘F)"
                aria-label="Find in Document"
                onClick={() => {
                  setShowSearch((v) => {
                    const next = !v;
                    if (next) {
                      requestAnimationFrame(() => searchInputRef.current?.focus());
                    } else {
                      setSearchQuery('');
                    }
                    return next;
                  });
                }}
              >
                <Icon name="search" size={15} />
              </button>
            </div>

            {/* Center Segmented Mode Switcher: Read | Split | Edit (icon-only) */}
            <div className="md-mode-segmented" role="group" aria-label="Markdown view mode">
              {(
                [
                  { mode: 'read' as const, label: 'Read', icon: 'eye' as const, tip: 'Read View (Ctrl/⌘1)' },
                  { mode: 'split' as const, label: 'Split', icon: 'splitView' as const, tip: 'Split View (Ctrl/⌘2)' },
                  { mode: 'edit' as const, label: 'Edit', icon: 'editDoc' as const, tip: 'Edit View (Ctrl/⌘3)' },
                ] as const
              ).map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  className={`md-mode-btn ${viewMode === item.mode ? 'active' : ''}`}
                  aria-pressed={viewMode === item.mode}
                  aria-label={item.label}
                  title={item.tip}
                  onClick={() => drawingStore.updateMarkdownSettings({ viewMode: item.mode })}
                >
                  <Icon name={item.icon} size={14} />
                </button>
              ))}
            </div>

            {/* Right Group */}
            <div className="md-tb-group">
              <button
                type="button"
                className="md-tb-btn"
                disabled={backHistory.length === 0}
                title="Previous Heading (Ctrl/⌘[)"
                aria-label="Previous Heading"
                onClick={handleHistoryBack}
              >
                <Icon name="chevronLeft" size={15} />
              </button>
              <button
                type="button"
                className="md-tb-btn"
                disabled={forwardHistory.length === 0}
                title="Next Heading (Ctrl/⌘])"
                aria-label="Next Heading"
                onClick={handleHistoryForward}
              >
                <Icon name="chevronRight" size={15} />
              </button>

              <button
                type="button"
                className={`md-tb-btn ${isCurrentHeadingBookmarked ? 'active' : ''}`}
                disabled={!currentBookmarkTarget}
                title={
                  isCurrentHeadingBookmarked
                    ? 'Remove Bookmark for Current Heading'
                    : 'Bookmark Current Heading'
                }
                aria-label="Toggle Heading Bookmark"
                onClick={handleToggleCurrentBookmark}
              >
                <Icon name={isCurrentHeadingBookmarked ? 'bookmarkFilled' : 'bookmark'} size={15} />
              </button>

              <div className="md-tb-divider" />

              {/* Live Disk Sync / Save / Reload */}
              <button
                type="button"
                className={`md-tb-btn md-tb-save-btn ${hasUnsavedDiskEdits ? 'is-dirty' : ''}`}
                title={
                  hasDiskLink
                    ? hasUnsavedDiskEdits
                      ? 'Save Changes to Disk (Ctrl/⌘S)'
                      : 'Live Disk Sync Active — Save (Ctrl/⌘S)'
                    : 'Save .md File (Ctrl/⌘S)'
                }
                aria-label="Save Markdown"
                onClick={() => void handleSaveToDisk()}
              >
                {hasDiskLink && (
                  <span
                    className={`md-live-dot ${hasUnsavedDiskEdits ? 'is-dirty' : isWatchingDisk ? 'is-live' : ''}`}
                  />
                )}
                <Icon name="saveWB" size={15} />
              </button>

              {diskConflictContent !== null && (
                <button
                  type="button"
                  className="md-tb-btn is-alert"
                  title="File changed on disk — Click to reload"
                  aria-label="Reload from disk"
                  onClick={() => void handleManualReloadFromDisk()}
                >
                  <Icon name="refresh" size={15} />
                </button>
              )}

              {/* Save as PDF */}
              <button
                type="button"
                className="md-tb-chip-btn"
                disabled={isSavingPDF}
                title="Save or download document as a PDF"
                aria-label="Save as PDF"
                onClick={() => void handleSaveAsPDF()}
              >
                <Icon name="exportPDF" size={14} />
                <span className="md-tb-chip-label">
                  {isSavingPDF ? 'Saving…' : 'Save as PDF'}
                </span>
              </button>

              <button
                type="button"
                className="md-tb-btn"
                title="Print Document (Ctrl/⌘P)"
                aria-label="Print"
                onClick={() => void handlePrint()}
              >
                <Icon name="printer" size={15} />
              </button>

              {/* Export Dropdown */}
              <div className="md-popover-anchor">
                <button
                  type="button"
                  className={`md-tb-btn ${showExportMenu ? 'active' : ''}`}
                  title="Export Markdown (PDF, HTML, .md, .wb)"
                  aria-label="Export"
                  aria-expanded={showExportMenu}
                  onClick={() => {
                    setShowTypography(false);
                    setShowExportMenu((v) => !v);
                  }}
                >
                  <Icon name="upload" size={15} />
                </button>
                {showExportMenu && (
                  <div className="glass-surface md-popover md-export-menu">
                    <button
                      type="button"
                      disabled={isSavingPDF}
                      onClick={() => {
                        setShowExportMenu(false);
                        void handleSaveAsPDF();
                      }}
                    >
                      <Icon name="exportPDF" size={14} />
                      <span>Save as PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowExportMenu(false);
                        void import('../engine/markdownExport').then(({ exportMarkdownAsHTML }) =>
                          exportMarkdownAsHTML(buildExportOpts())
                        );
                      }}
                    >
                      <Icon name="htmlDoc" size={14} />
                      <span>Export HTML</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowExportMenu(false);
                        void import('../engine/markdownExport').then(({ exportMarkdownAsMD }) =>
                          exportMarkdownAsMD(mdDoc.source, boardName)
                        );
                      }}
                    >
                      <Icon name="markdown" size={14} />
                      <span>Export Markdown (.md)</span>
                    </button>
                    <div className="context-menu-divider" />
                    <button
                      type="button"
                      onClick={() => {
                        setShowExportMenu(false);
                        onExportWB();
                      }}
                    >
                      <Icon name="saveWB" size={14} />
                      <span>Tissue File (.wb)</span>
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="md-tb-btn"
                title={isStandaloneExternal ? 'Close Window (Ctrl/⌘W)' : 'Close to Library (Ctrl/⌘W)'}
                aria-label="Close"
                onClick={onClose}
              >
                <Icon name="close" size={15} />
              </button>
            </div>
          </div>

          {/* Floating Sub-Toolbars Overlay (Typography, Search, Conflict) — never pushes content down */}
          {(showTypography || showSearch || diskConflictContent !== null) && (
            <div className="md-subtoolbars-overlay">
              {/* Floating Typography Sub-Toolbar */}
              {showTypography && (
                <div
                  className="glass-capsule md-typography-bar"
                  role="toolbar"
                  aria-label="Typography and reading options"
                >
                  <div className="md-seg-control" role="group" aria-label="Reading theme">
                    <button
                      type="button"
                      className={!isDarkMode && !warmPaper ? 'active' : ''}
                      aria-pressed={!isDarkMode && !warmPaper}
                      onClick={() => {
                        drawingStore.setThemeMode('light');
                        drawingStore.updateMarkdownSettings({ warmPaper: false });
                      }}
                    >
                      Light
                    </button>
                    <button
                      type="button"
                      className={!isDarkMode && warmPaper ? 'active' : ''}
                      aria-pressed={!isDarkMode && warmPaper}
                      onClick={() => {
                        drawingStore.setThemeMode('light');
                        drawingStore.updateMarkdownSettings({ warmPaper: true });
                      }}
                    >
                      Warm
                    </button>
                    <button
                      type="button"
                      className={isDarkMode ? 'active' : ''}
                      aria-pressed={isDarkMode}
                      onClick={() => {
                        drawingStore.setThemeMode('dark');
                        drawingStore.updateMarkdownSettings({ warmPaper: false });
                      }}
                    >
                      Dark
                    </button>
                  </div>

                  <div className="md-tb-divider" />

                  <div className="md-seg-control" role="group" aria-label="Font family">
                    {(['sans', 'serif', 'mono'] as const).map((ff) => (
                      <button
                        key={ff}
                        type="button"
                        className={fontFamily === ff ? 'active' : ''}
                        onClick={() => drawingStore.updateMarkdownSettings({ fontFamily: ff })}
                      >
                        {ff === 'sans' ? 'Sans' : ff === 'serif' ? 'Serif' : 'Mono'}
                      </button>
                    ))}
                  </div>

                  <div className="md-tb-divider" />

                  <div className="md-size-stepper" aria-label="Font size">
                    <button
                      type="button"
                      disabled={fontSize <= 12}
                      title="Decrease font size"
                      onClick={() =>
                        drawingStore.updateMarkdownSettings({ fontSize: Math.max(12, fontSize - 1) })
                      }
                    >
                      A−
                    </button>
                    <span className="md-size-val">{fontSize}px</span>
                    <button
                      type="button"
                      disabled={fontSize >= 26}
                      title="Increase font size"
                      onClick={() =>
                        drawingStore.updateMarkdownSettings({ fontSize: Math.min(26, fontSize + 1) })
                      }
                    >
                      A+
                    </button>
                  </div>

                  <div className="md-tb-divider" />

                  <div className="md-seg-control" role="group" aria-label="Reading width">
                    {(['narrow', 'comfortable', 'wide'] as const).map((pw) => (
                      <button
                        key={pw}
                        type="button"
                        className={pageWidth === pw ? 'active' : ''}
                        aria-pressed={pageWidth === pw}
                        onClick={() => drawingStore.updateMarkdownSettings({ pageWidth: pw })}
                      >
                        {pw === 'narrow' ? 'Narrow' : pw === 'comfortable' ? 'Normal' : 'Wide'}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    className="md-tb-btn"
                    title="Hide Typography Bar (Esc)"
                    aria-label="Hide Typography Bar"
                    onClick={() => setShowTypography(false)}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              )}

              {/* Floating In-Document Search Bar */}
              {showSearch && (
                <div className="glass-capsule md-search-bar" role="search">
                  <Icon name="search" size={14} className="muted-icon" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    placeholder="Find in document…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        focusSearchMatch(e.shiftKey ? activeMatchIndex - 1 : activeMatchIndex + 1);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setShowSearch(false);
                        setSearchQuery('');
                      }
                    }}
                  />
                  <span className="md-search-count">
                    {searchQuery.trim()
                      ? searchMatchCount === 0
                        ? '0 / 0'
                        : `${activeMatchIndex + 1} / ${searchMatchCount}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="md-tb-btn"
                    disabled={searchMatchCount === 0}
                    title="Previous Match (Shift+Enter)"
                    onClick={() => focusSearchMatch(activeMatchIndex - 1)}
                  >
                    <Icon name="arrowUp" size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tb-btn"
                    disabled={searchMatchCount === 0}
                    title="Next Match (Enter)"
                    onClick={() => focusSearchMatch(activeMatchIndex + 1)}
                  >
                    <Icon name="arrowDown" size={13} />
                  </button>
                  <button
                    type="button"
                    className="md-tb-btn"
                    title="Close Search (Esc)"
                    onClick={() => {
                      setShowSearch(false);
                      setSearchQuery('');
                    }}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              )}

              {/* External Disk Modification Conflict Banner */}
              {diskConflictContent !== null && (
                <div className="glass-capsule md-conflict-banner" role="alert">
                  <span>File changed on disk while you have unsaved edits.</span>
                  <button
                    type="button"
                    className="accent-chip-btn"
                    onClick={() => void handleManualReloadFromDisk()}
                  >
                    Reload
                  </button>
                  <button
                    type="button"
                    className="md-mini-pill-btn"
                    onClick={() => setDiskConflictContent(null)}
                  >
                    Keep Mine
                  </button>
                </div>
              )}
            </div>
          )}
        </header>

        {/* Body Panes (Read / Split / Edit) */}
        <div
          ref={splitContainerRef}
          className={`md-panes-container mode-${viewMode}${isResizingSplit ? ' is-resizing' : ''}`}
        >
          {/* Editor Pane (Split & Edit) */}
          {(viewMode === 'split' || viewMode === 'edit') && (
            <section
              className="md-editor-pane"
              style={viewMode === 'split' ? { flexBasis: `${(splitRatio * 100).toFixed(2)}%` } : undefined}
              aria-label="Markdown editor"
            >
              {/* Compact Formatting Toolbar */}
              <div className="md-format-bar" role="toolbar" aria-label="Markdown formatting">
                <button
                  type="button"
                  title="Bold (Ctrl/⌘B)"
                  aria-label="Bold"
                  onClick={() => wrapSelection('**', '**', 'bold')}
                >
                  <Icon name="bold" size={13} />
                </button>
                <button
                  type="button"
                  title="Italic (Ctrl/⌘I)"
                  aria-label="Italic"
                  onClick={() => wrapSelection('*', '*', 'italic')}
                >
                  <Icon name="italic" size={13} />
                </button>
                <button
                  type="button"
                  title="Strikethrough"
                  aria-label="Strikethrough"
                  onClick={() => wrapSelection('~~', '~~', 'strike')}
                >
                  <Icon name="strikethrough" size={13} />
                </button>
                <button
                  type="button"
                  title="Inline Code (Ctrl/⌘E)"
                  aria-label="Inline Code"
                  onClick={() => wrapSelection('`', '`', 'code')}
                >
                  <Icon name="code" size={13} />
                </button>
                <span className="md-fmt-sep" />
                <button
                  type="button"
                  title="Heading"
                  aria-label="Heading"
                  onClick={() => prefixCurrentLine('## ')}
                >
                  <span className="md-fmt-text">H</span>
                </button>
                <button
                  type="button"
                  title="Link (Ctrl/⌘K)"
                  aria-label="Insert link"
                  onClick={() =>
                    applyEditorEdit((text, s, eIdx) => {
                      const sel = text.slice(s, eIdx) || 'link text';
                      const out = text.slice(0, s) + `[${sel}](https://)` + text.slice(eIdx);
                      const urlStart = s + sel.length + 3;
                      return { text: out, start: urlStart, end: urlStart + 8 };
                    })
                  }
                >
                  <Icon name="link" size={13} />
                </button>
                <button
                  type="button"
                  title="Bullet List"
                  aria-label="Bullet List"
                  onClick={() => prefixCurrentLine('- ')}
                >
                  <Icon name="list" size={13} />
                </button>
                <button
                  type="button"
                  title="Task List"
                  aria-label="Task List"
                  onClick={() => prefixCurrentLine('- [ ] ')}
                >
                  <Icon name="taskList" size={13} />
                </button>
                <button
                  type="button"
                  title="Blockquote"
                  aria-label="Blockquote"
                  onClick={() => prefixCurrentLine('> ')}
                >
                  <Icon name="quote" size={13} />
                </button>
                <span className="md-fmt-sep" />
                <button
                  type="button"
                  title="Code Block"
                  aria-label="Insert code block"
                  onClick={() => insertSnippet('```ts\n// code\n```\n', 6, 7)}
                >
                  <span className="md-fmt-text">{'{ }'}</span>
                </button>
                <button
                  type="button"
                  title="Table"
                  aria-label="Insert table"
                  onClick={() =>
                    insertSnippet(
                      '| Column 1 | Column 2 |\n| --- | --- |\n| Value 1 | Value 2 |\n',
                      2,
                      8
                    )
                  }
                >
                  <Icon name="table" size={13} />
                </button>
                <button
                  type="button"
                  title="LaTeX Math Block"
                  aria-label="Insert LaTeX math block"
                  onClick={() => insertSnippet('$$\nE = mc^2\n$$\n', 3, 8)}
                >
                  <Icon name="mathSigma" size={13} />
                </button>
                <button
                  type="button"
                  title="Mermaid Diagram"
                  aria-label="Insert Mermaid diagram"
                  onClick={() =>
                    insertSnippet('```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n', 11, 34)
                  }
                >
                  <Icon name="diagram" size={13} />
                </button>
              </div>

              <textarea
                ref={editorRef}
                className="md-editor-textarea"
                style={{ fontSize: `${Math.min(22, Math.max(12, fontSize - 1.5))}px` }}
                spellCheck
                value={mdDoc.source}
                placeholder="Start writing Markdown…"
                onChange={(e) => {
                  pushMarkdownUndo(mdDoc.source, e.target.selectionStart, e.target.selectionEnd);
                  drawingStore.updateMarkdownSource(e.target.value);
                }}
                onKeyDown={handleEditorKeyDown}
                onScroll={handleEditorScroll}
              />
            </section>
          )}

          {/* Resizable Split Divider */}
          {viewMode === 'split' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize editor and preview panes"
              title="Drag to resize (double-click to reset)"
              className="md-split-divider"
              onPointerDown={handleStartSplitResize}
              onDoubleClick={() => setSplitRatio(0.5)}
            />
          )}

          {/* Rendered Preview Pane (Read & Split) */}
          {(viewMode === 'read' || viewMode === 'split') && (
            <section
              ref={previewScrollRef}
              className="md-preview-pane"
              onScroll={handlePreviewScroll}
              onPointerDown={(e) => {
                const target = e.target as HTMLElement | null;
                if (target?.closest('.md-selection-popover, .dictionary-lookup-card')) return;
                if (e.button === 0 && target?.closest('.md-article')) {
                  isPointerSelectingPreviewRef.current = true;
                  setLookupCard(null);
                }
              }}
              onDoubleClick={(e) => {
                const target = e.target as HTMLElement | null;
                if (
                  target?.closest(
                    'a, button, input, textarea, select, summary, label, .md-copy-btn, .md-task-checkbox, .md-frontmatter-bar, .md-frontmatter-toggle, .md-selection-popover, .dictionary-lookup-card'
                  )
                ) {
                  return;
                }
                // When double-clicking a word inside the article, show the selection popup
                // (Copy · Look Up · Edit) instead of jumping straight into Edit mode.
                if (syncPreviewSelection()) {
                  return;
                }
                // Double-clicking empty space in Read mode switches to Edit view when enabled.
                if (!doubleClickToEdit || viewMode !== 'read') return;
                clearPreviewSelection();
                setLookupCard(null);
                drawingStore.updateMarkdownSettings({ viewMode: 'edit' });
                requestAnimationFrame(() => {
                  editorRef.current?.focus();
                });
              }}
              aria-label="Markdown preview"
            >
              <div
                className={`md-preview-column ${fontClass}`}
                style={{
                  maxWidth: `${WIDTH_MAX_PX[pageWidth]}px`,
                  fontSize: `${fontSize}px`,
                }}
              >
                {/* Collapsible YAML Frontmatter Bar */}
                {rendered.frontmatter.length > 0 && (
                  <div className="md-frontmatter-bar">
                    <button
                      type="button"
                      className="md-frontmatter-toggle"
                      aria-expanded={frontmatterOpen}
                      onClick={() => setFrontmatterOpen((v) => !v)}
                    >
                      <Icon
                        name={frontmatterOpen ? 'chevronDown' : 'chevronRight'}
                        size={12}
                      />
                      <span>Document Properties ({rendered.frontmatter.length})</span>
                    </button>
                    {frontmatterOpen && (
                      <div className="md-frontmatter-grid">
                        {rendered.frontmatter.map((entry, idx) => (
                          <div key={`${entry.key}-${idx}`} className="md-frontmatter-row">
                            <span className="md-frontmatter-key">{entry.key}</span>
                            <span className="md-frontmatter-val">{entry.value}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div
                  ref={previewArticleRef}
                  className="md-article"
                  onClick={handlePreviewClick}
                  dangerouslySetInnerHTML={{ __html: rendered.html }}
                />
              </div>
            </section>
          )}
        </div>

        {/* Transient Status Toast */}
        {statusToast && (
          <div className="glass-capsule md-status-toast" role="status" aria-live="polite">
            <Icon name="check" size={13} />
            <span>{statusToast}</span>
          </div>
        )}
      </div>

      {/* Floating Text Selection Action Bar for Markdown Read & Split Mode */}
      {previewSelection &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="toolbar"
            aria-label="Text selection actions"
            className="glass-capsule md-selection-popover"
            style={{
              left: previewSelection.left,
              top: previewSelection.top,
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={`md-sel-btn${didCopySelection ? ' is-copied' : ''}`}
              onClick={handleCopyPreviewSelection}
              title="Copy selected text"
              aria-label="Copy selected text"
            >
              <Icon name={didCopySelection ? 'check' : 'copy'} size={13} />
              <span>{didCopySelection ? 'Copied' : 'Copy'}</span>
            </button>

            {previewSelection.lookupTerm && (
              <button
                type="button"
                className="md-sel-btn"
                onClick={handleLookUpPreviewSelection}
                title={`Look Up “${previewSelection.lookupTerm}”`}
                aria-label={`Look Up ${previewSelection.lookupTerm}`}
              >
                <Icon name="book" size={13} />
                <span>Look Up</span>
              </button>
            )}

            {viewMode === 'read' && (
              <>
                <div className="md-sel-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="md-sel-btn"
                  onClick={handleEditFromPreviewSelection}
                  title="Edit Markdown"
                  aria-label="Switch to Edit mode"
                >
                  <Icon name="editDoc" size={13} />
                  <span>Edit</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="md-sel-dismiss"
              onClick={clearPreviewSelection}
              title="Dismiss selection"
              aria-label="Dismiss selection"
            >
              <Icon name="close" size={12} />
            </button>
          </div>,
          document.querySelector('.app-root') ?? document.body
        )}

      {/* On-demand Dictionary Look Up Card */}
      {lookupCard && (
        <DictionaryLookupPopover
          term={lookupCard.term}
          anchorRect={lookupCard.anchorRect}
          onClose={() => setLookupCard(null)}
        />
      )}
    </div>
  );
};
