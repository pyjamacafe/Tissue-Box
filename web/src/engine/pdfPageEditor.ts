import { PDFDocument, degrees } from 'pdf-lib';
import type {
  CanvasShape,
  FillShape,
  PDFBookmark,
  PDFCanvasDocument,
  PDFLoupe,
  PDFNormalizedRect,
  PDFPageSize,
  PDFRedaction,
  PDFStickyNote,
  PDFTextMarkup,
  PlacedImage,
  Point,
  Rect,
  Stroke,
  TextLabel,
} from '../types/model';
import {
  fillBoundingBox,
  imageCenter,
  imageRotatedBoundingBox,
  isLineLikeShape,
  normalizeAngle,
  rectsIntersect,
  shapeCenter,
  shapeRotatedBoundingBox,
  strokeBounds,
  textLabelRotatedBoundingBox,
  textLabelSize,
} from './geometry';
import { clampPDFPageIndex, pdfOwningPageIndex, pdfPageRect } from './pdfLayout';
import { extractPDFPageSizes } from './pdfRenderer';
import { base64ToBytes, bytesToBase64 } from './wbCodec';

export interface PDFEditableState {
  pdfDocument: PDFCanvasDocument;
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes: CanvasShape[];
  textLabels: TextLabel[];
}

export interface PDFPageEditResult {
  pdfDocument: PDFCanvasDocument;
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes: CanvasShape[];
  textLabels: TextLabel[];
  suggestedPageIndex: number;
}

/** Standard US Letter fallback page size in PDF points (8.5 × 11 in @ 72 dpi). */
export const DEFAULT_BLANK_PDF_PAGE_SIZE: Readonly<PDFPageSize> = {
  width: 612,
  height: 792,
};

const MIN_NORMALIZED_CROP_FRACTION = 0.05;
const MIN_PHYSICAL_CROP_POINTS = 12;

type CanvasPageAction =
  | { kind: 'translate'; dx: number; dy: number }
  | {
      kind: 'rotate90';
      oldCenter: Point;
      newCenter: Point;
      clockwise: boolean;
      angleDelta: number;
    }
  | { kind: 'crop'; cropCanvasRect: Rect; dx: number; dy: number };

interface RemappedCanvasAnnotations {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes: CanvasShape[];
  textLabels: TextLabel[];
}

// MARK: - 1. Rotate Pages

/**
 * Rotates the specified pages by 90° clockwise or counter-clockwise, updates PDF rotation
 * metadata, recomputes layout page sizes, rotates annotations owned by rotated pages, and
 * translates annotations on non-rotated pages whose origins shifted.
 */
export async function rotatePDFPages(
  indices: number[],
  clockwise: boolean,
  state: PDFEditableState
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount === 0 || !oldDoc.pdfDataBase64) return null;

  const validSet = new Set(
    indices.filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount)
  );
  if (validSet.size === 0) return null;

  const srcBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  if (doc.getPageCount() !== pageCount) return null;

  const deltaDeg = clockwise ? 90 : 270;
  for (const idx of validSet) {
    const page = doc.getPage(idx);
    const current = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;
    page.setRotation(degrees((current + deltaDeg) % 360));
  }

  const newBytes = await doc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== pageCount) return null;

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);
  const angleDelta = clockwise ? Math.PI / 2 : -Math.PI / 2;

  const actions = new Map<number, CanvasPageAction>();
  for (let idx = 0; idx < pageCount; idx++) {
    const oldRect = pdfPageRect(oldDoc, idx);
    const newRect = pdfPageRect(newDocBase, idx);
    if (validSet.has(idx)) {
      actions.set(idx, {
        kind: 'rotate90',
        oldCenter: { x: oldRect.x + oldRect.width / 2, y: oldRect.y + oldRect.height / 2 },
        newCenter: { x: newRect.x + newRect.width / 2, y: newRect.y + newRect.height / 2 },
        clockwise,
        angleDelta,
      });
    } else {
      actions.set(idx, {
        kind: 'translate',
        dx: newRect.x - oldRect.x,
        dy: newRect.y - oldRect.y,
      });
    }
  }

  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);

  const textMarkups: PDFTextMarkup[] = (oldDoc.textMarkups ?? []).map((m) =>
    validSet.has(m.pageIndex)
      ? { ...m, rects: m.rects.map((r) => rotateNormalizedRect(r, clockwise)) }
      : m
  );
  const stickyNotes: PDFStickyNote[] = (oldDoc.stickyNotes ?? []).map((n) => {
    if (!validSet.has(n.pageIndex)) return n;
    const pt = rotateNormalizedPoint(n.x, n.y, clockwise);
    return { ...n, x: pt.x, y: pt.y };
  });
  const bookmarks: PDFBookmark[] = [...(oldDoc.bookmarks ?? [])];
  const redactions: PDFRedaction[] = (oldDoc.redactions ?? []).map((r) =>
    validSet.has(r.pageIndex) ? { ...r, rect: rotateNormalizedRect(r.rect, clockwise) } : r
  );
  const loupes: PDFLoupe[] = (oldDoc.loupes ?? []).map((l) => {
    if (!validSet.has(l.pageIndex)) return l;
    const pt = rotateNormalizedPoint(l.centerX, l.centerY, clockwise);
    return { ...l, centerX: pt.x, centerY: pt.y };
  });

  const newDoc = attachRemappedExtras(newDocBase, {
    textMarkups,
    stickyNotes,
    bookmarks,
    redactions,
    loupes,
  });

  const minTarget = Math.min(...validSet);
  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampPDFPageIndex(newDoc, minTarget),
  };
}

