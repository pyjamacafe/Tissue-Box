import React, { useEffect, useState } from 'react';
import { estimateFilteredPDFBytes } from '../engine/pdfExportFiltersAndOCR';
import type { PDFExportFilter } from '../types/model';
import { Icon } from './Icons';

export interface PDFExportOptionsModalProps {
  documentTitle?: string;
  pageCount?: number;
  baseByteCount?: number;
  redactionCount: number;
  redactedPageCount?: number;
  initialFilter?: PDFExportFilter;
  initialBakeRedactions?: boolean;
  isExporting?: boolean;
  isPrinting?: boolean;
  statusMessage?: string | null;
  onExport: (filter: PDFExportFilter, bakeRedactions: boolean) => void | Promise<void>;
  onPrint: () => void | Promise<void>;
  onClose: () => void;
}

interface FilterOptionMeta {
  value: PDFExportFilter;
  title: string;
  description: string;
  swatchGradient: string;
  badgeText: string;
}

const FILTER_OPTIONS: FilterOptionMeta[] = [
  {
    value: 'none',
    title: 'None (Original Vector)',
    description: 'Preserves crisp vector text, links, and original colors with zero re-compression.',
    swatchGradient: 'linear-gradient(135deg, #007aff 0%, #ff9500 55%, #34c759 100%)',
    badgeText: '100%',
  },
  {
    value: 'reduceSize',
    title: 'Reduce File Size',
    description: 'Re-samples pages at 144 DPI JPEG (65% quality) for smaller email and web sharing.',
    swatchGradient: 'linear-gradient(135deg, #14b8a6 0%, #2563eb 100%)',
    badgeText: '144',
  },
  {
    value: 'grayscale',
    title: 'Gray Tone',
    description: 'Converts every page to smooth monochrome grayscale at high resolution.',
    swatchGradient: 'linear-gradient(135deg, #3a3a3c 0%, #8e8e93 55%, #d1d1d6 100%)',
    badgeText: 'Gray',
  },
  {
    value: 'blackAndWhite',
    title: 'Black & White',
    description: 'High-contrast monochrome optimized for crisp laser printing and scans.',
    swatchGradient: 'linear-gradient(135deg, #000000 0%, #1c1c1e 48%, #f5f5f7 100%)',
    badgeText: 'B&W',
  },
  {
    value: 'sepia',
    title: 'Sepia Tone',
    description: 'Applies a warm archival sepia tint across every exported page.',
    swatchGradient: 'linear-gradient(135deg, #704b2d 0%, #ab845c 55%, #dec7a6 100%)',
    badgeText: 'Sepia',
  },
];

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const SpinnerIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9" opacity={0.25} />
    <path d="M21 12a9 9 0 0 0-9-9">
      <animateTransform
        attributeName="transform"
        type="rotate"
        from="0 12 12"
        to="360 12 12"
        dur="0.75s"
        repeatCount="indefinite"
      />
    </path>
  </svg>
);

const PrinterIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.85}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M7 8V4.5C7 3.95 7.45 3.5 8 3.5H16C16.55 3.5 17 3.95 17 4.5V8" />
    <rect x="4" y="8" width="16" height="8" rx="2" />
    <path d="M7 14H17V19.5C17 20.05 16.55 20.5 16 20.5H8C7.45 20.5 7 20.05 7 19.5V14Z" />
    <circle cx="17" cy="11" r="0.8" fill="currentColor" stroke="none" />
  </svg>
);

