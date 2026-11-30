import React, { useMemo } from 'react';
import type { PDFFormWidget } from '../engine/pdfFormsAndSecurity';
import { pdfPageRect } from '../engine/pdfLayout';
import type { PDFCanvasDocument, PDFStoredFormField } from '../types/model';

export interface PDFFormLayerProps {
  pdfDocument: PDFCanvasDocument;
  widgets: PDFFormWidget[];
  storedFields: PDFStoredFormField[];
  visiblePageIndices: number[];
  viewport: { offsetX: number; offsetY: number; scale: number };
  interactive?: boolean;
  onUpdateField: (field: PDFStoredFormField) => void;
}

const stopCanvasPropagation = (e: React.SyntheticEvent) => {
  e.stopPropagation();
};

/**
 * Interactive HTML AcroForm overlay aligned to visible PDF pages in viewport coordinates.
 * Stops pointer & key event propagation on active controls so typing or clicking inside a form
 * field never pans the PDF canvas or triggers drawing tool hotkeys.
 */
export const PDFFormLayer: React.FC<PDFFormLayerProps> = ({
  pdfDocument,
  widgets,
  storedFields,
  visiblePageIndices,
  viewport,
  interactive = true,
  onUpdateField,
}) => {
  const visiblePageSet = useMemo(() => new Set(visiblePageIndices), [visiblePageIndices]);

  const storedFieldMap = useMemo(() => {
    const map = new Map<string, PDFStoredFormField>();
    for (const field of storedFields) {
      map.set(field.fieldName, field);
    }
    return map;
  }, [storedFields]);

  const visibleWidgets = useMemo(
    () => widgets.filter((w) => visiblePageSet.has(w.pageIndex)),
    [widgets, visiblePageSet]
  );

  if (visibleWidgets.length === 0) return null;

  const scale = viewport.scale;

  return (
    <div
      className="pdf-form-layer"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: 8,
      }}
      aria-label="Interactive PDF form fields"
    >
      {visibleWidgets.map((widget) => {
        const pageRect = pdfPageRect(pdfDocument, widget.pageIndex);
        if (pageRect.width <= 0 || pageRect.height <= 0) return null;

        const canvasX = pageRect.x + widget.rect.x * pageRect.width;
        const canvasY = pageRect.y + widget.rect.y * pageRect.height;
        const canvasW = widget.rect.width * pageRect.width;
        const canvasH = widget.rect.height * pageRect.height;

        const left = canvasX * scale + viewport.offsetX;
        const top = canvasY * scale + viewport.offsetY;
        const width = canvasW * scale;
        const height = canvasH * scale;

        if (width < 4 || height < 4) return null;

        const stored = storedFieldMap.get(widget.fieldName);
        const controlPointerEvents: React.CSSProperties['pointerEvents'] = interactive
          ? 'auto'
          : 'none';

        const baseFrameStyle: React.CSSProperties = {
          position: 'absolute',
          left,
          top,
          width,
          height,
          pointerEvents: controlPointerEvents,
        };

        if (widget.kind === 'text') {
          const textValue = stored?.textValue ?? widget.defaultTextValue;
          const fontSize = widget.isMultiline
            ? Math.min(Math.max(12 * scale, 9), 18)
            : Math.min(Math.max(height * 0.62, 9), 20);

          const sharedInputStyle: React.CSSProperties = {
            ...baseFrameStyle,
            padding: widget.isMultiline ? `${Math.max(2, 3 * scale)}px` : `0 ${Math.max(2, 4 * scale)}px`,
            fontSize,
            lineHeight: widget.isMultiline ? 1.25 : 1.1,
            color: '#111111',
            background: 'rgba(0, 122, 255, 0.09)',
            border: '1px solid rgba(0, 122, 255, 0.38)',
            borderRadius: 2,
            outline: 'none',
            userSelect: 'text',
            WebkitUserSelect: 'text',
            boxSizing: 'border-box',
          };

          if (widget.isMultiline) {
            return (
              <textarea
                key={widget.id}
                value={textValue}
                disabled={widget.isReadOnly}
                aria-label={widget.fieldName}
                style={{ ...sharedInputStyle, resize: 'none', overflow: 'auto' }}
                onPointerDown={stopCanvasPropagation}
                onMouseDown={stopCanvasPropagation}
                onTouchStart={stopCanvasPropagation}
                onKeyDown={stopCanvasPropagation}
                onChange={(e) =>
                  onUpdateField({
                    fieldName: widget.fieldName,
                    kind: 'text',
                    textValue: e.target.value,
                  })
                }
              />
            );
          }

          return (
            <input
              key={widget.id}
              type="text"
              value={textValue}
              disabled={widget.isReadOnly}
              aria-label={widget.fieldName}
              style={sharedInputStyle}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
              onTouchStart={stopCanvasPropagation}
              onKeyDown={stopCanvasPropagation}
              onChange={(e) =>
                onUpdateField({
                  fieldName: widget.fieldName,
                  kind: 'text',
                  textValue: e.target.value,
                })
              }
            />
          );
        }

        if (widget.kind === 'checkbox') {
          const checked = stored?.boolValue ?? widget.defaultBoolValue;
          return (
            <div
              key={widget.id}
              style={{
                ...baseFrameStyle,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(0, 122, 255, 0.08)',
                border: '1px solid rgba(0, 122, 255, 0.35)',
                borderRadius: 2,
              }}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
              onTouchStart={stopCanvasPropagation}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={widget.isReadOnly}
                aria-label={widget.fieldName}
                style={{
                  width: Math.max(10, Math.min(width, height) * 0.85),
                  height: Math.max(10, Math.min(width, height) * 0.85),
                  margin: 0,
                  accentColor: 'var(--accent)',
                  cursor: widget.isReadOnly ? 'default' : 'pointer',
                }}
                onKeyDown={stopCanvasPropagation}
                onChange={(e) =>
                  onUpdateField({
                    fieldName: widget.fieldName,
                    kind: 'checkbox',
                    boolValue: e.target.checked,
                  })
                }
              />
            </div>
          );
        }

        if (widget.kind === 'radio') {
          const optionValue = widget.onValue ?? widget.id;
          const isSelected =
            stored?.textValue !== undefined
              ? stored.textValue === optionValue
              : widget.defaultBoolValue;
          return (
            <div
              key={widget.id}
              style={{
                ...baseFrameStyle,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(0, 122, 255, 0.08)',
                border: '1px solid rgba(0, 122, 255, 0.35)',
                borderRadius: '9999px',
              }}
              onPointerDown={stopCanvasPropagation}
              onMouseDown={stopCanvasPropagation}
              onTouchStart={stopCanvasPropagation}
            >
              <input
                type="radio"
                name={`pdf-radio-${widget.fieldName}`}
                value={optionValue}
                checked={isSelected}
                disabled={widget.isReadOnly}
                aria-label={`${widget.fieldName} (${optionValue})`}
                style={{
                  width: Math.max(10, Math.min(width, height) * 0.82),
                  height: Math.max(10, Math.min(width, height) * 0.82),
                  margin: 0,
                  accentColor: 'var(--accent)',
                  cursor: widget.isReadOnly ? 'default' : 'pointer',
                }}
                onKeyDown={stopCanvasPropagation}
                onChange={() =>
                  onUpdateField({
                    fieldName: widget.fieldName,
                    kind: 'radio',
                    textValue: optionValue,
                  })
                }
              />
            </div>
          );
        }

        // widget.kind === 'choice'
        const selectedValue = stored?.textValue ?? widget.defaultTextValue;
        const choiceOptions =
          selectedValue && !widget.options.includes(selectedValue)
            ? [selectedValue, ...widget.options]
            : widget.options;
        const fontSize = Math.min(Math.max(height * 0.58, 9), 18);

        return (
          <select
            key={widget.id}
            value={selectedValue}
            disabled={widget.isReadOnly}
            aria-label={widget.fieldName}
            style={{
              ...baseFrameStyle,
              padding: `0 ${Math.max(2, 4 * scale)}px`,
              fontSize,
              color: '#111111',
              background: 'rgba(235, 244, 255, 0.92)',
              border: '1px solid rgba(0, 122, 255, 0.42)',
              borderRadius: 2,
              outline: 'none',
              cursor: widget.isReadOnly ? 'default' : 'pointer',
            }}
            onPointerDown={stopCanvasPropagation}
            onMouseDown={stopCanvasPropagation}
            onTouchStart={stopCanvasPropagation}
            onKeyDown={stopCanvasPropagation}
            onChange={(e) =>
              onUpdateField({
                fieldName: widget.fieldName,
                kind: 'choice',
                textValue: e.target.value,
              })
            }
          >
            <option value="">—</option>
            {choiceOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        );
      })}
    </div>
  );
};
