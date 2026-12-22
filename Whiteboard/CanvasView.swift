import QuartzCore
import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Caches smoothed `CGPath` and bounding box per stroke so redraws avoid
/// recomputing Catmull-Rom splines or copying path geometry.
final class StrokePathCache {
    struct Entry {
        let pointCount: Int
        let isCatmullRom: Bool
        let firstPoint: CGPoint
        let midPoint: CGPoint
        let lastPoint: CGPoint
        let cgPath: CGPath
        let bounds: CGRect
    }

    private var entries: [UUID: Entry] = [:]
    private var lastObservedStrokeCount: Int = 0

    var cachedEntryCount: Int { entries.count }

    func entry(for stroke: Stroke) -> Entry? {
        let count = stroke.points.count
        guard count >= 1 else { return nil }
        let first = stroke.points[0]
        let mid = stroke.points[count / 2]
        let last = stroke.points[count - 1]

        if let cached = entries[stroke.id],
           cached.pointCount == count,
           cached.isCatmullRom == stroke.isCatmullRom {
            if cached.firstPoint == first && cached.lastPoint == last && cached.midPoint == mid {
                return cached
            }
            // Pure rigid translation fast-path: shift cached CGPath & bounds without re-smoothing Catmull-Rom.
            let dx = first.x - cached.firstPoint.x
            let dy = first.y - cached.firstPoint.y
            if abs((last.x - cached.lastPoint.x) - dx) < 1e-4,
               abs((last.y - cached.lastPoint.y) - dy) < 1e-4,
               abs((mid.x - cached.midPoint.x) - dx) < 1e-4,
               abs((mid.y - cached.midPoint.y) - dy) < 1e-4 {
                var tf = CGAffineTransform(translationX: dx, y: dy)
                if let shiftedPath = cached.cgPath.copy(using: &tf) {
                    let shiftedEntry = Entry(
                        pointCount: count,
                        isCatmullRom: stroke.isCatmullRom,
                        firstPoint: first,
                        midPoint: mid,
                        lastPoint: last,
                        cgPath: shiftedPath,
                        bounds: cached.bounds.offsetBy(dx: dx, dy: dy)
                    )
                    entries[stroke.id] = shiftedEntry
                    return shiftedEntry
                }
            }
        }
        guard let cgPath = GeometryEngine.makeCGPath(for: stroke) else { return nil }
        let entry = Entry(
            pointCount: count,
            isCatmullRom: stroke.isCatmullRom,
            firstPoint: first,
            midPoint: mid,
            lastPoint: last,
            cgPath: cgPath,
            bounds: GeometryEngine.strokeBounds(stroke)
        )
        entries[stroke.id] = entry
        return entry
    }

    func prune(activeIds: Set<UUID>) {
        if entries.count > activeIds.count + 64 {
            entries = entries.filter { activeIds.contains($0.key) }
        }
    }

    /// Prunes stale entries only when `strokes.count` drops (or the cache has accumulated well
    /// beyond the active stroke count after a board switch), avoiding per-frame `Set<UUID>` allocations.
    func pruneIfNeeded(strokes: [Stroke]) {
        let count = strokes.count
        let dropped = count < lastObservedStrokeCount
        lastObservedStrokeCount = count
        if count == 0 {
            if !entries.isEmpty { entries.removeAll(keepingCapacity: true) }
            return
        }
        guard (dropped && entries.count > count) || entries.count > count + 64 else { return }
        var activeIds = Set<UUID>()
        activeIds.reserveCapacity(count)
        for s in strokes { activeIds.insert(s.id) }
        entries = entries.filter { activeIds.contains($0.key) }
    }

    func removeAll() {
        entries.removeAll(keepingCapacity: false)
        lastObservedStrokeCount = 0
    }
}

/// Caches compiled `CGPath` and bounding box per `FillShape` so committed renders
/// and hit-tests avoid re-building contour paths and re-scanning vertices every frame.
final class FillPathCache {
    struct Entry {
        let contourCount: Int
        let firstPoint: CGPoint?
        let cgPath: CGPath
        let bounds: CGRect
    }

    private var entries: [UUID: Entry] = [:]
    private var lastObservedCount: Int = 0

    func entry(for fill: FillShape) -> Entry? {
        let firstPt = fill.contours.first?.first
        if let cached = entries[fill.id],
           cached.contourCount == fill.contours.count,
           cached.firstPoint == firstPt {
            return cached
        }
        let path = fill.makeCGPath()
        guard !path.isEmpty else { return nil }
        let entry = Entry(
            contourCount: fill.contours.count,
            firstPoint: firstPt,
            cgPath: path,
            bounds: fill.boundingBox()
        )
        entries[fill.id] = entry
        return entry
    }

    func pruneIfNeeded(fills: [FillShape]) {
        let count = fills.count
        let dropped = count < lastObservedCount
        lastObservedCount = count
        if count == 0 {
            if !entries.isEmpty { entries.removeAll(keepingCapacity: true) }
            return
        }
        guard (dropped && entries.count > count) || entries.count > count + 32 else { return }
        var activeIds = Set<UUID>()
        activeIds.reserveCapacity(count)
        for f in fills { activeIds.insert(f.id) }
        entries = entries.filter { activeIds.contains($0.key) }
    }

    func removeAll() {
        entries.removeAll(keepingCapacity: false)
        lastObservedCount = 0
    }
}

/// Caches a viewport-sized offscreen backdrop snapshot during an active highlighter drag
/// so 120–240Hz drag samples blit the static scene in one draw call and composite ONLY the
/// contiguous trailing same-opacity highlighter batch + active incremental highlighter stroke.
final class LiveHighlighterSnapshotCache {
    struct Signature: Equatable {
        let committedRevision: Int
        let pdfRenderRevision: Int
        let currentPDFPageIndex: Int
        let isDarkMode: Bool
        let isWarmPaper: Bool
        let isEditingText: Bool
        let editingTextId: UUID?
        let offsetWidth: CGFloat
        let offsetHeight: CGFloat
        let scale: CGFloat
        let pixelWidth: Int
        let pixelHeight: Int
        let opacityKey: Int
        let isPDFMode: Bool
        let pdfAppearance: PDFPageAppearance?
        let activePDFPageIndex: Int?
    }

    private var snapshotImage: CGImage?
    private var inkOverlayImage: CGImage?
    private var trailingHighlighters: [Stroke] = []
    private var signature: Signature?

    func invalidate() {
        if snapshotImage != nil || inkOverlayImage != nil {
            snapshotImage = nil
            inkOverlayImage = nil
            trailingHighlighters.removeAll(keepingCapacity: false)
            signature = nil
        }
    }

    /// Attempts to draw the committed scene + live highlighter using the cached offscreen backdrop.
    /// Returns `true` if rendered via snapshot fast-path, or `false` if caller should run full draw.
    func drawWithSnapshot(
        in ctx: CGContext,
        viewSize: CGSize,
        displayScale: CGFloat,
        offset: CGSize,
        scale: CGFloat,
        model: DrawingModel,
        liveHighlighter: Stroke,
        pathCache: StrokePathCache,
        fillPathCache: FillPathCache,
        incrementalPath: IncrementalStrokePath
    ) -> Bool {
        let safeDisplay = min(max(displayScale, 1.0), 3.0)
        let pixelW = Int((viewSize.width * safeDisplay).rounded())
        let pixelH = Int((viewSize.height * safeDisplay).rounded())
        guard pixelW > 0, pixelH > 0, pixelW <= 8192, pixelH <= 8192 else {
            invalidate()
            return false
        }

        let opacityKey = Int((liveHighlighter.highlighterOpacity * 100).rounded())
        let sig = Signature(
            committedRevision: model.committedRevision,
            pdfRenderRevision: model.pdfRenderRevision,
            currentPDFPageIndex: model.currentPDFPageIndex,
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            isEditingText: model.isEditingText,
            editingTextId: model.editingTextId,
            offsetWidth: offset.width,
            offsetHeight: offset.height,
            scale: scale,
            pixelWidth: pixelW,
            pixelHeight: pixelH,
            opacityKey: opacityKey,
            isPDFMode: model.isPDFMode,
            pdfAppearance: model.pdfDocument?.appearance,
            activePDFPageIndex: model.activeDrawingPDFPageIndex
        )

        let visibleCanvasRect = CGRect(
            x: -offset.width / scale,
            y: -offset.height / scale,
            width: viewSize.width / scale,
            height: viewSize.height / scale
        )

        if signature != sig || snapshotImage == nil {
            if let pdf = model.pdfDocument {
                // In PDF mode, only snapshot on stroke start (points.count <= 1 so liveHighlighter is not
                // yet rasterized into the backdrop) and only when the active page has no trailing same-opacity
                // highlighters or overlays (loupes/notes/redactions) that must sit above the highlighter.
                guard liveHighlighter.points.count <= 1,
                      let activePage = model.activeDrawingPDFPageIndex else {
                    invalidate()
                    return false
                }
                let hasPageOverlayAbove = pdf.loupes.contains(where: { $0.pageIndex == activePage })
                    || pdf.stickyNotes.contains(where: { $0.pageIndex == activePage })
                    || pdf.redactions.contains(where: { $0.pageIndex == activePage })
                guard !hasPageOverlayAbove else {
                    invalidate()
                    return false
                }
                let pageRect = pdf.pageRect(at: activePage)
                model.spatialGrid.sync(with: model.strokes)
                let pageStrokes = model.spatialGrid.queryIndices(in: pageRect).compactMap { idx -> Stroke? in
                    let s = model.strokes[idx]
                    return s.isEraser ? nil : s
                }
                // Fall back to full PDF draw when the page contains non-highlighter strokes so
                // the live highlighter stays cleanly behind pen and sharpie strokes.
                guard !pageStrokes.contains(where: { !$0.isHighlighter }) else {
                    invalidate()
                    return false
                }
                let pageTrailing = StrokeRenderer.trailingTopHighlighterRun(
                    strokes: pageStrokes,
                    placedImages: model.placedImages,
                    fills: model.fills,
                    shapes: model.shapes,
                    textLabels: model.textLabels,
                    visibleRect: pageRect,
                    boundsLookup: { pathCache.entry(for: $0)?.bounds },
                    fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                    skipTextId: model.isEditingText ? model.editingTextId : nil,
                    skipEraserStrokes: true,
                    matchingOpacity: liveHighlighter.highlighterOpacity
                )
                guard pageTrailing.isEmpty else {
                    invalidate()
                    return false
                }
                guard let offCtx = makeOffscreenContext(pixelW: pixelW, pixelH: pixelH, displayScale: safeDisplay) else {
                    invalidate()
                    return false
                }
                offCtx.saveGState()
                offCtx.translateBy(x: offset.width, y: offset.height)
                offCtx.scaleBy(x: scale, y: scale)
                PDFCanvasRenderer.drawCommittedPDFScene(
                    in: offCtx,
                    model: model,
                    pdf: pdf,
                    visibleCanvasRect: visibleCanvasRect,
                    scale: scale,
                    displayScale: safeDisplay,
                    pathCache: pathCache
                )
                offCtx.restoreGState()
                guard let captured = offCtx.makeImage() else {
                    invalidate()
                    return false
                }
                snapshotImage = captured
                inkOverlayImage = nil
                trailingHighlighters = []
                signature = sig
            } else {
                // Non-PDF whiteboard mode: split out contiguous trailing same-opacity top highlighters
                // so mid-drag overlaps with self AND trailing highlighters stay in one transparency layer.
                model.spatialGrid.sync(with: model.strokes)
                let visibleIndices = model.spatialGrid.queryIndices(in: visibleCanvasRect)
                let visibleStrokes = visibleIndices.map { model.strokes[$0] }
                let trailing = StrokeRenderer.trailingTopHighlighterRun(
                    strokes: visibleStrokes,
                    placedImages: model.placedImages,
                    fills: model.fills,
                    shapes: model.shapes,
                    textLabels: model.textLabels,
                    visibleRect: visibleCanvasRect,
                    boundsLookup: { pathCache.entry(for: $0)?.bounds },
                    fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                    skipTextId: model.isEditingText ? model.editingTextId : nil,
                    matchingOpacity: liveHighlighter.highlighterOpacity
                )
                let trailingIds = Set(trailing.map(\.id))
                guard let offCtx = makeOffscreenContext(pixelW: pixelW, pixelH: pixelH, displayScale: safeDisplay) else {
                    invalidate()
                    return false
                }
                let shapeBg = StrokeRenderer.canvasBackgroundCGColor(
                    isDarkMode: model.appSettings.isDarkMode,
                    isWarmPaper: model.appSettings.isWarmPaper
                )
                let eraserWidth = model.eraserSettings.size / scale
                offCtx.saveGState()
                offCtx.translateBy(x: offset.width, y: offset.height)
                offCtx.scaleBy(x: scale, y: scale)
                StrokeRenderer.drawCanvasItemsInZOrder(
                    in: offCtx,
                    strokes: visibleStrokes,
                    placedImages: model.placedImages,
                    fills: model.fills,
                    shapes: model.shapes,
                    textLabels: model.textLabels,
                    penPresets: model.penPresets,
                    sharpiePresets: model.sharpiePresets,
                    highlighterPresets: model.highlighterPresets,
                    fillPresets: model.fillPresets,
                    shapePresets: model.shapePresets,
                    textPresets: model.textPresets,
                    isDarkMode: model.appSettings.isDarkMode,
                    canvasBackgroundColor: shapeBg,
                    visibleRect: visibleCanvasRect,
                    imageLookup: { img in
                        if let hit = model.imageCache[img.id] { return hit }
                        if let decoded = ImageDecodeHelper.decodeForCanvas(img) {
                            model.imageCache[img.id] = decoded
                            return decoded
                        }
                        return nil
                    },
                    fillPathLookup: { fillPathCache.entry(for: $0)?.cgPath },
                    fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                    pathLookup: { pathCache.entry(for: $0)?.cgPath },
                    boundsLookup: { pathCache.entry(for: $0)?.bounds },
                    skipTextId: model.isEditingText ? model.editingTextId : nil,
                    skipStrokeIds: trailingIds.isEmpty ? nil : trailingIds,
                    eraserWidthOverride: eraserWidth,
                    renderSlice: .belowLiveHighlighter
                )
                offCtx.restoreGState()
                guard let captured = offCtx.makeImage() else {
                    invalidate()
                    return false
                }
                var capturedOverlay: CGImage?
                if StrokeRenderer.hasItemsAboveLiveHighlighter(
                    strokes: visibleStrokes,
                    placedImages: model.placedImages,
                    fills: model.fills,
                    shapes: model.shapes,
                    textLabels: model.textLabels,
                    visibleRect: visibleCanvasRect,
                    boundsLookup: { pathCache.entry(for: $0)?.bounds },
                    fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                    skipTextId: model.isEditingText ? model.editingTextId : nil
                ), let overlayCtx = makeOffscreenContext(pixelW: pixelW, pixelH: pixelH, displayScale: safeDisplay) {
                    overlayCtx.saveGState()
                    overlayCtx.translateBy(x: offset.width, y: offset.height)
                    overlayCtx.scaleBy(x: scale, y: scale)
                    StrokeRenderer.drawCanvasItemsInZOrder(
                        in: overlayCtx,
                        strokes: visibleStrokes,
                        placedImages: model.placedImages,
                        fills: model.fills,
                        shapes: model.shapes,
                        textLabels: model.textLabels,
                        penPresets: model.penPresets,
                        sharpiePresets: model.sharpiePresets,
                        highlighterPresets: model.highlighterPresets,
                        fillPresets: model.fillPresets,
                        shapePresets: model.shapePresets,
                        textPresets: model.textPresets,
                        isDarkMode: model.appSettings.isDarkMode,
                        canvasBackgroundColor: shapeBg,
                        visibleRect: visibleCanvasRect,
                        imageLookup: { img in
                            if let hit = model.imageCache[img.id] { return hit }
                            if let decoded = ImageDecodeHelper.decodeForCanvas(img) {
                                model.imageCache[img.id] = decoded
                                return decoded
                            }
                            return nil
                        },
                        fillPathLookup: { fillPathCache.entry(for: $0)?.cgPath },
                        fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                        pathLookup: { pathCache.entry(for: $0)?.cgPath },
                        boundsLookup: { pathCache.entry(for: $0)?.bounds },
                        skipTextId: model.isEditingText ? model.editingTextId : nil,
                        skipStrokeIds: trailingIds.isEmpty ? nil : trailingIds,
                        eraserWidthOverride: eraserWidth,
                        renderSlice: .aboveLiveHighlighter
                    )
                    overlayCtx.restoreGState()
                    capturedOverlay = overlayCtx.makeImage()
                }
                snapshotImage = captured
                inkOverlayImage = capturedOverlay
                trailingHighlighters = trailing
                signature = sig
            }
        }

        guard let backdrop = snapshotImage else { return false }

        // 1. Blit cached backdrop snapshot in view coordinates (flip Y for CGImage in y-down context).
        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.translateBy(x: 0, y: viewSize.height)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(backdrop, in: CGRect(origin: .zero, size: viewSize))
        ctx.restoreGState()

        // 2. Composite ONLY the trailing same-opacity batch + active live highlighter using incremental path.
        var activeBatch = trailingHighlighters
        if !liveHighlighter.points.isEmpty {
            activeBatch.append(liveHighlighter)
        }
        if !activeBatch.isEmpty {
            ctx.saveGState()
            ctx.translateBy(x: offset.width, y: offset.height)
            ctx.scaleBy(x: scale, y: scale)
            if let pageRect = model.activePDFPageRect() {
                ctx.clip(to: pageRect)
            }
            let pdfApp = model.pdfDocument?.appearance
            let isDarkForBlend = (pdfApp != nil) ? (pdfApp == .smartInvert) : model.appSettings.isDarkMode
            StrokeRenderer.drawHighlighterBatch(
                activeBatch,
                in: ctx,
                penPresets: model.penPresets,
                sharpiePresets: model.sharpiePresets,
                highlighterPresets: model.highlighterPresets,
                isDarkMode: isDarkForBlend,
                pdfPageAppearance: pdfApp,
                pathLookup: { stroke in
                    if stroke.id == liveHighlighter.id {
                        return incrementalPath.path(for: liveHighlighter)
                    }
                    return pathCache.entry(for: stroke)?.cgPath
                },
                boundsLookup: { stroke in
                    if stroke.id == liveHighlighter.id {
                        return GeometryEngine.strokeBounds(liveHighlighter)
                    }
                    return pathCache.entry(for: stroke)?.bounds
                }
            )
            ctx.restoreGState()
        }

        // 3. Blit transparent overlay of pen, sharpie, and items above the highlighter boundary.
        if let overlay = inkOverlayImage {
            ctx.saveGState()
            ctx.setBlendMode(.normal)
            ctx.translateBy(x: 0, y: viewSize.height)
            ctx.scaleBy(x: 1, y: -1)
            ctx.draw(overlay, in: CGRect(origin: .zero, size: viewSize))
            ctx.restoreGState()
        }
        return true
    }

    private func makeOffscreenContext(pixelW: Int, pixelH: Int, displayScale: CGFloat) -> CGContext? {
        guard let ctx = CGContext(
            data: nil,
            width: pixelW,
            height: pixelH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        ctx.translateBy(x: 0, y: CGFloat(pixelH))
        ctx.scaleBy(x: displayScale, y: -displayScale)
        return ctx
    }
}

/// Vector `CGPattern` dot-grid renderer for iOS and macOS.
/// Uses `.noDistortion` tiling with exact floating-point `xStep`/`yStep` so dot radius
/// never distorts and fractional spacing never drifts across large viewports (eliminating
/// 17k–45k per-frame ellipse path calls at low zoom).
private nonisolated enum DotGridPatternRenderer {
    private nonisolated final class Payload {
        let radius: CGFloat
        let color: CGColor
        init(radius: CGFloat, color: CGColor) {
            self.radius = radius
            self.color = color
        }
    }

    static func fill(
        in ctx: CGContext,
        rect: CGRect,
        spacing: CGFloat,
        offset: CGSize,
        radius: CGFloat,
        color: CGColor
    ) -> Bool {
        guard spacing >= 1.0, spacing.isFinite,
              radius > 0, radius.isFinite,
              !rect.isNull, !rect.isEmpty else {
            return false
        }
        let ox = offset.width.truncatingRemainder(dividingBy: spacing)
        let oy = offset.height.truncatingRemainder(dividingBy: spacing)
        let sx = ox < 0 ? ox + spacing : ox
        let sy = oy < 0 ? oy + spacing : oy

        let payload = Payload(radius: radius, color: color)
        let info = Unmanaged.passRetained(payload).toOpaque()
        var callbacks = CGPatternCallbacks(
            version: 0,
            drawPattern: { rawInfo, patCtx in
                guard let rawInfo else { return }
                let p = Unmanaged<Payload>.fromOpaque(rawInfo).takeUnretainedValue()
                patCtx.setFillColor(p.color)
                patCtx.fillEllipse(in: CGRect(
                    x: -p.radius,
                    y: -p.radius,
                    width: p.radius * 2,
                    height: p.radius * 2
                ))
            },
            releaseInfo: { rawInfo in
                guard let rawInfo else { return }
                Unmanaged<Payload>.fromOpaque(rawInfo).release()
            }
        )
        let pad: CGFloat = 0.5
        let bounds = CGRect(
            x: -(radius + pad),
            y: -(radius + pad),
            width: (radius + pad) * 2,
            height: (radius + pad) * 2
        )
        let matrix = CGAffineTransform(translationX: sx, y: sy).concatenating(ctx.ctm)
        guard let pattern = CGPattern(
            info: info,
            bounds: bounds,
            matrix: matrix,
            xStep: spacing,
            yStep: spacing,
            tiling: .noDistortion,
            isColored: true,
            callbacks: &callbacks
        ), let patternSpace = CGColorSpace(patternBaseSpace: nil) else {
            Unmanaged<Payload>.fromOpaque(info).release()
            return false
        }
        ctx.saveGState()
        ctx.setFillColorSpace(patternSpace)
        var alpha: CGFloat = 1.0
        ctx.setFillPattern(pattern, colorComponents: &alpha)
        ctx.fill(rect)
        ctx.restoreGState()
        return true
    }
}

/// Screen-space `CGPath` geometry and CoreAnimation `CAShapeLayer` group for dashed
/// selection/lasso/PDF-overlay marching ants. Runs purely in the GPU compositor (`lineDashPhase`
/// `CABasicAnimation`) with zero per-frame CPU rasterization or SwiftUI body invalidation.
private struct MarchingAntsPaths {
    let primary: CGPath?
    let lasso: CGPath?
    let pdfOverlay: CGPath?

    var hasAny: Bool { primary != nil || lasso != nil || pdfOverlay != nil }
}

private enum MarchingAntsPathBuilder {
    static func smoothPolygonCGPath(_ pts: [CGPoint], close: Bool, transform tf: CGAffineTransform) -> CGPath? {
        guard !pts.isEmpty else { return nil }
        let path = CGMutablePath()
        if pts.count == 1 {
            path.move(to: pts[0].applying(tf))
            return path
        }
        if close && pts.count >= 3 {
            let firstMid = CGPoint(x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2)
            path.move(to: firstMid.applying(tf))
            for i in 1..<pts.count {
                let pt = pts[i]
                let next = pts[(i + 1) % pts.count]
                let mid = CGPoint(x: (pt.x + next.x) / 2, y: (pt.y + next.y) / 2)
                path.addQuadCurve(to: mid.applying(tf), control: pt.applying(tf))
            }
            path.addQuadCurve(to: firstMid.applying(tf), control: pts[0].applying(tf))
            path.closeSubpath()
            return path
        }
        path.move(to: pts[0].applying(tf))
        var prev = pts[0]
        for i in 1..<pts.count {
            let pt = pts[i]
            let mid = CGPoint(x: (prev.x + pt.x) / 2, y: (prev.y + pt.y) / 2)
            path.addQuadCurve(to: mid.applying(tf), control: prev.applying(tf))
            prev = pt
        }
        path.addLine(to: prev.applying(tf))
        return path
    }

    @MainActor
    static func build(model: DrawingModel, offset: CGSize, scale: CGFloat) -> MarchingAntsPaths {
        let safeScale = max(scale, 0.01)
        let tf = CGAffineTransform(translationX: offset.width, y: offset.height)
            .scaledBy(x: safeScale, y: safeScale)
        let liveTFActive = model.liveTransformActive
        let selectionScreenTF = liveTFActive
            ? model.liveSelectionTransform.cgAffineTransform.concatenating(tf)
            : tf

        var primaryPath: CGMutablePath? = nil
        func appendPrimary(_ subpath: CGPath?) {
            guard let subpath, !subpath.isEmpty else { return }
            let target = primaryPath ?? {
                let p = CGMutablePath()
                primaryPath = p
                return p
            }()
            target.addPath(subpath)
        }

        if !model.selectionBoundary.isEmpty {
            appendPrimary(smoothPolygonCGPath(model.selectionBoundary, close: true, transform: selectionScreenTF))
        }

        if !model.selectedImageIds.isEmpty {
            for img in model.placedImages where model.selectedImageIds.contains(img.id) {
                let corners = img.rotatedCorners()
                guard corners.count == 4 else { continue }
                let target = primaryPath ?? { let p = CGMutablePath(); primaryPath = p; return p }()
                target.move(to: corners[0].applying(selectionScreenTF))
                target.addLine(to: corners[1].applying(selectionScreenTF))
                target.addLine(to: corners[2].applying(selectionScreenTF))
                target.addLine(to: corners[3].applying(selectionScreenTF))
                target.closeSubpath()
            }
        }

        if !model.selectedShapeIds.isEmpty {
            for sh in model.shapes where model.selectedShapeIds.contains(sh.id) && !sh.kind.isLineLike {
                let corners = sh.rotatedCorners()
                guard corners.count == 4 else { continue }
                let target = primaryPath ?? { let p = CGMutablePath(); primaryPath = p; return p }()
                target.move(to: corners[0].applying(selectionScreenTF))
                target.addLine(to: corners[1].applying(selectionScreenTF))
                target.addLine(to: corners[2].applying(selectionScreenTF))
                target.addLine(to: corners[3].applying(selectionScreenTF))
                target.closeSubpath()
            }
        }

        if !model.selectedTextIds.isEmpty {
            for lbl in model.textLabels where model.selectedTextIds.contains(lbl.id) {
                if model.isEditingText && model.editingTextId == lbl.id { continue }
                let corners = lbl.rotatedCorners()
                guard corners.count == 4 else { continue }
                let target = primaryPath ?? { let p = CGMutablePath(); primaryPath = p; return p }()
                target.move(to: corners[0].applying(selectionScreenTF))
                target.addLine(to: corners[1].applying(selectionScreenTF))
                target.addLine(to: corners[2].applying(selectionScreenTF))
                target.addLine(to: corners[3].applying(selectionScreenTF))
                target.closeSubpath()
            }
        }

        let lassoPath = model.selectionLasso.isEmpty
            ? nil
            : smoothPolygonCGPath(model.selectionLasso, close: false, transform: tf)

        var pdfOverlayPath: CGMutablePath? = nil
        if let pdf = model.pdfDocument {
            if let selRedId = model.selectedPDFRedactionId,
               let red = pdf.redactions.first(where: { $0.id == selRedId }) {
                let pr = pdf.pageRect(at: red.pageIndex)
                let cr = CGRect(
                    x: pr.minX + CGFloat(red.rect.x) * pr.width,
                    y: pr.minY + CGFloat(red.rect.y) * pr.height,
                    width: CGFloat(red.rect.width) * pr.width,
                    height: CGFloat(red.rect.height) * pr.height
                )
                let sr = cr.applying(tf).insetBy(dx: -2, dy: -2)
                let p = CGMutablePath()
                p.addRect(sr)
                pdfOverlayPath = p
            }
            if let selLoupeId = model.selectedPDFLoupeId,
               let loupe = pdf.loupes.first(where: { $0.id == selLoupeId }) {
                let pr = pdf.pageRect(at: loupe.pageIndex)
                let center = CGPoint(
                    x: pr.minX + CGFloat(loupe.centerX) * pr.width,
                    y: pr.minY + CGFloat(loupe.centerY) * pr.height
                ).applying(tf)
                let r = CGFloat(loupe.radius) * min(pr.width, pr.height) * safeScale + 3
                let sr = CGRect(x: center.x - r, y: center.y - r, width: r * 2, height: r * 2)
                let p = pdfOverlayPath ?? CGMutablePath()
                p.addEllipse(in: sr)
                pdfOverlayPath = p
            }
        }

        return MarchingAntsPaths(primary: primaryPath, lasso: lassoPath, pdfOverlay: pdfOverlayPath)
    }
}

@MainActor
private final class MarchingAntsLayerGroup {
    private static let animationKey = "marchingAntsDash"

    let primaryLayer: CAShapeLayer = {
        let l = CAShapeLayer()
        l.fillColor = nil
        l.lineWidth = 2.0
        l.lineCap = .round
        l.lineJoin = .round
        l.lineDashPattern = [8, 5]
        l.isHidden = true
        return l
    }()

    let lassoLayer: CAShapeLayer = {
        let l = CAShapeLayer()
        l.fillColor = nil
        l.lineWidth = 2.0
        l.lineCap = .round
        l.lineJoin = .round
        l.lineDashPattern = [8, 5]
        l.isHidden = true
        return l
    }()

    let pdfOverlayLayer: CAShapeLayer = {
        let l = CAShapeLayer()
        l.fillColor = nil
        l.lineWidth = 2.2
        l.lineCap = .round
        l.lineJoin = .round
        l.lineDashPattern = [6, 4]
        l.isHidden = true
        return l
    }()

    init() {
        refreshColors()
    }

    func refreshColors() {
        #if os(iOS)
        let blue = UIColor.systemBlue.cgColor
        let lassoBlue = UIColor.systemBlue.withAlphaComponent(0.6).cgColor
        #else
        let blue = NSColor.systemBlue.cgColor
        let lassoBlue = NSColor.systemBlue.withAlphaComponent(0.6).cgColor
        #endif
        primaryLayer.strokeColor = blue
        lassoLayer.strokeColor = lassoBlue
        pdfOverlayLayer.strokeColor = blue
    }

    func attach(to parentLayer: CALayer) {
        for layer in [primaryLayer, lassoLayer, pdfOverlayLayer] {
            if layer.superlayer !== parentLayer {
                parentLayer.addSublayer(layer)
            }
        }
    }

    func updateFrames(_ bounds: CGRect) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        primaryLayer.frame = bounds
        lassoLayer.frame = bounds
        pdfOverlayLayer.frame = bounds
        CATransaction.commit()
    }

    func setTransform(_ tf: CATransform3D) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        primaryLayer.transform = tf
        lassoLayer.transform = tf
        pdfOverlayLayer.transform = tf
        CATransaction.commit()
    }

    func setPanTransform(dx: CGFloat, dy: CGFloat) {
        let tf = (dx == 0 && dy == 0)
            ? CATransform3DIdentity
            : CATransform3DMakeTranslation(dx, dy, 0)
        setTransform(tf)
    }

    func update(paths: MarchingAntsPaths, animate: Bool) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        refreshColors()
        apply(path: paths.primary, to: primaryLayer, period: 13.0, animate: animate)
        apply(path: paths.lasso, to: lassoLayer, period: 13.0, animate: animate)
        apply(path: paths.pdfOverlay, to: pdfOverlayLayer, period: 10.0, animate: animate)
        CATransaction.commit()
    }

    func stopAnimations() {
        primaryLayer.removeAnimation(forKey: Self.animationKey)
        lassoLayer.removeAnimation(forKey: Self.animationKey)
        pdfOverlayLayer.removeAnimation(forKey: Self.animationKey)
    }

    private func apply(path: CGPath?, to layer: CAShapeLayer, period: CGFloat, animate: Bool) {
        guard let path, !path.isEmpty else {
            layer.isHidden = true
            layer.path = nil
            layer.removeAnimation(forKey: Self.animationKey)
            return
        }
        layer.isHidden = false
        layer.path = path
        if animate {
            if layer.animation(forKey: Self.animationKey) == nil {
                let anim = CABasicAnimation(keyPath: "lineDashPhase")
                anim.fromValue = 0.0
                anim.toValue = -Double(period)
                anim.duration = Double(period) / 60.0
                anim.repeatCount = .infinity
                anim.isRemovedOnCompletion = false
                layer.add(anim, forKey: Self.animationKey)
            }
        } else {
            layer.removeAnimation(forKey: Self.animationKey)
        }
    }
}

// MARK: - iOS Canvas

#if os(iOS)

struct CanvasView: UIViewRepresentable {
    var model: DrawingModel
    var onBeginDraw: (() -> Void)?
    @Environment(\.scenePhase) private var scenePhase

    func makeUIView(context: Context) -> DrawingCanvasView {
        let view = DrawingCanvasView()
        view.model = model
        view.onBeginDraw = onBeginDraw
        view.isAppSceneActive = (scenePhase == .active)
        return view
    }

    func updateUIView(_ uiView: DrawingCanvasView, context: Context) {
        uiView.model = model
        uiView.onBeginDraw = onBeginDraw
        uiView.isAppSceneActive = (scenePhase == .active)
        let _ = model.committedRevision
        let _ = model.currentTool
        let _ = model.eraserSettings.size
        let _ = model.appSettings.isDarkMode
        let _ = model.appSettings.isWarmPaper
        let _ = model.appSettings.canvasBackground
        let _ = model.appSettings.canvasBackgroundSize
        let _ = model.appSettings.touchPanMode
        let _ = model.selectionBoundary.count
        let _ = model.selectionLasso.count
        let _ = model.selectedImageIds.count
        let _ = model.selectedShapeIds.count
        let _ = model.selectedTextIds.count
        let _ = model.currentShape
        let _ = model.activeSnapTarget
        let _ = model.isQuickConnecting
        let _ = model.isEditingText
        let _ = model.editingTextDraft
        let _ = model.editingTextSelectionRevision
        let _ = model.editingTextFontSize
        let _ = model.editingTextIsBold
        let _ = model.editingTextPresetIndex
        let _ = model.isRotating
        let _ = model.selectionRotationAngle
        let _ = model.isRotationSnapped
        let _ = model.needsRecenter
        let _ = model.needsFitToContent
        let _ = model.needsResetZoom
        let _ = model.pendingSceneNavigation?.id
        let _ = model.pdfDocument?.scrollMode
        let _ = model.pdfDocument?.appearance
        let _ = model.pdfRenderRevision
        let _ = model.currentPDFPageIndex
        let _ = model.pendingPDFNavigation?.id
        let _ = model.pendingPDFZoomStep?.id
        let _ = model.pdfZoomModeRevision
        let _ = model.needsPDFFit
        let _ = model.isPDFAnnotationMode
        let _ = model.activePDFOverlayTool
        let _ = model.isCanvasZoomLocked
        let _ = model.liveTransformActive
        let _ = model.liveSelectionTransform
        uiView.refresh()
    }
}

// MARK: - Grid View

class CanvasGridView: UIView {
    weak var model: DrawingModel?
    var offset: CGSize = .zero
    var scale: CGFloat = 1.0
    var renderOriginOffset: CGSize = .zero

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .white
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        backgroundColor = .white
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let effectiveOffset = CGSize(
            width: offset.width + renderOriginOffset.width,
            height: offset.height + renderOriginOffset.height
        )
        renderBackground(in: ctx, rect: rect, offset: effectiveOffset, scale: scale)
    }

    func renderBackground(
        in ctx: CGContext,
        rect: CGRect,
        offset effectiveOffset: CGSize,
        scale renderScale: CGFloat,
        displayScale: CGFloat? = nil
    ) {
        guard let model = model, renderScale > 0 else { return }

        let isDark = model.appSettings.isDarkMode
        if model.isPDFMode {
            ctx.setFillColor(PDFCanvasRenderer.deskBackdropCGColor(isDarkMode: isDark))
            ctx.fill(rect)
            return
        }
        let isWarm = model.appSettings.isWarmPaper
        let bg: UIColor = isDark ? UIColor.black : (isWarm ? UIColor(red: 250/255, green: 245/255, blue: 235/255, alpha: 1) : .white)
        let fg: UIColor = isDark
            ? UIColor(red: 56/255, green: 56/255, blue: 58/255, alpha: 1)
            : (isWarm ? UIColor(red: 214/255, green: 204/255, blue: 186/255, alpha: 1) : .systemGray5)
        let gridFg: UIColor = isDark
            ? UIColor(red: 74/255, green: 74/255, blue: 78/255, alpha: 1)
            : (isWarm ? UIColor(red: 184/255, green: 170/255, blue: 146/255, alpha: 1) : .systemGray4)
        ctx.setFillColor(bg.cgColor)
        ctx.fill(rect)

        let spacing: CGFloat = CGFloat(AppSettings.clampedCanvasBackgroundSize(model.appSettings.canvasBackgroundSize))
        let resolvedDisplayScale = displayScale ?? (contentScaleFactor > 0 ? contentScaleFactor : UIScreen.main.scale)
        if model.appSettings.canvasBackground == .dots {
            let viewSpacing = spacing * renderScale
            let viewRadius = max(1.5, renderScale)
            if DotGridPatternRenderer.fill(
                in: ctx,
                rect: rect,
                spacing: viewSpacing,
                offset: effectiveOffset,
                radius: viewRadius,
                color: fg.cgColor
            ) {
                return
            }
        } else if model.appSettings.canvasBackground == .ruled {
            let viewSpacing = spacing * renderScale
            let thickness = BackgroundLineGeometry.lineThickness(displayScale: resolvedDisplayScale)
            let origins = BackgroundLineGeometry.snappedLineOrigins(
                offset: effectiveOffset.height - rect.minY,
                span: rect.height,
                spacing: viewSpacing,
                displayScale: resolvedDisplayScale
            )
            ctx.setFillColor(fg.cgColor)
            for y in origins {
                ctx.fill(CGRect(x: rect.minX, y: rect.minY + y, width: rect.width, height: thickness))
            }
            return
        } else if model.appSettings.canvasBackground == .grid {
            let viewSpacing = spacing * renderScale
            let thickness = BackgroundLineGeometry.lineThickness(displayScale: resolvedDisplayScale)
            let xs = BackgroundLineGeometry.snappedStrokeCenters(
                offset: effectiveOffset.width - rect.minX,
                span: rect.width,
                spacing: viewSpacing,
                displayScale: resolvedDisplayScale
            )
            let ys = BackgroundLineGeometry.snappedStrokeCenters(
                offset: effectiveOffset.height - rect.minY,
                span: rect.height,
                spacing: viewSpacing,
                displayScale: resolvedDisplayScale
            )
            ctx.saveGState()
            ctx.setStrokeColor(gridFg.cgColor)
            ctx.setLineWidth(thickness)
            ctx.setLineDash(phase: 0, lengths: [3, 6])
            for x in xs {
                ctx.move(to: CGPoint(x: rect.minX + x, y: rect.minY))
                ctx.addLine(to: CGPoint(x: rect.minX + x, y: rect.maxY))
            }
            for y in ys {
                ctx.move(to: CGPoint(x: rect.minX, y: rect.minY + y))
                ctx.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + y))
            }
            ctx.strokePath()
            ctx.restoreGState()
            return
        }

        ctx.saveGState()
        ctx.translateBy(x: effectiveOffset.width, y: effectiveOffset.height)
        ctx.scaleBy(x: renderScale, y: renderScale)

        let canvasRect = CGRect(
            x: (rect.minX - effectiveOffset.width) / renderScale,
            y: (rect.minY - effectiveOffset.height) / renderScale,
            width: rect.width / renderScale,
            height: rect.height / renderScale
        )

        switch model.appSettings.canvasBackground {
        case .none: break
        case .grid: drawGrid(in: ctx, spacing: spacing, canvasRect: canvasRect, color: gridFg, scale: renderScale)
        case .dots: drawDots(in: ctx, spacing: spacing, canvasRect: canvasRect, color: fg, scale: renderScale)
        case .ruled: drawRuled(in: ctx, spacing: spacing, canvasRect: canvasRect, color: fg, scale: renderScale)
        }

        ctx.restoreGState()
    }

    private func drawGrid(in ctx: CGContext, spacing: CGFloat, canvasRect: CGRect, color: UIColor, scale renderScale: CGFloat) {
        ctx.setStrokeColor(color.cgColor)
        ctx.setLineWidth(0.65 / renderScale)
        let dashOn: CGFloat = 3 / renderScale
        let dashOff: CGFloat = 6 / renderScale
        let dashPeriod = dashOn + dashOff
        ctx.setLineDash(phase: 0, lengths: [dashOn, dashOff])
        let startX = (canvasRect.minX / spacing).rounded(.down) * spacing
        let startY = (canvasRect.minY / spacing).rounded(.down) * spacing
        let dashStartX = (canvasRect.minX / dashPeriod).rounded(.down) * dashPeriod - dashPeriod
        let dashStartY = (canvasRect.minY / dashPeriod).rounded(.down) * dashPeriod - dashPeriod
        var x = startX
        while x <= canvasRect.maxX {
            ctx.move(to: CGPoint(x: x, y: dashStartY))
            ctx.addLine(to: CGPoint(x: x, y: canvasRect.maxY + spacing))
            x += spacing
        }
        var y = startY
        while y <= canvasRect.maxY {
            ctx.move(to: CGPoint(x: dashStartX, y: y))
            ctx.addLine(to: CGPoint(x: canvasRect.maxX + spacing, y: y))
            y += spacing
        }
        ctx.strokePath()
        ctx.setLineDash(phase: 0, lengths: [])
    }

    private func drawDots(in ctx: CGContext, spacing: CGFloat, canvasRect: CGRect, color: UIColor, scale renderScale: CGFloat) {
        ctx.setFillColor(color.cgColor)
        let r = max(1.5 / renderScale, 1)
        let startX = (canvasRect.minX / spacing).rounded(.down) * spacing
        let startY = (canvasRect.minY / spacing).rounded(.down) * spacing
        var x = startX
        while x <= canvasRect.maxX {
            var y = startY
            while y <= canvasRect.maxY {
                let dot = CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)
                ctx.addEllipse(in: dot)
                y += spacing
            }
            x += spacing
        }
        ctx.fillPath()
    }

    private func drawRuled(in ctx: CGContext, spacing: CGFloat, canvasRect: CGRect, color: UIColor, scale renderScale: CGFloat) {
        ctx.setStrokeColor(color.cgColor)
        ctx.setLineWidth(0.5 / renderScale)
        let startY = (canvasRect.minY / spacing).rounded(.down) * spacing
        var y = startY
        while y <= canvasRect.maxY {
            ctx.move(to: CGPoint(x: canvasRect.minX - spacing, y: y))
            ctx.addLine(to: CGPoint(x: canvasRect.maxX + spacing, y: y))
            y += spacing
        }
        ctx.strokePath()
    }
}

// MARK: - Committed Layer View (Spatial-Culled Cached Paths; Never Redrawn During Active Drag)

class CommittedLayerView: UIView {
    weak var model: DrawingModel?
    var offset: CGSize = .zero
    var scale: CGFloat = 1.0
    var renderOriginOffset: CGSize = .zero
    let pathCache = StrokePathCache()
    let fillPathCache = FillPathCache()
    let highlighterSnapshot = LiveHighlighterSnapshotCache()
    var incrementalPath = IncrementalStrokePath()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        backgroundColor = .clear
        isOpaque = false
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let effectiveOffset = CGSize(
            width: offset.width + renderOriginOffset.width,
            height: offset.height + renderOriginOffset.height
        )
        renderCommitted(
            in: ctx,
            rect: rect,
            offset: effectiveOffset,
            scale: scale,
            displayScale: contentScaleFactor,
            allowHighlighterSnapshot: true
        )
    }

    func renderCommitted(
        in ctx: CGContext,
        rect: CGRect,
        offset effectiveOffset: CGSize,
        scale renderScale: CGFloat,
        displayScale: CGFloat,
        allowHighlighterSnapshot: Bool
    ) {
        guard let model = model, renderScale > 0 else { return }

        let liveHighlighter: Stroke? = (model.currentStroke?.isHighlighter == true) ? model.currentStroke : nil
        if allowHighlighterSnapshot, let liveH = liveHighlighter {
            if highlighterSnapshot.drawWithSnapshot(
                in: ctx,
                viewSize: bounds.size,
                displayScale: displayScale,
                offset: effectiveOffset,
                scale: renderScale,
                model: model,
                liveHighlighter: liveH,
                pathCache: pathCache,
                fillPathCache: fillPathCache,
                incrementalPath: incrementalPath
            ) {
                return
            }
        } else if allowHighlighterSnapshot {
            highlighterSnapshot.invalidate()
        }

        let visibleCanvasRect = CGRect(
            x: (rect.minX - effectiveOffset.width) / renderScale,
            y: (rect.minY - effectiveOffset.height) / renderScale,
            width: rect.width / renderScale,
            height: rect.height / renderScale
        )

        ctx.saveGState()
        ctx.translateBy(x: effectiveOffset.width, y: effectiveOffset.height)
        ctx.scaleBy(x: renderScale, y: renderScale)

        if let pdf = model.pdfDocument {
            PDFCanvasRenderer.drawCommittedPDFScene(
                in: ctx,
                model: model,
                pdf: pdf,
                visibleCanvasRect: visibleCanvasRect,
                scale: renderScale,
                displayScale: displayScale,
                pathCache: pathCache
            )
            ctx.restoreGState()
            return
        }

        let shapeBg = StrokeRenderer.canvasBackgroundCGColor(
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper
        )
        model.spatialGrid.sync(with: model.strokes)
        let visibleIndices = model.spatialGrid.queryIndices(in: visibleCanvasRect)
        let visibleStrokes = visibleIndices.map { model.strokes[$0] }
        let isDark = model.appSettings.isDarkMode
        let eraserWidth = model.eraserSettings.size / renderScale
        let liveTF = model.liveTransformActive
        let skipShapes: Set<UUID>? = liveTF
            ? (model.liveTransformBoundConnectorIds.isEmpty
                ? model.selectedShapeIds
                : model.selectedShapeIds.union(model.liveTransformBoundConnectorIds))
            : nil

        StrokeRenderer.drawCanvasItemsInZOrder(
            in: ctx,
            strokes: visibleStrokes,
            placedImages: model.placedImages,
            fills: model.fills,
            shapes: model.shapes,
            textLabels: model.textLabels,
            penPresets: model.penPresets,
            sharpiePresets: model.sharpiePresets,
            highlighterPresets: model.highlighterPresets,
            fillPresets: model.fillPresets,
            shapePresets: model.shapePresets,
            textPresets: model.textPresets,
            isDarkMode: isDark,
            canvasBackgroundColor: shapeBg,
            visibleRect: visibleCanvasRect,
            imageLookup: { img in
                if let hit = model.imageCache[img.id] { return hit }
                if let decoded = ImageDecodeHelper.decodeForCanvas(img) {
                    model.imageCache[img.id] = decoded
                    return decoded
                }
                return nil
            },
            fillPathLookup: { fill in
                self.fillPathCache.entry(for: fill)?.cgPath
            },
            fillBoundsLookup: { fill in
                self.fillPathCache.entry(for: fill)?.bounds
            },
            pathLookup: { stroke in
                if stroke.id == liveHighlighter?.id {
                    return self.incrementalPath.path(for: stroke)
                }
                return self.pathCache.entry(for: stroke)?.cgPath
            },
            boundsLookup: { stroke in
                if stroke.id == liveHighlighter?.id {
                    return GeometryEngine.strokeBounds(stroke)
                }
                return self.pathCache.entry(for: stroke)?.bounds
            },
            skipTextId: model.isEditingText ? model.editingTextId : nil,
            skipStrokeIds: liveTF && !model.selectedStrokeIds.isEmpty ? model.selectedStrokeIds : nil,
            skipImageIds: liveTF && !model.selectedImageIds.isEmpty ? model.selectedImageIds : nil,
            skipFillIds: liveTF && !model.selectedFillIds.isEmpty ? model.selectedFillIds : nil,
            skipShapeIds: (skipShapes?.isEmpty == false) ? skipShapes : nil,
            skipTextIds: liveTF && !model.selectedTextIds.isEmpty ? model.selectedTextIds : nil,
            eraserWidthOverride: eraserWidth,
            extraLiveHighlighterStroke: liveHighlighter
        )
        pathCache.pruneIfNeeded(strokes: model.strokes)
        fillPathCache.pruneIfNeeded(fills: model.fills)

        ctx.restoreGState()
    }
}

// MARK: - Live Overlay View (Active Stroke + Lasso + Selection Only)

class LiveOverlayView: UIView {
    weak var model: DrawingModel?
    var offset: CGSize = .zero
    var scale: CGFloat = 1.0
    var renderOriginOffset: CGSize = .zero
    let incrementalPath = IncrementalStrokePath()
    weak var strokePathCache: StrokePathCache?
    weak var fillPathCache: FillPathCache?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        backgroundColor = .clear
        isOpaque = false
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext(), let model = model, scale > 0 else { return }

        let offset = CGSize(
            width: self.offset.width + renderOriginOffset.width,
            height: self.offset.height + renderOriginOffset.height
        )
        ctx.saveGState()
        ctx.translateBy(x: offset.width, y: offset.height)
        ctx.scaleBy(x: scale, y: scale)

        // Live GPU transform preview for active selection move / rotate (zero full-board array cloning)
        if model.liveTransformActive {
            let shapeBg = StrokeRenderer.canvasBackgroundCGColor(
                isDarkMode: model.appSettings.isDarkMode,
                isWarmPaper: model.appSettings.isWarmPaper
            )
            let boundConnectors = model.liveTransformedBoundConnectors()
            for conn in boundConnectors {
                StrokeRenderer.drawShape(conn, in: ctx, shapePresets: model.shapePresets, canvasBackgroundColor: shapeBg)
            }
            let selStrokes = model.selectedStrokeIds.isEmpty ? [] : model.strokes.filter { model.selectedStrokeIds.contains($0.id) }
            let selImages = model.selectedImageIds.isEmpty ? [] : model.placedImages.filter { model.selectedImageIds.contains($0.id) }
            let selFills = model.selectedFillIds.isEmpty ? [] : model.fills.filter { model.selectedFillIds.contains($0.id) }
            let selShapes = model.selectedShapeIds.isEmpty ? [] : model.shapes.filter { model.selectedShapeIds.contains($0.id) }
            let selTexts = model.selectedTextIds.isEmpty ? [] : model.textLabels.filter { model.selectedTextIds.contains($0.id) }

            ctx.saveGState()
            ctx.concatenate(model.liveSelectionTransform.cgAffineTransform)
            StrokeRenderer.drawCanvasItemsInZOrder(
                in: ctx,
                strokes: selStrokes,
                placedImages: selImages,
                fills: selFills,
                shapes: selShapes,
                textLabels: selTexts,
                penPresets: model.penPresets,
                sharpiePresets: model.sharpiePresets,
                highlighterPresets: model.highlighterPresets,
                fillPresets: model.fillPresets,
                shapePresets: model.shapePresets,
                textPresets: model.textPresets,
                isDarkMode: model.appSettings.isDarkMode,
                canvasBackgroundColor: shapeBg,
                imageLookup: { img in
                    if let hit = model.imageCache[img.id] { return hit }
                    if let decoded = ImageDecodeHelper.decodeForCanvas(img) {
                        model.imageCache[img.id] = decoded
                        return decoded
                    }
                    return nil
                },
                fillPathLookup: { self.fillPathCache?.entry(for: $0)?.cgPath },
                fillBoundsLookup: { self.fillPathCache?.entry(for: $0)?.bounds },
                pathLookup: { self.strokePathCache?.entry(for: $0)?.cgPath },
                boundsLookup: { self.strokePathCache?.entry(for: $0)?.bounds },
                skipTextId: model.isEditingText ? model.editingTextId : nil
            )
            ctx.restoreGState()
        }

        if model.currentStroke == nil {
            incrementalPath.reset()
        }
        if let current = model.currentStroke, !current.isHighlighter, let path = incrementalPath.path(for: current) {
            ctx.saveGState()
            if let pageRect = model.activePDFPageRect() {
                ctx.clip(to: pageRect)
            }
            let singleDot = GeometryEngine.singleDotCenter(for: current.points)
            if current.isEraser {
                let diameter = max(model.eraserSettings.size, 12)
                let trailAlpha: CGFloat = model.appSettings.isDarkMode ? 0.24 : 0.20
                let trailColor = UIColor.systemRed.withAlphaComponent(1.0).cgColor
                ctx.setAlpha(trailAlpha)
                ctx.beginTransparencyLayer(auxiliaryInfo: nil)
                ctx.setBlendMode(.normal)
                if let dot = singleDot {
                    let r = diameter / 2
                    ctx.setFillColor(trailColor)
                    ctx.fillEllipse(in: CGRect(x: dot.x - r, y: dot.y - r, width: diameter, height: diameter))
                } else {
                    ctx.setLineCap(.round)
                    ctx.setLineJoin(.round)
                    ctx.setStrokeColor(trailColor)
                    ctx.setLineWidth(diameter)
                    ctx.addPath(path)
                    ctx.strokePath()
                }
                ctx.endTransparencyLayer()
            } else {
                StrokeRenderer.drawStroke(
                    current,
                    in: ctx,
                    penPresets: model.penPresets,
                    sharpiePresets: model.sharpiePresets,
                    highlighterPresets: model.highlighterPresets,
                    isDarkMode: model.appSettings.isDarkMode,
                    cachedPath: path,
                    pdfPageAppearance: model.pdfDocument?.appearance
                )
            }
            ctx.restoreGState()
        }

        if let currentShape = model.currentShape {
            ctx.saveGState()
            if let pageRect = model.activePDFPageRect() {
                ctx.clip(to: pageRect)
            }
            let shapeBg: CGColor = {
                if let pdf = model.pdfDocument {
                    return PDFCanvasRenderer.pagePaperCGColor(for: pdf.appearance)
                }
                return StrokeRenderer.canvasBackgroundCGColor(
                    isDarkMode: model.appSettings.isDarkMode,
                    isWarmPaper: model.appSettings.isWarmPaper
                )
            }()
            StrokeRenderer.drawShape(currentShape, in: ctx, shapePresets: model.shapePresets, canvasBackgroundColor: shapeBg)
            ctx.restoreGState()
        }

        // Magnetic connector snap target highlight + anchor dots (iOS)
        if let snap = model.activeSnapTarget,
           let target = model.shapes.first(where: { $0.id == snap.shapeId }) {
            ctx.saveGState()
            let targetPath = target.makeCGPath()
            ctx.setStrokeColor(UIColor.systemBlue.withAlphaComponent(0.55).cgColor)
            ctx.setLineWidth(3 / scale)
            ctx.addPath(targetPath)
            ctx.strokePath()
            for anchor in ConnectorAnchor.edgeAnchors {
                let ap = target.anchorPoint(for: anchor)
                let isSnapped = anchor == snap.anchor
                let r: CGFloat = (isSnapped ? 7 : 4.5) / scale
                let dotRect = CGRect(x: ap.x - r, y: ap.y - r, width: r * 2, height: r * 2)
                if isSnapped {
                    let haloR: CGFloat = 12 / scale
                    let haloRect = CGRect(x: ap.x - haloR, y: ap.y - haloR, width: haloR * 2, height: haloR * 2)
                    ctx.setFillColor(UIColor.systemBlue.withAlphaComponent(0.22).cgColor)
                    ctx.fillEllipse(in: haloRect)
                }
                ctx.setFillColor(isSnapped ? UIColor.systemBlue.cgColor : UIColor.white.cgColor)
                ctx.fillEllipse(in: dotRect)
                ctx.setStrokeColor(isSnapped ? UIColor.white.cgColor : UIColor.systemBlue.cgColor)
                ctx.setLineWidth(1.8 / scale)
                ctx.strokeEllipse(in: dotRect)
            }
            ctx.restoreGState()
        }

        if model.fillDrawPoints.count >= 2 {
            let pts = model.fillDrawPoints
            let first = pts[0]
            let last = pts[pts.count - 1]
            let endDist = hypot(last.x - first.x, last.y - first.y)
            let isReadyToFill = model.fillSettings.autoCloseDrawnShape || endDist <= model.fillLoopCloseThreshold(scale: scale)

            ctx.saveGState()
            if pts.count >= 3 && isReadyToFill {
                let fillPath = CGMutablePath()
                fillPath.move(to: first)
                for p in pts.dropFirst() { fillPath.addLine(to: p) }
                fillPath.closeSubpath()
                ctx.addPath(fillPath)
                ctx.setFillColor(UIColor(model.fillColor).withAlphaComponent(model.fillSettings.opacity).cgColor)
                ctx.fillPath()
            }

            let strokePath = CGMutablePath()
            strokePath.move(to: first)
            for p in pts.dropFirst() { strokePath.addLine(to: p) }
            ctx.addPath(strokePath)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            if model.fillSettings.drawOutline {
                ctx.setStrokeColor(UIColor(model.penColor).cgColor)
                ctx.setLineWidth(model.penSettings.thickness)
                ctx.strokePath()
                if model.fillSettings.autoCloseDrawnShape && endDist > 4 / scale {
                    ctx.setStrokeColor(UIColor(model.penColor).withAlphaComponent(0.45).cgColor)
                    ctx.setLineWidth(max(1.2 / scale, model.penSettings.thickness * 0.7))
                    ctx.setLineDash(phase: 0, lengths: [5 / scale, 4 / scale])
                    ctx.beginPath()
                    ctx.move(to: last)
                    ctx.addLine(to: first)
                    ctx.strokePath()
                }
            } else {
                ctx.setStrokeColor(UIColor(model.fillColor).withAlphaComponent(0.75).cgColor)
                ctx.setLineWidth(1.5 / scale)
                ctx.setLineDash(phase: 0, lengths: [6 / scale, 4 / scale])
                ctx.strokePath()
            }
            ctx.restoreGState()
        }

        let mapSelectionPt: (CGPoint) -> CGPoint = model.liveTransformActive
            ? { model.liveSelectionTransform.apply(to: $0) }
            : { $0 }

        for img in model.placedImages where model.selectedImageIds.contains(img.id) {
            let corners = img.rotatedCorners().map(mapSelectionPt)
            guard corners.count == 4 else { continue }
            ctx.saveGState()
            let handleSize: CGFloat = 10 / scale
            for corner in corners {
                let handle = CGRect(x: corner.x - handleSize / 2, y: corner.y - handleSize / 2, width: handleSize, height: handleSize)
                ctx.setFillColor(UIColor.systemBlue.cgColor)
                ctx.fillEllipse(in: handle)
                ctx.setStrokeColor(UIColor.white.cgColor)
                ctx.setLineWidth(1.5 / scale)
                ctx.strokeEllipse(in: handle)
            }
            ctx.restoreGState()
        }

        for sh in model.shapes where model.selectedShapeIds.contains(sh.id) {
            let handles = sh.rotatedCorners().map(mapSelectionPt)
            ctx.saveGState()
            let handleSize: CGFloat = 10 / scale
            for (idx, pt) in handles.enumerated() {
                let isBound = sh.kind.isLineLike && ((idx == 0 && sh.startBinding != nil) || (idx == 1 && sh.endBinding != nil))
                let hs = isBound ? 12 / scale : handleSize
                let handle = CGRect(x: pt.x - hs / 2, y: pt.y - hs / 2, width: hs, height: hs)
                ctx.setFillColor(isBound ? UIColor.systemGreen.cgColor : UIColor.systemBlue.cgColor)
                ctx.fillEllipse(in: handle)
                ctx.setStrokeColor(UIColor.white.cgColor)
                ctx.setLineWidth(1.5 / scale)
                ctx.strokeEllipse(in: handle)
            }
            ctx.restoreGState()
        }

        // Quick-connect handles around a single selected 2D shape (iOS)
        let qcHandles = model.activeQuickConnectHandles(scale: scale)
        if !qcHandles.isEmpty {
            ctx.saveGState()
            let r: CGFloat = 7.5 / scale
            let plusArm: CGFloat = 3.2 / scale
            for qh in qcHandles {
                let hp = mapSelectionPt(qh.handlePoint)
                let circle = CGRect(x: hp.x - r, y: hp.y - r, width: r * 2, height: r * 2)
                ctx.setFillColor(UIColor.systemBlue.withAlphaComponent(0.18).cgColor)
                ctx.fillEllipse(in: circle)
                ctx.setStrokeColor(UIColor.systemBlue.withAlphaComponent(0.85).cgColor)
                ctx.setLineWidth(1.4 / scale)
                ctx.strokeEllipse(in: circle)
                ctx.beginPath()
                ctx.move(to: CGPoint(x: hp.x - plusArm, y: hp.y))
                ctx.addLine(to: CGPoint(x: hp.x + plusArm, y: hp.y))
                ctx.move(to: CGPoint(x: hp.x, y: hp.y - plusArm))
                ctx.addLine(to: CGPoint(x: hp.x, y: hp.y + plusArm))
                ctx.strokePath()
            }
            ctx.restoreGState()
        }

        // Phase 2/3/Pointer: Live rectangular marquee selection & drag-to-redact preview (dashed borders run in GPU CAShapeLayer)
        if let marquee = model.selectionMarqueeRect, marquee.width > 0.5 || marquee.height > 0.5 {
            ctx.saveGState()
            ctx.setFillColor(UIColor.systemBlue.withAlphaComponent(0.12).cgColor)
            ctx.fill(marquee)
            ctx.setStrokeColor(UIColor.systemBlue.withAlphaComponent(0.85).cgColor)
            ctx.setLineWidth(1.5 / scale)
            ctx.stroke(marquee)
            ctx.restoreGState()
        }

        if let drag = model.activePDFRedactionDrag, let pdf = model.pdfDocument {
            let pr = pdf.pageRect(at: drag.pageIndex)
            let nr = drag.normalizedRect
            let rect = CGRect(
                x: pr.minX + CGFloat(nr.x) * pr.width,
                y: pr.minY + CGFloat(nr.y) * pr.height,
                width: CGFloat(nr.width) * pr.width,
                height: CGFloat(nr.height) * pr.height
            )
            ctx.saveGState()
            ctx.setFillColor(UIColor.black.withAlphaComponent(0.72).cgColor)
            ctx.fill(rect)
            ctx.setStrokeColor(UIColor.systemRed.cgColor)
            ctx.setLineWidth(2 / scale)
            ctx.setLineDash(phase: 0, lengths: [6 / scale, 4 / scale])
            ctx.stroke(rect)
            ctx.restoreGState()
        }

        if model.currentTool.isSelectionTool, let geom = model.rotationHandleGeometry(scale: scale) {
            drawRotationHandle(geom, model: model, in: ctx)
        }

        ctx.restoreGState()
    }

    private func drawRotationHandle(_ geom: DrawingModel.RotationHandleGeometry, model: DrawingModel, in ctx: CGContext) {
        let accent: UIColor = (model.isRotating && model.isRotationSnapped) ? .systemOrange : .systemBlue

        ctx.saveGState()
        // Stem connecting selection edge to rotation knob
        ctx.setStrokeColor(accent.cgColor)
        ctx.setLineWidth(1.6 / scale)
        ctx.setLineCap(.round)
        ctx.beginPath()
        ctx.move(to: geom.stemStart)
        ctx.addLine(to: geom.handleCenter)
        ctx.strokePath()

        // Circular rotation knob
        let radius: CGFloat = (model.isRotating ? 10.5 : 9.0) / scale
        let knobRect = CGRect(
            x: geom.handleCenter.x - radius,
            y: geom.handleCenter.y - radius,
            width: radius * 2,
            height: radius * 2
        )
        let knobFill: UIColor = model.isRotating
            ? accent
            : (model.appSettings.isDarkMode ? UIColor(white: 0.14, alpha: 1) : .white)
        ctx.setFillColor(knobFill.cgColor)
        ctx.fillEllipse(in: knobRect)
        ctx.setStrokeColor(accent.cgColor)
        ctx.setLineWidth(1.8 / scale)
        ctx.strokeEllipse(in: knobRect)

        // Small circular arrow glyph inside the knob
        let iconColor: UIColor = model.isRotating ? .white : accent
        let arcR = radius * 0.46
        ctx.setStrokeColor(iconColor.cgColor)
        ctx.setLineWidth(1.4 / scale)
        ctx.beginPath()
        ctx.addArc(center: geom.handleCenter, radius: arcR, startAngle: -.pi * 0.75, endAngle: .pi * 0.55, clockwise: false)
        ctx.strokePath()
        let tipAngle: CGFloat = .pi * 0.55
        let tip = CGPoint(
            x: geom.handleCenter.x + cos(tipAngle) * arcR,
            y: geom.handleCenter.y + sin(tipAngle) * arcR
        )
        let arrowLen = 2.8 / scale
        ctx.beginPath()
        ctx.move(to: CGPoint(x: tip.x + arrowLen, y: tip.y - arrowLen * 0.6))
        ctx.addLine(to: tip)
        ctx.addLine(to: CGPoint(x: tip.x + arrowLen * 0.4, y: tip.y + arrowLen))
        ctx.strokePath()

        // Live angle readout pill while actively rotating
        if model.isRotating {
            let dx = geom.handleCenter.x - geom.stemStart.x
            let dy = geom.handleCenter.y - geom.stemStart.y
            let len = max(hypot(dx, dy), 0.001)
            let ux = dx / len
            let uy = dy / len
            let badgeCanvas = CGPoint(
                x: geom.handleCenter.x + ux * (26 / scale),
                y: geom.handleCenter.y + uy * (26 / scale)
            )
            ctx.saveGState()
            ctx.translateBy(x: badgeCanvas.x, y: badgeCanvas.y)
            ctx.scaleBy(x: 1 / scale, y: 1 / scale)
            let text = model.activeRotationLabel as NSString
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold),
                .foregroundColor: UIColor.white,
            ]
            let textSize = text.size(withAttributes: attrs)
            let padX: CGFloat = 7
            let padY: CGFloat = 3
            let pillRect = CGRect(
                x: -(textSize.width / 2 + padX),
                y: -(textSize.height / 2 + padY),
                width: textSize.width + padX * 2,
                height: textSize.height + padY * 2
            )
            let pillPath = UIBezierPath(roundedRect: pillRect, cornerRadius: pillRect.height / 2)
            let pillColor: UIColor = model.isRotationSnapped ? .systemOrange : UIColor.black.withAlphaComponent(0.78)
            ctx.setFillColor(pillColor.cgColor)
            ctx.addPath(pillPath.cgPath)
            ctx.fillPath()
            UIGraphicsPushContext(ctx)
            text.draw(at: CGPoint(x: -textSize.width / 2, y: -textSize.height / 2), withAttributes: attrs)
            UIGraphicsPopContext()
            ctx.restoreGState()
        }
        ctx.restoreGState()
    }
}

// MARK: - Canvas Container View

class DrawingCanvasView: UIView {
    weak var model: DrawingModel? {
        didSet {
            committedLayer.model = model
            liveOverlay.model = model
            gridView.model = model
        }
    }
    var onBeginDraw: (() -> Void)?
    var lastTouchPoint: CGPoint = .zero
    private var marqueeStartPoint: CGPoint? = nil
    var lastSelectTap: Date = .distantPast
    var lastEmptyTap: Date = .distantPast
    var lastTextTap: Date = .distantPast
    var lastTextTapId: UUID? = nil
    private enum DraggingPDFOverlay {
        case loupe(id: String, pageIndex: Int, offsetNorm: CGPoint)
        case redaction(id: String, pageIndex: Int, offsetNorm: CGPoint)
    }
    private var draggingPDFOverlay: DraggingPDFOverlay? = nil
    private var pdfTextSelectionDrag: (pageIndex: Int, startNorm: CGPoint)? = nil

    private var offset: CGSize = .zero {
        didSet {
            if isInteractivePanActive {
                positionInlineTextEditor()
                syncEraserPointerAfterViewportChange()
                reportViewport(isInteractivePan: true)
            } else {
                gridView.offset = offset
                committedLayer.offset = offset
                liveOverlay.offset = offset
                positionInlineTextEditor()
                syncDashAnimationState()
                syncEraserPointerAfterViewportChange()
                reportViewport(isInteractivePan: isGestureViewportActive)
            }
        }
    }
    private var scale: CGFloat = 1.0 {
        didSet {
            if isInteractivePanActive {
                if abs((model?.zoomDisplayScale ?? 1.0) - scale) > 0.005 {
                    model?.zoomDisplayScale = scale
                }
                positionInlineTextEditor()
                syncEraserPointerAfterViewportChange()
                reportViewport(isInteractivePan: true)
            } else {
                gridView.scale = scale
                committedLayer.scale = scale
                liveOverlay.scale = scale
                if abs((model?.zoomDisplayScale ?? 1.0) - scale) > 0.005 {
                    model?.zoomDisplayScale = scale
                }
                positionInlineTextEditor()
                syncDashAnimationState()
                syncEraserPointerAfterViewportChange()
                reportViewport(isInteractivePan: isGestureViewportActive)
            }
        }
    }

    private var sceneAnimLink: CADisplayLink?
    private var sceneAnimStart: CFTimeInterval = 0
    private var sceneAnimFromOffset: CGSize = .zero
    private var sceneAnimToOffset: CGSize = .zero
    private var sceneAnimFromScale: CGFloat = 1.0
    private var sceneAnimToScale: CGFloat = 1.0
    private var pendingDefaultSceneCaptureScheduled = false

    // Granular layer dirty fingerprints so `refresh()` only invalidates layers whose own inputs changed.
    private struct GridDirtyFingerprint: Equatable {
        let isDarkMode: Bool
        let isWarmPaper: Bool
        let canvasBackground: CanvasBackground
        let canvasBackgroundSize: Double
        let isPDFMode: Bool
        let offsetWidth: CGFloat
        let offsetHeight: CGFloat
        let scale: CGFloat
        let boundsWidth: CGFloat
        let boundsHeight: CGFloat
    }
    private struct CommittedDirtyFingerprint: Equatable {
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
        let offsetWidth: CGFloat
        let offsetHeight: CGFloat
        let scale: CGFloat
        let boundsWidth: CGFloat
        let boundsHeight: CGFloat
    }
    private struct OverlayDirtyFingerprint: Equatable {
        let selectionBoundaryCount: Int
        let selectionLassoCount: Int
        let selectedStrokeCount: Int
        let selectedImageCount: Int
        let selectedFillCount: Int
        let selectedShapeCount: Int
        let selectedTextCount: Int
        let currentShape: CanvasShape?
        let activeSnapTarget: ConnectorSnapTarget?
        let isQuickConnecting: Bool
        let isRotating: Bool
        let isRotationSnapped: Bool
        let selectionRotationAngleBits: UInt64
        let liveTransformActive: Bool
        let liveSelectionTransform: DrawingModel.LiveSelectionTransform
        let hasCurrentStroke: Bool
        let isEditingText: Bool
        let editingTextId: UUID?
        let selectedPDFRedactionId: String?
        let selectedPDFLoupeId: String?
        let activePDFRedactionDrag: PDFRedactionDraft?
        let offsetWidth: CGFloat
        let offsetHeight: CGFloat
        let scale: CGFloat
        let boundsWidth: CGFloat
        let boundsHeight: CGFloat
    }
    private var lastGridFingerprint: GridDirtyFingerprint?
    private var lastCommittedFingerprint: CommittedDirtyFingerprint?
    private var lastOverlayFingerprint: OverlayDirtyFingerprint?

    private var hasVisibleLiveOverlayContent: Bool {
        guard let model else { return false }
        return (model.currentStroke != nil && model.currentStroke?.isHighlighter == false)
            || model.currentShape != nil
            || model.activeSnapTarget != nil
            || model.liveTransformActive
            || !model.fillDrawPoints.isEmpty
            || !model.selectedImageIds.isEmpty
            || !model.selectedShapeIds.isEmpty
            || (model.currentTool.isSelectionTool && model.hasSelectedItems)
            || model.selectionMarqueeRect != nil
            || model.activePDFRedactionDrag != nil
    }

    private func reportViewport(isInteractivePan: Bool = false) {
        guard let model, bounds.width > 0, bounds.height > 0 else { return }
        let safeScale = max(scale, 0.01)
        model.currentViewportCenter = CGPoint(
            x: (bounds.width / 2 - offset.width) / safeScale,
            y: (bounds.height / 2 - offset.height) / safeScale
        )
        model.currentViewportOffset = offset
        model.currentViewportScale = safeScale
        if !isInteractivePan {
            model.recordCurrentViewportLocation(immediate: false)
        }
        if model.hasSelectedItems || model.activePDFTextSelection != nil {
            if isInteractivePan {
                let now = CACurrentMediaTime()
                if now - lastOverlayRevBumpTime >= 0.016 {
                    lastOverlayRevBumpTime = now
                    model.imageOverlayRevision &+= 1
                }
            } else {
                lastOverlayRevBumpTime = CACurrentMediaTime()
                model.imageOverlayRevision &+= 1
            }
        }
        if model.needsDefaultSceneCapture, window != nil, !pendingDefaultSceneCaptureScheduled {
            pendingDefaultSceneCaptureScheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.pendingDefaultSceneCaptureScheduled = false
                guard let model = self.model,
                      self.window != nil,
                      self.bounds.width > 0,
                      self.bounds.height > 0 else { return }
                let settledScale = max(self.scale, 0.01)
                model.currentViewportCenter = CGPoint(
                    x: (self.bounds.width / 2 - self.offset.width) / settledScale,
                    y: (self.bounds.height / 2 - self.offset.height) / settledScale
                )
                model.currentViewportScale = settledScale
                model.captureDefaultSceneIfNeeded()
            }
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            reportViewport()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let sizeChanged = abs(bounds.size.width - lastPDFLayoutSize.width) > 0.5
            || abs(bounds.size.height - lastPDFLayoutSize.height) > 0.5
        if sizeChanged && isInteractivePanActive {
            endInteractivePan(redraw: false)
        }
        antsLayers.updateFrames(bounds)
        if let model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 {
            lastPDFLayoutSize = bounds.size
            if model.needsPDFFit {
                model.needsPDFFit = false
                let overrideLock = model.needsInitialPDFFitOverrideLock
                model.needsInitialPDFFitOverrideLock = false
                if let saved = model.pendingInitialPDFLocation {
                    model.pendingInitialPDFLocation = nil
                    let restored = saved.restoredPDFViewport(
                        for: pdf,
                        viewportSize: bounds.size,
                        fallbackZoomMode: model.pdfZoomMode
                    )
                    model.currentPDFPageIndex = restored.pageIndex
                    model.pdfZoomMode = restored.zoomMode
                    scale = restored.scale
                    offset = restored.offset
                } else if model.isPDFZoomLocked && !overrideLock {
                    let target = pdf.viewportForPage(
                        model.currentPDFPageIndex,
                        scale: scale,
                        viewportSize: bounds.size,
                        lockScale: true
                    )
                    offset = target.offset
                } else {
                    let target = pdf.viewport(
                        for: model.pdfZoomMode,
                        pageIndex: model.currentPDFPageIndex,
                        viewportSize: bounds.size
                    )
                    scale = target.scale
                    offset = target.offset
                }
                model.canRecordLastLocation = true
                markGridNeedsDisplay()
                committedLayer.setNeedsDisplay()
                markLiveOverlayNeedsDisplay()
            } else if sizeChanged && model.pdfZoomMode != .free && !model.isPDFZoomLocked {
                let target = pdf.viewport(
                    for: model.pdfZoomMode,
                    pageIndex: model.currentPDFPageIndex,
                    viewportSize: bounds.size,
                    currentOffset: offset,
                    currentScale: scale
                )
                scale = target.scale
                offset = target.offset
                markGridNeedsDisplay()
                committedLayer.setNeedsDisplay()
                markLiveOverlayNeedsDisplay()
            } else {
                applyPDFClampIfNeeded()
            }
        } else if let model, model.pdfDocument == nil, bounds.width > 0, bounds.height > 0 {
            lastPDFLayoutSize = bounds.size
            applyInitialCanvasLocationIfNeeded()
        }
        reportViewport(isInteractivePan: isInteractivePanActive)
    }

    private func applyInitialCanvasLocationIfNeeded() {
        guard let model, model.pdfDocument == nil, bounds.width > 0, bounds.height > 0 else { return }
        if let saved = model.pendingInitialCanvasLocation,
           let cx = saved.centerX, cx.isFinite,
           let cy = saved.centerY, cy.isFinite,
           let sc = saved.scale, sc.isFinite, sc > 0.05 {
            model.pendingInitialCanvasLocation = nil
            stopSceneAnimation()
            let s = min(max(CGFloat(sc), 0.15), 5.0)
            scale = s
            offset = CGSize(
                width: bounds.width / 2 - CGFloat(cx) * s,
                height: bounds.height / 2 - CGFloat(cy) * s
            )
            model.canRecordLastLocation = true
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
        } else if !model.needsRecenter && model.pendingSceneNavigation == nil {
            model.canRecordLastLocation = true
        }
    }

    private func syncCurrentPDFPageImmediately() {
        guard let model, let pdf = model.pdfDocument,
              pdf.scrollMode != .singlePage,
              bounds.width > 0, bounds.height > 0 else { return }
        let safeScale = max(scale, 0.01)
        let visibleRect = CGRect(
            x: -offset.width / safeScale,
            y: -offset.height / safeScale,
            width: bounds.width / safeScale,
            height: bounds.height / safeScale
        )
        let active = pdf.activePageIndex(inVisibleRect: visibleRect)
        if model.currentPDFPageIndex != active {
            model.currentPDFPageIndex = active
        }
        lastPDFPageSyncTime = CACurrentMediaTime()
    }

    private func applyPDFClampIfNeeded(updateCurrentPage: Bool = true) {
        guard let model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 else { return }
        let locked = model.isPDFZoomLocked
        let clamped = pdf.clampedViewport(
            offset: offset,
            scale: scale,
            viewportSize: bounds.size,
            currentPageIndex: model.currentPDFPageIndex,
            lockScale: locked
        )
        if !locked && abs(clamped.scale - scale) > 0.0001 {
            scale = clamped.scale
        }
        if abs(clamped.offset.width - offset.width) > 0.01 || abs(clamped.offset.height - offset.height) > 0.01 {
            offset = clamped.offset
        }
        if updateCurrentPage && pdf.scrollMode != .singlePage && sceneAnimLink == nil {
            syncCurrentPDFPageImmediately()
        }
    }

    private func animateToViewport(offset targetOffset: CGSize, scale targetScale: CGFloat) {
        stopSceneAnimation()
        endInteractivePan(redraw: false)
        guard window != nil else {
            scale = targetScale
            offset = targetOffset
            return
        }
        sceneAnimFromOffset = offset
        sceneAnimToOffset = targetOffset
        sceneAnimFromScale = scale
        sceneAnimToScale = targetScale
        sceneAnimStart = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(stepSceneAnimation(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        sceneAnimLink = link
    }

    private let gridView = CanvasGridView()
    private let committedLayer = CommittedLayerView()
    private let liveOverlay = LiveOverlayView()
    private lazy var inlineTextView: InlineCanvasUITextView = {
        let tv = InlineCanvasUITextView()
        tv.backgroundColor = .clear
        tv.isScrollEnabled = false
        tv.autocorrectionType = .no
        tv.smartQuotesType = .no
        tv.smartDashesType = .no
        tv.textContainerInset = UIEdgeInsets(top: 2, left: 4, bottom: 2, right: 4)
        tv.textContainer.lineFragmentPadding = 0
        tv.layer.cornerRadius = 4
        tv.layer.borderWidth = 1.25
        tv.layer.borderColor = UIColor.systemBlue.withAlphaComponent(0.7).cgColor
        tv.isHidden = true
        tv.delegate = self
        tv.onCommit = { [weak self] in
            guard let self, let model = self.model, model.isEditingText else { return }
            model.editingTextDraft = self.inlineTextView.text ?? ""
            model.commitTextEditing()
            self.syncInlineTextEditor()
            self.committedLayer.setNeedsDisplay()
            self.markLiveOverlayNeedsDisplay()
        }
        tv.onCancel = { [weak self] in
            guard let self, let model = self.model, model.isEditingText else { return }
            model.cancelTextEditing()
            self.syncInlineTextEditor()
            self.committedLayer.setNeedsDisplay()
            self.markLiveOverlayNeedsDisplay()
        }
        return tv
    }()
    private var lastPDFLayoutSize: CGSize = .zero
    private var lastTextSelectionRevision: Int = -1
    private var lastRichCommandId: Int = -1
    private var lastRichBaseFontSize: CGFloat = 0
    private var lastRichBaseColor: UIColor? = nil
    private var lastRichBaseBold: Bool = false
    private let antsLayers = MarchingAntsLayerGroup()
    var isAppSceneActive: Bool = true {
        didSet {
            if oldValue != isAppSceneActive {
                syncDashAnimationState()
            }
        }
    }
    private var lastDirtyStrokePointCount: Int = 0
    nonisolated(unsafe) private var trimCachesObserver: NSObjectProtocol?

    private let eraserPointerOuterLayer: CAShapeLayer = {
        let layer = CAShapeLayer()
        layer.fillColor = nil
        return layer
    }()
    private let eraserPointerInnerLayer: CAShapeLayer = {
        let layer = CAShapeLayer()
        return layer
    }()
    private let hoverIndicatorLayer: CALayer = {
        let layer = CALayer()
        layer.isHidden = true
        return layer
    }()
    private let toolShadowController = ToolPointerShadowLayerController()
    private var isTouchActive: Bool = false
    private var hasUsedPencil: Bool = false
    private var isPencilActive: Bool = false
    private var isPencilHovering: Bool = false
    private var lastPencilEndTime: CFTimeInterval = 0
    private var fingerPanStartTime: CFTimeInterval = 0
    private var fingerPanStartOffset: CGSize = .zero
    private var fingerPanMovedPastDeadzone: Bool = false
    private var inertiaLink: CADisplayLink?
    private var inertiaVelocity: CGPoint = .zero
    private var inertiaLastTime: CFTimeInterval = 0
    private var isInteractivePanActive: Bool = false
    private var isGestureViewportActive: Bool = false
    private var panAnchorOffset: CGSize = .zero
    private var panAnchorScale: CGFloat = 1.0
    private var panOverscanLayout: PanOverscanLayout? = nil
    private let panSnapshotCache = OverscanPanSnapshotCache()
    private let panSceneLayer: CALayer = {
        let l = CALayer()
        l.contentsGravity = .resize
        l.isOpaque = true
        l.isHidden = true
        l.allowsEdgeAntialiasing = false
        return l
    }()
    private var isPinchZooming: Bool = false
    private var lastPinchZoomTime: CFTimeInterval = 0
    private var panIdleSettleWork: DispatchWorkItem? = nil
    private var panVelocityTracker = PanVelocityTracker()
    private var lastOverlayRevBumpTime: CFTimeInterval = 0
    private var lastPDFPageSyncTime: CFTimeInterval = 0
    private var pdfPageSyncSettleWork: DispatchWorkItem?
    private var shapeHoldWorkItem: DispatchWorkItem?
    private var shapeHoldAnchor: CGPoint = .zero

    private lazy var twoFingerTapGesture: UITapGestureRecognizer = {
        let g = UITapGestureRecognizer(target: self, action: #selector(handleTwoFingerTap))
        g.numberOfTouchesRequired = 2
        g.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        return g
    }()

    private lazy var threeFingerTapGesture: UITapGestureRecognizer = {
        let g = UITapGestureRecognizer(target: self, action: #selector(handleThreeFingerTap))
        g.numberOfTouchesRequired = 3
        g.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        return g
    }()

    private var pinchCumulativeScale: CGFloat = 1.0
    private var pinchDidExceedZoomThreshold: Bool = false

    private lazy var pinchGesture: UIPinchGestureRecognizer = {
        let g = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
        g.allowedTouchTypes = [
            NSNumber(value: UITouch.TouchType.direct.rawValue),
            NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)
        ]
        g.delegate = self
        return g
    }()

    private lazy var panGesture: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        g.minimumNumberOfTouches = 2
        g.maximumNumberOfTouches = 2
        g.allowedTouchTypes = [
            NSNumber(value: UITouch.TouchType.direct.rawValue),
            NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)
        ]
        g.delegate = self
        return g
    }()

    /// Single-finger pan gesture active when drawing with Apple Pencil (or when Pencil Only is on).
    private lazy var fingerPanGesture: UIPanGestureRecognizer = {
        let g = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        g.minimumNumberOfTouches = 1
        g.maximumNumberOfTouches = 1
        g.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        g.delegate = self
        return g
    }()

    override init(frame: CGRect) {
        super.init(frame: frame)
        setup()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setup()
    }

    deinit {
        if let observer = trimCachesObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        stopSceneAnimation()
        panIdleSettleWork?.cancel()
        panIdleSettleWork = nil
        shapeHoldWorkItem?.cancel()
    }

    override func willMove(toWindow newWindow: UIWindow?) {
        super.willMove(toWindow: newWindow)
        if newWindow == nil {
            panIdleSettleWork?.cancel()
            panIdleSettleWork = nil
            endInteractivePan(redraw: false)
            model?.flushLastLocations()
            antsLayers.stopAnimations()
            stopSceneAnimation()
            shapeHoldWorkItem?.cancel()
        } else {
            syncDashAnimationState()
        }
    }

    private func syncCanvasBackgroundColor() {
        isOpaque = true
        guard let model else {
            backgroundColor = .white
            return
        }
        if model.isPDFMode {
            backgroundColor = UIColor(cgColor: PDFCanvasRenderer.deskBackdropCGColor(isDarkMode: model.appSettings.isDarkMode))
        } else if model.appSettings.isDarkMode {
            backgroundColor = .black
        } else if model.appSettings.isWarmPaper {
            backgroundColor = UIColor(red: 250/255, green: 245/255, blue: 235/255, alpha: 1)
        } else {
            backgroundColor = .white
        }
    }

    private func markGridNeedsDisplay() {
        syncCanvasBackgroundColor()
        let needsGridBitmap = model.map { !$0.isPDFMode && $0.appSettings.canvasBackground != .none } ?? false
        if needsGridBitmap {
            gridView.isHidden = false
            gridView.setNeedsDisplay()
        } else {
            gridView.isHidden = true
            gridView.layer.contents = nil
        }
    }

    private func markLiveOverlayNeedsDisplay() {
        syncDashAnimationState()
        if hasVisibleLiveOverlayContent {
            liveOverlay.isHidden = false
            liveOverlay.setNeedsDisplay()
        } else {
            lastDirtyStrokePointCount = 0
            liveOverlay.isHidden = true
            liveOverlay.layer.contents = nil
        }
    }

    private func invalidateLiveStrokeDirtyRect(for stroke: Stroke) {
        let pts = stroke.points
        guard !pts.isEmpty else { return }
        if lastDirtyStrokePointCount <= 0 || lastDirtyStrokePointCount > pts.count || pts.count <= 3 {
            lastDirtyStrokePointCount = pts.count
            liveOverlay.isHidden = false
            liveOverlay.setNeedsDisplay()
            return
        }
        let startIdx = max(0, lastDirtyStrokePointCount - 4)
        var minX = pts[startIdx].x
        var maxX = minX
        var minY = pts[startIdx].y
        var maxY = minY
        for i in startIdx..<pts.count {
            let p = pts[i]
            if p.x < minX { minX = p.x }
            if p.x > maxX { maxX = p.x }
            if p.y < minY { minY = p.y }
            if p.y > maxY { maxY = p.y }
        }
        lastDirtyStrokePointCount = pts.count

        let safeScale = max(scale, 0.01)
        let canvasStrokeWidth: CGFloat
        if stroke.isEraser {
            canvasStrokeWidth = max(model?.eraserSettings.size ?? 24, 12)
        } else if stroke.isSharpie {
            canvasStrokeWidth = max(stroke.lineWidth * 3.2, stroke.lineWidth + 6)
        } else {
            canvasStrokeWidth = stroke.lineWidth
        }
        let padCanvas = max(canvasStrokeWidth, 12 / safeScale) + 6 / safeScale
        let canvasDirty = CGRect(
            x: minX - padCanvas,
            y: minY - padCanvas,
            width: (maxX - minX) + padCanvas * 2,
            height: (maxY - minY) + padCanvas * 2
        )
        let viewDirty = CGRect(
            x: canvasDirty.minX * safeScale + offset.width,
            y: canvasDirty.minY * safeScale + offset.height,
            width: canvasDirty.width * safeScale,
            height: canvasDirty.height * safeScale
        ).insetBy(dx: -4, dy: -4).intersection(liveOverlay.bounds)

        liveOverlay.isHidden = false
        if viewDirty.isNull || viewDirty.isEmpty {
            liveOverlay.setNeedsDisplay()
        } else {
            liveOverlay.setNeedsDisplay(viewDirty)
        }
    }

    private func syncDashAnimationState() {
        guard let model = model else {
            antsLayers.update(paths: MarchingAntsPaths(primary: nil, lasso: nil, pdfOverlay: nil), animate: false)
            return
        }
        let targetOffset = isInteractivePanActive ? panAnchorOffset : offset
        let targetScale = isInteractivePanActive ? panAnchorScale : scale
        let paths = MarchingAntsPathBuilder.build(model: model, offset: targetOffset, scale: targetScale)
        let canAnimate = (window != nil) && isAppSceneActive
        antsLayers.updateFrames(bounds)
        antsLayers.update(paths: paths, animate: canAnimate)
    }

    private func shouldUseInteractivePanSnapshot(for model: DrawingModel) -> Bool {
        if model.isPDFMode {
            return true
        }
        let safeScale = max(scale, 0.01)
        let visibleCanvasRect = CGRect(
            x: -offset.width / safeScale,
            y: -offset.height / safeScale,
            width: bounds.width / safeScale,
            height: bounds.height / safeScale
        )
        model.spatialGrid.sync(with: model.strokes)
        let visibleStrokeCount = model.spatialGrid.queryIndices(in: visibleCanvasRect).count
        return PanOverscanLayout.shouldUseSnapshot(
            visibleStrokeCount: visibleStrokeCount,
            shapeCount: model.shapes.count,
            fillCount: model.fills.count,
            imageCount: model.placedImages.count,
            textCount: model.textLabels.count,
            isPDFMode: model.isPDFMode
        )
    }

    private func updateInteractiveViewportLayer() {
        panIdleSettleWork?.cancel()
        panIdleSettleWork = nil
        isGestureViewportActive = true
        guard let model = model,
              bounds.width > 0, bounds.height > 0,
              !model.isEditingText else {
            if isInteractivePanActive {
                endInteractivePan(redraw: false)
            }
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            if hasVisibleLiveOverlayContent { markLiveOverlayNeedsDisplay() }
            return
        }

        // Light/medium non-PDF boards stay 100% razor-sharp via live vector rendering.
        if !shouldUseInteractivePanSnapshot(for: model) {
            if isInteractivePanActive {
                endInteractivePan(redraw: true)
                isGestureViewportActive = true
            }
            gridView.offset = offset
            gridView.scale = scale
            committedLayer.offset = offset
            committedLayer.scale = scale
            liveOverlay.offset = offset
            liveOverlay.scale = scale
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            if hasVisibleLiveOverlayContent { markLiveOverlayNeedsDisplay() }
            syncDashAnimationState()
            return
        }

        // Normalize `scale` in the snapshot key so smooth pinch-zooming inside [0.65x, 1.25x]
        // reuses the cached GPU overscan snapshot without re-rasterizing every frame.
        let signature = OverscanPanSnapshotCache.Signature(
            committedRevision: model.committedRevision,
            pdfRenderRevision: model.pdfRenderRevision,
            currentPDFPageIndex: model.currentPDFPageIndex,
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            isEditingText: model.isEditingText,
            editingTextId: model.editingTextId,
            isPDFMode: model.isPDFMode,
            pdfScrollMode: model.pdfDocument?.scrollMode,
            pdfAppearance: model.pdfDocument?.appearance,
            liveTransformActive: model.liveTransformActive,
            scale: 1.0,
            viewSize: bounds.size,
            displayScale: contentScaleFactor
        )

        guard let resolved = panSnapshotCache.resolveViewportSnapshot(
            signature: signature,
            currentOffset: offset,
            currentScale: scale,
            viewSize: bounds.size,
            displayScale: contentScaleFactor,
            render: { [weak self] offCtx, snapOffset, snapSize, snapScale in
                guard let self else { return }
                UIGraphicsPushContext(offCtx)
                defer { UIGraphicsPopContext() }
                let snapRect = CGRect(origin: .zero, size: snapSize)
                self.gridView.renderBackground(
                    in: offCtx,
                    rect: snapRect,
                    offset: snapOffset,
                    scale: snapScale,
                    displayScale: self.contentScaleFactor
                )
                self.committedLayer.renderCommitted(
                    in: offCtx,
                    rect: snapRect,
                    offset: snapOffset,
                    scale: snapScale,
                    displayScale: self.contentScaleFactor,
                    allowHighlighterSnapshot: false
                )
            }
        ) else {
            if isInteractivePanActive {
                endInteractivePan(redraw: false)
            }
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            if hasVisibleLiveOverlayContent { markLiveOverlayNeedsDisplay() }
            return
        }

        let exactW = CGFloat(resolved.layout.pixelWidth) / resolved.layout.effectiveScale
        let exactH = CGFloat(resolved.layout.pixelHeight) / resolved.layout.effectiveScale
        let sceneCenter = CGPoint(
            x: -resolved.layout.marginX + exactW * 0.5,
            y: -resolved.layout.marginY + exactH * 0.5
        )
        let sceneTF = ViewportZoomMath.layerTransform(
            anchorOffset: resolved.anchorOffset,
            anchorScale: resolved.anchorScale,
            currentOffset: offset,
            currentScale: scale,
            viewSize: bounds.size,
            anchorCenter: sceneCenter,
            displayScale: contentScaleFactor
        )
        let overlayTF = ViewportZoomMath.layerTransform(
            anchorOffset: resolved.anchorOffset,
            anchorScale: resolved.anchorScale,
            currentOffset: offset,
            currentScale: scale,
            viewSize: bounds.size,
            displayScale: contentScaleFactor
        )

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if !isInteractivePanActive || resolved.didRerender {
            isInteractivePanActive = true
            panAnchorOffset = resolved.anchorOffset
            panAnchorScale = resolved.anchorScale
            panOverscanLayout = resolved.layout

            // Reset transform before assigning bounds/position so texture maps 1:1 to texels.
            panSceneLayer.transform = CATransform3DIdentity
            panSceneLayer.bounds = CGRect(x: 0, y: 0, width: exactW, height: exactH)
            panSceneLayer.position = sceneCenter
            panSceneLayer.contents = resolved.image
            panSceneLayer.contentsScale = resolved.layout.effectiveScale
            panSceneLayer.isHidden = false

            gridView.isHidden = true
            committedLayer.isHidden = true

            liveOverlay.offset = panAnchorOffset
            liveOverlay.scale = panAnchorScale
            if hasVisibleLiveOverlayContent {
                markLiveOverlayNeedsDisplay()
            }
            syncDashAnimationState()

            lastGridFingerprint = GridDirtyFingerprint(
                isDarkMode: model.appSettings.isDarkMode,
                isWarmPaper: model.appSettings.isWarmPaper,
                canvasBackground: model.appSettings.canvasBackground,
                canvasBackgroundSize: model.appSettings.canvasBackgroundSize,
                isPDFMode: model.isPDFMode,
                offsetWidth: panAnchorOffset.width,
                offsetHeight: panAnchorOffset.height,
                scale: panAnchorScale,
                boundsWidth: bounds.width,
                boundsHeight: bounds.height
            )
            lastCommittedFingerprint = CommittedDirtyFingerprint(
                committedRevision: model.committedRevision,
                pdfRenderRevision: model.pdfRenderRevision,
                currentPDFPageIndex: model.currentPDFPageIndex,
                isDarkMode: model.appSettings.isDarkMode,
                isWarmPaper: model.appSettings.isWarmPaper,
                isEditingText: model.isEditingText,
                editingTextId: model.editingTextId,
                isPDFMode: model.isPDFMode,
                pdfScrollMode: model.pdfDocument?.scrollMode,
                pdfAppearance: model.pdfDocument?.appearance,
                liveTransformActive: model.liveTransformActive,
                offsetWidth: panAnchorOffset.width,
                offsetHeight: panAnchorOffset.height,
                scale: panAnchorScale,
                boundsWidth: bounds.width,
                boundsHeight: bounds.height
            )
        }

        panSceneLayer.transform = sceneTF
        liveOverlay.layer.transform = hasVisibleLiveOverlayContent ? overlayTF : CATransform3DIdentity
        antsLayers.setTransform(overlayTF)
        CATransaction.commit()
    }

    private func settleOrDeferInteractivePan() {
        panIdleSettleWork?.cancel()
        panIdleSettleWork = nil
        isGestureViewportActive = false
        guard isInteractivePanActive else {
            reportViewport(isInteractivePan: false)
            syncDashAnimationState()
            return
        }

        let isOneToOneScale = abs(scale - panAnchorScale) < 0.0001
        let targetDisplayScale = min(max(contentScaleFactor, 1.0), 3.0)
        let isFullRes = panOverscanLayout.map { abs($0.effectiveScale - targetDisplayScale) < 0.01 } ?? false
        let isPDF = model?.isPDFMode == true

        if isOneToOneScale && isFullRes && !isPDF && model?.isEditingText != true {
            let snapped = ViewportZoomMath.snapOffsetToPixels(offset, displayScale: contentScaleFactor)
            if abs(snapped.width - offset.width) > 0.0001 || abs(snapped.height - offset.height) > 0.0001 {
                offset = snapped
            }
        }
        endInteractivePan(redraw: true)
    }

    private func endInteractivePan(redraw: Bool = true) {
        panIdleSettleWork?.cancel()
        panIdleSettleWork = nil
        isGestureViewportActive = false
        guard isInteractivePanActive else { return }
        isInteractivePanActive = false
        panOverscanLayout = nil
        panSnapshotCache.invalidate()

        // Sync live layers to the final viewport FIRST while panSceneLayer still covers them.
        gridView.offset = offset
        gridView.scale = scale
        committedLayer.offset = offset
        committedLayer.scale = scale
        liveOverlay.offset = offset
        liveOverlay.scale = scale

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        gridView.isHidden = false
        committedLayer.isHidden = false
        if redraw {
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            if hasVisibleLiveOverlayContent { markLiveOverlayNeedsDisplay() }
            gridView.layer.displayIfNeeded()
            committedLayer.layer.displayIfNeeded()
            if hasVisibleLiveOverlayContent {
                liveOverlay.layer.displayIfNeeded()
            }
        }
        // Only hide and clear the snapshot after the fresh live backing stores are rasterized.
        panSceneLayer.transform = CATransform3DIdentity
        panSceneLayer.contents = nil
        panSceneLayer.isHidden = true
        liveOverlay.layer.transform = CATransform3DIdentity
        antsLayers.setTransform(CATransform3DIdentity)
        CATransaction.commit()

        reportViewport(isInteractivePan: false)
        syncDashAnimationState()
        lastGridFingerprint = nil
        lastCommittedFingerprint = nil
        lastOverlayFingerprint = nil
    }

    private func setup() {
        isMultipleTouchEnabled = true
        clipsToBounds = true
        syncCanvasBackgroundColor()
        addGestureRecognizer(pinchGesture)
        addGestureRecognizer(panGesture)
        addGestureRecognizer(fingerPanGesture)
        twoFingerTapGesture.require(toFail: threeFingerTapGesture)
        addGestureRecognizer(twoFingerTapGesture)
        addGestureRecognizer(threeFingerTapGesture)

        gridView.frame = bounds
        gridView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(gridView)

        committedLayer.frame = bounds
        committedLayer.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(committedLayer)

        panSceneLayer.frame = bounds
        layer.insertSublayer(panSceneLayer, above: committedLayer.layer)

        liveOverlay.frame = bounds
        liveOverlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        liveOverlay.strokePathCache = committedLayer.pathCache
        liveOverlay.fillPathCache = committedLayer.fillPathCache
        committedLayer.incrementalPath = liveOverlay.incrementalPath
        addSubview(liveOverlay)

        antsLayers.attach(to: layer)
        addSubview(inlineTextView)

        toolShadowController.attach(to: layer)
        hoverIndicatorLayer.addSublayer(eraserPointerOuterLayer)
        hoverIndicatorLayer.addSublayer(eraserPointerInnerLayer)
        layer.addSublayer(hoverIndicatorLayer)

        trimCachesObserver = NotificationCenter.default.addObserver(
            forName: DrawingModel.trimCanvasCachesNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let self else { return }
            if let target = note.object as AnyObject?, target !== self.model { return }
            self.panIdleSettleWork?.cancel()
            self.panIdleSettleWork = nil
            self.committedLayer.highlighterSnapshot.invalidate()
            self.committedLayer.pathCache.removeAll()
            self.committedLayer.fillPathCache.removeAll()
        }

        let hover = UIHoverGestureRecognizer(target: self, action: #selector(handleHover(_:)))
        addGestureRecognizer(hover)
    }

    private func shouldShowEraserPointer(for model: DrawingModel) -> Bool {
        model.currentTool == .eraser
            && (!model.isPDFMode || model.isPDFAnnotationMode)
            && model.activePDFOverlayTool == .none
            && !model.isEditingText
    }

    private func isDarkSurface(atCanvasPoint canvasPt: CGPoint, model: DrawingModel) -> Bool {
        if let pdf = model.pdfDocument,
           pdf.pageIndex(at: canvasPt, activeSinglePage: model.currentPDFPageIndex) != nil {
            return pdf.appearance == .smartInvert
        }
        return model.appSettings.isDarkMode
    }

    private func syncEraserPointerAfterViewportChange() {
        guard let model, !hoverIndicatorLayer.isHidden, shouldShowEraserPointer(for: model) else { return }
        if isTouchActive && model.currentStroke?.isEraser == true {
            showEraserPointer(atViewPoint: lastTouchPoint, isErasing: true)
        } else if let cp = model.eraserHoverCanvasPoint {
            let vp = CGPoint(x: cp.x * scale + offset.width, y: cp.y * scale + offset.height)
            showEraserPointer(atViewPoint: vp, isErasing: false)
        }
    }

    private func shouldShowToolShadow(for model: DrawingModel) -> Bool {
        model.appSettings.showToolPointerShadow
            && ToolPointerShadowPhysics.supportsShadow(for: model.currentTool)
            && (!model.isPDFMode || model.isPDFAnnotationMode)
            && model.activePDFOverlayTool == .none
            && !model.isEditingText
            && !model.showPencilSqueezePalette
    }

    private func toolShadowNibPreview(for model: DrawingModel) -> (color: CGColor?, diameter: CGFloat) {
        switch model.currentTool {
        case .pen:
            return (UIColor(model.penColor).cgColor, max(model.penSettings.thickness, 4))
        case .sharpie:
            return (UIColor(model.sharpieColor).cgColor, max(model.sharpieSettings.thickness, 5))
        case .highlighter:
            return (
                UIColor(model.highlighterColor.opacity(model.highlighterSettings.opacity)).cgColor,
                min(max(model.highlighterSettings.thickness * 0.55, 7), 18)
            )
        case .fill:
            return (UIColor(model.fillColor.opacity(model.fillSettings.opacity)).cgColor, 9)
        default:
            return (nil, 0)
        }
    }

    private func updateToolShadow(
        at viewPoint: CGPoint,
        azimuth: CGFloat,
        altitude: CGFloat,
        zOffset: CGFloat,
        isTouching: Bool
    ) {
        guard let model, shouldShowToolShadow(for: model) else {
            toolShadowController.hide()
            return
        }
        let darkSurface = isDarkSurface(atCanvasPoint: toCanvas(viewPoint), model: model)
        let nib = toolShadowNibPreview(for: model)
        toolShadowController.update(
            tipPoint: viewPoint,
            tool: model.currentTool,
            isDarkSurface: darkSurface,
            azimuth: azimuth,
            altitude: altitude,
            zOffset: zOffset,
            nibPreviewColor: nib.color,
            nibPreviewDiameter: nib.diameter,
            showNibDot: !isTouching && model.currentTool != .eraser
        )
    }

    @objc private func handleHover(_ gesture: UIHoverGestureRecognizer) {
        switch gesture.state {
        case .began, .changed:
            isPencilHovering = true
            let loc = gesture.location(in: self)
            model?.lastPencilHoverScreenPoint = loc
            if !isTouchActive {
                updateToolShadow(
                    at: loc,
                    azimuth: gesture.azimuthAngle(in: self),
                    altitude: gesture.altitudeAngle,
                    zOffset: gesture.zOffset,
                    isTouching: false
                )
                if let model, shouldShowEraserPointer(for: model) {
                    model.eraserHoverCanvasPoint = toCanvas(loc)
                    showEraserPointer(atViewPoint: loc, isErasing: false)
                } else {
                    if model?.eraserHoverCanvasPoint != nil {
                        model?.eraserHoverCanvasPoint = nil
                    }
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    hoverIndicatorLayer.isHidden = true
                    CATransaction.commit()
                }
            }
        case .ended, .cancelled:
            isPencilHovering = false
            if !isTouchActive {
                if model?.eraserHoverCanvasPoint != nil {
                    model?.eraserHoverCanvasPoint = nil
                }
                hideHoverIndicator()
            }
        default:
            break
        }
    }

    private func showEraserPointer(atViewPoint point: CGPoint, isErasing: Bool) {
        guard let model, shouldShowEraserPointer(for: model) else {
            hideHoverIndicator()
            return
        }
        let safeScale = max(scale, 0.01)
        let diameter = max(model.eraserSettings.size, 12) * safeScale
        let pad: CGFloat = 4
        let boxSize = diameter + pad * 2
        let circleRect = CGRect(x: pad, y: pad, width: diameter, height: diameter)
        let circlePath = UIBezierPath(ovalIn: circleRect).cgPath
        let darkSurface = isDarkSurface(atCanvasPoint: toCanvas(point), model: model)

        let outerColor = darkSurface
            ? UIColor.black.withAlphaComponent(0.60)
            : UIColor.white.withAlphaComponent(0.88)
        let innerColor = darkSurface
            ? UIColor.white.withAlphaComponent(0.92)
            : UIColor.black.withAlphaComponent(0.72)
        let fillColor: UIColor = isErasing
            ? UIColor.systemRed.withAlphaComponent(darkSurface ? 0.14 : 0.10)
            : (darkSurface ? UIColor.white.withAlphaComponent(0.10) : UIColor.black.withAlphaComponent(0.06))

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        hoverIndicatorLayer.bounds = CGRect(x: 0, y: 0, width: boxSize, height: boxSize)
        hoverIndicatorLayer.position = point
        eraserPointerOuterLayer.frame = hoverIndicatorLayer.bounds
        eraserPointerOuterLayer.path = circlePath
        eraserPointerOuterLayer.lineWidth = 2.4
        eraserPointerOuterLayer.strokeColor = outerColor.cgColor
        eraserPointerInnerLayer.frame = hoverIndicatorLayer.bounds
        eraserPointerInnerLayer.path = circlePath
        eraserPointerInnerLayer.lineWidth = 1.3
        eraserPointerInnerLayer.strokeColor = innerColor.cgColor
        eraserPointerInnerLayer.fillColor = fillColor.cgColor
        hoverIndicatorLayer.isHidden = false
        CATransaction.commit()
    }

    private func hideHoverIndicator() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        hoverIndicatorLayer.isHidden = true
        CATransaction.commit()
        toolShadowController.hide()
    }

    private func toCanvas(_ point: CGPoint) -> CGPoint {
        let safeScale = max(scale, 0.01)
        return CGPoint(
            x: (point.x - offset.width) / safeScale,
            y: (point.y - offset.height) / safeScale
        )
    }

    func refresh() {
        if let model, !shouldShowToolShadow(for: model) {
            toolShadowController.hide()
        }
        if let model = model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 {
            let zoomLocked = model.isPDFZoomLocked
            if model.needsPDFFit {
                model.needsPDFFit = false
                let overrideLock = model.needsInitialPDFFitOverrideLock
                model.needsInitialPDFFitOverrideLock = false
                stopSceneAnimation()
                if let saved = model.pendingInitialPDFLocation {
                    model.pendingInitialPDFLocation = nil
                    let restored = saved.restoredPDFViewport(
                        for: pdf,
                        viewportSize: bounds.size,
                        fallbackZoomMode: model.pdfZoomMode
                    )
                    model.currentPDFPageIndex = restored.pageIndex
                    model.pdfZoomMode = restored.zoomMode
                    scale = restored.scale
                    offset = restored.offset
                } else if zoomLocked && !overrideLock {
                    let target = pdf.viewportForPage(
                        model.currentPDFPageIndex,
                        scale: scale,
                        viewportSize: bounds.size,
                        lockScale: true
                    )
                    offset = target.offset
                } else {
                    let target = pdf.viewport(
                        for: model.pdfZoomMode,
                        pageIndex: model.currentPDFPageIndex,
                        viewportSize: bounds.size
                    )
                    scale = target.scale
                    offset = target.offset
                }
                model.canRecordLastLocation = true
            }
            if let mode = model.pendingPDFZoomModeApply {
                model.pendingPDFZoomModeApply = nil
                if !zoomLocked {
                    stopSceneAnimation()
                    let target = pdf.viewport(
                        for: mode,
                        pageIndex: model.currentPDFPageIndex,
                        viewportSize: bounds.size,
                        currentOffset: offset,
                        currentScale: scale
                    )
                    animateToViewport(offset: target.offset, scale: target.scale)
                }
            }
            if let zoomStep = model.pendingPDFZoomStep {
                model.pendingPDFZoomStep = nil
                if !zoomLocked {
                    stopSceneAnimation()
                    let oldScale = max(scale, 0.01)
                    let proposedScale = oldScale * zoomStep.factor
                    let anchor = CGPoint(x: bounds.width / 2, y: bounds.height / 2)
                    let canvasX = (anchor.x - offset.width) / oldScale
                    let canvasY = (anchor.y - offset.height) / oldScale
                    let clamped = pdf.clampedViewport(
                        offset: CGSize(width: anchor.x - canvasX * proposedScale, height: anchor.y - canvasY * proposedScale),
                        scale: proposedScale,
                        viewportSize: bounds.size,
                        currentPageIndex: model.currentPDFPageIndex
                    )
                    animateToViewport(offset: clamped.offset, scale: clamped.scale)
                }
            }
            if let nav = model.pendingPDFNavigation {
                model.pendingPDFNavigation = nil
                if let restore = nav.restoreViewport, restore.viewportScale > 0.05 {
                    let desiredScale = zoomLocked ? scale : restore.viewportScale
                    let clamped = pdf.clampedViewport(
                        offset: restore.viewportOffset,
                        scale: desiredScale,
                        viewportSize: bounds.size,
                        currentPageIndex: nav.pageIndex,
                        lockScale: zoomLocked
                    )
                    if pdf.scrollMode == .singlePage {
                        stopSceneAnimation()
                        if !zoomLocked { scale = clamped.scale }
                        offset = clamped.offset
                    } else {
                        animateToViewport(offset: clamped.offset, scale: zoomLocked ? scale : clamped.scale)
                    }
                } else {
                    let targetScale: CGFloat? = zoomLocked ? scale : (pdf.scrollMode == .singlePage ? nil : scale)
                    let target = pdf.viewportForPage(
                        nav.pageIndex,
                        scale: targetScale,
                        viewportSize: bounds.size,
                        lockScale: zoomLocked
                    )
                    if pdf.scrollMode == .singlePage {
                        stopSceneAnimation()
                        if !zoomLocked { scale = target.scale }
                        offset = target.offset
                    } else {
                        animateToViewport(offset: target.offset, scale: zoomLocked ? scale : target.scale)
                    }
                }
            }
        }
        if let model = model, model.pdfDocument == nil, bounds.width > 0, bounds.height > 0 {
            applyInitialCanvasLocationIfNeeded()
        }
        if let model = model, model.needsRecenter {
            centerOnContent()
            model.needsRecenter = false
            model.canRecordLastLocation = true
        }
        if let model = model, model.needsResetZoom {
            model.needsResetZoom = false
            if !model.isCanvasZoomLocked {
                if let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 {
                    let rawOff = CGSize(
                        width: bounds.width / 2 - model.currentViewportCenter.x * 1.0,
                        height: bounds.height / 2 - model.currentViewportCenter.y * 1.0
                    )
                    let clamped = pdf.clampedViewport(offset: rawOff, scale: 1.0, viewportSize: bounds.size, currentPageIndex: model.currentPDFPageIndex)
                    animateToViewport(offset: clamped.offset, scale: clamped.scale)
                } else {
                    let target = CanvasScene(name: "Reset", center: model.currentViewportCenter, scale: 1.0)
                    animateToScene(target)
                }
            }
        }
        if let model = model, model.needsFitToContent {
            model.needsFitToContent = false
            fitContentToViewport()
        }
        if let model = model, let targetScene = model.pendingSceneNavigation {
            model.pendingSceneNavigation = nil
            animateToScene(targetScene)
            model.canRecordLastLocation = true
        }
        committedLayer.model = model
        liveOverlay.model = model
        gridView.model = model
        syncInlineTextEditor()
        syncDashAnimationState()

        if let model, shouldShowEraserPointer(for: model) {
            if isTouchActive && model.currentStroke?.isEraser == true {
                showEraserPointer(atViewPoint: lastTouchPoint, isErasing: true)
            } else if isPencilHovering {
                let hp = model.lastPencilHoverScreenPoint ?? lastTouchPoint
                showEraserPointer(atViewPoint: hp, isErasing: false)
            }
        } else {
            hideHoverIndicator()
        }

        guard let model else {
            markGridNeedsDisplay()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            return
        }

        let fingerprintOffset = isInteractivePanActive ? panAnchorOffset : offset
        let fingerprintScale = isInteractivePanActive ? panAnchorScale : scale
        let gridFP = GridDirtyFingerprint(
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            canvasBackground: model.appSettings.canvasBackground,
            canvasBackgroundSize: model.appSettings.canvasBackgroundSize,
            isPDFMode: model.isPDFMode,
            offsetWidth: fingerprintOffset.width,
            offsetHeight: fingerprintOffset.height,
            scale: fingerprintScale,
            boundsWidth: bounds.width,
            boundsHeight: bounds.height
        )
        let committedFP = CommittedDirtyFingerprint(
            committedRevision: model.committedRevision,
            pdfRenderRevision: model.pdfRenderRevision,
            currentPDFPageIndex: model.currentPDFPageIndex,
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            isEditingText: model.isEditingText,
            editingTextId: model.editingTextId,
            isPDFMode: model.isPDFMode,
            pdfScrollMode: model.pdfDocument?.scrollMode,
            pdfAppearance: model.pdfDocument?.appearance,
            liveTransformActive: model.liveTransformActive,
            offsetWidth: fingerprintOffset.width,
            offsetHeight: fingerprintOffset.height,
            scale: fingerprintScale,
            boundsWidth: bounds.width,
            boundsHeight: bounds.height
        )
        if isInteractivePanActive && (gridFP != lastGridFingerprint || committedFP != lastCommittedFingerprint) {
            endInteractivePan(redraw: false)
        }
        let settledGridFP = isInteractivePanActive ? gridFP : GridDirtyFingerprint(
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            canvasBackground: model.appSettings.canvasBackground,
            canvasBackgroundSize: model.appSettings.canvasBackgroundSize,
            isPDFMode: model.isPDFMode,
            offsetWidth: offset.width,
            offsetHeight: offset.height,
            scale: scale,
            boundsWidth: bounds.width,
            boundsHeight: bounds.height
        )
        if settledGridFP != lastGridFingerprint {
            lastGridFingerprint = settledGridFP
            markGridNeedsDisplay()
        }

        let settledCommittedFP = isInteractivePanActive ? committedFP : CommittedDirtyFingerprint(
            committedRevision: model.committedRevision,
            pdfRenderRevision: model.pdfRenderRevision,
            currentPDFPageIndex: model.currentPDFPageIndex,
            isDarkMode: model.appSettings.isDarkMode,
            isWarmPaper: model.appSettings.isWarmPaper,
            isEditingText: model.isEditingText,
            editingTextId: model.editingTextId,
            isPDFMode: model.isPDFMode,
            pdfScrollMode: model.pdfDocument?.scrollMode,
            pdfAppearance: model.pdfDocument?.appearance,
            liveTransformActive: model.liveTransformActive,
            offsetWidth: offset.width,
            offsetHeight: offset.height,
            scale: scale,
            boundsWidth: bounds.width,
            boundsHeight: bounds.height
        )
        if settledCommittedFP != lastCommittedFingerprint {
            lastCommittedFingerprint = settledCommittedFP
            committedLayer.setNeedsDisplay()
        }

        let overlayFP = OverlayDirtyFingerprint(
            selectionBoundaryCount: model.selectionBoundary.count,
            selectionLassoCount: model.selectionLasso.count,
            selectedStrokeCount: model.selectedStrokeIds.count,
            selectedImageCount: model.selectedImageIds.count,
            selectedFillCount: model.selectedFillIds.count,
            selectedShapeCount: model.selectedShapeIds.count,
            selectedTextCount: model.selectedTextIds.count,
            currentShape: model.currentShape,
            activeSnapTarget: model.activeSnapTarget,
            isQuickConnecting: model.isQuickConnecting,
            isRotating: model.isRotating,
            isRotationSnapped: model.isRotationSnapped,
            selectionRotationAngleBits: Double(model.selectionRotationAngle).bitPattern,
            liveTransformActive: model.liveTransformActive,
            liveSelectionTransform: model.liveSelectionTransform,
            hasCurrentStroke: model.currentStroke != nil,
            isEditingText: model.isEditingText,
            editingTextId: model.editingTextId,
            selectedPDFRedactionId: model.selectedPDFRedactionId,
            selectedPDFLoupeId: model.selectedPDFLoupeId,
            activePDFRedactionDrag: model.activePDFRedactionDrag,
            offsetWidth: fingerprintOffset.width,
            offsetHeight: fingerprintOffset.height,
            scale: scale,
            boundsWidth: bounds.width,
            boundsHeight: bounds.height
        )
        if overlayFP != lastOverlayFingerprint {
            lastOverlayFingerprint = overlayFP
            markLiveOverlayNeedsDisplay()
        }
    }

    private func syncInlineTextEditor() {
        guard let model else {
            inlineTextView.isHidden = true
            return
        }
        if model.isEditingText {
            let wasHidden = inlineTextView.isHidden
            inlineTextView.isHidden = false
            inlineTextView.allowsEditingTextAttributes = true
            let targetScaledFont = max(10, model.editingTextFontSize * max(scale, 0.1))
            let targetBaseColor = UIColor(model.editingTextDisplayColor)
            let presets = model.textPresets

            if wasHidden {
                let attr = MarkdownTextEngine.attributedString(
                    fromMarkdown: model.editingTextDraft,
                    baseFontSize: targetScaledFont,
                    baseBold: model.editingTextIsBold,
                    baseColor: targetBaseColor,
                    presets: presets
                )
                inlineTextView.attributedText = attr
                inlineTextView.typingAttributes = MarkdownTextEngine.richAttributes(
                    baseFontSize: targetScaledFont,
                    isBold: model.editingTextIsBold,
                    isItalic: false,
                    isUnderline: false,
                    isStrikethrough: false,
                    isCode: false,
                    script: nil,
                    colorPresetIndex: nil,
                    baseColor: targetBaseColor,
                    presets: presets
                )
                lastRichBaseFontSize = targetScaledFont
                lastRichBaseColor = targetBaseColor
                lastRichBaseBold = model.editingTextIsBold
                lastRichCommandId = model.pendingTextFormatCommandId
                model.activeTextFormatState = MarkdownTextEngine.activeFormatState(
                    in: inlineTextView.textStorage,
                    selectedRange: inlineTextView.selectedRange,
                    typingAttributes: inlineTextView.typingAttributes,
                    baseBold: model.editingTextIsBold
                )
            } else if abs(lastRichBaseFontSize - targetScaledFont) > 0.25
                || lastRichBaseColor != targetBaseColor
                || lastRichBaseBold != model.editingTextIsBold {
                var typing = inlineTextView.typingAttributes
                MarkdownTextEngine.rescaleAttributedStorage(
                    inlineTextView.textStorage,
                    typingAttributes: &typing,
                    newBaseFontSize: targetScaledFont,
                    baseBold: model.editingTextIsBold,
                    baseColor: targetBaseColor,
                    presets: presets
                )
                inlineTextView.typingAttributes = typing
                lastRichBaseFontSize = targetScaledFont
                lastRichBaseColor = targetBaseColor
                lastRichBaseBold = model.editingTextIsBold
            }

            if lastRichCommandId != model.pendingTextFormatCommandId, let cmd = model.pendingTextFormatCommand {
                lastRichCommandId = model.pendingTextFormatCommandId
                var typing = inlineTextView.typingAttributes
                MarkdownTextEngine.applyRichCommand(
                    cmd,
                    to: inlineTextView.textStorage,
                    selectedRange: inlineTextView.selectedRange,
                    typingAttributes: &typing,
                    baseFontSize: targetScaledFont,
                    baseBold: model.editingTextIsBold,
                    baseColor: targetBaseColor,
                    presets: presets
                )
                inlineTextView.typingAttributes = typing
                model.editingTextDraft = MarkdownTextEngine.markdown(
                    from: inlineTextView.textStorage,
                    baseBold: model.editingTextIsBold
                )
                model.activeTextFormatState = MarkdownTextEngine.activeFormatState(
                    in: inlineTextView.textStorage,
                    selectedRange: inlineTextView.selectedRange,
                    typingAttributes: inlineTextView.typingAttributes,
                    baseBold: model.editingTextIsBold
                )
            }

            inlineTextView.onRichCommand = { [weak self, weak model] cmd in
                guard let self, let model else { return }
                model.dispatchTextFormatCommand(cmd)
                self.syncInlineTextEditor()
            }
            inlineTextView.tintColor = .systemBlue
            positionInlineTextEditor()
            if wasHidden && !inlineTextView.isFirstResponder {
                inlineTextView.becomeFirstResponder()
            }
        } else if !inlineTextView.isHidden {
            if inlineTextView.isFirstResponder {
                inlineTextView.resignFirstResponder()
            }
            inlineTextView.isHidden = true
        }
    }

    private func positionInlineTextEditor() {
        guard let model, model.isEditingText, !inlineTextView.isHidden else { return }
        let safeScale = max(scale, 0.1)
        let origin = CGPoint(
            x: model.editingTextPosition.x * safeScale + offset.width,
            y: model.editingTextPosition.y * safeScale + offset.height
        )
        let fitting = inlineTextView.sizeThatFits(CGSize(width: max(200, bounds.width - origin.x - 20), height: .greatestFiniteMagnitude))
        let w = max(90 * safeScale, ceil(fitting.width) + 12)
        let h = max(model.editingTextFontSize * 1.35 * safeScale, ceil(fitting.height) + 4)
        let frame = CGRect(x: origin.x, y: origin.y, width: w, height: h)
        inlineTextView.transform = .identity
        inlineTextView.frame = frame
        if model.editingTextRotation != 0 {
            inlineTextView.transform = CGAffineTransform(rotationAngle: CGFloat(model.editingTextRotation))
        }
        if model.editingTextScreenRect != frame {
            model.editingTextScreenRect = frame
        }
    }

    private func fitContentToViewport() {
        guard let model, !model.isCanvasZoomLocked, bounds.width > 0, bounds.height > 0 else { return }
        if let pdf = model.pdfDocument {
            let target = pdf.viewportForPage(model.currentPDFPageIndex, viewportSize: bounds.size)
            animateToViewport(offset: target.offset, scale: target.scale)
            return
        }
        guard let box = GeometryEngine.boundingBox(of: model.strokes, images: model.placedImages, fills: model.fills, shapes: model.shapes, textLabels: model.textLabels, padding: 60),
              box.width > 0, box.height > 0 else {
            centerOnContent()
            return
        }
        let fitScale = min(max(min(bounds.width / box.width, bounds.height / box.height), 0.3), 2.5)
        let target = CanvasScene(name: "Fit", center: CGPoint(x: box.midX, y: box.midY), scale: fitScale)
        animateToScene(target)
    }

    @objc private func handleTwoFingerTap() {
        guard let model, model.canUndo else { return }
        model.undo()
        refresh()
    }

    @objc private func handleThreeFingerTap() {
        guard let model, model.canRedo else { return }
        model.redo()
        refresh()
    }

    private func scheduleShapeHoldCheck(at point: CGPoint) {
        shapeHoldWorkItem?.cancel()
        guard let model, model.appSettings.enableShapeDetection else { return }
        shapeHoldAnchor = point
        let item = DispatchWorkItem { [weak self] in
            guard let self, let model = self.model,
                  model.currentTool == .pen || model.currentTool == .sharpie || model.currentTool == .highlighter else { return }
            if model.snapCurrentStrokeToShape() {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                lastDirtyStrokePointCount = 0
                if model.currentStroke?.isHighlighter == true {
                    self.committedLayer.setNeedsDisplay()
                }
                self.markLiveOverlayNeedsDisplay()
            }
        }
        shapeHoldWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.42, execute: item)
    }

    private func centerOnContent() {
        stopSceneAnimation()
        if let model, bounds.width > 0, bounds.height > 0 {
            if let box = GeometryEngine.boundingBox(
                of: model.strokes,
                images: model.placedImages,
                fills: model.fills,
                shapes: model.shapes,
                textLabels: model.textLabels,
                padding: 60
            ), box.width > 0, box.height > 0 {
                let target = CanvasScene(name: "Center", center: CGPoint(x: box.midX, y: box.midY), scale: 1.0)
                animateToScene(target)
                return
            }
            if let firstScene = model.scenes.first {
                animateToScene(firstScene)
                return
            }
        }
        offset = .zero
        scale = 1.0
    }

    private func animateToScene(_ scene: CanvasScene) {
        stopSceneAnimation()
        let targetScale = min(max(scene.cgScale, 0.3), 5.0)
        let targetOffset = CGSize(
            width: bounds.width / 2 - scene.center.x * targetScale,
            height: bounds.height / 2 - scene.center.y * targetScale
        )
        guard window != nil else {
            endInteractivePan(redraw: false)
            scale = targetScale
            offset = targetOffset
            return
        }
        endInteractivePan(redraw: false)
        sceneAnimFromOffset = offset
        sceneAnimToOffset = targetOffset
        sceneAnimFromScale = scale
        sceneAnimToScale = targetScale
        sceneAnimStart = CACurrentMediaTime()
        let link = CADisplayLink(target: self, selector: #selector(stepSceneAnimation(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        sceneAnimLink = link
    }

    private func stopSceneAnimation() {
        sceneAnimLink?.invalidate()
        sceneAnimLink = nil
        stopScrollInertia(syncPage: false)
    }

    private func stopScrollInertia(syncPage: Bool = true) {
        inertiaLink?.invalidate()
        inertiaLink = nil
        inertiaVelocity = .zero
        pdfPageSyncSettleWork?.cancel()
        pdfPageSyncSettleWork = nil
        if model?.isPDFScrollingFast == true {
            model?.isPDFScrollingFast = false
        }
        if syncPage {
            syncCurrentPDFPageImmediately()
        }
    }

    /// Applies an interactive pan delta with strict horizontal clamping (zero side wobble)
    /// and gentle rubber-band resistance at the top/bottom PDF document edges.
    private func applyInteractivePDFPan(dx: CGFloat, dy: CGFloat) {
        guard let model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 else {
            offset = CGSize(width: offset.width + dx, height: offset.height + dy)
            return
        }
        let proposed = CGSize(width: offset.width + dx, height: offset.height + dy)
        let clamped = pdf.clampedViewport(
            offset: proposed,
            scale: scale,
            viewportSize: bounds.size,
            currentPageIndex: model.currentPDFPageIndex,
            lockScale: model.isPDFZoomLocked
        )
        var nextX = clamped.offset.width
        var nextY = clamped.offset.height
        if pdf.scrollMode == .continuousHorizontal {
            // Keep Y strictly clamped and allow gentle elastic rubber-band overscroll on X
            if abs(proposed.width - clamped.offset.width) > 0.5 {
                let overscroll = offset.width - clamped.offset.width
                let resistance: CGFloat = 0.32
                let candidateX = offset.width + dx * resistance
                let maxOverscroll: CGFloat = 120
                let minBound = clamped.offset.width - maxOverscroll
                let maxBound = clamped.offset.width + maxOverscroll
                nextX = min(max(candidateX, minBound), maxBound)
                if abs(overscroll) > maxOverscroll && (overscroll * dx > 0) {
                    nextX = overscroll > 0 ? maxBound : minBound
                }
            }
        } else {
            // Always clamp X strictly (zero side wobble)
            // Allow gentle elastic rubber-band overscroll on Y (continuous mode)
            if pdf.scrollMode != .singlePage && abs(proposed.height - clamped.offset.height) > 0.5 {
                let overscroll = offset.height - clamped.offset.height
                let resistance: CGFloat = 0.32
                let candidateY = offset.height + dy * resistance
                let maxOverscroll: CGFloat = 120
                let minBound = clamped.offset.height - maxOverscroll
                let maxBound = clamped.offset.height + maxOverscroll
                nextY = min(max(candidateY, minBound), maxBound)
                if abs(overscroll) > maxOverscroll && (overscroll * dy > 0) {
                    nextY = overscroll > 0 ? maxBound : minBound
                }
            }
        }
        offset = CGSize(width: nextX, height: nextY)
        // Throttle live currentPDFPageIndex updates to ~15 Hz during active scroll, with a trailing
        // 90ms settle timer so lifting the finger always snaps to the exact visible page.
        let now = CACurrentMediaTime()
        if pdf.scrollMode != .singlePage {
            if (now - lastPDFPageSyncTime) >= 0.065 {
                pdfPageSyncSettleWork?.cancel()
                pdfPageSyncSettleWork = nil
                syncCurrentPDFPageImmediately()
            } else {
                pdfPageSyncSettleWork?.cancel()
                let settle = DispatchWorkItem { [weak self] in
                    guard let self else { return }
                    self.pdfPageSyncSettleWork = nil
                    if self.inertiaLink == nil, self.model?.isPDFScrollingFast == true {
                        self.model?.isPDFScrollingFast = false
                    }
                    self.syncCurrentPDFPageImmediately()
                }
                pdfPageSyncSettleWork = settle
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.09, execute: settle)
            }
        }
    }

    private func startScrollInertia(velocity: CGPoint) {
        stopScrollInertia(syncPage: false)
        let speed = hypot(velocity.x, velocity.y)
        let needsSpringBack: Bool = {
            guard let model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 else { return false }
            let clamped = pdf.clampedViewport(
                offset: offset,
                scale: scale,
                viewportSize: bounds.size,
                currentPageIndex: model.currentPDFPageIndex
            )
            return abs(offset.height - clamped.offset.height) > 0.5 || abs(offset.width - clamped.offset.width) > 0.5
        }()
        guard speed > 55 || needsSpringBack else {
            if model?.isPDFScrollingFast == true {
                model?.isPDFScrollingFast = false
            }
            applyPDFClampIfNeeded()
            syncCurrentPDFPageImmediately()
            settleOrDeferInteractivePan()
            return
        }
        inertiaVelocity = velocity
        inertiaLastTime = CACurrentMediaTime()
        let nextFast = speed > 900
        if model?.isPDFScrollingFast != nextFast {
            model?.isPDFScrollingFast = nextFast
        }
        let link = CADisplayLink(target: self, selector: #selector(stepScrollInertia(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        inertiaLink = link
    }

    @objc private func stepScrollInertia(_ link: CADisplayLink) {
        let now = CACurrentMediaTime()
        let frameDelta = link.targetTimestamp - link.timestamp
        let rawDt = (frameDelta > 0 && frameDelta < 0.05) ? frameDelta : (now - inertiaLastTime)
        let dt = min(max(rawDt, 1.0 / 240.0), 0.05)
        inertiaLastTime = now

        if let model, let pdf = model.pdfDocument, bounds.width > 0, bounds.height > 0 {
            let next = CGSize(
                width: offset.width + inertiaVelocity.x * dt,
                height: offset.height + inertiaVelocity.y * dt
            )
            let clamped = pdf.clampedViewport(
                offset: next,
                scale: scale,
                viewportSize: bounds.size,
                currentPageIndex: model.currentPDFPageIndex
            )
            var nextX = clamped.offset.width
            var nextY = clamped.offset.height
            if pdf.scrollMode == .continuousHorizontal {
                // Keep Y clamped; elastic damped spring-back on X
                if abs(next.height - clamped.offset.height) > 0.5 {
                    inertiaVelocity.y = 0
                }
                let overX = next.width - clamped.offset.width
                if abs(overX) > 0.5 {
                    let springFactor = CGFloat(1.0 - exp(-16.0 * dt))
                    nextX = next.width - overX * springFactor
                    inertiaVelocity.x *= CGFloat(pow(0.82, dt * 60.0))
                    if abs(nextX - clamped.offset.width) < 0.8 && abs(inertiaVelocity.x) < 35 {
                        nextX = clamped.offset.width
                        inertiaVelocity = .zero
                    }
                } else {
                    let decay = CGFloat(pow(0.998, dt * 1000.0))
                    inertiaVelocity.x *= decay
                    inertiaVelocity.y *= decay
                }
            } else {
                // Keep X strictly clamped
                if abs(next.width - clamped.offset.width) > 0.5 {
                    inertiaVelocity.x = 0
                }

                let overY = next.height - clamped.offset.height
                if abs(overY) > 0.5 && pdf.scrollMode != .singlePage {
                    // Damped spring-back toward clamped edge
                    let springFactor = CGFloat(1.0 - exp(-16.0 * dt))
                    nextY = next.height - overY * springFactor
                    inertiaVelocity.y *= CGFloat(pow(0.82, dt * 60.0))
                    if abs(nextY - clamped.offset.height) < 0.8 && abs(inertiaVelocity.y) < 35 {
                        nextY = clamped.offset.height
                        inertiaVelocity = .zero
                    }
                } else {
                    // Classic UIScrollView normal deceleration rate (~0.998 per ms)
                    let decay = CGFloat(pow(0.998, dt * 1000.0))
                    inertiaVelocity.x *= decay
                    inertiaVelocity.y *= decay
                }
            }
            offset = CGSize(width: nextX, height: nextY)

            let speed = hypot(inertiaVelocity.x, inertiaVelocity.y)
            let wasFast = model.isPDFScrollingFast
            let nextFast = speed > 900
            if model.isPDFScrollingFast != nextFast {
                model.isPDFScrollingFast = nextFast
            }

            if pdf.scrollMode != .singlePage && (now - lastPDFPageSyncTime) >= 0.065 {
                syncCurrentPDFPageImmediately()
            }

            let settled = speed < 22
                && abs(offset.width - clamped.offset.width) < 0.8
                && abs(offset.height - clamped.offset.height) < 0.8
            if settled {
                stopScrollInertia(syncPage: true)
                applyPDFClampIfNeeded()
                endInteractivePan(redraw: true)
            } else if wasFast && !model.isPDFScrollingFast {
                endInteractivePan(redraw: true)
            } else {
                updateInteractiveViewportLayer()
            }
        } else {
            offset = CGSize(
                width: offset.width + inertiaVelocity.x * dt,
                height: offset.height + inertiaVelocity.y * dt
            )
            let decay = CGFloat(pow(0.998, dt * 1000.0))
            inertiaVelocity.x *= decay
            inertiaVelocity.y *= decay
            if hypot(inertiaVelocity.x, inertiaVelocity.y) < 22 {
                stopScrollInertia(syncPage: false)
                settleOrDeferInteractivePan()
            } else {
                updateInteractiveViewportLayer()
            }
        }
    }

    @objc private func stepSceneAnimation(_ link: CADisplayLink) {
        let duration: CFTimeInterval = 0.32
        let rawT = min(max((CACurrentMediaTime() - sceneAnimStart) / duration, 0), 1)
        // Smooth cubic ease-in-out
        let t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - pow(-2 * rawT + 2, 3) / 2
        let f = CGFloat(t)
        scale = sceneAnimFromScale + (sceneAnimToScale - sceneAnimFromScale) * f
        offset = CGSize(
            width: sceneAnimFromOffset.width + (sceneAnimToOffset.width - sceneAnimFromOffset.width) * f,
            height: sceneAnimFromOffset.height + (sceneAnimToOffset.height - sceneAnimFromOffset.height) * f
        )
        markGridNeedsDisplay()
        committedLayer.setNeedsDisplay()
        if hasVisibleLiveOverlayContent { markLiveOverlayNeedsDisplay() }
        if rawT >= 1 {
            stopSceneAnimation()
        }
    }

    // MARK: - Touch Handling

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let model = model else { return }
        let pencilTouch = touches.first(where: { $0.type == .pencil })
        if pencilTouch != nil {
            hasUsedPencil = true
            isPencilActive = true
            // Cancel any accidental palm pan that began just before the Pencil landed
            if fingerPanGesture.state == .began || fingerPanGesture.state == .changed {
                let elapsed = CACurrentMediaTime() - fingerPanStartTime
                fingerPanGesture.isEnabled = false
                fingerPanGesture.isEnabled = true
                if elapsed < 0.25 {
                    offset = fingerPanStartOffset
                    endInteractivePan(redraw: true)
                    markGridNeedsDisplay()
                    committedLayer.setNeedsDisplay()
                    markLiveOverlayNeedsDisplay()
                }
            }
        } else if isPencilActive {
            // Ignore stray palm/finger touches while actively writing with Apple Pencil
            return
        }

        guard let touch = pencilTouch ?? touches.first else { return }
        stopSceneAnimation()
        endInteractivePan(redraw: true)
        isTouchActive = true
        model.showDeleteMenu = false
        lastTouchPoint = touch.location(in: self)
        let tapCanvasPt = toCanvas(touch.location(in: self))
        model.lastCanvasTapLocation = tapCanvasPt

        if let pdf = model.pdfDocument,
           let pageIdx = pdf.pageIndex(at: tapCanvasPt, activeSinglePage: model.currentPDFPageIndex) {
            let pr = pdf.pageRect(at: pageIdx)
            let nx = Double((tapCanvasPt.x - pr.minX) / max(pr.width, 1))
            let ny = Double((tapCanvasPt.y - pr.minY) / max(pr.height, 1))
            if model.activePDFOverlayTool != .none {
                switch model.activePDFOverlayTool {
                case .stickyNote:
                    model.addPDFStickyNote(pageIndex: pageIdx, normalizedX: nx, normalizedY: ny)
                case .redaction:
                    model.beginPDFRedactionDrag(pageIndex: pageIdx, startNorm: CGPoint(x: nx, y: ny))
                    markLiveOverlayNeedsDisplay()
                    return
                case .loupe:
                    model.addPDFLoupe(pageIndex: pageIdx, centerX: nx, centerY: ny)
                case .none:
                    break
                }
                committedLayer.setNeedsDisplay()
                return
            }
            if model.currentTool == .pointer {
                if let hitLoupe = PDFMarkupCanvasRenderer.hitTestLoupe(at: tapCanvasPt, loupes: pdf.loupes, pageIndex: pageIdx, pageRect: pr) {
                    model.clearSelection()
                    model.selectedPDFLoupeId = hitLoupe.id
                    model.recordUndoSnapshotForOverlayDrag()
                    draggingPDFOverlay = .loupe(id: hitLoupe.id, pageIndex: pageIdx, offsetNorm: CGPoint(x: nx - hitLoupe.centerX, y: ny - hitLoupe.centerY))
                    markLiveOverlayNeedsDisplay()
                    return
                }
                if let hitRed = PDFMarkupCanvasRenderer.hitTestRedaction(at: tapCanvasPt, redactions: pdf.redactions, pageIndex: pageIdx, pageRect: pr) {
                    model.clearSelection()
                    model.selectedPDFRedactionId = hitRed.id
                    model.recordUndoSnapshotForOverlayDrag()
                    draggingPDFOverlay = .redaction(id: hitRed.id, pageIndex: pageIdx, offsetNorm: CGPoint(x: nx - hitRed.rect.x, y: ny - hitRed.rect.y))
                    markLiveOverlayNeedsDisplay()
                    return
                }
            }
            if let hitNote = PDFMarkupCanvasRenderer.hitTestStickyNote(
                at: tapCanvasPt,
                notes: pdf.stickyNotes,
                pageIndex: pageIdx,
                pageRect: pr
            ) {
                model.activePDFStickyNoteId = hitNote.id
                return
            }
            if !model.isPDFAnnotationMode && touch.type != .pencil {
                if touch.tapCount >= 3 {
                    if let lineSel = PDFTextEngine.selectLine(
                        at: CGPoint(x: nx, y: ny),
                        pageIndex: pageIdx,
                        in: pdf.pdfData
                    ) {
                        model.isDraggingPDFTextSelection = false
                        model.activePDFTextSelection = lineSel
                        committedLayer.setNeedsDisplay()
                        return
                    }
                } else if touch.tapCount == 2 {
                    if let wordSel = PDFTextEngine.selectWord(
                        at: CGPoint(x: nx, y: ny),
                        pageIndex: pageIdx,
                        in: pdf.pdfData
                    ) {
                        model.isDraggingPDFTextSelection = false
                        model.activePDFTextSelection = wordSel
                        committedLayer.setNeedsDisplay()
                        return
                    }
                } else if let linkHit = PDFTextEngine.hitTestLink(
                    at: CGPoint(x: nx, y: ny),
                    pageIndex: pageIdx,
                    in: pdf.pdfData
                ) {
                    if let dest = linkHit.destinationPageIndex {
                        model.goToPDFPage(dest, recordHistory: true)
                        return
                    } else if let url = linkHit.url {
                        UIApplication.shared.open(url)
                        return
                    }
                } else if touch.type == .indirectPointer,
                          PDFTextEngine.hasSelectableText(
                              at: CGPoint(x: nx, y: ny),
                              pageIndex: pageIdx,
                              in: pdf.pdfData
                          ) {
                    pdfTextSelectionDrag = (pageIndex: pageIdx, startNorm: CGPoint(x: nx, y: ny))
                    model.isDraggingPDFTextSelection = true
                    model.activePDFTextSelection = nil
                    committedLayer.setNeedsDisplay()
                    return
                } else if model.activePDFTextSelection != nil {
                    model.isDraggingPDFTextSelection = false
                    model.activePDFTextSelection = nil
                    committedLayer.setNeedsDisplay()
                }
            }
        }
        #if os(iOS) && !targetEnvironment(macCatalyst)
        let pdfReadingMode = model.isPDFMode && !model.isPDFAnnotationMode
        if pdfReadingMode {
            if touch.type == .pencil {
                model.setPDFAnnotationMode(true)
            } else {
                onBeginDraw?()
                return
            }
        }
        // In PDF Annotation Mode, Zoom Lock only locks pinch-zoom (it must not hijack finger annotation).
        // Also allow finger drawing when the user explicitly tapped Annotate without having used Apple Pencil yet.
        let pencilModeActive = model.isPDFMode
            ? hasUsedPencil
            : (model.appSettings.pencilOnly || hasUsedPencil)
        guard !pencilModeActive || touch.type == .pencil || model.currentTool.isSelectionTool || model.currentTool == .text else { return }
        #endif

        onBeginDraw?()

        if model.isEditingText {
            let cp = toCanvas(touch.location(in: self))
            model.commitTextEditing()
            syncInlineTextEditor()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            if (model.currentTool == .text || model.currentTool.isSelectionTool),
               let existing = model.hitTestTextLabel(at: cp) {
                _ = model.selectElement(at: cp, scale: scale)
                self.lastTextTapId = existing.id
                self.lastTextTap = Date()
                self.lastSelectTap = self.lastTextTap
                model.beginMove(at: cp, scale: scale)
                markLiveOverlayNeedsDisplay()
            }
            return
        }

        if model.currentTool.isSelectionTool {
            let cp = toCanvas(touch.location(in: self))
            let hasSelection = model.hasSelectedItems || !model.selectionBoundary.isEmpty
            if hasSelection {
                if model.hitTestRotateHandle(cp, scale: scale) {
                    model.beginRotate(at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                if let qh = model.hitTestQuickConnectHandle(cp, scale: scale) {
                    model.beginQuickConnect(from: qh, at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                if model.hitTestResizeHandle(cp, scale: scale) != nil || model.hitTestShapeHandle(cp, scale: scale) != nil {
                    let now = Date()
                    if now.timeIntervalSince(self.lastSelectTap) < 0.4 {
                        self.lastSelectTap = .distantPast
                        model.showDeleteMenu = true
                        let tapLoc = touch.location(in: self)
                        model.deleteMenuLocation = CGPoint(x: tapLoc.x + 60, y: tapLoc.y)
                        markLiveOverlayNeedsDisplay()
                        return
                    }
                    self.lastSelectTap = now
                    model.beginMove(at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                if let hitZone = model.hitTestSelectedTextZone(at: cp, scale: scale) {
                    if hitZone.zone == .interior {
                        self.lastSelectTap = .distantPast
                        model.beginTextEditing(at: hitZone.label.cgPosition, existingId: hitZone.label.id)
                        syncInlineTextEditor()
                        committedLayer.setNeedsDisplay()
                        markLiveOverlayNeedsDisplay()
                        return
                    }
                    self.lastSelectTap = Date()
                    model.beginMove(at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                let onSelected = model.isPointOnSelectedItem(cp) || (!model.selectionBoundary.isEmpty && model.isPointInSelectionBoundary(cp))
                if onSelected {
                    let now = Date()
                    if now.timeIntervalSince(self.lastSelectTap) < 0.4 {
                        self.lastSelectTap = .distantPast
                        if let lbl = model.hitTestTextLabel(at: cp), model.selectedTextIds.contains(lbl.id) {
                            model.beginTextEditing(at: lbl.cgPosition, existingId: lbl.id)
                            syncInlineTextEditor()
                            committedLayer.setNeedsDisplay()
                            markLiveOverlayNeedsDisplay()
                            return
                        }
                        if let sh = model.hitTestSelectedShape(at: cp, scale: scale) {
                            model.editingShapeLabelId = sh.id
                            markLiveOverlayNeedsDisplay()
                            return
                        }
                        model.showDeleteMenu = true
                        let tapLoc = touch.location(in: self)
                        model.deleteMenuLocation = CGPoint(x: tapLoc.x + 60, y: tapLoc.y)
                        markLiveOverlayNeedsDisplay()
                        return
                    }
                    self.lastSelectTap = now
                    model.beginMove(at: cp, scale: scale)
                } else {
                    if model.currentTool == .pointer && model.selectElement(at: cp, scale: scale) {
                        self.lastSelectTap = Date()
                        model.beginMove(at: cp, scale: scale)
                        markLiveOverlayNeedsDisplay()
                        return
                    }
                    if let hitOtherText = model.hitTestTextLabel(at: cp) {
                        let now = Date()
                        _ = model.selectElement(at: cp, scale: scale)
                        self.lastSelectTap = now
                        self.lastTextTapId = hitOtherText.id
                        self.lastTextTap = now
                        model.beginMove(at: cp, scale: scale)
                        markLiveOverlayNeedsDisplay()
                        return
                    }
                    model.clearSelection()
                    if model.currentTool == .pointer {
                        marqueeStartPoint = cp
                        model.beginMarqueeSelection(at: cp)
                    } else {
                        model.pendingDeselectPoint = cp
                    }
                    markLiveOverlayNeedsDisplay()
                    return
                }
            } else {
                if model.currentTool == .pointer && model.selectElement(at: cp, scale: scale) {
                    self.lastSelectTap = Date()
                    model.beginMove(at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                if let hitText = model.hitTestTextLabel(at: cp) {
                    let now = Date()
                    _ = model.selectElement(at: cp, scale: scale)
                    self.lastSelectTap = now
                    self.lastTextTapId = hitText.id
                    self.lastTextTap = now
                    model.beginMove(at: cp, scale: scale)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                let now = Date()
                let onElement = (model.currentTool == .pointer) ? false : model.hasElement(at: cp, scale: scale)
                if !onElement, now.timeIntervalSince(self.lastEmptyTap) < 0.4 {
                    self.lastEmptyTap = .distantPast
                    model.showDeleteMenu = true
                    let tapLoc = touch.location(in: self)
                    model.deleteMenuLocation = CGPoint(x: tapLoc.x + 60, y: tapLoc.y)
                    markLiveOverlayNeedsDisplay()
                    return
                }
                self.lastEmptyTap = onElement ? .distantPast : now
                if model.currentTool == .pointer {
                    marqueeStartPoint = cp
                    model.beginMarqueeSelection(at: cp)
                } else {
                    model.beginLasso(at: cp)
                }
                syncDashAnimationState()
            }
            markLiveOverlayNeedsDisplay()
            return
        }

        if model.currentTool == .fill {
            if touch.type == .pencil {
                updateToolShadow(
                    at: lastTouchPoint,
                    azimuth: touch.azimuthAngle(in: self),
                    altitude: touch.altitudeAngle,
                    zOffset: 0,
                    isTouching: true
                )
            } else {
                toolShadowController.hide()
            }
            model.beginFillDraw(at: toCanvas(touch.location(in: self)))
            markLiveOverlayNeedsDisplay()
            return
        }

        if model.currentTool == .shape {
            model.beginShape(at: toCanvas(touch.location(in: self)), scale: scale)
            markLiveOverlayNeedsDisplay()
            return
        }

        if model.currentTool == .text {
            let cp = toCanvas(touch.location(in: self))
            if !model.selectedTextIds.isEmpty, model.hitTestRotateHandle(cp, scale: scale) {
                model.beginRotate(at: cp, scale: scale)
                markLiveOverlayNeedsDisplay()
                return
            }
            if let hitZone = model.hitTestSelectedTextZone(at: cp, scale: scale) {
                if hitZone.zone == .interior {
                    self.lastTextTapId = nil
                    self.lastTextTap = .distantPast
                    model.beginTextEditing(at: hitZone.label.cgPosition, existingId: hitZone.label.id)
                    syncInlineTextEditor()
                    committedLayer.setNeedsDisplay()
                    markLiveOverlayNeedsDisplay()
                    return
                }
                self.lastTextTapId = hitZone.label.id
                self.lastTextTap = Date()
                model.beginMove(at: cp, scale: scale)
                markLiveOverlayNeedsDisplay()
                return
            }
            if let existing = model.hitTestTextLabel(at: cp) {
                let now = Date()
                if self.lastTextTapId == existing.id && now.timeIntervalSince(self.lastTextTap) < 0.4 {
                    self.lastTextTapId = nil
                    self.lastTextTap = .distantPast
                    model.beginTextEditing(at: existing.cgPosition, existingId: existing.id)
                    syncInlineTextEditor()
                    committedLayer.setNeedsDisplay()
                    markLiveOverlayNeedsDisplay()
                    return
                }
                self.lastTextTapId = existing.id
                self.lastTextTap = now
                if model.selectedTextIds != [existing.id] {
                    _ = model.selectElement(at: cp, scale: scale)
                }
                model.beginMove(at: cp, scale: scale)
                markLiveOverlayNeedsDisplay()
                return
            }
            self.lastTextTapId = nil
            self.lastTextTap = .distantPast
            if model.hasSelectedItems {
                model.clearSelection()
                markLiveOverlayNeedsDisplay()
                return
            }
            model.beginTextEditing(at: cp)
            syncInlineTextEditor()
            committedLayer.setNeedsDisplay()
            return
        }

        let startPt = toCanvas(touch.location(in: self))
        if touch.type == .pencil {
            updateToolShadow(
                at: lastTouchPoint,
                azimuth: touch.azimuthAngle(in: self),
                altitude: touch.altitudeAngle,
                zOffset: 0,
                isTouching: true
            )
        } else {
            toolShadowController.hide()
        }
        if model.currentTool == .eraser {
            model.eraserHoverCanvasPoint = startPt
            showEraserPointer(atViewPoint: lastTouchPoint, isErasing: true)
        } else {
            if model.eraserHoverCanvasPoint != nil {
                model.eraserHoverCanvasPoint = nil
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            hoverIndicatorLayer.isHidden = true
            CATransaction.commit()
        }
        model.beginStroke(at: startPt, isEraser: model.currentTool == .eraser)
        if model.currentTool == .pen || model.currentTool == .sharpie || model.currentTool == .highlighter {
            scheduleShapeHoldCheck(at: lastTouchPoint)
        }
        lastDirtyStrokePointCount = 0
        if model.currentStroke?.isHighlighter == true {
            committedLayer.setNeedsDisplay()
        } else if let stroke = model.currentStroke {
            invalidateLiveStrokeDirtyRect(for: stroke)
        } else {
            markLiveOverlayNeedsDisplay()
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let model = model else { return }
        let touch: UITouch
        if isPencilActive {
            guard let pt = touches.first(where: { $0.type == .pencil }) else { return }
            touch = pt
        } else {
            guard let first = touches.first else { return }
            touch = first
        }
        lastTouchPoint = touch.location(in: self)
        if let textDrag = pdfTextSelectionDrag, let pdf = model.pdfDocument {
            let cp = toCanvas(lastTouchPoint)
            let pr = pdf.pageRect(at: textDrag.pageIndex)
            let nx = min(max((cp.x - pr.minX) / max(pr.width, 1), 0), 1)
            let ny = min(max((cp.y - pr.minY) / max(pr.height, 1), 0), 1)
            model.activePDFTextSelection = PDFTextEngine.selectText(
                from: textDrag.startNorm,
                to: CGPoint(x: nx, y: ny),
                pageIndex: textDrag.pageIndex,
                in: pdf.pdfData
            )
            committedLayer.setNeedsDisplay()
            return
        }
        if let drag = model.activePDFRedactionDrag, let pdf = model.pdfDocument {
            let cp = toCanvas(lastTouchPoint)
            let pr = pdf.pageRect(at: drag.pageIndex)
            let nx = (cp.x - pr.minX) / max(pr.width, 1)
            let ny = (cp.y - pr.minY) / max(pr.height, 1)
            model.updatePDFRedactionDrag(to: CGPoint(x: nx, y: ny))
            markLiveOverlayNeedsDisplay()
            return
        }
        if let overlayDrag = draggingPDFOverlay, let pdf = model.pdfDocument {
            let cp = toCanvas(lastTouchPoint)
            switch overlayDrag {
            case .loupe(let id, let pageIdx, let offsetNorm):
                if var loupe = pdf.loupes.first(where: { $0.id == id }) {
                    let pr = pdf.pageRect(at: pageIdx)
                    let nx = Double((cp.x - pr.minX) / max(pr.width, 1)) - Double(offsetNorm.x)
                    let ny = Double((cp.y - pr.minY) / max(pr.height, 1)) - Double(offsetNorm.y)
                    loupe.centerX = min(max(nx, 0.04), 0.96)
                    loupe.centerY = min(max(ny, 0.04), 0.96)
                    model.updatePDFLoupe(loupe, recordUndo: false)
                    committedLayer.setNeedsDisplay()
                    markLiveOverlayNeedsDisplay()
                }
            case .redaction(let id, let pageIdx, let offsetNorm):
                if var red = pdf.redactions.first(where: { $0.id == id }) {
                    let pr = pdf.pageRect(at: pageIdx)
                    let nx = Double((cp.x - pr.minX) / max(pr.width, 1)) - Double(offsetNorm.x)
                    let ny = Double((cp.y - pr.minY) / max(pr.height, 1)) - Double(offsetNorm.y)
                    red.rect.x = min(max(nx, 0), max(0, 1 - red.rect.width))
                    red.rect.y = min(max(ny, 0), max(0, 1 - red.rect.height))
                    model.updatePDFRedaction(red, recordUndo: false)
                    committedLayer.setNeedsDisplay()
                    markLiveOverlayNeedsDisplay()
                }
            }
            return
        }
        #if os(iOS) && !targetEnvironment(macCatalyst)
        if touch.type == .pencil {
            hasUsedPencil = true
        }
        let pencilModeActive = model.isPDFMode
            ? hasUsedPencil
            : (model.appSettings.pencilOnly || hasUsedPencil)
        guard !pencilModeActive || touch.type == .pencil || model.currentTool.isSelectionTool || model.currentTool == .text else { return }
        #endif

        if model.currentTool == .fill {
            if touch.type == .pencil {
                updateToolShadow(
                    at: lastTouchPoint,
                    azimuth: touch.azimuthAngle(in: self),
                    altitude: touch.altitudeAngle,
                    zOffset: 0,
                    isTouching: true
                )
            } else {
                toolShadowController.hide()
            }
            model.addFillDrawPoint(toCanvas(touch.location(in: self)))
            markLiveOverlayNeedsDisplay()
            return
        }

        if model.currentTool == .text {
            if model.isRotating {
                let wasLive = model.liveTransformActive
                let cur = toCanvas(touch.location(in: self))
                model.updateRotate(to: cur, snapTo15Degrees: false)
                if !model.liveTransformActive || !wasLive {
                    committedLayer.setNeedsDisplay()
                }
                markLiveOverlayNeedsDisplay()
            } else if model.isMoving {
                let wasLive = model.liveTransformActive
                let cur = toCanvas(touch.location(in: self))
                let delta = CGSize(width: cur.x - model.lastMovePoint.x, height: cur.y - model.lastMovePoint.y)
                model.moveSelected(by: delta)
                model.lastMovePoint = cur
                if !model.liveTransformActive || !wasLive {
                    committedLayer.setNeedsDisplay()
                }
                markLiveOverlayNeedsDisplay()
            }
            return
        }

        if model.currentTool == .shape {
            model.updateShape(to: toCanvas(touch.location(in: self)), constrain: false, scale: scale)
            markLiveOverlayNeedsDisplay()
            return
        }

        if model.currentTool.isSelectionTool {
            if model.showDeleteMenu { return }
            if let mStart = marqueeStartPoint {
                model.updateMarqueeSelection(from: mStart, to: toCanvas(touch.location(in: self)))
                markLiveOverlayNeedsDisplay()
                return
            }
            if model.isQuickConnecting {
                model.updateShape(to: toCanvas(touch.location(in: self)), constrain: false, scale: scale)
                markLiveOverlayNeedsDisplay()
                return
            }
            if let start = model.pendingDeselectPoint {
                let cur = toCanvas(touch.location(in: self))
                let threshold = 6 / max(scale, 0.1)
                if GeometryEngine.distanceSquared(start, cur) > threshold * threshold {
                    model.pendingDeselectPoint = nil
                    model.beginLasso(at: start)
                    model.addLassoPoint(cur)
                    markLiveOverlayNeedsDisplay()
                }
                return
            }
            if model.isRotating {
                let wasLive = model.liveTransformActive
                let cur = toCanvas(touch.location(in: self))
                model.updateRotate(to: cur, snapTo15Degrees: false)
                if !model.liveTransformActive || !wasLive {
                    committedLayer.setNeedsDisplay()
                }
                markLiveOverlayNeedsDisplay()
            } else if model.isMoving || model.isResizing {
                let wasLive = model.liveTransformActive
                let cur = toCanvas(touch.location(in: self))
                let delta = CGSize(width: cur.x - model.lastMovePoint.x, height: cur.y - model.lastMovePoint.y)
                model.moveSelected(by: delta, scale: scale)
                model.lastMovePoint = cur
                if !model.liveTransformActive || !wasLive {
                    committedLayer.setNeedsDisplay()
                }
                markLiveOverlayNeedsDisplay()
            } else if !model.selectedImageIds.isEmpty || !model.selectedShapeIds.isEmpty || !model.selectedTextIds.isEmpty {
                // Selected object — ignore touch moves unless dragging/resizing
            } else {
                let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
                for ct in coalesced {
                    model.addLassoPoint(toCanvas(ct.location(in: self)))
                }
                markLiveOverlayNeedsDisplay()
            }
            return
        }

        guard model.currentStroke != nil else { return }

        if touch.type == .pencil {
            updateToolShadow(
                at: lastTouchPoint,
                azimuth: touch.azimuthAngle(in: self),
                altitude: touch.altitudeAngle,
                zOffset: 0,
                isTouching: true
            )
        }
        if model.currentTool == .eraser {
            model.eraserHoverCanvasPoint = toCanvas(lastTouchPoint)
            showEraserPointer(atViewPoint: lastTouchPoint, isErasing: true)
        }

        if model.currentTool == .pen || model.currentTool == .sharpie || model.currentTool == .highlighter {
            if hypot(lastTouchPoint.x - shapeHoldAnchor.x, lastTouchPoint.y - shapeHoldAnchor.y) > 6 {
                scheduleShapeHoldCheck(at: lastTouchPoint)
            }
        }

        let coalesced = event?.coalescedTouches(for: touch) ?? [touch]
        for ct in coalesced {
            model.addPoint(toCanvas(ct.location(in: self)))
        }
        if model.currentStroke?.isHighlighter == true {
            committedLayer.setNeedsDisplay()
        } else if let stroke = model.currentStroke {
            invalidateLiveStrokeDirtyRect(for: stroke)
        } else {
            markLiveOverlayNeedsDisplay()
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        shapeHoldWorkItem?.cancel()
        shapeHoldWorkItem = nil
        lastDirtyStrokePointCount = 0
        if isPencilActive {
            guard touches.contains(where: { $0.type == .pencil }) else { return }
            isPencilActive = false
            lastPencilEndTime = CACurrentMediaTime()
        }
        isTouchActive = false
        if pdfTextSelectionDrag != nil {
            pdfTextSelectionDrag = nil
            model?.isDraggingPDFTextSelection = false
            committedLayer.setNeedsDisplay()
            return
        }
        if model?.activePDFRedactionDrag != nil {
            model?.commitPDFRedactionDrag()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            return
        }
        if draggingPDFOverlay != nil {
            draggingPDFOverlay = nil
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool == .text {
            if model?.isRotating == true {
                model?.commitRotate()
                committedLayer.setNeedsDisplay()
            } else if model?.isMoving == true {
                model?.commitMove()
                committedLayer.setNeedsDisplay()
            }
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool.isSelectionTool == true {
            if model?.showDeleteMenu == true { return }
            if marqueeStartPoint != nil {
                marqueeStartPoint = nil
                model?.endMarqueeSelection(scale: scale)
            } else if model?.isQuickConnecting == true {
                model?.endShape()
                committedLayer.setNeedsDisplay()
            } else if let tapPt = model?.pendingDeselectPoint {
                model?.pendingDeselectPoint = nil
                _ = model?.selectElement(at: tapPt, scale: scale)
            } else if model?.isRotating == true {
                model?.commitRotate()
                committedLayer.setNeedsDisplay()
            } else if model?.isMoving == true || model?.isResizing == true {
                model?.commitMove()
                committedLayer.setNeedsDisplay()
            } else {
                model?.endLasso(scale: scale)
            }
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool == .fill {
            if model?.endFillDraw(scale: scale) == true {
                committedLayer.setNeedsDisplay()
            }
            hideHoverIndicator()
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool == .text {
            hideHoverIndicator()
            return
        }
        if model?.currentTool == .shape {
            model?.endShape()
            hideHoverIndicator()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            return
        }
        model?.endStroke()
        if isPencilHovering, let model, shouldShowEraserPointer(for: model) {
            let hp = model.lastPencilHoverScreenPoint ?? lastTouchPoint
            model.eraserHoverCanvasPoint = toCanvas(hp)
            showEraserPointer(atViewPoint: hp, isErasing: false)
        } else {
            if model?.eraserHoverCanvasPoint != nil {
                model?.eraserHoverCanvasPoint = nil
            }
            hideHoverIndicator()
        }
        committedLayer.setNeedsDisplay()
        markLiveOverlayNeedsDisplay()
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        shapeHoldWorkItem?.cancel()
        shapeHoldWorkItem = nil
        lastDirtyStrokePointCount = 0
        if isPencilActive {
            guard touches.contains(where: { $0.type == .pencil }) else { return }
            isPencilActive = false
            lastPencilEndTime = CACurrentMediaTime()
        }
        isTouchActive = false
        if model?.currentTool == .text {
            if model?.isRotating == true {
                model?.commitRotate()
                committedLayer.setNeedsDisplay()
            } else if model?.isMoving == true {
                model?.commitMove()
                committedLayer.setNeedsDisplay()
            }
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool.isSelectionTool == true {
            marqueeStartPoint = nil
            model?.selectionMarqueeRect = nil
            model?.pendingDeselectPoint = nil
            if model?.isRotating == true {
                model?.commitRotate()
                committedLayer.setNeedsDisplay()
            } else if model?.isMoving == true || model?.isResizing == true {
                model?.commitMove()
                committedLayer.setNeedsDisplay()
            } else {
                model?.endLasso(scale: scale)
            }
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool == .fill {
            if model?.endFillDraw(scale: scale) == true {
                committedLayer.setNeedsDisplay()
            }
            hideHoverIndicator()
            markLiveOverlayNeedsDisplay()
            return
        }
        if model?.currentTool == .text {
            hideHoverIndicator()
            return
        }
        if model?.currentTool == .shape {
            model?.endShape()
            hideHoverIndicator()
            committedLayer.setNeedsDisplay()
            markLiveOverlayNeedsDisplay()
            return
        }
        let gestureCancelled = pinchGesture.state == .began || pinchGesture.state == .changed
            || panGesture.state == .began || panGesture.state == .changed
            || fingerPanGesture.state == .began || fingerPanGesture.state == .changed
        if let stroke = model?.currentStroke,
           stroke.points.count <= 1 || (gestureCancelled && stroke.points.count <= 4) {
            model?.currentStroke = nil
            model?.activeDrawingPDFPageIndex = nil
        } else {
            model?.endStroke()
        }
        if isPencilHovering, let model, shouldShowEraserPointer(for: model) {
            let hp = model.lastPencilHoverScreenPoint ?? lastTouchPoint
            model.eraserHoverCanvasPoint = toCanvas(hp)
            showEraserPointer(atViewPoint: hp, isErasing: false)
        } else {
            if model?.eraserHoverCanvasPoint != nil {
                model?.eraserHoverCanvasPoint = nil
            }
            hideHoverIndicator()
        }
        committedLayer.setNeedsDisplay()
        markLiveOverlayNeedsDisplay()
    }

    // MARK: - Gestures

    @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
        if gesture.state == .began {
            pinchCumulativeScale = 1.0
            pinchDidExceedZoomThreshold = false
            isPinchZooming = false
            gesture.scale = 1.0
            return
        }
        if gesture.state == .ended || gesture.state == .cancelled || gesture.state == .failed {
            let wasZooming = isPinchZooming
            if wasZooming {
                lastPinchZoomTime = CACurrentMediaTime()
            }
            isPinchZooming = false
            pinchCumulativeScale = 1.0
            pinchDidExceedZoomThreshold = false
            if wasZooming
                && panGesture.state != .began && panGesture.state != .changed
                && fingerPanGesture.state != .began && fingerPanGesture.state != .changed {
                applyPDFClampIfNeeded()
                syncCurrentPDFPageImmediately()
                settleOrDeferInteractivePan()
            }
            return
        }
        guard gesture.state == .changed else { return }
        guard gesture.numberOfTouches >= 2 else {
            gesture.scale = 1.0
            return
        }
        pinchCumulativeScale *= gesture.scale
        if !pinchDidExceedZoomThreshold {
            guard DrawingModel.isIntentionalPinchZoom(cumulativeScale: pinchCumulativeScale) else {
                gesture.scale = 1.0
                return
            }
            pinchDidExceedZoomThreshold = true
            model?.notifyZoomInteraction()
        } else if abs(gesture.scale - 1.0) > 0.002 || model?.isCanvasZoomLocked == true {
            model?.notifyZoomInteraction()
        }
        if model?.isCanvasZoomLocked == true {
            gesture.scale = 1
            return
        }
        isPinchZooming = true
        stopSceneAnimation()
        stopScrollInertia(syncPage: false)
        let oldScale = max(scale, 0.01)
        let loc = gesture.location(in: self)
        if let pdf = model?.pdfDocument {
            model?.pdfZoomMode = .free
            let proposedScale = oldScale * gesture.scale
            let canvasX = (loc.x - offset.width) / oldScale
            let canvasY = (loc.y - offset.height) / oldScale
            let clamped = pdf.clampedViewport(
                offset: CGSize(width: loc.x - canvasX * proposedScale, height: loc.y - canvasY * proposedScale),
                scale: proposedScale,
                viewportSize: bounds.size,
                currentPageIndex: model?.currentPDFPageIndex ?? 0
            )
            scale = clamped.scale
            offset = clamped.offset
            applyPDFClampIfNeeded()
        } else {
            let next = ViewportZoomMath.zoomedViewport(
                offset: offset,
                scale: oldScale,
                factor: gesture.scale,
                anchorInView: loc,
                minScale: 0.3,
                maxScale: 5.0
            )
            scale = next.scale
            offset = next.offset
        }
        gesture.scale = 1
        updateInteractiveViewportLayer()
    }

    @objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
        if gesture === fingerPanGesture {
            if gesture.state == .began {
                stopSceneAnimation()
                panVelocityTracker.reset()
                fingerPanStartTime = CACurrentMediaTime()
                fingerPanStartOffset = offset
                fingerPanMovedPastDeadzone = false
                return
            }
            if gesture.state == .ended || gesture.state == .cancelled {
                if fingerPanMovedPastDeadzone {
                    let trackedVel = panVelocityTracker.velocity(at: CACurrentMediaTime())
                    let releaseVel = panVelocityTracker.sampleCount >= 2 ? trackedVel : gesture.velocity(in: self)
                    startScrollInertia(velocity: releaseVel)
                } else {
                    if model?.isPDFScrollingFast == true {
                        model?.isPDFScrollingFast = false
                    }
                    syncCurrentPDFPageImmediately()
                    settleOrDeferInteractivePan()
                }
                return
            }
            guard gesture.state == .changed else { return }
            if isPencilActive || isPencilHovering || (CACurrentMediaTime() - lastPencilEndTime) < 0.35
                || panGesture.state == .began || panGesture.state == .changed
                || pinchGesture.state == .began || pinchGesture.state == .changed {
                gesture.isEnabled = false
                gesture.isEnabled = true
                return
            }
            let t = gesture.translation(in: self)
            if !fingerPanMovedPastDeadzone {
                // Ignore subtle resting-palm micro-jitter (lower threshold when PDF reading/zoom-lock scrolling)
                let fastScroll = model?.isPDFMode == true && (model?.isPDFZoomLocked == true || model?.isPDFAnnotationMode == false)
                let deadzone: CGFloat = fastScroll ? 4 : 10
                guard hypot(t.x, t.y) >= deadzone else { return }
                fingerPanMovedPastDeadzone = true
            }
            stopSceneAnimation()
            let now = CACurrentMediaTime()
            panVelocityTracker.record(delta: CGSize(width: t.x, height: t.y), timestamp: now)
            let vel = panVelocityTracker.sampleCount >= 2
                ? panVelocityTracker.velocity(at: now)
                : gesture.velocity(in: self)
            let nextFast = hypot(vel.x, vel.y) > 900
            if model?.isPDFScrollingFast != nextFast {
                model?.isPDFScrollingFast = nextFast
            }
            applyInteractivePDFPan(dx: t.x, dy: t.y)
            gesture.setTranslation(.zero, in: self)
            updateInteractiveViewportLayer()
            return
        }

        if gesture.state == .began {
            stopSceneAnimation()
            panVelocityTracker.reset()
            return
        }
        if gesture.state == .ended || gesture.state == .cancelled {
            if isPinchZooming || (CACurrentMediaTime() - lastPinchZoomTime) < 0.25 {
                if model?.isPDFScrollingFast == true {
                    model?.isPDFScrollingFast = false
                }
                if pinchGesture.state != .began && pinchGesture.state != .changed {
                    applyPDFClampIfNeeded()
                    syncCurrentPDFPageImmediately()
                    settleOrDeferInteractivePan()
                }
                return
            }
            let trackedVel = panVelocityTracker.velocity(at: CACurrentMediaTime())
            let releaseVel = panVelocityTracker.sampleCount >= 2 ? trackedVel : gesture.velocity(in: self)
            startScrollInertia(velocity: releaseVel)
            return
        }
        guard gesture.state == .changed else { return }
        guard gesture.numberOfTouches == 2 else {
            gesture.setTranslation(.zero, in: self)
            return
        }
        stopSceneAnimation()
        let t = gesture.translation(in: self)
        let now = CACurrentMediaTime()
        panVelocityTracker.record(delta: CGSize(width: t.x, height: t.y), timestamp: now)
        let vel = panVelocityTracker.sampleCount >= 2
            ? panVelocityTracker.velocity(at: now)
            : gesture.velocity(in: self)
        let nextFast = hypot(vel.x, vel.y) > 900
        if model?.isPDFScrollingFast != nextFast {
            model?.isPDFScrollingFast = nextFast
        }
        applyInteractivePDFPan(dx: t.x, dy: t.y)
        gesture.setTranslation(.zero, in: self)
        updateInteractiveViewportLayer()
    }
}

// MARK: - Gesture Recognizer Delegate (iOS)

extension DrawingCanvasView: UIGestureRecognizerDelegate {
    private var isPencilRecentlyActive: Bool {
        isPencilActive || isPencilHovering || (CACurrentMediaTime() - lastPencilEndTime) < 0.35
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if gestureRecognizer === pinchGesture || gestureRecognizer === panGesture {
            if touch.type == .pencil { return false }
        }
        if gestureRecognizer === fingerPanGesture {
            guard touch.type == .direct else { return false }
            // Reject large palm contacts (fingertips are typically 15–28 pt; palms are 35–90+ pt)
            if touch.majorRadius > 32 { return false }
            if isPencilRecentlyActive { return false }
        }
        return true
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === pinchGesture {
            return true
        }
        if gestureRecognizer === panGesture {
            return true
        }
        if gestureRecognizer === fingerPanGesture {
            guard let model else { return false }
            guard model.appSettings.touchPanMode == .singleFinger else { return false }
            guard !isPencilRecentlyActive else { return false }
            guard panGesture.state == .possible && pinchGesture.state == .possible else { return false }
            if model.isPDFMode && !model.isPDFAnnotationMode {
                return true
            }
            let pencilModeActive = model.isPDFMode
                ? hasUsedPencil
                : (model.appSettings.pencilOnly || hasUsedPencil)
            return pencilModeActive && !model.currentTool.isSelectionTool && model.currentTool != .text
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        (gestureRecognizer === pinchGesture && otherGestureRecognizer === panGesture) ||
        (gestureRecognizer === panGesture && otherGestureRecognizer === pinchGesture)
    }
}

// MARK: - Inline TextView (iOS) with Markdown Formatting Shortcuts

final class InlineCanvasUITextView: UITextView {
    var onCommit: (() -> Void)?
    var onCancel: (() -> Void)?
    var onRichCommand: ((TextRichFormatCommand) -> Void)?

    override func toggleBoldface(_ sender: Any?) {
        onRichCommand?(.toggleBold)
    }

    override func toggleItalics(_ sender: Any?) {
        onRichCommand?(.toggleItalic)
    }

    override func toggleUnderline(_ sender: Any?) {
        onRichCommand?(.toggleUnderline)
    }

    override var keyCommands: [UIKeyCommand]? {
        var cmds = super.keyCommands ?? []
        let strike = UIKeyCommand(input: "x", modifierFlags: [.command, .shift], action: #selector(handleStrikethroughShortcut))
        strike.wantsPriorityOverSystemBehavior = true
        let code = UIKeyCommand(input: "e", modifierFlags: .command, action: #selector(handleCodeShortcut))
        code.wantsPriorityOverSystemBehavior = true
        let codeTick = UIKeyCommand(input: "`", modifierFlags: .command, action: #selector(handleCodeShortcut))
        codeTick.wantsPriorityOverSystemBehavior = true
        let sup = UIKeyCommand(input: ".", modifierFlags: [.command, .shift], action: #selector(handleSuperscriptShortcut))
        sup.wantsPriorityOverSystemBehavior = true
        let sub = UIKeyCommand(input: ",", modifierFlags: [.command, .shift], action: #selector(handleSubscriptShortcut))
        sub.wantsPriorityOverSystemBehavior = true
        let cmdCommit = UIKeyCommand(input: "\r", modifierFlags: .command, action: #selector(handleCmdReturnCommit))
        cmdCommit.wantsPriorityOverSystemBehavior = true
        let tabInsert = UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(handleTabInsert))
        tabInsert.wantsPriorityOverSystemBehavior = true
        let escCommit = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(handleEscapeCommit))
        escCommit.wantsPriorityOverSystemBehavior = true
        cmds.append(contentsOf: [strike, code, codeTick, sup, sub, cmdCommit, tabInsert, escCommit])
        return cmds
    }

    @objc private func handleStrikethroughShortcut() {
        onRichCommand?(.toggleStrikethrough)
    }

    @objc private func handleCodeShortcut() {
        onRichCommand?(.toggleCode)
    }

    @objc private func handleSuperscriptShortcut() {
        onRichCommand?(.toggleSuperscript)
    }

    @objc private func handleSubscriptShortcut() {
        onRichCommand?(.toggleSubscript)
    }

    @objc private func handleCmdReturnCommit() {
        onCommit?()
    }

    @objc private func handleTabInsert() {
        insertText("\t")
    }

    @objc private func handleEscapeCommit() {
        onCommit?()
    }
}

// MARK: - Inline TextView Delegate (iOS)

extension DrawingCanvasView: UITextViewDelegate {
    func textViewDidChange(_ textView: UITextView) {
        guard let model else { return }
        model.editingTextDraft = MarkdownTextEngine.markdown(
            from: textView.textStorage,
            baseBold: model.editingTextIsBold
        )
        model.editingTextSelection = textView.selectedRange
        model.activeTextFormatState = MarkdownTextEngine.activeFormatState(
            in: textView.textStorage,
            selectedRange: textView.selectedRange,
            typingAttributes: textView.typingAttributes,
            baseBold: model.editingTextIsBold
        )
        positionInlineTextEditor()
    }

    func textViewDidChangeSelection(_ textView: UITextView) {
        guard let model, model.isEditingText else { return }
        model.editingTextSelection = textView.selectedRange
        model.activeTextFormatState = MarkdownTextEngine.activeFormatState(
            in: textView.textStorage,
            selectedRange: textView.selectedRange,
            typingAttributes: textView.typingAttributes,
            baseBold: model.editingTextIsBold
        )
    }

    func textViewDidEndEditing(_ textView: UITextView) {
        guard let model, model.isEditingText else { return }
        model.editingTextDraft = MarkdownTextEngine.markdown(
            from: textView.textStorage,
            baseBold: model.editingTextIsBold
        )
        model.commitTextEditing()
        syncInlineTextEditor()
        committedLayer.setNeedsDisplay()
        markLiveOverlayNeedsDisplay()
    }
}

// MARK: - macOS Canvas

#else

/// Isolated viewport state so 120Hz trackpad pan/zoom events invalidate ONLY the
/// leaf canvas layers that read `offset`/`scale` — never `CanvasView.body`.
@Observable
private final class MacViewportState {
    var offset: CGSize = .zero
    var scale: CGFloat = 1.0
    var isInteractivePanning: Bool = false
}

/// Vsync-coalesced pan & zoom batcher for macOS trackpad/mouse events.
@MainActor
private final class MacScrollCoalescer: NSObject {
    private var displayLink: CADisplayLink?
    private var pendingDx: CGFloat = 0
    private var pendingDy: CGFloat = 0
    private var hasPendingPan: Bool = false
    private var pendingZoomFactor: CGFloat = 1.0
    private var pendingZoomAnchor: CGPoint = .zero
    private var hasPendingZoom: Bool = false
    var onFlush: ((CGSize, (factor: CGFloat, anchor: CGPoint)?) -> Void)?

    func enqueuePan(dx: CGFloat, dy: CGFloat, in view: NSView?) {
        pendingDx += dx
        pendingDy += dy
        hasPendingPan = true
        scheduleIfNeeded(in: view)
    }

    func enqueueZoom(factor: CGFloat, anchor: CGPoint, in view: NSView?) {
        pendingZoomFactor *= factor
        pendingZoomAnchor = anchor
        hasPendingZoom = true
        scheduleIfNeeded(in: view)
    }

    private func scheduleIfNeeded(in view: NSView?) {
        guard displayLink == nil else { return }
        let link: CADisplayLink?
        if let view {
            link = view.displayLink(target: self, selector: #selector(tick(_:)))
        } else if let screen = NSScreen.main {
            link = screen.displayLink(target: self, selector: #selector(tick(_:)))
        } else {
            link = nil
        }
        if let link {
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            displayLink = link
        } else {
            flushImmediately()
        }
    }

    @objc private func tick(_ link: CADisplayLink) {
        flushPending()
        if !hasPendingPan && !hasPendingZoom {
            link.invalidate()
            displayLink = nil
        }
    }

    func flushImmediately() {
        displayLink?.invalidate()
        displayLink = nil
        flushPending()
    }

    private func flushPending() {
        guard hasPendingPan || hasPendingZoom else { return }
        let delta = hasPendingPan ? CGSize(width: pendingDx, height: pendingDy) : .zero
        let zoom: (factor: CGFloat, anchor: CGPoint)? = hasPendingZoom
            ? (factor: pendingZoomFactor, anchor: pendingZoomAnchor)
            : nil
        pendingDx = 0
        pendingDy = 0
        hasPendingPan = false
        pendingZoomFactor = 1.0
        pendingZoomAnchor = .zero
        hasPendingZoom = false
        onFlush?(delta, zoom)
    }

    func invalidate() {
        displayLink?.invalidate()
        displayLink = nil
        pendingDx = 0
        pendingDy = 0
        hasPendingPan = false
        pendingZoomFactor = 1.0
        pendingZoomAnchor = .zero
        hasPendingZoom = false
        onFlush = nil
    }
}

/// Isolated background layer — uses an O(1) GPU tiled image for dots, ruled, and grid.
private struct BackgroundGridCanvas: View {
    let background: CanvasBackground
    let backgroundSize: CGFloat
    let isDarkMode: Bool
    let isWarmPaper: Bool
    let isPDFMode: Bool
    let viewport: MacViewportState
    let tileCache: BackgroundGridTileCache

    var body: some View {
        Canvas { context, size in
            if isPDFMode {
                context.fill(
                    Path(CGRect(origin: .zero, size: size)),
                    with: .color(PDFCanvasRenderer.deskBackdropColor(isDarkMode: isDarkMode))
                )
                return
            }
            let offset = viewport.offset
            let safeScale = max(viewport.scale, 0.01)
            let spacing: CGFloat = max(backgroundSize, 8) * safeScale
            let bg = isDarkMode
                ? Color.black
                : (isWarmPaper ? Color(red: 250/255, green: 245/255, blue: 235/255) : Color.white)
            let fg = isDarkMode
                ? Color(red: 56/255, green: 56/255, blue: 58/255)
                : (isWarmPaper ? Color(red: 196/255, green: 184/255, blue: 164/255).opacity(0.45) : Color.gray.opacity(0.2))
            let gridFg = isDarkMode
                ? Color(red: 74/255, green: 74/255, blue: 78/255)
                : (isWarmPaper ? Color(red: 170/255, green: 156/255, blue: 132/255).opacity(0.62) : Color.gray.opacity(0.32))

            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(bg))

            guard background != .none else { return }

            let backingScale = NSScreen.main?.backingScaleFactor ?? 2.0
            if background == .dots,
               let tile = tileCache.tile(
                background: background,
                isDarkMode: isDarkMode,
                isWarmPaper: isWarmPaper,
                spacing: spacing,
                displayScale: backingScale
            ) {
                let ox = offset.width.truncatingRemainder(dividingBy: tile.tileWidth)
                let oy = offset.height.truncatingRemainder(dividingBy: tile.tileHeight)
                let sx = ox < 0 ? ox + tile.tileWidth : ox
                let sy = oy < 0 ? oy + tile.tileHeight : oy
                context.fill(
                    Path(CGRect(origin: .zero, size: size)),
                    with: .tiledImage(
                        Image(decorative: tile.image, scale: min(max(backingScale, 1.0), 3.0)),
                        origin: CGPoint(x: sx, y: sy),
                        scale: tile.renderScale
                    )
                )
                return
            }

            switch background {
            case .none: break
            case .grid:
                let thickness = BackgroundLineGeometry.lineThickness(displayScale: backingScale)
                let xs = BackgroundLineGeometry.snappedStrokeCenters(
                    offset: offset.width,
                    span: size.width,
                    spacing: spacing,
                    displayScale: backingScale
                )
                let ys = BackgroundLineGeometry.snappedStrokeCenters(
                    offset: offset.height,
                    span: size.height,
                    spacing: spacing,
                    displayScale: backingScale
                )
                let gridPath = Path { path in
                    for x in xs {
                        path.move(to: CGPoint(x: x, y: 0))
                        path.addLine(to: CGPoint(x: x, y: size.height))
                    }
                    for y in ys {
                        path.move(to: CGPoint(x: 0, y: y))
                        path.addLine(to: CGPoint(x: size.width, y: y))
                    }
                }
                context.stroke(gridPath, with: .color(gridFg), style: StrokeStyle(lineWidth: thickness, dash: [3, 6]))
            case .dots:
                let dotCGColor: CGColor
                if isDarkMode {
                    dotCGColor = CGColor(srgbRed: 56/255, green: 56/255, blue: 58/255, alpha: 1)
                } else if isWarmPaper {
                    dotCGColor = CGColor(srgbRed: 196/255, green: 184/255, blue: 164/255, alpha: 0.45)
                } else {
                    dotCGColor = NSColor(fg).usingColorSpace(.sRGB)?.cgColor
                        ?? CGColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 0.2)
                }
                var drewPattern = false
                context.withCGContext { cgCtx in
                    drewPattern = DotGridPatternRenderer.fill(
                        in: cgCtx,
                        rect: CGRect(origin: .zero, size: size),
                        spacing: spacing,
                        offset: offset,
                        radius: 1.5,
                        color: dotCGColor
                    )
                }
                if !drewPattern {
                    let dotsPath = dotGrid(spacing: spacing, size: size, offset: offset)
                    context.fill(dotsPath, with: .color(fg))
                }
            case .ruled:
                let thickness = BackgroundLineGeometry.lineThickness(displayScale: backingScale)
                let ys = BackgroundLineGeometry.snappedLineOrigins(
                    offset: offset.height,
                    span: size.height,
                    spacing: spacing,
                    displayScale: backingScale
                )
                let ruledPath = Path { path in
                    for y in ys {
                        path.addRect(CGRect(x: 0, y: y, width: size.width, height: thickness))
                    }
                }
                context.fill(ruledPath, with: .color(fg))
            }
        }
    }

    private func gridLines(spacing: CGFloat, size: CGSize, offset: CGSize) -> Path {
        Path { path in
            let ox = offset.width.truncatingRemainder(dividingBy: spacing)
            let oy = offset.height.truncatingRemainder(dividingBy: spacing)
            let sx = ox < 0 ? ox + spacing : ox
            let sy = oy < 0 ? oy + spacing : oy
            var x = sx
            while x < size.width {
                path.move(to: CGPoint(x: x, y: 0)); path.addLine(to: CGPoint(x: x, y: size.height)); x += spacing
            }
            var y = sy
            while y < size.height {
                path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: size.width, y: y)); y += spacing
            }
        }
    }

    private func ruledLines(spacing: CGFloat, size: CGSize, offset: CGSize) -> Path {
        Path { path in
            let oy = offset.height.truncatingRemainder(dividingBy: spacing)
            let sy = oy < 0 ? oy + spacing : oy
            var y = sy
            while y < size.height {
                path.move(to: CGPoint(x: 0, y: y)); path.addLine(to: CGPoint(x: size.width, y: y)); y += spacing
            }
        }
    }

    private func dotGrid(spacing: CGFloat, size: CGSize, offset: CGSize) -> Path {
        Path { path in
            let ox = offset.width.truncatingRemainder(dividingBy: spacing)
            let oy = offset.height.truncatingRemainder(dividingBy: spacing)
            let sx = ox < 0 ? ox + spacing : ox
            let sy = oy < 0 ? oy + spacing : oy
            let r: CGFloat = 1.5
            var x = sx
            while x < size.width {
                var y = sy
                while y < size.height {
                    path.addEllipse(in: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2))
                    y += spacing
                }
                x += spacing
            }
        }
    }
}

/// Isolated observable tick holder so 120–240Hz active pen/highlighter samples
/// invalidate ONLY the layer that draws them without re-evaluating `CanvasView.body`.
@Observable
private final class MacLiveCanvasTicker {
    var pointCount: Int = 0
    var liveHighlighterTick: Int = 0
}

/// Non-observed reference holder for macOS Draw-&-Hold timer state (avoids `CanvasView.body` churn).
private final class MacShapeHoldController {
    var workItem: DispatchWorkItem?
    var anchor: CGPoint = .zero

    func cancel() {
        workItem?.cancel()
        workItem = nil
    }
}

/// Reference-type pointer bridge so `DrawingInputOverlay` receives a stable handler identity
/// across pan/zoom/tick updates without recreating closures in `CanvasView.body`.
final class StablePointerBridge {
    var handler: CanvasPointerHandler?
    weak var inputView: DrawingInputOverlay.InputView?
    var isConfigured: Bool = false
}

/// Isolated committed-content layer — draws spatial-culled cached `Path`s using a
/// single GPU `GraphicsContext` transform (no 28MB CPU bitmap copy, no per-stroke
/// vertex transformation, and NEVER invalidated by mouse hover or active stroke drag!).
private struct CommittedStrokesCanvas: View {
    let model: DrawingModel
    let pathCache: StrokePathCache
    let fillPathCache: FillPathCache
    let highlighterSnapshot: LiveHighlighterSnapshotCache
    let panSnapshotCache: OverscanPanSnapshotCache
    let incrementalPath: IncrementalStrokePath
    let liveTicker: MacLiveCanvasTicker
    let committedRevision: Int
    let pdfRenderRevision: Int
    let currentPDFPageIndex: Int
    let isDarkMode: Bool
    let isWarmPaper: Bool
    let editingTextId: UUID?
    let isEditingText: Bool
    let liveTransformActive: Bool
    let viewport: MacViewportState

    var body: some View {
        Canvas { context, size in
            let _ = committedRevision
            let _ = pdfRenderRevision
            let _ = liveTicker.liveHighlighterTick
            let _ = currentPDFPageIndex
            let _ = liveTransformActive
            let offset = viewport.offset
            let safeScale = max(viewport.scale, 0.01)
            let isPanning = viewport.isInteractivePanning
            let backingScale = NSScreen.main?.backingScaleFactor ?? 2.0

            let liveHighlighter: Stroke? = (model.currentStroke?.isHighlighter == true) ? model.currentStroke : nil
            if let liveH = liveHighlighter {
                panSnapshotCache.invalidate()
                var renderedWithSnapshot = false
                context.withCGContext { cgCtx in
                    renderedWithSnapshot = highlighterSnapshot.drawWithSnapshot(
                        in: cgCtx,
                        viewSize: size,
                        displayScale: backingScale,
                        offset: offset,
                        scale: safeScale,
                        model: model,
                        liveHighlighter: liveH,
                        pathCache: pathCache,
                        fillPathCache: fillPathCache,
                        incrementalPath: incrementalPath
                    )
                }
                if renderedWithSnapshot {
                    return
                }
            } else {
                highlighterSnapshot.invalidate()
            }

            let visibleCanvasRect = CGRect(
                x: -offset.width / safeScale,
                y: -offset.height / safeScale,
                width: size.width / safeScale,
                height: size.height / safeScale
            )
            let shouldUsePanSnapshot: Bool = {
                guard isPanning, liveHighlighter == nil, !liveTransformActive, !isEditingText else {
                    return false
                }
                if model.isPDFMode || panSnapshotCache.hasCachedSnapshot { return true }
                model.spatialGrid.sync(with: model.strokes)
                let visibleIndices = model.spatialGrid.queryIndices(in: visibleCanvasRect)
                var visiblePointCount = 0
                for idx in visibleIndices {
                    visiblePointCount += model.strokes[idx].points.count
                    if visiblePointCount >= 3000 { break }
                }
                return PanOverscanLayout.shouldUseSnapshot(
                    visibleStrokeCount: visibleIndices.count,
                    shapeCount: model.shapes.count,
                    fillCount: model.fills.count,
                    imageCount: model.placedImages.count,
                    textCount: model.textLabels.count,
                    isPDFMode: model.isPDFMode,
                    visiblePointCount: visiblePointCount
                )
            }()

            if shouldUsePanSnapshot {
                let sig = OverscanPanSnapshotCache.Signature(
                    committedRevision: committedRevision,
                    pdfRenderRevision: pdfRenderRevision,
                    currentPDFPageIndex: currentPDFPageIndex,
                    isDarkMode: isDarkMode,
                    isWarmPaper: isWarmPaper,
                    isEditingText: isEditingText,
                    editingTextId: editingTextId,
                    isPDFMode: model.isPDFMode,
                    pdfScrollMode: model.pdfDocument?.scrollMode,
                    pdfAppearance: model.pdfDocument?.appearance,
                    liveTransformActive: liveTransformActive,
                    scale: 1.0,
                    viewSize: size,
                    displayScale: backingScale
                )
                if let resolved = panSnapshotCache.resolveViewportSnapshot(
                    signature: sig,
                    currentOffset: offset,
                    currentScale: safeScale,
                    viewSize: size,
                    displayScale: backingScale,
                    render: { offCtx, snapOffset, snapSize, snapScale in
                        renderCommittedScene(
                            in: offCtx,
                            size: snapSize,
                            offset: snapOffset,
                            safeScale: snapScale,
                            backingScale: backingScale,
                            liveHighlighter: nil
                        )
                    }
                ) {
                    let drawRect = ViewportZoomMath.snapshotDrawRect(
                        anchorOffset: resolved.anchorOffset,
                        anchorScale: resolved.anchorScale,
                        currentOffset: offset,
                        currentScale: safeScale,
                        layout: resolved.layout,
                        displayScale: backingScale
                    )
                    context.draw(
                        Image(decorative: resolved.image, scale: resolved.layout.effectiveScale),
                        in: drawRect
                    )
                    return
                }
            } else {
                panSnapshotCache.invalidate()
            }

            // Apply viewport transform once on the GPU GraphicsContext
            context.translateBy(x: offset.width, y: offset.height)
            context.scaleBy(x: safeScale, y: safeScale)

            if let pdf = model.pdfDocument {
                context.withCGContext { cgCtx in
                    PDFCanvasRenderer.drawCommittedPDFScene(
                        in: cgCtx,
                        model: model,
                        pdf: pdf,
                        visibleCanvasRect: visibleCanvasRect,
                        scale: safeScale,
                        displayScale: backingScale,
                        pathCache: pathCache
                    )
                }
                return
            }

            context.withCGContext { cgCtx in
                renderCommittedItems(
                    in: cgCtx,
                    visibleCanvasRect: visibleCanvasRect,
                    safeScale: safeScale,
                    liveHighlighter: liveHighlighter
                )
            }
            pathCache.pruneIfNeeded(strokes: model.strokes)
            fillPathCache.pruneIfNeeded(fills: model.fills)
        }
    }

    private func renderCommittedScene(
        in cgCtx: CGContext,
        size: CGSize,
        offset: CGSize,
        safeScale: CGFloat,
        backingScale: CGFloat,
        liveHighlighter: Stroke?
    ) {
        let visibleCanvasRect = CGRect(
            x: -offset.width / safeScale,
            y: -offset.height / safeScale,
            width: size.width / safeScale,
            height: size.height / safeScale
        )
        cgCtx.saveGState()
        cgCtx.translateBy(x: offset.width, y: offset.height)
        cgCtx.scaleBy(x: safeScale, y: safeScale)

        if let pdf = model.pdfDocument {
            PDFCanvasRenderer.drawCommittedPDFScene(
                in: cgCtx,
                model: model,
                pdf: pdf,
                visibleCanvasRect: visibleCanvasRect,
                scale: safeScale,
                displayScale: backingScale,
                pathCache: pathCache
            )
        } else {
            renderCommittedItems(
                in: cgCtx,
                visibleCanvasRect: visibleCanvasRect,
                safeScale: safeScale,
                liveHighlighter: liveHighlighter
            )
            pathCache.pruneIfNeeded(strokes: model.strokes)
            fillPathCache.pruneIfNeeded(fills: model.fills)
        }
        cgCtx.restoreGState()
    }

    private func renderCommittedItems(
        in cgCtx: CGContext,
        visibleCanvasRect: CGRect,
        safeScale: CGFloat,
        liveHighlighter: Stroke?
    ) {
        let shapeBg = StrokeRenderer.canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        model.spatialGrid.sync(with: model.strokes)
        let visibleIndices = model.spatialGrid.queryIndices(in: visibleCanvasRect)
        let visibleStrokes = visibleIndices.map { model.strokes[$0] }
        let eraserWidth = model.eraserSettings.size / safeScale
        let skipShapes: Set<UUID>? = liveTransformActive
            ? (model.liveTransformBoundConnectorIds.isEmpty
                ? model.selectedShapeIds
                : model.selectedShapeIds.union(model.liveTransformBoundConnectorIds))
            : nil

        StrokeRenderer.drawCanvasItemsInZOrder(
            in: cgCtx,
            strokes: visibleStrokes,
            placedImages: model.placedImages,
            fills: model.fills,
            shapes: model.shapes,
            textLabels: model.textLabels,
            penPresets: model.penPresets,
            sharpiePresets: model.sharpiePresets,
            highlighterPresets: model.highlighterPresets,
            fillPresets: model.fillPresets,
            shapePresets: model.shapePresets,
            textPresets: model.textPresets,
            isDarkMode: isDarkMode,
            canvasBackgroundColor: shapeBg,
            visibleRect: visibleCanvasRect,
            imageLookup: { img in
                if let cached = model.imageCache[img.id] { return cached }
                if let imgObj = ImageDecodeHelper.decodeForCanvas(img) {
                    model.imageCache[img.id] = imgObj
                    return imgObj
                }
                return nil
            },
            fillPathLookup: { fill in
                fillPathCache.entry(for: fill)?.cgPath
            },
            fillBoundsLookup: { fill in
                fillPathCache.entry(for: fill)?.bounds
            },
            pathLookup: { stroke in
                if stroke.id == liveHighlighter?.id {
                    return incrementalPath.path(for: stroke)
                }
                return pathCache.entry(for: stroke)?.cgPath
            },
            boundsLookup: { stroke in
                if stroke.id == liveHighlighter?.id {
                    return GeometryEngine.strokeBounds(stroke)
                }
                return pathCache.entry(for: stroke)?.bounds
            },
            skipTextId: isEditingText ? editingTextId : nil,
            skipStrokeIds: liveTransformActive && !model.selectedStrokeIds.isEmpty ? model.selectedStrokeIds : nil,
            skipImageIds: liveTransformActive && !model.selectedImageIds.isEmpty ? model.selectedImageIds : nil,
            skipFillIds: liveTransformActive && !model.selectedFillIds.isEmpty ? model.selectedFillIds : nil,
            skipShapeIds: (skipShapes?.isEmpty == false) ? skipShapes : nil,
            skipTextIds: liveTransformActive && !model.selectedTextIds.isEmpty ? model.selectedTextIds : nil,
            eraserWidthOverride: eraserWidth,
            extraLiveHighlighterStroke: liveHighlighter
        )
    }
}

/// Isolated live layer — draws ONLY the active in-progress stroke (via O(1)
/// `IncrementalStrokePath`), live move/rotate GPU preview, handles, and rotation knob.
/// Dashed marching-ants outlines live in `MacMarchingAntsOverlay` (`CAShapeLayer`) so
/// idle selections consume 0% SwiftUI/CPU redraws.
private struct LiveInteractionCanvas: View {
    let model: DrawingModel
    let pathCache: StrokePathCache
    let fillPathCache: FillPathCache
    let incrementalPath: IncrementalStrokePath
    let liveTicker: MacLiveCanvasTicker
    let viewport: MacViewportState

    private var hasLiveContent: Bool {
        let _ = liveTicker.pointCount
        let hasEraserHover = model.currentTool == .eraser
            && (!model.isPDFMode || model.isPDFAnnotationMode)
            && model.activePDFOverlayTool == .none
            && !model.isEditingText
            && model.eraserHoverCanvasPoint != nil
        return model.liveTransformActive
            || (model.currentStroke != nil && model.currentStroke?.isHighlighter == false)
            || model.currentShape != nil
            || model.activeSnapTarget != nil
            || !model.fillDrawPoints.isEmpty
            || !model.selectedImageIds.isEmpty
            || !model.selectedShapeIds.isEmpty
            || (model.currentTool.isSelectionTool && model.hasSelectedItems)
            || model.selectionMarqueeRect != nil
            || model.activePDFRedactionDrag != nil
            || model.selectedPDFRedactionId != nil
            || model.selectedPDFLoupeId != nil
            || hasEraserHover
    }

    var body: some View {
        if hasLiveContent {
            Canvas { context, _ in
                let _ = liveTicker.pointCount
                let offset = viewport.offset
                let liveTFActive = model.liveTransformActive
                let liveTF = model.liveSelectionTransform
                let safeScale = max(viewport.scale, 0.01)

            // Live GPU transform preview for active selection move / rotate (zero full-board array cloning)
            if liveTFActive {
                let shapeBg = StrokeRenderer.canvasBackgroundCGColor(
                    isDarkMode: model.appSettings.isDarkMode,
                    isWarmPaper: model.appSettings.isWarmPaper
                )
                let boundConnectors = model.liveTransformedBoundConnectors()
                let selStrokes = model.selectedStrokeIds.isEmpty ? [] : model.strokes.filter { model.selectedStrokeIds.contains($0.id) }
                let selImages = model.selectedImageIds.isEmpty ? [] : model.placedImages.filter { model.selectedImageIds.contains($0.id) }
                let selFills = model.selectedFillIds.isEmpty ? [] : model.fills.filter { model.selectedFillIds.contains($0.id) }
                let selShapes = model.selectedShapeIds.isEmpty ? [] : model.shapes.filter { model.selectedShapeIds.contains($0.id) }
                let selTexts = model.selectedTextIds.isEmpty ? [] : model.textLabels.filter { model.selectedTextIds.contains($0.id) }

                context.drawLayer { layerCtx in
                    layerCtx.translateBy(x: offset.width, y: offset.height)
                    layerCtx.scaleBy(x: safeScale, y: safeScale)
                    layerCtx.withCGContext { cgCtx in
                        for conn in boundConnectors {
                            StrokeRenderer.drawShape(conn, in: cgCtx, shapePresets: model.shapePresets, canvasBackgroundColor: shapeBg)
                        }
                        cgCtx.saveGState()
                        cgCtx.concatenate(liveTF.cgAffineTransform)
                        StrokeRenderer.drawCanvasItemsInZOrder(
                            in: cgCtx,
                            strokes: selStrokes,
                            placedImages: selImages,
                            fills: selFills,
                            shapes: selShapes,
                            textLabels: selTexts,
                            penPresets: model.penPresets,
                            sharpiePresets: model.sharpiePresets,
                            highlighterPresets: model.highlighterPresets,
                            fillPresets: model.fillPresets,
                            shapePresets: model.shapePresets,
                            textPresets: model.textPresets,
                            isDarkMode: model.appSettings.isDarkMode,
                            canvasBackgroundColor: shapeBg,
                            imageLookup: { img in
                                if let cached = model.imageCache[img.id] { return cached }
                                if let imgObj = ImageDecodeHelper.decodeForCanvas(img) {
                                    model.imageCache[img.id] = imgObj
                                    return imgObj
                                }
                                return nil
                            },
                            fillPathLookup: { fillPathCache.entry(for: $0)?.cgPath },
                            fillBoundsLookup: { fillPathCache.entry(for: $0)?.bounds },
                            pathLookup: { pathCache.entry(for: $0)?.cgPath },
                            boundsLookup: { pathCache.entry(for: $0)?.bounds },
                            skipTextId: model.isEditingText ? model.editingTextId : nil
                        )
                        cgCtx.restoreGState()
                    }
                }
            }

            // Active stroke rendered with incremental exact Gaussian+Catmull-Rom path (O(1) per sample)
            // (Highlighter strokes render inside CommittedStrokesCanvas's unified transparency layer so mid-drag overlaps never darken.)
            if model.currentStroke == nil {
                incrementalPath.reset()
            }
            if let current = model.currentStroke,
               !current.isHighlighter,
               let cgPath = incrementalPath.path(for: current) {
                context.drawLayer { layerCtx in
                    layerCtx.translateBy(x: offset.width, y: offset.height)
                    layerCtx.scaleBy(x: safeScale, y: safeScale)
                    if let pageRect = model.activePDFPageRect() {
                        layerCtx.clip(to: Path(pageRect))
                    }
                    let path = Path(cgPath)
                    let singleDot = GeometryEngine.singleDotCenter(for: current.points)

                    @inline(__always)
                    func drawPathOrDot(color: Color, width: CGFloat) {
                        if let dot = singleDot {
                            let r = width / 2
                            layerCtx.fill(
                                Path(ellipseIn: CGRect(x: dot.x - r, y: dot.y - r, width: width, height: width)),
                                with: .color(color)
                            )
                        } else {
                            layerCtx.stroke(
                                path,
                                with: .color(color),
                                style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
                            )
                        }
                    }

                    if current.isEraser {
                        let diameter = max(model.eraserSettings.size, 12)
                        let trailOpacity: Double = model.appSettings.isDarkMode ? 0.24 : 0.20
                        layerCtx.drawLayer { trailCtx in
                            trailCtx.opacity = trailOpacity
                            if let dot = singleDot {
                                let r = diameter / 2
                                trailCtx.fill(
                                    Path(ellipseIn: CGRect(x: dot.x - r, y: dot.y - r, width: diameter, height: diameter)),
                                    with: .color(.red)
                                )
                            } else {
                                trailCtx.stroke(
                                    path,
                                    with: .color(.red),
                                    style: StrokeStyle(lineWidth: diameter, lineCap: .round, lineJoin: .round)
                                )
                            }
                        }
                    } else if current.isSharpie {
                        drawPathOrDot(color: current.displayColor(for: model).opacity(1.0), width: current.lineWidth + 3)
                        let usesDarkCore = model.pdfDocument.map { $0.appearance == .smartInvert } ?? model.appSettings.isDarkMode
                        let baseColor = usesDarkCore ? Color.black : Color.white
                        drawPathOrDot(color: baseColor, width: current.lineWidth)
                    } else {
                        drawPathOrDot(color: current.displayColor(for: model), width: current.lineWidth)
                    }
                }
            }

            // Active shape preview
            if let currentShape = model.currentShape {
                context.drawLayer { layerCtx in
                    layerCtx.translateBy(x: offset.width, y: offset.height)
                    layerCtx.scaleBy(x: safeScale, y: safeScale)
                    if let pageRect = model.activePDFPageRect() {
                        layerCtx.clip(to: Path(pageRect))
                    }
                    let color = currentShape.displayColor(for: model)
                    if currentShape.kind.isLineLike {
                        let shaft = Path(currentShape.makeShaftCGPath())
                        let dash = currentShape.strokeDash.dashLengths(lineWidth: currentShape.lineWidth)
                        layerCtx.stroke(
                            shaft,
                            with: .color(color),
                            style: StrokeStyle(lineWidth: currentShape.lineWidth, lineCap: .round, lineJoin: .round, dash: dash)
                        )
                        let heads = currentShape.makeArrowheadPaths()
                        if !heads.filled.isEmpty {
                            let filledPath = Path(heads.filled)
                            layerCtx.fill(filledPath, with: .color(color))
                            layerCtx.stroke(
                                filledPath,
                                with: .color(color),
                                style: StrokeStyle(lineWidth: max(1, currentShape.lineWidth * 0.5), lineCap: .round, lineJoin: .round)
                            )
                        }
                        if !heads.stroked.isEmpty {
                            layerCtx.stroke(
                                Path(heads.stroked),
                                with: .color(color),
                                style: StrokeStyle(lineWidth: currentShape.lineWidth, lineCap: .round, lineJoin: .round)
                            )
                        }
                    } else {
                        let path = Path(currentShape.makeShaftCGPath())
                        if currentShape.isFilled {
                            layerCtx.fill(path, with: .color(color.opacity(0.20)))
                        }
                        layerCtx.stroke(
                            path,
                            with: .color(color),
                            style: StrokeStyle(lineWidth: currentShape.lineWidth, lineCap: .round, lineJoin: .round)
                        )
                    }
                }
            }

            let tf = CGAffineTransform(translationX: offset.width, y: offset.height)
                .scaledBy(x: safeScale, y: safeScale)
            let selectionScreenTF = liveTFActive
                ? liveTF.cgAffineTransform.concatenating(tf)
                : tf

            // Magnetic connector snap target highlight + anchor dots (macOS)
            if let snap = model.activeSnapTarget,
               let target = model.shapes.first(where: { $0.id == snap.shapeId }) {
                context.drawLayer { layerCtx in
                    layerCtx.translateBy(x: offset.width, y: offset.height)
                    layerCtx.scaleBy(x: safeScale, y: safeScale)
                    layerCtx.stroke(
                        Path(target.makeCGPath()),
                        with: .color(.blue.opacity(0.55)),
                        lineWidth: 3 / safeScale
                    )
                }
                for anchor in ConnectorAnchor.edgeAnchors {
                    let ap = target.anchorPoint(for: anchor).applying(tf)
                    let isSnapped = anchor == snap.anchor
                    if isSnapped {
                        let haloR: CGFloat = 12
                        let haloRect = CGRect(x: ap.x - haloR, y: ap.y - haloR, width: haloR * 2, height: haloR * 2)
                        context.fill(Path(ellipseIn: haloRect), with: .color(.blue.opacity(0.22)))
                    }
                    let r: CGFloat = isSnapped ? 6.5 : 4.5
                    let dotRect = CGRect(x: ap.x - r, y: ap.y - r, width: r * 2, height: r * 2)
                    context.fill(Path(ellipseIn: dotRect), with: .color(isSnapped ? .blue : .white))
                    context.stroke(Path(ellipseIn: dotRect), with: .color(isSnapped ? .white : .blue), lineWidth: 1.75)
                }
            }

            if model.fillDrawPoints.count >= 2 {
                let pts = model.fillDrawPoints
                let first = pts[0]
                let last = pts[pts.count - 1]
                let endDist = hypot(last.x - first.x, last.y - first.y)
                let isReadyToFill = model.fillSettings.autoCloseDrawnShape || endDist <= model.fillLoopCloseThreshold(scale: safeScale)

                if pts.count >= 3 && isReadyToFill {
                    let fillPath = smoothPolygonPath(pts, close: true, transform: tf)
                    context.fill(fillPath, with: .color(model.fillColor.opacity(model.fillSettings.opacity)))
                }

                let openPath = smoothPolygonPath(pts, close: false, transform: tf)
                if model.fillSettings.drawOutline {
                    context.stroke(
                        openPath,
                        with: .color(model.penColor),
                        style: StrokeStyle(lineWidth: model.penSettings.thickness * safeScale, lineCap: .round, lineJoin: .round)
                    )
                    if model.fillSettings.autoCloseDrawnShape && endDist > 4 / safeScale {
                        var closeGuide = Path()
                        closeGuide.move(to: last.applying(tf))
                        closeGuide.addLine(to: first.applying(tf))
                        context.stroke(
                            closeGuide,
                            with: .color(model.penColor.opacity(0.45)),
                            style: StrokeStyle(lineWidth: max(1.2, model.penSettings.thickness * safeScale * 0.7), lineCap: .round, dash: [5, 4])
                        )
                    }
                } else {
                    context.stroke(
                        openPath,
                        with: .color(model.fillColor.opacity(0.75)),
                        style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round, dash: [6, 4])
                    )
                }
            }

            for img in model.placedImages where model.selectedImageIds.contains(img.id) {
                let corners = img.rotatedCorners().map { $0.applying(selectionScreenTF) }
                guard corners.count == 4 else { continue }
                let hs: CGFloat = 9
                for corner in corners {
                    let handle = CGRect(x: corner.x - hs / 2, y: corner.y - hs / 2, width: hs, height: hs)
                    context.fill(Path(ellipseIn: handle), with: .color(.blue))
                    context.stroke(Path(ellipseIn: handle), with: .color(.white), lineWidth: 1.5)
                }
            }

            for sh in model.shapes where model.selectedShapeIds.contains(sh.id) {
                let handles = sh.rotatedCorners().map { $0.applying(selectionScreenTF) }
                let hs: CGFloat = 9
                for (idx, pt) in handles.enumerated() {
                    let isBound = sh.kind.isLineLike && ((idx == 0 && sh.startBinding != nil) || (idx == 1 && sh.endBinding != nil))
                    let size: CGFloat = isBound ? 11 : hs
                    let handle = CGRect(x: pt.x - size / 2, y: pt.y - size / 2, width: size, height: size)
                    context.fill(Path(ellipseIn: handle), with: .color(isBound ? .green : .blue))
                    context.stroke(Path(ellipseIn: handle), with: .color(.white), lineWidth: 1.5)
                }
            }

            // Quick-connect handles around a single selected 2D shape (macOS)
            let qcHandles = model.activeQuickConnectHandles(scale: safeScale)
            for qh in qcHandles {
                let hp = qh.handlePoint.applying(selectionScreenTF)
                let r: CGFloat = 7.5
                let circle = CGRect(x: hp.x - r, y: hp.y - r, width: r * 2, height: r * 2)
                context.fill(Path(ellipseIn: circle), with: .color(.blue.opacity(0.16)))
                context.stroke(Path(ellipseIn: circle), with: .color(.blue.opacity(0.85)), lineWidth: 1.4)
                var plus = Path()
                plus.move(to: CGPoint(x: hp.x - 3.2, y: hp.y))
                plus.addLine(to: CGPoint(x: hp.x + 3.2, y: hp.y))
                plus.move(to: CGPoint(x: hp.x, y: hp.y - 3.2))
                plus.addLine(to: CGPoint(x: hp.x, y: hp.y + 3.2))
                context.stroke(plus, with: .color(.blue), lineWidth: 1.4)
            }

            // Live rectangular marquee selection (Pointer tool) and drag-to-redact preview
            if let marquee = model.selectionMarqueeRect, marquee.width > 0.5 || marquee.height > 0.5 {
                let sr = marquee.applying(tf)
                context.fill(Path(sr), with: .color(.blue.opacity(0.12)))
                context.stroke(Path(sr), with: .color(.blue.opacity(0.85)), lineWidth: 1.5)
            }

            if let drag = model.activePDFRedactionDrag, let pdf = model.pdfDocument {
                let pr = pdf.pageRect(at: drag.pageIndex)
                let nr = drag.normalizedRect
                let cr = CGRect(
                    x: pr.minX + CGFloat(nr.x) * pr.width,
                    y: pr.minY + CGFloat(nr.y) * pr.height,
                    width: CGFloat(nr.width) * pr.width,
                    height: CGFloat(nr.height) * pr.height
                )
                let sr = cr.applying(tf)
                context.fill(Path(sr), with: .color(.black.opacity(0.72)))
                context.stroke(
                    Path(sr),
                    with: .color(.red),
                    style: StrokeStyle(lineWidth: 2, dash: [6, 4])
                )
            }

            // Read rotation state so @Observable tracks live drag frames
            let isRotating = model.isRotating
            let isSnapped = model.isRotationSnapped
            let _ = model.selectionRotationAngle
            if model.currentTool.isSelectionTool, let geom = model.rotationHandleGeometry(scale: safeScale) {
                let stemStart = geom.stemStart.applying(tf)
                let handleCenter = geom.handleCenter.applying(tf)
                let accent: Color = (isRotating && isSnapped) ? .orange : .blue

                var stemPath = Path()
                stemPath.move(to: stemStart)
                stemPath.addLine(to: handleCenter)
                context.stroke(stemPath, with: .color(accent), style: StrokeStyle(lineWidth: 1.6, lineCap: .round))

                let radius: CGFloat = isRotating ? 10 : 9
                let knobRect = CGRect(
                    x: handleCenter.x - radius,
                    y: handleCenter.y - radius,
                    width: radius * 2,
                    height: radius * 2
                )
                let knobFill: Color = isRotating
                    ? accent
                    : (model.appSettings.isDarkMode ? Color(white: 0.14) : .white)
                context.fill(Path(ellipseIn: knobRect), with: .color(knobFill))
                context.stroke(Path(ellipseIn: knobRect), with: .color(accent), lineWidth: 1.75)

                let glyphColor: Color = isRotating ? .white : accent
                let glyph = context.resolve(
                    Text(Image(systemName: "arrow.trianglehead.2.clockwise"))
                        .font(.system(size: 9.5, weight: .bold))
                        .foregroundStyle(glyphColor)
                )
                context.draw(glyph, at: handleCenter, anchor: .center)

                if isRotating {
                    let dx = handleCenter.x - stemStart.x
                    let dy = handleCenter.y - stemStart.y
                    let len = max(hypot(dx, dy), 0.001)
                    let badgeCenter = CGPoint(
                        x: handleCenter.x + (dx / len) * 26,
                        y: handleCenter.y + (dy / len) * 26
                    )
                    let label = context.resolve(
                        Text(model.activeRotationLabel)
                            .font(.system(size: 11, weight: .semibold, design: .rounded).monospacedDigit())
                            .foregroundStyle(.white)
                    )
                    let textSize = label.measure(in: CGSize(width: 100, height: 30))
                    let padX: CGFloat = 7
                    let padY: CGFloat = 3
                    let pillRect = CGRect(
                        x: badgeCenter.x - textSize.width / 2 - padX,
                        y: badgeCenter.y - textSize.height / 2 - padY,
                        width: textSize.width + padX * 2,
                        height: textSize.height + padY * 2
                    )
                    let pillBg: Color = isSnapped ? .orange : Color.black.opacity(0.78)
                    context.fill(Path(roundedRect: pillRect, cornerRadius: pillRect.height / 2), with: .color(pillBg))
                    context.draw(label, at: badgeCenter, anchor: .center)
                }
            }

            // Crisp circular eraser pointer (hover + active erase)
            if model.currentTool == .eraser,
               (!model.isPDFMode || model.isPDFAnnotationMode),
               model.activePDFOverlayTool == .none,
               !model.isEditingText,
               let pointerCanvasPt = (model.currentStroke?.isEraser == true ? (model.currentStroke?.points.last ?? model.eraserHoverCanvasPoint) : model.eraserHoverCanvasPoint) {
                let center = CGPoint(
                    x: pointerCanvasPt.x * safeScale + offset.width,
                    y: pointerCanvasPt.y * safeScale + offset.height
                )
                let diameter = max(model.eraserSettings.size, 12) * safeScale
                let radius = diameter / 2
                let circleRect = CGRect(
                    x: center.x - radius,
                    y: center.y - radius,
                    width: diameter,
                    height: diameter
                )
                let circlePath = Path(ellipseIn: circleRect)
                let isDarkSurface: Bool = {
                    if let pdf = model.pdfDocument,
                       pdf.pageIndex(at: pointerCanvasPt, activeSinglePage: model.currentPDFPageIndex) != nil {
                        return pdf.appearance == .smartInvert
                    }
                    return model.appSettings.isDarkMode
                }()
                let isActivelyErasing = model.currentStroke?.isEraser == true
                let fillColor: Color = isActivelyErasing
                    ? Color.red.opacity(isDarkSurface ? 0.14 : 0.10)
                    : (isDarkSurface ? Color.white.opacity(0.10) : Color.black.opacity(0.06))
                let outerRingColor: Color = isDarkSurface ? Color.black.opacity(0.60) : Color.white.opacity(0.88)
                let innerRingColor: Color = isDarkSurface ? Color.white.opacity(0.92) : Color.black.opacity(0.72)
                context.fill(circlePath, with: .color(fillColor))
                context.stroke(circlePath, with: .color(outerRingColor), lineWidth: 2.4)
                context.stroke(circlePath, with: .color(innerRingColor), lineWidth: 1.3)
            }
        }
        } else {
            Color.clear.allowsHitTesting(false)
        }
    }

    private func smoothPolygonPath(_ pts: [CGPoint], close: Bool, transform tf: CGAffineTransform) -> Path {
        var path = Path()
        guard !pts.isEmpty else { return path }
        if pts.count == 1 {
            path.move(to: pts[0].applying(tf))
            return path
        }
        if close && pts.count >= 3 {
            let firstMid = CGPoint(x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2)
            path.move(to: firstMid.applying(tf))
            for i in 1..<pts.count {
                let pt = pts[i]
                let next = pts[(i + 1) % pts.count]
                let mid = CGPoint(x: (pt.x + next.x) / 2, y: (pt.y + next.y) / 2)
                path.addQuadCurve(to: mid.applying(tf), control: pt.applying(tf))
            }
            path.addQuadCurve(to: firstMid.applying(tf), control: pts[0].applying(tf))
            path.closeSubpath()
            return path
        }
        path.move(to: pts[0].applying(tf))
        var prev = pts[0]
        for i in 1..<pts.count {
            let pt = pts[i]
            let mid = CGPoint(x: (prev.x + pt.x) / 2, y: (prev.y + pt.y) / 2)
            path.addQuadCurve(to: mid.applying(tf), control: prev.applying(tf))
            prev = pt
        }
        path.addLine(to: prev.applying(tf))
        if close { path.closeSubpath() }
        return path
    }
}

/// Host wrapper that avoids subscribing to `viewport` when no marching-ants overlay exists.
private struct MacMarchingAntsHost: View {
    var model: DrawingModel
    var viewport: MacViewportState
    var isSceneActive: Bool

    private var hasAnyAnts: Bool {
        model.selectionBoundary.count > 0
            || model.selectionLasso.count > 0
            || !model.selectedImageIds.isEmpty
            || !model.selectedShapeIds.isEmpty
            || !model.selectedTextIds.isEmpty
            || model.selectedPDFRedactionId != nil
            || model.selectedPDFLoupeId != nil
    }

    var body: some View {
        if hasAnyAnts {
            MacMarchingAntsOverlay(
                model: model,
                offset: viewport.offset,
                scale: viewport.scale,
                isSceneActive: isSceneActive
            )
        }
    }
}

/// Isolated inline text editor overlay so `viewport.offset`/`viewport.scale` are only read while editing text.
private struct MacInlineTextEditorOverlay: View {
    var model: DrawingModel
    var viewport: MacViewportState

    var body: some View {
        if model.isEditingText {
            let offset = viewport.offset
            let safeScale = max(viewport.scale, 0.1)
            let originX = model.editingTextPosition.x * safeScale + offset.width
            let originY = model.editingTextPosition.y * safeScale + offset.height
            let scaledFont = max(10, model.editingTextFontSize * safeScale)
            let previewAttr = MarkdownTextEngine.attributedString(
                fromMarkdown: model.editingTextDraft,
                baseFontSize: scaledFont,
                baseBold: model.editingTextIsBold,
                baseColor: NSColor(model.editingTextDisplayColor),
                presets: model.textPresets
            )
            let plainLines = previewAttr.string.split(separator: "\n", omittingEmptySubsequences: false)
            let nsFont = MarkdownTextEngine.monospaceFont(size: scaledFont, bold: model.editingTextIsBold, italic: false)
            let maxLineW = plainLines.reduce(CGFloat(0)) { acc, line in
                let expanded = String(line).replacingOccurrences(of: "\t", with: "    ")
                let str = expanded.isEmpty ? " " : expanded
                return max(acc, (str as NSString).size(withAttributes: [.font: nsFont]).width)
            }
            let editorW = max(120 * safeScale, ceil(maxLineW) + 32)
            let editorH = max(scaledFont * 1.4, CGFloat(max(plainLines.count, 1)) * scaledFont * 1.28 + 12)
            let screenRect = CGRect(x: originX, y: originY, width: editorW, height: editorH)
            MacInlineTextEditor(
                text: Binding(
                    get: { model.editingTextDraft },
                    set: { model.editingTextDraft = $0 }
                ),
                selection: Binding(
                    get: { model.editingTextSelection },
                    set: { model.editingTextSelection = $0 }
                ),
                formatState: Binding(
                    get: { model.activeTextFormatState },
                    set: { model.activeTextFormatState = $0 }
                ),
                pendingCommandId: model.pendingTextFormatCommandId,
                pendingCommand: model.pendingTextFormatCommand,
                fontSize: scaledFont,
                isBold: model.editingTextIsBold,
                color: NSColor(model.editingTextDisplayColor),
                presets: model.textPresets,
                onCommit: { model.commitTextEditing() },
                onCancel: { model.cancelTextEditing() }
            )
            .frame(width: editorW, height: editorH)
            .background(
                RoundedRectangle(cornerRadius: 4)
                    .fill(model.appSettings.isDarkMode ? Color.black.opacity(0.35) : Color.white.opacity(0.45))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 4)
                    .stroke(Color.blue.opacity(0.75), style: StrokeStyle(lineWidth: 1.25, dash: [5, 3]))
            )
            .rotationEffect(Angle(radians: model.editingTextRotation))
            .offset(x: originX, y: originY)
            .onAppear { model.editingTextScreenRect = screenRect }
            .onChange(of: screenRect) { _, newRect in
                if model.editingTextScreenRect != newRect {
                    model.editingTextScreenRect = newRect
                }
            }
        }
    }
}

/// GPU-composited marching-ants overlay for macOS (`CAShapeLayer` + `lineDashPhase` `CABasicAnimation`).
/// Automatically pauses when the app is backgrounded, detached, or its window is occluded.
private struct MacMarchingAntsOverlay: NSViewRepresentable {
    var model: DrawingModel
    var offset: CGSize
    var scale: CGFloat
    var isSceneActive: Bool

    final class MarchingAntsNSView: NSView {
        let antsGroup = MarchingAntsLayerGroup()
        nonisolated(unsafe) private var occlusionObserver: NSObjectProtocol?
        var lastPaths = MarchingAntsPaths(primary: nil, lasso: nil, pdfOverlay: nil)
        var lastCanAnimate: Bool = false

        override var isFlipped: Bool { true }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
            layer?.masksToBounds = true
            if let root = layer {
                antsGroup.attach(to: root)
            }
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            wantsLayer = true
            layer?.masksToBounds = true
            if let root = layer {
                antsGroup.attach(to: root)
            }
        }

        deinit {
            if let observer = occlusionObserver {
                NotificationCenter.default.removeObserver(observer)
            }
        }

        override func layout() {
            super.layout()
            antsGroup.updateFrames(bounds)
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let observer = occlusionObserver {
                NotificationCenter.default.removeObserver(observer)
                occlusionObserver = nil
            }
            if let win = window {
                if let root = layer {
                    antsGroup.attach(to: root)
                    antsGroup.updateFrames(bounds)
                }
                occlusionObserver = NotificationCenter.default.addObserver(
                    forName: NSWindow.didChangeOcclusionStateNotification,
                    object: win,
                    queue: .main
                ) { [weak self] _ in
                    MainActor.assumeIsolated {
                        guard let self else { return }
                        let visible = self.window?.occlusionState.contains(.visible) ?? false
                        self.antsGroup.update(paths: self.lastPaths, animate: self.lastCanAnimate && visible)
                    }
                }
            } else {
                antsGroup.stopAnimations()
            }
        }
    }

    func makeNSView(context: Context) -> MarchingAntsNSView {
        MarchingAntsNSView()
    }

    func updateNSView(_ nsView: MarchingAntsNSView, context: Context) {
        let _ = model.selectionBoundary.count
        let _ = model.selectionLasso.count
        let _ = model.selectedImageIds.count
        let _ = model.selectedShapeIds.count
        let _ = model.selectedTextIds.count
        let _ = model.selectedPDFRedactionId
        let _ = model.selectedPDFLoupeId
        let _ = model.liveTransformActive
        let _ = model.liveSelectionTransform
        let _ = model.selectionRotationAngle
        let _ = model.isEditingText
        let _ = model.editingTextId

        let paths = MarchingAntsPathBuilder.build(model: model, offset: offset, scale: scale)
        let windowVisible = nsView.window?.occlusionState.contains(.visible) ?? false
        let canAnimate = isSceneActive && nsView.window != nil && windowVisible
        nsView.lastPaths = paths
        nsView.lastCanAnimate = isSceneActive && nsView.window != nil
        if let root = nsView.layer {
            nsView.antsGroup.attach(to: root)
            nsView.antsGroup.updateFrames(nsView.bounds)
        }
        nsView.antsGroup.update(paths: paths, animate: canAnimate)
    }
}

/// Vsync-synchronized macOS viewport/scene animator using `NSView.displayLink` / `NSScreen.displayLink`
/// instead of a 60 Hz polling `Timer`.
@MainActor
private final class MacDisplayLinkAnimator: NSObject {
    private var displayLink: CADisplayLink?
    private var startTime: CFTimeInterval = 0
    private var duration: CFTimeInterval = 0.28
    private var fromOffset: CGSize = .zero
    private var toOffset: CGSize = .zero
    private var fromScale: CGFloat = 1.0
    private var toScale: CGFloat = 1.0
    private var onStep: ((CGSize, CGFloat) -> Void)?
    private var onFinish: (() -> Void)?

    var isRunning: Bool { displayLink != nil }

    func start(
        in view: NSView?,
        fromOffset: CGSize,
        toOffset: CGSize,
        fromScale: CGFloat,
        toScale: CGFloat,
        duration: CFTimeInterval,
        onStep: @escaping (CGSize, CGFloat) -> Void,
        onFinish: (() -> Void)? = nil
    ) {
        stop()
        self.fromOffset = fromOffset
        self.toOffset = toOffset
        self.fromScale = fromScale
        self.toScale = toScale
        self.duration = max(0.01, duration)
        self.onStep = onStep
        self.onFinish = onFinish
        self.startTime = CACurrentMediaTime()

        let link: CADisplayLink?
        if let view {
            link = view.displayLink(target: self, selector: #selector(tick(_:)))
        } else if let screen = NSScreen.main {
            link = screen.displayLink(target: self, selector: #selector(tick(_:)))
        } else {
            link = nil
        }

        if let link {
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
            link.add(to: .main, forMode: .common)
            self.displayLink = link
        } else {
            onStep(toOffset, toScale)
            onFinish?()
            self.onStep = nil
            self.onFinish = nil
        }
    }

    func stop() {
        displayLink?.invalidate()
        displayLink = nil
        onStep = nil
        onFinish = nil
    }

    @objc private func tick(_ link: CADisplayLink) {
        let rawT = min(max((CACurrentMediaTime() - startTime) / duration, 0), 1)
        let t = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - pow(-2 * rawT + 2, 3) / 2
        let f = CGFloat(t)
        let nextScale = fromScale + (toScale - fromScale) * f
        let nextOffset = CGSize(
            width: fromOffset.width + (toOffset.width - fromOffset.width) * f,
            height: fromOffset.height + (toOffset.height - fromOffset.height) * f
        )
        let finishHandler = onFinish
        onStep?(nextOffset, nextScale)
        if rawT >= 1 {
            stop()
            finishHandler?()
        }
    }
}

struct CanvasView: View {
    var model: DrawingModel
    var onBeginDraw: (() -> Void)?
    @Environment(\.scenePhase) private var scenePhase

    @State private var viewport = MacViewportState()
    @State private var liveTicker = MacLiveCanvasTicker()

    var lastSelectTap: Date = .distantPast
    var lastEmptyTap: Date = .distantPast
    var lastTextTap: Date = .distantPast
    var lastTextTapId: UUID? = nil
    var marqueeStartPoint: CGPoint? = nil

    @State private var keyMonitor: Any?
    @State private var scrollMonitor: Any?
    @State private var magnifyMonitor: Any?
    @State private var changeModeMonitor: Any?
    @State private var hostingWindow: NSWindow?
    @State private var hostingCanvasView: NSView?
    @State private var lastMacPDFPageSyncTime: CFTimeInterval = 0
    @State private var lastMacLocationSaveTime: CFTimeInterval = 0
    @State private var sceneAnimator = MacDisplayLinkAnimator()
    @State private var scrollCoalescer = MacScrollCoalescer()
    @State private var scrollSettleWork: DispatchWorkItem?
    @State private var panSettleWork: DispatchWorkItem?
    @State private var panSnapshotReleaseWork: DispatchWorkItem?
    @State private var shapeHold = MacShapeHoldController()
    @State private var viewSize: CGSize?
    @State private var pathCache = StrokePathCache()
    @State private var fillPathCache = FillPathCache()
    @State private var highlighterSnapshot = LiveHighlighterSnapshotCache()
    @State private var panSnapshotCache = OverscanPanSnapshotCache()
    @State private var gridTileCache = BackgroundGridTileCache()
    @State private var incrementalPath = IncrementalStrokePath()
    @State private var pointerBridge = StablePointerBridge()

    private func releasePanSnapshotNow() {
        panSnapshotReleaseWork?.cancel()
        panSnapshotReleaseWork = nil
        if viewport.isInteractivePanning {
            viewport.isInteractivePanning = false
        }
        panSnapshotCache.invalidate()
    }

    private func schedulePanSettle(delay: TimeInterval = 0.10) {
        panSettleWork?.cancel()
        let work = DispatchWorkItem {
            panSettleWork = nil
            clampMacPDFViewportIfNeeded(updateCurrentPage: true)
            reportMacViewport(settled: true)
            releasePanSnapshotNow()
        }
        panSettleWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func settleInteractivePanNow() {
        panSettleWork?.cancel()
        panSettleWork = nil
        scrollCoalescer.flushImmediately()
        clampMacPDFViewportIfNeeded(updateCurrentPage: true)
        reportMacViewport(settled: true)
        releasePanSnapshotNow()
    }

    private func wireScrollCoalescer() {
        scrollCoalescer.onFlush = { delta, zoom in
            if let z = zoom {
                if !viewport.isInteractivePanning {
                    viewport.isInteractivePanning = true
                }
                applyMacZoom(factor: z.factor, anchorInView: z.anchor)
                schedulePanSettle(delay: 0.12)
            }
            if delta.width != 0 || delta.height != 0 {
                if !viewport.isInteractivePanning {
                    viewport.isInteractivePanning = true
                }
                viewport.offset = CGSize(
                    width: viewport.offset.width + delta.width,
                    height: viewport.offset.height + delta.height
                )
                let now = CACurrentMediaTime()
                let shouldSyncNow = !model.isPDFScrollingFast || (now - lastMacPDFPageSyncTime) >= 0.065
                clampMacPDFViewportIfNeeded(updateCurrentPage: shouldSyncNow)
                reportMacViewport(settled: false)
            } else if zoom != nil {
                reportMacViewport(settled: false)
            }
        }
    }

    private func syncPointerBridge() -> StablePointerBridge {
        if let existing = pointerBridge.handler, existing.model === model {
            existing.onBeginDraw = {
                releasePanSnapshotNow()
                onBeginDraw?()
            }
        } else {
            pointerBridge.handler = CanvasPointerHandler(
                model: model,
                viewport: viewport,
                onPoint: { count in
                    if model.currentStroke?.isHighlighter == true {
                        liveTicker.liveHighlighterTick &+= 1
                    } else {
                        liveTicker.pointCount = count
                    }
                    if count == 0 {
                        shapeHold.cancel()
                        liveTicker.liveHighlighterTick &+= 1
                    } else if let pt = model.currentStroke?.points.last,
                              (model.currentTool == .pen || model.currentTool == .sharpie || model.currentTool == .highlighter) {
                        let curScale = max(pointerBridge.handler?.scale ?? 1.0, 0.1)
                        if hypot(pt.x - shapeHold.anchor.x, pt.y - shapeHold.anchor.y) > 6 / curScale || shapeHold.workItem == nil {
                            scheduleMacShapeHold(at: pt)
                        }
                    }
                },
                onBeginDraw: {
                    releasePanSnapshotNow()
                    onBeginDraw?()
                },
                onPan: { delta in
                    sceneAnimator.stop()
                    panSnapshotReleaseWork?.cancel()
                    panSnapshotReleaseWork = nil
                    wireScrollCoalescer()
                    scrollCoalescer.enqueuePan(dx: delta.width, dy: delta.height, in: hostingCanvasView)
                    schedulePanSettle(delay: 0.12)
                },
                onPanEnd: {
                    settleInteractivePanNow()
                }
            )
            pointerBridge.isConfigured = true
        }
        return pointerBridge
    }

    private var macCursorSignature: String {
        let tool = model.currentTool.rawValue
        let overlay = "\(model.activePDFOverlayTool)"
        let dark = model.appSettings.isDarkMode ? "d" : "l"
        let pdfMode = model.isPDFMode ? (model.isPDFAnnotationMode ? "pa" : "pr") : "c"
        switch model.currentTool {
        case .pen: return "\(pdfMode)-\(overlay)-\(tool)-\(Int((model.penSettings.thickness * 10).rounded()))-\(dark)"
        case .sharpie: return "\(pdfMode)-\(overlay)-\(tool)-\(Int((model.sharpieSettings.thickness * 10).rounded()))-\(dark)"
        case .highlighter: return "\(pdfMode)-\(overlay)-\(tool)-\(Int((model.highlighterSettings.thickness * 10).rounded()))-\(dark)"
        case .eraser: return "\(pdfMode)-\(overlay)-\(tool)-\(Int(model.eraserSettings.size.rounded()))-\(dark)"
        case .fill: return "\(pdfMode)-\(overlay)-\(tool)-\(model.fillPresetIndex)-\(dark)"
        default: return "\(pdfMode)-\(overlay)-\(tool)-\(dark)-\(model.isEditingText)-\(model.selectedTextIds.count)"
        }
    }

    var body: some View {
        ZStack {
            GeometryReader { geo in
                Color.clear
                    .onAppear { viewSize = geo.size }
                    .onChange(of: geo.size) { _, newSize in viewSize = newSize }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            BackgroundGridCanvas(
                background: model.appSettings.canvasBackground,
                backgroundSize: CGFloat(AppSettings.clampedCanvasBackgroundSize(model.appSettings.canvasBackgroundSize)),
                isDarkMode: model.appSettings.isDarkMode,
                isWarmPaper: model.appSettings.isWarmPaper,
                isPDFMode: model.isPDFMode,
                viewport: viewport,
                tileCache: gridTileCache
            )

            CommittedStrokesCanvas(
                model: model,
                pathCache: pathCache,
                fillPathCache: fillPathCache,
                highlighterSnapshot: highlighterSnapshot,
                panSnapshotCache: panSnapshotCache,
                incrementalPath: incrementalPath,
                liveTicker: liveTicker,
                committedRevision: model.committedRevision,
                pdfRenderRevision: model.pdfRenderRevision,
                currentPDFPageIndex: model.currentPDFPageIndex,
                isDarkMode: model.appSettings.isDarkMode,
                isWarmPaper: model.appSettings.isWarmPaper,
                editingTextId: model.editingTextId,
                isEditingText: model.isEditingText,
                liveTransformActive: model.liveTransformActive,
                viewport: viewport
            )

            LiveInteractionCanvas(
                model: model,
                pathCache: pathCache,
                fillPathCache: fillPathCache,
                incrementalPath: incrementalPath,
                liveTicker: liveTicker,
                viewport: viewport
            )

            MacMarchingAntsHost(
                model: model,
                viewport: viewport,
                isSceneActive: scenePhase == .active
            )
        }
        .background(
            HostingWindowObserver { view, window in
                if hostingCanvasView !== view {
                    hostingCanvasView = view
                }
                if hostingWindow !== window {
                    hostingWindow = window
                }
            }
        )
        .overlay(DrawingInputOverlay(bridge: syncPointerBridge(), cursorSignature: macCursorSignature))
        .overlay(alignment: .topLeading) {
            MacInlineTextEditorOverlay(model: model, viewport: viewport)
        }
        .onChange(of: viewSize) { _, newSize in
            if let size = newSize, model.needsPDFFit {
                applyInitialMacPDFFit(size: size)
            } else if let size = newSize, model.pdfDocument == nil {
                applyInitialMacCanvasLocationIfNeeded(size: size)
            } else if let size = newSize, let pdf = model.pdfDocument, model.pdfZoomMode != .free, !model.isPDFZoomLocked {
                let target = pdf.viewport(
                    for: model.pdfZoomMode,
                    pageIndex: model.currentPDFPageIndex,
                    viewportSize: size,
                    currentOffset: viewport.offset,
                    currentScale: viewport.scale
                )
                viewport.scale = target.scale
                viewport.offset = target.offset
            } else {
                clampMacPDFViewportIfNeeded(size: newSize, updateCurrentPage: false)
            }
            reportMacViewport(settled: true)
        }
        .onChange(of: model.needsPDFFit) { _, needs in
            if needs, let size = viewSize {
                applyInitialMacPDFFit(size: size)
            }
        }
        .onChange(of: model.pdfZoomModeRevision) { _, _ in
            guard let mode = model.pendingPDFZoomModeApply, let pdf = model.pdfDocument else { return }
            model.pendingPDFZoomModeApply = nil
            guard !model.isPDFZoomLocked else { return }
            let size = viewSize ?? CGSize(width: 1000, height: 700)
            let target = pdf.viewport(
                for: mode,
                pageIndex: model.currentPDFPageIndex,
                viewportSize: size,
                currentOffset: viewport.offset,
                currentScale: viewport.scale
            )
            animateMacToViewport(offset: target.offset, scale: target.scale)
        }
        .onChange(of: model.pendingPDFZoomStep) { _, zoomStep in
            guard let zoomStep, let pdf = model.pdfDocument else { return }
            model.pendingPDFZoomStep = nil
            guard !model.isPDFZoomLocked else { return }
            let size = viewSize ?? CGSize(width: 1000, height: 700)
            let oldScale = max(viewport.scale, 0.01)
            let proposedScale = oldScale * zoomStep.factor
            let anchor = CGPoint(x: size.width / 2, y: size.height / 2)
            let canvasX = (anchor.x - viewport.offset.width) / oldScale
            let canvasY = (anchor.y - viewport.offset.height) / oldScale
            let clamped = pdf.clampedViewport(
                offset: CGSize(width: anchor.x - canvasX * proposedScale, height: anchor.y - canvasY * proposedScale),
                scale: proposedScale,
                viewportSize: size,
                currentPageIndex: model.currentPDFPageIndex
            )
            animateMacToViewport(offset: clamped.offset, scale: clamped.scale)
        }
        .onChange(of: model.pendingPDFNavigation) { _, nav in
            guard let nav, let pdf = model.pdfDocument else { return }
            model.pendingPDFNavigation = nil
            let size = viewSize ?? CGSize(width: 1000, height: 700)
            let zoomLocked = model.isPDFZoomLocked
            if let restore = nav.restoreViewport, restore.viewportScale > 0.05 {
                let desiredScale = zoomLocked ? viewport.scale : restore.viewportScale
                let clamped = pdf.clampedViewport(
                    offset: restore.viewportOffset,
                    scale: desiredScale,
                    viewportSize: size,
                    currentPageIndex: nav.pageIndex,
                    lockScale: zoomLocked
                )
                if pdf.scrollMode == .singlePage {
                    sceneAnimator.stop()
                    if !zoomLocked { viewport.scale = clamped.scale }
                    viewport.offset = clamped.offset
                    reportMacViewport(settled: true)
                } else {
                    animateMacToViewport(
                        offset: clamped.offset,
                        scale: zoomLocked ? viewport.scale : clamped.scale,
                        syncPageOnFinish: false
                    )
                }
            } else {
                let targetScale: CGFloat? = zoomLocked ? viewport.scale : (pdf.scrollMode == .singlePage ? nil : viewport.scale)
                let target = pdf.viewportForPage(
                    nav.pageIndex,
                    scale: targetScale,
                    viewportSize: size,
                    lockScale: zoomLocked
                )
                if pdf.scrollMode == .singlePage {
                    sceneAnimator.stop()
                    if !zoomLocked { viewport.scale = target.scale }
                    viewport.offset = target.offset
                    reportMacViewport(settled: true)
                } else {
                    animateMacToViewport(
                        offset: target.offset,
                        scale: zoomLocked ? viewport.scale : target.scale,
                        syncPageOnFinish: false
                    )
                }
            }
        }
        .onChange(of: model.needsRecenter) { _, needs in
            if needs, let size = viewSize {
                centerOnContent(canvasSize: size)
                model.needsRecenter = false
                model.canRecordLastLocation = true
            }
        }
        .onChange(of: model.needsResetZoom) { _, needs in
            if needs {
                model.needsResetZoom = false
                guard !model.isCanvasZoomLocked else { return }
                if let pdf = model.pdfDocument, let size = viewSize {
                    let rawOff = CGSize(
                        width: size.width / 2 - model.currentViewportCenter.x,
                        height: size.height / 2 - model.currentViewportCenter.y
                    )
                    let clamped = pdf.clampedViewport(offset: rawOff, scale: 1.0, viewportSize: size, currentPageIndex: model.currentPDFPageIndex)
                    animateMacToViewport(offset: clamped.offset, scale: clamped.scale)
                } else {
                    let target = CanvasScene(name: "Reset", center: model.currentViewportCenter, scale: 1.0)
                    animateMacToScene(target)
                }
            }
        }
        .onChange(of: model.needsFitToContent) { _, needs in
            if needs {
                model.needsFitToContent = false
                fitMacContentToViewport()
            }
        }
        .onChange(of: model.pendingSceneNavigation) { _, scene in
            if let scene {
                model.pendingSceneNavigation = nil
                animateMacToScene(scene)
                model.canRecordLastLocation = true
            }
        }
        .onAppear {
            wireScrollCoalescer()
            installMonitors()
            if let size = viewSize {
                if model.needsPDFFit {
                    applyInitialMacPDFFit(size: size)
                } else if model.pdfDocument == nil {
                    applyInitialMacCanvasLocationIfNeeded(size: size)
                }
            }
            reportMacViewport(settled: true)
        }
        .onDisappear {
            model.flushLastLocations()
            sceneAnimator.stop()
            scrollCoalescer.invalidate()
            scrollSettleWork?.cancel()
            scrollSettleWork = nil
            panSettleWork?.cancel()
            panSettleWork = nil
            panSnapshotReleaseWork?.cancel()
            panSnapshotReleaseWork = nil
            shapeHold.cancel()
            highlighterSnapshot.invalidate()
            panSnapshotCache.invalidate()
            gridTileCache.invalidate()
            removeMonitors()
        }
        .onReceive(NotificationCenter.default.publisher(for: DrawingModel.trimCanvasCachesNotification)) { note in
            if let target = note.object as AnyObject?, target !== model { return }
            releasePanSnapshotNow()
            highlighterSnapshot.invalidate()
            gridTileCache.invalidate()
            pathCache.removeAll()
            fillPathCache.removeAll()
        }
    }

    private func installMonitors() {
        removeMonitors()
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard let hostWin = hostingWindow, hostWin.isKeyWindow else { return event }
            if let evWin = event.window, evWin !== hostWin { return event }
            if hostWin.attachedSheet != nil { return event }
            if hostWin.firstResponder is NSTextView { return event }

            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let hasCmd = flags.contains(.command)
            let hasShift = flags.contains(.shift)
            let hasCtrlOrOpt = flags.contains(.control) || flags.contains(.option)
            let char = event.charactersIgnoringModifiers?.lowercased()

            if hasCmd && !hasCtrlOrOpt {
                switch char {
                case "z":
                    if hasShift { model.redo() } else { model.undo() }
                    return nil
                case "s":
                    model.save()
                    return nil
                case "c":
                    if let sel = model.activePDFTextSelection, !sel.text.isEmpty {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(sel.text, forType: .string)
                    } else {
                        model.copySelected()
                    }
                    return nil
                case "x":
                    if !model.isEditingText && !model.isMarkdownMode && model.hasSelectedItems {
                        model.cutSelected()
                        return nil
                    }
                    return event
                case "v":
                    model.paste()
                    return nil
                case "f":
                    if model.isPDFMode {
                        model.openPDFSearch()
                        return nil
                    }
                    return event
                case "g":
                    if model.isPDFMode {
                        model.focusPDFPageInput()
                        return nil
                    }
                    return event
                case "\\":
                    if model.isPDFMode {
                        model.showPDFSidebar.toggle()
                        return nil
                    }
                    return event
                case "[":
                    if model.hasSelectedItems {
                        model.sendSelectedToBack()
                        return nil
                    }
                    if model.isPDFMode {
                        model.goBackPDFHistory()
                        return nil
                    }
                    return event
                case "]":
                    if model.hasSelectedItems {
                        model.bringSelectedToFront()
                        return nil
                    }
                    if model.isPDFMode {
                        model.goForwardPDFHistory()
                        return nil
                    }
                    return event
                case "l":
                    if model.isPDFMode {
                        model.togglePDFZoomLock()
                        return nil
                    }
                    return event
                case "d":
                    if model.isPDFMode {
                        model.toggleBookmarkCurrentPDFPage()
                        return nil
                    }
                    return event
                case "r":
                    if model.isPDFMode {
                        model.rotatePDFPages([model.currentPDFPageIndex], clockwise: !hasShift)
                        return nil
                    }
                    return event
                case "p":
                    if model.isPDFMode {
                        model.printCurrentPDF()
                        return nil
                    }
                    return event
                case "i":
                    if model.isPDFMode {
                        model.showPDFInspector = true
                    } else {
                        model.pendingAction = .importImage
                    }
                    return nil
                case "=", "+":
                    if model.isPDFMode && model.selectedImageIds.isEmpty {
                        model.zoomInPDF()
                    } else {
                        model.resizeSelectedImages(by: 1.25)
                    }
                    return nil
                case "-":
                    if model.isPDFMode && model.selectedImageIds.isEmpty {
                        model.zoomOutPDF()
                    } else {
                        model.resizeSelectedImages(by: 0.8)
                    }
                    return nil
                case "0":
                    if model.isPDFMode {
                        model.setPDFZoomMode(.free)
                        return nil
                    }
                    return event
                default:
                    return event
                }
            }

            if !hasCmd && !hasCtrlOrOpt {
                if event.keyCode == 53 || char == "\u{1B}" {
                    if model.showPDFSlideshow {
                        model.showPDFSlideshow = false
                        return nil
                    }
                    if model.showPDFSearchBar {
                        model.closePDFSearch()
                        return nil
                    }
                    if model.activePDFTextSelection != nil {
                        model.activePDFTextSelection = nil
                        return nil
                    }
                    if model.activePDFStickyNoteId != nil {
                        model.activePDFStickyNoteId = nil
                        return nil
                    }
                    if model.activePDFOverlayTool != .none {
                        model.activePDFOverlayTool = .none
                        model.activePDFRedactionDrag = nil
                        return nil
                    }
                    if model.showPencilSqueezePalette {
                        model.dismissPencilSqueezePalette()
                        return nil
                    }
                    if model.isEditingText {
                        model.commitTextEditing()
                        return nil
                    }
                    if model.currentTool.isSelectionTool && (model.hasAnySelectionOrLasso || model.showDeleteMenu) {
                        model.clearLassoSelection()
                        return nil
                    }
                    if model.showDeleteMenu {
                        model.showDeleteMenu = false
                        return nil
                    }
                    return event
                }

                if event.keyCode == 48 || char == "\t" {
                    if !model.isEditingText {
                        model.isToolbarVisible.toggle()
                        return nil
                    }
                    return event
                }

                if char == "\u{7F}" || event.keyCode == 51 || event.keyCode == 117 {
                    model.deleteSelected()
                    return nil
                }

                // Arrow keys & PageUp/PageDown/Home/End navigation (PDF pages/scroll & Tissue scenes/pan)
                if !model.showWelcome && !model.showAbout && !model.isEditingText {
                    switch event.keyCode {
                    case 123: // Left Arrow
                        if model.showPDFSlideshow {
                            model.previousPDFPage()
                        } else if let pdf = model.pdfDocument {
                            if pdf.scrollMode == .continuousHorizontal {
                                let step = min(CGFloat(260), max(CGFloat(140), (viewSize?.width ?? 900) * 0.28))
                                viewport.offset = CGSize(width: viewport.offset.width + step, height: viewport.offset.height)
                                clampMacPDFViewportIfNeeded()
                                reportMacViewport(settled: true)
                            } else {
                                model.previousPDFPage()
                            }
                        } else if model.scenes.count > 1 {
                            model.goToPreviousScene()
                        } else {
                            viewport.offset = CGSize(width: viewport.offset.width + 120, height: viewport.offset.height)
                            reportMacViewport(settled: true)
                        }
                        return nil
                    case 124: // Right Arrow
                        if model.showPDFSlideshow {
                            model.nextPDFPage()
                        } else if let pdf = model.pdfDocument {
                            if pdf.scrollMode == .continuousHorizontal {
                                let step = min(CGFloat(260), max(CGFloat(140), (viewSize?.width ?? 900) * 0.28))
                                viewport.offset = CGSize(width: viewport.offset.width - step, height: viewport.offset.height)
                                clampMacPDFViewportIfNeeded()
                                reportMacViewport(settled: true)
                            } else {
                                model.nextPDFPage()
                            }
                        } else if model.scenes.count > 1 {
                            model.goToNextScene()
                        } else {
                            viewport.offset = CGSize(width: viewport.offset.width - 120, height: viewport.offset.height)
                            reportMacViewport(settled: true)
                        }
                        return nil
                    case 126: // Up Arrow
                        if model.showPDFSlideshow {
                            model.previousPDFPage()
                        } else if let pdf = model.pdfDocument {
                            if pdf.scrollMode == .singlePage || pdf.scrollMode == .twoPage || pdf.scrollMode == .continuousHorizontal {
                                model.previousPDFPage()
                            } else {
                                let step = min(CGFloat(240), max(CGFloat(120), (viewSize?.height ?? 700) * 0.30))
                                viewport.offset = CGSize(width: viewport.offset.width, height: viewport.offset.height + step)
                                clampMacPDFViewportIfNeeded()
                                reportMacViewport(settled: true)
                            }
                        } else {
                            viewport.offset = CGSize(width: viewport.offset.width, height: viewport.offset.height + 120)
                            reportMacViewport(settled: true)
                        }
                        return nil
                    case 125: // Down Arrow
                        if model.showPDFSlideshow {
                            model.nextPDFPage()
                        } else if let pdf = model.pdfDocument {
                            if pdf.scrollMode == .singlePage || pdf.scrollMode == .twoPage || pdf.scrollMode == .continuousHorizontal {
                                model.nextPDFPage()
                            } else {
                                let step = min(CGFloat(240), max(CGFloat(120), (viewSize?.height ?? 700) * 0.30))
                                viewport.offset = CGSize(width: viewport.offset.width, height: viewport.offset.height - step)
                                clampMacPDFViewportIfNeeded()
                                reportMacViewport(settled: true)
                            }
                        } else {
                            viewport.offset = CGSize(width: viewport.offset.width, height: viewport.offset.height - 120)
                            reportMacViewport(settled: true)
                        }
                        return nil
                    case 116: // Page Up
                        if model.isPDFMode { model.previousPDFPage() } else { model.goToPreviousScene() }
                        return nil
                    case 121: // Page Down
                        if model.isPDFMode { model.nextPDFPage() } else { model.goToNextScene() }
                        return nil
                    case 115: // Home
                        if model.isPDFMode {
                            model.goToPDFPage(0, recordHistory: true)
                            return nil
                        }
                    case 119: // End
                        if let pdf = model.pdfDocument, pdf.pageCount > 0 {
                            model.goToPDFPage(pdf.pageCount - 1, recordHistory: true)
                            return nil
                        }
                    default:
                        break
                    }
                }

                switch char {
                case "h" where !hasShift:
                    if !model.showWelcome && !model.showAbout && !model.isEditingText {
                        model.closeBoard()
                        return nil
                    }
                case "b" where !hasShift:
                    if !model.showWelcome && !model.showAbout && !model.isEditingText && !model.isPDFMode {
                        model.cycleCanvasBackground()
                        return nil
                    }
                case "p":
                    model.selectTool(.pen)
                    return nil
                case "v":
                    model.selectTool(.pointer)
                    return nil
                case "f":
                    model.selectTool(.fill)
                    return nil
                case "r":
                    model.selectTool(.shape)
                    return nil
                case "t":
                    model.selectTool(.text)
                    return nil
                case "s":
                    model.selectTool(hasShift ? .select : .sharpie)
                    return nil
                case "m" where !hasShift:
                    model.selectTool(.highlighter)
                    return nil
                case "e":
                    model.selectTool(.eraser)
                    return nil
                case "x" where hasShift:
                    if !model.isPDFMode {
                        model.addScene()
                        return nil
                    }
                case "," where !hasShift:
                    if model.isPDFMode {
                        model.previousPDFPage()
                    } else {
                        model.goToPreviousScene()
                    }
                    return nil
                case "." where !hasShift:
                    if model.isPDFMode {
                        model.nextPDFPage()
                    } else {
                        model.goToNextScene()
                    }
                    return nil
                case "0":
                    if model.currentTool == .eraser {
                        model.eraserSettings.eraseTarget = .all
                        return nil
                    }
                case "1", "2", "3", "4", "5", "6", "7", "8", "9":
                    if let c = char, let digit = Int(c) {
                        if model.currentTool == .eraser {
                            switch digit {
                            case 1: model.eraserSettings.eraseTarget = .pen; return nil
                            case 2: model.eraserSettings.eraseTarget = .sharpie; return nil
                            case 3: model.eraserSettings.eraseTarget = .fill; return nil
                            case 4: model.eraserSettings.eraseTarget = .highlighter; return nil
                            default: break
                            }
                        }
                        let idx = digit - 1
                        switch model.currentTool {
                        case .pen where idx < model.penPresets.count:
                            model.selectPenPreset(idx)
                            return nil
                        case .sharpie where idx < model.sharpiePresets.count:
                            model.selectSharpiePreset(idx)
                            return nil
                        case .highlighter where idx < model.highlighterPresets.count:
                            model.selectHighlighterPreset(idx)
                            return nil
                        case .fill where idx < model.fillPresets.count:
                            model.selectFillPreset(idx)
                            return nil
                        case .shape where idx < model.shapePresets.count:
                            model.selectShapePreset(idx)
                            return nil
                        case .text where idx < model.textPresets.count:
                            model.selectTextPreset(idx)
                            return nil
                        default: break
                        }
                    }
                default: break
                }
            }

            if hasCmd && flags.contains(.option) && !flags.contains(.control) && !hasShift {
                if char == "[" || event.keyCode == 33 {
                    if model.hasSelectedItems {
                        model.sendSelectedBackward()
                        return nil
                    }
                    return event
                } else if char == "]" || event.keyCode == 30 {
                    if model.hasSelectedItems {
                        model.bringSelectedForward()
                        return nil
                    }
                    return event
                }
            }

            return event
        }

        scrollMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { event in
            // Only pan/zoom the canvas when scrolling on THIS window's canvas area itself —
            // ignore other windows, sheets (sheetParent != nil), popovers (parent != nil),
            // windows with an active sheet, and events over the docked PDF sidebar.
            guard let hostWin = hostingWindow,
                  let win = event.window,
                  win === hostWin,
                  hostWin.isKeyWindow,
                  win.attachedSheet == nil,
                  win.sheetParent == nil,
                  win.parent == nil,
                  !model.showAbout,
                  !model.showPencilSqueezePalette else {
                return event
            }
            let hitView = win.contentView?.hitTest(event.locationInWindow)
            guard DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(
                hitView: hitView,
                canvasInputView: pointerBridge.inputView
            ) else {
                return event
            }
            if let canvasView = hostingCanvasView {
                let localPt = canvasView.convert(event.locationInWindow, from: nil)
                if !canvasView.bounds.contains(localPt) {
                    return event
                }
            } else if model.showPDFSidebar && event.locationInWindow.x < 252 {
                return event
            }
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            wireScrollCoalescer()
            if flags.contains(.command) || flags.contains(.control) {
                // Pinch-equivalent zoom via Cmd+scroll or Ctrl+scroll around cursor
                model.notifyZoomInteraction()
                if model.isCanvasZoomLocked {
                    return nil
                }
                let factor = max(0.5, min(2.0, 1.0 + event.scrollingDeltaY * 0.01))
                let cursorInView = macCanvasCursorPoint(from: event, in: win)
                scrollCoalescer.enqueueZoom(factor: factor, anchor: cursorInView, in: hostingCanvasView)
                let isZoomEnd = event.phase == .ended || event.phase == .cancelled
                    || event.momentumPhase == .ended || event.momentumPhase == .cancelled
                if isZoomEnd {
                    settleInteractivePanNow()
                } else {
                    schedulePanSettle(delay: 0.12)
                }
                return model.isEditingText ? event : nil
            }
            sceneAnimator.stop()
            panSnapshotReleaseWork?.cancel()
            panSnapshotReleaseWork = nil
            let dx = event.scrollingDeltaX
            let dy = event.scrollingDeltaY
            let isFast = hypot(dx, dy) > 28
            let isScrollEnd = event.phase == .ended || event.phase == .cancelled
                || event.momentumPhase == .ended || event.momentumPhase == .cancelled
            if model.isPDFMode {
                let nextFast = isFast && !isScrollEnd
                if model.isPDFScrollingFast != nextFast {
                    model.isPDFScrollingFast = nextFast
                }
                scrollSettleWork?.cancel()
                if isScrollEnd {
                    scrollSettleWork = nil
                    model.notifyPDFTileRendered()
                } else {
                    let settle = DispatchWorkItem {
                        if model.isPDFScrollingFast {
                            model.isPDFScrollingFast = false
                            model.notifyPDFTileRendered()
                        }
                        clampMacPDFViewportIfNeeded(updateCurrentPage: true)
                    }
                    scrollSettleWork = settle
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.07, execute: settle)
                }
            }
            var effectiveDx = dx
            var effectiveDy = dy
            if let pdf = model.pdfDocument,
               pdf.scrollMode == .continuousHorizontal,
               let sz = viewSize, sz.height > 0 {
                let activePage = pdf.spreadRect(for: model.currentPDFPageIndex)
                if activePage.height * viewport.scale <= sz.height + 1.0 {
                    if abs(dy) > abs(dx) {
                        effectiveDx = dy
                    }
                    effectiveDy = 0
                }
            }
            scrollCoalescer.enqueuePan(dx: effectiveDx, dy: effectiveDy, in: hostingCanvasView)
            if isScrollEnd {
                settleInteractivePanNow()
            } else {
                schedulePanSettle(delay: 0.10)
            }
            return model.isEditingText ? event : nil
        }

        magnifyMonitor = NSEvent.addLocalMonitorForEvents(matching: .magnify) { event in
            guard let hostWin = hostingWindow,
                  let win = event.window,
                  win === hostWin,
                  hostWin.isKeyWindow,
                  win.attachedSheet == nil,
                  win.sheetParent == nil,
                  win.parent == nil,
                  !model.showAbout,
                  !model.showPencilSqueezePalette else {
                return event
            }
            let hitView = win.contentView?.hitTest(event.locationInWindow)
            guard DrawingInputOverlay.InputView.shouldForwardCanvasWheelOrMagnify(
                hitView: hitView,
                canvasInputView: pointerBridge.inputView
            ) else {
                return event
            }
            if let canvasView = hostingCanvasView {
                let localPt = canvasView.convert(event.locationInWindow, from: nil)
                if !canvasView.bounds.contains(localPt) {
                    return event
                }
            } else if model.showPDFSidebar && event.locationInWindow.x < 252 {
                return event
            }
            if abs(event.magnification) > 0.004 {
                model.notifyZoomInteraction()
            }
            if model.isCanvasZoomLocked {
                return nil
            }
            wireScrollCoalescer()
            let factor = max(0.5, min(2.0, 1.0 + event.magnification))
            let cursorInView = macCanvasCursorPoint(from: event, in: win)
            scrollCoalescer.enqueueZoom(factor: factor, anchor: cursorInView, in: hostingCanvasView)
            let isZoomEnd = event.phase == .ended || event.phase == .cancelled
            if isZoomEnd {
                settleInteractivePanNow()
            } else {
                schedulePanSettle(delay: 0.12)
            }
            return nil
        }

        // Apple Pencil (2nd gen / Pro) double-tap over Sidecar arrives as `.changeMode`.
        // Don't require `NSApp.keyWindow != nil` since Sidecar focus sync can leave keyWindow
        // momentarily nil while the canvas is still the active window, but still verify it matches this window.
        changeModeMonitor = NSEvent.addLocalMonitorForEvents(matching: .changeMode) { event in
            guard let hostWin = hostingWindow else { return event }
            let activeWindow = event.window ?? NSApp.keyWindow ?? NSApp.mainWindow
            guard activeWindow === hostWin else { return event }
            if hostWin.attachedSheet == nil,
               !model.showWelcome,
               !model.showAbout {
                model.toggleEraserFromPencil()
            }
            return nil
        }
    }

    private func macCanvasCursorPoint(from event: NSEvent, in window: NSWindow) -> CGPoint {
        if let canvasView = hostingCanvasView {
            let localPt = canvasView.convert(event.locationInWindow, from: nil)
            let y = canvasView.isFlipped ? localPt.y : (canvasView.bounds.height - localPt.y)
            return CGPoint(x: localPt.x, y: y)
        }
        let contentH = window.contentView?.bounds.height ?? (viewSize?.height ?? 700)
        return CGPoint(
            x: event.locationInWindow.x,
            y: contentH - event.locationInWindow.y
        )
    }

    private func removeMonitors() {
        if let m = keyMonitor { NSEvent.removeMonitor(m) }
        if let m = scrollMonitor { NSEvent.removeMonitor(m) }
        if let m = magnifyMonitor { NSEvent.removeMonitor(m) }
        if let m = changeModeMonitor { NSEvent.removeMonitor(m) }
        keyMonitor = nil
        scrollMonitor = nil
        magnifyMonitor = nil
        changeModeMonitor = nil
    }

    private func applyMacZoom(factor: CGFloat, anchorInView: CGPoint) {
        if model.isCanvasZoomLocked { return }
        sceneAnimator.stop()
        let oldScale = max(viewport.scale, 0.01)
        let canvasX = (anchorInView.x - viewport.offset.width) / oldScale
        let canvasY = (anchorInView.y - viewport.offset.height) / oldScale
        if let pdf = model.pdfDocument, let size = viewSize, size.width > 0, size.height > 0 {
            model.pdfZoomMode = .free
            let proposedScale = oldScale * factor
            let proposedOffset = CGSize(
                width: anchorInView.x - canvasX * proposedScale,
                height: anchorInView.y - canvasY * proposedScale
            )
            let clamped = pdf.clampedViewport(
                offset: proposedOffset,
                scale: proposedScale,
                viewportSize: size,
                currentPageIndex: model.currentPDFPageIndex
            )
            viewport.scale = clamped.scale
            viewport.offset = clamped.offset
            clampMacPDFViewportIfNeeded(size: size)
        } else {
            let next = ViewportZoomMath.zoomedViewport(
                offset: viewport.offset,
                scale: oldScale,
                factor: factor,
                anchorInView: anchorInView,
                minScale: 0.3,
                maxScale: 5.0
            )
            viewport.scale = next.scale
            viewport.offset = next.offset
        }
        reportMacViewport(settled: false)
    }

    private func applyInitialMacCanvasLocationIfNeeded(size: CGSize) {
        guard model.pdfDocument == nil, size.width > 0, size.height > 0 else { return }
        if let saved = model.pendingInitialCanvasLocation,
           let cx = saved.centerX, cx.isFinite,
           let cy = saved.centerY, cy.isFinite,
           let sc = saved.scale, sc.isFinite, sc > 0.05 {
            model.pendingInitialCanvasLocation = nil
            sceneAnimator.stop()
            let s = min(max(CGFloat(sc), 0.15), 5.0)
            viewport.scale = s
            viewport.offset = CGSize(
                width: size.width / 2 - CGFloat(cx) * s,
                height: size.height / 2 - CGFloat(cy) * s
            )
            model.canRecordLastLocation = true
            reportMacViewport(settled: true)
        } else if !model.needsRecenter && model.pendingSceneNavigation == nil {
            model.canRecordLastLocation = true
        }
    }

    private func applyInitialMacPDFFit(size: CGSize) {
        guard let pdf = model.pdfDocument, size.width > 0, size.height > 0 else { return }
        model.needsPDFFit = false
        let overrideLock = model.needsInitialPDFFitOverrideLock
        model.needsInitialPDFFitOverrideLock = false
        sceneAnimator.stop()
        if let saved = model.pendingInitialPDFLocation {
            model.pendingInitialPDFLocation = nil
            let restored = saved.restoredPDFViewport(
                for: pdf,
                viewportSize: size,
                fallbackZoomMode: model.pdfZoomMode
            )
            model.currentPDFPageIndex = restored.pageIndex
            model.pdfZoomMode = restored.zoomMode
            viewport.scale = restored.scale
            viewport.offset = restored.offset
        } else if model.isPDFZoomLocked && !overrideLock {
            let target = pdf.viewportForPage(
                model.currentPDFPageIndex,
                scale: viewport.scale,
                viewportSize: size,
                lockScale: true
            )
            viewport.offset = target.offset
        } else {
            let target = pdf.viewport(
                for: model.pdfZoomMode,
                pageIndex: model.currentPDFPageIndex,
                viewportSize: size
            )
            viewport.scale = target.scale
            viewport.offset = target.offset
        }
        model.canRecordLastLocation = true
        reportMacViewport(settled: true)
    }

    private func syncMacCurrentPDFPage(size: CGSize? = nil) {
        guard let pdf = model.pdfDocument,
              pdf.scrollMode != .singlePage,
              let sz = size ?? viewSize,
              sz.width > 0, sz.height > 0 else { return }
        let safeScale = max(viewport.scale, 0.01)
        let visibleRect = CGRect(
            x: -viewport.offset.width / safeScale,
            y: -viewport.offset.height / safeScale,
            width: sz.width / safeScale,
            height: sz.height / safeScale
        )
        let active = pdf.activePageIndex(inVisibleRect: visibleRect)
        if model.currentPDFPageIndex != active {
            model.currentPDFPageIndex = active
        }
        lastMacPDFPageSyncTime = CACurrentMediaTime()
    }

    private func clampMacPDFViewportIfNeeded(size: CGSize? = nil, updateCurrentPage: Bool = true) {
        guard let pdf = model.pdfDocument,
              let sz = size ?? viewSize,
              sz.width > 0, sz.height > 0 else { return }
        let locked = model.isPDFZoomLocked
        let clamped = pdf.clampedViewport(
            offset: viewport.offset,
            scale: viewport.scale,
            viewportSize: sz,
            currentPageIndex: model.currentPDFPageIndex,
            lockScale: locked
        )
        if !locked && abs(clamped.scale - viewport.scale) > 0.0001 {
            viewport.scale = clamped.scale
        }
        if abs(clamped.offset.width - viewport.offset.width) > 0.01 || abs(clamped.offset.height - viewport.offset.height) > 0.01 {
            viewport.offset = clamped.offset
        }
        if updateCurrentPage && pdf.scrollMode != .singlePage && !sceneAnimator.isRunning {
            syncMacCurrentPDFPage(size: sz)
        }
    }

    private func animateMacToViewport(
        offset toOffset: CGSize,
        scale toScale: CGFloat,
        syncPageOnFinish: Bool = true
    ) {
        releasePanSnapshotNow()
        sceneAnimator.start(
            in: hostingCanvasView,
            fromOffset: viewport.offset,
            toOffset: toOffset,
            fromScale: viewport.scale,
            toScale: toScale,
            duration: 0.28,
            onStep: { nextOffset, nextScale in
                viewport.scale = nextScale
                viewport.offset = nextOffset
                reportMacViewport(settled: false)
            },
            onFinish: {
                if syncPageOnFinish {
                    syncMacCurrentPDFPage()
                }
                reportMacViewport(settled: true)
            }
        )
    }

    private func centerOnContent(canvasSize: CGSize) {
        sceneAnimator.stop()
        if let box = GeometryEngine.boundingBox(
            of: model.strokes,
            images: model.placedImages,
            fills: model.fills,
            shapes: model.shapes,
            textLabels: model.textLabels,
            padding: 60
        ), box.width > 0, box.height > 0 {
            let target = CanvasScene(name: "Center", center: CGPoint(x: box.midX, y: box.midY), scale: 1.0)
            animateMacToScene(target)
            return
        }
        if let firstScene = model.scenes.first {
            animateMacToScene(firstScene)
            return
        }
        viewport.offset = .zero
        viewport.scale = 1.0
        reportMacViewport(settled: true)
    }

    private func reportMacViewport(settled: Bool = true) {
        guard let size = viewSize, size.width > 0, size.height > 0 else { return }
        let safeScale = max(viewport.scale, 0.01)
        if abs(model.zoomDisplayScale - safeScale) > 0.005 {
            model.zoomDisplayScale = safeScale
        }
        model.currentViewportCenter = CGPoint(
            x: (size.width / 2 - viewport.offset.width) / safeScale,
            y: (size.height / 2 - viewport.offset.height) / safeScale
        )
        model.currentViewportOffset = viewport.offset
        model.currentViewportScale = safeScale
        let now = CACurrentMediaTime()
        if settled || (now - lastMacLocationSaveTime) >= 0.3 {
            lastMacLocationSaveTime = now
            model.recordCurrentViewportLocation(immediate: false)
        }
        if model.hasSelectedItems || model.activePDFTextSelection != nil {
            model.imageOverlayRevision &+= 1
        }
        if settled {
            model.captureDefaultSceneIfNeeded()
        }
    }

    private func fitMacContentToViewport() {
        guard !model.isCanvasZoomLocked else { return }
        let size = viewSize ?? CGSize(width: 1000, height: 700)
        if let pdf = model.pdfDocument {
            let target = pdf.viewportForPage(model.currentPDFPageIndex, viewportSize: size)
            animateMacToViewport(offset: target.offset, scale: target.scale)
            return
        }
        guard let box = GeometryEngine.boundingBox(of: model.strokes, images: model.placedImages, fills: model.fills, shapes: model.shapes, textLabels: model.textLabels, padding: 60),
              box.width > 0, box.height > 0 else {
            centerOnContent(canvasSize: size)
            return
        }
        let fitScale = min(max(min(size.width / box.width, size.height / box.height), 0.3), 2.5)
        let target = CanvasScene(name: "Fit", center: CGPoint(x: box.midX, y: box.midY), scale: fitScale)
        animateMacToScene(target)
    }

    private func scheduleMacShapeHold(at pt: CGPoint) {
        shapeHold.cancel()
        guard model.appSettings.enableShapeDetection else { return }
        shapeHold.anchor = pt
        let item = DispatchWorkItem {
            if model.snapCurrentStrokeToShape() {
                if model.currentStroke?.isHighlighter == true {
                    liveTicker.liveHighlighterTick &+= 1
                } else {
                    liveTicker.pointCount &+= 1
                }
            }
        }
        shapeHold.workItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.42, execute: item)
    }

    private func animateMacToScene(_ scene: CanvasScene) {
        let size = viewSize ?? CGSize(width: 1000, height: 700)
        let toScale = min(max(scene.cgScale, 0.3), 5.0)
        let toOffset = CGSize(
            width: size.width / 2 - scene.center.x * toScale,
            height: size.height / 2 - scene.center.y * toScale
        )
        releasePanSnapshotNow()
        sceneAnimator.start(
            in: hostingCanvasView,
            fromOffset: viewport.offset,
            toOffset: toOffset,
            fromScale: viewport.scale,
            toScale: toScale,
            duration: 0.32,
            onStep: { nextOffset, nextScale in
                viewport.scale = nextScale
                viewport.offset = nextOffset
                reportMacViewport(settled: false)
            },
            onFinish: {
                reportMacViewport(settled: true)
            }
        )
    }
}

// MARK: - Pointer Input + Zero-Lag Hardware Tool Cursors (macOS)

struct DrawingInputOverlay: NSViewRepresentable {
    let bridge: StablePointerBridge
    let cursorSignature: String

    static var debugInputLogging = false

    func makeNSView(context: Context) -> InputView {
        let view = InputView()
        view.bridge = bridge
        bridge.inputView = view
        view.lastCursorSignature = cursorSignature
        return view
    }

    func updateNSView(_ nsView: InputView, context: Context) {
        nsView.bridge = bridge
        bridge.inputView = nsView
        if nsView.lastCursorSignature != cursorSignature {
            nsView.lastCursorSignature = cursorSignature
            nsView.lastHoverCheckPoint = nil
            DispatchQueue.main.async { [weak nsView] in
                nsView?.refreshCursorIfOverCanvas()
            }
        }
    }

    final class InputView: NSView {
        var bridge: StablePointerBridge?
        var handler: CanvasPointerHandler? { bridge?.handler }
        var lastCursorSignature: String = ""
        var lastHoverCheckPoint: CGPoint?
        private var lastAppliedCursor: NSCursor?
        private var lastHoverPoint: CGPoint?
        private var isPencilInProximity: Bool = false
        private var lastTabletEventTime: CFTimeInterval = 0
        private var isFingerPanning: Bool = false
        private var lastPanPoint: CGPoint = .zero
        private var wasOverCanvas: Bool = false
        private let toolShadowController = ToolPointerShadowLayerController()
        private enum DraggingPDFOverlay {
            case loupe(id: String, pageIndex: Int, offsetNorm: CGPoint)
            case redaction(id: String, pageIndex: Int, offsetNorm: CGPoint)
        }
        private var draggingPDFOverlay: DraggingPDFOverlay? = nil
        private var pdfTextSelectionDrag: (pageIndex: Int, startNorm: CGPoint)? = nil
        private var handledRightClickRadialMenu: Bool = false
        private var rightClickRadialCenter: CGPoint = .zero

        // Hardware NSCursor caches (zero WindowServer frame lag)
        private static let moveHandleCursor: NSCursor = {
            let dim: CGFloat = 24
            let image = NSImage(size: NSSize(width: dim, height: dim), flipped: false) { rect in
                guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
                let cx = rect.midX
                let cy = rect.midY
                let arm: CGFloat = 8.5
                let head: CGFloat = 3.2

                func drawArrows(strokeColor: NSColor, width: CGFloat) {
                    ctx.saveGState()
                    ctx.setStrokeColor(strokeColor.cgColor)
                    ctx.setLineWidth(width)
                    ctx.setLineCap(.round)
                    ctx.setLineJoin(.round)
                    // Cross shafts
                    ctx.move(to: CGPoint(x: cx - arm, y: cy))
                    ctx.addLine(to: CGPoint(x: cx + arm, y: cy))
                    ctx.move(to: CGPoint(x: cx, y: cy - arm))
                    ctx.addLine(to: CGPoint(x: cx, y: cy + arm))
                    // Left arrow head
                    ctx.move(to: CGPoint(x: cx - arm + head, y: cy + head))
                    ctx.addLine(to: CGPoint(x: cx - arm, y: cy))
                    ctx.addLine(to: CGPoint(x: cx - arm + head, y: cy - head))
                    // Right arrow head
                    ctx.move(to: CGPoint(x: cx + arm - head, y: cy + head))
                    ctx.addLine(to: CGPoint(x: cx + arm, y: cy))
                    ctx.addLine(to: CGPoint(x: cx + arm - head, y: cy - head))
                    // Top arrow head
                    ctx.move(to: CGPoint(x: cx - head, y: cy + arm - head))
                    ctx.addLine(to: CGPoint(x: cx, y: cy + arm))
                    ctx.addLine(to: CGPoint(x: cx + head, y: cy + arm - head))
                    // Bottom arrow head
                    ctx.move(to: CGPoint(x: cx - head, y: cy - arm + head))
                    ctx.addLine(to: CGPoint(x: cx, y: cy - arm))
                    ctx.addLine(to: CGPoint(x: cx + head, y: cy - arm + head))
                    ctx.strokePath()
                    ctx.restoreGState()
                }
                // Crisp outer white halo + dark interior so visible on light & dark backgrounds
                drawArrows(strokeColor: .white, width: 3.4)
                drawArrows(strokeColor: .black, width: 1.6)
                return true
            }
            return NSCursor(image: image, hotSpot: NSPoint(x: dim / 2, y: dim / 2))
        }()

        override init(frame frameRect: NSRect) {
            super.init(frame: frameRect)
            wantsLayer = true
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            wantsLayer = true
        }

        override var acceptsFirstResponder: Bool { true }
        override var isFlipped: Bool { true }

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            for area in trackingAreas { removeTrackingArea(area) }
            addTrackingArea(NSTrackingArea(
                rect: .zero,
                options: [.mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .activeInKeyWindow, .inVisibleRect],
                owner: self,
                userInfo: nil
            ))
        }

        static func shouldForwardCanvasWheelOrMagnify(
            hitView: NSView?,
            canvasInputView: NSView?
        ) -> Bool {
            guard let hit = hitView else { return false }
            var cur: NSView? = hit
            while let v = cur {
                if v is NSScrollView || v is NSTextView {
                    return false
                }
                cur = v.superview
            }
            if let canvasInputView {
                return hit === canvasInputView || hit.isDescendant(of: canvasInputView)
            }
            return true
        }

        func isWindowPointOverCanvas(_ windowPoint: CGPoint) -> Bool {
            guard let window, let contentView = window.contentView else { return false }
            let hit = contentView.hitTest(windowPoint)
            return hit === self || (hit != nil && hit!.isDescendant(of: self))
        }

        private func applyCursor(_ cursor: NSCursor) {
            if cursor !== lastAppliedCursor {
                lastAppliedCursor = cursor
                cursor.set()
            }
        }

        private func syncEraserHover(atViewPoint point: CGPoint?) {
            guard let h = handler else { return }
            let model = h.model
            if let point,
               !isFingerPanning,
               model.currentTool == .eraser,
               (!model.isPDFMode || model.isPDFAnnotationMode),
               model.activePDFOverlayTool == .none,
               !model.isEditingText {
                model.eraserHoverCanvasPoint = canvasPoint(forViewPoint: point)
            } else if model.eraserHoverCanvasPoint != nil {
                model.eraserHoverCanvasPoint = nil
            }
        }

        private func syncToolShadow(atViewPoint point: CGPoint?, event: NSEvent? = nil, isDragging: Bool = false) {
            guard let h = handler, let point, !isFingerPanning else {
                toolShadowController.hide()
                return
            }
            let model = h.model
            guard model.appSettings.showToolPointerShadow,
                  ToolPointerShadowPhysics.supportsShadow(for: model.currentTool),
                  (!model.isPDFMode || model.isPDFAnnotationMode),
                  model.activePDFOverlayTool == .none,
                  !model.isEditingText,
                  !model.showPencilSqueezePalette else {
                toolShadowController.hide()
                return
            }
            if let layer = self.layer {
                toolShadowController.attach(to: layer)
            }
            let canvasPt = canvasPoint(forViewPoint: point)
            let darkSurface: Bool = {
                if let pdf = model.pdfDocument,
                   pdf.pageIndex(at: canvasPt, activeSinglePage: model.currentPDFPageIndex) != nil {
                    return pdf.appearance == .smartInvert
                }
                return model.appSettings.isDarkMode
            }()
            let angles = ToolPointerShadowPhysics.anglesFromMacTilt(event?.tilt ?? .zero)
            toolShadowController.update(
                tipPoint: point,
                tool: model.currentTool,
                isDarkSurface: darkSurface,
                azimuth: angles.azimuth,
                altitude: angles.altitude,
                zOffset: isDragging ? 0.0 : 0.18,
                showNibDot: false
            )
        }

        func refreshCursorIfOverCanvas() {
            guard let window else { return }
            let winPt = window.mouseLocationOutsideOfEventStream
            guard isWindowPointOverCanvas(winPt) else {
                wasOverCanvas = false
                lastAppliedCursor = nil
                syncEraserHover(atViewPoint: nil)
                syncToolShadow(atViewPoint: nil)
                return
            }
            let localPt = convert(winPt, from: nil)
            lastHoverPoint = localPt
            lastHoverCheckPoint = localPt
            handler?.model.lastPencilHoverScreenPoint = localPt
            syncEraserHover(atViewPoint: localPt)
            syncToolShadow(atViewPoint: localPt)
            wasOverCanvas = true
            applyCursor(activeCanvasCursor(at: localPt))
        }

        private func resizeCursor(forCorner corner: Int, rotation: CGFloat) -> NSCursor {
            let baseAngle: CGFloat
            switch corner {
            case 0: baseAngle = -3 * .pi / 4
            case 1: baseAngle = -.pi / 4
            case 2: baseAngle = .pi / 4
            default: baseAngle = 3 * .pi / 4
            }
            var angle = (baseAngle + rotation).truncatingRemainder(dividingBy: .pi)
            if angle < 0 { angle += .pi }
            if angle < .pi / 8 || angle >= 7 * .pi / 8 {
                return NSCursor.frameResize(position: .left, directions: .all)
            } else if angle < 3 * .pi / 8 {
                return NSCursor.frameResize(position: .topLeft, directions: .all)
            } else if angle < 5 * .pi / 8 {
                return NSCursor.frameResize(position: .top, directions: .all)
            } else {
                return NSCursor.frameResize(position: .topRight, directions: .all)
            }
        }

        private func canvasPoint(forViewPoint p: CGPoint) -> CGPoint {
            guard let h = handler else { return p }
            let safeScale = max(h.scale, 0.01)
            return CGPoint(
                x: (p.x - h.offset.width) / safeScale,
                y: (p.y - h.offset.height) / safeScale
            )
        }

        private func cachedToolCursor(for model: DrawingModel) -> NSCursor {
            if model.activePDFOverlayTool != .none {
                return NSCursor.crosshair
            }
            switch model.currentTool {
            case .shape:
                return NSCursor.crosshair
            case .text:
                return NSCursor.iBeam
            case .pointer, .select, .pen, .sharpie, .highlighter, .eraser, .fill:
                return NSCursor.arrow
            }
        }

        /// Computes the exact zero-lag hardware `NSCursor` for the canvas point.
        private func activeCanvasCursor(at point: CGPoint) -> NSCursor {
            if isFingerPanning { return NSCursor.closedHand }
            guard let h = handler else { return NSCursor.arrow }
            let model = h.model
            if model.isEditingText { return NSCursor.arrow }
            if model.activePDFOverlayTool != .none { return NSCursor.crosshair }
            if model.isPDFMode && !model.isPDFAnnotationMode {
                if pdfTextSelectionDrag != nil {
                    return NSCursor.iBeam
                }
                if !model.isPDFScrollingFast, let pdf = model.pdfDocument {
                    let cp = canvasPoint(forViewPoint: point)
                    if let pageIdx = pdf.pageIndex(at: cp, activeSinglePage: model.currentPDFPageIndex) {
                        let pr = pdf.pageRect(at: pageIdx)
                        let normPt = CGPoint(
                            x: (cp.x - pr.minX) / max(pr.width, 1),
                            y: (cp.y - pr.minY) / max(pr.height, 1)
                        )
                        if PDFTextEngine.hitTestLink(at: normPt, pageIndex: pageIdx, in: pdf.pdfData) != nil {
                            return NSCursor.pointingHand
                        }
                        if PDFTextEngine.hasSelectableText(at: normPt, pageIndex: pageIdx, in: pdf.pdfData) {
                            return NSCursor.iBeam
                        }
                    }
                }
                return NSCursor.openHand
            }

            let cp = canvasPoint(forViewPoint: point)
            let safeScale = max(h.scale, 0.01)

            // Text tool or Select tool with selected textboxes:
            // Show move cursor near edge, I-beam over interior text, grab on rotate handle.
            if model.currentTool == .text {
                if model.isRotating { return NSCursor.closedHand }
                if model.isMoving { return Self.moveHandleCursor }
                if !model.selectedTextIds.isEmpty, model.hitTestRotateHandle(cp, scale: safeScale) {
                    return NSCursor.openHand
                }
                if let hitZone = model.hitTestSelectedTextZone(at: cp, scale: safeScale) {
                    return hitZone.zone == .edge ? Self.moveHandleCursor : NSCursor.iBeam
                }
                return NSCursor.iBeam
            }

            if model.currentTool.isSelectionTool {
                if model.isResizing {
                    if let imgId = model.resizeImageId,
                       let img = model.placedImages.first(where: { $0.id == imgId }) {
                        return resizeCursor(forCorner: model.resizeCorner, rotation: img.cgRotation)
                    }
                    if let shapeId = model.resizeShapeId,
                       let sh = model.shapes.first(where: { $0.id == shapeId }) {
                        return sh.kind.isLineLike
                            ? NSCursor.crosshair
                            : resizeCursor(forCorner: model.resizeCorner, rotation: sh.cgRotation)
                    }
                }
                if model.isQuickConnecting { return NSCursor.crosshair }
                if model.isRotating { return NSCursor.closedHand }
                if model.isMoving { return Self.moveHandleCursor }

                if model.hitTestQuickConnectHandle(cp, scale: safeScale) != nil {
                    return NSCursor.crosshair
                }
                if let hit = model.hitTestResizeHandle(cp, scale: safeScale),
                   let img = model.placedImages.first(where: { $0.id == hit.imgId }) {
                    return resizeCursor(forCorner: hit.corner, rotation: img.cgRotation)
                }
                if let hit = model.hitTestShapeHandle(cp, scale: safeScale),
                   let sh = model.shapes.first(where: { $0.id == hit.shapeId }) {
                    return sh.kind.isLineLike
                        ? NSCursor.crosshair
                        : resizeCursor(forCorner: hit.handleIndex, rotation: sh.cgRotation)
                }
                if model.hitTestRotateHandle(cp, scale: safeScale) {
                    return NSCursor.openHand
                }
                if let hitZone = model.hitTestSelectedTextZone(at: cp, scale: safeScale) {
                    return hitZone.zone == .edge ? Self.moveHandleCursor : NSCursor.iBeam
                }
                if model.hasSelectedItems && (
                    model.isPointOnSelectedItem(cp) ||
                    (!model.selectionBoundary.isEmpty && model.isPointInSelectionBoundary(cp))
                ) {
                    return Self.moveHandleCursor
                }
                return NSCursor.arrow
            }

            return cachedToolCursor(for: model)
        }

        private func updateHoverDot(at point: CGPoint?, force: Bool = false, event: NSEvent? = nil, isDragging: Bool = false) {
            lastHoverPoint = point
            if let point {
                handler?.model.lastPencilHoverScreenPoint = point
            }
            syncEraserHover(atViewPoint: point)
            syncToolShadow(atViewPoint: point, event: event, isDragging: isDragging)
            guard let point else {
                if wasOverCanvas {
                    wasOverCanvas = false
                    lastHoverCheckPoint = nil
                    lastAppliedCursor = nil
                    NSCursor.arrow.set()
                }
                return
            }
            if !force, wasOverCanvas, let prev = lastHoverCheckPoint {
                let dx = point.x - prev.x
                let dy = point.y - prev.y
                if dx * dx + dy * dy < 1.0 {
                    return
                }
            }
            lastHoverCheckPoint = point
            wasOverCanvas = true
            applyCursor(activeCanvasCursor(at: point))
        }

        override func cursorUpdate(with event: NSEvent) {
            if isWindowPointOverCanvas(event.locationInWindow) {
                let p = convert(event.locationInWindow, from: nil)
                lastHoverPoint = p
                lastHoverCheckPoint = p
                handler?.model.lastPencilHoverScreenPoint = p
                syncEraserHover(atViewPoint: p)
                wasOverCanvas = true
                let cur = activeCanvasCursor(at: p)
                lastAppliedCursor = cur
                cur.set()
            } else {
                wasOverCanvas = false
                lastAppliedCursor = nil
                syncEraserHover(atViewPoint: nil)
                super.cursorUpdate(with: event)
            }
        }

        private func log(_ event: NSEvent, _ phase: String) {
            guard DrawingInputOverlay.debugInputLogging else { return }
            let device: String
            if event.type == .tabletProximity || event.subtype == .tabletProximity {
                device = "\(event.pointingDeviceType.rawValue)"
            } else {
                device = "n/a"
            }
            print("[CanvasInput] \(phase) type=\(event.type.rawValue) subtype=\(event.subtype.rawValue) device=\(device)")
        }

        private func isExplicitTabletEvent(_ event: NSEvent) -> Bool {
            if event.type == .tabletPoint || event.type == .tabletProximity { return true }
            if event.subtype == .tabletPoint || event.subtype == .tabletProximity { return true }
            return false
        }

        private func isPencil(_ event: NSEvent) -> Bool {
            if isExplicitTabletEvent(event) { return true }
            // Over macOS Sidecar, initial mouseDown/mouseDragged events for an Apple Pencil stroke
            // sometimes arrive with `.mouseEvent` subtype while the Pencil is in proximity or right
            // after a tablet event. Treat those as Pencil so they never hijack into a grab-hand pan.
            if isPencilInProximity { return true }
            if (CACurrentMediaTime() - lastTabletEventTime) < 0.35 { return true }
            return false
        }

        private func shouldPanWithNonPencil(_ event: NSEvent, handler: CanvasPointerHandler) -> Bool {
            if handler.model.isPDFMode && !handler.model.isPDFAnnotationMode {
                return !isPencil(event)
            }
            guard !handler.model.currentTool.isSelectionTool else { return false }
            guard handler.model.appSettings.pencilOnly else { return false }
            return !isPencil(event)
        }

        private func shouldAcceptInput(_ event: NSEvent, handler: CanvasPointerHandler) -> Bool {
            if handler.model.isPDFMode && !handler.model.isPDFAnnotationMode {
                if isPencil(event) {
                    handler.model.setPDFAnnotationMode(true)
                    return true
                }
                return false
            }
            if handler.model.currentTool.isSelectionTool { return true }
            if !handler.model.appSettings.pencilOnly { return true }
            return isPencil(event)
        }

        private func canvasPoint(for event: NSEvent) -> CGPoint {
            let p = convert(event.locationInWindow, from: nil)
            guard let h = handler else { return p }
            let safeScale = max(h.scale, 0.01)
            return CGPoint(
                x: (p.x - h.offset.width) / safeScale,
                y: (p.y - h.offset.height) / safeScale
            )
        }

        override func tabletProximity(with event: NSEvent) {
            super.tabletProximity(with: event)
            isPencilInProximity = event.isEnteringProximity
            if event.isEnteringProximity {
                lastTabletEventTime = CACurrentMediaTime()
            }
        }

        override func mouseDown(with event: NSEvent) {
            log(event, "down")
            super.mouseDown(with: event)
            if isExplicitTabletEvent(event) {
                lastTabletEventTime = CACurrentMediaTime()
            }
            guard let h = handler else { return }
            let loc = convert(event.locationInWindow, from: nil)
            let cp = canvasPoint(for: event)

            // Phase 1 & 2 PDF Interactive Overlays (Sticky Note hit, Overlay Tool placement, Links & Double-click Word Selection)
            if let pdf = h.model.pdfDocument,
               let pageIdx = pdf.pageIndex(at: cp, activeSinglePage: h.model.currentPDFPageIndex) {
                let pr = pdf.pageRect(at: pageIdx)
                let nx = Double((cp.x - pr.minX) / max(pr.width, 1))
                let ny = Double((cp.y - pr.minY) / max(pr.height, 1))

                // Active PDF overlay tool (Sticky Note / Redaction / Loupe)
                if h.model.activePDFOverlayTool != .none {
                    switch h.model.activePDFOverlayTool {
                    case .stickyNote:
                        h.model.addPDFStickyNote(pageIndex: pageIdx, normalizedX: nx, normalizedY: ny)
                    case .redaction:
                        h.model.beginPDFRedactionDrag(pageIndex: pageIdx, startNorm: CGPoint(x: nx, y: ny))
                    case .loupe:
                        h.model.addPDFLoupe(pageIndex: pageIdx, centerX: nx, centerY: ny)
                    case .none:
                        break
                    }
                    return
                }

                // Pointer tool dragging/selecting PDF Loupes and Redactions
                if h.model.currentTool == .pointer {
                    if let hitLoupe = PDFMarkupCanvasRenderer.hitTestLoupe(
                        at: cp,
                        loupes: pdf.loupes,
                        pageIndex: pageIdx,
                        pageRect: pr
                    ) {
                        h.model.clearSelection()
                        h.model.selectedPDFLoupeId = hitLoupe.id
                        h.model.recordUndoSnapshotForOverlayDrag()
                        draggingPDFOverlay = .loupe(id: hitLoupe.id, pageIndex: pageIdx, offsetNorm: CGPoint(x: nx - hitLoupe.centerX, y: ny - hitLoupe.centerY))
                        return
                    }
                    if let hitRed = PDFMarkupCanvasRenderer.hitTestRedaction(
                        at: cp,
                        redactions: pdf.redactions,
                        pageIndex: pageIdx,
                        pageRect: pr
                    ) {
                        h.model.clearSelection()
                        h.model.selectedPDFRedactionId = hitRed.id
                        h.model.recordUndoSnapshotForOverlayDrag()
                        draggingPDFOverlay = .redaction(id: hitRed.id, pageIndex: pageIdx, offsetNorm: CGPoint(x: nx - hitRed.rect.x, y: ny - hitRed.rect.y))
                        return
                    }
                }

                // Tapping an existing Sticky Note opens its popover
                if let hitNote = PDFMarkupCanvasRenderer.hitTestStickyNote(
                    at: cp,
                    notes: pdf.stickyNotes,
                    pageIndex: pageIdx,
                    pageRect: pr
                ) {
                    h.model.activePDFStickyNoteId = hitNote.id
                    return
                }

                // Reading Mode: triple-click selects line, double-click selects word,
                // single-click on link follows link, click-and-drag over selectable text selects lines.
                if !h.model.isPDFAnnotationMode && !isPencil(event) {
                    h.onBeginDraw?()
                    let normPt = CGPoint(x: nx, y: ny)
                    if event.clickCount >= 3 {
                        if let lineSel = PDFTextEngine.selectLine(
                            at: normPt,
                            pageIndex: pageIdx,
                            in: pdf.pdfData
                        ) {
                            h.model.isDraggingPDFTextSelection = false
                            h.model.activePDFTextSelection = lineSel
                            return
                        }
                    } else if event.clickCount == 2 {
                        if let wordSel = PDFTextEngine.selectWord(
                            at: normPt,
                            pageIndex: pageIdx,
                            in: pdf.pdfData
                        ) {
                            h.model.isDraggingPDFTextSelection = false
                            h.model.activePDFTextSelection = wordSel
                            return
                        }
                    } else if let linkHit = PDFTextEngine.hitTestLink(
                        at: normPt,
                        pageIndex: pageIdx,
                        in: pdf.pdfData
                    ) {
                        if let dest = linkHit.destinationPageIndex {
                            h.model.goToPDFPage(dest, recordHistory: true)
                            return
                        } else if let url = linkHit.url {
                            NSWorkspace.shared.open(url)
                            return
                        }
                    } else if PDFTextEngine.hasSelectableText(
                        at: normPt,
                        pageIndex: pageIdx,
                        in: pdf.pdfData
                    ) {
                        pdfTextSelectionDrag = (pageIndex: pageIdx, startNorm: normPt)
                        h.model.isDraggingPDFTextSelection = true
                        h.model.activePDFTextSelection = nil
                        applyCursor(NSCursor.iBeam)
                        return
                    } else if h.model.activePDFTextSelection != nil {
                        h.model.isDraggingPDFTextSelection = false
                        h.model.activePDFTextSelection = nil
                    }
                }
            }

            if shouldPanWithNonPencil(event, handler: h) {
                h.onBeginDraw?()
                isFingerPanning = true
                lastPanPoint = loc
                syncEraserHover(atViewPoint: nil)
                syncToolShadow(atViewPoint: nil)
                applyCursor(NSCursor.closedHand)
                return
            }
            isFingerPanning = false
            guard shouldAcceptInput(event, handler: h) else { return }
            h.onChange(cp, drawing: true, shiftPressed: event.modifierFlags.contains(.shift))
            updateHoverDot(at: loc, force: true, event: event, isDragging: true)
        }

        override func mouseDragged(with event: NSEvent) {
            super.mouseDragged(with: event)
            let explicitTablet = isExplicitTabletEvent(event)
            if explicitTablet {
                lastTabletEventTime = CACurrentMediaTime()
            }
            guard let h = handler else { return }
            let loc = convert(event.locationInWindow, from: nil)
            if let textDrag = pdfTextSelectionDrag, let pdf = h.model.pdfDocument {
                let cp = canvasPoint(for: event)
                let pr = pdf.pageRect(at: textDrag.pageIndex)
                let nx = min(max((cp.x - pr.minX) / max(pr.width, 1), 0), 1)
                let ny = min(max((cp.y - pr.minY) / max(pr.height, 1), 0), 1)
                h.model.activePDFTextSelection = PDFTextEngine.selectText(
                    from: textDrag.startNorm,
                    to: CGPoint(x: nx, y: ny),
                    pageIndex: textDrag.pageIndex,
                    in: pdf.pdfData
                )
                applyCursor(NSCursor.iBeam)
                return
            }
            if let drag = h.model.activePDFRedactionDrag, let pdf = h.model.pdfDocument {
                let cp = canvasPoint(for: event)
                let pr = pdf.pageRect(at: drag.pageIndex)
                let nx = (cp.x - pr.minX) / max(pr.width, 1)
                let ny = (cp.y - pr.minY) / max(pr.height, 1)
                h.model.updatePDFRedactionDrag(to: CGPoint(x: nx, y: ny))
                return
            }
            if let overlayDrag = draggingPDFOverlay, let pdf = h.model.pdfDocument {
                let cp = canvasPoint(for: event)
                switch overlayDrag {
                case .loupe(let id, let pageIdx, let offsetNorm):
                    if var loupe = pdf.loupes.first(where: { $0.id == id }) {
                        let pr = pdf.pageRect(at: pageIdx)
                        let nx = Double((cp.x - pr.minX) / max(pr.width, 1)) - Double(offsetNorm.x)
                        let ny = Double((cp.y - pr.minY) / max(pr.height, 1)) - Double(offsetNorm.y)
                        loupe.centerX = min(max(nx, 0.04), 0.96)
                        loupe.centerY = min(max(ny, 0.04), 0.96)
                        h.model.updatePDFLoupe(loupe, recordUndo: false)
                    }
                case .redaction(let id, let pageIdx, let offsetNorm):
                    if var red = pdf.redactions.first(where: { $0.id == id }) {
                        let pr = pdf.pageRect(at: pageIdx)
                        let nx = Double((cp.x - pr.minX) / max(pr.width, 1)) - Double(offsetNorm.x)
                        let ny = Double((cp.y - pr.minY) / max(pr.height, 1)) - Double(offsetNorm.y)
                        red.rect.x = min(max(nx, 0), max(0, 1 - red.rect.width))
                        red.rect.y = min(max(ny, 0), max(0, 1 - red.rect.height))
                        h.model.updatePDFRedaction(red, recordUndo: false)
                    }
                }
                return
            }
            if isFingerPanning {
                if explicitTablet {
                    // Sidecar delivered the tablet subtype one tick after mouseDown — recover into drawing immediately.
                    isFingerPanning = false
                    if h.model.isPDFMode && !h.model.isPDFAnnotationMode {
                        h.model.setPDFAnnotationMode(true)
                    }
                    h.onChange(canvasPoint(for: event), drawing: true, shiftPressed: event.modifierFlags.contains(.shift))
                    updateHoverDot(at: loc, force: true, event: event, isDragging: true)
                    return
                }
                let delta = CGSize(width: loc.x - lastPanPoint.x, height: loc.y - lastPanPoint.y)
                lastPanPoint = loc
                h.onPan(delta)
                applyCursor(NSCursor.closedHand)
                return
            }
            guard shouldAcceptInput(event, handler: h) else { return }
            h.onChange(canvasPoint(for: event), drawing: false, shiftPressed: event.modifierFlags.contains(.shift))
            let isActiveDrawDrag = h.model.currentStroke != nil || h.model.currentShape != nil || !h.model.fillDrawPoints.isEmpty
            if isActiveDrawDrag {
                lastHoverPoint = loc
                h.model.lastPencilHoverScreenPoint = loc
                syncEraserHover(atViewPoint: loc)
                syncToolShadow(atViewPoint: loc, event: event, isDragging: true)
            } else {
                updateHoverDot(at: loc, event: event, isDragging: false)
            }
        }

        override func mouseUp(with event: NSEvent) {
            log(event, "up")
            super.mouseUp(with: event)
            if isExplicitTabletEvent(event) {
                lastTabletEventTime = CACurrentMediaTime()
            }
            let loc = convert(event.locationInWindow, from: nil)
            if pdfTextSelectionDrag != nil {
                pdfTextSelectionDrag = nil
                handler?.model.isDraggingPDFTextSelection = false
                updateHoverDot(at: loc, force: true)
                return
            }
            if let h = handler, h.model.activePDFRedactionDrag != nil {
                h.model.commitPDFRedactionDrag()
                updateHoverDot(at: loc, force: true)
                return
            }
            if draggingPDFOverlay != nil {
                draggingPDFOverlay = nil
                updateHoverDot(at: loc, force: true)
                return
            }
            if isFingerPanning {
                isFingerPanning = false
                handler?.onPanEnd?()
                updateHoverDot(at: loc, force: true)
                return
            }
            guard let h = handler, shouldAcceptInput(event, handler: h) else { return }
            h.onEnd()
            updateHoverDot(at: loc, force: true)
        }

        override func rightMouseDown(with event: NSEvent) {
            guard let h = handler else {
                handledRightClickRadialMenu = false
                super.rightMouseDown(with: event)
                return
            }
            let model = h.model
            // Open the radial palette on right-click in Canvas Mode and PDF Annotation Mode ONLY.
            // Never open the radial palette in PDF Reading Mode.
            if !model.isEditingText && (!model.isPDFMode || model.isPDFAnnotationMode) {
                handledRightClickRadialMenu = true
                let loc = convert(event.locationInWindow, from: nil)
                model.lastCanvasTapLocation = canvasPoint(for: event)
                let fallback = bounds.size.width > 0 && bounds.size.height > 0
                    ? bounds.size
                    : CGSize(width: 1000, height: 700)
                model.togglePencilSqueezePalette(at: loc, fallbackSize: fallback)
                if model.showPencilSqueezePalette {
                    syncToolShadow(atViewPoint: nil)
                    rightClickRadialCenter = PencilSqueezePaletteView.clampedCenter(
                        for: model.pencilSqueezePaletteLocation,
                        in: fallback
                    )
                }
                return
            }
            handledRightClickRadialMenu = false
            super.rightMouseDown(with: event)
        }

        override func rightMouseDragged(with event: NSEvent) {
            if handledRightClickRadialMenu, let model = handler?.model, model.showPencilSqueezePalette {
                let loc = convert(event.locationInWindow, from: nil)
                model.radialDragOffset = CGSize(
                    width: loc.x - rightClickRadialCenter.x,
                    height: loc.y - rightClickRadialCenter.y
                )
                return
            }
            super.rightMouseDragged(with: event)
        }

        override func rightMouseUp(with event: NSEvent) {
            if handledRightClickRadialMenu {
                handledRightClickRadialMenu = false
                if let model = handler?.model, model.showPencilSqueezePalette, let offset = model.radialDragOffset {
                    let dist = hypot(offset.width, offset.height)
                    if dist >= PencilSqueezePaletteView.flickDeadzone {
                        model.radialDragCommitNonce &+= 1
                    } else {
                        model.radialDragOffset = nil
                    }
                }
                return
            }
            super.rightMouseUp(with: event)
        }

        override func mouseMoved(with event: NSEvent) {
            if isExplicitTabletEvent(event) {
                lastTabletEventTime = CACurrentMediaTime()
            }
            if isWindowPointOverCanvas(event.locationInWindow) {
                updateHoverDot(at: convert(event.locationInWindow, from: nil), event: event)
            } else {
                wasOverCanvas = false
                syncEraserHover(atViewPoint: nil)
                syncToolShadow(atViewPoint: nil)
            }
        }

        override func mouseExited(with event: NSEvent) {
            if isFingerPanning {
                isFingerPanning = false
                handler?.onPanEnd?()
            }
            updateHoverDot(at: nil)
        }

        override func touchesBegan(with event: NSEvent) { super.touchesBegan(with: event) }
        override func touchesMoved(with event: NSEvent) { super.touchesMoved(with: event) }
        override func touchesEnded(with event: NSEvent) { super.touchesEnded(with: event) }
        override func touchesCancelled(with event: NSEvent) { super.touchesCancelled(with: event) }
    }
}

final class CanvasPointerHandler {
    let model: DrawingModel
    private let viewport: MacViewportState
    var offset: CGSize { viewport.offset }
    var scale: CGFloat { max(viewport.scale, 0.01) }
    let onPoint: (Int) -> Void
    var onBeginDraw: (() -> Void)?
    let onPan: (CGSize) -> Void
    let onPanEnd: (() -> Void)?
    var lastSelectTap: Date = .distantPast
    var lastEmptyTap: Date = .distantPast
    var lastTextTap: Date = .distantPast
    var lastTextTapId: UUID? = nil
    var marqueeStartPoint: CGPoint? = nil

    fileprivate init(
        model: DrawingModel,
        viewport: MacViewportState,
        onPoint: @escaping (Int) -> Void,
        onBeginDraw: (() -> Void)?,
        onPan: @escaping (CGSize) -> Void,
        onPanEnd: (() -> Void)? = nil
    ) {
        self.model = model
        self.viewport = viewport
        self.onPoint = onPoint
        self.onBeginDraw = onBeginDraw
        self.onPan = onPan
        self.onPanEnd = onPanEnd
    }

    func onChange(_ canvas: CGPoint, drawing: Bool, shiftPressed: Bool = false) {
        if drawing {
            onBeginDraw?()
            model.lastCanvasTapLocation = canvas
            if model.isEditingText {
                model.commitTextEditing()
                if (model.currentTool == .text || model.currentTool.isSelectionTool),
                   let existing = model.hitTestTextLabel(at: canvas) {
                    let now = Date()
                    _ = model.selectElement(at: canvas, scale: scale)
                    self.lastTextTapId = existing.id
                    self.lastTextTap = now
                    self.lastSelectTap = now
                    model.beginMove(at: canvas, scale: scale)
                }
                return
            }
        }

        if model.currentTool.isSelectionTool {
            if let mStart = self.marqueeStartPoint, !drawing {
                model.updateMarqueeSelection(from: mStart, to: canvas)
                return
            }
            if let start = model.pendingDeselectPoint, !drawing {
                let threshold = 6 / max(scale, 0.1)
                if GeometryEngine.distanceSquared(start, canvas) > threshold * threshold {
                    model.pendingDeselectPoint = nil
                    model.beginLasso(at: start)
                    model.addLassoPoint(canvas)
                }
                return
            }
            if model.isRotating {
                model.updateRotate(to: canvas, snapTo15Degrees: shiftPressed)
                return
            }
            if model.isQuickConnecting {
                model.updateShape(to: canvas, constrain: shiftPressed, scale: scale)
                return
            }
            if model.isMoving || model.isResizing {
                let delta = CGSize(width: canvas.x - model.lastMovePoint.x, height: canvas.y - model.lastMovePoint.y)
                model.moveSelected(by: delta, lockAspect: shiftPressed, scale: scale)
                model.lastMovePoint = canvas
                return
            }
            let hasSelection = model.hasSelectedItems || !model.selectionBoundary.isEmpty
            if drawing && hasSelection {
                if model.hitTestRotateHandle(canvas, scale: scale) {
                    model.beginRotate(at: canvas, scale: scale)
                    return
                }
                if let qh = model.hitTestQuickConnectHandle(canvas, scale: scale) {
                    model.beginQuickConnect(from: qh, at: canvas, scale: scale)
                    return
                }
                if model.hitTestResizeHandle(canvas, scale: scale) != nil || model.hitTestShapeHandle(canvas, scale: scale) != nil {
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                if let hitZone = model.hitTestSelectedTextZone(at: canvas, scale: scale) {
                    if hitZone.zone == .interior {
                        self.lastSelectTap = .distantPast
                        model.beginTextEditing(at: hitZone.label.cgPosition, existingId: hitZone.label.id)
                        return
                    }
                    self.lastSelectTap = Date()
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                let onSelected = model.isPointOnSelectedItem(canvas) || (!model.selectionBoundary.isEmpty && model.isPointInSelectionBoundary(canvas))
                if onSelected {
                    let now = Date()
                    if now.timeIntervalSince(self.lastSelectTap) < 0.4 {
                        self.lastSelectTap = .distantPast
                        if let lbl = model.hitTestTextLabel(at: canvas), model.selectedTextIds.contains(lbl.id) {
                            model.beginTextEditing(at: lbl.cgPosition, existingId: lbl.id)
                            return
                        }
                        if let sh = model.hitTestSelectedShape(at: canvas, scale: scale) {
                            model.editingShapeLabelId = sh.id
                            return
                        }
                        model.showDeleteMenu = true
                        model.deleteMenuLocation = CGPoint(x: canvas.x * scale + offset.width + 60, y: canvas.y * scale + offset.height)
                        return
                    }
                    self.lastSelectTap = now
                    model.beginMove(at: canvas, scale: scale)
                } else {
                    if model.currentTool == .pointer && model.selectElement(at: canvas, scale: scale) {
                        self.lastSelectTap = Date()
                        model.beginMove(at: canvas, scale: scale)
                        return
                    }
                    if let hitOtherText = model.hitTestTextLabel(at: canvas) {
                        let now = Date()
                        _ = model.selectElement(at: canvas, scale: scale)
                        self.lastSelectTap = now
                        self.lastTextTapId = hitOtherText.id
                        self.lastTextTap = now
                        model.beginMove(at: canvas, scale: scale)
                        return
                    }
                    model.clearSelection()
                    if model.currentTool == .pointer {
                        self.marqueeStartPoint = canvas
                        model.beginMarqueeSelection(at: canvas)
                    } else {
                        model.pendingDeselectPoint = canvas
                    }
                }
                return
            }
            if drawing && model.selectionLasso.isEmpty {
                if model.currentTool == .pointer && model.selectElement(at: canvas, scale: scale) {
                    self.lastSelectTap = Date()
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                if let hitText = model.hitTestTextLabel(at: canvas) {
                    let now = Date()
                    _ = model.selectElement(at: canvas, scale: scale)
                    self.lastSelectTap = now
                    self.lastTextTapId = hitText.id
                    self.lastTextTap = now
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                let now = Date()
                let onElement = (model.currentTool == .pointer) ? false : model.hasElement(at: canvas, scale: scale)
                if !onElement, now.timeIntervalSince(self.lastEmptyTap) < 0.4 {
                    self.lastEmptyTap = .distantPast
                    model.showDeleteMenu = true
                    model.deleteMenuLocation = CGPoint(x: canvas.x * scale + offset.width + 60, y: canvas.y * scale + offset.height)
                    return
                }
                self.lastEmptyTap = onElement ? .distantPast : now
                if model.currentTool == .pointer {
                    self.marqueeStartPoint = canvas
                    model.beginMarqueeSelection(at: canvas)
                } else {
                    model.beginLasso(at: canvas)
                }
            } else if !model.selectionLasso.isEmpty {
                model.addLassoPoint(canvas)
            }
            return
        }

        if model.currentTool == .fill {
            if drawing {
                model.beginFillDraw(at: canvas)
            } else {
                model.addFillDrawPoint(canvas)
            }
            return
        }

        if model.currentTool == .shape {
            if drawing {
                model.beginShape(at: canvas, scale: scale)
            } else {
                model.updateShape(to: canvas, constrain: shiftPressed, scale: scale)
            }
            return
        }

        if model.currentTool == .text {
            if drawing {
                if !model.selectedTextIds.isEmpty, model.hitTestRotateHandle(canvas, scale: scale) {
                    model.beginRotate(at: canvas, scale: scale)
                    return
                }
                if let hitZone = model.hitTestSelectedTextZone(at: canvas, scale: scale) {
                    if hitZone.zone == .interior {
                        self.lastTextTapId = nil
                        self.lastTextTap = .distantPast
                        model.beginTextEditing(at: hitZone.label.cgPosition, existingId: hitZone.label.id)
                        return
                    }
                    self.lastTextTapId = hitZone.label.id
                    self.lastTextTap = Date()
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                if let existing = model.hitTestTextLabel(at: canvas) {
                    let now = Date()
                    if self.lastTextTapId == existing.id && now.timeIntervalSince(self.lastTextTap) < 0.4 {
                        self.lastTextTapId = nil
                        self.lastTextTap = .distantPast
                        model.beginTextEditing(at: existing.cgPosition, existingId: existing.id)
                        return
                    }
                    self.lastTextTapId = existing.id
                    self.lastTextTap = now
                    if model.selectedTextIds != [existing.id] {
                        _ = model.selectElement(at: canvas, scale: scale)
                    }
                    model.beginMove(at: canvas, scale: scale)
                    return
                }
                self.lastTextTapId = nil
                self.lastTextTap = .distantPast
                if model.hasSelectedItems {
                    model.clearSelection()
                    return
                }
                model.beginTextEditing(at: canvas)
            } else {
                if model.isRotating {
                    model.updateRotate(to: canvas, snapTo15Degrees: shiftPressed)
                } else if model.isMoving {
                    let delta = CGSize(width: canvas.x - model.lastMovePoint.x, height: canvas.y - model.lastMovePoint.y)
                    model.moveSelected(by: delta, lockAspect: shiftPressed)
                    model.lastMovePoint = canvas
                }
            }
            return
        }

        if drawing {
            model.beginStroke(at: canvas, isEraser: model.currentTool == .eraser)
        } else if model.currentStroke != nil {
            model.addPoint(canvas)
        }
        onPoint(model.currentStroke?.points.count ?? 0)
    }

    func onEnd() {
        if model.currentTool == .fill {
            model.endFillDraw(scale: scale)
            return
        }
        if model.currentTool == .text {
            if model.isRotating {
                model.commitRotate()
            } else if model.isMoving {
                model.commitMove()
            }
            return
        }
        if model.currentTool == .shape {
            model.endShape()
            return
        }
        if model.currentTool.isSelectionTool {
            if self.marqueeStartPoint != nil {
                self.marqueeStartPoint = nil
                model.endMarqueeSelection(scale: scale)
            } else if model.isQuickConnecting {
                model.endShape()
            } else if let tapPt = model.pendingDeselectPoint {
                model.pendingDeselectPoint = nil
                _ = model.selectElement(at: tapPt, scale: scale)
            } else if model.isRotating {
                model.commitRotate()
            } else if model.isMoving || model.isResizing {
                model.commitMove()
            } else {
                model.endLasso(scale: scale)
            }
            return
        }
        model.endStroke()
        onPoint(0)
    }
}

// MARK: - Inline Rich-Text WYSIWYG Editor (macOS)

private struct MacInlineTextEditor: NSViewRepresentable {
    @Binding var text: String
    @Binding var selection: NSRange
    @Binding var formatState: ActiveTextFormatState
    let pendingCommandId: Int
    let pendingCommand: TextRichFormatCommand?
    let fontSize: CGFloat
    let isBold: Bool
    let color: NSColor
    let presets: [Color]
    let onCommit: () -> Void
    let onCancel: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    private func makeParagraphStyle(fontSize: CGFloat, bold: Bool) -> NSMutableParagraphStyle {
        let targetFont = MarkdownTextEngine.monospaceFont(size: fontSize, bold: bold, italic: false)
        let tabStyle = NSMutableParagraphStyle()
        let spaceW = ("    " as NSString).size(withAttributes: [.font: targetFont]).width
        tabStyle.tabStops = []
        tabStyle.defaultTabInterval = max(spaceW, 12)
        return tabStyle
    }

    func makeNSView(context: Context) -> InlineCanvasTextView {
        let tv = InlineCanvasTextView()
        tv.delegate = context.coordinator
        tv.drawsBackground = false
        tv.isRichText = true
        tv.importsGraphics = false
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.textContainerInset = NSSize(width: 4, height: 2)
        tv.textContainer?.lineFragmentPadding = 0
        tv.textContainer?.widthTracksTextView = false
        tv.textContainer?.containerSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.isHorizontallyResizable = true
        tv.isVerticallyResizable = true

        let tabStyle = makeParagraphStyle(fontSize: fontSize, bold: isBold)
        tv.defaultParagraphStyle = tabStyle
        tv.insertionPointColor = color

        let attr = MarkdownTextEngine.attributedString(
            fromMarkdown: text,
            baseFontSize: fontSize,
            baseBold: isBold,
            baseColor: color,
            presets: presets,
            paragraphStyle: tabStyle
        )
        tv.textStorage?.setAttributedString(attr)
        tv.typingAttributes = MarkdownTextEngine.richAttributes(
            baseFontSize: fontSize,
            isBold: isBold,
            isItalic: false,
            isUnderline: false,
            isStrikethrough: false,
            isCode: false,
            script: nil,
            colorPresetIndex: nil,
            baseColor: color,
            presets: presets,
            paragraphStyle: tabStyle
        )

        context.coordinator.lastCommandId = pendingCommandId
        context.coordinator.lastFontSize = fontSize
        context.coordinator.lastColor = color
        context.coordinator.lastIsBold = isBold

        tv.onCommit = onCommit
        tv.onCancel = onCancel
        tv.onRichCommand = { [weak tv, weak coord = context.coordinator] cmd in
            guard let tv, let coord else { return }
            coord.applyCommand(cmd, on: tv)
        }

        DispatchQueue.main.async {
            tv.window?.makeFirstResponder(tv)
            tv.setSelectedRange(NSRange(location: (tv.string as NSString).length, length: 0))
            context.coordinator.syncFormatState(from: tv)
        }
        return tv
    }

    func updateNSView(_ tv: InlineCanvasTextView, context: Context) {
        context.coordinator.parent = self
        tv.onCommit = onCommit
        tv.onCancel = onCancel
        tv.onRichCommand = { [weak tv, weak coord = context.coordinator] cmd in
            guard let tv, let coord else { return }
            coord.applyCommand(cmd, on: tv)
        }

        let fontChanged = abs(context.coordinator.lastFontSize - fontSize) > 0.25
        let colorChanged = context.coordinator.lastColor != color
        let boldChanged = context.coordinator.lastIsBold != isBold
        if fontChanged || colorChanged || boldChanged {
            let tabStyle = makeParagraphStyle(fontSize: fontSize, bold: isBold)
            tv.defaultParagraphStyle = tabStyle
            tv.insertionPointColor = color
            if let storage = tv.textStorage {
                var typing = tv.typingAttributes
                MarkdownTextEngine.rescaleAttributedStorage(
                    storage,
                    typingAttributes: &typing,
                    newBaseFontSize: fontSize,
                    baseBold: isBold,
                    baseColor: color,
                    presets: presets,
                    paragraphStyle: tabStyle
                )
                tv.typingAttributes = typing
            }
            context.coordinator.lastFontSize = fontSize
            context.coordinator.lastColor = color
            context.coordinator.lastIsBold = isBold
        }

        if context.coordinator.lastCommandId != pendingCommandId, let cmd = pendingCommand {
            context.coordinator.lastCommandId = pendingCommandId
            context.coordinator.applyCommand(cmd, on: tv)
            DispatchQueue.main.async {
                tv.window?.makeFirstResponder(tv)
            }
        }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacInlineTextEditor
        var lastCommandId: Int = -1
        var lastFontSize: CGFloat = 0
        var lastColor: NSColor? = nil
        var lastIsBold: Bool = false

        init(_ parent: MacInlineTextEditor) { self.parent = parent }

        func applyCommand(_ cmd: TextRichFormatCommand, on tv: NSTextView) {
            guard let storage = tv.textStorage else { return }
            var typing = tv.typingAttributes
            MarkdownTextEngine.applyRichCommand(
                cmd,
                to: storage,
                selectedRange: tv.selectedRange(),
                typingAttributes: &typing,
                baseFontSize: parent.fontSize,
                baseBold: parent.isBold,
                baseColor: parent.color,
                presets: parent.presets,
                paragraphStyle: tv.defaultParagraphStyle
            )
            tv.typingAttributes = typing
            parent.text = MarkdownTextEngine.markdown(from: storage, baseBold: parent.isBold)
            syncFormatState(from: tv)
        }

        func syncFormatState(from tv: NSTextView) {
            guard let storage = tv.textStorage else { return }
            let next = MarkdownTextEngine.activeFormatState(
                in: storage,
                selectedRange: tv.selectedRange(),
                typingAttributes: tv.typingAttributes,
                baseBold: parent.isBold
            )
            if parent.formatState != next {
                parent.formatState = next
            }
        }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? NSTextView, let storage = tv.textStorage else { return }
            parent.text = MarkdownTextEngine.markdown(from: storage, baseBold: parent.isBold)
            parent.selection = tv.selectedRange()
            syncFormatState(from: tv)
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard let tv = notification.object as? NSTextView else { return }
            let range = tv.selectedRange()
            if parent.selection != range {
                parent.selection = range
            }
            syncFormatState(from: tv)
        }
    }

    final class InlineCanvasTextView: NSTextView {
        var onCommit: (() -> Void)?
        var onCancel: (() -> Void)?
        var onRichCommand: ((TextRichFormatCommand) -> Void)?

        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let hasCmd = flags.contains(.command)
            let hasShift = flags.contains(.shift)
            let hasCtrlOrOpt = flags.contains(.control) || flags.contains(.option)
            // Intercept Tab before macOS menu bar shortcut ("Hide Toolbar") can steal it
            if !hasCmd && !hasCtrlOrOpt && !hasShift && (event.keyCode == 48 || event.charactersIgnoringModifiers == "\t") {
                insertText("\t", replacementRange: selectedRange())
                return true
            }
            if hasCmd && !hasCtrlOrOpt, let ch = event.charactersIgnoringModifiers?.lowercased() {
                switch ch {
                case "b" where !hasShift:
                    onRichCommand?(.toggleBold)
                    return true
                case "i" where !hasShift:
                    onRichCommand?(.toggleItalic)
                    return true
                case "u" where !hasShift:
                    onRichCommand?(.toggleUnderline)
                    return true
                case "x" where hasShift:
                    onRichCommand?(.toggleStrikethrough)
                    return true
                case "e" where !hasShift, "`" where !hasShift:
                    onRichCommand?(.toggleCode)
                    return true
                case "." where hasShift, ">" where hasShift:
                    onRichCommand?(.toggleSuperscript)
                    return true
                case "," where hasShift, "<" where hasShift:
                    onRichCommand?(.toggleSubscript)
                    return true
                default:
                    break
                }
            }
            return super.performKeyEquivalent(with: event)
        }

        override func keyDown(with event: NSEvent) {
            if event.keyCode == 53 { // Escape saves and exits editing
                onCommit?()
                return
            }
            let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if event.keyCode == 48 && !flags.contains(.command) && !flags.contains(.control) && !flags.contains(.option) {
                insertText("\t", replacementRange: selectedRange())
                return
            }
            if (event.keyCode == 36 || event.keyCode == 76) && flags.contains(.command) {
                onCommit?()
                return
            }
            super.keyDown(with: event)
        }
    }
}

private struct HostingWindowObserver: NSViewRepresentable {
    let onResolve: (NSView, NSWindow?) -> Void

    func makeNSView(context: Context) -> NSView {
        let view = ObserverNSView()
        view.onResolve = { [weak view] window in
            guard let view else { return }
            DispatchQueue.main.async {
                onResolve(view, window)
            }
        }
        DispatchQueue.main.async {
            onResolve(view, view.window)
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        if let obs = nsView as? ObserverNSView {
            obs.onResolve = { [weak nsView] window in
                guard let nsView else { return }
                DispatchQueue.main.async {
                    onResolve(nsView, window)
                }
            }
        }
    }

    private final class ObserverNSView: NSView {
        var onResolve: ((NSWindow?) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            onResolve?(window)
        }
    }
}

#endif
