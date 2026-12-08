import { describe, expect, it } from 'vitest';
import { drawingStore } from '../store/drawingStore';
import { DEFAULT_APP_SETTINGS } from '../types/model';
import {
  computeMarkdownStats,
  extractMarkdownTitle,
  renderMarkdownDocument,
  toggleTaskListItemInSource,
} from '../engine/markdownDocument';
import { renderMermaidToSVG } from '../engine/mermaidRenderer';
import {
  buildMarkdownExportHTML,
  exportMarkdownAsPDF,
  exportMarkdownToPDFBytes,
  sanitizeMarkdownExportFilename,
} from '../engine/markdownExport';
import {
  decodeWBBinary,
  decodeWBFile,
  decodeWBJson,
  encodeWBBinary,
  encodeWBJson,
  TBWB_FLAG_MARKDOWN_DOCUMENT,
} from '../engine/wbCodec';
import { boardKindLabel, sortBoardsForLibrary } from '../utils/boardListSort';
import type { BoardMeta, MarkdownDocument, SaveData } from '../types/model';

describe('Markdown Document Engine (GFM, Frontmatter, TOC, XSS, Math)', () => {
  it('parses YAML frontmatter, strips it from body, and preserves 1-based line numbers', () => {
    const src = [
      '---',
      'title: Architecture Spec',
      'author: Piyush',
      'tags:',
      '  - markdown',
      '  - offline',
      '---',
      '# Heading 1',
      '',
      '## Heading 1',
      '',
      '- [ ] First task',
      '- [x] Done task',
    ].join('\n');

    const res = renderMarkdownDocument(src);
    expect(res.frontmatter).toEqual([
      { key: 'title', value: 'Architecture Spec' },
      { key: 'author', value: 'Piyush' },
      { key: 'tags', value: 'markdown, offline' },
    ]);
    expect(res.html).not.toContain('Architecture Spec');
    expect(res.headings).toEqual([
      { id: 'heading-1', level: 1, text: 'Heading 1', line: 8 },
      { id: 'heading-1-2', level: 2, text: 'Heading 1', line: 10 },
    ]);
    expect(res.html).toContain('id="heading-1"');
    expect(res.html).toContain('id="heading-1-2"');
    expect(res.html).toContain('data-task-line="12"');
    expect(res.html).toContain('data-task-line="13"');
    expect(extractMarkdownTitle(src)).toBe('Architecture Spec');
  });

  it('toggles GFM task list checkboxes on the exact source line', () => {
    const src = [
      '# Checklist',
      '- [ ] Buy coffee',
      '  - [x] Grind beans',
      '- [ ] Brew',
    ].join('\n');

    const step1 = toggleTaskListItemInSource(src, 2);
    expect(step1.split('\n')[1]).toBe('- [x] Buy coffee');
    expect(step1.split('\n')[2]).toBe('  - [x] Grind beans');

    const step2 = toggleTaskListItemInSource(step1, 3);
    expect(step2.split('\n')[2]).toBe('  - [ ] Grind beans');
  });

  it('renders GFM tables with column alignment, GitHub alerts, footnotes, and highlighted code blocks', () => {
    const src = [
      '| Left | Center | Right |',
      '| :--- | :---: | ---: |',
      '| A | B | 42 |',
      '',
      '> [!WARNING]',
      '> Be careful with **state**.',
      '',
      'Footnotes work[^note1] cleanly.',
      '',
      '[^note1]: Here is the footnote body.',
      '',
      '```ts',
      'const count: number = 42;',
      '```',
    ].join('\n');

    const res = renderMarkdownDocument(src);
    expect(res.html).toContain('<div class="md-table-wrap">');
    expect(res.html).toContain('style="text-align:left"');
    expect(res.html).toContain('style="text-align:center"');
    expect(res.html).toContain('style="text-align:right"');
    expect(res.html).toContain('md-alert-warning');
    expect(res.html).toContain('<strong>state</strong>');
    expect(res.html).toContain('md-footnotes');
    expect(res.html).toContain('Here is the footnote body.');
    expect(res.html).toContain('md-tok-kw');
    expect(res.html).toContain('md-tok-num');
    expect(res.html).toContain('md-code-copy-btn');
    expect(res.stats.tables).toBe(1);
    expect(res.stats.codeBlocks).toBe(1);
  });

  it('sanitizes XSS vectors while preserving remote http/https images and safe formatting tags', () => {
    const src = [
      '<script>alert(1)</script>',
      '<iframe src="https://evil.example"></iframe>',
      '<img src="https://example.com/photo.png" alt="Remote" onerror="alert(1)" />',
      '![Diagram](https://cdn.example.org/arch.webp)',
      '[Bad](javascript:alert(1)) and [Good](https://example.com)',
      '<u>Underlined</u> <sup>2</sup> <sub>i</sub> <kbd>Cmd</kbd> <mark>Note</mark>',
    ].join('\n\n');

    const res = renderMarkdownDocument(src);
    expect(res.html.toLowerCase()).not.toContain('<script');
    expect(res.html.toLowerCase()).not.toContain('<iframe');
    expect(res.html.toLowerCase()).not.toContain('onerror=');
    expect(res.html.toLowerCase()).not.toContain('javascript:');
    expect(res.html).toContain('src="https://example.com/photo.png"');
    expect(res.html).toContain('src="https://cdn.example.org/arch.webp"');
    expect(res.html).toContain('href="https://example.com"');
    expect(res.html).toContain('<u>Underlined</u>');
    expect(res.html).toContain('<sup>2</sup>');
    expect(res.html).toContain('<sub>i</sub>');
    expect(res.html).toContain('<kbd>Cmd</kbd>');
    expect(res.html).toContain('<mark>Note</mark>');
  });

  it('renders inline and display LaTeX math via KaTeX without false positives on currency', () => {
    const src = [
      'Inline math $x^2 + y^2 = z^2$ works.',
      '',
      'Prices are $5 and $10, or $5-$10 total.',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
      '',
      '```math',
      'E = mc^2',
      '```',
    ].join('\n');

    const res = renderMarkdownDocument(src);
    expect(res.html).toContain('class="katex"');
    expect(res.html).toContain('md-math-inline');
    expect(res.html).toContain('md-math-block');
    // Currency paragraph must NOT turn into KaTeX math
    expect(res.html).toContain('Prices are $5 and $10, or $5-$10 total.');
  });

  it('computes accurate document stats', () => {
    const stats = computeMarkdownStats('# Title\n\nOne two three four five.\n\n- [x] Done\n- [ ] Todo');
    expect(stats.headings).toBe(1);
    expect(stats.words).toBeGreaterThanOrEqual(8);
    expect(stats.lines).toBe(6);
    expect(stats.readingTimeMinutes).toBe(1);
    expect(stats.taskTotal).toBe(2);
    expect(stats.taskCompleted).toBe(1);
  });
});

