#!/usr/bin/env node
/**
 * Generates repo-root `THIRD_PARTY_LICENSES.txt` with verbatim copyright and license notices
 * for all shipped runtime dependencies and bundled assets across Web/PWA and Electron Desktop.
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
      'Tissue Box elects the BSD-3-Clause license option from node-forge\'s dual license',
      '(BSD-3-Clause OR GPL-2.0).',
      '',
      bsdBlock,
    ].join('\n'),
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
      'Tissue Box redistributes the unmodified LiberationSans-*.ttf font files bundled with',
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

const header = [
  'TISSUE BOX — THIRD-PARTY SOFTWARE NOTICES AND LICENSES',
  '======================================================',
  '',
  'Tissue Box itself is licensed under the MIT License (see LICENSE).',
  '',
  '- Native macOS & iPadOS builds link exclusively against Apple system frameworks',
  '  and include no third-party libraries.',
  '- Web / PWA builds incorporate the open-source libraries and PDF runtime assets',
  '  listed in Section 1 below.',
  '- Windows & Linux Desktop builds incorporate both Section 1 (renderer/web) and',
  '  Section 2 (Electron desktop runtime) below. Packaged Electron binaries also',
  '  include Electron\'s `LICENSE` and Chromium\'s `LICENSES.chromium.html` alongside',
  '  the application executable.',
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

assertDirectRuntimeDepsCovered(resolve(repoRoot, 'web', 'package.json'), webEntries, 'web');
assertDirectRuntimeDepsCovered(resolve(repoRoot, 'desktop', 'package.json'), desktopEntries, 'desktop');

const output = [
  header,
  formatSection('SECTION 1 — WEB / PWA & RENDERER RUNTIME DEPENDENCIES', webEntries),
  formatSection('SECTION 2 — WINDOWS & LINUX ELECTRON DESKTOP DEPENDENCIES', desktopEntries),
].join('\n');

writeFileSync(outFile, output, 'utf8');
console.log(`Generated ${outFile} (${output.length} bytes, ${webEntries.length} web + ${desktopEntries.length} desktop notices).`);
