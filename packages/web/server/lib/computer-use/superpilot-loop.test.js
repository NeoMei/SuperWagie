import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { assertGoal, foregroundAppMatches, localGoalProof, singleAppRequest } from './superpilot-assert.js';
import { speechClauses, cleanSpokenCorrections, createSuperPilotRuntime, extractContextualForegroundIntent, extractPointingTargetProbe, hasComputerDirectedSignal, isUnrequestedDestructiveAction } from './superpilot-runtime.js';

const win = { pid: 20, window_id: 3, owner_name: 'Editor', masked: false };
const frame = (id, targets = []) => ({
  ok: true, target_window: win, active_windows: [win], jpeg_b64: 'frame' + id,
  som_targets: targets, outcome: { stored: { frame_id: id }, raw_changed_ratio: 0.02 },
});
const done = { done: true, actions: [{ type: 'none' }], reply: 'Verified success' };

// Exercise the public chat path, with no listeners, desktop, daemon or model connections.
const simulate = async ({ plans, frames, verdict, mode = 'smart_hybrid', onExecute, approve, lan = false, goal, statuses = [], catalog = [], probeTts = false, approvalCase, overrides = {}, exercise }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-fixture-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  if (overrides.env?.OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR === 'fixture') {
    overrides.env.OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR = dir;
    writeFileSync(path.join(dir, 'bsk'), '', { mode: 0o700 });
  }
  const calls = [];
  const requests = [];
  const actions = [];
  const localCalls = [];
  let reads = 0;
  let turns = 0;
  let connected = true;
  const reply = ({ method, params }) => {
    const override = overrides.observeRpc?.(method, params);
    if (override !== undefined) return override;
    if (method === 'pilot.approve') {
      calls.push('approval');
      return { approved: true };
    }
    if (method === 'pilot.speak') calls.push('speech');
    if (method === 'pilot.hud_draw') calls.push(['hud_draw', params]);
    if (method === 'pilot.undo_last_action') {
      calls.push('undo');
      return { ok: true, undone: true, app_name: 'Editor', detail: '已向 Editor 发送撤销（Cmd+Z）' };
    }
    if (method === 'pilot.set_governance') {
      calls.push('governance');
      return { ok: true };
    }
    if (method === 'pilot.shutdown') connected = false;
    if (method === 'pilot.request_tool') return { ticket_id: 'one' };
    if (method === 'pilot.consume_tool') return { approved: true };
    if (method === 'pilot.status') return { ok: true, mode };
    if (method === 'pilot.inspect_screen') return frames[reads++] ?? null;
    if (method === 'pilot.wait_for_ui_idle') return { idle: true };
    if (method === 'pilot.execute') {
      if (!params.commands) return { outcomes: [] };
      actions.push(...params.commands);
      if (approvalCase && actions.length === 1) return { blocked_approval_ticket: 'test-ticket' };
      return { outcomes: [onExecute?.(actions.length) ?? { ok: true, lane: 'cua_background_ax' }] };
    }
    return { ok: true };
  };
  const runtime = createSuperPilotRuntime({
    platform: 'darwin', openchamberDataDir: dir,
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => stream.emit('data', JSON.stringify({ result: reply(JSON.parse(line)) }) + '\n');
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async (file, args) => { localCalls.push([file, args]); return { stdout: '' }; },
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ data: catalog.map(id => ({ id })) });
      const { messages, model, max_tokens, reasoning_effort } = JSON.parse(opts.body);
      calls.push([model, max_tokens, reasoning_effort]);
      const status = statuses.shift();
      if (status) return Response.json({}, { status });
      requests.push(messages);
      const result = messages[0].content.startsWith('SuperPilot assertion') ? verdict : plans[turns++];
      return Response.json({ choices: [{ message: { content: JSON.stringify(result || {}) } }] });
    },
    ...overrides,
    env: { OPENCHAMBER_RUNTIME: 'desktop', OPENCHAMBER_DESKTOP_LAN_ACCESS_ACTIVE: String(lan), OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir, SUPERPILOT_HUD_DISABLED: '1', SUPERPILOT_TTS_DISABLED: '1', SUPERPILOT_LOCAL_ASR_DISABLED: '1', ...overrides.env },
  });
  try {
    if (exercise) return await exercise(runtime, calls, actions);
    if (probeTts) {
      await runtime.setTts({ enable: true, text: 'test' });
      return { calls };
    }
    const text = approve == null ? '先打开编辑器然后输入标题' : '先切换到 Editor 然后确认窗口';
    const { feed } = await runtime.sendChat({ text: goal ?? text, attachScreen: false });
    if (approvalCase) {
      const ticketId = feed.at(-1)?.ticketId;
      expect(ticketId).toBe('test-ticket');
      if (approvalCase === 'clear') runtime.clearFeed();
      await Promise.all([runtime.resolveApproval({ ticketId, approve: approvalCase === 'missing' ? undefined : true }),
        runtime.resolveApproval({ ticketId, approve: true })]);
    }
    if (approve != null && feed.at(-1)?.ticketId) {
      expect(localCalls).toHaveLength(0);
      await runtime.resolveApproval({ ticketId: feed.at(-1).ticketId, approve });
    }
    return { feed, requests, actions, reads, localCalls, calls };
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
};

it('requires a fresh independent assertion even for an immediate done, and fails closed', async () => {
  for (const verdict of [
    done,
    { satisfied: false },
    { satisfied: true, source: 'ax', evidence: 'missing' },
    { satisfied: true, source: 'ax', evidence: '正文显示「Saved」和「不存在」' },
    { satisfied: true, source: 'ax', evidence: '正文显示「Saved」' },
    { satisfied: true, source: 'ax', evidence: 'Saved' },
  ]) {
    const expectOk = verdict.evidence === 'Saved' || verdict.evidence === '正文显示「Saved」';
    const { feed, requests, reads } = await simulate({ plans: [done], verdict,
      frames: [frame(1), frame(2, [{ id: 3, label: 'Saved' }])] });
    expect(reads).toBe(2);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain('frame2');
    expect(JSON.stringify(requests[1])).not.toMatch(/frame1|Verified success/);
    expect(feed.at(-1).ok).toBe(expectOk);
    expect(feed.at(-1).text === done.reply).toBe(expectOk);
  }
});

it('does not accept an answer label as proof of a requested computer action', async () => {
  const { feed, requests } = await simulate({ plans: [{ ...done, intent: 'answer' }],
    frames: [frame(1), frame(2)], verdict: { satisfied: false } });
  expect(requests).toHaveLength(2);
  expect(feed.at(-1).ok).toBe(false);
  expect(feed.at(-1).text).not.toBe(done.reply);
});

it('rejects missing, masked and wrong-tab evidence without invoking a verifier', async () => {
  const verify = async () => { throw new Error('unusable source'); };
  expect(await assertGoal({ verify })).toBe(false);
  expect(await assertGoal({ verify, snapshot: { ...frame(1), target_window: { masked: true } } })).toBe(false);
  expect(await assertGoal({ verify, requiredTab: 7, page: { tab: 3 } })).toBe(false);
});

