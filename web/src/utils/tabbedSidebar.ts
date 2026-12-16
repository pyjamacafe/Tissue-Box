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

export const TABBED_SWIPE_SPRING = {
  /** Minimum horizontal travel (px) before a gesture locks horizontally and begins sliding. */
  deadzonePx: 8,
  /** Horizontal travel must exceed vertical travel by this multiplier to lock horizontally. */
  horizontalDominanceRatio: 1.75,
  /** Minimum vertical travel (px) without horizontal dominance to lock into vertical scroll. */
  verticalLockMinPx: 6,
  /** Width (px) per revealed Apple Mail action tile when snapped open. */
  actionButtonWidthPx: 64,
  /** Fraction of tray width needed on release (without flick velocity) to settle open. */
  revealFractionThreshold: 0.42,
  /** Minimum release velocity (px/s) for a brisk swipe to open the tray. */
  flickVelocityThresholdPxPerSec: 220,
  /** Minimum displacement (px) required alongside flick velocity to open the tray. */
  flickMinOffsetPx: 16,
  /** Velocity projection window (s) matching native deceleration feel. */
  velocityProjectionSec: 0.08,
  /** Apple rubber-band slope past full tray width. */
  rubberBandCoefficient: 0.55,
  /** Minimum extra pull past tray width before full-swipe auto-commit arms. */
  fullSwipeExtraPullPx: 56,
  /** Minimum fraction of row width before full-swipe auto-commit arms. */
  fullSwipeRowFraction: 0.52,
  /** Pullback hysteresis (px) before a full-swipe armed row disarms. */
  fullSwipeHysteresisPx: 14,
  /** Default fallback row width (px) when DOM measurement is unavailable. */
  defaultRowWidthPx: 240,
  /** Idle timeout (ms) after the last wheel event before releasing/settling. */
  wheelIdleEndMs: 155,
  /** Quiet gap (ms) required between wheel streams so momentum tails never start a new swipe. */
  wheelSessionGapMs: 220,
  /** Minimum peak deltaX (px) before monotonic tail decay triggers an early flick settle. */
  momentumPeakMinPx: 10,
  /** Maximum deltaX (px) of decaying tail events eligible for early flick settle. */
  momentumTailMaxPx: 1.6,
  /** Consecutive non-increasing tail events required for early flick settle. */
  momentumDecaySteps: 6,
} as const;

export type SwipeAxisIntent = 'undecided' | 'horizontal' | 'vertical';

export type SwipeReleaseOutcome =
  | { kind: 'closed' }
  | { kind: 'open'; side: 'leading' | 'trailing'; targetOffset: number }
  | { kind: 'commitPrimary'; side: 'leading' | 'trailing' };

export function getSwipeTrayWidth(actionCount: number): number {
  if (!Number.isFinite(actionCount) || actionCount <= 0) return 0;
  return actionCount * TABBED_SWIPE_SPRING.actionButtonWidthPx;
}

export function getFullSwipeThreshold(
  trayWidth: number,
  rowWidth: number = TABBED_SWIPE_SPRING.defaultRowWidthPx
): number {
  const effectiveRowWidth = Math.max(
    Number.isFinite(rowWidth) ? rowWidth : TABBED_SWIPE_SPRING.defaultRowWidthPx,
    TABBED_SWIPE_SPRING.defaultRowWidthPx
  );
  return Math.max(
    trayWidth + TABBED_SWIPE_SPRING.fullSwipeExtraPullPx,
    effectiveRowWidth * TABBED_SWIPE_SPRING.fullSwipeRowFraction
  );
}

/**
 * Evaluates whether accumulated pointer/wheel deltas represent a deliberate horizontal swipe
 * or vertical scrolling, enforcing a light 8px deadzone and horizontal dominance while
 * allowing an already-open row to be swiped back closed toward 0.
 */
