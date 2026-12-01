/**
 * Zero-dependency, theme-adaptive Mermaid diagram to inline SVG renderer.
 * Supports: flowchart/graph, sequenceDiagram, stateDiagram/stateDiagram-v2,
 * classDiagram, erDiagram, pie, gantt, mindmap, and gitGraph.
 */

export type MermaidTheme = 'light' | 'dark' | 'warmPaper';

export interface MermaidRenderOptions {
  theme?: MermaidTheme;
}

export interface MermaidRenderResult {
  svg: string;
  diagramType: string;
  isFallback: boolean;
}

interface ThemePalette {
  bg: string;
  nodeBg: string;
  nodeBgAlt: string;
  nodeBorder: string;
  nodeText: string;
  mutedText: string;
  edge: string;
  edgeLabelBg: string;
  subgraphBg: string;
  subgraphBorder: string;
  noteBg: string;
  noteBorder: string;
  noteText: string;
  blockBg: string;
  blockBorder: string;
  gridLine: string;
  accents: readonly string[];
}

const THEMES: Record<MermaidTheme, ThemePalette> = {
  light: {
    bg: 'transparent',
    nodeBg: '#ffffff',
    nodeBgAlt: '#f1f5f9',
    nodeBorder: '#3b82f6',
    nodeText: '#0f172a',
    mutedText: '#64748b',
    edge: '#64748b',
    edgeLabelBg: '#ffffff',
    subgraphBg: 'rgba(59, 130, 246, 0.05)',
    subgraphBorder: '#93c5fd',
    noteBg: '#fef9c3',
    noteBorder: '#eab308',
    noteText: '#713f12',
    blockBg: 'rgba(148, 163, 184, 0.08)',
    blockBorder: '#94a3b8',
    gridLine: 'rgba(148, 163, 184, 0.25)',
    accents: ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4f46e5'],
  },
  dark: {
    bg: 'transparent',
    nodeBg: '#1e2430',
    nodeBgAlt: '#262e3d',
    nodeBorder: '#60a5fa',
    nodeText: '#f1f5f9',
    mutedText: '#94a3b8',
    edge: '#94a3b8',
    edgeLabelBg: '#161b24',
    subgraphBg: 'rgba(96, 165, 250, 0.08)',
    subgraphBorder: '#3b82f6',
    noteBg: '#423618',
    noteBorder: '#ca8a04',
    noteText: '#fef08a',
    blockBg: 'rgba(148, 163, 184, 0.1)',
    blockBorder: '#64748b',
    gridLine: 'rgba(148, 163, 184, 0.2)',
    accents: ['#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#22d3ee', '#fb923c', '#818cf8'],
  },
  warmPaper: {
    bg: 'transparent',
    nodeBg: '#fffdf7',
    nodeBgAlt: '#f4ecd8',
    nodeBorder: '#9a6b3e',
    nodeText: '#2c241b',
    mutedText: '#7a6955',
    edge: '#826e58',
    edgeLabelBg: '#fbf6e9',
    subgraphBg: 'rgba(154, 107, 62, 0.07)',
    subgraphBorder: '#c49d74',
    noteBg: '#fdf2c8',
    noteBorder: '#c59226',
    noteText: '#5c410b',
    blockBg: 'rgba(130, 110, 88, 0.08)',
    blockBorder: '#b29c82',
    gridLine: 'rgba(130, 110, 88, 0.22)',
    accents: ['#9a6b3e', '#3c7a57', '#c27b26', '#6e569c', '#b44d6d', '#2b7a8a', '#b85a2b', '#4d65a6'],
  },
};

const FONT_SANS = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function estimateTextWidth(text: string, fontSize = 13): number {
  let w = 0;
  for (const ch of text) {
    if (ch === 'i' || ch === 'l' || ch === 'I' || ch === '1' || ch === '.' || ch === ',' || ch === ':' || ch === ' ') {
      w += fontSize * 0.34;
    } else if (ch === 'W' || ch === 'M' || ch === 'm' || ch === 'w' || ch === '@') {
      w += fontSize * 0.85;
    } else if (ch >= 'A' && ch <= 'Z') {
      w += fontSize * 0.66;
    } else {
      w += fontSize * 0.56;
    }
  }
  return w;
}

function wrapTextLines(text: string, maxChars = 26): string[] {
  const normalized = text.replace(/<br\s*\/?>/gi, '\n').replace(/\\n/g, '\n');
  const rawParagraphs = normalized.split('\n');
  const out: string[] = [];
  for (const para of rawParagraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      out.push(trimmed);
      continue;
    }
    const words = trimmed.split(/\s+/);
    let cur = '';
    for (const w of words) {
      if (!cur) {
        cur = w;
      } else if (cur.length + 1 + w.length <= maxChars) {
        cur += ' ' + w;
      } else {
        out.push(cur);
        cur = w;
      }
    }
    if (cur) out.push(cur);
  }
  return out.length > 0 ? out : [''];
}

function renderMultilineText(
  lines: string[],
  cx: number,
  cy: number,
  fontSize: number,
  fill: string,
  opts?: { fontWeight?: string | number; anchor?: 'start' | 'middle' | 'end'; fontFamily?: string }
): string {
  const lineH = fontSize * 1.32;
  const totalH = (lines.length - 1) * lineH;
  const startY = cy - totalH / 2 + fontSize * 0.35;
  const weight = opts?.fontWeight ? ` font-weight="${opts.fontWeight}"` : '';
  const anchor = opts?.anchor ?? 'middle';
  const ff = opts?.fontFamily ?? FONT_SANS;
  return lines
    .map(
      (line, idx) =>
        `<text x="${cx.toFixed(1)}" y="${(startY + idx * lineH).toFixed(1)}" text-anchor="${anchor}" fill="${fill}" font-family="${escXml(ff)}" font-size="${fontSize}"${weight}>${escXml(line)}</text>`
    )
    .join('');
}

function stripQuotes(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function preprocessLines(code: string): string[] {
  return code
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/%%.*$/, '').trimEnd())
    .filter((l) => l.trim().length > 0);
}

function buildSvgShell(width: number, height: number, defs: string, body: string, diagramType: string): string {
  const w = Math.max(120, Math.ceil(width));
  const h = Math.max(80, Math.ceil(height));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Mermaid ${escXml(diagramType)} diagram" class="md-mermaid-svg" style="max-width:100%;height:auto;display:block;margin:0 auto;">${defs ? `<defs>${defs}</defs>` : ''}${body}</svg>`;
}

// ============================================================================
// 1. Flowchart / Graph Renderer
// ============================================================================

type FlowShape =
  | 'rect'
  | 'rounded'
  | 'stadium'
  | 'circle'
  | 'doubleCircle'
  | 'diamond'
  | 'hexagon'
  | 'cylinder'
  | 'subroutine'
  | 'parallelogram';

interface FlowNode {
  id: string;
  label: string;
  shape: FlowShape;
  subgraphId?: string;
  customFill?: string;
  customStroke?: string;
  customColor?: string;
  rank: number;
  order: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  style: 'solid' | 'dotted' | 'thick';
  arrowEnd: 'arrow' | 'none' | 'circle' | 'cross';
  arrowStart: 'arrow' | 'none';
}

interface FlowSubgraph {
  id: string;
  title: string;
  nodeIds: string[];
}

function parseFlowNodeToken(rawToken: string): { id: string; label?: string; shape?: FlowShape } | null {
  const token = rawToken.trim().replace(/:::[\w-]+$/, '').trim();
  if (!token) return null;

  const patterns: Array<{ re: RegExp; shape: FlowShape }> = [
    { re: /^([A-Za-z0-9_.-]+)\(\(\((.+)\)\)\)$/, shape: 'doubleCircle' },
    { re: /^([A-Za-z0-9_.-]+)\(\[(.+)\]\)$/, shape: 'stadium' },
    { re: /^([A-Za-z0-9_.-]+)\(\((.+)\)\)$/, shape: 'circle' },
    { re: /^([A-Za-z0-9_.-]+)\{\{(.+)\}\}$/, shape: 'hexagon' },
    { re: /^([A-Za-z0-9_.-]+)\[\((.+)\)\]$/, shape: 'cylinder' },
    { re: /^([A-Za-z0-9_.-]+)\[\[(.+)\]\]$/, shape: 'subroutine' },
    { re: /^([A-Za-z0-9_.-]+)\[\/(.+)\/\]$/, shape: 'parallelogram' },
    { re: /^([A-Za-z0-9_.-]+)\{(.+)\}$/, shape: 'diamond' },
    { re: /^([A-Za-z0-9_.-]+)\((.+)\)$/, shape: 'rounded' },
    { re: /^([A-Za-z0-9_.-]+)\[(.+)\]$/, shape: 'rect' },
    { re: /^([A-Za-z0-9_.-]+)$/, shape: 'rect' },
  ];

  for (const { re, shape } of patterns) {
    const m = re.exec(token);
    if (m) {
      if (m[2] !== undefined) {
        return { id: m[1], label: stripQuotes(m[2]), shape };
      }
      return { id: m[1] };
    }
  }
  return null;
}

const FLOW_ARROW_RE =
  /(<-->|<==>|<-\.->|-\.->|-\.-|==>|===|-->|---|--o|--x|--\s+[^-][^]*?\s+-->|-\.\s+[^.]*?\s+\.->|==\s+[^=]*?\s+==>)/;

function parseArrowDescriptor(rawArrow: string): {
  style: FlowEdge['style'];
  arrowStart: FlowEdge['arrowStart'];
  arrowEnd: FlowEdge['arrowEnd'];
  inlineLabel?: string;
} {
  const s = rawArrow.trim();
  const textMatchSolid = /^--\s+(.+?)\s+(-->|---)$/.exec(s);
  if (textMatchSolid) {
    return {
      style: 'solid',
      arrowStart: 'none',
      arrowEnd: textMatchSolid[2] === '-->' ? 'arrow' : 'none',
      inlineLabel: stripQuotes(textMatchSolid[1]),
    };
  }
  const textMatchDotted = /^-\.\s+(.+?)\s+\.->$/.exec(s);
  if (textMatchDotted) {
    return {
      style: 'dotted',
      arrowStart: 'none',
      arrowEnd: 'arrow',
      inlineLabel: stripQuotes(textMatchDotted[1]),
    };
  }
  const textMatchThick = /^==\s+(.+?)\s+==>$/.exec(s);
  if (textMatchThick) {
    return {
      style: 'thick',
      arrowStart: 'none',
      arrowEnd: 'arrow',
      inlineLabel: stripQuotes(textMatchThick[1]),
    };
  }
  const style: FlowEdge['style'] = s.includes('.') ? 'dotted' : s.includes('=') ? 'thick' : 'solid';
  const arrowStart: FlowEdge['arrowStart'] = s.startsWith('<') ? 'arrow' : 'none';
  const arrowEnd: FlowEdge['arrowEnd'] = s.endsWith('>')
    ? 'arrow'
    : s.endsWith('o')
      ? 'circle'
      : s.endsWith('x')
        ? 'cross'
        : 'none';
  return { style, arrowStart, arrowEnd };
}

