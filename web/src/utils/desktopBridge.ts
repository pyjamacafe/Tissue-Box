export type DesktopUpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'
  | 'unsupported';

export interface DesktopUpdateStatus {
  state: DesktopUpdateState;
  version?: string;
  releaseDate?: string;
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
  message?: string;
}

export interface DesktopUpdateSettings {
  autoCheck: boolean;
  autoDownload: boolean;
}

export interface DesktopOpenFilePayload {
  name: string;
  filePath: string;
  bytes: Uint8Array;
}

export interface DesktopSaveFileRequest {
  defaultName: string;
  bytes: Uint8Array;
  mimeType?: string;
}

export interface DesktopSaveFileResult {
  saved: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
}

export type DiagnosticLogLevel = 'info' | 'warn' | 'error';

export interface DesktopDiagnosticsStatus {
  enabled: boolean;
  logPath: string;
  exists: boolean;
  sizeBytes: number;
}

export interface DesktopDiagnosticLogEntry {
  level: DiagnosticLogLevel;
  scope: string;
  message: string;
  details?: string;
}

export interface TissueBoxDesktopBridge {
  readonly isDesktop: true;
  readonly platform: string;
  readonly arch: string;
  readonly version: string;
  readonly packageType: string;
  openFileDialog(): Promise<DesktopOpenFilePayload[]>;
  saveFile(req: DesktopSaveFileRequest): Promise<DesktopSaveFileResult>;
  printPDF(bytes: Uint8Array, title?: string): Promise<boolean>;
  consumePendingFiles(): Promise<DesktopOpenFilePayload[]>;
  onOpenFile(callback: (payload: DesktopOpenFilePayload) => void): () => void;
  openExternal(url: string): Promise<void>;
  getUpdateStatus(): Promise<DesktopUpdateStatus>;
  getUpdateSettings(): Promise<DesktopUpdateSettings>;
  setUpdateSettings(patch: Partial<DesktopUpdateSettings>): Promise<DesktopUpdateSettings>;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  quitAndInstallUpdate(): Promise<void>;
  onUpdateStatus(callback: (status: DesktopUpdateStatus) => void): () => void;
  getDiagnosticsStatus?: () => Promise<DesktopDiagnosticsStatus>;
  setDiagnosticsEnabled?: (enabled: boolean) => Promise<DesktopDiagnosticsStatus>;
  writeDiagnosticLog?: (entry: DesktopDiagnosticLogEntry) => void;
  clearDiagnosticLog?: () => Promise<DesktopDiagnosticsStatus>;
  revealDiagnosticLog?: () => Promise<boolean>;
}

declare global {
  interface Window {
    tissueBoxDesktop?: TissueBoxDesktopBridge;
  }
}

export function getDesktopBridge(): TissueBoxDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.tissueBoxDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
}

export function isDesktopApp(): boolean {
  return getDesktopBridge() !== null;
}

export function formatDesktopPlatformLabel(bridge: TissueBoxDesktopBridge): string {
  const osLabel =
    bridge.platform === 'win32'
      ? 'Windows'
      : bridge.platform === 'linux'
        ? 'Linux'
        : bridge.platform === 'darwin'
          ? 'macOS'
          : bridge.platform;
  const archLabel = bridge.arch === 'x64' ? 'x64' : bridge.arch === 'arm64' ? 'ARM64' : bridge.arch;
  return `${osLabel} ${archLabel}`;
}
