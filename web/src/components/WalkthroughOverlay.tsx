import React, { useEffect, useLayoutEffect, useState } from 'react';
import { Icon } from './Icons';

export type WalkthroughMode = 'welcome' | 'canvas';

export type WalkthroughTargetId =
  | 'welcome-sidebar'
  | 'welcome-content'
  | 'canvas-drawing-tools'
  | 'canvas-select-tool'
  | 'canvas-scenes-group'
  | 'canvas-home-more';

type DemoKind =
  | 'welcomeLibrary'
  | 'welcomeSidebar'
  | 'canvasNapkin'
  | 'canvasSketchFill'
  | 'canvasSelectImage'
  | 'canvasTextShapes'
  | 'canvasScenesExport'
  | 'canvasHomeMore';

interface WalkthroughStepSpec {
  title: string;
  subtitle: string;
  shortcuts: Array<{ label: string; key: string }>;
  target: WalkthroughTargetId | null;
  demo: DemoKind;
}

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? '⌘' : 'Ctrl+';

const WELCOME_STEPS: WalkthroughStepSpec[] = [
  {
    title: 'Welcome to Tissue Box',
    subtitle:
      'Each canvas is an infinite digital napkin. We created a "Getting Started" sample tissue you can explore or delete anytime — double-click any card to rename it.',
    shortcuts: [
      { label: 'New Tissue', key: `${MOD}N` },
      { label: 'Search', key: `${MOD}F` },
    ],
    target: 'welcome-content',
    demo: 'welcomeLibrary',
  },
  {
    title: 'Folders & Recently Deleted',
    subtitle:
      'Organize tissues into folders by dragging cards onto the sidebar. Right-click Recently Deleted anytime to empty trash, or click Next to explore the canvas.',
    shortcuts: [
      { label: 'Settings', key: `${MOD},` },
      { label: 'Open .wb', key: `${MOD}O` },
    ],
    target: 'welcome-sidebar',
    demo: 'welcomeSidebar',
  },
];

const CANVAS_STEPS: WalkthroughStepSpec[] = [
  {
    title: 'Your Infinite Napkin',
    subtitle:
      'Pan and zoom freely across an endless canvas. Press B anytime to cycle between Plain, Grid, Dots, and Ruled paper backgrounds.',
    shortcuts: [
      { label: 'Cycle Background', key: 'B' },
      { label: 'Toggle Toolbar', key: 'Tab' },
    ],
    target: null,
    demo: 'canvasNapkin',
  },
  {
    title: 'Sketch, Glow & Flood Fill',
    subtitle:
      'Use Pen for smooth vector ink, Sharpie for glowing highlights, and Fill to color inside closed loops without bleeding. Click the active tool to open colors & widths.',
    shortcuts: [
      { label: 'Pen', key: 'P' },
      { label: 'Sharpie', key: 'S' },
      { label: 'Fill', key: 'F' },
    ],
    target: 'canvas-drawing-tools',
    demo: 'canvasSketchFill',
  },
  {
    title: 'Select, Rotate & Style Images',
    subtitle:
      'Click or lasso items to move and rotate them. Select any imported image to float Border, Soft Edges, and monospace Caption controls right above it.',
    shortcuts: [
      { label: 'Select', key: '⇧S' },
      { label: 'Import Image', key: `${MOD}I` },
    ],
    target: 'canvas-select-tool',
    demo: 'canvasSelectImage',
  },
  {
    title: 'Markdown Text & Crisp Shapes',
    subtitle:
      'Open More (or press T / R) for monospace Markdown notes with a floating formatting bar (Bold, Italic, Sup/Sub) and clean vector shapes.',
    shortcuts: [
      { label: 'Text', key: 'T' },
      { label: 'Shapes', key: 'R' },
    ],
    target: 'canvas-home-more',
    demo: 'canvasTextShapes',
  },
  {
    title: 'Scenes & Theme-Aware Export',
    subtitle:
      'Bookmark regions of your tissue like slides. Jump smoothly with ‹ / › and export the active scene or all scenes as vector PDF in Match Theme or Always Light mode.',
    shortcuts: [
      { label: 'Add Scene', key: '⇧X' },
      { label: 'Prev / Next', key: ', / .' },
    ],
    target: 'canvas-scenes-group',
    demo: 'canvasScenesExport',
  },
  {
    title: 'Home, More & Customize',
    subtitle:
      'Jump Home anytime from the toolbar, or open the grouped More menu for Export, Background, and Toolbar Customization. Replay this tour anytime from Help (?).',
    shortcuts: [
      { label: 'Home', key: 'H' },
      { label: 'Settings', key: `${MOD},` },
    ],
    target: 'canvas-home-more',
    demo: 'canvasHomeMore',
  },
];

interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function measureTargetUnion(target: WalkthroughTargetId | null, pad: number): RectBox | null {
  if (!target || typeof document === 'undefined') return null;
  const nodes = Array.from(document.querySelectorAll(`[data-tour-id="${target}"]`));
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    minX = Math.min(minX, r.left);
    minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right);
    maxY = Math.max(maxY, r.bottom);
  }
  if (!Number.isFinite(minX)) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = Math.max(4, minX - pad);
  const y = Math.max(4, minY - pad);
  const right = Math.min(vw - 4, maxX + pad);
  const bottom = Math.min(vh - 4, maxY + pad);
  if (right - x < 4 || bottom - y < 4) return null;
  return { x, y, width: right - x, height: bottom - y };
}

const WalkthroughMiniDemo: React.FC<{ kind: DemoKind }> = ({ kind }) => {
  const [bgIndex, setBgIndex] = useState(0);

  useEffect(() => {
    if (kind !== 'canvasNapkin') return;
    const id = window.setInterval(() => {
      setBgIndex((v) => (v + 1) % 4);
    }, 1150);
    return () => window.clearInterval(id);
  }, [kind]);

  if (kind === 'welcomeLibrary') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        {[0, 1, 2].map((i) => {
          const x = 32 + i * 96;
          const colors = ['#007aff', '#ff9500', '#00b4d8'];
          return (
            <g key={i} className={`wt-float-card wt-float-${i}`}>
              <rect
                x={x}
                y={16}
                width={82}
                height={78}
                rx={10}
                className="wt-card-bg"
                stroke={i === 0 ? 'var(--accent)' : 'var(--surface-border)'}
                strokeWidth={i === 0 ? 1.8 : 1}
              />
              <path
                d={`M ${x + 12} 48 C ${x + 28} 28, ${x + 54} 64, ${x + 70} 42`}
                fill="none"
                stroke={colors[i]}
                strokeWidth={2.3}
                strokeLinecap="round"
              />
              <rect x={x + 12} y={76} width={44} height={5} rx={2.5} className="wt-muted-bar" />
            </g>
          );
        })}
      </svg>
    );
  }

  if (kind === 'welcomeSidebar') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        <rect x={18} y={12} width={104} height={88} rx={10} className="wt-card-bg" stroke="var(--surface-border)" />
        {[0, 1, 2].map((row) => (
          <g key={row}>
            <rect
              x={26}
              y={22 + row * 24}
              width={88}
              height={18}
              rx={5}
              fill={row === 1 ? 'rgba(0, 122, 255, 0.2)' : 'rgba(128,128,128,0.1)'}
            />
            <circle
              cx={36}
              cy={31 + row * 24}
              r={3.5}
              fill={row === 2 ? '#ff3b30' : row === 1 ? '#007aff' : 'currentColor'}
              opacity={row === 0 ? 0.45 : 0.85}
            />
            <rect x={46} y={29 + row * 24} width={46} height={4} rx={2} className="wt-muted-bar" />
          </g>
        ))}
        <g className="wt-slide-to-folder">
          <rect
            x={216}
            y={34}
            width={74}
            height={46}
            rx={8}
            className="wt-card-bg"
            stroke="var(--accent)"
            strokeWidth={1.6}
          />
          <path d="M 228 56 Q 246 42 276 58" fill="none" stroke="#007aff" strokeWidth={2} strokeLinecap="round" />
        </g>
      </svg>
    );
  }

  if (kind === 'canvasNapkin') {
    const names = ['Plain', 'Grid', 'Dots', 'Ruled'];
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        {bgIndex === 1 && (
          <g stroke="currentColor" opacity={0.16} strokeWidth={0.9} strokeDasharray="3 3">
            {Array.from({ length: 16 }, (_, i) => (
              <line key={`v${i}`} x1={(i + 1) * 20} y1={0} x2={(i + 1) * 20} y2={112} />
            ))}
            {Array.from({ length: 5 }, (_, i) => (
              <line key={`h${i}`} x1={0} y1={(i + 1) * 20} x2={340} y2={(i + 1) * 20} />
            ))}
          </g>
        )}
        {bgIndex === 2 && (
          <g fill="currentColor" opacity={0.22}>
            {Array.from({ length: 16 }, (_, ix) =>
              Array.from({ length: 5 }, (_, iy) => (
                <circle key={`${ix}-${iy}`} cx={(ix + 1) * 20} cy={(iy + 1) * 20} r={1.3} />
              ))
            )}
          </g>
        )}
        {bgIndex === 3 && (
          <g stroke="currentColor" opacity={0.18} strokeWidth={1}>
            {Array.from({ length: 5 }, (_, i) => (
              <line key={`r${i}`} x1={0} y1={(i + 1) * 20} x2={340} y2={(i + 1) * 20} />
            ))}
          </g>
        )}
        <text x={18} y={24} fontSize={11} fontWeight={600} fill="currentColor" opacity={0.6}>
          {names[bgIndex]}
        </text>
        <g transform="translate(294, 10)">
          <rect width={30} height={24} rx={6} fill="rgba(0, 122, 255, 0.16)" stroke="var(--accent)" strokeWidth={1.2} />
          <text x={15} y={16} textAnchor="middle" fontSize={12} fontWeight={700} fontFamily="ui-monospace, monospace" fill="var(--accent)">
            B
          </text>
        </g>
      </svg>
    );
  }

  if (kind === 'canvasSketchFill') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        <line x1={30} y1={24} x2={140} y2={24} stroke="#ff9500" strokeOpacity={0.3} strokeWidth={11} strokeLinecap="round" />
        <line x1={30} y1={24} x2={140} y2={24} stroke="#ff9500" strokeWidth={4} strokeLinecap="round" />
        <path
          d="M 28 66 C 58 34, 96 96, 152 58"
          fill="none"
          stroke="#007aff"
          strokeWidth={3}
          strokeLinecap="round"
          className="wt-draw-stroke"
        />
        <circle cx={258} cy={58} r={32} fill="#00b4d8" className="wt-fill-pulse" />
        <circle cx={258} cy={58} r={32} fill="none" stroke="#00b4d8" strokeWidth={2.5} />
      </svg>
    );
  }

  if (kind === 'canvasSelectImage') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        <rect x={100} y={8} width={140} height={24} rx={12} className="wt-card-bg" stroke="var(--surface-border)" />
        {[0, 1, 2, 3].map((i) => (
          <circle
            key={i}
            cx={122 + i * 32}
            cy={20}
            r={5}
            fill={i === 1 ? 'var(--accent)' : 'currentColor'}
            opacity={i === 1 ? 0.95 : 0.32}
          />
        ))}
        <rect
          x={114}
          y={40}
          width={112}
          height={52}
          rx={6}
          fill="rgba(88, 86, 214, 0.22)"
          stroke="currentColor"
          strokeWidth={1.3}
        />
        <text
          x={170}
          y={104}
          textAnchor="middle"
          fontSize={9.5}
          fontFamily="ui-monospace, monospace"
          fill="currentColor"
          opacity={0.62}
        >
          diagram.png
        </text>
      </svg>
    );
  }

  if (kind === 'canvasTextShapes') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        <rect x={22} y={10} width={150} height={22} rx={8} className="wt-card-bg" stroke="var(--surface-border)" />
        {['B', 'I', 'U', 'x²', 'x₂'].map((g, i) => (
          <text
            key={g}
            x={38 + i * 29}
            y={24}
            textAnchor="middle"
            fontSize={10.5}
            fontWeight={i === 0 ? 700 : 500}
            fill={i === 0 ? 'var(--accent)' : 'currentColor'}
          >
            {g}
          </text>
        ))}
        <rect
          x={18}
          y={40}
          width={158}
          height={56}
          rx={6}
          fill="none"
          stroke="#007aff"
          strokeOpacity={0.7}
          strokeWidth={1.2}
          strokeDasharray="4 3"
        />
        <text x={30} y={61} fontSize={11} fontFamily="ui-monospace, monospace" fill="currentColor">
          # Title · **Bold**
        </text>
        <text x={30} y={81} fontSize={10.5} fontFamily="ui-monospace, monospace" fill="currentColor" opacity={0.68}>
          E = mc² · H₂O
        </text>
        <rect
          x={224}
          y={42}
          width={86}
          height={50}
          rx={5}
          fill="rgba(52, 199, 89, 0.2)"
          stroke="#34c759"
          strokeWidth={2.2}
          className="wt-shape-pulse"
        />
      </svg>
    );
  }

  if (kind === 'canvasScenesExport') {
    return (
      <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
        <rect x={28} y={24} width={110} height={64} rx={8} className="wt-card-bg" stroke="var(--surface-border)" />
        <text x={83} y={60} textAnchor="middle" fontSize={11} fontWeight={600} fill="currentColor" opacity={0.65}>
          Scene 1
        </text>
        <rect x={202} y={24} width={110} height={64} rx={8} className="wt-card-bg" stroke="var(--surface-border)" />
        <text x={257} y={60} textAnchor="middle" fontSize={11} fontWeight={600} fill="currentColor" opacity={0.65}>
          Scene 2
        </text>
        <rect
          x={24}
          y={20}
          width={118}
          height={72}
          rx={10}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={2.2}
          className="wt-scene-glide"
        />
      </svg>
    );
  }

  // canvasHomeMore
  const labels = ['Copy', 'Shapes', 'PDF', 'Theme', 'Grid', 'Settings'];
  return (
    <svg viewBox="0 0 340 112" className="walkthrough-demo-svg" aria-hidden="true">
      {labels.map((label, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const x = 32 + col * 94;
        const y = 24 + row * 36;
        return (
          <g key={label}>
            <rect
              x={x}
              y={y}
              width={86}
              height={28}
              rx={7}
              fill={i === 2 ? 'var(--accent)' : 'rgba(128, 128, 128, 0.14)'}
            />
            <text
              x={x + 43}
              y={y + 18}
              textAnchor="middle"
              fontSize={10.5}
              fontWeight={600}
              fill={i === 2 ? '#fff' : 'currentColor'}
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

interface WalkthroughOverlayProps {
  mode: WalkthroughMode;
  stepIndex: number;
  onStepChange: (nextStep: number) => void;
  onSkip: () => void;
  onFinish: () => void;
}

export const WalkthroughOverlay: React.FC<WalkthroughOverlayProps> = ({
  mode,
  stepIndex,
  onStepChange,
  onSkip,
  onFinish,
}) => {
  const steps = mode === 'welcome' ? WELCOME_STEPS : CANVAS_STEPS;
  const clampedStep = Math.max(0, Math.min(stepIndex, steps.length - 1));
  const current = steps[clampedStep];
  const isLast = clampedStep >= steps.length - 1;

  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1024,
    h: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  const [spotlight, setSpotlight] = useState<RectBox | null>(null);

  useLayoutEffect(() => {
    const update = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setSpotlight(measureTargetUnion(current.target, mode === 'welcome' ? 6 : 8));
    };
    update();
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
    };
  }, [current.target, mode, clampedStep]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onSkip();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (isLast) onFinish();
        else onStepChange(clampedStep + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (clampedStep > 0) onStepChange(clampedStep - 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [clampedStep, isLast, onFinish, onSkip, onStepChange]);

  // Compute clamped floating card position
  const cardW = Math.min(396, Math.max(290, viewport.w - 28));
  const cardEstH = 342;
  const margin = 16;

  let left = (viewport.w - cardW) / 2;
  let top = (viewport.h - cardEstH) / 2;

  if (spotlight) {
    if (mode === 'welcome' && current.target === 'welcome-sidebar' && viewport.w >= 720) {
      left = spotlight.x + spotlight.width + 20;
      top = Math.max(margin, Math.min(viewport.h * 0.45 - cardEstH / 2, viewport.h - cardEstH - margin));
    } else if (mode === 'welcome' && current.target === 'welcome-content') {
      left = Math.max(margin, (viewport.w - cardW) / 2 + (viewport.w >= 860 ? 60 : 0));
      top = Math.max(margin, Math.min(viewport.h * 0.5 - cardEstH / 2, viewport.h - cardEstH - margin));
    } else {
      const gap = 18;
      const spaceBelow = viewport.h - (spotlight.y + spotlight.height);
      const spaceAbove = spotlight.y;
      const spaceRight = viewport.w - (spotlight.x + spotlight.width);
      const spaceLeft = spotlight.x;

      if (spaceBelow >= cardEstH + gap + margin) {
        left = spotlight.x + spotlight.width / 2 - cardW / 2;
        top = spotlight.y + spotlight.height + gap;
      } else if (spaceAbove >= cardEstH + gap + margin) {
        left = spotlight.x + spotlight.width / 2 - cardW / 2;
        top = spotlight.y - gap - cardEstH;
      } else if (spaceRight >= cardW + gap + margin) {
        left = spotlight.x + spotlight.width + gap;
        top = spotlight.y + spotlight.height / 2 - cardEstH / 2;
      } else if (spaceLeft >= cardW + gap + margin) {
        left = spotlight.x - gap - cardW;
        top = spotlight.y + spotlight.height / 2 - cardEstH / 2;
      }
    }
  }

  left = Math.max(margin, Math.min(left, viewport.w - cardW - margin));
  top = Math.max(margin, Math.min(top, viewport.h - cardEstH - margin));
  const radius = mode === 'welcome' ? 14 : 22;

  return (
    <div
      className="walkthrough-root"
      role="dialog"
      aria-modal="true"
      aria-label={current.title}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Dimmed backdrop with live spotlight cutout */}
      <svg className="walkthrough-scrim" width={viewport.w} height={viewport.h}>
        <defs>
          <mask id="walkthrough-spotlight-mask">
            <rect width={viewport.w} height={viewport.h} fill="white" />
            {spotlight && (
              <rect
                x={spotlight.x}
                y={spotlight.y}
                width={spotlight.width}
                height={spotlight.height}
                rx={radius}
                ry={radius}
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          width={viewport.w}
          height={viewport.h}
          className="walkthrough-scrim-fill"
          mask="url(#walkthrough-spotlight-mask)"
        />
      </svg>

      {/* Highlight ring around spotlighted target */}
      {spotlight && (
        <div
          className="walkthrough-spotlight-ring"
          style={{
            left: spotlight.x,
            top: spotlight.y,
            width: spotlight.width,
            height: spotlight.height,
            borderRadius: radius,
          }}
        />
      )}

      {/* Floating Glass Walkthrough Card */}
      <div className="glass-surface walkthrough-card" style={{ left, top, width: cardW }}>
        <div className="walkthrough-card-header">
          <span className="walkthrough-badge">
            <Icon name="sparkles" size={12} />
            <span>{mode === 'welcome' ? 'Quick Tour · Library' : 'Quick Tour · Canvas'}</span>
          </span>
          <span className="walkthrough-counter">
            {clampedStep + 1} / {steps.length}
          </span>
        </div>

        <div className="walkthrough-demo-frame">
          <WalkthroughMiniDemo kind={current.demo} />
        </div>

        <div className="walkthrough-copy">
          <h3 className="walkthrough-title">{current.title}</h3>
          <p className="walkthrough-subtitle">{current.subtitle}</p>
        </div>

        {current.shortcuts.length > 0 && (
          <div className="walkthrough-shortcuts">
            {current.shortcuts.map((sc) => (
              <span key={sc.label} className="walkthrough-shortcut-chip">
                <span>{sc.label}</span>
                <kbd>{sc.key}</kbd>
              </span>
            ))}
          </div>
        )}

        <div className="walkthrough-footer">
          <button type="button" className="walkthrough-skip-btn" onClick={onSkip}>
            Skip
          </button>

          <div className="walkthrough-dots" aria-label="Walkthrough progress">
            {steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                className={`walkthrough-dot ${idx === clampedStep ? 'active' : ''}`}
                aria-label={`Step ${idx + 1}`}
                onClick={() => onStepChange(idx)}
              />
            ))}
          </div>

          <div className="walkthrough-nav">
            {clampedStep > 0 && (
              <button
                type="button"
                className="walkthrough-back-btn"
                onClick={() => onStepChange(clampedStep - 1)}
              >
                Back
              </button>
            )}
            <button
              type="button"
              className="walkthrough-next-btn"
              onClick={() => (isLast ? onFinish() : onStepChange(clampedStep + 1))}
            >
              {isLast ? (mode === 'welcome' ? 'Open Canvas Tour' : 'Start Sketching') : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface IntroVideoOverlayProps {
  onStartWalkthrough: () => void;
  onSkipAll: () => void;
}

export const IntroVideoOverlay: React.FC<IntroVideoOverlayProps> = ({
  onStartWalkthrough,
  onSkipAll,
}) => {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [isMuted, setIsMuted] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    // Try unmuted autoplay first; if blocked by browser autoplay policy, fall back to muted autoplay.
    el.muted = false;
    el.play().catch(() => {
      if (videoRef.current) {
        videoRef.current.muted = true;
        setIsMuted(true);
        videoRef.current.play().catch(() => {
          // User can click native play control
        });
      }
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onSkipAll();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onSkipAll]);

  const toggleMute = () => {
    const el = videoRef.current;
    if (!el) return;
    const next = !isMuted;
    el.muted = next;
    setIsMuted(next);
    if (!next && el.paused) {
      el.play().catch(() => {});
    }
  };

  const videoSrc = `${import.meta.env.BASE_URL}media/tissue-box-product-video.mp4`;

  return (
    <div
      className="intro-video-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Tissue Box Product Tour Video"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="glass-surface intro-video-card">
        <div className="intro-video-header">
          <span className="walkthrough-badge">
            <Icon name="sparkles" size={12} />
            <span>Welcome to Tissue Box</span>
          </span>
          <button
            type="button"
            className="intro-video-mute-btn"
            onClick={toggleMute}
            title={isMuted ? 'Unmute Music' : 'Mute Music'}
          >
            <span>{isMuted ? '🔇 Unmute Music' : '🔊 Music On'}</span>
          </button>
        </div>

        <div className="intro-video-frame">
          <video
            ref={videoRef}
            className="intro-video-player"
            src={videoSrc}
            controls
            playsInline
            preload="auto"
            onEnded={onStartWalkthrough}
          />
        </div>

        <div className="intro-video-footer">
          <button type="button" className="walkthrough-skip-btn" onClick={onSkipAll}>
            Skip All
          </button>
          <span className="intro-video-hint">Visual walkthrough follows automatically</span>
          <button type="button" className="walkthrough-next-btn" onClick={onStartWalkthrough}>
            Start Walkthrough →
          </button>
        </div>
      </div>
    </div>
  );
};
