import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { xuangeneTaskMenuEntries, type XgSidebarTask } from './xuangeneSidebarModel';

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

const copies: string[] = [];
const toasts: { kind: 'success' | 'error'; text: string }[] = [];
let clipboardOk = true;

mock.module('@/lib/clipboard', () => ({
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return clipboardOk
      ? { ok: true as const, method: 'clipboard' as const }
      : { ok: false as const, error: 'denied' };
  },
}));

mock.module('@/components/ui', () => ({
  toast: {
    success: (text: string) => { toasts.push({ kind: 'success', text }); },
    error: (text: string) => { toasts.push({ kind: 'error', text }); },
  },
}));

const openPanelCalls: Array<string | null> = [];
let openPanelReturn: string | null = '/repo';
const platformUrlCalls: string[] = [];
let platformUrlHandled = true;
const externalLinkOpens: string[] = [];
let externalLinkOpensOk = true;
mock.module('@/lib/guests/xuangene/openPanel', () => ({
  openXuangenePanel: (directory: string | null) => {
    openPanelCalls.push(directory);
    return openPanelReturn;
  },
}));
mock.module('@/lib/guests/xuangene/workspaceStore', () => ({
  openXuangenePlatformUrl: async (url: string) => {
    platformUrlCalls.push(url);
    return platformUrlHandled;
  },
}));
mock.module('@/lib/url', () => ({
  openExternalUrl: async (url: string) => {
    externalLinkOpens.push(url);
    return externalLinkOpensOk;
  },
}));

// The row tail reads live session state, and the counter runs its own ticker:
// the tests decide the activity and record what the counter was handed.
let turnActivity: 'running' | 'workflow' | 'subagent' | 'shell' | null = null;
mock.module('@/sync/global-session-status', () => ({
  useSessionTurnActivity: () => turnActivity,
}));
let turnStartedAt: number | undefined;
mock.module('@/sync/session-activity-timing', () => ({
  useSessionActivityStartedAt: () => turnStartedAt,
}));

const durationRunning: boolean[] = [];
mock.module('@/components/session/SessionActivityDuration', () => ({
  SessionActivityDuration: (props: { running: boolean }) => {
    durationRunning.push(props.running);
    return React.createElement('span', { 'data-testid': 'session-duration' });
  },
}));

let currentSessionId: string | null = null;
mock.module('@/sync/session-ui-store', () => ({
  useSessionUIStore: <T,>(selector: (state: { currentSessionId: string | null }) => T): T => selector({ currentSessionId }),
}));

const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { XuangeneFolderRow, XuangeneHeaderRow, XuangeneTaskRow } = await import('./XuangeneRows');

const task = (overrides: Partial<XgSidebarTask> = {}): XgSidebarTask => ({
  taskId: 'task-1',
  issueId: null,
  workspaceId: null,
  workspaceName: null,
  title: '修一下登录页',
  issueNumber: null,
  sessionId: 'ses_1',
  directory: '/repo',
  time: null,
  createdAt: null,
  status: null,
  attempt: null,
  projectId: null,
  projectTitle: null,
  runUrl: null,
  bucket: 'running',
  ...overrides,
});

describe('xuangeneTaskMenuEntries', () => {
  test('a task without a session keeps open disabled and offers no session copy', () => {
    expect(xuangeneTaskMenuEntries(task({ sessionId: null }))).toEqual([
      { id: 'open', disabled: true },
      { id: 'open-folder', disabled: false },
      { id: 'copy-task', disabled: false },
    ]);
  });

  test('a task with a session can open it and copy its id', () => {
    expect(xuangeneTaskMenuEntries(task())).toEqual([
      { id: 'open', disabled: false },
      { id: 'open-folder', disabled: false },
      { id: 'copy-session', disabled: false },
      { id: 'copy-task', disabled: false },
    ]);
  });

  test('a task without a directory offers no open-folder entry', () => {
    expect(xuangeneTaskMenuEntries(task({ directory: null }))).toEqual([
      { id: 'open', disabled: false },
      { id: 'copy-session', disabled: false },
      { id: 'copy-task', disabled: false },
    ]);
  });

  test('a task with neither a session nor a directory only offers the task copy', () => {
    expect(xuangeneTaskMenuEntries(task({ sessionId: null, directory: null }))).toEqual([
      { id: 'open', disabled: true },
      { id: 'copy-task', disabled: false },
    ]);
  });

  test('only a finished task offers delete', () => {
    expect(xuangeneTaskMenuEntries(task({ bucket: 'completed' })).map((entry) => entry.id)).toContain('delete');
    expect(xuangeneTaskMenuEntries(task()).map((entry) => entry.id)).not.toContain('delete');
    expect(xuangeneTaskMenuEntries(task({ sessionId: null })).map((entry) => entry.id)).not.toContain('delete');
  });
});

