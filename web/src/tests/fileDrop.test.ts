import { describe, expect, it, vi } from 'vitest';
import {
  classifyDroppedFile,
  extractDroppedEntries,
  isDropEventHandled,
  isExternalFileDrag,
  markDropEventHandled,
} from '../utils/fileDrop';

describe('External file drag-and-drop utilities', () => {
  it('classifies .wb, .pdf, .md/.markdown, images, and unsupported files accurately', () => {
    expect(classifyDroppedFile({ name: 'sketch.wb', type: '' })).toBe('wb');
    expect(classifyDroppedFile({ name: 'SKETCH.WB' })).toBe('wb');
    expect(classifyDroppedFile({ name: 'spec.pdf', type: '' })).toBe('pdf');
    expect(classifyDroppedFile({ name: 'blob', type: 'application/pdf' })).toBe('pdf');
    expect(classifyDroppedFile({ name: 'notes.md', type: '' })).toBe('markdown');
    expect(classifyDroppedFile({ name: 'README.MARKDOWN', type: 'text/plain' })).toBe('markdown');
    expect(classifyDroppedFile({ name: 'doc', type: 'text/markdown' })).toBe('markdown');
    expect(classifyDroppedFile({ name: 'diagram.png', type: '' })).toBe('image');
    expect(classifyDroppedFile({ name: 'photo.HEIC', type: '' })).toBe('image');
    expect(classifyDroppedFile({ name: 'paste', type: 'image/webp' })).toBe('image');
    expect(classifyDroppedFile({ name: 'archive.zip', type: 'application/zip' })).toBe('unsupported');
    expect(classifyDroppedFile({ name: 'config.json', type: 'application/json' })).toBe('unsupported');
    expect(classifyDroppedFile({ name: '.md' })).toBe('unsupported');
  });

  it('distinguishes external OS file drags from internal board reorder drags', () => {
    expect(isExternalFileDrag(null)).toBe(false);
    expect(isExternalFileDrag({ types: ['text/plain'] })).toBe(false);
    expect(
      isExternalFileDrag({ types: ['text/tissuebox-board-id', 'Files'] })
    ).toBe(false);
    expect(isExternalFileDrag({ types: ['Files'] })).toBe(true);
    expect(
      isExternalFileDrag({
        types: [],
        files: [new File(['# Hi'], 'hi.md', { type: 'text/markdown' })],
      })
    ).toBe(true);
  });

  it('tracks handled drop events without mutating DOM events', () => {
    const evt = new Event('drop');
    expect(isDropEventHandled(evt)).toBe(false);
    markDropEventHandled(evt);
    expect(isDropEventHandled(evt)).toBe(true);
  });

  it('extracts multiple dropped files, skips directories, resolves desktop paths and web handles', async () => {
    const mdFile = new File(['# Plan'], 'plan.md', { type: 'text/markdown' });
    const pdfFile = new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' });
    const fakeWebHandle = { kind: 'file', name: 'plan.md' };

    const mockItems = [
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: true }),
        getAsFile: () => new File([], 'folder'),
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false }),
        getAsFile: () => mdFile,
        getAsFileSystemHandle: vi.fn(async () => fakeWebHandle),
      },
      {
        kind: 'file',
        webkitGetAsEntry: () => ({ isDirectory: false }),
        getAsFile: () => pdfFile,
      },
      {
        kind: 'string',
        getAsFile: () => null,
      },
    ];

    const dt = {
      items: mockItems,
      files: [mdFile, pdfFile],
    } as unknown as DataTransfer;

    // Web mode (no desktop path -> initiates getAsFileSystemHandle)
    const webBatch = extractDroppedEntries(dt, () => undefined);
    expect(webBatch.skippedDirectories).toBe(1);
    expect(webBatch.entries.map((e) => e.kind)).toEqual(['markdown', 'pdf']);
    expect(webBatch.entries[0].linkedFilePath).toBeUndefined();
    expect(await webBatch.entries[0].webHandlePromise).toEqual(fakeWebHandle);

    // Electron desktop mode (desktop path present -> links path, skips web handle)
    const desktopBatch = extractDroppedEntries(dt, (f) =>
      f.name.endsWith('.md') ? `/Users/demo/${f.name}` : undefined
    );
    expect(desktopBatch.entries[0].linkedFilePath).toBe('/Users/demo/plan.md');
    expect(desktopBatch.entries[0].webHandlePromise).toBeUndefined();
  });

  it('falls back to dt.files when dt.items is unavailable', () => {
    const wbFile = new File([new Uint8Array([1, 2, 3])], 'board.wb');
    const dt = {
      files: [wbFile],
    } as unknown as DataTransfer;
    const batch = extractDroppedEntries(dt, () => undefined);
    expect(batch.skippedDirectories).toBe(0);
    expect(batch.entries).toHaveLength(1);
    expect(batch.entries[0].kind).toBe('wb');
  });
});
