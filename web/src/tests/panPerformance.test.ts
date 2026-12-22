import { afterEach, describe, expect, it, vi } from 'vitest';
import { computePanOverscanLayout, PanSnapshotCache, shouldUsePanSnapshot } from '../engine/panCache';
import { drawBackgroundGrid } from '../engine/renderer';

describe('Pan Performance Helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('computes overscan layouts safely across desktop, HiDPI, and invalid sizes', () => {
    const desktop = computePanOverscanLayout(1280, 720, 2);
    expect(desktop).not.toBeNull();
    expect(desktop!.marginX).toBe(256);
    expect(desktop!.marginY).toBe(216);
    expect(desktop!.effectiveDpr).toBe(2);
    expect(desktop!.pixelWidth).toBe((1280 + 512) * 2);
    expect(desktop!.pixelHeight).toBe((720 + 432) * 2);

    const fourK = computePanOverscanLayout(3840, 2160, 2);
    expect(fourK).not.toBeNull();
    expect(fourK!.pixelWidth).toBeLessThanOrEqual(8192);
    expect(fourK!.pixelHeight).toBeLessThanOrEqual(8192);
    expect(fourK!.marginX).toBeGreaterThanOrEqual(32);
    expect(fourK!.marginY).toBeGreaterThanOrEqual(32);

    expect(computePanOverscanLayout(0, 720, 2)).toBeNull();
    expect(computePanOverscanLayout(1280, -10, 2)).toBeNull();
    expect(computePanOverscanLayout(1280, 720, 0)).toBeNull();
  });

  it('reuses overscanned PanSnapshotCache for 100 pan frames, re-anchors past margin, and clears on invalidate', () => {
    const createdCanvases: Array<{ width: number; height: number }> = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const c = {
          width: 0,
          height: 0,
          getContext: () => ({}),
        };
        createdCanvases.push(c);
        return c;
      },
    });

    const cache = new PanSnapshotCache();
    let renderCount = 0;

    const renderOrHit = (sig: string, ox: number, oy: number, scale: number) => {
      if (cache.isValidFor(sig, ox, oy, scale)) return false;
      const prepared = cache.prepareCanvas(sig, ox, oy, scale, 800, 600, 1);
      expect(prepared).not.toBeNull();
      renderCount += 1;
      return true;
    };

    const sig = 'rev1|1|800|600';
    for (let i = 0; i < 100; i += 1) {
      const rerendered = renderOrHit(sig, i * 2, 0, 1);
      expect(rerendered).toBe(i === 0);
    }
    expect(renderCount).toBe(1);

    // Moving past reanchorThreshold (~224px for 800px width) triggers one re-anchor
    expect(renderOrHit(sig, 260, 0, 1)).toBe(true);
    expect(renderCount).toBe(2);

    // Signature or scale change invalidates cache immediately
    expect(renderOrHit('rev2|1|800|600', 260, 0, 1)).toBe(true);
    expect(renderCount).toBe(3);
    expect(renderOrHit('rev2|1|800|600', 260, 0, 1.5)).toBe(true);
    expect(renderCount).toBe(4);

    // Invalidate releases backing canvas memory
    cache.invalidate();
    expect(cache.hasSnapshot).toBe(false);
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);

    // Blit works accurately with shifted offset
    let drawnX = 0;
    let drawnY = 0;
    const mockTargetCtx = {
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      drawImage(_img: unknown, dx: number, dy: number) {
        drawnX = dx;
        drawnY = dy;
      },
    } as unknown as CanvasRenderingContext2D;

    expect(renderOrHit(sig, 100, 50, 1)).toBe(true);
    const layout = cache.currentLayout!;
    expect(cache.blitTo(mockTargetCtx, 800, 600, 1, 130, 70)).toBe(true);
    expect(drawnX).toBe(30 - layout.marginX);
    expect(drawnY).toBe(20 - layout.marginY);
  });

  it('uses O(1) CanvasPattern fast path for dots and crisp pixel-snapped drawing for ruled/grid', () => {
    class MockDOMMatrix {
      tx = 0;
      ty = 0;
      sx = 1;
      sy = 1;
      translate(x: number, y: number) {
        this.tx += x;
        this.ty += y;
        return this;
      }
      scale(x: number, y: number) {
        this.sx *= x;
        this.sy *= y;
        return this;
      }
    }
    vi.stubGlobal('DOMMatrix', MockDOMMatrix);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          strokeStyle: '',
          fillStyle: '',
          lineWidth: 1,
          setLineDash() {},
          beginPath() {},
          moveTo() {},
          lineTo() {},
          arc() {},
          stroke() {},
          fill() {},
        }),
      }),
    });

    const makeMockCtx = () => {
      const stats = { fillRectCalls: 0, strokeCalls: 0, setTransformCalls: 0, moveToCalls: 0 };
      const mockCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        save() {},
        restore() {},
        getTransform: () => ({ a: 2, b: 0 }),
        createPattern: () => ({
          setTransform() {
            stats.setTransformCalls += 1;
          },
        }),
        fillRect() {
          stats.fillRectCalls += 1;
        },
        setLineDash() {},
        beginPath() {},
        moveTo() {
          stats.moveToCalls += 1;
        },
        lineTo() {},
        arc() {},
        stroke() {
          stats.strokeCalls += 1;
        },
        fill() {},
      } as unknown as CanvasRenderingContext2D;
      return { mockCtx, stats };
    };

    // Dots stay on the O(1) CanvasPattern fast path
    const dots = makeMockCtx();
    drawBackgroundGrid(dots.mockCtx, 1920, 1080, 'dots', false, false, 15, 25, 0.5);
    expect(dots.stats.fillRectCalls).toBe(2);
    expect(dots.stats.setTransformCalls).toBe(1);
    expect(dots.stats.strokeCalls).toBe(0);

    // Ruled uses pixel-snapped fillRect bars (no pattern bilinear resampling)
    const ruled = makeMockCtx();
    drawBackgroundGrid(ruled.mockCtx, 1920, 1080, 'ruled', false, false, 15, 25, 0.5);
    expect(ruled.stats.fillRectCalls).toBeGreaterThan(10);
    expect(ruled.stats.setTransformCalls).toBe(0);
    expect(ruled.stats.strokeCalls).toBe(0);

    // Grid uses pixel-snapped stroked lines (no pattern bilinear resampling)
    const grid = makeMockCtx();
    drawBackgroundGrid(grid.mockCtx, 1920, 1080, 'grid', false, false, 15, 25, 0.5);
    expect(grid.stats.strokeCalls).toBe(1);
    expect(grid.stats.setTransformCalls).toBe(0);
    expect(grid.stats.moveToCalls).toBeGreaterThan(10);
  });

  it('draws pixel-snapped grid lines cleanly in headless contexts without DOMMatrix', () => {
    let strokeCalls = 0;
    let moveToCalls = 0;
    let fillRectCalls = 0;
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      save() {},
      restore() {},
      fillRect() {
        fillRectCalls += 1;
      },
      setLineDash() {},
      beginPath() {},
      moveTo() {
        moveToCalls += 1;
      },
      lineTo() {},
      stroke() {
        strokeCalls += 1;
      },
    } as unknown as CanvasRenderingContext2D;

    drawBackgroundGrid(mockCtx, 800, 600, 'grid', false, false, 10, 20, 1);
    expect(strokeCalls).toBe(1);
    expect(moveToCalls).toBeGreaterThan(5);

    drawBackgroundGrid(mockCtx, 800, 600, 'ruled', false, false, 10, 20, 1);
    expect(fillRectCalls).toBeGreaterThan(5);
  });

  it('uses adaptive live-vector panning for light/medium boards and snapshot fallback for heavy/PDF scenes', () => {
    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 120,
        shapeCount: 10,
        fillCount: 5,
        imageCount: 1,
        textCount: 8,
        isPDFMode: false,
      })
    ).toBe(false);

    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 260,
        shapeCount: 0,
        fillCount: 0,
        imageCount: 0,
        textCount: 0,
        isPDFMode: false,
      })
    ).toBe(true);

    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 50,
        shapeCount: 0,
        fillCount: 70,
        imageCount: 0,
        textCount: 0,
        isPDFMode: false,
      })
    ).toBe(true);

    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 10,
        shapeCount: 0,
        fillCount: 0,
        imageCount: 6,
        textCount: 0,
        isPDFMode: false,
      })
    ).toBe(true);

    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 0,
        shapeCount: 0,
        fillCount: 0,
        imageCount: 0,
        textCount: 0,
        isPDFMode: true,
      })
    ).toBe(true);
  });
});
