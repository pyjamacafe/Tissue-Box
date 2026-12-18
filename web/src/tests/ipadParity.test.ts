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
import { isIntentionalPinchZoom, singleDotCenter } from '../engine/geometry';
import { DrawingStore } from '../store/drawingStore';
import { decodeWBBinary, encodeWBBinary } from '../engine/wbCodec';
import { DEFAULT_PINNED_TOOLBAR_ITEMS } from '../types/model';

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

    const store = new DrawingStore(false);
    expect(store.getSnapshot().pinnedToolbarItems).toEqual(DEFAULT_PINNED_TOOLBAR_ITEMS);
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
});
