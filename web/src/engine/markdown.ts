// Shared Canvas Markdown parser, layout metrics, and formatting shortcut helper
// Mirrors Whiteboard/MarkdownTextEngine.swift for 1:1 Apple <-> Web parity.

export const MONOSPACE_FONT_FAMILY =
  'ui-monospace, "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace';

export const MARKDOWN_LINE_HEIGHT_MULT = 1.28;
export const MARKDOWN_CODE_PADDING_X = 4;
export const MARKDOWN_CODE_BLOCK_PADDING_X = 10;
export const MARKDOWN_CODE_BLOCK_PADDING_Y = 6;
export const MARKDOWN_CODE_BLOCK_GAP_Y = 4;
export const MARKDOWN_GUTTER_PAD_RIGHT = 8;
export const MARKDOWN_GUTTER_GAP_AFTER_DIVIDER = 8;
export const MARKDOWN_HORIZONTAL_INSET = 4;
export const MARKDOWN_VERTICAL_INSET = 2;

export type SyntaxTokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'type'
  | 'annotation';

export interface SyntaxToken {
  text: string;
  kind: SyntaxTokenKind;
}

export interface RGBTuple {
  r: number;
  g: number;
  b: number;
}

const SHARED_KEYWORDS = new Set([
  'func', 'let', 'var', 'const', 'return', 'if', 'else', 'elif', 'for', 'while', 'do', 'in', 'of',
  'switch', 'case', 'default', 'break', 'continue', 'guard', 'defer', 'where', 'repeat', 'fallthrough',
  'struct', 'class', 'enum', 'protocol', 'extension', 'interface', 'type', 'typealias', 'impl', 'trait',
  'import', 'export', 'from', 'as', 'package', 'module', 'use', 'mod', 'pub', 'public', 'private',
  'fileprivate', 'internal', 'protected', 'static', 'final', 'override', 'mutating', 'nonmutating',
  'open', 'weak', 'unowned', 'lazy', 'inout', 'throws', 'rethrows', 'throw', 'try', 'catch', 'finally',
  'async', 'await', 'yield', 'fn', 'def', 'lambda', 'pass', 'with', 'raise', 'except', 'del', 'global',
  'nonlocal', 'and', 'or', 'not', 'is', 'new', 'delete', 'typeof', 'instanceof', 'void', 'match',
  'loop', 'move', 'ref', 'unsafe', 'extern', 'crate', 'chan', 'go', 'select', 'range', 'map',
  'init', 'deinit', 'subscript', 'associatedtype', 'some', 'any', 'actor', 'nonisolated', 'isolated',
  'true', 'false', 'nil', 'null', 'undefined', 'None', 'True', 'False', 'self', 'Self', 'this', 'super',
  'then', 'fi', 'esac', 'done', 'function', 'local', 'readonly', 'echo',
]);

const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'by', 'order',
  'having', 'limit', 'offset', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table',
  'alter', 'drop', 'index', 'as', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between', 'distinct',
  'union', 'all', 'asc', 'desc', 'case', 'when', 'then', 'else', 'end', 'count', 'sum', 'avg', 'min', 'max',
]);

const PRIMITIVE_TYPES = new Set([
  'int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64',
  'i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'usize', 'isize', 'f32', 'f64',
  'float', 'double', 'bool', 'boolean', 'char', 'byte', 'short', 'long', 'str', 'string',
  'number', 'object', 'symbol', 'bigint', 'never', 'unknown', 'dict', 'list', 'tuple', 'set',
]);

const HASH_COMMENT_LANGS = new Set([
  'py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'rb', 'ruby', 'toml', 'r', 'perl',
]);

const DASH_COMMENT_LANGS = new Set(['sql', 'lua', 'haskell', 'hs']);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isHexDigit(ch: string): boolean {
  return /[0-9a-fA-F]/.test(ch);
}