// MARK: - 2. Delete Pages

/**
 * Deletes the specified pages (refusing to delete every page — at least 1 page must remain).
 * Drops annotations and extras owned by deleted pages and translates surviving pages cleanly.
 */
export async function deletePDFPages(
  indices: number[],
  state: PDFEditableState
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount <= 1 || !oldDoc.pdfDataBase64) return null;

  const validSet = new Set(
    indices.filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount)
  );
  if (validSet.size === 0 || validSet.size >= pageCount) return null;

  const srcBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  if (doc.getPageCount() !== pageCount) return null;

  const sortedDesc = Array.from(validSet).sort((a, b) => b - a);
  for (const idx of sortedDesc) {
    doc.removePage(idx);
  }

  const expectedCount = pageCount - validSet.size;
  const newBytes = await doc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== expectedCount) return null;

  const oldToNew = new Map<number, number>();
  let nextIdx = 0;
  for (let oldIdx = 0; oldIdx < pageCount; oldIdx++) {
    if (!validSet.has(oldIdx)) {
      oldToNew.set(oldIdx, nextIdx++);
    }
  }

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);
  const actions = buildTranslationActions(oldDoc, newDocBase, oldToNew);
  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);
  const newDoc = remapExtrasByIndexMap(oldDoc, newDocBase, oldToNew);

  const minDeleted = Math.min(...validSet);
  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampPDFPageIndex(newDoc, minDeleted),
  };
}

// MARK: - 3. Reorder Pages

/**
 * Reorders pages according to `newOrder` (where `newOrder[newIndex] === oldIndex`).
 * Validates that `newOrder` is a strict non-identity permutation of `0 ..< pageCount`.
 */
export async function reorderPDFPages(
  newOrder: number[],
  state: PDFEditableState
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount <= 1 || !oldDoc.pdfDataBase64 || newOrder.length !== pageCount) return null;

  const seen = new Set<number>();
  let isIdentity = true;
  for (let newIdx = 0; newIdx < pageCount; newIdx++) {
    const oldIdx = newOrder[newIdx];
    if (!Number.isInteger(oldIdx) || oldIdx < 0 || oldIdx >= pageCount || seen.has(oldIdx)) {
      return null;
    }
    seen.add(oldIdx);
    if (oldIdx !== newIdx) isIdentity = false;
  }
  if (isIdentity) return null;

  const srcBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  if (srcDoc.getPageCount() !== pageCount) return null;

  const dstDoc = await PDFDocument.create();
  copyPDFDocumentMetadata(srcDoc, dstDoc);
  const copied = await dstDoc.copyPages(srcDoc, newOrder);
  for (const page of copied) {
    dstDoc.addPage(page);
  }

  const newBytes = await dstDoc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== pageCount) return null;

  const oldToNew = new Map<number, number>();
  for (let newIdx = 0; newIdx < pageCount; newIdx++) {
    oldToNew.set(newOrder[newIdx], newIdx);
  }

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);
  const actions = buildTranslationActions(oldDoc, newDocBase, oldToNew);
  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);
  const newDoc = remapExtrasByIndexMap(oldDoc, newDocBase, oldToNew);

  const firstMoved = newOrder.findIndex((oldIdx, newIdx) => oldIdx !== newIdx);
  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampPDFPageIndex(newDoc, firstMoved >= 0 ? firstMoved : 0),
  };
}

