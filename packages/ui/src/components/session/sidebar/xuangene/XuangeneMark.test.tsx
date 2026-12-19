import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { XUANGENE_MARK_PATH, XUANGENE_MARK_VIEW_BOX } from './XuangeneMark';

const iconSvg = readFileSync(
  new URL('../../../../../../extensions/xuangene/panel/icon.svg', import.meta.url),
  'utf8',
);

describe('XuangeneMark drift', () => {
  test('the viewBox and the single path match panel/icon.svg', () => {
    expect(/viewBox="([^"]+)"/.exec(iconSvg)?.[1]).toBe(XUANGENE_MARK_VIEW_BOX);
    const paths = [...iconSvg.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1]);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toBe(XUANGENE_MARK_PATH);
  });
});

// Base UI picks `useLayoutEffect` or a no-op when its modules load, so a
// document has to exist before the rows (and their menus) are imported.
const bootstrapWindow = new Window({ width: 900, height: 700 });
Object.assign(globalThis, {
  window: bootstrapWindow,
  document: bootstrapWindow.document,
  navigator: bootstrapWindow.navigator,
  HTMLElement: bootstrapWindow.HTMLElement,
  Element: bootstrapWindow.Element,
  Node: bootstrapWindow.Node,
  MouseEvent: bootstrapWindow.MouseEvent,
  DOMRect: bootstrapWindow.DOMRect,
  MutationObserver: bootstrapWindow.MutationObserver,
  requestAnimationFrame: bootstrapWindow.requestAnimationFrame.bind(bootstrapWindow),
  cancelAnimationFrame: bootstrapWindow.cancelAnimationFrame.bind(bootstrapWindow),
  getComputedStyle: bootstrapWindow.getComputedStyle.bind(bootstrapWindow),
  IS_REACT_ACT_ENVIRONMENT: true,
});

mock.module('@/lib/clipboard', () => ({ copyTextToClipboard: async () => ({ ok: true, method: 'clipboard' }) }));
mock.module('@/components/ui', () => ({ toast: { success() {}, error() {} } }));
mock.module('@/lib/guests/xuangene/openPanel', () => ({ openXuangenePanel: () => null }));
mock.module('@/lib/guests/xuangene/workspaceStore', () => ({
  openXuangenePlatformUrl: async () => false,
}));
mock.module('@/lib/url', () => ({ openExternalUrl: async () => true }));
// The header row shares its module with the session rows, which read live
// session state; this test only needs the mark, so keep those stores unloaded.
mock.module('@/sync/global-session-status', () => ({ useSessionTurnActivity: () => null }));
mock.module('@/sync/session-ui-store', () => ({
  useSessionUIStore: <T,>(selector: (state: { currentSessionId: string | null }) => T): T => selector({ currentSessionId: null }),
}));
mock.module('@/components/session/SessionActivityDuration', () => ({ SessionActivityDuration: () => null }));

const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { XuangeneHeaderRow } = await import('./XuangeneRows');

describe('XuangeneHeaderRow mark', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    windowInstance = new Window({ width: 900, height: 700 });
    Object.assign(globalThis, {
      window: windowInstance,
      document: windowInstance.document,
      navigator: windowInstance.navigator,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      MouseEvent: windowInstance.MouseEvent,
      DOMRect: windowInstance.DOMRect,
      MutationObserver: windowInstance.MutationObserver,
      requestAnimationFrame: windowInstance.requestAnimationFrame.bind(windowInstance),
      cancelAnimationFrame: windowInstance.cancelAnimationFrame.bind(windowInstance),
      getComputedStyle: windowInstance.getComputedStyle.bind(windowInstance),
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    useI18nStore.getState().setLocale('en');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    windowInstance.close();
  });

  afterAll(() => bootstrapWindow.close());

  test('renders the brand mark with the shared path and no accessibility name', async () => {
    await act(async () => root.render(
      <I18nProvider>
        <XuangeneHeaderRow pending={0} collapsed={false} onToggle={() => {}} onOpenWorkbench={() => {}} />
      </I18nProvider>,
    ));

    const mark = [...host.querySelectorAll('svg')]
      .find((svg) => svg.querySelector('path')?.getAttribute('d') === XUANGENE_MARK_PATH);
    expect(mark).toBeDefined();
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.getAttribute('viewBox')).toBe(XUANGENE_MARK_VIEW_BOX);
  });
});
