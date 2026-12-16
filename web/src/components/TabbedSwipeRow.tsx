import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icons';
import {
  computeAppleMailSwipeOffset,
  evaluateSwipeAxisIntent,
  getPrimarySwipeAction,
  getSwipeTrayWidth,
  resolveFullSwipeArmed,
  resolveSwipeRelease,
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
  getBaseOffset: () => number;
  getRowWidth: () => number;
  onPullStart: (side: 'leading' | 'trailing') => void;
  onPullMove: (rawPullX: number, baseOffset: number, initialSide: 'leading' | 'trailing', rowWidth: number) => void;
  onPullEnd: () => void;
  onForceReset: () => void;
}

interface RowResetControls {
  rowKey: string;
  isOpenOrPulling: () => boolean;
  closeSmoothly: () => void;
  forceReset: () => void;
}

interface WheelGestureCoordinator {
  phase: 'idle' | 'undecided' | 'horizontal' | 'vertical' | 'draining';
  activeRowKey: string | null;
  baseOffset: number;
  initialSide: 'leading' | 'trailing' | null;
  rowWidth: number;
  lastWheelTime: number;
  accumX: number;
  accumY: number;
  rawPullX: number;
  peakAbsDx: number;
  lastNonZeroDx: number;
  decayCount: number;
  idleTimer: number | null;
  activeHandlers: ActiveRowHandlers | null;
  rowControls: Set<RowResetControls>;
}

const coordinator: WheelGestureCoordinator = {
  phase: 'idle',
  activeRowKey: null,
  baseOffset: 0,
  initialSide: null,
  rowWidth: TABBED_SWIPE_SPRING.defaultRowWidthPx,
  lastWheelTime: 0,
  accumX: 0,
  accumY: 0,
  rawPullX: 0,
  peakAbsDx: 0,
  lastNonZeroDx: 0,
  decayCount: 0,
  idleTimer: null,
  activeHandlers: null,
  rowControls: new Set(),
};

function clearCoordinatorTimer(): void {
  if (coordinator.idleTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(coordinator.idleTimer);
    coordinator.idleTimer = null;
  }
}

function clearCoordinatorGestureFields(): void {
  coordinator.activeRowKey = null;
  coordinator.baseOffset = 0;
  coordinator.initialSide = null;
  coordinator.rowWidth = TABBED_SWIPE_SPRING.defaultRowWidthPx;
  coordinator.accumX = 0;
  coordinator.accumY = 0;
  coordinator.rawPullX = 0;
  coordinator.peakAbsDx = 0;
  coordinator.lastNonZeroDx = 0;
  coordinator.decayCount = 0;
  coordinator.activeHandlers = null;
}

