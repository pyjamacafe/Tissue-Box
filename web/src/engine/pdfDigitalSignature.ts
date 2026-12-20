import type * as ForgeNamespace from 'node-forge';
import type { PDFDict as PDFDictType } from 'pdf-lib';
import type { PDFNormalizedRect, SavedSignature } from '../types/model';
import { base64ToBytes, bytesToBase64 } from './wbCodec';
import { getDesktopBridge } from '../utils/desktopBridge';

type ForgeModule = typeof ForgeNamespace;

let forgePromise: Promise<ForgeModule> | null = null;
let nodeForgeLoaded = false;

/**
 * Dynamically imports `node-forge` on demand (ONLY for PFX/P12 certificate inspection or signing),
 * ensuring `node-forge` is never loaded on app startup or when opening/verifying unsigned PDFs.
 */
async function loadNodeForge(): Promise<ForgeModule> {
  if (!forgePromise) {
    forgePromise = import('node-forge').then((mod) => {
      nodeForgeLoaded = true;
      return ((mod as { default?: ForgeModule }).default ?? (mod as unknown as ForgeModule));
    });
  }
  return forgePromise;
}

/** Diagnostic/test helper reporting whether `node-forge` has been dynamically loaded. */
export function isNodeForgeLoaded(): boolean {
  return nodeForgeLoaded;
}

// MARK: - Public Data Models

export type PDFDigitalSignatureStatus =
  | 'validTrusted'
  | 'validUntrusted'
  | 'validExpired'
  | 'validModifiedAfterSigning'
  | 'invalid';

export type PDFSignatureSubFilter = 'adbe.pkcs7.detached' | 'ETSI.CAdES.detached';

export interface PDFCertificateKeyUsage {
  digitalSignature: boolean;
  nonRepudiation: boolean;
  keyEncipherment: boolean;
  dataEncipherment: boolean;
  keyAgreement: boolean;
  keyCertSign: boolean;
  cRLSign: boolean;
  displayNames: string[];
}

export interface PDFSignatureCertificateInfo {
  id: string;
  subjectCN: string;
  subjectOrg: string;
  subjectOU: string;
  subjectSerialNumber: string;
  subjectState: string;
  subjectCountry: string;
  subjectEmail: string;
  issuerCN: string;
  issuerOrg: string;
  serialHex: string;
  notBefore: string | null;
  notAfter: string | null;
  sha256Fingerprint: string;
  sha1Fingerprint: string;
  publicKeyAlgorithm: string;
  keySizeBits: number;
  keyUsage: PDFCertificateKeyUsage;
  hasKeyUsageExtension: boolean;
  isCA: boolean;
  isSigningCapable: boolean;
  isEncryptionOnly: boolean;
  displayName: string;
  issuerDisplayName: string;
  derBase64: string;
}

export interface PDFSignatureTimestampInfo {
  genTime: string;
  tsaName: string;
  hashAlgorithm: string;
  imprintMatchesSignature: boolean;
  tsaSignatureValid: boolean;
}

export interface PDFDigitalSignatureInfo {
  id: string;
  fieldName: string;
  pageIndex: number | null;
  rect: PDFNormalizedRect | null;
  subFilter: string;
  signerName: string;
  displaySignerName: string;
  reason: string;
  location: string;
  contactInfo: string;
  claimedSigningDate: string | null;
  cmsSigningDate: string | null;
  effectiveSigningDate: string | null;
  byteRange: number[];
  coversEntireDocument: boolean;
  hasSubsequentUpdates: boolean;
  digestAlgorithm: string;
  digestMatches: boolean;
  cryptoSignatureValid: boolean;
  isTrustedByOS: boolean;
  isTrustedByCCA: boolean;
  isTrustedByUser: boolean;
  isTrusted: boolean;
  trustSummary: string;
  certificate: PDFSignatureCertificateInfo | null;
  certificateChain: PDFSignatureCertificateInfo[];
  timestampInfo: PDFSignatureTimestampInfo | null;
  status: PDFDigitalSignatureStatus;
  statusLabel: string;
  statusShortBadge: string;
  statusMessage: string;
}

export interface PDFUnsignedSignatureField {
  id: string;
  fieldName: string;
  pageIndex: number;
  rect: PDFNormalizedRect;
}

export interface PDFSignatureVerificationReport {
  signatures: PDFDigitalSignatureInfo[];
  unsignedFields: PDFUnsignedSignatureField[];
  overallStatus: PDFDigitalSignatureStatus | null;
  bannerSummary: string;
  verifiedAt: string;
}

export interface PDFTrustedRootEntry {
  id: string;
  label: string;
  subjectCN: string;
  issuerCN: string;
  sha256Fingerprint: string;
  notAfter: string | null;
  derBase64: string;
  isBuiltInCCA: boolean;
}

export type PDFSigningIdentitySource = 'windowsStore' | 'pkcs11Token' | 'pfxFile';

export interface PDFSigningIdentity {
  id: string;
  source: PDFSigningIdentitySource;
  tokenLabel: string;
  thumbprint?: string; // Windows Cert Store SHA-1 thumbprint
  pkcs11LibraryPath?: string;
  pkcs11SlotID?: number;
  pkcs11ObjectIDHex?: string;
  certificate: PDFSignatureCertificateInfo;
  certificateChainDERBase64: string[];
  isSigningCapable: boolean;
  isEncryptionOnly: boolean;
}

export type PDFSignaturePlacement =
  | { kind: 'visible'; pageIndex: number; rect: PDFNormalizedRect }
  | { kind: 'existingField'; fieldName: string; pageIndex: number; rect: PDFNormalizedRect }
  | { kind: 'invisible' };

export interface PDFDigitalSignRequest {
  identity: PDFSigningIdentity;
  pin?: string;
  pfxBytes?: Uint8Array;
  placement: PDFSignaturePlacement;
  reason: string;
  location: string;
  contactInfo: string;
  subFilter: PDFSignatureSubFilter;
  handwrittenSignature?: SavedSignature | null;
  tsaURL?: string | null;
}

// MARK: - Well-Known OIDs

const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  timeStampToken: '1.2.840.113549.1.9.16.2.14',
  signingCertificateV2: '1.2.840.113549.1.9.16.2.47',

  sha1: '1.3.14.3.2.26',
  sha256: '2.16.840.1.101.3.4.2.1',
  sha384: '2.16.840.1.101.3.4.2.2',
  sha512: '2.16.840.1.101.3.4.2.3',

  rsaEncryption: '1.2.840.113549.1.1.1',
  sha1WithRSAEncryption: '1.2.840.113549.1.1.5',
  rsaPSS: '1.2.840.113549.1.1.10',
  sha256WithRSAEncryption: '1.2.840.113549.1.1.11',
  sha384WithRSAEncryption: '1.2.840.113549.1.1.12',
  sha512WithRSAEncryption: '1.2.840.113549.1.1.13',

  ecPublicKey: '1.2.840.10045.2.1',
  ecdsaWithSHA1: '1.2.840.10045.4.1',
  ecdsaWithSHA256: '1.2.840.10045.4.3.2',
  ecdsaWithSHA384: '1.2.840.10045.4.3.3',
  ecdsaWithSHA512: '1.2.840.10045.4.3.4',

  attrCN: '2.5.4.3',
  attrSerialNumber: '2.5.4.5',
  attrCountry: '2.5.4.6',
  attrState: '2.5.4.8',
  attrOrg: '2.5.4.10',
  attrOU: '2.5.4.11',
  attrEmail: '1.2.840.113549.1.9.1',

  extKeyUsage: '2.5.29.15',
  extBasicConstraints: '2.5.29.19',
  extSubjectKeyIdentifier: '2.5.29.14',
} as const;

const RESERVED_SIG_BYTES = 16_384;
const BYTE_RANGE_PLACEHOLDER = '[0 0000000000 0000000000 0000000000]';

// MARK: - Verified Built-in India CCA Root CA Certificates

const CCA_INDIA_2022_PEM = `-----BEGIN CERTIFICATE-----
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
-----END CERTIFICATE-----`;

const EMSIGN_ROOT_CA_G1_PEM = `-----BEGIN CERTIFICATE-----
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
-----END CERTIFICATE-----`;

const TRUSTED_ROOTS_STORAGE_KEY = 'TissueBox.TrustedPDFRoots.v1';
const TRUST_CCA_STORAGE_KEY = 'TissueBox.TrustBuiltInCCARoots.v1';

// MARK: - Byte & Crypto Utilities

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function bytesToHex(bytes: Uint8Array, upper = true, sep = ''): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i++) {
    const h = bytes[i].toString(16).padStart(2, '0');
    parts.push(upper ? h.toUpperCase() : h);
  }
  return parts.join(sep);
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length < 2) return null;
  const even = clean.length % 2 === 0 ? clean : clean + '0';
  const out = new Uint8Array(even.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(even.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}

function latin1ToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

async function computeDigestBytes(oid: string, data: Uint8Array): Promise<Uint8Array> {
  const algName =
    oid === OID.sha1
      ? 'SHA-1'
      : oid === OID.sha384
        ? 'SHA-384'
        : oid === OID.sha512
          ? 'SHA-512'
          : 'SHA-256';
  const buf = await globalThis.crypto.subtle.digest(algName, toArrayBuffer(data));
  return new Uint8Array(buf);
}

function digestDisplayName(oid: string): string {
  if (oid === OID.sha1) return 'SHA-1';
  if (oid === OID.sha256) return 'SHA-256';
  if (oid === OID.sha384) return 'SHA-384';
  if (oid === OID.sha512) return 'SHA-512';
  return oid;
}

// MARK: - ASN.1 BER/DER Reader & Canonical DER Writer

interface ASN1Node {
  tag: number;
  isConstructed: boolean;
  tagClass: number;
  tagNumber: number;
  headerStart: number;
  contentStart: number;
  contentEnd: number;
  totalEnd: number;
  isIndefiniteLength: boolean;
  children: ASN1Node[];
}

function parseASN1(data: Uint8Array): ASN1Node | null {
  const state = { offset: 0 };
  return parseASN1Node(data, state, data.length, 0);
}

function parseASN1Node(
  data: Uint8Array,
  state: { offset: number },
  limit: number,
  depth: number
): ASN1Node | null {
  if (depth > 32 || state.offset >= limit) return null;
  const start = state.offset;
  const tag = data[state.offset++];
  if ((tag & 0x1f) === 0x1f) {
    let guard = 0;
    while (state.offset < limit && guard < 6) {
      const b = data[state.offset++];
      guard++;
      if ((b & 0x80) === 0) break;
    }
  }
  if (state.offset >= limit) return null;

  const lengthByte = data[state.offset++];
  const isConstructed = (tag & 0x20) !== 0;

  if (lengthByte === 0x80) {
    if (!isConstructed) return null;
    const contentStart = state.offset;
    const children: ASN1Node[] = [];
    while (state.offset + 1 < limit) {
      if (data[state.offset] === 0x00 && data[state.offset + 1] === 0x00) {
        const contentEnd = state.offset;
        state.offset += 2;
        return {
          tag,
          isConstructed,
          tagClass: tag >> 6,
          tagNumber: tag & 0x1f,
          headerStart: start,
          contentStart,
          contentEnd,
          totalEnd: state.offset,
          isIndefiniteLength: true,
          children,
        };
      }
      const child = parseASN1Node(data, state, limit, depth + 1);
      if (!child) return null;
      children.push(child);
    }
    return null;
  }

  let contentLength = 0;
  if ((lengthByte & 0x80) === 0) {
    contentLength = lengthByte;
  } else {
    const numBytes = lengthByte & 0x7f;
    if (numBytes < 1 || numBytes > 4 || state.offset + numBytes > limit) return null;
    for (let i = 0; i < numBytes; i++) {
      contentLength = (contentLength << 8) | data[state.offset++];
    }
  }

  const contentStart = state.offset;
  const contentEnd = contentStart + contentLength;
  if (contentLength < 0 || contentEnd > limit) return null;
  state.offset = contentEnd;

  const children: ASN1Node[] = [];
  if (isConstructed) {
    const childState = { offset: contentStart };
    while (childState.offset < contentEnd) {
      const child = parseASN1Node(data, childState, contentEnd, depth + 1);
      if (!child) {
        children.length = 0;
        break;
      }
      children.push(child);
    }
  }

  return {
    tag,
    isConstructed,
    tagClass: tag >> 6,
    tagNumber: tag & 0x1f,
    headerStart: start,
    contentStart,
    contentEnd,
    totalEnd: contentEnd,
    isIndefiniteLength: false,
    children,
  };
}

function asn1Content(node: ASN1Node, src: Uint8Array): Uint8Array {
  return src.subarray(node.contentStart, node.contentEnd);
}

function asn1Raw(node: ASN1Node, src: Uint8Array): Uint8Array {
  return src.subarray(node.headerStart, node.totalEnd);
}

function asn1ContextChild(node: ASN1Node, num: number): ASN1Node | undefined {
  return node.children.find((c) => c.tagClass === 2 && c.tagNumber === num);
}

function decodeOID(node: ASN1Node, src: Uint8Array): string | null {
  if (node.tag !== 0x06) return null;
  const bytes = asn1Content(node, src);
  if (bytes.length === 0) return null;
  const first = bytes[0];
  const arc0 = Math.min(Math.floor(first / 40), 2);
  const arc1 = first - arc0 * 40;
  const parts: string[] = [String(arc0), String(arc1)];
  let val = 0;
  let inArc = false;
  for (let i = 1; i < bytes.length; i++) {
    const b = bytes[i];
    val = val * 128 + (b & 0x7f);
    inArc = true;
    if ((b & 0x80) === 0) {
      parts.push(String(val));
      val = 0;
      inArc = false;
    }
  }
  return inArc ? null : parts.join('.');
}

function decodeASN1String(node: ASN1Node, src: Uint8Array): string {
  const bytes = asn1Content(node, src);
  if (node.tag === 0x1e) {
    // BMPString (UTF-16BE)
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return bytesToLatin1(bytes);
  }
}

function decodeOctetString(node: ASN1Node, src: Uint8Array): Uint8Array | null {
  if (node.tag === 0x04) return asn1Content(node, src);
  if (node.tag === 0x24) {
    const chunks: Uint8Array[] = [];
    for (const c of node.children) {
      const part = decodeOctetString(c, src);
      if (part) chunks.push(part);
    }
    return concatBytes(chunks);
  }
  return null;
}

function decodeBitString(node: ASN1Node, src: Uint8Array): Uint8Array | null {
  if (node.tag !== 0x03) return null;
  const raw = asn1Content(node, src);
  if (raw.length < 1) return null;
  return raw.subarray(1);
}

function decodeIntegerHex(node: ASN1Node, src: Uint8Array): string {
  if (node.tag !== 0x02) return '';
  let bytes = asn1Content(node, src);
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
  return bytesToHex(bytes, true);
}

function decodeASN1Time(node: ASN1Node, src: Uint8Array): Date | null {
  if (node.tag !== 0x17 && node.tag !== 0x18) return null;
  const str = bytesToLatin1(asn1Content(node, src)).trim();
  const m =
    node.tag === 0x17
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(Z|[+-]\d{4})?$/.exec(str)
      : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?(Z|[+-]\d{4})?$/.exec(str);
  if (!m) return null;
  let year = Number.parseInt(m[1], 10);
  if (node.tag === 0x17) {
    year += year >= 50 ? 1900 : 2000;
  }
  const month = Number.parseInt(m[2], 10) - 1;
  const day = Number.parseInt(m[3], 10);
  const hour = Number.parseInt(m[4], 10);
  const min = Number.parseInt(m[5], 10);
  const sec = m[6] ? Number.parseInt(m[6], 10) : 0;
  let ts = Date.UTC(year, month, day, hour, min, sec);
  const tz = m[7];
  if (tz && tz !== 'Z' && tz.length === 5) {
    const sign = tz[0] === '+' ? 1 : -1;
    const tzH = Number.parseInt(tz.slice(1, 3), 10);
    const tzM = Number.parseInt(tz.slice(3, 5), 10);
    ts -= sign * (tzH * 60 + tzM) * 60_000;
  }
  return Number.isFinite(ts) ? new Date(ts) : null;
}

// Canonical DER Writers
function derLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Uint8Array): Uint8Array {
  const lenBytes = derLength(content.length);
  const out = new Uint8Array(1 + lenBytes.length + content.length);
  out[0] = tag;
  out.set(lenBytes, 1);
  out.set(content, 1 + lenBytes.length);
  return out;
}

