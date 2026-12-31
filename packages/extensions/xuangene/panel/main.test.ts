// The dialog is driven through the real guest protocol: the panel bundle runs in
// happy-dom and the host answers like PluginPane does. These cases are the ones
// that used to need a real machine: a loading snapshot landing late, a failed
// read, and a directory only known from a finished task.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Window } from '../../../ui/node_modules/happy-dom/lib/index.js';
import { guestMessageSchema } from '../../../sdk/src/schemas.ts';
import type { GuestLoadState, GuestMessage, GuestModelOption, GuestProject, GuestSessionActivitiesSnapshot, GuestTaskDetail, HostMessage, HostReadyContext, HostResultPayload, StartSessionRequest, StartSessionResult } from '../../../sdk/src/index.ts';
import { jsonRow, parseJson, type JsonRow, type JsonValue } from '../shared/json.ts';
import type { RoleItem } from './tasks.ts';

const T5 = 'D:\\cq\\work\\code\\testCode\\t5';

const windows: Window[] = [];
const context: HostReadyContext = {
  locale: 'zh-CN', directory: null, session: null, surface: 'page', connection: { connected: false, account: '' }, settings: {}, item: null,
  theme: { mode: 'light', tokens: {
    background: '#fff', elevated: '#fff', foreground: '#111', muted: '#666', subtle: '#eee', border: '#ccc', hover: '#eee',
    selection: '#ddd', focus: '#444', primary: '#444', font: 'sans-serif', mutedSurface: '#eee', elevatedForeground: '#111',
    active: '#ddd', selectionForeground: '#111', primaryForeground: '#fff', primaryText: '#444', successText: '#444',
    warningText: '#444', errorText: '#444', infoText: '#444', success: '#444', warning: '#444', error: '#444', info: '#444', mono: 'monospace', radius: '8px',
  } },
};
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const pendingTask = (directory: string | null) => ({
  taskId: 'tsk_pending',
  issueTitle: '目录测试',
  directory,
  createdAt: '2026-12-02T00:00:00Z',
});

/** Only the show-payload fields a handoff case needs to override. */
type ShowTaskOverrides = { project?: unknown; workflowName?: string | null };

const mountPanel = async (options: { state: GuestLoadState; projects: GuestProject[]; tasks?: unknown[]; running?: unknown[]; pending?: unknown[]; roles?: unknown[]; workspaces?: unknown[]; daemonName?: string | null; daemonStatus?: string; features?: HostReadyContext['features']; models?: GuestModelOption[]; context?: string; showTask?: ShowTaskOverrides; bindOk?: boolean; directoryKind?: string; status?: unknown; release?: unknown; job?: unknown; storage?: Record<string, JsonValue>; releasePending?: boolean; storageFail?: boolean; autostartOk?: boolean; activities?: GuestSessionActivitiesSnapshot['activities']; openSession?: 'hold' | { code: 'HOST_UNAVAILABLE' | 'NO_SESSION' | 'NOT_FOUND' | 'REQUEST_FAILED' | 'HOST_REJECTED' }; cliIdentity?: JsonRow; cliHandoff?: JsonRow; identityProbe?: JsonRow; respondService?: (method: string, path: string, body: JsonRow | null) => JsonRow | null; failService?: (method: string, path: string) => string | null; holdIdentity?: boolean; holdInviteAction?: boolean; setupJobId?: string; jobFor?: (id: string) => JsonRow | null | undefined; taskEvents?: (path: string, respond: (body: JsonRow) => void) => void; startSession?: (request: StartSessionRequest) => StartSessionResult }) => {
  const bundle = await Bun.build({
    entrypoints: [fileURLToPath(new URL('./main.ts', import.meta.url))],
    target: 'browser', format: 'iife', write: false,
    plugins: [{
      name: 'public-sdk-entrypoints',
      setup(build) {
        build.onResolve({ filter: /^@openchamber\/sdk(?:\/ui)?$/ }, ({ path }) => ({
          path: fileURLToPath(new URL(`../../../sdk/src/${path.endsWith('/ui') ? 'ui/index.ts' : 'index.ts'}`, import.meta.url)),
        }));
      },
    }],
  });
  expect(bundle.success).toBe(true);
  const script = bundle.outputs[0];
  if (!script) throw new Error('Missing xuangene bundle');

  const parent = new Window();
  const window = new Window({ settings: { disableJavaScriptEvaluation: false } });
  windows.push(window, parent);
  Object.defineProperty(window, 'parent', { value: parent });
  window.document.body.innerHTML = '<div id="root"></div>';

  let state: GuestLoadState = options.state;
  let projects: GuestProject[] = options.projects;
  let tasksPayload = options.workspaces
    ? { workspaces: options.workspaces }
    : {
      daemon: { status: options.daemonStatus ?? 'online', name: options.daemonName ?? null },
      roles: options.roles ?? [],
      pending: options.pending ?? [pendingTask(null)],
      claimed: [], running: options.running ?? [], completed: options.tasks ?? [],
    };
  let statusPayload: JsonRow | null = jsonRow(options.status) ?? null;
  let releasePayload: JsonRow | null = jsonRow(options.release) ?? null;
  let jobPayload: JsonRow | null = jsonRow(options.job) ?? null;
  const storageValues = new Map<string, JsonValue>();
  for (const [key, value] of Object.entries(options.storage ?? {})) storageValues.set(key, value);
  const storageSets: Array<{ key: string; value: JsonValue; scope: string | undefined }> = [];
  let subscription = '';
  let activitySubscription = '';
  let activityIds: string[] = [];
  let activities: GuestSessionActivitiesSnapshot['activities'] = { ...(options.activities ?? {}) };
  const activitySubscribes: string[][] = [];
  const activityUnsubscribes: string[] = [];
  const started: StartSessionRequest[] = [];
  const details: GuestTaskDetail[] = [];
  const requests: string[] = [];
  const posts: string[] = [];
  const opened: string[] = [];
  const openedUrls: string[] = [];
  const toasts: string[] = [];
  const toastKinds: Array<{ message: string; kind: string }> = [];
  const hostRequests: JsonRow[] = [];
  const serviceCalls: Array<{ method: string; path: string; body: JsonRow | null }> = [];
  let heldHost: Extract<GuestMessage, { type: 'request' }> | null = null;
  let heldOpenSession: Extract<GuestMessage, { type: 'open-session' }> | null = null;
  let holdTasksNow = false;
  const heldTasks: Extract<GuestMessage, { type: 'service-request' }>[] = [];
  let heldInviteAction: Extract<GuestMessage, { type: 'service-request' }> | null = null;
  let logOpens = 0;
  const send = (message: HostMessage) => window.dispatchEvent(new window.MessageEvent('message', { source: parent, data: message }));
  const reply = (message: GuestMessage, payload?: HostResultPayload) => {
    if (!('id' in message)) throw new Error('Cannot reply to hello');
    send({ channel: 'openchamber.sdk', v: 1, type: 'result', id: message.id, ok: true, payload });
  };
  const publishProjects = () => {
    if (!subscription) return;
    send({ channel: 'openchamber.sdk', v: 1, type: 'workspace', payload: { subscriptionId: subscription, snapshot: { kind: 'projects', state, projects } } });
  };

  const publishActivities = () => {
    if (!activitySubscription) return;
    const snapshot: GuestSessionActivitiesSnapshot['activities'] = {};
    for (const id of activityIds) {
      const activity = activities[id];
      if (activity) snapshot[id] = activity;
    }
    send({ channel: 'openchamber.sdk', v: 1, type: 'session-activities', payload: { subscriptionId: activitySubscription, snapshot: { kind: 'session-activities', activities: snapshot } } });
  };

  spyOn(parent, 'postMessage').mockImplementation((data) => {
    const message = guestMessageSchema.parse(data);
    queueMicrotask(() => {
      if (message.type === 'session-activities-subscribe') {
        activitySubscription = message.payload.subscriptionId;
        activityIds = [...message.payload.sessionIds];
        activitySubscribes.push([...message.payload.sessionIds]);
        reply(message);
        publishActivities();
        return;
      }
      if (message.type === 'session-activities-unsubscribe') {
        activityUnsubscribes.push(message.payload.subscriptionId);
        if (activitySubscription === message.payload.subscriptionId) {
          activitySubscription = '';
          activityIds = [];
        }
        reply(message);
        return;
      }
      if (message.type === 'workspace-subscribe' && message.payload.query.kind === 'projects') {
        subscription = message.payload.subscriptionId;
        reply(message);
        publishProjects();
        return;
      }
      if (message.type === 'open-task-detail') {
        details.push(message.payload);
        reply(message);
        return;
      }
      if (message.type === 'open-logs') {
        logOpens += 1;
        reply(message);
        return;
      }
      if (message.type === 'toast') {
        toasts.push(message.payload.message);
        toastKinds.push({ message: message.payload.message, kind: message.payload.kind });
        reply(message);
        return;
      }
      if (message.type === 'open-url') {
        openedUrls.push(message.payload.url);
        reply(message);
        return;
      }
      if (message.type === 'request') {
        const payload = message.payload;
        hostRequests.push(payload);
        const path = payload.path;
        if (options.holdIdentity === true && path === '/api/xuangene/cli-identity' && !heldHost) {
          heldHost = message;
          return;
        }
        if (path === '/api/xuangene/cli-identity') {
          reply(message, { status: 200, body: JSON.stringify(options.cliIdentity ?? { status: 'signed-out' }) });
        } else if (path === '/api/xuangene/cli-handoff') {
          reply(message, { status: 200, body: JSON.stringify(options.cliHandoff ?? { status: 'unavailable' }) });
        } else {
          reply(message, { status: 404, body: '{}' });
        }
        return;
      }
      if (message.type === 'list-models') {
        reply(message, { models: options.models ?? [], current: null });
        return;
      }
      if (message.type === 'start-session') {
        started.push(message.payload);
        reply(message, options.startSession ? options.startSession(message.payload) : { sessionId: 'ses_model', sent: 'sent' });
        return;
      }
      if (message.type === 'pick-directory') {
        reply(message, { path: 'D:\\picked\\dir' });
        return;
      }
      if (message.type === 'open-session') {
        opened.push(message.payload.sessionId);
        if (options.openSession === 'hold') {
          heldOpenSession = message;
          return;
        }
        if (options.openSession && options.openSession !== 'hold') {
          send({ channel: 'openchamber.sdk', v: 1, type: 'result', id: message.id, ok: false, code: options.openSession.code, error: 'open failed' });
          return;
        }
        reply(message);
        return;
      }
      if (message.type === 'storage') {
        const op = message.payload.op;
        if (op === 'get') {
          const key = message.payload.key;
          reply(message, storageValues.has(key)
            ? { storage: true, op, found: true, value: storageValues.get(key) }
            : { storage: true, op, found: false });
        } else {
          if (op === 'set' && options.storageFail) {
            if ('id' in message) {
              send({ channel: 'openchamber.sdk', v: 1, type: 'result', id: message.id, ok: false, code: 'STORAGE_FAILED', error: 'nope' });
            }
            return;
          }
          if (op === 'set') {
            storageValues.set(message.payload.key, message.payload.value);
            storageSets.push({ key: message.payload.key, value: message.payload.value, scope: message.payload.scope });
          }
          reply(message, { storage: true, op });
        }
        return;
      }
      if (message.type === 'service-request') {
        const path = message.payload.path;
        requests.push(path);
        const isPost = message.payload.method === 'POST';
        if (isPost) posts.push(path);
        const body = message.payload.body ? jsonRow(parseJson(message.payload.body)) : null;
        serviceCalls.push({ method: message.payload.method, path, body });
        const failMessage = options.failService?.(message.payload.method, path);
        if (failMessage) {
          if ('id' in message) {
            send({ channel: 'openchamber.sdk', v: 1, type: 'result', id: message.id, ok: false, code: 'REQUEST_FAILED', error: failMessage });
          }
          return;
        }
        if (
          isPost && options.holdInviteAction && !heldInviteAction
          && (path === '/workspace/invites/accept' || path === '/workspace/invites/decline')
        ) {
          heldInviteAction = message;
          return;
        }
        const custom = options.respondService?.(message.payload.method, path, body);
        if (custom) {
          reply(message, { status: 200, body: JSON.stringify(custom) });
          return;
        }
        if (path.startsWith('/task/events') && options.taskEvents) {
          options.taskEvents(path, (payload) => reply(message, { status: 200, body: JSON.stringify(payload) }));
          return;
        }
        if (path === '/identity') {
          reply(message, { status: 200, body: JSON.stringify(options.identityProbe ?? { ok: true, authenticated: false, code: 'identity_required' }) });
          return;
        }
        if (path === '/identity/login') {
          reply(message, { status: 200, body: JSON.stringify({ ok: true, identity: { authenticated: true } }) });
          return;
        }
        if (isPost && path.startsWith('/autostart/')) {
          const fail = options.autostartOk === false;
          if (!fail && statusPayload) {
            statusPayload = { ...statusPayload, autostart: { state: path === '/autostart/enable' ? 'enabled' : 'disabled' } };
          }
          reply(message, fail
            ? { status: 500, body: JSON.stringify({ ok: false, code: 'autostart-failed' }) }
            : { status: 200, body: JSON.stringify({ ok: true }) });
          return;
        }
        if (isPost && (path === '/install' || path === '/reinstall' || path === '/setup' || path === '/update')) {
          const jobId = path === '/setup' ? (options.setupJobId ?? 'job_new') : 'job_new';
          reply(message, { status: 200, body: JSON.stringify({ ok: true, jobId }) });
          return;
        }
        if (isPost && path.endsWith('/cancel')) {
          reply(message, { status: 200, body: JSON.stringify({ ok: true }) });
          return;
        }
        if (path === '/status') {
          reply(message, { status: 200, body: JSON.stringify(statusPayload ?? { ok: true, binary: { path: 'xuangene', installedVersion: '1.0.0' }, running: { running: true, state: 'running' } }) });
        } else if (path.startsWith('/job/')) {
          const id = path.slice('/job/'.length);
          const customJob = options.jobFor?.(id);
          reply(message, { status: 200, body: JSON.stringify(customJob ?? jobPayload ?? { ok: true, state: 'running', phase: 'script' }) });
        } else if (path === '/tasks') {
          if (holdTasksNow) {
            heldTasks.push(message);
            return;
          }
          reply(message, { status: 200, body: JSON.stringify({ ok: true, payload: tasksPayload }) });
        } else if (path.startsWith('/task/show')) {
          reply(message, { status: 200, body: JSON.stringify({ ok: true, payload: {
            taskId: 'tsk_pending', issueTitle: '目录测试', directory: null, project: { title: 'T5' }, context: { text: options.context ?? '任务正文' },
            ...options.showTask,
          } }) });
        } else if (path === '/task/claim') {
          reply(message, { status: 200, body: JSON.stringify({ ok: true, payload: { issueId: 'iss_model' } }) });
        } else if (path === '/task/bind') {
          reply(message, { status: 200, body: JSON.stringify({ ok: options.bindOk !== false }) });
        } else if (path === '/fs/stat') {
          // A failed request must stay "unknown": the panel must not turn a
          // service hiccup into a repair button.
          if (options.directoryKind === 'error') {
            if ('id' in message) {
              send({ channel: 'openchamber.sdk', v: 1, type: 'result', id: message.id, ok: false, code: 'NOT_GRANTED', error: 'stat failed' });
            }
            return;
          }
          reply(message, { status: 200, body: JSON.stringify({ ok: true, kind: options.directoryKind ?? 'directory' }) });
        } else if (path === '/release/check') {
          // Leave it unanswered to model "the first check has not landed yet".
          if (options.releasePending) return;
          reply(message, { status: 200, body: JSON.stringify(releasePayload ?? { ok: true, update_available: false }) });
        } else if (path === '/logs') {
          reply(message, { status: 200, body: '' });
        } else {
          reply(message, { status: 404, body: '{}' });
        }
        return;
      }
    });
  });

  runInNewContext(await script.text(), {
    window, document: window.document, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement, HTMLStyleElement: window.HTMLStyleElement,
    MessageEvent: window.MessageEvent, Image: window.Image, console, URL, TextEncoder, crypto, performance,
    setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    ResizeObserver: window.ResizeObserver,
  });
  const readyPayload = { ...context };
  if (options.features) readyPayload.features = options.features;
  send({ channel: 'openchamber.sdk', v: 1, type: 'ready', payload: readyPayload });
  for (let index = 0; index < 8; index++) await tick();

  return {
    window,
    document: window.document,
    started,
    details,
    requests,
    posts,
    opened,
    openedUrls,
    toasts,
    toastKinds,
    hostRequests,
    serviceCalls,
    storageSets,
    releaseInviteAction: (override?: JsonRow) => {
      const held = heldInviteAction;
      heldInviteAction = null;
      if (!held) return;
      const custom = override ?? options.respondService?.(held.payload.method, held.payload.path, held.payload.body ? jsonRow(parseJson(held.payload.body)) : null)
        ?? { ok: false, code: 'server' };
      reply(held, { status: 200, body: JSON.stringify(custom) });
    },
    releaseHostRequest: () => {
      const held = heldHost;
      heldHost = null;
      if (held) reply(held, { status: 200, body: JSON.stringify(options.cliIdentity ?? { status: 'signed-out' }) });
    },
    releaseOpenSession: () => {
      const held = heldOpenSession;
      heldOpenSession = null;
      if (held) reply(held);
    },
    get logOpens() { return logOpens; },
    setJob: (next: JsonRow) => { jobPayload = next; },
    setStatus: (next: JsonRow, release?: JsonRow) => {
      statusPayload = next;
      if (release !== undefined) releasePayload = release;
    },
    openTask: (taskId: string, directory: string | null) => send({
      channel: 'openchamber.sdk', v: 1, type: 'open-task', payload: { taskId, directory },
    }),
    setSnapshot: (nextState: GuestLoadState, nextProjects: GuestProject[] = []) => {
      state = nextState;
      projects = nextProjects;
      publishProjects();
    },
    setTasks: (workspaces: unknown[]) => { tasksPayload = { workspaces }; },
    setPending: (pending: unknown[]) => { tasksPayload = { daemon: { status: 'online' }, roles: [], pending, claimed: [], running: [], completed: [] }; },
    holdTasks: () => { holdTasksNow = true; },
    releaseTasks: () => {
      holdTasksNow = false;
      for (const held of heldTasks.splice(0)) {
        reply(held, { status: 200, body: JSON.stringify({ ok: true, payload: tasksPayload }) });
      }
    },
    setActivities: (next: GuestSessionActivitiesSnapshot['activities']) => { activities = { ...next }; publishActivities(); },
    activitySubscribes,
    activityUnsubscribes,
    get activityIds() { return [...activityIds]; },
    setLocale: (locale: string) => send({ channel: 'openchamber.sdk', v: 1, type: 'ready', payload: { ...context, locale } }),
  };
};

const takeButton = (document: Document): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((button) => button.textContent === '接手');
  if (!found) throw new Error('Missing take button');
  return found;
};

const mustFind = <T extends Element>(root: ParentNode, selector: string): T => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
};

/** The workflow card starts open; cases that fold it call this to return. */
const expandWorkflows = (document: Document): void => {
  const head = document.querySelector<HTMLButtonElement>('.rhead');
  if (head?.getAttribute('aria-expanded') === 'false') head.click();
};

/** In a multi-workspace card each workspace starts collapsed; open the first. */
const expandWorkspace = (document: Document): void => {
  const head = document.querySelector<HTMLButtonElement>('.whead');
  if (head?.getAttribute('aria-expanded') === 'false') head.click();
};

const directoryInput = (document: Document): HTMLInputElement => {
  const found = document.querySelector<HTMLInputElement>('.field input');
  if (!found) throw new Error('Missing directory input');
  return found;
};

afterEach(async () => {
  for (const window of windows.splice(0)) await window.happyDOM.close();
});

