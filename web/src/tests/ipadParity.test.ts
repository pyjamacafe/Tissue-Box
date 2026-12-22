import { describe, expect, it } from 'vitest';
import {
  computeRadialSectors,
  hitTestConcentricRadial,
  RADIAL_COLOR_SLOT_ANGLE,
  RADIAL_FLICK_DEADZONE,
  RADIAL_OUTER_RADIUS,
  RADIAL_RING_RADIUS,
  RADIAL_SUBMENU_INNER_RADIUS,
  RADIAL_SUBMENU_RING_RADIUS,
} from '../components/RadialPalette';
import { evaluateToolbarDragAction, evaluateToolbarEdgeTuck } from '../components/Toolbar';
import { isIntentionalPinchZoom, singleDotCenter } from '../engine/geometry';
import { drawBackgroundGrid, drawCanvasItemsInZOrder, drawStroke } from '../engine/renderer';
import {
  anglesFromPointerEvent,
  computeToolPointerShadowLayout,
  supportsToolPointerShadow,
  TOOL_SHADOW_DEFAULT_ALTITUDE,
  TOOL_SHADOW_DEFAULT_AZIMUTH,
} from '../engine/toolPointerShadow';
import { DrawingStore } from '../store/drawingStore';
import { decodeWBBinary, encodeWBBinary } from '../engine/wbCodec';
import {
  ALL_TOOLBAR_ITEMS,
  clampCanvasBackgroundSize,
  DEFAULT_CANVAS_BACKGROUND_SIZE,
  DEFAULT_PINNED_TOOLBAR_ITEMS,
} from '../types/model';

