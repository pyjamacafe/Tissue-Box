import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pdfPageRect } from '../engine/pdfLayout';
import type { PDFLinkAnnotation, PDFPageTextData, PDFTextIndex } from '../engine/pdfTextEngine';
import type {
  CodableColor,
  PDFCanvasDocument,
  PDFNormalizedRect,
  PDFTextMarkupKind,
} from '../types/model';
import { colorToCss } from '../types/model';
import { Icon } from './Icons';
import {
  DictionaryLookupPopover,
  triggerDictionaryLookup,
  type LookupAnchorRect,
} from './DictionaryLookupPopover';
import { extractLookupTerm } from '../utils/dictionaryLookup';
import {
  computePdfSpanLayout,
  detectBrowserMinFontSize,
  measureBrowserFontAscentRatio,
  normalizePdfFontFamily,
} from '../utils/pdfTextLayout';

export interface PDFTextLayerProps {
  pdfDocument: PDFCanvasDocument;
  textIndex: PDFTextIndex | null;
  visiblePages: number[];
  viewport: { offsetX: number; offsetY: number; scale: number };
  /** When true, native transparent text spans are selectable and trigger the markup bar. */
  enableTextSelection: boolean;
  /** When true (default), internal/external PDF hyperlinks are clickable. */
  enableLinks?: boolean;
  onJumpToPage: (pageIndex: number) => void;
  onCreateMarkup: (
    pageIndex: number,
    kind: PDFTextMarkupKind,
    rects: PDFNormalizedRect[],
    color: CodableColor,
    quotedText: string
  ) => void;
}

interface HighlightSwatch {
  id: string;
  name: string;
  color: CodableColor;
}

const HIGHLIGHT_SWATCHES: readonly HighlightSwatch[] = [
  { id: 'yellow', name: 'Yellow', color: { r: 1.0, g: 0.88, b: 0.20, a: 1.0 } },
  { id: 'green', name: 'Green', color: { r: 0.35, g: 0.85, b: 0.45, a: 1.0 } },
  { id: 'blue', name: 'Blue', color: { r: 0.30, g: 0.68, b: 1.0, a: 1.0 } },
  { id: 'pink', name: 'Pink', color: { r: 1.0, g: 0.48, b: 0.68, a: 1.0 } },
  { id: 'purple', name: 'Purple', color: { r: 0.72, g: 0.48, b: 1.0, a: 1.0 } },
];

const UNDERLINE_COLOR: CodableColor = { r: 0.0, g: 0.48, b: 1.0, a: 1.0 };
const STRIKETHROUGH_COLOR: CodableColor = { r: 0.94, g: 0.26, b: 0.24, a: 1.0 };

interface ActiveSelectionState {
  pageIndex: number;
  rects: PDFNormalizedRect[];
  text: string;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function trimTextRangeOffsets(text: string, start: number, end: number): [number, number] {
  let s = Math.max(0, Math.min(start, text.length));
  let e = Math.max(s, Math.min(end, text.length));
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  return [s, e];
}

/**
 * Extracts exact screen `DOMRect`s for the selected characters inside `.pdf-text-span`
 * text nodes belonging to `pageEl`, preventing element border boxes, `<br>` breaks, or
 * trailing whitespace spans from inflating or misaligning PDF markups.
 */
function extractSelectionTextClientRects(range: Range, pageEl: HTMLElement): DOMRect[] {
  const rects: DOMRect[] = [];

  if (
    range.startContainer === range.endContainer &&
    range.startContainer.nodeType === Node.TEXT_NODE &&
    pageEl.contains(range.startContainer)
  ) {
    const textNode = range.startContainer as Text;
    const [s, e] = trimTextRangeOffsets(textNode.data, range.startOffset, range.endOffset);
    if (e > s) {
      const sub = document.createRange();
      sub.setStart(textNode, s);
      sub.setEnd(textNode, e);
      return Array.from(sub.getClientRects());
    }
  }

  const slices: Array<{ node: Text; start: number; end: number }> = [];
  const walker = document.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const parent = textNode.parentElement;
    if (parent && parent.classList.contains('pdf-text-span')) {
      const len = textNode.data.length;
      if (len > 0) {
        try {
          const cmpStart = range.comparePoint(textNode, 0);
          const cmpEnd = range.comparePoint(textNode, len);
          if (cmpEnd >= 0 && cmpStart <= 0) {
            const start = textNode === range.startContainer ? range.startOffset : 0;
            const end = textNode === range.endContainer ? range.endOffset : len;
            if (end > start && textNode.data.slice(start, end).trim().length > 0) {
              slices.push({ node: textNode, start, end });
            }
          }
        } catch {
          // Ignore nodes detached mid-selection
        }
      }
    }
    current = walker.nextNode();
  }

