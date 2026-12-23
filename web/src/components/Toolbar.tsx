import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { drawingStore, shallowEqual, useDrawingSelector } from '../store/drawingStore';
import {
  colorToCss,
  isSelectionTool,
  TOOLBAR_PRESETS,
  type CanvasBackground,
  type CodableColor,
  type PDFZoomMode,
  type Tool,
  type ToolbarDockEdge,
  type ToolbarDragAction,
  type ToolbarItemCategory,
  type ToolbarItemID,
  type ToolbarPresetID,
} from '../types/model';
import { Icon, SealShieldIcon, type IconName } from './Icons';
import type { PDFDigitalSignatureStatus } from '../engine/pdfDigitalSignature';
import { parsePDFPageQuery } from './PDFNavigation';

/**
 * Evaluates whether dragging the floating toolbar should tuck it into an edge.
 * Returns the target dock edge when armed to tuck, or `null` to spring back.
 */
export function evaluateToolbarEdgeTuck(
  dockEdge: ToolbarDockEdge,
  dx: number,
  dy: number,
  pointerX: number,
  pointerY: number,
  containerWidth: number,
  containerHeight: number
): ToolbarDockEdge | null {
  const pushThreshold = 26;
  const nearCurrentEdge = 18;
  const minCurrentDrag = 12;
  const otherEdgeMargin = 24;
  const minCrossDrag = 44;

  if (dockEdge === 'top') {
    if (dy <= -pushThreshold || (dy <= -minCurrentDrag && pointerY <= nearCurrentEdge)) {
      return 'top';
    }
  } else if (dockEdge === 'bottom') {
    if (
      dy >= pushThreshold ||
      (dy >= minCurrentDrag && containerHeight > 0 && pointerY >= containerHeight - nearCurrentEdge)
    ) {
      return 'bottom';
    }
  } else if (dockEdge === 'left') {
    if (dx <= -pushThreshold || (dx <= -minCurrentDrag && pointerX <= nearCurrentEdge)) {
      return 'left';
    }
  } else if (dockEdge === 'right') {
    if (
      dx >= pushThreshold ||
      (dx >= minCurrentDrag && containerWidth > 0 && pointerX >= containerWidth - nearCurrentEdge)
    ) {
      return 'right';
    }
  }

  if (Math.hypot(dx, dy) < minCrossDrag || containerWidth <= 0 || containerHeight <= 0) {
    return null;
  }
  const candidates: Array<{ edge: ToolbarDockEdge; dist: number }> = [
    { edge: 'top', dist: pointerY },
    { edge: 'bottom', dist: containerHeight - pointerY },
    { edge: 'left', dist: pointerX },
    { edge: 'right', dist: containerWidth - pointerX },
  ];
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0].dist <= otherEdgeMargin ? candidates[0].edge : null;
}

/**
 * Distinguishes pushing past an edge to tuck vs. dropping into a snap zone to re-dock open.
 */
export function evaluateToolbarDragAction(
  dockEdge: ToolbarDockEdge,
  dx: number,
  dy: number,
  pointerX: number,
  pointerY: number,
  containerWidth: number,
  containerHeight: number
): ToolbarDragAction {
  const tuckEdge = evaluateToolbarEdgeTuck(
    dockEdge,
    dx,
    dy,
    pointerX,
    pointerY,
    containerWidth,
    containerHeight
  );
  if (tuckEdge) {
    return { kind: 'tuck', edge: tuckEdge };
  }
  const minDockDrag = 36;
  const snapBand = 96;
  if (Math.hypot(dx, dy) < minDockDrag || containerWidth <= 0 || containerHeight <= 0) {
    return { kind: 'none' };
  }
  const candidates: Array<{ edge: ToolbarDockEdge; dist: number }> = [
    { edge: 'top', dist: pointerY },
    { edge: 'bottom', dist: containerHeight - pointerY },
    { edge: 'left', dist: pointerX },
    { edge: 'right', dist: containerWidth - pointerX },
  ];
  candidates.sort((a, b) => a.dist - b.dist);
  return candidates[0].dist <= snapBand
    ? { kind: 'dock', edge: candidates[0].edge }
    : { kind: 'none' };
}

export type ActivePDFSubBar = 'none' | 'pages' | 'viewOptions';

interface ToolbarProps {
  settingsTool: Tool | null;
  setSettingsTool: (t: Tool | null) => void;
  showScenes: boolean;
  setShowScenes: (v: boolean | ((prev: boolean) => boolean)) => void;
  showPDFSidebar: boolean;
  onTogglePDFSidebar: () => void;
  activePDFSubBar?: ActivePDFSubBar;
  onTogglePDFSubBar?: (bar: 'pages' | 'viewOptions') => void;
  onClosePDFSubBar?: () => void;
  onTogglePDFAnnotate?: () => void;
  pageJumpFocusTrigger?: number;
  showPDFSearch?: boolean;
  onOpenPDFSearch?: () => void;
  onOpenSignatureModal?: () => void;
  onOpenPageOrganizer?: () => void;
  onOpenSlideshow?: () => void;
  onRotateCurrentPage?: () => void;
  onOpenInspector?: () => void;
  pdfSignatureStatus?: PDFDigitalSignatureStatus | null;
  pdfSignatureCount?: number;
  onOpenDigitalSignatures?: () => void;
  onOpenDigitalSignModal?: () => void;
  onPrintPDF?: () => void;
  onOpenExportOptions?: () => void;
  showMore: boolean;
  setShowMore: (v: boolean | ((prev: boolean) => boolean)) => void;
  isCustomizing: boolean;
  setIsCustomizing: (v: boolean) => void;
  hasActiveBoard: boolean;
  onHome: () => void;
  onImportImage: () => void;
  onOpenWB: () => void;
  onExportWB: () => void;
  onExportPNG: () => void;
  onExportJPEG: () => void;
  onExportPDF: () => void;
  onRenameTissue: () => void;
  onClearConfirm: () => void;
  onShowHelp: () => void;
  onShowAbout: () => void;
  onShowSettings: () => void;
  onShowToolbarSettings?: () => void;
}

const ITEM_META: Record<ToolbarItemID, { title: string; icon: IconName; tool?: Tool }> = {
  pen: { title: 'Pen (P)', icon: 'pen', tool: 'pen' },
  sharpie: { title: 'Sharpie (S)', icon: 'sharpie', tool: 'sharpie' },
  highlighter: { title: 'Highlighter (M)', icon: 'highlighter', tool: 'highlighter' },
  fill: { title: 'Fill (F)', icon: 'fill', tool: 'fill' },
  shape: { title: 'Shapes (R)', icon: 'shape', tool: 'shape' },
  text: { title: 'Text (T)', icon: 'text', tool: 'text' },
  eraser: { title: 'Eraser (E)', icon: 'eraser', tool: 'eraser' },
  pointer: { title: 'Select (V)', icon: 'pointer', tool: 'pointer' },
  select: { title: 'Lasso (⇧S)', icon: 'select', tool: 'select' },
  scenes: { title: 'Scenes', icon: 'scenes' },
  home: { title: 'Home', icon: 'home' },
  undo: { title: 'Undo', icon: 'undo' },
  redo: { title: 'Redo', icon: 'redo' },
  clear: { title: 'Clear / Delete', icon: 'trash' },
  cut: { title: 'Cut', icon: 'cut' },
  copy: { title: 'Copy', icon: 'copy' },
  paste: { title: 'Paste', icon: 'paste' },
  bringToFront: { title: 'Bring to Front', icon: 'bringToFront' },
  sendToBack: { title: 'Send to Back', icon: 'sendToBack' },
  importImage: { title: 'Import Image', icon: 'image' },
  center: { title: 'Center Canvas', icon: 'center' },
  fitContent: { title: 'Fit All Content', icon: 'fit' },
  darkMode: { title: 'Theme', icon: 'moon' },
  warmPaper: { title: 'Warm Paper', icon: 'warmPaper' },
  renameTissue: { title: 'Rename Board', icon: 'rename' },
  singleTapOptions: { title: 'Single-Tap Options', icon: 'handTap' },
  pencilOnly: { title: 'Stylus Only', icon: 'pencilOnly' },
  exportWB: { title: 'Save .wb', icon: 'saveWB' },
  exportPNG: { title: 'Export PNG', icon: 'exportPNG' },
  exportJPEG: { title: 'Export JPEG', icon: 'exportJPEG' },
  exportPDF: { title: 'Export PDF', icon: 'exportPDF' },
  openFile: { title: 'Open .wb', icon: 'openFile' },
  help: { title: 'Help & Shortcuts', icon: 'help' },
  about: { title: 'About Whiteboard', icon: 'about' },
};

const ToolbarPDFZoomModeButton: React.FC<{
  zoomMode: PDFZoomMode;
  zoomLocked: boolean;
  zoomLockedTip: string;
}> = React.memo(({ zoomMode, zoomLocked, zoomLockedTip }) => {
  const zoomPct = useDrawingSelector((s) => Math.round(s.zoomDisplayScale * 100));
  const zoomModeTooltip = zoomLocked
    ? zoomLockedTip
    : zoomMode === 'fitHeight'
      ? `Fit Height (${zoomPct}%) — Click for Fit Width`
      : zoomMode === 'fitWidth'
        ? `Fit Width (${zoomPct}%) — Click for Free Zoom`
        : `Free Zoom (${zoomPct}%) — Click for Fit Height`;

  return (
    <button
      type="button"
      className={`toolbar-zoom-pct-btn ${zoomMode !== 'free' ? 'subtle-active' : ''}`}
      disabled={zoomLocked}
      data-tooltip={zoomModeTooltip}
      title={zoomLocked ? zoomLockedTip : undefined}
      aria-label={zoomModeTooltip}
      onClick={() => drawingStore.cyclePDFZoomMode()}
    >
      {zoomMode === 'fitHeight' ? (
        <Icon name="arrowsV" size={15} />
      ) : zoomMode === 'fitWidth' ? (
        <Icon name="arrowsH" size={15} />
      ) : (
        <span>{zoomPct}%</span>
      )}
    </button>
  );
});

const ITEM_CATEGORY: Record<ToolbarItemID, ToolbarItemCategory> = {
  pen: 'drawing',
  sharpie: 'drawing',
  highlighter: 'drawing',
  fill: 'drawing',
  shape: 'drawing',
  text: 'drawing',
  eraser: 'drawing',
  pointer: 'drawing',
  select: 'drawing',
  undo: 'edit',
  redo: 'edit',
  clear: 'edit',
  cut: 'edit',
  copy: 'edit',
  paste: 'edit',
  bringToFront: 'edit',
  sendToBack: 'edit',
  exportWB: 'export',
  exportPNG: 'export',
  exportJPEG: 'export',
  exportPDF: 'export',
  scenes: 'canvas',
  home: 'canvas',
  importImage: 'canvas',
  center: 'canvas',
  fitContent: 'canvas',
  darkMode: 'canvas',
  warmPaper: 'canvas',
  renameTissue: 'canvas',
  singleTapOptions: 'canvas',
  pencilOnly: 'canvas',
  openFile: 'canvas',
  help: 'canvas',
  about: 'canvas',
};

