import CoreGraphics
import CryptoKit
import Foundation

/// Scroll mode for bounded PDF document canvas mode.
nonisolated enum PDFScrollMode: String, Codable, CaseIterable, Sendable {
    case continuous
    case continuousHorizontal
    case singlePage
    case twoPage

    var title: String {
        switch self {
        case .continuous: return "Continuous"
        case .continuousHorizontal: return "Horizontal"
        case .singlePage: return "Single"
        case .twoPage: return "Two Page"
        }
    }

    var systemImage: String {
        switch self {
        case .continuous: return "rectangle.split.1x2"
        case .continuousHorizontal: return "rectangle.split.3x1"
        case .singlePage: return "doc"
        case .twoPage: return "book.pages"
        }
    }
}

/// Visual reading appearance for PDF pages (non-destructive; lossless PDF export always uses original pages).
nonisolated enum PDFPageAppearance: String, Codable, CaseIterable, Sendable {
    case original
    case dim
    case smartInvert

    var title: String {
        switch self {
        case .original: return "Original"
        case .dim: return "Dim"
        case .smartInvert: return "Smart Invert"
        }
    }

    var systemImage: String {
        switch self {
        case .original: return "sun.max"
        case .dim: return "circle.lefthalf.filled"
        case .smartInvert: return "moon.fill"
        }
    }
}

/// Normalized rectangle in `[0...1]` page-local coordinates (top-left origin: `x=0` left, `y=0` top).
nonisolated struct PDFNormalizedRect: Codable, Equatable, Hashable, Sendable {
    var x: Double
    var y: Double
    var width: Double
    var height: Double

    func toCanvasRect(in pageRect: CGRect) -> CGRect {
        CGRect(
            x: pageRect.minX + x * pageRect.width,
            y: pageRect.minY + y * pageRect.height,
            width: width * pageRect.width,
            height: height * pageRect.height
        )
    }

    static func fromCanvasRect(_ rect: CGRect, in pageRect: CGRect) -> PDFNormalizedRect {
        let w = max(pageRect.width, 1)
        let h = max(pageRect.height, 1)
        return PDFNormalizedRect(
            x: Double((rect.minX - pageRect.minX) / w),
            y: Double((rect.minY - pageRect.minY) / h),
            width: Double(rect.width / w),
            height: Double(rect.height / h)
        )
    }
}

/// Text-snapped PDF markup kind (Phase 1).
nonisolated enum PDFTextMarkupKind: String, Codable, CaseIterable, Sendable {
    case highlight
    case underline
    case strikethrough

    var title: String {
        switch self {
        case .highlight: return "Highlight"
        case .underline: return "Underline"
        case .strikethrough: return "Strikethrough"
        }
    }

    var systemImage: String {
        switch self {
        case .highlight: return "highlighter"
        case .underline: return "underline"
        case .strikethrough: return "strikethrough"
        }
    }
}

/// Text-snapped highlight, underline, or strikethrough anchored in normalized page coordinates.
nonisolated struct PDFTextMarkup: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var kind: PDFTextMarkupKind
    var rects: [PDFNormalizedRect]
    var color: CodableColor
    var quotedText: String?
    var note: String?
    var createdAt: Double

    init(
        id: String = UUID().uuidString,
        pageIndex: Int,
        kind: PDFTextMarkupKind,
        rects: [PDFNormalizedRect],
        color: CodableColor,
        quotedText: String? = nil,
        note: String? = nil,
        createdAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.kind = kind
        self.rects = rects
        self.color = color
        self.quotedText = quotedText
        self.note = note
        self.createdAt = createdAt
    }
}

/// Visual presentation style for PDF notes (Phase 2).
nonisolated enum PDFNoteStyle: String, Codable, CaseIterable, Sendable {
    case sticky
    case callout
}

/// Collapsible Sticky Note or Callout bubble anchored in normalized page coordinates.
nonisolated struct PDFStickyNote: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var x: Double
    var y: Double
    var text: String
    var color: CodableColor
    var style: PDFNoteStyle
    var createdAt: Double

    init(
        id: String = UUID().uuidString,
        pageIndex: Int,
        x: Double,
        y: Double,
        text: String = "",
        color: CodableColor = CodableColor(r: 1.0, g: 0.85, b: 0.25, a: 1.0),
        style: PDFNoteStyle = .sticky,
        createdAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.x = x
        self.y = y
        self.text = text
        self.color = color
        self.style = style
        self.createdAt = createdAt
    }
}

/// Page bookmark persisted with a PDF document (Phase 1).
nonisolated struct PDFBookmark: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var title: String
    var createdAt: Double

    init(
        id: String = UUID().uuidString,
        pageIndex: Int,
        title: String,
        createdAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.title = title
        self.createdAt = createdAt
    }
}

/// Pending or active redaction box on a PDF page (Phase 2).
nonisolated struct PDFRedaction: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var rect: PDFNormalizedRect
    var label: String?

    init(
        id: String = UUID().uuidString,
        pageIndex: Int,
        rect: PDFNormalizedRect,
        label: String? = nil
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.rect = rect
        self.label = label
    }
}

/// Magnifier Loupe overlay anchored on a PDF page (Phase 2).
nonisolated struct PDFLoupe: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var centerX: Double
    var centerY: Double
    var radius: Double
    var magnification: Double

    init(
        id: String = UUID().uuidString,
        pageIndex: Int,
        centerX: Double,
        centerY: Double,
        radius: Double = 0.12,
        magnification: Double = 2.0
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.centerX = centerX
        self.centerY = centerY
        self.radius = radius
        self.magnification = magnification
    }
}

/// Interactive AcroForm field type (Phase 4).
nonisolated enum PDFFormFieldKind: String, Codable, CaseIterable, Sendable {
    case text
    case checkbox
    case radio
    case choice
}

/// Persisted user-filled AcroForm field value (Phase 4).
nonisolated struct PDFStoredFormField: Codable, Equatable, Sendable {
    var fieldName: String
    var kind: PDFFormFieldKind
    var textValue: String?
    var boolValue: Bool?

    init(
        fieldName: String,
        kind: PDFFormFieldKind,
        textValue: String? = nil,
        boolValue: Bool? = nil
    ) {
        self.fieldName = fieldName
        self.kind = kind
        self.textValue = textValue
        self.boolValue = boolValue
    }
}

/// Editable PDF Document Inspector metadata (Phase 4).
nonisolated struct PDFDocumentMetadata: Codable, Equatable, Sendable {
    var title: String
    var author: String
    var subject: String
    var keywords: String

    init(title: String = "", author: String = "", subject: String = "", keywords: String = "") {
        self.title = title
        self.author = author
        self.subject = subject
        self.keywords = keywords
    }

    var isEmpty: Bool {
        title.isEmpty && author.isEmpty && subject.isEmpty && keywords.isEmpty
    }
}

/// Export image/color filter applied to PDF export (Phase 5, Quartz Filter equivalent).
nonisolated enum PDFExportFilter: String, Codable, CaseIterable, Sendable {
    case none
    case reduceSize
    case grayscale
    case blackAndWhite
    case sepia

    var title: String {
        switch self {
        case .none: return "None (Original Vector)"
        case .reduceSize: return "Reduce File Size"
        case .grayscale: return "Gray Tone"
        case .blackAndWhite: return "Black & White"
        case .sepia: return "Sepia Tone"
        }
    }
}

/// Password protection & permission options for PDF export (Phase 4).
nonisolated struct PDFSecurityOptions: Codable, Equatable, Sendable {
    var userPassword: String
    var ownerPassword: String
    var allowPrinting: Bool
    var allowCopying: Bool
    var allowModifying: Bool

    init(
        userPassword: String = "",
        ownerPassword: String = "",
        allowPrinting: Bool = true,
        allowCopying: Bool = true,
        allowModifying: Bool = true
    ) {
        self.userPassword = userPassword
        self.ownerPassword = ownerPassword
        self.allowPrinting = allowPrinting
        self.allowCopying = allowCopying
        self.allowModifying = allowModifying
    }

    var isEnabled: Bool {
        !userPassword.isEmpty || !ownerPassword.isEmpty
    }
}

/// Reusable signature saved across PDFs (Phase 2).
nonisolated struct SavedSignature: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var name: String
    /// Polylines normalized to width `[0...1]` and height `[0...1/aspectRatio]`.
    var strokes: [[CodablePoint]]
    var aspectRatio: Double
    var createdAt: Double

    init(
        id: String = UUID().uuidString,
        name: String = "Signature",
        strokes: [[CodablePoint]],
        aspectRatio: Double = 2.5,
        createdAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.name = name
        self.strokes = strokes
        self.aspectRatio = max(0.25, aspectRatio)
        self.createdAt = createdAt
    }
}

/// Full-text search match hit on a PDF page (Phase 1, transient).
nonisolated struct PDFSearchMatch: Identifiable, Equatable, Sendable {
    var id: String
    var pageIndex: Int
    var snippet: String
    var rects: [PDFNormalizedRect]

    init(id: String = UUID().uuidString, pageIndex: Int, snippet: String, rects: [PDFNormalizedRect]) {
        self.id = id
        self.pageIndex = pageIndex
        self.snippet = snippet
        self.rects = rects
    }
}

/// Wire-format payload for optional Phase 1–5 PDF extras (`TBWB` flag `0x0008` & `StoredPDFRef`).
nonisolated struct PDFExtrasPayload: Codable, Equatable, Sendable {
    var textMarkups: [PDFTextMarkup]
    var stickyNotes: [PDFStickyNote]
    var bookmarks: [PDFBookmark]
    var redactions: [PDFRedaction]
    var loupes: [PDFLoupe]
    var formFields: [PDFStoredFormField]
    var metadata: PDFDocumentMetadata?

    init(
        textMarkups: [PDFTextMarkup] = [],
        stickyNotes: [PDFStickyNote] = [],
        bookmarks: [PDFBookmark] = [],
        redactions: [PDFRedaction] = [],
        loupes: [PDFLoupe] = [],
        formFields: [PDFStoredFormField] = [],
        metadata: PDFDocumentMetadata? = nil
    ) {
        self.textMarkups = textMarkups
        self.stickyNotes = stickyNotes
        self.bookmarks = bookmarks
        self.redactions = redactions
        self.loupes = loupes
        self.formFields = formFields
        self.metadata = metadata
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        textMarkups = try c.decodeIfPresent([PDFTextMarkup].self, forKey: .textMarkups) ?? []
        stickyNotes = try c.decodeIfPresent([PDFStickyNote].self, forKey: .stickyNotes) ?? []
        bookmarks = try c.decodeIfPresent([PDFBookmark].self, forKey: .bookmarks) ?? []
        redactions = try c.decodeIfPresent([PDFRedaction].self, forKey: .redactions) ?? []
        loupes = try c.decodeIfPresent([PDFLoupe].self, forKey: .loupes) ?? []
        formFields = try c.decodeIfPresent([PDFStoredFormField].self, forKey: .formFields) ?? []
        metadata = try c.decodeIfPresent(PDFDocumentMetadata.self, forKey: .metadata)
    }

    var isEmpty: Bool {
        textMarkups.isEmpty &&
        stickyNotes.isEmpty &&
        bookmarks.isEmpty &&
        redactions.isEmpty &&
        loupes.isEmpty &&
        formFields.isEmpty &&
        (metadata == nil || metadata?.isEmpty == true)
    }
}

