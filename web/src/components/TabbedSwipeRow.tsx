import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icons';

export type SwipeActionTone =
  | 'danger'
  | 'amber'
  | 'blue'
  | 'indigo'
  | 'purple'
  | 'teal'
  | 'green';

export interface TabbedSwipeButtonDef {
  id: string;
  label: string;
  icon: IconName;
  tone: SwipeActionTone;
  onTrigger: (anchorEl: HTMLButtonElement) => void;
}

export type RevealedSwipeSide = 'leading' | 'trailing' | null;

interface TabbedSwipeRowProps {
  rowKey: string;
  itemName: string;
  leadingActions: readonly TabbedSwipeButtonDef[];
  trailingActions: readonly TabbedSwipeButtonDef[];
  isOpenRow: boolean;
  onRevealChange: (rowKey: string, side: RevealedSwipeSide) => void;
  children: React.ReactNode;
}

interface SnapEventLike extends Event {
  snapTargetInline?: Element | null;
}

function supportsScrollInitialTarget(): boolean {
  try {
    return (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('scroll-initial-target', 'nearest')
    );
  } catch {
    return false;
  }
}

function supportsScrollSnapChange(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    'onscrollsnapchange' in HTMLElement.prototype
  );
}

/**
 * Pure CSS Scroll Snap swipe-to-reveal row wrapper (compositor-driven for two-finger
 * trackpad horizontal swipes and touch swipes; zero `wheel`/`touchmove` interception).
 */
