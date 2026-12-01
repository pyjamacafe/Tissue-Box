import CoreGraphics
import Foundation
import PDFKit
import XCTest
@testable import Whiteboard

@MainActor
final class PDFDigitalSignatureTests: XCTestCase {

    private var tempDir: URL!
    private var defaultsSuiteName: String!
    private var testDefaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("TissueBoxSigTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defaultsSuiteName = "com.whiteboard.sigtests.\(UUID().uuidString)"
        testDefaults = UserDefaults(suiteName: defaultsSuiteName)!
    }

    override func tearDownWithError() throws {
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        if let defaultsSuiteName {
            UserDefaults.standard.removePersistentDomain(forName: defaultsSuiteName)
        }
    }

    // MARK: - Helper: Generate Sample PDF & OpenSSL Test PKI (Root CA + Signing PFX + Encryption-Only PFX)

    private func makeSamplePDF(pageCount: Int = 2) -> Data {
        let data = NSMutableData()
        var box = CGRect(x: 0, y: 0, width: 612, height: 792)
        guard let consumer = CGDataConsumer(data: data as CFMutableData),
              let ctx = CGContext(consumer: consumer, mediaBox: &box, nil) else {
            XCTFail("Failed to create CGContext for sample PDF")
            return Data()
        }
        for i in 0..<pageCount {
            ctx.beginPDFPage(nil)
            ctx.setFillColor(CGColor(red: 0.96, green: 0.97, blue: 0.99, alpha: 1))
            ctx.fill(CGRect(x: 40, y: 40, width: 532, height: 712))
            ctx.setFillColor(CGColor(red: 0.1, green: 0.2, blue: 0.4, alpha: 1))
            ctx.fill(CGRect(x: 60, y: 680 - CGFloat(i * 30), width: 220, height: 24))
            ctx.endPDFPage()
        }
        ctx.closePDF()
        return data as Data
    }

    #if os(macOS)
    private struct TestPKIBundle {
        var rootCADER: Data
        var signingPFX: Data
        var encryptionOnlyPFX: Data
        var password: String
    }

