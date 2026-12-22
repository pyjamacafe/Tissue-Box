import React, { useEffect, useRef, useState } from 'react';
import { downloadBlob } from '../utils/downloadBlob';
import { drawingStore, useDrawingSelector } from '../store/drawingStore';
import {
  formatDesktopPlatformLabel,
  getDesktopBridge,
  type DesktopDiagnosticsStatus,
  type DesktopUpdateSettings,
  type DesktopUpdateStatus,
} from '../utils/desktopBridge';
import {
  DIAGNOSTIC_LOG_FILENAME,
  diagnosticsLogger,
} from '../utils/diagnosticsLogger';
import {
  CANVAS_BACKGROUND_SIZE_MAX,
  CANVAS_BACKGROUND_SIZE_MIN,
  CANVAS_TOUCH_PAN_MODES,
  colorToHex,
  DEFAULT_CANVAS_BACKGROUND_SIZE,
  DEFAULT_STROKE_SMOOTHING,
  TOOLBAR_PRESETS,
  type ToolbarPresetID,
  describeStrokeSmoothing,
  hexToColor,
  TABBED_SWIPE_ACTION_OPTIONS,
  type CanvasBackground,
  type CodableColor,
  type EraserMode,
  type EraseTarget,
  type FillOverlapMode,
  type MarkdownViewMode,
  type PDFPageAppearance,
  type PDFScrollMode,
  type PDFZoomMode,
  type ShapeKind,
  type TabbedSwipeAction,
  type ThemeMode,
  type Tool,
  type ToolbarDockEdge,
  type ToolbarItemID,
} from '../types/model';
import { resolveTabbedSwipeActions } from '../utils/tabbedSidebar';
import { Icon, type IconName } from './Icons';

type PaletteTool = 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'shape' | 'text';
export type SettingsTabId =
  | 'appearance'
  | 'tools'
  | 'toolbar'
  | 'palettes'
  | 'pdf'
  | 'markdown'
  | 'backup'
  | 'diagnostics'
  | 'updates';

interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  subtitle: string;
  icon: IconName;
}

const PALETTE_TOOLS: { tool: PaletteTool; label: string; icon: IconName }[] = [
  { tool: 'pen', label: 'Pen', icon: 'pen' },
  { tool: 'sharpie', label: 'Sharpie', icon: 'sharpie' },
  { tool: 'highlighter', label: 'Highlighter', icon: 'highlighter' },
  { tool: 'fill', label: 'Fill', icon: 'fill' },
  { tool: 'shape', label: 'Shapes', icon: 'shape' },
  { tool: 'text', label: 'Text', icon: 'text' },
];

const TOOLBAR_ITEM_INFO: Record<ToolbarItemID, { label: string; icon: IconName }> = {
  pen: { label: 'Pen', icon: 'pen' },
  sharpie: { label: 'Sharpie', icon: 'sharpie' },
  highlighter: { label: 'Highlighter', icon: 'highlighter' },
  fill: { label: 'Fill', icon: 'fill' },
  shape: { label: 'Shapes', icon: 'shape' },
  text: { label: 'Text', icon: 'text' },
  eraser: { label: 'Eraser', icon: 'eraser' },
  pointer: { label: 'Select', icon: 'pointer' },
  select: { label: 'Lasso', icon: 'select' },
  scenes: { label: 'Scenes', icon: 'scenes' },
  home: { label: 'Home', icon: 'home' },
  undo: { label: 'Undo', icon: 'undo' },
  redo: { label: 'Redo', icon: 'redo' },
  clear: { label: 'Clear / Delete', icon: 'trash' },
  cut: { label: 'Cut', icon: 'cut' },
  copy: { label: 'Copy', icon: 'copy' },
  paste: { label: 'Paste', icon: 'paste' },
  bringToFront: { label: 'Bring to Front', icon: 'bringToFront' },
  sendToBack: { label: 'Send to Back', icon: 'sendToBack' },
  importImage: { label: 'Import Image', icon: 'image' },
  center: { label: 'Center Canvas', icon: 'center' },
  fitContent: { label: 'Fit All Content', icon: 'fit' },
  darkMode: { label: 'Theme', icon: 'moon' },
  warmPaper: { label: 'Warm Paper', icon: 'warmPaper' },
  renameTissue: { label: 'Rename Board', icon: 'rename' },
  singleTapOptions: { label: 'Single-Tap Options', icon: 'handTap' },
  pencilOnly: { label: 'Stylus Only', icon: 'pencilOnly' },
  exportWB: { label: 'Save .wb', icon: 'saveWB' },
  exportPNG: { label: 'Export PNG', icon: 'exportPNG' },
  exportJPEG: { label: 'Export JPEG', icon: 'exportJPEG' },
  exportPDF: { label: 'Export PDF', icon: 'exportPDF' },
  openFile: { label: 'Open .wb', icon: 'openFile' },
  help: { label: 'Help & Shortcuts', icon: 'help' },
  about: { label: 'About Whiteboard', icon: 'about' },
};

