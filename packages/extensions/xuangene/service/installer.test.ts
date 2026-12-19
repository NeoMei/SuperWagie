// The installer is one script + one setup run; everything the panel shows is
// derived from the accumulated output. These cases pin the parts that decide
// what the user sees, and the hard facts that decide success.
import { describe, expect, test } from 'bun:test';

import type { InstallError } from './install.ts';
import type { JobPhaseView } from './status.ts';
import {
  installScriptCommand, installScriptUrl, probeInstallScript, runInstall, runInstallScript, runSetup,
  scriptMarker, serverUrlFrom, setupFacts, spawnLines, tailLines, type InstallDeps, type InstallProgress,
  type SpawnFn, type SpawnResult,
} from './installer.ts';

const codeOf = async (run: () => Promise<void>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    // SAFETY: the installer only throws InstallError.
    return (error as InstallError).code;
  }
  return '';
};

const errorOf = async (run: () => Promise<void>): Promise<InstallError | null> => {
  try {
    await run();
  } catch (error) {
    // SAFETY: the installer only throws InstallError.
    return error as InstallError;
  }
  return null;
};

const throwingSpawn: SpawnFn = () => {
  throw new Error("EPERM: operation not permitted, uv_spawn 'powershell.exe'");
};

type Step = { lines?: string[]; result?: Partial<SpawnResult> };

const fakeSpawn = (steps: Step[]) => {
  const calls: Array<{ file: string; args: string[]; options: SpawnOptions }> = [];
  const spawn: SpawnFn = (file, args, options) => {
    calls.push({ file, args, options });
    const step = steps[calls.length - 1] ?? {};
    return {
      done: Promise.resolve().then(() => {
        for (const line of step.lines ?? []) options.onData(line);
        return { code: 0, timedOut: false, cancelled: false, spawnError: null, ...step.result };
      }),
      kill: () => {},
    };
  };
  return { spawn, calls };
};

const depsOf = (spawn: SpawnFn, overrides: Partial<InstallDeps> = {}): InstallDeps & { reports: InstallProgress[] } => {
  const reports: InstallProgress[] = [];
  return {
    os: 'windows',
    serverUrl: 'https://www.xuangene.com',
    isCancelled: () => false,
    onChild: () => {},
    resolveBinary: () => 'C:\\xuangene\\bin\\xuangene.exe',
    verifyBinary: async () => true,
    daemonRunning: async () => true,
    startDaemon: async () => true,
    enableAutostart: async () => true,
    report: (progress) => { reports.push(progress); },
    spawnLines: spawn,
    ...overrides,
    reports,
  };
};

const phasesOf = (reports: InstallProgress[]): JobPhaseView[] => (
  reports.map((report) => report.phase).filter((phase): phase is JobPhaseView => phase !== undefined)
);

const SETUP_OK = [
  'Configured for Xuangene Cloud (https://app.xuangene.com).\n',
  'Opening browser to authenticate...\n',
  "If the browser didn't open, visit:\n  https://app.xuangene.com/login?cli_callback=http%3A%2F%2Flocalhost%3A51234%2Fcallback&cli_state=abc\n",
  'Waiting for authentication...\n',
  'Authenticated as 崔强 (cq@example.com)\nToken saved to config.\n',
  'Starting daemon...\n',
  'Daemon started (pid 42, version v1.1.11)\n',
  'Setup complete! Your machine is now connected to Xuangene.\n',
];