function splitFlowChain(line: string): Array<{
  nodeExpr: string;
  arrow?: string;
  pipeLabel?: string;
}> {
  const segments: Array<{ nodeExpr: string; arrow?: string; pipeLabel?: string }> = [];
  let rest = line.trim().replace(/;+$/, '');

  // Tokenize carefully outside bracket pairs and quotes
  const arrowRegex =
    /(?:<-->|<==>|<-\.->|-\.->|-\.-|==+>|===+|--+>|---+|---+o|---+x|--\s+[^|<>]+?\s+-->|--\s+[^|<>]+?\s+---|-\.\s+[^|<>]+?\s+\.->|==\s+[^|<>]+?\s+==>)/g;

  const findNextArrow = (str: string): { index: number; match: string } | null => {
    let depthSq = 0;
    let depthParen = 0;
    let depthBrace = 0;
    let inQuote: string | null = null;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inQuote) {
        if (ch === inQuote && str[i - 1] !== '\\') inQuote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        continue;
      }
      if (ch === '[') depthSq++;
      else if (ch === ']') depthSq = Math.max(0, depthSq - 1);
      else if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);

      if (depthSq === 0 && depthParen === 0 && depthBrace === 0) {
        arrowRegex.lastIndex = i;
        const m = arrowRegex.exec(str);
        if (m && m.index === i) {
          return { index: i, match: m[0] };
        }
      }
    }
    return null;
  };

  while (rest.length > 0) {
    const found = findNextArrow(rest);
    if (!found) {
      segments.push({ nodeExpr: rest.trim() });
      break;
    }
    const left = rest.slice(0, found.index).trim();
    let after = rest.slice(found.index + found.match.length).trim();
    let pipeLabel: string | undefined;
    if (after.startsWith('|')) {
      const closePipe = after.indexOf('|', 1);
      if (closePipe > 0) {
        pipeLabel = stripQuotes(after.slice(1, closePipe));
        after = after.slice(closePipe + 1).trim();
      }
    }
    segments.push({ nodeExpr: left, arrow: found.match, pipeLabel });
    rest = after;
  }

  return segments;
}