describe('handoff directory picker', () => {
  test('快照后到时下拉自动出现，正在输入的文本框不丢焦点、不丢字', async () => {
    const panel = await mountPanel({ state: 'loading', projects: [] });
    takeButton(panel.document).click();
    for (let index = 0; index < 6; index++) await tick();

    const dialog = panel.document.querySelector('.dlg');
    if (!dialog) throw new Error('Missing dialog');
    // A loading snapshot is not "no projects": no hint yet, and no dropdown.
    expect(dialog.querySelector('select')).toBe(null);
    expect(panel.document.body.textContent).not.toContain('还没有已注册项目');

    const input = directoryInput(panel.document);
    input.focus();
    input.value = 'D:\\typed\\now';
    input.dispatchEvent(new panel.window.Event('input'));
    expect(panel.document.activeElement).toBe(input);

    panel.setSnapshot('ready', [{ id: 'p1', name: 'T5', directory: T5 }]);
    for (let index = 0; index < 6; index++) await tick();

    const select = panel.document.querySelector<HTMLSelectElement>('.dlg select');
    if (!select) throw new Error('Picker did not appear after the snapshot');
    const labels = [...select.options].map((option) => option.textContent);
    expect(labels).toContain(`T5 — ${T5}`);
    expect(panel.document.activeElement).toBe(input);
    expect(input.value).toBe('D:\\typed\\now');
  });

  test('读取失败与真的没有项目是两条提示，文本框仍可提交', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    takeButton(panel.document).click();
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.document.body.textContent).toContain('这台机器还没有已注册项目，直接填路径');

    panel.setSnapshot('error');
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.document.body.textContent).toContain('项目列表读取失败，直接填路径也能接手');
    expect(panel.document.querySelector('.dlg select')).toBe(null);

    const input = directoryInput(panel.document);
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    const confirm = [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')].find((button) => button.textContent === '确定');
    expect(confirm?.disabled).toBe(false);
  });

  test('只有宿主报了能力位才出现「浏览…」，选完写回输入框', async () => {
    const plain = await mountPanel({ state: 'ready', projects: [] });
    takeButton(plain.document).click();
    for (let index = 0; index < 6; index++) await tick();
    expect(plain.document.querySelector('.field button')).toBe(null);

    const capable = await mountPanel({ state: 'ready', projects: [], features: { nativeDirectoryPicker: true } });
    takeButton(capable.document).click();
    for (let index = 0; index < 6; index++) await tick();
    const browse = [...capable.document.querySelectorAll<HTMLButtonElement>('.field button')]
      .find((button) => button.textContent === '浏览…');
    if (!browse) throw new Error('Missing browse button');
    browse.click();
    for (let index = 0; index < 6; index++) await tick();
    expect(directoryInput(capable.document).value).toBe('D:\\picked\\dir');
  });

  test('选中模型后建会话传 provider/model，不选则不带 model 字段', async () => {
    const models: GuestModelOption[] = [
      { id: 'alpha/one', name: 'One', providerName: 'Alpha' },
      { id: 'beta/two', name: 'Two', providerName: 'Beta' },
    ];
    const panel = await mountPanel({ state: 'ready', projects: [], features: { modelPicker: true }, models });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    const select = panel.document.querySelector<HTMLSelectElement>('.field.model select');
    if (!select) throw new Error('Missing model picker');
    expect([...select.options].map((option) => option.textContent))
      .toEqual(['沿用当前默认模型', 'Alpha — One', 'Beta — Two']);
    select.value = 'beta/two';
    select.dispatchEvent(new panel.window.Event('change'));
    const input = directoryInput(panel.document);
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '确定')?.click();
    for (let index = 0; index < 10; index++) await tick();
    expect(panel.started).toHaveLength(1);
    expect(panel.started[0]?.model).toBe('beta/two');
  });

  test('没有能力位时保留静态文案，建会话不带 model', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    expect(panel.document.querySelector('.field.model select')).toBe(null);
    expect(panel.document.body.textContent).toContain('沿用当前默认模型');
    const input = directoryInput(panel.document);
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '确定')?.click();
    for (let index = 0; index < 10; index++) await tick();
    expect(panel.started).toHaveLength(1);
    expect(panel.started[0]).not.toHaveProperty('model');
  });

  test('详情区在宿主支持时给「展开任务描述」，把标题和正文原样交给宿主', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], features: { taskDetail: true } });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    const expand = [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '展开任务描述');
    if (!expand) throw new Error('Missing expand button');
    expand.click();
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.details).toHaveLength(1);
    expect(panel.details[0].taskId).toBe('tsk_pending');
    expect(panel.details[0].body).toBe('任务正文');
    expect(panel.details[0].title).toContain('目录测试');
  });

  test('展开超长正文时按契约上限截断到 40000', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { taskDetail: true }, context: 'x'.repeat(45_000),
    });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    const expand = [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '展开任务描述');
    if (!expand) throw new Error('Missing expand button');
    expand.click();
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.details).toHaveLength(1);
    expect(panel.details[0].body).toHaveLength(40_000);
  });

  test('旧宿主没有能力位时不渲染「展开任务描述」', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    expect([...panel.document.querySelectorAll('.dlg button')].map((button) => button.textContent)).not.toContain('展开任务描述');
  });

  test('完成过的任务目录进入候选，即使它不在项目列表里；英文界面同步', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      tasks: [{ ...pendingTask(T5), taskId: 'tsk_done', completedAt: '2026-12-02T01:00:00Z' }],
    });
    takeButton(panel.document).click();
    for (let index = 0; index < 6; index++) await tick();

    const select = panel.document.querySelector<HTMLSelectElement>('.dlg select');
    if (!select) throw new Error('Missing history picker');
    expect([...select.options].map((option) => option.textContent)).toContain(`${T5}（上次用过）`);

    panel.setLocale('en');
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.document.body.textContent).toContain('Pick an existing project…');
    expect([...panel.document.querySelectorAll('.dlg select option')].map((option) => option.textContent)).toContain(`${T5} (used last time)`);
  });

  test('open-task 推送直接打开交接对话框，目录用宿主给的预填', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    expect(panel.document.querySelector('.dlg')).toBeNull();

    panel.openTask('tsk_pending', 'D:\\hint\\dir');
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.dlg')).not.toBeNull();
    expect(directoryInput(panel.document).value).toBe('D:\\hint\\dir');
    expect(panel.requests).toContain('/task/show?taskId=tsk_pending&maxChars=0');
  });

  const completeHandoff = async (panel: Awaited<ReturnType<typeof mountPanel>>): Promise<void> => {
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    const input = directoryInput(panel.document);
    input.value = 'D:\\picked\\dir';
    input.dispatchEvent(new panel.window.Event('input'));
    const confirm = [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '确定');
    if (!confirm) throw new Error('Missing confirm button');
    confirm.click();
    for (let index = 0; index < 15; index++) await tick();
  };

  test('交接成功后直接打开新建的会话', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    await completeHandoff(panel);

    expect(panel.started).toHaveLength(1);
    expect(panel.opened).toEqual(['ses_model']);
  });

  test('绑定失败时留在面板，不打开会话', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], bindOk: false });
    await completeHandoff(panel);

    expect(panel.opened).toEqual([]);
    expect(panel.document.querySelector('.dlg')).not.toBeNull();
  });

  test('认领失败把服务端 code 与 message 透出到对话框', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: (_method, path) => (path === '/task/claim'
        ? { ok: false, code: 'claim-rejected', message: 'task is locked' }
        : null),
    });
    await completeHandoff(panel);

    expect(panel.started).toHaveLength(0);
    expect(panel.document.querySelector('.dlg .error')?.textContent)
      .toBe('认领失败，稍后再试（claim-rejected: task is locked）');
  });

  test('认领请求异常把 err.message 透出，code 为空时不带前缀', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      failService: (_method, path) => (path === '/task/claim' ? 'connection reset' : null),
    });
    await completeHandoff(panel);

    expect(panel.document.querySelector('.dlg .error')?.textContent)
      .toBe('认领失败，稍后再试（connection reset）');
  });

  test('认领 not-found 仍关闭弹窗并刷新', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: (_method, path) => (path === '/task/claim'
        ? { ok: false, code: 'not-found', message: 'task vanished' }
        : null),
    });
    const taskRequestsBefore = panel.requests.filter((path) => path === '/tasks').length;
    await completeHandoff(panel);

    expect(panel.document.querySelector('.dlg')).toBeNull();
    expect(panel.toasts).toEqual(['这个任务已经不在当前机器上了，刷新一下']);
    expect(panel.requests.filter((path) => path === '/tasks').length).toBeGreaterThan(taskRequestsBefore);
  });

  test('绑定失败把服务端 code 与 message 拼进失败提示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: (_method, path) => (path === '/task/bind'
        ? { ok: false, code: 'bind-conflict', message: 'session already bound elsewhere' }
        : null),
    });
    await completeHandoff(panel);

    expect(panel.document.querySelector('.dlg')?.textContent)
      .toContain('会话已建好，但绑定回执没有收到，可以重试确认（bind-conflict: session already bound elsewhere）');
  });

  test('绑定请求异常把 err.message 拼进失败提示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      failService: (_method, path) => (path === '/task/bind' ? 'bind transport failed' : null),
    });
    await completeHandoff(panel);

    expect(panel.document.querySelector('.dlg')?.textContent)
      .toContain('会话已建好，但绑定回执没有收到，可以重试确认（bind transport failed）');
  });

  test('目录不存在时拦在 claim 之前', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], directoryKind: 'missing' });
    await completeHandoff(panel);

    expect(panel.started).toHaveLength(0);
    expect(panel.posts).not.toContain('/task/claim');
    expect(panel.document.querySelector('.dlg .error')?.textContent).toContain('不存在');
  });

  test('已完成任务只留在侧栏，面板不再渲染它', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      tasks: [{ ...pendingTask(null), taskId: 'tsk_done', issueTitle: '已完成的任务', completedAt: '2026-12-02T01:00:00Z' }],
      running: [{
        ...pendingTask(T5), taskId: 'tsk_run', issueTitle: '运行中的任务', claimedAt: '2026-12-02T01:00:00Z',
      }],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.body.textContent).toContain('运行中的任务');
    expect(panel.document.body.textContent).not.toContain('已完成的任务');
    expect(panel.document.body.textContent).not.toContain('已续跑');
  });

  test('运行中的返工行带轮次标签，不写「自动」', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      running: [{
        ...pendingTask(T5), taskId: 'tsk_r2', issueTitle: '返工任务',
        claimedAt: '2026-12-02T01:00:00Z', attempt: 3,
      }],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.body.textContent).toContain('第 3 轮 · 已续跑');
    expect(panel.document.body.textContent).not.toContain('已自动');
  });

  const minutesAgo = (minutes: number): string => (
    new Date(Date.now() - minutes * 60_000).toISOString()
  );

  type RunningTaskFixture = {
    taskId: string;
    issueTitle: string;
    issueNumber: number | null;
    sessionId: string | null;
    directory: string | null;
    createdAt: string | null;
    claimedAt: string | null;
    lastAgentCommentAt: string | null;
    project: { id: string; title: string } | null;
    status: string;
    attempt: number | null;
    promptDispatched: boolean;
    nodeName: string | null;
    runtimeName: string | null;
    runUrl: string | null;
  };

  const runningTask = (overrides: Partial<RunningTaskFixture> = {}): RunningTaskFixture => ({
    taskId: 'tsk_card',
    issueTitle: '模块接口',
    issueNumber: 159,
    sessionId: 'ses_card',
    directory: T5,
    createdAt: minutesAgo(60),
    claimedAt: minutesAgo(12),
    lastAgentCommentAt: null,
    project: null,
    status: 'running',
    attempt: 1,
    promptDispatched: true,
    nodeName: null,
    runtimeName: null,
    runUrl: null,
    ...overrides,
  });

  test('运行中卡片：标题行依次是状态点、标题、打开会话按钮', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ lastAgentCommentAt: minutesAgo(1) })],
    });
    for (let index = 0; index < 8; index++) await tick();

    const row = panel.document.querySelector('.it.run');
    expect(row).not.toBeNull();
    const head = row?.querySelector('.rk-head');
    if (!head) throw new Error('expected a running title row');
    expect([...head.children].map((node) => node.className)).toEqual(['sdot', 'rk-title', 'btn']);
    expect(head.querySelector('b')?.textContent).toBe('#159 模块接口');

    const open = head.querySelector('button');
    expect(open?.textContent).toBe('打开会话');
    open?.dispatchEvent(new Event('click'));
    await tick();
    expect(panel.opened).toEqual(['ses_card']);
  });

  test('运行中卡片：打开会话等待时禁用按钮并显示正在打开，完成后恢复', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], running: [runningTask()], openSession: 'hold',
    });
    for (let index = 0; index < 8; index++) await tick();

    const buttonOf = () => panel.document.querySelector<HTMLButtonElement>('.it.run .rk-head button');
    buttonOf()?.dispatchEvent(new Event('click'));
    await tick();
    expect(panel.opened).toEqual(['ses_card']);
    expect(buttonOf()?.disabled).toBe(true);
    expect(buttonOf()?.textContent).toBe('正在打开…');

    panel.releaseOpenSession();
    for (let index = 0; index < 4; index++) await tick();
    expect(buttonOf()?.disabled).toBe(false);
    expect(buttonOf()?.textContent).toBe('打开会话');
  });

  test('运行中卡片：HOST_UNAVAILABLE 是 frame 已销毁，不提示失败也不 warn', async () => {
    const warn = spyOn(console, 'warn');
    try {
      const panel = await mountPanel({
        state: 'ready', projects: [], running: [runningTask()], openSession: { code: 'HOST_UNAVAILABLE' },
      });
      for (let index = 0; index < 8; index++) await tick();

      panel.document.querySelector<HTMLButtonElement>('.it.run .rk-head button')?.dispatchEvent(new Event('click'));
      for (let index = 0; index < 4; index++) await tick();
      expect(panel.toasts).toEqual([]);
      expect(warn.mock.calls.some((args) => args[0] === 'openSession failed')).toBe(false);
      expect(panel.document.querySelector<HTMLButtonElement>('.it.run .rk-head button')?.disabled).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test('运行中卡片：找不到会话时提示可能已删除或属于其他运行环境', async () => {
    for (const code of ['NO_SESSION', 'NOT_FOUND'] as const) {
      const panel = await mountPanel({
        state: 'ready', projects: [], running: [runningTask()], openSession: { code },
      });
      for (let index = 0; index < 8; index++) await tick();

      panel.document.querySelector<HTMLButtonElement>('.it.run .rk-head button')?.dispatchEvent(new Event('click'));
      for (let index = 0; index < 4; index++) await tick();
      expect(panel.toasts).toEqual(['找不到这个会话，可能已删除或属于其他运行环境']);
    }
  });

  test('运行中卡片：其他打开失败仍提示稍后再试', async () => {
    for (const code of ['REQUEST_FAILED', 'HOST_REJECTED'] as const) {
      const panel = await mountPanel({
        state: 'ready', projects: [], running: [runningTask()], openSession: { code },
      });
      for (let index = 0; index < 8; index++) await tick();

      panel.document.querySelector<HTMLButtonElement>('.it.run .rk-head button')?.dispatchEvent(new Event('click'));
      for (let index = 0; index < 4; index++) await tick();
      expect(panel.toasts).toEqual(['会话没打开，稍后再试']);
    }
  });

  test('运行中卡片：归属行显示项目、节点与执行者', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({
        project: { id: 'p1', title: '历史故事项目' }, nodeName: '模块', runtimeName: '犇马-01',
      })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-dir')?.textContent).toBe('testCode\\t5');
    expect(panel.document.querySelector('.it.run .rk-meta-rest')?.textContent)
      .toBe('历史故事项目 · 模块 · 由 犇马-01 执行');
  });

  test('运行中卡片：归属三项都没有时没有这一行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], running: [runningTask({ directory: null })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-meta')).toBeNull();
  });

  test('运行中卡片：状态行是已运行加最近一次活动', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ lastAgentCommentAt: minutesAgo(1) })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-stat')?.textContent)
      .toBe('已运行 12 分钟 · 1 分钟前有活动');
  });

  test('运行中卡片：不足一分钟说刚刚开始，没有活动时间就只说已运行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ claimedAt: minutesAgo(0.4), lastAgentCommentAt: null })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-stat')?.textContent).toBe('刚刚开始');
  });

  test('运行中卡片：没有任何时间时不显示状态行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ createdAt: null, claimedAt: null, lastAgentCommentAt: null })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-stat')).toBeNull();
  });

  test('运行中卡片：最近一次活动达到十分钟时状态点为橙色', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ lastAgentCommentAt: minutesAgo(11) })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-head .sdot')?.className).toBe('sdot warn');
  });

  test('运行中卡片：刚有活动时状态点为绿色', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ lastAgentCommentAt: minutesAgo(1) })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it.run .rk-head .sdot')?.className).toBe('sdot');
  });

  test('分区标题：圆点、标题、数量、一条通栏细线', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], running: [runningTask()], pending: [pendingTask(T5)],
    });
    for (let index = 0; index < 8; index++) await tick();

    const heads = [...panel.document.querySelectorAll<HTMLElement>('.sh')];
    expect(heads.map((head) => head.textContent)).toEqual(['待办1', '运行中1']);
    // 待办 is not running: its dot stays grey.
    expect(heads[0]?.querySelector('.sdot')?.className).toBe('sdot quiet');
    expect(heads[1]?.querySelector('.sdot')?.className).toBe('sdot');
    for (const head of heads) expect(head.querySelector('.rule')).not.toBeNull();
    // Still a plain block, not something that can hide the cards.
    expect(heads[1]?.tagName).toBe('DIV');
    expect(heads[1]?.querySelector('button')).toBeNull();
  });

  test('目录变成归属行里的小标签，显示末尾两段并保留完整路径', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], running: [runningTask()],
    });
    for (let index = 0; index < 8; index++) await tick();

    const tag = panel.document.querySelector<HTMLElement>('.rk-meta .rk-dir');
    expect(tag?.textContent).toBe('testCode\\t5');
    expect(tag?.title).toBe(T5);
    // The old directory line is gone.
    expect(panel.document.querySelector('.grp')).toBeNull();
  });

  test('两个目录的末尾两段重名时，往前加一段区分', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [
        runningTask({ directory: 'D:\\work\\shared\\t5' }),
        runningTask({ directory: 'E:\\other\\shared\\t5', taskId: 'tsk_card_2' }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect([...panel.document.querySelectorAll<HTMLElement>('.rk-dir')].map((tag) => tag.textContent))
      .toEqual(['work\\shared\\t5', 'other\\shared\\t5']);
  });

  test('任务按目录分组，组与组之间单独一层间距', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [
        runningTask(),
        runningTask({ directory: 'D:\\cq\\work\\code\\testCode\\t6', taskId: 'tsk_card_2' }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect([...panel.document.querySelectorAll<HTMLElement>('.rgroup')]
      .map((group) => group.querySelectorAll('.it.run').length)).toEqual([1, 1]);
  });

  test('归属行把目录标签放在项目名称之前', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ project: { id: 'prj_1', title: '历史故事项目' } })],
    });
    for (let index = 0; index < 8; index++) await tick();

    const meta = panel.document.querySelector<HTMLElement>('.it.run .rk-meta');
    expect([...(meta?.children ?? [])].map((child) => child.className))
      .toEqual(['rk-dir', 'rk-meta-rest']);
    expect(meta?.querySelector('.rk-meta-rest')?.textContent).toBe('历史故事项目');
  });

  test('运行中卡片：运行链接改名并带悬停提示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ runUrl: 'https://kf.example/run/1' })],
    });
    for (let index = 0; index < 8; index++) await tick();

    const link = panel.document.querySelector<HTMLElement>('.it.run .link');
    expect(link?.textContent).toBe('在璇玑平台查看运行 ↗');
    expect(link?.title).toBe('在浏览器中打开璇玑平台，查看这次任务在工作流里的运行情况');

    link?.click();
    await tick();
    expect(panel.openedUrls).toEqual(['https://kf.example/run/1?focus=flow']);
  });

  test('运行中卡片：轮次、失联标签和首轮未送达的说明都还在', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      running: [runningTask({ attempt: 3, status: 'stale', promptDispatched: false })],
    });
    for (let index = 0; index < 8; index++) await tick();

    const row = panel.document.querySelector('.it.run');
    const text = row?.textContent ?? '';
    expect(text).toContain('第 3 轮 · 已续跑');
    expect(text).toContain('可能已失联');
    expect(text).toContain('换一个有效目录重试');
    // No session worth opening, so the title row has no button.
    expect(row?.querySelector('.rk-head button')).toBeNull();
  });

  test('待办行不受运行中卡片改版影响', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], pending: [pendingTask(T5)],
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.it .rk-head')).toBeNull();
    expect(panel.document.querySelector('.it .t b')?.textContent).toBe('目录测试');
  });

  const reworkPending = (overrides: { attempt?: number | null; resumeSessionId?: string | null } = {}) => ({
    ...pendingTask(T5),
    issueTitle: '返工任务',
    attempt: 2,
    resumeSessionId: 'ses_prev',
    reworkReason: '标题不对',
    ...overrides,
  });

  test('返工等待后台接手：没有「接手」，只显示轮次与原因', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], pending: [reworkPending()], directoryKind: 'directory',
    });
    for (let index = 0; index < 12; index++) await tick();

    expect(panel.document.body.textContent).toContain('第 2 轮');
    expect(panel.document.body.textContent).toContain('打回原因：标题不对');
    expect(panel.document.body.textContent).not.toContain('接手');
    expect(panel.requests).toContain('/fs/stat');
  });

  test('返工目录探测请求失败：不给任何动作，只留轮次与原因', async () => {
    // A service hiccup is not a missing directory: a button that appears and
    // then disappears is the flash the user reported, so "unknown" stays quiet.
    const panel = await mountPanel({
      state: 'ready', projects: [], pending: [reworkPending()], directoryKind: 'error',
    });
    for (let index = 0; index < 12; index++) await tick();

    expect(panel.requests).toContain('/fs/stat');
    expect(panel.document.body.textContent).toContain('第 2 轮');
    expect(panel.document.body.textContent).toContain('打回原因：标题不对');
    expect(panel.document.body.textContent).not.toContain('接手');
    expect(panel.document.body.textContent).not.toContain('换目录重试');
    expect(panel.document.body.textContent).not.toContain('上一轮的工作目录不可用');
  });

  test('返工目录不可用：给「换目录重试」和警告，点开接手对话框', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], pending: [reworkPending()], directoryKind: 'missing',
    });
    for (let index = 0; index < 12; index++) await tick();

    expect(panel.document.body.textContent).not.toContain('接手');
    expect(panel.document.body.textContent).toContain('上一轮的工作目录不可用');
    const retry = [...panel.document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === '换目录重试');
    if (!retry) throw new Error('Missing retry button');
    retry.click();
    for (let index = 0; index < 10; index++) await tick();
    expect(panel.document.querySelector('.dlg')).not.toBeNull();
  });

  test('返工没有上一轮会话：给「接手」并说明，不探测目录', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], pending: [reworkPending({ resumeSessionId: null })],
    });
    for (let index = 0; index < 12; index++) await tick();

    expect(panel.document.body.textContent).toContain('接手');
    expect(panel.document.body.textContent).toContain('上一轮没有留下可以继续的会话');
    expect(panel.requests).not.toContain('/fs/stat');
  });

  test('第一轮待办仍是「接手」，一行目录都不探', async () => {
    for (const attempt of [1, null]) {
      const panel = await mountPanel({
        state: 'ready', projects: [], pending: [reworkPending({ attempt })],
      });
      for (let index = 0; index < 12; index++) await tick();

      expect(panel.document.body.textContent).toContain('接手');
      expect(panel.requests).not.toContain('/fs/stat');
    }
  });
});

