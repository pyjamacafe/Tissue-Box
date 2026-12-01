import CoreGraphics
import CoreImage
import Foundation
import PDFKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Represents a single entry in a PDF's embedded Table of Contents (Outline) tree.
struct PDFOutlineItem: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let pageIndex: Int?
    let children: [PDFOutlineItem]
}

/// Thread-safe, lazy LRU zoom-aware `PDFKit` (with `CGPDFDocument` fallback) tile & thumbnail renderer.
/// - Parses `PDFKit.PDFDocument` lazily on its dedicated serial `renderQueue` (never across threads)
///   so annotations (`/Annots` — PencilKit/Freeform ink, Preview markup, stamps, form widgets,
///   appearance streams `/AP`) and owner-encrypted PDFs render identically to macOS Preview.
/// - Quantizes zoom into discrete buckets `[1.0, 1.5, 2.0, 3.0, 4.0, 6.0]` × display scale,
///   capped at `4096px` max dimension per tile so memory stays tightly bounded.
/// - Maintains an LRU cache (`CGImage`) plus a lightweight ~120pt thumbnail cache
///   for the Pages navigator and instant low-res fallback during fast scrolling/zooming.
nonisolated final class PDFCanvasCache: @unchecked Sendable {
    static let zoomBuckets: [CGFloat] = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0]
    static let maxTilePixelDimension: CGFloat = 4096
    static let maxCachedTiles: Int = 14
    static let thumbnailTargetWidthPt: CGFloat = 120

    private static let sharedCIContext = CIContext(options: nil)

    private struct TileKey: Hashable {
        let pageIndex: Int
        let bucketIndex: Int
        let smartInvert: Bool
    }

    private struct ThumbKey: Hashable {
        let pageIndex: Int
        let smartInvert: Bool
    }

    private let pdfData: Data
    private let pageSizes: [CodablePoint]
    private let pdfDocument: CGPDFDocument?
    /// Accessed strictly on the serial `renderQueue` to preserve PDFKit thread-safety.
    private var pdfKitDocument: PDFKit.PDFDocument?
    private var pdfKitDocumentLoaded: Bool = false
    private let renderQueue = DispatchQueue(label: "com.whiteboard.pdfcanvas.render", qos: .userInitiated)
    private let lock = NSLock()

    private var tileCache: [TileKey: CGImage] = [:]
    private var tileLRUOrder: [TileKey] = []
    private var inFlightTiles: Set<TileKey> = []

    private var thumbCGImages: [ThumbKey: CGImage] = [:]
    private var inFlightThumbs: Set<ThumbKey> = []

    private var debouncedWorkItems: [Int: DispatchWorkItem] = [:]

    init(pdfData: Data, pageSizes: [CodablePoint]) {
        self.pdfData = pdfData
        self.pageSizes = pageSizes
        self.pdfDocument = Self.openUnlockedCGPDFDocument(from: pdfData)
    }

    /// Must ONLY be called on `renderQueue`.
    private func resolvedPDFKitDocumentOnRenderQueue() -> PDFKit.PDFDocument? {
        if !pdfKitDocumentLoaded {
            pdfKitDocumentLoaded = true
            pdfKitDocument = Self.openUnlockedPDFKitDocument(from: pdfData)
        }
        return pdfKitDocument
    }

    var pageCount: Int {
        if !pageSizes.isEmpty { return pageSizes.count }
        return pdfDocument?.numberOfPages ?? 0
    }

    // MARK: - Unlocked PDF Document Loaders

    static func openUnlockedPDFKitDocument(from data: Data) -> PDFKit.PDFDocument? {
        guard !data.isEmpty, let doc = PDFKit.PDFDocument(data: data) else {
            return nil
        }
        if doc.isLocked {
            _ = doc.unlock(withPassword: "")
        }
        if doc.isLocked, let pw = PDFFormAndSecurityEngine.sessionPassword(for: data) {
            _ = doc.unlock(withPassword: pw)
        }
        return doc.isLocked ? nil : doc
    }

    static func openUnlockedCGPDFDocument(from data: Data) -> CGPDFDocument? {
        guard !data.isEmpty,
              let provider = CGDataProvider(data: data as CFData),
              let doc = CGPDFDocument(provider) else {
            return nil
        }
        if doc.isEncrypted && !doc.isUnlocked {
            _ = doc.unlockWithPassword("")
            if !doc.isUnlocked, let pw = PDFFormAndSecurityEngine.sessionPassword(for: data) {
                _ = pw.withCString { doc.unlockWithPassword($0) }
            }
        }
        return doc
    }

    // MARK: - Fast Metadata-Only Page Size Extraction (< 50ms)

    /// Extracts true PDF page sizes (in PDF points) using `cropBox` (falling back to `mediaBox`)
    /// and respecting each page's rotation. Never rasterizes any page content.
    static func extractPageSizes(from data: Data) -> [CodablePoint]? {
        guard !data.isEmpty else { return nil }
        if let kitDoc = openUnlockedPDFKitDocument(from: data), kitDoc.pageCount > 0 {
            var sizes: [CodablePoint] = []
            sizes.reserveCapacity(kitDoc.pageCount)
            for idx in 0..<kitDoc.pageCount {
                guard let page = kitDoc.page(at: idx) else { continue }
                let sz = effectivePageSize(for: page)
                sizes.append(CodablePoint(CGPoint(x: sz.width, y: sz.height)))
            }
            if !sizes.isEmpty { return sizes }
        }
        guard let doc = openUnlockedCGPDFDocument(from: data),
              doc.numberOfPages > 0 else {
            return nil
        }
        var sizes: [CodablePoint] = []
        sizes.reserveCapacity(doc.numberOfPages)
        for pageNum in 1...doc.numberOfPages {
            guard let page = doc.page(at: pageNum) else { continue }
            let sz = effectivePageSize(for: page)
            sizes.append(CodablePoint(CGPoint(x: sz.width, y: sz.height)))
        }
        return sizes.isEmpty ? nil : sizes
    }

    static func effectiveBoxType(for page: PDFPage) -> PDFDisplayBox {
        let crop = page.bounds(for: .cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return .cropBox
        }
        return .mediaBox
    }

    static func effectivePageSize(for page: PDFPage) -> CGSize {
        let box = page.bounds(for: effectiveBoxType(for: page))
        let rot = ((page.rotation % 360) + 360) % 360
        if rot == 90 || rot == 270 {
            return CGSize(width: max(1, box.height), height: max(1, box.width))
        }
        return CGSize(width: max(1, box.width), height: max(1, box.height))
    }

    static func effectiveBoxType(for page: CGPDFPage) -> CGPDFBox {
        let crop = page.getBoxRect(.cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return .cropBox
        }
        return .mediaBox
    }

    static func effectivePageSize(for page: CGPDFPage) -> CGSize {
        let box = page.getBoxRect(effectiveBoxType(for: page))
        let rot = ((page.rotationAngle % 360) + 360) % 360
        if rot == 90 || rot == 270 {
            return CGSize(width: max(1, box.height), height: max(1, box.width))
        }
        return CGSize(width: max(1, box.width), height: max(1, box.height))
    }

    // MARK: - Table of Contents (Outline) Extraction

    /// Extracts the hierarchical Table of Contents (outline) from raw PDF bytes via `PDFKit`.
    /// Runs safely off the main thread and returns an empty array if the PDF has no outline.
    static func extractOutline(from data: Data) -> [PDFOutlineItem] {
        guard !data.isEmpty,
              let pdfDoc = openUnlockedPDFKitDocument(from: data),
              let root = pdfDoc.outlineRoot,
              root.numberOfChildren > 0 else {
            return []
        }

        func walk(_ node: PDFOutline, prefix: String, depth: Int) -> [PDFOutlineItem] {
            guard depth < 16 else { return [] }
            var result: [PDFOutlineItem] = []
            let count = node.numberOfChildren
            result.reserveCapacity(count)
            for i in 0..<count {
                guard let child = node.child(at: i) else { continue }
                let rawTitle = (child.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let destPage: PDFPage? = child.destination?.page
                    ?? (child.action as? PDFActionGoTo)?.destination.page
                let resolvedIndex: Int? = {
                    guard let page = destPage else { return nil }
                    let idx = pdfDoc.index(for: page)
                    return idx == NSNotFound ? nil : idx
                }()
                let itemId = prefix.isEmpty ? "\(i)" : "\(prefix).\(i)"
                let subItems = walk(child, prefix: itemId, depth: depth + 1)
                let title = rawTitle.isEmpty ? (resolvedIndex.map { "Page \($0 + 1)" } ?? "Untitled") : rawTitle
                result.append(PDFOutlineItem(
                    id: itemId,
                    title: title,
                    pageIndex: resolvedIndex,
                    children: subItems
                ))
            }
            return result
        }

        return walk(root, prefix: "", depth: 0)
    }

    // MARK: - Zoom Quantization

    static func bucketIndex(for targetScale: CGFloat) -> Int {
        let clamped = max(targetScale, 0.5)
        for (idx, bucket) in zoomBuckets.enumerated() {
            if clamped <= bucket * 1.08 {
                return idx
            }
        }
        return zoomBuckets.count - 1
    }

    // MARK: - Synchronous Best-Cached Lookup (Zero Blank Flash)

    func bestCachedImage(
        for pageIndex: Int,
        targetScale: CGFloat,
        appearance: PDFPageAppearance = .original
    ) -> CGImage? {
        bestCachedTile(for: pageIndex, targetScale: targetScale, appearance: appearance)?.image
    }

    func bestCachedTile(
        for pageIndex: Int,
        targetScale: CGFloat,
        appearance: PDFPageAppearance = .original
    ) -> (image: CGImage, isExact: Bool)? {
        let wantInvert = (appearance == .smartInvert)
        let desiredBucket = Self.bucketIndex(for: targetScale)
        let exactKey = TileKey(pageIndex: pageIndex, bucketIndex: desiredBucket, smartInvert: wantInvert)

        lock.lock()
        defer { lock.unlock() }

        if let exact = tileCache[exactKey] {
            touchLRUUnlocked(exactKey)
            return (exact, true)
        }

        // Fallback 1: nearest cached zoom bucket for same page & invert mode (prefer higher res on tie)
        var bestKey: TileKey?
        var bestDist = Int.max
        for key in tileCache.keys where key.pageIndex == pageIndex && key.smartInvert == wantInvert {
            let dist = abs(key.bucketIndex - desiredBucket)
            if dist < bestDist || (dist == bestDist && key.bucketIndex > (bestKey?.bucketIndex ?? -1)) {
                bestDist = dist
                bestKey = key
            }
        }
        if let bestKey, let img = tileCache[bestKey] {
            touchLRUUnlocked(bestKey)
            return (img, false)
        }

        // Fallback 2: cached thumbnail for same page & invert mode
        let thumbKey = ThumbKey(pageIndex: pageIndex, smartInvert: wantInvert)
        if let thumb = thumbCGImages[thumbKey] {
            return (thumb, false)
        }

        return nil
    }

    // MARK: - Asynchronous Tile Rendering

    func requestRender(
        pageIndex: Int,
        targetScale: CGFloat,
        displayScale: CGFloat = 2.0,
        appearance: PDFPageAppearance = .original,
        completion: @escaping @MainActor () -> Void
    ) {
        guard pageIndex >= 0, pageIndex < pageCount else { return }
        let wantInvert = (appearance == .smartInvert)
        let bIdx = Self.bucketIndex(for: targetScale)
        let key = TileKey(pageIndex: pageIndex, bucketIndex: bIdx, smartInvert: wantInvert)

        lock.lock()
        if tileCache[key] != nil || inFlightTiles.contains(key) {
            lock.unlock()
            return
        }
        inFlightTiles.insert(key)
        lock.unlock()

        let bucketScale = Self.zoomBuckets[bIdx]
        let rawPixelScale = bucketScale * max(displayScale, 1.0)

        renderQueue.async { [weak self] in
            guard let self else { return }
            defer {
                self.lock.lock()
                self.inFlightTiles.remove(key)
                self.lock.unlock()
            }

            let rendered: CGImage?
            if let kitDoc = self.resolvedPDFKitDocumentOnRenderQueue(),
               let kitPage = kitDoc.page(at: pageIndex) {
                let ptSize: CGSize
                if self.pageSizes.indices.contains(pageIndex) {
                    ptSize = CGSize(width: self.pageSizes[pageIndex].x, height: self.pageSizes[pageIndex].y)
                } else {
                    ptSize = Self.effectivePageSize(for: kitPage)
                }
                let maxPt = max(ptSize.width, ptSize.height, 1)
                let cappedScale = min(rawPixelScale, Self.maxTilePixelDimension / maxPt)
                let pxW = max(2, Int((ptSize.width * cappedScale).rounded()))
                let pxH = max(2, Int((ptSize.height * cappedScale).rounded()))
                rendered = Self.renderPageCGImage(
                    page: kitPage,
                    pixelWidth: pxW,
                    pixelHeight: pxH,
                    smartInvert: wantInvert
                )
            } else if let doc = self.pdfDocument,
                      let page = doc.page(at: pageIndex + 1) {
                let ptSize: CGSize
                if self.pageSizes.indices.contains(pageIndex) {
                    ptSize = CGSize(width: self.pageSizes[pageIndex].x, height: self.pageSizes[pageIndex].y)
                } else {
                    ptSize = Self.effectivePageSize(for: page)
                }
                let maxPt = max(ptSize.width, ptSize.height, 1)
                let cappedScale = min(rawPixelScale, Self.maxTilePixelDimension / maxPt)
                let pxW = max(2, Int((ptSize.width * cappedScale).rounded()))
                let pxH = max(2, Int((ptSize.height * cappedScale).rounded()))
                rendered = Self.renderPageCGImage(
                    page: page,
                    pixelWidth: pxW,
                    pixelHeight: pxH,
                    smartInvert: wantInvert
                )
            } else {
                rendered = nil
            }

            guard let cgImg = rendered else {
                return
            }

            self.lock.lock()
            self.insertTileUnlocked(cgImg, for: key)
            self.lock.unlock()

            Task { @MainActor in
                completion()
            }
        }
    }

    /// Schedules a debounced tile render (~120ms) when a lower-resolution fallback tile is already visible,
    /// or dispatches immediately when no image is cached yet so pages never stay blank.
    func scheduleRenderIfNeeded(
        pageIndex: Int,
        targetScale: CGFloat,
        displayScale: CGFloat,
        appearance: PDFPageAppearance,
        hasFallback: Bool,
        completion: @escaping @MainActor () -> Void
    ) {
        if !hasFallback {
            requestRender(
                pageIndex: pageIndex,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                completion: completion
            )
            return
        }

        lock.lock()
        debouncedWorkItems[pageIndex]?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.requestRender(
                pageIndex: pageIndex,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                completion: completion
            )
        }
        debouncedWorkItems[pageIndex] = item
        lock.unlock()

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: item)
    }

    /// Background-prefetches neighboring pages (`max+1`, `min-1`, `max+2`) at the current zoom bucket
    /// so scrolling forward or backward lands on already-crisp tiles.
    func prefetchAdjacentPages(
        around visiblePages: [Int],
        targetScale: CGFloat,
        displayScale: CGFloat,
        appearance: PDFPageAppearance
    ) {
        guard let first = visiblePages.first, let last = visiblePages.last, pageCount > 1 else { return }
        let candidates = [last + 1, first - 1, last + 2].filter { $0 >= 0 && $0 < pageCount }
        for idx in candidates {
            requestRender(
                pageIndex: idx,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                completion: {}
            )
        }
    }

    // MARK: - Thumbnail Cache (Pages Navigator)

    func thumbnail(
        for pageIndex: Int,
        appearance: PDFPageAppearance = .original,
        completion: @escaping @MainActor () -> Void
    ) -> PlatformImage? {
        guard pageIndex >= 0, pageIndex < pageCount else { return nil }
        let wantInvert = (appearance == .smartInvert)
        let key = ThumbKey(pageIndex: pageIndex, smartInvert: wantInvert)

        lock.lock()
        if let cgImg = thumbCGImages[key] {
            lock.unlock()
            return Self.platformImage(from: cgImg)
        }
        if inFlightThumbs.contains(key) {
            lock.unlock()
            return nil
        }
        inFlightThumbs.insert(key)
        lock.unlock()

        renderQueue.async { [weak self] in
            guard let self else { return }
            defer {
                self.lock.lock()
                self.inFlightThumbs.remove(key)
                self.lock.unlock()
            }

            let rendered: CGImage?
            if let kitDoc = self.resolvedPDFKitDocumentOnRenderQueue(),
               let kitPage = kitDoc.page(at: pageIndex) {
                let ptSize = Self.effectivePageSize(for: kitPage)
                let aspect = ptSize.height / max(ptSize.width, 1)
                // Render at 2x for crisp Retina thumbnails (~240px wide)
                let pxW = Int((Self.thumbnailTargetWidthPt * 2).rounded())
                let pxH = max(2, min(480, Int((CGFloat(pxW) * aspect).rounded())))
                rendered = Self.renderPageCGImage(
                    page: kitPage,
                    pixelWidth: pxW,
                    pixelHeight: pxH,
                    smartInvert: wantInvert
                )
            } else if let doc = self.pdfDocument,
                      let page = doc.page(at: pageIndex + 1) {
                let ptSize = Self.effectivePageSize(for: page)
                let aspect = ptSize.height / max(ptSize.width, 1)
                // Render at 2x for crisp Retina thumbnails (~240px wide)
                let pxW = Int((Self.thumbnailTargetWidthPt * 2).rounded())
                let pxH = max(2, min(480, Int((CGFloat(pxW) * aspect).rounded())))
                rendered = Self.renderPageCGImage(
                    page: page,
                    pixelWidth: pxW,
                    pixelHeight: pxH,
                    smartInvert: wantInvert
                )
            } else {
                rendered = nil
            }

            guard let cgImg = rendered else {
                return
            }

            self.lock.lock()
            self.thumbCGImages[key] = cgImg
            self.lock.unlock()

            Task { @MainActor in
                completion()
            }
        }
        return nil
    }

    func clearCaches() {
        lock.lock()
        tileCache.removeAll()
        tileLRUOrder.removeAll()
        thumbCGImages.removeAll()
        for item in debouncedWorkItems.values { item.cancel() }
        debouncedWorkItems.removeAll()
        lock.unlock()
    }

    // MARK: - LRU Maintenance (Lock Held)

    private func touchLRUUnlocked(_ key: TileKey) {
        if let idx = tileLRUOrder.firstIndex(of: key) {
            tileLRUOrder.remove(at: idx)
        }
        tileLRUOrder.append(key)
    }

    private func insertTileUnlocked(_ image: CGImage, for key: TileKey) {
        tileCache[key] = image
        touchLRUUnlocked(key)
        while tileLRUOrder.count > Self.maxCachedTiles {
            let evicted = tileLRUOrder.removeFirst()
            tileCache.removeValue(forKey: evicted)
        }
    }

    // MARK: - PDFKit & CoreGraphics PDF Page Rasterizers

    /// Draws `PDFKit.PDFPage` scaled to fill `targetRect` identically to macOS Preview, including
    /// all PDF annotations (`/Annots` — PencilKit/Freeform ink, markup, stamps, form widgets,
    /// appearance streams `/AP`), OCG layers, and rotation/cropBox handling.
    static func drawPDFPage(_ page: PDFPage, into targetRect: CGRect, in ctx: CGContext) {
        let box = effectiveBoxType(for: page)
        let natSize = effectivePageSize(for: page)
        guard natSize.width > 0, natSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else { return }

        page.displaysAnnotations = true

        let scale = min(targetRect.width / natSize.width, targetRect.height / natSize.height)
        let fittedW = natSize.width * scale
        let fittedH = natSize.height * scale
        let dx = targetRect.minX + (targetRect.width - fittedW) / 2
        let dy = targetRect.minY + (targetRect.height - fittedH) / 2

        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: dx, y: dy)
        ctx.scaleBy(x: scale, y: scale)
        ctx.interpolationQuality = .high
        // Do NOT also concatenate `page.transform(for: box)` — `PDFPage.draw(with: box, to: ctx)`
        // already applies box origin translation and page rotation internally.
        page.draw(with: box, to: ctx)
        ctx.restoreGState()
    }

    static func renderPageCGImage(
        page: PDFPage,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        guard pixelWidth > 0, pixelHeight > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pixelWidth,
            height: pixelHeight,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        let targetRect = CGRect(x: 0, y: 0, width: CGFloat(pixelWidth), height: CGFloat(pixelHeight))
        ctx.setFillColor(CGColor(gray: 1.0, alpha: 1.0))
        ctx.fill(targetRect)

        drawPDFPage(page, into: targetRect, in: ctx)

        guard let baseImage = ctx.makeImage() else { return nil }
        if !smartInvert {
            return baseImage
        }
        return applySmartInvert(to: baseImage) ?? baseImage
    }

    /// Convenience helper to rasterize page `pageIndex` from raw PDF bytes via `PDFKit` (with
    /// `CGPDFDocument` fallback), unlocking owner-encrypted / session-password PDFs automatically.
    static func renderPageCGImage(
        pdfData: Data,
        pageIndex: Int,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        if let kitDoc = openUnlockedPDFKitDocument(from: pdfData),
           let kitPage = kitDoc.page(at: pageIndex) {
            return renderPageCGImage(
                page: kitPage,
                pixelWidth: pixelWidth,
                pixelHeight: pixelHeight,
                smartInvert: smartInvert
            )
        }
        if let cgDoc = openUnlockedCGPDFDocument(from: pdfData),
           let cgPage = cgDoc.page(at: pageIndex + 1) {
            return renderPageCGImage(
                page: cgPage,
                pixelWidth: pixelWidth,
                pixelHeight: pixelHeight,
                smartInvert: smartInvert
            )
        }
        return nil
    }

    /// Draws `page` scaled to fill `targetRect` (preserving aspect ratio, centered if aspect differs).
    /// Unlike `CGPDFPage.getDrawingTransform` alone—which Apple's CoreGraphics clamps to scale ≤ 1.0
    /// (causing Retina/zoomed bitmaps to shrink toward the center!)—this computes the 1:1 natural-size
    /// box/rotation transform first and then scales explicitly to `targetRect` at any magnification.
    static func drawPDFPage(_ page: CGPDFPage, into targetRect: CGRect, in ctx: CGContext) {
        let boxType = effectiveBoxType(for: page)
        let natSize = effectivePageSize(for: page)
        guard natSize.width > 0, natSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else { return }

        let natRect = CGRect(origin: .zero, size: natSize)
        let unitTransform = page.getDrawingTransform(boxType, rect: natRect, rotate: 0, preserveAspectRatio: true)

        let scale = min(targetRect.width / natSize.width, targetRect.height / natSize.height)
        let fittedW = natSize.width * scale
        let fittedH = natSize.height * scale
        let dx = targetRect.minX + (targetRect.width - fittedW) / 2
        let dy = targetRect.minY + (targetRect.height - fittedH) / 2

        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: dx, y: dy)
        ctx.scaleBy(x: scale, y: scale)
        ctx.concatenate(unitTransform)
        ctx.interpolationQuality = .high
        ctx.drawPDFPage(page)
        ctx.restoreGState()
    }

    static func renderPageCGImage(
        page: CGPDFPage,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        guard pixelWidth > 0, pixelHeight > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pixelWidth,
            height: pixelHeight,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        let targetRect = CGRect(x: 0, y: 0, width: CGFloat(pixelWidth), height: CGFloat(pixelHeight))
        ctx.setFillColor(CGColor(gray: 1.0, alpha: 1.0))
        ctx.fill(targetRect)

        drawPDFPage(page, into: targetRect, in: ctx)

        guard let baseImage = ctx.makeImage() else { return nil }
        if !smartInvert {
            return baseImage
        }
        return applySmartInvert(to: baseImage) ?? baseImage
    }

    /// Smart-inverts a PDF page bitmap for comfortable dark-mode reading:
    /// inverts luminance (white paper -> dark paper, black text -> light text) while rotating
    /// hue by 180° so colored charts, photos, and diagrams keep their natural hues.
    static func applySmartInvert(to image: CGImage) -> CGImage? {
        let ciInput = CIImage(cgImage: image)
        guard let invertFilter = CIFilter(name: "CIColorInvert") else { return nil }
        invertFilter.setValue(ciInput, forKey: kCIInputImageKey)
        guard var output = invertFilter.outputImage else { return nil }

        if let hueFilter = CIFilter(name: "CIHueAdjust") {
            hueFilter.setValue(output, forKey: kCIInputImageKey)
            hueFilter.setValue(Float.pi, forKey: kCIInputAngleKey)
            if let hueOut = hueFilter.outputImage {
                output = hueOut
            }
        }
        return sharedCIContext.createCGImage(output, from: ciInput.extent)
    }

    private static func platformImage(from cgImage: CGImage) -> PlatformImage {
        #if os(macOS)
        return NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width / 2, height: cgImage.height / 2))
        #else
        return UIImage(cgImage: cgImage, scale: 2.0, orientation: .up)
        #endif
    }
}

