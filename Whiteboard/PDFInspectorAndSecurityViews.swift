import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Inspector Annotation Summary Counts

/// Lightweight summary of annotations currently present on a PDF canvas document.
nonisolated struct PDFInspectorAnnotationCounts: Equatable, Sendable {
    var strokes: Int
    var markups: Int
    var stickyNotes: Int
    var bookmarks: Int
    var redactions: Int
    var formFields: Int

    init(
        strokes: Int = 0,
        markups: Int = 0,
        stickyNotes: Int = 0,
        bookmarks: Int = 0,
        redactions: Int = 0,
        formFields: Int = 0
    ) {
        self.strokes = strokes
        self.markups = markups
        self.stickyNotes = stickyNotes
        self.bookmarks = bookmarks
        self.redactions = redactions
        self.formFields = formFields
    }
}

// MARK: - Document Inspector Sheet (⌘I)

/// Tabbed Liquid Glass PDF Document Inspector showing document stats, editable metadata,
/// encryption/permissions badges, and a shortcut to export a password-protected PDF.
@MainActor
struct PDFInspectorSheetView: View {
    enum Tab: String, CaseIterable, Identifiable {
        case general = "General"
        case metadata = "Metadata"
        case security = "Security"
        case signatures = "Signatures"

        var id: String { rawValue }

        var systemImage: String {
            switch self {
            case .general: return "info.circle"
            case .metadata: return "doc.text"
            case .security: return "lock.shield"
            case .signatures: return "checkmark.seal"
            }
        }
    }

    let documentName: String
    let info: PDFDocumentInfo
    let counts: PDFInspectorAnnotationCounts
    var initialTab: Tab = .general
    var signatureReport: PDFSignatureVerificationReport = PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
    let onSaveMetadata: (PDFDocumentMetadata) -> Void
    let onOpenProtectExport: () -> Void
    var onReverifySignatures: () -> Void = {}
    var onTrustCertificate: (Data, String) -> Void = { _, _ in }
    var onRemoveTrustedRoot: (String) -> Void = { _ in }
    var onToggleBuiltInCCA: (Bool) -> Void = { _ in }
    var onJumpToPage: (Int) -> Void = { _ in }
    var onOpenDigitalSign: () -> Void = {}
    let onDismiss: () -> Void

    @State private var selectedTab: Tab = .general
    @State private var draftTitle: String = ""
    @State private var draftAuthor: String = ""
    @State private var draftSubject: String = ""
    @State private var draftKeywords: String = ""
    @State private var savedConfirmation: Bool = false