const stoppedStatus = {
  ok: true,
  binary: { path: 'D:\\tools\\xuangene.exe', installedVersion: '1.1.7', managedBy: 'download' },
  running: { running: false, state: 'stopped' },
  autostart: { state: 'disabled' },
};
const runningStatus = {
  ...stoppedStatus,
  running: { running: true, state: 'running', version: '1.1.7', startedAt: '2026-12-03T19:06:00Z' },
  autostart: { state: 'enabled' },
};
const notInstalledStatus = {
  ok: true,
  binary: null,
  running: { running: false, state: 'stopped' },
  autostart: { state: 'unknown' },
};

const rowActions = (card: Element): Array<string | null> => {
  const top = card.querySelector('.row.wrap');
  if (!top) throw new Error('Missing card row');
  return [...top.querySelectorAll('button')].map((button) => button.textContent);
};

const workflowRole = (overrides: Partial<RoleItem> = {}): RoleItem => ({
  workspaceId: null,
  workspaceName: null,
  workflowId: 'wf_1',
  workflowName: '人机协同测试1202',
  nodeId: 'n_1',
  nodeName: '模块',
  runtimeId: 'r_1',
  runtimeName: null,
  workflowUrl: 'https://kf.example/1',
  projectId: null,
  projectTitle: null,
  ...overrides,
});

type WorkspaceFixture = {
  workspaceId: string;
  workspaceName: string;
  workspaceSlug?: string;
  roles?: unknown[];
  pending?: unknown[];
  error?: string;
};

const workspaceEntry = (values: WorkspaceFixture) => ({
  daemon: { status: 'online', name: 'LAPTOP-4HLIPI4D' },
  runtimes: [{ id: 'rt_1' }],
  roles: [],
  pending: [],
  claimed: [],
  running: [],
  completed: [],
  ...values,
});

describe('接手弹窗的工作流名称', () => {
  test('项目和工作流各占一行带标签，项目值加粗、hover 有全名', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      showTask: { project: { title: 'T5' }, workflowName: '人机协同测试1202' },
    });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();

    const summary = mustFind<HTMLElement>(panel.document, '.dlg .sum');
    expect(summary.textContent).toContain('项目：');
    expect(summary.textContent).toContain('工作流：');
    const bold = mustFind<HTMLElement>(summary, 'b');
    expect(bold.textContent).toBe('T5');
    const projectLine = bold.parentElement;
    expect(projectLine?.title).toBe('T5');
    const workflow = mustFind<HTMLElement>(summary, '.v');
    expect(workflow.textContent).toBe('人机协同测试1202');
    expect(workflow.parentElement?.title).toBe('人机协同测试1202');
  });

  test('没有项目时只剩工作流那行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      showTask: { project: null, workflowName: '人机协同测试1202' },
    });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();

    const summary = mustFind<HTMLElement>(panel.document, '.dlg .sum');
    expect(summary.querySelector('b')).toBeNull();
    expect(summary.textContent).not.toContain('项目：');
    expect(summary.textContent).toContain('工作流：');
  });

  test('项目和工作流都没有时两行都不出现', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      showTask: { project: null, workflowName: null },
    });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();

    const summary = mustFind<HTMLElement>(panel.document, '.dlg .sum');
    expect(summary.textContent).not.toContain('项目：');
    expect(summary.textContent).not.toContain('工作流：');
  });
});

describe('关联工作流卡片', () => {
  test('有待办任务时卡片仍渲染，排在待办之前', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], roles: [workflowRole()] });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    expect(document.querySelector('.rhead')?.textContent).toContain('关联工作流');
    expect(document.body.textContent).not.toContain('空闲');
    expect([...document.querySelectorAll('.rhead, .sh')].map((node) => node.className)).toEqual(['rhead', 'sh']);
  });

  test('默认展开：卡头显示总数胶囊，多工作空间各收成一行摘要', async () => {
    const firstRoles = Array.from({ length: 5 }, (_, index) => workflowRole({
      workflowId: `wf_${index + 1}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index + 1}`,
    }));
    const panel = await mountPanel({
      state: 'ready', projects: [], daemonName: 'LAPTOP-4HLIPI4D',
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: '崔强的空间', roles: firstRoles }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'inceribali', workspaceSlug: 'incri', roles: [workflowRole({ workflowId: 'wf_9', nodeId: 'n_9' })] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    const head = mustFind<HTMLButtonElement>(document, '.rhead');
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(mustFind<HTMLElement>(head, '.rchev').textContent).toBe('▾');
    expect(mustFind<HTMLElement>(head, '.n').textContent).toBe('6');
    expect([...document.querySelectorAll('.wtag')].map((node) => node.textContent?.trim()))
      .toEqual(['工作空间 ·', '工作空间 ·']);
    expect([...document.querySelectorAll('.wname')].map((node) => node.textContent))
      .toEqual(['崔强的空间', 'inceribali']);
    expect([...document.querySelectorAll('.wcount')].map((node) => node.textContent)).toEqual(['5', '1']);
    // The first-letter avatar is gone: the "工作空间 ·" prefix names the row.
    expect(document.querySelectorAll('.wav')).toHaveLength(0);
    // Every workspace starts collapsed, so only the summary rows are visible.
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(true);
    expect(mustFind<HTMLElement>(document, '#xw-ws_2').hidden).toBe(true);
    expect(mustFind<HTMLElement>(document, '.rfoot').textContent).toContain('平台在线');
  });

  test('点开一个工作空间只露本组预览，另一组仍收起', async () => {
    const firstRoles = Array.from({ length: 6 }, (_, index) => workflowRole({
      workflowId: `wf_${index + 1}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index + 1}`,
    }));
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: '崔强的空间', roles: firstRoles }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'inceribali', roles: [workflowRole({ workflowId: 'wf_9', nodeId: 'n_9' })] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    mustFind<HTMLButtonElement>(document, '.whead').click();
    expect(mustFind<HTMLButtonElement>(document, '.whead').getAttribute('aria-expanded')).toBe('true');
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(false);
    expect(document.querySelectorAll('#xw-ws_1 .rw')).toHaveLength(4);
    expect(mustFind<HTMLElement>(document, '#xw-ws_2').hidden).toBe(true);
    expect(mustFind<HTMLButtonElement>(document, '.rhead').getAttribute('aria-expanded')).toBe('true');
  });

  test('点卡头整卡收起，再点恢复今天的预览口径', async () => {
    const roles = Array.from({ length: 5 }, (_, index) => workflowRole({
      workflowId: `wf_${index + 1}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index + 1}`,
    }));
    const panel = await mountPanel({ state: 'ready', projects: [], roles });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    expect(mustFind<HTMLButtonElement>(document, '.rhead').getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll('.rw')).toHaveLength(4);

    mustFind<HTMLButtonElement>(document, '.rhead').click();
    const folded = mustFind<HTMLButtonElement>(document, '.rhead');
    expect(folded.getAttribute('aria-expanded')).toBe('false');
    expect(mustFind<HTMLElement>(folded, '.rchev').textContent).toBe('▸');
    expect(document.querySelectorAll('.rw')).toHaveLength(0);

    folded.click();
    expect(document.querySelectorAll('.rw')).toHaveLength(4);
  });

  test('新待办到达时整卡自动收起', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [workspaceEntry({ workspaceId: 'ws_1', workspaceName: 'A', roles: [workflowRole()], pending: [] })],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expect(mustFind<HTMLButtonElement>(document, '.rhead').getAttribute('aria-expanded')).toBe('true');

    panel.setTasks([workspaceEntry({
      workspaceId: 'ws_1', workspaceName: 'A', roles: [workflowRole()],
      pending: [{ taskId: 'tsk_new', issueTitle: '新任务', createdAt: '2026-12-09T10:00:00Z' }],
    })]);
    // The task poll runs every five seconds; wait out one tick.
    await new Promise((resolve) => setTimeout(resolve, 5_300));
    for (let index = 0; index < 8; index++) await tick();

    expect(mustFind<HTMLButtonElement>(document, '.rhead').getAttribute('aria-expanded')).toBe('false');
  }, 10_000);

  test('展开状态跨重绘保持：点组头只收组，卡片仍展开', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: 'A', roles: [{ workflowId: 'wf_1', workflowName: 'one', nodeId: 'n_1' }] }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'B', roles: [{ workflowId: 'wf_2', workflowName: 'two', nodeId: 'n_2' }] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    expandWorkspace(document);
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').querySelectorAll('.rw')).toHaveLength(1);

    mustFind<HTMLButtonElement>(document, '.whead').click();
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(true);
    expect(mustFind<HTMLButtonElement>(document, '.rhead').getAttribute('aria-expanded')).toBe('true');
  });

  test('一个工作流一行，节点是右侧 chip，没有「查看工作流」', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      roles: [
        workflowRole(),
        workflowRole({ nodeId: 'n_2', nodeName: '前端' }),
        workflowRole({ workflowId: 'wf_2', workflowName: '发布流水线', nodeId: 'n_3', nodeName: '发布', workflowUrl: 'https://kf.example/2' }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.rw')).toHaveLength(2);
    expect(document.querySelector('.rhead')?.textContent).toContain('2');
    expect(document.body.textContent).toContain('人机协同测试1202');
    expect(document.body.textContent).toContain('发布流水线');
    expect([...document.querySelectorAll('.chip')].map((chip) => chip.textContent))
      .toEqual(['模块', '前端', '发布']);
    expect([...document.querySelectorAll('.rlnk')].map((link) => link.getAttribute('aria-label')))
      .toEqual(['人机协同测试1202 — 在平台打开工作流', '发布流水线 — 在平台打开工作流']);
    expect([...document.querySelectorAll('.nm')].map((name) => name.getAttribute('title')))
      .toEqual(['人机协同测试1202', '发布流水线']);
    expect(document.body.textContent).not.toContain('查看工作流');
  });

  test('没有角色时卡片说明原因，队列空另出一行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], roles: [], pending: [], running: [], tasks: [],
    });
    for (let index = 0; index < 8; index++) await tick();

    expandWorkflows(panel.document);
    expect(panel.document.body.textContent).toContain('还没有工作流关联到这台机器');
    expect(panel.document.body.textContent).toContain('没有待办任务');
  });

  test('超过四个工作流先显示四个，「还有 1 个」点开补齐', async () => {
    const roles = Array.from({ length: 5 }, (_, index) => workflowRole({
      workflowId: `wf_${index + 1}`,
      workflowName: `工作流 ${index + 1}`,
      nodeId: `n_${index + 1}`,
    }));
    const panel = await mountPanel({ state: 'ready', projects: [], roles });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.rw')).toHaveLength(4);
    const more = mustFind<HTMLButtonElement>(document, '.rmore');
    expect(more.textContent).toContain('还有 1 个');
    more.click();
    expect(document.querySelectorAll('.rw')).toHaveLength(5);
    expect(document.body.textContent).toContain('工作流 5');
    expect(document.querySelector('.rmore')).toBeNull();
  });

  test('平台离线时不渲染卡片', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], roles: [workflowRole()], daemonStatus: 'offline',
    });
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.document.querySelector('.rhead')).toBeNull();
    expect(panel.document.body.textContent).toContain('本机任务暂时同步不上');
  });

  test('页脚带机器名与平台在线', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], roles: [workflowRole()], daemonName: 'LAPTOP-4HLIPI4D',
    });
    for (let index = 0; index < 8; index++) await tick();

    const foot = mustFind<HTMLElement>(panel.document, '.rfoot');
    expect(foot.textContent).toContain('LAPTOP-4HLIPI4D');
    expect(foot.textContent).toContain('平台在线');
  });

  test('两个工作区按服务顺序画组头，总数是两组之和', async () => {
    const firstRoles = Array.from({ length: 8 }, (_, index) => ({
      workflowId: `wf_${index}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index}`,
    }));
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({
          workspaceId: 'ws_1', workspaceName: '崔强的空间', workspaceSlug: 'deimos',
          roles: firstRoles,
        }),
        workspaceEntry({
          workspaceId: 'ws_2', workspaceName: 'inceribali', workspaceSlug: 'incri',
          roles: [{ workflowId: 'wf_9', workflowName: 'incri第一个工作流', nodeId: 'n_9' }],
        }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    expect([...document.querySelectorAll('.wname')].map((node) => node.textContent))
      .toEqual(['崔强的空间', 'inceribali']);
    expect([...document.querySelectorAll('.wcount')].map((node) => node.textContent)).toEqual(['8', '1']);
    expect(document.querySelector('.rhead .n')?.textContent).toBe('9');
    expect(document.querySelectorAll('.wsep')).toHaveLength(1);
    // The card is open, but each workspace is a collapsed summary until asked.
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(true);
    expect(mustFind<HTMLElement>(document, '#xw-ws_2').hidden).toBe(true);

    const head = mustFind<HTMLButtonElement>(document, '.whead');
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(head.getAttribute('aria-controls')).toBe('xw-ws_1');
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').classList.contains('wlist')).toBe(true);

    head.click();
    expect(mustFind<HTMLButtonElement>(document, '.whead').getAttribute('aria-expanded')).toBe('true');
    // Each group keeps its own preview, so the second workspace stays available.
    expect(document.querySelectorAll('#xw-ws_1 .rw')).toHaveLength(4);
    expect(mustFind<HTMLElement>(document, '#xw-ws_2').hidden).toBe(true);
    document.querySelectorAll<HTMLButtonElement>('.whead')[1]?.click();
    expect(document.querySelectorAll('#xw-ws_2 .rw')).toHaveLength(1);
  });

  test('折叠只收该组的列表，条数胶囊仍在；再点展开', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: 'A', roles: [{ workflowId: 'wf_1', workflowName: 'one', nodeId: 'n_1' }] }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'B', roles: [{ workflowId: 'wf_2', workflowName: 'two', nodeId: 'n_2' }] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkspace(document);
    mustFind<HTMLButtonElement>(document, '.whead').click();

    expect(mustFind<HTMLButtonElement>(document, '.whead').getAttribute('aria-expanded')).toBe('false');
    // The collapsed list stays in the DOM: the header's aria-controls must
    // point at a real element, so it is hidden instead of removed.
    expect(document.querySelectorAll('.wlist')).toHaveLength(2);
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(true);
    expect(mustFind<HTMLElement>(document, '#xw-ws_2').hidden).toBe(true);
    expect(document.querySelector('.wcount')?.textContent).toBe('1');
    // The second group was never touched.
    expect(document.querySelector('#xw-ws_2')).not.toBeNull();

    mustFind<HTMLButtonElement>(document, '.whead').click();
    expect(mustFind<HTMLElement>(document, '#xw-ws_1').hidden).toBe(false);
  });

  test('一组的「还有 N 个」只影响本组', async () => {
    const roles = Array.from({ length: 6 }, (_, index) => ({
      workflowId: `wf_${index}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index}`,
    }));
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: 'A', roles }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'B', roles: [{ workflowId: 'wf_b', workflowName: 'B1', nodeId: 'n_b' }] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);
    expandWorkspace(document);

    const more = mustFind<HTMLButtonElement>(document, '.rmore');
    expect(more.textContent).toContain('还有 2 个');
    more.click();
    const lists = document.querySelectorAll('.wlist');
    expect(lists[0]?.querySelectorAll('.rw')).toHaveLength(6);
    expect(lists[1]?.querySelectorAll('.rw')).toHaveLength(1);
    expect(document.querySelector('.rmore')).toBeNull();
  });

  test('读不到的工作区保留组头，展开时说明读不到', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: 'A', error: 'server' }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'B', roles: [{ workflowId: 'wf_2', workflowName: 'two', nodeId: 'n_2' }] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);
    expandWorkspace(document);

    expect(document.querySelectorAll('.whead')).toHaveLength(2);
    expect(document.querySelector('#xw-ws_1')?.textContent).toContain('这个工作区暂时读不到');
    expect(document.querySelector('#xw-ws_2')?.textContent).toContain('two');
  });

  test('单工作区仍然没有组头，外观与今天一致', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [workspaceEntry({ workspaceId: 'ws_1', workspaceName: '崔强的空间', roles: [workflowRole()] })],
    });
    for (let index = 0; index < 8; index++) await tick();

    expandWorkflows(panel.document);
    expect(panel.document.querySelectorAll('.whead')).toHaveLength(0);
    expect(panel.document.querySelectorAll('.rw')).toHaveLength(1);
  });

  test('待办行的标签里带工作区名', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: '崔强的空间' }),
        workspaceEntry({
          workspaceId: 'ws_2', workspaceName: 'inceribali',
          pending: [{ taskId: 'tsk_2', issueTitle: '第二组的待办', createdAt: '2026-12-09T10:00:00Z' }],
        }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();

    const tags = [...panel.document.querySelectorAll('.it .t .tag')].map((node) => node.textContent);
    expect(tags).toContain('inceribali');
  });

  test('多工作区按项目二级分组：3 组各预览 2 行，N 计入未渲染的行', async () => {
    const projectRole = (projectId: string, projectTitle: string, workflowId: string, workflowName: string) => ({
      workflowId, workflowName, nodeId: `n_${workflowId}`, projectId, projectTitle,
    });
    const roles = [
      ...['A1', 'A2', 'A3', 'A4'].map((name, index) => projectRole('prj_a', '前端1119', `wf_a${index}`, name)),
      ...['B1', 'B2', 'B3'].map((name, index) => projectRole('prj_b', '历史故事项目', `wf_b${index}`, name)),
      ...['C1', 'C2'].map((name, index) => projectRole('prj_c', '第三个项目', `wf_c${index}`, name)),
    ];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [
        workspaceEntry({ workspaceId: 'ws_1', workspaceName: '崔强的空间', roles }),
        workspaceEntry({ workspaceId: 'ws_2', workspaceName: 'inceribali', roles: [{ workflowId: 'wf_x', workflowName: '另一个', nodeId: 'n_x' }] }),
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);
    expandWorkspace(document);
    const first = mustFind<HTMLElement>(document, '#xw-ws_1');

    expect(first.querySelectorAll('.pblock')).toHaveLength(3);
    expect([...first.querySelectorAll('.phead .pnm')].map((node) => node.textContent))
      .toEqual(['项目 · 前端1119', '项目 · 历史故事项目', '项目 · 第三个项目']);
    expect([...first.querySelectorAll('.pcnt')].map((node) => node.textContent)).toEqual(['4', '3', '2']);
    expect([...first.querySelectorAll('.pblock')].map((block) => block.querySelectorAll('.rw').length)).toEqual([2, 2, 2]);
    // 9 rows, 6 previewed; N counts the 3 left out, not just the extra ones.
    expect(mustFind<HTMLElement>(first, '.rmore').textContent).toContain('还有 3 个');
    // The second workspace is untouched and still flat.
    expect(document.querySelectorAll('#xw-ws_2 .pblock')).toHaveLength(0);
    expect(document.querySelectorAll('#xw-ws_2 .rw')).toHaveLength(1);

    mustFind<HTMLButtonElement>(document, '.rmore').click();
    expect(document.querySelectorAll('#xw-ws_1 .pblock')).toHaveLength(3);
    expect(document.querySelectorAll('#xw-ws_1 .rw')).toHaveLength(9);
    expect(document.querySelector('.rmore')).toBeNull();
  });

  test('单工作区多项目也分组：块直接挂在卡片上，不套 wlist', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      workspaces: [workspaceEntry({
        workspaceId: 'ws_1', workspaceName: '崔强的空间',
        roles: [
          { workflowId: 'wf_1', workflowName: '项目内一', nodeId: 'n_1', projectId: 'prj_1', projectTitle: '前端1119' },
          { workflowId: 'wf_2', workflowName: '项目内二', nodeId: 'n_2', projectId: 'prj_1', projectTitle: '前端1119' },
          { workflowId: 'wf_3', workflowName: '项目内三', nodeId: 'n_3', projectId: 'prj_1', projectTitle: '前端1119' },
          { workflowId: 'wf_4', workflowName: '未关联一', nodeId: 'n_4' },
          { workflowId: 'wf_5', workflowName: '未关联二', nodeId: 'n_5' },
        ],
      })],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.whead')).toHaveLength(0);
    // No .wlist here: the single-workspace branch must not pay the 15px indent.
    expect(document.querySelectorAll('.wlist')).toHaveLength(0);
    const groups = mustFind<HTMLElement>(document, '.pgroups');
    expect(groups.parentElement?.classList.contains('card')).toBe(true);
    expect([...document.querySelectorAll('.phead .pnm')].map((node) => node.textContent))
      .toEqual(['项目 · 前端1119', '未关联项目']);
    expect([...document.querySelectorAll('.pblock')].map((block) => block.querySelectorAll('.rw').length))
      .toEqual([2, 2]);
    // 5 rows, 4 previewed.
    expect(mustFind<HTMLElement>(document, '.rmore').textContent).toContain('还有 1 个');
  });

  test('单工作区单项目不画组头，仍是 4 行', async () => {
    const roles = Array.from({ length: 6 }, (_, index) => ({
      workflowId: `wf_${index}`, workflowName: `工作流 ${index + 1}`, nodeId: `n_${index}`,
      projectId: 'prj_1', projectTitle: '前端1119',
    }));
    const panel = await mountPanel({ state: 'ready', projects: [], roles });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.pblock')).toHaveLength(0);
    expect(document.querySelectorAll('.phead')).toHaveLength(0);
    expect(document.querySelectorAll('.rw')).toHaveLength(4);
    expect(mustFind<HTMLElement>(document, '.rmore').textContent).toContain('还有 2 个');
  });

  test('旧后端缺项目键：平铺，不出现「未关联项目」组头', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      roles: [workflowRole(), workflowRole({ workflowId: 'wf_2', workflowName: '发布流水线', nodeId: 'n_2' })],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.pblock')).toHaveLength(0);
    expect(document.querySelectorAll('.phead')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('未关联项目');
    expect(document.querySelectorAll('.rw')).toHaveLength(2);
  });

  test('超过 6 个项目：前 6 组各 1 行，N 含被整组省略的行', async () => {
    const roles = [
      ...Array.from({ length: 6 }, (_, index) => ({
        workflowId: `wf_${index}`, workflowName: `分组 ${index + 1}`, nodeId: `n_${index}`,
        projectId: `prj_${index}`, projectTitle: `项目 ${index + 1}`,
      })),
      ...Array.from({ length: 3 }, (_, index) => ({
        workflowId: `wf_x${index}`, workflowName: `第七组 ${index + 1}`, nodeId: `n_x${index}`,
        projectId: 'prj_7', projectTitle: '第七个项目',
      })),
    ];
    const panel = await mountPanel({ state: 'ready', projects: [], roles });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect(document.querySelectorAll('.pblock')).toHaveLength(6);
    expect(document.querySelectorAll('.rw')).toHaveLength(6);
    // 9 rows: 6 previewed plus the whole 3-row seventh group.
    expect(mustFind<HTMLElement>(document, '.rmore').textContent).toContain('还有 3 个');

    mustFind<HTMLButtonElement>(document, '.rmore').click();
    expect(document.querySelectorAll('.pblock')).toHaveLength(7);
    expect(document.querySelectorAll('.rw')).toHaveLength(9);
    expect(document.querySelector('.rmore')).toBeNull();
  });

  test('未命名项目不带「项目」前缀；未关联组固定最后且无色条', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      roles: [
        { workflowId: 'wf_none', workflowName: '未关联的流程', nodeId: 'n_none' },
        { workflowId: 'wf_1', workflowName: '无标题项目流程', nodeId: 'n_1', projectId: 'prj_1', projectTitle: '' },
        { workflowId: 'wf_2', workflowName: '有标题流程', nodeId: 'n_2', projectId: 'prj_2', projectTitle: '历史故事项目' },
      ],
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expandWorkflows(document);

    expect([...document.querySelectorAll('.phead .pnm')].map((node) => node.textContent))
      .toEqual(['未命名项目', '项目 · 历史故事项目', '未关联项目']);
    expect(document.body.textContent).not.toContain('项目 · 未命名项目');
    const blocks = [...document.querySelectorAll<HTMLElement>('.pblock')];
    expect(blocks[0]?.classList.contains('acc')).toBe(true);
    expect(blocks[2]?.classList.contains('acc')).toBe(false);
    expect(blocks[2]?.getAttribute('role')).toBe('group');
    expect(blocks[2]?.getAttribute('aria-label')).toBe('未关联项目');
  });
});

