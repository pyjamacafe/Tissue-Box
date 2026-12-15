import React, { useMemo, useRef } from 'react';
import { drawingStore, shallowEqual, useDrawingSelector } from '../store/drawingStore';
import {
  colorToCss,
  colorToHex,
  hexToColor,
  isSelectionTool,
  type CodableColor,
  type ConnectorArrowhead,
  type StrokeDashStyle,
} from '../types/model';
import { Icon, type IconName } from './Icons';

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

interface SelectionPillProps {
  mode?: 'docked' | 'floatingImage';
  onEditImageCaption?: () => void;
}

const HIDDEN_SELECTION_PILL = { visible: false as const };

export const SelectionPill: React.FC<SelectionPillProps> = React.memo(({
  mode = 'docked',
  onEditImageCaption,
}) => {
  const selSlice = useDrawingSelector(
    (s) => {
      const hasSelection =
        s.selectedStrokeIds.length > 0 ||
        s.selectedFillIds.length > 0 ||
        s.selectedImageIds.length > 0 ||
        s.selectedShapeIds.length > 0 ||
        s.selectedTextIds.length > 0;
      if (!isSelectionTool(s.currentTool) || !hasSelection || s.isEditingText) {
        return HIDDEN_SELECTION_PILL;
      }
      const isImageOnlySelection =
        s.selectedImageIds.length > 0 &&
        s.selectedStrokeIds.length === 0 &&
        s.selectedFillIds.length === 0 &&
        s.selectedShapeIds.length === 0 &&
        s.selectedTextIds.length === 0;
      if (mode === 'docked' && isImageOnlySelection) return HIDDEN_SELECTION_PILL;
      if (mode === 'floatingImage' && !isImageOnlySelection) return HIDDEN_SELECTION_PILL;
      return {
        visible: true as const,
        hasClipboardContent: s.hasClipboardContent,
        selectedStrokeIds: s.selectedStrokeIds,
        selectedFillIds: s.selectedFillIds,
        selectedImageIds: s.selectedImageIds,
        selectedShapeIds: s.selectedShapeIds,
        selectedTextIds: s.selectedTextIds,
        selectionRotationAngle: s.selectionRotationAngle,
        committedRevision: s.committedRevision,
        isDarkMode: s.appSettings.isDarkMode,
        penSettings: s.penSettings,
        sharpieSettings: s.sharpieSettings,
        highlighterSettings: s.highlighterSettings,
        fillSettings: s.fillSettings,
        shapeSettings: s.shapeSettings,
        textSettings: s.textSettings,
      };
    },
    shallowEqual
  );
  const customColorInputRef = useRef<HTMLInputElement>(null);

  const presets = useMemo((): CodableColor[] => {
    if (!selSlice.visible) return [];
    const hasStrokes = selSlice.selectedStrokeIds.length > 0;
    const hasFills = selSlice.selectedFillIds.length > 0;
    const hasShapes = selSlice.selectedShapeIds.length > 0;
    const hasTexts = selSlice.selectedTextIds.length > 0;
    if (hasStrokes && !hasFills && !hasShapes && !hasTexts) {
      const strokes = drawingStore.getSnapshot().strokes;
      const selSet = new Set(selSlice.selectedStrokeIds);
      const selStrokes = strokes.filter((s) => selSet.has(s.id));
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
  }, [selSlice]);

  if (!selSlice.visible) return null;

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
  const modKey = isMac ? '⌘' : 'Ctrl+';

  const canReset = drawingStore.canResetSelectionRotation;
  const hasSelectedConnectors = drawingStore.hasSelectedConnectors;
  const activeConnectorStyle = hasSelectedConnectors
    ? drawingStore.activeSelectedConnectorStyle
    : null;
  const selectedSingleShape = drawingStore.selectedSingleShape;
  const hasSelectedImages = selSlice.selectedImageIds.length > 0;
  const selectedImagesHaveBorder = hasSelectedImages ? drawingStore.selectedImagesHaveBorder : false;
  const selectedImagesHaveBlurEdges = hasSelectedImages ? drawingStore.selectedImagesHaveBlurEdges : false;
  const selectedImageCaption = hasSelectedImages ? drawingStore.selectedImageCaption : '';

  return (
    <div className="glass-capsule selection-pill" onPointerDown={(e) => e.stopPropagation()}>
      <input
        ref={customColorInputRef}
        type="color"
        className="sr-only"
        onChange={(e) => {
          drawingStore.recolorSelected(hexToColor(e.target.value), -1);
        }}
      />
      <button
        type="button"
        className="sel-btn"
        title={`Cut Selection (${modKey}X)`}
        onClick={() => drawingStore.cutSelected()}
      >
        <Icon name="cut" size={14} />
      </button>
      <button
        type="button"
        className="sel-btn"
        title={`Copy Selection (${modKey}C)`}
        onClick={() => drawingStore.copySelected()}
      >
        <Icon name="copy" size={14} />
      </button>
      {selSlice.hasClipboardContent && (
        <button
          type="button"
          className="sel-btn"
          title={`Paste (${modKey}V)`}
          onClick={() => drawingStore.pasteInternal()}
        >
          <Icon name="paste" size={14} />
        </button>
      )}
      <button
        type="button"
        className="sel-btn"
        title={`Duplicate Selection (${modKey}D)`}
        onClick={() => drawingStore.duplicateSelected()}
      >
        <Icon name="duplicate" size={14} />
      </button>

      <div className="pill-divider short" />

      <button
        type="button"
        className="sel-btn"
        title={`Bring to Front (${modKey}])`}
        onClick={() => drawingStore.bringSelectedToFront()}
      >
        <Icon name="bringToFront" size={14} />
      </button>
      <button
        type="button"
        className="sel-btn"
        title={`Send to Back (${modKey}[)`}
        onClick={() => drawingStore.sendSelectedToBack()}
      >
        <Icon name="sendToBack" size={14} />
      </button>

      {(selSlice.selectedStrokeIds.length > 0 ||
        selSlice.selectedFillIds.length > 0 ||
        selSlice.selectedShapeIds.length > 0 ||
        selSlice.selectedTextIds.length > 0) && (
        <>
          <div className="pill-divider short" />
          <div className="sel-swatches">
            {presets.map((c, idx) => (
              <button
                key={idx}
                type="button"
                className="sel-swatch"
                style={{ backgroundColor: colorToCss(c) }}
                title={`Recolor Selection (${idx + 1})`}
                onClick={() => drawingStore.recolorSelected(c, idx)}
              />
            ))}
            <button
              type="button"
              className="sel-swatch sel-custom-color"
              title="Custom Color…"
              onClick={() => {
                if (customColorInputRef.current) {
                  customColorInputRef.current.value = colorToHex(presets[0] ?? { r: 0, g: 0, b: 0, a: 1 });
                  customColorInputRef.current.click();
                }
              }}
            >
              <Icon name="palette" size={11} />
            </button>
          </div>
        </>
      )}

      {hasSelectedConnectors && (
        <>
          <div className="pill-divider short" />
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
              className={`sel-btn ${
                activeConnectorStyle === opt.style ? 'active' : ''
              }`}
              data-tooltip={opt.label}
              title={opt.label}
              onClick={() => drawingStore.setSelectedConnectorsStyle(opt.style)}
            >
              <Icon name={opt.icon} size={14} />
            </button>
          ))}
          <div className="pill-divider short" />
          {(() => {
            const startCap = drawingStore.activeSelectedStartArrowhead ?? 'none';
            const endCap = drawingStore.activeSelectedEndArrowhead ?? 'none';
            const dash = drawingStore.activeSelectedStrokeDash ?? 'solid';
            return (
              <>
                <button
                  type="button"
                  className={`sel-btn ${startCap !== 'none' ? 'active' : ''}`}
                  data-tooltip={`Start Cap: ${ARROWHEAD_META[startCap].label}`}
                  title={`Start Cap: ${ARROWHEAD_META[startCap].label} (click to cycle)`}
                  onClick={() => drawingStore.cycleSelectedStartArrowhead()}
                >
                  <span style={{ display: 'inline-flex', transform: 'scaleX(-1)' }}>
                    <Icon name={ARROWHEAD_META[startCap].icon} size={14} />
                  </span>
                </button>
                <button
                  type="button"
                  className="sel-btn"
                  data-tooltip="Swap Direction"
                  title="Swap Direction"
                  onClick={() => drawingStore.swapSelectedConnectorDirection()}
                >
                  <Icon name="swapDirection" size={14} />
                </button>
                <button
                  type="button"
                  className={`sel-btn ${endCap !== 'none' ? 'active' : ''}`}
                  data-tooltip={`End Cap: ${ARROWHEAD_META[endCap].label}`}
                  title={`End Cap: ${ARROWHEAD_META[endCap].label} (click to cycle)`}
                  onClick={() => drawingStore.cycleSelectedEndArrowhead()}
                >
                  <Icon name={ARROWHEAD_META[endCap].icon} size={14} />
                </button>
                <button
                  type="button"
                  className={`sel-btn ${dash !== 'solid' ? 'active' : ''}`}
                  data-tooltip={`Line Style: ${DASH_META[dash].label}`}
                  title={`Line Style: ${DASH_META[dash].label} (click to cycle)`}
                  onClick={() => drawingStore.cycleSelectedStrokeDash()}
                >
                  <Icon name={DASH_META[dash].icon} size={14} />
                </button>
              </>
            );
          })()}
        </>
      )}

      {selectedSingleShape !== null && (
        <>
          <div className="pill-divider short" />
          <button
            type="button"
            className={`sel-btn ${selectedSingleShape.label?.trim() ? 'active' : ''}`}
            data-tooltip={
              selectedSingleShape.label?.trim() ? 'Edit Label' : 'Add Label'
            }
            title={
              selectedSingleShape.label?.trim() ? 'Edit Label' : 'Add Label'
            }
            onClick={() => drawingStore.openShapeLabelEditor()}
          >
            <Icon name="shapeLabel" size={14} />
          </button>
        </>
      )}

      {hasSelectedImages && (
        <>
          <div className="pill-divider short" />
          <button
            type="button"
            className={`sel-btn ${selectedImagesHaveBorder ? 'active' : ''}`}
            data-tooltip={
              selectedImagesHaveBorder ? 'Remove 1pt Border' : 'Add 1pt Border'
            }
            onClick={() => drawingStore.toggleSelectedImagesBorder()}
          >
            <Icon name="imageBorder" size={14} />
          </button>
          <button
            type="button"
            className={`sel-btn ${selectedImagesHaveBlurEdges ? 'active' : ''}`}
            data-tooltip={
              selectedImagesHaveBlurEdges ? 'Disable Soft Edges' : 'Blend / Blur Edges'
            }
            onClick={() => drawingStore.toggleSelectedImagesBlurEdges()}
          >
            <Icon name="blurEdges" size={14} />
          </button>
          <button
            type="button"
            className={`sel-btn ${selectedImageCaption ? 'active' : ''}`}
            data-tooltip={selectedImageCaption ? 'Edit Caption' : 'Add Caption'}
            onClick={() => onEditImageCaption?.()}
          >
            <Icon name="caption" size={14} />
          </button>
        </>
      )}

      <div className="pill-divider short" />

      <button
        type="button"
        className="sel-btn"
        title="Shrink Selection"
        onClick={() => drawingStore.transformSelected(0.85, 0)}
      >
        <Icon name="zoomOut" size={14} />
      </button>
      <button
        type="button"
        className="sel-btn"
        title="Enlarge Selection"
        onClick={() => drawingStore.transformSelected(1.15, 0)}
      >
        <Icon name="zoomIn" size={14} />
      </button>
      <button
        type="button"
        className="sel-btn"
        disabled={!canReset}
        title={canReset ? `Reset Rotation (${drawingStore.activeRotationLabel} → 0°)` : 'Reset Rotation'}
        onClick={() => drawingStore.resetSelectionRotation()}
      >
        <Icon name="rotateReset" size={14} />
      </button>

      <div className="pill-divider short" />

      <button
        type="button"
        className="sel-btn destructive"
        title="Delete Selection"
        onClick={() => drawingStore.deleteSelected()}
      >
        <Icon name="trash" size={14} />
      </button>
    </div>
  );
});