export const PDFExportOptionsModal: React.FC<PDFExportOptionsModalProps> = ({
  documentTitle = 'Document',
  pageCount = 0,
  baseByteCount = 0,
  redactionCount,
  redactedPageCount,
  initialFilter = 'none',
  initialBakeRedactions,
  isExporting = false,
  isPrinting = false,
  statusMessage = null,
  onExport,
  onPrint,
  onClose,
}) => {
  const [selectedFilter, setSelectedFilter] = useState<PDFExportFilter>(initialFilter);
  const [bakeRedactions, setBakeRedactions] = useState<boolean>(
    initialBakeRedactions ?? redactionCount > 0
  );
  const [localExporting, setLocalExporting] = useState(false);
  const [localPrinting, setLocalPrinting] = useState(false);

  const busyExport = isExporting || localExporting;
  const busyPrint = isPrinting || localPrinting;
  const isBusy = busyExport || busyPrint;

  const effectiveBake = redactionCount > 0 && bakeRedactions;
  const effectiveRedactedPages =
    redactedPageCount ?? (redactionCount > 0 ? Math.max(1, Math.min(redactionCount, Math.max(pageCount, 1))) : 0);

  const estimatedBytes = estimateFilteredPDFBytes(
    baseByteCount,
    Math.max(pageCount, 1),
    selectedFilter,
    effectiveRedactedPages,
    effectiveBake
  );

  const outputModeLabel =
    selectedFilter === 'none'
      ? effectiveBake
        ? 'Hybrid Vector + Baked Redactions'
        : 'Original Vector'
      : 'Filtered Raster PDF';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBusy, onClose]);

  const handleExportClick = async () => {
    if (isBusy) return;
    setLocalExporting(true);
    try {
      await onExport(selectedFilter, effectiveBake);
    } finally {
      setLocalExporting(false);
    }
  };

  const handlePrintClick = async () => {
    if (isBusy) return;
    setLocalPrinting(true);
    try {
      await onPrint();
    } finally {
      setLocalPrinting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-export-options-title"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="glass-surface modal-card"
        style={{ maxWidth: 540 }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="exportPDF" size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2 id="pdf-export-options-title" style={{ margin: 0, fontSize: 16.5, fontWeight: 700 }}>
                Export &amp; Print PDF
              </h2>
              <p
                style={{
                  margin: '2px 0 0',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {documentTitle}
                {pageCount > 0 ? ` · ${pageCount} ${pageCount === 1 ? 'page' : 'pages'}` : ''}
                {baseByteCount > 0 ? ` (${formatByteSize(baseByteCount)})` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close export options"
            disabled={isBusy}
            onClick={onClose}
            style={{
              width: 30,
              height: 30,
              borderRadius: 9999,
              border: '1px solid var(--surface-border)',
              background: 'var(--hover)',
              color: 'var(--text-secondary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: isBusy ? 'not-allowed' : 'pointer',
              opacity: isBusy ? 0.5 : 1,
              flexShrink: 0,
            }}
          >
            <Icon name="close" size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="modal-body" style={{ gap: 16 }}>
          {/* Quartz Filter Selector */}
          <section>
            <div
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--text-secondary)',
                marginBottom: 8,
              }}
            >
              Export Filter
            </div>

            <div
              role="radiogroup"
              aria-label="PDF Export Filter"
              style={{ display: 'flex', flexDirection: 'column', gap: 7 }}
            >
              {FILTER_OPTIONS.map((opt) => {
                const selected = selectedFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={isBusy}
                    onClick={() => setSelectedFilter(opt.value)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 12,
                      width: '100%',
                      textAlign: 'left',
                      padding: '10px 12px',
                      borderRadius: 12,
                      border: selected
                        ? '1.5px solid var(--accent)'
                        : '1px solid var(--surface-border)',
                      background: selected
                        ? 'color-mix(in srgb, var(--accent) 10%, var(--surface))'
                        : 'var(--hover)',
                      color: 'var(--text)',
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      opacity: isBusy ? 0.65 : 1,
                      transition: 'border-color 0.12s ease, background-color 0.12s ease',
                    }}
                  >
                    <div
                      style={{
                        width: 38,
                        height: 30,
                        borderRadius: 8,
                        background: opt.swatchGradient,
                        border: '1px solid rgba(255, 255, 255, 0.22)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#ffffff',
                        fontSize: 10,
                        fontWeight: 700,
                        letterSpacing: '-0.01em',
                        textShadow: '0 1px 2px rgba(0, 0, 0, 0.55)',
                        flexShrink: 0,
                      }}
                    >
                      {opt.badgeText}
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: selected ? 650 : 550 }}>
                        {opt.title}
                      </div>
                      <div
                        style={{
                          marginTop: 2,
                          fontSize: 12,
                          color: 'var(--text-secondary)',
                          lineHeight: 1.35,
                        }}
                      >
                        {opt.description}
                      </div>
                    </div>

                    <div
                      style={{
                        width: 20,
                        height: 20,
                        borderRadius: 9999,
                        border: selected
                          ? 'none'
                          : '1.5px solid var(--surface-border)',
                        background: selected ? 'var(--accent)' : 'transparent',
                        color: '#ffffff',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {selected && <Icon name="check" size={12} />}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Permanent Redaction Baking */}
          {redactionCount > 0 && (
            <section>
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  color: 'var(--text-secondary)',
                  marginBottom: 8,
                }}
              >
                Redaction Security
              </div>

              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  border: effectiveBake
                    ? '1px solid color-mix(in srgb, var(--danger) 35%, var(--surface-border))'
                    : '1px solid var(--surface-border)',
                  background: 'var(--hover)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600 }}>
                        Permanently Bake Redactions
                      </span>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 650,
                          padding: '2px 7px',
                          borderRadius: 9999,
                          background: 'color-mix(in srgb, var(--danger) 15%, transparent)',
                          color: 'var(--danger)',
                        }}
                      >
                        {redactionCount} {redactionCount === 1 ? 'box' : 'boxes'}
                      </span>
                    </div>
                    <p
                      style={{
                        margin: '3px 0 0',
                        fontSize: 12,
                        color: 'var(--text-secondary)',
                        lineHeight: 1.4,
                      }}
                    >
                      Flattens redacted pages to high-DPI bitmaps with solid black rectangles so zero
                      underlying text or vector data survives. Unredacted pages stay vector when filter is None.
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={bakeRedactions}
                    aria-label="Permanently Bake Redactions"
                    disabled={isBusy}
                    onClick={() => setBakeRedactions((v) => !v)}
                    style={{
                      position: 'relative',
                      width: 44,
                      height: 26,
                      borderRadius: 9999,
                      border: 'none',
                      padding: 2,
                      background: bakeRedactions ? 'var(--accent)' : 'var(--hover-strong)',
                      cursor: isBusy ? 'not-allowed' : 'pointer',
                      transition: 'background-color 0.15s ease',
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        display: 'block',
                        width: 22,
                        height: 22,
                        borderRadius: 9999,
                        background: '#ffffff',
                        boxShadow: '0 1px 3px rgba(0, 0, 0, 0.25)',
                        transform: bakeRedactions ? 'translateX(18px)' : 'translateX(0)',
                        transition: 'transform 0.15s ease',
                      }}
                    />
                  </button>
                </div>

                {!bakeRedactions && (
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'var(--danger)',
                      lineHeight: 1.35,
                      paddingTop: 4,
                      borderTop: '1px solid var(--surface-border)',
                    }}
                  >
                    Warning: Without baking, redactions are only visual overlays and underlying PDF text
                    may remain selectable or searchable.
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Output Summary / Size Estimate */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 13px',
              borderRadius: 12,
              background: 'var(--hover)',
              border: '1px solid var(--surface-border)',
              fontSize: 12.5,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>Output:</span>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  padding: '2px 8px',
                  borderRadius: 9999,
                  background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
                  color: 'var(--accent)',
                }}
              >
                {outputModeLabel}
              </span>
            </div>

            {baseByteCount > 0 && (
              <div style={{ color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                Est. <strong style={{ color: 'var(--text)' }}>~{formatByteSize(estimatedBytes)}</strong>
              </div>
            )}
          </div>

          {statusMessage && (
            <div
              style={{
                fontSize: 12.5,
                color: 'var(--text-secondary)',
                padding: '8px 12px',
                borderRadius: 10,
                background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
                border: '1px solid color-mix(in srgb, var(--accent) 25%, transparent)',
              }}
            >
              {statusMessage}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '14px 20px',
            borderTop: '1px solid var(--surface-border)',
            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            className="secondary-pill-btn"
            disabled={isBusy}
            onClick={handlePrintClick}
            style={{ opacity: isBusy ? 0.6 : 1, cursor: isBusy ? 'not-allowed' : 'pointer' }}
          >
            {busyPrint ? <SpinnerIcon size={15} /> : <PrinterIcon size={16} />}
            <span>{busyPrint ? 'Preparing Print…' : 'Print PDF'}</span>
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="secondary-pill-btn"
              disabled={isBusy}
              onClick={onClose}
              style={{ opacity: isBusy ? 0.6 : 1, cursor: isBusy ? 'not-allowed' : 'pointer' }}
            >
              Cancel
            </button>

            <button
              type="button"
              className="primary-pill-btn"
              disabled={isBusy}
              onClick={handleExportClick}
              style={{ opacity: isBusy ? 0.72 : 1, cursor: isBusy ? 'not-allowed' : 'pointer' }}
            >
              {busyExport ? <SpinnerIcon size={15} /> : <Icon name="exportPDF" size={16} />}
              <span>{busyExport ? 'Exporting…' : 'Export PDF'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
