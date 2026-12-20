import CoreGraphics
import Foundation
import SwiftUI

/// A vectorized filled region (outer contour + optional interior hole contours),
/// rendered with the even-odd fill rule behind pen/sharpie strokes.
nonisolated struct FillShape: Identifiable, Codable, Sendable {
    var id = UUID()
    /// Closed polygon loops in canvas coordinates (outer boundary + any holes).
    var contours: [[CGPoint]]
    let color: CodableColor
    let opacity: Double
    let presetIndex: Int
    var zOrder: Int? = nil
    var groupId: UUID? = nil

    init(
        id: UUID = UUID(),
        contours: [[CGPoint]],
        color: Color,
        opacity: Double = 1.0,
        presetIndex: Int = -1,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.contours = contours
        self.color = CodableColor(color)
        self.opacity = opacity
        self.presetIndex = presetIndex
        self.zOrder = zOrder
        self.groupId = groupId
    }

    init(
        id: UUID = UUID(),
        contours: [[CGPoint]],
        codableColor: CodableColor,
        opacity: Double = 1.0,
        presetIndex: Int = -1,
        zOrder: Int? = nil,
        groupId: UUID? = nil
    ) {
        self.id = id
        self.contours = contours
        self.color = codableColor
        self.opacity = opacity
        self.presetIndex = presetIndex
        self.zOrder = zOrder
        self.groupId = groupId
    }

    enum CodingKeys: String, CodingKey {
        case id, contours, color, opacity, presetIndex, zOrder, groupId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        contours = try c.decode([[CGPoint]].self, forKey: .contours)
        color = try c.decode(CodableColor.self, forKey: .color)
        opacity = try c.decodeIfPresent(Double.self, forKey: .opacity) ?? 1.0
        presetIndex = try c.decodeIfPresent(Int.self, forKey: .presetIndex) ?? -1
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
        groupId = try? c.decodeIfPresent(UUID.self, forKey: .groupId)
    }

    var uiColor: Color { color.color }

    @MainActor
    func displayColor(for model: DrawingModel) -> Color {
        if presetIndex >= 0, presetIndex < model.fillPresets.count {
            return model.fillPresets[presetIndex].opacity(opacity)
        }
        return color.color.opacity(opacity)
    }

    /// Builds a combined `CGPath` for all contours (suitable for even-odd filling).
    func makeCGPath() -> CGPath {
        let path = CGMutablePath()
        for loop in contours where loop.count >= 3 {
            path.move(to: loop[0])
            for i in 1..<loop.count {
                path.addLine(to: loop[i])
            }
            path.closeSubpath()
        }
        return path
    }

    /// Axis-aligned bounding box of all contour points.
    func boundingBox() -> CGRect {
        var minX = CGFloat.greatestFiniteMagnitude
        var maxX = -CGFloat.greatestFiniteMagnitude
        var minY = CGFloat.greatestFiniteMagnitude
        var maxY = -CGFloat.greatestFiniteMagnitude
        var found = false
        for loop in contours {
            for p in loop {
                if p.x < minX { minX = p.x }
                if p.x > maxX { maxX = p.x }
                if p.y < minY { minY = p.y }
                if p.y > maxY { maxY = p.y }
                found = true
            }
        }
        guard found else { return .null }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }
}

