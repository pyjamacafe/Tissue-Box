import CryptoKit
import Foundation
import SwiftUI
#if os(macOS)
import AppKit
#endif

// MARK: - Semantic Version & GitHub Release Models

nonisolated struct SemVer: Comparable, Equatable, Sendable {
    let major: Int
    let minor: Int
    let patch: Int
    let isPrerelease: Bool

    init?(_ raw: String) {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("v") || s.hasPrefix("V") {
            s.removeFirst()
        }
        guard !s.isEmpty else { return nil }

        // Strip build metadata (+...)
        if let plusIdx = s.firstIndex(of: "+") {
            s = String(s[..<plusIdx])
        }

        var prerelease = false
        if let dashIdx = s.firstIndex(of: "-") {
            prerelease = true
            s = String(s[..<dashIdx])
        }

        let parts = s.split(separator: ".").map(String.init)
        guard !parts.isEmpty, parts.count <= 3 else { return nil }
        guard let maj = Int(parts[0]) else { return nil }
        let minVal = parts.count >= 2 ? Int(parts[1]) : 0
        let patVal = parts.count >= 3 ? Int(parts[2]) : 0
        guard let minVal, let patVal, maj >= 0, minVal >= 0, patVal >= 0 else { return nil }

        self.major = maj
        self.minor = minVal
        self.patch = patVal
        self.isPrerelease = prerelease
    }

    static func < (lhs: SemVer, rhs: SemVer) -> Bool {
        if lhs.major != rhs.major { return lhs.major < rhs.major }
        if lhs.minor != rhs.minor { return lhs.minor < rhs.minor }
        if lhs.patch != rhs.patch { return lhs.patch < rhs.patch }
        // 1.8.0-beta < 1.8.0
        return lhs.isPrerelease && !rhs.isPrerelease
    }
}

nonisolated struct GitHubAsset: Codable, Equatable, Sendable {
    let name: String
    let browserDownloadURL: URL
    let size: Int64

    enum CodingKeys: String, CodingKey {
        case name
        case browserDownloadURL = "browser_download_url"
        case size
    }
}

nonisolated struct GitHubRelease: Codable, Equatable, Sendable {
    let tagName: String
    let name: String?
    let body: String?
    let htmlURL: URL
    let publishedAt: String?
    let draft: Bool
    let prerelease: Bool
    let assets: [GitHubAsset]

    enum CodingKeys: String, CodingKey {
        case tagName = "tag_name"
        case name
        case body
        case htmlURL = "html_url"
        case publishedAt = "published_at"
        case draft
        case prerelease
        case assets
    }
}

nonisolated struct ReleaseUpdateInfo: Equatable, Sendable {
    let version: String
    let tagName: String
    let title: String
    let releaseNotes: String
    let releasePageURL: URL
    let publishedAt: Date?
    let dmgAsset: GitHubAsset?
    let zipAsset: GitHubAsset?
    let checksumAsset: GitHubAsset?
}

// MARK: - Pure Update Helpers (Cross-Platform Testable)

nonisolated enum UpdateReleaseHelper {
    static let latestReleaseAPIURL = URL(string: "https://api.github.com/repos/pyjamacafe/Tissue-Box/releases/latest")!
    static let releasesPageURL = URL(string: "https://github.com/pyjamacafe/Tissue-Box/releases")!

    static func isNewerVersion(_ candidate: String, than current: String) -> Bool {
        guard let candVer = SemVer(candidate), let currVer = SemVer(current) else {
            return false
        }
        return candVer > currVer
    }

    static func selectMacAssets(from assets: [GitHubAsset]) -> (dmg: GitHubAsset?, zip: GitHubAsset?, checksums: GitHubAsset?) {
        let lowerAssets = assets.map { ($0.name.lowercased(), $0) }

        let dmg = lowerAssets.first(where: { $0.0.contains("macos") && $0.0.hasSuffix(".dmg") })?.1
            ?? lowerAssets.first(where: { $0.0.hasSuffix(".dmg") })?.1

        let zip = lowerAssets.first(where: { $0.0.contains("macos") && $0.0.hasSuffix(".zip") })?.1
            ?? lowerAssets.first(where: {
                $0.0.hasSuffix(".zip")
                    && !$0.0.contains("ios")
                    && ($0.0.contains("mac") || $0.0.contains("darwin") || $0.0.contains("osx"))
            })?.1

        let checksums = lowerAssets.first(where: { $0.0 == "sha256sums.txt" || $0.0.contains("sha256") })?.1

        return (dmg, zip, checksums)
    }

    /// Parses standard `shasum -a 256` output lines (`<64-hex>  <filename>`) into `[filename: hexDigest]`.
    static func parseSHA256Sums(_ text: String) -> [String: String] {
        var result: [String: String] = [:]
        for rawLine in text.split(whereSeparator: \.isNewline) {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }
            let parts = trimmed.split(maxSplits: 1, whereSeparator: { $0 == " " || $0 == "\t" })
            guard parts.count == 2 else { continue }
            let digest = String(parts[0]).lowercased()
            guard digest.count == 64, digest.allSatisfy(\.isHexDigit) else { continue }
            var filename = String(parts[1]).trimmingCharacters(in: .whitespaces)
            if filename.hasPrefix("*") { filename.removeFirst() }
            result[filename] = digest
        }
        return result
    }

    static func makeUpdateInfo(from release: GitHubRelease) -> ReleaseUpdateInfo {
        let cleanVersion = release.tagName.hasPrefix("v") || release.tagName.hasPrefix("V")
            ? String(release.tagName.dropFirst())
            : release.tagName
        let selected = selectMacAssets(from: release.assets)
        let iso = ISO8601DateFormatter()
        let published = release.publishedAt.flatMap { iso.date(from: $0) }
        return ReleaseUpdateInfo(
            version: cleanVersion,
            tagName: release.tagName,
            title: (release.name?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
                ? release.name!
                : "CafeScribble \(cleanVersion)",
            releaseNotes: release.body ?? "",
            releasePageURL: release.htmlURL,
            publishedAt: published,
            dmgAsset: selected.dmg,
            zipAsset: selected.zip,
            checksumAsset: selected.checksums
        )
    }
}

