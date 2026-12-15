import type {
  PDFNormalizedRect,
  PDFPageAppearance,
  PDFSearchMatch,
  PDFTextMarkup,
  Rect,
} from '../types/model';
import { colorToCss } from '../types/model';
import {
  acquireSharedPDFDocument,
  computePDFKeyFromBase64,
  loadPdfJs,
  type SharedPDFDocumentHandle,
} from './pdfRenderer';
import {
  classifyPdfSpanSeparator,
  normalizePdfFontFamily,
  type PDFSpanSeparatorKind,
} from '../utils/pdfTextLayout';

type PDFDocumentProxy = import('pdfjs-dist/types/src/display/api').PDFDocumentProxy;
type TextItem = import('pdfjs-dist/types/src/display/api').TextItem;

const MAX_TEXT_PAGE_RECORDS = 48;
const SEARCH_BATCH_SIZE = 6;

export interface PDFTextSpan {
  str: string;
  rect: PDFNormalizedRect;
  /** Baseline origin X in unscaled viewport points (scale = 1). */
  baselineX?: number;
  /** Baseline origin Y in unscaled viewport points (scale = 1). */
  baselineY?: number;
  /** Font em-height in unscaled viewport points (scale = 1). */
  fontHeight?: number;
  /** Advance width along the text baseline in unscaled viewport points (scale = 1). */
  advanceWidth?: number;
  /** Baseline rotation angle in radians (0 for upright horizontal left-to-right text). */
  angle?: number;
  /** Generic CSS font family from PDF.js (`serif`, `sans-serif`, `monospace`, etc.). */
  fontFamily?: string;
  /** Font ascent ratio fallback from PDF.js font metrics. */
  ascentRatio?: number;
  /** Writing direction from PDF.js (`ltr` | `rtl` | `ttb`). */
  dir?: 'ltr' | 'rtl' | 'ttb';
  /** Reading-order boundary before this span relative to the preceding span. */
  precededBy?: PDFSpanSeparatorKind;
}

export interface PDFLinkAnnotation {
  id: string;
  pageIndex: number;
  rect: PDFNormalizedRect;
  url?: string;
  destinationPageIndex?: number;
}

export interface PDFPageTextData {
  pageIndex: number;
  spans: PDFTextSpan[];
  links: PDFLinkAnnotation[];
  fullText: string;
  /** Unscaled PDF viewport width (scale = 1) matching span baseline/font metrics. */
  viewportWidth?: number;
  /** Unscaled PDF viewport height (scale = 1) matching span baseline/font metrics. */
  viewportHeight?: number;
}

export interface SpanOffsetRange {
  start: number;
  end: number;
  span: PDFTextSpan;
}

export interface BuiltPDFPageText {
  spans: PDFTextSpan[];
  spanOffsets: SpanOffsetRange[];
  fullText: string;
}

/**
 * Pure extraction of normalized `PDFTextSpan`s (with exact PDF baseline, font height,
 * advance width, generic font family, rotation, and reading-order separators) plus
 * character-mapped `fullText` from a `pdfjs-dist` `TextContent` and `PageViewport`.
 */
