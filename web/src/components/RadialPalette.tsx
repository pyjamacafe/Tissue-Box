import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import {
  colorToCss,
  CONNECTOR_ARROWHEADS,
  isSelectionTool,
  STROKE_DASH_STYLES,
  type CodableColor,
  type ConnectorArrowhead,
  type ShapeKind,
  type StrokeDashStyle,
  type Tool,
} from '../types/model';
import { isLineLikeShape } from '../engine/geometry';
import { Icon, type IconName } from './Icons';

export interface RadialPaletteProps {
  open: boolean;
  anchor: { x: number; y: number };
  onClose: () => void;
}

type RingMode =
  | { kind: 'tools' }
  | { kind: 'toolOptions'; tool: Tool }
  | { kind: 'shapeStyle' }
  | { kind: 'colors'; returnTo: Exclude<RingMode, { kind: 'colors' }> };

export const RADIAL_RING_DIAMETER = 224;
export const RADIAL_RING_RADIUS = 78;
const RADIAL_ESTIMATED_WIDTH = 236;
const RADIAL_ESTIMATED_HEIGHT = 274;

export function clampRadialCenter(
  raw: { x: number; y: number },
  viewport: { width: number; height: number },
  margin = 14
): { x: number; y: number } {
  const halfW = RADIAL_ESTIMATED_WIDTH / 2;
  const halfH = RADIAL_ESTIMATED_HEIGHT / 2;
  const maxX = Math.max(halfW + margin, viewport.width - halfW - margin);
  const maxY = Math.max(halfH + margin, viewport.height - halfH - margin);
  return {
    x: Math.min(Math.max(raw.x, halfW + margin), maxX),
    y: Math.min(Math.max(raw.y, halfH + margin), maxY),
  };
}

function slotOffset(index: number, total = 8, radius = RADIAL_RING_RADIUS): { x: number; y: number } {
  const safeTotal = Math.max(total, 1);
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / safeTotal;
  return {
    x: Math.cos(angle) * radius,
    y: Math.sin(angle) * radius,
  };
}

// Lazy probe for discrete display transitions (Firefox 129+ parses transition-behavior: allow-discrete
// without transitioning display, so we probe computed display on a temporary element).
let cachedSupportsDisplayTransition: boolean | undefined;
function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

function supportsNativePopover(el: HTMLElement | null): boolean {
  return Boolean(el && Object.hasOwn(HTMLElement.prototype, 'popover') && typeof el.showPopover === 'function');
}

const TOOL_SLOTS: { index: number; tool: Tool; icon: IconName; title: string }[] = [
  { index: 0, tool: 'pen', icon: 'pen', title: 'Pen' },
  { index: 1, tool: 'sharpie', icon: 'sharpie', title: 'Sharpie' },
  { index: 2, tool: 'shape', icon: 'shape', title: 'Shapes' },
  { index: 3, tool: 'text', icon: 'text', title: 'Text' },
  { index: 4, tool: 'fill', icon: 'fill', title: 'Fill' },
  { index: 5, tool: 'select', icon: 'select', title: 'Select' },
  { index: 6, tool: 'eraser', icon: 'eraser', title: 'Eraser' },
];

const SHAPE_OPTIONS: { kind: ShapeKind; label: string; icon: IconName }[] = [
  { kind: 'rectangle', label: 'Rectangle', icon: 'rectShape' },
  { kind: 'ellipse', label: 'Ellipse', icon: 'ellipseShape' },
  { kind: 'triangle', label: 'Triangle', icon: 'triangleShape' },
  { kind: 'diamond', label: 'Diamond', icon: 'diamondShape' },
  { kind: 'line', label: 'Line', icon: 'lineShape' },
  { kind: 'arrow', label: 'Arrow', icon: 'arrowShape' },
];

const ARROWHEAD_META: Record<ConnectorArrowhead, { label: string; icon: IconName }> = {
  none: { label: 'None', icon: 'capNone' },
  arrow: { label: 'Arrow', icon: 'capArrow' },
  filledArrow: { label: 'Filled Arrow', icon: 'capFilledArrow' },
  dot: { label: 'Dot', icon: 'capDot' },
  diamond: { label: 'Diamond', icon: 'capDiamond' },
};

