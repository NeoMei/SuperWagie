import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { InstalledGuest } from '@/lib/guests/types';
import type { XuangeneGroupInvite } from '@/lib/guests/xuangene/groupInviteFeed';
import type { XuangeneWorkspaceInvite } from '@/lib/guests/xuangene/workspaceInviteFeed';
import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import type { XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';

// Base UI and React pick their effect flavour when their modules load, so a
// document has to exist before the hook (and the card) are imported.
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

const task = (taskId: string, overrides: Partial<XgSidebarTask> = {}): XgSidebarTask => ({
  taskId,
  issueId: null,
  workspaceId: null,
  workspaceName: null,
  title: `任务 ${taskId}`,
  issueNumber: null,
  sessionId: null,
  directory: '/repo/project',
  time: '2026-12-02T10:00:00Z',
  createdAt: null,
  status: null,
  attempt: null,
  projectId: null,
  projectTitle: null,
  runUrl: null,
  bucket: 'pending',
  ...overrides,
});

const invite = (memberId: string, overrides: Partial<XuangeneGroupInvite> = {}): XuangeneGroupInvite => ({
  memberId,
  memberName: '小李',
  duty: '开发',
  groupId: 'grp-1',
  groupName: '项目组一',
  workspaceId: 'ws-1',
  workspaceName: '工作区一',
  ...overrides,
});

const workspaceInvite = (id: string, overrides: Partial<XuangeneWorkspaceInvite> = {}): XuangeneWorkspaceInvite => ({
  id,
  workspaceId: `ws-${id}`,
  workspaceName: '工作区甲',
  inviterName: '小王',
  inviterEmail: 'wang@example.com',
  role: 'member',
  expiresAt: '2027-01-07T00:00:00Z',
  ...overrides,
});

let feedListener: (() => void) | null = null;
let subscribeCount = 0;
let queue: XgSidebarTask[] = [];
let notices: { taskId: string; attempt: number; kind: 'resumed' | 'restarted' }[] = [];
let pendingNow: string[] = [];
// A failed read: a message section while the feed keeps its last good pending.
let readFailed = false;
let inviteFeedListener: (() => void) | null = null;
let inviteSubscribeCount = 0;
let inviteQueue: XuangeneGroupInvite[] = [];
let invitesNow: XuangeneGroupInvite[] = [];
let workspaceInviteFeedListener: (() => void) | null = null;
let workspaceInviteSubscribeCount = 0;
let workspaceInviteQueue: XuangeneWorkspaceInvite[] = [];
let workspaceInvitesNow: XuangeneWorkspaceInvite[] = [];

mock.module('@/lib/guests/xuangene/groupInviteFeed', () => ({
  subscribeXuangeneGroupInvites: (listener: () => void) => {
    inviteSubscribeCount += 1;
    inviteFeedListener = listener;
    return () => {
      if (inviteFeedListener === listener) inviteFeedListener = null;
    };
  },
  takeXuangeneGroupInviteArrivals: () => {
    const taken = inviteQueue;
    inviteQueue = [];
    return taken;
  },
  getXuangeneGroupInvites: () => ({
    invites: invitesNow,
    revision: invitesNow.length,
  }),
}));

mock.module('@/lib/guests/xuangene/workspaceInviteFeed', () => ({
  subscribeXuangeneWorkspaceInvites: (listener: () => void) => {
    workspaceInviteSubscribeCount += 1;
    workspaceInviteFeedListener = listener;
    return () => {
      if (workspaceInviteFeedListener === listener) workspaceInviteFeedListener = null;
    };
  },
  takeXuangeneWorkspaceInviteArrivals: () => {
    const taken = workspaceInviteQueue;
    workspaceInviteQueue = [];
    return taken;
  },
  getXuangeneWorkspaceInvites: () => ({
    invites: workspaceInvitesNow,
    revision: workspaceInvitesNow.length,
  }),
}));

mock.module('@/lib/guests/xuangene/taskFeed', () => ({
  subscribeXuangeneTasks: (listener: () => void) => {
    subscribeCount += 1;
    feedListener = listener;
    return () => {
      if (feedListener === listener) feedListener = null;
    };
  },
  takeXuangeneArrivals: () => {
    const taken = queue;
    queue = [];
    return taken;
  },
  takeXuangeneResumeNotices: () => {
    const taken = notices;
    notices = [];
    return taken;
  },
  getXuangeneTasks: () => ({
    section: readFailed
      ? { kind: 'message' as const, total: 0, messageId: 'unreachable' as const }
      : {
        kind: 'groups' as const,
        total: pendingNow.length,
        groups: [{
          id: 'pending' as const,
          count: pendingNow.length,
          projects: [{ projectId: null, projectTitle: null, tasks: pendingNow.map((id) => task(id)), directories: [] }],
        }],
      },
    pending: pendingNow.length,
    revision: pendingNow.length,
  }),
}));

const panelCalls: (string | null)[] = [];
const panelOptions: Array<{ preferLocal?: boolean } | undefined> = [];
mock.module('@/lib/guests/xuangene/openPanel', () => ({
  openXuangenePanel: (directory: string | null, options?: { preferLocal?: boolean }) => {
    panelCalls.push(directory);
    panelOptions.push(options);
    return '/fallback/panel';
  },
}));

type CapturedOptions = {
  duration?: number;
  unstyled?: boolean;
  onDismiss?: () => void;
  onAutoClose?: () => void;
};
type CapturedToast = {
  id: string;
  node: React.ReactNode;
  options: CapturedOptions;
};
const toasts: CapturedToast[] = [];
const messages: string[] = [];
const dismissed: (string | number)[] = [];
let toastSequence = 0;

type NotifyPayload = {
  title?: string;
  body?: string;
  tag?: string;
  kind?: string;
  panelId?: string;
  directory?: string;
  requireHidden?: boolean;
  sessionId?: string;
};
const notifications: NotifyPayload[] = [];
let runtimeApis: { notifications: { notifyAgentCompletion: (payload: NotifyPayload) => Promise<boolean> } } | null = null;

mock.module('@/contexts/runtimeAPIRegistry', () => ({
  getRegisteredRuntimeAPIs: () => runtimeApis,
}));

mock.module('@/components/ui', () => ({
  toast: {
    custom: (render: (id: string) => React.ReactNode, options: CapturedOptions) => {
      const id = `toast-${++toastSequence}`;
      toasts.push({ id, node: render(id), options });
      return id;
    },
    message: (text: string) => {
      messages.push(text);
    },
    dismiss: (id: string | number) => {
      dismissed.push(id);
    },
  },
}));

const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { useGuestsStore } = await import('@/lib/guests/store');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { useUIStore } = await import('@/stores/useUIStore');
const { useXuangeneArrivals, resetXuangeneArrivalHintForTests } = await import('./useXuangeneArrivals');
const { takeOpenTaskIntent } = await import('@/lib/guests/xuangene/openTaskIntent');
const { useGuestBadgeStore } = await import('@/lib/guests/badge-store');

const guest = (enabled = true): InstalledGuest => {
  const installed: InstalledGuest = {
    id: 'openchamber-builtin-xuangene',
    name: 'Xuangene',
    icon: 'sparkle',
    source: 'bundled',
    capabilities: { requested: [], granted: [] },
    service: { runtime: 'host', granted: true },
  };
  return enabled ? installed : { ...installed, enabled: false };
};

const installGuests = (enabled = true): void => {
  const runtime = getRuntimeKey();
  useGuestsStore.getState().resetForRuntimeSwitch(runtime);
  useGuestsStore.getState().replaceCatalog([guest(enabled)], runtime);
};

describe('useXuangeneArrivals', () => {
  let host: HTMLDivElement;
  let root: Root;
  let cardHost: HTMLDivElement | null;
  let cardRoot: Root | null;
  let input: HTMLInputElement | null;

  const mount = async (): Promise<void> => {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const Probe: React.FC = () => {
      useXuangeneArrivals();
      return null;
    };
    await act(async () => root.render(<I18nProvider><Probe /></I18nProvider>));
  };

  const emit = async (tasks: XgSidebarTask[]): Promise<void> => {
    queue.push(...tasks);
    await act(async () => { feedListener?.(); });
  };

  const emitInvites = async (
    arrivals: XuangeneGroupInvite[],
    snapshot: XuangeneGroupInvite[] = [...invitesNow, ...arrivals],
  ): Promise<void> => {
    invitesNow = snapshot;
    inviteQueue.push(...arrivals);
    await act(async () => { inviteFeedListener?.(); });
  };

  const emitWorkspaceInvites = async (
    arrivals: XuangeneWorkspaceInvite[],
    snapshot: XuangeneWorkspaceInvite[] = [...workspaceInvitesNow, ...arrivals],
  ): Promise<void> => {
    workspaceInvitesNow = snapshot;
    workspaceInviteQueue.push(...arrivals);
    await act(async () => { workspaceInviteFeedListener?.(); });
  };

  const renderCard = async (toast: CapturedToast): Promise<void> => {
    if (!cardRoot) {
      cardHost = document.createElement('div');
      document.body.append(cardHost);
      cardRoot = createRoot(cardHost);
    }
    await act(async () => cardRoot!.render(<I18nProvider>{toast.node}</I18nProvider>));
  };

  const cardText = (): string => cardHost?.textContent ?? '';

  beforeEach(() => {
    feedListener = null;
    subscribeCount = 0;
    queue = [];
    pendingNow = [];
    notices = [];
    readFailed = false;
    inviteFeedListener = null;
    inviteSubscribeCount = 0;
    inviteQueue = [];
    invitesNow = [];
    workspaceInviteFeedListener = null;
    workspaceInviteSubscribeCount = 0;
    workspaceInviteQueue = [];
    workspaceInvitesNow = [];
    useGuestBadgeStore.getState().clearBadge(XUANGENE_GUEST_ID);
    toasts.length = 0;
    messages.length = 0;
    dismissed.length = 0;
    panelCalls.length = 0;
    panelOptions.length = 0;
    notifications.length = 0;
    runtimeApis = {
      notifications: {
        notifyAgentCompletion: async (payload) => {
          notifications.push(payload);
          return true;
        },
      },
    };
    toastSequence = 0;
    cardHost = null;
    cardRoot = null;
    input = null;
    resetXuangeneArrivalHintForTests();
    installGuests(true);
    jest.useFakeTimers();
    useI18nStore.getState().setLocale('en');
    useUIStore.setState({
      nativeNotificationsEnabled: false,
      notifyOnTaskArrival: true,
      notificationMode: 'hidden-only',
      isSettingsDialogOpen: false,
      settingsPage: 'general',
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    if (cardRoot) await act(async () => cardRoot!.unmount());
    useGuestsStore.getState().resetForRuntimeSwitch(getRuntimeKey());
    jest.useRealTimers();
  });

  afterAll(() => bootstrapWindow.close());

  test('the first list is the baseline, and one arrival shows one card', async () => {
    await mount();
    await emit([]);
    expect(toasts.length).toBe(0);

    await emit([task('a')]);
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.options.duration).toBe(8000);
    expect(toasts[0]!.options.unstyled).toBe(true);

    await renderCard(toasts[0]!);
    expect(cardText()).toContain('任务 a');
  });

  test('a second arrival while a card shows keeps the first card', async () => {
    await mount();
    await emit([task('a')]);
    await renderCard(toasts[0]!);

    await emit([task('b')]);
    expect(toasts.length).toBe(1);
    expect(cardText()).toContain('任务 a');
    expect(cardText()).not.toContain('任务 b');

    // Closing the first card presents the arrival that waited behind it.
    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    expect(toasts.length).toBe(2);
    await renderCard(toasts[1]!);
    expect(cardText()).toContain('任务 b');
  });

  test('replacing a reminder cancels the old timer, so nothing fires after close', async () => {
    await mount();
    await emit([task('a')]);
    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });

    // The same task arrives again through a new batch: the second reminder
    // replaces the first, and unmounting must clear the one that is still live.
    pendingNow = ['a'];
    await emit([task('a')]);
    expect(toasts.length).toBe(2);
    await act(async () => {
      toasts[1]!.options.onDismiss?.();
    });
    await act(async () => root.unmount());

    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(toasts.length).toBe(2);
  });

  test('the card closes itself after eight seconds, then the next arrival may show', async () => {
    await mount();
    await emit([task('a')]);
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.options.duration).toBe(8000);

    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });
    await emit([task('b')]);
    expect(toasts.length).toBe(2);
  });

  test('shows the newest of several arrivals at once', async () => {
    await mount();
    await emit([
      task('newest', { time: '2026-12-02T10:03:00Z' }),
      task('middle', { time: '2026-12-02T10:02:00Z' }),
      task('oldest', { time: '2026-12-02T10:01:00Z' }),
    ]);

    expect(toasts.length).toBe(1);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('任务 newest');
  });

  test('the card does not take focus from the input being typed in', async () => {
    input = document.createElement('input');
    document.body.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    await mount();
    await emit([task('a')]);
    await renderCard(toasts[0]!);
    expect(document.activeElement).toBe(input);
  });

  test('later dismisses only the card, pick up also opens the workbench', async () => {
    await mount();
    await emit([task('a')]);
    await renderCard(toasts[0]!);
    const later = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Later'))!;
    await act(async () => later.click());
    expect(dismissed).toEqual([toasts[0]!.id]);
    expect(panelCalls).toEqual([]);

    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    await emit([task('b')]);
    await renderCard(toasts[1]!);
    const pickUp = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Pick up'))!;
    await act(async () => pickUp.click());
    expect(panelCalls).toEqual(['/repo/project']);
    // The panel has to know which task to open and which workspace it came
    // from; the sidebar no longer offers a "pick up" button of its own.
    expect(takeOpenTaskIntent()).toEqual({ taskId: 'b', directory: '/repo/project', workspaceId: null });
    expect(dismissed).toEqual([toasts[0]!.id, toasts[1]!.id]);
  });

  test('picking up a task without a directory hands off the panel directory and its workspace', async () => {
    await mount();
    // A waiting task has no directory; the panel's own directory stands in.
    await emit([task('c', { directory: null, workspaceId: 'ws-2' })]);
    await renderCard(toasts[0]!);
    const pickUp = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Pick up'))!;
    await act(async () => pickUp.click());
    expect(panelCalls).toEqual([null]);
    expect(takeOpenTaskIntent()).toEqual({ taskId: 'c', directory: '/fallback/panel', workspaceId: 'ws-2' });
  });

  test('the workbench rail icon carries the number of waiting tasks', async () => {
    await mount();
    const badge = (): number | undefined => useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID];

    pendingNow = ['a', 'b'];
    await act(async () => { feedListener?.(); });
    expect(badge()).toBe(2);

    pendingNow = [];
    await act(async () => { feedListener?.(); });
    expect(badge()).toBeUndefined();

    // A failed read reports no list; the feed keeps its last good count, so the
    // rail must keep showing it instead of going quiet.
    pendingNow = ['c'];
    await act(async () => { feedListener?.(); });
    expect(badge()).toBe(1);
    readFailed = true;
    await act(async () => { feedListener?.(); });
    expect(badge()).toBe(1);
  });

  test('mounting with waiting tasks shows them without waiting for a feed tick', async () => {
    pendingNow = ['a', 'b'];
    await mount();
    expect(useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID]).toBe(2);
  });

  test('a cleared badge comes back while tasks still wait', async () => {
    pendingNow = ['a', 'b'];
    await mount();
    // Opening the workbench clears the count; closing it before the pending list
    // changes must not leave the rail blank.
    await act(async () => { useGuestBadgeStore.getState().clearBadge(XUANGENE_GUEST_ID); });
    expect(useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID]).toBe(2);
  });

  test('a cleared badge stays empty when nothing waits', async () => {
    await mount();
    await act(async () => { useGuestBadgeStore.getState().clearBadge(XUANGENE_GUEST_ID); });
    expect(useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID]).toBeUndefined();
  });

  test('a later round card offers View, not Pick up', async () => {
    await mount();
    await emit([task('a', { attempt: 2 })]);
    await renderCard(toasts[0]!);
    const labels = [...cardHost!.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toContain('View');
    expect(labels).not.toContain('Pick up');

    const view = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('View'))!;
    await act(async () => view.click());
    expect(panelCalls).toEqual(['/repo/project']);
  });

  test('a resume notice is toasted even while a card is up', async () => {
    await mount();
    await emit([task('a')]);
    await renderCard(toasts[0]!);

    notices = [{ taskId: 'r', attempt: 3, kind: 'resumed' }];
    await act(async () => { feedListener?.(); });
    expect(messages).toEqual(['Round 3 resumed']);
    expect(toasts.length).toBe(1);

    notices = [{ taskId: 'r2', attempt: 2, kind: 'restarted' }];
    await act(async () => { feedListener?.(); });
    expect(messages[1]).toBe('Round 2: switched to a new session');
  });

  test('the restarted toast reads the same in Chinese', async () => {
    await mount();
    await act(async () => {
      useI18nStore.getState().setLocale('zh-CN');
      if (useI18nStore.getState().loadingLocale) await new Promise<void>((resolve) => {
        const unsubscribe = useI18nStore.subscribe((state) => {
          if (!state.loadingLocale) {
            unsubscribe();
            resolve();
          }
        });
      });
    });

    notices = [{ taskId: 'r', attempt: 3, kind: 'restarted' }];
    await act(async () => { feedListener?.(); });
    expect(messages).toEqual(['第 3 轮：已换用新会话']);
  });

  test('an inactive extension never starts the feed', async () => {
    installGuests(false);
    await mount();
    await emit([task('a')]);
    expect(subscribeCount).toBe(0);
    expect(inviteSubscribeCount).toBe(0);
    expect(workspaceInviteSubscribeCount).toBe(0);
    expect(toasts.length).toBe(0);
  });

  test('the notification hint appears once and opens the notifications page', async () => {
    await mount();
    await emit([task('a')]);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('Turn on desktop notifications');

    const hint = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Turn on desktop notifications'))!;
    await act(async () => hint.click());
    const ui = useUIStore.getState();
    expect(ui.settingsPage).toBe('notifications');
    expect(ui.isSettingsDialogOpen).toBe(true);
    expect(dismissed).toEqual([toasts[0]!.id]);

    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    await emit([task('b')]);
    await renderCard(toasts[1]!);
    expect(cardText()).not.toContain('Turn on desktop notifications');
  });

  test('a task arrival sends a desktop notification that opens the workbench', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: true });
    await mount();
    await emit([task('a')]);

    expect(notifications).toHaveLength(1);
    const payload = notifications[0]!;
    expect(payload.title).toBe('Xuangene task arrived');
    expect(payload.body).toBe('任务 a');
    expect(payload.tag).toBe('xuangene-arrival');
    expect(payload.kind).toBe('xuangene-task-arrival');
    expect(payload.panelId).toBe(XUANGENE_GUEST_ID);
    expect(payload.sessionId).toBeUndefined();
    expect(payload.directory).toBe('/repo/project');
    expect(payload.requireHidden).toBe(true);
    // The card still shows; the system notification rides alongside it.
    expect(toasts.length).toBe(1);
  });

  test('the arrival switch keeps the system notification quiet', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: false });
    await mount();
    await emit([task('a')]);

    expect(notifications).toEqual([]);
    expect(toasts.length).toBe(1);
  });

  test('native notifications off keeps the system notification quiet', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: false, notifyOnTaskArrival: true });
    await mount();
    await emit([task('a')]);

    expect(notifications).toEqual([]);
    expect(toasts.length).toBe(1);
  });

  test('a task still waiting after five minutes is shown once more, without another notification', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: true });
    await mount();
    await emit([task('a')]);
    expect(toasts.length).toBe(1);
    expect(notifications).toHaveLength(1);

    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });
    pendingNow = ['a'];
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });

    expect(toasts.length).toBe(2);
    await renderCard(toasts[1]!);
    expect(cardText()).toContain('Waiting 5 min');
    expect(notifications).toHaveLength(1);

    // The reminder is the only second chance: five more minutes add nothing.
    await act(async () => {
      toasts[1]!.options.onAutoClose?.();
    });
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(toasts.length).toBe(2);
  });

  test('a task picked up before five minutes does not come back', async () => {
    await mount();
    await emit([task('a')]);
    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });

    pendingNow = [];
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    expect(toasts.length).toBe(1);
  });

  test('a project group invite shows its own card, one at a time', async () => {
    await mount();
    await emitInvites([
      invite('m1', { memberName: '小王', groupName: '前端组', workspaceName: '工作区甲', duty: '开发' }),
      invite('m2', { memberName: '小张', groupName: '后端组', workspaceName: '', duty: '' }),
    ]);
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.options.duration).toBe(8000);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('Xuangene · Project group invite');
    expect(cardText()).toContain('小王 · 前端组');
    expect(cardText()).toContain('工作区甲 · 开发');
    expect(cardHost!.querySelector('[data-xuangene-group-invite] [title="小王 · 前端组"]')).not.toBe(null);

    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });
    expect(toasts.length).toBe(2);
    await renderCard(toasts[1]!);
    expect(cardText()).toContain('小张 · 后端组');
  });

  test('invite View opens the workbench without a directory, Later only dismisses', async () => {
    await mount();
    await emitInvites([invite('m1')]);
    await renderCard(toasts[0]!);
    const later = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Later'))!;
    await act(async () => later.click());
    expect(dismissed).toEqual([toasts[0]!.id]);
    expect(panelCalls).toEqual([]);

    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    await emitInvites([invite('m2')]);
    await renderCard(toasts[1]!);
    const view = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('View'))!;
    await act(async () => view.click());
    expect(panelCalls).toEqual([null]);
    expect(dismissed).toEqual([toasts[0]!.id, toasts[1]!.id]);
  });

  test('an invite arrival sends a desktop notification that opens the workbench', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: true, notificationMode: 'always' });
    await mount();
    await emitInvites([invite('m1', { memberName: '小王', groupName: '前端组' })]);

    expect(notifications).toHaveLength(1);
    const payload = notifications[0]!;
    expect(payload.title).toBe('Xuangene project group invite');
    expect(payload.body).toBe('小王 · 前端组');
    expect(payload.tag).toBe('xuangene-group-invite');
    expect(payload.kind).toBe('xuangene-group-invite');
    expect(payload.panelId).toBe(XUANGENE_GUEST_ID);
    expect(payload.sessionId).toBeUndefined();
    expect(payload.directory).toBeUndefined();
    expect(payload.requireHidden).toBe(false);
    expect(toasts.length).toBe(1);
  });

  test('the arrival switch keeps the invite notification quiet', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: false });
    await mount();
    await emitInvites([invite('m1')]);
    expect(notifications).toEqual([]);
    expect(toasts.length).toBe(1);
  });

  test('the rail badge adds waiting tasks and project group invites, including after clear', async () => {
    const badge = (): number | undefined => useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID];
    pendingNow = ['a'];
    invitesNow = [invite('m1')];
    await mount();
    expect(badge()).toBe(2);

    await act(async () => { useGuestBadgeStore.getState().clearBadge(XUANGENE_GUEST_ID); });
    expect(badge()).toBe(2);

    pendingNow = [];
    invitesNow = [invite('m1'), invite('m2')];
    await act(async () => { feedListener?.(); });
    expect(badge()).toBe(2);

    pendingNow = ['a', 'b'];
    await act(async () => { feedListener?.(); });
    expect(badge()).toBe(4);

    pendingNow = [];
    invitesNow = [];
    await act(async () => { inviteFeedListener?.(); });
    expect(badge()).toBeUndefined();
  });

  test('the invite card shows the notification hint once', async () => {
    await mount();
    await emitInvites([invite('m1')]);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('Turn on desktop notifications');
    const hint = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Turn on desktop notifications'))!;
    await act(async () => hint.click());
    const ui = useUIStore.getState();
    expect(ui.settingsPage).toBe('notifications');
    expect(ui.isSettingsDialogOpen).toBe(true);
    expect(dismissed).toEqual([toasts[0]!.id]);
  });

  test('a space invite shows its card and sends a desktop notification', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: true, notificationMode: 'hidden-only' });
    await mount();
    await emitWorkspaceInvites([
      workspaceInvite('w1', { workspaceName: '工作区甲', inviterName: '小王', inviterEmail: 'wang@example.com', role: 'admin' }),
    ]);
    expect(toasts.length).toBe(1);
    expect(toasts[0]!.options.duration).toBe(8000);
    expect(toasts[0]!.options.unstyled).toBe(true);
    await renderCard(toasts[0]!);
    expect(cardHost!.querySelector('[data-xuangene-workspace-invite]')).not.toBe(null);
    expect(cardText()).toContain('Xuangene · Space invite');
    expect(cardText()).toContain('工作区甲');
    expect(cardText()).toContain('小王 · Admin');
    expect(cardHost!.querySelector('[data-xuangene-workspace-invite] [title="小王 (wang@example.com)"]')).not.toBe(null);

    expect(notifications).toHaveLength(1);
    const payload = notifications[0]!;
    expect(payload.title).toBe('Xuangene space invite');
    expect(payload.body).toBe('工作区甲 · 小王');
    expect(payload.tag).toBe('xuangene-workspace-invite');
    expect(payload.kind).toBe('xuangene-workspace-invite');
    expect(payload.panelId).toBe(XUANGENE_GUEST_ID);
    expect(payload.sessionId).toBeUndefined();
    expect(payload.directory).toBeUndefined();
    expect(payload.requireHidden).toBe(true);
  });

  test('the space invite notification follows notificationMode always', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: true, notificationMode: 'always' });
    await mount();
    await emitWorkspaceInvites([workspaceInvite('w1')]);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.requireHidden).toBe(false);
  });

  test('native notifications off keeps the space invite notification quiet', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: false, notifyOnTaskArrival: true });
    await mount();
    await emitWorkspaceInvites([workspaceInvite('w1')]);
    expect(notifications).toEqual([]);
    expect(toasts.length).toBe(1);
  });

  test('the arrival switch keeps the space invite notification quiet', async () => {
    useUIStore.setState({ nativeNotificationsEnabled: true, notifyOnTaskArrival: false });
    await mount();
    await emitWorkspaceInvites([workspaceInvite('w1')]);
    expect(notifications).toEqual([]);
    expect(toasts.length).toBe(1);
  });

  test('task, group invite and space invite show one card at a time in order', async () => {
    await mount();
    await emit([task('a')]);
    await emitInvites([invite('m1')]);
    await emitWorkspaceInvites([workspaceInvite('w1')]);
    expect(toasts.length).toBe(1);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('任务 a');

    await act(async () => {
      toasts[0]!.options.onAutoClose?.();
    });
    expect(toasts.length).toBe(2);
    await renderCard(toasts[1]!);
    expect(cardText()).toContain('Xuangene · Project group invite');

    await act(async () => {
      toasts[1]!.options.onAutoClose?.();
    });
    expect(toasts.length).toBe(3);
    await renderCard(toasts[2]!);
    expect(cardText()).toContain('Xuangene · Space invite');
    expect(cardText()).toContain('工作区甲');
  });

  test('the rail badge adds tasks, group invites and space invites, including after clear', async () => {
    const badge = (): number | undefined => useGuestBadgeStore.getState().countByGuest[XUANGENE_GUEST_ID];
    pendingNow = ['a'];
    invitesNow = [invite('m1')];
    workspaceInvitesNow = [workspaceInvite('w1'), workspaceInvite('w2')];
    await mount();
    expect(badge()).toBe(4);

    await act(async () => { useGuestBadgeStore.getState().clearBadge(XUANGENE_GUEST_ID); });
    expect(badge()).toBe(4);

    pendingNow = [];
    invitesNow = [];
    workspaceInvitesNow = [workspaceInvite('w1')];
    await act(async () => { workspaceInviteFeedListener?.(); });
    expect(badge()).toBe(1);

    workspaceInvitesNow = [];
    await act(async () => { workspaceInviteFeedListener?.(); });
    expect(badge()).toBeUndefined();
  });

  test('space invite View opens the local workbench, Later only dismisses', async () => {
    await mount();
    await emitWorkspaceInvites([workspaceInvite('w1')]);
    await renderCard(toasts[0]!);
    const later = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Later'))!;
    await act(async () => later.click());
    expect(dismissed).toEqual([toasts[0]!.id]);
    expect(panelCalls).toEqual([]);

    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    await emitWorkspaceInvites([workspaceInvite('w2')]);
    await renderCard(toasts[1]!);
    const view = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('View'))!;
    await act(async () => view.click());
    expect(panelCalls).toEqual([null]);
    expect(panelOptions).toEqual([{ preferLocal: true }]);
    expect(dismissed).toEqual([toasts[0]!.id, toasts[1]!.id]);
  });

  test('dismissing one of several space invites keeps the rest queued', async () => {
    await mount();
    await emitWorkspaceInvites([
      workspaceInvite('w1', { workspaceName: '空间甲' }),
      workspaceInvite('w2', { workspaceName: '空间乙' }),
    ]);
    expect(toasts.length).toBe(1);
    await renderCard(toasts[0]!);
    expect(cardText()).toContain('空间甲');
    const later = [...cardHost!.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Later'))!;
    await act(async () => later.click());
    await act(async () => {
      toasts[0]!.options.onDismiss?.();
    });
    expect(toasts.length).toBe(2);
    await renderCard(toasts[1]!);
    expect(cardText()).toContain('空间乙');
  });
});
