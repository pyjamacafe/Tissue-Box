import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getDesktopBridge } from '../utils/desktopBridge';
import {
  buildExternalDictionaryUrl,
  lookupDictionaryTerm,
  type DictionaryLookupEntry,
} from '../utils/dictionaryLookup';
import { Icon } from './Icons';

export interface LookupAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DictionaryLookupPopoverProps {
  term: string;
  anchorRect: LookupAnchorRect;
  onClose: () => void;
}

/**
 * Triggers the best available dictionary Look Up experience for the active platform:
 * - Electron on macOS: delegates to native offline Apple Dictionary (`showDefinitionForSelection`).
 * - Web / PWA & Windows/Linux Electron: opens the on-demand Liquid Glass dictionary card.
 */
export async function triggerDictionaryLookup(
  term: string,
  anchorRect: LookupAnchorRect,
  openCard: (term: string, anchorRect: LookupAnchorRect) => void
): Promise<void> {
  const desktop = getDesktopBridge();
  if (desktop?.platform === 'darwin' && typeof desktop.showDefinitionForSelection === 'function') {
    try {
      const shown = await desktop.showDefinitionForSelection();
      if (shown) return;
    } catch {
      // Fall back to the in-app dictionary card if native lookup fails
    }
  }
  openCard(term, anchorRect);
}

