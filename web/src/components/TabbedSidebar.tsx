import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  BoardFolder,
  BoardMeta,
  TabbedSwipeAction,
  ThemeMode,
  TrashEntry,
} from '../types/model';
import { Icon } from './Icons';
import { isExternalFileDrag, markDropEventHandled } from '../utils/fileDrop';
import { ConfirmModal, PromptModal } from './Modals';
import {
  resetAllTabbedSwipes,
  resetTabbedSwipesOnVerticalScroll,
  TabbedSwipeRow,
  type TabbedSwipeButtonDef,
} from './TabbedSwipeRow';
import {
  defaultSortDirection,
  isValidBoardSortColumn,
  type BoardSortColumn,
  type BoardSortDirection,
} from '../utils/boardListSort';
import {
  buildTabbedFolderSections,
  buildTabbedRecentBoards,
  clampTabbedSidebarWidth,
  loadTabbedCollapsedGroups,
  resolveTabbedSwipeActions,
  saveTabbedCollapsedGroups,
  TABBED_RECENTS_KEY,
  TABBED_SIDEBAR_DEFAULT_WIDTH,
  TABBED_SIDEBAR_MAX_WIDTH,
  TABBED_SIDEBAR_MIN_WIDTH,
  TABBED_TRASH_KEY,
  TABBED_UNFILED_KEY,
  type LibraryViewMode,
  type ResolvedTabbedSwipeAction,
} from '../utils/tabbedSidebar';

export interface TabbedSidebarProps {
  boards: BoardMeta[];
  folders: BoardFolder[];
  trashedBoards: TrashEntry[];
  activeBoardId: string | null;
  selectedTrashId: string | null;
  viewMode: LibraryViewMode;
  onChangeViewMode: (mode: LibraryViewMode) => void;
  themeMode: ThemeMode;
  onCycleThemeMode: () => void;
  onSelectBoard: (id: string) => void;
  onOpenBoardInDedicatedWindow: (id: string) => void;
  onSelectTrash: (entry: TrashEntry) => void;
  onCreateBoard: (folderId?: string) => void;
  onCreateMarkdown: (folderId?: string) => void;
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
  width: number;
  isOverlay?: boolean;
  swipeLeftAction?: TabbedSwipeAction;
  swipeLeftSecondaryAction?: TabbedSwipeAction;
  swipeRightAction?: TabbedSwipeAction;
  swipeRightSecondaryAction?: TabbedSwipeAction;
}

const compactDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});

export function formatCompactRelativeDate(ts: number, now: number = Date.now()): string {
  const diff = now - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return compactDateFormatter.format(ts);
}

function formatSubtitleKind(board: BoardMeta): string {
  if (board.isPDF) {
    return board.pdfPageCount && board.pdfPageCount > 0 ? `PDF · ${board.pdfPageCount}p` : 'PDF';
  }
  if (board.isMarkdown) {
    return board.markdownWordCount && board.markdownWordCount > 0
      ? `MD · ${board.markdownWordCount}w`
      : 'Markdown';
  }
  return 'Tissue';
}

const isMacPlatform =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

export const SIDEBAR_SHORTCUT_HINT = isMacPlatform ? '⌥⌘S' : 'Ctrl+Alt+S';