const downloadStatus = {
  ok: true,
  binary: { path: 'xuangene', installedVersion: '1.1.14', managedBy: 'download' },
  running: { running: true, state: 'running', version: '1.1.14', startedAt: '2026-12-09T10:00:00Z', tasks: 0 },
  autostart: { state: 'enabled' },
};

const settingsButton = (document: Document): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('.svc .btn')].find((node) => node.textContent === '设置');
  if (!found) throw new Error('Missing settings button');
  return found;
};

const switchBoxes = (document: Document): HTMLInputElement[] =>
  [...document.querySelectorAll<HTMLInputElement>('.svc .set .sw')];

const openSettings = async (panel: Awaited<ReturnType<typeof mountPanel>>): Promise<HTMLElement> => {
  settingsButton(panel.document).click();
  for (let index = 0; index < 4; index++) await tick();
  return mustFind<HTMLElement>(panel.document, '.svc .settings');
};

const consequenceText = (document: Document): string =>
  document.querySelector('.svc .consequences')?.textContent ?? '';

describe('CLI 设置区', () => {
  test('两个开关都开启：卡片没有开关字样、没有小圆点，操作行以「设置」收尾', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    for (let index = 0; index < 8; index++) await tick();
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    expect(card.textContent).not.toContain('自动更新');
    expect(card.textContent).not.toContain('开机自启');
    expect(card.querySelector('.pip')).toBe(null);
    expect(card.querySelector('.consequences')).toBe(null);
    expect(rowActions(card)).toEqual(['重启', '停止', '日志', '设置']);

    const settings = settingsButton(panel.document);
    expect(settings.getAttribute('aria-expanded')).toBe('false');
    expect(settings.getAttribute('aria-controls')).toBe('xg-cli-settings');
    expect(card.querySelector('.settings')).toBe(null);
  });

  test('点设置原地展开两行开关与自动保存说明，再点收起', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    for (let index = 0; index < 8; index++) await tick();

    const region = await openSettings(panel);
    expect(region.id).toBe('xg-cli-settings');
    expect(region.getAttribute('role')).toBe('group');
    expect(region.getAttribute('aria-label')).toBe('自动更新与开机自启');
    expect([...region.querySelectorAll('.set .lbl')].map((node) => node.textContent))
      .toEqual(['自动更新', '开机自启']);
    expect(region.querySelectorAll('.set .sw')).toHaveLength(2);
    expect(region.textContent).toContain('只在没有任务运行时升级到新版本，不会打断正在进行的任务');
    expect(region.textContent).toContain('登录系统后自动启动璇玑 CLI');
    expect(region.textContent).toContain('改动立即生效并自动保存');

    const settings = settingsButton(panel.document);
    expect(settings.getAttribute('aria-expanded')).toBe('true');
    expect(settings.classList.contains('on')).toBe(true);

    settings.click();
    for (let index = 0; index < 4; index++) await tick();
    expect(panel.document.querySelector('.svc .settings')).toBe(null);
    expect(settingsButton(panel.document).getAttribute('aria-expanded')).toBe('false');
  });

  test('设置按钮之后紧跟设置区的开关（Tab 顺序），Esc 收起并回到设置按钮', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    for (let index = 0; index < 8; index++) await tick();
    await openSettings(panel);
    const document = panel.document;

    const focusables = [...mustFind<HTMLElement>(document, '.svc').querySelectorAll<HTMLElement>('button, input')];
    const settingsIndex = focusables.indexOf(settingsButton(document));
    expect(focusables[settingsIndex + 1]).toBe(switchBoxes(document)[0]);

    switchBoxes(document)[0]?.focus();
    document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    for (let index = 0; index < 4; index++) await tick();

    expect(document.querySelector('.svc .settings')).toBe(null);
    expect(document.activeElement).toBe(settingsButton(document));
  });

  test('关掉自动更新：写 device 设置，不重建面板，后果行和小圆点立刻出现', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    const region = await openSettings(panel);
    const document = panel.document;
    const box = switchBoxes(document)[0];
    box.focus();
    box.checked = false;
    box.dispatchEvent(new panel.window.Event('change'));

    // Straight after the change: same region node, focus kept, consequence on.
    expect(document.querySelector('.svc .settings')).toBe(region);
    expect(document.activeElement).toBe(box);
    expect(consequenceText(document)).toContain('自动更新已关闭，新版本不会自动安装');
    expect(settingsButton(document).querySelector('.pip')).not.toBe(null);

    for (let index = 0; index < 6; index++) await tick();
    expect(panel.storageSets).toEqual([
      { key: 'settings:auto-update', value: { enabled: false }, scope: 'device' },
    ]);
    expect(document.querySelector('.svc .settings')).toBe(region);
  });

  test('自动更新写不进去：开关回到原状态并出提示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true }, storageFail: true,
    });
    await openSettings(panel);
    const document = panel.document;
    const box = switchBoxes(document)[0];
    box.checked = false;
    box.dispatchEvent(new panel.window.Event('change'));
    for (let index = 0; index < 6; index++) await tick();

    expect(switchBoxes(document)[0]?.checked).toBe(true);
    expect(consequenceText(document)).toBe('');
    expect(settingsButton(document).querySelector('.pip')).toBe(null);
    expect(panel.toasts).toContain('设置自动更新失败');
  });

  test('关掉开机自启：调用接口，卡片写明重启后不再接收任务', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    await openSettings(panel);
    const document = panel.document;
    const box = switchBoxes(document)[1];
    box.checked = false;
    box.dispatchEvent(new panel.window.Event('change'));
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.posts).toContain('/autostart/disable');
    expect(consequenceText(document)).toContain('开机自启已关闭，重启电脑后不会自动接收任务');
    expect(switchBoxes(document)[1]?.checked).toBe(false);
    expect(settingsButton(document).querySelector('.pip')).not.toBe(null);
  });

  test('开机自启保存失败：开关回到原状态', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true }, autostartOk: false,
    });
    await openSettings(panel);
    const document = panel.document;
    const box = switchBoxes(document)[1];
    box.checked = false;
    box.dispatchEvent(new panel.window.Event('change'));
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.posts).toContain('/autostart/disable');
    expect(switchBoxes(document)[1]?.checked).toBe(true);
    expect(consequenceText(document)).toBe('');
  });

  test('开机自启不可用：卡片写原因并带小圆点，设置区里开关灰且写原因', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { deviceStorage: true },
      status: { ...downloadStatus, autostart: { state: 'unsupported', detail: 'cli-too-old' } },
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expect(consequenceText(document)).toContain('开机自启不可用：当前 CLI 版本不支持');
    expect(settingsButton(document).querySelector('.pip')).not.toBe(null);

    const region = await openSettings(panel);
    const row = [...region.querySelectorAll<HTMLElement>('.set')][1];
    if (!row) throw new Error('Missing autostart row');
    expect(mustFind<HTMLInputElement>(row, '.sw').disabled).toBe(true);
    expect(row.textContent).toContain('当前 CLI 版本不支持');
  });

  test('两个开关都关掉时，两条后果各占一行', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { deviceStorage: true },
      status: { ...downloadStatus, autostart: { state: 'disabled' } },
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;
    expect(consequenceText(document)).toContain('开机自启已关闭');

    await openSettings(panel);
    const box = switchBoxes(document)[0];
    box.checked = false;
    box.dispatchEvent(new panel.window.Event('change'));

    const lines = [...document.querySelectorAll('.svc .consequences .warn')].map((node) => node.textContent);
    expect(lines).toEqual(['自动更新已关闭，新版本不会自动安装', '开机自启已关闭，重启电脑后不会自动接收任务']);
    expect(settingsButton(document).querySelector('.pip')).not.toBe(null);
  });

  test('自动更新不适用：卡片上既没有后果行也没有小圆点，只在设置区说明', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { deviceStorage: true },
      status: { ...downloadStatus, binary: { ...downloadStatus.binary, managedBy: 'package' } },
    });
    for (let index = 0; index < 8; index++) await tick();
    const document = panel.document;

    expect(document.querySelector('.svc .consequences')).toBe(null);
    expect(settingsButton(document).querySelector('.pip')).toBe(null);
    const region = await openSettings(panel);
    const row = [...region.querySelectorAll<HTMLElement>('.set')][0];
    if (!row) throw new Error('Missing auto-update row');
    expect(mustFind<HTMLInputElement>(row, '.sw').disabled).toBe(true);
    expect(row.textContent).toContain('仅支持本扩展下载安装的 CLI');
  });

  test('安装或更新进行中，后果行照常显示，操作行（含设置）隐藏', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { deviceStorage: true },
      status: {
        ...runningStatus,
        autostart: { state: 'disabled' },
        busy: { id: 'job_2', kind: 'update', state: 'running', phase: 'update' },
      },
      job: { ok: true, state: 'running', phase: 'update' },
    });
    for (let index = 0; index < 8; index++) await tick();

    const card = mustFind<HTMLElement>(panel.document, '.svc');
    expect(consequenceText(panel.document)).toContain('开机自启已关闭，重启电脑后不会自动接收任务');
    expect(card.querySelector('.settings')).toBe(null);
    expect([...card.querySelectorAll('.btn')].some((node) => node.textContent === '设置')).toBe(false);
  });

  test('展开期间点操作按钮：先收起设置区，再执行动作', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: downloadStatus, features: { deviceStorage: true },
    });
    await openSettings(panel);
    const document = panel.document;
    const logs = [...document.querySelectorAll<HTMLButtonElement>('.svc .btn')].find((node) => node.textContent === '日志');
    if (!logs) throw new Error('Missing log button');
    logs.click();
    for (let index = 0; index < 4; index++) await tick();

    expect(document.querySelector('.svc .settings')).toBe(null);
    expect(panel.logOpens).toBe(1);
  });
});