it('retains prior turns in planning and labels dry runs without claiming live success', async () => {
  const { feed, requests } = await simulate({ mode: 'dry_run', frames: [frame(1), frame(2)],
    plans: [{ thought: 'enter title', actions: [{ type: 'press', keys: 'tab' }] }, done] });
  expect(requests[1].map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
  expect(requests[1][2].content).toContain('enter title');
  expect(feed.at(-1).text).toContain('演练结束');
});

it('rejects a reused capture id even if a verifier would approve', async () => {
  const { feed, requests } = await simulate({ plans: [done], frames: [frame(2), frame(2)],
    verdict: { satisfied: true, source: 'visual', evidence: 'Saved' } });
  expect(requests).toHaveLength(1);
  expect(feed.at(-1).ok).toBe(false);
});

it('prevents a window switch, old capture or missing id from proving completion', async () => {
  for (const next of [
    frame(1), { ...frame(3), outcome: {} }, { ...frame(3), prewarmed: true },
    { ...frame(3), target_pid: 94 }, { ...frame(3), target_window: { ...win, pid: 94 } },
    { ...frame(3), target_window: { ...win, window_id: 9 } },
  ]) {
    const { feed, requests } = await simulate({ plans: [done], frames: [frame(2), next],
      verdict: { satisfied: true, source: 'visual', evidence: 'Saved' } });
    expect(requests).toHaveLength(1);
    expect(feed.at(-1).ok).toBe(false);
  }
});

const fields = (seq, value = '') => ['Title', 'Body'].map((label, i) => ({
  id: 10 * seq + i, cx: 40, cy: 40 + i * 50, driver_role: 'AXTextField',
  label, driver_label: label, role: 'Input', editable: true, single_line: true,
  value: i ? '' : value, element_token: 's0000000' + seq + ':' + i,
}));
const writePair = { done: false, actions: [
  { type: 'set_value', target_id: 10, value: 'Alpha' },
  { type: 'set_value', target_id: 11, value: 'Beta' },
] };

it('observes every write and remaps the next visible field without another planner call', async () => {
  const { actions, requests, reads } = await simulate({
    plans: [writePair, done], frames: [
      frame(1, fields(1)), frame(2, fields(2, 'Alpha')), frame(3, fields(3, 'Alpha')), frame(4, fields(4, 'Alpha')),
    ], verdict: { satisfied: false },
  });
  expect(actions).toHaveLength(2);
  expect(actions[0]).toContain('s00000001:0');
  expect(actions[1]).toContain('s00000002:1');
  expect(actions[1]).not.toContain('s00000001');
  expect(reads).toBe(4);
  expect(requests).toHaveLength(3);
  expect(requests[1]).toHaveLength(6);
});

it('discards a speculative tail on a noop, modal, window switch, unrelated edit or stale snapshot', async () => {
  for (const next of [
    frame(2, fields(2)), frame(2, [...fields(2, 'Alpha'), { region: 'modal' }]),
    { ...frame(2, fields(2, 'Alpha')), target_window: { ...win, window_id: 4 } },
    frame(2, fields(2, 'Alpha').map((t, i) => i ? { ...t, value: 'other' } : t)),
    frame(2, fields(1, 'Alpha')), frame(1, fields(2, 'Alpha')),
    { ...frame(2, fields(2, 'Alpha')), outcome: { stored: { frame_id: 2 } } },
    { ...frame(2, fields(2, 'Alpha')), outcome: { raw_changed_ratio: 0.25, stored: { frame_id: 2 } } },
    frame(2, fields(2, 'Alpha').map((t) => ({ ...t, element_token: 's00000002:2' }))),
    frame(2, fields(2, 'Alpha').map((t, i) => ({ ...t, element_token: 's00000001:' + (1 - i) }))),
  ]) {
    const { actions, requests } = await simulate({ plans: [writePair, done],
      frames: [frame(1, fields(1)), next, frame(3)], verdict: { satisfied: false } });
    expect(actions).toHaveLength(1);
    expect(JSON.stringify(requests[1])).toContain('已丢弃后续步骤');
  }
});

it('runs a local tool only after approval, then requires a new GUI assertion', async () => {
  const tool = { kind: 'jxa_focus', pid: win.pid, owner: win.owner_name };
  for (const [approve, lan, count] of [[false, false, 0], [true, false, 1], [true, true, 0]]) {
    const { localCalls, feed, requests } = await simulate({ approve, lan,
      plans: [{ actions: [{ type: 'local_tool', tool }] }],
      // Owner polling returns metadata only. The verifier still needs frame 3.
      frames: [frame(1), frame(2), { frontmost_window: win }, { ...frame(3), frontmost_window: win }],
      verdict: { satisfied: true, source: 'ax', evidence: 'Editor' },
    });
    expect(localCalls).toHaveLength(count);
    if (count) {
      expect(localCalls[0][0]).toBe('/usr/bin/osascript');
      expect(feed.at(-1).ok).toBe(true);
      expect(JSON.stringify(requests.at(-1))).toContain('frame3');
    }
    if (lan) expect(feed.some((entry) => entry.ticketId)).toBe(false);
  }
});

it('uses the 24th planning round and retains at most two images per request', async () => {
  const frames = Array.from({ length: 24 }, (_, index) => frame(index + 1, [{ id: 1, value: String(index) }]));
  const plans = Array.from({ length: 23 }, () => ({ actions: [{ type: 'press', keys: 'tab' }] }));
  const { requests, actions, feed } = await simulate({ mode: 'dry_run', frames, plans: [...plans, done] });
  expect(actions).toHaveLength(23);
  expect(requests).toHaveLength(24);
  expect(requests[23]).toHaveLength(48);
  expect(JSON.stringify(requests[23]).match(/data:image\/jpeg/g)).toHaveLength(2);
  expect(feed.at(-1).text).toContain('演练结束');
});

it('stops a repeating action on an unchanged screen before the third dispatch', async () => {
  const plans = Array.from({ length: 24 }, () => ({ actions: [{ type: 'press', keys: 'tab' }] }));
  const { actions, feed } = await simulate({ mode: 'dry_run', plans, frames: [frame(1), frame(2), frame(3)] });
  expect(actions).toHaveLength(2);
  expect(feed.at(-1).ok).toBe(false);
});

it('uses icon hints only for visual grounding and never turns them into a click', async () => {
  const hint = [491, 827];
  const { requests, actions } = await simulate({
    frames: [{ ...frame(1), icon_hints: [hint] }, frame(2), frame(3)],
    plans: [{ actions: [{ type: 'click', target_desc: 'toolbar icon' }] }, { found: false }, done],
    verdict: { satisfied: false },
  });
  expect(actions).toHaveLength(0);
  const seen = requests.map((messages) => JSON.stringify(messages).includes(JSON.stringify(hint)));
  expect(seen).toEqual([false, true, false, false]);
});

it.each([false, true])('isolates interrupted requests, including a rapid voice stop (stop=%s)', async (stop) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-preempt-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  let callIndex = 0;
  let connected = true;
  let firstAbortSawSignal = false;
  const ttsStops = [];
  const runtime = createSuperPilotRuntime({
    platform: 'darwin', openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid', live_streams: { tts_speaking: true } };
        if (method === 'pilot.stop') result = { stopped: true };
        if (method === 'pilot.tts_control') ttsStops.push(JSON.parse(line).params);
        if (method === 'pilot.inspect_screen') result = frame(1);
        if (method === 'pilot.execute') result = { outcomes: [] };
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (_, opts) => {
      const idx = ++callIndex;
      if (idx === 1) {
        return new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => {
            firstAbortSawSignal = true;
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
      }
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({ intent: 'answer', done: true, actions: [{ type: 'none' }], reply: '第二条指令已回复' }),
          },
        }],
      });
    },
  });
  try {
    const first = runtime.sendChat({ text: '帮我看看屏幕内容', attachScreen: true, async: false });
    await new Promise((r) => setTimeout(r, 30));
    if (stop) {
      const burst = ['不对，左边', '错了，右边', '停止！'].map(text => runtime.sendChat({ text, viaVoice: true }));
      const replies = await Promise.all([first, ...burst]);
      expect(firstAbortSawSignal).toBe(true);
      expect(replies.at(-1).feed.at(-1).text).toContain('已立即停下');
      expect(replies.at(-1).feed.map(f => f.text).join(' ')).not.toMatch(/AbortError|第二条指令已回复|请求失败/);
      return;
    }
    const second = await runtime.sendChat({ text: '帮我看看这封邮件说了什么', attachScreen: false, async: false });
    await first;
    expect(firstAbortSawSignal).toBe(true);
    expect(ttsStops.length).toBeGreaterThan(0);
    const texts = second.feed.map((f) => String(f.text || '')).join('\n');
    expect(texts).not.toContain('UniHub 规划模型请求失败或超时');
    expect(texts).toContain('第二条指令已回复');
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('answers a screen-reading question directly without failing mutation verification', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-answer-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  const requests = [];
  let connected = true;
  const runtime = createSuperPilotRuntime({
    platform: 'darwin', openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid' };
        if (method === 'pilot.inspect_screen') result = frame(1);
        if (method === 'pilot.execute') result = { outcomes: [] };
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (_, opts) => {
      requests.push(JSON.parse(opts.body));
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              intent: 'answer',
              done: true,
              actions: [{ type: 'none' }],
              reply: '这封邮件主题是项目进度确认。',
            }),
          },
        }],
      });
    },
  });
  try {
    const { feed } = await runtime.sendChat({ text: '帮我看看这封邮件说了什么', attachScreen: false });
    expect(requests).toHaveLength(1);
    expect(feed.at(-1).ok).toBe(true);
    expect(feed.at(-1).text).toBe('这封邮件主题是项目进度确认。');
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('does not hijack compound pointing-and-clicking commands into circle-only mode', async () => {
  const { requests } = await simulate({
    plans: [{ intent: 'execute', done: true, actions: [{ type: 'none' }], reply: '已核对完成' }],
    frames: [frame(1), frame(2)],
    verdict: { satisfied: true, source: 'visual', evidence: 'Editor' },
  });
  expect(requests.length).toBeGreaterThanOrEqual(1);

  const dir = mkdtempSync(path.join(tmpdir(), 'sp-route-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  const hudOps = [];
  let connected = true;
  const runtime = createSuperPilotRuntime({
    platform: 'darwin', openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method, params } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid' };
        if (method === 'pilot.hud_draw') hudOps.push(params.op);
        if (method === 'pilot.inspect_screen') result = frame(1);
        if (method === 'pilot.execute') result = { outcomes: [] };
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async () => Response.json({
      choices: [{
        message: { content: JSON.stringify({ done: false, actions: [{ type: 'none' }] }) },
      }],
    }),
  });
  try {
    await runtime.sendChat({ text: '找到设置在哪里然后点开它', attachScreen: true });
    expect(hudOps).not.toContain('circle');
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('accepts short live steering corrections during execution while keeping ambient chatter ignored', () => {
  expect(hasComputerDirectedSignal('不对，点左边第二个', { interrupting: true })).toBe(true);
  expect(hasComputerDirectedSignal('点错了，重来', { interrupting: true })).toBe(true);
  expect(hasComputerDirectedSignal('第二个', { interrupting: true })).toBe(true);
  expect(hasComputerDirectedSignal('比以前亮', { interrupting: true })).toBe(false);
});

it('recovers from a done:false noop turn and completes the concrete action on the next step', async () => {
  const { actions, feed } = await simulate({
    plans: [
      { intent: 'execute', done: false, thought: '先分析按钮位置', actions: [{ type: 'none' }] },
      { intent: 'execute', done: false, thought: '按 Tab 聚焦', actions: [{ type: 'press', keys: 'tab' }] },
      done,
    ],
    frames: [frame(1), frame(2), frame(3), frame(4, [{ id: 3, label: 'Saved' }])],
    verdict: { satisfied: true, source: 'ax', evidence: 'Saved' },
  });
  expect(actions).toEqual(['press tab']);
  expect(feed.at(-1).ok).toBe(true);
});

it('re-observes instead of failing on step 1 when a model bundles a mutating action with done:true', async () => {
  const { actions, feed, reads } = await simulate({
    plans: [
      { intent: 'execute', done: true, thought: '点击保存并结束', actions: [{ type: 'press', keys: 'tab' }], reply: '提前声称完成' },
      done,
    ],
    // Frame 2 is after the press (say dialog window_id changed from 3 to 9 so freshGoalFrame is false on step 1),
    // then step 2 observes window 9 cleanly as snap and frame 4 verifies window 9!
    frames: [
      frame(1),
      { ...frame(2), target_window: { ...win, window_id: 9 }, active_windows: [{ ...win, window_id: 9 }] },
      { ...frame(3, [{ id: 3, label: 'Saved' }]), target_window: { ...win, window_id: 9 }, active_windows: [{ ...win, window_id: 9 }] },
      { ...frame(4, [{ id: 3, label: 'Saved' }]), target_window: { ...win, window_id: 9 }, active_windows: [{ ...win, window_id: 9 }] },
    ],
    verdict: { satisfied: true, source: 'ax', evidence: 'Saved' },
  });
  expect(actions).toEqual(['press tab']);
  expect(reads).toBe(4);
  expect(feed.at(-1).ok).toBe(true);
  expect(feed.at(-1).text).toBe(done.reply);
});

it('falls through to the visual closed loop when a deterministic app-open guess fails (e.g. 打开内容管理)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-fallthrough-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  const executedCommands = [];
  let reads = 0;
  let turns = 0;
  let connected = true;
  const frames = [
    frame(1, [{ id: 7, label: '内容管理', role: 'AXButton', cx: 170, cy: 238, nx: 170, ny: 238 }]),
    frame(2, [{ id: 8, label: '稿件管理', role: 'AXStaticText', cx: 340, cy: 175, nx: 340, ny: 175 }]),
    frame(3, [{ id: 8, label: '稿件管理', role: 'AXStaticText', cx: 340, cy: 175, nx: 340, ny: 175 }]),
  ];
  const plans = [
    { intent: 'execute', done: false, thought: '点击左侧内容管理菜单', actions: [{ type: 'click', target_id: 7 }] },
    { intent: 'execute', done: true, actions: [{ type: 'none' }], reply: '已打开内容管理' },
  ];
  const runtime = createSuperPilotRuntime({
    platform: 'darwin',
    openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method, params } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid' };
        if (method === 'pilot.inspect_screen') result = frames[reads++] ?? frames.at(-1);
        if (method === 'pilot.wait_for_ui_idle') result = { idle: true };
        if (method === 'pilot.execute') {
          if (params.utterance) {
            result = {
              instant_matched: true,
              outcomes: [{ ok: false, lane: 'instant', detail: '未找到名为「内容管理」的应用' }],
            };
          } else if (Array.isArray(params.commands)) {
            executedCommands.push(...params.commands);
            result = { outcomes: [{ ok: true, lane: 'cua_foreground' }] };
          }
        }
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (_, opts) => {
      const { messages } = JSON.parse(opts.body);
      const payload = messages[0].content.startsWith('SuperPilot assertion')
        ? { satisfied: true, source: 'ax', evidence: '稿件管理' }
        : plans[turns++];
      return Response.json({ choices: [{ message: { content: JSON.stringify(payload || {}) } }] });
    },
  });
  try {
    const { feed } = await runtime.sendChat({ text: '打开内容管理', attachScreen: false });
    expect(executedCommands.some((cmd) => cmd.startsWith('click '))).toBe(true);
    expect(feed.at(-1).ok).toBe(true);
    expect(feed.at(-1).text).toBe('已打开内容管理');
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('falls back to click-and-type when type_into targets a non-editable custom AX element_token', async () => {
  const liveMeta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const { actions, feed } = await simulate({
    plans: [
      {
        intent: 'execute',
        done: false,
        thought: '点击自定义搜索框并输入测试标题',
        actions: [{ type: 'type_into', target_id: 5, text: 'Hello', press_enter: true }],
      },
      done,
    ],
    frames: [
      {
        ...frame(1, [{
          id: 5,
          label: '搜索稿件',
          role: 'AXGroup',
          element_token: 'tok-custom-box',
          editable: false,
          cx: 520,
          cy: 138,
          nx: 520,
          ny: 138,
        }]),
        ...liveMeta,
      },
      // Metadata checks consumed by confirmInputTarget (after click, and before trailing press_enter):
      { ok: true, metadata_only: true, ...liveMeta },
      { ok: true, metadata_only: true, ...liveMeta },
      { ...frame(2, [{ id: 3, label: 'Saved' }]), ...liveMeta },
      { ...frame(3, [{ id: 3, label: 'Saved' }]), ...liveMeta },
    ],
    verdict: { satisfied: true, source: 'ax', evidence: 'Saved' },
  });
  expect(actions.some((cmd) => cmd.startsWith('set_value '))).toBe(false);
  expect(actions.some((cmd) => cmd.startsWith('click '))).toBe(true);
  expect(actions.some((cmd) => cmd.startsWith('type '))).toBe(true);
  expect(actions.includes('press return')).toBe(true);
  expect(feed.at(-1).ok).toBe(true);
});

it('does not hijack GUI form/search submission phrases containing 提交 into coding workspace delegation', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-submit-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  const delegated = [];
  const executed = [];
  let reads = 0;
  let turns = 0;
  let connected = true;
  const frames = [
    foreground(1, { som_targets: [{ id: 4, label: '提交审核', role: 'AXButton', cx: 240, cy: 180, nx: 240, ny: 180 }] }),
    foreground(2, { som_targets: [{ id: 4, label: '提交审核', role: 'AXButton', cx: 240, cy: 180 }] }),
    frame(3, [{ id: 9, label: '审核已受理', role: 'AXStaticText', cx: 240, cy: 180, nx: 240, ny: 180 }]),
    frame(4, [{ id: 9, label: '审核已受理', role: 'AXStaticText', cx: 240, cy: 180, nx: 240, ny: 180 }]),
  ];
  const plans = [
    { intent: 'execute', done: false, thought: '点击提交审核按钮', actions: [{ type: 'click', target_id: 4 }] },
    { intent: 'execute', done: true, actions: [{ type: 'none' }], reply: '已完成提交' },
  ];
  const runtime = createSuperPilotRuntime({
    platform: 'darwin',
    openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method, params } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid' };
        if (method === 'pilot.inspect_screen') result = frames[reads++] ?? frames.at(-1);
        if (method === 'pilot.wait_for_ui_idle') result = { idle: true };
        if (method === 'pilot.execute') {
          if (params.delegate_workspace) delegated.push(params.instruction);
          if (Array.isArray(params.commands)) {
            if (params.commands[0]?.startsWith('delegate_workspace')) delegated.push(params.commands[0]);
            else executed.push(...params.commands);
          }
          result = { outcomes: params.commands ? [{ ok: true, lane: 'cua_foreground' }] : [] };
        }
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (_, opts) => {
      const { messages } = JSON.parse(opts.body);
      const payload = messages[0].content.startsWith('SuperPilot assertion')
        ? { satisfied: true, source: 'ax', evidence: '审核已受理' }
        : plans[turns++];
      return Response.json({ choices: [{ message: { content: JSON.stringify(payload || {}) } }] });
    },
  });
  try {
    const task = runtime.sendChat({ text: '点击页面上的提交审核按钮并按回车提交', attachScreen: false });
    const ticket = await waitForReview(runtime);
    expect(executed).toHaveLength(0);
    await runtime.resolveApproval({ ticketId: ticket, approve: true });
    const guiRes = await task;
    expect(delegated).toHaveLength(0);
    expect(executed.some((c) => c.startsWith('click '))).toBe(true);
    expect(guiRes.feed.at(-1).kind).not.toBe('workspace');
    expect(guiRes.feed.at(-1).ok).toBe(true);

    const codeRes = await runtime.sendChat({ text: '帮我写代码修复 login.ts 文件并跑单测', attachScreen: false });
    expect(codeRes.feed.at(-1).kind).toBe('workspace');
    expect(delegated.length).toBeGreaterThan(0);
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('does not accept a quoted trigger as evidence of a fabricated result', async () => {
  const page = { tab: 9, table: '@e1 button "展开评论"' };
  for (const evidence of ['点击「展开评论」后已显示全部评论', '展开评论\n展开评论', '评论已显示「展开评论」和「无」']) {
    expect(await assertGoal({ goal: '展开评论', page,
      verify: async () => ({ satisfied: true, source: 'dom', evidence }) })).toBe(false);
  }
});

const area = { id: 7, role: 'Input', editable: true, single_line: false, label: 'Body',
  x: 20, y: 20, w: 360, h: 120, cx: 200, cy: 80, focused: true };
const editFrame = (id, field = area) => ({
  ...frame(id, [field]), frontmost_window: win, using_background_target: false,
  target_pid: win.pid, ax_elements: [field],
});

it.each([2, 3])('stops appending on sibling focus switch at inspection %i', async (lost) => {
  const { actions } = await simulate({
    plans: [{ done: false, actions: [{ type: 'append_line', target_id: 7, text: 'Private' }] }],
    frames: [1, 2, 3, 4, 5].map(i => editFrame(i, i > lost ? { ...area, y: 400 } : area)),
  });
  expect(actions).toContain('hotkey command+right');
  expect(actions.includes('press return')).toBe(lost === 3);
  expect(actions.some(a => a.startsWith('type '))).toBe(false);
});

it('selects rather than blindly erasing multiple characters in a short multiline field', async () => {
  const { actions } = await simulate({
    goal: '删除当前输入框的三个字',
    plans: [{ done: false, actions: [{ type: 'delete_text', mode: 'chars', target_id: 7, count: 3 }] }],
    frames: [1, 2, 3].map(i => editFrame(i, { ...area, h: 80 })),
  });
  expect(actions[0]).toMatch(/^click /);
  expect(actions.slice(1)).toEqual(Array(3).fill('hotkey shift+left'));
});

it('suppresses synthesis, billing and playback even on explicit TTS when disabled', async () => {
  expect((await simulate({ probeTts: true })).calls).toEqual([]);
});

const turbo = 'doubao-seed-2-2-turbo-261215';
const lite = 'doubao-seed-2-1-lite-260915';
it('renegotiates denied models on cold start without selecting a non-chat model', async () => {
  const { calls } = await simulate({ catalog: ['text-embedding-v4', turbo, 'qwen4-max', lite],
    plans: [done], statuses: [403, 404], frames: [frame(1), frame(2)], verdict: { satisfied: false } });
  expect(calls.slice(0, 3).map(([model]) => model)).toEqual([turbo, 'qwen4-max', lite]);
  expect(calls.at(-1)[0]).toBe(lite);
});

it('steps down reasoning and token budget on a cold 402 sequence', async () => {
  const { calls } = await simulate({ catalog: [turbo, lite], statuses: [402, 402, 402],
    plans: [done], frames: [frame(1), frame(2)], verdict: { satisfied: false } });
  expect(calls.slice(0, 4)).toEqual([
    [turbo, 960, 'low'], [turbo, 360, 'low'], [turbo, 180, 'low'], [lite, 320, 'none'],
  ]);
});

it('requires each separately cited AX row to match its own id', async () => {
  const ax = '#5 [Button] "收起" @[8,9]\n#8 [StaticText] "标题" @[10,12]';
  const check = (evidence) => assertGoal({ goal: '显示标题', snapshot: frame(1), ax,
    verify: async () => ({ satisfied: true, source: 'ax', evidence }) });
  expect(await check('标题\n收起')).toBe(true);
  expect(await check('标题\n标题')).toBe(false);
  expect(await check('#8 [StaticText] "标题"; #5 [Button] "收起"')).toBe(true);
  expect(await check('标题；收起')).toBe(true);
  expect(await check('标题；不存在')).toBe(false);
  expect(await check('#8 [StaticText] "标题"; #6 [Button] "收起"')).toBe(false);
});

it.each(['headers', 'body'])('retries a transient %s timeout once without replaying mutations', async (stage) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sp-ro-retry-'));
  const bin = path.join(dir, 'superpilot');
  writeFileSync(bin, '');
  chmodSync(bin, 0o700);
  const actions = [];
  let reads = 0;
  let fetchSeq = 0;
  let connected = true;
  const frames = [
    frame(1),
    frame(2, [{ id: 3, label: 'Saved', cx: 100, cy: 100 }]),
    frame(3, [{ id: 3, label: 'Saved', cx: 100, cy: 100 }]),
  ];
  const runtime = createSuperPilotRuntime({
    platform: 'darwin',
    openchamberDataDir: dir,
    env: {
      OPENCHAMBER_RUNTIME: 'desktop',
      OPENCHAMBER_BUNDLED_SUPERPILOT_DIR: dir,
      SUPERPILOT_HUD_DISABLED: '1',
      SUPERPILOT_TTS_DISABLED: '1',
    },
    connect: () => {
      const stream = new EventEmitter();
      stream.setTimeout = stream.end = stream.destroy = () => {};
      stream.write = (line) => {
        const { method, params } = JSON.parse(line);
        let result = { ok: true };
        if (method === 'pilot.shutdown') connected = false;
        if (method === 'pilot.status') result = { ok: true, mode: 'smart_hybrid' };
        if (method === 'pilot.inspect_screen') result = frames[reads++] ?? frames.at(-1);
        if (method === 'pilot.wait_for_ui_idle') result = { idle: true };
        if (method === 'pilot.execute') {
          if (Array.isArray(params.commands)) actions.push(...params.commands);
          result = { outcomes: params.commands ? [{ ok: true, lane: 'cua_foreground' }] : [] };
        }
        stream.emit('data', JSON.stringify({ result }) + '\n');
      };
      queueMicrotask(() => stream.emit(connected ? 'connect' : 'error'));
      return stream;
    },
    execFileImpl: async () => ({ stdout: '' }),
    spawnImpl: () => { throw new Error('No subprocesses in simulation'); },
    resolveUniHubBinding: async () => ({ baseUrl: 'https://unihub.invalid/v1', apiKey: 'fixture' }),
    fetchImpl: async (url, opts) => {
      if (String(url).endsWith('/models') || String(opts?.method || 'POST').toUpperCase() === 'GET') {
        return Response.json({
          data: [{ id: 'doubao-seed-2-2-turbo-261215', input_modalities: ['text', 'image'] }],
        });
      }
      fetchSeq += 1;
      // 1: Step 1 plan -> press tab
      if (fetchSeq === 1) {
        return Response.json({ choices: [{ message: { content: JSON.stringify({ intent: 'execute', done: false, actions: [{ type: 'press', keys: 'tab' }] }) } }] });
      }
      // 2: Step 2 post-action planner suffers a transient network timeout
      if (fetchSeq === 2) {
        if (stage === 'body') {
          return { ok: true, status: 200, json: async () => { throw new DOMException('Timed out', 'TimeoutError'); } };
        }
        throw new DOMException('Timed out', 'TimeoutError');
      }
      // 3: Step 2 read-only retry succeeds with done:true
      if (fetchSeq === 3) {
        return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
      }
      // 4: Verifier suffers a transient network timeout
      if (fetchSeq === 4) {
        throw new DOMException('Timed out', 'TimeoutError');
      }
      // 5: Verifier read-only retry confirms Saved
      return Response.json({ choices: [{ message: { content: JSON.stringify({ satisfied: true, source: 'ax', evidence: 'Saved' }) } }] });
    },
  });
  try {
    const { feed } = await runtime.sendChat({ text: '先打开编辑器然后输入标题', attachScreen: false });
    expect(actions).toEqual(['press tab']);
    expect(fetchSeq).toBe(5);
    expect(feed.at(-1).ok).toBe(true);
    expect(feed.at(-1).text).toBe(done.reply);
  } finally {
    await runtime.stopDaemon();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('aborts typing on a non-editable visual target when a distant native AX input holds focus in the same window', async () => {
  const liveMeta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const { actions, feed } = await simulate({
    plans: [{
      intent: 'execute',
      done: false,
      thought: '点击自定义框输入',
      actions: [{ type: 'type_into', target_id: 5, text: 'Secret' }],
    }],
    frames: [
      {
        ...frame(1, [{
          id: 5,
          label: '搜索稿件',
          role: 'AXGroup',
          element_token: 'tok-custom',
          editable: false,
          cx: 520,
          cy: 138,
          nx: 520,
          ny: 138,
        }]),
        ...liveMeta,
      },
      {
        ok: true,
        metadata_only: true,
        ...liveMeta,
        ax_elements: [{ editable: true, focused: true, x: 40, y: 480, w: 180, h: 30 }],
      },
    ],
    verdict: { satisfied: false },
  });
  expect(actions).toEqual(['click 520 138 left']);
  expect(actions.some((cmd) => cmd.startsWith('type '))).toBe(false);
  expect(feed.at(-1).ok).toBe(false);
});

it.each(['BRAVO', '', 'ALPHA'])('checks the user-named word before backspace with planner label %s', async (text) => {
  const liveMeta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const area = { id: 7, role: 'TextArea', editable: true, single_line: false, x: 160, y: 140, w: 420, h: 160, cx: 280, cy: 190, nx: 280, ny: 190 };
  for (const badSelection of [{ selected_len: 0, selected_text: '' }, { selected_len: 5, selected_text: 'ALPHA' }, { selected_text: 'BRAVO\nCHARLIE' }]) {
    const { actions, feed } = await simulate({
      goal: '只删除单词 BRAVO，不要删除 ALPHA',
      plans: [{
        intent: 'execute',
        done: false,
        actions: [{ type: 'delete_text', mode: 'word', target_id: 7, text }],
      }],
      frames: [
        { ...frame(1, [area]), ...liveMeta },
        { ok: true, metadata_only: true, ...liveMeta, ax_elements: [{ ...area, focused: true, ...badSelection }] },
      ],
      verdict: { satisfied: false },
    });
    expect(actions).toEqual(['double_click 280 190']);
    expect(actions).not.toContain('press backspace');
    expect(feed.at(-1).ok).toBe(false);
  }
});

it.each(['在项目名称后面补充“二期”', '追加“二期”，不要覆盖原文'])('protects existing input for %s', async (goal) => {
  const liveMeta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const input = { id: 4, role: 'Input', editable: true, single_line: true, value: '项目A', x: 160, y: 140, w: 260, h: 32, cx: 290, cy: 156, nx: 290, ny: 156 };
  const { actions } = await simulate({
    goal,
    plans: [{
      intent: 'execute',
      done: false,
      actions: [{ type: 'type_into', target_id: 4, text: '二期', replace: true }],
    }, done],
    frames: [
      { ...frame(1, [input]), ...liveMeta },
      { ok: true, metadata_only: true, ...liveMeta, ax_elements: [{ ...input, focused: true }] },
      { ok: true, metadata_only: true, ...liveMeta, ax_elements: [{ ...input, focused: true }] },
      { ...frame(2, [{ ...input, value: '项目A二期' }, { id: 9, label: '项目A二期', cx: 290, cy: 200 }]), ...liveMeta },
      { ...frame(3, [{ ...input, value: '项目A二期' }, { id: 9, label: '项目A二期', cx: 290, cy: 200 }]), ...liveMeta },
    ],
    verdict: { satisfied: true, source: 'ax', evidence: '项目A二期' },
  });
  expect(actions.slice(0, 2)).toEqual(['click 290 156 left', 'hotkey command+right']);
  expect(actions.some((c) => c.startsWith('triple_click'))).toBe(false);
});

it.each(['type', 'type_into'])('moves to the end before a %s append and rechecks focus', async (type) => {
  const meta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const input = { id: 4, role: 'Input', editable: true, focused: true, single_line: true, value: 'long input',
    x: 160, y: 140, w: 260, h: 32, cx: 290, cy: 156, nx: 290, ny: 156 };
  const focused = { ok: true, metadata_only: true, ...meta, ax_elements: [input] };
  const { actions } = await simulate({
    goal: '在原有名称后面追加二期，不要清空原文',
    plans: [{ done: false, actions: [{ type, text: '二期', point: type === 'type_into' ? [290, 156] : undefined }] }],
    frames: [{ ...frame(1, [input]), ...meta }, focused, { ...focused, ax_elements: [{ ...input, y: 500 }] }],
  });
  expect(actions.at(-1)).toBe('hotkey command+right');
  expect(actions.some(cmd => cmd.startsWith('type '))).toBe(false);
});

it('recognizes female persona wake-words, double-negative deletions, and quoted UI menu actions', () => {
  expect(hasComputerDirectedSignal('小美犇，今天天气怎么样', { interrupting: true })).toBe(true);
  expect(hasComputerDirectedSignal('小美奔，为什么没反应？', { interrupting: true })).toBe(true);
  expect(extractContextualForegroundIntent('小美犇，把它放到前台')).toEqual({ kind: 'contextual', appName: '' });
  expect(extractPointingTargetProbe('小美犇，把“导出”按钮圈出来！')).toBe('导出');
  expect(isUnrequestedDestructiveAction({ goal: '别忘了把第二行删掉', actType: 'delete_line' }).blocked).toBe(false);
  expect(isUnrequestedDestructiveAction({ goal: '请点击菜单里的“移到废纸篓”', actType: 'click_menu', menu: '文件 > 移到废纸篓' }).blocked).toBe(false);
  expect(isUnrequestedDestructiveAction({ goal: '不要点击菜单里的“移到废纸篓”', actType: 'click_menu', menu: '文件 > 移到废纸篓' }).blocked).toBe(true);
  expect(isUnrequestedDestructiveAction({
    goal: '别忘了在输入框后面加上 V2，不要清空原有文字',
    actType: 'type_into',
    stepLabel: '在输入框末尾追加 V2',
    thought: '用户要求在末尾加上 V2，不要全选或清空已有内容，不覆盖原有文字',
  }).blocked).toBe(false);
  expect(isUnrequestedDestructiveAction({
    goal: '在输入框后面加上 V2，不要清空原有文字',
    actType: 'click',
    stepLabel: '点击清空当前内容',
    thought: '先清空当前内容再重新输入',
  }).blocked).toBe(true);
});

it('binds quoted word targets while ignoring negated words and blocks over-wide raw backspace spans', async () => {
  const liveMeta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
  const field = { id: 7, role: 'TextArea', editable: true, single_line: false, x: 160, y: 140, w: 420, h: 160, cx: 280, cy: 190, nx: 280, ny: 190 };
  // 1. User quotes "draft" (lowercase) while planner mistakenly sends "FINAL"; selection "DRAFT" passes case-insensitively, whereas "FINAL" is rejected.
  const okRun = await simulate({
    goal: '把第二行的单词 "draft" 删掉，不要删除单词 "FINAL"',
    plans: [{ intent: 'execute', done: false, actions: [{ type: 'delete_text', mode: 'word', target_id: 7, text: 'FINAL' }] }, done],
    frames: [
      { ...frame(1, [field]), ...liveMeta },
      { ok: true, metadata_only: true, ...liveMeta, ax_elements: [{ ...field, focused: true, selected_len: 5, selected_text: 'DRAFT' }] },
      { ...frame(2, [{ ...field, value: '2. FINAL' }, { id: 9, label: '2. FINAL', cx: 200, cy: 200 }]), ...liveMeta },
      { ...frame(3, [{ ...field, value: '2. FINAL' }, { id: 9, label: '2. FINAL', cx: 200, cy: 200 }]), ...liveMeta },
    ],
    verdict: { satisfied: true, source: 'ax', evidence: '2. FINAL' },
  });
  expect(okRun.actions).toEqual(['double_click 280 190', 'press backspace']);

  const badWordRun = await simulate({
    goal: '把第二行的单词 "draft" 删掉，不要删除单词 "FINAL"',
    plans: [{ intent: 'execute', done: false, actions: [{ type: 'delete_text', mode: 'word', target_id: 7, text: 'FINAL' }] }],
    frames: [
      { ...frame(1, [field]), ...liveMeta },
      { ok: true, metadata_only: true, ...liveMeta, ax_elements: [{ ...field, focused: true, selected_len: 5, selected_text: 'FINAL' }] },
    ],
    verdict: { satisfied: false },
  });
  expect(badWordRun.actions).toEqual(['double_click 280 190']);

  // 2. Raw `press backspace` is blocked when the focused AX editor holds an accidental multi-line selection.
  const multiSpan = { ...field, focused: true, selected_len: 11, selected_text: 'LINE1\nLINE2' };
  const blockedRawBs = await simulate({
    goal: '删除第二行末尾的三个字',
    plans: [{ intent: 'execute', done: false, actions: [{ type: 'press', keys: 'backspace' }] }],
    frames: [{ ...frame(1, [multiSpan]), ...liveMeta, ax_elements: [multiSpan] }],
    verdict: { satisfied: false },
  });
  expect(blockedRawBs.actions).toEqual([]);
  expect(blockedRawBs.feed.at(-1).ok).toBe(false);
});

it.each([
  '输入“请注意，点击菜单里的「移到废纸篓」”',
  '朗读「保留，删除正文」',
  '输入 "hello, but delete all"',
  '输入“未闭合，删除全部',
  '输入以下文字：点击“删除”',
  '点击“删除教程”',
])('keeps punctuation inside quoted content out of edit permissions: %s', (goal) => {
  for (const actType of ['delete_line', 'hotkey', 'click_menu']) {
    expect(isUnrequestedDestructiveAction({ goal, actType, keys: 'cmd+backspace', menu: '移到废纸篓' }).blocked).toBe(true);
  }
});

it('does not transfer a quoted menu request to unrelated editing keys', () => {
  expect(isUnrequestedDestructiveAction({ goal: '点击“删除”', actType: 'press', keys: 'backspace' }).blocked).toBe(true);
});

it.each(['backspace', 'command+backspace', 'forwarddelete', 'cmd+x', 'cmd+delete'])(
  'revalidates focused AX selection after planning before %j', async (keys) => {
    const meta = { frontmost_window: win, target_pid: win.pid, using_background_target: false };
    const editor = { id: 7, editable: true, focused: true, x: 20, y: 30, w: 300, h: 120, cx: 170, cy: 90 };
    const { actions, feed, reads } = await simulate({
      goal: '在多行工作记录里删除末尾一个字，不要清空全文',
      plans: [{ done: false, actions: [{ type: 'press', keys }] }],
      frames: [{ ...frame(1, [editor]), ...meta, ax_elements: [editor] },
        { ...meta, ax_elements: [{ ...editor, selected_text: 'keep\nremove' }] }],
    });
    expect(reads).toBe(2);
    expect(actions).toEqual([]);
    expect(feed.at(-1).ok).toBe(false);
  },
);

it.each(['clear', 'missing', 'double'])('claims approval exactly once (%s)', async (approvalCase) => {
  const { calls, actions } = await simulate({ approvalCase, frames: [frame(1)],
    plans: [{ done: false, actions: [{ type: 'press', keys: 'cmd+w' }] }] });
  expect(calls.filter(call => call === 'approval')).toHaveLength(approvalCase === 'double' ? 1 : 0);
  expect(actions).toHaveLength(approvalCase === 'double' ? 2 : 1);
});

it.each(['402', 'stream402', '503', 'split'])('keeps wallet %s on one billing channel', async (kind) => {
  let requests = 0;
  const encoder = new TextEncoder();
  const { calls, actions } = await simulate({
    frames: [frame(1), frame(2), frame(3)],
    overrides: {
      resolvePlatformIdentity: () => ({ type: 'fixture' }),
      isProductModelConfigured: () => true,
      getPlatformAccountRuntime: () => ({
        usesProductCreditWallet: async () => true,
        actor: () => ({ billingAccountId: 'fixture' }),
        proxyProductModel: async () => {
          requests += 1;
          if (kind === '402' || kind === '503') return new Response('', { status: Number(kind) });
          const content = JSON.stringify(requests === 1
            ? { intent: 'execute', done: false, actions: [{ type: 'press', keys: 'tab' }] }
            : { ...done, reply: '已完成' });
          const data = encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] })
            + (kind === 'stream402' ? '\r\ndata: {"error":{"status":402}}\n' : '\r\ndata: [DONE]'));
          return new Response(new ReadableStream({ start(controller) {
            for (const byte of data) controller.enqueue(Uint8Array.of(byte));
            controller.close();
          } }));
        },
      }),
    },
    exercise: async (runtime, calls, actions) => {
      await runtime.captureHttpContext({ req: {} });
      await runtime.sendChat({ text: '先打开编辑器然后输入标题', attachScreen: false });
      return { calls, actions };
    },
  });
  expect(calls).toEqual([]);
  expect(actions).toEqual(kind === 'split' ? ['press tab'] : []);
  if (kind !== 'split') expect(requests).toBe(kind === '503' ? 2 : 1);
});

it('invalidates delayed TTS admission on mute even when immediately re-enabled', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let dispatches = 0;
  await simulate({
    overrides: {
      // Only the in-memory runtime simulates enabled speech. No child or real audio endpoint.
      env: { SUPERPILOT_TTS_DISABLED: '0' },
      resolvePlatformIdentity: () => ({ type: 'fixture' }),
      isProductModelConfigured: () => true,
      getPlatformModelRuntime: () => ({
        isMediaOperationConfigured: () => true,
        admitMediaTask: () => { entered.resolve(); return release.promise; },
        mediaDispatch: async () => { dispatches += 1; return { buffer: Buffer.alloc(48) }; },
      }),
    },
    exercise: async (runtime, calls) => {
      await runtime.captureHttpContext({ req: {} });
      const speaking = runtime.setTts({ enable: true, text: 'fixture' });
      await entered.promise;
      await runtime.setTts({ enable: false });
      await runtime.setTts({ enable: true });
      release.resolve({ sessionID: 'fixture' });
      await speaking;
      expect(dispatches).toBe(0);
      expect(calls).toEqual([]);
    },
  });
});

it.each(['two words', 'first\nsecond'])('refuses character deletion over a preexisting selection %s', async (selected_text) => {
  const { actions } = await simulate({
    goal: '删除一个字', plans: [{ done: false, actions: [{ type: 'delete_text', mode: 'chars', target_id: 7, count: 1 }] }],
    frames: [editFrame(1), editFrame(2, { ...area, selected_text, selected_len: selected_text.length })],
  });
  expect(actions).toEqual(['click 200 80 left']);
});

it.each([
  'system_prompt_blocked: 检测到系统密码或权限确认窗（com.apple.securityagent）',
  'secure_input_active: 目标进程（pid=20）处于系统安全密码输入保护态',
  'screen_locked_paused: 系统处于锁屏或休眠状态（screen_locked）',
])('stops the closed loop immediately without retrying when hard-blocked by %s', async (detail) => {
  const { actions, calls } = await simulate({
    goal: '点击确定按钮',
    plans: [
      { done: false, actions: [{ type: 'press', keys: 'return' }] },
      done,
    ],
    frames: [frame(1), frame(2)],
    onExecute: () => ({ ok: false, lane: 'noop', detail }),
  });
  expect(actions).toEqual(['press return']);
  expect(calls).not.toContain('pilot.system2_verdict');
});

it('cleans Chinese and English spoken self-corrections while preserving quoted literals and negations', () => {
  expect(cleanSpokenCorrections('打开 Safari，不对，打开备忘录')).toBe('打开备忘录');
  expect(cleanSpokenCorrections('打开邮件然后点回复，不对，点转发')).toBe('打开邮件然后点转发');
  expect(cleanSpokenCorrections('open Safari, no wait, open Notes')).toBe('open Notes');
  expect(cleanSpokenCorrections('在输入框输入“不对，打开备忘录”')).toBe('在输入框输入“不对，打开备忘录”');
  expect(cleanSpokenCorrections('不要删除正文，只改标题')).toBe('不要删除正文，只改标题');
});

it('persists WP-13 governance settings, records redacted WP-14 diagnostics, and dispatches undo', async () => {
  await simulate({
    exercise: async (runtime, calls) => {
      const s1 = await runtime.setGovernance({
        addNeverTouch: 'Terminal',
        sharedDisplayId: 'main',
        mediumRiskCountdownSec: 3,
      });
      expect(s1.governance.neverTouchApps).toContain('Terminal');
      expect(s1.governance.sharedDisplayId).toBe('main');
      expect(s1.mediumRiskCountdownSec).toBe(3);

      const s2 = await runtime.setGovernance({ removeNeverTouch: 'Terminal', sharedDisplayId: null });
      expect(s2.governance.neverTouchApps).not.toContain('Terminal');
      expect(s2.governance.sharedDisplayId).toBeNull();

      await runtime.execute({ commands: ['type "secret-password-123"'] });
      const diag = runtime.getDiagnostics();
      expect(diag.length).toBeGreaterThanOrEqual(1);
      expect(diag.at(-1).target).not.toContain('secret-password-123');
      expect(diag.at(-1).target).toContain('[redacted]');

      const undoRes = await runtime.undoLastAction();
      expect(undoRes.undone).toBe(true);
      expect(calls).toContain('governance');
      expect(calls).toContain('undo');

      runtime.clearDiagnostics();
      expect(runtime.getDiagnostics()).toEqual([]);
    },
  });
});

it('carries unresolved goals into the next turn and clears them once verified complete', async () => {
  const seenPrompts = [];
  const seenVerifyGoals = [];
  let verdictOk = false;
  let planCall = 0;
  await simulate({
    overrides: {
      fetchImpl: async (_, opts) => {
        if (opts.method === 'GET') return Response.json({ data: [] });
        const body = JSON.parse(opts.body);
        const sys = String(body.messages?.[0]?.content || '');
        if (sys.startsWith('SuperPilot assertion')) {
          const vPart = body.messages?.at(-1)?.content;
          const vText = Array.isArray(vPart) ? String(vPart[0]?.text || '') : String(vPart || '');
          seenVerifyGoals.push(vText);
          return Response.json({ choices: [{ message: { content: JSON.stringify(verdictOk ? { satisfied: true, source: 'visual', evidence: 'requested changes visible on screen' } : { satisfied: false }) } }] });
        }
        const userPart = body.messages?.at(-1)?.content;
        const promptText = Array.isArray(userPart) ? String(userPart[0]?.text || '') : String(userPart || '');
        if (promptText.startsWith('[Frame #')) {
          seenPrompts.push(promptText);
        }
        planCall += 1;
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ intent: 'execute', done: true, actions: [{ type: 'none' }], reply: `turn-${planCall}` }) } }],
        });
      },
    },
    frames: [frame(1), frame(2), frame(3), frame(4), frame(5), frame(6), frame(7), frame(8)],
    exercise: async (runtime) => {
      // Turn 1 fails verification -> stays unresolved
      verdictOk = false;
      await runtime.sendChat({ text: '打开有道云笔记并写入标题测试', attachScreen: false });
      // Turn 2 must receive Turn 1 inside the unresolved continuous context block (both planner & verifier), and succeeds
      verdictOk = true;
      await runtime.sendChat({ text: '点击正文区域并写入今天开会总结', attachScreen: false });
      // Turn 3 must NOT carry Turn 1 or Turn 2 as unresolved because Turn 2 verified complete
      await runtime.sendChat({ text: '点击右上角保存按钮并关闭弹窗', attachScreen: false });

      expect(seenPrompts).toHaveLength(3);
      expect(seenPrompts[1]).toContain('尚未确认完成的前序指令');
      expect(seenPrompts[1]).toContain('打开有道云笔记并写入标题测试');
      expect(seenVerifyGoals[1]).toContain('打开有道云笔记并写入标题测试');
      expect(seenPrompts[2]).not.toContain('尚未确认完成的前序指令');
      expect(seenVerifyGoals[2]).not.toContain('打开有道云笔记并写入标题测试');
    },
  });
});

