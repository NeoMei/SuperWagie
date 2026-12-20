import { describe, expect, test } from 'bun:test';

import { OPENCHAMBER_SDK_API_VERSION, OPENCHAMBER_SDK_CHANNEL } from './api-version.ts';
import { connectHost, HostRequestError, type HostFrame } from './host.ts';
import {
  GUEST_ATTACH_TITLE_MAX,
  GUEST_FILE_CONTENT_MAX,
  GUEST_FILE_PATH_MAX,
  GUEST_GENERATE_OUTPUT_TOKENS_MAX,
  GUEST_GENERATE_PROMPT_MAX,
  GUEST_RESOLVE_ERROR_MAX,
  GUEST_CLIPBOARD_TEXT_MAX,
  GUEST_TOAST_MAX,
  type GuestMessage,
  type GuestRequestResult,
  type HostMessage,
  type HostReadyContext,
} from './contract.ts';
import { GUEST_PAGE_DIRTY_REASON_MAX } from './page-dirty.ts';
import { GUEST_SERVICE_BYTES_MAX, type GuestServiceBytesResult } from './service-bytes.ts';
import { GUEST_NOTIFY_BODY_MAX, GUEST_NOTIFY_TAG_MAX, GUEST_NOTIFY_TITLE_MAX } from './notify.ts';
import { GUEST_SHELL_OUTPUT_TAIL_MAX } from './shells.ts';
import { GUEST_SESSION_ACTIVITIES_MAX } from './session-activity.ts';

type Listener = (event: Event) => void;

const pointerEvent = (type: string, relatedTarget: EventTarget | null = null): Event => {
  const event = new Event(type);
  Object.defineProperty(event, 'relatedTarget', { value: relatedTarget });
  return event;
};

const createFrame = (): HostFrame & { dispatch: (event: Event) => void; posted: GuestMessage[] } => {
  const listeners = new Map<string, Set<Listener>>();
  const posted: GuestMessage[] = [];
  const postMessage = (message: GuestMessage) => {
    posted.push(message);
  };
  return {
    parent: { postMessage },
    postMessage,
    addEventListener: (type: string, listener: Listener) => {
      const group = listeners.get(type) ?? new Set<Listener>();
      group.add(listener);
      listeners.set(type, group);
    },
    removeEventListener: (type: string, listener: Listener) => { listeners.get(type)?.delete(listener); },
    dispatch: (event: Event) => {
      for (const listener of listeners.get(event.type) ?? []) listener(event);
    },
    posted,
  };
};

const ready: HostMessage = {
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'ready',
  payload: {
    theme: {
      mode: 'dark',
      tokens: {
        background: '#111',
        elevated: '#1a1a1a',
        foreground: '#eee',
        muted: '#666',
        subtle: '#222',
        border: '#333',
        hover: '#2a2a2a',
        selection: '#334',
        focus: '#4af',
        primary: '#4af',
        font: 'SF Pro Text, sans-serif',
        mutedSurface: '#f4f4f5',
        elevatedForeground: '#111111',
        active: '#e5e5e5',
        selectionForeground: '#111111',
        primaryForeground: '#ffffff',
        primaryText: '#123456',
        successText: '#224433',
        warningText: '#664422',
        errorText: '#882233',
        infoText: '#334488',
        success: '#16a34a',
        warning: '#d97706',
        error: '#dc2626',
        info: '#2563eb',
        mono: 'Menlo, monospace',
        radius: '0.5625rem',
      },
    },
    locale: 'en',
    directory: '/repo',
    session: { id: 'ses-1', title: 'Hello', busy: false },
    surface: 'panel',
    connection: { connected: false, account: '' },
    settings: {},
    item: null,
  },
};

const demoItem = {
  providerId: 'tasks-demo',
  id: 'DEMO-1',
  title: 'Fix the login redirect loop',
  url: 'https://example.com/tasks/DEMO-1',
  kind: 'issue' as const,
};