    private var hasUnsavedMetadataChanges: Bool {
        draftTitle != info.metadata.title
            || draftAuthor != info.metadata.author
            || draftSubject != info.metadata.subject
            || draftKeywords != info.metadata.keywords
    }

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider().opacity(0.35)
            tabPicker
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
            Divider().opacity(0.25)

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    switch selectedTab {
                    case .general:
                        generalSection
                    case .metadata:
                        metadataSection
                    case .security:
                        securitySection
                    case .signatures:
                        PDFDigitalSignaturesSectionView(
                            report: signatureReport,
                            onReverify: onReverifySignatures,
                            onTrustCertificate: onTrustCertificate,
                            onRemoveTrustedRoot: onRemoveTrustedRoot,
                            onToggleBuiltInCCA: onToggleBuiltInCCA,
                            onJumpToPage: onJumpToPage,
                            onOpenSignSheet: onOpenDigitalSign
                        )
                    }
                }
                .padding(18)
            }
        }
        .frame(minWidth: 480, idealWidth: 530, minHeight: 500, idealHeight: 560)
        .liquidGlassSurface(cornerRadius: 18)
        .onAppear {
            selectedTab = initialTab
            syncMetadataDraft(from: info.metadata)
        }
        .onChange(of: info.metadata) { _, newMetadata in
            syncMetadataDraft(from: newMetadata)
        }
        .onKeyPress(.escape) {
            onDismiss()
            return .handled
        }
    }

    // MARK: Header & Tabs

    private var headerBar: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.accentColor.opacity(0.16))
                    .frame(width: 34, height: 34)
                Image(systemName: "doc.text.magnifyingglass")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(.accentColor)
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("Document Inspector")
                    .font(.system(size: 15, weight: .semibold))
                Text(documentName)
                    .font(.system(size: 12))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }

            Spacer()

            Button("Done") {
                onDismiss()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .pointingHand()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    private var tabPicker: some View {
        HStack(spacing: 6) {
            ForEach(Tab.allCases) { tab in
                let isSelected = selectedTab == tab
                Button(action: { selectedTab = tab }) {
                    HStack(spacing: 5) {
                        Image(systemName: tab.systemImage)
                            .font(.system(size: 11.5, weight: .semibold))
                        Text(tab.rawValue)
                            .font(.system(size: 12.5, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 7)
                    .background(isSelected ? Color.accentColor.opacity(0.18) : Color.clear)
                    .foregroundColor(isSelected ? .accentColor : .secondary)
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
                .pointingHand()
            }
        }
        .padding(3)
        .background(Color.primary.opacity(0.06))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: General Tab

    private var generalSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeading("Document Properties")

            VStack(spacing: 0) {
                inspectorRow(label: "File Size", value: formattedFileSize(info.fileSizeBytes))
                Divider().opacity(0.25)
                inspectorRow(label: "Pages", value: "\(info.pageCount)")
                Divider().opacity(0.25)
                inspectorRow(label: "Page Dimensions", value: formattedDimensions(info.firstPageSizePt))
                Divider().opacity(0.25)
                inspectorRow(label: "PDF Version", value: "PDF \(info.pdfVersion)")
            }
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            sectionHeading("Security & Permissions")

            HStack(spacing: 8) {
                statusBadge(
                    title: info.isEncrypted ? "Encrypted" : "Unencrypted",
                    icon: info.isEncrypted ? "lock.fill" : "lock.open.fill",
                    tint: info.isEncrypted ? .orange : .green
                )
                statusBadge(
                    title: info.allowsPrinting ? "Print OK" : "No Print",
                    icon: "printer",
                    tint: info.allowsPrinting ? .accentColor : .secondary
                )
                statusBadge(
                    title: info.allowsCopying ? "Copy OK" : "No Copy",
                    icon: "doc.on.doc",
                    tint: info.allowsCopying ? .accentColor : .secondary
                )
            }

            sectionHeading("Annotations Summary")

            LazyVGrid(
                columns: [
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8),
                    GridItem(.flexible(), spacing: 8)
                ],
                spacing: 8
            ) {
                countTile(label: "Strokes", count: counts.strokes, icon: "scribble.variable")
                countTile(label: "Markups", count: counts.markups, icon: "highlighter")
                countTile(label: "Sticky Notes", count: counts.stickyNotes, icon: "note.text")
                countTile(label: "Bookmarks", count: counts.bookmarks, icon: "bookmark")
                countTile(label: "Redactions", count: counts.redactions, icon: "rectangle.fill")
                countTile(label: "Form Fields", count: counts.formFields, icon: "rectangle.and.pencil.and.ellipsis")
            }
        }
    }

    // MARK: Metadata Tab

    private var metadataSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeading("Editable PDF Metadata")

            VStack(alignment: .leading, spacing: 12) {
                metadataField(label: "Title", placeholder: "Document title", text: $draftTitle)
                metadataField(label: "Author", placeholder: "Author name", text: $draftAuthor)
                metadataField(label: "Subject", placeholder: "Brief subject or topic", text: $draftSubject)
                metadataField(
                    label: "Keywords",
                    placeholder: "Comma-separated keywords (e.g. finance, Q4)",
                    text: $draftKeywords
                )
            }
            .padding(14)
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            HStack(spacing: 10) {
                if savedConfirmation {
                    Label("Metadata saved", systemImage: "checkmark.circle.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.green)
                }

                Spacer()

                if hasUnsavedMetadataChanges {
                    Button("Reset") {
                        syncMetadataDraft(from: info.metadata)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .pointingHand()
                }

                Button(action: saveMetadata) {
                    Label("Save Metadata", systemImage: "checkmark")
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(!hasUnsavedMetadataChanges)
                .pointingHand()
            }

            Text("Saved metadata is stored with this Tissue Box document and embedded into exported PDF files.")
                .font(.system(size: 11.5))
                .foregroundColor(.secondary)
        }
    }

    // MARK: Security Tab

    private var securitySection: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeading("Current Encryption Status")

            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill((info.isEncrypted ? Color.orange : Color.green).opacity(0.16))
                        .frame(width: 40, height: 40)
                    Image(systemName: info.isEncrypted ? "lock.shield.fill" : "lock.open.fill")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(info.isEncrypted ? .orange : .green)
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text(info.isEncrypted ? "Password Protected" : "Not Password Protected")
                        .font(.system(size: 13.5, weight: .semibold))
                    Text(
                        info.isEncrypted
                            ? "This PDF includes encryption metadata. You can re-export with updated passwords or permissions."
                            : "Anyone with the file can open, print, and copy from this PDF."
                    )
                    .font(.system(size: 11.5))
                    .foregroundColor(.secondary)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            VStack(spacing: 0) {
                inspectorRow(label: "Printing", value: info.allowsPrinting ? "Allowed" : "Restricted")
                Divider().opacity(0.25)
                inspectorRow(label: "Copying Text & Images", value: info.allowsCopying ? "Allowed" : "Restricted")
            }
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            Button(action: {
                onOpenProtectExport()
            }) {
                HStack(spacing: 8) {
                    Image(systemName: "lock.doc.fill")
                        .font(.system(size: 14, weight: .semibold))
                    Text("Protect & Export Encrypted PDF…")
                        .font(.system(size: 13.5, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            }
            .buttonStyle(.borderedProminent)
            .pointingHand()

            Button(action: {
                onOpenDigitalSign()
            }) {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.seal.fill")
                        .font(.system(size: 14, weight: .semibold))
                    Text("Digitally Sign PDF with DSC / Certificate…")
                        .font(.system(size: 13.5, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            }
            .buttonStyle(.bordered)
            .pointingHand()
        }
    }

    // MARK: Subviews & Helpers

    private func sectionHeading(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(.secondary)
            .tracking(0.5)
    }

    private func inspectorRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 12.5))
                .foregroundColor(.secondary)
            Spacer()
            Text(value)
                .font(.system(size: 12.5, weight: .medium).monospacedDigit())
                .foregroundColor(.primary)
                .multilineTextAlignment(.trailing)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
    }

    private func statusBadge(title: String, icon: String, tint: Color) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
            Text(title)
                .font(.system(size: 11.5, weight: .semibold))
        }
        .foregroundColor(tint)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(tint.opacity(0.14))
        .clipShape(Capsule())
    }

    private func countTile(label: String, count: Int, icon: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(.accentColor)
                Spacer()
                Text("\(count)")
                    .font(.system(size: 15, weight: .bold).monospacedDigit())
                    .foregroundColor(.primary)
            }
            Text(label)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(.secondary)
                .lineLimit(1)
        }
        .padding(10)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func metadataField(label: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(.secondary)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 13))
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Color.primary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .onChange(of: text.wrappedValue) { _, _ in
                    savedConfirmation = false
                }
        }
    }

    private func syncMetadataDraft(from metadata: PDFDocumentMetadata) {
        draftTitle = metadata.title
        draftAuthor = metadata.author
        draftSubject = metadata.subject
        draftKeywords = metadata.keywords
    }

    private func saveMetadata() {
        let updated = PDFDocumentMetadata(
            title: draftTitle.trimmingCharacters(in: .whitespacesAndNewlines),
            author: draftAuthor.trimmingCharacters(in: .whitespacesAndNewlines),
            subject: draftSubject.trimmingCharacters(in: .whitespacesAndNewlines),
            keywords: draftKeywords.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        onSaveMetadata(updated)
        savedConfirmation = true
    }

    private func formattedFileSize(_ bytes: Int) -> String {
        let formatter = ByteCountFormatter()
        formatter.allowedUnits = [.useBytes, .useKB, .useMB, .useGB]
        formatter.countStyle = .file
        return formatter.string(fromByteCount: Int64(max(0, bytes)))
    }

    private func formattedDimensions(_ size: CGSize) -> String {
        guard size.width > 0, size.height > 0 else { return "—" }
        let wPt = Int(size.width.rounded())
        let hPt = Int(size.height.rounded())
        let wIn = String(format: "%.2f", size.width / 72.0)
        let hIn = String(format: "%.2f", size.height / 72.0)
        return "\(wPt) × \(hPt) pt (\(wIn) × \(hIn) in)"
    }
}

