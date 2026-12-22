import CoreGraphics
import Foundation
import XCTest
@testable import Whiteboard

@MainActor
final class PanPerformanceTests: XCTestCase {

    // MARK: - PanOverscanLayout

    func testOverscanLayoutComputesMarginsAndCapsPixels() {
        let iPad = PanOverscanLayout.compute(
            viewSize: CGSize(width: 1376, height: 1032),
            displayScale: 2.0
        )
        XCTAssertNotNil(iPad)
        if let iPad {
            XCTAssertEqual(iPad.marginX, 256, accuracy: 0.5)
            XCTAssertEqual(iPad.marginY, 256, accuracy: 0.5)
            XCTAssertEqual(iPad.effectiveScale, 2.0, accuracy: 0.001)
            XCTAssertEqual(iPad.pixelWidth, Int(((1376 + 512) * 2.0).rounded()))
            XCTAssertEqual(iPad.pixelHeight, Int(((1032 + 512) * 2.0).rounded()))
            XCTAssertFalse(iPad.needsReanchor(delta: CGSize(width: 100, height: -200)))
            XCTAssertTrue(iPad.needsReanchor(delta: CGSize(width: 240, height: 0)))
            XCTAssertTrue(iPad.needsReanchor(delta: CGSize(width: 0, height: -241)))
        }

        let fiveK = PanOverscanLayout.compute(
            viewSize: CGSize(width: 2560, height: 1440),
            displayScale: 2.0
        )
        XCTAssertNotNil(fiveK)
        if let fiveK {
            XCTAssertLessThanOrEqual(fiveK.pixelWidth, 8192)
            XCTAssertLessThanOrEqual(fiveK.pixelHeight, 8192)
            XCTAssertGreaterThanOrEqual(fiveK.marginX, 32)
            XCTAssertGreaterThanOrEqual(fiveK.marginY, 32)
        }

        let ultraWide = PanOverscanLayout.compute(
            viewSize: CGSize(width: 5000, height: 900),
            displayScale: 2.0
        )
        XCTAssertNotNil(ultraWide)
        if let ultraWide {
            XCTAssertLessThanOrEqual(ultraWide.pixelWidth, 8192)
            XCTAssertLessThanOrEqual(ultraWide.pixelHeight, 8192)
            XCTAssertGreaterThan(ultraWide.effectiveScale, 0)
        }

        XCTAssertNil(PanOverscanLayout.compute(viewSize: .zero, displayScale: 2.0))
        XCTAssertNil(PanOverscanLayout.compute(viewSize: CGSize(width: -100, height: 500), displayScale: 2.0))
        XCTAssertNil(PanOverscanLayout.compute(viewSize: CGSize(width: 800, height: 600), displayScale: 0))
    }

    // MARK: - PanVelocityTracker

    func testVelocityTrackerSteadyPanStaleResetAndLiftSpikeClamping() {
        var tracker = PanVelocityTracker()
        tracker.record(delta: .zero, timestamp: 1.000)
        // Steady pan: 10pt every 10ms = 1000 pt/s horizontally
        for i in 1...5 {
            tracker.record(delta: CGSize(width: 10, height: 0), timestamp: 1.000 + Double(i) * 0.010)
        }
        let steady = tracker.velocity(at: 1.060)
        XCTAssertEqual(steady.x, 1000, accuracy: 25)
        XCTAssertEqual(steady.y, 0, accuracy: 1)

        // Sudden 1-frame finger-lift spike (120pt in 10ms = 12,000 pt/s) must be damped, not passed through raw
        tracker.record(delta: CGSize(width: 120, height: 0), timestamp: 1.060)
        let afterSpike = tracker.velocity(at: 1.065)
        XCTAssertLessThan(afterSpike.x, 1500, "Release spike must not produce a lurch velocity")
        XCTAssertGreaterThan(afterSpike.x, 900)

        // Micro-dt (<2ms) ignored
        let beforeMicro = tracker.velocity(at: 1.066)
        tracker.record(delta: CGSize(width: 500, height: 500), timestamp: 1.061)
        let afterMicro = tracker.velocity(at: 1.066)
        XCTAssertEqual(afterMicro.x, beforeMicro.x, accuracy: 0.001)
        XCTAssertEqual(afterMicro.y, beforeMicro.y, accuracy: 0.001)

        // Stale timeout (>90ms) returns zero
        XCTAssertEqual(tracker.velocity(at: 1.200), .zero)

        // Stale gap (>80ms) resets velocity tracking baseline
        tracker.record(delta: CGSize(width: 100, height: 100), timestamp: 2.000)
        XCTAssertEqual(tracker.sampleCount, 0)
        tracker.record(delta: CGSize(width: 0, height: 10), timestamp: 2.020)
        XCTAssertEqual(tracker.velocity(at: 2.025).y, 500, accuracy: 5)
    }

