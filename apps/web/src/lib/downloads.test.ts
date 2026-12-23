import { describe, expect, it } from 'vitest';
import { RELEASES_URL, detectPlatform, downloadLinks } from './downloads';

const asset = (name: string) => ({ name, browser_download_url: `https://example.test/${name}` });
// The file names of a real release (desktop-v0.1.5), signatures included.
const release = [
  'latest.json',
  'ZirZirCord-0.1.5-1.x86_64.rpm',
  'ZirZirCord-0.1.5-6.apk',
  'ZirZirCord.flatpak',
  'ZirZirCord_0.1.5_aarch64.dmg',
  'ZirZirCord_0.1.5_amd64.AppImage',
  'ZirZirCord_0.1.5_amd64.deb',
  'ZirZirCord_0.1.5_amd64.deb.sig',
  'ZirZirCord_0.1.5_x64-setup.exe.sig',
  'ZirZirCord_0.1.5_x64-setup.exe',
  'ZirZirCord_0.1.5_x64.dmg',
  'ZirZirCord_x64.app.tar.gz',
].map(asset);

describe('downloadLinks', () => {
  it('points every button at its own installer', () => {
    expect(Object.fromEntries(downloadLinks(release).map((d) => [d.id, d.href.split('/').pop()]))).toEqual({
      windows: 'ZirZirCord_0.1.5_x64-setup.exe',
      'mac-arm': 'ZirZirCord_0.1.5_aarch64.dmg',
      'mac-intel': 'ZirZirCord_0.1.5_x64.dmg',
      linux: 'ZirZirCord_0.1.5_amd64.deb',
      android: 'ZirZirCord-0.1.5-6.apk',
    });
  });

  it('falls back to the releases page for a missing file', () => {
    expect(downloadLinks([]).every((d) => d.href === RELEASES_URL)).toBe(true);
    expect(downloadLinks(release.filter((a) => !a.name.endsWith('.apk'))).find((d) => d.id === 'android')!.href).toBe(RELEASES_URL);
  });
});

describe('detectPlatform', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'mac'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'linux'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9)', 'android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', null],
  ])('%s → %s', (ua, expected) => {
    expect(detectPlatform(ua)).toBe(expected);
  });
});
