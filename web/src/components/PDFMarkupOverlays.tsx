import React, { useEffect, useMemo, useRef, useState } from 'react';
import { pdfPageRect, pdfVisiblePageIndices } from '../engine/pdfLayout';
import {
  colorToCss,
  type CodableColor,
  type PDFCanvasDocument,
  type PDFLoupe,
  type PDFNoteStyle,
  type PDFRedaction,
  type PDFStickyNote,
  type Rect,
} from '../types/model';
import { Icon } from './Icons';

export const PDF_STICKY_NOTE_COLORS: readonly CodableColor[] = [
  { r: 1.0, g: 0.85, b: 0.25, a: 1.0 }, // Sunshine Yellow
  { r: 0.55, g: 0.91, b: 0.6, a: 1.0 }, // Soft Mint
  { r: 0.45, g: 0.75, b: 0.99, a: 1.0 }, // Sky Blue
  { r: 1.0, g: 0.66, b: 0.66, a: 1.0 }, // Rose Pink
  { r: 0.82, g: 0.75, b: 1.0, a: 1.0 }, // Lavender
];

function darkenCss(color: CodableColor, factor = 0.65, alpha = 0.95): string {
  const r = Math.round(Math.max(0, Math.min(1, color.r * factor)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, color.g * factor)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, color.b * factor)) * 255);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function colorsNearlyEqual(a: CodableColor, b: CodableColor): boolean {
  return (
    Math.abs(a.r - b.r) < 0.03 &&
    Math.abs(a.g - b.g) < 0.03 &&
    Math.abs(a.b - b.b) < 0.03
  );
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function traceRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (lines.length >= maxLines) break;
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth || !current) {
        current = candidate;
      } else {
        lines.push(current);
        if (lines.length >= maxLines) break;
        current = word;
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    }
  }

  if (lines.length === 0) return [text.slice(0, 24)];
  if (lines.length === maxLines) {
    const joined = lines.join(' ');
    if (joined.length + 2 < text.trim().length) {
      let last = lines[lines.length - 1];
      while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
        last = last.slice(0, -1);
      }
      lines[lines.length - 1] = `${last}…`;
    }
  }
  return lines;
}

// MARK: - Canvas Drawing Helpers (Live Canvas, Slideshow, & Export)

/**
 * Draws pending (`isPreview = true`) or permanently opaque (`isPreview = false`) redaction boxes.
 */
