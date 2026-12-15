import katex from 'katex';
import { tokenizeCodeBlock, type SyntaxTokenKind } from './markdown';
import { renderMermaidToSVG, type MermaidTheme } from './mermaidRenderer';

export interface MarkdownFrontmatterEntry {
  key: string;
  value: string;
}

export interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
  line: number; // 1-based line number in original source
}

export interface MarkdownStats {
  words: number;
  characters: number;
  lines: number;
  readingTimeMinutes: number;
  headings: number;
  codeBlocks: number;
  tables: number;
  taskTotal: number;
  taskCompleted: number;
}

export interface MarkdownRenderOptions {
  theme?: MermaidTheme;
  embeddedAssets?: Record<string, string>;
  resolveAssetUrl?: (src: string) => string | undefined;
}

export interface MarkdownRenderResult {
  html: string;
  frontmatter: MarkdownFrontmatterEntry[];
  headings: MarkdownHeading[];
  stats: MarkdownStats;
}

interface RefLinkDef {
  url: string;
  title?: string;
}

interface ParseContext {
  options: MarkdownRenderOptions;
  theme: MermaidTheme;
  refLinks: Map<string, RefLinkDef>;
  footnoteDefs: Map<string, string>;
  usedFootnotes: string[];
  headings: MarkdownHeading[];
  slugCounts: Map<string, number>;
  codeBlockCount: number;
  tableCount: number;
  taskTotal: number;
  taskCompleted: number;
}

