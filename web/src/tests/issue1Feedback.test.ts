import { describe, expect, it } from 'vitest';
import { eraseStrokes } from '../engine/geometry';
import { resolveStrokeColor, effectiveZOrderRank, compareZOrderRank } from '../engine/renderer';
import { decodeWBFile, encodeWBBinary, encodeWBJson, isBinaryWB } from '../engine/wbCodec';
import {
  DrawingStore,
  parseClipboardPayload,
  TISSUE_BOX_CLIPBOARD_PREFIX,
} from '../store/drawingStore';
import {
  DEFAULT_HIGHLIGHTER_LIGHT_PRESETS,
  DEFAULT_LIGHT_PRESETS,
  DEFAULT_PEN_LIGHT_PRESETS,
  strokeHighlighterOpacity,
  type CanvasShape,
  type SaveData,
  type Stroke,
} from '../types/model';

describe('Issue #1 Feedback: Recolor, Cut, Highlighter, Toolbar & Z-Order', () => {
  it('recolors pointer and lasso selections cleanly including custom colors and highlighters', () => {
    const store = new DrawingStore(false);

    // Draw a pen stroke and a highlighter stroke
    store.selectTool('pen');
    store.beginStroke({ x: 10, y: 10 }, false);
    store.addStrokePoint({ x: 80, y: 10 });
    store.endStroke();

    store.selectTool('highlighter');
    store.setHighlighterOpacity(0.52);
    store.beginStroke({ x: 10, y: 40 }, false);
    store.addStrokePoint({ x: 80, y: 40 });
    store.endStroke();

    const [penStroke, hlStroke] = store.getSnapshot().strokes;
    expect(penStroke.isHighlighter).toBeFalsy();
    expect(hlStroke.isHighlighter).toBe(true);
    expect(strokeHighlighterOpacity(hlStroke)).toBeCloseTo(0.52, 2);

    // Select pen stroke via Pointer tool and recolor with a custom non-preset color (presetIndex = -1)
    store.selectTool('pointer');
    expect(store.selectElement({ x: 45, y: 10 })).toBe(true);
    const customPurple = { r: 0.52, g: 0.14, b: 0.88, a: 1 };
    store.recolorSelected(customPurple, -1);

    const updatedPen = store.getSnapshot().strokes.find((s) => s.id === penStroke.id)!;
    expect(updatedPen.presetIndex).toBe(-1);
    const resolvedCustom = resolveStrokeColor(
      updatedPen,
      store.penPresets,
      store.sharpiePresets,
      store.highlighterPresets
    );
    expect(resolvedCustom.r).toBeCloseTo(0.52, 2);
    expect(resolvedCustom.g).toBeCloseTo(0.14, 2);
    expect(resolvedCustom.b).toBeCloseTo(0.88, 2);

    // Recoloring a highlighter stroke preserves its stored opacity
    expect(store.selectElement({ x: 45, y: 40 })).toBe(true);
    const customGreen = { r: 0.2, g: 0.9, b: 0.4, a: 1 };
    store.recolorSelected(customGreen, -1);
    const updatedHL = store.getSnapshot().strokes.find((s) => s.id === hlStroke.id)!;
    expect(updatedHL.presetIndex).toBe(-1);
    expect(strokeHighlighterOpacity(updatedHL)).toBeCloseTo(0.52, 2);

    // Undo restores prior color cleanly
    store.undo();
    const revertedHL = store.getSnapshot().strokes.find((s) => s.id === hlStroke.id)!;
    expect(revertedHL.presetIndex).toBe(0);
  });

  it('cutSelected copies and deletes in a single undoable step and pastes back cleanly', () => {
    const store = new DrawingStore(false);
    store.selectTool('pen');
    store.beginStroke({ x: 20, y: 20 }, false);
    store.addStrokePoint({ x: 120, y: 20 });
    store.endStroke();

    const origId = store.getSnapshot().strokes[0].id;
    store.selectTool('pointer');
    expect(store.selectElement({ x: 70, y: 20 })).toBe(true);
    expect(store.hasSelection).toBe(true);

    store.cutSelected();
    expect(store.getSnapshot().strokes).toHaveLength(0);
    expect(store.hasSelection).toBe(false);

    // Single undo restores the cut stroke
    store.undo();
    expect(store.getSnapshot().strokes).toHaveLength(1);
    expect(store.getSnapshot().strokes[0].id).toBe(origId);

    // Redo removes it again, and pasteInternal restores from clipboard
    store.redo();
    expect(store.getSnapshot().strokes).toHaveLength(0);
    store.pasteInternal();
    expect(store.getSnapshot().strokes).toHaveLength(1);
    expect(store.getSnapshot().strokes[0].id).not.toBe(origId);
  });

  it('supports highlighter erase target isolation and preserves isHighlighter + zOrder across binary v2 & JSON .wb codecs', async () => {
    const penStroke: Stroke = {
      id: 'pen-1',
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      color: DEFAULT_PEN_LIGHT_PRESETS[0],
      lineWidth: 3,
      isEraser: false,
      isCatmullRom: false,
      isSharpie: false,
      presetIndex: 0,
      zOrder: 10,
    };
    const hlStroke: Stroke = {
      id: 'hl-1',
      points: Array.from({ length: 11 }, (_, i) => ({ x: i * 10, y: 0 })),
      color: { ...DEFAULT_HIGHLIGHTER_LIGHT_PRESETS[0], a: 0.38 },
      lineWidth: 18,
      isEraser: false,
      isCatmullRom: false,
      isSharpie: false,
      isHighlighter: true,
      presetIndex: 0,
      zOrder: 5,
    };
    const eraserStroke: Stroke = {
      id: 'er-1',
      points: [{ x: 50, y: -10 }, { x: 50, y: 10 }],
      color: { r: 0, g: 0, b: 0, a: 1 },
      lineWidth: 20,
      isEraser: true,
      isCatmullRom: false,
      isSharpie: false,
      presetIndex: -1,
    };

    // Pen target erases penStroke but leaves hlStroke untouched
    const afterPenErase = eraseStrokes(
      [penStroke, hlStroke],
      eraserStroke,
      'full',
      'pen',
      () => 'gen-id'
    );
    expect(afterPenErase.map((s) => s.id)).toEqual(['hl-1']);

    // Highlighter target erases hlStroke but leaves penStroke untouched
    const afterHLErase = eraseStrokes(
      [penStroke, hlStroke],
      eraserStroke,
      'full',
      'highlighter',
      () => 'gen-id'
    );
    expect(afterHLErase.map((s) => s.id)).toEqual(['pen-1']);

    // Partial erase splits preserve isHighlighter & zOrder
    const afterPartialHL = eraseStrokes(
      [hlStroke],
      eraserStroke,
      'partial',
      'highlighter',
      () => 'split-id'
    );
    expect(afterPartialHL.length).toBeGreaterThanOrEqual(2);
    for (const part of afterPartialHL) {
      expect(part.isHighlighter).toBe(true);
      expect(part.zOrder).toBe(5);
    }

    // Binary v2 & JSON round-trip preserves isHighlighter and zOrder across all element types
    const shape: CanvasShape = {
      id: 'sh-1',
      kind: 'rectangle',
      start: { x: 10, y: 10 },
      end: { x: 90, y: 60 },
      color: DEFAULT_LIGHT_PRESETS[0],
      lineWidth: 2,
      isFilled: true,
      presetIndex: 0,
      rotation: 0,
      zOrder: 25,
    };
    const saveData: SaveData = {
      strokes: [penStroke, hlStroke],
      placedImages: [],
      fills: [],
      shapes: [shape],
      textLabels: [],
      scenes: [],
    };

    const bin = await encodeWBBinary(saveData);
    expect(isBinaryWB(bin)).toBe(true);
    const decodedBin = await decodeWBFile(bin);
    expect(decodedBin.strokes[0].isHighlighter).toBeFalsy();
    expect(decodedBin.strokes[0].zOrder).toBe(10);
    expect(decodedBin.strokes[1].isHighlighter).toBe(true);
    expect(decodedBin.strokes[1].zOrder).toBe(5);
    expect(decodedBin.shapes?.[0].zOrder).toBe(25);

    const jsonStr = encodeWBJson(saveData);
    const decodedJson = await decodeWBFile(new TextEncoder().encode(jsonStr));
    expect(decodedJson.strokes[1].isHighlighter).toBe(true);
    expect(decodedJson.strokes[1].zOrder).toBe(5);
    expect(decodedJson.shapes?.[0].zOrder).toBe(25);
  });

  it('reorders layers with bringSelectedToFront/sendSelectedToBack/Forward/Backward and respects z-order hit-testing', () => {
    const store = new DrawingStore(false);

    // Create overlapping Shape (bottom) and Stroke (top) at (50, 50)
    store.selectTool('shape');
    store.setShapeKind('rectangle');
    store.setShapeSettings({ isFilled: true });
    store.beginShape({ x: 10, y: 10 });
    store.updateShape({ x: 100, y: 100 });
    store.endShape();

    store.selectTool('pen');
    store.beginStroke({ x: 10, y: 50 }, false);
    store.addStrokePoint({ x: 100, y: 50 });
    store.endStroke();

    const shapeId = store.getSnapshot().shapes[0].id;
    const strokeId = store.getSnapshot().strokes[0].id;

    // Initially stroke was created after shape, so clicking (50, 50) hits stroke
    store.selectTool('pointer');
    expect(store.selectElement({ x: 50, y: 50 })).toBe(true);
    expect(store.getSnapshot().selectedStrokeIds).toEqual([strokeId]);

    // Send stroke to back -> now shape is on top!
    store.sendSelectedToBack();
    const sAfterBack = store.getSnapshot().strokes[0];
    const shAfterBack = store.getSnapshot().shapes[0];
    expect(
      compareZOrderRank(
        effectiveZOrderRank(sAfterBack.zOrder, 3, 0),
        effectiveZOrderRank(shAfterBack.zOrder, 2, 0)
      )
    ).toBeLessThan(0);

    // Hit-test at (50, 50) now picks the shape!
    store.clearLassoSelection();
    expect(store.selectElement({ x: 50, y: 50 })).toBe(true);
    expect(store.getSnapshot().selectedShapeIds).toEqual([shapeId]);

    // Send shape backward -> stroke is back on top
    store.sendSelectedBackward();
    expect(
      compareZOrderRank(
        effectiveZOrderRank(store.getSnapshot().shapes[0].zOrder, 2, 0),
        effectiveZOrderRank(store.getSnapshot().strokes[0].zOrder, 3, 0)
      )
    ).toBeLessThan(0);

    // Bring shape forward -> shape returns above stroke
    store.bringSelectedForward();
    expect(
      compareZOrderRank(
        effectiveZOrderRank(store.getSnapshot().shapes[0].zOrder, 2, 0),
        effectiveZOrderRank(store.getSnapshot().strokes[0].zOrder, 3, 0)
      )
    ).toBeGreaterThan(0);

    // Bring shape to front & undo
    store.sendSelectedToBack();
    store.bringSelectedToFront();
    expect(
      compareZOrderRank(
        effectiveZOrderRank(store.getSnapshot().shapes[0].zOrder, 2, 0),
        effectiveZOrderRank(store.getSnapshot().strokes[0].zOrder, 3, 0)
      )
    ).toBeGreaterThan(0);

    store.undo();
    expect(
      compareZOrderRank(
        effectiveZOrderRank(store.getSnapshot().shapes[0].zOrder, 2, 0),
        effectiveZOrderRank(store.getSnapshot().strokes[0].zOrder, 3, 0)
      )
    ).toBeLessThan(0);
  });

  it('pins, reorders, and unpins toolbar items cleanly for Settings -> Toolbar', () => {
    const store = new DrawingStore(false);
    expect(store.getSnapshot().pinnedToolbarItems).toContain('highlighter');
    expect(store.getSnapshot().pinnedToolbarItems).not.toContain('shape');

    store.pinToolbarItem('shape');
    expect(store.getSnapshot().pinnedToolbarItems).toContain('shape');

    // Move shape before pen
    store.pinToolbarItem('shape', 'pen');
    expect(store.getSnapshot().pinnedToolbarItems[0]).toBe('shape');

    store.unpinToolbarItem('shape');
    expect(store.getSnapshot().pinnedToolbarItems).not.toContain('shape');

    store.resetToolbarLayout();
    expect(store.getSnapshot().pinnedToolbarItems).toContain('highlighter');
    expect(store.getSnapshot().appSettings.toolbarDockEdge).toBe('top');
  });

  it('copy/cut preserves object fidelity, prefers internal clipboard over stale OS images, and enables radial Paste', () => {
    const store = new DrawingStore(false);
    expect(store.getSnapshot().hasClipboardContent).toBe(false);
    expect(store.shouldPreferInternalClipboard()).toBe(false);

    // Draw an unfilled ellipse shape
    store.selectTool('shape');
    store.setShapeSettings({ kind: 'ellipse', isFilled: false });
    store.beginShape({ x: 40, y: 50 });
    store.updateShape({ x: 160, y: 150 });
    store.endShape();

    // Select the unfilled ellipse with Pointer tool (empty selectionBoundary)
    store.selectTool('pointer');
    store.lastCanvasTapLocation = { x: 40, y: 100 };
    expect(store.selectElement({ x: 40, y: 100 })).toBe(true);
    expect(store.getSnapshot().selectedShapeIds).toHaveLength(1);
    expect(store.getSnapshot().selectionBoundary).toHaveLength(0);

    // Copy produces a prefixed payload, flips hasClipboardContent + preferInternalClipboard
    const serialized = store.copySelected();
    expect(serialized).not.toBeNull();
    expect(serialized!.startsWith(TISSUE_BOX_CLIPBOARD_PREFIX)).toBe(true);
    expect(store.getSnapshot().hasClipboardContent).toBe(true);
    expect(store.shouldPreferInternalClipboard()).toBe(true);

    // Immediate paste offsets cleanly by (+24, +24), keeps Pointer tool, and preserves kind/isFilled
    expect(store.pasteInternal()).toBe(true);
    const afterPaste = store.getSnapshot();
    expect(afterPaste.shapes).toHaveLength(2);
    expect(afterPaste.placedImages).toHaveLength(0);
    expect(afterPaste.currentTool).toBe('pointer');
    const pastedShape = afterPaste.shapes[1];
    expect(pastedShape.kind).toBe('ellipse');
    expect(pastedShape.isFilled).toBe(false);
    expect(pastedShape.start.x).toBeCloseTo(64, 1);
    expect(pastedShape.start.y).toBeCloseTo(74, 1);

    // Cut removes the pasted copy while keeping hasClipboardContent true for radial menu Paste
    const cutPayload = store.cutSelected();
    expect(cutPayload).not.toBeNull();
    expect(store.getSnapshot().shapes).toHaveLength(1);
    expect(store.hasSelection).toBe(false);
    expect(store.getSnapshot().hasClipboardContent).toBe(true);

    // Right-clicking at (300, 220) updates lastCanvasTapLocation and Paste drops the object there
    store.lastCanvasTapLocation = { x: 300, y: 220 };
    expect(store.pasteInternal()).toBe(true);
    const repasted = store.getSnapshot().shapes[1];
    expect(repasted.kind).toBe('ellipse');
    expect(repasted.isFilled).toBe(false);
    expect(Math.abs(repasted.start.x - 300)).toBeLessThan(6);
    expect(Math.abs(repasted.start.y - 220)).toBeLessThan(6);

    // Window blur resets internal priority (allowing fresh external screenshots),
    // while cross-tab serialized Tissue Box payloads still parse & paste cleanly
    store.markWindowBlurredForClipboard();
    expect(store.shouldPreferInternalClipboard()).toBe(false);
    const parsed = parseClipboardPayload(serialized!);
    expect(parsed?.shapes).toHaveLength(1);
    expect(parsed?.shapes[0].kind).toBe('ellipse');
    expect(parsed?.shapes[0].isFilled).toBe(false);

    const otherTabStore = new DrawingStore(false);
    otherTabStore.lastCanvasTapLocation = { x: 400, y: 300 };
    expect(otherTabStore.pasteFromSerialized(serialized!)).toBe(true);
    expect(otherTabStore.getSnapshot().shapes).toHaveLength(1);
    expect(otherTabStore.getSnapshot().shapes[0].kind).toBe('ellipse');
    expect(otherTabStore.getSnapshot().shapes[0].isFilled).toBe(false);
    expect(otherTabStore.getSnapshot().hasClipboardContent).toBe(true);
  });
});