interface SettingsModalProps {
  onClose: () => void;
  initialTab?: SettingsTabId;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ onClose, initialTab }) => {
  const state = useDrawingSelector((s) => ({
    appSettings: s.appSettings,
    currentTool: s.currentTool,
    penSettings: s.penSettings,
    sharpieSettings: s.sharpieSettings,
    highlighterSettings: s.highlighterSettings,
    fillSettings: s.fillSettings,
    eraserSettings: s.eraserSettings,
    shapeSettings: s.shapeSettings,
    textSettings: s.textSettings,
    pinnedToolbarItems: s.pinnedToolbarItems,
  }));
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? 'appearance');
  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);
  const [banner, setBanner] = useState<{ message: string; isError: boolean } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [paletteDark, setPaletteDark] = useState(state.appSettings.isDarkMode);
  const desktop = getDesktopBridge();
  const [updateSettings, setUpdateSettings] = useState<DesktopUpdateSettings>({
    autoCheck: true,
    autoDownload: true,
  });
  const [updateStatus, setUpdateStatus] = useState<DesktopUpdateStatus>({ state: 'idle' });
  const [diagStatus, setDiagStatus] = useState<DesktopDiagnosticsStatus | null>(null);
  const [, setDiagRefreshTick] = useState(0);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void desktop.getUpdateSettings().then((s) => {
      if (active) setUpdateSettings(s);
    });
    void desktop.getUpdateStatus().then((st) => {
      if (active) setUpdateStatus(st);
    });
    if (typeof desktop.getDiagnosticsStatus === 'function') {
      void desktop.getDiagnosticsStatus().then((ds) => {
        if (!active) return;
        setDiagStatus(ds);
        if (Boolean(drawingStore.getSnapshot().appSettings.enableDiagnosticLogs) !== ds.enabled) {
          drawingStore.setAppSettings({ enableDiagnosticLogs: ds.enabled });
        }
      });
    }
    const unsubscribe = desktop.onUpdateStatus((st) => {
      setUpdateStatus(st);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktop]);

  const handleToggleDiagnostics = async (enabled: boolean) => {
    drawingStore.setAppSettings({ enableDiagnosticLogs: enabled });
    if (desktop && typeof desktop.setDiagnosticsEnabled === 'function') {
      try {
        const nextStatus = await desktop.setDiagnosticsEnabled(enabled);
        setDiagStatus(nextStatus);
        setBanner({
          message: enabled
            ? `Diagnostic logging enabled (${nextStatus.logPath}).`
            : 'Diagnostic logging disabled.',
          isError: false,
        });
        return;
      } catch {
        // fall through
      }
    }
    setDiagRefreshTick((t) => t + 1);
    setBanner({
      message: enabled
        ? 'Diagnostic logging enabled for this session.'
        : 'Diagnostic logging disabled.',
      isError: false,
    });
  };

  const handleClearDiagnosticLog = async () => {
    if (desktop && typeof desktop.clearDiagnosticLog === 'function') {
      try {
        const nextStatus = await desktop.clearDiagnosticLog();
        setDiagStatus(nextStatus);
        setBanner({ message: 'Diagnostic log file cleared.', isError: false });
        return;
      } catch {
        // fall through
      }
    }
    diagnosticsLogger.clearBufferedLogs();
    setDiagRefreshTick((t) => t + 1);
    setBanner({ message: 'Diagnostic log buffer cleared.', isError: false });
  };

  const getPresetsFor = (tool: PaletteTool): CodableColor[] => {
    switch (tool) {
      case 'pen':
        return paletteDark ? state.penSettings.darkPresets : state.penSettings.lightPresets;
      case 'sharpie':
        return paletteDark ? state.sharpieSettings.darkPresets : state.sharpieSettings.lightPresets;
      case 'highlighter':
        return paletteDark
          ? state.highlighterSettings.darkPresets
          : state.highlighterSettings.lightPresets;
      case 'fill':
        return paletteDark ? state.fillSettings.darkPresets : state.fillSettings.lightPresets;
      case 'shape':
        return paletteDark ? state.shapeSettings.darkPresets : state.shapeSettings.lightPresets;
      case 'text':
        return paletteDark ? state.textSettings.darkPresets : state.textSettings.lightPresets;
    }
  };

  const handleExport = () => {
    try {
      const json = drawingStore.exportSettingsJson();
      const blob = new Blob([json], { type: 'application/json' });
      downloadBlob(blob, 'tissue-box-settings.json');
      setBanner({ message: 'Settings exported to tissue-box-settings.json.', isError: false });
    } catch (err) {
      setBanner({
        message: err instanceof Error ? err.message : 'Could not export settings.',
        isError: true,
      });
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      drawingStore.importSettingsJson(text);
      setBanner({ message: 'Settings imported and applied.', isError: false });
    } catch (err) {
      setBanner({
        message: err instanceof Error ? err.message : 'Could not import settings file.',
        isError: true,
      });
    }
  };

  const tabs: SettingsTabDef[] = [
    {
      id: 'appearance',
      label: 'Appearance',
      subtitle: 'Theme, canvas paper, background, and toolbar dock.',
      icon: 'sun',
    },
    {
      id: 'tools',
      label: 'Tools & Input',
      subtitle: 'Default tool, shape detection, stroke widths, shapes, fill, and eraser.',
      icon: 'pen',
    },
    {
      id: 'toolbar',
      label: 'Toolbar',
      subtitle: 'Pin, unpin, and reorder tools in the floating toolbar and dock edge.',
      icon: 'dock',
    },
    {
      id: 'palettes',
      label: 'Color Palettes',
      subtitle: 'Customize the 9 preset swatches for Light and Dark mode.',
      icon: 'fill',
    },
    {
      id: 'pdf',
      label: 'PDF Reader',
      subtitle: 'Default layout, fitment, appearance, and sidebar for PDFs.',
      icon: 'pages',
    },
    {
      id: 'markdown',
      label: 'Markdown',
      subtitle: 'Default view mode and quick edit shortcuts for Markdown files.',
      icon: 'markdown',
    },
    {
      id: 'backup',
      label: 'Backup & Restore',
      subtitle: 'Export, import, or reset all Whiteboard preferences.',
      icon: 'download',
    },
    {
      id: 'diagnostics',
      label: 'Diagnostics',
      subtitle: 'Local troubleshooting logs (never leave your device).',
      icon: 'sliders',
    },
    ...(desktop
      ? [
          {
            id: 'updates' as const,
            label: 'Updates',
            subtitle: 'Installed desktop build and automatic release checks.',
            icon: 'restore' as IconName,
          },
        ]
      : []),
  ];

  const currentTab = tabs.find((t) => t.id === activeTab) ?? tabs[0];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="glass-surface modal-card settings-modal" onClick={(e) => e.stopPropagation()}>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="sr-only"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) await handleImportFile(file);
            e.target.value = '';
          }}
        />

        <div className="settings-split-layout">
          <aside className="settings-sidebar" aria-label="Settings categories">
            <div className="settings-sidebar-header">
              <div className="settings-header-icon">
                <Icon name="settings" size={16} />
              </div>
              <h2>Settings</h2>
            </div>

            <nav className="settings-nav" role="tablist" aria-orientation="vertical">
              {tabs.map((tab) => {
                const selected = currentTab.id === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={`settings-nav-btn ${selected ? 'active' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <Icon name={tab.icon} size={15} className="settings-nav-icon" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>

          <div className="settings-main">
            <div className="modal-header settings-pane-header">
              <div className="modal-brand">
                <div className="settings-header-icon">
                  <Icon name={currentTab.icon} size={17} />
                </div>
                <div>
                  <h2>{currentTab.label}</h2>
                  <p>{currentTab.subtitle}</p>
                </div>
              </div>
              <button type="button" className="primary-pill-btn" onClick={onClose}>
                Done
              </button>
            </div>

            <div className="modal-body settings-pane-body" role="tabpanel">
              {banner && (
                <div className={`settings-banner ${banner.isError ? 'error' : 'success'}`}>
                  <span>{banner.message}</span>
                  <button
                    type="button"
                    className="row-icon-btn"
                    onClick={() => setBanner(null)}
                    aria-label="Dismiss message"
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              )}

              {currentTab.id === 'appearance' && (
                <section className="help-section">
                  <h3>Appearance &amp; Canvas</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Theme</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.themeMode}
                        onChange={(e) => drawingStore.setThemeMode(e.target.value as ThemeMode)}
                      >
                        <option value="light">Light</option>
                        <option value="dark">Dark</option>
                        <option value="system">System</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Warm Paper</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.appSettings.isWarmPaper && !state.appSettings.isDarkMode}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            isWarmPaper: e.target.checked,
                            ...(e.target.checked && state.appSettings.isDarkMode
                              ? { themeMode: 'light', isDarkMode: false }
                              : {}),
                          })
                        }
                      />
                    </label>

                    <label className="settings-row">
                      <span>Canvas Background</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.canvasBackground}
                        onChange={(e) => drawingStore.setCanvasBackground(e.target.value as CanvasBackground)}
                      >
                        <option value="none">Plain</option>
                        <option value="grid">Grid</option>
                        <option value="dots">Dots</option>
                        <option value="ruled">Ruled</option>
                      </select>
                    </label>

                    <label
                      className={`settings-row settings-row-slider${
                        state.appSettings.canvasBackground === 'none' ? ' settings-row-disabled' : ''
                      }`}
                    >
                      <span>Grid / Dots / Ruled Size</span>
                      <div className="settings-range-wrap">
                        <input
                          type="range"
                          className="settings-range"
                          min={CANVAS_BACKGROUND_SIZE_MIN}
                          max={CANVAS_BACKGROUND_SIZE_MAX}
                          step={2}
                          disabled={state.appSettings.canvasBackground === 'none'}
                          value={state.appSettings.canvasBackgroundSize ?? DEFAULT_CANVAS_BACKGROUND_SIZE}
                          onChange={(e) =>
                            drawingStore.setAppSettings({
                              canvasBackgroundSize: Number(e.target.value),
                            })
                          }
                        />
                        <span className="settings-range-value">
                          {state.appSettings.canvasBackgroundSize ?? DEFAULT_CANVAS_BACKGROUND_SIZE} px
                        </span>
                      </div>
                    </label>

                    <label className="settings-row">
                      <span>Toolbar Position</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.toolbarDockEdge}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ toolbarDockEdge: e.target.value as ToolbarDockEdge })
                        }
                      >
                        <option value="top">Top</option>
                        <option value="bottom">Bottom</option>
                        <option value="left">Left</option>
                        <option value="right">Right</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Export Theme</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.exportThemeMode ?? 'matchTheme'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            exportThemeMode: e.target.value as 'matchTheme' | 'alwaysLight',
                          })
                        }
                      >
                        <option value="matchTheme">Match Theme</option>
                        <option value="alwaysLight">Always Light</option>
                      </select>
                    </label>
                  </div>

                  {(() => {
                    const leftPrimary = state.appSettings.tabbedSwipeLeftAction ?? 'trash';
                    const leftSecondary = state.appSettings.tabbedSwipeLeftSecondaryAction ?? 'none';
                    const rightPrimary = state.appSettings.tabbedSwipeRightAction ?? 'pin';
                    const rightSecondary = state.appSettings.tabbedSwipeRightSecondaryAction ?? 'none';
                    const leadingResolved = resolveTabbedSwipeActions(
                      'leading',
                      rightPrimary,
                      rightSecondary
                    );
                    const trailingResolved = resolveTabbedSwipeActions(
                      'trailing',
                      leftPrimary,
                      leftSecondary
                    );
                    const isDefault =
                      leftPrimary === 'trash' &&
                      leftSecondary === 'none' &&
                      rightPrimary === 'pin' &&
                      rightSecondary === 'none';
                    const optionFor = (val: TabbedSwipeAction) =>
                      TABBED_SWIPE_ACTION_OPTIONS.find((o) => o.value === val)!;
                    return (
                      <>
                        <div className="settings-section-heading-row">
                          <h3>Tabbed Sidebar Swipe Actions</h3>
                          {!isDefault && (
                            <button
                              type="button"
                              className="settings-link-btn"
                              onClick={() =>
                                drawingStore.setAppSettings({
                                  tabbedSwipeLeftAction: 'trash',
                                  tabbedSwipeLeftSecondaryAction: 'none',
                                  tabbedSwipeRightAction: 'pin',
                                  tabbedSwipeRightSecondaryAction: 'none',
                                })
                              }
                            >
                              Reset defaults
                            </button>
                          )}
                        </div>
                        <div className="help-card settings-card">
                          <p className="settings-hint">
                            Swipe left or right with two fingers (or touch) on a tab in Tabbed view to reveal quick actions.
                          </p>
                          <div className="settings-swipe-preview" aria-hidden="true">
                            <div className="settings-swipe-preview-side">
                              {leadingResolved.length === 0 ? (
                                <span className="settings-swipe-chip is-empty">Off</span>
                              ) : (
                                leadingResolved.map((act) => {
                                  const meta = optionFor(act);
                                  return (
                                    <span
                                      key={act}
                                      className={`settings-swipe-chip tone-${meta.tone}`}
                                    >
                                      {meta.shortLabel}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                            <span className="settings-swipe-preview-row">← Swipe tab →</span>
                            <div className="settings-swipe-preview-side">
                              {trailingResolved.length === 0 ? (
                                <span className="settings-swipe-chip is-empty">Off</span>
                              ) : (
                                trailingResolved.map((act) => {
                                  const meta = optionFor(act);
                                  return (
                                    <span
                                      key={act}
                                      className={`settings-swipe-chip tone-${meta.tone}`}
                                    >
                                      {meta.shortLabel}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                          </div>

                          <label className="settings-row">
                            <span>Swipe Left (Primary)</span>
                            <select
                              className="settings-select"
                              aria-label="Swipe Left Primary Action"
                              value={leftPrimary}
                              onChange={(e) =>
                                drawingStore.setAppSettings({
                                  tabbedSwipeLeftAction: e.target.value as TabbedSwipeAction,
                                })
                              }
                            >
                              {TABBED_SWIPE_ACTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.settingsLabel}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="settings-row">
                            <span>Swipe Left (Secondary)</span>
                            <select
                              className="settings-select"
                              aria-label="Swipe Left Secondary Action"
                              value={leftSecondary}
                              onChange={(e) =>
                                drawingStore.setAppSettings({
                                  tabbedSwipeLeftSecondaryAction: e.target.value as TabbedSwipeAction,
                                })
                              }
                            >
                              {TABBED_SWIPE_ACTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.settingsLabel}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="settings-row">
                            <span>Swipe Right (Primary)</span>
                            <select
                              className="settings-select"
                              aria-label="Swipe Right Primary Action"
                              value={rightPrimary}
                              onChange={(e) =>
                                drawingStore.setAppSettings({
                                  tabbedSwipeRightAction: e.target.value as TabbedSwipeAction,
                                })
                              }
                            >
                              {TABBED_SWIPE_ACTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.settingsLabel}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="settings-row">
                            <span>Swipe Right (Secondary)</span>
                            <select
                              className="settings-select"
                              aria-label="Swipe Right Secondary Action"
                              value={rightSecondary}
                              onChange={(e) =>
                                drawingStore.setAppSettings({
                                  tabbedSwipeRightSecondaryAction: e.target.value as TabbedSwipeAction,
                                })
                              }
                            >
                              {TABBED_SWIPE_ACTION_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.settingsLabel}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      </>
                    );
                  })()}
                </section>
              )}

              {currentTab.id === 'pdf' && (
                <section className="help-section">
                  <h3>PDF Reader</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Default Page Layout</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.defaultPDFScrollMode ?? 'continuous'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            defaultPDFScrollMode: e.target.value as PDFScrollMode,
                          })
                        }
                      >
                        <option value="continuous">Continuous (Vertical)</option>
                        <option value="continuousHorizontal">Continuous (Horizontal)</option>
                        <option value="twoPage">Two Page</option>
                        <option value="singlePage">Single Page</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Default Page Fitment</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.defaultPDFZoomMode ?? 'fitWidth'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            defaultPDFZoomMode: e.target.value as PDFZoomMode,
                          })
                        }
                      >
                        <option value="fitWidth">Fit Width</option>
                        <option value="fitHeight">Fit Height</option>
                        <option value="free">Free Zoom (100%)</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Default Page Appearance</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.defaultPDFAppearance ?? 'original'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            defaultPDFAppearance: e.target.value as PDFPageAppearance,
                          })
                        }
                      >
                        <option value="original">Original</option>
                        <option value="dim">Dim</option>
                        <option value="smartInvert">Smart Invert</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Page Edge Style</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.showPDFPageShadow !== false ? 'shadow' : 'border'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            showPDFPageShadow: e.target.value === 'shadow',
                          })
                        }
                      >
                        <option value="shadow">Drop Shadow</option>
                        <option value="border">Crisp Border</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Lock Zoom by Default</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={Boolean(state.appSettings.defaultPDFZoomLocked)}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ defaultPDFZoomLocked: e.target.checked })
                        }
                      />
                    </label>

                    <label className="settings-row">
                      <span>Show Sidebar When Opening PDFs</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={Boolean(state.appSettings.defaultShowPDFSidebar)}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ defaultShowPDFSidebar: e.target.checked })
                        }
                      />
                    </label>
                  </div>
                </section>
              )}

              {currentTab.id === 'markdown' && (
                <section className="help-section">
                  <h3>Markdown</h3>
                  <p className="settings-hint">
                    Applied automatically whenever you create or open a Markdown (.md) file. You can
                    still switch between Read, Split, and Edit per file from the toolbar.
                  </p>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Default View</span>
                      <select
                        className="settings-select"
                        value={state.appSettings.defaultMarkdownViewMode ?? 'read'}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            defaultMarkdownViewMode: e.target.value as MarkdownViewMode,
                          })
                        }
                      >
                        <option value="read">Read</option>
                        <option value="split">Split</option>
                        <option value="edit">Edit</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>
                        Double-Click Read View to Edit (Esc to Exit)
                        <small className="settings-row-sub">
                          Double-click a Markdown preview in Read view to edit; press Esc to return to Read view.
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        className="settings-switch"
                        checked={state.appSettings.markdownDoubleClickToEdit !== false}
                        onChange={(e) =>
                          drawingStore.setAppSettings({
                            markdownDoubleClickToEdit: e.target.checked,
                          })
                        }
                      />
                    </label>
                  </div>
                </section>
              )}

              {currentTab.id === 'tools' && (
                <section className="help-section">
                  <h3>General &amp; Input</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Default Tool</span>
                      <select
                        className="settings-select"
                        value={state.currentTool}
                        onChange={(e) => drawingStore.selectTool(e.target.value as Tool)}
                      >
                        <option value="pen">Pen</option>
                        <option value="sharpie">Sharpie</option>
                        <option value="highlighter">Highlighter</option>
                        <option value="fill">Fill</option>
                        <option value="shape">Shapes</option>
                        <option value="text">Text</option>
                        <option value="pointer">Select (Pointer)</option>
                        <option value="select">Select (Lasso)</option>
                        <option value="eraser">Eraser</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>
                        Auto-Detect Shapes (Draw &amp; Hold)
                        <small className="settings-row-sub">
                          Pause briefly at the end of a drawn stroke to snap it into a clean line, ellipse, or rectangle.
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.appSettings.enableShapeDetection !== false}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ enableShapeDetection: e.target.checked })
                        }
                      />
                    </label>

                    <label className="settings-row">
                      <span>
                        Stroke Smoothing
                        <small className="settings-row-sub">
                          Gently stabilizes pen, sharpie, and highlighter curves for a natural paper feel while preserving sharp corners.
                        </small>
                      </span>
                      <div className="settings-range-wrap">
                        <input
                          type="range"
                          className="settings-range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round((state.appSettings.strokeSmoothing ?? DEFAULT_STROKE_SMOOTHING) * 100)}
                          onChange={(e) =>
                            drawingStore.setAppSettings({
                              strokeSmoothing: Number(e.target.value) / 100,
                            })
                          }
                        />
                        <span className="settings-range-value">
                          {describeStrokeSmoothing(state.appSettings.strokeSmoothing ?? DEFAULT_STROKE_SMOOTHING)} ·{' '}
                          {Math.round((state.appSettings.strokeSmoothing ?? DEFAULT_STROKE_SMOOTHING) * 100)}%
                        </span>
                      </div>
                    </label>

                    <label className="settings-row">
                      <span>Reveal Tool Options on Single Tap</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.appSettings.revealSettingsOnSingleTap}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ revealSettingsOnSingleTap: e.target.checked })
                        }
                      />
                    </label>

                    <label className="settings-row">
                      <span>Stylus / Pencil Only</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.appSettings.pencilOnly}
                        onChange={(e) => drawingStore.setAppSettings({ pencilOnly: e.target.checked })}
                      />
                    </label>

                    <div className="settings-row">
                      <span>
                        Touch Pan Gesture
                        <small className="settings-row-sub">
                          Choose whether one or two fingers pan the canvas. Two fingers always pan when zoom is locked.
                        </small>
                      </span>
                      <div className="settings-segmented">
                        {CANVAS_TOUCH_PAN_MODES.map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            className={`settings-seg-btn ${
                              state.appSettings.touchPanMode === mode ? 'active' : ''
                            }`}
                            onClick={() => drawingStore.setAppSettings({ touchPanMode: mode })}
                          >
                            {mode === 'singleFinger' ? '1 Finger' : '2 Fingers'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <h3 style={{ marginTop: 14 }}>Drawing Tools</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Pen Width</span>
                      <select
                        className="settings-select"
                        value={state.penSettings.thickness}
                        onChange={(e) => drawingStore.setPenThickness(Number(e.target.value))}
                      >
                        {state.penSettings.widthOptions.map((w) => (
                          <option key={w} value={w}>
                            {w} pt
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Sharpie Width</span>
                      <select
                        className="settings-select"
                        value={state.sharpieSettings.thickness}
                        onChange={(e) => drawingStore.setSharpieThickness(Number(e.target.value))}
                      >
                        {state.sharpieSettings.widthOptions.map((w) => (
                          <option key={w} value={w}>
                            {w} pt
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Highlighter Width</span>
                      <select
                        className="settings-select"
                        value={state.highlighterSettings.thickness}
                        onChange={(e) => drawingStore.setHighlighterThickness(Number(e.target.value))}
                      >
                        {state.highlighterSettings.widthOptions.map((w) => (
                          <option key={w} value={w}>
                            {w} pt
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Highlighter Opacity</span>
                      <select
                        className="settings-select"
                        value={state.highlighterSettings.opacity}
                        onChange={(e) => drawingStore.setHighlighterOpacity(Number(e.target.value))}
                      >
                        {state.highlighterSettings.opacityOptions.map((op) => (
                          <option key={op} value={op}>
                            {Math.round(op * 100)}%
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Text Font Size</span>
                      <select
                        className="settings-select"
                        value={state.textSettings.fontSize}
                        onChange={(e) => drawingStore.setTextFontSize(Number(e.target.value))}
                      >
                        {state.textSettings.sizeOptions.map((size) => (
                          <option key={size} value={size}>
                            {size} pt
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <h3 style={{ marginTop: 14 }}>Shapes &amp; Fill</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Shape Style</span>
                      <select
                        className="settings-select"
                        value={state.shapeSettings.kind}
                        onChange={(e) => drawingStore.setShapeKind(e.target.value as ShapeKind)}
                      >
                        <option value="rectangle">Rectangle</option>
                        <option value="ellipse">Ellipse</option>
                        <option value="triangle">Triangle</option>
                        <option value="diamond">Diamond</option>
                        <option value="line">Line</option>
                        <option value="arrow">Arrow</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Filled Shapes by Default</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.shapeSettings.isFilled}
                        onChange={(e) => drawingStore.setShapeSettings({ isFilled: e.target.checked })}
                      />
                    </label>

                    <label className="settings-row">
                      <span>Fill Overlap Mode</span>
                      <select
                        className="settings-select"
                        value={state.fillSettings.overlapMode}
                        onChange={(e) =>
                          drawingStore.setFillSettings({ overlapMode: e.target.value as FillOverlapMode })
                        }
                      >
                        <option value="replace">Replace</option>
                        <option value="blend">Blend</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Auto-Close Drawn Fill Shapes</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.fillSettings.autoCloseDrawnShape !== false}
                        onChange={(e) =>
                          drawingStore.setFillSettings({ autoCloseDrawnShape: e.target.checked })
                        }
                      />
                    </label>

                    <label className="settings-row">
                      <span>
                        Draw Outline on Fill Shapes
                        <small className="settings-row-sub">
                          Uses your active pen color and stays grouped with the fill when moved.
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.fillSettings.drawOutline !== false}
                        onChange={(e) =>
                          drawingStore.setFillSettings({ drawOutline: e.target.checked })
                        }
                      />
                    </label>
                  </div>

                  <h3 style={{ marginTop: 14 }}>Eraser</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Eraser Mode</span>
                      <select
                        className="settings-select"
                        value={state.eraserSettings.mode}
                        onChange={(e) => drawingStore.setEraserMode(e.target.value as EraserMode)}
                      >
                        <option value="full">Full Stroke</option>
                        <option value="partial">Partial</option>
                      </select>
                    </label>

                    <label className="settings-row">
                      <span>Eraser Target</span>
                      <select
                        className="settings-select"
                        value={state.eraserSettings.eraseTarget}
                        onChange={(e) =>
                          drawingStore.setEraserSettings({ eraseTarget: e.target.value as EraseTarget })
                        }
                      >
                        <option value="all">All</option>
                        <option value="pen">Pen</option>
                        <option value="sharpie">Sharpie</option>
                        <option value="highlighter">Highlighter</option>
                        <option value="fill">Fill</option>
                      </select>
                    </label>
                  </div>

                  <h3 style={{ marginTop: 14 }}>Tool Pointer</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>
                        Tool Pointer Shadows
                        <small className="settings-row-sub">
                          Shows progressive Freeform-style cast shadows with conical pen, marker, highlighter, fill, and eraser silhouettes.
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={Boolean(state.appSettings.showToolPointerShadow)}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ showToolPointerShadow: e.target.checked })
                        }
                      />
                    </label>
                    <label className="settings-row">
                      <span>
                        Show Zoom Indicator
                        <small className="settings-row-sub">
                          Briefly shows the zoom percentage and lock controls while zooming.
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={state.appSettings.showZoomIndicator !== false}
                        onChange={(e) =>
                          drawingStore.setAppSettings({ showZoomIndicator: e.target.checked })
                        }
                      />
                    </label>
                  </div>
                </section>
              )}

              {currentTab.id === 'toolbar' && (() => {
                const pinned = state.pinnedToolbarItems.filter((id) => id !== 'home');
                const available = drawingStore.unpinnedToolbarItems.filter((id) => id !== 'home');
                return (
                  <section className="help-section">
                    <h3>Toolbar Customization</h3>
                    <p className="settings-hint">
                      Pin tools like Shapes, Text, Highlighter, Cut, or Layer Order directly onto your
                      floating toolbar. Drag the toolbar to any edge to tuck it away, or right-click
                      anytime for quick customization.
                    </p>
                    <div className="help-card settings-card">
                      <label className="settings-row">
                        <span>Dock Position</span>
                        <select
                          className="settings-select"
                          value={state.appSettings.toolbarDockEdge}
                          onChange={(e) =>
                            drawingStore.setAppSettings({
                              toolbarDockEdge: e.target.value as ToolbarDockEdge,
                            })
                          }
                        >
                          <option value="top">Top</option>
                          <option value="bottom">Bottom</option>
                          <option value="left">Left</option>
                          <option value="right">Right</option>
                        </select>
                      </label>
                      <label className="settings-row">
                        <span>Auto-Hide Tool Options on Draw</span>
                        <input
                          type="checkbox"
                          checked={state.appSettings.autoHideToolOptionsOnDraw !== false}
                          onChange={(e) =>
                            drawingStore.setAppSettings({
                              autoHideToolOptionsOnDraw: e.target.checked,
                            })
                          }
                        />
                      </label>
                      <div className="settings-row">
                        <span>Presets</span>
                        <div className="settings-presets-row">
                          {(Object.keys(TOOLBAR_PRESETS) as ToolbarPresetID[]).map((pid) => {
                            const preset = TOOLBAR_PRESETS[pid];
                            const active =
                              pinned.length === preset.items.length &&
                              preset.items.every((it, i) => pinned[i] === it);
                            return (
                              <button
                                key={pid}
                                type="button"
                                className={`secondary-pill-btn settings-inline-btn ${active ? 'active-preset' : ''}`}
                                onClick={() => {
                                  drawingStore.applyToolbarPreset(pid);
                                  setBanner({
                                    message: `Applied ${preset.label} toolbar preset.`,
                                    isError: false,
                                  });
                                }}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="settings-row">
                        <span>Default Layout</span>
                        <button
                          type="button"
                          className="secondary-pill-btn settings-inline-btn"
                          onClick={() => {
                            drawingStore.resetToolbarLayout();
                            setBanner({ message: 'Toolbar layout reset to defaults.', isError: false });
                          }}
                        >
                          <Icon name="restore" size={13} />
                          <span>Reset Default Toolbar</span>
                        </button>
                      </div>
                    </div>

                    <h3 style={{ marginTop: 14 }}>Pinned Tools ({pinned.length})</h3>
                    <div className="help-card settings-card settings-toolbar-list">
                      {pinned.map((item, idx) => {
                        const info = TOOLBAR_ITEM_INFO[item];
                        return (
                          <div key={item} className="settings-toolbar-row">
                            <span className="settings-toolbar-item-info">
                              <Icon name={info.icon} size={15} />
                              <span>{info.label}</span>
                            </span>
                            <div className="settings-toolbar-item-actions">
                              <button
                                type="button"
                                className="row-icon-btn"
                                disabled={idx === 0}
                                title="Move Up"
                                aria-label={`Move ${info.label} up`}
                                onClick={() => {
                                  if (idx > 0) drawingStore.pinToolbarItem(item, pinned[idx - 1]);
                                }}
                              >
                                <Icon name="arrowUp" size={13} />
                              </button>
                              <button
                                type="button"
                                className="row-icon-btn"
                                disabled={idx === pinned.length - 1}
                                title="Move Down"
                                aria-label={`Move ${info.label} down`}
                                onClick={() => {
                                  if (idx < pinned.length - 1) {
                                    drawingStore.pinToolbarItem(pinned[idx + 1], item);
                                  }
                                }}
                              >
                                <Icon name="arrowDown" size={13} />
                              </button>
                              <button
                                type="button"
                                className="row-icon-btn"
                                title="Unpin from Toolbar"
                                aria-label={`Unpin ${info.label}`}
                                onClick={() => drawingStore.unpinToolbarItem(item)}
                              >
                                <Icon name="minus" size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {available.length > 0 && (
                      <>
                        <h3 style={{ marginTop: 14 }}>Available Tools ({available.length})</h3>
                        <div className="help-card settings-card settings-toolbar-list">
                          {available.map((item) => {
                            const info = TOOLBAR_ITEM_INFO[item];
                            return (
                              <div key={item} className="settings-toolbar-row">
                                <span className="settings-toolbar-item-info">
                                  <Icon name={info.icon} size={15} />
                                  <span>{info.label}</span>
                                </span>
                                <div className="settings-toolbar-item-actions">
                                  <button
                                    type="button"
                                    className="secondary-pill-btn settings-inline-btn"
                                    aria-label={`Pin ${info.label}`}
                                    onClick={() => drawingStore.pinToolbarItem(item)}
                                  >
                                    <Icon name="plus" size={12} />
                                    <span>Pin</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </section>
                );
              })()}

              {currentTab.id === 'palettes' && (
                <section className="help-section">
                  <h3>Palette Theme</h3>
                  <div className="help-card settings-card">
                    <div className="settings-row">
                      <div className="settings-segmented settings-segmented-full">
                        <button
                          type="button"
                          className={`settings-seg-btn ${!paletteDark ? 'active' : ''}`}
                          onClick={() => setPaletteDark(false)}
                        >
                          Light Mode
                        </button>
                        <button
                          type="button"
                          className={`settings-seg-btn ${paletteDark ? 'active' : ''}`}
                          onClick={() => setPaletteDark(true)}
                        >
                          Dark Mode
                        </button>
                      </div>
                    </div>
                  </div>

                  <h3 style={{ marginTop: 14 }}>Tool Swatches</h3>
                  <div className="help-card settings-card">
                    {PALETTE_TOOLS.map(({ tool, label, icon }) => {
                      const presets = getPresetsFor(tool);
                      return (
                        <div key={tool} className="settings-palette-row">
                          <div className="settings-palette-header">
                            <span className="settings-palette-title">
                              <Icon name={icon} size={14} />
                              <span>{label}</span>
                            </span>
                            <button
                              type="button"
                              className="settings-palette-reset-btn"
                              title={`Reset ${label} ${paletteDark ? 'Dark' : 'Light'} palette`}
                              aria-label={`Reset ${label} ${paletteDark ? 'Dark' : 'Light'} palette`}
                              onClick={() => {
                                drawingStore.resetToolPresets(tool, paletteDark);
                                setBanner({
                                  message: `Reset ${label} ${paletteDark ? 'Dark' : 'Light'} palette.`,
                                  isError: false,
                                });
                              }}
                            >
                              <Icon name="restore" size={12} />
                              <span>Reset</span>
                            </button>
                          </div>
                          <div className="settings-palette-swatches">
                            {presets.map((c, idx) => (
                              <label
                                key={idx}
                                className="settings-swatch-picker"
                                title={`${label} color ${idx + 1} (${colorToHex(c)})`}
                                style={{ backgroundColor: colorToHex(c) }}
                              >
                                <input
                                  type="color"
                                  value={colorToHex(c)}
                                  onChange={(e) =>
                                    drawingStore.updateToolPresetColor(
                                      tool,
                                      idx,
                                      paletteDark,
                                      hexToColor(e.target.value)
                                    )
                                  }
                                />
                              </label>
                            ))}
                          </div>
                        </div>
                      );
                    })}

                    <p className="settings-footnote" style={{ marginTop: 6 }}>
                      Customize the 9 preset swatches for each tool in Light and Dark mode. Custom palettes are saved automatically and included in exported settings files.
                    </p>
                  </div>
                </section>
              )}

              {currentTab.id === 'backup' && (
                <section className="help-section">
                  <h3>Backup &amp; Restore</h3>
                  <div className="help-card settings-card">
                    <div className="settings-actions-row">
                      <button type="button" className="secondary-pill-btn settings-action-btn" onClick={handleExport}>
                        <Icon name="upload" size={14} />
                        <span>Export Settings…</span>
                      </button>
                      <button
                        type="button"
                        className="secondary-pill-btn settings-action-btn"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Icon name="download" size={14} />
                        <span>Import Settings…</span>
                      </button>
                    </div>

                    {!confirmReset ? (
                      <button
                        type="button"
                        className="settings-reset-btn"
                        onClick={() => setConfirmReset(true)}
                      >
                        <Icon name="restore" size={14} />
                        <span>Reset All Settings to Factory Defaults</span>
                      </button>
                    ) : (
                      <div className="settings-reset-confirm">
                        <span>Restore all settings and toolbar layout? Your boards will not be affected.</span>
                        <div className="settings-reset-confirm-actions">
                          <button
                            type="button"
                            className="secondary-pill-btn settings-inline-btn"
                            onClick={() => setConfirmReset(false)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="danger-pill-btn settings-inline-btn"
                            onClick={() => {
                              drawingStore.resetAllSettingsToFactory();
                              setConfirmReset(false);
                              setBanner({ message: 'Settings reset to factory defaults.', isError: false });
                            }}
                          >
                            Reset
                          </button>
                        </div>
                      </div>
                    )}

                    <p className="settings-footnote">
                      Exported settings files (.json) include appearance, canvas defaults, tool preferences,
                      color palettes, and toolbar layout — and can be imported across macOS, iPadOS, and Web.
                    </p>
                  </div>
                </section>
              )}

              {currentTab.id === 'diagnostics' && (
                <section className="help-section">
                  <h3>Diagnostics &amp; Troubleshooting</h3>
                  <div className="help-card settings-card">
                    <label className="settings-row">
                      <span>Enable Diagnostic Logs</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={
                          desktop && diagStatus
                            ? diagStatus.enabled
                            : Boolean(state.appSettings.enableDiagnosticLogs)
                        }
                        onChange={(e) => void handleToggleDiagnostics(e.target.checked)}
                      />
                    </label>

                    {desktop ? (
                      <>
                        <div className="settings-row settings-diag-path-row">
                          <span>Log File</span>
                          <code className="settings-diag-path" title={diagStatus?.logPath || `~/${DIAGNOSTIC_LOG_FILENAME}`}>
                            {diagStatus?.logPath || `~/${DIAGNOSTIC_LOG_FILENAME}`}
                          </code>
                        </div>
                        <div className="settings-actions-row">
                          <button
                            type="button"
                            className="secondary-pill-btn settings-action-btn"
                            onClick={() => void desktop.revealDiagnosticLog?.()}
                          >
                            <Icon name="folder" size={14} />
                            <span>Reveal Log File</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-pill-btn settings-action-btn"
                            disabled={!diagStatus?.exists}
                            onClick={() => void handleClearDiagnosticLog()}
                          >
                            <Icon name="trash" size={14} />
                            <span>Clear Log</span>
                          </button>
                        </div>
                        <p className="settings-footnote">
                          Disabled by default. Turn this on when Whiteboard is misbehaving to record errors
                          and troubleshooting details locally in your home directory (never uploaded anywhere).
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="settings-actions-row">
                          <button
                            type="button"
                            className="secondary-pill-btn settings-action-btn"
                            disabled={
                              !state.appSettings.enableDiagnosticLogs &&
                              diagnosticsLogger.getBufferedLineCount() === 0
                            }
                            onClick={() => {
                              diagnosticsLogger.downloadBufferedLogs();
                              setBanner({
                                message: `Downloaded ${DIAGNOSTIC_LOG_FILENAME}.`,
                                isError: false,
                              });
                            }}
                          >
                            <Icon name="download" size={14} />
                            <span>Download Log File</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-pill-btn settings-action-btn"
                            disabled={diagnosticsLogger.getBufferedLineCount() === 0}
                            onClick={() => void handleClearDiagnosticLog()}
                          >
                            <Icon name="trash" size={14} />
                            <span>Clear Log</span>
                          </button>
                        </div>
                        <p className="settings-footnote">
                          Disabled by default. Turn this on when Whiteboard is misbehaving to collect local
                          diagnostic logs in memory, then download <code>{DIAGNOSTIC_LOG_FILENAME}</code> to
                          attach to a bug report. In the Desktop and macOS apps, logs are saved directly in
                          your home directory.
                        </p>
                      </>
                    )}
                  </div>
                </section>
              )}

              {currentTab.id === 'updates' && desktop && (
                <section className="help-section">
                  <h3>Desktop App &amp; Updates</h3>
                  <div className="help-card settings-card">
                    <div className="settings-row">
                      <span>Installed Build</span>
                      <span className="settings-muted-value">
                        v{desktop.version || __APP_VERSION__} · {formatDesktopPlatformLabel(desktop)}
                      </span>
                    </div>

                    <label className="settings-row">
                      <span>Automatic Updates</span>
                      <input
                        type="checkbox"
                        className="settings-switch"
                        checked={updateSettings.autoCheck}
                        onChange={(e) => {
                          const enabled = e.target.checked;
                          void desktop
                            .setUpdateSettings({ autoCheck: enabled, autoDownload: enabled })
                            .then(setUpdateSettings);
                        }}
                      />
                    </label>

                    <div className="settings-row">
                      <span className="settings-update-status">
                        {updateStatus.state === 'checking' && 'Checking for updates…'}
                        {updateStatus.state === 'downloading' &&
                          `Downloading v${updateStatus.version ?? ''}… ${updateStatus.percent ?? 0}%`}
                        {updateStatus.state === 'downloaded' &&
                          `Version ${updateStatus.version ?? ''} is ready to install.`}
                        {updateStatus.state === 'available' &&
                          `Version ${updateStatus.version ?? ''} is available.`}
                        {updateStatus.state === 'not-available' &&
                          `Up to date (v${desktop.version || __APP_VERSION__}).`}
                        {updateStatus.state === 'error' &&
                          (updateStatus.message || 'Update check failed.')}
                        {updateStatus.state === 'unsupported' &&
                          (updateStatus.message || 'Updates are enabled in packaged releases.')}
                        {updateStatus.state === 'idle' && 'Checks GitHub Releases only — never uploads files.'}
                      </span>

                      {updateStatus.state === 'downloaded' ? (
                        <button
                          type="button"
                          className="primary-pill-btn settings-inline-btn"
                          onClick={() => void desktop.quitAndInstallUpdate()}
                        >
                          <span>Restart &amp; Update</span>
                        </button>
                      ) : updateStatus.state === 'available' ? (
                        <button
                          type="button"
                          className="primary-pill-btn settings-inline-btn"
                          onClick={() => void desktop.downloadUpdate()}
                        >
                          <Icon name="download" size={13} />
                          <span>Download</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="secondary-pill-btn settings-inline-btn"
                          disabled={
                            updateStatus.state === 'checking' ||
                            updateStatus.state === 'downloading'
                          }
                          onClick={() => void desktop.checkForUpdates()}
                        >
                          <Icon name="restore" size={13} />
                          <span>
                            {updateStatus.state === 'checking' ? 'Checking…' : 'Check Now'}
                          </span>
                        </button>
                      )}
                    </div>

                    <p className="settings-footnote">
                      Your canvas and PDF viewer are strictly isolated from the network. Turning off Automatic
                      Updates keeps the desktop app 100% air-gapped.
                    </p>
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