describe('installScriptUrl', () => {
  test('按平台拼脚本地址，尾斜杠不叠双斜杠', () => {
    expect(installScriptUrl('https://www.xuangene.com', 'windows')).toBe('https://www.xuangene.com/api/kf/cli/install.ps1');
    expect(installScriptUrl('http://192.168.3.14:8080/', 'macos')).toBe('http://192.168.3.14:8080/api/kf/cli/install.sh');
    expect(installScriptUrl('http://192.168.3.14:8080///', 'linux')).toBe('http://192.168.3.14:8080/api/kf/cli/install.sh');
  });

  test('环境变量决定脚本来源，空值回落正式环境', () => {
    expect(serverUrlFrom({})).toBe('https://www.xuangene.com');
    expect(serverUrlFrom({ XUANGENE_SERVER_URL: '  ' })).toBe('https://www.xuangene.com');
    expect(serverUrlFrom({ XUANGENE_SERVER_URL: ' http://192.168.3.14:8080/ ' })).toBe('http://192.168.3.14:8080');
  });
});

describe('installScriptCommand', () => {
  test('Windows 走 powershell，argv 不拼 shell，prelude 先设 UTF-8', () => {
    const command = installScriptCommand('https://www.xuangene.com/api/kf/cli/install.ps1', 'windows');
    expect(command.file).toBe('powershell.exe');
    expect(command.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    const script = command.args[3] ?? '';
    expect(script).toContain('[Console]::OutputEncoding=[Text.Encoding]::UTF8');
    expect(script).toContain('$ProgressPreference=');
    expect(script).toContain("irm 'https://www.xuangene.com/api/kf/cli/install.ps1'");
    expect(script).toContain('| iex');
  });

  test('mac/linux 走 bash -c，curl 失败要硬退出', () => {
    const command = installScriptCommand('http://192.168.3.14:8080/api/kf/cli/install.sh', 'linux');
    expect(command.file).toBe('bash');
    expect(command.args[0]).toBe('-c');
    expect(command.args[1]).toBe("curl -fsSL 'http://192.168.3.14:8080/api/kf/cli/install.sh' | bash");
  });
});

describe('scriptMarker', () => {
  test('取最后一条可读行，跳过空行和分隔线', () => {
    expect(scriptMarker('==> Downloading a.zip\n\n==> Extracting archive ...\n')).toBe('==> Extracting archive ...');
    expect(scriptMarker('✓ Checksum verified.\n---------\n\n')).toBe('✓ Checksum verified.');
  });

  test('去掉 ANSI 颜色，超长截断，空 buffer 返回 null', () => {
    expect(scriptMarker('\u001b[32m✓ Xuangene CLI installed to C:\\x\u001b[0m')).toBe('✓ Xuangene CLI installed to C:\\x');
    expect(scriptMarker('')).toBe(null);
    expect(scriptMarker('\n \n')).toBe(null);
    expect((scriptMarker('x'.repeat(500)) ?? '').length).toBe(160);
  });
});

describe('tailLines', () => {
  test('只留最后 N 行，丢掉尾部空行', () => {
    const buffer = Array.from({ length: 20 }, (_, index) => `line-${index}`).join('\n');
    expect(tailLines(buffer, 12)).toHaveLength(12);
    expect(tailLines(buffer, 12)[0]).toBe('line-8');
    expect(tailLines('a\n\n', 12)).toEqual(['a']);
  });
});

describe('setupFacts', () => {
  test('登录 URL 取 "If the browser didn\'t open" 之后的那个，工作区阶段覆盖', () => {
    const login = setupFacts(SETUP_OK.join(''));
    expect(login.loginUrl).toBe('https://app.xuangene.com/login?cli_callback=http%3A%2F%2Flocalhost%3A51234%2Fcallback&cli_state=abc');
    expect(login.account).toBe('崔强 (cq@example.com)');
    expect(login.daemon).toBe(true);

    const workspace = setupFacts([
      'Opening browser to authenticate...\n',
      "If the browser didn't open, visit:\n  https://app.xuangene.com/login?cli_callback=x\n",
      'Authenticated as A (a@b)\n',
      'No workspaces found. Opening workspace creation in your browser...\n',
      "If the browser didn't open, visit:\n  https://app.xuangene.com/workspaces/new\n",
    ].join(''));
    expect(workspace.workspace).toBe(true);
    expect(workspace.loginUrl).toBe('https://app.xuangene.com/workspaces/new');
  });

  test('没有登录标志时 account 为空；"Aborted." 不产生任何成功事实', () => {
    const aborted = setupFacts('Configured for Xuangene Cloud.\nAborted.\n');
    expect(aborted.account).toBe(null);
    expect(aborted.loginUrl).toBe(null);
  });
});

describe('runInstallScript（/install 只跑脚本）', () => {
  test('只执行安装脚本并校验二进制，不触发 setup/daemon/自启', async () => {
    const { spawn, calls } = fakeSpawn([
      { lines: ['✓ Xuangene CLI installed to C:\\xuangene\\bin\\xuangene.exe\n'] },
    ]);
    const deps = depsOf(spawn, {
      startDaemon: async () => { throw new Error('must not start daemon'); },
      enableAutostart: async () => { throw new Error('must not set autostart'); },
    });
    expect(await runInstallScript(deps)).toBe('C:\\xuangene\\bin\\xuangene.exe');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(phasesOf(deps.reports)).toEqual(['script']);
    expect(deps.reports.some((report) => report.marker === '✓ Xuangene CLI installed to C:\\xuangene\\bin\\xuangene.exe')).toBe(true);
  });
});

describe('runInstall', () => {
  test('正常三步：脚本 → 登录 → 守护进程 → 完成，URL/账号/末行都带出来', async () => {
    const { spawn, calls } = fakeSpawn([
      { lines: ['==> Downloading xuangene-cli-1.1.11-windows-amd64.zip ...\n', '✓ Xuangene CLI installed to C:\\xuangene\\bin\\xuangene.exe\n'] },
      { lines: SETUP_OK },
    ]);
    const deps = depsOf(spawn);
    const autostart: string[] = [];
    await runInstall({ ...deps, enableAutostart: async (binary) => { autostart.push(binary); return true; } });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[1]?.file).toBe('C:\\xuangene\\bin\\xuangene.exe');
    expect(calls[1]?.args).toEqual(['setup']);
    expect(calls[1]?.options.stdin).toBe('y\n');

    const phases = phasesOf(deps.reports);
    expect(phases[0]).toBe('script');
    expect(phases).toContain('login');
    expect(phases).toContain('daemon');
    expect(phases.at(-1)).toBe('done');
    expect(deps.reports.some((report) => report.marker === '✓ Xuangene CLI installed to C:\\xuangene\\bin\\xuangene.exe')).toBe(true);
    expect(deps.reports.find((report) => report.account)?.account).toBe('崔强 (cq@example.com)');
    expect(deps.reports.find((report) => report.loginUrl)?.loginUrl).toContain('/login?cli_callback=');
    expect(deps.reports.filter((report) => report.tail).at(-1)?.tail.at(-1)).toContain('Setup complete');
    expect(autostart).toEqual(['C:\\xuangene\\bin\\xuangene.exe']);
  });

  test('无工作区：单独一个 workspace 阶段，第二个 URL 覆盖登录链接', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ Xuangene CLI installed to C:\\x.exe\n'] },
      {
        lines: [
          'Opening browser to authenticate...\n',
          "If the browser didn't open, visit:\n  https://app.xuangene.com/login?cli_callback=x\n",
          'Authenticated as A (a@b)\n',
          'No workspaces found. Opening workspace creation in your browser...\n',
          "If the browser didn't open, visit:\n  https://app.xuangene.com/workspaces/new\n",
          'Starting daemon...\n',
        ],
      },
    ]);
    const deps = depsOf(spawn);
    await runInstall(deps);

    const phases = phasesOf(deps.reports);
    expect(phases.indexOf('login')).toBeLessThan(phases.indexOf('workspace'));
    expect(phases.indexOf('workspace')).toBeLessThan(phases.indexOf('daemon'));
    expect(deps.reports.filter((report) => report.loginUrl).at(-1)?.loginUrl).toBe('https://app.xuangene.com/workspaces/new');
  });

  test('脚本非 0 退出 → installer-script-failed，detail 用最后一行为', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['==> Downloading x.zip ...\n', 'Failed to download: 403 Forbidden\n'], result: { code: 1 } },
    ]);
    const deps = depsOf(spawn);
    let thrown: InstallError | null = null;
    try { await runInstall(deps); } catch (error) {
      // SAFETY: runInstall only throws InstallError.
      thrown = error as InstallError;
    }
    expect(thrown?.code).toBe('installer-script-failed');
    expect(thrown?.message).toBe('Failed to download: 403 Forbidden');
  });

  test('脚本 15 分钟没结束 → 超时失败，不再跑 setup', async () => {
    const { spawn, calls } = fakeSpawn([{ result: { code: null, timedOut: true } }]);
    const deps = depsOf(spawn);
    expect(await codeOf(() => runInstall(deps))).toBe('installer-script-failed');
    expect(calls).toHaveLength(1);
    expect(phasesOf(deps.reports)).not.toContain('setup');
  });

  test('脚本成功但找不到二进制 → binary-not-runnable', async () => {
    const { spawn } = fakeSpawn([{ lines: ['✓ installed\n'] }]);
    expect(await codeOf(() => runInstall(depsOf(spawn, { resolveBinary: () => null })))).toBe('binary-not-runnable');
  });

  test('脚本成功但二进制跑不起来（version 不认）→ binary-not-runnable', async () => {
    const { spawn } = fakeSpawn([{ lines: ['✓ installed\n'] }]);
    expect(await codeOf(() => runInstall(depsOf(spawn, { verifyBinary: async () => false })))).toBe('binary-not-runnable');
  });

  test('setup 退出 0 但只打了 Aborted. → setup-failed，不碰 daemon', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      { lines: ['Configured for Xuangene Cloud.\n', 'Aborted.\n'] },
    ]);
    let autostart = false;
    const deps = depsOf(spawn, { enableAutostart: async () => { autostart = true; return true; } });
    expect(await codeOf(() => runInstall(deps))).toBe('setup-failed');
    expect(autostart).toBe(false);
    expect(phasesOf(deps.reports)).not.toContain('daemon');
  });

  test('setup 超时 → login-timeout，登录链接保留在快照里', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      { lines: ['Opening browser to authenticate...\n', "If the browser didn't open, visit:\n  https://app/login?cli_callback=x\n"], result: { code: null, timedOut: true } },
    ]);
    const deps = depsOf(spawn);
    expect(await codeOf(() => runInstall(deps))).toBe('login-timeout');
    expect(deps.reports.filter((report) => report.loginUrl).at(-1)?.loginUrl).toBe('https://app/login?cli_callback=x');
  });

  test('登录成功但 daemon 起不来 → daemon-not-running，不设自启', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      { lines: SETUP_OK },
    ]);
    let autostart = false;
    const deps = depsOf(spawn, {
      daemonRunning: async () => false,
      startDaemon: async () => false,
      enableAutostart: async () => { autostart = true; return true; },
    });
    expect(await codeOf(() => runInstall(deps))).toBe('daemon-not-running');
    expect(autostart).toBe(false);
  });

  test('daemon 自己没起来时补一次 start，起来了就算成功', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      { lines: SETUP_OK },
    ]);
    let started = 0;
    const deps = depsOf(spawn, {
      daemonRunning: async () => false,
      startDaemon: async () => { started += 1; return true; },
    });
    await runInstall(deps);
    expect(started).toBe(1);
    expect(phasesOf(deps.reports).at(-1)).toBe('done');
  });

  test('自启开关失败只记 note，作业仍然成功', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      { lines: SETUP_OK },
    ]);
    const deps = depsOf(spawn, { enableAutostart: async () => { throw new Error('denied'); } });
    await runInstall(deps);
    expect(deps.reports.some((report) => report.note === 'autostart-failed')).toBe(true);
    expect(phasesOf(deps.reports).at(-1)).toBe('done');
  });

  test('登录事实只进不退：登录后灌满 16KB 输出，仍走到 daemon 和 done', async () => {
    const noise = `${'x'.repeat(17_000)}\n`;
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      {
        lines: [
          'Opening browser to authenticate...\n',
          "If the browser didn't open, visit:\n  https://app/login?cli_callback=x\n",
          'Authenticated as A (a@b)\n',
          noise,
          'Starting daemon...\n',
          'Setup complete!\n',
        ],
      },
    ]);
    const deps = depsOf(spawn);
    await runInstall(deps);

    const phases = phasesOf(deps.reports);
    expect(phases).toContain('login');
    expect(phases.indexOf('login')).toBeLessThan(phases.indexOf('daemon'));
    // 登录之后阶段不倒退：截断后的 buffer 不该让 phase 回到 setup
    expect(phases.slice(phases.indexOf('login'))).not.toContain('setup');
    expect(phases.at(-1)).toBe('done');
  });

  test('daemon 有活跃任务：setup 非 0 退出但作业 done，记 note=daemon-busy', async () => {
    const { spawn } = fakeSpawn([
      { lines: ['✓ installed\n'] },
      {
        lines: [
          'Opening browser to authenticate...\n',
          "If the browser didn't open, visit:\n  https://app/login?cli_callback=x\n",
          'Authenticated as A (a@b)\n',
          "daemon has 2 active tasks; setup saved the new configuration but left the running daemon unchanged to avoid cancelling work.\n",
        ],
        result: { code: 1 },
      },
    ]);
    const deps = depsOf(spawn);
    await runInstall(deps);

    expect(deps.reports.some((report) => report.note === 'daemon-busy')).toBe(true);
    expect(phasesOf(deps.reports).at(-1)).toBe('done');
  });

  test('spawn 同步抛错 → installer-script-failed，message 留原文', async () => {
    const thrown = await errorOf(() => runInstall(depsOf(throwingSpawn)));
    expect(thrown?.code).toBe('installer-script-failed');
    expect(thrown?.message).toContain('EPERM');
  });
  test('用户取消 → cancelled，不再进入下一阶段', async () => {    const { spawn } = fakeSpawn([
      { lines: ['==> Downloading ...\n'], result: { code: null, cancelled: true } },
    ]);
    const deps = depsOf(spawn);
    expect(await codeOf(() => runInstall(deps))).toBe('cancelled');
    expect(phasesOf(deps.reports)).not.toContain('setup');
  });
});