/// Transient precomputed layout index for `PDFCanvasDocument` providing O(1) page rect/bounds lookup
/// and O(log N) binary-search queries across all four scroll modes without changing serialization schema.
nonisolated final class PDFPageLayoutIndex: Sendable {
    let scrollMode: PDFScrollMode
    let pageGap: Double
    let pageRects: [CGRect]
    let totalBounds: CGRect
    /// Primary-axis start coordinate for each item (page index in `.continuous`/`.singlePage`/`.continuousHorizontal`,
    /// or spread row index `r = pageIndex / 2` in `.twoPage`).
    let axisStarts: [Double]
    /// Primary-axis end coordinate (`start + span`) for each item.
    let axisEnds: [Double]
    /// True when `pageGap >= 0` and all page spans are non-negative so `axisStarts`/`axisEnds` are monotonic.
    let isMonotonicAxis: Bool

    init(pageSizes: [CodablePoint], pageGap: Double, scrollMode: PDFScrollMode) {
        self.scrollMode = scrollMode
        self.pageGap = pageGap
        let count = pageSizes.count
        guard count > 0 else {
            self.pageRects = []
            self.totalBounds = .zero
            self.axisStarts = []
            self.axisEnds = []
            self.isMonotonicAxis = true
            return
        }

        let spreadGap = min(pageGap, 16.0)
        var rects = [CGRect]()
        rects.reserveCapacity(count)

        switch scrollMode {
        case .continuousHorizontal:
            var starts = [Double]()
            var ends = [Double]()
            starts.reserveCapacity(count)
            ends.reserveCapacity(count)
            var minX: Double = 0
            var totalW: Double = 0
            var maxH: Double = 0
            var monotonic = pageGap >= 0
            for idx in 0..<count {
                let sz = pageSizes[idx]
                let w = sz.x
                let h = sz.y
                if w < 0 || h < 0 { monotonic = false }
                starts.append(minX)
                ends.append(minX + w)
                rects.append(CGRect(x: minX, y: -h / 2.0, width: w, height: h))
                if h > maxH { maxH = h }
                totalW += w
                if idx + 1 < count {
                    totalW += pageGap
                }
                minX += w + pageGap
            }
            self.pageRects = rects
            self.totalBounds = CGRect(x: 0, y: -maxH / 2.0, width: totalW, height: maxH)
            self.axisStarts = starts
            self.axisEnds = ends
            self.isMonotonicAxis = monotonic

        case .twoPage:
            let rowCount = (count + 1) / 2
            var starts = [Double]()
            var ends = [Double]()
            starts.reserveCapacity(rowCount)
            ends.reserveCapacity(rowCount)
            var rowY: Double = 0
            var totalH: Double = 0
            var maxW: Double = 0
            var monotonic = pageGap >= 0
            for r in 0..<rowCount {
                let leftIdx = r * 2
                let rightIdx = leftIdx + 1
                let leftSz = pageSizes[leftIdx]
                let hasRight = rightIdx < count
                let rightSz = hasRight ? pageSizes[rightIdx] : CodablePoint(CGPoint.zero)
                if leftSz.x < 0 || leftSz.y < 0 || (hasRight && (rightSz.x < 0 || rightSz.y < 0)) {
                    monotonic = false
                }
                let rowW = hasRight ? (leftSz.x + spreadGap + rightSz.x) : leftSz.x
                let rowH = max(leftSz.y, rightSz.y)
                if rowW > maxW { maxW = rowW }
                starts.append(rowY)
                ends.append(rowY + rowH)
                let leftX = -rowW / 2.0
                rects.append(CGRect(
                    x: leftX,
                    y: rowY + (rowH - leftSz.y) / 2.0,
                    width: leftSz.x,
                    height: leftSz.y
                ))
                if hasRight {
                    rects.append(CGRect(
                        x: leftX + leftSz.x + spreadGap,
                        y: rowY + (rowH - rightSz.y) / 2.0,
                        width: rightSz.x,
                        height: rightSz.y
                    ))
                }
                totalH += rowH
                if r + 1 < rowCount {
                    totalH += pageGap
                }
                rowY += rowH + pageGap
            }
            self.pageRects = rects
            self.totalBounds = CGRect(x: -maxW / 2.0, y: 0, width: maxW, height: totalH)
            self.axisStarts = starts
            self.axisEnds = ends
            self.isMonotonicAxis = monotonic

        case .continuous, .singlePage:
            var starts = [Double]()
            var ends = [Double]()
            starts.reserveCapacity(count)
            ends.reserveCapacity(count)
            var minY: Double = 0
            var totalH: Double = 0
            var maxW: Double = 0
            var monotonic = pageGap >= 0
            for idx in 0..<count {
                let sz = pageSizes[idx]
                let w = sz.x
                let h = sz.y
                if w < 0 || h < 0 { monotonic = false }
                starts.append(minY)
                ends.append(minY + h)
                rects.append(CGRect(x: -w / 2.0, y: minY, width: w, height: h))
                if w > maxW { maxW = w }
                totalH += h
                if idx + 1 < count {
                    totalH += pageGap
                }
                minY += h + pageGap
            }
            self.pageRects = rects
            self.totalBounds = CGRect(x: -maxW / 2.0, y: 0, width: maxW, height: totalH)
            self.axisStarts = starts
            self.axisEnds = ends
            self.isMonotonicAxis = monotonic
        }
    }

    @inline(__always)
    func firstIndexWhereEndGreaterThan(_ value: Double) -> Int {
        var lo = 0
        var hi = axisEnds.count - 1
        var ans = axisEnds.count
        while lo <= hi {
            let mid = (lo + hi) >> 1
            if axisEnds[mid] > value {
                ans = mid
                hi = mid - 1
            } else {
                lo = mid + 1
            }
        }
        return ans
    }

    @inline(__always)
    func firstIndexWhereEndGreaterOrEqual(_ value: Double) -> Int {
        var lo = 0
        var hi = axisEnds.count - 1
        var ans = axisEnds.count
        while lo <= hi {
            let mid = (lo + hi) >> 1
            if axisEnds[mid] >= value {
                ans = mid
                hi = mid - 1
            } else {
                lo = mid + 1
            }
        }
        return ans
    }

    func closestAxisItem(to value: Double) -> Int {
        let n = axisStarts.count
        guard n > 1 else { return 0 }
        let idx = firstIndexWhereEndGreaterOrEqual(value)
        if idx >= n { return n - 1 }
        if value >= axisStarts[idx] { return idx }
        if idx == 0 { return 0 }
        let prevMid = (axisStarts[idx - 1] + axisEnds[idx - 1]) / 2.0
        let currMid = (axisStarts[idx] + axisEnds[idx]) / 2.0
        let prevDist = abs(value - prevMid)
        let currDist = abs(value - currMid)
        return currDist < prevDist ? idx : (idx - 1)
    }

    func pageIndexInFullStack(at point: CGPoint) -> Int? {
        let count = pageRects.count
        guard count > 0 else { return nil }
        guard isMonotonicAxis else {
            for i in 0..<count where pageRects[i].contains(point) { return i }
            return nil
        }
        switch scrollMode {
        case .continuousHorizontal:
            let px = Double(point.x)
            var i = firstIndexWhereEndGreaterThan(px)
            while i < count && axisStarts[i] <= px {
                if pageRects[i].contains(point) { return i }
                i += 1
            }
            return nil
        case .twoPage:
            let py = Double(point.y)
            let rowCount = axisStarts.count
            var r = firstIndexWhereEndGreaterThan(py)
            while r < rowCount && axisStarts[r] <= py {
                let leftIdx = r * 2
                if pageRects[leftIdx].contains(point) { return leftIdx }
                let rightIdx = leftIdx + 1
                if rightIdx < count && pageRects[rightIdx].contains(point) { return rightIdx }
                r += 1
            }
            return nil
        case .continuous, .singlePage:
            let py = Double(point.y)
            var i = firstIndexWhereEndGreaterThan(py)
            while i < count && axisStarts[i] <= py {
                if pageRects[i].contains(point) { return i }
                i += 1
            }
            return nil
        }
    }

    func visiblePageIndicesInFullStack(in rect: CGRect) -> [Int] {
        let count = pageRects.count
        guard count > 0, !rect.isNull, !rect.isEmpty else { return [] }
        guard isMonotonicAxis else {
            var result: [Int] = []
            for i in 0..<count where pageRects[i].intersects(rect) {
                result.append(i)
            }
            return result
        }
        switch scrollMode {
        case .continuousHorizontal:
            let targetMinX = Double(rect.minX)
            let targetMaxX = Double(rect.maxX)
            let firstIdx = firstIndexWhereEndGreaterThan(targetMinX)
            guard firstIdx < count else { return [] }
            var result: [Int] = []
            for i in firstIdx..<count {
                if axisStarts[i] >= targetMaxX { break }
                if pageRects[i].intersects(rect) {
                    result.append(i)
                }
            }
            return result
        case .twoPage:
            let targetMinY = Double(rect.minY)
            let targetMaxY = Double(rect.maxY)
            let rowCount = axisStarts.count
            let firstRow = firstIndexWhereEndGreaterThan(targetMinY)
            guard firstRow < rowCount else { return [] }
            var result: [Int] = []
            for r in firstRow..<rowCount {
                if axisStarts[r] >= targetMaxY { break }
                let leftIdx = r * 2
                if pageRects[leftIdx].intersects(rect) {
                    result.append(leftIdx)
                }
                let rightIdx = leftIdx + 1
                if rightIdx < count && pageRects[rightIdx].intersects(rect) {
                    result.append(rightIdx)
                }
            }
            return result
        case .continuous, .singlePage:
            let targetMinY = Double(rect.minY)
            let targetMaxY = Double(rect.maxY)
            let firstIdx = firstIndexWhereEndGreaterThan(targetMinY)
            guard firstIdx < count else { return [] }
            var result: [Int] = []
            for i in firstIdx..<count {
                if axisStarts[i] >= targetMaxY { break }
                if pageRects[i].intersects(rect) {
                    result.append(i)
                }
            }
            return result
        }
    }

    func owningPageIndex(for bounds: CGRect) -> Int? {
        let count = pageRects.count
        guard count > 0, !bounds.isNull else { return nil }
        let center = CGPoint(x: bounds.midX, y: bounds.midY)

        if let exact = pageIndexInFullStack(at: center) {
            return exact
        }

        if !bounds.isEmpty {
            var bestOverlapIdx: Int?
            var bestOverlapArea: CGFloat = 0
            let candidates = visiblePageIndicesInFullStack(in: bounds)
            for i in candidates {
                let inter = pageRects[i].intersection(bounds)
                if !inter.isNull && !inter.isEmpty {
                    let area = inter.width * inter.height
                    if area > bestOverlapArea {
                        bestOverlapArea = area
                        bestOverlapIdx = i
                    }
                }
            }
            if let bestOverlapIdx {
                return bestOverlapIdx
            }
        }

        guard isMonotonicAxis else {
            var nearestIdx = 0
            var nearestDistSq = CGFloat.greatestFiniteMagnitude
            for i in 0..<count {
                let r = pageRects[i]
                let dx = center.x - r.midX
                let dy = center.y - r.midY
                let distSq = dx * dx + dy * dy
                if distSq < nearestDistSq {
                    nearestDistSq = distSq
                    nearestIdx = i
                }
            }
            return nearestIdx
        }

        let targetAxis: Double = (scrollMode == .continuousHorizontal) ? Double(center.x) : Double(center.y)
        let itemCount = axisStarts.count
        let seed = closestAxisItem(to: targetAxis)

        var nearestIdx = 0
        var nearestDistSq = CGFloat.greatestFiniteMagnitude

        @inline(__always)
        func considerPage(_ idx: Int) {
            let r = pageRects[idx]
            let dx = center.x - r.midX
            let dy = center.y - r.midY
            let distSq = dx * dx + dy * dy
            if distSq < nearestDistSq || (distSq == nearestDistSq && idx < nearestIdx) {
                nearestDistSq = distSq
                nearestIdx = idx
            }
        }

        @inline(__always)
        func considerAxisItem(_ item: Int) {
            if scrollMode == .twoPage {
                let l = item * 2
                considerPage(l)
                if l + 1 < count { considerPage(l + 1) }
            } else {
                considerPage(item)
            }
        }

        considerAxisItem(seed)

        var left = seed - 1
        while left >= 0 {
            let minAxisDelta = max(0.0, targetAxis - axisEnds[left])
            if CGFloat(minAxisDelta * minAxisDelta) > nearestDistSq {
                break
            }
            considerAxisItem(left)
            left -= 1
        }

        var right = seed + 1
        while right < itemCount {
            let minAxisDelta = max(0.0, axisStarts[right] - targetAxis)
            if CGFloat(minAxisDelta * minAxisDelta) > nearestDistSq {
                break
            }
            considerAxisItem(right)
            right += 1
        }

        return nearestIdx
    }
}