export function tokenizeCodeBlock(lines: string[], language: string | null): SyntaxToken[][] {
  const lang = (language ?? '').trim().toLowerCase();
  const usesHashComment = HASH_COMMENT_LANGS.has(lang);
  const usesDashComment = DASH_COMMENT_LANGS.has(lang);
  const isSQL = lang === 'sql';
  const isJSON = lang === 'json';

  let inBlockComment = false;
  const allLines: SyntaxToken[][] = [];

  for (const line of lines) {
    const tokens: SyntaxToken[] = [];
    const n = line.length;
    let i = 0;

    const appendToken = (text: string, kind: SyntaxTokenKind) => {
      if (!text) return;
      if (tokens.length > 0 && tokens[tokens.length - 1].kind === kind) {
        tokens[tokens.length - 1].text += text;
      } else {
        tokens.push({ text, kind });
      }
    };

    while (i < n) {
      if (inBlockComment) {
        const endIdx = line.indexOf('*/', i);
        if (endIdx !== -1) {
          appendToken(line.slice(i, endIdx + 2), 'comment');
          i = endIdx + 2;
          inBlockComment = false;
        } else {
          appendToken(line.slice(i), 'comment');
          i = n;
        }
        continue;
      }

      const ch = line[i];

      // Block comment /* ... */
      if (!isJSON && ch === '/' && line[i + 1] === '*') {
        const endIdx = line.indexOf('*/', i + 2);
        if (endIdx !== -1) {
          appendToken(line.slice(i, endIdx + 2), 'comment');
          i = endIdx + 2;
        } else {
          appendToken(line.slice(i), 'comment');
          i = n;
          inBlockComment = true;
        }
        continue;
      }

      // Line comments: //, #, --
      if (!isJSON && ch === '/' && line[i + 1] === '/') {
        appendToken(line.slice(i), 'comment');
        break;
      }
      if (usesHashComment && ch === '#') {
        appendToken(line.slice(i), 'comment');
        break;
      }
      if (usesDashComment && ch === '-' && line[i + 1] === '-') {
        appendToken(line.slice(i), 'comment');
        break;
      }

      // Strings: "...", '...', `...`
      if (ch === '"' || ch === '`' || (ch === "'" && !isJSON)) {
        let j = i + 1;
        let closed = false;
        while (j < n) {
          if (line[j] === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (line[j] === ch) {
            j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed || ch !== "'") {
          appendToken(line.slice(i, j), 'string');
          i = j;
          continue;
        }
      }

      // Annotations / decorators / preprocessor
      if (!isJSON && (ch === '@' || (!usesHashComment && ch === '#')) && i + 1 < n && isIdentStart(line[i + 1])) {
        let j = i + 1;
        while (j < n && isIdentPart(line[j])) j += 1;
        appendToken(line.slice(i, j), 'annotation');
        i = j;
        continue;
      }

      // Numbers (decimal / hex)
      if (isDigit(ch) && (i === 0 || !isIdentStart(line[i - 1]))) {
        let j = i;
        if (ch === '0' && (line[j + 1] === 'x' || line[j + 1] === 'X')) {
          j += 2;
          while (j < n && (isHexDigit(line[j]) || line[j] === '_')) j += 1;
        } else {
          while (j < n && (isDigit(line[j]) || line[j] === '_')) j += 1;
          if (j < n && line[j] === '.' && j + 1 < n && isDigit(line[j + 1])) {
            j += 1;
            while (j < n && (isDigit(line[j]) || line[j] === '_')) j += 1;
          }
        }
        appendToken(line.slice(i, j), 'number');
        i = j;
        continue;
      }

      // Identifiers / keywords / types
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < n && isIdentPart(line[j])) j += 1;
        const word = line.slice(i, j);
        let kind: SyntaxTokenKind = 'plain';
        if (isJSON) {
          kind = word === 'true' || word === 'false' || word === 'null' ? 'keyword' : 'plain';
        } else if (isSQL && SQL_KEYWORDS.has(word.toLowerCase())) {
          kind = 'keyword';
        } else if (SHARED_KEYWORDS.has(word)) {
          kind = 'keyword';
        } else if (PRIMITIVE_TYPES.has(word)) {
          kind = 'type';
        } else if (/^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(word)) {
          kind = 'type';
        }
        appendToken(word, kind);
        i = j;
        continue;
      }

      appendToken(ch, 'plain');
      i += 1;
    }

    allLines.push(tokens);
  }

  return allLines;
}

export function syntaxColorRgb(kind: SyntaxTokenKind, isDarkMode: boolean): RGBTuple | null {
  switch (kind) {
    case 'plain':
      return null;
    case 'keyword':
      return isDarkMode ? { r: 0.99, g: 0.37, b: 0.64 } : { r: 0.61, g: 0.14, b: 0.58 };
    case 'string':
      return isDarkMode ? { r: 0.99, g: 0.42, b: 0.36 } : { r: 0.77, g: 0.10, b: 0.09 };
    case 'comment':
      return isDarkMode ? { r: 0.50, g: 0.55, b: 0.60 } : { r: 0.36, g: 0.42, b: 0.47 };
    case 'number':
      return isDarkMode ? { r: 0.82, g: 0.75, b: 0.41 } : { r: 0.11, g: 0.00, b: 0.81 };
    case 'type':
      return isDarkMode ? { r: 0.36, g: 0.85, b: 1.00 } : { r: 0.11, g: 0.42, b: 0.49 };
    case 'annotation':
      return isDarkMode ? { r: 0.70, g: 0.51, b: 0.92 } : { r: 0.50, g: 0.31, b: 0.72 };
  }
}