it('draws expressive heart/path overlays without browser-ref veto and reopens prior task on user failure feedback', async () => {
  const seenPrompts = [];
  await simulate({
    overrides: {
      env: { SUPERPILOT_HUD_DISABLED: '0' },
      fetchImpl: async (_, opts) => {
        if (opts.method === 'GET') return Response.json({ data: [] });
        const body = JSON.parse(opts.body);
        const sys = String(body.messages?.[0]?.content || '');
        if (sys.startsWith('SuperPilot assertion')) {
          return Response.json({ choices: [{ message: { content: JSON.stringify({ satisfied: true, source: 'visual', evidence: 'verified' }) } }] });
        }
        const userPart = body.messages?.at(-1)?.content;
        const promptText = Array.isArray(userPart) ? String(userPart[0]?.text || '') : String(userPart || '');
        if (promptText.startsWith('[Frame #')) {
          seenPrompts.push(promptText);
        }
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                intent: 'execute',
                prior_check: 'merged',
                done: false,
                actions: [
                  { type: 'overlay_draw', shape: 'path', points: [[300, 300], [500, 200], [700, 300]], color: 'pink', smooth: true },
                  { type: 'overlay_subtitle', text: '已经帮你画好啦', tone: 'heart' },
                ],
                reply: '已经画好并展示字幕啦',
              }),
            },
          }],
        });
      },
    },
    frames: [frame(1), frame(2), frame(3), frame(4)],
    exercise: async (runtime, calls) => {
      // 1. Instant direct heart draw
      await runtime.sendChat({ text: '在屏幕上画一个爱心', attachScreen: false });
      const hudDraws = () => calls.filter((c) => Array.isArray(c) && c[0] === 'hud_draw').map((c) => c[1]);
      expect(hudDraws().some((d) => d.op === 'heart' && d.color === 'red')).toBe(true);

      // 2. User reports previous task failed -> reopens into unresolvedGoals & task ledger, then VLM draws custom path + subtitle
      await runtime.sendChat({ text: '刚才那个没画出来，再画个笑脸弧线', attachScreen: false });
      expect(seenPrompts.length).toBeGreaterThanOrEqual(1);
      expect(seenPrompts[0]).toContain('最近任务执行账本');
      expect(seenPrompts[0]).toContain('用户反馈上轮未成功');
      expect(seenPrompts[0]).toContain('在屏幕上画一个爱心');
      expect(hudDraws().some((d) => d.op === 'path' && Array.isArray(d.points) && d.points.length === 3)).toBe(true);
      expect(hudDraws().some((d) => d.op === 'subtitle' && d.text.includes('已经帮你画好啦'))).toBe(true);
    },
  });
});

