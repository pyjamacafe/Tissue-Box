import CryptoKit
import Foundation
import Security

// MARK: - Digital Signature Data Models

/// Overall verification status for a single PDF digital signature (aligned with Adobe Acrobat states).
nonisolated enum PDFDigitalSignatureStatus: String, Equatable, Sendable {
    case validTrusted
    case validUntrusted
    case validExpired
    case validModifiedAfterSigning
    case invalid

    var label: String {
        switch self {
        case .validTrusted: return "Valid & Trusted"
        case .validUntrusted: return "Valid (Signer Unknown)"
        case .validExpired: return "Valid (Certificate Expired)"
        case .validModifiedAfterSigning: return "Valid (Updated After Signing)"
        case .invalid: return "Invalid Signature"
        }
    }

    var shortBadge: String {
        switch self {
        case .validTrusted: return "Verified"
        case .validUntrusted: return "Unverified Identity"
        case .validExpired: return "Expired Cert"
        case .validModifiedAfterSigning: return "Modified After"
        case .invalid: return "Invalid"
        }
    }

    var isCryptographicallyIntact: Bool {
        self != .invalid
    }
}

/// X.509 KeyUsage flags relevant to DSC / Class 3 / Combo certificates.
nonisolated struct PDFCertificateKeyUsage: OptionSet, Equatable, Sendable {
    let rawValue: UInt16

    static let digitalSignature  = PDFCertificateKeyUsage(rawValue: 1 << 0)
    static let nonRepudiation    = PDFCertificateKeyUsage(rawValue: 1 << 1) // contentCommitment
    static let keyEncipherment   = PDFCertificateKeyUsage(rawValue: 1 << 2)
    static let dataEncipherment  = PDFCertificateKeyUsage(rawValue: 1 << 3)
    static let keyAgreement      = PDFCertificateKeyUsage(rawValue: 1 << 4)
    static let keyCertSign       = PDFCertificateKeyUsage(rawValue: 1 << 5)
    static let cRLSign           = PDFCertificateKeyUsage(rawValue: 1 << 6)
    static let encipherOnly      = PDFCertificateKeyUsage(rawValue: 1 << 7)
    static let decipherOnly      = PDFCertificateKeyUsage(rawValue: 1 << 8)

    /// True if this certificate is permitted for PDF document signing (Class 3 Signing / Combo Signing cert / DGFT / Foreign).
    var isSigningCapable: Bool {
        contains(.digitalSignature) || contains(.nonRepudiation)
    }

    /// True when the certificate is strictly an Encryption-Only DSC (cannot legally or cryptographically sign PDFs).
    var isEncryptionOnly: Bool {
        !isSigningCapable && (contains(.keyEncipherment) || contains(.dataEncipherment) || contains(.keyAgreement))
    }

    var displayNames: [String] {
        var names: [String] = []
        if contains(.digitalSignature) { names.append("Digital Signature") }
        if contains(.nonRepudiation) { names.append("Non-Repudiation") }
        if contains(.keyEncipherment) { names.append("Key Encipherment") }
        if contains(.dataEncipherment) { names.append("Data Encipherment") }
        if contains(.keyAgreement) { names.append("Key Agreement") }
        if contains(.keyCertSign) { names.append("Certificate Signing") }
        if contains(.cRLSign) { names.append("CRL Signing") }
        return names
    }
}

/// Parsed X.509 v3 certificate details extracted directly from DER bytes.
nonisolated struct PDFSignatureCertificateInfo: Identifiable, Equatable, Sendable {
    var id: String { sha256Fingerprint }
    var subjectCN: String
    var subjectOrg: String
    var subjectOU: String
    var subjectSerialNumber: String
    var subjectState: String
    var subjectCountry: String
    var subjectEmail: String
    var issuerCN: String
    var issuerOrg: String
    var serialHex: String
    var notBefore: Date?
    var notAfter: Date?
    var sha256Fingerprint: String
    var sha1Fingerprint: String
    var publicKeyAlgorithm: String
    var keySizeBits: Int
    var keyUsage: PDFCertificateKeyUsage
    var hasKeyUsageExtension: Bool
    var isCA: Bool
    var derData: Data

    var displayName: String {
        if !subjectCN.isEmpty { return subjectCN }
        if !subjectOrg.isEmpty { return subjectOrg }
        if !subjectEmail.isEmpty { return subjectEmail }
        return "Certificate \(serialHex.prefix(12))"
    }

    var issuerDisplayName: String {
        if !issuerCN.isEmpty { return issuerCN }
        if !issuerOrg.isEmpty { return issuerOrg }
        return "Unknown Issuer"
    }

    /// Class 3 Signing, Combo Signing, DGFT, and Foreign National DSCs have digitalSignature/nonRepudiation
    /// (or no KeyUsage extension on legacy self-signed certs). Encryption-only DSCs do not.
    var isSigningCapable: Bool {
        if !hasKeyUsageExtension { return !isCA }
        return keyUsage.isSigningCapable
    }

    var isEncryptionOnly: Bool {
        hasKeyUsageExtension && keyUsage.isEncryptionOnly
    }

    func isValid(at date: Date = Date()) -> Bool {
        if let nb = notBefore, date < nb { return false }
        if let na = notAfter, date > na { return false }
        return true
    }

    func isExpired(at date: Date = Date()) -> Bool {
        guard let na = notAfter else { return false }
        return date > na
    }
}

/// Embedded RFC 3161 trusted timestamp info found in a signature's unsigned attributes.
nonisolated struct PDFSignatureTimestampInfo: Equatable, Sendable {
    var genTime: Date
    var tsaName: String
    var hashAlgorithm: String
    var imprintMatchesSignature: Bool
    var tsaSignatureValid: Bool
}

/// Complete verification outcome for a single signature embedded in a PDF.
nonisolated struct PDFDigitalSignatureInfo: Identifiable, Equatable, Sendable {
    var id: String
    var fieldName: String
    var pageIndex: Int?
    var rect: PDFNormalizedRect?
    var subFilter: String
    var signerName: String
    var reason: String
    var location: String
    var contactInfo: String
    var claimedSigningDate: Date?
    var cmsSigningDate: Date?
    var byteRange: [Int]
    var coversEntireDocument: Bool
    var hasSubsequentUpdates: Bool
    var digestAlgorithm: String
    var digestMatches: Bool
    var cryptoSignatureValid: Bool
    var isTrustedByOS: Bool
    var isTrustedByCCA: Bool
    var isTrustedByUser: Bool
    var trustSummary: String
    var certificate: PDFSignatureCertificateInfo?
    var certificateChain: [PDFSignatureCertificateInfo]
    var timestampInfo: PDFSignatureTimestampInfo?
    var status: PDFDigitalSignatureStatus
    var statusMessage: String

    var effectiveSigningDate: Date? {
        timestampInfo?.genTime ?? cmsSigningDate ?? claimedSigningDate
    }

    var displaySignerName: String {
        if let cn = certificate?.displayName, !cn.isEmpty {
            return cn
        }
        if !signerName.isEmpty { return signerName }
        return fieldName.isEmpty ? "Unknown Signer" : fieldName
    }

    var isTrusted: Bool {
        isTrustedByOS || isTrustedByCCA || isTrustedByUser
    }
}

/// Aggregated verification report for an entire PDF document.
nonisolated struct PDFSignatureVerificationReport: Equatable, Sendable {
    var signatures: [PDFDigitalSignatureInfo]
    var unsignedFields: [PDFUnsignedSignatureField]
    var verifiedAt: Date

    var hasSignatures: Bool { !signatures.isEmpty }

    var overallStatus: PDFDigitalSignatureStatus? {
        guard !signatures.isEmpty else { return nil }
        if signatures.contains(where: { $0.status == .invalid }) { return .invalid }
        if signatures.contains(where: { $0.status == .validModifiedAfterSigning }) { return .validModifiedAfterSigning }
        if signatures.contains(where: { $0.status == .validExpired }) { return .validExpired }
        if signatures.contains(where: { $0.status == .validUntrusted }) { return .validUntrusted }
        return .validTrusted
    }

    var bannerSummary: String {
        guard let overall = overallStatus else { return "" }
        let count = signatures.count
        let plural = count == 1 ? "signature" : "signatures"
        switch overall {
        case .validTrusted:
            if count == 1, let first = signatures.first {
                return "Signed by \(first.displaySignerName) — Valid & Trusted"
            }
            return "All \(count) digital \(plural) are valid and trusted"
        case .validUntrusted:
            if count == 1, let first = signatures.first {
                return "Signed by \(first.displaySignerName) — Document intact, signer identity not yet trusted"
            }
            return "\(count) \(plural) intact — at least one signer identity is not yet trusted"
        case .validExpired:
            return "Document intact — signing certificate has expired"
        case .validModifiedAfterSigning:
            return "Signed, with subsequent incremental updates appended"
        case .invalid:
            return "Invalid digital signature — document may have been altered"
        }
    }
}

/// An empty `/FT /Sig` signature field present in the PDF that can be signed directly.
nonisolated struct PDFUnsignedSignatureField: Identifiable, Equatable, Sendable {
    var id: String { "\(pageIndex)-\(fieldName)" }
    var fieldName: String
    var pageIndex: Int
    var rect: PDFNormalizedRect
}

/// Source kind of a certificate/key available for signing PDFs.
nonisolated enum PDFSigningIdentitySource: String, Equatable, Sendable {
    case pkcs11Token = "DSC USB Token"
    case keychain = "Keychain / Smart Card"
    case pfxFile = "PFX / P12 File"
}

/// Supported PDF signature SubFilter formats.
nonisolated enum PDFSignatureSubFilter: String, CaseIterable, Identifiable, Equatable, Sendable {
    case pkcs7Detached = "adbe.pkcs7.detached"
    case cadesDetached = "ETSI.CAdES.detached"

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .pkcs7Detached: return "PDF Standard (PKCS#7 / Acrobat)"
        case .cadesDetached: return "PAdES (ETSI CAdES-B)"
        }
    }
}