// ============================================================================
// Escaping & Security / Sanitization
// ============================================================================

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unescapeMarkdownEscapes(str: string): string {
  return str.replace(/\\([\\`*_{}[\]()#+\-.!~|<>:$])/g, '$1');
}

function isSafeLinkHref(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  // Decode control chars and spaces before protocol check
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:') ||
    normalized.startsWith('file:')
  ) {
    return false;
  }
  return true;
}

function isSafeImageSrc(rawSrc: string): { kind: 'remote' | 'data' | 'local' | 'unsafe'; src: string } {
  const trimmed = rawSrc.trim();
  if (!trimmed) return { kind: 'unsafe', src: '' };
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:')) {
    return { kind: 'unsafe', src: '' };
  }
  if (normalized.startsWith('https://') || normalized.startsWith('http://')) {
    return { kind: 'remote', src: trimmed };
  }
  if (normalized.startsWith('data:')) {
    if (
      /^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,/i.test(
        normalized
      )
    ) {
      return { kind: 'data', src: trimmed };
    }
    return { kind: 'unsafe', src: '' };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
    // Unknown or disallowed scheme (e.g. file:, ftp:)
    return { kind: 'unsafe', src: '' };
  }
  return { kind: 'local', src: trimmed };
}

/**
 * Defense-in-depth HTML sanitizer ensuring zero script execution vectors
 * (`<script>`, `<iframe>`, `on*=` attributes, `javascript:`/`vbscript:` URLs).
 */
export function sanitizeHtml(html: string): string {
  let clean = html;
  // Remove dangerous block elements with their inner contents
  clean = clean.replace(
    /<\s*(script|iframe|object|embed|applet|style|form|meta|base|link)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    ''
  );
  // Remove any remaining unclosed/self-closing dangerous tags
  clean = clean.replace(
    /<\s*\/?\s*(script|iframe|object|embed|applet|style|form|meta|base|link)\b[^>]*\/?>/gi,
    ''
  );
  // Strip inline event handler attributes (onclick=, onerror=, onload=, etc.)
  clean = clean.replace(
    /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ''
  );
  // Neutralize javascript:/vbscript:/data:text/html in href/src/xlink:href attributes
  clean = clean.replace(
    /\b(href|src|xlink:href)\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (full, attr: string, _quoted: string, dbl: string | undefined, sgl: string | undefined) => {
      const val = (dbl ?? sgl ?? '').trim();
      const compact = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
      if (
        compact.startsWith('javascript:') ||
        compact.startsWith('vbscript:') ||
        compact.startsWith('data:text/html')
      ) {
        return `${attr}=""`;
      }
      return full;
    }
  );
  return clean;
}

// ============================================================================
// Frontmatter, Heading Slugs & Stats
// ============================================================================

function stripInlineMarkdownForPlainText(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/\b_(.+?)_\b/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>:$])/g, '$1')
    .trim();
}

export function slugifyHeading(text: string): string {
  const plain = stripInlineMarkdownForPlainText(text).toLowerCase();
  const slug = plain
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'section';
}

function allocateHeadingSlug(text: string, slugCounts: Map<string, number>): string {
  const base = slugifyHeading(text);
  const count = (slugCounts.get(base) ?? 0) + 1;
  slugCounts.set(base, count);
  return count === 1 ? base : `${base}-${count}`;
}

export function parseFrontmatter(normalizedSource: string): {
  frontmatter: MarkdownFrontmatterEntry[];
  bodyLines: string[];
  lineOffset: number; // 0-based count of lines stripped from top
} {
  const allLines = normalizedSource.split('\n');
  if (allLines.length < 3 || allLines[0].trim() !== '---') {
    return { frontmatter: [], bodyLines: allLines, lineOffset: 0 };
  }

  let endIdx = -1;
  for (let i = 1; i < Math.min(allLines.length, 200); i++) {
    const trimmed = allLines[i].trim();
    if (trimmed === '---' || trimmed === '...') {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 1) {
    return { frontmatter: [], bodyLines: allLines, lineOffset: 0 };
  }

  const entries: MarkdownFrontmatterEntry[] = [];
  let currentKey: string | null = null;
  let listValues: string[] = [];

  const flushList = () => {
    if (currentKey !== null && listValues.length > 0) {
      entries.push({ key: currentKey, value: listValues.join(', ') });
      currentKey = null;
      listValues = [];
    }
  };

  for (let i = 1; i < endIdx; i++) {
    const raw = allLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const listMatch = /^\s+-\s+(.+)$/.exec(raw);
    if (listMatch && currentKey !== null) {
      listValues.push(stripYamlQuotes(listMatch[1]));
      continue;
    }

    const kvMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (kvMatch) {
      flushList();
      const key = kvMatch[1].trim();
      const val = kvMatch[2].trim();
      if (!val) {
        currentKey = key;
        listValues = [];
      } else {
        let formatted = stripYamlQuotes(val);
        if (formatted.startsWith('[') && formatted.endsWith(']')) {
          formatted = formatted
            .slice(1, -1)
            .split(',')
            .map((x) => stripYamlQuotes(x))
            .filter(Boolean)
            .join(', ');
        }
        entries.push({ key, value: formatted });
      }
    }
  }
  flushList();

  if (entries.length === 0) {
    // Probably a horizontal rule, not valid YAML frontmatter
    return { frontmatter: [], bodyLines: allLines, lineOffset: 0 };
  }

  return {
    frontmatter: entries,
    bodyLines: allLines.slice(endIdx + 1),
    lineOffset: endIdx + 1,
  };
}

function stripYamlQuotes(raw: string): string {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

export function extractMarkdownTitle(source: string, fallbackName?: string): string {
  const normalized = source.replace(/\r\n?/g, '\n');
  const { frontmatter, bodyLines } = parseFrontmatter(normalized);
  const fmTitle = frontmatter.find((e) => e.key.toLowerCase() === 'title')?.value.trim();
  if (fmTitle) return fmTitle;

  let inFence = false;
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h1 = /^#\s+(.+?)\s*#*$/.exec(trimmed);
    if (h1) {
      const plain = stripInlineMarkdownForPlainText(h1[1]);
      if (plain) return plain;
    }
  }
  if (fallbackName) {
    return fallbackName.replace(/\.(md|markdown)$/i, '').trim() || 'Untitled';
  }
  return 'Untitled';
}

export function computeMarkdownStats(source: string): MarkdownStats {
  const normalized = source.replace(/\r\n?/g, '\n');
  const { bodyLines } = parseFrontmatter(normalized);
  const totalLines = normalized.length === 0 ? 0 : normalized.split('\n').length;

  let headings = 0;
  let codeBlocks = 0;
  let tables = 0;
  let taskTotal = 0;
  let taskCompleted = 0;
  let inFence: string | null = null;
  const wordParts: string[] = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (inFence) {
      if (trimmed.startsWith(inFence) && trimmed.replace(new RegExp(`^${inFence[0]}+`), '').trim() === '') {
        inFence = null;
      }
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1];
      codeBlocks++;
      continue;
    }

    if (/^#{1,6}\s+/.test(trimmed)) {
      headings++;
    }

    const taskMatch = /^\s*[-*+]\s+\[([ xX])\]\s+/.exec(line);
    if (taskMatch) {
      taskTotal++;
      if (taskMatch[1].toLowerCase() === 'x') taskCompleted++;
    }

    // Simple table detection (header + separator row)
    if (
      line.includes('|') &&
      i + 1 < bodyLines.length &&
      isTableSeparatorLine(bodyLines[i + 1])
    ) {
      tables++;
    }

    wordParts.push(line);
  }

  const plainForWords = wordParts
    .join(' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~#>|[\](){}]/g, ' ')
    .trim();
  const words = plainForWords ? plainForWords.split(/\s+/).filter(Boolean).length : 0;
  const readingTimeMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));

  return {
    words,
    characters: normalized.length,
    lines: totalLines,
    readingTimeMinutes,
    headings,
    codeBlocks,
    tables,
    taskTotal,
    taskCompleted,
  };
}

/**
 * Toggles a GFM task list item checkbox (`- [ ]` <-> `- [x]`) at the exact 1-based line number.
 */
export function toggleTaskListItemInSource(source: string, oneBasedLine: number): string {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const idx = oneBasedLine - 1;
  if (idx < 0 || idx >= lines.length) return source;
  const line = lines[idx];
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$).*)$/.exec(line);
  if (!m) return source;
  const toggled = m[2] === ' ' ? 'x' : ' ';
  lines[idx] = `${m[1]}${toggled}${m[3]}`;
  return lines.join(eol);
}

// ============================================================================
// Bounded LRU Caches (KaTeX Math & Mermaid Diagrams)
// ============================================================================

class BoundedLRUCache<V> {
  private readonly map = new Map<string, V>();
  hits = 0;
  misses = 0;

  constructor(private readonly maxEntries: number) {}

  get(key: string): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

const KATEX_LRU_CACHE = new BoundedLRUCache<string>(256);
const MERMAID_LRU_CACHE = new BoundedLRUCache<string>(128);

export interface MarkdownRenderCacheStats {
  katexSize: number;
  katexHits: number;
  katexMisses: number;
  mermaidSize: number;
  mermaidHits: number;
  mermaidMisses: number;
}

export function getMarkdownRenderCacheStats(): MarkdownRenderCacheStats {
  return {
    katexSize: KATEX_LRU_CACHE.size,
    katexHits: KATEX_LRU_CACHE.hits,
    katexMisses: KATEX_LRU_CACHE.misses,
    mermaidSize: MERMAID_LRU_CACHE.size,
    mermaidHits: MERMAID_LRU_CACHE.hits,
    mermaidMisses: MERMAID_LRU_CACHE.misses,
  };
}

export function clearMarkdownRenderCaches(): void {
  KATEX_LRU_CACHE.clear();
  MERMAID_LRU_CACHE.clear();
}

// ============================================================================
// LaTeX Math Rendering via KaTeX
// ============================================================================

function renderKatex(tex: string, displayMode: boolean): string {
  const cacheKey = `${displayMode ? '1' : '0'}:${tex}`;
  const cached = KATEX_LRU_CACHE.get(cacheKey);
  if (cached !== undefined) return cached;

  let html: string;
  try {
    html = katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    html = displayMode
      ? `<pre class="md-math-fallback"><code>${escapeHtml(tex)}</code></pre>`
      : `<code class="md-math-fallback">${escapeHtml(tex)}</code>`;
  }
  KATEX_LRU_CACHE.set(cacheKey, html);
  return html;
}

/**
 * Finds the closing `$` for an inline math expression starting at `openIdx`,
 * strictly following Pandoc/GitHub currency-safe rules so `$5 and $10` stays plain text.
 */
function findInlineMathClose(text: string, openIdx: number): number {
  const n = text.length;
  // Opening `$` cannot be followed by whitespace or another `$`
  if (openIdx + 1 >= n) return -1;
  const first = text[openIdx + 1];
  if (first === ' ' || first === '\t' || first === '\n' || first === '$') return -1;

  for (let j = openIdx + 1; j < n; j++) {
    const ch = text[j];
    if (ch === '\\' && j + 1 < n) {
      j += 1;
      continue;
    }
    if (ch === '\n') return -1;
    if (ch === '$') {
      // Closing `$` cannot be preceded by whitespace
      const prev = text[j - 1];
      if (prev === ' ' || prev === '\t') return -1;
      // Closing `$` cannot be immediately followed by a digit (avoids `$5-$10` / `$5/$10` currency)
      const next = j + 1 < n ? text[j + 1] : '';
      if (next >= '0' && next <= '9') return -1;
      // Extra currency guard: if inner text starts with a digit and has whitespace + prose words (e.g., `5 and `)
      const inner = text.slice(openIdx + 1, j);
      if (/^\d+(?:[.,]\d+)?\s+[a-zA-Z]{2,}/.test(inner)) return -1;
      return j;
    }
  }
  return -1;
}

// ============================================================================
// Code Syntax Highlighting HTML
// ============================================================================

function tokenClass(kind: SyntaxTokenKind): string | null {
  switch (kind) {
    case 'plain':
      return null;
    case 'keyword':
      return 'md-tok-kw';
    case 'string':
      return 'md-tok-str';
    case 'comment':
      return 'md-tok-cmt';
    case 'number':
      return 'md-tok-num';
    case 'type':
      return 'md-tok-type';
    case 'annotation':
      return 'md-tok-ann';
  }
}

function renderCodeBlockHtml(codeLines: string[], language: string | null): string {
  const tokenized = tokenizeCodeBlock(codeLines, language);
  const langLabel = language?.trim() || 'text';
  const rowsHtml = tokenized
    .map((lineTokens, idx) => {
      const content =
        lineTokens.length === 0
          ? ' '
          : lineTokens
              .map((tok) => {
                const cls = tokenClass(tok.kind);
                const escaped = escapeHtml(tok.text);
                return cls ? `<span class="${cls}">${escaped}</span>` : escaped;
              })
              .join('');
      return `<div class="md-code-line"><span class="md-code-ln" aria-hidden="true">${idx + 1}</span><span class="md-code-text">${content}</span></div>`;
    })
    .join('');

  return (
    `<div class="md-code-block" data-lang="${escapeHtml(langLabel)}">` +
    `<div class="md-code-header">` +
    `<span class="md-code-lang">${escapeHtml(langLabel)}</span>` +
    `<button type="button" class="md-code-copy-btn" aria-label="Copy code">Copy</button>` +
    `</div>` +
    `<pre class="md-code-pre"><code class="md-code-content">${rowsHtml}</code></pre>` +
    `</div>`
  );
}

// ============================================================================
// Reference Link & Footnote Pre-Pass
// ============================================================================

function extractDefinitions(bodyLines: string[]): {
  cleanedLines: Array<{ text: string; sourceLine: number }>;
  refLinks: Map<string, RefLinkDef>;
  footnoteDefs: Map<string, string>;
} {
  const refLinks = new Map<string, RefLinkDef>();
  const footnoteDefs = new Map<string, string>();
  const cleanedLines: Array<{ text: string; sourceLine: number }> = [];

  let inFenceChar: string | null = null;
  let inFenceLen = 0;

  let i = 0;
  while (i < bodyLines.length) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (inFenceChar) {
      cleanedLines.push({ text: line, sourceLine: i });
      const closeRe = new RegExp(`^${inFenceChar}{${inFenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        inFenceChar = null;
        inFenceLen = 0;
      }
      i++;
      continue;
    }

    const fenceM = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceM) {
      inFenceChar = fenceM[1][0];
      inFenceLen = fenceM[1].length;
      cleanedLines.push({ text: line, sourceLine: i });
      i++;
      continue;
    }

    // Footnote definition: [^id]: text (plus indented continuation lines)
    const fnMatch = /^\[\^([^\]]+)\]:\s*(.*)$/.exec(line);
    if (fnMatch) {
      const fnId = fnMatch[1].trim();
      const parts = [fnMatch[2].trim()];
      i++;
      while (i < bodyLines.length && (/^(?:\s{2,}|\t)/.test(bodyLines[i]) || bodyLines[i].trim() === '')) {
        if (bodyLines[i].trim() === '') {
          // Only include blank line if followed by indented continuation
          if (i + 1 < bodyLines.length && /^(?:\s{2,}|\t)/.test(bodyLines[i + 1])) {
            parts.push('');
            i++;
            continue;
          }
          break;
        }
        parts.push(bodyLines[i].trim());
        i++;
      }
      footnoteDefs.set(fnId, parts.join(' ').trim());
      continue;
    }

    // Reference link definition: [label]: url "optional title"
    const refMatch = /^\s{0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/.exec(
      line
    );
    if (refMatch && !refMatch[1].startsWith('^')) {
      const key = refMatch[1].trim().toLowerCase().replace(/\s+/g, ' ');
      const url = refMatch[2].trim();
      const title = refMatch[3] ?? refMatch[4] ?? refMatch[5];
      if (!refLinks.has(key)) {
        refLinks.set(key, { url, title });
      }
      i++;
      continue;
    }

    cleanedLines.push({ text: line, sourceLine: i });
    i++;
  }

  return { cleanedLines, refLinks, footnoteDefs };
}

// ============================================================================
// Inline Parser
// ============================================================================

const ALLOWED_SIMPLE_TAGS = new Set([
  'u',
  'sup',
  'sub',
  'kbd',
  'mark',
  'del',
  's',
  'em',
  'strong',
  'code',
  'small',
  'ins',
  'abbr',
]);

function renderImageHtml(alt: string, rawSrc: string, title: string | undefined, ctx: ParseContext): string {
  const safeAlt = escapeHtml(alt);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  const check = isSafeImageSrc(rawSrc);

  if (check.kind === 'remote' || check.kind === 'data') {
    return `<img src="${escapeHtml(check.src)}" alt="${safeAlt}"${titleAttr} loading="lazy" class="md-img" />`;
  }
  if (check.kind === 'local') {
    const resolved =
      ctx.options.embeddedAssets?.[check.src] ??
      ctx.options.resolveAssetUrl?.(check.src);
    if (resolved) {
      return `<img src="${escapeHtml(resolved)}" alt="${safeAlt}"${titleAttr} loading="lazy" class="md-img" />`;
    }
    return `<img data-md-local-src="${escapeHtml(check.src)}" alt="${safeAlt}"${titleAttr} class="md-img md-img-pending" />`;
  }
  return `<span class="md-img-blocked">[Image: ${safeAlt || 'blocked'}]</span>`;
}

function renderLinkHtml(labelHtml: string, rawUrl: string, title: string | undefined): string {
  const url = rawUrl.trim();
  if (!isSafeLinkHref(url)) {
    return `<span class="md-link-disabled">${labelHtml}</span>`;
  }
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  if (url.startsWith('#')) {
    const slug = url.slice(1);
    return `<a href="${escapeHtml(url)}" data-md-anchor="${escapeHtml(slug)}"${titleAttr}>${labelHtml}</a>`;
  }
  if (/^https?:\/\//i.test(url)) {
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" data-md-external-href="${escapeHtml(url)}"${titleAttr}>${labelHtml}</a>`;
  }
  if (/^mailto:/i.test(url)) {
    return `<a href="${escapeHtml(url)}"${titleAttr}>${labelHtml}</a>`;
  }
  return `<a href="${escapeHtml(url)}"${titleAttr}>${labelHtml}</a>`;
}

function parseLinkDestination(str: string, startIdx: number): { url: string; title?: string; endIdx: number } | null {
  // startIdx points at '('
  let i = startIdx + 1;
  const n = str.length;
  while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
  if (i >= n) return null;

  let url = '';
  if (str[i] === '<') {
    const closeAngle = str.indexOf('>', i + 1);
    if (closeAngle < 0) return null;
    url = str.slice(i + 1, closeAngle).trim();
    i = closeAngle + 1;
  } else {
    let parenDepth = 0;
    const urlStart = i;
    while (i < n) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < n) {
        i += 2;
        continue;
      }
      if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        if (parenDepth === 0) break;
        parenDepth--;
      } else if (ch === ' ' || ch === '\t') {
        break;
      }
      i++;
    }
    url = unescapeMarkdownEscapes(str.slice(urlStart, i));
  }

  while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
  let title: string | undefined;
  if (i < n && (str[i] === '"' || str[i] === "'")) {
    const quote = str[i];
    i++;
    const tStart = i;
    while (i < n && str[i] !== quote) {
      if (str[i] === '\\' && i + 1 < n) i += 2;
      else i++;
    }
    if (i < n && str[i] === quote) {
      title = unescapeMarkdownEscapes(str.slice(tStart, i));
      i++;
    }
    while (i < n && (str[i] === ' ' || str[i] === '\t')) i++;
  }

  if (i < n && str[i] === ')') {
    return { url, title, endIdx: i + 1 };
  }
  return null;
}