describe('Zero-Dependency Mermaid SVG Renderer', () => {
  it('renders flowchart with subgraphs, shapes, and edge labels', () => {
    const res = renderMermaidToSVG(
      `flowchart TD
        subgraph Core[Core Engine]
          A([Start]) --> B{Valid?}
          B -->|Yes| C[(Database)]
          B -.->|No| D((Error))
        end`,
      { theme: 'dark' }
    );
    expect(res.isFallback).toBe(false);
    expect(res.diagramType).toBe('flowchart');
    expect(res.svg).toContain('<svg');
    expect(res.svg).toContain('Core Engine');
    expect(res.svg).toContain('Database');
    expect(res.svg).toContain('Yes');
  });

  it('renders sequenceDiagram with actors, notes, and alt/loop blocks', () => {
    const res = renderMermaidToSVG(
      `sequenceDiagram
        actor U as User
        participant S as Server
        U->>S: Request
        Note right of S: Validate
        alt Valid
          S-->>U: 200 OK
        else Invalid
          S-->>U: 400 Error
        end`
    );
    expect(res.isFallback).toBe(false);
    expect(res.diagramType).toBe('sequenceDiagram');
    expect(res.svg).toContain('<svg');
    expect(res.svg).toContain('Request');
    expect(res.svg).toContain('Validate');
  });

  it('renders stateDiagram-v2, classDiagram, erDiagram, pie, gantt, mindmap, and gitGraph', () => {
    const samples: Array<[string, string]> = [
      ['stateDiagram', 'stateDiagram-v2\n  [*] --> Idle\n  Idle --> Active : start\n  Active --> [*]'],
      ['classDiagram', 'classDiagram\n  class Animal {\n    +String name\n    +speak()\n  }\n  Animal <|-- Dog'],
      ['erDiagram', 'erDiagram\n  USER ||--o{ ORDER : places\n  USER {\n    int id PK\n    string email\n  }'],
      ['pie', 'pie showData title Usage\n  "Docs" : 60\n  "Sketches" : 40'],
      ['gantt', 'gantt\n  title Launch\n  section Build\n  Parser :done, p1, 2026-01-01, 5d\n  UI :active, after p1, 4d'],
      ['mindmap', 'mindmap\n  root((Tissue Box))\n    Markdown\n      KaTeX\n      Mermaid\n    PDF'],
      ['gitGraph', 'gitGraph\n  commit id: "init"\n  branch feat\n  commit id: "md"\n  checkout main\n  merge feat'],
    ];

    for (const [expectedType, code] of samples) {
      const res = renderMermaidToSVG(code, { theme: 'warmPaper' });
      expect(res.isFallback).toBe(false);
      expect(res.diagramType).toBe(expectedType);
      expect(res.svg).toContain('<svg');
    }
  });

  it('gracefully falls back on unsupported diagram types', () => {
    const res = renderMermaidToSVG('unknownChart\n  foo -> bar');
    expect(res.isFallback).toBe(true);
    expect(res.diagramType).toBe('unsupported');
    expect(res.svg).toContain('<svg');
  });
});

