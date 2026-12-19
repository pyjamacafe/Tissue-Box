import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardFolder, BoardMeta, ThemeMode, TrashEntry } from '../types/model';
import { Icon } from './Icons';
import { isExternalFileDrag, markDropEventHandled } from '../utils/fileDrop';
import { ConfirmModal, PromptModal } from './Modals';
import { DownloadAppModal } from './DownloadAppModal';
import { isDesktopApp } from '../utils/desktopBridge';
import {
  dismissPrivacyBannerForVersion,
  shouldShowPrivacyBanner,
} from '../utils/appDownloads';
import {
  boardKindLabel,
  defaultSortDirection,
  groupBoardsByFolderForListView,
  isValidBoardSortColumn,
  sortBoardsForLibrary,
  type BoardSortColumn,
  type BoardSortDirection,
} from '../utils/boardListSort';
import {
  clampFinderColumnWidth,
  FINDER_COLUMN_SPECS,
  FINDER_COLUMN_WIDTHS_STORAGE_KEY,
  loadFinderColumnWidths,
  sanitizeFinderColumnWidths,
  saveFinderColumnWidths,
  type FinderColumnWidths,
  type ResizableFinderColumn,
} from '../utils/finderListColumns';
import {
  clickFinderItem,
  emptyFinderSelection,
  moveFinderSelection,
  orderedSelectedFinderIds,
  pruneFinderSelection,
  selectAllFinderItems,
  selectSingleFinderItem,
  type FinderListSelectionState,
} from '../utils/finderListSelection';

import {
  isValidLibraryViewMode,
  type LibraryViewMode,
} from '../utils/tabbedSidebar';

type SidebarSection =
  | { kind: 'all' }
  | { kind: 'recents' }
  | { kind: 'trash' }
  | { kind: 'folder'; id: string };

type ViewMode = LibraryViewMode;

interface WelcomeScreenProps {
  boards: BoardMeta[];
  folders: BoardFolder[];
  trashedBoards: TrashEntry[];
  thumbnails: Record<string, string>;
  viewMode?: LibraryViewMode;
  onChangeViewMode?: (mode: LibraryViewMode) => void;
  themeMode: ThemeMode;
  onCycleThemeMode: () => void;
  onCreateBoard: (folderId?: string) => void;
  onCreateMarkdown: (folderId?: string) => void;
  onOpenBoard: (id: string) => void;
  onOpenWBFile: () => void;
  onDropFiles: (dataTransfer: DataTransfer, folderId?: string) => void;
  onRenameBoard: (id: string, name: string) => void;
  onTogglePinBoard: (id: string) => void;
  onMoveBoardToFolder: (boardId: string, folderId: string | null) => void;
  onExportBoardPNG: (id: string) => void;
  onExportBoardJPEG: (id: string) => void;
  onExportBoardPDF: (id: string) => void;
  onExportBoardScenesPDF: (id: string) => void;
  onExportBoardMarkdown: (id: string) => void;
  onExportBoardHTML: (id: string) => void;
  onExportBoardWB: (id: string) => void;
  onTrashBoard: (id: string) => void;
  onRestoreTrash: (trashId: string) => void;
  onPermanentDeleteTrash: (trashId: string) => void;
  onEmptyTrash: () => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (id: string) => void;
  onShowHelp: () => void;
  onShowAbout: () => void;
  onShowSettings: () => void;
}

const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const shortTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
});
const fullDateTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
});

let cachedDayBounds: { startToday: number; startYesterday: number; expiresAt: number } | null = null;
function getDayBoundaries(nowMs: number): { startToday: number; startYesterday: number } {
  if (cachedDayBounds && nowMs >= cachedDayBounds.startToday && nowMs < cachedDayBounds.expiresAt) {
    return cachedDayBounds;
  }
  const now = new Date(nowMs);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  cachedDayBounds = {
    startToday,
    startYesterday,
    expiresAt: startToday + 86_400_000,
  };
  return cachedDayBounds;
}

function formatRelativeDate(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return shortDateFormatter.format(ts);
}

function formatFinderDate(ts: number): string {
  const { startToday, startYesterday } = getDayBoundaries(Date.now());
  const timeStr = shortTimeFormatter.format(ts);
  if (ts >= startToday) return `Today, ${timeStr}`;
  if (ts >= startYesterday) return `Yesterday, ${timeStr}`;
  return `${shortDateFormatter.format(ts)}, ${timeStr}`;
}

