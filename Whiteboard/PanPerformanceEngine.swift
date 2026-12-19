import CoreGraphics
import Foundation
import QuartzCore

// MARK: - Focal-Point Viewport Zoom Math

enum ViewportZoomMath {
    static func zoomedViewport(
        offset: CGSize,
        scale: CGFloat,
        factor: CGFloat,
        anchorInView: CGPoint,
        minScale: CGFloat = 0.3,
        maxScale: CGFloat = 5.0
    ) -> (offset: CGSize, scale: CGFloat) {
        let oldScale = max(scale, 0.01)
        let newScale = min(max(oldScale * factor, minScale), maxScale)
        let canvasX = (anchorInView.x - offset.width) / oldScale
        let canvasY = (anchorInView.y - offset.height) / oldScale
        return (
            offset: CGSize(
                width: anchorInView.x - canvasX * newScale,
                height: anchorInView.y - canvasY * newScale
            ),
            scale: newScale
        )
    }
}

// MARK: - Pan Overscan Layout

struct PanOverscanLayout: Equatable, Sendable {
    let marginX: CGFloat
    let marginY: CGFloat
    let pixelWidth: Int
    let pixelHeight: Int
    let effectiveScale: CGFloat
    let reanchorThresholdX: CGFloat
    let reanchorThresholdY: CGFloat

    static func compute(
        viewSize: CGSize,
        displayScale: CGFloat,
        preferredMargin: CGFloat = 256,
        maxPixels: Int = 6144
    ) -> PanOverscanLayout? {
        guard viewSize.width > 0,
              viewSize.height > 0,
              viewSize.width.isFinite,
              viewSize.height.isFinite,
              displayScale > 0,
              displayScale.isFinite,
              maxPixels > 0 else {
            return nil
        }

        let safeDisplay = min(max(displayScale, 1.0), 3.0)
        var marginX = min(preferredMargin, max(64, (viewSize.width * 0.30).rounded(.up)))
        var marginY = min(preferredMargin, max(64, (viewSize.height * 0.30).rounded(.up)))

        let maxPixelCG = CGFloat(maxPixels)
        if (viewSize.width + 2 * marginX) * safeDisplay > maxPixelCG {
            marginX = max(32, floor((maxPixelCG / safeDisplay - viewSize.width) / 2))
        }
        if (viewSize.height + 2 * marginY) * safeDisplay > maxPixelCG {
            marginY = max(32, floor((maxPixelCG / safeDisplay - viewSize.height) / 2))
        }

        let totalW = viewSize.width + 2 * marginX
        let totalH = viewSize.height + 2 * marginY
        let maxDim = max(totalW, totalH)
        guard maxDim > 0, maxDim.isFinite else { return nil }

        let hardCap: CGFloat = 8192
        let effectiveScale = min(safeDisplay, hardCap / maxDim)
        let pixelWidth = Int((totalW * effectiveScale).rounded())
        let pixelHeight = Int((totalH * effectiveScale).rounded())

        guard pixelWidth > 0,
              pixelHeight > 0,
              pixelWidth <= 8192,
              pixelHeight <= 8192 else {
            return nil
        }

        return PanOverscanLayout(
            marginX: marginX,
            marginY: marginY,
            pixelWidth: pixelWidth,
            pixelHeight: pixelHeight,
            effectiveScale: effectiveScale,
            reanchorThresholdX: max(16, marginX - 16),
            reanchorThresholdY: max(16, marginY - 16)
        )
    }

    func needsReanchor(delta: CGSize) -> Bool {
        abs(delta.width) >= reanchorThresholdX || abs(delta.height) >= reanchorThresholdY
    }
}

// MARK: - Pan Velocity Tracker

struct PanVelocityTracker: Sendable {
    private var vx: CGFloat = 0
    private var vy: CGFloat = 0
    private var lastTimestamp: CFTimeInterval = 0
    private(set) var sampleCount: Int = 0