function renderFlowNodeSvg(node: FlowNode, theme: ThemePalette): string {
  const { x, y, w, h, shape, label } = node;
  const fill = node.customFill ?? theme.nodeBg;
  const stroke = node.customStroke ?? theme.nodeBorder;
  const textFill = node.customColor ?? theme.nodeText;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const lines = wrapTextLines(label, shape === 'diamond' ? 16 : 24);
  let shapeSvg = '';

  switch (shape) {
    case 'rounded':
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="10" ry="10" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
      break;
    case 'stadium':
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(h / 2).toFixed(1)}" ry="${(h / 2).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
      break;
    case 'circle': {
      const r = Math.max(w, h) / 2;
      shapeSvg = `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
      break;
    }
    case 'doubleCircle': {
      const r = Math.max(w, h) / 2;
      shapeSvg =
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />` +
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${Math.max(4, r - 5).toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="1.4" />`;
      break;
    }
    case 'diamond': {
      const pts = `${cx.toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${cy.toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linejoin="round" />`;
      break;
    }
    case 'hexagon': {
      const inset = Math.min(18, w * 0.16);
      const pts = `${(x + inset).toFixed(1)},${y.toFixed(1)} ${(x + w - inset).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${cy.toFixed(1)} ${(x + w - inset).toFixed(1)},${(y + h).toFixed(1)} ${(x + inset).toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${cy.toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linejoin="round" />`;
      break;
    }
    case 'cylinder': {
      const ry = Math.min(9, h * 0.2);
      const topY = y + ry;
      const botY = y + h - ry;
      shapeSvg =
        `<path d="M ${x.toFixed(1)} ${topY.toFixed(1)} L ${x.toFixed(1)} ${botY.toFixed(1)} A ${(w / 2).toFixed(1)} ${ry.toFixed(1)} 0 0 0 ${(x + w).toFixed(1)} ${botY.toFixed(1)} L ${(x + w).toFixed(1)} ${topY.toFixed(1)} Z" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />` +
        `<ellipse cx="${cx.toFixed(1)}" cy="${topY.toFixed(1)}" rx="${(w / 2).toFixed(1)}" ry="${ry.toFixed(1)}" fill="${theme.nodeBgAlt}" stroke="${stroke}" stroke-width="1.8" />`;
      break;
    }
    case 'subroutine': {
      const bar = 9;
      shapeSvg =
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />` +
        `<line x1="${(x + bar).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + bar).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${stroke}" stroke-width="1.4" />` +
        `<line x1="${(x + w - bar).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + w - bar).toFixed(1)}" y2="${(y + h).toFixed(1)}" stroke="${stroke}" stroke-width="1.4" />`;
      break;
    }
    case 'parallelogram': {
      const skew = 12;
      const pts = `${(x + skew).toFixed(1)},${y.toFixed(1)} ${(x + w).toFixed(1)},${y.toFixed(1)} ${(x + w - skew).toFixed(1)},${(y + h).toFixed(1)} ${x.toFixed(1)},${(y + h).toFixed(1)}`;
      shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.8" stroke-linejoin="round" />`;
      break;
    }
    default:
      shapeSvg = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" ry="6" fill="${fill}" stroke="${stroke}" stroke-width="1.8" />`;
      break;
  }

  const textY = shape === 'cylinder' ? cy + 4 : cy;
  return `<g class="mermaid-node">${shapeSvg}${renderMultilineText(lines, cx, textY, 13, textFill, { fontWeight: 500 })}</g>`;
}

function renderFlowchart(lines: string[], theme: ThemePalette, uid: string): MermaidRenderResult | null {
  const header = lines[0].trim();
  const dirMatch = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i.exec(header);
  const direction = (dirMatch ? dirMatch[1].toUpperCase() : 'TD') as 'TD' | 'TB' | 'BT' | 'LR' | 'RL';
  const isHorizontal = direction === 'LR' || direction === 'RL';
  const isReversed = direction === 'BT' || direction === 'RL';

  const nodeMap = new Map<string, FlowNode>();
  const nodeOrder: string[] = [];
  const edges: FlowEdge[] = [];
  const subgraphs: FlowSubgraph[] = [];
  const subgraphStack: FlowSubgraph[] = [];
  const styles = new Map<string, { fill?: string; stroke?: string; color?: string }>();

  const ensureNode = (raw: string): FlowNode | null => {
    const parsed = parseFlowNodeToken(raw);
    if (!parsed) return null;
    let existing = nodeMap.get(parsed.id);
    if (!existing) {
      existing = {
        id: parsed.id,
        label: parsed.label ?? parsed.id,
        shape: parsed.shape ?? 'rect',
        subgraphId: subgraphStack[subgraphStack.length - 1]?.id,
        rank: 0,
        order: 0,
        x: 0,
        y: 0,
        w: 100,
        h: 42,
      };
      nodeMap.set(parsed.id, existing);
      nodeOrder.push(parsed.id);
    } else {
      if (parsed.label !== undefined) existing.label = parsed.label;
      if (parsed.shape !== undefined) existing.shape = parsed.shape;
    }
    const activeSg = subgraphStack[subgraphStack.length - 1];
    if (activeSg && !activeSg.nodeIds.includes(existing.id)) {
      activeSg.nodeIds.push(existing.id);
      if (!existing.subgraphId) existing.subgraphId = activeSg.id;
    }
    return existing;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('classDef ') || line.startsWith('class ') || line.startsWith('linkStyle ') || line.startsWith('click ')) {
      continue;
    }
    if (/^direction\s+(TD|TB|BT|LR|RL)$/i.test(line)) {
      continue;
    }
    const styleMatch = /^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/i.exec(line);
    if (styleMatch) {
      const props: { fill?: string; stroke?: string; color?: string } = {};
      for (const part of styleMatch[2].split(',')) {
        const [k, v] = part.split(':').map((x) => x.trim());
        if (k === 'fill' && v) props.fill = v;
        if (k === 'stroke' && v) props.stroke = v;
        if (k === 'color' && v) props.color = v;
      }
      styles.set(styleMatch[1], props);
      continue;
    }
    const sgMatch = /^subgraph\s+(.+)$/i.exec(line);
    if (sgMatch) {
      const rest = sgMatch[1].trim();
      let id = `sg_${subgraphs.length + 1}`;
      let title = rest;
      const bracketTitle = /^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/.exec(rest);
      if (bracketTitle) {
        id = bracketTitle[1];
        title = stripQuotes(bracketTitle[2]);
      } else {
        title = stripQuotes(rest);
        id = title.replace(/\s+/g, '_') || id;
      }
      const sg: FlowSubgraph = { id, title, nodeIds: [] };
      subgraphs.push(sg);
      subgraphStack.push(sg);
      continue;
    }
    if (/^end$/i.test(line)) {
      subgraphStack.pop();
      continue;
    }

    const segments = splitFlowChain(line);
    if (segments.length === 1) {
      if (segments[0].nodeExpr && !FLOW_ARROW_RE.test(segments[0].nodeExpr)) {
        for (const sub of segments[0].nodeExpr.split('&')) {
          ensureNode(sub);
        }
      }
      continue;
    }

    for (let s = 0; s < segments.length - 1; s++) {
      const cur = segments[s];
      const next = segments[s + 1];
      if (!cur.arrow) continue;
      const desc = parseArrowDescriptor(cur.arrow);
      const fromNodes = cur.nodeExpr
        .split('&')
        .map((t) => ensureNode(t))
        .filter((n): n is FlowNode => n !== null);
      const toNodes = next.nodeExpr
        .split('&')
        .map((t) => ensureNode(t))
        .filter((n): n is FlowNode => n !== null);
      const edgeLabel = cur.pipeLabel ?? desc.inlineLabel;
      for (const fn of fromNodes) {
        for (const tn of toNodes) {
          edges.push({
            from: fn.id,
            to: tn.id,
            label: edgeLabel,
            style: desc.style,
            arrowEnd: desc.arrowEnd,
            arrowStart: desc.arrowStart,
          });
        }
      }
    }
  }

  if (nodeOrder.length === 0) return null;

  // Apply custom styles & measure node boxes
  for (const id of nodeOrder) {
    const node = nodeMap.get(id)!;
    const st = styles.get(id);
    if (st) {
      node.customFill = st.fill;
      node.customStroke = st.stroke;
      node.customColor = st.color;
    }
    const textLines = wrapTextLines(node.label, node.shape === 'diamond' ? 16 : 24);
    const maxLineW = Math.max(...textLines.map((l) => estimateTextWidth(l, 13)), 32);
    const textH = textLines.length * 17.5;
    if (node.shape === 'diamond') {
      node.w = Math.max(94, maxLineW + 48);
      node.h = Math.max(64, textH + 38);
    } else if (node.shape === 'circle' || node.shape === 'doubleCircle') {
      const d = Math.max(58, Math.max(maxLineW, textH) + 26);
      node.w = d;
      node.h = d;
    } else if (node.shape === 'hexagon' || node.shape === 'parallelogram') {
      node.w = Math.max(96, maxLineW + 44);
      node.h = Math.max(42, textH + 22);
    } else if (node.shape === 'cylinder') {
      node.w = Math.max(92, maxLineW + 30);
      node.h = Math.max(52, textH + 28);
    } else {
      node.w = Math.max(84, maxLineW + 30);
      node.h = Math.max(40, textH + 20);
    }
  }

  // Assign ranks via cycle-safe longest-path BFS/relaxation
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const id of nodeOrder) {
    outgoing.set(id, []);
    incoming.set(id, []);
  }
  for (const e of edges) {
    if (e.from !== e.to) {
      outgoing.get(e.from)?.push(e.to);
      incoming.get(e.to)?.push(e.from);
    }
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  const backEdges = new Set<string>();
  const dfsCycle = (u: string) => {
    visited.add(u);
    inStack.add(u);
    for (const v of outgoing.get(u) ?? []) {
      if (inStack.has(v)) {
        backEdges.add(`${u}->${v}`);
      } else if (!visited.has(v)) {
        dfsCycle(v);
      }
    }
    inStack.delete(u);
  };
  for (const id of nodeOrder) {
    if (!visited.has(id)) dfsCycle(id);
  }

  // Relax ranks (longest path in DAG)
  for (let pass = 0; pass < nodeOrder.length; pass++) {
    let changed = false;
    for (const e of edges) {
      if (e.from === e.to || backEdges.has(`${e.from}->${e.to}`)) continue;
      const u = nodeMap.get(e.from)!;
      const v = nodeMap.get(e.to)!;
      if (v.rank < u.rank + 1) {
        v.rank = u.rank + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // Group nodes by rank
  const maxRank = Math.max(...nodeOrder.map((id) => nodeMap.get(id)!.rank), 0);
  const layers: FlowNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of nodeOrder) {
    const n = nodeMap.get(id)!;
    const r = isReversed ? maxRank - n.rank : n.rank;
    n.rank = r;
    layers[r].push(n);
  }

  // Order within layers using simple barycenter heuristic (2 sweeps)
  for (let sweep = 0; sweep < 2; sweep++) {
    for (let r = 1; r < layers.length; r++) {
      const prevIndex = new Map<string, number>();
      layers[r - 1].forEach((n, idx) => prevIndex.set(n.id, idx));
      layers[r].sort((a, b) => {
        const parentsA = (incoming.get(a.id) ?? []).filter((p) => prevIndex.has(p));
        const parentsB = (incoming.get(b.id) ?? []).filter((p) => prevIndex.has(p));
        const avgA =
          parentsA.length > 0
            ? parentsA.reduce((s, p) => s + (prevIndex.get(p) ?? 0), 0) / parentsA.length
            : nodeOrder.indexOf(a.id);
        const avgB =
          parentsB.length > 0
            ? parentsB.reduce((s, p) => s + (prevIndex.get(p) ?? 0), 0) / parentsB.length
            : nodeOrder.indexOf(b.id);
        return avgA - avgB;
      });
    }
  }

  // Compute coordinates
  const PAD = 34;
  const RANK_GAP = isHorizontal ? 64 : 56;
  const NODE_GAP = isHorizontal ? 28 : 34;
  const rankPrimarySize = layers.map((layer) =>
    layer.length > 0 ? Math.max(...layer.map((n) => (isHorizontal ? n.w : n.h))) : 40
  );
  const layerCrossSize = layers.map((layer) =>
    layer.length > 0
      ? layer.reduce((s, n) => s + (isHorizontal ? n.h : n.w), 0) + (layer.length - 1) * NODE_GAP
      : 0
  );
  const maxCross = Math.max(...layerCrossSize, 120);

  let primaryCursor = PAD + (subgraphs.length > 0 ? 18 : 0);
  for (let r = 0; r < layers.length; r++) {
    const layer = layers[r];
    const crossStart = PAD + (maxCross - layerCrossSize[r]) / 2;
    let crossCursor = crossStart;
    for (const node of layer) {
      if (isHorizontal) {
        node.x = primaryCursor + (rankPrimarySize[r] - node.w) / 2;
        node.y = crossCursor;
        crossCursor += node.h + NODE_GAP;
      } else {
        node.x = crossCursor;
        node.y = primaryCursor + (rankPrimarySize[r] - node.h) / 2;
        crossCursor += node.w + NODE_GAP;
      }
    }
    primaryCursor += rankPrimarySize[r] + RANK_GAP;
  }

  const totalW = (isHorizontal ? primaryCursor - RANK_GAP + PAD : maxCross + PAD * 2) + (subgraphs.length > 0 ? 20 : 0);
  const totalH = (isHorizontal ? maxCross + PAD * 2 : primaryCursor - RANK_GAP + PAD) + (subgraphs.length > 0 ? 20 : 0);

  // Render subgraphs first (background boxes)
  let body = '';
  for (const sg of subgraphs) {
    const members = sg.nodeIds.map((id) => nodeMap.get(id)).filter((n): n is FlowNode => Boolean(n));
    if (members.length === 0) continue;
    const minX = Math.min(...members.map((n) => n.x)) - 16;
    const minY = Math.min(...members.map((n) => n.y)) - 30;
    const maxX = Math.max(...members.map((n) => n.x + n.w)) + 16;
    const maxY = Math.max(...members.map((n) => n.y + n.h)) + 16;
    body += `<g class="mermaid-subgraph">`;
    body += `<rect x="${minX.toFixed(1)}" y="${minY.toFixed(1)}" width="${(maxX - minX).toFixed(1)}" height="${(maxY - minY).toFixed(1)}" rx="10" fill="${theme.subgraphBg}" stroke="${theme.subgraphBorder}" stroke-width="1.4" stroke-dasharray="5 3" />`;
    body += `<text x="${(minX + 12).toFixed(1)}" y="${(minY + 19).toFixed(1)}" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11.5" font-weight="600">${escXml(sg.title)}</text>`;
    body += `</g>`;
  }

  // Render edges
  const arrowId = `arr-${uid}`;
  const arrowStartId = `arrs-${uid}`;
  const circleId = `circ-${uid}`;
  const crossId = `cross-${uid}`;
  const defs =
    `<marker id="${arrowId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${theme.edge}" /></marker>` +
    `<marker id="${arrowStartId}" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 9 1.5 L 1 5 L 9 8.5 z" fill="${theme.edge}" /></marker>` +
    `<marker id="${circleId}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6"><circle cx="5" cy="5" r="3.2" fill="${theme.edge}" /></marker>` +
    `<marker id="${crossId}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7"><path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="${theme.edge}" stroke-width="1.8" /></marker>`;

  for (const e of edges) {
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    if (!a || !b) continue;

    const dash = e.style === 'dotted' ? ' stroke-dasharray="5 4"' : '';
    const strokeW = e.style === 'thick' ? '2.8' : '1.65';
    const mEnd =
      e.arrowEnd === 'arrow'
        ? ` marker-end="url(#${arrowId})"`
        : e.arrowEnd === 'circle'
          ? ` marker-end="url(#${circleId})"`
          : e.arrowEnd === 'cross'
            ? ` marker-end="url(#${crossId})"`
            : '';
    const mStart = e.arrowStart === 'arrow' ? ` marker-start="url(#${arrowStartId})"` : '';

    let pathD = '';
    let labelX = 0;
    let labelY = 0;

    if (a.id === b.id) {
      // Self loop
      const sx = a.x + a.w;
      const sy = a.y + a.h * 0.35;
      const ex = a.x + a.w;
      const ey = a.y + a.h * 0.72;
      pathD = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${(sx + 34).toFixed(1)} ${(sy - 16).toFixed(1)}, ${(ex + 34).toFixed(1)} ${(ey + 16).toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
      labelX = sx + 28;
      labelY = (sy + ey) / 2;
    } else if (isHorizontal) {
      const forward = b.x >= a.x;
      const sx = forward ? a.x + a.w : a.x;
      const sy = a.y + a.h / 2;
      const ex = forward ? b.x : b.x + b.w;
      const ey = b.y + b.h / 2;
      if (forward || Math.abs(sy - ey) > 10) {
        const mx = (sx + ex) / 2;
        pathD = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${mx.toFixed(1)} ${sy.toFixed(1)}, ${mx.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        labelX = mx;
        labelY = (sy + ey) / 2;
      } else {
        const arcY = Math.min(a.y, b.y) - 26;
        pathD = `M ${(a.x + a.w / 2).toFixed(1)} ${a.y.toFixed(1)} Q ${((a.x + b.x + b.w) / 2).toFixed(1)} ${arcY.toFixed(1)}, ${(b.x + b.w / 2).toFixed(1)} ${b.y.toFixed(1)}`;
        labelX = (a.x + b.x + b.w) / 2;
        labelY = arcY + 8;
      }
    } else {
      const downward = b.y >= a.y;
      const sx = a.x + a.w / 2;
      const sy = downward ? a.y + a.h : a.y;
      const ex = b.x + b.w / 2;
      const ey = downward ? b.y : b.y + b.h;
      if (downward || Math.abs(sx - ex) > 14) {
        const my = (sy + ey) / 2;
        pathD = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
        labelX = (sx + ex) / 2;
        labelY = my;
      } else {
        const arcX = Math.max(a.x + a.w, b.x + b.w) + 32;
        pathD = `M ${(a.x + a.w).toFixed(1)} ${(a.y + a.h / 2).toFixed(1)} Q ${arcX.toFixed(1)} ${((a.y + b.y + b.h) / 2).toFixed(1)}, ${(b.x + b.w).toFixed(1)} ${(b.y + b.h / 2).toFixed(1)}`;
        labelX = arcX - 4;
        labelY = (a.y + b.y + b.h) / 2;
      }
    }

    body += `<path d="${pathD}" fill="none" stroke="${theme.edge}" stroke-width="${strokeW}"${dash}${mStart}${mEnd} />`;
    if (e.label) {
      const lw = estimateTextWidth(e.label, 11.5) + 14;
      const lh = 20;
      body += `<rect x="${(labelX - lw / 2).toFixed(1)}" y="${(labelY - lh / 2).toFixed(1)}" width="${lw.toFixed(1)}" height="${lh}" rx="5" fill="${theme.edgeLabelBg}" stroke="${theme.gridLine}" stroke-width="1" />`;
      body += `<text x="${labelX.toFixed(1)}" y="${(labelY + 4).toFixed(1)}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11.5">${escXml(e.label)}</text>`;
    }
  }

  // Render nodes on top of edges
  for (const id of nodeOrder) {
    body += renderFlowNodeSvg(nodeMap.get(id)!, theme);
  }

  return {
    svg: buildSvgShell(totalW, totalH, defs, body, 'flowchart'),
    diagramType: 'flowchart',
    isFallback: false,
  };
}

// ============================================================================
// 2. Sequence Diagram Renderer
// ============================================================================

interface SeqParticipant {
  id: string;
  label: string;
  isActor: boolean;
}

type SeqEvent =
  | { kind: 'message'; from: string; to: string; text: string; dashed: boolean; openArrow: boolean; cross: boolean }
  | { kind: 'note'; placement: 'left' | 'right' | 'over'; targets: string[]; text: string }
  | { kind: 'blockStart'; keyword: string; label: string }
  | { kind: 'blockDivider'; keyword: string; label: string }
  | { kind: 'blockEnd' };

function renderSequenceDiagram(lines: string[], theme: ThemePalette, uid: string): MermaidRenderResult | null {
  const participants: SeqParticipant[] = [];
  const pMap = new Map<string, SeqParticipant>();
  const events: SeqEvent[] = [];

  const ensureParticipant = (id: string, label?: string, isActor = false) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    let p = pMap.get(cleanId);
    if (!p) {
      p = { id: cleanId, label: label ?? cleanId, isActor };
      pMap.set(cleanId, p);
      participants.push(p);
    } else {
      if (label) p.label = label;
      if (isActor) p.isActor = true;
    }
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^autonumber$/i.test(line) || /^activate\s+/i.test(line) || /^deactivate\s+/i.test(line)) {
      continue;
    }
    const pMatch = /^(participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(line);
    if (pMatch) {
      ensureParticipant(pMatch[2], pMatch[3]?.trim(), pMatch[1].toLowerCase() === 'actor');
      continue;
    }
    const noteMatch = /^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line);
    if (noteMatch) {
      const placementRaw = noteMatch[1].toLowerCase();
      const placement: 'left' | 'right' | 'over' =
        placementRaw === 'left of' ? 'left' : placementRaw === 'right of' ? 'right' : 'over';
      const targets = noteMatch[2].split(',').map((t) => t.trim()).filter(Boolean);
      targets.forEach((t) => ensureParticipant(t));
      events.push({ kind: 'note', placement, targets, text: noteMatch[3].trim() });
      continue;
    }
    const blockStart = /^(loop|alt|opt|par|critical|break|rect)\b(.*)$/i.exec(line);
    if (blockStart) {
      events.push({ kind: 'blockStart', keyword: blockStart[1].toLowerCase(), label: blockStart[2].trim() });
      continue;
    }
    const blockDiv = /^(else|and|option)\b(.*)$/i.exec(line);
    if (blockDiv) {
      events.push({ kind: 'blockDivider', keyword: blockDiv[1].toLowerCase(), label: blockDiv[2].trim() });
      continue;
    }
    if (/^end$/i.test(line)) {
      events.push({ kind: 'blockEnd' });
      continue;
    }
    const msgMatch = /^([^-\s]+?)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([^:\s]+?)\s*:\s*(.*)$/.exec(line);
    if (msgMatch) {
      const from = msgMatch[1].trim();
      const arrow = msgMatch[2];
      const to = msgMatch[3].trim();
      const text = msgMatch[4].trim();
      ensureParticipant(from);
      ensureParticipant(to);
      events.push({
        kind: 'message',
        from,
        to,
        text,
        dashed: arrow.startsWith('--'),
        openArrow: arrow.endsWith(')'),
        cross: arrow.endsWith('x'),
      });
    }
  }

  if (participants.length === 0) return null;

  const colSpacing = 170;
  const padX = 88;
  const headerTop = 22;
  const headerH = 44;
  const xById = new Map<string, number>();
  participants.forEach((p, idx) => {
    xById.set(p.id, padX + idx * colSpacing);
  });

  const totalW = Math.max(320, padX * 2 + (participants.length - 1) * colSpacing);

  let curY = headerTop + headerH + 26;
  const blockStack: Array<{ keyword: string; label: string; startY: number; depth: number }> = [];
  let blockBgSvg = '';
  let contentSvg = '';

  const arrowId = `sarr-${uid}`;
  const crossId = `scross-${uid}`;
  const defs =
    `<marker id="${arrowId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${theme.edge}" /></marker>` +
    `<marker id="${crossId}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7"><path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="${theme.edge}" stroke-width="1.8" /></marker>`;

  for (const ev of events) {
    if (ev.kind === 'blockStart') {
      blockStack.push({ keyword: ev.keyword, label: ev.label, startY: curY, depth: blockStack.length });
      curY += 28;
    } else if (ev.kind === 'blockDivider') {
      const top = blockStack[blockStack.length - 1];
      if (top) {
        const inset = 16 + top.depth * 10;
        blockBgSvg += `<line x1="${inset}" y1="${curY}" x2="${totalW - inset}" y2="${curY}" stroke="${theme.blockBorder}" stroke-width="1.2" stroke-dasharray="4 3" />`;
        if (ev.label) {
          blockBgSvg += `<text x="${inset + 10}" y="${curY + 15}" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11" font-style="italic">[${escXml(ev.keyword)}: ${escXml(ev.label)}]</text>`;
        }
        curY += 24;
      }
    } else if (ev.kind === 'blockEnd') {
      const popped = blockStack.pop();
      if (popped) {
        const inset = 16 + popped.depth * 10;
        const bh = Math.max(36, curY - popped.startY + 8);
        const bw = totalW - inset * 2;
        const tagW = Math.max(46, estimateTextWidth(popped.keyword.toUpperCase(), 10.5) + 18);
        blockBgSvg += `<rect x="${inset}" y="${popped.startY}" width="${bw}" height="${bh}" rx="6" fill="${theme.blockBg}" stroke="${theme.blockBorder}" stroke-width="1.3" />`;
        blockBgSvg += `<path d="M ${inset} ${popped.startY} H ${inset + tagW} L ${inset + tagW - 6} ${popped.startY + 19} H ${inset} Z" fill="${theme.nodeBorder}" />`;
        blockBgSvg += `<text x="${inset + tagW / 2 - 2}" y="${popped.startY + 13}" text-anchor="middle" fill="#ffffff" font-family="${escXml(FONT_SANS)}" font-size="10" font-weight="700">${escXml(popped.keyword.toUpperCase())}</text>`;
        if (popped.label) {
          blockBgSvg += `<text x="${inset + tagW + 8}" y="${popped.startY + 13.5}" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="11.5" font-weight="500">[${escXml(popped.label)}]</text>`;
        }
        curY += 16;
      }
    } else if (ev.kind === 'note') {
      const noteLines = wrapTextLines(ev.text, 24);
      const noteW = Math.max(106, Math.max(...noteLines.map((l) => estimateTextWidth(l, 11.5))) + 20);
      const noteH = Math.max(30, noteLines.length * 16 + 14);
      const firstX = xById.get(ev.targets[0]) ?? padX;
      const lastX = xById.get(ev.targets[ev.targets.length - 1]) ?? firstX;
      let nx = (firstX + lastX) / 2 - noteW / 2;
      if (ev.placement === 'left') nx = firstX - noteW - 14;
      else if (ev.placement === 'right') nx = firstX + 14;
      nx = Math.max(10, Math.min(totalW - noteW - 10, nx));
      contentSvg += `<rect x="${nx.toFixed(1)}" y="${curY.toFixed(1)}" width="${noteW.toFixed(1)}" height="${noteH.toFixed(1)}" rx="5" fill="${theme.noteBg}" stroke="${theme.noteBorder}" stroke-width="1.3" />`;
      contentSvg += renderMultilineText(noteLines, nx + noteW / 2, curY + noteH / 2, 11.5, theme.noteText);
      curY += noteH + 16;
    } else if (ev.kind === 'message') {
      const fx = xById.get(ev.from) ?? padX;
      const tx = xById.get(ev.to) ?? padX;
      const dash = ev.dashed ? ' stroke-dasharray="6 4"' : '';
      const marker = ev.cross ? ` marker-end="url(#${crossId})"` : ` marker-end="url(#${arrowId})"`;
      if (ev.from === ev.to) {
        const loopW = 46;
        const loopH = 26;
        contentSvg += `<path d="M ${fx} ${curY + 8} H ${fx + loopW} V ${curY + 8 + loopH} H ${fx + 4}" fill="none" stroke="${theme.edge}" stroke-width="1.6"${dash}${marker} />`;
        contentSvg += `<text x="${fx + loopW + 6}" y="${curY + 24}" text-anchor="start" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12">${escXml(ev.text)}</text>`;
        curY += loopH + 26;
      } else {
        const midX = (fx + tx) / 2;
        contentSvg += `<text x="${midX.toFixed(1)}" y="${(curY + 4).toFixed(1)}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12">${escXml(ev.text)}</text>`;
        const yLine = curY + 13;
        contentSvg += `<line x1="${fx.toFixed(1)}" y1="${yLine.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${yLine.toFixed(1)}" stroke="${theme.edge}" stroke-width="1.6"${dash}${marker} />`;
        curY += 38;
      }
    }
  }

  const footerTop = curY + 8;
  const totalH = footerTop + headerH + 20;

  let body = '';
  // Lifelines behind everything
  for (const p of participants) {
    const cx = xById.get(p.id)!;
    body += `<line x1="${cx}" y1="${headerTop + headerH}" x2="${cx}" y2="${footerTop}" stroke="${theme.gridLine}" stroke-width="1.5" stroke-dasharray="5 5" />`;
  }

  body += blockBgSvg;
  body += contentSvg;

  // Draw participant boxes top & bottom
  const drawParticipantBox = (p: SeqParticipant, topY: number) => {
    const cx = xById.get(p.id)!;
    const bw = Math.max(94, estimateTextWidth(p.label, 12.5) + 28);
    if (p.isActor) {
      const headY = topY + 9;
      return (
        `<g>` +
        `<circle cx="${cx}" cy="${headY}" r="6" fill="${theme.nodeBg}" stroke="${theme.nodeBorder}" stroke-width="1.7" />` +
        `<path d="M ${cx} ${headY + 6} V ${headY + 18} M ${cx - 8} ${headY + 11} H ${cx + 8} M ${cx} ${headY + 18} L ${cx - 6} ${headY + 26} M ${cx} ${headY + 18} L ${cx + 6} ${headY + 26}" stroke="${theme.nodeBorder}" stroke-width="1.7" fill="none" />` +
        `<text x="${cx}" y="${topY + 42}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12" font-weight="600">${escXml(p.label)}</text>` +
        `</g>`
      );
    }
    return (
      `<g>` +
      `<rect x="${(cx - bw / 2).toFixed(1)}" y="${topY}" width="${bw.toFixed(1)}" height="${headerH - 6}" rx="7" fill="${theme.nodeBg}" stroke="${theme.nodeBorder}" stroke-width="1.8" />` +
      `<text x="${cx}" y="${topY + 23}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12.5" font-weight="600">${escXml(p.label)}</text>` +
      `</g>`
    );
  };

  for (const p of participants) {
    body += drawParticipantBox(p, headerTop);
    body += drawParticipantBox(p, footerTop);
  }

  return {
    svg: buildSvgShell(totalW, totalH, defs, body, 'sequence'),
    diagramType: 'sequenceDiagram',
    isFallback: false,
  };
}

// ============================================================================
// 3. State Diagram Renderer (delegates cleanly via state graph layout)
// ============================================================================

function renderStateDiagram(lines: string[], theme: ThemePalette, uid: string): MermaidRenderResult | null {
  interface StNode {
    id: string;
    label: string;
    kind: 'normal' | 'start' | 'end';
    rank: number;
    x: number;
    y: number;
    w: number;
    h: number;
  }
  interface StEdge {
    from: string;
    to: string;
    label?: string;
  }

  const nodes = new Map<string, StNode>();
  const order: string[] = [];
  const edges: StEdge[] = [];
  let startCount = 0;
  let endCount = 0;

  const ensureState = (id: string, kind: StNode['kind'] = 'normal', label?: string): StNode => {
    let n = nodes.get(id);
    if (!n) {
      n = { id, label: label ?? id, kind, rank: 0, x: 0, y: 0, w: 100, h: 40 };
      nodes.set(id, n);
      order.push(id);
    } else if (label) {
      n.label = label;
    }
    return n;
  };

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line === '{' || line === '}' || /^direction\s+/i.test(line) || /^note\s+/i.test(line)) continue;

    const aliasMatch = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(line);
    if (aliasMatch) {
      ensureState(aliasMatch[2], 'normal', aliasMatch[1]);
      continue;
    }
    const transMatch = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(line);
    if (transMatch) {
      let fromId = transMatch[1];
      let toId = transMatch[2];
      if (fromId === '[*]') {
        fromId = `__start_${++startCount}`;
        ensureState(fromId, 'start', '');
      } else {
        ensureState(fromId, 'normal');
      }
      if (toId === '[*]') {
        toId = `__end_${++endCount}`;
        ensureState(toId, 'end', '');
      } else {
        ensureState(toId, 'normal');
      }
      edges.push({ from: fromId, to: toId, label: transMatch[3]?.trim() });
      continue;
    }
    const descMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(line);
    if (descMatch) {
      const existing = ensureState(descMatch[1], 'normal');
      existing.label = `${descMatch[1]}\n${descMatch[2].trim()}`;
    }
  }

  if (order.length === 0) return null;

  for (const id of order) {
    const n = nodes.get(id)!;
    if (n.kind === 'start' || n.kind === 'end') {
      n.w = 24;
      n.h = 24;
    } else {
      const ls = wrapTextLines(n.label, 24);
      n.w = Math.max(92, Math.max(...ls.map((l) => estimateTextWidth(l, 13))) + 28);
      n.h = Math.max(40, ls.length * 18 + 20);
    }
  }

  // Assign ranks
  for (let pass = 0; pass < order.length; pass++) {
    let changed = false;
    for (const e of edges) {
      if (e.from === e.to) continue;
      const u = nodes.get(e.from)!;
      const v = nodes.get(e.to)!;
      if (v.rank < u.rank + 1 && v.rank < order.length) {
        v.rank = u.rank + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }

  const maxRank = Math.max(...order.map((id) => nodes.get(id)!.rank), 0);
  const layers: StNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of order) layers[nodes.get(id)!.rank].push(nodes.get(id)!);

  const PAD = 34;
  const GAP_X = 36;
  const GAP_Y = 54;
  const layerW = layers.map((l) => l.reduce((s, n) => s + n.w, 0) + Math.max(0, l.length - 1) * GAP_X);
  const maxW = Math.max(...layerW, 180);
  let curY = PAD;
  for (let r = 0; r < layers.length; r++) {
    const l = layers[r];
    const rowH = Math.max(...l.map((n) => n.h), 24);
    let curX = PAD + (maxW - layerW[r]) / 2;
    for (const n of l) {
      n.x = curX;
      n.y = curY + (rowH - n.h) / 2;
      curX += n.w + GAP_X;
    }
    curY += rowH + GAP_Y;
  }

  const totalW = maxW + PAD * 2;
  const totalH = curY - GAP_Y + PAD;
  const arrowId = `starr-${uid}`;
  const defs = `<marker id="${arrowId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${theme.edge}" /></marker>`;

  let body = '';
  for (const e of edges) {
    const a = nodes.get(e.from)!;
    const b = nodes.get(e.to)!;
    const down = b.y >= a.y;
    const sx = a.x + a.w / 2;
    const sy = down ? a.y + a.h : a.y;
    const ex = b.x + b.w / 2;
    const ey = down ? b.y : b.y + b.h;
    const my = (sy + ey) / 2;
    const d =
      a.id === b.id
        ? `M ${a.x + a.w} ${a.y + a.h * 0.35} C ${a.x + a.w + 34} ${a.y - 8}, ${a.x + a.w + 34} ${a.y + a.h + 8}, ${a.x + a.w} ${a.y + a.h * 0.72}`
        : `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
    body += `<path d="${d}" fill="none" stroke="${theme.edge}" stroke-width="1.65" marker-end="url(#${arrowId})" />`;
    if (e.label) {
      const lx = a.id === b.id ? a.x + a.w + 30 : (sx + ex) / 2;
      const ly = a.id === b.id ? a.y + a.h / 2 : my;
      const lw = estimateTextWidth(e.label, 11.5) + 12;
      body += `<rect x="${(lx - lw / 2).toFixed(1)}" y="${(ly - 10).toFixed(1)}" width="${lw.toFixed(1)}" height="20" rx="5" fill="${theme.edgeLabelBg}" stroke="${theme.gridLine}" />`;
      body += `<text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11.5">${escXml(e.label)}</text>`;
    }
  }

  for (const id of order) {
    const n = nodes.get(id)!;
    const cx = n.x + n.w / 2;
    const cy = n.y + n.h / 2;
    if (n.kind === 'start') {
      body += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="9" fill="${theme.nodeBorder}" />`;
    } else if (n.kind === 'end') {
      body += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10.5" fill="none" stroke="${theme.nodeBorder}" stroke-width="2" />`;
      body += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="${theme.nodeBorder}" />`;
    } else {
      body += `<rect x="${n.x.toFixed(1)}" y="${n.y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="10" fill="${theme.nodeBg}" stroke="${theme.nodeBorder}" stroke-width="1.8" />`;
      body += renderMultilineText(wrapTextLines(n.label, 24), cx, cy, 12.5, theme.nodeText, { fontWeight: 500 });
    }
  }

  return {
    svg: buildSvgShell(totalW, totalH, defs, body, 'state'),
    diagramType: 'stateDiagram',
    isFallback: false,
  };
}

// ============================================================================
// 4. Class Diagram Renderer
// ============================================================================

function renderClassDiagram(lines: string[], theme: ThemePalette, uid: string): MermaidRenderResult | null {
  interface ClassBox {
    name: string;
    stereotype?: string;
    attrs: string[];
    methods: string[];
    x: number;
    y: number;
    w: number;
    h: number;
  }
  interface ClassRel {
    from: string;
    to: string;
    op: string;
    label?: string;
  }

  const classes = new Map<string, ClassBox>();
  const order: string[] = [];
  const rels: ClassRel[] = [];

  const ensureClass = (name: string): ClassBox => {
    let c = classes.get(name);
    if (!c) {
      c = { name, attrs: [], methods: [], x: 0, y: 0, w: 140, h: 60 };
      classes.set(name, c);
      order.push(name);
    }
    return c;
  };

  let activeClass: ClassBox | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^direction\s+/i.test(line)) continue;
    if (activeClass) {
      if (line === '}') {
        activeClass = null;
        continue;
      }
      if (/^<<.+>>$/.test(line)) {
        activeClass.stereotype = line;
      } else if (line.includes('(')) {
        activeClass.methods.push(line);
      } else {
        activeClass.attrs.push(line);
      }
      continue;
    }

    const classBlock = /^class\s+([A-Za-z0-9_]+)(?:\s*~[^~]+~)?\s*\{\s*$/.exec(line);
    if (classBlock) {
      activeClass = ensureClass(classBlock[1]);
      continue;
    }
    const classSingle = /^class\s+([A-Za-z0-9_]+)$/.exec(line);
    if (classSingle) {
      ensureClass(classSingle[1]);
      continue;
    }
    const relMatch =
      /^([A-Za-z0-9_]+)(?:\s+"[^"]*")?\s*(<\|--|--\|>|\*--|--\*|o--|--o|<\|\.\.|\.\.\|>|\.\.>|<\.\.|-->|<--|--|\.\.)\s*(?:"[^"]*"\s+)?([A-Za-z0-9_]+)(?:\s*:\s*(.+))?$/.exec(
        line
      );
    if (relMatch) {
      ensureClass(relMatch[1]);
      ensureClass(relMatch[3]);
      rels.push({ from: relMatch[1], to: relMatch[3], op: relMatch[2], label: relMatch[4]?.trim() });
      continue;
    }
    const memberLine = /^([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(line);
    if (memberLine) {
      const c = ensureClass(memberLine[1]);
      const m = memberLine[2].trim();
      if (/^<<.+>>$/.test(m)) c.stereotype = m;
      else if (m.includes('(')) c.methods.push(m);
      else c.attrs.push(m);
    }
  }

  if (order.length === 0) return null;

  for (const name of order) {
    const c = classes.get(name)!;
    const widths = [
      estimateTextWidth(c.name, 13.5) + 30,
      ...(c.stereotype ? [estimateTextWidth(c.stereotype, 11) + 24] : []),
      ...c.attrs.map((a) => estimateTextWidth(a, 11.5) + 24),
      ...c.methods.map((m) => estimateTextWidth(m, 11.5) + 24),
    ];
    c.w = Math.max(136, ...widths);
    const headerH = c.stereotype ? 44 : 30;
    const attrH = c.attrs.length > 0 ? c.attrs.length * 17 + 12 : 10;
    const methH = c.methods.length > 0 ? c.methods.length * 17 + 12 : 10;
    c.h = headerH + attrH + methH;
  }

  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(order.length))));
  const PAD = 32;
  const GAP_X = 56;
  const GAP_Y = 58;
  const colWidths: number[] = Array(cols).fill(0);
  const rows = Math.ceil(order.length / cols);
  const rowHeights: number[] = Array(rows).fill(0);

  order.forEach((name, idx) => {
    const c = classes.get(name)!;
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    colWidths[col] = Math.max(colWidths[col], c.w);
    rowHeights[row] = Math.max(rowHeights[row], c.h);
  });

  order.forEach((name, idx) => {
    const c = classes.get(name)!;
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = PAD + colWidths.slice(0, col).reduce((s, w) => s + w + GAP_X, 0) + (colWidths[col] - c.w) / 2;
    const y = PAD + rowHeights.slice(0, row).reduce((s, h) => s + h + GAP_Y, 0);
    c.x = x;
    c.y = y;
  });

  const totalW = PAD * 2 + colWidths.reduce((s, w) => s + w, 0) + Math.max(0, cols - 1) * GAP_X;
  const totalH = PAD * 2 + rowHeights.reduce((s, h) => s + h, 0) + Math.max(0, rows - 1) * GAP_Y;

  const inhId = `cinh-${uid}`;
  const arrId = `carr-${uid}`;
  const defs =
    `<marker id="${inhId}" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M 1 1 L 10 6 L 1 11 Z" fill="${theme.nodeBg}" stroke="${theme.edge}" stroke-width="1.5" /></marker>` +
    `<marker id="${arrId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${theme.edge}" /></marker>`;

  let body = '';
  for (const r of rels) {
    const a = classes.get(r.from);
    const b = classes.get(r.to);
    if (!a || !b) continue;
    const ax = a.x + a.w / 2;
    const ay = a.y + a.h / 2;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const dashed = r.op.includes('..') ? ' stroke-dasharray="5 4"' : '';
    const mEnd = r.op.endsWith('|>') ? ` marker-end="url(#${inhId})"` : r.op.endsWith('>') ? ` marker-end="url(#${arrId})"` : '';
    const mStart = r.op.startsWith('<|') ? ` marker-start="url(#${inhId})"` : r.op.startsWith('<') ? ` marker-start="url(#${arrId})"` : '';
    body += `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="${theme.edge}" stroke-width="1.55"${dashed}${mStart}${mEnd} />`;
    if (r.label) {
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const lw = estimateTextWidth(r.label, 11) + 12;
      body += `<rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 9).toFixed(1)}" width="${lw.toFixed(1)}" height="18" rx="4" fill="${theme.edgeLabelBg}" stroke="${theme.gridLine}" />`;
      body += `<text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11">${escXml(r.label)}</text>`;
    }
  }

  for (const name of order) {
    const c = classes.get(name)!;
    const headerH = c.stereotype ? 44 : 30;
    const attrH = c.attrs.length > 0 ? c.attrs.length * 17 + 12 : 10;
    body += `<g>`;
    body += `<rect x="${c.x.toFixed(1)}" y="${c.y.toFixed(1)}" width="${c.w.toFixed(1)}" height="${c.h.toFixed(1)}" rx="7" fill="${theme.nodeBg}" stroke="${theme.nodeBorder}" stroke-width="1.7" />`;
    body += `<rect x="${c.x.toFixed(1)}" y="${c.y.toFixed(1)}" width="${c.w.toFixed(1)}" height="${headerH}" rx="7" fill="${theme.nodeBgAlt}" stroke="${theme.nodeBorder}" stroke-width="1.4" />`;
    if (c.stereotype) {
      body += `<text x="${(c.x + c.w / 2).toFixed(1)}" y="${(c.y + 16).toFixed(1)}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="10.5" font-style="italic">${escXml(c.stereotype)}</text>`;
      body += `<text x="${(c.x + c.w / 2).toFixed(1)}" y="${(c.y + 34).toFixed(1)}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="13" font-weight="700">${escXml(c.name)}</text>`;
    } else {
      body += `<text x="${(c.x + c.w / 2).toFixed(1)}" y="${(c.y + 20).toFixed(1)}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="13" font-weight="700">${escXml(c.name)}</text>`;
    }
    const yAttrStart = c.y + headerH;
    c.attrs.forEach((a, idx) => {
      body += `<text x="${(c.x + 11).toFixed(1)}" y="${(yAttrStart + 16 + idx * 17).toFixed(1)}" fill="${theme.nodeText}" font-family="${escXml(FONT_MONO)}" font-size="11">${escXml(a)}</text>`;
    });
    const yMethDiv = yAttrStart + attrH;
    body += `<line x1="${c.x.toFixed(1)}" y1="${yMethDiv.toFixed(1)}" x2="${(c.x + c.w).toFixed(1)}" y2="${yMethDiv.toFixed(1)}" stroke="${theme.gridLine}" stroke-width="1" />`;
    c.methods.forEach((m, idx) => {
      body += `<text x="${(c.x + 11).toFixed(1)}" y="${(yMethDiv + 16 + idx * 17).toFixed(1)}" fill="${theme.nodeText}" font-family="${escXml(FONT_MONO)}" font-size="11">${escXml(m)}</text>`;
    });
    body += `</g>`;
  }

  return {
    svg: buildSvgShell(totalW, totalH, defs, body, 'class'),
    diagramType: 'classDiagram',
    isFallback: false,
  };
}

// ============================================================================
// 5. ER Diagram Renderer
// ============================================================================

function renderERDiagram(lines: string[], theme: ThemePalette, _uid: string): MermaidRenderResult | null {
  interface EREntity {
    name: string;
    fields: Array<{ type: string; name: string; key?: string }>;
    x: number;
    y: number;
    w: number;
    h: number;
  }
  interface ERRel {
    left: string;
    right: string;
    cardLeft: string;
    cardRight: string;
    dashed: boolean;
    label: string;
  }

  const entities = new Map<string, EREntity>();
  const order: string[] = [];
  const rels: ERRel[] = [];

  const ensureEntity = (name: string): EREntity => {
    let e = entities.get(name);
    if (!e) {
      e = { name, fields: [], x: 0, y: 0, w: 140, h: 42 };
      entities.set(name, e);
      order.push(name);
    }
    return e;
  };

  let activeEntity: EREntity | null = null;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (activeEntity) {
      if (line === '}') {
        activeEntity = null;
        continue;
      }
      const fieldMatch = /^([^\s]+)\s+([^\s]+)(?:\s+(PK|FK|UK))?/.exec(line);
      if (fieldMatch) {
        activeEntity.fields.push({ type: fieldMatch[1], name: fieldMatch[2], key: fieldMatch[3] });
      }
      continue;
    }
    const blockStart = /^([A-Za-z0-9_-]+)\s*\{\s*$/.exec(line);
    if (blockStart) {
      activeEntity = ensureEntity(blockStart[1]);
      continue;
    }
    const relMatch =
      /^([A-Za-z0-9_-]+)\s+([|o}][|o{])(--|\.\.)([|o{][|o}])\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(line);
    if (relMatch) {
      ensureEntity(relMatch[1]);
      ensureEntity(relMatch[5]);
      rels.push({
        left: relMatch[1],
        cardLeft: relMatch[2],
        dashed: relMatch[3] === '..',
        cardRight: relMatch[4],
        right: relMatch[5],
        label: stripQuotes(relMatch[6]),
      });
    }
  }

  if (order.length === 0) return null;

  for (const name of order) {
    const e = entities.get(name)!;
    const widths = [
      estimateTextWidth(e.name, 13) + 32,
      ...e.fields.map((f) => estimateTextWidth(`${f.type}  ${f.name}  ${f.key ?? ''}`, 11.5) + 28),
    ];
    e.w = Math.max(132, ...widths);
    e.h = 32 + (e.fields.length > 0 ? e.fields.length * 19 + 10 : 8);
  }

  const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(order.length))));
  const rows = Math.ceil(order.length / cols);
  const PAD = 34;
  const GAP_X = 88;
  const GAP_Y = 66;
  const colW = Array(cols).fill(0) as number[];
  const rowH = Array(rows).fill(0) as number[];
  order.forEach((name, idx) => {
    const e = entities.get(name)!;
    colW[idx % cols] = Math.max(colW[idx % cols], e.w);
    rowH[Math.floor(idx / cols)] = Math.max(rowH[Math.floor(idx / cols)], e.h);
  });
  order.forEach((name, idx) => {
    const e = entities.get(name)!;
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    e.x = PAD + colW.slice(0, c).reduce((s, w) => s + w + GAP_X, 0) + (colW[c] - e.w) / 2;
    e.y = PAD + rowH.slice(0, r).reduce((s, h) => s + h + GAP_Y, 0);
  });

  const totalW = PAD * 2 + colW.reduce((s, w) => s + w, 0) + Math.max(0, cols - 1) * GAP_X;
  const totalH = PAD * 2 + rowH.reduce((s, h) => s + h, 0) + Math.max(0, rows - 1) * GAP_Y;

  let body = '';
  for (const r of rels) {
    const a = entities.get(r.left)!;
    const b = entities.get(r.right)!;
    const ax = a.x + a.w / 2;
    const ay = a.y + a.h / 2;
    const bx = b.x + b.w / 2;
    const by = b.y + b.h / 2;
    const dash = r.dashed ? ' stroke-dasharray="5 4"' : '';
    body += `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="${theme.edge}" stroke-width="1.6"${dash} />`;
    const mx = (ax + bx) / 2;
    const my = (ay + by) / 2;
    const tag = `${r.cardLeft} ${r.label} ${r.cardRight}`;
    const lw = estimateTextWidth(tag, 11) + 14;
    body += `<rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="${lw.toFixed(1)}" height="20" rx="5" fill="${theme.edgeLabelBg}" stroke="${theme.gridLine}" />`;
    body += `<text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11">${escXml(tag)}</text>`;
  }

  for (const name of order) {
    const e = entities.get(name)!;
    body += `<g>`;
    body += `<rect x="${e.x.toFixed(1)}" y="${e.y.toFixed(1)}" width="${e.w.toFixed(1)}" height="${e.h.toFixed(1)}" rx="7" fill="${theme.nodeBg}" stroke="${theme.nodeBorder}" stroke-width="1.7" />`;
    body += `<rect x="${e.x.toFixed(1)}" y="${e.y.toFixed(1)}" width="${e.w.toFixed(1)}" height="30" rx="7" fill="${theme.nodeBorder}" />`;
    body += `<text x="${(e.x + e.w / 2).toFixed(1)}" y="${(e.y + 19.5).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="${escXml(FONT_SANS)}" font-size="12.5" font-weight="700">${escXml(e.name)}</text>`;
    e.fields.forEach((f, idx) => {
      const fy = e.y + 46 + idx * 19;
      body += `<text x="${(e.x + 10).toFixed(1)}" y="${fy.toFixed(1)}" fill="${theme.mutedText}" font-family="${escXml(FONT_MONO)}" font-size="11">${escXml(f.type)}</text>`;
      body += `<text x="${(e.x + 10 + Math.max(46, estimateTextWidth(f.type, 11) + 12)).toFixed(1)}" y="${fy.toFixed(1)}" fill="${theme.nodeText}" font-family="${escXml(FONT_MONO)}" font-size="11" font-weight="600">${escXml(f.name)}</text>`;
      if (f.key) {
        body += `<text x="${(e.x + e.w - 10).toFixed(1)}" y="${fy.toFixed(1)}" text-anchor="end" fill="${theme.nodeBorder}" font-family="${escXml(FONT_SANS)}" font-size="10" font-weight="700">${escXml(f.key)}</text>`;
      }
    });
    body += `</g>`;
  }

  return {
    svg: buildSvgShell(totalW, totalH, '', body, 'er'),
    diagramType: 'erDiagram',
    isFallback: false,
  };
}