function derNull(): Uint8Array {
  return new Uint8Array([0x05, 0x00]);
}

function derInteger(val: number): Uint8Array {
  if (val === 0) return new Uint8Array([0x02, 0x01, 0x00]);
  const bytes: number[] = [];
  let n = val;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  if (bytes[0] & 0x80) bytes.unshift(0x00);
  return derWrap(0x02, new Uint8Array(bytes));
}

function derUnsignedIntegerBytes(raw: Uint8Array): Uint8Array {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start++;
  let trimmed = raw.subarray(start);
  if (trimmed.length === 0) trimmed = new Uint8Array([0]);
  else if (trimmed[0] & 0x80) trimmed = concatBytes([new Uint8Array([0]), trimmed]);
  return derWrap(0x02, trimmed);
}

function derOID(oid: string): Uint8Array {
  const parts = oid.split('.').map((p) => Number.parseInt(p, 10));
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    if (v === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [v & 0x7f];
    v = Math.floor(v / 128);
    while (v > 0) {
      enc.unshift((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(...enc);
  }
  return derWrap(0x06, new Uint8Array(out));
}

function derOctetString(bytes: Uint8Array): Uint8Array {
  return derWrap(0x04, bytes);
}

function derSequence(elements: Uint8Array[]): Uint8Array {
  return derWrap(0x30, concatBytes(elements));
}

function derSet(elements: Uint8Array[]): Uint8Array {
  const sorted = [...elements].sort((a, b) => {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  });
  return derWrap(0x31, concatBytes(sorted));
}

function derContext(tagNum: number, content: Uint8Array, constructed = true): Uint8Array {
  return derWrap(0x80 | (constructed ? 0x20 : 0) | (tagNum & 0x1f), content);
}

function derUTCTime(date: Date): Uint8Array {
  const pad = (n: number) => String(n).padStart(2, '0');
  const str =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derWrap(0x17, latin1ToBytes(str));
}

function derAlgId(oid: string, includeNull = true): Uint8Array {
  return includeNull ? derSequence([derOID(oid), derNull()]) : derSequence([derOID(oid)]);
}

// MARK: - X.509 Certificate Parser & Chain Verifier

export function extractCertificatesFromInput(raw: Uint8Array): Uint8Array[] {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(raw);
  if (text.includes('-----BEGIN CERTIFICATE-----')) {
    const certs: Uint8Array[] = [];
    const blocks = text.split('-----BEGIN CERTIFICATE-----').slice(1);
    for (const block of blocks) {
      const endIdx = block.indexOf('-----END CERTIFICATE-----');
      if (endIdx < 0) continue;
      const b64 = block.slice(0, endIdx).replace(/\s+/g, '');
      try {
        const der = base64ToBytes(b64);
        if (der.length > 0) certs.push(der);
      } catch {
        // skip invalid block
      }
    }
    if (certs.length > 0) return certs;
  }
  return [raw];
}

function parseDN(nameNode: ASN1Node, src: Uint8Array): Record<string, string> {
  const map: Record<string, string> = {};
  if (nameNode.tag !== 0x30) return map;
  for (const rdn of nameNode.children) {
    if (rdn.tag !== 0x31) continue;
    for (const atv of rdn.children) {
      if (atv.tag !== 0x30 || atv.children.length < 2) continue;
      const oid = decodeOID(atv.children[0], src);
      if (!oid) continue;
      const val = decodeASN1String(atv.children[1], src).trim();
      if (!val) continue;
      map[oid] = map[oid] ? `${map[oid]}, ${val}` : val;
    }
  }
  return map;
}

interface ParsedX509Internal {
  info: PDFSignatureCertificateInfo;
  tbsBytes: Uint8Array;
  sigAlgOID: string;
  sigBytes: Uint8Array;
  spkiDER: Uint8Array;
  issuerDER: Uint8Array;
  subjectDER: Uint8Array;
  serialDER: Uint8Array;
  ski: Uint8Array | null;
}

async function parseX509Internal(rawInput: Uint8Array): Promise<ParsedX509Internal | null> {
  const der = extractCertificatesFromInput(rawInput)[0];
  if (!der || der.length < 32) return null;
  const root = parseASN1(der);
  if (!root || root.tag !== 0x30 || root.children.length < 3) return null;

  const tbs = root.children[0];
  const outerSigAlg = root.children[1];
  const outerSigBits = root.children[2];
  if (tbs.tag !== 0x30 || tbs.children.length < 6) return null;

  let idx = 0;
  if (tbs.children[0].tagClass === 2 && tbs.children[0].tagNumber === 0) idx++;
  if (tbs.children.length <= idx + 5) return null;

  const serialNode = tbs.children[idx++];
  idx++; // inner signature alg
  const issuerNode = tbs.children[idx++];
  const validityNode = tbs.children[idx++];
  const subjectNode = tbs.children[idx++];
  const spkiNode = tbs.children[idx++];

  const serialHex = decodeIntegerHex(serialNode, der);
  const issuerMap = parseDN(issuerNode, der);
  const subjectMap = parseDN(subjectNode, der);

  const notBeforeDate = validityNode.children[0] ? decodeASN1Time(validityNode.children[0], der) : null;
  const notAfterDate = validityNode.children[1] ? decodeASN1Time(validityNode.children[1], der) : null;

  // SubjectPublicKeyInfo algorithm & key size
  let publicKeyAlgorithm = 'Unknown';
  let keySizeBits = 0;
  if (spkiNode.children.length >= 2) {
    const algSeq = spkiNode.children[0];
    const algOID = algSeq.children[0] ? decodeOID(algSeq.children[0], der) : null;
    const pkBits = decodeBitString(spkiNode.children[1], der);
    if (algOID === OID.rsaEncryption) {
      publicKeyAlgorithm = 'RSA';
      if (pkBits) {
        const rsaSeq = parseASN1(pkBits);
        if (rsaSeq && rsaSeq.children[0] && rsaSeq.children[0].tag === 0x02) {
          let mod = asn1Content(rsaSeq.children[0], pkBits);
          while (mod.length > 1 && mod[0] === 0) mod = mod.subarray(1);
          keySizeBits = mod.length * 8;
        }
      }
    } else if (algOID === OID.ecPublicKey) {
      const curveOID = algSeq.children[1] ? decodeOID(algSeq.children[1], der) : null;
      if (curveOID === '1.2.840.10045.3.1.7') {
        publicKeyAlgorithm = 'ECDSA P-256';
        keySizeBits = 256;
      } else if (curveOID === '1.3.132.0.34') {
        publicKeyAlgorithm = 'ECDSA P-384';
        keySizeBits = 384;
      } else if (curveOID === '1.3.132.0.35') {
        publicKeyAlgorithm = 'ECDSA P-521';
        keySizeBits = 521;
      } else {
        publicKeyAlgorithm = 'ECDSA';
        keySizeBits = pkBits ? Math.max(0, (pkBits.length - 1) * 4) : 256;
      }
    }
  }

  let hasKeyUsageExtension = false;
  let isCA = false;
  let ski: Uint8Array | null = null;
  const keyUsage: PDFCertificateKeyUsage = {
    digitalSignature: false,
    nonRepudiation: false,
    keyEncipherment: false,
    dataEncipherment: false,
    keyAgreement: false,
    keyCertSign: false,
    cRLSign: false,
    displayNames: [],
  };

  const extWrapper = tbs.children.slice(idx).find((c) => c.tagClass === 2 && c.tagNumber === 3);
  const extSeq = extWrapper?.children[0];
  if (extSeq && extSeq.tag === 0x30) {
    for (const ext of extSeq.children) {
      if (ext.tag !== 0x30 || ext.children.length < 2) continue;
      const extOID = decodeOID(ext.children[0], der);
      const valBytes = decodeOctetString(ext.children[ext.children.length - 1], der);
      if (!extOID || !valBytes) continue;

      if (extOID === OID.extKeyUsage) {
        const kuNode = parseASN1(valBytes);
        const bits = kuNode ? decodeBitString(kuNode, valBytes) : null;
        if (bits && bits.length > 0) {
          hasKeyUsageExtension = true;
          const b0 = bits[0];
          keyUsage.digitalSignature = (b0 & 0x80) !== 0;
          keyUsage.nonRepudiation = (b0 & 0x40) !== 0;
          keyUsage.keyEncipherment = (b0 & 0x20) !== 0;
          keyUsage.dataEncipherment = (b0 & 0x10) !== 0;
          keyUsage.keyAgreement = (b0 & 0x08) !== 0;
          keyUsage.keyCertSign = (b0 & 0x04) !== 0;
          keyUsage.cRLSign = (b0 & 0x02) !== 0;
        }
      } else if (extOID === OID.extBasicConstraints) {
        const bcNode = parseASN1(valBytes);
        if (bcNode && bcNode.tag === 0x30 && bcNode.children[0]?.tag === 0x01) {
          const b = asn1Content(bcNode.children[0], valBytes);
          if (b.length > 0 && b[0] !== 0) isCA = true;
        }
      } else if (extOID === OID.extSubjectKeyIdentifier) {
        const skiNode = parseASN1(valBytes);
        if (skiNode) ski = decodeOctetString(skiNode, valBytes);
      }
    }
  }

  if (keyUsage.digitalSignature) keyUsage.displayNames.push('Digital Signature');
  if (keyUsage.nonRepudiation) keyUsage.displayNames.push('Non-Repudiation');
  if (keyUsage.keyEncipherment) keyUsage.displayNames.push('Key Encipherment');
  if (keyUsage.dataEncipherment) keyUsage.displayNames.push('Data Encipherment');
  if (keyUsage.keyAgreement) keyUsage.displayNames.push('Key Agreement');
  if (keyUsage.keyCertSign) keyUsage.displayNames.push('Certificate Signing');
  if (keyUsage.cRLSign) keyUsage.displayNames.push('CRL Signing');

  const isSigningCapable = hasKeyUsageExtension
    ? keyUsage.digitalSignature || keyUsage.nonRepudiation
    : !isCA;
  const isEncryptionOnly =
    hasKeyUsageExtension &&
    !isSigningCapable &&
    (keyUsage.keyEncipherment || keyUsage.dataEncipherment || keyUsage.keyAgreement);

  const sha256Bytes = await computeDigestBytes(OID.sha256, der);
  const sha1Bytes = await computeDigestBytes(OID.sha1, der);
  const sha256Fingerprint = bytesToHex(sha256Bytes, true, ':');
  const sha1Fingerprint = bytesToHex(sha1Bytes, true, ':');

  const subjectCN = subjectMap[OID.attrCN] ?? '';
  const subjectOrg = subjectMap[OID.attrOrg] ?? '';
  const subjectEmail = subjectMap[OID.attrEmail] ?? '';
  const issuerCN = issuerMap[OID.attrCN] ?? '';
  const issuerOrg = issuerMap[OID.attrOrg] ?? '';

  const displayName = subjectCN || subjectOrg || subjectEmail || `Certificate ${serialHex.slice(0, 12)}`;
  const issuerDisplayName = issuerCN || issuerOrg || 'Unknown Issuer';

  return {
    info: {
      id: sha256Fingerprint,
      subjectCN,
      subjectOrg,
      subjectOU: subjectMap[OID.attrOU] ?? '',
      subjectSerialNumber: subjectMap[OID.attrSerialNumber] ?? '',
      subjectState: subjectMap[OID.attrState] ?? '',
      subjectCountry: subjectMap[OID.attrCountry] ?? '',
      subjectEmail,
      issuerCN,
      issuerOrg,
      serialHex,
      notBefore: notBeforeDate ? notBeforeDate.toISOString() : null,
      notAfter: notAfterDate ? notAfterDate.toISOString() : null,
      sha256Fingerprint,
      sha1Fingerprint,
      publicKeyAlgorithm,
      keySizeBits,
      keyUsage,
      hasKeyUsageExtension,
      isCA,
      isSigningCapable,
      isEncryptionOnly,
      displayName,
      issuerDisplayName,
      derBase64: bytesToBase64(der),
    },
    tbsBytes: asn1Raw(tbs, der),
    sigAlgOID: outerSigAlg.children[0] ? decodeOID(outerSigAlg.children[0], der) ?? '' : '',
    sigBytes: decodeBitString(outerSigBits, der) ?? new Uint8Array(0),
    spkiDER: asn1Raw(spkiNode, der),
    issuerDER: asn1Raw(issuerNode, der),
    subjectDER: asn1Raw(subjectNode, der),
    serialDER: asn1Raw(serialNode, der),
    ski,
  };
}

export async function parseX509Certificate(raw: Uint8Array): Promise<PDFSignatureCertificateInfo | null> {
  const parsed = await parseX509Internal(raw);
  return parsed ? parsed.info : null;
}

// MARK: - Trust Store (India CCA Built-in + User LocalStorage Roots)

let cachedBuiltInCCARoots: PDFTrustedRootEntry[] | null = null;

export async function getBuiltInCCARoots(): Promise<PDFTrustedRootEntry[]> {
  if (cachedBuiltInCCARoots) return cachedBuiltInCCARoots;
  const specs: Array<[string, string]> = [
    ['CCA India 2022 (India PKI Root)', CCA_INDIA_2022_PEM],
    ['emSign Root CA - G1 (eMudhra)', EMSIGN_ROOT_CA_G1_PEM],
  ];
  const entries: PDFTrustedRootEntry[] = [];
  for (const [label, pem] of specs) {
    const parsed = await parseX509Certificate(latin1ToBytes(pem));
    if (parsed) {
      entries.push({
        id: parsed.sha256Fingerprint,
        label,
        subjectCN: parsed.displayName,
        issuerCN: parsed.issuerDisplayName,
        sha256Fingerprint: parsed.sha256Fingerprint,
        notAfter: parsed.notAfter,
        derBase64: parsed.derBase64,
        isBuiltInCCA: true,
      });
    }
  }
  cachedBuiltInCCARoots = entries;
  return entries;
}

export function isBuiltInCCATrustEnabled(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(TRUST_CCA_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setBuiltInCCATrustEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TRUST_CCA_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // ignore storage errors
  }
}

export function loadUserTrustedRoots(): PDFTrustedRootEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TRUSTED_ROOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PDFTrustedRootEntry[]) : [];
  } catch {
    return [];
  }
}

export async function addUserTrustedCertificate(
  rawBytes: Uint8Array,
  customLabel?: string
): Promise<PDFTrustedRootEntry[]> {
  const current = loadUserTrustedRoots();
  for (const der of extractCertificatesFromInput(rawBytes)) {
    const parsed = await parseX509Certificate(der);
    if (!parsed) continue;
    if (current.some((e) => e.sha256Fingerprint === parsed.sha256Fingerprint)) continue;
    current.push({
      id: parsed.sha256Fingerprint,
      label: customLabel?.trim() || parsed.displayName,
      subjectCN: parsed.displayName,
      issuerCN: parsed.issuerDisplayName,
      sha256Fingerprint: parsed.sha256Fingerprint,
      notAfter: parsed.notAfter,
      derBase64: parsed.derBase64,
      isBuiltInCCA: false,
    });
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TRUSTED_ROOTS_STORAGE_KEY, JSON.stringify(current));
    }
  } catch {
    // ignore
  }
  return current;
}

export function removeUserTrustedRoot(fingerprint: string): PDFTrustedRootEntry[] {
  const next = loadUserTrustedRoots().filter((e) => e.sha256Fingerprint !== fingerprint);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TRUSTED_ROOTS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore
  }
  return next;
}

// MARK: - Cryptographic Signature Verification (WebCrypto)

function unwrapDERSigToRawECDSA(derSig: Uint8Array, coordSize: number): Uint8Array | null {
  const seq = parseASN1(derSig);
  if (!seq || seq.tag !== 0x30 || seq.children.length < 2) return null;
  let r = asn1Content(seq.children[0], derSig);
  let s = asn1Content(seq.children[1], derSig);
  while (r.length > coordSize && r[0] === 0) r = r.subarray(1);
  while (s.length > coordSize && s[0] === 0) s = s.subarray(1);
  if (r.length > coordSize || s.length > coordSize) return null;
  const out = new Uint8Array(coordSize * 2);
  out.set(r, coordSize - r.length);
  out.set(s, coordSize * 2 - s.length);
  return out;
}

