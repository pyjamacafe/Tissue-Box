import { describe, expect, it } from 'vitest';
import {
  fillContainsPoint,
  pointInPolygon,
  SpatialHashGrid,
} from '../engine/geometry';
import { computeFillContours, subtractFillContours } from '../engine/floodFill';
import {
  base64ToBytes,
  BinaryReader,
  BinaryWriter,
  bytesToBase64,
  decodeWBBinary,
  decodeWBJson,
  encodeWBBinary,
  encodeWBJson,
  isBinaryWB,
} from '../engine/wbCodec';
import { BoardStore, computePDFContentHash } from '../store/boardStore';
import { drawBackgroundGrid, drawPDFPageBackdropSheet } from '../engine/renderer';
import {
  generateId,
  type CanvasShape,
  type FillShape,
  type Point,
  type SaveData,
  type Stroke,
} from '../types/model';

const black = { r: 0, g: 0, b: 0, a: 1 };

function makeStroke(points: Point[], opts?: Partial<Stroke>): Stroke {
  return {
    id: generateId(),
    points,
    color: black,
    lineWidth: 3,
    isEraser: false,
    presetIndex: 0,
    isCatmullRom: true,
    isSharpie: false,
    ...opts,
  };
}

describe('P2 Engine — Generation-Stamped SpatialHashGrid', () => {
  it('returns exact sorted unique indices across negative, multi-cell, and oversized strokes', () => {
    const grid = new SpatialHashGrid(128);
    const strokes: Stroke[] = [
      // Multi-cell stroke in negative quadrant
      makeStroke([
        { x: -300, y: -300 },
        { x: -50, y: -20 },
      ]),
      // Small stroke near origin
      makeStroke([
        { x: 10, y: 10 },
        { x: 30, y: 30 },
      ]),
      // Distant positive stroke
      makeStroke([
        { x: 5000, y: 5000 },
        { x: 5050, y: 5050 },
      ]),
      // Oversized stroke spanning > 64 cells (> 8192px wide)
      makeStroke([
        { x: -1000, y: 200 },
        { x: 12000, y: 210 },
      ]),
    ];

    grid.rebuild(strokes);
    expect(grid.queryIndices({ x: -310, y: -310, width: 300, height: 300 })).toEqual([0]);
    expect(grid.queryIndices({ x: -10, y: -10, width: 60, height: 60 })).toEqual([1]);
    expect(grid.queryIndices({ x: 4990, y: 4990, width: 100, height: 100 })).toEqual([2]);
    // Oversized stroke must still be found near its far right tail (11500, 205)
    expect(grid.queryIndices({ x: 11400, y: 180, width: 200, height: 60 })).toEqual([3]);
    // Broad query touching strokes 0, 1, 3 must deduplicate and preserve ascending order
    expect(grid.queryIndices({ x: -350, y: -350, width: 600, height: 600 })).toEqual([0, 1, 3]);
    expect(grid.getBounds(1)).not.toBeNull();
  });

  it('supports incremental sync, repeated queries, and uint32 generation wraparound', () => {
    const grid = new SpatialHashGrid(64);
    const s0 = makeStroke([
      { x: 0, y: 0 },
      { x: 200, y: 200 },
    ]);
    const s1 = makeStroke([
      { x: 100, y: 100 },
      { x: 220, y: 220 },
    ]);
    grid.sync([s0]);
    expect(grid.queryIndices({ x: 0, y: 0, width: 250, height: 250 })).toEqual([0]);

    // Incremental append
    grid.sync([s0, s1]);
    expect(grid.queryIndices({ x: 0, y: 0, width: 250, height: 250 })).toEqual([0, 1]);

    // Simulate uint32 generation wraparound (0xffffffff -> 0 -> reset & 1)
    (grid as unknown as { queryGen: number }).queryGen = 0xffffffff;
    expect(grid.queryIndices({ x: 0, y: 0, width: 250, height: 250 })).toEqual([0, 1]);
    expect(grid.queryIndices({ x: 180, y: 180, width: 50, height: 50 })).toEqual([0, 1]);

    grid.invalidate();
    expect(grid.queryIndices({ x: 0, y: 0, width: 250, height: 250 })).toEqual([]);
  });

  it('constructs lazily without eagerly allocating WASM until strokes are indexed', () => {
    const grid = new SpatialHashGrid(256);
    expect((grid as unknown as { wasmGrid: unknown }).wasmGrid).toBeNull();
    expect(grid.queryIndices({ x: 0, y: 0, width: 100, height: 100 })).toEqual([]);
    expect(grid.getBounds(0)).toBeNull();
    grid.invalidate();
    grid.sync([]);
    grid.rebuild([]);
    expect((grid as unknown as { wasmGrid: unknown }).wasmGrid).toBeNull();

    const s = makeStroke([
      { x: 10, y: 10 },
      { x: 40, y: 40 },
    ]);
    grid.sync([s]);
    expect((grid as unknown as { wasmGrid: unknown }).wasmGrid).not.toBeNull();
    expect(grid.queryIndices({ x: 0, y: 0, width: 60, height: 60 })).toEqual([0]);
  });
});

