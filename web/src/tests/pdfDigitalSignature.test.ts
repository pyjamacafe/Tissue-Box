import { describe, expect, it } from 'vitest';
import forge from 'node-forge';
import { PDFDocument } from 'pdf-lib';
import {
  getBuiltInCCARoots,
  inspectPFXIdentitiesWeb,
  signPDFDigitally,
  verifyPDFDigitalSignatures,
} from '../engine/pdfDigitalSignature';

function createTestPKIWeb(password: string): {
  rootCADER: Uint8Array;
  signingPFX: Uint8Array;
  encryptionOnlyPFX: Uint8Array;
} {
  const rootKeys = forge.pki.rsa.generateKeyPair({ bits: 2048, workers: -1 });
  const rootCert = forge.pki.createCertificate();
  rootCert.publicKey = rootKeys.publicKey;
  rootCert.serialNumber = '01';
  rootCert.validity.notBefore = new Date(Date.now() - 86_400_000);
  rootCert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  const rootAttrs = [
    { name: 'countryName', value: 'IN' },
    { name: 'organizationName', value: 'Test India PKI' },
    { name: 'commonName', value: 'Test CCA Root CA' },
  ];
  rootCert.setSubject(rootAttrs);
  rootCert.setIssuer(rootAttrs);
  rootCert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true },
  ]);
  rootCert.sign(rootKeys.privateKey, forge.md.sha256.create());

  const makeLeafPFX = (cn: string, keyUsageExt: Record<string, unknown>, serial: string): Uint8Array => {
    const keys = forge.pki.rsa.generateKeyPair({ bits: 2048, workers: -1 });
    const cert = forge.pki.createCertificate();
    cert.publicKey = keys.publicKey;
    cert.serialNumber = serial;
    cert.validity.notBefore = new Date(Date.now() - 86_400_000);
    cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
    cert.setSubject([
      { name: 'countryName', value: 'IN' },
      { name: 'organizationName', value: 'Example Test Org' },
      { name: 'commonName', value: cn },
    ]);
    cert.setIssuer(rootAttrs);
    cert.setExtensions([{ name: 'basicConstraints', cA: false }, keyUsageExt]);
    cert.sign(rootKeys.privateKey, forge.md.sha256.create());

    const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert, rootCert], password, {
      algorithm: '3des',
    });
    const derStr = forge.asn1.toDer(p12Asn1).getBytes();
    const out = new Uint8Array(derStr.length);
    for (let i = 0; i < derStr.length; i++) out[i] = derStr.charCodeAt(i) & 0xff;
    return out;
  };

  const rootDerStr = forge.asn1.toDer(forge.pki.certificateToAsn1(rootCert)).getBytes();
  const rootCADER = new Uint8Array(rootDerStr.length);
  for (let i = 0; i < rootDerStr.length; i++) rootCADER[i] = rootDerStr.charCodeAt(i) & 0xff;

  return {
    rootCADER,
    signingPFX: makeLeafPFX(
      'Unit Test Signer',
      { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
      '02'
    ),
    encryptionOnlyPFX: makeLeafPFX(
      'Unit Test Signer (ENC)',
      { name: 'keyUsage', keyEncipherment: true, dataEncipherment: true },
      '03'
    ),
  };
}

async function makeSamplePDFBytes(useObjectStreams: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([612, 792]);
  p1.drawText('Business Invoice #INV-2026-001', { x: 50, y: 720, size: 18 });
  const p2 = doc.addPage([612, 792]);
  p2.drawText('Terms and Conditions', { x: 50, y: 720, size: 14 });
  return await doc.save({ useObjectStreams });
}

