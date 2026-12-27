import { startCountingRenders, stopCountingRenders } from '@/test/componentRenders';
import React, { act } from 'react';
import { afterEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost' });
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
  Element: dom.Element, HTMLElement: dom.HTMLElement, HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement, HTMLButtonElement: dom.HTMLButtonElement, Node: dom.Node,
  Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent, MouseEvent: dom.MouseEvent,
  MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom), requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ChangesPanel } = await import('./ChangesPanel');
const { CommitSection } = await import('./CommitSection');
const { readCommitDraft, resetCommitDraftsForTests, setCommitDraftMessage } = await import('./commitDraftStore');

afterEach(() => {
  stopCountingRenders();
  resetCommitDraftsForTests();
});

test('typing a commit message renders only the commit box and neither the panel nor its changed-file rows', async () => {
  const directory = '/project-commit-typing';
  const files = Array.from({ length: 12 }, (_, index) => ({
    path: `src/area-${index % 3}/file-${index}.ts`,
    index: index % 4 === 0 ? 'M' : ' ',
    working_dir: index % 4 === 0 ? ' ' : 'M',
  }));
  const reverting = new Set<string>();

  function WorkingChangesHarness() {
    const onCommitMessageChange = React.useCallback((value: string) => {
      setCommitDraftMessage(directory, value);
    }, []);
    return (
      <div>
        <ChangesPanel
          groups={[
            {
              id: 'staged',
              title: 'Staged',
              entries: files.filter((file) => file.index === 'M'),
              statsScope: 'staged',
              actionSymbol: '-',
              actionAllLabel: 'Unstage all',
              getActionLabel: (path) => `Unstage ${path}`,
              onActionFile: () => undefined,
              onActionAll: () => undefined,
              onViewDiff: () => undefined,
              onRevertFile: () => undefined,
            },
            {
              id: 'unstaged',
              title: 'Changed',
              entries: files.filter((file) => file.working_dir === 'M'),
              statsScope: 'working',
              actionSymbol: '+',
              actionAllLabel: 'Stage all',
              getActionLabel: (path) => `Stage ${path}`,
              onActionFile: () => undefined,
              onActionAll: () => undefined,
              onViewDiff: () => undefined,
              onRevertFile: () => undefined,
            },
          ]}
          diffStats={undefined}
          revertingPaths={reverting}
        />
        <CommitSection
          directory={directory}
          stagedCount={3}
          onCommitMessageChange={onCommitMessageChange}
          onInsertHighlights={() => undefined}
          onGenerateMessage={() => undefined}
          isGeneratingMessage={false}
          onCommit={() => undefined}
          onCommitAndPush={() => undefined}
          commitAction={null}
          gitmojiEnabled={false}
          onOpenGitmojiPicker={() => undefined}
        />
      </div>
    );
  }

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  try {
    startCountingRenders();
    await act(async () => {
      root.render(<I18nProvider><WorkingChangesHarness /></I18nProvider>);
    });
    const mounted = stopCountingRenders();
    expect(['WorkingChangesHarness', 'ChangesPanel', 'ChangeRow', 'CommitSection'].filter((name) => !mounted.has(name))).toEqual([]);

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(dom.HTMLTextAreaElement.prototype, 'value')?.set;

    const message = 'fix: typo';
    startCountingRenders();
    for (let length = 1; length <= message.length; length += 1) {
      await act(async () => {
        setValue?.call(textarea, message.slice(0, length));
        textarea?.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    const renders = stopCountingRenders();

    expect(readCommitDraft(directory).commitMessage).toBe(message);
    expect(renders.get('CommitSection') ?? 0).toBeGreaterThan(0);
    expect([
      ['WorkingChangesHarness', renders.get('WorkingChangesHarness') ?? 0],
      ['ChangesPanel', renders.get('ChangesPanel') ?? 0],
      ['ChangeRow', renders.get('ChangeRow') ?? 0],
    ]).toEqual([
      ['WorkingChangesHarness', 0],
      ['ChangesPanel', 0],
      ['ChangeRow', 0],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