// MARK: - 4. Insert Blank Page

/**
 * Inserts a blank white page at `insertIndex` (defaulting to the adjacent page size or US Letter `612×792`),
 * shifting downstream page indices by `+1` and translating all canvas annotations cleanly.
 */
export async function insertBlankPDFPage(
  insertIndex: number,
  state: PDFEditableState,
  size?: { width: number; height: number }
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount === 0 || !oldDoc.pdfDataBase64) return null;

  const clampedIndex = Math.max(0, Math.min(Math.floor(insertIndex), pageCount));
  let resolvedWidth = DEFAULT_BLANK_PDF_PAGE_SIZE.width;
  let resolvedHeight = DEFAULT_BLANK_PDF_PAGE_SIZE.height;

  if (size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0) {
    resolvedWidth = Math.max(36, size.width);
    resolvedHeight = Math.max(36, size.height);
  } else if (clampedIndex > 0 && oldDoc.pageSizes[clampedIndex - 1]) {
    resolvedWidth = Math.max(36, oldDoc.pageSizes[clampedIndex - 1].width);
    resolvedHeight = Math.max(36, oldDoc.pageSizes[clampedIndex - 1].height);
  } else if (oldDoc.pageSizes[0]) {
    resolvedWidth = Math.max(36, oldDoc.pageSizes[0].width);
    resolvedHeight = Math.max(36, oldDoc.pageSizes[0].height);
  }

  const srcBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  if (doc.getPageCount() !== pageCount) return null;

  doc.insertPage(clampedIndex, [resolvedWidth, resolvedHeight]);

  const newBytes = await doc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== pageCount + 1) return null;

  const oldToNew = new Map<number, number>();
  for (let oldIdx = 0; oldIdx < pageCount; oldIdx++) {
    oldToNew.set(oldIdx, oldIdx < clampedIndex ? oldIdx : oldIdx + 1);
  }

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);
  const actions = buildTranslationActions(oldDoc, newDocBase, oldToNew);
  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);
  const newDoc = remapExtrasByIndexMap(oldDoc, newDocBase, oldToNew);

  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampedIndex,
  };
}

// MARK: - 5. Merge / Insert Another PDF

/**
 * Inserts every page from `otherBytes` into the active PDF starting at `insertIndex`,
 * shifting existing page indices `>= insertIndex` by `+insertedCount` and remapping all annotations.
 */
export async function mergePDFPages(
  otherBytes: Uint8Array,
  insertIndex: number,
  state: PDFEditableState
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount === 0 || !oldDoc.pdfDataBase64 || otherBytes.length === 0) return null;

  const baseBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (baseBytes.length === 0) return null;

  const baseDoc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
  if (baseDoc.getPageCount() !== pageCount) return null;

  const otherDoc = await PDFDocument.load(otherBytes, { ignoreEncryption: true });
  const otherCount = otherDoc.getPageCount();
  if (otherCount === 0) return null;

  const clampedIndex = Math.max(0, Math.min(Math.floor(insertIndex), pageCount));
  const otherIndices = Array.from({ length: otherCount }, (_, i) => i);
  const copied = await baseDoc.copyPages(otherDoc, otherIndices);
  for (let k = 0; k < copied.length; k++) {
    baseDoc.insertPage(clampedIndex + k, copied[k]);
  }

  const inserted = copied.length;
  const newBytes = await baseDoc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== pageCount + inserted) return null;

  const oldToNew = new Map<number, number>();
  for (let oldIdx = 0; oldIdx < pageCount; oldIdx++) {
    oldToNew.set(oldIdx, oldIdx < clampedIndex ? oldIdx : oldIdx + inserted);
  }

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);
  const actions = buildTranslationActions(oldDoc, newDocBase, oldToNew);
  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);
  const newDoc = remapExtrasByIndexMap(oldDoc, newDocBase, oldToNew);

  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampedIndex,
  };
}

// MARK: - 6. Extract / Split Selected Pages