describe('P2 Engine — BinaryWriter.finish() Guardrail & TBWB v2 Parity', () => {
  it('guarantees byteLength === buffer.byteLength on both exact and over-allocated BinaryWriter buffers', () => {
    // 1. Over-allocated writer: must slice so zero trailing bytes leak across Worker/IPC
    const overAllocated = new BinaryWriter(4096);
    overAllocated.writeUInt32(0x12345678);
    overAllocated.writeFloat64(3.141592653589793);
    const trimmed = overAllocated.finish();
    expect(trimmed.byteLength).toBe(12);
    expect(trimmed.buffer.byteLength).toBe(12);
    expect(trimmed.byteOffset).toBe(0);

    const reader = new BinaryReader(trimmed);
    expect(reader.readUInt32()).toBe(0x12345678);
    expect(reader.readFloat64()).toBeCloseTo(Math.PI, 12);

    // 2. Growth-triggered over-allocation (16 -> 32, only 20 bytes written)
    const grown = new BinaryWriter(16);
    grown.writeUInt32(1);
    grown.writeFloat64(42.5);
    grown.writeFloat64(-99.25);
    const grownOut = grown.finish();
    expect(grownOut.byteLength).toBe(20);
    expect(grownOut.buffer.byteLength).toBe(20);

    // 3. Exact-capacity writer: zero-copy exact backing buffer
    const exact = new BinaryWriter(16);
    exact.writeFloat64(1.25);
    exact.writeFloat64(-2.5);
    const exactOut = exact.finish();
    expect(exactOut.byteLength).toBe(16);
    expect(exactOut.buffer.byteLength).toBe(16);
  });

  it('preserves byte-exact TBWB v2 and JSON round-trip parity with Unicode, large strings, and deduplicated blobs', async () => {
    const imgBytes = new Uint8Array(256);
    for (let i = 0; i < imgBytes.length; i++) imgBytes[i] = (i * 37) & 0xff;
    const imgB64 = bytesToBase64(imgBytes);
    expect(Array.from(base64ToBytes(`  ${imgB64.slice(0, 20)}\n${imgB64.slice(20)}  `))).toEqual(
      Array.from(imgBytes)
    );

    const pdfBytes = new Uint8Array(70_000);
    for (let i = 0; i < pdfBytes.length; i++) pdfBytes[i] = (i * 13 + 7) & 0xff;
    const pdfB64 = bytesToBase64(pdfBytes);

    const longMarkdown = `# Unicode Title 🚀 日本語\n\n${'Lorem ipsum dolor sit amet. '.repeat(250)}`;
    expect(longMarkdown.length).toBeGreaterThan(4096);

    const sample: SaveData = {
      strokes: [
        makeStroke(
          Array.from({ length: 40 }, (_, i) => ({ x: i * 3.25, y: Math.sin(i) * 12.5 })),
          {
            id: 'stroke-pen-1',
            color: { r: 0.2, g: 0.4, b: 0.8, a: 1 },
            lineWidth: 2.5,
            presetIndex: 2,
            zOrder: 10,
          }
        ),
        makeStroke(
          [
            { x: 10, y: 20 },
            { x: 80, y: 25 },
          ],
          {
            id: 'stroke-hl-1',
            isHighlighter: true,
            color: { r: 1, g: 0.9, b: 0.1, a: 0.45 },
            lineWidth: 18,
            zOrder: 15,
          }
        ),
      ],
      placedImages: [
        {
          id: 'img-1',
          position: { x: 100, y: 200 },
          size: { width: 320, height: 180 },
          imageDataBase64: imgB64,
          rotation: 0.25,
          hasBorder: true,
          blurEdges: true,
          caption: 'Diagram α',
          zOrder: 5,
        },
        {
          id: 'img-2-dup',
          position: { x: 500, y: 200 },
          size: { width: 160, height: 90 },
          imageDataBase64: imgB64,
          rotation: 0,
          zOrder: 6,
        },
      ],
      fills: [
        {
          id: 'fill-1',
          contours: [
            [
              { x: 0, y: 0 },
              { x: 100, y: 0 },
              { x: 100, y: 100 },
              { x: 0, y: 100 },
            ],
            [
              { x: 30, y: 30 },
              { x: 70, y: 30 },
              { x: 70, y: 70 },
              { x: 30, y: 70 },
            ],
          ],
          color: { r: 0.1, g: 0.7, b: 0.3, a: 1 },
          opacity: 0.5,
          presetIndex: 1,
          zOrder: 8,
        },
      ],
      scenes: [{ id: 'sc-1', name: 'Overview 🗺️', centerX: 120, centerY: -40, scale: 1.5 }],
      shapes: [
        {
          id: 'sh-1',
          kind: 'arrow',
          start: { x: 0, y: 0 },
          end: { x: 200, y: 100 },
          color: { r: 0.9, g: 0.2, b: 0.1, a: 1 },
          presetIndex: -1,
          lineWidth: 3,
          isFilled: false,
          rotation: 0,
          connectorStyle: 'curved',
          startArrowhead: 'dot',
          endArrowhead: 'filledArrow',
          strokeDash: 'dashed',
          label: 'Flow →',
          zOrder: 12,
        },
      ],
      textLabels: [
        {
          id: 'txt-1',
          text: '**Bold** & `code` ✨',
          position: { x: 40, y: 60 },
          fontSize: 18,
          color: black,
          presetIndex: 0,
          isBold: true,
          rotation: -0.1,
          zOrder: 20,
        },
      ],
      pdfDocument: {
        pdfDataBase64: pdfB64,
        pageSizes: [
          { width: 612, height: 792 },
          { width: 595, height: 842 },
        ],
        pageGap: 24,
        scrollMode: 'twoPage',
        appearance: 'smartInvert',
        metadata: { title: 'Spec', author: 'Tissue Box', subject: '', keywords: '' },
      },
      markdownDocument: {
        source: longMarkdown,
        fileName: 'notes.md',
        viewMode: 'split',
        fontSize: 16,
        fontFamily: 'serif',
        pageWidth: 'comfortable',
        warmPaper: true,
      },
    };

    const encoded = await encodeWBBinary(sample);
    expect(isBinaryWB(encoded)).toBe(true);
    // Refinement #1: final container buffer must have zero trailing slack bytes
    expect(encoded.byteLength).toBe(encoded.buffer.byteLength);

    const decoded = await decodeWBBinary(encoded);
    const jsonDecoded = decodeWBJson(encodeWBJson(sample));
    expect(decoded).toEqual(jsonDecoded);
    expect(decoded.placedImages[0].imageDataBase64).toBe(imgB64);
    expect(decoded.placedImages[1].imageDataBase64).toBe(imgB64);
    expect(decoded.pdfDocument?.pdfDataBase64).toBe(pdfB64);
    expect(decoded.markdownDocument?.source).toBe(longMarkdown);
  });
});

