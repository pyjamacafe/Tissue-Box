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
