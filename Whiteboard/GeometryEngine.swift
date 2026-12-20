import CoreGraphics
import Foundation

/// 2D uniform-grid spatial hash backed by the shared Rust `tissue-core` grid.
nonisolated final class SpatialHashGrid: @unchecked Sendable {
    let cellSize: CGFloat
    fileprivate let rustGrid: RustSpatialHashGrid
    private let lock = NSLock()
    private var indexedCount: Int = 0
    private var firstId: UUID?
    private var lastId: UUID?

    init(cellSize: CGFloat = 256) {
        let clamped = max(cellSize, 32)
        self.cellSize = clamped
        self.rustGrid = RustSpatialHashGrid(cellSize: clamped)
    }

    /// Returns the cached bounding box for stroke `index`, if indexed.
    func bounds(at index: Int) -> CGRect? {
        rustGrid.bounds(at: index)
    }

    /// Rebuilds or incrementally updates the index to match `strokes`.
    func sync(with strokes: [Stroke]) {
        lock.lock()
        defer { lock.unlock() }
        if strokes.count == indexedCount,
           strokes.first?.id == firstId,
           strokes.last?.id == lastId {
            return
        }

        // Fast path: one or more strokes were appended to the end.
        if strokes.count > indexedCount {
            if indexedCount == 0 || (strokes.first?.id == firstId && strokes[indexedCount - 1].id == lastId) {
                appendRangeLocked(of: strokes, from: indexedCount)
                return
            }
        }

        rebuildLocked(with: strokes)
    }

    /// Incrementally inserts newly appended strokes starting at `startIndex` without rebuilding the grid.
    /// Falls back to a full rebuild if the grid is out of sync with the prefix `0..<startIndex`.
    func appendRange(of strokes: [Stroke], from startIndex: Int) {
        lock.lock()
        defer { lock.unlock() }
        appendRangeLocked(of: strokes, from: startIndex)
    }

    private func appendRangeLocked(of strokes: [Stroke], from startIndex: Int) {
        guard startIndex >= 0 && startIndex <= strokes.count else {
            rebuildLocked(with: strokes)
            return
        }
        if startIndex == strokes.count {
            if indexedCount == strokes.count,
               strokes.first?.id == firstId,
               strokes.last?.id == lastId {
                return
            }
            rebuildLocked(with: strokes)
            return
        }
        guard startIndex == indexedCount,
              indexedCount == 0 || (strokes.first?.id == firstId && strokes[indexedCount - 1].id == lastId) else {
            rebuildLocked(with: strokes)
            return
        }
        let rects: [CGRect] = (startIndex..<strokes.count).map { idx in
            let b = GeometryEngine.strokeBounds(strokes[idx])
            return b.isNull ? .zero : b
        }
        rustGrid.append(rects)
        indexedCount = strokes.count
        firstId = strokes.first?.id
        lastId = strokes.last?.id
    }

    func rebuild(with strokes: [Stroke]) {
        lock.lock()
        defer { lock.unlock() }
        rebuildLocked(with: strokes)
    }

    private func rebuildLocked(with strokes: [Stroke]) {
        let rects: [CGRect] = strokes.map { s in
            let b = GeometryEngine.strokeBounds(s)
            return b.isNull ? .zero : b
        }
        rustGrid.rebuild(rects)
        indexedCount = strokes.count
        firstId = strokes.first?.id
        lastId = strokes.last?.id
    }

    func invalidate() {
        lock.lock()
        defer { lock.unlock() }
        rustGrid.invalidate()
        indexedCount = 0
        firstId = nil
        lastId = nil
    }

    /// Returns sorted stroke indices whose bounding boxes intersect `rect`.
    func queryIndices(in rect: CGRect) -> [Int] {
        guard !rect.isNull, !rect.isEmpty,
              rect.minX.isFinite, rect.minY.isFinite, rect.maxX.isFinite, rect.maxY.isFinite else { return [] }
        lock.lock()
        let count = indexedCount
        lock.unlock()
        guard count > 0 else { return [] }
        return rustGrid.queryIndices(in: rect)
    }
}

