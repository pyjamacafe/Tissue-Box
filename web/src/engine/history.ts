import type {
  CanvasShape,
  FillShape,
  PDFLoupe,
  PDFRedaction,
  PDFStickyNote,
  PDFStoredFormField,
  PDFTextMarkup,
  PlacedImage,
  Point,
  Stroke,
  TextLabel,
} from '../types/model';

export interface CanvasSnapshot {
  strokes: Stroke[];
  placedImages: PlacedImage[];
  fills: FillShape[];
  shapes?: CanvasShape[];
  textLabels?: TextLabel[];
  selectedStrokeIds: string[];
  selectedImageIds: string[];
  selectedFillIds: string[];
  selectedShapeIds?: string[];
  selectedTextIds?: string[];
  selectionBoundary: Point[];
  pdfTextMarkups?: PDFTextMarkup[];
  pdfStickyNotes?: PDFStickyNote[];
  pdfRedactions?: PDFRedaction[];
  pdfLoupes?: PDFLoupe[];
  pdfFormFields?: PDFStoredFormField[];
}

export class CanvasHistory {
  readonly maxSnapshots: number;
  private undoStack: CanvasSnapshot[] = [];
  private redoStack: CanvasSnapshot[] = [];

  constructor(maxSnapshots = 100) {
    this.maxSnapshots = Math.max(1, maxSnapshots);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  record(snapshot: CanvasSnapshot): void {
    this.undoStack.push(shallowCopySnapshot(snapshot));
    if (this.undoStack.length > this.maxSnapshots) {
      this.undoStack.splice(0, this.undoStack.length - this.maxSnapshots);
    }
    this.redoStack = [];
  }

  undo(current: CanvasSnapshot): CanvasSnapshot | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(shallowCopySnapshot(current));
    if (this.redoStack.length > this.maxSnapshots) {
      this.redoStack.splice(0, this.redoStack.length - this.maxSnapshots);
    }
    return prev;
  }

  redo(current: CanvasSnapshot): CanvasSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(shallowCopySnapshot(current));
    if (this.undoStack.length > this.maxSnapshots) {
      this.undoStack.splice(0, this.undoStack.length - this.maxSnapshots);
    }
    return next;
  }

  mapSnapshots(transform: (snapshot: CanvasSnapshot) => CanvasSnapshot): void {
    this.undoStack = this.undoStack.map((snap) => shallowCopySnapshot(transform(snap)));
    this.redoStack = this.redoStack.map((snap) => shallowCopySnapshot(transform(snap)));
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}

/**
 * Creates a structurally-shared snapshot copy: top-level collection arrays are shallow-copied
 * to isolate stack entries from array mutations while sharing immutable committed entity objects
 * (strokes, fills, placed images, shapes, text labels, and PDF overlays) by reference.
 */
function shallowCopySnapshot(s: CanvasSnapshot): CanvasSnapshot {
  return {
    strokes: [...s.strokes],
    placedImages: [...s.placedImages],
    fills: [...s.fills],
    shapes: [...(s.shapes ?? [])],
    textLabels: [...(s.textLabels ?? [])],
    selectedStrokeIds: [...s.selectedStrokeIds],
    selectedImageIds: [...s.selectedImageIds],
    selectedFillIds: [...s.selectedFillIds],
    selectedShapeIds: [...(s.selectedShapeIds ?? [])],
    selectedTextIds: [...(s.selectedTextIds ?? [])],
    selectionBoundary: [...s.selectionBoundary],
    pdfTextMarkups: s.pdfTextMarkups !== undefined ? [...s.pdfTextMarkups] : undefined,
    pdfStickyNotes: s.pdfStickyNotes !== undefined ? [...s.pdfStickyNotes] : undefined,
    pdfRedactions: s.pdfRedactions !== undefined ? [...s.pdfRedactions] : undefined,
    pdfLoupes: s.pdfLoupes !== undefined ? [...s.pdfLoupes] : undefined,
  };
}