    // MARK: - OverscanPanSnapshotCache

    func testOverscanSnapshotCacheHitsReanchorsInvalidatesAndMatchesYOrientation() {
        let cache = OverscanPanSnapshotCache()
        let viewSize = CGSize(width: 400, height: 300)
        let makeSig = { (rev: Int, scale: CGFloat, dark: Bool) in
            OverscanPanSnapshotCache.Signature(
                committedRevision: rev,
                pdfRenderRevision: 0,
                currentPDFPageIndex: 0,
                isDarkMode: dark,
                isWarmPaper: false,
                isEditingText: false,
                editingTextId: nil,
                isPDFMode: false,
                pdfScrollMode: nil,
                pdfAppearance: nil,
                liveTransformActive: false,
                scale: scale,
                viewSize: viewSize,
                displayScale: 1.0
            )
        }

        var renderCount = 0
        let baseSig = makeSig(1, 1.0, false)

        // 100 consecutive pan deltas within the overscan margin (margin = 120, threshold = 104)
        for i in 0..<100 {
            let offset = CGSize(width: CGFloat(i), height: 0)
            let result = cache.resolveSnapshot(
                signature: baseSig,
                currentOffset: offset,
                viewSize: viewSize,
                displayScale: 1.0
            ) { ctx, snapOffset, snapSize in
                renderCount += 1
                ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
                ctx.fill(CGRect(origin: .zero, size: snapSize))
                // Paint a red square strictly in the top-left corner of canvas space (0,0)-(40,40)
                ctx.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
                ctx.fill(CGRect(x: snapOffset.width, y: snapOffset.height, width: 40, height: 40))
            }
            XCTAssertNotNil(result)
            if i == 0 {
                XCTAssertEqual(result?.didRerender, true)
                XCTAssertEqual(result?.drawRect.origin.x ?? 999, -(((result?.drawRect.width ?? 0) - viewSize.width) / 2), accuracy: 0.5)
            } else {
                XCTAssertEqual(result?.didRerender, false)
            }
        }
        XCTAssertEqual(renderCount, 1, "100 frames inside overscan margin must render only once")

        // Verify Y-orientation: red square at top-left (canvas 0,0) must land near top of CGImage rows
        let first = cache.resolveSnapshot(
            signature: baseSig,
            currentOffset: .zero,
            viewSize: viewSize,
            displayScale: 1.0
        ) { _, _, _ in renderCount += 1 }
        XCTAssertNotNil(first)
        if let first,
           let provider = first.image.dataProvider,
           let data = provider.data,
           let ptr = CFDataGetBytePtr(data) {
            let bpr = first.image.bytesPerRow
            let bpp = first.image.bitsPerPixel / 8
            let marginX = Int(round(-first.drawRect.origin.x))
            let marginY = Int(round(-first.drawRect.origin.y))
            // Sample inside (marginX+10, marginY+10) from top -> should be red
            let topIdx = (marginY + 10) * bpr + (marginX + 10) * bpp
            XCTAssertGreaterThan(ptr[topIdx], 220, "Top-left canvas pixel must be red at top of CGImage")
            XCTAssertLessThan(ptr[topIdx + 1], 40)
            // Sample mirrored near bottom -> should remain white
            let botIdx = (first.image.height - marginY - 10) * bpr + (marginX + 10) * bpp
            XCTAssertGreaterThan(ptr[botIdx + 1], 220, "Bottom-left canvas pixel must remain white")
        }

        // Panning past reanchorThreshold must trigger exactly one re-render
        let reanchored = cache.resolveSnapshot(
            signature: baseSig,
            currentOffset: CGSize(width: 300, height: 0),
            viewSize: viewSize,
            displayScale: 1.0
        ) { _, _, _ in renderCount += 1 }
        XCTAssertEqual(reanchored?.didRerender, true)
        XCTAssertEqual(renderCount, 2)

        // Changing committedRevision, scale, or dark mode invalidates immediately
        _ = cache.resolveSnapshot(signature: makeSig(2, 1.0, false), currentOffset: CGSize(width: 300, height: 0), viewSize: viewSize, displayScale: 1.0) { _, _, _ in renderCount += 1 }
        XCTAssertEqual(renderCount, 3)
        _ = cache.resolveSnapshot(signature: makeSig(2, 1.5, false), currentOffset: CGSize(width: 300, height: 0), viewSize: viewSize, displayScale: 1.0) { _, _, _ in renderCount += 1 }
        XCTAssertEqual(renderCount, 4)
        _ = cache.resolveSnapshot(signature: makeSig(2, 1.5, true), currentOffset: CGSize(width: 300, height: 0), viewSize: viewSize, displayScale: 1.0) { _, _, _ in renderCount += 1 }
        XCTAssertEqual(renderCount, 5)

        // Manual invalidate clears cached snapshot so next call re-renders
        cache.invalidate()
        let afterInvalidate = cache.resolveSnapshot(
            signature: makeSig(2, 1.5, true),
            currentOffset: CGSize(width: 300, height: 0),
            viewSize: viewSize,
            displayScale: 1.0
        ) { _, _, _ in renderCount += 1 }
        XCTAssertEqual(afterInvalidate?.didRerender, true)
        XCTAssertEqual(renderCount, 6)
    }

