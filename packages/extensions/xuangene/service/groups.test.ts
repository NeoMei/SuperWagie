import { describe, expect, test } from 'bun:test';

import type { RunResult } from './cli.ts';
import type { TaskReply } from './tasks.ts';
import {
  groupBindArgs, groupBindingsArgs, groupDeliveriesArgs, groupDeliveryAckArgs, groupInviteArgs, groupInvitesArgs,
  interpretGroupBindings, interpretGroupInviteDetail, interpretGroupInvites, interpretGroupRun,
} from './groups.ts';
import type { JsonRow } from '../shared/json.ts';

const run = (overrides: Partial<RunResult> = {}): RunResult => ({
  code: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...overrides,
});

const okReply = (payload: JsonRow): TaskReply => ({ ok: true, payload });
const failureReply = (code: string, message = code): TaskReply => ({ ok: false, code, message });

describe('group CLI argv', () => {
  test('invites / invite / bindings / deliveries carry --output json and workspace id', () => {
    expect(groupInvitesArgs('ws-1')).toEqual(['group', 'invites', '--output', 'json', '--workspace-id', 'ws-1']);
    expect(groupInviteArgs('m-1', 'ws-1')).toEqual(['group', 'invite', 'm-1', '--output', 'json', '--workspace-id', 'ws-1']);
    expect(groupBindingsArgs('ws-1')).toEqual(['group', 'bindings', '--output', 'json', '--workspace-id', 'ws-1']);
    expect(groupDeliveriesArgs('ws-1')).toEqual(['group', 'deliveries', '--output', 'json', '--workspace-id', 'ws-1']);
  });

  test('bind follows task bind: --dir, --prompt-dispatched=, optional --rebind, no --output json', () => {
    expect(groupBindArgs({
      memberId: 'm-1',
      sessionId: 'ses_1',
      directory: 'D:/repo',
      promptDispatched: true,
      workspaceId: 'ws-1',
    })).toEqual([
      'group', 'bind', 'm-1',
      '--session', 'ses_1',
      '--dir', 'D:/repo',
      '--prompt-dispatched=true',
      '--workspace-id', 'ws-1',
    ]);
    expect(groupBindArgs({
      memberId: 'm-1',
      sessionId: 'ses_1',
      directory: 'D:/repo',
      promptDispatched: false,
      rebind: true,
      workspaceId: 'ws-1',
    })).toEqual([
      'group', 'bind', 'm-1',
      '--session', 'ses_1',
      '--dir', 'D:/repo',
      '--prompt-dispatched=false',
      '--rebind',
      '--workspace-id', 'ws-1',
    ]);
  });

  test('bind rejects missing memberId / sessionId / directory / workspaceId', () => {
    const base = {
      memberId: 'm-1',
      sessionId: 'ses_1',
      directory: 'D:/repo',
      promptDispatched: true,
      workspaceId: 'ws-1',
    };
    expect(groupBindArgs({ ...base, memberId: '  ' })).toBeNull();
    expect(groupBindArgs({ ...base, sessionId: '' })).toBeNull();
    expect(groupBindArgs({ ...base, directory: '   ' })).toBeNull();
    expect(groupBindArgs({ ...base, workspaceId: '' })).toBeNull();
  });

  test('delivery-ack follows task delivery-ack and includes --output json', () => {
    expect(groupDeliveryAckArgs({
      messageId: 'msg-1',
      workspaceId: 'ws-1',
      leaseToken: 'lease-1',
      status: 'delivered',
    })).toEqual([
      'group', 'delivery-ack', 'msg-1',
      '--workspace-id', 'ws-1',
      '--lease-token', 'lease-1',
      '--status', 'delivered',
      '--output', 'json',
    ]);
    expect(groupDeliveryAckArgs({
      messageId: 'msg-1',
      workspaceId: 'ws-1',
      leaseToken: 'lease-1',
      status: 'failed',
      retryable: true,
      code: 'NOT_FOUND',
    })).toEqual([
      'group', 'delivery-ack', 'msg-1',
      '--workspace-id', 'ws-1',
      '--lease-token', 'lease-1',
      '--status', 'failed',
      '--retryable=true',
      '--code', 'NOT_FOUND',
      '--output', 'json',
    ]);
    expect(groupDeliveryAckArgs({
      messageId: 'msg-1',
      workspaceId: 'ws-1',
      leaseToken: 'lease-1',
      status: 'failed',
      retryable: true,
      error: 'network reset',
    })).toEqual([
      'group', 'delivery-ack', 'msg-1',
      '--workspace-id', 'ws-1',
      '--lease-token', 'lease-1',
      '--status', 'failed',
      '--retryable=true',
      '--error', 'network reset',
      '--output', 'json',
    ]);
  });

  test('delivery-ack validation mirrors task ack rules', () => {
    const base = { messageId: 'msg-1', workspaceId: 'ws-1', leaseToken: 'lease-1' };
    expect(groupDeliveryAckArgs({ ...base, status: 'delivered', retryable: false })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'delivered', code: 'NOT_FOUND' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'delivered', error: 'x' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'failed' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'failed', retryable: false })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'failed', retryable: true })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'failed', retryable: true, code: 'bad code' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, messageId: '' , status: 'delivered' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, workspaceId: ' ', status: 'delivered' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, leaseToken: '', status: 'delivered' })).toBeNull();
    expect(groupDeliveryAckArgs({ ...base, status: 'failed', retryable: false, code: 'NOT_OWNED' })).not.toBeNull();
    // SAFETY: deliberate invalid status to exercise runtime validation.
    expect(groupDeliveryAckArgs({ ...base, status: 'unknown' as never })).toBeNull();
  });
});