function wrapRawECDSAToDER(rawSig: Uint8Array): Uint8Array {
  if (rawSig.length > 0 && rawSig[0] === 0x30 && parseASN1(rawSig)) return rawSig;
  if (rawSig.length < 48 || rawSig.length % 2 !== 0) return rawSig;
  const half = rawSig.length / 2;
  return derSequence([
    derUnsignedIntegerBytes(rawSig.subarray(0, half)),
    derUnsignedIntegerBytes(rawSig.subarray(half)),
  ]);
}

async function verifySignatureWithSPKI(
  spkiDER: Uint8Array,
  publicKeyAlgorithm: string,
  message: Uint8Array,
  signature: Uint8Array,
  digestOID: string,
  sigAlgOID: string
): Promise<boolean> {
  const hashName =
    digestOID === OID.sha1 || sigAlgOID === OID.sha1WithRSAEncryption || sigAlgOID === OID.ecdsaWithSHA1
      ? 'SHA-1'
      : digestOID === OID.sha384 || sigAlgOID === OID.sha384WithRSAEncryption || sigAlgOID === OID.ecdsaWithSHA384
        ? 'SHA-384'
        : digestOID === OID.sha512 || sigAlgOID === OID.sha512WithRSAEncryption || sigAlgOID === OID.ecdsaWithSHA512
          ? 'SHA-512'
          : 'SHA-256';

  const isEC =
    publicKeyAlgorithm.toUpperCase().includes('EC') ||
    sigAlgOID === OID.ecdsaWithSHA256 ||
    sigAlgOID === OID.ecdsaWithSHA384 ||
    sigAlgOID === OID.ecdsaWithSHA512 ||
    sigAlgOID === OID.ecdsaWithSHA1;

  if (isEC) {
    const namedCurve = publicKeyAlgorithm.includes('384')
      ? 'P-384'
      : publicKeyAlgorithm.includes('521')
        ? 'P-521'
        : 'P-256';
    const coordSize = namedCurve === 'P-384' ? 48 : namedCurve === 'P-521' ? 66 : 32;
    try {
      const key = await globalThis.crypto.subtle.importKey(
        'spki',
        toArrayBuffer(spkiDER),
        { name: 'ECDSA', namedCurve },
        false,
        ['verify']
      );
      const rawSig = unwrapDERSigToRawECDSA(signature, coordSize) ?? signature;
      return await globalThis.crypto.subtle.verify(
        { name: 'ECDSA', hash: hashName },
        key,
        toArrayBuffer(rawSig),
        toArrayBuffer(message)
      );
    } catch {
      return false;
    }
  }

  // RSA-PSS or RSASSA-PKCS1-v1_5
  if (sigAlgOID === OID.rsaPSS) {
    const saltLen = hashName === 'SHA-512' ? 64 : hashName === 'SHA-384' ? 48 : hashName === 'SHA-1' ? 20 : 32;
    try {
      const key = await globalThis.crypto.subtle.importKey(
        'spki',
        toArrayBuffer(spkiDER),
        { name: 'RSA-PSS', hash: hashName },
        false,
        ['verify']
      );
      return await globalThis.crypto.subtle.verify(
        { name: 'RSA-PSS', saltLength: saltLen },
        key,
        toArrayBuffer(signature),
        toArrayBuffer(message)
      );
    } catch {
      return false;
    }
  }

  try {
    const key = await globalThis.crypto.subtle.importKey(
      'spki',
      toArrayBuffer(spkiDER),
      { name: 'RSASSA-PKCS1-v1_5', hash: hashName },
      false,
      ['verify']
    );
    return await globalThis.crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      toArrayBuffer(signature),
      toArrayBuffer(message)
    );
  } catch {
    return false;
  }
}

async function verifyCertificateIssuedBy(
  child: ParsedX509Internal,
  issuer: ParsedX509Internal
): Promise<boolean> {
  if (!bytesEqual(child.issuerDER, issuer.subjectDER)) return false;
  const sigAlg = child.sigAlgOID;
  const digestOID =
    sigAlg === OID.sha1WithRSAEncryption || sigAlg === OID.ecdsaWithSHA1
      ? OID.sha1
      : sigAlg === OID.sha384WithRSAEncryption || sigAlg === OID.ecdsaWithSHA384
        ? OID.sha384
        : sigAlg === OID.sha512WithRSAEncryption || sigAlg === OID.ecdsaWithSHA512
          ? OID.sha512
          : OID.sha256;
  return await verifySignatureWithSPKI(
    issuer.spkiDER,
    issuer.info.publicKeyAlgorithm,
    child.tbsBytes,
    child.sigBytes,
    digestOID,
    sigAlg
  );
}

async function chainsToTrustAnchors(
  orderedChain: ParsedX509Internal[],
  anchors: ParsedX509Internal[]
): Promise<boolean> {
  if (orderedChain.length === 0 || anchors.length === 0) return false;
  const anchorFingerprints = new Set(anchors.map((a) => a.info.sha256Fingerprint));

  // Direct fingerprint match on leaf or any already-verified chain member
  let current = orderedChain[0];
  if (anchorFingerprints.has(current.info.sha256Fingerprint)) return true;

  const intermediates = orderedChain.slice(1);
  const visited = new Set<string>([current.info.sha256Fingerprint]);

  for (let depth = 0; depth < 8; depth++) {
    // Try direct issuer among trusted anchors first
    for (const anchor of anchors) {
      if (await verifyCertificateIssuedBy(current, anchor)) {
        return true;
      }
    }
    // Otherwise step up to an intermediate CA in the embedded chain
    let nextIssuer: ParsedX509Internal | null = null;
    for (const cand of intermediates) {
      if (visited.has(cand.info.sha256Fingerprint)) continue;
      if (await verifyCertificateIssuedBy(current, cand)) {
        nextIssuer = cand;
        break;
      }
    }
    if (!nextIssuer) return false;
    if (anchorFingerprints.has(nextIssuer.info.sha256Fingerprint)) return true;
    visited.add(nextIssuer.info.sha256Fingerprint);
    current = nextIssuer;
  }
  return false;
}

// MARK: - CMS Verification & Building

interface CMSVerifyResult {
  digestAlgorithm: string;
  digestMatches: boolean;
  cryptoSignatureValid: boolean;
  cmsSigningDate: string | null;
  signerCertificate: PDFSignatureCertificateInfo | null;
  certificateChain: PDFSignatureCertificateInfo[];
  timestampInfo: PDFSignatureTimestampInfo | null;
  isTrustedByOS: boolean;
  isTrustedByCCA: boolean;
  isTrustedByUser: boolean;
  trustSummary: string;
}

async function verifyCMSSignedData(
  cmsDER: Uint8Array,
  signedBytes: Uint8Array,
  subFilter: string,
  extraTrustedRootDERs: Uint8Array[],
  useBuiltInCCA: boolean
): Promise<CMSVerifyResult> {
  const outerNode = parseASN1(cmsDER);
  const trimmed = outerNode ? cmsDER.subarray(0, outerNode.totalEnd) : cmsDER;

  const contentInfo = parseASN1(trimmed);
  const sdWrap = contentInfo ? asn1ContextChild(contentInfo, 0) : undefined;
  const signedData = sdWrap?.children[0];

  if (
    !contentInfo ||
    contentInfo.tag !== 0x30 ||
    contentInfo.children.length < 2 ||
    decodeOID(contentInfo.children[0], trimmed) !== OID.signedData ||
    !signedData ||
    signedData.tag !== 0x30 ||
    signedData.children.length < 4
  ) {
    return {
      digestAlgorithm: 'Unknown',
      digestMatches: false,
      cryptoSignatureValid: false,
      cmsSigningDate: null,
      signerCertificate: null,
      certificateChain: [],
      timestampInfo: null,
      isTrustedByOS: false,
      isTrustedByCCA: false,
      isTrustedByUser: false,
      trustSummary: 'Malformed CMS/PKCS#7 signature container',
    };
  }

  // Parse embedded certificates
  const parsedCerts: ParsedX509Internal[] = [];
  const certsWrap = asn1ContextChild(signedData, 0);
  if (certsWrap) {
    for (const cNode of certsWrap.children) {
      const parsed = await parseX509Internal(asn1Raw(cNode, trimmed));
      if (parsed) parsedCerts.push(parsed);
    }
  }

  // Optional encapsulated content (for adbe.pkcs7.sha1)
  const encapNode = signedData.children[2];
  let encapContent: Uint8Array | null = null;
  const eWrap = asn1ContextChild(encapNode, 0);
  if (eWrap?.children[0]) {
    encapContent = decodeOctetString(eWrap.children[0], trimmed);
  }

  const signerInfosSet = [...signedData.children].reverse().find((c) => c.tag === 0x31);
  const signerInfo = signerInfosSet?.children[0];
  if (!signerInfo || signerInfo.tag !== 0x30 || signerInfo.children.length < 5) {
    return {
      digestAlgorithm: 'Unknown',
      digestMatches: false,
      cryptoSignatureValid: false,
      cmsSigningDate: null,
      signerCertificate: parsedCerts[0]?.info ?? null,
      certificateChain: parsedCerts.map((c) => c.info),
      timestampInfo: null,
      isTrustedByOS: false,
      isTrustedByCCA: false,
      isTrustedByUser: false,
      trustSummary: 'Missing SignerInfo inside CMS signature',
    };
  }

  const sidNode = signerInfo.children[1];
  const digestAlgNode = signerInfo.children[2];
  const digestOID =
    (digestAlgNode.children[0] ? decodeOID(digestAlgNode.children[0], trimmed) : null) ?? OID.sha256;

  let cursor = 3;
  let signedAttrsNode: ASN1Node | null = null;
  if (
    cursor < signerInfo.children.length &&
    signerInfo.children[cursor].tagClass === 2 &&
    signerInfo.children[cursor].tagNumber === 0
  ) {
    signedAttrsNode = signerInfo.children[cursor++];
  }

  const sigAlgNode = signerInfo.children[cursor++];
  const sigValueNode = signerInfo.children[cursor++];
  const unsignedAttrsNode =
    cursor < signerInfo.children.length &&
    signerInfo.children[cursor].tagClass === 2 &&
    signerInfo.children[cursor].tagNumber === 1
      ? signerInfo.children[cursor]
      : null;

  const sigAlgOID =
    (sigAlgNode?.children[0] ? decodeOID(sigAlgNode.children[0], trimmed) : null) ?? OID.rsaEncryption;
  const signatureBytes = sigValueNode ? decodeOctetString(sigValueNode, trimmed) ?? new Uint8Array(0) : new Uint8Array(0);

  // Match signer certificate
  let signerInternal: ParsedX509Internal | undefined;
  if (sidNode.tag === 0x30 && sidNode.children.length >= 2) {
    const targetIssuerDER = asn1Raw(sidNode.children[0], trimmed);
    const targetSerial = decodeIntegerHex(sidNode.children[1], trimmed);
    signerInternal =
      parsedCerts.find((c) => bytesEqual(c.issuerDER, targetIssuerDER) && c.info.serialHex === targetSerial) ??
      parsedCerts.find((c) => c.info.serialHex === targetSerial && !c.info.isCA);
  } else if (sidNode.tagClass === 2 && sidNode.tagNumber === 0) {
    const targetSKI = asn1Content(sidNode, trimmed);
    signerInternal = parsedCerts.find((c) => c.ski && bytesEqual(c.ski, targetSKI));
  }
  signerInternal = signerInternal ?? parsedCerts.find((c) => !c.info.isCA) ?? parsedCerts[0];

  const orderedInternal = signerInternal
    ? [signerInternal, ...parsedCerts.filter((c) => c.info.sha256Fingerprint !== signerInternal!.info.sha256Fingerprint)]
    : parsedCerts;

  // Verify ByteRange digest
  const computedDigest = await computeDigestBytes(digestOID, signedBytes);
  let digestMatches = false;
  let cmsSigningDate: string | null = null;

  if (signedAttrsNode) {
    let attrMsgDigest: Uint8Array | null = null;
    for (const attr of signedAttrsNode.children) {
      if (attr.tag !== 0x30 || attr.children.length < 2) continue;
      const aOID = decodeOID(attr.children[0], trimmed);
      const firstVal = attr.children[1].children[0];
      if (!firstVal) continue;
      if (aOID === OID.messageDigest) {
        attrMsgDigest = decodeOctetString(firstVal, trimmed);
      } else if (aOID === OID.signingTime) {
        const dt = decodeASN1Time(firstVal, trimmed);
        if (dt) cmsSigningDate = dt.toISOString();
      }
    }
    if (attrMsgDigest) {
      if (subFilter === 'adbe.pkcs7.sha1' && encapContent) {
        const pdfSHA1 = await computeDigestBytes(OID.sha1, signedBytes);
        const eDigest = await computeDigestBytes(digestOID, encapContent);
        digestMatches = bytesEqual(encapContent, pdfSHA1) && bytesEqual(attrMsgDigest, eDigest);
      } else {
        digestMatches = bytesEqual(attrMsgDigest, computedDigest);
      }
    }
  } else if (subFilter === 'adbe.pkcs7.sha1' && encapContent) {
    const pdfSHA1 = await computeDigestBytes(OID.sha1, signedBytes);
    digestMatches = bytesEqual(encapContent, pdfSHA1);
  } else {
    digestMatches = true;
  }

  // Verify cryptographic signature
  let cryptoSignatureValid = false;
  if (signerInternal && signatureBytes.length > 0) {
    if (signedAttrsNode) {
      if (!signedAttrsNode.isIndefiniteLength) {
        const rawAttrs = new Uint8Array(asn1Raw(signedAttrsNode, trimmed));
        rawAttrs[0] = 0x31; // Replace [0] IMPLICIT with universal SET
        cryptoSignatureValid = await verifySignatureWithSPKI(
          signerInternal.spkiDER,
          signerInternal.info.publicKeyAlgorithm,
          rawAttrs,
          signatureBytes,
          digestOID,
          sigAlgOID
        );
      }
      if (!cryptoSignatureValid) {
        const canonicalSet = derSet(signedAttrsNode.children.map((c) => asn1Raw(c, trimmed)));
        cryptoSignatureValid = await verifySignatureWithSPKI(
          signerInternal.spkiDER,
          signerInternal.info.publicKeyAlgorithm,
          canonicalSet,
          signatureBytes,
          digestOID,
          sigAlgOID
        );
      }
    } else {
      const target = (subFilter === 'adbe.pkcs7.sha1' && encapContent ? encapContent : null) ?? signedBytes;
      cryptoSignatureValid = await verifySignatureWithSPKI(
        signerInternal.spkiDER,
        signerInternal.info.publicKeyAlgorithm,
        target,
        signatureBytes,
        digestOID,
        sigAlgOID
      );
    }
  }

  // Parse optional RFC 3161 TimeStampToken in unsignedAttrs
  let timestampInfo: PDFSignatureTimestampInfo | null = null;
  if (unsignedAttrsNode) {
    for (const attr of unsignedAttrsNode.children) {
      if (attr.tag !== 0x30 || attr.children.length < 2) continue;
      if (decodeOID(attr.children[0], trimmed) !== OID.timeStampToken) continue;
      const tokenNode = attr.children[1]?.children[0];
      if (!tokenNode) continue;
      const tsDER = asn1Raw(tokenNode, trimmed);
      const tsCI = parseASN1(tsDER);
      const tsSD = tsCI ? asn1ContextChild(tsCI, 0)?.children[0] : undefined;
      const tsEWrap = tsSD?.children[2] ? asn1ContextChild(tsSD.children[2], 0) : undefined;
      const tstBytes = tsEWrap?.children[0] ? decodeOctetString(tsEWrap.children[0], tsDER) : null;
      const tstInfo = tstBytes ? parseASN1(tstBytes) : null;
      if (!tstBytes || !tstInfo || tstInfo.children.length < 5) continue;
      const msgImprint = tstInfo.children[2];
      const genTime = decodeASN1Time(tstInfo.children[4], tstBytes);
      if (!genTime) continue;

      const hashOID =
        (msgImprint.children[0]?.children[0] ? decodeOID(msgImprint.children[0].children[0], tstBytes) : null) ??
        OID.sha256;
      const expectedImprint = msgImprint.children[1] ? decodeOctetString(msgImprint.children[1], tstBytes) : null;
      const actualImprint = await computeDigestBytes(hashOID, signatureBytes);
      const imprintMatches = Boolean(expectedImprint && bytesEqual(actualImprint, expectedImprint));

      let tsaName = 'Timestamp Authority';
      let tsaSigValid = false;
      const tsCerts = tsSD ? asn1ContextChild(tsSD, 0) : undefined;
      if (tsCerts?.children[0]) {
        const parsedTSA = await parseX509Certificate(asn1Raw(tsCerts.children[0], tsDER));
        if (parsedTSA) tsaName = parsedTSA.displayName;
        const tsCheck = await verifyCMSSignedData(tsDER, tstBytes, 'adbe.pkcs7.detached', [], false);
        tsaSigValid = tsCheck.cryptoSignatureValid;
      }
      timestampInfo = {
        genTime: genTime.toISOString(),
        tsaName,
        hashAlgorithm: digestDisplayName(hashOID),
        imprintMatchesSignature: imprintMatches,
        tsaSignatureValid: tsaSigValid,
      };
      break;
    }
  }

  // Evaluate Trust: Built-in India CCA + User Custom Roots + Optional OS Trust Store (Electron Desktop)
  let isTrustedByCCA = false;
  if (useBuiltInCCA && orderedInternal.length > 0) {
    const ccaRoots = await getBuiltInCCARoots();
    const parsedCCA = (
      await Promise.all(ccaRoots.map((r) => parseX509Internal(base64ToBytes(r.derBase64))))
    ).filter((x): x is ParsedX509Internal => x !== null);
    isTrustedByCCA = await chainsToTrustAnchors(orderedInternal, parsedCCA);
  }

  let isTrustedByUser = false;
  const userRoots = loadUserTrustedRoots();
  const userRootDERs = [...userRoots.map((r) => base64ToBytes(r.derBase64)), ...extraTrustedRootDERs];
  if (userRootDERs.length > 0 && orderedInternal.length > 0) {
    const parsedUser = (await Promise.all(userRootDERs.map((d) => parseX509Internal(d)))).filter(
      (x): x is ParsedX509Internal => x !== null
    );
    isTrustedByUser = await chainsToTrustAnchors(orderedInternal, parsedUser);
  }

  let isTrustedByOS = false;
  const bridge = getDesktopBridge();
  if (bridge?.verifyCertificateChainWithOS && orderedInternal.length > 0) {
    try {
      const osRes = await bridge.verifyCertificateChainWithOS(
        orderedInternal.map((c) => c.info.derBase64)
      );
      isTrustedByOS = Boolean(osRes?.trusted);
    } catch {
      isTrustedByOS = false;
    }
  }

  const issuerLabel = signerInternal?.info.issuerDisplayName ?? 'Unknown Issuer';
  const trustSummary =
    isTrustedByCCA && isTrustedByOS
      ? 'Trusted via India CCA PKI & System Trust Store'
      : isTrustedByCCA
        ? `Trusted via India CCA Root CA (${issuerLabel})`
        : isTrustedByOS
          ? `Trusted via System Trust Store (${issuerLabel})`
          : isTrustedByUser
            ? 'Trusted via your Trusted Certificates list'
            : `Issuer “${issuerLabel}” is not yet in your Trusted Certificates`;

  return {
    digestAlgorithm: digestDisplayName(digestOID),
    digestMatches,
    cryptoSignatureValid,
    cmsSigningDate,
    signerCertificate: signerInternal?.info ?? null,
    certificateChain: orderedInternal.map((c) => c.info),
    timestampInfo,
    isTrustedByOS,
    isTrustedByCCA,
    isTrustedByUser,
    trustSummary,
  };
}

