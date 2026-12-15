import CoreGraphics
import Foundation

/// 2D uniform-grid spatial hash for O(1)-bucket queries over dense boards.
nonisolated final class SpatialHashGrid {
    let cellSize: CGFloat
    private var buckets: [Int64: [Int]] = [:]
    private var boundsByIndex: [CGRect] = []
    private var visitStamp: [Int] = []
    private var visitGeneration: Int = 0
    private var indexedCount: Int = 0
    private var firstId: UUID?
    private var lastId: UUID?

    init(cellSize: CGFloat = 256) {
        self.cellSize = max(cellSize, 32)
    }

    @inline(__always)
    private static func packCell(x: Int, y: Int) -> Int64 {
        (Int64(Int32(clamping: x)) << 32) | Int64(UInt32(bitPattern: Int32(clamping: y)))
    }

    /// Returns the cached bounding box for stroke `index`, if indexed.
    func bounds(at index: Int) -> CGRect? {
        guard index >= 0 && index < boundsByIndex.count else { return nil }
        return boundsByIndex[index]
    }

    /// Rebuilds or incrementally updates the index to match `strokes`.
    func sync(with strokes: [Stroke]) {
        if strokes.count == indexedCount,
           strokes.first?.id == firstId,
           strokes.last?.id == lastId {
            return
        }

        // Fast path: one or more strokes were appended to the end.
        if strokes.count > indexedCount {
            if indexedCount == 0 || (strokes.first?.id == firstId && strokes[indexedCount - 1].id == lastId) {
                appendRange(of: strokes, from: indexedCount)
                return
            }
        }

        rebuild(with: strokes)
    }

    /// Incrementally inserts newly appended strokes starting at `startIndex` without rebuilding the grid.
    /// Falls back to a full rebuild if the grid is out of sync with the prefix `0..<startIndex`.
    func appendRange(of strokes: [Stroke], from startIndex: Int) {
        guard startIndex >= 0 && startIndex <= strokes.count else {
            rebuild(with: strokes)
            return
        }
        if startIndex == strokes.count {
            if indexedCount == strokes.count,
               strokes.first?.id == firstId,
               strokes.last?.id == lastId {
                return
            }
            rebuild(with: strokes)
            return
        }
        guard startIndex == indexedCount,
              indexedCount == 0 || (strokes.first?.id == firstId && strokes[indexedCount - 1].id == lastId) else {
            rebuild(with: strokes)
            return
        }
        boundsByIndex.reserveCapacity(strokes.count)
        for idx in startIndex..<strokes.count {
            let b = GeometryEngine.strokeBounds(strokes[idx])
            boundsByIndex.append(b)
            insert(index: idx, bounds: b)
        }
        if visitStamp.count < strokes.count {
            visitStamp.append(contentsOf: repeatElement(0, count: strokes.count - visitStamp.count))
        }
        indexedCount = strokes.count
        firstId = strokes.first?.id
        lastId = strokes.last?.id
    }

    func rebuild(with strokes: [Stroke]) {
        buckets.removeAll(keepingCapacity: true)
        boundsByIndex.removeAll(keepingCapacity: true)
        boundsByIndex.reserveCapacity(strokes.count)
        for (idx, stroke) in strokes.enumerated() {
            let b = GeometryEngine.strokeBounds(stroke)
            boundsByIndex.append(b)
            insert(index: idx, bounds: b)
        }
        if visitStamp.count < strokes.count {
            visitStamp.append(contentsOf: repeatElement(0, count: strokes.count - visitStamp.count))
        }
        indexedCount = strokes.count
        firstId = strokes.first?.id
        lastId = strokes.last?.id
    }

    func invalidate() {
        buckets.removeAll(keepingCapacity: true)
        boundsByIndex.removeAll(keepingCapacity: true)
        indexedCount = 0
        firstId = nil
        lastId = nil
    }

    /// Returns sorted stroke indices whose bounding boxes intersect `rect`.
    /// Uses a reusable generation-stamped array (`visitStamp`) for zero `Set<Int>` heap allocations per query.
    func queryIndices(in rect: CGRect) -> [Int] {
        guard !rect.isNull, !rect.isEmpty,
              rect.minX.isFinite, rect.minY.isFinite, rect.maxX.isFinite, rect.maxY.isFinite,
              indexedCount > 0 else { return [] }
        let minCX = Int(floor(rect.minX / cellSize))
        let maxCX = Int(floor(rect.maxX / cellSize))
        let minCY = Int(floor(rect.minY / cellSize))
        let maxCY = Int(floor(rect.maxY / cellSize))
        guard minCX <= maxCX, minCY <= maxCY else { return [] }

        // Guard against huge query rects (e.g. extreme zoom out): fall back to direct bounds check.
        let spanX = maxCX - minCX + 1
        let spanY = maxCY - minCY + 1
        if spanX > 64 || spanY > 64 || spanX * spanY > 2048 {
            var result: [Int] = []
            for idx in 0..<boundsByIndex.count where boundsByIndex[idx].intersects(rect) {
                result.append(idx)
            }
            return result
        }

        if visitStamp.count < boundsByIndex.count {
            visitStamp.append(contentsOf: repeatElement(0, count: boundsByIndex.count - visitStamp.count))
        }
        if visitGeneration == Int.max {
            for i in 0..<visitStamp.count { visitStamp[i] = 0 }
            visitGeneration = 1
        } else {
            visitGeneration += 1
        }
        let gen = visitGeneration

        var result: [Int] = []
        for cx in minCX...maxCX {
            for cy in minCY...maxCY {
                guard let indices = buckets[Self.packCell(x: cx, y: cy)] else { continue }
                for idx in indices {
                    guard idx < boundsByIndex.count, visitStamp[idx] != gen else { continue }
                    visitStamp[idx] = gen
                    if boundsByIndex[idx].intersects(rect) {
                        result.append(idx)
                    }
                }
            }
        }
        result.sort()
        return result
    }

    private func insert(index: Int, bounds: CGRect) {
        guard !bounds.isNull, !bounds.isEmpty,
              bounds.minX.isFinite, bounds.minY.isFinite, bounds.maxX.isFinite, bounds.maxY.isFinite else { return }
        let minCX = Int(floor(bounds.minX / cellSize))
        let maxCX = Int(floor(bounds.maxX / cellSize))
        let minCY = Int(floor(bounds.minY / cellSize))
        let maxCY = Int(floor(bounds.maxY / cellSize))
        guard minCX <= maxCX, minCY <= maxCY else { return }

        // Cap per-stroke bucket fanout to prevent runaway loops on gigantic strokes.
        let clampedMaxCX = min(maxCX, minCX + 64)
        let clampedMaxCY = min(maxCY, minCY + 64)
        for cx in minCX...clampedMaxCX {
            for cy in minCY...clampedMaxCY {
                buckets[Self.packCell(x: cx, y: cy), default: []].append(index)
            }
        }
    }
}