describe('服务卡', () => {
  test('五种状态各只有一张卡，版本在卡里，开关收在设置后，任务区在卡之后', async () => {
    const cases = [
      { status: runningStatus, word: '运行中', version: true, gear: true, actions: ['重启', '停止', '日志', '设置'] },
      { status: stoppedStatus, word: '已停止', version: true, gear: true, actions: ['启动', '重新登录…', '日志', '设置'] },
      { status: notInstalledStatus, word: '未安装', version: false, gear: false, actions: ['一键安装'] },
      { status: { ok: false, code: 'daemon-timeout' }, word: '无响应', version: false, gear: false, actions: ['重启', '日志'] },
      { status: { ok: false, code: 'status-failed' }, word: '出错', version: false, gear: false, actions: ['重试', '重启', '日志'] },
    ];

    for (const item of cases) {
      const panel = await mountPanel({ state: 'ready', projects: [], status: item.status });
      const document = panel.document;
      expect(document.querySelectorAll('.svc')).toHaveLength(1);
      expect(document.querySelectorAll('.panel > .card')).toHaveLength(1);
      expect(document.querySelectorAll('.upd')).toHaveLength(0);
      expect(document.querySelectorAll('.line')).toHaveLength(0);
      const card = mustFind<HTMLElement>(document, '.svc');

      expect(card.textContent).toContain('璇玑 CLI');
      expect(card.textContent).toContain(item.word);
      expect(card.textContent.includes('任务不会被接收')).toBe(item.word === '已停止');
      expect(card.querySelector('.warn') !== null).toBe(item.word === '已停止');
      expect(document.body.textContent).not.toContain('已连接');

      expect((card.textContent.match(/1\.1\.7/g) ?? []).length).toBe(item.version ? 1 : 0);
      expect(card.querySelector('.sw')).toBeNull();
      expect(rowActions(card)).toEqual(item.actions);
      // No readable status means no consequence row, whatever the switches say.
      if (!item.status.ok) expect(card.querySelector('.consequences')).toBeNull();

      if (item.version) {
        const rows = card.querySelectorAll('.row.wrap');
        const secondRow = rows[1];
        if (!secondRow) throw new Error('Missing second row');
        // The right edge holds only the login switch; the check lives in the sentence.
        expect(secondRow.querySelectorAll('.acts.right button')).toHaveLength(0);
        expect(secondRow.querySelector('.facts .link')).not.toBeNull();
      }

      if (item.gear) {
        const region = await openSettings(panel);
        expect(region.querySelectorAll('.set .sw')).toHaveLength(2);
      }

      const children = [...mustFind<HTMLElement>(document, '.panel').children];
      const taskWrap = children.find((child) => child.querySelector('.sh'));
      if (item.version) {
        if (!taskWrap) throw new Error('Missing task section');
        expect(children.indexOf(card)).toBeLessThan(children.indexOf(taskWrap));
      }
    }
  });

  test('有新版时第二行标 warning、检查变更新且可点', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: runningStatus,
      release: { ok: true, update_available: true, latest: '1.1.8' },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    expect(card.textContent).toContain('可更新到 v1.1.8');
    expect(mustFind<HTMLElement>(card, '.facts').classList.contains('warn')).toBe(true);
    const update = [...card.querySelectorAll('button')].find((button) => button.textContent === '更新到 v1.1.8');
    expect(update).toBeTruthy();
    expect(update?.disabled).toBe(false);
  });

  test('「检查」是版本句尾的文字动作，点它会重新检查', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: runningStatus });
    const card = mustFind<HTMLElement>(panel.document, '.svc');
    const before = panel.requests.filter((path) => path === '/release/check').length;

    const check = mustFind<HTMLButtonElement>(card, '.link');
    expect(check.textContent).toBe('检查');
    expect(check.disabled).toBe(false);
    check.click();
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.requests.filter((path) => path === '/release/check').length).toBe(before + 1);
  });

  test('由系统包管理器维护时更新按钮禁用，原因写在第二行而不是新起一行', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...runningStatus, binary: { ...runningStatus.binary, managedBy: 'package' } },
      release: { ok: true, update_available: true, latest: '1.1.8' },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    const update = [...card.querySelectorAll('button')].find((button) => button.textContent === '更新到 v1.1.8');
    expect(update?.disabled).toBe(true);
    expect(card.textContent).toContain('系统包管理器');
    expect(card.querySelector('.hint')).toBeNull();
  });

  test('最新版与已装版本相同（一个带 v）时不标可更新', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      // A cached check that outlived the upgrade, exactly what the badge showed.
      status: { ...runningStatus, binary: { ...runningStatus.binary, installedVersion: '1.1.14' }, running: { ...runningStatus.running, version: '1.1.14' } },
      release: { ok: true, update_available: true, latest: 'v1.1.14' },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    expect(card.textContent).not.toContain('可更新到');
    expect(mustFind<HTMLElement>(card, '.facts').classList.contains('warn')).toBe(false);
    expect([...card.querySelectorAll('button')].some((button) => button.textContent?.startsWith('更新到'))).toBe(false);
  });

  test('装好的版本一变就立刻重查，不等检查 TTL', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: runningStatus,
      release: { ok: true, update_available: true, latest: 'v1.1.8' },
    });
    expect(mustFind<HTMLElement>(panel.document, '.svc').textContent).toContain('可更新到');
    const checks = (): number => panel.requests.filter((path) => path === '/release/check').length;
    const before = checks();

    // Someone upgraded in another window: the next status poll sees it.
    panel.setStatus(
      { ...runningStatus, binary: { ...runningStatus.binary, installedVersion: '1.1.14' }, running: { ...runningStatus.running, version: '1.1.14' } },
      { ok: true, update_available: false, latest: '1.1.14' },
    );
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    for (let index = 0; index < 10; index++) await tick();

    expect(checks()).toBe(before + 1);
    expect(mustFind<HTMLElement>(panel.document, '.svc').textContent).not.toContain('可更新到');
  });

  test('外部安装进行中不弹向导，卡片接管进度，点卡片可开向导且关闭后不自动重开', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'script' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'script', marker: 'Downloading xuangene-cli.zip' },
    });
    const document = panel.document;

    // A background busy job is tracked silently: the card shows progress, no wizard pops up.
    expect(document.querySelector('[data-role="install-wizard"]')).toBeNull();
    const card = mustFind<HTMLElement>(document, '.svc');
    expect(card.textContent).toContain('安装中');
    expect(card.querySelector('.progress')).not.toBeNull();

    card.click();
    for (let index = 0; index < 4; index++) await tick();
    expect(wizardOf(document).textContent).toContain('Downloading xuangene-cli.zip');

    document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    for (let index = 0; index < 8; index++) await tick();
    expect(document.querySelector('[data-role="install-wizard"]')).toBeNull();

    // Refreshes and job polls while the same job is still running must not reopen it.
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    for (let index = 0; index < 8; index++) await tick();
    await nextPoll();
    panel.setStatus({ ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'script' } });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    for (let index = 0; index < 8; index++) await tick();
    expect(document.querySelector('[data-role="install-wizard"]')).toBeNull();

    const after = mustFind<HTMLElement>(document, '.svc');
    expect(after.textContent).toContain('安装中');
    expect(after.querySelector('.progress')).not.toBeNull();
  });

  test('更新进行中：状态变「升级中」，隐藏行内按钮，只留带语义的进度', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...runningStatus, busy: { id: 'job_2', kind: 'update', state: 'running', phase: 'update' } },
      job: { ok: true, state: 'running', phase: 'update' },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    expect(card.textContent).toContain('升级中');
    expect(card.textContent).not.toContain('运行中');
    expect(card.textContent).toContain('正在升级');
    expect(card.querySelectorAll('button')).toHaveLength(0);
    expect(card.querySelector('.divider')).toBeNull();
    const progress = mustFind<HTMLElement>(card, '.progress');
    expect(progress.getAttribute('role')).toBe('status');
    // The CLI reports no byte count, so the bar only shows motion.
    expect(progress.querySelector('.bar.indet')).not.toBeNull();
  });

  test('上一次升级失败后，错误行留在卡片里，不只靠 toast', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...runningStatus, lastError: { code: 'cli-update-failed', message: 'network unreachable' } },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    const error = mustFind<HTMLElement>(card, '.error');
    expect(error.textContent).toContain('cli-update-failed');
    expect(error.textContent).toContain('network unreachable');
  });

  test('有专门文案的错误码只显示那一句，不再拼内部 message', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...runningStatus, lastError: { code: 'daemon-error', message: 'daemon 命令失败' } },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    const error = mustFind<HTMLElement>(card, '.error');
    expect(error.textContent).toContain('璇玑 daemon 命令执行失败');
    expect(error.textContent).not.toContain('daemon 命令失败');
  });

  test('未安装且渠道可用时说明一键安装会做什么；探测失败时这句不出现', async () => {
    const ready = await mountPanel({
      state: 'ready', projects: [],
      status: { ...notInstalledStatus, installAvailable: true },
    });
    expect(mustFind<HTMLElement>(ready.document, '.svc').textContent)
      .toContain('自动完成下载、登录和守护进程启动');

    const failed = await mountPanel({
      state: 'ready', projects: [],
      status: { ...notInstalledStatus, installAvailable: false, installReason: 'HTTP 500' },
    });
    const card = mustFind<HTMLElement>(failed.document, '.svc');
    expect(card.textContent).not.toContain('自动完成下载、登录和守护进程启动');
    expect(card.textContent).toContain('连不上发布渠道（HTTP 500）');
  });

  test('发布渠道探测失败时给人话原因，HTTP 状态与网络错分开', async () => {
    const cases = [
      { reason: 'HTTP 500', copy: '连不上发布渠道（HTTP 500）' },
      { reason: 'getaddrinfo ENOTFOUND', copy: '连不上发布渠道：getaddrinfo ENOTFOUND' },
    ];
    for (const item of cases) {
      const panel = await mountPanel({
        state: 'ready', projects: [],
        status: { ...notInstalledStatus, installAvailable: false, installReason: item.reason },
      });
      const card = mustFind<HTMLElement>(panel.document, '.svc');
      expect(card.textContent).toContain(item.copy);
      const install = [...card.querySelectorAll('button')].find((button) => button.textContent === '一键安装');
      expect(install?.disabled).toBe(true);
    }
  });

  test('「日志」交给宿主窗口，面板里没有内联日志', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: runningStatus });
    expect(panel.document.querySelectorAll('pre')).toHaveLength(0);

    const log = [...panel.document.querySelectorAll('button')].find((button) => button.textContent === '日志');
    if (!log) throw new Error('Missing log button');
    log.click();
    for (let index = 0; index < 8; index++) await tick();

    expect(panel.logOpens).toBe(1);
    expect(panel.requests).not.toContain('/logs');
  });
});

const settle = async (rounds = 10): Promise<void> => {
  for (let index = 0; index < rounds; index++) await tick();
};
const wizardOf = (document: Document): HTMLElement => mustFind<HTMLElement>(document, '[data-role="install-wizard"]');
const clickButton = (root: ParentNode, text: string): void => {
  const found = [...root.querySelectorAll('button')].find((button) => button.textContent === text);
  if (!found) throw new Error(`Missing button: ${text}`);
  found.click();
};
/** One job poll interval (1.5s) plus the microtasks its reply needs. */
const nextPoll = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 1700));
  await settle();
};

describe('安装向导', () => {
  test('三步推进到完成屏，完成屏带账号', async () => {
        let setupJob: JsonRow = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'setup' };
        const panel = await mountPanel({
          state: 'ready',
          projects: [],
          status: { ...notInstalledStatus, installAvailable: true },
          job: { ok: true, id: 'job_new', kind: 'install', state: 'running', phase: 'script', marker: 'Downloading xuangene-cli.zip' },
          setupJobId: 'job_setup',
          jobFor: (id) => (id === 'job_setup' ? setupJob : null),
        });
        const document = panel.document;

        clickButton(document, '一键安装');
        await settle();
        expect(panel.posts).toContain('/install');
        expect(wizardOf(document).textContent).toContain('安装璇玑 CLI');
        // The marker rides under the step that is running.
        expect(wizardOf(document).textContent).toContain('Downloading xuangene-cli.zip');

        // The script job ends; the panel probes identity and opens the setup job.
        panel.setJob({ ok: true, id: 'job_new', kind: 'install', state: 'done', phase: 'done' });
        await nextPoll();
        expect(panel.posts).toContain('/setup');
        expect(panel.toasts).toContain('犇马尚未登录，将使用浏览器完成璇玑登录');
        expect(wizardOf(document).textContent).toContain('登录璇玑账号');

        setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'login', loginUrl: 'https://app/login?cli_callback=x' };
        await nextPoll();
        expect(wizardOf(document).textContent).toContain('已在浏览器中打开，请完成登录');
        expect(wizardOf(document).textContent).toContain('重新打开登录页');
        expect(wizardOf(document).textContent).not.toContain('正在用当前犇马账号登录璇玑…');

        setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'daemon' };
        await nextPoll();
        expect(wizardOf(document).textContent).toContain('启动守护进程');

        setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'done', phase: 'done', account: '崔强 (cq@example.com)' };
        await nextPoll();
        const done = wizardOf(document).textContent ?? '';
        expect((done.match(/✓/g) ?? []).length).toBe(3);
        expect(done).toContain('崔强 (cq@example.com)');
      }, 20_000);

  test('workspace 阶段换成创建页文案', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'workspace' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'workspace', loginUrl: 'https://app/workspaces/new' },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    const text = wizardOf(panel.document).textContent ?? '';
    expect(text).toContain('账号下还没有工作区');
    expect(text).toContain('重新打开登录页');
    expect(text).toContain('5 分钟内有效');
  });

  test('登录链接为空时不出现「重新打开登录页」', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'login' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'login', loginUrl: null },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    const text = wizardOf(panel.document).textContent ?? '';
    expect(text).toContain('已在浏览器中打开');
    expect(text).not.toContain('重新打开登录页');
  });

  test('脚本阶段失败重试走 /reinstall，登录阶段失败走 /setup', async () => {
    const cases = [
      { phase: 'script', expected: '/reinstall', copy: '安装脚本没有跑完' },
      { phase: 'login', expected: '/setup', copy: '登录没有完成' },
    ];
    for (const item of cases) {
      const panel = await mountPanel({
        state: 'ready',
        projects: [],
        status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: item.phase } },
        job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: item.phase },
      });
      mustFind<HTMLElement>(panel.document, '.svc').click();
      await settle();
      panel.setJob({ ok: true, id: 'job_1', kind: 'install', state: 'failed', phase: item.phase, error: { code: item.phase === 'script' ? 'installer-script-failed' : 'setup-failed', message: 'x' }, tail: ['boom'] });
      await nextPoll();
      const text = wizardOf(panel.document).textContent ?? '';
      expect(text).toContain(item.copy);
      expect(text).toContain('查看安装输出');

      clickButton(wizardOf(panel.document), '重试');
      await settle();
      expect(panel.posts).toContain(item.expected);
    }
  }, 20_000);

  test('取消后显示「已取消安装」，不谎报失败', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'login' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'login' },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    panel.setJob({ ok: true, id: 'job_1', kind: 'install', state: 'cancelled', phase: 'login' });
    await nextPoll();
    const text = wizardOf(panel.document).textContent ?? '';
    expect(text).toContain('已取消安装');
    expect(text).not.toContain('安装失败');
  });

  test('daemon-busy 的完成屏说明要重启守护进程', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'done' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'done' },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    panel.setJob({ ok: true, id: 'job_1', kind: 'install', state: 'done', phase: 'done', account: 'A (a@b)', note: 'daemon-busy' });
    await nextPoll();
    const text = wizardOf(panel.document).textContent ?? '';
    expect(text).toContain('A (a@b)');
    expect(text).toContain('配置已保存，任务结束后需重启守护进程才会生效');
  });

  test('作业级 install-failed 的失败屏显示原始 message，不只给 code', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'script' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'script' },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    panel.setJob({
      ok: true, id: 'job_1', kind: 'install', state: 'failed', phase: 'script',
      error: { code: 'install-failed', message: "EPERM: operation not permitted, uv_spawn 'powershell.exe'" },
    });
    await nextPoll();
    const text = wizardOf(panel.document).textContent ?? '';
    expect(text).toContain('EPERM');
    expect(text).not.toContain('璇玑返回错误：install-failed');
  });

  test('登录完成后的取消要二次确认，确认时只调 /job/<id>/cancel', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'login' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'login', account: 'A (a@b)' },
    });
    const document = panel.document;
    mustFind<HTMLElement>(document, '.svc').click();
    await settle();

    clickButton(wizardOf(document), '取消');
    await settle();
    expect(wizardOf(document).textContent).toContain('登录已完成，取消不会撤销登录');
    expect(panel.posts).not.toContain('/job/job_1/cancel');

    clickButton(wizardOf(document), '确认取消');
    await settle();
    expect(panel.posts).toContain('/job/job_1/cancel');
  });

  test('daemon 阶段没有取消按钮，只有关闭', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true, busy: { id: 'job_1', kind: 'install', state: 'running', phase: 'daemon' } },
      job: { ok: true, id: 'job_1', kind: 'install', state: 'running', phase: 'daemon' },
    });
    mustFind<HTMLElement>(panel.document, '.svc').click();
    await settle();
    const labels = [...wizardOf(panel.document).querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toContain('关闭');
    expect(labels).not.toContain('取消');
  });

  test('已安装但未运行：点「重新登录…」先弹确认，不立即 POST /setup', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: stoppedStatus });
    const card = mustFind<HTMLElement>(panel.document, '.svc');
    expect(card.textContent).toContain('启动');
    expect(card.textContent).toContain('重新登录…');

    clickButton(card, '重新登录…');
    await settle();
    const dialog = mustFind<HTMLElement>(panel.document, '[data-role="relogin-confirm"]');
    expect(dialog.textContent).toContain('重新登录璇玑 CLI');
    expect(dialog.textContent).toContain('这会打开浏览器重新授权');
    expect(panel.posts).not.toContain('/setup');
  });

  test('确认弹窗点「取消」只关闭，不发 POST，卡片仍显示已停止', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: stoppedStatus });
    const document = panel.document;
    clickButton(mustFind<HTMLElement>(document, '.svc'), '重新登录…');
    await settle();

    clickButton(document, '取消');
    await settle();
    expect(document.querySelector('[data-role="relogin-confirm"]')).toBeNull();
    expect(panel.posts).not.toContain('/setup');
    expect(mustFind<HTMLElement>(document, '.svc').textContent).toContain('已停止');
  });

  test('确认弹窗点「继续登录」→ POST /setup，向导打开', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: stoppedStatus });
    const document = panel.document;
    clickButton(mustFind<HTMLElement>(document, '.svc'), '重新登录…');
    await settle();

    clickButton(mustFind<HTMLElement>(document, '[data-role="relogin-confirm"]'), '继续登录');
    await settle();
    expect(panel.posts).toContain('/setup');
    expect(document.querySelector('[data-role="install-wizard"]')).not.toBeNull();
    expect(document.querySelector('[data-role="relogin-confirm"]')).toBeNull();
  });

  test('Escape 关闭确认弹窗，不发 POST', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], status: stoppedStatus });
    const document = panel.document;
    clickButton(mustFind<HTMLElement>(document, '.svc'), '重新登录…');
    await settle();

    document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(document.querySelector('[data-role="relogin-confirm"]')).toBeNull();
    expect(panel.posts).not.toContain('/setup');
  });

  test('手动安装与配置全部完成后，完成屏提示 2 秒后自动关闭并真的关闭', async () => {
    let setupJob: JsonRow = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'setup' };
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true },
      job: { ok: true, id: 'job_new', kind: 'install', state: 'running', phase: 'script', marker: 'Downloading xuangene-cli.zip' },
      setupJobId: 'job_setup',
      jobFor: (id) => (id === 'job_setup' ? setupJob : null),
    });
    const document = panel.document;

    clickButton(document, '一键安装');
    await settle();
    expect(wizardOf(document).textContent).toContain('安装璇玑 CLI');

    panel.setJob({ ok: true, id: 'job_new', kind: 'install', state: 'done', phase: 'done' });
    await nextPoll();
    expect(panel.posts).toContain('/setup');

    setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'done', phase: 'done', account: '崔强 (cq@example.com)' };
    await nextPoll();
    const done = wizardOf(document).textContent ?? '';
    expect((done.match(/✓/g) ?? []).length).toBe(3);
    expect(done).toContain('崔强 (cq@example.com)');
    expect(done).toContain('2 秒后自动关闭');

    await new Promise((resolve) => setTimeout(resolve, 2300));
    await settle();
    expect(document.querySelector('[data-role="install-wizard"]')).toBeNull();
  }, 20_000);

  test('失败或取消的安装不会自动关闭向导弹窗', async () => {
    // Setup failure after a manual install.
    let setupJob: JsonRow = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'setup' };
    const failedPanel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true },
      job: { ok: true, id: 'job_new', kind: 'install', state: 'running', phase: 'script', marker: 'Downloading xuangene-cli.zip' },
      setupJobId: 'job_setup',
      jobFor: (id) => (id === 'job_setup' ? setupJob : null),
    });
    const failedDocument = failedPanel.document;

    clickButton(failedDocument, '一键安装');
    await settle();
    failedPanel.setJob({ ok: true, id: 'job_new', kind: 'install', state: 'done', phase: 'done' });
    await nextPoll();
    setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'failed', phase: 'setup', error: { code: 'setup-failed', message: 'x' } };
    await nextPoll();
    expect(wizardOf(failedDocument).textContent).toContain('登录没有完成');

    await new Promise((resolve) => setTimeout(resolve, 2300));
    await settle();
    expect(failedDocument.querySelector('[data-role="install-wizard"]')).not.toBeNull();

    // Cancelled install stays on screen too.
    const cancelledPanel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, installAvailable: true },
      job: { ok: true, id: 'job_new', kind: 'install', state: 'running', phase: 'script', marker: 'Downloading xuangene-cli.zip' },
    });
    const cancelledDocument = cancelledPanel.document;
    clickButton(cancelledDocument, '一键安装');
    await settle();
    cancelledPanel.setJob({ ok: true, id: 'job_new', kind: 'install', state: 'cancelled', phase: 'script' });
    await nextPoll();
    expect(wizardOf(cancelledDocument).textContent).toContain('已取消安装');

    await new Promise((resolve) => setTimeout(resolve, 2300));
    await settle();
    expect(cancelledDocument.querySelector('[data-role="install-wizard"]')).not.toBeNull();
  }, 30_000);
});

describe('新装初期任务列表 not-found', () => {
  test('「not-found」不显示错误横幅，恢复后正常渲染任务', async () => {
    let notFound = true;
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: runningStatus,
      respondService: (_method, path) => {
        if (path !== '/tasks' || !notFound) return null;
        return { ok: false, code: 'not-found', message: 'not found' };
      },
    });
    const document = panel.document;
    await settle();
    expect(panel.requests).toContain('/tasks');
    expect(document.querySelector('.error')).toBeNull();
    expect(document.body.textContent).not.toContain('任务列表没读到');
    expect(document.body.textContent).not.toContain('not found');

    notFound = false;
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    for (let index = 0; index < 12; index++) await tick();
    expect(document.querySelector('.error')).toBeNull();
    expect(document.body.textContent).toContain('目录测试');
  });
});