const DASH_META: Record<StrokeDashStyle, { label: string; icon: IconName }> = {
  solid: { label: 'Solid', icon: 'dashSolid' },
  dashed: { label: 'Dashed', icon: 'dashDashed' },
  dotted: { label: 'Dotted', icon: 'dashDotted' },
};

const TEXT_SIZE_LABELS = ['S', 'M', 'L', 'XL'];
const ERASER_SIZES = [10, 20, 30, 40, 60];

function backLabel(mode: Exclude<RingMode, { kind: 'colors' }>): string {
  if (mode.kind === 'tools') return 'Tools';
  if (mode.kind === 'shapeStyle') return 'Style';
  switch (mode.tool) {
    case 'pen':
      return 'Pen';
    case 'sharpie':
      return 'Sharpie';
    case 'fill':
      return 'Fill';
    case 'shape':
      return 'Shapes';
    case 'text':
      return 'Text';
    case 'eraser':
      return 'Eraser';
    case 'pointer':
      return 'Pointer';
    case 'select':
      return 'Lasso';
  }
}

export const RadialPalette: React.FC<RadialPaletteProps> = ({ open, anchor, onClose }) => {
  const state = useDrawingState();
  const popoverId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [ringMode, setRingMode] = useState<RingMode>({ kind: 'tools' });
  const [fallbackOpen, setFallbackOpen] = useState(false);

  const closePopoverAnimated = useCallback(async (el: HTMLDivElement) => {
    if (!supportsNativePopover(el)) {
      setFallbackOpen(false);
      return;
    }
    if (!el.matches(':popover-open')) return;
    if (!supportsTopLayerExit()) {
      el.setAttribute('data-closing', '');
      const animations = typeof el.getAnimations === 'function' ? el.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => window.setTimeout(r, 400)),
        ]);
      }
      if (!el.hasAttribute('data-closing')) return;
      el.removeAttribute('data-closing');
    }
    if (el.matches(':popover-open')) {
      try {
        el.hidePopover();
      } catch {
        // already closed
      }
    }
  }, []);

  const requestDismiss = useCallback(() => {
    const el = popoverRef.current;
    if (el && supportsNativePopover(el) && el.matches(':popover-open')) {
      void closePopoverAnimated(el).then(() => onClose());
    } else {
      setFallbackOpen(false);
      onClose();
    }
  }, [closePopoverAnimated, onClose]);

  // Sync React `open` prop with the native Popover top-layer element
  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (open) {
      setRingMode({ kind: 'tools' });
      el.removeAttribute('data-closing');
      if (supportsNativePopover(el)) {
        if (!el.matches(':popover-open')) {
          try {
            el.showPopover();
          } catch {
            setFallbackOpen(true);
          }
        }
      } else {
        setFallbackOpen(true);
      }
      requestAnimationFrame(() => {
        const firstBtn = el.querySelector<HTMLButtonElement>('button:not(:disabled)');
        firstBtn?.focus({ preventScroll: true });
      });
    } else {
      void closePopoverAnimated(el);
    }
  }, [open, anchor.x, anchor.y, closePopoverAnimated]);

  // Sync native light-dismiss (outside click / Escape) back to React state
  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const onToggle = (evt: Event) => {
      const toggleEvt = evt as ToggleEvent;
      if (toggleEvt.newState === 'closed') {
        el.removeAttribute('data-closing');
        onClose();
      }
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [onClose]);

  // Fallback outside click / Escape when native Popover API is unavailable
  useEffect(() => {
    if (!fallbackOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setFallbackOpen(false);
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFallbackOpen(false);
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fallbackOpen, onClose]);

  const viewport =
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1024, height: 768 };
  const clamped = clampRadialCenter(anchor, viewport);

  const activeToolColor: CodableColor = (() => {
    switch (state.currentTool) {
      case 'pen':
        return drawingStore.activePenColor;
      case 'sharpie':
        return drawingStore.activeSharpieColor;
      case 'fill':
        return drawingStore.activeFillColor;
      case 'shape':
        return drawingStore.activeShapeColor;
      case 'text':
        return drawingStore.activeTextColor;
      default:
        return drawingStore.activePenColor;
    }
  })();

  const activeToolPresets: CodableColor[] = (() => {
    switch (state.currentTool) {
      case 'pen':
        return drawingStore.penPresets;
      case 'sharpie':
        return drawingStore.sharpiePresets;
      case 'fill':
        return drawingStore.fillPresets;
      case 'shape':
        return drawingStore.shapePresets;
      case 'text':
        return drawingStore.textPresets;
      default:
        return drawingStore.penPresets;
    }
  })();

  const activePresetIndex: number = (() => {
    switch (state.currentTool) {
      case 'pen':
        return state.penPresetIndex;
      case 'sharpie':
        return state.sharpiePresetIndex;
      case 'fill':
        return state.fillPresetIndex;
      case 'shape':
        return state.shapePresetIndex;
      case 'text':
        return state.textPresetIndex;
      default:
        return state.penPresetIndex;
    }
  })();

  const selectPreset = (idx: number) => {
    if (isSelectionTool(state.currentTool) && drawingStore.hasSelection) {
      const presets = drawingStore.penPresets;
      if (presets[idx]) {
        drawingStore.recolorSelected(presets[idx], idx);
      }
      return;
    }
    switch (state.currentTool) {
      case 'pen':
        drawingStore.selectPenPreset(idx);
        break;
      case 'sharpie':
        drawingStore.selectSharpiePreset(idx);
        break;
      case 'fill':
        drawingStore.selectFillPreset(idx);
        break;
      case 'shape':
        drawingStore.selectShapePreset(idx);
        break;
      case 'text':
        drawingStore.selectTextPreset(idx);
        break;
      default:
        drawingStore.selectPenPreset(idx);
        break;
    }
  };

  const handleToolTap = (tool: Tool) => {
    if (state.currentTool === tool) {
      setRingMode({ kind: 'toolOptions', tool });
    } else {
      drawingStore.selectTool(tool);
    }
  };

  const renderColorTriggerSlot = (
    index: number,
    total: number,
    returnTo: Exclude<RingMode, { kind: 'colors' }>,
    tooltip: string
  ) => {
    const pos = slotOffset(index, total);
    return (
      <button
        key="color-trigger"
        type="button"
        className="radial-slot radial-color-trigger"
        style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
        data-tooltip={tooltip}
        aria-label={tooltip}
        onClick={() => setRingMode({ kind: 'colors', returnTo })}
      >
        <span className="radial-color-rainbow">
          <span
            className="radial-color-core"
            style={{ backgroundColor: colorToCss(activeToolColor) }}
          />
        </span>
      </button>
    );
  };

  const renderIconSlot = (opts: {
    key: string;
    index: number;
    total: number;
    icon: IconName;
    title: string;
    active?: boolean;
    enabled?: boolean;
    destructive?: boolean;
    flipX?: boolean;
    onClick: () => void;
  }) => {
    const pos = slotOffset(opts.index, opts.total);
    const enabled = opts.enabled ?? true;
    return (
      <button
        key={opts.key}
        type="button"
        disabled={!enabled}
        className={`radial-slot ${opts.active ? 'active' : ''} ${
          opts.destructive ? 'destructive' : ''
        }`}
        style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
        data-tooltip={opts.title}
        aria-label={opts.title}
        onClick={opts.onClick}
      >
        <span
          style={opts.flipX ? { display: 'inline-flex', transform: 'scaleX(-1)' } : undefined}
        >
          <Icon name={opts.icon} size={17} />
        </span>
      </button>
    );
  };

  const renderCenterBackHub = (label: string, onBack: () => void) => (
    <button
      type="button"
      className="radial-center-hub radial-center-back"
      data-tooltip={`Back to ${label}`}
      aria-label={`Back to ${label}`}
      onClick={onBack}
    >
      <Icon name="chevronLeft" size={14} />
      <span>{label}</span>
    </button>
  );

  const renderRingContent = () => {
    if (ringMode.kind === 'tools') {
      return (
        <>
          {TOOL_SLOTS.map((item) => {
            const isSelected = state.currentTool === item.tool;
            const pos = slotOffset(item.index, 8);
            const tip = isSelected ? `${item.title} (tap again for options)` : item.title;
            return (
              <button
                key={item.tool}
                type="button"
                className={`radial-slot ${isSelected ? 'active' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={tip}
                aria-label={tip}
                aria-pressed={isSelected}
                onClick={() => handleToolTap(item.tool)}
              >
                <Icon name={item.icon} size={17} />
                {isSelected && <span className="radial-more-dot" aria-hidden="true" />}
              </button>
            );
          })}

          {renderColorTriggerSlot(
            7,
            8,
            { kind: 'tools' },
            isSelectionTool(state.currentTool) && drawingStore.hasSelection ? 'Recolor Selection' : 'Colors'
          )}

          <button
            type="button"
            className="radial-center-hub radial-center-close"
            data-tooltip="Dismiss Palette"
            aria-label="Dismiss Palette"
            onClick={requestDismiss}
          >
            <Icon name="close" size={15} />
          </button>
        </>
      );
    }

    if (ringMode.kind === 'colors') {
      const presets = activeToolPresets.slice(0, 8);
      return (
        <>
          {presets.map((c, idx) => {
            const isSelected = !isSelectionTool(state.currentTool) && activePresetIndex === idx;
            const pos = slotOffset(idx, Math.max(presets.length, 1));
            return (
              <button
                key={idx}
                type="button"
                className={`radial-slot radial-swatch-slot ${isSelected ? 'selected' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Color ${idx + 1}`}
                aria-label={`Color ${idx + 1}`}
                onClick={() => {
                  selectPreset(idx);
                  setRingMode(ringMode.returnTo);
                }}
              >
                <span
                  className="radial-swatch-dot"
                  style={{ backgroundColor: colorToCss(c) }}
                />
              </button>
            );
          })}

          {renderCenterBackHub(backLabel(ringMode.returnTo), () => setRingMode(ringMode.returnTo))}
        </>
      );
    }

    if (ringMode.kind === 'shapeStyle') {
      if (isLineLikeShape(state.shapeSettings.kind)) {
        const startCap = state.shapeSettings.startArrowhead ?? 'none';
        const endCap = state.shapeSettings.endArrowhead ?? 'arrow';
        const dash = state.shapeSettings.strokeDash ?? 'solid';
        const nextStart =
          CONNECTOR_ARROWHEADS[
            (CONNECTOR_ARROWHEADS.indexOf(startCap) + 1) % CONNECTOR_ARROWHEADS.length
          ];
        const nextEnd =
          CONNECTOR_ARROWHEADS[
            (CONNECTOR_ARROWHEADS.indexOf(endCap) + 1) % CONNECTOR_ARROWHEADS.length
          ];
        const nextDash =
          STROKE_DASH_STYLES[(STROKE_DASH_STYLES.indexOf(dash) + 1) % STROKE_DASH_STYLES.length];
        const currentW = state.shapeSettings.lineWidth;
        const widthPos = slotOffset(7, 8);

        return (
          <>
            {(
              [
                { style: 'straight', label: 'Straight Connector', icon: 'connectorStraight' },
                { style: 'curved', label: 'Curved Connector', icon: 'connectorCurved' },
                { style: 'elbow', label: 'Elbow Connector', icon: 'connectorElbow' },
              ] as const
            ).map((opt, idx) =>
              renderIconSlot({
                key: opt.style,
                index: idx,
                total: 8,
                icon: opt.icon,
                title: opt.label,
                active: (state.shapeSettings.connectorStyle ?? 'straight') === opt.style,
                onClick: () => drawingStore.setShapeSettings({ connectorStyle: opt.style }),
              })
            )}

            {renderIconSlot({
              key: 'startCap',
              index: 3,
              total: 8,
              icon: ARROWHEAD_META[startCap].icon,
              title: `Start Cap: ${ARROWHEAD_META[startCap].label} (tap to cycle)`,
              active: startCap !== 'none',
              flipX: true,
              onClick: () => drawingStore.setShapeSettings({ startArrowhead: nextStart }),
            })}

            {renderIconSlot({
              key: 'swapCaps',
              index: 4,
              total: 8,
              icon: 'swapDirection',
              title: 'Swap Start & End Caps',
              onClick: () =>
                drawingStore.setShapeSettings({
                  startArrowhead: endCap,
                  endArrowhead: startCap,
                }),
            })}

            {renderIconSlot({
              key: 'endCap',
              index: 5,
              total: 8,
              icon: ARROWHEAD_META[endCap].icon,
              title: `End Cap: ${ARROWHEAD_META[endCap].label} (tap to cycle)`,
              active: endCap !== 'none',
              onClick: () => drawingStore.setShapeSettings({ endArrowhead: nextEnd }),
            })}

            {renderIconSlot({
              key: 'dash',
              index: 6,
              total: 8,
              icon: DASH_META[dash].icon,
              title: `Line Style: ${DASH_META[dash].label} (tap to cycle)`,
              active: dash !== 'solid',
              onClick: () => drawingStore.setShapeSettings({ strokeDash: nextDash }),
            })}

            <button
              type="button"
              className="radial-slot"
              style={{ transform: `translate(${widthPos.x}px, ${widthPos.y}px)` }}
              data-tooltip={`Stroke Width: ${currentW} pt (tap to cycle)`}
              aria-label={`Stroke Width ${currentW} pt`}
              onClick={() => {
                const opts = state.shapeSettings.widthOptions;
                const idx = opts.findIndex((w) => Math.abs(w - currentW) < 0.01);
                const next = opts[(idx + 1) % opts.length] ?? opts[0];
                drawingStore.setShapeSettings({ lineWidth: next });
              }}
            >
              <span
                className="radial-width-dot"
                style={{
                  width: Math.min(20, 5 + currentW * 3.5),
                  height: Math.min(20, 5 + currentW * 3.5),
                }}
              />
            </button>

            {renderCenterBackHub('Shapes', () =>
              setRingMode({ kind: 'toolOptions', tool: 'shape' })
            )}
          </>
        );
      }

      const widths = state.shapeSettings.widthOptions;
      const total = widths.length + 2;
      return (
        <>
          {widths.map((w, idx) => {
            const isSelected = Math.abs(state.shapeSettings.lineWidth - w) < 0.01;
            const pos = slotOffset(idx, total);
            const dotSize = Math.min(22, 5 + w * 3.5);
            return (
              <button
                key={w}
                type="button"
                className={`radial-slot ${isSelected ? 'active' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Stroke Width ${w} pt`}
                aria-label={`Stroke Width ${w} pt`}
                onClick={() => drawingStore.setShapeSettings({ lineWidth: w })}
              >
                <span
                  className="radial-width-dot"
                  style={{ width: dotSize, height: dotSize }}
                />
              </button>
            );
          })}

          {renderIconSlot({
            key: 'shapeFill',
            index: widths.length,
            total,
            icon: state.shapeSettings.isFilled ? 'shapeFillOn' : 'shapeFillOff',
            title: state.shapeSettings.isFilled
              ? 'Filled Shape (tap for Outline)'
              : 'Outline Only (tap for Fill)',
            active: state.shapeSettings.isFilled,
            onClick: () =>
              drawingStore.setShapeSettings({ isFilled: !state.shapeSettings.isFilled }),
          })}

          {renderColorTriggerSlot(widths.length + 1, total, { kind: 'shapeStyle' }, 'Colors')}

          {renderCenterBackHub('Shapes', () =>
            setRingMode({ kind: 'toolOptions', tool: 'shape' })
          )}
        </>
      );
    }

    // Tool-specific radial options rings
    const tool = ringMode.tool;

    if (tool === 'pen' || tool === 'sharpie') {
      const widths =
        tool === 'pen' ? state.penSettings.widthOptions : state.sharpieSettings.widthOptions;
      const currentW =
        tool === 'pen' ? state.penSettings.thickness : state.sharpieSettings.thickness;
      const total = widths.length + 1;

      return (
        <>
          {widths.map((w, idx) => {
            const isSelected = Math.abs(currentW - w) < 0.01;
            const pos = slotOffset(idx, total);
            const dotSize = Math.min(22, 5 + w * 3.5);
            return (
              <button
                key={w}
                type="button"
                className={`radial-slot ${isSelected ? 'active' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Width ${w} pt`}
                aria-label={`Width ${w} pt`}
                onClick={() =>
                  tool === 'pen'
                    ? drawingStore.setPenThickness(w)
                    : drawingStore.setSharpieThickness(w)
                }
              >
                <span
                  className="radial-width-dot"
                  style={{ width: dotSize, height: dotSize }}
                />
              </button>
            );
          })}

          {renderColorTriggerSlot(widths.length, total, { kind: 'toolOptions', tool }, 'Colors')}
          {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
        </>
      );
    }

    if (tool === 'fill') {
      const opacities = state.fillSettings.opacityOptions;
      const total = opacities.length + 3;
      const fillGapLabel =
        state.fillSettings.gapTolerance < 1.0
          ? 'Strict'
          : state.fillSettings.gapTolerance < 4.0
          ? 'Auto'
          : 'Wide';
      const fillGapIcon: IconName =
        state.fillSettings.gapTolerance < 1.0
          ? 'lock'
          : state.fillSettings.gapTolerance < 4.0
          ? 'wand'
          : 'arrowsH';
      const isBlend = state.fillSettings.overlapMode === 'blend';

      return (
        <>
          {opacities.map((op, idx) => {
            const isSelected = Math.abs(state.fillSettings.opacity - op) < 0.02;
            const pct = Math.round(op * 100);
            const pos = slotOffset(idx, total);
            return (
              <button
                key={op}
                type="button"
                className={`radial-slot radial-opacity-slot ${isSelected ? 'selected' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Opacity ${pct}%`}
                aria-label={`Opacity ${pct}%`}
                onClick={() => drawingStore.setFillSettings({ opacity: op })}
              >
                <span
                  className="radial-opacity-disc"
                  style={{
                    backgroundColor: colorToCss(drawingStore.activeFillColor, op),
                    color: op > 0.55 ? '#fff' : 'var(--text)',
                  }}
                >
                  {pct}
                </span>
              </button>
            );
          })}

          {renderIconSlot({
            key: 'fillGap',
            index: opacities.length,
            total,
            icon: fillGapIcon,
            title: `Gap Closing: ${fillGapLabel} (tap to cycle)`,
            active: state.fillSettings.gapTolerance >= 4.0,
            onClick: () => drawingStore.cycleFillGapTolerance(),
          })}

          {renderIconSlot({
            key: 'fillOverlap',
            index: opacities.length + 1,
            total,
            icon: isBlend ? 'blend' : 'replace',
            title: isBlend ? 'Blend Mode (tap for Replace)' : 'Replace Mode (tap for Blend)',
            active: isBlend,
            onClick: () => drawingStore.toggleFillOverlapMode(),
          })}

          {renderColorTriggerSlot(
            opacities.length + 2,
            total,
            { kind: 'toolOptions', tool: 'fill' },
            'Colors'
          )}

          {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
        </>
      );
    }

    if (tool === 'shape') {
      const total = SHAPE_OPTIONS.length + 2;
      return (
        <>
          {SHAPE_OPTIONS.map((opt, idx) =>
            renderIconSlot({
              key: opt.kind,
              index: idx,
              total,
              icon: opt.icon,
              title: opt.label,
              active: state.shapeSettings.kind === opt.kind,
              onClick: () => drawingStore.setShapeKind(opt.kind),
            })
          )}

          {renderIconSlot({
            key: 'shapeStyle',
            index: SHAPE_OPTIONS.length,
            total,
            icon: 'sliders',
            title: isLineLikeShape(state.shapeSettings.kind)
              ? 'Connector Style & Caps'
              : 'Stroke Width & Fill',
            onClick: () => setRingMode({ kind: 'shapeStyle' }),
          })}

          {renderColorTriggerSlot(
            SHAPE_OPTIONS.length + 1,
            total,
            { kind: 'toolOptions', tool: 'shape' },
            'Colors'
          )}

          {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
        </>
      );
    }

    if (tool === 'text') {
      const sizes = state.textSettings.sizeOptions.slice(0, 4);
      return (
        <>
          {sizes.map((sz, idx) => {
            const isSelected = Math.abs(drawingStore.activeTextFontSize - sz) < 0.5;
            const pos = slotOffset(idx, 8);
            return (
              <button
                key={sz}
                type="button"
                className={`radial-slot radial-text-size-slot ${isSelected ? 'active' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Font Size ${sz} pt`}
                aria-label={`Font Size ${sz} pt`}
                onClick={() => drawingStore.setTextFontSize(sz)}
              >
                {TEXT_SIZE_LABELS[idx] ?? sz}
              </button>
            );
          })}

          {renderIconSlot({
            key: 'bold',
            index: 4,
            total: 8,
            icon: 'bold',
            title: 'Bold',
            active:
              drawingStore.activeTextIsBold &&
              state.editingTextSelection.end === state.editingTextSelection.start,
            onClick: () => drawingStore.toggleTextBold(),
          })}

          {renderIconSlot({
            key: 'italic',
            index: 5,
            total: 8,
            icon: 'italic',
            title: 'Italic',
            onClick: () => drawingStore.applyTextMarkdownFormat('*', '*'),
          })}

          {renderIconSlot({
            key: 'underline',
            index: 6,
            total: 8,
            icon: 'underline',
            title: 'Underline',
            onClick: () => drawingStore.applyTextMarkdownFormat('<u>', '</u>'),
          })}

          {renderColorTriggerSlot(7, 8, { kind: 'toolOptions', tool: 'text' }, 'Text Colors')}
          {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
        </>
      );
    }

    if (tool === 'eraser') {
      const eraseTargetIcon: IconName =
        state.eraserSettings.eraseTarget === 'all'
          ? 'layers'
          : state.eraserSettings.eraseTarget === 'pen'
          ? 'pen'
          : state.eraserSettings.eraseTarget === 'sharpie'
          ? 'sharpie'
          : 'fill';

      return (
        <>
          {renderIconSlot({
            key: 'partial',
            index: 0,
            total: 8,
            icon: 'circleDotted',
            title: 'Partial Erase',
            active: state.eraserSettings.mode === 'partial',
            onClick: () => drawingStore.setEraserMode('partial'),
          })}

          {renderIconSlot({
            key: 'full',
            index: 1,
            total: 8,
            icon: 'circleFull',
            title: 'Full Stroke Erase',
            active: state.eraserSettings.mode === 'full',
            onClick: () => drawingStore.setEraserMode('full'),
          })}

          {renderIconSlot({
            key: 'target',
            index: 2,
            total: 8,
            icon: eraseTargetIcon,
            title: `Erase Target: ${state.eraserSettings.eraseTarget} (tap to cycle)`,
            active: state.eraserSettings.eraseTarget !== 'all',
            onClick: () => drawingStore.cycleEraseTarget(),
          })}

          {ERASER_SIZES.map((s, idx) => {
            const isSelected = Math.abs(Math.round(state.eraserSettings.size) - s) <= 5;
            const pos = slotOffset(3 + idx, 8);
            const dotSize = Math.min(24, s * 0.32 + 6);
            return (
              <button
                key={s}
                type="button"
                className={`radial-slot ${isSelected ? 'active' : ''}`}
                style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}
                data-tooltip={`Eraser Size ${s}`}
                aria-label={`Eraser Size ${s}`}
                onClick={() => drawingStore.setEraserSettings({ size: s })}
              >
                <span
                  className="radial-width-dot"
                  style={{ width: dotSize, height: dotSize }}
                />
              </button>
            );
          })}

          {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
        </>
      );
    }

    // Select options ring (8 radial slots)
    const hasSelection = drawingStore.hasSelection;
    const canRecolor =
      state.selectedStrokeIds.length > 0 ||
      state.selectedFillIds.length > 0 ||
      state.selectedShapeIds.length > 0 ||
      state.selectedTextIds.length > 0;

    return (
      <>
        {renderIconSlot({
          key: 'copy',
          index: 0,
          total: 8,
          icon: 'copy',
          title: 'Copy Selection',
          enabled: hasSelection,
          onClick: () => drawingStore.copySelected(),
        })}

        {renderIconSlot({
          key: 'paste',
          index: 1,
          total: 8,
          icon: 'paste',
          title: 'Paste',
          enabled: true,
          onClick: () => {
            drawingStore.pasteInternal();
            requestDismiss();
          },
        })}

        {renderIconSlot({
          key: 'duplicate',
          index: 2,
          total: 8,
          icon: 'duplicate',
          title: 'Duplicate Selection',
          enabled: hasSelection,
          onClick: () => drawingStore.duplicateSelected(),
        })}

        {renderIconSlot({
          key: 'enlarge',
          index: 3,
          total: 8,
          icon: 'zoomIn',
          title: 'Enlarge Selection (+15%)',
          enabled: hasSelection,
          onClick: () => drawingStore.transformSelected(1.15, 0),
        })}

        {renderIconSlot({
          key: 'delete',
          index: 4,
          total: 8,
          icon: 'trash',
          title: 'Delete Selection',
          enabled: hasSelection,
          destructive: true,
          onClick: () => {
            drawingStore.deleteSelected();
            requestDismiss();
          },
        })}

        {renderIconSlot({
          key: 'shrink',
          index: 5,
          total: 8,
          icon: 'zoomOut',
          title: 'Shrink Selection (-15%)',
          enabled: hasSelection,
          onClick: () => drawingStore.transformSelected(0.85, 0),
        })}

        {renderIconSlot({
          key: 'rotate',
          index: 6,
          total: 8,
          icon: 'rotateCw',
          title: 'Rotate +15°',
          enabled: hasSelection,
          onClick: () => drawingStore.transformSelected(1.0, Math.PI / 12),
        })}

        {renderIconSlot({
          key: 'recolor',
          index: 7,
          total: 8,
          icon: 'palette',
          title: 'Recolor Selection',
          enabled: canRecolor,
          onClick: () =>
            setRingMode({
              kind: 'colors',
              returnTo: { kind: 'toolOptions', tool: 'select' },
            }),
        })}

        {renderCenterBackHub('Tools', () => setRingMode({ kind: 'tools' }))}
      </>
    );
  };

  return (
    <div
      ref={popoverRef}
      id={popoverId}
      {...({ popover: 'auto' } as Record<string, string>)}
      className={`radial-palette-popover ${fallbackOpen ? 'radial-fallback-open' : ''}`}
      style={{ left: `${clamped.x}px`, top: `${clamped.y}px` }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="radial-palette-stack"
        {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}
        aria-label="Radial Tool Palette"
      >
        <div className="radial-ring">
          <div className="radial-donut-backdrop" aria-hidden="true" />
          <div className="radial-donut-rim outer" aria-hidden="true" />
          <div className="radial-donut-rim inner" aria-hidden="true" />
          {renderRingContent()}
        </div>

        <div className="glass-capsule radial-undo-capsule">
          <button
            type="button"
            className="radial-undo-btn"
            disabled={!state.canUndo}
            data-tooltip="Undo"
            aria-label="Undo"
            onClick={() => drawingStore.undo()}
          >
            <Icon name="undo" size={14} />
          </button>
          <div className="pill-divider short" />
          <button
            type="button"
            className="radial-undo-btn"
            disabled={!state.canRedo}
            data-tooltip="Redo"
            aria-label="Redo"
            onClick={() => drawingStore.redo()}
          >
            <Icon name="redo" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
};
