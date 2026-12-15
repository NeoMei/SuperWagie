import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import type {
  KnowledgeLibraryDocument,
  KnowledgeLibraryLibrary,
  KnowledgeLibraryStatus,
} from '@/lib/knowledgeLibrary';

const browser = new Window({ url: 'http://localhost/' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser, document: browser.document, navigator: browser.navigator,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true });
}

const { createRoot } = await import('react-dom/client');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../../web/src/api/index');
const webAPIs = createWebAPIs();
const desktopAPIs = { ...webAPIs, runtime: { ...webAPIs.runtime, isDesktop: true } };
const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
const { getSettingsNavIcon, getSettingsPageMeta } = await import('@/lib/settings/metadata');
const { useKnowledgeLibraryTabIntentStore } = await import('@/lib/knowledgeLibrary');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { KnowledgeLibrarySettings } = await import('./KnowledgeLibrarySettings');

afterAll(async () => {
  await browser.happyDOM.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

describe('KnowledgeLibrarySettings', () => {
  let host: HTMLDivElement;
  let root: Root;
  let fetchFixture: ReturnType<typeof spyOn> | null = null;
  let calls: Array<{ method: string; path: string; search: string; body: string }>;

  beforeEach(() => {
    calls = [];
    useI18nStore.getState().setLocale('en');
    useUIStore.setState({
      knowledgeLibraryEnabled: true,
      agentLibraryToolEnabled: true,
      isSettingsDialogOpen: true,
    });
    useDirectoryStore.setState({ currentDirectory: '/workspace/project', isHomeReady: true });
    useKnowledgeLibraryTabIntentStore.getState().clear();
    Reflect.deleteProperty(window, '__OPENCHAMBER_ELECTRON__');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    fetchFixture?.mockRestore();
    fetchFixture = null;
    useKnowledgeLibraryTabIntentStore.getState().clear();
    Reflect.deleteProperty(window, '__OPENCHAMBER_ELECTRON__');
    host.remove();
  });

  const renderStatus = async (
    status: Partial<KnowledgeLibraryStatus>,
    options: {
      afterSave?: Partial<KnowledgeLibraryStatus>;
      libraries?: KnowledgeLibraryLibrary[];
      documents?: KnowledgeLibraryDocument[];
      apis?: typeof webAPIs;
    } = {},
  ) => {
    let current: KnowledgeLibraryStatus = {
      supported: true,
      enabled: true,
      provisioned: false,
      backend: { state: 'stopped', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
      stats: { libraries: 0, files: 0, indexable: 0, skipped: 0 },
      ...status,
    };
    let currentLibraries = [...(options.libraries ?? [])];
    let currentDocuments = [...(options.documents ?? [])];

    fetchFixture = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), browser.location.href);
      const path = url.pathname;
      const method = (input instanceof Request ? input.method : init?.method) ?? 'GET';
      const rawBody = String(init?.body ?? '');
      calls.push({ method, path, search: url.search, body: rawBody });

      if (path.endsWith('/api/conversation-memory/status')) {
        return Response.json({ enabled: true, state: 'ready', pending: 0, failed: 170, unknown: 2, entries: 5, candidates: 0, blocked: 0, lastError: 'hy_chat_llm_unavailable' });
      }
      if (path.endsWith('/api/conversation-memory/entries')) {
        throw new Error(`Settings must not load project experience entries: ${path}`);
      }
      if (path.endsWith('/api/knowledge-library/status')) {
        return Response.json(current);
      }
      if (path.endsWith('/api/knowledge-library/libraries') && method === 'GET') {
        return Response.json({ libraries: currentLibraries });
      }
      if (path.endsWith('/api/knowledge-library/documents') && method === 'GET') {
        return Response.json({ total: currentDocuments.length, documents: currentDocuments });
      }
      if (path.endsWith('/api/knowledge-library/libraries/lib_1') && method === 'PATCH') {
        const body = JSON.parse(rawBody);
        currentLibraries = currentLibraries.map((lib) => (
          lib.id === 'lib_1' ? { ...lib, enabled: Boolean(body.enabled) } : lib
        ));
        return Response.json({ library: currentLibraries[0] });
      }
      if (path.endsWith('/api/knowledge-library/libraries/lib_1') && method === 'DELETE') {
        currentLibraries = currentLibraries.filter((lib) => lib.id !== 'lib_1');
        currentDocuments = currentDocuments.filter((doc) => doc.libraryId !== 'lib_1');
        return Response.json({ ok: true });
      }
      if (path.endsWith('/api/knowledge-library/wiki/backfill') && method === 'POST') {
        return Response.json({ queued: currentDocuments.length });
      }
      if (path.endsWith('/api/knowledge-library/documents/retry-failed') && method === 'POST') {
        return Response.json({ queued: 1 });
      }
      if (path.endsWith('/api/knowledge-library/clean-missing') && method === 'POST') {
        return Response.json({ removed: 1 });
      }
      if (path.endsWith('/api/knowledge-library/rebuild') && method === 'POST') {
        return Response.json({ ok: true });
      }
      if (path.endsWith('/api/config/settings') && method === 'PUT') {
        current = { ...current, ...options.afterSave };
        return Response.json(current);
      }
      if (path.endsWith('/api/knowledge-library/wiki') && method === 'PATCH') {
        const body = JSON.parse(rawBody || '{}');
        const nextWiki = { supported: true, enabled: Boolean(body.enabled), synthesisModelConfigured: true };
        current = { ...current, wiki: nextWiki };
        return Response.json(nextWiki);
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const runtimeAPIs = options.apis ?? desktopAPIs;
    await act(async () => root.render(<RuntimeAPIContext.Provider value={runtimeAPIs}><I18nProvider><KnowledgeLibrarySettings /></I18nProvider></RuntimeAPIContext.Provider>));
    await act(async () => { await Promise.resolve(); });
  };

  test('renders desktop knowledge sections inside Electron even when createWebAPIs reports isDesktop false', async () => {
    Object.defineProperty(window, '__OPENCHAMBER_ELECTRON__', {
      value: { runtime: 'electron' },
      configurable: true,
    });
    await renderStatus(
      {
        enabled: true,
        provisioned: true,
        keyConnected: true,
        keyManagedByAccount: true,
        backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
      },
      { apis: webAPIs },
    );
    expect(host.querySelector('[data-settings-item="knowledge-library.backend"]')).not.toBeNull();
    expect(host.querySelector('[data-settings-item="knowledge-library.folders"]')).not.toBeNull();
    expect(host.querySelector('[data-settings-item="knowledge-library.agent-tool"]')).not.toBeNull();
    expect(host.querySelector('[data-settings-item="knowledge-library.maintenance"]')).not.toBeNull();
  });

  test('uses folders icon and Library group placement in Settings navigation metadata', () => {
    expect(getSettingsNavIcon('knowledge-library')).toBe('folders');
    expect(getSettingsPageMeta('knowledge-library')?.group).toBe('content');
  });

  test('shows the saved server switch even when the local store still says on', async () => {
    await renderStatus({ enabled: false });
    const toggle = host.querySelector<HTMLElement>('[data-settings-item="knowledge-library.enabled"]');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    expect(host.textContent).toContain('Disabled in the saved settings');
    expect([...host.querySelectorAll('button')].find((button) => button.textContent === 'Reconnect')?.disabled).toBe(true);
  });

  test('shows the startup failure code returned by the backend', async () => {
    await renderStatus({
      enabled: true,
      backend: { state: 'stopped', port: 17808, error: 'backend_spawn_failed', logPath: '/data/embedded-knowledge/app.log' },
    });
    expect(host.textContent).toContain('backend_spawn_failed');
  });

  test('keeps the switch responsive while saving it and syncs the agent library tool toggle', async () => {
    await renderStatus({ enabled: false }, { afterSave: { enabled: true } });
    const toggle = () => host.querySelector<HTMLElement>('[data-settings-item="knowledge-library.enabled"]');
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => toggle()?.click());
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');

    const agentToolToggle = () => host.querySelector<HTMLElement>('[data-settings-item="knowledge-library.agent-tool"]');
    expect(agentToolToggle()?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => agentToolToggle()?.click());
    expect(useUIStore.getState().agentLibraryToolEnabled).toBe(false);
  });

  test('counts only submitted work in paused folders and restores waiting files on resume', async () => {
    await renderStatus(
      { provisioned: true, backend: { state: 'running', port: 17808 } },
      {
        libraries: [{ id: 'lib_1', name: 'Notes', slug: 'notes', root: '/notes', enabled: false }],
        documents: [
          { id: 'a', libraryId: 'lib_1', relPath: 'a.md', absPath: '/notes/a.md', size: 1, state: 'queued' },
          { id: 'b', libraryId: 'lib_1', relPath: 'b.md', absPath: '/notes/b.md', size: 1, state: 'pending' },
          { id: 'c', libraryId: 'lib_1', relPath: 'c.md', absPath: '/notes/c.md', size: 1, state: 'parsing' },
        ],
      },
    );
    expect(host.textContent).toContain('Running · indexing 1');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Resume watching"]')?.click());
    expect(host.textContent).toContain('Running · indexing 3');
  });

  test('manages indexed folders, Wiki backfill, and maintenance actions with confirmations', async () => {
    await renderStatus(
      {
        enabled: true,
        provisioned: true,
        keyConnected: true,
        keyManagedByAccount: true,
        backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
        wiki: { supported: true, enabled: true, synthesisModelConfigured: true },
      },
      {
        libraries: [
          { id: 'lib_1', name: 'Contracts', slug: 'contracts', root: '/Users/demo/Contracts', enabled: true },
        ],
        documents: [
          { id: 'doc_1', libraryId: 'lib_1', relPath: 'nda.pdf', absPath: '/Users/demo/Contracts/nda.pdf', size: 2048, state: 'ready' },
          { id: 'doc_2', libraryId: 'lib_1', relPath: 'broken.pdf', absPath: '/Users/demo/Contracts/broken.pdf', size: 1024, state: 'failed' },
          { id: 'doc_3', libraryId: 'lib_1', relPath: 'gone.md', absPath: '/Users/demo/Contracts/gone.md', size: 512, state: 'missing' },
        ],
      },
    );

    expect(host.textContent).toContain('Contracts');
    expect(host.textContent).toContain('/Users/demo/Contracts');
    expect(host.textContent).toContain('1/3 indexed · 1 failed · Watching');

    // Pause watching on the folder.
    const pauseButton = host.querySelector<HTMLButtonElement>('button[aria-label="Pause watching"]');
    expect(pauseButton).not.toBeNull();
    await act(async () => pauseButton?.click());
    expect(calls.some((call) => call.method === 'PATCH' && call.path.endsWith('/libraries/lib_1') && call.body === '{"enabled":false}')).toBe(true);
    expect(host.textContent).toContain('Paused');

    const pausedRetry = [...host.querySelectorAll('button')].find((btn) => btn.textContent === 'Retry failed (0)');
    expect(pausedRetry?.disabled).toBe(true);
    expect(calls.some((call) => call.path.endsWith('/documents/retry-failed'))).toBe(false);

    const resumeButton = host.querySelector<HTMLButtonElement>('button[aria-label="Resume watching"]');
    await act(async () => resumeButton?.click());

    // Retry failed and clean missing records.
    const retryFailedBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Retry failed (1)'));
    const cleanMissingBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Clean missing (1)'));
    await act(async () => retryFailedBtn?.click());
    await act(async () => cleanMissingBtn?.click());
    expect(calls.some((call) => call.path.endsWith('/documents/retry-failed'))).toBe(true);
    expect(calls.some((call) => call.path.endsWith('/clean-missing'))).toBe(true);

    // Trigger Wiki backfill with confirmation dialog.
    const backfillBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent === 'Generate Wiki');
    await act(async () => backfillBtn?.click());
    const confirmStart = [...document.querySelectorAll('button')].find((btn) => btn.textContent === 'Start generating');
    expect(confirmStart).toBeDefined();
    await act(async () => confirmStart?.click());
    expect(calls.some((call) => call.path.endsWith('/wiki/backfill') && call.method === 'POST')).toBe(true);

    // Remove folder with remote index cleanup enabled by default.
    const removeIconBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove"]');
    await act(async () => removeIconBtn?.click());
    expect(host.textContent).toContain('Also delete indexed passages, Wiki pages, and extracted images');
    const confirmRemoveBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent === 'Remove');
    await act(async () => confirmRemoveBtn?.click());
    expect(calls.some((call) => call.method === 'DELETE' && call.path.endsWith('/libraries/lib_1') && call.search === '?deleteRemote=true')).toBe(true);
  });

  test('toggles Wiki enablement from settings when running and provisioned', async () => {
    await renderStatus({
      enabled: true,
      provisioned: true,
      backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
      wiki: { supported: true, enabled: false, synthesisModelConfigured: true },
    });
    const wikiToggle = () => host.querySelector<HTMLElement>('[data-settings-item="knowledge-library.wiki"]');
    expect(wikiToggle()?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => wikiToggle()?.click());
    await act(async () => { await Promise.resolve(); });
    expect(wikiToggle()?.getAttribute('aria-pressed')).toBe('true');
  });

  test('disables the Wiki switch when Wiki is unsupported in managed mode', async () => {
    await renderStatus({
      enabled: true,
      provisioned: true,
      backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
      wiki: { supported: false, enabled: false, synthesisModelConfigured: false },
    });
    const wikiToggle = host.querySelector<HTMLElement>('[data-settings-item="knowledge-library.wiki"]');
    expect(wikiToggle?.getAttribute('aria-disabled')).toBe('true');
    expect(host.textContent).toContain('Wiki is unavailable in managed TXT indexing mode.');
  });

  test('surfaces top-level status.error and disables rebuild while library is off', async () => {
    await renderStatus({
      enabled: false,
      provisioned: true,
      backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
      error: 'model_configuration_knowledge_restart_required',
    });
    expect(host.textContent).toContain('model_configuration_knowledge_restart_required');
    const rebuildRow = host.querySelector('[data-settings-item="knowledge-library.rebuild"]');
    const rebuildBtn = rebuildRow?.querySelector('button');
    expect(rebuildBtn?.disabled).toBe(true);
  });

  test('streamlines conversation learning in Settings and jumps to the panel Experiences tab', async () => {
    await renderStatus({
      enabled: true,
      provisioned: true,
      keyConnected: true,
      backend: { state: 'running', port: 17808, logPath: '/data/embedded-knowledge/app.log' },
    });
    expect(host.textContent).toContain('Ready · 5 saved entries');
    expect(host.textContent).not.toContain('Failed jobs 170');
    expect(host.querySelector('input[type="search"]')).toBeNull();

    const manageBtn = [...host.querySelectorAll('button')].find((btn) => btn.textContent === 'Manage in panel');
    expect(manageBtn).toBeDefined();
    await act(async () => manageBtn?.click());
    expect(useUIStore.getState().isSettingsDialogOpen).toBe(false);
    expect(useKnowledgeLibraryTabIntentStore.getState().tab).toBe('experiences');
  });
});