/// Backing PDF document and deterministic vertical page-stack geometry for Bounded PDF Canvas Mode.
nonisolated struct PDFCanvasDocument: Codable, Equatable, Sendable {
    var pdfData: Data {
        didSet {
            if pdfData != oldValue {
                contentRevision = UUID()
            }
        }
    }
    var pageSizes: [CodablePoint] {
        didSet {
            if pageSizes != oldValue {
                layoutIndex = PDFPageLayoutIndex(pageSizes: pageSizes, pageGap: pageGap, scrollMode: scrollMode)
            }
        }
    }
    var pageGap: Double {
        didSet {
            if pageGap != oldValue {
                layoutIndex = PDFPageLayoutIndex(pageSizes: pageSizes, pageGap: pageGap, scrollMode: scrollMode)
            }
        }
    }
    var scrollMode: PDFScrollMode {
        didSet {
            if scrollMode != oldValue {
                layoutIndex = PDFPageLayoutIndex(pageSizes: pageSizes, pageGap: pageGap, scrollMode: scrollMode)
            }
        }
    }
    var appearance: PDFPageAppearance
    var linkedFilePath: String?
    var linkedBookmarkData: Data?
    var textMarkups: [PDFTextMarkup]
    var stickyNotes: [PDFStickyNote]
    var bookmarks: [PDFBookmark]
    var redactions: [PDFRedaction]
    var loupes: [PDFLoupe]
    var formFields: [PDFStoredFormField]
    var metadata: PDFDocumentMetadata?

    /// Transient cached prefix-sum layout index (never serialized into Codable/TBWB).
    private(set) var layoutIndex: PDFPageLayoutIndex
    /// Transient revision bumped whenever `pdfData` mutates so `BoardStore` re-hashes full SHA-256 on change.
    private(set) var contentRevision = UUID()

    static func == (lhs: PDFCanvasDocument, rhs: PDFCanvasDocument) -> Bool {
        lhs.pageGap == rhs.pageGap &&
        lhs.scrollMode == rhs.scrollMode &&
        lhs.appearance == rhs.appearance &&
        lhs.linkedFilePath == rhs.linkedFilePath &&
        lhs.linkedBookmarkData == rhs.linkedBookmarkData &&
        lhs.pageSizes == rhs.pageSizes &&
        lhs.textMarkups == rhs.textMarkups &&
        lhs.stickyNotes == rhs.stickyNotes &&
        lhs.bookmarks == rhs.bookmarks &&
        lhs.redactions == rhs.redactions &&
        lhs.loupes == rhs.loupes &&
        lhs.formFields == rhs.formFields &&
        lhs.metadata == rhs.metadata &&
        lhs.pdfData == rhs.pdfData
    }

    var isUnimported: Bool {
        linkedFilePath != nil || linkedBookmarkData != nil
    }

    var extrasPayload: PDFExtrasPayload {
        PDFExtrasPayload(
            textMarkups: textMarkups,
            stickyNotes: stickyNotes,
            bookmarks: bookmarks,
            redactions: redactions,
            loupes: loupes,
            formFields: formFields,
            metadata: metadata
        )
    }

    mutating func applyExtras(_ extras: PDFExtrasPayload) {
        textMarkups = extras.textMarkups
        stickyNotes = extras.stickyNotes
        bookmarks = extras.bookmarks
        redactions = extras.redactions
        loupes = extras.loupes
        formFields = extras.formFields
        metadata = extras.metadata
    }

    enum CodingKeys: String, CodingKey {
        case pdfData, pageSizes, pageGap, scrollMode, appearance, linkedFilePath, linkedBookmarkData
        case textMarkups, stickyNotes, bookmarks, redactions, loupes, formFields, metadata
    }

    init(
        pdfData: Data,
        pageSizes: [CodablePoint],
        pageGap: Double = 24.0,
        scrollMode: PDFScrollMode = .continuous,
        appearance: PDFPageAppearance = .original,
        linkedFilePath: String? = nil,
        linkedBookmarkData: Data? = nil,
        textMarkups: [PDFTextMarkup] = [],
        stickyNotes: [PDFStickyNote] = [],
        bookmarks: [PDFBookmark] = [],
        redactions: [PDFRedaction] = [],
        loupes: [PDFLoupe] = [],
        formFields: [PDFStoredFormField] = [],
        metadata: PDFDocumentMetadata? = nil
    ) {
        self.pdfData = pdfData
        self.pageSizes = pageSizes
        self.pageGap = pageGap
        self.scrollMode = scrollMode
        self.appearance = appearance
        self.linkedFilePath = linkedFilePath
        self.linkedBookmarkData = linkedBookmarkData
        self.textMarkups = textMarkups
        self.stickyNotes = stickyNotes
        self.bookmarks = bookmarks
        self.redactions = redactions
        self.loupes = loupes
        self.formFields = formFields
        self.metadata = metadata
        self.layoutIndex = PDFPageLayoutIndex(pageSizes: pageSizes, pageGap: pageGap, scrollMode: scrollMode)
        self.contentRevision = UUID()
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let rawData = try? c.decode(Data.self, forKey: .pdfData) {
            pdfData = rawData
        } else if let str = try? c.decode(String.self, forKey: .pdfData) {
            let b64: String
            if str.hasPrefix("data:"), let comma = str.firstIndex(of: ",") {
                b64 = String(str[str.index(after: comma)...])
            } else {
                b64 = str
            }
            pdfData = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) ?? Data()
        } else {
            pdfData = Data()
        }
        let decodedPageSizes = try c.decodeIfPresent([CodablePoint].self, forKey: .pageSizes) ?? []
        let decodedPageGap = try c.decodeIfPresent(Double.self, forKey: .pageGap) ?? 24.0
        let decodedScrollMode = try c.decodeIfPresent(PDFScrollMode.self, forKey: .scrollMode) ?? .continuous
        pageSizes = decodedPageSizes
        pageGap = decodedPageGap
        scrollMode = decodedScrollMode
        appearance = try c.decodeIfPresent(PDFPageAppearance.self, forKey: .appearance) ?? .original
        linkedFilePath = try c.decodeIfPresent(String.self, forKey: .linkedFilePath)
        linkedBookmarkData = try c.decodeIfPresent(Data.self, forKey: .linkedBookmarkData)
        textMarkups = try c.decodeIfPresent([PDFTextMarkup].self, forKey: .textMarkups) ?? []
        stickyNotes = try c.decodeIfPresent([PDFStickyNote].self, forKey: .stickyNotes) ?? []
        bookmarks = try c.decodeIfPresent([PDFBookmark].self, forKey: .bookmarks) ?? []
        redactions = try c.decodeIfPresent([PDFRedaction].self, forKey: .redactions) ?? []
        loupes = try c.decodeIfPresent([PDFLoupe].self, forKey: .loupes) ?? []
        formFields = try c.decodeIfPresent([PDFStoredFormField].self, forKey: .formFields) ?? []
        metadata = try c.decodeIfPresent(PDFDocumentMetadata.self, forKey: .metadata)
        layoutIndex = PDFPageLayoutIndex(pageSizes: decodedPageSizes, pageGap: decodedPageGap, scrollMode: decodedScrollMode)
        contentRevision = UUID()
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(pdfData, forKey: .pdfData)
        try c.encode(pageSizes, forKey: .pageSizes)
        try c.encode(pageGap, forKey: .pageGap)
        try c.encode(scrollMode, forKey: .scrollMode)
        try c.encode(appearance, forKey: .appearance)
        try c.encodeIfPresent(linkedFilePath, forKey: .linkedFilePath)
        try c.encodeIfPresent(linkedBookmarkData, forKey: .linkedBookmarkData)
        try c.encode(textMarkups, forKey: .textMarkups)
        try c.encode(stickyNotes, forKey: .stickyNotes)
        try c.encode(bookmarks, forKey: .bookmarks)
        try c.encode(redactions, forKey: .redactions)
        try c.encode(loupes, forKey: .loupes)
        try c.encode(formFields, forKey: .formFields)
        try c.encodeIfPresent(metadata, forKey: .metadata)
    }

    var pageCount: Int { pageSizes.count }

    func clampedPageIndex(_ index: Int) -> Int {
        guard !pageSizes.isEmpty else { return 0 }
        return min(max(index, 0), pageSizes.count - 1)
    }

    /// Deterministic canvas-space rect for page `index` (0-based):
    /// - `.continuous` / `.singlePage`: single column (`minX = -width / 2`, vertical stack).
    /// - `.continuousHorizontal`: single horizontal strip (`minY = -height / 2`, left-to-right).
    /// - `.twoPage`: side-by-side 2-page spreads `(0,1), (2,3), ...` centered horizontally.
    func pageRect(at index: Int) -> CGRect {
        guard layoutIndex.pageRects.indices.contains(index) else { return .zero }
        return layoutIndex.pageRects[index]
    }

    /// Bounding box enclosing the spread containing `index` (in `.twoPage` mode, union of both paired pages).
    func spreadRect(for index: Int) -> CGRect {
        let safeIdx = clampedPageIndex(index)
        guard scrollMode == .twoPage else { return pageRect(at: safeIdx) }
        let leftIdx = (safeIdx / 2) * 2
        let rightIdx = leftIdx + 1
        let leftRect = pageRect(at: leftIdx)
        if rightIdx < pageSizes.count {
            return leftRect.union(pageRect(at: rightIdx))
        }
        return leftRect
    }

    /// Bounding box enclosing the entire page stack (single-column, horizontal strip, or two-page spreads).
    var totalBounds: CGRect {
        layoutIndex.totalBounds
    }

    /// Active viewport bounding region: full stack in `.continuous`/`.continuousHorizontal`/`.twoPage` mode, single page in `.singlePage` mode.
    func activeBounds(currentPageIndex: Int) -> CGRect {
        guard !pageSizes.isEmpty else { return .zero }
        switch scrollMode {
        case .continuous, .continuousHorizontal, .twoPage:
            return totalBounds
        case .singlePage:
            return pageRect(at: clampedPageIndex(currentPageIndex))
        }
    }

    /// Returns the page index containing `point`, or `nil` if `point` lies in dead gutter / desk backdrop.
    func pageIndex(at point: CGPoint, activeSinglePage: Int? = nil) -> Int? {
        guard !pageSizes.isEmpty else { return nil }
        if scrollMode == .singlePage {
            let idx = clampedPageIndex(activeSinglePage ?? 0)
            return pageRect(at: idx).contains(point) ? idx : nil
        }
        return layoutIndex.pageIndexInFullStack(at: point)
    }

    /// Fast visibility query returning all page indices intersecting `rect`.
    func visiblePageIndices(in rect: CGRect, activeSinglePage: Int? = nil) -> [Int] {
        guard !pageSizes.isEmpty, !rect.isNull, !rect.isEmpty else { return [] }
        if scrollMode == .singlePage {
            let idx = clampedPageIndex(activeSinglePage ?? 0)
            return pageRect(at: idx).intersects(rect) ? [idx] : []
        }
        return layoutIndex.visiblePageIndicesInFullStack(in: rect)
    }

    /// Page index closest vertically to `centerY` (used to live-track current page while scrolling).
    func closestPageIndex(toCenterY centerY: CGFloat) -> Int {
        guard !pageSizes.isEmpty else { return 0 }
        let cy = Double(centerY)
        if scrollMode != .continuousHorizontal && layoutIndex.isMonotonicAxis {
            let item = layoutIndex.closestAxisItem(to: cy)
            return scrollMode == .twoPage ? (item * 2) : item
        }
        if scrollMode == .twoPage {
            let rowCount = (pageSizes.count + 1) / 2
            var bestRow = 0
            var bestDist = Double.greatestFiniteMagnitude
            var y: Double = 0
            for r in 0..<rowCount {
                let l = r * 2
                let rt = l + 1
                let h = max(pageSizes[l].y, rt < pageSizes.count ? pageSizes[rt].y : 0)
                if cy >= y && cy <= y + h { return l }
                let dist = abs(cy - (y + h / 2.0))
                if dist < bestDist {
                    bestDist = dist
                    bestRow = r
                }
                y += h + pageGap
            }
            return bestRow * 2
        }
        var bestIdx = 0
        var bestDist = Double.greatestFiniteMagnitude
        var y: Double = 0
        for i in 0..<pageSizes.count {
            let h = pageSizes[i].y
            if cy >= y && cy <= y + h {
                return i
            }
            let midY = y + h / 2.0
            let dist = abs(cy - midY)
            if dist < bestDist {
                bestDist = dist
                bestIdx = i
            }
            y += h + pageGap
        }
        return bestIdx
    }

    /// Page index closest horizontally to `centerX` (used in `.continuousHorizontal` scroll mode).
    func closestPageIndex(toCenterX centerX: CGFloat) -> Int {
        guard !pageSizes.isEmpty else { return 0 }
        let cx = Double(centerX)
        if scrollMode == .continuousHorizontal && layoutIndex.isMonotonicAxis {
            return layoutIndex.closestAxisItem(to: cx)
        }
        var bestIdx = 0
        var bestDist = Double.greatestFiniteMagnitude
        var x: Double = 0
        for i in 0..<pageSizes.count {
            let w = pageSizes[i].x
            if cx >= x && cx <= x + w {
                return i
            }
            let midX = x + w / 2.0
            let dist = abs(cx - midX)
            if dist < bestDist {
                bestDist = dist
                bestIdx = i
            }
            x += w + pageGap
        }
        return bestIdx
    }

    /// Returns the page index (or spread's left page index in `.twoPage` mode) with the largest
    /// overlap along the primary scroll axis inside `visibleRect`, breaking ties by proximity to center.
    func activePageIndex(inVisibleRect visibleRect: CGRect) -> Int {
        guard !pageSizes.isEmpty else { return 0 }
        let starts = layoutIndex.axisStarts
        let ends = layoutIndex.axisEnds
        let itemCount = starts.count

        if scrollMode == .continuousHorizontal {
            let visMinX = Double(visibleRect.minX)
            let visMaxX = Double(visibleRect.maxX)
            let visMidX = Double(visibleRect.midX)
            guard visMaxX > visMinX else {
                return closestPageIndex(toCenterX: visibleRect.midX)
            }
            var bestIdx = -1
            var bestOverlap: Double = 0
            var bestCenterDist = Double.greatestFiniteMagnitude
            let firstIdx = layoutIndex.isMonotonicAxis ? layoutIndex.firstIndexWhereEndGreaterThan(visMinX) : 0
            if firstIdx < itemCount {
                for i in firstIdx..<itemCount {
                    let s = starts[i]
                    if layoutIndex.isMonotonicAxis && s >= visMaxX { break }
                    let e = ends[i]
                    let overlap = max(0, min(e, visMaxX) - max(s, visMinX))
                    if overlap > 0 {
                        let centerDist = abs(visMidX - (s + e) / 2.0)
                        if overlap > bestOverlap + 1.0 || (abs(overlap - bestOverlap) <= 1.0 && centerDist < bestCenterDist) {
                            bestOverlap = overlap
                            bestCenterDist = centerDist
                            bestIdx = i
                        }
                    }
                }
            }
            if bestIdx >= 0 {
                return bestIdx
            }
            return closestPageIndex(toCenterX: visibleRect.midX)
        }

        let visMinY = Double(visibleRect.minY)
        let visMaxY = Double(visibleRect.maxY)
        let visMidY = Double(visibleRect.midY)
        guard visMaxY > visMinY else {
            return closestPageIndex(toCenterY: visibleRect.midY)
        }

        var bestItem = -1
        var bestOverlap: Double = 0
        var bestCenterDist = Double.greatestFiniteMagnitude
        let firstItem = layoutIndex.isMonotonicAxis ? layoutIndex.firstIndexWhereEndGreaterThan(visMinY) : 0
        if firstItem < itemCount {
            for idx in firstItem..<itemCount {
                let s = starts[idx]
                if layoutIndex.isMonotonicAxis && s >= visMaxY { break }
                let e = ends[idx]
                let overlap = max(0, min(e, visMaxY) - max(s, visMinY))
                if overlap > 0 {
                    let centerDist = abs(visMidY - (s + e) / 2.0)
                    if overlap > bestOverlap + 1.0 || (abs(overlap - bestOverlap) <= 1.0 && centerDist < bestCenterDist) {
                        bestOverlap = overlap
                        bestCenterDist = centerDist
                        bestItem = idx
                    }
                }
            }
        }
        if bestItem >= 0 {
            return scrollMode == .twoPage ? (bestItem * 2) : bestItem
        }
        return closestPageIndex(toCenterY: visibleRect.midY)
    }

    /// Scale that fits one complete page (or spread in `.twoPage` mode) inside `viewportSize` with comfortable margins.
    func pageFitScale(for viewportSize: CGSize, pageIndex: Int) -> CGFloat {
        guard !pageSizes.isEmpty, viewportSize.width > 0, viewportSize.height > 0 else { return 1.0 }
        let pr = spreadRect(for: pageIndex)
        guard pr.width > 0, pr.height > 0 else { return 1.0 }
        let padX = min(CGFloat(48), viewportSize.width * 0.15)
        let padY = min(CGFloat(120), viewportSize.height * 0.25)
        let availW = max(viewportSize.width - padX, 40)
        let availH = max(viewportSize.height - padY, 40)
        return min(availW / pr.width, availH / pr.height)
    }

    /// Comfortable initial / "Fit Page" scale for the current scroll mode.
    func defaultDisplayScale(for viewportSize: CGSize, pageIndex: Int) -> CGFloat {
        let safeIdx = clampedPageIndex(pageIndex)
        let fullPageFit = pageFitScale(for: viewportSize, pageIndex: safeIdx)
        let minScale = max(0.15, fullPageFit * 0.85)
        switch scrollMode {
        case .singlePage, .twoPage, .continuousHorizontal:
            return min(max(fullPageFit, minScale), 6.0)
        case .continuous:
            let pr = pageRect(at: safeIdx)
            guard pr.width > 0 else { return min(max(fullPageFit, minScale), 6.0) }
            let padX = min(CGFloat(64), viewportSize.width * 0.16)
            let widthFit = max(viewportSize.width - padX, 40) / pr.width
            // On wide screens keep comfortable reading zoom (~1.25x max) while never smaller than fullPageFit
            let preferred = max(fullPageFit, min(widthFit, 1.25))
            return min(max(preferred, minScale), 6.0)
        }
    }

    /// Tightly clamps `(offset, scale)` to the bounded document region so users never wander into empty void.
    /// When `lockScale` is true (PDF Zoom Lock), `scale` is preserved verbatim and only `offset` is clamped.
    func clampedViewport(
        offset: CGSize,
        scale: CGFloat,
        viewportSize: CGSize,
        currentPageIndex: Int,
        lockScale: Bool = false
    ) -> (offset: CGSize, scale: CGFloat) {
        guard !pageSizes.isEmpty, viewportSize.width > 0, viewportSize.height > 0 else {
            return (offset, lockScale ? max(scale, 0.01) : min(max(scale, 0.15), 6.0))
        }
        let safeIdx = clampedPageIndex(currentPageIndex)
        let fitScale = pageFitScale(for: viewportSize, pageIndex: safeIdx)
        let minScale = max(0.15, fitScale * 0.85)
        let maxScale: CGFloat = 6.0
        let s = lockScale ? max(scale, 0.01) : min(max(scale, minScale), maxScale)

        let bounds = activeBounds(currentPageIndex: safeIdx)
        let topMargin = min(CGFloat(72), viewportSize.height * 0.16)
        let bottomMargin = min(CGFloat(48), viewportSize.height * 0.10)
        let sideMargin: CGFloat = scrollMode == .continuousHorizontal ? min(CGFloat(56), viewportSize.width * 0.10) : 0

        let scaledW = bounds.width * s
        let clampedX: CGFloat
        // Lock horizontally centered whenever the content fits within the viewport width (zero side wobble)
        if scaledW + sideMargin * 2 <= viewportSize.width + 1.0 {
            clampedX = viewportSize.width / 2 - bounds.midX * s
        } else {
            let minOffX = (viewportSize.width - sideMargin) - bounds.maxX * s
            let maxOffX = sideMargin - bounds.minX * s
            clampedX = min(max(offset.width, minOffX), maxOffX)
        }

        let scaledH = bounds.height * s
        let clampedY: CGFloat
        if scrollMode == .continuousHorizontal {
            let activePage = spreadRect(for: safeIdx)
            let activeH = activePage.height * s
            // Strictly lock vertically whenever the active page fits within the viewport height (zero vertical wobble)
            if activeH <= viewportSize.height + 1.0 {
                let topShift = min(CGFloat(12), max(0, (viewportSize.height - scaledH) / 2))
                clampedY = viewportSize.height / 2 + topShift - activePage.midY * s
            } else {
                let minOffY = (viewportSize.height - bottomMargin) - activePage.maxY * s
                let maxOffY = topMargin - activePage.minY * s
                clampedY = min(max(offset.height, minOffY), maxOffY)
            }
        } else if scaledH + topMargin + bottomMargin <= viewportSize.height {
            let centerY = (topMargin + (viewportSize.height - bottomMargin)) / 2
            clampedY = centerY - bounds.midY * s
        } else {
            let minOffY = (viewportSize.height - bottomMargin) - bounds.maxY * s
            let maxOffY = topMargin - bounds.minY * s
            clampedY = min(max(offset.height, minOffY), maxOffY)
        }

        return (CGSize(width: clampedX, height: clampedY), s)
    }

    /// Scale that fits the current page (or two-page spread) cleanly to the viewport width.
    func fitWidthScale(for viewportSize: CGSize, pageIndex: Int) -> CGFloat {
        let safeIdx = clampedPageIndex(pageIndex)
        let pr = spreadRect(for: safeIdx)
        guard pr.width > 0, viewportSize.width > 0 else { return 1.0 }
        let padX = min(CGFloat(36), viewportSize.width * 0.08)
        let availW = max(viewportSize.width - padX, 40)
        return min(max(availW / pr.width, 0.15), 6.0)
    }

    /// Scale that fits the full height of the current page (or spread) cleanly within the viewport height.
    func fitHeightScale(for viewportSize: CGSize, pageIndex: Int) -> CGFloat {
        let safeIdx = clampedPageIndex(pageIndex)
        let pr = spreadRect(for: safeIdx)
        guard pr.height > 0, viewportSize.height > 0 else { return 1.0 }
        let padY = min(CGFloat(104), viewportSize.height * 0.22)
        let availH = max(viewportSize.height - padY, 40)
        return min(max(availH / pr.height, 0.15), 6.0)
    }

    /// Computes a clamped viewport for the given `PDFZoomMode` (`fitWidth`, `fitHeight`, or `free`).
    func viewport(
        for zoomMode: PDFZoomMode,
        pageIndex: Int,
        viewportSize: CGSize,
        currentOffset: CGSize? = nil,
        currentScale: CGFloat? = nil
    ) -> (offset: CGSize, scale: CGFloat) {
        let safeIdx = clampedPageIndex(pageIndex)
        let pr = spreadRect(for: safeIdx)
        switch zoomMode {
        case .fitHeight:
            let targetScale = fitHeightScale(for: viewportSize, pageIndex: safeIdx)
            return viewportForPage(safeIdx, scale: targetScale, viewportSize: viewportSize)
        case .fitWidth:
            let targetScale = fitWidthScale(for: viewportSize, pageIndex: safeIdx)
            if scrollMode == .continuousHorizontal {
                return viewportForPage(safeIdx, scale: targetScale, viewportSize: viewportSize)
            }
            if let curOff = currentOffset, let curScale = currentScale, curScale > 0.01, scrollMode != .singlePage {
                let centerCanvasY = (viewportSize.height / 2 - curOff.height) / curScale
                let rawOffset = CGSize(
                    width: viewportSize.width / 2 - pr.midX * targetScale,
                    height: viewportSize.height / 2 - centerCanvasY * targetScale
                )
                return clampedViewport(offset: rawOffset, scale: targetScale, viewportSize: viewportSize, currentPageIndex: safeIdx)
            }
            return viewportForPage(safeIdx, scale: targetScale, viewportSize: viewportSize)
        case .free:
            let targetScale: CGFloat = 1.0
            if scrollMode == .continuousHorizontal {
                if let curOff = currentOffset, let curScale = currentScale, curScale > 0.01 {
                    let centerCanvasX = (viewportSize.width / 2 - curOff.width) / curScale
                    let rawOffset = CGSize(
                        width: viewportSize.width / 2 - centerCanvasX * targetScale,
                        height: viewportSize.height / 2 - pr.midY * targetScale
                    )
                    return clampedViewport(offset: rawOffset, scale: targetScale, viewportSize: viewportSize, currentPageIndex: safeIdx)
                }
                return viewportForPage(safeIdx, scale: targetScale, viewportSize: viewportSize)
            }
            if let curOff = currentOffset, let curScale = currentScale, curScale > 0.01, scrollMode != .singlePage {
                let centerCanvasY = (viewportSize.height / 2 - curOff.height) / curScale
                let rawOffset = CGSize(
                    width: viewportSize.width / 2 - pr.midX * targetScale,
                    height: viewportSize.height / 2 - centerCanvasY * targetScale
                )
                return clampedViewport(offset: rawOffset, scale: targetScale, viewportSize: viewportSize, currentPageIndex: safeIdx)
            }
            return viewportForPage(safeIdx, scale: targetScale, viewportSize: viewportSize)
        }
    }

    /// Returns true when the outer window is shrinking horizontally and the active PDF
    /// page/spread's right edge has no margin left on the right side of the canvas pane.
    func shouldAutoCollapseSidebarOnHorizontalShrink(
        pageIndex: Int,
        zoomMode: PDFZoomMode,
        isZoomLocked: Bool,
        currentOffset: CGSize,
        currentScale: CGFloat,
        previousOuterWidth: CGFloat,
        newOuterWidth: CGFloat,
        newCanvasPaneSize: CGSize,
        marginThreshold: CGFloat = 1.5
    ) -> Bool {
        guard !pageSizes.isEmpty, newCanvasPaneSize.height > 0 else {
            return false
        }
        guard previousOuterWidth > 0, newOuterWidth < previousOuterWidth - 0.5 else {
            return false
        }
        if newCanvasPaneSize.width <= 0 {
            return true
        }
        let safeIdx = clampedPageIndex(pageIndex)
        let effective: (offset: CGSize, scale: CGFloat)
        if zoomMode != .free && !isZoomLocked {
            effective = viewport(
                for: zoomMode,
                pageIndex: safeIdx,
                viewportSize: newCanvasPaneSize,
                currentOffset: currentOffset,
                currentScale: currentScale
            )
        } else {
            effective = clampedViewport(
                offset: currentOffset,
                scale: currentScale,
                viewportSize: newCanvasPaneSize,
                currentPageIndex: safeIdx
            )
        }
        let pr = spreadRect(for: safeIdx)
        let pageScreenRight = pr.maxX * effective.scale + effective.offset.width
        let rightMargin = newCanvasPaneSize.width - pageScreenRight
        return rightMargin <= marginThreshold
    }

    /// Computes a clamped viewport framing page `index` (top-aligned in continuous mode, centered in single-page mode).
    func viewportForPage(
        _ index: Int,
        scale: CGFloat? = nil,
        viewportSize: CGSize,
        lockScale: Bool = false
    ) -> (offset: CGSize, scale: CGFloat) {
        let safeIdx = clampedPageIndex(index)
        let targetScale = scale ?? defaultDisplayScale(for: viewportSize, pageIndex: safeIdx)
        let pr = spreadRect(for: safeIdx)
        let topMargin = min(CGFloat(72), viewportSize.height * 0.16)
        let rawOffset: CGSize
        switch scrollMode {
        case .singlePage, .continuousHorizontal:
            let bottomMargin = min(CGFloat(48), viewportSize.height * 0.10)
            let centerY = (topMargin + (viewportSize.height - bottomMargin)) / 2
            rawOffset = CGSize(
                width: viewportSize.width / 2 - pr.midX * targetScale,
                height: centerY - pr.midY * targetScale
            )
        case .continuous, .twoPage:
            rawOffset = CGSize(
                width: viewportSize.width / 2 - pr.midX * targetScale,
                height: topMargin - pr.minY * targetScale
            )
        }
        return clampedViewport(
            offset: rawOffset,
            scale: targetScale,
            viewportSize: viewportSize,
            currentPageIndex: safeIdx,
            lockScale: lockScale
        )
    }

    /// Returns the best-matching page index for an annotation whose canvas bounding box is `bounds`
    /// (preferring exact center containment, then largest intersection area, then nearest page center).
    func owningPageIndex(for bounds: CGRect) -> Int? {
        layoutIndex.owningPageIndex(for: bounds)
    }

    /// Computes the `(dx, dy)` origin translation from `self`'s page layout to `target`'s layout for each page index.
    func pageTranslationDeltas(to target: PDFCanvasDocument) -> [CGSize] {
        let selfRects = layoutIndex.pageRects
        let targetRects = target.layoutIndex.pageRects
        let count = min(selfRects.count, targetRects.count)
        guard count > 0 else { return [] }
        var deltas: [CGSize] = []
        deltas.reserveCapacity(count)
        for i in 0..<count {
            let oldR = selfRects[i]
            let newR = targetRects[i]
            deltas.append(CGSize(width: newR.minX - oldR.minX, height: newR.minY - oldR.minY))
        }
        return deltas
    }
}