describe('P2 Engine — Binary Uint8Array + Legacy Base64 STORE_PDF_BLOBS Compatibility', () => {
  it('stores new PDF blobs as binary Uint8Array and transparently reads legacy Base64 entries', async () => {
    const store = new BoardStore(true);
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 1, 2, 3, 4]);
    const pdfB64 = bytesToBase64(pdfBytes);

    await store.saveBoard('bin-pdf-1', {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: pdfB64,
        pageSizes: [{ width: 612, height: 792 }],
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
    });

    const keys = await store.listPDFBlobKeys();
    expect(keys.length).toBe(1);
    const storedRaw = await store.getStoredPDFBlob(keys[0]);
    expect(storedRaw).toBeInstanceOf(Uint8Array);
    expect(Array.from(storedRaw as Uint8Array)).toEqual(Array.from(pdfBytes));

    const loaded = await store.loadBoard('bin-pdf-1');
    expect(loaded?.pdfDocument?.pdfDataBase64).toBe(pdfB64);

    // Seed a legacy Base64 string entry directly in memoryPDFBlobs & verify transparent hydration
    const legacyBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 9, 8, 7, 6]);
    const legacyB64 = bytesToBase64(legacyBytes);
    const legacyKey = 'pdf_legacy_base64_key';
    const internalBlobs = (store as unknown as { memoryPDFBlobs: Map<string, Uint8Array | string> })
      .memoryPDFBlobs;
    const internalBoards = (
      store as unknown as { memoryBoards: Map<string, Record<string, unknown>> }
    ).memoryBoards;
    internalBlobs.set(legacyKey, legacyB64);
    internalBoards.set('legacy-pdf-1', {
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: {
        pdfDataBase64: '',
        pageSizes: [{ width: 500, height: 700 }],
        pageGap: 24,
        scrollMode: 'continuous',
        appearance: 'original',
      },
      pdfBlobKey: legacyKey,
    });

    expect(typeof (await store.getStoredPDFBlob(legacyKey))).toBe('string');
    const legacyLoaded = await store.loadBoard('legacy-pdf-1');
    expect(legacyLoaded?.pdfDocument?.pdfDataBase64).toBe(legacyB64);

    // Verify findExistingPDFBoardByHash matches both binary Uint8Array and legacy Base64 blobs
    const binHash = await computePDFContentHash(pdfBytes);
    const legacyHash = await computePDFContentHash(legacyBytes);
    await store.saveIndex({
      boards: [
        {
          id: 'bin-pdf-1',
          name: 'Binary PDF',
          created: 1000,
          modified: 1000,
          isPinned: false,
          isPDF: true,
          pdfPageCount: 1,
        },
        {
          id: 'legacy-pdf-1',
          name: 'Legacy PDF',
          created: 900,
          modified: 900,
          isPinned: false,
          isPDF: true,
          pdfPageCount: 1,
        },
      ],
      folders: [],
    });

    const matchedBin = await store.findExistingPDFBoardByHash(binHash, pdfBytes.byteLength);
    expect(matchedBin?.id).toBe('bin-pdf-1');
    const matchedLegacy = await store.findExistingPDFBoardByHash(
      legacyHash,
      legacyBytes.byteLength
    );
    expect(matchedLegacy?.id).toBe('legacy-pdf-1');
  });
});