const foreground = (id, changes) => {
  const window = { ...win, width: 900, height: 600, window_title: 'Note' };
  const snap = frame(id);
  return { ...snap, foreground_confirmed: true, using_background_target: false, frontmost_window: window,
    target_window: window, outcome: { ...snap.outcome, masked_windows: 0 }, surfaces: [], ax_cache_hit: false, ...changes };
};

it('reuses speech pixels only on the first planning read and proves exact foreground app without a second model', async () => {
  const reads = [];
  const result = await simulate({
    plans: [done], frames: [foreground(1), foreground(2)],
    overrides: { observeRpc(method, params) { if (method === 'pilot.inspect_screen') reads.push(params); } },
    exercise: async (runtime, calls) => {
      const status = await runtime.sendChat({ text: '打开Editor', viaVoice: true });
      return { feed: status.feed, models: calls.filter(c => Array.isArray(c) && c[0] !== 'hud_draw') };
    },
  });
  expect(result.feed.at(-1).ok).toBe(true);
  expect(result.models).toHaveLength(1);
  expect(reads.map(r => r.use_prewarmed)).toEqual([true, false]);
  expect(reads[1].force_fresh_ax).toBe(true);
});

it('requires a changed exact value in a unique matching focused editor or positive sheet evidence', () => {
  const field = { role: 'AXTextArea', value: '甲乙', value_exact: true, focused: true, editable: true, x: 20, y: 30, w: 200, h: 80 };
  const effect = { text: '甲乙', field: { ...field, value: '' }, pid: 20, id: 3 };
  const proof = (change, receipt = effect) => localGoalProof('输入「甲乙」', foreground(2),
    foreground(3, { ax_elements: [field], ...change }), receipt);
  expect(proof({})).toBe(true);
  expect(proof({}, null)).toBe(false);
  expect(proof({}, { ...effect, field })).toBe(false);
  const rich = { ...field, role: 'AXEditableArea' };
  expect(proof({ ax_elements: [rich] }, { ...effect, field: { ...rich, value: '' } })).toBe(true);
  for (const change of [{ prewarmed: true }, { ax_cache_hit: true }, { ax_elements: [field, field] },
    { foreground_confirmed: false }, { using_background_target: true }, { surfaces: [{}] },
    ...[{ x: 60 }, { focused: false }, { value: '甲' }, { value_exact: false }, { subrole: 'AXSecureTextField' }]
      .map(edit => ({ ax_elements: [{ ...field, ...edit }] }))]) expect(proof(change)).toBe(false);
  const sheet = (focused_sheets) => localGoalProof('关闭「导出」弹窗', foreground(1), foreground(2,
    { focused_sheets, ax_elements: [field] }), { pid: 20, id: 3, sheet: '导出', title: 'Note' });
  expect(sheet(0)).toBe(true);
  expect(sheet(null)).toBe(false);
  expect(sheet(1)).toBe(false);
  expect(localGoalProof('打开Editor并保存', foreground(1), foreground(2))).toBe(false);
});

