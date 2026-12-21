import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { drawingStore, shallowEqual, useDrawingSelector } from '../store/drawingStore';
import {
  colorToCss,
  colorToHex,
  CONNECTOR_ARROWHEADS,
  CUSTOM_COLOR_PRESET_INDEX,
  hexToColor,
  isSelectionTool,
  STROKE_DASH_STYLES,
  type CodableColor,
  type ConnectorArrowhead,
  type ShapeKind,
  type StrokeDashStyle,
  type Tool,
  type ToolbarItemID,
} from '../types/model';
import { isLineLikeShape } from '../engine/geometry';
import { Icon, type IconName } from './Icons';

export interface RadialPaletteProps {
  open: boolean;
  anchor: { x: number; y: number };
  /** True when opened via right-click press-and-hold (marking-menu flick mode). */
  flickGesture?: boolean;
  onOpenScenes?: () => void;
  onClose: () => void;
}

type OuterRingMode =
  | { kind: 'toolOptions'; showSelectionActions?: boolean }
  | { kind: 'shapeStyle' }
  | { kind: 'colors'; returnTo: Exclude<OuterRingMode, { kind: 'colors' }> };

export const RADIAL_RING_DIAMETER = 172;
export const RADIAL_RING_RADIUS = 62;
export const RADIAL_INNER_RADIUS = 38;
export const RADIAL_OUTER_RADIUS = 86;
export const RADIAL_SUBMENU_RING_DIAMETER = 296;
export const RADIAL_SUBMENU_RING_RADIUS = 120;
export const RADIAL_SUBMENU_INNER_RADIUS = 92;
export const RADIAL_SUBMENU_OUTER_RADIUS = 148;
export const RADIAL_SHELL_SIZE = 352;
export const RADIAL_CENTER = RADIAL_SHELL_SIZE / 2;
export const RADIAL_FLICK_DEADZONE = 36;
/** Fixed 10:30 clock position (-135 deg) for Colors / Recolor / Eyedropper muscle memory. */
export const RADIAL_COLOR_SLOT_ANGLE = (-3 * Math.PI) / 4;

export interface ConcentricRadialHit {
  ring: 'inner' | 'outer';
  index: number;
}

export interface RadialSector {
  startAngle: number;
  endAngle: number;
  midAngle: number;
  x: number;
  y: number;
}

export function clampRadialCenter(
  raw: { x: number; y: number },
  viewport: { width: number; height: number },
  margin = 14
): { x: number; y: number } {
  const half = RADIAL_SHELL_SIZE / 2;
  const maxX = Math.max(half + margin, viewport.width - half - margin);
  const maxY = Math.max(half + margin, viewport.height - half - margin);
  return {
    x: Math.min(Math.max(raw.x, half + margin), maxX),
    y: Math.min(Math.max(raw.y, half + margin), maxY),
  };
}

/**
 * Computes angular sectors for `count` slots around the donut.
 * When `pinLastToColorSlot` is true, the last slot is anchored at 10:30 (-135 deg)
 * spanning 45 deg, and the remaining slots divide the other 315 deg evenly.
 */
export function computeRadialSectors(
  count: number,
  pinLastToColorSlot = false,
  radius = RADIAL_RING_RADIUS
): RadialSector[] {
  const safeCount = Math.max(count, 1);
  const sectors: RadialSector[] = [];

  if (pinLastToColorSlot && safeCount >= 2) {
    const pinnedHalf = Math.PI / 8; // 22.5 deg (45 deg total wedge)
    const startBase = RADIAL_COLOR_SLOT_ANGLE + pinnedHalf; // -112.5 deg
    const span = 2 * Math.PI - 2 * pinnedHalf; // 315 deg
    const otherCount = safeCount - 1;
    const step = span / otherCount;

    for (let i = 0; i < otherCount; i++) {
      const startAngle = startBase + i * step;
      const endAngle = startAngle + step;
      const midAngle = (startAngle + endAngle) / 2;
      sectors.push({
        startAngle,
        endAngle,
        midAngle,
        x: Math.cos(midAngle) * radius,
        y: Math.sin(midAngle) * radius,
      });
    }

    const colorStart = RADIAL_COLOR_SLOT_ANGLE - pinnedHalf;
    const colorEnd = RADIAL_COLOR_SLOT_ANGLE + pinnedHalf;
    sectors.push({
      startAngle: colorStart,
      endAngle: colorEnd,
      midAngle: RADIAL_COLOR_SLOT_ANGLE,
      x: Math.cos(RADIAL_COLOR_SLOT_ANGLE) * radius,
      y: Math.sin(RADIAL_COLOR_SLOT_ANGLE) * radius,
    });
    return sectors;
  }

  const step = (2 * Math.PI) / safeCount;
  const startBase = -Math.PI / 2 - step / 2;
  for (let i = 0; i < safeCount; i++) {
    const startAngle = startBase + i * step;
    const endAngle = startAngle + step;
    const midAngle = (startAngle + endAngle) / 2;
    sectors.push({
      startAngle,
      endAngle,
      midAngle,
      x: Math.cos(midAngle) * radius,
      y: Math.sin(midAngle) * radius,
    });
  }
  return sectors;
}

function normalizeAngleDiff(angle: number, start: number): number {
  let diff = (angle - start) % (2 * Math.PI);
  if (diff < 0) diff += 2 * Math.PI;
  return diff;
}

/**
 * Returns the sector index matching a pointer offset `(dx, dy)` from the ring center,
 * or `-1` if inside the center dead-zone. Supports infinite outer radius for flicks.
 */
export function hitTestRadialSector(
  dx: number,
  dy: number,
  sectors: RadialSector[],
  minRadius = RADIAL_FLICK_DEADZONE
): number {
  const dist = Math.hypot(dx, dy);
  if (dist < minRadius || sectors.length === 0) return -1;
  const angle = Math.atan2(dy, dx);
  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const width = s.endAngle - s.startAngle;
    const diff = normalizeAngleDiff(angle, s.startAngle);
    if (diff <= width + 1e-6) return i;
  }
  return 0;
}

/**
 * Hit-tests a pointer offset `(dx, dy)` across two concentric radial rings:
 * inner Tools ring (`RADIAL_FLICK_DEADZONE`..midpoint) and outer Submenu ring (midpoint..∞).
 */
export function hitTestConcentricRadial(
  dx: number,
  dy: number,
  innerSectors: RadialSector[],
  outerSectors: RadialSector[]
): ConcentricRadialHit | null {
  const dist = Math.hypot(dx, dy);
  if (dist < RADIAL_FLICK_DEADZONE) return null;
  const ringMidBoundary = (RADIAL_OUTER_RADIUS + RADIAL_SUBMENU_INNER_RADIUS) / 2;
  if (dist < ringMidBoundary || outerSectors.length === 0) {
    const idx = hitTestRadialSector(dx, dy, innerSectors, RADIAL_FLICK_DEADZONE);
    return idx >= 0 ? { ring: 'inner', index: idx } : null;
  }
  const outerIdx = hitTestRadialSector(dx, dy, outerSectors, ringMidBoundary);
  return outerIdx >= 0 ? { ring: 'outer', index: outerIdx } : null;
}