export async function buildSignedAttributesDER(
  documentDigestSHA256: Uint8Array,
  signerCertDER: Uint8Array,
  signingDate: Date
): Promise<Uint8Array> {
  const certHash = await computeDigestBytes(OID.sha256, signerCertDER);
  const essCertIDv2 = derSequence([derOctetString(certHash)]);
  const signingCertV2 = derSequence([derSequence([essCertIDv2])]);

  return derSet([
    derSequence([derOID(OID.contentType), derSet([derOID(OID.data)])]),
    derSequence([derOID(OID.signingTime), derSet([derUTCTime(signingDate)])]),
    derSequence([derOID(OID.messageDigest), derSet([derOctetString(documentDigestSHA256)])]),
    derSequence([derOID(OID.signingCertificateV2), derSet([signingCertV2])]),
  ]);
}

export async function assembleCMSSignedDataDER(params: {
  signedAttrsDER: Uint8Array;
  signatureBytes: Uint8Array;
  signatureAlgorithmOID: string;
  includeNullSigParam: boolean;
  certificateChainDER: Uint8Array[];
  timestampTokenDER?: Uint8Array | null;
}): Promise<Uint8Array> {
  const leafDER = params.certificateChainDER[0];
  const parsedLeaf = leafDER ? await parseX509Internal(leafDER) : null;
  if (!parsedLeaf) {
    throw new Error('Could not parse signing certificate DER.');
  }

  const parsedAttrs = parseASN1(params.signedAttrsDER);
  if (!parsedAttrs || parsedAttrs.tag !== 0x31) {
    throw new Error('Invalid SignedAttributes DER.');
  }

  const implicitSignedAttrs = derContext(0, asn1Content(parsedAttrs, params.signedAttrsDER), true);
  const sha256Alg = derAlgId(OID.sha256, true);
  const sigAlg = derAlgId(params.signatureAlgorithmOID, params.includeNullSigParam);
  const issuerAndSerial = derSequence([parsedLeaf.issuerDER, parsedLeaf.serialDER]);

  const signerInfoElems: Uint8Array[] = [
    derInteger(1),
    issuerAndSerial,
    sha256Alg,
    implicitSignedAttrs,
    sigAlg,
    derOctetString(params.signatureBytes),
  ];

  if (params.timestampTokenDER && params.timestampTokenDER.length > 0) {
    const tsAttr = derSequence([
      derOID(OID.timeStampToken),
      derSet([params.timestampTokenDER]),
    ]);
    signerInfoElems.push(derContext(1, tsAttr, true));
  }

  // Deduplicate cert chain preserving leaf first
  const seen = new Set<string>();
  const uniqueCerts: Uint8Array[] = [];
  for (const c of params.certificateChainDER) {
    const b64 = bytesToBase64(c);
    if (!seen.has(b64)) {
      seen.add(b64);
      uniqueCerts.push(c);
    }
  }

  const signedData = derSequence([
    derInteger(1),
    derSet([sha256Alg]),
    derSequence([derOID(OID.data)]),
    derContext(0, concatBytes(uniqueCerts), true),
    derSet([derSequence(signerInfoElems)]),
  ]);

  return derSequence([derOID(OID.signedData), derContext(0, signedData, true)]);
}

// MARK: - PDF Low-Level Signature Verification Entry Point

function statusLabels(status: PDFDigitalSignatureStatus): { label: string; shortBadge: string } {
  switch (status) {
    case 'validTrusted':
      return { label: 'Valid & Trusted', shortBadge: 'Verified' };
    case 'validUntrusted':
      return { label: 'Valid (Signer Unknown)', shortBadge: 'Unverified Identity' };
    case 'validExpired':
      return { label: 'Valid (Certificate Expired)', shortBadge: 'Expired Cert' };
    case 'validModifiedAfterSigning':
      return { label: 'Valid (Updated After Signing)', shortBadge: 'Modified After' };
    case 'invalid':
      return { label: 'Invalid Signature', shortBadge: 'Invalid' };
  }
}

export async function verifyPDFDigitalSignatures(
  pdfBytesOrBase64: Uint8Array | string,
  options?: { extraTrustedRoots?: Uint8Array[]; useBuiltInCCARoots?: boolean }
): Promise<PDFSignatureVerificationReport> {
  const pdfBytes =
    typeof pdfBytesOrBase64 === 'string' ? base64ToBytes(pdfBytesOrBase64) : pdfBytesOrBase64;
  if (!pdfBytes || pdfBytes.length === 0) {
    return {
      signatures: [],
      unsignedFields: [],
      overallStatus: null,
      bannerSummary: '',
      verifiedAt: new Date().toISOString(),
    };
  }

  // Fast byte pre-scan: skip pdf-lib parsing and crypto verification entirely on unsigned PDFs.
  if (!hasPDFSignatureMarkers(pdfBytes)) {
    return {
      signatures: [],
      unsignedFields: [],
      overallStatus: null,
      bannerSummary: '',
      verifiedAt: new Date().toISOString(),
    };
  }

  const useBuiltInCCA = options?.useBuiltInCCARoots ?? isBuiltInCCATrustEnabled();
  const extraRoots = options?.extraTrustedRoots ?? [];

  const rawSigs = scanRawPDFSignatures(pdfBytes);
  const hasSigMarker = indexOfBytes(pdfBytes, SIG_MARKER_BYTES, 0, pdfBytes.length) >= 0;
  const widgetInfo =
    rawSigs.length > 0 || hasSigMarker
      ? await extractSignatureWidgetsWithPdfLib(pdfBytes)
      : { signedWidgets: [], unsignedFields: [] };

  const signatures: PDFDigitalSignatureInfo[] = [];

  for (let i = 0; i < rawSigs.length; i++) {
    const raw = rawSigs[i];
    const [o1, l1, o2, l2] = raw.byteRange;
    const validRange =
      raw.byteRange.length === 4 &&
      o1 === 0 &&
      l1 > 0 &&
      o2 > l1 &&
      l2 > 0 &&
      o1 + l1 <= pdfBytes.length &&
      o2 <= pdfBytes.length &&
      o2 + l2 <= pdfBytes.length &&
      pdfBytes[o1 + l1] === 0x3c && // '<'
      pdfBytes[o2 - 1] === 0x3e; // '>'

    let coversEntireDocument = false;
    let hasSubsequentUpdates = false;
    let cmsResult: CMSVerifyResult;

    if (validRange) {
      const signedBytes = concatBytes([
        pdfBytes.subarray(o1, o1 + l1),
        pdfBytes.subarray(o2, o2 + l2),
      ]);
      const trailing = pdfBytes.subarray(o2 + l2);
      const onlyWs = trailing.every((b) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x00);
      coversEntireDocument = onlyWs;
      hasSubsequentUpdates = !onlyWs;

      const cmsDER = hexToBytes(raw.contentsHex);
      if (cmsDER && cmsDER.length > 0) {
        cmsResult = await verifyCMSSignedData(cmsDER, signedBytes, raw.subFilter, extraRoots, useBuiltInCCA);
      } else {
        cmsResult = {
          digestAlgorithm: 'Unknown',
          digestMatches: false,
          cryptoSignatureValid: false,
          cmsSigningDate: null,
          signerCertificate: null,
          certificateChain: [],
          timestampInfo: null,
          isTrustedByOS: false,
          isTrustedByCCA: false,
          isTrustedByUser: false,
          trustSummary: 'Empty or unreadable signature contents',
        };
      }
    } else {
      cmsResult = {
        digestAlgorithm: 'Unknown',
        digestMatches: false,
        cryptoSignatureValid: false,
        cmsSigningDate: null,
        signerCertificate: null,
        certificateChain: [],
        timestampInfo: null,
        isTrustedByOS: false,
        isTrustedByCCA: false,
        isTrustedByUser: false,
        trustSummary: 'Invalid or corrupted /ByteRange',
      };
    }

    const matchedWidget =
      (raw.fieldName && widgetInfo.signedWidgets.find((w) => w.fieldName === raw.fieldName)) ||
      widgetInfo.signedWidgets[i] ||
      null;
    const fieldName = raw.fieldName || matchedWidget?.fieldName || `Signature ${i + 1}`;
    const claimedDate = parsePDFDate(raw.dateString);
    const now = Date.now();
    const certNotAfterMs = cmsResult.signerCertificate?.notAfter
      ? Date.parse(cmsResult.signerCertificate.notAfter)
      : Number.NaN;
    const certExpired = Number.isFinite(certNotAfterMs) && now > certNotAfterMs;
    const tsValid = Boolean(
      cmsResult.timestampInfo?.imprintMatchesSignature && cmsResult.timestampInfo?.tsaSignatureValid
    );
    const certValidAtTs =
      tsValid &&
      cmsResult.timestampInfo &&
      Number.isFinite(certNotAfterMs) &&
      Date.parse(cmsResult.timestampInfo.genTime) <= certNotAfterMs;

    let status: PDFDigitalSignatureStatus;
    let statusMessage: string;

    if (!validRange || !cmsResult.digestMatches || !cmsResult.cryptoSignatureValid) {
      status = 'invalid';
      statusMessage = !validRange
        ? 'Signature ByteRange is malformed or corrupted.'
        : !cmsResult.digestMatches
          ? 'Document contents have been modified or corrupted since this signature was applied.'
          : 'Cryptographic signature verification failed against the embedded certificate.';
    } else if (hasSubsequentUpdates) {
      status = 'validModifiedAfterSigning';
      statusMessage =
        i < rawSigs.length - 1
          ? 'Valid at signing time; subsequent incremental update(s) (such as a counter-signature) were appended.'
          : 'Valid for its signed revision, but incremental changes were appended after signing.';
    } else if (certExpired && !certValidAtTs) {
      status = 'validExpired';
      statusMessage =
        'Document is unmodified and signature math is valid, but the signing certificate has expired.';
    } else if (cmsResult.isTrustedByOS || cmsResult.isTrustedByCCA || cmsResult.isTrustedByUser) {
      status = 'validTrusted';
      statusMessage = `Document has not been modified since this signature was applied. ${cmsResult.trustSummary}.`;
    } else {
      status = 'validUntrusted';
      statusMessage = `Document is unmodified and signature math is valid, but signer identity is not yet trusted. ${cmsResult.trustSummary}.`;
    }

    const { label, shortBadge } = statusLabels(status);
    const displaySignerName = cmsResult.signerCertificate?.displayName || raw.name || fieldName;
    const effectiveSigningDate = cmsResult.timestampInfo?.genTime ?? cmsResult.cmsSigningDate ?? claimedDate;

    signatures.push({
      id: `sig-${i}-${raw.byteRange.join('-')}`,
      fieldName,
      pageIndex: matchedWidget?.pageIndex ?? null,
      rect: matchedWidget?.rect ?? null,
      subFilter: raw.subFilter || 'adbe.pkcs7.detached',
      signerName: raw.name,
      displaySignerName,
      reason: raw.reason,
      location: raw.location,
      contactInfo: raw.contactInfo,
      claimedSigningDate: claimedDate,
      cmsSigningDate: cmsResult.cmsSigningDate,
      effectiveSigningDate,
      byteRange: raw.byteRange,
      coversEntireDocument,
      hasSubsequentUpdates,
      digestAlgorithm: cmsResult.digestAlgorithm,
      digestMatches: cmsResult.digestMatches,
      cryptoSignatureValid: cmsResult.cryptoSignatureValid,
      isTrustedByOS: cmsResult.isTrustedByOS,
      isTrustedByCCA: cmsResult.isTrustedByCCA,
      isTrustedByUser: cmsResult.isTrustedByUser,
      isTrusted: cmsResult.isTrustedByOS || cmsResult.isTrustedByCCA || cmsResult.isTrustedByUser,
      trustSummary: cmsResult.trustSummary,
      certificate: cmsResult.signerCertificate,
      certificateChain: cmsResult.certificateChain,
      timestampInfo: cmsResult.timestampInfo,
      status,
      statusLabel: label,
      statusShortBadge: shortBadge,
      statusMessage,
    });
  }

  let overallStatus: PDFDigitalSignatureStatus | null = null;
  if (signatures.length > 0) {
    if (signatures.some((s) => s.status === 'invalid')) overallStatus = 'invalid';
    else if (signatures.some((s) => s.status === 'validModifiedAfterSigning'))
      overallStatus = 'validModifiedAfterSigning';
    else if (signatures.some((s) => s.status === 'validExpired')) overallStatus = 'validExpired';
    else if (signatures.some((s) => s.status === 'validUntrusted')) overallStatus = 'validUntrusted';
    else overallStatus = 'validTrusted';
  }

  let bannerSummary = '';
  if (overallStatus) {
    const n = signatures.length;
    const plural = n === 1 ? 'signature' : 'signatures';
    if (overallStatus === 'validTrusted') {
      bannerSummary =
        n === 1
          ? `Signed by ${signatures[0].displaySignerName} — Valid & Trusted`
          : `All ${n} digital ${plural} are valid and trusted`;
    } else if (overallStatus === 'validUntrusted') {
      bannerSummary =
        n === 1
          ? `Signed by ${signatures[0].displaySignerName} — Document intact, signer identity not yet trusted`
          : `${n} ${plural} intact — at least one signer identity is not yet trusted`;
    } else if (overallStatus === 'validExpired') {
      bannerSummary = 'Document intact — signing certificate has expired';
    } else if (overallStatus === 'validModifiedAfterSigning') {
      bannerSummary = 'Signed, with subsequent incremental updates appended';
    } else {
      bannerSummary = 'Invalid digital signature — document may have been altered';
    }
  }

  return {
    signatures,
    unsignedFields: widgetInfo.unsignedFields,
    overallStatus,
    bannerSummary,
    verifiedAt: new Date().toISOString(),
  };
}

