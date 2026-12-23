/** Installer links for the sign-in page, taken from the latest GitHub release. */
const REPO = 'yagizylldrm/mostnewZirZirCord';
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
export const RELEASE_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;

export type Platform = 'windows' | 'mac' | 'linux' | 'android';

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

// The names carry the version, so match on the ending.
const DOWNLOADS: { id: string; platform: Platform; label: string; file: RegExp }[] = [
  { id: 'windows', platform: 'windows', label: 'Windows', file: /_x64-setup\.exe$/ },
  { id: 'mac-arm', platform: 'mac', label: 'macOS (Apple Silicon)', file: /_aarch64\.dmg$/ },
  { id: 'mac-intel', platform: 'mac', label: 'macOS (Intel)', file: /_x64\.dmg$/ },
  { id: 'linux', platform: 'linux', label: 'Linux (.deb)', file: /_amd64\.deb$/ },
  { id: 'android', platform: 'android', label: 'Android (APK)', file: /\.apk$/ },
];

export function downloadLinks(assets: ReleaseAsset[]) {
  return DOWNLOADS.map(({ file, ...d }) => ({ ...d, href: assets.find((a) => file.test(a.name))?.browser_download_url ?? RELEASES_URL }));
}

export function detectPlatform(ua: string): Platform | null {
  if (/iPhone|iPad|iPod/.test(ua)) return null; // no iOS build (and their UA says "like Mac OS X")
  if (/Android/.test(ua)) return 'android'; // before Linux: Android's UA names both
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac/.test(ua)) return 'mac';
  return /Linux/.test(ua) ? 'linux' : null;
}
