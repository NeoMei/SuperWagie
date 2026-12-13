import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '@/lib/i18n';
import { ChooserScreen } from './ChooserScreen';
import { LocalSetupScreen } from './LocalSetupScreen';

test('first launch checks immediately, ignores a late local result on Remote and retries without install instructions', async () => {
  const dom = new Window({ url: 'http://localhost' });
  Object.defineProperty(dom, '__OPENCHAMBER_ELECTRON__', { value: { runtime: 'electron' } });
  const checks: Array<(response: Response) => void> = [];
  const globals = {
    window: dom, document: dom.document, HTMLElement: dom.HTMLElement, location: dom.location,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/health')) return Response.json({});
      return new Promise<Response>((resolve) => checks.push(resolve));
    },
  };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let entered = 0;
  const ready = () => { entered += 1; };
  try {
    await act(async () => root.render(<I18nProvider><ChooserScreen onCliAvailable={ready} /></I18nProvider>));
    expect(checks).toHaveLength(1);
    expect(/opencode|curl|npm install/i.test(host.innerHTML)).toBe(false);
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click());
    await act(async () => checks.shift()?.(Response.json({ openCodeRunning: true })));
    expect(entered).toBe(0);
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[role=tab]')[0].click());
    await act(async () => checks.shift()?.(new Response('', { status: 503 })));
    await act(async () => host.querySelector<HTMLButtonElement>('[role=status] button')?.click());
    expect(checks).toHaveLength(1);
    await act(async () => checks.shift()?.(Response.json({ isOpenCodeReady: true })));
    expect(entered).toBe(1);
    await act(async () => root.render(<I18nProvider><ChooserScreen localAvailable={false} /></I18nProvider>));
    expect(checks).toHaveLength(0);
    expect(host.querySelectorAll('button')).toHaveLength(2);
    await act(async () => root.render(<I18nProvider><LocalSetupScreen onBack={() => {}} /></I18nProvider>));
    expect(/opencode|curl|npm install/i.test(host.innerHTML)).toBe(false);
    expect(host.querySelector('input')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      const descriptor = descriptors[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await dom.happyDOM.abort();
  }
});