it('skips text routing on an explicit screen question and a follow-up to an unfinished goal', async () => {
  const prompts = [];
  await simulate({
    frames: [frame(1), frame(2), frame(3), frame(4)],
    overrides: { fetchImpl: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ data: [] });
      const { messages } = JSON.parse(opts.body);
      prompts.push(messages);
      return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
    } },
    exercise: async (runtime) => {
      await runtime.sendChat({ text: '屏幕里有什么' });
      await runtime.sendChat({ text: '还差一点' });
    },
  });
  expect(prompts).toHaveLength(4);
  expect(prompts.every(messages => JSON.stringify(messages).includes('data:image/jpeg'))).toBe(true);
});

it('starts synthesis of the tail before the first playback finishes and binds it to that player', async () => {
  const text = '已经打开了编辑器。接下来请在这里填写新的标题，然后按下保存按钮。';
  expect(speechClauses(text)).toEqual(['已经打开了编辑器。', '接下来请在这里填写新的标题，然后按下保存按钮。']);
  for (const input of ['短句，继续。', '无'.repeat(24), 'a test, with a longer English sentence']) {
    expect(speechClauses(input)).toEqual([input]);
  }
  const clips = [];
  await simulate({
    overrides: {
      env: { SUPERPILOT_TTS_DISABLED: '0' },
      resolveUniHubBinding: async () => null,
      observeRpc(method, params) {
        if (method === 'pilot.status') return { ok: true, mode: 'smart_hybrid', live_streams: { tts_clause_queue: true } };
        if (method === 'pilot.speak') {
          clips.push(params);
          return { speaking: true, playback_id: clips.length };
        }
      },
    },
    exercise: async runtime => runtime.setTts({ enable: true, text }),
  });
  expect(clips.map(c => c.text).join('')).toBe(text);
  expect(clips.map(c => c.after_playback)).toEqual([undefined, 1]);
});