/// Represents a signing certificate discovered from a USB DSC token (PKCS#11), Keychain/CryptoTokenKit, or `.pfx`/`.p12` file.
nonisolated struct PDFSigningIdentity: Identifiable, Equatable, Sendable {
    var id: String
    var source: PDFSigningIdentitySource
    var tokenLabel: String
    var pkcs11LibraryPath: String?
    var pkcs11SlotID: UInt?
    var pkcs11ObjectIDHex: String?
    var pkcs11NeedsRosettaBridge: Bool
    var keychainPersistentRef: Data?
    var certificate: PDFSignatureCertificateInfo
    var certificateChainDER: [Data]

    var isSigningCapable: Bool { certificate.isSigningCapable }
    var isEncryptionOnly: Bool { certificate.isEncryptionOnly }
    var displayName: String { certificate.displayName }
    var organization: String { certificate.subjectOrg }
    var issuerName: String { certificate.issuerDisplayName }
}

/// Where to place a new digital signature on the PDF.
nonisolated enum PDFSignaturePlacement: Equatable, Sendable {
    case visible(pageIndex: Int, rect: PDFNormalizedRect)
    case existingField(fieldName: String, pageIndex: Int, rect: PDFNormalizedRect)
    case invisible
}

/// Complete configuration for signing a PDF document.
nonisolated struct PDFDigitalSignRequest: Sendable {
    var identity: PDFSigningIdentity
    var pin: String
    var pfxData: Data?
    var placement: PDFSignaturePlacement
    var reason: String
    var location: String
    var contactInfo: String
    var subFilter: PDFSignatureSubFilter
    var handwrittenSignature: SavedSignature?
    var tsaURL: String?
}

/// A trusted Root/Signer CA entry persisted in Tissue Box's Trust Store.
nonisolated struct PDFTrustedRootEntry: Identifiable, Codable, Equatable, Sendable {
    var id: String { sha256Fingerprint }
    var label: String
    var subjectCN: String
    var issuerCN: String
    var sha256Fingerprint: String
    var notAfterTimestamp: Double?
    var derData: Data
    var isBuiltInCCA: Bool

    var notAfter: Date? {
        notAfterTimestamp.map { Date(timeIntervalSince1970: $0) }
    }
}

/// Structured errors thrown during PDF signature verification, DSC token access, or signing.
nonisolated enum PDFDigitalSignatureError: LocalizedError, Sendable {
    case emptyPDF
    case invalidPDFStructure(String)
    case encryptionOnlyCertificate(String)
    case missingPrivateKey(String)
    case pkcs11DriverNotFound(String)
    case pkcs11ArchitectureMismatch(String)
    case pkcs11Error(String)
    case incorrectPinOrPassword(String)
    case pfxImportFailed(String)
    case signingFailed(String)
    case tsaFailed(String)
    case signatureTooLarge(Int, Int)

    var errorDescription: String? {
        switch self {
        case .emptyPDF:
            return "No PDF data available to sign."
        case .invalidPDFStructure(let msg):
            return "Could not prepare PDF for signing: \(msg)"
        case .encryptionOnlyCertificate(let cn):
            return "“\(cn)” is an Encryption-Only DSC certificate and cannot be used to sign PDFs. Select a Signing or Combo (Signing) certificate instead."
        case .missingPrivateKey(let msg):
            return "Private key unavailable: \(msg)"
        case .pkcs11DriverNotFound(let msg):
            return msg
        case .pkcs11ArchitectureMismatch(let msg):
            return msg
        case .pkcs11Error(let msg):
            return "DSC Token error: \(msg)"
        case .incorrectPinOrPassword(let msg):
            return msg
        case .pfxImportFailed(let msg):
            return "Could not open PFX/P12 certificate: \(msg)"
        case .signingFailed(let msg):
            return "Digital signing failed: \(msg)"
        case .tsaFailed(let msg):
            return "Timestamp server (TSA) error: \(msg)"
        case .signatureTooLarge(let actual, let maxAllowed):
            return "Signature CMS payload (\(actual) bytes) exceeds reserved PDF slot (\(maxAllowed) bytes)."
        }
    }
}

// MARK: - ASN.1 DER / BER Reader & DER Writer

/// Lightweight, strict-safe ASN.1 BER/DER node used for X.509, CMS/PKCS#7, and RFC 3161 parsing.
nonisolated struct ASN1Node: Sendable {
    var tag: UInt8
    var isConstructed: Bool { (tag & 0x20) != 0 }
    var tagClass: UInt8 { tag >> 6 }
    var tagNumber: UInt8 { tag & 0x1F }
    var headerRange: Range<Int>
    var contentRange: Range<Int>
    var totalRange: Range<Int>
    var isIndefiniteLength: Bool
    var children: [ASN1Node]

    func contentData(in source: Data) -> Data {
        source.subdata(in: contentRange)
    }

    func rawData(in source: Data) -> Data {
        source.subdata(in: totalRange)
    }

    func child(withContextTag number: UInt8) -> ASN1Node? {
        children.first { $0.tagClass == 2 && $0.tagNumber == number }
    }
}

