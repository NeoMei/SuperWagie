import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import { I18nProvider } from '@/lib/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useUIStore } from '@/stores/useUIStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { Session } from '@/lib/opencode/model';
import type { WorktreeMetadata } from '@/types/worktree';
import { UnreadSessionList } from '../list/UnreadSessionList';
import { SidebarHeader } from './SidebarHeader';

const baseProps = {
  hideDirectoryControls: false,
  showProjectDisplayControls: true,
  showSectionControls: true,
  handleOpenDirectoryDialog: () => undefined,
  showSourceBoard: true,
  headerActionIconClass: 'h-4.5 w-4.5',
  headerActionButtonClass: 'inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md leading-none text-foreground hover:bg-interactive-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed',
  isSessionSearchOpen: false,
  openSessionSearch: () => undefined,
  closeSessionSearch: () => undefined,
  sessionSearchInputRef: React.createRef<HTMLInputElement | null>(),
  sessionSearchQuery: '',
  setSessionSearchQuery: () => undefined,
  hasSessionSearchQuery: false,
  searchMatchCount: 0,
  collapseAll: () => undefined,
  expandAll: () => undefined,
};

function StatefulHeader({
  initialQuery = '',
  ...props
}: Omit<React.ComponentProps<typeof SidebarHeader>, 'sessionSearchQuery' | 'setSessionSearchQuery' | 'hasSessionSearchQuery'> & { initialQuery?: string }) {
  const [query, setQuery] = React.useState(initialQuery);
  return (
    <SidebarHeader
      {...props}
      sessionSearchQuery={query}
      setSessionSearchQuery={setQuery}
      hasSessionSearchQuery={query.trim().toLowerCase().length > 0}
    />
  );
}

