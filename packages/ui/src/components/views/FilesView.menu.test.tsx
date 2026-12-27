import React, { act } from 'react';
import { afterAll, afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { plugin } from 'bun';
import { Window } from 'happy-dom';
import type { FileEditorChange, GuestMessage } from '@openchamber/sdk';

plugin({ name: 'vite-worker-url', setup(build) {
  build.onLoad({ filter: /\?worker&url$/ }, () => ({ contents: `export default ${JSON.stringify(import.meta.resolve('@pierre/diffs/worker/worker.js'))};`, loader: 'js' }));
} });

const ROOT = '/repo';
const dom = new Window({ url: 'http://localhost', settings: { disableIframePageLoading: true } });
const domClasses = Object.fromEntries(Object.getOwnPropertyNames(dom)
  .filter((name) => /^(?:HTML\w*|SVG\w*)Element$|^\w*Event$|^(?:Element|Node|Document|DocumentFragment|ShadowRoot|Range|Selection|Text|Comment|NodeFilter|DOMParser|DOMRect)$/.test(name))
  .map((name) => [name, Object.getOwnPropertyDescriptor(dom, name)?.value]));
const globals = {
  ...domClasses,
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage, customElements: dom.customElements, CSSStyleSheet: dom.CSSStyleSheet,
  MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver, IntersectionObserver: dom.IntersectionObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  fetch: (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/frame-grant')) return Promise.resolve(Response.json({ grant: 'grant', expiresAt: Date.now() + 600_000 }));
    if (url.includes('/auth/url-token')) return Promise.resolve(Response.json({ token: 'token', expiresAt: Date.now() + 600_000 }));
    return new Promise<Response>(() => {});
  },
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries(globals)) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
for (const name of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth']) {
  Object.defineProperty(dom.HTMLElement.prototype, name, { configurable: true, get: () => 1200 });
}
afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const { createRoot } = await import('react-dom/client');
const { OpenCode } = await import('@opencode/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../web/src/api/index');
const { SyncProvider } = await import('@/sync/sync-context');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useFilesViewTabsStore } = await import('@/stores/useFilesViewTabsStore');
const { useUIStore } = await import('@/stores/useUIStore');
const { useGuestsStore } = await import('@/lib/guests/store');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { notifyFileTreeChanged } = await import('@/lib/fileTreeChanges');
const { fileCommentStore } = await import('@/lib/unfinishedComments');
const { MobileFilesSurface } = await import('@/apps/MobileFilesSurface');
const { FilesView } = await import('./FilesView');

const sdk = OpenCode.make({
  baseUrl: 'http://files.test',
  fetch: async (request) => (new URL(request instanceof Request ? request.url : request.toString()).pathname.endsWith('/event')
    ? new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } })
    : Response.json([])),
});
const web = createWebAPIs();
const disk = new Set<string>();
const listed: string[] = [];
const written: string[] = [];
const apis = {
  ...web,
  runtime: { ...web.runtime, platform: 'vscode' as const },
  files: {
    ...web.files,
    getFileManager: async () => 'finder' as const,
    listDirectory: async (directory: string) => {
      listed.push(directory);
      return {
        directory,
        entries: [...disk].filter((path) => path.slice(0, path.lastIndexOf('/')) === directory)
          .map((path) => ({ name: path.slice(path.lastIndexOf('/') + 1), path, isDirectory: false })),
      };
    },
    statFile: async (path: string) => ({ path, isFile: true, size: 1, mtimeMs: 1 }),
    readFile: async (path: string) => ({ path, content: 'line 1\nline 2\nline 3\n' }),
    writeFile: async (path: string) => {
      written.push(path);
      return { success: true, path };
    },
    rename: async (from: string, to: string) => {
      disk.delete(from);
      disk.add(to);
      return { success: true, path: to };
    },
    delete: async (path: string) => {
      disk.delete(path);
      return { success: true };
    },
  },
};

beforeEach(() => {
  jest.useFakeTimers();
  fileCommentStore.setState({ fields: {} });
});
afterEach(() => {
  jest.useRealTimers();
});

const until = async (what: string, ready: () => boolean) => {
  for (let round = 0; round < 400; round += 1) {
    if (ready()) return;
    await act(async () => { jest.advanceTimersByTime(20); });
  }
  throw new Error(`Timed out waiting for ${what}`);
};

