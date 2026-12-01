import { afterAll, afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import * as effectiveDirectory from '@/hooks/useEffectiveDirectory';
import type { ToolPart } from '@/lib/opencode/model';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useRenderPageHtml } from './renderPageImages';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const dataUrl = `data:image/png;base64,${PNG}`;
const first = '<img src="/repo/first.png">';
const second = '<img src="/repo/second.png">';
const third = '<img src="/repo/third.png">';
const inlined = `<img src="${dataUrl}">`;

class TestFileReader {
  result: string | null = null;
  onload?: () => void;

  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:${blob.type};base64,${Buffer.from(bytes).toString('base64')}`;
      this.onload?.();
    });
  }
}

const image = () => new Response(Buffer.from(PNG, 'base64'), { headers: { 'content-type': 'image/png' } });
const grant = (...sources: string[]) => Response.json({
  results: sources.map((source) => ({ source, status: 'ready', path: source })),
});
const deferredResponse = () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
};

let dom: Window;
let root: Root;
let shown: string | null;
let fixture = 0;
let renderCount: number;
const globals = new Map<string, PropertyDescriptor | undefined>();
const originalFetch = globalThis.fetch;

function Probe({ part, html }: { part: ToolPart; html: string }) {
  renderCount += 1;
  shown = useRenderPageHtml(part, html);
  return null;
}

const show = (sessionID: string, html: string) => act(async () => {
  const part: ToolPart = {
    id: `part_page_${fixture}`,
    sessionID,
    messageID: 'msg_page',
    callID: 'call_page',
    type: 'tool',
    tool: 'openchamber_render',
    state: { status: 'running', input: {}, time: { start: 1 } },
  };
  root.render(<Probe part={part} html={html} />);
});

const advance = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
const finishImages = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  fixture += 1;
  dom = new Window({ url: 'http://localhost' });
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    CustomEvent: dom.CustomEvent,
    FileReader: TestFileReader,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  jest.useFakeTimers();
  root = createRoot(document.createElement('div'));
  shown = null;
  renderCount = 0;
});

const directory = spyOn(effectiveDirectory, 'useEffectiveDirectory');
beforeEach(() => {
  directory.mockReturnValue('/repo');
});
afterAll(() => directory.mockRestore());

afterEach(async () => {
  await act(async () => root.unmount());
  jest.useRealTimers();
  await dom.happyDOM.close();
  globalThis.fetch = originalFetch;
  for (const [name, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  globals.clear();
});

test('draws a fast page as soon as its image is ready and reuses it on remount', async () => {
  let reads = 0;
  globalThis.fetch = async (input) => {
    if (String(input).includes('markdown-image-grants')) return grant('/repo/first.png');
    reads += 1;
    return image();
  };
  await show('ses_fast', first);
  await finishImages();
  expect(shown).toBe(inlined);

  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  await show('ses_fast', first);
  expect(shown).toBe(inlined);
  expect(reads).toBe(1);
});

test('draws the images that arrived when a VS Code read ignores abort, then retries on remount', async () => {
  Object.defineProperty(window, '__VSCODE_CONFIG__', { value: { workspaceFolder: '/repo' } });
  const hung = deferredResponse();
  const paths: string[] = [];
  let stalledSignal: AbortSignal | null | undefined;
  let shouldStall = true;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/fs/stat') return Response.json({ isFile: true, size: 70 });
    const path = url.searchParams.get('path') ?? '';
    paths.push(path);
    if (path === '/repo/second.png' && shouldStall) {
      stalledSignal = init?.signal;
      return hung.promise;
    }
    return image();
  };

  await show('ses_vscode', first + second + third);
  await finishImages();
  expect(paths).toEqual(['/repo/first.png', '/repo/second.png']);
  await advance(29_999);
  expect(shown).toBeNull();
  await advance(1);
  expect(shown).toBe(inlined + second + third);
  expect(stalledSignal?.aborted).toBe(true);

  await act(async () => hung.resolve(image()));
  await finishImages();
  expect(shown).toBe(inlined + second + third);
  expect(paths).toEqual(['/repo/first.png', '/repo/second.png']);

  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  shouldStall = false;
  await show('ses_vscode', first + second + third);
  await finishImages();
  expect(shown).toBe(inlined.repeat(3));
});

test('uses the original deadline when the legacy grant retry does not settle', async () => {
  const initial = deferredResponse();
  const legacy = deferredResponse();
  const requests: Array<{ path: string; signal?: AbortSignal | null }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({ path: String(input), signal: init?.signal });
    return requests.length === 1 ? initial.promise : legacy.promise;
  };
  const html = Array.from({ length: 13 }, (_, index) => `<img src="/repo/${index}.png">`).join('');
  await show('ses_legacy', html);
  await advance(25_000);
  await act(async () => initial.resolve(new Response(null, { status: 400 })));
  expect(requests).toHaveLength(2);

  await advance(5_000);
  expect(shown).toBe(html);
  expect(requests[1]?.signal?.aborted).toBe(true);
  await act(async () => legacy.resolve(grant('/repo/0.png')));
  expect(requests).toHaveLength(2);
});

test('discards an unsettled session read when the same HTML is shown for another session', async () => {
  const oldRead = deferredResponse();
  const newGrant = deferredResponse();
  globalThis.fetch = async (input) => {
    const path = String(input);
    if (path.includes('ses_new')) return newGrant.promise;
    if (path.includes('markdown-image-grants')) return grant('/repo/first.png');
    return oldRead.promise;
  };
  await show('ses_old', first);
  await show('ses_new', first);
  await act(async () => oldRead.resolve(image()));
  await finishImages();
  expect(shown).toBeNull();

  await act(async () => newGrant.resolve(grant()));
  expect(shown).toBe(first);
});

test('does not reuse a finished page across sessions with matching HTML and part ID', async () => {
  const newGrant = deferredResponse();
  globalThis.fetch = async (input) => {
    const path = String(input);
    if (path.includes('ses_next')) return newGrant.promise;
    if (path.includes('markdown-image-grants')) return grant('/repo/first.png');
    return image();
  };
  await show('ses_previous', first);
  await finishImages();
  expect(shown).toBe(inlined);
  await show('ses_next', first);
  expect(shown).toBeNull();
});

test('a late read after unmount leaves a fresh mount free to load the page', async () => {
  const oldRead = deferredResponse();
  let reads = 0;
  let firstSignal: AbortSignal | null | undefined;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes('markdown-image-grants')) return grant('/repo/first.png');
    if (++reads === 1) {
      firstSignal = init?.signal;
      return oldRead.promise;
    }
    return image();
  };
  await show('ses_unmount', first);
  await act(async () => root.unmount());
  expect(firstSignal?.aborted).toBe(true);
  await act(async () => oldRead.resolve(image()));

  root = createRoot(document.createElement('div'));
  await show('ses_unmount', first);
  await finishImages();
  expect(shown).toBe(inlined);
  expect(reads).toBe(2);
});

test('discards a read across a runtime round trip before the page renders again', async () => {
  const originalRuntime = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };
  const pending = deferredResponse();
  let readSignal: AbortSignal | null | undefined;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/auth/url-token') return new Response(null, { status: 404 });
    if (url.pathname.endsWith('markdown-image-grants')) return grant('/repo/first.png');
    readSignal = init?.signal;
    return pending.promise;
  };
  await show('ses_runtime', first);
  expect(readSignal?.aborted).toBe(false);
  const rendered = renderCount;

  await act(async () => {
    switchRuntimeEndpoint({ apiBaseUrl: 'http://localhost', runtimeKey: 'fixture-other-runtime' });
    switchRuntimeEndpoint(originalRuntime);
    pending.resolve(image());
  });
  await finishImages();
  expect(shown).toBeNull();
  expect(renderCount).toBe(rendered);
  expect(readSignal?.aborted).toBe(true);
});
