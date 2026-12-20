import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFPage,
  PDFRef,
  StandardFonts,
  rgb,
  type PDFFont,
} from 'pdf-lib';
import type { MarkdownFontFamily, MarkdownPageWidth } from '../types/model';
import { getDesktopBridge } from '../utils/desktopBridge';
import { tokenizeCodeBlock, syntaxColorRgb } from './markdown';
import {
  escapeHtml,
  parseFrontmatter,
  renderMarkdownDocument,
  type MarkdownHeading,
} from './markdownDocument';
import type { MermaidTheme } from './mermaidRenderer';
import { downloadBlob } from '../utils/downloadBlob';

export interface MarkdownExportOptions {
  source: string;
  title: string;
  fontSize?: number;
  fontFamily?: MarkdownFontFamily;
  pageWidth?: MarkdownPageWidth;
  theme?: MermaidTheme;
  embeddedAssets?: Record<string, string>;
  resolvedAssets?: Record<string, string>;
  forPrint?: boolean;
}

const FONT_STACKS: Record<MarkdownFontFamily, string> = {
  sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  serif: "Georgia, 'Iowan Old Style', 'Palatino Linotype', Palatino, 'Times New Roman', serif",
  mono: "ui-monospace, 'SF Mono', Menlo, Monaco, Consolas, 'Liberation Mono', monospace",
};

const WIDTH_PX: Record<MarkdownPageWidth, number> = {
  narrow: 620,
  comfortable: 780,
  wide: 1040,
};

function collectActiveKatexStyles(): string {
  if (typeof document === 'undefined') return '';
  const chunks: string[] = [];
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList | undefined;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      const baseHref = sheet.href || (typeof window !== 'undefined' ? window.location.href : '');
      for (const rule of Array.from(rules)) {
        let text = rule.cssText;
        if (text.includes('.katex') || text.includes('KaTeX_')) {
          if (baseHref && text.includes('url(')) {
            text = text.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/g, (full, q: string, rawUrl: string) => {
              const trimmed = rawUrl.trim();
              if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('app://')) {
                return full;
              }
              try {
                const resolved = new URL(trimmed, baseHref).href;
                return `url(${q}${resolved}${q})`;
              } catch {
                return full;
              }
            });
          }
          chunks.push(text);
        }
      }
    }
  } catch {
    // Non-fatal fallback
  }
  return chunks.join('\n');
}