describe('runSetup（POST /setup：跳过脚本）', () => {
  test('带 handoffCode：参数加 --unihub-handoff，code 只进本次 env 不进 argv', async () => {
    const code = 'h'.repeat(43);
    const { spawn, calls } = fakeSpawn([{ lines: [
      'Authenticated as A (a@b)\n',
      `debug echo ${code}\n`,
      'Starting daemon...\n',
      'Setup complete!\n',
    ] }]);
    const deps = depsOf(spawn);
    await runSetup(deps, 'C:\\xuangene\\bin\\xuangene.exe', { handoffCode: code });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.args).toEqual(['setup', '--unihub-handoff']);
    expect(call?.options.stdin).toBeUndefined();
    expect(call?.options.env?.XUANGENE_UNIHUB_HANDOFF).toBe(code);
    expect(call?.options.env?.XUANGENE_SERVER_URL).toBeUndefined();
    expect(call?.options.env?.XUANGENE_APP_URL).toBeUndefined();
    expect(call?.args.join(' ')).not.toContain(code);
    const serialized = JSON.stringify(deps.reports);
    expect(serialized).not.toContain(code);
    expect(serialized).toContain('***');
  });

  test('失败输出含 handoffCode 时错误文本脱敏，结果不含 code', async () => {
    const code = 'h'.repeat(43);
    const { spawn } = fakeSpawn([{
      lines: [`exchange failed for ${code}\n`],
      result: { code: 1 },
    }]);
    const thrown = await errorOf(() => runSetup(depsOf(spawn), 'C:\\xuangene\\bin\\xuangene.exe', { handoffCode: code }));
    expect(thrown?.code).toBe('setup-failed');
    expect(thrown?.message).not.toContain(code);
    expect(thrown?.message).toContain('***');
  });

  test('直接从 setup 阶段开始，不跑安装脚本', async () => {
    const { spawn, calls } = fakeSpawn([{ lines: SETUP_OK }]);
    const deps = depsOf(spawn);
    await runSetup(deps, 'C:\\xuangene\\bin\\xuangene.exe');

    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('C:\\xuangene\\bin\\xuangene.exe');
    expect(calls[0]?.args).toEqual(['setup']);
    expect(phasesOf(deps.reports)[0]).toBe('setup');
    expect(phasesOf(deps.reports).at(-1)).toBe('done');
  });

  test('setup 的 spawn 同步抛错 → setup-failed，message 留原文', async () => {
    const thrown = await errorOf(() => runSetup(depsOf(throwingSpawn), 'C:\\xuangene\\bin\\xuangene.exe'));
    expect(thrown?.code).toBe('setup-failed');
    expect(thrown?.message).toContain('EPERM');
  });
});

