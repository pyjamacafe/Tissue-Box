import Compression
import CoreGraphics
import CryptoKit
import Foundation
import PDFKit
import zlib

// MARK: - PDF Digital Signature Scanner & Incremental Signer

/// Cross-platform (macOS + iPadOS) PDF low-level digital signature verifier & ISO 32000-1 incremental signer.
nonisolated enum PDFDigitalSignatureEngine {

    /// Reserved binary size for `/Contents <hex>` (16 KB raw DER = 32,768 hex chars — fits full CCA chain + TSA).
    static let reservedSignatureBytes = 16_384
    private static let byteRangePlaceholder = "[0 0000000000 0000000000 0000000000]"

    // MARK: - Public Verification Entry Point

    /// Scans all embedded PDF digital signatures, verifies ByteRange integrity + CMS cryptographic signatures +
    /// certificate chains against OS, built-in India CCA, and user trust stores, and detects unsigned `/FT /Sig` fields.
    static func verifyDocument(
        pdfData: Data,
        extraTrustedRoots: [Data] = [],
        useBuiltInCCARoots: Bool = PDFSignatureTrustStore.isBuiltInCCATrustEnabled,
        defaults: UserDefaults = .standard
    ) -> PDFSignatureVerificationReport {
        guard !pdfData.isEmpty else {
            return PDFSignatureVerificationReport(signatures: [], unsignedFields: [], verifiedAt: Date())
        }

        let rawSignatures = scanRawSignatureDictionaries(in: pdfData)
        let widgetInfo = extractSignatureWidgetsFromPDFKit(pdfData: pdfData)

        var verified: [PDFDigitalSignatureInfo] = []
        verified.reserveCapacity(rawSignatures.count)

        for (index, raw) in rawSignatures.enumerated() {
            let range = raw.byteRange
            let coversValidRange: Bool = {
                guard range.count == 4 else { return false }
                let (o1, l1, o2, l2) = (range[0], range[1], range[2], range[3])
                guard o1 == 0, l1 > 0, o2 > l1, l2 > 0 else { return false }
                guard o1 + l1 <= pdfData.count, o2 <= pdfData.count, o2 + l2 <= pdfData.count else { return false }
                // Ensure gap between range 1 and range 2 is strictly the hex /Contents value (<...>)
                guard pdfData[o1 + l1] == UInt8(ascii: "<"),
                      pdfData[o2 - 1] == UInt8(ascii: ">") else {
                    return false
                }
                return true
            }()

            var coversEntireDoc = false
            var hasSubsequentUpdates = false

            if coversValidRange {
                let (_, _, o2, l2) = (range[0], range[1], range[2], range[3])
                let endOfSigned = o2 + l2
                let trailingData = pdfData[endOfSigned..<pdfData.count]
                let onlyWhitespaceTrailing = trailingData.allSatisfy {
                    $0 == 0x20 || $0 == 0x0A || $0 == 0x0D || $0 == 0x09 || $0 == 0x00
                }
                if onlyWhitespaceTrailing {
                    coversEntireDoc = true
                } else {
                    coversEntireDoc = false
                    hasSubsequentUpdates = true
                }
            }

            let cmsResult: PDFCMSEngine.VerificationResult
            if coversValidRange, let cmsDER = hexStringToData(raw.contentsHex), !cmsDER.isEmpty {
                let (o1, l1, o2, l2) = (range[0], range[1], range[2], range[3])
                cmsResult = verifyCMSSliced(
                    cmsDER: cmsDER,
                    slice1: pdfData[o1..<(o1 + l1)],
                    slice2: pdfData[o2..<(o2 + l2)],
                    subFilter: raw.subFilter,
                    extraTrustedRoots: extraTrustedRoots,
                    useBuiltInCCARoots: useBuiltInCCARoots,
                    defaults: defaults
                )
            } else {
                cmsResult = PDFCMSEngine.VerificationResult(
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
                    trustSummary: coversValidRange ? "Empty or unreadable signature contents" : "Invalid or corrupted /ByteRange"
                )
            }

            // Match visual widget metadata from PDFKit (by matching field name or order)
            let matchedWidget: SignedWidgetMatch? = {
                if let fName = raw.fieldName, !fName.isEmpty,
                   let byName = widgetInfo.signedWidgets.first(where: { $0.fieldName == fName }) {
                    return byName
                }
                if index < widgetInfo.signedWidgets.count {
                    return widgetInfo.signedWidgets[index]
                }
                return nil
            }()

            let resolvedFieldName: String = {
                if let fn = raw.fieldName, !fn.isEmpty { return fn }
                if let mw = matchedWidget?.fieldName, !mw.isEmpty { return mw }
                return "Signature \(index + 1)"
            }()

            let claimedDate = parsePDFDate(raw.dateString)
            let certExpired = cmsResult.signerCertificate?.isExpired(at: Date()) ?? false
            let hasValidTimestamp = cmsResult.timestampInfo?.imprintMatchesSignature == true
                && cmsResult.timestampInfo?.tsaSignatureValid == true
            let certValidAtTimestamp: Bool = {
                guard hasValidTimestamp, let tsDate = cmsResult.timestampInfo?.genTime,
                      let cert = cmsResult.signerCertificate else {
                    return false
                }
                return cert.isValid(at: tsDate)
            }()

            let status: PDFDigitalSignatureStatus
            let statusMsg: String

            if !coversValidRange || !cmsResult.digestMatches || !cmsResult.cryptoSignatureValid {
                status = .invalid
                if !coversValidRange {
                    statusMsg = "Signature ByteRange is malformed or corrupted."
                } else if !cmsResult.digestMatches {
                    statusMsg = "Document contents have been modified or corrupted since this signature was applied."
                } else {
                    statusMsg = "Cryptographic signature verification failed against the embedded certificate."
                }
            } else if hasSubsequentUpdates {
                status = .validModifiedAfterSigning
                let laterSigned = index < rawSignatures.count - 1
                statusMsg = laterSigned
                    ? "Valid at signing time; subsequent incremental update(s) (such as a counter-signature) were appended."
                    : "Valid for its signed revision, but incremental changes were appended after signing."
            } else if certExpired && !certValidAtTimestamp {
                status = .validExpired
                statusMsg = "Document is unmodified and signature math is valid, but the signing certificate has expired."
            } else if cmsResult.isTrustedByOS || cmsResult.isTrustedByCCA || cmsResult.isTrustedByUser {
                status = .validTrusted
                statusMsg = "Document has not been modified since this signature was applied. \(cmsResult.trustSummary)."
            } else {
                status = .validUntrusted
                statusMsg = "Document is unmodified and signature math is valid, but signer identity is not yet trusted. \(cmsResult.trustSummary)."
            }

            verified.append(PDFDigitalSignatureInfo(
                id: "sig-\(index)-\(range.map(String.init).joined(separator: "-"))",
                fieldName: resolvedFieldName,
                pageIndex: matchedWidget?.pageIndex,
                rect: matchedWidget?.rect,
                subFilter: raw.subFilter.isEmpty ? "adbe.pkcs7.detached" : raw.subFilter,
                signerName: raw.name,
                reason: raw.reason,
                location: raw.location,
                contactInfo: raw.contactInfo,
                claimedSigningDate: claimedDate,
                cmsSigningDate: cmsResult.cmsSigningDate,
                byteRange: range,
                coversEntireDocument: coversEntireDoc,
                hasSubsequentUpdates: hasSubsequentUpdates,
                digestAlgorithm: cmsResult.digestAlgorithmName,
                digestMatches: cmsResult.digestMatches,
                cryptoSignatureValid: cmsResult.cryptoSignatureValid,
                isTrustedByOS: cmsResult.isTrustedByOS,
                isTrustedByCCA: cmsResult.isTrustedByCCA,
                isTrustedByUser: cmsResult.isTrustedByUser,
                trustSummary: cmsResult.trustSummary,
                certificate: cmsResult.signerCertificate,
                certificateChain: cmsResult.certificateChain,
                timestampInfo: cmsResult.timestampInfo,
                status: status,
                statusMessage: statusMsg
            ))
        }

        return PDFSignatureVerificationReport(
            signatures: verified,
            unsignedFields: widgetInfo.unsignedFields,
            verifiedAt: Date()
        )
    }

    /// Streams ByteRange digest hashing directly over the two PDF slices without copying the entire PDF into a new `Data` buffer.
    /// Falls back to a contiguous copy only for the rare legacy CMS signature without `signedAttrs` and without `adbe.pkcs7.sha1` `eContent`.
    private static func verifyCMSSliced(
        cmsDER: Data,
        slice1: Data.SubSequence,
        slice2: Data.SubSequence,
        subFilter: String,
        extraTrustedRoots: [Data],
        useBuiltInCCARoots: Bool,
        defaults: UserDefaults
    ) -> PDFCMSEngine.VerificationResult {
        if let streamedMatch = evaluateStreamedCMSDigestIfSupported(
            cmsDER: cmsDER,
            slice1: slice1,
            slice2: slice2,
            subFilter: subFilter
        ) {
            var result = PDFCMSEngine.verify(
                cmsDER: cmsDER,
                signedBytes: Data(),
                subFilter: subFilter,
                extraTrustedRoots: extraTrustedRoots,
                useBuiltInCCARoots: useBuiltInCCARoots,
                defaults: defaults
            )
            result.digestMatches = streamedMatch
            return result
        }

        // Rare legacy fallback: no signedAttrs and not adbe.pkcs7.sha1 (SecKeyVerifySignature requires contiguous message bytes)
        var signedBytes = Data()
        signedBytes.reserveCapacity(slice1.count + slice2.count)
        signedBytes.append(slice1)
        signedBytes.append(slice2)
        return PDFCMSEngine.verify(
            cmsDER: cmsDER,
            signedBytes: signedBytes,
            subFilter: subFilter,
            extraTrustedRoots: extraTrustedRoots,
            useBuiltInCCARoots: useBuiltInCCARoots,
            defaults: defaults
        )
    }

    private static func evaluateStreamedCMSDigestIfSupported(
        cmsDER: Data,
        slice1: Data.SubSequence,
        slice2: Data.SubSequence,
        subFilter: String
    ) -> Bool? {
        guard let rootNode = ASN1DER.parse(cmsDER) else { return nil }
        let trimmedDER = cmsDER.subdata(in: rootNode.totalRange)

        guard let contentInfo = ASN1DER.parse(trimmedDER),
              contentInfo.tag == ASN1DER.tagSequence,
              contentInfo.children.count >= 2,
              ASN1DER.decodeOID(contentInfo.children[0], in: trimmedDER) == PKCSOID.signedData,
              let signedDataWrapper = contentInfo.child(withContextTag: 0),
              let signedData = signedDataWrapper.children.first,
              signedData.tag == ASN1DER.tagSequence,
              signedData.children.count >= 4,
              let signerInfosSet = signedData.children.last(where: { $0.tag == ASN1DER.tagSet }),
              let signerInfo = signerInfosSet.children.first,
              signerInfo.tag == ASN1DER.tagSequence,
              signerInfo.children.count >= 5 else {
            return nil
        }

        let encapNode = signedData.children[2]
        var encapsulatedContent: Data?
        if let eContentWrap = encapNode.child(withContextTag: 0),
           let eContentOctet = eContentWrap.children.first {
            encapsulatedContent = ASN1DER.decodeOctetString(eContentOctet, in: trimmedDER)
        }

        let digestAlgNode = signerInfo.children[2]
        let digestOID = digestAlgNode.children.first.flatMap { ASN1DER.decodeOID($0, in: trimmedDER) } ?? PKCSOID.sha256

        var signedAttrsNode: ASN1Node?
        if signerInfo.children.count > 3,
           signerInfo.children[3].tagClass == 2,
           signerInfo.children[3].tagNumber == 0 {
            signedAttrsNode = signerInfo.children[3]
        }

        if let saNode = signedAttrsNode {
            var attrMessageDigest: Data?
            for attr in saNode.children where attr.tag == ASN1DER.tagSequence && attr.children.count >= 2 {
                let attrOID = ASN1DER.decodeOID(attr.children[0], in: trimmedDER)
                if attrOID == PKCSOID.messageDigest, let firstVal = attr.children[1].children.first {
                    attrMessageDigest = ASN1DER.decodeOctetString(firstVal, in: trimmedDER)
                    break
                }
            }
            guard let attrDigest = attrMessageDigest else {
                return false
            }
            if subFilter == "adbe.pkcs7.sha1", let eContent = encapsulatedContent {
                let pdfSHA1 = computeStreamingDigest(oid: PKCSOID.sha1, slice1: slice1, slice2: slice2)
                let eContentDigest = computeStreamingDigest(oid: digestOID, slice1: eContent[...], slice2: Data()[...])
                return (eContent == pdfSHA1) && (attrDigest == eContentDigest)
            } else {
                let computed = computeStreamingDigest(oid: digestOID, slice1: slice1, slice2: slice2)
                return attrDigest == computed
            }
        } else if subFilter == "adbe.pkcs7.sha1", let eContent = encapsulatedContent {
            let pdfSHA1 = computeStreamingDigest(oid: PKCSOID.sha1, slice1: slice1, slice2: slice2)
            return eContent == pdfSHA1
        }
        return nil
    }

    private static func computeStreamingDigest(
        oid: String,
        slice1: Data.SubSequence,
        slice2: Data.SubSequence
    ) -> Data {
        switch oid {
        case PKCSOID.sha1:
            var h = Insecure.SHA1()
            if !slice1.isEmpty { h.update(data: slice1) }
            if !slice2.isEmpty { h.update(data: slice2) }
            return Data(h.finalize())
        case PKCSOID.sha384:
            var h = SHA384()
            if !slice1.isEmpty { h.update(data: slice1) }
            if !slice2.isEmpty { h.update(data: slice2) }
            return Data(h.finalize())
        case PKCSOID.sha512:
            var h = SHA512()
            if !slice1.isEmpty { h.update(data: slice1) }
            if !slice2.isEmpty { h.update(data: slice2) }
            return Data(h.finalize())
        default:
            var h = SHA256()
            if !slice1.isEmpty { h.update(data: slice1) }
            if !slice2.isEmpty { h.update(data: slice2) }
            return Data(h.finalize())
        }
    }

    // MARK: - Public Incremental Signing Entry Point

    /// Appends a spec-compliant ISO 32000-1 incremental digital signature update to `pdfData`,
    /// preserving all previous bytes and existing signatures intact (supports co-signing).
    ///
    /// `signAttributes` receives the exact DER-encoded `SET OF Attribute` (`signedAttrsDER`)
    /// and returns `(signatureBytes, signatureAlgorithmOID, includeNullParam, certificateChainDER)`.
    static func signPDFIncrementally(
        pdfData: Data,
        certificate: PDFSignatureCertificateInfo,
        certificateChainDER: [Data],
        placement: PDFSignaturePlacement,
        reason: String,
        location: String,
        contactInfo: String,
        subFilter: PDFSignatureSubFilter,
        handwrittenSignature: SavedSignature?,
        signingDate: Date = Date(),
        tsaClient: ((Data) async throws -> Data)? = nil,
        signAttributes: (Data) async throws -> (signatureBytes: Data, sigAlgOID: String, includeNullParam: Bool)
    ) async throws -> Data {
        guard !pdfData.isEmpty else {
            throw PDFDigitalSignatureError.emptyPDF
        }
        if certificate.isEncryptionOnly {
            throw PDFDigitalSignatureError.encryptionOnlyCertificate(certificate.displayName)
        }

        // 1. Parse existing PDF cross-reference structure (handles classic xref AND PDF 1.5+ /XRef streams + /ObjStm)
        let structure = try PDFXRefParser.parse(pdfData)

        let targetPageIndex: Int
        let pdfRect: CGRect
        let isVisible: Bool
        let targetFieldName: String
        var existingFieldObjNum: Int?

        switch placement {
        case .invisible:
            targetPageIndex = 0
            pdfRect = .zero
            isVisible = false
            targetFieldName = makeUniqueFieldName(existingData: pdfData)
        case .visible(let pageIdx, let normRect):
            targetPageIndex = max(0, min(pageIdx, max(0, structure.pageObjectNumbers.count - 1)))
            pdfRect = pdfPageRect(for: normRect, pageIndex: targetPageIndex, pdfData: pdfData)
            isVisible = true
            targetFieldName = makeUniqueFieldName(existingData: pdfData)
        case .existingField(let fieldName, let pageIdx, let normRect):
            targetPageIndex = max(0, min(pageIdx, max(0, structure.pageObjectNumbers.count - 1)))
            pdfRect = pdfPageRect(for: normRect, pageIndex: targetPageIndex, pdfData: pdfData)
            isVisible = pdfRect.width > 1 && pdfRect.height > 1
            targetFieldName = fieldName
            existingFieldObjNum = findExistingSignatureFieldObjectNumber(
                fieldName: fieldName,
                structure: structure,
                pdfData: pdfData
            )
        }

        guard targetPageIndex < structure.pageObjectNumbers.count else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Target page \(targetPageIndex + 1) not found in PDF page tree.")
        }
        let targetPageObjNum = structure.pageObjectNumbers[targetPageIndex]
        guard let targetPageDictStr = structure.readObjectDictionaryString(objNum: targetPageObjNum, in: pdfData) else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Could not read page dictionary for page \(targetPageIndex + 1).")
        }
        guard let rootDictStr = structure.readObjectDictionaryString(objNum: structure.rootObjNum, in: pdfData) else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Could not read PDF /Root catalog dictionary.")
        }

        // 2. Allocate fresh object numbers for the incremental update
        var nextObjNum = max(structure.trailerSize, (structure.maxObjectNumber) + 1)
        func allocObj() -> Int {
            defer { nextObjNum += 1 }
            return nextObjNum
        }

        let sigObjNum = allocObj()
        let apObjNum = isVisible ? allocObj() : nil
        let fontRegularObjNum = isVisible ? allocObj() : nil
        let fontBoldObjNum = isVisible ? allocObj() : nil
        let widgetObjNum = existingFieldObjNum ?? allocObj()

        // Inspect existing /AcroForm (direct dict or indirect ref)
        let existingAcroFormRef = extractIndirectRef(forKey: "AcroForm", in: rootDictStr)
        let acroFormObjNum = existingAcroFormRef?.objNum ?? allocObj()
        let existingAcroFormDictStr: String? = {
            if let ref = existingAcroFormRef {
                return structure.readObjectDictionaryString(objNum: ref.objNum, in: pdfData)
            }
            return extractInlineDictionary(forKey: "AcroForm", in: rootDictStr)
        }()

        // 3. Build incremental update bytes preserving every byte of original `pdfData`
        var out = pdfData
        if out.last != UInt8(ascii: "\n") {
            out.append(UInt8(ascii: "\n"))
        }

        var writtenOffsets: [(objNum: Int, offset: Int)] = []

        func appendObject(_ objNum: Int, body: Data) {
            let off = out.count
            writtenOffsets.append((objNum, off))
            out.append(Data("\(objNum) 0 obj\n".utf8))
            out.append(body)
            if out.last != UInt8(ascii: "\n") {
                out.append(UInt8(ascii: "\n"))
            }
            out.append(Data("endobj\n".utf8))
        }

        // 3a. Signature value dictionary (/Type /Sig)
        let pdfDateStr = formatPDFDate(signingDate)
        let hexZeros = String(repeating: "0", count: reservedSignatureBytes * 2)
        var sigDictLines: [String] = [
            "<<",
            "/Type /Sig",
            "/Filter /Adobe.PPKLite",
            "/SubFilter /\(subFilter.rawValue)",
            "/ByteRange \(byteRangePlaceholder)",
            "/Contents <\(hexZeros)>",
            "/Name \(encodePDFString(certificate.displayName))",
            "/M \(encodePDFString(pdfDateStr))",
        ]
        if !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            sigDictLines.append("/Reason \(encodePDFString(reason))")
        }
        if !location.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            sigDictLines.append("/Location \(encodePDFString(location))")
        }
        if !contactInfo.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            sigDictLines.append("/ContactInfo \(encodePDFString(contactInfo))")
        }
        sigDictLines.append(">>")
        let sigDictString = sigDictLines.joined(separator: "\n")
        let sigObjStartOffset = out.count
        appendObject(sigObjNum, body: Data(sigDictString.utf8))
        let sigObjEndOffset = out.count

        // 3b. Standard Fonts & Visible Appearance Form XObject (if visible)
        if let apObjNum, let fontRegularObjNum, let fontBoldObjNum {
            appendObject(fontRegularObjNum, body: Data("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".utf8))
            appendObject(fontBoldObjNum, body: Data("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>".utf8))

            let apStreamData = buildVisibleAppearanceStream(
                rect: pdfRect,
                certificate: certificate,
                signingDate: signingDate,
                reason: reason,
                location: location,
                handwrittenSignature: handwrittenSignature
            )
            let wStr = formatPDFNumber(pdfRect.width)
            let hStr = formatPDFNumber(pdfRect.height)
            var apObj = Data()
            apObj.append(Data("<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 \(wStr) \(hStr)] /Resources << /Font << /F1 \(fontRegularObjNum) 0 R /F2 \(fontBoldObjNum) 0 R >> >> /Length \(apStreamData.count) >>\nstream\n".utf8))
            apObj.append(apStreamData)
            apObj.append(Data("\nendstream".utf8))
            appendObject(apObjNum, body: apObj)
        }

        // 3c. Signature Field / Widget Annotation (/FT /Sig)
        let rectArrayStr = "[\(formatPDFNumber(pdfRect.minX)) \(formatPDFNumber(pdfRect.minY)) \(formatPDFNumber(pdfRect.maxX)) \(formatPDFNumber(pdfRect.maxY))]"
        var widgetDictParts: [String] = [
            "/Type /Annot",
            "/Subtype /Widget",
            "/FT /Sig",
            "/T \(encodePDFString(targetFieldName))",
            "/V \(sigObjNum) 0 R",
            "/P \(targetPageObjNum) 0 R",
            "/Rect \(rectArrayStr)",
            "/F 132",
        ]
        if let apObjNum {
            widgetDictParts.append("/AP << /N \(apObjNum) 0 R >>")
        }
        appendObject(widgetObjNum, body: Data("<< \(widgetDictParts.joined(separator: " ")) >>".utf8))

        // 3d. Updated Target Page object (only needs /Annots update if new widget isn't already listed)
        let widgetRefStr = "\(widgetObjNum) 0 R"
        let updatedPageDict = appendReferenceToDictionaryArray(
            dictString: targetPageDictStr,
            key: "Annots",
            refToAdd: widgetRefStr,
            structure: structure,
            pdfData: pdfData
        )
        appendObject(targetPageObjNum, body: Data(updatedPageDict.utf8))

        // 3e. Updated /AcroForm dictionary (preserves existing /Fields & sets /SigFlags 3)
        let baseAcroForm = existingAcroFormDictStr ?? "<< /Fields [] >>"
        var updatedAcroForm = appendReferenceToDictionaryArray(
            dictString: baseAcroForm,
            key: "Fields",
            refToAdd: widgetRefStr,
            structure: structure,
            pdfData: pdfData
        )
        updatedAcroForm = replaceOrInsertDictionaryEntry(in: updatedAcroForm, key: "SigFlags", value: "3")
        appendObject(acroFormObjNum, body: Data(updatedAcroForm.utf8))

        // 3f. Updated /Root Catalog (pointing /AcroForm to updated acroFormObjNum)
        let updatedRootDict = replaceOrInsertDictionaryEntry(
            in: rootDictStr,
            key: "AcroForm",
            value: "\(acroFormObjNum) 0 R"
        )
        appendObject(structure.rootObjNum, body: Data(updatedRootDict.utf8))

        // 4. Write matching incremental cross-reference section (classic xref OR PDF 1.5+ /XRef stream)
        let newXRefOffset = out.count
        let finalSize: Int

        if structure.isXRefStream {
            let xrefObjNum = allocObj()
            finalSize = nextObjNum
            writtenOffsets.append((xrefObjNum, newXRefOffset))
            writtenOffsets.sort { $0.objNum < $1.objNum }

            let xrefStreamObject = buildIncrementalXRefStreamObject(
                xrefObjNum: xrefObjNum,
                entries: writtenOffsets,
                size: finalSize,
                rootObjNum: structure.rootObjNum,
                prevXRefOffset: structure.lastXRefOffset,
                infoRef: structure.infoRefString,
                idArray: structure.idArrayString
            )
            out.append(xrefStreamObject)
            out.append(Data("startxref\n\(newXRefOffset)\n%%EOF\n".utf8))
        } else {
            finalSize = nextObjNum
            writtenOffsets.sort { $0.objNum < $1.objNum }
            var xrefText = "xref\n"
            for entry in writtenOffsets {
                xrefText += "\(entry.objNum) 1\n"
                xrefText += String(format: "%010d 00000 n \n", entry.offset)
            }
            var trailerParts: [String] = [
                "/Size \(finalSize)",
                "/Root \(structure.rootObjNum) 0 R",
                "/Prev \(structure.lastXRefOffset)",
            ]
            if let infoRef = structure.infoRefString {
                trailerParts.append("/Info \(infoRef)")
            }
            if let idArr = structure.idArrayString {
                trailerParts.append("/ID \(idArr)")
            }
            xrefText += "trailer\n<< \(trailerParts.joined(separator: " ")) >>\n"
            xrefText += "startxref\n\(newXRefOffset)\n%%EOF\n"
            out.append(Data(xrefText.utf8))
        }

        // 5. Locate exact /ByteRange placeholder & /Contents <000...> positions inside our newly written signature object
        let placeholderBytes = Data(byteRangePlaceholder.utf8)
        guard let brRange = out.range(of: placeholderBytes, options: [], in: sigObjStartOffset..<sigObjEndOffset) else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Could not locate /ByteRange placeholder.")
        }
        let contentsMarker = Data("/Contents <".utf8)
        guard let contentsMarkerRange = out.range(of: contentsMarker, options: [], in: sigObjStartOffset..<sigObjEndOffset) else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Could not locate /Contents placeholder.")
        }
        let openAngleIndex = contentsMarkerRange.upperBound - 1 // index of '<'
        let closeAngleIndex = openAngleIndex + 1 + (reservedSignatureBytes * 2) // index of '>'
        guard closeAngleIndex < out.count,
              out[openAngleIndex] == UInt8(ascii: "<"),
              out[closeAngleIndex] == UInt8(ascii: ">") else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Signature /Contents slot misaligned.")
        }

        let part1Offset = 0
        let part1Length = openAngleIndex
        let part2Offset = closeAngleIndex + 1
        let part2Length = out.count - part2Offset

        let actualByteRangeStr = "[\(part1Offset) \(part1Length) \(part2Offset) \(part2Length)]"
        guard actualByteRangeStr.count <= placeholderBytes.count else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Computed /ByteRange exceeds placeholder width.")
        }
        let paddedByteRange = actualByteRangeStr + String(repeating: " ", count: placeholderBytes.count - actualByteRangeStr.count)
        out.replaceSubrange(brRange, with: Data(paddedByteRange.utf8))

        // 6. Compute SHA-256 over the two covered byte ranges (excluding <hex>)
        var hasher = SHA256()
        hasher.update(data: out[part1Offset..<(part1Offset + part1Length)])
        hasher.update(data: out[part2Offset..<(part2Offset + part2Length)])
        let documentDigest = Data(hasher.finalize())

        // 7. Build CMS SignedAttributes & obtain cryptographic signature from DSC token / Keychain / PFX
        let signedAttrsDER = PDFCMSEngine.buildSignedAttributesDER(
            documentDigestSHA256: documentDigest,
            signerCertDER: certificate.derData,
            signingTime: signingDate,
            includeESSCertIDv2: subFilter == .cadesDetached || true
        )

        let (signatureBytes, sigAlgOID, includeNullParam) = try await signAttributes(signedAttrsDER)

        // 8. Optional RFC 3161 TSA Timestamp (only hashes signatureBytes; zero PDF bytes leave device)
        var tsaTokenDER: Data?
        if let tsaClient {
            tsaTokenDER = try await tsaClient(signatureBytes)
        }

        // 9. Assemble complete CMS ContentInfo(SignedData) DER and patch into /Contents <...>
        let cmsDER = try PDFCMSEngine.assembleSignedDataDER(
            signedAttrsDER: signedAttrsDER,
            signatureBytes: signatureBytes,
            signatureAlgorithmOID: sigAlgOID,
            includeNullSigParam: includeNullParam,
            certificateChainDER: certificateChainDER.isEmpty ? [certificate.derData] : certificateChainDER,
            timestampTokenDER: tsaTokenDER
        )

        guard cmsDER.count <= reservedSignatureBytes else {
            throw PDFDigitalSignatureError.signatureTooLarge(cmsDER.count, reservedSignatureBytes)
        }

        let hexString = cmsDER.map { String(format: "%02X", $0) }.joined()
        let paddedHex = hexString + String(repeating: "0", count: (reservedSignatureBytes * 2) - hexString.count)
        let hexSlotRange = (openAngleIndex + 1)..<closeAngleIndex
        out.replaceSubrange(hexSlotRange, with: Data(paddedHex.utf8))

        return out
    }

    // MARK: - Visible Appearance Stream Builder

    private static func buildVisibleAppearanceStream(
        rect: CGRect,
        certificate: PDFSignatureCertificateInfo,
        signingDate: Date,
        reason: String,
        location: String,
        handwrittenSignature: SavedSignature?
    ) -> Data {
        let w = max(rect.width, 60)
        let h = max(rect.height, 28)
        let pad: CGFloat = min(6, h * 0.12)

        let df = DateFormatter()
        df.locale = Locale(identifier: "en_US_POSIX")
        df.dateFormat = "yyyy-MM-dd HH:mm:ss xxx"
        let formattedDate = df.string(from: signingDate)

        var ops: [String] = []
        ops.append("q")

        // Subtle crisp translucent-look white background card & thin slate border
        ops.append("0.985 0.992 1.0 rg")
        ops.append("0 0 \(formatPDFNumber(w)) \(formatPDFNumber(h)) re f")
        ops.append("0.18 0.45 0.78 RG 0.75 w")
        ops.append("0.5 0.5 \(formatPDFNumber(w - 1)) \(formatPDFNumber(h - 1)) re S")

        // Left accent stripe (verified blue/green)
        ops.append("0.11 0.56 0.34 rg")
        ops.append("0 0 3 \(formatPDFNumber(h)) re f")

        let hasHandwritten = handwrittenSignature != nil && !(handwrittenSignature?.strokes.isEmpty ?? true)
        let leftColWidth: CGFloat = hasHandwritten ? w * 0.42 : 0
        let textOriginX: CGFloat = hasHandwritten ? (leftColWidth + pad) : (pad + 4)
        let textAvailW: CGFloat = max(40, w - textOriginX - pad)

        // Optional handwritten SavedSignature strokes on left half
        if let sig = handwrittenSignature, !sig.strokes.isEmpty {
            let boxX = pad + 4
            let boxY = pad
            let boxW = max(20, leftColWidth - boxX - 4)
            let boxH = max(14, h - pad * 2)
            let sigNormH = 1.0 / max(sig.aspectRatio, 0.25)
            let sc = min(boxW / 1.0, boxH / sigNormH)
            let drawW = sc
            let drawH = sigNormH * sc
            let ox = boxX + (boxW - drawW) * 0.5
            let oy = boxY + (boxH - drawH) * 0.5

            ops.append("q 0.08 0.12 0.24 RG 1.1 w 1 J 1 j")
            for stroke in sig.strokes where !stroke.isEmpty {
                let p0 = stroke[0]
                let x0 = ox + p0.x * sc
                let y0 = oy + drawH - p0.y * sc
                ops.append("\(formatPDFNumber(x0)) \(formatPDFNumber(y0)) m")
                for pt in stroke.dropFirst() {
                    let x = ox + pt.x * sc
                    let y = oy + drawH - pt.y * sc
                    ops.append("\(formatPDFNumber(x)) \(formatPDFNumber(y)) l")
                }
                ops.append("S")
            }
            ops.append("Q")

            // Vertical divider between handwritten signature and digital details
            ops.append("0.82 0.85 0.90 RG 0.5 w")
            ops.append("\(formatPDFNumber(leftColWidth)) \(formatPDFNumber(pad)) m \(formatPDFNumber(leftColWidth)) \(formatPDFNumber(h - pad)) l S")
        }

        // Digital signature certificate details text
        var detailLines: [(text: String, bold: Bool)] = []
        detailLines.append((certificate.displayName, true))
        detailLines.append(("Digitally signed by \(certificate.displayName)", false))
        if !certificate.subjectOrg.isEmpty {
            detailLines.append(("Org: \(certificate.subjectOrg)", false))
        }
        detailLines.append(("Date: \(formattedDate)", false))
        let trimmedReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedReason.isEmpty {
            detailLines.append(("Reason: \(trimmedReason)", false))
        }
        let trimmedLocation = location.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedLocation.isEmpty {
            detailLines.append(("Location: \(trimmedLocation)", false))
        }

        let maxLines = detailLines.count
        let availH = max(14, h - pad * 2)
        let titleFontSize = min(max(availH / CGFloat(maxLines + 1) * 1.12, 5.5), 11.5)
        let bodyFontSize = min(max(titleFontSize * 0.74, 4.5), 8.2)
        let lineStep = min(availH / CGFloat(max(maxLines, 1)), bodyFontSize * 1.32)

        var cursorY = h - pad - titleFontSize
        for (i, item) in detailLines.enumerated() {
            let fontSize = i == 0 ? titleFontSize : bodyFontSize
            let fontName = item.bold ? "/F2" : "/F1"
            let maxChars = max(12, Int(textAvailW / (fontSize * 0.54)))
            let clipped = item.text.count > maxChars
                ? String(item.text.prefix(maxChars - 1)) + "..."
                : item.text
            let safe = sanitizeWinAnsi(clipped)

            ops.append("BT")
            ops.append(i == 0 ? "0.06 0.11 0.20 rg" : "0.24 0.28 0.34 rg")
            ops.append("\(fontName) \(formatPDFNumber(fontSize)) Tf")
            ops.append("\(formatPDFNumber(textOriginX)) \(formatPDFNumber(max(pad * 0.5, cursorY))) Td")
            ops.append("\(encodePDFString(safe)) Tj")
            ops.append("ET")

            cursorY -= (i == 0 ? titleFontSize * 1.15 : lineStep)
            if cursorY < pad * 0.4 { break }
        }

        ops.append("Q")
        return Data(ops.joined(separator: "\n").utf8)
    }

    // MARK: - Raw PDF Signature Dictionary Scanner

    private struct RawPDFSignature: Sendable {
        var byteRange: [Int]
        var contentsHex: String
        var subFilter: String
        var name: String
        var reason: String
        var location: String
        var contactInfo: String
        var dateString: String
        var fieldName: String?
    }

    private static func scanRawSignatureDictionaries(in pdfData: Data) -> [RawPDFSignature] {
        let marker = Data("/ByteRange".utf8)
        var results: [RawPDFSignature] = []
        var searchStart = 0

        while searchStart < pdfData.count,
              let foundRange = pdfData.range(of: marker, options: [], in: searchStart..<pdfData.count) {
            searchStart = foundRange.upperBound

            // Expand backward to find the enclosing `<<` dictionary start
            let backLimit = max(0, foundRange.lowerBound - 4096)
            guard let dictStart = findEnclosingDictStart(in: pdfData, before: foundRange.lowerBound, limit: backLimit) else {
                continue
            }
            // Expand forward to find the matching `>>` dictionary end (signature /Contents can be up to 128 KB hex)
            let forwardLimit = min(pdfData.count, foundRange.upperBound + 262_144)
            guard let dictEnd = findMatchingDictEnd(in: pdfData, from: dictStart, limit: forwardLimit) else {
                continue
            }

            let dictData = pdfData[dictStart..<dictEnd]
            guard let dictStr = String(data: dictData, encoding: .isoLatin1) else { continue }

            // Extract /ByteRange [a b c d]
            guard let br = parseByteRangeArray(in: dictStr), br.count == 4 else { continue }

            // Extract /Contents <hex>
            guard let contentsHex = extractHexValue(forKey: "Contents", in: dictStr), !contentsHex.isEmpty else {
                continue
            }

            // Deduplicate if same ByteRange already collected
            if results.contains(where: { $0.byteRange == br }) {
                continue
            }

            let subFilter = extractNameValue(forKey: "SubFilter", in: dictStr) ?? ""
            let name = extractPDFStringValue(forKey: "Name", in: dictStr) ?? ""
            let reason = extractPDFStringValue(forKey: "Reason", in: dictStr) ?? ""
            let location = extractPDFStringValue(forKey: "Location", in: dictStr) ?? ""
            let contact = extractPDFStringValue(forKey: "ContactInfo", in: dictStr) ?? ""
            let dateStr = extractPDFStringValue(forKey: "M", in: dictStr) ?? ""
            let inlineT = extractPDFStringValue(forKey: "T", in: dictStr)

            results.append(RawPDFSignature(
                byteRange: br,
                contentsHex: contentsHex,
                subFilter: subFilter,
                name: name,
                reason: reason,
                location: location,
                contactInfo: contact,
                dateString: dateStr,
                fieldName: inlineT
            ))

            searchStart = dictEnd
        }

        // Order chronologically by signing position in the file (ByteRange[2] + ByteRange[3])
        results.sort { ($0.byteRange[2] + $0.byteRange[3]) < ($1.byteRange[2] + $1.byteRange[3]) }
        return results
    }

    private struct SignedWidgetMatch: Sendable {
        var fieldName: String
        var pageIndex: Int
        var rect: PDFNormalizedRect?
    }

    private static func extractSignatureWidgetsFromPDFKit(
        pdfData: Data
    ) -> (signedWidgets: [SignedWidgetMatch], unsignedFields: [PDFUnsignedSignatureField]) {
        PDFCanvasCache.withSharedMetadataDocument(for: pdfData) { doc -> (signedWidgets: [SignedWidgetMatch], unsignedFields: [PDFUnsignedSignatureField]) in
            guard !doc.isLocked else { return ([], []) }
            var signed: [SignedWidgetMatch] = []
            var unsigned: [PDFUnsignedSignatureField] = []

            for pageIdx in 0..<doc.pageCount {
                guard let page = doc.page(at: pageIdx) else { continue }
                for (annotIdx, annot) in page.annotations.enumerated() {
                    guard annot.type == "Widget" || annot.type == PDFAnnotationSubtype.widget.rawValue else { continue }
                    let rawFT = annot.widgetFieldType.rawValue.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
                    guard rawFT == "Sig" else { continue }

                    let fieldName = (annot.fieldName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    let resolvedName = fieldName.isEmpty ? "Signature_\(pageIdx + 1)_\(annotIdx + 1)" : fieldName
                    let normRect = normalizedRect(for: annot.bounds, on: page)

                    let kv = annot.annotationKeyValues
                    let hasValue = kv[PDFAnnotationKey.widgetValue] != nil || kv[PDFAnnotationKey(rawValue: "/V")] != nil

                    if hasValue {
                        signed.append(SignedWidgetMatch(fieldName: resolvedName, pageIndex: pageIdx, rect: normRect))
                    } else if let normRect {
                        unsigned.append(PDFUnsignedSignatureField(fieldName: resolvedName, pageIndex: pageIdx, rect: normRect))
                    }
                }
            }
            return (signed, unsigned)
        } ?? ([], [])
    }

    /// Resolves an existing `/FT /Sig` field object number by walking `/Root -> /AcroForm -> /Fields` (and `/Kids`)
    /// first, avoiding O(N) full-object scans across the PDF; falls back to full scan only if `/AcroForm` is absent.
    private static func findExistingSignatureFieldObjectNumber(
        fieldName: String,
        structure: PDFXRefStructure,
        pdfData: Data
    ) -> Int? {
        if let rootDict = structure.readObjectDictionaryString(objNum: structure.rootObjNum, in: pdfData) {
            let acroFormDict: String? = {
                if let ref = extractIndirectRef(forKey: "AcroForm", in: rootDict) {
                    return structure.readObjectDictionaryString(objNum: ref.objNum, in: pdfData)
                }
                return extractInlineDictionary(forKey: "AcroForm", in: rootDict)
            }()

            if let acroFormDict {
                let fieldRefs = extractDictionaryRefArray(forKey: "Fields", in: acroFormDict, structure: structure, pdfData: pdfData)
                var visited = Set<Int>()
                var queue: [(objNum: Int, inheritedSigFT: Bool, parentName: String?)] = fieldRefs.map { ($0, false, nil) }

                while !queue.isEmpty {
                    let current = queue.removeFirst()
                    guard visited.insert(current.objNum).inserted,
                          let dict = structure.readObjectDictionaryString(objNum: current.objNum, in: pdfData) else {
                        continue
                    }
                    let isSigFT = current.inheritedSigFT || dict.contains("/FT /Sig") || dict.contains("/FT/Sig")
                    let localT = extractPDFStringValue(forKey: "T", in: dict)
                    let fullT: String? = {
                        guard let localT, !localT.isEmpty else { return current.parentName }
                        if let p = current.parentName, !p.isEmpty { return "\(p).\(localT)" }
                        return localT
                    }()

                    if isSigFT && (localT == fieldName || fullT == fieldName) {
                        return current.objNum
                    }

                    let kidRefs = extractDictionaryRefArray(forKey: "Kids", in: dict, structure: structure, pdfData: pdfData)
                    for kid in kidRefs {
                        queue.append((kid, isSigFT, fullT))
                    }
                }
            }
        }

        // Fallback: full object scan only if `/AcroForm` tree was missing or non-standard
        for objNum in structure.objectLocations.keys.sorted() {
            guard let dict = structure.readObjectDictionaryString(objNum: objNum, in: pdfData) else { continue }
            if dict.contains("/FT /Sig") || dict.contains("/FT/Sig") {
                if extractPDFStringValue(forKey: "T", in: dict) == fieldName {
                    return objNum
                }
            }
        }
        return nil
    }

    private static func extractDictionaryRefArray(
        forKey key: String,
        in dictString: String,
        structure: PDFXRefStructure,
        pdfData: Data
    ) -> [Int] {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictString) else { return [] }
        let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("[") && trimmed.hasSuffix("]") {
            return PDFXRefParser.parseAllRefObjNums(in: trimmed)
        }
        if let ref = parseSingleIndirectRef(trimmed),
           let objBody = structure.readObjectRawString(objNum: ref.objNum, in: pdfData),
           let openIdx = objBody.firstIndex(of: "["),
           let closeIdx = objBody.lastIndex(of: "]") {
            return PDFXRefParser.parseAllRefObjNums(in: String(objBody[openIdx...closeIdx]))
        }
        return []
    }

    // MARK: - Coordinate Conversion (Normalized Top-Left <-> PDF Page Space)

    private static func pdfPageRect(for norm: PDFNormalizedRect, pageIndex: Int, pdfData: Data) -> CGRect {
        let fallbackRect = CGRect(x: 36, y: 36, width: 200, height: 72)
        return PDFCanvasCache.withSharedMetadataDocument(for: pdfData) { doc -> CGRect in
            guard let page = doc.page(at: pageIndex) else { return fallbackRect }
            let crop = page.bounds(for: .cropBox)
            let box = (!crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0)
                ? crop
                : page.bounds(for: .mediaBox)
            let rot = ((page.rotation % 360) + 360) % 360
            let displayW = (rot == 90 || rot == 270) ? box.height : box.width
            let displayH = (rot == 90 || rot == 270) ? box.width : box.height

            // Convert top-left normalized [0...1] -> bottom-left display box
            let dispMinX = CGFloat(norm.x) * displayW
            let dispMaxY = displayH - CGFloat(norm.y) * displayH
            let dispW = max(CGFloat(norm.width) * displayW, 48)
            let dispH = max(CGFloat(norm.height) * displayH, 24)
            let dispRect = CGRect(x: dispMinX, y: max(0, dispMaxY - dispH), width: dispW, height: dispH)

            // Invert `page.transform(for: .cropBox)` to map back to unrotated PDF page space
            let inv = page.transform(for: .cropBox).inverted()
            return dispRect.applying(inv).standardized
        } ?? fallbackRect
    }

    private static func normalizedRect(for annotBounds: CGRect, on page: PDFPage) -> PDFNormalizedRect? {
        guard !annotBounds.isNull, !annotBounds.isEmpty,
              annotBounds.width > 0.5, annotBounds.height > 0.5 else {
            return nil
        }
        let crop = page.bounds(for: .cropBox)
        let box = (!crop.isNull && !crop.isEmpty && crop.width > 0 && crop.height > 0)
            ? crop
            : page.bounds(for: .mediaBox)
        let rot = ((page.rotation % 360) + 360) % 360
        let displayW = (rot == 90 || rot == 270) ? box.height : box.width
        let displayH = (rot == 90 || rot == 270) ? box.width : box.height
        guard displayW > 1, displayH > 1 else { return nil }

        let transformed = annotBounds.applying(page.transform(for: .cropBox)).standardized
        let nx = min(max(Double(transformed.minX / displayW), 0), 1)
        let ny = min(max(Double((displayH - transformed.maxY) / displayH), 0), 1)
        let nw = min(max(Double(transformed.width / displayW), 0), 1 - nx)
        let nh = min(max(Double(transformed.height / displayH), 0), 1 - ny)
        guard nw > 0.0005, nh > 0.0005 else { return nil }
        return PDFNormalizedRect(x: nx, y: ny, width: nw, height: nh)
    }

    // MARK: - Incremental XRef Stream Builder (ISO 32000-1 §7.5.8)

    private static func buildIncrementalXRefStreamObject(
        xrefObjNum: Int,
        entries: [(objNum: Int, offset: Int)],
        size: Int,
        rootObjNum: Int,
        prevXRefOffset: Int,
        infoRef: String?,
        idArray: String?
    ) -> Data {
        // /W [1 4 2]: 1-byte type (1), 4-byte big-endian offset, 2-byte generation (0)
        var indexTokens: [String] = []
        var streamBytes = Data()
        streamBytes.reserveCapacity(entries.count * 7)

        for entry in entries {
            indexTokens.append("\(entry.objNum) 1")
            streamBytes.append(0x01)
            let off = UInt32(entry.offset)
            streamBytes.append(UInt8((off >> 24) & 0xFF))
            streamBytes.append(UInt8((off >> 16) & 0xFF))
            streamBytes.append(UInt8((off >> 8) & 0xFF))
            streamBytes.append(UInt8(off & 0xFF))
            streamBytes.append(0x00)
            streamBytes.append(0x00)
        }

        var dictParts: [String] = [
            "/Type /XRef",
            "/Size \(size)",
            "/W [1 4 2]",
            "/Index [\(indexTokens.joined(separator: " "))]",
            "/Root \(rootObjNum) 0 R",
            "/Prev \(prevXRefOffset)",
            "/Length \(streamBytes.count)",
        ]
        if let infoRef {
            dictParts.append("/Info \(infoRef)")
        }
        if let idArray {
            dictParts.append("/ID \(idArray)")
        }

        var out = Data()
        out.append(Data("\(xrefObjNum) 0 obj\n<< \(dictParts.joined(separator: " ")) >>\nstream\n".utf8))
        out.append(streamBytes)
        out.append(Data("\nendstream\nendobj\n".utf8))
        return out
    }

    // MARK: - PDF Dictionary Editing Helpers

    private static func appendReferenceToDictionaryArray(
        dictString: String,
        key: String,
        refToAdd: String,
        structure: PDFXRefStructure,
        pdfData: Data
    ) -> String {
        // Case 1: Inline array `/Key [ ... ]`
        if let (valRange, rawVal) = findDictionaryEntryValue(key: key, in: dictString) {
            let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.hasPrefix("[") && trimmed.hasSuffix("]") {
                let inner = String(trimmed.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
                if inner.contains(refToAdd) {
                    return dictString
                }
                let updated = inner.isEmpty ? "[\(refToAdd)]" : "[\(inner) \(refToAdd)]"
                var copy = dictString
                copy.replaceSubrange(valRange, with: updated)
                return copy
            }
            // Case 2: Indirect array ref `/Key 12 0 R` -> resolve entries and inline
            if let ref = parseSingleIndirectRef(trimmed),
               let objBody = structure.readObjectRawString(objNum: ref.objNum, in: pdfData),
               let openIdx = objBody.firstIndex(of: "["),
               let closeIdx = objBody.lastIndex(of: "]") {
                let inner = String(objBody[objBody.index(after: openIdx)..<closeIdx])
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let updated = inner.contains(refToAdd)
                    ? "[\(inner)]"
                    : (inner.isEmpty ? "[\(refToAdd)]" : "[\(inner) \(refToAdd)]")
                var copy = dictString
                copy.replaceSubrange(valRange, with: updated)
                return copy
            }
        }
        return replaceOrInsertDictionaryEntry(in: dictString, key: key, value: "[\(refToAdd)]")
    }

    private static func replaceOrInsertDictionaryEntry(in dictString: String, key: String, value: String) -> String {
        if let (valRange, _) = findDictionaryEntryValue(key: key, in: dictString) {
            var copy = dictString
            copy.replaceSubrange(valRange, with: value)
            return copy
        }
        guard let closeRange = dictString.range(of: ">>", options: .backwards) else {
            return dictString
        }
        var copy = dictString
        copy.insert(contentsOf: " /\(key) \(value) ", at: closeRange.lowerBound)
        return copy
    }

    /// Finds the top-level value range for `/key` inside a PDF `<< ... >>` dictionary string.
    private static func findDictionaryEntryValue(key: String, in dictString: String) -> (Range<String.Index>, String)? {
        guard let outerOpen = dictString.range(of: "<<") else { return nil }
        var i = outerOpen.upperBound
        let end = dictString.endIndex
        var dictDepth = 1
        var arrayDepth = 0

        func skipWS() {
            while i < end && isPDFWhitespace(dictString[i]) {
                i = dictString.index(after: i)
            }
        }

        func readTokenRange() -> Range<String.Index>? {
            skipWS()
            guard i < end else { return nil }
            let start = i
            let ch = dictString[i]

            if ch == "(" {
                // Literal string with balanced parentheses & backslash escapes
                var depth = 0
                while i < end {
                    let c = dictString[i]
                    if c == "\\" {
                        i = dictString.index(after: i)
                        if i < end { i = dictString.index(after: i) }
                        continue
                    }
                    if c == "(" { depth += 1 }
                    else if c == ")" {
                        depth -= 1
                        i = dictString.index(after: i)
                        if depth == 0 { break }
                        continue
                    }
                    i = dictString.index(after: i)
                }
                return start..<i
            }

            if ch == "<" {
                let next = dictString.index(after: i)
                if next < end && dictString[next] == "<" {
                    // Nested dictionary `<< ... >>`
                    var d = 0
                    while i < end {
                        let n = dictString.index(after: i)
                        if dictString[i] == "<", n < end, dictString[n] == "<" {
                            d += 1
                            i = dictString.index(after: n)
                        } else if dictString[i] == ">", n < end, dictString[n] == ">" {
                            d -= 1
                            i = dictString.index(after: n)
                            if d == 0 { break }
                        } else if dictString[i] == "(" {
                            _ = readTokenRange()
                        } else {
                            i = n
                        }
                    }
                    return start..<i
                } else {
                    // Hex string `<...>`
                    while i < end {
                        let c = dictString[i]
                        i = dictString.index(after: i)
                        if c == ">" { break }
                    }
                    return start..<i
                }
            }

            if ch == "[" {
                var d = 0
                while i < end {
                    let c = dictString[i]
                    if c == "[" { d += 1; i = dictString.index(after: i) }
                    else if c == "]" {
                        d -= 1
                        i = dictString.index(after: i)
                        if d == 0 { break }
                    } else if c == "(" {
                        _ = readTokenRange()
                    } else {
                        i = dictString.index(after: i)
                    }
                }
                return start..<i
            }

            // Regular token or name
            if ch == "/" {
                i = dictString.index(after: i)
            }
            while i < end && !isPDFDelimiterOrWhitespace(dictString[i]) {
                i = dictString.index(after: i)
            }
            return start..<i
        }

        while i < end && dictDepth > 0 {
            skipWS()
            guard i < end else { break }
            let next = dictString.index(after: i)
            if dictString[i] == ">", next < end, dictString[next] == ">" {
                dictDepth -= 1
                break
            }
            if dictString[i] == "%"{
                while i < end && dictString[i] != "\n" && dictString[i] != "\r" {
                    i = dictString.index(after: i)
                }
                continue
            }

            guard let keyRange = readTokenRange() else { break }
            let keyToken = String(dictString[keyRange])
            guard keyToken.hasPrefix("/") else { continue }
            let cleanKey = String(keyToken.dropFirst())

            // Read value (possibly an indirect ref `N G R` consisting of 3 tokens!)
            guard let firstValRange = readTokenRange() else { break }
            var valEnd = firstValRange.upperBound
            let firstValStr = String(dictString[firstValRange])

            if firstValStr.allSatisfy(\.isNumber) {
                let saved = i
                if let genRange = readTokenRange(),
                   dictString[genRange].allSatisfy(\.isNumber),
                   let rRange = readTokenRange(),
                   dictString[rRange] == "R" {
                    valEnd = rRange.upperBound
                } else {
                    i = saved
                }
            }

            if dictDepth == 1 && arrayDepth == 0 && cleanKey == key {
                let fullRange = firstValRange.lowerBound..<valEnd
                return (fullRange, String(dictString[fullRange]))
            }
        }
        return nil
    }

    private static func extractIndirectRef(forKey key: String, in dictString: String) -> (objNum: Int, gen: Int)? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictString) else { return nil }
        return parseSingleIndirectRef(rawVal)
    }

    private static func extractInlineDictionary(forKey key: String, in dictString: String) -> String? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictString) else { return nil }
        let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.hasPrefix("<<") && trimmed.hasSuffix(">>") ? trimmed : nil
    }

    private static func parseSingleIndirectRef(_ str: String) -> (objNum: Int, gen: Int)? {
        let parts = str.split(whereSeparator: { $0.isWhitespace })
        guard parts.count == 3, parts[2] == "R",
              let obj = Int(parts[0]), let gen = Int(parts[1]) else {
            return nil
        }
        return (obj, gen)
    }

    // MARK: - Low-Level Parsing & Formatting Utilities

    private static func findEnclosingDictStart(in data: Data, before pos: Int, limit: Int) -> Int? {
        var depth = 0
        var i = pos - 1
        while i >= limit + 1 {
            if data[i] == UInt8(ascii: ">") && data[i - 1] == UInt8(ascii: ">") {
                depth += 1
                i -= 2
                continue
            }
            if data[i] == UInt8(ascii: "<") && data[i - 1] == UInt8(ascii: "<") {
                if depth == 0 {
                    return i - 1
                }
                depth -= 1
                i -= 2
                continue
            }
            i -= 1
        }
        return nil
    }

    private static func findMatchingDictEnd(in data: Data, from start: Int, limit: Int) -> Int? {
        var depth = 0
        var i = start
        while i + 1 < limit {
            let b = data[i]
            if b == UInt8(ascii: "(") {
                var pDepth = 1
                i += 1
                while i < limit && pDepth > 0 {
                    if data[i] == UInt8(ascii: "\\") { i += 2; continue }
                    if data[i] == UInt8(ascii: "(") { pDepth += 1 }
                    else if data[i] == UInt8(ascii: ")") { pDepth -= 1 }
                    i += 1
                }
                continue
            }
            if b == UInt8(ascii: "<") && data[i + 1] == UInt8(ascii: "<") {
                depth += 1
                i += 2
                continue
            }
            if b == UInt8(ascii: ">") && data[i + 1] == UInt8(ascii: ">") {
                depth -= 1
                i += 2
                if depth == 0 { return i }
                continue
            }
            i += 1
        }
        return nil
    }

    private static func parseByteRangeArray(in dictStr: String) -> [Int]? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: "ByteRange", in: dictStr) else { return nil }
        let trimmed = rawVal.trimmingCharacters(in: CharacterSet(charactersIn: "[] \t\r\n"))
        let nums = trimmed.split(whereSeparator: { $0.isWhitespace }).compactMap { Int($0) }
        return nums.count == 4 ? nums : nil
    }

    private static func extractHexValue(forKey key: String, in dictStr: String) -> String? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictStr) else { return nil }
        let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("<"), !trimmed.hasPrefix("<<"), trimmed.hasSuffix(">") else { return nil }
        return String(trimmed.dropFirst().dropLast()).filter { $0.isHexDigit }
    }

    private static func extractNameValue(forKey key: String, in dictStr: String) -> String? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictStr) else { return nil }
        let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("/") else { return nil }
        return String(trimmed.dropFirst())
    }

    private static func extractPDFStringValue(forKey key: String, in dictStr: String) -> String? {
        guard let (_, rawVal) = findDictionaryEntryValue(key: key, in: dictStr) else { return nil }
        let trimmed = rawVal.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("(") && trimmed.hasSuffix(")") {
            let inner = String(trimmed.dropFirst().dropLast())
            return unescapePDFString(inner)
        }
        if trimmed.hasPrefix("<") && !trimmed.hasPrefix("<<") && trimmed.hasSuffix(">") {
            let hex = String(trimmed.dropFirst().dropLast()).filter { $0.isHexDigit }
            guard let bytes = hexStringToData(hex) else { return nil }
            if bytes.count >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                return String(data: bytes.dropFirst(2), encoding: .utf16BigEndian)
            }
            return String(data: bytes, encoding: .utf8) ?? String(data: bytes, encoding: .isoLatin1)
        }
        return nil
    }

    private static func unescapePDFString(_ s: String) -> String {
        var out = ""
        var i = s.startIndex
        while i < s.endIndex {
            let ch = s[i]
            if ch == "\\" {
                let next = s.index(after: i)
                guard next < s.endIndex else { break }
                let esc = s[next]
                switch esc {
                case "n": out.append("\n"); i = s.index(after: next)
                case "r": out.append("\r"); i = s.index(after: next)
                case "t": out.append("\t"); i = s.index(after: next)
                case "b": out.append("\u{08}"); i = s.index(after: next)
                case "f": out.append("\u{0C}"); i = s.index(after: next)
                case "(", ")", "\\": out.append(esc); i = s.index(after: next)
                case "\r", "\n":
                    i = s.index(after: next)
                    if esc == "\r", i < s.endIndex, s[i] == "\n" { i = s.index(after: i) }
                case "0"..."7":
                    var oct = String(esc)
                    var cur = s.index(after: next)
                    for _ in 0..<2 where cur < s.endIndex && ("0"..."7").contains(s[cur]) {
                        oct.append(s[cur])
                        cur = s.index(after: cur)
                    }
                    if let val = UInt8(oct, radix: 8) {
                        out.append(Character(UnicodeScalar(val)))
                    }
                    i = cur
                default:
                    out.append(esc)
                    i = s.index(after: next)
                }
            } else {
                out.append(ch)
                i = s.index(after: i)
            }
        }
        return out
    }

    private static func hexStringToData(_ hex: String) -> Data? {
        let clean = hex.filter { $0.isHexDigit }
        guard clean.count >= 2 else { return nil }
        let even = clean.count.isMultiple(of: 2) ? clean : clean + "0"
        var out = Data()
        out.reserveCapacity(even.count / 2)
        var idx = even.startIndex
        while idx < even.endIndex {
            let next = even.index(idx, offsetBy: 2)
            guard let byte = UInt8(even[idx..<next], radix: 16) else { return nil }
            out.append(byte)
            idx = next
        }
        return out
    }

    private final class PDFDateFormatterCache: @unchecked Sendable {
        private let lock = NSLock()
        private let parseFormatters: [DateFormatter]
        private let localFormatFormatter: DateFormatter

        init() {
            let formats = [
                "yyyyMMddHHmmssZ",
                "yyyyMMddHHmmss'Z'",
                "yyyyMMddHHmmss",
                "yyyyMMddHHmmZ",
                "yyyyMMddHHmm",
                "yyyyMMdd",
            ]
            self.parseFormatters = formats.map { fmt in
                let df = DateFormatter()
                df.locale = Locale(identifier: "en_US_POSIX")
                df.timeZone = TimeZone(secondsFromGMT: 0)
                df.dateFormat = fmt
                return df
            }
            let local = DateFormatter()
            local.locale = Locale(identifier: "en_US_POSIX")
            local.dateFormat = "yyyyMMddHHmmss"
            self.localFormatFormatter = local
        }

        func parse(_ s: String) -> Date? {
            lock.lock()
            defer { lock.unlock() }
            for df in parseFormatters {
                if let d = df.date(from: s) { return d }
            }
            return nil
        }

        func format(_ date: Date, timeZone: TimeZone) -> String {
            lock.lock()
            defer { lock.unlock() }
            localFormatFormatter.timeZone = timeZone
            return localFormatFormatter.string(from: date)
        }
    }

    private static let dateFormatterCache = PDFDateFormatterCache()

    private static func parsePDFDate(_ raw: String) -> Date? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return nil }
        if s.hasPrefix("D:") { s = String(s.dropFirst(2)) }
        s = s.replacingOccurrences(of: "'", with: "")
        return dateFormatterCache.parse(s)
    }

    private static func formatPDFDate(_ date: Date) -> String {
        let tz = TimeZone.current
        let secs = tz.secondsFromGMT(for: date)
        let sign = secs >= 0 ? "+" : "-"
        let absSecs = abs(secs)
        let hh = absSecs / 3600
        let mm = (absSecs % 3600) / 60
        let formatted = dateFormatterCache.format(date, timeZone: tz)
        return String(format: "D:%@%@%02d'%02d'", formatted, sign, hh, mm)
    }

    private static func encodePDFString(_ str: String) -> String {
        var escaped = ""
        escaped.reserveCapacity(str.count + 8)
        for ch in str {
            switch ch {
            case "\\": escaped += "\\\\"
            case "(": escaped += "\\("
            case ")": escaped += "\\)"
            case "\n": escaped += "\\n"
            case "\r": escaped += "\\r"
            default: escaped.append(ch)
            }
        }
        return "(\(escaped))"
    }

    private static func sanitizeWinAnsi(_ str: String) -> String {
        String(str.unicodeScalars.map { scalar in
            (scalar.value >= 0x20 && scalar.value <= 0xFF) ? Character(scalar) : "?"
        })
    }

    private static func formatPDFNumber(_ value: CGFloat) -> String {
        if abs(value.rounded() - value) < 0.005 {
            return String(Int(value.rounded()))
        }
        return String(format: "%.2f", Double(value))
    }

    private static func makeUniqueFieldName(existingData: Data) -> String {
        let base = "TissueBox_Sig"
        for i in 1...999 {
            let candidate = "\(base)_\(i)"
            if existingData.range(of: Data("(\(candidate))".utf8)) == nil {
                return candidate
            }
        }
        return "\(base)_\(Int(Date().timeIntervalSince1970))"
    }

    private static func isPDFWhitespace(_ c: Character) -> Bool {
        c == " " || c == "\t" || c == "\n" || c == "\r" || c == "\u{00}" || c == "\u{0C}"
    }

    private static func isPDFDelimiterOrWhitespace(_ c: Character) -> Bool {
        isPDFWhitespace(c) || c == "/" || c == "<" || c == ">" || c == "[" || c == "]" || c == "(" || c == ")" || c == "%"
    }
}