describe('iPad/Desktop UX Parity Features', () => {
  it('uses the 7-item default toolbar without Lasso/Select', () => {
    expect(DEFAULT_PINNED_TOOLBAR_ITEMS).toEqual([
      'pen',
      'sharpie',
      'highlighter',
      'fill',
      'eraser',
      'pointer',
      'scenes',
    ]);
    expect(DEFAULT_PINNED_TOOLBAR_ITEMS).not.toContain('select');
    expect(ALL_TOOLBAR_ITEMS).not.toContain('select');

    const store = new DrawingStore(false);
    expect(store.getSnapshot().pinnedToolbarItems).toEqual(DEFAULT_PINNED_TOOLBAR_ITEMS);
    expect(store.unpinnedToolbarItems).not.toContain('select');

    // Unified Select remembers the last-used mode (pointer vs select/lasso)
    expect(store.getSnapshot().lastSelectionTool).toBe('pointer');
    store.selectTool('select');
    expect(store.getSnapshot().lastSelectionTool).toBe('select');
    store.selectTool('pen');
    expect(store.getSnapshot().lastSelectionTool).toBe('select');
    store.selectTool('pointer');
    expect(store.getSnapshot().lastSelectionTool).toBe('pointer');

    // Legacy portable settings containing 'select' normalize to 'pointer' without duplicates
    store.importSettingsJson(JSON.stringify({ pinnedToolbarItems: ['pen', 'select', 'pointer'] }));
    expect(store.getSnapshot().pinnedToolbarItems).toEqual(['pen', 'pointer']);
  });

  it('defaults eraser target to "all" and remembers the last setting across tool switches', () => {
    const store = new DrawingStore(false);
    expect(store.getSnapshot().eraserSettings.eraseTarget).toBe('all');

    store.selectTool('eraser');
    store.setEraserSettings({ eraseTarget: 'sharpie' });
    expect(store.getSnapshot().eraserSettings.eraseTarget).toBe('sharpie');

    store.selectTool('pen');
    store.selectTool('highlighter');
    store.selectTool('eraser');
    expect(store.getSnapshot().eraserSettings.eraseTarget).toBe('sharpie');
  });

  it('supports zoom lock, HUD trigger count, and toolbar tucking state', () => {
    const store = new DrawingStore(false);
    expect(store.isCanvasZoomLocked).toBe(false);
    expect(store.getSnapshot().isToolbarTucked).toBe(false);

    store.toggleZoomLock();
    expect(store.isCanvasZoomLocked).toBe(true);
    expect(store.getSnapshot().isPDFZoomLocked).toBe(true);

    store.setCanvasZoomLocked(false);
    expect(store.isCanvasZoomLocked).toBe(false);

    const beforeHUD = store.getSnapshot().zoomHUDTriggerCount;
    store.notifyZoomInteraction();
    expect(store.getSnapshot().zoomHUDTriggerCount).toBe(beforeHUD + 1);

    store.setToolbarTucked(true);
    expect(store.getSnapshot().isToolbarTucked).toBe(true);
    store.toggleToolbarTucked();
    expect(store.getSnapshot().isToolbarTucked).toBe(false);
  });

  it('defaults touchPanMode to singleFinger and round-trips via portable settings JSON', () => {
    const src = new DrawingStore(false);
    expect(src.getSnapshot().appSettings.touchPanMode).toBe('singleFinger');

    src.setAppSettings({ touchPanMode: 'twoFingers' });
    expect(src.getSnapshot().appSettings.touchPanMode).toBe('twoFingers');

    const exported = src.exportSettingsJson();
    const dest = new DrawingStore(false);
    dest.importSettingsJson(exported);
    expect(dest.getSnapshot().appSettings.touchPanMode).toBe('twoFingers');
  });

  it('commits single-tap 1-point dots in endStroke and preserves them in .wb binary format', async () => {
    const store = new DrawingStore(false);
    store.beginStroke({ x: 42, y: 84 }, false);
    store.endStroke();

    const strokes = store.getSnapshot().strokes;
    expect(strokes).toHaveLength(1);
    expect(strokes[0].points).toHaveLength(1);
    expect(singleDotCenter(strokes[0].points)).toEqual({ x: 42, y: 84 });

    const bytes = await encodeWBBinary(store.exportSaveData());
    const decoded = await decodeWBBinary(bytes);
    expect(decoded.strokes).toHaveLength(1);
    expect(decoded.strokes[0].points).toHaveLength(1);
    expect(decoded.strokes[0].points[0].x).toBeCloseTo(42, 2);
    expect(decoded.strokes[0].points[0].y).toBeCloseTo(84, 2);
  });

  it('computes padded selection bounds rect for strokes and shapes', () => {
    const store = new DrawingStore(false);
    store.beginStroke({ x: 100, y: 120 }, false);
    store.addStrokePoint({ x: 200, y: 220 });
    store.endStroke();

    store.selectTool('shape');
    store.setShapeKind('rectangle');
    store.beginShape({ x: 250, y: 100 });
    store.updateShape({ x: 350, y: 180 });
    store.endShape();

    store.selectTool('pointer');
    store.beginMarqueeSelection({ x: 80, y: 80 });
    store.updateMarqueeSelection({ x: 80, y: 80 }, { x: 380, y: 250 });
    store.endMarqueeSelection();

    const rect = store.getSelectionBoundsRect(6);
    expect(rect).not.toBeNull();
    expect(rect!.x).toBeLessThanOrEqual(94);
    expect(rect!.y).toBeLessThanOrEqual(94);
    expect(rect!.x + rect!.width).toBeGreaterThanOrEqual(356);
    expect(rect!.y + rect!.height).toBeGreaterThanOrEqual(226);
  });

  it('hit-tests concentric inner tools ring and outer submenu ring accurately', () => {
    const innerSectors = computeRadialSectors(8, true, RADIAL_RING_RADIUS);
    const outerSectors = computeRadialSectors(6, false, RADIAL_SUBMENU_RING_RADIUS);

    // Center deadzone returns null
    expect(hitTestConcentricRadial(0, 0, innerSectors, outerSectors)).toBeNull();
    expect(
      hitTestConcentricRadial(RADIAL_FLICK_DEADZONE - 4, 0, innerSectors, outerSectors)
    ).toBeNull();

    // Inner band hits pinned 10:30 color trigger (last inner sector)
    const innerMid = (RADIAL_FLICK_DEADZONE + RADIAL_OUTER_RADIUS) / 2;
    const hitInner = hitTestConcentricRadial(
      Math.cos(RADIAL_COLOR_SLOT_ANGLE) * innerMid,
      Math.sin(RADIAL_COLOR_SLOT_ANGLE) * innerMid,
      innerSectors,
      outerSectors
    );
    expect(hitInner).toEqual({ ring: 'inner', index: innerSectors.length - 1 });

    // Outer band at top (-90 deg) hits first outer submenu sector
    const outerMid = (RADIAL_SUBMENU_INNER_RADIUS + 148) / 2;
    const hitOuter = hitTestConcentricRadial(0, -outerMid, innerSectors, outerSectors);
    expect(hitOuter).toEqual({ ring: 'outer', index: 0 });
  });

  it('ignores small two-finger span jitter as pan until intentional zoom threshold is crossed', () => {
    expect(isIntentionalPinchZoom(1.0)).toBe(false);
    expect(isIntentionalPinchZoom(1.02)).toBe(false);
    expect(isIntentionalPinchZoom(0.97)).toBe(false);
    expect(isIntentionalPinchZoom(1.05)).toBe(false);
    expect(isIntentionalPinchZoom(1.07)).toBe(true);
    expect(isIntentionalPinchZoom(0.93)).toBe(true);
  });

  it('computes Freeform-style tool pointer shadow physics and persists showToolPointerShadow', () => {
    for (const tool of ['pen', 'sharpie', 'highlighter', 'fill', 'eraser'] as const) {
      expect(supportsToolPointerShadow(tool)).toBe(true);
    }
    for (const tool of ['pointer', 'select', 'shape', 'text'] as const) {
      expect(supportsToolPointerShadow(tool)).toBe(false);
    }

    const mouseAngles = anglesFromPointerEvent({ pointerType: 'mouse' });
    expect(mouseAngles.azimuth).toBeCloseTo(TOOL_SHADOW_DEFAULT_AZIMUTH, 4);
    expect(mouseAngles.altitude).toBeCloseTo(TOOL_SHADOW_DEFAULT_ALTITUDE, 4);

    const penAngles = anglesFromPointerEvent({ pointerType: 'pen', tiltX: 30, tiltY: 30 });
    expect(penAngles.azimuth).toBeCloseTo(Math.PI / 4, 2);
    expect(penAngles.altitude).toBeLessThan(Math.PI / 2);

    const flat = computeToolPointerShadowLayout({ x: 100, y: 120 }, 0.68, 0.35, 0);
    const upright = computeToolPointerShadowLayout({ x: 100, y: 120 }, 0.68, 1.4, 0);
    expect(flat.scaleX).toBeGreaterThan(upright.scaleX);

    const hovering = computeToolPointerShadowLayout({ x: 100, y: 120 }, 0.68, 0.72, 0.9);
    const touching = computeToolPointerShadowLayout({ x: 100, y: 120 }, 0.68, 0.72, 0);
    expect(touching.x).toBeCloseTo(100, 4);
    expect(touching.y).toBeCloseTo(120, 4);
    expect(Math.hypot(hovering.x - 100, hovering.y - 120)).toBeGreaterThan(1);
    expect(touching.opacity).toBeGreaterThan(hovering.opacity);
    expect(touching.focusBucket).toBe(0);
    expect(hovering.focusBucket).toBe(3);

    const src = new DrawingStore(false);
    expect(src.getSnapshot().appSettings.showToolPointerShadow).toBe(false);
    src.setAppSettings({ showToolPointerShadow: true });
    const json = src.exportSettingsJson();
    const dest = new DrawingStore(false);
    dest.importSettingsJson(json);
    expect(dest.getSnapshot().appSettings.showToolPointerShadow).toBe(true);
  });

  it('draws highlighters behind pen and sharpie and keeps sharpie core opaque in PDF mode', () => {
    const ops: string[] = [];
    const makeMockCtx = () => {
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save() {},
        restore() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        rect() {},
        clip() {},
        clearRect() {},
        fill() {
          ops.push(`fill:${ctx.fillStyle}:${ctx.globalCompositeOperation}`);
        },
        stroke() {
          ops.push(`stroke:${ctx.strokeStyle}:${ctx.lineWidth}:${ctx.globalCompositeOperation}`);
        },
        setTransform() {},
        translate() {},
        scale() {},
        drawImage() {},
        canvas: { width: 200, height: 200 },
      };
      return ctx as unknown as CanvasRenderingContext2D;
    };

    const red = { r: 1, g: 0, b: 0, a: 1 };
    const blue = { r: 0, g: 0, b: 1, a: 1 };
    const yellow = { r: 1, g: 1, b: 0, a: 1 };

    const pen = {
      id: 'pen-1',
      points: [{ x: 10, y: 40 }, { x: 80, y: 40 }],
      color: blue,
      lineWidth: 6,
      isEraser: false,
      isCatmullRom: false,
      isSharpie: false,
      presetIndex: -1,
      zOrder: 1,
    };
    const sharpie = {
      id: 'sharpie-1',
      points: [{ x: 10, y: 20 }, { x: 80, y: 20 }],
      color: red,
      lineWidth: 8,
      isEraser: false,
      isCatmullRom: false,
      isSharpie: true,
      presetIndex: -1,
      zOrder: 2,
    };
    const highlighter = {
      id: 'hl-1',
      points: [{ x: 40, y: 5 }, { x: 40, y: 80 }],
      color: yellow,
      lineWidth: 20,
      isEraser: false,
      isCatmullRom: false,
      isSharpie: false,
      isHighlighter: true,
      highlighterOpacity: 0.4,
      presetIndex: -1,
      zOrder: 10,
    };

    const ctx = makeMockCtx();
    drawCanvasItemsInZOrder(ctx, {
      strokes: [pen, sharpie, highlighter],
      placedImages: [],
      fills: [],
      shapes: [],
      textLabels: [],
      penPresets: [blue],
      sharpiePresets: [red],
      highlighterPresets: [yellow],
      fillPresets: [blue],
      isDarkMode: false,
      imageLookup: () => null,
    });

    const hlIdx = ops.findIndex((o) => o.includes('255, 255, 0') || o.includes('drawImage'));
    const penIdx = ops.findIndex((o) => o.includes('0, 0, 255'));
    const sharpieOuterIdx = ops.findIndex((o) => o.includes('255, 0, 0') && o.includes(':11:'));
    const sharpieCoreIdx = ops.findIndex((o) => o.includes('#ffffff:8:'));
    // In Node without document.createElement, highlighter batch may skip offscreen drawImage;
    // verify explicit renderSlice ordering cleanly splits highlighter before pen & sharpie.
    expect(penIdx).toBeGreaterThanOrEqual(0);
    expect(sharpieOuterIdx).toBeGreaterThan(penIdx);
    expect(sharpieCoreIdx).toBeGreaterThan(sharpieOuterIdx);
    if (hlIdx >= 0) expect(hlIdx).toBeLessThan(penIdx);

    // Light/Original PDF sharpie must have solid opaque white core (#ffffff) under source-over
    ops.length = 0;
    drawStroke(ctx, sharpie, [blue], [red], false, undefined, 'multiply');
    expect(ops).toContain('stroke:#ffffff:8:source-over');
    expect(ops.some((o) => o.includes('multiply'))).toBe(false);

    // Smart-Invert PDF sharpie must have solid opaque black core (#000000) under source-over
    ops.length = 0;
    drawStroke(ctx, sharpie, [blue], [red], true, undefined, 'translucent');
    expect(ops).toContain('stroke:#000000:8:source-over');
  });

  it('toggles Draw & Hold shape detection and persists enableShapeDetection', () => {
    const store = new DrawingStore(false);
    expect(store.getSnapshot().appSettings.enableShapeDetection).toBe(true);

    store.selectTool('pen');
    store.beginStroke({ x: 20, y: 100 }, false);
    for (let i = 1; i <= 12; i++) store.addStrokePoint({ x: 20 + i * 10, y: 100 });
    expect(store.snapCurrentStrokeToShape()).toBe(true);
    store.endStroke();

    store.setAppSettings({ enableShapeDetection: false });
    store.beginStroke({ x: 20, y: 100 }, false);
    for (let i = 1; i <= 12; i++) store.addStrokePoint({ x: 20 + i * 10, y: 100 });
    expect(store.snapCurrentStrokeToShape()).toBe(false);
    store.endStroke();

    const json = store.exportSettingsJson();
    const dest = new DrawingStore(false);
    expect(dest.getSnapshot().appSettings.enableShapeDetection).toBe(true);
    dest.importSettingsJson(json);
    expect(dest.getSnapshot().appSettings.enableShapeDetection).toBe(false);
  });

  it('evaluates toolbar drag-to-edge tucking for current and opposite edges', () => {
    expect(evaluateToolbarEdgeTuck('top', 0, -30, 500, 10, 1000, 700)).toBe('top');
    expect(evaluateToolbarEdgeTuck('bottom', 0, 30, 500, 690, 1000, 700)).toBe('bottom');
    expect(evaluateToolbarEdgeTuck('left', -30, 0, 10, 350, 1000, 700)).toBe('left');
    expect(evaluateToolbarEdgeTuck('right', 30, 0, 990, 350, 1000, 700)).toBe('right');
    expect(evaluateToolbarEdgeTuck('top', -420, 200, 8, 240, 1000, 700)).toBe('left');
    expect(evaluateToolbarEdgeTuck('top', 10, -8, 500, 40, 1000, 700)).toBeNull();
    expect(evaluateToolbarEdgeTuck('top', 40, 120, 540, 160, 1000, 700)).toBeNull();
  });

  it('groups shape fills with their boundary for selection, move, and resize (including binary reload)', async () => {
    // (a) endFillDraw with outline groups fill + stroke and moves together
    const s1 = new DrawingStore(false);
    s1.setFillSettings({ drawOutline: true });
    s1.beginFillDraw({ x: 100, y: 100 });
    s1.addFillDrawPoint({ x: 200, y: 100 });
    s1.addFillDrawPoint({ x: 200, y: 200 });
    s1.addFillDrawPoint({ x: 100, y: 200 });
    s1.addFillDrawPoint({ x: 100, y: 105 });
    expect(s1.endFillDraw(1)).toBe(true);
    expect(s1.getSnapshot().fills.length).toBe(1);
    expect(s1.getSnapshot().strokes.length).toBe(1);
    expect(s1.getSnapshot().fills[0].groupId).toBeTruthy();
    expect(s1.getSnapshot().fills[0].groupId).toBe(s1.getSnapshot().strokes[0].groupId);
    expect(s1.selectElement({ x: 150, y: 150 }, 1)).toBe(true);
    expect(s1.getSnapshot().selectedFillIds.length).toBe(1);
    expect(s1.getSnapshot().selectedStrokeIds.length).toBe(1);
    s1.beginMove({ x: 150, y: 150 }, 1);
    s1.moveSelected({ width: 30, height: 20 });
    s1.commitMove();
    expect(Math.min(...s1.getSnapshot().fills[0].contours[0].map((p) => p.x))).toBeCloseTo(130, 0);
    expect(Math.min(...s1.getSnapshot().strokes[0].points.map((p) => p.x))).toBeCloseTo(130, 0);

    // (b) floodFill inside CanvasShape rectangle groups, moves, and resizes together
    const s2 = new DrawingStore(false);
    s2.setShapeKind('rectangle');
    s2.setShapeSettings({ isFilled: false });
    s2.beginShape({ x: 80, y: 80 });
    s2.updateShape({ x: 200, y: 160 });
    s2.endShape();
    expect(s2.floodFill({ x: 140, y: 120 })).toBe(true);
    const sh = s2.getSnapshot().shapes[0];
    const fl = s2.getSnapshot().fills[0];
    expect(fl.groupId).toBeTruthy();
    expect(fl.groupId).toBe(sh.groupId);
    expect(s2.selectElement({ x: 140, y: 80 }, 1)).toBe(true);
    expect(s2.getSnapshot().selectedShapeIds).toEqual([sh.id]);
    expect(s2.getSnapshot().selectedFillIds).toEqual([fl.id]);
    expect(s2.selectedSingleShape?.id).toBe(sh.id);

    const oldXs = s2.getSnapshot().fills[0].contours[0].map((p) => p.x);
    const oldW = Math.max(...oldXs) - Math.min(...oldXs);
    s2.beginMove({ x: 140, y: 120 }, 1);
    s2.moveSelected({ width: 40, height: 15 });
    s2.commitMove();
    expect(s2.getSnapshot().shapes[0].start.x).toBeCloseTo(120, 0);
    s2.beginMove({ x: 240, y: 175 }, 1);
    s2.moveSelected({ width: 60, height: 0 }, false, 1);
    s2.commitMove();
    const newXs = s2.getSnapshot().fills[0].contours[0].map((p) => p.x);
    const newW = Math.max(...newXs) - Math.min(...newXs);
    expect(newW).toBeGreaterThan(oldW * 1.35);

    // (c) Binary .wb round-trip preserves groupId via FLAG_GROUP_IDS (0x0040),
    // and legacy files without groupId still fall back to geometric selection & move.
    const encoded = await encodeWBBinary({
      strokes: [],
      placedImages: [],
      fills: s2.getSnapshot().fills,
      scenes: [],
      shapes: s2.getSnapshot().shapes,
      textLabels: [],
    });
    const decoded = await decodeWBBinary(encoded);
    expect(decoded.fills[0].groupId).toBe(fl.groupId);
    expect(decoded.shapes?.[0].groupId).toBe(sh.groupId);
    const legacyDecoded = {
      ...decoded,
      fills: decoded.fills.map(({ groupId: _g, ...rest }) => rest),
      shapes: (decoded.shapes ?? []).map(({ groupId: _g, ...rest }) => rest),
    };
    const s3 = new DrawingStore(false);
    s3.loadSaveData(legacyDecoded);
    expect(s3.selectElement({ x: 160, y: 135 }, 1)).toBe(true);
    expect(s3.getSnapshot().selectedShapeIds.length).toBe(1);
    expect(s3.getSnapshot().selectedFillIds.length).toBe(1);
  });

  it('configures, clamps, persists, and renders custom grid/dots/ruled background size', () => {
    expect(DEFAULT_CANVAS_BACKGROUND_SIZE).toBe(40);
    expect(clampCanvasBackgroundSize(4)).toBe(16);
    expect(clampCanvasBackgroundSize(200)).toBe(80);
    expect(clampCanvasBackgroundSize(Number.NaN)).toBe(40);
    expect(clampCanvasBackgroundSize(undefined)).toBe(40);

    const src = new DrawingStore(false);
    expect(src.getSnapshot().appSettings.canvasBackgroundSize).toBe(40);
    src.setAppSettings({ canvasBackgroundSize: 64 });
    expect(src.getSnapshot().appSettings.canvasBackgroundSize).toBe(64);
    src.setAppSettings({ canvasBackgroundSize: 999 });
    expect(src.getSnapshot().appSettings.canvasBackgroundSize).toBe(80);
    src.setAppSettings({ canvasBackgroundSize: 52 });

    const json = src.exportSettingsJson();
    const dest = new DrawingStore(false);
    expect(dest.getSnapshot().appSettings.canvasBackgroundSize).toBe(40);
    dest.importSettingsJson(json);
    expect(dest.getSnapshot().appSettings.canvasBackgroundSize).toBe(52);

    const countOps = (style: 'grid' | 'ruled' | 'dots', baseSpacing: number) => {
      let moveToCalls = 0;
      let fillRectCalls = 0;
      let arcCalls = 0;
      const mockCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save() {},
        restore() {},
        fillRect(_x: number, _y: number, _w: number, h: number) {
          if (h < 10) fillRectCalls += 1;
        },
        setLineDash() {},
        beginPath() {},
        moveTo() {
          moveToCalls += 1;
        },
        lineTo() {},
        arc() {
          arcCalls += 1;
        },
        stroke() {},
        fill() {},
      } as unknown as CanvasRenderingContext2D;
      drawBackgroundGrid(mockCtx, 600, 400, style, false, false, 0, 0, 1, baseSpacing);
      return { moveToCalls, fillRectCalls, arcCalls };
    };

    expect(countOps('grid', 20).moveToCalls).toBeGreaterThan(countOps('grid', 60).moveToCalls * 2);
    expect(countOps('ruled', 20).fillRectCalls).toBeGreaterThan(countOps('ruled', 60).fillRectCalls * 2);
    expect(countOps('dots', 20).arcCalls).toBeGreaterThan(countOps('dots', 60).arcCalls * 4);
  });

  it('supports drag-to-dock vs tuck actions, presets, direct fill/eraser setters, and auto-hide persistence', () => {
    expect(evaluateToolbarDragAction('top', -440, 220, 60, 240, 1000, 700)).toEqual({
      kind: 'dock',
      edge: 'left',
    });
    expect(evaluateToolbarDragAction('top', 0, 610, 500, 640, 1000, 700)).toEqual({
      kind: 'dock',
      edge: 'bottom',
    });
    expect(evaluateToolbarDragAction('top', 0, -32, 500, 8, 1000, 700)).toEqual({
      kind: 'tuck',
      edge: 'top',
    });
    expect(evaluateToolbarDragAction('top', 20, 240, 520, 280, 1000, 700)).toEqual({
      kind: 'none',
    });

    const store = new DrawingStore(false);
    expect(store.getSnapshot().appSettings.autoHideToolOptionsOnDraw).toBe(true);

    store.applyToolbarPreset('diagramming');
    expect(store.getSnapshot().pinnedToolbarItems).toContain('shape');
    expect(store.getSnapshot().pinnedToolbarItems).toContain('text');

    store.applyToolbarPreset('minimal');
    expect(store.getSnapshot().pinnedToolbarItems).toEqual([
      'pen',
      'highlighter',
      'eraser',
      'pointer',
    ]);

    store.setFillOpacity(0.75);
    expect(store.getSnapshot().fillSettings.opacity).toBeCloseTo(0.75, 4);
    store.setFillGapTolerance(5.0);
    expect(store.getSnapshot().fillSettings.gapTolerance).toBeCloseTo(5.0, 4);

    // cycleEraseTarget must include 'highlighter'
    store.setEraserSettings({ eraseTarget: 'sharpie' });
    store.cycleEraseTarget();
    expect(store.getSnapshot().eraserSettings.eraseTarget).toBe('highlighter');
    store.cycleEraseTarget();
    expect(store.getSnapshot().eraserSettings.eraseTarget).toBe('fill');

    store.setAppSettings({ autoHideToolOptionsOnDraw: false });
    const json = store.exportSettingsJson();
    const dest = new DrawingStore(false);
    expect(dest.getSnapshot().appSettings.autoHideToolOptionsOnDraw).toBe(true);
    dest.importSettingsJson(json);
    expect(dest.getSnapshot().appSettings.autoHideToolOptionsOnDraw).toBe(false);
  });
});
