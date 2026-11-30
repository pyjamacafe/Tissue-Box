import SwiftUI

/// Advanced PDF Export & Print sheet supporting Quartz-equivalent filters,
/// permanent 300 DPI redaction baking, and password/permission encryption.
@MainActor
struct PDFExportOptionsSheet: View {
    let documentTitle: String
    let pageCount: Int
    let baseByteCount: Int
    let redactionCount: Int
    let redactedPageCount: Int
    let isBusy: Bool
    let onExport: (PDFExportFilter, Bool, PDFSecurityOptions) -> Void
    let onPrint: () -> Void
    let onClose: () -> Void

    @State private var selectedFilter: PDFExportFilter
    @State private var bakeRedactions: Bool
    @State private var enableSecurity: Bool
    @State private var security: PDFSecurityOptions
    @State private var revealPasswords: Bool = false

    init(
        documentTitle: String = "Document",
        pageCount: Int = 0,
        baseByteCount: Int = 0,
        redactionCount: Int = 0,
        redactedPageCount: Int? = nil,
        initialFilter: PDFExportFilter = .none,
        initialBakeRedactions: Bool? = nil,
        initialSecurity: PDFSecurityOptions = PDFSecurityOptions(),
        isBusy: Bool = false,
        onExport: @escaping (PDFExportFilter, Bool, PDFSecurityOptions) -> Void,
        onPrint: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        self.documentTitle = documentTitle
        self.pageCount = pageCount
        self.baseByteCount = baseByteCount
        self.redactionCount = redactionCount
        self.redactedPageCount = redactedPageCount ?? (redactionCount > 0 ? max(1, min(redactionCount, max(pageCount, 1))) : 0)
        self.isBusy = isBusy
        self.onExport = onExport
        self.onPrint = onPrint
        self.onClose = onClose
        self._selectedFilter = State(initialValue: initialFilter)
        self._bakeRedactions = State(initialValue: initialBakeRedactions ?? (redactionCount > 0))
        self._enableSecurity = State(initialValue: initialSecurity.isEnabled)
        self._security = State(initialValue: initialSecurity)
    }

    private var effectiveBakeRedactions: Bool {
        redactionCount > 0 && bakeRedactions
    }

    private var effectiveSecurity: PDFSecurityOptions {
        guard enableSecurity else { return PDFSecurityOptions() }
        return security
    }

    private var estimatedBytes: Int {
        PDFExportFilterEngine.estimatedOutputBytes(
            baseByteCount: baseByteCount,
            pageCount: max(pageCount, 1),
            filter: selectedFilter,
            redactedPageCount: redactedPageCount,
            bakeRedactions: effectiveBakeRedactions
        )
    }

    private var outputModeBadge: (label: String, tint: Color) {
        if selectedFilter == .none {
            if effectiveBakeRedactions {
                return ("Hybrid Vector + Baked Redactions", .orange)
            }
            return ("Original Vector", .green)
        }
        return ("Filtered Raster PDF", .blue)
    }

    private var passwordWarning: String? {
        guard enableSecurity else { return nil }
        if security.userPassword.isEmpty && security.ownerPassword.isEmpty {
            return "Enter an Open Password or Owner Password to enable PDF encryption."
        }
        return nil
    }

    private var formattedEstimatedSize: String {
        let formatter = ByteCountFormatter()
        formatter.allowedUnits = [.useKB, .useMB]
        formatter.countStyle = .file
        return formatter.string(fromByteCount: Int64(max(estimatedBytes, 0)))
    }