async function waitForReview(runtime) {
  for (let i = 0; i < 100; i++) {
    const status = await runtime.getStatus();
    const ticket = status.feed.find(item => item.approvalState === 'pending');
    if (ticket) return ticket.ticketId;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Missing approval ticket');
}

it('keeps teaching questions and their next step read-only in SmartHybrid, even if grounding fails', async () => {
  const attempted = [];
  const plans = [
    { found: true, point: [300, 240], label: '设置', reply: '点击设置' },
    { found: true, point: [500, 500], label: '声音', reply: '点击声音' },
    { found: false, actions: [{ type: 'click', point: [50, 100] }] },
  ];
  await simulate({
    plans,
    overrides: { observeRpc(method, params) {
      if (method === 'pilot.inspect_screen') return frame(1);
      if (['pilot.execute', 'pilot.click_menu', 'pilot.semantic_action', 'pilot.request_tool'].includes(method)) attempted.push(params);
    } },
    exercise: async (runtime, calls) => {
      const first = await runtime.sendChat({ text: '教我怎么设置声音' });
      expect(first.feed.at(-1).text).toContain('第 1 步');
      const second = await runtime.sendChat({ text: '下一步' });
      expect(second.feed.at(-1).text).toContain('第 2 步');
      const missed = await runtime.sendChat({ text: '在哪里设置壁纸' });
      expect(missed.feed.at(-1).ok).toBe(false);
      const ink = calls.filter(c => c[0] === 'hud_draw').map(c => c[1].op);
      expect(ink).toEqual(['circle', 'arrow', 'circle', 'arrow']);
      expect(attempted).toEqual([]);
    },
  });
});

it('checks for physical intervention between thinking and a write without a microphone session', async () => {
  let planning = false;
  const { actions, feed } = await simulate({
    goal: '点击设置按钮', frames: [frame(1)],
    overrides: {
      observeRpc(method) {
        if (method === 'pilot.status') return { ok: true, mode: 'smart_hybrid',
          human_takeover: { epoch: planning ? 5 : 4, interrupt_epoch: 1 } };
      },
      fetchImpl: async (_, opts) => {
        if (opts.method === 'GET') return Response.json({ data: [] });
        planning = true;
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          done: false, actions: [{ type: 'click', point: [300, 300] }],
        }) } }] });
      },
    },
  });
  expect(actions).toEqual([]);
  expect(feed.at(-1).text).toContain('检测到你在操作');
});

it.each(['no', 'stale', 'clear', 'timeout', 'yes'])('consumes only one live native review event (%s)', async kind => {
  let review;
  let now;
  let delivered = false;
  const button = { id: 7, role: 'AXButton', label: '发送邮件', cx: 200, cy: 110 };
  await simulate({
    frames: [foreground(1, { som_targets: [button] }),
      foreground(2, { som_targets: [kind === 'stale' ? { ...button, cx: 225 } : button] }),
      foreground(3), foreground(4)],
    plans: [{ done: false, actions: [{ type: 'click', target_id: 7 }] }, done],
    verdict: { satisfied: false },
    overrides: {
      env: { SUPERPILOT_HUD_DISABLED: '0' },
      observeRpc(method, params) {
        if (method === 'pilot.review' && !params.close) { review = params; now = Date.now(); }
        if (method === 'pilot.drain_mascot_actions' && review && !delivered) {
          delivered = true;
          const id = review.ticket;
          const decision = kind === 'no' ? 'no' : 'yes';
          return { actions: ['review:yes:' + '0'.repeat(32), 'review:' + decision + ':' + id, 'review:yes:' + id] };
        }
      },
    },
    exercise: async (runtime, calls, actions) => {
      const task = runtime.sendChat({ text: '点击发送邮件按钮', attachScreen: false });
      await waitForReview(runtime);
      expect(actions).toHaveLength(0);
      expect(review.ticket).toMatch(/^[a-f0-9]{32}$/);
      expect(review.expires_at - now).toBeGreaterThan(29000);
      if (kind === 'clear') runtime.clearFeed();
      const clock = kind === 'timeout' ? vi.spyOn(Date, 'now').mockReturnValue(review.expires_at) : null;
      try {
        await task;
      } finally {
        clock?.mockRestore();
      }
      expect(actions).toHaveLength(kind === 'yes' ? 1 : 0);
    },
  });
});