  if (slices.length > 0) {
    const first = slices[0];
    while (first.start < first.end && /\s/.test(first.node.data[first.start])) {
      first.start += 1;
    }
    const last = slices[slices.length - 1];
    while (last.end > last.start && /\s/.test(last.node.data[last.end - 1])) {
      last.end -= 1;
    }
    const sub = document.createRange();
    for (const slice of slices) {
      if (slice.end <= slice.start) continue;
      sub.setStart(slice.node, slice.start);
      sub.setEnd(slice.node, slice.end);
      for (const cr of Array.from(sub.getClientRects())) {
        rects.push(cr);
      }
    }
    if (rects.length > 0) return rects;
  }

  return Array.from(range.getClientRects());
}

function mergeSelectionRects(rects: PDFNormalizedRect[]): PDFNormalizedRect[] {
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
      const sameLine = Math.abs(prevMidY - currMidY) <= Math.max(minH * 0.45, 0.003);
      const gap = r.x - (prev.x + prev.width);
      const closeHorizontally = gap <= Math.max(minH * 0.8, 0.01) && gap >= -Math.min(prev.width, r.width) - 0.02;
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

async function copyTextToClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  } catch {
    // Ignore clipboard failure in restricted contexts
  }
}

interface LinkHitTargetProps {
  link: PDFLinkAnnotation;
  onJumpToPage: (pageIndex: number) => void;
}

const LinkHitTarget: React.FC<LinkHitTargetProps> = React.memo(({ link, onJumpToPage }) => {
  const [hovered, setHovered] = useState(false);

  const sharedStyle: React.CSSProperties = {
    position: 'absolute',
    left: `${link.rect.x * 100}%`,
    top: `${link.rect.y * 100}%`,
    width: `${link.rect.width * 100}%`,
    height: `${link.rect.height * 100}%`,
    pointerEvents: 'auto',
    cursor: 'pointer',
    borderRadius: 3,
    border: 'none',
    padding: 0,
    margin: 0,
    background: hovered ? 'rgba(0, 122, 255, 0.14)' : 'transparent',
    outline: hovered ? '1px solid rgba(0, 122, 255, 0.42)' : 'none',
    transition: 'background-color 0.12s ease',
    zIndex: 2,
    display: 'block',
  };

  if (link.url) {
    return (
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        title={link.url}
        aria-label={`Open link ${link.url}`}
        style={sharedStyle}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }

  if (link.destinationPageIndex !== undefined) {
    const targetPage = link.destinationPageIndex;
    return (
      <button
        type="button"
        title={`Jump to page ${targetPage + 1}`}
        aria-label={`Jump to page ${targetPage + 1}`}
        style={sharedStyle}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onJumpToPage(targetPage);
        }}
      />
    );
  }

  return null;
});

/**
 * Transparent PDF text & link overlay aligned with visible PDF pages.
 * Keeps empty non-text regions `pointer-events: none` so scrolling and panning
 * work effortlessly, while enabling clickable hyperlinks, native browser text
 * selection/copy, and a floating highlight/underline/strikethrough bar.
 */
interface PDFTextPageContentProps {
  data: PDFPageTextData | undefined;
  screenWidth: number;
  screenHeight: number;
  pageWidthPt: number;
  pageHeightPt: number;
  minFontSizePx: number;
  enableTextSelection: boolean;
  enableLinks: boolean;
  onSpanPointerDown: (e: React.PointerEvent<HTMLSpanElement>) => void;
  onJumpToPage: (pageIndex: number) => void;
}

