import CoreGraphics
import ImageIO
import PDFKit
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Shared Core Graphics rendering for exports (PNG/PDF) and board thumbnails so
/// exported output matches the live canvas (Catmull-Rom smoothing, theme presets,
/// Sharpie glow/core, and placed images on both iOS and macOS).
nonisolated enum StrokeRenderer {

    static func cgColor(from color: Color) -> CGColor {
        #if os(iOS)
        return UIColor(color).cgColor
        #else
        return NSColor(color).usingColorSpace(.sRGB)?.cgColor ?? CGColor(gray: 0, alpha: 1)
        #endif
    }

    @inline(__always)
    static func cgColor(from codable: CodableColor, alphaOverride: CGFloat? = nil) -> CGColor {
        CGColor(
            red: CGFloat(codable.r),
            green: CGFloat(codable.g),
            blue: CGFloat(codable.b),
            alpha: alphaOverride ?? CGFloat(codable.a)
        )
    }

    @inline(__always)
    private static func resolveStrokeCGColor(
        for stroke: Stroke,
        penCG: [CGColor],
        sharpieCG: [CGColor],
        highlighterCG: [CGColor],
        opaqueAlpha: Bool = false
    ) -> CGColor {
        if stroke.isHighlighter {
            if stroke.presetIndex >= 0, stroke.presetIndex < highlighterCG.count {
                let c = highlighterCG[stroke.presetIndex]
                return opaqueAlpha ? (c.copy(alpha: 1.0) ?? c) : c
            }
            return cgColor(from: stroke.color, alphaOverride: 1.0)
        }
        if stroke.presetIndex >= 0 {
            if stroke.isSharpie {
                if stroke.presetIndex < sharpieCG.count {
                    return sharpieCG[stroke.presetIndex]
                }
            } else if stroke.presetIndex < penCG.count {
                return penCG[stroke.presetIndex]
            }
        }
        return cgColor(from: stroke.color)
    }

    @inline(__always)
    private static func resolveFillCGColor(for fill: FillShape, fillCG: [CGColor]) -> CGColor {
        let base: CGColor
        if fill.presetIndex >= 0, fill.presetIndex < fillCG.count {
            base = fillCG[fill.presetIndex]
        } else {
            base = cgColor(from: fill.color)
        }
        let alpha = CGFloat(fill.opacity)
        return base.copy(alpha: base.alpha * alpha) ?? base
    }

    @inline(__always)
    private static func resolveShapeCGColor(for shape: CanvasShape, shapeCG: [CGColor]) -> CGColor {
        if shape.presetIndex >= 0, shape.presetIndex < shapeCG.count {
            return shapeCG[shape.presetIndex]
        }
        return cgColor(from: shape.color)
    }

    static func resolveDisplayColor(
        for stroke: Stroke,
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = []
    ) -> Color {
        if stroke.isHighlighter {
            if stroke.presetIndex >= 0, stroke.presetIndex < highlighterPresets.count {
                return highlighterPresets[stroke.presetIndex]
            }
            return Color(red: stroke.color.r, green: stroke.color.g, blue: stroke.color.b)
        }
        if stroke.presetIndex >= 0 {
            if stroke.isSharpie {
                if stroke.presetIndex < sharpiePresets.count {
                    return sharpiePresets[stroke.presetIndex]
                }
            } else if stroke.presetIndex < penPresets.count {
                return penPresets[stroke.presetIndex]
            }
        }
        return stroke.color.color
    }

    static func highlighterBlendMode(
        isDarkMode: Bool,
        isTransparentBackground: Bool = false,
        pdfPageAppearance: PDFPageAppearance? = nil
    ) -> CGBlendMode {
        if isTransparentBackground {
            return .normal
        }
        if let pdfApp = pdfPageAppearance {
            return pdfApp == .smartInvert ? .screen : .multiply
        }
        return isDarkMode ? .screen : .multiply
    }

    /// Renders a contiguous batch of same-opacity highlighter strokes inside a single
    /// CoreGraphics transparency layer at alpha = 1.0, then composites the layer once at
    /// `layerAlpha` with multiply/screen blend mode so overlapping strokes NEVER darken.
    static func drawHighlighterBatch(
        _ strokes: [Stroke],
        in ctx: CGContext,
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        isDarkMode: Bool,
        isTransparentBackground: Bool = false,
        pdfPageAppearance: PDFPageAppearance? = nil,
        pathLookup: ((Stroke) -> CGPath?)? = nil,
        boundsLookup: ((Stroke) -> CGRect?)? = nil,
        simplifyStrokes: Bool = false,
        preResolvedHighlighterCG: [CGColor]? = nil
    ) {
        guard !strokes.isEmpty else { return }

        var resolved: [(stroke: Stroke, path: CGPath)] = []
        resolved.reserveCapacity(strokes.count)
        var batchBounds = CGRect.null

        for rawStroke in strokes {
            let stroke: Stroke
            if simplifyStrokes && rawStroke.points.count > 4 {
                var copy = rawStroke
                copy.points = GeometryEngine.simplifyRDP(rawStroke.points, tolerance: 0.4)
                stroke = copy
            } else {
                stroke = rawStroke
            }
            guard let path = pathLookup?(stroke) ?? GeometryEngine.makeCGPath(for: stroke) else { continue }
            resolved.append((stroke, path))
            let pad = max(stroke.lineWidth, 8)
            let rawBounds = (!simplifyStrokes ? boundsLookup?(stroke) : nil) ?? GeometryEngine.strokeBounds(stroke)
            let b = rawBounds.insetBy(dx: -pad, dy: -pad)
            batchBounds = batchBounds.isNull ? b : batchBounds.union(b)
        }
        guard !resolved.isEmpty, !batchBounds.isNull, !batchBounds.isEmpty else { return }

        let layerAlpha = CGFloat(min(max(resolved[0].stroke.highlighterOpacity, 0.1), 0.9))
        let blendMode = highlighterBlendMode(
            isDarkMode: isDarkMode,
            isTransparentBackground: isTransparentBackground,
            pdfPageAppearance: pdfPageAppearance
        )
        let highlighterCG = preResolvedHighlighterCG ?? highlighterPresets.map { c in
            let cg = cgColor(from: c)
            return cg.copy(alpha: 1.0) ?? cg
        }

        ctx.saveGState()
        ctx.setAlpha(layerAlpha)
        ctx.setBlendMode(blendMode)
        ctx.beginTransparencyLayer(in: batchBounds, auxiliaryInfo: nil)

        // Draw every stroke at full opacity inside the transparency group so overlapping
        // pixels stay uniform at alpha = 1.0 before the group composites once at `layerAlpha`.
        ctx.setAlpha(1.0)
        ctx.setBlendMode(.normal)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)

        for item in resolved {
            let opaqueColor: CGColor
            if item.stroke.presetIndex >= 0, item.stroke.presetIndex < highlighterCG.count {
                opaqueColor = highlighterCG[item.stroke.presetIndex]
            } else {
                opaqueColor = cgColor(from: item.stroke.color, alphaOverride: 1.0)
            }
            if let dot = GeometryEngine.singleDotCenter(for: item.stroke.points) {
                let d = item.stroke.lineWidth
                let r = d / 2
                ctx.setFillColor(opaqueColor)
                ctx.fillEllipse(in: CGRect(x: dot.x - r, y: dot.y - r, width: d, height: d))
            } else {
                ctx.setStrokeColor(opaqueColor)
                ctx.setLineWidth(item.stroke.lineWidth)
                ctx.addPath(item.path)
                ctx.strokePath()
            }
        }

        ctx.endTransparencyLayer()
        ctx.restoreGState()
    }

    /// Returns the contiguous trailing run of committed highlighter strokes matching `opacity`
    /// at the very top of unified Z-order in O(N) without sorting the full scene.
    enum ZRenderSlice {
        case all
        case belowLiveHighlighter
        case aboveLiveHighlighter
    }

    private typealias ZBaseRank = (Int, Int, Int)

    private struct ZSortRank: Comparable {
        let effTier: Int
        let effZ: Int
        let effIdx: Int
        let subTier: Int
        let natTier: Int
        let natZ: Int
        let natIdx: Int

        static func < (lhs: ZSortRank, rhs: ZSortRank) -> Bool {
            (lhs.effTier, lhs.effZ, lhs.effIdx, lhs.subTier) != (rhs.effTier, rhs.effZ, rhs.effIdx, rhs.subTier)
                ? (lhs.effTier, lhs.effZ, lhs.effIdx, lhs.subTier) < (rhs.effTier, rhs.effZ, rhs.effIdx, rhs.subTier)
                : (lhs.natTier, lhs.natZ, lhs.natIdx) < (rhs.natTier, rhs.natZ, rhs.natIdx)
        }
    }

    @inline(__always)
    private static func zBaseRank(explicit: Int?, legacyBucket: Int, arrayIndex: Int) -> ZBaseRank {
        if let z = explicit { return (1, z, arrayIndex) }
        return (0, legacyBucket, arrayIndex)
    }

    @inline(__always)
    private static func zClampHighlighterRank(_ natural: ZBaseRank, firstInkRank: ZBaseRank?) -> ZSortRank {
        let eff: ZBaseRank
        if let ink = firstInkRank, ink < natural {
            eff = ink
        } else {
            eff = natural
        }
        return ZSortRank(
            effTier: eff.0, effZ: eff.1, effIdx: eff.2,
            subTier: 0,
            natTier: natural.0, natZ: natural.1, natIdx: natural.2
        )
    }

    @inline(__always)
    private static func zNonHighlighterRank(_ natural: ZBaseRank) -> ZSortRank {
        ZSortRank(
            effTier: natural.0, effZ: natural.1, effIdx: natural.2,
            subTier: 1,
            natTier: natural.0, natZ: natural.1, natIdx: natural.2
        )
    }

    @inline(__always)
    private static func zLiveHighlighterBoundary(firstInkRank: ZBaseRank?) -> ZSortRank? {
        guard let ink = firstInkRank else { return nil }
        return ZSortRank(
            effTier: ink.0, effZ: ink.1, effIdx: ink.2,
            subTier: 1,
            natTier: 0, natZ: 0, natIdx: 0
        )
    }

    /// Returns `true` if any visible item (e.g., pen/sharpie stroke or item sorted after `firstInkRank`)
    /// must render above a live highlighter stroke.
    static func hasItemsAboveLiveHighlighter(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        visibleRect: CGRect? = nil,
        boundsLookup: ((Stroke) -> CGRect?)? = nil,
        fillBoundsLookup: ((FillShape) -> CGRect?)? = nil,
        skipTextId: UUID? = nil,
        skipEraserStrokes: Bool = false
    ) -> Bool {
        var firstInkRank: ZBaseRank?
        for (i, s) in strokes.enumerated() {
            if s.isEraser || s.isHighlighter { continue }
            if let vis = visibleRect {
                let b = boundsLookup?(s) ?? GeometryEngine.strokeBounds(s)
                if !b.intersects(vis) { continue }
            }
            let r = zBaseRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)
            if firstInkRank == nil || r < firstInkRank! { firstInkRank = r }
        }
        return firstInkRank != nil
    }

    static func trailingTopHighlighterRun(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        visibleRect: CGRect? = nil,
        boundsLookup: ((Stroke) -> CGRect?)? = nil,
        fillBoundsLookup: ((FillShape) -> CGRect?)? = nil,
        skipTextId: UUID? = nil,
        skipEraserStrokes: Bool = false,
        matchingOpacity: Double
    ) -> [Stroke] {
        let targetOpacityKey = Int((matchingOpacity * 100).rounded())

        var firstInkRank: ZBaseRank?
        for (i, s) in strokes.enumerated() {
            if s.isEraser || s.isHighlighter { continue }
            if let vis = visibleRect {
                let b = boundsLookup?(s) ?? GeometryEngine.strokeBounds(s)
                if !b.intersects(vis) { continue }
            }
            let r = zBaseRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)
            if firstInkRank == nil || r < firstInkRank! { firstInkRank = r }
        }
        let boundary = zLiveHighlighterBoundary(firstInkRank: firstInkRank)

        var maxBlockingRank: ZSortRank?
        @inline(__always)
        func recordBlocker(_ r: ZSortRank) {
            if let b = boundary, r >= b { return }
            if maxBlockingRank == nil || r > maxBlockingRank! {
                maxBlockingRank = r
            }
        }

        for (i, img) in placedImages.enumerated() {
            if let vis = visibleRect {
                let captionPad: CGFloat = (img.caption?.isEmpty == false) ? 28 : 0
                if !img.rotatedBoundingBox().insetBy(dx: -captionPad, dy: -captionPad).intersects(vis) { continue }
            }
            recordBlocker(zNonHighlighterRank(zBaseRank(explicit: img.zOrder, legacyBucket: 0, arrayIndex: i)))
        }
        for (i, f) in fills.enumerated() {
            if let vis = visibleRect {
                let b = fillBoundsLookup?(f) ?? f.boundingBox()
                if b.isNull || !b.intersects(vis) { continue }
            }
            recordBlocker(zNonHighlighterRank(zBaseRank(explicit: f.zOrder, legacyBucket: 1, arrayIndex: i)))
        }
        for (i, sh) in shapes.enumerated() {
            if let vis = visibleRect, !sh.rotatedBoundingBox().intersects(vis) { continue }
            recordBlocker(zNonHighlighterRank(zBaseRank(explicit: sh.zOrder, legacyBucket: 2, arrayIndex: i)))
        }
        for (i, lbl) in textLabels.enumerated() {
            if lbl.id == skipTextId || lbl.text.isEmpty { continue }
            if let vis = visibleRect, !lbl.rotatedBoundingBox().intersects(vis) { continue }
            recordBlocker(zNonHighlighterRank(zBaseRank(explicit: lbl.zOrder, legacyBucket: 4, arrayIndex: i)))
        }

        var candidateHighlighters: [(stroke: Stroke, rank: ZSortRank)] = []
        for (i, s) in strokes.enumerated() {
            if skipEraserStrokes && s.isEraser { continue }
            if let vis = visibleRect {
                let b = boundsLookup?(s) ?? GeometryEngine.strokeBounds(s)
                if !b.intersects(vis) { continue }
            }
            let natural = zBaseRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)
            if s.isHighlighter && !s.isEraser {
                let r = zClampHighlighterRank(natural, firstInkRank: firstInkRank)
                if Int((s.highlighterOpacity * 100).rounded()) == targetOpacityKey {
                    candidateHighlighters.append((s, r))
                } else {
                    recordBlocker(r)
                }
            } else {
                recordBlocker(zNonHighlighterRank(natural))
            }
        }

        guard !candidateHighlighters.isEmpty else { return [] }
        var trailing = candidateHighlighters.filter { candidate in
            guard let blocker = maxBlockingRank else { return true }
            return candidate.rank > blocker
        }
        if trailing.count > 1 {
            trailing.sort { $0.rank < $1.rank }
        }
        return trailing.map(\.stroke)
    }

    private enum ZRenderItem {
        case image(PlacedImage)
        case fill(FillShape)
        case shape(CanvasShape)
        case stroke(Stroke)
        case text(TextLabel)
    }

    /// Unified Z-order renderer used by live canvases (iOS & macOS), PDF annotations,
    /// exports (PNG/JPEG/PDF), and thumbnails. Elements with an explicit `zOrder` sort
    /// above legacy `nil` items (which retain the classic images < fills < shapes < strokes < text order).
    /// Contiguous highlighter strokes of matching opacity automatically batch into a single
    /// no-overlap transparency layer.
    static func drawCanvasItemsInZOrder(
        in ctx: CGContext,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isTransparentBackground: Bool = false,
        canvasBackgroundColor: CGColor? = nil,
        pdfPageAppearance: PDFPageAppearance? = nil,
        visibleRect: CGRect? = nil,
        imageLookup: ((PlacedImage) -> PlatformImage?)? = nil,
        fillPathLookup: ((FillShape) -> CGPath?)? = nil,
        fillBoundsLookup: ((FillShape) -> CGRect?)? = nil,
        pathLookup: ((Stroke) -> CGPath?)? = nil,
        boundsLookup: ((Stroke) -> CGRect?)? = nil,
        skipTextId: UUID? = nil,
        skipStrokeIds: Set<UUID>? = nil,
        skipImageIds: Set<UUID>? = nil,
        skipFillIds: Set<UUID>? = nil,
        skipShapeIds: Set<UUID>? = nil,
        skipTextIds: Set<UUID>? = nil,
        skipEraserStrokes: Bool = false,
        eraserWidthOverride: CGFloat? = nil,
        simplifyStrokes: Bool = false,
        extraLiveHighlighterStroke: Stroke? = nil,
        renderSlice: ZRenderSlice = .all
    ) {
        let resolvedFillPresets = fillPresets.isEmpty ? penPresets : fillPresets
        let resolvedShapePresets = shapePresets.isEmpty ? penPresets : shapePresets
        let resolvedTextPresets = textPresets.isEmpty ? penPresets : textPresets
        let resolvedBg = canvasBackgroundColor ?? canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: false)

        // Pre-resolve preset Color -> CGColor once per draw pass (eliminates per-stroke NSColor bridging).
        let penCG = penPresets.map { cgColor(from: $0) }
        let sharpieCG = sharpiePresets.map { cgColor(from: $0) }
        let highlighterCG = highlighterPresets.map { c -> CGColor in
            let cg = cgColor(from: c)
            return cg.copy(alpha: 1.0) ?? cg
        }
        let fillCG = fillPresets.isEmpty ? penCG : resolvedFillPresets.map { cgColor(from: $0) }
        let shapeCG = shapePresets.isEmpty ? penCG : resolvedShapePresets.map { cgColor(from: $0) }

        // Compute the minimum natural rank among visible non-eraser, non-highlighter strokes
        // (pen & sharpie). Every highlighter clamps to sit strictly behind this boundary.
        var firstInkRank: ZBaseRank?
        for (i, s) in strokes.enumerated() {
            if s.isEraser || s.isHighlighter { continue }
            if let skip = skipStrokeIds, skip.contains(s.id) { continue }
            if let vis = visibleRect {
                let b = boundsLookup?(s) ?? GeometryEngine.strokeBounds(s)
                if !b.intersects(vis) { continue }
            }
            let r = zBaseRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)
            if firstInkRank == nil || r < firstInkRank! { firstInkRank = r }
        }
        let sliceBoundary = zLiveHighlighterBoundary(firstInkRank: firstInkRank)

        var entries: [(item: ZRenderItem, rank: ZSortRank)] = []
        entries.reserveCapacity(
            placedImages.count + fills.count + shapes.count + strokes.count + textLabels.count + (extraLiveHighlighterStroke == nil ? 0 : 1)
        )

        @inline(__always)
        func appendIfInSlice(_ item: ZRenderItem, rank: ZSortRank) {
            switch renderSlice {
            case .all:
                entries.append((item, rank))
            case .belowLiveHighlighter:
                if let b = sliceBoundary, rank >= b { return }
                entries.append((item, rank))
            case .aboveLiveHighlighter:
                guard let b = sliceBoundary, rank >= b else { return }
                entries.append((item, rank))
            }
        }

        for (i, img) in placedImages.enumerated() {
            if let skip = skipImageIds, skip.contains(img.id) { continue }
            if let vis = visibleRect {
                let captionPad: CGFloat = (img.caption?.isEmpty == false) ? 28 : 0
                if !img.rotatedBoundingBox().insetBy(dx: -captionPad, dy: -captionPad).intersects(vis) { continue }
            }
            appendIfInSlice(.image(img), rank: zNonHighlighterRank(zBaseRank(explicit: img.zOrder, legacyBucket: 0, arrayIndex: i)))
        }
        for (i, f) in fills.enumerated() {
            if let skip = skipFillIds, skip.contains(f.id) { continue }
            if let vis = visibleRect {
                let b = fillBoundsLookup?(f) ?? f.boundingBox()
                if b.isNull || !b.intersects(vis) { continue }
            }
            appendIfInSlice(.fill(f), rank: zNonHighlighterRank(zBaseRank(explicit: f.zOrder, legacyBucket: 1, arrayIndex: i)))
        }
        for (i, sh) in shapes.enumerated() {
            if let skip = skipShapeIds, skip.contains(sh.id) { continue }
            if let vis = visibleRect, !sh.rotatedBoundingBox().intersects(vis) { continue }
            appendIfInSlice(.shape(sh), rank: zNonHighlighterRank(zBaseRank(explicit: sh.zOrder, legacyBucket: 2, arrayIndex: i)))
        }
        for (i, s) in strokes.enumerated() {
            if skipEraserStrokes && s.isEraser { continue }
            if let skip = skipStrokeIds, skip.contains(s.id) { continue }
            if let vis = visibleRect {
                let b = boundsLookup?(s) ?? GeometryEngine.strokeBounds(s)
                if !b.intersects(vis) { continue }
            }
            let natural = zBaseRank(explicit: s.zOrder, legacyBucket: 3, arrayIndex: i)
            let sortRank = (s.isHighlighter && !s.isEraser)
                ? zClampHighlighterRank(natural, firstInkRank: firstInkRank)
                : zNonHighlighterRank(natural)
            appendIfInSlice(.stroke(s), rank: sortRank)
        }
        if let liveH = extraLiveHighlighterStroke, liveH.isHighlighter, !liveH.isEraser {
            if visibleRect == nil || GeometryEngine.strokeBounds(liveH).intersects(visibleRect!) {
                let natural: ZBaseRank = (1, liveH.zOrder ?? Int.max, strokes.count)
                appendIfInSlice(.stroke(liveH), rank: zClampHighlighterRank(natural, firstInkRank: firstInkRank))
            }
        }
        for (i, lbl) in textLabels.enumerated() {
            if lbl.id == skipTextId || lbl.text.isEmpty { continue }
            if let skip = skipTextIds, skip.contains(lbl.id) { continue }
            if let vis = visibleRect, !lbl.rotatedBoundingBox().intersects(vis) { continue }
            appendIfInSlice(.text(lbl), rank: zNonHighlighterRank(zBaseRank(explicit: lbl.zOrder, legacyBucket: 4, arrayIndex: i)))
        }

        entries.sort { $0.rank < $1.rank }

        var idx = 0
        while idx < entries.count {
            switch entries[idx].item {
            case .image(let img):
                drawPlacedImage(img, in: ctx, cachedImage: imageLookup?(img), isDarkMode: isDarkMode)
                idx += 1
            case .fill(let f):
                drawFill(
                    f,
                    in: ctx,
                    fillPresets: resolvedFillPresets,
                    cachedPath: fillPathLookup?(f),
                    preResolvedColor: resolveFillCGColor(for: f, fillCG: fillCG)
                )
                idx += 1
            case .shape(let sh):
                drawShape(
                    sh,
                    in: ctx,
                    shapePresets: resolvedShapePresets,
                    canvasBackgroundColor: resolvedBg,
                    preResolvedColor: resolveShapeCGColor(for: sh, shapeCG: shapeCG)
                )
                idx += 1
            case .text(let lbl):
                drawTextLabel(lbl, in: ctx, textPresets: resolvedTextPresets, isDarkMode: isDarkMode)
                idx += 1
            case .stroke(let s):
                if s.isHighlighter && !s.isEraser {
                    let opacityKey = Int((s.highlighterOpacity * 100).rounded())
                    var batch: [Stroke] = [s]
                    var next = idx + 1
                    while next < entries.count {
                        if case .stroke(let ns) = entries[next].item,
                           ns.isHighlighter && !ns.isEraser,
                           Int((ns.highlighterOpacity * 100).rounded()) == opacityKey {
                            batch.append(ns)
                            next += 1
                        } else {
                            break
                        }
                    }
                    drawHighlighterBatch(
                        batch,
                        in: ctx,
                        penPresets: penPresets,
                        sharpiePresets: sharpiePresets,
                        highlighterPresets: highlighterPresets,
                        isDarkMode: isDarkMode,
                        isTransparentBackground: isTransparentBackground,
                        pdfPageAppearance: pdfPageAppearance,
                        pathLookup: pathLookup,
                        boundsLookup: boundsLookup,
                        simplifyStrokes: simplifyStrokes,
                        preResolvedHighlighterCG: highlighterCG
                    )
                    idx = next
                } else {
                    let drawnStroke: Stroke
                    if simplifyStrokes && !s.isEraser && s.points.count > 4 {
                        var copy = s
                        copy.points = GeometryEngine.simplifyRDP(s.points, tolerance: 0.4)
                        drawnStroke = copy
                    } else {
                        drawnStroke = s
                    }
                    drawStroke(
                        drawnStroke,
                        in: ctx,
                        penPresets: penPresets,
                        sharpiePresets: sharpiePresets,
                        highlighterPresets: highlighterPresets,
                        isDarkMode: isDarkMode,
                        isTransparentBackground: isTransparentBackground,
                        eraserWidthOverride: eraserWidthOverride,
                        cachedPath: simplifyStrokes ? nil : pathLookup?(s),
                        pdfPageAppearance: pdfPageAppearance,
                        preResolvedColor: s.isEraser ? nil : resolveStrokeCGColor(
                            for: drawnStroke,
                            penCG: penCG,
                            sharpieCG: sharpieCG,
                            highlighterCG: highlighterCG
                        )
                    )
                    idx += 1
                }
            }
        }
    }

    static func resolveFillColor(for fill: FillShape, fillPresets: [Color]) -> Color {
        let base: Color
        if fill.presetIndex >= 0, fill.presetIndex < fillPresets.count {
            base = fillPresets[fill.presetIndex]
        } else {
            base = fill.color.color
        }
        return base.opacity(fill.opacity)
    }

    static func resolveShapeColor(for shape: CanvasShape, shapePresets: [Color]) -> Color {
        if shape.presetIndex >= 0, shape.presetIndex < shapePresets.count {
            return shapePresets[shape.presetIndex]
        }
        return shape.color.color
    }

    static func resolveTextColor(for label: TextLabel, textPresets: [Color]) -> Color {
        if label.presetIndex >= 0, label.presetIndex < textPresets.count {
            return textPresets[label.presetIndex]
        }
        return label.color.color
    }

    static func canvasBackgroundCGColor(isDarkMode: Bool, isWarmPaper: Bool = false) -> CGColor {
        if isDarkMode {
            return CGColor(gray: 0, alpha: 1)
        } else if isWarmPaper {
            return CGColor(red: 250.0 / 255.0, green: 245.0 / 255.0, blue: 235.0 / 255.0, alpha: 1)
        } else {
            return CGColor(gray: 1, alpha: 1)
        }
    }

    static func drawShape(
        _ shape: CanvasShape,
        in ctx: CGContext,
        shapePresets: [Color],
        canvasBackgroundColor: CGColor? = nil,
        preResolvedColor: CGColor? = nil
    ) {
        let strokeCG = preResolvedColor ?? cgColor(from: resolveShapeColor(for: shape, shapePresets: shapePresets))

        if shape.kind.isLineLike {
            let shaft = shape.makeShaftCGPath()
            guard !shaft.isEmpty else { return }
            ctx.saveGState()
            ctx.setBlendMode(.normal)
            ctx.setStrokeColor(strokeCG)
            ctx.setFillColor(strokeCG)
            ctx.setLineWidth(shape.lineWidth)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)

            let dash = shape.strokeDash.dashLengths(lineWidth: shape.lineWidth)
            if !dash.isEmpty {
                ctx.setLineDash(phase: 0, lengths: dash)
            }
            ctx.addPath(shaft)
            ctx.strokePath()

            if !dash.isEmpty {
                ctx.setLineDash(phase: 0, lengths: [])
            }
            let heads = shape.makeArrowheadPaths()
            if !heads.filled.isEmpty {
                ctx.addPath(heads.filled)
                ctx.fillPath()
                ctx.setLineWidth(max(1, shape.lineWidth * 0.5))
                ctx.addPath(heads.filled)
                ctx.strokePath()
                ctx.setLineWidth(shape.lineWidth)
            }
            if !heads.stroked.isEmpty {
                ctx.addPath(heads.stroked)
                ctx.strokePath()
            }
            ctx.restoreGState()
        } else {
            let path = shape.makeShaftCGPath()
            guard !path.isEmpty else { return }
            ctx.saveGState()
            ctx.setBlendMode(.normal)
            if shape.isFilled {
                ctx.setFillColor(strokeCG.copy(alpha: strokeCG.alpha * 0.20) ?? strokeCG)
                ctx.addPath(path)
                ctx.fillPath()
            }
            ctx.setStrokeColor(strokeCG)
            ctx.setLineWidth(shape.lineWidth)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            ctx.addPath(path)
            ctx.strokePath()
            ctx.restoreGState()
        }

        if let rawLabel = shape.label?.trimmingCharacters(in: .whitespacesAndNewlines), !rawLabel.isEmpty {
            let color = resolveShapeColor(for: shape, shapePresets: shapePresets)
            drawShapeLabel(rawLabel, for: shape, color: color, in: ctx, canvasBackgroundColor: canvasBackgroundColor)
        }
    }

    private static func drawShapeLabel(
        _ text: String,
        for shape: CanvasShape,
        color: Color,
        in ctx: CGContext,
        canvasBackgroundColor: CGColor?
    ) {
        let anchor = shape.labelAnchorPoint()
        let fontSize: CGFloat = 14
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping

        #if os(iOS)
        let baseFont = UIFont.systemFont(ofSize: fontSize, weight: .medium)
        let font: UIFont = {
            if let desc = baseFont.fontDescriptor.withDesign(.rounded) {
                return UIFont(descriptor: desc, size: fontSize)
            }
            return baseFont
        }()
        let fgColor = UIColor(color)
        #else
        let baseFont = NSFont.systemFont(ofSize: fontSize, weight: .medium)
        let font: NSFont = {
            if let desc = baseFont.fontDescriptor.withDesign(.rounded) {
                return NSFont(descriptor: desc, size: fontSize) ?? baseFont
            }
            return baseFont
        }()
        let fgColor = NSColor(color)
        #endif

        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fgColor,
            .paragraphStyle: paragraph,
        ]
        let attrStr = NSAttributedString(string: text, attributes: attrs)

        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.translateBy(x: anchor.x, y: anchor.y)
        if !shape.kind.isLineLike && shape.rotation != 0 {
            ctx.rotate(by: shape.cgRotation)
        }

        if shape.kind.isLineLike {
            let maxW: CGFloat = 220
            let bounds = attrStr.boundingRect(
                with: CGSize(width: maxW, height: 1000),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            let textW = ceil(bounds.width)
            let textH = ceil(bounds.height)
            let padX: CGFloat = 6
            let padY: CGFloat = 3
            let pillRect = CGRect(
                x: -textW / 2 - padX,
                y: -textH / 2 - padY,
                width: textW + padX * 2,
                height: textH + padY * 2
            )
            let pillPath = CGPath(roundedRect: pillRect, cornerWidth: 5, cornerHeight: 5, transform: nil)
            ctx.setFillColor(canvasBackgroundColor ?? CGColor(gray: 1, alpha: 1))
            ctx.addPath(pillPath)
            ctx.fillPath()

            let drawRect = CGRect(x: -textW / 2 - 1, y: -textH / 2, width: textW + 2, height: textH + 2)
            #if os(iOS)
            UIGraphicsPushContext(ctx)
            attrStr.draw(in: drawRect)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            attrStr.draw(in: drawRect)
            NSGraphicsContext.restoreGraphicsState()
            #endif
        } else {
            let r = shape.rect
            let widthFactor: CGFloat = shape.kind == .rectangle ? 0.86 : 0.68
            let maxW = max(36, r.width * widthFactor)
            let bounds = attrStr.boundingRect(
                with: CGSize(width: maxW, height: 1000),
                options: [.usesLineFragmentOrigin, .usesFontLeading],
                context: nil
            )
            let textH = ceil(bounds.height)
            let yOffset: CGFloat = shape.kind == .triangle ? r.height * 0.12 : 0
            let drawRect = CGRect(x: -maxW / 2, y: -textH / 2 + yOffset, width: maxW, height: textH + 2)
            #if os(iOS)
            UIGraphicsPushContext(ctx)
            attrStr.draw(in: drawRect)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            attrStr.draw(in: drawRect)
            NSGraphicsContext.restoreGraphicsState()
            #endif
        }

        ctx.restoreGState()
    }

    static func drawTextLabel(_ label: TextLabel, in ctx: CGContext, textPresets: [Color], isDarkMode: Bool = false) {
        guard !label.text.isEmpty else { return }
        let color = resolveTextColor(for: label, textPresets: textPresets)
        MarkdownTextEngine.drawTextLabel(label, in: ctx, color: color, textPresets: textPresets, isDarkMode: isDarkMode)
    }

    static func drawFill(
        _ fill: FillShape,
        in ctx: CGContext,
        fillPresets: [Color],
        cachedPath: CGPath? = nil,
        preResolvedColor: CGColor? = nil
    ) {
        let path = cachedPath ?? fill.makeCGPath()
        guard !path.isEmpty else { return }
        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.setFillColor(preResolvedColor ?? cgColor(from: resolveFillColor(for: fill, fillPresets: fillPresets)))
        ctx.addPath(path)
        ctx.fillPath(using: .evenOdd)
        ctx.restoreGState()
    }

    private nonisolated final class FeatheredCGImageBox: @unchecked Sendable {
        let image: CGImage
        init(_ image: CGImage) { self.image = image }
    }

    private nonisolated final class FeatheredImageCacheStore: @unchecked Sendable {
        private let cache: NSCache<NSString, FeatheredCGImageBox> = {
            let c = NSCache<NSString, FeatheredCGImageBox>()
            c.totalCostLimit = 64 * 1024 * 1024 // 64 MB cap
            c.countLimit = 64
            return c
        }()

        func object(forKey key: String) -> CGImage? {
            cache.object(forKey: key as NSString)?.image
        }

        func setObject(_ image: CGImage, forKey key: String, cost: Int) {
            cache.setObject(FeatheredCGImageBox(image), forKey: key as NSString, cost: cost)
        }

        func removeAll() {
            cache.removeAllObjects()
        }
    }

    private nonisolated static let featheredImageCache = FeatheredImageCacheStore()
    private nonisolated static let decodedCGImageCache: FeatheredImageCacheStore = {
        FeatheredImageCacheStore()
    }()

    nonisolated static func clearFeatheredImageCache() {
        featheredImageCache.removeAll()
        decodedCGImageCache.removeAll()
    }

    /// Produces a soft 4-sided alpha-feathered `CGImage` so the image blends smoothly into any canvas background.
    nonisolated static func featheredCGImage(from source: CGImage, cacheKey: String) -> CGImage {
        if let cached = featheredImageCache.object(forKey: cacheKey) {
            return cached
        }
        let maxDim = 1200
        let scaleDown = min(1.0, CGFloat(maxDim) / CGFloat(max(source.width, source.height, 1)))
        let w = max(2, Int((CGFloat(source.width) * scaleDown).rounded()))
        let h = max(2, Int((CGFloat(source.height) * scaleDown).rounded()))
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return source }

        let fullRect = CGRect(x: 0, y: 0, width: w, height: h)
        ctx.draw(source, in: fullRect)

        // Apply 4 smooth edge fade gradients with .destinationOut so all 4 edges feather to transparent
        let feather = min(max(CGFloat(min(w, h)) * 0.12, 8), 48)
        let colors = [
            CGColor(gray: 0, alpha: 1),
            CGColor(gray: 0, alpha: 0.45),
            CGColor(gray: 0, alpha: 0),
        ] as CFArray
        let locations: [CGFloat] = [0.0, 0.45, 1.0]
        if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: locations) {
            ctx.setBlendMode(.destinationOut)
            // Bottom edge (y=0 in CG coords)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: 0, width: CGFloat(w), height: feather))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 0, y: feather), options: [])
            ctx.restoreGState()
            // Top edge (y=h in CG coords)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: CGFloat(h) - feather, width: CGFloat(w), height: feather))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: CGFloat(h)), end: CGPoint(x: 0, y: CGFloat(h) - feather), options: [])
            ctx.restoreGState()
            // Left edge
            ctx.saveGState()
            ctx.clip(to: CGRect(x: 0, y: 0, width: feather, height: CGFloat(h)))
            ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: feather, y: 0), options: [])
            ctx.restoreGState()
            // Right edge
            ctx.saveGState()
            ctx.clip(to: CGRect(x: CGFloat(w) - feather, y: 0, width: feather, height: CGFloat(h)))
            ctx.drawLinearGradient(grad, start: CGPoint(x: CGFloat(w), y: 0), end: CGPoint(x: CGFloat(w) - feather, y: 0), options: [])
            ctx.restoreGState()
        }

        guard let out = ctx.makeImage() else { return source }
        let byteCost = max(1, out.bytesPerRow * out.height)
        featheredImageCache.setObject(out, forKey: cacheKey, cost: byteCost)
        return out
    }

    static func drawPlacedImage(
        _ img: PlacedImage,
        in ctx: CGContext,
        cachedImage: PlatformImage? = nil,
        isDarkMode: Bool = false
    ) {
        let rect = CGRect(origin: img.cgPosition, size: img.cgSize)
        guard rect.width > 0, rect.height > 0 else { return }

        let cgImage: CGImage?
        #if os(iOS)
        let uiImage = cachedImage ?? ImageDecodeHelper.decodeForCanvas(img)
        cgImage = uiImage?.cgImage
        #else
        let decodedKey = "\(img.id.uuidString)-\(img.imageData.count)"
        if let hit = decodedCGImageCache.object(forKey: decodedKey) {
            cgImage = hit
        } else {
            let nsImage = cachedImage ?? ImageDecodeHelper.decodeForCanvas(img)
            var proposed = NSRect(origin: .zero, size: rect.size)
            if let decoded = nsImage?.cgImage(forProposedRect: &proposed, context: nil, hints: nil) {
                let cost = max(1, decoded.bytesPerRow * decoded.height)
                decodedCGImageCache.setObject(decoded, forKey: decodedKey, cost: cost)
                cgImage = decoded
            } else {
                cgImage = nil
            }
        }
        #endif

        guard let rawCGImage = cgImage else { return }
        let drawImage: CGImage = img.blurEdges
            ? featheredCGImage(from: rawCGImage, cacheKey: "\(img.id.uuidString)-\(rawCGImage.width)x\(rawCGImage.height)")
            : rawCGImage

        ctx.saveGState()
        ctx.setBlendMode(.normal)
        ctx.translateBy(x: rect.midX, y: rect.midY)
        if img.rotation != 0 {
            ctx.rotate(by: img.cgRotation)
        }

        // Draw image (CGImage is y-up, canvas is y-down)
        ctx.saveGState()
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(drawImage, in: CGRect(x: -rect.width / 2, y: -rect.height / 2, width: rect.width, height: rect.height))
        ctx.restoreGState()

        // Optional 1pt theme-adaptive border (black in light mode, white in dark mode)
        if img.hasBorder {
            ctx.saveGState()
            let borderColor = isDarkMode ? CGColor(gray: 1, alpha: 1) : CGColor(gray: 0, alpha: 1)
            ctx.setStrokeColor(borderColor)
            ctx.setLineWidth(1.0)
            ctx.stroke(CGRect(x: -rect.width / 2, y: -rect.height / 2, width: rect.width, height: rect.height))
            ctx.restoreGState()
        }

        // Optional tiny monospace caption centered below the image
        if let rawCaption = img.caption?.trimmingCharacters(in: .whitespacesAndNewlines), !rawCaption.isEmpty {
            let captionFontSize: CGFloat = 10.5
            let font = MarkdownTextEngine.monospaceFont(size: captionFontSize, bold: false, italic: false)
            #if os(iOS)
            let captionColor = isDarkMode ? UIColor.white.withAlphaComponent(0.78) : UIColor.black.withAlphaComponent(0.75)
            UIGraphicsPushContext(ctx)
            #else
            let captionColor = isDarkMode ? NSColor.white.withAlphaComponent(0.78) : NSColor.black.withAlphaComponent(0.75)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            #endif
            let attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: captionColor,
            ]
            let lines = rawCaption.split(separator: "\n", omittingEmptySubsequences: false)
            let lineH = captionFontSize * 1.32
            var y = rect.height / 2 + 5
            for lineSub in lines {
                let nsLine = String(lineSub) as NSString
                let sz = nsLine.size(withAttributes: attrs)
                nsLine.draw(at: CGPoint(x: -sz.width / 2, y: y), withAttributes: attrs)
                y += lineH
            }
            #if os(iOS)
            UIGraphicsPopContext()
            #else
            NSGraphicsContext.restoreGraphicsState()
            #endif
        }

        ctx.restoreGState()
    }

    static func drawStroke(
        _ stroke: Stroke,
        in ctx: CGContext,
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        isDarkMode: Bool,
        isTransparentBackground: Bool = false,
        eraserWidthOverride: CGFloat? = nil,
        cachedPath: CGPath? = nil,
        pdfPageAppearance: PDFPageAppearance? = nil,
        preResolvedColor: CGColor? = nil
    ) {
        if stroke.isHighlighter && !stroke.isEraser {
            drawHighlighterBatch(
                [stroke],
                in: ctx,
                penPresets: penPresets,
                sharpiePresets: sharpiePresets,
                highlighterPresets: highlighterPresets,
                isDarkMode: isDarkMode,
                isTransparentBackground: isTransparentBackground,
                pdfPageAppearance: pdfPageAppearance,
                pathLookup: cachedPath.map { path in { _ in path } }
            )
            return
        }
        guard let path = cachedPath ?? GeometryEngine.makeCGPath(for: stroke) else { return }
        let singleDot = GeometryEngine.singleDotCenter(for: stroke.points)

        ctx.saveGState()
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)

        @inline(__always)
        func strokeOrFillDot(color: CGColor?, width: CGFloat) {
            if let dot = singleDot {
                if let color { ctx.setFillColor(color) }
                let r = width / 2
                ctx.fillEllipse(in: CGRect(x: dot.x - r, y: dot.y - r, width: width, height: width))
            } else {
                if let color { ctx.setStrokeColor(color) }
                ctx.setLineWidth(width)
                ctx.addPath(path)
                ctx.strokePath()
            }
        }

        if stroke.isEraser {
            ctx.setBlendMode(.clear)
            strokeOrFillDot(color: CGColor(gray: 0, alpha: 1), width: eraserWidthOverride ?? stroke.lineWidth)
        } else if stroke.isSharpie {
            ctx.setBlendMode(.normal)
            let glowCG = preResolvedColor ?? cgColor(from: resolveDisplayColor(for: stroke, penPresets: penPresets, sharpiePresets: sharpiePresets, highlighterPresets: highlighterPresets))
            let opaqueGlow = glowCG.copy(alpha: 1.0) ?? glowCG
            strokeOrFillDot(color: opaqueGlow, width: stroke.lineWidth + 3)

            let usesDarkCore = pdfPageAppearance.map { $0 == .smartInvert } ?? isDarkMode
            let baseColor = usesDarkCore ? CGColor(gray: 0, alpha: 1) : CGColor(gray: 1, alpha: 1)
            strokeOrFillDot(color: baseColor, width: stroke.lineWidth)
        } else {
            ctx.setBlendMode(.normal)
            let strokeCG = preResolvedColor ?? cgColor(from: resolveDisplayColor(for: stroke, penPresets: penPresets, sharpiePresets: sharpiePresets, highlighterPresets: highlighterPresets))
            strokeOrFillDot(color: strokeCG, width: stroke.lineWidth)
        }

        ctx.restoreGState()
    }

    // MARK: - PNG Export

    static func pngData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize,
        offset: CGPoint = .zero,
        scale: CGFloat = 3
    ) -> Data? {
        guard scale > 0, size.width > 0, size.height > 0 else { return nil }
        let w = Int((size.width * scale).rounded())
        let h = Int((size.height * scale).rounded())
        guard w > 0, h > 0, w <= 8192, h <= 8192 else { return nil }

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        ctx.clear(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

        // Transparent background; flip Y to match canvas (y-down) coordinate space.
        ctx.translateBy(x: -offset.x * scale, y: CGFloat(h) + offset.y * scale)
        ctx.scaleBy(x: scale, y: -scale)

        let pngBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: false)
        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: isDarkMode,
            isTransparentBackground: true,
            canvasBackgroundColor: pngBg
        )

        guard let image = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    // MARK: - JPEG Export

    static func jpegData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize,
        offset: CGPoint = .zero,
        scale: CGFloat = 3,
        quality: CGFloat = 0.92
    ) -> Data? {
        guard scale > 0, size.width > 0, size.height > 0 else { return nil }
        let w = Int((size.width * scale).rounded())
        let h = Int((size.height * scale).rounded())
        guard w > 0, h > 0, w <= 8192, h <= 8192 else { return nil }

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Fill solid opaque background matching Export Theme settings (theme color or pure white).
        let bgColor = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        ctx.setFillColor(bgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

        // Composite canvas artwork in a transparency layer so any eraser strokes (.clear) never punch through the background.
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        ctx.translateBy(x: -offset.x * scale, y: CGFloat(h) + offset.y * scale)
        ctx.scaleBy(x: scale, y: -scale)

        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: isDarkMode,
            isTransparentBackground: false,
            canvasBackgroundColor: bgColor
        )
        ctx.endTransparencyLayer()

        guard let image = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let options = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.1), 1.0)] as CFDictionary
        CGImageDestinationAddImage(dest, image, options)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    // MARK: - PDF Export

    static func pdfData(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize,
        offset: CGPoint = .zero
    ) -> Data? {
        guard size.width > 0, size.height > 0 else { return nil }
        var mediaBox = CGRect(origin: .zero, size: size)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }

        pdf.beginPDFPage(nil)
        let pdfBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        pdf.setFillColor(pdfBg)
        pdf.fill(CGRect(origin: .zero, size: size))
        pdf.translateBy(x: -offset.x, y: size.height + offset.y)
        pdf.scaleBy(x: 1, y: -1)

        drawCanvasItemsInZOrder(
            in: pdf,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: isDarkMode,
            canvasBackgroundColor: pdfBg
        )
        pdf.endPDFPage()
        pdf.closePDF()
        return cfData as Data
    }

    /// Exports each `CanvasScene` as its own PDF page (1200×900 4:3 slide deck).
    static func renderScenesPDFData(
        scenes: [CanvasScene],
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false
    ) -> Data? {
        guard !scenes.isEmpty else { return nil }
        let pageSize = CGSize(width: 1200, height: 900)
        var mediaBox = CGRect(origin: .zero, size: pageSize)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
            return nil
        }

        let sceneBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: isWarmPaper)
        for scene in scenes {
            pdf.beginPDFPage(nil)
            pdf.saveGState()
            pdf.setFillColor(sceneBg)
            pdf.fill(CGRect(origin: .zero, size: pageSize))

            pdf.translateBy(x: 0, y: pageSize.height)
            pdf.scaleBy(x: 1, y: -1)
            let s = min(max(scene.cgScale, 0.3), 5.0)
            pdf.translateBy(
                x: pageSize.width / 2 - scene.center.x * s,
                y: pageSize.height / 2 - scene.center.y * s
            )
            pdf.scaleBy(x: s, y: s)

            let sceneVisibleRect = CGRect(
                x: scene.center.x - pageSize.width / (2 * s),
                y: scene.center.y - pageSize.height / (2 * s),
                width: pageSize.width / s,
                height: pageSize.height / s
            ).insetBy(dx: -40 / s, dy: -40 / s)

            drawCanvasItemsInZOrder(
                in: pdf,
                strokes: strokes,
                placedImages: placedImages,
                fills: fills,
                shapes: shapes,
                textLabels: textLabels,
                penPresets: penPresets,
                sharpiePresets: sharpiePresets,
                highlighterPresets: highlighterPresets,
                fillPresets: fillPresets,
                shapePresets: shapePresets,
                textPresets: textPresets,
                isDarkMode: isDarkMode,
                canvasBackgroundColor: sceneBg,
                visibleRect: sceneVisibleRect
            )
            pdf.restoreGState()
            pdf.endPDFPage()
        }

        pdf.closePDF()
        return cfData as Data
    }

    /// Renders a mini preview thumbnail of a specific `CanvasScene` viewport (used lazily in Scenes popover).
    static func renderSceneThumbnail(
        scene: CanvasScene,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        isWarmPaper: Bool = false,
        size: CGSize = CGSize(width: 96, height: 72)
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        let thumbSceneBg = isDarkMode
            ? CGColor(red: 0.08, green: 0.08, blue: 0.09, alpha: 1)
            : canvasBackgroundCGColor(isDarkMode: false, isWarmPaper: isWarmPaper)
        ctx.setFillColor(thumbSceneBg)
        ctx.fill(CGRect(origin: .zero, size: size))

        let refScale = (size.width / 1000.0) * min(max(scene.cgScale, 0.3), 5.0)
        ctx.translateBy(
            x: size.width / 2 - scene.center.x * refScale,
            y: size.height / 2 - scene.center.y * refScale
        )
        ctx.scaleBy(x: refScale, y: refScale)

        let thumbVisibleRect = CGRect(
            x: scene.center.x - size.width / (2 * refScale),
            y: scene.center.y - size.height / (2 * refScale),
            width: size.width / refScale,
            height: size.height / refScale
        ).insetBy(dx: -40 / refScale, dy: -40 / refScale)

        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: isDarkMode,
            canvasBackgroundColor: thumbSceneBg,
            visibleRect: thumbVisibleRect
        )

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(iOS)
        return UIImage(cgImage: cgImg)
        #else
        return NSImage(cgImage: cgImg, size: size)
        #endif
    }

    // MARK: - Lossless Annotated PDF Export

    /// Losslessly re-exports a PDF Tissue while keeping file size minimal:
    /// - Untouched pages are preserved verbatim in the original `PDFKit.PDFDocument` (no re-encoding,
    ///   retaining original compressed streams, shared fonts, hyperlinks, and Table of Contents).
    /// - Only pages that actually have user annotations are stamped with clipped vector annotations
    ///   (with light 0.4pt RDP stroke simplification so 120–240Hz ink stays compact).
    static func annotatedPDFData(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = []
    ) -> Data? {
        let kitDoc = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)
        let cgDoc: CGPDFDocument? = kitDoc == nil
            ? PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)
            : nil
        let totalPages = kitDoc?.pageCount ?? cgDoc?.numberOfPages ?? 0
        guard totalPages > 0 else {
            return nil
        }

        let whiteBg = CGColor(gray: 1.0, alpha: 1.0)

        func naturalSize(forPageIndex pageIndex: Int) -> CGSize? {
            if let kitPage = kitDoc?.page(at: pageIndex) {
                if let pageRef = kitPage.pageRef {
                    return PDFCanvasCache.effectivePageSize(for: pageRef)
                }
                return PDFCanvasCache.effectivePageSize(for: kitPage)
            }
            if let cgPage = cgDoc?.page(at: pageIndex + 1) {
                return PDFCanvasCache.effectivePageSize(for: cgPage)
            }
            return nil
        }

        func drawBasePage(at pageIndex: Int, into targetRect: CGRect, in ctx: CGContext) -> Bool {
            if let kitPage = kitDoc?.page(at: pageIndex) {
                PDFCanvasCache.drawPDFPage(kitPage, into: targetRect, in: ctx)
                return true
            }
            if let cgPage = kitDoc?.page(at: pageIndex)?.pageRef ?? cgDoc?.page(at: pageIndex + 1) {
                PDFCanvasCache.drawPDFPage(cgPage, into: targetRect, in: ctx)
                return true
            }
            return false
        }

        func renderSingleAnnotatedPage(
            pageIndex: Int,
            outSize: CGSize,
            pageRect: CGRect,
            pageImages: [PlacedImage],
            pageFills: [FillShape],
            pageShapes: [CanvasShape],
            pageStrokes: [Stroke],
            pageTexts: [TextLabel]
        ) -> Data? {
            var mediaBox = CGRect(origin: .zero, size: outSize)
            guard let cfData = CFDataCreateMutable(nil, 0),
                  let consumer = CGDataConsumer(data: cfData),
                  let ctx = CGContext(consumer: consumer, mediaBox: &mediaBox, nil) else {
                return nil
            }
            let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
            let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary
            ctx.beginPDFPage(pageInfo)

            guard drawBasePage(at: pageIndex, into: mediaBox, in: ctx) else {
                ctx.endPDFPage()
                ctx.closePDF()
                return nil
            }

            if pageRect.width > 0, pageRect.height > 0 {
                ctx.saveGState()
                ctx.clip(to: mediaBox)
                let sx = outSize.width / pageRect.width
                let sy = outSize.height / pageRect.height
                ctx.translateBy(x: 0, y: outSize.height)
                ctx.scaleBy(x: sx, y: -sy)
                ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)

                if !pdfDocument.textMarkups.isEmpty {
                    PDFTextEngine.drawTextMarkups(
                        pdfDocument.textMarkups,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        appearance: .original,
                        in: ctx
                    )
                }

                drawCanvasItemsInZOrder(
                    in: ctx,
                    strokes: pageStrokes,
                    placedImages: pageImages,
                    fills: pageFills,
                    shapes: pageShapes,
                    textLabels: pageTexts,
                    penPresets: penPresets,
                    sharpiePresets: sharpiePresets,
                    highlighterPresets: highlighterPresets,
                    fillPresets: fillPresets,
                    shapePresets: shapePresets,
                    textPresets: textPresets,
                    isDarkMode: false,
                    canvasBackgroundColor: whiteBg,
                    pdfPageAppearance: .original,
                    skipEraserStrokes: true,
                    simplifyStrokes: true
                )
                if !pdfDocument.stickyNotes.isEmpty {
                    PDFMarkupCanvasRenderer.drawStickyNotes(
                        pdfDocument.stickyNotes,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        in: ctx
                    )
                }
                if !pdfDocument.redactions.isEmpty {
                    PDFMarkupCanvasRenderer.drawRedactions(
                        pdfDocument.redactions,
                        forPage: pageIndex,
                        pageRect: pageRect,
                        isPreview: false,
                        in: ctx
                    )
                }
                ctx.restoreGState()
            }

            ctx.endPDFPage()
            ctx.closePDF()
            return cfData as Data
        }

        if let outDoc = kitDoc,
           outDoc.pageCount == totalPages {
            var anyModified = false
            for pageIndex in 0..<totalPages {
                autoreleasepool {
                    guard let outSize = naturalSize(forPageIndex: pageIndex) else { return }
                    let pageRect = pageIndex < pdfDocument.pageCount
                        ? pdfDocument.pageRect(at: pageIndex)
                        : CGRect(x: -outSize.width / 2, y: 0, width: outSize.width, height: outSize.height)

                    let pageImages = placedImages.filter { $0.rotatedBoundingBox().intersects(pageRect) }
                    let pageFills = fills.filter {
                        let b = $0.boundingBox()
                        return !b.isNull && b.intersects(pageRect)
                    }
                    let pageShapes = shapes.filter { $0.rotatedBoundingBox().intersects(pageRect) }
                    let pageStrokes = strokes.filter { !$0.isEraser && GeometryEngine.strokeBounds($0).intersects(pageRect) }
                    let pageTexts = textLabels.filter { !$0.text.isEmpty && $0.rotatedBoundingBox().intersects(pageRect) }
                    let hasPageExtras = pdfDocument.textMarkups.contains(where: { $0.pageIndex == pageIndex })
                        || pdfDocument.stickyNotes.contains(where: { $0.pageIndex == pageIndex })
                        || pdfDocument.redactions.contains(where: { $0.pageIndex == pageIndex })

                    if pageImages.isEmpty && pageFills.isEmpty && pageShapes.isEmpty && pageStrokes.isEmpty && pageTexts.isEmpty && !hasPageExtras {
                        return
                    }

                    if let singleData = renderSingleAnnotatedPage(
                        pageIndex: pageIndex,
                        outSize: outSize,
                        pageRect: pageRect,
                        pageImages: pageImages,
                        pageFills: pageFills,
                        pageShapes: pageShapes,
                        pageStrokes: pageStrokes,
                        pageTexts: pageTexts
                    ),
                       let stampedPage = PDFKit.PDFDocument(data: singleData)?.page(at: 0) {
                        outDoc.removePage(at: pageIndex)
                        outDoc.insert(stampedPage, at: pageIndex)
                        anyModified = true
                    }
                }
            }
            if !anyModified {
                return pdfDocument.pdfData
            }
            if let result = outDoc.dataRepresentation() {
                return result
            }
        }

        // Fallback: full CoreGraphics vector re-export
        let firstPageSize: CGSize = {
            if let p1 = naturalSize(forPageIndex: 0) {
                return p1
            }
            if let s0 = pdfDocument.pageSizes.first {
                return CGSize(width: max(1, s0.x), height: max(1, s0.y))
            }
            return CGSize(width: 612, height: 792)
        }()
        var defaultMediaBox = CGRect(origin: .zero, size: firstPageSize)
        guard let cfData = CFDataCreateMutable(nil, 0),
              let consumer = CGDataConsumer(data: cfData),
              let pdf = CGContext(consumer: consumer, mediaBox: &defaultMediaBox, nil) else {
            return nil
        }

        for pageIndex in 0..<totalPages {
            autoreleasepool {
                guard let outSize = naturalSize(forPageIndex: pageIndex) else { return }
                var mediaBox = CGRect(origin: .zero, size: outSize)
                let mediaBoxData = Data(bytes: &mediaBox, count: MemoryLayout<CGRect>.size) as CFData
                let pageInfo = [kCGPDFContextMediaBox: mediaBoxData] as CFDictionary

                pdf.beginPDFPage(pageInfo)
                _ = drawBasePage(at: pageIndex, into: mediaBox, in: pdf)

                let pageRect = pageIndex < pdfDocument.pageCount
                    ? pdfDocument.pageRect(at: pageIndex)
                    : CGRect(x: -outSize.width / 2, y: 0, width: outSize.width, height: outSize.height)

                if pageRect.width > 0, pageRect.height > 0 {
                    pdf.saveGState()
                    pdf.clip(to: mediaBox)
                    let sx = outSize.width / pageRect.width
                    let sy = outSize.height / pageRect.height
                    pdf.translateBy(x: 0, y: outSize.height)
                    pdf.scaleBy(x: sx, y: -sy)
                    pdf.translateBy(x: -pageRect.minX, y: -pageRect.minY)

                    drawCanvasItemsInZOrder(
                        in: pdf,
                        strokes: strokes,
                        placedImages: placedImages,
                        fills: fills,
                        shapes: shapes,
                        textLabels: textLabels,
                        penPresets: penPresets,
                        sharpiePresets: sharpiePresets,
                        highlighterPresets: highlighterPresets,
                        fillPresets: fillPresets,
                        shapePresets: shapePresets,
                        textPresets: textPresets,
                        isDarkMode: false,
                        canvasBackgroundColor: whiteBg,
                        pdfPageAppearance: .original,
                        visibleRect: pageRect,
                        skipEraserStrokes: true,
                        simplifyStrokes: true
                    )
                    pdf.restoreGState()
                }

                pdf.endPDFPage()
            }
        }

        pdf.closePDF()
        return cfData as Data
    }

    /// Renders a single PDF page + its annotations as PNG or JPEG data.
    static func renderPDFPageImageData(
        pdfDocument: PDFCanvasDocument,
        pageIndex: Int,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        scale: CGFloat = 2.0,
        asJPEG: Bool = false,
        quality: CGFloat = 0.92
    ) -> Data? {
        let safeIdx = pdfDocument.clampedPageIndex(pageIndex)
        let kitPage = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)?.page(at: safeIdx)
        let cgPage: CGPDFPage? = kitPage == nil
            ? PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)?.page(at: safeIdx + 1)
            : nil
        guard kitPage != nil || cgPage != nil else { return nil }
        let pageRect = pdfDocument.pageRect(at: safeIdx)
        guard pageRect.width > 0, pageRect.height > 0 else { return nil }

        let maxDim = max(pageRect.width, pageRect.height)
        let effScale = min(scale, 4096.0 / maxDim)
        let w = max(2, Int((pageRect.width * effScale).rounded()))
        let h = max(2, Int((pageRect.height * effScale).rounded()))

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        let fullRect = CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h))
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(fullRect)

        // Draw PDF page via PDFKit (matching Preview incl. annotations) with CGPDFPage fallback
        if let kitPage {
            PDFCanvasCache.drawPDFPage(kitPage, into: fullRect, in: ctx)
        } else if let cgPage {
            PDFCanvasCache.drawPDFPage(cgPage, into: fullRect, in: ctx)
        }

        // Draw page annotations
        ctx.saveGState()
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: effScale, y: -effScale)
        ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)
        let whiteBg = CGColor(gray: 1, alpha: 1)
        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: false,
            canvasBackgroundColor: whiteBg,
            pdfPageAppearance: .original,
            visibleRect: pageRect,
            skipEraserStrokes: true
        )
        ctx.restoreGState()

        guard let cgImg = ctx.makeImage(),
              let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(
                cfData,
                (asJPEG ? UTType.jpeg.identifier : UTType.png.identifier) as CFString,
                1,
                nil
              ) else { return nil }
        if asJPEG {
            let options = [kCGImageDestinationLossyCompressionQuality: min(max(quality, 0.1), 1.0)] as CFDictionary
            CGImageDestinationAddImage(dest, cgImg, options)
        } else {
            CGImageDestinationAddImage(dest, cgImg, nil)
        }
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }

    /// Renders a WelcomeView card thumbnail for a PDF Tissue: Page 1 + annotations clipped to Page 1.
    static func renderPDFThumbnail(
        pdfDocument: PDFCanvasDocument,
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        let kitPage1 = PDFCanvasCache.openUnlockedPDFKitDocument(from: pdfDocument.pdfData)?.page(at: 0)
        let cgPage1: CGPDFPage? = kitPage1 == nil
            ? PDFCanvasCache.openUnlockedCGPDFDocument(from: pdfDocument.pdfData)?.page(at: 1)
            : nil
        guard kitPage1 != nil || cgPage1 != nil else {
            return nil
        }

        let fallbackSize: CGSize = {
            if let kitPage1 { return PDFCanvasCache.effectivePageSize(for: kitPage1) }
            if let cgPage1 { return PDFCanvasCache.effectivePageSize(for: cgPage1) }
            return CGSize(width: 612, height: 792)
        }()
        let pageRect = pdfDocument.pageCount > 0
            ? pdfDocument.pageRect(at: 0)
            : CGRect(origin: .zero, size: fallbackSize)
        guard pageRect.width > 0, pageRect.height > 0 else { return nil }

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        // Portrait card framing: fill edge-to-edge aligned to the top of page 1 for portrait/near-square pages,
        // or frame cleanly on a subtle desk backdrop for wide landscape slides so titles aren't clipped off.
        let isPortraitTarget = h >= w
        let isWideLandscapePage = pageRect.width > pageRect.height * 1.15
        let sc: CGFloat
        let targetRect: CGRect

        if isPortraitTarget && !isWideLandscapePage {
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

            sc = max(CGFloat(w) / pageRect.width, CGFloat(h) / pageRect.height)
            let drawW = pageRect.width * sc
            let drawH = pageRect.height * sc
            let originX = (CGFloat(w) - drawW) / 2
            // CGContext origin is bottom-left (y-up), so placing maxY at h aligns the top of page 1 to the card top.
            let originY = CGFloat(h) - drawH
            targetRect = CGRect(x: originX, y: originY, width: drawW, height: drawH)
        } else {
            ctx.setFillColor(PDFCanvasRenderer.deskBackdropCGColor(isDarkMode: isDarkMode))
            ctx.fill(CGRect(x: 0, y: 0, width: CGFloat(w), height: CGFloat(h)))

            let pad: CGFloat = 10
            let availW = max(CGFloat(w) - pad * 2, 16)
            let availH = max(CGFloat(h) - pad * 2, 16)
            sc = min(availW / pageRect.width, availH / pageRect.height)
            let drawW = pageRect.width * sc
            let drawH = pageRect.height * sc
            let originX = (CGFloat(w) - drawW) / 2
            let originY = (CGFloat(h) - drawH) / 2
            targetRect = CGRect(x: originX, y: originY, width: drawW, height: drawH)

            ctx.saveGState()
            ctx.setShadow(
                offset: CGSize(width: 0, height: -2),
                blur: 8,
                color: CGColor(gray: 0, alpha: isDarkMode ? 0.55 : 0.18)
            )
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(targetRect)
            ctx.restoreGState()
        }

        // Draw Page 1 content via PDFKit (including annotations/forms) with CGPDFPage fallback
        if let kitPage1 {
            PDFCanvasCache.drawPDFPage(kitPage1, into: targetRect, in: ctx)
        } else if let cgPage1 {
            PDFCanvasCache.drawPDFPage(cgPage1, into: targetRect, in: ctx)
        }

        // Overlay Page 1 annotations (canvas y-down -> CGImage y-up)
        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: targetRect.minX, y: targetRect.maxY)
        ctx.scaleBy(x: sc, y: -sc)
        ctx.translateBy(x: -pageRect.minX, y: -pageRect.minY)

        let whiteBg = CGColor(gray: 1, alpha: 1)
        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: false,
            canvasBackgroundColor: whiteBg,
            pdfPageAppearance: .original,
            visibleRect: pageRect,
            skipEraserStrokes: true
        )
        ctx.restoreGState()

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(macOS)
        return NSImage(cgImage: cgImg, size: size)
        #else
        return UIImage(cgImage: cgImg)
        #endif
    }

    // MARK: - Thumbnail

    static func renderThumbnail(
        strokes: [Stroke],
        placedImages: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        penPresets: [Color],
        sharpiePresets: [Color],
        highlighterPresets: [Color] = [],
        fillPresets: [Color] = [],
        shapePresets: [Color] = [],
        textPresets: [Color] = [],
        isDarkMode: Bool,
        size: CGSize
    ) -> PlatformImage? {
        let w = Int(size.width.rounded()), h = Int(size.height.rounded())
        guard w > 0, h > 0 else { return nil }
        guard let bounds = GeometryEngine.boundingBox(of: strokes, images: placedImages, fills: fills, shapes: shapes, textLabels: textLabels, padding: 10) else {
            return nil
        }

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil, width: w, height: h,
            bitsPerComponent: 8, bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }

        ctx.setFillColor(isDarkMode ? CGColor(gray: 0, alpha: 1) : CGColor(gray: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))

        let sc = min(CGFloat(w) / bounds.width, CGFloat(h) / bounds.height) * 0.9
        let ox = (CGFloat(w) - bounds.width * sc) / 2 - bounds.minX * sc
        let oy = (CGFloat(h) - bounds.height * sc) / 2 - bounds.minY * sc

        ctx.translateBy(x: ox, y: CGFloat(h) - oy)
        ctx.scaleBy(x: sc, y: -sc)

        let pngBg = canvasBackgroundCGColor(isDarkMode: isDarkMode, isWarmPaper: false)
        drawCanvasItemsInZOrder(
            in: ctx,
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            shapes: shapes,
            textLabels: textLabels,
            penPresets: penPresets,
            sharpiePresets: sharpiePresets,
            highlighterPresets: highlighterPresets,
            fillPresets: fillPresets,
            shapePresets: shapePresets,
            textPresets: textPresets,
            isDarkMode: isDarkMode,
            canvasBackgroundColor: pngBg,
            skipEraserStrokes: true
        )

        guard let cgImg = ctx.makeImage() else { return nil }
        #if os(macOS)
        return NSImage(cgImage: cgImg, size: size)
        #else
        return UIImage(cgImage: cgImg)
        #endif
    }

    static func encodeThumbnailPNG(_ image: PlatformImage) -> Data? {
        #if os(macOS)
        var proposed = NSRect(origin: .zero, size: image.size)
        guard let cgImg = image.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else { return nil }
        #else
        guard let cgImg = image.cgImage else { return nil }
        #endif
        guard let cfData = CFDataCreateMutable(nil, 0),
              let dest = CGImageDestinationCreateWithData(cfData, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, cgImg, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return cfData as Data
    }
}

/// FileDocument wrapper used by SwiftUI `.fileExporter`.
nonisolated struct ExportDocument: FileDocument {
    let data: Data

    static var wbType: UTType {
        UTType("com.tissuebox.wb") ?? UTType(filenameExtension: "wb") ?? .data
    }
    static var markdownType: UTType {
        UTType("net.daringfireball.markdown") ?? UTType(filenameExtension: "md") ?? .plainText
    }
    static var readableContentTypes: [UTType] { [wbType, markdownType, .json, .plainText, .data] }
    static var writableContentTypes: [UTType] { [wbType, markdownType, .html, .plainText, .data, .png, .jpeg, .pdf, .json] }

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}