function findMatchingBracket(str: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '\\' && i + 1 < str.length) {
      i++;
      continue;
    }
    if (str[i] === '`') {
      // Skip inline code span inside brackets
      let ticks = 0;
      while (i + ticks < str.length && str[i + ticks] === '`') ticks++;
      const closeCode = str.indexOf('`'.repeat(ticks), i + ticks);
      if (closeCode >= 0) {
        i = closeCode + ticks - 1;
        continue;
      }
    }
    if (str[i] === '[') depth++;
    else if (str[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function parseInline(input: string, ctx: ParseContext): string {
  const n = input.length;
  let i = 0;
  let out = '';

  const findClosingToken = (token: string, from: number): number => {
    let j = from;
    while (j + token.length <= n) {
      if (input[j] === '\\' && j + 1 < n) {
        j += 2;
        continue;
      }
      if (input[j] === '`') {
        let ticks = 0;
        while (j + ticks < n && input[j + ticks] === '`') ticks++;
        const closeCode = input.indexOf('`'.repeat(ticks), j + ticks);
        if (closeCode >= 0) {
          j = closeCode + ticks;
          continue;
        }
      }
      if (input.startsWith(token, j)) {
        return j;
      }
      j++;
    }
    return -1;
  };

  while (i < n) {
    const ch = input[i];

    // 1. Backslash escape
    if (ch === '\\' && i + 1 < n) {
      const next = input[i + 1];
      if (next === '\n') {
        out += '<br />';
        i += 2;
        continue;
      }
      if ('\\`*_{}[]()#+-.!~|<>:$'.includes(next)) {
        out += escapeHtml(next);
        i += 2;
        continue;
      }
    }

    // 2. Hard line break (two+ spaces before \n)
    if (ch === ' ' && input[i + 1] === ' ') {
      let sp = i;
      while (sp < n && input[sp] === ' ') sp++;
      if (input[sp] === '\n') {
        out += '<br />';
        i = sp + 1;
        continue;
      }
    }

    // 3. Inline code span (single or multi-backtick)
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < n && input[i + ticks] === '`') ticks++;
      const delim = '`'.repeat(ticks);
      const closeIdx = input.indexOf(delim, i + ticks);
      if (closeIdx >= 0) {
        let code = input.slice(i + ticks, closeIdx);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        out += `<code class="md-inline-code">${escapeHtml(code)}</code>`;
        i = closeIdx + ticks;
        continue;
      }
    }

    // 4. Display math inline `$$...$$`
    if (ch === '$' && input[i + 1] === '$') {
      const closeIdx = input.indexOf('$$', i + 2);
      if (closeIdx > i + 2) {
        const tex = input.slice(i + 2, closeIdx);
        out += `<span class="md-math-inline-display">${renderKatex(tex, true)}</span>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 5. Inline math `$...$` (currency-safe!)
    if (ch === '$' && input[i + 1] !== '$') {
      const closeIdx = findInlineMathClose(input, i);
      if (closeIdx > i + 1) {
        const tex = input.slice(i + 1, closeIdx);
        out += `<span class="md-math-inline">${renderKatex(tex, false)}</span>`;
        i = closeIdx + 1;
        continue;
      }
    }

    // 6. Image `![alt](url)` or `![alt][ref]`
    if (ch === '!' && input[i + 1] === '[') {
      const closeBracket = findMatchingBracket(input, i + 1);
      if (closeBracket > i + 1) {
        const alt = unescapeMarkdownEscapes(input.slice(i + 2, closeBracket));
        if (input[closeBracket + 1] === '(') {
          const dest = parseLinkDestination(input, closeBracket + 1);
          if (dest) {
            out += renderImageHtml(alt, dest.url, dest.title, ctx);
            i = dest.endIdx;
            continue;
          }
        } else if (input[closeBracket + 1] === '[') {
          const closeRef = input.indexOf(']', closeBracket + 2);
          if (closeRef >= 0) {
            const refKey = (input.slice(closeBracket + 2, closeRef) || alt)
              .trim()
              .toLowerCase()
              .replace(/\s+/g, ' ');
            const def = ctx.refLinks.get(refKey);
            if (def) {
              out += renderImageHtml(alt, def.url, def.title, ctx);
              i = closeRef + 1;
              continue;
            }
          }
        }
      }
    }

    // 7. Footnote reference `[^id]`
    if (ch === '[' && input[i + 1] === '^') {
      const closeBr = input.indexOf(']', i + 2);
      if (closeBr > i + 2) {
        const fnId = input.slice(i + 2, closeBr).trim();
        if (ctx.footnoteDefs.has(fnId)) {
          let fnNum = ctx.usedFootnotes.indexOf(fnId) + 1;
          if (fnNum === 0) {
            ctx.usedFootnotes.push(fnId);
            fnNum = ctx.usedFootnotes.length;
          }
          const safeId = escapeHtml(fnId.replace(/[^A-Za-z0-9_-]/g, '-'));
          out += `<sup class="md-fn-ref"><a href="#fn-${safeId}" id="fnref-${safeId}" data-md-anchor="fn-${safeId}">[${fnNum}]</a></sup>`;
          i = closeBr + 1;
          continue;
        }
      }
    }

    // 8. Link `[text](url)` or reference `[text][ref]` / `[text][]`
    if (ch === '[') {
      const closeBracket = findMatchingBracket(input, i);
      if (closeBracket > i) {
        const innerRaw = input.slice(i + 1, closeBracket);
        if (input[closeBracket + 1] === '(') {
          const dest = parseLinkDestination(input, closeBracket + 1);
          if (dest) {
            out += renderLinkHtml(parseInline(innerRaw, ctx), dest.url, dest.title);
            i = dest.endIdx;
            continue;
          }
        } else if (input[closeBracket + 1] === '[') {
          const closeRef = input.indexOf(']', closeBracket + 2);
          if (closeRef >= 0) {
            const refKey = (input.slice(closeBracket + 2, closeRef) || innerRaw)
              .trim()
              .toLowerCase()
              .replace(/\s+/g, ' ');
            const def = ctx.refLinks.get(refKey);
            if (def) {
              out += renderLinkHtml(parseInline(innerRaw, ctx), def.url, def.title);
              i = closeRef + 1;
              continue;
            }
          }
        } else {
          // Shortcut reference link `[ref]`
          const refKey = innerRaw.trim().toLowerCase().replace(/\s+/g, ' ');
          const def = ctx.refLinks.get(refKey);
          if (def) {
            out += renderLinkHtml(parseInline(innerRaw, ctx), def.url, def.title);
            i = closeBracket + 1;
            continue;
          }
        }
      }
    }

    // 9. Autolinks `<https://...>` or `<email@host>` & Safe Inline HTML tags
    if (ch === '<') {
      // Autolink URL
      const autoUrl = /^<(https?:\/\/[^\s<>]+)>/i.exec(input.slice(i));
      if (autoUrl) {
        out += renderLinkHtml(escapeHtml(autoUrl[1]), autoUrl[1], undefined);
        i += autoUrl[0].length;
        continue;
      }
      // Autolink Email
      const autoEmail = /^<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(input.slice(i));
      if (autoEmail) {
        out += renderLinkHtml(escapeHtml(autoEmail[1]), `mailto:${autoEmail[1]}`, undefined);
        i += autoEmail[0].length;
        continue;
      }
      // Safe `<br>` / `<br/>`
      const brM = /^<br\s*\/?>/i.exec(input.slice(i));
      if (brM) {
        out += '<br />';
        i += brM[0].length;
        continue;
      }
      // Safe simple open/close tags: <u>, <sup>, <sub>, <kbd>, <mark>, <del>, <s>, <em>, <strong>, <code>
      const simpleTagM = /^<(\/)?([a-zA-Z]+)\s*>/i.exec(input.slice(i));
      if (simpleTagM && ALLOWED_SIMPLE_TAGS.has(simpleTagM[2].toLowerCase())) {
        const closing = simpleTagM[1] ? '/' : '';
        out += `<${closing}${simpleTagM[2].toLowerCase()}>`;
        i += simpleTagM[0].length;
        continue;
      }
      // Safe inline `<img ...>` tag
      const imgTagM = /^<img\b([^>]*?)\/?\s*>/i.exec(input.slice(i));
      if (imgTagM) {
        const attrs = imgTagM[1];
        const srcM = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const altM = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const titleM = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const srcVal = srcM?.[1] ?? srcM?.[2] ?? '';
        const altVal = altM?.[1] ?? altM?.[2] ?? '';
        const titleVal = titleM?.[1] ?? titleM?.[2];
        out += renderImageHtml(altVal, srcVal, titleVal, ctx);
        i += imgTagM[0].length;
        continue;
      }
      // Safe inline `<a href="...">` / `</a>`
      const aOpenM = /^<a\b([^>]*?)>/i.exec(input.slice(i));
      if (aOpenM) {
        const hrefM = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(aOpenM[1]);
        const titleM = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(aOpenM[1]);
        const hrefVal = hrefM?.[1] ?? hrefM?.[2] ?? '';
        const closeA = input.slice(i + aOpenM[0].length).search(/<\/a>/i);
        if (hrefVal && closeA >= 0) {
          const innerStart = i + aOpenM[0].length;
          const inner = input.slice(innerStart, innerStart + closeA);
          out += renderLinkHtml(parseInline(inner, ctx), hrefVal, titleM?.[1] ?? titleM?.[2]);
          i = innerStart + closeA + 4;
          continue;
        }
      }
      // Strip dangerous `<script>...</script>` / `<iframe>...</iframe>` completely
      const dangerousM =
        /^<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1\s*>/i.exec(input.slice(i));
      if (dangerousM) {
        i += dangerousM[0].length;
        continue;
      }
    }

    // 10. Bare GFM URL autolink (`https://...` or `http://...`)
    if (
      (input.startsWith('https://', i) || input.startsWith('http://', i)) &&
      (i === 0 || /[\s([{"']/.test(input[i - 1]))
    ) {
      const bareM = /^(https?:\/\/[^\s<>()[\]"']+)/i.exec(input.slice(i));
      if (bareM) {
        let url = bareM[1];
        // Trim trailing punctuation like .,;:!?
        while (url.length > 8 && /[.,;:!?]$/.test(url)) {
          url = url.slice(0, -1);
        }
        out += renderLinkHtml(escapeHtml(url), url, undefined);
        i += url.length;
        continue;
      }
    }

    // 11. Bold + Italic `***...***` or `___...___`
    if (input.startsWith('***', i) && input[i + 3] !== ' ') {
      const closeIdx = findClosingToken('***', i + 3);
      if (closeIdx > i + 3 && input[closeIdx - 1] !== ' ') {
        out += `<strong><em>${parseInline(input.slice(i + 3, closeIdx), ctx)}</em></strong>`;
        i = closeIdx + 3;
        continue;
      }
    }
    if (input.startsWith('___', i) && (i === 0 || !isWordChar(input[i - 1])) && input[i + 3] !== ' ') {
      const closeIdx = findClosingToken('___', i + 3);
      if (closeIdx > i + 3 && input[closeIdx - 1] !== ' ') {
        out += `<strong><em>${parseInline(input.slice(i + 3, closeIdx), ctx)}</em></strong>`;
        i = closeIdx + 3;
        continue;
      }
    }

    // 12. Bold `**...**` or `__...__`
    if (input.startsWith('**', i) && input[i + 2] !== ' ') {
      const closeIdx = findClosingToken('**', i + 2);
      if (closeIdx > i + 2 && input[closeIdx - 1] !== ' ') {
        out += `<strong>${parseInline(input.slice(i + 2, closeIdx), ctx)}</strong>`;
        i = closeIdx + 2;
        continue;
      }
    }
    if (input.startsWith('__', i) && (i === 0 || !isWordChar(input[i - 1])) && input[i + 2] !== ' ') {
      const closeIdx = findClosingToken('__', i + 2);
      if (
        closeIdx > i + 2 &&
        input[closeIdx - 1] !== ' ' &&
        (closeIdx + 2 >= n || !isWordChar(input[closeIdx + 2]))
      ) {
        out += `<strong>${parseInline(input.slice(i + 2, closeIdx), ctx)}</strong>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 13. Strikethrough `~~...~~`
    if (input.startsWith('~~', i) && input[i + 2] !== ' ') {
      const closeIdx = findClosingToken('~~', i + 2);
      if (closeIdx > i + 2 && input[closeIdx - 1] !== ' ') {
        out += `<del>${parseInline(input.slice(i + 2, closeIdx), ctx)}</del>`;
        i = closeIdx + 2;
        continue;
      }
    }

    // 14. Italic `*...*`
    if (ch === '*' && input[i + 1] !== '*' && i + 1 < n && input[i + 1] !== ' ') {
      let j = i + 1;
      let closeIdx = -1;
      while (j < n) {
        if (input[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (input[j] === '`') {
          const c = input.indexOf('`', j + 1);
          if (c >= 0) {
            j = c + 1;
            continue;
          }
        }
        if (input[j] === '*') {
          if (input[j + 1] === '*') {
            j += 2;
            continue;
          }
          if (j > i + 1 && input[j - 1] !== ' ') {
            closeIdx = j;
            break;
          }
        }
        j++;
      }
      if (closeIdx > i + 1) {
        out += `<em>${parseInline(input.slice(i + 1, closeIdx), ctx)}</em>`;
        i = closeIdx + 1;
        continue;
      }
    }

    // 15. Italic `_..._` (word-boundary safe so `snake_case` stays literal)
    if (ch === '_' && (i === 0 || !isWordChar(input[i - 1])) && i + 1 < n && input[i + 1] !== ' ' && input[i + 1] !== '_') {
      let j = i + 1;
      let closeIdx = -1;
      while (j < n) {
        if (input[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (input[j] === '_') {
          const nextIsWord = j + 1 < n && isWordChar(input[j + 1]);
          if (!nextIsWord && j > i + 1 && input[j - 1] !== ' ') {
            closeIdx = j;
            break;
          }
        }
        j++;
      }
      if (closeIdx > i + 1) {
        out += `<em>${parseInline(input.slice(i + 1, closeIdx), ctx)}</em>`;
        i = closeIdx + 1;
        continue;
      }
    }

    // Plain character
    if (ch === '\n') {
      out += '\n';
    } else {
      out += escapeHtml(ch);
    }
    i++;
  }

  return out;
}

// ============================================================================
// Block Parser
// ============================================================================

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  // Must have at least one pipe or be a valid multi-column GFM separator
  if (!trimmed.includes('|')) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed) ||
    /^\|(\s*:?-{3,}:?\s*\|)+$/.test(trimmed);
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignments(sepLine: string): Array<'left' | 'center' | 'right' | null> {
  return splitTableCells(sepLine).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function isHorizontalRule(trimmed: string): boolean {
  return /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed.replace(/\s+/g, '')) && trimmed.replace(/\s+/g, '').length >= 3;
}

function getIndentWidth(line: string): number {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ' ') w += 1;
    else if (line[i] === '\t') w += 2;
    else break;
  }
  return w;
}

interface ListMarkerInfo {
  indent: number;
  ordered: boolean;
  startNum: number;
  isTask: boolean;
  checked: boolean;
  content: string;
}

function matchListMarker(line: string): ListMarkerInfo | null {
  const indent = getIndentWidth(line);
  const rest = line.trimStart();

  const ulTask = /^[-*+]\s+\[([ xX])\](?:\s+(.*)|$)/.exec(rest);
  if (ulTask) {
    return {
      indent,
      ordered: false,
      startNum: 1,
      isTask: true,
      checked: ulTask[1].toLowerCase() === 'x',
      content: ulTask[2] ?? '',
    };
  }
  const olTask = /^(\d{1,6})[.)]\s+\[([ xX])\](?:\s+(.*)|$)/.exec(rest);
  if (olTask) {
    return {
      indent,
      ordered: true,
      startNum: Number(olTask[1]) || 1,
      isTask: true,
      checked: olTask[2].toLowerCase() === 'x',
      content: olTask[3] ?? '',
    };
  }
  const ul = /^[-*+]\s+(.*)$/.exec(rest);
  if (ul) {
    return {
      indent,
      ordered: false,
      startNum: 1,
      isTask: false,
      checked: false,
      content: ul[1],
    };
  }
  const ol = /^(\d{1,6})[.)]\s+(.*)$/.exec(rest);
  if (ol) {
    return {
      indent,
      ordered: true,
      startNum: Number(ol[1]) || 1,
      isTask: false,
      checked: false,
      content: ol[2],
    };
  }
  return null;
}

const ALERT_META: Record<string, { label: string; cls: string; iconSvg: string }> = {
  NOTE: {
    label: 'Note',
    cls: 'md-alert-note',
    iconSvg:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.5" r="0.8" fill="currentColor" stroke="none"/></svg>',
  },
  TIP: {
    label: 'Tip',
    cls: 'md-alert-tip',
    iconSvg:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.7.5 1 1.2 1 2.3h6c0-1.1.3-1.8 1-2.3A7 7 0 0 0 12 2z"/></svg>',
  },
  IMPORTANT: {
    label: 'Important',
    cls: 'md-alert-important',
    iconSvg:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><circle cx="12" cy="14" r="0.8" fill="currentColor" stroke="none"/></svg>',
  },
  WARNING: {
    label: 'Warning',
    cls: 'md-alert-warning',
    iconSvg:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><circle cx="12" cy="17" r="0.8" fill="currentColor" stroke="none"/></svg>',
  },
  CAUTION: {
    label: 'Caution',
    cls: 'md-alert-caution',
    iconSvg:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="7.9 2 16.1 2 22 7.9 22 16.1 16.1 22 7.9 22 2 16.1 2 7.9 7.9 2"/><path d="M12 8v4"/><circle cx="12" cy="16" r="0.8" fill="currentColor" stroke="none"/></svg>',
  },
};

function parseBlocks(
  lines: Array<{ text: string; sourceLine: number }>,
  lineOffset: number,
  ctx: ParseContext
): string {
  const parts: string[] = [];
  let i = 0;
  const n = lines.length;

  const isBlockStarter = (idx: number): boolean => {
    if (idx >= n) return false;
    const raw = lines[idx].text;
    const trimmed = raw.trim();
    if (!trimmed) return true;
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
    if (trimmed.startsWith('$$')) return true;
    if (trimmed.startsWith('>')) return true;
    if (isHorizontalRule(trimmed)) return true;
    if (matchListMarker(raw) !== null) return true;
    if (/^<\/?(details|summary)\b/i.test(trimmed)) return true;
    if (raw.includes('|') && idx + 1 < n && isTableSeparatorLine(lines[idx + 1].text)) return true;
    return false;
  };

  while (i < n) {
    const rawLine = lines[i].text;
    const trimmed = rawLine.trim();
    const oneBasedLine = lines[i].sourceLine + lineOffset + 1;

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fenceM = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceM) {
      const fenceChar = fenceM[1][0];
      const fenceLen = fenceM[1].length;
      const infoStr = fenceM[2].trim();
      const lang = infoStr.split(/\s+/)[0] || null;
      const closeRe = new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`);
      i++;
      const codeLines: string[] = [];
      while (i < n && !closeRe.test(lines[i].text.trim())) {
        codeLines.push(lines[i].text);
        i++;
      }
      if (i < n) i++; // consume closing fence

      ctx.codeBlockCount++;
      const lowLang = (lang ?? '').toLowerCase();
      if (lowLang === 'math' || lowLang === 'latex' || lowLang === 'tex') {
        parts.push(`<div class="md-math-block">${renderKatex(codeLines.join('\n'), true)}</div>`);
      } else if (lowLang === 'mermaid') {
        const mermaidSource = codeLines.join('\n');
        const mermaidCacheKey = `${ctx.theme}\0${mermaidSource}`;
        let mermaidHtml = MERMAID_LRU_CACHE.get(mermaidCacheKey);
        if (mermaidHtml === undefined) {
          const rendered = renderMermaidToSVG(mermaidSource, { theme: ctx.theme });
          if (rendered.isFallback) {
            mermaidHtml =
              `<div class="md-mermaid-fallback">` +
              `<div class="md-mermaid-fallback-banner">Mermaid diagram preview unavailable — showing source</div>` +
              renderCodeBlockHtml(codeLines, 'mermaid') +
              `</div>`;
          } else {
            mermaidHtml = `<div class="md-mermaid-block" data-diagram-type="${escapeHtml(rendered.diagramType)}">${rendered.svg}</div>`;
          }
          MERMAID_LRU_CACHE.set(mermaidCacheKey, mermaidHtml);
        }
        parts.push(mermaidHtml);
      } else {
        parts.push(renderCodeBlockHtml(codeLines, lang));
      }
      continue;
    }

    // 2. Display Math Block `$$...$$`
    if (trimmed.startsWith('$$')) {
      const afterOpen = trimmed.slice(2);
      // Single-line `$$ expr $$`
      if (afterOpen.trim().endsWith('$$') && afterOpen.trim().length > 2) {
        const inner = afterOpen.trim().slice(0, -2);
        parts.push(`<div class="md-math-block">${renderKatex(inner, true)}</div>`);
        i++;
        continue;
      }
      // Multi-line `$$ ... $$`
      const mathLines: string[] = [];
      if (afterOpen.trim().length > 0) mathLines.push(afterOpen);
      i++;
      while (i < n) {
        const curT = lines[i].text.trim();
        if (curT === '$$') {
          i++;
          break;
        }
        if (curT.endsWith('$$')) {
          mathLines.push(lines[i].text.replace(/\$\$\s*$/, ''));
          i++;
          break;
        }
        mathLines.push(lines[i].text);
        i++;
      }
      parts.push(`<div class="md-math-block">${renderKatex(mathLines.join('\n'), true)}</div>`);
      continue;
    }

    // 3. ATX Heading (`#` .. `######`)
    const atxM = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmed);
    if (atxM) {
      const level = atxM[1].length;
      const rawTitle = atxM[2].trim();
      const plainTitle = stripInlineMarkdownForPlainText(rawTitle);
      const id = allocateHeadingSlug(plainTitle, ctx.slugCounts);
      ctx.headings.push({ id, level, text: plainTitle, line: oneBasedLine });
      parts.push(
        `<h${level} id="${escapeHtml(id)}" data-source-line="${oneBasedLine}" class="md-heading md-h${level}">` +
          `${parseInline(rawTitle, ctx)}` +
          `<a class="md-heading-anchor" href="#${escapeHtml(id)}" data-md-anchor="${escapeHtml(id)}" aria-label="Link to ${escapeHtml(plainTitle)}">#</a>` +
          `</h${level}>`
      );
      i++;
      continue;
    }

    // 4. Horizontal Rule (`---`, `***`, `___`)
    if (isHorizontalRule(trimmed)) {
      parts.push('<hr class="md-hr" />');
      i++;
      continue;
    }

    // 5. Blockquote & GitHub Alerts (`> ...`)
    if (trimmed.startsWith('>')) {
      const bqLines: Array<{ text: string; sourceLine: number }> = [];
      while (i < n) {
        const t = lines[i].text.trim();
        if (t.startsWith('>')) {
          const stripped = lines[i].text.replace(/^\s*>\s?/, '');
          bqLines.push({ text: stripped, sourceLine: lines[i].sourceLine });
          i++;
        } else {
          break;
        }
      }

      const firstBq = bqLines[0]?.text.trim() ?? '';
      const alertM = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec(firstBq);
      if (alertM) {
        const key = alertM[1].toUpperCase();
        const meta = ALERT_META[key];
        const innerHtml = parseBlocks(bqLines.slice(1), lineOffset, ctx);
        parts.push(
          `<div class="md-alert ${meta.cls}" role="note">` +
            `<div class="md-alert-title">${meta.iconSvg}<span>${meta.label}</span></div>` +
            `<div class="md-alert-body">${innerHtml}</div>` +
            `</div>`
        );
      } else {
        const innerHtml = parseBlocks(bqLines, lineOffset, ctx);
        parts.push(`<blockquote class="md-blockquote">${innerHtml}</blockquote>`);
      }
      continue;
    }

    // 6. GFM Table
    if (rawLine.includes('|') && i + 1 < n && isTableSeparatorLine(lines[i + 1].text)) {
      const headerCells = splitTableCells(rawLine);
      const alignments = parseTableAlignments(lines[i + 1].text);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < n && lines[i].text.trim().length > 0 && lines[i].text.includes('|')) {
        bodyRows.push(splitTableCells(lines[i].text));
        i++;
      }
      ctx.tableCount++;
      const colCount = Math.max(headerCells.length, alignments.length);
      const alignAttr = (colIdx: number) => {
        const a = alignments[colIdx];
        return a ? ` style="text-align:${a}"` : '';
      };
      const theadHtml =
        `<thead><tr>` +
        Array.from({ length: colCount }, (_, c) => `<th${alignAttr(c)}>${parseInline(headerCells[c] ?? '', ctx)}</th>`).join('') +
        `</tr></thead>`;
      const tbodyHtml =
        `<tbody>` +
        bodyRows
          .map(
            (row) =>
              `<tr>` +
              Array.from(
                { length: colCount },
                (_, c) => `<td${alignAttr(c)}>${parseInline(row[c] ?? '', ctx)}</td>`
              ).join('') +
              `</tr>`
          )
          .join('') +
        `</tbody>`;
      parts.push(`<div class="md-table-wrap"><table class="md-table">${theadHtml}${tbodyHtml}</table></div>`);
      continue;
    }

    // 7. Lists (Nested ul / ol / GFM task lists)
    const firstList = matchListMarker(rawLine);
    if (firstList) {
      const listResult = parseListBlock(lines, i, firstList.indent, firstList.ordered, lineOffset, ctx);
      parts.push(listResult.html);
      i = listResult.nextIndex;
      continue;
    }

    // 8. Safe `<details>` / `<summary>` structural HTML
    const detailsM = /^<details(\s+open)?\s*>$/i.exec(trimmed);
    if (detailsM) {
      parts.push(`<details class="md-details"${detailsM[1] ? ' open' : ''}>`);
      i++;
      continue;
    }
    if (/^<\/details>$/i.test(trimmed)) {
      parts.push('</details>');
      i++;
      continue;
    }
    const summaryM = /^<summary>(.*)<\/summary>$/i.exec(trimmed);
    if (summaryM) {
      parts.push(`<summary class="md-summary">${parseInline(summaryM[1], ctx)}</summary>`);
      i++;
      continue;
    }

    // 9. Setext heading (`Heading\n===` or `Heading\n---`)
    if (i + 1 < n) {
      const nextTrim = lines[i + 1].text.trim();
      if (/^={3,}$/.test(nextTrim) || /^-{3,}$/.test(nextTrim)) {
        const level = nextTrim.startsWith('=') ? 1 : 2;
        const plainTitle = stripInlineMarkdownForPlainText(trimmed);
        const id = allocateHeadingSlug(plainTitle, ctx.slugCounts);
        ctx.headings.push({ id, level, text: plainTitle, line: oneBasedLine });
        parts.push(
          `<h${level} id="${escapeHtml(id)}" data-source-line="${oneBasedLine}" class="md-heading md-h${level}">` +
            `${parseInline(trimmed, ctx)}` +
            `<a class="md-heading-anchor" href="#${escapeHtml(id)}" data-md-anchor="${escapeHtml(id)}" aria-label="Link to ${escapeHtml(plainTitle)}">#</a>` +
            `</h${level}>`
        );
        i += 2;
        continue;
      }
    }

    // 10. Paragraph
    const paraLines: string[] = [rawLine];
    i++;
    while (i < n && !isBlockStarter(i)) {
      // Stop if next line is Setext underline for the current last line
      if (i + 1 < n && (/^={3,}$/.test(lines[i + 1].text.trim()) || /^-{3,}$/.test(lines[i + 1].text.trim()))) {
        break;
      }
      paraLines.push(lines[i].text);
      i++;
    }
    const joined = paraLines.join('\n').trim();
    if (joined) {
      parts.push(`<p class="md-p">${parseInline(joined, ctx)}</p>`);
    }
  }

  return parts.join('\n');
}

function parseListBlock(
  lines: Array<{ text: string; sourceLine: number }>,
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
  lineOffset: number,
  ctx: ParseContext
): { html: string; nextIndex: number } {
  const n = lines.length;
  let i = startIndex;
  const firstMarker = matchListMarker(lines[i].text)!;
  const startAttr = ordered && firstMarker.startNum !== 1 ? ` start="${firstMarker.startNum}"` : '';
  const tag = ordered ? 'ol' : 'ul';
  const itemsHtml: string[] = [];
  let hasAnyTask = false;

  while (i < n) {
    // Allow single blank line between list items if next non-blank line continues same list level
    if (lines[i].text.trim() === '') {
      let peek = i + 1;
      while (peek < n && lines[peek].text.trim() === '') peek++;
      if (peek >= n) break;
      const peekMarker = matchListMarker(lines[peek].text);
      if (peekMarker && peekMarker.indent === baseIndent && peekMarker.ordered === ordered) {
        i = peek;
      } else if (peekMarker && peekMarker.indent > baseIndent) {
        i = peek;
      } else {
        break;
      }
    }

    const marker = matchListMarker(lines[i].text);
    if (!marker || marker.indent < baseIndent || (marker.indent === baseIndent && marker.ordered !== ordered)) {
      break;
    }

    const itemLine = lines[i].sourceLine + lineOffset + 1;
    const itemContentLines: string[] = [marker.content];
    const nestedParts: string[] = [];
    i++;

    // Gather continuation lines & nested sub-lists belonging to this list item
    while (i < n) {
      const nextRaw = lines[i].text;
      const nextTrim = nextRaw.trim();
      if (nextTrim === '') {
        let peek = i + 1;
        while (peek < n && lines[peek].text.trim() === '') peek++;
        if (peek < n) {
          const peekMarker = matchListMarker(lines[peek].text);
          if (peekMarker && peekMarker.indent > baseIndent) {
            i = peek;
            continue;
          }
          if (!peekMarker && getIndentWidth(lines[peek].text) > baseIndent) {
            i = peek;
            continue;
          }
        }
        break;
      }

      const subMarker = matchListMarker(nextRaw);
      if (subMarker) {
        if (subMarker.indent > baseIndent) {
          const sub = parseListBlock(lines, i, subMarker.indent, subMarker.ordered, lineOffset, ctx);
          nestedParts.push(sub.html);
          i = sub.nextIndex;
          continue;
        }
        // Sibling or parent item
        break;
      }

      // Continuation text line (indented past baseIndent, or lazy continuation)
      if (getIndentWidth(nextRaw) > baseIndent) {
        itemContentLines.push(nextTrim);
        i++;
      } else {
        break;
      }
    }

    const renderedText = parseInline(itemContentLines.join('\n'), ctx);
    const nestedHtml = nestedParts.join('\n');

    if (marker.isTask) {
      hasAnyTask = true;
      ctx.taskTotal++;
      if (marker.checked) ctx.taskCompleted++;
      const checkedAttr = marker.checked ? ' checked' : '';
      itemsHtml.push(
        `<li class="md-task-item${marker.checked ? ' is-checked' : ''}" data-task-line="${itemLine}">` +
          `<label class="md-task-label">` +
          `<input type="checkbox" class="md-task-checkbox" data-task-line="${itemLine}"${checkedAttr} />` +
          `<span class="md-task-text">${renderedText}</span>` +
          `</label>${nestedHtml}</li>`
      );
    } else {
      itemsHtml.push(`<li class="md-li">${renderedText}${nestedHtml}</li>`);
    }
  }

  const cls = `md-list ${ordered ? 'md-ol' : 'md-ul'}${hasAnyTask ? ' md-task-list' : ''}`;
  return {
    html: `<${tag} class="${cls}"${startAttr}>${itemsHtml.join('')}</${tag}>`,
    nextIndex: i,
  };
}

// ============================================================================
// Main Render Entry Point
// ============================================================================

function computeWordAndLineStats(
  normalized: string,
  bodyLines: string[],
  lineOffset: number
): Pick<MarkdownStats, 'words' | 'characters' | 'lines' | 'readingTimeMinutes'> {
  const totalLines = normalized.length === 0 ? 0 : lineOffset + bodyLines.length;
  let inFence: string | null = null;
  const wordParts: string[] = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (inFence) {
      if (trimmed.startsWith(inFence) && trimmed.replace(new RegExp(`^${inFence[0]}+`), '').trim() === '') {
        inFence = null;
      }
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1];
      continue;
    }

    wordParts.push(line);
  }

  const plainForWords = wordParts
    .join(' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~#>|[\](){}]/g, ' ')
    .trim();
  const words = plainForWords ? plainForWords.split(/\s+/).filter(Boolean).length : 0;
  const readingTimeMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));

  return {
    words,
    characters: normalized.length,
    lines: totalLines,
    readingTimeMinutes,
  };
}