const TabbedSidebarInner: React.FC<TabbedSidebarProps> = (props) => {
  const searchInputId = useId();
  const [searchText, setSearchText] = useState('');
  const [sortColumn, setSortColumn] = useState<BoardSortColumn>(() => {
    try {
      const saved = localStorage.getItem('tissuebox.sortMode');
      if (saved === 'folder') return 'name';
      return isValidBoardSortColumn(saved) ? saved : 'modified';
    } catch {
      return 'modified';
    }
  });
  const [sortDirection, setSortDirection] = useState<BoardSortDirection>(() => {
    try {
      const savedDir = localStorage.getItem('tissuebox.sortDir');
      if (savedDir === 'asc' || savedDir === 'desc') return savedDir;
      const savedCol = localStorage.getItem('tissuebox.sortMode');
      return defaultSortDirection(isValidBoardSortColumn(savedCol) ? savedCol : 'modified');
    } catch {
      return defaultSortDirection('modified');
    }
  });
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() =>
    loadTabbedCollapsedGroups()
  );
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [folderNewMenuId, setFolderNewMenuId] = useState<string | null>(null);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [draggedBoardId, setDraggedBoardId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const [showNewFolder, setShowNewFolder] = useState(false);
  const [renameFolderTarget, setRenameFolderTarget] = useState<BoardFolder | null>(null);
  const [renameBoardTarget, setRenameBoardTarget] = useState<BoardMeta | null>(null);
  const [showEmptyTrashConfirm, setShowEmptyTrashConfirm] = useState(false);
  const [permDeleteTarget, setPermDeleteTarget] = useState<TrashEntry | null>(null);

  const [boardContextMenu, setBoardContextMenu] = useState<{
    board: BoardMeta;
    x: number;
    y: number;
  } | null>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<'folder' | 'export' | null>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<{
    folder: BoardFolder;
    x: number;
    y: number;
  } | null>(null);
  const [trashContextMenu, setTrashContextMenu] = useState<{
    entry: TrashEntry | null;
    x: number;
    y: number;
  } | null>(null);
  const [moveFolderMenu, setMoveFolderMenu] = useState<{
    board: BoardMeta;
    x: number;
    y: number;
  } | null>(null);

  const rootRef = useRef<HTMLElement>(null);
  const selectionResetKey = `${props.activeBoardId ?? ''}::${props.selectedTrashId ?? ''}`;

  useEffect(() => {
    try {
      localStorage.setItem('tissuebox.sortMode', sortColumn);
      localStorage.setItem('tissuebox.sortDir', sortDirection);
    } catch {
      // ignore storage errors
    }
  }, [sortColumn, sortDirection]);

  useEffect(() => {
    saveTabbedCollapsedGroups(collapsedGroups);
  }, [collapsedGroups]);

  // Reset all swipe rows/momentum state whenever active tab, trash selection, view mode, or search changes
  useEffect(() => {
    resetAllTabbedSwipes(true);
  }, [props.activeBoardId, props.selectedTrashId, props.viewMode, searchText]);

  // Dismiss menus on outside pointerdown or Escape
  useEffect(() => {
    if (
      !newMenuOpen &&
      !sortMenuOpen &&
      !folderNewMenuId &&
      !boardContextMenu &&
      !folderContextMenu &&
      !trashContextMenu &&
      !moveFolderMenu
    ) {
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        !target?.closest('.tabbed-popover-menu, .tabbed-context-menu, [data-tabbed-menu-trigger]')
      ) {
        setNewMenuOpen(false);
        setSortMenuOpen(false);
        setFolderNewMenuId(null);
        setBoardContextMenu(null);
        setActiveSubmenu(null);
        setFolderContextMenu(null);
        setTrashContextMenu(null);
        setMoveFolderMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNewMenuOpen(false);
        setSortMenuOpen(false);
        setFolderNewMenuId(null);
        setBoardContextMenu(null);
        setActiveSubmenu(null);
        setFolderContextMenu(null);
        setTrashContextMenu(null);
        setMoveFolderMenu(null);
        resetAllTabbedSwipes(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    newMenuOpen,
    sortMenuOpen,
    folderNewMenuId,
    boardContextMenu,
    folderContextMenu,
    trashContextMenu,
    moveFolderMenu,
  ]);

  const isSearching = searchText.trim().length > 0;
  const renderNow = Date.now();

  const folderById = useMemo(
    () => new Map(props.folders.map((f) => [f.id, f])),
    [props.folders]
  );

  const recentBoards = useMemo(
    () => buildTabbedRecentBoards(props.boards, 10),
    [props.boards]
  );

  const sections = useMemo(
    () =>
      buildTabbedFolderSections(
        props.boards,
        props.folders,
        searchText,
        sortColumn,
        sortDirection
      ),
    [props.boards, props.folders, searchText, sortColumn, sortDirection]
  );

  const filteredTrash = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const sorted = [...props.trashedBoards].sort((a, b) => b.deletedAt - a.deletedAt);
    if (!q) return sorted;
    return sorted.filter((t) => t.name.toLowerCase().includes(q));
  }, [props.trashedBoards, searchText]);

  const isGroupOpen = (key: string): boolean => {
    if (isSearching) return true;
    if (key === TABBED_TRASH_KEY && props.selectedTrashId !== null) return true;
    return !collapsedGroups.has(key);
  };

  const setGroupOpen = (key: string, open: boolean) => {
    if (isSearching) return;
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSortColumn = (col: BoardSortColumn) => {
    if (sortColumn === col) {
      setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortColumn(col);
      setSortDirection(defaultSortDirection(col));
    }
    setSortMenuOpen(false);
  };

  const clampMenuPos = (x: number, y: number, w = 216, h = 280) => ({
    x: Math.max(8, Math.min(x, window.innerWidth - w - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - h - 8)),
  });

  const handleExternalFileDrop = (e: React.DragEvent, folderId?: string) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    markDropEventHandled(e.nativeEvent);
    setDropTargetKey(null);
    props.onDropFiles(e.dataTransfer, folderId);
  };

  const handleGroupDrop = (e: React.DragEvent, folderId: string | null) => {
    if (isExternalFileDrag(e.dataTransfer)) {
      handleExternalFileDrop(e, folderId ?? undefined);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const id = draggedBoardId || e.dataTransfer.getData('text/tissuebox-board-id');
    setDropTargetKey(null);
    setDraggedBoardId(null);
    if (id) {
      props.onMoveBoardToFolder(id, folderId);
    }
  };

  const leadingSwipeKinds = useMemo(
    () =>
      resolveTabbedSwipeActions(
        'leading',
        props.swipeRightAction ?? 'pin',
        props.swipeRightSecondaryAction ?? 'none'
      ),
    [props.swipeRightAction, props.swipeRightSecondaryAction]
  );

  const trailingSwipeKinds = useMemo(
    () =>
      resolveTabbedSwipeActions(
        'trailing',
        props.swipeLeftAction ?? 'trash',
        props.swipeLeftSecondaryAction ?? 'none'
      ),
    [props.swipeLeftAction, props.swipeLeftSecondaryAction]
  );

  const closeOpenMenus = useCallback(() => {
    setNewMenuOpen(false);
    setSortMenuOpen(false);
    setFolderNewMenuId(null);
    setBoardContextMenu(null);
    setActiveSubmenu(null);
    setFolderContextMenu(null);
    setTrashContextMenu(null);
    setMoveFolderMenu(null);
  }, []);

  const buildBoardSwipeButtons = (
    board: BoardMeta,
    kinds: readonly ResolvedTabbedSwipeAction[]
  ): TabbedSwipeButtonDef[] =>
    kinds.map((kind): TabbedSwipeButtonDef => {
      switch (kind) {
        case 'trash':
          return {
            id: 'trash',
            label: 'Delete',
            icon: 'trash',
            tone: 'danger',
            onTrigger: () => props.onTrashBoard(board.id),
          };
        case 'pin':
          return {
            id: 'pin',
            label: board.isPinned ? 'Unpin' : 'Pin',
            icon: board.isPinned ? 'pinSlash' : 'pin',
            tone: 'amber',
            onTrigger: () => props.onTogglePinBoard(board.id),
          };
        case 'rename':
          return {
            id: 'rename',
            label: 'Rename',
            icon: 'rename',
            tone: 'blue',
            onTrigger: () => setRenameBoardTarget(board),
          };
        case 'openWindow':
          return {
            id: 'openWindow',
            label: 'Window',
            icon: 'externalLink',
            tone: 'indigo',
            onTrigger: () => props.onOpenBoardInDedicatedWindow(board.id),
          };
        case 'moveToFolder':
          return {
            id: 'moveToFolder',
            label: 'Move',
            icon: 'folder',
            tone: 'purple',
            onTrigger: (anchorEl) => {
              const rect = anchorEl.getBoundingClientRect();
              const pos = clampMenuPos(rect.left, rect.bottom + 4, 210, 220);
              setBoardContextMenu(null);
              setFolderContextMenu(null);
              setTrashContextMenu(null);
              setMoveFolderMenu({ board, ...pos });
            },
          };
        case 'exportPDF':
          return {
            id: 'exportPDF',
            label: 'PDF',
            icon: 'exportPDF',
            tone: 'teal',
            onTrigger: () => props.onExportBoardPDF(board.id),
          };
      }
    });

  const renderBoardRow = (board: BoardMeta, groupKey: string) => {
    const rowKey = `${groupKey}::${board.id}`;
    const isSelected = props.selectedTrashId === null && props.activeBoardId === board.id;
    const kindClass = board.isPDF ? 'kind-pdf' : board.isMarkdown ? 'kind-md' : 'kind-tissue';
    const kindIcon = board.isPDF ? 'exportPDF' : board.isMarkdown ? 'markdown' : 'scribble';
    const leadingActions = buildBoardSwipeButtons(board, leadingSwipeKinds);
    const trailingActions = buildBoardSwipeButtons(board, trailingSwipeKinds);

    return (
      <li key={rowKey} className="tabbed-entry-item">
        <TabbedSwipeRow
          rowKey={rowKey}
          itemName={board.name}
          leadingActions={leadingActions}
          trailingActions={trailingActions}
          selectionResetKey={selectionResetKey}
          onSwipeStart={closeOpenMenus}
        >
          <div
            className={`tabbed-entry-row${isSelected ? ' selected' : ''}`}
            draggable
            onDragStart={(e) => {
              resetAllTabbedSwipes(false);
              setDraggedBoardId(board.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/tissuebox-board-id', board.id);
            }}
            onDragEnd={() => {
              setDraggedBoardId(null);
              setDropTargetKey(null);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              resetAllTabbedSwipes(false);
              const pos = clampMenuPos(e.clientX, e.clientY, 224, 300);
              setFolderContextMenu(null);
              setTrashContextMenu(null);
              setMoveFolderMenu(null);
              setActiveSubmenu(null);
              setBoardContextMenu({ board, ...pos });
            }}
          >
            <button
              type="button"
              className="tabbed-entry-main"
              aria-current={isSelected ? 'page' : undefined}
              title={`${board.name} — Click to open · Double-click for dedicated window`}
              onClick={() => {
                resetAllTabbedSwipes(true);
                props.onSelectBoard(board.id);
              }}
              onDoubleClick={(e) => {
                e.preventDefault();
                resetAllTabbedSwipes(false);
                props.onOpenBoardInDedicatedWindow(board.id);
              }}
            >
              <span className={`tabbed-entry-badge ${kindClass}`} aria-hidden="true">
                <Icon name={kindIcon} size={13} />
              </span>
              <span className="tabbed-entry-text">
                <span className="tabbed-entry-title-line">
                  {board.isPinned && (
                    <Icon name="pin" size={10} className="tabbed-entry-pin" />
                  )}
                  <span className="tabbed-entry-title">{board.name}</span>
                </span>
                <span className="tabbed-entry-meta">
                  {formatCompactRelativeDate(board.modified, renderNow)} · {formatSubtitleKind(board)}
                </span>
              </span>
            </button>

            <button
              type="button"
              className="tabbed-entry-popout"
              title="Open in dedicated window"
              aria-label={`Open ${board.name} in dedicated window`}
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenBoardInDedicatedWindow(board.id);
              }}
            >
              <Icon name="externalLink" size={12} />
            </button>
          </div>
        </TabbedSwipeRow>
      </li>
    );
  };

  const renderCollapsibleGroup = (opts: {
    groupKey: string;
    title: string;
    count: number;
    icon: 'clock' | 'folder' | 'layers';
    iconClass?: string;
    folder?: BoardFolder;
    acceptsDrop: boolean;
    dropFolderId: string | null;
    boards: BoardMeta[];
    emptyLabel: string;
  }) => {
    const open = isGroupOpen(opts.groupKey);
    const isDropTarget = dropTargetKey === opts.groupKey;

    return (
      <details
        key={opts.groupKey}
        className={`tabbed-group${isDropTarget ? ' drop-target' : ''}`}
        open={open}
        onToggle={(e) => {
          const nextOpen = (e.currentTarget as HTMLDetailsElement).open;
          if (nextOpen !== open) setGroupOpen(opts.groupKey, nextOpen);
        }}
        onDragOver={(e) => {
          const isExternal = isExternalFileDrag(e.dataTransfer);
          if (!opts.acceptsDrop && !isExternal) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = isExternal ? 'copy' : 'move';
          if (opts.acceptsDrop && dropTargetKey !== opts.groupKey) {
            setDropTargetKey(opts.groupKey);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            if (dropTargetKey === opts.groupKey) setDropTargetKey(null);
          }
        }}
        onDrop={(e) => {
          if (opts.acceptsDrop) {
            handleGroupDrop(e, opts.dropFolderId);
          }
        }}
      >
        <summary
          className="tabbed-group-summary"
          onContextMenu={(e) => {
            if (!opts.folder) return;
            e.preventDefault();
            e.stopPropagation();
            const pos = clampMenuPos(e.clientX, e.clientY, 200, 175);
            setBoardContextMenu(null);
            setTrashContextMenu(null);
            setFolderContextMenu({ folder: opts.folder, ...pos });
          }}
        >
          <Icon name="chevronRight" size={11} className="tabbed-group-chevron" />
          <Icon name={opts.icon} size={13} className={`tabbed-group-icon ${opts.iconClass ?? ''}`} />
          <span className="tabbed-group-label">{opts.title}</span>
          <span className="tabbed-group-count" aria-label={`${opts.count} items`}>
            {opts.count}
          </span>
          {opts.folder && (
            <span className="tabbed-group-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                data-tabbed-menu-trigger
                className="tabbed-group-add-btn"
                title={`New item in ${opts.title}`}
                aria-label={`New item in ${opts.title}`}
                aria-expanded={folderNewMenuId === opts.folder.id}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setNewMenuOpen(false);
                  setSortMenuOpen(false);
                  setFolderNewMenuId((cur) => (cur === opts.folder!.id ? null : opts.folder!.id));
                }}
              >
                <Icon name="plus" size={11} />
              </button>
              {folderNewMenuId === opts.folder.id && (
                <div className="tabbed-popover-menu tabbed-popover-right" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setFolderNewMenuId(null);
                      props.onCreateBoard(opts.folder!.id);
                    }}
                  >
                    <Icon name="scribble" size={13} />
                    <span>New Tissue</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setFolderNewMenuId(null);
                      props.onCreateMarkdown(opts.folder!.id);
                    }}
                  >
                    <Icon name="markdown" size={13} />
                    <span>New Markdown</span>
                  </button>
                </div>
              )}
            </span>
          )}
        </summary>

        {open && (
          <div className="tabbed-group-body">
            {opts.boards.length === 0 ? (
              <p className="tabbed-group-empty">{opts.emptyLabel}</p>
            ) : (
              <ul className="tabbed-entry-list" role="list">
                {opts.boards.map((board) => renderBoardRow(board, opts.groupKey))}
              </ul>
            )}
          </div>
        )}
      </details>
    );
  };

  const hasAnySearchMatch =
    sections.folders.some((f) => f.boards.length > 0) ||
    sections.unfiled.boards.length > 0 ||
    filteredTrash.length > 0;

  const portalHost =
    typeof document !== 'undefined'
      ? (rootRef.current?.closest('.app-root') ?? document.querySelector('.app-root') ?? document.body)
      : null;

  const boardSubmenuOpenLeft =
    boardContextMenu !== null &&
    typeof window !== 'undefined' &&
    boardContextMenu.x + 224 + 180 > window.innerWidth;

  const sidebarElement = (
    <aside
      ref={rootRef}
      className={`tabbed-sidebar${props.isOverlay ? ' is-overlay' : ''}`}
      style={props.isOverlay ? undefined : { width: `${clampTabbedSidebarWidth(props.width)}px` }}
      aria-label="Library"
      onDragOver={(e) => {
        if (isExternalFileDrag(e.dataTransfer)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={(e) => handleExternalFileDrop(e)}
    >
      {/* Header */}
      <div className="tabbed-sidebar-header">
        <div className="tabbed-brand">
          <img src="./logo.png" alt="" className="tabbed-brand-logo" />
          <span className="tabbed-brand-name">CafeScribble</span>
        </div>
      </div>

      {/* View Mode Switcher & Library Controls */}
      <div className="tabbed-sidebar-controls">
        <div className="view-mode-segmented compact" role="group" aria-label="Library view mode">
          <button
            type="button"
            className={`view-mode-seg-btn${props.viewMode === 'thumbnails' ? ' active' : ''}`}
            aria-pressed={props.viewMode === 'thumbnails'}
            title="Grid View"
            aria-label="Grid View"
            onClick={() => props.onChangeViewMode('thumbnails')}
          >
            <Icon name="thumbnails" size={13} />
          </button>
          <button
            type="button"
            className={`view-mode-seg-btn${props.viewMode === 'list' ? ' active' : ''}`}
            aria-pressed={props.viewMode === 'list'}
            title="List View"
            aria-label="List View"
            onClick={() => props.onChangeViewMode('list')}
          >
            <Icon name="list" size={13} />
          </button>
          <button
            type="button"
            className={`view-mode-seg-btn${props.viewMode === 'tabbed' ? ' active' : ''}`}
            aria-pressed={props.viewMode === 'tabbed'}
            title="Tabbed View"
            aria-label="Tabbed View"
            onClick={() => props.onChangeViewMode('tabbed')}
          >
            <Icon name="sidebarLeft" size={13} />
          </button>
        </div>

        <div className="tabbed-controls-right">
          {/* Sort dropdown */}
          <div className="tabbed-menu-anchor">
            <button
              type="button"
              data-tabbed-menu-trigger
              className="tabbed-icon-btn"
              title={`Sort: ${sortColumn} (${sortDirection === 'asc' ? 'ascending' : 'descending'})`}
              aria-label="Sort items"
              aria-expanded={sortMenuOpen}
              onClick={() => {
                setNewMenuOpen(false);
                setFolderNewMenuId(null);
                setSortMenuOpen((v) => !v);
              }}
            >
              <Icon name="sort" size={13} />
            </button>
            {sortMenuOpen && (
              <div className="tabbed-popover-menu tabbed-popover-right" role="menu">
                {(
                  [
                    ['modified', 'Date Modified'],
                    ['created', 'Date Created'],
                    ['name', 'Name'],
                    ['kind', 'Kind'],
                  ] as const
                ).map(([col, label]) => (
                  <button
                    key={col}
                    type="button"
                    role="menuitem"
                    className={sortColumn === col ? 'active' : undefined}
                    onClick={() => toggleSortColumn(col)}
                  >
                    <span>{label}</span>
                    {sortColumn === col && (
                      <Icon
                        name={sortDirection === 'asc' ? 'arrowUp' : 'arrowDown'}
                        size={11}
                        className="tabbed-menu-trailing"
                      />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Open File */}
          <button
            type="button"
            className="tabbed-icon-btn"
            title="Open .wb, .pdf, or .md File"
            aria-label="Open file"
            onClick={props.onOpenWBFile}
          >
            <Icon name="openFile" size={13} />
          </button>

          {/* New Menu */}
          <div className="tabbed-menu-anchor">
            <button
              type="button"
              data-tabbed-menu-trigger
              className="tabbed-icon-btn primary"
              title="New Tissue, Markdown, or Folder"
              aria-label="New item"
              aria-expanded={newMenuOpen}
              onClick={() => {
                setSortMenuOpen(false);
                setFolderNewMenuId(null);
                setNewMenuOpen((v) => !v);
              }}
            >
              <Icon name="plus" size={14} />
            </button>
            {newMenuOpen && (
              <div className="tabbed-popover-menu tabbed-popover-right" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setNewMenuOpen(false);
                    props.onCreateBoard(undefined);
                  }}
                >
                  <Icon name="scribble" size={13} />
                  <span>New Tissue</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setNewMenuOpen(false);
                    props.onCreateMarkdown(undefined);
                  }}
                >
                  <Icon name="markdown" size={13} />
                  <span>New Markdown</span>
                </button>
                <div className="tabbed-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setNewMenuOpen(false);
                    setShowNewFolder(true);
                  }}
                >
                  <Icon name="folder" size={13} />
                  <span>New Folder…</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Search */}
      <div className="tabbed-search-wrap">
        <label htmlFor={searchInputId} className="sr-only">
          Search notes and tissues
        </label>
        <Icon name="search" size={13} className="tabbed-search-icon" />
        <input
          id={searchInputId}
          type="search"
          className="tabbed-search-input"
          placeholder="Search notes & tissues…"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />
        {searchText && (
          <button
            type="button"
            className="tabbed-search-clear"
            aria-label="Clear search"
            onClick={() => setSearchText('')}
          >
            <Icon name="close" size={11} />
          </button>
        )}
      </div>

      {/* Collapsible Groups Tree */}
      <nav
        className="tabbed-sidebar-scroll"
        aria-label="Notes and folders"
        onScroll={resetTabbedSwipesOnVerticalScroll}
      >
        {!isSearching &&
          recentBoards.length > 0 &&
          renderCollapsibleGroup({
            groupKey: TABBED_RECENTS_KEY,
            title: 'Recents',
            count: recentBoards.length,
            icon: 'clock',
            iconClass: 'accent',
            acceptsDrop: false,
            dropFolderId: null,
            boards: recentBoards,
            emptyLabel: 'No recent items',
          })}

        {sections.folders.map((folderSec) => {
          const folder = folderSec.folderId ? folderById.get(folderSec.folderId) : undefined;
          return renderCollapsibleGroup({
            groupKey: folderSec.key,
            title: folderSec.name,
            count: folderSec.boards.length,
            icon: 'folder',
            iconClass: 'folder-tint',
            folder,
            acceptsDrop: true,
            dropFolderId: folderSec.folderId,
            boards: folderSec.boards,
            emptyLabel: 'Empty folder',
          });
        })}

        {(sections.unfiled.boards.length > 0 || props.folders.length > 0) &&
          renderCollapsibleGroup({
            groupKey: TABBED_UNFILED_KEY,
            title: 'Unfiled',
            count: sections.unfiled.boards.length,
            icon: 'layers',
            acceptsDrop: true,
            dropFolderId: null,
            boards: sections.unfiled.boards,
            emptyLabel: 'No unfiled items',
          })}

        {isSearching && !hasAnySearchMatch && (
          <div className="tabbed-search-empty">
            <Icon name="search" size={18} />
            <span>No matching items</span>
            <button type="button" onClick={() => setSearchText('')}>
              Clear search
            </button>
          </div>
        )}

        {(filteredTrash.length > 0 || (!isSearching && props.trashedBoards.length > 0)) && (() => {
          const trashOpen = isGroupOpen(TABBED_TRASH_KEY);
          return (
            <details
              className="tabbed-group tabbed-trash-group"
              open={trashOpen}
              onToggle={(e) => {
                const nextOpen = (e.currentTarget as HTMLDetailsElement).open;
                if (nextOpen !== trashOpen) {
                  setGroupOpen(TABBED_TRASH_KEY, nextOpen);
                }
              }}
            >
              <summary
                className="tabbed-group-summary muted"
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const pos = clampMenuPos(e.clientX, e.clientY, 200, 64);
                  setBoardContextMenu(null);
                  setFolderContextMenu(null);
                  setTrashContextMenu({ entry: null, ...pos });
                }}
              >
                <Icon name="chevronRight" size={11} className="tabbed-group-chevron" />
                <Icon name="trash" size={13} className="tabbed-group-icon" />
                <span className="tabbed-group-label">Recently Deleted</span>
                <span className="tabbed-group-count" aria-label={`${filteredTrash.length} items`}>
                  {filteredTrash.length}
                </span>
              </summary>
              {trashOpen && (
                <div className="tabbed-group-body">
                  <ul className="tabbed-entry-list" role="list">
                    {filteredTrash.map((entry) => {
                      const rowKey = `trash::${entry.id}`;
                      const isSel = props.selectedTrashId === entry.id;
                      const trashLeading: TabbedSwipeButtonDef[] = [
                        {
                          id: 'restore',
                          label: 'Restore',
                          icon: 'restore',
                          tone: 'green',
                          onTrigger: () => props.onRestoreTrash(entry.id),
                        },
                      ];
                      const trashTrailing: TabbedSwipeButtonDef[] = [
                        {
                          id: 'permDelete',
                          label: 'Delete',
                          icon: 'trash',
                          tone: 'danger',
                          onTrigger: () => setPermDeleteTarget(entry),
                        },
                      ];
                      return (
                        <li key={rowKey} className="tabbed-entry-item">
                          <TabbedSwipeRow
                            rowKey={rowKey}
                            itemName={entry.name}
                            leadingActions={trashLeading}
                            trailingActions={trashTrailing}
                            selectionResetKey={selectionResetKey}
                            onSwipeStart={closeOpenMenus}
                          >
                            <div
                              className={`tabbed-entry-row trash-row${isSel ? ' selected' : ''}`}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                resetAllTabbedSwipes(false);
                                const pos = clampMenuPos(e.clientX, e.clientY, 200, 100);
                                setBoardContextMenu(null);
                                setFolderContextMenu(null);
                                setMoveFolderMenu(null);
                                setTrashContextMenu({ entry, ...pos });
                              }}
                            >
                              <button
                                type="button"
                                className="tabbed-entry-main"
                                aria-current={isSel ? 'page' : undefined}
                                title={entry.name}
                                onClick={() => {
                                  resetAllTabbedSwipes(true);
                                  props.onSelectTrash(entry);
                                }}
                              >
                                <span className="tabbed-entry-badge kind-trash" aria-hidden="true">
                                  <Icon name="trash" size={12} />
                                </span>
                                <span className="tabbed-entry-text">
                                  <span className="tabbed-entry-title">{entry.name}</span>
                                  <span className="tabbed-entry-meta">
                                    Deleted {formatCompactRelativeDate(entry.deletedAt, renderNow)}
                                  </span>
                                </span>
                              </button>
                            </div>
                          </TabbedSwipeRow>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </details>
          );
        })()}
      </nav>

      {/* Footer */}
      <div className="tabbed-sidebar-footer">
        <div className="tabbed-footer-group">
          <button
            type="button"
            className="tabbed-footer-btn"
            title="New Folder"
            aria-label="New Folder"
            onClick={() => setShowNewFolder(true)}
          >
            <Icon name="folder" size={14} />
          </button>
          <button
            type="button"
            className="tabbed-footer-btn"
            title={
              props.themeMode === 'light'
                ? 'Theme: Light (Click for Dark)'
                : props.themeMode === 'dark'
                  ? 'Theme: Dark (Click for System)'
                  : 'Theme: System (Click for Light)'
            }
            aria-label="Cycle theme mode"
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
              size={14}
            />
          </button>
        </div>
        <div className="tabbed-footer-group">
          <button
            type="button"
            className="tabbed-footer-btn"
            title="Help"
            aria-label="Help"
            onClick={props.onShowHelp}
          >
            <Icon name="help" size={14} />
          </button>
          <button
            type="button"
            className="tabbed-footer-btn"
            title="About CafeScribble"
            aria-label="About CafeScribble"
            onClick={props.onShowAbout}
          >
            <Icon name="about" size={14} />
          </button>
          <button
            type="button"
            className="tabbed-footer-btn"
            title={`Settings (${isMacPlatform ? '⌘,' : 'Ctrl+,'})`}
            aria-label="Settings"
            onClick={props.onShowSettings}
          >
            <Icon name="settings" size={14} />
          </button>
        </div>
      </div>
    </aside>
  );

  const portalOverlays = (
    <>
      {/* Quick Move-to-Folder Popover (triggered by Move swipe action) */}
      {moveFolderMenu && (() => {
        const currentFolderId =
          props.folders.find((f) => f.boardIds.includes(moveFolderMenu.board.id))?.id ?? null;
        return (
          <div
            className="tabbed-context-menu"
            role="menu"
            aria-label={`Move ${moveFolderMenu.board.name} to folder`}
            style={{ left: moveFolderMenu.x, top: moveFolderMenu.y }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {props.folders.map((folder) => {
              const inFolder = folder.id === currentFolderId;
              return (
                <button
                  key={folder.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    props.onMoveBoardToFolder(moveFolderMenu.board.id, folder.id);
                    setMoveFolderMenu(null);
                  }}
                >
                  <Icon name="folder" size={13} />
                  <span className="tabbed-submenu-label">{folder.name}</span>
                  {inFolder && <Icon name="check" size={12} className="tabbed-menu-trailing" />}
                </button>
              );
            })}
            {currentFolderId !== null && (
              <>
                {props.folders.length > 0 && (
                  <div className="tabbed-menu-divider" role="separator" />
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    props.onMoveBoardToFolder(moveFolderMenu.board.id, null);
                    setMoveFolderMenu(null);
                  }}
                >
                  <Icon name="layers" size={13} />
                  <span>Remove from Folder</span>
                </button>
              </>
            )}
            {props.folders.length === 0 && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoveFolderMenu(null);
                  setShowNewFolder(true);
                }}
              >
                <Icon name="folder" size={13} />
                <span>New Folder…</span>
              </button>
            )}
          </div>
        );
      })()}

      {/* Board Context Menu */}
      {boardContextMenu && (
        <div
          className="tabbed-context-menu"
          role="menu"
          style={{ left: boardContextMenu.x, top: boardContextMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const id = boardContextMenu.board.id;
              setBoardContextMenu(null);
              props.onSelectBoard(id);
            }}
          >
            <Icon name="sidebarLeft" size={13} />
            <span>Open in Pane</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const id = boardContextMenu.board.id;
              setBoardContextMenu(null);
              props.onOpenBoardInDedicatedWindow(id);
            }}
          >
            <Icon name="externalLink" size={13} />
            <span>Open in Dedicated Window</span>
          </button>
          <div className="tabbed-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const id = boardContextMenu.board.id;
              setBoardContextMenu(null);
              props.onTogglePinBoard(id);
            }}
          >
            <Icon name={boardContextMenu.board.isPinned ? 'pinSlash' : 'pin'} size={13} />
            <span>{boardContextMenu.board.isPinned ? 'Unpin' : 'Pin'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenameBoardTarget(boardContextMenu.board);
              setBoardContextMenu(null);
            }}
          >
            <Icon name="rename" size={13} />
            <span>Rename…</span>
          </button>

          {/* Move to Folder submenu */}
          <div
            className="tabbed-submenu-wrap"
            onMouseEnter={() => setActiveSubmenu('folder')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={activeSubmenu === 'folder'}
              onClick={() => setActiveSubmenu((s) => (s === 'folder' ? null : 'folder'))}
            >
              <Icon name="folder" size={13} />
              <span>Move to Folder</span>
              <Icon name="chevronRight" size={11} className="tabbed-menu-trailing" />
            </button>
            {activeSubmenu === 'folder' && (
              <div
                className={`tabbed-submenu${boardSubmenuOpenLeft ? ' open-left' : ''}`}
                role="menu"
              >
                {props.folders.map((folder) => {
                  const inFolder = folder.boardIds.includes(boardContextMenu.board.id);
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        props.onMoveBoardToFolder(boardContextMenu.board.id, folder.id);
                        setBoardContextMenu(null);
                        setActiveSubmenu(null);
                      }}
                    >
                      <span className="tabbed-submenu-label">{folder.name}</span>
                      {inFolder && <Icon name="check" size={11} className="tabbed-menu-trailing" />}
                    </button>
                  );
                })}
                {props.folders.some((f) => f.boardIds.includes(boardContextMenu.board.id)) && (
                  <>
                    <div className="tabbed-menu-divider" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        props.onMoveBoardToFolder(boardContextMenu.board.id, null);
                        setBoardContextMenu(null);
                        setActiveSubmenu(null);
                      }}
                    >
                      <span>Remove from Folder</span>
                    </button>
                  </>
                )}
                {props.folders.length === 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setBoardContextMenu(null);
                      setActiveSubmenu(null);
                      setShowNewFolder(true);
                    }}
                  >
                    <span>New Folder…</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Export submenu */}
          <div
            className="tabbed-submenu-wrap"
            onMouseEnter={() => setActiveSubmenu('export')}
          >
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={activeSubmenu === 'export'}
              onClick={() => setActiveSubmenu((s) => (s === 'export' ? null : 'export'))}
            >
              <Icon name="download" size={13} />
              <span>Export</span>
              <Icon name="chevronRight" size={11} className="tabbed-menu-trailing" />
            </button>
            {activeSubmenu === 'export' && (
              <div
                className={`tabbed-submenu${boardSubmenuOpenLeft ? ' open-left' : ''}`}
                role="menu"
              >
                {boardContextMenu.board.isMarkdown ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardPDF(id);
                      }}
                    >
                      <span>PDF…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardHTML(id);
                      }}
                    >
                      <span>HTML…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardMarkdown(id);
                      }}
                    >
                      <span>Markdown (.md)…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardWB(id);
                      }}
                    >
                      <span>Tissue (.wb)…</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardPNG(id);
                      }}
                    >
                      <span>PNG…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardJPEG(id);
                      }}
                    >
                      <span>JPEG…</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardPDF(id);
                      }}
                    >
                      <span>PDF…</span>
                    </button>
                    {!boardContextMenu.board.isPDF && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          const id = boardContextMenu.board.id;
                          setBoardContextMenu(null);
                          props.onExportBoardScenesPDF(id);
                        }}
                      >
                        <span>Scenes PDF…</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        const id = boardContextMenu.board.id;
                        setBoardContextMenu(null);
                        props.onExportBoardWB(id);
                      }}
                    >
                      <span>Tissue (.wb)…</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="tabbed-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              const id = boardContextMenu.board.id;
              setBoardContextMenu(null);
              props.onTrashBoard(id);
            }}
          >
            <Icon name="trash" size={13} />
            <span>Move to Recently Deleted</span>
          </button>
        </div>
      )}

      {/* Folder Context Menu */}
      {folderContextMenu && (
        <div
          className="tabbed-context-menu"
          role="menu"
          style={{ left: folderContextMenu.x, top: folderContextMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const fid = folderContextMenu.folder.id;
              setFolderContextMenu(null);
              props.onCreateBoard(fid);
            }}
          >
            <Icon name="scribble" size={13} />
            <span>New Tissue in Folder</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const fid = folderContextMenu.folder.id;
              setFolderContextMenu(null);
              props.onCreateMarkdown(fid);
            }}
          >
            <Icon name="markdown" size={13} />
            <span>New Markdown in Folder</span>
          </button>
          <div className="tabbed-menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenameFolderTarget(folderContextMenu.folder);
              setFolderContextMenu(null);
            }}
          >
            <Icon name="rename" size={13} />
            <span>Rename Folder…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="danger"
            onClick={() => {
              const fid = folderContextMenu.folder.id;
              setFolderContextMenu(null);
              props.onDeleteFolder(fid);
            }}
          >
            <Icon name="trash" size={13} />
            <span>Delete Folder</span>
          </button>
        </div>
      )}

      {/* Trash Context Menu */}
      {trashContextMenu && (
        <div
          className="tabbed-context-menu"
          role="menu"
          style={{ left: trashContextMenu.x, top: trashContextMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          {trashContextMenu.entry ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const id = trashContextMenu.entry!.id;
                  setTrashContextMenu(null);
                  props.onRestoreTrash(id);
                }}
              >
                <Icon name="restore" size={13} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  setPermDeleteTarget(trashContextMenu.entry);
                  setTrashContextMenu(null);
                }}
              >
                <Icon name="trash" size={13} />
                <span>Delete Permanently…</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="danger"
              disabled={props.trashedBoards.length === 0}
              onClick={() => {
                setTrashContextMenu(null);
                setShowEmptyTrashConfirm(true);
              }}
            >
              <Icon name="trash" size={13} />
              <span>Empty Recently Deleted…</span>
            </button>
          )}
        </div>
      )}

      {/* Modals */}
      {showNewFolder && (
        <PromptModal
          title="New Folder"
          initialValue=""
          placeholder="Folder name"
          submitLabel="Create"
          onSubmit={(name) => {
            const trimmed = name.trim();
            if (trimmed) props.onCreateFolder(trimmed);
            setShowNewFolder(false);
          }}
          onCancel={() => setShowNewFolder(false)}
        />
      )}

      {renameFolderTarget && (
        <PromptModal
          title="Rename Folder"
          initialValue={renameFolderTarget.name}
          placeholder="Folder name"
          submitLabel="Rename"
          onSubmit={(name) => {
            const trimmed = name.trim();
            if (trimmed) props.onRenameFolder(renameFolderTarget.id, trimmed);
            setRenameFolderTarget(null);
          }}
          onCancel={() => setRenameFolderTarget(null)}
        />
      )}

      {renameBoardTarget && (
        <PromptModal
          title="Rename Item"
          initialValue={renameBoardTarget.name}
          placeholder="Title"
          submitLabel="Rename"
          onSubmit={(name) => {
            const trimmed = name.trim();
            if (trimmed) props.onRenameBoard(renameBoardTarget.id, trimmed);
            setRenameBoardTarget(null);
          }}
          onCancel={() => setRenameBoardTarget(null)}
        />
      )}

      {showEmptyTrashConfirm && (
        <ConfirmModal
          title="Empty Recently Deleted?"
          message={`This permanently deletes ${props.trashedBoards.length} item(s) and cannot be undone.`}
          confirmLabel="Empty Trash"
          destructive
          onConfirm={() => {
            setShowEmptyTrashConfirm(false);
            props.onEmptyTrash();
          }}
          onCancel={() => setShowEmptyTrashConfirm(false)}
        />
      )}

      {permDeleteTarget && (
        <ConfirmModal
          title="Delete Permanently?"
          message={`"${permDeleteTarget.name}" will be permanently deleted and cannot be undone.`}
          confirmLabel="Delete"
          destructive
          onConfirm={() => {
            const id = permDeleteTarget.id;
            setPermDeleteTarget(null);
            props.onPermanentDeleteTrash(id);
          }}
          onCancel={() => setPermDeleteTarget(null)}
        />
      )}
    </>
  );

  return (
    <>
      {sidebarElement}
      {portalHost ? createPortal(portalOverlays, portalHost) : portalOverlays}
    </>
  );
};

