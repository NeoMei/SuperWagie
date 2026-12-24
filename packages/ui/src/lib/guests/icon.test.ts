import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import {
  FALLBACK_GUEST_ICON,
  GUEST_BRAND_COLORS,
  guestBrandColor,
  guestPackageIconSrc,
  isGuestPackageSvgIcon,
  resolveGuestIconName,
  resolveGuestToolIcon,
} from './icon.ts';

describe('resolveGuestIconName', () => {
  test('keeps a Remixicon name from the host sprite', () => {
    expect(resolveGuestIconName('git-merge')).toBe('git-merge');
    expect(resolveGuestIconName('task')).toBe('task');
    const gitlab = { icon: 'gitlab' };
    expect(resolveGuestIconName(gitlab.icon)).toBe('gitlab');
  });

  test('falls back for a host product mark', () => {
    expect(resolveGuestIconName('linear')).toBe(FALLBACK_GUEST_ICON);
    expect(resolveGuestIconName('openchamber')).toBe(FALLBACK_GUEST_ICON);
  });

  test('falls back when the sprite has no such Remixicon', () => {
    expect(resolveGuestIconName('not-an-icon')).toBe('apps');
  });

  test('falls back for a package SVG path (rail uses iconSrc)', () => {
    expect(isGuestPackageSvgIcon('icon.svg')).toBe(true);
    expect(resolveGuestIconName('icon.svg')).toBe(FALLBACK_GUEST_ICON);
  });
});

describe('resolveGuestToolIcon', () => {
  const asset = (path: string) => `https://x${path}?t=1`;

  test('keeps a Remixicon name the sprite carries', () => {
    expect(resolveGuestToolIcon('tasks', 'checkbox-circle', asset)).toEqual({ icon: 'checkbox-circle' });
  });

  test('turns a package SVG path into an authenticated asset url', () => {
    expect(resolveGuestToolIcon('tasks', 'icons/tool.svg', asset))
      .toEqual({ icon: FALLBACK_GUEST_ICON, iconSrc: 'https://x/api/guests/tasks/icons/tool.svg?t=1' });
  });

  test('is null without an icon or for a name the sprite does not know', () => {
    expect(resolveGuestToolIcon('tasks', undefined, asset)).toBeNull();
    expect(resolveGuestToolIcon('tasks', 'not-an-icon', asset)).toBeNull();
    expect(resolveGuestToolIcon('tasks', 'linear', asset)).toBeNull();
  });
});

describe('guestPackageIconSrc', () => {
  test('builds an authenticated asset url for package SVGs', () => {
    expect(guestPackageIconSrc('hello', 'icon.svg', (path) => `https://x${path}?t=1`))
      .toBe('https://x/api/guests/hello/icon.svg?t=1');
  });

  test('skips Remixicon names', () => {
    expect(guestPackageIconSrc('gitlab', 'gitlab', (path) => path)).toBe(undefined);
  });
});

describe('guestBrandColor', () => {
  test('returns official brand colors matching each extension icon.svg', () => {
    const xuangeneSvg = readFileSync(new URL('../../../../extensions/xuangene/panel/icon.svg', import.meta.url), 'utf8');
    const clawSvg = readFileSync(new URL('../../../../extensions/clawmessenger/panel/icon.svg', import.meta.url), 'utf8');

    expect(guestBrandColor('openchamber-builtin-xuangene')).toBe('#C45634');
    expect(xuangeneSvg).toContain(`fill="${GUEST_BRAND_COLORS['openchamber-builtin-xuangene']}"`);
    expect(guestBrandColor('openchamber-builtin-clawmessenger')).toBe('#E8622B');
    expect(clawSvg).toContain(`fill="${GUEST_BRAND_COLORS['openchamber-builtin-clawmessenger']}"`);
  });

  test('ignores unknown guests and Object.prototype keys', () => {
    expect(guestBrandColor(undefined)).toBeUndefined();
    expect(guestBrandColor('some-other-guest')).toBeUndefined();
    expect(guestBrandColor('toString')).toBeUndefined();
  });
});
