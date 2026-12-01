import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addUserTrustedCertificate,
  getBuiltInCCARoots,
  inspectPFXIdentitiesWeb,
  isBuiltInCCATrustEnabled,
  loadUserTrustedRoots,
  parseX509Certificate,
  removeUserTrustedRoot,
  setBuiltInCCATrustEnabled,
  type PDFDigitalSignatureInfo,
  type PDFDigitalSignatureStatus,
  type PDFDigitalSignRequest,
  type PDFSignaturePlacement,
  type PDFSignatureSubFilter,
  type PDFSignatureVerificationReport,
  type PDFSigningIdentity,
  type PDFTrustedRootEntry,
  type PDFUnsignedSignatureField,
} from '../engine/pdfDigitalSignature';
import { loadSavedSignatures } from '../engine/signatureStore';
import { base64ToBytes } from '../engine/wbCodec';
import type { PDFNormalizedRect, SavedSignature } from '../types/model';
import { getDesktopBridge, type DesktopPKCS11DriverInfo } from '../utils/desktopBridge';
import { Icon } from './Icons';

// MARK: - Status Color & Icon Helpers

function statusTint(status: PDFDigitalSignatureStatus | null): string {
  switch (status) {
    case 'validTrusted':
      return '#22a855';
    case 'validUntrusted':
    case 'validExpired':
    case 'validModifiedAfterSigning':
      return '#e68a00';
    case 'invalid':
      return '#e53935';
    default:
      return 'var(--accent)';
  }
}

export const SealShieldIcon: React.FC<{
  status: PDFDigitalSignatureStatus | null;
  size?: number;
}> = ({ status, size = 16 }) => {
  if (status === 'invalid') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
        <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" />
      </svg>
    );
  }
  if (status === 'validUntrusted' || status === 'validExpired' || status === 'validModifiedAfterSigning') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
        <path d="M12 8v4M12 16h.01" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2l7 4v6c0 5-3.5 9-7 10-3.5-1-7-5-7-10V6l7-4z" />
      <path d="M8.5 12.2l2.3 2.3 4.8-4.8" />
    </svg>
  );
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatShortDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// MARK: - 1. Floating Digital Signature Status Banner (Acrobat-style)

export interface PDFDigitalSignatureBannerProps {
  report: PDFSignatureVerificationReport;
  dockEdge: 'top' | 'bottom' | 'left' | 'right';
  onInspectSignatures: () => void;
  onSignPDF: () => void;
  onDismiss: () => void;
}

