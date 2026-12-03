import { describe, expect, test } from 'bun:test';

import type { RunResult } from './cli.ts';
import { interpretRun, maxCharsFrom, statDirectory, taskBindArgs, taskClaimArgs, taskListArgs, taskShowArgs } from './tasks.ts';
import type { JsonRow } from '../shared/json.ts';

const run = (overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...overrides,
});

const conflictBody = (taskStatus: string): string => {
  const body: JsonRow = { error: '就这一步没做成', code: 'conflict', taskStatus };
  return JSON.stringify(body);
};

describe('interpretRun', () => {
  test('stdout 能 parse 就是成功，原样透传', () => {
    expect(interpretRun(run({ stdout: '{"daemon":{"id":"d_1"},"pending":[]}' })))
      .toEqual({ ok: true, payload: { daemon: { id: 'd_1' }, pending: [] } });
  });

  test('exit 0 但 stdout 为空：当失败（坏输出，不是旧版）', () => {
    expect(interpretRun(run({ code: 0, stdout: '  ' })))
      .toEqual({ ok: false, code: 'bad-output', message: 'task command returned no JSON' });
  });

  test('stderr 不是 JSON：判 CLI 太旧', () => {
    expect(interpretRun(run({ code: 1, stderr: 'Error: unknown command "task" for "xuangene"\n' })))
      .toEqual({ ok: false, code: 'cli-too-old', message: 'task commands are unavailable' });
  });

  test('exit 4 就是 daemon 未就绪，即使 stderr 不可读', () => {
    expect(interpretRun(run({ code: 4, stderr: 'dial tcp: refused\n' })))
      .toEqual({ ok: false, code: 'daemon-unavailable', message: 'daemon is not ready' });
  });

  test('exit 4 时 JSON 里的说明优先于默认文案', () => {
    const stderr = JSON.stringify({ error: '本机 daemon 还没启动', code: 'daemon-unavailable' });
    expect(interpretRun(run({ code: 4, stderr })))
      .toEqual({ ok: false, code: 'daemon-unavailable', message: '本机 daemon 还没启动' });
  });

  test('exit 6 就是任务不在本机，哪怕 stderr 读不出来', () => {
    expect(interpretRun(run({ code: 6, stderr: '' })))
      .toEqual({ ok: false, code: 'not-found', message: 'task not found' });
    const stderr = JSON.stringify({ error: '任务不存在', code: 'not-found' });
    expect(interpretRun(run({ code: 6, stderr })))
      .toEqual({ ok: false, code: 'not-found', message: '任务不存在' });
  });

  test('其它 code 原样透传，只带 error 文案', () => {
    const stderr = JSON.stringify({ error: '任务不存在', code: 'server' });
    expect(interpretRun(run({ code: 5, stderr })))
      .toEqual({ ok: false, code: 'server', message: '任务不存在' });
  });

  test('conflict 带 taskStatus，不带 holder（409 的 holder 一定是本机）', () => {
    const reply = interpretRun(run({
      code: 3,
      stderr: JSON.stringify({
        error: '就这一步没做成',
        code: 'conflict',
        taskStatus: 'claimed',
        holder: { daemonId: 'd_1', daemonName: '本机', sessionId: 'ses_9' },
      }),
    }));
    expect(reply).toEqual({
      ok: false,
      code: 'conflict',
      message: '就这一步没做成',
      conflict: { taskStatus: 'claimed' },
    });
  });

  test('conflict 的五个 taskStatus 都原样带出', () => {
    for (const status of ['pending', 'claimed', 'running', 'completed', 'stopped']) {
      const reply = interpretRun(run({ code: 3, stderr: conflictBody(status) }));
      expect(reply.ok).toBe(false);
      if (reply.ok) throw new Error('expected failure');
      expect(reply.code).toBe('conflict');
      expect(reply.conflict?.taskStatus).toBe(status);
    }
  });

  test('非 conflict 的失败不带 conflict 键', () => {
    const reply = interpretRun(run({ code: 2, stderr: JSON.stringify({ error: '用法错误', code: 'usage' }) }));
    expect(reply).toEqual({ ok: false, code: 'usage', message: '用法错误' });
  });

  test('超时单独一个 code，不冒充业务错误', () => {
    expect(interpretRun(run({ code: -1, stdout: '', timedOut: true })))
      .toEqual({ ok: false, code: 'cli-timeout', message: 'task command timed out' });
  });
});

describe('task argv', () => {
  test('maxChars 原样透传，只有读不成数字才回落', () => {
    expect(maxCharsFrom(null)).toBe(2000);
    expect(maxCharsFrom('500000')).toBe(500000);
    expect(maxCharsFrom('0')).toBe(0);
    // 负数留给 CLI 判用法错误，我们不抢着改。
    expect(maxCharsFrom('-1')).toBe(-1);
    expect(maxCharsFrom('abc')).toBe(2000);
  });

  test('list / show / claim', () => {
    expect(taskListArgs()).toEqual(['task', 'list']);
    expect(taskShowArgs('tsk_01', 0)).toEqual(['task', 'show', 'tsk_01', '--max-chars', '0']);
    expect(taskClaimArgs('tsk_01')).toEqual(['task', 'claim', 'tsk_01']);
  });

  test('bind：目录、送达标记、换绑', () => {
    expect(taskBindArgs({
      taskId: 'tsk_01', session: 'ses_9', directory: ' D:\\work\\order center ', promptDispatched: true,
    })).toEqual([
      'task', 'bind', 'tsk_01', '--session', 'ses_9',
      '--dir', 'D:\\work\\order center', '--prompt-dispatched=true',
    ]);
    expect(taskBindArgs({
      taskId: 'tsk_01', session: 'ses_9', directory: 'D:\\x', promptDispatched: false, rebind: true,
    })).toEqual([
      'task', 'bind', 'tsk_01', '--session', 'ses_9',
      '--dir', 'D:\\x', '--prompt-dispatched=false', '--rebind',
    ]);
  });

  test('释放只有一种形状：--session= 一个参数，不带 dir', () => {
    expect(taskBindArgs({ taskId: 'tsk_01', session: '', directory: 'D:\\x', promptDispatched: true }))
      .toEqual(['task', 'bind', 'tsk_01', '--session=']);
  });

  test('带会话却没有目录：本地就拒，不猜一个目录', () => {
    expect(taskBindArgs({ taskId: 'tsk_01', session: 'ses_9', directory: '  ' })).toBeNull();
    expect(taskBindArgs({ taskId: 'tsk_01', session: 'ses_9' })).toBeNull();
  });
});

describe('statDirectory', () => {
  const answer = (value: { isDirectory: () => boolean; isFile: () => boolean }) => async () => value;
  const refuse = (code: string) => async () => { throw Object.assign(new Error(code), { code }); };

  test('只把目录当可用，文件与其它都不可用', async () => {
    expect(await statDirectory('D:\\ok', answer({ isDirectory: () => true, isFile: () => false }))).toBe('directory');
    expect(await statDirectory('D:\\f', answer({ isDirectory: () => false, isFile: () => true }))).toBe('file');
    expect(await statDirectory('D:\\o', answer({ isDirectory: () => false, isFile: () => false }))).toBe('other');
  });

  test('不存在是 missing，其它错误是 unknown', async () => {
    expect(await statDirectory('D:\\x', refuse('ENOENT'))).toBe('missing');
    expect(await statDirectory('D:\\x', refuse('ENOTDIR'))).toBe('missing');
    expect(await statDirectory('D:\\x', refuse('EACCES'))).toBe('unknown');
  });
});