// MARK: - Password Unlock Sheet (Opening Locked PDFs)

/// Modal sheet prompting the user for a password when opening an encrypted PDF.
@MainActor
struct PDFPasswordUnlockSheet: View {
    let documentName: String
    let errorMessage: String?
    var isUnlocking: Bool = false
    let onUnlock: (String) -> Void
    let onCancel: () -> Void

    @State private var password: String = ""
    @State private var revealPassword: Bool = false
    @FocusState private var isPasswordFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.orange.opacity(0.16))
                        .frame(width: 38, height: 38)
                    Image(systemName: "lock.fill")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundColor(.orange)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text("Password Required")
                        .font(.system(size: 16, weight: .semibold))
                    Text(documentName)
                        .font(.system(size: 12))
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }
            }

            Text("This PDF is password protected. Enter the password to unlock and open it.")
                .font(.system(size: 12.5))
                .foregroundColor(.secondary)

            HStack(spacing: 8) {
                Group {
                    if revealPassword {
                        TextField("Enter password…", text: $password)
                    } else {
                        SecureField("Enter password…", text: $password)
                    }
                }
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .focused($isPasswordFocused)
                .onSubmit {
                    submitUnlock()
                }

                Button(action: { revealPassword.toggle() }) {
                    Image(systemName: revealPassword ? "eye.slash" : "eye")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
                .help(revealPassword ? "Hide password" : "Show password")
                .pointingHand()
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 9)
            .background(Color.primary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .stroke(errorMessage != nil ? Color.red.opacity(0.6) : Color.primary.opacity(0.12), lineWidth: 1)
            )

            if let errorMessage, !errorMessage.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11.5))
                    Text(errorMessage)
                        .font(.system(size: 12, weight: .medium))
                }
                .foregroundColor(.red)
            }

            HStack(spacing: 10) {
                Spacer()
                Button("Cancel") {
                    onCancel()
                }
                .buttonStyle(.bordered)
                .keyboardShortcut(.cancelAction)
                .pointingHand()

                Button(action: submitUnlock) {
                    if isUnlocking {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Text("Unlock")
                    }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(password.isEmpty || isUnlocking)
                .pointingHand()
            }
        }
        .padding(20)
        .frame(minWidth: 360, idealWidth: 400)
        .liquidGlassSurface(cornerRadius: 16)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                isPasswordFocused = true
            }
        }
        .onKeyPress(.escape) {
            onCancel()
            return .handled
        }
    }

    private func submitUnlock() {
        guard !password.isEmpty, !isUnlocking else { return }
        onUnlock(password)
    }
}