const CATEGORY_LABELS: Array<{ id: ToolbarItemCategory; label: string }> = [
  { id: 'drawing', label: 'Drawing' },
  { id: 'edit', label: 'Edit & History' },
  { id: 'canvas', label: 'Canvas & View' },
  { id: 'export', label: 'Export' },
];

const TOOL_TO_ITEM_ID: Record<Tool, ToolbarItemID> = {
  pen: 'pen',
  sharpie: 'sharpie',
  highlighter: 'highlighter',
  fill: 'fill',
  shape: 'shape',
  text: 'text',
  eraser: 'eraser',
  pointer: 'pointer',
  select: 'pointer',
};

function contrastOnColor(c: { r: number; g: number; b: number }): string {
  const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  return lum > 0.6 ? '#000000' : '#ffffff';
}

function strokeIconDisplayColor(c: CodableColor, isDark: boolean): CodableColor {
  const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  const sat = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  if (!isDark && lum > 0.72) {
    const targetLum = sat < 0.18 ? 0.45 : 0.62;
    const scale = Math.min(1, targetLum / Math.max(lum, 0.01));
    return { ...c, r: c.r * scale, g: c.g * scale, b: c.b * scale };
  }
  if (isDark && lum < 0.22) {
    const t = (0.38 - lum) / Math.max(1 - lum, 0.01);
    return {
      ...c,
      r: c.r + (1 - c.r) * t,
      g: c.g + (1 - c.g) * t,
      b: c.b + (1 - c.b) * t,
    };
  }
  return c;
}