/**
 * Lightweight metadata-only pass (frontmatter, outline headings, and document stats)
 * without inline HTML parsing, KaTeX math, Mermaid SVGs, syntax highlighting, or sanitization.
 * Used while the Markdown workspace is in Edit-only mode.
 */
export function extractMarkdownMetadata(
  source: string
): Omit<MarkdownRenderResult, 'html'> {
  const normalized = source.replace(/\r\n?/g, '\n');
  const { frontmatter, bodyLines, lineOffset } = parseFrontmatter(normalized);
  const totalLines = normalized.length === 0 ? 0 : lineOffset + bodyLines.length;

  const headings: MarkdownHeading[] = [];
  const slugCounts = new Map<string, number>();
  let codeBlocks = 0;
  let tables = 0;
  let taskTotal = 0;
  let taskCompleted = 0;
  let inFence: string | null = null;
  const wordParts: string[] = [];

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (inFence) {
      if (trimmed.startsWith(inFence) && trimmed.replace(new RegExp(`^${inFence[0]}+`), '').trim() === '') {
        inFence = null;
      }
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1];
      codeBlocks++;
      continue;
    }

    const oneBasedLine = i + lineOffset + 1;

    // ATX Heading
    const atxM = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmed);
    if (atxM) {
      const level = atxM[1].length;
      const plainTitle = stripInlineMarkdownForPlainText(atxM[2].trim());
      const id = allocateHeadingSlug(plainTitle, slugCounts);
      headings.push({ id, level, text: plainTitle, line: oneBasedLine });
    } else if (
      trimmed.length > 0 &&
      !trimmed.startsWith('>') &&
      !isHorizontalRule(trimmed) &&
      matchListMarker(line) === null &&
      i + 1 < bodyLines.length
    ) {
      const nextTrim = bodyLines[i + 1].trim();
      if (/^={3,}$/.test(nextTrim) || /^-{3,}$/.test(nextTrim)) {
        const level = nextTrim.startsWith('=') ? 1 : 2;
        const plainTitle = stripInlineMarkdownForPlainText(trimmed);
        const id = allocateHeadingSlug(plainTitle, slugCounts);
        headings.push({ id, level, text: plainTitle, line: oneBasedLine });
      }
    }

    const taskMatch = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+/.exec(line);
    if (taskMatch) {
      taskTotal++;
      if (taskMatch[1].toLowerCase() === 'x') taskCompleted++;
    }

    if (
      line.includes('|') &&
      i + 1 < bodyLines.length &&
      isTableSeparatorLine(bodyLines[i + 1])
    ) {
      tables++;
    }

    wordParts.push(line);
  }

  const plainForWords = wordParts
    .join(' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~#>|[\](){}]/g, ' ')
    .trim();
  const words = plainForWords ? plainForWords.split(/\s+/).filter(Boolean).length : 0;
  const readingTimeMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 200));

  return {
    frontmatter,
    headings,
    stats: {
      words,
      characters: normalized.length,
      lines: totalLines,
      readingTimeMinutes,
      headings: headings.length,
      codeBlocks,
      tables,
      taskTotal,
      taskCompleted,
    },
  };
}

