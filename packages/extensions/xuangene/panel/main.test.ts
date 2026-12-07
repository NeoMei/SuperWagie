// The dialog is driven through the real guest protocol: the panel bundle runs in
// happy-dom and the host answers like PluginPane does. These cases are the ones
// that used to need a real machine: a loading snapshot landing late, a failed
// read, and a directory only known from a finished task.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Window } from '../../../ui/node_modules/happy-dom/lib/index.js';
import { guestMessageSchema } from '../../../sdk/src/schemas.ts';
import type { GuestLoadState, GuestMessage, GuestModelOption, GuestProject, GuestTaskDetail, HostMessage, HostReadyContext, HostResultPayload, StartSessionRequest } from '../../../sdk/src/index.ts';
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

const mountPanel = async (options: { state: GuestLoadState; projects: GuestProject[]; tasks?: unknown[]; running?: unknown[]; pending?: unknown[]; roles?: unknown[]; daemonName?: string | null; daemonStatus?: string; features?: HostReadyContext['features']; models?: GuestModelOption[]; context?: string; bindOk?: boolean; directoryKind?: string; status?: unknown; release?: unknown; job?: unknown }) => {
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
  let subscription = '';
  const started: StartSessionRequest[] = [];
  const details: GuestTaskDetail[] = [];
  const requests: string[] = [];
  const opened: string[] = [];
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

  spyOn(parent, 'postMessage').mockImplementation((data) => {
    const message = guestMessageSchema.parse(data);
    queueMicrotask(() => {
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
      if (message.type === 'list-models') {
        reply(message, { models: options.models ?? [], current: null });
        return;
      }
      if (message.type === 'start-session') {
        started.push(message.payload);
        reply(message, { sessionId: 'ses_model', sent: 'sent' });
        return;
      }
      if (message.type === 'pick-directory') {
        reply(message, { path: 'D:\\picked\\dir' });
        return;
      }
      if (message.type === 'open-session') {
        opened.push(message.payload.sessionId);
        reply(message);
        return;
      }
      if (message.type === 'storage') {
        const op = message.payload.op;
        reply(message, op === 'get'
          ? { storage: true, op, found: false }
          : { storage: true, op });
        return;
      }
      if (message.type === 'service-request') {
        const path = message.payload.path;
        requests.push(path);
        if (path === '/status') {
          reply(message, { status: 200, body: JSON.stringify(options.status ?? { ok: true, binary: { path: 'xuangene', installedVersion: '1.0.0' }, running: { running: false, state: 'stopped' } }) });
        } else if (path.startsWith('/job/')) {
          reply(message, { status: 200, body: JSON.stringify(options.job ?? { ok: true, state: 'running', phase: 'download' }) });
        } else if (path === '/tasks') {
          reply(message, { status: 200, body: JSON.stringify({ ok: true, payload: {
            daemon: { status: options.daemonStatus ?? 'online', name: options.daemonName ?? null },
            roles: options.roles ?? [],
            pending: options.pending ?? [pendingTask(null)],
            claimed: [], running: options.running ?? [], completed: options.tasks ?? [],
          } }) });
        } else if (path.startsWith('/task/show')) {
          reply(message, { status: 200, body: JSON.stringify({ ok: true, payload: {
            taskId: 'tsk_pending', issueTitle: '目录测试', directory: null, project: { title: 'T5' }, context: { text: options.context ?? '任务正文' },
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
          reply(message, { status: 200, body: JSON.stringify(options.release ?? { ok: true, update_available: false }) });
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
    opened,
    get logOpens() { return logOpens; },
    openTask: (taskId: string, directory: string | null) => send({
      channel: 'openchamber.sdk', v: 1, type: 'open-task', payload: { taskId, directory },
    }),
    setSnapshot: (nextState: GuestLoadState, nextProjects: GuestProject[] = []) => {
      state = nextState;
      projects = nextProjects;
      publishProjects();
    },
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

  test('详情区在宿主支持时给「展开」，把标题和正文原样交给宿主', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], features: { taskDetail: true } });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    const expand = [...panel.document.querySelectorAll<HTMLButtonElement>('.dlg button')]
      .find((button) => button.textContent === '展开');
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
      .find((button) => button.textContent === '展开');
    if (!expand) throw new Error('Missing expand button');
    expand.click();
    for (let index = 0; index < 6; index++) await tick();
    expect(panel.details).toHaveLength(1);
    expect(panel.details[0].body).toHaveLength(40_000);
  });

  test('旧宿主没有能力位时不渲染「展开」', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [] });
    takeButton(panel.document).click();
    for (let index = 0; index < 8; index++) await tick();
    expect([...panel.document.querySelectorAll('.dlg button')].map((button) => button.textContent)).not.toContain('展开');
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

  test('目录不存在时拦在 claim 之前', async () => {
    const panel = await mountPanel({ state: 'ready', projects: [], directoryKind: 'missing' });
    await completeHandoff(panel);

    expect(panel.started).toHaveLength(0);
    expect(panel.requests).not.toContain('/task/claim');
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
  workflowId: 'wf_1',
  workflowName: '人机协同测试1202',
  nodeId: 'n_1',
  nodeName: '模块',
  runtimeId: 'r_1',
  runtimeName: null,
  workflowUrl: 'https://kf.example/1',
  ...overrides,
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
});

describe('服务卡', () => {
  test('五种状态各只有一张卡，版本与自启在卡里，任务区在卡之后', async () => {
    const cases = [
      { status: runningStatus, word: '运行中', version: true, toggle: true, actions: ['重启', '停止', '日志'] },
      { status: stoppedStatus, word: '已停止', version: true, toggle: true, actions: ['启动', '日志'] },
      { status: notInstalledStatus, word: '未安装', version: false, toggle: false, actions: ['一键安装'] },
      { status: { ok: false, code: 'daemon-timeout' }, word: '无响应', version: false, toggle: false, actions: ['重启', '日志'] },
      { status: { ok: false, code: 'status-failed' }, word: '出错', version: false, toggle: false, actions: ['重试', '重启', '日志'] },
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

      const head = mustFind<HTMLElement>(document, '.head');
      expect(document.querySelector('.head .ver')).toBeNull();
      expect(head.textContent).not.toContain('1.1.7');
      expect((card.textContent.match(/1\.1\.7/g) ?? []).length).toBe(item.version ? 1 : 0);
      expect(card.querySelector('.sw') !== null).toBe(item.toggle);
      expect(rowActions(card)).toEqual(item.actions);

      if (item.version) {
        const rows = card.querySelectorAll('.row.wrap');
        const secondRow = rows[1];
        if (!secondRow) throw new Error('Missing second row');
        // The right edge holds only the login switch; the check lives in the sentence.
        expect(secondRow.querySelectorAll('.acts.right button')).toHaveLength(0);
        expect(secondRow.querySelector('.facts .link')).not.toBeNull();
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

  test('安装进行中不出现行内按钮，进度落在第三行', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...notInstalledStatus, busy: { id: 'job_1', state: 'running' } },
      job: { ok: true, state: 'running', phase: 'download', bytes: 1024, total: 2048 },
    });
    const card = mustFind<HTMLElement>(panel.document, '.svc');

    expect(card.textContent).toContain('安装中');
    expect(card.querySelectorAll('button')).toHaveLength(0);
    expect(card.querySelector('.divider')).toBeNull();
    expect(card.querySelector('.progress')).not.toBeNull();
  });

  test('更新进行中：状态变「升级中」，隐藏行内按钮，只留带语义的进度', async () => {
    const panel = await mountPanel({
      state: 'ready',
      projects: [],
      status: { ...runningStatus, busy: { id: 'job_2', state: 'running' } },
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
