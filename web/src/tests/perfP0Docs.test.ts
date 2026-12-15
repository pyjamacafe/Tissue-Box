import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearMarkdownRenderCaches,
  extractMarkdownMetadata,
  getMarkdownRenderCacheStats,
  renderMarkdownDocument,
} from '../engine/markdownDocument';
import { BoardStore } from '../store/boardStore';
import type { BoardMeta, SaveData, TrashEntry } from '../types/model';
import {
  groupBoardsByFolderForListView,
  sortBoardsForLibrary,
} from '../utils/boardListSort';

describe('P0 Markdown KaTeX & Mermaid LRU caches + metadata fast path', () => {
  beforeEach(() => {
    clearMarkdownRenderCaches();
  });

  it('reuses KaTeX and Mermaid LRU caches with identical HTML output across repeated renders', () => {
    const md = [
      '---',
      'title: Physics & Architecture',
      '---',
      '# Overview',
      '',
      'Price stays plain text: $5 and $10, while inline math $E = mc^2$ renders.',
      '',
      '$$',
      '\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}',
      '$$',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Input] --> B[Output]',
      '```',
      '',
      '- [ ] First task',
      '- [x] Second task',
      '',
      '<script>alert("xss")</script>',
    ].join('\n');

    const first = renderMarkdownDocument(md, { theme: 'light' });
    const statsAfterFirst = getMarkdownRenderCacheStats();
    expect(statsAfterFirst.katexMisses).toBe(2);
    expect(statsAfterFirst.katexHits).toBe(0);
    expect(statsAfterFirst.katexSize).toBe(2);
    expect(statsAfterFirst.mermaidMisses).toBe(1);
    expect(statsAfterFirst.mermaidHits).toBe(0);
    expect(statsAfterFirst.mermaidSize).toBe(1);

    // Currency safety, task line indices, and XSS sanitization preserved
    expect(first.html).toContain('$5 and $10');
    expect(first.html).toContain('class="katex"');
    expect(first.html).toContain('class="md-mermaid-block"');
    expect(first.html).toContain('data-task-line="17"');
    expect(first.html).toContain('data-task-line="18"');
    expect(first.html).not.toContain('<script');

    // Second render of unchanged math + diagram hits LRU caches and produces identical HTML
    const second = renderMarkdownDocument(md, { theme: 'light' });
    const statsAfterSecond = getMarkdownRenderCacheStats();
    expect(second.html).toBe(first.html);
    expect(second.stats).toEqual(first.stats);
    expect(statsAfterSecond.katexHits).toBe(2);
    expect(statsAfterSecond.katexMisses).toBe(2);
    expect(statsAfterSecond.mermaidHits).toBe(1);
    expect(statsAfterSecond.mermaidMisses).toBe(1);

    // Different Mermaid theme misses once and caches separately without colliding with light theme
    const dark = renderMarkdownDocument(md, { theme: 'dark' });
    const statsAfterDark = getMarkdownRenderCacheStats();
    expect(statsAfterDark.katexHits).toBe(4);
    expect(statsAfterDark.mermaidMisses).toBe(2);
    expect(statsAfterDark.mermaidSize).toBe(2);
    expect(dark.html).not.toBe(first.html);
  });

  it('bounds KaTeX LRU cache size at 256 entries', () => {
    const exprs: string[] = [];
    for (let i = 0; i < 280; i++) {
      exprs.push(`$x_{${i}} + ${i}$`);
    }
    const res = renderMarkdownDocument(exprs.join(' '));
    expect(res.html).toContain('katex');
    const stats = getMarkdownRenderCacheStats();
    expect(stats.katexSize).toBe(256);
    expect(stats.katexMisses).toBe(280);
  });

  it('extractMarkdownMetadata matches renderMarkdownDocument metadata without touching KaTeX or Mermaid', () => {
    const md = [
      '---',
      'author: Tissue Box',
      '---',
      '# Title',
      '',
      'Inline math $a^2 + b^2 = c^2$ and prose.',
      '',
      '```mermaid',
      'flowchart TD',
      '  A --> B',
      '```',
      '',
      '## Checklist',
      '- [ ] Todo one',
      '- [x] Done two',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
    ].join('\n');

    const meta = extractMarkdownMetadata(md);
    const cacheAfterMeta = getMarkdownRenderCacheStats();
    expect(cacheAfterMeta.katexMisses).toBe(0);
    expect(cacheAfterMeta.mermaidMisses).toBe(0);

    const full = renderMarkdownDocument(md);
    expect(meta.frontmatter).toEqual(full.frontmatter);
    expect(meta.headings).toEqual(full.headings);
    expect(meta.stats).toEqual(full.stats);
  });
});

