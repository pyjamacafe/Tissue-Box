import React, { useEffect, useRef } from 'react';
import { Icon } from './Icons';

export interface PDFSearchBarProps {
  query: string;
  matchCount: number;
  activeMatchIndex: number;
  isSearching?: boolean;
  focusTrigger?: number;
  onQueryChange: (query: string) => void;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Compact Liquid Glass full-text PDF search sub-toolbar (⌘F),
 * rendered centered directly below the main PDF toolbar.
 */
export const PDFSearchBar: React.FC<PDFSearchBarProps> = ({
  query,
  matchCount,
  activeMatchIndex,
  isSearching = false,
  focusTrigger = 0,
  onQueryChange,
  onNext,
  onPrev,
  onClose,
  className,
  style,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (focusTrigger > 0 && input.value.length > 0) {
      input.select();
    }
  }, [focusTrigger]);

  const trimmed = query.trim();
  const hasMatches = matchCount > 0;
  const clampedActive = hasMatches
    ? Math.min(Math.max(activeMatchIndex, 0), matchCount - 1)
    : -1;

  const counterLabel = (() => {
    if (!trimmed || isSearching) return null;
    if (matchCount === 0) return '0 matches';
    return `${clampedActive + 1} / ${matchCount}`;
  })();

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Prevent canvas single-key shortcuts from firing while typing
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!hasMatches) return;
      if (e.shiftKey) {
        onPrev();
      } else {
        onNext();
      }
    }
  };

  return (
    <div
      role="search"
      aria-label="Find in PDF"
      className={
        className
          ? `glass-surface pdf-annotation-subbar pdf-search-bar ${className}`
          : 'glass-surface pdf-annotation-subbar pdf-search-bar'
      }
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          onClose();
        }
      }}
    >
      <span className={`pdf-search-lead-icon ${trimmed ? 'active' : ''}`}>
        <Icon name="search" size={15} />
      </span>

      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Find in PDF…"
        aria-label="Search text in PDF"
        className="pdf-search-input"
        spellCheck={false}
        autoComplete="off"
      />

      {query.length > 0 && (
        <button
          type="button"
          className="pdf-search-clear-btn"
          onClick={() => {
            onQueryChange('');
            inputRef.current?.focus();
          }}
          title="Clear search"
          aria-label="Clear search"
        >
          <Icon name="close" size={12} />
        </button>
      )}

      {isSearching ? (
        <span aria-label="Searching" className="pdf-search-spinner">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle
              cx="12"
              cy="12"
              r="9"
              stroke="currentColor"
              strokeOpacity="0.22"
              strokeWidth="2.6"
            />
            <path
              d="M21 12a9 9 0 0 0-9-9"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
            >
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
        </span>
      ) : counterLabel ? (
        <span className={`pdf-search-counter ${hasMatches ? '' : 'empty'}`}>
          {counterLabel}
        </span>
      ) : null}

      <div className="toolbar-divider" aria-hidden="true" />

      <div className="pdf-search-nav-group">
        <button
          type="button"
          className="toolbar-btn compact pdf-search-nav-btn"
          onClick={onPrev}
          disabled={!hasMatches}
          data-tooltip="Previous Match"
          data-shortcut="⇧↵"
          aria-label="Previous match"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 15L12 9L18 15" />
          </svg>
        </button>

        <button
          type="button"
          className="toolbar-btn compact pdf-search-nav-btn"
          onClick={onNext}
          disabled={!hasMatches}
          data-tooltip="Next Match"
          data-shortcut="↵"
          aria-label="Next match"
        >
          <Icon name="chevronDown" size={14} />
        </button>
      </div>

      <button
        type="button"
        className="toolbar-btn compact pdf-search-nav-btn"
        onClick={onClose}
        data-tooltip="Close Find"
        data-shortcut="Esc"
        aria-label="Close find bar"
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
};
