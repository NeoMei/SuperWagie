import { describe, expect, test } from 'bun:test';

import type { JsonValue } from '@openchamber/sdk';

import { AUTO_UPDATE_KEY, readAutoUpdate, writeAutoUpdate, type AutoUpdateStorage } from './auto-update.ts';

const storage = (stored: JsonValue | undefined, error = false): AutoUpdateStorage => ({
  get: async (key, options) => {
    expect(key).toBe(AUTO_UPDATE_KEY);
    expect(options).toEqual({ scope: 'device' });
    if (error) throw new Error('storage down');
    return stored;
  },
  set: async () => {},
});

describe('readAutoUpdate', () => {
  test('没有存过时默认开启', async () => {
    expect(await readAutoUpdate(storage(undefined))).toBe(true);
  });

  test('{enabled:false} 读成关闭，{enabled:true} 读成开启', async () => {
    expect(await readAutoUpdate(storage({ enabled: false }))).toBe(false);
    expect(await readAutoUpdate(storage({ enabled: true }))).toBe(true);
  });

  test('坏值按默认开启处理', async () => {
    expect(await readAutoUpdate(storage('broken'))).toBe(true);
    expect(await readAutoUpdate(storage([1, 2]))).toBe(true);
    expect(await readAutoUpdate(storage(null))).toBe(true);
  });

  test('存储抛错返回 null，调用方自己决定', async () => {
    expect(await readAutoUpdate(storage(undefined, true))).toBeNull();
  });
});

describe('writeAutoUpdate', () => {
  test('写 device 设置键，值是 {enabled}', async () => {
    const calls: Array<{ key: string; value: JsonValue; options?: unknown }> = [];
    await writeAutoUpdate({
      get: async () => undefined,
      set: async (key, value, options) => { calls.push({ key, value, options }); },
    }, false);
    expect(calls).toEqual([{ key: AUTO_UPDATE_KEY, value: { enabled: false }, options: { scope: 'device' } }]);
  });
});