export function evaluateSwipeAxisIntent(
  accumX: number,
  accumY: number,
  hasLeading: boolean,
  hasTrailing: boolean,
  baseOffset: number = 0,
  deadzonePx: number = TABBED_SWIPE_SPRING.deadzonePx,
  dominanceRatio: number = TABBED_SWIPE_SPRING.horizontalDominanceRatio
): SwipeAxisIntent {
  const absX = Math.abs(accumX);
  const absY = Math.abs(accumY);

  if (absY >= TABBED_SWIPE_SPRING.verticalLockMinPx && absX < absY * dominanceRatio) {
    return 'vertical';
  }

  if (absX < deadzonePx) {
    return 'undecided';
  }

  if (absX < absY * dominanceRatio) {
    return absY >= TABBED_SWIPE_SPRING.verticalLockMinPx ? 'vertical' : 'undecided';
  }

  if (accumX > 0 && (hasLeading || baseOffset < -0.5)) {
    return 'horizontal';
  }
  if (accumX < 0 && (hasTrailing || baseOffset > 0.5)) {
    return 'horizontal';
  }
  return 'vertical';
}

/**
 * Apple Mail-style 1:1 finger tracking inside `[0, trayWidth]` followed by smooth rubber-band
 * resistance beyond `trayWidth`. Swiping an open row back toward 0 stops cleanly at 0.
 */
export function computeAppleMailSwipeOffset(
  baseOffset: number,
  rawDragX: number,
  initialSide: 'leading' | 'trailing' | null,
  leadingCount: number,
  trailingCount: number,
  rowWidth: number = TABBED_SWIPE_SPRING.defaultRowWidthPx
): number {
  if (!Number.isFinite(baseOffset) || !Number.isFinite(rawDragX)) return 0;

  let effectiveSide: 'leading' | 'trailing' | null = null;
  if (baseOffset > 0.5) effectiveSide = 'leading';
  else if (baseOffset < -0.5) effectiveSide = 'trailing';
  else effectiveSide = initialSide;

  if (!effectiveSide) return 0;
  const actionCount = effectiveSide === 'leading' ? leadingCount : trailingCount;
  if (actionCount <= 0) return 0;

  const s = effectiveSide === 'leading' ? 1 : -1;
  const trayW = getSwipeTrayWidth(actionCount);
  const clamped = Math.max(0, (baseOffset + rawDragX) * s);
  if (clamped <= 0) return 0;
  if (clamped <= trayW) return s * clamped;

  const excess = clamped - trayW;
  const effectiveRowWidth = Math.max(
    Number.isFinite(rowWidth) ? rowWidth : TABBED_SWIPE_SPRING.defaultRowWidthPx,
    TABBED_SWIPE_SPRING.defaultRowWidthPx
  );
  const overLimit = Math.max(effectiveRowWidth * 0.65, 140);
  const c = TABBED_SWIPE_SPRING.rubberBandCoefficient;
  const rubber = trayW + (excess * c * overLimit) / (excess * c + overLimit);
  return s * rubber;
}

/**
 * Resolves whether deep full-swipe pull is armed, with pullback hysteresis so the
 * expanded primary tile does not chatter near the threshold.
 */
export function resolveFullSwipeArmed(
  visualOffset: number,
  currentlyArmed: 'leading' | 'trailing' | null,
  leadingCount: number,
  trailingCount: number,
  rowWidth: number = TABBED_SWIPE_SPRING.defaultRowWidthPx
): 'leading' | 'trailing' | null {
  if (!Number.isFinite(visualOffset)) return null;

  if (visualOffset > 0.5 && leadingCount > 0) {
    const trayW = getSwipeTrayWidth(leadingCount);
    const threshold = getFullSwipeThreshold(trayW, rowWidth);
    const disarm = Math.max(trayW + 8, threshold - TABBED_SWIPE_SPRING.fullSwipeHysteresisPx);
    if (currentlyArmed === 'leading') {
      return visualOffset >= disarm ? 'leading' : null;
    }
    return visualOffset >= threshold ? 'leading' : null;
  }

  if (visualOffset < -0.5 && trailingCount > 0) {
    const absOff = -visualOffset;
    const trayW = getSwipeTrayWidth(trailingCount);
    const threshold = getFullSwipeThreshold(trayW, rowWidth);
    const disarm = Math.max(trayW + 8, threshold - TABBED_SWIPE_SPRING.fullSwipeHysteresisPx);
    if (currentlyArmed === 'trailing') {
      return absOff >= disarm ? 'trailing' : null;
    }
    return absOff >= threshold ? 'trailing' : null;
  }

  return null;
}

