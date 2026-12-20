import CoreGraphics
import Foundation
import TissueCore

// MARK: - Transfer DTOs (matches Rust `wb_codec::WbDocument` camelCase JSON schema)

nonisolated struct RustWbStrokeMeta: Codable {
    let id: String
    let presetIndex: Int32
    let isEraser: Bool
    let isCatmullRom: Bool
    let isSharpie: Bool
    let isHighlighter: Bool
    let pointCount: Int
    let zOrder: Int32?
    let groupId: String?
}

nonisolated struct RustWbImageMeta: Codable {
    let id: String
    let blobIndex: UInt32?
    let hasBorder: Bool
    let blurEdges: Bool
    let caption: String
    let zOrder: Int32?
}

nonisolated struct RustWbFillMeta: Codable {
    let id: String
    let presetIndex: Int32
    let contourPointCounts: [Int]
    let zOrder: Int32?
    let groupId: String?
}

nonisolated struct RustWbSceneMeta: Codable {
    let id: String
    let name: String
}

nonisolated struct RustWbShapeBinding: Codable {
    let shapeId: String
    let anchor: UInt8
}

nonisolated struct RustWbShapeMeta: Codable {
    let id: String
    let kind: UInt8
    let presetIndex: Int32
    let isFilled: Bool
    let startBinding: RustWbShapeBinding?
    let endBinding: RustWbShapeBinding?
    let connectorStyle: UInt8
    let startArrowHead: UInt8
    let endArrowHead: UInt8
    let dashStyle: UInt8
    let label: String
    let zOrder: Int32?
    let groupId: String?
}

nonisolated struct RustWbTextLabelMeta: Codable {
    let id: String
    let text: String
    let presetIndex: Int32
    let isBold: Bool
    let zOrder: Int32?
}

nonisolated struct RustWbPdfMeta: Codable {
    let pdfBlobIndex: UInt32?
    let scrollMode: UInt8
    let appearanceMode: UInt8
    let pageCount: Int
    let extrasJson: String?
}

nonisolated struct RustWbMetaDoc: Codable {
    let strokes: [RustWbStrokeMeta]
    let images: [RustWbImageMeta]
    let fills: [RustWbFillMeta]
    let scenes: [RustWbSceneMeta]
    let shapes: [RustWbShapeMeta]
    let textLabels: [RustWbTextLabelMeta]
    let pdfDocument: RustWbPdfMeta?
    let markdownJson: String?
}

// MARK: - Spatial Hash Grid Wrapper

nonisolated final class RustSpatialHashGrid: @unchecked Sendable {
    private let raw: OpaquePointer
    private let lock = NSLock()

    init(cellSize: CGFloat) {
        self.raw = tc_spatial_grid_new(Double(cellSize))
    }

    deinit {
        tc_spatial_grid_free(raw)
    }

    fileprivate func withRawPointer<R>(_ body: (OpaquePointer) -> R) -> R {
        lock.lock()
        defer { lock.unlock() }
        return body(raw)
    }

    func invalidate() {
        lock.lock()
        defer { lock.unlock() }
        tc_spatial_grid_invalidate(raw)
    }

    func rebuild(_ rects: [CGRect]) {
        lock.lock()
        defer { lock.unlock() }
        if rects.isEmpty {
            tc_spatial_grid_rebuild(raw, nil, 0)
            return
        }
        let tcRects = rects.map { TcRect(x: Double($0.origin.x), y: Double($0.origin.y), width: Double($0.size.width), height: Double($0.size.height)) }
        tcRects.withUnsafeBufferPointer { buf in
            tc_spatial_grid_rebuild(raw, buf.baseAddress, buf.count)
        }
    }

    func append(_ rects: [CGRect]) {
        guard !rects.isEmpty else { return }
        let tcRects = rects.map { TcRect(x: Double($0.origin.x), y: Double($0.origin.y), width: Double($0.size.width), height: Double($0.size.height)) }
        lock.lock()
        defer { lock.unlock() }
        tcRects.withUnsafeBufferPointer { buf in
            tc_spatial_grid_append(raw, buf.baseAddress, buf.count)
        }
    }

    func bounds(at index: Int) -> CGRect? {
        guard index >= 0 else { return nil }
        var out = TcRect(x: 0, y: 0, width: 0, height: 0)
        lock.lock()
        let ok = tc_spatial_grid_bounds_at(raw, index, &out)
        lock.unlock()
        guard ok else { return nil }
        return CGRect(x: out.x, y: out.y, width: out.width, height: out.height)
    }

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return tc_spatial_grid_count(raw)
    }

    func queryIndices(in rect: CGRect) -> [Int] {
        guard !rect.isNull, !rect.isEmpty else { return [] }
        let tcRect = TcRect(x: Double(rect.origin.x), y: Double(rect.origin.y), width: Double(rect.size.width), height: Double(rect.size.height))
        lock.lock()
        let buf = tc_spatial_grid_query(raw, tcRect)
        lock.unlock()
        defer { tc_free_u32_buffer(buf) }
        guard let ptr = buf.ptr, buf.len > 0 else { return [] }
        let slice = UnsafeBufferPointer(start: ptr, count: buf.len)
        return slice.map { Int($0) }
    }
}