    // MARK: - BackgroundGridTileCache

    func testBackgroundGridTileCacheGeneratesAndCachesAllStyles() {
        let cache = BackgroundGridTileCache()

        XCTAssertNil(cache.tile(background: .none, isDarkMode: false, isWarmPaper: false, spacing: 30, displayScale: 2.0))

        for style in [CanvasBackground.dots, .ruled, .grid] {
            let t1 = cache.tile(background: style, isDarkMode: false, isWarmPaper: false, spacing: 30, displayScale: 2.0)
            XCTAssertNotNil(t1)
            let t2 = cache.tile(background: style, isDarkMode: false, isWarmPaper: false, spacing: 30, displayScale: 2.0)
            XCTAssertNotNil(t2)
            XCTAssertTrue(t1?.image === t2?.image, "Repeated call with same parameters must hit tile cache")
            XCTAssertEqual(t1?.tileWidth ?? 0, 30, accuracy: 0.001)
            XCTAssertEqual(t1?.tileHeight ?? 0, 30, accuracy: 0.001)
        }

        // Changing dark mode or spacing produces a new tile
        let light = cache.tile(background: .grid, isDarkMode: false, isWarmPaper: false, spacing: 30, displayScale: 2.0)
        let dark = cache.tile(background: .grid, isDarkMode: true, isWarmPaper: false, spacing: 30, displayScale: 2.0)
        XCTAssertFalse(light?.image === dark?.image)
        let zoomed = cache.tile(background: .grid, isDarkMode: true, isWarmPaper: false, spacing: 45, displayScale: 2.0)
        XCTAssertFalse(dark?.image === zoomed?.image)
        XCTAssertEqual(zoomed?.tileWidth ?? 0, 45, accuracy: 0.001)
    }

    // MARK: - Focal-Point Zoom Math

