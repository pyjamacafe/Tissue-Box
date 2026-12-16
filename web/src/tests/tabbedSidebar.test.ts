import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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
  computeAppleMailSwipeOffset,
  evaluateSwipeAxisIntent,
  getFullSwipeThreshold,
  getPrimarySwipeAction,
  getSwipeTrayWidth,
  isValidLibraryViewMode,
  nextBoardIdAfterTrashing,
  resolveFullSwipeArmed,
  resolveSwipeRelease,
  resolveTabbedSwipeActions,
  saveTabbedCollapsedGroups,
  TABBED_SIDEBAR_DEFAULT_WIDTH,
  TABBED_SIDEBAR_MAX_WIDTH,
  TABBED_SIDEBAR_MIN_WIDTH,
} from '../utils/tabbedSidebar';
import { buildBoardUrl, isDedicatedWindowFromLocation } from '../utils/boardUrl';
import { TabbedSidebar, type TabbedSidebarProps } from '../components/TabbedSidebar';
import {
  resetAllTabbedSwipes,
  resetTabbedSwipesOnVerticalScroll,
} from '../components/TabbedSwipeRow';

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

  it('enforces horizontal intent lock with 8px deadzone and vertical dominance guard', () => {
    // Below 8px deadzone: accidental horizontal trackpad drift stays undecided (row does not slide)
    expect(evaluateSwipeAxisIntent(6, 0, true, true)).toBe('undecided');
    expect(evaluateSwipeAxisIntent(-7.9, 1, true, true)).toBe('undecided');

    // Vertical scroll with diagonal horizontal noise locks vertical immediately
    expect(evaluateSwipeAxisIntent(8, 12, true, true)).toBe('vertical');
    expect(evaluateSwipeAxisIntent(18, 14, true, true)).toBe('vertical'); // 18 < 14 * 1.75 (24.5)
    expect(evaluateSwipeAxisIntent(-20, -15, true, true)).toBe('vertical');

    // Clear horizontal dominance past deadzone locks horizontal only when that side has actions
    expect(evaluateSwipeAxisIntent(16, 4, true, true)).toBe('horizontal');
    expect(evaluateSwipeAxisIntent(-20, 6, true, true)).toBe('horizontal');
    expect(evaluateSwipeAxisIntent(20, 4, false, true)).toBe('vertical'); // no leading actions
    expect(evaluateSwipeAxisIntent(-20, 4, true, false)).toBe('vertical'); // no trailing actions

    // Swiping an already-open trailing row back right to close it is allowed even when leading is empty
    expect(evaluateSwipeAxisIntent(14, 0, false, true, -64)).toBe('horizontal');
  });

  it('tracks 1:1 inside tray width, rubber-bands smoothly past tray width, and clamps at 0 when closing', () => {
    expect(computeAppleMailSwipeOffset(0, 80, 'leading', 0, 1)).toBe(0);
    expect(computeAppleMailSwipeOffset(0, Number.NaN, 'leading', 1, 1)).toBe(0);
    expect(getSwipeTrayWidth(1)).toBe(64);
    expect(getSwipeTrayWidth(2)).toBe(128);

    // Exact 1:1 inside [0, trayWidth]
    expect(computeAppleMailSwipeOffset(0, -40, 'trailing', 1, 1)).toBe(-40);
    expect(computeAppleMailSwipeOffset(0, -64, 'trailing', 1, 1)).toBe(-64);

    // Progressive Apple rubber-band resistance beyond trayWidth
    const mildOver = computeAppleMailSwipeOffset(0, -120, 'trailing', 1, 1, 240);
    expect(mildOver).toBeLessThan(-64);
    expect(mildOver).toBeGreaterThan(-120);

    // Swiping an open row back past center stops cleanly at 0 without crossing into opposite actions
    expect(computeAppleMailSwipeOffset(-64, 150, 'trailing', 1, 1, 240)).toBe(0);
  });

  it('implements Apple Mail 3-stage release outcomes (closed, snapped open, full-swipe commit with hysteresis)', () => {
    const leading = resolveTabbedSwipeActions('leading', 'pin', 'openWindow'); // ['pin', 'openWindow']
    const trailing = resolveTabbedSwipeActions('trailing', 'trash', 'rename'); // ['rename', 'trash']

    // Stage 1: Short nudge without brisk flick springs closed
    expect(resolveSwipeRelease(-20, -40, null, 1, 1)).toEqual({ kind: 'closed' });

    // Stage 2: Partial swipe past 42% trayWidth (or brisk flick) snaps OPEN to ±trayWidth
    expect(resolveSwipeRelease(-30, 0, null, 1, 1)).toEqual({
      kind: 'open',
      side: 'trailing',
      targetOffset: -64,
    });
    expect(resolveSwipeRelease(36, 260, null, 2, 1)).toEqual({
      kind: 'open',
      side: 'leading',
      targetOffset: 128,
    });

    // Velocity alone never triggers full-swipe commit when not pulled past fullSwipeThreshold
    expect(resolveSwipeRelease(-80, -1200, null, 1, 1)).toEqual({
      kind: 'open',
      side: 'trailing',
      targetOffset: -64,
    });

    // Stage 3: Full-swipe threshold + pullback hysteresis + commitPrimary release
    const fullThresh = getFullSwipeThreshold(64, 240);
    expect(resolveFullSwipeArmed(-(fullThresh - 1), null, 1, 1, 240)).toBeNull();
    expect(resolveFullSwipeArmed(-fullThresh, null, 1, 1, 240)).toBe('trailing');
    expect(resolveFullSwipeArmed(-(fullThresh - 10), 'trailing', 1, 1, 240)).toBe('trailing');
    expect(resolveFullSwipeArmed(-(fullThresh - 16), 'trailing', 1, 1, 240)).toBeNull();

    expect(resolveSwipeRelease(-(fullThresh + 5), 0, 'trailing', 1, 1)).toEqual({
      kind: 'commitPrimary',
      side: 'trailing',
    });

    // Primary action mapping for full-swipe commit
    expect(getPrimarySwipeAction('leading', leading, trailing)).toBe('pin');
    expect(getPrimarySwipeAction('trailing', leading, trailing)).toBe('trash');
  });

  it('never renders exposed swipe panels at rest or when switching selected tabs', () => {
    saveTabbedCollapsedGroups(new Set());
    const boards: BoardMeta[] = [
      { id: 'b1', name: 'Alpha', created: 1, modified: 200, lastOpened: 300, isPinned: false },
      { id: 'b2', name: 'Beta', created: 1, modified: 100, lastOpened: 200, isPinned: true },
    ];
    const makeProps = (activeBoardId: string): TabbedSidebarProps => ({
      boards,
      folders: [],
      trashedBoards: [],
      activeBoardId,
      selectedTrashId: null,
      viewMode: 'tabbed',
      onChangeViewMode: () => {},
      themeMode: 'light',
      onCycleThemeMode: () => {},
      onSelectBoard: () => {},
      onOpenBoardInDedicatedWindow: () => {},
      onSelectTrash: () => {},
      onCreateBoard: () => {},
      onCreateMarkdown: () => {},
      onOpenWBFile: () => {},
      onDropFiles: () => {},
      onRenameBoard: () => {},
      onTogglePinBoard: () => {},
      onMoveBoardToFolder: () => {},
      onExportBoardPNG: () => {},
      onExportBoardJPEG: () => {},
      onExportBoardPDF: () => {},
      onExportBoardScenesPDF: () => {},
      onExportBoardMarkdown: () => {},
      onExportBoardHTML: () => {},
      onExportBoardWB: () => {},
      onTrashBoard: () => {},
      onRestoreTrash: () => {},
      onPermanentDeleteTrash: () => {},
      onEmptyTrash: () => {},
      onCreateFolder: () => {},
      onRenameFolder: () => {},
      onDeleteFolder: () => {},
      onShowHelp: () => {},
      onShowAbout: () => {},
      onShowSettings: () => {},
      width: 272,
      swipeLeftAction: 'trash',
      swipeRightAction: 'pin',
    });

    // Selecting tab b1 or switching to b2 must leave zero rows with exposed swipe panels
    for (const id of ['b1', 'b2']) {
      const html = renderToStaticMarkup(React.createElement(TabbedSidebar, makeProps(id)));
      expect(html).toContain('tabbed-swipe-reveal');
      expect(html).toContain('data-swipe-state="rest"');
      expect(html).not.toContain('tabbed-swipe-panel');
      expect(html).not.toContain('is-open-leading');
      expect(html).not.toContain('is-open-trailing');
    }

    // Reset helpers are safe to invoke outside DOM/after tab switches
    expect(() => resetAllTabbedSwipes(true)).not.toThrow();
    expect(() => resetAllTabbedSwipes(false)).not.toThrow();
    expect(() => resetTabbedSwipesOnVerticalScroll()).not.toThrow();
  });
});
