import { describe, expect, it } from 'vitest';
import { retryBrowserButton, readActionablePage, matchingWebClick, readBrowserPage, browserCommand, canRetryBrowserVisually, checkedBrowserCommand, requiresBrowserRef } from './superpilot-browser.js';

const window = { owner_name: 'Google Chrome', window_title: 'Fixture - Google Chrome' };
const agent = { tab_id: 21, scope: 'agent', url: 'https://example.test/search?q=private', title: 'Fixture', active: true };
const snapshot = { tab_id: 21, text: '@vom 1\nL1 page\n @e1 searchbox "Search"\n @e2 link "First"\n @e3 link "Second"\n @e4 combobox "City"\n @e5 textbox "Password"' };
const read = async (args) => args[0] === 'tab' ? { tabs: [agent] } : snapshot;

describe('scoped BrowserSkill page', () => {
  it('binds search, Enter, second link and selection to observed refs only', async () => {
    const page = await readBrowserPage(window, null, read);
    const action = (act) => JSON.parse(browserCommand(act, page).slice(11));
    expect(action({ type: 'web_fill', ref_id: '@e1', text: 'hello world' }).value).toBe('hello world');
    expect(action({ type: 'web_press', ref_id: '@e1', keys: 'enter' }).value).toBe('Enter');
    expect(action({ type: 'web_click', ref: '@e3' })).toMatchObject({ tab_id: 21, expected_text: 'Second' });
    expect(action({ type: 'web_select', ref: '@e4', value: 'HZ' }).value).toBe('HZ');
    for (const ref of ['@e5', '@e99', '#css']) expect(browserCommand({ type: 'web_click', ref }, page)).toBeNull();
    expect(browserCommand({ type: 'web_press', ref: '@e1', keys: 'Cmd+A' }, page)).toBeNull();
  });
  it('falls back on unavailable, ambiguous, user-owned or mismatched tabs', async () => {
    for (const tabs of [[], [agent, agent], [{ ...agent, scope: 'user' }]]) {
      expect(await readBrowserPage(window, null, async () => ({ tabs }))).toBeNull();
    }
    expect(await readBrowserPage(window, 22, read)).toBeNull();
    expect(await readBrowserPage(window, 21, async () => { throw new Error('offline'); })).toBeNull();
    expect(await readBrowserPage({ owner_name: 'TextEdit' }, null, read)).toBeNull();
  });

  it('rejects reused input refs and a changed page between planning and execution', async () => {
    const page = await readBrowserPage(window, 21, read);
    const fill = { type: 'web_fill', ref: '@e1', text: 'query' };
    const fresh = (snap) => () => readBrowserPage(window, 21, async (args) => args[0] === 'tab' ? { tabs: [agent] } : snap);
    expect(await checkedBrowserCommand(fill, page, fresh(snapshot))).toBe(browserCommand(fill, page));
    for (const change of [
      { tab_id: 22 }, { url: 'https://example.test/new' }, { scope: 'user' }, { dialogs: [{}] },
      { text: '@e1 textbox "Search"' }, { text: '@e1 searchbox "Other"' },
      { text: '@e1 searchbox "Search" [disabled]' }, { text: '@e1 searchbox "Search"\n@e1 button "Next"' },
    ]) {
      expect(await checkedBrowserCommand(fill, page, fresh({ ...snapshot, ...change }))).toBeNull();
    }
    expect(browserCommand({ type: 'web_select', ref: '@e3', value: 'x' }, page)).toBeNull();
    expect(await readBrowserPage({ ...window, masked: true }, 21, read)).toBeNull();
  });

  it('binds URL-less 0.6 snapshots to a stable agent tab without exposing query parameters', async () => {
    const page = await readBrowserPage(null, 21, read);
    expect(page.url).toBe(agent.url);
    expect(page.table).toContain('https://example.test/search');
    expect(page.table).not.toContain('private');
    for (const change of [{ scope: 'user' }, { url: 'https://example.test/other' },
      { url: 'https://example.test/search?q=new' }, { url: '' }, { tab_id: 22 }]) {
      let reads = 0;
      const readChanged = (args) => args[0] === 'tab'
        ? { tabs: [++reads === 1 ? agent : { ...agent, ...change }] } : snapshot;
      expect(await readBrowserPage(null, 21, readChanged)).toBeNull();
      expect(await checkedBrowserCommand({ type: 'web_click', ref: '@e2' }, page,
        () => readBrowserPage(null, 21, readChanged))).toBeNull();
    }
  });

  it('keeps desktop mutations away from a background DOM task', () => {
    for (const type of ['right_click', 'drag', 'hover', 'delete_line', 'scroll', 'click_menu', 'press']) {
      expect(requiresBrowserRef(type)).toBe(true);
    }
    for (const type of ['open_url', 'focus_window', 'open_app', 'web_click', 'wait']) {
      expect(requiresBrowserRef(type)).toBe(false);
    }
  });

  it('preserves StaticText and headings in page.table for verification without adding non-ref entries to refs', async () => {
    const richSnap = {
      tab_id: 21,
      text: '@vom 1\nL1 page\n  RootWebArea "创作中心"\n  heading "播放量趋势"\n  StaticText "446"\n  @e1 button "内容管理"',
    };
    const page = await readBrowserPage(window, 21, async (args) => args[0] === 'tab' ? { tabs: [agent] } : richSnap);
    expect(page.refs.size).toBe(1);
    expect(page.table).toContain('StaticText "446"');
    expect(page.table).toContain('heading "播放量趋势"');
  });
});