export function buildPDFPageTextSpans(params: {
  items: readonly unknown[];
  styles?: Record<
    string,
    { fontFamily?: string; ascent?: number; descent?: number; vertical?: boolean } | undefined
  >;
  viewportTransform: readonly number[];
  viewportWidth: number;
  viewportHeight: number;
  transformMultiply: (m1: number[], m2: number[]) => number[];
}): BuiltPDFPageText {
  const { items, styles, viewportTransform, transformMultiply } = params;
  const vpTransform = Array.from(viewportTransform);
  const vpW = Math.max(params.viewportWidth, 1);
  const vpH = Math.max(params.viewportHeight, 1);

  const spans: PDFTextSpan[] = [];
  const spanOffsets: SpanOffsetRange[] = [];
  const fullTextParts: string[] = [];
  let cursor = 0;
  let prevSpan: PDFTextSpan | null = null;
  let prevHadEOL = false;
  let prevEndedWithSpace = true;

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || !('str' in rawItem)) continue;
    const item = rawItem as TextItem;
    const str = item.str;
    if (!str) {
      if (item.hasEOL) prevHadEOL = true;
      continue;
    }

    const rawTx =
      Array.isArray(item.transform) && item.transform.length >= 6
        ? item.transform
        : [1, 0, 0, 1, 0, 0];
    const tx = transformMultiply(vpTransform, rawTx);
    const style = styles?.[item.fontName];

    let angle = Math.atan2(tx[1], tx[0]);
    if (style?.vertical) {
      angle += Math.PI / 2;
    }

    const fontHeight =
      Math.hypot(tx[2], tx[3]) ||
      Math.hypot(tx[0], tx[1]) ||
      Math.abs(item.height) ||
      10;
    const ascentRatio =
      typeof style?.ascent === 'number' && style.ascent > 0 && style.ascent <= 1.25
        ? style.ascent
        : 0.82;
    const fontAscent = fontHeight * ascentRatio;
    const fontDescent =
      typeof style?.descent === 'number' && style.descent < 0 && style.descent >= -0.6
        ? fontHeight * Math.max(0.14, Math.min(0.45, -style.descent))
        : Math.max(fontHeight - fontAscent, fontHeight * 0.16);
    const totalH = fontAscent + fontDescent;

    const rawAdvance = Math.abs(style?.vertical ? item.height : item.width);
    const advanceWidth = rawAdvance > 0 ? rawAdvance : fontHeight * 0.48 * str.length;
    const fontFamily = normalizePdfFontFamily(style?.fontFamily);
    const dir =
      item.dir === 'rtl' || item.dir === 'ttb' || item.dir === 'ltr' ? item.dir : undefined;

    let minX: number;
    let maxX: number;
    let minY: number;
    let maxY: number;

    if (Math.abs(angle) < 1e-4) {
      minX = tx[4];
      maxX = tx[4] + advanceWidth;
      minY = tx[5] - fontAscent;
      maxY = tx[5] + fontDescent;
    } else {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      // Unit vector along baseline: (cos, sin); upward normal in y-down space: (sin, -cos)
      const xTL = tx[4] + fontAscent * sin;
      const yTL = tx[5] - fontAscent * cos;
      const xBL = tx[4] - fontDescent * sin;
      const yBL = tx[5] + fontDescent * cos;
      const xTR = xTL + advanceWidth * cos;
      const yTR = yTL + advanceWidth * sin;
      const xBR = xBL + advanceWidth * cos;
      const yBR = yBL + advanceWidth * sin;

      minX = Math.min(xTL, xBL, xTR, xBR);
      maxX = Math.max(xTL, xBL, xTR, xBR);
      minY = Math.min(yTL, yBL, yTR, yBR);
      maxY = Math.max(yTL, yBL, yTR, yBR);
    }

    // Fallback minimum height so thin diacritics/punctuation still get selectable boxes
    if (maxY - minY < 1) {
      maxY = minY + Math.max(totalH, 6);
    }

    const nx0 = clamp01(minX / vpW);
    const nx1 = clamp01(maxX / vpW);
    const ny0 = clamp01(minY / vpH);
    const ny1 = clamp01(maxY / vpH);

    const rect: PDFNormalizedRect = {
      x: nx0,
      y: ny0,
      width: Math.max(0.0002, nx1 - nx0),
      height: Math.max(0.0002, ny1 - ny0),
    };

    // Classify reading-order boundary between previous span and current span
    const startsWithSpace = /^\s/.test(str);
    let precededBy: PDFSpanSeparatorKind = 'none';
    if (prevSpan) {
      precededBy = classifyPdfSpanSeparator({
        prevRect: prevSpan.rect,
        currRect: rect,
        prevEndedWithSpace,
        currStartsWithSpace: startsWithSpace,
        prevHadEOL,
        prevAngle: prevSpan.angle ?? 0,
        currAngle: angle,
      });
      if (!prevEndedWithSpace && !startsWithSpace && precededBy !== 'none') {
        fullTextParts.push(' ');
        cursor += 1;
      }
    }

    const span: PDFTextSpan = {
      str,
      rect,
      baselineX: tx[4],
      baselineY: tx[5],
      fontHeight,
      advanceWidth,
      angle,
      fontFamily,
      ascentRatio,
      ...(dir ? { dir } : {}),
      precededBy,
    };
    spans.push(span);

    const start = cursor;
    fullTextParts.push(str);
    cursor += str.length;
    spanOffsets.push({ start, end: cursor, span });

    prevSpan = span;
    prevHadEOL = Boolean(item.hasEOL);
    prevEndedWithSpace = /\s$/.test(str);
  }

  return {
    spans,
    spanOffsets,
    fullText: fullTextParts.join(''),
  };
}