describe('interpretGroupRun', () => {
  test('cobra unknown command is the only too-old signal', () => {
    expect(interpretGroupRun(run({
      code: 1,
      stderr: 'Error: unknown command "group" for "xuangene"\nRun \'xuangene --help\' for usage.\n',
    }))).toEqual({ kind: 'too-old' });
  });

  test('network/proxy prose is a failure, not too-old', () => {
    const result = interpretGroupRun(run({ code: 1, stderr: 'dial tcp 10.0.0.1:443: connect: connection reset' }));
    expect(result.kind).toBe('failed');
    if (result.kind === 'failed') expect(result.reply.code).toBe('cli-too-old');
  });

  test('structured CLI failures and timeouts stay failures with their codes', () => {
    const daemon = JSON.stringify({ error: 'daemon 还没启动', code: 'daemon-unavailable' });
    expect(interpretGroupRun(run({ code: 4, stderr: daemon })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'daemon-unavailable', message: 'daemon 还没启动' } });
    expect(interpretGroupRun(run({ code: 6, stderr: '' })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'not-found', message: 'task not found' } });
    expect(interpretGroupRun(run({ code: 5, stderr: JSON.stringify({ error: '平台 500', code: 'server' }) })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'server', message: '平台 500' } });
    expect(interpretGroupRun(run({ timedOut: true })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'cli-timeout', message: 'task command timed out' } });
  });

  test('parseable stdout is ok, empty stdout at exit 0 is bad-output', () => {
    expect(interpretGroupRun(run({ stdout: '{"invites":[]}' })))
      .toEqual({ kind: 'ok', payload: { invites: [] } });
    expect(interpretGroupRun(run({ code: 0, stdout: '  ' })))
      .toEqual({ kind: 'failed', reply: { ok: false, code: 'bad-output', message: 'task command returned no JSON' } });
  });
});

describe('interpretGroupInvites', () => {
  test('normalizes rows, drops rows missing required fields, defaults optional fields', () => {
    const result = interpretGroupInvites(okReply({
      invites: [
        {
          memberId: 'm-1', memberName: '开发工程师', duty: '写代码', groupId: 'g-1', groupName: '星河项目',
          rulesVersion: 2, desktopAgentId: 'd-1', deviceName: '我的电脑',
        },
        { memberId: 'm-2', memberName: '只有名字' },
        { memberId: 'm-3', memberName: '   ', groupId: 'g-1', groupName: '星河项目' },
        { memberName: '缺 id', groupId: 'g-1', groupName: '星河项目' },
        { memberId: 'm-4', memberName: '测试', groupId: 'g-2', groupName: '星河项目', rulesVersion: '2' },
        'not-a-row',
      ],
    }));
    expect(result).toEqual({
      kind: 'ok',
      invites: [
        {
          memberId: 'm-1', memberName: '开发工程师', duty: '写代码', groupId: 'g-1', groupName: '星河项目',
          rulesVersion: 2, desktopAgentId: 'd-1', deviceName: '我的电脑',
        },
        {
          memberId: 'm-4', memberName: '测试', duty: '', groupId: 'g-2', groupName: '星河项目',
          rulesVersion: null, desktopAgentId: '', deviceName: '',
        },
      ],
    });
  });

  test('malformed payload is bad-output; CLI failure code is forwarded', () => {
    expect(interpretGroupInvites(okReply({}))).toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInvites(okReply({ invites: 'nope' }))).toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInvites(failureReply('daemon-unavailable', 'daemon down')))
      .toEqual({ kind: 'failed', code: 'daemon-unavailable' });
    expect(interpretGroupInvites(failureReply('not-found', 'missing')))
      .toEqual({ kind: 'failed', code: 'not-found' });
  });
});