/// A bookmarked viewport region ("Scene") on the infinite canvas, stored as the
/// canvas-space center point and zoom scale so it frames the same area across
/// different screen sizes (Mac and iPad).
nonisolated struct CanvasScene: Identifiable, Codable, Equatable, Sendable {
    var id: UUID
    var name: String
    var centerX: Double
    var centerY: Double
    var scale: Double

    init(id: UUID = UUID(), name: String, center: CGPoint, scale: CGFloat) {
        self.id = id
        self.name = name
        self.centerX = Double(center.x)
        self.centerY = Double(center.y)
        self.scale = Double(scale)
    }

    init(id: UUID = UUID(), name: String, centerX: Double, centerY: Double, scale: Double) {
        self.id = id
        self.name = name
        self.centerX = centerX
        self.centerY = centerY
        self.scale = scale
    }

    enum CodingKeys: String, CodingKey {
        case id, name, centerX, centerY, scale
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        name = (try? c.decode(String.self, forKey: .name)) ?? "Scene"
        centerX = (try? c.decode(Double.self, forKey: .centerX)) ?? 0
        centerY = (try? c.decode(Double.self, forKey: .centerY)) ?? 0
        let decodedScale = (try? c.decode(Double.self, forKey: .scale)) ?? 1.0
        scale = decodedScale > 0 ? decodedScale : 1.0
    }

    var center: CGPoint {
        CGPoint(x: centerX, y: centerY)
    }

    var cgScale: CGFloat {
        CGFloat(scale)
    }
}

/// View mode for Markdown Document workspace.
nonisolated enum MarkdownViewMode: String, Codable, CaseIterable, Sendable {
    case read
    case split
    case edit

    var title: String {
        switch self {
        case .read: return "Read"
        case .split: return "Split"
        case .edit: return "Edit"
        }
    }

    var systemImage: String {
        switch self {
        case .read: return "doc.richtext"
        case .split: return "rectangle.split.2x1"
        case .edit: return "pencil.line"
        }
    }
}

/// Font family choice for rendered Markdown reader.
nonisolated enum MarkdownFontFamily: String, Codable, CaseIterable, Sendable {
    case sans
    case serif
    case mono

    var title: String {
        switch self {
        case .sans: return "Sans"
        case .serif: return "Serif"
        case .mono: return "Mono"
        }
    }
}

/// Reading column width preset for rendered Markdown reader.
nonisolated enum MarkdownPageWidth: String, Codable, CaseIterable, Sendable {
    case narrow
    case comfortable
    case wide

    var title: String {
        switch self {
        case .narrow: return "Narrow"
        case .comfortable: return "Comfortable"
        case .wide: return "Wide"
        }
    }

    var maxWidthCSS: String {
        switch self {
        case .narrow: return "640px"
        case .comfortable: return "800px"
        case .wide: return "1080px"
        }
    }
}

/// Saved heading bookmark persisted with a Markdown document.
nonisolated struct MarkdownBookmark: Identifiable, Codable, Equatable, Sendable {
    var id: String
    var headingId: String
    var title: String
    var line: Int
    var createdAt: Double

    init(
        id: String = UUID().uuidString,
        headingId: String,
        title: String,
        line: Int,
        createdAt: Double = Date().timeIntervalSince1970 * 1000
    ) {
        self.id = id
        self.headingId = headingId
        self.title = title
        self.line = line
        self.createdAt = createdAt
    }
}