/** SVG path for an annular pie wedge. */
function annularWedgePath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startAngle: number,
  endAngle: number,
  gapRad = 0.016
): string {
  const s = startAngle + gapRad;
  const e = endAngle - gapRad;
  if (e <= s) return '';
  const largeArc = e - s > Math.PI ? 1 : 0;
  const x1 = cx + Math.cos(s) * rOuter;
  const y1 = cy + Math.sin(s) * rOuter;
  const x2 = cx + Math.cos(e) * rOuter;
  const y2 = cy + Math.sin(e) * rOuter;
  const x3 = cx + Math.cos(e) * rInner;
  const y3 = cy + Math.sin(e) * rInner;
  const x4 = cx + Math.cos(s) * rInner;
  const y4 = cy + Math.sin(s) * rInner;
  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/** SVG path for a single stroked circular arc (used for satellite Undo/Redo wings). */
function satelliteArcPath(
  cx: number,
  cy: number,
  radius: number,
  startDeg: number,
  endDeg: number
): string {
  const s = (startDeg * Math.PI) / 180;
  const e = (endDeg * Math.PI) / 180;
  const x1 = cx + Math.cos(s) * radius;
  const y1 = cy + Math.sin(s) * radius;
  const x2 = cx + Math.cos(e) * radius;
  const y2 = cy + Math.sin(e) * radius;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

// Lazy probe for discrete display transitions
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
  return Boolean(
    el && Object.hasOwn(HTMLElement.prototype, 'popover') && typeof el.showPopover === 'function'
  );
}

interface EyeDropperResult {
  sRGBHex: string;
}
interface EyeDropperCtor {
  new (): { open: () => Promise<EyeDropperResult> };
}

export type RadialToolbarItem =
  | 'pen'
  | 'sharpie'
  | 'highlighter'
  | 'fill'
  | 'shape'
  | 'text'
  | 'eraser'
  | 'pointer'
  | 'scenes';

const RING_TOOLBAR_META: Record<RadialToolbarItem, { icon: IconName; title: string; tool?: Tool }> = {
  pen: { icon: 'pen', title: 'Pen', tool: 'pen' },
  sharpie: { icon: 'sharpie', title: 'Sharpie', tool: 'sharpie' },
  highlighter: { icon: 'highlighter', title: 'Highlighter', tool: 'highlighter' },
  fill: { icon: 'fill', title: 'Fill', tool: 'fill' },
  shape: { icon: 'shape', title: 'Shapes', tool: 'shape' },
  text: { icon: 'text', title: 'Text', tool: 'text' },
  eraser: { icon: 'eraser', title: 'Eraser', tool: 'eraser' },
  pointer: { icon: 'pointer', title: 'Select', tool: 'pointer' },
  scenes: { icon: 'scenes', title: 'Scenes' },
};

/**
 * Resolves the visible radial ring items directly from the user's pinned toolbar order.
 * Excludes `scenes` in PDF mode where canvas scenes do not apply.
 */
export function resolveRadialToolbarItems(
  pinnedToolbarItems: ToolbarItemID[],
  isPDFMode = false
): RadialToolbarItem[] {
  const seen = new Set<RadialToolbarItem>();
  const result: RadialToolbarItem[] = [];
  for (const rawId of pinnedToolbarItems) {
    const id = rawId === 'select' ? 'pointer' : rawId;
    if (id === 'scenes' && isPDFMode) continue;
    if (id in RING_TOOLBAR_META && !seen.has(id as RadialToolbarItem)) {
      seen.add(id as RadialToolbarItem);
      result.push(id as RadialToolbarItem);
    }
  }
  return result;
}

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
  filledArrow: { label: 'Filled', icon: 'capFilledArrow' },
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

function backLabel(
  mode: Exclude<OuterRingMode, { kind: 'colors' }>,
  activeTool: Tool
): string {
  if (mode.kind === 'shapeStyle') return 'Style';
  if (mode.showSelectionActions) return 'Selection';
  switch (activeTool) {
    case 'pen':
      return 'Pen';
    case 'sharpie':
      return 'Sharpie';
    case 'highlighter':
      return 'Highlighter';
    case 'fill':
      return 'Fill';
    case 'shape':
      return 'Shapes';
    case 'text':
      return 'Text';
    case 'eraser':
      return 'Eraser';
    case 'pointer':
    case 'select':
      return 'Select';
  }
}

function outerModeKey(mode: OuterRingMode): string {
  if (mode.kind === 'shapeStyle') return 'shapeStyle';
  if (mode.kind === 'colors') return `colors:${outerModeKey(mode.returnTo)}`;
  return mode.showSelectionActions ? 'toolOptions:selection' : 'toolOptions';
}

interface SlotDescriptor {
  key: string;
  label: string;
  detail?: string;
  tooltip: string;
  previewColor?: string;
  previewDotSize?: number;
  active?: boolean;
  accent?: boolean;
  enabled?: boolean;
  destructive?: boolean;
  /** True when clicking this slot opens another sub-ring (should not auto-dismiss on flick). */
  opensSubRing?: boolean;
  hasOptionsBadge?: boolean;
  onActivate: () => void;
  onLongPress?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  renderContent: () => React.ReactNode;
}

interface ScrubReadout {
  label: string;
  detail: string;
  dotSize?: number;
  color?: string;
}

const CLOSED_RADIAL_SLICE = { open: false as const };

export const RadialPalette: React.FC<RadialPaletteProps> = React.memo(({
  open,
  anchor,
  flickGesture = false,
  onOpenScenes,
  onClose,
}) => {
  // Subscribe narrowly to store state ONLY while open; while closed, return a static sentinel
  // so high-frequency drawing/panning/zooming triggers zero RadialPalette re-renders.
  useDrawingSelector(
    (s) => {
      if (!open) return CLOSED_RADIAL_SLICE;
      return {
        open: true as const,
        appSettings: s.appSettings,
        canRedo: s.canRedo,
        canUndo: s.canUndo,
        currentTool: s.currentTool,
        lastSelectionTool: s.lastSelectionTool,
        editingTextSelection: s.editingTextSelection,
        eraserSettings: s.eraserSettings,
        fillPresetIndex: s.fillPresetIndex,
        fillSettings: s.fillSettings,
        hasClipboardContent: s.hasClipboardContent,
        highlighterPresetIndex: s.highlighterPresetIndex,
        highlighterSettings: s.highlighterSettings,
        hasPDFDocument: s.pdfDocument !== null,
        penPresetIndex: s.penPresetIndex,
        penSettings: s.penSettings,
        pinnedToolbarItems: s.pinnedToolbarItems,
        scenesCount: s.scenes.length,
        selectedFillIds: s.selectedFillIds,
        selectedShapeIds: s.selectedShapeIds,
        selectedStrokeIds: s.selectedStrokeIds,
        selectedTextIds: s.selectedTextIds,
        shapePresetIndex: s.shapePresetIndex,
        shapeSettings: s.shapeSettings,
        sharpiePresetIndex: s.sharpiePresetIndex,
        sharpieSettings: s.sharpieSettings,
        strokes: s.selectedStrokeIds.length > 0 ? s.strokes : null,
        textPresetIndex: s.textPresetIndex,
        textSettings: s.textSettings,
      };
    },
    shallowEqual
  );
  const state = drawingStore.getSnapshot();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onOpenScenesRef = useRef(onOpenScenes);
  onOpenScenesRef.current = onOpenScenes;
  const stableOpenScenes = useCallback(() => onOpenScenesRef.current?.(), []);
  const lastInnerRef = useRef<{ slots: SlotDescriptor[]; pinLastToColorSlot: boolean }>({
    slots: [],
    pinLastToColorSlot: false,
  });
  const lastOuterRef = useRef<{ slots: SlotDescriptor[]; pinLastToColorSlot: boolean }>({
    slots: [],
    pinLastToColorSlot: false,
  });
  const popoverId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const colorInputRef = useRef<HTMLInputElement>(null);
  const editingSwatchIndexRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const scrubTimerRef = useRef<number | null>(null);

  const [outerMode, setOuterMode] = useState<OuterRingMode>({ kind: 'toolOptions' });
  const [navDir, setNavDir] = useState<'forward' | 'back' | 'none'>('none');
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [hoveredHit, setHoveredHit] = useState<ConcentricRadialHit | null>(null);
  const [hoveredSatellite, setHoveredSatellite] = useState<'undo' | 'redo' | null>(null);
  const [scrubReadout, setScrubReadout] = useState<ScrubReadout | null>(null);
  const [flickActive, setFlickActive] = useState(false);

  const navigateOuter = useCallback((next: OuterRingMode, dir: 'forward' | 'back') => {
    setNavDir(dir);
    setHoveredHit(null);
    setOuterMode(next);
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const closePopoverAnimated = useCallback(async (el: HTMLDivElement) => {
    if (!supportsNativePopover(el)) {
      setFallbackOpen(false);
      return;
    }
    if (!el.matches(':popover-open')) return;
    if (!supportsTopLayerExit()) {
      el.setAttribute('data-closing', '');
      const animations =
        typeof el.getAnimations === 'function' ? el.getAnimations({ subtree: true }) : [];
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
    clearLongPress();
    setFlickActive(false);
    const el = popoverRef.current;
    if (el && supportsNativePopover(el) && el.matches(':popover-open')) {
      void closePopoverAnimated(el).then(() => onCloseRef.current());
    } else {
      setFallbackOpen(false);
      onCloseRef.current();
    }
  }, [clearLongPress, closePopoverAnimated]);

  const viewport =
    typeof window !== 'undefined'
      ? { width: window.innerWidth, height: window.innerHeight }
      : { width: 1024, height: 768 };
  const clamped = clampRadialCenter(anchor, viewport);

  const outerEffectiveTool: Tool =
    outerMode.kind === 'toolOptions' && outerMode.showSelectionActions
      ? 'select'
      : outerMode.kind === 'colors' &&
        outerMode.returnTo.kind === 'toolOptions' &&
        outerMode.returnTo.showSelectionActions
      ? 'select'
      : state.currentTool;

  const isRecoloringSelection =
    drawingStore.hasSelection && isSelectionTool(outerEffectiveTool);

  const recolorPalettePresets: CodableColor[] = useMemo(() => {
    if (!open) return drawingStore.penPresets;
    const hasStrokes = state.selectedStrokeIds.length > 0;
    const hasFills = state.selectedFillIds.length > 0;
    const hasShapes = state.selectedShapeIds.length > 0;
    const hasTexts = state.selectedTextIds.length > 0;
    if (hasStrokes && !hasFills && !hasShapes && !hasTexts) {
      const selSet = new Set(state.selectedStrokeIds);
      const selStrokes = state.strokes.filter((s) => selSet.has(s.id));
      if (selStrokes.length > 0 && selStrokes.every((s) => Boolean(s.isHighlighter))) {
        return drawingStore.highlighterPresets;
      }
      if (selStrokes.length > 0 && selStrokes.every((s) => Boolean(s.isSharpie) && !s.isHighlighter)) {
        return drawingStore.sharpiePresets;
      }
      return drawingStore.penPresets;
    }
    if (!hasStrokes && hasFills && !hasShapes && !hasTexts) return drawingStore.fillPresets;
    if (!hasStrokes && !hasFills && hasShapes && !hasTexts) return drawingStore.shapePresets;
    if (!hasStrokes && !hasFills && !hasShapes && hasTexts) return drawingStore.textPresets;
    return drawingStore.penPresets;
  }, [
    open,
    state.selectedStrokeIds,
    state.selectedFillIds.length,
    state.selectedShapeIds.length,
    state.selectedTextIds.length,
    state.strokes,
    state.appSettings.isDarkMode,
    state.penSettings,
    state.sharpieSettings,
    state.highlighterSettings,
    state.fillSettings,
    state.shapeSettings,
    state.textSettings,
  ]);

  const activeToolColor: CodableColor = (() => {
    switch (state.currentTool) {
      case 'pen':
        return drawingStore.activePenColor;
      case 'sharpie':
        return drawingStore.activeSharpieColor;
      case 'highlighter':
        return drawingStore.activeHighlighterColor;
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
    if (isRecoloringSelection) return recolorPalettePresets;
    switch (state.currentTool) {
      case 'pen':
        return drawingStore.penPresets;
      case 'sharpie':
        return drawingStore.sharpiePresets;
      case 'highlighter':
        return drawingStore.highlighterPresets;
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
      case 'highlighter':
        return state.highlighterPresetIndex;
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

  const updateCurrentToolPresetColor = useCallback(
    (idx: number, color: CodableColor) => {
      if (isRecoloringSelection) {
        // Custom/eyedropper colors use presetIndex = -1 so they are never overridden by a preset swatch.
        drawingStore.recolorSelected(color, -1);
        return;
      }
      switch (state.currentTool) {
        case 'pen':
          drawingStore.updatePenPresetColor(idx, color);
          drawingStore.selectPenPreset(idx);
          break;
        case 'sharpie':
          drawingStore.updateSharpiePresetColor(idx, color);
          drawingStore.selectSharpiePreset(idx);
          break;
        case 'highlighter':
          drawingStore.updateHighlighterPresetColor(idx, color);
          drawingStore.selectHighlighterPreset(idx);
          break;
        case 'fill':
          drawingStore.updateFillPresetColor(idx, color);
          drawingStore.selectFillPreset(idx);
          break;
        case 'shape':
          drawingStore.updateShapePresetColor(idx, color);
          drawingStore.selectShapePreset(idx);
          break;
        case 'text':
          drawingStore.updateTextPresetColor(idx, color);
          drawingStore.selectTextPreset(idx);
          break;
        default:
          drawingStore.updatePenPresetColor(idx, color);
          drawingStore.selectPenPreset(idx);
          break;
      }
    },
    [isRecoloringSelection, state.currentTool]
  );

  const openColorPickerForSwatch = useCallback(
    (idx: number) => {
      editingSwatchIndexRef.current = idx;
      const input = colorInputRef.current;
      if (!input) return;
      const current = activeToolPresets[idx] ?? activeToolColor;
      input.value = colorToHex(current);
      input.click();
    },
    [activeToolColor, activeToolPresets]
  );

  const triggerEyedropperOrPicker = useCallback(async () => {
    // Always write picked custom colors into the 9th custom color slot (index 8, shortcut 9)
    const targetIdx = Math.min(CUSTOM_COLOR_PRESET_INDEX, Math.max(0, activeToolPresets.length - 1));
    const EyeDropperAPI = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
    if (typeof EyeDropperAPI === 'function') {
      try {
        const dropper = new EyeDropperAPI();
        const result = await dropper.open();
        if (result?.sRGBHex) {
          updateCurrentToolPresetColor(targetIdx, hexToColor(result.sRGBHex));
          requestDismiss();
        }
        return;
      } catch {
        // User cancelled eyedropper or API rejected; stay open cleanly
        return;
      }
    }
    openColorPickerForSwatch(targetIdx);
  }, [
    activeToolPresets.length,
    openColorPickerForSwatch,
    requestDismiss,
    updateCurrentToolPresetColor,
  ]);

  const selectPreset = useCallback(
    (idx: number) => {
      if (isRecoloringSelection) {
        const preset = recolorPalettePresets[idx];
        if (preset) {
          drawingStore.recolorSelected(preset, idx);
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
        case 'highlighter':
          drawingStore.selectHighlighterPreset(idx);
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
    },
    [isRecoloringSelection, recolorPalettePresets, state.currentTool]
  );

  const showScrubFeedback = useCallback((readout: ScrubReadout) => {
    setScrubReadout(readout);
    if (scrubTimerRef.current !== null) window.clearTimeout(scrubTimerRef.current);
    scrubTimerRef.current = window.setTimeout(() => {
      setScrubReadout(null);
      scrubTimerRef.current = null;
    }, 950);
  }, []);

  // Build inner Tools ring (persistent across submenu transitions)
  const innerRing = useMemo((): {
    slots: SlotDescriptor[];
    pinLastToColorSlot: boolean;
  } => {
    if (!open) return lastInnerRef.current;

    const toolDetail = (itemId: RadialToolbarItem): string => {
      switch (itemId) {
        case 'pen':
          return `${state.penSettings.thickness} pt`;
        case 'sharpie':
          return `${state.sharpieSettings.thickness} pt`;
        case 'highlighter':
          return `${state.highlighterSettings.thickness} pt`;
        case 'fill':
          return `${Math.round(state.fillSettings.opacity * 100)}%`;
        case 'shape':
          return SHAPE_OPTIONS.find((s) => s.kind === state.shapeSettings.kind)?.label ?? 'Shape';
        case 'text':
          return `${drawingStore.activeTextFontSize} pt`;
        case 'eraser':
          return `${Math.round(state.eraserSettings.size)} px`;
        case 'pointer':
          return drawingStore.hasSelection
            ? 'Selected'
            : state.lastSelectionTool === 'select'
            ? 'Lasso'
            : 'Pointer';
        case 'scenes':
          return `${state.scenes.length} ${state.scenes.length === 1 ? 'scene' : 'scenes'}`;
      }
    };

    const visibleRingItems = resolveRadialToolbarItems(
      state.pinnedToolbarItems,
      Boolean(state.pdfDocument)
    );

    const items: SlotDescriptor[] = [];

    if (state.hasClipboardContent) {
      items.push({
        key: 'paste',
        label: 'Paste',
        detail: 'Clipboard',
        tooltip: 'Paste from Clipboard',
        accent: true,
        onActivate: () => {
          drawingStore.pasteInternal();
          requestDismiss();
        },
        renderContent: () => <Icon name="paste" size={16} />,
      });
    }

    for (const itemId of visibleRingItems) {
      const meta = RING_TOOLBAR_META[itemId];
      if (itemId === 'scenes') {
        items.push({
          key: 'scenes',
          label: meta.title,
          detail: toolDetail('scenes'),
          tooltip: 'Open Scenes',
          active: false,
          onActivate: () => {
            requestDismiss();
            stableOpenScenes();
          },
          renderContent: () => <Icon name={meta.icon} size={16} />,
        });
        continue;
      }

      const baseTool = meta.tool!;
      const isSel = baseTool === 'pointer' || baseTool === 'select';
      const tool: Tool = isSel ? state.lastSelectionTool : baseTool;
      const iconName: IconName = isSel
        ? state.lastSelectionTool === 'select'
          ? 'select'
          : 'pointer'
        : meta.icon;
      const isSelected = isSel
        ? state.currentTool === 'pointer' || state.currentTool === 'select'
        : state.currentTool === baseTool;
      items.push({
        key: itemId,
        label: meta.title,
        detail: isSelected ? 'Tap to close' : toolDetail(itemId),
        tooltip: isSelected ? `${meta.title} (active)` : `Switch to ${meta.title}`,
        active: isSelected,
        opensSubRing: !isSelected,
        onActivate: () => {
          if (!isSelected) {
            drawingStore.selectTool(tool);
            navigateOuter({ kind: 'toolOptions' }, 'forward');
          } else if (outerMode.kind !== 'toolOptions' || outerMode.showSelectionActions) {
            navigateOuter({ kind: 'toolOptions' }, 'back');
          } else {
            requestDismiss();
          }
        },
        onLongPress: () => {
          if (!isSelected) {
            drawingStore.selectTool(tool);
          }
          navigateOuter({ kind: 'toolOptions' }, 'forward');
        },
        renderContent: () => <Icon name={iconName} size={16} />,
      });
    }

    items.push({
      key: 'color-trigger',
      label: isRecoloringSelection ? 'Recolor' : 'Colors',
      detail: outerMode.kind === 'colors' ? 'Back' : 'Swatches',
      tooltip: isRecoloringSelection ? 'Recolor Selection' : 'Colors',
      previewColor: colorToCss(activeToolColor),
      active: outerMode.kind === 'colors',
      opensSubRing: true,
      onActivate: () => {
        if (outerMode.kind === 'colors') {
          navigateOuter(outerMode.returnTo, 'back');
        } else {
          navigateOuter({ kind: 'colors', returnTo: outerMode }, 'forward');
        }
      },
      renderContent: () => (
        <span className="radial-color-rainbow">
          <span
            className="radial-color-core"
            style={{ backgroundColor: colorToCss(activeToolColor) }}
          />
        </span>
      ),
    });

    return { slots: items, pinLastToColorSlot: true };
  }, [
    activeToolColor,
    isRecoloringSelection,
    navigateOuter,
    open,
    outerMode,
    requestDismiss,
    stableOpenScenes,
    state.currentTool,
    state.lastSelectionTool,
    state.eraserSettings.size,
    state.fillSettings.opacity,
    state.hasClipboardContent,
    state.highlighterSettings.thickness,
    state.pdfDocument,
    state.penSettings.thickness,
    state.pinnedToolbarItems,
    state.scenes.length,
    state.shapeSettings.kind,
    state.sharpieSettings.thickness,
  ]);
  if (open) {
    lastInnerRef.current = innerRing;
  }

  // Build outer Submenu ring (tracks active tool / colors / shape style)
  const outerRing = useMemo((): {
    slots: SlotDescriptor[];
    pinLastToColorSlot: boolean;
  } => {
    if (!open) return lastOuterRef.current;

    if (outerMode.kind === 'colors') {
      const presets = activeToolPresets.slice(0, 9);
      const items: SlotDescriptor[] = presets.map((c, idx) => {
        const isSelected = !isRecoloringSelection && activePresetIndex === idx;
        const isCustomSlot = idx === CUSTOM_COLOR_PRESET_INDEX;
        const css = colorToCss(c);
        return {
          key: `swatch-${idx}`,
          label: isCustomSlot ? 'Custom' : `Color ${idx + 1}`,
          detail: isCustomSlot ? 'Key 9 · Custom' : `Key ${idx + 1}`,
          tooltip: isCustomSlot
            ? 'Custom Color (Shortcut 9 · hold or right-click to edit)'
            : `Color ${idx + 1} (Shortcut ${idx + 1} · hold or right-click to edit)`,
          previewColor: css,
          active: isSelected,
          onActivate: () => {
            selectPreset(idx);
            if (isRecoloringSelection) {
              requestDismiss();
            } else {
              navigateOuter(outerMode.returnTo, 'back');
            }
          },
          onLongPress: () => openColorPickerForSwatch(idx),
          onContextMenu: (e) => {
            e.preventDefault();
            openColorPickerForSwatch(idx);
          },
          renderContent: () => (
            <span
              className={`radial-swatch-dot ${isSelected ? 'selected' : ''}`}
              style={{ backgroundColor: css }}
            />
          ),
        };
      });

      // Slot pinned at 10:30: Eyedropper / Custom Color Picker -> saves into 9th Custom Slot (Key 9)
      items.push({
        key: 'eyedropper',
        label: 'Eyedropper',
        detail: 'Sets Custom (9)',
        tooltip: 'Sample Color into 9th Custom Slot (right-click for Color Picker)',
        previewColor: colorToCss(activeToolPresets[CUSTOM_COLOR_PRESET_INDEX] ?? activeToolColor),
        onActivate: () => {
          void triggerEyedropperOrPicker();
        },
        onLongPress: () => {
          const idx = Math.min(CUSTOM_COLOR_PRESET_INDEX, Math.max(0, activeToolPresets.length - 1));
          openColorPickerForSwatch(idx);
        },
        onContextMenu: (e) => {
          e.preventDefault();
          const idx = Math.min(CUSTOM_COLOR_PRESET_INDEX, Math.max(0, activeToolPresets.length - 1));
          openColorPickerForSwatch(idx);
        },
        renderContent: () => <Icon name="eyedropper" size={16} />,
      });

      return { slots: items, pinLastToColorSlot: true };
    }

    if (outerMode.kind === 'shapeStyle') {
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

        const items: SlotDescriptor[] = [
          ...(
            [
              { style: 'straight', label: 'Straight', icon: 'connectorStraight' },
              { style: 'curved', label: 'Curved', icon: 'connectorCurved' },
              { style: 'elbow', label: 'Elbow', icon: 'connectorElbow' },
            ] as const
          ).map((opt) => ({
            key: opt.style,
            label: opt.label,
            detail: 'Connector',
            tooltip: `${opt.label} Connector`,
            active: (state.shapeSettings.connectorStyle ?? 'straight') === opt.style,
            onActivate: () => drawingStore.setShapeSettings({ connectorStyle: opt.style }),
            renderContent: () => <Icon name={opt.icon} size={17} />,
          })),
          {
            key: 'startCap',
            label: 'Start Cap',
            detail: ARROWHEAD_META[startCap].label,
            tooltip: `Start Cap: ${ARROWHEAD_META[startCap].label} (tap to cycle)`,
            active: startCap !== 'none',
            onActivate: () => drawingStore.setShapeSettings({ startArrowhead: nextStart }),
            renderContent: () => (
              <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
                <Icon name={ARROWHEAD_META[startCap].icon} size={17} />
              </span>
            ),
          },
          {
            key: 'swapCaps',
            label: 'Swap Caps',
            detail: 'Reverse',
            tooltip: 'Swap Start & End Caps',
            onActivate: () =>
              drawingStore.setShapeSettings({
                startArrowhead: endCap,
                endArrowhead: startCap,
              }),
            renderContent: () => <Icon name="swapDirection" size={17} />,
          },
          {
            key: 'endCap',
            label: 'End Cap',
            detail: ARROWHEAD_META[endCap].label,
            tooltip: `End Cap: ${ARROWHEAD_META[endCap].label} (tap to cycle)`,
            active: endCap !== 'none',
            onActivate: () => drawingStore.setShapeSettings({ endArrowhead: nextEnd }),
            renderContent: () => <Icon name={ARROWHEAD_META[endCap].icon} size={17} />,
          },
          {
            key: 'dash',
            label: 'Line Style',
            detail: DASH_META[dash].label,
            tooltip: `Line Style: ${DASH_META[dash].label} (tap to cycle)`,
            active: dash !== 'solid',
            onActivate: () => drawingStore.setShapeSettings({ strokeDash: nextDash }),
            renderContent: () => <Icon name={DASH_META[dash].icon} size={17} />,
          },
          {
            key: 'widthCycle',
            label: 'Width',
            detail: `${currentW} pt`,
            tooltip: `Stroke Width: ${currentW} pt (tap to cycle)`,
            previewDotSize: Math.min(20, 5 + currentW * 3.5),
            onActivate: () => {
              const opts = state.shapeSettings.widthOptions;
              const idx = opts.findIndex((w) => Math.abs(w - currentW) < 0.01);
              const next = opts[(idx + 1) % opts.length] ?? opts[0];
              drawingStore.setShapeSettings({ lineWidth: next });
            },
            renderContent: () => (
              <span
                className="radial-width-dot"
                style={{
                  width: Math.min(20, 5 + currentW * 3.5),
                  height: Math.min(20, 5 + currentW * 3.5),
                }}
              />
            ),
          },
        ];
        return { slots: items, pinLastToColorSlot: false };
      }

      const widths = state.shapeSettings.widthOptions;
      const items: SlotDescriptor[] = widths.map((w) => {
        const isSelected = Math.abs(state.shapeSettings.lineWidth - w) < 0.01;
        const dotSize = Math.min(22, 5 + w * 3.5);
        return {
          key: `shape-w-${w}`,
          label: 'Width',
          detail: `${w} pt`,
          tooltip: `Stroke Width ${w} pt`,
          previewDotSize: dotSize,
          active: isSelected,
          onActivate: () => drawingStore.setShapeSettings({ lineWidth: w }),
          renderContent: () => (
            <span className="radial-width-dot" style={{ width: dotSize, height: dotSize }} />
          ),
        };
      });
      items.push({
        key: 'shapeFill',
        label: state.shapeSettings.isFilled ? 'Filled' : 'Outline',
        detail: 'Tap to toggle',
        tooltip: state.shapeSettings.isFilled
          ? 'Filled Shape (tap for Outline)'
          : 'Outline Only (tap for Fill)',
        active: state.shapeSettings.isFilled,
        onActivate: () =>
          drawingStore.setShapeSettings({ isFilled: !state.shapeSettings.isFilled }),
        renderContent: () => (
          <Icon name={state.shapeSettings.isFilled ? 'shapeFillOn' : 'shapeFillOff'} size={17} />
        ),
      });
      return { slots: items, pinLastToColorSlot: false };
    }

    const tool = outerMode.showSelectionActions ? 'select' : state.currentTool;

    if (tool === 'pen' || tool === 'sharpie') {
      const widths =
        tool === 'pen' ? state.penSettings.widthOptions : state.sharpieSettings.widthOptions;
      const currentW =
        tool === 'pen' ? state.penSettings.thickness : state.sharpieSettings.thickness;
      const items: SlotDescriptor[] = widths.map((w) => {
        const isSelected = Math.abs(currentW - w) < 0.01;
        const dotSize = Math.min(22, 5 + w * 3.5);
        return {
          key: `w-${w}`,
          label: tool === 'pen' ? 'Pen' : 'Sharpie',
          detail: `${w} pt`,
          tooltip: `Width ${w} pt`,
          previewDotSize: dotSize,
          previewColor: colorToCss(activeToolColor),
          active: isSelected,
          onActivate: () =>
            tool === 'pen'
              ? drawingStore.setPenThickness(w)
              : drawingStore.setSharpieThickness(w),
          renderContent: () => (
            <span className="radial-width-dot" style={{ width: dotSize, height: dotSize }} />
          ),
        };
      });
      return { slots: items, pinLastToColorSlot: false };
    }

    if (tool === 'highlighter') {
      const widths = state.highlighterSettings.widthOptions;
      const currentW = state.highlighterSettings.thickness;
      const opacityPct = Math.round(state.highlighterSettings.opacity * 100);
      const items: SlotDescriptor[] = widths.map((w) => {
        const isSelected = Math.abs(currentW - w) < 0.01;
        const dotSize = Math.min(22, 6 + w * 0.35);
        return {
          key: `hl-w-${w}`,
          label: 'Highlighter',
          detail: `${w} pt`,
          tooltip: `Highlighter Width ${w} pt`,
          previewDotSize: dotSize,
          previewColor: colorToCss(drawingStore.activeHighlighterColor, state.highlighterSettings.opacity),
          active: isSelected,
          onActivate: () => drawingStore.setHighlighterThickness(w),
          renderContent: () => (
            <span className="radial-width-dot" style={{ width: dotSize, height: dotSize }} />
          ),
        };
      });
      items.push({
        key: 'hl-opacity',
        label: 'Opacity',
        detail: `${opacityPct}%`,
        tooltip: `Highlighter Opacity: ${opacityPct}% (tap to cycle)`,
        previewColor: colorToCss(drawingStore.activeHighlighterColor, state.highlighterSettings.opacity),
        onActivate: () => drawingStore.cycleHighlighterOpacity(),
        renderContent: () => (
          <span
            className="radial-opacity-disc"
            style={{
              backgroundColor: colorToCss(
                drawingStore.activeHighlighterColor,
                state.highlighterSettings.opacity
              ),
              color: 'var(--text)',
            }}
          >
            {opacityPct}
          </span>
        ),
      });
      return { slots: items, pinLastToColorSlot: false };
    }

    if (tool === 'fill') {
      const opacities = state.fillSettings.opacityOptions;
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

      const items: SlotDescriptor[] = opacities.map((op) => {
        const isSelected = Math.abs(state.fillSettings.opacity - op) < 0.02;
        const pct = Math.round(op * 100);
        return {
          key: `op-${op}`,
          label: 'Opacity',
          detail: `${pct}%`,
          tooltip: `Opacity ${pct}%`,
          previewColor: colorToCss(drawingStore.activeFillColor, op),
          active: isSelected,
          onActivate: () => drawingStore.setFillSettings({ opacity: op }),
          renderContent: () => (
            <span
              className={`radial-opacity-disc ${isSelected ? 'selected' : ''}`}
              style={{
                backgroundColor: colorToCss(drawingStore.activeFillColor, op),
                color: op > 0.55 ? '#fff' : 'var(--text)',
              }}
            >
              {pct}
            </span>
          ),
        };
      });

      items.push({
        key: 'fillGap',
        label: 'Gap Close',
        detail: fillGapLabel,
        tooltip: `Gap Closing: ${fillGapLabel} (tap to cycle)`,
        active: state.fillSettings.gapTolerance >= 4.0,
        onActivate: () => drawingStore.cycleFillGapTolerance(),
        renderContent: () => <Icon name={fillGapIcon} size={17} />,
      });

      items.push({
        key: 'fillOverlap',
        label: isBlend ? 'Blend' : 'Replace',
        detail: 'Overlap',
        tooltip: isBlend ? 'Blend Mode (tap for Replace)' : 'Replace Mode (tap for Blend)',
        active: isBlend,
        onActivate: () => drawingStore.toggleFillOverlapMode(),
        renderContent: () => <Icon name={isBlend ? 'blend' : 'replace'} size={17} />,
      });

      return { slots: items, pinLastToColorSlot: false };
    }

    if (tool === 'shape') {
      const items: SlotDescriptor[] = SHAPE_OPTIONS.map((opt) => ({
        key: opt.kind,
        label: opt.label,
        detail: 'Shape',
        tooltip: opt.label,
        active: state.shapeSettings.kind === opt.kind,
        onActivate: () => drawingStore.setShapeKind(opt.kind),
        renderContent: () => <Icon name={opt.icon} size={17} />,
      }));

      items.push({
        key: 'shapeStyle',
        label: 'Style',
        detail: isLineLikeShape(state.shapeSettings.kind) ? 'Caps & Line' : 'Width & Fill',
        tooltip: isLineLikeShape(state.shapeSettings.kind)
          ? 'Connector Style & Caps'
          : 'Stroke Width & Fill',
        opensSubRing: true,
        onActivate: () => navigateOuter({ kind: 'shapeStyle' }, 'forward'),
        renderContent: () => <Icon name="sliders" size={17} />,
      });

      return { slots: items, pinLastToColorSlot: false };
    }

    if (tool === 'text') {
      const sizes = state.textSettings.sizeOptions.slice(0, 4);
      const items: SlotDescriptor[] = sizes.map((sz, idx) => {
        const isSelected = Math.abs(drawingStore.activeTextFontSize - sz) < 0.5;
        return {
          key: `txt-${sz}`,
          label: `Size ${TEXT_SIZE_LABELS[idx] ?? sz}`,
          detail: `${sz} pt`,
          tooltip: `Font Size ${sz} pt`,
          active: isSelected,
          onActivate: () => drawingStore.setTextFontSize(sz),
          renderContent: () => (
            <span className="radial-text-size-label">{TEXT_SIZE_LABELS[idx] ?? sz}</span>
          ),
        };
      });

      items.push({
        key: 'bold',
        label: 'Bold',
        detail: drawingStore.activeTextIsBold ? 'On' : 'Off',
        tooltip: 'Bold',
        active:
          drawingStore.activeTextIsBold &&
          state.editingTextSelection.end === state.editingTextSelection.start,
        onActivate: () => drawingStore.toggleTextBold(),
        renderContent: () => <Icon name="bold" size={17} />,
      });
      items.push({
        key: 'italic',
        label: 'Italic',
        detail: 'Format',
        tooltip: 'Italic',
        onActivate: () => drawingStore.applyTextMarkdownFormat('*', '*'),
        renderContent: () => <Icon name="italic" size={17} />,
      });
      items.push({
        key: 'underline',
        label: 'Underline',
        detail: 'Format',
        tooltip: 'Underline',
        onActivate: () => drawingStore.applyTextMarkdownFormat('<u>', '</u>'),
        renderContent: () => <Icon name="underline" size={17} />,
      });
      return { slots: items, pinLastToColorSlot: false };
    }

    if (tool === 'eraser') {
      const eraseTargetIcon: IconName =
        state.eraserSettings.eraseTarget === 'all'
          ? 'layers'
          : state.eraserSettings.eraseTarget === 'pen'
          ? 'pen'
          : state.eraserSettings.eraseTarget === 'sharpie'
          ? 'sharpie'
          : state.eraserSettings.eraseTarget === 'highlighter'
          ? 'highlighter'
          : 'fill';

      const items: SlotDescriptor[] = [
        {
          key: 'partial',
          label: 'Partial',
          detail: 'Erase mode',
          tooltip: 'Partial Erase',
          active: state.eraserSettings.mode === 'partial',
          onActivate: () => drawingStore.setEraserMode('partial'),
          renderContent: () => <Icon name="circleDotted" size={17} />,
        },
        {
          key: 'full',
          label: 'Full Stroke',
          detail: 'Erase mode',
          tooltip: 'Full Stroke Erase',
          active: state.eraserSettings.mode === 'full',
          onActivate: () => drawingStore.setEraserMode('full'),
          renderContent: () => <Icon name="circleFull" size={17} />,
        },
        {
          key: 'target',
          label: 'Target',
          detail: state.eraserSettings.eraseTarget,
          tooltip: `Erase Target: ${state.eraserSettings.eraseTarget} (tap to cycle)`,
          active: state.eraserSettings.eraseTarget !== 'all',
          onActivate: () => drawingStore.cycleEraseTarget(),
          renderContent: () => <Icon name={eraseTargetIcon} size={17} />,
        },
        ...ERASER_SIZES.map((s) => {
          const isSelected = Math.abs(Math.round(state.eraserSettings.size) - s) <= 5;
          const dotSize = Math.min(24, s * 0.32 + 6);
          return {
            key: `er-${s}`,
            label: 'Eraser',
            detail: `${s} px`,
            tooltip: `Eraser Size ${s}`,
            previewDotSize: dotSize,
            active: isSelected,
            onActivate: () => drawingStore.setEraserSettings({ size: s }),
            renderContent: () => (
              <span className="radial-width-dot" style={{ width: dotSize, height: dotSize }} />
            ),
          };
        }),
      ];
      return { slots: items, pinLastToColorSlot: false };
    }

    // Select actions / mode ring
    const hasSelection = drawingStore.hasSelection;
    if (!hasSelection) {
      const modeItems: SlotDescriptor[] = [
        {
          key: 'selectModePointer',
          label: 'Pointer',
          detail: 'Marquee · V',
          tooltip: 'Pointer / Marquee Select (V)',
          active: state.currentTool === 'pointer',
          onActivate: () => drawingStore.selectTool('pointer'),
          renderContent: () => <Icon name="pointer" size={17} />,
        },
        {
          key: 'selectModeLasso',
          label: 'Lasso',
          detail: 'Freehand · ⇧S',
          tooltip: 'Freehand Lasso Select (⇧S)',
          active: state.currentTool === 'select',
          onActivate: () => drawingStore.selectTool('select'),
          renderContent: () => <Icon name="select" size={17} />,
        },
        {
          key: 'paste',
          label: 'Paste',
          detail: 'Clipboard',
          tooltip: 'Paste',
          accent: state.hasClipboardContent,
          enabled: true,
          onActivate: () => {
            drawingStore.pasteInternal();
            requestDismiss();
          },
          renderContent: () => <Icon name="paste" size={17} />,
        },
      ];
      return { slots: modeItems, pinLastToColorSlot: false };
    }
    const canRecolor =
      state.selectedStrokeIds.length > 0 ||
      state.selectedFillIds.length > 0 ||
      state.selectedShapeIds.length > 0 ||
      state.selectedTextIds.length > 0;

    const items: SlotDescriptor[] = [
      {
        key: 'cut',
        label: 'Cut',
        detail: 'Selection',
        tooltip: 'Cut Selection',
        enabled: hasSelection,
        onActivate: () => {
          drawingStore.cutSelected();
          requestDismiss();
        },
        renderContent: () => <Icon name="cut" size={17} />,
      },
      {
        key: 'copy',
        label: 'Copy',
        detail: 'Selection',
        tooltip: 'Copy Selection',
        enabled: hasSelection,
        onActivate: () => {
          drawingStore.copySelected();
          requestDismiss();
        },
        renderContent: () => <Icon name="copy" size={17} />,
      },
      {
        key: 'paste',
        label: 'Paste',
        detail: 'Clipboard',
        tooltip: 'Paste',
        accent: state.hasClipboardContent,
        enabled: true,
        onActivate: () => {
          drawingStore.pasteInternal();
          requestDismiss();
        },
        renderContent: () => <Icon name="paste" size={17} />,
      },
      {
        key: 'duplicate',
        label: 'Duplicate',
        detail: 'Selection',
        tooltip: 'Duplicate Selection',
        enabled: hasSelection,
        onActivate: () => {
          drawingStore.duplicateSelected();
          requestDismiss();
        },
        renderContent: () => <Icon name="duplicate" size={17} />,
      },
      {
        key: 'bringToFront',
        label: 'Front',
        detail: 'Hold: +1',
        tooltip: 'Bring to Front (hold for Bring Forward)',
        enabled: hasSelection,
        onActivate: () => {
          drawingStore.bringSelectedToFront();
          requestDismiss();
        },
        onLongPress: () => {
          drawingStore.bringSelectedForward();
        },
        renderContent: () => <Icon name="bringToFront" size={17} />,
      },
      {
        key: 'sendToBack',
        label: 'Back',
        detail: 'Hold: -1',
        tooltip: 'Send to Back (hold for Send Backward)',
        enabled: hasSelection,
        onActivate: () => {
          drawingStore.sendSelectedToBack();
          requestDismiss();
        },
        onLongPress: () => {
          drawingStore.sendSelectedBackward();
        },
        renderContent: () => <Icon name="sendToBack" size={17} />,
      },
      {
        key: 'enlarge',
        label: 'Enlarge',
        detail: 'Hold: -15%',
        tooltip: 'Enlarge +15% (hold to Shrink -15%)',
        enabled: hasSelection,
        onActivate: () => drawingStore.transformSelected(1.15, 0),
        onLongPress: () => drawingStore.transformSelected(0.85, 0),
        renderContent: () => <Icon name="zoomIn" size={17} />,
      },
      {
        key: 'rotate',
        label: 'Rotate',
        detail: '+15°',
        tooltip: 'Rotate +15°',
        enabled: hasSelection,
        onActivate: () => drawingStore.transformSelected(1.0, Math.PI / 12),
        renderContent: () => <Icon name="rotateCw" size={17} />,
      },
      {
        key: 'delete',
        label: 'Delete',
        detail: 'Selection',
        tooltip: 'Delete Selection',
        enabled: hasSelection,
        destructive: true,
        onActivate: () => {
          drawingStore.deleteSelected();
          requestDismiss();
        },
        renderContent: () => <Icon name="trash" size={17} />,
      },
      {
        key: 'recolor',
        label: 'Recolor',
        detail: 'Swatches',
        tooltip: 'Recolor Selection',
        enabled: canRecolor,
        opensSubRing: true,
        onActivate: () =>
          navigateOuter(
            { kind: 'colors', returnTo: outerMode },
            'forward'
          ),
        renderContent: () => <Icon name="palette" size={17} />,
      },
    ];
    return { slots: items, pinLastToColorSlot: true };
  }, [
    activePresetIndex,
    activeToolColor,
    activeToolPresets,
    isRecoloringSelection,
    navigateOuter,
    openColorPickerForSwatch,
    requestDismiss,
    outerMode,
    selectPreset,
    state.currentTool,
    state.editingTextSelection.end,
    state.editingTextSelection.start,
    state.eraserSettings.eraseTarget,
    state.eraserSettings.mode,
    state.eraserSettings.size,
    state.fillSettings.gapTolerance,
    state.fillSettings.opacity,
    state.fillSettings.opacityOptions,
    state.fillSettings.overlapMode,
    state.highlighterSettings.opacity,
    state.highlighterSettings.thickness,
    state.highlighterSettings.widthOptions,
    state.penSettings.thickness,
    state.penSettings.widthOptions,
    state.selectedFillIds.length,
    state.selectedShapeIds.length,
    state.selectedStrokeIds.length,
    state.selectedTextIds.length,
    state.shapeSettings.connectorStyle,
    state.shapeSettings.endArrowhead,
    state.shapeSettings.isFilled,
    state.shapeSettings.kind,
    state.shapeSettings.lineWidth,
    state.shapeSettings.startArrowhead,
    state.shapeSettings.strokeDash,
    state.shapeSettings.widthOptions,
    state.sharpieSettings.thickness,
    state.sharpieSettings.widthOptions,
    state.textSettings.sizeOptions,
    triggerEyedropperOrPicker,
    open,
  ]);
  if (open) {
    lastOuterRef.current = outerRing;
  }

  const innerSectors = useMemo(
    () =>
      computeRadialSectors(
        innerRing.slots.length,
        innerRing.pinLastToColorSlot,
        RADIAL_RING_RADIUS
      ),
    [innerRing.slots.length, innerRing.pinLastToColorSlot]
  );

  const outerSectors = useMemo(
    () =>
      computeRadialSectors(
        outerRing.slots.length,
        outerRing.pinLastToColorSlot,
        RADIAL_SUBMENU_RING_RADIUS
      ),
    [outerRing.slots.length, outerRing.pinLastToColorSlot]
  );

  // Sync React `open` prop with the native Popover top-layer element (`popover="manual"`)
  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (open) {
      // Selection-aware opening: if items are selected, show Select actions on the outer ring
      const initialMode: OuterRingMode = drawingStore.hasSelection
        ? { kind: 'toolOptions', showSelectionActions: true }
        : { kind: 'toolOptions' };
      setNavDir('none');
      setOuterMode(initialMode);
      setHoveredHit(null);
      setHoveredSatellite(null);
      setScrubReadout(null);
      setFlickActive(flickGesture);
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
        const activeBtn = el.querySelector<HTMLButtonElement>('button.radial-slot.active:not(:disabled)');
        const firstBtn = activeBtn ?? el.querySelector<HTMLButtonElement>('button:not(:disabled)');
        firstBtn?.focus({ preventScroll: true });
      });
    } else {
      setFlickActive(false);
      void closePopoverAnimated(el);
    }
  }, [open, anchor.x, anchor.y, flickGesture, closePopoverAnimated]);

  // Marking-menu press-and-flick tracking across concentric inner & outer rings while right-click is held
  useEffect(() => {
    if (!open || !flickActive) return;

    const onPointerMove = (e: PointerEvent) => {
      const dx = e.clientX - clamped.x;
      const dy = e.clientY - clamped.y;
      setHoveredHit(hitTestConcentricRadial(dx, dy, innerSectors, outerSectors));
    };

    const onPointerUp = (e: PointerEvent) => {
      const dx = e.clientX - clamped.x;
      const dy = e.clientY - clamped.y;
      const hit = hitTestConcentricRadial(dx, dy, innerSectors, outerSectors);
      setFlickActive(false);

      if (hit) {
        const targetSlots = hit.ring === 'inner' ? innerRing.slots : outerRing.slots;
        const target = targetSlots[hit.index];
        if (target && (target.enabled ?? true)) {
          e.preventDefault();
          e.stopPropagation();
          target.onActivate();
        }
      }
      // If released inside the center dead-zone (hit === null), stay open in click/tap mode!
    };

    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    return () => {
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
    };
  }, [open, flickActive, clamped.x, clamped.y, innerSectors, outerSectors, innerRing.slots, outerRing.slots]);

  // Outside click dismiss (allows draw-through to canvas!) + Keyboard shortcuts while open
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: PointerEvent) => {
      // Ignore right-click down that opened the palette
      if (e.button === 2) return;
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        requestDismiss();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestDismiss();
        return;
      }
      if (e.key === 'Backspace' || e.key === 'ArrowLeft') {
        e.preventDefault();
        if (outerMode.kind === 'colors') {
          navigateOuter(outerMode.returnTo, 'back');
        } else if (outerMode.kind === 'shapeStyle' || outerMode.showSelectionActions) {
          navigateOuter({ kind: 'toolOptions' }, 'back');
        } else {
          requestDismiss();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) drawingStore.redo();
        else drawingStore.undo();
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        const candidate = outerRing.slots[idx] ?? innerRing.slots[idx];
        if (candidate && (candidate.enabled ?? true)) {
          e.preventDefault();
          candidate.onActivate();
        }
      }
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, outerMode, innerRing.slots, outerRing.slots, navigateOuter, requestDismiss]);

  // Scroll-wheel / trackpad scrubbing for active tool's primary parameter
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? -e.deltaY : e.deltaX;
      if (Math.abs(delta) < 1) return;
      const dir = delta > 0 ? 1 : -1;

      switch (state.currentTool) {
        case 'pen': {
          const next = Math.round(Math.min(20, Math.max(0.5, state.penSettings.thickness + dir * 0.5)) * 2) / 2;
          drawingStore.setPenThickness(next);
          showScrubFeedback({
            label: 'Pen Width',
            detail: `${next} pt`,
            dotSize: Math.min(22, 5 + next * 3),
            color: colorToCss(drawingStore.activePenColor),
          });
          break;
        }
        case 'sharpie': {
          const next = Math.round(Math.min(24, Math.max(1, state.sharpieSettings.thickness + dir * 1)) * 2) / 2;
          drawingStore.setSharpieThickness(next);
          showScrubFeedback({
            label: 'Sharpie',
            detail: `${next} pt`,
            dotSize: Math.min(22, 5 + next * 1.5),
            color: colorToCss(drawingStore.activeSharpieColor),
          });
          break;
        }
        case 'highlighter': {
          const next = Math.round(Math.min(60, Math.max(6, state.highlighterSettings.thickness + dir * 2)));
          drawingStore.setHighlighterThickness(next);
          showScrubFeedback({
            label: 'Highlighter',
            detail: `${next} pt`,
            dotSize: Math.min(22, 6 + next * 0.35),
            color: colorToCss(drawingStore.activeHighlighterColor, state.highlighterSettings.opacity),
          });
          break;
        }
        case 'eraser': {
          const next = Math.min(80, Math.max(6, Math.round(state.eraserSettings.size + dir * 4)));
          drawingStore.setEraserSettings({ size: next });
          showScrubFeedback({
            label: 'Eraser',
            detail: `${next} px`,
            dotSize: Math.min(24, next * 0.32 + 6),
          });
          break;
        }
        case 'fill': {
          const next = Math.round(Math.min(1, Math.max(0.1, state.fillSettings.opacity + dir * 0.05)) * 20) / 20;
          drawingStore.setFillSettings({ opacity: next });
          showScrubFeedback({
            label: 'Opacity',
            detail: `${Math.round(next * 100)}%`,
            color: colorToCss(drawingStore.activeFillColor, next),
            dotSize: 16,
          });
          break;
        }
        case 'shape': {
          const next = Math.round(Math.min(20, Math.max(0.5, state.shapeSettings.lineWidth + dir * 0.5)) * 2) / 2;
          drawingStore.setShapeSettings({ lineWidth: next });
          showScrubFeedback({
            label: 'Shape Width',
            detail: `${next} pt`,
            dotSize: Math.min(22, 5 + next * 3),
            color: colorToCss(drawingStore.activeShapeColor),
          });
          break;
        }
        case 'text': {
          const next = Math.min(72, Math.max(10, Math.round(drawingStore.activeTextFontSize + dir * 2)));
          drawingStore.setTextFontSize(next);
          showScrubFeedback({
            label: 'Font Size',
            detail: `${next} pt`,
          });
          break;
        }
        default:
          break;
      }
    },
    [
      showScrubFeedback,
      state.currentTool,
      state.eraserSettings.size,
      state.fillSettings.opacity,
      state.highlighterSettings.opacity,
      state.highlighterSettings.thickness,
      state.penSettings.thickness,
      state.shapeSettings.lineWidth,
      state.sharpieSettings.thickness,
    ]
  );

  // Center Hub back/dismiss action & live readout content
  const centerBackText =
    outerMode.kind === 'colors'
      ? backLabel(outerMode.returnTo, state.currentTool)
      : outerMode.kind === 'shapeStyle'
      ? 'Shapes'
      : outerMode.showSelectionActions
      ? RING_TOOLBAR_META[state.currentTool === 'select' ? 'pointer' : state.currentTool]?.title ?? 'Tools'
      : null;

  const handleCenterClick = () => {
    if (outerMode.kind === 'colors') {
      navigateOuter(outerMode.returnTo, 'back');
    } else if (outerMode.kind === 'shapeStyle' || outerMode.showSelectionActions) {
      navigateOuter({ kind: 'toolOptions' }, 'back');
    } else {
      requestDismiss();
    }
  };

  const hoveredSlot = hoveredHit
    ? (hoveredHit.ring === 'inner' ? innerRing.slots : outerRing.slots)[hoveredHit.index] ?? null
    : null;

  const renderCenterHubContent = () => {
    if (scrubReadout) {
      return (
        <span className="radial-hub-readout">
          {scrubReadout.dotSize ? (
            <span
              className="radial-hub-dot"
              style={{
                width: Math.min(18, scrubReadout.dotSize),
                height: Math.min(18, scrubReadout.dotSize),
                backgroundColor: scrubReadout.color ?? 'currentColor',
              }}
            />
          ) : null}
          <span className="radial-hub-detail strong">{scrubReadout.detail}</span>
        </span>
      );
    }

    if (hoveredSatellite) {
      return (
        <span className="radial-hub-readout">
          <span className="radial-hub-title">
            {hoveredSatellite === 'undo' ? 'Undo' : 'Redo'}
          </span>
          <span className="radial-hub-detail">
            {hoveredSatellite === 'undo'
              ? state.canUndo
                ? 'Step back'
                : 'Empty'
              : state.canRedo
              ? 'Step fwd'
              : 'Empty'}
          </span>
        </span>
      );
    }

    if (hoveredSlot) {
      return (
        <span className="radial-hub-readout">
          {centerBackText && (
            <span className="radial-hub-back-hint" aria-hidden="true">
              <Icon name="chevronLeft" size={10} />
            </span>
          )}
          {hoveredSlot.previewColor && !hoveredSlot.previewDotSize && (
            <span
              className="radial-hub-swatch"
              style={{ backgroundColor: hoveredSlot.previewColor }}
            />
          )}
          {hoveredSlot.previewDotSize && (
            <span
              className="radial-hub-dot"
              style={{
                width: Math.min(16, hoveredSlot.previewDotSize * 0.8),
                height: Math.min(16, hoveredSlot.previewDotSize * 0.8),
                backgroundColor: hoveredSlot.previewColor ?? 'currentColor',
              }}
            />
          )}
          <span className="radial-hub-title">{hoveredSlot.label}</span>
          {hoveredSlot.detail && <span className="radial-hub-detail">{hoveredSlot.detail}</span>}
        </span>
      );
    }

    if (centerBackText) {
      return (
        <>
          <Icon name="chevronLeft" size={14} />
          <span className="radial-hub-back-label">{centerBackText}</span>
        </>
      );
    }

    return <Icon name="close" size={15} />;
  };

  // Satellite arc icon coordinates outside the outer submenu ring (radius 164, midpoints 135 deg & 45 deg)
  const satRadius = RADIAL_SUBMENU_OUTER_RADIUS + 16;
  const undoAngle = (135 * Math.PI) / 180;
  const redoAngle = (45 * Math.PI) / 180;
  const undoPos = {
    x: RADIAL_CENTER + Math.cos(undoAngle) * satRadius,
    y: RADIAL_CENTER + Math.sin(undoAngle) * satRadius,
  };
  const redoPos = {
    x: RADIAL_CENTER + Math.cos(redoAngle) * satRadius,
    y: RADIAL_CENTER + Math.sin(redoAngle) * satRadius,
  };

  const animClass =
    navDir === 'forward'
      ? 'radial-enter-forward'
      : navDir === 'back'
      ? 'radial-enter-back'
      : '';

  return (
    <div
      ref={popoverRef}
      id={popoverId}
      {...({ popover: 'manual' } as Record<string, string>)}
      className={`radial-palette-popover ${fallbackOpen ? 'radial-fallback-open' : ''}`}
      style={{ left: `${clamped.x}px`, top: `${clamped.y}px` }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={handleWheel}
    >
      <input
        ref={colorInputRef}
        type="color"
        className="sr-only"
        aria-label="Custom swatch color"
        onChange={(e) => {
          const idx = editingSwatchIndexRef.current;
          if (idx === null) return;
          updateCurrentToolPresetColor(idx, hexToColor(e.target.value));
        }}
      />

      <div
        className="radial-shell"
        {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}
        aria-label="Radial Tool Palette"
      >
        {/* Integrated Curved Satellite Undo & Redo Wings */}
        <svg
          className="radial-satellites-svg"
          width={RADIAL_SHELL_SIZE}
          height={RADIAL_SHELL_SIZE}
          viewBox={`0 0 ${RADIAL_SHELL_SIZE} ${RADIAL_SHELL_SIZE}`}
          aria-hidden="true"
        >
          <path
            className={`radial-satellite-arc ${!state.canUndo ? 'disabled' : ''} ${
              hoveredSatellite === 'undo' ? 'hovered' : ''
            }`}
            d={satelliteArcPath(RADIAL_CENTER, RADIAL_CENTER, satRadius, 118, 152)}
            onPointerEnter={() => setHoveredSatellite('undo')}
            onPointerLeave={() => setHoveredSatellite((s) => (s === 'undo' ? null : s))}
            onClick={() => {
              if (state.canUndo) drawingStore.undo();
            }}
          />
          <path
            className={`radial-satellite-arc ${!state.canRedo ? 'disabled' : ''} ${
              hoveredSatellite === 'redo' ? 'hovered' : ''
            }`}
            d={satelliteArcPath(RADIAL_CENTER, RADIAL_CENTER, satRadius, 28, 62)}
            onPointerEnter={() => setHoveredSatellite('redo')}
            onPointerLeave={() => setHoveredSatellite((s) => (s === 'redo' ? null : s))}
            onClick={() => {
              if (state.canRedo) drawingStore.redo();
            }}
          />
        </svg>

        <button
          type="button"
          className="radial-satellite-btn"
          style={{ left: `${undoPos.x}px`, top: `${undoPos.y}px` }}
          disabled={!state.canUndo}
          data-tooltip="Undo"
          aria-label="Undo"
          onPointerEnter={() => setHoveredSatellite('undo')}
          onPointerLeave={() => setHoveredSatellite((s) => (s === 'undo' ? null : s))}
          onClick={() => drawingStore.undo()}
        >
          <Icon name="undo" size={14} />
        </button>

        <button
          type="button"
          className="radial-satellite-btn"
          style={{ left: `${redoPos.x}px`, top: `${redoPos.y}px` }}
          disabled={!state.canRedo}
          data-tooltip="Redo"
          aria-label="Redo"
          onPointerEnter={() => setHoveredSatellite('redo')}
          onPointerLeave={() => setHoveredSatellite((s) => (s === 'redo' ? null : s))}
          onClick={() => drawingStore.redo()}
        >
          <Icon name="redo" size={14} />
        </button>

        {/* Concentric Liquid Glass Two-Ring Palette: Inner Tools Ring + Outer Submenu Ring */}
        <div className="radial-ring">
          <div className="radial-donut-backdrop" aria-hidden="true" />
          <div className="radial-donut-rim outer" aria-hidden="true" />
          <div className="radial-donut-rim submenu-inner" aria-hidden="true" />
          <div className="radial-donut-rim tools-outer" aria-hidden="true" />
          <div className="radial-donut-rim inner" aria-hidden="true" />

          {(() => {
            const bindSlotHandlers = (
              ringKind: 'inner' | 'outer',
              idx: number,
              slot: SlotDescriptor,
              enabled: boolean
            ) => ({
              onPointerEnter: () => setHoveredHit({ ring: ringKind, index: idx }),
              onPointerLeave: () =>
                setHoveredHit((h) =>
                  h && h.ring === ringKind && h.index === idx ? null : h
                ),
              onPointerDown: (e: React.PointerEvent) => {
                if (!enabled || e.button !== 0) return;
                longPressFiredRef.current = false;
                if (slot.onLongPress) {
                  clearLongPress();
                  longPressTimerRef.current = window.setTimeout(() => {
                    longPressFiredRef.current = true;
                    slot.onLongPress?.();
                  }, 320);
                }
              },
              onPointerUp: () => clearLongPress(),
              onPointerCancel: () => clearLongPress(),
              onClick: () => {
                if (!enabled) return;
                if (longPressFiredRef.current) {
                  longPressFiredRef.current = false;
                  return;
                }
                slot.onActivate();
              },
              onContextMenu: slot.onContextMenu,
            });

            const renderWedges = (
              ringKind: 'inner' | 'outer',
              ringSlots: SlotDescriptor[],
              ringSectors: RadialSector[],
              rInner: number,
              rOuter: number
            ) =>
              ringSlots.map((slot, idx) => {
                const sec = ringSectors[idx];
                if (!sec) return null;
                const enabled = slot.enabled ?? true;
                const isHovered =
                  hoveredHit?.ring === ringKind && hoveredHit.index === idx;
                const pathD = annularWedgePath(
                  RADIAL_SUBMENU_OUTER_RADIUS,
                  RADIAL_SUBMENU_OUTER_RADIUS,
                  rInner + 2,
                  rOuter - 2,
                  sec.startAngle,
                  sec.endAngle
                );
                return (
                  <path
                    key={`${ringKind}-wedge-${slot.key}`}
                    d={pathD}
                    className={`radial-wedge ${slot.active ? 'active' : ''} ${
                      slot.accent ? 'accent' : ''
                    } ${isHovered ? 'hovered' : ''} ${slot.destructive ? 'destructive' : ''} ${
                      !enabled ? 'disabled' : ''
                    }`}
                    {...bindSlotHandlers(ringKind, idx, slot, enabled)}
                  />
                );
              });

            const renderButtons = (
              ringKind: 'inner' | 'outer',
              ringSlots: SlotDescriptor[],
              ringSectors: RadialSector[]
            ) =>
              ringSlots.map((slot, idx) => {
                const sec = ringSectors[idx];
                if (!sec) return null;
                const enabled = slot.enabled ?? true;
                const isHovered =
                  hoveredHit?.ring === ringKind && hoveredHit.index === idx;
                return (
                  <button
                    key={`${ringKind}-${slot.key}`}
                    type="button"
                    disabled={!enabled}
                    className={`radial-slot ${ringKind} ${slot.active ? 'active' : ''} ${
                      slot.accent ? 'accent' : ''
                    } ${isHovered ? 'hovered' : ''} ${slot.destructive ? 'destructive' : ''}`}
                    style={{ transform: `translate(${sec.x}px, ${sec.y}px)` }}
                    data-tooltip={slot.tooltip}
                    aria-label={slot.tooltip}
                    aria-pressed={slot.active ? true : undefined}
                    {...bindSlotHandlers(ringKind, idx, slot, enabled)}
                  >
                    {slot.renderContent()}
                  </button>
                );
              });

            return (
              <>
                <svg
                  className="radial-wedges-svg"
                  width={RADIAL_SUBMENU_RING_DIAMETER}
                  height={RADIAL_SUBMENU_RING_DIAMETER}
                  viewBox={`0 0 ${RADIAL_SUBMENU_RING_DIAMETER} ${RADIAL_SUBMENU_RING_DIAMETER}`}
                >
                  <g className="radial-inner-wedges">
                    {renderWedges(
                      'inner',
                      innerRing.slots,
                      innerSectors,
                      RADIAL_INNER_RADIUS,
                      RADIAL_OUTER_RADIUS
                    )}
                  </g>
                  <g key={`w-${outerModeKey(outerMode)}`} className="radial-outer-wedges">
                    {renderWedges(
                      'outer',
                      outerRing.slots,
                      outerSectors,
                      RADIAL_SUBMENU_INNER_RADIUS,
                      RADIAL_SUBMENU_OUTER_RADIUS
                    )}
                  </g>
                </svg>

                <div className="radial-slots-layer radial-inner-ring">
                  {renderButtons('inner', innerRing.slots, innerSectors)}
                </div>

                <div
                  key={outerModeKey(outerMode)}
                  className={`radial-slots-layer radial-outer-ring ${animClass}`}
                >
                  {renderButtons('outer', outerRing.slots, outerSectors)}
                </div>
              </>
            );
          })()}

          {/* Live Context-Aware Center Hub */}
          <button
            type="button"
            className={`radial-center-hub ${
              centerBackText || hoveredSlot || hoveredSatellite || scrubReadout
                ? 'radial-center-expanded'
                : 'radial-center-close'
            }`}
            data-tooltip={centerBackText ? `Back to ${centerBackText}` : 'Dismiss Palette'}
            aria-label={centerBackText ? `Back to ${centerBackText}` : 'Dismiss Palette'}
            onClick={handleCenterClick}
          >
            {renderCenterHubContent()}
          </button>
        </div>
      </div>
    </div>
  );
});