// ============================================================================
// 6. Pie Chart Renderer
// ============================================================================

function renderPieChart(lines: string[], theme: ThemePalette): MermaidRenderResult | null {
  let title = '';
  const showData = /\bshowData\b/i.test(lines[0]);
  const headerTitle = /title\s+(.+)$/i.exec(lines[0]);
  if (headerTitle) title = headerTitle[1].trim();

  const items: Array<{ label: string; value: number }> = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    const tm = /^title\s+(.+)$/i.exec(line);
    if (tm) {
      title = tm[1].trim();
      continue;
    }
    const sm = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(line);
    if (sm) {
      const val = Number(sm[2]);
      if (Number.isFinite(val) && val > 0) {
        items.push({ label: sm[1], value: val });
      }
    }
  }

  if (items.length === 0) return null;
  const total = items.reduce((s, it) => s + it.value, 0);
  if (total <= 0) return null;

  const r = 92;
  const cx = 130;
  const titleOffset = title ? 34 : 12;
  const cy = titleOffset + r + 16;
  const legendX = cx + r + 42;
  const maxLabelW = Math.max(...items.map((it) => estimateTextWidth(it.label, 12.5)), 80);
  const totalW = Math.max(420, legendX + maxLabelW + 96);
  const totalH = Math.max(cy + r + 26, titleOffset + items.length * 26 + 40);

  let body = '';
  if (title) {
    body += `<text x="${(totalW / 2).toFixed(1)}" y="24" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="15" font-weight="700">${escXml(title)}</text>`;
  }

  let angle = -Math.PI / 2;
  items.forEach((item, idx) => {
    const frac = item.value / total;
    const sweep = frac * Math.PI * 2;
    const endAngle = angle + sweep;
    const color = theme.accents[idx % theme.accents.length];

    if (items.length === 1) {
      body += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="${theme.nodeBg}" stroke-width="2" />`;
    } else {
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(endAngle);
      const y2 = cy + r * Math.sin(endAngle);
      const largeArc = sweep > Math.PI ? 1 : 0;
      body += `<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="${theme.nodeBg}" stroke-width="2" />`;
    }

    if (frac >= 0.06) {
      const midAngle = angle + sweep / 2;
      const tx = cx + r * 0.62 * Math.cos(midAngle);
      const ty = cy + r * 0.62 * Math.sin(midAngle) + 4;
      body += `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="${escXml(FONT_SANS)}" font-size="11.5" font-weight="700">${Math.round(frac * 100)}%</text>`;
    }

    const ly = titleOffset + 28 + idx * 25;
    body += `<rect x="${legendX}" y="${ly - 10}" width="13" height="13" rx="3" fill="${color}" />`;
    const valueSuffix = showData ? ` (${item.value})` : ` · ${Math.round(frac * 100)}%`;
    body += `<text x="${legendX + 20}" y="${ly + 1}" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12.5">${escXml(item.label)}<tspan fill="${theme.mutedText}" font-size="11.5">${escXml(valueSuffix)}</tspan></text>`;

    angle = endAngle;
  });

  return {
    svg: buildSvgShell(totalW, totalH, '', body, 'pie'),
    diagramType: 'pie',
    isFallback: false,
  };
}