describe('.wb Codec Cross-Platform Markdown Round-Trip', () => {
  const sampleMarkdownDoc: MarkdownDocument = {
    source: '# Hello Tissue Box\n\nWith $E=mc^2$ and **Markdown**.',
    fileName: 'hello.md',
    viewMode: 'split',
    fontSize: 18,
    fontFamily: 'serif',
    pageWidth: 'narrow',
    warmPaper: true,
    bookmarks: [
      {
        id: 'BM-1',
        headingId: 'hello-tissue-box',
        title: 'Hello Tissue Box',
        line: 1,
        createdAt: 1700000000000,
      },
    ],
    embeddedAssets: {
      'img/pic.png': 'data:image/png;base64,iVBORw0KGgo=',
    },
    linkedFilePath: '/Users/secret/local/hello.md',
  };

  const sampleSave: SaveData = {
    strokes: [],
    placedImages: [],
    fills: [],
    scenes: [],
    shapes: [],
    textLabels: [],
    markdownDocument: sampleMarkdownDoc,
  };

  it('sets TBWB_FLAG_MARKDOWN_DOCUMENT = 0x0010, round-trips binary .wb, and omits linkedFilePath', async () => {
    expect(TBWB_FLAG_MARKDOWN_DOCUMENT).toBe(0x0010);

    const binary = await encodeWBBinary(sampleSave);
    // Verify header flag bit 0x0010 is set at offset 6 (little-endian uint16)
    const headerFlags = new DataView(binary.buffer, binary.byteOffset, binary.byteLength).getUint16(6, true);
    expect((headerFlags & TBWB_FLAG_MARKDOWN_DOCUMENT) !== 0).toBe(true);

    // Verify local disk path is never leaked in binary bytes
    const rawAscii = new TextDecoder('latin1').decode(binary);
    expect(rawAscii).not.toContain('/Users/secret/local/hello.md');

    const decoded = await decodeWBBinary(binary);
    expect(decoded.markdownDocument).toBeDefined();
    expect(decoded.markdownDocument?.source).toBe(sampleMarkdownDoc.source);
    expect(decoded.markdownDocument?.fileName).toBe('hello.md');
    expect(decoded.markdownDocument?.viewMode).toBe('split');
    expect(decoded.markdownDocument?.fontSize).toBe(18);
    expect(decoded.markdownDocument?.fontFamily).toBe('serif');
    expect(decoded.markdownDocument?.pageWidth).toBe('narrow');
    expect(decoded.markdownDocument?.warmPaper).toBe(true);
    expect(decoded.markdownDocument?.bookmarks).toEqual(sampleMarkdownDoc.bookmarks);
    expect(decoded.markdownDocument?.embeddedAssets).toEqual(sampleMarkdownDoc.embeddedAssets);
    expect(decoded.markdownDocument?.linkedFilePath).toBeUndefined();

    // Auto-detect via decodeWBFile also works
    const decodedAuto = await decodeWBFile(binary);
    expect(decodedAuto.markdownDocument?.source).toBe(sampleMarkdownDoc.source);
  });

  it('round-trips JSON .wb and omits linkedFilePath on encode', () => {
    const jsonStr = encodeWBJson(sampleSave);
    expect(jsonStr).not.toContain('linkedFilePath');
    expect(jsonStr).not.toContain('/Users/secret/local/hello.md');

    const decoded = decodeWBJson(jsonStr);
    expect(decoded.markdownDocument?.source).toBe(sampleMarkdownDoc.source);
    expect(decoded.markdownDocument?.fontFamily).toBe('serif');
    expect(decoded.markdownDocument?.linkedFilePath).toBeUndefined();
  });
});

