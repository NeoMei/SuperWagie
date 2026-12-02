import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

// Windows refuses to replace a directory that a process uses as its cwd.
// The host spawns services with cwd = package directory; stay out of it.
process.chdir(os.tmpdir());

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
if (!port || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const HOME = os.homedir();
// agentsbb supervisor log lives under ~/.agentsbb/logs (not the legacy opencode path).
const LOG_FILE = path.join(HOME, '.agentsbb', 'logs', 'supervisor.log');
const IS_WIN = process.platform === 'win32';
const LOG_TAIL = 64 * 1024;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Row = Record<string, Json>;

const send = (res: http.ServerResponse, status: number, body: Json | string, raw = false): void => {
  res.writeHead(status, { 'Content-Type': raw ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8' });
  res.end(raw ? String(body) : JSON.stringify(body));
};

const row = (value: Json | null): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {};

const str = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

type RunResult = { ok: boolean; code: number; stdout: string; stderr: string };

const run = async (command: string, args: string[], timeout = 5000): Promise<RunResult> => {
  const bin = IS_WIN ? 'cmd.exe' : command;
  const cmdArgs = IS_WIN ? ['/c', command, ...args] : args;
  try {
    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFile(bin, cmdArgs, { timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) return reject(error);
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      });
    });
    return { ok: true, code: 0, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  } catch (error) {
    const e = error as { code?: number; stdout?: string | Buffer; stderr?: string | Buffer };
    return {
      ok: false,
      code: typeof e.code === 'number' ? e.code : -1,
      stdout: String(e.stdout ?? '').trim(),
      stderr: String(e.stderr ?? '').trim(),
    };
  }
};

const probeCli = async (command: string): Promise<Json> => {
  const result = await run(command, ['--version'], 4000);
  const output = `${result.stdout}\n${result.stderr}`;
  const version = output.match(/\d+\.\d+\.\d+(?:[-+][\w.]+)?/)?.[0] ?? null;
  return {
    installed: result.ok || Boolean(version),
    version,
    command,
  };
};

// `agentsbb status` prints human-readable "key: value" lines. Parse them into
// a row so the panel can show node / daemon / agent data without depending on
// any private file layout.
const parseStatusText = (stdout: string): Row => {
  const result: Row = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    if (match) result[match[1]] = match[2].trim();
  }
  return result;
};

// One `agentsbb status` call supplies everything the panel needs. Even when
// the CLI exits non-zero we still try to parse stdout (e.g. reg.exe noise on
// Windows Sandbox does not invalidate a valid status body).
const readAgentStatus = async (): Promise<Row> => {
  const result = await run('agentsbb', ['status'], 8000);
  return parseStatusText(result.stdout);
};

const status = async (): Promise<Json> => {
  const [cli, st] = await Promise.all([probeCli('agentsbb'), readAgentStatus()]);

  const daemonLine = str(st.daemon);
  const pidMatch = daemonLine.match(/PID\s+(\d+)/i);
  const pid = pidMatch ? Number(pidMatch[1]) : null;
  const running = /running/i.test(daemonLine);

  const agentNames = (str(st.agents).match(/\(([^)]*)\)/)?.[1] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);

  return {
    cli: { agentsbb: cli },
    bridge: { state: running ? 'running' : 'stopped', pid, detail: daemonLine },
    config: {
      nodeName: str(st.node),
      nodeId: str(st.node),
      serverUrl: str(st.server),
      hasToken: str(st.token).toLowerCase() === 'present',
      agents: agentNames.length,
      workdir: str(st.workdir),
      exe: str(st.exe),
      logs: str(st.logs),
    },
    sessions: { count: agentNames.length },
  };
};

// `agentsbb agents` lists each discovered agent CLI as "name<TAB>path".
const sessionList = async (): Promise<Json> => {
  const result = await run('agentsbb', ['agents'], 8000);
  const items = result.ok
    ? result.stdout
        .split(/\r?\n/)
        .map((line) => {
          const idx = line.indexOf('\t');
          const name = (idx >= 0 ? line.slice(0, idx) : line).trim();
          const bin = (idx >= 0 ? line.slice(idx + 1) : '').trim();
          return name ? { title: name, chatId: bin, sessionId: bin } : null;
        })
        .filter((item): item is Row => item !== null)
    : [];
  return { items };
};