let browser: Window;
let root: Root;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  browser = new Window({ url: 'http://localhost' });
  for (const [key, value] of Object.entries({
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    Element: browser.Element,
    HTMLElement: browser.HTMLElement,
    InputEvent: browser.InputEvent,
    KeyboardEvent: browser.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true });
  }
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await browser.happyDOM.close();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe('SidebarHeader', () => {
  test('compact variant renders a persistent search input and no directory controls', async () => {
    await act(async () => root.render(
      <I18nProvider>
        <TooltipProvider>
          <StatefulHeader {...baseProps} hideDirectoryControls />
        </TooltipProvider>
      </I18nProvider>,
    ));

    const inputs = document.querySelectorAll('input');
    expect(inputs.length).toBe(1);
    expect(inputs[0]?.getAttribute('placeholder')).toBe('Search sessions...');

    expect(document.querySelector('[aria-label="Search sessions"]')).toBeNull();
    expect(document.querySelector('[aria-label="Add project"]')).toBeNull();
    expect(document.querySelector('[aria-label="Display mode"]')).toBeNull();
    expect(document.querySelector('[aria-label="Toolbar"]')).toBeNull();
  });

  test('compact variant clears the search query with the clear button', async () => {
    await act(async () => root.render(
      <I18nProvider>
        <TooltipProvider>
          <StatefulHeader {...baseProps} hideDirectoryControls initialQuery="draft" />
        </TooltipProvider>
      </I18nProvider>,
    ));

    const input = document.querySelector('input')!;
    expect(input.value).toBe('draft');

    const clearButton = document.querySelector<HTMLButtonElement>('[aria-label="Clear search"]');
    expect(clearButton).not.toBeNull();
    await act(async () => clearButton!.click());
    expect(input.value).toBe('');
  });

  test('compact variant applies the query on Enter, not on every keystroke', async () => {
    const submitted: string[] = [];
    await act(async () => root.render(
      <I18nProvider>
        <TooltipProvider>
          <SidebarHeader {...baseProps} hideDirectoryControls setSessionSearchQuery={(value) => submitted.push(value)} />
        </TooltipProvider>
      </I18nProvider>,
    ));

    const input = document.querySelector('input')!;
    const setValue = Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'abc');
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    expect(submitted).toEqual([]);

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(submitted).toEqual(['abc']);
  });

  test('full variant renders directory controls and hides the search input until opened', async () => {
    await act(async () => root.render(
      <I18nProvider>
        <TooltipProvider>
          <SidebarHeader {...baseProps} />
        </TooltipProvider>
      </I18nProvider>,
    ));

    expect(document.querySelector('input')).toBeNull();
    expect(document.querySelector('[aria-label="Search sessions"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Add project"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Display mode"]')).not.toBeNull();
  });

  test('a page button opens its page, shows it pressed, and closes it on the next click', async () => {
    const initial = useUIStore.getState();
    try {
      useUIStore.getState().setOverviewFeatureAvailable(true);
      await act(async () => root.render(
        <I18nProvider>
          <TooltipProvider>
            <SidebarHeader {...baseProps} />
          </TooltipProvider>
        </I18nProvider>,
      ));
      const button = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
      for (const [label, isOpen] of [
        ['Archive', () => useUIStore.getState().isArchivePageOpen],
        ['Scheduled tasks', () => useUIStore.getState().isScheduledTasksDialogOpen],
        ['Issues and PRs', () => useUIStore.getState().isSourceBoardOpen],
        ['Overview', () => useUIStore.getState().isOverviewOpen],
      ] as const) {
        expect(button(label).getAttribute('aria-pressed')).toBe('false');
        await act(async () => button(label).click());
        expect(isOpen()).toBe(true);
        expect(button(label).getAttribute('aria-pressed')).toBe('true');
        await act(async () => button(label).click());
        expect(isOpen()).toBe(false);
        expect(button(label).getAttribute('aria-pressed')).toBe('false');
      }
    } finally {
      useUIStore.setState(initial);
    }
  });

  test('the bell lists only openable unread roots, shows status labels, and closes when empty', async () => {
    const global = useGlobalSessionsStore.getState();
    const ui = useSessionUIStore.getState();
    const restored = useUIStore.getState();
    const projectsState = useProjectsStore.getState();
    const selected: Array<[string | null, string | null | undefined]> = [];
    let closedCount = 0;
    const now = Date.now();
    const session = (id: string, extra: Partial<Session> = {}): Session => ({
      id, projectID: 'project', directory: '/worktrees/feature', title: id, cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: now, updated: now, idle: now }, ...extra,
    });
    const failed = session('Needs attention', { outcome: 'failed' });
    const recent = session('Worktree update', { metadata: { openchamber: { assist: {
      forMessageID: 'msg1', recap: 'Reviewed the layout', generatedAt: now,
    } } } });
    const ghost = session('Deleted scratch', { directory: '/tmp/deleted-eval' });
    const noDir = session('Missing dir', { directory: undefined });
    const projects = [{ id: 'p', path: '/project', label: 'My Project' }];
    const owners = new Map([
      [recent.id, { projectId: 'p', projectRoot: '/project', kind: 'worktree' as const, scopeDirectory: recent.directory! }],
      [failed.id, { projectId: 'p', projectRoot: '/project', kind: 'worktree' as const, scopeDirectory: failed.directory! }],
    ]);
    const worktrees = new Map<string, WorktreeMetadata[]>([
      ['/project', [{ name: 'feature', label: 'feature', path: '/worktrees/feature', projectDirectory: '/project', branch: 'feature' }]],
    ]);
    const Page = () => {
      const [open, setOpen] = React.useState(false);
      return <I18nProvider><TooltipProvider>
        <SidebarHeader {...baseProps} unreadView={{ open, toggle: () => setOpen(!open) }} />
        {open && <UnreadSessionList projects={projects} owners={owners} onClose={() => { closedCount += 1; setOpen(false); }} />}
      </TooltipProvider></I18nProvider>;
    };
    try {
      useProjectsStore.setState({ projects });
      useSessionUIStore.setState({
        setCurrentSession: (id, directory) => selected.push([id, directory]),
        availableWorktreesByProject: worktrees,
      });
      global.applySnapshot([recent, failed, ghost, noDir, session('Child', { parentID: recent.id }), session('Seen', { time: { created: now, updated: now, idle: now, viewed: now } })], [], 'ready');
      useUIStore.setState({ sessionRecapEnabled: true });
      await act(async () => root.render(<Page />));
      const bell = document.querySelector<HTMLButtonElement>('button[aria-label="Unread sessions (2)"]')!;
      expect(bell.getAttribute('aria-pressed')).toBe('false');
      expect(bell.nextElementSibling?.getAttribute('aria-label')).toBe('Search sessions');
      await act(async () => bell.click());
      const list = document.querySelector<HTMLElement>('section[aria-label="Unread sessions"]')!;
      expect(bell.getAttribute('aria-pressed')).toBe('true');
      expect(selected).toEqual([]);
      expect([...list.querySelectorAll('h3')].map((el) => el.textContent)).toEqual(['Priority', 'Today']);
      const buttons = list.querySelectorAll('button');
      expect(buttons).toHaveLength(3); // Mark all read + 2 unread rows
      expect(buttons[0].textContent).toBe('Mark all read');
      expect(list.textContent).toContain('My Project');
      expect(list.textContent).toContain('Failed');
      expect(list.textContent).toContain('Replied');
      expect(list.textContent).toContain('Reviewed the layout');
      expect(list.textContent).not.toContain('Deleted scratch');
      expect(list.textContent).not.toContain('Missing dir');
      await act(async () => buttons[2].click());
      expect(selected).toEqual([[recent.id, recent.directory]]);
      expect(closedCount).toBe(0);
      await act(async () => global.applySnapshot([failed], [], 'ready'));
      await act(async () => list.querySelectorAll('button')[1].click());
      expect(selected).toEqual([[recent.id, recent.directory], [failed.id, failed.directory]]);
      expect(closedCount).toBe(1);
      expect(document.querySelector('section[aria-label="Unread sessions"]')).toBeNull();
      await act(async () => global.applySnapshot([], [], 'ready'));
      expect(bell.isConnected).toBe(true);
      expect(bell.getAttribute('aria-pressed')).toBe('false');
      expect(bell.textContent).toBe('');
      await act(async () => bell.click());
      expect(bell.getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelector('section[aria-label="Unread sessions"]')?.textContent).toContain('No unread sessions');
    } finally {
      await act(async () => {
        useProjectsStore.setState(projectsState);
        useGlobalSessionsStore.setState(global);
        useSessionUIStore.setState(ui);
        useUIStore.setState(restored);
      });
    }
  });

  test('the toolbar shows named tools when expanded and keeps the open page when collapsed', async () => {
    const initial = useUIStore.getState();
    try {
      useUIStore.getState().setArchivePageOpen(false);
      await act(async () => root.render(
        <I18nProvider>
          <TooltipProvider>
            <SidebarHeader {...baseProps} />
          </TooltipProvider>
        </I18nProvider>,
      ));

      const disclosure = document.querySelector<HTMLButtonElement>('button[aria-label="Toolbar"]')!;
      const tools = () => document.getElementById(disclosure.getAttribute('aria-controls') ?? '');
      const archive = () => document.querySelector<HTMLButtonElement>('button[aria-label="Archive"]')!;
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      expect(archive().textContent).toBe('');

      await act(async () => disclosure.click());
      expect(disclosure.getAttribute('aria-expanded')).toBe('true');
      expect(disclosure.textContent).toBe('Toolbar');
      expect(tools()?.contains(archive())).toBe(true);
      expect(archive().textContent).toBe('Archive');
      expect(tools()?.querySelector('button[aria-label="Search sessions"]')).toBeNull();

      await act(async () => archive().click());
      expect(useUIStore.getState().isArchivePageOpen).toBe(true);
      expect(archive().getAttribute('aria-pressed')).toBe('true');

      await act(async () => disclosure.click());
      expect(disclosure.getAttribute('aria-expanded')).toBe('false');
      expect(archive().textContent).toBe('');
      expect(archive().getAttribute('aria-pressed')).toBe('true');
    } finally {
      await act(async () => useUIStore.setState(initial));
    }
  });

  test('without the overview feature there is no overview button', async () => {
    const initial = useUIStore.getState();
    try {
      useUIStore.getState().setOverviewFeatureAvailable(false);
      await act(async () => root.render(
        <I18nProvider>
          <TooltipProvider>
            <SidebarHeader {...baseProps} />
          </TooltipProvider>
        </I18nProvider>,
      ));
      expect(document.querySelector('[aria-label="Overview"]')).toBeNull();
      expect(document.querySelector('[aria-label="Issues and PRs"]')).not.toBeNull();
      useUIStore.getState().setOverviewOpen(true);
      expect(useUIStore.getState().isOverviewOpen).toBe(false);
    } finally {
      useUIStore.setState(initial);
    }
  });

  test('the search button opens the field and, once open, closes it', async () => {
    let opened = 0;
    let closed = 0;
    const render = (isSessionSearchOpen: boolean) => act(async () => root.render(
      <I18nProvider>
        <TooltipProvider>
          <SidebarHeader {...baseProps} isSessionSearchOpen={isSessionSearchOpen} openSessionSearch={() => { opened += 1; }} closeSessionSearch={() => { closed += 1; }} />
        </TooltipProvider>
      </I18nProvider>,
    ));
    const button = () => document.querySelector<HTMLButtonElement>('[aria-label="Search sessions"]')!;
    await render(false);
    await act(async () => button().click());
    expect([opened, closed]).toEqual([1, 0]);
    await render(true);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    await act(async () => button().click());
    expect([opened, closed]).toEqual([1, 1]);
  });
});