/**
 * Builds standalone PDF bytes containing the deduplicated, ascending-sorted `indices`.
 */
export async function extractPDFPages(
  indices: number[],
  pdfDataBase64: string
): Promise<Uint8Array | null> {
  if (!pdfDataBase64 || indices.length === 0) return null;
  const srcBytes = base64ToBytes(pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  if (total === 0) return null;

  const sortedUnique = Array.from(
    new Set(indices.filter((i) => Number.isInteger(i) && i >= 0 && i < total))
  ).sort((a, b) => a - b);
  if (sortedUnique.length === 0) return null;

  const dstDoc = await PDFDocument.create();
  copyPDFDocumentMetadata(srcDoc, dstDoc);
  const copied = await dstDoc.copyPages(srcDoc, sortedUnique);
  for (const page of copied) {
    dstDoc.addPage(page);
  }
  return dstDoc.save();
}

// MARK: - 7. Non-Destructive Page Cropping (CropBox)

/**
 * Applies a non-destructive CropBox crop specified in displayed top-left normalized `[0..1]`
 * coordinates to `indices`, properly accounting for each page's existing CropBox and rotation,
 * recomputing page sizes, and remapping canvas annotations and normalized PDF extras.
 */
export async function cropPDFPages(
  indices: number[],
  normalizedCropRect: PDFNormalizedRect,
  state: PDFEditableState
): Promise<PDFPageEditResult | null> {
  const oldDoc = state.pdfDocument;
  const pageCount = oldDoc.pageSizes.length;
  if (pageCount === 0 || !oldDoc.pdfDataBase64) return null;

  const validSet = new Set(
    indices.filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount)
  );
  if (validSet.size === 0) return null;

  const crop = clampNormalizedCropRect(normalizedCropRect);
  if (crop.x <= 0.0005 && crop.y <= 0.0005 && crop.width >= 0.999 && crop.height >= 0.999) {
    return null;
  }

  const srcBytes = base64ToBytes(oldDoc.pdfDataBase64);
  if (srcBytes.length === 0) return null;

  const doc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  if (doc.getPageCount() !== pageCount) return null;

  const actuallyCropped = new Set<number>();
  for (const idx of validSet) {
    const page = doc.getPage(idx);
    const existingCrop = page.getCropBox();
    const mediaBox = page.getMediaBox();
    const baseBox =
      existingCrop && existingCrop.width > 0 && existingCrop.height > 0 ? existingCrop : mediaBox;
    if (baseBox.width <= 0 || baseBox.height <= 0) continue;

    const rot = (((page.getRotation()?.angle ?? 0) % 360) + 360) % 360;
    const newBox = computeUnrotatedCropBox(baseBox, rot, crop);
    if (newBox.width < MIN_PHYSICAL_CROP_POINTS || newBox.height < MIN_PHYSICAL_CROP_POINTS) {
      continue;
    }
    page.setCropBox(newBox.x, newBox.y, newBox.width, newBox.height);
    actuallyCropped.add(idx);
  }
  if (actuallyCropped.size === 0) return null;

  const newBytes = await doc.save();
  const newSizes = await extractPDFPageSizes(newBytes);
  if (newSizes.length !== pageCount) return null;

  const newDocBase = buildUpdatedDocumentShell(oldDoc, newBytes, newSizes);

  const actions = new Map<number, CanvasPageAction>();
  for (let idx = 0; idx < pageCount; idx++) {
    const oldRect = pdfPageRect(oldDoc, idx);
    const newRect = pdfPageRect(newDocBase, idx);
    if (actuallyCropped.has(idx)) {
      const cropCanvasRect: Rect = {
        x: oldRect.x + crop.x * oldRect.width,
        y: oldRect.y + crop.y * oldRect.height,
        width: crop.width * oldRect.width,
        height: crop.height * oldRect.height,
      };
      actions.set(idx, {
        kind: 'crop',
        cropCanvasRect,
        dx: newRect.x - cropCanvasRect.x,
        dy: newRect.y - cropCanvasRect.y,
      });
    } else {
      actions.set(idx, {
        kind: 'translate',
        dx: newRect.x - oldRect.x,
        dy: newRect.y - oldRect.y,
      });
    }
  }

  const remappedCanvas = remapCanvasAnnotations(state, oldDoc, actions);

  const textMarkups: PDFTextMarkup[] = [];
  for (const m of oldDoc.textMarkups ?? []) {
    if (!actuallyCropped.has(m.pageIndex)) {
      textMarkups.push(m);
      continue;
    }
    const mappedRects: PDFNormalizedRect[] = [];
    for (const r of m.rects) {
      const remapped = remapNormalizedRectIntoCrop(r, crop);
      if (remapped) mappedRects.push(remapped);
    }
    if (mappedRects.length > 0) {
      textMarkups.push({ ...m, rects: mappedRects });
    }
  }

  const stickyNotes: PDFStickyNote[] = [];
  for (const n of oldDoc.stickyNotes ?? []) {
    if (!actuallyCropped.has(n.pageIndex)) {
      stickyNotes.push(n);
      continue;
    }
    const pt = remapNormalizedPointIntoCrop(n.x, n.y, crop);
    if (pt) {
      stickyNotes.push({ ...n, x: pt.x, y: pt.y });
    }
  }

  const bookmarks: PDFBookmark[] = [...(oldDoc.bookmarks ?? [])];

  const redactions: PDFRedaction[] = [];
  for (const r of oldDoc.redactions ?? []) {
    if (!actuallyCropped.has(r.pageIndex)) {
      redactions.push(r);
      continue;
    }
    const mapped = remapNormalizedRectIntoCrop(r.rect, crop);
    if (mapped) {
      redactions.push({ ...r, rect: mapped });
    }
  }

  const loupes: PDFLoupe[] = [];
  const radiusScaleDenom = Math.max(Math.min(crop.width, crop.height), MIN_NORMALIZED_CROP_FRACTION);
  for (const l of oldDoc.loupes ?? []) {
    if (!actuallyCropped.has(l.pageIndex)) {
      loupes.push(l);
      continue;
    }
    const pt = remapNormalizedPointIntoCrop(l.centerX, l.centerY, crop);
    if (pt) {
      loupes.push({
        ...l,
        centerX: pt.x,
        centerY: pt.y,
        radius: Math.min(Math.max(l.radius / radiusScaleDenom, 0.04), 0.45),
      });
    }
  }

  const newDoc = attachRemappedExtras(newDocBase, {
    textMarkups,
    stickyNotes,
    bookmarks,
    redactions,
    loupes,
  });

  const minCropped = Math.min(...actuallyCropped);
  return {
    pdfDocument: newDoc,
    ...remappedCanvas,
    suggestedPageIndex: clampPDFPageIndex(newDoc, minCropped),
  };
}

