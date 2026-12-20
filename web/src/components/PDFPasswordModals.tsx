import React, { useEffect, useState } from 'react';
import type { PDFSecurityOptions } from '../types/model';
import { Icon } from './Icons';

// MARK: - Password Unlock Modal (Opening Encrypted PDFs)

export interface PDFPasswordUnlockModalProps {
  documentName: string;
  errorMessage?: string | null;
  isUnlocking?: boolean;
  onUnlock: (password: string) => void;
  onCancel: () => void;
}

export const PDFPasswordUnlockModal: React.FC<PDFPasswordUnlockModalProps> = ({
  documentName,
  errorMessage,
  isUnlocking = false,
  onUnlock,
  onCancel,
}) => {
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || isUnlocking) return;
    onUnlock(password);
  };

  return (
    <div
      className="modal-backdrop"
      onClick={onCancel}
      onKeyDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-label="Unlock Password-Protected PDF"
    >
      <form
        className="glass-surface modal-card confirm-modal"
        style={{ maxWidth: 400 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: 'rgba(255, 149, 0, 0.16)',
              color: '#ff9500',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="lock" size={18} />
          </div>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Password Required</h3>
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

        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
          This PDF is password protected. Enter the document password to unlock and open it.
        </p>

        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <input
            autoFocus
            type={revealPassword ? 'text' : 'password'}
            className="modal-text-input"
            placeholder="Enter password…"
            value={password}
            disabled={isUnlocking}
            onChange={(e) => setPassword(e.target.value)}
            style={{
              paddingRight: 60,
              borderColor: errorMessage ? 'var(--danger)' : undefined,
              userSelect: 'text',
              WebkitUserSelect: 'text',
            }}
          />
          <button
            type="button"
            onClick={() => setRevealPassword((v) => !v)}
            style={{
              position: 'absolute',
              right: 8,
              padding: '4px 8px',
              border: 'none',
              borderRadius: 6,
              background: 'transparent',
              color: 'var(--text-secondary)',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {revealPassword ? 'Hide' : 'Show'}
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: 'var(--danger)',
              lineHeight: 1.35,
            }}
          >
            {errorMessage}
          </div>
        )}

        <div className="confirm-actions">
          <button type="button" className="secondary-pill-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary-pill-btn"
            disabled={!password || isUnlocking}
          >
            {isUnlocking ? 'Unlocking…' : 'Unlock'}
          </button>
        </div>
      </form>
    </div>
  );
};

// MARK: - Protect & Export PDF Modal

export interface PDFProtectExportModalProps {
  initialOptions?: PDFSecurityOptions;
  onConfirm: (options: PDFSecurityOptions) => void;
  onCancel: () => void;
}

const DEFAULT_SECURITY_OPTIONS: PDFSecurityOptions = {
  userPassword: '',
  ownerPassword: '',
  allowPrinting: true,
  allowCopying: true,
  allowModifying: true,
};

export const PDFProtectExportModal: React.FC<PDFProtectExportModalProps> = ({
  initialOptions = DEFAULT_SECURITY_OPTIONS,
  onConfirm,
  onCancel,
}) => {
  const [userPassword, setUserPassword] = useState(initialOptions.userPassword);
  const [confirmPassword, setConfirmPassword] = useState(initialOptions.userPassword);
  const [ownerPassword, setOwnerPassword] = useState(initialOptions.ownerPassword);
  const [allowPrinting, setAllowPrinting] = useState(initialOptions.allowPrinting);
  const [allowCopying, setAllowCopying] = useState(initialOptions.allowCopying);
  const [allowModifying, setAllowModifying] = useState(initialOptions.allowModifying);
  const [showPasswords, setShowPasswords] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const passwordsMismatch = userPassword.length > 0 && userPassword !== confirmPassword;
  const hasAnyPassword = userPassword.length > 0 || ownerPassword.length > 0;
  const canSubmit = hasAnyPassword && !passwordsMismatch;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onConfirm({
      userPassword,
      ownerPassword,
      allowPrinting,
      allowCopying,
      allowModifying,
    });
  };

  const inputType = showPasswords ? 'text' : 'password';

  return (
    <div
      className="modal-backdrop"
      onClick={onCancel}
      onKeyDown={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      aria-label="Protect and Export PDF"
    >
      <form
        className="glass-surface modal-card"
        style={{ maxWidth: 450, padding: 20, gap: 14 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: 10,
                background: 'rgba(0, 122, 255, 0.14)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="lock" size={18} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 16 }}>Protect &amp; Export PDF</h3>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                Configure passwords and viewer permissions
              </div>
            </div>
          </div>

          <button
            type="button"
            className="secondary-pill-btn"
            style={{ minHeight: 28, padding: '0 11px', fontSize: 12 }}
            onClick={() => setShowPasswords((v) => !v)}
          >
            {showPasswords ? 'Hide' : 'Show'}
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: 13,
            borderRadius: 12,
            background: 'var(--hover)',
            border: '1px solid var(--surface-border)',
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Open Password</span>
            <input
              autoFocus
              type={inputType}
              className="modal-text-input"
              placeholder="Required to open PDF"
              value={userPassword}
              onChange={(e) => setUserPassword(e.target.value)}
              style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>Confirm Password</span>
            <input
              type={inputType}
              className="modal-text-input"
              placeholder="Re-enter open password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              style={{
                borderColor: passwordsMismatch ? 'var(--danger)' : undefined,
                userSelect: 'text',
                WebkitUserSelect: 'text',
              }}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>
              Owner Password (Optional)
            </span>
            <input
              type={inputType}
              className="modal-text-input"
              placeholder="Controls editing & permissions"
              value={ownerPassword}
              onChange={(e) => setOwnerPassword(e.target.value)}
              style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
            />
          </label>
        </div>

        {passwordsMismatch && (
          <div role="alert" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--danger)' }}>
            Open passwords do not match.
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 12,
            borderRadius: 12,
            background: 'var(--hover)',
            border: '1px solid var(--surface-border)',
            fontSize: 13,
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--text-secondary)',
            }}
          >
            Permissions
          </span>

          <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowPrinting}
              onChange={(e) => setAllowPrinting(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span>Allow Printing</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowCopying}
              onChange={(e) => setAllowCopying(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span>Allow Copying Text &amp; Images</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={allowModifying}
              onChange={(e) => setAllowModifying(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span>Allow Modifying &amp; Annotations</span>
          </label>
        </div>

        <div
          style={{
            padding: '9px 12px',
            borderRadius: 10,
            background: 'rgba(0, 122, 255, 0.09)',
            border: '1px solid rgba(0, 122, 255, 0.24)',
            fontSize: 12,
            color: 'var(--text-secondary)',
            lineHeight: 1.45,
          }}
        >
          <strong style={{ color: 'var(--text)' }}>Web capability note:</strong> Native password
          encryption on export is supported in CafeScribble for macOS &amp; iPadOS. On the Web,
          exported PDFs retain all filled form fields and document metadata without altering stream
          encryption.
        </div>

        <div className="confirm-actions">
          <button type="button" className="secondary-pill-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-pill-btn" disabled={!canSubmit}>
            Export PDF
          </button>
        </div>
      </form>
    </div>
  );
};
