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
    let pdfFormFields: [PDFStoredFormField]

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
        pdfLoupes: [PDFLoupe] = [],
        pdfFormFields: [PDFStoredFormField] = []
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
        self.pdfFormFields = pdfFormFields
    }
}

/// Bounded undo/redo stack for canvas mutations (enforces both snapshot count and retained byte caps).
struct CanvasHistory {
    let maxSnapshots: Int
    let maxRetainedBytes: Int
    let minRetainedSnapshots: Int
    private(set) var undoStack: [CanvasSnapshot] = []
    private(set) var redoStack: [CanvasSnapshot] = []

    init(
        maxSnapshots: Int = 100,
        maxRetainedBytes: Int = .max,
        minRetainedSnapshots: Int = 5
    ) {
        self.maxSnapshots = max(1, maxSnapshots)
        self.maxRetainedBytes = max(1, maxRetainedBytes)
        self.minRetainedSnapshots = min(max(1, minRetainedSnapshots), self.maxSnapshots)
    }

    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }

    /// Estimates heap bytes pinned uniquely by `undoStack` (deduplicating shared `PlacedImage` blobs
    /// across snapshots so untouched images aren't double-counted, while deleted images still count).
    var estimatedUndoBytes: Int {
        var total = 0
        var seenImageIds = Set<UUID>()
        for snap in undoStack {
            total += Self.estimatedNonImageBytes(for: snap)
            for img in snap.placedImages {
                total += 128
                if seenImageIds.insert(img.id).inserted {
                    total += img.imageData.count
                }
            }
        }
        return total
    }

    private static func estimatedNonImageBytes(for snap: CanvasSnapshot) -> Int {
        var bytes = 256
        for stroke in snap.strokes {
            bytes += 96 + stroke.points.count * 16
        }
        for fill in snap.fills {
            bytes += 96
            for contour in fill.contours {
                bytes += 24 + contour.count * 16
            }
        }
        bytes += snap.shapes.count * 160
        bytes += snap.textLabels.count * 192
        bytes += snap.selectionBoundary.count * 16
        bytes += (snap.selectedStrokeIds.count + snap.selectedImageIds.count + snap.selectedFillIds.count + snap.selectedShapeIds.count + snap.selectedTextIds.count) * 24
        bytes += snap.pdfTextMarkups.count * 192
        bytes += snap.pdfStickyNotes.count * 192
        bytes += snap.pdfRedactions.count * 96
        bytes += snap.pdfLoupes.count * 96
        return bytes
    }

    private mutating func enforceLimits() {
        if undoStack.count > maxSnapshots {
            undoStack.removeFirst(undoStack.count - maxSnapshots)
        }
        guard maxRetainedBytes < Int.max, undoStack.count > minRetainedSnapshots else { return }
        while undoStack.count > minRetainedSnapshots && estimatedUndoBytes > maxRetainedBytes {
            undoStack.removeFirst()
        }
    }

    mutating func push(_ snapshot: CanvasSnapshot) {
        undoStack.append(snapshot)
        redoStack.removeAll()
        enforceLimits()
    }

    mutating func undo(current: CanvasSnapshot) -> CanvasSnapshot? {
        guard let previous = undoStack.popLast() else { return nil }
        redoStack.append(current)
        return previous
    }

    mutating func redo(current: CanvasSnapshot) -> CanvasSnapshot? {
        guard let next = redoStack.popLast() else { return nil }
        undoStack.append(current)
        enforceLimits()
        return next
    }

    mutating func mapSnapshots(_ transform: (CanvasSnapshot) -> CanvasSnapshot) {
        undoStack = undoStack.map(transform)
        redoStack = redoStack.map(transform)
    }

    /// Trims undo history to `keepCount` most recent entries and clears redo history under OS memory pressure.
    mutating func trimForMemoryPressure(keepCount: Int) {
        let clampedKeep = max(0, keepCount)
        if undoStack.count > clampedKeep {
            undoStack.removeFirst(undoStack.count - clampedKeep)
        }
        redoStack.removeAll(keepingCapacity: false)
    }

    mutating func clear() {
        undoStack.removeAll()
        redoStack.removeAll()
    }
}
