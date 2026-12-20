import CoreGraphics
import Foundation
import ImageIO
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Severity tiers for internal memory-pressure & background cache trimming.
nonisolated enum MemoryPressureLevel: Sendable, Equatable {
    case background
    case warning
    case critical
}

/// Scales cache byte budgets to device RAM and active open window count so
/// multi-window sessions and lower-RAM iPads stay well under OS jetsam ceilings.
nonisolated enum MemoryBudget {
    private static var physicalMemoryBytes: Int {
        let raw = ProcessInfo.processInfo.physicalMemory
        return raw > 0 ? Int(min(raw, UInt64(Int.max))) : (4 * 1024 * 1024 * 1024)
    }

    static func imageCacheLimitBytes(windowCount: Int = 1) -> Int {
        let windows = max(1, windowCount)
        let frac = physicalMemoryBytes / 64
        #if os(iOS)
        let total = min(64 * 1024 * 1024, max(24 * 1024 * 1024, frac))
        #else
        let total = min(160 * 1024 * 1024, max(48 * 1024 * 1024, frac))
        #endif
        return max(12 * 1024 * 1024, total / windows)
    }

    static func thumbnailCacheLimitBytes(windowCount: Int = 1) -> Int {
        let windows = max(1, windowCount)
        #if os(iOS)
        let total = physicalMemoryBytes >= 8 * 1024 * 1024 * 1024 ? 24 * 1024 * 1024 : 16 * 1024 * 1024
        #else
        let total = physicalMemoryBytes >= 16 * 1024 * 1024 * 1024 ? 48 * 1024 * 1024 : 32 * 1024 * 1024
        #endif
        return max(8 * 1024 * 1024, total / windows)
    }

    static func sceneThumbnailCacheLimitBytes(windowCount: Int = 1) -> Int {
        let windows = max(1, windowCount)
        #if os(iOS)
        let total = physicalMemoryBytes >= 8 * 1024 * 1024 * 1024 ? 16 * 1024 * 1024 : 12 * 1024 * 1024
        #else
        let total = physicalMemoryBytes >= 16 * 1024 * 1024 * 1024 ? 32 * 1024 * 1024 : 24 * 1024 * 1024
        #endif
        return max(6 * 1024 * 1024, total / windows)
    }

    static func pdfTileCacheLimitBytes(windowCount: Int = 1) -> Int {
        let windows = max(1, windowCount)
        let frac = physicalMemoryBytes / 64
        #if os(iOS)
        let total = min(64 * 1024 * 1024, max(24 * 1024 * 1024, frac))
        #else
        let total = min(112 * 1024 * 1024, max(48 * 1024 * 1024, frac))
        #endif
        return max(16 * 1024 * 1024, total / windows)
    }

    static func pdfThumbCacheLimitBytes(windowCount: Int = 1) -> Int {
        let windows = max(1, windowCount)
        #if os(iOS)
        let total = 16 * 1024 * 1024
        #else
        let total = 24 * 1024 * 1024
        #endif
        return max(6 * 1024 * 1024, total / windows)
    }
}

/// Decodes `PlacedImage` bytes at bounded display resolution via `ImageIO` without
/// mutating `PlacedImage.imageData`, keeping lossless saves and high-res exports intact.
nonisolated enum ImageDecodeHelper {
    static func decodeDownsampled(data: Data, maxPixelDimension: CGFloat) -> PlatformImage? {
        guard !data.isEmpty else { return nil }
        let cappedMaxPx = max(64, Int(maxPixelDimension.rounded(.up)))
        let sourceOpts: [CFString: Any] = [
            kCGImageSourceShouldCache: false,
        ]
        if let src = CGImageSourceCreateWithData(data as CFData, sourceOpts as CFDictionary) {
            // Only invoke thumbnail downsampling when the source image actually exceeds cappedMaxPx,
            // otherwise decode directly with transform preserved.
            if let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
               let rawW = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
               let rawH = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
               max(rawW, rawH) <= Double(cappedMaxPx) {
                if let direct = PlatformImage(data: data) {
                    return direct
                }
            }
            let thumbOpts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: cappedMaxPx,
            ]
            if let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
                #if os(iOS)
                return UIImage(cgImage: cgImg)
                #else
                let rep = NSBitmapImageRep(cgImage: cgImg)
                let img = NSImage(size: NSSize(width: cgImg.width, height: cgImg.height))
                img.addRepresentation(rep)
                return img
                #endif
            }
        }
        return PlatformImage(data: data)
    }

    static func decodeForCanvas(_ placed: PlacedImage) -> PlatformImage? {
        #if os(iOS)
        let platformCap: CGFloat = 2048
        #else
        let platformCap: CGFloat = 3072
        #endif
        let maxDisplaySide = max(CGFloat(placed.size.x), CGFloat(placed.size.y))
        let targetPx = min(platformCap, max(512, ceil(maxDisplaySide * 2.5)))
        return decodeDownsampled(data: placed.imageData, maxPixelDimension: targetPx)
    }
}

/// Centralizes OS low-memory signals (`didReceiveMemoryWarningNotification` on iOS,
/// `DispatchSource.makeMemoryPressureSource` on macOS) and notifies live `DrawingModel`s.
@MainActor
final class MemoryPressureCoordinator {
    static let shared = MemoryPressureCoordinator()

    private struct WeakModel {
        let id: ObjectIdentifier
        weak var model: DrawingModel?
    }

    private var models: [WeakModel] = []
    private var lastWarningTime: Date = .distantPast
    #if os(iOS)
    private var memoryWarningObserver: NSObjectProtocol?
    #else
    private var pressureSource: DispatchSourceMemoryPressure?
    #endif

    private init() {
        #if os(iOS)
        memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let now = Date()
                let level: MemoryPressureLevel = now.timeIntervalSince(self.lastWarningTime) < 10.0
                    ? .critical
                    : .warning
                self.lastWarningTime = now
                self.dispatch(level)
            }
        }
        #else
        let src = DispatchSource.makeMemoryPressureSource(
            eventMask: [.warning, .critical],
            queue: .main
        )
        src.setEventHandler { [weak self, weak src] in
            guard let self, let src else { return }
            let level: MemoryPressureLevel = src.data.contains(.critical) ? .critical : .warning
            self.dispatch(level)
        }
        src.resume()
        pressureSource = src
        #endif
    }

    func register(_ model: DrawingModel) {
        pruneDead()
        let id = ObjectIdentifier(model)
        if !models.contains(where: { $0.id == id }) {
            models.append(WeakModel(id: id, model: model))
        }
    }

    func unregister(_ model: DrawingModel) {
        let id = ObjectIdentifier(model)
        models.removeAll { $0.id == id || $0.model == nil }
    }

    func dispatch(_ level: MemoryPressureLevel) {
        pruneDead()
        for entry in models {
            entry.model?.handleMemoryPressure(level: level)
        }
        if level == .warning || level == .critical {
            PDFCanvasCache.clearMetadataDocumentCache()
            PDFTextEngine.clearCache()
            StrokeRenderer.clearFeatheredImageCache()
            MarkdownDocumentEngine.clearCaches()
            MarkdownTextEngine.clearCaches()
            NotificationCenter.default.post(name: DrawingModel.trimCanvasCachesNotification, object: nil)
        }
    }

    private func pruneDead() {
        models.removeAll { $0.model == nil }
    }
}
