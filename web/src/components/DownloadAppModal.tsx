import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icons';
import {
  buildReleaseDownloadGroups,
  detectUserOS,
  fetchLatestReleaseDownloads,
  formatPackageSize,
  triggerPackageDownload,
  type DownloadOSId,
  type OSDownloadPackage,
  type ResolvedReleaseDownloads,
} from '../utils/appDownloads';

interface DownloadAppModalProps {
  open: boolean;
  onClose: () => void;
}

const OS_GLYPH: Record<DownloadOSId, React.ReactNode> = {
  macos: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="4" width="19" height="13" rx="2" />
      <path d="M8 20H16" />
      <path d="M12 17V20" />
    </svg>
  ),
  windows: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1" />
      <rect x="13" y="3.5" width="7.5" height="7.5" rx="1" />
      <rect x="3.5" y="13" width="7.5" height="7.5" rx="1" />
      <rect x="13" y="13" width="7.5" height="7.5" rx="1" />
    </svg>
  ),
  linux: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M7.5 9.5L10.5 12L7.5 14.5" />
      <path d="M12.5 14.5H16.5" />
    </svg>
  ),
  ios: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4.5" y="2.5" width="15" height="19" rx="2.5" />
      <path d="M10.5 18.5H13.5" />
    </svg>
  ),
};

export const DownloadAppModal: React.FC<DownloadAppModalProps> = ({ open, onClose }) => {
  const [release, setRelease] = useState<ResolvedReleaseDownloads>(() =>
    buildReleaseDownloadGroups(__APP_VERSION__, [], false)
  );
  const [loading, setLoading] = useState(false);
  const [downloadedId, setDownloadedId] = useState<string | null>(null);

  const userOS = useMemo(() => detectUserOS(), []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    void fetchLatestReleaseDownloads(__APP_VERSION__).then((resolved) => {
      if (!cancelled) {
        setRelease(resolved);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const orderedGroups = useMemo(() => {
    if (!userOS) return release.groups;
    return [...release.groups].sort((a, b) => {
      if (a.os === userOS) return -1;
      if (b.os === userOS) return 1;
      return 0;
    });
  }, [release.groups, userOS]);

  if (!open) return null;

  const handleDownload = (pkg: OSDownloadPackage) => {
    if (!pkg.available || !pkg.downloadUrl) return;
    triggerPackageDownload(pkg.downloadUrl, pkg.filename);
    setDownloadedId(pkg.id);
    window.setTimeout(() => {
      setDownloadedId((cur) => (cur === pkg.id ? null : cur));
    }, 2600);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-app-modal-title"
      onClick={onClose}
    >
      <div
        className="glass-surface modal-sheet download-app-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="download-modal-title-group">
            <span className="download-modal-icon" aria-hidden="true">
              <Icon name="download" size={16} />
            </span>
            <div>
              <h2 id="download-app-modal-title">Download CafeScribble</h2>
              <p className="download-modal-subtitle">
                Latest version <strong>{release.tagName}</strong>
                {loading ? ' · Checking latest packages…' : ' · 100% local & offline'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="mini-icon-btn"
            aria-label="Close download options"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="download-modal-body">
          {orderedGroups.map((group) => {
            const isRecommended = group.os === userOS;
            return (
              <section
                key={group.os}
                className={`download-os-card${isRecommended ? ' is-recommended' : ''}`}
              >
                <div className="download-os-header">
                  <span className="download-os-glyph" aria-hidden="true">
                    {OS_GLYPH[group.os]}
                  </span>
                  <div className="download-os-meta">
                    <div className="download-os-title-row">
                      <h3>{group.title}</h3>
                      {isRecommended && (
                        <span className="download-recommended-badge">Your OS</span>
                      )}
                    </div>
                    <p>{group.subtitle}</p>
                  </div>
                </div>

                <div className="download-pkg-list">
                  {group.packages.map((pkg) => {
                    const sizeStr = formatPackageSize(pkg.sizeBytes);
                    const isStarted = downloadedId === pkg.id;
                    const isAvailable = pkg.available && Boolean(pkg.downloadUrl);
                    const versionSuffix =
                      pkg.releaseTag && pkg.releaseTag !== release.tagName
                        ? ` · ${pkg.releaseTag}`
                        : '';
                    return (
                      <button
                        key={pkg.id}
                        type="button"
                        disabled={!isAvailable || loading}
                        className={`download-pkg-btn${pkg.isPrimary ? ' is-primary' : ''}${isStarted ? ' is-started' : ''}`}
                        style={!isAvailable && !loading ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
                        title={
                          loading
                            ? 'Checking release availability…'
                            : isAvailable
                            ? `Download ${pkg.filename}`
                            : `${pkg.label} (${pkg.arch}) is not available in recent releases`
                        }
                        onClick={() => handleDownload(pkg)}
                      >
                        <div className="download-pkg-info">
                          <span className="download-pkg-label">
                            {pkg.label}
                            <span className="download-pkg-arch">{pkg.arch}</span>
                          </span>
                          <span className="download-pkg-file">
                            {isAvailable
                              ? `${pkg.filename}${versionSuffix}${sizeStr ? ` · ${sizeStr}` : ''}`
                              : loading
                              ? 'Checking availability…'
                              : 'Not available in recent releases'}
                          </span>
                        </div>
                        <span className="download-pkg-action">
                          {isAvailable ? (
                            <>
                              <Icon name={isStarted ? 'check' : 'download'} size={13} />
                              <span>{isStarted ? 'Started' : pkg.format}</span>
                            </>
                          ) : (
                            <span>{loading ? '…' : 'Unavailable'}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="download-os-note">{group.note}</div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
};