// ============================================================================
// 7. Gantt Chart Renderer
// ============================================================================

function parseDurationDays(token: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(d|w|h|m)$/i.exec(token.trim());
  if (!m) return null;
  const v = Number(m[1]);
  const u = m[2].toLowerCase();
  if (u === 'w') return v * 7;
  if (u === 'h') return Math.max(0.25, v / 24);
  if (u === 'm') return v * 30;
  return v;
}

function parseDateMs(token: string): number | null {
  const t = token.trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isNaN(ms) ? null : ms;
}

function renderGanttChart(lines: string[], theme: ThemePalette): MermaidRenderResult | null {
  interface GanttTask {
    section: string;
    label: string;
    id: string;
    status: 'normal' | 'done' | 'active' | 'crit' | 'milestone';
    startDay: number;
    endDay: number;
  }

  let title = '';
  let curSection = '';
  const tasks: GanttTask[] = [];
  const taskById = new Map<string, GanttTask>();
  let originMs: number | null = null;
  let lastEndDay = 0;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /^dateFormat\b/i.test(line) || /^axisFormat\b/i.test(line) || /^excludes\b/i.test(line)) {
      continue;
    }
    const tm = /^title\s+(.+)$/i.exec(line);
    if (tm) {
      title = tm[1].trim();
      continue;
    }
    const sm = /^section\s+(.+)$/i.exec(line);
    if (sm) {
      curSection = sm[1].trim();
      continue;
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const label = line.slice(0, colonIdx).trim();
    const parts = line
      .slice(colonIdx + 1)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);

    let status: GanttTask['status'] = 'normal';
    let id = `t_${tasks.length + 1}`;
    let startDay: number | null = null;
    let endDay: number | null = null;
    let durationDays: number | null = null;

    for (const p of parts) {
      const low = p.toLowerCase();
      if (low === 'done') {
        status = 'done';
      } else if (low === 'active') {
        status = 'active';
      } else if (low === 'crit') {
        status = 'crit';
      } else if (low === 'milestone') {
        status = 'milestone';
      } else if (low.startsWith('after ')) {
        const refId = p.slice(6).trim().split(/\s+/)[0];
        const ref = taskById.get(refId);
        startDay = ref ? ref.endDay : lastEndDay;
      } else {
        const dur = parseDurationDays(p);
        if (dur !== null) {
          durationDays = dur;
        } else {
          const dt = parseDateMs(p);
          if (dt !== null) {
            if (originMs === null) originMs = dt;
            const dayOffset = (dt - originMs) / 86_400_000;
            if (startDay === null) startDay = dayOffset;
            else endDay = dayOffset;
          } else if (/^[A-Za-z0-9_-]+$/.test(p)) {
            id = p;
          }
        }
      }
    }

    const sDay = startDay ?? lastEndDay;
    const eDay =
      endDay !== null
        ? Math.max(sDay + 0.5, endDay)
        : durationDays !== null
          ? sDay + Math.max(0.5, durationDays)
          : sDay + (status === 'milestone' ? 0.5 : 3);
    lastEndDay = Math.max(lastEndDay, eDay);

    const task: GanttTask = { section: curSection, label, id, status, startDay: sDay, endDay: eDay };
    tasks.push(task);
    taskById.set(id, task);
  }

  if (tasks.length === 0) return null;

  const minDay = Math.min(...tasks.map((t) => t.startDay), 0);
  const maxDay = Math.max(...tasks.map((t) => t.endDay), minDay + 1);
  const spanDays = Math.max(1, maxDay - minDay);

  const leftColW = Math.min(200, Math.max(125, ...tasks.map((t) => estimateTextWidth(t.label, 12) + 28)));
  const chartW = 420;
  const totalW = leftColW + chartW + 32;
  const topY = title ? 46 : 22;
  const rowH = 30;
  const totalH = topY + 28 + tasks.length * rowH + 22;

  let body = '';
  if (title) {
    body += `<text x="${(totalW / 2).toFixed(1)}" y="24" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="14.5" font-weight="700">${escXml(title)}</text>`;
  }

  // Timeline grid ticks
  const tickCount = 5;
  for (let t = 0; t <= tickCount; t++) {
    const frac = t / tickCount;
    const x = leftColW + frac * chartW;
    const dayVal = Math.round(minDay + frac * spanDays);
    let tickLabel = `Day ${dayVal}`;
    if (originMs !== null) {
      const d = new Date(originMs + dayVal * 86_400_000);
      tickLabel = d.toISOString().slice(5, 10);
    }
    body += `<line x1="${x.toFixed(1)}" y1="${topY + 18}" x2="${x.toFixed(1)}" y2="${totalH - 14}" stroke="${theme.gridLine}" stroke-width="1" />`;
    body += `<text x="${x.toFixed(1)}" y="${topY + 11}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="10.5">${escXml(tickLabel)}</text>`;
  }

  const sectionColors = new Map<string, string>();
  let secIdx = 0;
  tasks.forEach((task, idx) => {
    if (!sectionColors.has(task.section)) {
      sectionColors.set(task.section, theme.accents[secIdx++ % theme.accents.length]);
    }
    const y = topY + 24 + idx * rowH;
    if (idx % 2 === 1) {
      body += `<rect x="12" y="${y}" width="${totalW - 24}" height="${rowH}" rx="4" fill="${theme.blockBg}" />`;
    }
    body += `<text x="${leftColW - 10}" y="${y + 19}" text-anchor="end" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="11.5">${escXml(task.label)}</text>`;

    const x1 = leftColW + ((task.startDay - minDay) / spanDays) * chartW;
    const x2 = leftColW + ((task.endDay - minDay) / spanDays) * chartW;
    const bw = Math.max(8, x2 - x1);
    const barColor =
      task.status === 'crit'
        ? '#ef4444'
        : task.status === 'done'
          ? theme.mutedText
          : task.status === 'active'
            ? theme.accents[0]
            : sectionColors.get(task.section) ?? theme.accents[0];

    if (task.status === 'milestone') {
      const mx = x1;
      const my = y + rowH / 2;
      body += `<polygon points="${mx.toFixed(1)},${(my - 8).toFixed(1)} ${(mx + 8).toFixed(1)},${my.toFixed(1)} ${mx.toFixed(1)},${(my + 8).toFixed(1)} ${(mx - 8).toFixed(1)},${my.toFixed(1)}" fill="${barColor}" />`;
    } else {
      const opacity = task.status === 'done' ? '0.62' : '0.92';
      body += `<rect x="${x1.toFixed(1)}" y="${(y + 5).toFixed(1)}" width="${bw.toFixed(1)}" height="${rowH - 10}" rx="5" fill="${barColor}" opacity="${opacity}" />`;
    }
  });

  return {
    svg: buildSvgShell(totalW, totalH, '', body, 'gantt'),
    diagramType: 'gantt',
    isFallback: false,
  };
}

