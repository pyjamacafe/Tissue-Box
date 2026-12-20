import CoreGraphics
import CoreImage
import CryptoKit
import Foundation
import PDFKit
import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Represents a single entry in a PDF's embedded Table of Contents (Outline) tree.
struct PDFOutlineItem: Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let pageIndex: Int?
    let children: [PDFOutlineItem]
}

/// Content fingerprint for keying per-lane `PDFDocument` caches.
/// Uses full SHA-256 so interior byte mutations of identical length are never served stale.
nonisolated struct PDFDataFingerprint: Hashable, Sendable {
    let byteCount: Int
    let digest: Data

    init(_ data: Data) {
        self.byteCount = data.count
        guard !data.isEmpty else {
            self.digest = Data()
            return
        }
        self.digest = Data(SHA256.hash(data: data))
    }
}

/// Serialized LRU cache of unlocked `PDFKit.PDFDocument` instances for one isolated execution lane.
/// PDFKit is not cross-thread reentrant on a single `PDFDocument` instance, so each lane holds its own
/// lock-serialized cache (metadata lane, interactive text/link lane, search lane, render lane).
nonisolated final class PDFDocumentLaneCache: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(fingerprint: PDFDataFingerprint, document: PDFKit.PDFDocument)] = []
    private let maxEntries: Int

    init(maxEntries: Int = 2) {
        self.maxEntries = max(1, maxEntries)
    }

    func withDocument<T>(for data: Data, _ body: (PDFKit.PDFDocument) -> T) -> T? {
        guard !data.isEmpty else { return nil }
        let fp = PDFDataFingerprint(data)
        lock.lock()
        defer { lock.unlock() }

        if let idx = entries.firstIndex(where: { $0.fingerprint == fp }) {
            let entry = entries.remove(at: idx)
            entries.append(entry)
            return body(entry.document)
        }

        guard let doc = PDFCanvasCache.openUnlockedPDFKitDocument(from: data) else {
            return nil
        }
        entries.append((fingerprint: fp, document: doc))
        while entries.count > maxEntries {
            entries.removeFirst()
        }
        return body(doc)
    }

    func remove(for fingerprint: PDFDataFingerprint) {
        lock.lock()
        entries.removeAll { $0.fingerprint == fingerprint }
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        entries.removeAll()
        lock.unlock()
    }
}