describe('connectHost', () => {
  test('a popover child reports only its own pointer and window focus transitions', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, surface: 'popover', popover: { id: 'child-1', data: null } } } }));
    await expect(host.setPopoverAnchorActive('other', true)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    frame.dispatch(pointerEvent('pointerover'));
    frame.dispatch(new Event('focus'));
    frame.dispatch(pointerEvent('pointerout'));
    frame.dispatch(new Event('blur'));
    const activity = frame.posted.filter((message) => message.type === 'popover-anchor');
    expect(activity.map((message) => message.type === 'popover-anchor' ? message.payload : null)).toEqual([
      { id: 'child-1', active: true }, { id: 'child-1', active: false },
    ]);
    host.dispose();
    frame.dispatch(pointerEvent('pointerover'));
    expect(frame.posted.filter((message) => message.type === 'popover-anchor')).toHaveLength(2);
  });

  test('refuses popovers before the host advertises support without posting', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    await expect(host.openPopover({ id: 'preview-1', anchor: { x: 0, y: 0, width: 1, height: 1 }, width: 160, height: 48, data: null })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(frame.posted).toHaveLength(1);
    host.dispose();
  });

  test('forwards popover close pushes and ignores them after disposal', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    const events: string[] = [];
    host.onPopoverClosed((event) => events.push(`${event.id}:${event.reason}`));
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'popover-closed', payload: { id: 'preview-1', reason: 'escape' } } }));
    host.dispose();
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'popover-closed', payload: { id: 'preview-1', reason: 'closed' } } }));
    expect(events).toEqual(['preview-1:escape']);
  });

  test('toast options are sent as data and resolve on display acknowledgement', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    const pending = host.toast({ kind: 'success', message: '  Result  ', copy: { text: '  original\n' }, dismiss: true, persistent: true });
    const request = frame.posted.at(-1);
    if (!request || request.type !== 'toast') throw new Error('Expected toast');
    expect(request.payload).toEqual({ kind: 'success', message: 'Result', copy: { text: '  original\n' }, dismiss: true, persistent: true });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: request.id, ok: true } }));
    await pending;
    host.dispose();
  });

  test('invalid toast text rejects locally instead of waiting for a timeout', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    for (const message of ['', ' ', 'x'.repeat(GUEST_TOAST_MAX + 1)]) {
      await expect(host.toast({ kind: 'info', message })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    }
    for (const text of ['', 'x'.repeat(GUEST_CLIPBOARD_TEXT_MAX + 1)]) {
      await expect(host.toast({ kind: 'info', message: 'Summary', copy: { text } })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    }
    expect(frame.posted.map((message) => message.type)).toEqual(['hello']);
    host.dispose();
  });

  test('notify validates bounds locally, checks host feature support, and returns delivery status', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    const beforeReady = host.notify({ title: 'Reset soon' });
    expect(frame.posted.map((message) => message.type)).toEqual(['hello']);
    await expect(beforeReady).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    frame.dispatch(new MessageEvent('message', { data: ready }));
    await expect(host.notify({ title: 'Reset soon' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    frame.dispatch(new MessageEvent('message', { data: {
      ...ready,
      payload: { ...ready.payload, features: { notify: true } },
    } }));
    for (const bad of [
      { title: '' },
      { title: '   ' },
      { title: 'x'.repeat(GUEST_NOTIFY_TITLE_MAX + 1) },
      { title: 'Ok', body: '  ' },
      { title: 'Ok', body: 'x'.repeat(GUEST_NOTIFY_BODY_MAX + 1) },
      { title: 'Ok', tag: '' },
      { title: 'Ok', tag: 'x'.repeat(GUEST_NOTIFY_TAG_MAX + 1) },
    ]) {
      await expect(host.notify(bad)).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    }
    expect(frame.posted.map((message) => message.type)).toEqual(['hello']);

    const sent = host.notify({ title: '  Reset in 24h  ', body: '  12% left  ', tag: '  codex-reset  ', showWhenFocused: true });
    const req = frame.posted.at(-1);
    if (!req || req.type !== 'notify') throw new Error('Expected notify request');
    expect(req.payload).toEqual({ title: 'Reset in 24h', body: '12% left', tag: 'codex-reset', showWhenFocused: true });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: req.id, ok: true, payload: { delivered: true } } }));
    await expect(sent).resolves.toEqual({ delivered: true });

    const muted = host.notify({ title: 'Reset in 48h' });
    const mutedReq = frame.posted.at(-1);
    if (!mutedReq || mutedReq.type !== 'notify') throw new Error('Expected notify request');
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: mutedReq.id, ok: true, payload: { delivered: false, reason: 'extension-disabled' } } }));
    await expect(muted).resolves.toEqual({ delivered: false, reason: 'extension-disabled' });
    host.dispose();
  });

  test('keeps legacy storage requests unchanged and refuses device storage before advertising it', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    const legacy = host.storage.get('saved');
    const legacyRequest = frame.posted.at(-1);
    if (!legacyRequest || legacyRequest.type !== 'storage') throw new Error('Expected storage request');
    expect(legacyRequest.payload).toEqual({ op: 'get', key: 'saved' });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: legacyRequest.id, ok: true, payload: { storage: true, op: 'get', found: false } } }));
    await expect(legacy).resolves.toBeUndefined();
    const explicitInstance = host.storage.keys({ scope: 'instance' });
    const instanceRequest = frame.posted.at(-1);
    if (!instanceRequest || instanceRequest.type !== 'storage') throw new Error('Expected storage request');
    expect(instanceRequest.payload).toEqual({ op: 'keys' });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: instanceRequest.id, ok: true, payload: { storage: true, op: 'keys', keys: [] } } }));
    await expect(explicitInstance).resolves.toEqual([]);
    await expect(host.storage.get('saved', { scope: 'device' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(frame.posted).toHaveLength(3);
    host.dispose();
  });

  test('sends device-scoped storage only after the host advertises it', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: {
      ...ready,
      payload: { ...ready.payload, features: { deviceStorage: true } },
    } }));
    const pending = host.storage.set('saved', { enabled: true }, { scope: 'device' });
    const request = frame.posted.at(-1);
    if (!request || request.type !== 'storage') throw new Error('Expected storage request');
    expect(request.payload).toEqual({ op: 'set', key: 'saved', value: { enabled: true }, scope: 'device' });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: request.id, ok: true, payload: { storage: true, op: 'set' } } }));
    await pending;
    host.dispose();
  });

  test('publishes status controls only to supporting hosts and disposes listeners', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    await expect(host.setStatusControls([])).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    frame.dispatch(new MessageEvent('message', { data: {
      ...ready,
      payload: { ...ready.payload, features: { statusControls: true } },
    } }));
    const events: string[] = [];
    const remove = host.onStatusControl((event) => events.push(event.id));
    const pending = host.setStatusControls([{ kind: 'button', id: 'refresh', label: 'Refresh' }]);
    const request = frame.posted.at(-1);
    if (!request || request.type !== 'status-controls') throw new Error('Expected status controls request');
    expect(request.payload).toEqual({ controls: [{ kind: 'button', id: 'refresh', label: 'Refresh' }] });
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: request.id, ok: true } }));
    await pending;
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'status-control-event', payload: { id: 'refresh' } } }));
    remove();
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'status-control-event', payload: { id: 'refresh' } } }));
    expect(events).toEqual(['refresh']);
    host.dispose();
  });

  test('rejects invalid status controls locally without posting', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: {
      ...ready,
      payload: { ...ready.payload, features: { statusControls: true } },
    } }));
    const invalidControls = [
      [{ kind: 'button' as const, id: 'refresh', label: 'Refresh' }, { kind: 'button' as const, id: 'refresh', label: 'Again' }],
      [{ kind: 'select' as const, id: 'branch', label: 'Branch', value: 'main', options: [{ value: 'main', label: 'Main' }, { value: 'main', label: 'Again' }] }],
      [{ kind: 'select' as const, id: 'branch', label: 'Branch', value: 'missing', options: [{ value: 'main', label: 'Main' }] }],
      Array.from({ length: 5 }, (_, index) => ({ kind: 'button' as const, id: `item-${index}`, label: 'Control' })),
      [{ kind: 'button' as const, id: 'refresh', label: '' }],
    ];
    for (const controls of invalidControls) {
      await expect(host.setStatusControls(controls)).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    }
    expect(frame.posted).toHaveLength(1);
    host.dispose();
  });

  const action: HostMessage = {
    channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'action', id: 'action-1',
    payload: { kind: 'message', action: 'count', sessionId: 's1', sessionTitle: 'Session', directory: '/repo', messageId: 'm1', role: 'assistant', text: 'Hello' },
  };

  test('background action waits for the handler and its toast acknowledgement', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    host.onAction(async (item) => {
      expect(item).toEqual(action.payload);
      await host.toast({ kind: 'info', message: 'Done' });
    });
    frame.dispatch(new MessageEvent('message', { data: action }));
    await Promise.resolve();
    const toast = frame.posted.find((message) => message.type === 'toast');
    if (!toast || toast.type !== 'toast') throw new Error('Expected toast');
    expect(frame.posted.some((message) => message.type === 'action-result')).toBe(false);
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: toast.id, ok: true } }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frame.posted.at(-1)).toEqual({ channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'action-result', id: 'action-1', payload: { ok: true } });
    host.dispose();
  });

  test('missing action handlers and rejected handlers answer with bounded failures', async () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: action }));
    expect(frame.posted.at(-1)).toMatchObject({ type: 'action-result', payload: { ok: false, error: 'This extension does not handle background actions.' } });
    const removeOld = host.onAction(() => {});
    const removeCurrent = host.onAction(async () => { throw new Error('x'.repeat(GUEST_RESOLVE_ERROR_MAX + 20)); });
    removeOld();
    frame.dispatch(new MessageEvent('message', { data: action }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frame.posted.at(-1)).toMatchObject({ type: 'action-result', payload: { ok: false, error: 'x'.repeat(GUEST_RESOLVE_ERROR_MAX) } });
    removeCurrent();
    frame.dispatch(new MessageEvent('message', { data: action }));
    expect(frame.posted.at(-1)).toMatchObject({ type: 'action-result', payload: { ok: false, error: 'This extension does not handle background actions.' } });
    host.dispose();
  });

  test('disposing during an action suppresses its late result and unrelated sources never run it', async () => {
    const frame = createFrame();
    let accepted = false;
    let calls = 0;
    let finish = () => {};
    const host = connectHost({ target: frame, acceptSource: () => accepted });
    host.onAction(() => { calls++; return new Promise<void>((resolve) => { finish = resolve; }); });
    frame.dispatch(new MessageEvent('message', { data: action }));
    await Promise.resolve();
    expect(calls).toBe(0);
    accepted = true;
    frame.dispatch(new MessageEvent('message', { data: action }));
    await Promise.resolve();
    expect(calls).toBe(1);
    host.dispose();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frame.posted.some((message) => message.type === 'action-result')).toBe(false);
  });

  test('workspace subscriptions deliver an initial snapshot, unsubscribe, and propagate refusals', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    const seen: string[] = [];
    const subscription = host.onProjects((snapshot) => seen.push(snapshot.state));
    const call = guest.posted.at(-1);
    if (call?.type !== 'workspace-subscribe') throw new Error('Expected subscription');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'workspace',
      payload: { subscriptionId: call.payload.subscriptionId, snapshot: { kind: 'projects', state: 'loading', projects: [] } } } }));
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: call.id, ok: true } }));
    const stop = await subscription;
    expect(seen).toEqual(['loading']);
    stop();
    expect(guest.posted.at(-1)?.type).toBe('workspace-unsubscribe');
    const refused = host.onSessions('project', () => {});
    const next = guest.posted.at(-1);
    if (next?.type !== 'workspace-subscribe') throw new Error('Expected subscription');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: next.id, ok: false, code: 'NOT_GRANTED', error: 'Not allowed' } }));
    await expect(refused).rejects.toMatchObject({ code: 'NOT_GRANTED' });
    host.dispose();
    await expect(host.listProjects()).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });
  });
  test('sends hello and delivers ready from the parent frame only', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    expect(parent.posted[0]).toEqual({
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: 1,
      type: 'hello',
    });

    const seen: string[] = [];
    host.onReady((context) => {
      seen.push(context.directory ?? '');
    });

    guest.dispatch(new MessageEvent('message', { data: ready }));
    expect(seen).toEqual(['/repo']);

    guest.dispatch(new Event('click'));
    expect(seen).toEqual(['/repo']);

    host.dispose();
  });

  test('replays the last ready to a late listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));

    let locale = '';
    host.onReady((context) => {
      locale = context.locale;
    });
    expect(locale).toBe('en');
    host.dispose();
  });

  test('tells a locale listener the language once per change, including a late one', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const readyIn = (locale: string, directory = '/repo'): HostMessage => ({ ...ready, payload: { ...ready.payload, locale, directory } });

    const host = connectHost({ target: guest, acceptSource: () => true });
    const seen: string[] = [];
    const stop = host.onLocale?.((locale) => seen.push(locale));

    guest.dispatch(new MessageEvent('message', { data: readyIn('en') }));
    guest.dispatch(new MessageEvent('message', { data: readyIn('en', '/other') }));
    guest.dispatch(new MessageEvent('message', { data: readyIn('zh-CN') }));
    const late: string[] = [];
    const stopLate = host.onLocale?.((locale) => late.push(locale));
    expect(seen).toEqual(['en', 'zh-CN']);
    expect(late).toEqual(['zh-CN']);

    stop?.();
    stopLate?.();
    guest.dispatch(new MessageEvent('message', { data: readyIn('en') }));
    expect(seen).toEqual(['en', 'zh-CN']);
    expect(late).toEqual(['zh-CN']);
    host.dispose();
  });

  test('delivers a session push', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    const seen: Array<string | null> = [];
    host.onSession((session) => {
      seen.push(session?.title ?? null);
    });
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'session',
        payload: { session: { id: 'ses-2', title: 'Later' } },
      },
    }));
    expect(seen).toEqual(['Later']);
    host.dispose();
  });

  test('delivers the ready item and replays it to a late listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', {
      data: { ...ready, payload: { ...ready.payload, item: demoItem } },
    }));

    const seen: Array<string | null> = [];
    host.onItem((item) => {
      seen.push(item?.id ?? null);
    });
    expect(seen).toEqual(['DEMO-1']);

    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: 'item',
        payload: { item: null },
      },
    }));
    expect(seen).toEqual(['DEMO-1', null]);

    let readyItem: string | null = 'unset';
    host.onReady((context) => {
      readyItem = context.item?.id ?? null;
    });
    expect(readyItem).toBeNull();
    host.dispose();
  });

  test('replays the last directory to a late listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));

    let directory = '';
    host.onDirectory((next) => {
      directory = next ?? '';
    });
    expect(directory).toBe('/repo');
    host.dispose();
  });

  test('delivers an open-task push once and never replays it', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));

    const seen: Array<{ taskId: string; directory: string | null }> = [];
    host.onOpenTask((intent) => seen.push(intent));
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: OPENCHAMBER_SDK_API_VERSION,
        type: 'open-task',
        payload: { taskId: 'tsk_1', directory: '/repo' },
      },
    }));
    expect(seen).toEqual([{ taskId: 'tsk_1', directory: '/repo' }]);

    let late = 0;
    host.onOpenTask(() => { late += 1; });
    expect(late).toBe(0);
    host.dispose();
  });

  test('keeps lastReady current after a directory and session push', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'directory',
        payload: { directory: '/other' },
      },
    }));
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'session',
        payload: { session: { id: 'ses-9', title: 'Later' } },
      },
    }));

    let directory = '';
    let title = '';
    host.onDirectory((next) => {
      directory = next ?? '';
    });
    host.onSession((session) => {
      title = session?.title ?? '';
    });
    expect(directory).toBe('/other');
    expect(title).toBe('Later');
    host.dispose();
  });

  test('replays the last session lifecycle to a late listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));

    const seen: string[] = [];
    host.onSessionLifecycle((event) => {
      seen.push(`${event.sessionId}:${event.phase}`);
    });
    expect(seen).toEqual(['ses-1:completed']);

    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'session-lifecycle',
        payload: { sessionId: 'ses-1', phase: 'started' },
      },
    }));
    expect(seen).toEqual(['ses-1:completed', 'ses-1:started']);
    host.dispose();
  });

  test('replays the last session to a late listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));

    let title = '';
    host.onSession((session) => {
      title = session?.title ?? '';
    });
    expect(title).toBe('Hello');
    host.dispose();
  });

  test('resolves toast when the host answers ok', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    const toast = host.toast({ kind: 'info', message: 'Hello' });
    const request = parent.posted[1];
    expect(request?.type).toBe('toast');
    if (request?.type !== 'toast') {
      throw new Error('expected toast');
    }

    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: request.id,
        ok: true,
      },
    }));

    await toast;
    host.dispose();
  });

  test('rejects when the page is not framed', async () => {
    const top = createFrame();
    top.parent = top;
    const host = connectHost({ target: top });
    try {
      await host.toast({ kind: 'info', message: 'Hello' });
      throw new Error('should have rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(HostRequestError);
      if (error instanceof HostRequestError) {
        expect(error.code).toBe('HOST_UNAVAILABLE');
      }
    }
    host.dispose();
  });

  test('posts clipboard-write and compose', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    const write = host.writeClipboard('/repo');
    const compose = host.compose({ text: 'Hello from the guest' });
    const writeRequest = parent.posted[1];
    const composeRequest = parent.posted[2];
    if (writeRequest?.type !== 'clipboard-write' || composeRequest?.type !== 'compose') {
      throw new Error('expected clipboard-write and compose');
    }

    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: writeRequest.id, ok: true },
    }));
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: composeRequest.id, ok: true },
    }));
    await Promise.all([write, compose]);
    host.dispose();
  });

  test('opens the host project dialog only when the host advertises support', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    await expect(host.openProjectDialog()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(parent.posted).toHaveLength(1);
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { projectDialog: true } } } }));
    const opening = host.openProjectDialog();
    const posted = parent.posted[1];
    if (posted?.type !== 'open-project-dialog') throw new Error('expected project dialog request');
    expect('payload' in posted).toBe(false);
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true } }));
    await expect(opening).resolves.toBeUndefined();
    host.dispose();
  });

  test('shows a task detail only when the host advertises the reader', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const detail = { taskId: 'tsk_1', title: 'Issue', body: '# Heading' };
    await expect(host.openTaskDetail(detail)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { taskDetail: true } } } }));
    const opening = host.openTaskDetail(detail);
    const posted = parent.posted[1];
    if (posted?.type !== 'open-task-detail') throw new Error('expected open-task-detail');
    expect(posted.payload).toEqual(detail);
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true } }));
    await expect(opening).resolves.toBeUndefined();
    host.dispose();
  });

  test('asks for a folder only when the host advertises the picker', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    await expect(host.pickDirectory()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { nativeDirectoryPicker: true } } } }));
    const picking = host.pickDirectory();
    const posted = parent.posted[1];
    if (posted?.type !== 'pick-directory') throw new Error('expected pick-directory request');
    expect('payload' in posted).toBe(false);
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true, payload: { path: 'D:\\picked' } } }));
    await expect(picking).resolves.toEqual({ path: 'D:\\picked' });
    host.dispose();
  });

  test('lists models only when the host advertises the picker', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    await expect(host.listModels()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { modelPicker: true } } } }));
    const listing = host.listModels();
    const posted = parent.posted[1];
    if (posted?.type !== 'list-models') throw new Error('expected list-models request');
    expect('payload' in posted).toBe(false);
    const models = [{ id: 'p/m1', name: 'One', providerName: 'P' }];
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true, payload: { models, current: null } } }));
    await expect(listing).resolves.toEqual({ models, current: null });
    host.dispose();
  });

  test('opens another extension page by id', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    const opening = host.openPage('openchamber-builtin-creation');
    const posted = parent.posted[1];
    if (posted?.type !== 'open-page') throw new Error('expected open-page');
    expect(posted.payload).toEqual({ pageId: 'openchamber-builtin-creation' });

    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true },
    }));
    await expect(opening).resolves.toBeUndefined();

    const openingWithText = host.openPage('openchamber-builtin-creation', 'deck', { text: '  做一个荷塘月色的讲课 ppt  ' });
    const postedWithText = parent.posted[2];
    if (postedWithText?.type !== 'open-page') throw new Error('expected open-page');
    expect(postedWithText.payload).toEqual({
      pageId: 'openchamber-builtin-creation',
      intent: 'deck',
      text: '做一个荷塘月色的讲课 ppt',
    });
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: postedWithText.id, ok: true },
    }));
    await expect(openingWithText).resolves.toBeUndefined();
    host.dispose();
  });

  test('posts attach and close', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;

    const host = connectHost({ target: guest, acceptSource: () => true });
    const attach = host.attach({
      providerId: 'hello',
      id: 'HELLO-1',
      title: 'Sample ticket',
      url: 'https://example.com/HELLO-1',
    });
    const close = host.close();
    const attachRequest = parent.posted[1];
    const closeRequest = parent.posted[2];
    if (attachRequest?.type !== 'attach' || closeRequest?.type !== 'close') {
      throw new Error('expected attach and close');
    }

    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: attachRequest.id, ok: true },
    }));
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: closeRequest.id, ok: true },
    }));
    await Promise.all([attach, close]);
    host.dispose();
  });

  test('clamps attach title before post', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const title = 'x'.repeat(240);
    const attach = host.attach({
      providerId: 'clickup',
      id: 'abc',
      title,
      url: 'https://app.clickup.com/t/abc',
    });
    const attachRequest = parent.posted[1];
    if (attachRequest?.type !== 'attach') {
      throw new Error('expected attach');
    }
    expect(attachRequest.payload.title).toHaveLength(GUEST_ATTACH_TITLE_MAX);
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: attachRequest.id, ok: true },
    }));
    await attach;
    host.dispose();
  });

  test('posts a pull attach with author and branches', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const attach = host.attach({
      providerId: 'gitlab',
      id: '!12',
      title: 'Fix login',
      url: 'https://gitlab.com/acme/app/-/merge_requests/12',
      kind: 'pull',
      author: 'ada',
      branches: { head: 'feature', base: 'main' },
    });
    const attachRequest = parent.posted[1];
    if (attachRequest?.type !== 'attach') {
      throw new Error('expected attach');
    }
    expect(attachRequest.payload).toMatchObject({
      kind: 'pull',
      author: 'ada',
      branches: { head: 'feature', base: 'main' },
    });
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: attachRequest.id, ok: true },
    }));
    await attach;
    host.dispose();
  });

  test('posts start-session with a worktree flag', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const start = host.startSession({
      providerId: 'gitlab',
      id: '!12',
      title: 'Fix login',
      url: 'https://gitlab.com/acme/app/-/merge_requests/12',
      kind: 'pull',
      worktree: true,
    });
    const posted = parent.posted[1];
    if (posted?.type !== 'start-session') {
      throw new Error('expected start-session');
    }
    expect(posted.payload.worktree).toBe(true);
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: posted.id,
        ok: true,
        payload: { sessionId: 'ses-9', sent: 'skipped' },
      },
    }));
    expect(await start).toEqual({ sessionId: 'ses-9', sent: 'skipped' });
    host.dispose();
  });

  test('posts prompt and session-link', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const prompt = host.prompt({ text: 'Fix the login', send: true });
    const link = host.sessionLink({
      providerId: 'gitlab',
      id: '!12',
      title: 'Fix login',
      url: 'https://gitlab.com/acme/app/-/merge_requests/12',
    });
    const promptRequest = parent.posted[1];
    const linkRequest = parent.posted[2];
    if (promptRequest?.type !== 'prompt' || linkRequest?.type !== 'session-link') {
      throw new Error('expected prompt and session-link');
    }
    expect(promptRequest.payload).toEqual({ text: 'Fix the login', send: true });
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: promptRequest.id,
        ok: true,
        payload: { sent: 'sent' },
      },
    }));
    guest.dispatch(new MessageEvent('message', {
      data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: linkRequest.id, ok: true },
    }));
    expect(await prompt).toEqual({ sent: 'sent' });
    await link;
    host.dispose();
  });

  test('rejects prompt when the session is busy', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const pending = host.prompt({ text: 'Wait', send: true });
    const posted = parent.posted[1];
    if (posted?.type !== 'prompt') {
      throw new Error('expected prompt');
    }
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: posted.id,
        ok: false,
        error: 'Session is busy.',
        code: 'SESSION_BUSY',
      },
    }));
    try {
      await pending;
      throw new Error('should have rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(HostRequestError);
      if (error instanceof HostRequestError) {
        expect(error.code).toBe('SESSION_BUSY');
      }
    }
    host.dispose();
  });

  test('posts session-prompt and returns the refusal payload', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const pending = host.sessionPrompt({ sessionId: 'ses_9', text: '  Rework  ', runtimeKey: 'runtime-1' });
    const posted = parent.posted[1];
    if (posted?.type !== 'session-prompt') {
      throw new Error('expected session-prompt');
    }
    expect(posted.payload).toEqual({ sessionId: 'ses_9', text: 'Rework', runtimeKey: 'runtime-1' });
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: posted.id,
        ok: true,
        payload: { sent: 'failed', code: 'LOCATION_MISSING' },
      },
    }));
    expect(await pending).toEqual({ sent: 'failed', code: 'LOCATION_MISSING' });
    host.dispose();
  });

  test('replays connection and settings from ready', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', {
      data: {
        ...ready,
        payload: {
          ...ready.payload,
          connection: { connected: true, account: 'ada' },
          settings: { 'list-id': '123' },
        },
      },
    }));

    let account = '';
    let listId = '';
    host.onConnection((connection) => {
      account = connection.account;
    });
    host.onSettings((settings) => {
      listId = settings['list-id'] ?? '';
    });
    expect(account).toBe('ada');
    expect(listId).toBe('123');
    host.dispose();
  });

  test('resolves request with the host payload', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const pending = host.request({ method: 'GET', path: '/api/v2/user' });
    const posted = parent.posted[1];
    if (posted?.type !== 'request') {
      throw new Error('expected request');
    }
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: posted.id,
        ok: true,
        payload: { status: 200, body: '{"user":{"username":"ada"}}' },
      },
    }));
    await expect(pending).resolves.toEqual({
      status: 200,
      body: '{"user":{"username":"ada"}}',
    });
    host.dispose();
  });

  test('posts file calls and narrows their results', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const answer = (index: number, type: GuestMessage['type'], payload: object) => {
      const posted = parent.posted[index];
      if (posted?.type !== type || !('id' in posted)) {
        throw new Error(`expected ${type}`);
      }
      guest.dispatch(new MessageEvent('message', {
        data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true, payload },
      }));
      return posted;
    };
    const read = host.readFile('README.md');
    expect(answer(1, 'file-read', { content: '# hi' })).toMatchObject({ payload: { path: 'README.md' } });
    await expect(read).resolves.toEqual({ content: '# hi' });

    const write = host.writeFile('notes.txt', 'x');
    expect(answer(2, 'file-write', { written: true })).toMatchObject({ payload: { path: 'notes.txt', content: 'x' } });
    await expect(write).resolves.toEqual({ written: true });

    const list = host.listDir('.');
    answer(3, 'file-list', { entries: [{ name: 'a', kind: 'file' }] });
    await expect(list).resolves.toEqual({ entries: [{ name: 'a', kind: 'file' }] });

    const stat = host.stat('~/.config/x');
    answer(4, 'file-stat', { kind: 'missing', size: 0, mtime: 0 });
    await expect(stat).resolves.toEqual({ kind: 'missing', size: 0, mtime: 0 });

    // A wrong-shaped answer is a host refusal, not a silently wrong value.
    const mismatch = host.readFile('a');
    answer(5, 'file-read', { written: true });
    await expect(mismatch).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    host.dispose();
  });

  test('generate posts a trimmed prompt, clamps output tokens, and reads text back', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const answer = (index: number, payload: Record<string, unknown>) => {
      const posted = parent.posted[index] as { id: string; type: string; payload?: unknown };
      guest.dispatch(new MessageEvent('message', {
        data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: posted.id, ok: true, payload },
      }));
      return posted;
    };
    const generated = host.generate({ prompt: '  Summarize this  ', system: 'Be brief', maxOutputTokens: 99_999 });
    expect(answer(1, { text: 'Short.' })).toMatchObject({
      type: 'generate',
      payload: { prompt: 'Summarize this', system: 'Be brief', maxOutputTokens: GUEST_GENERATE_OUTPUT_TOKENS_MAX },
    });
    await expect(generated).resolves.toEqual({ text: 'Short.' });

    const bare = host.generate({ prompt: 'x' });
    expect(answer(2, { text: '' })).toMatchObject({ payload: { prompt: 'x' } });
    expect((parent.posted[2] as { payload: Record<string, unknown> }).payload).not.toHaveProperty('system');
    await expect(bare).resolves.toEqual({ text: '' });

    // A wrong-shaped answer (a request result) is a host refusal.
    const mismatch = host.generate({ prompt: 'y' });
    answer(3, { status: 200, body: 'nope' });
    await expect(mismatch).rejects.toMatchObject({ code: 'HOST_REJECTED' });

    await expect(host.generate({ prompt: '   ' })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.generate({ prompt: 'x'.repeat(GUEST_GENERATE_PROMPT_MAX + 1) })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(parent.posted).toHaveLength(4);
    host.dispose();
  });

  test('onLateGenerateResult listens only on a host that keeps late answers, and hands each one over', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    const listens = () => frame.posted.filter((message) => message.type === 'generate-late-listen').length;
    const results: unknown[] = [];
    const stop = host.onLateGenerateResult((result) => results.push(result));
    // No ready yet, then an older host without the feature: nothing to listen to.
    frame.dispatch(new MessageEvent('message', { data: ready }));
    expect(listens()).toBe(0);
    const supporting = { ...ready, payload: { ...ready.payload, features: { lateGenerateResults: true } } };
    frame.dispatch(new MessageEvent('message', { data: supporting }));
    expect(listens()).toBe(1);
    // Every later ready repeats it, so a host that re-attached knows again.
    frame.dispatch(new MessageEvent('message', { data: supporting }));
    expect(listens()).toBe(2);
    const late = { request: { prompt: 'Summarize' }, ok: true, result: { text: 'Short.' } };
    const failed = { request: { prompt: 'Again' }, ok: false, code: 'MODEL_FAILED', error: 'The Small Model could not complete this request.' };
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'generate-late', payload: late } }));
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'generate-late', payload: failed } }));
    expect(results).toEqual([late, failed]);
    stop();
    frame.dispatch(new MessageEvent('message', { data: supporting }));
    expect(listens()).toBe(2);
    // The host may still push after the last listener left; the answer waits for the next one.
    frame.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'generate-late', payload: late } }));
    expect(results).toHaveLength(2);
    const later: unknown[] = [];
    host.onLateGenerateResult((result) => later.push(result));
    expect(later).toEqual([late]);
    host.dispose();
  });

  test('a listener registered after ready listens at once', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { lateGenerateResults: true } } } }));
    expect(frame.posted.some((message) => message.type === 'generate-late-listen')).toBe(false);
    host.onLateGenerateResult(() => undefined);
    expect(frame.posted.filter((message) => message.type === 'generate-late-listen')).toHaveLength(1);
    host.dispose();
  });

  test('refuses a bad file path or oversized content without posting', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    await expect(host.readFile('')).rejects.toMatchObject({ code: 'BAD_PATH' });
    await expect(host.stat('x'.repeat(GUEST_FILE_PATH_MAX + 1))).rejects.toMatchObject({ code: 'BAD_PATH' });
    await expect(host.writeFile('a', 'x'.repeat(GUEST_FILE_CONTENT_MAX + 1))).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    expect(parent.posted).toHaveLength(1);
    host.dispose();
  });

  test('rejects a request with the host error code', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const pending = host.request({ method: 'GET', path: '/api/v2/user' });
    const posted = parent.posted[1];
    if (posted?.type !== 'request') {
      throw new Error('expected request');
    }
    guest.dispatch(new MessageEvent('message', {
      data: {
        channel: OPENCHAMBER_SDK_CHANNEL,
        v: 1,
        type: 'result',
        id: posted.id,
        ok: false,
        error: 'Not connected.',
        code: 'DISCONNECTED',
      },
    }));
    try {
      await pending;
      throw new Error('should have rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(HostRequestError);
      if (error instanceof HostRequestError) {
        expect(error.code).toBe('DISCONNECTED');
        expect(error.message).toBe('Not connected.');
      }
    }
    host.dispose();
  });

  test('rejects when the host stays silent past the timeout', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({
      target: guest,
      acceptSource: () => true,
      requestTimeoutMs: 5,
    });
    try {
      await host.request({ method: 'GET', path: '/api/v2/user' });
      throw new Error('should have rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(HostRequestError);
      if (error instanceof HostRequestError) {
        expect(error.code).toBe('HOST_TIMEOUT');
      }
    }
    host.dispose();
  });
});

