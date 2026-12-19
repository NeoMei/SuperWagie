import { beforeEach, expect, spyOn, test } from 'bun:test';

import { getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import {
  XUANGENE_DEFAULT_WEB_ORIGIN,
  XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY,
  isXuangenePlatformWorkUrl,
  normalizeXuangeneWebOrigin,
  openXuangenePlatformUrl,
  resetXuangenePlatformOriginCache,
  resetXuangeneWorkspaceStoreForTests,
  resolveXuangenePlatformOrigin,
  useXuangeneWorkspaceStore,
} from './workspaceStore';

const stored = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, String(value)); },
    removeItem: (key: string) => { stored.delete(key); },
  },
});

beforeEach(() => {
  stored.clear();
  resetXuangeneWorkspaceStoreForTests();
});

test('only exact-origin work URLs are routed into the embedded platform view', () => {
  const origin = 'https://xuangene.quukk.com';
  expect(isXuangenePlatformWorkUrl('https://xuangene.quukk.com/wf/run/1?tab=runs', origin)).toBe(true);
  expect(isXuangenePlatformWorkUrl('https://xuangene.quukk.com/tasks/42', origin)).toBe(true);
  expect(isXuangenePlatformWorkUrl('https://xuangene.quukk.com/wf/login-redirect', origin)).toBe(true);
  expect(isXuangenePlatformWorkUrl('https://xuangene.quukk.com/tasks/login-fix', origin)).toBe(true);
  expect(isXuangenePlatformWorkUrl('https://xuangene.quukk.com/wf/1?next=/login', origin)).toBe(true);
  for (const url of [
    'https://www.xuangene.com/wf/1',
    'http://xuangene.quukk.com/wf/1',
    'https://xuangene.quukk.com.evil.test/wf/1',
    'https://xuangene.quukk.com/login',
    'https://xuangene.quukk.com/login?cli_callback=oc_client_1',
    'https://xuangene.quukk.com/login/reset',
    'https://xuangene.quukk.com/wf/1?cli_callback=oc_client_1',
    'https://xuangene.quukk.com/unihub?seamless_handoff=abc',
    'https://xuangene.quukk.com/api/config',
    'https://user:pass@xuangene.quukk.com/wf/1',
    'not a url',
  ]) {
    expect(isXuangenePlatformWorkUrl(url, origin)).toBe(false);
  }
});

test('normalizes bare http/https origins and rejects paths, credentials, and other schemes', () => {
  expect(normalizeXuangeneWebOrigin('https://www.xuangene.com/')).toBe('https://www.xuangene.com');
  expect(normalizeXuangeneWebOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
  expect(normalizeXuangeneWebOrigin('https://www.xuangene.com/wf')).toBeNull();
  expect(normalizeXuangeneWebOrigin('https://user@www.xuangene.com')).toBeNull();
  expect(normalizeXuangeneWebOrigin('javascript:alert(1)')).toBeNull();
});

test('requestPlatformUrl persists the segment and queues the target; preferLocal clears it', () => {
  useXuangeneWorkspaceStore.getState().requestPlatformUrl('https://xuangene.quukk.com/wf/1');
  expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
  expect(localStorage.getItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY)).toBe('platform');
  expect(useXuangeneWorkspaceStore.getState().consumePlatformRequest()?.url).toBe('https://xuangene.quukk.com/wf/1');
  expect(useXuangeneWorkspaceStore.getState().platformRequest).toBeNull();

  useXuangeneWorkspaceStore.getState().requestPlatformUrl('https://xuangene.quukk.com/wf/2');
  useXuangeneWorkspaceStore.getState().preferLocal();
  expect(useXuangeneWorkspaceStore.getState().segment).toBe('local');
  expect(useXuangeneWorkspaceStore.getState().platformRequest).toBeNull();
  expect(localStorage.getItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY)).toBe('local');
});

test('resolves the origin through the server and falls back to the product default', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ origin: 'http://192.168.3.14:3000' }));
  expect(await resolveXuangenePlatformOrigin()).toBe('http://192.168.3.14:3000');
  expect(useXuangeneWorkspaceStore.getState().platformOrigin).toBe('http://192.168.3.14:3000');
  expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('/api/platform-account/xuangene/web-origin');
  fetchSpy.mockRestore();

  resetXuangeneWorkspaceStoreForTests();
  const missingSpy = spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await resolveXuangenePlatformOrigin()).toBe(XUANGENE_DEFAULT_WEB_ORIGIN);
  missingSpy.mockRestore();
});

test('openXuangenePlatformUrl routes trusted work URLs only', async () => {
  const origin = 'https://xuangene.quukk.com';
  expect(await openXuangenePlatformUrl('https://xuangene.quukk.com/login?cli_callback=x', origin)).toBe(false);
  expect(useXuangeneWorkspaceStore.getState().platformRequest).toBeNull();
  expect(await openXuangenePlatformUrl('https://xuangene.quukk.com/wf/9?run=1', origin)).toBe(true);
  expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
  expect(useXuangeneWorkspaceStore.getState().platformRequest?.url).toBe('https://xuangene.quukk.com/wf/9?run=1');
});

test('does not cache a fallback origin after a failed web-origin response', async () => {
  let calls = 0;
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/api/platform-account/xuangene/web-origin')) return Response.json({});
    calls += 1;
    return calls === 1
      ? new Response(null, { status: 503 })
      : Response.json({ origin: 'http://192.168.3.14:3000' });
  });
  try {
    expect(await resolveXuangenePlatformOrigin()).toBe(XUANGENE_DEFAULT_WEB_ORIGIN);
    expect(useXuangeneWorkspaceStore.getState().platformOrigin).toBeNull();
    expect(calls).toBe(1);
    expect(await resolveXuangenePlatformOrigin()).toBe('http://192.168.3.14:3000');
    expect(calls).toBe(2);
    expect(useXuangeneWorkspaceStore.getState().platformOrigin).toBe('http://192.168.3.14:3000');
    expect(await resolveXuangenePlatformOrigin()).toBe('http://192.168.3.14:3000');
    expect(calls).toBe(2);
  } finally {
    fetchSpy.mockRestore();
  }
});

test('ignores a cached origin from another runtime and caches only the current runtime success', async () => {
  const previousKey = getRuntimeKey();
  let calls = 0;
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/api/platform-account/xuangene/web-origin')) return Response.json({});
    calls += 1;
    return Response.json({ origin: calls === 1 ? 'https://runtime-a.test' : 'https://runtime-b.test' });
  });
  try {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-a.test', runtimeKey: 'host:runtime-a' });
    expect(await resolveXuangenePlatformOrigin()).toBe('https://runtime-a.test');
    expect(calls).toBe(1);

    resetXuangenePlatformOriginCache();
    switchRuntimeEndpoint({ apiBaseUrl: 'https://runtime-b.test', runtimeKey: 'host:runtime-b' });
    expect(await resolveXuangenePlatformOrigin()).toBe('https://runtime-b.test');
    expect(calls).toBe(2);
    expect(useXuangeneWorkspaceStore.getState().platformOrigin).toBe('https://runtime-b.test');
  } finally {
    switchRuntimeEndpoint({ apiBaseUrl: '', runtimeKey: previousKey || 'local' });
    fetchSpy.mockRestore();
  }
});