    mutating func reset() {
        vx = 0
        vy = 0
        lastTimestamp = 0
        sampleCount = 0
    }

    mutating func record(delta: CGSize, timestamp: CFTimeInterval) {
        if lastTimestamp == 0 {
            lastTimestamp = timestamp
            return
        }
        let dt = timestamp - lastTimestamp
        if dt > 0.08 {
            // Stale gap: reset velocity estimate and use this timestamp as new baseline
            vx = 0
            vy = 0
            sampleCount = 0
            lastTimestamp = timestamp
            return
        }
        guard dt >= 0.002 else { return }
        lastTimestamp = timestamp

        var instVx = delta.width / CGFloat(dt)
        var instVy = delta.height / CGFloat(dt)
        let instSpeed = hypot(instVx, instVy)
        let prevSpeed = hypot(vx, vy)

        // Reject / dampen sudden single-frame lift spikes (common when releasing 2-finger pan)
        if sampleCount >= 2 {
            let maxAllowed = max(prevSpeed * 2.5, 450)
            if instSpeed > maxAllowed && instSpeed > 0 {
                let clampedSpeed = max(prevSpeed * 1.35, 300)
                let ratio = clampedSpeed / instSpeed
                instVx *= ratio
                instVy *= ratio
            }
        }

        if sampleCount == 0 {
            vx = instVx
            vy = instVy
        } else {
            vx = vx * 0.45 + instVx * 0.55
            vy = vy * 0.45 + instVy * 0.55
        }
        sampleCount += 1
    }

    func velocity(at timestamp: CFTimeInterval) -> CGPoint {
        guard sampleCount > 0, lastTimestamp > 0 else { return .zero }
        if timestamp - lastTimestamp > 0.09 { return .zero }
        return CGPoint(x: vx, y: vy)
    }
}

// MARK: - Overscan Pan Snapshot Cache

final class OverscanPanSnapshotCache {
    struct Signature: Equatable, Sendable {
        let committedRevision: Int
        let pdfRenderRevision: Int
        let currentPDFPageIndex: Int
        let isDarkMode: Bool
        let isWarmPaper: Bool
        let isEditingText: Bool
        let editingTextId: UUID?
        let isPDFMode: Bool
        let pdfScrollMode: PDFScrollMode?
        let pdfAppearance: PDFPageAppearance?
        let liveTransformActive: Bool
        let scaleBits: UInt64
        let viewWidthBits: UInt64
        let viewHeightBits: UInt64
        let displayScaleBits: UInt64

        init(
            committedRevision: Int,
            pdfRenderRevision: Int,
            currentPDFPageIndex: Int,
            isDarkMode: Bool,
            isWarmPaper: Bool,
            isEditingText: Bool,
            editingTextId: UUID?,
            isPDFMode: Bool,
            pdfScrollMode: PDFScrollMode?,
            pdfAppearance: PDFPageAppearance?,
            liveTransformActive: Bool,
            scale: CGFloat,
            viewSize: CGSize,
            displayScale: CGFloat
        ) {
            self.committedRevision = committedRevision
            self.pdfRenderRevision = pdfRenderRevision
            self.currentPDFPageIndex = currentPDFPageIndex
            self.isDarkMode = isDarkMode
            self.isWarmPaper = isWarmPaper
            self.isEditingText = isEditingText
            self.editingTextId = editingTextId
            self.isPDFMode = isPDFMode
            self.pdfScrollMode = pdfScrollMode
            self.pdfAppearance = pdfAppearance
            self.liveTransformActive = liveTransformActive
            self.scaleBits = Double(scale).bitPattern
            self.viewWidthBits = Double(viewSize.width).bitPattern
            self.viewHeightBits = Double(viewSize.height).bitPattern
            self.displayScaleBits = Double(displayScale).bitPattern
        }
    }

    private var snapshotImage: CGImage?
    private var anchorOffset: CGSize = .zero
    private var layout: PanOverscanLayout?
    private var signature: Signature?