describe('connectHost resolve and badge', () => {
  const resolveMessage = (id: string, command: string, args: string): HostMessage => ({
    channel: OPENCHAMBER_SDK_CHANNEL,
    v: OPENCHAMBER_SDK_API_VERSION,
    type: 'resolve',
    id,
    payload: { command, args },
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  test('answers resolve with the handler item, null, or an error, and refuses without a handler', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });

    guest.dispatch(new MessageEvent('message', { data: resolveMessage('r-0', 'task', '1') }));
    await flush();
    expect(parent.posted[1]).toMatchObject({ type: 'resolve-result', id: 'r-0', payload: { error: 'This extension does not resolve commands.' } });

    const seen: Array<{ command: string; args: string }> = [];
    const off = host.onResolve(async (request) => {
      seen.push(request);
      if (request.args === 'none') return null;
      if (request.args === 'boom') throw new Error('Task service is down');
      return { ...demoItem, title: `${demoItem.title} `.repeat(40) };
    });

    guest.dispatch(new MessageEvent('message', { data: resolveMessage('r-1', 'task', 'DEMO-1') }));
    guest.dispatch(new MessageEvent('message', { data: resolveMessage('r-2', 'task', 'none') }));
    guest.dispatch(new MessageEvent('message', { data: resolveMessage('r-3', 'task', 'boom') }));
    await flush();

    expect(seen).toEqual([
      { command: 'task', args: 'DEMO-1' },
      { command: 'task', args: 'none' },
      { command: 'task', args: 'boom' },
    ]);
    const answers = parent.posted.filter((message) => message.type === 'resolve-result');
    expect(answers).toHaveLength(4);
    expect(answers[1]).toMatchObject({ id: 'r-1', payload: { item: { id: 'DEMO-1', kind: 'issue' } } });
    if (answers[1]?.type === 'resolve-result' && 'item' in answers[1].payload && answers[1].payload.item) {
      expect(answers[1].payload.item.title.length).toBe(GUEST_ATTACH_TITLE_MAX);
    }
    expect(answers[2]).toMatchObject({ id: 'r-2', payload: { item: null } });
    expect(answers[3]).toMatchObject({ id: 'r-3', payload: { error: 'Task service is down' } });

    off();
    guest.dispatch(new MessageEvent('message', { data: resolveMessage('r-4', 'task', 'x') }));
    await flush();
    expect(parent.posted.at(-1)).toMatchObject({ id: 'r-4', payload: { error: 'This extension does not resolve commands.' } });
    host.dispose();
  });

  test('setBadge clamps to 0..999 and sends null to clear', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });

    const calls = [3, 5000, -2, 2.6, null].map((count) => host.setBadge(count).catch(() => undefined));
    const badges = parent.posted.filter((message) => message.type === 'badge');
    expect(badges.map((message) => (message.type === 'badge' ? message.payload.count : undefined))).toEqual([3, 999, 0, 3, null]);
    host.dispose();
    await Promise.all(calls);
  });

  test('openCommit posts a valid hash and refuses anything else locally', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const sent = host.openCommit('abcdef1').catch(() => undefined);
    await expect(host.openCommit('main')).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(parent.posted.filter((message) => message.type === 'open-commit').map((message) => (message.type === 'open-commit' ? message.payload.sha : ''))).toEqual(['abcdef1']);
    host.dispose();
    await sent;
  });

  test('openWalkthrough posts a trimmed comparison base and returns host refusal', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    try {
      await expect(host.openWalkthrough({ base: '  ' })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
      const request = host.openWalkthrough({ base: ' refs/heads/main ' });
      const sent = parent.posted.find((message) => message.type === 'open-walkthrough');
      expect(sent).toMatchObject({ payload: { base: 'refs/heads/main' } });
      if (!sent || !('id' in sent)) throw new Error('Missing walkthrough request');
      guest.dispatch(new MessageEvent('message', { data: {
        channel: OPENCHAMBER_SDK_CHANNEL, v: OPENCHAMBER_SDK_API_VERSION,
        type: 'result', id: sent.id, ok: false, code: 'UNSUPPORTED', error: 'Unavailable here',
      } }));
      await expect(request).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    } finally {
      host.dispose();
    }
  });

  test('setHeight sends whole pixels within the wire range', async () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });

    const calls = [180, 12.2, -5, 50_000, Number.NaN].map((height) => host.setHeight(height).catch(() => undefined));
    const sizes = parent.posted.filter((message) => message.type === 'resize');
    expect(sizes.map((message) => (message.type === 'resize' ? message.payload.height : undefined))).toEqual([180, 13, 0, 10_000, 0]);
    host.dispose();
    await Promise.all(calls);
  });

  test('replays a message item to a late onItem listener', () => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    const messageItem = {
      kind: 'message' as const,
      action: 'create-task',
      sessionId: 'ses-1',
      sessionTitle: 'Hello',
      directory: '/repo',
      messageId: 'msg-1',
      role: 'assistant' as const,
      text: 'Do the thing.',
    };
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, item: messageItem } } }));
    const seen: unknown[] = [];
    host.onItem((item) => seen.push(item));
    expect(seen).toEqual([messageItem]);
    host.dispose();
  });

  test('shells subscriptions, output reads, and stops use the wire contract', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    const seen: string[] = [];
    const subscription = host.onRunningShells({ kind: 'session', sessionId: 'ses_1' }, (snapshot) => seen.push(snapshot.scope.kind));
    const call = guest.posted.at(-1);
    if (call?.type !== 'shells-subscribe') throw new Error('Expected subscription');
    expect(call.payload.scope).toEqual({ kind: 'session', sessionId: 'ses_1' });
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'shells', payload: { subscriptionId: call.payload.subscriptionId, snapshot: { kind: 'shells', scope: { kind: 'session', sessionId: 'ses_1' }, shells: [], ended: [] } } } }));
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: call.id, ok: true } }));
    const stop = await subscription;
    expect(seen).toEqual(['session']);
    stop();
    expect(guest.posted.at(-1)?.type).toBe('shells-unsubscribe');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'shells', payload: { subscriptionId: call.payload.subscriptionId, snapshot: { kind: 'shells', scope: { kind: 'session', sessionId: 'ses_1' }, shells: [], ended: [] } } } }));
    expect(seen).toEqual(['session']);

    const outputPromise = host.readShellOutput('sh_1', { cursor: 10, tailBytes: 1024 });
    const outputCall = guest.posted.at(-1);
    if (outputCall?.type !== 'shell-output') throw new Error('Expected output call');
    expect(outputCall.payload).toEqual({ shellId: 'sh_1', cursor: 10, tailBytes: 1024 });
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: outputCall.id, ok: true, payload: { output: 'tick', cursor: 14, skipped: false } } }));
    await expect(outputPromise).resolves.toEqual({ output: 'tick', cursor: 14, skipped: false });

    const stopPromise = host.stopShell('sh_1');
    const stopCall = guest.posted.at(-1);
    if (stopCall?.type !== 'shell-stop') throw new Error('Expected stop call');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: stopCall.id, ok: true, payload: { stopped: true } } }));
    await expect(stopPromise).resolves.toEqual({ stopped: true });

    await expect(host.readShellOutput('')).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    host.dispose();
  });

  test('project and global shell scopes post their scope and reject empty identities', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    const globalSubscription = host.onRunningShells({ kind: 'global' }, () => {});
    const globalCall = guest.posted.at(-1);
    if (globalCall?.type !== 'shells-subscribe') throw new Error('Expected subscription');
    expect(globalCall.payload.scope).toEqual({ kind: 'global' });
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: globalCall.id, ok: true } }));
    await globalSubscription;
    const projectSubscription = host.onRunningShells({ kind: 'project', projectId: 'p1' }, () => {});
    const projectCall = guest.posted.at(-1);
    if (projectCall?.type !== 'shells-subscribe') throw new Error('Expected subscription');
    expect(projectCall.payload.scope).toEqual({ kind: 'project', projectId: 'p1' });
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: projectCall.id, ok: true } }));
    await projectSubscription;
    await expect(host.onRunningShells({ kind: 'project', projectId: '' }, () => {})).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.onRunningShells({ kind: 'session', sessionId: ' ' }, () => {})).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    host.dispose();
  });

  test('readShellOutput refuses out-of-range options before posting', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    await expect(host.readShellOutput('sh_1', { cursor: -1 })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.readShellOutput('sh_1', { cursor: 1.5 })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.readShellOutput('sh_1', { tailBytes: 0 })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.readShellOutput('sh_1', { tailBytes: GUEST_SHELL_OUTPUT_TAIL_MAX + 1 })).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(guest.posted).toHaveLength(1);
    host.dispose();
  });

  test('session activities require the advertised feature before posting anything', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: ready }));
    await expect(host.onSessionActivities(['ses_1'], () => {})).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(guest.posted.filter((message) => message.type === 'session-activities-subscribe' || message.type === 'session-activities-unsubscribe')).toEqual([]);
    host.dispose();
  });

  test('session activities subscribe, push, stop, and validate identifiers', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { sessionActivities: true } } } }));
    const seen: string[][] = [];
    const pending = host.onSessionActivities(['ses_1', 'ses_2'], (snapshot) => seen.push(Object.keys(snapshot.activities)));
    const call = guest.posted.at(-1);
    if (call?.type !== 'session-activities-subscribe') throw new Error('Expected subscription');
    expect(call.payload.sessionIds).toEqual(['ses_1', 'ses_2']);
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'session-activities', payload: { subscriptionId: call.payload.subscriptionId, snapshot: { kind: 'session-activities', activities: { ses_1: 'workflow' } } } } }));
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: call.id, ok: true } }));
    const stop = await pending;
    expect(seen).toEqual([['ses_1']]);
    stop();
    expect(guest.posted.at(-1)).toMatchObject({ type: 'session-activities-unsubscribe', payload: { subscriptionId: call.payload.subscriptionId } });
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'session-activities', payload: { subscriptionId: call.payload.subscriptionId, snapshot: { kind: 'session-activities', activities: {} } } } }));
    expect(seen).toEqual([['ses_1']]);

    const beforeInvalid = guest.posted.length;
    await expect(host.onSessionActivities([], () => {})).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.onSessionActivities([' '], () => {})).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.onSessionActivities(Array.from({ length: GUEST_SESSION_ACTIVITIES_MAX + 1 }, (_, index) => `s${index}`), () => {})).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(guest.posted).toHaveLength(beforeInvalid);

    const alive = host.onSessionActivities(['ses_1'], () => {});
    const aliveCall = guest.posted.at(-1);
    if (aliveCall?.type !== 'session-activities-subscribe') throw new Error('Expected subscription');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: aliveCall.id, ok: true } }));
    await alive;
    host.dispose();
    expect(guest.posted.at(-1)).toMatchObject({ type: 'session-activities-unsubscribe', payload: { subscriptionId: aliveCall.payload.subscriptionId } });
  });

  test('a failed session activities subscribe removes the listener and releases the host side', async () => {
    const guest = createFrame();
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features: { sessionActivities: true } } } }));
    const pending = host.onSessionActivities(['ses_1'], () => {});
    const call = guest.posted.at(-1);
    if (call?.type !== 'session-activities-subscribe') throw new Error('Expected subscription');
    guest.dispatch(new MessageEvent('message', { data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: call.id, ok: false, code: 'HOST_REJECTED', error: 'no' } }));
    await expect(pending).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(guest.posted.at(-1)).toMatchObject({ type: 'session-activities-unsubscribe', payload: { subscriptionId: call.payload.subscriptionId } });
    host.dispose();
  });
});

