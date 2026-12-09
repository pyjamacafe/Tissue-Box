import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  classifyPdfSpanSeparator,
  computePdfSpanLayout,
  normalizePdfFontFamily,
} from '../utils/pdfTextLayout';
import { buildPDFPageTextSpans } from '../engine/pdfTextEngine';

describe('pdfTextLayout alignment engine', () => {
  it('normalizes PDF.js font families into safe CSS generics', () => {
    expect(normalizePdfFontFamily('serif')).toBe('serif');
    expect(normalizePdfFontFamily('sans-serif')).toBe('sans-serif');
    expect(normalizePdfFontFamily('monospace')).toBe('monospace');
    expect(normalizePdfFontFamily('Courier New')).toBe('monospace');
    expect(normalizePdfFontFamily('Times New Roman, serif')).toBe('serif');
    expect(normalizePdfFontFamily('Helvetica Neue')).toBe('sans-serif');
    expect(normalizePdfFontFamily(undefined)).toBe('sans-serif');
  });

  it('calibrates scaleX so DOM glyph width matches PDF target advance width', () => {
    const fakeMeasure = (_str: string, size: number) => size * 10; // e.g., 160px at 16px

    // Condensed PDF font: PDF target is 120px while browser font renders 160px -> scaleX = 0.75
    const condensed = computePdfSpanLayout({
      str: 'Architecture overview',
      targetWidthPx: 120,
      fontSizePx: 16,
      fontFamily: 'serif',
      measureTextWidth: fakeMeasure,
    });
    expect(condensed.cssFontSizePx).toBe(16);
    expect(condensed.uniformScale).toBe(1);
    expect(condensed.scaleX).toBeCloseTo(0.75, 5);
    expect(condensed.transform).toBe('scaleX(0.75000)');

    // Wide / monospace PDF font: PDF target is 240px while browser font renders 160px -> scaleX = 1.5
    const wide = computePdfSpanLayout({
      str: 'Architecture overview',
      targetWidthPx: 240,
      fontSizePx: 16,
      fontFamily: 'monospace',
      measureTextWidth: fakeMeasure,
    });
    expect(wide.scaleX).toBeCloseTo(1.5, 5);
    expect(wide.transform).toBe('scaleX(1.50000)');
  });

  it('compensates accurately when browser enforces a minimum font size', () => {
    // Suppose zoomed out so target fontSizePx = 5px, but browser enforces minFontSizePx = 10px.
    const fakeMeasure = (_str: string, size: number) => size * 12; // 120px at 10px CSS font
    const targetWidthPx = 54;
    const layout = computePdfSpanLayout({
      str: 'Zoomed out text',
      targetWidthPx,
      fontSizePx: 5,
      fontFamily: 'sans-serif',
      minFontSizePx: 10,
      measureTextWidth: fakeMeasure,
    });

    expect(layout.cssFontSizePx).toBe(10);
    expect(layout.uniformScale).toBeCloseTo(0.5, 5);
    // Natural rendered width after uniformScale(0.5) is 120 * 0.5 = 60px -> scaleX = 54 / 60 = 0.9
    expect(layout.scaleX).toBeCloseTo(0.9, 5);
    const renderedWidth = fakeMeasure('Zoomed out text', layout.cssFontSizePx) * layout.uniformScale * layout.scaleX;
    expect(renderedWidth).toBeCloseTo(targetWidthPx, 4);
    expect(layout.transform).toBe('scaleX(0.90000) scale(0.50000)');
  });

  it('applies rotation before scaleX for rotated text spans and clamps extreme ratios', () => {
    const rotated = computePdfSpanLayout({
      str: 'Margin Label',
      targetWidthPx: 100,
      fontSizePx: 12,
      fontFamily: 'sans-serif',
      angleRad: Math.PI / 2,
      measureTextWidth: () => 80,
    });
    expect(rotated.angleDeg).toBeCloseTo(90, 3);
    expect(rotated.scaleX).toBeCloseTo(1.25, 5);
    expect(rotated.transform).toBe('rotate(90.000deg) scaleX(1.25000)');

    const degenerate = computePdfSpanLayout({
      str: 'Tiny',
      targetWidthPx: 5000,
      fontSizePx: 12,
      fontFamily: 'sans-serif',
      measureTextWidth: () => 10,
    });
    expect(degenerate.scaleX).toBe(5.0);
  });

  it('classifies word gaps, kerning splits, line breaks, and column jumps accurately', () => {
    const baseH = 0.015;

    // Kerned / ligature pieces of one word ("con" + "fi") -> contiguous ('none')
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.04, height: baseH },
        currRect: { x: 0.1405, y: 0.2, width: 0.02, height: baseH },
        prevEndedWithSpace: false,
        currStartsWithSpace: false,
        prevHadEOL: false,
      })
    ).toBe('none');

    // Visually separated words on same line ("The" + "quick") -> 'space'
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.04, height: baseH },
        currRect: { x: 0.15, y: 0.2, width: 0.06, height: baseH },
        prevEndedWithSpace: false,
        currStartsWithSpace: false,
        prevHadEOL: false,
      })
    ).toBe('space');

    // Explicit space already present -> 'none'
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.045, height: baseH },
        currRect: { x: 0.15, y: 0.2, width: 0.06, height: baseH },
        prevEndedWithSpace: true,
        currStartsWithSpace: false,
        prevHadEOL: false,
      })
    ).toBe('none');

    // Different line -> 'break'
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.6, height: baseH },
        currRect: { x: 0.1, y: 0.225, width: 0.4, height: baseH },
        prevEndedWithSpace: false,
        currStartsWithSpace: false,
        prevHadEOL: false,
      })
    ).toBe('break');

    // Explicit EOL -> 'break'
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.4, height: baseH },
        currRect: { x: 0.51, y: 0.2, width: 0.2, height: baseH },
        prevEndedWithSpace: false,
        currStartsWithSpace: false,
        prevHadEOL: true,
      })
    ).toBe('break');

    // Large column gutter jump on same Y -> 'break'
    expect(
      classifyPdfSpanSeparator({
        prevRect: { x: 0.1, y: 0.2, width: 0.3, height: baseH },
        currRect: { x: 0.55, y: 0.2, width: 0.3, height: baseH },
        prevEndedWithSpace: false,
        currStartsWithSpace: false,
        prevHadEOL: false,
      })
    ).toBe('break');
  });

  it('extracts per-span font families, baselines, advance widths, and reading-order separators from a real PDF', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const times = await doc.embedFont(StandardFonts.TimesRoman);
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    const cour = await doc.embedFont(StandardFonts.Courier);

    page.drawText('Serif headline text', { x: 72, y: 700, size: 14, font: times });
    page.drawText('Separate', { x: 72, y: 660, size: 12, font: helv });
    page.drawText('words', { x: 132, y: 660, size: 12, font: helv });
    page.drawText('monospace code sample', { x: 72, y: 620, size: 12, font: cour });

    const bytes = await doc.save();
    const loadingTask = pdfjs.getDocument({ data: bytes });
    const proxy = await loadingTask.promise;
    try {
      const pdfPage = await proxy.getPage(1);
      const viewport = pdfPage.getViewport({ scale: 1 });
      const textContent = await pdfPage.getTextContent();
      const built = buildPDFPageTextSpans({
        items: textContent.items,
        styles: textContent.styles,
        viewportTransform: viewport.transform,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        transformMultiply: (m1, m2) => pdfjs.Util.transform(m1, m2),
      });

      expect(viewport.width).toBeCloseTo(612, 1);
      expect(viewport.height).toBeCloseTo(792, 1);

      const serifSpan = built.spans.find((s) => s.str.includes('Serif'));
      const sepSpan = built.spans.find((s) => s.str === 'Separate');
      const wordsSpan = built.spans.find((s) => s.str === 'words');
      const monoSpan = built.spans.find((s) => s.str.includes('monospace'));

      expect(serifSpan).toBeDefined();
      expect(serifSpan?.fontFamily).toBe('serif');
      expect(serifSpan?.fontHeight).toBeCloseTo(14, 1);
      expect(serifSpan?.baselineX).toBeCloseTo(72, 1);
      expect(serifSpan?.baselineY).toBeCloseTo(92, 1); // 792 - 700
      expect(serifSpan?.advanceWidth).toBeGreaterThan(80);

      expect(sepSpan).toBeDefined();
      expect(sepSpan?.fontFamily).toBe('sans-serif');
      expect(sepSpan?.precededBy).toBe('break');

      expect(wordsSpan).toBeDefined();
      // pdf.js emits an explicit calibrated space span between Separate and words, so no duplicate synthetic gap is inserted
      const wordsIdx = built.spans.indexOf(wordsSpan!);
      const spaceSpan = built.spans[wordsIdx - 1];
      expect(spaceSpan?.str).toBe(' ');
      expect(spaceSpan?.advanceWidth).toBeGreaterThan(8);
      expect(wordsSpan?.precededBy).toBe('none');

      expect(monoSpan).toBeDefined();
      expect(monoSpan?.fontFamily).toBe('monospace');
      expect(monoSpan?.precededBy).toBe('break');

      expect(built.fullText).toContain('Separate words');

      // When a PDF emits adjacent non-space spans with a visual gap (no explicit space item),
      // buildPDFPageTextSpans inserts a synthetic `'space'` boundary so double-click stops at each word.
      const synthetic = buildPDFPageTextSpans({
        items: [
          { str: 'Alpha', width: 32, height: 12, transform: [12, 0, 0, 12, 72, 700], fontName: 'f1', hasEOL: false, dir: 'ltr' },
          { str: 'Beta', width: 26, height: 12, transform: [12, 0, 0, 12, 110, 700], fontName: 'f1', hasEOL: false, dir: 'ltr' },
          { str: 'Gamma', width: 42, height: 12, transform: [12, 0, 0, 12, 72, 680], fontName: 'f1', hasEOL: false, dir: 'ltr' },
        ],
        styles: { f1: { fontFamily: 'serif', ascent: 0.72, descent: -0.22, vertical: false } },
        viewportTransform: [1, 0, 0, -1, 0, 792],
        viewportWidth: 612,
        viewportHeight: 792,
        transformMultiply: (m1, m2) => pdfjs.Util.transform(m1, m2),
      });
      expect(synthetic.spans[0].precededBy).toBe('none');
      expect(synthetic.spans[1].precededBy).toBe('space');
      expect(synthetic.spans[2].precededBy).toBe('break');
      expect(synthetic.fullText).toBe('Alpha Beta Gamma');
    } finally {
      await proxy.cleanup();
      await loadingTask.destroy();
    }
  });
});