// MARK: - PDF Cross-Reference & Object Stream Reader (Classic XRef + PDF 1.5+ /XRef Streams)

nonisolated enum PDFObjectLocation: Sendable {
    case uncompressed(offset: Int)
    case compressed(objStmNum: Int, index: Int)
}

nonisolated struct PDFXRefStructure: Sendable {
    private final class DecodedObjStm: Sendable {
        let data: Data
        let firstOffset: Int
        let nCount: Int
        let relativeOffsets: [Int]

        init(data: Data, firstOffset: Int, nCount: Int, relativeOffsets: [Int]) {
            self.data = data
            self.firstOffset = firstOffset
            self.nCount = nCount
            self.relativeOffsets = relativeOffsets
        }
    }

    /// Reference-type cache attached to a `PDFXRefStructure` pass so each `/ObjStm` stream
    /// is scanned, copied, zlib-inflated, and header-parsed at most once.
    private final class ObjStmCache: @unchecked Sendable {
        private let lock = NSLock()
        private var cache: [Int: DecodedObjStm] = [:]

        func get(_ objStmNum: Int) -> DecodedObjStm? {
            lock.lock()
            defer { lock.unlock() }
            return cache[objStmNum]
        }

        func set(_ decoded: DecodedObjStm, for objStmNum: Int) {
            lock.lock()
            cache[objStmNum] = decoded
            lock.unlock()
        }
    }

    var lastXRefOffset: Int
    var isXRefStream: Bool
    var trailerSize: Int
    var rootObjNum: Int
    var infoRefString: String?
    var idArrayString: String?
    var objectLocations: [Int: PDFObjectLocation]
    var pageObjectNumbers: [Int]
    private let objStmCache: ObjStmCache

    init(
        lastXRefOffset: Int,
        isXRefStream: Bool,
        trailerSize: Int,
        rootObjNum: Int,
        infoRefString: String?,
        idArrayString: String?,
        objectLocations: [Int: PDFObjectLocation],
        pageObjectNumbers: [Int]
    ) {
        self.lastXRefOffset = lastXRefOffset
        self.isXRefStream = isXRefStream
        self.trailerSize = trailerSize
        self.rootObjNum = rootObjNum
        self.infoRefString = infoRefString
        self.idArrayString = idArrayString
        self.objectLocations = objectLocations
        self.pageObjectNumbers = pageObjectNumbers
        self.objStmCache = ObjStmCache()
    }

    var maxObjectNumber: Int {
        objectLocations.keys.max() ?? trailerSize
    }

    func readObjectRawString(objNum: Int, in pdfData: Data) -> String? {
        guard let loc = objectLocations[objNum] else { return nil }
        switch loc {
        case .uncompressed(let offset):
            guard offset >= 0, offset < pdfData.count else { return nil }
            let limit = min(pdfData.count, offset + 262_144)
            guard let endObjRange = pdfData.range(of: Data("endobj".utf8), options: [], in: offset..<limit) else {
                return nil
            }
            let slice = pdfData[offset..<endObjRange.lowerBound]
            guard let text = String(data: slice, encoding: .isoLatin1) else { return nil }
            if let objKeyword = text.range(of: "obj") {
                return String(text[objKeyword.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            return text
        case .compressed(let objStmNum, let index):
            return extractObjectFromObjStm(objStmNum: objStmNum, targetIndex: index, in: pdfData)
        }
    }

    func readObjectDictionaryString(objNum: Int, in pdfData: Data) -> String? {
        guard let raw = readObjectRawString(objNum: objNum, in: pdfData),
              let open = raw.range(of: "<<") else {
            return nil
        }
        // Match balanced `<< ... >>`
        var depth = 0
        var i = open.lowerBound
        let end = raw.endIndex
        while i < end {
            let next = raw.index(after: i)
            if raw[i] == "(" {
                var pDepth = 1
                i = next
                while i < end && pDepth > 0 {
                    if raw[i] == "\\" {
                        i = raw.index(after: i)
                        if i < end { i = raw.index(after: i) }
                        continue
                    }
                    if raw[i] == "(" { pDepth += 1 }
                    else if raw[i] == ")" { pDepth -= 1 }
                    i = raw.index(after: i)
                }
                continue
            }
            if raw[i] == "<", next < end, raw[next] == "<" {
                depth += 1
                i = raw.index(after: next)
                continue
            }
            if raw[i] == ">", next < end, raw[next] == ">" {
                depth -= 1
                i = raw.index(after: next)
                if depth == 0 {
                    return String(raw[open.lowerBound..<i])
                }
                continue
            }
            i = next
        }
        return nil
    }

    private func extractObjectFromObjStm(objStmNum: Int, targetIndex: Int, in pdfData: Data) -> String? {
        guard targetIndex >= 0 else { return nil }
        let stm: DecodedObjStm
        if let cached = objStmCache.get(objStmNum) {
            stm = cached
        } else {
            guard let decoded = decodeObjStm(objStmNum: objStmNum, in: pdfData) else { return nil }
            objStmCache.set(decoded, for: objStmNum)
            stm = decoded
        }

        guard targetIndex < stm.nCount, targetIndex < stm.relativeOffsets.count else { return nil }
        let relStart = stm.firstOffset + stm.relativeOffsets[targetIndex]
        let relEnd = (targetIndex + 1 < stm.nCount && targetIndex + 1 < stm.relativeOffsets.count)
            ? (stm.firstOffset + stm.relativeOffsets[targetIndex + 1])
            : stm.data.count
        guard relStart >= stm.firstOffset, relEnd >= relStart, relEnd <= stm.data.count else { return nil }
        return String(data: stm.data[relStart..<relEnd], encoding: .isoLatin1)?.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func decodeObjStm(objStmNum: Int, in pdfData: Data) -> DecodedObjStm? {
        guard case .uncompressed(let offset) = objectLocations[objStmNum],
              offset >= 0, offset < pdfData.count else {
            return nil
        }
        let limit = min(pdfData.count, offset + 4_194_304)
        guard let endObjRange = pdfData.range(of: Data("endobj".utf8), options: [], in: offset..<limit),
              let streamStartMarker = pdfData.range(of: Data("stream".utf8), options: [], in: offset..<endObjRange.lowerBound),
              let streamEndMarker = pdfData.range(of: Data("endstream".utf8), options: [], in: streamStartMarker.upperBound..<endObjRange.lowerBound) else {
            return nil
        }

        let headerText = String(data: pdfData[offset..<streamStartMarker.lowerBound], encoding: .isoLatin1) ?? ""
        guard let nCount = PDFXRefParser.extractInt(forKey: "N", in: headerText),
              let firstOffset = PDFXRefParser.extractInt(forKey: "First", in: headerText),
              nCount > 0 else {
            return nil
        }

        var dataStart = streamStartMarker.upperBound
        if dataStart < streamEndMarker.lowerBound && pdfData[dataStart] == 0x0D { dataStart += 1 }
        if dataStart < streamEndMarker.lowerBound && pdfData[dataStart] == 0x0A { dataStart += 1 }
        var dataEnd = streamEndMarker.lowerBound
        while dataEnd > dataStart && (pdfData[dataEnd - 1] == 0x0A || pdfData[dataEnd - 1] == 0x0D) {
            dataEnd -= 1
        }
        let rawStream = pdfData[dataStart..<dataEnd]
        let decoded: Data
        if headerText.contains("/FlateDecode") {
            guard let inflated = PDFXRefParser.flateDecode(Data(rawStream)) else { return nil }
            decoded = inflated
        } else {
            decoded = Data(rawStream)
        }
        guard firstOffset <= decoded.count else { return nil }
        guard let headerPart = String(data: decoded[0..<firstOffset], encoding: .isoLatin1) else { return nil }
        let nums = headerPart.split(whereSeparator: { $0.isWhitespace }).compactMap { Int($0) }
        let pairCount = min(nCount, nums.count / 2)
        guard pairCount > 0 else { return nil }

        var relOffsets: [Int] = []
        relOffsets.reserveCapacity(pairCount)
        for idx in 0..<pairCount {
            relOffsets.append(nums[idx * 2 + 1])
        }
        return DecodedObjStm(data: decoded, firstOffset: firstOffset, nCount: nCount, relativeOffsets: relOffsets)
    }
}

nonisolated enum PDFXRefParser {
    static func parse(_ pdfData: Data) throws -> PDFXRefStructure {
        // Locate last `startxref` in final 4 KB (or entire file if tiny)
        let tailStart = max(0, pdfData.count - 4096)
        guard let startXRefRange = pdfData.range(of: Data("startxref".utf8), options: .backwards, in: tailStart..<pdfData.count) else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Missing startxref footer.")
        }
        let afterStartXRef = String(data: pdfData[startXRefRange.upperBound..<pdfData.count], encoding: .isoLatin1) ?? ""
        let tokens = afterStartXRef.split(whereSeparator: { $0.isWhitespace })
        guard let firstToken = tokens.first, let lastXRefOffset = Int(firstToken), lastXRefOffset >= 0, lastXRefOffset < pdfData.count else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Invalid startxref byte offset.")
        }

        var locations: [Int: PDFObjectLocation] = [:]
        var visitedOffsets = Set<Int>()
        var rootObjNum: Int?
        var trailerSize: Int = 0
        var infoRef: String?
        var idArray: String?
        var firstWasStream = false

        var queue: [Int] = [lastXRefOffset]
        var isFirstSection = true

        while !queue.isEmpty {
            let off = queue.removeFirst()
            guard off >= 0, off < pdfData.count, visitedOffsets.insert(off).inserted else { continue }

            // Skip leading whitespace
            var cur = off
            while cur < pdfData.count && (pdfData[cur] == 0x20 || pdfData[cur] == 0x0A || pdfData[cur] == 0x0D || pdfData[cur] == 0x09) {
                cur += 1
            }

            let probeEnd = min(pdfData.count, cur + 16)
            let probe = String(data: pdfData[cur..<probeEnd], encoding: .isoLatin1) ?? ""

            if probe.hasPrefix("xref") {
                if isFirstSection { firstWasStream = false }
                let parsed = parseClassicXRefSection(in: pdfData, from: cur)
                for (objNum, loc) in parsed.locations where locations[objNum] == nil {
                    locations[objNum] = loc
                }
                if isFirstSection {
                    rootObjNum = parsed.rootObjNum
                    trailerSize = parsed.size
                    infoRef = parsed.infoRef
                    idArray = parsed.idArray
                } else {
                    if rootObjNum == nil { rootObjNum = parsed.rootObjNum }
                    trailerSize = max(trailerSize, parsed.size)
                }
                if let xrefStm = parsed.xrefStmOffset { queue.append(xrefStm) }
                if let prev = parsed.prevOffset { queue.append(prev) }
            } else {
                if isFirstSection { firstWasStream = true }
                let parsed = parseXRefStreamSection(in: pdfData, from: cur)
                for (objNum, loc) in parsed.locations where locations[objNum] == nil {
                    locations[objNum] = loc
                }
                if isFirstSection {
                    rootObjNum = parsed.rootObjNum
                    trailerSize = parsed.size
                    infoRef = parsed.infoRef
                    idArray = parsed.idArray
                } else {
                    if rootObjNum == nil { rootObjNum = parsed.rootObjNum }
                    trailerSize = max(trailerSize, parsed.size)
                }
                if let prev = parsed.prevOffset { queue.append(prev) }
            }
            isFirstSection = false
        }

        guard let resolvedRoot = rootObjNum else {
            throw PDFDigitalSignatureError.invalidPDFStructure("Could not find /Root catalog reference in PDF trailer.")
        }

        var structure = PDFXRefStructure(
            lastXRefOffset: lastXRefOffset,
            isXRefStream: firstWasStream,
            trailerSize: max(trailerSize, (locations.keys.max() ?? 0) + 1),
            rootObjNum: resolvedRoot,
            infoRefString: infoRef,
            idArrayString: idArray,
            objectLocations: locations,
            pageObjectNumbers: []
        )

        // Resolve ordered /Pages leaf object numbers
        structure.pageObjectNumbers = collectPageObjectNumbers(structure: structure, pdfData: pdfData)
        return structure
    }

    private struct SectionParseResult {
        var locations: [Int: PDFObjectLocation] = [:]
        var rootObjNum: Int?
        var size: Int = 0
        var prevOffset: Int?
        var xrefStmOffset: Int?
        var infoRef: String?
        var idArray: String?
    }

    private static func parseClassicXRefSection(in pdfData: Data, from start: Int) -> SectionParseResult {
        var result = SectionParseResult()
        guard let trailerRange = pdfData.range(of: Data("trailer".utf8), options: [], in: start..<pdfData.count) else {
            return result
        }
        let tableText = String(data: pdfData[start..<trailerRange.lowerBound], encoding: .isoLatin1) ?? ""
        let lines = tableText.components(separatedBy: CharacterSet.newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }

        var idx = 0
        if idx < lines.count && lines[idx].hasPrefix("xref") {
            let rest = lines[idx].dropFirst(4).trimmingCharacters(in: .whitespaces)
            if rest.isEmpty { idx += 1 }
        }
        while idx < lines.count {
            let parts = lines[idx].split(whereSeparator: { $0.isWhitespace })
            guard parts.count == 2, let firstObj = Int(parts[0]), let count = Int(parts[1]) else {
                idx += 1
                continue
            }
            idx += 1
            for offsetIdx in 0..<count where idx < lines.count {
                let entryParts = lines[idx].split(whereSeparator: { $0.isWhitespace })
                idx += 1
                if entryParts.count >= 3, entryParts[2] == "n", let byteOff = Int(entryParts[0]) {
                    result.locations[firstObj + offsetIdx] = .uncompressed(offset: byteOff)
                }
            }
        }

        // Parse trailer dictionary
        let trailerLimit = min(pdfData.count, trailerRange.upperBound + 8192)
        if let trailerText = String(data: pdfData[trailerRange.upperBound..<trailerLimit], encoding: .isoLatin1) {
            result.rootObjNum = extractFirstRefObjNum(forKey: "Root", in: trailerText)
            result.size = extractInt(forKey: "Size", in: trailerText) ?? 0
            result.prevOffset = extractInt(forKey: "Prev", in: trailerText)
            result.xrefStmOffset = extractInt(forKey: "XRefStm", in: trailerText)
            result.infoRef = extractFullRefString(forKey: "Info", in: trailerText)
            result.idArray = extractBracketArrayString(forKey: "ID", in: trailerText)
        }

        return result
    }

    private static func parseXRefStreamSection(in pdfData: Data, from start: Int) -> SectionParseResult {
        var result = SectionParseResult()
        let limit = min(pdfData.count, start + 4_194_304)
        guard let endObjRange = pdfData.range(of: Data("endobj".utf8), options: [], in: start..<limit),
              let streamRange = pdfData.range(of: Data("stream".utf8), options: [], in: start..<endObjRange.lowerBound),
              let endStreamRange = pdfData.range(of: Data("endstream".utf8), options: [], in: streamRange.upperBound..<endObjRange.lowerBound) else {
            return result
        }
        let header = String(data: pdfData[start..<streamRange.lowerBound], encoding: .isoLatin1) ?? ""
        result.rootObjNum = extractFirstRefObjNum(forKey: "Root", in: header)
        result.size = extractInt(forKey: "Size", in: header) ?? 0
        result.prevOffset = extractInt(forKey: "Prev", in: header)
        result.infoRef = extractFullRefString(forKey: "Info", in: header)
        result.idArray = extractBracketArrayString(forKey: "ID", in: header)

        guard let wVals = extractIntArray(forKey: "W", in: header), wVals.count == 3 else {
            return result
        }
        let (w0, w1, w2) = (wVals[0], wVals[1], wVals[2])
        let rowStride = w0 + w1 + w2
        guard rowStride > 0 else { return result }

        let indexPairs: [(Int, Int)] = {
            if let arr = extractIntArray(forKey: "Index", in: header), arr.count >= 2 {
                var pairs: [(Int, Int)] = []
                var j = 0
                while j + 1 < arr.count {
                    pairs.append((arr[j], arr[j + 1]))
                    j += 2
                }
                return pairs
            }
            return [(0, result.size)]
        }()

        var dataStart = streamRange.upperBound
        if dataStart < endStreamRange.lowerBound && pdfData[dataStart] == 0x0D { dataStart += 1 }
        if dataStart < endStreamRange.lowerBound && pdfData[dataStart] == 0x0A { dataStart += 1 }
        var dataEnd = endStreamRange.lowerBound
        while dataEnd > dataStart && (pdfData[dataEnd - 1] == 0x0A || pdfData[dataEnd - 1] == 0x0D) {
            dataEnd -= 1
        }
        let rawBytes = Data(pdfData[dataStart..<dataEnd])
        var decoded: Data
        if header.contains("/FlateDecode") {
            guard let inflated = flateDecode(rawBytes) else { return result }
            decoded = inflated
        } else {
            decoded = rawBytes
        }

        // Apply PNG predictor unfiltering if `/Predictor` >= 10 (standard in Acrobat/Chrome XRef streams!)
        if let predictor = extractInt(forKey: "Predictor", in: header), predictor >= 10 {
            let cols = extractInt(forKey: "Columns", in: header) ?? rowStride
            decoded = unfilterPNGPredictor(decoded, bytesPerRow: cols)
        }

        func readField(_ bytes: Data, at pos: Int, width: Int) -> Int {
            var v = 0
            for k in 0..<width {
                v = (v << 8) | Int(bytes[pos + k])
            }
            return v
        }

        var cursor = 0
        for (startObj, count) in indexPairs {
            for offsetIdx in 0..<count {
                guard cursor + rowStride <= decoded.count else { break }
                let entryType = w0 == 0 ? 1 : readField(decoded, at: cursor, width: w0)
                let field1 = w1 == 0 ? 0 : readField(decoded, at: cursor + w0, width: w1)
                let field2 = w2 == 0 ? 0 : readField(decoded, at: cursor + w0 + w1, width: w2)
                cursor += rowStride

                let objNum = startObj + offsetIdx
                if entryType == 1 {
                    result.locations[objNum] = .uncompressed(offset: field1)
                } else if entryType == 2 {
                    result.locations[objNum] = .compressed(objStmNum: field1, index: field2)
                }
            }
        }

        return result
    }

    private static func collectPageObjectNumbers(structure: PDFXRefStructure, pdfData: Data) -> [Int] {
        guard let rootDict = structure.readObjectDictionaryString(objNum: structure.rootObjNum, in: pdfData),
              let pagesObjNum = extractFirstRefObjNum(forKey: "Pages", in: rootDict) else {
            return []
        }
        var pages: [Int] = []
        var visited = Set<Int>()

        func walk(_ nodeObjNum: Int) {
            guard visited.insert(nodeObjNum).inserted,
                  let dict = structure.readObjectDictionaryString(objNum: nodeObjNum, in: pdfData) else {
                return
            }
            // Check /Kids array first (Pages node); if none, it's a leaf Page node
            if let kidsStr = extractBracketArrayString(forKey: "Kids", in: dict) {
                let kids = parseAllRefObjNums(in: kidsStr)
                for kid in kids {
                    walk(kid)
                }
            } else if dict.contains("/Type /Page") || dict.contains("/Type/Page") {
                pages.append(nodeObjNum)
            }
        }

        walk(pagesObjNum)
        return pages
    }

    // MARK: - Zlib FlateDecode + PNG Predictor Unfiltering

    static func flateDecode(_ input: Data) -> Data? {
        guard !input.isEmpty else { return Data() }
        var stream = z_stream()
        let initStatus = inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
        guard initStatus == Z_OK else { return nil }
        defer { inflateEnd(&stream) }

        var output = Data()
        let chunkSize = 16_384
        var buffer = [UInt8](repeating: 0, count: chunkSize)

        let success: Bool = input.withUnsafeBytes { rawIn in
            guard let base = rawIn.bindMemory(to: Bytef.self).baseAddress else { return false }
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(input.count)

            while true {
                let status: Int32 = buffer.withUnsafeMutableBufferPointer { outBuf in
                    stream.next_out = outBuf.baseAddress
                    stream.avail_out = uInt(chunkSize)
                    return inflate(&stream, Z_NO_FLUSH)
                }
                let produced = chunkSize - Int(stream.avail_out)
                if produced > 0 {
                    output.append(buffer, count: produced)
                }
                if status == Z_STREAM_END { return true }
                if status != Z_OK { return !output.isEmpty }
                if stream.avail_in == 0 && produced == 0 { return true }
            }
        }
        return success ? output : nil
    }

    private static func unfilterPNGPredictor(_ data: Data, bytesPerRow: Int) -> Data {
        let stride = bytesPerRow + 1
        guard bytesPerRow > 0, data.count >= stride else { return data }
        let rowCount = data.count / stride
        var out = Data()
        out.reserveCapacity(rowCount * bytesPerRow)
        var prevRow = [UInt8](repeating: 0, count: bytesPerRow)

        for r in 0..<rowCount {
            let base = r * stride
            let filterType = data[base]
            var row = [UInt8](repeating: 0, count: bytesPerRow)
            for i in 0..<bytesPerRow {
                let raw = data[base + 1 + i]
                let left: UInt8 = i > 0 ? row[i - 1] : 0
                let up: UInt8 = prevRow[i]
                let upLeft: UInt8 = i > 0 ? prevRow[i - 1] : 0
                switch filterType {
                case 0: row[i] = raw
                case 1: row[i] = raw &+ left
                case 2: row[i] = raw &+ up
                case 3: row[i] = raw &+ UInt8((Int(left) + Int(up)) / 2)
                case 4:
                    let p = Int(left) + Int(up) - Int(upLeft)
                    let pa = abs(p - Int(left))
                    let pb = abs(p - Int(up))
                    let pc = abs(p - Int(upLeft))
                    let pr: UInt8 = (pa <= pb && pa <= pc) ? left : (pb <= pc ? up : upLeft)
                    row[i] = raw &+ pr
                default:
                    row[i] = raw
                }
            }
            out.append(contentsOf: row)
            prevRow = row
        }
        return out
    }

    // MARK: - Lightweight Regex-Free Key Extractors for XRef Trailers

    static func extractInt(forKey key: String, in text: String) -> Int? {
        let pattern = "/\(key)"
        var searchStart = text.startIndex
        while let r = text.range(of: pattern, range: searchStart..<text.endIndex) {
            searchStart = r.upperBound
            if searchStart < text.endIndex {
                let nextChar = text[searchStart]
                if nextChar.isLetter || nextChar.isNumber { continue }
            }
            var i = searchStart
            while i < text.endIndex && text[i].isWhitespace { i = text.index(after: i) }
            let numStart = i
            while i < text.endIndex && (text[i].isNumber || (i == numStart && text[i] == "-")) {
                i = text.index(after: i)
            }
            if numStart < i, let val = Int(text[numStart..<i]) {
                return val
            }
        }
        return nil
    }

    static func extractFirstRefObjNum(forKey key: String, in text: String) -> Int? {
        guard let ref = extractFullRefString(forKey: key, in: text) else { return nil }
        return ref.split(whereSeparator: { $0.isWhitespace }).first.flatMap { Int($0) }
    }

    static func extractFullRefString(forKey key: String, in text: String) -> String? {
        let pattern = "/\(key)"
        var searchStart = text.startIndex
        while let r = text.range(of: pattern, range: searchStart..<text.endIndex) {
            searchStart = r.upperBound
            if searchStart < text.endIndex {
                let nextChar = text[searchStart]
                if nextChar.isLetter || nextChar.isNumber { continue }
            }
            let tail = text[searchStart...].trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = tail.split(whereSeparator: { $0.isWhitespace || $0 == "/" || $0 == ">" || $0 == "]" })
            if parts.count >= 3, Int(parts[0]) != nil, Int(parts[1]) != nil, parts[2] == "R" {
                return "\(parts[0]) \(parts[1]) R"
            }
        }
        return nil
    }

    static func extractBracketArrayString(forKey key: String, in text: String) -> String? {
        let pattern = "/\(key)"
        var searchStart = text.startIndex
        while let r = text.range(of: pattern, range: searchStart..<text.endIndex) {
            searchStart = r.upperBound
            if searchStart < text.endIndex {
                let nextChar = text[searchStart]
                if nextChar.isLetter || nextChar.isNumber { continue }
            }
            var i = searchStart
            while i < text.endIndex && text[i].isWhitespace { i = text.index(after: i) }
            guard i < text.endIndex && text[i] == "[" else { continue }
            let arrStart = i
            var depth = 0
            while i < text.endIndex {
                if text[i] == "[" { depth += 1 }
                else if text[i] == "]" {
                    depth -= 1
                    i = text.index(after: i)
                    if depth == 0 { return String(text[arrStart..<i]) }
                    continue
                }
                i = text.index(after: i)
            }
        }
        return nil
    }

    static func extractIntArray(forKey key: String, in text: String) -> [Int]? {
        guard let arr = extractBracketArrayString(forKey: key, in: text) else { return nil }
        let inner = arr.trimmingCharacters(in: CharacterSet(charactersIn: "[] \t\r\n"))
        let nums = inner.split(whereSeparator: { $0.isWhitespace }).compactMap { Int($0) }
        return nums.isEmpty ? nil : nums
    }

    static func parseAllRefObjNums(in arrayStr: String) -> [Int] {
        let inner = arrayStr.trimmingCharacters(in: CharacterSet(charactersIn: "[] \t\r\n"))
        let tokens = inner.split(whereSeparator: { $0.isWhitespace })
        var refs: [Int] = []
        var i = 0
        while i + 2 < tokens.count {
            if tokens[i + 2] == "R", let objNum = Int(tokens[i]), Int(tokens[i + 1]) != nil {
                refs.append(objNum)
                i += 3
            } else {
                i += 1
            }
        }
        return refs
    }
}