// MARK: - Internal Helpers

function buildUpdatedDocumentShell(
  oldDoc: PDFCanvasDocument,
  newBytes: Uint8Array,
  newSizes: PDFPageSize[]
): PDFCanvasDocument {
  // Bytes changed — clear `isUnimported` & `linkedFileName` while preserving formFields & metadata.
  return {
    pdfDataBase64: bytesToBase64(newBytes),
    pageSizes: newSizes,
    pageGap: oldDoc.pageGap,
    scrollMode: oldDoc.scrollMode,
    appearance: oldDoc.appearance,
    ...(oldDoc.textMarkups?.length ? { textMarkups: oldDoc.textMarkups } : {}),
    ...(oldDoc.stickyNotes?.length ? { stickyNotes: oldDoc.stickyNotes } : {}),
    ...(oldDoc.bookmarks?.length ? { bookmarks: oldDoc.bookmarks } : {}),
    ...(oldDoc.redactions?.length ? { redactions: oldDoc.redactions } : {}),
    ...(oldDoc.loupes?.length ? { loupes: oldDoc.loupes } : {}),
    ...(oldDoc.formFields?.length ? { formFields: oldDoc.formFields } : {}),
    ...(oldDoc.metadata ? { metadata: oldDoc.metadata } : {}),
  };
}