it('streams planner subtitles before the response ends and waits for a complete plan to click', async () => {
  let stream;
  let requestedStream;
  const encoder = new TextEncoder();
  const chunk = content => stream.enqueue(encoder.encode('data: ' + JSON.stringify({
    choices: [{ delta: { content } }],
  }) + '\n\n'));
  const button = { id: 8, role: 'AXButton', label: '偏好设置', cx: 200, cy: 110 };
  await simulate({
    frames: [foreground(1, { som_targets: [button] }), foreground(2), foreground(3)],
    overrides: {
      env: { SUPERPILOT_HUD_DISABLED: '0' },
      fetchImpl: async (_, opts) => {
        if (opts.method === 'GET') return Response.json({ data: [] });
        if (stream) return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
        requestedStream = JSON.parse(opts.body).stream;
        const body = new ReadableStream({ start(controller) {
          stream = controller;
          chunk('{"step_label":"查看偏好设置","actions":[{"type":"click","target_id":8}]');
        } });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
    },
    exercise: async (runtime, calls, actions) => {
      const turn = runtime.sendChat({ text: '点击偏好设置按钮', attachScreen: false });
      try {
        await vi.waitFor(() => expect(calls.some(([op, payload]) => op === 'hud_draw'
          && payload.op === 'subtitle' && payload.text.includes('查看偏好设置'))).toBe(true));
        expect(requestedStream).toBe(true);
        expect(actions).toEqual([]);
      } finally {
        if (stream) {
          chunk(',"done":false}');
          stream.enqueue(encoder.encode('data: [DONE]\n\n'));
          stream.close();
        }
        await turn;
      }
      expect(actions).toHaveLength(1);
    },
  });
});

it.each(['ready', 'changed', 'held', 'unknown'])('recovers a refused DOM click only with same-tab proof (%s)', async kind => {
  const win = { pid: 21, window_id: 12, owner_name: 'Google Chrome', window_title: 'Form - Google Chrome',
    masked: false, width: 900, height: 600 };
  const frames = [1, 2, 3, 4].map(id => foreground(id, { target_window: win, frontmost_window: win,
    som_targets: [{ id: 5, label: 'Next', role: 'AXButton', driver_role: 'AXButton', driver_label: 'Next',
      cx: 80, cy: 80, w: 100, h: 24, element_token: 's0000000' + id + ':0' }] }));
  let refused = false;
  const { actions, requests } = await simulate({
    frames, goal: '点击 Next 按钮',
    plans: [{ thought: '下一页', done: false, actions: [{ type: 'click', target_id: 5 }] }, done],
    verdict: { satisfied: true, source: 'visual', evidence: 'Page 2' },
    overrides: {
      env: { OPENCHAMBER_BUNDLED_BROWSERSKILL_DIR: 'fixture' },
      execFileImpl: async (_, args) => {
        const url = 'https://example.test/' + (refused && kind === 'changed' ? 'other' : 'form');
        const data = {
          status: { browsers: [{}] },
          tab: { tabs: [{ tab_id: 12, scope: 'agent', active: true, title: 'Form', url }] },
          snapshot: { tab_id: 12, text: '@e1 button "Next"' },
          cooperate: { context_id: 'test', state: { mode: kind === 'held' ? 'human_hold' : 'ready' } },
        };
        return { stdout: JSON.stringify(data[args[0]] || {}) };
      },
    },
    onExecute: index => {
      refused = true;
      return index === 1 ? { ok: false, detail: kind === 'unknown' ? 'effect_unknown' : 'browser_unavailable' } : { ok: true };
    },
  });
  if (kind === 'held') {
    expect(actions).toEqual([]);
    expect(requests).toHaveLength(0);
    return;
  }
  expect(actions[0]).toMatch(/^web_action /);
  if (kind === 'ready') {
    expect(actions).toHaveLength(2);
    expect(actions[1]).toMatch(/^cua_steps .*s00000002:0/);
    expect(requests).toHaveLength(3);
  } else expect(actions).toHaveLength(1);
});

const metaFrame = (field, changes) => foreground(1, {
  target_pid: win.pid, metadata_only: true, prewarmed: false, ax_elements: field ? [field] : [], ...changes,
});
const noteField = { focused: true, editable: true, role: 'AXEditableArea', remote_token: 'abc',
  x: 10, y: 20, w: 300, h: 100, value_exact: true, value: '会议纪要' };

it('routes polite one-step requests to the native matcher and requires a real foreground window', async () => {
  expect(singleAppRequest('那个，你现在帮我把有道云笔记给打开一下。')?.name).toBe('有道云笔记');
  for (const goal of ['别打开有道云笔记', '先打开Editor然后保存', '打开Editor并删除内容', '打开这个按钮',
    '打开 https://example.com', '怎么打开Editor', '打开Editor吗？', '打开我的文件夹']) {
    expect(singleAppRequest(goal), goal).toBeNull();
  }
  expect(foregroundAppMatches(metaFrame(), 'editor')).toBe(true);
  for (const change of [{ target_pid: 55 }, { using_background_target: true }, { surfaces: [{}] },
    { foreground_confirmed: false }, { prewarmed: true }, { target_window: { ...win, masked: true } }]) {
    expect(foregroundAppMatches(metaFrame(null, change), 'Editor')).toBe(false);
  }
  const utterances = [];
  const { requests, feed } = await simulate({ goal: '请你先打开一下 Editor 吧！', plans: [], frames: [metaFrame()],
    overrides: { observeRpc(method, params) {
      if (method === 'pilot.execute') {
        utterances.push(params.utterance);
        return { instant_matched: true, outcomes: [{ ok: true, detail: '已打开并置顶显示「Editor」' }] };
      }
    } },
  });
  expect(utterances).toEqual(['打开Editor']);
  expect(requests).toHaveLength(0);
  expect(feed.at(-1).ok).toBe(true);
});

it('requires exact prefix and new line evidence from the same focused editor after append', () => {
  const hash = x => createHash('sha256').update(x).digest('base64');
  const field = { ...noteField, h: 140, value_exact: false,
    prefix_digest: hash('会议纪要'), last_line_digest: hash('今天开会') };
  const prove = (edit = {}, goal = '换行，再写入「今天开会」', old = noteField) =>
    localGoalProof(goal, foreground(1), foreground(2, { ax_elements: [{ ...field, ...edit }] }),
      { pid: 20, id: 3, type: 'append_line', field: old, text: '今天开会' });
  expect(prove()).toBe(true);
  expect(prove({ value_exact: true, value: '会议纪要\n今天开会' })).toBe(true);
  expect(prove({ prefix_digest: hash('前文\n会议纪要') }, '追加一行今天开会',
    { ...noteField, value_exact: false, value_digest: hash('前文\n会议纪要') })).toBe(true);
  for (const change of [{ x: 42 }, { remote_token: 'other' }, { focused: false }, { secure: true },
    { prefix_digest: hash('其他内容') }, { last_line_digest: hash('今天开会了') },
    { value_exact: true, value: '今天开会' }]) expect(prove(change)).toBe(false);
  expect(prove({}, '追加一行今天开会，然后发送')).toBe(false);
});

it.each(['empty', 'switched', 'secure', 'missing_ack', 'ok'])('binds dictation to the armed field and stops on %s', async kind => {
  const next = kind === 'empty' ? null : metaFrame({ ...noteField,
    remote_token: kind === 'switched' ? 'new' : 'abc', secure: kind === 'secure' });
  const typed = [];
  await simulate({ plans: [], frames: [metaFrame(noteField), next], overrides: { observeRpc(method, params) {
    if (method === 'pilot.execute' && params.commands) {
      typed.push(...params.commands);
      return { outcomes: kind === 'missing_ack' ? [] : [{ ok: true }] };
    }
  } }, exercise: async runtime => {
    const start = await runtime.sendChat({ text: '开始听写', viaVoice: true });
    expect(start.feed.at(-1).ok).toBe(true);
    const { feed } = await runtime.sendChat({ text: '今天下午三点讨论联调方案', viaVoice: true });
    expect(feed.at(-1).ok).toBe(kind === 'ok');
    expect(typed.length).toBe(['missing_ack', 'ok'].includes(kind) ? 1 : 0);
  } });
});

it('does not resurrect an unverified write in the next independent plan, verdict or correction', async () => {
  const prompts = [];
  await simulate({ plans: [], frames: Array.from({ length: 6 }, (_, i) => foreground(i + 1)),
    overrides: { fetchImpl: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ data: [] });
      const { messages } = JSON.parse(opts.body);
      prompts.push(JSON.stringify(messages));
      return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
    } }, exercise: async runtime => {
      await runtime.sendChat({ text: '追加一行「来自上轮的未确认写入」', viaVoice: true });
      await runtime.sendChat({ text: '点击偏好设置按钮', viaVoice: true });
      await runtime.sendChat({ text: '还差一点' });
    } });
  expect(prompts).toHaveLength(6);
  expect(prompts.slice(2).join('')).not.toContain('来自上轮的未确认写入');
  expect(prompts[4]).toContain('点击偏好设置按钮');
});

it('preempts hung verification with an independent natural command and preserves pending speech', async () => {
  const stops = [];
  const started = Promise.withResolvers();
  const prompts = [];
  await simulate({ plans: [], frames: [foreground(1), foreground(2), foreground(3), foreground(4)],
    overrides: { observeRpc(method, params) {
      if (method === 'pilot.stop') { stops.push(params); return { stopped: true }; }
    }, fetchImpl: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ data: [] });
      prompts.push(opts.body);
      if (prompts.length === 2) { started.resolve(); return new Promise(() => {}); }
      return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
    } }, exercise: async runtime => {
      const first = runtime.sendChat({ text: '点击旧目标按钮', viaVoice: true });
      await started.promise;
      const unclear = await runtime.sendChat({ text: '要操作的那个窗口好像有点问题', viaVoice: true });
      expect(unclear.feed.at(-1).lane).toBe('语音确认');
      expect(stops).toHaveLength(0);
      const second = await runtime.sendChat({ text: '那个，现在先在笔记的正文里追加一行周会待办', viaVoice: true });
      await first;
      expect(second.agentLoopStep).toBeNull();
      expect(stops[0]?.preserve_speech).toBe(true);
      expect(prompts[2]).toContain('周会待办');
      expect(prompts[2]).not.toContain('旧目标按钮');
    } });
});

it('distinguishes spoken instructions with natural prefixes from background conversation', () => {
  for (const s of ['嗯，那个，现在先打开一下有道云笔记', '我已经弄好了，现在点击右上角搜索按钮',
    '在有道云笔记正文里追加一行明天开会']) expect(hasComputerDirectedSignal(s, { interrupting: true })).toBe(true);
  for (const s of ['昨天他打开了笔记本', '客厅的屏幕比以前亮', '天气真好，昨天去看了电影']) {
    expect(hasComputerDirectedSignal(s, { interrupting: true })).toBe(false);
  }
});

it('uses a fast first plan for sparse AX and recovers a single missing initial frame without replay', async () => {
  const { calls, actions, reads } = await simulate({ goal: '点击蓝色按钮', frames: [null, frame(1), frame(2)],
    plans: [done], verdict: { satisfied: false } });
  expect(reads).toBe(3);
  expect(actions).toEqual([]);
  expect(calls[0][0]).toBe('gui-plus');
});

