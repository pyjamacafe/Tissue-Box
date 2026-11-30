import CoreGraphics
import Foundation

/// Full canvas state snapshot captured for undo/redo.
struct CanvasSnapshot {
    let strokes: [Stroke]
    let placedImages: [PlacedImage]
    let fills: [FillShape]
    let shapes: [CanvasShape]
    let textLabels: [TextLabel]
    let selectedStrokeIds: Set<UUID>
    let selectedImageIds: Set<UUID>
    let selectedFillIds: Set<UUID>
    let selectedShapeIds: Set<UUID>
    let selectedTextIds: Set<UUID>
    let selectionBoundary: [CGPoint]
    let pdfTextMarkups: [PDFTextMarkup]
    let pdfStickyNotes: [PDFStickyNote]
    let pdfRedactions: [PDFRedaction]
    let pdfLoupes: [PDFLoupe]

    init(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        selectedStrokeIds: Set<UUID>,
        selectedImageIds: Set<UUID>,
        selectedFillIds: Set<UUID> = [],
        selectedShapeIds: Set<UUID> = [],
        selectedTextIds: Set<UUID> = [],
        selectionBoundary: [CGPoint],
        pdfTextMarkups: [PDFTextMarkup] = [],
        pdfStickyNotes: [PDFStickyNote] = [],
        pdfRedactions: [PDFRedaction] = [],
        pdfLoupes: [PDFLoupe] = []
    ) {
        self.strokes = strokes
        self.placedImages = placedImages
        self.fills = fills
        self.shapes = shapes
        self.textLabels = textLabels
        self.selectedStrokeIds = selectedStrokeIds
        self.selectedImageIds = selectedImageIds
        self.selectedFillIds = selectedFillIds
        self.selectedShapeIds = selectedShapeIds
        self.selectedTextIds = selectedTextIds
        self.selectionBoundary = selectionBoundary
        self.pdfTextMarkups = pdfTextMarkups
        self.pdfStickyNotes = pdfStickyNotes
        self.pdfRedactions = pdfRedactions
        self.pdfLoupes = pdfLoupes
    }
}

/// Bounded undo/redo stack for canvas mutations.
struct CanvasHistory {
    let maxSnapshots: Int
    private(set) var undoStack: [CanvasSnapshot] = []
    private(set) var redoStack: [CanvasSnapshot] = []

    init(maxSnapshots: Int = 100) {
        self.maxSnapshots = max(1, maxSnapshots)
    }

    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }

    mutating func push(_ snapshot: CanvasSnapshot) {
        undoStack.append(snapshot)
        if undoStack.count > maxSnapshots {
            undoStack.removeFirst(undoStack.count - maxSnapshots)
        }
        redoStack.removeAll()
    }

    mutating func undo(current: CanvasSnapshot) -> CanvasSnapshot? {
        guard let previous = undoStack.popLast() else { return nil }
        redoStack.append(current)
        return previous
    }

    mutating func redo(current: CanvasSnapshot) -> CanvasSnapshot? {
        guard let next = redoStack.popLast() else { return nil }
        undoStack.append(current)
        if undoStack.count > maxSnapshots {
            undoStack.removeFirst(undoStack.count - maxSnapshots)
        }
        return next
    }

    mutating func mapSnapshots(_ transform: (CanvasSnapshot) -> CanvasSnapshot) {
        undoStack = undoStack.map(transform)
        redoStack = redoStack.map(transform)
    }

    mutating func clear() {
        undoStack.removeAll()
        redoStack.removeAll()
    }
}
