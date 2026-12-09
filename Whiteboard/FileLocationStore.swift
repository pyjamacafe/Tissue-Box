import CoreGraphics
import Foundation

/// Persisted last reading/viewing location for any Tissue-Box file (PDF, Markdown, or Whiteboard Canvas).
/// Stored per board ID in lightweight local UserDefaults so reading/scrolling never dirties or rewrites board files.
nonisolated struct FileLastLocation: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Equatable, Sendable {
        case pdf
        case markdown
        case canvas
    }

    var kind: Kind
    // PDF & Canvas viewport fields (canvas-space center so restoration survives window resizes)
    var pageIndex: Int?
    var centerX: Double?
    var centerY: Double?
    var scale: Double?
    var scrollMode: PDFScrollMode?
    var zoomMode: PDFZoomMode?
    // Markdown fields
    var scrollRatio: Double?
    var scrollTop: Double?
    var maxScroll: Double?
    var editorScrollRatio: Double?
    var updatedAt: Double

    static func pdf(
        pageIndex: Int,
        center: CGPoint,
        scale: CGFloat,
        scrollMode: PDFScrollMode,
        zoomMode: PDFZoomMode,
        updatedAt: Double = Date().timeIntervalSince1970
    ) -> FileLastLocation {
        FileLastLocation(
            kind: .pdf,
            pageIndex: max(0, pageIndex),
            centerX: Double(center.x),
            centerY: Double(center.y),
            scale: min(max(Double(scale), 0.15), 6.0),
            scrollMode: scrollMode,
            zoomMode: zoomMode,
            updatedAt: updatedAt
        )
    }

    static func markdown(
        scrollRatio: Double,
        scrollTop: Double? = nil,
        maxScroll: Double? = nil,
        editorScrollRatio: Double? = nil,
        updatedAt: Double = Date().timeIntervalSince1970
    ) -> FileLastLocation {
        FileLastLocation(
            kind: .markdown,
            scrollRatio: min(max(scrollRatio.isFinite ? scrollRatio : 0, 0), 1),
            scrollTop: scrollTop.flatMap { $0.isFinite ? max(0, $0) : nil },
            maxScroll: maxScroll.flatMap { $0.isFinite ? max(0, $0) : nil },
            editorScrollRatio: editorScrollRatio.flatMap { $0.isFinite ? min(max($0, 0), 1) : nil },
            updatedAt: updatedAt
        )
    }

    static func canvas(
        center: CGPoint,
        scale: CGFloat,
        updatedAt: Double = Date().timeIntervalSince1970
    ) -> FileLastLocation {
        FileLastLocation(
            kind: .canvas,
            centerX: Double(center.x),
            centerY: Double(center.y),
            scale: min(max(Double(scale), 0.15), 5.0),
            updatedAt: updatedAt
        )
    }

    /// Computes the exact restored scroll offset (in CSS/web px) for a Markdown view of current scrollable height `currentMaxScroll`.
    func restoredMarkdownScrollTop(currentMaxScroll: Double) -> Double {
        let safeMax = max(0, currentMaxScroll.isFinite ? currentMaxScroll : 0)
        guard safeMax > 0 else { return 0 }
        if let savedTop = scrollTop, savedTop.isFinite,
           let savedMax = maxScroll, savedMax.isFinite, savedMax > 0,
           abs(safeMax - savedMax) <= 60 {
            return min(max(savedTop, 0), safeMax)
        }
        let ratio = min(max((scrollRatio ?? 0).isFinite ? (scrollRatio ?? 0) : 0, 0), 1)
        return ratio * safeMax
    }

    /// Computes the exact restored PDF viewport `(pageIndex, offset, scale, zoomMode)` for `pdf` in `viewportSize`.
    func restoredPDFViewport(
        for pdf: PDFCanvasDocument,
        viewportSize: CGSize,
        fallbackZoomMode: PDFZoomMode
    ) -> (pageIndex: Int, offset: CGSize, scale: CGFloat, zoomMode: PDFZoomMode) {
        let clampedPage = pdf.clampedPageIndex(pageIndex ?? 0)
        let effectiveZoom = zoomMode ?? fallbackZoomMode

        if let savedMode = scrollMode, savedMode != pdf.scrollMode {
            let vp = pdf.viewport(for: effectiveZoom, pageIndex: clampedPage, viewportSize: viewportSize)
            return (clampedPage, vp.offset, vp.scale, effectiveZoom)
        }

        guard let cx = centerX, cx.isFinite,
              let cy = centerY, cy.isFinite,
              let sc = scale, sc.isFinite, sc > 0.05 else {
            let vp = pdf.viewport(for: effectiveZoom, pageIndex: clampedPage, viewportSize: viewportSize)
            return (clampedPage, vp.offset, vp.scale, effectiveZoom)
        }

        var targetScale = min(max(CGFloat(sc), 0.15), 6.0)
        if effectiveZoom == .fitWidth || effectiveZoom == .fitHeight {
            let fitVp = pdf.viewport(for: effectiveZoom, pageIndex: clampedPage, viewportSize: viewportSize)
            targetScale = fitVp.scale
        }

        let rawOffset = CGSize(
            width: viewportSize.width / 2 - CGFloat(cx) * targetScale,
            height: viewportSize.height / 2 - CGFloat(cy) * targetScale
        )
        let clamped = pdf.clampedViewport(
            offset: rawOffset,
            scale: targetScale,
            viewportSize: viewportSize,
            currentPageIndex: clampedPage
        )
        return (clampedPage, clamped.offset, clamped.scale, effectiveZoom)
    }
}