    func testFocalPointZoomKeepsPinchRegionPinnedInView() {
        let initialOffset = CGSize(width: -850, height: -620)
        let initialScale: CGFloat = 1.0
        let anchor = CGPoint(x: 520, y: 390)

        let canvasPtBefore = CGPoint(
            x: (anchor.x - initialOffset.width) / initialScale,
            y: (anchor.y - initialOffset.height) / initialScale
        )

        // Zoom in 1.0 -> 2.5 around anchor
        let zoomedIn = ViewportZoomMath.zoomedViewport(
            offset: initialOffset,
            scale: initialScale,
            factor: 2.5,
            anchorInView: anchor
        )
        XCTAssertEqual(zoomedIn.scale, 2.5, accuracy: 0.0001)
        let canvasPtAfterIn = CGPoint(
            x: (anchor.x - zoomedIn.offset.width) / zoomedIn.scale,
            y: (anchor.y - zoomedIn.offset.height) / zoomedIn.scale
        )
        XCTAssertEqual(canvasPtAfterIn.x, canvasPtBefore.x, accuracy: 0.0001)
        XCTAssertEqual(canvasPtAfterIn.y, canvasPtBefore.y, accuracy: 0.0001)

        // Zoom out 2.5 -> 0.5 around anchor
        let zoomedOut = ViewportZoomMath.zoomedViewport(
            offset: zoomedIn.offset,
            scale: zoomedIn.scale,
            factor: 0.2,
            anchorInView: anchor
        )
        XCTAssertEqual(zoomedOut.scale, 0.5, accuracy: 0.0001)
        let canvasPtAfterOut = CGPoint(
            x: (anchor.x - zoomedOut.offset.width) / zoomedOut.scale,
            y: (anchor.y - zoomedOut.offset.height) / zoomedOut.scale
        )
        XCTAssertEqual(canvasPtAfterOut.x, canvasPtBefore.x, accuracy: 0.0001)
        XCTAssertEqual(canvasPtAfterOut.y, canvasPtBefore.y, accuracy: 0.0001)

        // Clamping beyond minScale (0.3) and maxScale (5.0) must not drift once at bound
        let atMax = ViewportZoomMath.zoomedViewport(
            offset: initialOffset,
            scale: 5.0,
            factor: 2.0,
            anchorInView: anchor
        )
        XCTAssertEqual(atMax.scale, 5.0, accuracy: 0.0001)
        XCTAssertEqual(atMax.offset.width, initialOffset.width, accuracy: 0.0001)
        XCTAssertEqual(atMax.offset.height, initialOffset.height, accuracy: 0.0001)

        let atMin = ViewportZoomMath.zoomedViewport(
            offset: initialOffset,
            scale: 0.3,
            factor: 0.5,
            anchorInView: anchor
        )
        XCTAssertEqual(atMin.scale, 0.3, accuracy: 0.0001)
        XCTAssertEqual(atMin.offset.width, initialOffset.width, accuracy: 0.0001)
        XCTAssertEqual(atMin.offset.height, initialOffset.height, accuracy: 0.0001)
    }

