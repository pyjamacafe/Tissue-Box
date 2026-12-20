import init, { initSync } from './pkg/tissue_core';
export * from './pkg/tissue_core';

let initialized = false;
let initPromise: Promise<void> | null = null;

function getNodeProcess():
  | { versions?: { node?: string }; getBuiltinModule?: (id: string) => unknown }
  | undefined {
  return (
    globalThis as {
      process?: { versions?: { node?: string }; getBuiltinModule?: (id: string) => unknown };
    }
  ).process;
}

export function isTissueCoreInitialized(): boolean {
  return initialized;
}

/**
 * Synchronously initializes the WASM module when running in Node.js (e.g. Vitest).
 * In browser / Electron renderer contexts, `initTissueCoreWasm()` must be awaited at startup.
 */
export function ensureTissueCoreSync(): void {
  if (initialized) return;
  const proc = getNodeProcess();
  if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function') {
    const fs = proc.getBuiltinModule('node:fs') as { readFileSync: (path: string) => Uint8Array };
    const url = proc.getBuiltinModule('node:url') as { fileURLToPath: (u: URL) => string };
    const wasmPath = url.fileURLToPath(new URL('./pkg/tissue_core_bg.wasm', import.meta.url));
    const bytes = fs.readFileSync(wasmPath);
    initSync({ module: bytes });
    initialized = true;
    return;
  }
  throw new Error('TissueCore WASM is not initialized yet. Await initTissueCoreWasm() before synchronous calls.');
}

export async function initTissueCoreWasm(): Promise<void> {
  if (initialized) return;
  const proc = getNodeProcess();
  if (proc?.versions?.node && typeof proc.getBuiltinModule === 'function') {
    ensureTissueCoreSync();
    return;
  }
  if (!initPromise) {
    initPromise = init()
      .then(() => {
        initialized = true;
      })
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}
