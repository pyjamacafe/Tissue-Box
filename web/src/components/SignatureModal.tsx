import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  deleteSavedSignature,
  loadSavedSignatures,
  saveSignature,
} from '../engine/signatureStore';
import type { Point, SavedSignature } from '../types/model';
import { Icon } from './Icons';

export interface SignatureModalProps {
  onSelectSignature: (signature: SavedSignature) => void;
  onClose: () => void;
}

function drawSmoothCurve(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  strokeStyle: string,
  lineWidth: number
): void {
  if (points.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = strokeStyle;
  ctx.fillStyle = strokeStyle;
  ctx.lineWidth = lineWidth;

  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(points[0].x, points[0].y, lineWidth * 0.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  if (points.length === 2) {
    ctx.lineTo(points[1].x, points[1].y);
  } else {
    for (let i = 1; i < points.length - 1; i++) {
      const midX = (points[i].x + points[i + 1].x) * 0.5;
      const midY = (points[i].y + points[i + 1].y) * 0.5;
      ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();
  ctx.restore();
}

const SignaturePreviewCanvas: React.FC<{ signature: SavedSignature }> = ({ signature }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    const cssW = 210;
    const cssH = 68;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const ink =
      typeof window !== 'undefined'
        ? getComputedStyle(canvas).color || '#1c1c1e'
        : '#1c1c1e';

    const pad = 10;
    const availW = cssW - pad * 2;
    const availH = cssH - pad * 2;
    const sigH = 1 / Math.max(signature.aspectRatio || 2.5, 0.25);
    const sc = Math.min(availW / 1, availH / sigH);
    const drawW = sc;
    const drawH = sigH * sc;
    const ox = (cssW - drawW) * 0.5;
    const oy = (cssH - drawH) * 0.5;

    for (const poly of signature.strokes) {
      const pts = poly.map((p) => ({ x: ox + p.x * sc, y: oy + p.y * sc }));
      drawSmoothCurve(ctx, pts, ink, 2.0);
    }
  }, [signature]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: '100%',
        height: 68,
        display: 'block',
        color: 'var(--text)',
      }}
    />
  );
};

