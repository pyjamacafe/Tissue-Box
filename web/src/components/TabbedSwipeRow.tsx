import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icons';
import {
  clampRawPullToInitialSide,
  computeRubberBandOffset,
  evaluateSwipeAxisIntent,
  resolveArmedSwipeAction,
  TABBED_SWIPE_SPRING,
} from '../utils/tabbedSidebar';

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
  onTrigger: (anchorEl: HTMLElement) => void;
}

export type RevealedSwipeSide = 'leading' | 'trailing' | null;

interface TabbedSwipeRowProps {
  rowKey: string;
  itemName: string;
  leadingActions: readonly TabbedSwipeButtonDef[];
  trailingActions: readonly TabbedSwipeButtonDef[];
  /** Changes when board/trash selection changes so any lingering pull resets immediately. */
  selectionResetKey?: string;
  onSwipeStart?: () => void;
  children: React.ReactNode;
}

interface ActiveRowHandlers {
  rowKey: string;
  onPullStart: (side: 'leading' | 'trailing') => void;
  onPullMove: (rawPullX: number) => void;
  onPullEnd: (commitIfArmed: boolean) => void;
  onForceReset: () => void;
}

interface WheelGestureCoordinator {
  phase: 'idle' | 'undecided' | 'horizontal' | 'vertical' | 'draining';
  activeRowKey: string | null;
  initialSide: 'leading' | 'trailing' | null;
  lastWheelTime: number;
  accumX: number;
  accumY: number;
  rawPullX: number;
  peakAbsDx: number;
  lastNonZeroDx: number;
  decayCount: number;
  idleTimer: number | null;
  activeHandlers: ActiveRowHandlers | null;
  resetListeners: Set<() => void>;
}

const coordinator: WheelGestureCoordinator = {
  phase: 'idle',
  activeRowKey: null,
  initialSide: null,
  lastWheelTime: 0,
  accumX: 0,
  accumY: 0,
  rawPullX: 0,
  peakAbsDx: 0,
  lastNonZeroDx: 0,
  decayCount: 0,
  idleTimer: null,
  activeHandlers: null,
  resetListeners: new Set(),
};

function clearCoordinatorTimer(): void {
  if (coordinator.idleTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(coordinator.idleTimer);
    coordinator.idleTimer = null;
  }
}

function clearCoordinatorGestureFields(): void {
  coordinator.activeRowKey = null;
  coordinator.initialSide = null;
  coordinator.accumX = 0;
  coordinator.accumY = 0;
  coordinator.rawPullX = 0;
  coordinator.peakAbsDx = 0;
  coordinator.lastNonZeroDx = 0;
  coordinator.decayCount = 0;
  coordinator.activeHandlers = null;
}

function scheduleDrainEnd(): void {
  clearCoordinatorTimer();
  if (typeof window === 'undefined') {
    coordinator.phase = 'idle';
    return;
  }
  coordinator.idleTimer = window.setTimeout(() => {
    coordinator.idleTimer = null;
    coordinator.phase = 'idle';
    clearCoordinatorGestureFields();
  }, TABBED_SWIPE_SPRING.wheelSessionGapMs);
}

function finishHorizontalWheelGesture(commitIfArmed: boolean): void {
  clearCoordinatorTimer();
  const handlers = coordinator.activeHandlers;
  clearCoordinatorGestureFields();
  coordinator.phase = 'draining';
  scheduleDrainEnd();
  handlers?.onPullEnd(commitIfArmed);
}

/**
 * Immediately cancels any active or springing swipe across all mounted `TabbedSwipeRow`
 * instances and resets every row back to resting offset `0`.
 *
 * When `preserveMomentumDrain` is true and a trackpad wheel stream was active recently,
 * any lingering inertia events are absorbed in `'draining'` state so they cannot leak onto
 * newly selected or reordered rows.
 */