describe('璇玑 CLI 身份同步', () => {
  const signedInIdentity = { status: 'signed-in', centralUserId: 'central-a', serverUrl: 'http://192.168.3.14:8080' };
  const CODE = 'h'.repeat(43);

  test('同步期间显示「正在同步璇玑身份…」并禁用启停按钮；signed-out 直接启停不设守卫', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: { status: 'signed-out' },
      holdIdentity: true,
      respondService: (method, path) => (method === 'POST' && path === '/daemon/start' ? { ok: true } : null),
    });
    const document = panel.document;
    await settle();
    expect(document.body.textContent).toContain('正在同步璇玑身份…');
    const start = [...mustFind<HTMLElement>(document, '.svc').querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === '启动');
    expect(start?.disabled).toBe(true);
    expect(panel.posts).not.toContain('/daemon/start');

    panel.releaseHostRequest();
    await settle();
    expect(panel.posts).toContain('/daemon/start');
    const call = panel.serviceCalls.find((entry) => entry.path === '/daemon/start');
    expect(call?.body).toBe(null);
    expect(panel.hostRequests.map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
    expect(panel.toasts).toContain('已发起启动');
  });

  test('signed-in 重启带期望身份；一致放行且不取码不重登', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: runningStatus,
      cliIdentity: signedInIdentity,
      respondService: (method, path) => (method === 'POST' && path === '/daemon/restart' ? { ok: true } : null),
    });
    clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '重启');
    await settle();
    const restarts = panel.serviceCalls.filter((entry) => entry.path === '/daemon/restart');
    expect(restarts).toHaveLength(1);
    expect(restarts[0]?.body).toEqual({ expectedUserId: 'central-a', expectedServerUrl: 'http://192.168.3.14:8080' });
    expect(panel.hostRequests.map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
    expect(panel.posts).not.toContain('/identity/login');
    expect(panel.toasts).toContain('已重启');
  });

  test('身份不一致 → 取码 → /identity/login → 再重启一次，code 只在 login body', async () => {
    let restartCalls = 0;
    const panel = await mountPanel({
      state: 'ready', projects: [], status: runningStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode: CODE },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/restart') {
          restartCalls += 1;
          return restartCalls === 1 ? { ok: false, exitCode: -1, code: 'identity_mismatch' } : { ok: true };
        }
        return null;
      },
    });
    clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '重启');
    await settle();
    expect(restartCalls).toBe(2);
    const login = panel.serviceCalls.filter((entry) => entry.path === '/identity/login');
    expect(login).toHaveLength(1);
    expect(login[0]?.body).toEqual({
      handoffCode: CODE, expectedUserId: 'central-a', expectedServerUrl: 'http://192.168.3.14:8080',
    });
    expect(JSON.stringify(panel.toasts)).not.toContain(CODE);
    expect(panel.toasts).toContain('已重启');
    expect(panel.hostRequests.map((entry) => entry.path)).toEqual([
      '/api/xuangene/cli-identity', '/api/xuangene/cli-handoff',
    ]);
  });

  test('auth_status_failed 与 server_mismatch 不取码不登录，明确报错', async () => {
    for (const code of ['auth_status_failed', 'server_mismatch']) {
      const panel = await mountPanel({
        state: 'ready', projects: [], status: runningStatus,
        cliIdentity: signedInIdentity,
        cliHandoff: { status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode: CODE },
        respondService: (method, path) => (method === 'POST' && path === '/daemon/restart'
          ? { ok: false, exitCode: -1, code }
          : null),
      });
      clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '重启');
      await settle();
      expect(panel.posts).not.toContain('/identity/login');
      expect(panel.hostRequests.map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
      expect(panel.toasts.some((text) => text.includes(
        code === 'server_mismatch' ? '服务器与犇马不一致' : '无法读取本机璇玑 CLI 的登录状态',
      ))).toBe(true);
    }
  });

  test('signed-in 取码失败明确失败，不静默回退浏览器或启动 daemon', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'unavailable' },
      respondService: (method, path) => (method === 'POST' && path === '/daemon/start'
        ? { ok: false, exitCode: -1, code: 'identity_required' }
        : null),
    });
    await settle();
    expect(panel.hostRequests.map((entry) => entry.path)).toEqual([
      '/api/xuangene/cli-identity', '/api/xuangene/cli-handoff',
    ]);
    expect(panel.posts).not.toContain('/identity/login');
    expect(panel.serviceCalls.filter((entry) => entry.path === '/daemon/start')).toHaveLength(1);
    expect(panel.toasts).toContain('没能从犇马取得璇玑登录凭据，请稍后重试');
  });

  const openRelogin = async (document: Document, _panel: Awaited<ReturnType<typeof mountPanel>>): Promise<void> => {
    clickButton(mustFind<HTMLElement>(document, '.svc'), '重新登录…');
    await settle();
    clickButton(mustFind<HTMLElement>(document, '[data-role="relogin-confirm"]'), '继续登录');
    await settle();
  };

  test('setup：signed-out 回退浏览器并提示，POST /setup 不带 code', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: { status: 'signed-out' },
      setupJobId: 'job_setup',
      jobFor: (id) => (id === 'job_setup' ? { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'login', loginUrl: null } : null),
    });
    const document = panel.document;
    const hostBefore = panel.hostRequests.length;
    await openRelogin(document, panel);
    expect(panel.requests).toContain('/identity');
    expect(panel.hostRequests.slice(hostBefore).map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
    expect(panel.posts).toContain('/setup');
    expect(panel.serviceCalls.find((entry) => entry.path === '/setup')?.body).toBe(null);
    expect(panel.toasts).toContain('犇马尚未登录，将使用浏览器完成璇玑登录');
    const wizard = wizardOf(document);
    expect(wizard).not.toBeNull();
    expect(wizard.textContent).toContain('登录璇玑账号');
    expect(wizard.textContent).toContain('已在浏览器中打开，请完成登录');
    expect(wizard.textContent).not.toContain('正在用当前犇马账号登录璇玑…');
  });

  test('setup：signed-in 取码后 POST /setup {handoffCode}，不提示回退浏览器', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode: CODE },
    });
    await openRelogin(panel.document, panel);
    expect(panel.serviceCalls.find((entry) => entry.path === '/setup')?.body).toEqual({ handoffCode: CODE });
    expect(panel.toasts).not.toContain('犇马尚未登录，将使用浏览器完成璇玑登录');
    expect(JSON.stringify(panel.toasts)).not.toContain(CODE);
  });

  test('setup：handoff 期间向导显示手递文案且不出现浏览器字样，完成屏步骤通用', async () => {
    let setupJob: JsonRow = { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'login', loginUrl: null };
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode: CODE },
      setupJobId: 'job_setup',
      jobFor: (id) => (id === 'job_setup' ? setupJob : null),
    });
    const document = panel.document;
    await openRelogin(document, panel);
    await settle();
    const running = wizardOf(document).textContent ?? '';
    expect(running).toContain('登录璇玑账号');
    expect(running).toContain('正在用当前犇马账号登录璇玑…');
    expect(running).not.toContain('浏览器');
    expect(running).not.toContain('重新打开登录页');
    expect(panel.serviceCalls.find((entry) => entry.path === '/setup')?.body).toEqual({ handoffCode: CODE });

    setupJob = { ok: true, id: 'job_setup', kind: 'setup', state: 'done', phase: 'done', account: '崔强 (cq@example.com)' };
    await nextPoll();
    const done = wizardOf(document).textContent ?? '';
    expect(done).toContain('登录璇玑账号');
    expect(done).not.toContain('浏览器登录');
    expect((done.match(/✓/g) ?? []).length).toBe(3);
    expect(done).toContain('崔强 (cq@example.com)');
  }, 20_000);

  test('setup：signed-in 取码失败失败可重试，绝不回退浏览器', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'unavailable' },
    });
    const document = panel.document;
    await openRelogin(document, panel);
    expect(panel.posts).not.toContain('/setup');
    expect(panel.toasts).toContain('没能从犇马取得璇玑登录凭据，请稍后重试');
    expect(panel.hostRequests.filter((entry) => entry.path === '/api/xuangene/cli-handoff')).toHaveLength(1);
    // A second attempt asks for a fresh code instead of falling back to the browser.
    await openRelogin(document, panel);
    expect(panel.posts).not.toContain('/setup');
    expect(panel.hostRequests.filter((entry) => entry.path === '/api/xuangene/cli-handoff')).toHaveLength(2);
  });

  test('setup：旧 CLI 跳过身份探测，直接浏览器 POST /setup', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      identityProbe: { ok: false, code: 'cli-too-old' },
      cliIdentity: signedInIdentity,
      setupJobId: 'job_setup',
      jobFor: (id) => (id === 'job_setup' ? { ok: true, id: 'job_setup', kind: 'setup', state: 'running', phase: 'login', loginUrl: null } : null),
    });
    const hostBefore = panel.hostRequests.length;
    await openRelogin(panel.document, panel);
    expect(panel.posts).toContain('/setup');
    expect(panel.serviceCalls.find((entry) => entry.path === '/setup')?.body).toBe(null);
    expect(panel.hostRequests.slice(hostBefore)).toEqual([]);
    const wizard = wizardOf(panel.document).textContent ?? '';
    expect(wizard).toContain('登录璇玑账号');
    expect(wizard).toContain('已在浏览器中打开，请完成登录');
    expect(wizard).not.toContain('正在用当前犇马账号登录璇玑…');
  });

  test('安装脚本完成后取码失败：向导显示失败并可重试，不回退浏览器', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      status: { ...notInstalledStatus, installAvailable: true },
      job: { ok: true, id: 'job_new', kind: 'install', state: 'running', phase: 'script' },
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'unavailable' },
    });
    const document = panel.document;
    clickButton(document, '一键安装');
    await settle();
    panel.setJob({ ok: true, id: 'job_new', kind: 'install', state: 'done', phase: 'done' });
    await nextPoll();
    expect(panel.posts).not.toContain('/setup');
    const wizard = wizardOf(document);
    expect(wizard.textContent).toContain('没能从犇马取得璇玑登录凭据，请稍后重试');
    clickButton(wizard, '重试');
    await settle();
    expect(panel.hostRequests.filter((entry) => entry.path === '/api/xuangene/cli-handoff')).toHaveLength(2);
    expect(panel.posts).not.toContain('/setup');
  }, 10_000);
});

describe('daemon 停止时自动启动', () => {
  const signedInIdentity = { status: 'signed-in', centralUserId: 'central-a', serverUrl: 'http://192.168.3.14:8080' };
  const CODE = 'h'.repeat(43);
  const refreshPanel = async (panel: Awaited<ReturnType<typeof mountPanel>>): Promise<void> => {
    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
  };
  const startCalls = (panel: Awaited<ReturnType<typeof mountPanel>>) =>
    panel.serviceCalls.filter((entry) => entry.method === 'POST' && entry.path === '/daemon/start');

  test('已安装且停止：挂载后自动启动，signed-out 不设守卫，多次刷新不重复', async () => {
    let starts = 0;
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/start') { starts += 1; return { ok: true }; }
        return null;
      },
    });
    await settle();
    expect(starts).toBe(1);
    expect(startCalls(panel)).toHaveLength(1);
    expect(startCalls(panel)[0]?.body).toBe(null);
    expect(panel.hostRequests.map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
    expect(panel.toasts).toContain('已发起启动');

    for (let index = 0; index < 3; index++) await refreshPanel(panel);
    expect(starts).toBe(1);
    expect(startCalls(panel)).toHaveLength(1);
    expect(panel.hostRequests).toHaveLength(1);
  });

  test('signed-in 自动启动带期望身份；身份不一致取码登录后再启动', async () => {
    const direct = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      respondService: (method, path) => (method === 'POST' && path === '/daemon/start' ? { ok: true } : null),
    });
    await settle();
    expect(startCalls(direct)).toHaveLength(1);
    expect(startCalls(direct)[0]?.body).toEqual({
      expectedUserId: 'central-a', expectedServerUrl: 'http://192.168.3.14:8080',
    });
    expect(direct.hostRequests.map((entry) => entry.path)).toEqual(['/api/xuangene/cli-identity']);
    expect(direct.posts).not.toContain('/identity/login');
    expect(direct.toasts).toContain('已发起启动');

    let calls = 0;
    const mismatch = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: signedInIdentity,
      cliHandoff: { status: 'handoff', centralUserId: 'central-a', origin: 'http://192.168.3.14:8080', handoffCode: CODE },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/start') {
          calls += 1;
          return calls === 1 ? { ok: false, exitCode: -1, code: 'identity_mismatch' } : { ok: true };
        }
        return null;
      },
    });
    await settle();
    expect(calls).toBe(2);
    const login = mismatch.serviceCalls.filter((entry) => entry.path === '/identity/login');
    expect(login).toHaveLength(1);
    expect(login[0]?.body).toEqual({
      handoffCode: CODE, expectedUserId: 'central-a', expectedServerUrl: 'http://192.168.3.14:8080',
    });
    expect(JSON.stringify(mismatch.toasts)).not.toContain(CODE);
    expect(mismatch.toasts).toContain('已发起启动');
  });

  test('自动启动失败只尝试一次不循环，手动「启动」仍可用', async () => {
    let calls = 0;
    const panel = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/start') {
          calls += 1;
          return calls === 1 ? { ok: false } : { ok: true };
        }
        return null;
      },
    });
    await settle();
    expect(calls).toBe(1);
    expect(panel.toasts).toContain('启动失败');
    for (let index = 0; index < 3; index++) await refreshPanel(panel);
    expect(calls).toBe(1);

    clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '启动');
    await settle();
    expect(calls).toBe(2);
    expect(panel.toasts).toContain('已发起启动');

    const transport = await mountPanel({
      state: 'ready', projects: [], status: stoppedStatus,
      cliIdentity: { status: 'signed-out' },
      failService: (method, path) => (method === 'POST' && path === '/daemon/start' ? 'boom' : null),
    });
    await settle();
    expect(startCalls(transport)).toHaveLength(1);
    expect(transport.toasts).toContain('本地服务不可用，请稍后重试');
    for (let index = 0; index < 3; index++) await refreshPanel(transport);
    expect(startCalls(transport)).toHaveLength(1);
  });

  test('观测到 running 或 binary 消失后复位，再次 stopped 可再自动一次', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: runningStatus,
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => (method === 'POST' && path === '/daemon/start' ? { ok: true } : null),
    });
    await settle();
    expect(startCalls(panel)).toHaveLength(0);

    panel.setStatus(stoppedStatus);
    await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(1);
    await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(1);

    panel.setStatus(runningStatus);
    await refreshPanel(panel);
    panel.setStatus(stoppedStatus);
    await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(2);

    panel.setStatus(notInstalledStatus);
    await refreshPanel(panel);
    panel.setStatus(stoppedStatus);
    await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(3);
  });

  test('用户确认停止后不自动拉起；观测到 running 后再 stopped 才恢复自动', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], status: runningStatus,
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/stop') return { ok: true };
        if (method === 'POST' && path === '/daemon/start') return { ok: true };
        return null;
      },
    });
    await settle();
    clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '停止');
    await settle();
    clickButton(mustFind<HTMLElement>(panel.document, '.svc'), '确认停止？');
    panel.setStatus(stoppedStatus);
    await settle();
    expect(panel.posts.filter((path) => path === '/daemon/stop')).toHaveLength(1);
    expect(startCalls(panel)).toHaveLength(0);
    for (let index = 0; index < 3; index++) await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(0);

    panel.setStatus(runningStatus);
    await refreshPanel(panel);
    panel.setStatus(stoppedStatus);
    await refreshPanel(panel);
    expect(startCalls(panel)).toHaveLength(1);
  });

  test('not-installed / unresponsive / error / running / 有 job 时不自动启动或重启', async () => {
    const blockedStatuses = [
      notInstalledStatus,
      { ok: false, code: 'daemon-timeout' },
      { ok: false, code: 'status-failed' },
      runningStatus,
    ];
    for (const status of blockedStatuses) {
      const panel = await mountPanel({
        state: 'ready', projects: [], status,
        cliIdentity: { status: 'signed-out' },
        respondService: (method, path) => (method === 'POST' && path === '/daemon/start' ? { ok: true } : null),
      });
      await settle();
      expect(panel.posts).not.toContain('/daemon/start');
      expect(panel.posts).not.toContain('/daemon/restart');
    }

    const busy = await mountPanel({
      state: 'ready', projects: [], status: {
        ...stoppedStatus,
        busy: { id: 'job_busy', kind: 'update', state: 'running', phase: 'update' },
      },
      job: { ok: true, id: 'job_busy', kind: 'update', state: 'running', phase: 'update' },
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => (method === 'POST' && path === '/daemon/start' ? { ok: true } : null),
    });
    await settle();
    await refreshPanel(busy);
    expect(busy.posts).not.toContain('/daemon/start');
  });

  test('设置打开（screenOwned）时 stopped 不自动启动，收起后再自动', async () => {
    let starts = 0;
    const panel = await mountPanel({
      state: 'ready', projects: [], status: runningStatus, features: { deviceStorage: true },
      cliIdentity: { status: 'signed-out' },
      respondService: (method, path) => {
        if (method === 'POST' && path === '/daemon/start') { starts += 1; return { ok: true }; }
        if (method === 'POST' && (path === '/autostart/enable' || path === '/autostart/disable')) return { ok: true };
        return null;
      },
    });
    await settle();
    const document = panel.document;
    settingsButton(document).click();
    await settle();
    panel.setStatus(stoppedStatus);
    // Toggling the autostart switch runs an action whose refresh lands while settings are open.
    const boxes = switchBoxes(document);
    expect(boxes).toHaveLength(2);
    boxes[1].checked = false;
    boxes[1].dispatchEvent(new panel.window.Event('change'));
    await settle();
    expect(panel.posts).toContain('/autostart/disable');
    expect(starts).toBe(0);
    expect(panel.posts).not.toContain('/daemon/start');

    settingsButton(document).click();
    await settle();
    expect(starts).toBe(1);
  });
});

describe('已完成任务的会话仍在处理中', () => {
  const doneTask = (overrides: Partial<{
    taskId: string; issueTitle: string; sessionId: string | null; status: string;
    completedAt: string; attempt: number; lastAgentCommentAt: string; runUrl: string;
  }> = {}) => ({
    taskId: 'tsk_done',
    issueTitle: '协作任务',
    directory: T5,
    sessionId: 'ses_done',
    status: 'completed',
    createdAt: '2026-12-02T00:00:00Z',
    completedAt: '2026-12-02T03:00:00Z',
    ...overrides,
  });

  test('宿主支持时订阅已完成会话并按活动显示已完成运行中卡片', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask({ status: 'stale', attempt: 2, lastAgentCommentAt: '2026-12-01T00:00:00Z', runUrl: 'https://example.invalid/run/1' })],
      activities: { ses_done: 'running' },
    });
    await settle();
    const document = panel.document;

    expect(panel.activitySubscribes).toEqual([['ses_done']]);
    expect(panel.activityIds).toEqual(['ses_done']);
    const card = mustFind<HTMLElement>(document, '.it.run');
    expect(card.querySelector('.rk-title')?.textContent).toBe('协作任务');
    expect(card.querySelector('.rk-tags')?.textContent).toBe('已完成');
    expect(card.querySelector('.rk-stat')?.textContent).toBe('会话处理中');
    expect(card.querySelector('.rk-head .sdot')?.className).toBe('sdot');
    expect(card.textContent).not.toContain('已运行');
    expect(card.textContent).not.toContain('可能已失联');
    expect([...card.querySelectorAll('.rk-head button')].map((button) => button.textContent)).toEqual(['打开会话']);
    expect([...card.querySelectorAll('.acts button')].map((button) => button.textContent)).toEqual(['在璇玑平台查看运行 ↗']);
    const head = [...document.querySelectorAll('.sh')].find((node) => node.textContent?.includes('运行中'));
    expect(head?.querySelector('.n')?.textContent).toBe('1');
  });

  test('点击打开会话使用该已完成任务的 sessionId', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask()], activities: { ses_done: 'running' },
    });
    await settle();
    mustFind<HTMLButtonElement>(panel.document, '.it.run .rk-head button').click();
    await settle();
    expect(panel.opened).toEqual(['ses_done']);
  });

  test('没有活动快照时空闲与缺失会话不显示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask(), doneTask({ taskId: 'tsk_other', sessionId: 'ses_other', completedAt: '2026-12-02T02:00:00Z' })],
    });
    await settle();
    expect(panel.activitySubscribes).toEqual([['ses_done', 'ses_other']]);
    expect(panel.document.querySelector('.it.run')).toBeNull();

    panel.setActivities({ ses_unknown: 'running' });
    await settle();
    expect(panel.document.querySelector('.it.run')).toBeNull();

    panel.setActivities({ ses_other: 'shell' });
    await settle();
    expect(panel.document.querySelectorAll('.it.run')).toHaveLength(1);
    expect(panel.document.querySelector('.it.run .rk-title')?.textContent).toBe('协作任务');
  });

  test('活动记录不变不重绘，变化才重绘', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask()], activities: { ses_done: 'running' },
    });
    await settle();
    const card = mustFind<HTMLElement>(panel.document, '.it.run');

    panel.setActivities({ ses_done: 'running' });
    await settle();
    expect(panel.document.querySelector('.it.run')).toBe(card);

    panel.setActivities({ ses_done: 'workflow' });
    await settle();
    const next = mustFind<HTMLElement>(panel.document, '.it.run');
    expect(next).not.toBe(card);
  });

  test('多个已完成会话按 completedAt 新到旧，活动消失后移出运行中', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [
        doneTask({ taskId: 't_old', issueTitle: '旧任务', sessionId: 'ses_old', completedAt: '2026-12-02T01:00:00Z' }),
        doneTask({ taskId: 't_new', issueTitle: '新任务', sessionId: 'ses_new', completedAt: '2026-12-02T05:00:00Z' }),
      ],
      activities: { ses_old: 'running', ses_new: 'running' },
    });
    await settle();
    expect(panel.activitySubscribes[0]?.[0]).toBe('ses_new');
    const titles = [...panel.document.querySelectorAll('.it.run .rk-title')].map((node) => node.textContent);
    expect(titles).toEqual(['新任务', '旧任务']);

    panel.setActivities({ ses_new: 'running' });
    await settle();
    expect([...panel.document.querySelectorAll('.it.run .rk-title')].map((node) => node.textContent)).toEqual(['新任务']);
  });

  test('同一目录内 running 行始终在 completed-busy 前面', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask({ taskId: 't_new', issueTitle: '新完成', sessionId: 'ses_new', completedAt: '2026-12-02T05:00:00Z' })],
      running: [{
        taskId: 'tsk_card', issueTitle: '正在跑', sessionId: 'ses_card', directory: T5,
        createdAt: '2026-12-02T00:00:00Z', claimedAt: '2026-12-02T01:00:00Z', lastAgentCommentAt: null,
        status: 'running', attempt: 1, promptDispatched: true,
      }],
      activities: { ses_new: 'running' },
    });
    await settle();
    const titles = [...panel.document.querySelectorAll('.rgroup .it.run .rk-title')].map((node) => node.textContent);
    expect(titles).toEqual(['正在跑', '新完成']);
  });

  test('running 或 claimed 已展示的会话不重复订阅、不重复显示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask({ sessionId: 'ses_card', issueTitle: '已完成重复' })],
      running: [{
        taskId: 'tsk_card', issueTitle: '正在跑', sessionId: 'ses_card', directory: T5,
        createdAt: '2026-12-02T00:00:00Z', claimedAt: '2026-12-02T02:50:00Z', lastAgentCommentAt: null,
        status: 'running', attempt: 1, promptDispatched: true,
      }],
      activities: { ses_card: 'running' },
    });
    await settle();
    expect(panel.activitySubscribes).toEqual([]);
    expect([...panel.document.querySelectorAll('.it.run .rk-title')].map((node) => node.textContent)).toEqual(['正在跑']);
  });

  test('旧宿主不宣告 sessionActivities 时不订阅、不显示', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], tasks: [doneTask()], activities: { ses_done: 'running' },
    });
    await settle();
    expect(panel.activitySubscribes).toEqual([]);
    expect(panel.document.querySelector('.it.run')).toBeNull();
    expect(panel.document.body.textContent).not.toContain('会话处理中');
  });

  test('隐藏释放订阅与活动，恢复可见后重新订阅', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [], features: { sessionActivities: true },
      tasks: [doneTask()], activities: { ses_done: 'running' },
    });
    await settle();
    Object.defineProperty(panel.document, 'visibilityState', { value: 'hidden', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    expect(panel.activityUnsubscribes).toHaveLength(1);
    expect(panel.activityIds).toEqual([]);

    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    expect(panel.activitySubscribes).toHaveLength(2);
    expect(panel.activityIds).toEqual(['ses_done']);
    expect(panel.document.querySelector('.it.run .rk-stat')?.textContent).toBe('会话处理中');
  });
});

