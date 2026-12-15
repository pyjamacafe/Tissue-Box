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

    private var generation: UInt64 = 0
    private var onExternalChange: (@MainActor (String) -> Void)?

    private let watchQueue = DispatchQueue(label: "com.tissuebox.markdown.filewatcher", qos: .utility)
    private let worker: WatchWorker

    init() {
        self.worker = WatchWorker(queue: watchQueue)
    }

    deinit {
        let worker = self.worker
        watchQueue.async {
            worker.stop()
        }
    }

    /// Serial-queue-confined state and file-system monitoring engine so all `stat()`, `open()`,
    /// file reads, and SHA-256 hashing stay completely off `@MainActor`.
    private final class WatchWorker: @unchecked Sendable {
        private let queue: DispatchQueue
        private var isActive: Bool = false
        private var generation: UInt64 = 0
        private var watchedURL: URL?
        private var securityScopedURL: URL?
        private var fsSource: DispatchSourceFileSystemObject?
        private var pollTimer: DispatchSourceTimer?
        private var debounceWorkItem: DispatchWorkItem?
        private var pendingReattach: Bool = false
        private var lastKnownMTime: Date?
        private var lastKnownSize: UInt64 = 0
        private var lastKnownHash: String = ""
        private var suppressUntil: Date = .distantPast
        private var onChange: (@Sendable (UInt64, String) -> Void)?

        init(queue: DispatchQueue) {
            self.queue = queue
        }

        func start(
            url: URL,
            securityScopedURL: URL?,
            generation: UInt64,
            initialContent: String,
            onChange: @escaping @Sendable (UInt64, String) -> Void
        ) {
            stop()
            self.watchedURL = url
            self.securityScopedURL = securityScopedURL
            self.generation = generation
            self.onChange = onChange
            self.lastKnownHash = MarkdownFileWatcher.contentHash(initialContent)
            self.suppressUntil = .distantPast
            self.pendingReattach = false
            self.isActive = true

            captureFileAttributes(for: url)
            attachFileSystemSource(for: url)
            startFallbackPollTimer()
        }

        func stop() {
            isActive = false
            pendingReattach = false
            debounceWorkItem?.cancel()
            debounceWorkItem = nil
            fsSource?.cancel()
            fsSource = nil
            pollTimer?.cancel()
            pollTimer = nil
            if let scoped = securityScopedURL {
                scoped.stopAccessingSecurityScopedResource()
                securityScopedURL = nil
            }
            watchedURL = nil
            lastKnownMTime = nil
            lastKnownSize = 0
            lastKnownHash = ""
            suppressUntil = .distantPast
            onChange = nil
        }

        func recordSelfWrite(generation: UInt64, content: String, suppressUntil: Date) {
            guard isActive, self.generation == generation else { return }
            lastKnownHash = MarkdownFileWatcher.contentHash(content)
            self.suppressUntil = suppressUntil
            if let url = watchedURL {
                captureFileAttributes(for: url)
            }
        }

        func acknowledgeDiskState(generation: UInt64, content: String) {
            guard isActive, self.generation == generation else { return }
            lastKnownHash = MarkdownFileWatcher.contentHash(content)
            if let url = watchedURL {
                captureFileAttributes(for: url)
            }
        }

        private func captureFileAttributes(for url: URL) {
            if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path) {
                lastKnownMTime = attrs[.modificationDate] as? Date
                lastKnownSize = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
            }
        }

        private func attachFileSystemSource(for url: URL) {
            fsSource?.cancel()
            fsSource = nil

            let fd = open(url.path, O_EVTONLY)
            guard fd >= 0 else { return }

            let source = DispatchSource.makeFileSystemObjectSource(
                fileDescriptor: fd,
                eventMask: [.write, .rename, .delete, .extend, .attrib],
                queue: queue
            )

            source.setEventHandler { [weak self] in
                guard let self, self.isActive else { return }
                let flags = source.data
                let needsReattach = flags.contains(.rename) || flags.contains(.delete)
                self.scheduleCheck(reattach: needsReattach)
            }

            source.setCancelHandler {
                close(fd)
            }

            fsSource = source
            source.resume()
        }

        private func startFallbackPollTimer() {
            pollTimer?.cancel()
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + 1.0, repeating: 1.0, leeway: .milliseconds(200))
            timer.setEventHandler { [weak self] in
                guard let self, self.isActive else { return }
                self.checkDiskForChanges(reattachIfNeeded: false)
            }
            pollTimer = timer
            timer.resume()
        }

        private func scheduleCheck(reattach: Bool) {
            pendingReattach = pendingReattach || reattach
            debounceWorkItem?.cancel()
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.isActive else { return }
                let shouldReattach = self.pendingReattach
                self.pendingReattach = false
                self.checkDiskForChanges(reattachIfNeeded: shouldReattach)
            }
            debounceWorkItem = work
            queue.asyncAfter(deadline: .now() + 0.14, execute: work)
        }

        private func checkDiskForChanges(reattachIfNeeded: Bool) {
            guard isActive, let url = watchedURL else { return }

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

            guard let diskText = MarkdownFileWatcher.readText(at: url) else { return }
            let newHash = MarkdownFileWatcher.contentHash(diskText)
            if Date() < suppressUntil && newHash == lastKnownHash {
                return
            }
            guard newHash != lastKnownHash else { return }

            lastKnownHash = newHash
            onChange?(generation, diskText)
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

        let didStartScope = url.startAccessingSecurityScopedResource()
        let securityScopedURL: URL? = didStartScope ? url : nil

        self.watchedURL = url
        self.onExternalChange = onExternalChange
        self.isWatching = true
        self.generation &+= 1
        let gen = self.generation
        let worker = self.worker

        watchQueue.async { [weak self] in
            worker.start(
                url: url,
                securityScopedURL: securityScopedURL,
                generation: gen,
                initialContent: initialContent
            ) { changedGen, diskText in
                Task { @MainActor [weak self] in
                    guard let self, self.isWatching, self.generation == changedGen else { return }
                    self.onExternalChange?(diskText)
                }
            }
        }
    }

    func stop() {
        generation &+= 1
        watchedURL = nil
        onExternalChange = nil
        isWatching = false
        let worker = self.worker
        watchQueue.async {
            worker.stop()
        }
    }

    /// Suppresses self-triggered reload notifications right after Tissue Box writes to disk.
    func recordSelfWrite(content: String) {
        guard isWatching else { return }
        let gen = generation
        let suppressUntil = Date().addingTimeInterval(1.5)
        let worker = self.worker
        watchQueue.async {
            worker.recordSelfWrite(generation: gen, content: content, suppressUntil: suppressUntil)
        }
    }

    /// Updates baseline content hash (e.g., when the user chooses "Keep Mine" or "Reload").
    func acknowledgeDiskState(content: String) {
        guard isWatching else { return }
        let gen = generation
        let worker = self.worker
        watchQueue.async {
            worker.acknowledgeDiskState(generation: gen, content: content)
        }
    }
}
