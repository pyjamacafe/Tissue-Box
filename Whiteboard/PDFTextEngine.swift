import CoreGraphics
import Foundation
import PDFKit

/// A resolved hyperlink annotation hit target on a PDF page in normalized `[0...1]` top-left coordinates.
nonisolated struct PDFLinkHit: Identifiable, Equatable, Hashable, Sendable {
    var id: String
    var pageIndex: Int
    var rect: PDFNormalizedRect
    var url: URL?
    var destinationPageIndex: Int?

    init(
        id: String,
        pageIndex: Int,
        rect: PDFNormalizedRect,
        url: URL? = nil,
        destinationPageIndex: Int? = nil
    ) {
        self.id = id
        self.pageIndex = pageIndex
        self.rect = rect
        self.url = url
        self.destinationPageIndex = destinationPageIndex
    }
}

/// Live text selection result on a single PDF page in normalized `[0...1]` top-left coordinates.
nonisolated struct PDFTextSelectionResult: Equatable, Sendable {
    var pageIndex: Int
    var text: String
    var rects: [PDFNormalizedRect]

    init(pageIndex: Int, text: String, rects: [PDFNormalizedRect]) {
        self.pageIndex = pageIndex
        self.text = text
        self.rects = rects
    }
}

/// Thread-safe PDF text extraction, cancellable full-text search, link hit-testing, native selection,
/// and CoreGraphics markup/highlight renderer for macOS and iPadOS.
nonisolated enum PDFTextEngine {
    // MARK: - Isolated Per-Lane Document & Page Metadata Caches

    private final class PageMetadataEntry {
        let fingerprint: PDFDataFingerprint
        var linksByPage: [Int: [PDFLinkHit]] = [:]
        var textLineRectsByPage: [Int: [PDFNormalizedRect]] = [:]
        var inFlightPrewarmPages: Set<Int> = []

        init(fingerprint: PDFDataFingerprint) {
            self.fingerprint = fingerprint
        }
    }

    /// Lock-protected fast O(1) cache for extracted page links and selectable text line rects.
    /// Kept separate from `PDFDocument` parsing so cache hits on `@MainActor` never block behind background pre-warming.
    private final class PageMetadataStore: @unchecked Sendable {
        private let lock = NSLock()
        private var entries: [PageMetadataEntry] = []
        private let maxEntries = 2

        private func entryUnlocked(for fp: PDFDataFingerprint, create: Bool) -> PageMetadataEntry? {
            if let idx = entries.firstIndex(where: { $0.fingerprint == fp }) {
                let entry = entries.remove(at: idx)
                entries.append(entry)
                return entry
            }
            guard create else { return nil }
            let entry = PageMetadataEntry(fingerprint: fp)
            entries.append(entry)
            while entries.count > maxEntries {
                entries.removeFirst()
            }
            return entry
        }

        func cachedLinks(for pageIndex: Int, fingerprint: PDFDataFingerprint) -> [PDFLinkHit]? {
            lock.lock()
            defer { lock.unlock() }
            return entryUnlocked(for: fingerprint, create: false)?.linksByPage[pageIndex]
        }

        func storeLinks(_ links: [PDFLinkHit], for pageIndex: Int, fingerprint: PDFDataFingerprint) {
            lock.lock()
            entryUnlocked(for: fingerprint, create: true)?.linksByPage[pageIndex] = links
            lock.unlock()
        }

        func cachedTextLineRects(for pageIndex: Int, fingerprint: PDFDataFingerprint) -> [PDFNormalizedRect]? {
            lock.lock()
            defer { lock.unlock() }
            return entryUnlocked(for: fingerprint, create: false)?.textLineRectsByPage[pageIndex]
        }

        func storeTextLineRects(_ rects: [PDFNormalizedRect], for pageIndex: Int, fingerprint: PDFDataFingerprint) {
            lock.lock()
            entryUnlocked(for: fingerprint, create: true)?.textLineRectsByPage[pageIndex] = rects
            lock.unlock()
        }

        func claimPagesToPrewarm(_ pageIndices: [Int], fingerprint: PDFDataFingerprint) -> [Int] {
            lock.lock()
            defer { lock.unlock() }
            guard let entry = entryUnlocked(for: fingerprint, create: true) else { return [] }
            var needed: [Int] = []
            for idx in pageIndices where idx >= 0 {
                let hasLinks = entry.linksByPage[idx] != nil
                let hasLines = entry.textLineRectsByPage[idx] != nil
                if (!hasLinks || !hasLines) && !entry.inFlightPrewarmPages.contains(idx) {
                    entry.inFlightPrewarmPages.insert(idx)
                    needed.append(idx)
                }
            }
            return needed
        }

        func finishPrewarm(
            pageIndex: Int,
            fingerprint: PDFDataFingerprint,
            links: [PDFLinkHit]?,
            lineRects: [PDFNormalizedRect]?
        ) {
            lock.lock()
            if let entry = entryUnlocked(for: fingerprint, create: false) {
                if let links { entry.linksByPage[pageIndex] = links }
                if let lineRects { entry.textLineRectsByPage[pageIndex] = lineRects }
                entry.inFlightPrewarmPages.remove(pageIndex)
            }
            lock.unlock()
        }

        func remove(for fingerprint: PDFDataFingerprint) {
            lock.lock()
            entries.removeAll { $0.fingerprint == fingerprint }
            lock.unlock()
        }

        func removeAll() {
            lock.lock()
            entries.removeAll()
            lock.unlock()
        }
    }

    private static let pageMetadataStore = PageMetadataStore()
    /// Isolated `PDFDocument` lane for interactive selection, link extraction, and pre-warming.
    #if os(iOS)
    private static let interactiveDocCache = PDFDocumentLaneCache(maxEntries: 1)
    #else
    private static let interactiveDocCache = PDFDocumentLaneCache(maxEntries: 2)
    #endif
    /// Dedicated isolated `PDFDocument` lane for full-text search (never contends with render or interactive lanes).
    private static let searchDocCache = PDFDocumentLaneCache(maxEntries: 1)
    private static let prewarmQueue = DispatchQueue(label: "com.whiteboard.pdftext.prewarm", qos: .userInitiated)

    /// Releases cached `PDFDocument`s and extracted page metadata for a closed PDF.
    static func clearCache(for fingerprint: PDFDataFingerprint) {
        pageMetadataStore.remove(for: fingerprint)
        interactiveDocCache.remove(for: fingerprint)
        searchDocCache.remove(for: fingerprint)
    }

    /// Releases only the search lane `PDFDocument` cache (called when search closes or entering background).
    static func clearSearchLaneCache() {
        searchDocCache.removeAll()
    }

    /// Releases all cached `PDFDocument`s and extracted page metadata across both interactive and search lanes.
    static func clearCache() {
        pageMetadataStore.removeAll()
        interactiveDocCache.removeAll()
        searchDocCache.removeAll()
    }

    /// Asynchronously pre-warms hyperlinks and selectable text line bounding boxes for `pageIndices`
    /// off `@MainActor` so live cursor hover and click hit-tests resolve in O(1) without blocking the UI.
    static func prewarmPages(_ pageIndices: [Int], in pdfData: Data) {
        guard !pageIndices.isEmpty, !pdfData.isEmpty else { return }
        let fp = PDFDataFingerprint(pdfData)
        let toWarm = pageMetadataStore.claimPagesToPrewarm(pageIndices, fingerprint: fp)
        guard !toWarm.isEmpty else { return }

        prewarmQueue.async {
            let didRun: Bool? = interactiveDocCache.withDocument(for: pdfData) { doc in
                for pageIndex in toWarm {
                    autoreleasepool {
                        let links = extractLinksUnlocked(for: pageIndex, in: doc)
                        let rects = extractTextLineRectsUnlocked(for: pageIndex, in: doc)
                        pageMetadataStore.finishPrewarm(
                            pageIndex: pageIndex,
                            fingerprint: fp,
                            links: links,
                            lineRects: rects
                        )
                    }
                }
                return true
            }
            if didRun == nil {
                for pageIndex in toWarm {
                    pageMetadataStore.finishPrewarm(pageIndex: pageIndex, fingerprint: fp, links: nil, lineRects: nil)
                }
            }
        }
    }

    // MARK: - Coordinate Conversion (CropBox + Rotation Aware)

    /// Returns `.cropBox` if valid and non-empty, otherwise falls back to `.mediaBox`.
    static func effectiveDisplayBox(for page: PDFPage) -> PDFDisplayBox {
        let crop = page.bounds(for: .cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return .cropBox
        }
        return .mediaBox
    }

    /// Converts a PDFKit page-space `CGRect` (bottom-left origin, unrotated page space)
    /// into a top-left-origin `PDFNormalizedRect` in `[0...1]`, respecting `cropBox` and `page.rotation`.
    static func normalizedRect(from pageSpaceRect: CGRect, on page: PDFPage) -> PDFNormalizedRect? {
        guard !pageSpaceRect.isNull && !pageSpaceRect.isEmpty else { return nil }
        let boxType = effectiveDisplayBox(for: page)
        let box = page.bounds(for: boxType)
        guard !box.isNull && !box.isEmpty && box.width > 0 && box.height > 0 else { return nil }

        // `page.transform(for:)` rotates and translates PDF page space into upright bottom-left display space
        // whose origin is (0, 0) and whose size matches the displayed page dimensions.
        let toUpright = page.transform(for: boxType)
        let uprightBox = box.applying(toUpright).standardized
        let uprightW = uprightBox.width
        let uprightH = uprightBox.height
        guard uprightW > 0, uprightH > 0 else { return nil }

        let uprightRect = pageSpaceRect.applying(toUpright).standardized
        let x0 = min(max((uprightRect.minX - uprightBox.minX) / uprightW, 0), 1)
        let x1 = min(max((uprightRect.maxX - uprightBox.minX) / uprightW, 0), 1)
        // Flip Y from bottom-left upright display space to top-left normalized coordinates.
        let y0 = min(max(1.0 - (uprightRect.maxY - uprightBox.minY) / uprightH, 0), 1)
        let y1 = min(max(1.0 - (uprightRect.minY - uprightBox.minY) / uprightH, 0), 1)

        let w = x1 - x0
        let h = y1 - y0
        guard w > 0.00005, h > 0.00005 else { return nil }

        return PDFNormalizedRect(
            x: Double(x0),
            y: Double(y0),
            width: Double(w),
            height: Double(h)
        )
    }

    /// Converts a top-left-origin normalized `[0...1]` point into PDFKit page-space `CGPoint`
    /// (bottom-left origin, unrotated page space), respecting `cropBox` and `page.rotation`.
    static func pagePoint(from normalizedPoint: CGPoint, on page: PDFPage) -> CGPoint {
        let boxType = effectiveDisplayBox(for: page)
        let box = page.bounds(for: boxType)
        guard !box.isNull && !box.isEmpty && box.width > 0 && box.height > 0 else {
            return .zero
        }

        let toUpright = page.transform(for: boxType)
        let uprightBox = box.applying(toUpright).standardized
        let clampedX = min(max(normalizedPoint.x, 0), 1)
        let clampedY = min(max(normalizedPoint.y, 0), 1)

        let uprightPoint = CGPoint(
            x: uprightBox.minX + clampedX * uprightBox.width,
            y: uprightBox.minY + (1.0 - clampedY) * uprightBox.height
        )
        return uprightPoint.applying(toUpright.inverted())
    }

    /// Converts a top-left-origin normalized `[0...1]` rect back into PDFKit page-space `CGRect`.
    static func pageRect(from normalizedRect: PDFNormalizedRect, on page: PDFPage) -> CGRect {
        let p0 = pagePoint(from: CGPoint(x: normalizedRect.x, y: normalizedRect.y), on: page)
        let p1 = pagePoint(
            from: CGPoint(x: normalizedRect.x + normalizedRect.width, y: normalizedRect.y + normalizedRect.height),
            on: page
        )
        return CGRect(
            x: min(p0.x, p1.x),
            y: min(p0.y, p1.y),
            width: abs(p1.x - p0.x),
            height: abs(p1.y - p0.y)
        )
    }

    // MARK: - Full-Text Search

    /// Performs a cancellable case-insensitive full-text search across all pages in `pdfData`.
    /// Safe to run on any background thread; reuses a dedicated cached `PDFDocument` isolated from
    /// both tile rendering and interactive selection/link hit-testing, checks `isCancelled()` between
    /// matches, and caches `page.string as NSString` per page.
    static func search(
        query: String,
        in pdfData: Data,
        maxResults: Int = 500,
        isCancelled: @escaping @Sendable () -> Bool = { false }
    ) -> [PDFSearchMatch] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, maxResults > 0, !pdfData.isEmpty, !isCancelled() else { return [] }

        return searchDocCache.withDocument(for: pdfData) { doc -> [PDFSearchMatch] in
            guard !isCancelled() else { return [] }

            var matches: [PDFSearchMatch] = []
            matches.reserveCapacity(min(64, maxResults))
            var pageStringsByIndex: [Int: NSString] = [:]

            var cursor: PDFSelection? = nil
            var lastAnchor: (pageIndex: Int, location: Int, length: Int)? = nil
            let maxIterations = maxResults * 8
            var iterations = 0

            while matches.count < maxResults && iterations < maxIterations {
                if isCancelled() { return [] }
                guard let selection = doc.findString(query, fromSelection: cursor, withOptions: [.caseInsensitive]) else {
                    break
                }
                iterations += 1
                cursor = selection

                let pages = selection.pages
                guard !pages.isEmpty else { continue }

                // Guard against any pathological PDFKit loop returning the exact same match range twice
                if let firstPage = pages.first {
                    let pIdx = doc.index(for: firstPage)
                    if pIdx != NSNotFound && selection.numberOfTextRanges(on: firstPage) > 0 {
                        let r = selection.range(at: 0, on: firstPage)
                        let anchor = (pageIndex: pIdx, location: r.location, length: r.length)
                        if let prev = lastAnchor,
                           prev.pageIndex == anchor.pageIndex && prev.location == anchor.location && prev.length == anchor.length {
                            break
                        }
                        lastAnchor = anchor
                    }
                }

                for page in pages {
                    if matches.count >= maxResults || isCancelled() { break }
                    let pageIndex = doc.index(for: page)
                    guard pageIndex != NSNotFound else { continue }

                    let rects = normalizedLineRects(for: selection, on: page)
                    guard !rects.isEmpty else { continue }

                    let cachedNSString: NSString?
                    if let existing = pageStringsByIndex[pageIndex] {
                        cachedNSString = existing
                    } else if let str = page.string, !str.isEmpty {
                        let ns = str as NSString
                        pageStringsByIndex[pageIndex] = ns
                        cachedNSString = ns
                    } else {
                        pageStringsByIndex[pageIndex] = "" as NSString
                        cachedNSString = nil
                    }

                    let snippet = extractSnippet(
                        for: selection,
                        on: page,
                        cachedPageText: cachedNSString,
                        fallbackQuery: trimmed
                    )
                    guard !snippet.isEmpty else { continue }

                    matches.append(PDFSearchMatch(
                        id: "search-\(pageIndex)-\(matches.count)",
                        pageIndex: pageIndex,
                        snippet: snippet,
                        rects: rects
                    ))
                }
            }

            return isCancelled() ? [] : matches
        } ?? []
    }

    // MARK: - Hyperlink Extraction & Hit-Testing

    /// Extracts all external and internal `.link` annotations on `pageIndex` as normalized `[0...1]` rects.
    /// When `nonBlocking` is `true`, returns immediately on cache miss and triggers async pre-warming.
    static func extractLinks(for pageIndex: Int, in pdfData: Data, nonBlocking: Bool = false) -> [PDFLinkHit] {
        guard pageIndex >= 0, !pdfData.isEmpty else { return [] }
        let fp = PDFDataFingerprint(pdfData)
        if let cached = pageMetadataStore.cachedLinks(for: pageIndex, fingerprint: fp) {
            return cached
        }
        if nonBlocking {
            prewarmPages([pageIndex], in: pdfData)
            return []
        }
        let extracted = interactiveDocCache.withDocument(for: pdfData) { doc -> [PDFLinkHit] in
            extractLinksUnlocked(for: pageIndex, in: doc)
        } ?? []
        pageMetadataStore.storeLinks(extracted, for: pageIndex, fingerprint: fp)
        return extracted
    }

    /// Hit-tests `normalizedPoint` (in `[0...1]` top-left page coordinates) against links on `pageIndex`.
    /// Pass `nonBlocking: true` for high-frequency hover/cursor checks; leave `false` (default) for click fallback.
    static func hitTestLink(
        at normalizedPoint: CGPoint,
        pageIndex: Int,
        in pdfData: Data,
        nonBlocking: Bool = false
    ) -> PDFLinkHit? {
        guard normalizedPoint.x >= 0, normalizedPoint.x <= 1,
              normalizedPoint.y >= 0, normalizedPoint.y <= 1 else {
            return nil
        }
        let links = extractLinks(for: pageIndex, in: pdfData, nonBlocking: nonBlocking)
        guard !links.isEmpty else { return nil }

        let px = Double(normalizedPoint.x)
        let py = Double(normalizedPoint.y)

        // Exact hit first (prefer smallest enclosing link if annotations overlap).
        var bestHit: PDFLinkHit?
        var bestArea = Double.greatestFiniteMagnitude
        for link in links {
            let r = link.rect
            if px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height {
                let area = r.width * r.height
                if area < bestArea {
                    bestArea = area
                    bestHit = link
                }
            }
        }
        return bestHit
    }

    /// Non-blocking cache-only link hit-test for mouse hover; triggers background pre-warm on miss.
    static func hitTestLinkIfCached(at normalizedPoint: CGPoint, pageIndex: Int, in pdfData: Data) -> PDFLinkHit? {
        hitTestLink(at: normalizedPoint, pageIndex: pageIndex, in: pdfData, nonBlocking: true)
    }

    private static func extractLinksUnlocked(for pageIndex: Int, in doc: PDFKit.PDFDocument) -> [PDFLinkHit] {
        guard pageIndex >= 0, pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
            return []
        }

        var hits: [PDFLinkHit] = []
        let annotations = page.annotations
        hits.reserveCapacity(annotations.count)

        for (idx, annotation) in annotations.enumerated() {
            let subtype = annotation.type?
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                .lowercased()
            guard subtype == "link" else { continue }

            guard let normRect = normalizedRect(from: annotation.bounds, on: page) else {
                continue
            }

            // External URL: direct `.url` or `PDFActionURL`.
            let rawURL: URL? = annotation.url ?? (annotation.action as? PDFActionURL)?.url
            let safeURL: URL? = {
                guard let candidate = rawURL else { return nil }
                guard let scheme = candidate.scheme?.lowercased() else { return nil }
                // Filter out unsafe schemes such as javascript:
                if scheme == "http" || scheme == "https" || scheme == "mailto" || scheme == "tel" {
                    return candidate
                }
                return nil
            }()

            // Internal destination: direct `.destination` or `PDFActionGoTo`.
            let destPage: PDFPage? = annotation.destination?.page
                ?? (annotation.action as? PDFActionGoTo)?.destination.page
            let destIndex: Int? = {
                guard let targetPage = destPage else { return nil }
                let resolved = doc.index(for: targetPage)
                return resolved == NSNotFound ? nil : resolved
            }()

            guard safeURL != nil || destIndex != nil else { continue }

            hits.append(PDFLinkHit(
                id: "link-\(pageIndex)-\(idx)",
                pageIndex: pageIndex,
                rect: normRect,
                url: safeURL,
                destinationPageIndex: destIndex
            ))
        }

        return hits
    }

    // MARK: - Native Text Selection

    private static func extractTextLineRectsUnlocked(for pageIndex: Int, in doc: PDFKit.PDFDocument) -> [PDFNormalizedRect] {
        guard pageIndex >= 0, pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
            return []
        }
        let boxType = effectiveDisplayBox(for: page)
        let box = page.bounds(for: boxType)
        guard let fullSel = page.selection(for: box) else {
            return []
        }
        return normalizedLineRects(for: fullSel, on: page)
    }

    /// Returns cached normalized `[0...1]` bounding rects for all selectable text lines on `pageIndex`.
    /// When `nonBlocking` is `true`, returns immediately on cache miss and triggers async pre-warming.
    static func selectableTextLineRects(for pageIndex: Int, in pdfData: Data, nonBlocking: Bool = false) -> [PDFNormalizedRect] {
        guard pageIndex >= 0, !pdfData.isEmpty else { return [] }
        let fp = PDFDataFingerprint(pdfData)
        if let cached = pageMetadataStore.cachedTextLineRects(for: pageIndex, fingerprint: fp) {
            return cached
        }
        if nonBlocking {
            prewarmPages([pageIndex], in: pdfData)
            return []
        }
        let extracted = interactiveDocCache.withDocument(for: pdfData) { doc -> [PDFNormalizedRect] in
            extractTextLineRectsUnlocked(for: pageIndex, in: doc)
        } ?? []
        pageMetadataStore.storeTextLineRects(extracted, for: pageIndex, fingerprint: fp)
        return extracted
    }

    /// Fast cached hit-test indicating whether `normalizedPoint` lies on or immediately adjacent to
    /// a selectable text line on `pageIndex` (used for live I-beam cursor and drag-to-select routing).
    static func hasSelectableText(
        at normalizedPoint: CGPoint,
        pageIndex: Int,
        in pdfData: Data,
        nonBlocking: Bool = false
    ) -> Bool {
        guard normalizedPoint.x >= 0, normalizedPoint.x <= 1,
              normalizedPoint.y >= 0, normalizedPoint.y <= 1 else {
            return false
        }
        let lineRects = selectableTextLineRects(for: pageIndex, in: pdfData, nonBlocking: nonBlocking)
        guard !lineRects.isEmpty else { return false }
        let px = Double(normalizedPoint.x)
        let py = Double(normalizedPoint.y)
        let padX = 0.008
        let padY = 0.005
        for r in lineRects {
            if px >= (r.x - padX) && px <= (r.x + r.width + padX) &&
               py >= (r.y - padY) && py <= (r.y + r.height + padY) {
                return true
            }
        }
        return false
    }

    /// Non-blocking cache-only selectable text check for mouse hover; triggers background pre-warm on miss.
    static func hasSelectableTextIfCached(
        at normalizedPoint: CGPoint,
        pageIndex: Int,
        in pdfData: Data
    ) -> Bool {
        hasSelectableText(at: normalizedPoint, pageIndex: pageIndex, in: pdfData, nonBlocking: true)
    }

    /// Selects text between two normalized `[0...1]` top-left points on `pageIndex`.
    static func selectText(
        from startNorm: CGPoint,
        to endNorm: CGPoint,
        pageIndex: Int,
        in pdfData: Data
    ) -> PDFTextSelectionResult? {
        guard pageIndex >= 0, !pdfData.isEmpty else { return nil }
        return interactiveDocCache.withDocument(for: pdfData) { doc -> PDFTextSelectionResult? in
            guard pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
                return nil
            }
            let p0 = pagePoint(from: startNorm, on: page)
            let p1 = pagePoint(from: endNorm, on: page)
            if let selection = page.selection(from: p0, to: p1),
               let res = buildSelectionResult(selection, page: page, pageIndex: pageIndex) {
                return res
            }
            // Fallback when dragging slightly into margins: box-select across the dragged region.
            let minX = min(p0.x, p1.x)
            let minY = min(p0.y, p1.y)
            let rect = CGRect(
                x: minX,
                y: minY,
                width: max(abs(p1.x - p0.x), 2),
                height: max(abs(p1.y - p0.y), 2)
            )
            if let boxSelection = page.selection(for: rect),
               let res = buildSelectionResult(boxSelection, page: page, pageIndex: pageIndex) {
                return res
            }
            return nil
        }.flatMap({ $0 })
    }

    /// Selects the word at a normalized `[0...1]` top-left point on `pageIndex` (for double-click/tap).
    static func selectWord(
        at normalizedPoint: CGPoint,
        pageIndex: Int,
        in pdfData: Data
    ) -> PDFTextSelectionResult? {
        guard pageIndex >= 0, !pdfData.isEmpty else { return nil }
        return interactiveDocCache.withDocument(for: pdfData) { doc -> PDFTextSelectionResult? in
            guard pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
                return nil
            }
            let pt = pagePoint(from: normalizedPoint, on: page)
            guard let selection = page.selectionForWord(at: pt) else {
                return nil
            }
            return buildSelectionResult(selection, page: page, pageIndex: pageIndex)
        }.flatMap({ $0 })
    }

    /// Selects the full line at a normalized `[0...1]` top-left point on `pageIndex` (for triple-click/tap).
    static func selectLine(
        at normalizedPoint: CGPoint,
        pageIndex: Int,
        in pdfData: Data
    ) -> PDFTextSelectionResult? {
        guard pageIndex >= 0, !pdfData.isEmpty else { return nil }
        return interactiveDocCache.withDocument(for: pdfData) { doc -> PDFTextSelectionResult? in
            guard pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
                return nil
            }
            let pt = pagePoint(from: normalizedPoint, on: page)
            guard let selection = page.selectionForLine(at: pt) else {
                return nil
            }
            return buildSelectionResult(selection, page: page, pageIndex: pageIndex)
        }.flatMap({ $0 })
    }

    private static func buildSelectionResult(
        _ selection: PDFSelection,
        page: PDFPage,
        pageIndex: Int
    ) -> PDFTextSelectionResult? {
        let rawText = (selection.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rawText.isEmpty else { return nil }
        let rects = normalizedLineRects(for: selection, on: page)
        guard !rects.isEmpty else { return nil }
        return PDFTextSelectionResult(
            pageIndex: pageIndex,
            text: selection.string ?? rawText,
            rects: rects
        )
    }

    private static func normalizedLineRects(for selection: PDFSelection, on page: PDFPage) -> [PDFNormalizedRect] {
        var rects: [PDFNormalizedRect] = []
        let lines = selection.selectionsByLine()
        rects.reserveCapacity(max(lines.count, 1))

        for line in lines {
            guard line.pages.contains(page) else { continue }
            let bounds = line.bounds(for: page)
            if let norm = normalizedRect(from: bounds, on: page) {
                rects.append(norm)
            }
        }

        if rects.isEmpty {
            let fallback = selection.bounds(for: page)
            if let norm = normalizedRect(from: fallback, on: page) {
                rects.append(norm)
            }
        }

        return mergeLineRects(rects)
    }

    private static func mergeLineRects(_ rects: [PDFNormalizedRect]) -> [PDFNormalizedRect] {
        guard rects.count > 1 else { return rects }
        let sorted = rects.sorted { a, b in
            if abs(a.y - b.y) > min(a.height, b.height) * 0.45 {
                return a.y < b.y
            }
            return a.x < b.x
        }

        var merged: [PDFNormalizedRect] = []
        merged.reserveCapacity(sorted.count)

        for rect in sorted {
            if let last = merged.last {
                let minH = min(last.height, rect.height)
                let sameLine = abs((last.y + last.height * 0.5) - (rect.y + rect.height * 0.5)) <= max(minH * 0.45, 0.002)
                let horizontalGap = rect.x - (last.x + last.width)
                let closeHorizontally = horizontalGap <= max(minH * 0.6, 0.006) && horizontalGap >= -min(last.width, rect.width) - 0.01

                if sameLine && closeHorizontally {
                    let x0 = min(last.x, rect.x)
                    let y0 = min(last.y, rect.y)
                    let x1 = max(last.x + last.width, rect.x + rect.width)
                    let y1 = max(last.y + last.height, rect.y + rect.height)
                    merged[merged.count - 1] = PDFNormalizedRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
                    continue
                }
            }
            merged.append(rect)
        }
        return merged
    }

    private static func extractSnippet(
        for selection: PDFSelection,
        on page: PDFPage,
        cachedPageText: NSString? = nil,
        fallbackQuery: String
    ) -> String {
        let resolvedNS: NSString? = cachedPageText ?? (page.string.flatMap { $0.isEmpty ? nil : ($0 as NSString) })
        if let ns = resolvedNS, ns.length > 0, selection.numberOfTextRanges(on: page) > 0 {
            let range = selection.range(at: 0, on: page)
            if range.location != NSNotFound && range.location < ns.length {
                let contextBefore = 32
                let contextAfter = 48
                let start = max(0, range.location - contextBefore)
                let end = min(ns.length, range.location + range.length + contextAfter)
                let sliceRange = NSRange(location: start, length: max(0, end - start))
                var raw = ns.substring(with: sliceRange)
                raw = collapseWhitespace(raw)
                if !raw.isEmpty {
                    let prefix = start > 0 ? "…" : ""
                    let suffix = end < ns.length ? "…" : ""
                    return "\(prefix)\(raw)\(suffix)"
                }
            }
        }

        let fallback = collapseWhitespace(selection.string ?? fallbackQuery)
        return fallback.isEmpty ? fallbackQuery : fallback
    }

    private static func collapseWhitespace(_ input: String) -> String {
        var result = ""
        result.reserveCapacity(input.count)
        var lastWasSpace = true
        for scalar in input.unicodeScalars {
            if CharacterSet.whitespacesAndNewlines.contains(scalar) {
                if !lastWasSpace {
                    result.append(" ")
                    lastWasSpace = true
                }
            } else {
                result.unicodeScalars.append(scalar)
                lastWasSpace = false
            }
        }
        if result.hasSuffix(" ") {
            result.removeLast()
        }
        return result
    }

    // MARK: - CoreGraphics Rendering (Top-Left Y-Down Canvas Coordinates)

    /// Renders persisted text-snapped markups (highlights, underlines, strikethroughs) for `pageIndex`.
    static func drawTextMarkups(
        _ markups: [PDFTextMarkup],
        forPage pageIndex: Int,
        pageRect: CGRect,
        appearance: PDFPageAppearance,
        in ctx: CGContext
    ) {
        guard !markups.isEmpty, !pageRect.isEmpty else { return }
        let pageMarkups = markups.filter { $0.pageIndex == pageIndex && !$0.rects.isEmpty }
        guard !pageMarkups.isEmpty else { return }

        ctx.saveGState()
        ctx.clip(to: pageRect)

        for markup in pageMarkups {
            let c = markup.color
            let baseAlpha = max(0.05, min(1.0, c.a))

            switch markup.kind {
            case .highlight:
                ctx.saveGState()
                if appearance == .smartInvert {
                    ctx.setBlendMode(.screen)
                    ctx.setFillColor(CGColor(
                        red: CGFloat(c.r),
                        green: CGFloat(c.g),
                        blue: CGFloat(c.b),
                        alpha: CGFloat(baseAlpha * 0.34)
                    ))
                } else {
                    ctx.setBlendMode(.multiply)
                    ctx.setFillColor(CGColor(
                        red: CGFloat(c.r),
                        green: CGFloat(c.g),
                        blue: CGFloat(c.b),
                        alpha: CGFloat(baseAlpha * 0.42)
                    ))
                }
                for normRect in markup.rects {
                    let r = normRect.toCanvasRect(in: pageRect).insetBy(dx: -1.0, dy: -0.5)
                    guard r.width > 0.5, r.height > 0.5 else { continue }
                    let radius = min(2.5, r.height * 0.22)
                    let path = CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)
                    ctx.addPath(path)
                    ctx.fillPath()
                }
                ctx.restoreGState()

            case .underline:
                ctx.saveGState()
                ctx.setBlendMode(.normal)
                ctx.setStrokeColor(CGColor(
                    red: CGFloat(c.r),
                    green: CGFloat(c.g),
                    blue: CGFloat(c.b),
                    alpha: CGFloat(baseAlpha * 0.92)
                ))
                ctx.setLineCap(.round)
                for normRect in markup.rects {
                    let r = normRect.toCanvasRect(in: pageRect)
                    guard r.width > 0.5 else { continue }
                    let lineWidth = max(1.5, min(2.4, r.height * 0.12))
                    let y = r.maxY - max(1.0, r.height * 0.06)
                    ctx.setLineWidth(lineWidth)
                    ctx.beginPath()
                    ctx.move(to: CGPoint(x: r.minX, y: y))
                    ctx.addLine(to: CGPoint(x: r.maxX, y: y))
                    ctx.strokePath()
                }
                ctx.restoreGState()

            case .strikethrough:
                ctx.saveGState()
                ctx.setBlendMode(.normal)
                ctx.setStrokeColor(CGColor(
                    red: CGFloat(c.r),
                    green: CGFloat(c.g),
                    blue: CGFloat(c.b),
                    alpha: CGFloat(baseAlpha * 0.90)
                ))
                ctx.setLineCap(.round)
                for normRect in markup.rects {
                    let r = normRect.toCanvasRect(in: pageRect)
                    guard r.width > 0.5 else { continue }
                    let lineWidth = max(1.5, min(2.2, r.height * 0.11))
                    let y = r.midY
                    ctx.setLineWidth(lineWidth)
                    ctx.beginPath()
                    ctx.move(to: CGPoint(x: r.minX, y: y))
                    ctx.addLine(to: CGPoint(x: r.maxX, y: y))
                    ctx.strokePath()
                }
                ctx.restoreGState()
            }
        }

        ctx.restoreGState()
    }

    /// Renders full-text search match highlights for `pageIndex`:
    /// warm yellow/amber on all matches and bright orange fill + crisp border on `activeMatchId`.
    static func drawSearchHighlights(
        _ matches: [PDFSearchMatch],
        activeMatchId: String?,
        forPage pageIndex: Int,
        pageRect: CGRect,
        in ctx: CGContext
    ) {
        guard !matches.isEmpty, !pageRect.isEmpty else { return }
        let pageMatches = matches.filter { $0.pageIndex == pageIndex && !$0.rects.isEmpty }
        guard !pageMatches.isEmpty else { return }

        ctx.saveGState()
        ctx.clip(to: pageRect)

        // Draw inactive matches first so the active match always sits crisply on top.
        let inactiveFill = CGColor(red: 1.0, green: 0.84, blue: 0.04, alpha: 0.42)
        let activeFill = CGColor(red: 1.0, green: 0.58, blue: 0.0, alpha: 0.56)
        let activeBorder = CGColor(red: 0.95, green: 0.42, blue: 0.0, alpha: 0.96)

        ctx.setFillColor(inactiveFill)
        for match in pageMatches where match.id != activeMatchId {
            for normRect in match.rects {
                let r = normRect.toCanvasRect(in: pageRect).insetBy(dx: -1.0, dy: -0.75)
                guard r.width > 0.5, r.height > 0.5 else { continue }
                let radius = min(2.5, r.height * 0.22)
                let path = CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)
                ctx.addPath(path)
                ctx.fillPath()
            }
        }

        if let activeId = activeMatchId {
            for match in pageMatches where match.id == activeId {
                for normRect in match.rects {
                    let r = normRect.toCanvasRect(in: pageRect).insetBy(dx: -1.75, dy: -1.25)
                    guard r.width > 0.5, r.height > 0.5 else { continue }
                    let radius = min(3.0, r.height * 0.24)
                    let path = CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)
                    ctx.setFillColor(activeFill)
                    ctx.addPath(path)
                    ctx.fillPath()

                    ctx.setStrokeColor(activeBorder)
                    ctx.setLineWidth(1.5)
                    ctx.addPath(path)
                    ctx.strokePath()
                }
            }
        }

        ctx.restoreGState()
    }

    /// Renders a live blue translucent text selection highlight for `pageIndex`.
    static func drawLiveTextSelection(
        _ selection: PDFTextSelectionResult?,
        forPage pageIndex: Int,
        pageRect: CGRect,
        in ctx: CGContext
    ) {
        guard let selection,
              selection.pageIndex == pageIndex,
              !selection.rects.isEmpty,
              !pageRect.isEmpty else {
            return
        }

        ctx.saveGState()
        ctx.clip(to: pageRect)
        ctx.setFillColor(CGColor(red: 0.0, green: 0.48, blue: 1.0, alpha: 0.28))

        for normRect in selection.rects {
            let r = normRect.toCanvasRect(in: pageRect).insetBy(dx: -0.5, dy: -0.5)
            guard r.width > 0.5, r.height > 0.5 else { continue }
            let radius = min(2.0, r.height * 0.18)
            let path = CGPath(roundedRect: r, cornerWidth: radius, cornerHeight: radius, transform: nil)
            ctx.addPath(path)
            ctx.fillPath()
        }

        ctx.restoreGState()
    }
}
