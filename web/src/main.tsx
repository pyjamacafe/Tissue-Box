import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { diagnosticsLogger } from './utils/diagnosticsLogger';
import { initTissueCoreWasm } from './wasm/tissueCore';
import './index.css';

diagnosticsLogger.installGlobalErrorHooks();

// Register offline-capable PWA service worker with automatic updates
registerSW({ immediate: true });

async function bootstrap() {
  const rootEl = document.getElementById('root')!;
  try {
    await initTissueCoreWasm();
    const { default: App } = await import('./App');
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  } catch (err) {
    console.error('Failed to initialize Tissue Box:', err);
    const message = err instanceof Error ? err.message : String(err);
    rootEl.textContent = `Unable to start Tissue Box (${message}). Please reload the page.`;
  }
}

void bootstrap();