export const TabbedSidebar = React.memo(TabbedSidebarInner);
TabbedSidebar.displayName = 'TabbedSidebar';

// MARK: - Resizable Split Handle

export const TabbedSidebarResizeHandle: React.FC<{
  width: number;
  onChangeWidth: (width: number) => void;
  onCommitWidth?: (width: number) => void;
  onToggleSidebar: () => void;
}> = ({ width, onChangeWidth, onCommitWidth, onToggleSidebar }) => {
  const [dragging, setDragging] = useState(false);
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const commitImmediate = (nextW: number) => {
    const clamped = clampTabbedSidebarWidth(nextW);
    onChangeWidth(clamped);
    onCommitWidth?.(clamped);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    cleanupDragRef.current?.();
    const startX = e.clientX;
    const startW = clampTabbedSidebarWidth(width);
    let latestW = startW;
    let lastAppliedW = startW;
    let rafId: number | null = null;
    setDragging(true);

    const flushWidth = () => {
      rafId = null;
      if (latestW !== lastAppliedW) {
        lastAppliedW = latestW;
        onChangeWidth(latestW);
      }
    };

    const onMove = (moveEvent: PointerEvent) => {
      latestW = clampTabbedSidebarWidth(startW + (moveEvent.clientX - startX));
      if (rafId === null) {
        rafId = window.requestAnimationFrame(flushWidth);
      }
    };

    const teardown = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      cleanupDragRef.current = null;
    };

    const onUp = () => {
      teardown();
      setDragging(false);
      if (latestW !== lastAppliedW) {
        lastAppliedW = latestW;
        onChangeWidth(latestW);
      }
      // Persist once at drag end instead of calling localStorage.setItem on every pointermove pixel.
      onCommitWidth?.(latestW);
    };

    cleanupDragRef.current = teardown;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div className="tabbed-divider-slot">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize library sidebar"
        aria-valuemin={TABBED_SIDEBAR_MIN_WIDTH}
        aria-valuemax={TABBED_SIDEBAR_MAX_WIDTH}
        aria-valuenow={Math.round(width)}
        tabIndex={0}
        className={`tabbed-resize-handle${dragging ? ' dragging' : ''}`}
        title="Drag to resize sidebar · Double-click to reset"
        onPointerDown={onPointerDown}
        onDoubleClick={() => commitImmediate(TABBED_SIDEBAR_DEFAULT_WIDTH)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            commitImmediate(width - 16);
          } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            commitImmediate(width + 16);
          } else if (e.key === 'Home') {
            e.preventDefault();
            commitImmediate(TABBED_SIDEBAR_MIN_WIDTH);
          } else if (e.key === 'End') {
            e.preventDefault();
            commitImmediate(TABBED_SIDEBAR_MAX_WIDTH);
          }
        }}
      />
      <button
        type="button"
        className="tabbed-divider-toggle"
        title={`Hide Library Sidebar (${SIDEBAR_SHORTCUT_HINT})`}
        aria-label="Hide Library Sidebar"
        aria-expanded={true}
        onClick={onToggleSidebar}
      >
        <Icon name="chevronLeft" size={12} />
      </button>
    </div>
  );
};