function formatFullDateTime(ts: number): string {
  return fullDateTimeFormatter.format(ts);
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = (props) => {
  const [section, setSection] = useState<SidebarSection>({ kind: 'recents' });
  const [internalViewMode, setInternalViewMode] = useState<ViewMode>(() => {
    const raw = localStorage.getItem('tissuebox.viewMode');
    return isValidLibraryViewMode(raw) ? raw : 'list';
  });
  const viewMode: ViewMode = props.viewMode ?? internalViewMode;
  const setViewMode = (next: ViewMode) => {
    setInternalViewMode(next);
    props.onChangeViewMode?.(next);
  };
  const [sortColumn, setSortColumn] = useState<BoardSortColumn>(() => {
    const saved = localStorage.getItem('tissuebox.sortMode');
    if (saved === 'folder') return 'name';
    return isValidBoardSortColumn(saved) ? saved : 'modified';
  });
  const [sortDirection, setSortDirection] = useState<BoardSortDirection>(() => {
    const savedDir = localStorage.getItem('tissuebox.sortDir');
    if (savedDir === 'asc' || savedDir === 'desc') return savedDir;
    const savedCol = localStorage.getItem('tissuebox.sortMode');
    return defaultSortDirection(isValidBoardSortColumn(savedCol) ? savedCol : 'modified');
  });
  const [searchText, setSearchText] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [renameFolder, setRenameFolder] = useState<BoardFolder | null>(null);
  const [renameBoard, setRenameBoard] = useState<BoardMeta | null>(null);
  const [inlineRenameId, setInlineRenameId] = useState<string | null>(null);
  const [inlineRenameText, setInlineRenameText] = useState('');
  const [showEmptyTrashConfirm, setShowEmptyTrashConfirm] = useState(false);
  const [permDeleteEntry, setPermDeleteEntry] = useState<TrashEntry | null>(null);
  const [showDownloadApp, setShowDownloadApp] = useState(false);
  const [showPrivacyBanner, setShowPrivacyBanner] = useState<boolean>(() =>
    shouldShowPrivacyBanner(__APP_VERSION__, isDesktopApp())
  );
  const [contextMenu, setContextMenu] = useState<{
    boards: BoardMeta[];
    primary: BoardMeta;
    x: number;
    y: number;
  } | null>(null);
  const [trashContextMenu, setTrashContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<{
    folder: BoardFolder;
    x: number;
    y: number;
  } | null>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<'folder' | 'export' | null>(null);
  const [newMenuAnchor, setNewMenuAnchor] = useState<'titlebar' | 'empty' | null>(null);
  const [draggedBoardIds, setDraggedBoardIds] = useState<string[]>([]);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [undoToast, setUndoToast] = useState<{ message: string; trashIds: string[] } | null>(null);
  const [listSelection, setListSelection] = useState<FinderListSelectionState>(() =>
    emptyFinderSelection()
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('tissuebox.welcomeSidebarCollapsed.v1') === '1';
    } catch {
      return false;
    }
  });
  const [columnWidths, setColumnWidths] = useState<FinderColumnWidths>(() => loadFinderColumnWidths());
  const [resizingColumn, setResizingColumn] = useState<ResizableFinderColumn | null>(null);
  const [collapsedListFolders, setCollapsedListFolders] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('tissuebox.finderCollapsedFolders.v1');
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
    } catch {
      return new Set();
    }
  });

  const searchRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const openClickTimerRef = useRef<{ id: string; timer: number } | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  const cancelPendingOpen = () => {
    if (openClickTimerRef.current) {
      window.clearTimeout(openClickTimerRef.current.timer);
      openClickTimerRef.current = null;
    }
  };

  const startInlineRename = (board: BoardMeta) => {
    cancelPendingOpen();
    setInlineRenameId(board.id);
    setInlineRenameText(board.name);
  };

  const commitInlineRename = (boardId: string) => {
    const trimmed = inlineRenameText.trim();
    if (trimmed) props.onRenameBoard(boardId, trimmed);
    setInlineRenameId(null);
  };

  const handleBoardCardClick = (board: BoardMeta) => {
    if (inlineRenameId === board.id) return;
    if (openClickTimerRef.current && openClickTimerRef.current.id === board.id) {
      startInlineRename(board);
      return;
    }
    cancelPendingOpen();
    const timer = window.setTimeout(() => {
      openClickTimerRef.current = null;
      props.onOpenBoard(board.id);
    }, 230);
    openClickTimerRef.current = { id: board.id, timer };
  };

  useEffect(() => {
    localStorage.setItem('tissuebox.viewMode', viewMode);
  }, [viewMode]);

  useEffect(() => {
    localStorage.setItem('tissuebox.sortMode', sortColumn);
  }, [sortColumn]);

  useEffect(() => {
    localStorage.setItem('tissuebox.sortDir', sortDirection);
  }, [sortDirection]);

  useEffect(() => {
    try {
      localStorage.setItem('tissuebox.welcomeSidebarCollapsed.v1', sidebarCollapsed ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }, [sidebarCollapsed]);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 430px)').matches) {
      setSidebarOpen((v) => !v);
    } else {
      setSidebarCollapsed((v) => !v);
    }
  };

  useEffect(() => {
    if (resizingColumn !== null) return;
    saveFinderColumnWidths(columnWidths);
  }, [columnWidths, resizingColumn]);

  useEffect(() => {
    try {
      localStorage.setItem(
        'tissuebox.finderCollapsedFolders.v1',
        JSON.stringify(Array.from(collapsedListFolders))
      );
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [collapsedListFolders]);

  const toggleListFolderCollapsed = (groupKey: string) => {
    setCollapsedListFolders((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  // Synchronize Finder list column widths across open windows / tabs / instances
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === FINDER_COLUMN_WIDTHS_STORAGE_KEY && e.newValue) {
        try {
          setColumnWidths(sanitizeFinderColumnWidths(JSON.parse(e.newValue)));
        } catch {
          // Ignore malformed external payload
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
    };
  }, []);

  const startColumnResize = (col: ResizableFinderColumn, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    resizeCleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = columnWidths[col];
    setResizingColumn(col);
    document.body.classList.add('is-col-resizing');

    const onPointerMove = (moveEvent: PointerEvent) => {
      const next = clampFinderColumnWidth(col, startWidth + (moveEvent.clientX - startX));
      setColumnWidths((prev) => (prev[col] === next ? prev : { ...prev, [col]: next }));
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      document.body.classList.remove('is-col-resizing');
      setResizingColumn(null);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const resetColumnWidth = (col: ResizableFinderColumn, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const def = FINDER_COLUMN_SPECS[col].defaultWidth;
    setColumnWidths((prev) => (prev[col] === def ? prev : { ...prev, [col]: def }));
  };

  const handleSortColumnClick = (column: BoardSortColumn) => {
    if (sortColumn === column) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortColumn(column);
      setSortDirection(defaultSortDirection(column));
    }
  };

  const uniqueBoards = useMemo(() => {
    const seen = new Set<string>();
    const out: BoardMeta[] = [];
    for (const b of props.boards) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      out.push(b);
    }
    return out;
  }, [props.boards]);

  const recentBoards = useMemo(() => {
    const cutoff = Date.now() - 30 * 86_400_000;
    // Strictly show only boards in Tissue Box that have been recently opened
    const opened = uniqueBoards
      .filter((b) => typeof b.lastOpened === 'number' && b.lastOpened > 0)
      .sort((a, b) => {
        const diff = (b.lastOpened ?? 0) - (a.lastOpened ?? 0);
        if (diff !== 0) return diff;
        return b.modified - a.modified;
      });
    const withinWindow = opened.filter((b) => (b.lastOpened ?? 0) >= cutoff);
    return (withinWindow.length > 0 ? withinWindow : opened).slice(0, 24);
  }, [uniqueBoards]);

  const folderNameByBoardId = useMemo(() => {
    const map = new Map<string, string>();
    for (const folder of props.folders) {
      for (const bid of folder.boardIds) {
        if (!map.has(bid)) map.set(bid, folder.name);
      }
    }
    return map;
  }, [props.folders]);

  const filteredUnsortedBoards = useMemo(() => {
    let list = uniqueBoards;
    if (section.kind === 'recents') {
      list = recentBoards;
    } else if (section.kind === 'folder') {
      const folder = props.folders.find((f) => f.id === section.id);
      const idSet = new Set(folder?.boardIds ?? []);
      list = list.filter((b) => idSet.has(b.id));
    }

    const q = searchText.trim().toLowerCase();
    if (q) {
      list = list.filter((b) => b.name.toLowerCase().includes(q));
    }
    return list;
  }, [uniqueBoards, props.folders, recentBoards, section, searchText]);

  // Skip flat sorting in List view (which sorts per folder group below) to avoid double-sorting.
  const filteredBoards = useMemo(() => {
    if (viewMode === 'list') return filteredUnsortedBoards;
    return sortBoardsForLibrary(
      filteredUnsortedBoards,
      folderNameByBoardId,
      sortColumn,
      sortDirection,
      section.kind === 'recents'
    );
  }, [
    viewMode,
    filteredUnsortedBoards,
    folderNameByBoardId,
    sortColumn,
    sortDirection,
    section.kind,
  ]);

  const groupedListBoards = useMemo(
    () =>
      viewMode === 'list'
        ? groupBoardsByFolderForListView(
            filteredUnsortedBoards,
            props.folders,
            sortColumn,
            sortDirection,
            section.kind === 'recents'
          )
        : [],
    [viewMode, filteredUnsortedBoards, props.folders, sortColumn, sortDirection, section.kind]
  );

  const visibleListBoards = useMemo(() => {
    const out: BoardMeta[] = [];
    for (const group of groupedListBoards) {
      if (collapsedListFolders.has(group.key)) continue;
      for (const b of group.boards) out.push(b);
    }
    return out;
  }, [groupedListBoards, collapsedListFolders]);

  const visibleListBoardIds = useMemo(
    () => visibleListBoards.map((b) => b.id),
    [visibleListBoards]
  );

  const boardById = useMemo(() => {
    const map = new Map<string, BoardMeta>();
    for (const b of uniqueBoards) map.set(b.id, b);
    return map;
  }, [uniqueBoards]);

  useEffect(() => {
    setListSelection(emptyFinderSelection());
  }, [section, viewMode]);

  useEffect(() => {
    const validIds = new Set(visibleListBoardIds);
    setListSelection((prev) => pruneFinderSelection(prev, validIds));
  }, [visibleListBoardIds]);

  const sectionTitle =
    section.kind === 'all'
      ? 'All Tissues'
      : section.kind === 'recents'
      ? 'Recents'
      : section.kind === 'trash'
      ? 'Recently Deleted'
      : props.folders.find((f) => f.id === section.id)?.name ?? 'Folder';

  const selectedListCount =
    viewMode === 'list' && section.kind !== 'trash' ? listSelection.selectedIds.size : 0;

  const countLabel =
    section.kind === 'trash'
      ? `${props.trashedBoards.length} ${props.trashedBoards.length === 1 ? 'item' : 'items'} · Kept 30 days`
      : `${filteredBoards.length} ${filteredBoards.length === 1 ? 'tissue' : 'tissues'}${
          selectedListCount > 1 ? ` · ${selectedListCount} selected` : ''
        }`;

  const closeContextMenu = () => {
    setContextMenu(null);
    setTrashContextMenu(null);
    setFolderContextMenu(null);
    setActiveSubmenu(null);
    setNewMenuAnchor(null);
  };

  const openBoardContextMenu = (
    primary: BoardMeta,
    clientX: number,
    clientY: number,
    boards: BoardMeta[] = [primary]
  ) => {
    const targetBoards = boards.length > 0 ? boards : [primary];
    const menuW = 220;
    const menuH = targetBoards.length > 1 ? 190 : 265;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const x = Math.max(10, Math.min(clientX, vw - menuW - 10));
    const y = Math.max(10, Math.min(clientY, vh - menuH - 10));
    setTrashContextMenu(null);
    setFolderContextMenu(null);
    setActiveSubmenu(null);
    setNewMenuAnchor(null);
    setContextMenu({ boards: targetBoards, primary, x, y });
  };

  const openFolderContextMenu = (folder: BoardFolder, clientX: number, clientY: number) => {
    const menuW = 200;
    const menuH = 92;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    setContextMenu(null);
    setTrashContextMenu(null);
    setActiveSubmenu(null);
    setNewMenuAnchor(null);
    setFolderContextMenu({
      folder,
      x: Math.max(10, Math.min(clientX, vw - menuW - 10)),
      y: Math.max(10, Math.min(clientY, vh - menuH - 10)),
    });
  };

  const isMacPlatform =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

  const renderNewDropdownMenu = (anchor: 'titlebar' | 'empty') => {
    const isOpen = newMenuAnchor === anchor;
    const folderId = section.kind === 'folder' ? section.id : undefined;
    return (
      <div className="new-menu-wrap" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="primary-pill-btn"
          title={`New (${isMacPlatform ? '⌘N Tissue · ⇧⌘N Markdown' : 'Ctrl+N Tissue · Ctrl+Shift+N Markdown'})`}
          aria-haspopup="menu"
          aria-expanded={isOpen}
          onClick={() => {
            setContextMenu(null);
            setTrashContextMenu(null);
            setFolderContextMenu(null);
            setActiveSubmenu(null);
            setNewMenuAnchor((cur) => (cur === anchor ? null : anchor));
          }}
        >
          <Icon name="plus" size={anchor === 'titlebar' ? 15 : 14} />
          <span>New</span>
          <Icon name="chevronDown" size={12} className={`new-menu-chevron${isOpen ? ' open' : ''}`} />
        </button>
        {isOpen && (
          <div className="glass-surface card-dropdown new-menu-dropdown" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setNewMenuAnchor(null);
                props.onCreateBoard(folderId);
              }}
            >
              <Icon name="pen" size={14} />
              <span className="menu-item-label">Tissue</span>
              <span className="new-menu-shortcut">{isMacPlatform ? '⌘N' : 'Ctrl+N'}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setNewMenuAnchor(null);
                props.onCreateMarkdown(folderId);
              }}
            >
              <Icon name="markdown" size={14} />
              <span className="menu-item-label">Markdown</span>
              <span className="new-menu-shortcut">{isMacPlatform ? '⇧⌘N' : 'Ctrl+⇧N'}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  const handleTrashBoardsWithToast = (boards: BoardMeta[]) => {
    if (boards.length === 0) return;
    closeContextMenu();
    for (const b of boards) {
      props.onTrashBoard(b.id);
    }
    setListSelection(emptyFinderSelection());
    const message =
      boards.length === 1
        ? `Moved “${boards[0].name}” to Trash`
        : `Moved ${boards.length} items to Trash`;
    setUndoToast({ message, trashIds: boards.map((b) => b.id) });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setUndoToast(null), 5000);
  };

  const handleTrashWithToast = (board: BoardMeta) => {
    handleTrashBoardsWithToast([board]);
  };

  const handleBulkPinToggle = (boards: BoardMeta[]) => {
    if (boards.length === 0) return;
    const allPinned = boards.every((b) => b.isPinned);
    for (const b of boards) {
      if (allPinned ? b.isPinned : !b.isPinned) {
        props.onTogglePinBoard(b.id);
      }
    }
    closeContextMenu();
  };

  const handleBulkMoveToFolder = (boards: BoardMeta[], folderId: string | null) => {
    for (const b of boards) {
      props.onMoveBoardToFolder(b.id, folderId);
    }
    closeContextMenu();
  };

  const scrollFinderRowIntoView = (id: string | null) => {
    if (!id || typeof document === 'undefined') return;
    window.requestAnimationFrame(() => {
      const el = document.querySelector(`[data-finder-row-id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ block: 'nearest' });
    });
  };

  // Welcome keyboard shortcuts (Ctrl/Cmd+N, Ctrl/Cmd+Shift+N, Ctrl/Cmd+F, Ctrl/Cmd+O, Esc, Finder list navigation)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditableTarget =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (e.shiftKey) {
          props.onCreateMarkdown(section.kind === 'folder' ? section.id : undefined);
        } else {
          props.onCreateBoard(section.kind === 'folder' ? section.id : undefined);
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        props.onOpenWBFile();
        return;
      }
      if (e.key === 'Escape') {
        if (contextMenu || trashContextMenu || folderContextMenu || newMenuAnchor) {
          closeContextMenu();
        } else if (listSelection.selectedIds.size > 0) {
          setListSelection(emptyFinderSelection());
        } else if (searchText) {
          setSearchText('');
        }
        return;
      }

      const modalOpen =
        showNewFolder ||
        renameFolder !== null ||
        renameBoard !== null ||
        showEmptyTrashConfirm ||
        permDeleteEntry !== null ||
        showDownloadApp ||
        inlineRenameId !== null;

      if (
        isEditableTarget ||
        modalOpen ||
        viewMode !== 'list' ||
        section.kind === 'trash' ||
        visibleListBoardIds.length === 0
      ) {
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir: -1 | 1 = e.key === 'ArrowDown' ? 1 : -1;
        const next = moveFinderSelection(listSelection, dir, e.shiftKey, visibleListBoardIds);
        setListSelection(next);
        scrollFinderRowIntoView(next.cursorId);
        return;
      }

      if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
        const selected = orderedSelectedFinderIds(listSelection, visibleListBoardIds);
        if (selected.length === 1) {
          const board = boardById.get(selected[0]);
          if (board) {
            e.preventDefault();
            closeContextMenu();
            startInlineRename(board);
          }
        }
        return;
      }

      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setListSelection(selectAllFinderItems(visibleListBoardIds));
        return;
      }

      if (
        (mod && (e.key === 'Backspace' || e.key === 'Delete')) ||
        (!mod && !e.shiftKey && !e.altKey && e.key === 'Delete')
      ) {
        const selectedIds = orderedSelectedFinderIds(listSelection, visibleListBoardIds);
        if (selectedIds.length > 0) {
          e.preventDefault();
          const boards = selectedIds
            .map((id) => boardById.get(id))
            .filter((b): b is BoardMeta => b !== undefined);
          handleTrashBoardsWithToast(boards);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    section,
    viewMode,
    contextMenu,
    trashContextMenu,
    folderContextMenu,
    newMenuAnchor,
    searchText,
    listSelection,
    visibleListBoardIds,
    boardById,
    showNewFolder,
    renameFolder,
    renameBoard,
    showEmptyTrashConfirm,
    permDeleteEntry,
    showDownloadApp,
    inlineRenameId,
  ]);

  return (
    <div
      className="welcome-shell"
      onClick={closeContextMenu}
      onContextMenu={closeContextMenu}
      onDragOver={(e) => {
        if (isExternalFileDrag(e.dataTransfer)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => {
        if (!isExternalFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        markDropEventHandled(e.nativeEvent);
        setDropTargetKey(null);
        const activeFolderId = section.kind === 'folder' ? section.id : undefined;
        props.onDropFiles(e.dataTransfer, activeFolderId);
      }}
    >
      {/* Sidebar */}
      <aside
        className={`welcome-sidebar${sidebarOpen ? ' open' : ''}${sidebarCollapsed ? ' collapsed' : ''}`}
        aria-hidden={sidebarCollapsed || undefined}
        data-tour-id="welcome-sidebar"
      >
        <div className="sidebar-brand">
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="CafeScribble" className="sidebar-logo" />
          <span className="sidebar-title">CafeScribble</span>
        </div>

        <div className="sidebar-scroll">
          <div className="sidebar-section-label">Library</div>
          <button
            type="button"
            className={`sidebar-row ${section.kind === 'recents' ? 'active' : ''}`}
            onClick={() => {
              setSection({ kind: 'recents' });
              setSidebarOpen(false);
            }}
          >
            <Icon name="clock" size={15} />
            <span className="sidebar-row-label">Recents</span>
            <span className="sidebar-count">{recentBoards.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-row ${section.kind === 'all' ? 'active' : ''} ${
              dropTargetKey === 'all' ? 'drop-target' : ''
            }`}
            onClick={() => {
              setSection({ kind: 'all' });
              setSidebarOpen(false);
            }}
            onDragOver={(e) => {
              if (draggedBoardIds.length > 0) {
                e.preventDefault();
                setDropTargetKey('all');
              } else if (isExternalFileDrag(e.dataTransfer)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                setDropTargetKey('all');
              }
            }}
            onDragLeave={() => setDropTargetKey(null)}
            onDrop={(e) => {
              if (isExternalFileDrag(e.dataTransfer)) {
                e.preventDefault();
                e.stopPropagation();
                markDropEventHandled(e.nativeEvent);
                setDropTargetKey(null);
                props.onDropFiles(e.dataTransfer, undefined);
                return;
              }
              for (const id of draggedBoardIds) props.onMoveBoardToFolder(id, null);
              setDraggedBoardIds([]);
              setDropTargetKey(null);
            }}
          >
            <Icon name="thumbnails" size={15} />
            <span className="sidebar-row-label">All Tissues</span>
            <span className="sidebar-count">{uniqueBoards.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-row ${section.kind === 'trash' ? 'active' : ''}`}
            onClick={() => {
              setSection({ kind: 'trash' });
              setSidebarOpen(false);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setContextMenu(null);
              setFolderContextMenu(null);
              setActiveSubmenu(null);
              setNewMenuAnchor(null);
              const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
              const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
              setTrashContextMenu({
                x: Math.max(10, Math.min(e.clientX, vw - 220)),
                y: Math.max(10, Math.min(e.clientY, vh - 60)),
              });
            }}
          >
            <Icon name="trash" size={15} />
            <span className="sidebar-row-label">Recently Deleted</span>
            <span className="sidebar-count">{props.trashedBoards.length}</span>
          </button>

          <div className="sidebar-folders-header">
            <span className="sidebar-section-label">Folders</span>
            <button
              type="button"
              className="mini-icon-btn"
              title="New Folder"
              onClick={() => setShowNewFolder(true)}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>

          {props.folders.length === 0 ? (
            <div className="sidebar-empty-folders">No folders yet</div>
          ) : (
            props.folders.map((folder) => {
              const active = section.kind === 'folder' && section.id === folder.id;
              return (
                <button
                  key={folder.id}
                  type="button"
                  className={`sidebar-row folder-row ${active ? 'active' : ''} ${
                    dropTargetKey === folder.id ? 'drop-target' : ''
                  }`}
                  onClick={() => {
                    setSection({ kind: 'folder', id: folder.id });
                    setSidebarOpen(false);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openFolderContextMenu(folder, e.clientX, e.clientY);
                  }}
                  onDragOver={(e) => {
                    if (draggedBoardIds.length > 0) {
                      e.preventDefault();
                      setDropTargetKey(folder.id);
                    } else if (isExternalFileDrag(e.dataTransfer)) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'copy';
                      setDropTargetKey(folder.id);
                    }
                  }}
                  onDragLeave={() => setDropTargetKey(null)}
                  onDrop={(e) => {
                    if (isExternalFileDrag(e.dataTransfer)) {
                      e.preventDefault();
                      e.stopPropagation();
                      markDropEventHandled(e.nativeEvent);
                      setDropTargetKey(null);
                      props.onDropFiles(e.dataTransfer, folder.id);
                      return;
                    }
                    for (const id of draggedBoardIds) props.onMoveBoardToFolder(id, folder.id);
                    setDraggedBoardIds([]);
                    setDropTargetKey(null);
                  }}
                >
                  <Icon name="folder" size={15} className="folder-icon" />
                  <span className="sidebar-row-label">{folder.name}</span>
                  <span className="sidebar-count">{folder.boardIds.length}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-footer-btn sidebar-footer-btn-full"
            title="Global Settings, Defaults & Backup"
            onClick={props.onShowSettings}
          >
            <Icon name="settings" size={16} />
            <span>Settings</span>
          </button>
          <div className="sidebar-footer-meta-row">
            <span className="sidebar-version">v{__APP_VERSION__}</span>
            <div className="sidebar-footer-icon-group">
              {!isDesktopApp() && (
                <button
                  type="button"
                  className="sidebar-footer-icon-btn"
                  title="Download App (macOS, Windows, Linux, iPadOS)"
                  aria-label="Download App"
                  onClick={() => setShowDownloadApp(true)}
                >
                  <Icon name="download" size={16} />
                </button>
              )}
              <button
                type="button"
                className="sidebar-footer-icon-btn"
                title="Help & Shortcuts"
                aria-label="Help & Shortcuts"
                onClick={props.onShowHelp}
              >
                <Icon name="help" size={16} />
              </button>
              <button
                type="button"
                className="sidebar-footer-icon-btn"
                title="About CafeScribble"
                aria-label="About CafeScribble"
                onClick={props.onShowAbout}
              >
                <Icon name="about" size={16} />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="welcome-main" data-tour-id="welcome-content">
        <header className="welcome-titlebar">
          <div className="titlebar-left">
            <button
              type="button"
              className={`titlebar-icon-btn sidebar-collapse-btn${!sidebarCollapsed ? ' active' : ''}`}
              title={sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'}
              aria-label={sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'}
              aria-expanded={!sidebarCollapsed}
              onClick={handleToggleSidebar}
            >
              <Icon name="sidebarLeft" size={17} />
            </button>
            <div>
              <h1 className="welcome-heading">{sectionTitle}</h1>
              <div className="welcome-subtitle">{countLabel}</div>
            </div>
          </div>

          <div className="titlebar-actions">
            {section.kind !== 'trash' ? (
              <>
                <div className="search-field">
                  <Icon name="search" size={15} className="muted-icon" />
                  <input
                    ref={searchRef}
                    type="search"
                    placeholder="Search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                  />
                </div>
                {renderNewDropdownMenu('titlebar')}
                <button
                  type="button"
                  className="secondary-pill-btn"
                  title="Open .wb, .pdf, or .md File (Ctrl/⌘O)"
                  aria-label="Open .wb, .pdf, or .md File"
                  onClick={props.onOpenWBFile}
                >
                  <Icon name="openFile" size={15} />
                  <span>Open</span>
                </button>
                <select
                  className="sort-select"
                  value={sortColumn}
                  aria-label="Sort tissues"
                  onChange={(e) => {
                    const col = e.target.value as BoardSortColumn;
                    setSortColumn(col);
                    setSortDirection(defaultSortDirection(col));
                  }}
                >
                  <option value="modified">Date Modified</option>
                  <option value="created">Date Created</option>
                  <option value="name">Name</option>
                  <option value="kind">Kind</option>
                </select>
                <div className="view-mode-segmented" role="group" aria-label="Library view mode">
                  <button
                    type="button"
                    className={`view-mode-seg-btn${viewMode === 'thumbnails' ? ' active' : ''}`}
                    aria-pressed={viewMode === 'thumbnails'}
                    title="Grid View"
                    aria-label="Grid View"
                    onClick={() => setViewMode('thumbnails')}
                  >
                    <Icon name="thumbnails" size={15} />
                  </button>
                  <button
                    type="button"
                    className={`view-mode-seg-btn${viewMode === 'list' ? ' active' : ''}`}
                    aria-pressed={viewMode === 'list'}
                    title="List View"
                    aria-label="List View"
                    onClick={() => setViewMode('list')}
                  >
                    <Icon name="list" size={15} />
                  </button>
                  <button
                    type="button"
                    className={`view-mode-seg-btn${viewMode === 'tabbed' ? ' active' : ''}`}
                    aria-pressed={viewMode === 'tabbed'}
                    title="Tabbed View"
                    aria-label="Tabbed View"
                    onClick={() => setViewMode('tabbed')}
                  >
                    <Icon name="sidebarLeft" size={15} />
                  </button>
                </div>
              </>
            ) : (
              props.trashedBoards.length > 0 && (
                <button
                  type="button"
                  className="danger-pill-btn"
                  onClick={() => setShowEmptyTrashConfirm(true)}
                >
                  <Icon name="trash" size={15} />
                  <span>Empty Trash</span>
                </button>
              )
            )}
            <button
              type="button"
              className="titlebar-icon-btn"
              title={
                props.themeMode === 'light'
                  ? 'Theme: Light (Click for Dark)'
                  : props.themeMode === 'dark'
                  ? 'Theme: Dark (Click for System)'
                  : 'Theme: System (Click for Light)'
              }
              onClick={props.onCycleThemeMode}
            >
              <Icon
                name={
                  props.themeMode === 'light'
                    ? 'sun'
                    : props.themeMode === 'dark'
                    ? 'moon'
                    : 'themeSystem'
                }
                size={17}
              />
            </button>
          </div>
        </header>

        {showPrivacyBanner && !isDesktopApp() && (
          <div className="welcome-privacy-banner" role="note" aria-label="Local storage privacy notice">
            <div className="welcome-privacy-copy">
              <Icon name="lock" size={13} className="welcome-privacy-icon" />
              <span>
                <strong>100% Local &amp; Private:</strong> No files are uploaded to any server —
                all your tissues, PDFs, and data stay locally on this device (even offline).
              </span>
            </div>
            <div className="welcome-privacy-actions">
              <button
                type="button"
                className="welcome-privacy-download"
                title="Download CafeScribble for macOS, Windows, Linux, or iPadOS"
                onClick={() => setShowDownloadApp(true)}
              >
                <Icon name="download" size={12} />
                <span>Download App</span>
              </button>
              <button
                type="button"
                className="welcome-privacy-close"
                title="Close until next update"
                aria-label="Close banner until next update"
                onClick={() => {
                  dismissPrivacyBannerForVersion(__APP_VERSION__);
                  setShowPrivacyBanner(false);
                }}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          </div>
        )}

        <div
          className={`welcome-content${
            section.kind !== 'trash' && viewMode === 'list' && filteredBoards.length > 0
              ? ' is-finder-list'
              : ''
          }`}
          onClick={() => {
            if (viewMode === 'list' && listSelection.selectedIds.size > 0) {
              setListSelection(emptyFinderSelection());
            }
          }}
        >
          {section.kind === 'trash' ? (
            props.trashedBoards.length === 0 ? (
              <div className="welcome-empty">
                <Icon name="trash" size={38} className="muted-icon" />
                <h2>Recently Deleted is Empty</h2>
                <p>Deleted tissues stay here for 30 days before permanent removal.</p>
              </div>
            ) : (
              <div className="trash-list">
                {props.trashedBoards.map((entry) => {
                  const daysLeft = Math.max(
                    1,
                    Math.ceil((entry.deletedAt + 30 * 86_400_000 - Date.now()) / 86_400_000)
                  );
                  return (
                    <div key={entry.id} className="trash-row">
                      <div className="trash-meta">
                        <div className="trash-name">{entry.name}</div>
                        <div className="trash-sub">
                          Deleted {formatRelativeDate(entry.deletedAt)} · {daysLeft}d remaining
                        </div>
                      </div>
                      <div className="trash-actions">
                        <button
                          type="button"
                          className="accent-chip-btn"
                          onClick={() => props.onRestoreTrash(entry.id)}
                        >
                          <Icon name="restore" size={13} />
                          <span>Restore</span>
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn destructive"
                          title="Delete Permanently"
                          onClick={() => setPermDeleteEntry(entry)}
                        >
                          <Icon name="trash" size={15} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : filteredBoards.length === 0 ? (
            <div className="welcome-empty">
              <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" className="empty-logo" />
              <h2>{searchText ? 'No Matching Tissues' : 'Start Your First Tissue'}</h2>
              <p>
                {searchText
                  ? `No tissues match "${searchText}".`
                  : 'Sketch ideas like on a café napkin, write Markdown, or drop any .wb, .pdf, or .md file here.'}
              </p>
              <div className="empty-actions">
                {searchText ? (
                  <button type="button" className="secondary-pill-btn" onClick={() => setSearchText('')}>
                    Clear Search
                  </button>
                ) : (
                  <>
                    {renderNewDropdownMenu('empty')}
                    <button type="button" className="secondary-pill-btn" onClick={props.onOpenWBFile}>
                      <Icon name="openFile" size={14} />
                      <span>Open File</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : viewMode === 'thumbnails' ? (
            <div className="boards-grid">
              {filteredBoards.map((board) => (
                <div
                  key={board.id}
                  className={`board-card ${board.isPDF ? 'is-pdf' : board.isMarkdown ? 'is-markdown' : ''}`}
                  draggable
                  onDragStart={() => setDraggedBoardIds([board.id])}
                  onDragEnd={() => {
                    setDraggedBoardIds([]);
                    setDropTargetKey(null);
                  }}
                  onClick={() => handleBoardCardClick(board)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startInlineRename(board);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openBoardContextMenu(board, e.clientX, e.clientY);
                  }}
                >
                  <div className="board-thumb-box">
                    {props.thumbnails[board.id] ? (
                      <img src={props.thumbnails[board.id]} alt={board.name} />
                    ) : (
                      <div className="blank-napkin-preview" />
                    )}
                    {board.isPinned && (
                      <span className="card-pin-badge" title="Pinned">
                        <Icon name="pin" size={11} />
                      </span>
                    )}
                    {board.isPDF && (
                      <div className="card-pdf-badges-row">
                        <span
                          className="card-pdf-badge"
                          title={`PDF Document (${board.pdfPageCount ?? 1} ${
                            (board.pdfPageCount ?? 1) === 1 ? 'page' : 'pages'
                          })`}
                        >
                          PDF{board.pdfPageCount ? ` · ${board.pdfPageCount}p` : ''}
                        </span>
                      </div>
                    )}
                    {!board.isPDF && board.isMarkdown && (
                      <div className="card-pdf-badges-row">
                        <span
                          className="card-pdf-badge card-md-badge"
                          title="Markdown Document"
                        >
                          MD
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      className="card-menu-trigger"
                      title="Tissue Actions"
                      onClick={(e) => {
                        e.stopPropagation();
                        cancelPendingOpen();
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (
                          contextMenu &&
                          contextMenu.boards.length === 1 &&
                          contextMenu.primary.id === board.id
                        ) {
                          closeContextMenu();
                        } else {
                          openBoardContextMenu(board, rect.left, rect.bottom + 6);
                        }
                      }}
                    >
                      <Icon name="more" size={15} />
                    </button>
                  </div>

                  <div className="board-card-footer">
                    <div className="board-card-meta">
                      {inlineRenameId === board.id ? (
                        <input
                          autoFocus
                          className="inline-rename-input"
                          value={inlineRenameText}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onChange={(e) => setInlineRenameText(e.target.value)}
                          onBlur={() => commitInlineRename(board.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitInlineRename(board.id);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setInlineRenameId(null);
                            }
                          }}
                        />
                      ) : (
                        <>
                          <div className="board-card-name" title={board.name}>
                            {board.name}
                          </div>
                          <div className="board-card-date">{formatRelativeDate(board.modified)}</div>
                        </>
                      )}
                    </div>
                    {inlineRenameId !== board.id && (
                      <div className="board-card-footer-actions">
                        <button
                          type="button"
                          className="row-icon-btn destructive card-delete-btn"
                          data-tooltip="Move to Trash"
                          aria-label="Move to Trash"
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelPendingOpen();
                            handleTrashWithToast(board);
                          }}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div
              className="finder-list-table"
              role="table"
              aria-label="Tissues list"
              style={
                {
                  '--finder-col-name': `${columnWidths.name}px`,
                  '--finder-col-modified': `${columnWidths.modified}px`,
                  '--finder-col-created': `${columnWidths.created}px`,
                  '--finder-col-kind': `${columnWidths.kind}px`,
                } as React.CSSProperties
              }
            >
              <div className="finder-list-header" role="row">
                {(
                  [
                    { key: 'name' as const, label: 'Name', cls: 'col-name' },
                    { key: 'modified' as const, label: 'Date Modified', cls: 'col-modified' },
                    { key: 'created' as const, label: 'Date Created', cls: 'col-created' },
                    { key: 'kind' as const, label: 'Kind', cls: 'col-kind' },
                  ] as const
                ).map((col) => {
                  const isActive =
                    sortColumn === col.key || (col.key === 'name' && sortColumn === 'folder');
                  const isResizing = resizingColumn === col.key;
                  return (
                    <div
                      key={col.key}
                      role="columnheader"
                      aria-sort={
                        isActive ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'
                      }
                      className={`finder-col-header-cell ${col.cls}${isResizing ? ' is-resizing' : ''}`}
                    >
                      <button
                        type="button"
                        className={`finder-col-header${isActive ? ' active' : ''}`}
                        onClick={() => handleSortColumnClick(col.key)}
                      >
                        <span className="finder-col-label">{col.label}</span>
                        {isActive && (
                          <span className="finder-sort-chevron" aria-hidden="true">
                            {sortDirection === 'asc' ? '▲' : '▼'}
                          </span>
                        )}
                      </button>
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={`Resize ${col.label} column`}
                        title="Drag to resize column (double-click to reset)"
                        className={`finder-col-resizer${isResizing ? ' is-resizing' : ''}`}
                        onPointerDown={(e) => startColumnResize(col.key, e)}
                        onDoubleClick={(e) => resetColumnWidth(col.key, e)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </div>
                  );
                })}
                <div className="finder-col-header col-actions static" role="columnheader">
                  <span className="finder-col-label">Export</span>
                </div>
              </div>

              <div className="finder-list-body" role="rowgroup">
                {groupedListBoards.map((group) => {
                  const isCollapsed = collapsedListFolders.has(group.key);
                  const dropKey = `list-folder:${group.key}`;
                  return (
                    <React.Fragment key={group.key}>
                      <div
                        role="row"
                        className={`finder-folder-group-row${group.isUnfiled ? ' is-unfiled' : ' is-folder'}${dropTargetKey === dropKey ? ' drop-target' : ''}`}
                        onClick={(e) => e.stopPropagation()}
                        onDragOver={(e) => {
                          if (draggedBoardIds.length > 0) {
                            e.preventDefault();
                            setDropTargetKey(dropKey);
                          } else if (isExternalFileDrag(e.dataTransfer)) {
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'copy';
                            setDropTargetKey(dropKey);
                          }
                        }}
                        onDragLeave={() => {
                          if (dropTargetKey === dropKey) setDropTargetKey(null);
                        }}
                        onDrop={(e) => {
                          if (isExternalFileDrag(e.dataTransfer)) {
                            e.preventDefault();
                            e.stopPropagation();
                            markDropEventHandled(e.nativeEvent);
                            setDropTargetKey(null);
                            props.onDropFiles(e.dataTransfer, group.folderId ?? undefined);
                            return;
                          }
                          for (const id of draggedBoardIds) {
                            props.onMoveBoardToFolder(id, group.folderId);
                          }
                          setDraggedBoardIds([]);
                          setDropTargetKey(null);
                        }}
                      >
                        <button
                          type="button"
                          className="finder-folder-group-btn"
                          aria-expanded={!isCollapsed}
                          onClick={() => toggleListFolderCollapsed(group.key)}
                        >
                          <Icon
                            name={isCollapsed ? 'chevronRight' : 'chevronDown'}
                            size={12}
                            className="finder-folder-chevron"
                          />
                          <Icon
                            name={group.isUnfiled ? 'thumbnails' : 'folder'}
                            size={13}
                            className={`finder-folder-group-icon${group.isUnfiled ? ' is-unfiled' : ''}`}
                          />
                          <span className="finder-folder-group-name">{group.name}</span>
                          <span className="finder-folder-group-count">{group.boards.length}</span>
                        </button>
                      </div>

                      {!isCollapsed &&
                        group.boards.map((board, rowIdx) => {
                          const kindLabel = boardKindLabel(board);
                          const isSelected = listSelection.selectedIds.has(board.id);
                          return (
                            <div
                              key={board.id}
                              role="row"
                              aria-selected={isSelected}
                              data-finder-row-id={board.id}
                              className={`finder-list-row is-grouped${rowIdx % 2 === 1 ? ' is-alt' : ''}${
                                isSelected ? ' is-selected' : ''
                              }`}
                              draggable={inlineRenameId !== board.id}
                              onDragStart={() => {
                                if (isSelected && listSelection.selectedIds.size > 1) {
                                  setDraggedBoardIds(
                                    orderedSelectedFinderIds(listSelection, visibleListBoardIds)
                                  );
                                } else {
                                  setDraggedBoardIds([board.id]);
                                }
                              }}
                              onDragEnd={() => {
                                setDraggedBoardIds([]);
                                setDropTargetKey(null);
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (inlineRenameId === board.id) return;
                                closeContextMenu();
                                setListSelection((prev) =>
                                  clickFinderItem(prev, board.id, visibleListBoardIds, {
                                    toggleModifier: e.metaKey || e.ctrlKey,
                                    rangeModifier: e.shiftKey,
                                  })
                                );
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                if (inlineRenameId === board.id) return;
                                closeContextMenu();
                                setListSelection(selectSingleFinderItem(board.id));
                                props.onOpenBoard(board.id);
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (isSelected && listSelection.selectedIds.size > 1) {
                                  const selectedBoards = orderedSelectedFinderIds(
                                    listSelection,
                                    visibleListBoardIds
                                  )
                                    .map((id) => boardById.get(id))
                                    .filter((b): b is BoardMeta => b !== undefined);
                                  openBoardContextMenu(board, e.clientX, e.clientY, selectedBoards);
                                } else {
                                  setListSelection(selectSingleFinderItem(board.id));
                                  openBoardContextMenu(board, e.clientX, e.clientY, [board]);
                                }
                              }}
                            >
                              <div className="finder-cell col-name" role="cell">
                                <span
                                  className={`finder-doc-icon ${
                                    board.isPDF
                                      ? 'is-pdf'
                                      : board.isMarkdown
                                        ? 'is-markdown'
                                        : 'is-tissue'
                                  }`}
                                  aria-hidden="true"
                                >
                                  <Icon
                                    name={
                                      board.isPDF
                                        ? 'exportPDF'
                                        : board.isMarkdown
                                          ? 'markdown'
                                          : 'pen'
                                    }
                                    size={12}
                                  />
                                </span>
                                {board.isPinned && (
                                  <Icon name="pin" size={11} className="finder-row-pin" />
                                )}
                                {inlineRenameId === board.id ? (
                                  <input
                                    autoFocus
                                    className="inline-rename-input finder-inline-rename"
                                    value={inlineRenameText}
                                    onClick={(e) => e.stopPropagation()}
                                    onDoubleClick={(e) => e.stopPropagation()}
                                    onChange={(e) => setInlineRenameText(e.target.value)}
                                    onBlur={() => commitInlineRename(board.id)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        commitInlineRename(board.id);
                                      } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        setInlineRenameId(null);
                                      }
                                    }}
                                  />
                                ) : (
                                  <span className="finder-name-text" title={board.name}>
                                    {board.name}
                                  </span>
                                )}
                              </div>

                              <div
                                className="finder-cell col-modified"
                                role="cell"
                                title={formatFullDateTime(board.modified)}
                              >
                                {formatFinderDate(board.modified)}
                              </div>

                              <div
                                className="finder-cell col-created"
                                role="cell"
                                title={formatFullDateTime(board.created)}
                              >
                                {formatFinderDate(board.created)}
                              </div>

                              <div className="finder-cell col-kind" role="cell">
                                <span
                                  className={`finder-kind-text ${
                                    board.isPDF ? 'is-pdf' : board.isMarkdown ? 'is-markdown' : ''
                                  }`}
                                >
                                  {kindLabel}
                                </span>
                              </div>

                              <div
                                className="finder-cell col-actions"
                                role="cell"
                                onClick={(e) => e.stopPropagation()}
                                onDoubleClick={(e) => e.stopPropagation()}
                              >
                                <div className="finder-export-group">
                                  {board.isMarkdown ? (
                                    <>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export PDF"
                                        aria-label={`Export ${board.name} as PDF`}
                                        onClick={() => props.onExportBoardPDF(board.id)}
                                      >
                                        <Icon name="exportPDF" size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export HTML"
                                        aria-label={`Export ${board.name} as HTML`}
                                        onClick={() => props.onExportBoardHTML(board.id)}
                                      >
                                        <Icon name="htmlDoc" size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export Markdown (.md)"
                                        aria-label={`Export ${board.name} as Markdown`}
                                        onClick={() => props.onExportBoardMarkdown(board.id)}
                                      >
                                        <Icon name="markdown" size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Save Tissue File (.wb)"
                                        aria-label={`Save ${board.name} as .wb`}
                                        onClick={() => props.onExportBoardWB(board.id)}
                                      >
                                        <Icon name="saveWB" size={14} />
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export PNG"
                                        aria-label={`Export ${board.name} as PNG`}
                                        onClick={() => props.onExportBoardPNG(board.id)}
                                      >
                                        <Icon name="exportPNG" size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export JPEG"
                                        aria-label={`Export ${board.name} as JPEG`}
                                        onClick={() => props.onExportBoardJPEG(board.id)}
                                      >
                                        <Icon name="exportJPEG" size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Export PDF"
                                        aria-label={`Export ${board.name} as PDF`}
                                        onClick={() => props.onExportBoardPDF(board.id)}
                                      >
                                        <Icon name="exportPDF" size={14} />
                                      </button>
                                      {!board.isPDF && (
                                        <button
                                          type="button"
                                          className="finder-export-btn is-icon"
                                          data-tooltip="Export Scenes (PDF)"
                                          aria-label={`Export ${board.name} scenes as PDF`}
                                          onClick={() => props.onExportBoardScenesPDF(board.id)}
                                        >
                                          <Icon name="scenes" size={14} />
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="finder-export-btn is-icon"
                                        data-tooltip="Save Tissue File (.wb)"
                                        aria-label={`Save ${board.name} as .wb`}
                                        onClick={() => props.onExportBoardWB(board.id)}
                                      >
                                        <Icon name="saveWB" size={14} />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {undoToast && (
          <div className="glass-capsule undo-toast">
            <span>{undoToast.message}</span>
            <button
              type="button"
              className="accent-chip-btn"
              onClick={() => {
                for (const id of undoToast.trashIds) {
                  props.onRestoreTrash(id);
                }
                setUndoToast(null);
              }}
            >
              Undo
            </button>
          </div>
        )}
      </main>

      {contextMenu && (() => {
        const targetBoards = contextMenu.boards;
        const isBulk = targetBoards.length > 1;
        const board = contextMenu.primary;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
        const openLeft = contextMenu.x + 220 + 195 > vw;

        if (isBulk) {
          const count = targetBoards.length;
          const allPinned = targetBoards.every((b) => b.isPinned);
          return (
            <div
              className="glass-surface card-dropdown board-context-menu"
              style={{ left: contextMenu.x, top: contextMenu.y }}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <div className="context-menu-header">{count} items selected</div>
              <div className="context-menu-divider" />
              <button
                type="button"
                onMouseEnter={() => setActiveSubmenu(null)}
                onClick={() => handleBulkPinToggle(targetBoards)}
              >
                <Icon name={allPinned ? 'pinSlash' : 'pin'} size={14} />
                <span className="menu-item-label">
                  {allPinned ? `Unpin ${count} Items` : `Pin ${count} Items`}
                </span>
              </button>

              <div
                className="context-submenu-wrap"
                onMouseEnter={() => setActiveSubmenu('folder')}
              >
                <button
                  type="button"
                  className={activeSubmenu === 'folder' ? 'submenu-open' : ''}
                  onClick={() =>
                    setActiveSubmenu((cur) => (cur === 'folder' ? null : 'folder'))
                  }
                >
                  <Icon name="folder" size={14} />
                  <span className="menu-item-label">Move {count} Items to Folder</span>
                  <Icon name="chevronRight" size={12} className="menu-chevron" />
                </button>
                {activeSubmenu === 'folder' && (
                  <div
                    className={`glass-surface card-dropdown context-submenu ${openLeft ? 'open-left' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => handleBulkMoveToFolder(targetBoards, null)}
                    >
                      <Icon name="thumbnails" size={14} />
                      <span className="menu-item-label">All Tissues</span>
                    </button>
                    {props.folders.length > 0 && <div className="context-menu-divider" />}
                    {props.folders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => handleBulkMoveToFolder(targetBoards, f.id)}
                      >
                        <Icon name="folder" size={14} />
                        <span className="menu-item-label">{f.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="context-menu-divider" />

              <button
                type="button"
                className="destructive"
                onMouseEnter={() => setActiveSubmenu(null)}
                onClick={() => handleTrashBoardsWithToast(targetBoards)}
              >
                <Icon name="trash" size={14} />
                <span className="menu-item-label">Move {count} Items to Trash</span>
              </button>
            </div>
          );
        }

        return (
          <div
            className="glass-surface card-dropdown board-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <button
              type="button"
              onMouseEnter={() => setActiveSubmenu(null)}
              onClick={() => {
                closeContextMenu();
                props.onOpenBoard(board.id);
              }}
            >
              <Icon name="externalLink" size={14} />
              <span className="menu-item-label">Open</span>
            </button>
            <button
              type="button"
              onMouseEnter={() => setActiveSubmenu(null)}
              onClick={() => {
                setRenameBoard(board);
                closeContextMenu();
              }}
            >
              <Icon name="rename" size={14} />
              <span className="menu-item-label">Rename</span>
            </button>
            <button
              type="button"
              onMouseEnter={() => setActiveSubmenu(null)}
              onClick={() => {
                props.onTogglePinBoard(board.id);
                closeContextMenu();
              }}
            >
              <Icon name={board.isPinned ? 'pinSlash' : 'pin'} size={14} />
              <span className="menu-item-label">{board.isPinned ? 'Unpin' : 'Pin'}</span>
            </button>

            <div
              className="context-submenu-wrap"
              onMouseEnter={() => setActiveSubmenu('folder')}
            >
              <button
                type="button"
                className={activeSubmenu === 'folder' ? 'submenu-open' : ''}
                onClick={() =>
                  setActiveSubmenu((cur) => (cur === 'folder' ? null : 'folder'))
                }
              >
                <Icon name="folder" size={14} />
                <span className="menu-item-label">Move to Folder</span>
                <Icon name="chevronRight" size={12} className="menu-chevron" />
              </button>
              {activeSubmenu === 'folder' && (
                <div
                  className={`glass-surface card-dropdown context-submenu ${openLeft ? 'open-left' : ''}`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      props.onMoveBoardToFolder(board.id, null);
                      closeContextMenu();
                    }}
                  >
                    <Icon name="thumbnails" size={14} />
                    <span className="menu-item-label">All Tissues</span>
                  </button>
                  {props.folders.length > 0 && <div className="context-menu-divider" />}
                  {props.folders.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        props.onMoveBoardToFolder(board.id, f.id);
                        closeContextMenu();
                      }}
                    >
                      <Icon name="folder" size={14} />
                      <span className="menu-item-label">{f.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div
              className="context-submenu-wrap"
              onMouseEnter={() => setActiveSubmenu('export')}
            >
              <button
                type="button"
                className={activeSubmenu === 'export' ? 'submenu-open' : ''}
                onClick={() =>
                  setActiveSubmenu((cur) => (cur === 'export' ? null : 'export'))
                }
              >
                <Icon name="upload" size={14} />
                <span className="menu-item-label">Export</span>
                <Icon name="chevronRight" size={12} className="menu-chevron" />
              </button>
              {activeSubmenu === 'export' && (
                <div
                  className={`glass-surface card-dropdown context-submenu ${openLeft ? 'open-left' : ''}`}
                >
                  {board.isMarkdown ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardPDF(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="exportPDF" size={14} />
                        <span className="menu-item-label">PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardHTML(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="htmlDoc" size={14} />
                        <span className="menu-item-label">HTML</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardMarkdown(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="markdown" size={14} />
                        <span className="menu-item-label">Markdown (.md)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardWB(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="saveWB" size={14} />
                        <span className="menu-item-label">Tissue File (.wb)</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardPNG(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="exportPNG" size={14} />
                        <span className="menu-item-label">PNG</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardJPEG(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="exportJPEG" size={14} />
                        <span className="menu-item-label">JPEG</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardPDF(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="exportPDF" size={14} />
                        <span className="menu-item-label">PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardScenesPDF(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="scenes" size={14} />
                        <span className="menu-item-label">Scenes (PDF)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          props.onExportBoardWB(board.id);
                          closeContextMenu();
                        }}
                      >
                        <Icon name="saveWB" size={14} />
                        <span className="menu-item-label">Tissue File (.wb)</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="context-menu-divider" />

            <button
              type="button"
              className="destructive"
              onMouseEnter={() => setActiveSubmenu(null)}
              onClick={() => handleTrashWithToast(board)}
            >
              <Icon name="trash" size={14} />
              <span className="menu-item-label">Move to Trash</span>
            </button>
          </div>
        );
      })()}

      {trashContextMenu && (
        <div
          className="glass-surface card-dropdown board-context-menu"
          style={{ left: trashContextMenu.x, top: trashContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            type="button"
            className="destructive"
            disabled={props.trashedBoards.length === 0}
            onClick={() => {
              closeContextMenu();
              if (props.trashedBoards.length > 0) setShowEmptyTrashConfirm(true);
            }}
          >
            <Icon name="trash" size={14} />
            <span className="menu-item-label">Empty Recently Deleted</span>
          </button>
        </div>
      )}

      {folderContextMenu && (
        <div
          className="glass-surface card-dropdown board-context-menu"
          style={{ left: folderContextMenu.x, top: folderContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <button
            type="button"
            onClick={() => {
              const target = folderContextMenu.folder;
              closeContextMenu();
              setRenameFolder(target);
            }}
          >
            <Icon name="rename" size={14} />
            <span className="menu-item-label">Rename</span>
          </button>
          <div className="context-menu-divider" />
          <button
            type="button"
            className="destructive"
            onClick={() => {
              const target = folderContextMenu.folder;
              closeContextMenu();
              if (section.kind === 'folder' && section.id === target.id) {
                setSection({ kind: 'all' });
              }
              props.onDeleteFolder(target.id);
            }}
          >
            <Icon name="trash" size={14} />
            <span className="menu-item-label">Delete</span>
          </button>
        </div>
      )}

      {showNewFolder && (
        <PromptModal
          title="New Folder"
          placeholder="Folder name"
          initialValue=""
          submitLabel="Create"
          onSubmit={(name) => {
            props.onCreateFolder(name);
            setShowNewFolder(false);
          }}
          onCancel={() => setShowNewFolder(false)}
        />
      )}

      {renameFolder && (
        <PromptModal
          title="Rename Folder"
          placeholder="Folder name"
          initialValue={renameFolder.name}
          submitLabel="Rename"
          onSubmit={(name) => {
            props.onRenameFolder(renameFolder.id, name);
            setRenameFolder(null);
          }}
          onCancel={() => setRenameFolder(null)}
        />
      )}

      {renameBoard && (
        <PromptModal
          title="Rename Tissue"
          placeholder="Tissue name"
          initialValue={renameBoard.name}
          submitLabel="Rename"
          onSubmit={(name) => {
            props.onRenameBoard(renameBoard.id, name);
            setRenameBoard(null);
          }}
          onCancel={() => setRenameBoard(null)}
        />
      )}

      {showEmptyTrashConfirm && (
        <ConfirmModal
          title="Empty Trash?"
          message={`All ${props.trashedBoards.length} deleted tissues will be permanently removed. This cannot be undone.`}
          confirmLabel="Empty Trash"
          onConfirm={() => {
            props.onEmptyTrash();
            setShowEmptyTrashConfirm(false);
          }}
          onCancel={() => setShowEmptyTrashConfirm(false)}
        />
      )}

      {permDeleteEntry && (
        <ConfirmModal
          title="Delete Permanently?"
          message={`"${permDeleteEntry.name}" will be permanently deleted. This cannot be undone.`}
          confirmLabel="Delete Permanently"
          onConfirm={() => {
            props.onPermanentDeleteTrash(permDeleteEntry.id);
            setPermDeleteEntry(null);
          }}
          onCancel={() => setPermDeleteEntry(null)}
        />
      )}

      <DownloadAppModal
        open={showDownloadApp}
        onClose={() => setShowDownloadApp(false)}
      />
    </div>
  );
};
