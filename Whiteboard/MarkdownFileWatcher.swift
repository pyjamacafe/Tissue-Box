import CryptoKit
import Foundation

/// Live file watcher and security-scoped disk sync helper for linked `.md` / `.markdown` files.
/// Combines kernel `DispatchSource.makeFileSystemObjectSource` monitoring with a lightweight
/// 1-second `mtime`/size fallback poll to reliably detect atomic rename-saves (VS Code, Xcode, vim).
@MainActor
final class MarkdownFileWatcher {

    enum SyncError: LocalizedError {
        case unresolvedURL
        case unreadableFile
        case writeFailed(Error)

        var errorDescription: String? {
            switch self {
            case .unresolvedURL: return "Could not resolve the linked Markdown file location."
            case .unreadableFile: return "Could not read the linked Markdown file from disk."
            case .writeFailed(let err): return "Failed to save Markdown file to disk: \(err.localizedDescription)"
            }
        }
    }

    private(set) var watchedURL: URL?
    private(set) var isWatching: Bool = false

    private var didStartSecurityScope = false
    private var fileDescriptor: Int32 = -1
    private var fsSource: DispatchSourceFileSystemObject?
    private var pollTimer: DispatchSourceTimer?
    private var debounceWorkItem: DispatchWorkItem?
    private var lastKnownMTime: Date?
    private var lastKnownSize: UInt64 = 0
    private var lastKnownHash: String = ""
    private var suppressUntil: Date = .distantPast
    private var onExternalChange: (@MainActor (String) -> Void)?

    private let watchQueue = DispatchQueue(label: "com.tissuebox.markdown.filewatcher", qos: .utility)

    deinit {
        fsSource?.cancel()
        pollTimer?.cancel()
        if fileDescriptor >= 0 {
            close(fileDescriptor)
        }
    }

    // MARK: - Static Bookmark & File I/O Helpers

    nonisolated static func createBookmark(for url: URL) -> Data? {
        #if os(macOS)
        if let scoped = try? url.bookmarkData(
            options: [.withSecurityScope],
            includingResourceValuesForKeys: nil,
            relativeTo: nil
        ) {
            return scoped
        }
        #endif
        return try? url.bookmarkData(
            options: [],
            includingResourceValuesForKeys: nil,
            relativeTo: nil
        )
    }

    nonisolated static func resolveURL(bookmarkData: Data?, filePath: String?) -> URL? {
        if let bookmarkData {
            var isStale = false
            #if os(macOS)
            if let resolved = try? URL(
                resolvingBookmarkData: bookmarkData,
                options: [.withSecurityScope],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            ) {
                return resolved
            }
            #endif
            if let resolved = try? URL(
                resolvingBookmarkData: bookmarkData,
                options: [],
                relativeTo: nil,
                bookmarkDataIsStale: &isStale
            ) {
                return resolved
            }
        }
        if let filePath, !filePath.isEmpty {
            return URL(fileURLWithPath: filePath)
        }
        return nil
    }

