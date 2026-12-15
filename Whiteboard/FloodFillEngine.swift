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

    init(
        id: UUID = UUID(),
        contours: [[CGPoint]],
        color: Color,
        opacity: Double = 1.0,
        presetIndex: Int = -1,
        zOrder: Int? = nil
    ) {
        self.id = id
        self.contours = contours
        self.color = CodableColor(color)
        self.opacity = opacity
        self.presetIndex = presetIndex
        self.zOrder = zOrder
    }

    init(
        id: UUID = UUID(),
        contours: [[CGPoint]],
        codableColor: CodableColor,
        opacity: Double = 1.0,
        presetIndex: Int = -1,
        zOrder: Int? = nil
    ) {
        self.id = id
        self.contours = contours
        self.color = codableColor
        self.opacity = opacity
        self.presetIndex = presetIndex
        self.zOrder = zOrder
    }

    enum CodingKeys: String, CodingKey {
        case id, contours, color, opacity, presetIndex, zOrder
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(UUID.self, forKey: .id)) ?? UUID()
        contours = try c.decode([[CGPoint]].self, forKey: .contours)
        color = try c.decode(CodableColor.self, forKey: .color)
        opacity = try c.decodeIfPresent(Double.self, forKey: .opacity) ?? 1.0
        presetIndex = try c.decodeIfPresent(Int.self, forKey: .presetIndex) ?? -1
        zOrder = try c.decodeIfPresent(Int.self, forKey: .zOrder)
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

    /// Maximum raster dimension (pixels) along either axis to guarantee <15ms runtime.
    private static let maxGridDimension: CGFloat = 1024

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
            gatherLocal(in: searchRect)
        }

        guard !unionBounds.isNull, unionBounds.contains(tapPoint) else { return nil }

        // Add margin around unionBounds so the outer border is guaranteed empty (bleed detector).
        let margin: CGFloat = max(12, gapTolerance * 2 + 6)
        let region = unionBounds.insetBy(dx: -margin, dy: -margin)
        guard region.width > 2, region.height > 2 else { return nil }

        // Pick grid resolution: prefer 2.0 px/pt for crisp contours, capped at maxGridDimension.
        let maxDim = max(region.width, region.height)
        let gridScale = min(2.0, maxGridDimension / maxDim)
        let w = Int((region.width * gridScale).rounded(.up))
        let h = Int((region.height * gridScale).rounded(.up))
        guard w >= 4, h >= 4 else { return nil }

        // 1. Rasterize barrier strokes into a 1-byte-per-pixel grayscale buffer.
        var barrier = [UInt8](repeating: 0, count: w * h)
        let rasterOK = barrier.withUnsafeMutableBytes { rawBuf -> Bool in
            guard let ptr = rawBuf.baseAddress,
                  let ctx = CGContext(
                      data: ptr,
                      width: w,
                      height: h,
                      bitsPerComponent: 8,
                      bytesPerRow: w,
                      space: CGColorSpaceCreateDeviceGray(),
                      bitmapInfo: CGImageAlphaInfo.none.rawValue
                  ) else { return false }

            // Map canvas (y-down) to buffer (row 0 = region.minY)
            ctx.translateBy(x: -region.minX * gridScale, y: CGFloat(h) + region.minY * gridScale)
            ctx.scaleBy(x: gridScale, y: -gridScale)
            ctx.setStrokeColor(gray: 1.0, alpha: 1.0)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)

            let extraWidth = max(0, gapTolerance) * 2
            for s in localStrokes {
                guard let path = GeometryEngine.makeCGPath(for: s) else { continue }
                ctx.setLineWidth(max(s.lineWidth + extraWidth, 1.5 / gridScale))
                ctx.addPath(path)
                ctx.strokePath()
            }
            for sh in localShapes {
                let path = sh.makeCGPath()
                ctx.setLineWidth(max(sh.lineWidth + extraWidth, 1.5 / gridScale))
                ctx.addPath(path)
                ctx.strokePath()
            }
            return true
        }
        guard rasterOK else { return nil }

        // 2. Locate seed pixel (nudge slightly if tap landed directly on a stroke pixel).
        let rawSeedX = Int(((tapPoint.x - region.minX) * gridScale).rounded())
        let rawSeedY = Int(((tapPoint.y - region.minY) * gridScale).rounded())
        guard let (seedX, seedY) = findOpenSeed(near: (rawSeedX, rawSeedY), barrier: barrier, width: w, height: h) else {
            return nil
        }

        // 3. Scanline flood fill — aborts immediately if fill reaches the outer boundary (bleed guard).
        var filled = [UInt8](repeating: 0, count: w * h)
        var minFX = seedX, maxFX = seedX, minFY = seedY, maxFY = seedY

        // Stack of (x, y) seed points for scanline spans
        var stack: [(Int, Int)] = [(seedX, seedY)]
        stack.reserveCapacity(1024)

        @inline(__always)
        func isOpen(_ x: Int, _ y: Int) -> Bool {
            let idx = y * w + x
            return filled[idx] == 0 && barrier[idx] < 64
        }

        while let (sx, sy) = stack.popLast() {
            if !isOpen(sx, sy) { continue }

            // Expand left
            var lx = sx
            while lx > 0 && isOpen(lx - 1, sy) { lx -= 1 }
            // Expand right
            var rx = sx
            while rx < w - 1 && isOpen(rx + 1, sy) { rx += 1 }

            // Bleed check: if the span touches any edge of the raster region, shape is open -> abort!
            if lx == 0 || rx == w - 1 || sy == 0 || sy == h - 1 {
                return nil
            }

            let rowOffset = sy * w
            for x in lx...rx {
                filled[rowOffset + x] = 1
            }
            if lx < minFX { minFX = lx }
            if rx > maxFX { maxFX = rx }
            if sy < minFY { minFY = sy }
            if sy > maxFY { maxFY = sy }

            // Queue spans on row above and row below (avoiding per-span array literal allocation)
            @inline(__always)
            func enqueueRow(_ ny: Int) {
                var inSpan = false
                for x in lx...rx {
                    if isOpen(x, ny) {
                        if !inSpan {
                            stack.append((x, ny))
                            inSpan = true
                        }
                    } else {
                        inSpan = false
                    }
                }
            }
            enqueueRow(sy - 1)
            enqueueRow(sy + 1)
        }

        // 4. Expand filled mask slightly under the stroke centerline so there is zero halo.
        let expandRadius = min(max(Int(((gapTolerance + 1.0) * gridScale).rounded(.up)), 1), 24)
        let cropMinX = max(0, minFX - expandRadius - 1)
        let cropMaxX = min(w - 1, maxFX + expandRadius + 1)
        let cropMinY = max(0, minFY - expandRadius - 1)
        let cropMaxY = min(h - 1, maxFY + expandRadius + 1)
        let cw = cropMaxX - cropMinX + 1
        let ch = cropMaxY - cropMinY + 1
        guard cw >= 3, ch >= 3 else { return nil }

        // Copy tight crop into a 1px zero-padded grid and apply fast separable dilation
        let pw = cw + 2
        let ph = ch + 2
        var mask = [UInt8](repeating: 0, count: pw * ph)
        for y in 0..<ch {
            let srcRow = (cropMinY + y) * w + cropMinX
            let dstRow = (y + 1) * pw + 1
            for x in 0..<cw {
                mask[dstRow + x] = filled[srcRow + x]
            }
        }

        if expandRadius > 0 {
            mask = dilateSeparable(mask, width: pw, height: ph, radius: expandRadius)
        }

        // 5. Trace closed vector contours (outer boundary + any interior holes).
        let gridLoops = traceContours(mask: mask, width: pw, height: ph)
        guard !gridLoops.isEmpty else { return nil }

        // 6. Map grid coordinates back to canvas space, smooth corners lightly, and simplify via RDP.
        let originX = region.minX + CGFloat(cropMinX - 1) / gridScale
        let originY = region.minY + CGFloat(cropMinY - 1) / gridScale
        let invScale = 1.0 / gridScale

        var contours: [[CGPoint]] = []
        contours.reserveCapacity(gridLoops.count)
        for loop in gridLoops {
            var pts = loop.map { gp in
                CGPoint(x: originX + CGFloat(gp.x) * invScale, y: originY + CGFloat(gp.y) * invScale)
            }
            if pts.count >= 4 {
                // Limit Chaikin corner-cutting to half a raster pixel so diagonal pixel
                // staircases are smoothed without chamfering sharp corners on long straight edges.
                pts = chaikinClosed(pts, maxInset: 0.5 * invScale)
            }
            // Simplify closed polygon (append first point so RDP preserves closure, then drop duplicate)
            if pts.count > 4 {
                var closed = pts
                closed.append(pts[0])
                var simplified = GeometryEngine.simplifyRDP(closed, tolerance: max(0.45, 0.7 * invScale))
                if simplified.count > 1, simplified.last == simplified.first {
                    simplified.removeLast()
                }
                pts = simplified
            }
            if let cb = clipBounds {
                pts = pts.map { p in
                    CGPoint(
                        x: min(max(p.x, cb.minX), cb.maxX),
                        y: min(max(p.y, cb.minY), cb.maxY)
                    )
                }
            }
            if pts.count >= 3 {
                contours.append(pts)
            }
        }

        return contours.isEmpty ? nil : contours
    }

    /// Subtracts `cut` from `existing` (`existing \ cut`) in Replace fill mode so that
    /// re-coloring an overlapping sub-region replaces only the overlap without losing
    /// the rest of `existing` and without translucent color double-blending.
    /// Returns `nil` when `existing` is completely covered by `cut`.
    static func subtractFill(_ existing: FillShape, removing cut: FillShape) -> [[CGPoint]]? {
        let oldBox = existing.boundingBox()
        let cutBox = cut.boundingBox()
        guard !oldBox.isNull, !cutBox.isNull, oldBox.intersects(cutBox) else {
            return existing.contours
        }

        let region = oldBox.insetBy(dx: -4, dy: -4)
        let maxDim = max(region.width, region.height)
        guard maxDim > 0.5 else { return nil }

        let gridScale = min(2.0, 640.0 / maxDim)
        let w = max(4, Int(ceil(region.width * gridScale)))
        let h = max(4, Int(ceil(region.height * gridScale)))

        var buf = [UInt8](repeating: 0, count: w * h)
        let ok = buf.withUnsafeMutableBytes { rawBuf -> Bool in
            guard let ptr = rawBuf.baseAddress,
                  let ctx = CGContext(
                      data: ptr,
                      width: w,
                      height: h,
                      bitsPerComponent: 8,
                      bytesPerRow: w,
                      space: CGColorSpaceCreateDeviceGray(),
                      bitmapInfo: CGImageAlphaInfo.none.rawValue
                  ) else { return false }

            ctx.setAllowsAntialiasing(false)
            ctx.translateBy(x: -region.minX * gridScale, y: CGFloat(h) + region.minY * gridScale)
            ctx.scaleBy(x: gridScale, y: -gridScale)

            ctx.setFillColor(gray: 1.0, alpha: 1.0)
            ctx.addPath(existing.makeCGPath())
            ctx.fillPath(using: .evenOdd)

            ctx.setFillColor(gray: 0.0, alpha: 1.0)
            ctx.addPath(cut.makeCGPath())
            ctx.fillPath(using: .evenOdd)
            return true
        }
        guard ok else { return existing.contours }

        let pw = w + 2
        let ph = h + 2
        var mask = [UInt8](repeating: 0, count: pw * ph)
        var remainingPixels = 0
        for y in 0..<h {
            let srcRow = y * w
            let dstRow = (y + 1) * pw + 1
            for x in 0..<w {
                if buf[srcRow + x] >= 128 {
                    mask[dstRow + x] = 1
                    remainingPixels += 1
                }
            }
        }
        guard remainingPixels >= 4 else { return nil }

        let gridLoops = traceContours(mask: mask, width: pw, height: ph)
        guard !gridLoops.isEmpty else { return nil }

        let invScale = 1.0 / gridScale
        let originX = region.minX - invScale
        let originY = region.minY - invScale
        var contours: [[CGPoint]] = []
        contours.reserveCapacity(gridLoops.count)
        for loop in gridLoops {
            var pts = loop.map { gp in
                CGPoint(x: originX + CGFloat(gp.x) * invScale, y: originY + CGFloat(gp.y) * invScale)
            }
            if pts.count >= 4 {
                pts = chaikinClosed(pts, maxInset: 0.5 * invScale)
            }
            if pts.count > 4 {
                var closed = pts
                closed.append(pts[0])
                var simplified = GeometryEngine.simplifyRDP(closed, tolerance: max(0.45, 0.7 * invScale))
                if simplified.count > 1, simplified.last == simplified.first {
                    simplified.removeLast()
                }
                pts = simplified
            }
            if pts.count >= 3 {
                contours.append(pts)
            }
        }
        return contours.isEmpty ? nil : contours
    }

    // MARK: - Helpers

    private static func findOpenSeed(
        near seed: (Int, Int),
        barrier: [UInt8],
        width w: Int,
        height h: Int
    ) -> (Int, Int)? {
        let (sx, sy) = seed
        if sx > 0, sx < w - 1, sy > 0, sy < h - 1, barrier[sy * w + sx] < 64 {
            return (sx, sy)
        }
        for r in 1...4 {
            for dy in -r...r {
                for dx in -r...r where abs(dx) == r || abs(dy) == r {
                    let nx = sx + dx, ny = sy + dy
                    if nx > 0, nx < w - 1, ny > 0, ny < h - 1, barrier[ny * w + nx] < 64 {
                        return (nx, ny)
                    }
                }
            }
        }
        return nil
    }

    /// Fast O(w * h) two-pass separable dilation (preserves 1px zero border).
    private static func dilateSeparable(_ src: [UInt8], width w: Int, height h: Int, radius r: Int) -> [UInt8] {
        var horiz = [UInt8](repeating: 0, count: w * h)
        for y in 1..<(h - 1) {
            let row = y * w
            var count = 0
            for x in 1..<min(w - 1, 1 + r) { count += Int(src[row + x]) }
            for x in 1..<(w - 1) {
                let addX = x + r
                if addX < w - 1 { count += Int(src[row + addX]) }
                let remX = x - r - 1
                if remX >= 1 { count -= Int(src[row + remX]) }
                if count > 0 { horiz[row + x] = 1 }
            }
        }

        var dst = [UInt8](repeating: 0, count: w * h)
        for x in 1..<(w - 1) {
            var count = 0
            for y in 1..<min(h - 1, 1 + r) { count += Int(horiz[y * w + x]) }
            for y in 1..<(h - 1) {
                let addY = y + r
                if addY < h - 1 { count += Int(horiz[addY * w + x]) }
                let remY = y - r - 1
                if remY >= 1 { count -= Int(horiz[remY * w + x]) }
                if count > 0 { dst[y * w + x] = 1 }
            }
        }
        return dst
    }

    private struct GridPoint: Hashable {
        let x: Int
        let y: Int
    }

    /// Traces all closed boundary loops (outer + holes) of a 1px-padded binary mask
    /// using a flat 4-bit directed-edge bitmask array (bits 0..3 = E/S/W/N) — eliminating
    /// per-vertex dictionary/array heap allocations while preserving saddle right-turn
    /// winding and even-odd interior hole loops.
    private static func traceContours(mask: [UInt8], width w: Int, height h: Int) -> [[GridPoint]] {
        // Vertex grid has dimensions (w + 1) x (h + 1).
        // Direction bits in clockwise y-down order:
        //   0: East  (+1,  0) -> bit 1 << 0
        //   1: South ( 0, +1) -> bit 1 << 1
        //   2: West  (-1,  0) -> bit 1 << 2
        //   3: North ( 0, -1) -> bit 1 << 3
        // Right turn in y-down coords for direction `d` is `(d + 1) & 3`.
        let stride = w + 1
        let totalVerts = stride * (h + 1)
        var edges = [UInt8](repeating: 0, count: totalVerts)
        var minVertIdx = totalVerts
        var maxVertIdx = -1

        for y in 1..<(h - 1) {
            let row = y * w
            let vRow = y * stride
            let vNextRow = vRow + stride
            for x in 1..<(w - 1) where mask[row + x] != 0 {
                if mask[(y - 1) * w + x] == 0 {
                    let vi = vRow + x
                    edges[vi] |= 1 << 0 // East: (x, y) -> (x + 1, y)
                    if vi < minVertIdx { minVertIdx = vi }
                    if vi > maxVertIdx { maxVertIdx = vi }
                }
                if mask[row + (x + 1)] == 0 {
                    let vi = vRow + x + 1
                    edges[vi] |= 1 << 1 // South: (x + 1, y) -> (x + 1, y + 1)
                    if vi < minVertIdx { minVertIdx = vi }
                    if vi > maxVertIdx { maxVertIdx = vi }
                }
                if mask[(y + 1) * w + x] == 0 {
                    let vi = vNextRow + x + 1
                    edges[vi] |= 1 << 2 // West: (x + 1, y + 1) -> (x, y + 1)
                    if vi < minVertIdx { minVertIdx = vi }
                    if vi > maxVertIdx { maxVertIdx = vi }
                }
                if mask[row + (x - 1)] == 0 {
                    let vi = vNextRow + x
                    edges[vi] |= 1 << 3 // North: (x, y + 1) -> (x, y)
                    if vi < minVertIdx { minVertIdx = vi }
                    if vi > maxVertIdx { maxVertIdx = vi }
                }
            }
        }

        guard minVertIdx <= maxVertIdx else { return [] }

        var loops: [[GridPoint]] = []
        var scanIdx = minVertIdx

        while scanIdx <= maxVertIdx {
            if edges[scanIdx] == 0 {
                scanIdx += 1
                continue
            }

            let startIdx = scanIdx
            let startX = startIdx % stride
            let startY = startIdx / stride
            var loop: [GridPoint] = [GridPoint(x: startX, y: startY)]
            var currIdx = startIdx
            var currX = startX
            var currY = startY
            var prevDir = -1

            while true {
                let bits = edges[currIdx]
                if bits == 0 { break }

                let dir: Int
                if (bits & (bits - 1)) == 0 || prevDir < 0 {
                    dir = bits.trailingZeroBitCount
                } else {
                    // Saddle vertex: prefer turning right in y-down coords so loops never cross.
                    let rightDir = (prevDir + 1) & 3
                    if (bits & (UInt8(1) << rightDir)) != 0 {
                        dir = rightDir
                    } else {
                        dir = bits.trailingZeroBitCount
                    }
                }
                edges[currIdx] = bits & ~(UInt8(1) << dir)

                let nextIdx: Int
                let nextX: Int
                let nextY: Int
                switch dir {
                case 0:
                    nextIdx = currIdx + 1
                    nextX = currX + 1
                    nextY = currY
                case 1:
                    nextIdx = currIdx + stride
                    nextX = currX
                    nextY = currY + 1
                case 2:
                    nextIdx = currIdx - 1
                    nextX = currX - 1
                    nextY = currY
                default:
                    nextIdx = currIdx - stride
                    nextX = currX
                    nextY = currY - 1
                }

                if nextIdx == startIdx { break }

                let nextPt = GridPoint(x: nextX, y: nextY)
                // Collapse collinear grid vertices on the fly (cardinal step == previous direction)
                if loop.count >= 2 && dir == prevDir {
                    loop[loop.count - 1] = nextPt
                } else {
                    loop.append(nextPt)
                }

                prevDir = dir
                currIdx = nextIdx
                currX = nextX
                currY = nextY
            }

            if loop.count >= 3 {
                loops.append(loop)
            }
        }
        return loops
    }

    /// One pass of distance-capped Chaikin corner-cutting on a closed polygon to soften
    /// 1-pixel staircase steps into smooth curves without truncating true corners on long edges.
    private static func chaikinClosed(_ pts: [CGPoint], maxInset: CGFloat) -> [CGPoint] {
        let n = pts.count
        guard n >= 3 else { return pts }
        var out: [CGPoint] = []
        out.reserveCapacity(n * 2)
        for i in 0..<n {
            let p0 = pts[i]
            let p1 = pts[(i + 1) % n]
            let dx = p1.x - p0.x
            let dy = p1.y - p0.y
            let len = hypot(dx, dy)
            guard len > 1e-6 else {
                out.append(p0)
                continue
            }
            let t = min(0.25, maxInset / len)
            out.append(CGPoint(x: p0.x + dx * t, y: p0.y + dy * t))
            out.append(CGPoint(x: p1.x - dx * t, y: p1.y - dy * t))
        }
        return out
    }
}