export function resetAllTabbedSwipes(preserveMomentumDrain = true): void {
  clearCoordinatorTimer();
  const active = coordinator.activeHandlers;
  clearCoordinatorGestureFields();

  if (active) {
    active.onForceReset();
  }
  for (const listener of coordinator.resetListeners) {
    listener();
  }

  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  const hasRecentWheel =
    preserveMomentumDrain &&
    now > 0 &&
    now - coordinator.lastWheelTime < TABBED_SWIPE_SPRING.wheelSessionGapMs;

  if (hasRecentWheel) {
    coordinator.phase = 'draining';
    scheduleDrainEnd();
  } else {
    coordinator.phase = 'idle';
  }
}

/**
 * Cancels any horizontal swipe/spring when the parent sidebar scrolls vertically,
 * without clearing an active `'vertical'` or `'draining'` wheel lock.
 */
export function resetTabbedSwipesOnVerticalScroll(): void {
  if (coordinator.phase === 'vertical' || coordinator.phase === 'draining') {
    for (const listener of coordinator.resetListeners) {
      listener();
    }
    return;
  }
  resetAllTabbedSwipes(true);
}

/**
 * Spring-action swipe row wrapper.
 * - Enforces horizontal intent lock (deadzone + strict horizontal dominance over vertical scroll)
 *   so vertical scrolling and light trackpad drift never slide rows accidentally.
 * - Applies smooth rubber-band resistance, arms primary (and optional secondary) actions past
 *   the spring commit threshold, triggers on release, and always springs cleanly back to `0`.
 * - Coordinates wheel/momentum streams across all rows so trackpad inertia never bleeds across tabs.
 */