/// Strictly portable JSON payload for `.wb` cross-platform interchange (omits local file paths & bookmarks).
nonisolated struct PortableMarkdownPayload: Codable, Equatable, Sendable {
    var source: String
    var fileName: String?
    var viewMode: MarkdownViewMode
    var fontSize: Double
    var fontFamily: MarkdownFontFamily
    var pageWidth: MarkdownPageWidth
    var warmPaper: Bool
    var bookmarks: [MarkdownBookmark]
    var embeddedAssets: [String: String]?

    enum CodingKeys: String, CodingKey {
        case source, fileName, viewMode, fontSize, fontFamily, pageWidth, warmPaper, bookmarks, embeddedAssets
    }

    init(
        source: String,
        fileName: String? = nil,
        viewMode: MarkdownViewMode = .read,
        fontSize: Double = 16.0,
        fontFamily: MarkdownFontFamily = .sans,
        pageWidth: MarkdownPageWidth = .comfortable,
        warmPaper: Bool = false,
        bookmarks: [MarkdownBookmark] = [],
        embeddedAssets: [String: String]? = nil
    ) {
        self.source = source
        self.fileName = fileName
        self.viewMode = viewMode
        self.fontSize = fontSize
        self.fontFamily = fontFamily
        self.pageWidth = pageWidth
        self.warmPaper = warmPaper
        self.bookmarks = bookmarks
        self.embeddedAssets = embeddedAssets
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? ""
        fileName = try c.decodeIfPresent(String.self, forKey: .fileName)
        viewMode = try c.decodeIfPresent(MarkdownViewMode.self, forKey: .viewMode) ?? .read
        let rawFont = try c.decodeIfPresent(Double.self, forKey: .fontSize) ?? 16.0
        fontSize = min(max(rawFont, 12.0), 26.0)
        fontFamily = try c.decodeIfPresent(MarkdownFontFamily.self, forKey: .fontFamily) ?? .sans
        pageWidth = try c.decodeIfPresent(MarkdownPageWidth.self, forKey: .pageWidth) ?? .comfortable
        warmPaper = try c.decodeIfPresent(Bool.self, forKey: .warmPaper) ?? false
        bookmarks = try c.decodeIfPresent([MarkdownBookmark].self, forKey: .bookmarks) ?? []
        embeddedAssets = try c.decodeIfPresent([String: String].self, forKey: .embeddedAssets)
    }
}

/// Backing Markdown document model for first-class Markdown reading, editing, and live disk sync.
/// Portable `.wb` serialization encodes ONLY the cross-platform portable keys and omits local-only
/// `linkedFilePath` and `linkedBookmarkData`.
nonisolated struct MarkdownDocument: Codable, Equatable, Sendable {
    var source: String
    var fileName: String?
    var viewMode: MarkdownViewMode
    var fontSize: Double
    var fontFamily: MarkdownFontFamily
    var pageWidth: MarkdownPageWidth
    var warmPaper: Bool
    var bookmarks: [MarkdownBookmark]
    var embeddedAssets: [String: String]?

    // Local-only non-portable metadata (stored only in internal StoredMarkdownRef, never in portable .wb)
    var linkedFilePath: String?
    var linkedBookmarkData: Data?

    enum CodingKeys: String, CodingKey {
        case source, fileName, viewMode, fontSize, fontFamily, pageWidth, warmPaper, bookmarks, embeddedAssets
    }

    var isLinkedToDisk: Bool {
        (linkedFilePath != nil && !(linkedFilePath?.isEmpty ?? true)) || linkedBookmarkData != nil
    }

    var portablePayload: PortableMarkdownPayload {
        PortableMarkdownPayload(
            source: source,
            fileName: fileName,
            viewMode: viewMode,
            fontSize: fontSize,
            fontFamily: fontFamily,
            pageWidth: pageWidth,
            warmPaper: warmPaper,
            bookmarks: bookmarks,
            embeddedAssets: embeddedAssets
        )
    }

    init(
        source: String = "",
        fileName: String? = nil,
        viewMode: MarkdownViewMode = .read,
        fontSize: Double = 16.0,
        fontFamily: MarkdownFontFamily = .sans,
        pageWidth: MarkdownPageWidth = .comfortable,
        warmPaper: Bool = false,
        bookmarks: [MarkdownBookmark] = [],
        embeddedAssets: [String: String]? = nil,
        linkedFilePath: String? = nil,
        linkedBookmarkData: Data? = nil
    ) {
        self.source = source
        self.fileName = fileName
        self.viewMode = viewMode
        self.fontSize = min(max(fontSize, 12.0), 26.0)
        self.fontFamily = fontFamily
        self.pageWidth = pageWidth
        self.warmPaper = warmPaper
        self.bookmarks = bookmarks
        self.embeddedAssets = embeddedAssets
        self.linkedFilePath = linkedFilePath
        self.linkedBookmarkData = linkedBookmarkData
    }

    init(
        portable: PortableMarkdownPayload,
        linkedFilePath: String? = nil,
        linkedBookmarkData: Data? = nil
    ) {
        self.source = portable.source
        self.fileName = portable.fileName
        self.viewMode = portable.viewMode
        self.fontSize = min(max(portable.fontSize, 12.0), 26.0)
        self.fontFamily = portable.fontFamily
        self.pageWidth = portable.pageWidth
        self.warmPaper = portable.warmPaper
        self.bookmarks = portable.bookmarks
        self.embeddedAssets = portable.embeddedAssets
        self.linkedFilePath = linkedFilePath
        self.linkedBookmarkData = linkedBookmarkData
    }

    init(from decoder: Decoder) throws {
        let portable = try PortableMarkdownPayload(from: decoder)
        self.init(portable: portable, linkedFilePath: nil, linkedBookmarkData: nil)
    }

    func encode(to encoder: Encoder) throws {
        try portablePayload.encode(to: encoder)
    }
}

/// Portable serialized contents of a `.wb` board file (JSON-compatible for export/import).
nonisolated struct SaveData: Codable, Sendable {
    let strokes: [Stroke]
    let placedImages: [PlacedImage]
    let fills: [FillShape]
    let scenes: [CanvasScene]
    let shapes: [CanvasShape]
    let textLabels: [TextLabel]
    var pdfDocument: PDFCanvasDocument?
    var markdownDocument: MarkdownDocument?

    enum CodingKeys: String, CodingKey {
        case strokes, placedImages, fills, scenes, shapes, textLabels, pdfDocument, markdownDocument
    }

    init(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        scenes: [CanvasScene] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        pdfDocument: PDFCanvasDocument? = nil,
        markdownDocument: MarkdownDocument? = nil
    ) {
        self.strokes = strokes
        self.placedImages = placedImages
        self.fills = fills
        self.scenes = scenes
        self.shapes = shapes
        self.textLabels = textLabels
        self.pdfDocument = pdfDocument
        self.markdownDocument = markdownDocument
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        strokes = try c.decodeIfPresent([Stroke].self, forKey: .strokes) ?? []
        placedImages = try c.decodeIfPresent([PlacedImage].self, forKey: .placedImages) ?? []
        fills = try c.decodeIfPresent([FillShape].self, forKey: .fills) ?? []
        scenes = try c.decodeIfPresent([CanvasScene].self, forKey: .scenes) ?? []
        shapes = try c.decodeIfPresent([CanvasShape].self, forKey: .shapes) ?? []
        textLabels = try c.decodeIfPresent([TextLabel].self, forKey: .textLabels) ?? []
        pdfDocument = try c.decodeIfPresent(PDFCanvasDocument.self, forKey: .pdfDocument)
        markdownDocument = try c.decodeIfPresent(MarkdownDocument.self, forKey: .markdownDocument)
    }
}

/// Fast internal on-disk representation: binary plist + external image asset refs
/// so auto-save never re-encodes megabytes of base64 image data on every stroke.
private nonisolated struct StoredImageRef: Codable, Sendable {
    let id: UUID
    let position: CodablePoint
    let size: CodablePoint
    let rotation: Double
    let hasBorder: Bool
    let blurEdges: Bool
    let caption: String?

    enum CodingKeys: String, CodingKey {
        case id, position, size, rotation, hasBorder, blurEdges, caption
    }

    init(
        id: UUID,
        position: CodablePoint,
        size: CodablePoint,
        rotation: Double = 0,
        hasBorder: Bool = false,
        blurEdges: Bool = false,
        caption: String? = nil
    ) {
        self.id = id
        self.position = position
        self.size = size
        self.rotation = rotation
        self.hasBorder = hasBorder
        self.blurEdges = blurEdges
        self.caption = caption
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        position = try c.decode(CodablePoint.self, forKey: .position)
        size = try c.decode(CodablePoint.self, forKey: .size)
        rotation = try c.decodeIfPresent(Double.self, forKey: .rotation) ?? 0
        hasBorder = try c.decodeIfPresent(Bool.self, forKey: .hasBorder) ?? false
        blurEdges = try c.decodeIfPresent(Bool.self, forKey: .blurEdges) ?? false
        caption = try c.decodeIfPresent(String.self, forKey: .caption)
    }
}

private nonisolated struct StoredPDFRef: Codable, Sendable {
    let assetName: String
    let pageSizes: [CodablePoint]
    let pageGap: Double
    let scrollMode: PDFScrollMode
    let appearance: PDFPageAppearance
    let linkedFilePath: String?
    let linkedBookmarkData: Data?
    let extras: PDFExtrasPayload?

    init(
        assetName: String,
        pageSizes: [CodablePoint],
        pageGap: Double,
        scrollMode: PDFScrollMode,
        appearance: PDFPageAppearance,
        linkedFilePath: String? = nil,
        linkedBookmarkData: Data? = nil,
        extras: PDFExtrasPayload? = nil
    ) {
        self.assetName = assetName
        self.pageSizes = pageSizes
        self.pageGap = pageGap
        self.scrollMode = scrollMode
        self.appearance = appearance
        self.linkedFilePath = linkedFilePath
        self.linkedBookmarkData = linkedBookmarkData
        self.extras = (extras?.isEmpty == false) ? extras : nil
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        assetName = try c.decodeIfPresent(String.self, forKey: .assetName) ?? ""
        pageSizes = try c.decodeIfPresent([CodablePoint].self, forKey: .pageSizes) ?? []
        pageGap = try c.decodeIfPresent(Double.self, forKey: .pageGap) ?? 24.0
        scrollMode = try c.decodeIfPresent(PDFScrollMode.self, forKey: .scrollMode) ?? .continuous
        appearance = try c.decodeIfPresent(PDFPageAppearance.self, forKey: .appearance) ?? .original
        linkedFilePath = try c.decodeIfPresent(String.self, forKey: .linkedFilePath)
        linkedBookmarkData = try c.decodeIfPresent(Data.self, forKey: .linkedBookmarkData)
        extras = try c.decodeIfPresent(PDFExtrasPayload.self, forKey: .extras)
    }
}

private nonisolated struct StoredMarkdownRef: Codable, Sendable {
    let source: String
    let fileName: String?
    let viewMode: MarkdownViewMode
    let fontSize: Double
    let fontFamily: MarkdownFontFamily
    let pageWidth: MarkdownPageWidth
    let warmPaper: Bool
    let bookmarks: [MarkdownBookmark]
    /// Legacy inline base64/data-URI assets (preserved for backward-compatible decode of older v7 files).
    let embeddedAssets: [String: String]?
    /// Externalized content-addressed asset filenames inside `.assets/` (maps asset key -> `"md_<sha256>.asset"`).
    let embeddedAssetRefs: [String: String]?
    let linkedFilePath: String?
    let linkedBookmarkData: Data?

    enum CodingKeys: String, CodingKey {
        case source, fileName, viewMode, fontSize, fontFamily, pageWidth, warmPaper, bookmarks, embeddedAssets, embeddedAssetRefs
        case linkedFilePath, linkedBookmarkData
    }

    init(
        from doc: MarkdownDocument,
        inlineEmbeddedAssets: [String: String]? = nil,
        embeddedAssetRefs: [String: String]? = nil
    ) {
        self.source = doc.source
        self.fileName = doc.fileName
        self.viewMode = doc.viewMode
        self.fontSize = doc.fontSize
        self.fontFamily = doc.fontFamily
        self.pageWidth = doc.pageWidth
        self.warmPaper = doc.warmPaper
        self.bookmarks = doc.bookmarks
        self.embeddedAssets = inlineEmbeddedAssets
        self.embeddedAssetRefs = embeddedAssetRefs
        self.linkedFilePath = doc.linkedFilePath
        self.linkedBookmarkData = doc.linkedBookmarkData
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? ""
        fileName = try c.decodeIfPresent(String.self, forKey: .fileName)
        viewMode = try c.decodeIfPresent(MarkdownViewMode.self, forKey: .viewMode) ?? .read
        let rawFont = try c.decodeIfPresent(Double.self, forKey: .fontSize) ?? 16.0
        fontSize = min(max(rawFont, 12.0), 26.0)
        fontFamily = try c.decodeIfPresent(MarkdownFontFamily.self, forKey: .fontFamily) ?? .sans
        pageWidth = try c.decodeIfPresent(MarkdownPageWidth.self, forKey: .pageWidth) ?? .comfortable
        warmPaper = try c.decodeIfPresent(Bool.self, forKey: .warmPaper) ?? false
        bookmarks = try c.decodeIfPresent([MarkdownBookmark].self, forKey: .bookmarks) ?? []
        embeddedAssets = try c.decodeIfPresent([String: String].self, forKey: .embeddedAssets)
        embeddedAssetRefs = try c.decodeIfPresent([String: String].self, forKey: .embeddedAssetRefs)
        linkedFilePath = try c.decodeIfPresent(String.self, forKey: .linkedFilePath)
        linkedBookmarkData = try c.decodeIfPresent(Data.self, forKey: .linkedBookmarkData)
    }

    func toMarkdownDocument(resolvedAssets: [String: String]? = nil) -> MarkdownDocument {
        MarkdownDocument(
            source: source,
            fileName: fileName,
            viewMode: viewMode,
            fontSize: fontSize,
            fontFamily: fontFamily,
            pageWidth: pageWidth,
            warmPaper: warmPaper,
            bookmarks: bookmarks,
            embeddedAssets: resolvedAssets ?? embeddedAssets,
            linkedFilePath: linkedFilePath,
            linkedBookmarkData: linkedBookmarkData
        )
    }
}