export function renderMarkdownDocument(
  source: string,
  options: MarkdownRenderOptions = {}
): MarkdownRenderResult {
  const normalized = source.replace(/\r\n?/g, '\n');
  const { frontmatter, bodyLines, lineOffset } = parseFrontmatter(normalized);
  const { cleanedLines, refLinks, footnoteDefs } = extractDefinitions(bodyLines);

  const ctx: ParseContext = {
    options,
    theme: options.theme ?? 'light',
    refLinks,
    footnoteDefs,
    usedFootnotes: [],
    headings: [],
    slugCounts: new Map(),
    codeBlockCount: 0,
    tableCount: 0,
    taskTotal: 0,
    taskCompleted: 0,
  };

  let html = parseBlocks(cleanedLines, lineOffset, ctx);

  // Append Footnotes section if any footnotes were referenced
  if (ctx.usedFootnotes.length > 0) {
    const fnItems = ctx.usedFootnotes
      .map((fnId) => {
        const defText = ctx.footnoteDefs.get(fnId) ?? '';
        const safeId = escapeHtml(fnId.replace(/[^A-Za-z0-9_-]/g, '-'));
        return (
          `<li id="fn-${safeId}" class="md-footnote-item">` +
          `<span>${parseInline(defText, ctx)}</span> ` +
          `<a href="#fnref-${safeId}" data-md-anchor="fnref-${safeId}" class="md-footnote-backref" aria-label="Back to reference">↩</a>` +
          `</li>`
        );
      })
      .join('');
    html += `\n<section class="md-footnotes"><hr class="md-hr" /><ol class="md-footnotes-list">${fnItems}</ol></section>`;
  }

  const sanitizedHtml = sanitizeHtml(html);

  const wordAndLineStats = computeWordAndLineStats(normalized, bodyLines, lineOffset);
  const stats: MarkdownStats = {
    ...wordAndLineStats,
    headings: ctx.headings.length,
    codeBlocks: ctx.codeBlockCount,
    tables: ctx.tableCount,
    taskTotal: ctx.taskTotal,
    taskCompleted: ctx.taskCompleted,
  };

  return {
    html: sanitizedHtml,
    frontmatter,
    headings: ctx.headings,
    stats,
  };
}

