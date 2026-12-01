import CryptoKit
import Foundation
import Security
#if os(macOS)
import Darwin
#endif

// MARK: - Discovered DSC Token Driver Info

nonisolated struct PDFPKCS11DriverInfo: Identifiable, Equatable, Sendable {
    var id: String { path }
    var name: String
    var path: String
    var supportsNativeArch: Bool
    var supportsX86_64: Bool
    var needsRosettaBridge: Bool
}

// MARK: - DSC Key & Certificate Providers (PKCS#11 USB Tokens, Keychain/CTK, PFX/P12, TSA)

nonisolated enum PDFDSCKeyProviders {

    static let customPKCS11PathDefaultsKey = "TissueBox.CustomPKCS11DriverPath.v1"
    static let customTSAURLDefaultsKey = "TissueBox.CustomTSAURL.v1"

    static var customPKCS11DriverPath: String {
        get { UserDefaults.standard.string(forKey: customPKCS11PathDefaultsKey) ?? "" }
        set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: customPKCS11PathDefaultsKey) }
    }

    static var savedTSAURL: String {
        get { UserDefaults.standard.string(forKey: customTSAURLDefaultsKey) ?? "" }
        set { UserDefaults.standard.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: customTSAURLDefaultsKey) }
    }

    // MARK: - 1. Discover Keychain & CryptoTokenKit Identities (macOS + iPadOS)

    /// Enumerates signing identities from macOS Keychain / CryptoTokenKit smart cards (YubiKey PIV, SmartCard, imported certs).
    static func discoverKeychainIdentities() -> [PDFSigningIdentity] {
        let query: [CFString: Any] = [
            kSecClass: kSecClassIdentity,
            kSecMatchLimit: kSecMatchLimitAll,
            kSecReturnRef: true,
            kSecReturnPersistentRef: true,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess else { return [] }

        var rawItems: [[CFString: Any]] = []
        if let arr = result as? [[CFString: Any]] {
            rawItems = arr
        } else if let single = result as? [CFString: Any] {
            rawItems = [single]
        }

        // Also gather all certificates in Keychain to assemble intermediate chains when available
        let allKeychainCerts = fetchAllKeychainCertificatesDER()
        var identities: [PDFSigningIdentity] = []
        var seenFingerprints = Set<String>()

        for item in rawItems {
            guard let refAny = item[kSecValueRef] else { continue }
            let secIdentity = refAny as! SecIdentity
            let persistentRef = item[kSecValuePersistentRef] as? Data

            var certRef: SecCertificate?
            guard SecIdentityCopyCertificate(secIdentity, &certRef) == errSecSuccess,
                  let secCert = certRef else {
                continue
            }
            let der = SecCertificateCopyData(secCert) as Data
            guard let parsed = X509CertificateParser.parse(der) else { continue }
            guard seenFingerprints.insert(parsed.sha256Fingerprint).inserted else { continue }

            let chain = buildCertificateChain(leaf: parsed, pool: allKeychainCerts)
            identities.append(PDFSigningIdentity(
                id: "keychain-\(parsed.sha256Fingerprint)",
                source: .keychain,
                tokenLabel: "System Keychain / Smart Card",
                pkcs11LibraryPath: nil,
                pkcs11SlotID: nil,
                pkcs11ObjectIDHex: nil,
                pkcs11NeedsRosettaBridge: false,
                keychainPersistentRef: persistentRef,
                certificate: parsed,
                certificateChainDER: chain
            ))
        }

        // Put valid signing-capable certs first, encryption-only certs last
        identities.sort { lhs, rhs in
            if lhs.isSigningCapable != rhs.isSigningCapable { return lhs.isSigningCapable }
            return lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName) == .orderedAscending
        }
        return identities
    }

    // MARK: - 2. Load PFX / P12 Software Certificate (macOS + iPadOS — Isolated, Never Pollutes Login Keychain)

    /// Imports a `.pfx`/`.p12` archive in complete isolation so it NEVER persists into the user's macOS login Keychain.
    /// On iOS/iPadOS `SecPKCS12Import` is already strictly in-memory; on macOS it would otherwise write into
    /// `login.keychain-db`, so we bind the import to a disposable ephemeral keychain deleted immediately in `defer`.
    private static func withIsolatedPFXImport<T>(
        pfxData: Data,
        password: String,
        _ body: ([[String: Any]]) throws -> T
    ) throws -> T {
        guard !pfxData.isEmpty else {
            throw PDFDigitalSignatureError.pfxImportFailed("Selected PFX/P12 file is empty.")
        }

        #if os(macOS)
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TissueBox-PFX-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let kcPath = tempDir.appendingPathComponent("ephemeral.keychain-db").path
        var randBytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, randBytes.count, &randBytes)
        let ephemeralPass = randBytes.map { String(format: "%02x", $0) }.joined()

        var tempKeychain: SecKeychain?
        let createStatus = ephemeralPass.withCString { cPass in
            SecKeychainCreate(kcPath, UInt32(ephemeralPass.utf8.count), cPass, false, nil, &tempKeychain)
        }
        guard createStatus == errSecSuccess, let kc = tempKeychain else {
            throw PDFDigitalSignatureError.pfxImportFailed("Could not initialize isolated temporary keychain (OSStatus \(createStatus)).")
        }
        defer {
            SecKeychainDelete(kc)
            try? FileManager.default.removeItem(atPath: kcPath)
        }

        let options: [CFString: Any] = [
            kSecImportExportPassphrase: password,
            kSecImportExportKeychain: kc,
        ]
        #else
        let options: [CFString: Any] = [kSecImportExportPassphrase: password]
        #endif

        var itemsCF: CFArray?
        let status = SecPKCS12Import(pfxData as CFData, options as CFDictionary, &itemsCF)

        if status == errSecAuthFailed {
            throw PDFDigitalSignatureError.incorrectPinOrPassword("Incorrect PFX/P12 password.")
        }
        guard status == errSecSuccess, let items = itemsCF as? [[String: Any]], !items.isEmpty else {
            throw PDFDigitalSignatureError.pfxImportFailed("Unable to decode PFX/P12 archive (OSStatus \(status)).")
        }
        return try body(items)
    }

    static func inspectPFXIdentities(pfxData: Data, password: String) throws -> [PDFSigningIdentity] {
        try withIsolatedPFXImport(pfxData: pfxData, password: password) { items in
            var identities: [PDFSigningIdentity] = []
            for item in items {
                guard let idRef = item[kSecImportItemIdentity as String] else { continue }
                let secIdentity = idRef as! SecIdentity
                var certRef: SecCertificate?
                guard SecIdentityCopyCertificate(secIdentity, &certRef) == errSecSuccess, let secCert = certRef else {
                    continue
                }
                let leafDER = SecCertificateCopyData(secCert) as Data
                guard let parsed = X509CertificateParser.parse(leafDER) else { continue }

                var chainDER: [Data] = [leafDER]
                if let chain = item[kSecImportItemCertChain as String] as? [SecCertificate] {
                    for c in chain {
                        let d = SecCertificateCopyData(c) as Data
                        if !chainDER.contains(d) {
                            chainDER.append(d)
                        }
                    }
                }

                identities.append(PDFSigningIdentity(
                    id: "pfx-\(parsed.sha256Fingerprint)",
                    source: .pfxFile,
                    tokenLabel: "PFX / P12 Certificate",
                    pkcs11LibraryPath: nil,
                    pkcs11SlotID: nil,
                    pkcs11ObjectIDHex: nil,
                    pkcs11NeedsRosettaBridge: false,
                    keychainPersistentRef: nil,
                    certificate: parsed,
                    certificateChainDER: chainDER
                ))
            }

            if identities.isEmpty {
                throw PDFDigitalSignatureError.pfxImportFailed("No certificate with a private key was found inside the PFX/P12 file.")
            }
            return identities
        }
    }

    // MARK: - 3. Discover Installed PKCS#11 USB DSC Token Drivers (macOS)

    static func discoverInstalledPKCS11Drivers(customPath: String? = nil) -> [PDFPKCS11DriverInfo] {
        #if os(macOS)
        var candidates: [(String, String)] = []

        let custom = (customPath ?? customPKCS11DriverPath).trimmingCharacters(in: .whitespacesAndNewlines)
        if !custom.isEmpty {
            candidates.append(("Custom DSC Driver", custom))
        }

        candidates.append(contentsOf: [
            // ProxKey (WatchData PROXKey CSP India)
            ("ProxKey (WatchData)", "/usr/local/lib/libwdpkcs.dylib"),
            ("ProxKey (WatchData)", "/Library/WatchData/lib/libwdpkcs.dylib"),
            ("ProxKey (WatchData)", "/usr/lib/libwdpkcs.dylib"),
            ("ProxKey (WatchData)", "/Library/Frameworks/WatchData/libwdpkcs.dylib"),
            ("ProxKey (WatchData)", "/Applications/PROXKey/libwdpkcs.dylib"),
            // ePass 2003 Auto (Feitian / HyperPKI HYP2003)
            ("ePass 2003 (Feitian/HyperPKI)", "/usr/local/lib/libcastle.1.0.0.dylib"),
            ("ePass 2003 (Feitian/HyperPKI)", "/usr/local/lib/libcastle.dylib"),
            ("ePass 2003 (Feitian/HyperPKI)", "/Library/ePass2003/libcastle.1.0.0.dylib"),
            ("ePass 2003 (Feitian/HyperPKI)", "/usr/local/lib/libeps2003csp11.dylib"),
            ("ePass 2003 (Feitian/HyperPKI)", "/Library/Frameworks/ePass2003/libcastle.1.0.0.dylib"),
            ("ePass 2003 (HyperPKI)", "/usr/local/lib/libhyp2003csp11.dylib"),
            // SafeNet / Gemalto eToken
            ("SafeNet eToken", "/usr/local/lib/libeToken.dylib"),
            ("SafeNet eToken", "/Library/Frameworks/eToken.framework/Versions/Current/libeToken.dylib"),
            // OpenSC (Universal ARM64 + x86_64 driver supporting ePass2003, ProxKey, YubiKey, PIV)
            ("OpenSC PKCS#11", "/Library/OpenSC/lib/opensc-pkcs11.so"),
            ("OpenSC PKCS#11 (Homebrew)", "/opt/homebrew/lib/opensc-pkcs11.so"),
            ("OpenSC PKCS#11 (Local)", "/usr/local/lib/opensc-pkcs11.so"),
            ("YubiKey PKCS#11 (ykcs11)", "/opt/homebrew/lib/libykcs11.dylib"),
            ("YubiKey PKCS#11 (ykcs11)", "/usr/local/lib/libykcs11.dylib"),
        ])

        var found: [PDFPKCS11DriverInfo] = []
        var seenPaths = Set<String>()
        let fm = FileManager.default

        for (driverName, driverPath) in candidates {
            let resolved = URL(fileURLWithPath: driverPath).resolvingSymlinksInPath().path
            guard fm.fileExists(atPath: driverPath), seenPaths.insert(resolved).inserted else { continue }
            let arch = inspectMachOArchitectures(atPath: resolved)
            #if arch(arm64)
            let nativeSupported = arch.hasArm64
            let needsRosetta = !arch.hasArm64 && arch.hasX86_64
            #else
            let nativeSupported = arch.hasX86_64
            let needsRosetta = false
            #endif
            found.append(PDFPKCS11DriverInfo(
                name: driverName,
                path: driverPath,
                supportsNativeArch: nativeSupported,
                supportsX86_64: arch.hasX86_64,
                needsRosettaBridge: needsRosetta
            ))
        }
        return found
        #else
        return []
        #endif
    }

    /// Scans all detected PKCS#11 DSC USB token drivers (ProxKey, ePass 2003, SafeNet, OpenSC, custom)
    /// and returns certificates found on plugged-in USB tokens.
    static func discoverPKCS11Identities(customPath: String? = nil, pin: String? = nil) throws -> [PDFSigningIdentity] {
        #if os(macOS)
        let drivers = discoverInstalledPKCS11Drivers(customPath: customPath)
        guard !drivers.isEmpty else { return [] }

        var results: [PDFSigningIdentity] = []
        var seenFingerprints = Set<String>()
        var lastError: Error?

        for driver in drivers {
            do {
                let found: [PDFSigningIdentity]
                if driver.supportsNativeArch {
                    found = try PKCS11NativeSession.listIdentities(driver: driver, pin: pin)
                } else if driver.needsRosettaBridge {
                    found = try PKCS11RosettaBridge.listIdentities(driver: driver, pin: pin)
                } else {
                    continue
                }
                for identity in found {
                    if seenFingerprints.insert(identity.certificate.sha256Fingerprint).inserted {
                        results.append(identity)
                    }
                }
            } catch {
                lastError = error
            }
        }

        if results.isEmpty, let err = lastError, pin != nil {
            throw err
        }

        results.sort { lhs, rhs in
            if lhs.isSigningCapable != rhs.isSigningCapable { return lhs.isSigningCapable }
            return lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName) == .orderedAscending
        }
        return results
        #else
        return []
        #endif
    }

    // MARK: - 4. End-to-End High-Level Sign Coordinator

    /// Signs `pdfData` incrementally using the selected identity (DSC USB token, Keychain, or PFX/P12)
    /// and optional RFC 3161 TSA server.
    static func signPDF(
        pdfData: Data,
        request: PDFDigitalSignRequest
    ) async throws -> Data {
        guard !pdfData.isEmpty else {
            throw PDFDigitalSignatureError.emptyPDF
        }
        if request.identity.isEncryptionOnly {
            throw PDFDigitalSignatureError.encryptionOnlyCertificate(request.identity.displayName)
        }

        let tsaClient: ((Data) async throws -> Data)? = {
            guard let urlStr = request.tsaURL?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !urlStr.isEmpty else {
                return nil
            }
            return { sigBytes in
                try await requestRFC3161Timestamp(signatureBytes: sigBytes, tsaURLString: urlStr)
            }
        }()

        return try await PDFDigitalSignatureEngine.signPDFIncrementally(
            pdfData: pdfData,
            certificate: request.identity.certificate,
            certificateChainDER: request.identity.certificateChainDER,
            placement: request.placement,
            reason: request.reason,
            location: request.location,
            contactInfo: request.contactInfo,
            subFilter: request.subFilter,
            handwrittenSignature: request.handwrittenSignature,
            tsaClient: tsaClient,
            signAttributes: { signedAttrsDER in
                switch request.identity.source {
                case .keychain:
                    return try signWithKeychainIdentity(request.identity, message: signedAttrsDER)
                case .pfxFile:
                    guard let pfx = request.pfxData, !pfx.isEmpty else {
                        throw PDFDigitalSignatureError.pfxImportFailed("PFX/P12 file data was not provided.")
                    }
                    return try signWithPFX(pfxData: pfx, password: request.pin, targetFingerprint: request.identity.certificate.sha256Fingerprint, message: signedAttrsDER)
                case .pkcs11Token:
                    #if os(macOS)
                    return try signWithPKCS11(identity: request.identity, pin: request.pin, message: signedAttrsDER)
                    #else
                    throw PDFDigitalSignatureError.pkcs11DriverNotFound("Hardware PKCS#11 USB DSC tokens are supported on macOS, Windows, and Linux.")
                    #endif
                }
            }
        )
    }

    // MARK: - 5. Optional RFC 3161 TSA Client (Zero PDF Data Sent — Only Signature Hash)

    static func requestRFC3161Timestamp(signatureBytes: Data, tsaURLString: String) async throws -> Data {
        guard let url = URL(string: tsaURLString),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            throw PDFDigitalSignatureError.tsaFailed("Invalid TSA URL: \(tsaURLString)")
        }

        let hash = Data(SHA256.hash(data: signatureBytes))
        let msgImprint = ASN1DER.encodeSequence([
            ASN1DER.encodeAlgorithmIdentifier(oid: PKCSOID.sha256, includeNullParam: true),
            ASN1DER.encodeOctetString(hash),
        ])
        var nonceBytes = [UInt8](repeating: 0, count: 8)
        _ = SecRandomCopyBytes(kSecRandomDefault, nonceBytes.count, &nonceBytes)
        let nonce = ASN1DER.encodeUnsignedIntegerBytes(Data(nonceBytes))

        // TimeStampReq ::= SEQUENCE { version(1), messageImprint, nonce, certReq TRUE }
        let tsReq = ASN1DER.encodeSequence([
            ASN1DER.encodeInteger(1),
            msgImprint,
            nonce,
            Data([ASN1DER.tagBoolean, 0x01, 0xFF]),
        ])

        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/timestamp-query", forHTTPHeaderField: "Content-Type")
        req.httpBody = tsReq

        let (respData, httpResp) = try await URLSession.shared.data(for: req)
        if let http = httpResp as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            throw PDFDigitalSignatureError.tsaFailed("Timestamp server returned HTTP \(http.statusCode).")
        }

        // TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken ContentInfo OPTIONAL }
        guard let respNode = ASN1DER.parse(respData),
              respNode.tag == ASN1DER.tagSequence,
              respNode.children.count >= 2 else {
            throw PDFDigitalSignatureError.tsaFailed("Timestamp server returned an invalid RFC 3161 response.")
        }
        let statusInfo = respNode.children[0]
        if let statusInt = statusInfo.children.first.flatMap({ ASN1DER.decodeIntegerInt($0, in: respData) }),
           statusInt != 0 && statusInt != 1 {
            throw PDFDigitalSignatureError.tsaFailed("Timestamp server rejected request (PKIStatus \(statusInt)).")
        }
        return respNode.children[1].rawData(in: respData)
    }

    // MARK: - Keychain & PFX Signing Helpers

    private static func signWithKeychainIdentity(
        _ identity: PDFSigningIdentity,
        message: Data
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        let secIdentity: SecIdentity?
        if let pRef = identity.keychainPersistentRef {
            let query: [CFString: Any] = [
                kSecValuePersistentRef: pRef,
                kSecReturnRef: true,
            ]
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            secIdentity = (status == errSecSuccess) ? (item as! SecIdentity) : nil
        } else {
            secIdentity = findKeychainIdentity(byFingerprint: identity.certificate.sha256Fingerprint)
        }

        guard let secIdentity else {
            throw PDFDigitalSignatureError.missingPrivateKey("Could not locate private key in Keychain for \(identity.displayName).")
        }
        var privateKey: SecKey?
        let keyStatus = SecIdentityCopyPrivateKey(secIdentity, &privateKey)
        guard keyStatus == errSecSuccess, let privateKey else {
            throw PDFDigitalSignatureError.missingPrivateKey("Private key access denied or unavailable (OSStatus \(keyStatus)).")
        }
        return try signWithSecKey(privateKey, message: message, cert: identity.certificate)
    }

    private static func signWithPFX(
        pfxData: Data,
        password: String,
        targetFingerprint: String,
        message: Data
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        try withIsolatedPFXImport(pfxData: pfxData, password: password) { items in
            for item in items {
                guard let idRef = item[kSecImportItemIdentity as String] else { continue }
                let secIdentity = idRef as! SecIdentity
                var certRef: SecCertificate?
                guard SecIdentityCopyCertificate(secIdentity, &certRef) == errSecSuccess, let secCert = certRef else { continue }
                let der = SecCertificateCopyData(secCert) as Data
                guard let parsed = X509CertificateParser.parse(der) else { continue }
                if !targetFingerprint.isEmpty && parsed.sha256Fingerprint != targetFingerprint { continue }

                var privateKey: SecKey?
                guard SecIdentityCopyPrivateKey(secIdentity, &privateKey) == errSecSuccess, let privateKey else {
                    throw PDFDigitalSignatureError.missingPrivateKey("Could not extract private key from PFX/P12.")
                }
                return try signWithSecKey(privateKey, message: message, cert: parsed)
            }
            throw PDFDigitalSignatureError.missingPrivateKey("Selected certificate was not found in the PFX/P12 archive.")
        }
    }

    static func signWithSecKey(
        _ privateKey: SecKey,
        message: Data,
        cert: PDFSignatureCertificateInfo
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        let isEC = cert.publicKeyAlgorithm.uppercased().contains("EC")
        let alg: SecKeyAlgorithm = isEC ? .ecdsaSignatureMessageX962SHA256 : .rsaSignatureMessagePKCS1v15SHA256
        guard SecKeyIsAlgorithmSupported(privateKey, .sign, alg) else {
            throw PDFDigitalSignatureError.signingFailed("Private key does not support SHA-256 signing (\(cert.publicKeyAlgorithm)).")
        }
        var err: Unmanaged<CFError>?
        guard let sigCF = SecKeyCreateSignature(privateKey, alg, message as CFData, &err) else {
            let reason = err?.takeRetainedValue().localizedDescription ?? "Key operation cancelled or failed."
            throw PDFDigitalSignatureError.signingFailed(reason)
        }
        let sigOID = isEC ? PKCSOID.ecdsaWithSHA256 : PKCSOID.sha256WithRSAEncryption
        return (sigCF as Data, sigOID, !isEC)
    }

    private static func findKeychainIdentity(byFingerprint fp: String) -> SecIdentity? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassIdentity,
            kSecMatchLimit: kSecMatchLimitAll,
            kSecReturnRef: true,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let refs = result as? [SecIdentity] else {
            return nil
        }
        for id in refs {
            var certRef: SecCertificate?
            if SecIdentityCopyCertificate(id, &certRef) == errSecSuccess, let c = certRef {
                let der = SecCertificateCopyData(c) as Data
                if X509CertificateParser.parse(der)?.sha256Fingerprint == fp {
                    return id
                }
            }
        }
        return nil
    }

    private static func fetchAllKeychainCertificatesDER() -> [PDFSignatureCertificateInfo] {
        let query: [CFString: Any] = [
            kSecClass: kSecClassCertificate,
            kSecMatchLimit: kSecMatchLimitAll,
            kSecReturnRef: true,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let certs = result as? [SecCertificate] else {
            return []
        }
        return certs.compactMap { X509CertificateParser.parse(SecCertificateCopyData($0) as Data) }
    }

    static func buildCertificateChain(leaf: PDFSignatureCertificateInfo, pool: [PDFSignatureCertificateInfo]) -> [Data] {
        var chain: [Data] = [leaf.derData]
        var current = leaf
        var visited = Set<String>([leaf.sha256Fingerprint])

        for _ in 0..<5 {
            // Stop at self-signed root
            if current.subjectCN == current.issuerCN && current.subjectOrg == current.issuerOrg && !current.issuerCN.isEmpty {
                break
            }
            guard let issuer = pool.first(where: {
                !visited.contains($0.sha256Fingerprint)
                    && $0.subjectCN == current.issuerCN
                    && ($0.subjectOrg.isEmpty || current.issuerOrg.isEmpty || $0.subjectOrg == current.issuerOrg)
            }) else {
                break
            }
            visited.insert(issuer.sha256Fingerprint)
            chain.append(issuer.derData)
            current = issuer
        }
        return chain
    }

    // MARK: - macOS PKCS#11 Support (Native dlopen + Automatic Rosetta x86_64 Bridge)

    #if os(macOS)
    private static func signWithPKCS11(
        identity: PDFSigningIdentity,
        pin: String,
        message: Data
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        guard let libPath = identity.pkcs11LibraryPath, !libPath.isEmpty,
              let slotID = identity.pkcs11SlotID,
              let objIDHex = identity.pkcs11ObjectIDHex else {
            throw PDFDigitalSignatureError.pkcs11Error("Missing PKCS#11 token slot or key identifier.")
        }
        if identity.pkcs11NeedsRosettaBridge {
            return try PKCS11RosettaBridge.sign(
                libraryPath: libPath,
                slotID: slotID,
                objectIDHex: objIDHex,
                pin: pin,
                cert: identity.certificate,
                message: message
            )
        }
        return try PKCS11NativeSession.sign(
            libraryPath: libPath,
            slotID: slotID,
            objectIDHex: objIDHex,
            pin: pin,
            cert: identity.certificate,
            message: message
        )
    }

    /// Inspects Mach-O binary headers to determine whether a PKCS#11 `.dylib`/`.so` contains `arm64` and/or `x86_64` slices.
    private static func inspectMachOArchitectures(atPath path: String) -> (hasArm64: Bool, hasX86_64: Bool) {
        guard let fh = FileHandle(forReadingAtPath: path) else { return (false, false) }
        defer { try? fh.close() }
        guard let header = try? fh.read(upToCount: 512), header.count >= 8 else { return (false, false) }

        func readUInt32BE(_ offset: Int) -> UInt32 {
            (UInt32(header[offset]) << 24)
                | (UInt32(header[offset + 1]) << 16)
                | (UInt32(header[offset + 2]) << 8)
                | UInt32(header[offset + 3])
        }
        func readUInt32LE(_ offset: Int) -> UInt32 {
            UInt32(header[offset])
                | (UInt32(header[offset + 1]) << 8)
                | (UInt32(header[offset + 2]) << 16)
                | (UInt32(header[offset + 3]) << 24)
        }

        let magicBE = readUInt32BE(0)
        let magicLE = readUInt32LE(0)
        let cpuArm64: UInt32 = 0x0100000C
        let cpuX86_64: UInt32 = 0x01000007

        // Universal Fat binary (FAT_MAGIC / FAT_MAGIC_64)
        if magicBE == 0xCAFEBABE || magicBE == 0xCAFEBABF {
            let nfat = Int(readUInt32BE(4))
            let stride = magicBE == 0xCAFEBABF ? 32 : 20
            var hasArm = false
            var hasX86 = false
            for i in 0..<min(nfat, 12) {
                let off = 8 + i * stride
                guard off + 4 <= header.count else { break }
                let cpu = readUInt32BE(off)
                if cpu == cpuArm64 { hasArm = true }
                if cpu == cpuX86_64 { hasX86 = true }
            }
            return (hasArm, hasX86)
        }
        // Thin 64-bit Mach-O (MH_MAGIC_64 = 0xFEEDFACF)
        if magicLE == 0xFEEDFACF {
            let cpu = readUInt32LE(4)
            return (cpu == cpuArm64, cpu == cpuX86_64)
        }
        return (false, false)
    }
    #endif
}