/// Serializes an individual PDF annotation's `/AP /N` Form XObject subgraph into a minimal
/// standalone 1-page `CGPDFDocument` positioned at `[transformedBox.minX, transformedBox.minY, ...]`
/// with **no `cm` translation inside the PDF content stream**.
///
/// Workaround for Apple `PDFKit`'s soft-mask annotation bug: when `PDFPage.draw(with:to:)` (or
/// `ctx.drawPDFPage` with an internal `cm` offset) renders an annotation whose `/AP /N` activates an
/// `/ExtGState` `/SMask` transparency group (or soft-masked XObject), CoreGraphics evaluates the
/// soft-mask buffer in raw untranslated `[0, 0, BBox.width, BBox.height]` device pixels, clipping
/// away the upper/right portions of the annotation at 1× and even more severely at Retina scales.
/// Drawing the standalone page with the annotation's placement transform applied on `CGContext`
/// *outside* `ctx.drawPDFPage` keeps `/Fm0` and `/SMask /G` aligned at every scale and rotation.
nonisolated private final class PDFStandaloneAppearanceBuilder {
    private var objects: [Data] = []
    private var streamIds: [CGPDFStreamRef: Int] = [:]
    private var dictIds: [CGPDFDictionaryRef: Int] = [:]

    private func allocObject() -> Int {
        objects.append(Data())
        return objects.count
    }

    private func setObject(_ id: Int, _ data: Data) {
        objects[id - 1] = data
    }

    static func formatReal(_ value: Double) -> String {
        if !value.isFinite || abs(value) < 1e-9 { return "0" }
        var s = String(format: "%.6f", locale: Locale(identifier: "en_US_POSIX"), value)
        if s.contains(".") {
            while s.hasSuffix("0") { s.removeLast() }
            if s.hasSuffix(".") { s.removeLast() }
        }
        return (s == "-0" || s.isEmpty) ? "0" : s
    }

    static func encodePDFName(_ raw: UnsafePointer<CChar>) -> String {
        let len = strlen(raw)
        var out = "/"
        out.reserveCapacity(len + 2)
        let bytes = UnsafeBufferPointer(
            start: UnsafeRawPointer(raw).assumingMemoryBound(to: UInt8.self),
            count: len
        )
        // ISO 32000-1 §7.3.5: escape whitespace, non-ASCII, '#', and delimiters ()<>[]{}/%
        for b in bytes {
            if b < 0x21 || b > 0x7E
                || b == 0x23 || b == 0x25 || b == 0x28 || b == 0x29
                || b == 0x2F || b == 0x3C || b == 0x3E
                || b == 0x5B || b == 0x5D || b == 0x7B || b == 0x7D {
                out += String(format: "#%02X", b)
            } else {
                out.append(Character(UnicodeScalar(b)))
            }
        }
        return out
    }

    static func encodeHexString(_ str: CGPDFStringRef) -> String {
        let len = CGPDFStringGetLength(str)
        guard len > 0, let ptr = CGPDFStringGetBytePtr(str) else { return "<>" }
        var out = "<"
        out.reserveCapacity(len * 2 + 2)
        for i in 0..<len {
            out += String(format: "%02X", ptr[i])
        }
        return out + ">"
    }

    private func isDocumentStructureDict(_ dict: CGPDFDictionaryRef) -> Bool {
        var typeName: UnsafePointer<CChar>?
        if CGPDFDictionaryGetName(dict, "Type", &typeName), let typeName {
            let t = String(cString: typeName)
            if t == "Page" || t == "Pages" || t == "Catalog" {
                return true
            }
        }
        return false
    }

    private func serializeObject(_ obj: CGPDFObjectRef) -> String {
        switch CGPDFObjectGetType(obj) {
        case .null:
            return "null"
        case .boolean:
            var b: CGPDFBoolean = 0
            CGPDFObjectGetValue(obj, .boolean, &b)
            return b != 0 ? "true" : "false"
        case .integer:
            var i: CGPDFInteger = 0
            CGPDFObjectGetValue(obj, .integer, &i)
            return "\(i)"
        case .real:
            var r: CGPDFReal = 0
            CGPDFObjectGetValue(obj, .real, &r)
            return Self.formatReal(Double(r))
        case .name:
            var n: UnsafePointer<CChar>?
            guard CGPDFObjectGetValue(obj, .name, &n), let n else { return "/Null" }
            return Self.encodePDFName(n)
        case .string:
            var s: CGPDFStringRef?
            guard CGPDFObjectGetValue(obj, .string, &s), let s else { return "<>" }
            return Self.encodeHexString(s)
        case .array:
            var arr: CGPDFArrayRef?
            guard CGPDFObjectGetValue(obj, .array, &arr), let arr else { return "[]" }
            let count = CGPDFArrayGetCount(arr)
            var parts: [String] = []
            parts.reserveCapacity(count)
            for idx in 0..<count {
                var el: CGPDFObjectRef?
                if CGPDFArrayGetObject(arr, idx, &el), let el {
                    parts.append(serializeObject(el))
                } else {
                    parts.append("null")
                }
            }
            return "[" + parts.joined(separator: " ") + "]"
        case .dictionary:
            var dict: CGPDFDictionaryRef?
            guard CGPDFObjectGetValue(obj, .dictionary, &dict), let dict else { return "null" }
            if isDocumentStructureDict(dict) { return "null" }
            if let existing = dictIds[dict] { return "\(existing) 0 R" }
            let id = allocObject()
            dictIds[dict] = id
            let body = serializeDictionaryInline(dict)
            setObject(id, Data(body.utf8))
            return "\(id) 0 R"
        case .stream:
            var stream: CGPDFStreamRef?
            guard CGPDFObjectGetValue(obj, .stream, &stream), let stream else { return "null" }
            return "\(internStream(stream)) 0 R"
        @unknown default:
            return "null"
        }
    }

    private func serializeDictionaryInline(_ dict: CGPDFDictionaryRef, skipping skipKeys: Set<String> = []) -> String {
        final class Box {
            let builder: PDFStandaloneAppearanceBuilder
            let skipKeys: Set<String>
            var entries: [String] = []
            init(builder: PDFStandaloneAppearanceBuilder, skipKeys: Set<String>) {
                self.builder = builder
                self.skipKeys = skipKeys
            }
        }
        let box = Box(builder: self, skipKeys: skipKeys)
        CGPDFDictionaryApplyBlock(dict, { key, value, _ in
            let keyStr = String(cString: key)
            if box.skipKeys.contains(keyStr) { return true }
            if keyStr == "Parent" || keyStr == "P" {
                var subDict: CGPDFDictionaryRef?
                if CGPDFObjectGetValue(value, .dictionary, &subDict),
                   let subDict,
                   box.builder.isDocumentStructureDict(subDict) {
                    return true
                }
            }
            box.entries.append("\(PDFStandaloneAppearanceBuilder.encodePDFName(key)) \(box.builder.serializeObject(value))")
            return true
        }, Unmanaged.passUnretained(box).toOpaque())
        return "<< " + box.entries.joined(separator: " ") + " >>"
    }

    private func dctDecodeParmsString(from dict: CGPDFDictionaryRef) -> String? {
        var filterName: UnsafePointer<CChar>?
        if CGPDFDictionaryGetName(dict, "Filter", &filterName),
           let filterName,
           String(cString: filterName) == "DCTDecode" {
            var parmsObj: CGPDFObjectRef?
            if CGPDFDictionaryGetObject(dict, "DecodeParms", &parmsObj),
               let parmsObj,
               CGPDFObjectGetType(parmsObj) == .dictionary {
                return serializeObject(parmsObj)
            }
        }
        var filterArr: CGPDFArrayRef?
        var parmsArr: CGPDFArrayRef?
        if CGPDFDictionaryGetArray(dict, "Filter", &filterArr),
           CGPDFDictionaryGetArray(dict, "DecodeParms", &parmsArr),
           let filterArr,
           let parmsArr,
           CGPDFArrayGetCount(filterArr) == CGPDFArrayGetCount(parmsArr) {
            for i in 0..<CGPDFArrayGetCount(filterArr) {
                var fn: UnsafePointer<CChar>?
                if CGPDFArrayGetName(filterArr, i, &fn),
                   let fn,
                   String(cString: fn) == "DCTDecode" {
                    var po: CGPDFObjectRef?
                    if CGPDFArrayGetObject(parmsArr, i, &po),
                       let po,
                       CGPDFObjectGetType(po) == .dictionary {
                        return serializeObject(po)
                    }
                }
            }
        }
        return nil
    }

    private func internStream(_ stream: CGPDFStreamRef) -> Int {
        if let existing = streamIds[stream] { return existing }
        let id = allocObject()
        streamIds[stream] = id

        var format: CGPDFDataFormat = .raw
        let streamBytes = (CGPDFStreamCopyData(stream, &format) as Data?) ?? Data()

        var headerEntries = ""
        if let dict = CGPDFStreamGetDictionary(stream) {
            let stripped = serializeDictionaryInline(dict, skipping: ["Length", "Filter", "DecodeParms"])
            headerEntries = String(stripped.dropFirst(3).dropLast(3))
            if format == .jpegEncoded {
                headerEntries += " /Filter /DCTDecode"
                if let parms = dctDecodeParmsString(from: dict) {
                    headerEntries += " /DecodeParms \(parms)"
                }
            } else if format == .JPEG2000 {
                headerEntries += " /Filter /JPXDecode"
            }
        }
        headerEntries += " /Length \(streamBytes.count)"

        var out = Data("<< \(headerEntries) >>\nstream\n".utf8)
        out.append(streamBytes)
        out.append(Data("\nendstream".utf8))
        setObject(id, out)
        return id
    }

    static func getRect(_ dict: CGPDFDictionaryRef, key: String) -> CGRect? {
        var arr: CGPDFArrayRef?
        guard CGPDFDictionaryGetArray(dict, key, &arr),
              let arr,
              CGPDFArrayGetCount(arr) >= 4 else {
            return nil
        }
        var vals = [CGFloat](repeating: 0, count: 4)
        for i in 0..<4 {
            var r: CGPDFReal = 0
            var n: CGPDFInteger = 0
            if CGPDFArrayGetNumber(arr, i, &r) {
                vals[i] = CGFloat(r)
            } else if CGPDFArrayGetInteger(arr, i, &n) {
                vals[i] = CGFloat(n)
            } else {
                return nil
            }
        }
        return CGRect(
            x: min(vals[0], vals[2]),
            y: min(vals[1], vals[3]),
            width: abs(vals[2] - vals[0]),
            height: abs(vals[3] - vals[1])
        )
    }

    static func getMatrix(_ dict: CGPDFDictionaryRef, key: String) -> CGAffineTransform {
        var arr: CGPDFArrayRef?
        guard CGPDFDictionaryGetArray(dict, key, &arr),
              let arr,
              CGPDFArrayGetCount(arr) >= 6 else {
            return .identity
        }
        var m = [CGFloat](repeating: 0, count: 6)
        for i in 0..<6 {
            var r: CGPDFReal = 0
            var n: CGPDFInteger = 0
            if CGPDFArrayGetNumber(arr, i, &r) {
                m[i] = CGFloat(r)
            } else if CGPDFArrayGetInteger(arr, i, &n) {
                m[i] = CGFloat(n)
            } else {
                return .identity
            }
        }
        return CGAffineTransform(a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5])
    }

    static func resolveNormalAppearanceStream(for annotDict: CGPDFDictionaryRef) -> CGPDFStreamRef? {
        var apDict: CGPDFDictionaryRef?
        guard CGPDFDictionaryGetDictionary(annotDict, "AP", &apDict), let apDict else {
            return nil
        }
        var nStream: CGPDFStreamRef?
        if CGPDFDictionaryGetStream(apDict, "N", &nStream), let nStream {
            return nStream
        }
        var stateDict: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(apDict, "N", &stateDict), let stateDict {
            var asName: UnsafePointer<CChar>?
            if CGPDFDictionaryGetName(annotDict, "AS", &asName), let asName {
                var stateStream: CGPDFStreamRef?
                if CGPDFDictionaryGetStream(stateDict, asName, &stateStream), let stateStream {
                    return stateStream
                }
            }
            // If /AS is omitted and the appearance-state dictionary has exactly one stream, use it.
            final class SingleStreamBox {
                var stream: CGPDFStreamRef?
                var count: Int = 0
            }
            let singleBox = SingleStreamBox()
            CGPDFDictionaryApplyBlock(stateDict, { _, val, _ in
                var st: CGPDFStreamRef?
                if CGPDFObjectGetValue(val, .stream, &st), let st {
                    singleBox.count += 1
                    singleBox.stream = st
                    if singleBox.count > 1 { return false }
                }
                return true
            }, Unmanaged.passUnretained(singleBox).toOpaque())
            if singleBox.count == 1 {
                return singleBox.stream
            }
        }
        return nil
    }

    static func formStreamContainsSoftMask(_ stream: CGPDFStreamRef, visited: inout Set<CGPDFStreamRef>) -> Bool {
        guard visited.insert(stream).inserted,
              let dict = CGPDFStreamGetDictionary(stream) else {
            return false
        }
        var resources: CGPDFDictionaryRef?
        guard CGPDFDictionaryGetDictionary(dict, "Resources", &resources), let resources else {
            return false
        }

        // 1. /ExtGState entries with a dictionary /SMask (ignore /SMask /None)
        var extGState: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(resources, "ExtGState", &extGState), let extGState {
            final class ExtGStateBox {
                var found = false
            }
            let box = ExtGStateBox()
            CGPDFDictionaryApplyBlock(extGState, { _, gsVal, _ in
                var gsDict: CGPDFDictionaryRef?
                if CGPDFObjectGetValue(gsVal, .dictionary, &gsDict), let gsDict {
                    var smObj: CGPDFObjectRef?
                    if CGPDFDictionaryGetObject(gsDict, "SMask", &smObj),
                       let smObj,
                       CGPDFObjectGetType(smObj) == .dictionary {
                        box.found = true
                        return false
                    }
                }
                return true
            }, Unmanaged.passUnretained(box).toOpaque())
            if box.found { return true }
        }

        // 2. /XObject entries with Image /SMask stream or nested /Subtype /Form XObjects
        var xobjects: CGPDFDictionaryRef?
        if CGPDFDictionaryGetDictionary(resources, "XObject", &xobjects), let xobjects {
            final class XObjectScanBox {
                var nestedForms: [CGPDFStreamRef] = []
                var foundImageSMask = false
            }
            let scanBox = XObjectScanBox()
            CGPDFDictionaryApplyBlock(xobjects, { _, xVal, _ in
                var subStream: CGPDFStreamRef?
                guard CGPDFObjectGetValue(xVal, .stream, &subStream),
                      let subStream,
                      let subDict = CGPDFStreamGetDictionary(subStream) else {
                    return true
                }
                var smObj: CGPDFObjectRef?
                if CGPDFDictionaryGetObject(subDict, "SMask", &smObj),
                   let smObj,
                   CGPDFObjectGetType(smObj) == .stream {
                    scanBox.foundImageSMask = true
                    return false
                }
                var subtype: UnsafePointer<CChar>?
                if CGPDFDictionaryGetName(subDict, "Subtype", &subtype),
                   let subtype,
                   String(cString: subtype) == "Form" {
                    scanBox.nestedForms.append(subStream)
                }
                return true
            }, Unmanaged.passUnretained(scanBox).toOpaque())
            if scanBox.foundImageSMask { return true }
            for nested in scanBox.nestedForms {
                if formStreamContainsSoftMask(nested, visited: &visited) {
                    return true
                }
            }
        }
        return false
    }

    static func pageHasSoftMaskAnnotation(_ cgPage: CGPDFPage) -> Bool {
        guard let pageDict = cgPage.dictionary else { return false }
        var annotsArr: CGPDFArrayRef?
        guard CGPDFDictionaryGetArray(pageDict, "Annots", &annotsArr), let annotsArr else {
            return false
        }
        let count = CGPDFArrayGetCount(annotsArr)
        for i in 0..<count {
            var annotDict: CGPDFDictionaryRef?
            guard CGPDFArrayGetDictionary(annotsArr, i, &annotDict), let annotDict else { continue }
            var flags: CGPDFInteger = 0
            _ = CGPDFDictionaryGetInteger(annotDict, "F", &flags)
            if (flags & 2) != 0 || (flags & 32) != 0 { continue } // Hidden or NoView
            var subtypePtr: UnsafePointer<CChar>?
            if CGPDFDictionaryGetName(annotDict, "Subtype", &subtypePtr),
               let subtypePtr,
               String(cString: subtypePtr) == "Popup" {
                continue
            }
            if let apStream = resolveNormalAppearanceStream(for: annotDict) {
                var visited = Set<CGPDFStreamRef>()
                if formStreamContainsSoftMask(apStream, visited: &visited) {
                    return true
                }
            }
        }
        return false
    }

    static func buildStandaloneAppearance(for apStream: CGPDFStreamRef) -> (document: CGPDFDocument, transformedBox: CGRect)? {
        guard let formDict = CGPDFStreamGetDictionary(apStream),
              let bbox = getRect(formDict, key: "BBox"),
              bbox.width > 1e-6,
              bbox.height > 1e-6 else {
            return nil
        }
        let formMatrix = getMatrix(formDict, key: "Matrix")
        let transformedBox = bbox.applying(formMatrix)
        guard transformedBox.width > 1e-6, transformedBox.height > 1e-6 else { return nil }

        let builder = PDFStandaloneAppearanceBuilder()
        let fmId = builder.internStream(apStream)

        // IMPORTANT: Do NOT put a `cm` translation inside the standalone PDF content stream;
        // CoreGraphics double-offsets `/SMask /G` when `/Fm0` is translated inside the PDF.
        let contentData = Data("q /Fm0 Do Q".utf8)
        let contentId = builder.allocObject()
        var contentObj = Data("<< /Length \(contentData.count) >>\nstream\n".utf8)
        contentObj.append(contentData)
        contentObj.append(Data("\nendstream".utf8))
        builder.setObject(contentId, contentObj)

        let pagesId = builder.allocObject()
        let pageId = builder.allocObject()
        let catalogId = builder.allocObject()

        let boxStr = "[\(formatReal(Double(transformedBox.minX))) \(formatReal(Double(transformedBox.minY))) \(formatReal(Double(transformedBox.maxX))) \(formatReal(Double(transformedBox.maxY)))]"
        let pageDictStr = "<< /Type /Page /Parent \(pagesId) 0 R /MediaBox \(boxStr) /Resources << /XObject << /Fm0 \(fmId) 0 R >> >> /Contents \(contentId) 0 R >>"

        builder.setObject(pageId, Data(pageDictStr.utf8))
        builder.setObject(pagesId, Data("<< /Type /Pages /Kids [\(pageId) 0 R] /Count 1 >>".utf8))
        builder.setObject(catalogId, Data("<< /Type /Catalog /Pages \(pagesId) 0 R >>".utf8))

        var pdf = Data("%PDF-1.7\n%\u{00E2}\u{00E3}\u{00CF}\u{00D3}\n".utf8)
        var offsets: [Int] = [0]
        offsets.reserveCapacity(builder.objects.count + 1)
        for (i, objBody) in builder.objects.enumerated() {
            offsets.append(pdf.count)
            pdf.append(Data("\(i + 1) 0 obj\n".utf8))
            pdf.append(objBody)
            pdf.append(Data("\nendobj\n".utf8))
        }
        let xrefOffset = pdf.count
        let totalObjs = builder.objects.count + 1
        var trailer = "xref\n0 \(totalObjs)\n0000000000 65535 f \n"
        for i in 1..<totalObjs {
            trailer += String(format: "%010d 00000 n \n", offsets[i])
        }
        trailer += "trailer\n<< /Size \(totalObjs) /Root \(catalogId) 0 R >>\nstartxref\n\(xrefOffset)\n%%EOF\n"
        pdf.append(Data(trailer.utf8))

        guard let provider = CGDataProvider(data: pdf as CFData),
              let doc = CGPDFDocument(provider) else {
            return nil
        }
        return (doc, transformedBox)
    }
}