describe('P0 boardListSort hoisted Intl.Collator parity', () => {
  const boards: BoardMeta[] = [
    { id: 'b10', name: 'Note 10', created: 100, modified: 500, isPinned: false },
    { id: 'b2', name: 'note 2', created: 200, modified: 400, isPinned: false },
    { id: 'b1', name: 'Note 1', created: 300, modified: 300, isPinned: true },
    { id: 'b20', name: 'Alpha 20', created: 400, modified: 200, isPinned: false },
    { id: 'b3', name: 'alpha 3', created: 500, modified: 100, isPinned: false },
  ];

  const folders = [
    { id: 'f2', name: 'Folder 10', boardIds: ['b20', 'b3'] },
    { id: 'f1', name: 'folder 2', boardIds: ['b10', 'b2'] },
  ];

  it('matches natural case-insensitive numeric sorting with pinned priority', () => {
    const folderNameMap = new Map<string, string>([
      ['b20', 'Folder 10'],
      ['b3', 'Folder 10'],
      ['b10', 'folder 2'],
      ['b2', 'folder 2'],
    ]);

    // Pinned item stays first; folders sort naturally (folder 2 before Folder 10); files inside sort naturally
    const asc = sortBoardsForLibrary(boards, folderNameMap, 'name', 'asc');
    expect(asc.map((b) => b.id)).toEqual(['b1', 'b2', 'b10', 'b3', 'b20']);

    const desc = sortBoardsForLibrary(boards, folderNameMap, 'name', 'desc');
    expect(desc.map((b) => b.id)).toEqual(['b1', 'b20', 'b3', 'b10', 'b2']);
  });

  it('groups and sorts folders and boards identically in List view', () => {
    const groupsAsc = groupBoardsByFolderForListView(boards, folders, 'name', 'asc');
    expect(groupsAsc.map((g) => g.name)).toEqual(['folder 2', 'Folder 10', 'Unfiled']);
    expect(groupsAsc[0].boards.map((b) => b.id)).toEqual(['b2', 'b10']);
    expect(groupsAsc[1].boards.map((b) => b.id)).toEqual(['b3', 'b20']);
    expect(groupsAsc[2].boards.map((b) => b.id)).toEqual(['b1']);

    const groupsDesc = groupBoardsByFolderForListView(boards, folders, 'name', 'desc');
    expect(groupsDesc.map((g) => g.name)).toEqual(['Folder 10', 'folder 2', 'Unfiled']);
    expect(groupsDesc[0].boards.map((b) => b.id)).toEqual(['b20', 'b3']);
    expect(groupsDesc[1].boards.map((b) => b.id)).toEqual(['b10', 'b2']);
  });
});

