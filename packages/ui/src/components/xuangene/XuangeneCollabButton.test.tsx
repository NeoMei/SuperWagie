import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { XgSidebarSection } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { parseXuangeneTasks } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { dict as zhCnDict } from '@/lib/i18n/messages/zh-CN';
import { resetXuangenePlatformOriginCache, resetXuangeneWorkspaceStoreForTests, useXuangeneWorkspaceStore } from '@/lib/guests/xuangene/workspaceStore';

const ORIGIN = 'https://xuangene.quukk.com';
const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  HTMLElement: browser.HTMLElement,
  Element: browser.Element,
  Node: browser.Node,
  Event: browser.Event,
  MouseEvent: browser.MouseEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
});

type TaskOverrides = { taskId?: string; issueId?: string | null; sessionId?: string | null; workspaceId?: string | null };
const buildSection = (tasks: TaskOverrides[]): XgSidebarSection | null => {
  const raw = tasks.map((task, index) => ({
    taskId: task.taskId ?? `task-${index}`,
    issueId: task.issueId === undefined ? 'iss-1' : task.issueId,
    sessionId: task.sessionId === undefined ? 'ses_xg' : task.sessionId,
    directory: '/repo/a',
    createdAt: '2026-12-25T08:00:00Z',
  }));
  const parsed = parseXuangeneTasks(JSON.stringify({
    ok: true,
    payload: { workspaceId: 'ws-1', running: raw },
  }));
  return parsed && parsed.kind !== 'not-installed' ? parsed : null;
};

type FeedSnapshot = { section: XgSidebarSection | null; pending: number; revision: number };
let feedSnapshot: FeedSnapshot = {
  section: null,
  pending: 0,
  revision: 0,
};
const feedListeners = new Set<() => void>();
mock.module('@/lib/guests/xuangene/taskFeed', () => ({
  getXuangeneTasks: () => feedSnapshot,
  subscribeXuangeneTasks: (listener: () => void) => {
    feedListeners.add(listener);
    return () => feedListeners.delete(listener);
  },
}));

type GroupBindingStub = {
  groupId: string;
  memberId: string;
  workspaceId: string;
  sessionId: string;
};
let groupSnapshot: GroupBindingStub[] = [];
const groupListeners = new Set<() => void>();
mock.module('@/lib/guests/xuangene/groupFeed', () => ({
  getXuangeneGroupBindings: () => groupSnapshot,
  subscribeXuangeneGroupBindings: (listener: () => void) => {
    groupListeners.add(listener);
    return () => groupListeners.delete(listener);
  },
  findXuangeneGroupBindingForSession: (bindings: GroupBindingStub[], sessionId: string | null) => (
    sessionId === null ? null : bindings.find((binding) => binding.sessionId === sessionId) ?? null
  ),
}));

const panelCalls: Array<string | null> = [];
let panelReturnsNull = false;
mock.module('@/lib/guests/xuangene/openPanel', () => ({
  openXuangenePanel: (directory: string | null) => {
    panelCalls.push(directory);
    return panelReturnsNull ? null : directory;
  },
}));

const { XuangeneCollabButton } = await import('./XuangeneCollabButton');

const renderProps = (overrides: Partial<React.ComponentProps<typeof XuangeneCollabButton>> = {}) => ({
  sessionId: 'ses_xg',
  directory: '/repo/a',
  footerIconButtonClass: 'btn-class',
  iconSizeClass: 'size-4',
  withTooltip: false,
  ...overrides,
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let fetchSpy: ReturnType<typeof spyOn> | null = null;

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  feedSnapshot = { section: buildSection([{ taskId: 'task-1' }]), pending: 0, revision: 1 };
  groupSnapshot = [];
  panelCalls.length = 0;
  panelReturnsNull = false;
  browser.localStorage.clear();
  resetXuangeneWorkspaceStoreForTests();
  resetXuangenePlatformOriginCache();
  useI18nStore.setState({ locale: 'zh-CN', dictionary: zhCnDict, loadingLocale: null });
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/api/platform-account/xuangene/web-origin')) {
      return Response.json({ origin: ORIGIN });
    }
    return Response.json({});
  });
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  fetchSpy?.mockRestore();
  fetchSpy = null;
  feedListeners.clear();
  groupListeners.clear();
  groupSnapshot = [];
  resetXuangeneWorkspaceStoreForTests();
});

const mountButton = async (props: Partial<React.ComponentProps<typeof XuangeneCollabButton>> = {}) => {
  await act(async () => {
    root?.render(
      <I18nProvider>
        <XuangeneCollabButton {...renderProps(props)} />
      </I18nProvider>,
    );
  });
};

const findButton = (): HTMLButtonElement | null => container?.querySelector('button') ?? null;