const TabbedSwipeRowInner: React.FC<TabbedSwipeRowProps> = ({
  rowKey,
  itemName,
  leadingActions,
  trailingActions,
  selectionResetKey,
  onSwipeStart,
  children,
}) => {
  const hasLeading = leadingActions.length > 0;
  const hasTrailing = trailingActions.length > 0;
  const hasAny = hasLeading || hasTrailing;

  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const [activeSide, setActiveSide] = useState<RevealedSwipeSide>(null);
  const [armedInfo, setArmedInfo] = useState<{
    side: 'leading' | 'trailing';
    actionIndex: number;
    tier: 'primary' | 'secondary';
  } | null>(null);
  const [isSpringing, setIsSpringing] = useState(false);

  const offsetRef = useRef(0);
  const activeSideRef = useRef<RevealedSwipeSide>(null);
  const springCleanupTimerRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);

  const leadingActionsRef = useRef(leadingActions);
  leadingActionsRef.current = leadingActions;
  const trailingActionsRef = useRef(trailingActions);
  trailingActionsRef.current = trailingActions;
  const onSwipeStartRef = useRef(onSwipeStart);
  onSwipeStartRef.current = onSwipeStart;

  const leadingKey = leadingActions.map((a) => a.id).join(',');
  const trailingKey = trailingActions.map((a) => a.id).join(',');

  const clearSpringTimer = useCallback(() => {
    if (springCleanupTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(springCleanupTimerRef.current);
      springCleanupTimerRef.current = null;
    }
  }, []);

  const applyTransformImmediate = useCallback((nextOffset: number) => {
    offsetRef.current = nextOffset;
    const contentEl = contentRef.current;
    if (contentEl) {
      contentEl.style.transform =
        Math.abs(nextOffset) <= 0.1 ? '' : `translate3d(${nextOffset.toFixed(2)}px, 0, 0)`;
    }
  }, []);

  const forceResetImmediate = useCallback(() => {
    clearSpringTimer();
    contentRef.current?.classList.remove('is-springing');
    setIsSpringing(false);
    applyTransformImmediate(0);
    if (activeSideRef.current !== null) {
      activeSideRef.current = null;
      setActiveSide(null);
    }
    setArmedInfo(null);
  }, [applyTransformImmediate, clearSpringTimer]);

  const springBackToRest = useCallback(() => {
    clearSpringTimer();
    const hadOffset = Math.abs(offsetRef.current) > 0.5;
    if (!hadOffset) {
      forceResetImmediate();
      return;
    }

    setArmedInfo(null);
    offsetRef.current = 0;
    const contentEl = contentRef.current;
    if (contentEl) {
      // Apply `.is-springing` and flush computed style at the pulled transform before
      // setting `translate3d(0, 0, 0)` so the CSS spring transition always plays.
      contentEl.classList.add('is-springing');
      void contentEl.offsetWidth;
      contentEl.style.transform = 'translate3d(0, 0, 0)';
    }
    setIsSpringing(true);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const settleMs = prefersReducedMotion ? 140 : 410;

    if (typeof window !== 'undefined') {
      springCleanupTimerRef.current = window.setTimeout(() => {
        springCleanupTimerRef.current = null;
        forceResetImmediate();
      }, settleMs);
    }
  }, [clearSpringTimer, forceResetImmediate]);

  const updatePullFromRaw = useCallback(
    (rawPullX: number) => {
      const lead = leadingActionsRef.current;
      const trail = trailingActionsRef.current;
      const targetActions = rawPullX > 0 ? lead : rawPullX < 0 ? trail : [];
      const maxPull =
        targetActions.length === 0
          ? 0
          : targetActions.length > 1
            ? TABBED_SWIPE_SPRING.maxPullDualPx
            : TABBED_SWIPE_SPRING.maxPullSinglePx;

      const offsetX = computeRubberBandOffset(rawPullX, maxPull);
      applyTransformImmediate(offsetX);

      const nextSide: RevealedSwipeSide =
        offsetX > 0.5 && lead.length > 0
          ? 'leading'
          : offsetX < -0.5 && trail.length > 0
            ? 'trailing'
            : activeSideRef.current;

      if (nextSide !== activeSideRef.current) {
        activeSideRef.current = nextSide;
        setActiveSide(nextSide);
      }

      const nextArmed = resolveArmedSwipeAction(offsetX, lead, trail);
      setArmedInfo((prev) => {
        if (!nextArmed && !prev) return prev;
        if (
          nextArmed &&
          prev &&
          prev.side === nextArmed.side &&
          prev.actionIndex === nextArmed.actionIndex &&
          prev.tier === nextArmed.tier
        ) {
          return prev;
        }
        return nextArmed
          ? { side: nextArmed.side, actionIndex: nextArmed.actionIndex, tier: nextArmed.tier }
          : null;
      });
    },
    [applyTransformImmediate]
  );

  const settleAndTrigger = useCallback(
    (commitIfArmed: boolean) => {
      const currentOffset = offsetRef.current;
      const armed = commitIfArmed
        ? resolveArmedSwipeAction(
            currentOffset,
            leadingActionsRef.current,
            trailingActionsRef.current
          )
        : null;
      const anchorEl = rootRef.current;
      springBackToRest();
      if (armed && anchorEl) {
        armed.action.onTrigger(anchorEl);
      }
    },
    [springBackToRest]
  );

  const beginSwipeOnRow = useCallback(
    (side: 'leading' | 'trailing') => {
      clearSpringTimer();
      contentRef.current?.classList.remove('is-springing');
      setIsSpringing(false);
      activeSideRef.current = side;
      setActiveSide(side);
      onSwipeStartRef.current?.();
    },
    [clearSpringTimer]
  );

  // Register with global reset listeners (tab clicks, selection changes, vertical scrolls, etc.)
  useEffect(() => {
    if (!hasAny) return;
    coordinator.resetListeners.add(forceResetImmediate);
    return () => {
      coordinator.resetListeners.delete(forceResetImmediate);
      clearSpringTimer();
      if (coordinator.activeRowKey === rowKey) {
        clearCoordinatorTimer();
        const wasHorizontal = coordinator.phase === 'horizontal';
        clearCoordinatorGestureFields();
        if (wasHorizontal) {
          coordinator.phase = 'draining';
          scheduleDrainEnd();
        } else {
          coordinator.phase = 'idle';
        }
      }
    };
  }, [hasAny, rowKey, forceResetImmediate, clearSpringTimer]);

  // Hard reset whenever row config, key, or active selection changes
  useLayoutEffect(() => {
    forceResetImmediate();
  }, [rowKey, hasAny, leadingKey, trailingKey, selectionResetKey, forceResetImmediate]);

  // Two-finger trackpad wheel handler (non-passive so committed horizontal swipes prevent back-nav)
  useEffect(() => {
    if (!hasAny) return;
    const el = rootRef.current;
    if (!el) return;

    const rowHandlers: ActiveRowHandlers = {
      rowKey,
      onPullStart: beginSwipeOnRow,
      onPullMove: updatePullFromRaw,
      onPullEnd: settleAndTrigger,
      onForceReset: forceResetImmediate,
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.deltaMode !== 0) {
        return;
      }
      const dx = -e.deltaX;
      const dy = -e.deltaY;
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;

      const now = performance.now();
      if (
        coordinator.phase !== 'idle' &&
        now - coordinator.lastWheelTime > TABBED_SWIPE_SPRING.wheelSessionGapMs
      ) {
        if (coordinator.phase === 'horizontal') {
          finishHorizontalWheelGesture(true);
        }
        clearCoordinatorTimer();
        clearCoordinatorGestureFields();
        coordinator.phase = 'idle';
      }
      coordinator.lastWheelTime = now;

      if (coordinator.phase === 'vertical') {
        scheduleDrainEnd();
        coordinator.phase = 'vertical';
        return;
      }

      if (coordinator.phase === 'draining') {
        if (Math.abs(dy) > Math.abs(dx) * 1.5 && Math.abs(dy) > 4) {
          coordinator.phase = 'vertical';
          scheduleDrainEnd();
          coordinator.phase = 'vertical';
          return;
        }
        if (Math.abs(dx) >= Math.abs(dy)) {
          e.preventDefault();
        }
        scheduleDrainEnd();
        return;
      }

      if (coordinator.phase === 'idle') {
        coordinator.phase = 'undecided';
        coordinator.activeRowKey = rowKey;
        coordinator.initialSide = null;
        coordinator.accumX = 0;
        coordinator.accumY = 0;
        coordinator.rawPullX = 0;
        coordinator.peakAbsDx = 0;
        coordinator.lastNonZeroDx = 0;
        coordinator.decayCount = 0;
        coordinator.activeHandlers = rowHandlers;
      }

      if (coordinator.phase === 'undecided') {
        if (coordinator.activeRowKey !== rowKey) {
          return;
        }
        coordinator.accumX += dx;
        coordinator.accumY += dy;

        const intent = evaluateSwipeAxisIntent(
          coordinator.accumX,
          coordinator.accumY,
          leadingActionsRef.current.length > 0,
          trailingActionsRef.current.length > 0
        );

        if (intent === 'vertical') {
          coordinator.phase = 'vertical';
          clearCoordinatorGestureFields();
          clearCoordinatorTimer();
          coordinator.idleTimer = window.setTimeout(() => {
            coordinator.idleTimer = null;
            coordinator.phase = 'idle';
          }, TABBED_SWIPE_SPRING.wheelSessionGapMs);
          return;
        }

        if (intent === 'undecided') {
          clearCoordinatorTimer();
          coordinator.idleTimer = window.setTimeout(() => {
            coordinator.idleTimer = null;
            if (coordinator.phase === 'undecided') {
              clearCoordinatorGestureFields();
              coordinator.phase = 'idle';
            }
          }, TABBED_SWIPE_SPRING.wheelSessionGapMs);
          return;
        }

        // Committed horizontal swipe on this row
        coordinator.phase = 'horizontal';
        e.preventDefault();
        const side: 'leading' | 'trailing' = coordinator.accumX > 0 ? 'leading' : 'trailing';
        coordinator.initialSide = side;
        coordinator.rawPullX =
          coordinator.accumX -
          (side === 'leading' ? 1 : -1) * TABBED_SWIPE_SPRING.deadzonePx;
        coordinator.peakAbsDx = Math.abs(dx);
        coordinator.lastNonZeroDx = Math.abs(dx);
        coordinator.decayCount = 0;

        coordinator.activeHandlers?.onPullStart(side);
        coordinator.activeHandlers?.onPullMove(coordinator.rawPullX);

        clearCoordinatorTimer();
        coordinator.idleTimer = window.setTimeout(() => {
          finishHorizontalWheelGesture(true);
        }, TABBED_SWIPE_SPRING.wheelIdleEndMs);
        return;
      }

      // Locked 'horizontal' — keep driving the original active row even if cursor drifts
      e.preventDefault();
      const absDx = Math.abs(dx);
      coordinator.peakAbsDx = Math.max(coordinator.peakAbsDx, absDx);

      const initialSide = coordinator.initialSide ?? (coordinator.rawPullX >= 0 ? 'leading' : 'trailing');
      const dirSign = initialSide === 'leading' ? 1 : -1;

      if (absDx > 0.05) {
        if (
          Math.sign(dx) === dirSign &&
          coordinator.lastNonZeroDx > 0 &&
          absDx <= coordinator.lastNonZeroDx + 0.15
        ) {
          coordinator.decayCount += 1;
        } else if (Math.sign(dx) !== dirSign || absDx > coordinator.lastNonZeroDx + 1.5) {
          coordinator.decayCount = 0;
        }
        coordinator.lastNonZeroDx = absDx;
      }

      coordinator.rawPullX = clampRawPullToInitialSide(
        coordinator.rawPullX + dx,
        initialSide
      );
      coordinator.activeHandlers?.onPullMove(coordinator.rawPullX);

      if (
        coordinator.peakAbsDx >= TABBED_SWIPE_SPRING.momentumPeakMinPx &&
        coordinator.decayCount >= TABBED_SWIPE_SPRING.momentumDecaySteps &&
        absDx <= TABBED_SWIPE_SPRING.momentumTailMaxPx
      ) {
        finishHorizontalWheelGesture(true);
        return;
      }

      clearCoordinatorTimer();
      coordinator.idleTimer = window.setTimeout(() => {
        finishHorizontalWheelGesture(true);
      }, TABBED_SWIPE_SPRING.wheelIdleEndMs);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [hasAny, rowKey, beginSwipeOnRow, updatePullFromRaw, settleAndTrigger, forceResetImmediate]);

  // Touch/pen pointer drag state (mouse click-drag remains untouched for HTML5 drag-to-folder)
  const pointerStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    axis: 'undecided' | 'horizontal' | 'vertical';
    initialSide: 'leading' | 'trailing' | null;
  } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasAny || e.pointerType === 'mouse' || !e.isPrimary) return;
    if (coordinator.phase === 'horizontal' && coordinator.activeRowKey !== rowKey) {
      resetAllTabbedSwipes(false);
    }
    pointerStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      axis: 'undecided',
      initialSide: null,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = pointerStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;

    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;

    if (st.axis === 'undecided') {
      const intent = evaluateSwipeAxisIntent(
        dx,
        dy,
        leadingActionsRef.current.length > 0,
        trailingActionsRef.current.length > 0
      );
      if (intent === 'vertical') {
        st.axis = 'vertical';
        return;
      }
      if (intent === 'undecided') return;

      st.axis = 'horizontal';
      const side: 'leading' | 'trailing' = dx > 0 ? 'leading' : 'trailing';
      st.initialSide = side;
      coordinator.phase = 'horizontal';
      coordinator.activeRowKey = rowKey;
      coordinator.activeHandlers = {
        rowKey,
        onPullStart: beginSwipeOnRow,
        onPullMove: updatePullFromRaw,
        onPullEnd: settleAndTrigger,
        onForceReset: forceResetImmediate,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore unsupported pointer capture
      }
      beginSwipeOnRow(side);
      const rawPull = dx - (side === 'leading' ? 1 : -1) * TABBED_SWIPE_SPRING.deadzonePx;
      updatePullFromRaw(clampRawPullToInitialSide(rawPull, side));
      return;
    }

    if (st.axis === 'horizontal' && st.initialSide) {
      const deadzoneSigned =
        (st.initialSide === 'leading' ? 1 : -1) * TABBED_SWIPE_SPRING.deadzonePx;
      const rawPull = clampRawPullToInitialSide(dx - deadzoneSigned, st.initialSide);
      updatePullFromRaw(rawPull);
    }
  };

  const endPointerSwipe = (e: React.PointerEvent<HTMLDivElement>, commitIfArmed: boolean) => {
    const st = pointerStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    const wasHorizontal = st.axis === 'horizontal';
    pointerStateRef.current = null;
    if (!wasHorizontal) return;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    suppressClickUntilRef.current = performance.now() + 260;
    clearCoordinatorGestureFields();
    coordinator.phase = 'idle';
    settleAndTrigger(commitIfArmed);
  };

  if (!hasAny) {
    return <>{children}</>;
  }

  const renderSpringBackdrop = () => {
    if (!activeSide) return null;
    const actions = activeSide === 'leading' ? leadingActions : trailingActions;
    if (actions.length === 0) return null;

    const primaryAction =
      activeSide === 'leading' ? actions[0] : actions[actions.length - 1];
    const secondaryAction =
      actions.length > 1
        ? activeSide === 'leading'
          ? actions[1]
          : actions[0]
        : null;

    const isArmed = armedInfo?.side === activeSide;
    const isSecondaryArmed = isArmed && armedInfo?.tier === 'secondary' && secondaryAction !== null;
    const displayAction = isSecondaryArmed ? secondaryAction! : primaryAction;

    return (
      <div
        className={`tabbed-swipe-panel is-${activeSide} tone-${displayAction.tone}${isArmed ? ' is-armed' : ''}${isSecondaryArmed ? ' is-secondary' : ''}`}
        aria-hidden="true"
        data-swipe-side={activeSide}
        data-swipe-action={displayAction.id}
        data-swipe-armed={isArmed ? 'true' : 'false'}
      >
        <div className="tabbed-swipe-spring-badge">
          <Icon name={displayAction.icon} size={13} />
          <span className="tabbed-swipe-btn-label">{displayAction.label}</span>
          {secondaryAction && !isSecondaryArmed && (
            <span className="tabbed-swipe-secondary-dot" title={secondaryAction.label} />
          )}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`tabbed-swipe-reveal${activeSide ? ` is-swiping-${activeSide}` : ''}`}
      data-item-name={itemName}
      data-swipe-state={armedInfo ? `armed-${armedInfo.actionIndex}` : activeSide ? 'pulling' : 'rest'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointerSwipe(e, true)}
      onPointerCancel={(e) => endPointerSwipe(e, false)}
    >
      {renderSpringBackdrop()}
      <div
        ref={contentRef}
        className={`tabbed-swipe-content${isSpringing ? ' is-springing' : ''}`}
        onTransitionEnd={(e) => {
          if (e.target === contentRef.current && e.propertyName === 'transform' && isSpringing) {
            forceResetImmediate();
          }
        }}
        onClickCapture={(e) => {
          if (performance.now() < suppressClickUntilRef.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
};

export const TabbedSwipeRow = React.memo(TabbedSwipeRowInner);
TabbedSwipeRow.displayName = 'TabbedSwipeRow';