export function measureCodeGutterWidth(
  lineCount: number,
  codeFontSize: number,
  measureText: (text: string, size: number, bold: boolean, italic: boolean) => number
): { textW: number; totalW: number } {
  const digits = Math.max(1, String(Math.max(1, lineCount)).length);
  const sample = '8'.repeat(digits);
  const textW = measureText(sample, codeFontSize, false, false);
  return {
    textW,
    totalW: textW + MARKDOWN_GUTTER_PAD_RIGHT + 1 + MARKDOWN_GUTTER_GAP_AFTER_DIVIDER,
  };
}

export type MarkdownLineKind =
  | { type: 'paragraph' }
  | { type: 'heading'; level: 1 | 2 | 3 }
  | { type: 'bullet'; indentLevel: number }
  | { type: 'numbered'; marker: string; indentLevel: number }
  | { type: 'checklist'; checked: boolean; indentLevel: number }
  | { type: 'blockquote' }
  | { type: 'codeBlock'; language: string | null; isFirst: boolean; isLast: boolean };

export interface MarkdownSpan {
  text: string;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrikethrough: boolean;
  isCode: boolean;
  isSuperscript?: boolean;
  isSubscript?: boolean;
  colorPresetIndex?: number | null;
}

export interface MarkdownLine {
  kind: MarkdownLineKind;
  spans: MarkdownSpan[];
  fontScale: number;
  forcesBold: boolean;
  defaultsItalic: boolean;
}

export interface MarkdownFormatResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export function monospaceCanvasFont(size: number, bold: boolean, italic: boolean): string {
  const style = italic ? 'italic ' : '';
  const weight = bold ? '700 ' : '400 ';
  return `${style}${weight}${size}px ${MONOSPACE_FONT_FAMILY}`;
}

export function codeBlockHeaderHeight(language: string | null, baseFontSize: number): number {
  return language && language.length > 0 ? baseFontSize * 0.92 : 0;
}

/**
 * Returns true when the draft currently has an odd number of triple-backtick fence lines
 * (inside an unclosed fenced code block, so Enter should insert a newline).
 */
export function isInsideUnclosedCodeFence(rawText: string): boolean {
  let inFence = false;
  for (const line of rawText.split('\n')) {
    if (line.trim().startsWith('```')) {
      inFence = !inFence;
    }
  }
  return inFence;
}

