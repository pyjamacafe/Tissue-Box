import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

// MARK: - Top/Floating Digital Signature Status Banner (Acrobat-style)

@MainActor
struct PDFDigitalSignatureBannerView: View {
    let report: PDFSignatureVerificationReport
    let onInspectSignatures: () -> Void
    let onSignPDF: () -> Void
    let onDismiss: () -> Void

    private var tintColor: Color {
        switch report.overallStatus {
        case .validTrusted: return .green
        case .validUntrusted, .validExpired, .validModifiedAfterSigning: return .orange
        case .invalid: return .red
        case .none: return .accentColor
        }
    }

    private var iconName: String {
        switch report.overallStatus {
        case .validTrusted: return "checkmark.seal.fill"
        case .validUntrusted, .validExpired, .validModifiedAfterSigning: return "exclamationmark.shield.fill"
        case .invalid: return "xmark.seal.fill"
        case .none: return "signature"
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: iconName)
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(tintColor)

            Text(report.bannerSummary)
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(.primary)
                .lineLimit(1)

            Spacer(minLength: 8)

            Button("Signatures (\(report.signatures.count))") {
                onInspectSignatures()
            }
            .buttonStyle(.bordered)
            .controlSize(.mini)
            .pointingHand()

            Button("Co-Sign…") {
                onSignPDF()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.mini)
            .tint(tintColor == .red ? .accentColor : tintColor)
            .pointingHand()

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 10.5, weight: .bold))
                    .foregroundColor(.secondary)
                    .frame(width: 20, height: 20)
            }
            .buttonStyle(.plain)
            .help("Hide signature banner")
            .pointingHand()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .frame(maxWidth: 680)
        .background(tintColor.opacity(0.10))
        .liquidGlassCapsule()
        .overlay(
            Capsule()
                .stroke(tintColor.opacity(0.35), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.10), radius: 8, y: 3)
    }
}

// MARK: - Inspector Digital Signatures Tab (Verification + Certificate Chain + Trust Store)

@MainActor
struct PDFDigitalSignaturesSectionView: View {
    let report: PDFSignatureVerificationReport
    let onReverify: () -> Void
    let onTrustCertificate: (Data, String) -> Void
    let onRemoveTrustedRoot: (String) -> Void
    let onToggleBuiltInCCA: (Bool) -> Void
    let onJumpToPage: (Int) -> Void
    let onOpenSignSheet: () -> Void

    @State private var expandedSignatureIds: Set<String> = []
    @State private var showTrustManager: Bool = false
    @State private var trustBuiltInCCA: Bool = PDFSignatureTrustStore.isBuiltInCCATrustEnabled
    @State private var userTrustedRoots: [PDFTrustedRootEntry] = PDFSignatureTrustStore.loadUserTrustedRoots()
    @State private var showCertFileImporter: Bool = false
    @State private var importFeedback: String? = nil