function attachRemappedExtras(
  baseDoc: PDFCanvasDocument,
  extras: {
    textMarkups: PDFTextMarkup[];
    stickyNotes: PDFStickyNote[];
    bookmarks: PDFBookmark[];
    redactions: PDFRedaction[];
    loupes: PDFLoupe[];
  }
): PDFCanvasDocument {
  const out: PDFCanvasDocument = {
    pdfDataBase64: baseDoc.pdfDataBase64,
    pageSizes: baseDoc.pageSizes,
    pageGap: baseDoc.pageGap,
    scrollMode: baseDoc.scrollMode,
    appearance: baseDoc.appearance,
    ...(baseDoc.formFields?.length ? { formFields: baseDoc.formFields } : {}),
    ...(baseDoc.metadata ? { metadata: baseDoc.metadata } : {}),
  };
  if (extras.textMarkups.length > 0) out.textMarkups = extras.textMarkups;
  if (extras.stickyNotes.length > 0) out.stickyNotes = extras.stickyNotes;
  if (extras.bookmarks.length > 0) out.bookmarks = extras.bookmarks;
  if (extras.redactions.length > 0) out.redactions = extras.redactions;
  if (extras.loupes.length > 0) out.loupes = extras.loupes;
  return out;
}

function buildTranslationActions(
  oldDoc: PDFCanvasDocument,
  newDoc: PDFCanvasDocument,
  oldToNew: Map<number, number>
): Map<number, CanvasPageAction> {
  const actions = new Map<number, CanvasPageAction>();
  for (const [oldIdx, newIdx] of oldToNew.entries()) {
    const oldRect = pdfPageRect(oldDoc, oldIdx);
    const newRect = pdfPageRect(newDoc, newIdx);
    actions.set(oldIdx, {
      kind: 'translate',
      dx: newRect.x - oldRect.x,
      dy: newRect.y - oldRect.y,
    });
  }
  return actions;
}

function remapExtrasByIndexMap(
  oldDoc: PDFCanvasDocument,
  baseNewDoc: PDFCanvasDocument,
  oldToNew: Map<number, number>
): PDFCanvasDocument {
  const textMarkups: PDFTextMarkup[] = [];
  for (const m of oldDoc.textMarkups ?? []) {
    const mapped = oldToNew.get(m.pageIndex);
    if (mapped !== undefined) textMarkups.push({ ...m, pageIndex: mapped });
  }
  const stickyNotes: PDFStickyNote[] = [];
  for (const n of oldDoc.stickyNotes ?? []) {
    const mapped = oldToNew.get(n.pageIndex);
    if (mapped !== undefined) stickyNotes.push({ ...n, pageIndex: mapped });
  }
  const bookmarks: PDFBookmark[] = [];
  for (const b of oldDoc.bookmarks ?? []) {
    const mapped = oldToNew.get(b.pageIndex);
    if (mapped !== undefined) bookmarks.push({ ...b, pageIndex: mapped });
  }
  const redactions: PDFRedaction[] = [];
  for (const r of oldDoc.redactions ?? []) {
    const mapped = oldToNew.get(r.pageIndex);
    if (mapped !== undefined) redactions.push({ ...r, pageIndex: mapped });
  }
  const loupes: PDFLoupe[] = [];
  for (const l of oldDoc.loupes ?? []) {
    const mapped = oldToNew.get(l.pageIndex);
    if (mapped !== undefined) loupes.push({ ...l, pageIndex: mapped });
  }

  return attachRemappedExtras(baseNewDoc, {
    textMarkups,
    stickyNotes,
    bookmarks,
    redactions,
    loupes,
  });
}

function shouldKeepBounds(action: CanvasPageAction, bounds: Rect): boolean {
  if (action.kind !== 'crop') return true;
  return rectsIntersect(bounds, action.cropCanvasRect);
}

function transformCanvasPoint(action: CanvasPageAction, p: Point): Point {
  if (action.kind === 'rotate90') {
    const dx = p.x - action.oldCenter.x;
    const dy = p.y - action.oldCenter.y;
    if (action.clockwise) {
      return { x: action.newCenter.x - dy, y: action.newCenter.y + dx };
    }
    return { x: action.newCenter.x + dy, y: action.newCenter.y - dx };
  }
  return { x: p.x + action.dx, y: p.y + action.dy };
}