export const TabbedSwipeRow: React.FC<TabbedSwipeRowProps> = ({
  rowKey,
  itemName,
  leadingActions,
  trailingActions,
  isOpenRow,
  onRevealChange,
  children,
}) => {
  const hasLeading = leadingActions.length > 0;
  const hasTrailing = trailingActions.length > 0;
  const hasAny = hasLeading || hasTrailing;

  const scrollerRef = useRef<HTMLDivElement>(null);
  const leadingRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const trailingRef = useRef<HTMLDivElement>(null);

  const [revealedSide, setRevealedSide] = useState<RevealedSwipeSide>(null);
  const [pendingSide, setPendingSide] = useState<RevealedSwipeSide>(null);
  const revealedSideRef = useRef<RevealedSwipeSide>(null);
  const prevLeadingWidthRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(false);
  const suppressSnapSyncUntilRef = useRef<number>(0);
  const onRevealChangeRef = useRef(onRevealChange);
  onRevealChangeRef.current = onRevealChange;

  const leadingKey = leadingActions.map((a) => a.id).join(',');
  const trailingKey = trailingActions.map((a) => a.id).join(',');

  const getRestScrollLeft = useCallback((): number => {
    return hasLeading ? (leadingRef.current?.offsetWidth ?? 0) : 0;
  }, [hasLeading]);

  const snapToRest = useCallback(
    (behavior: ScrollBehavior) => {
      const el = scrollerRef.current;
      if (!el) return;
      const target = getRestScrollLeft();
      if (behavior === 'instant') {
        suppressSnapSyncUntilRef.current = performance.now() + 80;
      }
      if (Math.abs(el.scrollLeft - target) > 0.5) {
        el.scrollTo({ left: target, behavior });
      }
    },
    [getRestScrollLeft]
  );

  const commitSide = useCallback(
    (next: RevealedSwipeSide) => {
      if (revealedSideRef.current === next) return;
      revealedSideRef.current = next;
      setRevealedSide(next);
      setPendingSide(null);
      onRevealChangeRef.current(rowKey, next);
    },
    [rowKey]
  );

  const computeClosestSide = useCallback((): RevealedSwipeSide => {
    const el = scrollerRef.current;
    if (!el) return null;
    const leadingW = hasLeading ? (leadingRef.current?.offsetWidth ?? 0) : 0;
    const trailingW = hasTrailing ? (trailingRef.current?.offsetWidth ?? 0) : 0;
    const left = el.scrollLeft;

    if (hasLeading && leadingW > 4 && left < leadingW * 0.5) {
      return 'leading';
    }
    if (hasTrailing && trailingW > 4 && left > leadingW + trailingW * 0.5) {
      return 'trailing';
    }
    return null;
  }, [hasLeading, hasTrailing]);

  // Initial scroll offset & config-change reset (also covers browsers lacking scroll-initial-target)
  useLayoutEffect(() => {
    if (!hasAny) return;
    const el = scrollerRef.current;
    if (!el) return;
    const leadingW = hasLeading ? (leadingRef.current?.offsetWidth ?? 0) : 0;
    const isInitialMount = !mountedRef.current;
    mountedRef.current = true;
    prevLeadingWidthRef.current = leadingW;

    if (revealedSideRef.current !== null) {
      revealedSideRef.current = null;
      setRevealedSide(null);
      setPendingSide(null);
    }

    if (hasLeading && leadingW > 0) {
      if (!isInitialMount || !supportsScrollInitialTarget() || el.scrollLeft !== leadingW) {
        suppressSnapSyncUntilRef.current = performance.now() + 80;
        el.scrollTo({ left: leadingW, behavior: 'instant' });
      }
    } else if (!hasLeading && el.scrollLeft !== 0) {
      suppressSnapSyncUntilRef.current = performance.now() + 80;
      el.scrollTo({ left: 0, behavior: 'instant' });
    }
  }, [hasAny, hasLeading, leadingKey, trailingKey]);

  // Re-center when a collapsed <details> folder expands and leading panel width transitions 0 -> >0
  useEffect(() => {
    if (!hasLeading || typeof ResizeObserver === 'undefined') return;
    const leadingEl = leadingRef.current;
    const scroller = scrollerRef.current;
    if (!leadingEl || !scroller) return;

    const ro = new ResizeObserver(() => {
      const nextW = leadingEl.offsetWidth;
      const prevW = prevLeadingWidthRef.current;
      prevLeadingWidthRef.current = nextW;
      if (nextW > 0 && nextW !== prevW && revealedSideRef.current === null) {
        suppressSnapSyncUntilRef.current = performance.now() + 80;
        scroller.scrollTo({ left: nextW, behavior: 'instant' });
      }
    });
    ro.observe(leadingEl);
    return () => ro.disconnect();
  }, [hasLeading, leadingKey]);

  // Close smoothly when another row becomes the open swipe row or parent clears openRowKey
  useEffect(() => {
    if (!hasAny) return;
    if (!isOpenRow && revealedSideRef.current !== null) {
      revealedSideRef.current = null;
      setRevealedSide(null);
      setPendingSide(null);
      snapToRest('smooth');
    }
  }, [hasAny, isOpenRow, snapToRest]);

  // Synchronize revealed side using native Scroll Snap Events with scroll+rAF+scrollend fallback
  useEffect(() => {
    if (!hasAny) return;
    const el = scrollerRef.current;
    if (!el) return;

    const sideFromTarget = (target: Element | null | undefined): RevealedSwipeSide => {
      if (!target) return computeClosestSide();
      if (hasLeading && leadingRef.current && target === leadingRef.current) return 'leading';
      if (hasTrailing && trailingRef.current && target === trailingRef.current) return 'trailing';
      return null;
    };

    const nativeSnapSupported = supportsScrollSnapChange();
    let rafId: number | null = null;
    let debounceTimer: number | null = null;

    const onSnapChanging = (evt: Event) => {
      if (performance.now() < suppressSnapSyncUntilRef.current) return;
      const snapEvt = evt as SnapEventLike;
      setPendingSide(sideFromTarget(snapEvt.snapTargetInline));
    };

    const onSnapChange = (evt: Event) => {
      if (performance.now() < suppressSnapSyncUntilRef.current) return;
      const snapEvt = evt as SnapEventLike;
      commitSide(sideFromTarget(snapEvt.snapTargetInline));
    };

    const onScrollFallback = () => {
      if (performance.now() < suppressSnapSyncUntilRef.current) return;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          const closest = computeClosestSide();
          setPendingSide(closest);
        });
      }
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        commitSide(computeClosestSide());
      }, 110);
    };

    const onScrollEndFallback = () => {
      if (performance.now() < suppressSnapSyncUntilRef.current) return;
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      commitSide(computeClosestSide());
    };

    if (nativeSnapSupported) {
      el.addEventListener('scrollsnapchanging', onSnapChanging);
      el.addEventListener('scrollsnapchange', onSnapChange);
    } else {
      el.addEventListener('scroll', onScrollFallback, { passive: true });
      el.addEventListener('scrollend', onScrollEndFallback);
    }

    // One-off sync on layout settle in case the browser restored a non-default scroll offset
    const contentEl = contentRef.current;
    const onContentFocusIn = (evt: FocusEvent) => {
      const target = evt.target;
      if (
        revealedSideRef.current !== null &&
        target instanceof HTMLElement &&
        target.matches(':focus-visible')
      ) {
        commitSide(null);
        snapToRest('smooth');
      }
    };
    contentEl?.addEventListener('focusin', onContentFocusIn);

    return () => {
      if (nativeSnapSupported) {
        el.removeEventListener('scrollsnapchanging', onSnapChanging);
        el.removeEventListener('scrollsnapchange', onSnapChange);
      } else {
        el.removeEventListener('scroll', onScrollFallback);
        el.removeEventListener('scrollend', onScrollEndFallback);
      }
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      contentEl?.removeEventListener('focusin', onContentFocusIn);
    };
  }, [hasAny, hasLeading, hasTrailing, commitSide, computeClosestSide, snapToRest]);

  if (!hasAny) {
    return <>{children}</>;
  }

  const handleCloseRow = () => {
    commitSide(null);
    snapToRest('smooth');
  };

  const renderPanel = (
    side: 'leading' | 'trailing',
    actions: readonly TabbedSwipeButtonDef[],
    panelRef: React.RefObject<HTMLDivElement | null>
  ) => {
    const isRevealed = revealedSide === side;
    const isPending = pendingSide === side && !isRevealed;
    return (
      <div
        ref={panelRef}
        className={`tabbed-swipe-panel is-${side}${isRevealed ? ' is-active' : ''}${isPending ? ' is-pending' : ''}`}
        role="group"
        aria-label={`${side === 'leading' ? 'Right-swipe' : 'Left-swipe'} actions for ${itemName}`}
      >
        {actions.map((action) => (
          <button
            key={action.id}
            type="button"
            tabIndex={isRevealed ? 0 : -1}
            className={`tabbed-swipe-btn tone-${action.tone}`}
            aria-label={`${action.label} ${itemName}`}
            title={action.label}
            onClick={(e) => {
              e.stopPropagation();
              const btn = e.currentTarget;
              btn.blur();
              handleCloseRow();
              action.onTrigger(btn);
            }}
          >
            <Icon name={action.icon} size={13} />
            <span className="tabbed-swipe-btn-label">{action.label}</span>
          </button>
        ))}
      </div>
    );
  };

  return (
    <div
      ref={scrollerRef}
      className={`tabbed-swipe-reveal${hasLeading ? ' has-leading' : ''}${hasTrailing ? ' has-trailing' : ''}${revealedSide ? ` is-open-${revealedSide}` : ''}`}
      data-revealed-side={revealedSide ?? 'none'}
    >
      {hasLeading && renderPanel('leading', leadingActions, leadingRef)}
      <div
        ref={contentRef}
        className="tabbed-swipe-content"
        onClickCapture={(e) => {
          if (revealedSideRef.current !== null) {
            e.preventDefault();
            e.stopPropagation();
            handleCloseRow();
          }
        }}
      >
        {children}
      </div>
      {hasTrailing && renderPanel('trailing', trailingActions, trailingRef)}
    </div>
  );
};