describe('P0 BoardStore trash PDF blob externalization, GC & legacy inline compatibility', () => {
  function makePDFSaveData(pdfBase64: string): SaveData {
    return {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: pdfBase64,
        pageSizes: [{ width: 612, height: 792 }],
        pageGap: 20,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    };
  }

  it('externalizes trashed PDFs via pdfBlobKey instead of inlining Base64 in trash metadata and GCs unreferenced blobs', async () => {
    const store = new BoardStore(true);
    const pdfPayloadA = 'JVBERi0xLjQKJV9BQkNERUZHSElKS0xNTk9QUVJTVFVWV1hZWg==';
    const pdfPayloadB = 'JVBERi0xLjQKJV9TRUNPTkRfUERGX1BBWUxPQURfMTIzNDU2Nzg5MA==';

    await store.saveBoard('pdf-a-1', makePDFSaveData(pdfPayloadA));
    await store.saveBoard('pdf-a-2', makePDFSaveData(pdfPayloadA)); // shares blob with pdf-a-1
    await store.saveBoard('pdf-b-1', makePDFSaveData(pdfPayloadB));

    expect((await store.listPDFBlobKeys()).length).toBe(2);

    const now = Date.now();
    const trashAfterB = await store.trashBoard('pdf-b-1', 'Report B', now);
    expect(trashAfterB.length).toBe(1);
    // Trash entry MUST NOT inline Base64 PDF payload
    expect(trashAfterB[0].data?.pdfDocument?.pdfDataBase64).toBe('');
    // Blob for B MUST remain retained in STORE_PDF_BLOBS while in trash
    expect((await store.listPDFBlobKeys()).length).toBe(2);

    // Restoring from trash recovers the exact PDF Base64 payload
    const restoredB = await store.restoreBoard('pdf-b-1', 'pdf-b-restored');
    expect(restoredB).not.toBeNull();
    expect(restoredB?.data.pdfDocument?.pdfDataBase64).toBe(pdfPayloadB);
    expect((await store.loadBoard('pdf-b-restored'))?.pdfDocument?.pdfDataBase64).toBe(pdfPayloadB);

    // Trash pdf-b-restored and permanently delete it -> its unique blob is garbage-collected
    await store.trashBoard('pdf-b-restored', 'Report B', now + 10);
    await store.permanentlyDeleteTrash('pdf-b-restored');
    expect((await store.listPDFBlobKeys()).length).toBe(1);

    // Deleting pdf-a-1 while pdf-a-2 still references the shared blob MUST preserve the shared blob
    await store.deleteBoardData('pdf-a-1');
    expect((await store.listPDFBlobKeys()).length).toBe(1);
    expect((await store.loadBoard('pdf-a-2'))?.pdfDocument?.pdfDataBase64).toBe(pdfPayloadA);

    // Trashing pdf-a-2 and emptying trash garbage-collects the final blob
    await store.trashBoard('pdf-a-2', 'Report A2', now + 20);
    expect((await store.listPDFBlobKeys()).length).toBe(1);
    await store.emptyTrash();
    expect((await store.listPDFBlobKeys()).length).toBe(0);

    // Re-saving the same PDF after GC re-writes the blob cleanly (persistedPDFKeys cleared)
    await store.saveBoard('pdf-a-reimported', makePDFSaveData(pdfPayloadA));
    expect((await store.listPDFBlobKeys()).length).toBe(1);
    expect((await store.loadBoard('pdf-a-reimported'))?.pdfDocument?.pdfDataBase64).toBe(pdfPayloadA);
  });

  it('garbage-collects PDF blobs when trashed entries expire after 30 days', async () => {
    const store = new BoardStore(true);
    const pdfPayload = 'JVBERi0xLjQKJV9FWFBJUkVEX1BERl9CTE9CX1RFU1Q=';
    await store.saveBoard('old-pdf', makePDFSaveData(pdfPayload));

    const now = Date.now();
    await store.trashBoard('old-pdf', 'Old PDF', now - 31 * 24 * 3600 * 1000);
    expect((await store.listPDFBlobKeys()).length).toBe(1);

    // Loading trash at `now` expires the 31-day-old entry and GCs its blob
    expect((await store.loadTrash(now)).length).toBe(0);
    expect((await store.listPDFBlobKeys()).length).toBe(0);
  });

  it('seamlessly restores legacy inline TrashEntry PDFs containing pdfDataBase64', async () => {
    const store = new BoardStore(true);
    const legacyBase64 = 'JVBERi0xLjQKJV9MRUdBQ1lfSU5MSU5FX1RSQVNIX1BERg==';
    const legacyEntry: TrashEntry = {
      id: 'legacy-trash-pdf',
      name: 'Legacy Inline PDF',
      deletedAt: Date.now(),
      data: makePDFSaveData(legacyBase64),
    };

    // Seed legacy inline format directly into STORE_META['trash']
    (store as unknown as { memoryMeta: Map<string, unknown> }).memoryMeta.set('trash', [
      legacyEntry,
    ]);

    const restored = await store.restoreBoard('legacy-trash-pdf', 'restored-legacy-id');
    expect(restored).not.toBeNull();
    expect(restored?.name).toBe('Legacy Inline PDF');
    expect(restored?.data.pdfDocument?.pdfDataBase64).toBe(legacyBase64);
    // Restored board is persisted with externalized blob storage
    expect((await store.listPDFBlobKeys()).length).toBe(1);
    expect((await store.loadBoard('restored-legacy-id'))?.pdfDocument?.pdfDataBase64).toBe(
      legacyBase64
    );
  });
});