nonisolated enum ASN1DER {
    static let tagBoolean: UInt8 = 0x01
    static let tagInteger: UInt8 = 0x02
    static let tagBitString: UInt8 = 0x03
    static let tagOctetString: UInt8 = 0x04
    static let tagNull: UInt8 = 0x05
    static let tagOID: UInt8 = 0x06
    static let tagUTF8String: UInt8 = 0x0C
    static let tagPrintableString: UInt8 = 0x13
    static let tagT61String: UInt8 = 0x14
    static let tagIA5String: UInt8 = 0x16
    static let tagUTCTime: UInt8 = 0x17
    static let tagGeneralizedTime: UInt8 = 0x18
    static let tagBMPString: UInt8 = 0x1E
    static let tagSequence: UInt8 = 0x30
    static let tagSet: UInt8 = 0x31

    // MARK: Parsing (DER + BER indefinite length)

    static func parse(_ data: Data) -> ASN1Node? {
        var offset = 0
        return parseNode(data, offset: &offset, limit: data.count, depth: 0)
    }

    private static func parseNode(_ data: Data, offset: inout Int, limit: Int, depth: Int) -> ASN1Node? {
        guard depth < 32, offset < limit else { return nil }
        let start = offset
        let tag = data[offset]
        offset += 1

        // Skip high-tag-number multi-byte tag octets if encountered
        if (tag & 0x1F) == 0x1F {
            var guardCount = 0
            while offset < limit && guardCount < 6 {
                let b = data[offset]
                offset += 1
                guardCount += 1
                if (b & 0x80) == 0 { break }
            }
        }
        guard offset < limit else { return nil }

        let lengthByte = data[offset]
        offset += 1

        let isConstructed = (tag & 0x20) != 0

        if lengthByte == 0x80 {
            // BER Indefinite length: only legal for constructed encodings, ends with 0x00 0x00 EOC
            guard isConstructed else { return nil }
            let contentStart = offset
            var children: [ASN1Node] = []
            while offset + 1 < limit {
                if data[offset] == 0x00 && data[offset + 1] == 0x00 {
                    let contentEnd = offset
                    offset += 2
                    return ASN1Node(
                        tag: tag,
                        headerRange: start..<contentStart,
                        contentRange: contentStart..<contentEnd,
                        totalRange: start..<offset,
                        isIndefiniteLength: true,
                        children: children
                    )
                }
                guard let child = parseNode(data, offset: &offset, limit: limit, depth: depth + 1) else {
                    return nil
                }
                children.append(child)
            }
            return nil
        }

        let contentLength: Int
        if (lengthByte & 0x80) == 0 {
            contentLength = Int(lengthByte)
        } else {
            let numLenBytes = Int(lengthByte & 0x7F)
            guard numLenBytes >= 1, numLenBytes <= 4, offset + numLenBytes <= limit else { return nil }
            var len = 0
            for _ in 0..<numLenBytes {
                len = (len << 8) | Int(data[offset])
                offset += 1
            }
            contentLength = len
        }

        let contentStart = offset
        let contentEnd = contentStart + contentLength
        guard contentLength >= 0, contentEnd <= limit else { return nil }
        offset = contentEnd

        var children: [ASN1Node] = []
        if isConstructed {
            var childOffset = contentStart
            while childOffset < contentEnd {
                guard let child = parseNode(data, offset: &childOffset, limit: contentEnd, depth: depth + 1) else {
                    children = []
                    break
                }
                children.append(child)
            }
        }

        return ASN1Node(
            tag: tag,
            headerRange: start..<contentStart,
            contentRange: contentStart..<contentEnd,
            totalRange: start..<contentEnd,
            isIndefiniteLength: false,
            children: children
        )
    }

    // MARK: Value Decoders

    static func decodeOID(_ node: ASN1Node, in data: Data) -> String? {
        guard node.tag == tagOID else { return nil }
        let bytes = node.contentData(in: data)
        guard !bytes.isEmpty else { return nil }
        let first = bytes[bytes.startIndex]
        let arc0 = min(Int(first) / 40, 2)
        let arc1 = Int(first) - arc0 * 40
        var parts = ["\(arc0)", "\(arc1)"]
        var value: UInt64 = 0
        var inArc = false
        for idx in bytes.index(after: bytes.startIndex)..<bytes.endIndex {
            let b = bytes[idx]
            value = (value << 7) | UInt64(b & 0x7F)
            inArc = true
            if (b & 0x80) == 0 {
                parts.append("\(value)")
                value = 0
                inArc = false
            }
        }
        if inArc { return nil }
        return parts.joined(separator: ".")
    }

    static func decodeString(_ node: ASN1Node, in data: Data) -> String? {
        let bytes = node.contentData(in: data)
        switch node.tag {
        case tagUTF8String, tagPrintableString, tagIA5String:
            return String(data: bytes, encoding: .utf8) ?? String(data: bytes, encoding: .ascii)
        case tagT61String:
            return String(data: bytes, encoding: .isoLatin1) ?? String(data: bytes, encoding: .utf8)
        case tagBMPString:
            return String(data: bytes, encoding: .utf16BigEndian)
        default:
            return String(data: bytes, encoding: .utf8) ?? String(data: bytes, encoding: .isoLatin1)
        }
    }

    static func decodeOctetString(_ node: ASN1Node, in data: Data) -> Data? {
        if node.tag == tagOctetString {
            return node.contentData(in: data)
        }
        // Constructed BER OCTET STRING (0x24): concatenate child octet strings
        if node.tag == (tagOctetString | 0x20) {
            var out = Data()
            for child in node.children {
                if let chunk = decodeOctetString(child, in: data) {
                    out.append(chunk)
                }
            }
            return out
        }
        return nil
    }

    static func decodeBitString(_ node: ASN1Node, in data: Data) -> (unusedBits: UInt8, bytes: Data)? {
        guard node.tag == tagBitString else { return nil }
        let raw = node.contentData(in: data)
        guard !raw.isEmpty else { return nil }
        let unused = raw[raw.startIndex]
        let payload = raw.dropFirst()
        return (unused, Data(payload))
    }

    static func decodeIntegerHex(_ node: ASN1Node, in data: Data) -> String? {
        guard node.tag == tagInteger else { return nil }
        var bytes = node.contentData(in: data)
        while bytes.count > 1 && bytes.first == 0x00 {
            bytes = Data(bytes.dropFirst())
        }
        return bytes.map { String(format: "%02X", $0) }.joined()
    }

    static func decodeIntegerInt(_ node: ASN1Node, in data: Data) -> Int? {
        guard node.tag == tagInteger else { return nil }
        let bytes = node.contentData(in: data)
        guard !bytes.isEmpty, bytes.count <= 8 else { return nil }
        var result = 0
        for b in bytes {
            result = (result << 8) | Int(b)
        }
        return result
    }

    static func decodeTime(_ node: ASN1Node, in data: Data) -> Date? {
        guard node.tag == tagUTCTime || node.tag == tagGeneralizedTime else { return nil }
        guard let str = String(data: node.contentData(in: data), encoding: .ascii)?
            .trimmingCharacters(in: .whitespacesAndNewlines) else {
            return nil
        }

        let fmts: [String]
        if node.tag == tagUTCTime {
            fmts = ["yyMMddHHmmss'Z'", "yyMMddHHmm'Z'", "yyMMddHHmmssZ", "yyMMddHHmmZ"]
        } else {
            fmts = [
                "yyyyMMddHHmmss'Z'",
                "yyyyMMddHHmmss.SSS'Z'",
                "yyyyMMddHHmmss.SS'Z'",
                "yyyyMMddHHmmss.S'Z'",
                "yyyyMMddHHmmssZ",
                "yyyyMMddHHmmss.SSSZ",
            ]
        }

        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(secondsFromGMT: 0)
        for fmt in fmts {
            df.dateFormat = fmt
            if let d = df.date(from: str) {
                return d
            }
        }
        return nil
    }

    // MARK: DER Encoders

    static func encodeLength(_ length: Int) -> Data {
        if length < 0x80 {
            return Data([UInt8(length)])
        }
        var lenBytes: [UInt8] = []
        var n = length
        while n > 0 {
            lenBytes.insert(UInt8(n & 0xFF), at: 0)
            n >>= 8
        }
        return Data([UInt8(0x80 | lenBytes.count)] + lenBytes)
    }

    static func wrap(tag: UInt8, content: Data) -> Data {
        var out = Data()
        out.reserveCapacity(1 + 5 + content.count)
        out.append(tag)
        out.append(encodeLength(content.count))
        out.append(content)
        return out
    }

    static func encodeNull() -> Data {
        Data([tagNull, 0x00])
    }

    static func encodeInteger(_ value: Int) -> Data {
        if value == 0 {
            return Data([tagInteger, 0x01, 0x00])
        }
        var bytes: [UInt8] = []
        var n = value
        while n > 0 {
            bytes.insert(UInt8(n & 0xFF), at: 0)
            n >>= 8
        }
        if let first = bytes.first, (first & 0x80) != 0 {
            bytes.insert(0x00, at: 0)
        }
        return wrap(tag: tagInteger, content: Data(bytes))
    }

    static func encodeUnsignedIntegerBytes(_ raw: Data) -> Data {
        var bytes = [UInt8](raw)
        while bytes.count > 1 && bytes.first == 0x00 {
            bytes.removeFirst()
        }
        if bytes.isEmpty {
            bytes = [0x00]
        } else if (bytes[0] & 0x80) != 0 {
            bytes.insert(0x00, at: 0)
        }
        return wrap(tag: tagInteger, content: Data(bytes))
    }

    static func encodeOID(_ oid: String) -> Data {
        let parts = oid.split(separator: ".").compactMap { UInt64($0) }
        guard parts.count >= 2 else { return Data() }
        var body = Data()
        body.append(UInt8(parts[0] * 40 + parts[1]))
        for arc in parts.dropFirst(2) {
            if arc == 0 {
                body.append(0)
                continue
            }
            var encoded: [UInt8] = []
            var v = arc
            encoded.append(UInt8(v & 0x7F))
            v >>= 7
            while v > 0 {
                encoded.insert(UInt8((v & 0x7F) | 0x80), at: 0)
                v >>= 7
            }
            body.append(contentsOf: encoded)
        }
        return wrap(tag: tagOID, content: body)
    }

    static func encodeOctetString(_ data: Data) -> Data {
        wrap(tag: tagOctetString, content: data)
    }

    static func encodeSequence(_ elements: [Data]) -> Data {
        var body = Data()
        for el in elements { body.append(el) }
        return wrap(tag: tagSequence, content: body)
    }

    /// DER SET OF sorts its encoded element byte arrays lexicographically (X.690 §11.6).
    static func encodeSet(_ elements: [Data]) -> Data {
        let sorted = elements.sorted { lhs, rhs in
            let count = min(lhs.count, rhs.count)
            for i in 0..<count {
                if lhs[lhs.startIndex + i] != rhs[rhs.startIndex + i] {
                    return lhs[lhs.startIndex + i] < rhs[rhs.startIndex + i]
                }
            }
            return lhs.count < rhs.count
        }
        var body = Data()
        for el in sorted { body.append(el) }
        return wrap(tag: tagSet, content: body)
    }

    static func encodeContextSpecific(tagNumber: UInt8, constructed: Bool = true, content: Data) -> Data {
        let tag: UInt8 = 0x80 | (constructed ? 0x20 : 0x00) | (tagNumber & 0x1F)
        return wrap(tag: tag, content: content)
    }

    static func encodeUTCTime(_ date: Date) -> Data {
        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.timeZone = TimeZone(secondsFromGMT: 0)
        df.dateFormat = "yyMMddHHmmss'Z'"
        let str = df.string(from: date)
        return wrap(tag: tagUTCTime, content: Data(str.utf8))
    }

    static func encodeAlgorithmIdentifier(oid: String, includeNullParam: Bool = true) -> Data {
        if includeNullParam {
            return encodeSequence([encodeOID(oid), encodeNull()])
        }
        return encodeSequence([encodeOID(oid)])
    }

    /// Builds a DER `DigestInfo` structure for raw `CKM_RSA_PKCS` signing fallback on older DSC tokens.
    static func encodeSHA256DigestInfo(hash: Data) -> Data {
        encodeSequence([
            encodeAlgorithmIdentifier(oid: PKCSOID.sha256, includeNullParam: true),
            encodeOctetString(hash),
        ])
    }
}

// MARK: - Well-Known PKI / CMS / PDF OIDs

nonisolated enum PKCSOID {
    static let data                     = "1.2.840.113549.1.7.1"
    static let signedData               = "1.2.840.113549.1.7.2"
    static let contentType              = "1.2.840.113549.1.9.3"
    static let messageDigest            = "1.2.840.113549.1.9.4"
    static let signingTime              = "1.2.840.113549.1.9.5"
    static let timeStampToken           = "1.2.840.113549.1.9.16.2.14"
    static let signingCertificateV2     = "1.2.840.113549.1.9.16.2.47"
    static let tstInfo                  = "1.2.840.113549.1.9.16.1.4"

    static let sha1                     = "1.3.14.3.2.26"
    static let sha256                   = "2.16.840.1.101.3.4.2.1"
    static let sha384                   = "2.16.840.1.101.3.4.2.2"
    static let sha512                   = "2.16.840.1.101.3.4.2.3"

    static let rsaEncryption            = "1.2.840.113549.1.1.1"
    static let sha1WithRSAEncryption    = "1.2.840.113549.1.1.5"
    static let rsaPSS                   = "1.2.840.113549.1.1.10"
    static let sha256WithRSAEncryption  = "1.2.840.113549.1.1.11"
    static let sha384WithRSAEncryption  = "1.2.840.113549.1.1.12"
    static let sha512WithRSAEncryption  = "1.2.840.113549.1.1.13"

    static let ecPublicKey              = "1.2.840.10045.2.1"
    static let ecdsaWithSHA1            = "1.2.840.10045.4.1"
    static let ecdsaWithSHA256          = "1.2.840.10045.4.3.2"
    static let ecdsaWithSHA384          = "1.2.840.10045.4.3.3"
    static let ecdsaWithSHA512          = "1.2.840.10045.4.3.4"

    // X.500 DN attributes
    static let attrCN                   = "2.5.4.3"
    static let attrSerialNumber         = "2.5.4.5"
    static let attrCountry              = "2.5.4.6"
    static let attrState                = "2.5.4.8"
    static let attrOrg                  = "2.5.4.10"
    static let attrOU                   = "2.5.4.11"
    static let attrEmail                = "1.2.840.113549.1.9.1"

    // X.509 Extensions
    static let extKeyUsage              = "2.5.29.15"
    static let extBasicConstraints      = "2.5.29.19"
    static let extSubjectKeyIdentifier  = "2.5.29.14"
}

// MARK: - X.509 Certificate Parser

