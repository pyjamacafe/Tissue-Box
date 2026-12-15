import CryptoKit
import Foundation

/// Lossless, image-optimized binary container codec for `.wb` files (`TBWB` v2).
///
/// Format layout (all multi-byte integers & IEEE-754 Float64 values are little-endian):
/// ```
/// [Header: 16 bytes]
///   0..3   magic                    = "TBWB" (0x54 0x42 0x57 0x42)
///   4..5   version                  = UInt16 (2)
///   6..7   flags                    = UInt16 (bit 0 = vector section is RFC 1951 deflate-raw)
///   8..11  vectorPayloadLength      = UInt32 (stored byte length of vector section)
///  12..15  vectorUncompressedLength = UInt32 (uncompressed byte length of vector section)
///
/// [Vector Section: vectorPayloadLength bytes]
///   (deflate-raw compressed when flags & 1 != 0, raw otherwise)
///   Counts: strokeCount, imageCount, fillCount, sceneCount, shapeCount, textLabelCount (6 × UInt32)
///   1. Strokes      (id, rgba Float64×4, lineWidth Float64, presetIndex Int32, flags UInt8, points [Float64×2])
///   2. PlacedImages (id, pos Float64×2, size Float64×2, rotation Float64, blobIndex UInt32)
///   3. Fills        (id, rgba Float64×4, opacity Float64, presetIndex Int32, contours [[Float64×2]])
///   4. Scenes       (id, name, centerX Float64, centerY Float64, scale Float64)
///   5. Shapes       (id, kind UInt8, start Float64×2, end Float64×2, rgba Float64×4, presetIndex Int32,
///                    lineWidth Float64, flags UInt8, rotation Float64)
///   6. TextLabels   (id, text, pos Float64×2, fontSize Float64, rgba Float64×4, presetIndex Int32,
///                    flags UInt8, rotation Float64)
///
/// [Image Blob Table: uncompressed, exact raw original bytes, SHA-256 deduplicated]
///   blobCount: UInt32
///   For each blob:
///     byteLength: UInt32
///     rawBytes:   [UInt8] (exact lossless PNG/JPEG/WebP/etc. bytes; no Base64, no recompression)
/// ```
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
    private static let maxUncompressedVectorBytes: Int = 256 * 1024 * 1024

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
            case .invalidMagic: return "Not a binary Tissue Box (.wb) file."
            case .unsupportedVersion(let v): return "Unsupported binary .wb version \(v)."
            case .truncatedData: return "The .wb file is truncated or corrupted."
            case .invalidUTF8: return "The .wb file contains invalid text encoding."
            case .invalidLength: return "The .wb file contains an invalid section size."
            case .decompressionFailed: return "Failed to decompress vector data in .wb file."
            case .invalidBlobIndex: return "The .wb file references a missing image blob."
            }
        }
    }

    static func isBinaryWB(_ data: Data) -> Bool {
        guard data.count >= 4 else { return false }
        return data[data.startIndex] == magic[0]
            && data[data.startIndex + 1] == magic[1]
            && data[data.startIndex + 2] == magic[2]
            && data[data.startIndex + 3] == magic[3]
    }

    // MARK: - Encode

    static func encode(_ saveData: SaveData) throws -> Data {
        // 1. Deduplicate raw image/PDF blobs losslessly using length-bucketed lazy SHA-256 + exact byte match.
        //    Blobs with a unique byte length (e.g. a multi-MB PDF) skip SHA-256 completely while preserving
        //    100% byte-identical TBWB v2 blob table ordering and deduplication.
        var uniqueBlobs: [Data] = []
        var indicesByLength: [Int: [Int]] = [:]
        var blobHashes: [Data?] = []
        var hashToIndices: [Data: [Int]] = [:]
        var imageBlobIndices: [UInt32] = []
        imageBlobIndices.reserveCapacity(saveData.placedImages.count)

        func internBlob(_ raw: Data) -> UInt32 {
            if raw.isEmpty {
                return emptyBlobIndex
            }
            let len = raw.count
            guard let bucket = indicesByLength[len] else {
                let newIdx = uniqueBlobs.count
                uniqueBlobs.append(raw)
                blobHashes.append(nil)
                indicesByLength[len] = [newIdx]
                return UInt32(newIdx)
            }
            if bucket.count <= 2 {
                for idx in bucket where uniqueBlobs[idx] == raw {
                    return UInt32(idx)
                }
                let newIdx = uniqueBlobs.count
                uniqueBlobs.append(raw)
                blobHashes.append(nil)
                indicesByLength[len, default: []].append(newIdx)
                return UInt32(newIdx)
            }
            for idx in bucket where blobHashes[idx] == nil {
                let d = Data(SHA256.hash(data: uniqueBlobs[idx]))
                blobHashes[idx] = d
                hashToIndices[d, default: []].append(idx)
            }
            let digest = Data(SHA256.hash(data: raw))
            if let candidates = hashToIndices[digest],
               let matchedIdx = candidates.first(where: { uniqueBlobs[$0] == raw }) {
                return UInt32(matchedIdx)
            }
            let newIdx = uniqueBlobs.count
            uniqueBlobs.append(raw)
            blobHashes.append(digest)
            indicesByLength[len, default: []].append(newIdx)
            hashToIndices[digest, default: []].append(newIdx)
            return UInt32(newIdx)
        }

        for img in saveData.placedImages {
            imageBlobIndices.append(internBlob(img.imageData))
        }

        let pdfBlobIndex: UInt32? = saveData.pdfDocument.map { internBlob($0.pdfData) }

        // 2. Pack vector & metadata section losslessly (Float64 little-endian), pre-sizing writer capacity.
        var totalStrokePoints = 0
        for s in saveData.strokes { totalStrokePoints += s.points.count }
        var totalFillPoints = 0
        for f in saveData.fills {
            for c in f.contours { totalFillPoints += c.count }
        }
        let estimatedVectorCapacity = max(
            4096,
            64
                + saveData.strokes.count * 96
                + totalStrokePoints * 16
                + saveData.placedImages.count * 88
                + saveData.fills.count * 96
                + totalFillPoints * 16
                + saveData.shapes.count * 128
                + saveData.textLabels.count * 128
        )
        var writer = BinaryWriter(capacity: estimatedVectorCapacity)
        writer.writeUInt32(UInt32(saveData.strokes.count))
        writer.writeUInt32(UInt32(saveData.placedImages.count))
        writer.writeUInt32(UInt32(saveData.fills.count))
        writer.writeUInt32(UInt32(saveData.scenes.count))
        writer.writeUInt32(UInt32(saveData.shapes.count))
        writer.writeUInt32(UInt32(saveData.textLabels.count))

        // Strokes
        for stroke in saveData.strokes {
            writer.writeString(stroke.id.uuidString)
            writer.writeColor(stroke.color)
            writer.writeFloat64(Double(stroke.lineWidth))
            writer.writeInt32(Int32(clamping: stroke.presetIndex))
            var flags: UInt8 = 0
            if stroke.isEraser { flags |= 1 << 0 }
            if stroke.isCatmullRom { flags |= 1 << 1 }
            if stroke.isSharpie { flags |= 1 << 2 }
            if stroke.isHighlighter { flags |= 1 << 3 }
            writer.writeUInt8(flags)
            writer.writeUInt32(UInt32(stroke.points.count))
            writer.writePoints(stroke.points)
        }

        // PlacedImages (metadata only; raw image bytes live in uncompressed trailing blob table)
        for (idx, img) in saveData.placedImages.enumerated() {
            writer.writeString(img.id.uuidString)
            writer.writeFloat64(img.position.x)
            writer.writeFloat64(img.position.y)
            writer.writeFloat64(img.size.x)
            writer.writeFloat64(img.size.y)
            writer.writeFloat64(img.rotation)
            writer.writeUInt32(imageBlobIndices[idx])
        }

        // Fills
        for fill in saveData.fills {
            writer.writeString(fill.id.uuidString)
            writer.writeColor(fill.color)
            writer.writeFloat64(fill.opacity)
            writer.writeInt32(Int32(clamping: fill.presetIndex))
            writer.writeUInt32(UInt32(fill.contours.count))
            for contour in fill.contours {
                writer.writeUInt32(UInt32(contour.count))
                writer.writePoints(contour)
            }
        }

        // Scenes
        for scene in saveData.scenes {
            writer.writeString(scene.id.uuidString)
            writer.writeString(scene.name)
            writer.writeFloat64(scene.centerX)
            writer.writeFloat64(scene.centerY)
            writer.writeFloat64(scene.scale)
        }

        // Shapes
        for shape in saveData.shapes {
            writer.writeString(shape.id.uuidString)
            writer.writeUInt8(shapeKindCode(shape.kind))
            writer.writeFloat64(shape.start.x)
            writer.writeFloat64(shape.start.y)
            writer.writeFloat64(shape.end.x)
            writer.writeFloat64(shape.end.y)
            writer.writeColor(shape.color)
            writer.writeInt32(Int32(clamping: shape.presetIndex))
            writer.writeFloat64(Double(shape.lineWidth))
            let defaultEnd: ConnectorArrowhead = shape.kind == .arrow ? .arrow : .none
            let hasConnectorExtras = shape.startArrowhead != .none
                || shape.endArrowhead != defaultEnd
                || shape.strokeDash != .solid
            let trimmedLabel = shape.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let hasLabel = !trimmedLabel.isEmpty
            var flags: UInt8 = shape.isFilled ? 1 : 0
            if shape.startBinding != nil { flags |= (1 << 1) }
            if shape.endBinding != nil { flags |= (1 << 2) }
            flags |= (connectorStyleCode(shape.connectorStyle) & 0x03) << 3
            if hasConnectorExtras { flags |= (1 << 5) }
            if hasLabel { flags |= (1 << 6) }
            writer.writeUInt8(flags)
            writer.writeFloat64(shape.rotation)
            if let sb = shape.startBinding {
                writer.writeString(sb.shapeId.uuidString)
                writer.writeUInt8(connectorAnchorCode(sb.anchor))
            }
            if let eb = shape.endBinding {
                writer.writeString(eb.shapeId.uuidString)
                writer.writeUInt8(connectorAnchorCode(eb.anchor))
            }
            if hasConnectorExtras {
                let arrowByte: UInt8 = (shape.startArrowhead.code & 0x0F) | ((shape.endArrowhead.code & 0x0F) << 4)
                writer.writeUInt8(arrowByte)
                writer.writeUInt8(shape.strokeDash.code)
            }
            if hasLabel {
                writer.writeString(trimmedLabel)
            }
        }

        // TextLabels
        for label in saveData.textLabels {
            writer.writeString(label.id.uuidString)
            writer.writeString(label.text)
            writer.writeFloat64(label.position.x)
            writer.writeFloat64(label.position.y)
            writer.writeFloat64(Double(label.fontSize))
            writer.writeColor(label.color)
            writer.writeInt32(Int32(clamping: label.presetIndex))
            writer.writeUInt8(label.isBold ? 1 : 0)
            writer.writeFloat64(label.rotation)
        }

        // Optional trailing image styles section (only emitted when any image uses border/blur/caption)
        let hasImageStyles = saveData.placedImages.contains {
            $0.hasBorder || $0.blurEdges || !($0.caption ?? "").isEmpty
        }
        if hasImageStyles {
            for img in saveData.placedImages {
                var imgFlags: UInt8 = 0
                if img.hasBorder { imgFlags |= (1 << 0) }
                if img.blurEdges { imgFlags |= (1 << 1) }
                writer.writeUInt8(imgFlags)
                writer.writeString(img.caption ?? "")
            }
        }

        // Optional trailing PDF document section (when flagPDFDocument is set)
        var hasPDFExtras = false
        if let pdf = saveData.pdfDocument, let pdfIdx = pdfBlobIndex {
            writer.writeUInt32(pdfIdx)
            writer.writeFloat64(pdf.pageGap)
            writer.writeUInt8(pdfScrollModeCode(pdf.scrollMode))
            writer.writeUInt8(pdfAppearanceCode(pdf.appearance))
            writer.writeUInt32(UInt32(pdf.pageSizes.count))
            for sz in pdf.pageSizes {
                writer.writeFloat64(sz.x)
                writer.writeFloat64(sz.y)
            }
            let extras = pdf.extrasPayload
            if !extras.isEmpty,
               let extrasData = try? JSONEncoder().encode(extras),
               let extrasStr = String(data: extrasData, encoding: .utf8) {
                writer.writeString(extrasStr)
                hasPDFExtras = true
            }
        }

        // Optional trailing Markdown document section (when flagMarkdownDocument is set)
        var hasMarkdownDocument = false
        if let md = saveData.markdownDocument,
           let mdData = try? JSONEncoder().encode(md.portablePayload),
           let mdStr = String(data: mdData, encoding: .utf8) {
            writer.writeString(mdStr)
            hasMarkdownDocument = true
        }

        // Optional trailing unified Z-Order section (when flagZOrder is set)
        let hasZOrder = saveData.strokes.contains(where: { $0.zOrder != nil })
            || saveData.placedImages.contains(where: { $0.zOrder != nil })
            || saveData.fills.contains(where: { $0.zOrder != nil })
            || saveData.shapes.contains(where: { $0.zOrder != nil })
            || saveData.textLabels.contains(where: { $0.zOrder != nil })
        if hasZOrder {
            for s in saveData.strokes {
                writer.writeInt32(s.zOrder.map { Int32(clamping: $0) } ?? unsetZOrderSentinel)
            }
            for img in saveData.placedImages {
                writer.writeInt32(img.zOrder.map { Int32(clamping: $0) } ?? unsetZOrderSentinel)
            }
            for f in saveData.fills {
                writer.writeInt32(f.zOrder.map { Int32(clamping: $0) } ?? unsetZOrderSentinel)
            }
            for sh in saveData.shapes {
                writer.writeInt32(sh.zOrder.map { Int32(clamping: $0) } ?? unsetZOrderSentinel)
            }
            for lbl in saveData.textLabels {
                writer.writeInt32(lbl.zOrder.map { Int32(clamping: $0) } ?? unsetZOrderSentinel)
            }
        }

        let uncompressedVector = writer.data
        let uncompressedLen = uncompressedVector.count

        // 3. Compress vector section with raw RFC 1951 deflate if it reduces size.
        var headerFlags: UInt16 = hasImageStyles ? flagImageStyles : 0
        if saveData.pdfDocument != nil {
            headerFlags |= flagPDFDocument
        }
        if hasPDFExtras {
            headerFlags |= flagPDFExtras
        }
        if hasMarkdownDocument {
            headerFlags |= flagMarkdownDocument
        }
        if hasZOrder {
            headerFlags |= flagZOrder
        }
        let vectorPayload: Data
        if !uncompressedVector.isEmpty,
           let compressed = try? (uncompressedVector as NSData).compressed(using: .zlib) as Data,
           compressed.count < uncompressedLen {
            headerFlags |= flagVectorDeflate
            vectorPayload = compressed
        } else {
            vectorPayload = uncompressedVector
        }

        // 4. Assemble final container: [Header] + [Vector Payload] + [Uncompressed Image Blob Table]
        var totalImageTableBytes = 4
        for blob in uniqueBlobs {
            totalImageTableBytes += 4 + blob.count
        }
        var out = BinaryWriter(capacity: headerSize + vectorPayload.count + totalImageTableBytes)
        out.writeBytes(magic)
        out.writeUInt16(version)
        out.writeUInt16(headerFlags)
        out.writeUInt32(UInt32(vectorPayload.count))
        out.writeUInt32(UInt32(uncompressedLen))
        out.writeData(vectorPayload)

        out.writeUInt32(UInt32(uniqueBlobs.count))
        for blob in uniqueBlobs {
            out.writeUInt32(UInt32(blob.count))
            out.writeData(blob)
        }

        return out.data
    }

    // MARK: - Decode

    static func decode(_ data: Data) throws -> SaveData {
        guard isBinaryWB(data) else { throw CodecError.invalidMagic }
        var container = BinaryReader(data: data)
        container.skip(4) // magic

        let fileVersion = try container.readUInt16()
        guard fileVersion == version else {
            throw CodecError.unsupportedVersion(fileVersion)
        }
        let headerFlags = try container.readUInt16()
        let vectorPayloadLen = Int(try container.readUInt32())
        let vectorUncompressedLen = Int(try container.readUInt32())

        guard vectorPayloadLen >= 0,
              vectorUncompressedLen >= 0,
              vectorUncompressedLen <= maxUncompressedVectorBytes else {
            throw CodecError.invalidLength
        }

        let vectorPayload = try container.readSlice(length: vectorPayloadLen)

        // Read trailing uncompressed image blob table
        let blobCount = Int(try container.readUInt32())
        var blobs: [Data] = []
        blobs.reserveCapacity(min(blobCount, 1024))
        for _ in 0..<blobCount {
            let blobLen = Int(try container.readUInt32())
            guard blobLen >= 0 else { throw CodecError.invalidLength }
            let blob = try container.readSlice(length: blobLen)
            blobs.append(Data(blob))
        }

        // Decompress vector section if compressed
        let vectorData: Data
        if (headerFlags & flagVectorDeflate) != 0 {
            do {
                vectorData = try (Data(vectorPayload) as NSData).decompressed(using: .zlib) as Data
            } catch {
                throw CodecError.decompressionFailed
            }
            guard vectorData.count == vectorUncompressedLen else {
                throw CodecError.decompressionFailed
            }
        } else {
            guard vectorPayload.count == vectorUncompressedLen else {
                throw CodecError.invalidLength
            }
            vectorData = Data(vectorPayload)
        }

        var reader = BinaryReader(data: vectorData)
        let strokeCount = Int(try reader.readUInt32())
        let imageCount = Int(try reader.readUInt32())
        let fillCount = Int(try reader.readUInt32())
        let sceneCount = Int(try reader.readUInt32())
        let shapeCount = Int(try reader.readUInt32())
        let textLabelCount = Int(try reader.readUInt32())

        // 1. Strokes
        var strokes: [Stroke] = []
        strokes.reserveCapacity(min(strokeCount, 4096))
        for _ in 0..<strokeCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let color = try reader.readColor()
            let lineWidth = CGFloat(try reader.readFloat64())
            let presetIndex = Int(try reader.readInt32())
            let flags = try reader.readUInt8()
            let isEraser = (flags & (1 << 0)) != 0
            let isCatmullRom = (flags & (1 << 1)) != 0
            let isSharpie = (flags & (1 << 2)) != 0
            let isHighlighter = (flags & (1 << 3)) != 0
            let pointCount = Int(try reader.readUInt32())
            let points = try reader.readPoints(count: pointCount)
            strokes.append(Stroke(
                id: id,
                points: points,
                codableColor: color,
                lineWidth: lineWidth,
                isEraser: isEraser,
                presetIndex: presetIndex,
                isCatmullRom: isCatmullRom,
                isSharpie: isSharpie,
                isHighlighter: isHighlighter
            ))
        }

        // 2. PlacedImages
        var placedImages: [PlacedImage] = []
        placedImages.reserveCapacity(min(imageCount, 1024))
        for _ in 0..<imageCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let px = try reader.readFloat64()
            let py = try reader.readFloat64()
            let width = try reader.readFloat64()
            let height = try reader.readFloat64()
            let rotation = try reader.readFloat64()
            let blobIndex = try reader.readUInt32()
            let imgData: Data
            if blobIndex == emptyBlobIndex {
                imgData = Data()
            } else {
                let idx = Int(blobIndex)
                guard idx >= 0 && idx < blobs.count else {
                    throw CodecError.invalidBlobIndex
                }
                imgData = blobs[idx]
            }
            placedImages.append(PlacedImage(
                id: id,
                position: CGPoint(x: px, y: py),
                size: CGSize(width: width, height: height),
                imageData: imgData,
                rotation: rotation
            ))
        }

        // 3. Fills
        var fills: [FillShape] = []
        fills.reserveCapacity(min(fillCount, 1024))
        for _ in 0..<fillCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let color = try reader.readColor()
            let opacity = try reader.readFloat64()
            let presetIndex = Int(try reader.readInt32())
            let contourCount = Int(try reader.readUInt32())
            var contours: [[CGPoint]] = []
            contours.reserveCapacity(min(contourCount, 512))
            for _ in 0..<contourCount {
                let ptCount = Int(try reader.readUInt32())
                let loop = try reader.readPoints(count: ptCount)
                contours.append(loop)
            }
            fills.append(FillShape(
                id: id,
                contours: contours,
                codableColor: color,
                opacity: opacity,
                presetIndex: presetIndex
            ))
        }

        // 4. Scenes
        var scenes: [CanvasScene] = []
        scenes.reserveCapacity(min(sceneCount, 512))
        for _ in 0..<sceneCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let name = try reader.readString()
            let centerX = try reader.readFloat64()
            let centerY = try reader.readFloat64()
            let rawScale = try reader.readFloat64()
            let scale = rawScale > 0 ? rawScale : 1.0
            scenes.append(CanvasScene(
                id: id,
                name: name,
                centerX: centerX,
                centerY: centerY,
                scale: scale
            ))
        }

        // 5. Shapes
        var shapes: [CanvasShape] = []
        shapes.reserveCapacity(min(shapeCount, 1024))
        for _ in 0..<shapeCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let kind = decodeShapeKind(try reader.readUInt8())
            let sx = try reader.readFloat64()
            let sy = try reader.readFloat64()
            let ex = try reader.readFloat64()
            let ey = try reader.readFloat64()
            let color = try reader.readColor()
            let presetIndex = Int(try reader.readInt32())
            let lineWidth = CGFloat(try reader.readFloat64())
            let flags = try reader.readUInt8()
            let isFilled = (flags & 1) != 0
            let hasStartBinding = (flags & (1 << 1)) != 0
            let hasEndBinding = (flags & (1 << 2)) != 0
            let connectorStyle = decodeConnectorStyle((flags >> 3) & 0x03)
            let hasConnectorExtras = (flags & (1 << 5)) != 0
            let hasLabel = (flags & (1 << 6)) != 0
            let rotation = try reader.readFloat64()
            var startBinding: ConnectorBinding? = nil
            if hasStartBinding {
                let targetStr = try reader.readString()
                let anchor = decodeConnectorAnchor(try reader.readUInt8())
                if let targetId = UUID(uuidString: targetStr) {
                    startBinding = ConnectorBinding(shapeId: targetId, anchor: anchor)
                }
            }
            var endBinding: ConnectorBinding? = nil
            if hasEndBinding {
                let targetStr = try reader.readString()
                let anchor = decodeConnectorAnchor(try reader.readUInt8())
                if let targetId = UUID(uuidString: targetStr) {
                    endBinding = ConnectorBinding(shapeId: targetId, anchor: anchor)
                }
            }
            var startArrowhead: ConnectorArrowhead = .none
            var endArrowhead: ConnectorArrowhead = kind == .arrow ? .arrow : .none
            var strokeDash: StrokeDashStyle = .solid
            if hasConnectorExtras {
                let arrowByte = try reader.readUInt8()
                let dashCode = try reader.readUInt8()
                startArrowhead = ConnectorArrowhead.fromCode(arrowByte & 0x0F)
                endArrowhead = ConnectorArrowhead.fromCode((arrowByte >> 4) & 0x0F)
                strokeDash = StrokeDashStyle.fromCode(dashCode)
            }
            var label: String? = nil
            if hasLabel {
                let rawLabel = try reader.readString().trimmingCharacters(in: .whitespacesAndNewlines)
                if !rawLabel.isEmpty {
                    label = rawLabel
                }
            }
            shapes.append(CanvasShape(
                id: id,
                kind: kind,
                start: CGPoint(x: sx, y: sy),
                end: CGPoint(x: ex, y: ey),
                codableColor: color,
                presetIndex: presetIndex,
                lineWidth: lineWidth,
                isFilled: isFilled,
                rotation: rotation,
                connectorStyle: connectorStyle,
                startBinding: startBinding,
                endBinding: endBinding,
                startArrowhead: startArrowhead,
                endArrowhead: endArrowhead,
                strokeDash: strokeDash,
                label: label
            ))
        }

        // 6. TextLabels
        var textLabels: [TextLabel] = []
        textLabels.reserveCapacity(min(textLabelCount, 1024))
        for _ in 0..<textLabelCount {
            let idStr = try reader.readString()
            let id = UUID(uuidString: idStr) ?? UUID()
            let text = try reader.readString()
            let px = try reader.readFloat64()
            let py = try reader.readFloat64()
            let rawFontSize = try reader.readFloat64()
            let fontSize = CGFloat(rawFontSize > 0 ? rawFontSize : 22)
            let color = try reader.readColor()
            let presetIndex = Int(try reader.readInt32())
            let flags = try reader.readUInt8()
            let isBold = (flags & 1) != 0
            let rotation = try reader.readFloat64()
            textLabels.append(TextLabel(
                id: id,
                text: text,
                position: CGPoint(x: px, y: py),
                fontSize: fontSize,
                codableColor: color,
                presetIndex: presetIndex,
                isBold: isBold,
                rotation: rotation
            ))
        }

        // Optional trailing image styles (when flagImageStyles is set)
        if (headerFlags & flagImageStyles) != 0 {
            for idx in placedImages.indices {
                let imgFlags = try reader.readUInt8()
                let rawCaption = try reader.readString()
                placedImages[idx].hasBorder = (imgFlags & (1 << 0)) != 0
                placedImages[idx].blurEdges = (imgFlags & (1 << 1)) != 0
                let trimmed = rawCaption.trimmingCharacters(in: .whitespacesAndNewlines)
                placedImages[idx].caption = trimmed.isEmpty ? nil : trimmed
            }
        }

        // Optional trailing PDF document section (when flagPDFDocument is set)
        var pdfDocument: PDFCanvasDocument? = nil
        if (headerFlags & flagPDFDocument) != 0 {
            let pdfBlobIdx = try reader.readUInt32()
            let pageGap = try reader.readFloat64()
            let scrollMode = decodePDFScrollMode(try reader.readUInt8())
            let appearance = decodePDFAppearance(try reader.readUInt8())
            let pageCount = Int(try reader.readUInt32())
            var pageSizes: [CodablePoint] = []
            pageSizes.reserveCapacity(min(pageCount, 4096))
            for _ in 0..<pageCount {
                let w = try reader.readFloat64()
                let h = try reader.readFloat64()
                pageSizes.append(CodablePoint(CGPoint(x: w, y: h)))
            }
            let rawPDF: Data
            if pdfBlobIdx == emptyBlobIndex {
                rawPDF = Data()
            } else {
                let idx = Int(pdfBlobIdx)
                guard idx >= 0 && idx < blobs.count else {
                    throw CodecError.invalidBlobIndex
                }
                rawPDF = blobs[idx]
            }
            var doc = PDFCanvasDocument(
                pdfData: rawPDF,
                pageSizes: pageSizes,
                pageGap: pageGap,
                scrollMode: scrollMode,
                appearance: appearance
            )
            if (headerFlags & flagPDFExtras) != 0 {
                let extrasStr = try reader.readString()
                if let extrasData = extrasStr.data(using: .utf8),
                   let extras = try? JSONDecoder().decode(PDFExtrasPayload.self, from: extrasData) {
                    doc.applyExtras(extras)
                }
            }
            pdfDocument = doc
        }

        // Optional trailing Markdown document section (when flagMarkdownDocument is set)
        var markdownDocument: MarkdownDocument? = nil
        if (headerFlags & flagMarkdownDocument) != 0 {
            let mdStr = try reader.readString()
            if let mdData = mdStr.data(using: .utf8),
               let payload = try? JSONDecoder().decode(PortableMarkdownPayload.self, from: mdData) {
                markdownDocument = MarkdownDocument(portable: payload)
            }
        }

        // Optional trailing unified Z-Order section (when flagZOrder is set)
        if (headerFlags & flagZOrder) != 0 {
            for idx in strokes.indices {
                let raw = try reader.readInt32()
                strokes[idx].zOrder = (raw == unsetZOrderSentinel) ? nil : Int(raw)
            }
            for idx in placedImages.indices {
                let raw = try reader.readInt32()
                placedImages[idx].zOrder = (raw == unsetZOrderSentinel) ? nil : Int(raw)
            }
            for idx in fills.indices {
                let raw = try reader.readInt32()
                fills[idx].zOrder = (raw == unsetZOrderSentinel) ? nil : Int(raw)
            }
            for idx in shapes.indices {
                let raw = try reader.readInt32()
                shapes[idx].zOrder = (raw == unsetZOrderSentinel) ? nil : Int(raw)
            }
            for idx in textLabels.indices {
                let raw = try reader.readInt32()
                textLabels[idx].zOrder = (raw == unsetZOrderSentinel) ? nil : Int(raw)
            }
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

    // MARK: - Shape Kind Mapping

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

    // MARK: - Low-Level Little-Endian Primitives

    private struct BinaryWriter {
        var data: Data

        init(capacity: Int = 4096) {
            data = Data()
            data.reserveCapacity(capacity)
        }

        mutating func writeUInt8(_ value: UInt8) {
            data.append(value)
        }

        mutating func writeUInt16(_ value: UInt16) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        mutating func writeUInt32(_ value: UInt32) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        mutating func writeInt32(_ value: Int32) {
            var le = value.littleEndian
            withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
        }

        mutating func writeFloat64(_ value: Double) {
            var bits = value.bitPattern.littleEndian
            withUnsafeBytes(of: &bits) { data.append(contentsOf: $0) }
        }

        mutating func writePoints(_ points: [CGPoint]) {
            guard !points.isEmpty else { return }
            let byteCount = points.count * 16
            let startOffset = data.count
            data.count = startOffset + byteCount
            data.withUnsafeMutableBytes { rawBuf in
                guard let base = rawBuf.baseAddress else { return }
                var dst = base.advanced(by: startOffset)
                for pt in points {
                    var xBits = Double(pt.x).bitPattern.littleEndian
                    var yBits = Double(pt.y).bitPattern.littleEndian
                    memcpy(dst, &xBits, 8)
                    memcpy(dst.advanced(by: 8), &yBits, 8)
                    dst = dst.advanced(by: 16)
                }
            }
        }

        mutating func writeColor(_ color: CodableColor) {
            writeFloat64(color.r)
            writeFloat64(color.g)
            writeFloat64(color.b)
            writeFloat64(color.a)
        }

        mutating func writeString(_ str: String) {
            let utf8 = str.utf8
            writeUInt32(UInt32(utf8.count))
            let wroteContiguous = utf8.withContiguousStorageIfAvailable { buf -> Bool in
                if let base = buf.baseAddress, buf.count > 0 {
                    data.append(base, count: buf.count)
                }
                return true
            } ?? false
            if !wroteContiguous {
                data.append(contentsOf: utf8)
            }
        }

        mutating func writeBytes(_ bytes: [UInt8]) {
            data.append(contentsOf: bytes)
        }

        mutating func writeData(_ chunk: Data) {
            data.append(chunk)
        }
    }

    private struct BinaryReader {
        let data: Data
        var offset: Int

        init(data: Data) {
            self.data = data
            self.offset = data.startIndex
        }

        mutating func skip(_ count: Int) {
            offset += count
        }

        private func ensureAvailable(_ count: Int) throws {
            guard count >= 0, offset + count <= data.endIndex else {
                throw CodecError.truncatedData
            }
        }

        mutating func readUInt8() throws -> UInt8 {
            try ensureAvailable(1)
            let v = data[offset]
            offset += 1
            return v
        }

        mutating func readUInt16() throws -> UInt16 {
            try ensureAvailable(2)
            let rel = offset - data.startIndex
            let raw = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: rel, as: UInt16.self) }
            offset += 2
            return UInt16(littleEndian: raw)
        }

        mutating func readUInt32() throws -> UInt32 {
            try ensureAvailable(4)
            let rel = offset - data.startIndex
            let raw = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: rel, as: UInt32.self) }
            offset += 4
            return UInt32(littleEndian: raw)
        }

        mutating func readInt32() throws -> Int32 {
            Int32(bitPattern: try readUInt32())
        }

        mutating func readFloat32() throws -> Float {
            try ensureAvailable(4)
            let rel = offset - data.startIndex
            let raw = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: rel, as: UInt32.self) }
            offset += 4
            return Float(bitPattern: UInt32(littleEndian: raw))
        }

        mutating func readFloat64() throws -> Double {
            try ensureAvailable(8)
            let rel = offset - data.startIndex
            let raw = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: rel, as: UInt64.self) }
            offset += 8
            return Double(bitPattern: UInt64(littleEndian: raw))
        }

        mutating func readPoints(count: Int) throws -> [CGPoint] {
            guard count >= 0 else { throw CodecError.invalidLength }
            if count == 0 { return [] }
            let (byteCount, overflow) = count.multipliedReportingOverflow(by: 16)
            guard !overflow else { throw CodecError.truncatedData }
            try ensureAvailable(byteCount)
            let rel = offset - data.startIndex
            var points: [CGPoint] = []
            points.reserveCapacity(count)
            data.withUnsafeBytes { rawBuf in
                var pos = rel
                for _ in 0..<count {
                    let xBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: pos, as: UInt64.self))
                    let yBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: pos + 8, as: UInt64.self))
                    points.append(CGPoint(x: Double(bitPattern: xBits), y: Double(bitPattern: yBits)))
                    pos += 16
                }
            }
            offset += byteCount
            return points
        }

        mutating func readColor() throws -> CodableColor {
            try ensureAvailable(32)
            let rel = offset - data.startIndex
            let (r, g, b, a): (Double, Double, Double, Double) = data.withUnsafeBytes { rawBuf in
                let rBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: rel, as: UInt64.self))
                let gBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: rel + 8, as: UInt64.self))
                let bBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: rel + 16, as: UInt64.self))
                let aBits = UInt64(littleEndian: rawBuf.loadUnaligned(fromByteOffset: rel + 24, as: UInt64.self))
                return (
                    Double(bitPattern: rBits),
                    Double(bitPattern: gBits),
                    Double(bitPattern: bBits),
                    Double(bitPattern: aBits)
                )
            }
            offset += 32
            return CodableColor(r: r, g: g, b: b, a: a)
        }

        mutating func readSlice(length: Int) throws -> Data {
            try ensureAvailable(length)
            let slice = data[offset..<(offset + length)]
            offset += length
            return slice
        }

        mutating func readString() throws -> String {
            let len = Int(try readUInt32())
            guard len >= 0 else { throw CodecError.invalidLength }
            let slice = try readSlice(length: len)
            guard let str = String(data: slice, encoding: .utf8) else {
                throw CodecError.invalidUTF8
            }
            return str
        }
    }
}
