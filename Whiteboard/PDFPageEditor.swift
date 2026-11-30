import CoreGraphics
import Foundation
import PDFKit

/// Snapshot of a PDF-backed board's editable state passed into `PDFPageEditor` operations.
nonisolated struct PDFEditableState: Sendable {
    var pdfDocument: PDFCanvasDocument
    var strokes: [Stroke]
    var placedImages: [PlacedImage]
    var fills: [FillShape]
    var shapes: [CanvasShape]
    var textLabels: [TextLabel]

    init(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape],
        shapes: [CanvasShape],
        textLabels: [TextLabel]
    ) {
        self.pdfDocument = pdfDocument
        self.strokes = strokes
        self.placedImages = placedImages
        self.fills = fills
        self.shapes = shapes
        self.textLabels = textLabels
    }
}

/// Deterministic output of a PDF page management operation with updated PDF bytes,
/// refreshed page geometry, and fully remapped canvas & normalized annotations.
nonisolated struct PDFPageEditResult: Sendable {
    let pdfDocument: PDFCanvasDocument
    let strokes: [Stroke]
    let placedImages: [PlacedImage]
    let fills: [FillShape]
    let shapes: [CanvasShape]
    let textLabels: [TextLabel]
    let suggestedPageIndex: Int

    init(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape],
        shapes: [CanvasShape],
        textLabels: [TextLabel],
        suggestedPageIndex: Int
    ) {
        self.pdfDocument = pdfDocument
        self.strokes = strokes
        self.placedImages = placedImages
        self.fills = fills
        self.shapes = shapes
        self.textLabels = textLabels
        self.suggestedPageIndex = suggestedPageIndex
    }
}

