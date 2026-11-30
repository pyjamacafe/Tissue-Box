import React from 'react';
import { drawingStore, useDrawingState } from '../store/drawingStore';
import { colorToCss, isSelectionTool, type ConnectorArrowhead, type StrokeDashStyle } from '../types/model';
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

export const SelectionPill: React.FC<SelectionPillProps> = ({
  mode = 'docked',
  onEditImageCaption,
}) => {
  const state = useDrawingState();
  const hasSelection =
    state.selectedStrokeIds.length > 0 ||
    state.selectedFillIds.length > 0 ||
    state.selectedImageIds.length > 0 ||
    state.selectedShapeIds.length > 0 ||
    state.selectedTextIds.length > 0;
  const isImageOnlySelection =
    state.selectedImageIds.length > 0 &&
    state.selectedStrokeIds.length === 0 &&
    state.selectedFillIds.length === 0 &&
    state.selectedShapeIds.length === 0 &&
    state.selectedTextIds.length === 0;

  if (!isSelectionTool(state.currentTool) || !hasSelection || state.isEditingText) return null;
  if (mode === 'docked' && isImageOnlySelection) return null;
  if (mode === 'floatingImage' && !isImageOnlySelection) return null;

  const canReset = drawingStore.canResetSelectionRotation;
  const presets = drawingStore.penPresets.slice(0, 6);

  return (
    <div className="glass-capsule selection-pill" onPointerDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="sel-btn"
        title="Copy Selection"
        onClick={() => drawingStore.copySelected()}
      >
        <Icon name="copy" size={14} />
      </button>
      <button
        type="button"
        className="sel-btn"
        title="Duplicate Selection"
        onClick={() => drawingStore.duplicateSelected()}
      >
        <Icon name="duplicate" size={14} />
      </button>

      {(state.selectedStrokeIds.length > 0 ||
        state.selectedFillIds.length > 0 ||
        state.selectedShapeIds.length > 0 ||
        state.selectedTextIds.length > 0) && (
        <>
          <div className="pill-divider short" />
          <div className="sel-swatches">
            {presets.map((c, idx) => (
              <button
                key={idx}
                type="button"
                className="sel-swatch"
                style={{ backgroundColor: colorToCss(c) }}
                title="Recolor Selection"
                onClick={() => drawingStore.recolorSelected(c, idx)}
              />
            ))}
          </div>
        </>
      )}

      {drawingStore.hasSelectedConnectors && (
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
                drawingStore.activeSelectedConnectorStyle === opt.style ? 'active' : ''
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

      {drawingStore.selectedSingleShape !== null && (
        <>
          <div className="pill-divider short" />
          <button
            type="button"
            className={`sel-btn ${drawingStore.selectedSingleShape.label?.trim() ? 'active' : ''}`}
            data-tooltip={
              drawingStore.selectedSingleShape.label?.trim() ? 'Edit Label' : 'Add Label'
            }
            title={
              drawingStore.selectedSingleShape.label?.trim() ? 'Edit Label' : 'Add Label'
            }
            onClick={() => drawingStore.openShapeLabelEditor()}
          >
            <Icon name="shapeLabel" size={14} />
          </button>
        </>
      )}

      {state.selectedImageIds.length > 0 && (
        <>
          <div className="pill-divider short" />
          <button
            type="button"
            className={`sel-btn ${drawingStore.selectedImagesHaveBorder ? 'active' : ''}`}
            data-tooltip={
              drawingStore.selectedImagesHaveBorder ? 'Remove 1pt Border' : 'Add 1pt Border'
            }
            onClick={() => drawingStore.toggleSelectedImagesBorder()}
          >
            <Icon name="imageBorder" size={14} />
          </button>
          <button
            type="button"
            className={`sel-btn ${drawingStore.selectedImagesHaveBlurEdges ? 'active' : ''}`}
            data-tooltip={
              drawingStore.selectedImagesHaveBlurEdges ? 'Disable Soft Edges' : 'Blend / Blur Edges'
            }
            onClick={() => drawingStore.toggleSelectedImagesBlurEdges()}
          >
            <Icon name="blurEdges" size={14} />
          </button>
          <button
            type="button"
            className={`sel-btn ${drawingStore.selectedImageCaption ? 'active' : ''}`}
            data-tooltip={drawingStore.selectedImageCaption ? 'Edit Caption' : 'Add Caption'}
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
};

export const QuickSelectionMenu: React.FC = () => {
  const state = useDrawingState();
  if (!state.showQuickMenu) return null;

  const hasSel =
    state.selectedStrokeIds.length > 0 ||
    state.selectedFillIds.length > 0 ||
    state.selectedImageIds.length > 0 ||
    state.selectedShapeIds.length > 0 ||
    state.selectedTextIds.length > 0;

  return (
    <div
      className="glass-capsule quick-menu"
      style={{
        left: Math.max(12, Math.min(window.innerWidth - 220, state.quickMenuLocation.x)),
        top: Math.max(64, Math.min(window.innerHeight - 64, state.quickMenuLocation.y)),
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
              drawingStore.copySelected();
              drawingStore.setQuickMenu(false);
            }}
          >
            <Icon name="copy" size={14} />
            <span>Copy</span>
          </button>
          {state.selectedImageIds.length > 0 && (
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
};
