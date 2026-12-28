import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createRoot, type Root } from 'react-dom/client';

import type {
  MergeChangeRequestInput,
  RepositoryChangeRequestReference,
  RuntimeAPIs,
  SourceControlCapabilities,
  SourceControlReadContext,
} from '@/lib/api/types';
import type { MergeBypass } from '@/lib/source-control/types';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Element: browser.Element, HTMLElement: browser.HTMLElement, Node: browser.Node,
  Event: browser.Event, CustomEvent: browser.CustomEvent, KeyboardEvent: browser.KeyboardEvent, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser), requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch);

let root: Root;
let host: HTMLDivElement;
let sent: string[] = [];
let payloads: MergeChangeRequestInput[] = [];

beforeEach(() => {
  sent = [];
  payloads = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll('[data-base-ui-portal]').forEach((node) => node.remove());
});

const context: SourceControlReadContext = {
  provider: 'github', instance: 'github.com', directory: '/work/app', repositoryId: 'repo-1',
  accountId: 'github.com#7', bindingRevision: 1, primaryRemote: 'origin',
};
const pull: RepositoryChangeRequestReference = {
  kind: 'pull', provider: 'github', number: 12, title: 'Login flow', url: 'https://example.com/12',
  body: '', bodyTruncated: false, createdAt: null, updatedAt: null, author: null, labels: [], commentCount: 0,
  sourceRepo: { owner: 'acme', repo: 'app', source: 'origin' },
  state: 'open', draft: false, head: 'feature', base: 'main', headSha: 'f'.repeat(40), headRepo: null,
};
const capabilities: SourceControlCapabilities = {
  identity: { provider: 'github', instance: 'github.com' },
  authentication: true,
  authenticationMethods: {
    device: { available: true },
    pat: { available: true },
    cli: { available: false },
  },
  multipleAccounts: true,
  projects: true,
  issues: true,
  changeRequests: true,
  draftChangeRequests: true,
  mergeChangeRequests: true,
  mergeMethods: ['merge'],
  ci: true,
};

const settle = async () => {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => { await Promise.resolve(); });
  }
};

const button = (label: string, scope: ParentNode = host) => (
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent?.trim() === label) ?? null
);

async function render(options: { mergeBypass?: MergeBypass; refuseMerge?: string } = {}) {
  const { OpenCode } = await import('@opencode/client');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../web/src/api/index');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { SourceBoardActions } = await import('./SourceBoardActions');

  const github = githubLikeDescriptor();
  useSourceControlProviderRegistry.setState({ ordered: [github], byId: new Map([[github.id, github]]), status: 'ready', holdsList: true });
  const sdk = OpenCode.make({ baseUrl: 'http://merge-bypass.test', fetch: () => new Promise<Response>(() => undefined) });
  const base = createWebAPIs();
  const apis: RuntimeAPIs = {
    ...base,
    sourceControl: {
      ...base.sourceControl,
      capabilities: async () => capabilities,
      changeRequestMerge: async (input) => {
        sent.push('merge');
        payloads.push(input);
        if (options.refuseMerge) throw new Error(options.refuseMerge);
        return {
          status: 'succeeded', replayed: false, result: { merged: true },
          actor: { provider: input.provider, instance: input.instance, providerAccountId: `${input.instance}#7` },
          target: { repositoryId: input.repositoryId, bindingRevision: input.bindingRevision, primaryRemote: input.primaryRemote, project: { id: '1', owner: 'acme', name: 'app' } },
        };
      },
    },
  };

  await act(async () => {
    root.render(
      <SyncProvider sdk={sdk} directory="/work/app">
        <I18nProvider>
          <RuntimeAPIContext.Provider value={apis}>
            <SourceBoardActions
              item={{ source: 'repository', reference: pull }}
              project={null}
              context={context}
              onStartWorktree={() => undefined}
              onChanged={() => undefined}
              worktreeAvailable
              mergeBypass={options.mergeBypass}
            />
          </RuntimeAPIContext.Provider>
        </I18nProvider>
      </SyncProvider>,
    );
  });
  await settle();
}

describe('merging past the branch rules', () => {
  const mergeBypass: MergeBypass = { headSha: pull.headSha, holds: [{ kind: 'review' }, { kind: 'checks', names: ['build'] }] };
  const openMenu = async () => {
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Merge method"]');
    expect(trigger).not.toBeNull();
    await act(async () => { trigger?.click(); });
    await settle();
  };
  const bypassItem = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes('Merge past branch rules'));
  const askToBypass = async () => {
    await openMenu();
    await act(async () => { bypassItem()?.click(); });
    await settle();
    return document.querySelector('[role="dialog"]');
  };

  test('is absent when the read offers no bypass, and for another commit than the one shown', async () => {
    await render();
    expect(host.querySelector('button[aria-label="Merge method"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render({ mergeBypass: { ...mergeBypass, headSha: 'a'.repeat(40) } });
    expect(host.querySelector('button[aria-label="Merge method"]')).toBeNull();
  });

  test('names the pull request, the branch and the skipped rules, and sends nothing when cancelled', async () => {
    await render({ mergeBypass });
    const dialog = await askToBypass();
    for (const text of ['#12', 'Login flow', 'main', 'A required approval is missing.', 'build']) expect(dialog?.textContent).toContain(text);
    await act(async () => { button('Cancel', dialog ?? host)?.click(); });
    expect(sent).toEqual([]);
  });

  test('sends the bypass for the commit shown only from its own confirmation', async () => {
    await render({ mergeBypass });
    const dialog = await askToBypass();
    await act(async () => { button('Merge anyway', dialog ?? host)?.click(); });
    await settle();
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ bypassRules: true, target: { base: 'main', headSha: pull.headSha } });

    await act(async () => { button('Create a merge commit')?.click(); });
    await settle();
    const normal = document.querySelector('[role="dialog"]');
    expect(normal?.textContent).not.toContain('rules');
    await act(async () => { button('Merge', normal ?? host)?.click(); });
    await settle();
    expect(payloads).toHaveLength(2);
    expect(payloads[1]).not.toHaveProperty('bypassRules');
  });

  test('a refused bypass sends nothing further', async () => {
    await render({ mergeBypass, refuseMerge: 'Commits must have verified signatures.' });
    const dialog = await askToBypass();
    await act(async () => { button('Merge anyway', dialog ?? host)?.click(); });
    await settle();
    expect(sent).toEqual(['merge']);
  });
});