// MARK: - PFX / P12 Software Certificate Inspection & Signing (Browser + Desktop)

export async function inspectPFXIdentitiesWeb(
  pfxBytes: Uint8Array,
  password: string
): Promise<PDFSigningIdentity[]> {
  if (!pfxBytes || pfxBytes.length === 0) {
    throw new Error('PFX / P12 file is empty.');
  }
  const forge = await loadNodeForge();
  let p12: ForgeNamespace.pkcs12.Pkcs12Pfx;
  try {
    const derStr = bytesToLatin1(pfxBytes);
    const asn1 = forge.asn1.fromDer(derStr);
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('invalid password') || msg.toLowerCase().includes('mac')) {
      throw new Error('Incorrect PFX / P12 password.');
    }
    throw new Error(`Could not open PFX / P12 archive: ${msg}`);
  }

  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];

  const allCerts: Array<{ cert: PDFSignatureCertificateInfo; localKeyId?: string; der: Uint8Array }> = [];
  for (const bag of certBags) {
    if (!bag.cert) continue;
    const derStr = forge.asn1.toDer(forge.pki.certificateToAsn1(bag.cert)).getBytes();
    const der = latin1ToBytes(derStr);
    const parsed = await parseX509Certificate(der);
    if (!parsed) continue;
    const localKeyId = bag.attributes?.localKeyId?.[0] as string | undefined;
    allCerts.push({ cert: parsed, localKeyId, der });
  }

  const keyIds = new Set(
    keyBags
      .map((b) => b.attributes?.localKeyId?.[0] as string | undefined)
      .filter((x): x is string => Boolean(x))
  );

  const identities: PDFSigningIdentity[] = [];
  for (const entry of allCerts) {
    if (entry.cert.isCA) continue;
    if (keyIds.size > 0 && entry.localKeyId && !keyIds.has(entry.localKeyId)) continue;

    // Build chain
    const chain: string[] = [entry.cert.derBase64];
    let cur = entry.cert;
    const seen = new Set([cur.sha256Fingerprint]);
    for (let step = 0; step < 5; step++) {
      if (cur.subjectCN === cur.issuerCN && cur.subjectOrg === cur.issuerOrg && cur.issuerCN) break;
      const issuer = allCerts.find(
        (c) => !seen.has(c.cert.sha256Fingerprint) && c.cert.subjectCN === cur.issuerCN
      );
      if (!issuer) break;
      seen.add(issuer.cert.sha256Fingerprint);
      chain.push(issuer.cert.derBase64);
      cur = issuer.cert;
    }

    identities.push({
      id: `pfx-${entry.cert.sha256Fingerprint}`,
      source: 'pfxFile',
      tokenLabel: 'PFX / P12 Certificate',
      certificate: entry.cert,
      certificateChainDERBase64: chain,
      isSigningCapable: entry.cert.isSigningCapable,
      isEncryptionOnly: entry.cert.isEncryptionOnly,
    });
  }

  if (identities.length === 0) {
    throw new Error('No end-entity certificate with a private key was found inside this PFX / P12 file.');
  }
  return identities;
}

async function signMessageWithPFX(
  pfxBytes: Uint8Array,
  password: string,
  targetFingerprint: string,
  message: Uint8Array
): Promise<{ signatureBytes: Uint8Array; sigAlgOID: string; includeNullParam: boolean }> {
  const forge = await loadNodeForge();
  const asn1 = forge.asn1.fromDer(bytesToLatin1(pfxBytes));
  const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);

  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
  ];

  // Find matching localKeyId if multiple keys exist
  let targetLocalKeyId: string | undefined;
  for (const bag of certBags) {
    if (!bag.cert) continue;
    const der = forge.asn1.toDer(forge.pki.certificateToAsn1(bag.cert)).getBytes();
    const md = forge.md.sha256.create();
    md.update(der);
    const fp = md
      .digest()
      .toHex()
      .toUpperCase()
      .match(/.{2}/g)
      ?.join(':');
    if (fp === targetFingerprint) {
      targetLocalKeyId = bag.attributes?.localKeyId?.[0] as string | undefined;
      break;
    }
  }

  const matchedKeyBag =
    (targetLocalKeyId
      ? keyBags.find((b) => (b.attributes?.localKeyId?.[0] as string | undefined) === targetLocalKeyId)
      : undefined) ?? keyBags[0];

  if (!matchedKeyBag?.key) {
    throw new Error('Could not extract private key from PFX / P12 file.');
  }

  const md = forge.md.sha256.create();
  md.update(bytesToLatin1(message));
  const rawSigStr = (matchedKeyBag.key as ForgeNamespace.pki.rsa.PrivateKey).sign(md);
  return {
    signatureBytes: latin1ToBytes(rawSigStr),
    sigAlgOID: OID.sha256WithRSAEncryption,
    includeNullParam: true,
  };
}

// MARK: - High-Level Incremental PDF Signing Coordinator (Windows CNG, Linux/macOS PKCS#11, Browser PFX)

export async function signPDFDigitally(
  pdfBytes: Uint8Array,
  request: PDFDigitalSignRequest
): Promise<Uint8Array> {
  if (!pdfBytes || pdfBytes.length === 0) {
    throw new Error('No PDF data available to sign.');
  }
  if (request.identity.isEncryptionOnly) {
    throw new Error(
      `“${request.identity.certificate.displayName}” is an Encryption-Only DSC certificate and cannot be used to sign PDFs. Select a Signing or Combo (Signing) certificate instead.`
    );
  }

  const signingDate = new Date();
  const certChainDER = request.identity.certificateChainDERBase64.map((b) => base64ToBytes(b));
  if (certChainDER.length === 0) {
    certChainDER.push(base64ToBytes(request.identity.certificate.derBase64));
  }

  return await signPDFIncrementallyWeb({
    pdfBytes,
    certificate: request.identity.certificate,
    placement: request.placement,
    reason: request.reason,
    location: request.location,
    contactInfo: request.contactInfo,
    subFilter: request.subFilter,
    handwrittenSignature: request.handwrittenSignature ?? null,
    signingDate,
    produceCMSDER: async (documentDigestSHA256, signedContentBytes) => {
      const bridge = getDesktopBridge();

      // 1. Windows Certificate Store (CryptoAPI / CNG) — ProxKey / ePass 2003 / SafeNet via native OS prompt!
      if (request.identity.source === 'windowsStore') {
        if (!bridge?.signWithWindowsCertStore || !request.identity.thumbprint) {
          throw new Error('Windows Certificate Store signing is only available in the Windows Desktop app.');
        }
        const res = await bridge.signWithWindowsCertStore({
          thumbprint: request.identity.thumbprint,
          contentBase64: bytesToBase64(signedContentBytes),
          tsaURL: request.tsaURL?.trim() || undefined,
        });
        if (!res.ok || !res.cmsBase64) {
          throw new Error(res.error || 'Windows DSC token signing was cancelled or failed.');
        }
        return base64ToBytes(res.cmsBase64);
      }

      // 2. PKCS#11 Hardware DSC USB Token (Linux / macOS Desktop Electron bridge)
      if (request.identity.source === 'pkcs11Token') {
        if (
          !bridge?.signWithPKCS11 ||
          !request.identity.pkcs11LibraryPath ||
          request.identity.pkcs11SlotID === undefined
        ) {
          throw new Error('Hardware DSC USB token signing requires the CafeScribble Desktop app.');
        }
        const signedAttrsDER = await buildSignedAttributesDER(
          documentDigestSHA256,
          certChainDER[0],
          signingDate
        );
        const isEC = request.identity.certificate.publicKeyAlgorithm.toUpperCase().includes('EC');
        const res = await bridge.signWithPKCS11({
          libraryPath: request.identity.pkcs11LibraryPath,
          slotID: request.identity.pkcs11SlotID,
          objectIDHex: request.identity.pkcs11ObjectIDHex ?? '',
          pin: request.pin ?? '',
          messageBase64: bytesToBase64(signedAttrsDER),
          isEC,
          tsaURL: request.tsaURL?.trim() || undefined,
        });
        if (!res.ok || !res.signatureBase64) {
          throw new Error(res.error || 'DSC USB token signing failed.');
        }
        let sigBytes = base64ToBytes(res.signatureBase64);
        if (isEC) sigBytes = wrapRawECDSAToDER(sigBytes);
        const tsaDER = res.tsaTokenBase64 ? base64ToBytes(res.tsaTokenBase64) : null;
        return await assembleCMSSignedDataDER({
          signedAttrsDER,
          signatureBytes: sigBytes,
          signatureAlgorithmOID: isEC ? OID.ecdsaWithSHA256 : OID.sha256WithRSAEncryption,
          includeNullSigParam: !isEC,
          certificateChainDER: certChainDER,
          timestampTokenDER: tsaDER,
        });
      }

      // 3. Local PFX / P12 Software Certificate (100% offline in Browser OR Desktop)
      if (!request.pfxBytes || request.pfxBytes.length === 0) {
        throw new Error('PFX / P12 certificate bytes were not provided.');
      }
      const signedAttrsDER = await buildSignedAttributesDER(
        documentDigestSHA256,
        certChainDER[0],
        signingDate
      );
      const { signatureBytes, sigAlgOID, includeNullParam } = await signMessageWithPFX(
        request.pfxBytes,
        request.pin ?? '',
        request.identity.certificate.sha256Fingerprint,
        signedAttrsDER
      );

      let tsaDER: Uint8Array | null = null;
      if (request.tsaURL?.trim() && bridge?.requestRFC3161Timestamp) {
        const tsRes = await bridge.requestRFC3161Timestamp({
          signatureBase64: bytesToBase64(signatureBytes),
          tsaURL: request.tsaURL.trim(),
        });
        if (!tsRes.ok || !tsRes.tsaTokenBase64) {
          throw new Error(tsRes.error || 'Timestamp server (TSA) request failed.');
        }
        tsaDER = base64ToBytes(tsRes.tsaTokenBase64);
      }

      return await assembleCMSSignedDataDER({
        signedAttrsDER,
        signatureBytes,
        signatureAlgorithmOID: sigAlgOID,
        includeNullSigParam: includeNullParam,
        certificateChainDER: certChainDER,
        timestampTokenDER: tsaDER,
      });
    },
  });
}

// MARK: - ISO 32000-1 Incremental PDF Updater (Classic XRef & PDF 1.5+ /XRef Streams)

