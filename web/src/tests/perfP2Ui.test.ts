import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  formatCompactRelativeDate,
  TabbedSidebar,
  type TabbedSidebarProps,
} from '../components/TabbedSidebar';
import {
  computeScrollRatio,
  computeSyncedScrollTop,
  findActiveHeadingId,
  type MarkdownHeadingOffset,
} from '../components/MarkdownWorkspace';
import {
  saveTabbedCollapsedGroups,
  TABBED_RECENTS_KEY,
  TABBED_TRASH_KEY,
  TABBED_UNFILED_KEY,
} from '../utils/tabbedSidebar';
import type { BoardFolder, BoardMeta, TrashEntry } from '../types/model';

const noop = () => {};

function makeSidebarProps(overrides: Partial<TabbedSidebarProps> = {}): TabbedSidebarProps {
  const boards: BoardMeta[] = [
    {
      id: 'b-folder',
      name: 'Folder Tissue',
      created: 1_700_000_000_000,
      modified: 1_700_000_000_000,
      lastOpened: 1_700_000_050_000,
      isPinned: false,
    },
    {
      id: 'b-unfiled',
      name: 'Unfiled Note',
      created: 1_700_000_010_000,
      modified: 1_700_000_010_000,
      isPinned: false,
      isMarkdown: true,
      markdownWordCount: 42,
    },
  ];
  const folders: BoardFolder[] = [{ id: 'f1', name: 'Projects', boardIds: ['b-folder'] }];
  const trashedBoards: TrashEntry[] = [
    {
      id: 't1',
      name: 'Deleted Sketch',
      deletedAt: 1_700_000_020_000,
    },
  ];

  return {
    boards,
    folders,
    trashedBoards,
    activeBoardId: null,
    selectedTrashId: null,
    viewMode: 'tabbed',
    onChangeViewMode: noop,
    themeMode: 'light',
    onCycleThemeMode: noop,
    onSelectBoard: noop,
    onOpenBoardInDedicatedWindow: noop,
    onSelectTrash: noop,
    onCreateBoard: noop,
    onCreateMarkdown: noop,
    onOpenWBFile: noop,
    onDropFiles: noop,
    onRenameBoard: noop,
    onTogglePinBoard: noop,
    onMoveBoardToFolder: noop,
    onExportBoardPNG: noop,
    onExportBoardJPEG: noop,
    onExportBoardPDF: noop,
    onExportBoardScenesPDF: noop,
    onExportBoardMarkdown: noop,
    onExportBoardHTML: noop,
    onExportBoardWB: noop,
    onTrashBoard: noop,
    onRestoreTrash: noop,
    onPermanentDeleteTrash: noop,
    onEmptyTrash: noop,
    onCreateFolder: noop,
    onRenameFolder: noop,
    onDeleteFolder: noop,
    onShowHelp: noop,
    onShowAbout: noop,
    onShowSettings: noop,
    width: 280,
    ...overrides,
  };
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('P2 Web UI Performance — Sidebar Date Formatter, Collapsed Mounts & Markdown Scroll Helpers', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(() => {
    if (originalLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it('formatCompactRelativeDate matches toLocaleDateString parity with hoisted Intl.DateTimeFormat', () => {
    const now = Date.UTC(2026, 6, 15, 12, 0, 0);

    expect(formatCompactRelativeDate(now, now)).toBe('Just now');
    expect(formatCompactRelativeDate(now - 59_999, now)).toBe('Just now');
    expect(formatCompactRelativeDate(now - 60_000, now)).toBe('1m ago');
    expect(formatCompactRelativeDate(now - 45 * 60_000, now)).toBe('45m ago');
    expect(formatCompactRelativeDate(now - 3_600_000, now)).toBe('1h ago');
    expect(formatCompactRelativeDate(now - 23 * 3_600_000, now)).toBe('23h ago');

    const olderTimestamps = [
      Date.UTC(2026, 0, 1, 15, 30, 0),
      Date.UTC(2026, 2, 19, 8, 0, 0),
      Date.UTC(2025, 11, 31, 20, 0, 0),
      now - 86_400_000,
    ];
    for (const ts of olderTimestamps) {
      const expected = new Date(ts).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      });
      expect(formatCompactRelativeDate(ts, now)).toBe(expected);
    }
  });

  it('does not mount TabbedSwipeRow children inside collapsed <details> sections (including Recently Deleted)', () => {
    // Collapse all sections including Recents, folder f1, Unfiled, and Recently Deleted
    saveTabbedCollapsedGroups(
      new Set([TABBED_RECENTS_KEY, 'f1', TABBED_UNFILED_KEY, TABBED_TRASH_KEY])
    );

    const collapsedHtml = renderToStaticMarkup(React.createElement(TabbedSidebar, makeSidebarProps()));
    // Section summaries remain visible with counts
    expect(collapsedHtml).toContain('Recents');
    expect(collapsedHtml).toContain('Projects');
    expect(collapsedHtml).toContain('Unfiled');
    expect(collapsedHtml).toContain('Recently Deleted');
    // Zero swipe rows or entry rows mounted inside collapsed sections
    expect(collapsedHtml).not.toContain('tabbed-swipe-reveal');
    expect(collapsedHtml).not.toContain('tabbed-entry-item');
    expect(collapsedHtml).not.toContain('Folder Tissue');
    expect(collapsedHtml).not.toContain('Unfiled Note');
    expect(collapsedHtml).not.toContain('Deleted Sketch');

    // Expand all sections and verify swipe rows mount cleanly
    saveTabbedCollapsedGroups(new Set());
    const expandedHtml = renderToStaticMarkup(React.createElement(TabbedSidebar, makeSidebarProps()));
    expect(expandedHtml).toContain('tabbed-swipe-reveal');
    expect(expandedHtml).toContain('Folder Tissue');
    expect(expandedHtml).toContain('Unfiled Note');
    expect(expandedHtml).toContain('Deleted Sketch');
  });

  it('computes clamped scroll ratios and proportional split-pane scroll sync targets accurately', () => {
    expect(computeScrollRatio(250, 1200, 200)).toEqual({ maxScroll: 1000, ratio: 0.25 });
    expect(computeScrollRatio(-40, 1200, 200)).toEqual({ maxScroll: 1000, ratio: 0 });
    expect(computeScrollRatio(1500, 1200, 200)).toEqual({ maxScroll: 1000, ratio: 1 });
    expect(computeScrollRatio(0, 400, 600)).toEqual({ maxScroll: 0, ratio: 0 });

    // Proportional mapping across mismatched editor (max 800) and preview (max 2400) heights
    expect(computeSyncedScrollTop(200, 1200, 400, 2800, 400)).toBeCloseTo(600, 6);
    expect(computeSyncedScrollTop(800, 1200, 400, 2800, 400)).toBeCloseTo(2400, 6);
    // Clamps overscroll safely to [0, dstMax]
    expect(computeSyncedScrollTop(-50, 1200, 400, 2800, 400)).toBe(0);
    expect(computeSyncedScrollTop(950, 1200, 400, 2800, 400)).toBe(2400);
    // Non-scrollable source or target returns null (no DOM write needed)
    expect(computeSyncedScrollTop(0, 400, 400, 2800, 400)).toBeNull();
    expect(computeSyncedScrollTop(100, 1200, 400, 300, 400)).toBeNull();
  });

  it('findActiveHeadingId tracks active outline heading accurately across scroll offsets', () => {
    expect(findActiveHeadingId([], 0)).toBeNull();

    const headings: MarkdownHeadingOffset[] = [
      { id: 'intro', top: 40 },
      { id: 'setup', top: 320 },
      { id: 'api', top: 760 },
      { id: 'faq', top: 1200 },
    ];

    // At top of document (even before first heading crosses threshold) -> first heading
    expect(findActiveHeadingId(headings, 0)).toBe('intro');
    // Just before 'setup' crosses 110px threshold (320 - 209 = 111 > 110)
    expect(findActiveHeadingId(headings, 209)).toBe('intro');
    // Exact boundary (320 - 210 = 110 <= 110)
    expect(findActiveHeadingId(headings, 210)).toBe('setup');
    // Past 'api'
    expect(findActiveHeadingId(headings, 700)).toBe('api');
    // At bottom of document
    expect(findActiveHeadingId(headings, 1500)).toBe('faq');
    // Custom threshold
    expect(findActiveHeadingId(headings, 260, 50)).toBe('intro');
    expect(findActiveHeadingId(headings, 270, 50)).toBe('setup');
  });
});