it('rejects a recycled action in a different document section at the same URL while tolerating live StaticText counters', async () => {
  const section = (name, counter = '128') => readBrowserPage(window, 21, async ([cmd]) => cmd === 'tab'
    ? { tabs: [agent] } : { tab_id: 21, text: `heading "${name}"\nStaticText "在线 ${counter}"\n@e1 button "确认"` });
  const page = await section('草稿甲', '128');
  const act = { type: 'web_click', ref: '@e1' };
  expect(await checkedBrowserCommand(act, page, () => section('草稿甲', '128'))).toBeTruthy();
  expect(await checkedBrowserCommand(act, page, () => section('草稿甲', '129'))).toBeTruthy();
  expect(await checkedBrowserCommand(act, page, () => section('草稿乙', '128'))).toBeNull();
  // Live media player durations and relative elapsed timers adjacent to buttons do not invalidate stable refs.
  const media = (ticker) => readBrowserPage(window, 21, async ([cmd]) => cmd === 'tab'
    ? { tabs: [agent] } : { tab_id: 21, text: `heading "草稿甲"\nStaticText "${ticker}"\n@e1 button "确认"` });
  const mediaBase = await media('00:15 / 03:42');
  expect(await checkedBrowserCommand(act, mediaBase, () => media('00:17 / 03:42'))).toBeTruthy();
  const elapsedBase = await media('Updated 3s ago');
  expect(await checkedBrowserCommand(act, elapsedBase, () => media('Updated 5s ago'))).toBeTruthy();
});

it('only retries known no-effect browser failures in the foreground target', () => {
  const win = { pid: 42, window_id: 17, masked: false };
  const front = { using_background_target: false, target_window: win, frontmost_window: win };
  const unavailable = { ok: false, detail: 'browser_unavailable' };
  expect(canRetryBrowserVisually(unavailable, front)).toBe(true);
  for (const out of [undefined, {}, { ok: false }, { ok: false, detail: 'effect_unknown' }]) {
    expect(canRetryBrowserVisually(out, front)).toBe(false);
  }
  for (const change of [{ using_background_target: true }, { frontmost_window: { ...win, pid: 5 } },
    { frontmost_window: { ...win, window_id: 44 } }, { target_window: { ...win, masked: true } }]) {
    expect(canRetryBrowserVisually(unavailable, { ...front, ...change })).toBe(false);
  }
});

it('checks unabridged headings, long neighbors and nearby static record identifiers', async () => {
  const readRecord = (record) => readBrowserPage(window, 21, async ([cmd]) => cmd === 'tab'
    ? { tabs: [agent] } : { tab_id: 21, text: record + '\n@e1 button "确认"' });
  for (const prefix of [
    'StaticText "订单 ',
    '@e2 link "' + 'x'.repeat(181),
    'StaticText "padding"\n'.repeat(62) + 'heading "分区',
    '@e7 heading "组别',
  ]) {
    const page = await readRecord(prefix + '甲"');
    const click = { type: 'web_click', ref: '@e1' };
    expect(await checkedBrowserCommand(click, page, () => readRecord(prefix + '甲"'))).toBeTruthy();
    expect(await checkedBrowserCommand(click, page, () => readRecord(prefix + '乙"'))).toBeNull();
  }
});

