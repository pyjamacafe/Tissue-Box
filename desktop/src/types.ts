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

export interface DesktopMeta {
  isDesktop: true;
  platform: NodeJS.Platform;
  arch: string;
  version: string;
  packageType: string;
}

export interface DesktopOpenFilePayload {
  name: string;
  filePath: string;
  bytes: Uint8Array;
  /** True when launched from OS file open / double-click / CLI argument (as opposed to in-app Open dialog). */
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

// MARK: - Digital Signature & DSC Hardware Token IPC Types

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
