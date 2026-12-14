import type { BoardFolder, BoardMeta, TabbedSwipeAction } from '../types/model';
import {
  boardKindLabel,
  sortBoardsForLibrary,
  type BoardSortColumn,
  type BoardSortDirection,
} from './boardListSort';

export type LibraryViewMode = 'thumbnails' | 'list' | 'tabbed';

export const VIEW_MODE_STORAGE_KEY = 'tissuebox.viewMode';
export const TABBED_SIDEBAR_WIDTH_STORAGE_KEY = 'tissuebox.tabbedSidebarWidth.v1';
export const TABBED_SIDEBAR_VISIBLE_STORAGE_KEY = 'tissuebox.tabbedSidebarVisible.v1';
export const TABBED_COLLAPSED_GROUPS_STORAGE_KEY = 'tissuebox.tabbedCollapsedGroups.v1';
export const TABBED_LAST_BOARD_ID_STORAGE_KEY = 'tissuebox.tabbedLastBoardId.v1';

export const TABBED_RECENTS_KEY = '__recents__';
export const TABBED_UNFILED_KEY = '__unfiled__';
export const TABBED_TRASH_KEY = '__trash__';

export const TABBED_SIDEBAR_DEFAULT_WIDTH = 272;
export const TABBED_SIDEBAR_MIN_WIDTH = 216;
export const TABBED_SIDEBAR_MAX_WIDTH = 440;

export function isValidLibraryViewMode(value: string | null | undefined): value is LibraryViewMode {
  return value === 'thumbnails' || value === 'list' || value === 'tabbed';
}

export type ResolvedTabbedSwipeAction = Exclude<TabbedSwipeAction, 'none'>;

/**
 * Resolves configured primary + optional secondary swipe actions for a side,
 * dropping `'none'` and deduplicating identical entries.
 *
 * - `'trailing'` (revealed by swiping left): `[secondary, primary]` so primary sits on the outer right edge.
 * - `'leading'` (revealed by swiping right): `[primary, secondary]` so primary sits on the outer left edge.
 */
export function resolveTabbedSwipeActions(
  side: 'leading' | 'trailing',
  primary: TabbedSwipeAction | undefined,
  secondary: TabbedSwipeAction | undefined
): ResolvedTabbedSwipeAction[] {
  const ordered: ResolvedTabbedSwipeAction[] = [];
  if (primary && primary !== 'none') ordered.push(primary);
  if (secondary && secondary !== 'none' && secondary !== primary) ordered.push(secondary);
  return side === 'trailing' ? ordered.reverse() : ordered;
}

export function loadLibraryViewMode(): LibraryViewMode {
  try {
    const raw = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return isValidLibraryViewMode(raw) ? raw : 'list';
  } catch {
    return 'list';
  }
}

export function saveLibraryViewMode(mode: LibraryViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

export function clampTabbedSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return TABBED_SIDEBAR_DEFAULT_WIDTH;
  return Math.min(TABBED_SIDEBAR_MAX_WIDTH, Math.max(TABBED_SIDEBAR_MIN_WIDTH, Math.round(value)));
}

export function loadTabbedSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(TABBED_SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) return TABBED_SIDEBAR_DEFAULT_WIDTH;
    return clampTabbedSidebarWidth(Number(raw));
  } catch {
    return TABBED_SIDEBAR_DEFAULT_WIDTH;
  }
}

export function saveTabbedSidebarWidth(width: number): void {
  try {
    localStorage.setItem(TABBED_SIDEBAR_WIDTH_STORAGE_KEY, String(clampTabbedSidebarWidth(width)));
  } catch {
    // ignore storage errors
  }
}

