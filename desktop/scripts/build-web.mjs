import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, '..');
const webDir = resolve(desktopDir, '..', 'web');
const webDistDir = resolve(webDir, 'dist');
const targetDistDir = resolve(desktopDir, 'web-dist');

const desktopPkg = JSON.parse(readFileSync(resolve(desktopDir, 'package.json'), 'utf8'));

const env = {
  ...process.env,
  VITE_DESKTOP: '1',
  VITE_BASE_PATH: './',
  VITE_APP_VERSION: process.env.VITE_APP_VERSION || desktopPkg.version,
};

console.log(`[desktop] Building web bundle (v${env.VITE_APP_VERSION}) for desktop...`);
execSync('npm run build', {
  cwd: webDir,
  stdio: 'inherit',
  env,
});

if (!existsSync(webDistDir)) {
  throw new Error(`Expected web build output at ${webDistDir}`);
}

rmSync(targetDistDir, { recursive: true, force: true });
mkdirSync(targetDistDir, { recursive: true });
cpSync(webDistDir, targetDistDir, { recursive: true });
console.log(`[desktop] Copied web/dist -> desktop/web-dist`);
