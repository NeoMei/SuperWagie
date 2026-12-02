import { afterEach, describe, expect, test } from 'bun:test';
import { plugin } from 'bun';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

// The markdown renderer loads a worker URL through Vite; in happy-dom it is a
// plain module. Same shim the other markdown tests use.
plugin({
  name: 'xuangene-dialog-worker-url',
  setup(build) {
    build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, ({ path }) => ({
      contents: `export default ${JSON.stringify(pathToFileURL(path.split('?')[0]).href)};`, loader: 'js',
    }));
  },
});

const dom = new Window({ url: 'http://xuangene-dialog.test' });
dom.document.write('<!doctype html><html><head></head><body></body></html>');
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator,
  HTMLElement: dom.HTMLElement, HTMLAnchorElement: dom.HTMLAnchorElement, Element: dom.Element, Node: dom.Node,
  Text: dom.Text, Event: dom.Event, CustomEvent: dom.CustomEvent, MouseEvent: dom.MouseEvent, Range: dom.Range,
  SVGElement: dom.SVGElement, MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  IntersectionObserver: dom.IntersectionObserver, DOMParser: dom.DOMParser,
  localStorage: dom.localStorage, sessionStorage: dom.sessionStorage, customElements: dom.customElements,
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
});

const { I18nProvider } = await import('@/lib/i18n');
const { useXuangeneTaskDetailStore } = await import('@/lib/guests/xuangene/taskDetailStore');
const { XuangeneTaskDetailDialog } = await import('./XuangeneTaskDetailDialog');

let root: Root | null = null;

const mount = async (): Promise<HTMLElement> => {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<I18nProvider><XuangeneTaskDetailDialog /></I18nProvider>));
  return host;
};

const waitFor = async (read: () => Element | null): Promise<Element | null> => {
  for (let index = 0; index < 150; index += 1) {
    const found = read();
    if (found) return found;
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  return read();
};

afterEach(async () => {
  useXuangeneTaskDetailStore.getState().close();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe('XuangeneTaskDetailDialog', () => {
  test('shows the task title, rendered markdown and its id', async () => {
    useXuangeneTaskDetailStore.getState().open({
      taskId: 'tsk_0123456789',
      title: 'Long issue',
      body: '## Steps\n\n**bold move**',
    });
    await mount();
    const heading = await waitFor(() => document.body.querySelector('[data-xuangene-detail-body] h2'));
    expect(heading?.textContent).toBe('Steps');
    expect(document.body.querySelector('[data-xuangene-detail-body] strong')?.textContent).toBe('bold move');
    expect(document.body.textContent).toContain('Long issue');
    expect(document.body.textContent).toContain('tsk_0123456789');
  });

  test('closes through the store when the dialog closes', async () => {
    useXuangeneTaskDetailStore.getState().open({ taskId: 'tsk_1', title: 'Issue', body: 'text' });
    await mount();
    const close = await waitFor(() => [...document.body.querySelectorAll('button')]
      .find((button) => button.textContent === 'Close') ?? null);
    if (!close) throw new Error('Missing close button');
    await act(async () => { (close as HTMLElement).click(); });
    expect(useXuangeneTaskDetailStore.getState().detail).toBe(null);
  });
});