// MARK: - macOS Update Manager & Sheet UI

#if os(macOS)

@MainActor
@Observable
final class UpdateManager {
    enum State: Equatable {
        case idle
        case checking
        case upToDate(currentVersion: String)
        case available(ReleaseUpdateInfo)
        case downloading(ReleaseUpdateInfo, progress: Double, bytesReceived: Int64, totalBytes: Int64)
        case verifying(ReleaseUpdateInfo)
        case readyToInstallDMG(ReleaseUpdateInfo, fileURL: URL, checksumVerified: Bool)
        case installing(ReleaseUpdateInfo)
        case error(String)
    }

    var state: State = .idle
    var showUpdateSheet: Bool = false
    var availableUpdate: ReleaseUpdateInfo?

    @ObservationIgnored private let userDefaults: UserDefaults
    @ObservationIgnored private let session: URLSession
    @ObservationIgnored private var activeTask: Task<Void, Never>?

    private static let lastCheckKey = "TissueBox.Update.LastCheckDate"
    private static let skippedVersionKey = "TissueBox.Update.SkippedVersion"
    private static let autoCheckKey = "TissueBox.Update.AutoCheckEnabled"
    private static let autoCheckInterval: TimeInterval = 15 * 60 // 15 minutes

    init(userDefaults: UserDefaults = .standard, session: URLSession = .shared) {
        self.userDefaults = userDefaults
        self.session = session
    }

