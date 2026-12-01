import Foundation
#if os(macOS)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Opt-in local diagnostic logger (disabled by default).
/// Saves troubleshooting logs locally to the user's home directory (`~/tissue-box-diagnostics.log` on macOS,
/// or `Documents/tissue-box-diagnostics.log` on iPadOS) only while explicitly enabled in Settings.
/// Never transmits data over the network and never records document contents.
nonisolated final class DiagnosticLogger: @unchecked Sendable {
    enum Level: String {
        case info = "INFO"
        case warn = "WARN"
        case error = "ERROR"
    }

    static let shared = DiagnosticLogger()
    static let logFileName = "tissue-box-diagnostics.log"

    private static let maxLogSizeBytes: UInt64 = 5 * 1024 * 1024 // 5 MB rotation ceiling
    private static let maxMessageChars = 4096

    let logFileURL: URL
    private let rotatedLogFileURL: URL
    private let lock = NSLock()
    private var _enabled: Bool = false

    init(logFileURL: URL? = nil) {
        if let customURL = logFileURL {
            self.logFileURL = customURL
        } else {
            #if os(macOS)
            self.logFileURL = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent(Self.logFileName)
            #else
            let baseDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.logFileURL = baseDir.appendingPathComponent(Self.logFileName)
            #endif
        }
        self.rotatedLogFileURL = URL(fileURLWithPath: self.logFileURL.path + ".1")
    }

    var isEnabled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _enabled
    }

    var displayPath: String {
        #if os(macOS)
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        if logFileURL.path.hasPrefix(home) {
            return "~" + String(logFileURL.path.dropFirst(home.count))
        }
        return logFileURL.path
        #else
        return "Documents/\(Self.logFileName)"
        #endif
    }

    var logExists: Bool {
        FileManager.default.fileExists(atPath: logFileURL.path)
    }

    var logFileSizeBytes: Int64 {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: logFileURL.path),
              let size = attrs[.size] as? NSNumber else {
            return 0
        }
        return size.int64Value
    }

    func setEnabled(_ enabled: Bool, reason: String? = nil) {
        lock.lock()
        let wasEnabled = _enabled
        _enabled = enabled
        lock.unlock()

        if enabled && !wasEnabled {
            writeSessionHeader(reason: reason ?? "Diagnostic logging enabled in Settings")
        } else if !enabled && wasEnabled {
            if FileManager.default.fileExists(atPath: logFileURL.path) {
                let ts = Self.isoTimestamp()
                appendRaw("[\(ts)] [INFO] [diagnostics] Diagnostic logging disabled by user.\n")
            }
        }
    }

    func log(_ level: Level, scope: String, _ message: String, details: String? = nil) {
        lock.lock()
        let active = _enabled
        lock.unlock()
        guard active else { return }

        let safeScope = scope.isEmpty ? "app" : String(scope.prefix(64))
        let safeMessage = Self.sanitize(message)
        var line = "[\(Self.isoTimestamp())] [\(level.rawValue)] [\(safeScope)] \(safeMessage)\n"
        if let details, !details.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = Self.sanitize(details.trimmingCharacters(in: .whitespacesAndNewlines))
            let indented = trimmed
                .split(separator: "\n", omittingEmptySubsequences: false)
                .map { "    \($0)" }
                .joined(separator: "\n")
            line += "\(indented)\n"
        }
        appendRaw(line)
    }

    func clearLog() {
        lock.lock()
        let active = _enabled
        try? FileManager.default.removeItem(at: logFileURL)
        try? FileManager.default.removeItem(at: rotatedLogFileURL)
        lock.unlock()

        if active {
            writeSessionHeader(reason: "Diagnostic log cleared by user")
        }
    }

    func readLogData() -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return try? Data(contentsOf: logFileURL)
    }

    #if os(macOS)
    @MainActor
    func revealInFinder() {
        if FileManager.default.fileExists(atPath: logFileURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([logFileURL])
        } else {
            NSWorkspace.shared.open(logFileURL.deletingLastPathComponent())
        }
    }
    #endif

    // MARK: - Private Helpers

    private func writeSessionHeader(reason: String) {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown"
        let osVer = ProcessInfo.processInfo.operatingSystemVersionString
        #if os(macOS)
        let platformName = "macOS"
        #else
        let platformName = "iPadOS/iOS"
        #endif
        #if arch(arm64)
        let archName = "arm64"
        #elseif arch(x86_64)
        let archName = "x86_64"
        #else
        let archName = "unknown"
        #endif

        let header = """

        ========================================================================
        Tissue Box Diagnostic Log — \(Self.isoTimestamp())
        Reason:   \(reason)
        Version:  \(short) (build \(build))
        Platform: \(platformName) \(archName) (\(osVer))
        Log File: \(logFileURL.path)
        ========================================================================

        """
        appendRaw(header)
    }

    private func appendRaw(_ text: String) {
        guard let data = text.data(using: .utf8) else { return }
        lock.lock()
        defer { lock.unlock() }

        let fm = FileManager.default
        let dir = logFileURL.deletingLastPathComponent()
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        }

        rotateLockedIfNeeded()

        if fm.fileExists(atPath: logFileURL.path) {
            if let handle = try? FileHandle(forWritingTo: logFileURL) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            }
        } else {
            try? data.write(to: logFileURL, options: .atomic)
        }
    }

    private func rotateLockedIfNeeded() {
        let fm = FileManager.default
        guard fm.fileExists(atPath: logFileURL.path),
              let attrs = try? fm.attributesOfItem(atPath: logFileURL.path),
              let size = attrs[.size] as? NSNumber,
              size.uint64Value >= Self.maxLogSizeBytes else {
            return
        }
        try? fm.removeItem(at: rotatedLogFileURL)
        try? fm.moveItem(at: logFileURL, to: rotatedLogFileURL)
    }

    private static func isoTimestamp() -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: Date())
    }

    private static func sanitize(_ input: String) -> String {
        let normalized = input
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        if normalized.count <= maxMessageChars { return normalized }
        return String(normalized.prefix(maxMessageChars)) + "… [truncated \(normalized.count - maxMessageChars) chars]"
    }
}
