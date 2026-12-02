import { describe, expect, test } from 'bun:test';

import { canAdvertiseDirectoryPicker } from './capabilities';

describe('canAdvertiseDirectoryPicker', () => {
  test('a hidden frame never gets the picker, even on the desktop', () => {
    expect(canAdvertiseDirectoryPicker(true, true)).toBe(false);
    expect(canAdvertiseDirectoryPicker(false, true)).toBe(true);
    expect(canAdvertiseDirectoryPicker(false, false)).toBe(false);
  });
});
