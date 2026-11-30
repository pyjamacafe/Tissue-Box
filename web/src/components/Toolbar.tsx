import React, { useState } from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import {
  colorToCss,
  type CanvasBackground,
  type Tool,
  type ToolbarItemID,
} from '../types/model';
import { Icon, type IconName } from './Icons';

interface ToolbarProps {
  settingsTool: Tool | null;
  setSettingsTool: (t: Tool | null) => void;
  showScenes: boolean;
  setShowScenes: (v: boolean | ((prev: boolean) => boolean)) => void;
  showPDFSidebar: boolean;
  onTogglePDFSidebar: () => void;
  onOpenPDFGoToPage?: () => void;
  showMore: boolean;
  setShowMore: (v: boolean | ((prev: boolean) => boolean)) => void;
  isCustomizing: boolean;
  setIsCustomizing: (v: boolean) => void;
  hasActiveBoard: boolean;
  onHome: () => void;
  onImportImage: () => void;
  onOpenWB: () => void;
  onImportCurrentPDF?: () => void;
  onExportWB: () => void;
  onExportPNG: () => void;
  onExportJPEG: () => void;
  onExportPDF: () => void;
  onRenameTissue: () => void;
  onClearConfirm: () => void;
  onShowHelp: () => void;
  onShowAbout: () => void;
  onShowSettings: () => void;
}

const ITEM_META: Record<ToolbarItemID, { title: string; icon: IconName; tool?: Tool }> = {
  pen: { title: 'Pen (P)', icon: 'pen', tool: 'pen' },
  sharpie: { title: 'Sharpie (S)', icon: 'sharpie', tool: 'sharpie' },
  fill: { title: 'Fill (F)', icon: 'fill', tool: 'fill' },
  shape: { title: 'Shapes (R)', icon: 'shape', tool: 'shape' },
  text: { title: 'Text (T)', icon: 'text', tool: 'text' },
  eraser: { title: 'Eraser (E)', icon: 'eraser', tool: 'eraser' },
  select: { title: 'Select (⇧S)', icon: 'select', tool: 'select' },
  scenes: { title: 'Scenes', icon: 'scenes' },
  home: { title: 'Home', icon: 'home' },
  undo: { title: 'Undo', icon: 'undo' },
  redo: { title: 'Redo', icon: 'redo' },
  clear: { title: 'Clear / Delete', icon: 'trash' },
  copy: { title: 'Copy', icon: 'copy' },
  paste: { title: 'Paste', icon: 'paste' },
  importImage: { title: 'Import Image', icon: 'image' },
  center: { title: 'Center Canvas', icon: 'center' },
  fitContent: { title: 'Fit All Content', icon: 'fit' },
  darkMode: { title: 'Theme', icon: 'moon' },
  warmPaper: { title: 'Warm Paper', icon: 'warmPaper' },
  renameTissue: { title: 'Rename Tissue', icon: 'rename' },
  singleTapOptions: { title: 'Single-Tap Options', icon: 'handTap' },
  pencilOnly: { title: 'Stylus Only', icon: 'pencilOnly' },
  exportWB: { title: 'Save .wb', icon: 'saveWB' },
  exportPNG: { title: 'Export PNG', icon: 'exportPNG' },
  exportJPEG: { title: 'Export JPEG', icon: 'exportJPEG' },
  exportPDF: { title: 'Export PDF', icon: 'exportPDF' },
  openFile: { title: 'Open .wb', icon: 'openFile' },
  help: { title: 'Help & Shortcuts', icon: 'help' },
  about: { title: 'About Tissue Box', icon: 'about' },
};

function contrastOnColor(c: { r: number; g: number; b: number }): string {
  const lum = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
  return lum > 0.6 ? '#000000' : '#ffffff';
}