describe('Library Kind Labels, Sorting, and Markdown Export', () => {
  it('returns "Markdown" kind label and cleanly sorts Tissue < Markdown < PDF', () => {
    const boards: BoardMeta[] = [
      { id: 'pdf', name: 'Paper', created: 1, modified: 1, isPinned: false, isPDF: true, pdfPageCount: 4 },
      { id: 'md', name: 'Notes', created: 2, modified: 2, isPinned: false, isMarkdown: true, markdownWordCount: 250 },
      { id: 'tis', name: 'Sketch', created: 3, modified: 3, isPinned: false },
    ];

    expect(boardKindLabel(boards[0])).toBe('PDF · 4p');
    expect(boardKindLabel(boards[1])).toBe('Markdown');
    expect(boardKindLabel(boards[2])).toBe('Tissue');

    const sortedAsc = sortBoardsForLibrary(boards, new Map(), 'kind', 'asc');
    expect(sortedAsc.map((b) => b.id)).toEqual(['tis', 'md', 'pdf']);

    const sortedDesc = sortBoardsForLibrary(boards, new Map(), 'kind', 'desc');
    expect(sortedDesc.map((b) => b.id)).toEqual(['pdf', 'md', 'tis']);
  });

  it('builds standalone export HTML and generates a valid multi-page %PDF- document', async () => {
    const longMd = [
      '---',
      'title: Quarterly Plan',
      '---',
      '# Quarterly Plan',
      '',
      '## Goals',
      '- [x] Ship Markdown reader',
      '- [ ] Celebrate',
      '',
      '| Item | Owner |',
      '| --- | --- |',
      '| Parser | Core |',
      '',
      '```ts',
      'export const ready = true;',
      '```',
      '',
      '> [!TIP]',
      '> Everything stays 100% offline.',
    ].join('\n');

    const html = buildMarkdownExportHTML({ source: longMd, title: 'Quarterly Plan' });
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Quarterly Plan');
    expect(html).toContain('md-alert-tip');

    const pdfBytes = await exportMarkdownToPDFBytes({ source: longMd, title: 'Quarterly Plan' });
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const header = new TextDecoder('ascii').decode(pdfBytes.subarray(0, 5));
    expect(header).toBe('%PDF-');
  });

  it('sanitizes Save as PDF filenames and handles desktop save / cancel outcomes', async () => {
    expect(sanitizeMarkdownExportFilename('Roadmap.md', 'pdf')).toBe('Roadmap.pdf');
    expect(sanitizeMarkdownExportFilename('Notes.MARKDOWN', 'pdf')).toBe('Notes.pdf');
    expect(sanitizeMarkdownExportFilename('Q1/Q2: Plan*', 'pdf')).toBe('Q1-Q2- Plan-.pdf');
    expect(sanitizeMarkdownExportFilename('   ', 'pdf')).toBe('Document.pdf');

    const globalWindow = globalThis as unknown as {
      window?: { tissueBoxDesktop?: Record<string, unknown> };
    };
    const prevWindow = globalWindow.window;
    try {
      let savedReq: { defaultName?: string; mimeType?: string; bytes?: Uint8Array } | null = null;
      globalWindow.window = {
        tissueBoxDesktop: {
          isDesktop: true,
          saveFile: async (req: { defaultName: string; mimeType?: string; bytes: Uint8Array }) => {
            savedReq = req;
            return { saved: true, filePath: '/tmp/Spec.pdf' };
          },
        },
      };
      const savedOutcome = await exportMarkdownAsPDF({ source: '# Spec\n\nBody', title: 'Spec.md' });
      expect(savedOutcome).toBe('saved');
      expect(savedReq).not.toBeNull();
      expect(savedReq!.defaultName).toBe('Spec.pdf');
      expect(savedReq!.mimeType).toBe('application/pdf');
      expect(new TextDecoder('ascii').decode(savedReq!.bytes!.subarray(0, 5))).toBe('%PDF-');

      globalWindow.window = {
        tissueBoxDesktop: {
          isDesktop: true,
          saveFile: async () => ({ saved: false, canceled: true }),
        },
      };
      const canceledOutcome = await exportMarkdownAsPDF({ source: '# Spec', title: 'Spec' });
      expect(canceledOutcome).toBe('canceled');
    } finally {
      if (prevWindow === undefined) {
        delete globalWindow.window;
      } else {
        globalWindow.window = prevWindow;
      }
    }
  });
});

