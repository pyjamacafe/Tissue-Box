import SwiftUI

struct AboutView: View {
    @Environment(\.dismiss) private var dismiss
    #if os(macOS)
    @Environment(DrawingModel.self) private var model
    @Environment(UpdateManager.self) private var updater
    #endif

    static let repoURL = URL(string: "https://github.com/pyjamacafe/Tissue-Box")!
    static let issuesNewBaseURL = URL(string: "https://github.com/pyjamacafe/Tissue-Box/issues/new")!

    static func reportIssueURL() -> URL {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown"
        let osVer = ProcessInfo.processInfo.operatingSystemVersionString
        #if os(macOS)
        let platformLabel = "macOS (\(osVer))"
        let logLocation = "`~/tissue-box-diagnostics.log`"
        #else
        let platformLabel = "iPadOS/iOS (\(osVer))"
        let logLocation = "`Documents/tissue-box-diagnostics.log`"
        #endif

        let body = """
        ### Describe the issue
        <!-- What happened, and what did you expect to happen? -->

        ### Steps to reproduce
        1. 
        2. 

        ### Environment
        - **CafeScribble Version:** v\(short) (build \(build))
        - **Platform:** \(platformLabel)

        ### Diagnostic logs (optional)
        <!-- If the app is misbehaving, enable "Diagnostic Logs" in Settings, reproduce the issue, and attach \(logLocation) here. -->
        """

        var components = URLComponents(url: issuesNewBaseURL, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "body", value: body)]
        return components?.url ?? issuesNewBaseURL
    }

    private var appVersion: String {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "Version \(short) (\(build))"
    }

    @ViewBuilder
    private var aboutHeaderSection: some View {
        Image("logo")
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: 72, height: 72)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .shadow(color: .black.opacity(0.12), radius: 8, y: 3)

        VStack(spacing: 4) {
            Text("CafeScribble")
                .font(.system(size: 24, weight: .bold, design: .rounded))
            Text(appVersion)
                .font(.caption)
                .foregroundColor(.secondary)
            Text("Like a café napkin for quick sketching — capture and convey ideas effortlessly on iPad and Mac.")
                .font(.subheadline)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 2)
        }
    }

    @ViewBuilder
    private var aboutActionButtonsSection: some View {
        LiquidGlassContainer(spacing: 10) {
            HStack(spacing: 10) {
                Link(destination: Self.repoURL) {
                    Label("Check Source", systemImage: "chevron.left.forwardslash.chevron.right")
                        .font(.callout.weight(.medium))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                        .liquidGlassInteractiveCapsule()
                }
                .pointingHand()

                #if os(macOS)
                aboutUpdateButton
                #endif
            }
        }
    }

    #if os(macOS)
    private var aboutUpdateButton: some View {
        let hasUpdate = updater.availableUpdate != nil
        let labelTitle = hasUpdate ? "Install Update" : "Check Update"
        let labelIcon = hasUpdate ? "arrow.down.circle.fill" : "arrow.triangle.2.circlepath"
        let fgColor: Color = hasUpdate ? .accentColor : .primary
        return Button {
            let pending = updater.availableUpdate
            dismiss()
            DispatchQueue.main.async {
                if let info = pending {
                    updater.showUpdateSheet = true
                    updater.downloadAndInstall(info) {
                        model.flushAutoSave(drainBackgroundQueue: true)
                    }
                } else {
                    updater.checkForUpdates(userInitiated: true)
                }
            }
        } label: {
            Label(labelTitle, systemImage: labelIcon)
                .font(.callout.weight(.medium))
                .foregroundColor(fgColor)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .liquidGlassInteractiveCapsule()
        }
        .buttonStyle(.plain)
        .pointingHand()
    }
    #endif

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    aboutHeaderSection
                    aboutActionButtonsSection

                    Divider()

                    VStack(alignment: .leading, spacing: 8) {
                        Text("MIT License")
                            .font(.headline)

                        Text(Self.mitLicenseText)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundColor(.secondary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(Color.primary.opacity(0.04))
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
                .padding(24)
            }
            .liquidGlassSoftScrollEdges(.vertical)
            .navigationTitle("About CafeScribble")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .frame(minWidth: 440, minHeight: 480)
        #if os(macOS)
        .onAppear {
            if updater.availableUpdate == nil && updater.state == .idle {
                updater.checkForUpdates(userInitiated: false, suppressPopup: true)
            }
        }
        #endif
    }

    private static let mitLicenseText = """
    Copyright (c) 2025-2026 Piyush Itankar

    Permission is hereby granted, free of charge, to any person obtaining a copy \
    of this software and associated documentation files (the "Software"), to deal \
    in the Software without restriction, including without limitation the rights \
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell \
    copies of the Software, and to permit persons to whom the Software is \
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all \
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR \
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, \
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE \
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER \
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, \
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE \
    SOFTWARE.
    """
}