describe('XuangeneRows', () => {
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
    copies.length = 0;
    toasts.length = 0;
    durationRunning.length = 0;
    turnActivity = null;
    turnStartedAt = undefined;
    currentSessionId = null;
    clipboardOk = true;
    openPanelCalls.length = 0;
    openPanelReturn = '/repo';
    platformUrlCalls.length = 0;
    platformUrlHandled = true;
    externalLinkOpens.length = 0;
    externalLinkOpensOk = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    windowInstance.close();
  });

  afterAll(() => bootstrapWindow.close());

  const render = async (node: React.ReactNode) => {
    await act(async () => root.render(<I18nProvider>{node}</I18nProvider>));
  };

  const openMenu = async (row: Element) => {
    await act(async () => {
      // Base UI only reads the pointer coordinates to anchor the menu. The
      // global MouseEvent is happy-dom's, assigned in the setups above.
      row.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        buttons: 2,
        clientX: 12,
        clientY: 12,
      }));
    });
    const menu = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
    if (!menu) throw new Error('expected the row menu to open');
    return menu;
  };

  test('the header shows the pending badge only while tasks are waiting', async () => {
    await render(<XuangeneHeaderRow pending={2} collapsed={false} onToggle={() => {}} onOpenWorkbench={() => {}} />);
    const badge = host.querySelector<HTMLElement>('[data-xuangene-pending]');
    expect(badge?.textContent).toBe('2');
    expect(badge?.tagName).toBe('BUTTON');
    expect(badge?.getAttribute('aria-label')).toBe('2 items waiting (tasks / project group invites) · Open the workbench');

    await render(<XuangeneHeaderRow pending={0} collapsed={false} onToggle={() => {}} onOpenWorkbench={() => {}} />);
    expect(host.querySelector('[data-xuangene-pending]')).toBe(null);

    // Folding the section away must not hide the only reminder.
    await render(<XuangeneHeaderRow pending={2} collapsed onToggle={() => {}} onOpenWorkbench={() => {}} />);
    expect(host.querySelector<HTMLElement>('[data-xuangene-pending]')?.textContent).toBe('2');
  });

  test('the pending badge stops at 99+', async () => {
    await render(<XuangeneHeaderRow pending={120} collapsed={false} onToggle={() => {}} onOpenWorkbench={() => {}} />);
    expect(host.querySelector<HTMLElement>('[data-xuangene-pending]')?.textContent).toBe('99+');
  });

  test('the badge opens the workbench and leaves the section alone', async () => {
    let toggles = 0;
    let opened = 0;
    await render(<XuangeneHeaderRow
      pending={2}
      collapsed={false}
      onToggle={() => { toggles += 1; }}
      onOpenWorkbench={() => { opened += 1; }}
    />);
    const badge = host.querySelector<HTMLElement>('[data-xuangene-pending]');
    const label = '2 items waiting (tasks / project group invites) · Open the workbench';
    expect(badge?.getAttribute('title')).toBe(label);
    await act(async () => badge!.click());
    expect(opened).toBe(1);
    expect(toggles).toBe(0);
  });

  test('the badge opens the workbench while the section is collapsed', async () => {
    let opened = 0;
    await render(<XuangeneHeaderRow
      pending={2}
      collapsed
      onToggle={() => {}}
      onOpenWorkbench={() => { opened += 1; }}
    />);
    const badge = host.querySelector<HTMLElement>('[data-xuangene-pending]');
    expect(badge).not.toBe(null);
    expect(badge?.getAttribute('aria-expanded')).toBe(null);
    await act(async () => badge!.click());
    expect(opened).toBe(1);
  });

  test('clicking the title still only toggles', async () => {
    let toggles = 0;
    let opened = 0;
    await render(<XuangeneHeaderRow
      pending={2}
      collapsed={false}
      onToggle={() => { toggles += 1; }}
      onOpenWorkbench={() => { opened += 1; }}
    />);
    const toggle = host.querySelector<HTMLElement>('button[aria-expanded]');
    await act(async () => toggle!.click());
    expect(toggles).toBe(1);
    expect(opened).toBe(0);
  });

  test('the badge grows its click target without growing the number', async () => {
    await render(<XuangeneHeaderRow pending={2} collapsed={false} onToggle={() => {}} onOpenWorkbench={() => {}} />);
    const badge = host.querySelector<HTMLElement>('[data-xuangene-pending]');
    expect(badge?.className).toContain('h-6');
    expect(badge?.className).toContain('before:-inset-x-3');
    expect(badge?.className).toContain('cursor-pointer');
    expect(badge?.className).toContain('focus-visible:ring-2');
    // The number itself keeps its 14px pill.
    expect(badge?.firstElementChild?.className).toContain('h-3.5');
  });

  test('a running session row shows the activity indicator and the live duration', async () => {
    turnStartedAt = Date.now() - 30_000;
    for (const activity of ['running', 'workflow', 'subagent', 'shell'] as const) {
      turnActivity = activity;
      durationRunning.length = 0;
      await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
      const indicator = host.querySelector('[data-session-activity-indicator]');
      expect(indicator?.getAttribute('data-session-activity-indicator')).toBe(activity);
      expect(host.querySelector('[data-testid="session-duration"]')).not.toBe(null);
      expect(durationRunning).toEqual([true]);
    }
  });

  test('a running row without a start time falls back to the task time, without a duplicate', async () => {
    const threeMinutesAgo = new Date(Date.now() - 3 * 60_000).toISOString();
    turnActivity = 'running';
    await render(<XuangeneTaskRow
      task={task({ time: threeMinutesAgo })}
      clickable
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.querySelector('[data-session-activity-indicator]')?.getAttribute('data-session-activity-indicator')).toBe('running');
    expect(host.querySelector('[data-testid="session-duration"]')).toBe(null);
    const meta = host.querySelector('.text-muted-foreground');
    expect(meta?.textContent).toBe('3m ago');
    expect(host.textContent?.split('3m ago').length).toBe(2);
  });

  test('a running row with a start time shows the live duration instead of the meta fallback', async () => {
    const threeMinutesAgo = new Date(Date.now() - 3 * 60_000).toISOString();
    turnActivity = 'running';
    turnStartedAt = Date.now() - 30_000;
    await render(<XuangeneTaskRow
      task={task({ time: threeMinutesAgo })}
      clickable
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.querySelector('[data-testid="session-duration"]')).not.toBe(null);
    expect(host.textContent).not.toContain('3m ago');
  });

  test('an idle session row shows neither a duration nor a claiming label', async () => {
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    expect(host.querySelector('[data-session-activity-indicator]')).toBe(null);
    expect(host.querySelector('[data-testid="session-duration"]')).toBe(null);
    expect(host.textContent).not.toContain('Picking up');
  });

  test('a claimed task without a session says it is being picked up', async () => {
    await render(<XuangeneTaskRow
      task={task({ sessionId: null })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).toContain('Picking up');
  });

  test('a finished row wrapping up its turn still shows its time and never the live counter', async () => {
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const completedAt = Date.parse(minuteAgo);
    turnActivity = 'running';
    turnStartedAt = completedAt - 30_000;
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed', time: minuteAgo })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).toContain('1m ago');
    expect(host.querySelector('[data-testid="session-duration"]')).toBe(null);

    // A start within the clock tolerance is still treated as the wrap-up.
    turnStartedAt = completedAt + 4_000;
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed', time: minuteAgo })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).toContain('1m ago');
    expect(host.querySelector('[data-testid="session-duration"]')).toBe(null);

    turnStartedAt = completedAt - 30_000;
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed', time: minuteAgo, status: 'stopped' })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).toContain('Stopped · 1m ago');
  });

  test('a finished row whose session got a new turn after completion shows the live counter', async () => {
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const completedAt = Date.parse(minuteAgo);
    turnActivity = 'running';
    turnStartedAt = completedAt + 15_000;
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed', time: minuteAgo })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).not.toContain('1m ago');
    expect(host.querySelector('[data-session-activity-indicator]')?.getAttribute('data-session-activity-indicator')).toBe('running');
    expect(host.querySelector('[data-testid="session-duration"]')).not.toBe(null);
    expect(durationRunning).toEqual([true]);
    // The completion time stays available on hover.
    expect(host.querySelector('[title="1m ago"]')).not.toBe(null);
  });

  test('a finished row whose session is idle only shows its time, even with a later start', async () => {
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    turnStartedAt = Date.parse(minuteAgo) + 15_000;
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed', time: minuteAgo })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    expect(host.textContent).toContain('1m ago');
    expect(host.querySelector('[data-session-activity-indicator]')).toBe(null);
    expect(host.querySelector('[data-testid="session-duration"]')).toBe(null);
  });

  test('a clickable task row offers open, both copies and the workbench', async () => {
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);

    expect(menu.textContent).toContain('Open session');
    expect(menu.textContent).toContain('Copy session ID');
    expect(menu.textContent).toContain('Copy task ID');
    expect(menu.textContent).toContain('Open in the Xuangene workbench');
    const labels = menu.textContent?.toLowerCase() ?? '';
    expect(labels).not.toContain('rename');
    expect(labels).not.toContain('archive');
    expect(labels).not.toContain('delete');
  });

  test('the workspace suffix renders only when the row carries one', async () => {
    await render(<XuangeneTaskRow task={task()} clickable workspaceLabel="inceribali" onOpen={() => {}} onOpenPanel={() => {}} />);
    expect(host.textContent).toContain('inceribali');

    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    expect(host.textContent).not.toContain('inceribali');
  });

  test('the menu offers the run link only when the task carries one', async () => {
    await render(<XuangeneTaskRow
      task={task({ runUrl: 'https://kf.example/wf/1?tab=runs&run=2' })}
      clickable
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);

    expect(menu.textContent).toContain('View this run in Xuangene');
  });

  test('a task without a run link shows no entry', async () => {
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);

    expect(menu.textContent).not.toContain('View this run in Xuangene');
  });

  test('the run link opens the workbench panel first and falls back to the browser only when needed', async () => {
    const runUrl = 'https://kf.example/wf/1?tab=runs&run=2';
    const focusedRunUrl = 'https://kf.example/wf/1?tab=runs&run=2&focus=flow';
    await render(<XuangeneTaskRow
      task={task({ runUrl })}
      clickable
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    const clickRun = async () => {
      const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);
      const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((entry) => entry.textContent === 'View this run in Xuangene')!;
      await act(async () => {
        item.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };

    await clickRun();
    expect(openPanelCalls).toEqual(['/repo']);
    expect(platformUrlCalls).toEqual([focusedRunUrl]);
    expect(externalLinkOpens).toEqual([]);

    openPanelReturn = null;
    await clickRun();
    expect(openPanelCalls).toEqual(['/repo', '/repo']);
    expect(platformUrlCalls).toEqual([focusedRunUrl]);
    expect(externalLinkOpens).toEqual([focusedRunUrl]);

    openPanelReturn = '/repo';
    platformUrlHandled = false;
    await clickRun();
    expect(platformUrlCalls).toEqual([focusedRunUrl, focusedRunUrl]);
    expect(externalLinkOpens).toEqual([focusedRunUrl, focusedRunUrl]);
  });

  test('the menu opens the task folder when a handler is supplied', async () => {
    const opened: string[] = [];
    await render(<XuangeneTaskRow
      task={task()}
      clickable
      onOpen={() => {}}
      onOpenFolder={() => opened.push('folder')}
      onOpenPanel={() => {}}
    />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);

    const revealLabels = ['Reveal in Finder', 'Open in File Explorer', 'Open in File Manager'];
    const openFolder = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => revealLabels.includes(item.textContent ?? ''));
    if (!openFolder) throw new Error('expected the open-folder entry');
    await act(async () => { openFolder.click(); });
    expect(opened).toEqual(['folder']);
  });

  test('the menu deletes a finished task through onDelete', async () => {
    const calls: string[] = [];
    await render(<XuangeneTaskRow
      task={task({ bucket: 'completed' })}
      clickable
      onOpen={() => {}}
      onDelete={() => calls.push('delete')}
      onOpenPanel={() => {}}
    />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);

    const del = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === 'Delete');
    if (!del) throw new Error('expected the delete entry');
    await act(async () => { del.click(); });
    expect(calls).toEqual(['delete']);
  });

  test('a task row is selected from currentSessionId with the normal row selection style', async () => {
    currentSessionId = 'ses_1';
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    const button = host.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(button.className).toContain('bg-interactive-selection/70');
    expect(button.className).toContain('text-interactive-selection-foreground');
    expect(button.className).not.toContain('hover:bg-interactive-hover/60');
    expect(button.firstElementChild?.className ?? '').toContain('text-interactive-selection-foreground');

    currentSessionId = 'ses_other';
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    const other = host.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    expect(other.getAttribute('aria-current')).toBe(null);
    expect(other.className).not.toContain('bg-interactive-selection/70');
    expect(other.className).toContain('hover:bg-interactive-hover/60');
  });

  test('clicking a task row opens it while selection keeps coming from currentSessionId', async () => {
    const opened: string[] = [];
    currentSessionId = null;
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => opened.push('open')} onOpenPanel={() => {}} />);
    const button = host.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    await act(async () => { button.click(); });
    expect(opened).toEqual(['open']);
    expect(host.querySelector<HTMLElement>('[title="修一下登录页"]')!.getAttribute('aria-current')).toBe(null);

    currentSessionId = 'ses_1';
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => opened.push('open')} onOpenPanel={() => {}} />);
    expect(host.querySelector<HTMLElement>('[title="修一下登录页"]')!.getAttribute('aria-current')).toBe('page');
  });

  test('a selected revealed row keeps the warning highlight', async () => {
    currentSessionId = 'ses_1';
    await render(<XuangeneTaskRow task={task()} clickable highlighted onOpen={() => {}} onOpenPanel={() => {}} />);
    const wrapper = host.querySelector<HTMLElement>('[data-xuangene-highlight="true"]')!;
    expect(wrapper.className).toContain('var(--status-warning)');
    const button = wrapper.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    expect(button.getAttribute('aria-current')).toBe('page');
    expect(button.className).toContain('bg-interactive-selection/70');
  });

  test('a row without a session is never selected even when no session is open', async () => {
    currentSessionId = null;
    await render(<XuangeneTaskRow task={task({ sessionId: null })} clickable={false} onOpen={() => {}} onOpenPanel={() => {}} />);
    const row = host.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    expect(row.getAttribute('aria-current')).toBe(null);
    expect(row.className).not.toContain('bg-interactive-selection/70');
  });

  test('a left click still opens the session, and a finished row ignores it', async () => {
    const opened: string[] = [];
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => opened.push('open')} onOpenPanel={() => {}} />);
    await act(async () => { host.querySelector<HTMLElement>('[title="修一下登录页"]')!.click(); });
    expect(opened).toEqual(['open']);

    await render(<XuangeneTaskRow
      task={task({ sessionId: null })}
      clickable={false}
      onOpen={() => opened.push('finished')}
      onOpenPanel={() => {}}
    />);
    await act(async () => { host.querySelector<HTMLElement>('[title="修一下登录页"]')!.click(); });
    expect(opened).toEqual(['open']);
  });

  test('a finished task without a session still opens a menu, minus the session copy', async () => {
    await render(<XuangeneTaskRow
      task={task({ sessionId: null, bucket: 'completed' })}
      clickable={false}
      onOpen={() => {}}
      onOpenPanel={() => {}}
    />);
    const row = host.querySelector<HTMLElement>('[title="修一下登录页"]')!;
    expect(row.tagName).toBe('DIV');
    const menu = await openMenu(row);

    const openItem = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Open session'))!;
    expect(openItem.getAttribute('aria-disabled')).toBe('true');
    expect(menu.textContent).not.toContain('Copy session ID');
    expect(menu.textContent).toContain('Copy task ID');
    expect(menu.textContent).toContain('Open in the Xuangene workbench');
  });

  test('copying the task id reports the result and never throws', async () => {
    await render(<XuangeneTaskRow task={task()} clickable onOpen={() => {}} onOpenPanel={() => {}} />);
    const menu = await openMenu(host.querySelector('[title="修一下登录页"]')!);
    const copyTask = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Copy task ID'))!;

    await act(async () => { copyTask.click(); });
    await act(async () => {});
    expect(copies).toEqual(['task-1']);
    expect(toasts).toEqual([{ kind: 'success', text: 'Task ID copied' }]);

    const sessionMenu = await openMenu(host.querySelector('[title="修一下登录页"]')!);
    const copySession = [...sessionMenu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Copy session ID'))!;
    await act(async () => { copySession.click(); });
    await act(async () => {});
    expect(copies).toEqual(['task-1', 'ses_1']);
    expect(toasts.at(-1)).toEqual({ kind: 'success', text: 'Session ID copied' });

    clipboardOk = false;
    const reopened = await openMenu(host.querySelector('[title="修一下登录页"]')!);
    const copyTaskAgain = [...reopened.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Copy task ID'))!;
    await act(async () => { copyTaskAgain.click(); });
    await act(async () => {});
    expect(toasts.at(-1)).toEqual({ kind: 'error', text: 'Could not copy the task ID' });
  });
});

