import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://xiashuo-add-agent.test/' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  Node: browser.Node,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  HTMLButtonElement: browser.HTMLButtonElement,
  HTMLInputElement: browser.HTMLInputElement,
  HTMLIFrameElement: browser.HTMLIFrameElement,
  SVGElement: browser.SVGElement,
  Document: browser.Document,
  DocumentFragment: browser.DocumentFragment,
  Event: browser.Event,
  CustomEvent: browser.CustomEvent,
  MouseEvent: browser.MouseEvent,
  KeyboardEvent: browser.KeyboardEvent,
  PointerEvent: browser.PointerEvent,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  localStorage: browser.localStorage,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

let pollBehavior: 'fail' | 'running' = 'fail';
let startBusy = false;
let pollCount = 0;

mock.module('@/lib/guests/service', () => ({
  proxyGuestServiceRequest: async (
    _guestId: string,
    req: { method: string; path: string; body?: string },
  ) => {
    if (req.path === '/local-agents') {
      return {
        ok: true,
        result: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            agents: [{ name: 'claude', path: '/usr/local/bin/claude' }],
          }),
        },
      };
    }
    if (req.path === '/pair-platforms') {
      if (startBusy) {
        return {
          ok: true,
          result: {
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: false, code: 'already-running' }),
          },
        };
      }
      return {
        ok: true,
        result: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, code: 'started', jobId: 1 }),
        },
      };
    }
    if (req.path === '/pair-platforms-state') {
      pollCount += 1;
      if (pollBehavior === 'fail') {
        return { ok: false, code: 'service-down', message: 'Service unavailable' };
      }
      return {
        ok: true,
        result: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ running: true, phase: 'binding' }),
        },
      };
    }
    return { ok: false, code: 'not-found', message: 'not found' };
  },
}));

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { XiashuoAddAgentDialog } = await import('./XiashuoAddAgentDialog');
const {
  closeXiashuoAddAgentDialog,
  getXiashuoAddAgentDialogSnapshot,
  openXiashuoAddAgentDialog,
} = await import('./xiashuoAddAgentDialogStore');

const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  pollBehavior = 'fail';
  startBusy = false;
  pollCount = 0;
  closeXiashuoAddAgentDialog();
  useI18nStore.getState().setLocale('en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  closeXiashuoAddAgentDialog();
  await act(async () => root.unmount());
  host.remove();
});

afterAll(async () => {
  await browser.happyDOM.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const findButtonByText = (label: string): HTMLButtonElement | undefined => (
  Array.from(document.querySelectorAll('button')).find(
    (btn): btn is HTMLButtonElement => (btn.textContent ?? '').includes(label),
  )
);

test('repeated polling failures release busy state and surface a retryable error', async () => {
  const realSetTimeout = browser.setTimeout.bind(browser);
  const timerSpy = spyOn(browser, 'setTimeout').mockImplementation((handler, timeout, ...args) => (
    realSetTimeout(handler, timeout === 1500 ? 15 : timeout, ...args)
  ));
  try {
    await act(async () => {
      root.render(
        <I18nProvider>
          <XiashuoAddAgentDialog />
        </I18nProvider>,
      );
    });

    await act(async () => {
      openXiashuoAddAgentDialog();
      await wait();
    });

    const bindBtn = findButtonByText('Bind selected');
    if (!bindBtn) throw new Error('Expected Bind selected button');

    await act(async () => {
      bindBtn.click();
      await wait(120);
    });

    expect(pollCount).toBe(3);
    expect(document.body.textContent).toContain('Service unavailable');
    const retryBtn = findButtonByText('Bind selected');
    expect(retryBtn?.disabled).toBe(false);
  } finally {
    timerSpy.mockRestore();
  }
});

test('Cancel remains enabled and aborts polling while binding is in progress', async () => {
  pollBehavior = 'running';
  await act(async () => {
    root.render(
      <I18nProvider>
        <XiashuoAddAgentDialog />
      </I18nProvider>,
    );
  });

  await act(async () => {
    openXiashuoAddAgentDialog();
    await wait();
  });

  const bindBtn = findButtonByText('Bind selected');
  if (!bindBtn) throw new Error('Expected Bind selected button');

  await act(async () => {
    bindBtn.click();
    await wait(20);
  });

  const cancelBtn = findButtonByText('Cancel');
  if (!cancelBtn) throw new Error('Expected Cancel button');
  expect(cancelBtn.disabled).toBe(false);

  await act(async () => {
    cancelBtn.click();
    await wait(20);
  });

  expect(getXiashuoAddAgentDialogSnapshot()).toBe(false);
});

test('overlapping request while an earlier job is still running surfaces busy error without polling', async () => {
  startBusy = true;
  await act(async () => {
    root.render(
      <I18nProvider>
        <XiashuoAddAgentDialog />
      </I18nProvider>,
    );
  });

  await act(async () => {
    openXiashuoAddAgentDialog();
    await wait();
  });

  const bindBtn = findButtonByText('Bind selected');
  if (!bindBtn) throw new Error('Expected Bind selected button');

  await act(async () => {
    bindBtn.click();
    await wait(30);
  });

  expect(pollCount).toBe(0);
  expect(document.body.textContent).toContain('previous binding request is still finishing');
});
