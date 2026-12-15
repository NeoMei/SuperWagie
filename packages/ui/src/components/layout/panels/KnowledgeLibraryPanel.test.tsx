import { expect, jest, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { Window } from 'happy-dom';

test('visible library shows indexing and requests paid PDF OCR only after confirmation', async () => {
  const dom = new Window({ url: 'http://library.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { getRuntimeUrlResolver, setRuntimeUrlResolver } = await import('@/lib/runtime-url');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  const previousResolver = getRuntimeUrlResolver();
  const previousLocale = useI18nStore.getState().locale;
  const apis = createWebAPIs();
  useI18nStore.getState().setLocale('en');

  let requests = 0;
  let searches = 0; let pendingSearch = false;
  const approvalId = 'c91bb3a5-b409-4406-9c98-65016c64e1a6';
  const ocrActions: Array<{ action: string; approvalId?: string }> = [];
    let wikiEnabled = false;
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    requests += 1;
    const path = new URL(input instanceof Request ? input.url : String(input), dom.location.href).pathname;
    if (path.endsWith('/search')) { searches += 1; return pendingSearch ? Response.json({ error: 'knowledge_work_outcome_pending' }, { status: 503 }) : Response.json({ query: 'needle', documents: [], passages: [] }); }
    if (path.endsWith('/status')) return Response.json({
      supported: true, enabled: true, provisioned: true, keyConnected: true, backend: { state: 'running', port: 8877 },
      wiki: { supported: true, enabled: wikiEnabled, synthesisModelConfigured: true },
    });
    if (path.endsWith('/wiki') && (input instanceof Request ? input.method : init?.method) === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      wikiEnabled = Boolean(body.enabled);
      return Response.json({ supported: true, enabled: wikiEnabled, synthesisModelConfigured: true });
    }
    if (path.endsWith('/wiki/pages')) return Response.json({ enabled: wikiEnabled, pages: [], total: 0 });
    if (path.endsWith('/wiki/folders')) return Response.json({ enabled: wikiEnabled, folders: [] });
    if (path.endsWith('/libraries')) return Response.json({ libraries: [
      { id: 'library', root: '/library', name: 'Library', slug: 'library' },
    ] });
    if (path.endsWith('/documents')) return Response.json({ total: 3, documents: [
      { id: 'document', libraryId: 'library', relPath: 'report.md', absPath: '/library/report.md', size: 32, state: 'parsing' },
      { id: 'pdf', libraryId: 'library', relPath: 'scan.pdf', absPath: '/library/scan.pdf', size: 1024, state: 'ready', productOcr: true },
      { id: 'office', libraryId: 'library', relPath: 'ordinary.docx', absPath: '/library/ordinary.docx', size: 1024, state: 'ready' },
    ] });
    if (path.endsWith('/pdf/ocr')) {
      const command = JSON.parse(String(init?.body));
      ocrActions.push(command);
      if (command.action === 'preview') return Response.json({ state: 'confirmation', id: approvalId, payer: '项目积分账户', expiresAt: Date.now() + 60_000 });
      return Response.json({ state: command.action === 'confirm' ? 'pending' : 'processing' });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  jest.useFakeTimers();
  const setInterval = spyOn(window, 'setInterval');
  const clearInterval = spyOn(window, 'clearInterval');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (visible: boolean) => act(async () => root.render(
    <RuntimeAPIContext.Provider value={apis}>
      <I18nProvider><KnowledgeLibraryPanel visible={visible} /></I18nProvider>
    </RuntimeAPIContext.Provider>,
  ));
  const advance = (milliseconds: number) => act(async () => { jest.advanceTimersByTime(milliseconds); });
  const documentDot = () => {
    const row = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('report.md'));
    const dot = row?.querySelector('span[aria-hidden]');
    if (!dot) throw new Error('The parsing document did not render its status dot');
    return dot;
  };
  const spinnerPhase = () => host.querySelector('[data-spinner] path')?.getAttribute('opacity');
  try {
    await render(true);
    expect(documentDot().classList.contains('waiting-dim')).toBe(false);
    const firstPhase = spinnerPhase();
    expect(firstPhase).toBe('1');
    await advance(250);
    expect(spinnerPhase()).not.toBe(firstPhase);
    await advance(750);
    expect(documentDot().classList.contains('waiting-dim')).toBe(true);
    expect(setInterval.mock.calls.map((call) => call[1])).toEqual([250]);

    await render(false);
    const hiddenDot = documentDot();
    const hiddenClass = hiddenDot.className;
    const hiddenPhase = spinnerPhase();
    const hiddenRequests = requests;
    expect(clearInterval.mock.calls.length).toBe(setInterval.mock.calls.length);
    const hiddenTimerStarts = setInterval.mock.calls.length;
    await advance(6000);
    expect(documentDot()).toBe(hiddenDot);
    expect(documentDot().className).toBe(hiddenClass);
    expect(spinnerPhase()).toBe(hiddenPhase);
    expect(requests).toBe(hiddenRequests);
    expect(setInterval.mock.calls.length).toBe(hiddenTimerStarts);

    await render(true);
    expect(setInterval.mock.calls.length - clearInterval.mock.calls.length).toBe(1);
    expect(setInterval.mock.calls.at(-1)?.[1]).toBe(250);
    expect(documentDot().classList.contains('waiting-dim')).toBe(false);
    await advance(1000);
    expect(documentDot().classList.contains('waiting-dim')).toBe(true);
    expect(requests).toBeGreaterThan(hiddenRequests);

    // Draft input and polling must not create a billable semantic action.
    const search = host.querySelector('input');
    if (!search) throw new Error('Search input is missing');
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set;
    if (!setValue) throw new Error('Input setter is missing');
    await act(async () => { setValue.call(search, 'needle'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    await advance(6_000);
    expect(searches).toBe(0);
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })); });
    expect(searches).toBe(0);
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(searches).toBe(1);
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, repeat: true })); });
    await advance(6_000);
    expect(searches).toBe(1);
    pendingSearch = true;
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(searches).toBe(2);
    expect(host.textContent).toContain('Search is still running. Continue this search shortly.');
    expect(host.textContent).not.toContain('knowledge_work_outcome_pending');
    expect(host.textContent).not.toContain('Search failed.');
    await act(async () => {
      const loaded = new Promise<void>((resolve) => {
        const unsubscribe = useI18nStore.subscribe((state) => { if (state.locale === 'zh-CN' && state.loadingLocale === null) { unsubscribe(); resolve(); } });
      });
      useI18nStore.getState().setLocale('zh-CN'); await loaded;
    });
    expect(host.textContent).toContain('检索仍在进行，请稍后继续查询');
    await advance(6_000); expect(searches).toBe(2);
    pendingSearch = false;
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(searches).toBe(3); expect(host.textContent).not.toContain('检索仍在进行');

    expect(ocrActions).toEqual([]);
    await act(async () => { setValue.call(search, ''); search.dispatchEvent(new Event('input', { bubbles: true })); });
    const buttons = [...host.querySelectorAll('button')].filter((button) => button.textContent === 'OCR');
    expect(buttons).toHaveLength(1);
    await act(async () => buttons[0].click());
    expect(ocrActions).toEqual([{ action: 'preview' }]);
    const dialog = document.querySelector('[role=dialog]');
    expect(dialog?.textContent).toContain('scan.pdf');
    expect(dialog?.textContent).toContain('项目积分账户');
    const approve = [...(dialog?.querySelectorAll('button') ?? [])].find((button) => button.textContent === '开始 OCR');
    expect(approve).toBeDefined();
    await act(async () => approve?.click());
    expect(ocrActions.at(-1)).toEqual({ action: 'confirm', approvalId });
    await advance(5_000);
    expect(ocrActions).toEqual([{ action: 'preview' }, { action: 'confirm', approvalId }, { action: 'resume' }]);
    expect(host.textContent).toContain('资料库已收到 OCR 结果');

    // Switching to Wiki when disabled offers a direct Enable Wiki button.
    const wikiTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent?.includes('Wiki'));
    expect(wikiTab).toBeDefined();
    await act(async () => wikiTab?.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('资料库还没有启用 Wiki。');
    const enableWikiButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '启用 Wiki');
    expect(enableWikiButton).toBeDefined();
    await act(async () => enableWikiButton?.click());
    await act(async () => { await Promise.resolve(); });
    expect(wikiEnabled).toBe(true);
    expect(host.textContent).toContain('还没有 Wiki 页面。');

  } finally {
    await act(async () => root.unmount());
    setInterval.mockRestore();
    clearInterval.mockRestore();
    jest.useRealTimers();
    fetch.mockRestore();
    setRuntimeUrlResolver(previousResolver);
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test('gates folders and scanning behind the in-panel enable switch until turned on', async () => {
  const dom = new Window({ url: 'http://library-gate.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { invalidateSettingsCache } = await import('@/lib/persistence');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  invalidateSettingsCache();
  const previousLocale = useI18nStore.getState().locale;
  useI18nStore.getState().setLocale('zh-CN');

  let libraryEnabled = false;
  let libraryListCalls = 0;
  let savedSettings: { knowledgeLibraryEnabled?: boolean } | null = null;
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), dom.location.href).pathname;
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    if (path.endsWith('/api/knowledge-library/status')) {
      return Response.json({
        supported: true,
        enabled: libraryEnabled,
        provisioned: libraryEnabled,
        keyConnected: true,
        backend: { state: libraryEnabled ? 'running' : 'stopped', port: 8877 },
      });
    }
    if (path.endsWith('/api/config/settings') && method === 'PUT') {
      savedSettings = JSON.parse(String(init?.body ?? '{}'));
      libraryEnabled = savedSettings?.knowledgeLibraryEnabled === true;
      return Response.json({ knowledgeLibraryEnabled: libraryEnabled });
    }
    if (path.endsWith('/api/knowledge-library/libraries')) {
      libraryListCalls += 1;
      return Response.json({ libraries: [] });
    }
    if (path.endsWith('/api/knowledge-library/documents')) {
      return Response.json({ total: 0, documents: [] });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={createWebAPIs()}>
        <I18nProvider><KnowledgeLibraryPanel visible /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    await act(async () => { await Promise.resolve(); });

    expect(libraryListCalls).toBe(0);
    expect(host.querySelector('input')).toBeNull();
    expect(host.textContent).toContain('资料库功能未开启');

    const toggle = host.querySelector<HTMLElement>('[role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

    expect(savedSettings).toEqual({ knowledgeLibraryEnabled: true });
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(libraryListCalls).toBeGreaterThan(0);
    expect(host.querySelector('input')).not.toBeNull();
    expect(host.textContent).toContain('添加目录');
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test('offers confirmed on-demand Wiki backfill from empty Wiki and Graph tabs', async () => {
  const dom = new Window({ url: 'http://library-backfill.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  const previousLocale = useI18nStore.getState().locale;
  useI18nStore.getState().setLocale('zh-CN');

  const backfills: Array<{ libraryId?: string }> = [];
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), dom.location.href).pathname;
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    if (path.endsWith('/api/knowledge-library/status')) {
      return Response.json({
        supported: true, enabled: true, provisioned: true, keyConnected: true,
        backend: { state: 'running', port: 8877 },
        wiki: { supported: true, enabled: true, synthesisModelConfigured: true },
      });
    }
    if (path.endsWith('/api/knowledge-library/libraries')) {
      return Response.json({
        libraries: [
          { id: 'lib-docs', root: '/docs', name: 'Documents', slug: 'docs' },
          { id: 'lib-obs', root: '/obs', name: 'Obsidian', slug: 'obs' },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/documents')) {
      return Response.json({
        total: 2,
        documents: [
          { id: 'd1', libraryId: 'lib-docs', relPath: 'a.md', absPath: '/docs/a.md', size: 12, state: 'ready' },
          { id: 'd2', libraryId: 'lib-obs', relPath: 'b.md', absPath: '/obs/b.md', size: 12, state: 'ready' },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/wiki/pages')) return Response.json({ enabled: true, pages: [], total: 0 });
    if (path.endsWith('/api/knowledge-library/wiki/folders')) return Response.json({ enabled: true, folders: [] });
    if (path.endsWith('/api/knowledge-library/wiki/graph')) return Response.json({ enabled: true, nodes: [], edges: [] });
    if (path.endsWith('/api/knowledge-library/wiki/backfill') && method === 'POST') {
      backfills.push(JSON.parse(String(init?.body ?? '{}')));
      return Response.json({ queued: 1 });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={createWebAPIs()}>
        <I18nProvider><KnowledgeLibraryPanel visible /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    await act(async () => { await Promise.resolve(); });

    const wikiTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent?.includes('Wiki'));
    await act(async () => wikiTab?.click());
    await act(async () => { await Promise.resolve(); });

    expect(host.textContent).toContain('为已有文档生成 Wiki（2）');
    const folderButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '仅 Documents（1）');
    expect(folderButton).toBeDefined();
    await act(async () => folderButton?.click());
    expect(backfills).toEqual([]);

    const dialog = document.querySelector('[role=dialog]');
    expect(dialog?.textContent).toContain('Documents');
    const confirmButton = [...(dialog?.querySelectorAll('button') ?? [])].find((button) => button.textContent === '开始生成');
    expect(confirmButton).toBeDefined();
    await act(async () => confirmButton?.click());
    await act(async () => { await Promise.resolve(); });
    expect(backfills).toEqual([{ libraryId: 'lib-docs' }]);

    const graphTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.textContent?.includes('图谱'));
    await act(async () => graphTab?.click());
    await act(async () => { await Promise.resolve(); });
    const allButton = [...host.querySelectorAll('button')].find((button) => button.textContent === '为已有文档生成 Wiki（2）');
    expect(allButton).toBeDefined();
    await act(async () => allButton?.click());
    const graphDialog = document.querySelector('[role=dialog]');
    const confirmAll = [...(graphDialog?.querySelectorAll('button') ?? [])].find((button) => button.textContent === '开始生成');
    await act(async () => confirmAll?.click());
    await act(async () => { await Promise.resolve(); });
    expect(backfills).toEqual([{ libraryId: 'lib-docs' }, {}]);
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test('keeps folder tree while typing, shows empty folder and recovery actions, and distinguishes Wiki load errors from disabled state', async () => {
  const dom = new Window({ url: 'http://library-ux.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  const previousLocale = useI18nStore.getState().locale;
  useI18nStore.getState().setLocale('zh-CN');

  let retryFailedCalls = 0;
  let cleanMissingCalls = 0;
  let wikiFails = true;
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), dom.location.href).pathname;
    const method = input instanceof Request ? input.method : (init?.method ?? 'GET');
    if (path.endsWith('/api/knowledge-library/status')) {
      return Response.json({
        supported: true, enabled: true, provisioned: true, keyConnected: true,
        backend: { state: 'running', port: 8877 },
        error: 'model_sync_failed',
        stats: { libraries: 3, files: 4, indexable: 4, skipped: 0 },
        wiki: { supported: true, enabled: true, synthesisModelConfigured: true },
      });
    }
    if (path.endsWith('/api/knowledge-library/libraries')) {
      return Response.json({
        libraries: [
          { id: 'lib-paused', root: '/paused', name: 'Paused', slug: 'paused', enabled: false },
          { id: 'lib-empty', root: '/empty', name: 'EmptyDir', slug: 'empty', enabled: true },
          { id: 'lib-docs', root: '/docs', name: 'DocsDir', slug: 'docs', enabled: true },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/documents')) {
      return Response.json({
        total: 4,
        documents: [
          { id: 'p1', libraryId: 'lib-paused', relPath: 'later.md', absPath: '/paused/later.md', size: 4, state: 'queued' },
          { id: 'p2', libraryId: 'lib-paused', relPath: 'bad.md', absPath: '/paused/bad.md', size: 4, state: 'failed' },
          { id: 'd1', libraryId: 'lib-docs', relPath: 'bad.pdf', absPath: '/docs/bad.pdf', size: 100, state: 'failed' },
          { id: 'd2', libraryId: 'lib-docs', relPath: 'gone.md', absPath: '/docs/gone.md', size: 10, state: 'missing' },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/documents/retry-failed') && method === 'POST') {
      retryFailedCalls += 1;
      return Response.json({ queued: 1 });
    }
    if (path.endsWith('/api/knowledge-library/clean-missing') && method === 'POST') {
      cleanMissingCalls += 1;
      return Response.json({ removed: 1 });
    }
    if (path.endsWith('/api/knowledge-library/wiki/pages')) {
      if (wikiFails) return Response.json({ error: 'backend_unavailable' }, { status: 503 });
      return Response.json({ enabled: true, pages: [{ slug: 'p1', title: 'Page 1', pageType: 'summary', content: 'Hello', updatedAt: '' }], total: 1 });
    }
    if (path.endsWith('/api/knowledge-library/wiki/folders')) {
      return Response.json({ error: 'backend_unavailable' }, { status: 503 });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={createWebAPIs()}>
        <I18nProvider><KnowledgeLibraryPanel visible /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    await act(async () => { await Promise.resolve(); });

    expect(host.textContent).toContain('model_sync_failed');
    expect(host.textContent).toContain('已索引 0/4');
    expect(host.textContent).toContain('失败 2');
    const retries = [...host.querySelectorAll('button')].filter((button) => button.textContent === '重试');
    expect(retries.map((button) => button.disabled)).toEqual([true, false]);
    expect(host.querySelector('[data-spinner]')).toBeNull();
    expect(host.textContent).toContain('此目录暂无可索引文档。');

    const search = host.querySelector('input');
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set;
    if (!search || !setValue) throw new Error('Search input missing');
    await act(async () => { setValue.call(search, 'draft'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.textContent).toContain('DocsDir');
    expect(host.textContent).not.toContain('加载中…');

    const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '重试失败（1）');
    const cleanBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === '清理缺失（1）');
    expect(retryBtn).toBeDefined();
    expect(cleanBtn).toBeDefined();
    await act(async () => retryBtn?.click());
    await act(async () => cleanBtn?.click());
    expect(retryFailedCalls).toBe(1);
    expect(cleanMissingCalls).toBe(1);

    const wikiTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes('Wiki'));
    await act(async () => wikiTab?.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Wiki 加载失败（backend_unavailable）');
    expect(host.textContent).not.toContain('资料库还没有启用 Wiki。');

    wikiFails = false;
    const retryWiki = [...host.querySelectorAll('button')].find((b) => b.textContent === '重试');
    expect(retryWiki).toBeDefined();
    await act(async () => retryWiki?.click());
    await act(async () => { await Promise.resolve(); });
    expect(host.textContent).toContain('Page 1');
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test('renders clickable source document links and backlinks at the bottom of a Wiki page', async () => {
  const dom = new Window({ url: 'http://library-wiki-sources.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  const previousLocale = useI18nStore.getState().locale;
  useI18nStore.getState().setLocale('zh-CN');

  const openedFiles: string[] = [];
  const apis = createWebAPIs();
  apis.editor = {
    openDiff: async () => {},
    ...apis.editor,
    openFile: async (filePath: string) => { openedFiles.push(filePath); },
  };

  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), dom.location.href);
    const path = url.pathname;
    if (path.endsWith('/api/knowledge-library/status')) {
      return Response.json({
        supported: true, enabled: true, provisioned: true, keyConnected: true,
        backend: { state: 'running', port: 8877 },
        wiki: { supported: true, enabled: true, synthesisModelConfigured: true },
      });
    }
    if (path.endsWith('/api/knowledge-library/libraries')) {
      return Response.json({ libraries: [{ id: 'lib-docs', root: '/docs', name: 'Docs', slug: 'docs', enabled: true }] });
    }
    if (path.endsWith('/api/knowledge-library/documents')) {
      return Response.json({
        total: 1,
        documents: [{ id: 'd1', libraryId: 'lib-docs', relPath: 'notes/spec.md', absPath: '/docs/notes/spec.md', size: 120, state: 'ready' }],
      });
    }
    if (path.endsWith('/api/knowledge-library/wiki/pages')) {
      return Response.json({
        enabled: true,
        total: 2,
        pages: [
          {
            slug: 'entity/alpha',
            title: 'Alpha System',
            pageType: 'entity',
            content: 'See [[concept/beta|Beta Concept]] for details.',
            sources: [
              { knowledgeId: 'k1', title: 'spec.md', source: { documentId: 'd1', path: '/docs/notes/spec.md', relPath: 'notes/spec.md' } },
            ],
            updatedAt: '2026-12-09T00:00:00Z',
          },
          {
            slug: 'concept/beta',
            title: 'Beta Concept',
            pageType: 'concept',
            content: 'Beta body text.',
            sources: [],
            updatedAt: '2026-12-09T00:00:00Z',
          },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/wiki/folders')) {
      return Response.json({ enabled: true, folders: [] });
    }
    if (path.endsWith('/api/knowledge-library/wiki/page')) {
      const slug = url.searchParams.get('slug');
      if (slug === 'entity/alpha') {
        return Response.json({
          slug: 'entity/alpha',
          title: 'Alpha System',
          pageType: 'entity',
          content: 'See [[concept/beta|Beta Concept]] for details.',
          sources: [
            { knowledgeId: 'k1', title: 'spec.md', source: { documentId: 'd1', path: '/docs/notes/spec.md', relPath: 'notes/spec.md' } },
            { knowledgeId: 'k2', title: 'Archived.pdf', source: null },
          ],
          inLinks: [{ slug: 'concept/beta', title: 'Beta Concept' }],
          updatedAt: '2026-12-09T00:00:00Z',
        });
      }
      if (slug === 'concept/beta') {
        return Response.json({
          slug: 'concept/beta',
          title: 'Beta Concept',
          pageType: 'concept',
          content: 'Beta body text.',
          sources: [],
          inLinks: [],
          updatedAt: '2026-12-09T00:00:00Z',
        });
      }
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider><KnowledgeLibraryPanel visible /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    await act(async () => { await Promise.resolve(); });

    const wikiTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes('Wiki'));
    await act(async () => wikiTab?.click());
    await act(async () => { await Promise.resolve(); });

    const alphaItem = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Alpha System'));
    expect(alphaItem).toBeDefined();
    await act(async () => alphaItem?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const footer = host.querySelector('footer');
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toContain('参考原文');
    expect(footer?.textContent).toContain('spec.md');
    expect(footer?.textContent).toContain('notes/spec.md');
    expect(footer?.textContent).toContain('Archived.pdf');
    expect(footer?.textContent).toContain('反向链接');

    const sourceButton = [...(footer?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('spec.md'));
    expect(sourceButton).toBeDefined();
    await act(async () => sourceButton?.click());
    expect(openedFiles).toEqual(['/docs/notes/spec.md']);

    const backlinkButton = [...(footer?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('Beta Concept'));
    expect(backlinkButton).toBeDefined();
    await act(async () => backlinkButton?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.textContent).toContain('Beta body text.');
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test('queries Wiki folder tabs recursively on the server, paginates results, and shows no-match copy when empty', async () => {
  const dom = new Window({ url: 'http://library-wiki-folders.test' });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location,
    localStorage: dom.localStorage, Element: dom.Element, HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement, Node: dom.Node, Event: dom.Event, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { I18nProvider, useI18nStore } = await import('@/lib/i18n');
  const { KnowledgeLibraryPanel } = await import('./KnowledgeLibraryPanel');
  const previousLocale = useI18nStore.getState().locale;
  useI18nStore.getState().setLocale('zh-CN');

  const wikiRequests: Array<{ folderId: string | null; folderRecursive: string | null; query: string | null; page: string | null }> = [];
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), dom.location.href);
    const path = url.pathname;
    if (path.endsWith('/api/knowledge-library/status')) {
      return Response.json({
        supported: true, enabled: true, provisioned: true, keyConnected: true,
        backend: { state: 'running', port: 8877 },
        wiki: { supported: true, enabled: true, synthesisModelConfigured: true },
      });
    }
    if (path.endsWith('/api/knowledge-library/libraries')) {
      return Response.json({ libraries: [] });
    }
    if (path.endsWith('/api/knowledge-library/documents')) {
      return Response.json({ total: 0, documents: [] });
    }
    if (path.endsWith('/api/knowledge-library/wiki/folders')) {
      return Response.json({
        enabled: true,
        folders: [
          { id: 'f-ai', name: '人工智能', path: '人工智能', parentId: '', pageCount: 3, hasChildren: true },
        ],
      });
    }
    if (path.endsWith('/api/knowledge-library/wiki/pages')) {
      const folderId = url.searchParams.get('folderId');
      const folderRecursive = url.searchParams.get('folderRecursive');
      const query = url.searchParams.get('query');
      const page = url.searchParams.get('page');
      wikiRequests.push({ folderId, folderRecursive, query, page });
      if (query === 'nothing-here') {
        return Response.json({ enabled: true, total: 0, pages: [] });
      }
      if (folderId === 'f-ai') {
        if (page === '2') {
          return Response.json({
            enabled: true,
            total: 3,
            pages: [
              {
                slug: 'entity/agent', title: 'Agent Runtime', pageType: 'entity',
                folderId: 'f-ai-sub', categoryPath: ['人工智能', 'Agent'], updatedAt: '2026-12-09T00:00:00Z',
              },
            ],
          });
        }
        return Response.json({
          enabled: true,
          total: 3,
          pages: [
            {
              slug: 'entity/llm', title: 'LLM Architecture', pageType: 'entity',
              folderId: 'f-ai-sub', categoryPath: ['人工智能', 'LLM'], updatedAt: '2026-12-09T00:00:00Z',
            },
            {
              slug: 'concept/rag', title: 'RAG Overview', pageType: 'concept',
              folderId: 'f-ai', categoryPath: ['人工智能'], updatedAt: '2026-12-09T00:00:00Z',
            },
          ],
        });
      }
      return Response.json({
        enabled: true,
        total: 5065,
        pages: [
          {
            slug: 'summary/recent', title: 'Recent Summary', pageType: 'summary',
            folderId: 'f-other', categoryPath: ['其他'], updatedAt: '2026-12-09T00:00:00Z',
          },
        ],
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={createWebAPIs()}>
        <I18nProvider><KnowledgeLibraryPanel visible /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    await act(async () => { await Promise.resolve(); });

    const wikiTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes('Wiki'));
    await act(async () => wikiTab?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(host.textContent).toContain('全部页面 · 5065');
    expect(host.textContent).toContain('人工智能 · 3');
    expect(host.textContent).toContain('Recent Summary');

    const aiButton = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('人工智能 · 3'));
    expect(aiButton).toBeDefined();
    await act(async () => aiButton?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(wikiRequests).toContainEqual({ folderId: 'f-ai', folderRecursive: 'true', query: null, page: '1' });
    expect(host.textContent).toContain('全部页面 · 5065');
    expect(host.textContent).toContain('LLM Architecture');
    expect(host.textContent).toContain('RAG Overview');

    const loadMoreBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('加载更多（2/3）'));
    expect(loadMoreBtn).toBeDefined();
    await act(async () => loadMoreBtn?.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(wikiRequests).toContainEqual({ folderId: 'f-ai', folderRecursive: 'true', query: null, page: '2' });
    expect(host.textContent).toContain('Agent Runtime');

    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="搜索 Wiki 页面"]');
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set;
    if (!searchInput || !setValue) throw new Error('Wiki search input missing');
    await act(async () => {
      setValue.call(searchInput, 'nothing-here');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });

    expect(wikiRequests).toContainEqual({ folderId: 'f-ai', folderRecursive: 'true', query: 'nothing-here', page: '1' });
    expect(host.textContent).toContain('没有匹配的 Wiki 页面。');
    expect(host.textContent).not.toContain('还没有 Wiki 页面。');
    expect(host.textContent).toContain('人工智能 · 3');
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    useI18nStore.getState().setLocale(previousLocale);
    await dom.happyDOM.close();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