interface InternalPageRecord {
  data: PDFPageTextData;
  spanOffsets: SpanOffsetRange[];
  linksLoaded: boolean;
}

interface RawLinkAnnotation {
  id?: string | number;
  subtype?: string;
  rect?: number[];
  url?: string;
  unsafeUrl?: string;
  dest?: string | unknown[] | null;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sanitizeLinkUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

function mergeNormalizedLineRects(rects: PDFNormalizedRect[]): PDFNormalizedRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => {
    const minH = Math.min(a.height, b.height);
    if (Math.abs(a.y - b.y) > Math.max(minH * 0.45, 0.002)) {
      return a.y - b.y;
    }
    return a.x - b.x;
  });

  const merged: PDFNormalizedRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const minH = Math.min(prev.height, r.height);
      const prevMidY = prev.y + prev.height * 0.5;
      const currMidY = r.y + r.height * 0.5;
      const sameLine = Math.abs(prevMidY - currMidY) <= Math.max(minH * 0.45, 0.0025);
      const gap = r.x - (prev.x + prev.width);
      const closeHorizontally = gap <= Math.max(minH * 0.75, 0.008) && gap >= -Math.min(prev.width, r.width) - 0.01;
      if (sameLine && closeHorizontally) {
        const x0 = Math.min(prev.x, r.x);
        const y0 = Math.min(prev.y, r.y);
        const x1 = Math.max(prev.x + prev.width, r.x + r.width);
        const y1 = Math.max(prev.y + prev.height, r.y + r.height);
        merged[merged.length - 1] = {
          x: x0,
          y: y0,
          width: x1 - x0,
          height: y1 - y0,
        };
        continue;
      }
    }
    merged.push(r);
  }
  return merged;
}

/**
 * Lazily extracts and caches per-page text spans, clickable link annotations,
 * and full-text search index from a PDF document via `pdfjs-dist`.
 */
export class PDFTextIndex {
  private readonly sharedDoc: SharedPDFDocumentHandle;
  private disposed = false;

  // LRU-bounded cache of full page records (heavy spans + links); oldest first.
  private readonly pageRecords = new Map<number, InternalPageRecord>();
  // Compact full-text strings retained across all scanned pages for fast repeat searches.
  private readonly fullTextCache = new Map<number, string>();
  private readonly inFlightTextOnly = new Map<number, Promise<InternalPageRecord>>();
  private readonly inFlightPages = new Map<number, Promise<InternalPageRecord>>();
  private searchGeneration = 0;

  constructor(pdfDataBase64: string) {
    this.sharedDoc = acquireSharedPDFDocument(pdfDataBase64);
  }

  private async ensureDocument(): Promise<PDFDocumentProxy | null> {
    if (this.disposed) return null;
    return this.sharedDoc.getDocument();
  }

  private putPageRecord(pageIndex: number, record: InternalPageRecord): void {
    if (this.disposed) return;
    if (this.pageRecords.has(pageIndex)) {
      this.pageRecords.delete(pageIndex);
    }
    this.pageRecords.set(pageIndex, record);
    this.fullTextCache.set(pageIndex, record.data.fullText);
    while (this.pageRecords.size > MAX_TEXT_PAGE_RECORDS) {
      const oldest = this.pageRecords.keys().next().value;
      if (oldest === undefined) break;
      this.pageRecords.delete(oldest);
    }
  }