// ============================================================================
// Markdown Card Thumbnail Generator (Welcome Screen)
// ============================================================================

export function renderMarkdownThumbnailDataUrl(
  source: string,
  title: string,
  options: {
    isDarkMode: boolean;
    isWarmPaper?: boolean;
    width?: number;
    height?: number;
  }
): string | null {
  if (typeof document === 'undefined') return null;
  const w = options.width ?? 312;
  const h = options.height ?? 420;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const isDark = options.isDarkMode;
  const isWarm = Boolean(options.isWarmPaper) && !isDark;

  // Paper background
  ctx.fillStyle = isDark ? '#1a1c22' : isWarm ? '#f8f2e4' : '#ffffff';
  ctx.fillRect(0, 0, w, h);

  // Subtle top accent bar (Indigo/Blue Markdown accent)
  const accentGrad = ctx.createLinearGradient(0, 0, w, 0);
  if (isDark) {
    accentGrad.addColorStop(0, '#6366f1');
    accentGrad.addColorStop(1, '#38bdf8');
  } else if (isWarm) {
    accentGrad.addColorStop(0, '#9a6b3e');
    accentGrad.addColorStop(1, '#c48f55');
  } else {
    accentGrad.addColorStop(0, '#4f46e5');
    accentGrad.addColorStop(1, '#0ea5e9');
  }
  ctx.fillStyle = accentGrad;
  ctx.fillRect(0, 0, w, 6);

  const padX = 22;
  const maxW = w - padX * 2;
  let y = 30;

  const textPrimary = isDark ? '#f1f5f9' : isWarm ? '#2c241b' : '#0f172a';
  const textSecondary = isDark ? '#94a3b8' : isWarm ? '#6e5f4f' : '#475569';
  const ruleColor = isDark ? 'rgba(255,255,255,0.1)' : isWarm ? 'rgba(130,104,76,0.18)' : 'rgba(15,23,42,0.1)';
  const codeBg = isDark ? '#111318' : isWarm ? '#efe6d2' : '#f1f5f9';
  const codeAccent = isDark ? '#818cf8' : isWarm ? '#9a6b3e' : '#4f46e5';

  const normalized = source.replace(/\r\n?/g, '\n');
  const { bodyLines } = parseFrontmatter(normalized);

  const drawClampedText = (
    text: string,
    x: number,
    baselineY: number,
    font: string,
    color: string,
    availW: number
  ) => {
    ctx.font = font;
    ctx.fillStyle = color;
    let t = text;
    if (ctx.measureText(t).width > availW) {
      while (t.length > 1 && ctx.measureText(t + '…').width > availW) {
        t = t.slice(0, -1);
      }
      t += '…';
    }
    ctx.fillText(t, x, baselineY);
  };

  // Determine if body starts with an H1; if not, render document title
  let inFence = false;
  let renderedAnyHeading = false;
  let lineIdx = 0;

  // Peek first non-blank line
  while (lineIdx < bodyLines.length && bodyLines[lineIdx].trim() === '') lineIdx++;
  const firstTrim = bodyLines[lineIdx]?.trim() ?? '';
  if (!firstTrim.startsWith('# ')) {
    drawClampedText(
      title || 'Untitled',
      padX,
      y + 16,
      '700 18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      textPrimary,
      maxW
    );
    y += 28;
    ctx.fillStyle = ruleColor;
    ctx.fillRect(padX, y, maxW, 1.5);
    y += 16;
    renderedAnyHeading = true;
  }

  for (let i = lineIdx; i < bodyLines.length && y < h - 22; i++) {
    const raw = bodyLines[i];
    const trimmed = raw.trim();

    if (inFence) {
      if (/^(`{3,}|~{3,})/.test(trimmed)) {
        inFence = false;
      }
      continue;
    }

    const fenceM = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceM) {
      inFence = true;
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < bodyLines.length && !/^(`{3,}|~{3,})/.test(bodyLines[j].trim())) {
        if (codeLines.length < 4) codeLines.push(bodyLines[j]);
        j++;
      }
      const boxH = Math.min(h - 20 - y, Math.max(36, 16 + codeLines.length * 14));
      if (boxH >= 28) {
        ctx.fillStyle = codeBg;
        ctx.beginPath();
        ctx.roundRect(padX, y, maxW, boxH, 7);
        ctx.fill();
        ctx.fillStyle = codeAccent;
        ctx.fillRect(padX, y + 6, 3, boxH - 12);
        codeLines.forEach((cl, ci) => {
          const cy = y + 18 + ci * 13;
          if (cy < y + boxH - 6) {
            drawClampedText(
              cl.trimEnd() || ' ',
              padX + 12,
              cy,
              '500 10px ui-monospace, SFMono-Regular, Menlo, monospace',
              textSecondary,
              maxW - 20
            );
          }
        });
        y += boxH + 12;
      }
      continue;
    }

    if (!trimmed) {
      y += 7;
      continue;
    }

    const hM = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (hM) {
      const lvl = hM[1].length;
      const txt = stripInlineMarkdownForPlainText(hM[2]);
      const sz = lvl === 1 ? 18 : lvl === 2 ? 14.5 : 12.5;
      if (renderedAnyHeading) y += 4;
      drawClampedText(
        txt,
        padX,
        y + sz,
        `700 ${sz}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`,
        textPrimary,
        maxW
      );
      y += sz + 8;
      if (lvl <= 2) {
        ctx.fillStyle = ruleColor;
        ctx.fillRect(padX, y, maxW, 1);
        y += 10;
      }
      renderedAnyHeading = true;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteText = stripInlineMarkdownForPlainText(trimmed.replace(/^>\s?/, ''));
      ctx.fillStyle = codeAccent;
      ctx.fillRect(padX, y + 2, 3, 14);
      drawClampedText(
        quoteText,
        padX + 10,
        y + 13,
        'italic 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        textSecondary,
        maxW - 12
      );
      y += 19;
      continue;
    }

    const taskM = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
    if (taskM) {
      const checked = taskM[1].toLowerCase() === 'x';
      ctx.strokeStyle = checked ? codeAccent : textSecondary;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(padX + 2, y + 4, 9, 9);
      if (checked) {
        ctx.fillStyle = codeAccent;
        ctx.fillRect(padX + 4, y + 6, 5, 5);
      }
      drawClampedText(
        stripInlineMarkdownForPlainText(taskM[2]),
        padX + 18,
        y + 12.5,
        '400 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        textSecondary,
        maxW - 20
      );
      y += 18;
      continue;
    }

    const bulletM = /^[-*+]\s+(.*)$/.exec(trimmed);
    if (bulletM) {
      ctx.fillStyle = codeAccent;
      ctx.beginPath();
      ctx.arc(padX + 5, y + 9, 2.2, 0, Math.PI * 2);
      ctx.fill();
      drawClampedText(
        stripInlineMarkdownForPlainText(bulletM[1]),
        padX + 15,
        y + 12.5,
        '400 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        textSecondary,
        maxW - 17
      );
      y += 18;
      continue;
    }

    if (isHorizontalRule(trimmed)) {
      ctx.fillStyle = ruleColor;
      ctx.fillRect(padX, y + 6, maxW, 1.5);
      y += 15;
      continue;
    }

    const plain = stripInlineMarkdownForPlainText(trimmed);
    if (plain) {
      drawClampedText(
        plain,
        padX,
        y + 12,
        '400 11.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        textSecondary,
        maxW
      );
      y += 17;
    }
  }

  return canvas.toDataURL('image/png');
}