    private var builtInRoots: [PDFTrustedRootEntry] {
        PDFSignatureTrustStore.builtInCCARoots()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Action Bar
            HStack(spacing: 8) {
                Button(action: onOpenSignSheet) {
                    Label("Digitally Sign PDF (DSC)…", systemImage: "checkmark.seal.fill")
                        .font(.system(size: 12.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.borderedProminent)
                .pointingHand()

                Button(action: {
                    refreshTrustState()
                    onReverify()
                }) {
                    Label("Re-verify", systemImage: "arrow.clockwise")
                        .font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.regular)
                .pointingHand()
            }

            // Verification Summary
            if report.signatures.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        ZStack {
                            Circle()
                                .fill(Color.secondary.opacity(0.14))
                                .frame(width: 36, height: 36)
                            Image(systemName: "signature")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.secondary)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text("No Digital Signatures")
                                .font(.system(size: 13.5, weight: .semibold))
                            Text("This PDF has not been cryptographically signed yet. Sign it using a Class 3 DSC USB token (ProxKey / ePass 2003), Keychain Smart Card, or PFX/P12 certificate.")
                                .font(.system(size: 11.5))
                                .foregroundColor(.secondary)
                        }
                    }
                    if !report.unsignedFields.isEmpty {
                        Divider().opacity(0.25)
                        Text("\(report.unsignedFields.count) blank signature field(s) detected: \(report.unsignedFields.map(\.fieldName).joined(separator: ", "))")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.accentColor)
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.045))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            } else {
                Text("EMBEDDED SIGNATURES (\(report.signatures.count))")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(.secondary)
                    .tracking(0.5)

                ForEach(report.signatures) { sig in
                    signatureCard(sig)
                }
            }

            // Trust Store Manager (India CCA + User Trusted Roots)
            DisclosureGroup(isExpanded: $showTrustManager) {
                VStack(alignment: .leading, spacing: 10) {
                    Toggle(isOn: $trustBuiltInCCA) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Trust India CCA Root CAs")
                                .font(.system(size: 12.5, weight: .semibold))
                            Text("Automatically verifies DSCs from eMudhra, Pantasign, VSign, Capricorn, SafeScrypt & all CCA-licensed CAs.")
                                .font(.system(size: 11))
                                .foregroundColor(.secondary)
                        }
                    }
                    .onChange(of: trustBuiltInCCA) { _, newValue in
                        PDFSignatureTrustStore.isBuiltInCCATrustEnabled = newValue
                        onToggleBuiltInCCA(newValue)
                    }

                    if trustBuiltInCCA {
                        ForEach(builtInRoots) { root in
                            HStack(spacing: 8) {
                                Image(systemName: "checkmark.shield.fill")
                                    .font(.system(size: 12))
                                    .foregroundColor(.green)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(root.label)
                                        .font(.system(size: 11.5, weight: .medium))
                                    Text("SHA-256: \(root.sha256Fingerprint.prefix(29))…")
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundColor(.secondary)
                                }
                                Spacer()
                                Text("Built-in")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundColor(.secondary)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Color.primary.opacity(0.04))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }

                    Divider().opacity(0.25)

                    HStack {
                        Text("Custom Trusted Certificates (\(userTrustedRoots.count))")
                            .font(.system(size: 12, weight: .semibold))
                        Spacer()
                        Button {
                            #if os(macOS)
                            importCertificateMacOS()
                            #else
                            showCertFileImporter = true
                            #endif
                        } label: {
                            Label("Import .cer / .pem…", systemImage: "plus.circle")
                                .font(.system(size: 11.5, weight: .medium))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .pointingHand()
                    }

                    if let feedback = importFeedback {
                        Text(feedback)
                            .font(.system(size: 11))
                            .foregroundColor(.secondary)
                    }

                    if userTrustedRoots.isEmpty {
                        Text("No custom certificates added yet. You can import a CA root (.cer, .crt, .der, .pem) or click “Trust Certificate” on any signature above.")
                            .font(.system(size: 11))
                            .foregroundColor(.secondary)
                    } else {
                        ForEach(userTrustedRoots) { root in
                            HStack(spacing: 8) {
                                Image(systemName: "person.badge.shield.checkmark.fill")
                                    .font(.system(size: 12))
                                    .foregroundColor(.accentColor)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(root.label)
                                        .font(.system(size: 11.5, weight: .medium))
                                    Text("SHA-256: \(root.sha256Fingerprint.prefix(29))…")
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundColor(.secondary)
                                }
                                Spacer()
                                Button(action: {
                                    userTrustedRoots = PDFSignatureTrustStore.removeTrustedRoot(fingerprint: root.sha256Fingerprint)
                                    onRemoveTrustedRoot(root.sha256Fingerprint)
                                }) {
                                    Image(systemName: "trash")
                                        .font(.system(size: 11))
                                        .foregroundColor(.red)
                                }
                                .buttonStyle(.plain)
                                .help("Remove from Trusted Certificates")
                                .pointingHand()
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Color.primary.opacity(0.04))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }
                .padding(.top, 8)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "shield.lefthalf.filled")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.accentColor)
                    Text("Trusted Certificates & India CCA Roots")
                        .font(.system(size: 12.5, weight: .semibold))
                }
            }
            .padding(12)
            .background(Color.primary.opacity(0.045))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .onAppear { refreshTrustState() }
        .fileImporter(
            isPresented: $showCertFileImporter,
            allowedContentTypes: [.x509Certificate, .data],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url) {
                    handleImportedCertData(data, fallbackLabel: url.deletingPathExtension().lastPathComponent)
                }
            }
        }
    }

    private func signatureCard(_ sig: PDFDigitalSignatureInfo) -> some View {
        let tint: Color = {
            switch sig.status {
            case .validTrusted: return .green
            case .validUntrusted, .validExpired, .validModifiedAfterSigning: return .orange
            case .invalid: return .red
            }
        }()
        let icon: String = {
            switch sig.status {
            case .validTrusted: return "checkmark.seal.fill"
            case .validUntrusted, .validExpired, .validModifiedAfterSigning: return "exclamationmark.shield.fill"
            case .invalid: return "xmark.seal.fill"
            }
        }()
        let isExpanded = expandedSignatureIds.contains(sig.id)

        return VStack(alignment: .leading, spacing: 10) {
            // Header
            HStack(alignment: .top, spacing: 10) {
                ZStack {
                    Circle()
                        .fill(tint.opacity(0.16))
                        .frame(width: 34, height: 34)
                    Image(systemName: icon)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundColor(tint)
                }

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(sig.displaySignerName)
                            .font(.system(size: 13.5, weight: .semibold))
                            .lineLimit(1)
                        Spacer()
                        Text(sig.status.shortBadge)
                            .font(.system(size: 10.5, weight: .bold))
                            .foregroundColor(tint)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(tint.opacity(0.14))
                            .clipShape(Capsule())
                    }

                    if let org = sig.certificate?.subjectOrg, !org.isEmpty {
                        Text(org)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundColor(.secondary)
                    }

                    Text(sig.statusMessage)
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            // Key verification facts
            VStack(spacing: 4) {
                factRow("Field", sig.fieldName)
                if let date = sig.effectiveSigningDate {
                    let tsSuffix = sig.timestampInfo != nil ? " (TSA Timestamped)" : ""
                    factRow("Signed On", formattedDate(date) + tsSuffix)
                }
                if let issuer = sig.certificate?.issuerDisplayName, !issuer.isEmpty {
                    factRow("Issued By", issuer)
                }
                if !sig.reason.isEmpty {
                    factRow("Reason", sig.reason)
                }
                if !sig.location.isEmpty {
                    factRow("Location", sig.location)
                }
                factRow("Integrity", sig.digestMatches && sig.cryptoSignatureValid
                    ? "\(sig.digestAlgorithm) verified • \(sig.coversEntireDocument ? "Full document" : "Revision covered")"
                    : "Verification failed (\(sig.digestAlgorithm))")
            }
            .padding(10)
            .background(Color.primary.opacity(0.035))
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

            // Actions row
            HStack(spacing: 8) {
                Button(isExpanded ? "Hide Certificate" : "Certificate Details") {
                    if isExpanded { expandedSignatureIds.remove(sig.id) }
                    else { expandedSignatureIds.insert(sig.id) }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .pointingHand()

                if let pageIdx = sig.pageIndex {
                    Button("Page \(pageIdx + 1)") {
                        onJumpToPage(pageIdx)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .pointingHand()
                }

                Spacer()

                if sig.status == .validUntrusted,
                   let trustTarget = sig.certificateChain.last ?? sig.certificate {
                    Button {
                        onTrustCertificate(trustTarget.derData, trustTarget.displayName)
                        refreshTrustState()
                    } label: {
                        Label("Trust Certificate", systemImage: "checkmark.shield")
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .pointingHand()
                }
            }

            // Expanded X.509 Certificate & Chain Details
            if isExpanded, let cert = sig.certificate {
                VStack(alignment: .leading, spacing: 6) {
                    Divider().opacity(0.25)
                    Text("X.509 CERTIFICATE DETAILS")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(.secondary)
                        .tracking(0.5)

                    factRow("Serial Number", cert.serialHex)
                    factRow("Public Key", "\(cert.publicKeyAlgorithm) (\(cert.keySizeBits)-bit)")
                    if let nb = cert.notBefore, let na = cert.notAfter {
                        factRow("Validity", "\(formattedShortDate(nb)) – \(formattedShortDate(na))")
                    }
                    if !cert.keyUsage.displayNames.isEmpty {
                        factRow("Key Usage", cert.keyUsage.displayNames.joined(separator: ", "))
                    }
                    if !cert.subjectSerialNumber.isEmpty {
                        factRow("Subject Serial / ID", cert.subjectSerialNumber)
                    }
                    factRow("SubFilter", sig.subFilter)
                    factRow("SHA-256", String(cert.sha256Fingerprint.prefix(47)) + "…")

                    if sig.certificateChain.count > 1 {
                        Text("CERTIFICATE CHAIN (\(sig.certificateChain.count))")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(.secondary)
                            .padding(.top, 4)
                        ForEach(Array(sig.certificateChain.enumerated()), id: \.element.id) { idx, c in
                            HStack(spacing: 6) {
                                Text("\(idx + 1).")
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundColor(.secondary)
                                Text(c.displayName)
                                    .font(.system(size: 11, weight: .medium))
                                Spacer()
                                Text(c.isCA ? "CA" : "Signer")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundColor(.secondary)
                            }
                        }
                    }

                    if let ts = sig.timestampInfo {
                        Text("RFC 3161 TIMESTAMP")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundColor(.secondary)
                            .padding(.top, 4)
                        factRow("TSA", ts.tsaName)
                        factRow("Time", formattedDate(ts.genTime))
                        factRow("Status", ts.imprintMatchesSignature && ts.tsaSignatureValid ? "Valid (\(ts.hashAlgorithm))" : "Unverified")
                    }
                }
                .padding(.top, 4)
            }
        }
        .padding(13)
        .background(Color.primary.opacity(0.045))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(tint.opacity(0.28), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func factRow(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(label)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(.secondary)
                .frame(width: 96, alignment: .leading)
            Text(value)
                .font(.system(size: 11.5))
                .foregroundColor(.primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func refreshTrustState() {
        trustBuiltInCCA = PDFSignatureTrustStore.isBuiltInCCATrustEnabled
        userTrustedRoots = PDFSignatureTrustStore.loadUserTrustedRoots()
    }

    private func handleImportedCertData(_ data: Data, fallbackLabel: String) {
        let beforeCount = userTrustedRoots.count
        userTrustedRoots = PDFSignatureTrustStore.addTrustedCertificate(data, customLabel: nil)
        if userTrustedRoots.count > beforeCount {
            importFeedback = "Added trusted certificate from \(fallbackLabel)."
            onReverify()
        } else {
            importFeedback = "Certificate is already trusted or could not be parsed."
        }
    }

    #if os(macOS)
    private func importCertificateMacOS() {
        let panel = NSOpenPanel()
        panel.title = "Import Trusted CA / Signer Certificate"
        panel.allowedContentTypes = [.x509Certificate, UTType(filenameExtension: "pem") ?? .data, UTType(filenameExtension: "crt") ?? .data, UTType(filenameExtension: "cer") ?? .data, UTType(filenameExtension: "der") ?? .data]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url, let data = try? Data(contentsOf: url) {
            handleImportedCertData(data, fallbackLabel: url.deletingPathExtension().lastPathComponent)
        }
    }
    #endif

    private func formattedDate(_ date: Date) -> String {
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .medium
        return df.string(from: date)
    }

    private func formattedShortDate(_ date: Date) -> String {
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .none
        return df.string(from: date)
    }
}

// MARK: - Sign PDF with DSC / Certificate Sheet

@MainActor
struct PDFDigitalSignSheetView: View {
    enum SourceTab: String, CaseIterable, Identifiable {
        case dscToken = "DSC USB Token"
        case keychain = "Keychain"
        case pfxFile = "PFX / P12"

        var id: String { rawValue }
    }

    enum StampPreset: String, CaseIterable, Identifiable {
        case bottomRight = "Bottom Right"
        case bottomLeft = "Bottom Left"
        case topRight = "Top Right"
        case topLeft = "Top Left"
        case bottomCenter = "Bottom Center"

        var id: String { rawValue }

        var normalizedRect: PDFNormalizedRect {
            switch self {
            case .bottomRight:  return PDFNormalizedRect(x: 0.60, y: 0.85, width: 0.34, height: 0.10)
            case .bottomLeft:   return PDFNormalizedRect(x: 0.06, y: 0.85, width: 0.34, height: 0.10)
            case .topRight:     return PDFNormalizedRect(x: 0.60, y: 0.05, width: 0.34, height: 0.10)
            case .topLeft:      return PDFNormalizedRect(x: 0.06, y: 0.05, width: 0.34, height: 0.10)
            case .bottomCenter: return PDFNormalizedRect(x: 0.33, y: 0.85, width: 0.34, height: 0.10)
            }
        }
    }

    enum PlacementMode: String, CaseIterable, Identifiable {
        case visible = "Visible Stamp"
        case existingField = "Blank Field"
        case invisible = "Invisible"

        var id: String { rawValue }
    }

    let documentName: String
    let pageCount: Int
    let currentPageIndex: Int
    let unsignedFields: [PDFUnsignedSignatureField]
    let hasUnsavedCanvasAnnotations: Bool
    let hasExistingDigitalSignatures: Bool
    let onPerformSign: (_ request: PDFDigitalSignRequest, _ flattenAnnotationsFirst: Bool, _ exportToFile: Bool) async throws -> Void
    let onDismiss: () -> Void

    #if os(macOS)
    @State private var selectedSource: SourceTab = .dscToken
    #else
    @State private var selectedSource: SourceTab = .pfxFile
    #endif

    // DSC PKCS#11 state
    @State private var detectedDrivers: [PDFPKCS11DriverInfo] = []
    @State private var customDriverPath: String = PDFDSCKeyProviders.customPKCS11DriverPath
    @State private var tokenPIN: String = ""
    @State private var pkcs11Identities: [PDFSigningIdentity] = []
    @State private var isScanningToken: Bool = false

    // Keychain state
    @State private var keychainIdentities: [PDFSigningIdentity] = []

    // PFX state
    @State private var pfxFileName: String = ""
    @State private var pfxData: Data? = nil
    @State private var pfxPassword: String = ""
    @State private var pfxIdentities: [PDFSigningIdentity] = []
    @State private var showPFXFileImporter: Bool = false

    // Selection & options
    @State private var selectedIdentityID: String? = nil
    @State private var placementMode: PlacementMode = .visible
    @State private var targetPageIndex: Int = 0
    @State private var stampPreset: StampPreset = .bottomRight
    @State private var selectedUnsignedFieldName: String = ""
    @State private var reason: String = "I approve this document"
    @State private var location: String = ""
    @State private var contactInfo: String = ""
    @State private var subFilter: PDFSignatureSubFilter = .pkcs7Detached
    @State private var savedHandwrittenSignatures: [SavedSignature] = SavedSignatureStore.load()
    @State private var selectedHandwrittenSigID: String = ""
    @State private var enableTSA: Bool = !PDFDSCKeyProviders.savedTSAURL.isEmpty
    @State private var tsaURL: String = PDFDSCKeyProviders.savedTSAURL
    @State private var flattenAnnotationsFirst: Bool = false
    @State private var showAdvanced: Bool = false

    @State private var isSigning: Bool = false
    @State private var errorMessage: String? = nil

    private var availableSources: [SourceTab] {
        #if os(macOS)
        return SourceTab.allCases
        #else
        return [.pfxFile, .keychain]
        #endif
    }

    private var activeIdentities: [PDFSigningIdentity] {
        switch selectedSource {
        case .dscToken: return pkcs11Identities
        case .keychain: return keychainIdentities
        case .pfxFile: return pfxIdentities
        }
    }

    private var selectedIdentity: PDFSigningIdentity? {
        activeIdentities.first { $0.id == selectedIdentityID && $0.isSigningCapable }
    }

    private var canSubmitSign: Bool {
        guard !isSigning, let id = selectedIdentity, id.isSigningCapable else { return false }
        if selectedSource == .dscToken && tokenPIN.isEmpty { return false }
        if selectedSource == .pfxFile && pfxData == nil { return false }
        return true
    }

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            Divider().opacity(0.35)

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    sourcePickerSection
                    certificateListSection

                    if selectedSource == .dscToken && !pkcs11Identities.isEmpty {
                        pinInputSection
                    }

                    placementSection
                    detailsSection

                    if hasUnsavedCanvasAnnotations {
                        annotationConflictBox
                    }

                    if let errorMessage, !errorMessage.isEmpty {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundColor(.red)
                                .font(.system(size: 13))
                            Text(errorMessage)
                                .font(.system(size: 12))
                                .foregroundColor(.red)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Color.red.opacity(0.09))
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                }
                .padding(18)
            }

            Divider().opacity(0.35)
            footerBar
        }
        .frame(minWidth: 500, idealWidth: 560, minHeight: 560, idealHeight: 650)
        .liquidGlassSurface(cornerRadius: 18)
        .onAppear {
            targetPageIndex = max(0, min(currentPageIndex, max(0, pageCount - 1)))
            if let firstUnsigned = unsignedFields.first {
                selectedUnsignedFieldName = firstUnsigned.fieldName
            }
            refreshKeySources()
        }
        .fileImporter(
            isPresented: $showPFXFileImporter,
            allowedContentTypes: [UTType(filenameExtension: "p12") ?? .pkcs12, UTType(filenameExtension: "pfx") ?? .pkcs12, .data],
            allowsMultipleSelection: false
        ) { result in
            if case .success(let urls) = result, let url = urls.first {
                let accessed = url.startAccessingSecurityScopedResource()
                defer { if accessed { url.stopAccessingSecurityScopedResource() } }
                if let data = try? Data(contentsOf: url) {
                    pfxData = data
                    pfxFileName = url.lastPathComponent
                    pfxIdentities = []
                    errorMessage = nil
                }
            }
        }
        .onKeyPress(.escape) {
            if !isSigning { onDismiss() }
            return .handled
        }
    }

    // MARK: Header & Footer

    private var headerBar: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(Color.green.opacity(0.16))
                    .frame(width: 34, height: 34)
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.green)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("Digitally Sign PDF")
                    .font(.system(size: 15, weight: .semibold))
                Text(documentName)
                    .font(.system(size: 12))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
            }
            Spacer()
            Button("Cancel") { onDismiss() }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(isSigning)
                .pointingHand()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 14)
    }

    private var footerBar: some View {
        HStack(spacing: 10) {
            if isSigning {
                ProgressView()
                    .controlSize(.small)
                Text("Signing with certificate…")
                    .font(.system(size: 12))
                    .foregroundColor(.secondary)
            }
            Spacer()
            Button("Sign & Export PDF…") {
                submitSign(exportToFile: true)
            }
            .buttonStyle(.bordered)
            .disabled(!canSubmitSign)
            .pointingHand()

            Button("Sign Document") {
                submitSign(exportToFile: false)
            }
            .buttonStyle(.borderedProminent)
            .disabled(!canSubmitSign)
            .pointingHand()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 12)
    }

    // MARK: Source Picker & Hardware DSC / PFX Controls

    private var sourcePickerSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("1. Signing Certificate Source")

            HStack(spacing: 6) {
                ForEach(availableSources) { tab in
                    let isSelected = selectedSource == tab
                    Button {
                        selectedSource = tab
                        errorMessage = nil
                        autoSelectFirstSigningIdentity()
                    } label: {
                        Text(tab.rawValue)
                            .font(.system(size: 12, weight: .semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 7)
                            .background(isSelected ? Color.accentColor.opacity(0.18) : Color.clear)
                            .foregroundColor(isSelected ? .accentColor : .secondary)
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .pointingHand()
                }
            }
            .padding(3)
            .background(Color.primary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            if selectedSource == .dscToken {
                dscTokenSetupBox
            } else if selectedSource == .pfxFile {
                pfxSetupBox
            } else {
                HStack {
                    Text("Uses signing certificates from macOS Keychain & CryptoTokenKit smart cards (YubiKey / PIV).")
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                    Spacer()
                    Button("Refresh") {
                        keychainIdentities = PDFDSCKeyProviders.discoverKeychainIdentities()
                        autoSelectFirstSigningIdentity()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .pointingHand()
                }
            }
        }
    }

    private var dscTokenSetupBox: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if detectedDrivers.isEmpty {
                    Label("No ProxKey / ePass 2003 / OpenSC driver found in standard paths", systemImage: "usb")
                        .font(.system(size: 11.5))
                        .foregroundColor(.orange)
                } else {
                    Label("Detected: \(detectedDrivers.map(\.name).joined(separator: ", "))", systemImage: "checkmark.circle.fill")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(.green)
                        .lineLimit(2)
                }
                Spacer()
                Button(isScanningToken ? "Scanning…" : "Scan Token") {
                    scanPKCS11Tokens()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(isScanningToken)
                .pointingHand()
            }

            HStack(spacing: 8) {
                SecureField("USB Token PIN (required to unlock & sign)", text: $tokenPIN)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                #if os(macOS)
                Button("Custom .dylib…") {
                    pickCustomPKCS11DriverMacOS()
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .pointingHand()
                #endif
            }

            if !customDriverPath.isEmpty {
                Text("Custom driver: \(customDriverPath)")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(12)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private var pfxSetupBox: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Button {
                    #if os(macOS)
                    pickPFXFileMacOS()
                    #else
                    showPFXFileImporter = true
                    #endif
                } label: {
                    Label(pfxFileName.isEmpty ? "Choose .pfx / .p12 File…" : pfxFileName, systemImage: "doc.badge.gearshape")
                        .font(.system(size: 12, weight: .medium))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .pointingHand()

                SecureField("Certificate password", text: $pfxPassword)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.primary.opacity(0.06))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .onSubmit { unlockPFX() }

                Button("Unlock") { unlockPFX() }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .disabled(pfxData == nil)
                    .pointingHand()
            }
            Text("Your PFX/P12 private key stays strictly in memory for signing and is never uploaded or stored.")
                .font(.system(size: 11))
                .foregroundColor(.secondary)
        }
        .padding(12)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: Certificate List (With Automatic Combo DSC KeyUsage Filtering)

    private var certificateListSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionTitle("2. Select Signing Certificate")

            if activeIdentities.isEmpty {
                Text(emptyIdentitiesHint)
                    .font(.system(size: 12))
                    .foregroundColor(.secondary)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.04))
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else {
                VStack(spacing: 6) {
                    ForEach(activeIdentities) { id in
                        let isSelected = selectedIdentityID == id.id && id.isSigningCapable
                        Button {
                            guard id.isSigningCapable else { return }
                            selectedIdentityID = id.id
                            errorMessage = nil
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: id.isEncryptionOnly
                                    ? "lock.slash.fill"
                                    : (isSelected ? "checkmark.circle.fill" : "circle"))
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundColor(id.isEncryptionOnly ? .secondary : (isSelected ? .accentColor : .secondary))

                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(id.displayName)
                                            .font(.system(size: 12.5, weight: .semibold))
                                            .foregroundColor(id.isSigningCapable ? .primary : .secondary)
                                        if id.isEncryptionOnly {
                                            Text("Encryption Only — Not for PDF Signing")
                                                .font(.system(size: 10, weight: .bold))
                                                .foregroundColor(.orange)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(Color.orange.opacity(0.14))
                                                .clipShape(Capsule())
                                        } else {
                                            Text("Signing • \(id.certificate.publicKeyAlgorithm) \(id.certificate.keySizeBits)b")
                                                .font(.system(size: 10, weight: .semibold))
                                                .foregroundColor(.green)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(Color.green.opacity(0.14))
                                                .clipShape(Capsule())
                                        }
                                    }
                                    let orgPart = id.organization.isEmpty ? "" : "\(id.organization) • "
                                    Text("\(orgPart)Issued by \(id.issuerName)")
                                        .font(.system(size: 11))
                                        .foregroundColor(.secondary)
                                        .lineLimit(1)
                                    if let expiry = id.certificate.notAfter {
                                        let expired = id.certificate.isExpired()
                                        Text(expired ? "Expired on \(shortDate(expiry))" : "Valid until \(shortDate(expiry)) • \(id.tokenLabel)")
                                            .font(.system(size: 10.5))
                                            .foregroundColor(expired ? .red : .secondary)
                                    }
                                }
                                Spacer()
                            }
                            .padding(10)
                            .background(isSelected ? Color.accentColor.opacity(0.12) : Color.primary.opacity(0.04))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(isSelected ? Color.accentColor.opacity(0.6) : Color.clear, lineWidth: 1.2)
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .opacity(id.isSigningCapable ? 1.0 : 0.62)
                        }
                        .buttonStyle(.plain)
                        .disabled(!id.isSigningCapable)
                        .pointingHand()
                    }
                }
            }
        }
    }

    private var pinInputSection: some View {
        EmptyView() // PIN field is already shown inside dscTokenSetupBox so user enters it once
    }

    // MARK: Placement & Appearance

    private var placementSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("3. Signature Placement & Appearance")

            let modes: [PlacementMode] = unsignedFields.isEmpty
                ? [.visible, .invisible]
                : [.visible, .existingField, .invisible]

            Picker("Placement", selection: $placementMode) {
                ForEach(modes) { m in Text(m.rawValue).tag(m) }
            }
            .pickerStyle(.segmented)

            if placementMode == .visible {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Page")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.secondary)
                        Picker("Page", selection: $targetPageIndex) {
                            ForEach(0..<max(1, pageCount), id: \.self) { idx in
                                Text("Page \(idx + 1)").tag(idx)
                            }
                        }
                        .labelsHidden()
                    }

                    VStack(alignment: .leading, spacing: 4) {
                        Text("Position")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.secondary)
                        Picker("Position", selection: $stampPreset) {
                            ForEach(StampPreset.allCases) { p in
                                Text(p.rawValue).tag(p)
                            }
                        }
                        .labelsHidden()
                    }
                }

                if !savedHandwrittenSignatures.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Optional Visual Handwritten Signature")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.secondary)
                        Picker("Handwritten Signature", selection: $selectedHandwrittenSigID) {
                            Text("Digital Seal Text Only").tag("")
                            ForEach(savedHandwrittenSignatures) { sig in
                                Text("Include “\(sig.name)”").tag(sig.id)
                            }
                        }
                        .labelsHidden()
                    }
                }
            } else if placementMode == .existingField {
                Picker("Blank Signature Field", selection: $selectedUnsignedFieldName) {
                    ForEach(unsignedFields) { field in
                        Text("\(field.fieldName) (Page \(field.pageIndex + 1))").tag(field.fieldName)
                    }
                }
            } else {
                Text("An invisible cryptographic signature will be embedded without altering the visual layout of any page.")
                    .font(.system(size: 11.5))
                    .foregroundColor(.secondary)
            }
        }
        .padding(12)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: Signature Metadata & Advanced Options

    private var detailsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("4. Signature Details")

            HStack(spacing: 10) {
                inputField("Reason", placeholder: "e.g. Authorized Signatory", text: $reason)
                inputField("Location", placeholder: "e.g. Mumbai, India", text: $location)
            }

            DisclosureGroup("Advanced (PAdES Format & RFC 3161 Timestamp)", isExpanded: $showAdvanced) {
                VStack(alignment: .leading, spacing: 10) {
                    inputField("Contact Info (Optional)", placeholder: "Email or phone", text: $contactInfo)

                    VStack(alignment: .leading, spacing: 4) {
                        Text("Signature Standard")
                            .font(.system(size: 11.5, weight: .semibold))
                            .foregroundColor(.secondary)
                        Picker("Format", selection: $subFilter) {
                            ForEach(PDFSignatureSubFilter.allCases) { f in
                                Text(f.displayName).tag(f)
                            }
                        }
                        .labelsHidden()
                    }

                    Toggle("Embed RFC 3161 Trusted Timestamp (Opt-in Network)", isOn: $enableTSA)
                        .font(.system(size: 12))

                    if enableTSA {
                        inputField("TSA Server URL", placeholder: "https://timestamp.digicert.com", text: $tsaURL)
                        Text("Only the SHA-256 hash of the signature is sent to the TSA — your PDF never leaves this device.")
                            .font(.system(size: 10.5))
                            .foregroundColor(.secondary)
                    }
                }
                .padding(.top, 8)
            }
            .font(.system(size: 12, weight: .medium))
        }
        .padding(12)
        .background(Color.primary.opacity(0.045))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    private var annotationConflictBox: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(isOn: $flattenAnnotationsFirst) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Bake current annotations & form fills before signing")
                        .font(.system(size: 12, weight: .semibold))
                    Text(hasExistingDigitalSignatures
                        ? "Warning: Baking annotations re-serializes the PDF and will invalidate earlier signatures. Leave off to co-sign the original signed PDF."
                        : "Turn on to lock your strokes, text markups, and filled AcroForms inside the signed PDF.")
                        .font(.system(size: 11))
                        .foregroundColor(hasExistingDigitalSignatures ? .orange : .secondary)
                }
            }
        }
        .padding(12)
        .background(Color.orange.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    // MARK: Actions

    private func refreshKeySources() {
        detectedDrivers = PDFDSCKeyProviders.discoverInstalledPKCS11Drivers(customPath: customDriverPath)
        keychainIdentities = PDFDSCKeyProviders.discoverKeychainIdentities()
        if selectedSource == .dscToken && !detectedDrivers.isEmpty {
            scanPKCS11Tokens()
        } else {
            autoSelectFirstSigningIdentity()
        }
    }

    private func scanPKCS11Tokens() {
        isScanningToken = true
        errorMessage = nil
        let path = customDriverPath
        let pin = tokenPIN.isEmpty ? nil : tokenPIN
        Task.detached(priority: .userInitiated) {
            do {
                let found = try PDFDSCKeyProviders.discoverPKCS11Identities(customPath: path, pin: pin)
                await MainActor.run {
                    pkcs11Identities = found
                    isScanningToken = false
                    if found.isEmpty {
                        errorMessage = detectedDrivers.isEmpty
                            ? "No DSC PKCS#11 driver found. Install your ProxKey / ePass 2003 driver (or OpenSC) or select a custom .dylib."
                            : "No DSC USB token detected. Plug in your ProxKey / ePass 2003 token, enter your PIN if required, and click Scan Token."
                    } else {
                        autoSelectFirstSigningIdentity()
                    }
                }
            } catch {
                await MainActor.run {
                    isScanningToken = false
                    errorMessage = error.localizedDescription
                }
            }
        }
    }

    private func unlockPFX() {
        guard let data = pfxData else { return }
        errorMessage = nil
        do {
            let found = try PDFDSCKeyProviders.inspectPFXIdentities(pfxData: data, password: pfxPassword)
            pfxIdentities = found
            autoSelectFirstSigningIdentity()
        } catch {
            pfxIdentities = []
            errorMessage = error.localizedDescription
        }
    }

    private func autoSelectFirstSigningIdentity() {
        if let first = activeIdentities.first(where: { $0.isSigningCapable }) {
            selectedIdentityID = first.id
        } else {
            selectedIdentityID = nil
        }
    }

    private func submitSign(exportToFile: Bool) {
        guard let identity = selectedIdentity else { return }
        isSigning = true
        errorMessage = nil

        if enableTSA {
            PDFDSCKeyProviders.savedTSAURL = tsaURL
        }

        let placement: PDFSignaturePlacement
        switch placementMode {
        case .visible:
            placement = .visible(pageIndex: targetPageIndex, rect: stampPreset.normalizedRect)
        case .existingField:
            if let f = unsignedFields.first(where: { $0.fieldName == selectedUnsignedFieldName }) ?? unsignedFields.first {
                placement = .existingField(fieldName: f.fieldName, pageIndex: f.pageIndex, rect: f.rect)
            } else {
                placement = .visible(pageIndex: targetPageIndex, rect: stampPreset.normalizedRect)
            }
        case .invisible:
            placement = .invisible
        }

        let handwritten = savedHandwrittenSignatures.first { $0.id == selectedHandwrittenSigID }
        let req = PDFDigitalSignRequest(
            identity: identity,
            pin: selectedSource == .pfxFile ? pfxPassword : tokenPIN,
            pfxData: selectedSource == .pfxFile ? pfxData : nil,
            placement: placement,
            reason: reason,
            location: location,
            contactInfo: contactInfo,
            subFilter: subFilter,
            handwrittenSignature: handwritten,
            tsaURL: enableTSA ? tsaURL : nil
        )

        Task {
            do {
                try await onPerformSign(req, flattenAnnotationsFirst, exportToFile)
                await MainActor.run { isSigning = false }
            } catch {
                await MainActor.run {
                    isSigning = false
                    errorMessage = error.localizedDescription
                }
            }
        }
    }

    #if os(macOS)
    private func pickCustomPKCS11DriverMacOS() {
        let panel = NSOpenPanel()
        panel.title = "Select PKCS#11 DSC Token Driver (.dylib or .so)"
        panel.allowedContentTypes = [UTType(filenameExtension: "dylib") ?? .data, UTType(filenameExtension: "so") ?? .data, .data]
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = true
        if panel.runModal() == .OK, let url = panel.url {
            customDriverPath = url.path
            PDFDSCKeyProviders.customPKCS11DriverPath = url.path
            detectedDrivers = PDFDSCKeyProviders.discoverInstalledPKCS11Drivers(customPath: url.path)
            scanPKCS11Tokens()
        }
    }

    private func pickPFXFileMacOS() {
        let panel = NSOpenPanel()
        panel.title = "Choose PFX / P12 Digital Signature Certificate"
        panel.allowedContentTypes = [UTType(filenameExtension: "pfx") ?? .pkcs12, UTType(filenameExtension: "p12") ?? .pkcs12, .pkcs12]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url, let data = try? Data(contentsOf: url) {
            pfxData = data
            pfxFileName = url.lastPathComponent
            pfxIdentities = []
            errorMessage = nil
        }
    }
    #endif

    // MARK: Small View Helpers

    private var emptyIdentitiesHint: String {
        switch selectedSource {
        case .dscToken:
            return "Plug in your ProxKey or ePass 2003 USB token and click “Scan Token” above. Some tokens require entering your PIN before listing certificates."
        case .keychain:
            return "No signing certificates found in Keychain. Import a certificate into Keychain Access or plug in a CryptoTokenKit Smart Card."
        case .pfxFile:
            return "Select a .pfx or .p12 certificate file, enter its password, and click “Unlock”."
        }
    }

    private func sectionTitle(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.system(size: 10.5, weight: .bold))
            .foregroundColor(.secondary)
            .tracking(0.5)
    }

    private func inputField(_ label: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundColor(.secondary)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(Color.primary.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private func shortDate(_ date: Date) -> String {
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .none
        return df.string(from: date)
    }
}
