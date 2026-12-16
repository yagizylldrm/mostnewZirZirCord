import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
const fonts = Object.keys(pkg.dependencies).filter((d) => d.startsWith('@fontsource/'));
const licenseFile = (font: string) => join(root, 'public', 'licenses', `OFL-${font.split('/')[1]}.txt`);

// Checks the source of the distribution (public/ is copied into every build as is); the built output was checked by hand per release.
describe('font licences shipped with the web build (public/licenses)', () => {
  it('the web app bundles at least the two sign-in fonts', () => {
    expect(fonts).toEqual(expect.arrayContaining(['@fontsource/courier-prime', '@fontsource/vt323']));
  });

  describe.each(fonts)('%s', (font) => {
    it('ships its own licence text (copied from the package) under public/licenses', () => {
      const shipped = licenseFile(font);
      expect(existsSync(shipped), `missing ${shipped}`).toBe(true);
      const upstream = readFileSync(require.resolve(`${font}/LICENSE`), 'utf8');
      expect(readFileSync(shipped, 'utf8')).toBe(upstream);
      expect(upstream).toMatch(/^Copyright /);
      expect(upstream).toContain('SIL OPEN FONT LICENSE Version 1.1');
    });

    it('is named in the notice file', () => {
      const notice = readFileSync(join(root, 'public', 'licenses', 'NOTICE.txt'), 'utf8');
      expect(notice).toContain(licenseFile(font).split('/').pop()!);
    });
  });
});