describe('XuangeneFolderRow', () => {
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

  const render = async (node: React.ReactNode) => {
    await act(async () => root.render(<I18nProvider>{node}</I18nProvider>));
  };

  const openMenu = async (row: Element) => {
    await act(async () => {
      row.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        buttons: 2,
        clientX: 12,
        clientY: 12,
      }));
    });
    const menu = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
    if (!menu) throw new Error('expected the folder menu to open');
    return menu;
  };

  const revealLabels = ['Reveal in Finder', 'Open in File Explorer', 'Open in File Manager'];
  const menuItem = (menu: HTMLElement, label: string) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((item) => item.textContent === label);

  test('the folder shows its directory and the project it belongs to', async () => {
    await render(<XuangeneFolderRow directory="/repo" projectTitles={['ci项目']} collapsed={false} onToggle={() => {}} />);
    expect(host.textContent).toContain('repo');
    expect(host.textContent).toContain('ci项目');
  });

  test('several projects read as a count, an untitled one by name, and none as unattached', async () => {
    await render(<XuangeneFolderRow directory="/repo" projectTitles={['A', 'B']} collapsed={false} onToggle={() => {}} />);
    expect(host.textContent).toContain('2 projects');
    expect(host.querySelector('[title="A、B"]')).not.toBe(null);

    await render(<XuangeneFolderRow directory="/repo" projectTitles={[null]} collapsed={false} onToggle={() => {}} />);
    expect(host.textContent).toContain('No title project');

    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} />);
    expect(host.textContent).toContain('No project');
  });

  test('a folder without a directory says so', async () => {
    await render(<XuangeneFolderRow directory="" projectTitles={[]} collapsed={false} onToggle={() => {}} />);
    expect(host.textContent).toContain('No directory');
  });

  test('a folder still holding an unfinished task cannot be deleted', async () => {
    const calls: string[] = [];
    await render(<XuangeneFolderRow
      directory="/repo"
      projectTitles={[]}
      collapsed={false}
      onToggle={() => {}}
      deleteDisabled
      onDelete={() => calls.push('delete')}
    />);
    const menu = await openMenu(host.querySelector('[title="/repo"]')!);

    const del = menuItem(menu, 'Delete folder');
    if (!del) throw new Error('expected the disabled delete entry');
    expect(del.getAttribute('aria-disabled')).toBe('true');
    expect(del.getAttribute('title')).toBe('Delete folder (this folder still has unfinished tasks)');
    await act(async () => { del.click(); });
    expect(calls).toEqual([]);
  });

  test('the menu opens the folder only when a handler is supplied', async () => {
    const opened: string[] = [];
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} onOpenFolder={() => opened.push('folder')} />);
    const menu = await openMenu(host.querySelector('[title="/repo"]')!);

    const openFolder = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => revealLabels.includes(item.textContent ?? ''));
    if (!openFolder) throw new Error('expected the open-folder entry');
    await act(async () => { openFolder.click(); });
    expect(opened).toEqual(['folder']);

    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} />);
    const withoutHandler = await openMenu(host.querySelector('[title="/repo"]')!);
    expect([...withoutHandler.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .some((item) => revealLabels.includes(item.textContent ?? ''))).toBe(false);
  });

  test('a folder of finished tasks deletes through onDelete', async () => {
    const calls: string[] = [];
    await render(<XuangeneFolderRow
      directory="/repo"
      projectTitles={[]}
      collapsed={false}
      onToggle={() => {}}
      onDelete={() => calls.push('delete')}
    />);
    const menu = await openMenu(host.querySelector('[title="/repo"]')!);

    const del = menuItem(menu, 'Delete folder');
    if (!del) throw new Error('expected the delete entry');
    expect(del.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => { del.click(); });
    expect(calls).toEqual(['delete']);
  });

  const menuLabels = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .map((item) => item.textContent?.trim() ?? '');

  const folderCallbacks = () => {
    const calls: string[] = [];
    return {
      calls,
      props: {
        onNewLead: async () => { calls.push('new-lead'); },
        onNewSession: () => { calls.push('new-session'); },
        onManageWorktrees: () => { calls.push('worktrees'); },
        onManageSpaces: () => { calls.push('spaces'); },
        onOpenSourceBoard: () => { calls.push('source-board'); },
        onOpenFolder: () => { calls.push('open-folder'); },
        onRenameStart: () => { calls.push('edit'); },
        onArchiveAll: () => { calls.push('archive-all'); },
        onCloseProject: () => { calls.push('close-project'); },
        onDelete: () => { calls.push('delete'); },
      },
    };
  };

  test('a non-repo folder shows the project directory menu followed by Delete folder', async () => {
    const { props } = folderCallbacks();
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} {...props} />);
    const menu = await openMenu(host.querySelector('[title="/repo"]')!);
    const labels = menuLabels(menu);

    expect(labels.slice(0, 2)).toEqual(['New lead', 'New session']);
    expect(revealLabels.includes(labels[2] ?? '')).toBe(true);
    expect(labels.slice(3)).toEqual(['Edit', 'Archive all sessions', 'Close project', 'Delete folder']);
    expect(labels).not.toContain('Manage worktrees');
  });

  test('a git-repo folder shows the repo actions instead of New session and Delete folder stays last', async () => {
    const { props } = folderCallbacks();
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} isRepo {...props} />);
    const menu = await openMenu(host.querySelector('[title="/repo"]')!);
    const labels = menuLabels(menu);

    expect(labels.slice(0, 4)).toEqual(['New lead', 'Manage worktrees', 'Manage isolated spaces', 'Issues and PRs']);
    expect(revealLabels.includes(labels[4] ?? '')).toBe(true);
    expect(labels.slice(5)).toEqual(['Edit', 'Archive all sessions', 'Close project', 'Delete folder']);
    expect(labels).not.toContain('New session');
  });

  test('the shared directory menu runs each folder callback and hides create actions without directory controls', async () => {
    const { calls, props } = folderCallbacks();
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} {...props} />);
    const labels = ['New lead', 'New session', 'Edit', 'Archive all sessions', 'Close project', 'Delete folder'];
    for (const label of labels) {
      const currentMenu = await openMenu(host.querySelector('[title="/repo"]')!);
      const item = menuItem(currentMenu, label);
      if (!item) throw new Error(`expected ${label}`);
      await act(async () => {
        item.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(calls).toEqual(['new-lead', 'new-session', 'edit', 'archive-all', 'close-project', 'delete']);

    await render(<XuangeneFolderRow
      directory="/repo"
      projectTitles={[]}
      collapsed={false}
      onToggle={() => {}}
      hideDirectoryControls
      {...props}
    />);
    const restricted = await openMenu(host.querySelector('[title="/repo"]')!);
    const restrictedLabels = menuLabels(restricted);
    expect(restrictedLabels).not.toContain('New lead');
    expect(restrictedLabels).not.toContain('New session');
    expect(restrictedLabels).toContain('Edit');
    expect(restrictedLabels).toContain('Archive all sessions');
    expect(restrictedLabels).toContain('Close project');
  });

  test('an unregistered directory still shows Edit but hides Close project and repo actions; a registered one shows them', async () => {
    const { calls, props } = folderCallbacks();
    const unregisteredProps = {
      ...props,
      onManageWorktrees: undefined,
      onManageSpaces: undefined,
      onOpenSourceBoard: undefined,
      onCloseProject: undefined,
    };
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} {...unregisteredProps} />);
    const unregisteredMenu = await openMenu(host.querySelector('[title="/repo"]')!);
    const unregisteredLabels = menuLabels(unregisteredMenu);
    expect(unregisteredLabels).not.toContain('Close project');
    expect(unregisteredLabels).not.toContain('Manage worktrees');
    expect(unregisteredLabels).not.toContain('Manage isolated spaces');
    expect(unregisteredLabels).not.toContain('Issues and PRs');
    expect(unregisteredLabels.slice(0, 2)).toEqual(['New lead', 'New session']);
    expect(revealLabels.includes(unregisteredLabels[2] ?? '')).toBe(true);
    expect(unregisteredLabels.slice(3)).toEqual(['Edit', 'Archive all sessions', 'Delete folder']);
    const edit = menuItem(unregisteredMenu, 'Edit');
    if (!edit) throw new Error('expected the edit entry');
    await act(async () => { edit.click(); });
    expect(calls).toEqual(['edit']);

    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} {...props} />);
    const registeredMenu = await openMenu(host.querySelector('[title="/repo"]')!);
    const close = menuItem(registeredMenu, 'Close project');
    if (!close) throw new Error('expected the close project entry');
    expect(menuItem(registeredMenu, 'Edit')).toBeDefined();
    await act(async () => { close.click(); });
    expect(calls).toEqual(['edit', 'close-project']);
  });

  test('a folder row shows the project label, icon, and color when its directory has a project record', async () => {
    await render(<XuangeneFolderRow
      directory="/repo/t4"
      projectTitles={[]}
      collapsed={false}
      onToggle={() => {}}
      projectId="proj-1"
      projectLabel="Renamed"
      projectIcon="rocket"
      projectColor="#ff0000"
    />);
    expect(host.textContent).toContain('Renamed');
    expect(host.textContent).not.toContain('repo/t4');
    const iconUse = host.querySelector('use[href="#oc-rocket"]');
    expect(iconUse).not.toBeNull();
    const iconSvg = iconUse?.closest('svg');
    expect(iconSvg?.getAttribute('style') ?? '').toContain('color');
  });

  test('Delete folder stays last and keeps its unfinished-task guard after the shared items', async () => {
    const { calls, props } = folderCallbacks();
    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} deleteDisabled {...props} />);
    const disabledMenu = await openMenu(host.querySelector('[title="/repo"]')!);
    const disabledLabels = menuLabels(disabledMenu);
    expect(disabledLabels.at(-1)).toBe('Delete folder');
    const disabledDelete = menuItem(disabledMenu, 'Delete folder');
    expect(disabledDelete?.getAttribute('aria-disabled')).toBe('true');
    await act(async () => { disabledDelete?.click(); });
    expect(calls).toEqual([]);

    await render(<XuangeneFolderRow directory="/repo" projectTitles={[]} collapsed={false} onToggle={() => {}} {...props} />);
    const enabledMenu = await openMenu(host.querySelector('[title="/repo"]')!);
    const enabledLabels = menuLabels(enabledMenu);
    expect(enabledLabels.at(-1)).toBe('Delete folder');
    const enabledDelete = menuItem(enabledMenu, 'Delete folder');
    await act(async () => { enabledDelete?.click(); });
    expect(calls).toEqual(['delete']);
  });
});