/// Pure, thread-safe PDF page management & editing engine shared across macOS and iPadOS.
/// Supports rotate, delete, reorder, insert blank page, merge PDF, extract/split pages,
/// and non-destructive CropBox cropping — while deterministically remapping every canvas
/// annotation (`Stroke`, `PlacedImage`, `FillShape`, `CanvasShape`, `TextLabel`) and every
/// normalized PDF extra (`PDFTextMarkup`, `PDFStickyNote`, `PDFBookmark`, `PDFRedaction`, `PDFLoupe`).
nonisolated enum PDFPageEditor {

    /// Standard US Letter fallback size in PDF points (8.5 × 11 in @ 72 dpi).
    static let defaultBlankPageSize = CGSize(width: 612, height: 792)

    /// Minimum normalized crop width/height (5% of page dimension).
    private static let minNormalizedCropFraction: Double = 0.05

    /// Minimum resulting physical crop dimension in PDF points.
    private static let minPhysicalCropPoints: CGFloat = 12.0

    // MARK: - 1. Rotate Pages

    /// Rotates the specified pages by 90° clockwise (`clockwise == true`) or counter-clockwise,
    /// updating PDF page rotation metadata, recomputing layout rects, rotating annotations on
    /// rotated pages, and translating annotations on non-rotated pages whose origins shifted.
    static func rotatePages(
        _ indices: Set<Int>,
        clockwise: Bool,
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 0, !oldDoc.pdfData.isEmpty else { return nil }

        let validIndices = Set(indices.filter { $0 >= 0 && $0 < pageCount })
        guard !validIndices.isEmpty else { return nil }

        guard let kitDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              kitDoc.pageCount == pageCount else {
            return nil
        }

        let deltaDegrees = clockwise ? 90 : 270
        for idx in validIndices {
            guard let page = kitDoc.page(at: idx) else { continue }
            let current = ((page.rotation % 360) + 360) % 360
            page.rotation = (current + deltaDegrees) % 360
        }

        guard let newData = kitDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == pageCount else {
            return nil
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)
        let angleDelta: Double = clockwise ? (.pi / 2.0) : (-.pi / 2.0)

        // Build per-page canvas transform actions (rotate for target pages, translate for all others).
        var pageActions: [Int: CanvasPageAction] = [:]
        pageActions.reserveCapacity(pageCount)
        for idx in 0..<pageCount {
            let oldRect = oldDoc.pageRect(at: idx)
            let newRect = newDocBase.pageRect(at: idx)
            if validIndices.contains(idx) {
                pageActions[idx] = .rotate90(
                    oldCenter: CGPoint(x: oldRect.midX, y: oldRect.midY),
                    newCenter: CGPoint(x: newRect.midX, y: newRect.midY),
                    clockwise: clockwise,
                    angleDelta: angleDelta
                )
            } else {
                pageActions[idx] = .translate(
                    dx: newRect.minX - oldRect.minX,
                    dy: newRect.minY - oldRect.minY
                )
            }
        }

        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )

        var newDoc = newDocBase
        newDoc.textMarkups = oldDoc.textMarkups.map { markup in
            guard validIndices.contains(markup.pageIndex) else { return markup }
            var copy = markup
            copy.rects = markup.rects.map { rotateNormalizedRect($0, clockwise: clockwise) }
            return copy
        }
        newDoc.stickyNotes = oldDoc.stickyNotes.map { note in
            guard validIndices.contains(note.pageIndex) else { return note }
            var copy = note
            let pt = rotateNormalizedPoint(x: note.x, y: note.y, clockwise: clockwise)
            copy.x = pt.x
            copy.y = pt.y
            return copy
        }
        newDoc.bookmarks = oldDoc.bookmarks
        newDoc.redactions = oldDoc.redactions.map { redaction in
            guard validIndices.contains(redaction.pageIndex) else { return redaction }
            var copy = redaction
            copy.rect = rotateNormalizedRect(redaction.rect, clockwise: clockwise)
            return copy
        }
        newDoc.loupes = oldDoc.loupes.map { loupe in
            guard validIndices.contains(loupe.pageIndex) else { return loupe }
            var copy = loupe
            let pt = rotateNormalizedPoint(x: loupe.centerX, y: loupe.centerY, clockwise: clockwise)
            copy.centerX = pt.x
            copy.centerY = pt.y
            return copy
        }

        let suggested = newDoc.clampedPageIndex(validIndices.min() ?? 0)
        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: suggested
        )
    }

    // MARK: - 2. Delete Pages

    /// Deletes the specified pages (refusing to delete every page — at least 1 page must survive).
    /// Drops annotations/extras belonging to deleted pages and shifts surviving annotations to their new rects.
    static func deletePages(
        _ indices: Set<Int>,
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 1, !oldDoc.pdfData.isEmpty else { return nil }

        let validIndices = Set(indices.filter { $0 >= 0 && $0 < pageCount })
        guard !validIndices.isEmpty, validIndices.count < pageCount else { return nil }

        guard let kitDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              kitDoc.pageCount == pageCount else {
            return nil
        }

        for idx in validIndices.sorted(by: >) {
            kitDoc.removePage(at: idx)
        }

        let expectedCount = pageCount - validIndices.count
        guard let newData = kitDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == expectedCount else {
            return nil
        }

        var oldToNew: [Int: Int] = [:]
        oldToNew.reserveCapacity(expectedCount)
        var nextIdx = 0
        for oldIdx in 0..<pageCount where !validIndices.contains(oldIdx) {
            oldToNew[oldIdx] = nextIdx
            nextIdx += 1
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)
        let pageActions = translationActions(oldDoc: oldDoc, newDoc: newDocBase, oldToNew: oldToNew)
        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )
        let newDoc = remapExtrasByIndexMap(oldDoc: oldDoc, baseNewDoc: newDocBase, oldToNew: oldToNew)

        let suggested = newDoc.clampedPageIndex(validIndices.min() ?? 0)
        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: suggested
        )
    }

    // MARK: - 3. Reorder Pages

    /// Reorders PDF pages according to `newOrder` (where `newOrder[newIndex] == oldIndex`).
    /// Validates `newOrder` is a strict permutation of `0..<pageCount`.
    static func reorderPages(
        newOrder: [Int],
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 1, !oldDoc.pdfData.isEmpty else { return nil }
        guard newOrder.count == pageCount else { return nil }

        var seen = Set<Int>()
        seen.reserveCapacity(pageCount)
        var isIdentity = true
        for (newIdx, oldIdx) in newOrder.enumerated() {
            guard oldIdx >= 0, oldIdx < pageCount, seen.insert(oldIdx).inserted else {
                return nil
            }
            if oldIdx != newIdx {
                isIdentity = false
            }
        }
        guard !isIdentity else { return nil }

        guard let srcDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              srcDoc.pageCount == pageCount else {
            return nil
        }

        let sourcePages = (0..<pageCount).compactMap { srcDoc.page(at: $0) }
        guard sourcePages.count == pageCount else { return nil }

        let dstDoc = PDFKit.PDFDocument()
        if let attrs = srcDoc.documentAttributes {
            dstDoc.documentAttributes = attrs
        }
        for (newIdx, oldIdx) in newOrder.enumerated() {
            dstDoc.insert(sourcePages[oldIdx], at: newIdx)
        }

        guard let newData = dstDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == pageCount else {
            return nil
        }

        var oldToNew: [Int: Int] = [:]
        oldToNew.reserveCapacity(pageCount)
        for (newIdx, oldIdx) in newOrder.enumerated() {
            oldToNew[oldIdx] = newIdx
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)
        let pageActions = translationActions(oldDoc: oldDoc, newDoc: newDocBase, oldToNew: oldToNew)
        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )
        let newDoc = remapExtrasByIndexMap(oldDoc: oldDoc, baseNewDoc: newDocBase, oldToNew: oldToNew)

        let firstMoved = newOrder.enumerated().first(where: { $0.offset != $0.element })?.offset ?? 0
        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: newDoc.clampedPageIndex(firstMoved)
        )
    }

    // MARK: - 4. Insert Blank Page

    /// Creates a crisp vector blank white PDF page via `CGContext` (defaulting to adjacent page size
    /// or US Letter `612×792`) and inserts it at `insertIndex`, shifting downstream indices & annotations.
    static func insertBlankPage(
        at insertIndex: Int,
        size: CGSize? = nil,
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 0, !oldDoc.pdfData.isEmpty else { return nil }

        let clampedIndex = min(max(insertIndex, 0), pageCount)
        let resolvedSize: CGSize = {
            if let explicit = size, explicit.width > 0, explicit.height > 0 {
                return CGSize(width: max(36, explicit.width), height: max(36, explicit.height))
            }
            if clampedIndex > 0, oldDoc.pageSizes.indices.contains(clampedIndex - 1) {
                let s = oldDoc.pageSizes[clampedIndex - 1]
                return CGSize(width: max(36, s.x), height: max(36, s.y))
            }
            if let first = oldDoc.pageSizes.first {
                return CGSize(width: max(36, first.x), height: max(36, first.y))
            }
            return defaultBlankPageSize
        }()

        guard let kitDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              kitDoc.pageCount == pageCount,
              let blankPage = makeBlankPDFPage(size: resolvedSize) else {
            return nil
        }

        kitDoc.insert(blankPage, at: clampedIndex)

        guard let newData = kitDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == pageCount + 1 else {
            return nil
        }

        var oldToNew: [Int: Int] = [:]
        oldToNew.reserveCapacity(pageCount)
        for oldIdx in 0..<pageCount {
            oldToNew[oldIdx] = oldIdx < clampedIndex ? oldIdx : oldIdx + 1
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)
        let pageActions = translationActions(oldDoc: oldDoc, newDoc: newDocBase, oldToNew: oldToNew)
        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )
        let newDoc = remapExtrasByIndexMap(oldDoc: oldDoc, baseNewDoc: newDocBase, oldToNew: oldToNew)

        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: clampedIndex
        )
    }

    // MARK: - 5. Merge / Insert Another PDF

    /// Inserts every page from `otherPDFData` into the current document starting at `insertIndex`,
    /// shifting existing page indices `>= insertIndex` by `+insertedCount` and translating canvas annotations.
    static func mergePDF(
        otherPDFData: Data,
        insertAt insertIndex: Int,
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 0, !oldDoc.pdfData.isEmpty, !otherPDFData.isEmpty else { return nil }

        guard let baseDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              baseDoc.pageCount == pageCount,
              let otherDoc = PDFKit.PDFDocument(data: otherPDFData),
              otherDoc.pageCount > 0 else {
            return nil
        }

        let clampedIndex = min(max(insertIndex, 0), pageCount)
        let otherPages = (0..<otherDoc.pageCount).compactMap { otherDoc.page(at: $0) }
        guard !otherPages.isEmpty else { return nil }
        for (offset, page) in otherPages.enumerated() {
            baseDoc.insert(page, at: clampedIndex + offset)
        }
        let inserted = otherPages.count

        guard let newData = baseDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == pageCount + inserted else {
            return nil
        }

        var oldToNew: [Int: Int] = [:]
        oldToNew.reserveCapacity(pageCount)
        for oldIdx in 0..<pageCount {
            oldToNew[oldIdx] = oldIdx < clampedIndex ? oldIdx : oldIdx + inserted
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)
        let pageActions = translationActions(oldDoc: oldDoc, newDoc: newDocBase, oldToNew: oldToNew)
        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )
        let newDoc = remapExtrasByIndexMap(oldDoc: oldDoc, baseNewDoc: newDocBase, oldToNew: oldToNew)

        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: clampedIndex
        )
    }

    // MARK: - 6. Extract / Split Selected Pages

    /// Creates standalone PDF bytes containing the deduplicated, ascending-sorted `indices`.
    static func extractPages(
        _ indices: [Int],
        from pdfData: Data
    ) -> Data? {
        guard !pdfData.isEmpty, !indices.isEmpty,
              let srcDoc = PDFKit.PDFDocument(data: pdfData),
              srcDoc.pageCount > 0 else {
            return nil
        }

        let sortedUnique = Array(Set(indices.filter { $0 >= 0 && $0 < srcDoc.pageCount })).sorted()
        guard !sortedUnique.isEmpty else { return nil }

        let pickedPages = sortedUnique.compactMap { srcDoc.page(at: $0) }
        guard !pickedPages.isEmpty else { return nil }

        let dstDoc = PDFKit.PDFDocument()
        if let attrs = srcDoc.documentAttributes {
            dstDoc.documentAttributes = attrs
        }
        for (outIndex, page) in pickedPages.enumerated() {
            dstDoc.insert(page, at: outIndex)
        }
        return dstDoc.dataRepresentation()
    }

    // MARK: - 7. Non-Destructive Page Cropping (CropBox)

    /// Applies a non-destructive CropBox crop specified in displayed top-left normalized `[0...1]`
    /// coordinates to every page in `indices`, respecting each page's existing `cropBox` and `rotation`,
    /// recomputing layout page sizes, and remapping canvas annotations and normalized PDF extras.
    static func cropPages(
        _ indices: Set<Int>,
        normalizedCropRect: PDFNormalizedRect,
        state: PDFEditableState
    ) -> PDFPageEditResult? {
        let oldDoc = state.pdfDocument
        let pageCount = oldDoc.pageCount
        guard pageCount > 0, !oldDoc.pdfData.isEmpty else { return nil }

        let validIndices = Set(indices.filter { $0 >= 0 && $0 < pageCount })
        guard !validIndices.isEmpty else { return nil }

        let crop = clampNormalizedCropRect(normalizedCropRect)
        // Skip no-op full-page crop
        if crop.x <= 0.0005 && crop.y <= 0.0005 && crop.width >= 0.999 && crop.height >= 0.999 {
            return nil
        }

        guard let kitDoc = PDFKit.PDFDocument(data: oldDoc.pdfData),
              kitDoc.pageCount == pageCount else {
            return nil
        }

        var actuallyCropped: Set<Int> = []
        for idx in validIndices {
            guard let page = kitDoc.page(at: idx) else { continue }
            let existingCrop = page.bounds(for: .cropBox)
            let mediaBox = page.bounds(for: .mediaBox)
            let baseBox: CGRect = (!existingCrop.isNull && !existingCrop.isEmpty && existingCrop.width > 0 && existingCrop.height > 0)
                ? existingCrop
                : mediaBox
            guard baseBox.width > 0, baseBox.height > 0 else { continue }

            let rot = ((page.rotation % 360) + 360) % 360
            let newBox = computeUnrotatedCropBox(baseBox: baseBox, rotationDegrees: rot, crop: crop)
            guard newBox.width >= minPhysicalCropPoints, newBox.height >= minPhysicalCropPoints else {
                continue
            }
            page.setBounds(newBox, for: .cropBox)
            actuallyCropped.insert(idx)
        }
        guard !actuallyCropped.isEmpty else { return nil }

        guard let newData = kitDoc.dataRepresentation(),
              let newSizes = PDFCanvasCache.extractPageSizes(from: newData),
              newSizes.count == pageCount else {
            return nil
        }

        let newDocBase = updatedDocumentShell(from: oldDoc, newData: newData, newSizes: newSizes)

        var pageActions: [Int: CanvasPageAction] = [:]
        pageActions.reserveCapacity(pageCount)
        for idx in 0..<pageCount {
            let oldRect = oldDoc.pageRect(at: idx)
            let newRect = newDocBase.pageRect(at: idx)
            if actuallyCropped.contains(idx) {
                let cropCanvasRect = crop.toCanvasRect(in: oldRect)
                pageActions[idx] = .crop(
                    cropCanvasRect: cropCanvasRect,
                    dx: newRect.minX - cropCanvasRect.minX,
                    dy: newRect.minY - cropCanvasRect.minY
                )
            } else {
                pageActions[idx] = .translate(
                    dx: newRect.minX - oldRect.minX,
                    dy: newRect.minY - oldRect.minY
                )
            }
        }

        let remappedCanvas = remapCanvasAnnotations(
            state: state,
            oldDoc: oldDoc,
            actions: pageActions
        )

        var newDoc = newDocBase
        newDoc.textMarkups = oldDoc.textMarkups.compactMap { markup in
            guard actuallyCropped.contains(markup.pageIndex) else { return markup }
            let mappedRects = markup.rects.compactMap { remapNormalizedRectIntoCrop($0, crop: crop) }
            guard !mappedRects.isEmpty else { return nil }
            var copy = markup
            copy.rects = mappedRects
            return copy
        }
        newDoc.stickyNotes = oldDoc.stickyNotes.compactMap { note in
            guard actuallyCropped.contains(note.pageIndex) else { return note }
            guard let pt = remapNormalizedPointIntoCrop(x: note.x, y: note.y, crop: crop) else {
                return nil
            }
            var copy = note
            copy.x = pt.x
            copy.y = pt.y
            return copy
        }
        newDoc.bookmarks = oldDoc.bookmarks
        newDoc.redactions = oldDoc.redactions.compactMap { redaction in
            guard actuallyCropped.contains(redaction.pageIndex) else { return redaction }
            guard let mapped = remapNormalizedRectIntoCrop(redaction.rect, crop: crop) else {
                return nil
            }
            var copy = redaction
            copy.rect = mapped
            return copy
        }
        newDoc.loupes = oldDoc.loupes.compactMap { loupe in
            guard actuallyCropped.contains(loupe.pageIndex) else { return loupe }
            guard let pt = remapNormalizedPointIntoCrop(x: loupe.centerX, y: loupe.centerY, crop: crop) else {
                return nil
            }
            var copy = loupe
            copy.centerX = pt.x
            copy.centerY = pt.y
            let scaleDenom = max(min(crop.width, crop.height), minNormalizedCropFraction)
            copy.radius = min(max(loupe.radius / scaleDenom, 0.04), 0.45)
            return copy
        }

        let suggested = newDoc.clampedPageIndex(actuallyCropped.min() ?? 0)
        return PDFPageEditResult(
            pdfDocument: newDoc,
            strokes: remappedCanvas.strokes,
            placedImages: remappedCanvas.placedImages,
            fills: remappedCanvas.fills,
            shapes: remappedCanvas.shapes,
            textLabels: remappedCanvas.textLabels,
            suggestedPageIndex: suggested
        )
    }

    // MARK: - Private Types & Helpers

    private nonisolated enum CanvasPageAction: Sendable {
        case translate(dx: CGFloat, dy: CGFloat)
        case rotate90(oldCenter: CGPoint, newCenter: CGPoint, clockwise: Bool, angleDelta: Double)
        case crop(cropCanvasRect: CGRect, dx: CGFloat, dy: CGFloat)

        func shouldKeep(bounds: CGRect) -> Bool {
            switch self {
            case .translate, .rotate90:
                return true
            case .crop(let cropCanvasRect, _, _):
                return !bounds.isNull && bounds.intersects(cropCanvasRect)
            }
        }

        func transformPoint(_ p: CGPoint) -> CGPoint {
            switch self {
            case .translate(let dx, let dy), .crop(_, let dx, let dy):
                return CGPoint(x: p.x + dx, y: p.y + dy)
            case .rotate90(let oldCenter, let newCenter, let clockwise, _):
                let dx = p.x - oldCenter.x
                let dy = p.y - oldCenter.y
                if clockwise {
                    return CGPoint(x: newCenter.x - dy, y: newCenter.y + dx)
                } else {
                    return CGPoint(x: newCenter.x + dy, y: newCenter.y - dx)
                }
            }
        }

        var angleDelta: Double {
            switch self {
            case .translate, .crop:
                return 0
            case .rotate90(_, _, _, let delta):
                return delta
            }
        }
    }

    private nonisolated struct RemappedCanvasAnnotations: Sendable {
        let strokes: [Stroke]
        let placedImages: [PlacedImage]
        let fills: [FillShape]
        let shapes: [CanvasShape]
        let textLabels: [TextLabel]
    }

    private static func updatedDocumentShell(
        from oldDoc: PDFCanvasDocument,
        newData: Data,
        newSizes: [CodablePoint]
    ) -> PDFCanvasDocument {
        // Bytes changed — clear linkedFilePath / linkedBookmarkData so unimported flag resets cleanly.
        PDFCanvasDocument(
            pdfData: newData,
            pageSizes: newSizes,
            pageGap: oldDoc.pageGap,
            scrollMode: oldDoc.scrollMode,
            appearance: oldDoc.appearance,
            linkedFilePath: nil,
            linkedBookmarkData: nil,
            textMarkups: oldDoc.textMarkups,
            stickyNotes: oldDoc.stickyNotes,
            bookmarks: oldDoc.bookmarks,
            redactions: oldDoc.redactions,
            loupes: oldDoc.loupes,
            formFields: oldDoc.formFields,
            metadata: oldDoc.metadata
        )
    }

    private static func translationActions(
        oldDoc: PDFCanvasDocument,
        newDoc: PDFCanvasDocument,
        oldToNew: [Int: Int]
    ) -> [Int: CanvasPageAction] {
        var actions: [Int: CanvasPageAction] = [:]
        actions.reserveCapacity(oldToNew.count)
        for (oldIdx, newIdx) in oldToNew {
            let oldRect = oldDoc.pageRect(at: oldIdx)
            let newRect = newDoc.pageRect(at: newIdx)
            actions[oldIdx] = .translate(
                dx: newRect.minX - oldRect.minX,
                dy: newRect.minY - oldRect.minY
            )
        }
        return actions
    }

    private static func remapExtrasByIndexMap(
        oldDoc: PDFCanvasDocument,
        baseNewDoc: PDFCanvasDocument,
        oldToNew: [Int: Int]
    ) -> PDFCanvasDocument {
        var doc = baseNewDoc
        doc.textMarkups = oldDoc.textMarkups.compactMap { item in
            guard let newIdx = oldToNew[item.pageIndex] else { return nil }
            var copy = item
            copy.pageIndex = newIdx
            return copy
        }
        doc.stickyNotes = oldDoc.stickyNotes.compactMap { item in
            guard let newIdx = oldToNew[item.pageIndex] else { return nil }
            var copy = item
            copy.pageIndex = newIdx
            return copy
        }
        doc.bookmarks = oldDoc.bookmarks.compactMap { item in
            guard let newIdx = oldToNew[item.pageIndex] else { return nil }
            var copy = item
            copy.pageIndex = newIdx
            return copy
        }
        doc.redactions = oldDoc.redactions.compactMap { item in
            guard let newIdx = oldToNew[item.pageIndex] else { return nil }
            var copy = item
            copy.pageIndex = newIdx
            return copy
        }
        doc.loupes = oldDoc.loupes.compactMap { item in
            guard let newIdx = oldToNew[item.pageIndex] else { return nil }
            var copy = item
            copy.pageIndex = newIdx
            return copy
        }
        return doc
    }

    private static func remapCanvasAnnotations(
        state: PDFEditableState,
        oldDoc: PDFCanvasDocument,
        actions: [Int: CanvasPageAction]
    ) -> RemappedCanvasAnnotations {
        // 1. Strokes
        let newStrokes: [Stroke] = state.strokes.compactMap { stroke in
            let bounds = GeometryEngine.strokeBounds(stroke)
            guard !bounds.isNull,
                  let owner = oldDoc.owningPageIndex(for: bounds),
                  let action = actions[owner],
                  action.shouldKeep(bounds: bounds) else {
                return nil
            }
            var copy = stroke
            copy.points = stroke.points.map { action.transformPoint($0) }
            return copy
        }

        // 2. Placed Images
        let newImages: [PlacedImage] = state.placedImages.compactMap { img in
            let bounds = img.rotatedBoundingBox()
            guard !bounds.isNull,
                  let owner = oldDoc.owningPageIndex(for: bounds),
                  let action = actions[owner],
                  action.shouldKeep(bounds: bounds) else {
                return nil
            }
            let oldCenter = img.cgCenter
            let newCenter = action.transformPoint(oldCenter)
            let sz = img.cgSize
            let newPos = CGPoint(x: newCenter.x - sz.width / 2, y: newCenter.y - sz.height / 2)
            let newRot: Double = action.angleDelta != 0
                ? Double(GeometryEngine.normalizeAngle(CGFloat(img.rotation + action.angleDelta)))
                : img.rotation
            return img.withGeometry(position: newPos, rotation: newRot)
        }

        // 3. Fills
        let newFills: [FillShape] = state.fills.compactMap { fill in
            let bounds = fill.boundingBox()
            guard !bounds.isNull,
                  let owner = oldDoc.owningPageIndex(for: bounds),
                  let action = actions[owner],
                  action.shouldKeep(bounds: bounds) else {
                return nil
            }
            var copy = fill
            copy.contours = fill.contours.map { loop in
                loop.map { action.transformPoint($0) }
            }
            return copy
        }

        // 4. Shapes (2D shapes rotate around center + angleDelta; line/arrow endpoints transform directly)
        var newShapes: [CanvasShape] = state.shapes.compactMap { shape in
            let bounds = shape.rotatedBoundingBox()
            guard !bounds.isNull,
                  let owner = oldDoc.owningPageIndex(for: bounds),
                  let action = actions[owner],
                  action.shouldKeep(bounds: bounds) else {
                return nil
            }
            var copy = shape
            if shape.kind.isLineLike {
                copy.start = CodablePoint(action.transformPoint(shape.cgStart))
                copy.end = CodablePoint(action.transformPoint(shape.cgEnd))
            } else {
                let oldCenter = shape.cgCenter
                let newCenter = action.transformPoint(oldCenter)
                let shiftX = newCenter.x - oldCenter.x
                let shiftY = newCenter.y - oldCenter.y
                copy.start = CodablePoint(CGPoint(x: shape.cgStart.x + shiftX, y: shape.cgStart.y + shiftY))
                copy.end = CodablePoint(CGPoint(x: shape.cgEnd.x + shiftX, y: shape.cgEnd.y + shiftY))
                if action.angleDelta != 0 {
                    copy.rotation = Double(GeometryEngine.normalizeAngle(CGFloat(shape.rotation + action.angleDelta)))
                }
            }
            return copy
        }

        // Clean up any connector bindings targeting a shape that was dropped (e.g., deleted/cropped page).
        if newShapes.count < state.shapes.count {
            let survivingIds = Set(newShapes.map(\.id))
            for i in newShapes.indices {
                if let sb = newShapes[i].startBinding, !survivingIds.contains(sb.shapeId) {
                    newShapes[i].startBinding = nil
                }
                if let eb = newShapes[i].endBinding, !survivingIds.contains(eb.shapeId) {
                    newShapes[i].endBinding = nil
                }
            }
        }

        // 5. Text Labels
        let newLabels: [TextLabel] = state.textLabels.compactMap { label in
            let bounds = label.rotatedBoundingBox()
            guard !bounds.isNull,
                  let owner = oldDoc.owningPageIndex(for: bounds),
                  let action = actions[owner],
                  action.shouldKeep(bounds: bounds) else {
                return nil
            }
            var copy = label
            let sz = label.measuredSize()
            let oldCenter = CGPoint(x: label.cgPosition.x + sz.width / 2, y: label.cgPosition.y + sz.height / 2)
            let newCenter = action.transformPoint(oldCenter)
            copy.position = CodablePoint(CGPoint(x: newCenter.x - sz.width / 2, y: newCenter.y - sz.height / 2))
            if action.angleDelta != 0 {
                copy.rotation = Double(GeometryEngine.normalizeAngle(CGFloat(label.rotation + action.angleDelta)))
            }
            return copy
        }

        return RemappedCanvasAnnotations(
            strokes: newStrokes,
            placedImages: newImages,
            fills: newFills,
            shapes: newShapes,
            textLabels: newLabels
        )
    }

    // MARK: - Normalized Coordinate Helpers

    private static func rotateNormalizedPoint(x: Double, y: Double, clockwise: Bool) -> (x: Double, y: Double) {
        if clockwise {
            return (x: 1.0 - y, y: x)
        } else {
            return (x: y, y: 1.0 - x)
        }
    }

    private static func rotateNormalizedRect(_ rect: PDFNormalizedRect, clockwise: Bool) -> PDFNormalizedRect {
        if clockwise {
            return PDFNormalizedRect(
                x: 1.0 - (rect.y + rect.height),
                y: rect.x,
                width: rect.height,
                height: rect.width
            )
        } else {
            return PDFNormalizedRect(
                x: rect.y,
                y: 1.0 - (rect.x + rect.width),
                width: rect.height,
                height: rect.width
            )
        }
    }

    private static func clampNormalizedCropRect(_ rect: PDFNormalizedRect) -> PDFNormalizedRect {
        let minF = minNormalizedCropFraction
        let x = min(max(rect.x, 0.0), 1.0 - minF)
        let y = min(max(rect.y, 0.0), 1.0 - minF)
        let w = min(max(rect.width, minF), 1.0 - x)
        let h = min(max(rect.height, minF), 1.0 - y)
        return PDFNormalizedRect(x: x, y: y, width: w, height: h)
    }

    /// Maps a displayed top-left normalized crop rect `[0...1]` into unrotated PDF user space (Y-up)
    /// relative to `baseBox`, handling all four PDF `/Rotate` angles (`0`, `90`, `180`, `270`).
    private static func computeUnrotatedCropBox(
        baseBox: CGRect,
        rotationDegrees: Int,
        crop: PDFNormalizedRect
    ) -> CGRect {
        let cx = baseBox.minX
        let cy = baseBox.minY
        let cw = baseBox.width
        let ch = baseBox.height

        let rx = CGFloat(crop.x)
        let ry = CGFloat(crop.y)
        let rw = CGFloat(crop.width)
        let rh = CGFloat(crop.height)

        switch rotationDegrees {
        case 90:
            return CGRect(
                x: cx + ry * cw,
                y: cy + rx * ch,
                width: rh * cw,
                height: rw * ch
            )
        case 180:
            return CGRect(
                x: cx + (1.0 - rx - rw) * cw,
                y: cy + ry * ch,
                width: rw * cw,
                height: rh * ch
            )
        case 270:
            return CGRect(
                x: cx + (1.0 - ry - rh) * cw,
                y: cy + (1.0 - rx - rw) * ch,
                width: rh * cw,
                height: rw * ch
            )
        default: // 0°
            return CGRect(
                x: cx + rx * cw,
                y: cy + (1.0 - ry - rh) * ch,
                width: rw * cw,
                height: rh * ch
            )
        }
    }

    private static func remapNormalizedRectIntoCrop(
        _ rect: PDFNormalizedRect,
        crop: PDFNormalizedRect
    ) -> PDFNormalizedRect? {
        let ix0 = max(rect.x, crop.x)
        let iy0 = max(rect.y, crop.y)
        let ix1 = min(rect.x + rect.width, crop.x + crop.width)
        let iy1 = min(rect.y + rect.height, crop.y + crop.height)
        guard ix1 > ix0 + 1e-6, iy1 > iy0 + 1e-6 else { return nil }
        return PDFNormalizedRect(
            x: (ix0 - crop.x) / crop.width,
            y: (iy0 - crop.y) / crop.height,
            width: (ix1 - ix0) / crop.width,
            height: (iy1 - iy0) / crop.height
        )
    }

    private static func remapNormalizedPointIntoCrop(
        x: Double,
        y: Double,
        crop: PDFNormalizedRect
    ) -> (x: Double, y: Double)? {
        guard x >= crop.x, x <= crop.x + crop.width,
              y >= crop.y, y <= crop.y + crop.height else {
            return nil
        }
        return (
            x: (x - crop.x) / crop.width,
            y: (y - crop.y) / crop.height
        )
    }

    /// Generates a clean single-page blank white PDF page in memory using CoreGraphics
    /// (works identically on macOS and iPadOS without AppKit/UIKit dependencies).
    private static func makeBlankPDFPage(size: CGSize) -> PDFPage? {
        let width = max(36, size.width)
        let height = max(36, size.height)
        var mediaBox = CGRect(x: 0, y: 0, width: width, height: height)
        let mutableData = NSMutableData()
        guard let consumer = CGDataConsumer(data: mutableData as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }
        ctx.beginPDFPage(nil)
        ctx.setFillColor(CGColor(gray: 1.0, alpha: 1.0))
        ctx.fill(mediaBox)
        ctx.endPDFPage()
        ctx.closePDF()

        guard let tempDoc = PDFKit.PDFDocument(data: mutableData as Data),
              let page = tempDoc.page(at: 0) else {
            return nil
        }
        return page
    }
}