private nonisolated struct BinaryBoardData: Codable, Sendable {
    let version: Int
    let strokes: [Stroke]
    let imageRefs: [StoredImageRef]
    let fills: [FillShape]
    let scenes: [CanvasScene]
    let shapes: [CanvasShape]
    let textLabels: [TextLabel]
    let pdfRef: StoredPDFRef?
    let markdownRef: StoredMarkdownRef?

    enum CodingKeys: String, CodingKey {
        case version, strokes, imageRefs, fills, scenes, shapes, textLabels, pdfRef, markdownRef
    }

    init(
        version: Int,
        strokes: [Stroke],
        imageRefs: [StoredImageRef],
        fills: [FillShape] = [],
        scenes: [CanvasScene] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        pdfRef: StoredPDFRef? = nil,
        markdownRef: StoredMarkdownRef? = nil
    ) {
        self.version = version
        self.strokes = strokes
        self.imageRefs = imageRefs
        self.fills = fills
        self.scenes = scenes
        self.shapes = shapes
        self.textLabels = textLabels
        self.pdfRef = pdfRef
        self.markdownRef = markdownRef
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decode(Int.self, forKey: .version)
        strokes = try c.decode([Stroke].self, forKey: .strokes)
        imageRefs = try c.decode([StoredImageRef].self, forKey: .imageRefs)
        fills = try c.decodeIfPresent([FillShape].self, forKey: .fills) ?? []
        scenes = try c.decodeIfPresent([CanvasScene].self, forKey: .scenes) ?? []
        shapes = try c.decodeIfPresent([CanvasShape].self, forKey: .shapes) ?? []
        textLabels = try c.decodeIfPresent([TextLabel].self, forKey: .textLabels) ?? []
        pdfRef = try c.decodeIfPresent(StoredPDFRef.self, forKey: .pdfRef)
        markdownRef = try c.decodeIfPresent(StoredMarkdownRef.self, forKey: .markdownRef)
    }
}

nonisolated struct BoardMeta: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var created: Date
    var modified: Date
    var isPinned: Bool
    var pdfPageCount: Int?
    var isUnimported: Bool
    var linkedPDFPath: String?
    var sourcePDFHash: String?
    var isMarkdown: Bool
    var markdownWordCount: Int?
    var sourceMarkdownHash: String?
    var linkedMarkdownPath: String?
    var sourceWBHash: String?
    var linkedWBPath: String?

    enum CodingKeys: String, CodingKey {
        case id, name, created, modified, isPinned, pdfPageCount, isUnimported, linkedPDFPath, sourcePDFHash
        case isMarkdown, markdownWordCount, sourceMarkdownHash, linkedMarkdownPath
        case sourceWBHash, linkedWBPath
    }

    init(
        id: String,
        name: String,
        created: Date,
        modified: Date,
        isPinned: Bool = false,
        pdfPageCount: Int? = nil,
        isUnimported: Bool = false,
        linkedPDFPath: String? = nil,
        sourcePDFHash: String? = nil,
        isMarkdown: Bool = false,
        markdownWordCount: Int? = nil,
        sourceMarkdownHash: String? = nil,
        linkedMarkdownPath: String? = nil,
        sourceWBHash: String? = nil,
        linkedWBPath: String? = nil
    ) {
        self.id = id
        self.name = name
        self.created = created
        self.modified = modified
        self.isPinned = isPinned
        self.pdfPageCount = pdfPageCount
        self.isUnimported = isUnimported
        self.linkedPDFPath = linkedPDFPath
        self.sourcePDFHash = sourcePDFHash
        self.isMarkdown = isMarkdown
        self.markdownWordCount = markdownWordCount
        self.sourceMarkdownHash = sourceMarkdownHash
        self.linkedMarkdownPath = linkedMarkdownPath
        self.sourceWBHash = sourceWBHash
        self.linkedWBPath = linkedWBPath
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        created = try c.decode(Date.self, forKey: .created)
        modified = try c.decode(Date.self, forKey: .modified)
        isPinned = try c.decodeIfPresent(Bool.self, forKey: .isPinned) ?? false
        pdfPageCount = try c.decodeIfPresent(Int.self, forKey: .pdfPageCount)
        isUnimported = try c.decodeIfPresent(Bool.self, forKey: .isUnimported) ?? false
        linkedPDFPath = try c.decodeIfPresent(String.self, forKey: .linkedPDFPath)
        sourcePDFHash = try c.decodeIfPresent(String.self, forKey: .sourcePDFHash)
        isMarkdown = try c.decodeIfPresent(Bool.self, forKey: .isMarkdown) ?? false
        markdownWordCount = try c.decodeIfPresent(Int.self, forKey: .markdownWordCount)
        sourceMarkdownHash = try c.decodeIfPresent(String.self, forKey: .sourceMarkdownHash)
        linkedMarkdownPath = try c.decodeIfPresent(String.self, forKey: .linkedMarkdownPath)
        sourceWBHash = try c.decodeIfPresent(String.self, forKey: .sourceWBHash)
        linkedWBPath = try c.decodeIfPresent(String.self, forKey: .linkedWBPath)
    }
}

nonisolated struct BoardFolder: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var boardIds: [String]
}

nonisolated struct BoardIndex: Codable, Equatable, Sendable {
    var boards: [BoardMeta]
    var folders: [BoardFolder]
}

nonisolated struct TrashEntry: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let deletedAt: Date
    let fileName: String?

    enum CodingKeys: String, CodingKey {
        case id, name, deletedAt, fileName
    }

    init(id: String, name: String, deletedAt: Date, fileName: String? = nil) {
        self.id = id
        self.name = name
        self.deletedAt = deletedAt
        self.fileName = fileName
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        deletedAt = try c.decode(Date.self, forKey: .deletedAt)
        fileName = try c.decodeIfPresent(String.self, forKey: .fileName)
    }
}

enum BoardStoreError: LocalizedError {
    case directoryUnavailable
    case corruptedIndex(backupURL: URL?, underlying: Error)
    case boardNotFound(String)
    case trashEntryNotFound(String)
    case ioFailure(String, Error)

    var errorDescription: String? {
        switch self {
        case .directoryUnavailable:
            return "Could not access the application boards directory."
        case .corruptedIndex(let backup, _):
            if let backup {
                return "The board index was unreadable and was backed up to \(backup.lastPathComponent)."
            }
            return "The board index could not be read."
        case .boardNotFound(let id):
            return "Board \(id) could not be found on disk."
        case .trashEntryNotFound(let id):
            return "Trashed board \(id) could not be found."
        case .ioFailure(let context, let error):
            return "\(context): \(error.localizedDescription)"
        }
    }
}