    var currentAppVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0.0"
    }

    var automaticChecksEnabled: Bool {
        get {
            if userDefaults.object(forKey: Self.autoCheckKey) == nil { return true }
            return userDefaults.bool(forKey: Self.autoCheckKey)
        }
        set {
            userDefaults.set(newValue, forKey: Self.autoCheckKey)
        }
    }

    var skippedVersion: String? {
        get { userDefaults.string(forKey: Self.skippedVersionKey) }
        set { userDefaults.set(newValue, forKey: Self.skippedVersionKey) }
    }

    var isSandboxed: Bool {
        ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] != nil
    }

    /// True when the running `.app` bundle can be replaced in-place (unsandboxed macOS `.app`).
    var canSelfReplaceApp: Bool {
        guard !isSandboxed else { return false }
        return Bundle.main.bundleURL.pathExtension == "app"
    }

    private var isAppParentWritable: Bool {
        let parentDir = Bundle.main.bundleURL.deletingLastPathComponent().path
        return FileManager.default.isWritableFile(atPath: parentDir)
    }

    func checkOnLaunchIfNeeded() {
        guard automaticChecksEnabled else { return }
        if let last = userDefaults.object(forKey: Self.lastCheckKey) as? Date,
           Date().timeIntervalSince(last) < Self.autoCheckInterval {
            return
        }
        checkForUpdates(userInitiated: false, suppressPopup: true)
    }

    func presentAvailableUpdate() {
        guard let info = availableUpdate else {
            checkForUpdates(userInitiated: true)
            return
        }
        switch state {
        case .downloading, .verifying, .installing, .readyToInstallDMG:
            break
        default:
            state = .available(info)
        }
        showUpdateSheet = true
    }

    func checkForUpdates(userInitiated: Bool, suppressPopup: Bool = false) {
        activeTask?.cancel()
        if userInitiated {
            showUpdateSheet = true
            state = .checking
        }

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                var request = URLRequest(url: UpdateReleaseHelper.latestReleaseAPIURL)
                request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
                request.setValue("CafeScribble-macOS/\(self.currentAppVersion)", forHTTPHeaderField: "User-Agent")
                request.timeoutInterval = 20

                let (data, response) = try await self.session.data(for: request)
                try Task.checkCancellation()

                if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                    if userInitiated {
                        self.state = .error("GitHub returned status \(http.statusCode). Please try again later.")
                    }
                    return
                }

                let release = try JSONDecoder().decode(GitHubRelease.self, from: data)
                self.userDefaults.set(Date(), forKey: Self.lastCheckKey)

                guard !release.draft, !release.prerelease else {
                    if userInitiated {
                        self.state = .upToDate(currentVersion: self.currentAppVersion)
                    }
                    return
                }

                let info = UpdateReleaseHelper.makeUpdateInfo(from: release)
                if UpdateReleaseHelper.isNewerVersion(info.version, than: self.currentAppVersion) {
                    if userInitiated || self.skippedVersion != info.version {
                        self.availableUpdate = info
                        if !suppressPopup {
                            self.state = .available(info)
                            self.showUpdateSheet = true
                        }
                    }
                } else {
                    self.availableUpdate = nil
                    if userInitiated {
                        self.state = .upToDate(currentVersion: self.currentAppVersion)
                    }
                }
            } catch is CancellationError {
                return
            } catch {
                if userInitiated {
                    self.state = .error("Could not check for updates: \(error.localizedDescription)")
                }
            }
        }
    }

    func skipVersion(_ version: String) {
        skippedVersion = version
        if availableUpdate?.version == version {
            availableUpdate = nil
        }
        showUpdateSheet = false
    }

    func cancelActiveDownload() {
        activeTask?.cancel()
        activeTask = nil
        if let info = availableUpdate {
            state = .available(info)
        } else {
            state = .idle
        }
    }

    /// Downloads the appropriate macOS asset (`.zip` for in-place relaunch when unsandboxed,
    /// or `.dmg` when sandboxed), verifies its SHA-256 against `SHA256SUMS.txt`, and installs/opens it.
    func downloadAndInstall(_ info: ReleaseUpdateInfo, onBeforeQuit: @escaping () -> Void) {
        let useSelfReplace = canSelfReplaceApp && info.zipAsset != nil
        guard let asset = (useSelfReplace ? info.zipAsset : (info.dmgAsset ?? info.zipAsset)) else {
            NSWorkspace.shared.open(info.releasePageURL)
            return
        }

        activeTask?.cancel()
        state = .downloading(info, progress: 0, bytesReceived: 0, totalBytes: asset.size)

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                let safeName = (asset.name as NSString).lastPathComponent
                guard !safeName.isEmpty,
                      safeName != "..",
                      safeName != ".",
                      !safeName.contains("/"),
                      !safeName.contains("\\") else {
                    self.state = .error("Invalid update asset filename.")
                    return
                }

                let updatesDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("TissueBoxUpdates", isDirectory: true)
                try FileManager.default.createDirectory(at: updatesDir, withIntermediateDirectories: true)
                let destURL = updatesDir.appendingPathComponent(safeName)
                if FileManager.default.fileExists(atPath: destURL.path) {
                    try? FileManager.default.removeItem(at: destURL)
                }

                // Stream download with live progress + incremental SHA-256 hashing
                var req = URLRequest(url: asset.browserDownloadURL)
                req.setValue("CafeScribble-macOS/\(self.currentAppVersion)", forHTTPHeaderField: "User-Agent")
                let (bytes, response) = try await self.session.bytes(for: req)
                try Task.checkCancellation()

                if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
                    self.state = .error("Download failed (HTTP \(http.statusCode)).")
                    return
                }

                let expectedTotal = response.expectedContentLength > 0 ? response.expectedContentLength : asset.size
                FileManager.default.createFile(atPath: destURL.path, contents: nil)
                let handle = try FileHandle(forWritingTo: destURL)
                defer { try? handle.close() }

                var hasher = SHA256()
                var buffer = Data()
                buffer.reserveCapacity(65_536)
                var received: Int64 = 0
                var lastProgressUpdate = Date.distantPast

                for try await byte in bytes {
                    buffer.append(byte)
                    if buffer.count >= 65_536 {
                        try Task.checkCancellation()
                        hasher.update(data: buffer)
                        try handle.write(contentsOf: buffer)
                        received += Int64(buffer.count)
                        buffer.removeAll(keepingCapacity: true)

                        let now = Date()
                        if now.timeIntervalSince(lastProgressUpdate) >= 0.08 {
                            lastProgressUpdate = now
                            let progress = expectedTotal > 0 ? min(1.0, Double(received) / Double(expectedTotal)) : 0
                            self.state = .downloading(info, progress: progress, bytesReceived: received, totalBytes: expectedTotal)
                        }
                    }
                }

                if !buffer.isEmpty {
                    hasher.update(data: buffer)
                    try handle.write(contentsOf: buffer)
                    received += Int64(buffer.count)
                    buffer.removeAll()
                }
                try handle.close()

                let computedDigest = hasher.finalize().map { String(format: "%02x", $0) }.joined()

                // Fail-closed SHA-256 verification against SHA256SUMS.txt
                var checksumVerified = false
                if let sumAsset = info.checksumAsset {
                    self.state = .verifying(info)
                    var sumReq = URLRequest(url: sumAsset.browserDownloadURL)
                    sumReq.setValue("CafeScribble-macOS/\(self.currentAppVersion)", forHTTPHeaderField: "User-Agent")
                    let (sumData, sumResp) = try await self.session.data(for: sumReq)
                    try Task.checkCancellation()
                    if let http = sumResp as? HTTPURLResponse, http.statusCode == 200,
                       let sumText = String(data: sumData, encoding: .utf8) {
                        let table = UpdateReleaseHelper.parseSHA256Sums(sumText)
                        if let expectedDigest = table[safeName] ?? table[asset.name] {
                            guard expectedDigest == computedDigest else {
                                try? FileManager.default.removeItem(at: destURL)
                                self.state = .error("Checksum mismatch for \(safeName). Download discarded for safety.")
                                return
                            }
                            checksumVerified = true
                        }
                    }
                }

                guard checksumVerified else {
                    try? FileManager.default.removeItem(at: destURL)
                    self.state = .error("Could not verify SHA-256 checksum for \(safeName). Update aborted for safety.")
                    return
                }

                if useSelfReplace {
                    self.state = .installing(info)
                    try await self.performInPlaceInstallAndRelaunch(zipURL: destURL, onBeforeQuit: onBeforeQuit)
                } else {
                    self.state = .readyToInstallDMG(info, fileURL: destURL, checksumVerified: checksumVerified)
                    NSWorkspace.shared.open(destURL)
                }
            } catch is CancellationError {
                return
            } catch {
                self.state = .error("Update download failed: \(error.localizedDescription)")
            }
        }
    }

    private func performInPlaceInstallAndRelaunch(zipURL: URL, onBeforeQuit: () -> Void) async throws {
        let stageDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TissueBoxStage-\(UUID().uuidString.prefix(8))", isDirectory: true)
        let expectedBundleID = Bundle.main.bundleIdentifier

        // Extract and prepare staged app off the main actor so the UI spinner stays smooth
        let newAppURL: URL = try await Task.detached(priority: .userInitiated) {
            try FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)

            let unzip = Process()
            unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
            unzip.arguments = ["-xk", zipURL.path, stageDir.path]
            try unzip.run()
            unzip.waitUntilExit()
            guard unzip.terminationStatus == 0 else {
                try? FileManager.default.removeItem(at: stageDir)
                throw NSError(domain: "TissueBoxUpdate", code: 1, userInfo: [
                    NSLocalizedDescriptionKey: "Failed to extract downloaded archive."
                ])
            }

            let extractedItems = try FileManager.default.contentsOfDirectory(at: stageDir, includingPropertiesForKeys: nil)
            guard let appURL = extractedItems.first(where: { $0.pathExtension == "app" }) else {
                try? FileManager.default.removeItem(at: stageDir)
                throw NSError(domain: "TissueBoxUpdate", code: 2, userInfo: [
                    NSLocalizedDescriptionKey: "Downloaded archive did not contain CafeScribble.app."
                ])
            }

            // Verify extracted bundle identifier matches the running app before swapping
            let infoPlistURL = appURL.appendingPathComponent("Contents/Info.plist")
            guard let expectedBundleID, !expectedBundleID.isEmpty,
                  let plistData = try? Data(contentsOf: infoPlistURL),
                  let plist = try? PropertyListSerialization.propertyList(from: plistData, options: [], format: nil) as? [String: Any],
                  let stagedBundleID = plist["CFBundleIdentifier"] as? String,
                  stagedBundleID == expectedBundleID else {
                try? FileManager.default.removeItem(at: stageDir)
                throw NSError(domain: "TissueBoxUpdate", code: 5, userInfo: [
                    NSLocalizedDescriptionKey: "Extracted app bundle identifier does not match the running application."
                ])
            }

            // Clear quarantine attributes & ensure executable permissions on staged app before swapping
            let xattr = Process()
            xattr.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
            xattr.arguments = ["-dr", "com.apple.quarantine", appURL.path]
            try? xattr.run()
            xattr.waitUntilExit()

            let macOSBinDir = appURL.appendingPathComponent("Contents/MacOS", isDirectory: true)
            if let binaries = try? FileManager.default.contentsOfDirectory(at: macOSBinDir, includingPropertiesForKeys: nil) {
                for bin in binaries {
                    try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: bin.path)
                }
            }
            return appURL
        }.value

        let currentAppURL = Bundle.main.bundleURL
        let targetAppURL = currentAppURL.deletingLastPathComponent()
            .appendingPathComponent(newAppURL.lastPathComponent)
        let pid = ProcessInfo.processInfo.processIdentifier

        if isAppParentWritable {
            // Atomic swap-with-backup (supporting Tissue Box.app -> CafeScribble.app rename),
            // quarantine cleanup, permissions fix, and relaunch — zero prompts
            let script = """
            OLD_APP="$1"
            TARGET_APP="$2"
            NEW_APP="$3"
            STAGE="$4"
            ZIP="$5"
            BACKUP="${OLD_APP}.backup.$$"
            TARGET_BACKUP=""
            while kill -0 \(pid) 2>/dev/null; do sleep 0.15; done
            mv "$OLD_APP" "$BACKUP" || exit 1
            if [ "$TARGET_APP" != "$OLD_APP" ] && [ -e "$TARGET_APP" ]; then
              TARGET_BACKUP="${TARGET_APP}.targetbackup.$$"
              mv "$TARGET_APP" "$TARGET_BACKUP" || { mv "$BACKUP" "$OLD_APP"; exit 1; }
            fi
            if mv "$NEW_APP" "$TARGET_APP" 2>/dev/null || ditto "$NEW_APP" "$TARGET_APP"; then
              rm -rf "$BACKUP"
              if [ -n "$TARGET_BACKUP" ]; then rm -rf "$TARGET_BACKUP"; fi
            else
              rm -rf "$TARGET_APP"
              if [ -n "$TARGET_BACKUP" ] && [ -e "$TARGET_BACKUP" ]; then mv "$TARGET_BACKUP" "$TARGET_APP"; fi
              mv "$BACKUP" "$OLD_APP"
              exit 1
            fi
            xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
            chmod +x "$TARGET_APP/Contents/MacOS/"* 2>/dev/null || true
            sleep 0.2
            open "$TARGET_APP"
            rm -rf "$STAGE" "$ZIP"
            """

            onBeforeQuit()

            let helper = Process()
            helper.executableURL = URL(fileURLWithPath: "/bin/sh")
            helper.arguments = ["-c", script, "update-helper", currentAppURL.path, targetAppURL.path, newAppURL.path, stageDir.path, zipURL.path]
            helper.standardInput = FileHandle.nullDevice
            helper.standardOutput = FileHandle.nullDevice
            helper.standardError = FileHandle.nullDevice
            try helper.run()

            // Exit unconditionally (NSApp.terminate is blocked while a modal SwiftUI sheet is attached)
            exit(0)
        } else {
            // Target directory requires administrator privileges — authenticate first via NSAppleScript
            // launching a detached background PID waiter, then flush state and exit cleanly.
            func shQuote(_ s: String) -> String {
                "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
            }
            let oldQ = shQuote(currentAppURL.path)
            let targetQ = shQuote(targetAppURL.path)
            let newQ = shQuote(newAppURL.path)
            let stageQ = shQuote(stageDir.path)
            let zipQ = shQuote(zipURL.path)
            let backupQ = shQuote(currentAppURL.path + ".backup.\(pid)")
            let targetBackupQ = shQuote(targetAppURL.path + ".targetbackup.\(pid)")
            let isRename = targetAppURL.standardizedFileURL.path != currentAppURL.standardizedFileURL.path

            let swapBody: String
            if isRename {
                swapBody = """
                mv \(oldQ) \(backupQ) || { rm -rf \(stageQ) \(zipQ); exit 1; }; \
                if [ -e \(targetQ) ]; then mv \(targetQ) \(targetBackupQ) || { mv \(backupQ) \(oldQ); rm -rf \(stageQ) \(zipQ); exit 1; }; fi; \
                if mv \(newQ) \(targetQ) 2>/dev/null || ditto \(newQ) \(targetQ); then \
                rm -rf \(backupQ) \(targetBackupQ); \
                else \
                rm -rf \(targetQ); if [ -e \(targetBackupQ) ]; then mv \(targetBackupQ) \(targetQ); fi; mv \(backupQ) \(oldQ); rm -rf \(stageQ) \(zipQ); exit 1; \
                fi
                """
            } else {
                swapBody = """
                mv \(oldQ) \(backupQ) || { rm -rf \(stageQ) \(zipQ); exit 1; }; \
                if mv \(newQ) \(targetQ) 2>/dev/null || ditto \(newQ) \(targetQ); then \
                rm -rf \(backupQ); \
                else \
                mv \(backupQ) \(oldQ); rm -rf \(stageQ) \(zipQ); exit 1; \
                fi
                """
            }

            let privilegedCmd = "(while kill -0 \(pid) 2>/dev/null; do sleep 0.15; done; \(swapBody); xattr -dr com.apple.quarantine \(targetQ) 2>/dev/null || true; chmod +x \(targetQ)/Contents/MacOS/* 2>/dev/null || true; rm -rf \(stageQ) \(zipQ)) </dev/null >/dev/null 2>&1 &"
            let escapedForAppleScript = privilegedCmd
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            let appleScriptSource = "do shell script \"\(escapedForAppleScript)\" with administrator privileges"

            var errDict: NSDictionary?
            guard let scriptObj = NSAppleScript(source: appleScriptSource) else {
                throw NSError(domain: "TissueBoxUpdate", code: 3, userInfo: [
                    NSLocalizedDescriptionKey: "Could not prepare administrator installer."
                ])
            }
            _ = scriptObj.executeAndReturnError(&errDict)
            if let errDict {
                let msg = (errDict[NSAppleScript.errorMessage] as? String) ?? "Administrator authorization was cancelled."
                throw NSError(domain: "TissueBoxUpdate", code: 4, userInfo: [NSLocalizedDescriptionKey: msg])
            }

            onBeforeQuit()

            // Relaunch the newly installed app as the logged-in user once PID exits and stageDir cleanup completes
            let relaunch = Process()
            relaunch.executableURL = URL(fileURLWithPath: "/bin/sh")
            relaunch.arguments = [
                "-c",
                "while kill -0 \(pid) 2>/dev/null || [ -e \"$2\" ]; do sleep 0.15; done; sleep 0.15; [ -d \"$1\" ] && open \"$1\"",
                "relaunch-helper",
                targetAppURL.path,
                stageDir.path
            ]
            relaunch.standardInput = FileHandle.nullDevice
            relaunch.standardOutput = FileHandle.nullDevice
            relaunch.standardError = FileHandle.nullDevice
            try relaunch.run()

            exit(0)
        }
    }
}