describe('XuangeneCollabButton', () => {
  test('renders nothing for non-Xuangene sessions, missing sessionId, or missing issueId/workspaceId', async () => {
    await mountButton({ sessionId: 'ses_plain' });
    expect(findButton()).toBeNull();
    await mountButton({ sessionId: null });
    expect(findButton()).toBeNull();

    feedSnapshot = { section: buildSection([{ taskId: 't', issueId: null }]), pending: 0, revision: 2 };
    await mountButton();
    expect(findButton()).toBeNull();

    // Missing workspaceId: build a section whose workspace entry omits workspaceId.
    const noWorkspace = parseXuangeneTasks(JSON.stringify({
      ok: true,
      payload: { pending: [{ taskId: 't', issueId: 'iss-1', sessionId: 'ses_xg' }] },
    }));
    feedSnapshot = { section: noWorkspace && noWorkspace.kind === 'groups' ? noWorkspace : null, pending: 0, revision: 3 };
    await mountButton();
    expect(findButton()).toBeNull();
  });

  test('renders an icon button labelled 协作对象 for a matching Xuangene task', async () => {
    await mountButton();
    const button = findButton();
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-label')).toBe('协作对象');
    expect(button?.getAttribute('title')).toBe('协作对象');
    expect(button?.querySelector('svg')).not.toBeNull();

    await mountButton({ withTooltip: true });
    expect(findButton()?.getAttribute('aria-label')).toBe('协作对象');
  });

  test('updates visibility when the task feed snapshot changes', async () => {
    feedSnapshot = { section: buildSection([{ taskId: 't', issueId: null }]), pending: 0, revision: 1 };
    await mountButton();
    expect(findButton()).toBeNull();

    await act(async () => {
      feedSnapshot = { section: buildSection([{ taskId: 't' }]), pending: 0, revision: 2 };
      for (const listener of feedListeners) listener();
    });
    expect(findButton()).not.toBeNull();
  });

  test('click records collabOrigin, opens the panel and navigates the platform view to /kf-collab', async () => {
    await mountButton();
    await act(async () => {
      findButton()?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(useXuangeneWorkspaceStore.getState().collabOrigin).toEqual({
      sessionId: 'ses_xg', directory: '/repo/a', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1',
      projectGroup: null,
    });
    expect(panelCalls).toEqual(['/repo/a']);
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    expect(useXuangeneWorkspaceStore.getState().platformRequest?.url)
      .toBe(`${ORIGIN}/kf-collab?issueId=iss-1&workspaceId=ws-1&taskId=task-1`);
  });

  test('still navigates to /kf-collab when openXuangenePanel returns null (no directory)', async () => {
    panelReturnsNull = true;
    await mountButton({ directory: undefined });
    await act(async () => {
      findButton()?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(useXuangeneWorkspaceStore.getState().collabOrigin).toEqual({
      sessionId: 'ses_xg', directory: null, issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1',
      projectGroup: null,
    });
    expect(panelCalls).toEqual([null]);
    expect(useXuangeneWorkspaceStore.getState().platformRequest?.url)
      .toBe(`${ORIGIN}/kf-collab?issueId=iss-1&workspaceId=ws-1&taskId=task-1`);
  });

  test('a task match wins over a group binding for the same session', async () => {
    groupSnapshot = [{ groupId: 'grp-1', memberId: 'mem-1', workspaceId: 'ws-9', sessionId: 'ses_xg' }];
    await mountButton();
    await act(async () => {
      findButton()?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(useXuangeneWorkspaceStore.getState().collabOrigin).toEqual({
      sessionId: 'ses_xg', directory: '/repo/a', issueId: 'iss-1', workspaceId: 'ws-1', taskId: 'task-1',
      projectGroup: null,
    });
    expect(useXuangeneWorkspaceStore.getState().platformRequest?.url)
      .toBe(`${ORIGIN}/kf-collab?issueId=iss-1&workspaceId=ws-1&taskId=task-1`);
  });

  test('group binding path records group origin with null task fields and opens /kf-group-collab', async () => {
    feedSnapshot = { section: null, pending: 0, revision: 1 };
    groupSnapshot = [{ groupId: 'grp-1', memberId: 'mem-7', workspaceId: 'ws-9', sessionId: 'ses_group' }];
    await mountButton({ sessionId: 'ses_group' });
    await act(async () => {
      findButton()?.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(useXuangeneWorkspaceStore.getState().collabOrigin).toEqual({
      sessionId: 'ses_group',
      directory: '/repo/a',
      issueId: null,
      workspaceId: null,
      taskId: null,
      projectGroup: { groupId: 'grp-1', memberId: 'mem-7', workspaceId: 'ws-9' },
    });
    expect(panelCalls).toEqual(['/repo/a']);
    expect(useXuangeneWorkspaceStore.getState().segment).toBe('platform');
    expect(useXuangeneWorkspaceStore.getState().platformRequest?.url)
      .toBe(`${ORIGIN}/kf-group-collab?groupId=grp-1&memberId=mem-7&workspaceId=ws-9`);
  });

  test('renders nothing when neither a task nor a group binding matches', async () => {
    feedSnapshot = { section: null, pending: 0, revision: 1 };
    groupSnapshot = [{ groupId: 'grp-1', memberId: 'mem-7', workspaceId: 'ws-9', sessionId: 'ses_other' }];
    await mountButton({ sessionId: 'ses_plain' });
    expect(findButton()).toBeNull();
  });

  test('updates visibility when the group binding snapshot changes and keeps hooks order', async () => {
    feedSnapshot = { section: null, pending: 0, revision: 1 };
    groupSnapshot = [];
    await mountButton({ sessionId: 'ses_group' });
    expect(findButton()).toBeNull();

    await act(async () => {
      groupSnapshot = [{ groupId: 'grp-1', memberId: 'mem-7', workspaceId: 'ws-9', sessionId: 'ses_group' }];
      for (const listener of groupListeners) listener();
    });
    expect(findButton()).not.toBeNull();
  });
});
