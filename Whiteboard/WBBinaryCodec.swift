import CoreGraphics
import CryptoKit
import Foundation

/// Lossless, image-optimized binary container codec for `.wb` files (`TBWB` v2),
/// backed by the shared Rust `tissue-core` implementation via `TissueCoreBridge`.
nonisolated enum WBBinaryCodec {
    static let magic: [UInt8] = [0x54, 0x42, 0x57, 0x42] // "TBWB"
    static let version: UInt16 = 2
    static let headerSize = 16
    static let flagVectorDeflate: UInt16 = 0x0001
    static let flagImageStyles: UInt16 = 0x0002
    static let flagPDFDocument: UInt16 = 0x0004
    static let flagPDFExtras: UInt16 = 0x0008
    static let flagMarkdownDocument: UInt16 = 0x0010
    static let flagZOrder: UInt16 = 0x0020
    static let emptyBlobIndex: UInt32 = 0xFFFF_FFFF
    static let unsetZOrderSentinel: Int32 = Int32.min

    enum CodecError: LocalizedError {
        case invalidMagic
        case unsupportedVersion(UInt16)
        case truncatedData
        case invalidUTF8
        case invalidLength
        case decompressionFailed
        case invalidBlobIndex

        var errorDescription: String? {
            switch self {
            case .invalidMagic: return "Not a binary CafeScribble (.wb) file."
            case .unsupportedVersion(let v): return "Unsupported binary .wb version \(v)."
            case .truncatedData: return "The .wb file is truncated or corrupted."
            case .invalidUTF8: return "The .wb file contains invalid text encoding."
            case .invalidLength: return "The .wb file contains an invalid section size."
            case .decompressionFailed: return "Failed to decompress vector data in .wb file."
            case .invalidBlobIndex: return "The .wb file references a missing image blob."
            }
        }
    }

    static func codecError(from code: UInt32, rawData: Data) -> CodecError {
        switch code {
        case 1: return .invalidMagic
        case 2:
            if rawData.count >= 6 {
                let s = rawData.startIndex
                let ver = UInt16(rawData[s + 4]) | (UInt16(rawData[s + 5]) << 8)
                return .unsupportedVersion(ver)
            }
            return .unsupportedVersion(0)
        case 3: return .truncatedData
        case 4: return .invalidUTF8
        case 5: return .invalidLength
        case 6: return .decompressionFailed
        case 7: return .invalidBlobIndex
        default: return .truncatedData
        }
    }

    static func isBinaryWB(_ data: Data) -> Bool {
        TissueCoreBridge.isBinaryWB(data)
    }

    // MARK: - Encode

    static func encode(_ saveData: SaveData) throws -> Data {
        var blobs: [Data] = []
        blobs.reserveCapacity(saveData.placedImages.count + (saveData.pdfDocument != nil ? 1 : 0))
        var floats: [Double] = []
        floats.reserveCapacity(
            saveData.strokes.count * 8
                + saveData.placedImages.count * 5
                + saveData.fills.count * 8
                + saveData.scenes.count * 3
                + saveData.shapes.count * 10
                + saveData.textLabels.count * 8
                + 16
        )

        @inline(__always)
        func appendColor(_ c: CodableColor) {
            floats.append(c.r); floats.append(c.g); floats.append(c.b); floats.append(c.a)
        }

        let rustStrokes: [RustWbStrokeMeta] = saveData.strokes.map { s in
            appendColor(s.color)
            floats.append(Double(s.lineWidth))
            for pt in s.points {
                floats.append(Double(pt.x))
                floats.append(Double(pt.y))
            }
            return RustWbStrokeMeta(
                id: s.id.uuidString,
                presetIndex: Int32(clamping: s.presetIndex),
                isEraser: s.isEraser,
                isCatmullRom: s.isCatmullRom,
                isSharpie: s.isSharpie,
                isHighlighter: s.isHighlighter,
                pointCount: s.points.count,
                zOrder: s.zOrder.map { Int32(clamping: $0) },
                groupId: s.groupId?.uuidString
            )
        }

        let rustImages: [RustWbImageMeta] = try saveData.placedImages.map { img in
            floats.append(Double(img.position.x))
            floats.append(Double(img.position.y))
            floats.append(Double(img.size.x))
            floats.append(Double(img.size.y))
            floats.append(img.rotation)
            let blobIdx: UInt32?
            if img.imageData.isEmpty {
                blobIdx = nil
            } else {
                guard let idx = UInt32(exactly: blobs.count), idx != emptyBlobIndex else {
                    throw CodecError.invalidBlobIndex
                }
                blobIdx = idx
                blobs.append(img.imageData)
            }
            return RustWbImageMeta(
                id: img.id.uuidString,
                blobIndex: blobIdx,
                hasBorder: img.hasBorder,
                blurEdges: img.blurEdges,
                caption: img.caption ?? "",
                zOrder: img.zOrder.map { Int32(clamping: $0) }
            )
        }

        let rustFills: [RustWbFillMeta] = saveData.fills.map { f in
            appendColor(f.color)
            floats.append(f.opacity)
            var counts: [Int] = []
            counts.reserveCapacity(f.contours.count)
            for loop in f.contours {
                counts.append(loop.count)
                for pt in loop {
                    floats.append(Double(pt.x))
                    floats.append(Double(pt.y))
                }
            }
            return RustWbFillMeta(
                id: f.id.uuidString,
                presetIndex: Int32(clamping: f.presetIndex),
                contourPointCounts: counts,
                zOrder: f.zOrder.map { Int32(clamping: $0) },
                groupId: f.groupId?.uuidString
            )
        }

        let rustScenes: [RustWbSceneMeta] = saveData.scenes.map { sc in
            floats.append(sc.centerX)
            floats.append(sc.centerY)
            floats.append(sc.scale)
            return RustWbSceneMeta(id: sc.id.uuidString, name: sc.name)
        }

        let rustShapes: [RustWbShapeMeta] = saveData.shapes.map { sh in
            floats.append(Double(sh.start.x))
            floats.append(Double(sh.start.y))
            floats.append(Double(sh.end.x))
            floats.append(Double(sh.end.y))
            appendColor(sh.color)
            floats.append(Double(sh.lineWidth))
            floats.append(sh.rotation)
            return RustWbShapeMeta(
                id: sh.id.uuidString,
                kind: shapeKindCode(sh.kind),
                presetIndex: Int32(clamping: sh.presetIndex),
                isFilled: sh.isFilled,
                startBinding: sh.startBinding.map {
                    RustWbShapeBinding(shapeId: $0.shapeId.uuidString, anchor: connectorAnchorCode($0.anchor))
                },
                endBinding: sh.endBinding.map {
                    RustWbShapeBinding(shapeId: $0.shapeId.uuidString, anchor: connectorAnchorCode($0.anchor))
                },
                connectorStyle: connectorStyleCode(sh.connectorStyle),
                startArrowHead: sh.startArrowhead.code,
                endArrowHead: sh.endArrowhead.code,
                dashStyle: sh.strokeDash.code,
                label: (sh.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                zOrder: sh.zOrder.map { Int32(clamping: $0) },
                groupId: sh.groupId?.uuidString
            )
        }

        let rustLabels: [RustWbTextLabelMeta] = saveData.textLabels.map { lbl in
            floats.append(Double(lbl.position.x))
            floats.append(Double(lbl.position.y))
            floats.append(Double(lbl.fontSize))
            appendColor(lbl.color)
            floats.append(lbl.rotation)
            return RustWbTextLabelMeta(
                id: lbl.id.uuidString,
                text: lbl.text,
                presetIndex: Int32(clamping: lbl.presetIndex),
                isBold: lbl.isBold,
                zOrder: lbl.zOrder.map { Int32(clamping: $0) }
            )
        }

        var rustPdf: RustWbPdfMeta? = nil
        if let pdf = saveData.pdfDocument {
            floats.append(pdf.pageGap)
            for sz in pdf.pageSizes {
                floats.append(Double(sz.x))
                floats.append(Double(sz.y))
            }
            let pdfBlobIdx: UInt32?
            if pdf.pdfData.isEmpty {
                pdfBlobIdx = nil
            } else {
                guard let idx = UInt32(exactly: blobs.count), idx != emptyBlobIndex else {
                    throw CodecError.invalidBlobIndex
                }
                pdfBlobIdx = idx
                blobs.append(pdf.pdfData)
            }
            let extras = pdf.extrasPayload
            var extrasJson: String? = nil
            if !extras.isEmpty,
               let extrasData = try? JSONEncoder().encode(extras),
               let extrasStr = String(data: extrasData, encoding: .utf8) {
                extrasJson = extrasStr
            }
            rustPdf = RustWbPdfMeta(
                pdfBlobIndex: pdfBlobIdx,
                scrollMode: pdfScrollModeCode(pdf.scrollMode),
                appearanceMode: pdfAppearanceCode(pdf.appearance),
                pageCount: pdf.pageSizes.count,
                extrasJson: extrasJson
            )
        }

        var markdownJson: String? = nil
        if let md = saveData.markdownDocument,
           let mdData = try? JSONEncoder().encode(md.portablePayload),
           let mdStr = String(data: mdData, encoding: .utf8) {
            markdownJson = mdStr
        }

        let meta = RustWbMetaDoc(
            strokes: rustStrokes,
            images: rustImages,
            fills: rustFills,
            scenes: rustScenes,
            shapes: rustShapes,
            textLabels: rustLabels,
            pdfDocument: rustPdf,
            markdownJson: markdownJson
        )
        return try TissueCoreBridge.encodeWB(meta: meta, floats: floats, blobs: blobs)
    }

    // MARK: - Decode

    static func decode(_ data: Data) throws -> SaveData {
        let (meta, floats, blobs) = try TissueCoreBridge.decodeWB(data)
        var cursor = 0
        var nonUUIDMap: [String: UUID] = [:]

        func resolveUUID(_ raw: String) -> UUID {
            if let u = UUID(uuidString: raw) {
                return u
            }
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else {
                return UUID()
            }
            if let u = UUID(uuidString: trimmed) {
                return u
            }
            if let cached = nonUUIDMap[trimmed] {
                return cached
            }
            let digest = Array(SHA256.hash(data: Data(trimmed.utf8)))
            let bytes: uuid_t = (
                digest[0], digest[1], digest[2], digest[3],
                digest[4], digest[5],
                (digest[6] & 0x0F) | 0x50,
                (digest[7] & 0x3F) | 0x80,
                digest[8], digest[9], digest[10], digest[11],
                digest[12], digest[13], digest[14], digest[15]
            )
            let mapped = UUID(uuid: bytes)
            nonUUIDMap[trimmed] = mapped
            return mapped
        }

        func resolveOptionalUUID(_ raw: String?) -> UUID? {
            guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
                return nil
            }
            return resolveUUID(raw)
        }

        @inline(__always)
        func nextDouble() throws -> Double {
            guard cursor < floats.count else { throw CodecError.truncatedData }
            let v = floats[cursor]
            cursor += 1
            return v
        }

        @inline(__always)
        func nextPoint() throws -> CGPoint {
            let x = try nextDouble()
            let y = try nextDouble()
            return CGPoint(x: x.isFinite ? x : 0, y: y.isFinite ? y : 0)
        }

        @inline(__always)
        func nextColor() throws -> CodableColor {
            let r = try nextDouble()
            let g = try nextDouble()
            let b = try nextDouble()
            let a = try nextDouble()
            return CodableColor(
                r: r.isFinite ? r : 0,
                g: g.isFinite ? g : 0,
                b: b.isFinite ? b : 0,
                a: (a.isFinite && a >= 0) ? min(a, 1.0) : 1.0
            )
        }

        let strokes: [Stroke] = try meta.strokes.map { s in
            let id = resolveUUID(s.id)
            let color = try nextColor()
            let rawLineWidth = try nextDouble()
            let lineWidth = CGFloat((rawLineWidth.isFinite && rawLineWidth > 0) ? rawLineWidth : 2.0)
            guard s.pointCount >= 0 else { throw CodecError.invalidLength }
            var pts: [CGPoint] = []
            pts.reserveCapacity(s.pointCount)
            for _ in 0..<s.pointCount {
                pts.append(try nextPoint())
            }
            let stroke = Stroke(
                id: id,
                points: pts,
                codableColor: color,
                lineWidth: lineWidth,
                isEraser: s.isEraser,
                presetIndex: Int(s.presetIndex),
                isCatmullRom: s.isCatmullRom,
                isSharpie: s.isSharpie,
                isHighlighter: s.isHighlighter,
                zOrder: s.zOrder.map { Int($0) },
                groupId: resolveOptionalUUID(s.groupId)
            )
            return stroke
        }

        let placedImages: [PlacedImage] = try meta.images.map { img in
            let id = resolveUUID(img.id)
            let pos = try nextPoint()
            let szPt = try nextPoint()
            let rawRotation = try nextDouble()
            let rotation = rawRotation.isFinite ? rawRotation : 0
            let imgData: Data
            if let bIdx = img.blobIndex {
                let i = Int(bIdx)
                guard i >= 0 && i < blobs.count else { throw CodecError.invalidBlobIndex }
                imgData = blobs[i]
            } else {
                imgData = Data()
            }
            let safeW = (szPt.x.isFinite && szPt.x > 0) ? szPt.x : (szPt.x == 0 ? 0 : 1)
            let safeH = (szPt.y.isFinite && szPt.y > 0) ? szPt.y : (szPt.y == 0 ? 0 : 1)
            var placed = PlacedImage(
                id: id,
                position: pos,
                size: CGSize(width: safeW, height: safeH),
                imageData: imgData,
                rotation: rotation
            )
            placed.hasBorder = img.hasBorder
            placed.blurEdges = img.blurEdges
            let trimmedCaption = img.caption.trimmingCharacters(in: .whitespacesAndNewlines)
            placed.caption = trimmedCaption.isEmpty ? nil : trimmedCaption
            placed.zOrder = img.zOrder.map { Int($0) }
            return placed
        }

        let fills: [FillShape] = try meta.fills.map { f in
            let id = resolveUUID(f.id)
            let color = try nextColor()
            let rawOpacity = try nextDouble()
            let opacity = (rawOpacity.isFinite && rawOpacity > 0) ? min(rawOpacity, 1.0) : 1.0
            var contours: [[CGPoint]] = []
            contours.reserveCapacity(f.contourPointCounts.count)
            for count in f.contourPointCounts {
                guard count >= 0 else { throw CodecError.invalidLength }
                var loop: [CGPoint] = []
                loop.reserveCapacity(count)
                for _ in 0..<count {
                    loop.append(try nextPoint())
                }
                contours.append(loop)
            }
            return FillShape(
                id: id,
                contours: contours,
                codableColor: color,
                opacity: opacity,
                presetIndex: Int(f.presetIndex),
                zOrder: f.zOrder.map { Int($0) },
                groupId: resolveOptionalUUID(f.groupId)
            )
        }

        let scenes: [CanvasScene] = try meta.scenes.map { sc in
            let id = resolveUUID(sc.id)
            let center = try nextPoint()
            let rawScale = try nextDouble()
            return CanvasScene(
                id: id,
                name: sc.name,
                centerX: center.x,
                centerY: center.y,
                scale: (rawScale.isFinite && rawScale > 0) ? rawScale : 1.0
            )
        }

        let shapes: [CanvasShape] = try meta.shapes.map { sh in
            let id = resolveUUID(sh.id)
            let kind = decodeShapeKind(sh.kind)
            let start = try nextPoint()
            let end = try nextPoint()
            let color = try nextColor()
            let rawLineWidth = try nextDouble()
            let lineWidth = CGFloat((rawLineWidth.isFinite && rawLineWidth > 0) ? rawLineWidth : 2.5)
            let rawRotation = try nextDouble()
            let rotation = rawRotation.isFinite ? rawRotation : 0
            let startBind = sh.startBinding.flatMap { b -> ConnectorBinding? in
                let trimmed = b.shapeId.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { return nil }
                return ConnectorBinding(shapeId: resolveUUID(trimmed), anchor: decodeConnectorAnchor(b.anchor))
            }
            let endBind = sh.endBinding.flatMap { b -> ConnectorBinding? in
                let trimmed = b.shapeId.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { return nil }
                return ConnectorBinding(shapeId: resolveUUID(trimmed), anchor: decodeConnectorAnchor(b.anchor))
            }
            let trimmedLabel = sh.label.trimmingCharacters(in: .whitespacesAndNewlines)
            let shape = CanvasShape(
                id: id,
                kind: kind,
                start: start,
                end: end,
                codableColor: color,
                presetIndex: Int(sh.presetIndex),
                lineWidth: lineWidth,
                isFilled: sh.isFilled,
                rotation: rotation,
                connectorStyle: decodeConnectorStyle(sh.connectorStyle),
                startBinding: startBind,
                endBinding: endBind,
                startArrowhead: ConnectorArrowhead.fromCode(sh.startArrowHead),
                endArrowhead: ConnectorArrowhead.fromCode(sh.endArrowHead),
                strokeDash: StrokeDashStyle.fromCode(sh.dashStyle),
                label: trimmedLabel.isEmpty ? nil : trimmedLabel,
                zOrder: sh.zOrder.map { Int($0) },
                groupId: resolveOptionalUUID(sh.groupId)
            )
            return shape
        }

        let textLabels: [TextLabel] = try meta.textLabels.map { lbl in
            let id = resolveUUID(lbl.id)
            let pos = try nextPoint()
            let rawFontSize = try nextDouble()
            let color = try nextColor()
            let rawRotation = try nextDouble()
            let rotation = rawRotation.isFinite ? rawRotation : 0
            var tl = TextLabel(
                id: id,
                text: lbl.text,
                position: pos,
                fontSize: CGFloat((rawFontSize.isFinite && rawFontSize > 0) ? rawFontSize : 22),
                codableColor: color,
                presetIndex: Int(lbl.presetIndex),
                isBold: lbl.isBold,
                rotation: rotation
            )
            tl.zOrder = lbl.zOrder.map { Int($0) }
            return tl
        }

        var pdfDocument: PDFCanvasDocument? = nil
        if let pdf = meta.pdfDocument {
            let rawPageGap = try nextDouble()
            let pageGap = (rawPageGap.isFinite && rawPageGap > 0) ? rawPageGap : (rawPageGap == 0 ? 0 : 24)
            guard pdf.pageCount >= 0 else { throw CodecError.invalidLength }
            var pageSizes: [CodablePoint] = []
            pageSizes.reserveCapacity(pdf.pageCount)
            for _ in 0..<pdf.pageCount {
                pageSizes.append(CodablePoint(try nextPoint()))
            }
            let rawPDF: Data
            if let bIdx = pdf.pdfBlobIndex {
                let i = Int(bIdx)
                guard i >= 0 && i < blobs.count else { throw CodecError.invalidBlobIndex }
                rawPDF = blobs[i]
            } else {
                rawPDF = Data()
            }
            var pdfDoc = PDFCanvasDocument(
                pdfData: rawPDF,
                pageSizes: pageSizes,
                pageGap: pageGap,
                scrollMode: decodePDFScrollMode(pdf.scrollMode),
                appearance: decodePDFAppearance(pdf.appearanceMode)
            )
            if let extrasStr = pdf.extrasJson,
               let extrasData = extrasStr.data(using: .utf8),
               let extras = try? JSONDecoder().decode(PDFExtrasPayload.self, from: extrasData) {
                pdfDoc.applyExtras(extras)
            }
            pdfDocument = pdfDoc
        }

        guard cursor == floats.count else {
            throw CodecError.invalidLength
        }

        var markdownDocument: MarkdownDocument? = nil
        if let mdStr = meta.markdownJson,
           let mdData = mdStr.data(using: .utf8),
           let payload = try? JSONDecoder().decode(PortableMarkdownPayload.self, from: mdData) {
            markdownDocument = MarkdownDocument(portable: payload)
        }

        return SaveData(
            strokes: strokes,
            placedImages: placedImages,
            fills: fills,
            scenes: scenes,
            shapes: shapes,
            textLabels: textLabels,
            pdfDocument: pdfDocument,
            markdownDocument: markdownDocument
        )
    }

    // MARK: - PDF Enum Mapping

    private static func pdfScrollModeCode(_ mode: PDFScrollMode) -> UInt8 {
        switch mode {
        case .continuous: return 0
        case .singlePage: return 1
        case .twoPage: return 2
        case .continuousHorizontal: return 3
        }
    }

    private static func decodePDFScrollMode(_ code: UInt8) -> PDFScrollMode {
        switch code {
        case 1: return .singlePage
        case 2: return .twoPage
        case 3: return .continuousHorizontal
        default: return .continuous
        }
    }

    private static func pdfAppearanceCode(_ appearance: PDFPageAppearance) -> UInt8 {
        switch appearance {
        case .original: return 0
        case .dim: return 1
        case .smartInvert: return 2
        }
    }

    private static func decodePDFAppearance(_ code: UInt8) -> PDFPageAppearance {
        switch code {
        case 1: return .dim
        case 2: return .smartInvert
        default: return .original
        }
    }

    // MARK: - Shape Enum Mapping

    private static func shapeKindCode(_ kind: ShapeKind) -> UInt8 {
        switch kind {
        case .rectangle: return 0
        case .ellipse: return 1
        case .triangle: return 2
        case .diamond: return 3
        case .line: return 4
        case .arrow: return 5
        }
    }

    private static func decodeShapeKind(_ code: UInt8) -> ShapeKind {
        switch code {
        case 0: return .rectangle
        case 1: return .ellipse
        case 2: return .triangle
        case 3: return .diamond
        case 4: return .line
        case 5: return .arrow
        default: return .rectangle
        }
    }

    private static func connectorStyleCode(_ style: ConnectorStyle) -> UInt8 {
        switch style {
        case .straight: return 0
        case .curved: return 1
        case .elbow: return 2
        }
    }

    private static func decodeConnectorStyle(_ code: UInt8) -> ConnectorStyle {
        switch code {
        case 1: return .curved
        case 2: return .elbow
        default: return .straight
        }
    }

    private static func connectorAnchorCode(_ anchor: ConnectorAnchor) -> UInt8 {
        switch anchor {
        case .top: return 0
        case .right: return 1
        case .bottom: return 2
        case .left: return 3
        case .center: return 4
        }
    }

    private static func decodeConnectorAnchor(_ code: UInt8) -> ConnectorAnchor {
        switch code {
        case 0: return .top
        case 1: return .right
        case 2: return .bottom
        case 3: return .left
        case 4: return .center
        default: return .top
        }
    }
}
