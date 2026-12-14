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
  isExternalLaunch?: boolean;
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

export interface DesktopPKCS11DriverInfo {
  name: string;
  path: string;
}

export interface DesktopWindowsCertIdentityRaw {
  thumbprint: string;
  friendlyName: string;
  certBase64: string;
  chainBase64: string[];
}

export interface DesktopWindowsSignRequest {
  thumbprint: string;
  contentBase64: string;
  tsaURL?: string;
}

export interface DesktopWindowsSignResult {
  ok: boolean;
  cmsBase64?: string;
  error?: string;
}

export interface DesktopPKCS11IdentityRaw {
  libraryPath: string;
  driverName: string;
  slotID: number;
  tokenLabel: string;
  objectIDHex: string;
  certBase64: string;
}

export interface DesktopPKCS11SignRequest {
  libraryPath: string;
  slotID: number;
  objectIDHex: string;
  pin: string;
  messageBase64: string;
  isEC: boolean;
  tsaURL?: string;
}

export interface DesktopPKCS11SignResult {
  ok: boolean;
  signatureBase64?: string;
  tsaTokenBase64?: string;
  error?: string;
}

export interface DesktopTSARequest {
  signatureBase64: string;
  tsaURL: string;
}

export interface DesktopTSAResult {
  ok: boolean;
  tsaTokenBase64?: string;
  error?: string;
}

export interface DesktopMarkdownChangedPayload {
  filePath: string;
  content: string;
  mtimeMs: number;
}

export interface DesktopMarkdownWriteResult {
  ok: boolean;
  error?: string;
}

export type DesktopDictionaryLookupResponse =
  | { status: 'ok'; data: unknown }
  | { status: 'not_found' }
  | { status: 'error'; message: string };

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
  // Digital Signature & DSC Hardware Token Bridge
  discoverPKCS11Drivers?: (customPath?: string) => Promise<DesktopPKCS11DriverInfo[]>;
  pickPKCS11DriverFile?: () => Promise<string | null>;
  listWindowsCertStoreIdentities?: () => Promise<DesktopWindowsCertIdentityRaw[]>;
  signWithWindowsCertStore?: (req: DesktopWindowsSignRequest) => Promise<DesktopWindowsSignResult>;
  listPKCS11Identities?: (
    customDriverPath?: string,
    pin?: string
  ) => Promise<{ items: DesktopPKCS11IdentityRaw[]; error?: string }>;
  signWithPKCS11?: (req: DesktopPKCS11SignRequest) => Promise<DesktopPKCS11SignResult>;
  verifyCertificateChainWithOS?: (chainDerBase64: string[]) => Promise<{ trusted: boolean }>;
  requestRFC3161Timestamp?: (req: DesktopTSARequest) => Promise<DesktopTSAResult>;
  // First-class Markdown Live Reload, Save Back, Local Assets, & HTML Print/PDF
  watchMarkdownFile?: (filePath: string) => Promise<boolean>;
  unwatchMarkdownFile?: (filePath: string) => Promise<void>;
  writeMarkdownFile?: (filePath: string, content: string) => Promise<DesktopMarkdownWriteResult>;
  resolveLocalAsset?: (markdownFilePath: string, relativeSrc: string) => Promise<string | null>;
  printHTMLToPDF?: (html: string, title?: string) => Promise<Uint8Array | null>;
  printHTML?: (html: string, title?: string) => Promise<boolean>;
  onMarkdownFileChanged?: (callback: (payload: DesktopMarkdownChangedPayload) => void) => () => void;
  // Multi-window support for Tabbed view dedicated board windows
  openBoardWindow?: (boardId: string) => Promise<boolean>;
  closeCurrentWindow?: () => Promise<boolean>;
  // Local filesystem path lookup for dragged-and-dropped File objects (Electron 32+ sandbox-safe)
  getPathForFile?: (file: File) => string;
  // Dictionary Look Up (native macOS popover + on-demand main-process lookup for Windows/Linux)
  showDefinitionForSelection?: () => Promise<boolean>;
  lookupWord?: (word: string) => Promise<DesktopDictionaryLookupResponse>;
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