/// Incrementally builds a bit-identical pinned-endpoint centripetal Catmull-Rom
/// (or quadratic) `CGPath` for the active in-progress stroke so 120–240Hz drag
/// samples perform O(1) curve math via a bounded tail slice of `smoothCatmullRom`
/// with zero shape jump on `endStroke()`.
nonisolated final class IncrementalStrokePath {
    private(set) var strokeId: UUID?
    private(set) var pointCount: Int = 0
    private var isCatmullRom: Bool = false
    private var firstPoint: CGPoint = .zero
    private var lastPoint: CGPoint = .zero
    private var finalizedSegmentCount: Int = 0
    private var finalizedPath = CGMutablePath()
    private var quadBuiltCount: Int = 0
    private var quadLastPoint: CGPoint = .zero
    private var cachedPath: CGPath?

    func reset() {
        strokeId = nil
        pointCount = 0
        isCatmullRom = false
        firstPoint = .zero
        lastPoint = .zero
        finalizedSegmentCount = 0
        finalizedPath = CGMutablePath()
        quadBuiltCount = 0
        quadLastPoint = .zero
        cachedPath = nil
    }

    func path(for stroke: Stroke) -> CGPath? {
        let pts = stroke.points
        let n = pts.count
        guard n >= 1 else { return nil }

        let p0 = pts[0]
        let pLast = pts[n - 1]
        if stroke.id == strokeId,
           stroke.isCatmullRom == isCatmullRom,
           n == pointCount,
           p0 == firstPoint,
           pLast == lastPoint,
           let cached = cachedPath {
            return cached
        }

        if stroke.id != strokeId ||
           stroke.isCatmullRom != isCatmullRom ||
           n < pointCount ||
           p0 != firstPoint {
            reset()
            strokeId = stroke.id
            isCatmullRom = stroke.isCatmullRom
            firstPoint = p0
        }

        if let dot = GeometryEngine.singleDotCenter(for: pts) {
            let p = CGMutablePath()
            p.move(to: dot)
            p.addLine(to: dot)
            pointCount = n
            lastPoint = pLast
            cachedPath = p
            return p
        }

        // Exact 2-point fallback when Catmull-Rom is enabled (matches GeometryEngine.makeCGPath)
        // without mutating finalizedPath so point #3 starts Catmull-Rom cleanly.
        if stroke.isCatmullRom && n < 3 {
            let p = CGMutablePath()
            p.move(to: p0)
            let mid = CGPoint(x: (p0.x + pLast.x) / 2, y: (p0.y + pLast.y) / 2)
            p.addQuadCurve(to: mid, control: p0)
            p.addLine(to: pLast)
            pointCount = n
            lastPoint = pLast
            cachedPath = p
            return p
        }

        // Non-Catmull-Rom (eraser strokes & snapped geometric shapes): incremental quad prefix.
        if !stroke.isCatmullRom {
            if quadBuiltCount == 0 {
                finalizedPath.move(to: p0)
                quadLastPoint = p0
                quadBuiltCount = 1
            }
            while quadBuiltCount < n {
                let pt = pts[quadBuiltCount]
                let mid = CGPoint(x: (quadLastPoint.x + pt.x) / 2, y: (quadLastPoint.y + pt.y) / 2)
                finalizedPath.addQuadCurve(to: mid, control: quadLastPoint)
                quadLastPoint = pt
                quadBuiltCount += 1
            }
            let outPath = finalizedPath.mutableCopy() ?? CGMutablePath()
            outPath.addLine(to: pLast)
            pointCount = n
            lastPoint = pLast
            cachedPath = outPath
            return outPath
        }

        // Exact incremental pinned-endpoint centripetal Catmull-Rom builder via bounded tail slice:
        // - Segments 0..<max(0, n - 4) depend only on raw points up to index n - 1 and are invariant.
        // - Passing pts[max(0, finalizedSegmentCount - 3)..<n] (<= 8 points on sequential samples)
        //   preserves all 5 Gaussian taps + bend angles for segments finalizedSegmentCount..<(n - 1).
        let targetFinalizedSegs = max(0, n - 4)
        let sliceStart = max(0, finalizedSegmentCount - 3)
        let tailSlice = sliceStart == 0 ? pts : Array(pts[sliceStart..<n])
        let smoothed = GeometryEngine.smoothCatmullRom(tailSlice)
        let totalTailSegs = tailSlice.count - 1
        let expectedCount = 1 + totalTailSegs * 3

        guard smoothed.count >= expectedCount, smoothed.count >= 4 else {
            let p = CGMutablePath()
            p.move(to: p0)
            var prev = p0
            for i in 1..<n {
                let pt = pts[i]
                let mid = CGPoint(x: (prev.x + pt.x) / 2, y: (prev.y + pt.y) / 2)
                p.addQuadCurve(to: mid, control: prev)
                prev = pt
            }
            p.addLine(to: pLast)
            pointCount = n
            lastPoint = pLast
            cachedPath = p
            return p
        }

        if targetFinalizedSegs > 0 && finalizedSegmentCount == 0 {
            finalizedPath.move(to: smoothed[0])
        }
        while finalizedSegmentCount < targetFinalizedSegs {
            let localSeg = finalizedSegmentCount - sliceStart
            let base = 1 + localSeg * 3
            finalizedPath.addCurve(
                to: smoothed[base + 2],
                control1: smoothed[base],
                control2: smoothed[base + 1]
            )
            finalizedSegmentCount += 1
        }

        let outPath: CGMutablePath
        if finalizedSegmentCount > 0 {
            outPath = finalizedPath.mutableCopy() ?? CGMutablePath()
        } else {
            outPath = CGMutablePath()
            outPath.move(to: smoothed[0])
        }

        let volatileStartSeg = finalizedSegmentCount - sliceStart
        if volatileStartSeg < totalTailSegs {
            for localSeg in volatileStartSeg..<totalTailSegs {
                let base = 1 + localSeg * 3
                outPath.addCurve(
                    to: smoothed[base + 2],
                    control1: smoothed[base],
                    control2: smoothed[base + 1]
                )
            }
        }
        if expectedCount < smoothed.count {
            for k in expectedCount..<smoothed.count {
                outPath.addLine(to: smoothed[k])
            }
        }

        pointCount = n
        lastPoint = pLast
        cachedPath = outPath
        return outPath
    }
}

