import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '@openchamber/sdk';

import { createFailureStore, FAILURE_MESSAGE_MAX, failureKey, type FailureStorage, type TaskFailure } from './failures.ts';

const fakeStorage = (limit = Number.POSITIVE_INFINITY) => {
  const values = new Map<string, JsonValue>();
  const scopes: Array<string | undefined> = [];
  const storage: FailureStorage & { values: Map<string, JsonValue>; scopes: Array<string | undefined> } = {
    values,
    scopes,
    get: async (key, options) => {
      scopes.push(options?.scope);
      return values.get(key);
    },
    set: async (key, value, options) => {
      scopes.push(options?.scope);
      if (JSON.stringify(value).length > limit) throw new Error('Device storage value exceeds 64 KiB.');
      values.set(key, value);
    },
    delete: async (key, options) => {
      scopes.push(options?.scope);
      values.delete(key);
    },
  };
  return storage;
};

const reason = (code: string, at = 7): TaskFailure => ({ code, message: `reason ${code}`, at });

describe('任务失败原因', () => {
  test('按 fail:<taskId> 写入，写后读回，且用 device 作用域', async () => {
    const storage = fakeStorage();
    const store = createFailureStore(storage);
    const failure = reason('claim-conflict');
    await store.write('tsk_01', failure);
    expect(storage.values.get(failureKey('tsk_01'))).toEqual(failure);
    expect(await store.read('tsk_01')).toEqual(failure);
    expect(storage.scopes).toEqual(['device']);
  });

  test('新面板从 device storage 读回上次的原因', async () => {
    const storage = fakeStorage();
    const failure = reason('claim-conflict');
    storage.values.set(failureKey('tsk_01'), failure);
    const store = createFailureStore(storage);
    expect(await store.read('tsk_01')).toEqual(failure);
    expect(storage.scopes).toEqual(['device']);
  });

  test('bind-failed 的 sessionId 跟着记录一起存取', async () => {
    const store = createFailureStore(fakeStorage());
    const failure: TaskFailure = { code: 'bind-failed', message: '绑定失败', at: 1, sessionId: 'ses_9' };
    await store.write('tsk_01', failure);
    expect(await store.read('tsk_01')).toEqual(failure);
  });

  test('bind-failed 的目录与送达标记也要跨面板存活', async () => {
    const storage = fakeStorage();
    const failure: TaskFailure = {
      code: 'bind-failed', message: '绑定失败', at: 1,
      sessionId: 'ses_9', directory: 'D:\\work\\order center', promptDispatched: true,
    };
    await createFailureStore(storage).write('tsk_01', failure);
    const reread = createFailureStore(storage);
    expect(await reread.read('tsk_01')).toEqual(failure);
  });

  test('同一个任务覆盖写，不是追加', async () => {
    const storage = fakeStorage();
    const store = createFailureStore(storage);
    await store.write('tsk_01', reason('first'));
    await store.write('tsk_01', reason('second'));
    expect(await store.read('tsk_01')).toEqual(reason('second'));
    expect(storage.values.size).toBe(1);
  });

  test('clear 删掉内存与存储，之后再读为空', async () => {
    const storage = fakeStorage();
    const store = createFailureStore(storage);
    await store.write('tsk_01', reason('claim-failed'));
    await store.clear('tsk_01');
    expect(await store.read('tsk_01')).toBeNull();
    expect(storage.values.has(failureKey('tsk_01'))).toBe(false);
    expect(storage.scopes).toEqual(['device', 'device']);
  });

  test('存储 delete 抛错时，clear 仍然让本条在本面板里读为空', async () => {
    const storage = fakeStorage();
    const store = createFailureStore(storage);
    await store.write('tsk_01', reason('claim-failed'));
    storage.delete = async () => { throw new Error('device storage delete failed'); };
    await store.clear('tsk_01');
    expect(storage.values.has(failureKey('tsk_01'))).toBe(true);
    expect(await store.read('tsk_01')).toBeNull();
  });

  test('clear 之后再写会恢复显示', async () => {
    const store = createFailureStore(fakeStorage());
    await store.write('tsk_01', reason('first'));
    await store.clear('tsk_01');
    await store.write('tsk_01', reason('again'));
    expect(await store.read('tsk_01')).toEqual(reason('again'));
  });

  test('键不存在读到空', async () => {
    expect(await createFailureStore(fakeStorage()).read('tsk_404')).toBeNull();
  });

  test('存坏的值读到空，不抛错', async () => {
    const storage = fakeStorage();
    storage.values.set(failureKey('tsk_02'), { code: 1, message: true, at: 'yesterday' });
    expect(await createFailureStore(storage).read('tsk_02')).toBeNull();
  });

  test('宿主不支持 device storage 时退回内存', async () => {
    const unsupported = () => Promise.reject(Object.assign(new Error('This host does not support device storage.'), { code: 'UNSUPPORTED' }));
    const store = createFailureStore({ get: unsupported, set: unsupported, delete: unsupported });
    expect(await store.read('tsk_03')).toBeNull();
    const failure = reason('claim-failed');
    await store.write('tsk_03', failure);
    expect(await store.read('tsk_03')).toEqual(failure);
  });

  test('超长消息先截断，写进去的值仍低于 64 KiB', async () => {
    const storage = fakeStorage(65_536);
    const store = createFailureStore(storage);
    await store.write('tsk_04', { code: 'daemon-error', message: 'x'.repeat(200_000), at: 1 });
    const stored = await store.read('tsk_04');
    expect(stored?.message.length).toBe(FAILURE_MESSAGE_MAX);
    expect(JSON.stringify(storage.values.get(failureKey('tsk_04'))).length).toBeLessThan(65_536);
  });
});
