import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { I18nProvider } from '@/lib/i18n';
import { opencodeClient } from '@/lib/opencode/client';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useSmallModelStore, type SessionModelRef } from '@/stores/useSmallModelStore';
import { ChildStoreManager } from '@/sync/child-store';
import { SyncRuntimeContext } from '@/sync/sync-context';
import { useSessionAiRenameAction } from './useSessionAiRenameAction';

afterEach(() => {
  useSmallModelStore.getState().invalidate();
  mock.restore();
});

const flushMicrotasks = async () => {
  for (let step = 0; step < 10; step += 1) await Promise.resolve();
};

const actionFor = async (model: SessionModelRef) => {
  const dom = installHookTestDom();
  spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname !== '/api/small-model') throw new Error(`Unexpected request: ${url}`);
    const available = url.searchParams.get('providerID') === 'work' && url.searchParams.get('modelID') === 'chat-large';
    return Response.json({ available, titlesAvailable: available });
  });
  const childStores = new ChildStoreManager();
  const loaded = { status: 'ready', resolved: true, complete: true, generation: 1 };
  // SAFETY: the action reads one loaded history through these members and no others.
  const runtime: React.ComponentProps<typeof SyncRuntimeContext.Provider>['value'] = {
    runtimeKey: getRuntimeKey(),
    childStores,
    messageLoader: { retainSessionHistory: () => () => {}, getSnapshot: () => loaded, ensure: async () => {} },
  } as never;
  // SAFETY: title turns read only the fields given here.
  childStores.ensureChild('/repo', { bootstrap: false }).setState({
    message: {
      ses_1: [
        { id: 'msg_1', sessionID: 'ses_1', role: 'user', time: { created: 1 } },
        { id: 'msg_2', sessionID: 'ses_1', role: 'assistant', finish: 'stop', time: { created: 2, completed: 3 }, ...model },
      ],
    },
    part: {
      msg_1: [{ id: 'prt_1', type: 'text', text: 'Question' }],
      msg_2: [{ id: 'prt_2', type: 'text', text: 'Answer' }],
    },
  } as never);
  // SAFETY: the action compares only the folder of the session it reads.
  spyOn(opencodeClient, 'getSession').mockResolvedValue({ id: 'ses_1', directory: '/repo', title: 'Old' } as never);
  let action: ReturnType<typeof useSessionAiRenameAction> | undefined;
  const Probe = () => {
    action = useSessionAiRenameAction('ses_1', '/repo', true);
    return null;
  };
  const root = createRoot(dom.container);
  try {
    await act(async () => root.render(
      <I18nProvider>
        <SyncRuntimeContext.Provider value={runtime}>
          <Probe />
        </SyncRuntimeContext.Provider>
      </I18nProvider>,
    ));
    await act(async () => { await flushMicrotasks(); });
    await act(async () => { await flushMicrotasks(); });
    if (!action) throw new Error('The action did not render');
    return action;
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
};

test('a session whose own model can write the title offers Rename with AI without a small model', async () => {
  expect((await actionFor({ providerID: 'work', modelID: 'chat-large' })).disabled).toBe(false);
});

test('a session whose own model cannot write the title says it needs a small model', async () => {
  const action = await actionFor({ providerID: 'opencode', modelID: 'free' });
  expect(action.disabled).toBe(true);
  expect(action.hint).toContain('Small Model');
});
