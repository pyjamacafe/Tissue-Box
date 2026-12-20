import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  DesktopDiagnosticLogEntry,
  DesktopDiagnosticsStatus,
  DesktopDictionaryLookupResponse,
  DesktopMarkdownChangedPayload,
  DesktopMarkdownWriteResult,
  DesktopMeta,
  DesktopOpenFilePayload,
  DesktopPKCS11DriverInfo,
  DesktopPKCS11IdentityRaw,
  DesktopPKCS11SignRequest,
  DesktopPKCS11SignResult,
  DesktopSaveFileRequest,
  DesktopSaveFileResult,
  DesktopTSARequest,
  DesktopTSAResult,
  DesktopUpdateSettings,
  DesktopUpdateStatus,
  DesktopWindowsCertIdentityRaw,
  DesktopWindowsSignRequest,
  DesktopWindowsSignResult,
} from './types';

const DESKTOP_META_ARG_PREFIX = '--tissuebox-meta=';

function readStartupMeta(): DesktopMeta {
  for (const arg of process.argv) {
    if (arg.startsWith(DESKTOP_META_ARG_PREFIX)) {
      try {
        const parsed = JSON.parse(
          decodeURIComponent(arg.slice(DESKTOP_META_ARG_PREFIX.length))
        ) as Partial<DesktopMeta>;
        if (parsed && parsed.isDesktop === true) {
          return {
            isDesktop: true,
            platform: (parsed.platform ?? process.platform) as NodeJS.Platform,
            arch: typeof parsed.arch === 'string' ? parsed.arch : process.arch,
            version: typeof parsed.version === 'string' ? parsed.version : '',
            packageType: typeof parsed.packageType === 'string' ? parsed.packageType : 'unknown',
          };
        }
      } catch {
        // Fall through to safe defaults
      }
    }
  }
  return {
    isDesktop: true,
    platform: process.platform,
    arch: process.arch,
    version: '',
    packageType: 'unknown',
  };
}

const meta = readStartupMeta();