    private var formattedOriginalSize: String {
        let formatter = ByteCountFormatter()
        formatter.allowedUnits = [.useKB, .useMB]
        formatter.countStyle = .file
        return formatter.string(fromByteCount: Int64(max(baseByteCount, 0)))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Form {
                    filterSection
                    if redactionCount > 0 {
                        redactionSection
                    }
                    securitySection
                    summarySection
                }
                .formStyle(.grouped)

                Divider()
                footerBar
            }
            .navigationTitle("Export & Print PDF")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onClose)
                        .disabled(isBusy)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 480, idealWidth: 520, minHeight: 500, idealHeight: 620)
        #endif
    }

    // MARK: - Sections

    private var filterSection: some View {
        Section {
            ForEach(PDFExportFilter.allCases, id: \.self) { filter in
                Button {
                    selectedFilter = filter
                } label: {
                    HStack(spacing: 12) {
                        filterPreviewSwatch(for: filter)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(filter.title)
                                .font(.body.weight(selectedFilter == filter ? .semibold : .regular))
                                .foregroundStyle(.primary)
                            Text(Self.description(for: filter))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: selectedFilter == filter ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 18))
                            .foregroundStyle(selectedFilter == filter ? Color.accentColor : Color.secondary.opacity(0.45))
                    }
                    .padding(.vertical, 3)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }
        } header: {
            Text("Quartz Export Filter")
        } footer: {
            if pageCount > 0 {
                Text("\(documentTitle) · \(pageCount) \(pageCount == 1 ? "page" : "pages")\(baseByteCount > 0 ? " (\(formattedOriginalSize))" : "")")
            }
        }
    }

    private var redactionSection: some View {
        Section {
            Toggle(isOn: $bakeRedactions) {
                HStack(spacing: 8) {
                    Image(systemName: "rectangle.fill.on.rectangle.fill")
                        .foregroundStyle(.red)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text("Permanently Bake Redactions")
                                .font(.body.weight(.medium))
                            Text("\(redactionCount)")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Color.red.opacity(0.14), in: Capsule())
                                .foregroundStyle(.red)
                        }
                        Text("Flattens redacted pages to 300 DPI images with solid black boxes so zero underlying text or vectors survive.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .disabled(isBusy)

            if !bakeRedactions {
                Label {
                    Text("Redactions will only appear as visual overlays; underlying PDF text may still be selectable or searchable.")
                        .font(.caption)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                .foregroundStyle(.secondary)
            }
        } header: {
            Text("Redaction Security")
        }
    }

    private var securitySection: some View {
        Section {
            Toggle(isOn: $enableSecurity) {
                Label("Password Protection & Permissions", systemImage: "lock.shield")
            }
            .disabled(isBusy)

            if enableSecurity {
                HStack {
                    Group {
                        if revealPasswords {
                            TextField("Open Password (required to view)", text: $security.userPassword)
                        } else {
                            SecureField("Open Password (required to view)", text: $security.userPassword)
                        }
                    }
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()

                    Button {
                        revealPasswords.toggle()
                    } label: {
                        Image(systemName: revealPasswords ? "eye.slash" : "eye")
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help(revealPasswords ? "Hide passwords" : "Show passwords")
                }

                Group {
                    if revealPasswords {
                        TextField("Owner Password (for permissions)", text: $security.ownerPassword)
                    } else {
                        SecureField("Owner Password (for permissions)", text: $security.ownerPassword)
                    }
                }
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()

                Toggle("Allow Printing", isOn: $security.allowPrinting)
                Toggle("Allow Copying Text & Images", isOn: $security.allowCopying)
                Toggle("Allow Modifying & Annotating", isOn: $security.allowModifying)

                if let warning = passwordWarning {
                    Label(warning, systemImage: "info.circle")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }
        } header: {
            Text("Encryption")
        }
    }

    private var summarySection: some View {
        Section {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Output Summary")
                        .font(.subheadline.weight(.medium))
                    HStack(spacing: 6) {
                        Text(outputModeBadge.label)
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(outputModeBadge.tint.opacity(0.14), in: Capsule())
                            .foregroundStyle(outputModeBadge.tint)
                        if effectiveSecurity.isEnabled {
                            Label("Encrypted", systemImage: "lock.fill")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(Color.purple.opacity(0.14), in: Capsule())
                                .foregroundStyle(.purple)
                        }
                    }
                }
                Spacer()
                if baseByteCount > 0 {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text("Est. Size")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text("~\(formattedEstimatedSize)")
                            .font(.callout.weight(.semibold).monospacedDigit())
                    }
                }
            }
        }
    }

    // MARK: - Footer Bar

    private var footerBar: some View {
        HStack(spacing: 10) {
            Button(action: onPrint) {
                Label("Print…", systemImage: "printer")
            }
            .buttonStyle(.bordered)
            .disabled(isBusy)

            Spacer()

            Button("Cancel", action: onClose)
                .buttonStyle(.bordered)
                .disabled(isBusy)

            Button {
                onExport(selectedFilter, effectiveBakeRedactions, effectiveSecurity)
            } label: {
                HStack(spacing: 6) {
                    if isBusy {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "arrow.up.doc")
                    }
                    Text(isBusy ? "Exporting…" : "Export PDF")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(isBusy || passwordWarning != nil)
            .keyboardShortcut(.defaultAction)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
    }

    // MARK: - Filter Metadata & Swatch Preview

    private func filterPreviewSwatch(for filter: PDFExportFilter) -> some View {
        let colors: [Color] = {
            switch filter {
            case .none:
                return [.blue, .orange, .green]
            case .reduceSize:
                return [.teal, .blue, .indigo]
            case .grayscale:
                return [Color(white: 0.25), Color(white: 0.55), Color(white: 0.80)]
            case .blackAndWhite:
                return [.black, Color(white: 0.12), Color(white: 0.92)]
            case .sepia:
                return [
                    Color(red: 0.44, green: 0.30, blue: 0.18),
                    Color(red: 0.67, green: 0.52, blue: 0.36),
                    Color(red: 0.87, green: 0.78, blue: 0.65),
                ]
            }
        }()

        return ZStack {
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: colors,
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .frame(width: 30, height: 30)
                .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
                )

            Image(systemName: Self.iconName(for: filter))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.35), radius: 1, y: 0.5)
        }
    }

    private static func iconName(for filter: PDFExportFilter) -> String {
        switch filter {
        case .none: return "doc.richtext"
        case .reduceSize: return "arrow.down.right.and.arrow.up.left"
        case .grayscale: return "circle.lefthalf.filled"
        case .blackAndWhite: return "contrast"
        case .sepia: return "sun.haze.fill"
        }
    }

    private static func description(for filter: PDFExportFilter) -> String {
        switch filter {
        case .none:
            return "Preserves crisp vector text, links, and original colors with zero re-compression."
        case .reduceSize:
            return "Re-samples pages at 144 DPI JPEG for smaller email and web attachments."
        case .grayscale:
            return "Converts pages to smooth monochrome grayscale at high resolution."
        case .blackAndWhite:
            return "High-contrast black & white optimized for crisp laser printing and scans."
        case .sepia:
            return "Applies a warm archival sepia tone across all pages."
        }
    }
}