// MARK: - Native macOS PKCS#11 v2.40 C-ABI Implementation (ProxKey, ePass 2003, SafeNet, OpenSC)

#if os(macOS)
private nonisolated enum PKCS11NativeSession {
    typealias CK_ULONG = UInt
    typealias CK_RV = UInt
    typealias CK_SLOT_ID = UInt
    typealias CK_SESSION_HANDLE = UInt
    typealias CK_OBJECT_HANDLE = UInt
    typealias CK_ATTRIBUTE_TYPE = UInt
    typealias CK_MECHANISM_TYPE = UInt
    typealias CK_USER_TYPE = UInt

    struct CK_ATTRIBUTE {
        var type: CK_ATTRIBUTE_TYPE
        var pValue: UnsafeMutableRawPointer?
        var ulValueLen: CK_ULONG
    }

    struct CK_MECHANISM {
        var mechanism: CK_MECHANISM_TYPE
        var pParameter: UnsafeMutableRawPointer?
        var ulParameterLen: CK_ULONG
    }

    // Standard PKCS#11 v2.40 Constants
    static let CKR_OK: CK_RV = 0x00000000
    static let CKR_MECHANISM_INVALID: CK_RV = 0x00000070
    static let CKR_PIN_INCORRECT: CK_RV = 0x000000A0
    static let CKR_PIN_LOCKED: CK_RV = 0x000000A4
    static let CKR_USER_ALREADY_LOGGED_IN: CK_RV = 0x00000100
    static let CKR_CRYPTOKI_ALREADY_INITIALIZED: CK_RV = 0x00000191

    static let CKF_SERIAL_SESSION: CK_ULONG = 0x00000004
    static let CKU_USER: CK_USER_TYPE = 1
    static let CKA_CLASS: CK_ATTRIBUTE_TYPE = 0x00000000
    static let CKA_VALUE: CK_ATTRIBUTE_TYPE = 0x00000011
    static let CKA_ID: CK_ATTRIBUTE_TYPE = 0x00000102
    static let CKO_CERTIFICATE: CK_ULONG = 0x00000001
    static let CKO_PRIVATE_KEY: CK_ULONG = 0x00000003
    static let CKM_RSA_PKCS: CK_MECHANISM_TYPE = 0x00000001
    static let CKM_SHA256_RSA_PKCS: CK_MECHANISM_TYPE = 0x00000040
    static let CKM_ECDSA: CK_MECHANISM_TYPE = 0x00001041
    static let CKM_ECDSA_SHA256: CK_MECHANISM_TYPE = 0x00001044

    // Function pointer typedefs
    typealias FnInitialize = @convention(c) (UnsafeMutableRawPointer?) -> CK_RV
    typealias FnFinalize = @convention(c) (UnsafeMutableRawPointer?) -> CK_RV
    typealias FnGetSlotList = @convention(c) (UInt8, UnsafeMutablePointer<CK_SLOT_ID>?, UnsafeMutablePointer<CK_ULONG>?) -> CK_RV
    typealias FnGetTokenInfo = @convention(c) (CK_SLOT_ID, UnsafeMutableRawPointer?) -> CK_RV
    typealias FnOpenSession = @convention(c) (CK_SLOT_ID, CK_ULONG, UnsafeMutableRawPointer?, UnsafeMutableRawPointer?, UnsafeMutablePointer<CK_SESSION_HANDLE>?) -> CK_RV
    typealias FnCloseSession = @convention(c) (CK_SESSION_HANDLE) -> CK_RV
    typealias FnLogin = @convention(c) (CK_SESSION_HANDLE, CK_USER_TYPE, UnsafePointer<UInt8>?, CK_ULONG) -> CK_RV
    typealias FnLogout = @convention(c) (CK_SESSION_HANDLE) -> CK_RV
    typealias FnFindObjectsInit = @convention(c) (CK_SESSION_HANDLE, UnsafeMutableRawPointer?, CK_ULONG) -> CK_RV
    typealias FnFindObjects = @convention(c) (CK_SESSION_HANDLE, UnsafeMutablePointer<CK_OBJECT_HANDLE>?, CK_ULONG, UnsafeMutablePointer<CK_ULONG>?) -> CK_RV
    typealias FnFindObjectsFinal = @convention(c) (CK_SESSION_HANDLE) -> CK_RV
    typealias FnGetAttributeValue = @convention(c) (CK_SESSION_HANDLE, CK_OBJECT_HANDLE, UnsafeMutableRawPointer?, CK_ULONG) -> CK_RV
    typealias FnSignInit = @convention(c) (CK_SESSION_HANDLE, UnsafeMutableRawPointer?, CK_OBJECT_HANDLE) -> CK_RV
    typealias FnSign = @convention(c) (CK_SESSION_HANDLE, UnsafePointer<UInt8>?, CK_ULONG, UnsafeMutablePointer<UInt8>?, UnsafeMutablePointer<CK_ULONG>?) -> CK_RV
    typealias FnGetFunctionList = @convention(c) (UnsafeMutablePointer<UnsafeMutableRawPointer?>?) -> CK_RV

    struct LoadedLibrary {
        let handle: UnsafeMutableRawPointer
        let initialize: FnInitialize
        let finalize: FnFinalize
        let getSlotList: FnGetSlotList
        let getTokenInfo: FnGetTokenInfo
        let openSession: FnOpenSession
        let closeSession: FnCloseSession
        let login: FnLogin
        let logout: FnLogout
        let getAttributeValue: FnGetAttributeValue
        let findObjectsInit: FnFindObjectsInit
        let findObjects: FnFindObjects
        let findObjectsFinal: FnFindObjectsFinal
        let signInit: FnSignInit
        let sign: FnSign

        func close() {
            _ = finalize(nil)
            dlclose(handle)
        }
    }

    private static func loadLibrary(at path: String) throws -> LoadedLibrary {
        guard let handle = dlopen(path, RTLD_NOW | RTLD_LOCAL) else {
            let msg = dlerror().map { String(cString: $0) } ?? "dlopen failed"
            throw PDFDigitalSignatureError.pkcs11Error("Failed to load PKCS#11 driver at \(path): \(msg)")
        }

        // First obtain CK_FUNCTION_LIST pointer table (8-byte aligned after 2-byte CK_VERSION on 64-bit macOS)
        var fnTablePtr: UnsafeMutablePointer<UnsafeMutableRawPointer?>?
        if let sym = dlsym(handle, "C_GetFunctionList") {
            let getFnList = unsafeBitCast(sym, to: FnGetFunctionList.self)
            var rawList: UnsafeMutableRawPointer?
            if getFnList(&rawList) == CKR_OK, let rawList {
                // CK_VERSION is 2 bytes, followed by 6 bytes struct padding -> function pointers start at offset 8
                fnTablePtr = rawList.advanced(by: MemoryLayout<UnsafeMutableRawPointer>.alignment)
                    .assumingMemoryBound(to: UnsafeMutableRawPointer?.self)
            }
        }

        func resolve<T>(_ name: String, tableIndex: Int, as type: T.Type) throws -> T {
            if let tbl = fnTablePtr, let ptr = tbl[tableIndex] {
                return unsafeBitCast(ptr, to: T.self)
            }
            if let sym = dlsym(handle, name) {
                return unsafeBitCast(sym, to: T.self)
            }
            dlclose(handle)
            throw PDFDigitalSignatureError.pkcs11Error("PKCS#11 library missing required symbol \(name).")
        }

        // Exact PKCS#11 v2.40 CK_FUNCTION_LIST table indices
        let lib = LoadedLibrary(
            handle: handle,
            initialize: try resolve("C_Initialize", tableIndex: 0, as: FnInitialize.self),
            finalize: try resolve("C_Finalize", tableIndex: 1, as: FnFinalize.self),
            getSlotList: try resolve("C_GetSlotList", tableIndex: 4, as: FnGetSlotList.self),
            getTokenInfo: try resolve("C_GetTokenInfo", tableIndex: 6, as: FnGetTokenInfo.self),
            openSession: try resolve("C_OpenSession", tableIndex: 12, as: FnOpenSession.self),
            closeSession: try resolve("C_CloseSession", tableIndex: 13, as: FnCloseSession.self),
            login: try resolve("C_Login", tableIndex: 18, as: FnLogin.self),
            logout: try resolve("C_Logout", tableIndex: 19, as: FnLogout.self),
            getAttributeValue: try resolve("C_GetAttributeValue", tableIndex: 24, as: FnGetAttributeValue.self),
            findObjectsInit: try resolve("C_FindObjectsInit", tableIndex: 26, as: FnFindObjectsInit.self),
            findObjects: try resolve("C_FindObjects", tableIndex: 27, as: FnFindObjects.self),
            findObjectsFinal: try resolve("C_FindObjectsFinal", tableIndex: 28, as: FnFindObjectsFinal.self),
            signInit: try resolve("C_SignInit", tableIndex: 42, as: FnSignInit.self),
            sign: try resolve("C_Sign", tableIndex: 43, as: FnSign.self)
        )

        let rv = lib.initialize(nil)
        if rv != CKR_OK && rv != CKR_CRYPTOKI_ALREADY_INITIALIZED {
            dlclose(handle)
            throw PDFDigitalSignatureError.pkcs11Error("C_Initialize failed (0x\(String(rv, radix: 16))).")
        }
        return lib
    }

    static func listIdentities(driver: PDFPKCS11DriverInfo, pin: String?) throws -> [PDFSigningIdentity] {
        let lib = try loadLibrary(at: driver.path)
        defer { lib.close() }

        var slotCount: CK_ULONG = 0
        guard lib.getSlotList(1, nil, &slotCount) == CKR_OK, slotCount > 0 else {
            return []
        }
        var slots = [CK_SLOT_ID](repeating: 0, count: Int(slotCount))
        guard lib.getSlotList(1, &slots, &slotCount) == CKR_OK else {
            return []
        }

        var identities: [PDFSigningIdentity] = []

        for slot in slots.prefix(Int(slotCount)) {
            let tokenLabel = readTokenLabel(lib: lib, slot: slot) ?? driver.name
            var session: CK_SESSION_HANDLE = 0
            guard lib.openSession(slot, CKF_SERIAL_SESSION, nil, nil, &session) == CKR_OK else { continue }
            defer { _ = lib.closeSession(session) }

            var loggedIn = false
            if let pin, !pin.isEmpty {
                let pinBytes = Array(pin.utf8)
                let loginRV = pinBytes.withUnsafeBufferPointer { buf in
                    lib.login(session, CKU_USER, buf.baseAddress, CK_ULONG(buf.count))
                }
                if loginRV == CKR_PIN_INCORRECT {
                    throw PDFDigitalSignatureError.incorrectPinOrPassword("Incorrect DSC USB token PIN.")
                } else if loginRV == CKR_PIN_LOCKED {
                    throw PDFDigitalSignatureError.incorrectPinOrPassword("DSC USB token PIN is locked. Unlock it using your token manager utility.")
                } else if loginRV == CKR_OK {
                    loggedIn = true
                }
            }
            defer {
                if loggedIn { _ = lib.logout(session) }
            }

            // Enumerate all X.509 certificate objects on this token
            var certClass = CKO_CERTIFICATE
            let certHandles = withUnsafeMutableBytes(of: &certClass) { classBuf -> [CK_OBJECT_HANDLE] in
                var tmpl = [CK_ATTRIBUTE(type: CKA_CLASS, pValue: classBuf.baseAddress, ulValueLen: CK_ULONG(MemoryLayout<CK_ULONG>.size))]
                return findObjects(lib: lib, session: session, template: &tmpl)
            }

            var parsedCerts: [(cert: PDFSignatureCertificateInfo, ckaIDHex: String)] = []
            for h in certHandles {
                guard let val = readAttribute(lib: lib, session: session, object: h, type: CKA_VALUE),
                      let parsed = X509CertificateParser.parse(val) else {
                    continue
                }
                let idBytes = readAttribute(lib: lib, session: session, object: h, type: CKA_ID) ?? Data()
                let idHex = idBytes.map { String(format: "%02x", $0) }.joined()
                parsedCerts.append((parsed, idHex))
            }

            let allTokenCerts = parsedCerts.map(\.cert)
            for item in parsedCerts where !item.cert.isCA {
                let chain = PDFDSCKeyProviders.buildCertificateChain(leaf: item.cert, pool: allTokenCerts)
                identities.append(PDFSigningIdentity(
                    id: "pkcs11-\(slot)-\(item.cert.sha256Fingerprint)",
                    source: .pkcs11Token,
                    tokenLabel: tokenLabel,
                    pkcs11LibraryPath: driver.path,
                    pkcs11SlotID: slot,
                    pkcs11ObjectIDHex: item.ckaIDHex,
                    pkcs11NeedsRosettaBridge: false,
                    keychainPersistentRef: nil,
                    certificate: item.cert,
                    certificateChainDER: chain
                ))
            }
        }
        return identities
    }

    static func sign(
        libraryPath: String,
        slotID: UInt,
        objectIDHex: String,
        pin: String,
        cert: PDFSignatureCertificateInfo,
        message: Data
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        let lib = try loadLibrary(at: libraryPath)
        defer { lib.close() }

        var session: CK_SESSION_HANDLE = 0
        let openRV = lib.openSession(slotID, CKF_SERIAL_SESSION, nil, nil, &session)
        guard openRV == CKR_OK else {
            throw PDFDigitalSignatureError.pkcs11Error("Could not open session with DSC USB token (0x\(String(openRV, radix: 16))). Ensure the USB token is plugged in.")
        }
        defer { _ = lib.closeSession(session) }

        let pinBytes = Array(pin.utf8)
        let loginRV = pinBytes.withUnsafeBufferPointer { buf in
            lib.login(session, CKU_USER, buf.baseAddress, CK_ULONG(buf.count))
        }
        if loginRV == CKR_PIN_INCORRECT {
            throw PDFDigitalSignatureError.incorrectPinOrPassword("Incorrect DSC USB token PIN.")
        } else if loginRV == CKR_PIN_LOCKED {
            throw PDFDigitalSignatureError.incorrectPinOrPassword("DSC USB token PIN is locked.")
        } else if loginRV != CKR_OK && loginRV != CKR_USER_ALREADY_LOGGED_IN {
            throw PDFDigitalSignatureError.pkcs11Error("DSC token login failed (0x\(String(loginRV, radix: 16))).")
        }
        defer { _ = lib.logout(session) }

        // Find private key matching certificate CKA_ID (or first signing private key on slot)
        let targetIDData = hexToBytes(objectIDHex)
        var privClass = CKO_PRIVATE_KEY
        let keyHandles: [CK_OBJECT_HANDLE] = withUnsafeMutableBytes(of: &privClass) { classBuf in
            if !targetIDData.isEmpty {
                var idCopy = [UInt8](targetIDData)
                let matched = idCopy.withUnsafeMutableBytes { idBuf -> [CK_OBJECT_HANDLE] in
                    var tmpl = [
                        CK_ATTRIBUTE(type: CKA_CLASS, pValue: classBuf.baseAddress, ulValueLen: CK_ULONG(MemoryLayout<CK_ULONG>.size)),
                        CK_ATTRIBUTE(type: CKA_ID, pValue: idBuf.baseAddress, ulValueLen: CK_ULONG(idBuf.count)),
                    ]
                    return findObjects(lib: lib, session: session, template: &tmpl)
                }
                if !matched.isEmpty { return matched }
            }
            var tmpl = [CK_ATTRIBUTE(type: CKA_CLASS, pValue: classBuf.baseAddress, ulValueLen: CK_ULONG(MemoryLayout<CK_ULONG>.size))]
            return findObjects(lib: lib, session: session, template: &tmpl)
        }

        guard let keyHandle = keyHandles.first else {
            throw PDFDigitalSignatureError.missingPrivateKey("Matching private key was not found on the DSC USB token.")
        }

        let isEC = cert.publicKeyAlgorithm.uppercased().contains("EC")

        if isEC {
            // Try CKM_ECDSA_SHA256 first, fallback to CKM_ECDSA on SHA256(message)
            let rawSig: Data
            if let s = trySignMechanism(lib: lib, session: session, key: keyHandle, mechanism: CKM_ECDSA_SHA256, input: message) {
                rawSig = s
            } else {
                let hash = Data(SHA256.hash(data: message))
                guard let s = trySignMechanism(lib: lib, session: session, key: keyHandle, mechanism: CKM_ECDSA, input: hash) else {
                    throw PDFDigitalSignatureError.pkcs11Error("ECDSA signing failed on DSC token.")
                }
                rawSig = s
            }
            let derSig = wrapRawECDSASignatureAsDER(rawSig)
            return (derSig, PKCSOID.ecdsaWithSHA256, false)
        } else {
            // RSA: Try CKM_SHA256_RSA_PKCS first; fallback to CKM_RSA_PKCS + DigestInfo for older ProxKey/ePass2003 tokens
            if let sig = trySignMechanism(lib: lib, session: session, key: keyHandle, mechanism: CKM_SHA256_RSA_PKCS, input: message) {
                return (sig, PKCSOID.sha256WithRSAEncryption, true)
            }
            let digestInfo = ASN1DER.encodeSHA256DigestInfo(hash: Data(SHA256.hash(data: message)))
            if let sig = trySignMechanism(lib: lib, session: session, key: keyHandle, mechanism: CKM_RSA_PKCS, input: digestInfo) {
                return (sig, PKCSOID.sha256WithRSAEncryption, true)
            }
            throw PDFDigitalSignatureError.pkcs11Error("Token rejected both CKM_SHA256_RSA_PKCS and CKM_RSA_PKCS signing mechanisms.")
        }
    }

    private static func trySignMechanism(
        lib: LoadedLibrary,
        session: CK_SESSION_HANDLE,
        key: CK_OBJECT_HANDLE,
        mechanism: CK_MECHANISM_TYPE,
        input: Data
    ) -> Data? {
        var mech = CK_MECHANISM(mechanism: mechanism, pParameter: nil, ulParameterLen: 0)
        let initRV = lib.signInit(session, &mech, key)
        guard initRV == CKR_OK else { return nil }

        let inBytes = [UInt8](input)
        var sigLen: CK_ULONG = 0
        let sizeRV = inBytes.withUnsafeBufferPointer { buf in
            lib.sign(session, buf.baseAddress, CK_ULONG(buf.count), nil, &sigLen)
        }
        guard sizeRV == CKR_OK, sigLen > 0, sigLen <= 4096 else { return nil }

        var outBuf = [UInt8](repeating: 0, count: Int(sigLen))
        let signRV = inBytes.withUnsafeBufferPointer { inPtr in
            outBuf.withUnsafeMutableBufferPointer { outPtr in
                lib.sign(session, inPtr.baseAddress, CK_ULONG(inPtr.count), outPtr.baseAddress, &sigLen)
            }
        }
        guard signRV == CKR_OK else { return nil }
        return Data(outBuf.prefix(Int(sigLen)))
    }

    private static func findObjects(
        lib: LoadedLibrary,
        session: CK_SESSION_HANDLE,
        template: inout [CK_ATTRIBUTE]
    ) -> [CK_OBJECT_HANDLE] {
        let rv = template.withUnsafeMutableBufferPointer { buf in
            lib.findObjectsInit(session, buf.baseAddress, CK_ULONG(buf.count))
        }
        guard rv == CKR_OK else { return [] }
        defer { _ = lib.findObjectsFinal(session) }

        var handles: [CK_OBJECT_HANDLE] = []
        var chunk = [CK_OBJECT_HANDLE](repeating: 0, count: 32)
        while true {
            var foundCount: CK_ULONG = 0
            let stepRV = chunk.withUnsafeMutableBufferPointer { buf in
                lib.findObjects(session, buf.baseAddress, CK_ULONG(buf.count), &foundCount)
            }
            guard stepRV == CKR_OK, foundCount > 0 else { break }
            handles.append(contentsOf: chunk.prefix(Int(foundCount)))
            if handles.count >= 128 { break }
        }
        return handles
    }

    private static func readAttribute(
        lib: LoadedLibrary,
        session: CK_SESSION_HANDLE,
        object: CK_OBJECT_HANDLE,
        type: CK_ATTRIBUTE_TYPE
    ) -> Data? {
        var attr = CK_ATTRIBUTE(type: type, pValue: nil, ulValueLen: 0)
        guard lib.getAttributeValue(session, object, &attr, 1) == CKR_OK,
              attr.ulValueLen > 0, attr.ulValueLen < 65_536 else {
            return nil
        }
        var buf = [UInt8](repeating: 0, count: Int(attr.ulValueLen))
        let rv = buf.withUnsafeMutableBytes { raw -> CK_RV in
            var fetchAttr = CK_ATTRIBUTE(type: type, pValue: raw.baseAddress, ulValueLen: CK_ULONG(raw.count))
            return lib.getAttributeValue(session, object, &fetchAttr, 1)
        }
        guard rv == CKR_OK else { return nil }
        return Data(buf)
    }

    private static func readTokenLabel(lib: LoadedLibrary, slot: CK_SLOT_ID) -> String? {
        var buf = [UInt8](repeating: 0, count: 512)
        let rv = buf.withUnsafeMutableBytes { raw in
            lib.getTokenInfo(slot, raw.baseAddress)
        }
        guard rv == CKR_OK else { return nil }
        let label = String(bytes: buf[0..<32], encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines.union(.controlCharacters))
        return label?.isEmpty == false ? label : nil
    }

    static func wrapRawECDSASignatureAsDER(_ raw: Data) -> Data {
        // If already DER SEQUENCE, keep as-is
        if raw.first == ASN1DER.tagSequence, ASN1DER.parse(raw) != nil {
            return raw
        }
        guard raw.count >= 48 && raw.count.isMultiple(of: 2) else { return raw }
        let half = raw.count / 2
        let r = ASN1DER.encodeUnsignedIntegerBytes(raw.prefix(half))
        let s = ASN1DER.encodeUnsignedIntegerBytes(raw.suffix(half))
        return ASN1DER.encodeSequence([r, s])
    }

    private static func hexToBytes(_ hex: String) -> Data {
        let clean = hex.filter(\.isHexDigit)
        guard clean.count >= 2, clean.count.isMultiple(of: 2) else { return Data() }
        var out = Data()
        var idx = clean.startIndex
        while idx < clean.endIndex {
            let next = clean.index(idx, offsetBy: 2)
            if let b = UInt8(clean[idx..<next], radix: 16) { out.append(b) }
            idx = next
        }
        return out
    }
}

