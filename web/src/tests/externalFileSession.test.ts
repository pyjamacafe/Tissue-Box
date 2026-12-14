import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BoardStore } from '../store/boardStore';
import { drawingStore } from '../store/drawingStore';
import type { BoardMeta, MarkdownDocument, PDFCanvasDocument } from '../types/model';
import { isExternalLaunchFromLocation } from '../utils/boardUrl';
import { buildTabbedRecentBoards } from '../utils/tabbedSidebar';

describe('External file sessions, strict Recents, and content-modification hooks', () => {
  beforeEach(() => {
    drawingStore.setAutoSaveHook(null);
    drawingStore.setContentModifiedHook(null);
    drawingStore.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      scenes: [],
    });
  });

  afterEach(() => {
    drawingStore.setAutoSaveHook(null);
    drawingStore.setContentModifiedHook(null);
  });

  it('parses ?external=1 launch flag cleanly from URL search params', () => {
    expect(isExternalLaunchFromLocation('?external=1')).toBe(true);
    expect(isExternalLaunchFromLocation('?external=true')).toBe(true);
    expect(isExternalLaunchFromLocation('?foo=bar&external=1')).toBe(true);
    expect(isExternalLaunchFromLocation('?external=0')).toBe(false);
    expect(isExternalLaunchFromLocation('?tissue=abc&window=dedicated')).toBe(false);
    expect(isExternalLaunchFromLocation('')).toBe(false);
  });

  it('strictly filters Recents to library boards that have been opened (lastOpened > 0)', () => {
    const boards: BoardMeta[] = [
      { id: 'unopened-1', name: 'Getting Started', created: 100, modified: 9999, isPinned: false },
      { id: 'opened-old', name: 'Older Open', created: 100, modified: 5000, lastOpened: 200, isPinned: false },
      { id: 'opened-new', name: 'Newest Open', created: 100, modified: 200, lastOpened: 800, isPinned: false },
      { id: 'zero-open', name: 'Zero', created: 100, modified: 4000, lastOpened: 0, isPinned: false },
    ];
    expect(buildTabbedRecentBoards(boards, 10).map((b) => b.id)).toEqual([
      'opened-new',
      'opened-old',
    ]);
    expect(buildTabbedRecentBoards([boards[0], boards[3]], 10)).toEqual([]);
  });

  it('does NOT trigger content-modified hook on pure PDF/Markdown view changes or disk live-reload', () => {
    let contentModCount = 0;
    drawingStore.setContentModifiedHook(() => {
      contentModCount += 1;
    });

    const pdfDoc: PDFCanvasDocument = {
      pdfDataBase64: 'JVBERi0xLjQK',
      pageSizes: [
        { width: 612, height: 792 },
        { width: 612, height: 792 },
      ],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    };
    drawingStore.loadPDFDocument(pdfDoc);
    drawingStore.setPDFScrollMode('twoPage');
    drawingStore.setPDFAppearance('dim');
    drawingStore.setCurrentPDFPageIndex(1);
    expect(contentModCount).toBe(0);

    const mdDoc: MarkdownDocument = {
      source: '# Notes\n\n- [ ] Task',
      fileName: 'notes.md',
      viewMode: 'read',
      fontSize: 16,
      fontFamily: 'sans',
      pageWidth: 'comfortable',
      warmPaper: false,
    };
    drawingStore.setMarkdownDocument(mdDoc);
    drawingStore.updateMarkdownSettings({ viewMode: 'edit' });
    drawingStore.updateMarkdownSettings({ viewMode: 'read' });
    drawingStore.updateMarkdownSettings({ fontSize: 18, fontFamily: 'serif', pageWidth: 'wide', warmPaper: true });
    drawingStore.updateMarkdownSource('# Notes reloaded from disk', { isExternalReload: true });
    drawingStore.flushAutoSave();
    expect(contentModCount).toBe(0);
  });

  it('triggers content-modified hook on actual Markdown, PDF, and Whiteboard edits', () => {
    let contentModCount = 0;
    drawingStore.setContentModifiedHook(() => {
      contentModCount += 1;
    });

    // 1. Markdown edit & bookmark
    drawingStore.setMarkdownDocument({
      source: '# Doc\n\nHello',
      fileName: 'doc.md',
      viewMode: 'read',
      fontSize: 16,
      fontFamily: 'sans',
      pageWidth: 'comfortable',
      warmPaper: false,
    });
    expect(contentModCount).toBe(0);

    drawingStore.updateMarkdownSource('# Doc\n\nHello world');
    expect(contentModCount).toBe(1);

    drawingStore.toggleMarkdownBookmark({ headingId: 'doc', title: 'Doc', line: 1 });
    expect(contentModCount).toBe(2);

    // 2. PDF bookmark / markup
    drawingStore.loadPDFDocument({
      pdfDataBase64: 'JVBERi0xLjQK',
      pageSizes: [{ width: 612, height: 792 }],
      pageGap: 24,
      scrollMode: 'continuous',
      appearance: 'original',
    });
    expect(contentModCount).toBe(2);

    drawingStore.addPDFBookmark(0, 'Page 1');
    expect(contentModCount).toBe(3);

    // 3. Canvas stroke
    drawingStore.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      scenes: [],
    });
    drawingStore.selectTool('pen');
    drawingStore.beginStroke({ x: 10, y: 10 }, false);
    drawingStore.addStrokePoint({ x: 40, y: 40 });
    drawingStore.endStroke();
    expect(contentModCount).toBe(4);
  });

  it('deduplicates imported/promoted .wb files by linkedWBPath and sourceWBHash', async () => {
    const store = new BoardStore(true);
    const meta: BoardMeta = {
      id: 'wb-1',
      name: 'Diagram',
      created: 1,
      modified: 10,
      lastOpened: 10,
      isPinned: false,
      sourceWBHash: 'deadbeef1234',
      linkedWBPath: '/Users/demo/Desktop/Diagram.wb',
    };
    await store.saveIndex({ boards: [meta], folders: [] });

    const byPath = await store.findExistingWBBoard('/Users/demo/Desktop/Diagram.wb', 'other-hash');
    expect(byPath?.id).toBe('wb-1');

    const byHash = await store.findExistingWBBoard('/Users/demo/Downloads/Copy.wb', 'deadbeef1234');
    expect(byHash?.id).toBe('wb-1');

    const none = await store.findExistingWBBoard('/Users/demo/Desktop/New.wb', 'different-hash');
    expect(none).toBeNull();
  });
});