export const Toolbar: React.FC<ToolbarProps> = React.memo((props) => {
  const state = useDrawingSelector(
    (s) => ({
      activePDFOverlayTool: s.activePDFOverlayTool,
      appSettings: s.appSettings,
      canRedo: s.canRedo,
      canUndo: s.canUndo,
      currentPDFPageIndex: s.currentPDFPageIndex,
      currentTool: s.currentTool,
      lastSelectionTool: s.lastSelectionTool,
      isEditingText: s.isEditingText,
      isPDFAnnotationMode: s.isPDFAnnotationMode,
      isPDFZoomLocked: s.isPDFZoomLocked,
      isPDFMode: s.pdfDocument !== null,
      pdfPageCount: s.pdfDocument?.pageSizes.length ?? 0,
      pdfScrollMode: s.pdfDocument?.scrollMode ?? 'continuous',
      pdfAppearance: s.pdfDocument?.appearance ?? 'original',
      pdfBookmarks: s.pdfDocument?.bookmarks,
      pdfZoomMode: s.pdfZoomMode,
      pinnedToolbarItems: s.pinnedToolbarItems,
      scenesCount: s.scenes.length,
      hasSelection:
        s.selectedStrokeIds.length > 0 ||
        s.selectedFillIds.length > 0 ||
        s.selectedImageIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0,
      isImageOnlySelection:
        s.selectedImageIds.length > 0 &&
        s.selectedStrokeIds.length === 0 &&
        s.selectedFillIds.length === 0 &&
        s.selectedShapeIds.length === 0 &&
        s.selectedTextIds.length === 0,
      isEmptyCanvas:
        s.strokes.length === 0 &&
        s.fills.length === 0 &&
        s.placedImages.length === 0 &&
        s.shapes.length === 0 &&
        s.textLabels.length === 0,
      sessionStylusMode: s.sessionStylusMode,
      penPresetIndex: s.penPresetIndex,
      sharpiePresetIndex: s.sharpiePresetIndex,
      highlighterPresetIndex: s.highlighterPresetIndex,
      fillPresetIndex: s.fillPresetIndex,
      shapePresetIndex: s.shapePresetIndex,
      textPresetIndex: s.textPresetIndex,
      penSettings: s.penSettings,
      sharpieSettings: s.sharpieSettings,
      highlighterSettings: s.highlighterSettings,
      fillSettings: s.fillSettings,
      eraserSettings: s.eraserSettings,
      shapeSettings: s.shapeSettings,
      textSettings: s.textSettings,
    }),
    shallowEqual
  );
  const [draggedItem, setDraggedItem] = useState<ToolbarItemID | null>(null);
  const [dropTargetItem, setDropTargetItem] = useState<ToolbarItemID | null>(null);
  const [trayDropActive, setTrayDropActive] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDraggingBar, setIsDraggingBar] = useState(false);
  const [dragAction, setDragAction] = useState<ToolbarDragAction>({ kind: 'none' });
  const [longPressArmedItem, setLongPressArmedItem] = useState<ToolbarItemID | null>(null);
  const longPressActiveRef = useRef(false);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (props.isCustomizing || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target && target.closest('input, select, textarea')) return;

    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const initialEdge = state.appSettings.toolbarDockEdge;
    const pinnedEl =
      !isPDFMode && target
        ? (target.closest('[data-toolbar-item]') as HTMLElement | null)
        : null;
    const pinnedItem = (pinnedEl?.dataset.toolbarItem as ToolbarItemID | undefined) ?? null;

    let mode: 'idle' | 'bar-drag' | 'customize-armed' | 'customize-drag' = 'idle';
    let longPressTimer: number | null = null;
    let latestAction: ToolbarDragAction = { kind: 'none' };
    let latestDropTarget: ToolbarItemID | null = null;
    let latestOverTray = false;

    const clearLongPressTimer = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const updateCustomizeDropTarget = (clientX: number, clientY: number) => {
      const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const trayEl = hit?.closest('.customize-tray') ?? null;
      const overTray = Boolean(trayEl);
      if (overTray !== latestOverTray) {
        latestOverTray = overTray;
        setTrayDropActive(overTray);
      }
      const chipEl = hit?.closest('[data-customize-chip]') as HTMLElement | null;
      const chipItem = (chipEl?.dataset.customizeChip as ToolbarItemID | undefined) ?? null;
      const nextTarget =
        !overTray && chipItem && chipItem !== pinnedItem ? chipItem : null;
      if (nextTarget !== latestDropTarget) {
        latestDropTarget = nextTarget;
        setDropTargetItem(nextTarget);
      }
    };

    if (pinnedItem) {
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        if (mode !== 'idle') return;
        mode = 'customize-armed';
        longPressActiveRef.current = true;
        suppressClickRef.current = true;
        setLongPressArmedItem(pinnedItem);
      }, 350);
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (mode === 'idle') {
        if (Math.hypot(dx, dy) < 10) return;
        clearLongPressTimer();
        mode = 'bar-drag';
        suppressClickRef.current = true;
        setIsDraggingBar(true);
      } else if (mode === 'customize-armed') {
        if (Math.hypot(dx, dy) < 4) return;
        mode = 'customize-drag';
        setLongPressArmedItem(null);
        props.setSettingsTool(null);
        props.setShowScenes(false);
        props.setShowMore(false);
        props.setIsCustomizing(true);
        setDraggedItem(pinnedItem);
        updateCustomizeDropTarget(ev.clientX, ev.clientY);
        return;
      } else if (mode === 'customize-drag') {
        updateCustomizeDropTarget(ev.clientX, ev.clientY);
        return;
      }

      setDragOffset({ x: dx, y: dy });
      const nextAction = evaluateToolbarDragAction(
        initialEdge,
        dx,
        dy,
        ev.clientX,
        ev.clientY,
        window.innerWidth,
        window.innerHeight
      );
      if (
        nextAction.kind !== latestAction.kind ||
        (nextAction.kind !== 'none' &&
          latestAction.kind !== 'none' &&
          nextAction.edge !== latestAction.edge)
      ) {
        latestAction = nextAction;
        setDragAction(nextAction);
      }
    };

    const finish = (commit: boolean) => {
      clearLongPressTimer();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragCleanupRef.current = null;

      if (mode === 'customize-armed') {
        setLongPressArmedItem(null);
        window.setTimeout(() => {
          suppressClickRef.current = false;
          longPressActiveRef.current = false;
        }, 0);
      } else if (mode === 'customize-drag') {
        if (commit && pinnedItem) {
          if (latestOverTray) {
            drawingStore.unpinToolbarItem(pinnedItem);
          } else if (latestDropTarget && latestDropTarget !== pinnedItem) {
            drawingStore.pinToolbarItem(pinnedItem, latestDropTarget);
          }
        }
        setDraggedItem(null);
        setDropTargetItem(null);
        setTrayDropActive(false);
        window.setTimeout(() => {
          suppressClickRef.current = false;
          longPressActiveRef.current = false;
        }, 0);
      } else if (mode === 'bar-drag') {
        if (commit) {
          if (latestAction.kind === 'tuck') {
            props.setSettingsTool(null);
            props.setShowScenes(false);
            props.setShowMore(false);
            if (latestAction.edge !== initialEdge) {
              drawingStore.setAppSettings({ toolbarDockEdge: latestAction.edge });
            }
            drawingStore.setToolbarTucked(true);
          } else if (latestAction.kind === 'dock') {
            if (latestAction.edge !== initialEdge) {
              drawingStore.setAppSettings({ toolbarDockEdge: latestAction.edge });
            }
          }
        }
        setIsDraggingBar(false);
        setDragAction({ kind: 'none' });
        setDragOffset({ x: 0, y: 0 });
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    dragCleanupRef.current = () => {
      clearLongPressTimer();
      longPressActiveRef.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  };
  useEffect(() => {
    if (!props.showMore) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.setShowMore(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [props.showMore, props.setShowMore]);
  const [isEditingPageNum, setIsEditingPageNum] = useState(false);
  const [pageNumDraft, setPageNumDraft] = useState('');
  const [toolbarCtxMenu, setToolbarCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const pageInputRef = useRef<HTMLInputElement>(null);
  const prevJumpTriggerRef = useRef(props.pageJumpFocusTrigger ?? 0);

  useEffect(() => {
    if (!toolbarCtxMenu) return;
    const onDismiss = () => setToolbarCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolbarCtxMenu(null);
    };
    window.addEventListener('pointerdown', onDismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [toolbarCtxMenu]);

  const isVertical =
    state.appSettings.toolbarDockEdge === 'left' || state.appSettings.toolbarDockEdge === 'right';
  const isPDFMode = state.isPDFMode;
  const pdfPageCount = state.pdfPageCount;

  useEffect(() => {
    if (!isPDFMode) {
      setIsEditingPageNum(false);
    }
  }, [isPDFMode]);

  useEffect(() => {
    const trigger = props.pageJumpFocusTrigger ?? 0;
    if (trigger > prevJumpTriggerRef.current && isPDFMode && pdfPageCount > 0) {
      const clamped = Math.min(Math.max(state.currentPDFPageIndex, 0), pdfPageCount - 1);
      setPageNumDraft(String(clamped + 1));
      setIsEditingPageNum(true);
    }
    prevJumpTriggerRef.current = trigger;
  }, [props.pageJumpFocusTrigger, isPDFMode, pdfPageCount, state.currentPDFPageIndex]);

  useEffect(() => {
    if (!isEditingPageNum) return;
    const input = pageInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [isEditingPageNum]);
  const hasSelection = state.hasSelection;
  const isEmptyCanvas = state.isEmptyCanvas;

  const getIcon = (id: ToolbarItemID): IconName => {
    if (id === 'pointer') {
      return state.lastSelectionTool === 'select' ? 'select' : 'pointer';
    }
    if (id === 'darkMode') {
      const m = state.appSettings.themeMode;
      return m === 'light' ? 'sun' : m === 'dark' ? 'moon' : 'themeSystem';
    }
    return ITEM_META[id].icon;
  };

  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';

  const getShortcut = (id: ToolbarItemID): string | undefined => {
    switch (id) {
      case 'pen': return 'P';
      case 'sharpie': return 'S';
      case 'highlighter': return 'M';
      case 'fill': return 'F';
      case 'shape': return 'R';
      case 'text': return 'T';
      case 'eraser': return 'E';
      case 'pointer': return state.lastSelectionTool === 'select' ? '⇧S' : 'V';
      case 'select': return '⇧S';
      case 'scenes': return '⇧X';
      case 'home': return 'H';
      case 'undo': return `${modKey}Z`;
      case 'redo': return `${modKey}⇧Z`;
      case 'cut': return `${modKey}X`;
      case 'copy': return `${modKey}C`;
      case 'paste': return `${modKey}V`;
      case 'bringToFront': return `${modKey}]`;
      case 'sendToBack': return `${modKey}[`;
      case 'importImage': return `${modKey}I`;
      case 'exportWB': return `${modKey}S`;
      case 'openFile': return `${modKey}O`;
      case 'clear': return hasSelection ? '⌫' : undefined;
      default: return undefined;
    }
  };

  const getTooltip = (id: ToolbarItemID): string => {
    if (id === 'clear') {
      if (hasSelection) return 'Delete Selected';
      return isPDFMode ? 'Clear Annotations' : 'Clear Board';
    }
    if (id === 'fitContent') return isPDFMode ? 'Fit Page' : 'Fit All Content';
    if (id === 'scenes' && isPDFMode) return 'Pages';
    if (id === 'darkMode') {
      const m = state.appSettings.themeMode;
      return m === 'light'
        ? 'Theme: Light (Click for Dark)'
        : m === 'dark'
        ? 'Theme: Dark (Click for System)'
        : 'Theme: System (Click for Light)';
    }
    if (id === 'warmPaper')
      return state.appSettings.isWarmPaper
        ? 'Switch to Crisp White Paper'
        : 'Switch to Warm Café Napkin Paper';
    if (id === 'pointer') {
      return state.lastSelectionTool === 'select' ? 'Select · Lasso' : 'Select · Pointer';
    }
    if (id === 'eraser' && state.eraserSettings.eraseTarget !== 'all') {
      const target =
        state.eraserSettings.eraseTarget.charAt(0).toUpperCase() +
        state.eraserSettings.eraseTarget.slice(1);
      return `Eraser (${target} only)`;
    }
    return ITEM_META[id].title.replace(/\s*\(.*\)$/, '');
  };

  const getMoreLabel = (id: ToolbarItemID): string => {
    if (id === 'clear') {
      if (hasSelection) return 'Delete Selected';
      return isPDFMode ? 'Clear Annotations' : 'Clear Board';
    }
    if (id === 'fitContent') return isPDFMode ? 'Fit Page' : 'Fit All Content';
    if (id === 'scenes' && isPDFMode) return 'Pages';
    if (id === 'darkMode') {
      const m = state.appSettings.themeMode;
      return `Theme: ${m.charAt(0).toUpperCase() + m.slice(1)}`;
    }
    if (id === 'warmPaper') return state.appSettings.isWarmPaper ? 'Crisp Paper' : 'Warm Paper';
    return ITEM_META[id].title.replace(/\s*\(.*\)$/, '');
  };

  const isActive = (id: ToolbarItemID): boolean => {
    const tool = ITEM_META[id].tool;
    if (tool) {
      if (isSelectionTool(tool)) return isSelectionTool(state.currentTool);
      return state.currentTool === tool;
    }
    if (id === 'warmPaper') return state.appSettings.isWarmPaper && !state.appSettings.isDarkMode;
    if (id === 'singleTapOptions') return state.appSettings.revealSettingsOnSingleTap;
    if (id === 'pencilOnly') return state.appSettings.pencilOnly || state.sessionStylusMode;
    return false;
  };

  const isDisabled = (id: ToolbarItemID): boolean => {
    if (id === 'undo') return !state.canUndo;
    if (id === 'redo') return !state.canRedo;
    if (id === 'clear') return isEmptyCanvas;
    if (id === 'cut' || id === 'copy' || id === 'bringToFront' || id === 'sendToBack') {
      return !hasSelection;
    }
    if (id === 'renameTissue') return !props.hasActiveBoard;
    return false;
  };

  const getToolColorObj = (tool: Tool): CodableColor | null => {
    if (tool === 'pen') return drawingStore.activePenColor;
    if (tool === 'sharpie') return drawingStore.activeSharpieColor;
    if (tool === 'highlighter') return drawingStore.activeHighlighterColor;
    if (tool === 'fill') return drawingStore.activeFillColor;
    if (tool === 'shape') return drawingStore.activeShapeColor;
    if (tool === 'text') return drawingStore.activeTextColor;
    return null;
  };

  const activeStyle = (id: ToolbarItemID): React.CSSProperties | undefined => {
    const tool = ITEM_META[id].tool;
    if (!tool) return undefined;
    const c = getToolColorObj(tool);
    if (state.currentTool === tool) {
      if (!c) return undefined;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    if (!c) return undefined;
    return { color: colorToCss(strokeIconDisplayColor(c, state.appSettings.isDarkMode)) };
  };

  const performAction = (id: ToolbarItemID, closeMore = false) => {
    props.setShowMore(false);
    const tool = ITEM_META[id].tool;
    if (tool) {
      props.setShowScenes(false);
      const isSel = isSelectionTool(tool);
      const canonicalTool: Tool = isSel ? 'pointer' : tool;
      const targetTool: Tool = isSel ? state.lastSelectionTool : tool;
      const canonicalItem: ToolbarItemID = isSel ? 'pointer' : id;
      const hasOptions = canonicalTool !== 'text';
      const isCurrentlySelected =
        (isSel ? isSelectionTool(state.currentTool) : state.currentTool === tool) &&
        state.activePDFOverlayTool === 'none';
      const isInMoreMenu = closeMore || (!isPDFMode && !state.pinnedToolbarItems.includes(canonicalItem));
      if (isInMoreMenu) {
        if (!isCurrentlySelected) {
          drawingStore.selectTool(targetTool);
        }
        props.setSettingsTool(hasOptions ? canonicalTool : null);
      } else if (isCurrentlySelected) {
        props.setSettingsTool(props.settingsTool === canonicalTool || !hasOptions ? null : canonicalTool);
      } else {
        drawingStore.selectTool(targetTool);
        props.setSettingsTool(
          state.appSettings.revealSettingsOnSingleTap && hasOptions ? canonicalTool : null
        );
      }
      if (closeMore) props.setShowMore(false);
      return;
    }

    switch (id) {
      case 'scenes':
        if (closeMore) props.setShowMore(false);
        props.setSettingsTool(null);
        props.setShowScenes((v) => !v);
        break;
      case 'home':
        if (closeMore) props.setShowMore(false);
        props.onHome();
        break;
      case 'undo':
        drawingStore.undo();
        break;
      case 'redo':
        drawingStore.redo();
        break;
      case 'clear':
        if (closeMore) props.setShowMore(false);
        if (hasSelection) drawingStore.deleteSelected();
        else props.onClearConfirm();
        break;
      case 'cut':
        drawingStore.cutSelected();
        if (closeMore) props.setShowMore(false);
        break;
      case 'copy':
        drawingStore.copySelected();
        if (closeMore) props.setShowMore(false);
        break;
      case 'paste':
        drawingStore.pasteInternal();
        if (closeMore) props.setShowMore(false);
        break;
      case 'bringToFront':
        drawingStore.bringSelectedToFront();
        if (closeMore) props.setShowMore(false);
        break;
      case 'sendToBack':
        drawingStore.sendSelectedToBack();
        if (closeMore) props.setShowMore(false);
        break;
      case 'importImage':
        if (closeMore) props.setShowMore(false);
        props.onImportImage();
        break;
      case 'center':
        drawingStore.requestRecenter();
        if (closeMore) props.setShowMore(false);
        break;
      case 'fitContent':
        drawingStore.requestFitToContent();
        if (closeMore) props.setShowMore(false);
        break;
      case 'darkMode':
        drawingStore.toggleDarkMode();
        break;
      case 'warmPaper':
        drawingStore.toggleWarmPaper();
        break;
      case 'renameTissue':
        if (closeMore) props.setShowMore(false);
        props.onRenameTissue();
        break;
      case 'singleTapOptions':
        drawingStore.setAppSettings({
          revealSettingsOnSingleTap: !state.appSettings.revealSettingsOnSingleTap,
        });
        break;
      case 'pencilOnly':
        drawingStore.toggleStylusMode();
        break;
      case 'exportWB':
        if (closeMore) props.setShowMore(false);
        props.onExportWB();
        break;
      case 'exportPNG':
        if (closeMore) props.setShowMore(false);
        props.onExportPNG();
        break;
      case 'exportJPEG':
        if (closeMore) props.setShowMore(false);
        props.onExportJPEG();
        break;
      case 'exportPDF':
        if (closeMore) props.setShowMore(false);
        props.onExportPDF();
        break;
      case 'openFile':
        if (closeMore) props.setShowMore(false);
        props.onOpenWB();
        break;
      case 'help':
        if (closeMore) props.setShowMore(false);
        props.onShowHelp();
        break;
      case 'about':
        if (closeMore) props.setShowMore(false);
        props.onShowAbout();
        break;
    }
  };

  const isHiddenInPDFMode = (item: ToolbarItemID): boolean =>
    isPDFMode && !props.isCustomizing && (item === 'center' || item === 'warmPaper');

  const unpinned = drawingStore.unpinnedToolbarItems.filter(
    (item) => item !== 'home' && !isHiddenInPDFMode(item)
  );
  const displayedPinned = state.pinnedToolbarItems.filter(
    (item) => item !== 'home' && !isHiddenInPDFMode(item)
  );
  const transientActiveItem: ToolbarItemID | null =
    !isPDFMode && !props.isCustomizing
      ? (() => {
          const id = TOOL_TO_ITEM_ID[state.currentTool];
          return id && !displayedPinned.includes(id) ? id : null;
        })()
      : null;
  const isArmedTuck = dragAction.kind === 'tuck';

  return (
    <>
      <div
        className={`glass-capsule toolbar-bar ${isVertical ? 'vertical' : ''} ${
          props.isCustomizing ? 'customizing' : ''
        } ${isDraggingBar ? 'dragging' : ''} ${isArmedTuck ? 'armed-tuck' : ''}`}
        style={
          dragOffset.x !== 0 || dragOffset.y !== 0 || isArmedTuck
            ? {
                transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)${
                  isArmedTuck ? ' scale(0.96)' : ''
                }`,
              }
            : undefined
        }
        onPointerDown={handleBarPointerDown}
        onClickCapture={(e) => {
          if (suppressClickRef.current) {
            e.preventDefault();
            e.stopPropagation();
            suppressClickRef.current = false;
          }
        }}
        onContextMenu={(e) => {
          if (longPressActiveRef.current) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (isPDFMode) return;
          e.preventDefault();
          e.stopPropagation();
          props.setShowMore(false);
          props.setSettingsTool(null);
          setToolbarCtxMenu({
            x: Math.max(12, Math.min(window.innerWidth - 220, e.clientX)),
            y: Math.max(12, Math.min(window.innerHeight - 250, e.clientY)),
          });
        }}
        onDragOver={(e) => {
          if (props.isCustomizing) e.preventDefault();
        }}
        onDrop={() => {
          if (props.isCustomizing && draggedItem) {
            drawingStore.pinToolbarItem(draggedItem);
            setDraggedItem(null);
          }
        }}
      >
        {isPDFMode && !props.isCustomizing ? (
          <>
            {(() => {
              const isTwoPage = state.pdfScrollMode === 'twoPage';
              const clampedIdx = Math.min(
                Math.max(state.currentPDFPageIndex, 0),
                Math.max(pdfPageCount - 1, 0)
              );
              const spreadLeft = Math.floor(clampedIdx / 2) * 2;
              const atFirst = isTwoPage ? spreadLeft <= 0 : state.currentPDFPageIndex <= 0;
              const atLast = isTwoPage
                ? spreadLeft + 2 >= pdfPageCount
                : state.currentPDFPageIndex >= pdfPageCount - 1;
              const pageBadgeLabel =
                isTwoPage && pdfPageCount > 1 && spreadLeft + 1 < pdfPageCount
                  ? `${spreadLeft + 1}–${spreadLeft + 2} / ${pdfPageCount}`
                  : `${clampedIdx + 1} / ${pdfPageCount}`;
              const activeSubBar = props.activePDFSubBar ?? 'none';

              const startInlinePageEdit = () => {
                if (pdfPageCount <= 0) return;
                setPageNumDraft(String(clampedIdx + 1));
                setIsEditingPageNum(true);
              };

              const commitInlinePageEdit = (e: React.FormEvent) => {
                e.preventDefault();
                const target = parsePDFPageQuery(pageNumDraft, clampedIdx, pdfPageCount);
                if (target !== null) {
                  drawingStore.goToPDFPage(target, undefined, true);
                }
                setIsEditingPageNum(false);
              };

              const zm = state.pdfZoomMode;
              const zoomLocked = state.isPDFZoomLocked;
              const zoomLockedTip = `Zoom Locked (${modKey}L to unlock)`;

              return (
                <>
                  {/* 1. Sidebar toggle */}
                  <button
                    type="button"
                    className={`toolbar-btn compact ${props.showPDFSidebar ? 'subtle-active' : ''}`}
                    data-tooltip="Toggle Sidebar"
                    data-shortcut={`${modKey}\\`}
                    aria-label="Toggle PDF Sidebar"
                    aria-pressed={props.showPDFSidebar}
                    onClick={() => props.onTogglePDFSidebar()}
                  >
                    <Icon name="sidebarLeft" size={15} />
                  </button>

                  {/* 2. Divider */}
                  <div className="toolbar-divider" />

                  {/* 3. Pages, View Options, and Find/Search group (on the left) */}
                  <button
                    type="button"
                    className={`toolbar-btn compact ${activeSubBar === 'pages' ? 'subtle-active' : ''}`}
                    data-tooltip="Pages"
                    aria-label="Pages"
                    aria-expanded={activeSubBar === 'pages'}
                    onClick={() => props.onTogglePDFSubBar?.('pages')}
                  >
                    <Icon name="pages" size={16} />
                  </button>

                  <button
                    type="button"
                    className={`toolbar-btn compact ${activeSubBar === 'viewOptions' ? 'subtle-active' : ''}`}
                    data-tooltip="View Options"
                    aria-label="View Options"
                    aria-expanded={activeSubBar === 'viewOptions'}
                    onClick={() => props.onTogglePDFSubBar?.('viewOptions')}
                  >
                    <Icon name="eye" size={16} />
                  </button>

                  {props.onOpenPDFSearch && (
                    <button
                      type="button"
                      className={`toolbar-btn compact ${props.showPDFSearch ? 'subtle-active' : ''}`}
                      data-tooltip="Find in PDF"
                      data-shortcut={`${modKey}F`}
                      aria-label="Find in PDF"
                      aria-pressed={Boolean(props.showPDFSearch)}
                      onClick={() => props.onOpenPDFSearch?.()}
                    >
                      <Icon name="search" size={15} />
                    </button>
                  )}

                  {/* 4. Divider */}
                  <div className="toolbar-divider" />

                  {/* 5. Page Navigation group: < | 1 / 12 inline input | > (on the right) */}
                  <div className={`scenes-group pages-toolbar-group ${isVertical ? 'vertical' : ''}`}>
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={atFirst}
                      data-tooltip="Previous Page"
                      data-shortcut=","
                      aria-label="Previous Page (,)"
                      onClick={() => drawingStore.previousPDFPage()}
                    >
                      <Icon name="chevronLeft" size={14} />
                    </button>

                    {isEditingPageNum ? (
                      <form
                        className="pdf-page-inline-editor"
                        onSubmit={commitInlinePageEdit}
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <input
                          ref={pageInputRef}
                          type="text"
                          inputMode="numeric"
                          className="pdf-page-inline-input"
                          value={pageNumDraft}
                          aria-label="Jump to page number"
                          onChange={(e) => setPageNumDraft(e.target.value)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              setIsEditingPageNum(false);
                            }
                          }}
                          onBlur={() => setIsEditingPageNum(false)}
                        />
                        {!isVertical && (
                          <span className="pdf-page-inline-total">/ {pdfPageCount}</span>
                        )}
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="pdf-page-badge-btn"
                        data-tooltip="Jump to Page"
                        data-shortcut={`${modKey}G`}
                        aria-label={`Page ${clampedIdx + 1} of ${pdfPageCount} — click to jump`}
                        onClick={startInlinePageEdit}
                      >
                        <span className="pages-badge">{pageBadgeLabel}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={atLast}
                      data-tooltip="Next Page"
                      data-shortcut="."
                      aria-label="Next Page (.)"
                      onClick={() => drawingStore.nextPDFPage()}
                    >
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </div>

                  {/* 6. Divider */}
                  <div className="toolbar-divider" />

                  {/* 8. Zoom Level control: - | Fit Vertical / Fit Horizontal / Free Zoom % | + */}
                  <div className={`pdf-zoom-control-group ${isVertical ? 'vertical' : ''}`}>
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={zoomLocked}
                      data-tooltip={zoomLocked ? zoomLockedTip : 'Zoom Out'}
                      title={zoomLocked ? zoomLockedTip : undefined}
                      aria-label={zoomLocked ? zoomLockedTip : 'Zoom Out'}
                      onClick={() => drawingStore.zoomOutPDF()}
                    >
                      <Icon name="zoomOut" size={15} />
                    </button>
                    <ToolbarPDFZoomModeButton
                      zoomMode={zm}
                      zoomLocked={zoomLocked}
                      zoomLockedTip={zoomLockedTip}
                    />
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={zoomLocked}
                      data-tooltip={zoomLocked ? zoomLockedTip : 'Zoom In'}
                      title={zoomLocked ? zoomLockedTip : undefined}
                      aria-label={zoomLocked ? zoomLockedTip : 'Zoom In'}
                      onClick={() => drawingStore.zoomInPDF()}
                    >
                      <Icon name="zoomIn" size={15} />
                    </button>
                  </div>

                  {/* 9. Zoom Lock toggle (placed where Page Fitment used to sit) */}
                  <button
                    type="button"
                    className={`toolbar-btn compact ${zoomLocked ? 'subtle-active' : ''}`}
                    data-tooltip={zoomLocked ? 'Unlock Zoom' : 'Lock Zoom'}
                    data-shortcut={`${modKey}L`}
                    aria-label={zoomLocked ? 'Unlock PDF Zoom' : 'Lock PDF Zoom'}
                    aria-pressed={zoomLocked}
                    onClick={() => drawingStore.togglePDFZoomLock()}
                  >
                    <Icon name={zoomLocked ? 'lock' : 'lockOpen'} size={15} />
                  </button>

                  {/* 10. Divider */}
                  <div className="toolbar-divider" />

                  {/* 11. Annotate */}
                  <button
                    type="button"
                    className={`toolbar-btn compact ${state.isPDFAnnotationMode ? 'active' : ''}`}
                    style={
                      state.isPDFAnnotationMode
                        ? { background: 'var(--accent)', color: '#ffffff' }
                        : undefined
                    }
                    data-tooltip={state.isPDFAnnotationMode ? 'Hide Annotation Tools' : 'Annotate PDF'}
                    aria-label="Toggle PDF Annotation Tools"
                    aria-pressed={state.isPDFAnnotationMode}
                    onClick={() => {
                      if (props.onTogglePDFAnnotate) {
                        props.onTogglePDFAnnotate();
                      } else {
                        props.setSettingsTool(null);
                        if (state.isPDFAnnotationMode) {
                          drawingStore.setActivePDFOverlayTool('none');
                        } else {
                          props.onClosePDFSubBar?.();
                        }
                        drawingStore.togglePDFAnnotationMode();
                      }
                    }}
                  >
                    <Icon name="scribble" size={16} />
                  </button>

                  {/* 12. Divider */}
                  <div className="toolbar-divider" />

                  {/* 13. Print & Export directly on main PDF toolbar */}
                  {props.onPrintPDF && (
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      data-tooltip="Print PDF"
                      data-shortcut={`${modKey}P`}
                      aria-label="Print PDF"
                      onClick={() => props.onPrintPDF?.()}
                    >
                      <Icon name="printer" size={15} />
                    </button>
                  )}
                  {props.onOpenExportOptions && (
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      data-tooltip="Export PDF…"
                      aria-label="Export PDF"
                      onClick={() => props.onOpenExportOptions?.()}
                    >
                      <Icon name="upload" size={15} />
                    </button>
                  )}

                  {/* 14. Close (X) at extreme right */}
                  <button
                    type="button"
                    className="toolbar-btn compact"
                    data-tooltip="Close PDF"
                    data-shortcut="H"
                    aria-label="Close PDF (H)"
                    onClick={() => {
                      props.setSettingsTool(null);
                      props.onClosePDFSubBar?.();
                      props.setShowScenes(false);
                      props.setShowMore(false);
                      props.onHome();
                    }}
                  >
                    <Icon name="close" size={16} />
                  </button>
                </>
              );
            })()}
          </>
        ) : (
          <>
        {displayedPinned.map((item, idx) => {
          const scenesDivider =
            item === 'scenes' && idx > 0 ? <div key={`${item}-div`} className="toolbar-divider" /> : null;
          if (props.isCustomizing) {
            return (
              <React.Fragment key={item}>
                {scenesDivider}
                <div
                  className={`customizing-chip ${dropTargetItem === item ? 'drop-before' : ''} ${
                    draggedItem === item ? 'dragging-source' : ''
                  }`}
                  data-customize-chip={item}
                  draggable
                  data-tooltip="Drag to reorder or drop in tray to move to More"
                  onDragStart={() => setDraggedItem(item)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dropTargetItem !== item && draggedItem !== item) {
                      setDropTargetItem(item);
                    }
                  }}
                  onDragLeave={() => {
                    if (dropTargetItem === item) setDropTargetItem(null);
                  }}
                  onDrop={(e) => {
                    e.stopPropagation();
                    setDropTargetItem(null);
                    if (draggedItem && draggedItem !== item) {
                      drawingStore.pinToolbarItem(draggedItem, item);
                    }
                    setDraggedItem(null);
                  }}
                >
                  <Icon name={getIcon(item)} size={17} />
                  <button
                    type="button"
                    className="chip-remove-btn"
                    data-tooltip={`Move ${ITEM_META[item].title.replace(/\s*\(.*\)$/, '')} to More`}
                    onClick={() => drawingStore.unpinToolbarItem(item)}
                  >
                    −
                  </button>
                </div>
              </React.Fragment>
            );
          }

          if (item === 'scenes') {
            if (isPDFMode) {
              const isTwoPage = state.pdfScrollMode === 'twoPage';
              const clampedIdx = Math.min(Math.max(state.currentPDFPageIndex, 0), Math.max(pdfPageCount - 1, 0));
              const spreadLeft = Math.floor(clampedIdx / 2) * 2;
              const atFirst = isTwoPage ? spreadLeft <= 0 : state.currentPDFPageIndex <= 0;
              const atLast = isTwoPage ? spreadLeft + 2 >= pdfPageCount : state.currentPDFPageIndex >= pdfPageCount - 1;
              const pageBadgeLabel =
                isTwoPage && pdfPageCount > 1 && spreadLeft + 1 < pdfPageCount
                  ? `${spreadLeft + 1}–${spreadLeft + 2} / ${pdfPageCount}`
                  : `${clampedIdx + 1} / ${pdfPageCount}`;
              return (
                <React.Fragment key={item}>
                  {scenesDivider}
                  <div className={`scenes-group pages-toolbar-group ${isVertical ? 'vertical' : ''}`}>
                    <button
                      type="button"
                      className={`toolbar-btn compact ${props.showPDFSidebar ? 'subtle-active' : ''}`}
                      data-tooltip="Toggle Contents Sidebar"
                      data-shortcut="⌘\"
                      aria-label="Toggle PDF Contents Sidebar"
                      aria-pressed={props.showPDFSidebar}
                      onClick={() => {
                        props.setShowMore(false);
                        props.onTogglePDFSidebar();
                      }}
                    >
                      <Icon name="sidebarLeft" size={15} />
                    </button>
                    <button
                      type="button"
                      className={`toolbar-btn compact ${state.isPDFZoomLocked ? 'subtle-active' : ''}`}
                      data-tooltip={state.isPDFZoomLocked ? 'Unlock PDF Zoom' : 'Lock Zoom & 1-Finger Scroll'}
                      data-shortcut="⌘L"
                      aria-label={state.isPDFZoomLocked ? 'Unlock PDF Zoom' : 'Lock PDF Zoom and Enable Single-Finger Scroll'}
                      aria-pressed={state.isPDFZoomLocked}
                      onClick={() => {
                        props.setShowMore(false);
                        drawingStore.togglePDFZoomLock();
                      }}
                    >
                      <Icon name={state.isPDFZoomLocked ? 'lock' : 'lockOpen'} size={14} />
                    </button>
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={atFirst}
                      data-tooltip="Previous Page"
                      data-shortcut=","
                      aria-label="Previous Page (,)"
                      onClick={() => {
                        props.setShowMore(false);
                        drawingStore.previousPDFPage();
                      }}
                    >
                      <Icon name="chevronLeft" size={14} />
                    </button>
                    <button
                      type="button"
                      className={`toolbar-btn pages-trigger-btn ${props.showScenes ? 'subtle-active' : ''}`}
                      data-tooltip="Pages & PDF Options"
                      aria-label={`Pages (${state.currentPDFPageIndex + 1} of ${pdfPageCount})`}
                      aria-expanded={props.showScenes}
                      onClick={() => {
                        props.setSettingsTool(null);
                        props.setShowMore(false);
                        props.setShowScenes((v) => !v);
                      }}
                    >
                      <Icon name="pages" size={17} />
                      {pdfPageCount > 0 && (
                        <span className="pages-badge">
                          {pageBadgeLabel}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      disabled={atLast}
                      data-tooltip="Next Page"
                      data-shortcut="."
                      aria-label="Next Page (.)"
                      onClick={() => {
                        props.setShowMore(false);
                        drawingStore.nextPDFPage();
                      }}
                    >
                      <Icon name="chevronRight" size={14} />
                    </button>
                  </div>
                </React.Fragment>
              );
            }
            return (
              <React.Fragment key={item}>
                {scenesDivider}
                <div
                  className={`scenes-group ${isVertical ? 'vertical' : ''} ${
                    longPressArmedItem === 'scenes' ? 'long-press-armed' : ''
                  }`}
                  data-toolbar-item="scenes"
                  data-tour-id="canvas-scenes-group"
                >
                  <button
                    type="button"
                    className="toolbar-btn compact"
                    disabled={state.scenesCount === 0}
                    data-tooltip="Previous Scene"
                    data-shortcut=","
                    aria-label="Previous Scene (,)"
                    onClick={() => {
                      props.setShowMore(false);
                      drawingStore.goToPreviousScene();
                    }}
                  >
                    <Icon name="chevronLeft" size={14} />
                  </button>
                  <button
                    type="button"
                    className={`toolbar-btn ${props.showScenes ? 'subtle-active' : ''}`}
                    data-tooltip="Scenes"
                    data-shortcut="⇧X"
                    aria-label="Scenes (⇧X)"
                    onClick={() => {
                      props.setSettingsTool(null);
                      props.setShowMore(false);
                      props.setShowScenes((v) => !v);
                    }}
                  >
                    <Icon name="scenes" size={17} />
                    {state.scenesCount > 0 && (
                      <span className="count-badge">{state.scenesCount}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="toolbar-btn compact"
                    disabled={state.scenesCount === 0}
                    data-tooltip="Next Scene"
                    data-shortcut="."
                    aria-label="Next Scene (.)"
                    onClick={() => {
                      props.setShowMore(false);
                      drawingStore.goToNextScene();
                    }}
                  >
                    <Icon name="chevronRight" size={14} />
                  </button>
                </div>
              </React.Fragment>
            );
          }

          const tipLabel = getTooltip(item);
          const tipKey = getShortcut(item);
          const tourId =
            item === 'pen' || item === 'sharpie' || item === 'fill'
              ? 'canvas-drawing-tools'
              : item === 'pointer' || item === 'select'
              ? 'canvas-select-tool'
              : undefined;
          const toolRef = ITEM_META[item].tool;
          const canonicalToolRef: Tool | undefined = toolRef
            ? isSelectionTool(toolRef)
              ? 'pointer'
              : toolRef
            : undefined;
          const isOptionsOpen =
            Boolean(canonicalToolRef) &&
            (isSelectionTool(canonicalToolRef!)
              ? isSelectionTool(state.currentTool)
              : state.currentTool === canonicalToolRef) &&
            props.settingsTool === canonicalToolRef &&
            canonicalToolRef !== 'text';
          const isEraserFiltered =
            item === 'eraser' && state.eraserSettings.eraseTarget !== 'all';
          return (
            <button
              key={item}
              type="button"
              data-toolbar-item={item}
              data-tour-id={tourId}
              className={`toolbar-btn ${isActive(item) ? 'active' : ''} ${
                isOptionsOpen ? 'options-open' : ''
              } ${item === 'clear' ? 'destructive' : ''} ${
                longPressArmedItem === item ? 'long-press-armed' : ''
              }`}
              style={activeStyle(item)}
              disabled={isDisabled(item)}
              data-tooltip={tipLabel}
              data-shortcut={tipKey}
              aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
              onClick={() => performAction(item)}
            >
              <Icon name={getIcon(item)} size={18} />
              {isEraserFiltered && <span className="toolbar-eraser-filter-dot" />}
            </button>
          );
        })}

        {transientActiveItem && (() => {
          const tTool = ITEM_META[transientActiveItem].tool;
          const tColor = tTool ? getToolColorObj(tTool) : null;
          const tDisplayColor = tColor
            ? strokeIconDisplayColor(tColor, state.appSettings.isDarkMode)
            : null;
          const tCanonicalTool: Tool | null = tTool
            ? isSelectionTool(tTool)
              ? 'pointer'
              : tTool
            : null;
          const hasOptions = Boolean(tCanonicalTool && tCanonicalTool !== 'text');
          return (
            <div className="toolbar-transient-slot" key={`transient-${transientActiveItem}`}>
              <button
                type="button"
                className="toolbar-transient-tool-btn"
                style={tDisplayColor ? { color: colorToCss(tDisplayColor) } : undefined}
                data-tooltip={`${getTooltip(transientActiveItem)} (unpinned)`}
                aria-label={`${getTooltip(transientActiveItem)} (unpinned)`}
                onClick={() => {
                  props.setShowMore(false);
                  if (tCanonicalTool && hasOptions) {
                    props.setSettingsTool(
                      props.settingsTool === tCanonicalTool ? null : tCanonicalTool
                    );
                  }
                }}
              >
                <Icon name={getIcon(transientActiveItem)} size={17} />
              </button>
              <button
                type="button"
                className="toolbar-transient-pin-btn"
                data-tooltip={`Pin ${getTooltip(transientActiveItem)} to Toolbar`}
                aria-label={`Pin ${getTooltip(transientActiveItem)} to Toolbar`}
                onClick={() => drawingStore.pinToolbarItem(transientActiveItem)}
              >
                <Icon name="plus" size={11} />
              </button>
            </div>
          );
        })()}

        {(displayedPinned.length > 0 || transientActiveItem) && <div className="toolbar-divider" />}
          </>
        )}

        {props.isCustomizing ? (
          <button
            type="button"
            className="primary-pill-btn"
            onClick={() => props.setIsCustomizing(false)}
          >
            Done
          </button>
        ) : !isPDFMode ? (
          <>
            <button
              type="button"
              data-tour-id="canvas-home-more"
              className={`toolbar-btn ${props.showMore ? 'subtle-active' : ''}`}
              data-tooltip="More Tools & Options"
              aria-label="More Tools & Options"
              aria-expanded={props.showMore}
              onClick={() => {
                props.setSettingsTool(null);
                props.setShowScenes(false);
                props.setShowMore((v) => !v);
              }}
            >
              <Icon name="more" size={18} />
            </button>
            <div className="toolbar-divider" />
            <button
              type="button"
              data-tour-id="canvas-home-more"
              className="toolbar-btn"
              data-tooltip="Close Board"
              data-shortcut="H"
              aria-label="Close Board (H)"
              onClick={() => {
                props.setSettingsTool(null);
                props.setShowScenes(false);
                props.setShowMore(false);
                props.onHome();
              }}
            >
              <Icon name="close" size={17} />
            </button>
          </>
        ) : null}
      </div>

      {/* Pages Sub-Toolbar */}
      {isPDFMode && props.activePDFSubBar === 'pages' && !props.isCustomizing && (() => {
        const clampedIdx = Math.min(
          Math.max(state.currentPDFPageIndex, 0),
          Math.max(pdfPageCount - 1, 0)
        );
        const isBookmarked = (state.pdfBookmarks ?? []).some(
          (b) => b.pageIndex === clampedIdx
        );
        return (
          <div
            className={`glass-surface pdf-annotation-subbar pdf-pages-subbar ${isVertical ? 'vertical' : ''}`}
            role="toolbar"
            aria-label="PDF Pages Actions"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {props.onOpenPageOrganizer && (
              <button
                type="button"
                className="toolbar-btn"
                data-tooltip="Organize & Edit Pages"
                aria-label="Organize & Edit Pages"
                onClick={() => {
                  props.onClosePDFSubBar?.();
                  props.onOpenPageOrganizer?.();
                }}
              >
                <Icon name="layers" size={16} />
              </button>
            )}
            {props.onRotateCurrentPage && (
              <button
                type="button"
                className="toolbar-btn"
                data-tooltip="Rotate Page 90°"
                data-shortcut={`${modKey}R`}
                aria-label="Rotate Page 90°"
                onClick={() => props.onRotateCurrentPage?.()}
              >
                <Icon name="rotateCw" size={16} />
              </button>
            )}
            <button
              type="button"
              className={`toolbar-btn ${isBookmarked ? 'subtle-active' : ''}`}
              data-tooltip={isBookmarked ? 'Remove Bookmark' : 'Bookmark Page'}
              data-shortcut={`${modKey}D`}
              aria-label={isBookmarked ? 'Remove Bookmark on Current Page' : 'Bookmark Current Page'}
              aria-pressed={isBookmarked}
              onClick={() => drawingStore.toggleBookmarkCurrentPDFPage()}
            >
              <Icon name={isBookmarked ? 'bookmarkFilled' : 'bookmark'} size={15} />
            </button>
            {props.onOpenInspector && (
              <button
                type="button"
                className="toolbar-btn"
                data-tooltip="Document Inspector"
                data-shortcut={`${modKey}I`}
                aria-label="Document Inspector"
                onClick={() => {
                  props.onClosePDFSubBar?.();
                  props.onOpenInspector?.();
                }}
              >
                <Icon name="about" size={16} />
              </button>
            )}
            {props.onOpenDigitalSignModal && (
              <button
                type="button"
                className="toolbar-btn"
                data-tooltip="Digitally Sign PDF (DSC)"
                data-shortcut={`${modKey}⇧K`}
                aria-label="Digitally Sign PDF (DSC)"
                onClick={() => {
                  props.onClosePDFSubBar?.();
                  props.onOpenDigitalSignModal?.();
                }}
              >
                <SealShieldIcon status={props.pdfSignatureStatus ?? null} size={16} />
              </button>
            )}
          </div>
        );
      })()}

      {/* View Options Sub-Toolbar */}
      {isPDFMode && props.activePDFSubBar === 'viewOptions' && !props.isCustomizing && (() => {
        const scrollMode = state.pdfScrollMode;
        const appearance = state.pdfAppearance;
        const showShadow = state.appSettings.showPDFPageShadow !== false;
        return (
          <div
            className={`glass-surface pdf-annotation-subbar pdf-view-options-subbar ${isVertical ? 'vertical' : ''}`}
            role="toolbar"
            aria-label="PDF View Options"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* Group 1 — Layout */}
            <button
              type="button"
              className={`toolbar-btn ${scrollMode === 'continuous' ? 'subtle-active' : ''}`}
              data-tooltip="Continuous Scroll (Vertical)"
              aria-label="Continuous Scroll (Vertical)"
              aria-pressed={scrollMode === 'continuous'}
              onClick={() => drawingStore.setPDFScrollMode('continuous')}
            >
              <Icon name="scrollContinuous" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${scrollMode === 'continuousHorizontal' ? 'subtle-active' : ''}`}
              data-tooltip="Continuous Scroll (Horizontal)"
              aria-label="Continuous Scroll (Horizontal)"
              aria-pressed={scrollMode === 'continuousHorizontal'}
              onClick={() => drawingStore.setPDFScrollMode('continuousHorizontal')}
            >
              <Icon name="scrollHorizontal" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${scrollMode === 'twoPage' ? 'subtle-active' : ''}`}
              data-tooltip="Two Page Spread"
              aria-label="Two Page Spread"
              aria-pressed={scrollMode === 'twoPage'}
              onClick={() => drawingStore.setPDFScrollMode('twoPage')}
            >
              <Icon name="scrollTwoPage" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${scrollMode === 'singlePage' ? 'subtle-active' : ''}`}
              data-tooltip="Single Page"
              aria-label="Single Page"
              aria-pressed={scrollMode === 'singlePage'}
              onClick={() => drawingStore.setPDFScrollMode('singlePage')}
            >
              <Icon name="scrollSingle" size={16} />
            </button>

            <div className="toolbar-divider" />

            {/* Group 2 — Appearance */}
            <button
              type="button"
              className={`toolbar-btn ${appearance === 'original' ? 'subtle-active' : ''}`}
              data-tooltip="Appearance: Original"
              aria-label="Original Appearance"
              aria-pressed={appearance === 'original'}
              onClick={() => drawingStore.setPDFAppearance('original')}
            >
              <Icon name="sun" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${appearance === 'dim' ? 'subtle-active' : ''}`}
              data-tooltip="Appearance: Dim"
              aria-label="Dim Appearance"
              aria-pressed={appearance === 'dim'}
              onClick={() => drawingStore.setPDFAppearance('dim')}
            >
              <Icon name="circleFull" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${appearance === 'smartInvert' ? 'subtle-active' : ''}`}
              data-tooltip="Appearance: Smart Invert"
              aria-label="Smart Invert Appearance"
              aria-pressed={appearance === 'smartInvert'}
              onClick={() => drawingStore.setPDFAppearance('smartInvert')}
            >
              <Icon name="moon" size={16} />
            </button>

            <div className="toolbar-divider" />

            {/* Group 3 — Page Edge */}
            <button
              type="button"
              className={`toolbar-btn ${showShadow ? 'subtle-active' : ''}`}
              data-tooltip="Page Shadow"
              aria-label="Page Shadow"
              aria-pressed={showShadow}
              onClick={() => drawingStore.setAppSettings({ showPDFPageShadow: true })}
            >
              <Icon name="imageBorder" size={16} />
            </button>
            <button
              type="button"
              className={`toolbar-btn ${!showShadow ? 'subtle-active' : ''}`}
              data-tooltip="Page Border"
              aria-label="Page Border"
              aria-pressed={!showShadow}
              onClick={() => drawingStore.setAppSettings({ showPDFPageShadow: false })}
            >
              <Icon name="rectShape" size={16} />
            </button>

            {/* Group 4 — Presentation */}
            {props.onOpenSlideshow && (
              <>
                <div className="toolbar-divider" />
                <button
                  type="button"
                  className="toolbar-btn"
                  data-tooltip="Present Slideshow"
                  aria-label="Present Slideshow"
                  onClick={() => {
                    props.onClosePDFSubBar?.();
                    props.onOpenSlideshow?.();
                  }}
                >
                  <Icon name="playRect" size={16} />
                </button>
              </>
            )}
          </div>
        );
      })()}

      {(() => {
        const activeSubBar = props.activePDFSubBar ?? 'none';
        if (
          !isPDFMode ||
          !state.isPDFAnnotationMode ||
          props.isCustomizing ||
          activeSubBar !== 'none' ||
          props.showPDFSearch
        ) {
          return null;
        }
        return (
        <div
          className={`glass-surface pdf-annotation-subbar ${isVertical ? 'vertical' : ''}`}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(['pointer'] as ToolbarItemID[]).map((item) => {
            const tipLabel = getTooltip(item);
            const tipKey = getShortcut(item);
            return (
              <button
                key={item}
                type="button"
                className={`toolbar-btn ${isActive(item) && state.activePDFOverlayTool === 'none' ? 'active' : ''}`}
                style={state.activePDFOverlayTool === 'none' ? activeStyle(item) : undefined}
                data-tooltip={tipLabel}
                data-shortcut={tipKey}
                aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
                onClick={() => {
                  if (state.activePDFOverlayTool !== 'none') {
                    drawingStore.setActivePDFOverlayTool('none');
                  }
                  performAction(item);
                }}
              >
                <Icon name={getIcon(item)} size={17} />
              </button>
            );
          })}
          <div className="toolbar-divider" />
          {(['pen', 'sharpie', 'highlighter', 'fill', 'shape', 'text', 'eraser'] as ToolbarItemID[]).map((item) => {
            const tipLabel = getTooltip(item);
            const tipKey = getShortcut(item);
            return (
              <button
                key={item}
                type="button"
                className={`toolbar-btn ${isActive(item) && state.activePDFOverlayTool === 'none' ? 'active' : ''}`}
                style={state.activePDFOverlayTool === 'none' ? activeStyle(item) : undefined}
                data-tooltip={tipLabel}
                data-shortcut={tipKey}
                aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
                onClick={() => {
                  if (state.activePDFOverlayTool !== 'none') {
                    drawingStore.setActivePDFOverlayTool('none');
                  }
                  performAction(item);
                }}
              >
                <Icon name={getIcon(item)} size={17} />
              </button>
            );
          })}
          <div className="toolbar-divider" />
          <button
            type="button"
            className={`toolbar-btn ${state.activePDFOverlayTool === 'stickyNote' ? 'active' : ''}`}
            style={
              state.activePDFOverlayTool === 'stickyNote'
                ? { background: '#f5b800', color: '#1c1c1e' }
                : undefined
            }
            data-tooltip="Sticky Note (Click page to drop)"
            aria-label="Sticky Note"
            aria-pressed={state.activePDFOverlayTool === 'stickyNote'}
            onClick={() => {
              props.setSettingsTool(null);
              drawingStore.setActivePDFOverlayTool(
                state.activePDFOverlayTool === 'stickyNote' ? 'none' : 'stickyNote'
              );
            }}
          >
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
              <path d="M15 20v-5h5" />
            </svg>
          </button>
          {props.onOpenSignatureModal && (
            <button
              type="button"
              className="toolbar-btn"
              data-tooltip="Saved Signatures"
              aria-label="Saved Signatures"
              onClick={() => {
                props.setSettingsTool(null);
                drawingStore.setActivePDFOverlayTool('none');
                props.onOpenSignatureModal?.();
              }}
            >
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 18h18" />
                <path d="M4 14c2-4 4-6 5-3s2 3 4-1 3-3 4 0c.6 1.8 1.5 2 3 1" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className={`toolbar-btn ${state.activePDFOverlayTool === 'redaction' ? 'active' : ''}`}
            style={
              state.activePDFOverlayTool === 'redaction'
                ? { background: '#e53935', color: '#ffffff' }
                : undefined
            }
            data-tooltip="Redact Area (Drag Rectangle)"
            aria-label="Redact Area"
            aria-pressed={state.activePDFOverlayTool === 'redaction'}
            onClick={() => {
              props.setSettingsTool(null);
              drawingStore.setActivePDFOverlayTool(
                state.activePDFOverlayTool === 'redaction' ? 'none' : 'redaction'
              );
            }}
          >
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="7" width="18" height="10" rx="1.5" fill="currentColor" fillOpacity={0.3} />
              <path d="M6 17L18 7" />
            </svg>
          </button>
          <button
            type="button"
            className={`toolbar-btn ${state.activePDFOverlayTool === 'loupe' ? 'active' : ''}`}
            style={
              state.activePDFOverlayTool === 'loupe'
                ? { background: 'var(--accent)', color: '#ffffff' }
                : undefined
            }
            data-tooltip="Loupe Magnifier (Click page to place)"
            aria-label="Loupe Magnifier"
            aria-pressed={state.activePDFOverlayTool === 'loupe'}
            onClick={() => {
              props.setSettingsTool(null);
              drawingStore.setActivePDFOverlayTool(
                state.activePDFOverlayTool === 'loupe' ? 'none' : 'loupe'
              );
            }}
          >
            <Icon name="zoomIn" size={16} />
          </button>
          <div className="toolbar-divider" />
          {(['undo', 'redo'] as ToolbarItemID[]).map((item) => {
            const tipLabel = getTooltip(item);
            const tipKey = getShortcut(item);
            return (
              <button
                key={item}
                type="button"
                className="toolbar-btn"
                disabled={isDisabled(item)}
                data-tooltip={tipLabel}
                data-shortcut={tipKey}
                aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
                onClick={() => performAction(item)}
              >
                <Icon name={getIcon(item)} size={17} />
              </button>
            );
          })}
        </div>
        );
      })()}

      {/* Right-Hand More Sidebar (Board/Canvas mode only; skipped in PDF view) */}
      {!isPDFMode && props.showMore && !props.isCustomizing && (() => {
        const unpinnedSet = new Set<ToolbarItemID>(unpinned);
        const topTools: ToolbarItemID[] = (
          ['pen', 'sharpie', 'highlighter', 'fill', 'shape', 'text', 'eraser', 'pointer', 'scenes', 'importImage'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const editItems: ToolbarItemID[] = (
          ['undo', 'redo', 'cut', 'copy', 'paste', 'bringToFront', 'sendToBack'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const hasClear = unpinnedSet.has('clear');
        const canvasActions: ToolbarItemID[] = (
          ['center', 'fitContent', 'renameTissue'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const hasOpen = unpinnedSet.has('openFile');
        const exportItems: ToolbarItemID[] = (
          ['exportWB', 'exportPNG', 'exportJPEG', 'exportPDF'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));

        const shortLabel = (id: ToolbarItemID): string => {
          switch (id) {
            case 'importImage': return 'Image';
            case 'bringToFront': return 'Front';
            case 'sendToBack': return 'Back';
            case 'fitContent': return 'Fit';
            case 'renameTissue': return 'Rename';
            case 'exportWB': return '.wb';
            case 'exportPNG': return 'PNG';
            case 'exportJPEG': return 'JPEG';
            case 'exportPDF': return 'PDF';
            case 'select': return 'Lasso';
            case 'highlighter': return 'Marker';
            default: return getMoreLabel(id);
          }
        };

        const avoidRightToolbar = state.appSettings.toolbarDockEdge === 'right';
        const sidebarEl = (
          <div
            className="more-sidebar-backdrop"
            onPointerDown={() => props.setShowMore(false)}
          >
            <aside
              className={`glass-surface more-sidebar ${avoidRightToolbar ? 'avoid-right-toolbar' : ''}`}
              aria-label="More Tools & Options"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="more-sidebar-header">
                <span className="more-sidebar-title">More</span>
                <button
                  type="button"
                  className="more-sidebar-close-btn"
                  aria-label="Close More sidebar"
                  onClick={() => props.setShowMore(false)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>

              <div className="more-sidebar-body">
                {topTools.length > 0 && (
                  <section className="more-sidebar-section">
                    <div className="more-sidebar-section-title">Tools &amp; Insert</div>
                    <div className="more-sidebar-grid-3">
                      {topTools.map((id) => {
                        const active = isActive(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            className={`more-sidebar-chip-btn ${active ? 'active' : ''}`}
                            onClick={() => performAction(id, true)}
                          >
                            <Icon name={getIcon(id)} size={13} />
                            <span>{shortLabel(id)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {(editItems.length > 0 || hasClear) && (
                  <section className="more-sidebar-section">
                    <div className="more-sidebar-section-title">Edit</div>
                    {editItems.length > 0 && (
                      <div className="more-sidebar-edit-grid">
                        {editItems.map((id) => {
                          const closeOnTap = id === 'cut' || id === 'copy' || id === 'paste';
                          return (
                            <button
                              key={id}
                              type="button"
                              className="more-sidebar-chip-btn"
                              disabled={isDisabled(id)}
                              onClick={() => performAction(id, closeOnTap)}
                            >
                              <Icon name={getIcon(id)} size={13} />
                              <span>{shortLabel(id)}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {hasClear && (
                      <button
                        type="button"
                        className="more-sidebar-row-btn destructive"
                        disabled={isDisabled('clear')}
                        onClick={() => performAction('clear', true)}
                      >
                        <Icon name="trash" size={14} />
                        <span>{getMoreLabel('clear')}</span>
                      </button>
                    )}
                  </section>
                )}

                <section className="more-sidebar-section">
                  <div className="more-sidebar-section-title">Canvas</div>
                  <div className="more-sidebar-sublabel">Background</div>
                  <div className="more-sidebar-grid-2">
                    {(['none', 'grid', 'dots', 'ruled'] as CanvasBackground[]).map((bg) => {
                      const active = state.appSettings.canvasBackground === bg;
                      const label = bg === 'none' ? 'Plain' : bg.charAt(0).toUpperCase() + bg.slice(1);
                      return (
                        <button
                          key={bg}
                          type="button"
                          className={`more-sidebar-chip-btn ${active ? 'active' : ''}`}
                          onClick={() => drawingStore.setCanvasBackground(bg)}
                        >
                          <Icon name={bg === 'none' ? 'plain' : bg} size={13} />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="more-sidebar-sublabel">Theme</div>
                  <div className="more-sidebar-grid-3">
                    {(['light', 'dark', 'system'] as const).map((mode) => {
                      const active = state.appSettings.themeMode === mode;
                      const label = mode.charAt(0).toUpperCase() + mode.slice(1);
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`more-sidebar-chip-btn ${active ? 'active' : ''}`}
                          onClick={() => drawingStore.setThemeMode(mode)}
                        >
                          <Icon name={mode === 'light' ? 'sun' : mode === 'dark' ? 'moon' : 'themeSystem'} size={13} />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <label className="more-sidebar-toggle-row">
                    <span className="more-sidebar-toggle-label">
                      <Icon name="warmPaper" size={14} />
                      <span>Warm Paper</span>
                    </span>
                    <input
                      type="checkbox"
                      className="settings-switch"
                      checked={Boolean(state.appSettings.isWarmPaper && !state.appSettings.isDarkMode)}
                      onChange={() => drawingStore.toggleWarmPaper()}
                    />
                  </label>

                  {canvasActions.length > 0 && (
                    <>
                      <div className="more-sidebar-sublabel">View &amp; Board</div>
                      <div className="more-sidebar-grid-3">
                        {canvasActions.map((id) => (
                          <button
                            key={id}
                            type="button"
                            className="more-sidebar-chip-btn"
                            disabled={isDisabled(id)}
                            onClick={() => performAction(id, id === 'renameTissue')}
                          >
                            <Icon name={getIcon(id)} size={13} />
                            <span>{shortLabel(id)}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </section>

                {(hasOpen || exportItems.length > 0) && (
                  <section className="more-sidebar-section">
                    <div className="more-sidebar-section-title">File &amp; Export</div>
                    {hasOpen && (
                      <button
                        type="button"
                        className="more-sidebar-row-btn"
                        onClick={() => performAction('openFile', true)}
                      >
                        <Icon name={getIcon('openFile')} size={14} />
                        <span>Open .wb…</span>
                      </button>
                    )}
                    {exportItems.length > 0 && (
                      <>
                        <div className="more-sidebar-sublabel">Export As</div>
                        <div className="more-sidebar-grid-2">
                          {exportItems.map((id) => (
                            <button
                              key={id}
                              type="button"
                              className="more-sidebar-chip-btn"
                              onClick={() => performAction(id, true)}
                            >
                              <Icon name={getIcon(id)} size={13} />
                              <span>{shortLabel(id)}</span>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </section>
                )}

                <section className="more-sidebar-section">
                  <div className="more-sidebar-section-title">Quick Options</div>
                  <label className="more-sidebar-toggle-row">
                    <span className="more-sidebar-toggle-label">
                      <Icon name="sparkles" size={14} />
                      <span>Shape Detection</span>
                    </span>
                    <input
                      type="checkbox"
                      className="settings-switch"
                      checked={state.appSettings.enableShapeDetection !== false}
                      onChange={() =>
                        drawingStore.setAppSettings({
                          enableShapeDetection: state.appSettings.enableShapeDetection === false,
                        })
                      }
                    />
                  </label>
                  <label className="more-sidebar-toggle-row">
                    <span className="more-sidebar-toggle-label">
                      <Icon name="handTap" size={14} />
                      <span>Single-Tap Options</span>
                    </span>
                    <input
                      type="checkbox"
                      className="settings-switch"
                      checked={Boolean(state.appSettings.revealSettingsOnSingleTap)}
                      onChange={() =>
                        drawingStore.setAppSettings({
                          revealSettingsOnSingleTap: !state.appSettings.revealSettingsOnSingleTap,
                        })
                      }
                    />
                  </label>
                  <label className="more-sidebar-toggle-row">
                    <span className="more-sidebar-toggle-label">
                      <Icon name="eye" size={14} />
                      <span>Auto-Hide Options</span>
                    </span>
                    <input
                      type="checkbox"
                      className="settings-switch"
                      checked={state.appSettings.autoHideToolOptionsOnDraw !== false}
                      onChange={() =>
                        drawingStore.setAppSettings({
                          autoHideToolOptionsOnDraw: state.appSettings.autoHideToolOptionsOnDraw === false,
                        })
                      }
                    />
                  </label>
                  <label className="more-sidebar-toggle-row">
                    <span className="more-sidebar-toggle-label">
                      <Icon name="pencilOnly" size={14} />
                      <span>Stylus Only</span>
                    </span>
                    <input
                      type="checkbox"
                      className="settings-switch"
                      checked={Boolean(state.appSettings.pencilOnly || state.sessionStylusMode)}
                      onChange={() => drawingStore.toggleStylusMode()}
                    />
                  </label>
                </section>

                <section className="more-sidebar-section">
                  <div className="more-sidebar-section-title">Toolbar &amp; App</div>
                  <div className="more-sidebar-sublabel">Dock Position</div>
                  <div className="more-sidebar-grid-2">
                    {(['top', 'bottom', 'left', 'right'] as const).map((edge) => {
                      const active = state.appSettings.toolbarDockEdge === edge;
                      const icon =
                        edge === 'top'
                          ? 'chevronUp'
                          : edge === 'bottom'
                          ? 'chevronDown'
                          : edge === 'left'
                          ? 'chevronLeft'
                          : 'chevronRight';
                      return (
                        <button
                          key={edge}
                          type="button"
                          className={`more-sidebar-chip-btn ${active ? 'active' : ''}`}
                          onClick={() => drawingStore.setAppSettings({ toolbarDockEdge: edge })}
                        >
                          <Icon name={icon} size={13} />
                          <span>{edge.charAt(0).toUpperCase() + edge.slice(1)}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    className="more-sidebar-row-btn"
                    onClick={() => {
                      props.setShowMore(false);
                      props.setSettingsTool(null);
                      props.setIsCustomizing(true);
                    }}
                  >
                    <Icon name="sliders" size={14} />
                    <span>Customize Toolbar…</span>
                  </button>
                  <button
                    type="button"
                    className="more-sidebar-row-btn"
                    onClick={() => {
                      props.setShowMore(false);
                      props.onShowSettings();
                    }}
                  >
                    <Icon name="settings" size={14} />
                    <span>Settings…</span>
                    <span className="more-sidebar-key">{modKey},</span>
                  </button>
                  <div className="more-sidebar-grid-2">
                    <button
                      type="button"
                      className="more-sidebar-chip-btn"
                      onClick={() => {
                        props.setShowMore(false);
                        props.onShowHelp();
                      }}
                    >
                      <Icon name="help" size={13} />
                      <span>Help</span>
                    </button>
                    <button
                      type="button"
                      className="more-sidebar-chip-btn"
                      onClick={() => {
                        props.setShowMore(false);
                        props.onShowAbout();
                      }}
                    >
                      <Icon name="about" size={13} />
                      <span>About</span>
                    </button>
                  </div>
                </section>
              </div>
            </aside>
          </div>
        );
        return typeof document !== 'undefined' ? createPortal(sidebarEl, document.body) : sidebarEl;
      })()}

      {/* Toolbar Right-Click Context Menu */}
      {toolbarCtxMenu && !isPDFMode && (() => {
        const ctxMenuEl = (
        <div
          className="glass-surface toolbar-context-menu"
          role="menu"
          aria-label="Toolbar Actions"
          style={{ left: toolbarCtxMenu.x, top: toolbarCtxMenu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="toolbar-ctx-item"
            onClick={() => {
              setToolbarCtxMenu(null);
              props.setShowMore(false);
              props.setIsCustomizing(!props.isCustomizing);
            }}
          >
            <Icon name="sliders" size={14} />
            <span>{props.isCustomizing ? 'Done Customizing' : 'Customize Toolbar…'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="toolbar-ctx-item"
            onClick={() => {
              setToolbarCtxMenu(null);
              props.setShowMore(false);
              if (props.onShowToolbarSettings) props.onShowToolbarSettings();
              else props.onShowSettings();
            }}
          >
            <Icon name="settings" size={14} />
            <span>Toolbar Settings…</span>
          </button>
          <div className="toolbar-ctx-divider" />
          <div className="toolbar-ctx-label">Dock Position</div>
          <div className="toolbar-ctx-dock-row">
            {(['top', 'bottom', 'left', 'right'] as const).map((edge) => (
              <button
                key={edge}
                type="button"
                className={`toolbar-ctx-dock-btn ${state.appSettings.toolbarDockEdge === edge ? 'active' : ''}`}
                onClick={() => {
                  drawingStore.setAppSettings({ toolbarDockEdge: edge });
                  setToolbarCtxMenu(null);
                }}
              >
                {edge.charAt(0).toUpperCase() + edge.slice(1)}
              </button>
            ))}
          </div>
          <div className="toolbar-ctx-divider" />
          <button
            type="button"
            role="menuitem"
            className="toolbar-ctx-item"
            onClick={() => {
              props.setSettingsTool(null);
              props.setShowScenes(false);
              props.setShowMore(false);
              setToolbarCtxMenu(null);
              drawingStore.setToolbarTucked(true);
            }}
          >
            <Icon name="dock" size={14} />
            <span>Tuck Toolbar</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="toolbar-ctx-item"
            onClick={() => {
              drawingStore.resetToolbarLayout();
              setToolbarCtxMenu(null);
            }}
          >
            <Icon name="restore" size={14} />
            <span>Reset Default Toolbar</span>
          </button>
        </div>
        );
        return typeof document !== 'undefined' ? createPortal(ctxMenuEl, document.body) : ctxMenuEl;
      })()}

      {/* Customize Toolbar Tray */}
      {props.isCustomizing && (
        <div
          className={`glass-surface customize-tray ${trayDropActive ? 'drop-active' : ''}`}
          onPointerDown={(e) => e.stopPropagation()}
          onDragOver={(e) => {
            e.preventDefault();
            setTrayDropActive(true);
          }}
          onDragLeave={() => setTrayDropActive(false)}
          onDrop={() => {
            setTrayDropActive(false);
            if (draggedItem) {
              drawingStore.unpinToolbarItem(draggedItem);
              setDraggedItem(null);
            }
          }}
        >
          <div className="popover-header">
            <span className="popover-title">Customize Toolbar</span>
            <div className="popover-header-actions">
              <button
                type="button"
                className="accent-chip-btn"
                title="Dock Toolbar: Top / Bottom / Left / Right"
                onClick={() => drawingStore.cycleToolbarDockEdge()}
              >
                <Icon name="dock" size={13} />
                <span>
                  {state.appSettings.toolbarDockEdge.charAt(0).toUpperCase() +
                    state.appSettings.toolbarDockEdge.slice(1)}
                </span>
              </button>
              <button
                type="button"
                className="row-icon-btn"
                style={{ width: 'auto', padding: '0 8px', fontSize: 12 }}
                onClick={() => drawingStore.resetToolbarLayout()}
              >
                Reset
              </button>
            </div>
          </div>

          <div className="customize-presets-row">
            {(Object.keys(TOOLBAR_PRESETS) as ToolbarPresetID[]).map((pid) => {
              const preset = TOOLBAR_PRESETS[pid];
              const isPresetActive =
                state.pinnedToolbarItems.length === preset.items.length &&
                preset.items.every((it, i) => state.pinnedToolbarItems[i] === it);
              return (
                <button
                  key={pid}
                  type="button"
                  className={`customize-preset-pill ${isPresetActive ? 'active' : ''}`}
                  onClick={() => drawingStore.applyToolbarPreset(pid)}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="customize-hint">
            Drag icons onto the toolbar{' '}
            {state.appSettings.toolbarDockEdge === 'top'
              ? 'above'
              : state.appSettings.toolbarDockEdge === 'bottom'
              ? 'below'
              : state.appSettings.toolbarDockEdge === 'left'
              ? 'to the left'
              : 'to the right'}{' '}
            to add or reorder · Drag or click icons below to pin/unpin
          </div>

          {unpinned.length === 0 ? (
            <div className="customize-empty">
              All tools are pinned to the toolbar. Drag any icon here to unpin it.
            </div>
          ) : (
            CATEGORY_LABELS.map((cat) => {
              const items = unpinned.filter((item) => ITEM_CATEGORY[item] === cat.id);
              if (items.length === 0) return null;
              return (
                <div key={cat.id} className="customize-category-section">
                  <span className="customize-category-title">{cat.label}</span>
                  <div className="customize-grid">
                    {items.map((item) => (
                      <button
                        key={item}
                        type="button"
                        className="customize-tile"
                        draggable
                        onDragStart={() => setDraggedItem(item)}
                        onClick={() => drawingStore.pinToolbarItem(item)}
                        title={`Click or drag to pin ${ITEM_META[item].title}`}
                      >
                        <span className="customize-tile-icon">
                          <Icon name={getIcon(item)} size={16} />
                        </span>
                        <span className="customize-tile-label">
                          {ITEM_META[item].title.replace(/\s*\(.*\)$/, '')}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </>
  );
});