/**
 * Resolves the Apple Mail 3-stage release outcome: closed (0), snapped open to ±trayWidth,
 * or full-swipe primary commit (velocity alone never triggers full-swipe commit).
 */
export function resolveSwipeRelease(
  visualOffset: number,
  velocityXPxPerSec: number,
  fullSwipeArmedSide: 'leading' | 'trailing' | null,
  leadingCount: number,
  trailingCount: number
): SwipeReleaseOutcome {
  if (!Number.isFinite(visualOffset)) return { kind: 'closed' };
  const safeVx = Number.isFinite(velocityXPxPerSec) ? velocityXPxPerSec : 0;

  if (fullSwipeArmedSide === 'leading' && leadingCount > 0 && visualOffset > 0) {
    return { kind: 'commitPrimary', side: 'leading' };
  }
  if (fullSwipeArmedSide === 'trailing' && trailingCount > 0 && visualOffset < 0) {
    return { kind: 'commitPrimary', side: 'trailing' };
  }

  if (visualOffset > 0.5 && leadingCount > 0) {
    const trayW = getSwipeTrayWidth(leadingCount);
    const projected = visualOffset + safeVx * TABBED_SWIPE_SPRING.velocityProjectionSec;
    const isBriskOpenFlick =
      visualOffset >= TABBED_SWIPE_SPRING.flickMinOffsetPx &&
      safeVx >= TABBED_SWIPE_SPRING.flickVelocityThresholdPxPerSec;
    if (
      visualOffset >= trayW * TABBED_SWIPE_SPRING.revealFractionThreshold ||
      (isBriskOpenFlick && projected >= trayW * TABBED_SWIPE_SPRING.revealFractionThreshold)
    ) {
      return { kind: 'open', side: 'leading', targetOffset: trayW };
    }
    return { kind: 'closed' };
  }

  if (visualOffset < -0.5 && trailingCount > 0) {
    const absOff = -visualOffset;
    const trayW = getSwipeTrayWidth(trailingCount);
    const projectedAbs = absOff - safeVx * TABBED_SWIPE_SPRING.velocityProjectionSec;
    const isBriskOpenFlick =
      absOff >= TABBED_SWIPE_SPRING.flickMinOffsetPx &&
      -safeVx >= TABBED_SWIPE_SPRING.flickVelocityThresholdPxPerSec;
    if (
      absOff >= trayW * TABBED_SWIPE_SPRING.revealFractionThreshold ||
      (isBriskOpenFlick && projectedAbs >= trayW * TABBED_SWIPE_SPRING.revealFractionThreshold)
    ) {
      return { kind: 'open', side: 'trailing', targetOffset: -trayW };
    }
    return { kind: 'closed' };
  }

  return { kind: 'closed' };
}

/**
 * Returns the primary action executed when releasing a full-swipe pull.
 */
export function getPrimarySwipeAction<T>(
  side: 'leading' | 'trailing',
  leadingActions: readonly T[],
  trailingActions: readonly T[]
): T | null {
  if (side === 'leading') {
    return leadingActions.length > 0 ? leadingActions[0] : null;
  }
  return trailingActions.length > 0 ? trailingActions[trailingActions.length - 1] : null;
}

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
