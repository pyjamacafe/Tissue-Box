import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopDiagnosticLogEntry,
  DesktopDiagnosticsStatus,
  DesktopMeta,
  DesktopOpenFilePayload,
  DesktopSaveFileRequest,
  DesktopSaveFileResult,
  DesktopUpdateSettings,
  DesktopUpdateStatus,
} from './types';

const meta = ipcRenderer.sendSync('desktop:get-meta') as DesktopMeta;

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
};

contextBridge.exposeInMainWorld('tissueBoxDesktop', desktopApi);