describe('P2 Engine — Spatial-Indexed & Flat Typed-Array FloodFill Parity', () => {
  it('matches linear vs SpatialHashGrid results with bleed guard, holes, and shape barriers', () => {
    const outer = makeStroke([
      { x: 0, y: 0 },
      { x: 140, y: 0 },
      { x: 140, y: 140 },
      { x: 0, y: 140 },
      { x: 0, y: 0 },
    ]);
    const innerHole = makeStroke([
      { x: 45, y: 45 },
      { x: 95, y: 45 },
      { x: 95, y: 95 },
      { x: 45, y: 95 },
      { x: 45, y: 45 },
    ]);
    // Add 300 distant distractor strokes across the canvas
    const distractors: Stroke[] = [];
    for (let i = 0; i < 300; i++) {
      const ox = 2000 + (i % 30) * 150;
      const oy = 2000 + Math.floor(i / 30) * 150;
      distractors.push(
        makeStroke([
          { x: ox, y: oy },
          { x: ox + 60, y: oy + 60 },
        ])
      );
    }
    const allStrokes = [...distractors, outer, innerHole];
    const grid = new SpatialHashGrid(256);
    grid.rebuild(allStrokes);

    const linearContours = computeFillContours({ x: 20, y: 20 }, allStrokes, 1.5);
    const indexedContours = computeFillContours({ x: 20, y: 20 }, allStrokes, 1.5, [], undefined, grid);

    expect(linearContours).not.toBeNull();
    expect(indexedContours).toEqual(linearContours);
    expect(indexedContours!.length).toBe(2);

    const fill: FillShape = {
      id: generateId(),
      contours: indexedContours!,
      color: black,
      opacity: 0.6,
      presetIndex: 0,
    };
    expect(fillContainsPoint(fill, { x: 20, y: 20 })).toBe(true);
    expect(fillContainsPoint(fill, { x: 70, y: 70 })).toBe(false);

    // Bleed guard on open shape with SpatialHashGrid
    const openU = makeStroke([
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 0 },
    ]);
    const openGrid = new SpatialHashGrid(256);
    openGrid.rebuild([openU]);
    expect(computeFillContours({ x: 50, y: 50 }, [openU], 2.5, [], undefined, openGrid)).toBeNull();

    // Shape barrier + subtractFillContours parity
    const rectShape: CanvasShape = {
      id: generateId(),
      kind: 'rectangle',
      start: { x: 10, y: 10 },
      end: { x: 110, y: 110 },
      color: black,
      presetIndex: 0,
      lineWidth: 2,
      isFilled: false,
      rotation: 0,
    };
    const shapeFill = computeFillContours({ x: 60, y: 60 }, [], 2.0, [rectShape]);
    expect(shapeFill).not.toBeNull();
    expect(pointInPolygon({ x: 60, y: 60 }, shapeFill![0])).toBe(true);

    const cut: FillShape = {
      id: generateId(),
      contours: [
        [
          { x: 40, y: 40 },
          { x: 80, y: 40 },
          { x: 80, y: 80 },
          { x: 40, y: 80 },
        ],
      ],
      color: black,
      opacity: 1,
      presetIndex: 0,
    };
    const subtracted = subtractFillContours(
      { id: generateId(), contours: shapeFill!, color: black, opacity: 1, presetIndex: 0 },
      cut
    );
    expect(subtracted).not.toBeNull();
    const diffFill: FillShape = {
      id: generateId(),
      contours: subtracted!,
      color: black,
      opacity: 1,
      presetIndex: 0,
    };
    expect(fillContainsPoint(diffFill, { x: 25, y: 25 })).toBe(true);
    expect(fillContainsPoint(diffFill, { x: 60, y: 60 })).toBe(false);
  });
});