    func testViewportLayerTransformMatchesPanAndFocalZoom() {
        let viewSize = CGSize(width: 1000, height: 800)
        let center = CGPoint(x: 500, y: 400)
        let anchorOffset = CGSize(width: -120, height: 80)
        let anchorScale: CGFloat = 1.0

        func applyCenteredTransform(_ t: CATransform3D, to pt: CGPoint) -> CGPoint {
            let rx = pt.x - center.x
            let ry = pt.y - center.y
            return CGPoint(
                x: center.x + t.m11 * rx + t.m21 * ry + t.m41,
                y: center.y + t.m12 * rx + t.m22 * ry + t.m42
            )
        }

        // Pure pan
        let pannedOffset = CGSize(width: anchorOffset.width + 45, height: anchorOffset.height - 30)
        let panTF = ViewportZoomMath.layerTransform(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: pannedOffset,
            currentScale: anchorScale,
            viewSize: viewSize
        )
        XCTAssertEqual(panTF.m11, 1.0, accuracy: 0.0001)
        XCTAssertEqual(panTF.m22, 1.0, accuracy: 0.0001)
        XCTAssertEqual(panTF.m41, 45, accuracy: 0.0001)
        XCTAssertEqual(panTF.m42, -30, accuracy: 0.0001)

        // Focal-point zoom around arbitrary view point
        let focal = CGPoint(x: 260, y: 610)
        let zoomed = ViewportZoomMath.zoomedViewport(
            offset: anchorOffset,
            scale: anchorScale,
            factor: 1.5,
            anchorInView: focal
        )
        let zoomTF = ViewportZoomMath.layerTransform(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: zoomed.offset,
            currentScale: zoomed.scale,
            viewSize: viewSize
        )
        let mappedFocal = applyCenteredTransform(zoomTF, to: focal)
        XCTAssertEqual(mappedFocal.x, focal.x, accuracy: 0.001)
        XCTAssertEqual(mappedFocal.y, focal.y, accuracy: 0.001)

        // Verify an arbitrary canvas point lands at its exact current view position
        let canvasPt = CGPoint(x: 400, y: 200)
        let ptAtAnchor = CGPoint(
            x: canvasPt.x * anchorScale + anchorOffset.width,
            y: canvasPt.y * anchorScale + anchorOffset.height
        )
        let expectedNow = CGPoint(
            x: canvasPt.x * zoomed.scale + zoomed.offset.width,
            y: canvasPt.y * zoomed.scale + zoomed.offset.height
        )
        let actualNow = applyCenteredTransform(zoomTF, to: ptAtAnchor)
        XCTAssertEqual(actualNow.x, expectedNow.x, accuracy: 0.001)
        XCTAssertEqual(actualNow.y, expectedNow.y, accuracy: 0.001)
    }

    func testNeedsSnapshotReanchorBoundsAndZoomRatio() {
        let viewSize = CGSize(width: 1000, height: 800)
        guard let layout = PanOverscanLayout.compute(viewSize: viewSize, displayScale: 2.0) else {
            return XCTFail("Expected valid overscan layout")
        }
        let anchorOffset = CGSize(width: 0, height: 0)
        let anchorScale: CGFloat = 1.0

        // Small pan & mild zoom stay cached
        XCTAssertFalse(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: CGSize(width: 60, height: -40),
            currentScale: 1.2,
            viewSize: viewSize,
            layout: layout
        ))

