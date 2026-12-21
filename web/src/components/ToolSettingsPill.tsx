import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { drawingStore, useDrawingSelector } from '../store/drawingStore';
import {
  colorToCss,
  colorToHex,
  CONNECTOR_ARROWHEADS,
  hexToColor,
  STROKE_DASH_STYLES,
  type CodableColor,
  type ConnectorArrowhead,
  type ShapeKind,
  type StrokeDashStyle,
  type Tool,
} from '../types/model';
import { isLineLikeShape } from '../engine/geometry';
import { Icon, type IconName } from './Icons';

interface ToolSettingsPillProps {
  tool: Tool;
}

type PresetKind = 'pen' | 'sharpie' | 'highlighter' | 'fill' | 'shape' | 'text';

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

export const ToolSettingsPill: React.FC<ToolSettingsPillProps> = ({ tool }) => {
  const state = useDrawingSelector((s) => ({
    activeRichTextState: s.activeRichTextState,
    currentTool: s.currentTool,
    editingTextSelection: s.editingTextSelection,
    eraserSettings: s.eraserSettings,
    fillPresetIndex: s.fillPresetIndex,
    fillSettings: s.fillSettings,
    highlighterPresetIndex: s.highlighterPresetIndex,
    highlighterSettings: s.highlighterSettings,
    isEditingText: s.isEditingText,
    penPresetIndex: s.penPresetIndex,
    penSettings: s.penSettings,
    shapePresetIndex: s.shapePresetIndex,
    shapeSettings: s.shapeSettings,
    sharpiePresetIndex: s.sharpiePresetIndex,
    sharpieSettings: s.sharpieSettings,
    textPresetIndex: s.textPresetIndex,
    appSettings: s.appSettings,
    textSettings: s.textSettings,
  }));
  const colorInputRef = useRef<HTMLInputElement>(null);
  const editingSlotRef = useRef<{ kind: PresetKind; index: number } | null>(null);
  const lastTapRef = useRef<{ key: string; time: number }>({ key: '', time: 0 });
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 16, top: 64 });
  const pillRef = useRef<HTMLDivElement>(null);
  const directMenuRef = useRef<HTMLDivElement>(null);
  const activeTriggerRef = useRef<HTMLButtonElement | null>(null);

  const dockEdge = state.appSettings.toolbarDockEdge;
  const isVertical = tool !== 'text' && (dockEdge === 'left' || dockEdge === 'right');

  useEffect(() => {
    if (!openMenu) return;
    const positionMenu = () => {
      const btn = activeTriggerRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const menuW = directMenuRef.current?.offsetWidth ?? 156;
      const menuH = directMenuRef.current?.offsetHeight ?? 140;
      let left = r.left + r.width / 2 - menuW / 2;
      let top = r.bottom + 8;
      if (dockEdge === 'bottom') {
        top = r.top - menuH - 8;
      } else if (dockEdge === 'left') {
        left = r.right + 10;
        top = r.top + r.height / 2 - menuH / 2;
      } else if (dockEdge === 'right') {
        left = r.left - menuW - 10;
        top = r.top + r.height / 2 - menuH / 2;
      }
      left = Math.max(12, Math.min(window.innerWidth - menuW - 12, left));
      top = Math.max(12, Math.min(window.innerHeight - menuH - 12, top));
      setMenuPos({ left, top });
    };
    positionMenu();
    const rafId = window.requestAnimationFrame(positionMenu);
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (pillRef.current?.contains(target) || directMenuRef.current?.contains(target)) return;
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', positionMenu);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', positionMenu);
    };
  }, [openMenu, dockEdge]);

  const toggleDirectMenu = (menuId: string, e: React.MouseEvent<HTMLButtonElement>) => {
    if (openMenu === menuId) {
      setOpenMenu(null);
      activeTriggerRef.current = null;
    } else {
      activeTriggerRef.current = e.currentTarget;
      setOpenMenu(menuId);
    }
  };

  const renderDirectMenu = (children: React.ReactNode) => {
    const el = (
      <div
        ref={directMenuRef}
        className="glass-surface pill-direct-menu"
        role="menu"
        style={{ left: menuPos.left, top: menuPos.top }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    );
    return typeof document !== 'undefined' ? createPortal(el, document.body) : el;
  };

  if (tool === 'select' || tool === 'pointer') {
    return (
      <div
        ref={pillRef}
        className={`glass-capsule tool-settings-pill ${isVertical ? 'vertical' : ''}`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="eraser-mode-row selection-mode-row">
          <button
            type="button"
            className={`selection-mode-btn ${state.currentTool === 'pointer' ? 'active' : ''}`}
            data-tooltip="Pointer / Marquee Select"
            data-shortcut="V"
            aria-label="Pointer / Marquee Select (V)"
            aria-pressed={state.currentTool === 'pointer'}
            onClick={() => drawingStore.selectTool('pointer')}
          >
            <Icon name="pointer" size={15} />
            {!isVertical && <span>Pointer</span>}
          </button>
          <button
            type="button"
            className={`selection-mode-btn ${state.currentTool === 'select' ? 'active' : ''}`}
            data-tooltip="Freehand Lasso Select"
            data-shortcut="⇧S"
            aria-label="Freehand Lasso Select (⇧S)"
            aria-pressed={state.currentTool === 'select'}
            onClick={() => drawingStore.selectTool('select')}
          >
            <Icon name="select" size={15} />
            {!isVertical && <span>Lasso</span>}
          </button>
        </div>
      </div>
    );
  }

  const openColorPicker = (kind: PresetKind, index: number, current: CodableColor) => {
    editingSlotRef.current = { kind, index };
    if (colorInputRef.current) {
      colorInputRef.current.value = colorToHex(current);
      colorInputRef.current.click();
    }
  };

  const renderPresetRow = (
    kind: PresetKind,
    presets: CodableColor[],
    selectedIndex: number,
    onSelect: (idx: number) => void
  ) => (
    <div className="preset-row">
      {presets.map((c, idx) => (
        <button
          key={idx}
          type="button"
          className={`color-swatch ${idx === selectedIndex ? 'selected' : ''}`}
          style={{ backgroundColor: colorToCss(c) }}
          title={`Color ${idx + 1} (double-click to customize)`}
          onClick={() => {
            const now = Date.now();
            const key = `${kind}-${idx}`;
            if (lastTapRef.current.key === key && now - lastTapRef.current.time < 320) {
              lastTapRef.current = { key: '', time: 0 };
              openColorPicker(kind, idx, c);
            } else {
              lastTapRef.current = { key, time: now };
              onSelect(idx);
            }
          }}
        />
      ))}
      <button
        type="button"
        className="rainbow-wheel-btn"
        title="Customize Active Color Swatch"
        aria-label="Customize Active Color Swatch"
        onClick={() => {
          const safeIdx = selectedIndex >= 0 && selectedIndex < presets.length ? selectedIndex : 0;
          if (presets[safeIdx]) openColorPicker(kind, safeIdx, presets[safeIdx]);
        }}
      >
        <span className="rainbow-wheel-inner">+</span>
      </button>
    </div>
  );

  const fillGapLabel =
    state.fillSettings.gapTolerance < 1.0
      ? 'Strict'
      : state.fillSettings.gapTolerance < 4.0
      ? 'Auto'
      : 'Wide';

  const fillGapIcon =
    state.fillSettings.gapTolerance < 1.0
      ? 'lock'
      : state.fillSettings.gapTolerance < 4.0
      ? 'wand'
      : 'arrowsH';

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

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';

  return (
    <div
      ref={pillRef}
      className={
        tool === 'text'
          ? 'glass-surface tool-settings-pill text-floating-bar'
          : `glass-capsule tool-settings-pill ${isVertical ? 'vertical' : ''} dock-${dockEdge}`
      }
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (tool === 'text') e.preventDefault();
      }}
    >
      <input
        ref={colorInputRef}
        type="color"
        className="sr-only"
        onChange={(e) => {
          const slot = editingSlotRef.current;
          if (!slot) return;
          const color = hexToColor(e.target.value);
          if (slot.kind === 'pen') drawingStore.updatePenPresetColor(slot.index, color);
          else if (slot.kind === 'sharpie') drawingStore.updateSharpiePresetColor(slot.index, color);
          else if (slot.kind === 'highlighter') drawingStore.updateHighlighterPresetColor(slot.index, color);
          else if (slot.kind === 'fill') drawingStore.updateFillPresetColor(slot.index, color);
          else if (slot.kind === 'shape') drawingStore.updateShapePresetColor(slot.index, color);
          else drawingStore.updateTextPresetColor(slot.index, color);
        }}
      />

      {tool === 'pen' && (
        <>
          {renderPresetRow('pen', drawingStore.penPresets, state.penPresetIndex, (i) =>
            drawingStore.selectPenPreset(i)
          )}
          <div className="pill-divider" />
          <div className="width-row">
            {state.penSettings.widthOptions.map((w) => (
              <button
                key={w}
                type="button"
                className={`width-btn ${state.penSettings.thickness === w ? 'active' : ''}`}
                title={`Width ${w} pt`}
                onClick={() => drawingStore.setPenThickness(w)}
              >
                <span className="width-dot" style={{ width: 4 + w * 2, height: 4 + w * 2 }} />
              </button>
            ))}
            <span className="width-readout">{Math.round(state.penSettings.thickness)}pt</span>
          </div>
        </>
      )}

      {tool === 'sharpie' && (
        <>
          {renderPresetRow('sharpie', drawingStore.sharpiePresets, state.sharpiePresetIndex, (i) =>
            drawingStore.selectSharpiePreset(i)
          )}
          <div className="pill-divider" />
          <div className="width-row">
            {state.sharpieSettings.widthOptions.map((w) => (
              <button
                key={w}
                type="button"
                className={`width-btn ${state.sharpieSettings.thickness === w ? 'active' : ''}`}
                title={`Width ${w} pt`}
                onClick={() => drawingStore.setSharpieThickness(w)}
              >
                <span className="width-dot" style={{ width: 4 + w * 2, height: 4 + w * 2 }} />
              </button>
            ))}
            <span className="width-readout">{Math.round(state.sharpieSettings.thickness)}pt</span>
          </div>
        </>
      )}

      {tool === 'highlighter' && (
        <>
          {renderPresetRow(
            'highlighter',
            drawingStore.highlighterPresets,
            state.highlighterPresetIndex,
            (i) => drawingStore.selectHighlighterPreset(i)
          )}
          <div className="pill-divider" />
          <div className="width-row">
            {state.highlighterSettings.widthOptions.map((w) => (
              <button
                key={w}
                type="button"
                className={`width-btn ${state.highlighterSettings.thickness === w ? 'active' : ''}`}
                title={`Highlighter Width ${w} pt`}
                onClick={() => drawingStore.setHighlighterThickness(w)}
              >
                <span className="width-dot" style={{ width: 6 + w * 0.32, height: 6 + w * 0.32 }} />
              </button>
            ))}
            <span className="width-readout">{Math.round(state.highlighterSettings.thickness)}pt</span>
          </div>
          <div className="pill-divider" />
          <div className="pill-menu-wrap">
            <button
              type="button"
              className="pill-menu-trigger"
              title="Highlighter Opacity"
              aria-expanded={openMenu === 'hlOpacity'}
              onClick={(e) => toggleDirectMenu('hlOpacity', e)}
            >
              <span className="opacity-swatch-mini">
                <span
                  className="opacity-swatch-fill"
                  style={{
                    backgroundColor: colorToCss(
                      drawingStore.activeHighlighterColor,
                      state.highlighterSettings.opacity
                    ),
                  }}
                />
              </span>
              <span>{Math.round(state.highlighterSettings.opacity * 100)}%</span>
              {!isVertical && <Icon name="chevronDown" size={10} />}
            </button>
            {openMenu === 'hlOpacity' &&
              renderDirectMenu(
                state.highlighterSettings.opacityOptions.map((opt) => {
                  const active = Math.abs(state.highlighterSettings.opacity - opt) < 0.02;
                  return (
                    <button
                      key={opt}
                      type="button"
                      role="menuitem"
                      className={`pill-direct-menu-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        drawingStore.setHighlighterOpacity(opt);
                        setOpenMenu(null);
                      }}
                    >
                      <span>{Math.round(opt * 100)}% Opacity</span>
                      {active && <Icon name="check" size={12} />}
                    </button>
                  );
                })
              )}
          </div>
        </>
      )}

      {tool === 'fill' && (
        <>
          {renderPresetRow('fill', drawingStore.fillPresets, state.fillPresetIndex, (i) =>
            drawingStore.selectFillPreset(i)
          )}
          <div className="pill-divider" />
          <div className="pill-menu-wrap">
            <button
              type="button"
              className="pill-menu-trigger"
              title="Fill Opacity"
              aria-expanded={openMenu === 'fillOpacity'}
              onClick={(e) => toggleDirectMenu('fillOpacity', e)}
            >
              <span className="opacity-swatch-mini">
                <span
                  className="opacity-swatch-fill"
                  style={{
                    backgroundColor: colorToCss(drawingStore.activeFillColor, state.fillSettings.opacity),
                  }}
                />
              </span>
              <span>{Math.round(state.fillSettings.opacity * 100)}%</span>
              {!isVertical && <Icon name="chevronDown" size={10} />}
            </button>
            {openMenu === 'fillOpacity' &&
              renderDirectMenu(
                state.fillSettings.opacityOptions.map((opt) => {
                  const active = Math.abs(state.fillSettings.opacity - opt) < 0.01;
                  return (
                    <button
                      key={opt}
                      type="button"
                      role="menuitem"
                      className={`pill-direct-menu-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        drawingStore.setFillOpacity(opt);
                        setOpenMenu(null);
                      }}
                    >
                      <span>{Math.round(opt * 100)}% Opacity</span>
                      {active && <Icon name="check" size={12} />}
                    </button>
                  );
                })
              )}
          </div>
          <div className="pill-menu-wrap">
            <button
              type="button"
              className="pill-menu-trigger"
              title={`Gap Closing: ${fillGapLabel}`}
              aria-expanded={openMenu === 'fillGap'}
              onClick={(e) => toggleDirectMenu('fillGap', e)}
            >
              <Icon name={fillGapIcon} size={13} />
              <span>{fillGapLabel}</span>
              {!isVertical && <Icon name="chevronDown" size={10} />}
            </button>
            {openMenu === 'fillGap' &&
              renderDirectMenu(
                [
                  { tol: 0, label: 'Strict' },
                  { tol: 2.5, label: 'Auto' },
                  { tol: 5, label: 'Wide' },
                ].map((opt) => {
                  const active =
                    (opt.tol === 0 && state.fillSettings.gapTolerance < 1.0) ||
                    (opt.tol === 2.5 &&
                      state.fillSettings.gapTolerance >= 1.0 &&
                      state.fillSettings.gapTolerance < 4.0) ||
                    (opt.tol === 5 && state.fillSettings.gapTolerance >= 4.0);
                  return (
                    <button
                      key={opt.tol}
                      type="button"
                      role="menuitem"
                      className={`pill-direct-menu-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        drawingStore.setFillGapTolerance(opt.tol);
                        setOpenMenu(null);
                      }}
                    >
                      <span>Gap: {opt.label}</span>
                      {active && <Icon name="check" size={12} />}
                    </button>
                  );
                })
              )}
          </div>
          <button
            type="button"
            className={`mini-icon-btn ${state.fillSettings.overlapMode === 'blend' ? 'active' : ''}`}
            title={
              state.fillSettings.overlapMode === 'replace'
                ? 'Replace Mode: refilling replaces existing color (click to switch to Blend)'
                : 'Blend Mode: refilling layers colors together (click to switch to Replace)'
            }
            onClick={() => drawingStore.toggleFillOverlapMode()}
          >
            <Icon name={state.fillSettings.overlapMode === 'replace' ? 'replace' : 'blend'} size={14} />
          </button>
          <div className="pill-divider" />
          <button
            type="button"
            className={`mini-icon-btn ${state.fillSettings.autoCloseDrawnShape !== false ? 'active' : ''}`}
            title={
              state.fillSettings.autoCloseDrawnShape !== false
                ? 'Drawn Fill: Auto-Close on release (click to require closed loop)'
                : 'Drawn Fill: Require Closed Loop (click to auto-close on release)'
            }
            aria-pressed={state.fillSettings.autoCloseDrawnShape !== false}
            onClick={() => drawingStore.toggleFillAutoClose()}
          >
            <Icon
              name={state.fillSettings.autoCloseDrawnShape !== false ? 'circleFull' : 'circleDotted'}
              size={14}
            />
          </button>
          <button
            type="button"
            className={`mini-icon-btn ${state.fillSettings.drawOutline !== false ? 'active' : ''}`}
            title={
              state.fillSettings.drawOutline !== false
                ? 'Outline: On (uses Pen color & width — click for fill only)'
                : 'Outline: Off (fill only — click to draw Pen-colored border)'
            }
            aria-pressed={state.fillSettings.drawOutline !== false}
            onClick={() => drawingStore.toggleFillDrawOutline()}
          >
            <Icon
              name={state.fillSettings.drawOutline !== false ? 'rectShape' : 'dashDashed'}
              size={14}
            />
          </button>
        </>
      )}

      {tool === 'shape' && (
        <>
          <div className="eraser-mode-row">
            {SHAPE_OPTIONS.map((opt) => (
              <button
                key={opt.kind}
                type="button"
                className={`mini-icon-btn ${state.shapeSettings.kind === opt.kind ? 'active' : ''}`}
                title={opt.label}
                onClick={() => drawingStore.setShapeKind(opt.kind)}
              >
                <Icon name={opt.icon} size={15} />
              </button>
            ))}
          </div>
          <div className="pill-divider" />
          {renderPresetRow('shape', drawingStore.shapePresets, state.shapePresetIndex, (i) =>
            drawingStore.selectShapePreset(i)
          )}
          <div className="pill-divider" />
          <div className="width-row">
            {state.shapeSettings.widthOptions.map((w) => (
              <button
                key={w}
                type="button"
                className={`width-btn ${state.shapeSettings.lineWidth === w ? 'active' : ''}`}
                title={`Stroke Width ${w} pt`}
                onClick={() => drawingStore.setShapeSettings({ lineWidth: w })}
              >
                <span className="width-dot" style={{ width: 4 + w * 2, height: 4 + w * 2 }} />
              </button>
            ))}
            <span className="width-readout">{Math.round(state.shapeSettings.lineWidth)}pt</span>
          </div>
          {isLineLikeShape(state.shapeSettings.kind) ? (
            <>
              <div className="pill-divider" />
              <div className="eraser-mode-row">
                {(
                  [
                    { style: 'straight', label: 'Straight Connector', icon: 'connectorStraight' },
                    { style: 'curved', label: 'Curved Connector', icon: 'connectorCurved' },
                    { style: 'elbow', label: 'Elbow Connector', icon: 'connectorElbow' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.style}
                    type="button"
                    className={`mini-icon-btn ${
                      (state.shapeSettings.connectorStyle ?? 'straight') === opt.style
                        ? 'active'
                        : ''
                    }`}
                    title={opt.label}
                    onClick={() => drawingStore.setShapeSettings({ connectorStyle: opt.style })}
                  >
                    <Icon name={opt.icon} size={15} />
                  </button>
                ))}
              </div>
              <div className="pill-divider" />
              <div className="eraser-mode-row">
                {(() => {
                  const startCap = state.shapeSettings.startArrowhead ?? 'none';
                  const endCap = state.shapeSettings.endArrowhead ?? 'arrow';
                  const dash = state.shapeSettings.strokeDash ?? 'solid';
                  return (
                    <>
                      <div className="pill-menu-wrap">
                        <button
                          type="button"
                          className={`mini-icon-btn ${startCap !== 'none' ? 'active' : ''}`}
                          title={`Start Cap: ${ARROWHEAD_META[startCap].label}`}
                          aria-expanded={openMenu === 'startCap'}
                          onClick={(e) => toggleDirectMenu('startCap', e)}
                        >
                          <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
                            <Icon name={ARROWHEAD_META[startCap].icon} size={15} />
                          </span>
                        </button>
                        {openMenu === 'startCap' &&
                          renderDirectMenu(
                            CONNECTOR_ARROWHEADS.map((cap) => (
                              <button
                                key={cap}
                                type="button"
                                role="menuitem"
                                className={`pill-direct-menu-item ${startCap === cap ? 'active' : ''}`}
                                onClick={() => {
                                  drawingStore.setShapeSettings({ startArrowhead: cap });
                                  setOpenMenu(null);
                                }}
                              >
                                <span>{ARROWHEAD_META[cap].label}</span>
                                {startCap === cap && <Icon name="check" size={12} />}
                              </button>
                            ))
                          )}
                      </div>
                      <button
                        type="button"
                        className="mini-icon-btn"
                        title="Swap Direction"
                        onClick={() =>
                          drawingStore.setShapeSettings({
                            startArrowhead: endCap,
                            endArrowhead: startCap,
                          })
                        }
                      >
                        <Icon name="swapDirection" size={15} />
                      </button>
                      <div className="pill-menu-wrap">
                        <button
                          type="button"
                          className={`mini-icon-btn ${endCap !== 'none' ? 'active' : ''}`}
                          title={`End Cap: ${ARROWHEAD_META[endCap].label}`}
                          aria-expanded={openMenu === 'endCap'}
                          onClick={(e) => toggleDirectMenu('endCap', e)}
                        >
                          <Icon name={ARROWHEAD_META[endCap].icon} size={15} />
                        </button>
                        {openMenu === 'endCap' &&
                          renderDirectMenu(
                            CONNECTOR_ARROWHEADS.map((cap) => (
                              <button
                                key={cap}
                                type="button"
                                role="menuitem"
                                className={`pill-direct-menu-item ${endCap === cap ? 'active' : ''}`}
                                onClick={() => {
                                  drawingStore.setShapeSettings({ endArrowhead: cap });
                                  setOpenMenu(null);
                                }}
                              >
                                <span>{ARROWHEAD_META[cap].label}</span>
                                {endCap === cap && <Icon name="check" size={12} />}
                              </button>
                            ))
                          )}
                      </div>
                      <div className="pill-menu-wrap">
                        <button
                          type="button"
                          className={`mini-icon-btn ${dash !== 'solid' ? 'active' : ''}`}
                          title={`Line Style: ${DASH_META[dash].label}`}
                          aria-expanded={openMenu === 'lineDash'}
                          onClick={(e) => toggleDirectMenu('lineDash', e)}
                        >
                          <Icon name={DASH_META[dash].icon} size={15} />
                        </button>
                        {openMenu === 'lineDash' &&
                          renderDirectMenu(
                            STROKE_DASH_STYLES.map((style) => (
                              <button
                                key={style}
                                type="button"
                                role="menuitem"
                                className={`pill-direct-menu-item ${dash === style ? 'active' : ''}`}
                                onClick={() => {
                                  drawingStore.setShapeSettings({ strokeDash: style });
                                  setOpenMenu(null);
                                }}
                              >
                                <span>{DASH_META[style].label}</span>
                                {dash === style && <Icon name="check" size={12} />}
                              </button>
                            ))
                          )}
                      </div>
                    </>
                  );
                })()}
              </div>
            </>
          ) : (
            <>
              <div className="pill-divider" />
              <button
                type="button"
                className={`mini-icon-btn ${state.shapeSettings.isFilled ? 'active' : ''}`}
                title={
                  state.shapeSettings.isFilled
                    ? 'Filled Shape (click for Outline Only)'
                    : 'Outline Only (click for Translucent Fill)'
                }
                onClick={() =>
                  drawingStore.setShapeSettings({ isFilled: !state.shapeSettings.isFilled })
                }
              >
                <Icon name={state.shapeSettings.isFilled ? 'shapeFillOn' : 'shapeFillOff'} size={15} />
              </button>
            </>
          )}
        </>
      )}

      {tool === 'text' && (() => {
        const currentFontSize = Math.round(drawingStore.activeTextFontSize);
        const fmt = state.activeRichTextState;
        return (
          <div className="text-floating-rows">
            <div className="text-floating-row">
              {renderPresetRow('text', drawingStore.textPresets, state.textPresetIndex, (i) => {
                if (
                  state.isEditingText &&
                  state.editingTextSelection.end > state.editingTextSelection.start
                ) {
                  drawingStore.dispatchRichTextCommand({ kind: 'colorPreset', presetIndex: i });
                } else {
                  drawingStore.selectTextPreset(i);
                }
              })}
              <div className="pill-divider" />
              <div className="text-size-stepper">
                <button
                  type="button"
                  className="mini-icon-btn text-stepper-btn"
                  disabled={currentFontSize <= 8}
                  data-tooltip="Decrease Font Size"
                  onClick={() => drawingStore.setTextFontSize(Math.max(8, drawingStore.activeTextFontSize - 2))}
                >
                  −
                </button>
                <span className="text-size-value" title={`Font Size ${currentFontSize}pt`}>
                  {currentFontSize}
                </span>
                <button
                  type="button"
                  className="mini-icon-btn text-stepper-btn"
                  disabled={currentFontSize >= 144}
                  data-tooltip="Increase Font Size"
                  onClick={() => drawingStore.setTextFontSize(Math.min(144, drawingStore.activeTextFontSize + 2))}
                >
                  +
                </button>
              </div>
            </div>

            <div className="text-floating-divider" />

            <div className="text-floating-row text-format-row">
              <button
                type="button"
                className={`mini-icon-btn ${
                  (state.isEditingText ? fmt.isBold : drawingStore.activeTextIsBold) ? 'active' : ''
                }`}
                data-tooltip="Bold"
                data-shortcut={`${modKey}B`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'bold' });
                  } else {
                    drawingStore.toggleTextBold();
                  }
                }}
              >
                <Icon name="bold" size={14} />
              </button>
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isItalic ? 'active' : ''}`}
                data-tooltip="Italic"
                data-shortcut={`${modKey}I`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'italic' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('*', '*');
                  }
                }}
              >
                <Icon name="italic" size={14} />
              </button>
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isUnderline ? 'active' : ''}`}
                data-tooltip="Underline"
                data-shortcut={`${modKey}U`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'underline' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('<u>', '</u>');
                  }
                }}
              >
                <Icon name="underline" size={14} />
              </button>
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isStrikethrough ? 'active' : ''}`}
                data-tooltip="Strikethrough"
                data-shortcut={`${modKey}⇧X`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'strikethrough' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('~~', '~~');
                  }
                }}
              >
                <Icon name="strikethrough" size={14} />
              </button>
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isCode ? 'active' : ''}`}
                data-tooltip="Inline Code"
                data-shortcut={`${modKey}E`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'code' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('`', '`');
                  }
                }}
              >
                <Icon name="code" size={14} />
              </button>
              <div className="pill-divider short" />
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isSuperscript ? 'active' : ''}`}
                data-tooltip="Superscript"
                data-shortcut={`${modKey}⇧.`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'superscript' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('<sup>', '</sup>');
                  }
                }}
              >
                <Icon name="superscript" size={15} />
              </button>
              <button
                type="button"
                className={`mini-icon-btn ${state.isEditingText && fmt.isSubscript ? 'active' : ''}`}
                data-tooltip="Subscript"
                data-shortcut={`${modKey}⇧,`}
                onClick={() => {
                  if (state.isEditingText) {
                    drawingStore.dispatchRichTextCommand({ kind: 'subscript' });
                  } else {
                    drawingStore.applyTextMarkdownFormat('<sub>', '</sub>');
                  }
                }}
              >
                <Icon name="subscript" size={15} />
              </button>
            </div>
          </div>
        );
      })()}

      {tool === 'eraser' && (
        <>
          <div className="eraser-mode-row">
            <button
              type="button"
              className={`mini-icon-btn lg ${state.eraserSettings.mode === 'partial' ? 'active' : ''}`}
              title="Partial Erase"
              onClick={() => drawingStore.setEraserMode('partial')}
            >
              <Icon name="circleDotted" size={16} />
            </button>
            <button
              type="button"
              className={`mini-icon-btn lg ${state.eraserSettings.mode === 'full' ? 'active' : ''}`}
              title="Full Stroke Erase"
              onClick={() => drawingStore.setEraserMode('full')}
            >
              <Icon name="circleFull" size={16} />
            </button>
          </div>
          <div className="pill-divider" />
          <div className="pill-menu-wrap">
            <button
              type="button"
              className={`pill-menu-trigger ${state.eraserSettings.eraseTarget !== 'all' ? 'filter-active' : ''}`}
              title={`Erase Target: ${state.eraserSettings.eraseTarget}`}
              aria-expanded={openMenu === 'eraseTarget'}
              onClick={(e) => toggleDirectMenu('eraseTarget', e)}
            >
              <Icon name={eraseTargetIcon} size={14} />
              <span style={{ textTransform: 'capitalize' }}>
                {state.eraserSettings.eraseTarget}
              </span>
              {!isVertical && <Icon name="chevronDown" size={10} />}
            </button>
            {openMenu === 'eraseTarget' &&
              renderDirectMenu(
                (
                  [
                    { value: 'all', label: 'All Layers' },
                    { value: 'pen', label: 'Pen Only' },
                    { value: 'sharpie', label: 'Sharpie Only' },
                    { value: 'highlighter', label: 'Highlighter Only' },
                    { value: 'fill', label: 'Fill Only' },
                  ] as const
                ).map((opt) => {
                  const active = state.eraserSettings.eraseTarget === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitem"
                      className={`pill-direct-menu-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        drawingStore.setEraserSettings({ eraseTarget: opt.value });
                        setOpenMenu(null);
                      }}
                    >
                      <span>{opt.label}</span>
                      {active && <Icon name="check" size={12} />}
                    </button>
                  );
                })
              )}
          </div>
          <div className="pill-divider" />
          <div className="width-row">
            {[10, 20, 30, 40, 50, 60].map((s) => (
              <button
                key={s}
                type="button"
                className={`width-btn ${Math.round(state.eraserSettings.size) === s ? 'active' : ''}`}
                title={`Eraser Size ${s}`}
                onClick={() => drawingStore.setEraserSettings({ size: s })}
              >
                <span className="width-dot" style={{ width: s * 0.35 + 4, height: s * 0.35 + 4 }} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
