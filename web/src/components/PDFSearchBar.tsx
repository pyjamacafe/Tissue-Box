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

const iconButtonStyle = (disabled: boolean): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
  borderRadius: 9999,
  border: 'none',
  background: disabled ? 'transparent' : 'var(--hover)',
  color: disabled ? 'var(--text-secondary)' : 'var(--text)',
  opacity: disabled ? 0.38 : 1,
  cursor: disabled ? 'default' : 'pointer',
  padding: 0,
  flexShrink: 0,
  transition: 'background-color 0.12s ease, opacity 0.12s ease',
});

/**
 * Floating Liquid Glass full-text PDF search bar (⌘F).
 * Handles auto-focus, Enter / Shift+Enter match cycling, Escape to close,
 * and stops pointer/keyboard propagation into the underlying canvas.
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
      className={className ? `glass-surface pdf-search-bar ${className}` : 'glass-surface pdf-search-bar'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        padding: '7px 11px',
        borderRadius: 14,
        pointerEvents: 'auto',
        color: 'var(--text)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        ...style,
      }}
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
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          color: trimmed ? 'var(--accent)' : 'var(--text-secondary)',
          flexShrink: 0,
        }}
      >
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
        spellCheck={false}
        autoComplete="off"
        style={{
          width: 196,
          minWidth: 120,
          maxWidth: 260,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: 'var(--text)',
          fontSize: 13,
          fontWeight: 500,
          lineHeight: 1.3,
          userSelect: 'text',
          WebkitUserSelect: 'text',
        }}
      />

      {query.length > 0 && (
        <button
          type="button"
          onClick={() => {
            onQueryChange('');
            inputRef.current?.focus();
          }}
          title="Clear search"
          aria-label="Clear search"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 20,
            height: 20,
            borderRadius: 9999,
            border: 'none',
            background: 'var(--hover)',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
            padding: 0,
            flexShrink: 0,
          }}
        >
          <Icon name="close" size={12} />
        </button>
      )}

      {isSearching ? (
        <span
          aria-label="Searching"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 22,
            height: 22,
            color: 'var(--accent)',
            flexShrink: 0,
          }}
        >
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
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            padding: '3px 8px',
            borderRadius: 9999,
            background: hasMatches ? 'var(--hover)' : 'rgba(255, 59, 48, 0.12)',
            color: hasMatches ? 'var(--text-secondary)' : 'var(--danger)',
            flexShrink: 0,
          }}
        >
          {counterLabel}
        </span>
      ) : null}

      <div
        aria-hidden="true"
        style={{
          width: 1,
          height: 18,
          background: 'var(--surface-border)',
          flexShrink: 0,
        }}
      />

      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0 }}>
        <button
          type="button"
          onClick={onPrev}
          disabled={!hasMatches}
          title="Previous match (Shift+Enter)"
          aria-label="Previous match"
          style={iconButtonStyle(!hasMatches)}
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
          onClick={onNext}
          disabled={!hasMatches}
          title="Next match (Enter)"
          aria-label="Next match"
          style={iconButtonStyle(!hasMatches)}
        >
          <Icon name="chevronDown" size={14} />
        </button>
      </div>

      <button
        type="button"
        onClick={onClose}
        title="Close find bar (Esc)"
        aria-label="Close find bar"
        style={{
          ...iconButtonStyle(false),
          color: 'var(--text-secondary)',
        }}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  );
};