    private func runOpenSSL(_ args: [String]) throws -> String {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
        proc.arguments = args
        let out = Pipe()
        let err = Pipe()
        proc.standardOutput = out
        proc.standardError = err
        try proc.run()
        proc.waitUntilExit()
        let outStr = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        let errStr = String(data: err.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        if proc.terminationStatus != 0 {
            throw NSError(domain: "OpenSSLTest", code: Int(proc.terminationStatus), userInfo: [
                NSLocalizedDescriptionKey: "openssl \(args.joined(separator: " ")) failed: \(errStr) \(outStr)"
            ])
        }
        return outStr + errStr
    }

    private func createTestPKI() throws -> TestPKIBundle {
        let pw = "test-dsc-pin-1234"
        let rootKey = tempDir.appendingPathComponent("root.key").path
        let rootCert = tempDir.appendingPathComponent("root.pem").path
        let rootDER = tempDir.appendingPathComponent("root.der").path

        let signKey = tempDir.appendingPathComponent("sign.key").path
        let signCSR = tempDir.appendingPathComponent("sign.csr").path
        let signCert = tempDir.appendingPathComponent("sign.pem").path
        let signExt = tempDir.appendingPathComponent("sign.ext").path
        let signPFX = tempDir.appendingPathComponent("sign.p12").path

        let encKey = tempDir.appendingPathComponent("enc.key").path
        let encCSR = tempDir.appendingPathComponent("enc.csr").path
        let encCert = tempDir.appendingPathComponent("enc.pem").path
        let encExt = tempDir.appendingPathComponent("enc.ext").path
        let encPFX = tempDir.appendingPathComponent("enc.p12").path

        // 1. Root CA
        _ = try runOpenSSL([
            "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", rootKey, "-out", rootCert, "-days", "365",
            "-subj", "/C=IN/O=Test India PKI/CN=Test CCA Root CA"
        ])
        _ = try runOpenSSL(["x509", "-in", rootCert, "-outform", "der", "-out", rootDER])

        // 2. Class 3 Organization Signing Certificate (digitalSignature + nonRepudiation)
        try "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\n".write(
            toFile: signExt, atomically: true, encoding: .utf8
        )
        _ = try runOpenSSL([
            "req", "-newkey", "rsa:2048", "-nodes",
            "-keyout", signKey, "-out", signCSR,
            "-subj", "/C=IN/O=Example Test Org/CN=Unit Test Signer"
        ])
        _ = try runOpenSSL([
            "x509", "-req", "-in", signCSR, "-CA", rootCert, "-CAkey", rootKey,
            "-CAcreateserial", "-out", signCert, "-days", "365", "-sha256", "-extfile", signExt
        ])
        _ = try runOpenSSL([
            "pkcs12", "-export", "-inkey", signKey, "-in", signCert, "-certfile", rootCert,
            "-out", signPFX, "-passout", "pass:\(pw)"
        ])

        // 3. Encryption-Only DSC Certificate (keyEncipherment only — must NOT be allowed to sign PDFs)
        try "basicConstraints=CA:FALSE\nkeyUsage=critical,keyEncipherment,dataEncipherment\n".write(
            toFile: encExt, atomically: true, encoding: .utf8
        )
        _ = try runOpenSSL([
            "req", "-newkey", "rsa:2048", "-nodes",
            "-keyout", encKey, "-out", encCSR,
            "-subj", "/C=IN/O=Example Test Org/CN=Unit Test Signer (ENC)"
        ])
        _ = try runOpenSSL([
            "x509", "-req", "-in", encCSR, "-CA", rootCert, "-CAkey", rootKey,
            "-CAcreateserial", "-out", encCert, "-days", "365", "-sha256", "-extfile", encExt
        ])
        _ = try runOpenSSL([
            "pkcs12", "-export", "-inkey", encKey, "-in", encCert, "-certfile", rootCert,
            "-out", encPFX, "-passout", "pass:\(pw)"
        ])

        return TestPKIBundle(
            rootCADER: try Data(contentsOf: URL(fileURLWithPath: rootDER)),
            signingPFX: try Data(contentsOf: URL(fileURLWithPath: signPFX)),
            encryptionOnlyPFX: try Data(contentsOf: URL(fileURLWithPath: encPFX)),
            password: pw
        )
    }
    #endif

    // MARK: - Tests

    func testBuiltInIndiaCCARootsParseAndMatchVerifiedFingerprint() {
        let roots = PDFSignatureTrustStore.builtInCCARoots()
        XCTAssertEqual(roots.count, 2)

        let cca2022 = roots.first { $0.subjectCN == "CCA India 2022" }
        XCTAssertNotNil(cca2022)
        XCTAssertEqual(
            cca2022?.sha256Fingerprint,
            "9A:3F:D3:17:67:98:E8:42:DD:CB:12:C2:62:F1:1C:FA:CC:A7:0A:8B:84:C6:EA:6F:DA:30:84:2A:95:A9:4C:D8"
        )

        let emSign = roots.first { $0.subjectCN == "emSign Root CA - G1" }
        XCTAssertNotNil(emSign)
        XCTAssertEqual(
            emSign?.sha256Fingerprint,
            "40:F6:AF:03:46:A9:9A:A1:CD:1D:55:5A:4E:9C:CE:62:C7:F9:63:46:03:EE:40:66:15:83:3D:C8:C8:D0:03:67"
        )
    }

    #if os(macOS)
    func testComboKeyUsageClassificationRejectsEncryptionOnlyDSC() async throws {
        let pki = try createTestPKI()

        let signingIdentities = try PDFDSCKeyProviders.inspectPFXIdentities(pfxData: pki.signingPFX, password: pki.password)
        XCTAssertEqual(signingIdentities.count, 1)
        XCTAssertTrue(signingIdentities[0].isSigningCapable)
        XCTAssertFalse(signingIdentities[0].isEncryptionOnly)
        XCTAssertEqual(signingIdentities[0].displayName, "Unit Test Signer")
        XCTAssertEqual(signingIdentities[0].organization, "Example Test Org")

        let encIdentities = try PDFDSCKeyProviders.inspectPFXIdentities(pfxData: pki.encryptionOnlyPFX, password: pki.password)
        XCTAssertEqual(encIdentities.count, 1)
        XCTAssertFalse(encIdentities[0].isSigningCapable)
        XCTAssertTrue(encIdentities[0].isEncryptionOnly)

        let pdf = makeSamplePDF(pageCount: 1)
        let req = PDFDigitalSignRequest(
            identity: encIdentities[0],
            pin: pki.password,
            pfxData: pki.encryptionOnlyPFX,
            placement: .invisible,
            reason: "Should fail",
            location: "Mumbai",
            contactInfo: "",
            subFilter: .pkcs7Detached,
            handwrittenSignature: nil,
            tsaURL: nil
        )

        do {
            _ = try await PDFDSCKeyProviders.signPDF(pdfData: pdf, request: req)
            XCTFail("Expected encryptionOnlyCertificate error")
        } catch PDFDigitalSignatureError.encryptionOnlyCertificate {
            // Expected
        }
    }

    func testSignVerifyTrustCoSignTamperAndOpenSSLInterop() async throws {
        let pki = try createTestPKI()
        let originalPDF = makeSamplePDF(pageCount: 2)
        let identities = try PDFDSCKeyProviders.inspectPFXIdentities(pfxData: pki.signingPFX, password: pki.password)
        let signer = try XCTUnwrap(identities.first)

        // Include a handwritten vector signature alongside the DSC stamp
        let handwritten = SavedSignature(
            name: "Test Signature",
            strokes: [[CodablePoint(CGPoint(x: 0.05, y: 0.25)), CodablePoint(CGPoint(x: 0.4, y: 0.08)), CodablePoint(CGPoint(x: 0.92, y: 0.3))]],
            aspectRatio: 2.8
        )

        let signReq1 = PDFDigitalSignRequest(
            identity: signer,
            pin: pki.password,
            pfxData: pki.signingPFX,
            placement: .visible(pageIndex: 0, rect: PDFNormalizedRect(x: 0.60, y: 0.85, width: 0.34, height: 0.10)),
            reason: "Authorized Signatory",
            location: "Mumbai, India",
            contactInfo: "signer@example.test",
            subFilter: .pkcs7Detached,
            handwrittenSignature: handwritten,
            tsaURL: nil
        )

        let signedOnce = try await PDFDSCKeyProviders.signPDF(pdfData: originalPDF, request: signReq1)
        XCTAssertGreaterThan(signedOnce.count, originalPDF.count)
        // Original PDF prefix must be preserved byte-for-byte (true incremental update)
        XCTAssertEqual(signedOnce.prefix(originalPDF.count), originalPDF)

        // PDFKit must cleanly open the signed PDF with intact page count
        let kitDoc = try XCTUnwrap(PDFKit.PDFDocument(data: signedOnce))
        XCTAssertEqual(kitDoc.pageCount, 2)

        // 1. Verify before trusting custom root -> intact, untrusted
        let reportUntrusted = PDFDigitalSignatureEngine.verifyDocument(
            pdfData: signedOnce,
            useBuiltInCCARoots: true,
            defaults: testDefaults
        )
        XCTAssertEqual(reportUntrusted.signatures.count, 1)
        let sig1 = reportUntrusted.signatures[0]
        XCTAssertEqual(sig1.status, PDFDigitalSignatureStatus.validUntrusted)
        XCTAssertTrue(sig1.digestMatches)
        XCTAssertTrue(sig1.cryptoSignatureValid)
        XCTAssertTrue(sig1.coversEntireDocument)
        XCTAssertEqual(sig1.displaySignerName, "Unit Test Signer")
        XCTAssertEqual(sig1.certificate?.subjectOrg, "Example Test Org")
        XCTAssertEqual(sig1.reason, "Authorized Signatory")
        XCTAssertEqual(sig1.location, "Mumbai, India")

        // 2. Independent OpenSSL CMS verification check (proves Adobe Acrobat / RFC 5652 compliance!)
        let br = sig1.byteRange
        XCTAssertEqual(br.count, 4)
        var covered = Data()
        covered.append(signedOnce[br[0]..<(br[0] + br[1])])
        covered.append(signedOnce[br[2]..<(br[2] + br[3])])
        let hexSlice = String(data: signedOnce[(br[0] + br[1] + 1)..<(br[2] - 1)], encoding: .ascii)!
        var cmsBytes = Data()
        var idx = hexSlice.startIndex
        while idx < hexSlice.endIndex {
            let next = hexSlice.index(idx, offsetBy: 2)
            if let b = UInt8(hexSlice[idx..<next], radix: 16) { cmsBytes.append(b) }
            idx = next
        }
        // Trim trailing zero padding to exact ASN.1 length for OpenSSL
        let trimmedCMS = ASN1DER.parse(cmsBytes).map { cmsBytes.subdata(in: $0.totalRange) } ?? cmsBytes

        let contentFile = tempDir.appendingPathComponent("covered.bin").path
        let cmsFile = tempDir.appendingPathComponent("sig.der").path
        let rootCertFile = tempDir.appendingPathComponent("root.pem").path
        try covered.write(to: URL(fileURLWithPath: contentFile))
        try trimmedCMS.write(to: URL(fileURLWithPath: cmsFile))
        let opensslOut = try runOpenSSL([
            "cms", "-verify", "-binary", "-inform", "DER", "-in", cmsFile,
            "-content", contentFile, "-CAfile", rootCertFile, "-purpose", "any", "-out", "/dev/null"
        ])
        XCTAssertTrue(opensslOut.localizedCaseInsensitiveContains("Verification successful"), "OpenSSL output: \(opensslOut)")

        // 3. Trust Root CA -> re-verify -> status upgrades to .validTrusted
        _ = PDFSignatureTrustStore.addTrustedCertificate(pki.rootCADER, customLabel: "Test CCA Root", defaults: testDefaults)
        let reportTrusted = PDFDigitalSignatureEngine.verifyDocument(
            pdfData: signedOnce,
            useBuiltInCCARoots: true,
            defaults: testDefaults
        )
        XCTAssertEqual(reportTrusted.signatures[0].status, PDFDigitalSignatureStatus.validTrusted)
        XCTAssertTrue(reportTrusted.signatures[0].isTrustedByUser)

        // 4. Co-Sign with a second PAdES signature (incremental update must preserve Signature 1!)
        let signReq2 = PDFDigitalSignRequest(
            identity: signer,
            pin: pki.password,
            pfxData: pki.signingPFX,
            placement: .visible(pageIndex: 1, rect: PDFNormalizedRect(x: 0.06, y: 0.85, width: 0.34, height: 0.10)),
            reason: "Counter-Signed",
            location: "Delhi, India",
            contactInfo: "",
            subFilter: .cadesDetached,
            handwrittenSignature: nil,
            tsaURL: nil
        )
        let coSigned = try await PDFDSCKeyProviders.signPDF(pdfData: signedOnce, request: signReq2)
        let reportCoSigned = PDFDigitalSignatureEngine.verifyDocument(
            pdfData: coSigned,
            useBuiltInCCARoots: true,
            defaults: testDefaults
        )
        XCTAssertEqual(reportCoSigned.signatures.count, 2)
        XCTAssertTrue(reportCoSigned.signatures[0].digestMatches)
        XCTAssertTrue(reportCoSigned.signatures[0].cryptoSignatureValid)
        XCTAssertEqual(reportCoSigned.signatures[0].status, PDFDigitalSignatureStatus.validModifiedAfterSigning)
        XCTAssertTrue(reportCoSigned.signatures[1].digestMatches)
        XCTAssertTrue(reportCoSigned.signatures[1].cryptoSignatureValid)
        XCTAssertEqual(reportCoSigned.signatures[1].status, PDFDigitalSignatureStatus.validTrusted)
        XCTAssertEqual(reportCoSigned.signatures[1].subFilter, "ETSI.CAdES.detached")

        // 5. Tamper Detection: flip a single byte inside the covered region -> must report .invalid!
        var tampered = signedOnce
        tampered[20] ^= 0xFF
        let reportTampered = PDFDigitalSignatureEngine.verifyDocument(
            pdfData: tampered,
            useBuiltInCCARoots: true,
            defaults: testDefaults
        )
        XCTAssertEqual(reportTampered.signatures.count, 1)
        XCTAssertEqual(reportTampered.signatures[0].status, PDFDigitalSignatureStatus.invalid)
        XCTAssertFalse(reportTampered.signatures[0].digestMatches)

        // 6. Verify PFX import & signing NEVER leaked any certificate into the user's macOS login Keychain!
        let keychainIdentities = PDFDSCKeyProviders.discoverKeychainIdentities()
        XCTAssertFalse(
            keychainIdentities.contains { $0.certificate.sha256Fingerprint == signer.certificate.sha256Fingerprint },
            "PFX/P12 signing must never persist certificates into the user's macOS login Keychain"
        )
    }
    #endif
}