describe('任务状态实时推送（panel）', () => {
  type EventCall = { path: string; respond: (body: JsonRow) => void };
  const rawPending = (taskId: string, title: string): JsonRow => ({
    taskId, issueTitle: title, directory: T5, createdAt: '2026-12-24T00:00:00Z',
  });
  const taskReads = (panel: { requests: string[] }): number =>
    panel.requests.filter((path) => path === '/tasks').length;
  const eventRequests = (panel: { requests: string[] }): number =>
    panel.requests.filter((path) => path.startsWith('/task/events')).length;

  test('唤醒立即强制读 /tasks（跳过 5s TTL），并继续用新 after 长轮询', async () => {
    const calls: EventCall[] = [];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/task/events?wait=8000');
    const readsBefore = taskReads(panel);

    panel.setPending([rawPending('tsk_b', '新到任务 B')]);
    calls[0]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsBefore + 1);
    expect(panel.document.body.textContent).toContain('新到任务 B');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.path).toBe('/task/events?after=1&wait=8000');

    // Same seq is not a wake: polling continues without another read.
    calls[1]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsBefore + 1);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.path).toBe('/task/events?after=1&wait=8000');
  });

  test('tasksInflight 时唤醒记 pendingRefresh，当前读完补一次', async () => {
    const calls: EventCall[] = [];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    panel.holdTasks();
    Object.defineProperty(panel.document, 'visibilityState', { value: 'hidden', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    await settle();
    const readsWithHeld = taskReads(panel);
    expect(readsWithHeld).toBeGreaterThanOrEqual(2);
    expect(calls.length).toBeGreaterThanOrEqual(2);

    panel.setPending([rawPending('tsk_b', '补读任务 B')]);
    calls.at(-1)?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsWithHeld);

    panel.releaseTasks();
    await settle();
    await settle();
    expect(taskReads(panel)).toBe(readsWithHeld + 1);
    expect(panel.document.body.textContent).toContain('补读任务 B');
  });

  test('dialog 打开时唤醒只记 pendingRefresh，不打断输入；关闭后补读一次', async () => {
    const calls: EventCall[] = [];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    takeButton(panel.document).click();
    await settle();
    expect(panel.document.querySelector('.dlg')).not.toBeNull();
    const readsBefore = taskReads(panel);

    panel.setPending([rawPending('tsk_b', '关闭后补读 B')]);
    calls.at(-1)?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsBefore);
    expect(panel.document.querySelector('.dlg')).not.toBeNull();

    panel.document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    await settle();
    expect(panel.document.querySelector('.dlg')).toBeNull();
    expect(taskReads(panel)).toBe(readsBefore + 1);
    expect(panel.document.body.textContent).toContain('关闭后补读 B');
  });

  test('hidden 停止长轮询并忽略在途响应；visible 重建订阅并刷新', async () => {
    const calls: EventCall[] = [];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    expect(calls).toHaveLength(1);

    Object.defineProperty(panel.document, 'visibilityState', { value: 'hidden', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    const readsBefore = taskReads(panel);
    calls[0]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(calls).toHaveLength(1);
    expect(taskReads(panel)).toBe(readsBefore);

    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.path).toBe('/task/events?wait=8000');
    expect(taskReads(panel)).toBeGreaterThan(readsBefore);
  });

  test('disabled 不热循环；重新可见重建后可恢复实时唤醒', async () => {
    const calls: EventCall[] = [];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    calls[0]?.respond({ ok: true, disabled: true });
    await settle();
    expect(calls).toHaveLength(1);

    panel.setPending([rawPending('tsk_b', '恢复实时 B')]);
    Object.defineProperty(panel.document, 'visibilityState', { value: 'hidden', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle();
    await settle();
    expect(calls).toHaveLength(2);
    const readsBefore = taskReads(panel);
    calls[1]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsBefore + 1);
    expect(panel.document.body.textContent).toContain('恢复实时 B');
  });

  test('status 瞬态失败（null）不停止事件循环；确认无 binary 才停止', async () => {
    const calls: EventCall[] = [];
    let failStatus = false;
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      failService: (_method, path) => (path === '/status' && failStatus ? 'status down' : null),
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    expect(calls).toHaveLength(1);

    failStatus = true;
    takeButton(panel.document).click();
    await settle();
    panel.document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    await settle();
    expect(panel.document.querySelector('.dlg')).toBeNull();

    calls[0]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(calls).toHaveLength(2);
  });

  test('status 确认无 binary 时停止事件循环，忽略在途响应且不再续读', async () => {
    const calls: EventCall[] = [];
    let withBinary = true;
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      respondService: (_method, path) => {
        if (path !== '/status') return null;
        return withBinary
          ? { ok: true, binary: { path: 'xuangene', installedVersion: '1.0.0' }, running: { running: true, state: 'running' } }
          : { ok: true, running: { running: false, state: 'stopped' } };
      },
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    expect(calls).toHaveLength(1);

    withBinary = false;
    takeButton(panel.document).click();
    await settle();
    panel.document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    await settle();
    expect(panel.document.querySelector('.dlg')).toBeNull();

    calls[0]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(calls).toHaveLength(1);
  });

  test('长轮询失败退回轮询并按 1s 退避重试，恢复后重新实时', async () => {
    const calls: EventCall[] = [];
    let failEvents = true;
    const panel = await mountPanel({
      state: 'ready', projects: [],
      pending: [rawPending('tsk_a', '任务 A')],
      failService: (_method, path) => (path.startsWith('/task/events') && failEvents ? 'service down' : null),
      taskEvents: (path, respond) => { calls.push({ path, respond }); },
    });
    await settle();
    expect(eventRequests(panel)).toBe(1);
    expect(calls).toHaveLength(0);

    failEvents = false;
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.path).toBe('/task/events?wait=8000');

    panel.setPending([rawPending('tsk_b', '退避后恢复 B')]);
    const readsBefore = taskReads(panel);
    calls[0]?.respond({ ok: true, seq: 1 });
    await settle();
    expect(taskReads(panel)).toBe(readsBefore + 1);
    expect(panel.document.body.textContent).toContain('退避后恢复 B');
  });
});

describe('项目组工作台', () => {
  const GROUP_ID = '11111111-1111-4111-8111-11111111111a';
  const WS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const inviteRow: JsonRow = {
    memberId: 'mem-1', memberName: '开发工程师', duty: '负责开发', groupId: GROUP_ID, groupName: '星河项目',
    rulesVersion: 3, desktopAgentId: 'agent-1', deviceName: 'MacBook', workspaceId: WS_ID, workspaceName: '主空间',
  };
  const bindingRow: JsonRow = {
    workspaceId: WS_ID, groupId: GROUP_ID, groupName: '星河项目', memberId: 'mem-1', memberName: '开发工程师',
    sessionId: 'ses_bound', sessionTitle: '[星河项目]开发工程师', directory: T5, joinedAt: '2026-12-25T08:00:00Z',
  };
  const T6 = 'D:\\cq\\work\\code\\testCode\\t6';
  const bindingRow2: JsonRow = {
    workspaceId: WS_ID, groupId: GROUP_ID, groupName: '星河项目', memberId: 'mem-2', memberName: '项目经理',
    sessionId: 'ses_bound_2', sessionTitle: '[星河项目]项目经理', directory: T6, joinedAt: '2026-12-25T08:00:00Z',
  };
  const otherBindingRow: JsonRow = {
    workspaceId: WS_ID, groupId: '22222222-2222-4222-8222-22222222222b', groupName: '飞星项目', memberId: 'mem-3',
    memberName: '产品经理', sessionId: 'ses_other', sessionTitle: '[飞星项目]产品经理', directory: T6,
    joinedAt: '2026-12-25T09:00:00Z',
  };
  const inviteDetail: JsonRow = {
    ...inviteRow, sessionTitle: '[星河项目]开发工程师', firstPrompt: '首条 prompt',
  };

  const buttonByText = (document: Document, text: string): HTMLButtonElement => {
    const found = [...document.querySelectorAll('button')].find((button) => button.textContent === text);
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };

  const refreshPanel = async (panel: Awaited<ReturnType<typeof mountPanel>>): Promise<void> => {
    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle(16);
  };

  const groupService = (
    overrides: {
      invites?: () => JsonRow | null;
      bindings?: () => JsonRow | null;
      invite?: () => JsonRow | null;
      bind?: (body: JsonRow | null) => JsonRow;
    } = {},
  ) => (method: string, path: string, body: JsonRow | null): JsonRow | null => {
    if (path === '/group/invites') return overrides.invites ? overrides.invites() : { ok: true, payload: { invites: [] } };
    if (path === '/group/bindings') return overrides.bindings ? overrides.bindings() : { ok: true, payload: { bindings: [] } };
    if (method === 'POST' && path === '/group/invite') {
      return overrides.invite ? overrides.invite() : { ok: true, payload: inviteDetail };
    }
    if (method === 'POST' && path === '/group/bind') {
      return overrides.bind ? overrides.bind(body) : { ok: true, payload: {} };
    }
    return null;
  };

  test('renders both group sections; ordinary failures keep the last rows and disabled hides them', async () => {
    let invitesMode: 'ok' | 'disabled' | 'fail' = 'ok';
    let bindingsMode: 'ok' | 'disabled' | 'fail' = 'ok';
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({
        invites: () => {
          if (invitesMode === 'disabled') return { ok: true, disabled: true };
          if (invitesMode === 'fail') return { ok: false, code: 'daemon-unavailable', message: 'down' };
          return { ok: true, payload: { invites: [inviteRow] } };
        },
        bindings: () => {
          if (bindingsMode === 'disabled') return { ok: true, disabled: true };
          if (bindingsMode === 'fail') return { ok: false, code: 'daemon-unavailable', message: 'down' };
          return { ok: true, payload: { bindings: [bindingRow] } };
        },
      }),
    });
    await settle();
    const text = () => panel.document.body.textContent ?? '';
    expect(text()).toContain('待加入工作组');
    expect(text()).toContain('开发工程师 · 星河项目');
    expect(text()).toContain('负责开发');
    expect(text()).toContain('MacBook');
    expect(buttonByText(panel.document, '加入工作组')).toBeTruthy();
    expect(text()).toContain('我的项目组');
    const bindingCard = mustFind<HTMLElement>(panel.document, '[data-role="group-binding-card"]');
    expect(mustFind<HTMLElement>(bindingCard, '.t b').textContent).toBe('星河项目');
    expect(mustFind<HTMLElement>(bindingCard, '[data-role="group-binding"] .gnm').textContent).toBe('开发工程师');
    expect(buttonByText(panel.document, '打开会话')).toBeTruthy();
    expect(buttonByText(panel.document, '重新加入')).toBeTruthy();
    const joinButton = buttonByText(panel.document, '加入工作组');
    const openButton = buttonByText(panel.document, '打开会话');
    const rejoinButton = buttonByText(panel.document, '重新加入');
    expect(joinButton.classList.contains('pri')).toBe(true);
    expect(openButton.classList.contains('pri')).toBe(false);
    expect(openButton.classList.contains('link')).toBe(false);
    expect(rejoinButton.classList.contains('link')).toBe(true);
    expect(rejoinButton.classList.contains('pri')).toBe(false);
    const invite = mustFind<HTMLElement>(panel.document, '[data-role="group-invite"]');
    expect(mustFind<HTMLElement>(invite, '.tags > .tag').textContent).toBe('主空间');
    expect(mustFind<HTMLElement>(invite, '.m').textContent).toBe('负责开发 · MacBook');

    invitesMode = 'fail';
    bindingsMode = 'fail';
    await refreshPanel(panel);
    expect(text()).toContain('待加入工作组');
    expect(text()).toContain('我的项目组');

    invitesMode = 'disabled';
    bindingsMode = 'disabled';
    await refreshPanel(panel);
    expect(text()).not.toContain('待加入工作组');
    expect(text()).not.toContain('我的项目组');
  });

  test('joining calls invite -> startSession -> bind(rebind=false) in order', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ invites: () => ({ ok: true, payload: { invites: [inviteRow] } }) }),
    });
    await settle();
    buttonByText(panel.document, '加入工作组').click();
    await settle(14);
    const dialog = mustFind<HTMLElement>(panel.document, '.dlg[data-role="group-join"], .mask[data-role="group-join"] .dlg');
    expect(dialog.textContent).toContain('加入工作组');
    expect(dialog.textContent).toContain('负责开发');

    // While the dialog owns the screen, polling must not rebuild it.
    const input = mustFind<HTMLInputElement>(dialog, '.field input');
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    await refreshPanel(panel);
    expect(mustFind<HTMLInputElement>(panel.document, '.field input').value).toBe(T5);

    buttonByText(panel.document, '确认加入').click();
    await settle(20);
    expect(panel.started).toHaveLength(1);
    const request = panel.started[0];
    expect(request?.providerId).toBe('xuangene');
    expect(request?.id).toBe('mem-1');
    expect(request?.title).toBe('[星河项目]开发工程师');
    expect(request?.text).toBe('首条 prompt');
    expect(request?.url).toBe(`https://xuangene.local/project-group/${GROUP_ID}/mem-1`);
    expect(request?.directory).toBe(T5);
    expect(request?.navigation).toBe('preserve');
    expect(request?.metadata).toEqual({
      openchamber: { xuangene: { projectGroup: { groupId: GROUP_ID, memberId: 'mem-1', workspaceId: WS_ID } } },
    });
    const groupPosts = panel.serviceCalls
      .filter((call) => call.method === 'POST' && (call.path === '/group/invite' || call.path === '/group/bind'))
      .map((call) => call.path);
    expect(groupPosts.slice(0, 2)).toEqual(['/group/invite', '/group/bind']);
    const bound = panel.serviceCalls.find((call) => call.path === '/group/bind');
    expect(bound?.body).toEqual({
      memberId: 'mem-1', sessionId: 'ses_model', directory: T5, promptDispatched: true, rebind: false, workspaceId: WS_ID,
    });
    expect(panel.document.querySelector('[data-role="group-join"]')).toBeNull();
    expect(panel.toasts).toContain('已加入工作组');
    expect(panel.opened).toEqual(['ses_model']);
  });

  test('invite row omits the workspace tag when workspaceName is empty', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({
        invites: () => ({ ok: true, payload: { invites: [{ ...inviteRow, workspaceName: '   ' }] } }),
      }),
    });
    await settle();
    const invite = mustFind<HTMLElement>(panel.document, '[data-role="group-invite"]');
    expect(invite.querySelector('.tags')).toBeNull();
    expect(buttonByText(panel.document, '加入工作组').classList.contains('pri')).toBe(true);
  });

  test('invite row shows the workspace tag exactly like a task row', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ invites: () => ({ ok: true, payload: { invites: [inviteRow] } }) }),
    });
    await settle();
    const invite = mustFind<HTMLElement>(panel.document, '[data-role="group-invite"]');
    expect(mustFind<HTMLElement>(invite, '.tags > .tag').textContent).toBe('主空间');
    expect(invite.querySelector('.tags > .tag')?.classList.contains('tag')).toBe(true);
  });

  test('closing with Escape dismisses the dialog and refreshes the lists', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ invites: () => ({ ok: true, payload: { invites: [inviteRow] } }) }),
    });
    await settle();
    buttonByText(panel.document, '加入工作组').click();
    await settle(14);
    expect(panel.document.querySelector('[data-role="group-join"]')).not.toBeNull();
    panel.document.dispatchEvent(new panel.window.KeyboardEvent('keydown', { key: 'Escape' }));
    await settle(16);
    expect(panel.document.querySelector('[data-role="group-join"]')).toBeNull();
  });

  test('startSession failure and prompt-not-sent never call bind', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ invites: () => ({ ok: true, payload: { invites: [inviteRow] } }) }),
      startSession: () => ({ sessionId: null, sent: 'skipped', directory: T5, failure: 'session-create-failed' }),
    });
    await settle();
    buttonByText(panel.document, '加入工作组').click();
    await settle(14);
    const input = mustFind<HTMLInputElement>(panel.document, '.field input');
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    buttonByText(panel.document, '确认加入').click();
    await settle(18);
    expect(panel.started).toHaveLength(1);
    expect(panel.serviceCalls.some((call) => call.path === '/group/bind')).toBe(false);
    expect(panel.document.body.textContent).toContain('没能在这个目录建出会话');
    expect(panel.document.querySelector('[data-role="group-join"]')).not.toBeNull();
    expect(panel.opened).toEqual([]);

    const noPrompt = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ invites: () => ({ ok: true, payload: { invites: [inviteRow] } }) }),
      startSession: () => ({ sessionId: 'ses_model', sent: 'no-model', directory: T5 }),
    });
    await settle();
    buttonByText(noPrompt.document, '加入工作组').click();
    await settle(14);
    const secondInput = mustFind<HTMLInputElement>(noPrompt.document, '.field input');
    secondInput.value = T5;
    secondInput.dispatchEvent(new noPrompt.window.Event('input'));
    buttonByText(noPrompt.document, '确认加入').click();
    await settle(18);
    expect(noPrompt.started).toHaveLength(1);
    expect(noPrompt.serviceCalls.some((call) => call.path === '/group/bind')).toBe(false);
    expect([...noPrompt.document.querySelectorAll('button')].some((button) => button.textContent === '重试绑定')).toBe(false);
    expect(noPrompt.opened).toEqual([]);
  });

  test('bind failure retries on the same session and promotes a conflict to rebind without creating a session', async () => {
    let bindCalls = 0;
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({
        invites: () => ({ ok: true, payload: { invites: [inviteRow] } }),
        bind: () => {
          bindCalls += 1;
          if (bindCalls === 1) return { ok: false, code: 'server', message: '500' };
          if (bindCalls === 2) return { ok: false, code: 'conflict', message: 'already bound' };
          return { ok: true, payload: {} };
        },
      }),
    });
    await settle();
    buttonByText(panel.document, '加入工作组').click();
    await settle(14);
    const input = mustFind<HTMLInputElement>(panel.document, '.field input');
    input.value = T5;
    input.dispatchEvent(new panel.window.Event('input'));
    buttonByText(panel.document, '确认加入').click();
    await settle(18);
    expect(panel.started).toHaveLength(1);
    expect(bindCalls).toBe(1);
    expect(panel.document.body.textContent).toContain('500');
    expect(buttonByText(panel.document, '重试绑定')).toBeTruthy();
    expect(panel.opened).toEqual([]);

    buttonByText(panel.document, '重试绑定').click();
    await settle(18);
    expect(bindCalls).toBe(3);
    expect(panel.started).toHaveLength(1);
    const binds = panel.serviceCalls.filter((call) => call.path === '/group/bind');
    expect(binds).toHaveLength(3);
    expect(binds[0]?.body).toMatchObject({ sessionId: 'ses_model', rebind: false, promptDispatched: true });
    expect(binds[1]?.body).toMatchObject({ sessionId: 'ses_model', rebind: false, promptDispatched: true });
    expect(binds[2]?.body).toMatchObject({ sessionId: 'ses_model', rebind: true, promptDispatched: true });
    expect(panel.document.querySelector('[data-role="group-join"]')).toBeNull();
    expect(panel.opened).toEqual(['ses_model']);
  });

  test('rejoin flow uses rebind=true and starts a new session', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ bindings: () => ({ ok: true, payload: { bindings: [bindingRow] } }) }),
    });
    await settle();
    buttonByText(panel.document, '重新加入').click();
    await settle(14);
    expect(panel.document.body.textContent).toContain('重新加入项目组');
    buttonByText(panel.document, '确认加入').click();
    await settle(18);
    expect(panel.started).toHaveLength(1);
    const bound = panel.serviceCalls.find((call) => call.path === '/group/bind');
    expect(bound?.body).toMatchObject({
      memberId: 'mem-1', sessionId: 'ses_model', directory: T5, promptDispatched: true, rebind: true, workspaceId: WS_ID,
    });
    expect(panel.opened).toEqual(['ses_model']);
  });

  test('open-session failure toasts and the row keeps its rejoin entry', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      openSession: { code: 'NO_SESSION' },
      respondService: groupService({ bindings: () => ({ ok: true, payload: { bindings: [bindingRow] } }) }),
    });
    await settle();
    buttonByText(panel.document, '打开会话').click();
    await settle(12);
    expect(panel.opened).toEqual(['ses_bound']);
    expect(panel.toasts).toContain('找不到这个会话，可能已删除或属于其他运行环境');
    expect(buttonByText(panel.document, '重新加入')).toBeTruthy();
  });

  test('same-group bindings render as one card with role rows and no directory text', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ bindings: () => ({ ok: true, payload: { bindings: [bindingRow, bindingRow2] } }) }),
    });
    await settle();
    const section = mustFind<HTMLElement>(panel.document, '[data-role="group-bindings"]');
    expect(mustFind<HTMLElement>(section, '.sh .n').textContent).toBe('1');
    const cards = [...section.querySelectorAll<HTMLElement>('[data-role="group-binding-card"]')];
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(mustFind<HTMLElement>(card, '.t b').textContent).toBe('星河项目');
    expect(card.querySelector('.t .tag')).toBeNull();
    const rows = [...card.querySelectorAll<HTMLElement>('[data-role="group-binding"]')];
    expect(rows.map((row) => mustFind<HTMLElement>(row, '.gnm').textContent)).toEqual(['开发工程师', '项目经理']);
    expect(card.querySelectorAll('.gsep')).toHaveLength(1);
    const cardText = card.textContent ?? '';
    expect(cardText).not.toContain(T5);
    expect(cardText).not.toContain(T6);
    expect(cardText.toLowerCase()).not.toContain('t5');
    expect(cardText.toLowerCase()).not.toContain('t6');
  });

  test('different groups render one card each and the badge counts groups', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({
        bindings: () => ({ ok: true, payload: { bindings: [bindingRow, otherBindingRow] } }),
      }),
    });
    await settle();
    const section = mustFind<HTMLElement>(panel.document, '[data-role="group-bindings"]');
    expect(mustFind<HTMLElement>(section, '.sh .n').textContent).toBe('2');
    const cards = [...section.querySelectorAll<HTMLElement>('[data-role="group-binding-card"]')];
    expect(cards.map((card) => mustFind<HTMLElement>(card, '.t b').textContent)).toEqual(['星河项目', '飞星项目']);
  });

  test('each role row opens and rejoins with its own binding', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ bindings: () => ({ ok: true, payload: { bindings: [bindingRow, bindingRow2] } }) }),
    });
    await settle();
    const rows = [...panel.document.querySelectorAll<HTMLElement>('[data-role="group-binding"]')];
    expect(rows).toHaveLength(2);
    const rowButton = (row: HTMLElement, text: string): HTMLButtonElement => {
      const found = [...row.querySelectorAll('button')].find((button) => button.textContent === text);
      if (!found) throw new Error(`Missing row button: ${text}`);
      return found;
    };

    rowButton(rows[0]!, '打开会话').click();
    await settle(12);
    rowButton(rows[1]!, '打开会话').click();
    await settle(12);
    expect(panel.opened).toEqual(['ses_bound', 'ses_bound_2']);

    rowButton(rows[1]!, '重新加入').click();
    const dialog = mustFind<HTMLElement>(panel.document, '.mask[data-role="group-join"] .dlg');
    expect(mustFind<HTMLElement>(dialog, '.sum .k').textContent).toBe('[星河项目]项目经理');
    await settle(14);
    const loaded = mustFind<HTMLElement>(panel.document, '.mask[data-role="group-join"] .dlg');
    expect(mustFind<HTMLInputElement>(loaded, '.field input').value).toBe(T6);
    const inviteCalls = panel.serviceCalls.filter((call) => call.method === 'POST' && call.path === '/group/invite');
    expect(inviteCalls[0]?.body).toMatchObject({ memberId: 'mem-2', workspaceId: WS_ID });

    const cancel = [...loaded.querySelectorAll('button')].find((button) => button.textContent === '取消');
    cancel?.click();
    await settle(12);
    const freshRows = [...panel.document.querySelectorAll<HTMLElement>('[data-role="group-binding"]')];
    rowButton(freshRows[0]!, '重新加入').click();
    const secondDialog = mustFind<HTMLElement>(panel.document, '.mask[data-role="group-join"] .dlg');
    expect(mustFind<HTMLElement>(secondDialog, '.sum .k').textContent).toBe('[星河项目]开发工程师');
    await settle(14);
    const secondLoaded = mustFind<HTMLElement>(panel.document, '.mask[data-role="group-join"] .dlg');
    expect(mustFind<HTMLInputElement>(secondLoaded, '.field input').value).toBe(T5);
    const secondCall = panel.serviceCalls.filter((call) => call.method === 'POST' && call.path === '/group/invite')[1];
    expect(secondCall?.body).toMatchObject({ memberId: 'mem-1', workspaceId: WS_ID });
  });

  test('single-role card has no separator and uses secondary styles for its actions', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: groupService({ bindings: () => ({ ok: true, payload: { bindings: [bindingRow] } }) }),
    });
    await settle();
    const cards = [...panel.document.querySelectorAll<HTMLElement>('[data-role="group-binding-card"]')];
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.querySelectorAll('[data-role="group-binding"]')).toHaveLength(1);
    expect(card.querySelectorAll('.gsep')).toHaveLength(0);
    const buttons = [...card.querySelectorAll('button')];
    const openButton = buttons.find((button) => button.textContent === '打开会话');
    const rejoinButton = buttons.find((button) => button.textContent === '重新加入');
    expect(openButton?.classList.contains('pri')).toBe(false);
    expect(openButton?.classList.contains('link')).toBe(false);
    expect(rejoinButton?.classList.contains('link')).toBe(true);
    expect(rejoinButton?.classList.contains('pri')).toBe(false);
  });
});