  private async resolveDestinationPageIndex(
    doc: PDFDocumentProxy,
    dest: string | unknown[] | null | undefined
  ): Promise<number | undefined> {
    if (!dest) return undefined;
    let resolved: unknown[] | null = null;
    if (typeof dest === 'string') {
      try {
        resolved = (await doc.getDestination(dest)) as unknown[] | null;
      } catch {
        resolved = null;
      }
    } else if (Array.isArray(dest)) {
      resolved = dest;
    }
    if (!resolved || resolved.length === 0) return undefined;

    const ref = resolved[0];
    if (typeof ref === 'number' && Number.isInteger(ref)) {
      return ref >= 0 && ref < doc.numPages ? ref : undefined;
    }
    if (ref && typeof ref === 'object') {
      try {
        const idx = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
        return Number.isInteger(idx) && idx >= 0 && idx < doc.numPages ? idx : undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * Extracts ONLY text spans & character offsets for `pageIndex` (skipping `getAnnotations`
   * and link destination resolution) so full-document search stays fast.
   */
  private async loadPageTextOnly(pageIndex: number): Promise<InternalPageRecord> {
    const empty: InternalPageRecord = {
      data: { pageIndex, spans: [], links: [], fullText: '' },
      spanOffsets: [],
      linksLoaded: false,
    };
    if (this.disposed || pageIndex < 0) return empty;

    const cached = this.pageRecords.get(pageIndex);
    if (cached) {
      this.pageRecords.delete(pageIndex);
      this.pageRecords.set(pageIndex, cached);
      return cached;
    }

    const existingFull = this.inFlightPages.get(pageIndex);
    if (existingFull) return existingFull;

    const existingText = this.inFlightTextOnly.get(pageIndex);
    if (existingText) return existingText;

    const promise = (async (): Promise<InternalPageRecord> => {
      try {
        const [pdfjs, doc] = await Promise.all([loadPdfJs(), this.ensureDocument()]);
        if (!doc || this.disposed || pageIndex < 0 || pageIndex >= doc.numPages) {
          return empty;
        }

        const page = await doc.getPage(pageIndex + 1);
        if (this.disposed) return empty;

        const viewport = page.getViewport({ scale: 1 });
        const vpW = Math.max(viewport.width, 1);
        const vpH = Math.max(viewport.height, 1);

        const textContent = await page.getTextContent();
        if (this.disposed) return empty;

        const { spans, spanOffsets, fullText } = buildPDFPageTextSpans({
          items: textContent.items,
          styles: textContent.styles,
          viewportTransform: viewport.transform,
          viewportWidth: vpW,
          viewportHeight: vpH,
          transformMultiply: (m1, m2) => pdfjs.Util.transform(m1, m2),
        });

        const record: InternalPageRecord = {
          data: {
            pageIndex,
            spans,
            links: [],
            fullText,
            viewportWidth: vpW,
            viewportHeight: vpH,
          },
          spanOffsets,
          linksLoaded: false,
        };

        if (!this.disposed) {
          // Do not overwrite a record that already finished loading links concurrently.
          const current = this.pageRecords.get(pageIndex);
          if (!current || !current.linksLoaded) {
            this.putPageRecord(pageIndex, record);
          } else {
            this.fullTextCache.set(pageIndex, fullText);
            return current;
          }
        }
        return record;
      } catch {
        return empty;
      } finally {
        this.inFlightTextOnly.delete(pageIndex);
      }
    })();

    this.inFlightTextOnly.set(pageIndex, promise);
    return promise;
  }

  private async loadPageRecord(pageIndex: number): Promise<InternalPageRecord> {
    const empty: InternalPageRecord = {
      data: { pageIndex, spans: [], links: [], fullText: '' },
      spanOffsets: [],
      linksLoaded: true,
    };
    if (this.disposed || pageIndex < 0) return empty;

    const cached = this.pageRecords.get(pageIndex);
    if (cached && cached.linksLoaded) {
      this.pageRecords.delete(pageIndex);
      this.pageRecords.set(pageIndex, cached);
      return cached;
    }

    const existing = this.inFlightPages.get(pageIndex);
    if (existing) return existing;

    const promise = (async (): Promise<InternalPageRecord> => {
      try {
        const [doc, textRecord, rawAnnotations] = await Promise.all([
          this.ensureDocument(),
          cached ? Promise.resolve(cached) : this.loadPageTextOnly(pageIndex),
          this.sharedDoc.getPageAnnotations(pageIndex),
        ]);
        if (!doc || this.disposed || pageIndex < 0 || pageIndex >= doc.numPages) {
          return empty;
        }

        const links: PDFLinkAnnotation[] = [];
        if (rawAnnotations.length > 0) {
          const page = await doc.getPage(pageIndex + 1);
          if (this.disposed) return empty;
          const viewport = page.getViewport({ scale: 1 });
          const vpW = Math.max(viewport.width, 1);
          const vpH = Math.max(viewport.height, 1);

          const pendingLinks: Array<{
            id: string;
            rect: PDFNormalizedRect;
            url?: string;
            dest?: string | unknown[] | null;
          }> = [];

          for (let i = 0; i < rawAnnotations.length; i++) {
            const annot = rawAnnotations[i] as RawLinkAnnotation | null;
            if (!annot || annot.subtype !== 'Link') continue;
            if (!Array.isArray(annot.rect) || annot.rect.length < 4) continue;

            const p1 = viewport.convertToViewportPoint(annot.rect[0], annot.rect[1]);
            const p2 = viewport.convertToViewportPoint(annot.rect[2], annot.rect[3]);
            const lx0 = clamp01(Math.min(p1[0], p2[0]) / vpW);
            const lx1 = clamp01(Math.max(p1[0], p2[0]) / vpW);
            const ly0 = clamp01(Math.min(p1[1], p2[1]) / vpH);
            const ly1 = clamp01(Math.max(p1[1], p2[1]) / vpH);
            const lw = lx1 - lx0;
            const lh = ly1 - ly0;
            if (lw <= 0.0004 || lh <= 0.0004) continue;

            const url = sanitizeLinkUrl(annot.url ?? annot.unsafeUrl);
            pendingLinks.push({
              id: annot.id !== undefined ? `link-${pageIndex}-${String(annot.id)}` : `link-${pageIndex}-${i}`,
              rect: { x: lx0, y: ly0, width: lw, height: lh },
              url,
              dest: url ? undefined : annot.dest,
            });
          }

          if (pendingLinks.length > 0) {
            const resolvedDests = await Promise.all(
              pendingLinks.map((item) =>
                item.url ? Promise.resolve(undefined) : this.resolveDestinationPageIndex(doc, item.dest)
              )
            );
            for (let i = 0; i < pendingLinks.length; i++) {
              const item = pendingLinks[i];
              const destinationPageIndex = resolvedDests[i];
              if (!item.url && destinationPageIndex === undefined) continue;
              links.push({
                id: item.id,
                pageIndex,
                rect: item.rect,
                url: item.url,
                destinationPageIndex,
              });
            }
          }
        }

        const record: InternalPageRecord = {
          data: {
            ...textRecord.data,
            links,
          },
          spanOffsets: textRecord.spanOffsets,
          linksLoaded: true,
        };

        this.putPageRecord(pageIndex, record);
        return record;
      } catch {
        return empty;
      } finally {
        this.inFlightPages.delete(pageIndex);
      }
    })();

    this.inFlightPages.set(pageIndex, promise);
    return promise;
  }

  /**
   * Lazily extracts and caches normalized text spans, link annotations, and full page text.
   */
  async getPageTextData(pageIndex: number): Promise<PDFPageTextData> {
    const record = await this.loadPageRecord(pageIndex);
    return record.data;
  }

  /**
   * Searches all pages case-insensitively and returns ordered matches with
   * sub-span normalized bounding rects and ~80-character surrounding snippets.
   * Uses text-only extraction (skipping annotations), bounded concurrency, and cancels
   * superseded searches cleanly when a newer query arrives.
   */
  async search(query: string, maxResults = 500): Promise<PDFSearchMatch[]> {
    const trimmed = query.trim();
    if (!trimmed || maxResults <= 0 || this.disposed) return [];

    const gen = ++this.searchGeneration;
    const doc = await this.ensureDocument();
    if (!doc || this.disposed || gen !== this.searchGeneration) return [];

    const lowerQuery = query.toLowerCase();
    const queryLen = lowerQuery.length;
    if (queryLen === 0) return [];

    const results: PDFSearchMatch[] = [];
    const totalPages = doc.numPages;

    for (let batchStart = 0; batchStart < totalPages; batchStart += SEARCH_BATCH_SIZE) {
      if (this.disposed || gen !== this.searchGeneration || results.length >= maxResults) break;

      const batchEnd = Math.min(totalPages, batchStart + SEARCH_BATCH_SIZE);
      const batchIndices: number[] = [];
      for (let p = batchStart; p < batchEnd; p++) {
        // Fast skip using retained compact fullText when already scanned and guaranteed no match.
        const cachedFull = this.fullTextCache.get(p);
        if (cachedFull !== undefined && !cachedFull.toLowerCase().includes(lowerQuery)) {
          continue;
        }
        batchIndices.push(p);
      }

      if (batchIndices.length === 0) continue;

      const records = await Promise.all(batchIndices.map((p) => this.loadPageTextOnly(p)));
      if (this.disposed || gen !== this.searchGeneration) break;

      for (let bi = 0; bi < records.length; bi++) {
        if (results.length >= maxResults) break;
        const pageIndex = batchIndices[bi];
        const record = records[bi];
        const { fullText } = record.data;
        if (!fullText) continue;

        const lowerText = fullText.toLowerCase();
        let searchFrom = 0;

        while (results.length < maxResults) {
          const hitIdx = lowerText.indexOf(lowerQuery, searchFrom);
          if (hitIdx === -1) break;

          const hitEnd = hitIdx + queryLen;
          searchFrom = hitIdx + Math.max(1, queryLen);

          const rects = this.rectsForRange(record.spanOffsets, hitIdx, hitEnd);
          if (rects.length === 0) continue;

          const snippetStart = Math.max(0, hitIdx - 32);
          const snippetEnd = Math.min(fullText.length, hitEnd + 48);
          const rawSnippet = collapseWhitespace(fullText.slice(snippetStart, snippetEnd));
          if (!rawSnippet) continue;

          const prefix = snippetStart > 0 ? '…' : '';
          const suffix = snippetEnd < fullText.length ? '…' : '';

          results.push({
            id: `search-${pageIndex}-${results.length}`,
            pageIndex,
            snippet: `${prefix}${rawSnippet}${suffix}`,
            rects,
          });
        }
      }
    }

    return results;
  }

  private rectsForRange(
    spanOffsets: SpanOffsetRange[],
    rangeStart: number,
    rangeEnd: number
  ): PDFNormalizedRect[] {
    const subRects: PDFNormalizedRect[] = [];

    for (const entry of spanOffsets) {
      if (entry.end <= rangeStart) continue;
      if (entry.start >= rangeEnd) break;

      const spanLen = Math.max(1, entry.end - entry.start);
      const localStart = Math.max(0, rangeStart - entry.start);
      const localEnd = Math.min(spanLen, rangeEnd - entry.start);
      const f0 = localStart / spanLen;
      const f1 = localEnd / spanLen;

      const r = entry.span.rect;
      const subWidth = r.width * (f1 - f0);
      if (subWidth <= 0.0001 || r.height <= 0.0001) continue;

      subRects.push({
        x: r.x + r.width * f0,
        y: r.y,
        width: subWidth,
        height: r.height,
      });
    }

    return mergeNormalizedLineRects(subRects);
  }

  dispose(): void {
    this.disposed = true;
    this.searchGeneration += 1;
    this.pageRecords.clear();
    this.fullTextCache.clear();
    this.inFlightTextOnly.clear();
    this.inFlightPages.clear();
    this.sharedDoc.release();
  }
}

// Ref-counted shared index keyed by compact PDF content hash
const sharedTextIndices = new Map<string, { index: PDFTextIndex; refs: number }>();

export function acquireSharedPDFTextIndex(pdfDataBase64: string): PDFTextIndex {
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const existing = sharedTextIndices.get(key);
  if (existing) {
    existing.refs += 1;
    return existing.index;
  }
  const index = new PDFTextIndex(pdfDataBase64);
  sharedTextIndices.set(key, { index, refs: 1 });
  return index;
}

export function releaseSharedPDFTextIndex(pdfDataBase64: string): void {
  const key = computePDFKeyFromBase64(pdfDataBase64);
  const existing = sharedTextIndices.get(key);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.index.dispose();
    sharedTextIndices.delete(key);
  }
}

// MARK: - Canvas 2D Rendering Helpers

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width * 0.5, height * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function normalizedToPageRect(norm: PDFNormalizedRect, pageRect: Rect): Rect {
  return {
    x: pageRect.x + norm.x * pageRect.width,
    y: pageRect.y + norm.y * pageRect.height,
    width: norm.width * pageRect.width,
    height: norm.height * pageRect.height,
  };
}

/**
 * Renders persisted text-snapped markups (highlights, underlines, strikethroughs)
 * on top of a PDF page in Canvas 2D top-left y-down canvas coordinates.
 */
export function drawPDFTextMarkups(
  ctx: CanvasRenderingContext2D,
  markups: PDFTextMarkup[],
  pageIndex: number,
  pageRect: Rect,
  appearance: PDFPageAppearance
): void {
  if (!markups.length || pageRect.width <= 0 || pageRect.height <= 0) return;
  const pageMarkups = markups.filter((m) => m.pageIndex === pageIndex && m.rects.length > 0);
  if (pageMarkups.length === 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(pageRect.x, pageRect.y, pageRect.width, pageRect.height);
  ctx.clip();

  for (const markup of pageMarkups) {
    if (markup.kind === 'highlight') {
      ctx.save();
      ctx.globalCompositeOperation = appearance === 'smartInvert' ? 'screen' : 'multiply';
      ctx.fillStyle = colorToCss(markup.color, appearance === 'smartInvert' ? 0.34 : 0.42);
      for (const norm of markup.rects) {
        const r = normalizedToPageRect(norm, pageRect);
        const rx = r.x - 1;
        const ry = r.y - 0.5;
        const rw = r.width + 2;
        const rh = r.height + 1;
        if (rw <= 0.5 || rh <= 0.5) continue;
        drawRoundedRectPath(ctx, rx, ry, rw, rh, Math.min(2.5, rh * 0.22));
        ctx.fill();
      }
      ctx.restore();
    } else if (markup.kind === 'underline') {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = colorToCss(markup.color, 0.92);
      ctx.lineCap = 'round';
      for (const norm of markup.rects) {
        const r = normalizedToPageRect(norm, pageRect);
        if (r.width <= 0.5) continue;
        ctx.lineWidth = Math.max(1.5, Math.min(2.4, r.height * 0.12));
        const y = r.y + r.height - Math.max(1.0, r.height * 0.06);
        ctx.beginPath();
        ctx.moveTo(r.x, y);
        ctx.lineTo(r.x + r.width, y);
        ctx.stroke();
      }
      ctx.restore();
    } else if (markup.kind === 'strikethrough') {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = colorToCss(markup.color, 0.90);
      ctx.lineCap = 'round';
      for (const norm of markup.rects) {
        const r = normalizedToPageRect(norm, pageRect);
        if (r.width <= 0.5) continue;
        ctx.lineWidth = Math.max(1.5, Math.min(2.2, r.height * 0.11));
        const y = r.y + r.height * 0.5;
        ctx.beginPath();
        ctx.moveTo(r.x, y);
        ctx.lineTo(r.x + r.width, y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Renders full-text search highlights on `pageIndex`:
 * warm amber/yellow for all matches, bright orange + crisp border for `activeMatchId`.
 */
export function drawPDFSearchHighlights(
  ctx: CanvasRenderingContext2D,
  matches: PDFSearchMatch[],
  activeMatchId: string | null,
  pageIndex: number,
  pageRect: Rect
): void {
  if (!matches.length || pageRect.width <= 0 || pageRect.height <= 0) return;
  const pageMatches = matches.filter((m) => m.pageIndex === pageIndex && m.rects.length > 0);
  if (pageMatches.length === 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(pageRect.x, pageRect.y, pageRect.width, pageRect.height);
  ctx.clip();

  // Inactive matches first
  ctx.fillStyle = 'rgba(255, 214, 10, 0.42)';
  for (const match of pageMatches) {
    if (match.id === activeMatchId) continue;
    for (const norm of match.rects) {
      const r = normalizedToPageRect(norm, pageRect);
      const rx = r.x - 1;
      const ry = r.y - 0.75;
      const rw = r.width + 2;
      const rh = r.height + 1.5;
      if (rw <= 0.5 || rh <= 0.5) continue;
      drawRoundedRectPath(ctx, rx, ry, rw, rh, Math.min(2.5, rh * 0.22));
      ctx.fill();
    }
  }

  // Active match on top with crisp orange border
  if (activeMatchId) {
    for (const match of pageMatches) {
      if (match.id !== activeMatchId) continue;
      for (const norm of match.rects) {
        const r = normalizedToPageRect(norm, pageRect);
        const rx = r.x - 1.75;
        const ry = r.y - 1.25;
        const rw = r.width + 3.5;
        const rh = r.height + 2.5;
        if (rw <= 0.5 || rh <= 0.5) continue;
        drawRoundedRectPath(ctx, rx, ry, rw, rh, Math.min(3.0, rh * 0.24));
        ctx.fillStyle = 'rgba(255, 149, 0, 0.56)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(242, 107, 0, 0.96)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}