/// Thread-safe, lazy byte-budgeted LRU zoom-aware `PDFKit` (with `CGPDFDocument` fallback) tile & thumbnail renderer.
/// - Parses `PDFKit.PDFDocument` lazily on its dedicated serial `renderQueue` (never across threads)
///   so annotations (`/Annots` — PencilKit/Freeform ink, Preview markup, stamps, form widgets,
///   appearance streams `/AP`) and owner-encrypted PDFs render identically to macOS Preview.
/// - Quantizes zoom into discrete buckets `[1.0, 1.5, 2.0, 3.0, 4.0, 6.0]` × display scale,
///   capped at `4096px` max dimension per tile so memory stays tightly bounded.
/// - Enforces strict byte-budgeted LRU caps for both tiles (~128 MB macOS / ~96 MB iOS) and thumbnails
///   (~32 MB macOS / ~24 MB iOS), and prioritizes visible pages over thumbnails & adjacent prefetches
///   while dropping stale off-screen jobs immediately during fast scrolls/zooms.
nonisolated final class PDFCanvasCache: @unchecked Sendable {
    static let zoomBuckets: [CGFloat] = [1.0, 1.5, 2.0, 3.0, 4.0, 6.0]
    static let maxTilePixelDimension: CGFloat = 4096
    static let maxCachedTiles: Int = 48
    static let maxCachedThumbs: Int = 120
    static let thumbnailTargetWidthPt: CGFloat = 120
    static var maxTileCacheBytes: Int { MemoryBudget.pdfTileCacheLimitBytes() }
    static var maxThumbCacheBytes: Int { MemoryBudget.pdfThumbCacheLimitBytes() }

    private static let sharedCIContext = CIContext(options: nil)
    /// Shared metadata/outline/widget `PDFDocument` lane so opening a PDF reuses one parsed document
    /// across page-size extraction, outline extraction, and signature widget inspection.
    private static let metadataDocumentCache = PDFDocumentLaneCache(maxEntries: 1)

    static func clearMetadataDocumentCache() {
        metadataDocumentCache.removeAll()
    }

    static func withSharedMetadataDocument<T>(for data: Data, _ body: (PDFKit.PDFDocument) -> T) -> T? {
        metadataDocumentCache.withDocument(for: data, body)
    }

    private struct TileKey: Hashable {
        let pageIndex: Int
        let bucketIndex: Int
        let smartInvert: Bool
    }

    private struct ThumbKey: Hashable {
        let pageIndex: Int
        let smartInvert: Bool
    }

    private enum RenderPriority: Int, Comparable {
        case visibleMissing = 0
        case visibleUpgrade = 1
        case thumbnail = 2
        case prefetch = 3

        static func < (lhs: RenderPriority, rhs: RenderPriority) -> Bool {
            lhs.rawValue < rhs.rawValue
        }
    }

    private enum JobKey: Hashable {
        case tile(TileKey)
        case thumb(ThumbKey)
    }

    private struct QueuedJob {
        let key: JobKey
        let displayScale: CGFloat
        var priority: RenderPriority
        var sequence: UInt64
        var completions: [@MainActor () -> Void]
    }

    private let pdfData: Data
    private let dataFingerprint: PDFDataFingerprint
    private let pageSizes: [CodablePoint]
    private var _cgPDFDocument: CGPDFDocument?
    private var cgPDFDocumentLoaded: Bool = false
    /// Accessed strictly on the serial `renderQueue` to preserve PDFKit thread-safety.
    private var pdfKitDocument: PDFKit.PDFDocument?
    private var pdfKitDocumentLoaded: Bool = false
    private let renderQueue = DispatchQueue(label: "com.whiteboard.pdfcanvas.render", qos: .userInitiated)
    private let lock = NSLock()

    private var tileCache: [TileKey: CGImage] = [:]
    private var tileByteCosts: [TileKey: Int] = [:]
    private var tileCacheBytes: Int = 0
    private var tileLRUOrder: [TileKey] = []
    private var inFlightTileCompletions: [TileKey: [@MainActor () -> Void]] = [:]

    private var thumbCGImages: [ThumbKey: CGImage] = [:]
    private var thumbByteCosts: [ThumbKey: Int] = [:]
    private var thumbCacheBytes: Int = 0
    private var thumbLRUOrder: [ThumbKey] = []
    private var inFlightThumbCompletions: [ThumbKey: [@MainActor () -> Void]] = [:]

    private var pendingJobs: [QueuedJob] = []
    private var isRenderLoopActive: Bool = false
    private var nextJobSequence: UInt64 = 0
    private var cacheGeneration: UInt64 = 0

    private var hasViewportFocus: Bool = false
    private var activeVisiblePages: Set<Int> = []
    private var activeAdjacentPages: Set<Int> = []
    private var activeBucketIndex: Int = 0
    private var activeSmartInvert: Bool = false

    private var debouncedWorkItems: [Int: DispatchWorkItem] = [:]

    init(pdfData: Data, pageSizes: [CodablePoint]) {
        self.pdfData = pdfData
        self.dataFingerprint = PDFDataFingerprint(pdfData)
        self.pageSizes = pageSizes
    }

    private func resolvedCGPDFDocument() -> CGPDFDocument? {
        lock.lock()
        if cgPDFDocumentLoaded {
            let doc = _cgPDFDocument
            lock.unlock()
            return doc
        }
        lock.unlock()
        let opened = Self.openUnlockedCGPDFDocument(from: pdfData)
        lock.lock()
        if !cgPDFDocumentLoaded {
            cgPDFDocumentLoaded = true
            _cgPDFDocument = opened
        }
        let result = _cgPDFDocument
        lock.unlock()
        return result
    }

    /// Must ONLY be called on `renderQueue`.
    private func resolvedPDFKitDocumentOnRenderQueue() -> PDFKit.PDFDocument? {
        if !pdfKitDocumentLoaded {
            pdfKitDocumentLoaded = true
            pdfKitDocument = Self.openUnlockedPDFKitDocument(from: pdfData)
        }
        return pdfKitDocument
    }

    var pageCount: Int {
        if !pageSizes.isEmpty { return pageSizes.count }
        return resolvedCGPDFDocument()?.numberOfPages ?? 0
    }

    // MARK: - Unlocked PDF Document Loaders

    static func openUnlockedPDFKitDocument(from data: Data) -> PDFKit.PDFDocument? {
        guard !data.isEmpty, let doc = PDFKit.PDFDocument(data: data) else {
            return nil
        }
        if doc.isLocked {
            _ = doc.unlock(withPassword: "")
        }
        if doc.isLocked, let pw = PDFFormAndSecurityEngine.sessionPassword(for: data) {
            _ = doc.unlock(withPassword: pw)
        }
        return doc.isLocked ? nil : doc
    }

    static func openUnlockedCGPDFDocument(from data: Data) -> CGPDFDocument? {
        guard !data.isEmpty,
              let provider = CGDataProvider(data: data as CFData),
              let doc = CGPDFDocument(provider) else {
            return nil
        }
        if doc.isEncrypted && !doc.isUnlocked {
            _ = doc.unlockWithPassword("")
            if !doc.isUnlocked, let pw = PDFFormAndSecurityEngine.sessionPassword(for: data) {
                _ = pw.withCString { doc.unlockWithPassword($0) }
            }
        }
        return doc
    }

    // MARK: - Fast Metadata-Only Page Size Extraction (< 50ms)

    /// Extracts true PDF page sizes (in PDF points) using `cropBox` (falling back to `mediaBox`)
    /// and respecting each page's rotation. Never rasterizes any page content.
    static func extractPageSizes(from data: Data) -> [CodablePoint]? {
        guard !data.isEmpty else { return nil }
        if let sizes: [CodablePoint] = withSharedMetadataDocument(for: data, { kitDoc in
            guard kitDoc.pageCount > 0 else { return [] }
            var result: [CodablePoint] = []
            result.reserveCapacity(kitDoc.pageCount)
            for idx in 0..<kitDoc.pageCount {
                guard let page = kitDoc.page(at: idx) else { continue }
                let sz = effectivePageSize(for: page)
                result.append(CodablePoint(CGPoint(x: sz.width, y: sz.height)))
            }
            return result
        }), !sizes.isEmpty {
            return sizes
        }
        guard let doc = openUnlockedCGPDFDocument(from: data),
              doc.numberOfPages > 0 else {
            return nil
        }
        var sizes: [CodablePoint] = []
        sizes.reserveCapacity(doc.numberOfPages)
        for pageNum in 1...doc.numberOfPages {
            guard let page = doc.page(at: pageNum) else { continue }
            let sz = effectivePageSize(for: page)
            sizes.append(CodablePoint(CGPoint(x: sz.width, y: sz.height)))
        }
        return sizes.isEmpty ? nil : sizes
    }

    static func effectiveBoxType(for page: PDFPage) -> PDFDisplayBox {
        let crop = page.bounds(for: .cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return .cropBox
        }
        return .mediaBox
    }

    static func effectivePageSize(for page: PDFPage) -> CGSize {
        let box = page.bounds(for: effectiveBoxType(for: page))
        let rot = ((page.rotation % 360) + 360) % 360
        if rot == 90 || rot == 270 {
            return CGSize(width: max(1, box.height), height: max(1, box.width))
        }
        return CGSize(width: max(1, box.width), height: max(1, box.height))
    }

    static func effectiveBoxType(for page: CGPDFPage) -> CGPDFBox {
        let crop = page.getBoxRect(.cropBox)
        if !crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0 {
            return .cropBox
        }
        return .mediaBox
    }

    static func effectivePageSize(for page: CGPDFPage) -> CGSize {
        let box = page.getBoxRect(effectiveBoxType(for: page))
        let rot = ((page.rotationAngle % 360) + 360) % 360
        if rot == 90 || rot == 270 {
            return CGSize(width: max(1, box.height), height: max(1, box.width))
        }
        return CGSize(width: max(1, box.width), height: max(1, box.height))
    }

    // MARK: - Table of Contents (Outline) Extraction

    /// Extracts the hierarchical Table of Contents (outline) from raw PDF bytes via `PDFKit`.
    /// Runs safely off the main thread and returns an empty array if the PDF has no outline.
    static func extractOutline(from data: Data) -> [PDFOutlineItem] {
        guard !data.isEmpty else { return [] }
        return withSharedMetadataDocument(for: data) { pdfDoc in
            guard let root = pdfDoc.outlineRoot,
                  root.numberOfChildren > 0 else {
                return []
            }

            func walk(_ node: PDFOutline, prefix: String, depth: Int) -> [PDFOutlineItem] {
                guard depth < 16 else { return [] }
                var result: [PDFOutlineItem] = []
                let count = node.numberOfChildren
                result.reserveCapacity(count)
                for i in 0..<count {
                    guard let child = node.child(at: i) else { continue }
                    let rawTitle = (child.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let destPage: PDFPage? = child.destination?.page
                        ?? (child.action as? PDFActionGoTo)?.destination.page
                    let resolvedIndex: Int? = {
                        guard let page = destPage else { return nil }
                        let idx = pdfDoc.index(for: page)
                        return idx == NSNotFound ? nil : idx
                    }()
                    let itemId = prefix.isEmpty ? "\(i)" : "\(prefix).\(i)"
                    let subItems = walk(child, prefix: itemId, depth: depth + 1)
                    let title = rawTitle.isEmpty ? (resolvedIndex.map { "Page \($0 + 1)" } ?? "Untitled") : rawTitle
                    result.append(PDFOutlineItem(
                        id: itemId,
                        title: title,
                        pageIndex: resolvedIndex,
                        children: subItems
                    ))
                }
                return result
            }

            return walk(root, prefix: "", depth: 0)
        } ?? []
    }

    // MARK: - Zoom Quantization

    static func bucketIndex(for targetScale: CGFloat) -> Int {
        let clamped = max(targetScale, 0.5)
        for (idx, bucket) in zoomBuckets.enumerated() {
            if clamped <= bucket * 1.08 {
                return idx
            }
        }
        return zoomBuckets.count - 1
    }

    // MARK: - Synchronous Best-Cached Lookup (Zero Blank Flash)

    func bestCachedImage(
        for pageIndex: Int,
        targetScale: CGFloat,
        appearance: PDFPageAppearance = .original
    ) -> CGImage? {
        bestCachedTile(for: pageIndex, targetScale: targetScale, appearance: appearance)?.image
    }

    func bestCachedTile(
        for pageIndex: Int,
        targetScale: CGFloat,
        appearance: PDFPageAppearance = .original
    ) -> (image: CGImage, isExact: Bool)? {
        let wantInvert = (appearance == .smartInvert)
        let desiredBucket = Self.bucketIndex(for: targetScale)
        let exactKey = TileKey(pageIndex: pageIndex, bucketIndex: desiredBucket, smartInvert: wantInvert)

        lock.lock()
        defer { lock.unlock() }

        if let exact = tileCache[exactKey] {
            touchLRUUnlocked(exactKey)
            return (exact, true)
        }

        // Fallback 1: nearest cached zoom bucket for same page & invert mode (prefer higher res on tie)
        var bestKey: TileKey?
        var bestDist = Int.max
        for key in tileCache.keys where key.pageIndex == pageIndex && key.smartInvert == wantInvert {
            let dist = abs(key.bucketIndex - desiredBucket)
            if dist < bestDist || (dist == bestDist && key.bucketIndex > (bestKey?.bucketIndex ?? -1)) {
                bestDist = dist
                bestKey = key
            }
        }
        if let bestKey, let img = tileCache[bestKey] {
            touchLRUUnlocked(bestKey)
            return (img, false)
        }

        // Fallback 2: cached thumbnail for same page & invert mode
        let thumbKey = ThumbKey(pageIndex: pageIndex, smartInvert: wantInvert)
        if let thumb = thumbCGImages[thumbKey] {
            touchThumbLRUUnlocked(thumbKey)
            return (thumb, false)
        }

        return nil
    }

    // MARK: - Viewport Focus & Priority Tile/Thumbnail Scheduler

    /// Updates currently visible pages and zoom/appearance focus so the render scheduler
    /// prioritizes visible pages, cancels stale off-screen/old-zoom jobs, and protects visible tiles during LRU eviction.
    func updateViewportFocus(
        visiblePages: [Int],
        targetScale: CGFloat,
        appearance: PDFPageAppearance
    ) {
        let wantInvert = (appearance == .smartInvert)
        let desiredBucket = Self.bucketIndex(for: targetScale)
        let visibleSet = Set(visiblePages)
        var adjacentSet = Set<Int>()
        if let first = visiblePages.first, let last = visiblePages.last {
            for candidate in [first - 1, last + 1, last + 2] where candidate >= 0 && candidate < pageCount {
                adjacentSet.insert(candidate)
            }
        }

        lock.lock()
        hasViewportFocus = true
        activeVisiblePages = visibleSet
        activeAdjacentPages = adjacentSet
        activeBucketIndex = desiredBucket
        activeSmartInvert = wantInvert

        // Prune queued tile jobs that are no longer visible/adjacent or belong to an obsolete zoom/appearance
        var kept: [QueuedJob] = []
        kept.reserveCapacity(pendingJobs.count)
        for job in pendingJobs {
            switch job.key {
            case .tile(let tileKey):
                let matchesStyle = (tileKey.bucketIndex == desiredBucket && tileKey.smartInvert == wantInvert)
                let isVisible = visibleSet.contains(tileKey.pageIndex)
                let isAdjacent = adjacentSet.contains(tileKey.pageIndex)
                if matchesStyle && (isVisible || (job.priority == .prefetch && isAdjacent)) {
                    kept.append(job)
                } else {
                    inFlightTileCompletions.removeValue(forKey: tileKey)
                }
            case .thumb:
                kept.append(job)
            }
        }
        pendingJobs = kept
        lock.unlock()
    }

    // MARK: - Asynchronous Tile Rendering

    func requestRender(
        pageIndex: Int,
        targetScale: CGFloat,
        displayScale: CGFloat = 2.0,
        appearance: PDFPageAppearance = .original,
        completion: @escaping @MainActor () -> Void
    ) {
        enqueueTileRender(
            pageIndex: pageIndex,
            targetScale: targetScale,
            displayScale: displayScale,
            appearance: appearance,
            priority: .visibleMissing,
            completion: completion
        )
    }

    private func enqueueTileRender(
        pageIndex: Int,
        targetScale: CGFloat,
        displayScale: CGFloat,
        appearance: PDFPageAppearance,
        priority: RenderPriority,
        completion: @escaping @MainActor () -> Void
    ) {
        guard pageIndex >= 0, pageIndex < pageCount else { return }
        let wantInvert = (appearance == .smartInvert)
        let bIdx = Self.bucketIndex(for: targetScale)
        let key = TileKey(pageIndex: pageIndex, bucketIndex: bIdx, smartInvert: wantInvert)
        let jobKey = JobKey.tile(key)

        lock.lock()
        if tileCache[key] != nil {
            touchLRUUnlocked(key)
            lock.unlock()
            return
        }
        if let existingIdx = pendingJobs.firstIndex(where: { $0.key == jobKey }) {
            if priority < pendingJobs[existingIdx].priority {
                pendingJobs[existingIdx].priority = priority
            }
            pendingJobs[existingIdx].completions.append(completion)
            lock.unlock()
            return
        }
        if inFlightTileCompletions[key] != nil {
            inFlightTileCompletions[key]?.append(completion)
            lock.unlock()
            return
        }
        inFlightTileCompletions[key] = [completion]
        nextJobSequence &+= 1
        pendingJobs.append(QueuedJob(
            key: jobKey,
            displayScale: max(displayScale, 1.0),
            priority: priority,
            sequence: nextJobSequence,
            completions: [completion]
        ))
        let shouldStartLoop = !isRenderLoopActive
        if shouldStartLoop { isRenderLoopActive = true }
        lock.unlock()

        if shouldStartLoop {
            renderQueue.async { [weak self] in
                self?.drainRenderQueue()
            }
        }
    }

    /// Schedules a debounced tile render (~50ms) when a lower-resolution fallback tile is already visible,
    /// or dispatches immediately at top priority when no image is cached yet so pages never stay blank.
    func scheduleRenderIfNeeded(
        pageIndex: Int,
        targetScale: CGFloat,
        displayScale: CGFloat,
        appearance: PDFPageAppearance,
        hasFallback: Bool,
        completion: @escaping @MainActor () -> Void
    ) {
        if !hasFallback {
            enqueueTileRender(
                pageIndex: pageIndex,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                priority: .visibleMissing,
                completion: completion
            )
            return
        }

        lock.lock()
        debouncedWorkItems[pageIndex]?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.enqueueTileRender(
                pageIndex: pageIndex,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                priority: .visibleUpgrade,
                completion: completion
            )
        }
        debouncedWorkItems[pageIndex] = item
        lock.unlock()

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05, execute: item)
    }

    /// Background-prefetches neighboring pages (`max+1`, `min-1`, `max+2`) at the current zoom bucket
    /// at lowest queue priority so scrolling forward or backward lands on already-crisp tiles
    /// without delaying visible pages.
    func prefetchAdjacentPages(
        around visiblePages: [Int],
        targetScale: CGFloat,
        displayScale: CGFloat,
        appearance: PDFPageAppearance
    ) {
        guard let first = visiblePages.first, let last = visiblePages.last, pageCount > 1 else { return }
        let candidates = [last + 1, first - 1, last + 2].filter { $0 >= 0 && $0 < pageCount }
        for idx in candidates {
            enqueueTileRender(
                pageIndex: idx,
                targetScale: targetScale,
                displayScale: displayScale,
                appearance: appearance,
                priority: .prefetch,
                completion: {}
            )
        }
    }

    // MARK: - Thumbnail Cache (Pages Navigator)

    func thumbnail(
        for pageIndex: Int,
        appearance: PDFPageAppearance = .original,
        completion: @escaping @MainActor () -> Void
    ) -> PlatformImage? {
        guard pageIndex >= 0, pageIndex < pageCount else { return nil }
        let wantInvert = (appearance == .smartInvert)
        let key = ThumbKey(pageIndex: pageIndex, smartInvert: wantInvert)
        let jobKey = JobKey.thumb(key)

        lock.lock()
        if let cgImg = thumbCGImages[key] {
            touchThumbLRUUnlocked(key)
            lock.unlock()
            return Self.platformImage(from: cgImg)
        }
        if let existingIdx = pendingJobs.firstIndex(where: { $0.key == jobKey }) {
            nextJobSequence &+= 1
            pendingJobs[existingIdx].sequence = nextJobSequence
            pendingJobs[existingIdx].completions.append(completion)
            lock.unlock()
            return nil
        }
        if inFlightThumbCompletions[key] != nil {
            inFlightThumbCompletions[key]?.append(completion)
            lock.unlock()
            return nil
        }
        inFlightThumbCompletions[key] = [completion]
        nextJobSequence &+= 1
        pendingJobs.append(QueuedJob(
            key: jobKey,
            displayScale: 2.0,
            priority: .thumbnail,
            sequence: nextJobSequence,
            completions: [completion]
        ))

        // Cap queued thumbnail backlog so fast scrolling a 500-page Pages sidebar never stalls on obsolete thumbs
        let maxQueuedThumbs = 28
        var queuedThumbIndices: [Int] = []
        for (idx, j) in pendingJobs.enumerated() where j.priority == .thumbnail {
            queuedThumbIndices.append(idx)
        }
        if queuedThumbIndices.count > maxQueuedThumbs {
            let excess = queuedThumbIndices.count - maxQueuedThumbs
            let toDrop = queuedThumbIndices.prefix(excess).sorted(by: >)
            for idx in toDrop {
                let removed = pendingJobs.remove(at: idx)
                if case .thumb(let tKey) = removed.key {
                    inFlightThumbCompletions.removeValue(forKey: tKey)
                }
            }
        }

        let shouldStartLoop = !isRenderLoopActive
        if shouldStartLoop { isRenderLoopActive = true }
        lock.unlock()

        if shouldStartLoop {
            renderQueue.async { [weak self] in
                self?.drainRenderQueue()
            }
        }
        return nil
    }

    /// Runs strictly on `renderQueue`, draining queued tile/thumbnail jobs in priority order
    /// and skipping any stale jobs cancelled by viewport changes or cache resets.
    private func drainRenderQueue() {
        while true {
            lock.lock()
            guard !pendingJobs.isEmpty else {
                isRenderLoopActive = false
                lock.unlock()
                return
            }

            // Pick highest-priority job (lowest rawValue); for thumbnails prefer most recent (LIFO),
            // for visible tiles & prefetches preserve FIFO order within the same priority.
            var bestIdx = 0
            for idx in 1..<pendingJobs.count {
                let lhs = pendingJobs[idx]
                let rhs = pendingJobs[bestIdx]
                if lhs.priority < rhs.priority {
                    bestIdx = idx
                } else if lhs.priority == rhs.priority {
                    if lhs.priority == .thumbnail {
                        if lhs.sequence > rhs.sequence { bestIdx = idx }
                    } else if lhs.sequence < rhs.sequence {
                        bestIdx = idx
                    }
                }
            }
            let job = pendingJobs.remove(at: bestIdx)
            let startGen = cacheGeneration

            // Re-check staleness before doing any rasterization work
            if case .tile(let tileKey) = job.key, hasViewportFocus {
                let styleMatches = (tileKey.bucketIndex == activeBucketIndex && tileKey.smartInvert == activeSmartInvert)
                let stillRelevant: Bool
                switch job.priority {
                case .visibleMissing, .visibleUpgrade:
                    stillRelevant = styleMatches && activeVisiblePages.contains(tileKey.pageIndex)
                case .prefetch:
                    stillRelevant = styleMatches && (activeAdjacentPages.contains(tileKey.pageIndex) || activeVisiblePages.contains(tileKey.pageIndex))
                case .thumbnail:
                    stillRelevant = true
                }
                if !stillRelevant {
                    inFlightTileCompletions.removeValue(forKey: tileKey)
                    lock.unlock()
                    continue
                }
            }
            lock.unlock()

            switch job.key {
            case .tile(let key):
                let bucketScale = Self.zoomBuckets[key.bucketIndex]
                let rawPixelScale = bucketScale * job.displayScale
                let rendered: CGImage? = autoreleasepool {
                    if let kitDoc = self.resolvedPDFKitDocumentOnRenderQueue(),
                       let kitPage = kitDoc.page(at: key.pageIndex) {
                        let ptSize: CGSize
                        if self.pageSizes.indices.contains(key.pageIndex) {
                            ptSize = CGSize(width: self.pageSizes[key.pageIndex].x, height: self.pageSizes[key.pageIndex].y)
                        } else {
                            ptSize = Self.effectivePageSize(for: kitPage)
                        }
                        let maxPt = max(ptSize.width, ptSize.height, 1)
                        let cappedScale = min(rawPixelScale, Self.maxTilePixelDimension / maxPt)
                        let pxW = max(2, Int((ptSize.width * cappedScale).rounded()))
                        let pxH = max(2, Int((ptSize.height * cappedScale).rounded()))
                        return Self.renderPageCGImage(
                            page: kitPage,
                            pixelWidth: pxW,
                            pixelHeight: pxH,
                            smartInvert: key.smartInvert
                        )
                    } else if let doc = self.resolvedCGPDFDocument(),
                              let page = doc.page(at: key.pageIndex + 1) {
                        let ptSize: CGSize
                        if self.pageSizes.indices.contains(key.pageIndex) {
                            ptSize = CGSize(width: self.pageSizes[key.pageIndex].x, height: self.pageSizes[key.pageIndex].y)
                        } else {
                            ptSize = Self.effectivePageSize(for: page)
                        }
                        let maxPt = max(ptSize.width, ptSize.height, 1)
                        let cappedScale = min(rawPixelScale, Self.maxTilePixelDimension / maxPt)
                        let pxW = max(2, Int((ptSize.width * cappedScale).rounded()))
                        let pxH = max(2, Int((ptSize.height * cappedScale).rounded()))
                        return Self.renderPageCGImage(
                            page: page,
                            pixelWidth: pxW,
                            pixelHeight: pxH,
                            smartInvert: key.smartInvert
                        )
                    }
                    return nil
                }

                var shouldNotify = false
                var callbacks: [@MainActor () -> Void] = []
                lock.lock()
                if let extra = inFlightTileCompletions.removeValue(forKey: key) {
                    callbacks = job.completions + extra
                } else {
                    callbacks = job.completions
                }
                if let cgImg = rendered, cacheGeneration == startGen {
                    insertTileUnlocked(cgImg, for: key)
                    shouldNotify = true
                }
                lock.unlock()

                if shouldNotify {
                    let allCallbacks = callbacks
                    Task { @MainActor in
                        for cb in allCallbacks { cb() }
                    }
                }

            case .thumb(let key):
                let rendered: CGImage? = autoreleasepool {
                    if let kitDoc = self.resolvedPDFKitDocumentOnRenderQueue(),
                       let kitPage = kitDoc.page(at: key.pageIndex) {
                        let ptSize = Self.effectivePageSize(for: kitPage)
                        let aspect = ptSize.height / max(ptSize.width, 1)
                        // Render at 2x for crisp Retina thumbnails (~240px wide)
                        let pxW = Int((Self.thumbnailTargetWidthPt * 2).rounded())
                        let pxH = max(2, min(480, Int((CGFloat(pxW) * aspect).rounded())))
                        return Self.renderPageCGImage(
                            page: kitPage,
                            pixelWidth: pxW,
                            pixelHeight: pxH,
                            smartInvert: key.smartInvert
                        )
                    } else if let doc = self.resolvedCGPDFDocument(),
                              let page = doc.page(at: key.pageIndex + 1) {
                        let ptSize = Self.effectivePageSize(for: page)
                        let aspect = ptSize.height / max(ptSize.width, 1)
                        // Render at 2x for crisp Retina thumbnails (~240px wide)
                        let pxW = Int((Self.thumbnailTargetWidthPt * 2).rounded())
                        let pxH = max(2, min(480, Int((CGFloat(pxW) * aspect).rounded())))
                        return Self.renderPageCGImage(
                            page: page,
                            pixelWidth: pxW,
                            pixelHeight: pxH,
                            smartInvert: key.smartInvert
                        )
                    }
                    return nil
                }

                var shouldNotify = false
                var callbacks: [@MainActor () -> Void] = []
                lock.lock()
                if let extra = inFlightThumbCompletions.removeValue(forKey: key) {
                    callbacks = job.completions + extra
                } else {
                    callbacks = job.completions
                }
                if let cgImg = rendered, cacheGeneration == startGen {
                    insertThumbUnlocked(cgImg, for: key)
                    shouldNotify = true
                }
                lock.unlock()

                if shouldNotify {
                    let allCallbacks = callbacks
                    Task { @MainActor in
                        for cb in allCallbacks { cb() }
                    }
                }
            }
        }
    }

    func clearCaches() {
        lock.lock()
        cacheGeneration &+= 1
        tileCache.removeAll()
        tileByteCosts.removeAll()
        tileCacheBytes = 0
        tileLRUOrder.removeAll()
        thumbCGImages.removeAll()
        thumbByteCosts.removeAll()
        thumbCacheBytes = 0
        thumbLRUOrder.removeAll()
        pendingJobs.removeAll()
        inFlightTileCompletions.removeAll()
        inFlightThumbCompletions.removeAll()
        for item in debouncedWorkItems.values { item.cancel() }
        debouncedWorkItems.removeAll()
        _cgPDFDocument = nil
        cgPDFDocumentLoaded = false
        lock.unlock()

        renderQueue.async { [weak self] in
            self?.pdfKitDocument = nil
            self?.pdfKitDocumentLoaded = false
        }

        Self.metadataDocumentCache.remove(for: dataFingerprint)
        PDFTextEngine.clearCache(for: dataFingerprint)
    }

    /// Trims cached PDF tiles, thumbnails, and optionally parsed `PDFDocument` instances under
    /// OS memory pressure or when entering the background.
    func trimForMemoryPressure(keepVisiblePages: Bool) {
        lock.lock()
        thumbCGImages.removeAll()
        thumbByteCosts.removeAll()
        thumbCacheBytes = 0
        thumbLRUOrder.removeAll()

        if !keepVisiblePages {
            cacheGeneration &+= 1
            tileCache.removeAll()
            tileByteCosts.removeAll()
            tileCacheBytes = 0
            tileLRUOrder.removeAll()
            pendingJobs.removeAll()
            inFlightTileCompletions.removeAll()
            inFlightThumbCompletions.removeAll()
            for item in debouncedWorkItems.values { item.cancel() }
            debouncedWorkItems.removeAll()
            _cgPDFDocument = nil
            cgPDFDocumentLoaded = false
            lock.unlock()

            renderQueue.async { [weak self] in
                self?.pdfKitDocument = nil
                self?.pdfKitDocumentLoaded = false
            }
            return
        }

        let keepPages = activeVisiblePages
        let dropKeys = tileCache.keys.filter { !keepPages.contains($0.pageIndex) }
        for k in dropKeys {
            tileCache.removeValue(forKey: k)
            if let cost = tileByteCosts.removeValue(forKey: k) {
                tileCacheBytes = max(0, tileCacheBytes - cost)
            }
        }
        tileLRUOrder.removeAll { !keepPages.contains($0.pageIndex) }
        lock.unlock()
    }

    // MARK: - Byte-Budgeted LRU Maintenance (Lock Held)

    private static func imageByteCost(_ image: CGImage) -> Int {
        let rowBytes = image.bytesPerRow > 0 ? image.bytesPerRow : image.width * 4
        return max(1, rowBytes * image.height)
    }

    private func touchLRUUnlocked(_ key: TileKey) {
        if let idx = tileLRUOrder.firstIndex(of: key) {
            tileLRUOrder.remove(at: idx)
        }
        tileLRUOrder.append(key)
    }

    private func insertTileUnlocked(_ image: CGImage, for key: TileKey) {
        if let oldCost = tileByteCosts[key] {
            tileCacheBytes = max(0, tileCacheBytes - oldCost)
        }
        let cost = Self.imageByteCost(image)
        tileCache[key] = image
        tileByteCosts[key] = cost
        tileCacheBytes += cost
        touchLRUUnlocked(key)

        while (tileCacheBytes > Self.maxTileCacheBytes && tileLRUOrder.count > 1)
                || tileLRUOrder.count > Self.maxCachedTiles {
            // Prefer evicting the oldest non-visible tile so currently displayed pages stay crisp
            let evictIdx = tileLRUOrder.firstIndex(where: { $0 != key && !activeVisiblePages.contains($0.pageIndex) })
                ?? tileLRUOrder.firstIndex(where: { $0 != key })
                ?? 0
            let evicted = tileLRUOrder.remove(at: evictIdx)
            tileCache.removeValue(forKey: evicted)
            if let old = tileByteCosts.removeValue(forKey: evicted) {
                tileCacheBytes = max(0, tileCacheBytes - old)
            }
        }
    }

    private func touchThumbLRUUnlocked(_ key: ThumbKey) {
        if let idx = thumbLRUOrder.firstIndex(of: key) {
            thumbLRUOrder.remove(at: idx)
        }
        thumbLRUOrder.append(key)
    }

    private func insertThumbUnlocked(_ image: CGImage, for key: ThumbKey) {
        if let oldCost = thumbByteCosts[key] {
            thumbCacheBytes = max(0, thumbCacheBytes - oldCost)
        }
        let cost = Self.imageByteCost(image)
        thumbCGImages[key] = image
        thumbByteCosts[key] = cost
        thumbCacheBytes += cost
        touchThumbLRUUnlocked(key)

        while (thumbCacheBytes > Self.maxThumbCacheBytes && thumbLRUOrder.count > 1)
                || thumbLRUOrder.count > Self.maxCachedThumbs {
            let evicted = thumbLRUOrder.removeFirst()
            thumbCGImages.removeValue(forKey: evicted)
            if let old = thumbByteCosts.removeValue(forKey: evicted) {
                thumbCacheBytes = max(0, thumbCacheBytes - old)
            }
        }
    }

    // MARK: - PDFKit & CoreGraphics PDF Page Rasterizers

    /// Draws `PDFKit.PDFPage` scaled to fill `targetRect` identically to macOS Preview, including
    /// all PDF annotations (`/Annots` — PencilKit/Freeform ink, markup, stamps, form widgets,
    /// appearance streams `/AP`), OCG layers, and rotation/cropBox handling.
    static func drawPDFPage(_ page: PDFPage, into targetRect: CGRect, in ctx: CGContext) {
        let box = effectiveBoxType(for: page)
        let natSize = effectivePageSize(for: page)
        guard natSize.width > 0, natSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else { return }

        page.displaysAnnotations = true

        let scale = min(targetRect.width / natSize.width, targetRect.height / natSize.height)
        let fittedW = natSize.width * scale
        let fittedH = natSize.height * scale
        let dx = targetRect.minX + (targetRect.width - fittedW) / 2
        let dy = targetRect.minY + (targetRect.height - fittedH) / 2

        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: dx, y: dy)
        ctx.scaleBy(x: scale, y: scale)
        ctx.interpolationQuality = .high

        // Fast path: 99.9% of pages have no soft-masked annotation appearance streams.
        guard let cgPage = page.pageRef,
              PDFStandaloneAppearanceBuilder.pageHasSoftMaskAnnotation(cgPage) else {
            // Do NOT also concatenate `page.transform(for: box)` — `PDFPage.draw(with: box, to: ctx)`
            // already applies box origin translation and page rotation internally.
            page.draw(with: box, to: ctx)
            ctx.restoreGState()
            return
        }

        // Soft-mask path: draw base page `/Contents` first (some PDFs paint an opaque white background
        // inside `/Contents`), then draw annotations in exact back-to-front `/Annots` Z-order.
        let cgBox: CGPDFBox = (box == .cropBox) ? .cropBox : .mediaBox
        let natRect = CGRect(origin: .zero, size: natSize)
        let extraRot = Int32(((page.rotation - Int(cgPage.rotationAngle)) % 360 + 360) % 360)
        let unitTransform = cgPage.getDrawingTransform(cgBox, rect: natRect, rotate: extraRot, preserveAspectRatio: true)

        ctx.saveGState()
        ctx.concatenate(unitTransform)
        ctx.drawPDFPage(cgPage)
        ctx.restoreGState()

        let kitAnnots = page.annotations
        var annotsArr: CGPDFArrayRef?
        if let pageDict = cgPage.dictionary,
           CGPDFDictionaryGetArray(pageDict, "Annots", &annotsArr),
           let annotsArr {
            let count = CGPDFArrayGetCount(annotsArr)
            let exactMatch = (kitAnnots.count == count)
            for i in 0..<count {
                var annotDict: CGPDFDictionaryRef?
                guard CGPDFArrayGetDictionary(annotsArr, i, &annotDict), let annotDict else { continue }
                var flags: CGPDFInteger = 0
                _ = CGPDFDictionaryGetInteger(annotDict, "F", &flags)
                if (flags & 2) != 0 || (flags & 32) != 0 { continue } // Hidden or NoView
                var subtypePtr: UnsafePointer<CChar>?
                if CGPDFDictionaryGetName(annotDict, "Subtype", &subtypePtr),
                   let subtypePtr,
                   String(cString: subtypePtr) == "Popup" {
                    continue
                }
                if exactMatch && !kitAnnots[i].shouldDisplay {
                    continue
                }

                let apStream = PDFStandaloneAppearanceBuilder.resolveNormalAppearanceStream(for: annotDict)
                let needsStandalone: Bool = apStream.map {
                    var visited = Set<CGPDFStreamRef>()
                    return PDFStandaloneAppearanceBuilder.formStreamContainsSoftMask($0, visited: &visited)
                } ?? false

                if (needsStandalone || !exactMatch),
                   let apStream,
                   let annotRect = PDFStandaloneAppearanceBuilder.getRect(annotDict, key: "Rect"),
                   annotRect.width > 1e-6,
                   annotRect.height > 1e-6,
                   let built = PDFStandaloneAppearanceBuilder.buildStandaloneAppearance(for: apStream),
                   let standalonePage = built.document.page(at: 1) {
                    let tBox = built.transformedBox
                    let sx = annotRect.width / tBox.width
                    let sy = annotRect.height / tBox.height
                    let tx = annotRect.minX - tBox.minX * sx
                    let ty = annotRect.minY - tBox.minY * sy

                    ctx.saveGState()
                    ctx.concatenate(unitTransform)
                    ctx.clip(to: annotRect)
                    ctx.concatenate(CGAffineTransform(a: sx, b: 0, c: 0, d: sy, tx: tx, ty: ty))
                    ctx.drawPDFPage(standalonePage)
                    ctx.restoreGState()
                } else if exactMatch {
                    // IMPORTANT: `PDFAnnotation.draw(with: box, in: ctx)` ALREADY applies
                    // `page.transform(for: box)` internally. Do NOT concatenate `unitTransform` here.
                    ctx.saveGState()
                    kitAnnots[i].draw(with: box, in: ctx)
                    ctx.restoreGState()
                }
            }

            if !exactMatch {
                for kitAnnot in kitAnnots where kitAnnot.shouldDisplay && !kitAnnot.hasAppearanceStream {
                    ctx.saveGState()
                    kitAnnot.draw(with: box, in: ctx)
                    ctx.restoreGState()
                }
            }
        } else {
            for kitAnnot in kitAnnots where kitAnnot.shouldDisplay {
                ctx.saveGState()
                kitAnnot.draw(with: box, in: ctx)
                ctx.restoreGState()
            }
        }

        ctx.restoreGState()
    }

    static func renderPageCGImage(
        page: PDFPage,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        guard pixelWidth > 0, pixelHeight > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pixelWidth,
            height: pixelHeight,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        let targetRect = CGRect(x: 0, y: 0, width: CGFloat(pixelWidth), height: CGFloat(pixelHeight))
        ctx.setFillColor(CGColor(gray: 1.0, alpha: 1.0))
        ctx.fill(targetRect)

        drawPDFPage(page, into: targetRect, in: ctx)

        guard let baseImage = ctx.makeImage() else { return nil }
        if !smartInvert {
            return baseImage
        }
        return applySmartInvert(to: baseImage) ?? baseImage
    }

    /// Convenience helper to rasterize page `pageIndex` from raw PDF bytes via `PDFKit` (with
    /// `CGPDFDocument` fallback), unlocking owner-encrypted / session-password PDFs automatically.
    static func renderPageCGImage(
        pdfData: Data,
        pageIndex: Int,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        if let rendered: CGImage = withSharedMetadataDocument(for: pdfData, { kitDoc -> CGImage? in
            guard let kitPage = kitDoc.page(at: pageIndex) else { return nil }
            return renderPageCGImage(
                page: kitPage,
                pixelWidth: pixelWidth,
                pixelHeight: pixelHeight,
                smartInvert: smartInvert
            )
        }).flatMap({ $0 }) {
            return rendered
        }
        if let cgDoc = openUnlockedCGPDFDocument(from: pdfData),
           let cgPage = cgDoc.page(at: pageIndex + 1) {
            return renderPageCGImage(
                page: cgPage,
                pixelWidth: pixelWidth,
                pixelHeight: pixelHeight,
                smartInvert: smartInvert
            )
        }
        return nil
    }

    /// Draws `page` scaled to fill `targetRect` (preserving aspect ratio, centered if aspect differs).
    /// Unlike `CGPDFPage.getDrawingTransform` alone—which Apple's CoreGraphics clamps to scale ≤ 1.0
    /// (causing Retina/zoomed bitmaps to shrink toward the center!)—this computes the 1:1 natural-size
    /// box/rotation transform first and then scales explicitly to `targetRect` at any magnification.
    static func drawPDFPage(_ page: CGPDFPage, into targetRect: CGRect, in ctx: CGContext) {
        let boxType = effectiveBoxType(for: page)
        let natSize = effectivePageSize(for: page)
        guard natSize.width > 0, natSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else { return }

        let natRect = CGRect(origin: .zero, size: natSize)
        let unitTransform = page.getDrawingTransform(boxType, rect: natRect, rotate: 0, preserveAspectRatio: true)

        let scale = min(targetRect.width / natSize.width, targetRect.height / natSize.height)
        let fittedW = natSize.width * scale
        let fittedH = natSize.height * scale
        let dx = targetRect.minX + (targetRect.width - fittedW) / 2
        let dy = targetRect.minY + (targetRect.height - fittedH) / 2

        ctx.saveGState()
        ctx.clip(to: targetRect)
        ctx.translateBy(x: dx, y: dy)
        ctx.scaleBy(x: scale, y: scale)
        ctx.concatenate(unitTransform)
        ctx.interpolationQuality = .high
        ctx.drawPDFPage(page)
        ctx.restoreGState()
    }

    static func renderPageCGImage(
        page: CGPDFPage,
        pixelWidth: Int,
        pixelHeight: Int,
        smartInvert: Bool
    ) -> CGImage? {
        guard pixelWidth > 0, pixelHeight > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pixelWidth,
            height: pixelHeight,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }

        let targetRect = CGRect(x: 0, y: 0, width: CGFloat(pixelWidth), height: CGFloat(pixelHeight))
        ctx.setFillColor(CGColor(gray: 1.0, alpha: 1.0))
        ctx.fill(targetRect)

        drawPDFPage(page, into: targetRect, in: ctx)

        guard let baseImage = ctx.makeImage() else { return nil }
        if !smartInvert {
            return baseImage
        }
        return applySmartInvert(to: baseImage) ?? baseImage
    }

    /// Smart-inverts a PDF page bitmap for comfortable dark-mode reading:
    /// inverts luminance (white paper -> dark paper, black text -> light text) while rotating
    /// hue by 180° so colored charts, photos, and diagrams keep their natural hues.
    static func applySmartInvert(to image: CGImage) -> CGImage? {
        let ciInput = CIImage(cgImage: image)
        guard let invertFilter = CIFilter(name: "CIColorInvert") else { return nil }
        invertFilter.setValue(ciInput, forKey: kCIInputImageKey)
        guard var output = invertFilter.outputImage else { return nil }

        if let hueFilter = CIFilter(name: "CIHueAdjust") {
            hueFilter.setValue(output, forKey: kCIInputImageKey)
            hueFilter.setValue(Float.pi, forKey: kCIInputAngleKey)
            if let hueOut = hueFilter.outputImage {
                output = hueOut
            }
        }
        return sharedCIContext.createCGImage(output, from: ciInput.extent)
    }

    private static func platformImage(from cgImage: CGImage) -> PlatformImage {
        #if os(macOS)
        return NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width / 2, height: cgImage.height / 2))
        #else
        return UIImage(cgImage: cgImage, scale: 2.0, orientation: .up)
        #endif
    }
}