export function buildMarkdownExportHTML(opts: MarkdownExportOptions): string {
  const theme: MermaidTheme = opts.forPrint ? 'light' : (opts.theme ?? 'light');
  const fontSize = Math.max(12, Math.min(26, opts.fontSize ?? 16));
  const fontFamily = opts.fontFamily ?? 'sans';
  const pageWidth = opts.pageWidth ?? 'comfortable';
  const maxWidth = WIDTH_PX[pageWidth];

  const mergedAssets: Record<string, string> = {
    ...(opts.embeddedAssets ?? {}),
    ...(opts.resolvedAssets ?? {}),
  };

  const rendered = renderMarkdownDocument(opts.source, {
    theme,
    embeddedAssets: mergedAssets,
  });

  const isDark = theme === 'dark';
  const isWarm = theme === 'warmPaper';

  const bg = isDark ? '#121318' : isWarm ? '#f8f2e4' : '#ffffff';
  const text = isDark ? '#e6eaf0' : isWarm ? '#2b2219' : '#1b1f23';
  const muted = isDark ? '#94a3b8' : isWarm ? '#6d5e4e' : '#57606a';
  const border = isDark ? 'rgba(255,255,255,0.12)' : isWarm ? 'rgba(130,104,76,0.22)' : '#d8dee4';
  const codeBg = isDark ? '#1b1f2a' : isWarm ? '#efe6d2' : '#f6f8fa';
  const accent = isDark ? '#60a5fa' : isWarm ? '#9a6b3e' : '#0969da';
  const katexCss = collectActiveKatexStyles();

  const fmHtml =
    rendered.frontmatter.length > 0
      ? `<div class="md-export-frontmatter"><table><tbody>${rendered.frontmatter
          .map(
            (e) =>
              `<tr><th>${escapeHtml(e.key)}</th><td>${escapeHtml(e.value)}</td></tr>`
          )
          .join('')}</tbody></table></div>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:;" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(opts.title || 'Markdown Document')}</title>
<style>
${katexCss}
:root {
  color-scheme: ${isDark ? 'dark' : 'light'};
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: ${bg};
  color: ${text};
  font-family: ${FONT_STACKS[fontFamily]};
  font-size: ${fontSize}px;
  line-height: 1.68;
  -webkit-font-smoothing: antialiased;
}
.md-export-page {
  max-width: ${maxWidth}px;
  margin: 0 auto;
  padding: 40px 32px 64px;
}
.md-export-frontmatter {
  margin-bottom: 24px;
  padding: 12px 16px;
  border: 1px solid ${border};
  border-radius: 10px;
  background: ${codeBg};
  font-size: 0.86em;
}
.md-export-frontmatter table { width: 100%; border-collapse: collapse; }
.md-export-frontmatter th {
  text-align: left;
  color: ${muted};
  font-weight: 600;
  padding: 3px 14px 3px 0;
  white-space: nowrap;
  width: 1%;
}
.md-export-frontmatter td { padding: 3px 0; color: ${text}; }
h1, h2, h3, h4, h5, h6 {
  margin: 1.5em 0 0.6em;
  line-height: 1.28;
  font-weight: 700;
  letter-spacing: -0.015em;
  break-after: avoid;
}
h1 { font-size: 2em; padding-bottom: 0.3em; border-bottom: 1px solid ${border}; margin-top: 0.2em; }
h2 { font-size: 1.5em; padding-bottom: 0.25em; border-bottom: 1px solid ${border}; }
h3 { font-size: 1.25em; }
h4 { font-size: 1.05em; }
h5 { font-size: 0.92em; }
h6 { font-size: 0.86em; color: ${muted}; }
.md-heading-anchor { display: none; }
p { margin: 0 0 1em; }
a { color: ${accent}; text-decoration: none; }
a:hover { text-decoration: underline; }
img.md-img { max-width: 100%; height: auto; border-radius: 8px; display: block; margin: 14px 0; }
hr.md-hr { border: 0; border-top: 1px solid ${border}; margin: 24px 0; }
code.md-inline-code {
  font-family: ${FONT_STACKS.mono};
  font-size: 0.87em;
  padding: 0.15em 0.4em;
  border-radius: 5px;
  background: ${codeBg};
}
.md-code-block {
  margin: 16px 0;
  border: 1px solid ${border};
  border-radius: 10px;
  overflow: hidden;
  background: ${codeBg};
  break-inside: avoid;
}
.md-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid ${border};
  font-size: 11.5px;
  color: ${muted};
}
.md-code-lang { font-family: ${FONT_STACKS.mono}; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
.md-code-copy-btn { display: none; }
.md-code-pre {
  margin: 0;
  padding: 12px 0;
  overflow-x: auto;
  font-family: ${FONT_STACKS.mono};
  font-size: 0.86em;
  line-height: 1.55;
}
.md-code-line { display: flex; padding: 0 14px; }
.md-code-ln {
  user-select: none;
  color: ${muted};
  opacity: 0.55;
  text-align: right;
  min-width: 28px;
  padding-right: 12px;
  flex-shrink: 0;
}
.md-code-text { white-space: pre; }
.md-tok-kw { color: ${isDark ? '#fc5fa3' : '#9b2393'}; font-weight: 600; }
.md-tok-str { color: ${isDark ? '#fc6a5d' : '#c41a16'}; }
.md-tok-cmt { color: ${isDark ? '#7f8c98' : '#5d6c79'}; font-style: italic; }
.md-tok-num { color: ${isDark ? '#d0bf69' : '#1c00cf'}; }
.md-tok-type { color: ${isDark ? '#5dd8ff' : '#1c6b7d'}; }
.md-tok-ann { color: ${isDark ? '#b281eb' : '#7f4fb7'}; }
blockquote.md-blockquote {
  margin: 16px 0;
  padding: 4px 16px;
  border-left: 3.5px solid ${accent};
  color: ${muted};
}
.md-alert {
  margin: 16px 0;
  padding: 12px 16px;
  border-radius: 9px;
  border-left: 4px solid ${accent};
  background: ${codeBg};
  break-inside: avoid;
}
.md-alert-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
  font-size: 0.92em;
  margin-bottom: 6px;
}
.md-alert-body > :last-child { margin-bottom: 0; }
.md-alert-note { border-left-color: #0969da; }
.md-alert-note .md-alert-title { color: #0969da; }
.md-alert-tip { border-left-color: #1a7f37; }
.md-alert-tip .md-alert-title { color: #1a7f37; }
.md-alert-important { border-left-color: #8250df; }
.md-alert-important .md-alert-title { color: #8250df; }
.md-alert-warning { border-left-color: #9a6700; }
.md-alert-warning .md-alert-title { color: #9a6700; }
.md-alert-caution { border-left-color: #cf222e; }
.md-alert-caution .md-alert-title { color: #cf222e; }
.md-table-wrap { overflow-x: auto; margin: 16px 0; break-inside: avoid; }
table.md-table { border-collapse: collapse; width: 100%; font-size: 0.93em; }
table.md-table th, table.md-table td {
  border: 1px solid ${border};
  padding: 7px 12px;
}
table.md-table th { background: ${codeBg}; font-weight: 600; }
ul.md-list, ol.md-list { margin: 0 0 1em; padding-left: 1.65em; }
ul.md-task-list { list-style: none; padding-left: 0.35em; }
li.md-task-item { margin: 4px 0; }
.md-task-label { display: inline-flex; align-items: baseline; gap: 8px; }
.md-task-item.is-checked > .md-task-label > .md-task-text { text-decoration: line-through; opacity: 0.68; }
.md-math-block { margin: 18px 0; text-align: center; overflow-x: auto; break-inside: avoid; }
.md-mermaid-block { margin: 18px 0; text-align: center; break-inside: avoid; }
.md-footnotes { margin-top: 32px; font-size: 0.88em; color: ${muted}; }
kbd {
  font-family: ${FONT_STACKS.mono};
  font-size: 0.84em;
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid ${border};
  background: ${codeBg};
}
mark { background: rgba(255, 212, 0, 0.38); padding: 0 3px; border-radius: 3px; }
@media print {
  @page { margin: 0.6in; }
  html, body { background: #ffffff !important; color: #1b1f23 !important; }
  .md-export-page { max-width: 100%; padding: 0; }
  .md-code-copy-btn { display: none !important; }
  a { color: #0969da; }
}
</style>
</head>
<body>
<article class="md-export-page">
${fmHtml}
${rendered.html}
</article>
</body>
</html>`;
}