// MARK: - macOS Rosetta 2 Bridge for Legacy x86_64-Only Vendor PKCS#11 Drivers (ePass 2003 / ProxKey)

private nonisolated enum PKCS11RosettaBridge {
    /// Embedded zero-dependency Python 3 `ctypes` PKCS#11 bridge invoked under `/usr/bin/arch -x86_64`
    /// ONLY when an Apple Silicon Mac has an older `x86_64`-only vendor `.dylib` (e.g. legacy ProxKey / ePass2003).
    private static let pythonScript = #"""
import base64, ctypes, hashlib, json, sys

class CK_ATTRIBUTE(ctypes.Structure):
    _fields_ = [("type", ctypes.c_ulong), ("pValue", ctypes.c_void_p), ("ulValueLen", ctypes.c_ulong)]

class CK_MECHANISM(ctypes.Structure):
    _fields_ = [("mechanism", ctypes.c_ulong), ("pParameter", ctypes.c_void_p), ("ulParameterLen", ctypes.c_ulong)]

def run():
    req = json.loads(sys.stdin.read())
    lib = ctypes.CDLL(req["libraryPath"])
    lib.C_Initialize.argtypes = [ctypes.c_void_p]; lib.C_Initialize.restype = ctypes.c_ulong
    lib.C_Finalize.argtypes = [ctypes.c_void_p]; lib.C_Finalize.restype = ctypes.c_ulong
    lib.C_GetSlotList.argtypes = [ctypes.c_ubyte, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong)]; lib.C_GetSlotList.restype = ctypes.c_ulong
    lib.C_GetTokenInfo.argtypes = [ctypes.c_ulong, ctypes.c_void_p]; lib.C_GetTokenInfo.restype = ctypes.c_ulong
    lib.C_OpenSession.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]; lib.C_OpenSession.restype = ctypes.c_ulong
    lib.C_CloseSession.argtypes = [ctypes.c_ulong]; lib.C_CloseSession.restype = ctypes.c_ulong
    lib.C_Login.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.c_char_p, ctypes.c_ulong]; lib.C_Login.restype = ctypes.c_ulong
    lib.C_Logout.argtypes = [ctypes.c_ulong]; lib.C_Logout.restype = ctypes.c_ulong
    lib.C_FindObjectsInit.argtypes = [ctypes.c_ulong, ctypes.POINTER(CK_ATTRIBUTE), ctypes.c_ulong]; lib.C_FindObjectsInit.restype = ctypes.c_ulong
    lib.C_FindObjects.argtypes = [ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong)]; lib.C_FindObjects.restype = ctypes.c_ulong
    lib.C_FindObjectsFinal.argtypes = [ctypes.c_ulong]; lib.C_FindObjectsFinal.restype = ctypes.c_ulong
    lib.C_GetAttributeValue.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.POINTER(CK_ATTRIBUTE), ctypes.c_ulong]; lib.C_GetAttributeValue.restype = ctypes.c_ulong
    lib.C_SignInit.argtypes = [ctypes.c_ulong, ctypes.POINTER(CK_MECHANISM), ctypes.c_ulong]; lib.C_SignInit.restype = ctypes.c_ulong
    lib.C_Sign.argtypes = [ctypes.c_ulong, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p, ctypes.POINTER(ctypes.c_ulong)]; lib.C_Sign.restype = ctypes.c_ulong

    rv = lib.C_Initialize(None)
    if rv not in (0, 0x191):
        print(json.dumps({"error": f"C_Initialize failed: 0x{rv:x}"})); return
    try:
        action = req["action"]
        if action == "list":
            cnt = ctypes.c_ulong(0)
            if lib.C_GetSlotList(1, None, ctypes.byref(cnt)) != 0 or cnt.value == 0:
                print(json.dumps({"items": []})); return
            slots = (ctypes.c_ulong * cnt.value)()
            lib.C_GetSlotList(1, slots, ctypes.byref(cnt))
            out = []
            for i in range(cnt.value):
                slot = slots[i]
                tbuf = ctypes.create_string_buffer(512)
                label = "DSC Token"
                if lib.C_GetTokenInfo(slot, tbuf) == 0:
                    label = tbuf.raw[:32].decode("utf-8", "ignore").strip() or label
                sess = ctypes.c_ulong(0)
                if lib.C_OpenSession(slot, 4, None, None, ctypes.byref(sess)) != 0:
                    continue
                logged = False
                try:
                    pin = req.get("pin") or ""
                    if pin:
                        pb = pin.encode("utf-8")
                        lrv = lib.C_Login(sess, 1, pb, len(pb))
                        if lrv == 0xA0:
                            print(json.dumps({"error": "PIN_INCORRECT"})); return
                        if lrv == 0xA4:
                            print(json.dumps({"error": "PIN_LOCKED"})); return
                        if lrv == 0: logged = True
                    cval = ctypes.c_ulong(1)
                    tmpl = (CK_ATTRIBUTE * 1)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)))
                    if lib.C_FindObjectsInit(sess, tmpl, 1) == 0:
                        objs = (ctypes.c_ulong * 64)()
                        fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 64, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        for j in range(fcnt.value):
                            h = objs[j]
                            a1 = CK_ATTRIBUTE(0x11, None, 0)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a1), 1) != 0 or a1.ulValueLen == 0:
                                continue
                            vbuf = ctypes.create_string_buffer(a1.ulValueLen)
                            a1.pValue = ctypes.cast(vbuf, ctypes.c_void_p)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a1), 1) != 0:
                                continue
                            idhex = ""
                            a2 = CK_ATTRIBUTE(0x102, None, 0)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a2), 1) == 0 and a2.ulValueLen > 0:
                                ibuf = ctypes.create_string_buffer(a2.ulValueLen)
                                a2.pValue = ctypes.cast(ibuf, ctypes.c_void_p)
                                if lib.C_GetAttributeValue(sess, h, ctypes.byref(a2), 1) == 0:
                                    idhex = ibuf.raw.hex()
                            out.append({"slot": int(slot), "label": label, "idHex": idhex, "certB64": base64.b64encode(vbuf.raw).decode("ascii")})
                finally:
                    if logged: lib.C_Logout(sess)
                    lib.C_CloseSession(sess)
            print(json.dumps({"items": out}))
        elif action == "sign":
            slot = int(req["slot"])
            sess = ctypes.c_ulong(0)
            if lib.C_OpenSession(slot, 4, None, None, ctypes.byref(sess)) != 0:
                print(json.dumps({"error": "Failed to open session on DSC token"})); return
            try:
                pb = req["pin"].encode("utf-8")
                lrv = lib.C_Login(sess, 1, pb, len(pb))
                if lrv == 0xA0:
                    print(json.dumps({"error": "PIN_INCORRECT"})); return
                if lrv == 0xA4:
                    print(json.dumps({"error": "PIN_LOCKED"})); return
                if lrv not in (0, 0x100):
                    print(json.dumps({"error": f"C_Login failed: 0x{lrv:x}"})); return
                cval = ctypes.c_ulong(3)
                idbytes = bytes.fromhex(req.get("idHex", ""))
                keys = []
                if idbytes:
                    ib = ctypes.create_string_buffer(idbytes, len(idbytes))
                    t2 = (CK_ATTRIBUTE * 2)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)), CK_ATTRIBUTE(0x102, ctypes.cast(ib, ctypes.c_void_p), len(idbytes)))
                    if lib.C_FindObjectsInit(sess, t2, 2) == 0:
                        objs = (ctypes.c_ulong * 8)(); fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 8, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        keys = [objs[k] for k in range(fcnt.value)]
                if not keys:
                    t1 = (CK_ATTRIBUTE * 1)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)))
                    if lib.C_FindObjectsInit(sess, t1, 1) == 0:
                        objs = (ctypes.c_ulong * 8)(); fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 8, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        keys = [objs[k] for k in range(fcnt.value)]
                if not keys:
                    print(json.dumps({"error": "Private key not found on DSC token"})); return
                kh = keys[0]
                msg = base64.b64decode(req["messageB64"])
                is_ec = bool(req.get("isEC"))
                attempts = [(0x1044, msg), (0x1041, hashlib.sha256(msg).digest())] if is_ec else [
                    (0x40, msg),
                    (0x01, bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(msg).digest()),
                ]
                for mech_id, payload in attempts:
                    m = CK_MECHANISM(mech_id, None, 0)
                    if lib.C_SignInit(sess, ctypes.byref(m), kh) != 0:
                        continue
                    slen = ctypes.c_ulong(0)
                    if lib.C_Sign(sess, payload, len(payload), None, ctypes.byref(slen)) != 0 or slen.value == 0:
                        continue
                    sbuf = ctypes.create_string_buffer(slen.value)
                    if lib.C_Sign(sess, payload, len(payload), sbuf, ctypes.byref(slen)) == 0:
                        print(json.dumps({"signatureB64": base64.b64encode(sbuf.raw[:slen.value]).decode("ascii")}))
                        return
                print(json.dumps({"error": "Token rejected signing mechanism"}))
            finally:
                lib.C_Logout(sess)
                lib.C_CloseSession(sess)
    finally:
        lib.C_Finalize(None)