/// Manages atomic disk I/O for boards, external image assets, disk thumbnails,
/// folders, and the 30-day trash directory.
/// Explicitly `nonisolated` so background `ioQueue` and `thumbnailQueue` work
/// never contends with or deadlocks against `@MainActor`.
nonisolated final class BoardStore: @unchecked Sendable {
    static let shared = BoardStore()

    let baseDirectory: URL
    private let fileManager: FileManager
    private let ioQueue = DispatchQueue(label: "com.whiteboard.boardstore.io", qos: .utility)
    private let ioQueueKey = DispatchSpecificKey<Bool>()
    private let writeGenLock = NSLock()
    private var boardWriteGenerations: [String: UInt64] = [:]
    private let hashCacheLock = NSLock()
    /// Caches `(contentRevision, byteCount)` -> `"pdf_<sha256>.pdf"` so auto-saves skip re-hashing unchanged PDFs.
    private var pdfHashCache: [PDFHashKey: String] = [:]
    /// Tracks image asset IDs confirmed present on disk in `.assets/` during this session to skip redundant `fileExists` syscalls.
    private var persistedImageAssetIds: Set<UUID> = []
    /// Tracks externalized Markdown asset filenames (`"md_<sha256>.asset"`) confirmed present in `.assets/`.
    private var persistedMarkdownAssetNames: Set<String> = []
    /// Single-entry handoff cache allowing async callers to decode a board off-main-thread on `ioQueue`
    /// and pass it seamlessly into `DrawingModel.loadBoard(id:)` without double disk I/O.
    private let preloadLock = NSLock()
    private var preloadedBoard: (id: String, saveData: SaveData)?

    func stashPreloadedBoard(_ saveData: SaveData, for id: String) {
        preloadLock.lock()
        preloadedBoard = (id: id, saveData: saveData)
        preloadLock.unlock()
    }

    private func consumePreloadedBoard(for id: String) -> SaveData? {
        preloadLock.lock()
        defer { preloadLock.unlock() }
        guard let entry = preloadedBoard, entry.id == id else { return nil }
        preloadedBoard = nil
        return entry.saveData
    }

    private func invalidatePreloadedBoard(for id: String) {
        preloadLock.lock()
        if preloadedBoard?.id == id {
            preloadedBoard = nil
        }
        preloadLock.unlock()
    }

    private struct PDFHashKey: Hashable {
        let revision: UUID
        let count: Int
    }

    @discardableResult
    private func nextWriteGeneration(for id: String) -> UInt64 {
        writeGenLock.lock()
        let next = (boardWriteGenerations[id] ?? 0) &+ 1
        boardWriteGenerations[id] = next
        writeGenLock.unlock()
        return next
    }

    private func isLatestWriteGeneration(_ gen: UInt64, for id: String) -> Bool {
        writeGenLock.lock()
        let matches = (boardWriteGenerations[id] ?? 0) == gen
        writeGenLock.unlock()
        return matches
    }

    private static func isSafeAssetFilename(_ name: String) -> Bool {
        !name.isEmpty
            && name != "."
            && name != ".."
            && !name.contains("/")
            && !name.contains("\\")
            && (name as NSString).lastPathComponent == name
    }

    private static let hexDigits: [UInt8] = Array("0123456789abcdef".utf8)

    private static func hexString(from digest: SHA256Digest) -> String {
        var bytes = [UInt8]()
        bytes.reserveCapacity(64)
        for b in digest {
            bytes.append(hexDigits[Int(b >> 4)])
            bytes.append(hexDigits[Int(b & 0x0f)])
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    static func sha256Hex(_ data: Data) -> String {
        hexString(from: SHA256.hash(data: data))
    }

    private func markdownAssetURL(named assetName: String) -> URL {
        assetsDirectory.appendingPathComponent(assetName)
    }

    private func externalizeMarkdownAssets(_ assets: [String: String]) throws -> [String: String] {
        var refs: [String: String] = [:]
        refs.reserveCapacity(assets.count)
        for (key, value) in assets {
            let digestHex: String
            if let fastHex = value.utf8.withContiguousStorageIfAvailable({ buf in
                Self.hexString(from: SHA256.hash(data: UnsafeRawBufferPointer(buf)))
            }) {
                digestHex = fastHex
            } else {
                digestHex = Self.sha256Hex(Data(value.utf8))
            }
            let assetName = "md_\(digestHex).asset"
            hashCacheLock.lock()
            let alreadyPersisted = persistedMarkdownAssetNames.contains(assetName)
            hashCacheLock.unlock()
            if !alreadyPersisted {
                let url = markdownAssetURL(named: assetName)
                if !fileManager.fileExists(atPath: url.path) {
                    try Data(value.utf8).write(to: url, options: .atomic)
                }
                hashCacheLock.lock()
                if persistedMarkdownAssetNames.count > 2048 {
                    persistedMarkdownAssetNames.removeAll()
                }
                persistedMarkdownAssetNames.insert(assetName)
                hashCacheLock.unlock()
            }
            refs[key] = assetName
        }
        return refs
    }

    private func cachedPDFAssetName(for pdf: PDFCanvasDocument) -> String {
        let key = PDFHashKey(revision: pdf.contentRevision, count: pdf.pdfData.count)
        hashCacheLock.lock()
        if let hit = pdfHashCache[key] {
            hashCacheLock.unlock()
            return hit
        }
        hashCacheLock.unlock()

        let hex = Self.sha256Hex(pdf.pdfData)
        let name = "pdf_\(hex).pdf"

        hashCacheLock.lock()
        if pdfHashCache.count > 32 { pdfHashCache.removeAll() }
        pdfHashCache[key] = name
        hashCacheLock.unlock()
        return name
    }

    /// Lazily inspects a stored board's PDF content SHA-256 hash without reading full PDF bytes
    /// when stored via `StoredPDFRef.assetName` (`pdf_<sha256>.pdf`), supporting deduplication for
    /// boards created before `BoardMeta.sourcePDFHash` existed.
    func storedPDFHash(forBoardId id: String) -> String? {
        let url = boardURL(for: id)
        guard fileManager.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url) else {
            return nil
        }
        if data.starts(with: Self.binaryPlistMagic),
           let binary = try? PropertyListDecoder().decode(BinaryBoardData.self, from: data),
           let pdfRef = binary.pdfRef {
            if pdfRef.assetName.hasPrefix("pdf_"), pdfRef.assetName.hasSuffix(".pdf") {
                let start = pdfRef.assetName.index(pdfRef.assetName.startIndex, offsetBy: 4)
                let end = pdfRef.assetName.index(pdfRef.assetName.endIndex, offsetBy: -4)
                let hex = String(pdfRef.assetName[start..<end])
                if hex.count == 64 {
                    return hex
                }
            }
            if !pdfRef.assetName.isEmpty,
               let raw = try? Data(contentsOf: pdfAssetURL(named: pdfRef.assetName), options: .mappedIfSafe),
               !raw.isEmpty {
                return Self.sha256Hex(raw)
            }
            if let raw = Self.readLinkedPDFData(bookmarkData: pdfRef.linkedBookmarkData, filePath: pdfRef.linkedFilePath),
               !raw.isEmpty {
                return Self.sha256Hex(raw)
            }
            return nil
        }
        if let save = try? decodeBoardData(data),
           let pdf = save.pdfDocument,
           !pdf.pdfData.isEmpty {
            return Self.sha256Hex(pdf.pdfData)
        }
        return nil
    }

    init(baseDirectory: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        if let baseDirectory {
            self.baseDirectory = baseDirectory
        } else {
            let target = Self.defaultBoardsDirectory(fileManager: fileManager)
            #if os(macOS)
            Self.migrateLegacyMacStorageIfNeeded(to: target, fileManager: fileManager)
            Self.migrateLegacyMacPreferencesIfNeeded(fileManager: fileManager)
            #endif
            self.baseDirectory = target
        }
        ensureDirectoryExists(self.baseDirectory)
        ioQueue.setSpecific(key: ioQueueKey, value: true)
    }

    static func defaultBoardsDirectory(fileManager: FileManager = .default) -> URL {
        #if os(macOS)
        let root = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        return root.appendingPathComponent("Tissue Box", isDirectory: true)
        #else
        let root = fileManager.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        return root.appendingPathComponent("com.whiteboard.boards", isDirectory: true)
        #endif
    }

    #if os(macOS)
    /// Copies existing boards, assets, thumbnails, and trash from legacy sandboxed or
    /// `com.whiteboard.boards` directories into `~/Library/Application Support/Tissue Box/`
    /// on first launch when the new directory has no boards yet.
    @discardableResult
    static func migrateLegacyMacStorageIfNeeded(
        to targetDirectory: URL,
        legacyCandidates: [URL]? = nil,
        fileManager: FileManager = .default
    ) -> Bool {
        let targetIndex = targetDirectory.appendingPathComponent("boards.json")
        if fileManager.fileExists(atPath: targetIndex.path) {
            return false
        }
        if let existing = try? fileManager.contentsOfDirectory(atPath: targetDirectory.path),
           existing.contains(where: { $0.hasSuffix(".wb") || $0 == "boards.json" }) {
            return false
        }

        let candidates: [URL]
        if let legacyCandidates {
            candidates = legacyCandidates
        } else {
            let home = fileManager.homeDirectoryForCurrentUser
            let appSupport = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? home.appendingPathComponent("Library/Application Support", isDirectory: true)
            let bundleId = Bundle.main.bundleIdentifier ?? "Typobrahe.Whiteboard"
            var list: [URL] = [
                home.appendingPathComponent("Library/Containers/\(bundleId)/Data/Library/Application Support/Tissue Box", isDirectory: true),
                home.appendingPathComponent("Library/Containers/\(bundleId)/Data/Library/Application Support/com.whiteboard.boards", isDirectory: true),
                home.appendingPathComponent("Library/Containers/Typobrahe.Whiteboard/Data/Library/Application Support/com.whiteboard.boards", isDirectory: true),
                appSupport.appendingPathComponent("com.whiteboard.boards", isDirectory: true),
            ]
            // Deduplicate while preserving priority order and excluding target itself
            var seen = Set<String>([targetDirectory.standardizedFileURL.path])
            list = list.filter { url in
                let p = url.standardizedFileURL.path
                return seen.insert(p).inserted
            }
            candidates = list
        }

        guard let source = candidates.first(where: { dir in
            guard fileManager.fileExists(atPath: dir.path) else { return false }
            let idxPath = dir.appendingPathComponent("boards.json").path
            if fileManager.fileExists(atPath: idxPath) { return true }
            if let files = try? fileManager.contentsOfDirectory(atPath: dir.path) {
                return files.contains(where: { $0.hasSuffix(".wb") })
            }
            return false
        }) else {
            return false
        }

        do {
            try fileManager.createDirectory(at: targetDirectory, withIntermediateDirectories: true)
            let items = try fileManager.contentsOfDirectory(at: source, includingPropertiesForKeys: nil)
            for item in items {
                let dest = targetDirectory.appendingPathComponent(item.lastPathComponent)
                if !fileManager.fileExists(atPath: dest.path) {
                    try? fileManager.copyItem(at: item, to: dest)
                }
            }
            return true
        } catch {
            return false
        }
    }

    /// One-time migration of saved presets & preferences from the legacy macOS App Sandbox
    /// container plist into unsandboxed `UserDefaults.standard`.
    static func migrateLegacyMacPreferencesIfNeeded(
        userDefaults: UserDefaults = .standard,
        fileManager: FileManager = .default
    ) {
        let markerKey = "TissueBox.MigratedSandboxPrefs"
        guard !userDefaults.bool(forKey: markerKey) else { return }
        // Only migrate when running unsandboxed
        guard ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] == nil else { return }

        let bundleId = Bundle.main.bundleIdentifier ?? "Typobrahe.Whiteboard"
        let plistURL = fileManager.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Containers/\(bundleId)/Data/Library/Preferences/\(bundleId).plist")
        if fileManager.fileExists(atPath: plistURL.path),
           let dict = NSDictionary(contentsOf: plistURL) as? [String: Any] {
            for (key, value) in dict {
                if userDefaults.object(forKey: key) == nil {
                    userDefaults.set(value, forKey: key)
                }
            }
        }
        userDefaults.set(true, forKey: markerKey)
    }
    #endif

    var indexURL: URL { baseDirectory.appendingPathComponent("boards.json") }
    var trashDirectory: URL { baseDirectory.appendingPathComponent(".trash", isDirectory: true) }
    var trashIndexURL: URL { trashDirectory.appendingPathComponent("trash_index.json") }
    var assetsDirectory: URL { baseDirectory.appendingPathComponent(".assets", isDirectory: true) }
    var thumbsDirectory: URL { baseDirectory.appendingPathComponent(".thumbs", isDirectory: true) }

    func boardURL(for id: String) -> URL {
        baseDirectory.appendingPathComponent("\(id).wb")
    }

    func assetURL(for imageId: UUID) -> URL {
        assetsDirectory.appendingPathComponent("\(imageId.uuidString).img")
    }

    func thumbnailURL(for boardId: String, isDark: Bool) -> URL {
        thumbsDirectory.appendingPathComponent("\(boardId)_\(isDark ? "dark" : "light").png")
    }

    private func ensureDirectoryExists(_ url: URL) {
        if !fileManager.fileExists(atPath: url.path) {
            try? fileManager.createDirectory(at: url, withIntermediateDirectories: true)
        }
    }

    // MARK: - Index

    func loadIndex() throws -> BoardIndex {
        guard fileManager.fileExists(atPath: indexURL.path) else {
            return BoardIndex(boards: [], folders: [])
        }
        do {
            let data = try Data(contentsOf: indexURL)
            let decoded = try JSONDecoder().decode(BoardIndex.self, from: data)
            return BoardIndex(
                boards: decoded.boards.sorted { $0.modified > $1.modified },
                folders: decoded.folders
            )
        } catch {
            let backupName = "boards.json.corrupt.\(Int(Date().timeIntervalSince1970))"
            let backupURL = baseDirectory.appendingPathComponent(backupName)
            var savedBackup: URL?
            if (try? fileManager.copyItem(at: indexURL, to: backupURL)) != nil {
                savedBackup = backupURL
            }
            throw BoardStoreError.corruptedIndex(backupURL: savedBackup, underlying: error)
        }
    }

    func saveIndex(_ index: BoardIndex) throws {
        ensureDirectoryExists(baseDirectory)
        do {
            let data = try JSONEncoder().encode(index)
            try data.write(to: indexURL, options: .atomic)
        } catch {
            throw BoardStoreError.ioFailure("Failed to save board index", error)
        }
    }

    func loadIndexAsync() async throws -> BoardIndex {
        try await withCheckedThrowingContinuation { continuation in
            ioQueue.async {
                do {
                    continuation.resume(returning: try self.loadIndex())
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func saveIndexAsync(_ index: BoardIndex) async throws {
        try await withCheckedThrowingContinuation { continuation in
            ioQueue.async {
                do {
                    try self.saveIndex(index)
                    continuation.resume(returning: ())
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    // MARK: - Board Files (Fast Binary Plist + External Assets, Legacy JSON compatible)

    private static let binaryPlistMagic = Data("bplist00".utf8)

    private func pdfAssetURL(named assetName: String) -> URL {
        assetsDirectory.appendingPathComponent(assetName)
    }

    private func decodeBoardData(_ data: Data) throws -> SaveData {
        if WBBinaryCodec.isBinaryWB(data) {
            return try WBBinaryCodec.decode(data)
        }
        if data.starts(with: Self.binaryPlistMagic) {
            let binary = try PropertyListDecoder().decode(BinaryBoardData.self, from: data)
            var images: [PlacedImage] = []
            images.reserveCapacity(binary.imageRefs.count)
            for ref in binary.imageRefs {
                let url = assetURL(for: ref.id)
                if let imgData = try? Data(contentsOf: url, options: .mappedIfSafe) {
                    images.append(PlacedImage(
                        id: ref.id,
                        position: ref.position.cgPoint,
                        size: CGSize(width: ref.size.x, height: ref.size.y),
                        imageData: imgData,
                        rotation: ref.rotation,
                        hasBorder: ref.hasBorder,
                        blurEdges: ref.blurEdges,
                        caption: ref.caption
                    ))
                }
            }
            var pdfDocument: PDFCanvasDocument? = nil
            if let pdfRef = binary.pdfRef {
                if pdfRef.linkedBookmarkData != nil || pdfRef.linkedFilePath != nil {
                    let rawPDF = Self.readLinkedPDFData(
                        bookmarkData: pdfRef.linkedBookmarkData,
                        filePath: pdfRef.linkedFilePath
                    )
                    var doc = PDFCanvasDocument(
                        pdfData: rawPDF ?? Data(),
                        pageSizes: pdfRef.pageSizes,
                        pageGap: pdfRef.pageGap,
                        scrollMode: pdfRef.scrollMode,
                        appearance: pdfRef.appearance,
                        linkedFilePath: pdfRef.linkedFilePath,
                        linkedBookmarkData: pdfRef.linkedBookmarkData
                    )
                    if let extras = pdfRef.extras { doc.applyExtras(extras) }
                    pdfDocument = doc
                } else if Self.isSafeAssetFilename(pdfRef.assetName) {
                    let pdfURL = pdfAssetURL(named: pdfRef.assetName)
                    if let rawPDF = try? Data(contentsOf: pdfURL, options: .mappedIfSafe) {
                        var doc = PDFCanvasDocument(
                            pdfData: rawPDF,
                            pageSizes: pdfRef.pageSizes,
                            pageGap: pdfRef.pageGap,
                            scrollMode: pdfRef.scrollMode,
                            appearance: pdfRef.appearance
                        )
                        if let extras = pdfRef.extras { doc.applyExtras(extras) }
                        pdfDocument = doc
                    }
                }
            }
            var markdownDocument: MarkdownDocument? = nil
            if let mdRef = binary.markdownRef {
                var resolvedAssets = mdRef.embeddedAssets ?? [:]
                if let assetRefs = mdRef.embeddedAssetRefs, !assetRefs.isEmpty {
                    for (key, assetName) in assetRefs where Self.isSafeAssetFilename(assetName) {
                        let url = markdownAssetURL(named: assetName)
                        if let raw = try? Data(contentsOf: url, options: .mappedIfSafe),
                           let str = String(data: raw, encoding: .utf8) {
                            resolvedAssets[key] = str
                            hashCacheLock.lock()
                            if persistedMarkdownAssetNames.count > 2048 {
                                persistedMarkdownAssetNames.removeAll()
                            }
                            persistedMarkdownAssetNames.insert(assetName)
                            hashCacheLock.unlock()
                        }
                    }
                }
                markdownDocument = mdRef.toMarkdownDocument(
                    resolvedAssets: resolvedAssets.isEmpty ? nil : resolvedAssets
                )
            }
            return SaveData(
                strokes: binary.strokes,
                placedImages: images,
                fills: binary.fills,
                scenes: binary.scenes,
                shapes: binary.shapes,
                textLabels: binary.textLabels,
                pdfDocument: pdfDocument,
                markdownDocument: markdownDocument
            )
        }
        return try JSONDecoder().decode(SaveData.self, from: data)
    }

    /// Resolves a security-scoped bookmark (or fallback path) and reads the linked external PDF bytes.
    static func readLinkedPDFData(bookmarkData: Data?, filePath: String?) -> Data? {
        if let bookmarkData {
            var isStale = false
            #if os(macOS)
            let resolved = try? URL(
                resolvingBookmarkData: bookmarkData,
                options: [.withSecurityScope],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            )
            #else
            let resolved = try? URL(
                resolvingBookmarkData: bookmarkData,
                options: [],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            )
            #endif
            if let resolved {
                let didStart = resolved.startAccessingSecurityScopedResource()
                defer { if didStart { resolved.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: resolved, options: .mappedIfSafe), !data.isEmpty {
                    return data
                }
            }
        }
        if let filePath, !filePath.isEmpty {
            let url = URL(fileURLWithPath: filePath)
            if let data = try? Data(contentsOf: url, options: .mappedIfSafe), !data.isEmpty {
                return data
            }
        }
        return nil
    }

    private func encodeBoardData(_ saveData: SaveData) throws -> Data {
        let hasMarkdownAssets = !(saveData.markdownDocument?.embeddedAssets?.isEmpty ?? true)
        let needsAssets = !saveData.placedImages.isEmpty
            || (saveData.pdfDocument != nil && !(saveData.pdfDocument?.pdfData.isEmpty ?? true))
            || hasMarkdownAssets
        if needsAssets {
            ensureDirectoryExists(assetsDirectory)
        }
        for img in saveData.placedImages {
            hashCacheLock.lock()
            let alreadyPersisted = persistedImageAssetIds.contains(img.id)
            hashCacheLock.unlock()
            if alreadyPersisted { continue }

            let url = assetURL(for: img.id)
            if !fileManager.fileExists(atPath: url.path) {
                try img.imageData.write(to: url, options: .atomic)
            }
            hashCacheLock.lock()
            if persistedImageAssetIds.count > 2048 { persistedImageAssetIds.removeAll() }
            persistedImageAssetIds.insert(img.id)
            hashCacheLock.unlock()
        }
        var pdfRef: StoredPDFRef? = nil
        if let pdf = saveData.pdfDocument {
            let extras = pdf.extrasPayload
            if !pdf.pdfData.isEmpty {
                // Always store full PDF bytes in the local deduplicated asset store.
                let assetName = cachedPDFAssetName(for: pdf)
                let pdfURL = pdfAssetURL(named: assetName)
                if !fileManager.fileExists(atPath: pdfURL.path) {
                    try pdf.pdfData.write(to: pdfURL, options: .atomic)
                }
                pdfRef = StoredPDFRef(
                    assetName: assetName,
                    pageSizes: pdf.pageSizes,
                    pageGap: pdf.pageGap,
                    scrollMode: pdf.scrollMode,
                    appearance: pdf.appearance,
                    extras: extras
                )
            } else if pdf.isUnimported {
                // Backward-compatibility fallback for a legacy linked board whose external file is currently missing.
                pdfRef = StoredPDFRef(
                    assetName: "",
                    pageSizes: pdf.pageSizes,
                    pageGap: pdf.pageGap,
                    scrollMode: pdf.scrollMode,
                    appearance: pdf.appearance,
                    linkedFilePath: pdf.linkedFilePath,
                    linkedBookmarkData: pdf.linkedBookmarkData,
                    extras: extras
                )
            }
        }
        let refs = saveData.placedImages.map {
            StoredImageRef(
                id: $0.id,
                position: $0.position,
                size: $0.size,
                rotation: $0.rotation,
                hasBorder: $0.hasBorder,
                blurEdges: $0.blurEdges,
                caption: $0.caption
            )
        }
        let markdownRef: StoredMarkdownRef?
        if let md = saveData.markdownDocument {
            if let assets = md.embeddedAssets, !assets.isEmpty {
                let assetRefs = try externalizeMarkdownAssets(assets)
                markdownRef = StoredMarkdownRef(from: md, inlineEmbeddedAssets: nil, embeddedAssetRefs: assetRefs)
            } else {
                markdownRef = StoredMarkdownRef(from: md, inlineEmbeddedAssets: nil, embeddedAssetRefs: nil)
            }
        } else {
            markdownRef = nil
        }
        let payload = BinaryBoardData(
            version: 7,
            strokes: saveData.strokes,
            imageRefs: refs,
            fills: saveData.fills,
            scenes: saveData.scenes,
            shapes: saveData.shapes,
            textLabels: saveData.textLabels,
            pdfRef: pdfRef,
            markdownRef: markdownRef
        )
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        return try encoder.encode(payload)
    }

    func loadBoard(id: String) throws -> SaveData {
        if let preloaded = consumePreloadedBoard(for: id) {
            return preloaded
        }
        return try loadBoardFromDisk(id: id)
    }

    private func loadBoardFromDisk(id: String) throws -> SaveData {
        let url = boardURL(for: id)
        guard fileManager.fileExists(atPath: url.path) else {
            throw BoardStoreError.boardNotFound(id)
        }
        do {
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            return try decodeBoardData(data)
        } catch {
            throw BoardStoreError.ioFailure("Failed to open board", error)
        }
    }

    func loadBoardData(id: String) -> SaveData? {
        try? loadBoard(id: id)
    }

    func loadBoardAsync(id: String) async throws -> SaveData {
        try await withCheckedThrowingContinuation { continuation in
            ioQueue.async {
                do {
                    let save = try self.loadBoardFromDisk(id: id)
                    continuation.resume(returning: save)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    func loadBoardDataAsync(id: String) async -> SaveData? {
        try? await loadBoardAsync(id: id)
    }

    private func writeBoardToDiskOnIOQueue(id: String, saveData: SaveData) throws {
        ensureDirectoryExists(baseDirectory)
        let url = boardURL(for: id)
        do {
            let data = try encodeBoardData(saveData)
            try data.write(to: url, options: .atomic)
        } catch {
            throw BoardStoreError.ioFailure("Failed to save board", error)
        }
    }

    func saveBoardSync(id: String, saveData: SaveData) throws {
        invalidatePreloadedBoard(for: id)
        nextWriteGeneration(for: id)
        if DispatchQueue.getSpecific(key: ioQueueKey) == true {
            try writeBoardToDiskOnIOQueue(id: id, saveData: saveData)
        } else {
            try ioQueue.sync {
                try self.writeBoardToDiskOnIOQueue(id: id, saveData: saveData)
            }
        }
    }

    func saveBoardAsync(id: String, saveData: SaveData, completion: @escaping (Result<Void, Error>) -> Void) {
        invalidatePreloadedBoard(for: id)
        let gen = nextWriteGeneration(for: id)
        ioQueue.async { [weak self] in
            guard let self else { return }
            guard self.isLatestWriteGeneration(gen, for: id) else {
                DispatchQueue.main.async { completion(.success(())) }
                return
            }
            do {
                try self.writeBoardToDiskOnIOQueue(id: id, saveData: saveData)
                DispatchQueue.main.async { completion(.success(())) }
            } catch {
                DispatchQueue.main.async { completion(.failure(error)) }
            }
        }
    }

    func drainPendingWrites() {
        ioQueue.sync {}
    }

    // MARK: - Persistent Disk Thumbnails

    func loadDiskThumbnail(for boardId: String, isDark: Bool) -> Data? {
        let url = thumbnailURL(for: boardId, isDark: isDark)
        guard fileManager.fileExists(atPath: url.path) else { return nil }
        return try? Data(contentsOf: url, options: .mappedIfSafe)
    }

    func saveDiskThumbnail(for boardId: String, isDark: Bool, pngData: Data) {
        ensureDirectoryExists(thumbsDirectory)
        let url = thumbnailURL(for: boardId, isDark: isDark)
        try? pngData.write(to: url, options: .atomic)
    }

    func invalidateDiskThumbnails(for boardId: String) {
        try? fileManager.removeItem(at: thumbnailURL(for: boardId, isDark: false))
        try? fileManager.removeItem(at: thumbnailURL(for: boardId, isDark: true))
    }

    func invalidateDiskThumbnailsAsync(for boardId: String) {
        ioQueue.async { [weak self] in
            self?.invalidateDiskThumbnails(for: boardId)
        }
    }

    // MARK: - Trash

    func loadTrash() -> [TrashEntry] {
        guard fileManager.fileExists(atPath: trashIndexURL.path),
              let data = try? Data(contentsOf: trashIndexURL),
              let list = try? JSONDecoder().decode([TrashEntry].self, from: data) else {
            return []
        }
        return list.sorted { $0.deletedAt > $1.deletedAt }
    }

    private func saveTrashIndex(_ entries: [TrashEntry]) throws {
        ensureDirectoryExists(trashDirectory)
        let data = try JSONEncoder().encode(entries)
        try data.write(to: trashIndexURL, options: .atomic)
    }

    func trashBoard(id: String, name: String, now: Date = Date()) throws -> [TrashEntry] {
        invalidatePreloadedBoard(for: id)
        nextWriteGeneration(for: id)
        ensureDirectoryExists(trashDirectory)
        let fileName = "\(id)_\(Int64(now.timeIntervalSince1970 * 1000)).wb"
        let src = boardURL(for: id)
        let dst = trashDirectory.appendingPathComponent(fileName)

        if fileManager.fileExists(atPath: src.path) {
            if fileManager.fileExists(atPath: dst.path) {
                try? fileManager.removeItem(at: dst)
            }
            do {
                try fileManager.moveItem(at: src, to: dst)
            } catch {
                throw BoardStoreError.ioFailure("Failed to move board to trash", error)
            }
        }
        invalidateDiskThumbnails(for: id)

        var entries = loadTrash()
        entries.append(TrashEntry(id: id, name: name, deletedAt: now, fileName: fileName))
        do {
            try saveTrashIndex(entries)
        } catch {
            throw BoardStoreError.ioFailure("Failed to update trash index", error)
        }
        return cleanTrash(now: now)
    }

    @discardableResult
    func cleanTrash(now: Date = Date(), retentionDays: TimeInterval = 30) -> [TrashEntry] {
        let entries = loadTrash()
        let cutoff = now.addingTimeInterval(-retentionDays * 24 * 3600)
        var remaining: [TrashEntry] = []
        let dirFiles = (try? fileManager.contentsOfDirectory(at: trashDirectory, includingPropertiesForKeys: nil)) ?? []

        for entry in entries {
            if entry.deletedAt <= cutoff {
                if let fileName = entry.fileName {
                    try? fileManager.removeItem(at: trashDirectory.appendingPathComponent(fileName))
                } else {
                    for file in dirFiles where file.lastPathComponent.hasPrefix("\(entry.id)_") {
                        try? fileManager.removeItem(at: file)
                    }
                }
            } else {
                remaining.append(entry)
            }
        }

        if remaining.count != entries.count {
            try? saveTrashIndex(remaining)
            ioQueue.async { [weak self] in
                self?.pruneUnreferencedAssets()
            }
        }
        return remaining.sorted { $0.deletedAt > $1.deletedAt }
    }

    func loadTrashAsync() async -> [TrashEntry] {
        await withCheckedContinuation { continuation in
            ioQueue.async {
                continuation.resume(returning: self.loadTrash())
            }
        }
    }

    func cleanTrashAsync(now: Date = Date(), retentionDays: TimeInterval = 30) async -> [TrashEntry] {
        await withCheckedContinuation { continuation in
            ioQueue.async {
                continuation.resume(returning: self.cleanTrash(now: now, retentionDays: retentionDays))
            }
        }
    }

    func restoreBoard(id: String, newBoardId: String) throws -> (name: String, saveData: SaveData, remainingTrash: [TrashEntry]) {
        var entries = loadTrash()
        let entry = entries.first(where: { $0.id == id })

        let src: URL?
        if let fileName = entry?.fileName {
            let candidate = trashDirectory.appendingPathComponent(fileName)
            src = fileManager.fileExists(atPath: candidate.path) ? candidate : nil
        } else {
            let files = (try? fileManager.contentsOfDirectory(at: trashDirectory, includingPropertiesForKeys: nil)) ?? []
            src = files.first { $0.lastPathComponent.hasPrefix("\(id)_") }
        }

        guard let sourceURL = src else {
            throw BoardStoreError.trashEntryNotFound(id)
        }

        let data: Data
        let decoded: SaveData
        do {
            data = try Data(contentsOf: sourceURL, options: .mappedIfSafe)
            decoded = try decodeBoardData(data)
            ensureDirectoryExists(baseDirectory)
            try data.write(to: boardURL(for: newBoardId), options: .atomic)
        } catch {
            throw BoardStoreError.ioFailure("Failed to restore board", error)
        }

        try? fileManager.removeItem(at: sourceURL)
        entries.removeAll { $0.id == id }
        try? saveTrashIndex(entries)

        let name = entry?.name ?? "Restored Board"
        return (name, decoded, entries.sorted { $0.deletedAt > $1.deletedAt })
    }

    /// Permanently deletes a single trashed board from disk and `trash_index.json`.
    @discardableResult
    func permanentlyDeleteTrash(id: String) -> [TrashEntry] {
        var entries = loadTrash()
        if let entry = entries.first(where: { $0.id == id }) {
            if let fileName = entry.fileName {
                try? fileManager.removeItem(at: trashDirectory.appendingPathComponent(fileName))
            } else {
                let files = (try? fileManager.contentsOfDirectory(at: trashDirectory, includingPropertiesForKeys: nil)) ?? []
                for file in files where file.lastPathComponent.hasPrefix("\(id)_") {
                    try? fileManager.removeItem(at: file)
                }
            }
        }
        entries.removeAll { $0.id == id }
        try? saveTrashIndex(entries)
        ioQueue.async { [weak self] in
            self?.pruneUnreferencedAssets()
        }
        return entries.sorted { $0.deletedAt > $1.deletedAt }
    }

    /// Permanently deletes all trashed boards and clears `trash_index.json`.
    @discardableResult
    func emptyTrash() -> [TrashEntry] {
        let files = (try? fileManager.contentsOfDirectory(at: trashDirectory, includingPropertiesForKeys: nil)) ?? []
        for file in files where file.pathExtension == "wb" {
            try? fileManager.removeItem(at: file)
        }
        try? saveTrashIndex([])
        ioQueue.async { [weak self] in
            self?.pruneUnreferencedAssets()
        }
        return []
    }

    /// Mark-and-sweep garbage collection for unreferenced files inside `.assets/`.
    /// Inspects every `.wb` board file in `baseDirectory` and `.trash/` before deleting orphaned assets.
    func pruneUnreferencedAssets() {
        guard fileManager.fileExists(atPath: assetsDirectory.path) else { return }
        guard let assetFiles = try? fileManager.contentsOfDirectory(
            at: assetsDirectory,
            includingPropertiesForKeys: [.isRegularFileKey],
            options: [.skipsHiddenFiles]
        ), !assetFiles.isEmpty else {
            return
        }

        var referencedNames = Set<String>()
        var referencedImageIds = Set<UUID>()

        var boardURLs: [URL] = []
        if let topFiles = try? fileManager.contentsOfDirectory(at: baseDirectory, includingPropertiesForKeys: nil) {
            boardURLs.append(contentsOf: topFiles.filter { $0.pathExtension == "wb" })
        }
        if let trashFiles = try? fileManager.contentsOfDirectory(at: trashDirectory, includingPropertiesForKeys: nil) {
            boardURLs.append(contentsOf: trashFiles.filter { $0.pathExtension == "wb" })
        }

        let plistDecoder = PropertyListDecoder()
        for url in boardURLs {
            guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { continue }
            if data.starts(with: Self.binaryPlistMagic),
               let binary = try? plistDecoder.decode(BinaryBoardData.self, from: data) {
                for ref in binary.imageRefs {
                    referencedNames.insert("\(ref.id.uuidString).img")
                    referencedImageIds.insert(ref.id)
                }
                if let pdfAsset = binary.pdfRef?.assetName, Self.isSafeAssetFilename(pdfAsset) {
                    referencedNames.insert(pdfAsset)
                }
                if let mdAssets = binary.markdownRef?.embeddedAssetRefs {
                    for assetName in mdAssets.values where Self.isSafeAssetFilename(assetName) {
                        referencedNames.insert(assetName)
                    }
                }
            } else if let decoded = try? decodeBoardData(data) {
                for img in decoded.placedImages {
                    referencedNames.insert("\(img.id.uuidString).img")
                    referencedImageIds.insert(img.id)
                }
                if let pdf = decoded.pdfDocument, !pdf.pdfData.isEmpty {
                    referencedNames.insert(cachedPDFAssetName(for: pdf))
                }
                if let mdAssets = decoded.markdownDocument?.embeddedAssets {
                    for val in mdAssets.values {
                        referencedNames.insert("md_\(Self.sha256Hex(Data(val.utf8))).asset")
                    }
                }
            } else {
                // Fail safe: if any board file cannot be parsed, abort sweep to avoid deleting live assets.
                return
            }
        }

        for file in assetFiles {
            let name = file.lastPathComponent
            if !referencedNames.contains(name) {
                try? fileManager.removeItem(at: file)
            }
        }

        hashCacheLock.lock()
        persistedImageAssetIds.formIntersection(referencedImageIds)
        persistedMarkdownAssetNames.formIntersection(referencedNames)
        hashCacheLock.unlock()
    }
}
