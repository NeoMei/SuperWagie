import { z } from 'zod';
import { readBrowserPage } from './superpilot-browser.js';
import { waitForUiIdle } from './superpilot-gestures.js';

const name = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u);
const focus = { pid: z.number().int().positive(), owner: name };
const toolSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('jxa_focus'), ...focus }).strict(),
  z.object({ kind: z.literal('applescript_focus'), ...focus }).strict(),
  z.object({ kind: z.literal('shortcut'), name }).strict(),
  z.object({ kind: z.literal('browser_open'), url: z.string().url().max(2048) }).strict(),
]);

const hasOwner = (windows, tool) => windows.some((w) => w.pid === tool.pid
  && w.owner_name === tool.owner && !w.masked);

export const requestedTool = (input, goal, windows) => {
  const parsed = toolSchema.safeParse(input);
  if (!parsed.success) return null;
  const tool = parsed.data;
  if (tool.kind === 'shortcut') {
    const match = goal.match(/(?:快捷指令|shortcut)\s*["「“]([^"」”]+)["」”]/i);
    return match?.[1] === tool.name ? tool : null;
  }
  if (tool.kind === 'browser_open') {
    const url = new URL(tool.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return goal.match(/https:\/\/[^\s，。"'<>「」]+/g)?.includes(tool.url) ? tool : null;
  }
  return hasOwner(windows, tool) && goal.includes(tool.owner) ? tool : null;
};

const scripts = {
  jxa_focus: ['JavaScript', 'function run(argv) { const p = Application("System Events").applicationProcesses.whose({unixId: Number(argv[0])})(); if (p.length !== 1) throw Error("missing process"); p[0].frontmost = true; }'],
  applescript_focus: ['AppleScript', [
    'on run argv', 'set targetPid to (item 1 of argv) as integer',
    'tell application "System Events" to set frontmost of first application process whose unix id is targetPid to true',
    'end run',
  ].join('\n')],
};

// System Events can return before WindowServer changes the frontmost PID.
// Wait only for the approved owner. Never repeat the focus command.
const waitForOwner = async (tool, rpc, active) => {
  const deadline = performance.now() + 1200;
  while (active() && performance.now() < deadline) {
    const state = await rpc('pilot.inspect_screen', {
      force: false, include_jpeg_b64: false, include_ax: false, prefer_target_window: false,
    }, Math.max(1, Math.ceil(deadline - performance.now()))).catch(() => null);
    if (!active() || !state) return false;
    if (state.frontmost_window && hasOwner([state.frontmost_window], tool)) return true;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
};

// The caller supplies the immutable proposal stored with the local approval card.
// No script source, executable path or command-line flags come from a model.
export const runApprovedTool = async ({ tool, ticketId, rpc, execFile, bsk, verify, active, signal }) => {
  const approval = await rpc('pilot.consume_tool', { tool, ticket_id: ticketId });
  if (approval?.approved !== true || !active()) return false;
  const options = { shell: false, windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024, signal,
    env: { PATH: '/usr/bin:/bin' } };
  let tab;
  if (tool.kind === 'browser_open') {
    const result = await bsk(['open', tool.url, '--scope', 'superpilot', '--json'], signal);
    tab = result?.tab_id;
    if (!Number.isSafeInteger(tab) || tab < 1) return false;
  } else if (tool.kind === 'shortcut') {
    await execFile('/usr/bin/shortcuts', ['run', tool.name], options);
  } else {
    const state = await rpc('pilot.inspect_screen', { force: true, include_jpeg_b64: false, include_ax: false });
    if (!active() || !hasOwner(state?.active_windows || [], tool)) return false;
    const [language, program] = scripts[tool.kind];
    await execFile('/usr/bin/osascript', ['-l', language, '-e', program, String(tool.pid)], options);
    if (!(await waitForOwner(tool, rpc, active))) return false;
  }
  if (!active() || !(await waitForUiIdle(rpc, 1800)) || !active()) return false;
  if (tab) {
    const page = await readBrowserPage(null, tab, (args) => bsk(args, signal));
    if (!page || !active() || new URL(page.url).href !== new URL(tool.url).href) return false;
    return verify(null, page);
  }
  const snapshot = await rpc('pilot.inspect_screen', { force: true, use_prewarmed: false, include_jpeg_b64: true,
    include_ax: true, include_som: true, include_ocr: true, prefer_target_window: false });
  if (!active() || !snapshot?.jpeg_b64 || (tool.pid && !hasOwner([snapshot.frontmost_window || {}], tool))) return false;
  return verify(snapshot, null);
};
