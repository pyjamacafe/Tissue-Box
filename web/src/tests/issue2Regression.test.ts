import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanSnapshotCache, shouldUsePanSnapshot } from '../engine/panCache';
import { computeSnappedBackgroundLines, drawBackgroundGrid } from '../engine/renderer';
import { defaultAppSettings } from '../types/model';
import { drawingStore } from '../store/drawingStore';

afterEach(() => {
  vi.unstubAllGlobals();
  drawingStore.setAppSettings({ showZoomIndicator: true });
});

describe('GitHub Issue #2 regressions', () => {
  it('reuses overscanned PanSnapshotCache smoothly across continuous zoom and pan deltas', () => {
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: () => null,
    };
    vi.stubGlobal('document', {
      createElement: () => mockCanvas,
    });

    const cache = new PanSnapshotCache();
    const prepared = cache.prepareCanvas('wb-sig-1', 0, 0, 0.31, 800, 600, 2);
    expect(prepared).not.toBeNull();
    expect(cache.hasSnapshot).toBe(true);
    expect(cache.currentAnchorScale).toBeCloseTo(0.31, 5);

    // Smooth zoom + pan inside [0.65, 1.25] and overscan margins remains valid
    expect(cache.isValidForViewport('wb-sig-1', 8, -6, 0.35, 800, 600)).toBe(true);
    expect(cache.isValidForViewport('wb-sig-1', 12, 10, 0.38, 800, 600)).toBe(true);

    // Exceeding ratio bounds or overscan margins requires re-anchor
    expect(cache.isValidForViewport('wb-sig-1', 0, 0, 0.31 * 1.35, 800, 600)).toBe(false);
    expect(cache.isValidForViewport('wb-sig-1', 0, 0, 0.31 * 0.55, 800, 600)).toBe(false);
    expect(cache.isValidForViewport('wb-sig-1', 900, 0, 0.31, 800, 600)).toBe(false);
    expect(cache.isValidForViewport('wb-sig-other', 0, 0, 0.31, 800, 600)).toBe(false);

    // blitViewportTo computes scaled destination draw rect without re-rendering
    let drawnRect: [number, number, number, number] | null = null;
    const mockCtx = {
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      drawImage(_img: unknown, x: number, y: number, w: number, h: number) {
        drawnRect = [x, y, w, h];
      },
    } as unknown as CanvasRenderingContext2D;

    expect(cache.blitViewportTo(mockCtx, 1600, 1200, 2, 10, -5, 0.31 * 1.15)).toBe(true);
    expect(drawnRect).not.toBeNull();
    const layout = cache.currentLayout!;
    const expectedW = (layout.pixelWidth / layout.effectiveDpr) * 1.15;
    expect(drawnRect![2]).toBeCloseTo(expectedW, 3);
  });

  it('honors high visiblePointCount in shouldUsePanSnapshot even with few strokes', () => {
    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 40,
        shapeCount: 0,
        fillCount: 0,
        imageCount: 0,
        textCount: 0,
        isPDFMode: false,
        visiblePointCount: 900,
      })
    ).toBe(false);

    expect(
      shouldUsePanSnapshot({
        visibleStrokeCount: 40,
        shapeCount: 0,
        fillCount: 0,
        imageCount: 0,
        textCount: 0,
        isPDFMode: false,
        visiblePointCount: 3200,
      })
    ).toBe(true);
  });

  it('draws every ruled background line at exact integer device pixels with identical thickness', () => {
    const fractionalScales = [0.31, 0.67, 1.13, 1.59];
    for (const dpr of [1, 2]) {
      for (const scale of fractionalScales) {
        const spacing = 40 * scale;
        const { positions, thickness } = computeSnappedBackgroundLines(13.7, 500, spacing, dpr);
        expect(positions.length).toBeGreaterThan(5);
        expect(thickness).toBeCloseTo(1 / dpr, 6);

        let prevPx = -1;
        for (const y of positions) {
          const px = y * dpr;
          expect(Math.abs(px - Math.round(px))).toBeLessThan(1e-6);
          expect(Math.round(px)).toBeGreaterThan(prevPx);
          prevPx = Math.round(px);
        }

        const drawnRects: Array<{ y: number; h: number }> = [];
        const mockCtx = {
          fillStyle: '',
          strokeStyle: '',
          lineWidth: 1,
          save() {},
          restore() {},
          getTransform: () => ({ a: dpr, b: 0 }),
          fillRect(_x: number, y: number, _w: number, h: number) {
            if (h < 10) drawnRects.push({ y, h });
          },
        } as unknown as CanvasRenderingContext2D;

        drawBackgroundGrid(mockCtx, 800, 500, 'ruled', false, true, 0, 13.7, scale, 40);
        expect(drawnRects.length).toBe(positions.length);
        for (const r of drawnRects) {
          expect(r.h).toBeCloseTo(1 / dpr, 6);
          expect(Math.abs(r.y * dpr - Math.round(r.y * dpr))).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('enforces radial wheel CSS stacking context so backdrop blur cannot cover icons', () => {
    const cssPath = resolve(process.cwd(), 'src/index.css');
    const css = readFileSync(cssPath, 'utf8');
    const ringBlock = css.match(/\.radial-ring\s*\{[^}]*\}/)?.[0] ?? '';
    const backdropBlock = css.match(/\.radial-donut-backdrop\s*\{[^}]*\}/)?.[0] ?? '';
    const wedgesBlock = css.match(/\.radial-wedges-svg\s*\{[^}]*\}/)?.[0] ?? '';
    const slotsBlock = css.match(/\.radial-slots-layer\s*\{[^}]*\}/)?.[0] ?? '';
    const hubBlock = css.match(/\.radial-center-hub\s*\{[^}]*\}/)?.[0] ?? '';

    expect(ringBlock).toContain('isolation: isolate');
    expect(backdropBlock).toMatch(/z-index:\s*0\s*;/);
    expect(wedgesBlock).toMatch(/z-index:\s*1\s*;/);
    expect(slotsBlock).toMatch(/z-index:\s*2\s*;/);
    expect(hubBlock).toMatch(/z-index:\s*3\s*;/);
  });

  it('defaults showZoomIndicator to true and round-trips through portable settings JSON', () => {
    expect(defaultAppSettings().showZoomIndicator).toBe(true);
    expect(drawingStore.getSnapshot().appSettings.showZoomIndicator).toBe(true);

    drawingStore.setAppSettings({ showZoomIndicator: false });
    expect(drawingStore.getSnapshot().appSettings.showZoomIndicator).toBe(false);

    const exported = drawingStore.exportSettingsJson();
    drawingStore.setAppSettings({ showZoomIndicator: true });
    expect(drawingStore.getSnapshot().appSettings.showZoomIndicator).toBe(true);

    drawingStore.importSettingsJson(exported);
    expect(drawingStore.getSnapshot().appSettings.showZoomIndicator).toBe(false);
  });
});