// ============================================================================
// Pure pdf-lib Paginated Markdown -> PDF Generator (with PDF Outline!)
// ============================================================================

const UNICODE_WINANSI_MAP: Record<string, string> = {
  '\u2014': '--',
  '\u2013': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u2026': '...',
  '\u2022': '*',
  '\u2192': '->',
  '\u2190': '<-',
  '\u2194': '<->',
  '\u21D2': '=>',
  '\u2264': '<=',
  '\u2265': '>=',
  '\u2260': '!=',
  '\u00D7': 'x',
  '\u00B1': '+/-',
  '\u2212': '-',
  '\u00A0': ' ',
  '\u200B': '',
};

function toWinAnsiSafe(input: string): string {
  let out = '';
  for (const ch of input) {
    if (UNICODE_WINANSI_MAP[ch] !== undefined) {
      out += UNICODE_WINANSI_MAP[ch];
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (code >= 0xa0 && code <= 0xff) {
      out += ch;
    } else if (ch === '\t') {
      out += '  ';
    } else {
      out += '?';
    }
  }
  return out;
}

function stripInlineForPdf(md: string): string {
  return toWinAnsiSafe(
    md
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '[Image: $1]')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/__(.+?)__/g, '$1')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/\*(.+?)\*/g, '$1')
      .replace(/\b_(.+?)_\b/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/\\([\\`*_{}[\]()#+\-.!~|<>:$])/g, '$1')
      .trim()
  );
}

function wrapPdfLines(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = toWinAnsiSafe(text);
  if (!safe) return [''];
  const words = safe.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!word) continue;
    if (!current) {
      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        current = word;
      } else {
        // Hard-break long unbreakable token
        let slice = '';
        for (const ch of word) {
          if (slice && font.widthOfTextAtSize(slice + ch, fontSize) > maxWidth) {
            lines.push(slice);
            slice = ch;
          } else {
            slice += ch;
          }
        }
        current = slice;
      }
      continue;
    }
    const candidate = `${current} ${word}`;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

interface PdfOutlineEntry {
  title: string;
  level: number;
  pageRef: PDFRef;
  y: number;
}

function attachPdfOutlines(doc: PDFDocument, entries: PdfOutlineEntry[]): void {
  if (entries.length === 0) return;
  const ctx = doc.context;
  const outlinesRef = ctx.nextRef();
  const itemRefs = entries.map(() => ctx.nextRef());

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const dest = PDFArray.withContext(ctx);
    dest.push(entry.pageRef);
    dest.push(PDFName.of('XYZ'));
    dest.push(PDFNumber.of(0));
    dest.push(PDFNumber.of(Math.round(entry.y)));
    dest.push(PDFNumber.of(0));

    const itemDict = PDFDict.withContext(ctx);
    const indentPrefix = entry.level > 1 ? '  '.repeat(Math.min(entry.level - 1, 4)) : '';
    itemDict.set(PDFName.of('Title'), PDFHexString.fromText(`${indentPrefix}${entry.title}`));
    itemDict.set(PDFName.of('Parent'), outlinesRef);
    itemDict.set(PDFName.of('Dest'), dest);
    if (i > 0) itemDict.set(PDFName.of('Prev'), itemRefs[i - 1]);
    if (i < entries.length - 1) itemDict.set(PDFName.of('Next'), itemRefs[i + 1]);
    ctx.assign(itemRefs[i], itemDict);
  }

  const rootDict = PDFDict.withContext(ctx);
  rootDict.set(PDFName.of('Type'), PDFName.of('Outlines'));
  rootDict.set(PDFName.of('First'), itemRefs[0]);
  rootDict.set(PDFName.of('Last'), itemRefs[itemRefs.length - 1]);
  rootDict.set(PDFName.of('Count'), PDFNumber.of(entries.length));
  ctx.assign(outlinesRef, rootDict);

  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

function isTableSep(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && t.includes('-') && /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(t);
}

function splitTableRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}

/**
 * Generates a clean paginated multi-page US Letter PDF directly using `pdf-lib`
 * (works 100% offline in both Web PWA and Node/Vitest, with headings, lists,
 * checkboxes, tables, syntax-highlighted code blocks, alerts, and embedded PDF outline).
 */
export async function exportMarkdownToPDFBytes(opts: {
  source: string;
  title?: string;
  fontSize?: number;
  fontFamily?: MarkdownFontFamily;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const safeTitle = toWinAnsiSafe(opts.title || 'Markdown Document');
  doc.setTitle(safeTitle);
  doc.setCreator('CafeScribble');
  doc.setProducer('CafeScribble Markdown Engine');

  const isSerif = opts.fontFamily === 'serif';
  const fontRegular = await doc.embedFont(isSerif ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
  const fontBold = await doc.embedFont(isSerif ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold);
  const fontItalic = await doc.embedFont(
    isSerif ? StandardFonts.TimesRomanItalic : StandardFonts.HelveticaOblique
  );
  const fontMono = await doc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await doc.embedFont(StandardFonts.CourierBold);

  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN_X = 54;
  const MARGIN_TOP = 56;
  const MARGIN_BOTTOM = 54;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const baseFontSize = Math.max(9.5, Math.min(13.5, ((opts.fontSize ?? 16) / 16) * 11));
  const bodyLineH = baseFontSize * 1.5;

  const colText = rgb(0.11, 0.12, 0.14);
  const colMuted = rgb(0.38, 0.42, 0.47);
  const colRule = rgb(0.84, 0.86, 0.89);
  const colCodeBg = rgb(0.96, 0.97, 0.98);
  const colAccent = rgb(0.06, 0.42, 0.85);

  const pages: PDFPage[] = [];
  const outlineEntries: PdfOutlineEntry[] = [];
  let page = doc.addPage([PAGE_W, PAGE_H]);
  pages.push(page);
  let y = PAGE_H - MARGIN_TOP;

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN_BOTTOM) {
      page = doc.addPage([PAGE_W, PAGE_H]);
      pages.push(page);
      y = PAGE_H - MARGIN_TOP;
    }
  };

  const normalized = opts.source.replace(/\r\n?/g, '\n');
  const { frontmatter, bodyLines } = parseFrontmatter(normalized);

  // Frontmatter box
  if (frontmatter.length > 0) {
    const boxH = frontmatter.length * 14 + 16;
    ensureSpace(boxH + 12);
    page.drawRectangle({
      x: MARGIN_X,
      y: y - boxH,
      width: CONTENT_W,
      height: boxH,
      color: colCodeBg,
      borderColor: colRule,
      borderWidth: 0.8,
    });
    let fy = y - 15;
    for (const fm of frontmatter) {
      const keyStr = toWinAnsiSafe(`${fm.key}: `);
      const valStr = toWinAnsiSafe(fm.value);
      page.drawText(keyStr, { x: MARGIN_X + 10, y: fy, size: 9, font: fontBold, color: colMuted });
      const kw = fontBold.widthOfTextAtSize(keyStr, 9);
      page.drawText(valStr.slice(0, 88), {
        x: MARGIN_X + 10 + kw,
        y: fy,
        size: 9,
        font: fontRegular,
        color: colText,
      });
      fy -= 14;
    }
    y -= boxH + 16;
  }

  let i = 0;
  const n = bodyLines.length;

  while (i < n) {
    const raw = bodyLines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code / math / mermaid block
    const fenceM = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceM) {
      const fenceChar = fenceM[1][0];
      const fenceLen = fenceM[1].length;
      const lang = fenceM[2].trim().split(/\s+/)[0] || '';
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      i++;
      const codeLines: string[] = [];
      while (i < n && !closeRe.test(bodyLines[i].trim())) {
        codeLines.push(bodyLines[i]);
        i++;
      }
      if (i < n) i++;

      const codeSize = Math.max(8, baseFontSize - 2);
      const codeLineH = codeSize * 1.45;
      const tokenized = tokenizeCodeBlock(codeLines.length > 0 ? codeLines : [' '], lang || null);
      const headerH = lang ? 18 : 6;
      const maxBlockLines = Math.floor((PAGE_H - MARGIN_TOP - MARGIN_BOTTOM - headerH - 16) / codeLineH);
      let startLine = 0;

      while (startLine < tokenized.length) {
        const chunkLen = Math.min(tokenized.length - startLine, Math.max(1, maxBlockLines));
        const boxH = (startLine === 0 ? headerH : 8) + chunkLen * codeLineH + 12;
        ensureSpace(Math.min(boxH, 120));
        const availLines = Math.max(
          1,
          Math.floor((y - MARGIN_BOTTOM - (startLine === 0 ? headerH : 8) - 12) / codeLineH)
        );
        const take = Math.min(tokenized.length - startLine, availLines);
        const actualBoxH = (startLine === 0 ? headerH : 8) + take * codeLineH + 10;

        page.drawRectangle({
          x: MARGIN_X,
          y: y - actualBoxH,
          width: CONTENT_W,
          height: actualBoxH,
          color: colCodeBg,
          borderColor: colRule,
          borderWidth: 0.75,
        });

        let cy = y - 13;
        if (startLine === 0 && lang) {
          page.drawText(toWinAnsiSafe(lang.toUpperCase()), {
            x: MARGIN_X + 10,
            y: cy,
            size: 7.5,
            font: fontBold,
            color: colMuted,
          });
          page.drawLine({
            start: { x: MARGIN_X, y: cy - 5 },
            end: { x: MARGIN_X + CONTENT_W, y: cy - 5 },
            thickness: 0.5,
            color: colRule,
          });
          cy -= 15;
        }

        const gutterW = 24;
        for (let k = 0; k < take; k++) {
          const lineIdx = startLine + k;
          page.drawText(String(lineIdx + 1), {
            x: MARGIN_X + 8,
            y: cy,
            size: codeSize - 0.5,
            font: fontMono,
            color: colMuted,
          });
          let tx = MARGIN_X + gutterW + 6;
          const maxRight = MARGIN_X + CONTENT_W - 8;
          for (const tok of tokenized[lineIdx]) {
            const safeTok = toWinAnsiSafe(tok.text);
            if (!safeTok) continue;
            const tokFont = tok.kind === 'keyword' ? fontMonoBold : fontMono;
            const rgbTuple = syntaxColorRgb(tok.kind, false);
            const tokColor = rgbTuple ? rgb(rgbTuple.r, rgbTuple.g, rgbTuple.b) : colText;
            let drawStr = safeTok;
            const wTok = tokFont.widthOfTextAtSize(drawStr, codeSize);
            if (tx + wTok > maxRight) {
              while (drawStr.length > 0 && tx + tokFont.widthOfTextAtSize(drawStr, codeSize) > maxRight) {
                drawStr = drawStr.slice(0, -1);
              }
            }
            if (drawStr) {
              page.drawText(drawStr, { x: tx, y: cy, size: codeSize, font: tokFont, color: tokColor });
              tx += tokFont.widthOfTextAtSize(drawStr, codeSize);
            }
            if (tx >= maxRight) break;
          }
          cy -= codeLineH;
        }

        y -= actualBoxH + 10;
        startLine += take;
      }
      continue;
    }

    // Display Math `$$...$$`
    if (trimmed.startsWith('$$')) {
      const mathLines: string[] = [];
      const after = trimmed.slice(2).trim();
      if (after.endsWith('$$') && after.length > 2) {
        mathLines.push(after.slice(0, -2).trim());
        i++;
      } else {
        if (after) mathLines.push(after);
        i++;
        while (i < n) {
          const cur = bodyLines[i].trim();
          if (cur === '$$') {
            i++;
            break;
          }
          if (cur.endsWith('$$')) {
            mathLines.push(cur.slice(0, -2));
            i++;
            break;
          }
          mathLines.push(bodyLines[i]);
          i++;
        }
      }
      const boxH = Math.max(28, mathLines.length * 14 + 14);
      ensureSpace(boxH + 8);
      page.drawRectangle({
        x: MARGIN_X + 16,
        y: y - boxH,
        width: CONTENT_W - 32,
        height: boxH,
        color: colCodeBg,
        borderColor: colRule,
        borderWidth: 0.7,
      });
      let my = y - 16;
      for (const ml of mathLines) {
        const s = toWinAnsiSafe(ml.trim());
        const tw = fontMono.widthOfTextAtSize(s, 9.5);
        page.drawText(s, {
          x: Math.max(MARGIN_X + 24, PAGE_W / 2 - tw / 2),
          y: my,
          size: 9.5,
          font: fontMono,
          color: colText,
        });
        my -= 14;
      }
      y -= boxH + 10;
      continue;
    }

    // Heading
    const hM = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmed);
    if (hM) {
      const level = hM[1].length;
      const titleText = stripInlineForPdf(hM[2]);
      const sizes = [20, 16, 13.5, 12, 11, 10];
      const hSize = sizes[level - 1] ?? 11;
      const hLines = wrapPdfLines(titleText, fontBold, hSize, CONTENT_W);
      const needed = hLines.length * (hSize * 1.35) + (level <= 2 ? 18 : 10) + bodyLineH;
      ensureSpace(needed);
      if (y < PAGE_H - MARGIN_TOP - 4) {
        y -= level <= 2 ? 10 : 6;
      }

      outlineEntries.push({ title: titleText, level, pageRef: page.ref, y: y + 6 });

      for (const hl of hLines) {
        page.drawText(hl, {
          x: MARGIN_X,
          y: y - hSize,
          size: hSize,
          font: fontBold,
          color: level === 6 ? colMuted : colText,
        });
        y -= hSize * 1.35;
      }
      if (level <= 2) {
        y -= 2;
        page.drawLine({
          start: { x: MARGIN_X, y },
          end: { x: MARGIN_X + CONTENT_W, y },
          thickness: level === 1 ? 1.0 : 0.65,
          color: colRule,
        });
        y -= 8;
      } else {
        y -= 4;
      }
      i++;
      continue;
    }

    // Horizontal Rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed.replace(/\s+/g, ''))) {
      ensureSpace(16);
      y -= 6;
      page.drawLine({
        start: { x: MARGIN_X, y },
        end: { x: MARGIN_X + CONTENT_W, y },
        thickness: 0.75,
        color: colRule,
      });
      y -= 10;
      i++;
      continue;
    }

    // GFM Table
    if (raw.includes('|') && i + 1 < n && isTableSep(bodyLines[i + 1])) {
      const headers = splitTableRow(raw);
      i += 2;
      const rows: string[][] = [];
      while (i < n && bodyLines[i].trim().length > 0 && bodyLines[i].includes('|')) {
        rows.push(splitTableRow(bodyLines[i]));
        i++;
      }
      const cols = Math.max(1, headers.length);
      const colW = CONTENT_W / cols;
      const cellSize = Math.max(8.5, baseFontSize - 1.5);
      const cellLineH = cellSize * 1.35;

      const drawRow = (cells: string[], isHeader: boolean) => {
        const font = isHeader ? fontBold : fontRegular;
        const wrapped = Array.from({ length: cols }, (_, c) =>
          wrapPdfLines(stripInlineForPdf(cells[c] ?? ''), font, cellSize, colW - 10)
        );
        const maxLines = Math.max(...wrapped.map((w) => w.length), 1);
        const rowH = maxLines * cellLineH + 10;
        ensureSpace(rowH + 2);
        if (isHeader) {
          page.drawRectangle({
            x: MARGIN_X,
            y: y - rowH,
            width: CONTENT_W,
            height: rowH,
            color: colCodeBg,
          });
        }
        for (let c = 0; c < cols; c++) {
          const cx = MARGIN_X + c * colW;
          page.drawRectangle({
            x: cx,
            y: y - rowH,
            width: colW,
            height: rowH,
            borderColor: colRule,
            borderWidth: 0.6,
          });
          let ty = y - cellSize - 4;
          for (const line of wrapped[c]) {
            page.drawText(line, { x: cx + 5, y: ty, size: cellSize, font, color: colText });
            ty -= cellLineH;
          }
        }
        y -= rowH;
      };

      drawRow(headers, true);
      for (const r of rows) drawRow(r, false);
      y -= 10;
      continue;
    }

    // Blockquote / GitHub Alert
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < n && bodyLines[i].trim().startsWith('>')) {
        qLines.push(bodyLines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const alertM = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(qLines[0]?.trim() ?? '');
      const alertLabel = alertM ? alertM[1].toUpperCase() : null;
      const bodyStr = stripInlineForPdf((alertLabel ? qLines.slice(1) : qLines).join(' '));
      const wrapped = wrapPdfLines(bodyStr, alertLabel ? fontRegular : fontItalic, baseFontSize - 0.5, CONTENT_W - 22);
      const boxH = (alertLabel ? 16 : 0) + wrapped.length * bodyLineH + 10;
      ensureSpace(boxH + 8);

      const barColor =
        alertLabel === 'CAUTION'
          ? rgb(0.81, 0.13, 0.18)
          : alertLabel === 'WARNING'
            ? rgb(0.75, 0.48, 0.0)
            : alertLabel === 'TIP'
              ? rgb(0.1, 0.5, 0.22)
              : alertLabel === 'IMPORTANT'
                ? rgb(0.51, 0.31, 0.87)
                : colAccent;

      if (alertLabel) {
        page.drawRectangle({
          x: MARGIN_X,
          y: y - boxH,
          width: CONTENT_W,
          height: boxH,
          color: colCodeBg,
        });
      }
      page.drawRectangle({
        x: MARGIN_X,
        y: y - boxH,
        width: 3,
        height: boxH,
        color: barColor,
      });

      let qy = y - 13;
      if (alertLabel) {
        page.drawText(alertLabel, {
          x: MARGIN_X + 12,
          y: qy,
          size: baseFontSize - 1,
          font: fontBold,
          color: barColor,
        });
        qy -= 16;
      }
      for (const wl of wrapped) {
        page.drawText(wl, {
          x: MARGIN_X + 12,
          y: qy,
          size: baseFontSize - 0.5,
          font: alertLabel ? fontRegular : fontItalic,
          color: alertLabel ? colText : colMuted,
        });
        qy -= bodyLineH;
      }
      y -= boxH + 8;
      continue;
    }

    // List item (task / bullet / ordered)
    const indent = raw.search(/\S/);
    const indentPx = Math.min(4, Math.floor(Math.max(0, indent) / 2)) * 16;
    const taskM = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
    const bulletM = !taskM ? /^[-*+]\s+(.*)$/.exec(trimmed) : null;
    const numM = /^(\d{1,4})[.)]\s+(.*)$/.exec(trimmed);
    if (taskM || bulletM || numM) {
      const itemText = stripInlineForPdf(taskM ? taskM[2] : bulletM ? bulletM[1] : numM![2]);
      const wrapped = wrapPdfLines(itemText, fontRegular, baseFontSize, CONTENT_W - indentPx - 18);
      ensureSpace(wrapped.length * bodyLineH + 4);
      const baseX = MARGIN_X + indentPx;

      if (taskM) {
        const checked = taskM[1].toLowerCase() === 'x';
        page.drawRectangle({
          x: baseX + 2,
          y: y - baseFontSize + 1,
          width: 8.5,
          height: 8.5,
          borderColor: checked ? colAccent : colMuted,
          borderWidth: 1,
          color: checked ? colAccent : undefined,
        });
      } else if (bulletM) {
        page.drawCircle({
          x: baseX + 5.5,
          y: y - baseFontSize + 4.5,
          size: 2.1,
          color: colText,
        });
      } else if (numM) {
        page.drawText(`${numM[1]}.`, {
          x: baseX,
          y: y - baseFontSize,
          size: baseFontSize,
          font: fontBold,
          color: colMuted,
        });
      }

      for (const wl of wrapped) {
        page.drawText(wl, {
          x: baseX + 16,
          y: y - baseFontSize,
          size: baseFontSize,
          font: fontRegular,
          color: colText,
        });
        y -= bodyLineH;
      }
      y -= 2;
      i++;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [trimmed];
    i++;
    while (i < n) {
      const nt = bodyLines[i].trim();
      if (
        !nt ||
        /^#{1,6}\s+/.test(nt) ||
        /^(`{3,}|~{3,})/.test(nt) ||
        nt.startsWith('$$') ||
        nt.startsWith('>') ||
        /^[-*+]\s+/.test(nt) ||
        /^\d{1,4}[.)]\s+/.test(nt) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nt.replace(/\s+/g, '')) ||
        (bodyLines[i].includes('|') && i + 1 < n && isTableSep(bodyLines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nt);
      i++;
    }
    const paraText = stripInlineForPdf(paraLines.join(' '));
    const wrapped = wrapPdfLines(paraText, fontRegular, baseFontSize, CONTENT_W);
    for (const wl of wrapped) {
      ensureSpace(bodyLineH);
      page.drawText(wl, {
        x: MARGIN_X,
        y: y - baseFontSize,
        size: baseFontSize,
        font: fontRegular,
        color: colText,
      });
      y -= bodyLineH;
    }
    y -= 6;
  }

  // Page footers (title + Page X of Y)
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    const footerY = 26;
    p.drawText(safeTitle.slice(0, 64), {
      x: MARGIN_X,
      y: footerY,
      size: 8.5,
      font: fontRegular,
      color: colMuted,
    });
    const pageNumStr = `Page ${idx + 1} of ${totalPages}`;
    const nw = fontRegular.widthOfTextAtSize(pageNumStr, 8.5);
    p.drawText(pageNumStr, {
      x: PAGE_W - MARGIN_X - nw,
      y: footerY,
      size: 8.5,
      font: fontRegular,
      color: colMuted,
    });
  });

  attachPdfOutlines(doc, outlineEntries);

  return doc.save({ useObjectStreams: true });
}