const readLogs = async (): Promise<string> => {
  try {
    const buffer = await fs.readFile(LOG_FILE);
    return buffer.subarray(Math.max(0, buffer.length - LOG_TAIL)).toString('utf8');
  } catch {
    return '';
  }
};

const daemonAction = async (action: string): Promise<Json> => {
  const probe = await probeCli('agentsbb');
  if (!probe.installed) return { ok: false, code: 'cli-not-installed' };
  // agentsbb owns the full daemon lifecycle; no third-party bridge needed.
  const result = await run('agentsbb', ['daemon', action], 15000);
  if (!result.ok) return { ok: false, code: `${action}-failed`, detail: result.stderr || result.stdout };
  return { ok: true, code: null };
};

// --- Built-in-browser SSO -------------------------------------------------
// The agentsbb web app signs in via a one-shot `?login_ticket=` ticket (see
// agentsbb-web LoginTicketBootstrap). The ticket is minted by the server with
// an app credential pair. We keep the secret OUT of the extension bundle and
// read it from ~/.agentsbb/app-secret (or AGENTSBB_APP_SECRET env), so packing
// the desktop app never leaks it.
const APP_ID = process.env.AGENTSBB_APP_ID || 'benma';
const WEB_BASE = process.env.AGENTSBB_WEB_BASE_URL || 'https://agentsbb.quukk.com';
// A fixed application identity: every desktop install signs into the same
// agentsbb account derived from (appId, externalUserId).
const EXTERNAL_USER_ID = process.env.AGENTSBB_EXTERNAL_USER_ID || 'benma-desktop';

const readAppSecret = async (): Promise<string> => {
  const fromEnv = (process.env.AGENTSBB_APP_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const secretFile = process.env.AGENTSBB_SECRET_FILE || path.join(HOME, '.agentsbb', 'app-secret');
    return (await fs.readFile(secretFile, 'utf8')).trim();
  } catch {
    return '';
  }
};

// Mint the one-shot login ticket server-side so the secret never reaches the
// guest panel (which runs in an untrusted sandbox iframe).
const loginUrl = async (): Promise<Json> => {
  const secret = await readAppSecret();
  if (!secret) {
    return { ok: false, code: 'no-app-secret' };
  }
  try {
    const res = await fetch(`${WEB_BASE}/api/claw/app/web-login-ticket`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-App-Id': APP_ID,
        'X-App-Secret': secret,
      },
      body: JSON.stringify({ externalUserId: EXTERNAL_USER_ID }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) {
      return { ok: false, code: 'ticket-failed', status: res.status, detail: body };
    }
    const url = typeof body.loginUrl === 'string' ? body.loginUrl : '';
    if (!url) return { ok: false, code: 'no-login-url', detail: body };
    return { ok: true, url };
  } catch (error) {
    return { ok: false, code: 'ticket-error', detail: error instanceof Error ? error.message : String(error) };
  }
};

const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
  if (req.headers.authorization !== `Bearer ${token}`) {
    send(res, 401, { ok: false, code: 'unauthorized' });
    return;
  }

  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const route = `${req.method ?? 'GET'} ${url.pathname}`;

  if (route === 'GET /health') {
    send(res, 200, {});
    return;
  }
  if (route === 'GET /status') {
    send(res, 200, await status());
    return;
  }
  if (route === 'GET /sessions') {
    send(res, 200, await sessionList());
    return;
  }
  if (route === 'GET /logs') {
    send(res, 200, await readLogs(), true);
    return;
  }
  if (route === 'GET /login-url') {
    send(res, 200, await loginUrl());
    return;
  }
  if (req.method === 'POST' && url.pathname.startsWith('/daemon/')) {
    const action = url.pathname.slice('/daemon/'.length);
    if (action === 'start' || action === 'stop' || action === 'restart') {
      send(res, 200, await daemonAction(action));
      return;
    }
  }

  send(res, 404, { ok: false, code: 'not-found' });
};

const server = http.createServer((req, res) => {
  void handle(req, res).catch((error: unknown) => {
    console.error('clawmessenger service request failed:', error instanceof Error ? error.message : String(error));
    if (!res.headersSent) send(res, 500, { ok: false, code: 'internal-error' });
    else res.end();
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`clawmessenger workbench service on 127.0.0.1:${port}`);
});