/// Shared CoreGraphics renderer for Bounded PDF Canvas Mode used identically on macOS and iOS.
enum PDFCanvasRenderer {
    static func deskBackdropCGColor(isDarkMode: Bool) -> CGColor {
        if isDarkMode {
            return CGColor(red: 26.0 / 255.0, green: 27.0 / 255.0, blue: 30.0 / 255.0, alpha: 1.0)
        } else {
            return CGColor(red: 235.0 / 255.0, green: 236.0 / 255.0, blue: 240.0 / 255.0, alpha: 1.0)
        }
    }

    static func deskBackdropColor(isDarkMode: Bool) -> Color {
        if isDarkMode {
            return Color(red: 26.0 / 255.0, green: 27.0 / 255.0, blue: 30.0 / 255.0)
        } else {
            return Color(red: 235.0 / 255.0, green: 236.0 / 255.0, blue: 240.0 / 255.0)
        }
    }

    static func pagePaperCGColor(for appearance: PDFPageAppearance) -> CGColor {
        switch appearance {
        case .original:
            return CGColor(gray: 1.0, alpha: 1.0)
        case .dim:
            return CGColor(red: 228.0 / 255.0, green: 225.0 / 255.0, blue: 220.0 / 255.0, alpha: 1.0)
        case .smartInvert:
            return CGColor(red: 24.0 / 255.0, green: 24.0 / 255.0, blue: 27.0 / 255.0, alpha: 1.0)
        }
    }