// MARK: - Protect & Encrypt Export Sheet

/// Sheet configuring `PDFSecurityOptions` (passwords + permission restrictions) prior to encrypted PDF export.
@MainActor
struct PDFProtectExportSheet: View {
    let initialOptions: PDFSecurityOptions
    let onConfirm: (PDFSecurityOptions) -> Void
    let onCancel: () -> Void

    @State private var userPassword: String
    @State private var confirmPassword: String
    @State private var ownerPassword: String
    @State private var allowPrinting: Bool
    @State private var allowCopying: Bool
    @State private var allowModifying: Bool
    @State private var showPasswords: Bool = false

    init(
        initialOptions: PDFSecurityOptions = PDFSecurityOptions(),
        onConfirm: @escaping (PDFSecurityOptions) -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.initialOptions = initialOptions
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        _userPassword = State(initialValue: initialOptions.userPassword)
        _confirmPassword = State(initialValue: initialOptions.userPassword)
        _ownerPassword = State(initialValue: initialOptions.ownerPassword)
        _allowPrinting = State(initialValue: initialOptions.allowPrinting)
        _allowCopying = State(initialValue: initialOptions.allowCopying)
        _allowModifying = State(initialValue: initialOptions.allowModifying)
    }

    private var passwordsMismatch: Bool {
        !userPassword.isEmpty && userPassword != confirmPassword
    }

