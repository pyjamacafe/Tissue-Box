import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  isValidTabbedSwipeAction,
  type BoardFolder,
  type BoardMeta,
} from '../types/model';
import { drawingStore } from '../store/drawingStore';
import {
  buildTabbedFolderSections,
  buildTabbedRecentBoards,
  clampTabbedSidebarWidth,
  isValidLibraryViewMode,
  nextBoardIdAfterTrashing,
  resolveTabbedSwipeActions,
  TABBED_SIDEBAR_DEFAULT_WIDTH,
  TABBED_SIDEBAR_MAX_WIDTH,
  TABBED_SIDEBAR_MIN_WIDTH,
} from '../utils/tabbedSidebar';
import { buildBoardUrl, isDedicatedWindowFromLocation } from '../utils/boardUrl';

describe('tabbedSidebar helpers', () => {
  it('validates library view modes including tabbed', () => {
    expect(isValidLibraryViewMode('thumbnails')).toBe(true);
    expect(isValidLibraryViewMode('list')).toBe(true);
    expect(isValidLibraryViewMode('tabbed')).toBe(true);
    expect(isValidLibraryViewMode('invalid')).toBe(false);
    expect(isValidLibraryViewMode(null)).toBe(false);
  });

  it('clamps sidebar widths safely', () => {
    expect(clampTabbedSidebarWidth(100)).toBe(TABBED_SIDEBAR_MIN_WIDTH);
    expect(clampTabbedSidebarWidth(900)).toBe(TABBED_SIDEBAR_MAX_WIDTH);
    expect(clampTabbedSidebarWidth(299.6)).toBe(300);
    expect(clampTabbedSidebarWidth(Number.NaN)).toBe(TABBED_SIDEBAR_DEFAULT_WIDTH);
  });

  it('builds folder sections including empty folders, unfiled, pins, and search filtering', () => {
    const boards: BoardMeta[] = [
      { id: 'b1', name: 'Design Doc', created: 100, modified: 500, isPinned: false, isMarkdown: true },
      { id: 'b2', name: 'Sketch', created: 200, modified: 400, isPinned: false },
      { id: 'b3', name: 'Quarterly PDF', created: 300, modified: 300, isPinned: false, isPDF: true, pdfPageCount: 8 },
      { id: 'b4', name: 'Pinned Idea', created: 50, modified: 100, isPinned: true },
    ];
    const folders: BoardFolder[] = [
      { id: 'f1', name: 'Work', boardIds: ['b1', 'b3'] },
      { id: 'f2', name: 'Archive', boardIds: [] },
    ];

    const full = buildTabbedFolderSections(boards, folders, '', 'name', 'asc');
    expect(full.folders.map((f) => f.name)).toEqual(['Archive', 'Work']);
    expect(full.folders[0].boards).toEqual([]);
    expect(full.folders[1].boards.map((b) => b.id)).toEqual(['b1', 'b3']);
    expect(full.unfiled.boards.map((b) => b.id)).toEqual(['b4', 'b2']);

    const filtered = buildTabbedFolderSections(boards, folders, 'pdf', 'modified', 'desc');
    expect(filtered.folders.map((f) => f.folderId)).toEqual(['f1']);
    expect(filtered.folders[0].boards.map((b) => b.id)).toEqual(['b3']);
    expect(filtered.unfiled.boards).toEqual([]);
  });

  it('strictly includes only recently opened library boards in Recents and selects next after trash', () => {
    const boards: BoardMeta[] = [
      { id: 'a', name: 'Old Opened Recently', created: 1, modified: 10, lastOpened: 900, isPinned: false },
      { id: 'b', name: 'Opened Earlier', created: 1, modified: 500, lastOpened: 400, isPinned: false },
      { id: 'c', name: 'Never Opened', created: 1, modified: 1000, isPinned: false },
    ];
    expect(buildTabbedRecentBoards(boards, 10).map((b) => b.id)).toEqual(['a', 'b']);
    expect(buildTabbedRecentBoards(boards, 1).map((b) => b.id)).toEqual(['a']);
    // When no opened boards remain, nextBoardIdAfterTrashing still falls back cleanly to remaining boards
    expect(nextBoardIdAfterTrashing('a', boards.filter((x) => x.id !== 'a'))).toBe('b');
    expect(nextBoardIdAfterTrashing('b', [boards[2]])).toBe('c');
    expect(nextBoardIdAfterTrashing('a', [])).toBeNull();
  });

  it('builds and parses dedicated window board URLs', () => {
    const url = buildBoardUrl('https://example.com/app/', 'abc123', { dedicated: true });
    expect(url).toBe('/app/?tissue=abc123&window=dedicated');
    expect(isDedicatedWindowFromLocation('?tissue=abc123&window=dedicated')).toBe(true);
    expect(isDedicatedWindowFromLocation('?tissue=abc123')).toBe(false);

    const cleared = buildBoardUrl('https://example.com/app/?tissue=abc123&window=dedicated', null);
    expect(cleared).toBe('/app/');
  });

  it('validates, resolves, and round-trips configurable tabbed swipe actions', () => {
    expect(isValidTabbedSwipeAction('trash')).toBe(true);
    expect(isValidTabbedSwipeAction('moveToFolder')).toBe(true);
    expect(isValidTabbedSwipeAction('none')).toBe(true);
    expect(isValidTabbedSwipeAction('bogus')).toBe(false);
    expect(isValidTabbedSwipeAction(123)).toBe(false);

    // Trailing (swipe left) puts primary on outer right edge
    expect(resolveTabbedSwipeActions('trailing', 'trash', 'rename')).toEqual(['rename', 'trash']);
    // Leading (swipe right) puts primary on outer left edge
    expect(resolveTabbedSwipeActions('leading', 'pin', 'openWindow')).toEqual(['pin', 'openWindow']);
    // Deduplication & 'none' filtering
    expect(resolveTabbedSwipeActions('trailing', 'trash', 'trash')).toEqual(['trash']);
    expect(resolveTabbedSwipeActions('leading', 'none', 'exportPDF')).toEqual(['exportPDF']);
    expect(resolveTabbedSwipeActions('trailing', 'none', 'none')).toEqual([]);

    // Defaults
    expect(DEFAULT_APP_SETTINGS.tabbedSwipeLeftAction).toBe('trash');
    expect(DEFAULT_APP_SETTINGS.tabbedSwipeLeftSecondaryAction).toBe('none');
    expect(DEFAULT_APP_SETTINGS.tabbedSwipeRightAction).toBe('pin');
    expect(DEFAULT_APP_SETTINGS.tabbedSwipeRightSecondaryAction).toBe('none');

    // Portable settings JSON round-trip
    const prev = { ...drawingStore.getSnapshot().appSettings };
    try {
      drawingStore.setAppSettings({
        tabbedSwipeLeftAction: 'exportPDF',
        tabbedSwipeLeftSecondaryAction: 'rename',
        tabbedSwipeRightAction: 'moveToFolder',
        tabbedSwipeRightSecondaryAction: 'openWindow',
      });
      const json = drawingStore.exportSettingsJson();

      drawingStore.setAppSettings({
        tabbedSwipeLeftAction: 'none',
        tabbedSwipeLeftSecondaryAction: 'none',
        tabbedSwipeRightAction: 'none',
        tabbedSwipeRightSecondaryAction: 'none',
      });
      drawingStore.importSettingsJson(json);

      const restored = drawingStore.getSnapshot().appSettings;
      expect(restored.tabbedSwipeLeftAction).toBe('exportPDF');
      expect(restored.tabbedSwipeLeftSecondaryAction).toBe('rename');
      expect(restored.tabbedSwipeRightAction).toBe('moveToFolder');
      expect(restored.tabbedSwipeRightSecondaryAction).toBe('openWindow');
    } finally {
      drawingStore.setAppSettings(prev);
    }
  });
});
