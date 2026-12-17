import React from 'react';
import ReactDOM from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { diagnosticsLogger } from './utils/diagnosticsLogger';
import { initTissueCoreWasm } from './wasm/tissueCore';
import './index.css';

diagnosticsLogger.installGlobalErrorHooks();

// Register offline-capable PWA service worker with automatic updates
registerSW({ immediate: true });

void initTissueCoreWasm().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