export function loadTabbedSidebarVisible(): boolean {
  try {
    const raw = localStorage.getItem(TABBED_SIDEBAR_VISIBLE_STORAGE_KEY);
    if (raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveTabbedSidebarVisible(visible: boolean): void {
  try {
    localStorage.setItem(TABBED_SIDEBAR_VISIBLE_STORAGE_KEY, visible ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function defaultTabbedCollapsedGroups(): Set<string> {
  return new Set([TABBED_TRASH_KEY]);
}

export function loadTabbedCollapsedGroups(): Set<string> {
  try {
    const raw = localStorage.getItem(TABBED_COLLAPSED_GROUPS_STORAGE_KEY);
    if (!raw) return defaultTabbedCollapsedGroups();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaultTabbedCollapsedGroups();
    return new Set(parsed.filter((v): v is string => typeof v === 'string'));
  } catch {
    return defaultTabbedCollapsedGroups();
  }
}

export function saveTabbedCollapsedGroups(keys: ReadonlySet<string>): void {
  try {
    localStorage.setItem(
      TABBED_COLLAPSED_GROUPS_STORAGE_KEY,
      JSON.stringify(Array.from(keys).sort())
    );
  } catch {
    // ignore storage errors
  }
}

export function loadLastTabbedBoardId(): string | null {
  try {
    return localStorage.getItem(TABBED_LAST_BOARD_ID_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function saveLastTabbedBoardId(boardId: string | null): void {
  try {
    if (boardId) {
      localStorage.setItem(TABBED_LAST_BOARD_ID_STORAGE_KEY, boardId);
    } else {
      localStorage.removeItem(TABBED_LAST_BOARD_ID_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export interface TabbedFolderSection {
  key: string;
  folderId: string | null;
  name: string;
  isUnfiled: boolean;
  boards: BoardMeta[];
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function buildTabbedRecentBoards(boards: readonly BoardMeta[], limit = 10): BoardMeta[] {
  // Strictly include only boards in Tissue Box that were recently opened
  return boards
    .filter((b) => typeof b.lastOpened === 'number' && b.lastOpened > 0)
    .sort((a, b) => {
      const aOpened = a.lastOpened ?? 0;
      const bOpened = b.lastOpened ?? 0;
      if (aOpened !== bOpened) return bOpened - aOpened;
      if (a.modified !== b.modified) return b.modified - a.modified;
      return naturalCompare(a.name, b.name);
    })
    .slice(0, limit);
}

export function buildTabbedFolderSections(
  boards: readonly BoardMeta[],
  folders: readonly BoardFolder[],
  searchQuery: string,
  sortColumn: BoardSortColumn,
  sortDirection: BoardSortDirection
): { folders: TabbedFolderSection[]; unfiled: TabbedFolderSection } {
  const q = searchQuery.trim().toLowerCase();
  const isSearching = q.length > 0;

  const folderIdByBoardId = new Map<string, string>();
  const emptyFolderNameMap = new Map<string, string>();
  for (const folder of folders) {
    for (const bid of folder.boardIds) {
      if (!folderIdByBoardId.has(bid)) {
        folderIdByBoardId.set(bid, folder.id);
      }
    }
  }

  const filtered = isSearching
    ? boards.filter(
        (b) =>
          b.name.toLowerCase().includes(q) || boardKindLabel(b).toLowerCase().includes(q)
      )
    : boards;

  const byFolderId = new Map<string, BoardMeta[]>();
  const unfiledBoards: BoardMeta[] = [];
  for (const board of filtered) {
    const fid = folderIdByBoardId.get(board.id);
    if (fid) {
      const list = byFolderId.get(fid);
      if (list) list.push(board);
      else byFolderId.set(fid, [board]);
    } else {
      unfiledBoards.push(board);
    }
  }

  const effectiveSortCol: BoardSortColumn = sortColumn === 'folder' ? 'name' : sortColumn;

  const folderSections: TabbedFolderSection[] = [];
  for (const folder of folders) {
    const rawItems = byFolderId.get(folder.id) ?? [];
    const nameMatches = isSearching && folder.name.toLowerCase().includes(q);
    if (isSearching && rawItems.length === 0 && !nameMatches) {
      continue;
    }
    const sortedItems = sortBoardsForLibrary(
      rawItems,
      emptyFolderNameMap,
      effectiveSortCol,
      sortDirection,
      false
    );
    folderSections.push({
      key: folder.id,
      folderId: folder.id,
      name: folder.name,
      isUnfiled: false,
      boards: sortedItems,
    });
  }

  folderSections.sort((a, b) => {
    const cmp = naturalCompare(a.name, b.name);
    if (effectiveSortCol === 'name') {
      return sortDirection === 'asc' ? cmp : -cmp;
    }
    return cmp;
  });

  const sortedUnfiled = sortBoardsForLibrary(
    unfiledBoards,
    emptyFolderNameMap,
    effectiveSortCol,
    sortDirection,
    false
  );

  return {
    folders: folderSections,
    unfiled: {
      key: TABBED_UNFILED_KEY,
      folderId: null,
      name: 'Unfiled',
      isUnfiled: true,
      boards: sortedUnfiled,
    },
  };
}

export function nextBoardIdAfterTrashing(
  trashedId: string,
  remainingBoards: readonly BoardMeta[]
): string | null {
  const recents = buildTabbedRecentBoards(remainingBoards, 5);
  const candidate = recents.find((b) => b.id !== trashedId);
  return candidate?.id ?? remainingBoards.find((b) => b.id !== trashedId)?.id ?? null;
}