nonisolated enum X509CertificateParser {
    /// Parses a DER-encoded (or PEM-encoded) X.509 certificate into `PDFSignatureCertificateInfo`.
    static func parse(_ data: Data) -> PDFSignatureCertificateInfo? {
        let der = extractDERIfPEM(data)
        guard let root = ASN1DER.parse(der),
              root.tag == ASN1DER.tagSequence,
              root.children.count >= 3 else {
            return nil
        }

        let tbs = root.children[0]
        guard tbs.tag == ASN1DER.tagSequence, tbs.children.count >= 6 else { return nil }

        var idx = 0
        // Optional [0] EXPLICIT version
        if tbs.children[idx].tagClass == 2 && tbs.children[idx].tagNumber == 0 {
            idx += 1
        }
        guard tbs.children.count > idx + 5 else { return nil }

        let serialNode = tbs.children[idx]; idx += 1
        _ = tbs.children[idx]; idx += 1 // signature alg
        let issuerNode = tbs.children[idx]; idx += 1
        let validityNode = tbs.children[idx]; idx += 1
        let subjectNode = tbs.children[idx]; idx += 1
        let spkiNode = tbs.children[idx]; idx += 1

        let serialHex = ASN1DER.decodeIntegerHex(serialNode, in: der) ?? ""
        let issuerMap = parseDistinguishedName(issuerNode, in: der)
        let subjectMap = parseDistinguishedName(subjectNode, in: der)

        var notBefore: Date?
        var notAfter: Date?
        if validityNode.children.count >= 2 {
            notBefore = ASN1DER.decodeTime(validityNode.children[0], in: der)
            notAfter = ASN1DER.decodeTime(validityNode.children[1], in: der)
        }

        let (pubAlg, keyBits) = parseSubjectPublicKeyInfo(spkiNode, in: der)

        var keyUsage: PDFCertificateKeyUsage = []
        var hasKeyUsageExt = false
        var isCA = false

        // Optional [3] EXPLICIT extensions
        if let extWrapper = tbs.children.dropFirst(idx).first(where: { $0.tagClass == 2 && $0.tagNumber == 3 }),
           let extSeq = extWrapper.children.first,
           extSeq.tag == ASN1DER.tagSequence {
            for ext in extSeq.children where ext.tag == ASN1DER.tagSequence && ext.children.count >= 2 {
                guard let extOID = ASN1DER.decodeOID(ext.children[0], in: der) else { continue }
                let valueNode = ext.children.last!
                guard let extValueBytes = ASN1DER.decodeOctetString(valueNode, in: der) else { continue }

                if extOID == PKCSOID.extKeyUsage,
                   let kuNode = ASN1DER.parse(extValueBytes),
                   let (_, bits) = ASN1DER.decodeBitString(kuNode, in: extValueBytes),
                   !bits.isEmpty {
                    hasKeyUsageExt = true
                    let b0 = bits[bits.startIndex]
                    if (b0 & 0x80) != 0 { keyUsage.insert(.digitalSignature) }
                    if (b0 & 0x40) != 0 { keyUsage.insert(.nonRepudiation) }
                    if (b0 & 0x20) != 0 { keyUsage.insert(.keyEncipherment) }
                    if (b0 & 0x10) != 0 { keyUsage.insert(.dataEncipherment) }
                    if (b0 & 0x08) != 0 { keyUsage.insert(.keyAgreement) }
                    if (b0 & 0x04) != 0 { keyUsage.insert(.keyCertSign) }
                    if (b0 & 0x02) != 0 { keyUsage.insert(.cRLSign) }
                    if (b0 & 0x01) != 0 { keyUsage.insert(.encipherOnly) }
                    if bits.count > 1, (bits[bits.index(after: bits.startIndex)] & 0x80) != 0 {
                        keyUsage.insert(.decipherOnly)
                    }
                } else if extOID == PKCSOID.extBasicConstraints,
                          let bcNode = ASN1DER.parse(extValueBytes),
                          bcNode.tag == ASN1DER.tagSequence,
                          let first = bcNode.children.first,
                          first.tag == ASN1DER.tagBoolean {
                    let bData = first.contentData(in: extValueBytes)
                    if let b = bData.first, b != 0 {
                        isCA = true
                    }
                }
            }
        }

        let sha256 = SHA256.hash(data: der).map { String(format: "%02X", $0) }.joined(separator: ":")
        let sha1 = Insecure.SHA1.hash(data: der).map { String(format: "%02X", $0) }.joined(separator: ":")

        return PDFSignatureCertificateInfo(
            subjectCN: subjectMap[PKCSOID.attrCN] ?? "",
            subjectOrg: subjectMap[PKCSOID.attrOrg] ?? "",
            subjectOU: subjectMap[PKCSOID.attrOU] ?? "",
            subjectSerialNumber: subjectMap[PKCSOID.attrSerialNumber] ?? "",
            subjectState: subjectMap[PKCSOID.attrState] ?? "",
            subjectCountry: subjectMap[PKCSOID.attrCountry] ?? "",
            subjectEmail: subjectMap[PKCSOID.attrEmail] ?? "",
            issuerCN: issuerMap[PKCSOID.attrCN] ?? "",
            issuerOrg: issuerMap[PKCSOID.attrOrg] ?? "",
            serialHex: serialHex,
            notBefore: notBefore,
            notAfter: notAfter,
            sha256Fingerprint: sha256,
            sha1Fingerprint: sha1,
            publicKeyAlgorithm: pubAlg,
            keySizeBits: keyBits,
            keyUsage: keyUsage,
            hasKeyUsageExtension: hasKeyUsageExt,
            isCA: isCA,
            derData: der
        )
    }

    /// Extracts raw DER Issuer Name and raw DER Serial Number node bytes (needed to build CMS `IssuerAndSerialNumber`).
    static func extractIssuerAndSerialDER(from certDER: Data) -> (issuerDER: Data, serialDER: Data, ski: Data?)? {
        guard let root = ASN1DER.parse(certDER),
              root.tag == ASN1DER.tagSequence,
              let tbs = root.children.first,
              tbs.tag == ASN1DER.tagSequence else {
            return nil
        }
        var idx = 0
        if tbs.children.first?.tagClass == 2 && tbs.children.first?.tagNumber == 0 {
            idx += 1
        }
        guard tbs.children.count > idx + 3 else { return nil }
        let serialDER = tbs.children[idx].rawData(in: certDER)
        let issuerDER = tbs.children[idx + 2].rawData(in: certDER)

        var ski: Data?
        if let extWrapper = tbs.children.first(where: { $0.tagClass == 2 && $0.tagNumber == 3 }),
           let extSeq = extWrapper.children.first {
            for ext in extSeq.children where ext.children.count >= 2 {
                if ASN1DER.decodeOID(ext.children[0], in: certDER) == PKCSOID.extSubjectKeyIdentifier,
                   let extOctets = ASN1DER.decodeOctetString(ext.children.last!, in: certDER),
                   let inner = ASN1DER.parse(extOctets),
                   let keyId = ASN1DER.decodeOctetString(inner, in: extOctets) {
                    ski = keyId
                    break
                }
            }
        }

        return (issuerDER, serialDER, ski)
    }

    /// Extracts all PEM certificates from a file (or returns single DER if binary).
    static func extractCertificates(from fileData: Data) -> [Data] {
        if let text = String(data: fileData, encoding: .utf8),
           text.contains("-----BEGIN CERTIFICATE-----") {
            var results: [Data] = []
            let blocks = text.components(separatedBy: "-----BEGIN CERTIFICATE-----").dropFirst()
            for block in blocks {
                guard let endRange = block.range(of: "-----END CERTIFICATE-----") else { continue }
                let b64 = block[..<endRange.lowerBound]
                    .components(separatedBy: .whitespacesAndNewlines)
                    .joined()
                if let der = Data(base64Encoded: b64), !der.isEmpty {
                    results.append(der)
                }
            }
            if !results.isEmpty { return results }
        }
        return [fileData]
    }

    static func extractDERIfPEM(_ data: Data) -> Data {
        extractCertificates(from: data).first ?? data
    }

    private static func parseDistinguishedName(_ nameNode: ASN1Node, in data: Data) -> [String: String] {
        var result: [String: String] = [:]
        guard nameNode.tag == ASN1DER.tagSequence else { return result }
        for rdn in nameNode.children where rdn.tag == ASN1DER.tagSet {
            for atv in rdn.children where atv.tag == ASN1DER.tagSequence && atv.children.count >= 2 {
                guard let oid = ASN1DER.decodeOID(atv.children[0], in: data),
                      let val = ASN1DER.decodeString(atv.children[1], in: data) else {
                    continue
                }
                let trimmed = val.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    if let existing = result[oid] {
                        result[oid] = "\(existing), \(trimmed)"
                    } else {
                        result[oid] = trimmed
                    }
                }
            }
        }
        return result
    }

    private static func parseSubjectPublicKeyInfo(_ spki: ASN1Node, in data: Data) -> (String, Int) {
        guard spki.tag == ASN1DER.tagSequence, spki.children.count >= 2 else {
            return ("Unknown", 0)
        }
        let algSeq = spki.children[0]
        let algOID = algSeq.children.first.flatMap { ASN1DER.decodeOID($0, in: data) } ?? ""
        let keyBits = ASN1DER.decodeBitString(spki.children[1], in: data)?.bytes ?? Data()

        if algOID == PKCSOID.rsaEncryption {
            // RSAPublicKey ::= SEQUENCE { modulus INTEGER, publicExponent INTEGER }
            if let rsaNode = ASN1DER.parse(keyBits),
               let modNode = rsaNode.children.first,
               modNode.tag == ASN1DER.tagInteger {
                var modBytes = modNode.contentData(in: keyBits)
                while modBytes.count > 1 && modBytes.first == 0x00 {
                    modBytes = Data(modBytes.dropFirst())
                }
                return ("RSA", modBytes.count * 8)
            }
            return ("RSA", max(0, (keyBits.count - 12) * 8))
        }
        if algOID == PKCSOID.ecPublicKey {
            let curveOID = algSeq.children.count > 1 ? ASN1DER.decodeOID(algSeq.children[1], in: data) : nil
            switch curveOID {
            case "1.2.840.10045.3.1.7": return ("ECDSA P-256", 256)
            case "1.3.132.0.34": return ("ECDSA P-384", 384)
            case "1.3.132.0.35": return ("ECDSA P-521", 521)
            default: return ("ECDSA", max(0, (keyBits.count - 1) * 4))
            }
        }
        return (algOID.isEmpty ? "Unknown" : algOID, keyBits.count * 8)
    }
}

// MARK: - Built-in India CCA & User Trust Store