// ============================================================================
// High-Level Export & Print Actions (Web PWA + Electron Desktop)
// ============================================================================

export async function generateMarkdownPDFBytes(opts: MarkdownExportOptions): Promise<Uint8Array> {
  const desktop = getDesktopBridge();
  if (desktop && typeof desktop.printHTMLToPDF === 'function') {
    try {
      const html = buildMarkdownExportHTML({ ...opts, forPrint: true, theme: 'light' });
      const pdfBytes = await desktop.printHTMLToPDF(html, opts.title);
      if (pdfBytes && pdfBytes.byteLength > 0) {
        return pdfBytes;
      }
    } catch {
      // Fall back to pure pdf-lib export
    }
  }
  return exportMarkdownToPDFBytes({
    source: opts.source,
    title: opts.title,
    fontSize: opts.fontSize,
    fontFamily: opts.fontFamily,
  });
}

export function sanitizeMarkdownExportFilename(title: string, extension: string): string {
  const base =
    (title || 'Document')
      .replace(/\.(md|markdown)$/i, '')
      .replace(/[/\\:*?"<>|]/g, '-')
      .trim() || 'Document';
  const cleanExt = extension.replace(/^\.+/, '');
  return `${base}.${cleanExt}`;
}

export async function exportMarkdownAsPDF(
  opts: MarkdownExportOptions
): Promise<'saved' | 'canceled'> {
  const bytes = await generateMarkdownPDFBytes(opts);
  const filename = sanitizeMarkdownExportFilename(opts.title, 'pdf');
  const desktop = getDesktopBridge();
  if (desktop) {
    const result = await desktop.saveFile({
      defaultName: filename,
      bytes: new Uint8Array(bytes),
      mimeType: 'application/pdf',
    });
    if (result.canceled) return 'canceled';
    if (!result.saved) {
      throw new Error(result.error || 'Could not save PDF file.');
    }
    return 'saved';
  }
  downloadBlob(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), filename);
  return 'saved';
}

export function exportMarkdownAsHTML(opts: MarkdownExportOptions): void {
  const html = buildMarkdownExportHTML(opts);
  downloadBlob(
    new Blob([html], { type: 'text/html;charset=utf-8' }),
    sanitizeMarkdownExportFilename(opts.title, 'html')
  );
}

export function exportMarkdownAsMD(source: string, title: string): void {
  downloadBlob(
    new Blob([source], { type: 'text/markdown;charset=utf-8' }),
    sanitizeMarkdownExportFilename(title, 'md')
  );
}

export async function printMarkdownDocument(opts: MarkdownExportOptions): Promise<boolean> {
  const html = buildMarkdownExportHTML({ ...opts, forPrint: true, theme: 'light' });
  const desktop = getDesktopBridge();
  if (desktop && typeof desktop.printHTML === 'function') {
    return desktop.printHTML(html, opts.title);
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') return false;

  return new Promise<boolean>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    document.body.appendChild(iframe);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 400);
    };

    try {
      const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        cleanup();
        resolve(false);
        return;
      }
      doc.open();
      doc.write(html);
      doc.close();

      const triggerPrint = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.addEventListener('afterprint', cleanup, { once: true });
          iframe.contentWindow?.print();
          window.setTimeout(cleanup, 60_000);
          resolve(true);
        } catch {
          cleanup();
          resolve(false);
        }
      };

      // Give layout and images a brief moment to settle before opening the print dialog
      window.setTimeout(triggerPrint, 200);
    } catch {
      cleanup();
      resolve(false);
    }
  });
}

// Re-export type for convenience
export type { MarkdownHeading };