// The real spawn is exercised once, so the line reader is not just a type.
describe('spawnLines', () => {
  test('合并 stdout/stderr，超时返回 timedOut 并杀掉子进程', async () => {
    const node = process.execPath;
    if (process.platform === 'win32') {
      const output: string[] = [];
      const result = await spawnLines(node, ['-e', 'console.log("out"); console.error("err")'], {
        timeoutMs: 10_000, killTree: false, onData: (text) => output.push(text),
      }).done;
      expect(result.code).toBe(0);
      expect(result.timedOut).toBe(false);
      expect(output.join('')).toContain('out');
      expect(output.join('')).toContain('err');
    }
  }, 20_000);

  test('超时的子进程被终止，结果标 timedOut', async () => {
    const node = process.execPath;
    const result = await spawnLines(node, ['-e', 'setTimeout(() => {}, 60_000)'], {
      timeoutMs: 300, killTree: true, onData: () => {},
    }).done;
    expect(result.timedOut).toBe(true);
  }, 20_000);

  // setup answers the overwrite prompt through this pipe; an EPIPE or a closed
  // stdin would silently turn a real install into "Aborted.".
  test('stdin 写进去后立刻 end，子进程能读到 y', async () => {
    const node = process.execPath;
    const output: string[] = [];
    const result = await spawnLines(
      node,
      ['-e', 'process.stdin.on("data", (chunk) => console.log("got:" + chunk.toString().trim()))'],
      { stdin: 'y\n', timeoutMs: 10_000, killTree: false, onData: (text) => output.push(text) },
    ).done;
    expect(result.code).toBe(0);
    expect(output.join('')).toContain('got:y');
  }, 20_000);
});

// The install button's probe reads headers and gives the panel a reason.
describe('probeInstallScript', () => {
  test('200 视为可用', async () => {
    const result = await probeInstallScript('https://x/api/kf/cli/install.ps1', {
      fetchImpl: async () => new Response('script', { status: 200 }),
    });
    expect(result).toEqual({ ok: true, reason: null });
  });

  test('非 2xx 把 HTTP 状态作为 reason', async () => {
    const result = await probeInstallScript('https://x/api/kf/cli/install.ps1', {
      fetchImpl: async () => new Response('nope', { status: 500 }),
    });
    expect(result).toEqual({ ok: false, reason: 'HTTP 500' });
  });

  test('网络错误带 message 作为 reason，不抛给 /status', async () => {
    const result = await probeInstallScript('https://x/api/kf/cli/install.ps1', {
      fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND'); },
    });
    expect(result).toEqual({ ok: false, reason: 'getaddrinfo ENOTFOUND' });
  });
});
