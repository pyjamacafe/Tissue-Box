import {
  generateId,
  type CodableColor,
  type Point,
  type SavedSignature,
  type Stroke,
} from '../types/model';

export const SIGNATURES_STORAGE_KEY = 'tissuebox.signatures.v1';

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidSignature(value: unknown): value is SavedSignature {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || typeof v.name !== 'string') return false;
  if (typeof v.aspectRatio !== 'number' || !Number.isFinite(v.aspectRatio)) return false;
  if (!Array.isArray(v.strokes)) return false;
  return true;
}

export function loadSavedSignatures(): SavedSignature[] {
  const storage = getSafeStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SIGNATURES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidSignature);
  } catch {
    return [];
  }
}

export function persistSavedSignatures(signatures: SavedSignature[]): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(SIGNATURES_STORAGE_KEY, JSON.stringify(signatures));
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

/**
 * Normalizes raw drawn polylines into width `[0..1]` and height `[0..1/aspectRatio]`.
 * Preserves 1-point dots (e.g., over "i" / "j") as tiny 2-point marks.
 */
export function normalizeSignatureStrokes(
  rawStrokes: Point[][],
  name?: string
): SavedSignature | null {
  const cleaned: Point[][] = [];
  for (const stroke of rawStrokes) {
    if (!Array.isArray(stroke) || stroke.length === 0) continue;
    if (stroke.length >= 2) {
      cleaned.push(stroke);
    } else {
      const p = stroke[0];
      cleaned.push([p, { x: p.x + 0.5, y: p.y + 0.5 }]);
    }
  }
  if (cleaned.length === 0) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let totalPoints = 0;

  for (const poly of cleaned) {
    for (const p of poly) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      totalPoints += 1;
    }
  }

  const spanW = Math.max(0, maxX - minX);
  const spanH = Math.max(0, maxY - minY);
  if (totalPoints < 2 || (spanW < 2 && spanH < 2)) return null;

  const safeSpanH = Math.max(spanH, 1);
  const effectiveW = Math.max(spanW, safeSpanH * 0.25, 1);
  const aspectRatio = Math.min(Math.max(effectiveW / safeSpanH, 0.25), 12);
  const xOffset = (effectiveW - spanW) * 0.5;

  const normalized: Point[][] = cleaned.map((poly) =>
    poly.map((p) => ({
      x: (p.x - minX + xOffset) / effectiveW,
      y: (p.y - minY) / effectiveW,
    }))
  );

  const trimmedName = (name ?? '').trim();
  return {
    id: generateId(),
    name: trimmedName || 'Signature',
    strokes: normalized,
    aspectRatio,
    createdAt: Date.now(),
  };
}

export function saveSignature(rawStrokes: Point[][], name?: string): SavedSignature | null {
  const sig = normalizeSignatureStrokes(rawStrokes, name);
  if (!sig) return null;
  const existing = loadSavedSignatures().filter((item) => item.id !== sig.id);
  const next = [sig, ...existing];
  persistSavedSignatures(next);
  return sig;
}

export function deleteSavedSignature(id: string): SavedSignature[] {
  const next = loadSavedSignatures().filter((item) => item.id !== id);
  persistSavedSignatures(next);
  return next;
}

/**
 * Stamps a saved signature as smooth vector canvas `Stroke` objects centered at `center`.
 */
export function signatureToCanvasStrokes(
  sig: SavedSignature,
  center: Point,
  targetWidth: number,
  color: CodableColor,
  lineWidth?: number
): Stroke[] {
  const safeWidth = Math.max(targetWidth, 16);
  const safeAspect = Math.max(sig.aspectRatio || 2.5, 0.25);
  const targetHeight = safeWidth / safeAspect;
  const originX = center.x - safeWidth * 0.5;
  const originY = center.y - targetHeight * 0.5;
  const resolvedLineWidth = lineWidth ?? Math.min(Math.max(safeWidth * 0.015, 1.5), 4.5);

  const result: Stroke[] = [];
  for (const poly of sig.strokes) {
    if (!Array.isArray(poly) || poly.length < 2) continue;
    const points: Point[] = poly.map((pt) => ({
      x: originX + pt.x * safeWidth,
      y: originY + pt.y * safeWidth,
    }));
    result.push({
      id: generateId(),
      points,
      color: { ...color },
      lineWidth: resolvedLineWidth,
      isEraser: false,
      presetIndex: -1,
      isCatmullRom: true,
      isSharpie: false,
    });
  }
  return result;
}