        // Zooming past 1.25x or below 0.65x re-anchors to keep text and ink sharp
        XCTAssertTrue(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: anchorOffset,
            currentScale: 1.3,
            viewSize: viewSize,
            layout: layout
        ))
        XCTAssertTrue(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: anchorOffset,
            currentScale: 0.6,
            viewSize: viewSize,
            layout: layout
        ))

        // Zooming out enough that viewport corners approach overscan edge re-anchors even inside [0.65, 1.25]
        XCTAssertTrue(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: .zero,
            currentScale: 0.72,
            viewSize: viewSize,
            layout: layout
        ))
        // Whereas zooming out around the viewport center stays safely inside the overscan margin
        XCTAssertFalse(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: CGSize(width: 140, height: 112),
            currentScale: 0.72,
            viewSize: viewSize,
            layout: layout
        ))

        // Panning past marginX - 12 re-anchors
        XCTAssertTrue(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: CGSize(width: layout.marginX - 10, height: 0),
            currentScale: 1.0,
            viewSize: viewSize,
            layout: layout
        ))
        XCTAssertFalse(ViewportZoomMath.needsSnapshotReanchor(
            anchorOffset: anchorOffset,
            anchorScale: anchorScale,
            currentOffset: CGSize(width: layout.marginX - 24, height: 0),
            currentScale: 1.0,
            viewSize: viewSize,
            layout: layout
        ))
    }

    func testPixelSnappingAndSRGBSnapshotMatching() {
        XCTAssertEqual(ViewportZoomMath.snapToPixels(10.3, displayScale: 2.0), 10.5, accuracy: 0.0001)
        XCTAssertEqual(ViewportZoomMath.snapToPixels(10.2, displayScale: 2.0), 10.0, accuracy: 0.0001)
        let snapped = ViewportZoomMath.snapOffsetToPixels(CGSize(width: -12.37, height: 4.81), displayScale: 3.0)
        XCTAssertEqual(snapped.width, -37.0 / 3.0, accuracy: 0.0001)
        XCTAssertEqual(snapped.height, 14.0 / 3.0, accuracy: 0.0001)

        let cache = OverscanPanSnapshotCache()
        let viewSize = CGSize(width: 300, height: 200)
        let sig = OverscanPanSnapshotCache.Signature(
            committedRevision: 1,
            pdfRenderRevision: 0,
            currentPDFPageIndex: 0,
            isDarkMode: false,
            isWarmPaper: false,
            isEditingText: false,
            editingTextId: nil,
            isPDFMode: false,
            pdfScrollMode: nil,
            pdfAppearance: nil,
            liveTransformActive: false,
            scale: 1.0,
            viewSize: viewSize,
            displayScale: 2.0
        )

        let initial = cache.resolveSnapshot(
            signature: sig,
            currentOffset: .zero,
            viewSize: viewSize,
            displayScale: 2.0
        ) { ctx, _, snapSize in
            ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(origin: .zero, size: snapSize))
        }
        XCTAssertNotNil(initial)
        XCTAssertEqual(initial?.image.colorSpace?.name, CGColorSpace.sRGB)

        // Fractional offset must snap drawRect origin to exact physical pixels (multiples of 0.5 at 2x)
        let panned = cache.resolveSnapshot(
            signature: sig,
            currentOffset: CGSize(width: 12.3, height: -7.7),
            viewSize: viewSize,
            displayScale: 2.0
        ) { _, _, _ in }
        XCTAssertNotNil(panned)
        if let panned {
            let scale = panned.effectiveScale
            XCTAssertEqual((panned.drawRect.origin.x * scale).rounded(), panned.drawRect.origin.x * scale, accuracy: 0.0001)
            XCTAssertEqual((panned.drawRect.origin.y * scale).rounded(), panned.drawRect.origin.y * scale, accuracy: 0.0001)
        }
    }

    func testAdaptiveSnapshotThresholdAndPixelSnappedPanTransform() {
        // Light/medium non-PDF boards pan with crisp live vectors
        XCTAssertFalse(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 120,
            shapeCount: 10,
            fillCount: 5,
            imageCount: 1,
            textCount: 8,
            isPDFMode: false
        ))
        // Dense strokes, heavy fills, 6+ images, or PDF mode fall back to overscanned snapshot
        XCTAssertTrue(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 260,
            shapeCount: 0,
            fillCount: 0,
            imageCount: 0,
            textCount: 0,
            isPDFMode: false
        ))
        XCTAssertTrue(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 50,
            shapeCount: 0,
            fillCount: 70,
            imageCount: 0,
            textCount: 0,
            isPDFMode: false
        ))
        XCTAssertTrue(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 10,
            shapeCount: 0,
            fillCount: 0,
            imageCount: 6,
            textCount: 0,
            isPDFMode: false
        ))
        XCTAssertTrue(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 0,
            shapeCount: 0,
            fillCount: 0,
            imageCount: 0,
            textCount: 0,
            isPDFMode: true
        ))

        // 1:1 pan transform snaps tx/ty to exact physical pixels when displayScale > 0
        let tf = ViewportZoomMath.layerTransform(
            anchorOffset: .zero,
            anchorScale: 1.0,
            currentOffset: CGSize(width: 12.3, height: -7.7),
            currentScale: 1.0,
            viewSize: CGSize(width: 1000, height: 800),
            anchorCenter: CGPoint(x: 499.75, y: 400.25),
            displayScale: 2.0
        )
        XCTAssertEqual(tf.m41, 12.5, accuracy: 0.0001)
        XCTAssertEqual(tf.m42, -7.5, accuracy: 0.0001)
    }

    // MARK: - Issue #2 Regressions: Zoom Snapshot Reuse & Uniform Background Lines

    func testViewportSnapshotReusesCacheAcrossZoomAndPan() {
        let cache = OverscanPanSnapshotCache()
        let viewSize = CGSize(width: 800, height: 600)
        var renderCount = 0

        let sig = OverscanPanSnapshotCache.Signature(
            committedRevision: 1,
            pdfRenderRevision: 0,
            currentPDFPageIndex: 0,
            isDarkMode: false,
            isWarmPaper: false,
            isEditingText: false,
            editingTextId: nil,
            isPDFMode: false,
            pdfScrollMode: nil,
            pdfAppearance: nil,
            liveTransformActive: false,
            scale: 1.0,
            viewSize: viewSize,
            displayScale: 2.0
        )

        let renderBlock: (CGContext, CGSize, CGSize, CGFloat) -> Void = { ctx, _, snapSize, _ in
            renderCount += 1
            ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
            ctx.fill(CGRect(origin: .zero, size: snapSize))
        }

        // Initial anchor at 0.31x (large zoomed-out board)
        let anchor = cache.resolveViewportSnapshot(
            signature: sig,
            currentOffset: .zero,
            currentScale: 0.31,
            viewSize: viewSize,
            displayScale: 2.0,
            render: renderBlock
        )
        XCTAssertNotNil(anchor)
        XCTAssertEqual(anchor?.didRerender, true)
        XCTAssertEqual(renderCount, 1)
        XCTAssertTrue(cache.hasCachedSnapshot)

        // Zoom and pan smoothly within [0.65, 1.25] and overscan bounds -> zero re-renders
        for step in 1...10 {
            let scale = 0.31 * (1.0 + CGFloat(step) * 0.015)
            let offset = CGSize(width: CGFloat(step) * 2, height: CGFloat(step) * -1.5)
            let hit = cache.resolveViewportSnapshot(
                signature: sig,
                currentOffset: offset,
                currentScale: scale,
                viewSize: viewSize,
                displayScale: 2.0,
                render: renderBlock
            )
            XCTAssertNotNil(hit)
            XCTAssertEqual(hit?.didRerender, false, "Zoom/pan step \(step) must reuse cached snapshot")
            if let hit {
                let drawRect = ViewportZoomMath.snapshotDrawRect(
                    anchorOffset: hit.anchorOffset,
                    anchorScale: hit.anchorScale,
                    currentOffset: offset,
                    currentScale: scale,
                    layout: hit.layout,
                    displayScale: 2.0
                )
                let ratio = scale / hit.anchorScale
                let expectedW = (CGFloat(hit.layout.pixelWidth) / hit.layout.effectiveScale) * ratio
                XCTAssertEqual(drawRect.width, expectedW, accuracy: 0.01)
                XCTAssertTrue(drawRect.width.isFinite && drawRect.height.isFinite)
            }
        }
        XCTAssertEqual(renderCount, 1)

        // Exceeding 1.25x ratio triggers exactly one re-anchor
        let zoomedOutPastCap = cache.resolveViewportSnapshot(
            signature: sig,
            currentOffset: .zero,
            currentScale: 0.31 * 1.40,
            viewSize: viewSize,
            displayScale: 2.0,
            render: renderBlock
        )
        XCTAssertEqual(zoomedOutPastCap?.didRerender, true)
        XCTAssertEqual(renderCount, 2)

        // Exceeding 0.65x minimum ratio triggers one re-anchor
        let zoomedBelowMin = cache.resolveViewportSnapshot(
            signature: sig,
            currentOffset: .zero,
            currentScale: (0.31 * 1.40) * 0.50,
            viewSize: viewSize,
            displayScale: 2.0,
            render: renderBlock
        )
        XCTAssertEqual(zoomedBelowMin?.didRerender, true)
        XCTAssertEqual(renderCount, 3)

        // Panning far outside overscan margin re-anchors
        let pannedFar = cache.resolveViewportSnapshot(
            signature: sig,
            currentOffset: CGSize(width: 900, height: 0),
            currentScale: (0.31 * 1.40) * 0.50,
            viewSize: viewSize,
            displayScale: 2.0,
            render: renderBlock
        )
        XCTAssertEqual(pannedFar?.didRerender, true)
        XCTAssertEqual(renderCount, 4)
    }

    func testShouldUseSnapshotHonorsHighVisiblePointCount() {
        XCTAssertFalse(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 40,
            shapeCount: 0,
            fillCount: 0,
            imageCount: 0,
            textCount: 0,
            isPDFMode: false,
            visiblePointCount: 800
        ))
        XCTAssertTrue(PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: 40,
            shapeCount: 0,
            fillCount: 0,
            imageCount: 0,
            textCount: 0,
            isPDFMode: false,
            visiblePointCount: 3200
        ))
    }

    func testBackgroundLineGeometryAndRuledPixelUniformity() {
        let fractionalZooms: [CGFloat] = [0.31, 0.67, 1.13, 1.59]
        for dpr in [CGFloat(1.0), CGFloat(2.0)] {
            let thickness = BackgroundLineGeometry.lineThickness(displayScale: dpr)
            XCTAssertEqual(thickness * dpr, 1.0, accuracy: 0.0001)

            for zoom in fractionalZooms {
                let spacing = 40.0 * zoom
                let origins = BackgroundLineGeometry.snappedLineOrigins(
                    offset: 17.3,
                    span: 400,
                    spacing: spacing,
                    displayScale: dpr
                )
                XCTAssertGreaterThan(origins.count, 5)
                var prevPx = -1
                for y in origins {
                    let px = y * dpr
                    XCTAssertEqual(px.rounded(), px, accuracy: 0.0001, "Line origin must land on exact integer pixel")
                    XCTAssertGreaterThan(Int(px.rounded()), prevPx, "Line origins must be strictly increasing without duplicates")
                    prevPx = Int(px.rounded())
                }

                // Verify actual rendered bitmap has identical 1-pixel band height & identical peak color (zero moiré)
                let widthPx = 64
                let heightPx = Int((400 * dpr).rounded())
                guard let ctx = CGContext(
                    data: nil,
                    width: widthPx,
                    height: heightPx,
                    bitsPerComponent: 8,
                    bytesPerRow: 0,
                    space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                ) else {
                    XCTFail("Failed to allocate RGBA CGContext")
                    continue
                }
                ctx.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
                ctx.fill(CGRect(x: 0, y: 0, width: widthPx, height: heightPx))
                ctx.scaleBy(x: dpr, y: dpr)
                ctx.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 1))
                for y in origins {
                    ctx.fill(CGRect(x: 0, y: y, width: 64 / dpr, height: thickness))
                }
                guard let img = ctx.makeImage(),
                      let data = img.dataProvider?.data,
                      let ptr = CFDataGetBytePtr(data) else {
                    XCTFail("Failed to read bitmap pixels")
                    continue
                }
                let bpr = img.bytesPerRow
                let bpp = img.bitsPerPixel / 8
                var bandHeights: [Int] = []
                var bandMinR: [UInt8] = []
                var row = 0
                while row < heightPx {
                    let r = ptr[row * bpr + 16 * bpp]
                    if r < 250 {
                        var h = 0
                        var minR = r
                        while row < heightPx {
                            let curR = ptr[row * bpr + 16 * bpp]
                            if curR >= 250 { break }
                            minR = min(minR, curR)
                            h += 1
                            row += 1
                        }
                        bandHeights.append(h)
                        bandMinR.append(minR)
                    } else {
                        row += 1
                    }
                }
                XCTAssertEqual(bandHeights.count, origins.count)
                for h in bandHeights {
                    XCTAssertEqual(h, 1, "Every ruled line must be exactly 1 physical pixel tall at dpr=\(dpr), zoom=\(zoom)")
                }
                if let firstR = bandMinR.first {
                    for rVal in bandMinR {
                        XCTAssertEqual(rVal, firstR, "Every ruled line must have identical opacity/darkness at dpr=\(dpr), zoom=\(zoom)")
                    }
                }
            }
        }
    }
}