    private var hasAnyPassword: Bool {
        !userPassword.isEmpty || !ownerPassword.isEmpty
    }

    private var canConfirm: Bool {
        hasAnyPassword && !passwordsMismatch
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.accentColor.opacity(0.16))
                        .frame(width: 38, height: 38)
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundColor(.accentColor)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text("Protect & Encrypt PDF")
                        .font(.system(size: 16, weight: .semibold))
                    Text("Configure password protection and viewer permissions for export.")
                        .font(.system(size: 12))
                        .foregroundColor(.secondary)
                }

                Spacer()

                Button(action: { showPasswords.toggle() }) {
                    Image(systemName: showPasswords ? "eye.slash" : "eye")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundColor(.secondary)
                }
                .buttonStyle(.plain)
                .help(showPasswords ? "Hide passwords" : "Show passwords")
                .pointingHand()
            }

            VStack(alignment: .leading, spacing: 11) {
                passwordRow(label: "Open Password", placeholder: "Required to view PDF", text: $userPassword)
                passwordRow(label: "Confirm Password", placeholder: "Re-enter open password", text: $confirmPassword)
                passwordRow(
                    label: "Owner Password (Optional)",
                    placeholder: "Controls editing & permissions",
                    text: $ownerPassword
                )
            }
            .padding(14)
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

            if passwordsMismatch {
                Label("Open passwords do not match.", systemImage: "exclamationmark.circle.fill")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.red)
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("PERMISSIONS")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.secondary)
                    .tracking(0.5)

                VStack(alignment: .leading, spacing: 8) {
                    Toggle("Allow Printing", isOn: $allowPrinting)
                    Toggle("Allow Copying Text & Images", isOn: $allowCopying)
                    Toggle("Allow Modifying & Annotations", isOn: $allowModifying)
                }
                .font(.system(size: 13))
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.045))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            HStack(spacing: 10) {
                Spacer()
                Button("Cancel") {
                    onCancel()
                }
                .buttonStyle(.bordered)
                .keyboardShortcut(.cancelAction)
                .pointingHand()

                Button("Export Protected PDF") {
                    let options = PDFSecurityOptions(
                        userPassword: userPassword,
                        ownerPassword: ownerPassword,
                        allowPrinting: allowPrinting,
                        allowCopying: allowCopying,
                        allowModifying: allowModifying
                    )
                    onConfirm(options)
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(!canConfirm)
                .pointingHand()
            }
        }
        .padding(20)
        .frame(minWidth: 400, idealWidth: 440)
        .liquidGlassSurface(cornerRadius: 16)
        .onKeyPress(.escape) {
            onCancel()
            return .handled
        }
    }

    private func passwordRow(label: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(.secondary)
            Group {
                if showPasswords {
                    TextField(placeholder, text: text)
                } else {
                    SecureField(placeholder, text: text)
                }
            }
            .textFieldStyle(.plain)
            .font(.system(size: 13))
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Color.primary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }
}

// MARK: - Interactive AcroForm Overlay View