describe('bytes between a panel and its service', () => {
  const open = (features?: { serviceBytes: true }) => {
    const parent = createFrame();
    const guest = createFrame();
    guest.parent = parent.parent;
    const host = connectHost({ target: guest, acceptSource: () => true });
    guest.dispatch(new MessageEvent('message', { data: { ...ready, payload: { ...ready.payload, features } } }));
    const answer = (payload: GuestRequestResult | GuestServiceBytesResult) => {
      const request = parent.posted.at(-1);
      if (request?.type !== 'service-request') throw new Error('expected service-request');
      guest.dispatch(new MessageEvent('message', {
        data: { channel: OPENCHAMBER_SDK_CHANNEL, v: 1, type: 'result', id: request.id, ok: true, payload },
      }));
      return request;
    };
    return { parent, host, answer };
  };

  test('a host that moves text only refuses bytes instead of dropping them', async () => {
    const { parent, host, answer } = open();
    await expect(host.serviceRequest({ method: 'PUT', path: '/import', bytes: new Uint8Array([1, 2]) }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(host.serviceRequest({ method: 'GET', path: '/export', responseType: 'bytes' }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(parent.posted.filter((message) => message.type === 'service-request')).toEqual([]);
    const text = host.serviceRequest({ method: 'GET', path: '/list' });
    answer({ status: 200, body: '[]' });
    expect(await text).toEqual({ status: 200, body: '[]' });
    host.dispose();
  });

  test('bytes go to the host as given and the answer comes back as bytes', async () => {
    const { host, answer } = open({ serviceBytes: true });
    const zip = new Uint8Array([80, 75, 3, 4, 0, 255]);
    const upload = host.serviceRequest({ method: 'PUT', path: '/import', bytes: zip });
    expect(answer({ status: 201, body: '{"ok":true}' }).payload.bytes).toBe(zip);
    expect(await upload).toEqual({ status: 201, body: '{"ok":true}' });

    const download = host.serviceRequest({ method: 'GET', path: '/export', responseType: 'bytes' });
    answer({ status: 200, bytes: zip });
    expect((await download).bytes).toEqual(zip);

    const mismatched = host.serviceRequest({ method: 'GET', path: '/export', responseType: 'bytes' });
    answer({ status: 200, body: 'text' });
    await expect(mismatched).rejects.toMatchObject({ code: 'HOST_REJECTED' });
    host.dispose();
  });

  test('bytes the host would drop are refused before they are sent', async () => {
    const { parent, host } = open({ serviceBytes: true });
    await expect(host.serviceRequest({ method: 'PUT', path: '/import', bytes: new Uint8Array(GUEST_SERVICE_BYTES_MAX + 1) }))
      .rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    await expect(host.serviceRequest({ method: 'PUT', path: '/import', bytes: new Uint8Array(1), body: 'x' }))
      .rejects.toMatchObject({ code: 'HOST_REJECTED' });
    await expect(host.serviceRequest({ method: 'GET', path: '/import', bytes: new Uint8Array(1) }))
      .rejects.toMatchObject({ code: 'HOST_REJECTED' });
    expect(parent.posted.filter((message) => message.type === 'service-request')).toEqual([]);
    host.dispose();
  });
});

describe('reportPageDirty', () => {
  const pageReady = (features?: HostReadyContext['features']): HostMessage => ({
    ...ready,
    payload: { ...ready.payload, surface: 'page', features },
  });
  const dirtyPosts = (posted: GuestMessage[]) => posted.filter((message) => message.type === 'page-dirty');

  test('posts normalized page-dirty messages when feature-gated and deduplicates identical states', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: pageReady({ pageDirtyGuard: true }) }));

    host.reportPageDirty({ dirty: true, reason: '  Draft\n\u202eform  ' });
    host.reportPageDirty({ dirty: true, reason: 'Draft form' });
    host.reportPageDirty({ dirty: true, reason: 'x'.repeat(GUEST_PAGE_DIRTY_REASON_MAX + 50) });
    host.reportPageDirty({ dirty: false, reason: 'ignored when clean' });
    host.reportPageDirty({ dirty: false });

    expect(dirtyPosts(frame.posted).map((message) => message.payload)).toEqual([
      { dirty: true, reason: 'Draft form' },
      { dirty: true, reason: 'x'.repeat(GUEST_PAGE_DIRTY_REASON_MAX) },
      { dirty: false },
    ]);
    host.dispose();
  });

  test('degrades silently on older hosts and drops pre-ready reports when unsupported', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    host.reportPageDirty({ dirty: true, reason: 'before ready' });
    frame.dispatch(new MessageEvent('message', { data: pageReady({}) }));
    host.reportPageDirty({ dirty: true, reason: 'after ready' });
    expect(dirtyPosts(frame.posted)).toEqual([]);
    host.dispose();
  });

  test('flushes the latest pre-ready report including a final clean state once ready advertises support', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    host.reportPageDirty({ dirty: true, reason: 'step 1' });
    host.reportPageDirty({ dirty: false });
    expect(dirtyPosts(frame.posted)).toEqual([]);
    frame.dispatch(new MessageEvent('message', { data: pageReady({ pageDirtyGuard: true }) }));
    expect(dirtyPosts(frame.posted).map((message) => message.payload)).toEqual([{ dirty: false }]);
    host.dispose();
  });

  test('resets deduplication if ready drops pageDirtyGuard and stops posting after dispose', () => {
    const frame = createFrame();
    const host = connectHost({ target: frame, acceptSource: () => true });
    frame.dispatch(new MessageEvent('message', { data: pageReady({ pageDirtyGuard: true }) }));
    host.reportPageDirty({ dirty: true });
    frame.dispatch(new MessageEvent('message', { data: pageReady({}) }));
    host.reportPageDirty({ dirty: true });
    frame.dispatch(new MessageEvent('message', { data: pageReady({ pageDirtyGuard: true }) }));
    host.reportPageDirty({ dirty: true });
    host.dispose();
    host.reportPageDirty({ dirty: false });
    expect(dirtyPosts(frame.posted).map((message) => message.payload)).toEqual([{ dirty: true }, { dirty: true }]);
  });
});
