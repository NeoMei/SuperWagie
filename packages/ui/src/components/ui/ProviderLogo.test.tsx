import { setImmediate } from 'node:timers';
import React, { act } from 'react';
import { expect, jest, spyOn, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { Window } from 'happy-dom';
import { useUIStore } from '@/stores/useUIStore';
import { ProviderLogo } from './ProviderLogo';

function render(element: React.ReactNode) {
  const document = new Window().document;
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(element);
  return host;
}

test('a tinted metadata logo uses its original source as a current-colour mask', () => {
  const host = render(<ProviderLogo providerId="superwagie-account-operation" alt="" tint className="text-muted-foreground" />);
  const mask = host.querySelector('span.bg-current');
  expect(mask?.getAttribute('style')).toContain('mask-image:url(');
  expect(mask?.getAttribute('style')).toContain('superwagie');
  expect(mask?.getAttribute('aria-hidden')).toBe('true');
  expect(host.querySelector('img[hidden]')?.getAttribute('crossorigin')).toBe('anonymous');
});

test('a caller fallback is used only when there is no chosen icon or logo', () => {
  expect(render(<ProviderLogo providerId="" fallback={<span>Fallback</span>} />).textContent).toBe('Fallback');
  expect(render(<ProviderLogo providerId="" fallback={null} />).textContent).toBe('');
});

test('custom provider icons retain priority over tint and caller fallback', async () => {
  const dom = new Window();
  const values = { window: dom, document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(values)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const previous = useUIStore.getState().customProviderIcons;
  useUIStore.setState({ customProviderIcons: { ...previous, test: 'cloud' } });
  try {
    await act(() => root.render(<ProviderLogo providerId="test" tint fallback={<span>Fallback</span>} />));
    expect(host.querySelector('use')?.getAttribute('href')).toBe('#oc-cloud');
    expect(host.querySelector('.bg-current')).toBeNull();
    expect(host.textContent).not.toContain('Fallback');
  } finally {
    await act(() => root.unmount());
    useUIStore.setState({ customProviderIcons: previous });
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('decorative untinted logos keep an empty accessible alternative', () => {
  const logo = render(<ProviderLogo providerId="superwagie" alt="" />).querySelector('img');
  expect(logo?.getAttribute('alt')).toBe('');
  expect(logo?.getAttribute('aria-hidden')).toBe('true');
});

async function withLogoDom(
  run: (ctx: {
    host: HTMLElement;
    renderTree: (element: React.ReactElement) => Promise<void>;
    requests: string[];
    setRemoteAnswer: (factory: () => Response) => void;
    settle: () => Promise<void>;
    REMOTE_SRC: string;
  }) => Promise<void>,
) {
  const dom = new Window({ url: 'http://localhost/' });
  const values = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    SVGElement: dom.SVGElement,
    Event: dom.Event,
    Node: dom.Node,
    DOMParser: dom.DOMParser,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(values)) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const settle = () => act(async () => { await new Promise<void>((resolve) => setImmediate(resolve)); });
  const remoteImage = () => new Response('remote mark', { headers: { 'content-type': 'image/png' } });
  const REMOTE_SRC = `data:image/png;base64,${btoa('remote mark')}`;
  const requests: string[] = [];
  let remoteAnswer = remoteImage;
  const decode = spyOn(dom.HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined);
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://localhost');
    requests.push(`${url.pathname}${url.search}`);
    return remoteAnswer();
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const renderTree = async (element: React.ReactElement) => {
    await act(async () => { root.render(element); });
    await settle();
  };
  try {
    await run({ host, renderTree, requests, setRemoteAnswer: (fn) => { remoteAnswer = fn; }, settle, REMOTE_SRC });
  } finally {
    jest.useRealTimers();
    jest.setSystemTime();
    await act(async () => { root.unmount(); });
    decode.mockRestore();
    fetchSpy.mockRestore();
    host.remove();
    await dom.happyDOM.close();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('a bundled SuperWagie logo load does not fetch from models.dev', () => withLogoDom(async ({ host, renderTree, requests }) => {
  await renderTree(<ProviderLogo providerId="superwagie" ignoreCustomIcon />);
  expect(host.querySelector('img')?.getAttribute('src')).toContain('superwagie');
  expect(requests).toEqual([]);
}));

test('two rows share cold retries and both recover without a remount', () => withLogoDom(async ({ host, renderTree, requests, setRemoteAnswer, settle, REMOTE_SRC }) => {
  setRemoteAnswer(() => new Response(null, { status: 503 }));
  jest.useFakeTimers();
  await renderTree(
    <>
      <ProviderLogo providerId="retry-brand" fallback={<span data-fallback="" />} />
      <ProviderLogo providerId="retry-brand" tint fallback={<span data-fallback="" />} />
    </>,
  );
  const expectFallback = () => {
    expect(host.querySelectorAll('[data-fallback]')).toHaveLength(2);
    expect(host.querySelector('img, [role="img"]')).toBeNull();
  };
  const advance = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    await settle();
  };
  expectFallback();
  await advance(1_500);
  expectFallback();
  await advance(5_000);
  expectFallback();
  expect(requests).toEqual(Array(3).fill('/logos/retry-brand.svg'));

  setRemoteAnswer(() => new Response('remote mark', { headers: { 'content-type': 'image/png' } }));
  await advance(30_000);
  expect(requests).toEqual(Array(4).fill('/logos/retry-brand.svg'));
  expect(host.querySelector('[data-fallback]')).toBeNull();
  expect(host.querySelector('img')?.getAttribute('src')).toBe(REMOTE_SRC);
  expect(host.querySelector<HTMLElement>('[role="img"]')?.style.maskImage).toContain(REMOTE_SRC);
}));

test('two warm rows keep painting the last decoded image through invalid SVG and an outage', () => withLogoDom(async ({ host, renderTree, requests, setRemoteAnswer, settle, REMOTE_SRC }) => {
  const logo = <ProviderLogo providerId="warm-brand" />;
  await renderTree(<div>{logo}</div>);
  expect(host.querySelector('img')?.getAttribute('src')).toBe(REMOTE_SRC);
  expect(requests).toEqual(['/logos/warm-brand.svg']);

  jest.useFakeTimers();
  jest.setSystemTime(Date.now() + 5 * 60_000);
  setRemoteAnswer(() => new Response('<not-svg/>', { headers: { 'content-type': 'image/svg+xml' } }));
  await renderTree(<div>{logo}<ProviderLogo providerId="warm-brand" /></div>);
  const displayedSources = () => Array.from(host.querySelectorAll('img'), (image) => image.getAttribute('src'));
  expect(displayedSources()).toEqual([REMOTE_SRC, REMOTE_SRC]);
  expect(requests).toHaveLength(2);

  setRemoteAnswer(() => new Response(null, { status: 503 }));
  jest.advanceTimersByTime(1_500);
  await settle();
  expect(requests).toHaveLength(3);
  expect(displayedSources()).toEqual([REMOTE_SRC, REMOTE_SRC]);
}));
