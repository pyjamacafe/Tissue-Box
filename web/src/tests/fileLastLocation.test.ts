import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PDFCanvasDocument } from '../types/model';
import {
  clearFileLastLocations,
  computeRestoredMarkdownScrollTop,
  computeRestoredPDFViewport,
  flushPendingFileLocations,
  loadFileLastLocation,
  removeFileLastLocation,
  saveFileLastLocation,
  scheduleSaveFileLastLocation,
} from '../utils/fileLastLocation';
import { DrawingStore } from '../store/drawingStore';

function makeSamplePDFDoc(pageCount = 10, scrollMode: PDFCanvasDocument['scrollMode'] = 'continuous'): PDFCanvasDocument {
  return {
    pdfDataBase64: 'AAAA',
    pageSizes: Array.from({ length: pageCount }, () => ({ width: 612, height: 792 })),
    pageGap: 24,
    scrollMode,
    appearance: 'original',
  };
}

describe('fileLastLocation persistence and viewport restoration', () => {
  beforeEach(() => {
    clearFileLastLocations();
  });

  afterEach(() => {
    clearFileLastLocations();
  });

  it('saves, schedules/flushes, loads, and removes locations for PDF, Markdown, and Canvas files', () => {
    saveFileLastLocation('pdf-1', {
      kind: 'pdf',
      pageIndex: 4,
      centerX: 0,
      centerY: 3600,
      scale: 1.5,
      scrollMode: 'continuous',
      zoomMode: 'free',
      updatedAt: 1000,
    });
    saveFileLastLocation('md-1', {
      kind: 'markdown',
      scrollRatio: 0.62,
      scrollTop: 1240,
      maxScroll: 2000,
      editorScrollRatio: 0.58,
      editorSelectionStart: 420,
      updatedAt: 2000,
    });
    scheduleSaveFileLastLocation('canvas-1', {
      kind: 'canvas',
      centerX: 480,
      centerY: -310,
      scale: 1.35,
      updatedAt: 3000,
    });

    // Pending scheduled save is readable immediately before timer fires
    expect(loadFileLastLocation('canvas-1')).toMatchObject({
      kind: 'canvas',
      centerX: 480,
      centerY: -310,
      scale: 1.35,
    });

    flushPendingFileLocations();

    expect(loadFileLastLocation('pdf-1')).toMatchObject({
      kind: 'pdf',
      pageIndex: 4,
      centerY: 3600,
      scale: 1.5,
      zoomMode: 'free',
    });
    expect(loadFileLastLocation('md-1')).toMatchObject({
      kind: 'markdown',
      scrollRatio: 0.62,
      scrollTop: 1240,
      editorScrollRatio: 0.58,
      editorSelectionStart: 420,
    });
    expect(loadFileLastLocation('canvas-1')).toMatchObject({
      kind: 'canvas',
      centerX: 480,
      centerY: -310,
      scale: 1.35,
    });

    removeFileLastLocation('pdf-1');
    expect(loadFileLastLocation('pdf-1')).toBeNull();
  });

  it('restores PDF free-zoom scale & exact reading center, adapts fitWidth on resize, and handles deleted pages or scroll-mode changes', () => {
    const doc = makeSamplePDFDoc(10, 'continuous');
    // Page 5 starts at 5 * (792 + 24) = 4080; center of page 5 is ~4476
    const freeRestored = computeRestoredPDFViewport({
      doc,
      saved: {
        pageIndex: 5,
        centerX: 30,
        centerY: 4476,
        scale: 1.8,
        scrollMode: 'continuous',
        zoomMode: 'free',
      },
      canvasSize: { width: 1200, height: 800 },
      fallbackZoomMode: 'fitWidth',
    });
    expect(freeRestored.pageIndex).toBe(5);
    expect(freeRestored.zoomMode).toBe('free');
    expect(freeRestored.viewport.scale).toBeCloseTo(1.8, 3);
    const restoredCenterY = (800 / 2 - freeRestored.viewport.offsetY) / freeRestored.viewport.scale;
    expect(restoredCenterY).toBeCloseTo(4476, 1);

    // Fit-Width recomputes crisp scale for narrower window while keeping reading Y centered
    const fitRestored = computeRestoredPDFViewport({
      doc,
      saved: {
        pageIndex: 5,
        centerX: 0,
        centerY: 4476,
        scale: 2.0,
        scrollMode: 'continuous',
        zoomMode: 'fitWidth',
      },
      canvasSize: { width: 800, height: 700 },
      fallbackZoomMode: 'fitWidth',
    });
    expect(fitRestored.zoomMode).toBe('fitWidth');
    expect(fitRestored.viewport.scale).toBeLessThan(1.4);
    const fitCenterY = (700 / 2 - fitRestored.viewport.offsetY) / fitRestored.viewport.scale;
    expect(fitCenterY).toBeCloseTo(4476, 1);

    // Out-of-bounds page (e.g., pages deleted) clamps safely to last page
    const clamped = computeRestoredPDFViewport({
      doc: makeSamplePDFDoc(3, 'continuous'),
      saved: {
        pageIndex: 9,
        centerX: 0,
        centerY: 8000,
        scale: 1.2,
        scrollMode: 'continuous',
        zoomMode: 'free',
      },
      canvasSize: { width: 1000, height: 700 },
      fallbackZoomMode: 'fitWidth',
    });
    expect(clamped.pageIndex).toBe(2);

    // Changed scrollMode falls back cleanly to fitting the saved page index
    const modeChanged = computeRestoredPDFViewport({
      doc: makeSamplePDFDoc(10, 'singlePage'),
      saved: {
        pageIndex: 6,
        centerX: 0,
        centerY: 5000,
        scale: 1.5,
        scrollMode: 'continuous',
        zoomMode: 'fitWidth',
      },
      canvasSize: { width: 1000, height: 700 },
      fallbackZoomMode: 'fitWidth',
    });
    expect(modeChanged.pageIndex).toBe(6);
  });

  it('restores Markdown exact scrollTop when height matches and proportional ratio after resize', () => {
    const saved = { scrollRatio: 0.5, scrollTop: 1020, maxScroll: 2040 };
    expect(computeRestoredMarkdownScrollTop(saved, 2050)).toBe(1020);
    expect(computeRestoredMarkdownScrollTop(saved, 3200)).toBeCloseTo(1600, 1);
    expect(computeRestoredMarkdownScrollTop(saved, 0)).toBe(0);
  });

  it('wires DrawingStore restore requests for PDF and Canvas with immediate navigation', () => {
    const store = new DrawingStore();
    const pdfDoc = makeSamplePDFDoc(8, 'continuous');
    store.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
      pdfDocument: pdfDoc,
    });
    store.requestRestorePDFLocation({
      pageIndex: 4,
      centerX: 12,
      centerY: 3600,
      scale: 1.6,
      scrollMode: 'continuous',
      zoomMode: 'free',
    });
    const pdfSnap = store.getSnapshot();
    expect(pdfSnap.currentPDFPageIndex).toBe(4);
    expect(pdfSnap.pdfZoomMode).toBe('free');
    expect(pdfSnap.pendingPDFPageJump?.pageIndex).toBe(4);
    expect(pdfSnap.pendingPDFPageJump?.restoreCenter).toMatchObject({
      centerX: 12,
      centerY: 3600,
      scale: 1.6,
      zoomMode: 'free',
    });

    store.loadSaveData({
      strokes: [],
      placedImages: [],
      fills: [],
      scenes: [],
    });
    store.requestRestoreCanvasLocation({ centerX: -240, centerY: 515, scale: 1.75 });
    const canvasSnap = store.getSnapshot();
    expect(canvasSnap.needsRecenter).toBe(false);
    expect(canvasSnap.pendingSceneNavigation).toMatchObject({
      centerX: -240,
      centerY: 515,
      scale: 1.75,
      immediate: true,
    });
  });
});