/// Fast local-region scanline flood fill with contour vectorization (Option #2).
/// - Rasterizes only nearby strokes into a bounded 1-byte-per-pixel mask.
/// - Aborts cleanly if the fill touches the outer margin (no bleeding on open shapes).
/// - Expands slightly under the stroke centerline (no white anti-aliasing halo).
/// - Traces closed outer + hole contours and simplifies via RDP into a crisp vector polygon.
nonisolated enum FloodFillEngine {

    /// Computes closed vector contours enclosing `tapPoint` bounded by `strokes` (and optional `shapes`).
    /// When `clipBounds` is provided (e.g. a PDF page rect), restricts seed & barriers to that page
    /// and clamps output contours cleanly inside `clipBounds`.
    /// When `spatialGrid` is provided, uses O(1)-bucket spatial queries + cached stroke bounds
    /// instead of scanning every stroke on the board.
    /// Returns `nil` if `tapPoint` is not inside an enclosed region.
    static func computeContours(
        at tapPoint: CGPoint,
        strokes: [Stroke],
        shapes: [CanvasShape] = [],
        gapTolerance: CGFloat = 2.5,
        clipBounds: CGRect? = nil,
        spatialGrid: SpatialHashGrid? = nil
    ) -> [[CGPoint]]? {
        if let clipBounds, !clipBounds.contains(tapPoint) {
            return nil
        }

        // Precompute shape bounding boxes once (optionally filtered by clipBounds).
        var barrierShapeEntries: [(CanvasShape, CGRect)] = []
        if !shapes.isEmpty {
            barrierShapeEntries.reserveCapacity(shapes.count)
            for sh in shapes {
                let b = sh.rotatedBoundingBox()
                guard !b.isNull else { continue }
                if let clipBounds, !b.intersects(clipBounds) { continue }
                barrierShapeEntries.append((sh, b))
            }
        }

        // Prepare stroke lookup source: prefer SpatialHashGrid (zero full-board scans) or single-pass bounds cache.
        var fallbackStrokeEntries: [(Stroke, CGRect)] = []
        if let grid = spatialGrid {
            grid.sync(with: strokes)
            if strokes.isEmpty && barrierShapeEntries.isEmpty { return nil }
        } else {
            fallbackStrokeEntries.reserveCapacity(strokes.count)
            for s in strokes where !s.isEraser && s.points.count >= 2 {
                let b = GeometryEngine.strokeBounds(s)
                if let clipBounds, !b.intersects(clipBounds) { continue }
                fallbackStrokeEntries.append((s, b))
            }
            guard !fallbackStrokeEntries.isEmpty || !barrierShapeEntries.isEmpty else { return nil }
        }

        // Gather strokes & shapes in a local neighborhood around tapPoint, expanding once
        // if an included barrier extends beyond the initial search window.
        let initialRadius: CGFloat = 600
        var searchRect = CGRect(
            x: tapPoint.x - initialRadius,
            y: tapPoint.y - initialRadius,
            width: initialRadius * 2,
            height: initialRadius * 2
        )
        if let clipBounds {
            searchRect = searchRect.intersection(clipBounds)
        }

        var localStrokes: [Stroke] = []
        var localShapes: [CanvasShape] = []
        var unionBounds = CGRect.null

        func gatherLocal(in rect: CGRect) {
            localStrokes.removeAll(keepingCapacity: true)
            localShapes.removeAll(keepingCapacity: true)
            unionBounds = .null

            if let grid = spatialGrid {
                let indices = grid.queryIndices(in: rect)
                for idx in indices where idx < strokes.count {
                    let s = strokes[idx]
                    guard !s.isEraser && s.points.count >= 2 else { continue }
                    let b = grid.bounds(at: idx) ?? GeometryEngine.strokeBounds(s)
                    if let clipBounds, !b.intersects(clipBounds) { continue }
                    if b.intersects(rect) {
                        localStrokes.append(s)
                        unionBounds = unionBounds.isNull ? b : unionBounds.union(b)
                    }
                }
            } else {
                for (s, b) in fallbackStrokeEntries where b.intersects(rect) {
                    localStrokes.append(s)
                    unionBounds = unionBounds.isNull ? b : unionBounds.union(b)
                }
            }

            for (sh, b) in barrierShapeEntries where b.intersects(rect) {
                localShapes.append(sh)
                unionBounds = unionBounds.isNull ? b : unionBounds.union(b)
            }
        }

        gatherLocal(in: searchRect)
        guard (!localStrokes.isEmpty || !localShapes.isEmpty), !unionBounds.isNull else { return nil }

        // If any included element extended beyond searchRect, pull in neighbors once more.
        if !searchRect.contains(unionBounds) {
            searchRect = unionBounds.insetBy(dx: -20, dy: -20)
            if let clipBounds {
                searchRect = searchRect.intersection(clipBounds)
            }
            gatherLocal(in: searchRect)
        }

        guard !unionBounds.isNull, unionBounds.contains(tapPoint) else { return nil }

        // Add margin around unionBounds so the outer border is guaranteed empty (bleed detector).
        let margin: CGFloat = max(12, gapTolerance * 2 + 6)
        var region = unionBounds.insetBy(dx: -margin, dy: -margin)
        if let clipBounds {
            region = region.intersection(clipBounds.insetBy(dx: -margin, dy: -margin))
        }
        guard !region.isNull, region.width > 2, region.height > 2 else { return nil }

        var polylines: [TissueCoreBridge.BarrierPoly] = []
        polylines.reserveCapacity(localStrokes.count + localShapes.count)
        for s in localStrokes {
            let mode: UInt8
            if s.points.count >= 3 {
                mode = s.isCatmullRom ? 2 : 3
            } else {
                mode = 0
            }
            polylines.append(TissueCoreBridge.BarrierPoly(mode: mode, lineWidth: s.lineWidth, points: s.points))
        }

        var ellipses: [TissueCoreBridge.BarrierEll] = []
        for sh in localShapes {
            switch sh.kind {
            case .rectangle:
                polylines.append(TissueCoreBridge.BarrierPoly(mode: 1, lineWidth: sh.lineWidth, points: sh.rotatedCorners()))
            case .triangle:
                let r = sh.rect
                var tri = [
                    CGPoint(x: r.midX, y: r.minY),
                    CGPoint(x: r.maxX, y: r.maxY),
                    CGPoint(x: r.minX, y: r.maxY),
                ]
                if sh.rotation != 0 {
                    let c = sh.cgCenter
                    tri = tri.map { GeometryEngine.rotatePoint($0, around: c, by: sh.cgRotation) }
                }
                polylines.append(TissueCoreBridge.BarrierPoly(mode: 1, lineWidth: sh.lineWidth, points: tri))
            case .diamond:
                let r = sh.rect
                var dia = [
                    CGPoint(x: r.midX, y: r.minY),
                    CGPoint(x: r.maxX, y: r.midY),
                    CGPoint(x: r.midX, y: r.maxY),
                    CGPoint(x: r.minX, y: r.midY),
                ]
                if sh.rotation != 0 {
                    let c = sh.cgCenter
                    dia = dia.map { GeometryEngine.rotatePoint($0, around: c, by: sh.cgRotation) }
                }
                polylines.append(TissueCoreBridge.BarrierPoly(mode: 1, lineWidth: sh.lineWidth, points: dia))
            case .ellipse:
                let r = sh.rect
                ellipses.append(TissueCoreBridge.BarrierEll(
                    cx: r.midX,
                    cy: r.midY,
                    rx: r.width * 0.5,
                    ry: r.height * 0.5,
                    rotation: sh.cgRotation,
                    lineWidth: sh.lineWidth
                ))
            case .line, .arrow:
                let pts = sh.connectorSampledPoints()
                if pts.count >= 2 {
                    polylines.append(TissueCoreBridge.BarrierPoly(mode: 0, lineWidth: sh.lineWidth, points: pts))
                }
            }
        }

        return TissueCoreBridge.computeFillContours(
            tapPoint: tapPoint,
            region: region,
            gapTolerance: gapTolerance,
            clipBounds: clipBounds,
            polylines: polylines,
            ellipses: ellipses
        )
    }

    /// Subtracts `cut` from `existing` (`existing \ cut`) in Replace fill mode so that
    /// re-coloring an overlapping sub-region replaces only the overlap without losing
    /// the rest of `existing` and without translucent color double-blending.
    /// Returns `nil` when `existing` is completely covered by `cut`.
    static func subtractFill(_ existing: FillShape, removing cut: FillShape) -> [[CGPoint]]? {
        TissueCoreBridge.subtractFillContours(existing: existing.contours, cut: cut.contours)
    }
}