const HIDDEN_QUICK_MENU = { showQuickMenu: false as const };

export const QuickSelectionMenu: React.FC = React.memo(() => {
  const menu = useDrawingSelector(
    (s) => {
      if (!s.showQuickMenu) return HIDDEN_QUICK_MENU;
      return {
        showQuickMenu: true as const,
        quickMenuLocation: s.quickMenuLocation,
        hasClipboardContent: s.hasClipboardContent,
        hasSel:
          s.selectedStrokeIds.length > 0 ||
          s.selectedFillIds.length > 0 ||
          s.selectedImageIds.length > 0 ||
          s.selectedShapeIds.length > 0 ||
          s.selectedTextIds.length > 0,
        hasSelectedImages: s.selectedImageIds.length > 0,
      };
    },
    shallowEqual
  );
  if (!menu.showQuickMenu) return null;

  const { hasSel, hasClipboardContent, hasSelectedImages, quickMenuLocation } = menu;

  return (
    <div
      className="glass-capsule quick-menu"
      style={{
        left: Math.max(12, Math.min(window.innerWidth - 220, quickMenuLocation.x)),
        top: Math.max(64, Math.min(window.innerHeight - 64, quickMenuLocation.y)),
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {!hasSel ? (
        <button
          type="button"
          className="quick-menu-btn"
          onClick={() => {
            drawingStore.pasteInternal();
            drawingStore.setQuickMenu(false);
          }}
        >
          <Icon name="paste" size={14} />
          <span>Paste</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="quick-menu-btn"
            onClick={() => {
              drawingStore.cutSelected();
              drawingStore.setQuickMenu(false);
            }}
          >
            <Icon name="cut" size={14} />
            <span>Cut</span>
          </button>
          <button
            type="button"
            className="quick-menu-btn"
            onClick={() => {
              drawingStore.copySelected();
              drawingStore.setQuickMenu(false);
            }}
          >
            <Icon name="copy" size={14} />
            <span>Copy</span>
          </button>
          {hasClipboardContent && (
            <button
              type="button"
              className="quick-menu-btn"
              onClick={() => {
                drawingStore.pasteInternal();
                drawingStore.setQuickMenu(false);
              }}
            >
              <Icon name="paste" size={14} />
              <span>Paste</span>
            </button>
          )}
          {hasSelectedImages && (
            <>
              <button
                type="button"
                className="quick-menu-btn"
                title="Shrink Image"
                onClick={() => {
                  drawingStore.resizeSelectedImages(0.8);
                  drawingStore.setQuickMenu(false);
                }}
              >
                <Icon name="zoomOut" size={14} />
              </button>
              <button
                type="button"
                className="quick-menu-btn"
                title="Enlarge Image"
                onClick={() => {
                  drawingStore.resizeSelectedImages(1.25);
                  drawingStore.setQuickMenu(false);
                }}
              >
                <Icon name="zoomIn" size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="quick-menu-btn destructive"
            onClick={() => {
              drawingStore.deleteSelected();
              drawingStore.setQuickMenu(false);
            }}
          >
            <Icon name="trash" size={14} />
            <span>Delete</span>
          </button>
        </>
      )}
    </div>
  );
});
