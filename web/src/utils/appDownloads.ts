export const PRIVACY_BANNER_DISMISSED_VERSION_KEY =
  'tissuebox.dismissedPrivacyBannerVersion.v1';

export const GITHUB_RELEASES_LIST_API_URL =
  'https://api.github.com/repos/pyjamacafe/Tissue-Box/releases?per_page=15';

export const GITHUB_RELEASES_API_URL =
  'https://api.github.com/repos/pyjamacafe/Tissue-Box/releases/latest';

export const GITHUB_RELEASE_DOWNLOAD_BASE =
  'https://github.com/pyjamacafe/Tissue-Box/releases/download';

export type DownloadOSId = 'macos' | 'windows' | 'linux' | 'ios';

export interface ReleaseAssetInfo {
  name: string;
  browser_download_url: string;
  size?: number;
}

export interface GitHubReleaseEntry {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: readonly ReleaseAssetInfo[];
}

export interface OSDownloadPackage {
  id: string;
  os: DownloadOSId;
  label: string;
  arch: string;
  format: string;
  filename: string;
  downloadUrl: string;
  available: boolean;
  releaseTag?: string;
  sizeBytes?: number;
  isPrimary?: boolean;
}

export interface OSDownloadGroup {
  os: DownloadOSId;
  title: string;
  subtitle: string;
  note: string;
  packages: OSDownloadPackage[];
}

export interface ResolvedReleaseDownloads {
  version: string;
  tagName: string;
  fromLiveRelease: boolean;
  groups: OSDownloadGroup[];
}

/**
 * Determines whether the green local-privacy banner should be shown:
 * - Never shown inside the Desktop app (Linux & Windows).
 * - In Web PWA, stays hidden once dismissed for the current version, and reappears
 *   automatically when a newer app version arrives.
 */
export function shouldShowPrivacyBanner(
  currentVersion: string,
  isDesktop: boolean,
  storage?: Pick<Storage, 'getItem'> | null
): boolean {
  if (isDesktop) return false;
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return true;
    const dismissed = store.getItem(PRIVACY_BANNER_DISMISSED_VERSION_KEY);
    return dismissed !== currentVersion;
  } catch {
    return true;
  }
}