// ============================================================================
// 8. Mindmap Renderer
// ============================================================================

function renderMindmap(rawCode: string, theme: ThemePalette): MermaidRenderResult | null {
  interface MMNode {
    label: string;
    indent: number;
    children: MMNode[];
    branchColor: string;
    x: number;
    y: number;
    w: number;
    h: number;
    subtreeH: number;
  }

  const rawLines = rawCode
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0 && !l.trim().startsWith('%%'));

  const nodes: Array<{ indent: number; label: string }> = [];
  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (/^\s*::icon\(/.test(line)) continue;
    const indent = line.search(/\S/);
    let text = line.trim();
    text = text.replace(/^[A-Za-z0-9_-]*\(\((.+)\)\)$/, '$1');
    text = text.replace(/^[A-Za-z0-9_-]*\{\{(.+)\}\}$/, '$1');
    text = text.replace(/^[A-Za-z0-9_-]*\((.+)\)$/, '$1');
    text = text.replace(/^[A-Za-z0-9_-]*\[(.+)\]$/, '$1');
    nodes.push({ indent, label: stripQuotes(text) });
  }

  if (nodes.length === 0) return null;

  const makeNode = (label: string, indent: number): MMNode => ({
    label,
    indent,
    children: [],
    branchColor: theme.nodeBorder,
    x: 0,
    y: 0,
    w: Math.max(76, estimateTextWidth(label, 12.5) + 26),
    h: 34,
    subtreeH: 34,
  });

  const root = makeNode(nodes[0].label, nodes[0].indent);
  root.h = 42;
  root.w = Math.max(100, estimateTextWidth(root.label, 13.5) + 34);
  const stack: MMNode[] = [root];

  for (let i = 1; i < nodes.length; i++) {
    const cur = makeNode(nodes[i].label, nodes[i].indent);
    while (stack.length > 1 && stack[stack.length - 1].indent >= cur.indent) {
      stack.pop();
    }
    stack[stack.length - 1].children.push(cur);
    stack.push(cur);
  }

  // Assign branch colors
  root.children.forEach((child, idx) => {
    const col = theme.accents[idx % theme.accents.length];
    const paint = (n: MMNode) => {
      n.branchColor = col;
      n.children.forEach(paint);
    };
    paint(child);
  });

  const GAP_Y = 14;
  const GAP_X = 48;
  const measureSubtree = (n: MMNode): number => {
    if (n.children.length === 0) {
      n.subtreeH = n.h;
      return n.subtreeH;
    }
    const chSum = n.children.reduce((s, c) => s + measureSubtree(c), 0) + (n.children.length - 1) * GAP_Y;
    n.subtreeH = Math.max(n.h, chSum);
    return n.subtreeH;
  };
  measureSubtree(root);

  let maxX = 0;
  const layout = (n: MMNode, x: number, topY: number) => {
    n.x = x;
    n.y = topY + (n.subtreeH - n.h) / 2;
    maxX = Math.max(maxX, n.x + n.w);
    let cy = topY;
    for (const c of n.children) {
      layout(c, n.x + n.w + GAP_X, cy);
      cy += c.subtreeH + GAP_Y;
    }
  };
  const PAD = 28;
  layout(root, PAD, PAD);

  const totalW = maxX + PAD;
  const totalH = root.subtreeH + PAD * 2;
  let edgesSvg = '';
  let nodesSvg = '';

  const draw = (n: MMNode, isRoot: boolean) => {
    for (const c of n.children) {
      const sx = n.x + n.w;
      const sy = n.y + n.h / 2;
      const ex = c.x;
      const ey = c.y + c.h / 2;
      const mx = (sx + ex) / 2;
      edgesSvg += `<path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${mx.toFixed(1)} ${sy.toFixed(1)}, ${mx.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="${c.branchColor}" stroke-width="2" opacity="0.75" />`;
      draw(c, false);
    }
    if (isRoot) {
      nodesSvg += `<rect x="${n.x.toFixed(1)}" y="${n.y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="${(n.h / 2).toFixed(1)}" fill="${theme.nodeBorder}" />`;
      nodesSvg += `<text x="${(n.x + n.w / 2).toFixed(1)}" y="${(n.y + n.h / 2 + 4.5).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="${escXml(FONT_SANS)}" font-size="13.5" font-weight="700">${escXml(n.label)}</text>`;
    } else {
      nodesSvg += `<rect x="${n.x.toFixed(1)}" y="${n.y.toFixed(1)}" width="${n.w.toFixed(1)}" height="${n.h.toFixed(1)}" rx="9" fill="${theme.nodeBg}" stroke="${n.branchColor}" stroke-width="1.8" />`;
      nodesSvg += `<text x="${(n.x + n.w / 2).toFixed(1)}" y="${(n.y + n.h / 2 + 4).toFixed(1)}" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="12.5" font-weight="500">${escXml(n.label)}</text>`;
    }
  };
  draw(root, true);

  return {
    svg: buildSvgShell(totalW, totalH, '', edgesSvg + nodesSvg, 'mindmap'),
    diagramType: 'mindmap',
    isFallback: false,
  };
}