// MARK: - Update Sheet View (macOS)

struct UpdateSheetView: View {
    @Bindable var updater: UpdateManager
    var onBeforeQuit: () -> Void
    @State private var copiedGatekeeperCmd = false

    private static let gatekeeperCommand = "xattr -dr com.apple.quarantine \"/Applications/CafeScribble.app\""

    var body: some View {
        VStack(spacing: 0) {
            // Header
            HStack(spacing: 14) {
                Image("logo")
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 48, height: 48)
                    .clipShape(RoundedRectangle(cornerRadius: 11))
                    .shadow(color: .black.opacity(0.12), radius: 5, y: 2)

                VStack(alignment: .leading, spacing: 3) {
                    Text(headerTitle)
                        .font(.system(size: 17, weight: .bold, design: .rounded))
                    Text(headerSubtitle)
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
                Spacer()
            }
            .padding(20)

            Divider()

            // Main Body
            Group {
                switch updater.state {
                case .idle, .checking:
                    VStack(spacing: 12) {
                        ProgressView()
                            .controlSize(.regular)
                        Text("Checking GitHub Releases for a newer version…")
                            .font(.callout)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 150)

                case .upToDate(let current):
                    VStack(spacing: 10) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 36))
                            .foregroundColor(.green)
                        Text("You’re up to date!")
                            .font(.headline)
                        Text("CafeScribble \(current) is the latest available release.")
                            .font(.callout)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 150)

                case .available(let info):
                    releaseNotesSection(info)

                case .downloading(let info, let progress, let received, let total):
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Downloading CafeScribble \(info.version)…")
                            .font(.headline)
                        ProgressView(value: progress)
                            .progressViewStyle(.linear)
                        HStack {
                            Text("\(Int((progress * 100).rounded()))%")
                                .font(.caption.monospacedDigit())
                                .foregroundColor(.secondary)
                            Spacer()
                            if total > 0 {
                                Text("\(formatBytes(received)) of \(formatBytes(total))")
                                    .font(.caption.monospacedDigit())
                                    .foregroundColor(.secondary)
                            }
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, minHeight: 150)

                case .verifying(let info):
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Verifying SHA-256 checksum for \(info.version)…")
                            .font(.callout)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 150)