nonisolated enum PDFSignatureTrustStore {
    static let userRootsDefaultsKey = "TissueBox.TrustedPDFRoots.v1"
    static let includeBuiltInCCADefaultsKey = "TissueBox.TrustBuiltInCCARoots.v1"

    /// Verified official CCA India 2022 Root CA (cross-verified from VSign & Capricorn CA repositories; valid 2022–2042).
    /// SHA-256: 9A:3F:D3:17:67:98:E8:42:DD:CB:12:C2:62:F1:1C:FA:CC:A7:0A:8B:84:C6:EA:6F:DA:30:84:2A:95:A9:4C:D8
    static let ccaIndia2022PEM = """
    -----BEGIN CERTIFICATE-----
    MIIFNDCCAxygAwIBAgIQdiQz69smdlqFYM0KqC/hFzANBgkqhkiG9w0BAQsFADA6
    MQswCQYDVQQGEwJJTjESMBAGA1UEChMJSW5kaWEgUEtJMRcwFQYDVQQDEw5DQ0Eg
    SW5kaWEgMjAyMjAeFw0yMjAyMDIxMjA0MzdaFw00MjAyMDIxMjA0MzdaMDoxCzAJ
    BgNVBAYTAklOMRIwEAYDVQQKEwlJbmRpYSBQS0kxFzAVBgNVBAMTDkNDQSBJbmRp
    YSAyMDIyMIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAv3EBudWC8HY0
    oSwtJZCqpjQTGpEewl3EdDqUORV0qoFp78mdR/vuATXI83G7nF9RLvmNjgQgKr/b
    Mx6gPO4Y57bMjAsgwEzleFclZka/sqc68iN5rS3huhrCX6MEINLyDOQ71MRA7GJC
    aNL6E3j1438eTu011mlikeZYBdkhvfpAVjCw90w8wcWDmqx66Y561T/RiXyz2uEh
    BBZAD43gV58eXStOeOTwAzEZYMrmp232GfmQKabYRfdIRus1avyuGea2nICEsRHE
    8M2tdzwpGP7oIy2qHBFJJ+3AwmwQA4DjmDkJtCD+58awohQavRNhqjsGD+ZifG3V
    R4i6WrKv8OWqZzcZj3g3Elr5+fRMlz1GSqkWPBw1Ev8KWTHazSUKF7OMxm3XzyXx
    Qnw7fZF9GOVtx3adpfRPqYGgtbOP34EVkz4wsHvNMrvUrYcKymdOrnkTjlX26fIH
    UJpKGYkLk9q0jhMNKs4Rn8lj4pJ7YF33/ND4bjpV0ex1EAQz0iZvT37OnxNiuAZ/
    +4Djf075UuNX2ecWnadOrN1r8NAParZIwUoSUnWhU8TqAWWRqzFURHUZuOMQcA0g
    eg4c9zqtBoUPgtQksbIAEsEXmDuRpwSIFjEkK11f5Eemfmfdg37KyIjQ67TRTmBA
    +kT9Q5JIm/e7m1ILg/HKckgLUOCnAMsCAwEAAaM2MDQwDwYDVR0TAQH/BAUwAwEB
    /zARBgNVHQ4ECgQITjtINlziX30wDgYDVR0PAQH/BAQDAgEGMA0GCSqGSIb3DQEB
    CwUAA4ICAQCdbE8d1c1DysKtrtYlApYIXTlY3N2XHNQ6gKoaVWsKa1TJ/ovrT+FV
    3bmQLet3aSoEG6pTe/vLZSg8WiF7cn7WuF4XlQS3yA2Uu8/cg/S4owqhQJp6K/Xg
    6UoSBad9Kog1H8deOfV8Nmb8a89zB4Yf8/AepId+Lr/3I6O7iub+PUT2QBXnksa+
    cf0yf+49GhyMCILZvctNSQd4Vxr9EgRvBARTrAgNQ9sEOJ6myOz4iTFR7T2pIFP8
    Cp15e8jEVI1q4IuHu3XlwJNk9f5k3gbwrzoy9P5rP8voQU3u9wh62JZa9U63b+u/
    Ur1tsKb5Lx0YUedtHvpIiIRurEPxumW0twjrx8TrAcXRrViSL7dsXAoYC0dXo154
    EE8jBAzgIIur7tJizxgXDEn4i2pu8Yd615YML9ii5BooEJ2j6fQ0nzyPRmx1Egw2
    Fjlgzzceai4TUOcaCKab86yyu5MZIp+BiPR840nw5MggbRgYH2nFRBA70toVm4VF
    lbZs3reGmaICm4ST6R395OxYS1iYBm5kXm9tLb4pkIhUxrkgyuiwE+DsWceBjHAY
    aXnCgUGKtiG9tfBMUw3fChoPb9L1yKdNof3zXDdTloMqEpO4BFrmjco8kt1v0LUQ
    PhNZmQP4nqd4Hqx2384nPmWDXbQ+eePyxRteYGY0hJeDLVpyeYG8VQ==
    -----END CERTIFICATE-----
    """

    /// Verified official emSign Root CA - G1 (eMudhra Technologies Limited, Mozilla CCADB; valid 2018–2043).
    /// SHA-256: 40:F6:AF:03:46:A9:9A:A1:CD:1D:55:5A:4E:9C:CE:62:C7:F9:63:46:03:EE:40:66:15:83:3D:C8:C8:D0:03:67
    static let emSignRootCAG1PEM = """
    -----BEGIN CERTIFICATE-----
    MIIDlDCCAnygAwIBAgIKMfXkYgxsWO3W2DANBgkqhkiG9w0BAQsFADBnMQswCQYD
    VQQGEwJJTjETMBEGA1UECxMKZW1TaWduIFBLSTElMCMGA1UEChMcZU11ZGhyYSBU
    ZWNobm9sb2dpZXMgTGltaXRlZDEcMBoGA1UEAxMTZW1TaWduIFJvb3QgQ0EgLSBH
    MTAeFw0xODAyMTgxODMwMDBaFw00MzAyMTgxODMwMDBaMGcxCzAJBgNVBAYTAklO
    MRMwEQYDVQQLEwplbVNpZ24gUEtJMSUwIwYDVQQKExxlTXVkaHJhIFRlY2hub2xv
    Z2llcyBMaW1pdGVkMRwwGgYDVQQDExNlbVNpZ24gUm9vdCBDQSAtIEcxMIIBIjAN
    BgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAk0u76WaK7p1b1TST0Bsew+eeuGQz
    f2N4aLTNLnF115sgxk0pvLZoYIr3IZpWNVrzdr3YzZr/k1ZLpVkGoZM0Kd0WNHVO
    8oG0x5ZOrRkVUkr+PHB1cM2vK6sVmjM8qrOLqs1D/fXqcP/tzxE7lM5OMhbTI0Aq
    d7OvPAEsbO2ZLIvZTmmYsvePQbAyeGHWDV/D+qJAkh1cF+ZwPjXnorfCYuKrpDhM
    tTk1b+oDafo6VGiFbdbyL0NVHpENDtjVaqSW0RM8LHhQ6DqS0hdW5TUaQBw+jSzt
    Od9C4INBdN+jzcKGYEho42kLVACL5HZpIQ15TjQIXhTCzLG3rdd8cIrHhQIDAQAB
    o0IwQDAdBgNVHQ4EFgQU++8Nhp6w492pufEhF38+/PB3KxowDgYDVR0PAQH/BAQD
    AgEGMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAFn/8oz1h31x
    PaOfG1vR2vjTnGs2vZupYeveFix0PZ7mddrXuqe8QhfnPZHr5X3dPpzxz5KsbEjM
    wiI/aTvFthUvozXGaCocV685743QNcMYDHsAVhzNixl03r4PEuDQqqE/AjSxcM6d
    GNYIAwlG7mDgfrbESQRRfXBgvKqy/3lyeqYdPV8q+Mri/Tm3R7nrft8EI6/6nAYH
    6ftjk4BAtcZsCjEozgyfz7MjNYBBjWzEN3uBL4ChQEKF6dk4jeihU80Bv2noWgby
    RQuQ+q7hv53yrlc8pa6yVvSLZUDp/TGBLPQ5Cdjua6e0ph0VpZj3AYHYhX3zUVxx
    iN66zB+Afko=
    -----END CERTIFICATE-----
    """

    static var isBuiltInCCATrustEnabled: Bool {
        get {
            if UserDefaults.standard.object(forKey: includeBuiltInCCADefaultsKey) == nil {
                return true
            }
            return UserDefaults.standard.bool(forKey: includeBuiltInCCADefaultsKey)
        }
        set {
            UserDefaults.standard.set(newValue, forKey: includeBuiltInCCADefaultsKey)
        }
    }

    static func builtInCCARoots() -> [PDFTrustedRootEntry] {
        var entries: [PDFTrustedRootEntry] = []
        let specs: [(String, String)] = [
            ("CCA India 2022 (India PKI Root)", ccaIndia2022PEM),
            ("emSign Root CA - G1 (eMudhra)", emSignRootCAG1PEM),
        ]
        for (label, pem) in specs {
            if let data = pem.data(using: .utf8),
               let parsed = X509CertificateParser.parse(data) {
                entries.append(PDFTrustedRootEntry(
                    label: label,
                    subjectCN: parsed.displayName,
                    issuerCN: parsed.issuerDisplayName,
                    sha256Fingerprint: parsed.sha256Fingerprint,
                    notAfterTimestamp: parsed.notAfter?.timeIntervalSince1970,
                    derData: parsed.derData,
                    isBuiltInCCA: true
                ))
            }
        }
        return entries
    }

    static func loadUserTrustedRoots(defaults: UserDefaults = .standard) -> [PDFTrustedRootEntry] {
        guard let data = defaults.data(forKey: userRootsDefaultsKey),
              let decoded = try? JSONDecoder().decode([PDFTrustedRootEntry].self, from: data) else {
            return []
        }
        return decoded
    }

    static func saveUserTrustedRoots(_ roots: [PDFTrustedRootEntry], defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(roots) {
            defaults.set(data, forKey: userRootsDefaultsKey)
        }
    }

    @discardableResult
    static func addTrustedCertificate(_ rawCertData: Data, customLabel: String? = nil, defaults: UserDefaults = .standard) -> [PDFTrustedRootEntry] {
        var current = loadUserTrustedRoots(defaults: defaults)
        for der in X509CertificateParser.extractCertificates(from: rawCertData) {
            guard let parsed = X509CertificateParser.parse(der) else { continue }
            guard !current.contains(where: { $0.sha256Fingerprint == parsed.sha256Fingerprint }) else { continue }
            let entry = PDFTrustedRootEntry(
                label: customLabel?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                    ? customLabel!
                    : parsed.displayName,
                subjectCN: parsed.displayName,
                issuerCN: parsed.issuerDisplayName,
                sha256Fingerprint: parsed.sha256Fingerprint,
                notAfterTimestamp: parsed.notAfter?.timeIntervalSince1970,
                derData: parsed.derData,
                isBuiltInCCA: false
            )
            current.append(entry)
        }
        saveUserTrustedRoots(current, defaults: defaults)
        return current
    }

    @discardableResult
    static func removeTrustedRoot(fingerprint: String, defaults: UserDefaults = .standard) -> [PDFTrustedRootEntry] {
        var current = loadUserTrustedRoots(defaults: defaults)
        current.removeAll { $0.sha256Fingerprint == fingerprint }
        saveUserTrustedRoots(current, defaults: defaults)
        return current
    }
}