/// Lightweight, LRU-capped per-board last-location persistence backed by `UserDefaults`.
@MainActor
final class FileLocationStore {
    static let shared = FileLocationStore(userDefaults: .standard)

    static let storageKey = "tissuebox.fileLastLocations.v1"
    static let maxEntries = 500

    private let userDefaults: UserDefaults
    private var cache: [String: FileLastLocation]?
    private var pendingSaves: [String: FileLastLocation] = [:]
    private var debounceWork: DispatchWorkItem?

    init(userDefaults: UserDefaults) {
        self.userDefaults = userDefaults
    }

    func location(for boardId: String?) -> FileLastLocation? {
        guard let boardId, !boardId.isEmpty else { return nil }
        if let pending = pendingSaves[boardId] {
            return pending
        }
        return ensureLoaded()[boardId]
    }

    func save(_ location: FileLastLocation, for boardId: String?) {
        guard let boardId, !boardId.isEmpty else { return }
        pendingSaves.removeValue(forKey: boardId)
        var map = ensureLoaded()
        map[boardId] = location
        pruneIfNeeded(&map)
        cache = map
        persist(map)
    }

    func scheduleSave(_ location: FileLastLocation, for boardId: String?, delay: TimeInterval = 0.2) {
        guard let boardId, !boardId.isEmpty else { return }
        pendingSaves[boardId] = location
        debounceWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor [weak self] in
                self?.flush()
            }
        }
        debounceWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func flush() {
        debounceWork?.cancel()
        debounceWork = nil
        guard !pendingSaves.isEmpty else { return }
        var map = ensureLoaded()
        for (id, loc) in pendingSaves {
            map[id] = loc
        }
        pendingSaves.removeAll()
        pruneIfNeeded(&map)
        cache = map
        persist(map)
    }

    func remove(for boardId: String?) {
        guard let boardId, !boardId.isEmpty else { return }
        pendingSaves.removeValue(forKey: boardId)
        var map = ensureLoaded()
        if map.removeValue(forKey: boardId) != nil {
            cache = map
            persist(map)
        }
    }

    func clearAll() {
        debounceWork?.cancel()
        debounceWork = nil
        pendingSaves.removeAll()
        cache = [:]
        userDefaults.removeObject(forKey: Self.storageKey)
    }

    private func ensureLoaded() -> [String: FileLastLocation] {
        if let cache { return cache }
        guard let data = userDefaults.data(forKey: Self.storageKey),
              let decoded = try? JSONDecoder().decode([String: FileLastLocation].self, from: data) else {
            let empty: [String: FileLastLocation] = [:]
            cache = empty
            return empty
        }
        cache = decoded
        return decoded
    }

    private func pruneIfNeeded(_ map: inout [String: FileLastLocation]) {
        guard map.count > Self.maxEntries else { return }
        let sortedByAge = map.sorted { $0.value.updatedAt < $1.value.updatedAt }
        let excess = map.count - Self.maxEntries
        for (key, _) in sortedByAge.prefix(excess) {
            map.removeValue(forKey: key)
        }
    }

    private func persist(_ map: [String: FileLastLocation]) {
        guard let data = try? JSONEncoder().encode(map) else { return }
        userDefaults.set(data, forKey: Self.storageKey)
    }
}