function makeLine(kind: MarkdownLineKind, spans: MarkdownSpan[]): MarkdownLine {
  let fontScale = 1;
  let forcesBold = false;
  let defaultsItalic = false;
  if (kind.type === 'heading') {
    fontScale = kind.level === 1 ? 1.45 : kind.level === 2 ? 1.25 : 1.12;
    forcesBold = true;
  } else if (kind.type === 'blockquote') {
    defaultsItalic = true;
  } else if (kind.type === 'codeBlock') {
    fontScale = 0.9;
  }
  return { kind, spans, fontScale, forcesBold, defaultsItalic };
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function parseInline(
  rawInput: string,
  bold = false,
  italic = false,
  underline = false,
  strikethrough = false,
  colorPresetIndex: number | null = null,
  superscript = false,
  subscript = false
): MarkdownSpan[] {
  const input = rawInput.replace(/\t/g, '    ');
  const result: MarkdownSpan[] = [];
  let buffer = '';

  const flush = () => {
    if (buffer.length > 0) {
      result.push({
        text: buffer,
        isBold: bold,
        isItalic: italic,
        isUnderline: underline,
        isStrikethrough: strikethrough,
        isCode: false,
        isSuperscript: superscript,
        isSubscript: subscript,
        colorPresetIndex,
      });
      buffer = '';
    }
  };

  const n = input.length;
  let i = 0;

  const findClosing = (token: string, from: number, caseInsensitive = false): number => {
    const tLower = caseInsensitive ? token.toLowerCase() : token;
    let j = from;
    while (j + token.length <= n) {
      if (input[j] === '\\') {
        j += 2;
        continue;
      }
      const slice = input.slice(j, j + token.length);
      if ((caseInsensitive ? slice.toLowerCase() : slice) === tLower) {
        return j;
      }
      j += 1;
    }
    return -1;
  };

  const matchColorOpen = (idx: number): number | null => {
    if (idx + 4 >= n) return null;
    if (input[idx] !== '<') return null;
    const c = input[idx + 1];
    if (c !== 'c' && c !== 'C') return null;
    if (input[idx + 2] !== ':') return null;
    const d = input.charCodeAt(idx + 3) - 48;
    if (d < 1 || d > 8) return null;
    if (input[idx + 4] !== '>') return null;
    return d - 1;
  };

  const findClosingColorTag = (from: number): number => {
    let j = from;
    let depth = 1;
    while (j < n) {
      if (input[j] === '\\') {
        j += 2;
        continue;
      }
      if (matchColorOpen(j) !== null) {
        depth += 1;
        j += 5;
        continue;
      }
      if (input.slice(j, j + 4).toLowerCase() === '</c>') {
        depth -= 1;
        if (depth === 0) return j;
        j += 4;
        continue;
      }
      j += 1;
    }
    return -1;
  };

  while (i < n) {
    const ch = input[i];

    // Backslash escape
    if (ch === '\\' && i + 1 < n) {
      const next = input[i + 1];
      if ('*_~`#<>\\[]-+'.includes(next)) {
        buffer += next;
        i += 2;
        continue;
      }
    }

    // Inline color tag: <c:1>...</c> .. <c:8>...</c>
    const colorOpenIdx = matchColorOpen(i);
    if (colorOpenIdx !== null) {
      const closeIdx = findClosingColorTag(i + 5);
      if (closeIdx >= i + 5) {
        flush();
        if (closeIdx > i + 5) {
          result.push(
            ...parseInline(
              input.slice(i + 5, closeIdx),
              bold,
              italic,
              underline,
              strikethrough,
              colorOpenIdx,
              superscript,
              subscript
            )
          );
        }
        i = closeIdx + 4;
        continue;
      }
    }

    // Inline code: `...`
    if (ch === '`') {
      const closeIdx = findClosing('`', i + 1);
      if (closeIdx > i + 1) {
        flush();
        result.push({
          text: input.slice(i + 1, closeIdx),
          isBold: bold,
          isItalic: italic,
          isUnderline: underline,
          isStrikethrough: strikethrough,
          isCode: true,
          isSuperscript: superscript,
          isSubscript: subscript,
          colorPresetIndex,
        });
        i = closeIdx + 1;
        continue;
      }
    }

    // Underline: <u>...</u>
    if (input.slice(i, i + 3).toLowerCase() === '<u>') {
      const closeIdx = findClosing('</u>', i + 3, true);
      if (closeIdx > i + 3) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 3, closeIdx),
            bold,
            italic,
            true,
            strikethrough,
            colorPresetIndex,
            superscript,
            subscript
          )
        );
        i = closeIdx + 4;
        continue;
      }
    }

    // Superscript: <sup>...</sup>
    if (input.slice(i, i + 5).toLowerCase() === '<sup>') {
      const closeIdx = findClosing('</sup>', i + 5, true);
      if (closeIdx > i + 5) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 5, closeIdx),
            bold,
            italic,
            underline,
            strikethrough,
            colorPresetIndex,
            true,
            false
          )
        );
        i = closeIdx + 6;
        continue;
      }
    }

    // Subscript: <sub>...</sub>
    if (input.slice(i, i + 5).toLowerCase() === '<sub>') {
      const closeIdx = findClosing('</sub>', i + 5, true);
      if (closeIdx > i + 5) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 5, closeIdx),
            bold,
            italic,
            underline,
            strikethrough,
            colorPresetIndex,
            false,
            true
          )
        );
        i = closeIdx + 6;
        continue;
      }
    }

    // Bold + Italic: ***...***
    if (input.startsWith('***', i)) {
      const closeIdx = findClosing('***', i + 3);
      if (closeIdx > i + 3) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 3, closeIdx),
            true,
            true,
            underline,
            strikethrough,
            colorPresetIndex,
            superscript,
            subscript
          )
        );
        i = closeIdx + 3;
        continue;
      }
    }

    // Bold: **...**
    if (input.startsWith('**', i)) {
      const closeIdx = findClosing('**', i + 2);
      if (closeIdx > i + 2) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 2, closeIdx),
            true,
            italic,
            underline,
            strikethrough,
            colorPresetIndex,
            superscript,
            subscript
          )
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (input.startsWith('~~', i)) {
      const closeIdx = findClosing('~~', i + 2);
      if (closeIdx > i + 2) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 2, closeIdx),
            bold,
            italic,
            underline,
            true,
            colorPresetIndex,
            superscript,
            subscript
          )
        );
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic: *...*
    if (ch === '*' && input[i + 1] !== '*' && i + 1 < n && input[i + 1] !== ' ') {
      let j = i + 1;
      let closeIdx = -1;
      while (j < n) {
        if (input[j] === '\\') {
          j += 2;
          continue;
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
        j += 1;
      }
      if (closeIdx > i + 1) {
        flush();
        result.push(
          ...parseInline(
            input.slice(i + 1, closeIdx),
            bold,
            true,
            underline,
            strikethrough,
            colorPresetIndex,
            superscript,
            subscript
          )
        );
        i = closeIdx + 1;
        continue;
      }
    }

    // Italic: _..._ (word-boundary safe so snake_case stays literal)
    if (ch === '_') {
      const prevIsWord = i > 0 && isWordChar(input[i - 1]);
      if (!prevIsWord && i + 1 < n && input[i + 1] !== ' ' && input[i + 1] !== '_') {
        let j = i + 1;
        let closeIdx = -1;
        while (j < n) {
          if (input[j] === '\\') {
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
          j += 1;
        }
        if (closeIdx > i + 1) {
          flush();
          result.push(
            ...parseInline(
              input.slice(i + 1, closeIdx),
              bold,
              true,
              underline,
              strikethrough,
              colorPresetIndex,
              superscript,
              subscript
            )
          );
          i = closeIdx + 1;
          continue;
        }
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return result;
}

function parseLine(line: string): MarkdownLine {
  if (line.startsWith('### ')) {
    return makeLine({ type: 'heading', level: 3 }, parseInline(line.slice(4)));
  }
  if (line.startsWith('## ')) {
    return makeLine({ type: 'heading', level: 2 }, parseInline(line.slice(3)));
  }
  if (line.startsWith('# ')) {
    return makeLine({ type: 'heading', level: 1 }, parseInline(line.slice(2)));
  }
  if (line.startsWith('> ')) {
    return makeLine({ type: 'blockquote' }, parseInline(line.slice(2), false, true));
  }
  if (line === '>') {
    return makeLine({ type: 'blockquote' }, []);
  }

  let leadingSpaces = 0;
  let startIdx = 0;
  while (startIdx < line.length) {
    if (line[startIdx] === ' ') {
      leadingSpaces += 1;
      startIdx += 1;
    } else if (line[startIdx] === '\t') {
      leadingSpaces += 2;
      startIdx += 1;
    } else {
      break;
    }
  }
  const indentLevel = Math.min(Math.floor(leadingSpaces / 2), 4);
  const trimmedStart = line.slice(startIdx);

  // Checklist: - [ ] / - [x]
  const checkMatch = /^[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(trimmedStart);
  if (checkMatch) {
    return makeLine(
      { type: 'checklist', checked: checkMatch[1].toLowerCase() === 'x', indentLevel },
      parseInline(checkMatch[2])
    );
  }

  // Bullet list
  if (trimmedStart.startsWith('- ') || trimmedStart.startsWith('* ') || trimmedStart.startsWith('+ ')) {
    return makeLine({ type: 'bullet', indentLevel }, parseInline(trimmedStart.slice(2)));
  }

  // Numbered list
  const numMatch = /^(\d{1,4}\.)\s+(.*)$/.exec(trimmedStart);
  if (numMatch) {
    return makeLine(
      { type: 'numbered', marker: numMatch[1], indentLevel },
      parseInline(numMatch[2])
    );
  }

  return makeLine({ type: 'paragraph' }, parseInline(line));
}

export function parseMarkdown(rawText: string): MarkdownLine[] {
  const rawLines = rawText.split('\n');
  const result: MarkdownLine[] = [];
  let i = 0;

  while (i < rawLines.length) {
    const trimmed = rawLines[i].trim();
    if (trimmed.startsWith('```')) {
      const langRaw = trimmed.slice(3).trim();
      const language = langRaw.length > 0 ? langRaw : null;
      i += 1;
      const codeLines: string[] = [];
      while (i < rawLines.length) {
        if (rawLines[i].trim().startsWith('```')) {
          i += 1;
          break;
        }
        codeLines.push(rawLines[i]);
        i += 1;
      }
      if (codeLines.length === 0) {
        result.push(
          makeLine(
            { type: 'codeBlock', language, isFirst: true, isLast: true },
            [{ text: ' ', isBold: false, isItalic: false, isUnderline: false, isStrikethrough: false, isCode: false }]
          )
        );
      } else {
        for (let idx = 0; idx < codeLines.length; idx++) {
          const codeLine = codeLines[idx].replace(/\t/g, '    ');
          result.push(
            makeLine(
              {
                type: 'codeBlock',
                language: idx === 0 ? language : null,
                isFirst: idx === 0,
                isLast: idx === codeLines.length - 1,
              },
              codeLine.length > 0
                ? [
                    {
                      text: codeLine,
                      isBold: false,
                      isItalic: false,
                      isUnderline: false,
                      isStrikethrough: false,
                      isCode: false,
                    },
                  ]
                : []
            )
          );
        }
      }
      continue;
    }
    result.push(parseLine(rawLines[i]));
    i += 1;
  }

  return result;
}

/**
 * Wraps or unwraps the selection with markdown markers (e.g. **bold**, *italic*, <u>underline</u>, ~~strike~~, `code`).
 */
export function toggleMarkdownWrap(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  open: string,
  close: string
): MarkdownFormatResult {
  const len = text.length;
  const start = Math.max(0, Math.min(selectionStart, len));
  const end = Math.max(start, Math.min(selectionEnd, len));
  const openLen = open.length;
  const closeLen = close.length;

  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  if (end > start) {
    if (
      start >= openLen &&
      end + closeLen <= len &&
      text.slice(start - openLen, start) === open &&
      text.slice(end, end + closeLen) === close
    ) {
      return {
        text: text.slice(0, start - openLen) + selected + text.slice(end + closeLen),
        selectionStart: start - openLen,
        selectionEnd: end - openLen,
      };
    }
    if (selected.length >= openLen + closeLen && selected.startsWith(open) && selected.endsWith(close)) {
      const inner = selected.slice(openLen, selected.length - closeLen);
      return {
        text: before + inner + after,
        selectionStart: start,
        selectionEnd: start + inner.length,
      };
    }
    return {
      text: before + open + selected + close + after,
      selectionStart: start + openLen,
      selectionEnd: end + openLen,
    };
  }

  if (
    start >= openLen &&
    start + closeLen <= len &&
    text.slice(start - openLen, start) === open &&
    text.slice(start, start + closeLen) === close
  ) {
    return {
      text: text.slice(0, start - openLen) + text.slice(start + closeLen),
      selectionStart: start - openLen,
      selectionEnd: start - openLen,
    };
  }

  return {
    text: before + open + close + after,
    selectionStart: start + openLen,
    selectionEnd: start + openLen,
  };
}

/**
 * Applies, switches, or removes an inline `<c:1>...</c>`..`<c:8>...</c>` color tag
 * around the selected substring (or inserts `<c:N>|</c>` at the caret when empty).
 */
export function applyColorTag(
  text: string,
  selStart: number,
  selEnd: number,
  presetIndex: number
): MarkdownFormatResult {
  const clampedIdx = Math.max(0, Math.min(Math.floor(presetIndex), 7));
  const targetOpen = `<c:${clampedIdx + 1}>`;
  const closeTag = '</c>';
  const openLen = 5;
  const closeLen = 4;

  const len = text.length;
  const start = Math.max(0, Math.min(selStart, len));
  const end = Math.max(start, Math.min(selEnd, len));

  const isAnyColorOpen = (s: string) => /^<[cC]:[1-8]>$/.test(s);

  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  // Case 1: Selection directly surrounded by <c:M>...</c>
  if (start >= openLen && end + closeLen <= len) {
    const surroundingOpen = text.slice(start - openLen, start);
    const surroundingClose = text.slice(end, end + closeLen);
    if (isAnyColorOpen(surroundingOpen) && surroundingClose.toLowerCase() === closeTag) {
      if (surroundingOpen.toLowerCase() === targetOpen) {
        return {
          text: text.slice(0, start - openLen) + selected + text.slice(end + closeLen),
          selectionStart: start - openLen,
          selectionEnd: end - openLen,
        };
      }
      return {
        text:
          text.slice(0, start - openLen) +
          targetOpen +
          selected +
          closeTag +
          text.slice(end + closeLen),
        selectionStart: start,
        selectionEnd: end,
      };
    }
  }

  // Case 2: Selection itself starts with <c:M> and ends with </c>
  if (selected.length >= openLen + closeLen) {
    const leadingOpen = selected.slice(0, openLen);
    const trailingClose = selected.slice(selected.length - closeLen);
    if (isAnyColorOpen(leadingOpen) && trailingClose.toLowerCase() === closeTag) {
      const inner = selected.slice(openLen, selected.length - closeLen);
      if (leadingOpen.toLowerCase() === targetOpen) {
        return {
          text: before + inner + after,
          selectionStart: start,
          selectionEnd: start + inner.length,
        };
      }
      return {
        text: before + targetOpen + inner + closeTag + after,
        selectionStart: start + openLen,
        selectionEnd: start + openLen + inner.length,
      };
    }
  }

  // Case 3: Wrap selection (or insert empty tag pair at caret)
  return {
    text: before + targetOpen + selected + closeTag + after,
    selectionStart: start + openLen,
    selectionEnd: end + openLen,
  };
}

export function measureMarkdownPrefixWidth(
  kind: MarkdownLineKind,
  fontSize: number,
  measureText: (text: string, size: number, bold: boolean, italic: boolean) => number,
  baseBold: boolean
): number {
  switch (kind.type) {
    case 'paragraph':
    case 'heading':
    case 'codeBlock':
      return 0;
    case 'blockquote':
      return fontSize * 0.85;
    case 'bullet':
      return kind.indentLevel * fontSize * 1.1 + fontSize * 1.05;
    case 'checklist':
      return kind.indentLevel * fontSize * 1.1 + fontSize * 1.4;
    case 'numbered':
      return kind.indentLevel * fontSize * 1.1 + measureText(`${kind.marker} `, fontSize, baseBold, false);
  }
}

// ============================================================================
// WYSIWYG Rich-Text HTML <-> Canonical Tissue Box Markdown Serialization
// Mirrors Whiteboard/MarkdownTextEngine.swift for 1:1 Apple <-> Web parity.
// ============================================================================

export interface MarkdownPresetColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface RichDomNode {
  nodeType: number;
  nodeValue?: string | null;
  tagName?: string;
  childNodes?: ArrayLike<RichDomNode>;
  parentNode?: RichDomNode | null;
  nextSibling?: RichDomNode | null;
  style?: {
    fontWeight?: string;
    fontStyle?: string;
    textDecoration?: string;
    textDecorationLine?: string;
  };
  getAttribute?: (name: string) => string | null;
}

function presetColorToCss(c: MarkdownPresetColor): string {
  const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255);
  return `rgba(${r}, ${g}, ${b}, ${c.a})`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function linePrefixText(kind: MarkdownLineKind): string {
  switch (kind.type) {
    case 'paragraph':
    case 'codeBlock':
      return '';
    case 'heading':
      return '#'.repeat(kind.level) + ' ';
    case 'bullet':
      return '  '.repeat(kind.indentLevel) + '- ';
    case 'numbered':
      return '  '.repeat(kind.indentLevel) + `${kind.marker} `;
    case 'checklist':
      return '  '.repeat(kind.indentLevel) + (kind.checked ? '- [x] ' : '- [ ] ');
    case 'blockquote':
      return '> ';
  }
}

/**
 * Returns the visible plain text of a Markdown string (stripping inline tokens such as `**`, `<u>`, `<c:N>`),
 * useful for accurately sizing the live WYSIWYG editor without counting hidden markup characters.
 */
export function markdownPlainText(markdown: string): string {
  if (!markdown) return '';
  const rawLines = markdown.split('\n');
  const out: string[] = [];
  let inCodeFence = false;
  for (const rawLine of rawLines) {
    if (rawLine.trim().startsWith('```')) {
      inCodeFence = !inCodeFence;
      out.push(rawLine);
      continue;
    }
    if (inCodeFence) {
      out.push(rawLine);
      continue;
    }
    const parsed = parseMarkdown(rawLine)[0];
    if (!parsed) {
      out.push(rawLine);
      continue;
    }
    out.push(linePrefixText(parsed.kind) + parsed.spans.map((s) => s.text).join(''));
  }
  return out.join('\n');
}

/**
 * Converts stored Tissue Box Markdown into clean semantic HTML for a `contentEditable` WYSIWYG editor
 * with zero visible formatting markers (`**`, `*`, `<u>`, `~~`, `` ` ``, `<sup>`, `<sub>`, `<c:N>`).
 */
export function markdownToEditableHtml(
  markdown: string,
  presets: MarkdownPresetColor[],
  baseBold: boolean
): string {
  if (!markdown) return '';
  const rawLines = markdown.split('\n');
  const htmlLines: string[] = [];
  let inCodeFence = false;

  for (const rawLine of rawLines) {
    if (rawLine.trim().startsWith('```')) {
      inCodeFence = !inCodeFence;
      htmlLines.push(escapeHtml(rawLine));
      continue;
    }
    if (inCodeFence) {
      htmlLines.push(escapeHtml(rawLine));
      continue;
    }
    const parsed = parseMarkdown(rawLine)[0];
    if (!parsed) {
      htmlLines.push(escapeHtml(rawLine));
      continue;
    }
    let lineHtml = escapeHtml(linePrefixText(parsed.kind));
    for (const span of parsed.spans) {
      let chunk = escapeHtml(span.text);
      if (span.isCode) {
        chunk = `<code>${chunk}</code>`;
      } else {
        if (span.isBold && !baseBold) chunk = `<strong>${chunk}</strong>`;
        if (span.isItalic) chunk = `<em>${chunk}</em>`;
        if (span.isUnderline) chunk = `<u>${chunk}</u>`;
        if (span.isStrikethrough) chunk = `<s>${chunk}</s>`;
      }
      if (span.isSuperscript) {
        chunk = `<sup>${chunk}</sup>`;
      } else if (span.isSubscript) {
        chunk = `<sub>${chunk}</sub>`;
      }
      if (
        span.colorPresetIndex !== null &&
        span.colorPresetIndex !== undefined &&
        span.colorPresetIndex >= 0 &&
        span.colorPresetIndex < presets.length
      ) {
        const css = presetColorToCss(presets[span.colorPresetIndex]);
        chunk = `<span data-tb-color="${span.colorPresetIndex}" style="color: ${css}">${chunk}</span>`;
      }
      lineHtml += chunk;
    }
    htmlLines.push(lineHtml);
  }

  let html = htmlLines.join('\n');
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    html += '<br>';
  }
  return html;
}

interface EditableRunStyle {
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrikethrough: boolean;
  isCode: boolean;
  script: 'sup' | 'sub' | null;
  colorPresetIndex: number | null;
}

interface EditableStyledRun extends EditableRunStyle {
  text: string;
}

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'LI',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'PRE',
  'BLOCKQUOTE',
]);

function sameRunStyle(a: EditableRunStyle, b: EditableRunStyle): boolean {
  return (
    a.isBold === b.isBold &&
    a.isItalic === b.isItalic &&
    a.isUnderline === b.isUnderline &&
    a.isStrikethrough === b.isStrikethrough &&
    a.isCode === b.isCode &&
    a.script === b.script &&
    a.colorPresetIndex === b.colorPresetIndex
  );
}

function formatStyledRun(r: EditableStyledRun, baseBold: boolean): string {
  let s = r.text;
  if (!s) return '';
  if (r.isCode) {
    s = `\`${s}\``;
  } else {
    if (r.isBold && !baseBold) s = `**${s}**`;
    if (r.isItalic) s = `*${s}*`;
    if (r.isUnderline) s = `<u>${s}</u>`;
    if (r.isStrikethrough) s = `~~${s}~~`;
  }
  if (r.script === 'sup') s = `<sup>${s}</sup>`;
  else if (r.script === 'sub') s = `<sub>${s}</sub>`;
  if (r.colorPresetIndex !== null && r.colorPresetIndex >= 0 && r.colorPresetIndex < 8) {
    s = `<c:${r.colorPresetIndex + 1}>${s}</c>`;
  }
  return s;
}

/**
 * Serializes a live WYSIWYG `contentEditable` DOM subtree back into canonical Tissue Box Markdown.
 */
export function editableDomToMarkdown(root: RichDomNode, baseBold: boolean): string {
  const lines: EditableStyledRun[][] = [[]];
  let hasEmittedBlockOrLine = false;

  const pushText = (raw: string, style: EditableRunStyle) => {
    const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const parts = normalized.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        lines.push([]);
        hasEmittedBlockOrLine = true;
      }
      const clean = parts[i].replace(/\u200B/g, '');
      if (!clean) continue;
      hasEmittedBlockOrLine = true;
      const cur = lines[lines.length - 1];
      const last = cur[cur.length - 1];
      if (last && sameRunStyle(last, style)) {
        last.text += clean;
      } else {
        cur.push({ ...style, text: clean });
      }
    }
  };

  const walk = (node: RichDomNode, style: EditableRunStyle, isRoot: boolean) => {
    if (node.nodeType === 3) {
      pushText(node.nodeValue ?? '', style);
      return;
    }
    if (node.nodeType !== 1) return;

    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') {
      const parent = node.parentNode;
      const isLastChild = node.nextSibling === null || node.nextSibling === undefined;
      if (parent && parent !== root && isLastChild) {
        // Browser sentinel <br> inside an empty or non-empty <div>/<p> block.
        return;
      }
      if (parent === root && isLastChild) {
        // Single trailing sentinel <br> at the end of root.
        return;
      }
      lines.push([]);
      hasEmittedBlockOrLine = true;
      return;
    }

    const isBlock = !isRoot && BLOCK_TAGS.has(tag);
    if (isBlock) {
      if (hasEmittedBlockOrLine || lines[lines.length - 1].length > 0) {
        lines.push([]);
      }
      hasEmittedBlockOrLine = true;
    }

    const nextStyle: EditableRunStyle = { ...style };
    if (!isRoot) {
      if (tag === 'STRONG' || tag === 'B') nextStyle.isBold = true;
      if (tag === 'EM' || tag === 'I') nextStyle.isItalic = true;
      if (tag === 'U') nextStyle.isUnderline = true;
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') nextStyle.isStrikethrough = true;
      if (tag === 'CODE') nextStyle.isCode = true;
      if (tag === 'SUP') nextStyle.script = 'sup';
      if (tag === 'SUB') nextStyle.script = 'sub';

      const st = node.style;
      if (st) {
        const fw = (st.fontWeight || '').toLowerCase();
        if (fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 600) {
          nextStyle.isBold = true;
        } else if (fw === 'normal' || (parseInt(fw, 10) > 0 && parseInt(fw, 10) < 600)) {
          nextStyle.isBold = false;
        }
        const fs = (st.fontStyle || '').toLowerCase();
        if (fs === 'italic' || fs === 'oblique') {
          nextStyle.isItalic = true;
        }
        const td = `${st.textDecorationLine || ''} ${st.textDecoration || ''}`.toLowerCase();
        if (td.includes('underline')) nextStyle.isUnderline = true;
        if (td.includes('line-through')) nextStyle.isStrikethrough = true;
      }

      const colorAttr = node.getAttribute ? node.getAttribute('data-tb-color') : null;
      if (colorAttr !== null && colorAttr !== '') {
        const parsedIdx = parseInt(colorAttr, 10);
        if (!Number.isNaN(parsedIdx) && parsedIdx >= 0 && parsedIdx < 8) {
          nextStyle.colorPresetIndex = parsedIdx;
        }
      }
    }

    const children = node.childNodes;
    if (children) {
      for (let i = 0; i < children.length; i++) {
        walk(children[i], nextStyle, false);
      }
    }
  };

  walk(
    root,
    {
      isBold: baseBold,
      isItalic: false,
      isUnderline: false,
      isStrikethrough: false,
      isCode: false,
      script: null,
      colorPresetIndex: null,
    },
    true
  );

  return lines.map((lineRuns) => lineRuns.map((r) => formatStyledRun(r, baseBold)).join('')).join('\n');
}