describe('workspace invitation card', () => {
  const inviteRow = (id: string, extra: JsonRow = {}): JsonRow => ({
    id,
    workspaceId: `ws-${id}`,
    workspaceName: `空间${id}`,
    inviterName: '小王',
    inviterEmail: 'wang@example.com',
    role: 'member',
    status: 'pending',
    createdAt: '2026-12-31T00:00:00Z',
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    ...extra,
  });

  const rowButton = (row: ParentNode, text: string): HTMLButtonElement => {
    const found = [...row.querySelectorAll('button')].find((button) => button.textContent === text);
    if (!found) throw new Error(`Missing row button: ${text}`);
    return found;
  };

  const refreshPanel = async (panel: Awaited<ReturnType<typeof mountPanel>>): Promise<void> => {
    Object.defineProperty(panel.document, 'visibilityState', { value: 'visible', configurable: true });
    panel.document.dispatchEvent(new panel.window.Event('visibilitychange'));
    await settle(16);
  };

  const invitesService = (
    overrides: {
      get?: () => JsonRow | null;
      accept?: (body: JsonRow | null) => JsonRow;
      decline?: (body: JsonRow | null) => JsonRow;
    } = {},
  ) => (method: string, path: string, body: JsonRow | null): JsonRow | null => {
    if (path === '/workspace/invites') {
      return overrides.get ? overrides.get() : { ok: true, payload: { invitations: [] } };
    }
    if (method === 'POST' && path === '/workspace/invites/accept') {
      return overrides.accept ? overrides.accept(body) : { ok: true, payload: { invitationId: 'a', workspaceName: '空间a' } };
    }
    if (method === 'POST' && path === '/workspace/invites/decline') {
      return overrides.decline ? overrides.decline(body) : { ok: true, payload: { invitationId: 'a', status: 'declined' } };
    }
    return null;
  };

  test('no invites renders no section', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService(),
    });
    await settle();
    expect(panel.document.querySelector('[data-role="workspace-invites"]')).toBe(null);
  });

  test('renders before tasksView with count, row content and primary-first actions', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService({
        get: () => ({
          ok: true,
          payload: {
            invitations: [
              inviteRow('a', { workspaceName: '主空间', inviterName: '小王', inviterEmail: 'wang@example.com', role: 'admin' }),
              inviteRow('b'),
            ],
          },
        }),
      }),
    });
    await settle();
    const section = mustFind<HTMLElement>(panel.document, '[data-role="workspace-invites"]');
    expect(mustFind<HTMLElement>(section, '.sh b').textContent).toBe('空间邀请');
    expect(mustFind<HTMLElement>(section, '.sh .n').textContent).toBe('2');
    const todoHead = [...panel.document.querySelectorAll<HTMLElement>('.sh')]
      .find((head) => head.querySelector('b')?.textContent === '待办');
    if (!todoHead?.parentElement) throw new Error('Missing tasksView');
    const panelEl = mustFind<HTMLElement>(panel.document, '.panel');
    const children = [...panelEl.children];
    expect(children.indexOf(section)).toBeLessThan(children.indexOf(todoHead.parentElement));

    const rows = [...section.querySelectorAll<HTMLElement>('[data-role="workspace-invite"]')];
    expect(rows).toHaveLength(2);
    const first = rows[0]!;
    const name = mustFind<HTMLElement>(first, '.t b');
    expect(name.textContent).toBe('小王 邀请你加入空间：主空间');
    expect(name.title).toBe('小王 邀请你加入空间：主空间');
    expect(first.querySelector('.t .tags')).toBe(null);
    const meta = mustFind<HTMLElement>(first, '.wsinv-meta');
    expect(meta.textContent).toBe('管理员 · 1 小时内过期');
    expect(meta.title).toBe('管理员 · 1 小时内过期\nwang@example.com');
    expect(meta.classList.contains('m')).toBe(false);
    expect(panel.document.getElementById('xg-style')?.textContent ?? '').toContain('.wsinv-meta{');
    const accept = rowButton(first, '接受');
    const decline = rowButton(first, '拒绝');
    expect(accept.classList.contains('pri')).toBe(true);
    expect(decline.classList.contains('pri')).toBe(false);
    expect(decline.classList.contains('danger')).toBe(false);
    expect(accept.dataset.focus).toBe('wsinvite-accept:a');
    expect(decline.dataset.focus).toBe('wsinvite-decline:a');
    expect(accept.compareDocumentPosition(decline) & panel.window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('uses the inviter email as the heading when the name is empty and hides meta when empty', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService({
        get: () => ({
          ok: true,
          payload: {
            invitations: [
              inviteRow('a', { workspaceName: '主空间', inviterName: '', inviterEmail: 'li@example.com' }),
              inviteRow('b', { role: '', expiresAt: 'not-a-date' }),
            ],
          },
        }),
      }),
    });
    await settle();
    const rows = [...panel.document.querySelectorAll<HTMLElement>('[data-role="workspace-invite"]')];
    expect(rows).toHaveLength(2);
    const first = rows[0]!;
    const heading = mustFind<HTMLElement>(first, '.t b');
    expect(heading.textContent).toBe('li@example.com 邀请你加入空间：主空间');
    expect(heading.title).toBe('li@example.com 邀请你加入空间：主空间');
    const meta = mustFind<HTMLElement>(first, '.wsinv-meta');
    expect(meta.textContent).toBe('成员 · 1 小时内过期');
    expect(meta.title).toBe('成员 · 1 小时内过期\nli@example.com');
    expect(rows[1]!.querySelector('.wsinv-meta')).toBe(null);
    expect(mustFind<HTMLElement>(rows[1]!, '.t b').textContent).toBe('小王 邀请你加入空间：空间b');
  });

  test('renders with an empty workspace list or a stopped daemon', async () => {
    const emptyWorkspaces = await mountPanel({
      state: 'ready', projects: [], workspaces: [],
      respondService: invitesService({ get: () => ({ ok: true, payload: { invitations: [inviteRow('a')] } }) }),
    });
    await settle();
    expect(emptyWorkspaces.document.querySelector('[data-role="workspace-invites"]')).not.toBe(null);

    const stopped = await mountPanel({
      state: 'ready', projects: [], pending: [],
      status: { ok: true, binary: { path: 'xuangene', installedVersion: '1.0.0' }, running: { running: false, state: 'stopped' } },
      respondService: (method, path, body) => {
        if (method === 'POST' && path === '/daemon/start') return { ok: true };
        return invitesService({ get: () => ({ ok: true, payload: { invitations: [inviteRow('a')] } }) })(method, path, body);
      },
    });
    await settle(16);
    expect(stopped.document.querySelector('[data-role="workspace-invites"]')).not.toBe(null);
  });

  test('accept keeps button width while busy, posts invitationId, removes locally and toasts success', async () => {
    let invites: JsonRow[] = [inviteRow('a', { workspaceName: '主空间' })];
    const panel = await mountPanel({
      state: 'ready', projects: [], holdInviteAction: true,
      respondService: (method, path, body) => {
        if (method === 'POST' && path === '/workspace/invites/accept') {
          invites = [];
          return {
            ok: true,
            payload: {
              invitationId: jsonRow(body)?.invitationId,
              workspaceId: 'ws-a',
              workspaceName: '主空间',
              role: 'member',
            },
          };
        }
        return invitesService({ get: () => ({ ok: true, payload: { invitations: invites } }) })(method, path, body);
      },
    });
    await settle();
    const row = mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]');
    const accept = rowButton(row, '接受');
    accept.click();
    await settle(2);

    const post = panel.serviceCalls.find((call) => call.method === 'POST' && call.path === '/workspace/invites/accept');
    expect(post?.body).toEqual({ invitationId: 'a' });
    const busyRow = mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]');
    const busyAccept = rowButton(busyRow, '接受');
    const busyDecline = rowButton(busyRow, '拒绝');
    expect(busyAccept.disabled).toBe(true);
    expect(busyDecline.disabled).toBe(true);
    expect(busyAccept.textContent).toBe('接受');
    expect(busyDecline.textContent).toBe('拒绝');

    const getsBefore = panel.requests.filter((path) => path === '/workspace/invites').length;
    panel.releaseInviteAction();
    await settle(16);
    expect(panel.document.querySelector('[data-role="workspace-invites"]')).toBe(null);
    expect(panel.document.querySelector('[data-role="workspace-invite"]')).toBe(null);
    expect(panel.toastKinds).toContainEqual({ message: '已加入空间 主空间', kind: 'success' });
    expect(panel.requests.filter((path) => path === '/workspace/invites').length).toBeGreaterThan(getsBefore);
    expect(panel.serviceCalls.some((call) => call.path === '/daemon/restart')).toBe(false);
  });

  test('decline removes the invite and shows an info toast without notifying membership', async () => {
    let invites: JsonRow[] = [inviteRow('a')];
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: (method, path, body) => {
        if (method === 'POST' && path === '/workspace/invites/decline') {
          invites = [];
          return { ok: true, payload: { invitationId: 'a', status: 'declined' } };
        }
        return invitesService({ get: () => ({ ok: true, payload: { invitations: invites } }) })(method, path, body);
      },
    });
    await settle();
    const row = mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]');
    rowButton(row, '拒绝').click();
    await settle(16);
    const post = panel.serviceCalls.find((call) => call.method === 'POST' && call.path === '/workspace/invites/decline');
    expect(post?.body).toEqual({ invitationId: 'a' });
    expect(panel.document.querySelector('[data-role="workspace-invite"]')).toBe(null);
    expect(panel.toastKinds).toContainEqual({ message: '已拒绝空间邀请', kind: 'info' });
  });

  test('gone and already_member failures remove the row without an error banner', async () => {
    const scenarios = [
      { code: 'expired', kind: 'info', message: '该邀请已被处理或已过期' },
      { code: 'invitation_not_pending', kind: 'info', message: '该邀请已被处理或已过期' },
      { code: 'not-found', kind: 'info', message: '该邀请已被处理或已过期' },
      { code: 'already_member', kind: 'success', message: '你已是该空间成员' },
    ];
    for (const scenario of scenarios) {
      let handled = false;
      const panel = await mountPanel({
        state: 'ready', projects: [],
        respondService: (method, path, body) => {
          if (method === 'POST' && path === '/workspace/invites/accept') {
            handled = true;
            return { ok: false, code: scenario.code, message: 'x' };
          }
          return invitesService({
            get: () => ({ ok: true, payload: { invitations: handled ? [] : [inviteRow('a')] } }),
          })(method, path, body);
        },
      });
      await settle();
      rowButton(mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]'), '接受').click();
      await settle(16);
      expect(panel.document.querySelector('[data-role="workspace-invite"]')).toBe(null);
      expect(panel.document.querySelector('.error')).toBe(null);
      expect(panel.toastKinds).toContainEqual({ message: scenario.message, kind: scenario.kind });
      expect(panel.toastKinds.some((toast) => toast.kind === 'error')).toBe(false);
    }
  });

  test('no_seats keeps the invite, re-enables buttons and shows an error toast', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService({
        get: () => ({ ok: true, payload: { invitations: [inviteRow('a')] } }),
        accept: () => ({ ok: false, code: 'no_seats', message: '席位已满' }),
      }),
    });
    await settle();
    rowButton(mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]'), '接受').click();
    await settle(14);
    const row = mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]');
    expect(rowButton(row, '接受').disabled).toBe(false);
    expect(rowButton(row, '拒绝').disabled).toBe(false);
    expect(panel.toastKinds).toContainEqual({ message: '席位已满', kind: 'error' });
  });

  test('other failures keep the invite and toast the detail', async () => {
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService({
        get: () => ({ ok: true, payload: { invitations: [inviteRow('a')] } }),
        accept: () => ({ ok: false, code: 'server', message: '平台 500' }),
      }),
    });
    await settle();
    rowButton(mustFind<HTMLElement>(panel.document, '[data-role="workspace-invite"]'), '接受').click();
    await settle(14);
    expect(panel.document.querySelector('[data-role="workspace-invite"]')).not.toBe(null);
    expect(panel.toastKinds).toContainEqual({ message: '操作未完成，请稍后重试：平台 500', kind: 'error' });
  });

  test('a disabled reply hides the whole section on the next refresh', async () => {
    let disabled = false;
    const panel = await mountPanel({
      state: 'ready', projects: [],
      respondService: invitesService({
        get: () => (disabled ? { ok: true, disabled: true } : { ok: true, payload: { invitations: [inviteRow('a')] } }),
      }),
    });
    await settle();
    expect(panel.document.querySelector('[data-role="workspace-invites"]')).not.toBe(null);
    disabled = true;
    await refreshPanel(panel);
    expect(panel.document.querySelector('[data-role="workspace-invites"]')).toBe(null);
  });
});