    func invalidate() {
        snapshotImage = nil
        anchorOffset = .zero
        layout = nil
        signature = nil
    }

    /// Resolves a cached overscanned snapshot for the given signature and offset, or renders a new one.
    /// The `render` closure receives `(offscreenContext, snapshotOffset, snapshotSize)` in top-left-origin points.
    func resolveSnapshot(
        signature: Signature,
        currentOffset: CGSize,
        viewSize: CGSize,
        displayScale: CGFloat,
        render: (CGContext, CGSize, CGSize) -> Void
    ) -> (image: CGImage, drawRect: CGRect, effectiveScale: CGFloat, didRerender: Bool)? {
        if let img = snapshotImage,
           let cachedLayout = layout,
           self.signature == signature {
            let delta = CGSize(
                width: currentOffset.width - anchorOffset.width,
                height: currentOffset.height - anchorOffset.height
            )
            if !cachedLayout.needsReanchor(delta: delta) {
                let totalW = viewSize.width + 2 * cachedLayout.marginX
                let totalH = viewSize.height + 2 * cachedLayout.marginY
                return (
                    image: img,
                    drawRect: CGRect(
                        x: delta.width - cachedLayout.marginX,
                        y: delta.height - cachedLayout.marginY,
                        width: totalW,
                        height: totalH
                    ),
                    effectiveScale: cachedLayout.effectiveScale,
                    didRerender: false
                )
            }
        }

        guard let newLayout = PanOverscanLayout.compute(
            viewSize: viewSize,
            displayScale: displayScale
        ) else {
            invalidate()
            return nil
        }

        let totalW = viewSize.width + 2 * newLayout.marginX
        let totalH = viewSize.height + 2 * newLayout.marginY

        guard let offCtx = CGContext(
            data: nil,
            width: newLayout.pixelWidth,
            height: newLayout.pixelHeight,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            invalidate()
            return nil
        }

        // Top-left origin in logical points so callers draw identically to SwiftUI Canvas / UIKit.
        offCtx.translateBy(x: 0, y: CGFloat(newLayout.pixelHeight))
        offCtx.scaleBy(x: newLayout.effectiveScale, y: -newLayout.effectiveScale)

        let snapshotOffset = CGSize(
            width: currentOffset.width + newLayout.marginX,
            height: currentOffset.height + newLayout.marginY
        )
        let snapshotSize = CGSize(width: totalW, height: totalH)
        render(offCtx, snapshotOffset, snapshotSize)

        guard let captured = offCtx.makeImage() else {
            invalidate()
            return nil
        }

        self.snapshotImage = captured
        self.anchorOffset = currentOffset
        self.layout = newLayout
        self.signature = signature

        return (
            image: captured,
            drawRect: CGRect(x: -newLayout.marginX, y: -newLayout.marginY, width: totalW, height: totalH),
            effectiveScale: newLayout.effectiveScale,
            didRerender: true
        )
    }
}

// MARK: - Repeating Background Grid Tile Cache

final class BackgroundGridTileCache {
    struct Key: Hashable, Sendable {
        let background: CanvasBackground
        let isDarkMode: Bool
        let isWarmPaper: Bool
        let spacingMilli: Int
        let displayScaleMilli: Int
    }

    struct Entry {
        let image: CGImage
        let tileWidth: CGFloat
        let tileHeight: CGFloat
        let renderScale: CGFloat
    }

    private var cachedKey: Key?
    private var cachedEntry: Entry?

    func invalidate() {
        cachedKey = nil
        cachedEntry = nil
    }