describe('P2 Engine — Batched Dot-Grid & PDF Backdrop Rendering', () => {
  it('batches zoomed-out dot-grid into a single beginPath + fill (never 20k draw calls) with exact dot radius', () => {
    let beginPathCalls = 0;
    let fillCalls = 0;
    let arcCalls = 0;
    let moveToCalls = 0;
    let observedRadius = -1;

    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
      save() {},
      restore() {},
      fillRect() {},
      beginPath() {
        beginPathCalls += 1;
      },
      moveTo() {
        moveToCalls += 1;
      },
      arc(_x: number, _y: number, r: number) {
        arcCalls += 1;
        observedRadius = r;
      },
      fill() {
        fillCalls += 1;
      },
    } as unknown as CanvasRenderingContext2D;

    const scale = 0.25;
    drawBackgroundGrid(mockCtx, 1920, 1080, 'dots', false, false, 13.7, 29.3, scale);

    expect(beginPathCalls).toBe(1);
    expect(fillCalls).toBe(1);
    expect(arcCalls).toBeGreaterThan(15000);
    expect(moveToCalls).toBe(arcCalls);
    expect(observedRadius).toBeCloseTo(Math.max(1.1, Math.min(2.0, scale * 1.4)), 6);

    // PDF backdrop sheet headless fallback should draw cleanly
    let backdropRects = 0;
    const pdfCtx = {
      ...mockCtx,
      fillRect() {
        backdropRects += 1;
      },
    } as unknown as CanvasRenderingContext2D;
    drawPDFPageBackdropSheet(pdfCtx, { x: 0, y: 0, width: 612, height: 792 }, 1.0, '#ffffff', true, false);
    expect(backdropRects).toBe(1);
  });
});