// MARK: - Bridge Namespace

nonisolated enum TissueCoreBridge {
    @inline(__always)
    private static func toTcPoint(_ p: CGPoint) -> TcPoint {
        TcPoint(x: Double(p.x), y: Double(p.y))
    }

    @inline(__always)
    private static func fromTcPoint(_ p: TcPoint) -> CGPoint {
        CGPoint(x: p.x, y: p.y)
    }

    @inline(__always)
    private static func toTcRect(_ r: CGRect) -> TcRect {
        TcRect(x: Double(r.origin.x), y: Double(r.origin.y), width: Double(r.size.width), height: Double(r.size.height))
    }

    @inline(__always)
    private static func fromTcRect(_ r: TcRect) -> CGRect {
        CGRect(x: r.x, y: r.y, width: r.width, height: r.height)
    }

    private static let isCGPointLayoutCompatibleWithTcPoint: Bool = {
        MemoryLayout<CGPoint>.size == MemoryLayout<TcPoint>.size
            && MemoryLayout<CGPoint>.stride == MemoryLayout<TcPoint>.stride
            && MemoryLayout<CGPoint>.alignment == MemoryLayout<TcPoint>.alignment
            && MemoryLayout<CGPoint>.offset(of: \CGPoint.x) == 0
            && MemoryLayout<CGPoint>.offset(of: \CGPoint.y) == MemoryLayout<TcPoint>.offset(of: \TcPoint.y)
    }()

    @inline(__always)
    private static func withTcPoints<R>(
        _ points: [CGPoint],
        _ body: (UnsafePointer<TcPoint>?, Int) -> R
    ) -> R {
        assert(
            MemoryLayout<CGPoint>.size == MemoryLayout<TcPoint>.size
                && MemoryLayout<CGPoint>.stride == MemoryLayout<TcPoint>.stride
                && MemoryLayout<CGPoint>.offset(of: \CGPoint.x) == 0
        )
        if isCGPointLayoutCompatibleWithTcPoint {
            return points.withUnsafeBufferPointer { cgBuf in
                cgBuf.withMemoryRebound(to: TcPoint.self) { tcBuf in
                    body(tcBuf.baseAddress, tcBuf.count)
                }
            }
        } else {
            let tcPts = points.map(toTcPoint)
            return tcPts.withUnsafeBufferPointer { buf in
                body(buf.baseAddress, buf.count)
            }
        }
    }

    @inline(__always)
    private static func withOptionalGridPointer<R>(
        _ grid: RustSpatialHashGrid?,
        _ body: (OpaquePointer?) -> R
    ) -> R {
        if let grid {
            return grid.withRawPointer { body($0) }
        } else {
            return body(nil)
        }
    }

    private static func extractPoints(_ buf: TcPointBuffer) -> [CGPoint] {
        defer { tc_free_point_buffer(buf) }
        guard let ptr = buf.ptr, buf.len > 0 else { return [] }
        let tcBuf = UnsafeBufferPointer(start: ptr, count: buf.len)
        if isCGPointLayoutCompatibleWithTcPoint {
            return tcBuf.withMemoryRebound(to: CGPoint.self) { Array($0) }
        }
        return tcBuf.map { CGPoint(x: $0.x, y: $0.y) }
    }

    private static func extractContours(_ buf: TcContourBuffer) -> [[CGPoint]] {
        defer { tc_free_contour_buffer(buf) }
        guard let ptsPtr = buf.points_ptr,
              let countsPtr = buf.counts_ptr,
              buf.contour_count > 0 else {
            return []
        }
        let pts = UnsafeBufferPointer(start: ptsPtr, count: buf.points_len)
        let counts = UnsafeBufferPointer(start: countsPtr, count: buf.contour_count)
        var result: [[CGPoint]] = []
        result.reserveCapacity(counts.count)
        var offset = 0
        for rawCount in counts {
            let c = Int(rawCount)
            let end = min(offset + c, pts.count)
            var loop: [CGPoint] = []
            loop.reserveCapacity(end - offset)
            for i in offset..<end {
                loop.append(CGPoint(x: pts[i].x, y: pts[i].y))
            }
            result.append(loop)
            offset = end
        }
        return result
    }

    // MARK: - Geometry

    static func simplifyRDP(_ points: [CGPoint], tolerance: CGFloat) -> [CGPoint] {
        guard !points.isEmpty else { return [] }
        return withTcPoints(points) { ptr, count in
            extractPoints(tc_simplify_rdp(ptr, count, Double(tolerance)))
        }
    }

    static func smoothCatmullRom(_ points: [CGPoint]) -> [CGPoint] {
        guard !points.isEmpty else { return [] }
        return withTcPoints(points) { ptr, count in
            extractPoints(tc_smooth_catmull_rom(ptr, count))
        }
    }

    static func smoothStrokePoints(_ points: [CGPoint], amount: CGFloat) -> [CGPoint] {
        guard !points.isEmpty else { return [] }
        return withTcPoints(points) { ptr, count in
            extractPoints(tc_smooth_stroke_points(ptr, count, Double(amount)))
        }
    }

    static func strokeBounds(_ points: [CGPoint], lineWidth: CGFloat, isSharpie: Bool) -> CGRect {
        guard !points.isEmpty else { return .null }
        var out = TcRect(x: 0, y: 0, width: 0, height: 0)
        let ok = withTcPoints(points) { ptr, count in
            tc_stroke_bounds(ptr, count, Double(lineWidth), isSharpie, &out)
        }
        return ok ? fromTcRect(out) : .null
    }

    static func pointInPolygon(_ point: CGPoint, _ polygon: [CGPoint]) -> Bool {
        guard !polygon.isEmpty else { return false }
        return withTcPoints(polygon) { ptr, count in
            tc_point_in_polygon(toTcPoint(point), ptr, count)
        }
    }

    static func pointSegmentDistanceSquared(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        CGFloat(tc_point_segment_distance_squared(toTcPoint(p), toTcPoint(a), toTcPoint(b)))
    }

    static func segmentSegmentDistanceSquared(_ p1: CGPoint, _ q1: CGPoint, _ p2: CGPoint, _ q2: CGPoint) -> CGFloat {
        CGFloat(tc_segment_segment_distance_squared(toTcPoint(p1), toTcPoint(q1), toTcPoint(p2), toTcPoint(q2)))
    }

    static func constrainShapeEnd(start: CGPoint, end: CGPoint, isLineLike: Bool) -> CGPoint {
        fromTcPoint(tc_constrain_shape_end(toTcPoint(start), toTcPoint(end), isLineLike))
    }

    static func resizedRect(start: CGRect, corner: Int, offset: CGSize, minSize: CGFloat) -> CGRect? {
        var out = TcRect(x: 0, y: 0, width: 0, height: 0)
        let ok = tc_resized_rect(toTcRect(start), Int32(corner), Double(offset.width), Double(offset.height), Double(minSize), &out)
        return ok ? fromTcRect(out) : nil
    }

    static func resizedFreeRect(start: CGRect, corner: Int, offset: CGSize, minSize: CGFloat, lockAspect: Bool) -> CGRect? {
        var out = TcRect(x: 0, y: 0, width: 0, height: 0)
        let ok = tc_resized_free_rect(toTcRect(start), Int32(corner), Double(offset.width), Double(offset.height), Double(minSize), lockAspect, &out)
        return ok ? fromTcRect(out) : nil
    }

    static func normalizeAngle(_ radians: CGFloat) -> CGFloat {
        CGFloat(tc_normalize_angle(Double(radians)))
    }

    static func rotatePoint(_ point: CGPoint, around pivot: CGPoint, by radians: CGFloat) -> CGPoint {
        fromTcPoint(tc_rotate_point(toTcPoint(point), toTcPoint(pivot), Double(radians)))
    }

    static func snapRotationAngle(
        _ radians: CGFloat,
        snapToStep: Bool,
        stepRadians: CGFloat,
        cardinalThreshold: CGFloat
    ) -> (angle: CGFloat, snapped: Bool) {
        var snapped = false
        let a = tc_snap_rotation_angle(Double(radians), snapToStep, Double(stepRadians), Double(cardinalThreshold), &snapped)
        return (CGFloat(a), snapped)
    }

    static func recognizeShape(from points: [CGPoint]) -> [CGPoint]? {
        guard !points.isEmpty else { return nil }
        let pts = withTcPoints(points) { ptr, count in
            extractPoints(tc_recognize_shape(ptr, count))
        }
        return pts.isEmpty ? nil : pts
    }

    static func eraseStrokesOps(
        strokes: [Stroke],
        eraserPoints: [CGPoint],
        eraserLineWidth: CGFloat,
        mode: UInt8,
        target: UInt8,
        grid: RustSpatialHashGrid?
    ) -> [Double]? {
        var totalPts = 0
        for s in strokes { totalPts += s.points.count }
        var flatPts: [CGPoint] = []
        flatPts.reserveCapacity(totalPts)
        var counts: [UInt32] = []
        counts.reserveCapacity(strokes.count)
        var widths: [Double] = []
        widths.reserveCapacity(strokes.count)
        var flags: [UInt8] = []
        flags.reserveCapacity(strokes.count)

        for s in strokes {
            guard let ptCount = UInt32(exactly: s.points.count) else { return nil }
            flatPts.append(contentsOf: s.points)
            counts.append(ptCount)
            widths.append(Double(s.lineWidth))
            var f: UInt8 = 0
            if s.isEraser { f |= 0x01 }
            if s.isSharpie { f |= 0x02 }
            if s.isHighlighter { f |= 0x04 }
            flags.append(f)
        }

        let buf: TcF64Buffer = withTcPoints(flatPts) { ptsPtr, ptsLen in
            counts.withUnsafeBufferPointer { countsBuf in
                widths.withUnsafeBufferPointer { widthsBuf in
                    flags.withUnsafeBufferPointer { flagsBuf in
                        withTcPoints(eraserPoints) { erPtr, erLen in
                            withOptionalGridPointer(grid) { gridPtr in
                                tc_erase_strokes_ops(
                                    ptsPtr,
                                    ptsLen,
                                    countsBuf.baseAddress,
                                    widthsBuf.baseAddress,
                                    flagsBuf.baseAddress,
                                    strokes.count,
                                    erPtr,
                                    erLen,
                                    Double(eraserLineWidth),
                                    mode,
                                    target,
                                    gridPtr
                                )
                            }
                        }
                    }
                }
            }
        }
        defer { tc_free_f64_buffer(buf) }
        guard let ptr = buf.ptr, buf.len > 0 else { return [] }
        return Array(UnsafeBufferPointer(start: ptr, count: buf.len))
    }

    static func eraseFillsKeptIndices(
        fills: [FillShape],
        eraserPoints: [CGPoint],
        eraserLineWidth: CGFloat,
        target: UInt8
    ) -> [Int] {
        guard !fills.isEmpty, !eraserPoints.isEmpty else {
            return Array(0..<fills.count)
        }
        var totalPts = 0
        var totalContours = 0
        for fill in fills {
            totalContours += fill.contours.count
            for loop in fill.contours {
                totalPts += loop.count
            }
        }

        var flatPts: [CGPoint] = []
        flatPts.reserveCapacity(totalPts)
        var contourPtCounts: [UInt32] = []
        contourPtCounts.reserveCapacity(totalContours)
        var fillContourCounts: [UInt32] = []
        fillContourCounts.reserveCapacity(fills.count)

        for fill in fills {
            guard let fillContourCount = UInt32(exactly: fill.contours.count) else {
                return Array(0..<fills.count)
            }
            for loop in fill.contours {
                guard let loopPtCount = UInt32(exactly: loop.count) else {
                    return Array(0..<fills.count)
                }
                flatPts.append(contentsOf: loop)
                contourPtCounts.append(loopPtCount)
            }
            fillContourCounts.append(fillContourCount)
        }

        let buf: TcU32Buffer = withTcPoints(flatPts) { ptsPtr, ptsLen in
            contourPtCounts.withUnsafeBufferPointer { cPtBuf in
                fillContourCounts.withUnsafeBufferPointer { fContourBuf in
                    withTcPoints(eraserPoints) { erPtr, erLen in
                        tc_erase_fills_kept_indices(
                            ptsPtr,
                            ptsLen,
                            cPtBuf.baseAddress,
                            fContourBuf.baseAddress,
                            fills.count,
                            erPtr,
                            erLen,
                            Double(eraserLineWidth),
                            target
                        )
                    }
                }
            }
        }
        defer { tc_free_u32_buffer(buf) }
        guard let ptr = buf.ptr, buf.len > 0 else { return [] }
        return UnsafeBufferPointer(start: ptr, count: buf.len).map { Int($0) }
    }

    // MARK: - Flood Fill

    struct BarrierPoly {
        let mode: UInt8 // 0=polyline, 1=closedPolygon, 2=catmullRomStroke, 3=quadSplineStroke
        let lineWidth: CGFloat
        let points: [CGPoint]
    }

    struct BarrierEll {
        let cx: CGFloat
        let cy: CGFloat
        let rx: CGFloat
        let ry: CGFloat
        let rotation: CGFloat
        let lineWidth: CGFloat
    }

    static func computeFillContours(
        tapPoint: CGPoint,
        region: CGRect,
        gapTolerance: CGFloat,
        clipBounds: CGRect?,
        polylines: [BarrierPoly],
        ellipses: [BarrierEll]
    ) -> [[CGPoint]]? {
        var totalPts = 0
        for p in polylines { totalPts += p.points.count }
        var flatPts: [CGPoint] = []
        flatPts.reserveCapacity(totalPts)
        var counts: [UInt32] = []
        counts.reserveCapacity(polylines.count)
        var widths: [Double] = []
        widths.reserveCapacity(polylines.count)
        var modes: [UInt8] = []
        modes.reserveCapacity(polylines.count)

        for p in polylines {
            guard let ptCount = UInt32(exactly: p.points.count) else { return nil }
            flatPts.append(contentsOf: p.points)
            counts.append(ptCount)
            widths.append(Double(p.lineWidth))
            modes.append(p.mode)
        }

        let tcEllipses = ellipses.map {
            TcBarrierEllipse(
                cx: Double($0.cx),
                cy: Double($0.cy),
                rx: Double($0.rx),
                ry: Double($0.ry),
                rotation: Double($0.rotation),
                line_width: Double($0.lineWidth)
            )
        }
        let hasClip = clipBounds != nil
        let tcClip = clipBounds.map(toTcRect) ?? TcRect(x: 0, y: 0, width: 0, height: 0)

        let resBuf = withTcPoints(flatPts) { ptsPtr, ptsLen in
            counts.withUnsafeBufferPointer { countsBuf in
                widths.withUnsafeBufferPointer { widthsBuf in
                    modes.withUnsafeBufferPointer { modesBuf in
                        tcEllipses.withUnsafeBufferPointer { ellBuf in
                            tc_compute_fill_contours(
                                toTcPoint(tapPoint),
                                toTcRect(region),
                                Double(gapTolerance),
                                hasClip,
                                tcClip,
                                ptsPtr,
                                ptsLen,
                                countsBuf.baseAddress,
                                widthsBuf.baseAddress,
                                modesBuf.baseAddress,
                                polylines.count,
                                ellBuf.baseAddress,
                                ellipses.count
                            )
                        }
                    }
                }
            }
        }
        let contours = extractContours(resBuf)
        return contours.isEmpty ? nil : contours
    }

    static func subtractFillContours(existing: [[CGPoint]], cut: [[CGPoint]]) -> [[CGPoint]]? {
        var ePts: [CGPoint] = []
        var eCounts: [UInt32] = []
        eCounts.reserveCapacity(existing.count)
        for loop in existing {
            guard let loopCount = UInt32(exactly: loop.count) else { return existing }
            ePts.append(contentsOf: loop)
            eCounts.append(loopCount)
        }

        var cPts: [CGPoint] = []
        var cCounts: [UInt32] = []
        cCounts.reserveCapacity(cut.count)
        for loop in cut {
            guard let loopCount = UInt32(exactly: loop.count) else { return existing }
            cPts.append(contentsOf: loop)
            cCounts.append(loopCount)
        }

        var status: UInt8 = 0
        let buf = withTcPoints(ePts) { ePtsPtr, ePtsLen in
            eCounts.withUnsafeBufferPointer { eCountsBuf in
                withTcPoints(cPts) { cPtsPtr, cPtsLen in
                    cCounts.withUnsafeBufferPointer { cCountsBuf in
                        tc_subtract_fill_contours(
                            ePtsPtr,
                            ePtsLen,
                            eCountsBuf.baseAddress,
                            eCounts.count,
                            cPtsPtr,
                            cPtsLen,
                            cCountsBuf.baseAddress,
                            cCounts.count,
                            &status
                        )
                    }
                }
            }
        }
        let contours = extractContours(buf)
        switch status {
        case 0:
            return existing
        case 1:
            return nil
        default:
            return contours.isEmpty ? nil : contours
        }
    }

    // MARK: - TBWB Binary Codec

    static func isBinaryWB(_ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            guard let ptr = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
            return tc_is_binary_wb(ptr, raw.count)
        }
    }

    static func encodeWB(meta: RustWbMetaDoc, floats: [Double], blobs: [Data]) throws -> Data {
        let metaData = try JSONEncoder().encode(meta)
        var outBuf = TcByteBuffer(ptr: nil, len: 0)

        let nsBlobs = blobs.map { $0 as NSData }
        let ptrs: [UnsafePointer<UInt8>?] = nsBlobs.map {
            $0.length > 0 ? $0.bytes.assumingMemoryBound(to: UInt8.self) : nil
        }
        let lens: [Int] = nsBlobs.map { $0.length }

        let errorCode: UInt32 = withExtendedLifetime(nsBlobs) {
            metaData.withUnsafeBytes { metaRaw in
                let metaPtr = metaRaw.bindMemory(to: UInt8.self).baseAddress
                return floats.withUnsafeBufferPointer { fBuf in
                    ptrs.withUnsafeBufferPointer { pBuf in
                        lens.withUnsafeBufferPointer { lBuf in
                            tc_encode_wb(
                                metaPtr,
                                metaRaw.count,
                                fBuf.baseAddress,
                                fBuf.count,
                                pBuf.baseAddress,
                                lBuf.baseAddress,
                                blobs.count,
                                &outBuf
                            )
                        }
                    }
                }
            }
        }

        if errorCode != 0 {
            throw WBBinaryCodec.codecError(from: errorCode, rawData: Data())
        }
        defer { tc_free_byte_buffer(outBuf) }
        guard let ptr = outBuf.ptr, outBuf.len > 0 else {
            return Data()
        }
        return Data(bytes: ptr, count: outBuf.len)
    }

    static func decodeWB(_ data: Data) throws -> (meta: RustWbMetaDoc, floats: [Double], blobs: [Data]) {
        let res: TcWbDecodeResult = data.withUnsafeBytes { raw in
            guard let ptr = raw.bindMemory(to: UInt8.self).baseAddress else {
                return TcWbDecodeResult(
                    error_code: 3,
                    meta_json: TcByteBuffer(ptr: nil, len: 0),
                    floats: TcF64Buffer(ptr: nil, len: 0),
                    blob_offsets: nil,
                    blob_lens: nil,
                    blob_count: 0
                )
            }
            return tc_decode_wb(ptr, raw.count)
        }
        defer { tc_free_wb_decode_result(res) }

        if res.error_code != 0 {
            throw WBBinaryCodec.codecError(from: res.error_code, rawData: data)
        }

        guard let jsonPtr = res.meta_json.ptr, res.meta_json.len > 0 else {
            throw WBBinaryCodec.CodecError.truncatedData
        }
        let jsonData = Data(bytesNoCopy: jsonPtr, count: res.meta_json.len, deallocator: .none)
        let meta = try JSONDecoder().decode(RustWbMetaDoc.self, from: jsonData)

        let floats: [Double]
        if let fPtr = res.floats.ptr, res.floats.len > 0 {
            floats = Array(UnsafeBufferPointer(start: fPtr, count: res.floats.len))
        } else {
            floats = []
        }

        var blobs: [Data] = []
        blobs.reserveCapacity(res.blob_count)
        if let offsetsPtr = res.blob_offsets, let lensPtr = res.blob_lens, res.blob_count > 0 {
            let base = data.startIndex
            for i in 0..<res.blob_count {
                let offset = offsetsPtr[i]
                let len = lensPtr[i]
                let (end, overflow) = offset.addingReportingOverflow(len)
                guard !overflow, offset >= 0, len >= 0, end <= data.count else {
                    throw WBBinaryCodec.CodecError.truncatedData
                }
                blobs.append(data.subdata(in: (base + offset)..<(base + end)))
            }
        }
        return (meta, floats, blobs)
    }
}