export const DictionaryLookupPopover: React.FC<DictionaryLookupPopoverProps> = ({
  term,
  anchorRect,
  onClose,
}) => {
  const [history, setHistory] = useState<string[]>([term]);
  const [retryNonce, setRetryNonce] = useState(0);
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'found'; entry: DictionaryLookupEntry }
    | { status: 'not_found'; term: string }
    | { status: 'error'; term: string; message: string }
  >({ status: 'loading' });
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1200,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  const cardRef = useRef<HTMLDivElement>(null);

  // Reset history when a new root term is requested
  useEffect(() => {
    setHistory([term]);
    setRetryNonce(0);
  }, [term]);

  const currentTerm = history[history.length - 1] ?? term;

  // Fetch definition on demand
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });

    void lookupDictionaryTerm(currentTerm, {
      signal: controller.signal,
      forceRefresh: retryNonce > 0,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.status === 'found') {
        setState({ status: 'found', entry: result.entry });
      } else if (result.status === 'not_found') {
        setState({ status: 'not_found', term: result.term });
      } else {
        setState({ status: 'error', term: result.term, message: result.message });
      }
    });

    return () => {
      controller.abort();
    };
  }, [currentTerm, retryNonce]);

  // Keep positioning clamped on viewport resize
  useEffect(() => {
    const onResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dismiss on outside click or Escape key (capture phase so underlying views don't also react)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.dictionary-lookup-card')) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [onClose]);

  const positionStyle = useMemo<React.CSSProperties>(() => {
    const margin = 12;
    const gap = 10;
    const vw = viewportSize.width;
    const vh = viewportSize.height;
    const width = Math.min(340, Math.max(240, vw - margin * 2));
    const anchorCenterX = (anchorRect.left + anchorRect.right) * 0.5;
    const left = Math.max(margin, Math.min(vw - width - margin, anchorCenterX - width * 0.5));

    const spaceBelow = vh - anchorRect.bottom - gap - margin;
    const spaceAbove = anchorRect.top - gap - margin;
    const placeAbove = spaceBelow < 260 && spaceAbove > spaceBelow;

    if (placeAbove) {
      const maxHeight = Math.max(180, Math.min(380, spaceAbove));
      return {
        position: 'fixed',
        left,
        bottom: Math.max(margin, vh - anchorRect.top + gap),
        width,
        maxHeight,
      };
    }

    const top = Math.max(margin, Math.min(vh - 180 - margin, anchorRect.bottom + gap));
    const maxHeight = Math.max(180, Math.min(380, vh - top - margin));
    return {
      position: 'fixed',
      left,
      top,
      width,
      maxHeight,
    };
  }, [anchorRect, viewportSize]);

  const externalUrl = useMemo(() => {
    if (state.status === 'found' && state.entry.sourceUrl) {
      return state.entry.sourceUrl;
    }
    return buildExternalDictionaryUrl(currentTerm);
  }, [state, currentTerm]);

  const handleOpenExternal = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      const desktop = getDesktopBridge();
      if (desktop?.openExternal) {
        e.preventDefault();
        void desktop.openExternal(externalUrl);
      }
    },
    [externalUrl]
  );

  const handleLookupSynonym = useCallback((synonym: string) => {
    setHistory((prev) => {
      if (prev[prev.length - 1]?.toLowerCase() === synonym.toLowerCase()) return prev;
      return [...prev, synonym];
    });
    setRetryNonce(0);
  }, []);

  const handleBack = useCallback(() => {
    setHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
    setRetryNonce(0);
  }, []);

  const portalTarget =
    typeof document !== 'undefined'
      ? (document.querySelector('.app-root') ?? document.body)
      : null;

  if (!portalTarget) return null;

  const displayWord = state.status === 'found' ? state.entry.word : currentTerm;

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`Dictionary definition for ${displayWord}`}
      className="glass-surface dictionary-lookup-card"
      style={positionStyle}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="dictionary-lookup-header">
        <div className="dictionary-lookup-title-row">
          {history.length > 1 && (
            <button
              type="button"
              className="dictionary-lookup-icon-btn"
              onClick={handleBack}
              title="Back to previous word"
              aria-label="Back to previous word"
            >
              <Icon name="chevronLeft" size={14} />
            </button>
          )}
          <span className="dictionary-lookup-book-icon" aria-hidden="true">
            <Icon name="book" size={14} />
          </span>
          <div className="dictionary-lookup-headword-wrap">
            <span className="dictionary-lookup-headword">{displayWord}</span>
            {state.status === 'found' && state.entry.phonetic && (
              <span className="dictionary-lookup-phonetic">{state.entry.phonetic}</span>
            )}
          </div>
          {state.status === 'found' && state.entry.fromCache && (
            <span className="dictionary-lookup-badge" title="Loaded from offline cache">
              Cached
            </span>
          )}
        </div>
        <button
          type="button"
          className="dictionary-lookup-icon-btn"
          onClick={onClose}
          title="Close dictionary"
          aria-label="Close dictionary"
        >
          <Icon name="close" size={13} />
        </button>
      </div>

      {/* Body */}
      <div className="dictionary-lookup-body">
        {state.status === 'loading' && (
          <div className="dictionary-lookup-loading" aria-live="polite">
            <div className="dictionary-lookup-skeleton line-short" />
            <div className="dictionary-lookup-skeleton line-long" />
            <div className="dictionary-lookup-skeleton line-mid" />
          </div>
        )}

        {state.status === 'found' && (
          <div className="dictionary-lookup-meanings">
            {state.entry.meanings.map((group) => (
              <section key={group.partOfSpeech} className="dictionary-lookup-group">
                <div className="dictionary-lookup-pos">{group.partOfSpeech}</div>
                <ol className="dictionary-lookup-def-list">
                  {group.definitions.map((item, idx) => (
                    <li key={idx} className="dictionary-lookup-def-item">
                      <p className="dictionary-lookup-def-text">{item.definition}</p>
                      {item.example && (
                        <p className="dictionary-lookup-example">“{item.example}”</p>
                      )}
                    </li>
                  ))}
                </ol>
                {group.synonyms.length > 0 && (
                  <div className="dictionary-lookup-synonyms">
                    <span className="dictionary-lookup-syn-label">Similar:</span>
                    {group.synonyms.map((syn) => (
                      <button
                        key={syn}
                        type="button"
                        className="dictionary-lookup-syn-chip"
                        onClick={() => handleLookupSynonym(syn)}
                      >
                        {syn}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}

        {state.status === 'not_found' && (
          <div className="dictionary-lookup-empty">
            <p className="dictionary-lookup-empty-title">
              No definition found for “{state.term}”.
            </p>
            <p className="dictionary-lookup-empty-sub">
              Try a single root word or open it on Wiktionary.
            </p>
          </div>
        )}

        {state.status === 'error' && (
          <div className="dictionary-lookup-empty">
            <p className="dictionary-lookup-empty-title">Dictionary unavailable</p>
            <p className="dictionary-lookup-empty-sub">{state.message}</p>
            <button
              type="button"
              className="dictionary-lookup-retry-btn"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              <Icon name="refresh" size={12} />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="dictionary-lookup-footer">
        <a
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="dictionary-lookup-ext-link"
          onClick={handleOpenExternal}
        >
          <span>Wiktionary</span>
          <Icon name="externalLink" size={11} />
        </a>
      </div>
    </div>,
    portalTarget
  );
};
