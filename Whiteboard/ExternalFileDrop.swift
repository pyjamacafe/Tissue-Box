import Foundation
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

enum DroppedFileKind: Equatable, Sendable {
    case wb
    case pdf
    case markdown
    case image
}

struct DroppedFilePayload: Sendable {
    let kind: DroppedFileKind
    let url: URL?
    let imageData: Data?
    let isTemporaryCopy: Bool
}

nonisolated enum ExternalFileDrop {
    static let documentExtensions: Set<String> = ["wb", "pdf", "md", "markdown"]
    static let imageExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg",
        "avif", "ico", "tif", "tiff", "heic", "heif"
    ]

    static var wbType: UTType {
        UTType("com.tissuebox.wb") ?? UTType(filenameExtension: "wb") ?? .data
    }

    static var markdownType: UTType {
        UTType("net.daringfireball.markdown") ?? UTType(filenameExtension: "md") ?? .plainText
    }

    private static var markdownExtensionTypes: [UTType] {
        var out: [UTType] = [markdownType]
        if let md = UTType(filenameExtension: "md"), !out.contains(md) {
            out.append(md)
        }
        if let markdown = UTType(filenameExtension: "markdown"), !out.contains(markdown) {
            out.append(markdown)
        }
        return out
    }

    static var documentDropUTTypes: [UTType] {
        var types: [UTType] = [.fileURL, wbType, .pdf]
        for mdType in markdownExtensionTypes where !types.contains(mdType) {
            types.append(mdType)
        }
        return types
    }

    static var canvasDropUTTypes: [UTType] {
        documentDropUTTypes + [.image]
    }

    static var folderDropUTTypes: [UTType] {
        documentDropUTTypes + [.utf8PlainText, .plainText]
    }

    static func normalizeFileURL(_ url: URL) -> URL? {
        guard url.isFileURL else { return nil }
        let resolved = (url as NSURL).filePathURL ?? url
        return resolved.standardizedFileURL
    }

    static func extractURL(from item: Any?) -> URL? {
        if let url = item as? URL {
            return normalizeFileURL(url)
        }
        if let nsurl = item as? NSURL {
            return normalizeFileURL(nsurl as URL)
        }
        if let data = item as? Data {
            if let text = String(data: data, encoding: .utf8),
               let parsed = extractURL(fromString: text) {
                return parsed
            }
            var trimmed = data
            while let last = trimmed.last,
                  last == 0 || last == 0x0A || last == 0x0D || last == 0x20 || last == 0x09 {
                trimmed.removeLast()
            }
            if !trimmed.isEmpty,
               let direct = URL(dataRepresentation: trimmed, relativeTo: nil),
               let normalized = normalizeFileURL(direct) {
                return normalized
            }
        }
        if let str = item as? String {
            return extractURL(fromString: str)
        }
        if let nsstr = item as? NSString {
            return extractURL(fromString: nsstr as String)
        }
        return nil
    }

    private static func extractURL(fromString raw: String) -> URL? {
        let firstLine = raw
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty })
        guard let candidate = firstLine else { return nil }
        if let parsed = URL(string: candidate), let normalized = normalizeFileURL(parsed) {
            return normalized
        }
        if candidate.hasPrefix("/") {
            return normalizeFileURL(URL(fileURLWithPath: candidate))
        }
        return nil
    }

    static func classify(url: URL) -> DroppedFileKind? {
        if let values = try? url.resourceValues(forKeys: [.isDirectoryKey]),
           values.isDirectory == true {
            return nil
        }
        let ext = url.pathExtension.lowercased()
        if ext == "wb" { return .wb }
        if ext == "pdf" { return .pdf }
        if ext == "md" || ext == "markdown" { return .markdown }
        if imageExtensions.contains(ext) { return .image }
        if !ext.isEmpty, let utType = UTType(filenameExtension: ext) {
            if utType.conforms(to: .pdf) { return .pdf }
            if utType.conforms(to: .image) { return .image }
        }
        return nil
    }

    static func hasSupportedDocumentProvider(_ providers: [NSItemProvider]) -> Bool {
        hasFileProvider(providers, allowImages: false)
    }

    static func hasFileProvider(_ providers: [NSItemProvider], allowImages: Bool) -> Bool {
        let accepted = allowImages ? canvasDropUTTypes : documentDropUTTypes
        return providers.contains { provider in
            accepted.contains { type in
                provider.hasItemConformingToTypeIdentifier(type.identifier)
            }
        }
    }

    private static func copyToTemporaryFile(sourceURL: URL, fallbackExtension: String) -> URL? {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent("TissueBoxDrops-\(UUID().uuidString)", isDirectory: true)
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            var fileName = sourceURL.lastPathComponent
            if fileName.isEmpty || fileName == "/" {
                fileName = "Dropped.\(fallbackExtension)"
            } else if sourceURL.pathExtension.isEmpty && !fallbackExtension.isEmpty {
                fileName += ".\(fallbackExtension)"
            }
            let dest = dir.appendingPathComponent(fileName)
            try fm.copyItem(at: sourceURL, to: dest)
            return dest
        } catch {
            return nil
        }
    }

    static func cleanupTemporaryCopyIfNeeded(_ payload: DroppedFilePayload) {
        guard payload.isTemporaryCopy, let url = payload.url else { return }
        let parent = url.deletingLastPathComponent()
        if parent.lastPathComponent.hasPrefix("TissueBoxDrops-") {
            try? FileManager.default.removeItem(at: parent)
        } else {
            try? FileManager.default.removeItem(at: url)
        }
    }

    private final class Collector: @unchecked Sendable {
        private let lock = NSLock()
        private var slots: [Int: DroppedFilePayload] = [:]
        private var unsupported: Int = 0

        func record(_ payload: DroppedFilePayload, at index: Int) {
            lock.lock()
            slots[index] = payload
            lock.unlock()
        }

        func recordUnsupported() {
            lock.lock()
            unsupported += 1
            lock.unlock()
        }

        func finalize(count: Int) -> ([DroppedFilePayload], Int) {
            lock.lock()
            defer { lock.unlock() }
            let ordered = (0..<count).compactMap { slots[$0] }
            return (ordered, unsupported)
        }
    }

    @discardableResult
    static func loadDroppedFiles(
        from providers: [NSItemProvider],
        allowImages: Bool,
        completion: @escaping @MainActor (_ payloads: [DroppedFilePayload], _ unsupportedCount: Int) -> Void
    ) -> Bool {
        guard !providers.isEmpty else { return false }

        let group = DispatchGroup()
        let collector = Collector()
        var acceptedAny = false
        let mdTypes = markdownExtensionTypes

        for (idx, provider) in providers.enumerated() {
            // 1. Prefer file URLs first so macOS Finder drops keep their real disk path for live reload.
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                acceptedAny = true
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                    defer { group.leave() }
                    guard let url = extractURL(from: item),
                          let kind = classify(url: url) else {
                        collector.recordUnsupported()
                        return
                    }
                    if kind == .image && !allowImages {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: kind, url: url, imageData: nil, isTemporaryCopy: false),
                        at: idx
                    )
                }
                continue
            }

            // 2. Direct file representations (e.g. iPadOS Files.app drag-and-drop without fileURL).
            if provider.hasItemConformingToTypeIdentifier(wbType.identifier) {
                acceptedAny = true
                group.enter()
                provider.loadFileRepresentation(forTypeIdentifier: wbType.identifier) { url, _ in
                    defer { group.leave() }
                    guard let url, let copied = copyToTemporaryFile(sourceURL: url, fallbackExtension: "wb") else {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: .wb, url: copied, imageData: nil, isTemporaryCopy: true),
                        at: idx
                    )
                }
                continue
            }

            if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                acceptedAny = true
                group.enter()
                provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { url, _ in
                    defer { group.leave() }
                    guard let url, let copied = copyToTemporaryFile(sourceURL: url, fallbackExtension: "pdf") else {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: .pdf, url: copied, imageData: nil, isTemporaryCopy: true),
                        at: idx
                    )
                }
                continue
            }

            if let matchedMD = mdTypes.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }) {
                acceptedAny = true
                group.enter()
                provider.loadFileRepresentation(forTypeIdentifier: matchedMD.identifier) { url, _ in
                    defer { group.leave() }
                    guard let url, let copied = copyToTemporaryFile(sourceURL: url, fallbackExtension: "md") else {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: .markdown, url: copied, imageData: nil, isTemporaryCopy: true),
                        at: idx
                    )
                }
                continue
            }

            // 3. Raw dragged image data (e.g. Photos / Safari -> Canvas).
            if allowImages && provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                acceptedAny = true
                group.enter()
                provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    defer { group.leave() }
                    guard let data, !data.isEmpty else {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: .image, url: nil, imageData: data, isTemporaryCopy: false),
                        at: idx
                    )
                }
                continue
            }

            // 4. Generic URL object fallback.
            if provider.canLoadObject(ofClass: URL.self) {
                acceptedAny = true
                group.enter()
                _ = provider.loadObject(ofClass: URL.self) { url, _ in
                    defer { group.leave() }
                    guard let url,
                          let normalized = normalizeFileURL(url),
                          let kind = classify(url: normalized) else {
                        collector.recordUnsupported()
                        return
                    }
                    if kind == .image && !allowImages {
                        collector.recordUnsupported()
                        return
                    }
                    collector.record(
                        DroppedFilePayload(kind: kind, url: normalized, imageData: nil, isTemporaryCopy: false),
                        at: idx
                    )
                }
            }
        }

        guard acceptedAny else { return false }

        let total = providers.count
        group.notify(queue: .main) {
            let (payloads, unsupportedCount) = collector.finalize(count: total)
            Task { @MainActor in
                completion(payloads, unsupportedCount)
            }
        }
        return true
    }

    @discardableResult
    static func loadPlainTextStrings(
        from providers: [NSItemProvider],
        completion: @escaping @MainActor ([String]) -> Void
    ) -> Bool {
        final class StringCollector: @unchecked Sendable {
            private let lock = NSLock()
            private var values: [Int: String] = [:]
            func set(_ s: String, at i: Int) {
                lock.lock(); values[i] = s; lock.unlock()
            }
            func all(count: Int) -> [String] {
                lock.lock(); defer { lock.unlock() }
                return (0..<count).compactMap { values[$0] }
            }
        }

        let group = DispatchGroup()
        let collector = StringCollector()
        var accepted = false

        for (idx, provider) in providers.enumerated() where provider.canLoadObject(ofClass: NSString.self) {
            accepted = true
            group.enter()
            _ = provider.loadObject(ofClass: NSString.self) { obj, _ in
                defer { group.leave() }
                if let str = obj as? String {
                    collector.set(str, at: idx)
                } else if let ns = obj as? NSString {
                    collector.set(ns as String, at: idx)
                }
            }
        }

        guard accepted else { return false }
        let total = providers.count
        group.notify(queue: .main) {
            let results = collector.all(count: total)
            Task { @MainActor in
                completion(results)
            }
        }
        return true
    }

    #if os(macOS)
    static func extractFileURLs(from pasteboard: NSPasteboard) -> [URL] {
        guard let raw = pasteboard.readObjects(
            forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]
        ) as? [URL] else {
            return []
        }
        return raw.compactMap { normalizeFileURL($0) }
    }

    static func extractSupportedDocumentURLs(from pasteboard: NSPasteboard) -> [URL] {
        extractFileURLs(from: pasteboard).filter { url in
            guard let kind = classify(url: url) else { return false }
            return kind == .wb || kind == .pdf || kind == .markdown
        }
    }
    #endif
}
