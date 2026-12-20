import React, { Suspense, useEffect, useState } from 'react';
import type { PDFDocumentInfo } from '../engine/pdfFormsAndSecurity';
import type { PDFSignatureVerificationReport } from '../engine/pdfDigitalSignature';
import type { PDFDocumentMetadata } from '../types/model';
import { ChunkErrorBoundary } from './ChunkErrorBoundary';
import { Icon } from './Icons';

const LazyPDFDigitalSignaturesSection = React.lazy(() =>
  import('./PDFDigitalSignatureUI').then((m) => ({ default: m.PDFDigitalSignaturesSection }))
);

export interface PDFInspectorAnnotationCounts {
  strokes: number;
  markups: number;
  stickyNotes: number;
  bookmarks: number;
  redactions: number;
  formFields: number;
}

export type PDFInspectorTab = 'general' | 'metadata' | 'security' | 'signatures';

export interface PDFInspectorModalProps {
  documentName: string;
  info: PDFDocumentInfo | null;
  loading?: boolean;
  counts: PDFInspectorAnnotationCounts;
  initialTab?: PDFInspectorTab;
  signatureReport?: PDFSignatureVerificationReport | null;
  verifyingSignatures?: boolean;
  onSaveMetadata: (metadata: PDFDocumentMetadata) => void;
  onOpenProtectExport?: () => void;
  onReverifySignatures?: () => void;
  onTrustCertificate?: (derBase64: string, label: string) => void;
  onRemoveTrustedRoot?: (fingerprint: string) => void;
  onToggleBuiltInCCA?: (enabled: boolean) => void;
  onJumpToPage?: (pageIndex: number) => void;
  onOpenDigitalSign?: () => void;
  onClose: () => void;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDimensions(size: { width: number; height: number }): string {
  if (!size || size.width <= 0 || size.height <= 0) return '—';
  const wPt = Math.round(size.width);
  const hPt = Math.round(size.height);
  const wIn = (size.width / 72).toFixed(2);
  const hIn = (size.height / 72).toFixed(2);
  return `${wPt} × ${hPt} pt (${wIn} × ${hIn} in)`;
}

/**
 * Glass Document Inspector modal (`⌘I`) displaying PDF stats, editable document metadata,
 * encryption/permissions status, and annotation summary counts.
 */
export const PDFInspectorModal: React.FC<PDFInspectorModalProps> = ({
  documentName,
  info,
  loading = false,
  counts,
  initialTab = 'general',
  signatureReport = null,
  verifyingSignatures = false,
  onSaveMetadata,
  onOpenProtectExport,
  onReverifySignatures,
  onTrustCertificate,
  onRemoveTrustedRoot,
  onToggleBuiltInCCA,
  onJumpToPage,
  onOpenDigitalSign,
  onClose,
}) => {
  const [tab, setTab] = useState<PDFInspectorTab>(initialTab);
  const [title, setTitle] = useState(info?.metadata.title ?? '');
  const [author, setAuthor] = useState(info?.metadata.author ?? '');
  const [subject, setSubject] = useState(info?.metadata.subject ?? '');
  const [keywords, setKeywords] = useState(info?.metadata.keywords ?? '');
  const [savedBanner, setSavedBanner] = useState(false);

  useEffect(() => {
    if (!info) return;
    setTitle(info.metadata.title);
    setAuthor(info.metadata.author);
    setSubject(info.metadata.subject);
    setKeywords(info.metadata.keywords);
    setSavedBanner(false);
  }, [info]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const hasUnsavedChanges = info
    ? title !== info.metadata.title ||
      author !== info.metadata.author ||
      subject !== info.metadata.subject ||
      keywords !== info.metadata.keywords
    : Boolean(title || author || subject || keywords);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveMetadata({
      title: title.trim(),
      author: author.trim(),
      subject: subject.trim(),
      keywords: keywords.trim(),
    });
    setSavedBanner(true);
  };

  const handleReset = () => {
    if (!info) return;
    setTitle(info.metadata.title);
    setAuthor(info.metadata.author);
    setSubject(info.metadata.subject);
    setKeywords(info.metadata.keywords);
    setSavedBanner(false);
  };

  const statItems: Array<{ label: string; count: number }> = [
    { label: 'Strokes', count: counts.strokes },
    { label: 'Markups', count: counts.markups },
    { label: 'Sticky Notes', count: counts.stickyNotes },
    { label: 'Bookmarks', count: counts.bookmarks },
    { label: 'Redactions', count: counts.redactions },
    { label: 'Form Fields', count: counts.formFields },
  ];

  const sectionLabelStyle: React.CSSProperties = {
    margin: '0 0 8px',
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
    color: 'var(--text-secondary)',
  };

  const cardStyle: React.CSSProperties = {
    background: 'var(--hover)',
    border: '1px solid var(--surface-border)',
    borderRadius: 12,
    overflow: 'hidden',
  };

  const rowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '9px 13px',
    fontSize: 13,
    borderBottom: '1px solid var(--surface-border)',
  };