// MARK: - CMS / PKCS#7 Verification & Building Engine

nonisolated enum PDFCMSEngine {
    struct VerificationResult: Sendable {
        var digestAlgorithmName: String
        var digestMatches: Bool
        var cryptoSignatureValid: Bool
        var cmsSigningDate: Date?
        var signerCertificate: PDFSignatureCertificateInfo?
        var certificateChain: [PDFSignatureCertificateInfo]
        var timestampInfo: PDFSignatureTimestampInfo?
        var isTrustedByOS: Bool
        var isTrustedByCCA: Bool
        var isTrustedByUser: Bool
        var trustSummary: String
    }

    // MARK: Verify CMS SignedData against covered PDF bytes

    static func verify(
        cmsDER: Data,
        signedBytes: Data,
        subFilter: String,
        extraTrustedRoots: [Data] = [],
        useBuiltInCCARoots: Bool = PDFSignatureTrustStore.isBuiltInCCATrustEnabled,
        defaults: UserDefaults = .standard
    ) -> VerificationResult {
        // Trim trailing zero padding commonly left in PDF /Contents hex slots
        let trimmedDER = trimTrailingDERPadding(cmsDER)

        guard let contentInfo = ASN1DER.parse(trimmedDER),
              contentInfo.tag == ASN1DER.tagSequence,
              contentInfo.children.count >= 2,
              ASN1DER.decodeOID(contentInfo.children[0], in: trimmedDER) == PKCSOID.signedData,
              let signedDataWrapper = contentInfo.child(withContextTag: 0),
              let signedData = signedDataWrapper.children.first,
              signedData.tag == ASN1DER.tagSequence,
              signedData.children.count >= 4 else {
            return VerificationResult(
                digestAlgorithmName: "Unknown",
                digestMatches: false,
                cryptoSignatureValid: false,
                cmsSigningDate: nil,
                signerCertificate: nil,
                certificateChain: [],
                timestampInfo: nil,
                isTrustedByOS: false,
                isTrustedByCCA: false,
                isTrustedByUser: false,
                trustSummary: "Malformed CMS/PKCS#7 signature container"
            )
        }

        // Parse embedded certificates [0] IMPLICIT CertificateSet
        var embeddedCerts: [PDFSignatureCertificateInfo] = []
        if let certsWrapper = signedData.child(withContextTag: 0) {
            for certNode in certsWrapper.children {
                let certDER = certNode.rawData(in: trimmedDER)
                if let parsed = X509CertificateParser.parse(certDER) {
                    embeddedCerts.append(parsed)
                }
            }
        }

        // Parse EncapContentInfo (for adbe.pkcs7.sha1 where SHA-1 digest is carried inside eContent)
        let encapNode = signedData.children[2]
        var encapsulatedContent: Data?
        if let eContentWrap = encapNode.child(withContextTag: 0),
           let eContentOctet = eContentWrap.children.first {
            encapsulatedContent = ASN1DER.decodeOctetString(eContentOctet, in: trimmedDER)
        }

        // Locate SignerInfos SET (last element of SignedData)
        guard let signerInfosSet = signedData.children.last(where: { $0.tag == ASN1DER.tagSet }),
              let signerInfo = signerInfosSet.children.first,
              signerInfo.tag == ASN1DER.tagSequence,
              signerInfo.children.count >= 5 else {
            return VerificationResult(
                digestAlgorithmName: "Unknown",
                digestMatches: false,
                cryptoSignatureValid: false,
                cmsSigningDate: nil,
                signerCertificate: embeddedCerts.first,
                certificateChain: embeddedCerts,
                timestampInfo: nil,
                isTrustedByOS: false,
                isTrustedByCCA: false,
                isTrustedByUser: false,
                trustSummary: "Missing SignerInfo inside CMS signature"
            )
        }

        // SignerInfo ::= SEQUENCE {
        //   version, sid, digestAlgorithm, [0] signedAttrs OPTIONAL,
        //   signatureAlgorithm, signature, [1] unsignedAttrs OPTIONAL
        // }
        let sidNode = signerInfo.children[1]
        let digestAlgNode = signerInfo.children[2]
        let digestOID = digestAlgNode.children.first.flatMap { ASN1DER.decodeOID($0, in: trimmedDER) } ?? PKCSOID.sha256

        var cursor = 3
        var signedAttrsNode: ASN1Node?
        if cursor < signerInfo.children.count,
           signerInfo.children[cursor].tagClass == 2,
           signerInfo.children[cursor].tagNumber == 0 {
            signedAttrsNode = signerInfo.children[cursor]
            cursor += 1
        }

        guard cursor + 1 < signerInfo.children.count else {
            return VerificationResult(
                digestAlgorithmName: digestDisplayName(digestOID),
                digestMatches: false,
                cryptoSignatureValid: false,
                cmsSigningDate: nil,
                signerCertificate: embeddedCerts.first,
                certificateChain: embeddedCerts,
                timestampInfo: nil,
                isTrustedByOS: false,
                isTrustedByCCA: false,
                isTrustedByUser: false,
                trustSummary: "Truncated SignerInfo structure"
            )
        }

        let sigAlgNode = signerInfo.children[cursor]; cursor += 1
        let sigValueNode = signerInfo.children[cursor]; cursor += 1
        let sigAlgOID = sigAlgNode.children.first.flatMap { ASN1DER.decodeOID($0, in: trimmedDER) } ?? PKCSOID.rsaEncryption
        let signatureBytes = ASN1DER.decodeOctetString(sigValueNode, in: trimmedDER) ?? Data()

        var unsignedAttrsNode: ASN1Node?
        if cursor < signerInfo.children.count,
           signerInfo.children[cursor].tagClass == 2,
           signerInfo.children[cursor].tagNumber == 1 {
            unsignedAttrsNode = signerInfo.children[cursor]
        }

        // Match signer certificate via IssuerAndSerialNumber or SKI
        let signerCert = matchSignerCertificate(sidNode: sidNode, in: trimmedDER, candidates: embeddedCerts)
            ?? embeddedCerts.first(where: { !$0.isCA })
            ?? embeddedCerts.first

        // Order chain with signer leaf first
        let orderedChain: [PDFSignatureCertificateInfo] = {
            guard let leaf = signerCert else { return embeddedCerts }
            return [leaf] + embeddedCerts.filter { $0.sha256Fingerprint != leaf.sha256Fingerprint }
        }()

        // Compute digest over covered PDF ByteRange
        let computedDigest = computeDigest(oid: digestOID, data: signedBytes)
        let digestName = digestDisplayName(digestOID)

        var digestMatches = false
        var cmsSigningTime: Date?

        // Check messageDigest attribute (or encapsulated SHA-1 for adbe.pkcs7.sha1)
        if let saNode = signedAttrsNode {
            var attrMessageDigest: Data?
            for attr in saNode.children where attr.tag == ASN1DER.tagSequence && attr.children.count >= 2 {
                let attrOID = ASN1DER.decodeOID(attr.children[0], in: trimmedDER)
                let attrValSet = attr.children[1]
                guard let firstVal = attrValSet.children.first else { continue }
                if attrOID == PKCSOID.messageDigest {
                    attrMessageDigest = ASN1DER.decodeOctetString(firstVal, in: trimmedDER)
                } else if attrOID == PKCSOID.signingTime {
                    cmsSigningTime = ASN1DER.decodeTime(firstVal, in: trimmedDER)
                }
            }
            if let attrDigest = attrMessageDigest {
                if subFilter == "adbe.pkcs7.sha1", let eContent = encapsulatedContent {
                    // For adbe.pkcs7.sha1, eContent is the SHA-1 of the PDF bytes, and messageDigest is digest(eContent)
                    let pdfSHA1 = computeDigest(oid: PKCSOID.sha1, data: signedBytes)
                    let eContentDigest = computeDigest(oid: digestOID, data: eContent)
                    digestMatches = (eContent == pdfSHA1) && (attrDigest == eContentDigest)
                } else {
                    digestMatches = (attrDigest == computedDigest)
                }
            }
        } else if subFilter == "adbe.pkcs7.sha1", let eContent = encapsulatedContent {
            let pdfSHA1 = computeDigest(oid: PKCSOID.sha1, data: signedBytes)
            digestMatches = (eContent == pdfSHA1)
        } else {
            // No signedAttrs: signature directly covers signedBytes
            digestMatches = true
        }

        // Verify cryptographic signature using signer certificate public key
        var cryptoValid = false
        if let leaf = signerCert,
           !signatureBytes.isEmpty,
           let secCert = SecCertificateCreateWithData(nil, leaf.derData as CFData),
           let pubKey = SecCertificateCopyKey(secCert) {
            if let saNode = signedAttrsNode {
                // RFC 5652 §5.4: replace [0] IMPLICIT tag (0xA0) with universal SET tag (0x31)
                if !saNode.isIndefiniteLength {
                    var setBytes = saNode.rawData(in: trimmedDER)
                    if !setBytes.isEmpty {
                        setBytes[setBytes.startIndex] = ASN1DER.tagSet
                        cryptoValid = verifySignature(
                            publicKey: pubKey,
                            message: setBytes,
                            signature: signatureBytes,
                            digestOID: digestOID,
                            sigAlgOID: sigAlgOID
                        )
                    }
                }
                // Fallback for BER indefinite-length or non-canonical encodings: re-encode children as canonical DER SET
                if !cryptoValid {
                    let canonicalSet = ASN1DER.encodeSet(saNode.children.map { $0.rawData(in: trimmedDER) })
                    cryptoValid = verifySignature(
                        publicKey: pubKey,
                        message: canonicalSet,
                        signature: signatureBytes,
                        digestOID: digestOID,
                        sigAlgOID: sigAlgOID
                    )
                }
            } else {
                let targetData = (subFilter == "adbe.pkcs7.sha1" ? encapsulatedContent : nil) ?? signedBytes
                cryptoValid = verifySignature(
                    publicKey: pubKey,
                    message: targetData,
                    signature: signatureBytes,
                    digestOID: digestOID,
                    sigAlgOID: sigAlgOID
                )
            }
        }

        // Check optional RFC 3161 TimeStampToken in unsignedAttrs
        let tsInfo = unsignedAttrsNode.flatMap {
            parseAndVerifyTimestampToken(unsignedAttrs: $0, in: trimmedDER, signatureBytes: signatureBytes)
        }

        // Evaluate certificate chain trust (OS Trust Store + Built-in India CCA Roots + User Custom Roots)
        let trustEval = evaluateTrust(
            chain: orderedChain,
            extraTrustedRoots: extraTrustedRoots,
            useBuiltInCCARoots: useBuiltInCCARoots,
            verifyDate: tsInfo?.genTime ?? Date(),
            defaults: defaults
        )

        return VerificationResult(
            digestAlgorithmName: digestName,
            digestMatches: digestMatches,
            cryptoSignatureValid: cryptoValid,
            cmsSigningDate: cmsSigningTime,
            signerCertificate: signerCert,
            certificateChain: orderedChain,
            timestampInfo: tsInfo,
            isTrustedByOS: trustEval.trustedByOS,
            isTrustedByCCA: trustEval.trustedByCCA,
            isTrustedByUser: trustEval.trustedByUser,
            trustSummary: trustEval.summary
        )
    }

    // MARK: Build CMS SignedData (RFC 5652 / PAdES)

    /// Prepares the DER-encoded `SET OF Attribute` (`signedAttrs`) that the private key / DSC token must sign.
    static func buildSignedAttributesDER(
        documentDigestSHA256: Data,
        signerCertDER: Data,
        signingTime: Date,
        includeESSCertIDv2: Bool
    ) -> Data {
        var attrs: [Data] = []

        // 1. contentType = id-data
        attrs.append(ASN1DER.encodeSequence([
            ASN1DER.encodeOID(PKCSOID.contentType),
            ASN1DER.encodeSet([ASN1DER.encodeOID(PKCSOID.data)]),
        ]))

        // 2. signingTime
        attrs.append(ASN1DER.encodeSequence([
            ASN1DER.encodeOID(PKCSOID.signingTime),
            ASN1DER.encodeSet([ASN1DER.encodeUTCTime(signingTime)]),
        ]))

        // 3. messageDigest = SHA-256(ByteRange)
        attrs.append(ASN1DER.encodeSequence([
            ASN1DER.encodeOID(PKCSOID.messageDigest),
            ASN1DER.encodeSet([ASN1DER.encodeOctetString(documentDigestSHA256)]),
        ]))

        // 4. signingCertificateV2 (ESSCertIDv2, RFC 5035 / PAdES)
        if includeESSCertIDv2 {
            let certHash = Data(SHA256.hash(data: signerCertDER))
            // ESSCertIDv2 ::= SEQUENCE { hashAlgorithm omitted (default SHA-256), certHash OCTET STRING }
            let essCertIDv2 = ASN1DER.encodeSequence([ASN1DER.encodeOctetString(certHash)])
            let signingCertV2 = ASN1DER.encodeSequence([ASN1DER.encodeSequence([essCertIDv2])])
            attrs.append(ASN1DER.encodeSequence([
                ASN1DER.encodeOID(PKCSOID.signingCertificateV2),
                ASN1DER.encodeSet([signingCertV2]),
            ]))
        }

        return ASN1DER.encodeSet(attrs)
    }

    /// Wraps the raw signature bytes (returned by DSC token / Keychain / PFX) and certificate chain into a
    /// complete DER-encoded CMS `ContentInfo(SignedData)` ready for PDF `/Contents`.
    static func assembleSignedDataDER(
        signedAttrsDER: Data,
        signatureBytes: Data,
        signatureAlgorithmOID: String,
        includeNullSigParam: Bool,
        certificateChainDER: [Data],
        timestampTokenDER: Data?
    ) throws -> Data {
        guard let leafDER = certificateChainDER.first,
              let idParts = X509CertificateParser.extractIssuerAndSerialDER(from: leafDER) else {
            throw PDFDigitalSignatureError.signingFailed("Could not extract issuer and serial number from signing certificate.")
        }

        // Convert SET (0x31 ...) into [0] IMPLICIT (0xA0 ...) for embedding in SignerInfo
        guard let parsedAttrs = ASN1DER.parse(signedAttrsDER), parsedAttrs.tag == ASN1DER.tagSet else {
            throw PDFDigitalSignatureError.signingFailed("Invalid DER SignedAttributes encoding.")
        }
        let implicitSignedAttrs = ASN1DER.encodeContextSpecific(
            tagNumber: 0,
            constructed: true,
            content: parsedAttrs.contentData(in: signedAttrsDER)
        )

        let sha256Alg = ASN1DER.encodeAlgorithmIdentifier(oid: PKCSOID.sha256, includeNullParam: true)
        let sigAlg = ASN1DER.encodeAlgorithmIdentifier(oid: signatureAlgorithmOID, includeNullParam: includeNullSigParam)
        let issuerAndSerial = ASN1DER.encodeSequence([idParts.issuerDER, idParts.serialDER])

        var signerInfoElements: [Data] = [
            ASN1DER.encodeInteger(1), // CMSVersion v1 (IssuerAndSerialNumber)
            issuerAndSerial,
            sha256Alg,
            implicitSignedAttrs,
            sigAlg,
            ASN1DER.encodeOctetString(signatureBytes),
        ]

        // Optional RFC 3161 Timestamp Token in [1] IMPLICIT unsignedAttrs
        if let tsDER = timestampTokenDER, !tsDER.isEmpty {
            let tsAttr = ASN1DER.encodeSequence([
                ASN1DER.encodeOID(PKCSOID.timeStampToken),
                ASN1DER.encodeSet([tsDER]),
            ])
            signerInfoElements.append(ASN1DER.encodeContextSpecific(tagNumber: 1, constructed: true, content: tsAttr))
        }

        let signerInfo = ASN1DER.encodeSequence(signerInfoElements)

        // Deduplicate certificate chain preserving leaf first
        var seen = Set<Data>()
        var uniqueCerts = Data()
        for cert in certificateChainDER where !cert.isEmpty {
            if seen.insert(cert).inserted {
                uniqueCerts.append(cert)
            }
        }

        let encapContentInfo = ASN1DER.encodeSequence([ASN1DER.encodeOID(PKCSOID.data)])

        let signedData = ASN1DER.encodeSequence([
            ASN1DER.encodeInteger(1), // version
            ASN1DER.encodeSet([sha256Alg]), // digestAlgorithms
            encapContentInfo,
            ASN1DER.encodeContextSpecific(tagNumber: 0, constructed: true, content: uniqueCerts),
            ASN1DER.encodeSet([signerInfo]),
        ])

        return ASN1DER.encodeSequence([
            ASN1DER.encodeOID(PKCSOID.signedData),
            ASN1DER.encodeContextSpecific(tagNumber: 0, constructed: true, content: signedData),
        ])
    }

    // MARK: Private Helpers

    private static func trimTrailingDERPadding(_ data: Data) -> Data {
        guard let node = ASN1DER.parse(data) else { return data }
        return data.subdata(in: node.totalRange)
    }

    private static func computeDigest(oid: String, data: Data) -> Data {
        switch oid {
        case PKCSOID.sha1:
            return Data(Insecure.SHA1.hash(data: data))
        case PKCSOID.sha384:
            return Data(SHA384.hash(data: data))
        case PKCSOID.sha512:
            return Data(SHA512.hash(data: data))
        default:
            return Data(SHA256.hash(data: data))
        }
    }

    private static func digestDisplayName(_ oid: String) -> String {
        switch oid {
        case PKCSOID.sha1: return "SHA-1"
        case PKCSOID.sha256: return "SHA-256"
        case PKCSOID.sha384: return "SHA-384"
        case PKCSOID.sha512: return "SHA-512"
        default: return oid
        }
    }

    private static func matchSignerCertificate(
        sidNode: ASN1Node,
        in source: Data,
        candidates: [PDFSignatureCertificateInfo]
    ) -> PDFSignatureCertificateInfo? {
        // Case 1: IssuerAndSerialNumber (SEQUENCE { issuer Name, serialNumber INTEGER })
        if sidNode.tag == ASN1DER.tagSequence, sidNode.children.count >= 2 {
            let targetIssuerDER = sidNode.children[0].rawData(in: source)
            let targetSerialHex = ASN1DER.decodeIntegerHex(sidNode.children[1], in: source)
            for cert in candidates {
                if let parts = X509CertificateParser.extractIssuerAndSerialDER(from: cert.derData),
                   parts.issuerDER == targetIssuerDER,
                   cert.serialHex == targetSerialHex {
                    return cert
                }
            }
            // Fallback match by serial number alone if DN encoding differs slightly
            if let targetSerialHex {
                if let match = candidates.first(where: { $0.serialHex == targetSerialHex && !$0.isCA }) {
                    return match
                }
            }
        }
        // Case 2: SubjectKeyIdentifier ([0] IMPLICIT OCTET STRING)
        if sidNode.tagClass == 2 && sidNode.tagNumber == 0 {
            let targetSKI = sidNode.contentData(in: source)
            for cert in candidates {
                if let parts = X509CertificateParser.extractIssuerAndSerialDER(from: cert.derData),
                   parts.ski == targetSKI {
                    return cert
                }
            }
        }
        return nil
    }

    private static func verifySignature(
        publicKey: SecKey,
        message: Data,
        signature: Data,
        digestOID: String,
        sigAlgOID: String
    ) -> Bool {
        let algCandidates = secKeyAlgorithms(digestOID: digestOID, sigAlgOID: sigAlgOID)
        for alg in algCandidates {
            guard SecKeyIsAlgorithmSupported(publicKey, .verify, alg) else { continue }
            var cfError: Unmanaged<CFError>?
            if SecKeyVerifySignature(publicKey, alg, message as CFData, signature as CFData, &cfError) {
                return true
            }
        }
        return false
    }

    private static func secKeyAlgorithms(digestOID: String, sigAlgOID: String) -> [SecKeyAlgorithm] {
        switch sigAlgOID {
        case PKCSOID.rsaPSS:
            switch digestOID {
            case PKCSOID.sha384: return [.rsaSignatureMessagePSSSHA384]
            case PKCSOID.sha512: return [.rsaSignatureMessagePSSSHA512]
            case PKCSOID.sha1: return [.rsaSignatureMessagePSSSHA1]
            default: return [.rsaSignatureMessagePSSSHA256]
            }
        case PKCSOID.ecdsaWithSHA1:
            return [.ecdsaSignatureMessageX962SHA1]
        case PKCSOID.ecdsaWithSHA256:
            return [.ecdsaSignatureMessageX962SHA256]
        case PKCSOID.ecdsaWithSHA384:
            return [.ecdsaSignatureMessageX962SHA384]
        case PKCSOID.ecdsaWithSHA512:
            return [.ecdsaSignatureMessageX962SHA512]
        case PKCSOID.ecPublicKey:
            switch digestOID {
            case PKCSOID.sha384: return [.ecdsaSignatureMessageX962SHA384]
            case PKCSOID.sha512: return [.ecdsaSignatureMessageX962SHA512]
            case PKCSOID.sha1: return [.ecdsaSignatureMessageX962SHA1]
            default: return [.ecdsaSignatureMessageX962SHA256]
            }
        case PKCSOID.sha1WithRSAEncryption:
            return [.rsaSignatureMessagePKCS1v15SHA1]
        case PKCSOID.sha384WithRSAEncryption:
            return [.rsaSignatureMessagePKCS1v15SHA384]
        case PKCSOID.sha512WithRSAEncryption:
            return [.rsaSignatureMessagePKCS1v15SHA512]
        case PKCSOID.sha256WithRSAEncryption:
            return [.rsaSignatureMessagePKCS1v15SHA256]
        default:
            // rsaEncryption or unknown: choose based on digestOID, try both RSA and ECDSA
            switch digestOID {
            case PKCSOID.sha1:
                return [.rsaSignatureMessagePKCS1v15SHA1, .ecdsaSignatureMessageX962SHA1]
            case PKCSOID.sha384:
                return [.rsaSignatureMessagePKCS1v15SHA384, .ecdsaSignatureMessageX962SHA384, .rsaSignatureMessagePSSSHA384]
            case PKCSOID.sha512:
                return [.rsaSignatureMessagePKCS1v15SHA512, .ecdsaSignatureMessageX962SHA512, .rsaSignatureMessagePSSSHA512]
            default:
                return [.rsaSignatureMessagePKCS1v15SHA256, .ecdsaSignatureMessageX962SHA256, .rsaSignatureMessagePSSSHA256]
            }
        }
    }

    private static func parseAndVerifyTimestampToken(
        unsignedAttrs: ASN1Node,
        in source: Data,
        signatureBytes: Data
    ) -> PDFSignatureTimestampInfo? {
        for attr in unsignedAttrs.children where attr.tag == ASN1DER.tagSequence && attr.children.count >= 2 {
            guard ASN1DER.decodeOID(attr.children[0], in: source) == PKCSOID.timeStampToken,
                  let valSet = attr.children.dropFirst().first,
                  let tokenNode = valSet.children.first else {
                continue
            }
            let tsDER = tokenNode.rawData(in: source)
            guard let ci = ASN1DER.parse(tsDER),
                  ci.children.count >= 2,
                  let sdWrap = ci.child(withContextTag: 0),
                  let sd = sdWrap.children.first,
                  sd.children.count >= 3 else {
                continue
            }
            let encap = sd.children[2]
            guard let eWrap = encap.child(withContextTag: 0),
                  let eOctet = eWrap.children.first,
                  let tstBytes = ASN1DER.decodeOctetString(eOctet, in: tsDER),
                  let tstInfo = ASN1DER.parse(tstBytes),
                  tstInfo.tag == ASN1DER.tagSequence,
                  tstInfo.children.count >= 5 else {
                continue
            }
            // TSTInfo ::= SEQUENCE { version, policy, messageImprint, serialNumber, genTime, ... }
            let msgImprint = tstInfo.children[2]
            let genTimeNode = tstInfo.children[4]
            guard let genTime = ASN1DER.decodeTime(genTimeNode, in: tstBytes) else { continue }

            var hashOID = PKCSOID.sha256
            var imprintMatches = false
            if msgImprint.children.count >= 2 {
                hashOID = msgImprint.children[0].children.first.flatMap { ASN1DER.decodeOID($0, in: tstBytes) } ?? PKCSOID.sha256
                if let expectedHash = ASN1DER.decodeOctetString(msgImprint.children[1], in: tstBytes) {
                    imprintMatches = (computeDigest(oid: hashOID, data: signatureBytes) == expectedHash)
                }
            }

            var tsaName = "Timestamp Authority"
            var tsaSigValid = false
            if let certsWrap = sd.child(withContextTag: 0),
               let firstCert = certsWrap.children.first,
               let parsedTSA = X509CertificateParser.parse(firstCert.rawData(in: tsDER)) {
                tsaName = parsedTSA.displayName
                // Verify TSA CMS signature over tstBytes
                let tsCheck = verify(
                    cmsDER: tsDER,
                    signedBytes: tstBytes,
                    subFilter: "adbe.pkcs7.detached",
                    useBuiltInCCARoots: false
                )
                tsaSigValid = tsCheck.cryptoSignatureValid
            }

            return PDFSignatureTimestampInfo(
                genTime: genTime,
                tsaName: tsaName,
                hashAlgorithm: digestDisplayName(hashOID),
                imprintMatchesSignature: imprintMatches,
                tsaSignatureValid: tsaSigValid
            )
        }
        return nil
    }

    private struct TrustEvaluation: Sendable {
        var trustedByOS: Bool
        var trustedByCCA: Bool
        var trustedByUser: Bool
        var summary: String
    }

    private static func evaluateTrust(
        chain: [PDFSignatureCertificateInfo],
        extraTrustedRoots: [Data],
        useBuiltInCCARoots: Bool,
        verifyDate: Date,
        defaults: UserDefaults
    ) -> TrustEvaluation {
        guard let leaf = chain.first else {
            return TrustEvaluation(trustedByOS: false, trustedByCCA: false, trustedByUser: false, summary: "No signer certificate embedded")
        }

        let secChain = chain.compactMap { SecCertificateCreateWithData(nil, $0.derData as CFData) }
        guard !secChain.isEmpty else {
            return TrustEvaluation(trustedByOS: false, trustedByCCA: false, trustedByUser: false, summary: "Invalid X.509 certificate encoding")
        }

        let policy = SecPolicyCreateBasicX509()

        // 1. OS Trust Store evaluation
        var trustedByOS = false
        var osTrust: SecTrust?
        if SecTrustCreateWithCertificates(secChain as CFArray, policy, &osTrust) == errSecSuccess, let osTrust {
            SecTrustSetVerifyDate(osTrust, verifyDate as CFDate)
            SecTrustSetNetworkFetchAllowed(osTrust, false)
            var err: CFError?
            trustedByOS = SecTrustEvaluateWithError(osTrust, &err)
        }

        // 2. Built-in India CCA Trust Anchors (CCA India 2022 + emSign Root CA - G1)
        var trustedByCCA = false
        if useBuiltInCCARoots {
            let ccaEntries = PDFSignatureTrustStore.builtInCCARoots()
            let ccaSecCerts = ccaEntries.compactMap { SecCertificateCreateWithData(nil, $0.derData as CFData) }
            if !ccaSecCerts.isEmpty {
                var ccaTrust: SecTrust?
                if SecTrustCreateWithCertificates(secChain as CFArray, policy, &ccaTrust) == errSecSuccess, let ccaTrust {
                    SecTrustSetAnchorCertificates(ccaTrust, ccaSecCerts as CFArray)
                    SecTrustSetAnchorCertificatesOnly(ccaTrust, true)
                    SecTrustSetVerifyDate(ccaTrust, verifyDate as CFDate)
                    SecTrustSetNetworkFetchAllowed(ccaTrust, false)
                    var err: CFError?
                    trustedByCCA = SecTrustEvaluateWithError(ccaTrust, &err)
                }
            }
        }

        // 3. User Custom Trusted Roots & Direct Fingerprint Trust (Acrobat-style "Add to Trusted Certificates")
        var trustedByUser = false
        let userEntries = PDFSignatureTrustStore.loadUserTrustedRoots(defaults: defaults)
        var userRootDERs = userEntries.map(\.derData)
        userRootDERs.append(contentsOf: extraTrustedRoots)

        if !userRootDERs.isEmpty {
            let userFingerprints = Set(userEntries.map(\.sha256Fingerprint) + extraTrustedRoots.map {
                SHA256.hash(data: $0).map { String(format: "%02X", $0) }.joined(separator: ":")
            })
            if chain.contains(where: { userFingerprints.contains($0.sha256Fingerprint) }) {
                trustedByUser = true
            } else {
                let userSecCerts = userRootDERs.compactMap { SecCertificateCreateWithData(nil, $0 as CFData) }
                if !userSecCerts.isEmpty {
                    var uTrust: SecTrust?
                    if SecTrustCreateWithCertificates(secChain as CFArray, policy, &uTrust) == errSecSuccess, let uTrust {
                        SecTrustSetAnchorCertificates(uTrust, userSecCerts as CFArray)
                        SecTrustSetAnchorCertificatesOnly(uTrust, true)
                        SecTrustSetVerifyDate(uTrust, verifyDate as CFDate)
                        SecTrustSetNetworkFetchAllowed(uTrust, false)
                        var err: CFError?
                        trustedByUser = SecTrustEvaluateWithError(uTrust, &err)
                    }
                }
            }
        }

        let summary: String
        if trustedByCCA && trustedByOS {
            summary = "Trusted via India CCA PKI & System Trust Store"
        } else if trustedByCCA {
            summary = "Trusted via India CCA Root CA (\(leaf.issuerDisplayName))"
        } else if trustedByOS {
            summary = "Trusted via System Trust Store (\(leaf.issuerDisplayName))"
        } else if trustedByUser {
            summary = "Trusted via your Trusted Certificates list"
        } else {
            summary = "Issuer “\(leaf.issuerDisplayName)” is not yet in your Trusted Certificates"
        }

        return TrustEvaluation(
            trustedByOS: trustedByOS,
            trustedByCCA: trustedByCCA,
            trustedByUser: trustedByUser,
            summary: summary
        )
    }
}