if __name__ == "__main__":
    try:
        run()
    except Exception as e:
        print(json.dumps({"error": str(e)}))
"""#

    private static func invoke(_ payload: [String: Any]) throws -> [String: Any] {
        let jsonData = try JSONSerialization.data(withJSONObject: payload)
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/arch")
        proc.arguments = ["-x86_64", "/usr/bin/python3", "-c", pythonScript]

        let inPipe = Pipe()
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardInput = inPipe
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        do {
            try proc.run()
        } catch {
            throw PDFDigitalSignatureError.pkcs11ArchitectureMismatch(
                "This DSC token driver is Intel (x86_64)-only. Install Rosetta 2 (`softwareupdate --install-rosetta`) or OpenSC ARM64 to use it on Apple Silicon."
            )
        }

        inPipe.fileHandleForWriting.write(jsonData)
        try? inPipe.fileHandleForWriting.close()
        proc.waitUntilExit()

        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        if let parsed = try? JSONSerialization.jsonObject(with: outData) as? [String: Any] {
            if let err = parsed["error"] as? String {
                if err == "PIN_INCORRECT" {
                    throw PDFDigitalSignatureError.incorrectPinOrPassword("Incorrect DSC USB token PIN.")
                }
                if err == "PIN_LOCKED" {
                    throw PDFDigitalSignatureError.incorrectPinOrPassword("DSC USB token PIN is locked.")
                }
                throw PDFDigitalSignatureError.pkcs11Error(err)
            }
            return parsed
        }
        let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        throw PDFDigitalSignatureError.pkcs11ArchitectureMismatch(
            "Could not run x86_64 DSC driver bridge (\(errText.trimmingCharacters(in: .whitespacesAndNewlines))). Ensure Rosetta 2 is installed or use an ARM64/Universal DSC driver."
        )
    }

    static func listIdentities(driver: PDFPKCS11DriverInfo, pin: String?) throws -> [PDFSigningIdentity] {
        var req: [String: Any] = ["action": "list", "libraryPath": driver.path]
        if let pin, !pin.isEmpty { req["pin"] = pin }
        let resp = try invoke(req)
        guard let rawItems = resp["items"] as? [[String: Any]] else { return [] }

        var parsedItems: [(slot: UInt, label: String, idHex: String, cert: PDFSignatureCertificateInfo)] = []
        for item in rawItems {
            guard let b64 = item["certB64"] as? String,
                  let der = Data(base64Encoded: b64),
                  let cert = X509CertificateParser.parse(der) else { continue }
            let slot = UInt((item["slot"] as? Int) ?? 0)
            let label = (item["label"] as? String) ?? driver.name
            let idHex = (item["idHex"] as? String) ?? ""
            parsedItems.append((slot, label, idHex, cert))
        }
        let pool = parsedItems.map(\.cert)
        return parsedItems.compactMap { item in
            guard !item.cert.isCA else { return nil }
            return PDFSigningIdentity(
                id: "pkcs11-rosetta-\(item.slot)-\(item.cert.sha256Fingerprint)",
                source: .pkcs11Token,
                tokenLabel: "\(item.label) (Rosetta)",
                pkcs11LibraryPath: driver.path,
                pkcs11SlotID: item.slot,
                pkcs11ObjectIDHex: item.idHex,
                pkcs11NeedsRosettaBridge: true,
                keychainPersistentRef: nil,
                certificate: item.cert,
                certificateChainDER: PDFDSCKeyProviders.buildCertificateChain(leaf: item.cert, pool: pool)
            )
        }
    }

    static func sign(
        libraryPath: String,
        slotID: UInt,
        objectIDHex: String,
        pin: String,
        cert: PDFSignatureCertificateInfo,
        message: Data
    ) throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool) {
        let isEC = cert.publicKeyAlgorithm.uppercased().contains("EC")
        let resp = try invoke([
            "action": "sign",
            "libraryPath": libraryPath,
            "slot": Int(slotID),
            "idHex": objectIDHex,
            "pin": pin,
            "isEC": isEC,
            "messageB64": message.base64EncodedString(),
        ])
        guard let sigB64 = resp["signatureB64"] as? String,
              let sigData = Data(base64Encoded: sigB64) else {
            throw PDFDigitalSignatureError.pkcs11Error("Rosetta PKCS#11 bridge returned empty signature.")
        }
        if isEC {
            return (PKCS11NativeSession.wrapRawECDSASignatureAsDER(sigData), PKCSOID.ecdsaWithSHA256, false)
        }
        return (sigData, PKCSOID.sha256WithRSAEncryption, true)
    }
}
#endif
