import React, { useEffect, useRef } from 'react';
import { Icon, type IconName } from './Icons';
import { formatDesktopPlatformLabel, getDesktopBridge } from '../utils/desktopBridge';
import { buildGitHubIssueUrl } from '../utils/diagnosticsLogger';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';

function useDialogA11y(ref: React.RefObject<HTMLElement | null>, onEscape: () => void): void {
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const container = ref.current;
    const focusables = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          ).filter((el) => el.offsetParent !== null || el === document.activeElement)
        : [];
    if (container && !container.contains(document.activeElement)) {
      const list = focusables();
      (list[0] ?? container).focus?.();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
        return;
      }
      if (e.key === 'Tab') {
        const list = focusables();
        if (list.length === 0) return;
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !container?.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !container?.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      previouslyFocused?.focus?.();
    };
  }, [ref, onEscape]);
}

export const HelpModal: React.FC<{
  onClose: () => void;
  onStartWalkthrough?: () => void;
}> = ({ onClose, onStartWalkthrough }) => {
  const cardRef = useRef<HTMLDivElement>(null);
  useDialogA11y(cardRef, onClose);
  const tools: { icon: IconName; color: string; title: string; key: string; detail: string }[] = [
    {
      icon: 'pen',
      color: '#007aff',
      title: 'Pen',
      key: 'P',
      detail: 'Smooth vector strokes with 8 theme-adaptive colors and adjustable width. Hold at the end of a stroke to snap lines, circles, and rectangles.',
    },
    {
      icon: 'sharpie',
      color: '#ff9500',
      title: 'Sharpie',
      key: 'S',
      detail: 'Bold two-pass glow/core marker with its own independent color presets.',
    },
    {
      icon: 'highlighter',
      color: '#f5b800',
      title: 'Highlighter',
      key: 'M',
      detail: 'Translucent, no-overlap highlighter with pastel colors, adjustable width, and opacity (25% / 38% / 52%). Overlapping strokes never darken.',
    },
    {
      icon: 'fill',
      color: '#00b4d8',
      title: 'Fill',
      key: 'F',
      detail: 'Tap inside any closed stroke or shape to fill cleanly without bleeding. Tap the swatch to cycle opacity (25%–100%), or use the icons for gap-closing (Strict / Auto / Wide) and Replace vs. Blend mode.',
    },
    {
      icon: 'shape',
      color: '#34c759',
      title: 'Shapes',
      key: 'R',
      detail: 'Drag to draw crisp rectangles, ellipses, triangles, diamonds, lines, and arrows. Hold ⇧ while dragging for perfect squares, circles, or 15° angles; toggle translucent fill in options.',
    },
    {
      icon: 'text',
      color: '#32ade6',
      title: 'Text',
      key: 'T',
      detail: `Click anywhere to add a monospace text label with Markdown support (# headings, **bold**, *italic*, ~~strike~~, \`code\`, lists, and checklists). While typing, use ${MOD}B / ${MOD}I / ${MOD}U / ${MOD}⇧X / ${MOD}E to format text; press Enter for a new line, Tab to indent, and Esc (or ${MOD}Enter) to save and exit.`,
    },
    {
      icon: 'eraser',
      color: '#ff2d55',
      title: 'Eraser',
      key: 'E',
      detail: 'Switch between Full Stroke and Partial erase, tap the layer icon (or press 0–4) to target All, Pen, Sharpie, Fill, or Highlighter.',
    },
    {
      icon: 'select',
      color: '#af52de',
      title: 'Select',
      key: '⇧S',
      detail: 'Tap any pen, sharpie, highlighter, fill, shape, text, or image to select it, or draw a lasso around multiple items. Cut, copy, recolor with any palette or custom color, and reorder layers.',
    },
    {
      icon: 'scenes',
      color: '#5856d6',
      title: 'Scenes',
      key: '⇧X',
      detail: 'Bookmark regions of your tissue to jump between views like slides. Use ‹ / › (or , / .) to navigate, drag to reorder, and export all scenes as a multi-page PDF.',
    },
  ];

  const shortcuts: [string, string][] = [
    ['Back to Home', 'H'],
    ['Color preset 1–9 (9 = Custom)', '1 – 9'],
    ['Eraser target (All / Pen / Sharpie / Fill / Highlighter)', 'E, 0–4'],
    ['Text Bold / Italic / Underline', `${MOD}B / ${MOD}I / ${MOD}U`],
    ['Text Strike / Inline code', `${MOD}⇧X / ${MOD}E`],
    ['Text New line / Indent / Save', `↩ / Tab / Esc`],
    ['Add scene', '⇧X'],
    ['Previous / Next scene', ', / .'],
    ['Toggle toolbar', 'Tab'],
    ['Customize toolbar', 'Right-click Toolbar'],
    ['Radial tool palette', 'Right-click / Q'],
    ['Undo / Redo', `${MOD}Z / ${MOD}⇧Z`],
    ['Cut / Copy / Paste', `${MOD}X / ${MOD}C / ${MOD}V`],
    ['Bring to Front / Send to Back', `${MOD}] / ${MOD}[`],
    ['Bring Forward / Send Backward', `${isMac ? '⌥⌘' : 'Alt+Ctrl+'}] / ${isMac ? '⌥⌘' : 'Alt+Ctrl+'}[`],
    ['Delete selected', '⌫ / Del'],
    ['Clear selection', 'Esc'],
    ['Import image', `${MOD}I`],
    ['Resize selected image', `${MOD}+ / ${MOD}-`],
    ['Pan canvas', 'Scroll / Space+Drag / Middle-Drag'],
    ['Zoom canvas', `${MOD}Scroll / Pinch`],
  ];

  const desktop = getDesktopBridge();
  const handleReportIssue = (e: React.MouseEvent<HTMLAnchorElement>) => {
    const url = buildGitHubIssueUrl();
    if (desktop) {
      e.preventDefault();
      void desktop.openExternal(url);
    } else {
      e.currentTarget.href = url;
    }
  };
  const reportIssueHref = buildGitHubIssueUrl();

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
      onClick={onClose}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="glass-surface modal-card help-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-brand">
            <img src={`${import.meta.env.BASE_URL}logo.png`} alt="CafeScribble" className="modal-logo-sm" />
            <div>
              <h2 id="help-modal-title">CafeScribble Guide</h2>
              <p>Quick sketching like on a café napkin — everything you need at a glance.</p>
            </div>
          </div>
          <div className="modal-header-actions">
            <a
              href={reportIssueHref}
              target="_blank"
              rel="noreferrer"
              className="secondary-pill-btn help-report-link-btn"
              onClick={handleReportIssue}
              title="Report a bug or request a feature on GitHub"
            >
              <Icon name="externalLink" size={13} />
              <span>Report Issue</span>
            </a>
            {onStartWalkthrough && (
              <button
                type="button"
                className="accent-chip-btn"
                onClick={() => {
                  onClose();
                  onStartWalkthrough();
                }}
              >
                <Icon name="sparkles" size={13} />
                <span>Visual Tour</span>
              </button>
            )}
            <button type="button" className="primary-pill-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>

        <div className="modal-body">
          <section className="help-section">
            <h3>Drawing Tools</h3>
            <div className="help-card">
              {tools.map((t) => (
                <div key={t.title} className="tool-guide-row">
                  <div className="tool-guide-badge" style={{ backgroundColor: `${t.color}20`, color: t.color }}>
                    <Icon name={t.icon} size={17} />
                  </div>
                  <div className="tool-guide-text">
                    <div className="tool-guide-title">
                      <span>{t.title}</span>
                      <kbd>{t.key}</kbd>
                    </div>
                    <p>{t.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="help-section">
            <h3>Keyboard Shortcuts</h3>
            <div className="help-card shortcuts-grid">
              {shortcuts.map(([label, keys]) => (
                <div key={label} className="shortcut-row">
                  <span>{label}</span>
                  <kbd>{keys}</kbd>
                </div>
              ))}
            </div>
          </section>

          <section className="help-section">
            <h3>Feedback &amp; Issue Reporting</h3>
            <div className="help-card help-report-card">
              <div className="help-report-copy">
                <div className="help-report-title">Found a bug or something feels off?</div>
                <p>
                  Open a GitHub issue with your version and platform pre-filled. If the app is
                  misbehaving, you can also enable <strong>Diagnostic Logs</strong> in Settings and
                  attach <code>tissue-box-diagnostics.log</code> from your home directory.
                </p>
              </div>
              <a
                href={reportIssueHref}
                target="_blank"
                rel="noreferrer"
                className="primary-pill-btn help-report-link-btn"
                onClick={handleReportIssue}
              >
                <Icon name="externalLink" size={14} />
                <span>Report on GitHub</span>
              </a>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

export const AboutModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const desktop = getDesktopBridge();
  const versionLabel = desktop
    ? `Version ${desktop.version || __APP_VERSION__} (Desktop · ${formatDesktopPlatformLabel(desktop)})`
    : `Version ${__APP_VERSION__} (Web / PWA)`;
  const [licenseTab, setLicenseTab] = React.useState<'mit' | 'third-party'>('mit');
  const [thirdPartyText, setThirdPartyText] = React.useState<string | null>(null);
  const [thirdPartyError, setThirdPartyError] = React.useState(false);

  React.useEffect(() => {
    if (licenseTab !== 'third-party' || thirdPartyText !== null || thirdPartyError) return;
    let cancelled = false;
    fetch(`${import.meta.env.BASE_URL}THIRD_PARTY_LICENSES.txt`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        if (!cancelled) setThirdPartyText(text);
      })
      .catch(() => {
        if (!cancelled) setThirdPartyError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [licenseTab, thirdPartyText, thirdPartyError]);

  const thirdPartyUrl = 'https://github.com/pyjamacafe/Tissue-Box/blob/main/THIRD_PARTY_LICENSES.txt';
  const cardRef = useRef<HTMLDivElement>(null);
  useDialogA11y(cardRef, onClose);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-modal-title"
      onClick={onClose}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="glass-surface modal-card about-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="about-modal-title">About CafeScribble</h2>
          <button type="button" className="primary-pill-btn" onClick={onClose}>
            Done
          </button>
        </div>
        <div className="modal-body about-body">
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="CafeScribble" className="about-logo" />
          <h1>CafeScribble</h1>
          <div className="about-version">{versionLabel}</div>
          <p className="about-tagline">
            Like a café napkin for quick sketching — capture and convey ideas effortlessly on Mac, iPad, Windows, Linux, and the Web.
          </p>
          <a
            className="glass-capsule about-link"
            href="https://github.com/pyjamacafe/Tissue-Box"
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              if (desktop) {
                e.preventDefault();
                void desktop.openExternal('https://github.com/pyjamacafe/Tissue-Box');
              }
            }}
          >
            <Icon name="externalLink" size={14} />
            <span>Check Source</span>
          </a>

          <div className="license-box">
            <div className="license-box-header">
              <div className="settings-segmented" role="tablist" aria-label="License notices">
                <button
                  type="button"
                  role="tab"
                  aria-selected={licenseTab === 'mit'}
                  className={`settings-seg-btn ${licenseTab === 'mit' ? 'active' : ''}`}
                  onClick={() => setLicenseTab('mit')}
                >
                  MIT License
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={licenseTab === 'third-party'}
                  className={`settings-seg-btn ${licenseTab === 'third-party' ? 'active' : ''}`}
                  onClick={() => setLicenseTab('third-party')}
                >
                  Third-Party Licenses
                </button>
              </div>
            </div>

            {licenseTab === 'mit' ? (
              <pre>{`MIT License

Copyright (c) 2025-2026 Piyush Itankar

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`}</pre>
            ) : thirdPartyError ? (
              <div className="license-fallback">
                <p>Could not load bundled third-party notices.</p>
                <a
                  href={thirdPartyUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    if (desktop) {
                      e.preventDefault();
                      void desktop.openExternal(thirdPartyUrl);
                    }
                  }}
                >
                  View THIRD_PARTY_LICENSES.txt on GitHub
                </a>
              </div>
            ) : thirdPartyText === null ? (
              <pre>Loading third-party license notices…</pre>
            ) : (
              <pre className="license-pre-scroll">{thirdPartyText}</pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface ConfirmModalProps {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  title,
  message,
  confirmLabel,
  destructive = true,
  onConfirm,
  onCancel,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  useDialogA11y(cardRef, onCancel);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={onCancel}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="glass-surface modal-card confirm-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="confirm-modal-title">{title}</h3>
        <p>{message}</p>
        <div className="confirm-actions">
          <button type="button" className="secondary-pill-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={destructive ? 'danger-pill-btn' : 'primary-pill-btn'}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

interface PromptModalProps {
  title: string;
  placeholder: string;
  initialValue: string;
  submitLabel: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

export const PromptModal: React.FC<PromptModalProps> = ({
  title,
  placeholder,
  initialValue,
  submitLabel,
  allowEmpty = false,
  onSubmit,
  onCancel,
}) => {
  const [value, setValue] = React.useState(initialValue);
  const formRef = useRef<HTMLFormElement>(null);
  useDialogA11y(formRef, onCancel);
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prompt-modal-title"
      onClick={onCancel}
    >
      <form
        ref={formRef}
        tabIndex={-1}
        className="glass-surface modal-card confirm-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = value.trim();
          if (trimmed || allowEmpty) onSubmit(trimmed);
        }}
      >
        <h3 id="prompt-modal-title">{title}</h3>
        <input
          autoFocus
          className="modal-text-input"
          placeholder={placeholder}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="confirm-actions">
          <button type="button" className="secondary-pill-btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-pill-btn" disabled={!allowEmpty && !value.trim()}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