/// Incrementally builds a bit-identical Gaussian + Catmull-Rom (or quadratic)
/// `CGPath` for the active in-progress stroke so 120–240Hz drag samples perform
/// O(1) curve math instead of re-smoothing all prior points on every frame.
final class IncrementalStrokePath {
    private static let gaussWeights: [CGFloat] = [0.061, 0.242, 0.394, 0.242, 0.061]

    private(set) var strokeId: UUID?
    private(set) var pointCount: Int = 0
    private var isCatmullRom: Bool = false
    private var firstPoint: CGPoint = .zero
    private var lastPoint: CGPoint = .zero
    private var smoothedPrefix: [CGPoint] = []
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
        smoothedPrefix.removeAll(keepingCapacity: true)
        finalizedSegmentCount = 0
        finalizedPath = CGMutablePath()
        quadBuiltCount = 0
        quadLastPoint = .zero
        cachedPath = nil
    }

    @inline(__always)
    private static func gaussianPoint(at i: Int, in points: [CGPoint]) -> CGPoint {
        var sx: CGFloat = 0, sy: CGFloat = 0, sw: CGFloat = 0
        let count = points.count
        for w in -2...2 {
            let idx = i + w
            guard idx >= 0, idx < count else { continue }
            let weight = gaussWeights[w + 2]
            sx += points[idx].x * weight
            sy += points[idx].y * weight
            sw += weight
        }
        return sw > 0 ? CGPoint(x: sx / sw, y: sy / sw) : points[i]
    }

    func path(for stroke: Stroke) -> CGPath? {
        let pts = stroke.points
        let n = pts.count
        guard n >= 2 else { return nil }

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

        // Exact incremental 5-tap Gaussian + Catmull-Rom cubic Bézier builder:
        // - Smoothed points 0..<(n - 2) never change when new points are appended.
        // - Cubic segments 0..<max(0, n - 4) depend only on smoothed[0..<(n - 2)] and are invariant.
        let targetSmoothed = n - 2
        if smoothedPrefix.capacity < targetSmoothed {
            smoothedPrefix.reserveCapacity(max(targetSmoothed, smoothedPrefix.count * 2))
        }
        while smoothedPrefix.count < targetSmoothed {
            smoothedPrefix.append(Self.gaussianPoint(at: smoothedPrefix.count, in: pts))
        }

        let targetFinalizedSegs = max(0, n - 4)
        if targetFinalizedSegs > 0 && finalizedSegmentCount == 0 {
            finalizedPath.move(to: smoothedPrefix[0])
        }
        while finalizedSegmentCount < targetFinalizedSegs {
            let i = finalizedSegmentCount
            let s0 = i > 0 ? smoothedPrefix[i - 1] : smoothedPrefix[i]
            let s1 = smoothedPrefix[i]
            let s2 = smoothedPrefix[i + 1]
            let s3 = smoothedPrefix[i + 2]
            let cp1 = CGPoint(x: s1.x + (s2.x - s0.x) / 6, y: s1.y + (s2.y - s0.y) / 6)
            let cp2 = CGPoint(x: s2.x - (s3.x - s1.x) / 6, y: s2.y - (s3.y - s1.y) / 6)
            finalizedPath.addCurve(to: s2, control1: cp1, control2: cp2)
            finalizedSegmentCount += 1
        }

        // Compute only the last 2 volatile Gaussian points and append the remaining 1..4 tail segments.
        let tailS1 = Self.gaussianPoint(at: n - 2, in: pts)
        let tailS2 = Self.gaussianPoint(at: n - 1, in: pts)
        @inline(__always)
        func smoothedAt(_ idx: Int) -> CGPoint {
            if idx < smoothedPrefix.count { return smoothedPrefix[idx] }
            return idx == n - 2 ? tailS1 : tailS2
        }

        let outPath: CGMutablePath
        if finalizedSegmentCount > 0 {
            outPath = finalizedPath.mutableCopy() ?? CGMutablePath()
        } else {
            outPath = CGMutablePath()
            outPath.move(to: smoothedAt(0))
        }

        for i in finalizedSegmentCount..<(n - 1) {
            let s0 = i > 0 ? smoothedAt(i - 1) : smoothedAt(i)
            let s1 = smoothedAt(i)
            let s2 = smoothedAt(i + 1)
            let s3 = i + 2 < n ? smoothedAt(i + 2) : smoothedAt(i + 1)
            let cp1 = CGPoint(x: s1.x + (s2.x - s0.x) / 6, y: s1.y + (s2.y - s0.y) / 6)
            let cp2 = CGPoint(x: s2.x - (s3.x - s1.x) / 6, y: s2.y - (s3.y - s1.y) / 6)
            outPath.addCurve(to: s2, control1: cp1, control2: cp2)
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
        let tolSq = tolerance * tolerance
        var keep = [Bool](repeating: false, count: points.count)
        keep[0] = true
        keep[points.count - 1] = true

        var stack: [(Int, Int)] = [(0, points.count - 1)]
        while let (start, end) = stack.popLast() {
            guard end - start > 1 else { continue }
            let a = points[start]
            let b = points[end]
            var maxDistSq: CGFloat = 0
            var maxIdx = start

            for i in (start + 1)..<end {
                let dSq = pointSegmentDistanceSquared(points[i], a, b)
                if dSq > maxDistSq {
                    maxDistSq = dSq
                    maxIdx = i
                }
            }

            if maxDistSq > tolSq {
                keep[maxIdx] = true
                stack.append((start, maxIdx))
                stack.append((maxIdx, end))
            }
        }

        var result: [CGPoint] = []
        result.reserveCapacity(points.count)
        for i in 0..<points.count where keep[i] {
            result.append(points[i])
        }
        return result
    }

    // MARK: - Smoothing

    /// Applies Gaussian pre-filtering (window radius 2) followed by centripetal
    /// Catmull-Rom to cubic Bézier control-point generation.
    static func smoothCatmullRom(_ points: [CGPoint]) -> [CGPoint] {
        guard points.count >= 3 else { return points }

        let gaussWeights: [CGFloat] = [0.061, 0.242, 0.394, 0.242, 0.061]
        var smoothed = points
        for i in 0..<points.count {
            var sx: CGFloat = 0, sy: CGFloat = 0, sw: CGFloat = 0
            for w in -2...2 {
                let idx = i + w
                guard idx >= 0, idx < points.count else { continue }
                let weight = gaussWeights[w + 2]
                sx += points[idx].x * weight
                sy += points[idx].y * weight
                sw += weight
            }
            if sw > 0 {
                smoothed[i] = CGPoint(x: sx / sw, y: sy / sw)
            }
        }

        var result: [CGPoint] = [smoothed[0]]
        result.reserveCapacity(1 + (smoothed.count - 1) * 3)
        for i in 0..<smoothed.count - 1 {
            let p0 = i > 0 ? smoothed[i - 1] : smoothed[i]
            let p1 = smoothed[i]
            let p2 = smoothed[i + 1]
            let p3 = i + 2 < smoothed.count ? smoothed[i + 2] : smoothed[i + 1]
            let cp1 = CGPoint(x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6)
            let cp2 = CGPoint(x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6)
            result.append(cp1)
            result.append(cp2)
            result.append(p2)
        }
        return result
    }

    /// Builds a `CGPath` in canvas coordinates for a stroke, applying Catmull-Rom
    /// smoothing when enabled and falling back cleanly for 2-point strokes.
    static func makeCGPath(for stroke: Stroke) -> CGPath? {
        guard stroke.points.count >= 2 else { return nil }
        let path = CGMutablePath()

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
        guard let first = stroke.points.first else { return .null }
        var minX = first.x, maxX = first.x
        var minY = first.y, maxY = first.y
        for p in stroke.points.dropFirst() {
            if p.x < minX { minX = p.x }
            if p.x > maxX { maxX = p.x }
            if p.y < minY { minY = p.y }
            if p.y > maxY { maxY = p.y }
        }
        let margin = (stroke.isSharpie ? stroke.lineWidth + 3 : stroke.lineWidth) / 2 + 2
        return CGRect(x: minX - margin, y: minY - margin, width: (maxX - minX) + margin * 2, height: (maxY - minY) + margin * 2)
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
        guard polygon.count >= 3 else { return false }
        var inside = false
        var j = polygon.count - 1
        for i in 0..<polygon.count {
            let pi = polygon[i], pj = polygon[j]
            if ((pi.y > point.y) != (pj.y > point.y)) &&
                (point.x < (pj.x - pi.x) * (point.y - pi.y) / (pj.y - pi.y) + pi.x) {
                inside.toggle()
            }
            j = i
        }
        return inside
    }

    static func pointSegmentDistanceSquared(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = b.x - a.x
        let dy = b.y - a.y
        let lenSq = dx * dx + dy * dy
        guard lenSq > 0 else {
            let px = p.x - a.x, py = p.y - a.y
            return px * px + py * py
        }
        let t = max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
        let projX = a.x + t * dx
        let projY = a.y + t * dy
        let rx = p.x - projX, ry = p.y - projY
        return rx * rx + ry * ry
    }

    static func pointSegmentDistance(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        sqrt(pointSegmentDistanceSquared(p, a, b))
    }

    private static func segmentsIntersect(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> Bool {
        func cross(_ o: CGPoint, _ u: CGPoint, _ v: CGPoint) -> CGFloat {
            (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x)
        }
        let d1 = cross(a, b, c)
        let d2 = cross(a, b, d)
        let d3 = cross(c, d, a)
        let d4 = cross(c, d, b)
        return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
               ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
    }

    static func segmentSegmentDistanceSquared(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> CGFloat {
        if segmentsIntersect(a, b, c, d) { return 0 }
        return min(
            min(pointSegmentDistanceSquared(a, c, d), pointSegmentDistanceSquared(b, c, d)),
            min(pointSegmentDistanceSquared(c, a, b), pointSegmentDistanceSquared(d, a, b))
        )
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

        let radius = max(eraser.lineWidth / 2, 0.5)
        let radiusSq = radius * radius
        let eraserBounds = strokeBounds(eraser).insetBy(dx: -radius, dy: -radius)

        let candidateIndices: Set<Int>?
        if let grid = spatialGrid {
            grid.sync(with: strokes)
            candidateIndices = Set(grid.queryIndices(in: eraserBounds))
        } else {
            candidateIndices = nil
        }

        let isTargeted: (Stroke) -> Bool = { stroke in
            switch target {
            case .all: return true
            case .pen: return !stroke.isSharpie && !stroke.isHighlighter
            case .sharpie: return stroke.isSharpie
            case .highlighter: return stroke.isHighlighter
            case .fill: return false
            }
        }

        let simplifiedEraserPts: [CGPoint] = eraser.points.count > 16
            ? simplifyRDP(eraser.points, tolerance: min(0.25, radius * 0.05))
            : eraser.points

        struct EraserSegment {
            let a: CGPoint
            let b: CGPoint
            let minX: CGFloat
            let maxX: CGFloat
            let minY: CGFloat
            let maxY: CGFloat
        }

        let eraserSegments: [EraserSegment]
        if simplifiedEraserPts.count >= 2 {
            var segs: [EraserSegment] = []
            segs.reserveCapacity(simplifiedEraserPts.count - 1)
            for i in 0..<(simplifiedEraserPts.count - 1) {
                let a = simplifiedEraserPts[i]
                let b = simplifiedEraserPts[i + 1]
                segs.append(EraserSegment(
                    a: a,
                    b: b,
                    minX: min(a.x, b.x) - radius,
                    maxX: max(a.x, b.x) + radius,
                    minY: min(a.y, b.y) - radius,
                    maxY: max(a.y, b.y) + radius
                ))
            }
            eraserSegments = segs
        } else {
            let p = simplifiedEraserPts[0]
            eraserSegments = [EraserSegment(
                a: p,
                b: p,
                minX: p.x - radius,
                maxX: p.x + radius,
                minY: p.y - radius,
                maxY: p.y + radius
            )]
        }

        let eMinX = eraserBounds.minX
        let eMaxX = eraserBounds.maxX
        let eMinY = eraserBounds.minY
        let eMaxY = eraserBounds.maxY

        @inline(__always)
        func pointHit(_ p: CGPoint) -> Bool {
            guard p.x >= eMinX && p.x <= eMaxX && p.y >= eMinY && p.y <= eMaxY else { return false }
            for seg in eraserSegments {
                if p.x < seg.minX || p.x > seg.maxX || p.y < seg.minY || p.y > seg.maxY { continue }
                if pointSegmentDistanceSquared(p, seg.a, seg.b) < radiusSq {
                    return true
                }
            }
            return false
        }

        @inline(__always)
        func edgeHit(_ pa: CGPoint, _ pb: CGPoint) -> Bool {
            let segMinX = min(pa.x, pb.x)
            let segMaxX = max(pa.x, pb.x)
            if segMaxX < eMinX || segMinX > eMaxX { return false }
            let segMinY = min(pa.y, pb.y)
            let segMaxY = max(pa.y, pb.y)
            if segMaxY < eMinY || segMinY > eMaxY { return false }
            for seg in eraserSegments {
                if segMaxX < seg.minX || segMinX > seg.maxX || segMaxY < seg.minY || segMinY > seg.maxY { continue }
                if segmentSegmentDistanceSquared(pa, pb, seg.a, seg.b) < radiusSq {
                    return true
                }
            }
            return false
        }

        func strokeHit(_ pen: Stroke) -> Bool {
            guard strokeBounds(pen).intersects(eraserBounds) else { return false }
            if pen.points.count == 1 {
                return pointHit(pen.points[0])
            }
            for i in 0..<(pen.points.count - 1) {
                if edgeHit(pen.points[i], pen.points[i + 1]) {
                    return true
                }
            }
            return false
        }

        if mode == .full {
            var kept: [Stroke] = []
            kept.reserveCapacity(strokes.count)
            for (idx, pen) in strokes.enumerated() {
                if let candidates = candidateIndices, !candidates.contains(idx) {
                    kept.append(pen)
                    continue
                }
                if pen.isEraser || !isTargeted(pen) || !strokeHit(pen) {
                    kept.append(pen)
                }
            }
            return kept
        }

        var result: [Stroke] = []
        result.reserveCapacity(strokes.count)
        for (idx, pen) in strokes.enumerated() {
            if let candidates = candidateIndices, !candidates.contains(idx) {
                result.append(pen)
                continue
            }
            if pen.isEraser || !isTargeted(pen) || !strokeBounds(pen).intersects(eraserBounds) {
                result.append(pen)
                continue
            }

            var segment: [CGPoint] = []
            var producedPieces: [Stroke] = []
            var anyErased = false
            for i in 0..<pen.points.count {
                let pp = pen.points[i]
                let erasedPoint = pointHit(pp)
                let erasedEdge: Bool
                if i > 0 && !erasedPoint && !segment.isEmpty {
                    erasedEdge = edgeHit(pen.points[i - 1], pp)
                } else {
                    erasedEdge = false
                }

                if erasedPoint || erasedEdge {
                    anyErased = true
                    if segment.count >= 2 {
                        producedPieces.append(Stroke(
                            points: segment,
                            codableColor: pen.color,
                            lineWidth: pen.lineWidth,
                            isEraser: false,
                            presetIndex: pen.presetIndex,
                            isCatmullRom: pen.isCatmullRom,
                            isSharpie: pen.isSharpie,
                            isHighlighter: pen.isHighlighter,
                            zOrder: pen.zOrder
                        ))
                    }
                    segment = erasedPoint ? [] : [pp]
                } else {
                    segment.append(pp)
                }
            }
            if !anyErased {
                // Keep untouched strokes intact (preserves original UUID & StrokePathCache hit)
                result.append(pen)
                continue
            }
            result.append(contentsOf: producedPieces)
            if segment.count >= 2 {
                result.append(Stroke(
                    points: segment,
                    codableColor: pen.color,
                    lineWidth: pen.lineWidth,
                    isEraser: false,
                    presetIndex: pen.presetIndex,
                    isCatmullRom: pen.isCatmullRom,
                    isSharpie: pen.isSharpie,
                    isHighlighter: pen.isHighlighter,
                    zOrder: pen.zOrder
                ))
            }
        }
        return result
    }

    // MARK: - Image Resizing

    static func resizedRect(start: CGRect, corner: Int, offset: CGSize, minSize: CGFloat = 10) -> CGRect? {
        guard start.width > 0, start.height > 0,
              start.width.isFinite, start.height.isFinite,
              offset.width.isFinite, offset.height.isFinite else { return nil }

        let aspect = start.width / start.height
        let dragX = abs(offset.width) >= abs(offset.height)
        var newRect = start

        switch corner {
        case 0:
            if dragX {
                let newW = max(minSize, start.width - offset.width)
                let newH = newW / aspect
                newRect = CGRect(x: start.maxX - newW, y: start.maxY - newH, width: newW, height: newH)
            } else {
                let newH = max(minSize, start.height - offset.height)
                let newW = newH * aspect
                newRect = CGRect(x: start.maxX - newW, y: start.maxY - newH, width: newW, height: newH)
            }
        case 1:
            if dragX {
                let newW = max(minSize, start.width + offset.width)
                let newH = newW / aspect
                newRect = CGRect(x: start.minX, y: start.maxY - newH, width: newW, height: newH)
            } else {
                let newH = max(minSize, start.height - offset.height)
                let newW = newH * aspect
                newRect = CGRect(x: start.minX, y: start.maxY - newH, width: newW, height: newH)
            }
        case 2:
            if dragX {
                let newW = max(minSize, start.width + offset.width)
                let newH = newW / aspect
                newRect = CGRect(x: start.minX, y: start.minY, width: newW, height: newH)
            } else {
                let newH = max(minSize, start.height + offset.height)
                let newW = newH * aspect
                newRect = CGRect(x: start.minX, y: start.minY, width: newW, height: newH)
            }
        case 3:
            if dragX {
                let newW = max(minSize, start.width - offset.width)
                let newH = newW / aspect
                newRect = CGRect(x: start.maxX - newW, y: start.minY, width: newW, height: newH)
            } else {
                let newH = max(minSize, start.height + offset.height)
                let newW = newH * aspect
                newRect = CGRect(x: start.maxX - newW, y: start.minY, width: newW, height: newH)
            }
        default:
            return nil
        }

        guard newRect.width >= minSize, newRect.height >= minSize,
              newRect.origin.x.isFinite, newRect.origin.y.isFinite else { return nil }
        return newRect
    }

    /// Free-aspect corner resize for 2D shapes (optionally constraining to square when `lockAspect` is true).
    static func resizedFreeRect(
        start: CGRect,
        corner: Int,
        offset: CGSize,
        minSize: CGFloat = 10,
        lockAspect: Bool = false
    ) -> CGRect? {
        if lockAspect {
            return resizedRect(start: start, corner: corner, offset: offset, minSize: minSize)
        }
        guard start.width.isFinite, start.height.isFinite,
              offset.width.isFinite, offset.height.isFinite else { return nil }
        var minX = start.minX, maxX = start.maxX
        var minY = start.minY, maxY = start.maxY
        switch corner {
        case 0: minX = min(maxX - minSize, start.minX + offset.width); minY = min(maxY - minSize, start.minY + offset.height)
        case 1: maxX = max(minX + minSize, start.maxX + offset.width); minY = min(maxY - minSize, start.minY + offset.height)
        case 2: maxX = max(minX + minSize, start.maxX + offset.width); maxY = max(minY + minSize, start.maxY + offset.height)
        case 3: minX = min(maxX - minSize, start.minX + offset.width); maxY = max(minY + minSize, start.maxY + offset.height)
        default: return nil
        }
        return CGRect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }

    /// Constrains a shape drag endpoint when Shift is held:
    /// - For lines/arrows: snaps angle to nearest 45° increment.
    /// - For 2D shapes: constrains bounding box to a square (1:1 aspect ratio).
    static func constrainShapeEnd(start: CGPoint, end: CGPoint, kind: ShapeKind) -> CGPoint {
        let dx = end.x - start.x
        let dy = end.y - start.y
        if kind.isLineLike {
            let len = hypot(dx, dy)
            guard len > 0.001 else { return end }
            let angle = atan2(dy, dx)
            let snapped = (angle / (.pi / 4)).rounded() * (.pi / 4)
            return CGPoint(x: start.x + cos(snapped) * len, y: start.y + sin(snapped) * len)
        }
        let side = max(abs(dx), abs(dy))
        return CGPoint(
            x: start.x + (dx >= 0 ? side : -side),
            y: start.y + (dy >= 0 ? side : -side)
        )
    }

    // MARK: - Rotation Helpers

    /// Normalizes an angle in radians to the half-open interval `(-π, π]`.
    static func normalizeAngle(_ radians: CGFloat) -> CGFloat {
        var a = radians.truncatingRemainder(dividingBy: 2 * .pi)
        if a <= -.pi { a += 2 * .pi }
        if a > .pi { a -= 2 * .pi }
        if abs(a) < 1e-6 { return 0 }
        return a
    }

    /// Rotates a point around `pivot` by `radians` (clockwise in y-down coordinates).
    static func rotatePoint(_ point: CGPoint, around pivot: CGPoint, by radians: CGFloat) -> CGPoint {
        guard radians != 0 else { return point }
        let dx = point.x - pivot.x
        let dy = point.y - pivot.y
        let cosA = cos(radians)
        let sinA = sin(radians)
        return CGPoint(
            x: pivot.x + dx * cosA - dy * sinA,
            y: pivot.y + dx * sinA + dy * cosA
        )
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
        let normalized = normalizeAngle(radians)
        if snapToStep, stepRadians > 0 {
            let stepped = (normalized / stepRadians).rounded() * stepRadians
            return (normalizeAngle(stepped), true)
        }
        let cardinals: [CGFloat] = [-.pi, -.pi / 2, 0, .pi / 2, .pi]
        for c in cardinals {
            if abs(normalized - c) <= cardinalThreshold {
                return (normalizeAngle(c), true)
            }
        }
        return (normalized, false)
    }

    // MARK: - Shape Recognition (Draw & Hold)

    /// Recognizes a hand-drawn straight line, circle/ellipse, or rectangle from raw stroke points.
    /// Returns snapped points if a clean geometric match is found, or `nil` otherwise.
    static func recognizeShape(from points: [CGPoint]) -> [CGPoint]? {
        guard points.count >= 6, let first = points.first, let last = points.last else { return nil }

        var minX = first.x, maxX = first.x, minY = first.y, maxY = first.y
        var totalLength: CGFloat = 0
        for i in 1..<points.count {
            let p = points[i]
            if p.x < minX { minX = p.x }
            if p.x > maxX { maxX = p.x }
            if p.y < minY { minY = p.y }
            if p.y > maxY { maxY = p.y }
            totalLength += hypot(p.x - points[i - 1].x, p.y - points[i - 1].y)
        }
        let width = maxX - minX
        let height = maxY - minY
        let diag = hypot(width, height)
        guard diag >= 28, totalLength >= 28 else { return nil }

        let endDist = hypot(last.x - first.x, last.y - first.y)

        // 1. Straight line check
        if endDist >= 28 && totalLength <= endDist * 1.18 {
            let ldx = last.x - first.x
            let ldy = last.y - first.y
            let lenSq = max(ldx * ldx + ldy * ldy, 1e-6)
            var maxDev: CGFloat = 0
            for p in points {
                let t = min(max(((p.x - first.x) * ldx + (p.y - first.y) * ldy) / lenSq, 0), 1)
                let projX = first.x + t * ldx
                let projY = first.y + t * ldy
                let d = hypot(p.x - projX, p.y - projY)
                if d > maxDev { maxDev = d }
            }
            if maxDev / endDist < 0.085 {
                let steps = 16
                return (0...steps).map { i in
                    let t = CGFloat(i) / CGFloat(steps)
                    return CGPoint(x: first.x + (last.x - first.x) * t, y: first.y + (last.y - first.y) * t)
                }
            }
        }

        // Closed shape threshold: start and end reasonably close
        let isClosed = endDist <= max(36, diag * 0.28)
        guard isClosed, width >= 18, height >= 18 else { return nil }

        // 2. Circle / Ellipse check
        let cx = (minX + maxX) / 2
        let cy = (minY + maxY) / 2
        let rx = width / 2
        let ry = height / 2
        var radialErrSum: CGFloat = 0
        for p in points {
            let nx = (p.x - cx) / rx
            let ny = (p.y - cy) / ry
            radialErrSum += abs(hypot(nx, ny) - 1.0)
        }
        if radialErrSum / CGFloat(points.count) < 0.14 {
            let aspect = rx / ry
            let (finalRx, finalRy): (CGFloat, CGFloat) = (aspect > 0.85 && aspect < 1.18)
                ? ((rx + ry) / 2, (rx + ry) / 2)
                : (rx, ry)
            let segments = 64
            return (0...segments).map { i in
                let angle = (CGFloat(i) / CGFloat(segments)) * .pi * 2
                return CGPoint(x: cx + cos(angle) * finalRx, y: cy + sin(angle) * finalRy)
            }
        }

        // 3. Axis-aligned Rectangle check
        var edgeErrSum: CGFloat = 0
        for p in points {
            let dMin = min(min(abs(p.x - minX), abs(p.x - maxX)), min(abs(p.y - minY), abs(p.y - maxY)))
            edgeErrSum += dMin
        }
        let perimeter = 2 * (width + height)
        if (edgeErrSum / CGFloat(points.count)) / diag < 0.085 && totalLength >= perimeter * 0.78 && totalLength <= perimeter * 1.35 {
            let corners = [
                CGPoint(x: minX, y: minY),
                CGPoint(x: maxX, y: minY),
                CGPoint(x: maxX, y: maxY),
                CGPoint(x: minX, y: maxY),
                CGPoint(x: minX, y: minY),
            ]
            var dense: [CGPoint] = []
            let stepsPerEdge = 8
            for e in 0..<4 {
                let a = corners[e], b = corners[e + 1]
                for s in 0..<stepsPerEdge {
                    let t = CGFloat(s) / CGFloat(stepsPerEdge)
                    dense.append(CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t))
                }
            }
            dense.append(corners[0])
            return dense
        }

        return nil
    }
}