    /// Draws all visible PDF pages and their strictly page-clipped annotations in canvas coordinates.
    /// `ctx` must already have the viewport `(offset, scale)` transform applied.
    @MainActor
    static func drawCommittedPDFScene(
        in ctx: CGContext,
        model: DrawingModel,
        pdf: PDFCanvasDocument,
        visibleCanvasRect: CGRect,
        scale: CGFloat,
        displayScale: CGFloat,
        pathCache: StrokePathCache
    ) {
        let visiblePages = pdf.visiblePageIndices(
            in: visibleCanvasRect,
            activeSinglePage: model.currentPDFPageIndex
        )
        guard !visiblePages.isEmpty else { return }

        let isDark = model.appSettings.isDarkMode
        let appearance = pdf.appearance
        let pageLabelBg = pagePaperCGColor(for: appearance)
        let penPresets = model.penPresets
        let sharpiePresets = model.sharpiePresets
        let fillPresets = model.fillPresets
        let shapePresets = model.shapePresets
        let textPresets = model.textPresets
        let eraserWidth = model.eraserSettings.size / max(scale, 0.01)

        model.spatialGrid.sync(with: model.strokes)

        for pageIdx in visiblePages {
            let pageRect = pdf.pageRect(at: pageIdx)
            guard !pageRect.isEmpty else { continue }

            // 1. Optional drop shadow + page paper backing
            ctx.saveGState()
            if model.appSettings.showPDFPageShadow {
                let shadowColor = isDark
                    ? CGColor(red: 0, green: 0, blue: 0, alpha: 0.55)
                    : CGColor(red: 0, green: 0, blue: 0, alpha: 0.16)
                ctx.setShadow(offset: CGSize(width: 0, height: 3), blur: 12, color: shadowColor)
            }
            ctx.setFillColor(pagePaperCGColor(for: appearance))
            ctx.fill(pageRect)
            ctx.restoreGState()

            // 2. Cached PDF page bitmap (never flashes blank; schedules lazy crisp tile if needed)
            if let cache = model.pdfCache {
                let tileHit = cache.bestCachedTile(for: pageIdx, targetScale: scale, appearance: appearance)
                if let tile = tileHit {
                    ctx.saveGState()
                    ctx.clip(to: pageRect)
                    ctx.translateBy(x: pageRect.minX, y: pageRect.maxY)
                    ctx.scaleBy(x: 1, y: -1)
                    ctx.interpolationQuality = .high
                    ctx.draw(tile.image, in: CGRect(origin: .zero, size: pageRect.size))
                    ctx.restoreGState()
                }
                if tileHit == nil || (tileHit?.isExact == false && !model.isPDFScrollingFast) {
                    cache.scheduleRenderIfNeeded(
                        pageIndex: pageIdx,
                        targetScale: scale,
                        displayScale: displayScale,
                        appearance: appearance,
                        hasFallback: tileHit != nil
                    ) { [weak model] in
                        model?.notifyPDFTileRendered()
                    }
                }
            }

            // Soft dimming veil for `.dim` appearance (non-destructive, zero re-render cost)
            if appearance == .dim {
                ctx.saveGState()
                ctx.setFillColor(CGColor(red: 0.14, green: 0.12, blue: 0.10, alpha: 0.13))
                ctx.fill(pageRect)
                ctx.restoreGState()
            }

            // Crisp hairline page border
            ctx.saveGState()
            let borderColor = isDark
                ? CGColor(gray: 1.0, alpha: 0.12)
                : CGColor(gray: 0.0, alpha: 0.12)
            ctx.setStrokeColor(borderColor)
            ctx.setLineWidth(1.0 / max(scale, 0.25))
            ctx.stroke(pageRect)
            ctx.restoreGState()

            // 3. Strictly clip all user annotations to this page's rect
            ctx.saveGState()
            ctx.clip(to: pageRect)

            // Phase 1: Text-snapped markups (highlight / underline / strikethrough), search matches & live text selection
            if !pdf.textMarkups.isEmpty {
                PDFTextEngine.drawTextMarkups(
                    pdf.textMarkups,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    appearance: appearance,
                    in: ctx
                )
            }
            if !model.pdfSearchMatches.isEmpty {
                PDFTextEngine.drawSearchHighlights(
                    model.pdfSearchMatches,
                    activeMatchId: model.activePDFSearchMatchId,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    in: ctx
                )
            }
            if let liveSel = model.activePDFTextSelection {
                PDFTextEngine.drawLiveTextSelection(liveSel, forPage: pageIdx, pageRect: pageRect, in: ctx)
            }

            // Placed images intersecting page
            for img in model.placedImages {
                let captionPad: CGFloat = (img.caption?.isEmpty == false) ? 28 : 0
                let imgBox = img.rotatedBoundingBox().insetBy(dx: -captionPad, dy: -captionPad)
                guard imgBox.intersects(pageRect) else { continue }
                let cached: PlatformImage? = {
                    if let hit = model.imageCache[img.id] { return hit }
                    if let decoded = PlatformImage(data: img.imageData) {
                        model.imageCache[img.id] = decoded
                        return decoded
                    }
                    return nil
                }()
                StrokeRenderer.drawPlacedImage(img, in: ctx, cachedImage: cached, isDarkMode: appearance == .smartInvert)
            }

            // Fills intersecting page
            for fill in model.fills {
                let box = fill.boundingBox()
                guard !box.isNull, box.intersects(pageRect) else { continue }
                StrokeRenderer.drawFill(fill, in: ctx, fillPresets: fillPresets)
            }

            // Shapes intersecting page
            for sh in model.shapes {
                guard sh.rotatedBoundingBox().intersects(pageRect) else { continue }
                StrokeRenderer.drawShape(sh, in: ctx, shapePresets: shapePresets, canvasBackgroundColor: pageLabelBg)
            }

            // Strokes intersecting page (Sharpie uses `.multiply` in `.original`/`.dim`, translucent normal in `.smartInvert`)
            let strokeIndices = model.spatialGrid.queryIndices(in: pageRect)
            for idx in strokeIndices {
                let stroke = model.strokes[idx]
                guard !stroke.isEraser, let entry = pathCache.entry(for: stroke) else { continue }
                StrokeRenderer.drawStroke(
                    stroke,
                    in: ctx,
                    penPresets: penPresets,
                    sharpiePresets: sharpiePresets,
                    isDarkMode: appearance == .smartInvert,
                    eraserWidthOverride: stroke.isEraser ? eraserWidth : nil,
                    cachedPath: entry.cgPath,
                    pdfPageAppearance: appearance
                )
            }

            // Text labels intersecting page
            for lbl in model.textLabels {
                if model.isEditingText && model.editingTextId == lbl.id { continue }
                guard !lbl.text.isEmpty, lbl.rotatedBoundingBox().intersects(pageRect) else { continue }
                StrokeRenderer.drawTextLabel(lbl, in: ctx, textPresets: textPresets, isDarkMode: appearance == .smartInvert)
            }

            // Phase 2: Loupes, Sticky Notes & Redaction overlays
            if !pdf.loupes.isEmpty {
                let pageImg = model.pdfCache?.bestCachedTile(for: pageIdx, targetScale: scale, appearance: appearance)?.image
                PDFMarkupCanvasRenderer.drawLoupes(
                    pdf.loupes,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    pageImage: pageImg,
                    in: ctx
                )
            }
            if !pdf.stickyNotes.isEmpty {
                PDFMarkupCanvasRenderer.drawStickyNotes(
                    pdf.stickyNotes,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    in: ctx
                )
            }
            if !pdf.redactions.isEmpty {
                PDFMarkupCanvasRenderer.drawRedactions(
                    pdf.redactions,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    isPreview: true,
                    in: ctx
                )
            }

            ctx.restoreGState()
        }

        if let cache = model.pdfCache, !model.isPDFScrollingFast {
            cache.prefetchAdjacentPages(
                around: visiblePages,
                targetScale: scale,
                displayScale: displayScale,
                appearance: appearance
            )
        }

        pathCache.prune(activeIds: Set(model.strokes.map(\.id)))
    }
}
