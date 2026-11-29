import {
  generateId,
  type CanvasScene,
  type CanvasShape,
  type FillShape,
  type PlacedImage,
  type SaveData,
  type Stroke,
  type TextLabel,
} from '../types/model';
import { stripDataUrlPrefix } from './wbCodec';

// Tiny 1x1 light-cream PNG fallback used only in non-DOM test environments (Node/Vitest)
const FALLBACK_SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makeStarterSampleImageBase64(): string {
  if (typeof document === 'undefined') {
    return FALLBACK_SAMPLE_PNG_BASE64;
  }
  const width = 320;
  const height = 190;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return FALLBACK_SAMPLE_PNG_BASE64;

  // Soft café paper gradient backdrop
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#f5f7ff');
  grad.addColorStop(1, '#fcf5eb');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle dot matrix
  ctx.fillStyle = 'rgba(115, 132, 166, 0.18)';
  for (let gx = 20; gx < width; gx += 20) {
    for (let gy = 20; gy < height; gy += 20) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Three workflow boxes connected by arrows
  const boxes: Array<{ x: number; y: number; w: number; h: number; stroke: string; bar: string }> = [
    { x: 26, y: 66, w: 72, h: 56, stroke: 'rgba(0, 122, 255, 0.85)', bar: 'rgba(0, 122, 255, 0.35)' },
    { x: 124, y: 66, w: 72, h: 56, stroke: 'rgba(0, 180, 216, 0.85)', bar: 'rgba(0, 180, 216, 0.35)' },
    { x: 222, y: 66, w: 72, h: 56, stroke: 'rgba(52, 199, 89, 0.85)', bar: 'rgba(52, 199, 89, 0.35)' },
  ];

  const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  for (const b of boxes) {
    drawRoundedRect(b.x, b.y, b.w, b.h, 10);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.fill();
    ctx.strokeStyle = b.stroke;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = b.bar;
    ctx.fillRect(b.x + 12, b.y + 18, b.w - 24, 6);
    ctx.fillRect(b.x + 12, b.y + 32, b.w - 34, 5);
  }

  // Connecting arrows
  ctx.strokeStyle = 'rgba(56, 64, 82, 0.75)';
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const startX of [100, 198]) {
    const endX = startX + 21;
    ctx.beginPath();
    ctx.moveTo(startX, 94);
    ctx.lineTo(endX, 94);
    ctx.moveTo(endX - 6, 89);
    ctx.lineTo(endX, 94);
    ctx.lineTo(endX - 6, 99);
    ctx.stroke();
  }

  return stripDataUrlPrefix(canvas.toDataURL('image/png'));
}

/**
 * Builds the deletable "Getting Started" sample tissue with 3 pre-built Scenes
 * showcasing Sketch & Fill, Markdown Notes & Shapes, and Styled Images & Export.
 */