function remapCanvasAnnotations(
  state: PDFEditableState,
  oldDoc: PDFCanvasDocument,
  actions: Map<number, CanvasPageAction>
): RemappedCanvasAnnotations {
  // 1. Strokes
  const strokes: Stroke[] = [];
  for (const stroke of state.strokes) {
    const bounds = strokeBounds(stroke);
    if (!bounds) continue;
    const owner = pdfOwningPageIndex(oldDoc, bounds);
    if (owner === null) continue;
    const action = actions.get(owner);
    if (!action || !shouldKeepBounds(action, bounds)) continue;
    strokes.push({
      ...stroke,
      points: stroke.points.map((p) => transformCanvasPoint(action, p)),
    });
  }

  // 2. Placed Images
  const placedImages: PlacedImage[] = [];
  for (const img of state.placedImages) {
    const bounds = imageRotatedBoundingBox(img);
    const owner = pdfOwningPageIndex(oldDoc, bounds);
    if (owner === null) continue;
    const action = actions.get(owner);
    if (!action || !shouldKeepBounds(action, bounds)) continue;
    const oldCenter = imageCenter(img);
    const newCenter = transformCanvasPoint(action, oldCenter);
    const newRot =
      action.kind === 'rotate90'
        ? normalizeAngle((img.rotation || 0) + action.angleDelta)
        : img.rotation;
    placedImages.push({
      ...img,
      position: {
        x: newCenter.x - img.size.width / 2,
        y: newCenter.y - img.size.height / 2,
      },
      rotation: newRot,
    });
  }

  // 3. Fills
  const fills: FillShape[] = [];
  for (const fill of state.fills) {
    const bounds = fillBoundingBox(fill);
    if (!bounds) continue;
    const owner = pdfOwningPageIndex(oldDoc, bounds);
    if (owner === null) continue;
    const action = actions.get(owner);
    if (!action || !shouldKeepBounds(action, bounds)) continue;
    fills.push({
      ...fill,
      contours: fill.contours.map((loop) =>
        loop.map((p) => transformCanvasPoint(action, p))
      ),
    });
  }

  // 4. Shapes
  let shapes: CanvasShape[] = [];
  for (const shape of state.shapes) {
    const bounds = shapeRotatedBoundingBox(shape);
    const owner = pdfOwningPageIndex(oldDoc, bounds);
    if (owner === null) continue;
    const action = actions.get(owner);
    if (!action || !shouldKeepBounds(action, bounds)) continue;

    if (isLineLikeShape(shape.kind)) {
      shapes.push({
        ...shape,
        start: transformCanvasPoint(action, shape.start),
        end: transformCanvasPoint(action, shape.end),
      });
    } else {
      const oldCenter = shapeCenter(shape);
      const newCenter = transformCanvasPoint(action, oldCenter);
      const shiftX = newCenter.x - oldCenter.x;
      const shiftY = newCenter.y - oldCenter.y;
      const newRot =
        action.kind === 'rotate90'
          ? normalizeAngle((shape.rotation || 0) + action.angleDelta)
          : shape.rotation;
      shapes.push({
        ...shape,
        start: { x: shape.start.x + shiftX, y: shape.start.y + shiftY },
        end: { x: shape.end.x + shiftX, y: shape.end.y + shiftY },
        rotation: newRot,
      });
    }
  }

  // Clean up dangling connector bindings if any shapes were removed (deleted/cropped pages)
  if (shapes.length < state.shapes.length) {
    const survivingIds = new Set(shapes.map((s) => s.id));
    shapes = shapes.map((sh) => {
      const dropStart = sh.startBinding && !survivingIds.has(sh.startBinding.shapeId);
      const dropEnd = sh.endBinding && !survivingIds.has(sh.endBinding.shapeId);
      if (!dropStart && !dropEnd) return sh;
      return {
        ...sh,
        ...(dropStart ? { startBinding: null } : {}),
        ...(dropEnd ? { endBinding: null } : {}),
      };
    });
  }

  // 5. Text Labels
  const textLabels: TextLabel[] = [];
  for (const label of state.textLabels) {
    const bounds = textLabelRotatedBoundingBox(label);
    const owner = pdfOwningPageIndex(oldDoc, bounds);
    if (owner === null) continue;
    const action = actions.get(owner);
    if (!action || !shouldKeepBounds(action, bounds)) continue;
    const sz = textLabelSize(label);
    const oldCenter: Point = {
      x: label.position.x + sz.width / 2,
      y: label.position.y + sz.height / 2,
    };
    const newCenter = transformCanvasPoint(action, oldCenter);
    const newRot =
      action.kind === 'rotate90'
        ? normalizeAngle((label.rotation || 0) + action.angleDelta)
        : label.rotation;
    textLabels.push({
      ...label,
      position: {
        x: newCenter.x - sz.width / 2,
        y: newCenter.y - sz.height / 2,
      },
      rotation: newRot,
    });
  }

  return { strokes, placedImages, fills, shapes, textLabels };
}