async function signPDFIncrementallyWeb(params: {
  pdfBytes: Uint8Array;
  certificate: PDFSignatureCertificateInfo;
  placement: PDFSignaturePlacement;
  reason: string;
  location: string;
  contactInfo: string;
  subFilter: PDFSignatureSubFilter;
  handwrittenSignature: SavedSignature | null;
  signingDate: Date;
  produceCMSDER: (documentDigestSHA256: Uint8Array, signedBytes: Uint8Array) => Promise<Uint8Array>;
}): Promise<Uint8Array> {
  const { pdfBytes, certificate, placement, reason, location, contactInfo, subFilter, signingDate } = params;

  const structure = await parsePDFXRefStructureWeb(pdfBytes);

  let targetPageIndex = 0;
  let pdfRect = { x1: 0, y1: 0, x2: 0, y2: 0 };
  let isVisible = false;
  let targetFieldName = makeUniqueFieldNameWeb(pdfBytes);
  let existingFieldObjNum: number | null = null;

  if (placement.kind === 'visible') {
    targetPageIndex = Math.max(0, Math.min(placement.pageIndex, Math.max(0, structure.pageObjNums.length - 1)));
    pdfRect = await normRectToPDFRectWeb(placement.rect, targetPageIndex, pdfBytes);
    isVisible = true;
  } else if (placement.kind === 'existingField') {
    targetPageIndex = Math.max(0, Math.min(placement.pageIndex, Math.max(0, structure.pageObjNums.length - 1)));
    pdfRect = await normRectToPDFRectWeb(placement.rect, targetPageIndex, pdfBytes);
    isVisible = pdfRect.x2 - pdfRect.x1 > 1 && pdfRect.y2 - pdfRect.y1 > 1;
    targetFieldName = placement.fieldName;
    existingFieldObjNum = await findExistingSigFieldObjNumWeb(placement.fieldName, structure, pdfBytes);
  }

  if (targetPageIndex >= structure.pageObjNums.length) {
    throw new Error(`Target page ${targetPageIndex + 1} not found in PDF.`);
  }
  const targetPageObjNum = structure.pageObjNums[targetPageIndex];
  const targetPageDict = await structure.readObjectDict(targetPageObjNum);
  const rootDict = await structure.readObjectDict(structure.rootObjNum);
  if (!targetPageDict || !rootDict) {
    throw new Error('Could not read PDF /Root or target /Page dictionary.');
  }

  let nextObjNum = Math.max(structure.trailerSize, structure.maxObjNum + 1);
  const allocObj = () => nextObjNum++;

  const sigObjNum = allocObj();
  const apObjNum = isVisible ? allocObj() : null;
  const fontRegObjNum = isVisible ? allocObj() : null;
  const fontBoldObjNum = isVisible ? allocObj() : null;
  const widgetObjNum = existingFieldObjNum ?? allocObj();

  const existingAcroRef = extractSingleIndirectRefForKey('AcroForm', rootDict);
  const acroFormObjNum = existingAcroRef ? existingAcroRef.objNum : allocObj();
  const existingAcroDict = existingAcroRef
    ? await structure.readObjectDict(existingAcroRef.objNum)
    : extractInlineDictForKey('AcroForm', rootDict);

  // Build incremental update chunks preserving every original PDF byte
  const chunks: Uint8Array[] = [pdfBytes];
  let currentOffset = pdfBytes.length;
  if (pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    const nl = new Uint8Array([0x0a]);
    chunks.push(nl);
    currentOffset += 1;
  }

  const writtenOffsets: Array<{ objNum: number; offset: number }> = [];
  const appendBytes = (b: Uint8Array) => {
    chunks.push(b);
    currentOffset += b.length;
  };
  const appendObj = (objNum: number, body: Uint8Array) => {
    const startOff = currentOffset;
    writtenOffsets.push({ objNum, offset: startOff });
    appendBytes(latin1ToBytes(`${objNum} 0 obj\n`));
    appendBytes(body);
    if (body.length === 0 || body[body.length - 1] !== 0x0a) {
      appendBytes(new Uint8Array([0x0a]));
    }
    appendBytes(latin1ToBytes('endobj\n'));
    return { startOff, endOff: currentOffset };
  };

  // 1. /Type /Sig dictionary
  const hexZeros = '0'.repeat(RESERVED_SIG_BYTES * 2);
  const sigLines = [
    '<<',
    '/Type /Sig',
    '/Filter /Adobe.PPKLite',
    `/SubFilter /${subFilter}`,
    `/ByteRange ${BYTE_RANGE_PLACEHOLDER}`,
    `/Contents <${hexZeros}>`,
    `/Name ${encodePDFStringWeb(certificate.displayName)}`,
    `/M ${encodePDFStringWeb(formatPDFDateWeb(signingDate))}`,
  ];
  if (reason.trim()) sigLines.push(`/Reason ${encodePDFStringWeb(reason.trim())}`);
  if (location.trim()) sigLines.push(`/Location ${encodePDFStringWeb(location.trim())}`);
  if (contactInfo.trim()) sigLines.push(`/ContactInfo ${encodePDFStringWeb(contactInfo.trim())}`);
  sigLines.push('>>');
  const sigBounds = appendObj(sigObjNum, latin1ToBytes(sigLines.join('\n')));

  // 2. Visible Appearance Form XObject & Type1 Helvetica fonts
  if (apObjNum !== null && fontRegObjNum !== null && fontBoldObjNum !== null) {
    appendObj(
      fontRegObjNum,
      latin1ToBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    );
    appendObj(
      fontBoldObjNum,
      latin1ToBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    );
    const w = Math.max(pdfRect.x2 - pdfRect.x1, 60);
    const h = Math.max(pdfRect.y2 - pdfRect.y1, 28);
    const apStream = buildVisibleAppearanceStreamWeb({
      width: w,
      height: h,
      certificate,
      signingDate,
      reason,
      location,
      handwrittenSignature: params.handwrittenSignature,
    });
    const apHeader = latin1ToBytes(
      `<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 ${fmtNum(w)} ${fmtNum(h)}] /Resources << /Font << /F1 ${fontRegObjNum} 0 R /F2 ${fontBoldObjNum} 0 R >> >> /Length ${apStream.length} >>\nstream\n`
    );
    appendObj(apObjNum, concatBytes([apHeader, apStream, latin1ToBytes('\nendstream')]));
  }

  // 3. Signature Widget Annotation
  const rectStr = `[${fmtNum(pdfRect.x1)} ${fmtNum(pdfRect.y1)} ${fmtNum(pdfRect.x2)} ${fmtNum(pdfRect.y2)}]`;
  const widgetParts = [
    '/Type /Annot',
    '/Subtype /Widget',
    '/FT /Sig',
    `/T ${encodePDFStringWeb(targetFieldName)}`,
    `/V ${sigObjNum} 0 R`,
    `/P ${targetPageObjNum} 0 R`,
    `/Rect ${rectStr}`,
    '/F 132',
  ];
  if (apObjNum !== null) widgetParts.push(`/AP << /N ${apObjNum} 0 R >>`);
  appendObj(widgetObjNum, latin1ToBytes(`<< ${widgetParts.join(' ')} >>`));

  // 4. Updated Target Page (/Annots)
  const widgetRef = `${widgetObjNum} 0 R`;
  const updatedPageDict = await appendRefToDictArrayWeb(targetPageDict, 'Annots', widgetRef, structure);
  appendObj(targetPageObjNum, latin1ToBytes(updatedPageDict));

  // 5. Updated /AcroForm (/Fields + /SigFlags 3)
  let updatedAcro = await appendRefToDictArrayWeb(
    existingAcroDict ?? '<< /Fields [] >>',
    'Fields',
    widgetRef,
    structure
  );
  updatedAcro = replaceOrInsertDictEntryWeb(updatedAcro, 'SigFlags', '3');
  appendObj(acroFormObjNum, latin1ToBytes(updatedAcro));

  // 6. Updated /Root Catalog
  const updatedRoot = replaceOrInsertDictEntryWeb(rootDict, 'AcroForm', `${acroFormObjNum} 0 R`);
  appendObj(structure.rootObjNum, latin1ToBytes(updatedRoot));

  // 7. Incremental XRef section (matching classic xref OR PDF 1.5+ /XRef stream)
  const newXRefOffset = currentOffset;
  if (structure.isXRefStream) {
    const xrefObjNum = allocObj();
    const finalSize = nextObjNum;
    writtenOffsets.push({ objNum: xrefObjNum, offset: newXRefOffset });
    writtenOffsets.sort((a, b) => a.objNum - b.objNum);

    const indexTokens: string[] = [];
    const binEntries = new Uint8Array(writtenOffsets.length * 7);
    for (let i = 0; i < writtenOffsets.length; i++) {
      const e = writtenOffsets[i];
      indexTokens.push(`${e.objNum} 1`);
      const p = i * 7;
      binEntries[p] = 1;
      binEntries[p + 1] = (e.offset >>> 24) & 0xff;
      binEntries[p + 2] = (e.offset >>> 16) & 0xff;
      binEntries[p + 3] = (e.offset >>> 8) & 0xff;
      binEntries[p + 4] = e.offset & 0xff;
      binEntries[p + 5] = 0;
      binEntries[p + 6] = 0;
    }
    const dictParts = [
      '/Type /XRef',
      `/Size ${finalSize}`,
      '/W [1 4 2]',
      `/Index [${indexTokens.join(' ')}]`,
      `/Root ${structure.rootObjNum} 0 R`,
      `/Prev ${structure.lastXRefOffset}`,
      `/Length ${binEntries.length}`,
    ];
    if (structure.infoRef) dictParts.push(`/Info ${structure.infoRef}`);
    if (structure.idArray) dictParts.push(`/ID ${structure.idArray}`);
    appendBytes(latin1ToBytes(`${xrefObjNum} 0 obj\n<< ${dictParts.join(' ')} >>\nstream\n`));
    appendBytes(binEntries);
    appendBytes(latin1ToBytes(`\nendstream\nendobj\nstartxref\n${newXRefOffset}\n%%EOF\n`));
  } else {
    const finalSize = nextObjNum;
    writtenOffsets.sort((a, b) => a.objNum - b.objNum);
    let xrefText = 'xref\n';
    for (const e of writtenOffsets) {
      xrefText += `${e.objNum} 1\n${String(e.offset).padStart(10, '0')} 00000 n \n`;
    }
    const trailerParts = [
      `/Size ${finalSize}`,
      `/Root ${structure.rootObjNum} 0 R`,
      `/Prev ${structure.lastXRefOffset}`,
    ];
    if (structure.infoRef) trailerParts.push(`/Info ${structure.infoRef}`);
    if (structure.idArray) trailerParts.push(`/ID ${structure.idArray}`);
    xrefText += `trailer\n<< ${trailerParts.join(' ')} >>\nstartxref\n${newXRefOffset}\n%%EOF\n`;
    appendBytes(latin1ToBytes(xrefText));
  }

  // Assemble mutable output buffer & patch /ByteRange + /Contents
  const out = concatBytes(chunks);
  const brPlaceholderBytes = latin1ToBytes(BYTE_RANGE_PLACEHOLDER);
  const brPos = indexOfBytes(out, brPlaceholderBytes, sigBounds.startOff, sigBounds.endOff);
  const contentsMarkerBytes = latin1ToBytes('/Contents <');
  const contentsPos = indexOfBytes(out, contentsMarkerBytes, sigBounds.startOff, sigBounds.endOff);

  if (brPos < 0 || contentsPos < 0) {
    throw new Error('Failed to locate /ByteRange or /Contents placeholder in incremental update.');
  }

  const openAngle = contentsPos + contentsMarkerBytes.length - 1;
  const closeAngle = openAngle + 1 + RESERVED_SIG_BYTES * 2;
  if (closeAngle >= out.length || out[openAngle] !== 0x3c || out[closeAngle] !== 0x3e) {
    throw new Error('Signature /Contents slot misaligned.');
  }

  const part1Offset = 0;
  const part1Length = openAngle;
  const part2Offset = closeAngle + 1;
  const part2Length = out.length - part2Offset;

  const actualBR = `[${part1Offset} ${part1Length} ${part2Offset} ${part2Length}]`;
  if (actualBR.length > brPlaceholderBytes.length) {
    throw new Error('Computed /ByteRange exceeds placeholder width.');
  }
  const paddedBR = latin1ToBytes(actualBR.padEnd(brPlaceholderBytes.length, ' '));
  out.set(paddedBR, brPos);

  const signedBytes = concatBytes([
    out.subarray(part1Offset, part1Offset + part1Length),
    out.subarray(part2Offset, part2Offset + part2Length),
  ]);
  const documentDigest = await computeDigestBytes(OID.sha256, signedBytes);

  const cmsDER = await params.produceCMSDER(documentDigest, signedBytes);
  if (cmsDER.length > RESERVED_SIG_BYTES) {
    throw new Error(
      `Signature CMS payload (${cmsDER.length} bytes) exceeds reserved PDF slot (${RESERVED_SIG_BYTES} bytes).`
    );
  }

  const hex = bytesToHex(cmsDER, true).padEnd(RESERVED_SIG_BYTES * 2, '0');
  out.set(latin1ToBytes(hex), openAngle + 1);
  return out;
}

// MARK: - Visible Appearance Stream Builder (Web / Desktop)

function buildVisibleAppearanceStreamWeb(params: {
  width: number;
  height: number;
  certificate: PDFSignatureCertificateInfo;
  signingDate: Date;
  reason: string;
  location: string;
  handwrittenSignature: SavedSignature | null;
}): Uint8Array {
  const { width: w, height: h, certificate, signingDate, reason, location, handwrittenSignature } = params;
  const pad = Math.min(6, h * 0.12);
  const formattedDate = formatDisplayDateWithOffset(signingDate);

  const ops: string[] = [
    'q',
    '0.985 0.992 1.0 rg',
    `0 0 ${fmtNum(w)} ${fmtNum(h)} re f`,
    '0.18 0.45 0.78 RG 0.75 w',
    `0.5 0.5 ${fmtNum(w - 1)} ${fmtNum(h - 1)} re S`,
    '0.11 0.56 0.34 rg',
    `0 0 3 ${fmtNum(h)} re f`,
  ];

  const hasHandwritten = Boolean(handwrittenSignature && handwrittenSignature.strokes.length > 0);
  const leftColW = hasHandwritten ? w * 0.42 : 0;
  const textX = hasHandwritten ? leftColW + pad : pad + 4;
  const textAvailW = Math.max(40, w - textX - pad);

  if (handwrittenSignature && handwrittenSignature.strokes.length > 0) {
    const boxX = pad + 4;
    const boxY = pad;
    const boxW = Math.max(20, leftColW - boxX - 4);
    const boxH = Math.max(14, h - pad * 2);
    const sigNormH = 1 / Math.max(handwrittenSignature.aspectRatio || 2.5, 0.25);
    const sc = Math.min(boxW / 1, boxH / sigNormH);
    const drawW = sc;
    const drawH = sigNormH * sc;
    const ox = boxX + (boxW - drawW) * 0.5;
    const oy = boxY + (boxH - drawH) * 0.5;

    ops.push('q 0.08 0.12 0.24 RG 1.1 w 1 J 1 j');
    for (const stroke of handwrittenSignature.strokes) {
      if (stroke.length === 0) continue;
      ops.push(`${fmtNum(ox + stroke[0].x * sc)} ${fmtNum(oy + drawH - stroke[0].y * sc)} m`);
      for (let i = 1; i < stroke.length; i++) {
        ops.push(`${fmtNum(ox + stroke[i].x * sc)} ${fmtNum(oy + drawH - stroke[i].y * sc)} l`);
      }
      ops.push('S');
    }
    ops.push('Q');
    ops.push('0.82 0.85 0.90 RG 0.5 w');
    ops.push(`${fmtNum(leftColW)} ${fmtNum(pad)} m ${fmtNum(leftColW)} ${fmtNum(h - pad)} l S`);
  }

  const lines: Array<{ text: string; bold: boolean }> = [
    { text: certificate.displayName, bold: true },
    { text: `Digitally signed by ${certificate.displayName}`, bold: false },
  ];
  if (certificate.subjectOrg) lines.push({ text: `Org: ${certificate.subjectOrg}`, bold: false });
  lines.push({ text: `Date: ${formattedDate}`, bold: false });
  if (reason.trim()) lines.push({ text: `Reason: ${reason.trim()}`, bold: false });
  if (location.trim()) lines.push({ text: `Location: ${location.trim()}`, bold: false });

  const availH = Math.max(14, h - pad * 2);
  const titleFont = Math.min(Math.max((availH / (lines.length + 1)) * 1.12, 5.5), 11.5);
  const bodyFont = Math.min(Math.max(titleFont * 0.74, 4.5), 8.2);
  const lineStep = Math.min(availH / Math.max(lines.length, 1), bodyFont * 1.32);

  let y = h - pad - titleFont;
  for (let i = 0; i < lines.length; i++) {
    const fs = i === 0 ? titleFont : bodyFont;
    const maxChars = Math.max(12, Math.floor(textAvailW / (fs * 0.54)));
    const raw = lines[i].text;
    const clipped = raw.length > maxChars ? raw.slice(0, maxChars - 1) + '...' : raw;
    const safe = clipped.replace(/[^\x20-\xFF]/g, '?');
    ops.push('BT');
    ops.push(i === 0 ? '0.06 0.11 0.20 rg' : '0.24 0.28 0.34 rg');
    ops.push(`${lines[i].bold ? '/F2' : '/F1'} ${fmtNum(fs)} Tf`);
    ops.push(`${fmtNum(textX)} ${fmtNum(Math.max(pad * 0.5, y))} Td`);
    ops.push(`${encodePDFStringWeb(safe)} Tj`);
    ops.push('ET');
    y -= i === 0 ? titleFont * 1.15 : lineStep;
    if (y < pad * 0.4) break;
  }

  ops.push('Q');
  return latin1ToBytes(ops.join('\n'));
}

// MARK: - Raw PDF Signature Dictionary Scanner & pdf-lib Widget Inspector

interface RawPDFSigMatch {
  byteRange: number[];
  contentsHex: string;
  subFilter: string;
  name: string;
  reason: string;
  location: string;
  contactInfo: string;
  dateString: string;
  fieldName: string | null;
}

const BYTE_RANGE_MARKER_BYTES = new Uint8Array([
  0x2f, 0x42, 0x79, 0x74, 0x65, 0x52, 0x61, 0x6e, 0x67, 0x65, // /ByteRange
]);
const SIG_MARKER_BYTES = new Uint8Array([
  0x2f, 0x53, 0x69, 0x67, // /Sig
]);

/**
 * Fast O(N) byte pre-scan for `/ByteRange` or `/Sig` markers in raw PDF bytes.
 * Returns `false` immediately for ordinary unsigned PDFs so neither `pdf-lib` nor `node-forge`
 * is invoked or dynamically imported.
 */
export function hasPDFSignatureMarkers(pdfBytes: Uint8Array): boolean {
  if (!pdfBytes || pdfBytes.byteLength === 0) return false;
  if (indexOfBytes(pdfBytes, BYTE_RANGE_MARKER_BYTES, 0, pdfBytes.byteLength) >= 0) {
    return true;
  }
  return indexOfBytes(pdfBytes, SIG_MARKER_BYTES, 0, pdfBytes.byteLength) >= 0;
}

function scanRawPDFSignatures(pdfBytes: Uint8Array): RawPDFSigMatch[] {
  const marker = BYTE_RANGE_MARKER_BYTES;
  const results: RawPDFSigMatch[] = [];
  let pos = 0;

  while (pos < pdfBytes.length) {
    const found = indexOfBytes(pdfBytes, marker, pos, pdfBytes.length);
    if (found < 0) break;
    pos = found + marker.length;

    const dictStart = findEnclosingDictStartBytes(pdfBytes, found, Math.max(0, found - 4096));
    if (dictStart < 0) continue;
    const dictEnd = findMatchingDictEndBytes(pdfBytes, dictStart, Math.min(pdfBytes.length, pos + 262_144));
    if (dictEnd < 0) continue;

    const dictStr = bytesToLatin1(pdfBytes.subarray(dictStart, dictEnd));
    const brVal = findDictEntryValueWeb('ByteRange', dictStr)?.value;
    if (!brVal) continue;
    const nums = brVal
      .replace(/[\[\]]/g, ' ')
      .trim()
      .split(/\s+/)
      .map((s) => Number.parseInt(s, 10))
      .filter((n) => Number.isFinite(n));
    if (nums.length !== 4) continue;

    const contentsVal = findDictEntryValueWeb('Contents', dictStr)?.value.trim();
    if (!contentsVal || !contentsVal.startsWith('<') || contentsVal.startsWith('<<') || !contentsVal.endsWith('>')) {
      continue;
    }
    const contentsHex = contentsVal.slice(1, -1).replace(/[^0-9a-fA-F]/g, '');
    if (!contentsHex) continue;

    if (results.some((r) => r.byteRange.join(',') === nums.join(','))) continue;

    const sfRaw = findDictEntryValueWeb('SubFilter', dictStr)?.value.trim() ?? '';
    results.push({
      byteRange: nums,
      contentsHex,
      subFilter: sfRaw.startsWith('/') ? sfRaw.slice(1) : sfRaw,
      name: extractPDFStringFromDict('Name', dictStr) ?? '',
      reason: extractPDFStringFromDict('Reason', dictStr) ?? '',
      location: extractPDFStringFromDict('Location', dictStr) ?? '',
      contactInfo: extractPDFStringFromDict('ContactInfo', dictStr) ?? '',
      dateString: extractPDFStringFromDict('M', dictStr) ?? '',
      fieldName: extractPDFStringFromDict('T', dictStr),
    });

    pos = dictEnd;
  }

  results.sort((a, b) => a.byteRange[2] + a.byteRange[3] - (b.byteRange[2] + b.byteRange[3]));
  return results;
}