export function createStarterTissueSaveData(): SaveData {
  const scene1: CanvasScene = {
    id: generateId(),
    name: '1. Sketch & Fill',
    centerX: 0,
    centerY: 0,
    scale: 1,
  };
  const scene2: CanvasScene = {
    id: generateId(),
    name: '2. Markdown Notes',
    centerX: 1150,
    centerY: 0,
    scale: 1,
  };
  const scene3: CanvasScene = {
    id: generateId(),
    name: '3. Images & Export',
    centerX: 2300,
    centerY: 0,
    scale: 1,
  };

  const inkColor = { r: 0.12, g: 0.12, b: 0.14, a: 1 };
  const blueColor = { r: 0, g: 0.48, b: 1, a: 1 };
  const orangeColor = { r: 1, g: 0.58, b: 0, a: 1 };
  const tealColor = { r: 0, g: 0.71, b: 0.85, a: 1 };
  const greenColor = { r: 0.2, g: 0.78, b: 0.35, a: 1 };

  const wavePts = Array.from({ length: 19 }, (_, i) => {
    const t = i / 18;
    return { x: -240 + t * 220, y: 55 + Math.sin(t * Math.PI * 2) * 28 };
  });

  const penStroke: Stroke = {
    id: generateId(),
    points: wavePts,
    color: blueColor,
    lineWidth: 3,
    isEraser: false,
    presetIndex: 1,
    isCatmullRom: true,
    isSharpie: false,
  };

  const sharpieStroke: Stroke = {
    id: generateId(),
    points: [
      { x: -245, y: -102 },
      { x: -140, y: -105 },
      { x: -20, y: -101 },
      { x: 85, y: -104 },
    ],
    color: orangeColor,
    lineWidth: 10,
    isEraser: false,
    presetIndex: 2,
    isCatmullRom: true,
    isSharpie: true,
  };

  const cx = 155;
  const cy = 38;
  const cr = 58;
  const circleLoop = Array.from({ length: 24 }, (_, i) => {
    const a = (i / 24) * Math.PI * 2;
    return { x: cx + Math.cos(a) * cr, y: cy + Math.sin(a) * cr };
  });
  const sampleFill: FillShape = {
    id: generateId(),
    contours: [circleLoop],
    color: tealColor,
    opacity: 0.45,
    presetIndex: 3,
  };

  const s1Title: TextLabel = {
    id: generateId(),
    text: '# 1. Sketch & Fill\nTry **Pen** (`P`), **Sharpie** (`S`), and **Fill** (`F`) inside any closed loop.\nPress `B` anytime to cycle *Plain / Grid / Dots / Ruled*.',
    position: { x: -250, y: -140 },
    fontSize: 18,
    color: inkColor,
    presetIndex: 0,
    isBold: false,
    rotation: 0,
  };

  const s1CircleOutline: CanvasShape = {
    id: generateId(),
    kind: 'ellipse',
    start: { x: cx - cr, y: cy - cr },
    end: { x: cx + cr, y: cy + cr },
    color: tealColor,
    presetIndex: 3,
    lineWidth: 2.5,
    isFilled: false,
    rotation: 0,
  };

  const s1Arrow: CanvasShape = {
    id: generateId(),
    kind: 'arrow',
    start: { x: -5, y: 50 },
    end: { x: 84, y: 42 },
    color: inkColor,
    presetIndex: 0,
    lineWidth: 2.5,
    isFilled: false,
    rotation: 0,
  };

  const s2Text: TextLabel = {
    id: generateId(),
    text: '# 2. Markdown Notes\nClick text to edit with the floating bar:\n- **Bold**, *italic*, ~~strike~~, `code`\n- Formulas: E = mc<sup>2</sup> and H<sub>2</sub>O\n- [x] Hover text edge to move\n- [ ] Press `R` for crisp vector shapes',
    position: { x: 910, y: -115 },
    fontSize: 18,
    color: inkColor,
    presetIndex: 0,
    isBold: false,
    rotation: 0,
  };

  const s2Box: CanvasShape = {
    id: generateId(),
    kind: 'rectangle',
    start: { x: 1290, y: -60 },
    end: { x: 1410, y: 30 },
    color: greenColor,
    presetIndex: 4,
    lineWidth: 2.5,
    isFilled: true,
    rotation: 0,
  };

  const s2Diamond: CanvasShape = {
    id: generateId(),
    kind: 'diamond',
    start: { x: 1300, y: 65 },
    end: { x: 1400, y: 145 },
    color: blueColor,
    presetIndex: 1,
    lineWidth: 2.5,
    isFilled: true,
    rotation: 0,
  };

  const s2Arrow: CanvasShape = {
    id: generateId(),
    kind: 'arrow',
    start: { x: 1350, y: 34 },
    end: { x: 1350, y: 60 },
    color: inkColor,
    presetIndex: 0,
    lineWidth: 2,
    isFilled: false,
    rotation: 0,
  };

  const s3Text: TextLabel = {
    id: generateId(),
    text: '# 3. Images & Scenes\nSelect the card below for **Border**, **Soft Edges** & **Caption**.\nUse **‹ / ›** (or `,` / `.`) to glide across Scenes and export PDF!',
    position: { x: 2050, y: -155 },
    fontSize: 18,
    color: inkColor,
    presetIndex: 0,
    isBold: false,
    rotation: 0,
  };

  const sampleImage: PlacedImage = {
    id: generateId(),
    position: { x: 2140, y: -45 },
    size: { width: 320, height: 190 },
    imageDataBase64: makeStarterSampleImageBase64(),
    rotation: 0,
    hasBorder: true,
    blurEdges: false,
    caption: 'napkin-diagram.png · try Soft Edges!',
  };

  return {
    strokes: [sharpieStroke, penStroke],
    placedImages: [sampleImage],
    fills: [sampleFill],
    scenes: [scene1, scene2, scene3],
    shapes: [s1CircleOutline, s1Arrow, s2Box, s2Diamond, s2Arrow],
    textLabels: [s1Title, s2Text, s3Text],
  };
}