// MARK: - Mid-Edge Collapsed Sidebar Toggle

export const TabbedCollapsedSidebarToggle: React.FC<{
  onShowSidebar: () => void;
}> = ({ onShowSidebar }) => (
  <button
    type="button"
    className="tabbed-divider-toggle is-collapsed"
    title={`Show Library Sidebar (${SIDEBAR_SHORTCUT_HINT})`}
    aria-label="Show Library Sidebar"
    aria-expanded={false}
    onClick={onShowSidebar}
  >
    <Icon name="chevronRight" size={12} />
  </button>
);

// MARK: - Right-Pane Empty & Trash States

export const TabbedEmptyDetail: React.FC<{
  hasBoards: boolean;
  onCreateBoard: () => void;
  onCreateMarkdown: () => void;
  onOpenFile: () => void;
}> = ({ hasBoards, onCreateBoard, onCreateMarkdown, onOpenFile }) => (
  <div className="tabbed-detail-empty">
    <div className="tabbed-detail-empty-inner">
      <img src="./logo.png" alt="" className="tabbed-detail-logo" />
      <h1 className="tabbed-detail-title">
        {hasBoards ? 'Select an item to preview or edit' : 'Your CafeScribble library is empty'}
      </h1>
      <p className="tabbed-detail-subtitle">
        {hasBoards
          ? 'Click any entry in the sidebar to edit it here, or double-click to open a dedicated window.'
          : 'Create a new sketch tissue, write a Markdown note, or open a .wb, .pdf, or .md file.'}
      </p>
      <div className="tabbed-detail-actions">
        <button type="button" className="primary-pill-btn" onClick={onCreateBoard}>
          <Icon name="scribble" size={14} />
          <span>New Tissue</span>
        </button>
        <button type="button" className="secondary-pill-btn" onClick={onCreateMarkdown}>
          <Icon name="markdown" size={14} />
          <span>New Markdown</span>
        </button>
        <button type="button" className="secondary-pill-btn" onClick={onOpenFile}>
          <Icon name="openFile" size={14} />
          <span>Open…</span>
        </button>
      </div>
    </div>
  </div>
);