const PDFTextPageContent: React.FC<PDFTextPageContentProps> = React.memo(
  ({
    data,
    screenWidth,
    screenHeight,
    pageWidthPt,
    pageHeightPt,
    minFontSizePx,
    enableTextSelection,
    enableLinks,
    onSpanPointerDown,
    onJumpToPage,
  }) => {
    const vpW = data?.viewportWidth && data.viewportWidth > 0 ? data.viewportWidth : pageWidthPt;
    const vpH = data?.viewportHeight && data.viewportHeight > 0 ? data.viewportHeight : pageHeightPt;
    const pxPerPtX = screenWidth / Math.max(vpW, 1);
    const pxPerPtY = screenHeight / Math.max(vpH, 1);
    const pxPerPt = (pxPerPtX + pxPerPtY) * 0.5;

    return (
      <>
        {/* Native selectable transparent text spans calibrated via PDF font metrics + scaleX */}
        {enableTextSelection &&
          data?.spans.map((span, idx) => {
            const fontFamily = normalizePdfFontFamily(span.fontFamily);
            const angleRad = span.angle ?? 0;
            const isHorizontal = Math.abs(angleRad) < 1e-4;

            let fontSizePx: number;
            let targetWidthPx: number;
            let leftPx: number;
            let topPx: number;

            if (
              span.baselineX !== undefined &&
              span.baselineY !== undefined &&
              span.fontHeight !== undefined
            ) {
              fontSizePx = Math.max(1, span.fontHeight * pxPerPt);
              targetWidthPx =
                (span.advanceWidth ?? span.rect.width * vpW) * (isHorizontal ? pxPerPtX : pxPerPt);
              const ascentRatio = measureBrowserFontAscentRatio(
                fontFamily,
                span.ascentRatio ?? 0.82
              );
              const fontAscentPx = fontSizePx * ascentRatio;
              if (isHorizontal) {
                leftPx = span.baselineX * pxPerPtX;
                topPx = span.baselineY * pxPerPtY - fontAscentPx;
              } else {
                leftPx = span.baselineX * pxPerPtX + fontAscentPx * Math.sin(angleRad);
                topPx = span.baselineY * pxPerPtY - fontAscentPx * Math.cos(angleRad);
              }
            } else {
              fontSizePx = Math.max(4, span.rect.height * screenHeight * 0.86);
              targetWidthPx = span.rect.width * screenWidth;
              leftPx = span.rect.x * screenWidth;
              topPx = span.rect.y * screenHeight;
            }

            const layout = computePdfSpanLayout({
              str: span.str,
              targetWidthPx,
              fontSizePx,
              fontFamily,
              angleRad,
              minFontSizePx,
            });

            const prevSpan = idx > 0 ? data.spans[idx - 1] : null;
            let gapNode: React.ReactNode = null;
            if (prevSpan && span.precededBy === 'break') {
              gapNode = <br role="presentation" className="pdf-text-break" />;
            } else if (prevSpan && span.precededBy === 'space') {
              const gapLeftPx = (prevSpan.rect.x + prevSpan.rect.width) * screenWidth;
              const gapRightPx = span.rect.x * screenWidth;
              const gapWidthPx = Math.max(1, gapRightPx - gapLeftPx);
              const gapTopPx = Math.min(prevSpan.rect.y, span.rect.y) * screenHeight;
              const gapHeightPx = Math.max(prevSpan.rect.height, span.rect.height) * screenHeight;
              gapNode = (
                <span
                  aria-hidden="true"
                  className="pdf-text-gap"
                  style={{
                    position: 'absolute',
                    left: gapLeftPx,
                    top: gapTopPx,
                    width: gapWidthPx,
                    height: gapHeightPx,
                    fontSize: `${Math.max(4, gapHeightPx * 0.86)}px`,
                    lineHeight: 1,
                    color: 'transparent',
                    WebkitTextFillColor: 'transparent',
                    whiteSpace: 'pre',
                    pointerEvents: 'none',
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                    overflow: 'hidden',
                    padding: 0,
                    margin: 0,
                  }}
                >
                  {' '}
                </span>
              );
            }

            return (
              <React.Fragment key={idx}>
                {gapNode}
                <span
                  className="pdf-text-span"
                  dir={span.dir === 'rtl' ? 'rtl' : undefined}
                  style={{
                    position: 'absolute',
                    left: leftPx,
                    top: topPx,
                    fontSize: `${layout.cssFontSizePx}px`,
                    fontFamily,
                    fontStyle: 'normal',
                    fontWeight: 'normal',
                    lineHeight: 1,
                    letterSpacing: 'normal',
                    wordSpacing: 'normal',
                    color: 'transparent',
                    WebkitTextFillColor: 'transparent',
                    whiteSpace: 'pre',
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                    pointerEvents: 'auto',
                    cursor: 'text',
                    padding: 0,
                    margin: 0,
                    zIndex: 1,
                    transformOrigin: '0% 0%',
                    transform: layout.transform,
                  }}
                  onPointerDown={onSpanPointerDown}
                >
                  {span.str}
                </span>
              </React.Fragment>
            );
          })}

        {/* Clickable internal & external hyperlink hit targets */}
        {enableLinks &&
          data?.links.map((link) => (
            <LinkHitTarget key={link.id} link={link} onJumpToPage={onJumpToPage} />
          ))}
      </>
    );
  }
);