async function extractSignatureWidgetsWithPdfLib(pdfBytes: Uint8Array): Promise<{
  signedWidgets: Array<{ fieldName: string; pageIndex: number; rect: PDFNormalizedRect | null }>;
  unsignedFields: PDFUnsignedSignatureField[];
}> {
  try {
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = await import('pdf-lib');
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    const signedWidgets: Array<{ fieldName: string; pageIndex: number; rect: PDFNormalizedRect | null }> = [];
    const unsignedFields: PDFUnsignedSignatureField[] = [];
    const pages = doc.getPages();

    for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
      const page = pages[pageIdx];
      const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      if (!annots) continue;

      const crop = page.getCropBox();
      const media = page.getMediaBox();
      const bx = crop && crop.width > 0 ? crop : media;
      const pw = Math.max(bx.width, 1);
      const ph = Math.max(bx.height, 1);

      for (let ai = 0; ai < annots.size(); ai++) {
        const annot = annots.lookupMaybe(ai, PDFDict);
        if (!annot) continue;
        const subtype = annot.get(PDFName.of('Subtype'));
        if (subtype?.toString() !== '/Widget') continue;

        let ft = annot.get(PDFName.of('FT'))?.toString();
        let parentDict: PDFDictType | undefined;
        if (!ft) {
          parentDict = annot.lookupMaybe(PDFName.of('Parent'), PDFDict);
          ft = parentDict?.get(PDFName.of('FT'))?.toString();
        }
        if (ft !== '/Sig') continue;

        const tObj = annot.get(PDFName.of('T')) ?? parentDict?.get(PDFName.of('T'));
        const fieldName =
          (tObj ? decodePdfLibString(tObj.toString()) : '') || `Signature_${pageIdx + 1}_${ai + 1}`;

        const vObj = annot.get(PDFName.of('V')) ?? parentDict?.get(PDFName.of('V'));
        const rectArr = annot.lookupMaybe(PDFName.of('Rect'), PDFArray);
        let normRect: PDFNormalizedRect | null = null;
        if (rectArr && rectArr.size() >= 4) {
          const rx1 = Number(rectArr.get(0)?.toString()) || 0;
          const ry1 = Number(rectArr.get(1)?.toString()) || 0;
          const rx2 = Number(rectArr.get(2)?.toString()) || 0;
          const ry2 = Number(rectArr.get(3)?.toString()) || 0;
          const minX = Math.min(rx1, rx2) - bx.x;
          const maxX = Math.max(rx1, rx2) - bx.x;
          const minY = Math.min(ry1, ry2) - bx.y;
          const maxY = Math.max(ry1, ry2) - bx.y;
          const nw = Math.max(0, Math.min(1, (maxX - minX) / pw));
          const nh = Math.max(0, Math.min(1, (maxY - minY) / ph));
          if (nw > 0.0005 && nh > 0.0005) {
            normRect = {
              x: Math.max(0, Math.min(1, minX / pw)),
              y: Math.max(0, Math.min(1, (ph - maxY) / ph)),
              width: nw,
              height: nh,
            };
          }
        }

        if (vObj && !(vObj instanceof PDFRef && !doc.context.lookup(vObj))) {
          signedWidgets.push({ fieldName, pageIndex: pageIdx, rect: normRect });
        } else if (normRect) {
          unsignedFields.push({
            id: `${pageIdx}-${fieldName}`,
            fieldName,
            pageIndex: pageIdx,
            rect: normRect,
          });
        }
      }
    }
    return { signedWidgets, unsignedFields };
  } catch {
    return { signedWidgets: [], unsignedFields: [] };
  }
}

async function normRectToPDFRectWeb(
  norm: PDFNormalizedRect,
  pageIndex: number,
  pdfBytes: Uint8Array
): Promise<{ x1: number; y1: number; x2: number; y2: number }> {
  try {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    const page = doc.getPage(Math.max(0, Math.min(pageIndex, doc.getPageCount() - 1)));
    const crop = page.getCropBox();
    const media = page.getMediaBox();
    const bx = crop && crop.width > 0 ? crop : media;
    const x1 = bx.x + norm.x * bx.width;
    const w = Math.max(norm.width * bx.width, 48);
    const h = Math.max(norm.height * bx.height, 24);
    const y2 = bx.y + bx.height - norm.y * bx.height;
    const y1 = Math.max(bx.y, y2 - h);
    return { x1, y1, x2: x1 + w, y2: y1 + h };
  } catch {
    return { x1: 36, y1: 36, x2: 236, y2: 108 };
  }
}

// MARK: - PDF Cross-Reference & Object Stream Reader (Web/Desktop)

type PDFObjLocWeb = { kind: 'uncompressed'; offset: number } | { kind: 'compressed'; objStm: number; idx: number };

interface PDFXRefStructureWeb {
  lastXRefOffset: number;
  isXRefStream: boolean;
  trailerSize: number;
  rootObjNum: number;
  infoRef: string | null;
  idArray: string | null;
  maxObjNum: number;
  locations: Map<number, PDFObjLocWeb>;
  pageObjNums: number[];
  readObjectRaw: (objNum: number) => Promise<string | null>;
  readObjectDict: (objNum: number) => Promise<string | null>;
}

async function inflateZlibWeb(input: Uint8Array): Promise<Uint8Array | null> {
  try {
    const ds = new DecompressionStream('deflate');
    // Pass a Uint8Array (not raw ArrayBuffer): Node.js 22 WebStreams adapter rejects
    // ArrayBuffer chunks with ERR_INVALID_ARG_TYPE and leaves reader.read() hanging.
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    const writePromise = writer.write(copy).then(() => writer.close());
    const readPromise = (async () => {
      const chunks: Uint8Array[] = [];
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      return concatBytes(chunks);
    })();
    const [, inflated] = await Promise.all([
      writePromise.catch((err) => {
        void reader.cancel(err).catch(() => {});
        throw err;
      }),
      readPromise.catch((err) => {
        void writer.abort(err).catch(() => {});
        throw err;
      }),
    ]);
    return inflated;
  } catch {
    return null;
  }
}

function slicePDFStreamDataWeb(
  pdfBytes: Uint8Array,
  header: string,
  streamPos: number,
  endStreamPos: number
): Uint8Array {
  let dataStart = streamPos + 6;
  if (pdfBytes[dataStart] === 0x0d) dataStart++;
  if (pdfBytes[dataStart] === 0x0a) dataStart++;
  const directLen =
    extractRefObjNumWeb('Length', header) === null ? extractIntWeb('Length', header) : null;
  if (directLen !== null && directLen >= 0 && dataStart + directLen <= endStreamPos) {
    return pdfBytes.subarray(dataStart, dataStart + directLen);
  }
  // Per ISO 32000-1 §7.3.8.1, strip only the single EOL marker preceding `endstream`
  // so trailing 0x0a/0x0d bytes inside binary FlateDecode checksums are preserved.
  let dataEnd = endStreamPos;
  if (dataEnd > dataStart && pdfBytes[dataEnd - 1] === 0x0a) {
    dataEnd--;
    if (dataEnd > dataStart && pdfBytes[dataEnd - 1] === 0x0d) dataEnd--;
  } else if (dataEnd > dataStart && pdfBytes[dataEnd - 1] === 0x0d) {
    dataEnd--;
  }
  return pdfBytes.subarray(dataStart, dataEnd);
}

function unfilterPNGPredictorWeb(data: Uint8Array, bytesPerRow: number): Uint8Array {
  const stride = bytesPerRow + 1;
  if (bytesPerRow <= 0 || data.length < stride) return data;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * bytesPerRow);
  const prev = new Uint8Array(bytesPerRow);
  const row = new Uint8Array(bytesPerRow);

  for (let r = 0; r < rows; r++) {
    const base = r * stride;
    const ft = data[base];
    for (let i = 0; i < bytesPerRow; i++) {
      const raw = data[base + 1 + i];
      const left = i > 0 ? row[i - 1] : 0;
      const up = prev[i];
      const ul = i > 0 ? prev[i - 1] : 0;
      if (ft === 0) row[i] = raw;
      else if (ft === 1) row[i] = (raw + left) & 0xff;
      else if (ft === 2) row[i] = (raw + up) & 0xff;
      else if (ft === 3) row[i] = (raw + ((left + up) >> 1)) & 0xff;
      else if (ft === 4) {
        const p = left + up - ul;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - ul);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : ul;
        row[i] = (raw + pr) & 0xff;
      } else {
        row[i] = raw;
      }
    }
    out.set(row, r * bytesPerRow);
    prev.set(row);
  }
  return out;
}

async function parsePDFXRefStructureWeb(pdfBytes: Uint8Array): Promise<PDFXRefStructureWeb> {
  const tailStart = Math.max(0, pdfBytes.length - 4096);
  const startXRefMarker = latin1ToBytes('startxref');
  const sxPos = lastIndexOfBytes(pdfBytes, startXRefMarker, tailStart, pdfBytes.length);
  if (sxPos < 0) throw new Error('Missing startxref footer in PDF.');

  const afterSX = bytesToLatin1(pdfBytes.subarray(sxPos + startXRefMarker.length)).trim();
  const lastXRefOffset = Number.parseInt(afterSX.split(/\s+/)[0] ?? '', 10);
  if (!Number.isFinite(lastXRefOffset) || lastXRefOffset < 0 || lastXRefOffset >= pdfBytes.length) {
    throw new Error('Invalid startxref byte offset.');
  }

  const locations = new Map<number, PDFObjLocWeb>();
  const visited = new Set<number>();
  let rootObjNum: number | null = null;
  let trailerSize = 0;
  let infoRef: string | null = null;
  let idArray: string | null = null;
  let firstWasStream = false;

  const queue: number[] = [lastXRefOffset];
  let isFirst = true;

  while (queue.length > 0) {
    const off = queue.shift()!;
    if (off < 0 || off >= pdfBytes.length || visited.has(off)) continue;
    visited.add(off);

    let cur = off;
    while (
      cur < pdfBytes.length &&
      (pdfBytes[cur] === 0x20 || pdfBytes[cur] === 0x0a || pdfBytes[cur] === 0x0d || pdfBytes[cur] === 0x09)
    ) {
      cur++;
    }

    const probe = bytesToLatin1(pdfBytes.subarray(cur, Math.min(pdfBytes.length, cur + 16)));
    if (probe.startsWith('xref')) {
      if (isFirst) firstWasStream = false;
      const trailerPos = indexOfBytes(pdfBytes, latin1ToBytes('trailer'), cur, pdfBytes.length);
      if (trailerPos < 0) break;
      const tableLines = bytesToLatin1(pdfBytes.subarray(cur, trailerPos))
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      let li = 0;
      if (tableLines[li]?.startsWith('xref')) {
        if (tableLines[li].slice(4).trim() === '') li++;
      }
      while (li < tableLines.length) {
        const parts = tableLines[li].split(/\s+/);
        if (parts.length !== 2) {
          li++;
          continue;
        }
        const firstObj = Number.parseInt(parts[0], 10);
        const count = Number.parseInt(parts[1], 10);
        li++;
        for (let k = 0; k < count && li < tableLines.length; k++, li++) {
          const ep = tableLines[li].split(/\s+/);
          if (ep.length >= 3 && ep[2] === 'n') {
            const byteOff = Number.parseInt(ep[0], 10);
            if (!locations.has(firstObj + k) && Number.isFinite(byteOff)) {
              locations.set(firstObj + k, { kind: 'uncompressed', offset: byteOff });
            }
          }
        }
      }
      const trText = bytesToLatin1(
        pdfBytes.subarray(trailerPos + 7, Math.min(pdfBytes.length, trailerPos + 8192))
      );
      const rNum = extractRefObjNumWeb('Root', trText);
      const sz = extractIntWeb('Size', trText) ?? 0;
      if (isFirst) {
        rootObjNum = rNum;
        trailerSize = sz;
        infoRef = extractFullRefWeb('Info', trText);
        idArray = extractBracketArrayWeb('ID', trText);
      } else {
        if (rootObjNum === null) rootObjNum = rNum;
        trailerSize = Math.max(trailerSize, sz);
      }
      const xrefStm = extractIntWeb('XRefStm', trText);
      const prev = extractIntWeb('Prev', trText);
      if (xrefStm !== null) queue.push(xrefStm);
      if (prev !== null) queue.push(prev);
    } else {
      if (isFirst) firstWasStream = true;
      const endObjPos = indexOfBytes(
        pdfBytes,
        latin1ToBytes('endobj'),
        cur,
        Math.min(pdfBytes.length, cur + 4_194_304)
      );
      const streamPos = endObjPos > 0 ? indexOfBytes(pdfBytes, latin1ToBytes('stream'), cur, endObjPos) : -1;
      const endStreamPos =
        streamPos > 0 ? indexOfBytes(pdfBytes, latin1ToBytes('endstream'), streamPos + 6, endObjPos) : -1;
      if (streamPos < 0 || endStreamPos < 0) break;

      const header = bytesToLatin1(pdfBytes.subarray(cur, streamPos));
      const rNum = extractRefObjNumWeb('Root', header);
      const sz = extractIntWeb('Size', header) ?? 0;
      if (isFirst) {
        rootObjNum = rNum;
        trailerSize = sz;
        infoRef = extractFullRefWeb('Info', header);
        idArray = extractBracketArrayWeb('ID', header);
      } else {
        if (rootObjNum === null) rootObjNum = rNum;
        trailerSize = Math.max(trailerSize, sz);
      }
      const prev = extractIntWeb('Prev', header);
      if (prev !== null) queue.push(prev);

      const wArr = extractIntArrayWeb('W', header);
      if (wArr && wArr.length === 3) {
        const [w0, w1, w2] = wArr;
        const stride = w0 + w1 + w2;
        let decoded: Uint8Array = slicePDFStreamDataWeb(pdfBytes, header, streamPos, endStreamPos);
        if (header.includes('/FlateDecode')) {
          const inf = await inflateZlibWeb(decoded);
          if (inf) decoded = inf;
        }
        const pred = extractIntWeb('Predictor', header);
        if (pred !== null && pred >= 10) {
          const cols = extractIntWeb('Columns', header) ?? stride;
          decoded = unfilterPNGPredictorWeb(decoded, cols);
        }

        const idxArr = extractIntArrayWeb('Index', header);
        const pairs: Array<[number, number]> = [];
        if (idxArr && idxArr.length >= 2) {
          for (let j = 0; j + 1 < idxArr.length; j += 2) pairs.push([idxArr[j], idxArr[j + 1]]);
        } else {
          pairs.push([0, sz]);
        }

        const readField = (p: number, w: number) => {
          let v = 0;
          for (let k = 0; k < w; k++) v = v * 256 + decoded[p + k];
          return v;
        };

        let ptr = 0;
        for (const [startObj, cnt] of pairs) {
          for (let k = 0; k < cnt && ptr + stride <= decoded.length; k++) {
            const typ = w0 === 0 ? 1 : readField(ptr, w0);
            const f1 = w1 === 0 ? 0 : readField(ptr + w0, w1);
            const f2 = w2 === 0 ? 0 : readField(ptr + w0 + w1, w2);
            ptr += stride;
            const oNum = startObj + k;
            if (!locations.has(oNum)) {
              if (typ === 1) locations.set(oNum, { kind: 'uncompressed', offset: f1 });
              else if (typ === 2) locations.set(oNum, { kind: 'compressed', objStm: f1, idx: f2 });
            }
          }
        }
      }
    }
    isFirst = false;
  }

  if (rootObjNum === null) {
    throw new Error('Could not find /Root catalog in PDF trailer.');
  }

  const readObjectRaw = async (objNum: number): Promise<string | null> => {
    const loc = locations.get(objNum);
    if (!loc) return null;
    if (loc.kind === 'uncompressed') {
      const endPos = indexOfBytes(
        pdfBytes,
        latin1ToBytes('endobj'),
        loc.offset,
        Math.min(pdfBytes.length, loc.offset + 262_144)
      );
      if (endPos < 0) return null;
      const text = bytesToLatin1(pdfBytes.subarray(loc.offset, endPos));
      const objIdx = text.indexOf('obj');
      return (objIdx >= 0 ? text.slice(objIdx + 3) : text).trim();
    }
    const stmLoc = locations.get(loc.objStm);
    if (!stmLoc || stmLoc.kind !== 'uncompressed') return null;
    const endPos = indexOfBytes(
      pdfBytes,
      latin1ToBytes('endobj'),
      stmLoc.offset,
      Math.min(pdfBytes.length, stmLoc.offset + 4_194_304)
    );
    const streamPos = endPos > 0 ? indexOfBytes(pdfBytes, latin1ToBytes('stream'), stmLoc.offset, endPos) : -1;
    const endStreamPos =
      streamPos > 0 ? indexOfBytes(pdfBytes, latin1ToBytes('endstream'), streamPos + 6, endPos) : -1;
    if (streamPos < 0 || endStreamPos < 0) return null;

    const header = bytesToLatin1(pdfBytes.subarray(stmLoc.offset, streamPos));
    const nCount = extractIntWeb('N', header);
    const firstOff = extractIntWeb('First', header);
    if (nCount === null || firstOff === null || loc.idx >= nCount) return null;

    let decoded: Uint8Array = slicePDFStreamDataWeb(pdfBytes, header, streamPos, endStreamPos);
    if (header.includes('/FlateDecode')) {
      const inf = await inflateZlibWeb(decoded);
      if (!inf) return null;
      decoded = inf;
    }
    const headerNums = bytesToLatin1(decoded.subarray(0, firstOff))
      .trim()
      .split(/\s+/)
      .map((s) => Number.parseInt(s, 10));
    const relStart = firstOff + headerNums[loc.idx * 2 + 1];
    const relEnd =
      loc.idx + 1 < nCount ? firstOff + headerNums[(loc.idx + 1) * 2 + 1] : decoded.length;
    return bytesToLatin1(decoded.subarray(relStart, relEnd)).trim();
  };

  const readObjectDict = async (objNum: number): Promise<string | null> => {
    const raw = await readObjectRaw(objNum);
    if (!raw) return null;
    const open = raw.indexOf('<<');
    if (open < 0) return null;
    let depth = 0;
    let i = open;
    while (i < raw.length) {
      if (raw[i] === '(') {
        let p = 1;
        i++;
        while (i < raw.length && p > 0) {
          if (raw[i] === '\\') {
            i += 2;
            continue;
          }
          if (raw[i] === '(') p++;
          else if (raw[i] === ')') p--;
          i++;
        }
        continue;
      }
      if (raw[i] === '<' && raw[i + 1] === '<') {
        depth++;
        i += 2;
        continue;
      }
      if (raw[i] === '>' && raw[i + 1] === '>') {
        depth--;
        i += 2;
        if (depth === 0) return raw.slice(open, i);
        continue;
      }
      i++;
    }
    return null;
  };

  // Walk /Pages tree to collect page object numbers
  const pageObjNums: number[] = [];
  const rootDict = await readObjectDict(rootObjNum);
  const pagesRoot = rootDict ? extractRefObjNumWeb('Pages', rootDict) : null;
  const visitedPages = new Set<number>();
  const walkPages = async (nodeNum: number) => {
    if (visitedPages.has(nodeNum)) return;
    visitedPages.add(nodeNum);
    const dict = await readObjectDict(nodeNum);
    if (!dict) return;
    const kids = extractBracketArrayWeb('Kids', dict);
    if (kids) {
      for (const kid of parseAllRefObjNumsWeb(kids)) {
        await walkPages(kid);
      }
    } else if (dict.includes('/Type /Page') || dict.includes('/Type/Page')) {
      pageObjNums.push(nodeNum);
    }
  };
  if (pagesRoot !== null) await walkPages(pagesRoot);

  let maxObjNum = trailerSize;
  for (const k of locations.keys()) {
    if (k > maxObjNum) maxObjNum = k;
  }

  return {
    lastXRefOffset,
    isXRefStream: firstWasStream,
    trailerSize: Math.max(trailerSize, maxObjNum + 1),
    rootObjNum,
    infoRef,
    idArray,
    maxObjNum,
    locations,
    pageObjNums,
    readObjectRaw,
    readObjectDict,
  };
}

