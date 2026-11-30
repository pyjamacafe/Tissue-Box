import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardFolder, BoardMeta, ThemeMode, TrashEntry } from '../types/model';
import { Icon } from './Icons';
import { ConfirmModal, PromptModal } from './Modals';

type SidebarSection =
  | { kind: 'all' }
  | { kind: 'unimported' }
  | { kind: 'recents' }
  | { kind: 'trash' }
  | { kind: 'folder'; id: string };

type ViewMode = 'thumbnails' | 'list';
type SortMode = 'modified' | 'created' | 'name';

interface WelcomeScreenProps {
  boards: BoardMeta[];
  folders: BoardFolder[];
  trashedBoards: TrashEntry[];
  thumbnails: Record<string, string>;
  themeMode: ThemeMode;
  onCycleThemeMode: () => void;
  onCreateBoard: (folderId?: string) => void;
  onOpenBoard: (id: string) => void;
  onImportUnimportedBoard: (id: string) => void;
  onOpenWBFile: () => void;
  onDropWBFile: (file: File) => void;
  onDropPDFFile: (file: File) => void;
  onRenameBoard: (id: string, name: string) => void;
  onTogglePinBoard: (id: string) => void;
  onMoveBoardToFolder: (boardId: string, folderId: string | null) => void;
  onExportBoardPNG: (id: string) => void;
  onExportBoardJPEG: (id: string) => void;
  onExportBoardPDF: (id: string) => void;
  onExportBoardScenesPDF: (id: string) => void;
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

function formatRelativeDate(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function timeGroupLabel(b: BoardMeta): string {
  if (b.isPinned) return 'Pinned';
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const startWeek = startToday - 7 * 86_400_000;
  if (b.modified >= startToday) return 'Today';
  if (b.modified >= startYesterday) return 'Yesterday';
  if (b.modified >= startWeek) return 'This Week';
  return 'Earlier';
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = (props) => {
  const [section, setSection] = useState<SidebarSection>({ kind: 'all' });
  const [viewMode, setViewMode] = useState<ViewMode>(
    () => (localStorage.getItem('tissuebox.viewMode') as ViewMode) || 'thumbnails'
  );
  const [sortMode, setSortMode] = useState<SortMode>(
    () => (localStorage.getItem('tissuebox.sortMode') as SortMode) || 'modified'
  );
  const [searchText, setSearchText] = useState('');
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [renameFolder, setRenameFolder] = useState<BoardFolder | null>(null);
  const [renameBoard, setRenameBoard] = useState<BoardMeta | null>(null);
  const [inlineRenameId, setInlineRenameId] = useState<string | null>(null);
  const [inlineRenameText, setInlineRenameText] = useState('');
  const [showEmptyTrashConfirm, setShowEmptyTrashConfirm] = useState(false);
  const [permDeleteEntry, setPermDeleteEntry] = useState<TrashEntry | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    board: BoardMeta;
    x: number;
    y: number;
  } | null>(null);
  const [trashContextMenu, setTrashContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [activeSubmenu, setActiveSubmenu] = useState<'folder' | 'export' | null>(null);
  const [draggedBoardId, setDraggedBoardId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const [undoToast, setUndoToast] = useState<{ name: string; trashId: string } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const openClickTimerRef = useRef<{ id: string; timer: number } | null>(null);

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
    localStorage.setItem('tissuebox.sortMode', sortMode);
  }, [sortMode]);

  // Welcome keyboard shortcuts (Ctrl/Cmd+N, Ctrl/Cmd+F, Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        props.onCreateBoard(section.kind === 'folder' ? section.id : undefined);
      } else if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        props.onOpenWBFile();
      } else if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          setActiveSubmenu(null);
        } else if (searchText) {
          setSearchText('');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [section, contextMenu, searchText]);

  const recentBoards = useMemo(() => {
    const cutoff = Date.now() - 7 * 86_400_000;
    return props.boards.filter((b) => b.modified >= cutoff);
  }, [props.boards]);

  const unimportedCount = useMemo(
    () => props.boards.filter((b) => b.isUnimported).length,
    [props.boards]
  );

  const filteredBoards = useMemo(() => {
    let list = props.boards;
    if (section.kind === 'recents') {
      list = recentBoards;
    } else if (section.kind === 'unimported') {
      list = props.boards.filter((b) => b.isUnimported);
    } else if (section.kind === 'folder') {
      const folder = props.folders.find((f) => f.id === section.id);
      const idSet = new Set(folder?.boardIds ?? []);
      list = list.filter((b) => idSet.has(b.id));
    }

    const q = searchText.trim().toLowerCase();
    if (q) {
      list = list.filter((b) => b.name.toLowerCase().includes(q));
    }

    return [...list].sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      if (sortMode === 'name') return a.name.localeCompare(b.name);
      if (sortMode === 'created') return b.created - a.created;
      return b.modified - a.modified;
    });
  }, [props.boards, props.folders, recentBoards, section, searchText, sortMode]);

  const timeGroups = useMemo(() => {
    const order = ['Pinned', 'Today', 'Yesterday', 'This Week', 'Earlier'];
    const map = new Map<string, BoardMeta[]>();
    for (const b of filteredBoards) {
      const g = timeGroupLabel(b);
      const arr = map.get(g) ?? [];
      arr.push(b);
      map.set(g, arr);
    }
    return order.filter((k) => map.has(k)).map((k) => ({ title: k, boards: map.get(k)! }));
  }, [filteredBoards]);

  const sectionTitle =
    section.kind === 'all'
      ? 'All Tissues'
      : section.kind === 'unimported'
      ? 'Unimported'
      : section.kind === 'recents'
      ? 'Recents'
      : section.kind === 'trash'
      ? 'Recently Deleted'
      : props.folders.find((f) => f.id === section.id)?.name ?? 'Folder';

  const countLabel =
    section.kind === 'trash'
      ? `${props.trashedBoards.length} ${props.trashedBoards.length === 1 ? 'item' : 'items'} · Kept 30 days`
      : `${filteredBoards.length} ${filteredBoards.length === 1 ? 'tissue' : 'tissues'}`;

  const closeContextMenu = () => {
    setContextMenu(null);
    setTrashContextMenu(null);
    setActiveSubmenu(null);
  };

  const openBoardContextMenu = (board: BoardMeta, clientX: number, clientY: number) => {
    const menuW = 210;
    const menuH = 265;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const x = Math.max(10, Math.min(clientX, vw - menuW - 10));
    const y = Math.max(10, Math.min(clientY, vh - menuH - 10));
    setActiveSubmenu(null);
    setContextMenu({ board, x, y });
  };

  const handleTrashWithToast = (board: BoardMeta) => {
    closeContextMenu();
    props.onTrashBoard(board.id);
    setUndoToast({ name: board.name, trashId: board.id });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setUndoToast(null), 5000);
  };

  return (
    <div
      className="welcome-shell"
      onClick={closeContextMenu}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer.files);
        const wb = files.find((f) => f.name.toLowerCase().endsWith('.wb'));
        if (wb) {
          e.preventDefault();
          props.onDropWBFile(wb);
          return;
        }
        const pdf = files.find(
          (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
        );
        if (pdf) {
          e.preventDefault();
          props.onDropPDFFile(pdf);
        }
      }}
    >
      {/* Sidebar */}
      <aside className={`welcome-sidebar ${sidebarOpen ? 'open' : ''}`} data-tour-id="welcome-sidebar">
        <div className="sidebar-brand">
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="Tissue Box" className="sidebar-logo" />
          <span className="sidebar-title">Tissue Box</span>
        </div>

        <div className="sidebar-scroll">
          <div className="sidebar-section-label">Library</div>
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
              if (draggedBoardId) {
                e.preventDefault();
                setDropTargetKey('all');
              }
            }}
            onDragLeave={() => setDropTargetKey(null)}
            onDrop={() => {
              if (draggedBoardId) props.onMoveBoardToFolder(draggedBoardId, null);
              setDraggedBoardId(null);
              setDropTargetKey(null);
            }}
          >
            <Icon name="thumbnails" size={15} />
            <span className="sidebar-row-label">All Tissues</span>
            <span className="sidebar-count">{props.boards.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-row ${section.kind === 'unimported' ? 'active' : ''}`}
            onClick={() => {
              setSection({ kind: 'unimported' });
              setSidebarOpen(false);
            }}
          >
            <Icon name="externalLink" size={15} />
            <span className="sidebar-row-label">Unimported</span>
            <span className={`sidebar-count ${unimportedCount > 0 ? 'unimported-accent' : ''}`}>
              {unimportedCount}
            </span>
          </button>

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
            className={`sidebar-row ${section.kind === 'trash' ? 'active' : ''}`}
            onClick={() => {
              setSection({ kind: 'trash' });
              setSidebarOpen(false);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setContextMenu(null);
              setActiveSubmenu(null);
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
                <div
                  key={folder.id}
                  className={`sidebar-row folder-row ${active ? 'active' : ''} ${
                    dropTargetKey === folder.id ? 'drop-target' : ''
                  }`}
                  onClick={() => {
                    setSection({ kind: 'folder', id: folder.id });
                    setSidebarOpen(false);
                  }}
                  onDragOver={(e) => {
                    if (draggedBoardId) {
                      e.preventDefault();
                      setDropTargetKey(folder.id);
                    }
                  }}
                  onDragLeave={() => setDropTargetKey(null)}
                  onDrop={() => {
                    if (draggedBoardId) props.onMoveBoardToFolder(draggedBoardId, folder.id);
                    setDraggedBoardId(null);
                    setDropTargetKey(null);
                  }}
                >
                  <Icon name="folder" size={15} className="folder-icon" />
                  <span className="sidebar-row-label">{folder.name}</span>
                  <span className="sidebar-count">{folder.boardIds.length}</span>
                  <div className="folder-hover-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="row-icon-btn"
                      title="Rename Folder"
                      onClick={() => setRenameFolder(folder)}
                    >
                      <Icon name="rename" size={12} />
                    </button>
                    <button
                      type="button"
                      className="row-icon-btn destructive"
                      title="Delete Folder"
                      onClick={() => {
                        if (active) setSection({ kind: 'all' });
                        props.onDeleteFolder(folder.id);
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                </div>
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
                title="About Tissue Box"
                aria-label="About Tissue Box"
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
              className="mini-icon-btn mobile-menu-btn"
              title="Toggle Sidebar"
              onClick={() => setSidebarOpen((v) => !v)}
            >
              <Icon name="list" size={16} />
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
                <button
                  type="button"
                  className="primary-pill-btn"
                  title="New Tissue (Ctrl/⌘N)"
                  onClick={() => props.onCreateBoard(section.kind === 'folder' ? section.id : undefined)}
                >
                  <Icon name="plus" size={15} />
                  <span>New Tissue</span>
                </button>
                <button
                  type="button"
                  className="titlebar-icon-btn"
                  title="Open .wb or .pdf File (Ctrl/⌘O)"
                  aria-label="Open .wb or .pdf File"
                  onClick={props.onOpenWBFile}
                >
                  <Icon name="openFile" size={17} />
                </button>
                <select
                  className="sort-select"
                  value={sortMode}
                  aria-label="Sort tissues"
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                >
                  <option value="modified">Date Modified</option>
                  <option value="created">Date Created</option>
                  <option value="name">Name</option>
                </select>
                <button
                  type="button"
                  className="titlebar-icon-btn"
                  title={viewMode === 'thumbnails' ? 'Switch to List View' : 'Switch to Grid View'}
                  onClick={() => setViewMode((v) => (v === 'thumbnails' ? 'list' : 'thumbnails'))}
                >
                  <Icon name={viewMode === 'thumbnails' ? 'list' : 'thumbnails'} size={17} />
                </button>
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

        <div className="welcome-privacy-banner" role="note" aria-label="Local storage privacy notice">
          <Icon name="lock" size={13} className="welcome-privacy-icon" />
          <span>
            <strong>100% Local &amp; Private:</strong> No files are uploaded to any server — all your
            tissues, PDFs, and data are saved locally on this device and never uploaded anywhere.
          </span>
        </div>

        <div className="welcome-content">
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
                  : 'Sketch ideas like on a café napkin, or drop any .wb or .pdf file here.'}
              </p>
              <div className="empty-actions">
                {searchText ? (
                  <button type="button" className="secondary-pill-btn" onClick={() => setSearchText('')}>
                    Clear Search
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="primary-pill-btn"
                      onClick={() =>
                        props.onCreateBoard(section.kind === 'folder' ? section.id : undefined)
                      }
                    >
                      <Icon name="plus" size={14} />
                      <span>New Tissue</span>
                    </button>
                    <button type="button" className="secondary-pill-btn" onClick={props.onOpenWBFile}>
                      <Icon name="openFile" size={14} />
                      <span>Open File</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : viewMode === 'thumbnails' ? (
            (() => {
              const importedCards =
                section.kind === 'all'
                  ? filteredBoards.filter((b) => !b.isUnimported)
                  : filteredBoards;
              const unimportedCards =
                section.kind === 'all'
                  ? filteredBoards.filter((b) => b.isUnimported)
                  : [];

              const renderBoardCard = (board: BoardMeta) => (
                <div
                  key={board.id}
                  className="board-card"
                  draggable
                  onDragStart={() => setDraggedBoardId(board.id)}
                  onDragEnd={() => {
                    setDraggedBoardId(null);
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
                        {board.isUnimported && (
                          <span className="card-unimported-badge" title="Linked PDF (not imported)">
                            Unimported
                          </span>
                        )}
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
                        if (contextMenu?.board.id === board.id) {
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
                          <div className="board-card-name">{board.name}</div>
                          <div className="board-card-date">{formatRelativeDate(board.modified)}</div>
                        </>
                      )}
                    </div>
                    {inlineRenameId !== board.id && (
                      <div className="board-card-footer-actions">
                        {board.isUnimported && (
                          <button
                            type="button"
                            className="unimported-import-btn"
                            data-tooltip="Import PDF into All Tissues"
                            aria-label="Import PDF into All Tissues"
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelPendingOpen();
                              props.onImportUnimportedBoard(board.id);
                            }}
                          >
                            <Icon name="download" size={12} />
                            <span>Import</span>
                          </button>
                        )}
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
              );

              return (
                <>
                  {importedCards.length > 0 && (
                    <div className="boards-grid">{importedCards.map(renderBoardCard)}</div>
                  )}
                  {unimportedCards.length > 0 && (
                    <div className="unimported-section">
                      <div className="unimported-section-header">
                        <Icon name="externalLink" size={13} />
                        <span>Unimported PDFs</span>
                        <span className="unimported-section-count">{unimportedCards.length}</span>
                      </div>
                      <div className="boards-grid">{unimportedCards.map(renderBoardCard)}</div>
                    </div>
                  )}
                </>
              );
            })()
          ) : (
            <div className="boards-list-groups">
              {timeGroups.map((group) => (
                <div key={group.title} className="time-group">
                  <div className="time-group-header">{group.title}</div>
                  {group.boards.map((board) => (
                    <div
                      key={board.id}
                      className="board-list-row"
                      draggable
                      onDragStart={() => setDraggedBoardId(board.id)}
                      onDragEnd={() => {
                        setDraggedBoardId(null);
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
                      <div className="list-mini-thumb">
                        {props.thumbnails[board.id] ? (
                          <img src={props.thumbnails[board.id]} alt="" />
                        ) : (
                          <div className="blank-napkin-preview" />
                        )}
                      </div>
                      <div className="list-board-info">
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
                            <div className="board-card-name">
                              {board.isPinned && <Icon name="pin" size={12} className="inline-pin" />}
                              <span>{board.name}</span>
                              {board.isPDF && (
                                <span className="list-pdf-badge">
                                  PDF{board.pdfPageCount ? ` · ${board.pdfPageCount}p` : ''}
                                </span>
                              )}
                              {board.isUnimported && (
                                <span className="list-unimported-badge">Unimported</span>
                              )}
                            </div>
                            <div className="board-card-date">{formatRelativeDate(board.modified)}</div>
                          </>
                        )}
                      </div>
                      <div className="list-board-actions" onClick={(e) => e.stopPropagation()}>
                        {board.isUnimported && (
                          <button
                            type="button"
                            className="unimported-import-btn"
                            data-tooltip="Import PDF into All Tissues"
                            onClick={() => props.onImportUnimportedBoard(board.id)}
                          >
                            <Icon name="download" size={12} />
                            <span>Import</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="row-icon-btn"
                          title={board.isPinned ? 'Unpin' : 'Pin'}
                          onClick={() => props.onTogglePinBoard(board.id)}
                        >
                          <Icon name={board.isPinned ? 'pinSlash' : 'pin'} size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn"
                          title="Rename"
                          onClick={() => setRenameBoard(board)}
                        >
                          <Icon name="rename" size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn"
                          title="More Actions"
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            if (contextMenu?.board.id === board.id) {
                              closeContextMenu();
                            } else {
                              openBoardContextMenu(board, rect.left - 140, rect.bottom + 6);
                            }
                          }}
                        >
                          <Icon name="more" size={14} />
                        </button>
                        <button
                          type="button"
                          className="row-icon-btn destructive"
                          title="Move to Trash"
                          onClick={() => handleTrashWithToast(board)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {undoToast && (
          <div className="glass-capsule undo-toast">
            <span>Moved “{undoToast.name}” to Trash</span>
            <button
              type="button"
              className="accent-chip-btn"
              onClick={() => {
                props.onRestoreTrash(undoToast.trashId);
                setUndoToast(null);
              }}
            >
              Undo
            </button>
          </div>
        )}
      </main>

      {contextMenu && (() => {
        const board = contextMenu.board;
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
        const openLeft = contextMenu.x + 210 + 195 > vw;
        return (
          <div
            className="glass-surface card-dropdown board-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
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
    </div>
  );
};
