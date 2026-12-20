import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { diagnosticsLogger } from './utils/diagnosticsLogger';
import { initTissueCoreWasm } from './wasm/tissueCore';
import './index.css';

diagnosticsLogger.installGlobalErrorHooks();

const PRELOAD_RELOAD_GUARD_KEY = 'cafescribble.vitePreloadReloaded';
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (sessionStorage.getItem(PRELOAD_RELOAD_GUARD_KEY) !== '1') {
      sessionStorage.setItem(PRELOAD_RELOAD_GUARD_KEY, '1');
      event.preventDefault();
      window.location.reload();
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
});

// Register offline-capable PWA service worker with automatic updates
registerSW({ immediate: true });

async function bootstrap() {
  const rootEl = document.getElementById('root')!;
  try {
    const [, { default: App }] = await Promise.all([initTissueCoreWasm(), import('./App')]);
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  } catch (err) {
    console.error('Failed to initialize CafeScribble:', err);
    const message = err instanceof Error ? err.message : String(err);
    rootEl.textContent = `Unable to start CafeScribble (${message}). Please reload the page.`;
  }
}

void bootstrap();