describe('interpretGroupInviteDetail', () => {
  const detailRow = {
    memberId: 'm-1', memberName: '开发工程师', duty: '写代码', groupId: 'g-1', groupName: '星河项目',
    rulesVersion: 2, desktopAgentId: 'd-1', deviceName: '我的电脑', workspaceId: 'ws-1',
    sessionTitle: '[星河项目]开发工程师', firstPrompt: '请先执行 xuangene group rules ...',
  };

  test('parses invite detail with workspaceId, sessionTitle and firstPrompt', () => {
    expect(interpretGroupInviteDetail(okReply(detailRow))).toEqual({
      kind: 'ok',
      detail: {
        memberId: 'm-1', memberName: '开发工程师', duty: '写代码', groupId: 'g-1', groupName: '星河项目',
        rulesVersion: 2, desktopAgentId: 'd-1', deviceName: '我的电脑', workspaceId: 'ws-1',
        sessionTitle: '[星河项目]开发工程师', firstPrompt: '请先执行 xuangene group rules ...',
      },
    });
  });

  test('empty firstPrompt / sessionTitle / workspaceId is bad-output', () => {
    expect(interpretGroupInviteDetail(okReply({ ...detailRow, firstPrompt: '' })))
      .toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInviteDetail(okReply({ ...detailRow, firstPrompt: '   ' })))
      .toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInviteDetail(okReply({ ...detailRow, sessionTitle: '' })))
      .toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInviteDetail(okReply({ ...detailRow, workspaceId: '' })))
      .toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInviteDetail(okReply({ ...detailRow, memberId: '' })))
      .toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupInviteDetail(okReply({})))
      .toEqual({ kind: 'failed', code: 'bad-output' });
  });

  test('CLI failure code is forwarded', () => {
    expect(interpretGroupInviteDetail(failureReply('not-found', 'gone')))
      .toEqual({ kind: 'failed', code: 'not-found' });
    expect(interpretGroupInviteDetail(failureReply('conflict', 'bound')))
      .toEqual({ kind: 'failed', code: 'conflict' });
  });
});

describe('interpretGroupBindings', () => {
  test('normalizes required rows and optional empty fields', () => {
    const result = interpretGroupBindings(okReply({
      bindings: [
        {
          workspaceId: 'ws-1', groupId: 'g-1', groupName: '星河项目', memberId: 'm-1', memberName: '开发工程师',
          sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: 'D:/repo', joinedAt: '2026-12-26T00:00:00Z',
        },
        { workspaceId: 'ws-1', groupId: 'g-2', memberId: 'm-2', sessionId: 'ses_2' },
        { workspaceId: 'ws-1', groupId: 'g-3', memberId: 'm-3' },
        { workspaceId: 'ws-1', memberId: 'm-4', sessionId: 'ses_4' },
        { groupId: 'g-5', memberId: 'm-5', sessionId: 'ses_5' },
      ],
    }));
    expect(result).toEqual({
      kind: 'ok',
      bindings: [
        {
          workspaceId: 'ws-1', groupId: 'g-1', groupName: '星河项目', memberId: 'm-1', memberName: '开发工程师',
          sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: 'D:/repo', joinedAt: '2026-12-26T00:00:00Z',
        },
        {
          workspaceId: 'ws-1', groupId: 'g-2', groupName: '', memberId: 'm-2', memberName: '',
          sessionId: 'ses_2', sessionTitle: '', directory: '', joinedAt: null,
        },
        {
          workspaceId: '', groupId: 'g-5', groupName: '', memberId: 'm-5', memberName: '',
          sessionId: 'ses_5', sessionTitle: '', directory: '', joinedAt: null,
        },
      ],
    });
  });

  test('malformed payload is bad-output; CLI failure code is forwarded', () => {
    expect(interpretGroupBindings(okReply({ bindings: [] }))).toEqual({ kind: 'ok', bindings: [] });
    expect(interpretGroupBindings(okReply({ bindings: 'nope' }))).toEqual({ kind: 'failed', code: 'bad-output' });
    expect(interpretGroupBindings(failureReply('daemon-unavailable', 'down')))
      .toEqual({ kind: 'failed', code: 'daemon-unavailable' });
  });
});
