import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DrawingStore,
  drawingStore,
  shallowEqual,
  useDrawingSelector,
} from '../store/drawingStore';
import {
  clearTextLabelMeasureCache,
  eraseFills,
  eraseStrokes,
  getCachedParsedMarkdown,
  SpatialHashGrid,
  textLabelContainsPoint,
  textLabelSize,
} from '../engine/geometry';
import { getCachedStrokePath2D } from '../engine/floodFill';
import { drawCanvasItemsInZOrder } from '../engine/renderer';
import type { CanvasShape, FillShape, Stroke, TextLabel } from '../types/model';

function makeStroke(
  id: string,
  points: { x: number; y: number }[],
  overrides: Partial<Stroke> = {}
): Stroke {
  return {
    id,
    points,
    color: { r: 0, g: 0, b: 0, a: 1 },
    lineWidth: 3,
    isEraser: false,
    presetIndex: 0,
    isCatmullRom: true,
    isSharpie: false,
    ...overrides,
  };
}

describe('P1 Web Canvas Performance — Selectors, Live Channel, Fast-Paths & Caching', () => {
  it('shallowEqual compares flat objects accurately and handles edge cases', () => {
    const a = { tool: 'pen', count: 3, flag: true, nanVal: Number.NaN };
    const b = { tool: 'pen', count: 3, flag: true, nanVal: Number.NaN };
    expect(shallowEqual(a, b)).toBe(true);
    expect(shallowEqual(a, a)).toBe(true);
    expect(shallowEqual(a, { ...b, count: 4 })).toBe(false);
    expect(shallowEqual(a, { tool: 'pen', count: 3, flag: true } as typeof a)).toBe(false);
    expect(shallowEqual({ z: +0 }, { z: -0 })).toBe(false);
  });

  it('useDrawingSelector reads narrow slices cleanly via useSyncExternalStore', () => {
    const prevTool = drawingStore.getSnapshot().currentTool;
    drawingStore.selectTool('highlighter');

    const ToolReadout: React.FC = () => {
      const slice = useDrawingSelector(
        (s) => ({
          tool: s.currentTool,
          canUndo: s.canUndo,
        }),
        shallowEqual
      );
      return React.createElement('span', null, `${slice.tool}:${slice.canUndo ? '1' : '0'}`);
    };

    const html = renderToStaticMarkup(React.createElement(ToolReadout));
    expect(html).toContain('highlighter:');

    drawingStore.selectTool(prevTool);
  });

  it('routes high-frequency drawing, shape, lasso, fill-draw, marquee, move, and rotate through subscribeLive without firing full React subscribe', () => {
    const store = new DrawingStore(false);
    let reactEmits = 0;
    let liveEmits = 0;
    const unsubReact = store.subscribe(() => {
      reactEmits += 1;
    });
    const unsubLive = store.subscribeLive(() => {
      liveEmits += 1;
    });

    // 1. Freehand stroke with single & batched coalesced points
    store.selectTool('pen');
    reactEmits = 0;
    liveEmits = 0;

    store.beginStroke({ x: 0, y: 0 }, false);
    expect(reactEmits).toBe(1);

    store.addStrokePoint({ x: 10, y: 5 });
    store.addStrokePoints([
      { x: 20, y: 10 },
      { x: 30, y: 15 },
      { x: 40, y: 20 },
    ]);
    expect(reactEmits).toBe(1); // Zero React emits during stroke samples
    expect(liveEmits).toBe(2); // 1 for addStrokePoint + 1 batched for addStrokePoints
    expect(store.getSnapshot().currentStroke?.points.length).toBe(5);

    const revBeforeCommit = store.getSnapshot().committedRevision;
    store.endStroke(1);
    expect(reactEmits).toBe(2); // Full emit on commit
    expect(store.getSnapshot().committedRevision).toBe(revBeforeCommit + 1);
    expect(store.getSnapshot().currentStroke).toBeNull();
    expect(store.getSnapshot().strokes).toHaveLength(1);
    const committedPts = store.getSnapshot().strokes[0].points;
    expect(committedPts.length).toBeGreaterThanOrEqual(5);
    expect(committedPts[0]).toEqual({ x: 0, y: 0 });
    expect(committedPts[committedPts.length - 1]).toEqual({ x: 40, y: 20 });

    // 2. Shape drag
    store.selectTool('shape');
    reactEmits = 0;
    liveEmits = 0;
    store.beginShape({ x: 50, y: 50 }, 1);
    expect(reactEmits).toBe(1);
    store.updateShape({ x: 120, y: 120 }, false, 1);
    store.updateShape({ x: 150, y: 140 }, false, 1);
    expect(reactEmits).toBe(1);
    expect(liveEmits).toBe(2);
    store.endShape();
    expect(reactEmits).toBe(2);
    expect(store.getSnapshot().shapes).toHaveLength(1);

    // 3. Lasso & Marquee updates
    store.selectTool('select');
    reactEmits = 0;
    liveEmits = 0;
    store.beginLasso({ x: 0, y: 0 });
    store.addLassoPoint({ x: 60, y: 0 });
    store.addLassoPoint({ x: 60, y: 60 });
    expect(reactEmits).toBe(1);
    expect(liveEmits).toBe(2);
    store.endLasso(1);
    expect(reactEmits).toBeGreaterThanOrEqual(2);

    reactEmits = 0;
    liveEmits = 0;
    store.beginMarqueeSelection({ x: 0, y: 0 });
    store.updateMarqueeSelection({ x: 0, y: 0 }, { x: 200, y: 200 });
    expect(reactEmits).toBe(1);
    expect(liveEmits).toBe(1);
    store.endMarqueeSelection(1);
    expect(store.getSnapshot().selectedStrokeIds).toHaveLength(1);
    expect(store.getSnapshot().selectedShapeIds).toHaveLength(1);

    // 4. Live Move fast-path (0 React emits during drag, exact commit + undo on commitMove)
    reactEmits = 0;
    liveEmits = 0;
    store.beginMove({ x: 20, y: 10 }, 1);
    expect(reactEmits).toBe(1);
    expect(store.liveSelectionTransform?.kind).toBe('move');
    store.moveSelected({ width: 15, height: 10 }, false, 1);
    store.moveSelected({ width: 25, height: 20 }, false, 1);
    expect(reactEmits).toBe(1); // 0 React emits during live move
    expect(liveEmits).toBe(2);
    expect(store.liveSelectionTransform).toMatchObject({ kind: 'move', dx: 40, dy: 30 });

    store.commitMove();
    expect(reactEmits).toBe(2);
    expect(store.liveSelectionTransform).toBeNull();
    expect(store.getSnapshot().strokes[0].points[0]).toEqual({ x: 40, y: 30 });
    expect(store.getSnapshot().shapes[0].start).toEqual({ x: 90, y: 80 });

    // Undo restores pre-move position cleanly (first-delta undo snapshot preserved)
    store.undo();
    expect(store.getSnapshot().strokes[0].points[0]).toEqual({ x: 0, y: 0 });
    expect(store.getSnapshot().shapes[0].start).toEqual({ x: 50, y: 50 });

    // 5. Live Rotate fast-path (0 React emits during drag, 15° snap + angle badge + exact commit)
    store.selectElement({ x: 90, y: 50 }, 1);
    const geom = store.rotationHandleGeometry(1)!;
    expect(geom).not.toBeNull();
    // Repeated rotationHandleGeometry calls hit base cache cleanly
    const geom2 = store.rotationHandleGeometry(1)!;
    expect(geom2.pivot).toEqual(geom.pivot);

    reactEmits = 0;
    liveEmits = 0;
    store.beginRotate(geom.handleCenter, 1);
    expect(reactEmits).toBe(1);
    store.updateRotate({ x: geom.pivot.x + 40, y: geom.pivot.y - 40 }, true);
    expect(reactEmits).toBe(1); // 0 React emits during live rotate
    expect(liveEmits).toBe(1);
    expect(store.activeRotationLabel).toBe('45°');
    expect(store.getSnapshot().isRotationSnapped).toBe(true);

    store.commitRotate();
    expect(reactEmits).toBe(2);
    expect(store.getSnapshot().shapes[0].rotation).toBeCloseTo(Math.PI / 4, 4);

    // 6. Fill draw points
    store.selectTool('fill');
    reactEmits = 0;
    liveEmits = 0;
    store.beginFillDraw({ x: 300, y: 300 });
    store.addFillDrawPoint({ x: 350, y: 300 });
    store.addFillDrawPoint({ x: 350, y: 350 });
    expect(reactEmits).toBe(1);
    expect(liveEmits).toBe(2);
    store.cancelFillDraw();

    unsubReact();
    unsubLive();
  });

  it('eraser AABB pre-filter preserves exact hit accuracy across strokes, fills, shapes, and text labels', () => {
    const strokes: Stroke[] = [
      makeStroke('near-full', [
        { x: 100, y: 100 },
        { x: 200, y: 100 },
      ]),
      makeStroke('far-stroke', [
        { x: 2000, y: 2000 },
        { x: 2100, y: 2000 },
      ]),
    ];
    const eraser = makeStroke(
      'eraser',
      [
        { x: 150, y: 80 },
        { x: 150, y: 120 },
      ],
      { isEraser: true, lineWidth: 20 }
    );
    const grid = new SpatialHashGrid(256);
    let seq = 0;
    const fullAfter = eraseStrokes(strokes, eraser, 'full', 'all', () => `gen-${++seq}`, grid);
    expect(fullAfter.map((s) => s.id)).toEqual(['far-stroke']);

    const partialStroke = makeStroke('split-me', [
      { x: 100, y: 100 },
      { x: 120, y: 100 },
      { x: 150, y: 100 },
      { x: 180, y: 100 },
      { x: 200, y: 100 },
    ]);
    const partialAfter = eraseStrokes([partialStroke], eraser, 'partial', 'all', () => `gen-${++seq}`);
    expect(partialAfter.length).toBe(2);

    const fills: FillShape[] = [
      {
        id: 'near-fill',
        contours: [
          [
            { x: 120, y: 85 },
            { x: 180, y: 85 },
            { x: 180, y: 115 },
            { x: 120, y: 115 },
          ],
        ],
        color: { r: 1, g: 0, b: 0, a: 1 },
        opacity: 0.5,
        presetIndex: 0,
      },
      {
        id: 'far-fill',
        contours: [
          [
            { x: 900, y: 900 },
            { x: 960, y: 900 },
            { x: 960, y: 960 },
            { x: 900, y: 960 },
          ],
        ],
        color: { r: 0, g: 1, b: 0, a: 1 },
        opacity: 0.5,
        presetIndex: 0,
      },
    ];
    const fillsAfter = eraseFills(fills, eraser, 'all');
    expect(fillsAfter.map((f) => f.id)).toEqual(['far-fill']);

    // Store endStroke eraser with shapes + Markdown text labels
    const store = new DrawingStore(false);
    const nearShape: CanvasShape = {
      id: 'sh-near',
      kind: 'rectangle',
      start: { x: 130, y: 90 },
      end: { x: 170, y: 130 },
      color: { r: 0, g: 0, b: 0, a: 1 },
      lineWidth: 2,
      presetIndex: 0,
      isFilled: true,
      rotation: 0,
    };
    const farShape: CanvasShape = {
      ...nearShape,
      id: 'sh-far',
      start: { x: 1200, y: 1200 },
      end: { x: 1300, y: 1300 },
    };
    const nearLabel: TextLabel = {
      id: 'lbl-near',
      text: '**Bold** `code` label',
      position: { x: 140, y: 95 },
      fontSize: 18,
      isBold: false,
      color: { r: 0, g: 0, b: 0, a: 1 },
      presetIndex: 0,
      rotation: 0.25,
    };
    const farLabel: TextLabel = {
      ...nearLabel,
      id: 'lbl-far',
      position: { x: 1500, y: 1500 },
    };
    store.loadSaveData({
      strokes: [],
      fills: [],
      placedImages: [],
      shapes: [nearShape, farShape],
      textLabels: [nearLabel, farLabel],
      scenes: [],
    });
    expect(textLabelContainsPoint(nearLabel, { x: 150, y: 105 }, 10)).toBe(true);

    store.selectTool('eraser');
    store.beginStroke({ x: 150, y: 80 }, true);
    store.addStrokePoint({ x: 150, y: 120 });
    store.endStroke(1);

    expect(store.getSnapshot().shapes.map((s) => s.id)).toEqual(['sh-far']);
    expect(store.getSnapshot().textLabels.map((l) => l.id)).toEqual(['lbl-far']);
  });

  it('caches Path2D safely (guarded for Node) and caches Markdown AST + textLabelSize measurements', () => {
    const stroke = makeStroke('s-path', [
      { x: 0, y: 0 },
      { x: 20, y: 10 },
      { x: 40, y: 0 },
      { x: 60, y: 15 },
    ]);

    // In Node without Path2D global, returns null safely
    const origPath2D = (globalThis as unknown as { Path2D?: unknown }).Path2D;
    (globalThis as unknown as { Path2D?: unknown }).Path2D = undefined;
    expect(getCachedStrokePath2D(stroke)).toBeNull();

    // With Path2D present, caches instance and invalidates when stroke.points grows
    class MockPath2D {
      ops = 0;
      moveTo() {
        this.ops += 1;
      }
      lineTo() {
        this.ops += 1;
      }
      bezierCurveTo() {
        this.ops += 1;
      }
      quadraticCurveTo() {
        this.ops += 1;
      }
    }
    (globalThis as unknown as { Path2D?: unknown }).Path2D = MockPath2D;
    try {
      const p1 = getCachedStrokePath2D(stroke);
      const p2 = getCachedStrokePath2D(stroke);
      expect(p1).not.toBeNull();
      expect(p1).toBe(p2);

      // Mutating live stroke.points invalidates cache cleanly
      stroke.points.push({ x: 80, y: 20 });
      const p3 = getCachedStrokePath2D(stroke);
      expect(p3).not.toBeNull();
      expect(p3).not.toBe(p1);
    } finally {
      (globalThis as unknown as { Path2D?: unknown }).Path2D = origPath2D;
    }

    // Markdown AST & TextLabel size LRU cache
    const md = '# Heading\n- **Bold** and `inline`\n```ts\nconst x = 1;\n```';
    const ast1 = getCachedParsedMarkdown(md);
    const ast2 = getCachedParsedMarkdown(md);
    expect(ast1).toBe(ast2);

    const lbl: TextLabel = {
      id: 'lbl-cache',
      text: md,
      position: { x: 10, y: 20 },
      fontSize: 16,
      isBold: false,
      color: { r: 0, g: 0, b: 0, a: 1 },
      presetIndex: 0,
      rotation: 0,
    };
    const sz1 = textLabelSize(lbl);
    const sz2 = textLabelSize(lbl);
    expect(sz1).toEqual(sz2);
    expect(sz1).not.toBe(sz2); // Returned copy prevents caller mutation of cached entry
    clearTextLabelMeasureCache();
    const sz3 = textLabelSize(lbl);
    expect(sz3).toEqual(sz1);
  });

  it('collectTrailingHighlighterBatch isolates only contiguous top same-opacity highlighters for live snapshot compositing', () => {
    const hBelow = makeStroke(
      'h-below',
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
      ],
      { isHighlighter: true, color: { r: 1, g: 0.9, b: 0, a: 0.4 }, zOrder: 1 }
    );
    const opaquePen = makeStroke(
      'pen-mid',
      [
        { x: 0, y: 10 },
        { x: 50, y: 10 },
      ],
      { zOrder: 2 }
    );
    const hTopDiffOpacity = makeStroke(
      'h-diff',
      [
        { x: 0, y: 20 },
        { x: 50, y: 20 },
      ],
      { isHighlighter: true, color: { r: 0, g: 1, b: 0, a: 0.6 }, zOrder: 3 }
    );
    const hTopSame1 = makeStroke(
      'h-top-1',
      [
        { x: 0, y: 30 },
        { x: 50, y: 30 },
      ],
      { isHighlighter: true, color: { r: 1, g: 0.9, b: 0, a: 0.4 }, zOrder: 4 }
    );
    const hTopSame2 = makeStroke(
      'h-top-2',
      [
        { x: 0, y: 40 },
        { x: 50, y: 40 },
      ],
      { isHighlighter: true, color: { r: 1, g: 0.5, b: 0, a: 0.4 }, zOrder: 5 }
    );

    const noopCtx = {
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      quadraticCurveTo() {},
      stroke() {},
      fill() {},
      arc() {},
      canvas: { width: 0, height: 0 },
    } as unknown as CanvasRenderingContext2D;

    const collected: Stroke[] = [];
    drawCanvasItemsInZOrder(noopCtx, {
      strokes: [hBelow, opaquePen, hTopDiffOpacity, hTopSame1, hTopSame2],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      penPresets: [],
      sharpiePresets: [],
      fillPresets: [],
      isDarkMode: false,
      imageLookup: () => null,
      collectTrailingHighlighterBatch: {
        opacityKey: 40,
        outStrokes: collected,
      },
    });

    // Only the contiguous top same-opacity (0.40) highlighters above the 0.60 highlighter & opaque pen are collected
    expect(collected.map((s) => s.id)).toEqual(['h-top-1', 'h-top-2']);
  });
});
