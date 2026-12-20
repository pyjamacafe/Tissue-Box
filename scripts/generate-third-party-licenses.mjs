#!/usr/bin/env node
/**
 * Generates repo-root `THIRD_PARTY_LICENSES.txt` with copyright and license notices
 * for all shipped runtime dependencies and bundled assets across CafeScribble
 * (TissueCore Rust/WASM, Web/PWA, and Electron Desktop).
 *
 * Run whenever runtime dependencies are added or upgraded:
 *   node scripts/generate-third-party-licenses.mjs
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const webModules = resolve(repoRoot, 'web', 'node_modules');
const desktopModules = resolve(repoRoot, 'desktop', 'node_modules');
const outFile = resolve(repoRoot, 'THIRD_PARTY_LICENSES.txt');

function findLicenseFile(dir) {
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir);
  const match =
    entries.find((e) => /^license(\.(md|txt))?$/i.test(e)) ||
    entries.find((e) => /^copying(\.(md|txt))?$/i.test(e)) ||
    entries.find((e) => /^notice(\.(md|txt))?$/i.test(e));
  return match ? join(dir, match) : null;
}

function readPackageEntry(modulesRoot, relPath, fallbackNotice) {
  const dir = join(modulesRoot, relPath);
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`Missing package.json at ${pkgPath}`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const licFile = findLicenseFile(dir);
  const rawText = licFile
    ? readFileSync(licFile, 'utf8').trim()
    : fallbackNotice;
  if (!rawText) {
    throw new Error(`Missing license text for ${relPath}`);
  }
  const homepage =
    pkg.homepage ||
    (typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url?.replace(/^git\+/, '')) ||
    '';
  return {
    name: pkg.name || relPath,
    version: pkg.version || 'unknown',
    license: typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license),
    homepage,
    text: rawText.replace(/\r\n/g, '\n'),
  };
}

function readExplicitLicense({ name, version, license, homepage, filePath, preamble }) {
  if (!existsSync(filePath)) {
    throw new Error(`Missing explicit license file: ${filePath}`);
  }
  const body = readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').trim();
  return {
    name,
    version,
    license,
    homepage,
    text: preamble ? `${preamble.trim()}\n\n${body}` : body,
  };
}

const pdfjsPkg = JSON.parse(readFileSync(join(webModules, 'pdfjs-dist', 'package.json'), 'utf8'));
const pdfjsVer = pdfjsPkg.version;
const pdfjsRoot = join(webModules, 'pdfjs-dist');

function readNodeForgeBsdEntry() {
  const entry = readPackageEntry(webModules, 'node-forge');
  const bsdStart = entry.text.indexOf('New BSD License (3-clause)');
  const gplMarker = entry.text.indexOf('GNU GENERAL PUBLIC LICENSE');
  if (bsdStart === -1 || gplMarker === -1 || gplMarker <= bsdStart) {
    throw new Error('Unexpected node-forge LICENSE structure');
  }
  const bsdBlock = entry.text
    .slice(bsdStart, gplMarker)
    .replace(/-+\s*$/, '')
    .trim();
  return {
    ...entry,
    license: 'BSD-3-Clause (elected from dual license: BSD-3-Clause OR GPL-2.0)',
    text: [
      'CafeScribble elects the BSD-3-Clause license option from node-forge\'s dual license',
      '(BSD-3-Clause OR GPL-2.0).',
      '',
      bsdBlock,
    ].join('\n'),
  };
}

function readKatexEntry() {
  const base = readPackageEntry(webModules, 'katex');
  const fontNotice = [
    'BUNDLED MATH FONTS NOTICE (SIL Open Font License 1.1):',
    'KaTeX bundles KaTeX_*.woff2, KaTeX_*.woff, and KaTeX_*.ttf math fonts derived from',
    'Computer Modern and AMSFonts (Copyright (c) 2014-2026 Khan Academy and contributors;',
    'Copyright (c) American Mathematical Society). The bundled font files in katex/dist/fonts/',
    'are licensed under the SIL Open Font License, Version 1.1 (OFL-1.1), available at:',
    '  - https://github.com/KaTeX/katex-fonts/blob/main/LICENSE',
    '  - https://openfontlicense.org/',
  ].join('\n');
  return {
    ...base,
    license: 'MIT AND OFL-1.1 (bundled KaTeX .woff2/.woff/.ttf math fonts)',
    text: `${base.text}\n\n${fontNotice}`,
  };
}

const webEntries = [
  readPackageEntry(webModules, 'react'),
  readPackageEntry(webModules, 'react-dom'),
  readPackageEntry(webModules, 'scheduler'),
  readPackageEntry(webModules, 'pdfjs-dist'),
  readExplicitLicense({
    name: 'pdfjs-dist / cmaps (Adobe CMap Resources)',
    version: pdfjsVer,
    license: 'BSD-3-Clause',
    homepage: 'https://github.com/adobe-type-tools/cmap-resources',
    filePath: join(pdfjsRoot, 'cmaps', 'LICENSE'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / iccs (Color Profiles)',
    version: pdfjsVer,
    license: 'CC0-1.0',
    homepage: 'https://github.com/mozilla/pdf.js',
    filePath: join(pdfjsRoot, 'iccs', 'LICENSE'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / standard_fonts (Foxit Standard Fonts / PDFium)',
    version: pdfjsVer,
    license: 'BSD-3-Clause',
    homepage: 'https://pdfium.googlesource.com/pdfium/',
    filePath: join(pdfjsRoot, 'standard_fonts', 'LICENSE_FOXIT'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / standard_fonts (Red Hat Liberation Sans Fonts)',
    version: pdfjsVer,
    license: 'GPL-2.0-only WITH Font-exception-2.0',
    homepage: 'https://github.com/liberationfonts/liberation-fonts',
    filePath: join(pdfjsRoot, 'standard_fonts', 'LICENSE_LIBERATION'),
    preamble: [
      'SOURCE CODE AVAILABILITY NOTICE (GPL v2 Section 3):',
      'CafeScribble redistributes the unmodified LiberationSans-*.ttf font files bundled with',
      'Mozilla pdfjs-dist under the GNU General Public License v2 with the Red Hat Font Exception',
      '(reproduced verbatim below). Corresponding upstream font source files are available at:',
      '  - https://github.com/liberationfonts/liberation-fonts',
      '  - https://github.com/mozilla/pdf.js/tree/master/external/standard_fonts',
      'A written request for corresponding source code (valid for at least three years from',
      'distribution) may also be opened at https://github.com/pyjamacafe/Tissue-Box/issues.',
    ].join('\n'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / wasm (OpenJPEG + Mozilla PDF.js OpenJPEG bindings)',
    version: pdfjsVer,
    license: 'BSD-2-Clause',
    homepage: 'https://github.com/uclouvain/openjpeg',
    filePath: join(pdfjsRoot, 'wasm', 'LICENSE_OPENJPEG'),
    preamble: readFileSync(join(pdfjsRoot, 'wasm', 'LICENSE_PDFJS_OPENJPEG'), 'utf8').replace(/\r\n/g, '\n'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / wasm (PDFium JBIG2 + Mozilla PDF.js JBIG2 bindings)',
    version: pdfjsVer,
    license: 'BSD-3-Clause AND Apache-2.0',
    homepage: 'https://pdfium.googlesource.com/pdfium/',
    filePath: join(pdfjsRoot, 'wasm', 'LICENSE_JBIG2'),
    preamble: readFileSync(join(pdfjsRoot, 'wasm', 'LICENSE_PDFJS_JBIG2'), 'utf8').replace(/\r\n/g, '\n'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / wasm (QCMS + Mozilla PDF.js QCMS bindings)',
    version: pdfjsVer,
    license: 'MIT',
    homepage: 'https://github.com/mozilla/pdf.js',
    filePath: join(pdfjsRoot, 'wasm', 'LICENSE_QCMS'),
    preamble: readFileSync(join(pdfjsRoot, 'wasm', 'LICENSE_PDFJS_QCMS'), 'utf8').replace(/\r\n/g, '\n'),
  }),
  readExplicitLicense({
    name: 'pdfjs-dist / wasm (QuickJS + Mozilla PDF.js QuickJS bindings)',
    version: pdfjsVer,
    license: 'MIT',
    homepage: 'https://bellard.org/quickjs/',
    filePath: join(pdfjsRoot, 'wasm', 'LICENSE_QUICKJS'),
    preamble: readFileSync(join(pdfjsRoot, 'wasm', 'LICENSE_PDFJS_QUICKJS'), 'utf8').replace(/\r\n/g, '\n'),
  }),
  {
    name: 'core-js (bundled inside pdfjs-dist/legacy)',
    version: 'bundled',
    license: 'MIT',
    homepage: 'https://github.com/zloirock/core-js',
    text: [
      'Copyright (c) 2014-2026 Denis Pushkarev',
      '',
      'Permission is hereby granted, free of charge, to any person obtaining a copy',
      'of this software and associated documentation files (the "Software"), to deal',
      'in the Software without restriction, including without limitation the rights',
      'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
      'copies of the Software, and to permit persons to whom the Software is',
      'furnished to do so, subject to the following conditions:',
      '',
      'The above copyright notice and this permission notice shall be included in',
      'all copies or substantial portions of the Software.',
      '',
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
      'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
      'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
      'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
      'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
      'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN',
      'THE SOFTWARE.',
    ].join('\n'),
  },
  readNodeForgeBsdEntry(),
  readKatexEntry(),
  readPackageEntry(webModules, 'pdf-lib'),
  readPackageEntry(webModules, '@pdf-lib/standard-fonts'),
  readPackageEntry(webModules, '@pdf-lib/upng'),
  readPackageEntry(webModules, 'pako'),
  readPackageEntry(webModules, 'tslib'),
  readPackageEntry(webModules, 'workbox-window'),
  readPackageEntry(webModules, 'workbox-core'),
  readPackageEntry(webModules, 'workbox-precaching'),
  readPackageEntry(webModules, 'workbox-routing'),
];

const lazyValFallback = [
  'MIT License',
  '',
  'Copyright (c) Vladimir Krivosheev',
  '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'of this software and associated documentation files (the "Software"), to deal',
  'in the Software without restriction, including without limitation the rights',
  'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
  'copies of the Software, and to permit persons to whom the Software is',
  'furnished to do so, subject to the following conditions:',
  '',
  'The above copyright notice and this permission notice shall be included in all',
  'copies or substantial portions of the Software.',
  '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
  'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
  'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
  'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
  'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
  'SOFTWARE.',
].join('\n');

const desktopEntries = [
  readPackageEntry(desktopModules, 'electron'),
  readPackageEntry(desktopModules, 'electron-updater'),
  readPackageEntry(desktopModules, 'builder-util-runtime'),
  readPackageEntry(desktopModules, 'debug'),
  readPackageEntry(desktopModules, 'electron-updater/node_modules/fs-extra'),
  readPackageEntry(desktopModules, 'electron-updater/node_modules/jsonfile'),
  readPackageEntry(desktopModules, 'electron-updater/node_modules/semver'),
  readPackageEntry(desktopModules, 'electron-updater/node_modules/universalify'),
  readPackageEntry(desktopModules, 'graceful-fs'),
  readPackageEntry(desktopModules, 'js-yaml'),
  readPackageEntry(desktopModules, 'lazy-val', lazyValFallback),
  readPackageEntry(desktopModules, 'lodash.escaperegexp'),
  readPackageEntry(desktopModules, 'lodash.isequal'),
  readPackageEntry(desktopModules, 'ms'),
  readPackageEntry(desktopModules, 'sax'),
  readPackageEntry(desktopModules, 'tiny-typed-emitter'),
  readPackageEntry(desktopModules, 'argparse'),
];

function formatSection(title, entries) {
  const parts = [
    '################################################################################',
    title,
    '################################################################################',
    '',
  ];
  for (const e of entries) {
    parts.push('--------------------------------------------------------------------------------');
    parts.push(`Package:  ${e.name} (${e.version})`);
    parts.push(`License:  ${e.license}`);
    if (e.homepage) parts.push(`Homepage: ${e.homepage}`);
    parts.push('--------------------------------------------------------------------------------');
    parts.push('');
    parts.push(e.text);
    parts.push('');
  }
  return parts.join('\n');
}

function parseCargoLockVersions(lockPath) {
  const raw = readFileSync(lockPath, 'utf8').replace(/\r\n/g, '\n');
  const versions = new Map();
  for (const block of raw.split('[[package]]')) {
    const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(block);
    const verMatch = /^\s*version\s*=\s*"([^"]+)"/m.exec(block);
    if (nameMatch && verMatch && !versions.has(nameMatch[1])) {
      versions.set(nameMatch[1], verMatch[1]);
    }
  }
  return versions;
}

const repoMitBody = readFileSync(resolve(repoRoot, 'LICENSE'), 'utf8')
  .replace(/\r\n/g, '\n')
  .split('\n')
  .filter((line) => !/^Copyright\s+\(c\)/i.test(line.trim()))
  .join('\n')
  .trim();

const cargoLockVersions = parseCargoLockVersions(
  resolve(repoRoot, 'rust', 'tissue-core', 'Cargo.lock')
);

const RUST_CRATE_SPECS = [
  {
    name: 'flate2',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rust-lang/flate2-rs',
    copyright: 'Copyright (c) 2014 Alex Crichton and flate2 contributors',
  },
  {
    name: 'miniz_oxide',
    license: 'MIT OR Zlib OR Apache-2.0',
    homepage: 'https://github.com/Frommi/miniz_oxide',
    copyright: 'Copyright (c) 2017-2024 oyvindln, Rich Geldreich, and miniz_oxide contributors',
  },
  {
    name: 'crc32fast',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/srijs/rust-crc32fast',
    copyright: 'Copyright (c) 2018 Sam Rijs and Alex Crichton',
  },
  {
    name: 'adler2',
    license: '0BSD OR MIT OR Apache-2.0',
    homepage: 'https://github.com/oyvindln/adler2',
    copyright: 'Copyright (c) Jonas Schievink and oyvindln',
  },
  {
    name: 'simd-adler32',
    license: 'MIT',
    homepage: 'https://github.com/mcountryman/simd-adler32',
    copyright: 'Copyright (c) 2020 Marvin Countryman',
  },
  {
    name: 'serde',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/serde-rs/serde',
    copyright: 'Copyright (c) Erick Tryzelaar and David Tolnay',
  },
  {
    name: 'serde_core',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/serde-rs/serde',
    copyright: 'Copyright (c) Erick Tryzelaar and David Tolnay',
  },
  {
    name: 'serde_derive',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/serde-rs/serde',
    copyright: 'Copyright (c) Erick Tryzelaar and David Tolnay',
  },
  {
    name: 'serde_json',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/serde-rs/json',
    copyright: 'Copyright (c) Erick Tryzelaar and David Tolnay',
  },
  {
    name: 'itoa',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/dtolnay/itoa',
    copyright: 'Copyright (c) David Tolnay',
  },
  {
    name: 'zmij',
    license: 'MIT',
    homepage: 'https://github.com/dtolnay/zmij',
    copyright: 'Copyright (c) David Tolnay and Vitaut',
  },
  {
    name: 'memchr',
    license: 'Unlicense OR MIT',
    homepage: 'https://github.com/BurntSushi/memchr',
    copyright: 'Copyright (c) 2015 Andrew Gallant',
  },
  {
    name: 'sha2',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/RustCrypto/hashes',
    copyright: 'Copyright (c) 2016-2025 RustCrypto Developers',
  },
  {
    name: 'digest',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/RustCrypto/traits',
    copyright: 'Copyright (c) 2017-2025 RustCrypto Developers',
  },
  {
    name: 'block-buffer',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/RustCrypto/utils',
    copyright: 'Copyright (c) 2018-2025 RustCrypto Developers',
  },
  {
    name: 'crypto-common',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/RustCrypto/traits',
    copyright: 'Copyright (c) 2020-2025 RustCrypto Developers',
  },
  {
    name: 'cpufeatures',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/RustCrypto/utils',
    copyright: 'Copyright (c) 2020-2025 RustCrypto Developers',
  },
  {
    name: 'generic-array',
    license: 'MIT',
    homepage: 'https://github.com/fizyk20/generic-array',
    copyright: 'Copyright (c) 2015 Bartlomiej Kamiński and Aaron Trent',
  },
  {
    name: 'typenum',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/paholg/typenum',
    copyright: 'Copyright (c) 2015 Paho Lurie-Gregg and Andre Bogus',
  },
  {
    name: 'cfg-if',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rust-lang/cfg-if',
    copyright: 'Copyright (c) 2014 Alex Crichton',
  },
  {
    name: 'libc',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rust-lang/libc',
    copyright: 'Copyright (c) 2014-2025 The Rust Project Developers',
  },
  {
    name: 'wasm-bindgen',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rustwasm/wasm-bindgen',
    copyright: 'Copyright (c) 2014 Alex Crichton and The wasm-bindgen Developers',
  },
  {
    name: 'wasm-bindgen-shared',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rustwasm/wasm-bindgen',
    copyright: 'Copyright (c) 2014 Alex Crichton and The wasm-bindgen Developers',
  },
  {
    name: 'once_cell',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/matklad/once_cell',
    copyright: 'Copyright (c) 2018 Aleksey Kladov',
  },
  {
    name: 'log',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/rust-lang/log',
    copyright: 'Copyright (c) 2014 The Rust Project Developers',
  },
  {
    name: 'bumpalo',
    license: 'MIT OR Apache-2.0',
    homepage: 'https://github.com/fitzgen/bumpalo',
    copyright: 'Copyright (c) 2019 Nick Fitzgerald',
  },
];

const tissueCoreEntries = RUST_CRATE_SPECS.map((spec) => ({
  name: spec.name,
  version: cargoLockVersions.get(spec.name) || 'bundled',
  license: `${spec.license} (MIT elected where multi-licensed)`,
  homepage: spec.homepage,
  text: `${spec.copyright}\n\n${repoMitBody}`,
}));

const header = [
  'CAFESCRIBBLE — THIRD-PARTY SOFTWARE NOTICES AND LICENSES',
  '========================================================',
  '',
  'CafeScribble itself is licensed under the MIT License (see LICENSE).',
  '',
  '- Native macOS, iOS & iPadOS builds link against Apple system frameworks and',
  '  incorporate the `TissueCore` Rust static library (`rust/tissue-core`), whose',
  '  open-source crate dependencies are listed in Section 3 below.',
  '- Web / PWA builds incorporate the open-source libraries, KaTeX math fonts, and',
  '  PDF runtime assets listed in Section 1 below, plus `TissueCore` compiled to',
  '  WebAssembly (Section 3 below).',
  '- Windows & Linux Desktop builds incorporate Section 1 (renderer/web), Section 2',
  '  (Electron desktop runtime), and Section 3 (`TissueCore` WebAssembly runtime)',
  '  below. Packaged Electron binaries also include Electron\'s `LICENSE` and',
  '  Chromium\'s `LICENSES.chromium.html` alongside the application executable.',
  '',
].join('\n');

function assertDirectRuntimeDepsCovered(pkgPath, entries, label) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const covered = new Set(entries.map((e) => e.name));
  const missing = Object.keys(pkg.dependencies || {}).filter((dep) => !covered.has(dep));
  if (missing.length > 0) {
    throw new Error(`Missing direct ${label} runtime dependencies in THIRD_PARTY_LICENSES.txt: ${missing.join(', ')}`);
  }
}

function assertCargoTomlDepsCovered(cargoTomlPath, entries) {
  const raw = readFileSync(cargoTomlPath, 'utf8').replace(/\r\n/g, '\n');
  const covered = new Set(entries.map((e) => e.name));
  const missing = [];
  let inDeps = false;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('[')) {
      inDeps = /^\[(.*\.)?dependencies\]$/i.test(trimmed);
      continue;
    }
    if (inDeps) {
      const m = /^([A-Za-z0-9_-]+)\s*=/.exec(trimmed);
      if (m && !covered.has(m[1])) {
        missing.push(m[1]);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing direct Rust runtime crates in THIRD_PARTY_LICENSES.txt: ${missing.join(', ')}`);
  }
}

assertDirectRuntimeDepsCovered(resolve(repoRoot, 'web', 'package.json'), webEntries, 'web');
assertDirectRuntimeDepsCovered(resolve(repoRoot, 'desktop', 'package.json'), desktopEntries, 'desktop');
assertCargoTomlDepsCovered(resolve(repoRoot, 'rust', 'tissue-core', 'Cargo.toml'), tissueCoreEntries);

const output = [
  header,
  formatSection('SECTION 1 — WEB / PWA & RENDERER RUNTIME DEPENDENCIES', webEntries),
  formatSection('SECTION 2 — WINDOWS & LINUX ELECTRON DESKTOP DEPENDENCIES', desktopEntries),
  formatSection('SECTION 3 — TISSUECORE (RUST STATICLIB & WEBASSEMBLY) RUNTIME CRATES', tissueCoreEntries),
].join('\n');

writeFileSync(outFile, output, 'utf8');
console.log(
  `Generated ${outFile} (${output.length} bytes, ${webEntries.length} web + ${desktopEntries.length} desktop + ${tissueCoreEntries.length} rust notices).`
);