                case .installing(let info):
                    VStack(spacing: 12) {
                        ProgressView()
                        Text("Installing CafeScribble \(info.version) and relaunching…")
                            .font(.callout)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, minHeight: 150)

                case .readyToInstallDMG(let info, let fileURL, let verified):
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(spacing: 8) {
                            Image(systemName: "checkmark.seal.fill")
                                .foregroundColor(.green)
                                .font(.title3)
                            Text("CafeScribble \(info.version) Downloaded")
                                .font(.headline)
                            if verified {
                                Text("SHA-256 Verified")
                                    .font(.caption2.weight(.semibold))
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(Color.green.opacity(0.15))
                                    .foregroundColor(.green)
                                    .clipShape(Capsule())
                            }
                        }
                        Text("The installer disk image has been opened. Drag **CafeScribble.app** into **Applications** to replace the existing version, then relaunch.")
                            .font(.callout)
                            .foregroundColor(.secondary)
                            .fixedSize(horizontal: false, vertical: true)

                        VStack(alignment: .leading, spacing: 6) {
                            Text("If macOS Gatekeeper blocks first launch (ad-hoc signed build):")
                                .font(.caption)
                                .foregroundColor(.secondary)
                            HStack(spacing: 8) {
                                Text(Self.gatekeeperCommand)
                                    .font(.system(size: 11, design: .monospaced))
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                    .textSelection(.enabled)
                                Spacer()
                                Button(copiedGatekeeperCmd ? "Copied" : "Copy") {
                                    NSPasteboard.general.clearContents()
                                    NSPasteboard.general.setString(Self.gatekeeperCommand, forType: .string)
                                    copiedGatekeeperCmd = true
                                }
                                .controlSize(.small)
                            }
                            .padding(8)
                            .background(Color.primary.opacity(0.05))
                            .clipShape(RoundedRectangle(cornerRadius: 6))
                        }