describe('PDF Digital Signatures (DSC Verification & Incremental Signing)', () => {
  const password = 'test-dsc-password';
  const pki = createTestPKIWeb(password);

  it('bundles verified CCA India 2022 and emSign Root CA - G1 trust anchors', async () => {
    const roots = await getBuiltInCCARoots();
    expect(roots.length).toBe(2);
    const cca = roots.find((r) => r.subjectCN === 'CCA India 2022');
    expect(cca).toBeDefined();
    expect(cca?.sha256Fingerprint).toBe(
      '9A:3F:D3:17:67:98:E8:42:DD:CB:12:C2:62:F1:1C:FA:CC:A7:0A:8B:84:C6:EA:6F:DA:30:84:2A:95:A9:4C:D8'
    );
    expect(roots.some((r) => r.subjectCN === 'emSign Root CA - G1')).toBe(true);
  });

  it('distinguishes Signing vs Encryption-Only DSC certificates and blocks signing with Encryption-Only', async () => {
    const signingIds = await inspectPFXIdentitiesWeb(pki.signingPFX, password);
    expect(signingIds.length).toBe(1);
    expect(signingIds[0].isSigningCapable).toBe(true);
    expect(signingIds[0].isEncryptionOnly).toBe(false);
    expect(signingIds[0].certificate.displayName).toBe('Unit Test Signer');
    expect(signingIds[0].certificate.subjectOrg).toBe('Example Test Org');

    const encIds = await inspectPFXIdentitiesWeb(pki.encryptionOnlyPFX, password);
    expect(encIds.length).toBe(1);
    expect(encIds[0].isSigningCapable).toBe(false);
    expect(encIds[0].isEncryptionOnly).toBe(true);

    const pdf = await makeSamplePDFBytes(false);
    await expect(
      signPDFDigitally(pdf, {
        identity: encIds[0],
        pin: password,
        pfxBytes: pki.encryptionOnlyPFX,
        placement: { kind: 'invisible' },
        reason: 'Blocked',
        location: 'Mumbai',
        contactInfo: '',
        subFilter: 'adbe.pkcs7.detached',
      })
    ).rejects.toThrow(/Encryption-Only/i);
  });

  it.each([
    ['classic xref table', false],
    ['PDF 1.5+ /XRef stream', true],
  ])('signs, verifies, trusts, co-signs, and detects tampering on %s PDFs', async (_label, useObjStreams) => {
    const originalPDF = await makeSamplePDFBytes(useObjStreams);
    const [signer] = await inspectPFXIdentitiesWeb(pki.signingPFX, password);

    const signedOnce = await signPDFDigitally(originalPDF, {
      identity: signer,
      pin: password,
      pfxBytes: pki.signingPFX,
      placement: { kind: 'visible', pageIndex: 0, rect: { x: 0.6, y: 0.85, width: 0.34, height: 0.1 } },
      reason: 'Approved Invoice',
      location: 'Bengaluru, India',
      contactInfo: 'signer@example.test',
      subFilter: 'adbe.pkcs7.detached',
      handwrittenSignature: {
        id: 'hw-1',
        name: 'Test Signature',
        strokes: [[{ x: 0.08, y: 0.2 }, { x: 0.48, y: 0.05 }, { x: 0.9, y: 0.28 }]],
        aspectRatio: 2.6,
        createdAt: Date.now(),
      },
    });

    // Incremental update preserves original PDF bytes verbatim
    expect(signedOnce.length).toBeGreaterThan(originalPDF.length);
    expect(Buffer.compare(signedOnce.subarray(0, originalPDF.length), originalPDF)).toBe(0);

    // Must still parse cleanly with pdf-lib
    const reloaded = await PDFDocument.load(signedOnce);
    expect(reloaded.getPageCount()).toBe(2);

    // 1. Untrusted verification (intact math, root not trusted yet)
    const untrusted = await verifyPDFDigitalSignatures(signedOnce, { useBuiltInCCARoots: true });
    expect(untrusted.signatures.length).toBe(1);
    expect(untrusted.signatures[0].status).toBe('validUntrusted');
    expect(untrusted.signatures[0].digestMatches).toBe(true);
    expect(untrusted.signatures[0].cryptoSignatureValid).toBe(true);
    expect(untrusted.signatures[0].coversEntireDocument).toBe(true);
    expect(untrusted.signatures[0].displaySignerName).toBe('Unit Test Signer');
    expect(untrusted.signatures[0].reason).toBe('Approved Invoice');
    expect(untrusted.signatures[0].location).toBe('Bengaluru, India');

    // 2. Trusted verification when Root CA is trusted
    const trusted = await verifyPDFDigitalSignatures(signedOnce, {
      extraTrustedRoots: [pki.rootCADER],
      useBuiltInCCARoots: true,
    });
    expect(trusted.signatures[0].status).toBe('validTrusted');
    expect(trusted.signatures[0].isTrustedByUser).toBe(true);

    // 3. Co-signing (second incremental PAdES signature preserves signature 1!)
    const coSigned = await signPDFDigitally(signedOnce, {
      identity: signer,
      pin: password,
      pfxBytes: pki.signingPFX,
      placement: { kind: 'visible', pageIndex: 1, rect: { x: 0.06, y: 0.85, width: 0.34, height: 0.1 } },
      reason: 'Second Signatory',
      location: 'Mumbai, India',
      contactInfo: '',
      subFilter: 'ETSI.CAdES.detached',
    });

    const coReport = await verifyPDFDigitalSignatures(coSigned, {
      extraTrustedRoots: [pki.rootCADER],
    });
    expect(coReport.signatures.length).toBe(2);
    expect(coReport.signatures[0].digestMatches).toBe(true);
    expect(coReport.signatures[0].cryptoSignatureValid).toBe(true);
    expect(coReport.signatures[0].status).toBe('validModifiedAfterSigning');
    expect(coReport.signatures[1].digestMatches).toBe(true);
    expect(coReport.signatures[1].cryptoSignatureValid).toBe(true);
    expect(coReport.signatures[1].status).toBe('validTrusted');
    expect(coReport.signatures[1].subFilter).toBe('ETSI.CAdES.detached');

    // 4. Tamper detection: flipping 1 byte invalidates signature
    const tampered = new Uint8Array(signedOnce);
    tampered[25] ^= 0xff;
    const tamperedReport = await verifyPDFDigitalSignatures(tampered, {
      extraTrustedRoots: [pki.rootCADER],
    });
    expect(tamperedReport.signatures.length).toBe(1);
    expect(tamperedReport.signatures[0].status).toBe('invalid');
    expect(tamperedReport.signatures[0].digestMatches).toBe(false);
  });
});