export const PDFDigitalSignatureBanner: React.FC<PDFDigitalSignatureBannerProps> = ({
  report,
  dockEdge,
  onInspectSignatures,
  onSignPDF,
  onDismiss,
}) => {
  if (report.signatures.length === 0) return null;
  const tint = statusTint(report.overallStatus);
  const placeAtTop = dockEdge === 'bottom';

  return (
    <div
      className="glass-surface"
      role="status"
      aria-live="polite"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: '50%',
        transform: 'translateX(-50%)',
        ...(placeAtTop ? { top: 16 } : { bottom: 16 }),
        zIndex: 420,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '7px 12px 7px 14px',
        borderRadius: 9999,
        maxWidth: 'min(720px, calc(100vw - 32px))',
        border: `1px solid color-mix(in srgb, ${tint} 45%, transparent)`,
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.14)',
      }}
    >
      <span style={{ color: tint, display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        <SealShieldIcon status={report.overallStatus} size={17} />
      </span>
      <span
        style={{
          fontSize: 12.5,
          fontWeight: 600,
          color: 'var(--text)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {report.bannerSummary}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, marginLeft: 4 }}>
        <button
          type="button"
          className="secondary-pill-btn"
          style={{ padding: '4px 10px', fontSize: 11.5 }}
          onClick={onInspectSignatures}
        >
          Signatures ({report.signatures.length})
        </button>
        <button
          type="button"
          className="primary-pill-btn"
          style={{
            padding: '4px 10px',
            fontSize: 11.5,
            background: report.overallStatus === 'invalid' ? 'var(--accent)' : tint,
          }}
          onClick={onSignPDF}
        >
          Co-Sign…
        </button>
        <button
          type="button"
          aria-label="Hide signature banner"
          title="Hide signature banner"
          onClick={onDismiss}
          style={{
            width: 22,
            height: 22,
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            color: 'var(--text-secondary)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
          }}
        >
          <Icon name="close" size={12} />
        </button>
      </div>
    </div>
  );
};

// MARK: - 2. Inspector Digital Signatures Tab Section (Verification + Trust Store)

export interface PDFDigitalSignaturesSectionProps {
  report: PDFSignatureVerificationReport | null;
  verifying?: boolean;
  onReverify: () => void;
  onTrustCertificate: (derBase64: string, label: string) => void;
  onRemoveTrustedRoot: (fingerprint: string) => void;
  onToggleBuiltInCCA: (enabled: boolean) => void;
  onJumpToPage: (pageIndex: number) => void;
  onOpenSignModal: () => void;
}

export const PDFDigitalSignaturesSection: React.FC<PDFDigitalSignaturesSectionProps> = ({
  report,
  verifying = false,
  onReverify,
  onTrustCertificate,
  onRemoveTrustedRoot,
  onToggleBuiltInCCA,
  onJumpToPage,
  onOpenSignModal,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [showTrustManager, setShowTrustManager] = useState(false);
  const [trustCCA, setTrustCCA] = useState(() => isBuiltInCCATrustEnabled());
  const [builtInRoots, setBuiltInRoots] = useState<PDFTrustedRootEntry[]>([]);
  const [userRoots, setUserRoots] = useState<PDFTrustedRootEntry[]>(() => loadUserTrustedRoots());
  const [importNote, setImportNote] = useState<string | null>(null);
  const certInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void getBuiltInCCARoots().then(setBuiltInRoots);
  }, []);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleImportCertFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = await file.arrayBuffer();
    const before = userRoots.length;
    const updated = await addUserTrustedCertificate(new Uint8Array(buf));
    setUserRoots(updated);
    if (updated.length > before) {
      setImportNote(`Added trusted certificate from ${file.name}.`);
      onReverify();
    } else {
      setImportNote('Certificate is already trusted or could not be parsed.');
    }
  };

  const sigs = report?.signatures ?? [];
  const unsignedFields = report?.unsignedFields ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Action Row */}
      <div style={{ display: 'flex', gap: 8 }}>
        <button
          type="button"
          className="primary-pill-btn"
          style={{ flex: 1, justifyContent: 'center' }}
          onClick={onOpenSignModal}
        >
          <SealShieldIcon status="validTrusted" size={15} />
          <span>Digitally Sign PDF (DSC)…</span>
        </button>
        <button
          type="button"
          className="secondary-pill-btn"
          disabled={verifying}
          onClick={() => {
            setUserRoots(loadUserTrustedRoots());
            setTrustCCA(isBuiltInCCATrustEnabled());
            onReverify();
          }}
        >
          {verifying ? 'Verifying…' : 'Re-verify'}
        </button>
      </div>

      {/* Signatures List */}
      {sigs.length === 0 ? (
        <div
          style={{
            padding: 14,
            borderRadius: 12,
            background: 'var(--hover)',
            border: '1px solid var(--surface-border)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: '50%',
                background: 'rgba(128,128,128,0.14)',
                color: 'var(--text-secondary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <SealShieldIcon status={null} size={18} />
            </div>
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600 }}>No Digital Signatures</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2, lineHeight: 1.4 }}>
                This PDF has not been cryptographically signed yet. Sign it using a Class 3 DSC USB token
                (ProxKey / ePass 2003) in Tissue Box Desktop, or a local PFX / P12 certificate.
              </div>
            </div>
          </div>
          {unsignedFields.length > 0 && (
            <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 600 }}>
              {unsignedFields.length} blank signature field(s) detected:{' '}
              {unsignedFields.map((f) => f.fieldName).join(', ')}
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--text-secondary)',
            }}
          >
            Embedded Signatures ({sigs.length})
          </div>
          {sigs.map((sig: PDFDigitalSignatureInfo) => {
            const tint = statusTint(sig.status);
            const expanded = expandedIds.has(sig.id);
            const cert = sig.certificate;
            return (
              <div
                key={sig.id}
                style={{
                  padding: 13,
                  borderRadius: 12,
                  background: 'var(--hover)',
                  border: `1px solid color-mix(in srgb, ${tint} 36%, var(--surface-border))`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {/* Header */}
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: '50%',
                      background: `color-mix(in srgb, ${tint} 16%, transparent)`,
                      color: tint,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <SealShieldIcon status={sig.status} size={17} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
                      <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {sig.displaySignerName}
                      </strong>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: tint,
                          background: `color-mix(in srgb, ${tint} 14%, transparent)`,
                          padding: '2px 8px',
                          borderRadius: 9999,
                          flexShrink: 0,
                        }}
                      >
                        {sig.statusShortBadge}
                      </span>
                    </div>
                    {cert?.subjectOrg && (
                      <div style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)', marginTop: 1 }}>
                        {cert.subjectOrg}
                      </div>
                    )}
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3, lineHeight: 1.4 }}>
                      {sig.statusMessage}
                    </div>
                  </div>
                </div>

                {/* Key Facts */}
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: 'var(--surface)',
                    border: '1px solid var(--surface-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 11.5,
                  }}
                >
                  <FactRow label="Field" value={sig.fieldName} />
                  {sig.effectiveSigningDate && (
                    <FactRow
                      label="Signed On"
                      value={formatDateTime(sig.effectiveSigningDate) + (sig.timestampInfo ? ' (TSA Timestamped)' : '')}
                    />
                  )}
                  {cert?.issuerDisplayName && <FactRow label="Issued By" value={cert.issuerDisplayName} />}
                  {sig.reason && <FactRow label="Reason" value={sig.reason} />}
                  {sig.location && <FactRow label="Location" value={sig.location} />}
                  <FactRow
                    label="Integrity"
                    value={
                      sig.digestMatches && sig.cryptoSignatureValid
                        ? `${sig.digestAlgorithm} verified • ${sig.coversEntireDocument ? 'Full document' : 'Revision covered'}`
                        : `Verification failed (${sig.digestAlgorithm})`
                    }
                  />
                </div>

                {/* Action Row */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="secondary-pill-btn"
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => toggleExpand(sig.id)}
                  >
                    {expanded ? 'Hide Certificate' : 'Certificate Details'}
                  </button>
                  {sig.pageIndex !== null && (
                    <button
                      type="button"
                      className="secondary-pill-btn"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => onJumpToPage(sig.pageIndex!)}
                    >
                      Page {sig.pageIndex + 1}
                    </button>
                  )}
                  <div style={{ flex: 1 }} />
                  {sig.status === 'validUntrusted' && (sig.certificateChain[sig.certificateChain.length - 1] ?? cert) && (
                    <button
                      type="button"
                      className="primary-pill-btn"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => {
                        const target = sig.certificateChain[sig.certificateChain.length - 1] ?? cert!;
                        onTrustCertificate(target.derBase64, target.displayName);
                        setTimeout(() => setUserRoots(loadUserTrustedRoots()), 120);
                      }}
                    >
                      Trust Certificate
                    </button>
                  )}
                </div>

                {/* Expanded X.509 Details */}
                {expanded && cert && (
                  <div
                    style={{
                      borderTop: '1px solid var(--surface-border)',
                      paddingTop: 8,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      fontSize: 11.5,
                    }}
                  >
                    <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.05em' }}>
                      X.509 CERTIFICATE DETAILS
                    </div>
                    <FactRow label="Serial" value={cert.serialHex} mono />
                    <FactRow label="Public Key" value={`${cert.publicKeyAlgorithm} (${cert.keySizeBits}-bit)`} />
                    <FactRow
                      label="Validity"
                      value={`${formatShortDate(cert.notBefore)} – ${formatShortDate(cert.notAfter)}`}
                    />
                    {cert.keyUsage.displayNames.length > 0 && (
                      <FactRow label="Key Usage" value={cert.keyUsage.displayNames.join(', ')} />
                    )}
                    {cert.subjectSerialNumber && <FactRow label="Subject ID" value={cert.subjectSerialNumber} />}
                    <FactRow label="SubFilter" value={sig.subFilter} mono />
                    <FactRow label="SHA-256" value={`${cert.sha256Fingerprint.slice(0, 47)}…`} mono />

                    {sig.certificateChain.length > 1 && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 4 }}>
                          CERTIFICATE CHAIN ({sig.certificateChain.length})
                        </div>
                        {sig.certificateChain.map((c, idx) => (
                          <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, padding: '2px 0' }}>
                            <span>
                              {idx + 1}. {c.displayName}
                            </span>
                            <span style={{ color: 'var(--text-secondary)' }}>{c.isCA ? 'CA' : 'Signer'}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {sig.timestampInfo && (
                      <div style={{ marginTop: 6 }}>
                        <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)', marginBottom: 4 }}>
                          RFC 3161 TIMESTAMP
                        </div>
                        <FactRow label="TSA" value={sig.timestampInfo.tsaName} />
                        <FactRow label="Time" value={formatDateTime(sig.timestampInfo.genTime)} />
                        <FactRow
                          label="Status"
                          value={
                            sig.timestampInfo.imprintMatchesSignature && sig.timestampInfo.tsaSignatureValid
                              ? `Valid (${sig.timestampInfo.hashAlgorithm})`
                              : 'Unverified'
                          }
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Trusted Certificates & India CCA Manager */}
      <div
        style={{
          padding: 12,
          borderRadius: 12,
          background: 'var(--hover)',
          border: '1px solid var(--surface-border)',
        }}
      >
        <button
          type="button"
          onClick={() => setShowTrustManager((v) => !v)}
          style={{
            width: '100%',
            background: 'transparent',
            border: 'none',
            padding: 0,
            color: 'var(--text)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            cursor: 'pointer',
            fontSize: 12.5,
            fontWeight: 600,
          }}
        >
          <span>Trusted Certificates &amp; India CCA Roots</span>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{showTrustManager ? '▲' : '▼'}</span>
        </button>

        {showTrustManager && (
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={trustCCA}
                onChange={(e) => {
                  const val = e.target.checked;
                  setTrustCCA(val);
                  setBuiltInCCATrustEnabled(val);
                  onToggleBuiltInCCA(val);
                }}
                style={{ marginTop: 3 }}
              />
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>Trust India CCA Root CAs</div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Automatically verifies DSCs from eMudhra, Pantasign, VSign, Capricorn, SafeScrypt &amp; all CCA-licensed CAs.
                </div>
              </div>
            </label>

            {trustCCA &&
              builtInRoots.map((r) => (
                <div
                  key={r.id}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'var(--surface)',
                    border: '1px solid var(--surface-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11.5,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{r.label}</div>
                    <div style={{ fontSize: 10, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      SHA-256: {r.sha256Fingerprint.slice(0, 29)}…
                    </div>
                  </div>
                  <span style={{ fontSize: 10, color: '#22a855', fontWeight: 700 }}>Built-in</span>
                </div>
              ))}

            <div
              style={{
                borderTop: '1px solid var(--surface-border)',
                paddingTop: 10,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 600 }}>Custom Trusted Certificates ({userRoots.length})</span>
              <input
                ref={certInputRef}
                type="file"
                accept=".cer,.crt,.pem,.der"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportCertFile(e)}
              />
              <button
                type="button"
                className="secondary-pill-btn"
                style={{ padding: '4px 10px', fontSize: 11.5 }}
                onClick={() => certInputRef.current?.click()}
              >
                Import .cer / .pem…
              </button>
            </div>

            {importNote && <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{importNote}</div>}

            {userRoots.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                No custom trusted certificates yet. Import a CA root (.cer, .crt, .der, .pem) or click
                “Trust Certificate” on any signature above.
              </div>
            ) : (
              userRoots.map((r) => (
                <div
                  key={r.id}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'var(--surface)',
                    border: '1px solid var(--surface-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 11.5,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{r.label}</div>
                    <div style={{ fontSize: 10, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                      SHA-256: {r.sha256Fingerprint.slice(0, 29)}…
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${r.label}`}
                    onClick={() => {
                      const next = removeUserTrustedRoot(r.sha256Fingerprint);
                      setUserRoots(next);
                      onRemoveTrustedRoot(r.sha256Fingerprint);
                    }}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: '#e53935',
                      cursor: 'pointer',
                      padding: 4,
                    }}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};

const FactRow: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono }) => (
  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
    <span style={{ width: 88, flexShrink: 0, color: 'var(--text-secondary)', fontWeight: 600, fontSize: 11 }}>
      {label}
    </span>
    <span
      style={{
        flex: 1,
        color: 'var(--text)',
        wordBreak: 'break-word',
        fontFamily: mono ? 'monospace' : undefined,
        fontSize: mono ? 10.5 : 11.5,
      }}
    >
      {value}
    </span>
  </div>
);

// MARK: - 3. Sign PDF with DSC / Certificate Modal

type StampPresetKey = 'bottomRight' | 'bottomLeft' | 'topRight' | 'topLeft' | 'bottomCenter';

const STAMP_PRESETS: Record<StampPresetKey, { label: string; rect: PDFNormalizedRect }> = {
  bottomRight: { label: 'Bottom Right', rect: { x: 0.6, y: 0.85, width: 0.34, height: 0.1 } },
  bottomLeft: { label: 'Bottom Left', rect: { x: 0.06, y: 0.85, width: 0.34, height: 0.1 } },
  topRight: { label: 'Top Right', rect: { x: 0.6, y: 0.05, width: 0.34, height: 0.1 } },
  topLeft: { label: 'Top Left', rect: { x: 0.06, y: 0.05, width: 0.34, height: 0.1 } },
  bottomCenter: { label: 'Bottom Center', rect: { x: 0.33, y: 0.85, width: 0.34, height: 0.1 } },
};

const CUSTOM_DRIVER_STORAGE_KEY = 'TissueBox.CustomPKCS11DriverPath.v1';
const SAVED_TSA_STORAGE_KEY = 'TissueBox.CustomTSAURL.v1';

export interface PDFDigitalSignModalProps {
  documentName: string;
  pageCount: number;
  currentPageIndex: number;
  unsignedFields: PDFUnsignedSignatureField[];
  hasUnsavedCanvasAnnotations: boolean;
  hasExistingDigitalSignatures: boolean;
  onPerformSign: (
    request: PDFDigitalSignRequest,
    flattenAnnotationsFirst: boolean,
    exportToFile: boolean
  ) => Promise<void>;
  onClose: () => void;
}

type SourceTab = 'dscToken' | 'pfxFile';

export const PDFDigitalSignModal: React.FC<PDFDigitalSignModalProps> = ({
  documentName,
  pageCount,
  currentPageIndex,
  unsignedFields,
  hasUnsavedCanvasAnnotations,
  hasExistingDigitalSignatures,
  onPerformSign,
  onClose,
}) => {
  const desktopBridge = useMemo(() => getDesktopBridge(), []);
  const isWindowsDesktop = desktopBridge?.platform === 'win32';
  const isDesktop = Boolean(desktopBridge);

  const [sourceTab, setSourceTab] = useState<SourceTab>(isDesktop ? 'dscToken' : 'pfxFile');
  const [useWinCertStore, setUseWinCertStore] = useState<boolean>(isWindowsDesktop);

  // Desktop DSC token state
  const [detectedDrivers, setDetectedDrivers] = useState<DesktopPKCS11DriverInfo[]>([]);
  const [customDriverPath, setCustomDriverPath] = useState<string>(() => {
    try {
      return localStorage.getItem(CUSTOM_DRIVER_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [tokenPIN, setTokenPIN] = useState('');
  const [dscIdentities, setDscIdentities] = useState<PDFSigningIdentity[]>([]);
  const [isScanning, setIsScanning] = useState(false);

  // PFX state
  const [pfxFileName, setPfxFileName] = useState('');
  const [pfxBytes, setPfxBytes] = useState<Uint8Array | null>(null);
  const [pfxPassword, setPfxPassword] = useState('');
  const [pfxIdentities, setPfxIdentities] = useState<PDFSigningIdentity[]>([]);
  const pfxInputRef = useRef<HTMLInputElement>(null);

  // Options
  const [selectedIdentityId, setSelectedIdentityId] = useState<string | null>(null);
  const [placementMode, setPlacementMode] = useState<'visible' | 'existingField' | 'invisible'>('visible');
  const [targetPageIndex, setTargetPageIndex] = useState(() =>
    Math.max(0, Math.min(currentPageIndex, Math.max(0, pageCount - 1)))
  );
  const [stampPreset, setStampPreset] = useState<StampPresetKey>('bottomRight');
  const [selectedUnsignedField, setSelectedUnsignedField] = useState(unsignedFields[0]?.fieldName ?? '');
  const [reason, setReason] = useState('I approve this document');
  const [location, setLocation] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [subFilter, setSubFilter] = useState<PDFSignatureSubFilter>('adbe.pkcs7.detached');
  const [savedHandwritten] = useState<SavedSignature[]>(() => loadSavedSignatures());
  const [selectedHandwrittenId, setSelectedHandwrittenId] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [tsaURL, setTsaURL] = useState(() => {
    try {
      return localStorage.getItem(SAVED_TSA_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [enableTSA, setEnableTSA] = useState(() => Boolean(tsaURL));
  const [flattenFirst, setFlattenFirst] = useState(false);

  const [isSigning, setIsSigning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeIdentities = sourceTab === 'dscToken' ? dscIdentities : pfxIdentities;
  const selectedIdentity = useMemo(
    () => activeIdentities.find((i) => i.id === selectedIdentityId && i.isSigningCapable) ?? null,
    [activeIdentities, selectedIdentityId]
  );

  const autoSelectFirst = useCallback((list: PDFSigningIdentity[]) => {
    const first = list.find((i) => i.isSigningCapable);
    setSelectedIdentityId(first?.id ?? null);
  }, []);

  const scanDesktopDSC = useCallback(async () => {
    if (!desktopBridge) return;
    setIsScanning(true);
    setErrorMsg(null);
    try {
      if (useWinCertStore && desktopBridge.listWindowsCertStoreIdentities) {
        const raw = await desktopBridge.listWindowsCertStoreIdentities();
        const parsed: PDFSigningIdentity[] = [];
        for (const item of raw) {
          const cert = await parseX509Certificate(base64ToBytes(item.certBase64));
          if (!cert || cert.isCA) continue;
          parsed.push({
            id: `win-${item.thumbprint}`,
            source: 'windowsStore',
            tokenLabel: item.friendlyName || 'Windows DSC / Certificate Store',
            thumbprint: item.thumbprint,
            certificate: cert,
            certificateChainDERBase64: item.chainBase64?.length ? item.chainBase64 : [cert.derBase64],
            isSigningCapable: cert.isSigningCapable,
            isEncryptionOnly: cert.isEncryptionOnly,
          });
        }
        parsed.sort((a, b) => Number(b.isSigningCapable) - Number(a.isSigningCapable));
        setDscIdentities(parsed);
        autoSelectFirst(parsed);
        if (parsed.length === 0) {
          setErrorMsg(
            'No DSC certificates found in Windows Personal Certificate Store. Plug in your ProxKey or ePass 2003 USB token and click Refresh.'
          );
        }
      } else if (desktopBridge.listPKCS11Identities) {
        const drivers = (await desktopBridge.discoverPKCS11Drivers?.(customDriverPath)) ?? [];
        setDetectedDrivers(drivers);
        const res = await desktopBridge.listPKCS11Identities(customDriverPath || undefined, tokenPIN || undefined);
        const rawCerts: Array<{
          item: (typeof res.items)[number];
          cert: NonNullable<Awaited<ReturnType<typeof parseX509Certificate>>>;
        }> = [];
        for (const item of res.items ?? []) {
          const cert = await parseX509Certificate(base64ToBytes(item.certBase64));
          if (cert) rawCerts.push({ item, cert });
        }
        const parsed: PDFSigningIdentity[] = [];
        const seen = new Set<string>();
        for (const entry of rawCerts) {
          if (entry.cert.isCA || seen.has(entry.cert.sha256Fingerprint)) continue;
          seen.add(entry.cert.sha256Fingerprint);
          const chain = [entry.cert.derBase64];
          let cur = entry.cert;
          for (let step = 0; step < 5; step++) {
            const issuer = rawCerts.find(
              (c) => c.cert.sha256Fingerprint !== cur.sha256Fingerprint && c.cert.subjectCN === cur.issuerCN
            );
            if (!issuer || chain.includes(issuer.cert.derBase64)) break;
            chain.push(issuer.cert.derBase64);
            cur = issuer.cert;
          }
          parsed.push({
            id: `pkcs11-${entry.item.slotID}-${entry.cert.sha256Fingerprint}`,
            source: 'pkcs11Token',
            tokenLabel: entry.item.tokenLabel || entry.item.driverName,
            pkcs11LibraryPath: entry.item.libraryPath,
            pkcs11SlotID: entry.item.slotID,
            pkcs11ObjectIDHex: entry.item.objectIDHex,
            certificate: entry.cert,
            certificateChainDERBase64: chain,
            isSigningCapable: entry.cert.isSigningCapable,
            isEncryptionOnly: entry.cert.isEncryptionOnly,
          });
        }
        parsed.sort((a, b) => Number(b.isSigningCapable) - Number(a.isSigningCapable));
        setDscIdentities(parsed);
        autoSelectFirst(parsed);
        if (parsed.length === 0) {
          setErrorMsg(
            res.error ||
              (drivers.length === 0
                ? 'No ProxKey / ePass 2003 / OpenSC PKCS#11 driver found. Install your token driver or choose a custom .so / .dll library.'
                : 'No DSC USB token detected. Plug in your ProxKey / ePass 2003 token (enter PIN if required) and click Scan Token.')
          );
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsScanning(false);
    }
  }, [desktopBridge, useWinCertStore, customDriverPath, tokenPIN, autoSelectFirst]);

  useEffect(() => {
    if (isDesktop && sourceTab === 'dscToken') {
      void scanDesktopDSC();
    }
  }, [isDesktop, sourceTab, useWinCertStore]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSigning) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isSigning, onClose]);

  const handlePFXFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const buf = await file.arrayBuffer();
    setPfxBytes(new Uint8Array(buf));
    setPfxFileName(file.name);
    setPfxIdentities([]);
    setSelectedIdentityId(null);
    setErrorMsg(null);
  };

  const handleUnlockPFX = async () => {
    if (!pfxBytes) return;
    setErrorMsg(null);
    try {
      const ids = await inspectPFXIdentitiesWeb(pfxBytes, pfxPassword);
      setPfxIdentities(ids);
      autoSelectFirst(ids);
    } catch (err) {
      setPfxIdentities([]);
      setSelectedIdentityId(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePickCustomDriver = async () => {
    if (!desktopBridge?.pickPKCS11DriverFile) return;
    const picked = await desktopBridge.pickPKCS11DriverFile();
    if (picked) {
      setCustomDriverPath(picked);
      try {
        localStorage.setItem(CUSTOM_DRIVER_STORAGE_KEY, picked);
      } catch {
        // ignore
      }
      setUseWinCertStore(false);
    }
  };

  const canSign = Boolean(
    !isSigning &&
      selectedIdentity &&
      selectedIdentity.isSigningCapable &&
      (selectedIdentity.source !== 'pkcs11Token' || tokenPIN.length > 0) &&
      (selectedIdentity.source !== 'pfxFile' || pfxBytes)
  );

  const handleSubmit = async (exportToFile: boolean) => {
    if (!selectedIdentity) return;
    setIsSigning(true);
    setErrorMsg(null);
    try {
      if (enableTSA && tsaURL.trim()) {
        try {
          localStorage.setItem(SAVED_TSA_STORAGE_KEY, tsaURL.trim());
        } catch {
          // ignore
        }
      }
      let placement: PDFSignaturePlacement;
      if (placementMode === 'invisible') {
        placement = { kind: 'invisible' };
      } else if (placementMode === 'existingField' && unsignedFields.length > 0) {
        const f = unsignedFields.find((u) => u.fieldName === selectedUnsignedField) ?? unsignedFields[0];
        placement = { kind: 'existingField', fieldName: f.fieldName, pageIndex: f.pageIndex, rect: f.rect };
      } else {
        placement = { kind: 'visible', pageIndex: targetPageIndex, rect: STAMP_PRESETS[stampPreset].rect };
      }

      const hwSig = savedHandwritten.find((s) => s.id === selectedHandwrittenId) ?? null;

      await onPerformSign(
        {
          identity: selectedIdentity,
          pin: selectedIdentity.source === 'pfxFile' ? pfxPassword : tokenPIN,
          pfxBytes: selectedIdentity.source === 'pfxFile' ? pfxBytes ?? undefined : undefined,
          placement,
          reason,
          location,
          contactInfo,
          subFilter,
          handwrittenSignature: hwSig,
          tsaURL: isDesktop && enableTSA && tsaURL.trim() ? tsaURL.trim() : null,
        },
        flattenFirst,
        exportToFile
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSigning(false);
    }
  };

  const fieldStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '7px 10px',
    borderRadius: 8,
    border: '1px solid var(--surface-border)',
    background: 'var(--surface)',
    color: 'var(--text)',
    fontSize: 12.5,
    outline: 'none',
  };

  const sectionLabel: React.CSSProperties = {
    fontSize: 10.5,
    fontWeight: 700,
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
    color: 'var(--text-secondary)',
    marginBottom: 8,
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => !isSigning && onClose()}
      onKeyDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-label="Digitally Sign PDF"
    >
      <div
        className="glass-surface modal-card"
        style={{ maxWidth: 560, maxHeight: 'min(90vh, 720px)', display: 'flex', flexDirection: 'column' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: 'rgba(34, 168, 85, 0.16)',
                color: '#22a855',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <SealShieldIcon status="validTrusted" size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Digitally Sign PDF</h2>
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {documentName}
              </div>
            </div>
          </div>
          <button type="button" className="secondary-pill-btn" disabled={isSigning} onClick={onClose}>
            Cancel
          </button>
        </div>

        {/* Scrollable Body */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 1. Source Picker */}
          <div>
            <div style={sectionLabel}>1. Signing Certificate Source</div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 10,
                background: 'var(--hover)',
                marginBottom: 10,
              }}
            >
              {([
                { id: 'dscToken' as const, label: 'DSC USB Token (ProxKey / ePass)' },
                { id: 'pfxFile' as const, label: 'PFX / P12 Certificate File' },
              ]).map((t) => {
                const active = sourceTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      setSourceTab(t.id);
                      setErrorMsg(null);
                      autoSelectFirst(t.id === 'dscToken' ? dscIdentities : pfxIdentities);
                    }}
                    style={{
                      border: 'none',
                      borderRadius: 8,
                      padding: '7px 10px',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      background: active ? 'rgba(0, 122, 255, 0.18)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    }}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            {sourceTab === 'dscToken' ? (
              !isDesktop ? (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: 'rgba(230, 138, 0, 0.10)',
                    border: '1px solid rgba(230, 138, 0, 0.28)',
                    fontSize: 12,
                    lineHeight: 1.45,
                    color: 'var(--text)',
                  }}
                >
                  <strong>Web Browser Limitation:</strong> Browsers block direct access to USB smart-card / PKCS#11
                  DSC tokens (ProxKey, ePass 2003). To sign directly with your USB DSC key, use{' '}
                  <strong>Tissue Box Desktop (Windows / Linux)</strong> or <strong>Tissue Box for macOS</strong>.
                  You can still verify any DSC-signed PDF here or sign using a local <strong>PFX / P12</strong> file.
                </div>
              ) : (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 11,
                    background: 'var(--hover)',
                    border: '1px solid var(--surface-border)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  {isWindowsDesktop && (
                    <div style={{ display: 'flex', gap: 12, fontSize: 12 }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                        <input
                          type="radio"
                          checked={useWinCertStore}
                          onChange={() => setUseWinCertStore(true)}
                        />
                        <span>Windows Certificate Store (Recommended — Native PIN Prompt)</span>
                      </label>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                        <input
                          type="radio"
                          checked={!useWinCertStore}
                          onChange={() => setUseWinCertStore(false)}
                        />
                        <span>PKCS#11 .dll</span>
                      </label>
                    </div>
                  )}

                  {useWinCertStore ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        Reads ProxKey, ePass 2003 &amp; SafeNet tokens from Windows Personal Store. Your token vendor
                        will prompt for your PIN when signing.
                      </span>
                      <button
                        type="button"
                        className="primary-pill-btn"
                        style={{ padding: '5px 12px', fontSize: 12, flexShrink: 0 }}
                        disabled={isScanning}
                        onClick={() => void scanDesktopDSC()}
                      >
                        {isScanning ? 'Scanning…' : 'Refresh Tokens'}
                      </button>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontSize: 11.5, color: detectedDrivers.length ? '#22a855' : '#e68a00' }}>
                          {detectedDrivers.length
                            ? `Detected: ${detectedDrivers.map((d) => d.name).join(', ')}`
                            : 'No PKCS#11 driver auto-detected — pick a custom .so / .dll below'}
                        </span>
                        <button
                          type="button"
                          className="primary-pill-btn"
                          style={{ padding: '5px 12px', fontSize: 12, flexShrink: 0 }}
                          disabled={isScanning}
                          onClick={() => void scanDesktopDSC()}
                        >
                          {isScanning ? 'Scanning…' : 'Scan Token'}
                        </button>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          type="password"
                          value={tokenPIN}
                          onChange={(e) => setTokenPIN(e.target.value)}
                          placeholder="DSC USB Token PIN (required to sign)"
                          style={fieldStyle}
                        />
                        <button
                          type="button"
                          className="secondary-pill-btn"
                          style={{ flexShrink: 0, fontSize: 11.5 }}
                          onClick={() => void handlePickCustomDriver()}
                        >
                          Custom Driver…
                        </button>
                      </div>
                      {customDriverPath && (
                        <div style={{ fontSize: 10.5, fontFamily: 'monospace', color: 'var(--text-secondary)' }}>
                          Driver: {customDriverPath}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )
            ) : (
              <div
                style={{
                  padding: 12,
                  borderRadius: 11,
                  background: 'var(--hover)',
                  border: '1px solid var(--surface-border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <input
                  ref={pfxInputRef}
                  type="file"
                  accept=".pfx,.p12"
                  style={{ display: 'none' }}
                  onChange={(e) => void handlePFXFile(e)}
                />
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="secondary-pill-btn"
                    style={{ flexShrink: 0, fontSize: 12 }}
                    onClick={() => pfxInputRef.current?.click()}
                  >
                    {pfxFileName || 'Choose .pfx / .p12…'}
                  </button>
                  <input
                    type="password"
                    value={pfxPassword}
                    onChange={(e) => setPfxPassword(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void handleUnlockPFX()}
                    placeholder="Certificate password"
                    style={fieldStyle}
                  />
                  <button
                    type="button"
                    className="primary-pill-btn"
                    style={{ flexShrink: 0, padding: '6px 12px', fontSize: 12 }}
                    disabled={!pfxBytes}
                    onClick={() => void handleUnlockPFX()}
                  >
                    Unlock
                  </button>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  Your PFX / P12 private key stays strictly in local memory for signing and never leaves this device.
                </div>
              </div>
            )}
          </div>

          {/* 2. Certificate Picker */}
          <div>
            <div style={sectionLabel}>2. Select Signing Certificate</div>
            {activeIdentities.length === 0 ? (
              <div
                style={{
                  padding: 12,
                  borderRadius: 10,
                  background: 'var(--hover)',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                }}
              >
                {sourceTab === 'dscToken'
                  ? 'Plug in your ProxKey / ePass 2003 DSC token and click Refresh / Scan Token.'
                  : 'Choose a .pfx / .p12 certificate file, enter its password, and click Unlock.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {activeIdentities.map((id) => {
                  const selected = selectedIdentityId === id.id && id.isSigningCapable;
                  const expired = id.certificate.notAfter
                    ? Date.now() > Date.parse(id.certificate.notAfter)
                    : false;
                  return (
                    <button
                      key={id.id}
                      type="button"
                      disabled={!id.isSigningCapable}
                      onClick={() => {
                        setSelectedIdentityId(id.id);
                        setErrorMsg(null);
                      }}
                      style={{
                        textAlign: 'left',
                        padding: 10,
                        borderRadius: 10,
                        border: selected
                          ? '1.5px solid var(--accent)'
                          : '1px solid var(--surface-border)',
                        background: selected ? 'rgba(0, 122, 255, 0.12)' : 'var(--hover)',
                        opacity: id.isSigningCapable ? 1 : 0.6,
                        cursor: id.isSigningCapable ? 'pointer' : 'not-allowed',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        color: 'var(--text)',
                      }}
                    >
                      <input
                        type="radio"
                        readOnly
                        checked={selected}
                        disabled={!id.isSigningCapable}
                        style={{ pointerEvents: 'none' }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong style={{ fontSize: 12.5 }}>{id.certificate.displayName}</strong>
                          {id.isEncryptionOnly ? (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                color: '#e68a00',
                                background: 'rgba(230, 138, 0, 0.15)',
                                padding: '2px 6px',
                                borderRadius: 9999,
                              }}
                            >
                              Encryption Only — Not for PDF Signing
                            </span>
                          ) : (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                color: '#22a855',
                                background: 'rgba(34, 168, 85, 0.14)',
                                padding: '2px 6px',
                                borderRadius: 9999,
                              }}
                            >
                              Signing • {id.certificate.publicKeyAlgorithm} {id.certificate.keySizeBits}b
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                          {id.certificate.subjectOrg ? `${id.certificate.subjectOrg} • ` : ''}
                          Issued by {id.certificate.issuerDisplayName}
                        </div>
                        <div style={{ fontSize: 10.5, color: expired ? '#e53935' : 'var(--text-secondary)', marginTop: 1 }}>
                          {expired
                            ? `Expired ${formatShortDate(id.certificate.notAfter)}`
                            : `Valid until ${formatShortDate(id.certificate.notAfter)} • ${id.tokenLabel}`}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Placement & Appearance */}
          <div
            style={{
              padding: 12,
              borderRadius: 11,
              background: 'var(--hover)',
              border: '1px solid var(--surface-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={sectionLabel}>3. Signature Placement &amp; Appearance</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {([
                { id: 'visible' as const, label: 'Visible Stamp' },
                ...(unsignedFields.length > 0 ? [{ id: 'existingField' as const, label: 'Blank Field' }] : []),
                { id: 'invisible' as const, label: 'Invisible' },
              ]).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPlacementMode(m.id)}
                  style={{
                    flex: 1,
                    border: '1px solid var(--surface-border)',
                    borderRadius: 8,
                    padding: '6px 8px',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: placementMode === m.id ? 'rgba(0, 122, 255, 0.18)' : 'var(--surface)',
                    color: placementMode === m.id ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {placementMode === 'visible' && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Page</span>
                    <select
                      value={targetPageIndex}
                      onChange={(e) => setTargetPageIndex(Number(e.target.value))}
                      style={fieldStyle}
                    >
                      {Array.from({ length: Math.max(1, pageCount) }, (_, idx) => (
                        <option key={idx} value={idx}>
                          Page {idx + 1}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Position</span>
                    <select
                      value={stampPreset}
                      onChange={(e) => setStampPreset(e.target.value as StampPresetKey)}
                      style={fieldStyle}
                    >
                      {Object.entries(STAMP_PRESETS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {savedHandwritten.length > 0 && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                      Optional Handwritten Signature Stamp
                    </span>
                    <select
                      value={selectedHandwrittenId}
                      onChange={(e) => setSelectedHandwrittenId(e.target.value)}
                      style={fieldStyle}
                    >
                      <option value="">Digital Seal Text Only</option>
                      {savedHandwritten.map((sig) => (
                        <option key={sig.id} value={sig.id}>
                          Include “{sig.name}”
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}

            {placementMode === 'existingField' && unsignedFields.length > 0 && (
              <select
                value={selectedUnsignedField}
                onChange={(e) => setSelectedUnsignedField(e.target.value)}
                style={fieldStyle}
              >
                {unsignedFields.map((f) => (
                  <option key={f.id} value={f.fieldName}>
                    {f.fieldName} (Page {f.pageIndex + 1})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 4. Details & Advanced */}
          <div
            style={{
              padding: 12,
              borderRadius: 11,
              background: 'var(--hover)',
              border: '1px solid var(--surface-border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={sectionLabel}>4. Signature Details</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Reason</span>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Authorized Signatory"
                  style={fieldStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>Location</span>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Mumbai, India"
                  style={fieldStyle}
                />
              </label>
            </div>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: 0,
                textAlign: 'left',
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--accent)',
                cursor: 'pointer',
              }}
            >
              {showAdvanced ? '▼ Hide Advanced Options' : '▶ Advanced (PAdES Format & RFC 3161 TSA)'}
            </button>

            {showAdvanced && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  type="text"
                  value={contactInfo}
                  onChange={(e) => setContactInfo(e.target.value)}
                  placeholder="Contact info (optional)"
                  style={fieldStyle}
                />
                <select
                  value={subFilter}
                  onChange={(e) => setSubFilter(e.target.value as PDFSignatureSubFilter)}
                  style={fieldStyle}
                >
                  <option value="adbe.pkcs7.detached">PDF Standard (PKCS#7 / Adobe Acrobat)</option>
                  <option value="ETSI.CAdES.detached">PAdES (ETSI CAdES-B)</option>
                </select>
                {isDesktop && (
                  <>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={enableTSA}
                        onChange={(e) => setEnableTSA(e.target.checked)}
                      />
                      <span>Embed RFC 3161 Trusted Timestamp (Opt-in Network)</span>
                    </label>
                    {enableTSA && (
                      <input
                        type="url"
                        value={tsaURL}
                        onChange={(e) => setTsaURL(e.target.value)}
                        placeholder="https://timestamp.digicert.com"
                        style={fieldStyle}
                      />
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {hasUnsavedCanvasAnnotations && (
            <label
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                padding: 11,
                borderRadius: 10,
                background: 'rgba(230, 138, 0, 0.10)',
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              <input
                type="checkbox"
                checked={flattenFirst}
                onChange={(e) => setFlattenFirst(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <div>
                <strong>Bake current annotations &amp; form fills before signing</strong>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                  {hasExistingDigitalSignatures
                    ? 'Warning: Baking annotations re-serializes the PDF and invalidates prior signatures. Leave unchecked to co-sign.'
                    : 'Check this to lock your strokes, text markups, and filled AcroForms into the signed PDF.'}
                </div>
              </div>
            </label>
          )}

          {errorMsg && (
            <div
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                background: 'rgba(229, 57, 53, 0.12)',
                color: '#e53935',
                fontSize: 12,
                lineHeight: 1.4,
              }}
            >
              {errorMsg}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '12px 20px',
            borderTop: '1px solid var(--surface-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          {isSigning && (
            <span style={{ fontSize: 12, color: 'var(--text-secondary)', marginRight: 'auto' }}>
              Signing with certificate…
            </span>
          )}
          <button
            type="button"
            className="secondary-pill-btn"
            disabled={!canSign}
            onClick={() => void handleSubmit(true)}
          >
            Sign &amp; Export PDF…
          </button>
          <button
            type="button"
            className="primary-pill-btn"
            disabled={!canSign}
            onClick={() => void handleSubmit(false)}
          >
            Sign Document
          </button>
        </div>
      </div>
    </div>
  );
};