function closeOtherRowsSmoothly(exceptRowKey: string | null): void {
  for (const ctrl of coordinator.rowControls) {
    if (ctrl.rowKey !== exceptRowKey && ctrl.isOpenOrPulling()) {
      ctrl.closeSmoothly();
    }
  }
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

function finishHorizontalWheelGesture(): void {
  clearCoordinatorTimer();
  const handlers = coordinator.activeHandlers;
  clearCoordinatorGestureFields();
  coordinator.phase = 'draining';
  scheduleDrainEnd();
  handlers?.onPullEnd();
}

/**
 * Immediately cancels any active or open swipe across all mounted `TabbedSwipeRow`
 * instances and resets every row back to resting offset `0`.
 */
export function resetAllTabbedSwipes(preserveMomentumDrain = true): void {
  clearCoordinatorTimer();
  const active = coordinator.activeHandlers;
  clearCoordinatorGestureFields();

  if (active) {
    active.onForceReset();
  }
  for (const ctrl of coordinator.rowControls) {
    ctrl.forceReset();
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
 * Smoothly closes any open/pulling swipe rows when the sidebar scrolls vertically,
 * without clearing an active `'vertical'` or `'draining'` wheel lock.
 */
export function resetTabbedSwipesOnVerticalScroll(): void {
  if (coordinator.phase === 'vertical' || coordinator.phase === 'draining') {
    closeOtherRowsSmoothly(null);
    return;
  }
  clearCoordinatorTimer();
  clearCoordinatorGestureFields();
  closeOtherRowsSmoothly(null);

  const now = typeof performance !== 'undefined' ? performance.now() : 0;
  if (now > 0 && now - coordinator.lastWheelTime < TABBED_SWIPE_SPRING.wheelSessionGapMs) {
    coordinator.phase = 'draining';
    scheduleDrainEnd();
  } else {
    coordinator.phase = 'idle';
  }
}

/**
 * Apple Mail-style 3-stage swipe row container:
 * 1. Short nudge (< reveal threshold without brisk flick) springs smoothly closed to `0`.
 * 2. Deliberate partial swipe snaps smoothly OPEN to `±trayWidth` with clickable action buttons.
 * 3. Deep full-swipe pull expands primary tile smoothly and commits on release.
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
  const trayRef = useRef<HTMLDivElement>(null);

  const [activeSide, setActiveSide] = useState<RevealedSwipeSide>(null);
  const [fullSwipeArmedSide, setFullSwipeArmedSide] = useState<'leading' | 'trailing' | null>(null);
  const [isRestingOpen, setIsRestingOpen] = useState(false);
  const [isSpringing, setIsSpringing] = useState(false);

  const offsetRef = useRef(0);
  const activeSideRef = useRef<RevealedSwipeSide>(null);
  const fullSwipeArmedRef = useRef<'leading' | 'trailing' | null>(null);
  const velocityXRef = useRef(0);
  const lastSampleTimeRef = useRef(0);
  const lastSampleOffsetRef = useRef(0);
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

  const syncDomGeometry = useCallback((nextOffset: number) => {
    offsetRef.current = nextOffset;
    const contentEl = contentRef.current;
    if (contentEl) {
      contentEl.style.transform =
        Math.abs(nextOffset) <= 0.1 ? '' : `translate3d(${nextOffset.toFixed(2)}px, 0, 0)`;
    }
    const trayEl = trayRef.current;
    if (trayEl) {
      trayEl.style.width = `${Math.max(0, Math.abs(nextOffset)).toFixed(2)}px`;
    }
  }, []);

  const forceResetImmediate = useCallback(() => {
    clearSpringTimer();
    contentRef.current?.classList.remove('is-springing');
    trayRef.current?.classList.remove('is-springing');
    setIsSpringing(false);
    setIsRestingOpen(false);
    velocityXRef.current = 0;
    lastSampleTimeRef.current = 0;
    lastSampleOffsetRef.current = 0;
    syncDomGeometry(0);
    if (activeSideRef.current !== null) {
      activeSideRef.current = null;
      setActiveSide(null);
    }
    if (fullSwipeArmedRef.current !== null) {
      fullSwipeArmedRef.current = null;
      setFullSwipeArmedSide(null);
    }
  }, [syncDomGeometry, clearSpringTimer]);

  const animateToOffset = useCallback(
    (targetOffset: number, sideAfterSettle: RevealedSwipeSide) => {
      clearSpringTimer();
      fullSwipeArmedRef.current = null;
      setFullSwipeArmedSide(null);

      const currentOffset = offsetRef.current;
      if (Math.abs(currentOffset - targetOffset) <= 0.5) {
        if (sideAfterSettle === null) {
          forceResetImmediate();
        } else {
          syncDomGeometry(targetOffset);
          activeSideRef.current = sideAfterSettle;
          setActiveSide(sideAfterSettle);
          setIsRestingOpen(true);
          setIsSpringing(false);
        }
        return;
      }

      if (sideAfterSettle) {
        activeSideRef.current = sideAfterSettle;
        setActiveSide(sideAfterSettle);
        setIsRestingOpen(true);
      } else {
        setIsRestingOpen(false);
      }

      const contentEl = contentRef.current;
      const trayEl = trayRef.current;
      if (contentEl) {
        contentEl.classList.add('is-springing');
        void contentEl.offsetWidth;
      }
      if (trayEl) {
        trayEl.classList.add('is-springing');
        void trayEl.offsetWidth;
      }

      syncDomGeometry(targetOffset);
      setIsSpringing(true);

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const settleMs = prefersReducedMotion ? 130 : 390;

      if (typeof window !== 'undefined') {
        springCleanupTimerRef.current = window.setTimeout(() => {
          springCleanupTimerRef.current = null;
          if (sideAfterSettle === null) {
            forceResetImmediate();
          } else {
            contentRef.current?.classList.remove('is-springing');
            trayRef.current?.classList.remove('is-springing');
            setIsSpringing(false);
          }
        }, settleMs);
      }
    },
    [clearSpringTimer, forceResetImmediate, syncDomGeometry]
  );

  const springBackToRest = useCallback(() => {
    animateToOffset(0, null);
  }, [animateToOffset]);

  const updatePullFromRaw = useCallback(
    (
      rawPullX: number,
      baseOffset: number,
      initialSide: 'leading' | 'trailing',
      rowWidth: number
    ) => {
      const lead = leadingActionsRef.current;
      const trail = trailingActionsRef.current;

      const offsetX = computeAppleMailSwipeOffset(
        baseOffset,
        rawPullX,
        initialSide,
        lead.length,
        trail.length,
        rowWidth
      );

      const now = performance.now();
      if (lastSampleTimeRef.current > 0) {
        const dtSec = Math.max(0.004, Math.min(0.08, (now - lastSampleTimeRef.current) / 1000));
        const instVx = (offsetX - lastSampleOffsetRef.current) / dtSec;
        velocityXRef.current = velocityXRef.current * 0.45 + instVx * 0.55;
      }
      lastSampleTimeRef.current = now;
      lastSampleOffsetRef.current = offsetX;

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

      syncDomGeometry(offsetX);

      const nextArmed = resolveFullSwipeArmed(
        offsetX,
        fullSwipeArmedRef.current,
        lead.length,
        trail.length,
        rowWidth
      );
      if (nextArmed !== fullSwipeArmedRef.current) {
        fullSwipeArmedRef.current = nextArmed;
        setFullSwipeArmedSide(nextArmed);
      }
    },
    [syncDomGeometry]
  );

  const settleOnRelease = useCallback(() => {
    const lead = leadingActionsRef.current;
    const trail = trailingActionsRef.current;
    const outcome = resolveSwipeRelease(
      offsetRef.current,
      velocityXRef.current,
      fullSwipeArmedRef.current,
      lead.length,
      trail.length
    );

    velocityXRef.current = 0;
    lastSampleTimeRef.current = 0;

    if (outcome.kind === 'closed') {
      springBackToRest();
      return;
    }

    if (outcome.kind === 'open') {
      animateToOffset(outcome.targetOffset, outcome.side);
      return;
    }

    const anchorEl = rootRef.current;
    const primaryAction = getPrimarySwipeAction(outcome.side, lead, trail);
    springBackToRest();
    if (primaryAction && anchorEl) {
      primaryAction.onTrigger(anchorEl);
    }
  }, [animateToOffset, springBackToRest]);

  const beginSwipeOnRow = useCallback(
    (side: 'leading' | 'trailing') => {
      clearSpringTimer();
      contentRef.current?.classList.remove('is-springing');
      trayRef.current?.classList.remove('is-springing');
      setIsSpringing(false);
      setIsRestingOpen(false);
      velocityXRef.current = 0;
      lastSampleTimeRef.current = performance.now();
      lastSampleOffsetRef.current = offsetRef.current;
      activeSideRef.current = side;
      setActiveSide(side);
      onSwipeStartRef.current?.();
    },
    [clearSpringTimer]
  );

  // Sync tray width once activeSide mounts if already offset (e.g. open animation start)
  useLayoutEffect(() => {
    const trayEl = trayRef.current;
    if (trayEl && Math.abs(offsetRef.current) > 0.1) {
      trayEl.style.width = `${Math.abs(offsetRef.current).toFixed(2)}px`;
    }
  }, [activeSide]);

  // Register row controls for cross-row isolation and global resets
  useEffect(() => {
    if (!hasAny) return;
    const controls: RowResetControls = {
      rowKey,
      isOpenOrPulling: () =>
        Math.abs(offsetRef.current) > 0.5 || activeSideRef.current !== null,
      closeSmoothly: () => {
        if (Math.abs(offsetRef.current) > 0.5 || activeSideRef.current !== null) {
          springBackToRest();
        }
      },
      forceReset: forceResetImmediate,
    };
    coordinator.rowControls.add(controls);
    return () => {
      coordinator.rowControls.delete(controls);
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
  }, [hasAny, rowKey, forceResetImmediate, springBackToRest, clearSpringTimer]);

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
      getBaseOffset: () => offsetRef.current,
      getRowWidth: () => rootRef.current?.clientWidth || TABBED_SWIPE_SPRING.defaultRowWidthPx,
      onPullStart: beginSwipeOnRow,
      onPullMove: updatePullFromRaw,
      onPullEnd: settleOnRelease,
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
          finishHorizontalWheelGesture();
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
          closeOtherRowsSmoothly(null);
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
        closeOtherRowsSmoothly(rowKey);
        coordinator.phase = 'undecided';
        coordinator.activeRowKey = rowKey;
        coordinator.baseOffset = rowHandlers.getBaseOffset();
        coordinator.rowWidth = rowHandlers.getRowWidth();
        coordinator.initialSide =
          coordinator.baseOffset > 0.5
            ? 'leading'
            : coordinator.baseOffset < -0.5
              ? 'trailing'
              : null;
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
          trailingActionsRef.current.length > 0,
          coordinator.baseOffset
        );

        if (intent === 'vertical') {
          closeOtherRowsSmoothly(null);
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
        const side: 'leading' | 'trailing' =
          coordinator.initialSide ?? (coordinator.accumX >= 0 ? 'leading' : 'trailing');
        coordinator.initialSide = side;
        const deadzoneSigned =
          coordinator.accumX >= 0
            ? TABBED_SWIPE_SPRING.deadzonePx
            : -TABBED_SWIPE_SPRING.deadzonePx;
        coordinator.rawPullX = coordinator.accumX - deadzoneSigned;
        coordinator.peakAbsDx = Math.abs(dx);
        coordinator.lastNonZeroDx = Math.abs(dx);
        coordinator.decayCount = 0;

        coordinator.activeHandlers?.onPullStart(side);
        coordinator.activeHandlers?.onPullMove(
          coordinator.rawPullX,
          coordinator.baseOffset,
          side,
          coordinator.rowWidth
        );

        clearCoordinatorTimer();
        coordinator.idleTimer = window.setTimeout(() => {
          finishHorizontalWheelGesture();
        }, TABBED_SWIPE_SPRING.wheelIdleEndMs);
        return;
      }

      // Locked 'horizontal' — keep driving the original active row cleanly
      e.preventDefault();
      const absDx = Math.abs(dx);
      coordinator.peakAbsDx = Math.max(coordinator.peakAbsDx, absDx);

      const initialSide =
        coordinator.initialSide ?? (coordinator.rawPullX >= 0 ? 'leading' : 'trailing');
      const dirSign = initialSide === 'leading' ? 1 : -1;

      if (absDx > 0.05) {
        if (
          Math.sign(dx) === dirSign &&
          coordinator.lastNonZeroDx > 0 &&
          absDx <= coordinator.lastNonZeroDx + 0.12
        ) {
          coordinator.decayCount += 1;
        } else if (Math.sign(dx) !== dirSign || absDx > coordinator.lastNonZeroDx + 1.5) {
          coordinator.decayCount = 0;
        }
        coordinator.lastNonZeroDx = absDx;
      }

      coordinator.rawPullX += dx;
      // Prevent accumulating excess negative past closed 0 on an open/single-sided pull
      const s = initialSide === 'leading' ? 1 : -1;
      if ((coordinator.baseOffset + coordinator.rawPullX) * s < 0) {
        coordinator.rawPullX = -coordinator.baseOffset;
      }

      coordinator.activeHandlers?.onPullMove(
        coordinator.rawPullX,
        coordinator.baseOffset,
        initialSide,
        coordinator.rowWidth
      );

      if (
        coordinator.peakAbsDx >= TABBED_SWIPE_SPRING.momentumPeakMinPx &&
        coordinator.decayCount >= TABBED_SWIPE_SPRING.momentumDecaySteps &&
        absDx <= TABBED_SWIPE_SPRING.momentumTailMaxPx
      ) {
        finishHorizontalWheelGesture();
        return;
      }

      clearCoordinatorTimer();
      coordinator.idleTimer = window.setTimeout(() => {
        finishHorizontalWheelGesture();
      }, TABBED_SWIPE_SPRING.wheelIdleEndMs);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [hasAny, rowKey, beginSwipeOnRow, updatePullFromRaw, settleOnRelease, forceResetImmediate]);

  // Touch/pen pointer drag state (mouse click-drag remains untouched for HTML5 drag-to-folder)
  const pointerStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseOffset: number;
    rowWidth: number;
    axis: 'undecided' | 'horizontal' | 'vertical';
    initialSide: 'leading' | 'trailing' | null;
  } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!hasAny || e.pointerType === 'mouse' || !e.isPrimary) return;
    closeOtherRowsSmoothly(rowKey);
    pointerStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      baseOffset: offsetRef.current,
      rowWidth: rootRef.current?.clientWidth || TABBED_SWIPE_SPRING.defaultRowWidthPx,
      axis: 'undecided',
      initialSide:
        offsetRef.current > 0.5
          ? 'leading'
          : offsetRef.current < -0.5
            ? 'trailing'
            : null,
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
        trailingActionsRef.current.length > 0,
        st.baseOffset
      );
      if (intent === 'vertical') {
        st.axis = 'vertical';
        return;
      }
      if (intent === 'undecided') return;

      st.axis = 'horizontal';
      const side: 'leading' | 'trailing' =
        st.initialSide ?? (dx >= 0 ? 'leading' : 'trailing');
      st.initialSide = side;
      coordinator.phase = 'horizontal';
      coordinator.activeRowKey = rowKey;
      coordinator.activeHandlers = {
        rowKey,
        getBaseOffset: () => offsetRef.current,
        getRowWidth: () => rootRef.current?.clientWidth || TABBED_SWIPE_SPRING.defaultRowWidthPx,
        onPullStart: beginSwipeOnRow,
        onPullMove: updatePullFromRaw,
        onPullEnd: settleOnRelease,
        onForceReset: forceResetImmediate,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore unsupported pointer capture
      }
      beginSwipeOnRow(side);
      const deadzoneSigned =
        dx >= 0 ? TABBED_SWIPE_SPRING.deadzonePx : -TABBED_SWIPE_SPRING.deadzonePx;
      updatePullFromRaw(dx - deadzoneSigned, st.baseOffset, side, st.rowWidth);
      return;
    }

    if (st.axis === 'horizontal' && st.initialSide) {
      const deadzoneSigned =
        dx >= 0 ? TABBED_SWIPE_SPRING.deadzonePx : -TABBED_SWIPE_SPRING.deadzonePx;
      updatePullFromRaw(dx - deadzoneSigned, st.baseOffset, st.initialSide, st.rowWidth);
    }
  };

  const endPointerSwipe = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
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
    if (cancelled) {
      springBackToRest();
    } else {
      settleOnRelease();
    }
  };

  if (!hasAny) {
    return <>{children}</>;
  }

  const renderMailTray = () => {
    if (!activeSide) return null;
    const actions = activeSide === 'leading' ? leadingActions : trailingActions;
    if (actions.length === 0) return null;

    const isFullArmed = fullSwipeArmedSide === activeSide;
    const hasMultiple = actions.length > 1;
    const trayWidth = getSwipeTrayWidth(actions.length);

    return (
      <div
        className={`tabbed-swipe-panel is-${activeSide}${isFullArmed ? ' is-full-armed' : ''}`}
        role="group"
        aria-label={`${itemName} actions`}
        data-swipe-side={activeSide}
        data-swipe-full-armed={isFullArmed ? 'true' : 'false'}
      >
        <div
          ref={trayRef}
          className={`tabbed-swipe-tray${isSpringing ? ' is-springing' : ''}`}
          style={{ width: `${Math.max(0, Math.abs(offsetRef.current) || (isRestingOpen ? trayWidth : 0))}px` }}
        >
          {actions.map((btn, index) => {
            const isPrimary =
              activeSide === 'leading' ? index === 0 : index === actions.length - 1;
            const isCollapsed = hasMultiple && isFullArmed && !isPrimary;
            return (
              <button
                key={btn.id}
                type="button"
                className={`tabbed-swipe-action-btn tone-${btn.tone}${isFullArmed && isPrimary ? ' is-primary-armed' : ''}${isCollapsed ? ' is-collapsed' : ''}`}
                tabIndex={isRestingOpen && !isCollapsed ? 0 : -1}
                aria-label={`${btn.label} ${itemName}`}
                title={btn.label}
                data-swipe-action={btn.id}
                onClick={(e) => {
                  e.stopPropagation();
                  const anchorEl = rootRef.current;
                  springBackToRest();
                  if (anchorEl) {
                    btn.onTrigger(anchorEl);
                  }
                }}
              >
                <Icon name={btn.icon} size={13} />
                <span className="tabbed-swipe-btn-label">{btn.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`tabbed-swipe-reveal${activeSide ? ` is-swiping-${activeSide}` : ''}${isRestingOpen ? ' is-open' : ''}`}
      data-item-name={itemName}
      data-swipe-state={
        fullSwipeArmedSide
          ? 'full-armed'
          : isRestingOpen
            ? 'open'
            : activeSide
              ? 'pulling'
              : 'rest'
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => endPointerSwipe(e, false)}
      onPointerCancel={(e) => endPointerSwipe(e, true)}
    >
      {renderMailTray()}
      <div
        ref={contentRef}
        className={`tabbed-swipe-content${isSpringing ? ' is-springing' : ''}`}
        onTransitionEnd={(e) => {
          if (
            e.target === contentRef.current &&
            e.propertyName === 'transform' &&
            isSpringing
          ) {
            if (activeSideRef.current === null) {
              forceResetImmediate();
            } else {
              contentRef.current?.classList.remove('is-springing');
              trayRef.current?.classList.remove('is-springing');
              setIsSpringing(false);
            }
          }
        }}
        onClickCapture={(e) => {
          if (performance.now() < suppressClickUntilRef.current) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (Math.abs(offsetRef.current) > 1) {
            e.preventDefault();
            e.stopPropagation();
            springBackToRest();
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
