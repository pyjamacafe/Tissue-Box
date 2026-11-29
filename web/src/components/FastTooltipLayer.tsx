import React, { useEffect, useRef, useState } from 'react';

interface TooltipState {
  label: string;
  shortcut: string | null;
  x: number;
  y: number;
  placement: 'top' | 'bottom' | 'left' | 'right';
}

const TOOLTIP_ID = 'tb-fast-tooltip';

/**
 * Fast, accessible hover/focus tooltip layer for any element carrying `data-tooltip`
 * (and optional `data-shortcut`).
 *
 * Uses top-layer `popover="hint"` when supported (with seamless fixed-overlay fallback),
 * satisfies WCAG 1.4.13 (hoverable, persistent while hovered/focused, Escape-dismissible),
 * opens in 120ms, and switches instantaneously (0ms) when gliding between sibling buttons.
 */
export const FastTooltipLayer: React.FC = () => {
  const [tip, setTip] = useState<TooltipState | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const activeTriggerRef = useRef<HTMLElement | null>(null);
  const isOpenRef = useRef(false);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  isOpenRef.current = tip !== null;

  useEffect(() => {
    const clearTimers = () => {
      if (openTimerRef.current !== null) {
        window.clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };

    const detachAria = () => {
      const prev = activeTriggerRef.current;
      if (prev && prev.getAttribute('aria-describedby') === TOOLTIP_ID) {
        prev.removeAttribute('aria-describedby');
      }
    };

    const hideNow = () => {
      clearTimers();
      detachAria();
      activeTriggerRef.current = null;
      setTip(null);
      const el = popoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
      if (el && typeof el.hidePopover === 'function') {
        try {
          el.hidePopover();
        } catch {
          // ignore if not currently open
        }
      }
    };

    const computeTip = (trigger: HTMLElement): TooltipState | null => {
      const label = trigger.getAttribute('data-tooltip');
      if (!label) return null;
      const shortcut = trigger.getAttribute('data-shortcut');
      const rect = trigger.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return null;

      let placement: TooltipState['placement'] = 'top';
      const explicit = trigger.getAttribute('data-tooltip-edge');
      if (explicit === 'top' || explicit === 'bottom' || explicit === 'left' || explicit === 'right') {
        placement = explicit;
      } else if (trigger.closest('.dock-top')) {
        placement = 'bottom';
      } else if (trigger.closest('.dock-bottom')) {
        placement = 'top';
      } else if (trigger.closest('.dock-left')) {
        placement = 'right';
      } else if (trigger.closest('.dock-right')) {
        placement = 'left';
      } else if (rect.top < 56) {
        placement = 'bottom';
      }

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const gap = 8;

      if (placement === 'bottom') {
        return {
          label,
          shortcut,
          x: Math.max(64, Math.min(rect.left + rect.width / 2, vw - 64)),
          y: Math.min(rect.bottom + gap, vh - 36),
          placement,
        };
      }
      if (placement === 'right') {
        return {
          label,
          shortcut,
          x: Math.min(rect.right + gap, vw - 120),
          y: Math.max(24, Math.min(rect.top + rect.height / 2, vh - 24)),
          placement,
        };
      }
      if (placement === 'left') {
        return {
          label,
          shortcut,
          x: Math.max(120, rect.left - gap),
          y: Math.max(24, Math.min(rect.top + rect.height / 2, vh - 24)),
          placement,
        };
      }
      return {
        label,
        shortcut,
        x: Math.max(64, Math.min(rect.left + rect.width / 2, vw - 64)),
        y: Math.max(36, rect.top - gap),
        placement: 'top',
      };
    };

    const showFor = (trigger: HTMLElement, immediate: boolean) => {
      if ((trigger as HTMLButtonElement).disabled) return;
      clearTimers();
      const apply = () => {
        if (!trigger.isConnected) return;
        const next = computeTip(trigger);
        if (!next) return;
        detachAria();
        activeTriggerRef.current = trigger;
        if (!trigger.hasAttribute('aria-describedby')) {
          trigger.setAttribute('aria-describedby', TOOLTIP_ID);
        }
        setTip(next);
        const el = popoverRef.current as (HTMLDivElement & { showPopover?: () => void }) | null;
        if (el && typeof el.showPopover === 'function') {
          try {
            el.showPopover();
          } catch {
            // already open or unsupported
          }
        }
      };

      if (immediate) {
        apply();
      } else {
        openTimerRef.current = window.setTimeout(apply, 120);
      }
    };

    const scheduleHide = () => {
      clearTimers();
      closeTimerRef.current = window.setTimeout(hideNow, 90);
    };

    const findTrigger = (target: EventTarget | null): HTMLElement | null => {
      if (!(target instanceof Element)) return null;
      return target.closest<HTMLElement>('[data-tooltip]');
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        return;
      }
      const trigger = findTrigger(e.target);
      if (trigger) {
        if (trigger === activeTriggerRef.current && isOpenRef.current) {
          if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
          return;
        }
        showFor(trigger, isOpenRef.current);
      }
    };

    const onPointerOut = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const related = e.relatedTarget as Node | null;
      if (popoverRef.current && related && popoverRef.current.contains(related)) {
        return;
      }
      const nextTrigger = findTrigger(related);
      if (nextTrigger) return;
      if (findTrigger(e.target) || (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target))) {
        scheduleHide();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const trigger = findTrigger(e.target);
      if (trigger && trigger.matches(':focus-visible')) {
        showFor(trigger, false);
      }
    };

    const onFocusOut = () => {
      scheduleHide();
    };

    const onPointerDown = () => {
      hideNow();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpenRef.current) {
        hideNow();
      }
    };

    document.addEventListener('pointerover', onPointerOver);
    document.addEventListener('pointerout', onPointerOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);

    return () => {
      clearTimers();
      detachAria();
      document.removeEventListener('pointerover', onPointerOver);
      document.removeEventListener('pointerout', onPointerOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div
      ref={popoverRef}
      id={TOOLTIP_ID}
      role="tooltip"
      {...({ popover: 'hint' } as Record<string, string>)}
      className={`fast-tooltip placement-${tip?.placement ?? 'top'} ${tip ? 'visible' : ''}`}
      style={tip ? { left: tip.x, top: tip.y } : undefined}
    >
      {tip && (
        <>
          <span className="fast-tooltip-label">{tip.label}</span>
          {tip.shortcut && <kbd className="fast-tooltip-key">{tip.shortcut}</kbd>}
        </>
      )}
    </div>
  );
};