export const PDFTextLayer: React.FC<PDFTextLayerProps> = React.memo(({
  pdfDocument,
  textIndex,
  visiblePages,
  viewport,
  enableTextSelection,
  enableLinks = true,
  onJumpToPage,
  onCreateMarkup,
}) => {
  const onJumpToPageRef = useRef(onJumpToPage);
  onJumpToPageRef.current = onJumpToPage;
  const stableJumpToPage = useCallback((idx: number) => onJumpToPageRef.current(idx), []);
  const handleSpanPointerDown = useCallback((e: React.PointerEvent<HTMLSpanElement>) => {
    // Allow primary mouse/stylus drag to perform native text selection while letting
    // touch scrolling, middle-click/modifier panning, and native right-click pass through.
    if (
      e.pointerType !== 'touch' &&
      e.button === 0 &&
      !e.altKey &&
      !e.metaKey &&
      !e.ctrlKey
    ) {
      e.stopPropagation();
      isPointerSelectingRef.current = true;
      setIsDraggingSelection(true);
      setActiveSelection(null);
      setLookupState(null);
    }
  }, []);
  const rootRef = useRef<HTMLDivElement>(null);
  const pageDivRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const isPointerSelectingRef = useRef(false);
  const requestedPagesRef = useRef<Set<number>>(new Set());

  const [pagesData, setPagesData] = useState<Record<number, PDFPageTextData>>({});
  const [activeSelection, setActiveSelection] = useState<ActiveSelectionState | null>(null);
  const [isDraggingSelection, setIsDraggingSelection] = useState(false);
  const [didCopy, setDidCopy] = useState(false);
  const [lookupState, setLookupState] = useState<{
    term: string;
    anchorRect: LookupAnchorRect;
  } | null>(null);
  const minFontSizePx = useMemo(() => detectBrowserMinFontSize(), []);

  // Reset cached page data when the PDF index instance changes
  useEffect(() => {
    requestedPagesRef.current = new Set();
    setPagesData({});
    setActiveSelection(null);
    setLookupState(null);
    isPointerSelectingRef.current = false;
    setIsDraggingSelection(false);
  }, [textIndex]);

  // Clear selection bar when text selection is toggled off
  useEffect(() => {
    if (!enableTextSelection) {
      setActiveSelection(null);
      setLookupState(null);
      isPointerSelectingRef.current = false;
      setIsDraggingSelection(false);
    }
  }, [enableTextSelection]);

  // Lazily load text & link metadata for currently visible pages
  const visiblePagesKey = visiblePages.join(',');
  useEffect(() => {
    if (!textIndex || (!enableTextSelection && !enableLinks) || visiblePages.length === 0) {
      return;
    }

    let cancelled = false;
    for (const pageIdx of visiblePages) {
      if (requestedPagesRef.current.has(pageIdx)) continue;
      requestedPagesRef.current.add(pageIdx);
      void textIndex.getPageTextData(pageIdx).then((data) => {
        if (cancelled) return;
        setPagesData((prev) => ({ ...prev, [pageIdx]: data }));
      });
    }

    return () => {
      cancelled = true;
    };
  }, [textIndex, visiblePagesKey, enableTextSelection, enableLinks]);

  const clearBrowserSelection = useCallback(() => {
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // ignore
    }
    setActiveSelection(null);
  }, []);

  const syncSelectionFromDOM = useCallback(() => {
    if (!enableTextSelection) {
      setActiveSelection(null);
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setActiveSelection(null);
      return;
    }

    const text = sel.toString().trim();
    if (!text) {
      setActiveSelection(null);
      return;
    }

    const range = sel.getRangeAt(0);
    const anchorNode = range.startContainer;

    // Identify which rendered PDF page container owns this selection
    let matchedPageIndex: number | null = null;
    let matchedPageEl: HTMLDivElement | null = null;

    for (const [pageIdx, el] of pageDivRefs.current.entries()) {
      if (
        el.contains(anchorNode) ||
        el.contains(range.endContainer) ||
        el.contains(range.commonAncestorContainer)
      ) {
        matchedPageIndex = pageIdx;
        matchedPageEl = el;
        break;
      }
    }

    if (matchedPageIndex === null || !matchedPageEl) {
      // Selection belongs to another UI element (e.g., Search Bar input), not PDF text
      setActiveSelection(null);
      return;
    }

    const pageBounds = matchedPageEl.getBoundingClientRect();
    if (pageBounds.width <= 1 || pageBounds.height <= 1) {
      setActiveSelection(null);
      return;
    }

    const clientRects = extractSelectionTextClientRects(range, matchedPageEl);
    const normalized: PDFNormalizedRect[] = [];

    for (const cr of clientRects) {
      if (cr.width < 1 || cr.height < 1) continue;
      const ix0 = Math.max(cr.left, pageBounds.left);
      const iy0 = Math.max(cr.top, pageBounds.top);
      const ix1 = Math.min(cr.right, pageBounds.right);
      const iy1 = Math.min(cr.bottom, pageBounds.bottom);
      if (ix1 - ix0 < 1 || iy1 - iy0 < 1) continue;

      const x0 = clamp01((ix0 - pageBounds.left) / pageBounds.width);
      const y0 = clamp01((iy0 - pageBounds.top) / pageBounds.height);
      const x1 = clamp01((ix1 - pageBounds.left) / pageBounds.width);
      const y1 = clamp01((iy1 - pageBounds.top) / pageBounds.height);
      if (x1 - x0 <= 0.0002 || y1 - y0 <= 0.0002) continue;

      normalized.push({
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
      });
    }

    const merged = mergeSelectionRects(normalized);
    if (merged.length === 0) {
      setActiveSelection(null);
      return;
    }

    setActiveSelection({
      pageIndex: matchedPageIndex,
      rects: merged,
      text,
    });
  }, [enableTextSelection]);

  // Listen to pointerup, pointercancel, blur & selectionchange to update the floating action bar
  useEffect(() => {
    if (!enableTextSelection) return;

    const finishPointerSelect = () => {
      if (isPointerSelectingRef.current) {
        isPointerSelectingRef.current = false;
        setIsDraggingSelection(false);
      }
      requestAnimationFrame(syncSelectionFromDOM);
    };

    const handleSelectionChange = () => {
      if (isPointerSelectingRef.current) return;
      syncSelectionFromDOM();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        clearBrowserSelection();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.shiftKey || e.key.startsWith('Arrow')) {
        syncSelectionFromDOM();
      }
    };

    window.addEventListener('pointerup', finishPointerSelect);
    window.addEventListener('pointercancel', finishPointerSelect);
    window.addEventListener('blur', finishPointerSelect);
    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('pointerup', finishPointerSelect);
      window.removeEventListener('pointercancel', finishPointerSelect);
      window.removeEventListener('blur', finishPointerSelect);
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [enableTextSelection, syncSelectionFromDOM, clearBrowserSelection]);

  // Project active selection popover coordinates dynamically from current viewport
  const popoverPosition = useMemo(() => {
    if (!activeSelection || !enableTextSelection || activeSelection.rects.length === 0) {
      return null;
    }
    const pr = pdfPageRect(pdfDocument, activeSelection.pageIndex);
    if (pr.width <= 0 || pr.height <= 0) return null;

    const pageLeft = viewport.offsetX + pr.x * viewport.scale;
    const pageTop = viewport.offsetY + pr.y * viewport.scale;
    const pageW = pr.width * viewport.scale;
    const pageH = pr.height * viewport.scale;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const r of activeSelection.rects) {
      const x0 = pageLeft + r.x * pageW;
      const y0 = pageTop + r.y * pageH;
      const x1 = x0 + r.width * pageW;
      const y1 = y0 + r.height * pageH;
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

    const rootWidth = rootRef.current?.clientWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1200);
    const halfClamp = Math.min(210, rootWidth * 0.5);
    const centerX = Math.max(halfClamp, Math.min(rootWidth - halfClamp, (minX + maxX) * 0.5));
    // Always prefer placing the options bar directly on top of (above) the selected text;
    // flip below only when the selection is right at the top edge of the viewport.
    const placeBelow = minY < 60;
    const top = placeBelow ? maxY + 10 : Math.max(8, minY - 46);

    return { left: centerX, top };
  }, [activeSelection, enableTextSelection, pdfDocument, viewport]);

  const lookupTerm = useMemo(
    () => (activeSelection ? extractLookupTerm(activeSelection.text) : null),
    [activeSelection]
  );

  const handleApplyMarkup = (kind: PDFTextMarkupKind, color: CodableColor) => {
    if (!activeSelection) return;
    onCreateMarkup(
      activeSelection.pageIndex,
      kind,
      activeSelection.rects,
      color,
      activeSelection.text
    );
    clearBrowserSelection();
  };

  const handleCopy = () => {
    if (!activeSelection) return;
    void copyTextToClipboard(activeSelection.text);
    setDidCopy(true);
    window.setTimeout(() => setDidCopy(false), 1100);
  };

  const handleLookUp = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!lookupTerm) return;
    let rect: DOMRect | null = null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
      if (rangeRect.width > 0 || rangeRect.height > 0) {
        rect = rangeRect;
      }
    }
    if (!rect) {
      rect =
        e.currentTarget.closest('.pdf-selection-popover')?.getBoundingClientRect() ??
        e.currentTarget.getBoundingClientRect();
    }
    const anchorRect: LookupAnchorRect = {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    };
    void triggerDictionaryLookup(lookupTerm, anchorRect, (term, anchor) => {
      setLookupState({ term, anchorRect: anchor });
    });
  };

  if (!enableTextSelection && !enableLinks) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      className={`pdf-text-layer-root${enableTextSelection ? ' selectable' : ''}${
        isDraggingSelection ? ' selecting' : ''
      }`}
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: isDraggingSelection ? 'auto' : 'none',
        cursor: isDraggingSelection ? 'text' : undefined,
        userSelect: enableTextSelection ? 'text' : 'none',
        WebkitUserSelect: enableTextSelection ? 'text' : 'none',
        zIndex: isDraggingSelection ? 12 : 6,
      }}
    >
      {visiblePages.map((pageIdx) => {
        const pr = pdfPageRect(pdfDocument, pageIdx);
        if (pr.width <= 0 || pr.height <= 0) return null;

        const screenLeft = viewport.offsetX + pr.x * viewport.scale;
        const screenTop = viewport.offsetY + pr.y * viewport.scale;
        const screenWidth = pr.width * viewport.scale;
        const screenHeight = pr.height * viewport.scale;
        const data = pagesData[pageIdx];

        return (
          <div
            key={pageIdx}
            ref={(el) => {
              if (el) {
                pageDivRefs.current.set(pageIdx, el);
              } else {
                pageDivRefs.current.delete(pageIdx);
              }
            }}
            className="pdf-text-page-layer"
            data-pdf-page-index={pageIdx}
            onDoubleClick={() => {
              requestAnimationFrame(syncSelectionFromDOM);
            }}
            style={{
              position: 'absolute',
              left: screenLeft,
              top: screenTop,
              width: screenWidth,
              height: screenHeight,
              lineHeight: 1,
              letterSpacing: 'normal',
              wordSpacing: 'normal',
              textAlign: 'initial',
              WebkitTextSizeAdjust: 'none',
              textSizeAdjust: 'none',
              pointerEvents: isDraggingSelection ? 'auto' : 'none',
              cursor: isDraggingSelection ? 'text' : undefined,
              userSelect: enableTextSelection ? 'text' : 'none',
              WebkitUserSelect: enableTextSelection ? 'text' : 'none',
              overflow: 'hidden',
            }}
          >
            <PDFTextPageContent
              data={data}
              screenWidth={screenWidth}
              screenHeight={screenHeight}
              pageWidthPt={pr.width}
              pageHeightPt={pr.height}
              minFontSizePx={minFontSizePx}
              enableTextSelection={enableTextSelection}
              enableLinks={enableLinks}
              onSpanPointerDown={handleSpanPointerDown}
              onJumpToPage={stableJumpToPage}
            />
          </div>
        );
      })}

      {/* Floating Liquid Glass Text Selection Action Bar */}
      {activeSelection && popoverPosition && (
        <div
          role="toolbar"
          aria-label="Text selection actions"
          className="glass-capsule pdf-selection-popover"
          style={{
            position: 'absolute',
            left: popoverPosition.left,
            top: popoverPosition.top,
            transform: 'translateX(-50%)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 10px',
            pointerEvents: 'auto',
            zIndex: 40,
            userSelect: 'none',
            WebkitUserSelect: 'none',
            color: 'var(--text)',
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onWheel={(e) => e.stopPropagation()}
        >
          {/* Copy */}
          <button
            type="button"
            onClick={handleCopy}
            title="Copy selected text"
            aria-label="Copy selected text"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              height: 26,
              padding: '0 9px',
              borderRadius: 9999,
              border: 'none',
              background: 'var(--hover)',
              color: didCopy ? '#34c759' : 'var(--text)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Icon name={didCopy ? 'check' : 'copy'} size={13} />
            <span>{didCopy ? 'Copied' : 'Copy'}</span>
          </button>

          {/* Look Up */}
          {lookupTerm && (
            <button
              type="button"
              onClick={handleLookUp}
              title={`Look Up “${lookupTerm}”`}
              aria-label={`Look Up ${lookupTerm}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                height: 26,
                padding: '0 9px',
                borderRadius: 9999,
                border: 'none',
                background: 'var(--hover)',
                color: 'var(--text)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              <Icon name="book" size={13} />
              <span>Look Up</span>
            </button>
          )}

          <div
            aria-hidden="true"
            style={{ width: 1, height: 18, background: 'var(--surface-border)' }}
          />

          {/* 5 Highlight Color Swatches */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '0 2px' }}>
            {HIGHLIGHT_SWATCHES.map((swatch) => (
              <button
                key={swatch.id}
                type="button"
                onClick={() => handleApplyMarkup('highlight', swatch.color)}
                title={`Highlight ${swatch.name}`}
                aria-label={`Highlight ${swatch.name}`}
                style={{
                  width: 19,
                  height: 19,
                  borderRadius: 9999,
                  border: '1px solid rgba(0, 0, 0, 0.22)',
                  background: colorToCss(swatch.color),
                  cursor: 'pointer',
                  padding: 0,
                  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.16)',
                  transition: 'transform 0.1s ease',
                }}
              />
            ))}
          </div>

          <div
            aria-hidden="true"
            style={{ width: 1, height: 18, background: 'var(--surface-border)' }}
          />

          {/* Underline */}
          <button
            type="button"
            onClick={() => handleApplyMarkup('underline', UNDERLINE_COLOR)}
            title="Underline"
            aria-label="Underline selected text"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 9999,
              border: 'none',
              background: 'var(--hover)',
              color: 'var(--text)',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <Icon name="underline" size={14} />
          </button>

          {/* Strikethrough */}
          <button
            type="button"
            onClick={() => handleApplyMarkup('strikethrough', STRIKETHROUGH_COLOR)}
            title="Strikethrough"
            aria-label="Strikethrough selected text"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 9999,
              border: 'none',
              background: 'var(--hover)',
              color: 'var(--text)',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <Icon name="strikethrough" size={14} />
          </button>

          {/* Dismiss */}
          <button
            type="button"
            onClick={clearBrowserSelection}
            title="Dismiss selection"
            aria-label="Dismiss selection"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 22,
              height: 22,
              borderRadius: 9999,
              border: 'none',
              background: 'var(--hover)',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              padding: 0,
            }}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      )}
      {/* On-demand Dictionary Look Up Card */}
      {lookupState && (
        <DictionaryLookupPopover
          term={lookupState.term}
          anchorRect={lookupState.anchorRect}
          onClose={() => setLookupState(null)}
        />
      )}
    </div>
  );
});