describe('Markdown default settings & portable round-trip', () => {
  it('defaults to read view with double-click-to-edit enabled, applies on load, preserves on sync, and round-trips settings JSON', () => {
    expect(DEFAULT_APP_SETTINGS.defaultMarkdownViewMode).toBe('read');
    expect(DEFAULT_APP_SETTINGS.markdownDoubleClickToEdit).toBe(true);

    const prevAppSettings = { ...drawingStore.getSnapshot().appSettings };
    try {
      const sampleSave: SaveData = {
        strokes: [],
        placedImages: [],
        fills: [],
        scenes: [],
        shapes: [],
        textLabels: [],
        markdownDocument: {
          source: '# Hello',
          fileName: 'hello.md',
          viewMode: 'split',
          fontSize: 16,
          fontFamily: 'sans',
          pageWidth: 'comfortable',
          warmPaper: false,
        },
      };

      drawingStore.setAppSettings({ defaultMarkdownViewMode: 'read' });
      drawingStore.loadSaveData(sampleSave);
      expect(drawingStore.getSnapshot().markdownDocument?.viewMode).toBe('read');

      drawingStore.setAppSettings({ defaultMarkdownViewMode: 'edit' });
      drawingStore.loadSaveData(sampleSave);
      expect(drawingStore.getSnapshot().markdownDocument?.viewMode).toBe('edit');

      // Cross-tab live sync preserves the local window's active view mode
      drawingStore.setAppSettings({ defaultMarkdownViewMode: 'read' });
      drawingStore.loadSaveData(
        {
          ...sampleSave,
          markdownDocument: { ...sampleSave.markdownDocument!, source: '# Synced', viewMode: 'read' },
        },
        { preserveMarkdownViewMode: true }
      );
      expect(drawingStore.getSnapshot().markdownDocument?.source).toBe('# Synced');
      expect(drawingStore.getSnapshot().markdownDocument?.viewMode).toBe('edit');

      // Portable settings JSON round-trip
      drawingStore.setAppSettings({
        defaultMarkdownViewMode: 'split',
        markdownDoubleClickToEdit: false,
      });
      const json = drawingStore.exportSettingsJson();

      drawingStore.setAppSettings({
        defaultMarkdownViewMode: 'read',
        markdownDoubleClickToEdit: true,
      });
      drawingStore.importSettingsJson(json);
      expect(drawingStore.getSnapshot().appSettings.defaultMarkdownViewMode).toBe('split');
      expect(drawingStore.getSnapshot().appSettings.markdownDoubleClickToEdit).toBe(false);
    } finally {
      drawingStore.setAppSettings(prevAppSettings);
    }
  });
});