                        HStack(spacing: 10) {
                            Button("Open DMG") {
                                NSWorkspace.shared.open(fileURL)
                            }
                            Button("Reveal in Finder") {
                                NSWorkspace.shared.activateFileViewerSelecting([fileURL])
                            }
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)

                case .error(let msg):
                    VStack(spacing: 10) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.system(size: 32))
                            .foregroundColor(.orange)
                        Text("Update Check Failed")
                            .font(.headline)
                        Text(msg)
                            .font(.callout)
                            .foregroundColor(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, minHeight: 150)
                }
            }

            Divider()

            // Footer controls
            HStack {
                Toggle("Check automatically", isOn: Binding(
                    get: { updater.automaticChecksEnabled },
                    set: { updater.automaticChecksEnabled = $0 }
                ))
                .toggleStyle(.checkbox)
                .font(.caption)
                .foregroundColor(.secondary)

                Spacer()

                footerButtons
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
        }
        .frame(width: 480)
    }

    private var headerTitle: String {
        switch updater.state {
        case .available(let info), .downloading(let info, _, _, _), .verifying(let info), .installing(let info), .readyToInstallDMG(let info, _, _):
            return "Update Available — v\(info.version)"
        case .upToDate:
            return "Software Update"
        case .error:
            return "Software Update"
        default:
            return "Checking for Updates"
        }
    }

    private var headerSubtitle: String {
        "Current version: \(updater.currentAppVersion)"
    }

    @ViewBuilder
    private func releaseNotesSection(_ info: ReleaseUpdateInfo) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("What’s New in \(info.tagName)")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Link("View on GitHub", destination: info.releasePageURL)
                    .font(.caption)
            }

            ScrollView {
                ReleaseNotesMarkdownView(
                    markdown: info.releaseNotes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        ? "A new release of CafeScribble is available on GitHub."
                        : info.releaseNotes
                )
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
            }
            .frame(height: 210)
            .background(Color.primary.opacity(0.04))
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.primary.opacity(0.08), lineWidth: 0.5))
        }
        .padding(20)
    }

    @ViewBuilder
    private var footerButtons: some View {
        switch updater.state {
        case .available(let info):
            Button("Skip") {
                updater.skipVersion(info.version)
            }
            Button("Later") {
                updater.showUpdateSheet = false
            }
            Button(updater.canSelfReplaceApp && info.zipAsset != nil ? "Install & Relaunch" : "Download Update") {
                updater.downloadAndInstall(info, onBeforeQuit: onBeforeQuit)
            }
            .keyboardShortcut(.defaultAction)

        case .downloading:
            Button("Cancel") {
                updater.cancelActiveDownload()
            }

        case .verifying, .installing:
            EmptyView()

        case .error:
            Button("Open Releases") {
                NSWorkspace.shared.open(UpdateReleaseHelper.releasesPageURL)
            }
            Button("Retry") {
                updater.checkForUpdates(userInitiated: true)
            }
            Button("Close") {
                updater.showUpdateSheet = false
            }
            .keyboardShortcut(.defaultAction)

        default:
            Button("Done") {
                updater.showUpdateSheet = false
            }
            .keyboardShortcut(.defaultAction)
        }
    }

    private func formatBytes(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

/// Renders GitHub Release Markdown notes with headings, bullets, numbered lists,
/// fenced code blocks, blockquotes, dividers, and inline styles/links.
private struct ReleaseNotesMarkdownView: View {
    let markdown: String

    private enum Block: Identifiable {
        case heading(id: Int, level: Int, text: String)
        case bullet(id: Int, indent: Int, text: String)
        case numbered(id: Int, indent: Int, marker: String, text: String)
        case codeBlock(id: Int, language: String?, code: String)
        case blockquote(id: Int, text: String)
        case divider(id: Int)
        case paragraph(id: Int, text: String)

        var id: Int {
            switch self {
            case .heading(let id, _, _),
                 .bullet(let id, _, _),
                 .numbered(let id, _, _, _),
                 .codeBlock(let id, _, _),
                 .blockquote(let id, _),
                 .divider(let id),
                 .paragraph(let id, _):
                return id
            }
        }
    }

    private var blocks: [Block] {
        let lines = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
        var out: [Block] = []
        var i = 0
        var nextId = 0

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                i += 1
                continue
            }

            // Fenced code block
            if trimmed.hasPrefix("```") {
                let langRaw = trimmed.dropFirst(3).trimmingCharacters(in: .whitespaces)
                let lang = langRaw.isEmpty ? nil : langRaw
                i += 1
                var codeLines: [String] = []
                while i < lines.count {
                    if lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                        i += 1
                        break
                    }
                    codeLines.append(lines[i])
                    i += 1
                }
                out.append(.codeBlock(id: nextId, language: lang, code: codeLines.joined(separator: "\n")))
                nextId += 1
                continue
            }

            // Horizontal divider
            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                out.append(.divider(id: nextId))
                nextId += 1
                i += 1
                continue
            }

            // Headings (#, ##, ###)
            if trimmed.hasPrefix("### ") {
                out.append(.heading(id: nextId, level: 3, text: String(trimmed.dropFirst(4))))
                nextId += 1; i += 1; continue
            }
            if trimmed.hasPrefix("## ") {
                out.append(.heading(id: nextId, level: 2, text: String(trimmed.dropFirst(3))))
                nextId += 1; i += 1; continue
            }
            if trimmed.hasPrefix("# ") {
                out.append(.heading(id: nextId, level: 1, text: String(trimmed.dropFirst(2))))
                nextId += 1; i += 1; continue
            }

            // Blockquote
            if trimmed.hasPrefix("> ") {
                out.append(.blockquote(id: nextId, text: String(trimmed.dropFirst(2))))
                nextId += 1; i += 1; continue
            }

            // Indentation for lists
            var spaces = 0
            for ch in line {
                if ch == " " { spaces += 1 }
                else if ch == "\t" { spaces += 2 }
                else { break }
            }
            let indent = min(spaces / 2, 3)

            // Bullet list (-, *, +)
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") {
                out.append(.bullet(id: nextId, indent: indent, text: String(trimmed.dropFirst(2))))
                nextId += 1; i += 1; continue
            }

            // Numbered list (1. item)
            if let dotIdx = trimmed.firstIndex(of: ".") {
                let digits = trimmed[..<dotIdx]
                let afterDot = trimmed.index(after: dotIdx)
                if !digits.isEmpty, digits.count <= 4, digits.allSatisfy(\.isNumber),
                   afterDot < trimmed.endIndex, trimmed[afterDot] == " " {
                    let bodyStart = trimmed.index(after: afterDot)
                    out.append(.numbered(
                        id: nextId,
                        indent: indent,
                        marker: "\(digits).",
                        text: String(trimmed[bodyStart...])
                    ))
                    nextId += 1; i += 1; continue
                }
            }

            out.append(.paragraph(id: nextId, text: trimmed))
            nextId += 1
            i += 1
        }
        return out
    }

    private func inlineMarkdownText(_ raw: String) -> Text {
        if let attributed = try? AttributedString(
            markdown: raw,
            options: AttributedString.MarkdownParsingOptions(
                interpretedSyntax: .inlineOnlyPreservingWhitespace
            )
        ) {
            return Text(attributed)
        }
        return Text(raw)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(blocks) { block in
                switch block {
                case .heading(_, let level, let text):
                    inlineMarkdownText(text)
                        .font(.system(size: level == 1 ? 15 : (level == 2 ? 13.5 : 12.5), weight: .bold))
                        .foregroundColor(.primary)
                        .padding(.top, level == 1 ? 4 : 3)

                case .bullet(_, let indent, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("•")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundColor(.secondary)
                        inlineMarkdownText(text)
                            .font(.system(size: 12))
                            .foregroundColor(.primary.opacity(0.9))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, CGFloat(indent) * 14)

                case .numbered(_, let indent, let marker, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(marker)
                            .font(.system(size: 12, weight: .medium).monospacedDigit())
                            .foregroundColor(.secondary)
                        inlineMarkdownText(text)
                            .font(.system(size: 12))
                            .foregroundColor(.primary.opacity(0.9))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.leading, CGFloat(indent) * 14)

                case .codeBlock(_, let language, let code):
                    VStack(alignment: .leading, spacing: 4) {
                        if let language, !language.isEmpty {
                            Text(language)
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundColor(.secondary)
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            Text(code)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundColor(.primary)
                                .fixedSize(horizontal: true, vertical: true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.primary.opacity(0.10), lineWidth: 0.5))

                case .blockquote(_, let text):
                    HStack(alignment: .top, spacing: 8) {
                        RoundedRectangle(cornerRadius: 1.5)
                            .fill(Color.secondary.opacity(0.45))
                            .frame(width: 2.5)
                        inlineMarkdownText(text)
                            .font(.system(size: 12))
                            .italic()
                            .foregroundColor(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 2)

                case .divider:
                    Divider().padding(.vertical, 2)

                case .paragraph(_, let text):
                    inlineMarkdownText(text)
                        .font(.system(size: 12))
                        .foregroundColor(.primary.opacity(0.9))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

#endif