const desktopApi = {
  isDesktop: true as const,
  platform: meta.platform,
  arch: meta.arch,
  version: meta.version,
  packageType: meta.packageType,

  openFileDialog(): Promise<DesktopOpenFilePayload[]> {
    return ipcRenderer.invoke('desktop:open-file-dialog');
  },

  saveFile(req: DesktopSaveFileRequest): Promise<DesktopSaveFileResult> {
    return ipcRenderer.invoke('desktop:save-file', req);
  },

  printPDF(bytes: Uint8Array, title?: string): Promise<boolean> {
    return ipcRenderer.invoke('desktop:print-pdf', { bytes, title });
  },

  consumePendingFiles(): Promise<DesktopOpenFilePayload[]> {
    return ipcRenderer.invoke('desktop:consume-pending-files');
  },

  onOpenFile(callback: (payload: DesktopOpenFilePayload) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, payload: DesktopOpenFilePayload) => {
      callback(payload);
    };
    ipcRenderer.on('desktop:open-file', listener);
    return () => {
      ipcRenderer.removeListener('desktop:open-file', listener);
    };
  },

  openExternal(url: string): Promise<void> {
    return ipcRenderer.invoke('desktop:open-external', url);
  },

  getUpdateStatus(): Promise<DesktopUpdateStatus> {
    return ipcRenderer.invoke('desktop:get-update-status');
  },

  getUpdateSettings(): Promise<DesktopUpdateSettings> {
    return ipcRenderer.invoke('desktop:get-update-settings');
  },

  setUpdateSettings(patch: Partial<DesktopUpdateSettings>): Promise<DesktopUpdateSettings> {
    return ipcRenderer.invoke('desktop:set-update-settings', patch);
  },

  checkForUpdates(): Promise<void> {
    return ipcRenderer.invoke('desktop:check-for-updates');
  },

  downloadUpdate(): Promise<void> {
    return ipcRenderer.invoke('desktop:download-update');
  },

  quitAndInstallUpdate(): Promise<void> {
    return ipcRenderer.invoke('desktop:quit-and-install-update');
  },

  onUpdateStatus(callback: (status: DesktopUpdateStatus) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, status: DesktopUpdateStatus) => {
      callback(status);
    };
    ipcRenderer.on('desktop:update-status', listener);
    return () => {
      ipcRenderer.removeListener('desktop:update-status', listener);
    };
  },

  getDiagnosticsStatus(): Promise<DesktopDiagnosticsStatus> {
    return ipcRenderer.invoke('desktop:get-diagnostics-status');
  },

  setDiagnosticsEnabled(enabled: boolean): Promise<DesktopDiagnosticsStatus> {
    return ipcRenderer.invoke('desktop:set-diagnostics-enabled', Boolean(enabled));
  },

  writeDiagnosticLog(entry: DesktopDiagnosticLogEntry): void {
    ipcRenderer.send('desktop:write-diagnostic-log', entry);
  },

  clearDiagnosticLog(): Promise<DesktopDiagnosticsStatus> {
    return ipcRenderer.invoke('desktop:clear-diagnostic-log');
  },

  revealDiagnosticLog(): Promise<boolean> {
    return ipcRenderer.invoke('desktop:reveal-diagnostic-log');
  },

  // Digital Signature & DSC USB Token Bridge
  discoverPKCS11Drivers(customPath?: string): Promise<DesktopPKCS11DriverInfo[]> {
    return ipcRenderer.invoke('desktop:dsc-discover-drivers', customPath);
  },

  pickPKCS11DriverFile(): Promise<string | null> {
    return ipcRenderer.invoke('desktop:dsc-pick-driver-file');
  },

  listWindowsCertStoreIdentities(): Promise<DesktopWindowsCertIdentityRaw[]> {
    return ipcRenderer.invoke('desktop:dsc-list-windows-certs');
  },

  signWithWindowsCertStore(req: DesktopWindowsSignRequest): Promise<DesktopWindowsSignResult> {
    return ipcRenderer.invoke('desktop:dsc-sign-windows', req);
  },

  listPKCS11Identities(
    customDriverPath?: string,
    pin?: string
  ): Promise<{ items: DesktopPKCS11IdentityRaw[]; error?: string }> {
    return ipcRenderer.invoke('desktop:dsc-list-pkcs11', { customDriverPath, pin });
  },

  signWithPKCS11(req: DesktopPKCS11SignRequest): Promise<DesktopPKCS11SignResult> {
    return ipcRenderer.invoke('desktop:dsc-sign-pkcs11', req);
  },

  verifyCertificateChainWithOS(chainDerBase64: string[]): Promise<{ trusted: boolean }> {
    return ipcRenderer.invoke('desktop:dsc-verify-os-trust', chainDerBase64);
  },

  requestRFC3161Timestamp(req: DesktopTSARequest): Promise<DesktopTSAResult> {
    return ipcRenderer.invoke('desktop:dsc-request-tsa', req);
  },

  // Markdown Live Reload, Disk Write, Local Asset Resolution, & HTML Print/PDF
  watchMarkdownFile(filePath: string): Promise<boolean> {
    return ipcRenderer.invoke('desktop:watch-markdown', filePath);
  },

  unwatchMarkdownFile(filePath: string): Promise<void> {
    return ipcRenderer.invoke('desktop:unwatch-markdown', filePath);
  },

  writeMarkdownFile(filePath: string, content: string): Promise<DesktopMarkdownWriteResult> {
    return ipcRenderer.invoke('desktop:write-markdown', { filePath, content });
  },

  resolveLocalAsset(markdownFilePath: string, relativeSrc: string): Promise<string | null> {
    return ipcRenderer.invoke('desktop:resolve-local-asset', { markdownFilePath, relativeSrc });
  },

  printHTMLToPDF(html: string, title?: string): Promise<Uint8Array | null> {
    return ipcRenderer.invoke('desktop:print-html-to-pdf', { html, title });
  },

  printHTML(html: string, title?: string): Promise<boolean> {
    return ipcRenderer.invoke('desktop:print-html', { html, title });
  },

  onMarkdownFileChanged(callback: (payload: DesktopMarkdownChangedPayload) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, payload: DesktopMarkdownChangedPayload) => {
      callback(payload);
    };
    ipcRenderer.on('desktop:markdown-file-changed', listener);
    return () => {
      ipcRenderer.removeListener('desktop:markdown-file-changed', listener);
    };
  },

  openBoardWindow(boardId: string): Promise<boolean> {
    return ipcRenderer.invoke('desktop:open-board-window', boardId);
  },

  closeCurrentWindow(): Promise<boolean> {
    return ipcRenderer.invoke('desktop:close-current-window');
  },

  getPathForFile(file: File): string {
    try {
      const resolved = webUtils.getPathForFile(file) || '';
      if (resolved && /\.(md|markdown)$/i.test(resolved)) {
        ipcRenderer.send('desktop:authorize-dropped-markdown', resolved);
      }
      return resolved;
    } catch {
      return '';
    }
  },

  showDefinitionForSelection(): Promise<boolean> {
    return ipcRenderer.invoke('desktop:show-definition-for-selection');
  },

  lookupWord(word: string): Promise<DesktopDictionaryLookupResponse> {
    return ipcRenderer.invoke('desktop:lookup-word', word);
  },
};

contextBridge.exposeInMainWorld('tissueBoxDesktop', desktopApi);
