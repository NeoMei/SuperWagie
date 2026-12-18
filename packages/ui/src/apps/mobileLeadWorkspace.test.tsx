import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { plugin } from 'bun';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';

import { TooltipProvider } from '@/components/ui/tooltip';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { I18nProvider } from '@/lib/i18n';
import { connectMobileWorkspaceOpener, MobileWorkspaceContext } from '@/lib/mobileWorkspaceTabs';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncProvider } from '@/sync/sync-context';
import { getSyncChildStores } from '@/sync/sync-refs';
import { createWebAPIs } from '../../../web/src/api/index';

plugin({ name: 'mobile-lead-worker-url', setup(build) {
  build.onLoad({ filter: /markdown-shiki\.worker\.ts\?worker&url$/ }, () => ({ contents: 'export default "";', loader: 'js' }));
} });

const { LeadDigestRow } = await import('@/components/chat/column/LeadDigestRow');
const { MobileWorkspaceDrawer } = await import('./MobileWorkspaceDrawer');
const { useMobileWorkspaceTab } = await import('./useMobileWorkspaceTab');

const pendingFetch = () => new Promise<Response>(() => undefined);
const sdk = OpenCode.make({ baseUrl: 'http://mobile-lead.test', fetch: pendingFetch });
const apis = createWebAPIs();

let win: Window;
let root: Root;
let host: HTMLElement;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  win = new Window({ url: 'http://localhost/' });
  const globals = {
    window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
    Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
    Event: win.Event, MouseEvent: win.MouseEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const key of Object.keys(globals)) descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.assign(globalThis, globals);
  fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  fetchMock.mockRestore();
  await win.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test('Open overview in compact mobile chat opens the Overview tab inside MobileWorkspaceDrawer', async () => {
  const previousUi = useUIStore.getState();
  const previousSession = useSessionUIStore.getState();
  const directory = '/mobile-lead';
  const sessionId = 'ses_mobile_lead';

  function Shell() {
    const [open, setOpen] = React.useState(false);
    const { workspaceTab: tab, setWorkspaceTab: setTab, lead } = useMobileWorkspaceTab(setOpen);
    React.useEffect(() => connectMobileWorkspaceOpener((request) => {
      setTab(request.tab);
      setOpen(true);
    }), [setTab]);
    return (
      <MobileWorkspaceContext.Provider value={open ? tab : null}>
        <LeadDigestRow compact sessionId={sessionId} directory={directory} />
        {open ? (
          <MobileWorkspaceDrawer
            open
            lead={lead}
            tab={tab}
            onTabChange={setTab}
            onClose={() => setOpen(false)}
            pendingChangesDiff={null}
            onOpenPlan={() => {}}
          />
        ) : null}
      </MobileWorkspaceContext.Provider>
    );
  }

  try {
    useUIStore.setState({ isMobile: true });
    useProjectsStore.setState({ projects: [{ id: 'mobile', path: directory }] });
    useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: directory });
    await act(async () => root.render(
      <SyncProvider sdk={sdk} directory={directory}>
        <RuntimeAPIContext.Provider value={apis}>
          <I18nProvider>
            <TooltipProvider>
              <Shell />
            </TooltipProvider>
          </I18nProvider>
        </RuntimeAPIContext.Provider>
      </SyncProvider>,
    ));
    const store = getSyncChildStores().ensureChild(directory, { bootstrap: false });
    await act(async () => store.setState({
      session: [{
        id: sessionId, directory, projectID: 'mobile', title: 'Release', time: { created: 1, updated: 1 },
        metadata: { openchamber: { lead: { at: 1 } } },
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }],
    }));

    const click = async (selector: string) => {
      const button = document.querySelector<HTMLButtonElement>(selector);
      if (!button) throw new Error(`Missing ${selector}`);
      await act(async () => button.click());
    };

    await click('[data-lead-digest]');
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Overview');
    expect(document.querySelector('[data-lead-settings]')).not.toBeNull();
    expect(document.querySelector('[data-lead-digest]')?.getAttribute('aria-expanded')).toBe('true');
  } finally {
    useUIStore.setState(previousUi);
    useSessionUIStore.setState(previousSession);
  }
});