    nonisolated static func readText(at url: URL) -> String? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        if let utf8 = String(data: data, encoding: .utf8) {
            return utf8
        }
        if let utf16 = String(data: data, encoding: .utf16) {
            return utf16
        }
        return String(data: data, encoding: .isoLatin1)
    }

    nonisolated static func readLinkedText(bookmarkData: Data?, filePath: String?) -> String? {
        guard let url = resolveURL(bookmarkData: bookmarkData, filePath: filePath) else { return nil }
        let didStart = url.startAccessingSecurityScopedResource()
        defer { if didStart { url.stopAccessingSecurityScopedResource() } }
        return readText(at: url)
    }

    nonisolated static func writeLinkedText(_ text: String, bookmarkData: Data?, filePath: String?) throws -> URL {
        guard let url = resolveURL(bookmarkData: bookmarkData, filePath: filePath) else {
            throw SyncError.unresolvedURL
        }
        let didStart = url.startAccessingSecurityScopedResource()
        defer { if didStart { url.stopAccessingSecurityScopedResource() } }
        guard let data = text.data(using: .utf8) else {
            throw SyncError.writeFailed(CocoaError(.fileWriteInapplicableStringEncoding))
        }
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            throw SyncError.writeFailed(error)
        }
    }

    nonisolated static func contentHash(_ text: String) -> String {
        let digest = SHA256.hash(data: Data(text.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    // MARK: - Watching Lifecycle

    func startWatching(
        bookmarkData: Data?,
        filePath: String?,
        initialContent: String,
        onExternalChange: @escaping @MainActor (String) -> Void
    ) {
        stop()

        guard let url = Self.resolveURL(bookmarkData: bookmarkData, filePath: filePath) else {
            return
        }

        self.watchedURL = url
        self.onExternalChange = onExternalChange
        self.didStartSecurityScope = url.startAccessingSecurityScopedResource()
        self.lastKnownHash = Self.contentHash(initialContent)
        self.suppressUntil = .distantPast
        self.isWatching = true

        captureFileAttributes(for: url)
        attachFileSystemSource(for: url)
        startFallbackPollTimer()
    }

    func stop() {
        debounceWorkItem?.cancel()
        debounceWorkItem = nil
        fsSource?.cancel()
        fsSource = nil
        if fileDescriptor >= 0 {
            close(fileDescriptor)
            fileDescriptor = -1
        }
        pollTimer?.cancel()
        pollTimer = nil
        if didStartSecurityScope, let url = watchedURL {
            url.stopAccessingSecurityScopedResource()
        }
        didStartSecurityScope = false
        watchedURL = nil
        onExternalChange = nil
        isWatching = false
    }

    /// Suppresses self-triggered reload notifications right after Tissue Box writes to disk.
    func recordSelfWrite(content: String) {
        lastKnownHash = Self.contentHash(content)
        suppressUntil = Date().addingTimeInterval(1.5)
        if let url = watchedURL {
            captureFileAttributes(for: url)
        }
    }

    /// Updates baseline content hash (e.g., when the user chooses "Keep Mine" or "Reload").
    func acknowledgeDiskState(content: String) {
        lastKnownHash = Self.contentHash(content)
        if let url = watchedURL {
            captureFileAttributes(for: url)
        }
    }

    // MARK: - Internal Monitoring

    private func captureFileAttributes(for url: URL) {
        if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path) {
            lastKnownMTime = attrs[.modificationDate] as? Date
            lastKnownSize = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
        }
    }

    private func attachFileSystemSource(for url: URL) {
        fsSource?.cancel()
        fsSource = nil
        if fileDescriptor >= 0 {
            close(fileDescriptor)
            fileDescriptor = -1
        }

        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else { return }
        fileDescriptor = fd

        let source = DispatchSource.makeFileSystemObjectSource(
            fileDescriptor: fd,
            eventMask: [.write, .rename, .delete, .extend, .attrib],
            queue: watchQueue
        )

        source.setEventHandler { [weak self] in
            let flags = source.data
            let needsReattach = flags.contains(.rename) || flags.contains(.delete)
            Task { @MainActor [weak self] in
                guard let self, self.isWatching else { return }
                self.scheduleCheck(reattach: needsReattach)
            }
        }

        source.setCancelHandler {
            close(fd)
        }

        fileDescriptor = -1 // ownership transferred to cancel handler
        fsSource = source
        source.resume()
    }

    private func startFallbackPollTimer() {
        pollTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: watchQueue)
        timer.schedule(deadline: .now() + 1.0, repeating: 1.0, leeway: .milliseconds(200))
        timer.setEventHandler { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.isWatching else { return }
                self.checkDiskForChanges(reattachIfNeeded: false)
            }
        }
        pollTimer = timer
        timer.resume()
    }

    private func scheduleCheck(reattach: Bool) {
        debounceWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            Task { @MainActor [weak self] in
                guard let self, self.isWatching else { return }
                self.checkDiskForChanges(reattachIfNeeded: reattach)
            }
        }
        debounceWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.14, execute: work)
    }

    private func checkDiskForChanges(reattachIfNeeded: Bool) {
        guard let url = watchedURL else { return }

        if reattachIfNeeded {
            // Re-attach kernel watcher to the newly renamed/replaced file descriptor
            attachFileSystemSource(for: url)
        }

        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path) else { return }
        let mtime = attrs[.modificationDate] as? Date
        let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0

        let metadataChanged = (mtime != lastKnownMTime) || (size != lastKnownSize)
        guard metadataChanged || reattachIfNeeded else { return }

        lastKnownMTime = mtime
        lastKnownSize = size

        if Date() < suppressUntil {
            // Still update hash if self-write just settled
            if let text = Self.readText(at: url), Self.contentHash(text) == lastKnownHash {
                return
            }
        }

        guard let diskText = Self.readText(at: url) else { return }
        let newHash = Self.contentHash(diskText)
        guard newHash != lastKnownHash else { return }

        lastKnownHash = newHash
        onExternalChange?(diskText)
    }
}