/// Pure geometry, spline smoothing, simplification, hit-testing, and erasing algorithms.
nonisolated enum GeometryEngine {

    // MARK: - Point Simplification (Ramer-Douglas-Peucker)

    /// Reduces redundant collinear/near-collinear points while preserving stroke
    /// shape within `tolerance` (in canvas points).
    static func simplifyRDP(_ points: [CGPoint], tolerance: CGFloat = 0.3) -> [CGPoint] {
        guard points.count > 2, tolerance > 0 else { return points }
        return TissueCoreBridge.simplifyRDP(points, tolerance: tolerance)
    }

    // MARK: - Smoothing

    /// Applies corner-preserving, spacing-aware 3-point pre-filtering followed by centripetal
    /// Catmull-Rom to cubic Bézier control-point generation.
    static func smoothCatmullRom(_ points: [CGPoint]) -> [CGPoint] {
        guard points.count >= 3 else { return points }
        return TissueCoreBridge.smoothCatmullRom(points)
    }

    /// Shrink-free corner-preserving Taubin polyline smoother with strictly pinned endpoints.
    static func smoothStrokePoints(_ points: [CGPoint], amount: CGFloat) -> [CGPoint] {
        guard points.count >= 4, amount.isFinite else { return points }
        return TissueCoreBridge.smoothStrokePoints(points, amount: amount)
    }

    /// Returns the center point when `points` represents a single-point tap or
    /// micro-jitter dot stroke (all vertices within 0.5pt / 0.25 squared tolerance, matching Web).
    static func singleDotCenter(for points: [CGPoint]) -> CGPoint? {
        guard let first = points.first else { return nil }
        if points.count == 1 { return first }
        for i in 1..<points.count {
            let dx = points[i].x - first.x
            let dy = points[i].y - first.y
            if dx * dx + dy * dy > 0.25 { return nil }
        }
        return first
    }

    /// Builds a `CGPath` in canvas coordinates for a stroke, applying Catmull-Rom
    /// smoothing when enabled and falling back cleanly for 1-point dots and 2-point strokes.
    static func makeCGPath(for stroke: Stroke) -> CGPath? {
        guard !stroke.points.isEmpty else { return nil }
        let path = CGMutablePath()
        if let dot = singleDotCenter(for: stroke.points) {
            path.move(to: dot)
            path.addLine(to: dot)
            return path
        }

        if stroke.isCatmullRom {
            let smoothed = smoothCatmullRom(stroke.points)
            if smoothed.count >= 4 {
                path.move(to: smoothed[0])
                var i = 1
                while i + 2 < smoothed.count {
                    path.addCurve(to: smoothed[i + 2], control1: smoothed[i], control2: smoothed[i + 1])
                    i += 3
                }
                while i < smoothed.count {
                    path.addLine(to: smoothed[i])
                    i += 1
                }
                return path
            }
        }

        path.move(to: stroke.points[0])
        var prev = stroke.points[0]
        for i in 1..<stroke.points.count {
            let pt = stroke.points[i]
            let mid = CGPoint(x: (prev.x + pt.x) / 2, y: (prev.y + pt.y) / 2)
            path.addQuadCurve(to: mid, control: prev)
            prev = pt
        }
        if let last = stroke.points.last {
            path.addLine(to: last)
        }
        return path
    }

    // MARK: - Bounding Boxes

    static func strokeBounds(_ stroke: Stroke) -> CGRect {
        TissueCoreBridge.strokeBounds(stroke.points, lineWidth: stroke.lineWidth, isSharpie: stroke.isSharpie)
    }

    static func boundingBox(
        of strokes: [Stroke],
        images: [PlacedImage],
        fills: [FillShape] = [],
        shapes: [CanvasShape] = [],
        textLabels: [TextLabel] = [],
        padding: CGFloat = 0
    ) -> CGRect? {
        var minX = CGFloat.greatestFiniteMagnitude
        var maxX = -CGFloat.greatestFiniteMagnitude
        var minY = CGFloat.greatestFiniteMagnitude
        var maxY = -CGFloat.greatestFiniteMagnitude
        var hasContent = false

        for s in strokes where !s.isEraser {
            guard !s.points.isEmpty else { continue }
            let halfWidth = (s.isSharpie ? s.lineWidth + 3 : s.lineWidth) / 2
            for p in s.points {
                minX = min(minX, p.x - halfWidth)
                maxX = max(maxX, p.x + halfWidth)
                minY = min(minY, p.y - halfWidth)
                maxY = max(maxY, p.y + halfWidth)
                hasContent = true
            }
        }

        for img in images {
            let rect = img.rotatedBoundingBox()
            guard rect.width > 0, rect.height > 0 else { continue }
            minX = min(minX, rect.minX)
            maxX = max(maxX, rect.maxX)
            minY = min(minY, rect.minY)
            maxY = max(maxY, rect.maxY)
            hasContent = true
        }

        for fill in fills {
            let rect = fill.boundingBox()
            guard !rect.isNull else { continue }
            minX = min(minX, rect.minX)
            maxX = max(maxX, rect.maxX)
            minY = min(minY, rect.minY)
            maxY = max(maxY, rect.maxY)
            hasContent = true
        }

        for shape in shapes {
            let rect = shape.rotatedBoundingBox()
            guard !rect.isNull, rect.width > 0, rect.height > 0 else { continue }
            minX = min(minX, rect.minX)
            maxX = max(maxX, rect.maxX)
            minY = min(minY, rect.minY)
            maxY = max(maxY, rect.maxY)
            hasContent = true
        }

        for label in textLabels where !label.text.isEmpty {
            let rect = label.rotatedBoundingBox()
            guard !rect.isNull, rect.width > 0, rect.height > 0 else { continue }
            minX = min(minX, rect.minX)
            maxX = max(maxX, rect.maxX)
            minY = min(minY, rect.minY)
            maxY = max(maxY, rect.maxY)
            hasContent = true
        }

        guard hasContent, maxX >= minX, maxY >= minY else { return nil }
        return CGRect(
            x: minX - padding,
            y: minY - padding,
            width: max(1, maxX - minX) + padding * 2,
            height: max(1, maxY - minY) + padding * 2
        )
    }

    // MARK: - Hit Testing & Distance

    static func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat {
        hypot(a.x - b.x, a.y - b.y)
    }

    static func distanceSquared(_ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = a.x - b.x, dy = a.y - b.y
        return dx * dx + dy * dy
    }

    static func pointInPolygon(_ point: CGPoint, _ polygon: [CGPoint]) -> Bool {
        TissueCoreBridge.pointInPolygon(point, polygon)
    }

    static func pointSegmentDistanceSquared(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        TissueCoreBridge.pointSegmentDistanceSquared(p, a, b)
    }

    static func pointSegmentDistance(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        sqrt(pointSegmentDistanceSquared(p, a, b))
    }

    static func segmentSegmentDistanceSquared(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> CGFloat {
        TissueCoreBridge.segmentSegmentDistanceSquared(a, b, c, d)
    }

    // MARK: - Erasing

    /// Erases strokes touched by `eraser`, optionally using a `SpatialHashGrid`
    /// to skip strokes outside the eraser's bounding box in O(1) buckets.
    static func erase(
        strokes: [Stroke],
        with eraser: Stroke,
        mode: EraserMode,
        target: EraseTarget,
        spatialGrid: SpatialHashGrid? = nil
    ) -> [Stroke] {
        guard !eraser.points.isEmpty, target != .fill else { return strokes }

        spatialGrid?.sync(with: strokes)
        let modeCode: UInt8 = mode == .full ? 1 : 0
        let targetCode: UInt8
        switch target {
        case .all: targetCode = 0
        case .pen: targetCode = 1
        case .sharpie: targetCode = 2
        case .highlighter: targetCode = 3
        case .fill: targetCode = 4
        }

        guard let ops = TissueCoreBridge.eraseStrokesOps(
            strokes: strokes,
            eraserPoints: eraser.points,
            eraserLineWidth: eraser.lineWidth,
            mode: modeCode,
            target: targetCode,
            grid: spatialGrid?.rustGrid
        ) else {
            return strokes
        }

        var result: [Stroke] = []
        result.reserveCapacity(strokes.count)
        var cursor = 0
        while cursor + 1 < ops.count {
            let origIdx = Int(ops[cursor])
            let opType = Int(ops[cursor + 1])
            cursor += 2
            guard origIdx >= 0, origIdx < strokes.count else { break }
            let orig = strokes[origIdx]
            if opType == 0 {
                result.append(orig)
            } else {
                guard cursor < ops.count else { break }
                let ptCount = Int(ops[cursor])
                cursor += 1
                var pts: [CGPoint] = []
                pts.reserveCapacity(ptCount)
                let needed = ptCount * 2
                guard cursor + needed <= ops.count else { break }
                for k in 0..<ptCount {
                    pts.append(CGPoint(x: ops[cursor + k * 2], y: ops[cursor + k * 2 + 1]))
                }
                cursor += needed
                result.append(Stroke(
                    points: pts,
                    codableColor: orig.color,
                    lineWidth: orig.lineWidth,
                    isEraser: false,
                    presetIndex: orig.presetIndex,
                    isCatmullRom: orig.isCatmullRom,
                    isSharpie: orig.isSharpie,
                    isHighlighter: orig.isHighlighter,
                    zOrder: orig.zOrder,
                    groupId: orig.groupId
                ))
            }
        }
        return result
    }

    /// Erases fills touched or crossed by `eraser` using `TissueCoreBridge.eraseFillsKeptIndices`
    /// so brush radius and fast segment crossings match Web identically.
    static func eraseFills(
        _ fills: [FillShape],
        with eraser: Stroke,
        target: EraseTarget
    ) -> [FillShape] {
        guard !fills.isEmpty, !eraser.points.isEmpty else { return fills }
        let targetCode: UInt8
        switch target {
        case .all: targetCode = 0
        case .pen: targetCode = 1
        case .sharpie: targetCode = 2
        case .highlighter: targetCode = 3
        case .fill: targetCode = 4
        }
        guard targetCode == 0 || targetCode == 4 else { return fills }
        let kept = TissueCoreBridge.eraseFillsKeptIndices(
            fills: fills,
            eraserPoints: eraser.points,
            eraserLineWidth: eraser.lineWidth,
            target: targetCode
        )
        return kept.compactMap { idx in
            (idx >= 0 && idx < fills.count) ? fills[idx] : nil
        }
    }

    // MARK: - Image Resizing

    static func resizedRect(start: CGRect, corner: Int, offset: CGSize, minSize: CGFloat = 10) -> CGRect? {
        TissueCoreBridge.resizedRect(start: start, corner: corner, offset: offset, minSize: minSize)
    }

    /// Free-aspect corner resize for 2D shapes (optionally constraining to square when `lockAspect` is true).
    static func resizedFreeRect(
        start: CGRect,
        corner: Int,
        offset: CGSize,
        minSize: CGFloat = 10,
        lockAspect: Bool = false
    ) -> CGRect? {
        TissueCoreBridge.resizedFreeRect(start: start, corner: corner, offset: offset, minSize: minSize, lockAspect: lockAspect)
    }

    /// Constrains a shape drag endpoint when Shift is held:
    /// - For lines/arrows: snaps angle to nearest 45° increment.
    /// - For 2D shapes: constrains bounding box to a square (1:1 aspect ratio).
    static func constrainShapeEnd(start: CGPoint, end: CGPoint, kind: ShapeKind) -> CGPoint {
        TissueCoreBridge.constrainShapeEnd(start: start, end: end, isLineLike: kind.isLineLike)
    }

    // MARK: - Rotation Helpers

    /// Normalizes an angle in radians to the half-open interval `(-π, π]`.
    static func normalizeAngle(_ radians: CGFloat) -> CGFloat {
        TissueCoreBridge.normalizeAngle(radians)
    }

    /// Rotates a point around `pivot` by `radians` (clockwise in y-down coordinates).
    static func rotatePoint(_ point: CGPoint, around pivot: CGPoint, by radians: CGFloat) -> CGPoint {
        TissueCoreBridge.rotatePoint(point, around: pivot, by: radians)
    }

    /// Snaps an angle (radians):
    /// - When `snapToStep` is true, snaps to nearest `stepRadians` (default 15°).
    /// - Otherwise applies a light magnetic snap when within `cardinalThreshold` (default 4°)
    ///   of cardinal angles (0°, ±90°, 180°).
    static func snapRotationAngle(
        _ radians: CGFloat,
        snapToStep: Bool,
        stepRadians: CGFloat = .pi / 12,
        cardinalThreshold: CGFloat = 4 * .pi / 180
    ) -> (angle: CGFloat, snapped: Bool) {
        TissueCoreBridge.snapRotationAngle(
            radians,
            snapToStep: snapToStep,
            stepRadians: stepRadians,
            cardinalThreshold: cardinalThreshold
        )
    }

    // MARK: - Shape Recognition (Draw & Hold)

    /// Recognizes a hand-drawn straight line, circle/ellipse, or rectangle from raw stroke points.
    /// Returns snapped points if a clean geometric match is found, or `nil` otherwise.
    static func recognizeShape(from points: [CGPoint]) -> [CGPoint]? {
        TissueCoreBridge.recognizeShape(from: points)
    }
}