// ============================================================================
// 9. GitGraph Renderer
// ============================================================================

function renderGitGraph(lines: string[], theme: ThemePalette): MermaidRenderResult | null {
  interface GitCommit {
    id: string;
    tag?: string;
    branch: string;
    lane: number;
    col: number;
    parentIdx: number | null;
    mergeParentIdx: number | null;
    highlight: boolean;
  }

  const branches = new Map<string, { lane: number; headIdx: number | null; color: string }>();
  branches.set('main', { lane: 0, headIdx: null, color: theme.accents[0] });
  let curBranch = 'main';
  const commits: GitCommit[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^commit\b/i.test(line)) {
      const idM = /id:\s*"([^"]+)"/i.exec(line);
      const tagM = /tag:\s*"([^"]+)"/i.exec(line);
      const isHL = /type:\s*HIGHLIGHT/i.test(line);
      const b = branches.get(curBranch)!;
      const idx = commits.length;
      commits.push({
        id: idM ? idM[1] : `c${idx + 1}`,
        tag: tagM?.[1],
        branch: curBranch,
        lane: b.lane,
        col: idx,
        parentIdx: b.headIdx,
        mergeParentIdx: null,
        highlight: isHL,
      });
      b.headIdx = idx;
      continue;
    }
    const brM = /^branch\s+([^\s]+)/i.exec(line);
    if (brM) {
      const name = stripQuotes(brM[1]);
      if (!branches.has(name)) {
        const lane = branches.size;
        const parentHead = branches.get(curBranch)?.headIdx ?? null;
        branches.set(name, { lane, headIdx: parentHead, color: theme.accents[lane % theme.accents.length] });
      }
      curBranch = name;
      continue;
    }
    const coM = /^(?:checkout|switch)\s+([^\s]+)/i.exec(line);
    if (coM) {
      const name = stripQuotes(coM[1]);
      if (branches.has(name)) curBranch = name;
      continue;
    }
    const mgM = /^merge\s+([^\s]+)/i.exec(line);
    if (mgM) {
      const srcName = stripQuotes(mgM[1]);
      const src = branches.get(srcName);
      const dst = branches.get(curBranch);
      if (src && dst) {
        const idx = commits.length;
        commits.push({
          id: `merge ${srcName}`,
          branch: curBranch,
          lane: dst.lane,
          col: idx,
          parentIdx: dst.headIdx,
          mergeParentIdx: src.headIdx,
          highlight: false,
        });
        dst.headIdx = idx;
      }
      continue;
    }
    const cpM = /^cherry-pick\s+id:\s*"([^"]+)"/i.exec(line);
    if (cpM) {
      const b = branches.get(curBranch)!;
      const idx = commits.length;
      commits.push({
        id: cpM[1],
        branch: curBranch,
        lane: b.lane,
        col: idx,
        parentIdx: b.headIdx,
        mergeParentIdx: null,
        highlight: true,
      });
      b.headIdx = idx;
    }
  }

  if (commits.length === 0) return null;

  const labelColW = 108;
  const colStep = 64;
  const laneStep = 48;
  const padY = 34;
  const totalW = Math.max(300, labelColW + commits.length * colStep + 40);
  const totalH = padY * 2 + Math.max(1, branches.size - 1) * laneStep + 34;

  const cxOf = (col: number) => labelColW + col * colStep + 22;
  const cyOf = (lane: number) => padY + lane * laneStep;

  let body = '';

  // Branch lane rails & labels
  for (const [name, info] of branches.entries()) {
    const y = cyOf(info.lane);
    const pillW = Math.min(92, Math.max(46, estimateTextWidth(name, 11) + 18));
    body += `<line x1="${labelColW}" y1="${y}" x2="${totalW - 20}" y2="${y}" stroke="${info.color}" stroke-width="1.5" opacity="0.22" stroke-dasharray="4 4" />`;
    body += `<rect x="12" y="${y - 11}" width="${pillW.toFixed(1)}" height="22" rx="6" fill="${info.color}" />`;
    body += `<text x="${(12 + pillW / 2).toFixed(1)}" y="${y + 4}" text-anchor="middle" fill="#ffffff" font-family="${escXml(FONT_MONO)}" font-size="11" font-weight="600">${escXml(name)}</text>`;
  }

  // Edges between commits
  for (const c of commits) {
    const x2 = cxOf(c.col);
    const y2 = cyOf(c.lane);
    const bColor = branches.get(c.branch)?.color ?? theme.nodeBorder;
    if (c.parentIdx !== null) {
      const p = commits[c.parentIdx];
      const x1 = cxOf(p.col);
      const y1 = cyOf(p.lane);
      const mx = (x1 + x2) / 2;
      body += `<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${bColor}" stroke-width="2.4" />`;
    }
    if (c.mergeParentIdx !== null) {
      const mp = commits[c.mergeParentIdx];
      const x1 = cxOf(mp.col);
      const y1 = cyOf(mp.lane);
      const mpColor = branches.get(mp.branch)?.color ?? theme.edge;
      const mx = (x1 + x2) / 2;
      body += `<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${mpColor}" stroke-width="2" stroke-dasharray="4 3" />`;
    }
  }

  // Commit dots & labels
  for (const c of commits) {
    const x = cxOf(c.col);
    const y = cyOf(c.lane);
    const bColor = branches.get(c.branch)?.color ?? theme.nodeBorder;
    if (c.highlight) {
      body += `<rect x="${x - 8}" y="${y - 8}" width="16" height="16" rx="3" fill="${bColor}" stroke="${theme.nodeBg}" stroke-width="2" />`;
    } else if (c.mergeParentIdx !== null) {
      body += `<circle cx="${x}" cy="${y}" r="8" fill="${theme.nodeBg}" stroke="${bColor}" stroke-width="3" />`;
    } else {
      body += `<circle cx="${x}" cy="${y}" r="7.5" fill="${bColor}" stroke="${theme.nodeBg}" stroke-width="2" />`;
    }
    body += `<text x="${x}" y="${y + 22}" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_MONO)}" font-size="10">${escXml(c.id)}</text>`;
    if (c.tag) {
      const tw = estimateTextWidth(c.tag, 10) + 12;
      body += `<rect x="${(x - tw / 2).toFixed(1)}" y="${y - 28}" width="${tw.toFixed(1)}" height="16" rx="4" fill="${theme.noteBg}" stroke="${theme.noteBorder}" stroke-width="1" />`;
      body += `<text x="${x}" y="${y - 17}" text-anchor="middle" fill="${theme.noteText}" font-family="${escXml(FONT_SANS)}" font-size="9.5" font-weight="600">${escXml(c.tag)}</text>`;
    }
  }

  return {
    svg: buildSvgShell(totalW, totalH, '', body, 'gitGraph'),
    diagramType: 'gitGraph',
    isFallback: false,
  };
}