export const SignatureModal: React.FC<SignatureModalProps> = ({
  onSelectSignature,
  onClose,
}) => {
  const [signatures, setSignatures] = useState<SavedSignature[]>(() => loadSavedSignatures());
  const [sigName, setSigName] = useState('');
  const [hasDrawing, setHasDrawing] = useState(false);

  const padCanvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Point[][]>([]);
  const activeStrokeRef = useRef<Point[] | null>(null);
  const activePointerIdRef = useRef<number | null>(null);

  // Close on Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const redrawPad = useCallback(() => {
    const canvas = padCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(100, Math.round(rect.width || 460));
    const cssH = Math.max(80, Math.round(rect.height || 156));
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const ink =
      typeof window !== 'undefined'
        ? getComputedStyle(canvas).color || '#1c1c1e'
        : '#1c1c1e';

    for (const stroke of strokesRef.current) {
      drawSmoothCurve(ctx, stroke, ink, 2.5);
    }
    if (activeStrokeRef.current) {
      drawSmoothCurve(ctx, activeStrokeRef.current, ink, 2.5);
    }
  }, []);

  useEffect(() => {
    redrawPad();
    if (typeof ResizeObserver === 'undefined' || !padCanvasRef.current) return;
    const ro = new ResizeObserver(() => redrawPad());
    ro.observe(padCanvasRef.current);
    return () => ro.disconnect();
  }, [redrawPad]);

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePadPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;
    const pt = getLocalPoint(e);
    activeStrokeRef.current = [pt];
    setHasDrawing(true);
    redrawPad();
  };

  const handlePadPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();
    const pt = getLocalPoint(e);
    const active = activeStrokeRef.current;
    const last = active[active.length - 1];
    if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 1.2) {
      active.push(pt);
      redrawPad();
    }
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    if (activeStrokeRef.current && activeStrokeRef.current.length > 0) {
      strokesRef.current = [...strokesRef.current, activeStrokeRef.current];
      activeStrokeRef.current = null;
      setHasDrawing(true);
      redrawPad();
    }
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleClear = () => {
    strokesRef.current = [];
    activeStrokeRef.current = null;
    activePointerIdRef.current = null;
    setHasDrawing(false);
    redrawPad();
  };

  const handleSave = (andInsert: boolean) => {
    const combined = [...strokesRef.current];
    if (activeStrokeRef.current && activeStrokeRef.current.length > 0) {
      combined.push(activeStrokeRef.current);
    }
    const fallbackName = `Signature ${signatures.length + 1}`;
    const created = saveSignature(combined, sigName.trim() || fallbackName);
    if (!created) return;

    setSignatures(loadSavedSignatures());
    setSigName('');
    handleClear();
    if (andInsert) {
      onSelectSignature(created);
      onClose();
    }
  };

  const handleDelete = (id: string) => {
    setSignatures(deleteSavedSignature(id));
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Signatures"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(0, 0, 0, 0.38)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        className="glass-surface"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(540px, 100%)',
          maxHeight: 'min(660px, 90vh)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          borderRadius: 20,
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '14px 18px',
            borderBottom: '1px solid var(--surface-border)',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: 10,
                background: 'rgba(0, 122, 255, 0.14)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name="scribble" size={18} />
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>
                Signatures
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                Click a saved signature to stamp on the current PDF page, or draw a new one below.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close Signatures"
            onClick={onClose}
            style={{
              width: 28,
              height: 28,
              borderRadius: '50%',
              border: 'none',
              background: 'var(--hover)',
              color: 'var(--text-secondary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <Icon name="close" size={15} />
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            padding: 18,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 18,
          }}
        >
          {/* Saved Signatures Grid */}
          <section>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 10,
              }}
            >
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: 'var(--text-secondary)',
                }}
              >
                Saved Signatures
              </span>
              {signatures.length > 0 && (
                <span
                  style={{
                    fontSize: 11,
                    color: 'var(--text-secondary)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {signatures.length} saved
                </span>
              )}
            </div>

            {signatures.length === 0 ? (
              <div
                style={{
                  padding: '14px 16px',
                  borderRadius: 12,
                  background: 'var(--hover)',
                  fontSize: 12.5,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.4,
                }}
              >
                No saved signatures yet. Draw your signature on the pad below to reuse across any PDF.
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                  gap: 10,
                }}
              >
                {signatures.map((sig) => (
                  <div
                    key={sig.id}
                    style={{
                      position: 'relative',
                      borderRadius: 12,
                      border: '1px solid var(--surface-border)',
                      background: 'var(--hover)',
                      overflow: 'hidden',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSignature(sig);
                        onClose();
                      }}
                      style={{
                        width: '100%',
                        border: 'none',
                        background: 'transparent',
                        padding: '8px 10px 9px',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        textAlign: 'left',
                      }}
                    >
                      <SignaturePreviewCanvas signature={sig} />
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          paddingTop: 2,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: 'var(--text)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {sig.name}
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            color: 'var(--accent)',
                            flexShrink: 0,
                          }}
                        >
                          Stamp
                        </span>
                      </div>
                    </button>

                    <button
                      type="button"
                      aria-label={`Delete ${sig.name}`}
                      title="Delete signature"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(sig.id);
                      }}
                      style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 24,
                        height: 24,
                        borderRadius: '50%',
                        border: 'none',
                        background: 'var(--surface-strong)',
                        color: 'var(--danger)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.16)',
                      }}
                    >
                      <Icon name="trash" size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Create New Signature Pad */}
          <section
            style={{
              borderTop: '1px solid var(--surface-border)',
              paddingTop: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: 'var(--text-secondary)',
                }}
              >
                Create New Signature
              </span>
              {hasDrawing && (
                <button
                  type="button"
                  onClick={handleClear}
                  style={{
                    border: 'none',
                    borderRadius: 999,
                    padding: '4px 10px',
                    fontSize: 11.5,
                    fontWeight: 600,
                    background: 'var(--hover)',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                  }}
                >
                  Clear
                </button>
              )}
            </div>

            <div
              style={{
                position: 'relative',
                height: 156,
                borderRadius: 14,
                border: '1.5px dashed var(--surface-border)',
                background: 'var(--hover)',
                overflow: 'hidden',
              }}
            >
              {/* Signing baseline guide */}
              <div
                style={{
                  position: 'absolute',
                  left: 18,
                  right: 18,
                  bottom: 30,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  pointerEvents: 'none',
                  opacity: 0.45,
                }}
              >
                <span style={{ fontSize: 18, lineHeight: 1, color: 'var(--text-secondary)' }}>×</span>
                <div style={{ flex: 1, height: 1, background: 'var(--text-secondary)' }} />
              </div>

              {!hasDrawing && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    paddingBottom: 14,
                    pointerEvents: 'none',
                    fontSize: 12.5,
                    color: 'var(--text-secondary)',
                    opacity: 0.72,
                  }}
                >
                  Sign here with trackpad, mouse, or stylus
                </div>
              )}

              <canvas
                ref={padCanvasRef}
                onPointerDown={handlePadPointerDown}
                onPointerMove={handlePadPointerMove}
                onPointerUp={finishStroke}
                onPointerCancel={finishStroke}
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'block',
                  touchAction: 'none',
                  cursor: 'crosshair',
                  color: 'var(--text)',
                }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={sigName}
                onChange={(e) => setSigName(e.target.value)}
                placeholder="Signature name (e.g. Full Name, Initials)…"
                style={{
                  flex: 1,
                  minWidth: 180,
                  height: 34,
                  padding: '0 11px',
                  borderRadius: 9,
                  border: '1px solid var(--surface-border)',
                  background: 'var(--hover)',
                  color: 'var(--text)',
                  fontSize: 12.5,
                  outline: 'none',
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                }}
              />
              <button
                type="button"
                disabled={!hasDrawing}
                onClick={() => handleSave(false)}
                style={{
                  height: 34,
                  padding: '0 13px',
                  borderRadius: 9,
                  border: '1px solid var(--surface-border)',
                  background: 'var(--hover)',
                  color: hasDrawing ? 'var(--text)' : 'var(--text-secondary)',
                  opacity: hasDrawing ? 1 : 0.45,
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: hasDrawing ? 'pointer' : 'not-allowed',
                }}
              >
                Save
              </button>
              <button
                type="button"
                disabled={!hasDrawing}
                onClick={() => handleSave(true)}
                style={{
                  height: 34,
                  padding: '0 14px',
                  borderRadius: 9,
                  border: 'none',
                  background: 'var(--accent)',
                  color: '#ffffff',
                  opacity: hasDrawing ? 1 : 0.4,
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: hasDrawing ? 'pointer' : 'not-allowed',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                <Icon name="check" size={14} />
                Save &amp; Insert
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
