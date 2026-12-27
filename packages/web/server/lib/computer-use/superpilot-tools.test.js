import { expect, it } from 'vitest';
import { requestedTool, runApprovedTool } from './superpilot-tools.js';

const win = { pid: 38, owner_name: 'Editor', masked: false };
const focus = { kind: 'jxa_focus', pid: 38, owner: 'Editor' };
const shortcut = { kind: 'shortcut', name: 'Arrange windows' };
const browser = { kind: 'browser_open', url: 'https://example.org/' };

it('accepts exact targets and refuses scripts, arbitrary flags and unrequested shortcuts', () => {
  expect(requestedTool(focus, '切换到 Editor', [win])).toEqual(focus);
  expect(requestedTool({ ...focus, script: 'anything' }, 'Editor', [win])).toBeNull();
  expect(requestedTool(focus, 'Editor', [{ ...win, masked: true }])).toBeNull();
  expect(requestedTool(shortcut, '运行快捷指令「Arrange windows」', [])).toEqual(shortcut);
  expect(requestedTool(shortcut, 'Arrange windows', [])).toBeNull();
  expect(requestedTool({ kind: 'shortcut', name: '--help' }, 'shortcut "--help"', [])).toBeNull();
  expect(requestedTool(browser, '打开 https://example.org/', [])).toEqual(browser);
  expect(requestedTool(browser, '打开 https://example.org/other', [])).toBeNull();
});

it('requires a consumed ticket before invoking any tool and checks a new observation after it', async () => {
  for (const tool of [focus, { ...focus, kind: 'applescript_focus' }, shortcut, browser]) {
    const calls = [];
    let approved = false;
    const params = {
      tool, ticketId: 'one', active: () => true,
      rpc: async (method) => {
        if (method === 'pilot.consume_tool') return { approved };
        if (method === 'pilot.wait_for_ui_idle') return { idle: true };
        return { active_windows: [win], frontmost_window: win, jpeg_b64: 'fresh' };
      },
      execFile: async (path, args, opts) => {
        expect(opts.shell).toBe(false);
        calls.push([path, args.at(-1)]);
      },
      bsk: async (args) => {
        if (args[0] === 'open') calls.push(['bsk', args[1]]);
        if (args[0] === 'tab') return { tabs: [{ tab_id: 7, url: browser.url, scope: 'agent' }] };
        return { tab_id: 7, text: '@e2 link "Home"' };
      },
      verify: async (snapshot, page) => {
        expect(snapshot?.jpeg_b64 || page?.url).toBe(tool.url || 'fresh');
        return false;
      },
    };
    expect(await runApprovedTool(params)).toBe(false);
    expect(calls).toEqual([]);
    approved = true;
    expect(await runApprovedTool(params)).toBe(false);
    expect(calls).toEqual([tool.pid ? ['/usr/bin/osascript', '38'] : tool.name
      ? ['/usr/bin/shortcuts', tool.name] : ['bsk', browser.url]]);
    expect(await runApprovedTool({ ...params, active: () => false })).toBe(false);
    expect(calls).toHaveLength(1);
  }
});

it('verifies an approved browser open on the actual 0.6 tab URL and stops on redirects', async () => {
  for (const url of [browser.url, 'https://example.org/other']) {
    let checked = 0;
    const accepted = await runApprovedTool({
      tool: browser, ticketId: 'browser', active: () => true,
      rpc: async () => ({ approved: true, idle: true }),
      bsk: async ([operation]) => {
        if (operation === 'open') return { tab_id: 17, url: browser.url };
        if (operation === 'tab') return { tabs: [{ tab_id: 17, scope: 'agent', url }] };
        return { tab_id: 17, text: '@e1 link "Example"' };
      },
      verify: async (_, page) => {
        checked += 1;
        return page.tab === 17 && page.url === browser.url;
      },
    });
    expect(accepted).toBe(url === browser.url);
    expect(checked).toBe(url === browser.url ? 1 : 0);
  }
});

it('waits for a delayed focus transfer before idle checks and never replays the script', async () => {
  for (const kind of ['jxa_focus', 'applescript_focus']) {
    let executions = 0;
    let postReads = 0;
    const result = await runApprovedTool({
      tool: { ...focus, kind }, ticketId: 'one', active: () => true,
      execFile: async () => { executions += 1; },
      rpc: async (method, params) => {
        if (method === 'pilot.consume_tool') return { approved: true };
        if (method === 'pilot.wait_for_ui_idle') return { idle: postReads >= 2 };
        if (!executions) return { active_windows: [win] };
        postReads += 1;
        return {
          frontmost_window: postReads === 1 ? { ...win, pid: 120 } : win,
          jpeg_b64: params.include_jpeg_b64 ? 'confirmed' : null,
        };
      },
      verify: async (snapshot) => snapshot.jpeg_b64 === 'confirmed',
    });
    expect(result).toBe(true);
    expect(executions).toBe(1);
  }
});

it('stops observing a pending focus change on cancellation', async () => {
  let active = true;
  let scriptRan = false;
  const result = await runApprovedTool({
    tool: focus, ticketId: 'one', active: () => active,
    execFile: async () => { scriptRan = true; },
    rpc: async (method) => {
      if (method === 'pilot.consume_tool') return { approved: true };
      if (!scriptRan) return { active_windows: [win] };
      expect(method).toBe('pilot.inspect_screen');
      active = false;
      return { frontmost_window: null };
    },
    verify: async () => { throw new Error('obsolete verification'); },
  });
  expect(result).toBe(false);
  expect(active).toBe(false);
});