// ============================================================================
// Public Entry Point
// ============================================================================

export function renderMermaidToSVG(
  code: string,
  options?: MermaidRenderOptions
): MermaidRenderResult {
  const theme = THEMES[options?.theme ?? 'light'] ?? THEMES.light;
  const lines = preprocessLines(code);
  const uid = shortHash(code);

  const fallback = (reason: string): MermaidRenderResult => {
    const svg = buildSvgShell(
      420,
      92,
      '',
      `<rect x="1" y="1" width="418" height="90" rx="10" fill="${theme.nodeBgAlt}" stroke="${theme.gridLine}" stroke-width="1.2" />` +
        `<text x="210" y="38" text-anchor="middle" fill="${theme.nodeText}" font-family="${escXml(FONT_SANS)}" font-size="13" font-weight="600">Mermaid Diagram Preview Unavailable</text>` +
        `<text x="210" y="60" text-anchor="middle" fill="${theme.mutedText}" font-family="${escXml(FONT_SANS)}" font-size="11.5">${escXml(reason)}</text>`,
      'fallback'
    );
    return { svg, diagramType: 'unsupported', isFallback: true };
  };

  if (lines.length === 0) {
    return fallback('Empty diagram definition');
  }

  // Strip optional %%{init: ...}%% directive lines already stripped by %% comment remover,
  // also skip leading `accTitle:` / `accDescr:` lines if any
  const first = lines[0].trim();

  try {
    let result: MermaidRenderResult | null = null;
    if (/^(?:flowchart|graph)\b/i.test(first)) {
      result = renderFlowchart(lines, theme, uid);
    } else if (/^sequenceDiagram\b/i.test(first)) {
      result = renderSequenceDiagram(lines, theme, uid);
    } else if (/^stateDiagram(?:-v2)?\b/i.test(first)) {
      result = renderStateDiagram(lines, theme, uid);
    } else if (/^classDiagram\b/i.test(first)) {
      result = renderClassDiagram(lines, theme, uid);
    } else if (/^erDiagram\b/i.test(first)) {
      result = renderERDiagram(lines, theme, uid);
    } else if (/^pie\b/i.test(first)) {
      result = renderPieChart(lines, theme);
    } else if (/^gantt\b/i.test(first)) {
      result = renderGanttChart(lines, theme);
    } else if (/^mindmap\b/i.test(first)) {
      result = renderMindmap(code, theme);
    } else if (/^gitGraph\b/i.test(first)) {
      result = renderGitGraph(lines, theme);
    }

    if (result) return result;
    return fallback(`Unsupported or incomplete Mermaid syntax: "${first.slice(0, 40)}"`);
  } catch {
    return fallback('Could not parse Mermaid diagram syntax');
  }
}