export const Toolbar: React.FC<ToolbarProps> = (props) => {
  const state = useDrawingState();
  const [draggedItem, setDraggedItem] = useState<ToolbarItemID | null>(null);
  const [trayDropActive, setTrayDropActive] = useState(false);

  const isVertical =
    state.appSettings.toolbarDockEdge === 'left' || state.appSettings.toolbarDockEdge === 'right';
  const isPDFMode = state.pdfDocument !== null;
  const pdfPageCount = state.pdfDocument?.pageSizes.length ?? 0;
  const hasSelection = drawingStore.hasSelection;
  const isEmptyCanvas =
    state.strokes.length === 0 &&
    state.fills.length === 0 &&
    state.placedImages.length === 0 &&
    state.shapes.length === 0 &&
    state.textLabels.length === 0;

  const getIcon = (id: ToolbarItemID): IconName => {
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
      case 'fill': return 'F';
      case 'shape': return 'R';
      case 'text': return 'T';
      case 'eraser': return 'E';
      case 'select': return '⇧S';
      case 'scenes': return '⇧X';
      case 'home': return 'H';
      case 'undo': return `${modKey}Z`;
      case 'redo': return `${modKey}⇧Z`;
      case 'copy': return `${modKey}C`;
      case 'paste': return `${modKey}V`;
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
      return isPDFMode ? 'Clear Annotations' : 'Clear Tissue';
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
    return ITEM_META[id].title.replace(/\s*\(.*\)$/, '');
  };

  const getMoreLabel = (id: ToolbarItemID): string => {
    if (id === 'clear') {
      if (hasSelection) return 'Delete Selected';
      return isPDFMode ? 'Clear Annotations' : 'Clear Tissue';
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
    if (tool) return state.currentTool === tool;
    if (id === 'warmPaper') return state.appSettings.isWarmPaper && !state.appSettings.isDarkMode;
    if (id === 'singleTapOptions') return state.appSettings.revealSettingsOnSingleTap;
    if (id === 'pencilOnly') return state.appSettings.pencilOnly || state.sessionStylusMode;
    return false;
  };

  const isDisabled = (id: ToolbarItemID): boolean => {
    if (id === 'undo') return !state.canUndo;
    if (id === 'redo') return !state.canRedo;
    if (id === 'clear') return isEmptyCanvas;
    if (id === 'copy') return !hasSelection;
    if (id === 'renameTissue') return !props.hasActiveBoard;
    return false;
  };

  const activeStyle = (id: ToolbarItemID): React.CSSProperties | undefined => {
    const tool = ITEM_META[id].tool;
    if (!tool || state.currentTool !== tool) return undefined;
    if (tool === 'pen') {
      const c = drawingStore.activePenColor;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    if (tool === 'sharpie') {
      const c = drawingStore.activeSharpieColor;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    if (tool === 'fill') {
      const c = drawingStore.activeFillColor;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    if (tool === 'shape') {
      const c = drawingStore.activeShapeColor;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    if (tool === 'text') {
      const c = drawingStore.activeTextColor;
      return { backgroundColor: colorToCss(c), color: contrastOnColor(c) };
    }
    return undefined;
  };

  const performAction = (id: ToolbarItemID, closeMore = false) => {
    props.setShowMore(false);
    const tool = ITEM_META[id].tool;
    if (tool) {
      props.setShowScenes(false);
      const hasOptions = tool !== 'select' && tool !== 'text';
      const isInMoreMenu = closeMore || (!isPDFMode && !state.pinnedToolbarItems.includes(id));
      if (isInMoreMenu) {
        if (state.currentTool !== tool) {
          drawingStore.selectTool(tool);
        }
        props.setSettingsTool(hasOptions ? tool : null);
      } else if (state.currentTool === tool) {
        props.setSettingsTool(props.settingsTool === tool || !hasOptions ? null : tool);
      } else {
        drawingStore.selectTool(tool);
        props.setSettingsTool(
          state.appSettings.revealSettingsOnSingleTap && hasOptions ? tool : null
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
      case 'copy':
        drawingStore.copySelected();
        if (closeMore) props.setShowMore(false);
        break;
      case 'paste':
        drawingStore.pasteInternal();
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

  return (
    <>
      <div
        className={`glass-capsule toolbar-bar ${isVertical ? 'vertical' : ''} ${
          props.isCustomizing ? 'customizing' : ''
        }`}
        onPointerDown={(e) => e.stopPropagation()}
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
              const isTwoPage = state.pdfDocument?.scrollMode === 'twoPage';
              const clampedIdx = Math.min(Math.max(state.currentPDFPageIndex, 0), Math.max(pdfPageCount - 1, 0));
              const spreadLeft = Math.floor(clampedIdx / 2) * 2;
              const atFirst = isTwoPage ? spreadLeft <= 0 : state.currentPDFPageIndex <= 0;
              const atLast = isTwoPage ? spreadLeft + 2 >= pdfPageCount : state.currentPDFPageIndex >= pdfPageCount - 1;
              const pageBadgeLabel =
                isTwoPage && pdfPageCount > 1 && spreadLeft + 1 < pdfPageCount
                  ? `${spreadLeft + 1}–${spreadLeft + 2} / ${pdfPageCount}`
                  : `${clampedIdx + 1} / ${pdfPageCount}`;
              const appearance = state.pdfDocument?.appearance ?? 'original';
              const appearanceIcon: IconName =
                appearance === 'original' ? 'sun' : appearance === 'smartInvert' ? 'moon' : 'circleFull';
              const appearanceLabel =
                appearance === 'original'
                  ? 'Paper: Original'
                  : appearance === 'dim'
                    ? 'Paper: Dim'
                    : 'Paper: Smart Invert';
              return (
                <>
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
                    {props.onOpenPDFGoToPage && (
                      <button
                        type="button"
                        className="toolbar-btn compact"
                        data-tooltip="Go to Page or Section"
                        data-shortcut="⌘G"
                        aria-label="Go to Page or Section"
                        onClick={() => {
                          props.setShowMore(false);
                          props.onOpenPDFGoToPage?.();
                        }}
                      >
                        <Icon name="search" size={14} />
                      </button>
                    )}
                  </div>

                  <div className="toolbar-divider" />

                  <button
                    type="button"
                    className={`toolbar-btn compact ${state.isPDFZoomLocked ? 'subtle-active' : ''}`}
                    data-tooltip={state.isPDFZoomLocked ? 'Unlock PDF Zoom' : 'Lock Zoom & 1-Finger Scroll'}
                    data-shortcut="⌘L"
                    aria-label={state.isPDFZoomLocked ? 'Unlock PDF Zoom' : 'Lock PDF Zoom'}
                    aria-pressed={state.isPDFZoomLocked}
                    onClick={() => {
                      props.setShowMore(false);
                      drawingStore.togglePDFZoomLock();
                    }}
                  >
                    <Icon name={state.isPDFZoomLocked ? 'lock' : 'lockOpen'} size={15} />
                  </button>
                  <div className={`pdf-zoom-control-group ${isVertical ? 'vertical' : ''}`}>
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      data-tooltip="Zoom Out"
                      aria-label="Zoom Out"
                      onClick={() => {
                        props.setShowMore(false);
                        drawingStore.zoomOutPDF();
                      }}
                    >
                      <Icon name="zoomOut" size={15} />
                    </button>
                    {!isVertical && (
                      <button
                        type="button"
                        className="toolbar-zoom-pct-btn"
                        data-tooltip="Fit Page"
                        aria-label={`Fit Page (${Math.round(state.zoomDisplayScale * 100)}%)`}
                        onClick={() => {
                          props.setShowMore(false);
                          drawingStore.requestFitToContent();
                        }}
                      >
                        {Math.round(state.zoomDisplayScale * 100)}%
                      </button>
                    )}
                    <button
                      type="button"
                      className="toolbar-btn compact"
                      data-tooltip="Zoom In"
                      aria-label="Zoom In"
                      onClick={() => {
                        props.setShowMore(false);
                        drawingStore.zoomInPDF();
                      }}
                    >
                      <Icon name="zoomIn" size={15} />
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`toolbar-btn compact ${appearance !== 'original' ? 'subtle-active' : ''}`}
                    data-tooltip={appearanceLabel}
                    aria-label={appearanceLabel}
                    onClick={() => {
                      props.setShowMore(false);
                      drawingStore.cyclePDFAppearance();
                    }}
                  >
                    <Icon name={appearanceIcon} size={15} />
                  </button>

                  <div className="toolbar-divider" />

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
                      props.setShowMore(false);
                      if (state.isPDFAnnotationMode) {
                        props.setSettingsTool(null);
                      }
                      drawingStore.togglePDFAnnotationMode();
                    }}
                  >
                    <Icon name="scribble" size={16} />
                  </button>

                  {props.onImportCurrentPDF && (
                    <button
                      type="button"
                      className="toolbar-import-pill"
                      data-tooltip="Import PDF into All Tissues"
                      aria-label="Import PDF into All Tissues"
                      onClick={() => {
                        props.setShowMore(false);
                        props.onImportCurrentPDF?.();
                      }}
                    >
                      <Icon name="download" size={13} />
                      {!isVertical && <span>Import</span>}
                    </button>
                  )}
                </>
              );
            })()}

            <div className="toolbar-divider" />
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
                  className="customizing-chip"
                  draggable
                  data-tooltip="Drag to reorder or drop in tray to move to More"
                  onDragStart={() => setDraggedItem(item)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.stopPropagation();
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
              const isTwoPage = state.pdfDocument?.scrollMode === 'twoPage';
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
                    {props.onImportCurrentPDF && (
                      <button
                        type="button"
                        className="toolbar-import-pill"
                        data-tooltip="Import PDF into All Tissues"
                        aria-label="Import PDF into All Tissues"
                        onClick={() => {
                          props.setShowMore(false);
                          props.onImportCurrentPDF?.();
                        }}
                      >
                        <Icon name="download" size={13} />
                        <span>Import</span>
                      </button>
                    )}
                  </div>
                </React.Fragment>
              );
            }
            return (
              <React.Fragment key={item}>
                {scenesDivider}
                <div className={`scenes-group ${isVertical ? 'vertical' : ''}`} data-tour-id="canvas-scenes-group">
                  <button
                    type="button"
                    className="toolbar-btn compact"
                    disabled={state.scenes.length === 0}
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
                    {state.scenes.length > 0 && (
                      <span className="count-badge">{state.scenes.length}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="toolbar-btn compact"
                    disabled={state.scenes.length === 0}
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
              : item === 'select'
              ? 'canvas-select-tool'
              : undefined;
          return (
            <button
              key={item}
              type="button"
              data-tour-id={tourId}
              className={`toolbar-btn ${isActive(item) ? 'active' : ''} ${
                item === 'clear' ? 'destructive' : ''
              }`}
              style={activeStyle(item)}
              disabled={isDisabled(item)}
              data-tooltip={tipLabel}
              data-shortcut={tipKey}
              aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
              onClick={() => performAction(item)}
            >
              <Icon name={getIcon(item)} size={18} />
            </button>
          );
        })}

        {displayedPinned.length > 0 && <div className="toolbar-divider" />}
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
        ) : (
          <>
            <button
              type="button"
              data-tour-id="canvas-home-more"
              className="toolbar-btn"
              data-tooltip="Home"
              data-shortcut="H"
              aria-label="Home (H)"
              onClick={() => {
                props.setSettingsTool(null);
                props.setShowScenes(false);
                props.setShowMore(false);
                props.onHome();
              }}
            >
              <Icon name="home" size={18} />
            </button>
            <button
              type="button"
              data-tour-id="canvas-home-more"
              className={`toolbar-btn ${props.showMore ? 'subtle-active' : ''}`}
              data-tooltip="More Tools & Settings"
              aria-label="More Tools & Settings"
              onClick={() => {
                props.setSettingsTool(null);
                props.setShowScenes(false);
                props.setShowMore((v) => !v);
              }}
            >
              <Icon name="more" size={18} />
            </button>
          </>
        )}
      </div>

      {isPDFMode && state.isPDFAnnotationMode && !props.isCustomizing && (
        <div
          className={`glass-surface pdf-annotation-subbar ${isVertical ? 'vertical' : ''}`}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {(['pen', 'sharpie', 'fill', 'shape', 'text', 'eraser', 'select'] as ToolbarItemID[]).map((item) => {
            const tipLabel = getTooltip(item);
            const tipKey = getShortcut(item);
            return (
              <button
                key={item}
                type="button"
                className={`toolbar-btn ${isActive(item) ? 'active' : ''}`}
                style={activeStyle(item)}
                data-tooltip={tipLabel}
                data-shortcut={tipKey}
                aria-label={tipKey ? `${tipLabel} (${tipKey})` : tipLabel}
                onClick={() => performAction(item)}
              >
                <Icon name={getIcon(item)} size={17} />
              </button>
            );
          })}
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
      )}

      {/* More Popover */}
      {props.showMore && !props.isCustomizing && (() => {
        const unpinnedSet = new Set<ToolbarItemID>(unpinned);
        const actionItems: ToolbarItemID[] = (
          ['copy', 'paste', 'center', 'fitContent', 'openFile', 'renameTissue'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const toolItems: ToolbarItemID[] = (
          [
            'pen',
            'sharpie',
            'fill',
            'eraser',
            'select',
            'scenes',
            'shape',
            'text',
            'undo',
            'redo',
            'clear',
            'importImage',
          ] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const exportItems: ToolbarItemID[] = (
          ['exportWB', 'exportPNG', 'exportJPEG', 'exportPDF'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const configTopItems: ToolbarItemID[] = (
          ['darkMode', 'warmPaper', 'singleTapOptions', 'pencilOnly'] as ToolbarItemID[]
        ).filter((id) => unpinnedSet.has(id));
        const configInfoItems: ToolbarItemID[] = (['help', 'about'] as ToolbarItemID[]).filter((id) =>
          unpinnedSet.has(id)
        );

        const renderTile = (item: ToolbarItemID) => {
          const sc = getShortcut(item);
          return (
            <button
              key={item}
              type="button"
              className={`more-tile ${isActive(item) ? 'active' : ''} ${
                item === 'clear' ? 'destructive' : ''
              }`}
              disabled={isDisabled(item)}
              onClick={() => performAction(item, true)}
            >
              <Icon name={getIcon(item)} size={15} className="more-tile-icon" />
              <span className="more-tile-text">{getMoreLabel(item)}</span>
              {sc && <span className="more-tile-key">{sc}</span>}
            </button>
          );
        };

        return (
          <div className="glass-surface more-popover" onPointerDown={(e) => e.stopPropagation()}>
            {actionItems.length > 0 && (
              <div className="more-section">
                <span className="more-section-label">Actions</span>
                <div className="more-grid">
                  {actionItems.map(renderTile)}
                </div>
              </div>
            )}

            {toolItems.length > 0 && (
              <div className="more-section">
                <span className="more-section-label">Tools</span>
                <div className="more-grid">{toolItems.map(renderTile)}</div>
              </div>
            )}

            {exportItems.length > 0 && (
              <div className="more-section">
                <span className="more-section-label">Export</span>
                <div className="more-grid">{exportItems.map(renderTile)}</div>
              </div>
            )}

            <div className="more-section">
              <span className="more-section-label">Configuration</span>
              {configTopItems.length > 0 && (
                <div className="more-grid">{configTopItems.map(renderTile)}</div>
              )}

              {!isPDFMode && (
                <div className="more-subgroup">
                  <span className="more-sub-label">Background</span>
                  <div className="bg-picker-row">
                    {(['none', 'grid', 'dots', 'ruled'] as CanvasBackground[]).map((bg) => (
                      <button
                        key={bg}
                        type="button"
                        className={`bg-chip ${state.appSettings.canvasBackground === bg ? 'active' : ''}`}
                        onClick={() => drawingStore.setCanvasBackground(bg)}
                      >
                        <Icon name={bg === 'none' ? 'plain' : bg} size={14} />
                        <span>{bg === 'none' ? 'Plain' : bg.charAt(0).toUpperCase() + bg.slice(1)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="more-grid">
                <button
                  type="button"
                  className="more-tile"
                  onClick={() => {
                    props.setShowMore(false);
                    props.onShowSettings();
                  }}
                >
                  <Icon name="settings" size={15} className="more-tile-icon" />
                  <span className="more-tile-text">Settings</span>
                  <span className="more-tile-key">{modKey},</span>
                </button>
                <button
                  type="button"
                  className="more-tile"
                  onClick={() => {
                    props.setShowMore(false);
                    props.setIsCustomizing(true);
                  }}
                >
                  <Icon name="sliders" size={15} className="more-tile-icon" />
                  <span className="more-tile-text">Customize Toolbar</span>
                </button>
                <button
                  type="button"
                  className="more-tile"
                  onClick={() => drawingStore.cycleToolbarDockEdge()}
                >
                  <Icon name="dock" size={15} className="more-tile-icon" />
                  <span className="more-tile-text">
                    Dock:{' '}
                    {state.appSettings.toolbarDockEdge.charAt(0).toUpperCase() +
                      state.appSettings.toolbarDockEdge.slice(1)}
                  </span>
                </button>
                {configInfoItems.map(renderTile)}
              </div>
            </div>
          </div>
        );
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

          <div className="customize-hint">
            Drag icons onto the toolbar to add or reorder · Drag or click icons below to pin/unpin
          </div>

          {unpinned.length === 0 ? (
            <div className="customize-empty">
              All tools are pinned to the toolbar. Drag any icon here to unpin it.
            </div>
          ) : (
            <div className="customize-grid">
              {unpinned.map((item) => (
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
          )}
        </div>
      )}
    </>
  );
};