it('polls a connected daemon without a child and refreshes a delayed speech frame before planning', async () => {
  const reads = [];
  const warms = [];
  let sent = false;
  const spoken = '点击屏幕右上角的按钮';
  await simulate({ frames: [foreground(1), foreground(2), foreground(3)], plans: [done],
    overrides: { observeRpc(method, params) {
      if (method === 'pilot.prewarm') warms.push(params.speech_epoch);
      if (method === 'pilot.inspect_screen') reads.push(params);
      if (method === 'pilot.drain_utterances') {
        if (!sent) { sent = true; return { speech_epoch: 0, utterances: [] }; }
        if (sent === true) {
          sent = 'drained';
          return { speech_epoch: 1, tinyasr_ready: true, eot_ready: false, utterances: [{
            speech_epoch: 1, duration_ms: 1400, snr_db: 24, wav_b64: 'AQ==', local_transcript: spoken,
          }] };
        }
        return { speech_epoch: 1, utterances: [] };
      }
    } },
    exercise: async runtime => {
      await runtime.setVoiceSession({ active: true });
      await vi.waitFor(() => expect(reads.some(r => r.use_prewarmed)).toBe(true), { timeout: 1800 });
      expect(warms).toContain(1);
      expect(reads.find(r => r.use_prewarmed).speech_epoch).toBe(1);
      expect(reads.filter(r => r.use_prewarmed)).toHaveLength(1);
      await runtime.setVoiceSession({ active: false });
    },
  });
});

it('bounds a non-cooperative planner read, retries with a fast model, then restores the preferred model', async () => {
  const submitted = [];
  const blocked = Promise.withResolvers();
  await simulate({ frames: Array.from({ length: 4 }, (_, i) => foreground(i + 1)), plans: [],
    overrides: { fetchImpl: async (_, opts) => {
      if (opts.method === 'GET') return Response.json({ data: [{ id: turbo }, { id: 'deepseek-flash' }] });
      const { model } = JSON.parse(opts.body);
      submitted.push(model);
      if (submitted.length === 1) { blocked.resolve(); return new Promise(() => {}); }
      return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
    } },
    exercise: async runtime => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        const goal = { text: '先打开编辑器然后输入标题' };
        const first = runtime.sendChat(goal);
        await blocked.promise;
        await vi.advanceTimersByTimeAsync(12_300);
        await first;
        expect(submitted[0]).toBe(turbo);
        expect(submitted[1]).toBe('deepseek-flash');
        await runtime.sendChat(goal);
        expect(submitted.at(-2)).toBe(turbo);
      } finally { vi.useRealTimers(); }
    },
  });
});

it('expires each model denial independently and isolates keys sharing a suffix', async () => {
  const models = [];
  let key = 'primary-12345678';
  let denied = turbo;
  const goal = { text: '先打开编辑器然后输入标题' };
  await simulate({ frames: Array.from({ length: 10 }, (_, i) => foreground(i + 1)), plans: [],
    overrides: {
      resolveUniHubBinding: async () => ({ apiKey: key, baseUrl: 'https://unihub.invalid/v1' }),
      fetchImpl: async (_, opts) => {
        if (opts.method === 'GET') return Response.json({ data: [turbo, 'qwen4-max', lite].map(id => ({ id })) });
        const { model } = JSON.parse(opts.body);
        models.push(model);
        if (model === denied) return Response.json({}, { status: 403 });
        return Response.json({ choices: [{ message: { content: JSON.stringify(done) } }] });
      },
    }, exercise: async runtime => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        await runtime.sendChat(goal);
        expect(models.slice(0, 2)).toEqual([turbo, 'qwen4-max']);
        models.length = 0;
        vi.setSystemTime(Date.now() + 180_000);
        denied = 'qwen4-max';
        await runtime.sendChat(goal);
        expect(models.slice(0, 2)).toEqual(['qwen4-max', lite]);
        models.length = 0;
        key = 'other-12345678';
        await runtime.sendChat(goal);
        expect(models[0]).toBe(turbo);
        key = 'primary-12345678';
        models.length = 0;
        await runtime.sendChat(goal);
        expect(models[0]).toBe(lite);
        vi.setSystemTime(Date.now() + 121_000);
        models.length = 0;
        await runtime.sendChat(goal);
        expect(models[0]).toBe(turbo);
      } finally { vi.useRealTimers(); }
    },
  });
});

it('proves a real append loop from the pre-return focused value without replanning or repeating the paste', async () => {
  const field = { ...noteField, id: 7, cx: 160, cy: 70, label: '正文', single_line: false };
  const { feed, actions, requests } = await simulate({
    goal: '追加一行「今天开会」',
    plans: [{ done: false, actions: [{ type: 'append_line', target_id: 7, text: '今天开会' }] }],
    frames: [foreground(1, { som_targets: [field], ax_elements: [{ ...field, focused: false }] }),
      metaFrame(field), metaFrame(field), metaFrame({ ...field, value: '会议纪要\n' }),
      foreground(2, { ax_elements: [{ ...field, value: '会议纪要\n今天开会' }] })],
  });
  expect(actions.filter(a => a.startsWith('type '))).toEqual(['type "今天开会"']);
  expect(requests).toHaveLength(1);
  expect(feed.at(-1)).toMatchObject({ ok: true, lane: '追加内容核验' });
});

it('limits a background launch to a single command without toggling the global mode', async () => {
  const mutations = [];
  await simulate({ frames: [], plans: [], goal: '在后台打开有道云笔记',
    overrides: { observeRpc(method, params) {
      if (method === 'pilot.status') return { ok: true, live_streams: { scoped_background_open: true } };
      if (method === 'pilot.execute' || method === 'pilot.set_mode') mutations.push([method, params]);
    } },
  });
  expect(mutations).toHaveLength(1);
  expect(mutations[0][0]).toBe('pilot.execute');
  expect(mutations[0][1]).toMatchObject({ background_open: true, commands: ['open_app "有道云笔记"'] });
});

it('a failed voice intent route never leaves a detached turn busy', async () => {
  await simulate({ plans: [{ intent: 'ignore_ambient' }], frames: [],
    exercise: async runtime => {
      await runtime.sendChat({ text: '今天晚上回家吃饭', viaVoice: true, attachScreen: false, async: true });
      await vi.waitFor(async () => expect((await runtime.getStatus()).agentLoopStep).toBeNull());
    },
  });
});

it('never retries previous pointer coordinates after physical takeover', async () => {
  const { actions, feed } = await simulate({
    plans: [{ done: false, actions: [{ type: 'append_line', target_id: 7, text: 'Private' }] }],
    frames: [editFrame(1)], onExecute: () => ({ ok: false, detail: 'human_mouse_busy' }),
  });
  expect(actions).toHaveLength(1);
  expect(feed.at(-1)).toMatchObject({ lane: '键鼠礼让', ok: false });
});

it('reports a child spawn error to the waiting caller and allows a clean retry', async () => {
  let spawned = 0;
  await simulate({ plans: [], frames: [], overrides: {
    connect: () => {
      const socket = new EventEmitter();
      socket.end = socket.destroy = socket.setTimeout = () => {};
      queueMicrotask(() => socket.emit('error', new Error('disconnected')));
      return socket;
    },
    spawnImpl: () => {
      spawned += 1;
      const child = Object.assign(new EventEmitter(), { kill: () => {}, exitCode: null, signalCode: null });
      queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn denied'), { code: 'EACCES' })));
      return child;
    },
  }, exercise: async runtime => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(runtime.sendChat({ text: '打开Editor' })).rejects.toThrow('spawn denied');
    }
    expect(spawned).toBe(2);
  } });
});

it('redacts sensitive typed/clipboard diagnostics and blocks unanchored hostUrl open bypass', async () => {
  const opened = [];
  await simulate({
    plans: [],
    frames: [],
    overrides: {
      execFileImpl: async (file, args) => {
        opened.push([file, args]);
        return { stdout: '' };
      },
    },
    exercise: async (runtime) => {
      await runtime.execute({ commands: ['type "SuperSecretPassword123"'], deterministic_only: true });
      await runtime.execute({ commands: ['clipboard_set "TopSecretToken999"'], deterministic_only: true });
      const diags = runtime.getDiagnostics();
      expect(JSON.stringify(diags)).not.toContain('SuperSecretPassword123');
      expect(JSON.stringify(diags)).not.toContain('TopSecretToken999');

      await runtime.setMascotVisibility({ visible: true, hostUrl: 'http://127.0.0.1:4789@evil.com/phish' });
      const blocked = await runtime.restoreHostMainWindow();
      expect(blocked).toEqual({ restored: false });
      expect(opened).toEqual([]);

      await runtime.setMascotVisibility({ visible: true, hostUrl: 'http://127.0.0.1:4789/' });
      const ok = await runtime.restoreHostMainWindow();
      expect(ok).toEqual({ restored: true, method: 'open-url' });
      expect(opened).toEqual([['/usr/bin/open', ['http://127.0.0.1:4789/']]]);
    },
  });
});

it('discovers a permitted fast model before the first default gui-plus request', async () => {
  const { calls } = await simulate({ goal: '点击蓝色按钮', catalog: [lite],
    frames: [frame(1), frame(2)], plans: [done], verdict: { satisfied: false } });
  expect(calls[0][0]).toBe(lite);
});

it.each(['elapsed', 'early', 'expired', 'cancel', 'high', 'takeover'])('accepts a visible medium countdown only on time (%s)', async kind => {
  let review;
  let sent = false;
  const button = { id: 7, role: 'AXButton', label: kind === 'high' ? '发送邮件' : '导出', cx: 200, cy: 110 };
  await simulate({
    frames: [foreground(1, { som_targets: [button] }), foreground(2, { som_targets: [button] }),
      foreground(3), foreground(4)],
    plans: [{ done: false, actions: [{ type: 'click', target_id: 7 }] }, done],
    verdict: { satisfied: false },
    overrides: {
      env: { SUPERPILOT_HUD_DISABLED: '0' },
      observeRpc(method, params) {
        if (method === 'pilot.status') return { ok: true, mode: 'smart_hybrid',
          human_takeover: { epoch: sent && kind === 'takeover' ? 2 : 1, interrupt_epoch: 0 } };
        if (method === 'pilot.review' && !params.close) review = params;
        if (method === 'pilot.drain_mascot_actions' && review && !sent) {
          sent = true;
          return { actions: ['review:' + (kind === 'cancel' ? 'no' : 'elapsed') + ':' + review.ticket] };
        }
      },
    },
    exercise: async (runtime, calls, actions) => {
      const task = runtime.sendChat({ text: '点击' + button.label + '按钮', attachScreen: false });
      await waitForReview(runtime);
      expect(review.countdown_sec).toBe(kind === 'high' ? undefined : 3);
      const now = kind === 'expired' ? review.expires_at : review.expires_at - 1000;
      const clock = kind === 'early' ? null : vi.spyOn(Date, 'now').mockReturnValue(now);
      try {
        await task;
      } finally {
        clock?.mockRestore();
      }
      expect(actions).toHaveLength(kind === 'elapsed' ? 1 : 0);
    },
  });
});
