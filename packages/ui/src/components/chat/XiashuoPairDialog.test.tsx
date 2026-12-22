import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://xiashuo-pair.test/' });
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

type ServiceCall = {
  method: string;
  path: string;
  query?: Record<string, string>;
  body?: string;
};

const serviceCalls: ServiceCall[] = [];
let currentPairStatus = 'pending';

mock.module('@/lib/guests/service', () => ({
  proxyGuestServiceRequest: async (
    _guestId: string,
    req: { method: string; path: string; query?: Record<string, string>; body?: string },
  ) => {
    serviceCalls.push(req);
    if (req.path === '/pair-info') {
      return {
        ok: true,
        result: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            data: {
              user_code: 'ABCD-1234',
              status: currentPairStatus,
              hostname: 'test-mac',
              platform: 'darwin',
              agents: ['coder'],
            },
          }),
        },
      };
    }
    if (req.path === '/pair-bind') {
      return {
        ok: true,
        result: {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true }),
        },
      };
    }
    return { ok: false, code: 'not-found', message: 'not found' };
  },
}));

mock.module('@/components/chat/useChatSurfaceMode', () => ({
  useChatSurfaceMode: () => 'workspace',
}));

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { XiashuoPairDialog } = await import('./XiashuoPairDialog');
const { closeXiashuoPairDialog, openXiashuoPairDialog } = await import('./xiashuoPairDialogStore');

const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  serviceCalls.length = 0;
  currentPairStatus = 'pending';
  closeXiashuoPairDialog();
  useI18nStore.getState().setLocale('en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  closeXiashuoPairDialog();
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

test('cancelling while waiting for claim aborts polling and never posts /pair-bind', async () => {
  await act(async () => {
    root.render(
      <I18nProvider>
        <XiashuoPairDialog />
      </I18nProvider>,
    );
  });

  await act(async () => {
    openXiashuoPairDialog({
      code: 'ABCD-1234',
      origin: 'https://agentsbb.quukk.com',
      url: 'https://agentsbb.quukk.com/pair?code=ABCD-1234',
      directory: '/tmp/work',
    });
    await wait();
  });

  const authorizeBtn = findButtonByText('Authorize and bind');
  if (!authorizeBtn) throw new Error('Expected Authorize and bind button');

  await act(async () => {
    authorizeBtn.click();
    await wait(40);
  });

  await act(async () => {
    closeXiashuoPairDialog();
    currentPairStatus = 'claimed';
    await wait(1150);
  });

  expect(serviceCalls.some((call) => call.path === '/pair-bind')).toBe(false);
});

test('claimed session posts /pair-bind with trusted origin and selected agents', async () => {
  currentPairStatus = 'claimed';
  await act(async () => {
    root.render(
      <I18nProvider>
        <XiashuoPairDialog />
      </I18nProvider>,
    );
  });

  await act(async () => {
    openXiashuoPairDialog({
      code: 'ABCD-1234',
      origin: 'https://agentsbb.quukk.com',
      url: 'https://agentsbb.quukk.com/pair?code=ABCD-1234',
      directory: '/tmp/work',
    });
    await wait();
  });

  const authorizeBtn = findButtonByText('Authorize and bind');
  if (!authorizeBtn) throw new Error('Expected Authorize and bind button');

  await act(async () => {
    authorizeBtn.click();
    await wait(40);
  });

  const bindCalls = serviceCalls.filter((call) => call.path === '/pair-bind');
  expect(bindCalls).toHaveLength(1);
  expect(JSON.parse(bindCalls[0]?.body ?? '{}')).toEqual({
    code: 'ABCD-1234',
    origin: 'https://agentsbb.quukk.com',
    agents: ['coder'],
    force: false,
  });
});