async function findExistingSigFieldObjNumWeb(
  fieldName: string,
  structure: PDFXRefStructureWeb,
  _pdfBytes: Uint8Array
): Promise<number | null> {
  for (const objNum of structure.locations.keys()) {
    const dict = await structure.readObjectDict(objNum);
    if (!dict) continue;
    if ((dict.includes('/FT /Sig') || dict.includes('/FT/Sig')) && extractPDFStringFromDict('T', dict) === fieldName) {
      return objNum;
    }
  }
  return null;
}

// MARK: - Low-Level Byte & PDF Dictionary Utilities

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, start: number, end: number): number {
  const limit = Math.min(end, haystack.length) - needle.length;
  for (let i = start; i <= limit; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function lastIndexOfBytes(haystack: Uint8Array, needle: Uint8Array, start: number, end: number): number {
  const limit = Math.min(end, haystack.length) - needle.length;
  for (let i = limit; i >= start; i--) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function findEnclosingDictStartBytes(data: Uint8Array, before: number, limit: number): number {
  let depth = 0;
  for (let i = before - 1; i >= limit + 1; i--) {
    if (data[i] === 0x3e && data[i - 1] === 0x3e) {
      depth++;
      i--;
    } else if (data[i] === 0x3c && data[i - 1] === 0x3c) {
      if (depth === 0) return i - 1;
      depth--;
      i--;
    }
  }
  return -1;
}

function findMatchingDictEndBytes(data: Uint8Array, start: number, limit: number): number {
  let depth = 0;
  let i = start;
  while (i + 1 < limit) {
    if (data[i] === 0x28) {
      let p = 1;
      i++;
      while (i < limit && p > 0) {
        if (data[i] === 0x5c) {
          i += 2;
          continue;
        }
        if (data[i] === 0x28) p++;
        else if (data[i] === 0x29) p--;
        i++;
      }
      continue;
    }
    if (data[i] === 0x3c && data[i + 1] === 0x3c) {
      depth++;
      i += 2;
      continue;
    }
    if (data[i] === 0x3e && data[i + 1] === 0x3e) {
      depth--;
      i += 2;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return -1;
}

function isPdfWs(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\0' || ch === '\f';
}

function isPdfDelim(ch: string): boolean {
  return isPdfWs(ch) || ch === '/' || ch === '<' || ch === '>' || ch === '[' || ch === ']' || ch === '(' || ch === ')' || ch === '%';
}

function findDictEntryValueWeb(
  key: string,
  dictStr: string
): { start: number; end: number; value: string } | null {
  const outer = dictStr.indexOf('<<');
  if (outer < 0) return null;
  let i = outer + 2;
  const end = dictStr.length;

  const skipWs = () => {
    while (i < end && isPdfWs(dictStr[i])) i++;
  };

  const readToken = (): { start: number; end: number } | null => {
    skipWs();
    if (i >= end) return null;
    const start = i;
    const ch = dictStr[i];
    if (ch === '(') {
      let d = 0;
      while (i < end) {
        if (dictStr[i] === '\\') {
          i += 2;
          continue;
        }
        if (dictStr[i] === '(') d++;
        else if (dictStr[i] === ')') {
          d--;
          i++;
          if (d === 0) break;
          continue;
        }
        i++;
      }
      return { start, end: i };
    }
    if (ch === '<') {
      if (dictStr[i + 1] === '<') {
        let d = 0;
        while (i < end) {
          if (dictStr[i] === '<' && dictStr[i + 1] === '<') {
            d++;
            i += 2;
          } else if (dictStr[i] === '>' && dictStr[i + 1] === '>') {
            d--;
            i += 2;
            if (d === 0) break;
          } else if (dictStr[i] === '(') {
            readToken();
          } else {
            i++;
          }
        }
        return { start, end: i };
      }
      while (i < end) {
        const c = dictStr[i++];
        if (c === '>') break;
      }
      return { start, end: i };
    }
    if (ch === '[') {
      let d = 0;
      while (i < end) {
        if (dictStr[i] === '[') {
          d++;
          i++;
        } else if (dictStr[i] === ']') {
          d--;
          i++;
          if (d === 0) break;
        } else if (dictStr[i] === '(') {
          readToken();
        } else {
          i++;
        }
      }
      return { start, end: i };
    }
    if (ch === '/') i++;
    while (i < end && !isPdfDelim(dictStr[i])) i++;
    return { start, end: i };
  };

  while (i < end) {
    skipWs();
    if (i >= end || (dictStr[i] === '>' && dictStr[i + 1] === '>')) break;
    if (dictStr[i] === '%') {
      while (i < end && dictStr[i] !== '\n' && dictStr[i] !== '\r') i++;
      continue;
    }
    const kTok = readToken();
    if (!kTok) break;
    const kStr = dictStr.slice(kTok.start, kTok.end);
    if (!kStr.startsWith('/')) continue;

    const vTok = readToken();
    if (!vTok) break;
    let valEnd = vTok.end;
    const firstVal = dictStr.slice(vTok.start, vTok.end);
    if (/^\d+$/.test(firstVal)) {
      const saved = i;
      const gTok = readToken();
      const rTok = gTok && /^\d+$/.test(dictStr.slice(gTok.start, gTok.end)) ? readToken() : null;
      if (rTok && dictStr.slice(rTok.start, rTok.end) === 'R') {
        valEnd = rTok.end;
      } else {
        i = saved;
      }
    }

    if (kStr.slice(1) === key) {
      return { start: vTok.start, end: valEnd, value: dictStr.slice(vTok.start, valEnd) };
    }
  }
  return null;
}

function extractSingleIndirectRefForKey(key: string, dictStr: string): { objNum: number; gen: number } | null {
  const entry = findDictEntryValueWeb(key, dictStr);
  if (!entry) return null;
  const m = /^\s*(\d+)\s+(\d+)\s+R\s*$/.exec(entry.value);
  return m ? { objNum: Number.parseInt(m[1], 10), gen: Number.parseInt(m[2], 10) } : null;
}

function extractInlineDictForKey(key: string, dictStr: string): string | null {
  const entry = findDictEntryValueWeb(key, dictStr);
  if (!entry) return null;
  const t = entry.value.trim();
  return t.startsWith('<<') && t.endsWith('>>') ? t : null;
}

async function appendRefToDictArrayWeb(
  dictStr: string,
  key: string,
  refToAdd: string,
  structure: PDFXRefStructureWeb
): Promise<string> {
  const entry = findDictEntryValueWeb(key, dictStr);
  if (entry) {
    const trimmed = entry.value.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      const inner = trimmed.slice(1, -1).trim();
      if (inner.includes(refToAdd)) return dictStr;
      const updated = inner ? `[${inner} ${refToAdd}]` : `[${refToAdd}]`;
      return dictStr.slice(0, entry.start) + updated + dictStr.slice(entry.end);
    }
    const m = /^(\d+)\s+(\d+)\s+R$/.exec(trimmed);
    if (m) {
      const objRaw = await structure.readObjectRaw(Number.parseInt(m[1], 10));
      if (objRaw) {
        const s = objRaw.indexOf('[');
        const e = objRaw.lastIndexOf(']');
        if (s >= 0 && e > s) {
          const inner = objRaw.slice(s + 1, e).trim();
          const updated = inner.includes(refToAdd)
            ? `[${inner}]`
            : inner
              ? `[${inner} ${refToAdd}]`
              : `[${refToAdd}]`;
          return dictStr.slice(0, entry.start) + updated + dictStr.slice(entry.end);
        }
      }
    }
  }
  return replaceOrInsertDictEntryWeb(dictStr, key, `[${refToAdd}]`);
}

function replaceOrInsertDictEntryWeb(dictStr: string, key: string, value: string): string {
  const entry = findDictEntryValueWeb(key, dictStr);
  if (entry) {
    return dictStr.slice(0, entry.start) + value + dictStr.slice(entry.end);
  }
  const closeIdx = dictStr.lastIndexOf('>>');
  if (closeIdx < 0) return dictStr;
  return dictStr.slice(0, closeIdx) + ` /${key} ${value} ` + dictStr.slice(closeIdx);
}

function extractPDFStringFromDict(key: string, dictStr: string): string | null {
  const entry = findDictEntryValueWeb(key, dictStr);
  if (!entry) return null;
  return decodePdfLibString(entry.value.trim());
}

function decodePdfLibString(raw: string): string | null {
  if (raw.startsWith('(') && raw.endsWith(')')) {
    const inner = raw.slice(1, -1);
    let out = '';
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\' && i + 1 < inner.length) {
        const n = inner[++i];
        if (n === 'n') out += '\n';
        else if (n === 'r') out += '\r';
        else if (n === 't') out += '\t';
        else if (n === '(' || n === ')' || n === '\\') out += n;
        else if (n >= '0' && n <= '7') {
          let oct = n;
          if (i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
          if (i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
          out += String.fromCharCode(Number.parseInt(oct, 8));
        } else {
          out += n;
        }
      } else {
        out += inner[i];
      }
    }
    return out;
  }
  if (raw.startsWith('<') && !raw.startsWith('<<') && raw.endsWith('>')) {
    const bytes = hexToBytes(raw.slice(1, -1));
    if (!bytes) return null;
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      let out = '';
      for (let i = 2; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      }
      return out;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  return null;
}

function encodePDFStringWeb(str: string): string {
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
  return `(${escaped})`;
}

function parsePDFDate(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('D:')) s = s.slice(2);
  s = s.replace(/'/g, '');
  const m = /^(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+-]\d{2}\d{2})?/.exec(s);
  if (!m) return null;
  const yr = Number.parseInt(m[1], 10);
  const mo = (Number.parseInt(m[2] ?? '1', 10) || 1) - 1;
  const dy = Number.parseInt(m[3] ?? '1', 10) || 1;
  const hr = Number.parseInt(m[4] ?? '0', 10) || 0;
  const mn = Number.parseInt(m[5] ?? '0', 10) || 0;
  const sc = Number.parseInt(m[6] ?? '0', 10) || 0;
  let ts = Date.UTC(yr, mo, dy, hr, mn, sc);
  const tz = m[7];
  if (tz && tz !== 'Z' && tz.length === 5) {
    const sign = tz[0] === '+' ? 1 : -1;
    const tzH = Number.parseInt(tz.slice(1, 3), 10);
    const tzM = Number.parseInt(tz.slice(3, 5), 10);
    ts -= sign * (tzH * 60 + tzM) * 60_000;
  }
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
}

function formatPDFDateWeb(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const hh = pad(Math.floor(absMin / 60));
  const mm = pad(absMin % 60);
  return `D:${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${sign}${hh}'${mm}'`;
}

function formatDisplayDateWithOffset(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`;
}

function fmtNum(v: number): string {
  return Math.abs(Math.round(v) - v) < 0.005 ? String(Math.round(v)) : v.toFixed(2);
}

function makeUniqueFieldNameWeb(pdfBytes: Uint8Array): string {
  for (let i = 1; i <= 999; i++) {
    const cand = `TissueBox_Sig_${i}`;
    if (indexOfBytes(pdfBytes, latin1ToBytes(`(${cand})`), 0, pdfBytes.length) < 0) {
      return cand;
    }
  }
  return `TissueBox_Sig_${Date.now()}`;
}

function extractIntWeb(key: string, text: string): number | null {
  const m = new RegExp(`/${key}(?![A-Za-z0-9])\\s*(-?\\d+)`).exec(text);
  return m ? Number.parseInt(m[1], 10) : null;
}

function extractRefObjNumWeb(key: string, text: string): number | null {
  const m = new RegExp(`/${key}(?![A-Za-z0-9])\\s*(\\d+)\\s+\\d+\\s+R`).exec(text);
  return m ? Number.parseInt(m[1], 10) : null;
}

function extractFullRefWeb(key: string, text: string): string | null {
  const m = new RegExp(`/${key}(?![A-Za-z0-9])\\s*(\\d+\\s+\\d+\\s+R)`).exec(text);
  return m ? m[1] : null;
}

function extractBracketArrayWeb(key: string, text: string): string | null {
  const m = new RegExp(`/${key}(?![A-Za-z0-9])\\s*(\\[[^\\]]*\\])`).exec(text);
  return m ? m[1] : null;
}

function extractIntArrayWeb(key: string, text: string): number[] | null {
  const arr = extractBracketArrayWeb(key, text);
  if (!arr) return null;
  const nums = arr
    .slice(1, -1)
    .trim()
    .split(/\s+/)
    .map((s) => Number.parseInt(s, 10))
    .filter((n) => Number.isFinite(n));
  return nums.length > 0 ? nums : null;
}

function parseAllRefObjNumsWeb(arrStr: string): number[] {
  const refs: number[] = [];
  const re = /(\d+)\s+\d+\s+R/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(arrStr)) !== null) {
    refs.push(Number.parseInt(m[1], 10));
  }
  return refs;
}