    func tile(
        background: CanvasBackground,
        isDarkMode: Bool,
        isWarmPaper: Bool,
        spacing: CGFloat,
        displayScale: CGFloat
    ) -> Entry? {
        guard background != .none,
              spacing >= 4, spacing.isFinite,
              displayScale > 0, displayScale.isFinite else {
            return nil
        }

        let safeDisplay = min(max(displayScale, 1.0), 3.0)
        let clampedSpacing = min(max(spacing, 4), 512)
        let key = Key(
            background: background,
            isDarkMode: isDarkMode,
            isWarmPaper: isWarmPaper,
            spacingMilli: Int((clampedSpacing * 1000).rounded()),
            displayScaleMilli: Int((safeDisplay * 1000).rounded())
        )

        if key == cachedKey, let entry = cachedEntry {
            return entry
        }

        // Quantize backing pixels cleanly while using exact renderScale so spacing never drifts.
        let targetPx = max(8, min(512, Int((clampedSpacing * safeDisplay).rounded())))
        let renderScale = (clampedSpacing * safeDisplay) / CGFloat(targetPx)

        guard let ctx = CGContext(
            data: nil,
            width: targetPx,
            height: targetPx,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        // Map drawing coordinates in logical tile-space [0, clampedSpacing].
        let scaleToPx = CGFloat(targetPx) / clampedSpacing
        ctx.scaleBy(x: scaleToPx, y: scaleToPx)

        let fgColor: CGColor
        let gridColor: CGColor
        if isDarkMode {
            fgColor = CGColor(srgbRed: 56 / 255, green: 56 / 255, blue: 58 / 255, alpha: 1.0)
            gridColor = CGColor(srgbRed: 74 / 255, green: 74 / 255, blue: 78 / 255, alpha: 1.0)
        } else if isWarmPaper {
            fgColor = CGColor(srgbRed: 196 / 255, green: 184 / 255, blue: 164 / 255, alpha: 0.45)
            gridColor = CGColor(srgbRed: 170 / 255, green: 156 / 255, blue: 132 / 255, alpha: 0.62)
        } else {
            fgColor = CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 0.2)
            gridColor = CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 0.32)
        }

        switch background {
        case .none:
            return nil
        case .dots:
            ctx.setFillColor(fgColor)
            let r: CGFloat = 1.5
            // Draw wrapped corner dots so the dot at (0,0) tiles seamlessly without clipping.
            for cx in [CGFloat(0), clampedSpacing] {
                for cy in [CGFloat(0), clampedSpacing] {
                    ctx.fillEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
                }
            }
        case .ruled:
            ctx.setStrokeColor(fgColor)
            ctx.setLineWidth(0.5)
            let y = 0.25
            ctx.move(to: CGPoint(x: 0, y: y))
            ctx.addLine(to: CGPoint(x: clampedSpacing, y: y))
            ctx.strokePath()
        case .grid:
            // Choose an integer number of dash periods per cell so dashes repeat seamlessly at intersections.
            let k = max(1, Int((clampedSpacing / 9.0).rounded()))
            let period = clampedSpacing / CGFloat(k)
            let dash = period / 3.0
            let gap = dash * 2.0
            ctx.setStrokeColor(gridColor)
            ctx.setLineWidth(0.65)
            ctx.setLineDash(phase: 0, lengths: [dash, gap])
            ctx.move(to: CGPoint(x: 0.325, y: 0))
            ctx.addLine(to: CGPoint(x: 0.325, y: clampedSpacing))
            ctx.move(to: CGPoint(x: 0, y: 0.325))
            ctx.addLine(to: CGPoint(x: clampedSpacing, y: 0.325))
            ctx.strokePath()
        }

        guard let image = ctx.makeImage() else {
            return nil
        }

        // Image is targetPx x targetPx; with SwiftUI Image(scale: safeDisplay), its logical size is targetPx / safeDisplay.
        // Multiplying by renderScale yields (targetPx / safeDisplay) * ((clampedSpacing * safeDisplay) / targetPx) == clampedSpacing.
        let exactEntry = Entry(
            image: image,
            tileWidth: clampedSpacing,
            tileHeight: clampedSpacing,
            renderScale: renderScale
        )
        cachedKey = key
        cachedEntry = exactEntry
        return exactEntry
    }
}