const withView = async (open: string[], view: React.ReactNode, body: (container: HTMLElement) => Promise<void>, more: string[] = []) => {
  disk.clear();
  for (const path of [`${ROOT}/a.zip`, `${ROOT}/b.zip`, ...more]) disk.add(path);
  useDirectoryStore.setState({ currentDirectory: ROOT });
  useUIStore.setState({ contextPanelByDirectory: {} });
  useFilesViewTabsStore.setState({ byRoot: {} });
  for (const path of open) {
    useUIStore.getState().openContextFile(ROOT, path);
    useFilesViewTabsStore.getState().setSelectedPath(ROOT, path, { allowOutsideRoot: true });
  }
  useUIStore.getState().setPendingFileFocusPath(null);
  listed.length = 0;
  written.length = 0;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <SyncProvider sdk={sdk} directory={ROOT}>
        <I18nProvider><ThemeSystemProvider><RuntimeAPIContext.Provider value={apis}>{view}</RuntimeAPIContext.Provider></ThemeSystemProvider></I18nProvider>
      </SyncProvider>,
    ));
    await body(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
};

const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
const labels = () => menuItems().map((item) => item.textContent?.trim());
const openFileMenu = async (container: HTMLElement) => {
  await until('the open file toolbar', () => container.querySelector('[data-toolbar-more] button') !== null);
  await act(async () => container.querySelector<HTMLElement>('[data-toolbar-more] button')?.click());
  await until('the menu', () => labels().includes('Copy Path'));
};
const choose = async (label: string) => {
  await act(async () => menuItems().find((item) => item.textContent?.trim() === label)?.click());
  await until(`the ${label} dialog`, () => document.querySelector('[role=dialog]') !== null);
};
const confirm = async () => {
  const buttons = [...document.querySelectorAll<HTMLElement>('[role=dialog] button')];
  const submit = buttons.find((button) => /^(?:Confirm|Delete)$/.test(button.textContent?.trim() ?? ''));
  if (!submit) throw new Error(`No confirm button among ${buttons.map((button) => button.textContent).join(', ')}`);
  await act(async () => submit.click());
};
const typeName = async (name: string) => {
  const input = document.querySelector<HTMLInputElement>('[role=dialog] input');
  if (!input) throw new Error('No name field');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const treeRows = (container: HTMLElement) => [...container.querySelectorAll('[data-file-tree-path]')]
  .map((row) => row.getAttribute('data-file-tree-path'));

test('the open file menu lists Reveal in Finder, Copy Path, Save file, Rename, and Delete in order, and renaming/deleting updates the tree', async () => {
  await withView([`${ROOT}/a.zip`], <FilesView />, async (container) => {
    await until('the tree', () => treeRows(container).length === 2);
    listed.length = 0;

    await openFileMenu(container);
    expect(labels()).toEqual(['Reveal in Finder', 'Copy Path', 'Save file', 'Rename', 'Delete']);
    expect(menuItems().at(-1)?.className).toContain('destructive');

    await choose('Rename');
    await typeName('c.zip');
    await confirm();
    await until('the new name in the tree', () => treeRows(container).join() === `${ROOT}/b.zip,${ROOT}/c.zip`);

    await openFileMenu(container);
    await choose('Delete');
    await confirm();
    await until('the tree without the deleted file', () => treeRows(container).join() === `${ROOT}/b.zip`);
  });
}, 30_000);

test('deleting an open file closes its context panel tab and switches to the surviving file', async () => {
  await withView([`${ROOT}/b.zip`, `${ROOT}/a.zip`], <FilesView />, async (container) => {
    await until('the tree', () => treeRows(container).length === 2);
    await openFileMenu(container);
    await choose('Delete');
    await confirm();
    await until('the closed tab', () => useUIStore.getState().contextPanelByDirectory[ROOT]?.tabs.length === 1);
    expect(useUIStore.getState().contextPanelByDirectory[ROOT]?.tabs[0]?.targetPath).toBe(`${ROOT}/b.zip`);
    expect(useFilesViewTabsStore.getState().byRoot[ROOT]?.selectedPath).toBe(`${ROOT}/b.zip`);
  });
}, 30_000);

test('a rename from an editor-only view re-lists a folder too large to follow the agent changes', async () => {
  const many = Array.from({ length: 1000 }, (_, index) => `${ROOT}/z${index}.zip`);
  await withView([`${ROOT}/a.zip`], <><FilesView mode="editor-only" /><FilesView mode="full" /></>, async (container) => {
    await until('the tree', () => treeRows(container).includes(`${ROOT}/a.zip`));
    listed.length = 0;
    notifyFileTreeChanged({ directory: ROOT, paths: [`${ROOT}/new.zip`] });
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(listed).toEqual([]);

    await openFileMenu(container);
    await choose('Rename');
    await typeName('c.zip');
    await confirm();
    await until('the new name in the tree', () => treeRows(container).includes(`${ROOT}/c.zip`));
    expect(treeRows(container)).not.toContain(`${ROOT}/a.zip`);
  }, many);
}, 30_000);

test('deleting an edited canvas file leaves the next file saved and unwritten', async () => {
  const canvas = `${ROOT}/a.canvas`;
  const next = `${ROOT}/b.txt`;
  useUIStore.setState({ autoSaveEnabled: true });
  try {
    await withView([next, canvas], <FilesView />, async (container) => {
      await act(async () => useGuestsStore.setState({ status: 'ready', runtimeKey: getRuntimeKey(), guests: [{
        id: 'canvas', name: 'Canvas', icon: 'apps', source: 'path', capabilities: { requested: [], granted: [] },
        fileEditors: [{ id: 'editor', title: 'Canvas', match: ['*.canvas'], entry: 'editor/index.html' }],
      }] }));
      await until('the canvas frame', () => container.querySelector('iframe') !== null);
      const frame = container.querySelector('iframe');
      if (!frame) throw new Error('No canvas frame');
      const source = new Window();
      Object.defineProperty(frame, 'contentWindow', { configurable: true, value: source });
      const send = (message: Pick<GuestMessage, 'type'> & { payload?: FileEditorChange }) => act(async () => {
        window.dispatchEvent(Object.assign(new Event('message'), { source, data: { channel: 'openchamber.sdk', v: 1, ...message }, ports: [] }));
      });
      await act(async () => { frame.dispatchEvent(new Event('load')); });
      await send({ type: 'hello' });
      await send({ type: 'file-change', payload: { dirty: true, edited: true } });

      await openFileMenu(container);
      await choose('Delete');
      await confirm();
      await until('the next file', () => useFilesViewTabsStore.getState().byRoot[ROOT]?.selectedPath === next && container.querySelector('iframe') === null);
      for (let round = 0; round < 5; round += 1) await act(async () => { jest.advanceTimersByTime(1000); });
      expect(written).toEqual([]);
      await act(async () => { window.dispatchEvent(new Event('openchamber:close-tab')); });
      expect(document.querySelector('[role=dialog]')).toBeNull();
      void source.happyDOM.close();
    }, [canvas, next]);
  } finally {
    useUIStore.setState({ autoSaveEnabled: false });
    useGuestsStore.setState({ guests: [] });
  }
}, 30_000);

test('a file outside the workspace has no Rename or Delete in its menu', async () => {
  await withView(['/elsewhere/x.zip'], <FilesView />, async (container) => {
    await openFileMenu(container);
    expect(labels()).toContain('Copy Path');
    expect(labels()).not.toContain('Rename');
    expect(labels()).not.toContain('Delete');
  });
}, 30_000);

test('on the phone a rename updates the header and a delete returns to the folder', async () => {
  await withView([], <MobileFilesSurface />, async (container) => {
    const fileRow = (name: string) => [...container.querySelectorAll('button')].find((button) => button.textContent?.includes(name));
    await until('the folder', () => fileRow('a.zip') !== undefined);
    await act(async () => fileRow('a.zip')?.click());
    await until('the file header', () => container.querySelector('h2')?.textContent === 'a.zip');

    await openFileMenu(container);
    await choose('Rename');
    await typeName('c.zip');
    await confirm();
    await until('the new header', () => container.querySelector('h2')?.textContent === 'c.zip');

    await openFileMenu(container);
    await choose('Delete');
    await confirm();
    await until('the folder again', () => container.querySelector('h2')?.textContent !== 'c.zip' && fileRow('b.zip') !== undefined);
    expect(fileRow('c.zip')).toBeUndefined();
  });
}, 30_000);

test('an image landing after its comment input unmounts cannot finish the old save', async () => {
  const { InlineCommentInput } = await import('../comments/InlineCommentInput');
  const { buildAttachmentCitationText } = await import('../chat/attachmentCitations');
  const { useInputStore } = await import('@/sync/input-store');
  const original = useInputStore.getState().addAttachedFile;
  const images = new Map([['note.png', new File(['x'], 'note.png')]]);
  const citation = buildAttachmentCitationText(['note.png']);
  let finishRead: (landed: boolean) => void = () => {};
  const landing = new Promise<boolean>((resolve) => { finishRead = resolve; });
  const saves: string[] = [];
  let reads = 0;
  useInputStore.setState({ addAttachedFile: () => { reads++; return landing; } });
  try {
    await withView([], <InlineCommentInput isEditing initialText={citation} initialImages={images}
      onCancel={() => {}} onSave={(text) => { saves.push(text); }} />, async (container) => {
      const field = container.querySelector('textarea');
      await act(async () => {
        field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
      expect(reads).toBe(1);
    });
    await act(async () => { finishRead(true); });
    expect(saves).toEqual([]);
  } finally {
    finishRead(false);
    useInputStore.setState({ addAttachedFile: original });
  }
}, 30_000);

for (const reopen of [false, true]) {
  test(`a source quote keeps its original chat when switching sessions (reopen: ${reopen})`, async () => {
    const { EditorView, showTooltip } = await import('@codemirror/view');
    const { usePublishMainComposerDraftTarget } = await import('../chat/composer/comment/mainComposerDraftTarget');
    const { useInlineCommentDraftStore } = await import('@/stores/useInlineCommentDraftStore');
    const { useSourceSelectionComment } = await import('./files/useSourceSelectionComment');
    const first = { directory: ROOT, sessionKey: 'ses_first' };
    const second = { directory: ROOT, sessionKey: 'ses_second' };
    const drafts = useInlineCommentDraftStore.getState();
    function Selection() {
      const { extension, overlay } = useSourceSelectionComment(`${ROOT}/one.ts`, ROOT, true);
      const open = () => {
        const view = new EditorView({ doc: 'let n = 1', selection: { anchor: 0, head: 5 }, extensions: [extension] });
        try {
          const tooltip = view.state.facet(showTooltip).find((item) => item !== null);
          if (!tooltip) throw new Error('Missing source comment action');
          tooltip.create(view).dom.click();
        } finally {
          view.destroy();
        }
      };
      return <><button data-quote onClick={open} />{overlay}</>;
    }
    function Chats() {
      const [target, setTarget] = React.useState(first);
      usePublishMainComposerDraftTarget(target, getRuntimeKey(), true);
      return <>
        <button data-switch onClick={() => setTarget(target === first ? second : first)} />
        <Selection key={reopen ? target.sessionKey : 'mounted'} />
      </>;
    }
    const field = () => document.querySelector<HTMLTextAreaElement>('[data-comment-input] textarea');
    const attach = () => act(async () => {
      field()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    try {
      await withView([], <Chats />, async (container) => {
        const switchChat = () => act(async () => container.querySelector<HTMLElement>('[data-switch]')?.click());
        await act(async () => container.querySelector<HTMLElement>('[data-quote]')?.click());
        const textarea = field();
        if (!textarea) throw new Error('Missing source comment input');
        await act(async () => {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set?.call(textarea, 'only for A');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await switchChat();
        await attach();
        expect(drafts.getDrafts(second)).toHaveLength(0);
        expect(field()?.value).toBe('only for A');
        await switchChat();
        await attach();
        expect(drafts.getDrafts(first)).toMatchObject([{ text: 'only for A', code: 'let n' }]);
        expect(field()).toBeNull();
      });
    } finally {
      drafts.clearDrafts(first);
      drafts.clearDrafts(second);
    }
  }, 30_000);
}

test('unfinished whole-file comments survive switching open files in FilesView', async () => {
  const fileA = `${ROOT}/one.ts`;
  const fileB = `${ROOT}/two.ts`;
  await withView([fileA, fileB], <FilesView mode="editor-only" />, async (container) => {
    await act(async () => {
      useFilesViewTabsStore.getState().setSelectedPath(ROOT, fileA);
    });
    await until('whole-file comment button', () => container.querySelector('button[aria-label="Comment on the whole file"]') !== null);
    await act(async () => container.querySelector<HTMLElement>('button[aria-label="Comment on the whole file"]')?.click());
    const field = () => container.querySelector<HTMLTextAreaElement>('[data-comment-input] textarea');
    await until('whole-file comment textarea', () => field() !== null);
    await act(async () => {
      const textarea = field()!;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set?.call(textarea, 'unfinished note on file A');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      useFilesViewTabsStore.getState().setSelectedPath(ROOT, fileB);
    });
    await until('file B hides file A comment textarea', () => field() === null);

    await act(async () => {
      useFilesViewTabsStore.getState().setSelectedPath(ROOT, fileA);
    });
    await until('file A restores its unfinished whole-file comment', () => field()?.value === 'unfinished note on file A');
    expect(field()?.value).toBe('unfinished note on file A');
  }, [fileA, fileB]);
}, 30_000);