it.each([['00:12 / 03:42', '00:13 / 06:20'], ['2026-01-02 10:10', '2026-01-03 10:11'],
  ['在线 123', '观看 123']])('keeps stable identity between %s and %s', async (a, b) => {
  const read = label => readBrowserPage(window, 21, async ([cmd]) => cmd === 'tab'
    ? { tabs: [agent] } : { tab_id: 21, text: 'StaticText "' + label + '"\n@e1 button "提交"' });
  expect(await checkedBrowserCommand({ type: 'web_click', ref: '@e1' }, await read(a), () => read(b))).toBeNull();
});

it('publishes only a connected, controllable agent page and maps a unique matching target', async () => {
  const check = (sync, browsers = [{}]) => readActionablePage(window, null, async args => {
    if (args[0] === 'status') return { browsers };
    if (args[0] === 'cooperate') return sync;
    return read(args);
  });
  const ready = { mode: 'ready', context_id: 'fixture', tab_id: 21 };
  expect(await check(ready, [])).toBeNull();
  expect(await check({ ...ready, mode: 'human_hold' })).toEqual({ held: true });
  for (const change of [{ context_id: '' }, { ready: false }, { tab_id: 42 }, { scope: 'user' }, { mode: 'syncing' }]) {
    expect(await check({ ...ready, ...change })).toBeNull();
  }
  expect(await check({ error: { data: { reason: 'human_hold' } } })).toEqual({ held: true });
  const page = await check(ready);
  const click = { type: 'click', target_id: 2 };
  const targets = [{ id: 2, label: 'First' }];
  expect(matchingWebClick(click, targets, page)).toEqual({ type: 'web_click', ref: '@e2' });
  page.refs.set('@e8', { role: 'button', label: 'First' });
  expect(matchingWebClick(click, targets, page)).toBeNull();
});

it('recovers only a proven no-effect click on the same unique AX button with a new token', () => {
  const page = { refs: new Map([['@e1', { role: 'button', label: 'Next' }]]) };
  const win = { pid: 20, window_id: 3, masked: false, window_title: 'Form' };
  const target = { label: 'Next', driver_label: 'Next', driver_role: 'AXButton', cx: 49, cy: 75, w: 50, h: 24 };
  const frame = id => ({ using_background_target: false, foreground_confirmed: true, surfaces: [],
    target_window: win, frontmost_window: win, outcome: { stored: { frame_id: id }, masked_windows: 0 },
    som_targets: [{ ...target, element_token: 's0000000' + id + ':0' }] });
  const retry = (changes, detail = 'browser_unavailable') => retryBrowserButton(
    { type: 'web_click', ref: '@e1' }, page, frame(1), { ...frame(2), ...changes }, { ok: false, detail });
  expect(retry({})).toContain('s00000002:0');
  expect(retry({}, 'effect_unknown')).toBeNull();
  for (const changes of [frame(1), { foreground_confirmed: false }, { using_background_target: true },
    { surfaces: [{}] }, { som_targets: frame(1).som_targets },
    { som_targets: [{ ...target, element_token: 'new', driver_role: 'AXLink' }] },
    { som_targets: [target, target] }, { som_targets: [{ ...target, cx: 62 }] }]) {
    expect(retry(changes)).toBeNull();
  }
});

it('overlaps the read-only probes, then brackets the snapshot and refuses failed payloads', async () => {
  for (const failure of ['status', 'tab', 'snapshot', 'none']) {
    const calls = [];
    let release;
    const status = new Promise(resolve => { release = resolve; });
    const page = readActionablePage(window, null, async args => {
      calls.push(args[0]);
      if (args[0] === 'status') return status;
      if (args[0] === 'cooperate') return { mode: 'ready', context_id: 'ctx', tab_id: 21 };
      return { ...await read(args), ok: failure !== args[0] };
    });
    expect(calls).toEqual(['status', 'tab']);
    release({ browsers: [{}], ok: failure !== 'status' });
    if (failure === 'none') {
      expect((await page).tab).toBe(21);
      expect(calls).toEqual(['status', 'tab', 'snapshot', 'tab', 'cooperate']);
    } else {
      expect(await page).toBeNull();
      expect(calls).not.toContain('cooperate');
      if (failure !== 'snapshot') expect(calls).not.toContain('snapshot');
    }
  }
});
