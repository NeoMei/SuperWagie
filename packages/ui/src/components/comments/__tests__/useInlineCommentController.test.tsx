import React, { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost' });
const globals = {
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage, Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
  Event: dom.Event, CustomEvent: dom.CustomEvent, MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
};
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries(globals)) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const { createRoot } = await import('react-dom/client');
const { OpenCode } = await import('@opencode/client');
const { toast } = await import('@/components/ui');
const { I18nProvider } = await import('@/lib/i18n');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { fileCommentStore } = await import('@/lib/unfinishedComments');
const { SyncProvider } = await import('@/sync/sync-context');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useInlineCommentDraftStore } = await import('@/stores/useInlineCommentDraftStore');
const { useInlineCommentController } = await import('../useInlineCommentController');

type Range = { start: number; end: number };

const directory = '/repo';
const sdk = OpenCode.make({ baseUrl: 'http://comments.test', fetch: () => new Promise<Response>(() => undefined) });

describe('useInlineCommentController unfinished comments', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let controller: ReturnType<typeof useInlineCommentController<Range>>;
  let fileLabel = 'src/a.ts';
  let scopeKey: string | null = null;
  let lines = ['a1', 'a2', 'a3'];

  const Harness = () => {
    controller = useInlineCommentController<Range>({
      source: 'file',
      fileLabel,
      language: 'ts',
      kept: scopeKey ? { store: fileCommentStore, place: { runtimeKey: getRuntimeKey(), path: scopeKey, kind: 'line' } } : undefined,
      getCodeForRange: (range) => lines[range.start - 1] ?? 'const answer = 42;',
      toStoreRange: (range) => ({ startLine: range.start, endLine: range.end }),
      fromDraftRange: (draft) => ({ start: draft.startLine, end: draft.endLine }),
    });
    return null;
  };

  const tree = () => (
    <I18nProvider>
      <SyncProvider sdk={sdk} directory={directory}>
        <Harness />
      </SyncProvider>
    </I18nProvider>
  );

  const showScoped = async (scope: string, label: string, nextLines: string[]) => {
    scopeKey = scope;
    fileLabel = label;
    lines = nextLines;
    await act(async () => root.render(tree()));
  };

  const draftsAt = (sessionKey: string) => useInlineCommentDraftStore.getState().getDrafts({ directory, sessionKey });
  const saveComment = (text: string) => controller.saveComment(text);
  const saveDraft = async (sessionKey: string) => {
    await act(async () => {
      useInlineCommentDraftStore.getState().addDraft({ directory, sessionKey }, {
        source: 'file', fileLabel: 'src/a.ts', startLine: 2, endLine: 2, code: 'a2', language: 'ts', text: 'original',
      });
    });
    return draftsAt(sessionKey)[0];
  };
  const openChat = (sessionKey: string) => act(async () => useSessionUIStore.setState({ currentSessionId: sessionKey }));

  beforeEach(async () => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    useDirectoryStore.setState({ currentDirectory: directory });
    useProjectsStore.setState({ projects: [{ id: 'repo', path: directory }] });
    useSessionUIStore.setState({ currentSessionId: 'ses_parent' });
    useInlineCommentDraftStore.setState({ drafts: {} });
    fileCommentStore.setState({ fields: {} });
    fileLabel = 'src/a.ts';
    scopeKey = null;
    lines = ['a1', 'a2', 'a3'];
    await act(async () => root.render(tree()));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  test('an edit of a comment already gone closes the editor', async () => {
    const error = spyOn(toast, 'error').mockImplementation(() => 'toast');
    try {
      const saved = await saveDraft('ses_parent');
      await act(async () => controller.startEdit(saved));
      await act(async () => {
        useInlineCommentDraftStore.getState().removeDraft({ directory, sessionKey: 'ses_parent' }, saved.id);
        expect(saveComment('edited')).toBe(true);
      });
      expect(error).not.toHaveBeenCalled();
      expect(controller.selection).toBeNull();
      expect(draftsAt('ses_parent')).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  test('keeps unfinished comments per scope and restores them on switch', async () => {
    await showScoped('file:a', 'src/a.ts', ['a1', 'a2', 'a3']);
    await act(async () => {
      controller.setSelection({ start: 2, end: 2 });
      controller.setCommentText('note A');
    });

    await showScoped('file:b', 'src/b.ts', ['b1', 'b2']);
    expect(controller.selection).toBeNull();
    expect(controller.commentText).toBe('');
    await act(async () => {
      controller.setSelection({ start: 1, end: 1 });
      controller.setCommentText('note B');
    });

    await showScoped('file:a', 'src/a.ts', ['a1', 'a2', 'a3']);
    expect(controller.selection).toEqual({ start: 2, end: 2 });
    expect(controller.commentText).toBe('note A');
    expect(draftsAt('ses_parent')).toEqual([]);

    await showScoped('file:b', 'src/b.ts', ['b1', 'b2']);
    expect(controller.selection).toEqual({ start: 1, end: 1 });
    expect(controller.commentText).toBe('note B');
    await act(async () => controller.cancel());

    await showScoped('file:a', 'src/a.ts', ['a1', 'a2', 'a3']);
    expect(controller.selection).toEqual({ start: 2, end: 2 });
    expect(controller.commentText).toBe('note A');
  });

  test('preserves an edit to a saved draft across scopes until it is saved', async () => {
    const savedDraft = await saveDraft('ses_parent');
    await showScoped('file:a', 'src/a.ts', ['a1', 'a2', 'a3']);
    await act(async () => {
      controller.startEdit(savedDraft);
      controller.setCommentText('edited');
    });

    await showScoped('file:b', 'src/b.ts', ['b1', 'b2']);
    expect(controller.editingDraftId).toBeNull();
    expect(controller.commentText).toBe('');
    expect(draftsAt('ses_parent')[0]?.text).toBe('original');

    await showScoped('file:a', 'src/a.ts', ['a1', 'a2', 'a3']);
    expect(controller.editingDraftId).toBe(savedDraft.id);
    expect(controller.commentText).toBe('edited');
    expect(controller.selection).toEqual({ start: 2, end: 2 });

    await act(async () => { expect(saveComment('edited')).toBe(true); });
    expect(draftsAt('ses_parent')[0]?.text).toBe('edited');
    expect(controller.selection).toBeNull();
    expect(controller.commentText).toBe('');
    expect(controller.editingDraftId).toBeNull();
  });

  test('an unsaved edit waits for its own chat and leaves room for a new comment in another', async () => {
    const saved = await saveDraft('ses_parent');
    await act(async () => {
      controller.startEdit(saved);
      controller.setCommentText('edited');
    });

    await openChat('ses_other');
    expect(controller.editingDraftId).toBeNull();
    expect(controller.selection).toBeNull();
    expect(controller.commentText).toBe('');
    expect(controller.hasUnfinished).toBe(true);
    await act(async () => {
      controller.setSelection({ start: 3, end: 3 });
      controller.setCommentText('new one');
    });
    await act(async () => { expect(saveComment('new one')).toBe(true); });
    expect(draftsAt('ses_other').map((draft) => draft.text)).toEqual(['new one']);

    await openChat('ses_parent');
    expect(controller.editingDraftId).toBe(saved.id);
    expect(controller.selection).toEqual({ start: 2, end: 2 });
    expect(controller.commentText).toBe('edited');
    await act(async () => { expect(saveComment('edited')).toBe(true); });
    expect(draftsAt('ses_parent').map((draft) => draft.text)).toEqual(['edited']);
    expect(controller.hasUnfinished).toBe(false);
  });

  test('a hidden edit ends only when its own chat loses the comment', async () => {
    const saved = await saveDraft('ses_parent');
    await saveDraft('ses_other');
    await act(async () => {
      controller.startEdit(saved);
      controller.setCommentText('edited');
    });
    await openChat('ses_other');
    await act(async () => useInlineCommentDraftStore.getState().clearDrafts({ directory, sessionKey: 'ses_other' }));
    expect(controller.hasUnfinished).toBe(true);
    await act(async () => useInlineCommentDraftStore.getState().removeDraft({ directory, sessionKey: 'ses_parent' }, saved.id));
    expect(controller.hasUnfinished).toBe(false);
    await openChat('ses_parent');
    expect(controller.commentText).toBe('');
  });

  test('an open edit comes back with its text when a send of its comment fails', async () => {
    const target = { directory, sessionKey: 'ses_parent' };
    const saved = await saveDraft('ses_parent');
    await act(async () => {
      controller.startEdit(saved);
      controller.setCommentText('edited');
    });

    let sent: ReturnType<typeof draftsAt> = [];
    await act(async () => { sent = useInlineCommentDraftStore.getState().consumeDrafts(target); });
    expect(controller.selection).toBeNull();
    expect(controller.commentText).toBe('');

    await act(async () => useInlineCommentDraftStore.getState().restoreDrafts(target, sent));
    expect(controller.editingDraftId).toBe(saved.id);
    expect(controller.selection).toEqual({ start: 2, end: 2 });
    expect(controller.commentText).toBe('edited');
  });
});