export function drawPDFRedactions(
  ctx: CanvasRenderingContext2D,
  redactions: PDFRedaction[],
  pageIndex: number,
  pageRect: Rect,
  isPreview: boolean
): void {
  if (pageRect.width <= 0 || pageRect.height <= 0 || redactions.length === 0) return;

  for (const item of redactions) {
    if (item.pageIndex !== pageIndex) continue;
    const rx = pageRect.x + item.rect.x * pageRect.width;
    const ry = pageRect.y + item.rect.y * pageRect.height;
    const rw = item.rect.width * pageRect.width;
    const rh = item.rect.height * pageRect.height;
    if (rw <= 0.5 || rh <= 0.5) continue;

    ctx.save();
    if (isPreview) {
      // Translucent charcoal fill
      ctx.fillStyle = 'rgba(10, 10, 13, 0.72)';
      ctx.fillRect(rx, ry, rw, rh);

      // Subtle red diagonal hatch inside box
      ctx.save();
      ctx.beginPath();
      ctx.rect(rx, ry, rw, rh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(255, 76, 70, 0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      const step = 10;
      for (let off = -rh; off < rw + rh; off += step) {
        ctx.moveTo(rx + off, ry);
        ctx.lineTo(rx + off + rh, ry + rh);
      }
      ctx.stroke();
      ctx.restore();

      // Dashed red border
      ctx.strokeStyle = 'rgba(245, 66, 58, 0.94)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(rx + 0.75, ry + 0.75, Math.max(0, rw - 1.5), Math.max(0, rh - 1.5));
      ctx.setLineDash([]);

      // Centered label (defaults to "REDACTED")
      const label = (item.label?.trim() || 'REDACTED').toUpperCase();
      if (rw >= 34 && rh >= 12) {
        const fontSize = clamp(rh * 0.44, 7.5, 11.5);
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx + 3, ry + 1, Math.max(0, rw - 6), Math.max(0, rh - 2));
        ctx.clip();
        ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
        ctx.fillStyle = 'rgba(255, 226, 226, 0.94)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, rx + rw / 2, ry + rh / 2);
        ctx.restore();
      }
    } else {
      // Export / Applied mode: 100% opaque #000000
      ctx.fillStyle = '#000000';
      ctx.fillRect(rx, ry, rw, rh);

      const customLabel = item.label?.trim();
      if (customLabel && rw >= 34 && rh >= 12) {
        const fontSize = clamp(rh * 0.44, 7.5, 11);
        ctx.save();
        ctx.beginPath();
        ctx.rect(rx + 3, ry + 1, Math.max(0, rw - 6), Math.max(0, rh - 2));
        ctx.clip();
        ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(customLabel.toUpperCase(), rx + rw / 2, ry + rh / 2);
        ctx.restore();
      }
    }
    ctx.restore();
  }
}

/**
 * Draws circular magnifier loupes on `pageIndex`, clipping and zooming `tileCanvas` around each loupe center.
 */
export function drawPDFLoupes(
  ctx: CanvasRenderingContext2D,
  loupes: PDFLoupe[],
  pageIndex: number,
  pageRect: Rect,
  tileCanvas: HTMLCanvasElement | null
): void {
  if (pageRect.width <= 0 || pageRect.height <= 0 || loupes.length === 0) return;

  const minDim = Math.min(pageRect.width, pageRect.height);

  for (const loupe of loupes) {
    if (loupe.pageIndex !== pageIndex) continue;
    const cx = pageRect.x + loupe.centerX * pageRect.width;
    const cy = pageRect.y + loupe.centerY * pageRect.height;
    const r = Math.max(14, loupe.radius * minDim);
    const mag = clamp(loupe.magnification, 1.1, 8.0);

    // 1. Drop shadow + paper backing circle
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.30)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 2. Clipped zoomed region centered on (cx, cy)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    if (tileCanvas && tileCanvas.width > 0 && tileCanvas.height > 0) {
      ctx.translate(cx, cy);
      ctx.scale(mag, mag);
      ctx.translate(-cx, -cy);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(tileCanvas, pageRect.x, pageRect.y, pageRect.width, pageRect.height);
    } else {
      ctx.fillStyle = '#f5f7fb';
      ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    ctx.restore();

    // 3. Glass rim: subtle specular inner ring + crisp metallic/accent border
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, r - 1.5), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(60, 132, 242, 0.88)';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r + 1.2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(24, 28, 36, 0.28)';
    ctx.lineWidth = 0.75;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Draws static sticky note pin icons and callout bubbles (for PDF export, thumbnails, and slideshow).
 */
export function drawPDFStickyNotesStatic(
  ctx: CanvasRenderingContext2D,
  notes: PDFStickyNote[],
  pageIndex: number,
  pageRect: Rect
): void {
  if (pageRect.width <= 0 || pageRect.height <= 0 || notes.length === 0) return;

  for (const note of notes) {
    if (note.pageIndex !== pageIndex) continue;
    const ax = pageRect.x + note.x * pageRect.width;
    const ay = pageRect.y + note.y * pageRect.height;

    if (note.style === 'callout') {
      drawStaticCalloutBubble(ctx, note, ax, ay, pageRect);
    } else {
      drawStaticStickyPin(ctx, note, ax, ay, pageRect);
    }
  }
}

function drawStaticStickyPin(
  ctx: CanvasRenderingContext2D,
  note: PDFStickyNote,
  ax: number,
  ay: number,
  pageRect: Rect
): void {
  const size = clamp(Math.min(pageRect.width, pageRect.height) * 0.042, 18, 26);
  const half = size * 0.5;
  const x = ax - half;
  const y = ay - half;
  const c = size * 0.16;
  const fold = size * 0.28;

  const traceBody = () => {
    ctx.beginPath();
    ctx.moveTo(x + c, y);
    ctx.lineTo(x + size - c, y);
    ctx.quadraticCurveTo(x + size, y, x + size, y + c);
    ctx.lineTo(x + size, y + size - fold);
    ctx.lineTo(x + size - fold, y + size);
    ctx.lineTo(x + c, y + size);
    ctx.quadraticCurveTo(x, y + size, x, y + size - c);
    ctx.lineTo(x, y + c);
    ctx.quadraticCurveTo(x, y, x + c, y);
    ctx.closePath();
  };

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
  ctx.shadowBlur = 4.5;
  ctx.shadowOffsetY = 1.8;
  ctx.fillStyle = colorToCss(note.color, 0.98);
  traceBody();
  ctx.fill();
  ctx.restore();

  ctx.save();
  const borderCss = darkenCss(note.color, 0.65, 0.95);
  ctx.strokeStyle = borderCss;
  ctx.lineWidth = 1;
  traceBody();
  ctx.stroke();

  // Folded corner triangle
  ctx.beginPath();
  ctx.moveTo(x + size - fold, y + size);
  ctx.lineTo(x + size - fold, y + size - fold);
  ctx.lineTo(x + size, y + size - fold);
  ctx.closePath();
  ctx.fillStyle = darkenCss(note.color, 0.82, 0.98);
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Mini lines representing text inside note
  const hasText = note.text.trim().length > 0;
  ctx.strokeStyle = hasText ? 'rgba(40, 35, 25, 0.58)' : 'rgba(40, 35, 25, 0.28)';
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  const padX = size * 0.21;
  ctx.beginPath();
  ctx.moveTo(x + padX, y + size * 0.32);
  ctx.lineTo(x + size - padX, y + size * 0.32);
  ctx.moveTo(x + padX, y + size * 0.52);
  ctx.lineTo(x + size - padX * 1.2, y + size * 0.52);
  if (hasText) {
    ctx.moveTo(x + padX, y + size * 0.72);
    ctx.lineTo(x + size - fold - padX * 0.6, y + size * 0.72);
  }
  ctx.stroke();
  ctx.restore();
}

function drawStaticCalloutBubble(
  ctx: CanvasRenderingContext2D,
  note: PDFStickyNote,
  ax: number,
  ay: number,
  pageRect: Rect
): void {
  const trimmed = note.text.trim();
  const displayText = trimmed || 'Callout note';
  const fontSize = 10.5;
  const lineH = fontSize * 1.32;
  const padX = 9;
  const padY = 6;
  const maxBubbleW = clamp(pageRect.width * 0.3, 120, 196);

  ctx.save();
  ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif`;
  const lines = wrapCanvasText(ctx, displayText, maxBubbleW - padX * 2, 3);
  let longest = 60;
  for (const l of lines) {
    const w = ctx.measureText(l).width;
    if (w > longest) longest = w;
  }
  const bubbleW = Math.min(maxBubbleW, Math.max(76, longest + padX * 2));
  const bubbleH = Math.max(28, lines.length * lineH + padY * 2);
  const tailH = 8;

  let bx = ax - bubbleW * 0.22;
  let by = ay - bubbleH - tailH;
  let tailPointsUp = false;

  if (bx + bubbleW > pageRect.x + pageRect.width - 6) {
    bx = Math.max(pageRect.x + 6, pageRect.x + pageRect.width - bubbleW - 6);
  }
  if (bx < pageRect.x + 6) bx = pageRect.x + 6;
  if (by < pageRect.y + 6) {
    by = ay + tailH;
    tailPointsUp = true;
  }

  const tailBaseX = clamp(ax, bx + 14, bx + bubbleW - 14);
  const fillCss = colorToCss(note.color, 0.96);
  const borderCss = darkenCss(note.color, 0.62, 0.95);

  // Shadow + bubble + tail
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = fillCss;
  traceRoundedRectPath(ctx, bx, by, bubbleW, bubbleH, 8);
  ctx.fill();
  ctx.beginPath();
  if (tailPointsUp) {
    ctx.moveTo(tailBaseX - 6, by + 1);
    ctx.lineTo(ax, ay);
    ctx.lineTo(tailBaseX + 6, by + 1);
  } else {
    ctx.moveTo(tailBaseX - 6, by + bubbleH - 1);
    ctx.lineTo(ax, ay);
    ctx.lineTo(tailBaseX + 6, by + bubbleH - 1);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = borderCss;
  ctx.lineWidth = 1;
  traceRoundedRectPath(ctx, bx, by, bubbleW, bubbleH, 8);
  ctx.stroke();

  ctx.fillStyle = fillCss;
  ctx.beginPath();
  if (tailPointsUp) {
    ctx.moveTo(tailBaseX - 6, by + 1);
    ctx.lineTo(ax, ay);
    ctx.lineTo(tailBaseX + 6, by + 1);
  } else {
    ctx.moveTo(tailBaseX - 6, by + bubbleH - 1);
    ctx.lineTo(ax, ay);
    ctx.lineTo(tailBaseX + 6, by + bubbleH - 1);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = trimmed ? 'rgba(28, 28, 30, 0.92)' : 'rgba(28, 28, 30, 0.5)';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], bx + padX, by + padY + i * lineH, bubbleW - padX * 2);
  }
  ctx.restore();
}

// MARK: - Interactive React Overlay Component

export interface PDFMarkupOverlaysProps {
  pdfDocument: PDFCanvasDocument;
  offsetX: number;
  offsetY: number;
  scale: number;
  viewportWidth: number;
  viewportHeight: number;
  activeSinglePage?: number;
  activeNoteId?: string | null;
  onActiveNoteIdChange?: (id: string | null) => void;
  onUpdateStickyNote: (note: PDFStickyNote) => void;
  onDeleteStickyNote: (id: string) => void;
  onDeleteRedaction: (id: string) => void;
  onUpdateLoupe: (loupe: PDFLoupe) => void;
  onDeleteLoupe: (id: string) => void;
  /** Disable pointer interactions temporarily while user is mid-stroke/panning. Default: true. */
  interactive?: boolean;
}

interface DragState {
  kind: 'note' | 'loupe';
  id: string;
  pageRect: Rect;
  startClientX: number;
  startClientY: number;
  startNormX: number;
  startNormY: number;
  moved: boolean;
}

export const PDFMarkupOverlays: React.FC<PDFMarkupOverlaysProps> = ({
  pdfDocument,
  offsetX,
  offsetY,
  scale,
  viewportWidth,
  viewportHeight,
  activeSinglePage = 0,
  activeNoteId,
  onActiveNoteIdChange,
  onUpdateStickyNote,
  onDeleteStickyNote,
  onDeleteRedaction,
  onUpdateLoupe,
  onDeleteLoupe,
  interactive = true,
}) => {
  const [internalOpenNoteId, setInternalOpenNoteId] = useState<string | null>(null);
  const [selectedRedactionId, setSelectedRedactionId] = useState<string | null>(null);
  const [hoveredRedactionId, setHoveredRedactionId] = useState<string | null>(null);
  const [selectedLoupeId, setSelectedLoupeId] = useState<string | null>(null);

  const openNoteId = activeNoteId !== undefined ? activeNoteId : internalOpenNoteId;
  const setOpenNoteId = (next: string | null) => {
    if (onActiveNoteIdChange) {
      onActiveNoteIdChange(next);
    } else {
      setInternalOpenNoteId(next);
    }
  };

  const dragRef = useRef<DragState | null>(null);
  const suppressNextClickRef = useRef(false);

  const stickyNotes = pdfDocument.stickyNotes ?? [];
  const redactions = pdfDocument.redactions ?? [];
  const loupes = pdfDocument.loupes ?? [];

  // Close open popovers/controls on Escape
  useEffect(() => {
    if (!openNoteId && !selectedLoupeId && !selectedRedactionId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenNoteId(null);
        setSelectedLoupeId(null);
        setSelectedRedactionId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openNoteId, selectedLoupeId, selectedRedactionId]);

  const visiblePageRects = useMemo(() => {
    if (viewportWidth <= 0 || viewportHeight <= 0 || scale <= 0) {
      return new Map<number, Rect>();
    }
    const viewRect: Rect = {
      x: -offsetX / scale,
      y: -offsetY / scale,
      width: viewportWidth / scale,
      height: viewportHeight / scale,
    };
    const indices = pdfVisiblePageIndices(pdfDocument, viewRect, activeSinglePage);
    const map = new Map<number, Rect>();
    for (const idx of indices) {
      map.set(idx, pdfPageRect(pdfDocument, idx));
    }
    return map;
  }, [pdfDocument, offsetX, offsetY, scale, viewportWidth, viewportHeight, activeSinglePage]);

  if (
    stickyNotes.length === 0 &&
    redactions.length === 0 &&
    loupes.length === 0
  ) {
    return null;
  }

  const pointerMode: React.CSSProperties['pointerEvents'] = interactive ? 'auto' : 'none';

  const handleNotePointerDown = (
    e: React.PointerEvent<HTMLElement>,
    note: PDFStickyNote,
    pageRect: Rect
  ) => {
    if (!interactive || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'note',
      id: note.id,
      pageRect,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startNormX: note.x,
      startNormY: note.y,
      moved: false,
    };
  };

  const handleNotePointerMove = (
    e: React.PointerEvent<HTMLElement>,
    note: PDFStickyNote
  ) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== 'note' || drag.id !== note.id) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const normX = clamp(
      drag.startNormX + dx / Math.max(drag.pageRect.width * scale, 1),
      0.02,
      0.98
    );
    const normY = clamp(
      drag.startNormY + dy / Math.max(drag.pageRect.height * scale, 1),
      0.02,
      0.98
    );
    onUpdateStickyNote({ ...note, x: normX, y: normY });
  };

  const handleNotePointerUp = (e: React.PointerEvent<HTMLElement>, note: PDFStickyNote) => {
    const drag = dragRef.current;
    if (drag && drag.kind === 'note' && drag.id === note.id) {
      if (drag.moved) {
        suppressNextClickRef.current = true;
      }
      dragRef.current = null;
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleLoupePointerDown = (
    e: React.PointerEvent<HTMLElement>,
    loupe: PDFLoupe,
    pageRect: Rect
  ) => {
    if (!interactive || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'loupe',
      id: loupe.id,
      pageRect,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startNormX: loupe.centerX,
      startNormY: loupe.centerY,
      moved: false,
    };
  };

  const handleLoupePointerMove = (e: React.PointerEvent<HTMLElement>, loupe: PDFLoupe) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== 'loupe' || drag.id !== loupe.id) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const centerX = clamp(
      drag.startNormX + dx / Math.max(drag.pageRect.width * scale, 1),
      0.02,
      0.98
    );
    const centerY = clamp(
      drag.startNormY + dy / Math.max(drag.pageRect.height * scale, 1),
      0.02,
      0.98
    );
    onUpdateLoupe({ ...loupe, centerX, centerY });
  };

  const handleLoupePointerUp = (e: React.PointerEvent<HTMLElement>, loupe: PDFLoupe) => {
    const drag = dragRef.current;
    if (drag && drag.kind === 'loupe' && drag.id === loupe.id) {
      if (drag.moved) {
        suppressNextClickRef.current = true;
      }
      dragRef.current = null;
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const openNote = stickyNotes.find((n) => n.id === openNoteId) ?? null;
  const openNotePageRect = openNote ? visiblePageRects.get(openNote.pageIndex) : undefined;

  const activeLoupe = loupes.find((l) => l.id === selectedLoupeId) ?? null;
  const activeLoupePageRect = activeLoupe
    ? visiblePageRects.get(activeLoupe.pageIndex)
    : undefined;

  return (
    <div
      className="pdf-markup-overlays-root"
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        zIndex: 6,
      }}
    >
      {/* 1. Redaction hover / selection delete handles */}
      {redactions.map((redaction) => {
        const pr = visiblePageRects.get(redaction.pageIndex);
        if (!pr) return null;
        const left = offsetX + (pr.x + redaction.rect.x * pr.width) * scale;
        const top = offsetY + (pr.y + redaction.rect.y * pr.height) * scale;
        const width = redaction.rect.width * pr.width * scale;
        const height = redaction.rect.height * pr.height * scale;
        if (width < 4 || height < 4) return null;

        const isShown =
          hoveredRedactionId === redaction.id || selectedRedactionId === redaction.id;

        return (
          <div
            key={redaction.id}
            style={{
              position: 'absolute',
              left,
              top,
              width,
              height,
              pointerEvents: pointerMode,
              cursor: 'pointer',
              outline: isShown ? '2px solid rgba(255, 69, 58, 0.9)' : 'none',
              outlineOffset: 1,
              borderRadius: 2,
            }}
            onMouseEnter={() => setHoveredRedactionId(redaction.id)}
            onMouseLeave={() =>
              setHoveredRedactionId((prev) => (prev === redaction.id ? null : prev))
            }
            onPointerDown={(e) => {
              if (!interactive) return;
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              setOpenNoteId(null);
              setSelectedLoupeId(null);
              setSelectedRedactionId((prev) => (prev === redaction.id ? null : redaction.id));
            }}
          >
            {isShown && (
              <button
                type="button"
                aria-label="Remove redaction"
                title="Remove redaction"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedRedactionId(null);
                  onDeleteRedaction(redaction.id);
                }}
                style={{
                  position: 'absolute',
                  top: -11,
                  right: -11,
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  border: '1.5px solid rgba(255,255,255,0.9)',
                  background: 'var(--danger, #ff3b30)',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                  padding: 0,
                }}
              >
                <Icon name="close" size={12} />
              </button>
            )}
          </div>
        );
      })}

      {/* 2. Loupe interactive rings (click to tune 1.5x–4x magnification/radius or delete, drag to move) */}
      {loupes.map((loupe) => {
        const pr = visiblePageRects.get(loupe.pageIndex);
        if (!pr) return null;
        const cx = offsetX + (pr.x + loupe.centerX * pr.width) * scale;
        const cy = offsetY + (pr.y + loupe.centerY * pr.height) * scale;
        const r = Math.max(14, loupe.radius * Math.min(pr.width, pr.height)) * scale;
        const isSelected = selectedLoupeId === loupe.id;

        return (
          <div
            key={loupe.id}
            role="button"
            tabIndex={0}
            aria-label={`Magnifier loupe ${loupe.magnification.toFixed(1)}x`}
            title="Drag to move loupe, click to adjust magnification or delete"
            style={{
              position: 'absolute',
              left: cx - r,
              top: cy - r,
              width: r * 2,
              height: r * 2,
              borderRadius: '50%',
              pointerEvents: pointerMode,
              cursor: 'grab',
              boxShadow: isSelected ? '0 0 0 3px var(--accent, #007aff)' : 'none',
            }}
            onPointerDown={(e) => handleLoupePointerDown(e, loupe, pr)}
            onPointerMove={(e) => handleLoupePointerMove(e, loupe)}
            onPointerUp={(e) => handleLoupePointerUp(e, loupe)}
            onClick={(e) => {
              e.stopPropagation();
              if (suppressNextClickRef.current) {
                suppressNextClickRef.current = false;
                return;
              }
              setOpenNoteId(null);
              setSelectedRedactionId(null);
              setSelectedLoupeId((prev) => (prev === loupe.id ? null : loupe.id));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelectedLoupeId((prev) => (prev === loupe.id ? null : loupe.id));
              }
            }}
          />
        );
      })}

      {/* Loupe floating mini-control bar */}
      {activeLoupe && activeLoupePageRect && (() => {
        const cx =
          offsetX + (activeLoupePageRect.x + activeLoupe.centerX * activeLoupePageRect.width) * scale;
        const cy =
          offsetY +
          (activeLoupePageRect.y + activeLoupe.centerY * activeLoupePageRect.height) * scale;
        const r =
          Math.max(14, activeLoupe.radius * Math.min(activeLoupePageRect.width, activeLoupePageRect.height)) *
          scale;
        const panelW = 256;
        const left = clamp(cx - panelW / 2, 12, Math.max(12, viewportWidth - panelW - 12));
        const belowTop = cy + r + 10;
        const top =
          belowTop + 98 <= viewportHeight
            ? belowTop
            : Math.max(12, cy - r - 104);

        return (
          <div
            className="glass-surface"
            style={{
              position: 'absolute',
              left,
              top,
              width: panelW,
              padding: '10px 12px',
              pointerEvents: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              zIndex: 20,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
              }}
            >
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: 'var(--text)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                <Icon name="zoomIn" size={14} />
                Loupe · {activeLoupe.magnification.toFixed(1)}×
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  title="Delete Loupe"
                  onClick={() => {
                    onDeleteLoupe(activeLoupe.id);
                    setSelectedLoupeId(null);
                  }}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    border: 'none',
                    background: 'rgba(255, 59, 48, 0.14)',
                    color: 'var(--danger, #ff3b30)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
                <button
                  type="button"
                  title="Close"
                  onClick={() => setSelectedLoupeId(null)}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    border: 'none',
                    background: 'var(--hover)',
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 11,
                color: 'var(--text-secondary)',
              }}
            >
              <span style={{ width: 44, fontWeight: 600 }}>Zoom</span>
              <input
                type="range"
                min={1.5}
                max={4.0}
                step={0.25}
                value={clamp(activeLoupe.magnification, 1.5, 4.0)}
                onChange={(e) =>
                  onUpdateLoupe({
                    ...activeLoupe,
                    magnification: Number(e.target.value),
                  })
                }
                style={{ flex: 1, accentColor: 'var(--accent)' }}
              />
              <span
                style={{
                  width: 30,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  fontWeight: 600,
                  color: 'var(--text)',
                }}
              >
                {activeLoupe.magnification.toFixed(1)}×
              </span>
            </label>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 11,
                color: 'var(--text-secondary)',
              }}
            >
              <span style={{ width: 44, fontWeight: 600 }}>Size</span>
              <input
                type="range"
                min={0.06}
                max={0.26}
                step={0.01}
                value={clamp(activeLoupe.radius, 0.06, 0.26)}
                onChange={(e) =>
                  onUpdateLoupe({
                    ...activeLoupe,
                    radius: Number(e.target.value),
                  })
                }
                style={{ flex: 1, accentColor: 'var(--accent)' }}
              />
              <span
                style={{
                  width: 30,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  fontWeight: 600,
                  color: 'var(--text)',
                }}
              >
                {Math.round(activeLoupe.radius * 100)}%
              </span>
            </label>
          </div>
        );
      })()}

      {/* 3. Sticky Note Pins & Callout Bubbles */}
      {stickyNotes.map((note) => {
        const pr = visiblePageRects.get(note.pageIndex);
        if (!pr) return null;
        const sx = offsetX + (pr.x + note.x * pr.width) * scale;
        const sy = offsetY + (pr.y + note.y * pr.height) * scale;
        const isOpen = openNoteId === note.id;
        const fillCss = colorToCss(note.color, 0.98);
        const borderCss = darkenCss(note.color, 0.62, 0.95);
        const foldCss = darkenCss(note.color, 0.82, 0.98);

        if (note.style === 'callout') {
          const preview = note.text.trim() || 'Click to edit callout…';
          return (
            <button
              key={note.id}
              type="button"
              title="Click to edit callout, drag to move"
              onPointerDown={(e) => handleNotePointerDown(e, note, pr)}
              onPointerMove={(e) => handleNotePointerMove(e, note)}
              onPointerUp={(e) => handleNotePointerUp(e, note)}
              onClick={(e) => {
                e.stopPropagation();
                if (suppressNextClickRef.current) {
                  suppressNextClickRef.current = false;
                  return;
                }
                setSelectedLoupeId(null);
                setSelectedRedactionId(null);
                setOpenNoteId(isOpen ? null : note.id);
              }}
              style={{
                position: 'absolute',
                left: sx,
                top: sy,
                transform: 'translate(-22%, calc(-100% - 8px))',
                maxWidth: 210,
                minWidth: 74,
                padding: '6px 10px',
                borderRadius: 10,
                background: fillCss,
                border: `1.5px solid ${isOpen ? 'var(--accent, #007aff)' : borderCss}`,
                color: '#1c1c1e',
                fontSize: 12,
                fontWeight: 500,
                lineHeight: 1.32,
                textAlign: 'left',
                boxShadow: isOpen
                  ? '0 6px 20px rgba(0,0,0,0.28), 0 0 0 2px var(--accent, #007aff)'
                  : '0 3px 12px rgba(0,0,0,0.20)',
                pointerEvents: pointerMode,
                cursor: 'grab',
                overflow: 'hidden',
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
              }}
            >
              <span style={{ opacity: note.text.trim() ? 0.92 : 0.52 }}>{preview}</span>
            </button>
          );
        }

        // Compact folded-corner Sticky Note pin badge
        const pinSize = clamp(24 * Math.sqrt(Math.max(scale, 0.5)), 22, 32);
        return (
          <button
            key={note.id}
            type="button"
            aria-label={`Sticky note on page ${note.pageIndex + 1}`}
            title={note.text.trim() ? note.text.trim() : 'Click to edit sticky note, drag to move'}
            onPointerDown={(e) => handleNotePointerDown(e, note, pr)}
            onPointerMove={(e) => handleNotePointerMove(e, note)}
            onPointerUp={(e) => handleNotePointerUp(e, note)}
            onClick={(e) => {
              e.stopPropagation();
              if (suppressNextClickRef.current) {
                suppressNextClickRef.current = false;
                return;
              }
              setSelectedLoupeId(null);
              setSelectedRedactionId(null);
              setOpenNoteId(isOpen ? null : note.id);
            }}
            style={{
              position: 'absolute',
              left: sx - pinSize / 2,
              top: sy - pinSize / 2,
              width: pinSize,
              height: pinSize,
              padding: 0,
              border: 'none',
              background: 'transparent',
              pointerEvents: pointerMode,
              cursor: 'grab',
              filter: isOpen
                ? 'drop-shadow(0 0 4px rgba(0,122,255,0.85)) drop-shadow(0 3px 6px rgba(0,0,0,0.28))'
                : 'drop-shadow(0 2px 5px rgba(0,0,0,0.24))',
            }}
          >
            <svg width={pinSize} height={pinSize} viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M4.5 2H19.5C20.9 2 22 3.1 22 4.5V16L16 22H4.5C3.1 22 2 20.9 2 19.5V4.5C2 3.1 3.1 2 4.5 2Z"
                fill={fillCss}
                stroke={isOpen ? '#007aff' : borderCss}
                strokeWidth={isOpen ? 1.8 : 1.25}
              />
              <path
                d="M16 22V16H22L16 22Z"
                fill={foldCss}
                stroke={borderCss}
                strokeWidth={0.9}
              />
              <line
                x1="6"
                y1="8"
                x2="18"
                y2="8"
                stroke="rgba(35,30,20,0.52)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <line
                x1="6"
                y1="12"
                x2="16"
                y2="12"
                stroke="rgba(35,30,20,0.45)"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              {note.text.trim().length > 0 && (
                <line
                  x1="6"
                  y1="16"
                  x2="12.5"
                  y2="16"
                  stroke="rgba(35,30,20,0.45)"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
              )}
            </svg>
          </button>
        );
      })}

      {/* 4. Expanded Editable Sticky Note / Callout Popover */}
      {openNote && openNotePageRect && (() => {
        const sx = offsetX + (openNotePageRect.x + openNote.x * openNotePageRect.width) * scale;
        const sy = offsetY + (openNotePageRect.y + openNote.y * openNotePageRect.height) * scale;
        const popoverW = 286;
        const popoverH = 248;
        const left = clamp(sx + 18, 12, Math.max(12, viewportWidth - popoverW - 12));
        const top = clamp(sy - 32, 12, Math.max(12, viewportHeight - popoverH - 12));
        const tintHeader = colorToCss(openNote.color, 0.28);
        const tintBody = colorToCss(openNote.color, 0.11);

        const setStyle = (style: PDFNoteStyle) => {
          onUpdateStickyNote({ ...openNote, style });
        };

        return (
          <div
            className="glass-surface"
            style={{
              position: 'absolute',
              left,
              top,
              width: popoverW,
              overflow: 'hidden',
              pointerEvents: 'auto',
              zIndex: 25,
              display: 'flex',
              flexDirection: 'column',
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header: Style toggle + Delete + Close */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 10px',
                background: tintHeader,
                borderBottom: '1px solid var(--surface-border)',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  padding: 2,
                  borderRadius: 999,
                  background: 'rgba(0,0,0,0.1)',
                  gap: 2,
                }}
              >
                {(['sticky', 'callout'] as const).map((st) => {
                  const active = openNote.style === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStyle(st)}
                      style={{
                        border: 'none',
                        borderRadius: 999,
                        padding: '4px 9px',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: active ? 'var(--accent, #007aff)' : 'transparent',
                        color: active ? '#ffffff' : 'var(--text)',
                      }}
                    >
                      {st === 'sticky' ? 'Sticky' : 'Callout'}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  aria-label="Delete note"
                  title="Delete note"
                  onClick={() => {
                    const id = openNote.id;
                    setOpenNoteId(null);
                    onDeleteStickyNote(id);
                  }}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    border: 'none',
                    background: 'rgba(255,59,48,0.14)',
                    color: 'var(--danger, #ff3b30)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon name="trash" size={13} />
                </button>
                <button
                  type="button"
                  aria-label="Close note popover"
                  title="Close (Esc)"
                  onClick={() => setOpenNoteId(null)}
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    border: 'none',
                    background: 'var(--hover)',
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <Icon name="close" size={13} />
                </button>
              </div>
            </div>

            {/* Color picker row */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 11px',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                {PDF_STICKY_NOTE_COLORS.map((swatch, idx) => {
                  const isSel = colorsNearlyEqual(swatch, openNote.color);
                  return (
                    <button
                      key={idx}
                      type="button"
                      aria-label={`Select note color ${idx + 1}`}
                      onClick={() => onUpdateStickyNote({ ...openNote, color: { ...swatch } })}
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: '50%',
                        background: colorToCss(swatch, 1),
                        border: isSel
                          ? '2px solid var(--text)'
                          : '1px solid rgba(0, 0, 0, 0.22)',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#1c1c1e',
                      }}
                    >
                      {isSel && <Icon name="check" size={10} />}
                    </button>
                  );
                })}
              </div>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: 'var(--text-secondary)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                Page {openNote.pageIndex + 1}
              </span>
            </div>

            {/* Textarea */}
            <textarea
              autoFocus
              value={openNote.text}
              placeholder="Write a sticky note or callout…"
              onChange={(e) => onUpdateStickyNote({ ...openNote, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setOpenNoteId(null);
                }
              }}
              style={{
                width: '100%',
                minHeight: 118,
                maxHeight: 200,
                resize: 'vertical',
                border: 'none',
                outline: 'none',
                padding: '8px 12px',
                background: tintBody,
                color: 'var(--text)',
                fontSize: 13,
                lineHeight: 1.45,
                userSelect: 'text',
                WebkitUserSelect: 'text',
              }}
            />

            {/* Footer */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 10px',
                borderTop: '1px solid var(--surface-border)',
              }}
            >
              <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                Drag pin on page to reposition
              </span>
              <button
                type="button"
                onClick={() => setOpenNoteId(null)}
                style={{
                  border: 'none',
                  borderRadius: 999,
                  padding: '4px 11px',
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: 'rgba(0, 122, 255, 0.16)',
                  color: 'var(--accent, #007aff)',
                  cursor: 'pointer',
                }}
              >
                Done
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