/// SwiftUI overlay rendering positioned interactive AcroForm fields (text inputs, checkboxes,
/// radio buttons, and choice pickers) aligned to visible PDF pages in viewport screen space.
@MainActor
struct PDFFormOverlayView: View {
    let pdfDocument: PDFCanvasDocument
    let widgets: [PDFFormWidget]
    let storedFields: [PDFStoredFormField]
    let visiblePageIndices: [Int]
    let viewportOffset: CGSize
    let viewportScale: CGFloat
    var isInteractive: Bool = true
    let onUpdateField: (PDFStoredFormField) -> Void

    private var visiblePageSet: Set<Int> {
        Set(visiblePageIndices)
    }

    private var storedFieldMap: [String: PDFStoredFormField] {
        var map: [String: PDFStoredFormField] = [:]
        map.reserveCapacity(storedFields.count)
        for field in storedFields {
            map[field.fieldName] = field
        }
        return map
    }

    var body: some View {
        let visibleSet = visiblePageSet
        let fieldMap = storedFieldMap
        let visibleWidgets = widgets.filter { visibleSet.contains($0.pageIndex) }

        ZStack(alignment: .topLeading) {
            ForEach(visibleWidgets) { widget in
                let pageRect = pdfDocument.pageRect(at: widget.pageIndex)
                let canvasRect = widget.rect.toCanvasRect(in: pageRect)
                let screenRect = CGRect(
                    x: canvasRect.minX * viewportScale + viewportOffset.width,
                    y: canvasRect.minY * viewportScale + viewportOffset.height,
                    width: canvasRect.width * viewportScale,
                    height: canvasRect.height * viewportScale
                )

                if screenRect.width >= 4, screenRect.height >= 4 {
                    widgetControl(
                        widget: widget,
                        stored: fieldMap[widget.fieldName],
                        screenRect: screenRect
                    )
                    .frame(width: screenRect.width, height: screenRect.height)
                    .position(x: screenRect.midX, y: screenRect.midY)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(isInteractive)
    }

    @ViewBuilder
    private func widgetControl(
        widget: PDFFormWidget,
        stored: PDFStoredFormField?,
        screenRect: CGRect
    ) -> some View {
        switch widget.kind {
        case .text:
            textControl(widget: widget, stored: stored, screenRect: screenRect)
        case .checkbox:
            checkboxControl(widget: widget, stored: stored, screenRect: screenRect)
        case .radio:
            radioControl(widget: widget, stored: stored, screenRect: screenRect)
        case .choice:
            choiceControl(widget: widget, stored: stored, screenRect: screenRect)
        }
    }

    @ViewBuilder
    private func textControl(
        widget: PDFFormWidget,
        stored: PDFStoredFormField?,
        screenRect: CGRect
    ) -> some View {
        let binding = Binding<String>(
            get: { stored?.textValue ?? widget.defaultTextValue },
            set: { newValue in
                onUpdateField(PDFStoredFormField(
                    fieldName: widget.fieldName,
                    kind: .text,
                    textValue: newValue
                ))
            }
        )
        let fontSize = widget.isMultiline
            ? min(max(12 * viewportScale, 9), 18)
            : min(max(screenRect.height * 0.62, 9), 22)

        Group {
            if widget.isMultiline {
                TextEditor(text: binding)
                    .scrollContentBackground(.hidden)
                    .font(.system(size: fontSize))
                    .foregroundColor(.black)
                    .padding(2)
            } else {
                TextField("", text: binding)
                    .textFieldStyle(.plain)
                    .font(.system(size: fontSize))
                    .foregroundColor(.black)
                    .padding(.horizontal, max(2, 4 * viewportScale))
            }
        }
        .disabled(widget.isReadOnly)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .background(Color.accentColor.opacity(0.09))
        .overlay(
            RoundedRectangle(cornerRadius: 2)
                .stroke(Color.accentColor.opacity(0.42), lineWidth: 0.75)
        )
    }

    private func checkboxControl(
        widget: PDFFormWidget,
        stored: PDFStoredFormField?,
        screenRect: CGRect
    ) -> some View {
        let isChecked = stored?.boolValue ?? widget.defaultBoolValue
        let iconSize = min(screenRect.width, screenRect.height) * 0.72

        return Button(action: {
            guard !widget.isReadOnly else { return }
            onUpdateField(PDFStoredFormField(
                fieldName: widget.fieldName,
                kind: .checkbox,
                boolValue: !isChecked
            ))
        }) {
            ZStack {
                RoundedRectangle(cornerRadius: max(2, min(screenRect.width, screenRect.height) * 0.16))
                    .fill(isChecked ? Color.accentColor.opacity(0.88) : Color.accentColor.opacity(0.10))
                RoundedRectangle(cornerRadius: max(2, min(screenRect.width, screenRect.height) * 0.16))
                    .stroke(Color.accentColor.opacity(0.55), lineWidth: 1)
                if isChecked {
                    Image(systemName: "checkmark")
                        .font(.system(size: max(8, iconSize), weight: .bold))
                        .foregroundColor(.white)
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(widget.isReadOnly)
        .pointingHand()
    }

    private func radioControl(
        widget: PDFFormWidget,
        stored: PDFStoredFormField?,
        screenRect: CGRect
    ) -> some View {
        let optionValue = widget.onValue ?? widget.id
        let isSelected: Bool = {
            if let textVal = stored?.textValue {
                return textVal == optionValue
            }
            return widget.defaultBoolValue
        }()
        let diameter = min(screenRect.width, screenRect.height)

        return Button(action: {
            guard !widget.isReadOnly else { return }
            onUpdateField(PDFStoredFormField(
                fieldName: widget.fieldName,
                kind: .radio,
                textValue: optionValue
            ))
        }) {
            ZStack {
                Circle()
                    .fill(Color.accentColor.opacity(0.10))
                    .frame(width: diameter, height: diameter)
                Circle()
                    .stroke(Color.accentColor.opacity(isSelected ? 0.9 : 0.55), lineWidth: 1.2)
                    .frame(width: diameter, height: diameter)
                if isSelected {
                    Circle()
                        .fill(Color.accentColor)
                        .frame(width: diameter * 0.52, height: diameter * 0.52)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.plain)
        .disabled(widget.isReadOnly)
        .pointingHand()
    }

    private func choiceControl(
        widget: PDFFormWidget,
        stored: PDFStoredFormField?,
        screenRect: CGRect
    ) -> some View {
        let currentValue = stored?.textValue ?? widget.defaultTextValue
        let fontSize = min(max(screenRect.height * 0.58, 9), 20)
        let options: [String] = {
            var list = widget.options
            if !currentValue.isEmpty && !list.contains(currentValue) {
                list.insert(currentValue, at: 0)
            }
            return list
        }()

        return Menu {
            Button("Clear") {
                onUpdateField(PDFStoredFormField(
                    fieldName: widget.fieldName,
                    kind: .choice,
                    textValue: ""
                ))
            }
            Divider()
            ForEach(options, id: \.self) { option in
                Button(action: {
                    onUpdateField(PDFStoredFormField(
                        fieldName: widget.fieldName,
                        kind: .choice,
                        textValue: option
                    ))
                }) {
                    if option == currentValue {
                        Label(option, systemImage: "checkmark")
                    } else {
                        Text(option)
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(currentValue.isEmpty ? "Select…" : currentValue)
                    .font(.system(size: fontSize))
                    .foregroundColor(currentValue.isEmpty ? .secondary : .black)
                    .lineLimit(1)
                Spacer(minLength: 2)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: max(8, fontSize * 0.72), weight: .semibold))
                    .foregroundColor(.accentColor)
            }
            .padding(.horizontal, max(3, 5 * viewportScale))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.accentColor.opacity(0.09))
            .overlay(
                RoundedRectangle(cornerRadius: 2)
                    .stroke(Color.accentColor.opacity(0.42), lineWidth: 0.75)
            )
        }
        .menuStyle(.borderlessButton)
        .disabled(widget.isReadOnly)
        .pointingHand()
    }
}