/// Shared CoreGraphics renderer for Bounded PDF Canvas Mode used identically on macOS and iOS.
nonisolated enum PDFCanvasRenderer {
    static func deskBackdropCGColor(isDarkMode: Bool) -> CGColor {
        if isDarkMode {
            return CGColor(red: 26.0 / 255.0, green: 27.0 / 255.0, blue: 30.0 / 255.0, alpha: 1.0)
        } else {
            return CGColor(red: 235.0 / 255.0, green: 236.0 / 255.0, blue: 240.0 / 255.0, alpha: 1.0)
        }
    }

    static func deskBackdropColor(isDarkMode: Bool) -> Color {
        if isDarkMode {
            return Color(red: 26.0 / 255.0, green: 27.0 / 255.0, blue: 30.0 / 255.0)
        } else {
            return Color(red: 235.0 / 255.0, green: 236.0 / 255.0, blue: 240.0 / 255.0)
        }
    }

    static func pagePaperCGColor(for appearance: PDFPageAppearance) -> CGColor {
        switch appearance {
        case .original:
            return CGColor(gray: 1.0, alpha: 1.0)
        case .dim:
            return CGColor(red: 228.0 / 255.0, green: 225.0 / 255.0, blue: 220.0 / 255.0, alpha: 1.0)
        case .smartInvert:
            return CGColor(red: 24.0 / 255.0, green: 24.0 / 255.0, blue: 27.0 / 255.0, alpha: 1.0)
        }
    }

    /// Draws all visible PDF pages and their strictly page-clipped annotations in canvas coordinates.
    /// `ctx` must already have the viewport `(offset, scale)` transform applied.
    @MainActor
    static func drawCommittedPDFScene(
        in ctx: CGContext,
        model: DrawingModel,
        pdf: PDFCanvasDocument,
        visibleCanvasRect: CGRect,
        scale: CGFloat,
        displayScale: CGFloat,
        pathCache: StrokePathCache
    ) {
        let visiblePages = pdf.visiblePageIndices(
            in: visibleCanvasRect,
            activeSinglePage: model.currentPDFPageIndex
        )
        guard !visiblePages.isEmpty else { return }

        let isDark = model.appSettings.isDarkMode
        let appearance = pdf.appearance
        let pageLabelBg = pagePaperCGColor(for: appearance)
        let penPresets = model.penPresets
        let sharpiePresets = model.sharpiePresets
        let highlighterPresets = model.highlighterPresets
        let fillPresets = model.fillPresets
        let shapePresets = model.shapePresets
        let textPresets = model.textPresets
        let eraserWidth = model.eraserSettings.size / max(scale, 0.01)

        model.spatialGrid.sync(with: model.strokes)

        if let cache = model.pdfCache {
            cache.updateViewportFocus(visiblePages: visiblePages, targetScale: scale, appearance: appearance)
        }
        PDFTextEngine.prewarmPages(visiblePages, in: pdf.pdfData)

        for pageIdx in visiblePages {
            let pageRect = pdf.pageRect(at: pageIdx)
            guard !pageRect.isEmpty else { continue }

            // 1. Optional drop shadow + page paper backing
            ctx.saveGState()
            if model.appSettings.showPDFPageShadow {
                let shadowColor = isDark
                    ? CGColor(red: 0, green: 0, blue: 0, alpha: 0.55)
                    : CGColor(red: 0, green: 0, blue: 0, alpha: 0.16)
                ctx.setShadow(offset: CGSize(width: 0, height: 3), blur: 12, color: shadowColor)
            }
            ctx.setFillColor(pagePaperCGColor(for: appearance))
            ctx.fill(pageRect)
            ctx.restoreGState()

            // 2. Cached PDF page bitmap (never flashes blank; schedules lazy crisp tile if needed)
            if let cache = model.pdfCache {
                let tileHit = cache.bestCachedTile(for: pageIdx, targetScale: scale, appearance: appearance)
                if let tile = tileHit {
                    ctx.saveGState()
                    ctx.clip(to: pageRect)
                    ctx.translateBy(x: pageRect.minX, y: pageRect.maxY)
                    ctx.scaleBy(x: 1, y: -1)
                    ctx.interpolationQuality = .high
                    ctx.draw(tile.image, in: CGRect(origin: .zero, size: pageRect.size))
                    ctx.restoreGState()
                }
                if tileHit == nil || (tileHit?.isExact == false && !model.isPDFScrollingFast) {
                    cache.scheduleRenderIfNeeded(
                        pageIndex: pageIdx,
                        targetScale: scale,
                        displayScale: displayScale,
                        appearance: appearance,
                        hasFallback: tileHit != nil
                    ) { [weak model] in
                        model?.notifyPDFTileRendered()
                    }
                }
            }

            // Soft dimming veil for `.dim` appearance (non-destructive, zero re-render cost)
            if appearance == .dim {
                ctx.saveGState()
                ctx.setFillColor(CGColor(red: 0.14, green: 0.12, blue: 0.10, alpha: 0.13))
                ctx.fill(pageRect)
                ctx.restoreGState()
            }

            // Crisp hairline page border
            ctx.saveGState()
            let borderColor = isDark
                ? CGColor(gray: 1.0, alpha: 0.12)
                : CGColor(gray: 0.0, alpha: 0.12)
            ctx.setStrokeColor(borderColor)
            ctx.setLineWidth(1.0 / max(scale, 0.25))
            ctx.stroke(pageRect)
            ctx.restoreGState()

            // 3. Strictly clip all user annotations to this page's rect
            ctx.saveGState()
            ctx.clip(to: pageRect)

            // Phase 1: Text-snapped markups (highlight / underline / strikethrough), search matches & live text selection
            if !pdf.textMarkups.isEmpty {
                PDFTextEngine.drawTextMarkups(
                    pdf.textMarkups,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    appearance: appearance,
                    in: ctx
                )
            }
            if !model.pdfSearchMatches.isEmpty {
                PDFTextEngine.drawSearchHighlights(
                    model.pdfSearchMatches,
                    activeMatchId: model.activePDFSearchMatchId,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    in: ctx
                )
            }
            if let liveSel = model.activePDFTextSelection {
                PDFTextEngine.drawLiveTextSelection(liveSel, forPage: pageIdx, pageRect: pageRect, in: ctx)
            }

            let liveHighlighter: Stroke? = (model.currentStroke?.isHighlighter == true && model.activeDrawingPDFPageIndex == pageIdx)
                ? model.currentStroke
                : nil
            let pageStrokeIndices = model.spatialGrid.queryIndices(in: pageRect)
            let pageStrokes: [Stroke] = pageStrokeIndices.compactMap { idx in
                let s = model.strokes[idx]
                return s.isEraser ? nil : s
            }
            StrokeRenderer.drawCanvasItemsInZOrder(
                in: ctx,
                strokes: pageStrokes,
                placedImages: model.placedImages,
                fills: model.fills,
                shapes: model.shapes,
                textLabels: model.textLabels,
                penPresets: penPresets,
                sharpiePresets: sharpiePresets,
                highlighterPresets: highlighterPresets,
                fillPresets: fillPresets,
                shapePresets: shapePresets,
                textPresets: textPresets,
                isDarkMode: appearance == .smartInvert,
                canvasBackgroundColor: pageLabelBg,
                pdfPageAppearance: appearance,
                visibleRect: pageRect,
                imageLookup: { img in
                    if let hit = model.imageCache[img.id] { return hit }
                    if let decoded = ImageDecodeHelper.decodeForCanvas(img) {
                        model.imageCache[img.id] = decoded
                        return decoded
                    }
                    return nil
                },
                pathLookup: { stroke in
                    if stroke.id == liveHighlighter?.id { return nil }
                    return pathCache.entry(for: stroke)?.cgPath
                },
                skipTextId: model.isEditingText ? model.editingTextId : nil,
                skipEraserStrokes: true,
                eraserWidthOverride: eraserWidth,
                extraLiveHighlighterStroke: liveHighlighter
            )

            // Phase 2: Loupes, Sticky Notes & Redaction overlays
            if !pdf.loupes.isEmpty {
                let pageImg = model.pdfCache?.bestCachedTile(for: pageIdx, targetScale: scale, appearance: appearance)?.image
                PDFMarkupCanvasRenderer.drawLoupes(
                    pdf.loupes,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    pageImage: pageImg,
                    in: ctx
                )
            }
            if !pdf.stickyNotes.isEmpty {
                PDFMarkupCanvasRenderer.drawStickyNotes(
                    pdf.stickyNotes,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    in: ctx
                )
            }
            if !pdf.redactions.isEmpty {
                PDFMarkupCanvasRenderer.drawRedactions(
                    pdf.redactions,
                    forPage: pageIdx,
                    pageRect: pageRect,
                    isPreview: true,
                    in: ctx
                )
            }

            ctx.restoreGState()
        }

        if let cache = model.pdfCache, !model.isPDFScrollingFast {
            cache.prefetchAdjacentPages(
                around: visiblePages,
                targetScale: scale,
                displayScale: displayScale,
                appearance: appearance
            )
        }

        pathCache.pruneIfNeeded(strokes: model.strokes)
    }
}