export function dismissPrivacyBannerForVersion(
  currentVersion: string,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  try {
    const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store) return;
    store.setItem(PRIVACY_BANNER_DISMISSED_VERSION_KEY, currentVersion);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function detectUserOS(
  userAgent?: string,
  platform?: string
): DownloadOSId | null {
  const ua = (userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')).toLowerCase();
  const plat = (platform ?? (typeof navigator !== 'undefined' ? navigator.platform : '')).toLowerCase();
  if (
    /iphone|ipad|ipod/.test(ua) ||
    (plat === 'macintel' && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
  ) {
    return 'ios';
  }
  if (ua.includes('win') || plat.includes('win')) return 'windows';
  if (ua.includes('mac') || plat.includes('mac')) return 'macos';
  if (ua.includes('linux') || plat.includes('linux')) return 'linux';
  return null;
}

export function formatPackageSize(bytes?: number): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function normalizeVersion(rawTagOrVersion: string): { version: string; tagName: string } {
  const trimmed = rawTagOrVersion.trim();
  const version = trimmed.replace(/^v/i, '') || '0.0.0';
  const tagName = `v${version}`;
  return { version, tagName };
}

function matchAsset(
  assets: readonly ReleaseAssetInfo[],
  predicate: (lowerName: string) => boolean
): ReleaseAssetInfo | undefined {
  return assets.find(
    (a) =>
      typeof a.name === 'string' &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.length > 0 &&
      predicate(a.name.toLowerCase())
  );
}

interface PackageSpec {
  id: string;
  os: DownloadOSId;
  label: string;
  arch: string;
  format: string;
  filename: string;
  isPrimary?: boolean;
  matcher: (lowerName: string) => boolean;
}

/**
 * Resolves each platform package from the newest non-draft release that actually
 * contains a matching binary asset (preventing synthesized 404 URLs when the latest
 * tag is a platform-specific hotfix, and marking packages `available: false` if no
 * release provides them).
 */
export function buildReleaseDownloadGroupsFromReleases(
  releases: readonly GitHubReleaseEntry[],
  fallbackTagOrVersion: string,
  fromLiveRelease = true
): ResolvedReleaseDownloads {
  const validReleases = releases.filter((r) => r && !r.draft);
  const primaryRawTag =
    validReleases.find((r) => typeof r.tag_name === 'string' && r.tag_name.trim())?.tag_name ??
    fallbackTagOrVersion;
  const { version, tagName } = normalizeVersion(primaryRawTag);

  const resolvePkg = (spec: PackageSpec): OSDownloadPackage => {
    for (const rel of validReleases) {
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const matched = matchAsset(assets, spec.matcher);
      if (matched) {
        const relTag =
          typeof rel.tag_name === 'string' && rel.tag_name.trim()
            ? normalizeVersion(rel.tag_name).tagName
            : tagName;
        return {
          id: spec.id,
          os: spec.os,
          label: spec.label,
          arch: spec.arch,
          format: spec.format,
          filename: matched.name,
          downloadUrl: matched.browser_download_url,
          available: true,
          releaseTag: relTag,
          sizeBytes: matched.size,
          isPrimary: spec.isPrimary,
        };
      }
    }

    return {
      id: spec.id,
      os: spec.os,
      label: spec.label,
      arch: spec.arch,
      format: spec.format,
      filename: spec.filename,
      downloadUrl: `${GITHUB_RELEASE_DOWNLOAD_BASE}/${encodeURIComponent(tagName)}/${encodeURIComponent(spec.filename)}`,
      available: !fromLiveRelease,
      isPrimary: spec.isPrimary,
    };
  };

  const groups: OSDownloadGroup[] = [
    {
      os: 'macos',
      title: 'macOS',
      subtitle: 'Native SwiftUI App · Apple Silicon',
      note: 'Drag CafeScribble.app into Applications.',
      packages: [
        resolvePkg({
          id: 'macos-dmg',
          os: 'macos',
          label: 'Installer (.dmg)',
          arch: 'Apple Silicon',
          format: '.dmg',
          filename: `CafeScribble-${version}-macOS-arm64.dmg`,
          isPrimary: true,
          matcher: (n) => n.endsWith('.dmg'),
        }),
        resolvePkg({
          id: 'macos-zip',
          os: 'macos',
          label: 'App Archive (.zip)',
          arch: 'Apple Silicon',
          format: '.zip',
          filename: `CafeScribble-${version}-macOS-arm64.zip`,
          matcher: (n) => n.endsWith('.zip') && n.includes('macos'),
        }),
      ],
    },
    {
      os: 'windows',
      title: 'Windows',
      subtitle: 'Offline Desktop App · Auto-Updating',
      note: 'Run the installer; future updates download automatically.',
      packages: [
        resolvePkg({
          id: 'win-x64',
          os: 'windows',
          label: 'Windows x64',
          arch: 'Intel / AMD',
          format: '.exe',
          filename: `CafeScribble-${version}-Windows-x64.exe`,
          isPrimary: true,
          matcher: (n) =>
            n.endsWith('.exe') &&
            (n.includes('x64') || n.includes('x86_64') || n.includes('amd64')),
        }),
        resolvePkg({
          id: 'win-arm64',
          os: 'windows',
          label: 'Windows ARM64',
          arch: 'ARM64',
          format: '.exe',
          filename: `CafeScribble-${version}-Windows-arm64.exe`,
          matcher: (n) => n.endsWith('.exe') && (n.includes('arm64') || n.includes('aarch64')),
        }),
      ],
    },
    {
      os: 'linux',
      title: 'Linux',
      subtitle: 'Offline Desktop App · Auto-Updating',
      note: 'Install .deb via apt or run the portable .AppImage directly.',
      packages: [
        resolvePkg({
          id: 'linux-deb-x64',
          os: 'linux',
          label: 'Debian / Ubuntu',
          arch: 'x64 (amd64)',
          format: '.deb',
          filename: `CafeScribble-${version}-Linux-amd64.deb`,
          isPrimary: true,
          matcher: (n) =>
            n.endsWith('.deb') &&
            (n.includes('amd64') || n.includes('x64') || n.includes('x86_64')),
        }),
        resolvePkg({
          id: 'linux-appimage-x64',
          os: 'linux',
          label: 'Universal AppImage',
          arch: 'x64 (x86_64)',
          format: '.AppImage',
          filename: `CafeScribble-${version}-Linux-x86_64.AppImage`,
          matcher: (n) =>
            n.endsWith('.appimage') &&
            (n.includes('x86_64') || n.includes('x64') || n.includes('amd64')),
        }),
        resolvePkg({
          id: 'linux-deb-arm64',
          os: 'linux',
          label: 'Debian / Ubuntu',
          arch: 'ARM64',
          format: '.deb',
          filename: `CafeScribble-${version}-Linux-arm64.deb`,
          matcher: (n) => n.endsWith('.deb') && (n.includes('arm64') || n.includes('aarch64')),
        }),
        resolvePkg({
          id: 'linux-appimage-arm64',
          os: 'linux',
          label: 'Universal AppImage',
          arch: 'ARM64',
          format: '.AppImage',
          filename: `CafeScribble-${version}-Linux-arm64.AppImage`,
          matcher: (n) =>
            n.endsWith('.appimage') && (n.includes('arm64') || n.includes('aarch64')),
        }),
      ],
    },
    {
      os: 'ios',
      title: 'iPadOS / iOS',
      subtitle: 'Native SwiftUI App · Apple Pencil',
      note: 'Unsigned .ipa — install via Xcode, AltStore, SideStore, or Sideloadly.',
      packages: [
        resolvePkg({
          id: 'ios-ipa',
          os: 'ios',
          label: 'iPadOS / iOS Package',
          arch: 'ARM64',
          format: '.ipa',
          filename: `CafeScribble-${version}-iOS-arm64.ipa`,
          isPrimary: true,
          matcher: (n) =>
            n.endsWith('.ipa') &&
            (n.includes('-ios-') || (!n.includes('-ipad-') && !n.includes('-iphone-'))),
        }),
      ],
    },
  ];

  return { version, tagName, fromLiveRelease, groups };
}

export function buildReleaseDownloadGroups(
  rawTagOrVersion: string,
  assets: readonly ReleaseAssetInfo[] = [],
  fromLiveRelease = false
): ResolvedReleaseDownloads {
  return buildReleaseDownloadGroupsFromReleases(
    [{ tag_name: rawTagOrVersion, assets }],
    rawTagOrVersion,
    fromLiveRelease
  );
}

let cachedRelease: { fetchedAt: number; data: ResolvedReleaseDownloads } | null = null;
const CACHE_TTL_MS = 10 * 60 * 1000;

export function clearReleaseDownloadsCache(): void {
  cachedRelease = null;
}

export async function fetchLatestReleaseDownloads(
  fallbackVersion: string
): Promise<ResolvedReleaseDownloads> {
  if (cachedRelease && Date.now() - cachedRelease.fetchedAt < CACHE_TTL_MS) {
    return cachedRelease.data;
  }

  // 1. Query recent releases (`?per_page=15`) so each platform resolves from the newest
  //    release that actually ships an asset for that platform.
  try {
    const listRes = await fetch(GITHUB_RELEASES_LIST_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (listRes.ok) {
      const listJson = (await listRes.json()) as unknown;
      if (Array.isArray(listJson)) {
        const valid = (listJson as GitHubReleaseEntry[]).filter((r) => r && !r.draft);
        if (valid.length > 0) {
          const resolved = buildReleaseDownloadGroupsFromReleases(valid, fallbackVersion, true);
          cachedRelease = { fetchedAt: Date.now(), data: resolved };
          return resolved;
        }
      }
    }
  } catch {
    // Fall through to `/releases/latest` fallback
  }

  // 2. Fallback to `/releases/latest`
  try {
    const res = await fetch(GITHUB_RELEASES_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) {
      throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as GitHubReleaseEntry;
    const resolved = buildReleaseDownloadGroupsFromReleases([json], fallbackVersion, true);
    cachedRelease = { fetchedAt: Date.now(), data: resolved };
    return resolved;
  } catch {
    return buildReleaseDownloadGroups(fallbackVersion, [], false);
  }
}

/**
 * Initiates a direct package download in the browser without navigating away from the app.
 */
export function triggerPackageDownload(url: string, filename: string): void {
  if (!url) return;
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