export const TabbedTrashDetail: React.FC<{
  entry: TrashEntry;
  onRestore: () => void;
  onDeletePermanently: () => void;
}> = ({ entry, onRestore, onDeletePermanently }) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const daysRemaining = Math.max(
    0,
    30 - Math.floor((Date.now() - entry.deletedAt) / 86_400_000)
  );

  return (
    <div className="tabbed-detail-empty">
      <div className="tabbed-trash-card">
        <span className="tabbed-trash-hero-icon" aria-hidden="true">
          <Icon name="trash" size={28} />
        </span>
        <h1 className="tabbed-detail-title">{entry.name}</h1>
        <p className="tabbed-detail-subtitle">
          Moved to Recently Deleted · Auto-deleted in {daysRemaining}{' '}
          {daysRemaining === 1 ? 'day' : 'days'}
        </p>
        <p className="tabbed-detail-hint">Restore this item to view or edit it.</p>
        <div className="tabbed-detail-actions">
          <button type="button" className="primary-pill-btn" onClick={onRestore}>
            <Icon name="restore" size={14} />
            <span>Restore</span>
          </button>
          <button
            type="button"
            className="danger-pill-btn"
            onClick={() => setConfirmDelete(true)}
          >
            <Icon name="trash" size={14} />
            <span>Delete Permanently</span>
          </button>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmModal
          title="Delete Permanently?"
          message={`"${entry.name}" will be permanently deleted and cannot be undone.`}
          confirmLabel="Delete"
          destructive
          onConfirm={() => {
            setConfirmDelete(false);
            onDeletePermanently();
          }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
};