  return (
    <div
      className="modal-backdrop"
      onClick={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-label="PDF Document Inspector"
    >
      <div
        className="glass-surface modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 9,
                background: 'rgba(0, 122, 255, 0.14)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="about" size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Document Inspector</h2>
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
          <button type="button" className="primary-pill-btn" onClick={onClose}>
            Done
          </button>
        </div>

        {/* Segmented Tab Bar */}
        <div
          style={{
            padding: '10px 20px',
            borderBottom: '1px solid var(--surface-border)',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 4,
              padding: 3,
              background: 'var(--hover)',
              borderRadius: 10,
            }}
          >
            {(['general', 'metadata', 'security', 'signatures'] as const).map((t) => {
              const active = tab === t;
              const sigCount = signatureReport?.signatures.length ?? 0;
              const label =
                t === 'general'
                  ? 'General'
                  : t === 'metadata'
                    ? 'Metadata'
                    : t === 'security'
                      ? 'Security'
                      : sigCount > 0
                        ? `Signatures (${sigCount})`
                        : 'Signatures';
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  style={{
                    padding: '7px 8px',
                    border: 'none',
                    borderRadius: 8,
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: active ? 'rgba(0, 122, 255, 0.16)' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--text-secondary)',
                    transition: 'background-color 0.12s ease, color 0.12s ease',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="modal-body" style={{ gap: 16 }}>
          {loading && !info ? (
            <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>
              Inspecting PDF document…
            </div>
          ) : tab === 'general' ? (
            <>
              <div>
                <h3 style={sectionLabelStyle}>Document Properties</h3>
                <div style={cardStyle}>
                  <div style={rowStyle}>
                    <span style={{ color: 'var(--text-secondary)' }}>File Size</span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {info ? formatFileSize(info.fileSizeBytes) : '—'}
                    </strong>
                  </div>
                  <div style={rowStyle}>
                    <span style={{ color: 'var(--text-secondary)' }}>Pages</span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{info?.pageCount ?? 0}</strong>
                  </div>
                  <div style={rowStyle}>
                    <span style={{ color: 'var(--text-secondary)' }}>Page Dimensions</span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {info ? formatDimensions(info.firstPageSizePt) : '—'}
                    </strong>
                  </div>
                  <div style={{ ...rowStyle, borderBottom: 'none' }}>
                    <span style={{ color: 'var(--text-secondary)' }}>PDF Version</span>
                    <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {info ? `PDF ${info.pdfVersion}` : '—'}
                    </strong>
                  </div>
                </div>
              </div>

              <div>
                <h3 style={sectionLabelStyle}>Encryption & Permissions</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 11px',
                      borderRadius: 9999,
                      fontSize: 12,
                      fontWeight: 600,
                      background: info?.isEncrypted
                        ? 'rgba(255, 149, 0, 0.16)'
                        : 'rgba(52, 199, 89, 0.16)',
                      color: info?.isEncrypted ? '#ff9500' : '#34c759',
                    }}
                  >
                    <Icon name={info?.isEncrypted ? 'lock' : 'lockOpen'} size={13} />
                    {info?.isEncrypted ? 'Encrypted' : 'Unencrypted'}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: '5px 11px',
                      borderRadius: 9999,
                      fontSize: 12,
                      fontWeight: 600,
                      background: 'rgba(0, 122, 255, 0.13)',
                      color: 'var(--accent)',
                    }}
                  >
                    {info?.allowsPrinting !== false ? 'Printing Allowed' : 'Printing Restricted'}
                  </span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: '5px 11px',
                      borderRadius: 9999,
                      fontSize: 12,
                      fontWeight: 600,
                      background: 'rgba(0, 122, 255, 0.13)',
                      color: 'var(--accent)',
                    }}
                  >
                    {info?.allowsCopying !== false ? 'Copying Allowed' : 'Copying Restricted'}
                  </span>
                </div>
              </div>

              <div>
                <h3 style={sectionLabelStyle}>Annotation Breakdown</h3>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 8,
                  }}
                >
                  {statItems.map((item) => (
                    <div
                      key={item.label}
                      style={{
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'var(--hover)',
                        border: '1px solid var(--surface-border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      <strong style={{ fontSize: 17, fontVariantNumeric: 'tabular-nums' }}>
                        {item.count}
                      </strong>
                      <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                        {item.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : tab === 'metadata' ? (
            <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h3 style={sectionLabelStyle}>Editable PDF Metadata</h3>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Title</span>
                <input
                  type="text"
                  className="modal-text-input"
                  placeholder="Document title"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setSavedBanner(false);
                  }}
                  style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Author</span>
                <input
                  type="text"
                  className="modal-text-input"
                  placeholder="Author name"
                  value={author}
                  onChange={(e) => {
                    setAuthor(e.target.value);
                    setSavedBanner(false);
                  }}
                  style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Subject</span>
                <input
                  type="text"
                  className="modal-text-input"
                  placeholder="Subject or topic"
                  value={subject}
                  onChange={(e) => {
                    setSubject(e.target.value);
                    setSavedBanner(false);
                  }}
                  style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Keywords</span>
                <input
                  type="text"
                  className="modal-text-input"
                  placeholder="Comma-separated keywords (e.g. design, spec)"
                  value={keywords}
                  onChange={(e) => {
                    setKeywords(e.target.value);
                    setSavedBanner(false);
                  }}
                  style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                />
              </label>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  marginTop: 4,
                }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 600, color: '#34c759' }}>
                  {savedBanner ? '✓ Metadata saved' : ''}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {hasUnsavedChanges && (
                    <button type="button" className="secondary-pill-btn" onClick={handleReset}>
                      Reset
                    </button>
                  )}
                  <button type="submit" className="primary-pill-btn" disabled={!hasUnsavedChanges}>
                    Save Metadata
                  </button>
                </div>
              </div>

              <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                Saved metadata is persisted with this document and embedded into exported PDF files.
              </p>
            </form>
          ) : tab === 'security' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h3 style={sectionLabelStyle}>Document Security</h3>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 14,
                  borderRadius: 12,
                  background: 'var(--hover)',
                  border: '1px solid var(--surface-border)',
                }}
              >
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: '9999px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    background: info?.isEncrypted
                      ? 'rgba(255, 149, 0, 0.16)'
                      : 'rgba(52, 199, 89, 0.16)',
                    color: info?.isEncrypted ? '#ff9500' : '#34c759',
                  }}
                >
                  <Icon name={info?.isEncrypted ? 'lock' : 'lockOpen'} size={18} />
                </div>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {info?.isEncrypted ? 'Password Protected' : 'Not Password Protected'}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {info?.isEncrypted
                      ? 'This PDF carries an encryption dictionary.'
                      : 'This PDF can be opened without a password.'}
                  </div>
                </div>
              </div>

              <div style={cardStyle}>
                <div style={rowStyle}>
                  <span style={{ color: 'var(--text-secondary)' }}>Printing</span>
                  <strong>{info?.allowsPrinting !== false ? 'Allowed' : 'Restricted'}</strong>
                </div>
                <div style={{ ...rowStyle, borderBottom: 'none' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Copying Text & Images</span>
                  <strong>{info?.allowsCopying !== false ? 'Allowed' : 'Restricted'}</strong>
                </div>
              </div>

              {onOpenProtectExport && (
                <button
                  type="button"
                  className="primary-pill-btn"
                  style={{ width: '100%' }}
                  onClick={onOpenProtectExport}
                >
                  <Icon name="lock" size={14} />
                  <span>Protect &amp; Export PDF…</span>
                </button>
              )}
              {onOpenDigitalSign && (
                <button
                  type="button"
                  className="secondary-pill-btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={onOpenDigitalSign}
                >
                  <span>Digitally Sign PDF with DSC / Certificate…</span>
                </button>
              )}
            </div>
          ) : (
            <ChunkErrorBoundary inline fallbackTitle="Digital Signatures Unavailable" resetKey={tab}>
              <Suspense
                fallback={
                  <div
                    style={{
                      padding: '24px 0',
                      textAlign: 'center',
                      color: 'var(--text-secondary)',
                      fontSize: 13,
                    }}
                  >
                    Loading digital signature inspector…
                  </div>
                }
              >
                <LazyPDFDigitalSignaturesSection
                  report={signatureReport}
                  verifying={verifyingSignatures}
                  onReverify={() => onReverifySignatures?.()}
                  onTrustCertificate={(derB64, label) => onTrustCertificate?.(derB64, label)}
                  onRemoveTrustedRoot={(fp) => onRemoveTrustedRoot?.(fp)}
                  onToggleBuiltInCCA={(en) => onToggleBuiltInCCA?.(en)}
                  onJumpToPage={(idx) => onJumpToPage?.(idx)}
                  onOpenSignModal={() => onOpenDigitalSign?.()}
                />
              </Suspense>
            </ChunkErrorBoundary>
          )}
        </div>
      </div>
    </div>
  );
};