function rotateNormalizedPoint(x: number, y: number, clockwise: boolean): Point {
  return clockwise ? { x: 1 - y, y: x } : { x: y, y: 1 - x };
}

function rotateNormalizedRect(rect: PDFNormalizedRect, clockwise: boolean): PDFNormalizedRect {
  if (clockwise) {
    return {
      x: 1 - (rect.y + rect.height),
      y: rect.x,
      width: rect.height,
      height: rect.width,
    };
  }
  return {
    x: rect.y,
    y: 1 - (rect.x + rect.width),
    width: rect.height,
    height: rect.width,
  };
}

function clampNormalizedCropRect(rect: PDFNormalizedRect): PDFNormalizedRect {
  const minF = MIN_NORMALIZED_CROP_FRACTION;
  const x = Math.min(Math.max(rect.x, 0), 1 - minF);
  const y = Math.min(Math.max(rect.y, 0), 1 - minF);
  const width = Math.min(Math.max(rect.width, minF), 1 - x);
  const height = Math.min(Math.max(rect.height, minF), 1 - y);
  return { x, y, width, height };
}

/**
 * Maps a displayed top-left normalized crop rect `[0..1]` into unrotated PDF user space (Y-up)
 * relative to `baseBox`, matching `PDFPageEditor.swift` identically for all 4 PDF `/Rotate` angles.
 */
function computeUnrotatedCropBox(
  baseBox: { x: number; y: number; width: number; height: number },
  rotationDegrees: number,
  crop: PDFNormalizedRect
): { x: number; y: number; width: number; height: number } {
  const { x: cx, y: cy, width: cw, height: ch } = baseBox;
  const { x: rx, y: ry, width: rw, height: rh } = crop;

  switch (rotationDegrees) {
    case 90:
      return {
        x: cx + ry * cw,
        y: cy + rx * ch,
        width: rh * cw,
        height: rw * ch,
      };
    case 180:
      return {
        x: cx + (1 - rx - rw) * cw,
        y: cy + ry * ch,
        width: rw * cw,
        height: rh * ch,
      };
    case 270:
      return {
        x: cx + (1 - ry - rh) * cw,
        y: cy + (1 - rx - rw) * ch,
        width: rh * cw,
        height: rw * ch,
      };
    default: // 0°
      return {
        x: cx + rx * cw,
        y: cy + (1 - ry - rh) * ch,
        width: rw * cw,
        height: rh * ch,
      };
  }
}

function remapNormalizedRectIntoCrop(
  rect: PDFNormalizedRect,
  crop: PDFNormalizedRect
): PDFNormalizedRect | null {
  const ix0 = Math.max(rect.x, crop.x);
  const iy0 = Math.max(rect.y, crop.y);
  const ix1 = Math.min(rect.x + rect.width, crop.x + crop.width);
  const iy1 = Math.min(rect.y + rect.height, crop.y + crop.height);
  if (ix1 <= ix0 + 1e-6 || iy1 <= iy0 + 1e-6) return null;
  return {
    x: (ix0 - crop.x) / crop.width,
    y: (iy0 - crop.y) / crop.height,
    width: (ix1 - ix0) / crop.width,
    height: (iy1 - iy0) / crop.height,
  };
}

function remapNormalizedPointIntoCrop(
  x: number,
  y: number,
  crop: PDFNormalizedRect
): Point | null {
  if (x < crop.x || x > crop.x + crop.width || y < crop.y || y > crop.y + crop.height) {
    return null;
  }
  return {
    x: (x - crop.x) / crop.width,
    y: (y - crop.y) / crop.height,
  };
}

function copyPDFDocumentMetadata(src: PDFDocument, dst: PDFDocument): void {
  try {
    const title = src.getTitle();
    if (title) dst.setTitle(title);
    const author = src.getAuthor();
    if (author) dst.setAuthor(author);
    const subject = src.getSubject();
    if (subject) dst.setSubject(subject);
    const keywords = src.getKeywords();
    if (keywords) dst.setKeywords(keywords.split(/[,\s]+/).filter(Boolean));
  } catch {
    // Ignore unreadable source metadata fields
  }
}
