import { describe, expect, test } from 'bun:test';

import type { StartSessionRequest, StartSessionResult } from '@openchamber/sdk';

import type { BindResult, HandoffChoice } from './handoff.ts';
import {
  groupSessionRequest, normalizeGroupBindings, normalizeGroupInvites, retryGroupBind, runGroupJoin,
  type GroupBindInput, type GroupInviteDetail,
} from './groups.ts';

const detail = (overrides: Partial<GroupInviteDetail> = {}): GroupInviteDetail => ({
  memberId: 'mem-1',
  memberName: '开发工程师',
  duty: '负责开发',
  groupId: 'grp-1',
  groupName: '星河项目',
  rulesVersion: 3,
  desktopAgentId: 'agent-1',
  deviceName: 'MacBook',
  workspaceId: 'ws-1',
  sessionTitle: '[星河项目]开发工程师',
  firstPrompt: '首条 prompt',
  ...overrides,
});

const choice = (overrides: Partial<HandoffChoice> = {}): HandoffChoice => ({
  directory: '/repo/a',
  directoryStatus: 'unknown',
  model: null,
  modelStatus: 'default',
  ...overrides,
});

describe('normalizeGroupInvites', () => {
  test('normalizes valid rows, drops rows missing required fields and defaults optional strings', () => {
    const outcome = normalizeGroupInvites({
      ok: true,
      payload: {
        invites: [
          {
            memberId: ' mem-1 ', memberName: '开发工程师', duty: ' 负责开发 ', groupId: 'grp-1', groupName: '星河项目',
            rulesVersion: 3, desktopAgentId: 'agent-1', deviceName: 'MacBook', workspaceId: 'ws-1', workspaceName: '主空间',
          },
          {
            memberId: 'mem-2', memberName: '测试', groupName: '星河项目', workspaceId: 'ws-1',
          },
          {
            memberId: 'mem-3', memberName: '测试', groupId: 'grp-2', groupName: '组二', workspaceId: 'ws-2',
          },
          { memberId: 'mem-4', memberName: '测试', groupId: 'grp-2', groupName: '组二' },
          'not-a-row',
        ],
      },
    });
    expect(outcome).toEqual({
      kind: 'ok',
      invites: [
        {
          memberId: 'mem-1', memberName: '开发工程师', duty: '负责开发', groupId: 'grp-1', groupName: '星河项目',
          rulesVersion: 3, desktopAgentId: 'agent-1', deviceName: 'MacBook', workspaceId: 'ws-1', workspaceName: '主空间',
        },
        {
          memberId: 'mem-3', memberName: '测试', duty: '', groupId: 'grp-2', groupName: '组二',
          rulesVersion: null, desktopAgentId: '', deviceName: '', workspaceId: 'ws-2', workspaceName: '',
        },
      ],
    });
  });

  test('passes disabled through and reports failures/malformed bodies as failed', () => {
    expect(normalizeGroupInvites({ ok: true, disabled: true })).toEqual({ kind: 'disabled' });
    expect(normalizeGroupInvites({ ok: false, code: 'daemon-unavailable', message: 'daemon down' }))
      .toEqual({ kind: 'failed', code: 'daemon-unavailable', message: 'daemon down' });
    expect(normalizeGroupInvites({ ok: true, payload: {} }))
      .toEqual({ kind: 'failed', code: 'bad-output', message: '' });
    expect(normalizeGroupInvites({ ok: true })).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
    expect(normalizeGroupInvites({})).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
    expect(normalizeGroupInvites(null)).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
  });
});

describe('normalizeGroupBindings', () => {
  test('normalizes valid rows, drops rows missing required fields and normalizes empty optional fields', () => {
    const outcome = normalizeGroupBindings({
      ok: true,
      payload: {
        bindings: [
          {
            workspaceId: 'ws-1', groupId: 'grp-1', groupName: '星河项目', memberId: 'mem-1', memberName: '开发工程师',
            sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: '/repo/a', joinedAt: '2026-12-25T08:00:00Z',
          },
          {
            workspaceId: 'ws-2', groupId: 'grp-2', memberId: 'mem-2', sessionId: 'ses_2', joinedAt: '',
          },
          { workspaceId: 'ws-1', groupId: 'grp-1', memberId: 'mem-3', sessionId: '' },
          { workspaceId: 'ws-1', memberId: 'mem-4', sessionId: 'ses_4' },
        ],
      },
    });
    expect(outcome).toEqual({
      kind: 'ok',
      bindings: [
        {
          workspaceId: 'ws-1', groupId: 'grp-1', groupName: '星河项目', memberId: 'mem-1', memberName: '开发工程师',
          sessionId: 'ses_1', sessionTitle: '[星河项目]开发工程师', directory: '/repo/a', joinedAt: '2026-12-25T08:00:00Z',
        },
        {
          workspaceId: 'ws-2', groupId: 'grp-2', groupName: '', memberId: 'mem-2', memberName: '',
          sessionId: 'ses_2', sessionTitle: '', directory: '', joinedAt: null,
        },
      ],
    });
  });

  test('passes disabled through and reports failures/malformed bodies as failed', () => {
    expect(normalizeGroupBindings({ ok: true, disabled: true })).toEqual({ kind: 'disabled' });
    expect(normalizeGroupBindings({ ok: false, code: 'cli-too-old', message: 'old' }))
      .toEqual({ kind: 'failed', code: 'cli-too-old', message: 'old' });
    expect(normalizeGroupBindings({ ok: true, payload: { bindings: 'nope' } }))
      .toEqual({ kind: 'failed', code: 'bad-output', message: '' });
    expect(normalizeGroupBindings(null)).toEqual({ kind: 'failed', code: 'bad-output', message: '' });
  });
});

describe('groupSessionRequest', () => {
  test('builds the contract request verbatim, with and without a model', () => {
    expect(groupSessionRequest(detail(), '/repo/a', 'openai/gpt-5')).toEqual({
      providerId: 'xuangene',
      id: 'mem-1',
      title: '[星河项目]开发工程师',
      text: '首条 prompt',
      url: 'https://xuangene.local/project-group/grp-1/mem-1',
      directory: '/repo/a',
      navigation: 'preserve',
      metadata: { openchamber: { xuangene: { projectGroup: { groupId: 'grp-1', memberId: 'mem-1', workspaceId: 'ws-1' } } } },
      model: 'openai/gpt-5',
    });
    const noModel = groupSessionRequest(detail(), '/repo/a', null);
    expect(noModel).not.toHaveProperty('model');
    expect(noModel.metadata).toEqual({
      openchamber: { xuangene: { projectGroup: { groupId: 'grp-1', memberId: 'mem-1', workspaceId: 'ws-1' } } },
    });
  });
});

type JoinEffects = {
  directoryUsable: (path: string) => Promise<boolean>;
  create: (request: StartSessionRequest) => Promise<StartSessionResult>;
  bind: (input: GroupBindInput) => Promise<BindResult>;
};

const createEffects = (overrides: Partial<JoinEffects> = {}) => {
  const usable: string[] = [];
  const creates: StartSessionRequest[] = [];
  const binds: GroupBindInput[] = [];
  const effects: JoinEffects = {
    directoryUsable: async (path) => {
      usable.push(path);
      return true;
    },
    create: async (request) => {
      creates.push(request);
      return { sessionId: 'ses_new', sent: 'sent', directory: request.directory };
    },
    bind: async (input) => {
      binds.push(input);
      return { ok: true, code: null, message: null };
    },
    ...overrides,
  };
  return { effects, usable, creates, binds };
};

describe('runGroupJoin', () => {
  test('happy path: checks directory, creates the session with the contract request, binds rebind=false', async () => {
    const { effects, usable, creates, binds } = createEffects();
    const outcome = await runGroupJoin({ detail: detail(), choice: choice({ directory: ' /repo/a ' }), rebind: false }, effects);
    expect(outcome).toEqual({ ok: true, sessionId: 'ses_new', directory: '/repo/a' });
    expect(usable).toEqual(['/repo/a']);
    expect(creates).toEqual([groupSessionRequest(detail(), '/repo/a', null)]);
    expect(binds).toEqual([{
      memberId: 'mem-1', sessionId: 'ses_new', directory: '/repo/a', promptDispatched: true, rebind: false, workspaceId: 'ws-1',
    }]);
  });

  test('rejoin passes rebind=true and uses the created session directory', async () => {
    const { effects, binds } = createEffects({
      create: async (request) => ({ sessionId: 'ses_2', sent: 'sent', directory: '/repo/actual' }),
    });
    const outcome = await runGroupJoin({
      detail: detail(), choice: choice({ model: 'openai/gpt-5' }), rebind: true,
    }, effects);
    expect(outcome).toEqual({ ok: true, sessionId: 'ses_2', directory: '/repo/actual' });
    expect(binds[0]?.rebind).toBe(true);
    expect(binds[0]?.directory).toBe('/repo/actual');
  });

  test('rejects an unusable directory before creating anything', async () => {
    const { effects, creates, binds } = createEffects({ directoryUsable: async () => false });
    const outcome = await runGroupJoin({ detail: detail(), choice: choice(), rebind: false }, effects);
    expect(outcome).toEqual({ ok: false, error: { kind: 'directory-missing' } });
    expect(creates).toEqual([]);
    expect(binds).toEqual([]);
  });

  test('rejects empty firstPrompt or sessionTitle before creating a session', async () => {
    for (const [field, value] of [['firstPrompt', '  '], ['sessionTitle', '']] as const) {
      const { effects, creates, binds } = createEffects();
      const outcome = await runGroupJoin({
        detail: detail({ [field]: value }), choice: choice(), rebind: false,
      }, effects);
      expect(outcome).toEqual({ ok: false, error: { kind: 'invalid-invite', field } });
      expect(creates).toEqual([]);
      expect(binds).toEqual([]);
    }
  });

  test('a create failure does not bind', async () => {
    let createCalls = 0;
    const { effects, binds } = createEffects({
      create: async (request) => {
        createCalls += 1;
        return {
          sessionId: null, sent: 'skipped', directory: request.directory ?? '/repo/a', failure: 'session-create-failed',
        };
      },
    });
    const outcome = await runGroupJoin({ detail: detail(), choice: choice(), rebind: false }, effects);
    expect(outcome).toEqual({ ok: false, error: { kind: 'create-failed', failure: 'session-create-failed' } });
    expect(createCalls).toBe(1);
    expect(binds).toEqual([]);
  });

  test('a first prompt that was not sent never binds and keeps sessionId/directory', async () => {
    const { effects, binds } = createEffects({
      create: async (request) => ({ sessionId: 'ses_1', sent: 'no-model', directory: request.directory }),
    });
    const outcome = await runGroupJoin({ detail: detail(), choice: choice(), rebind: false }, effects);
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'prompt-not-sent', sessionId: 'ses_1', directory: '/repo/a' },
    });
    expect(binds).toEqual([]);
  });

  test('a bind failure keeps code/message/sessionId/directory for a same-session retry', async () => {
    const { effects, binds } = createEffects({
      bind: async (input) => {
        binds.push(input);
        return { ok: false, code: 'conflict', message: 'already bound' };
      },
    });
    const outcome = await runGroupJoin({ detail: detail(), choice: choice(), rebind: false }, effects);
    expect(outcome).toEqual({
      ok: false,
      error: { kind: 'bind-failed', code: 'conflict', message: 'already bound', sessionId: 'ses_new', directory: '/repo/a' },
    });
    expect(binds).toHaveLength(1);
  });
});

describe('retryGroupBind', () => {
  const baseInput = {
    memberId: 'mem-1', sessionId: 'ses_new', directory: '/repo/a', workspaceId: 'ws-1', rebind: false,
  };

  test('calls bind directly with the same sessionId and promptDispatched=true', async () => {
    const binds: GroupBindInput[] = [];
    const result = await retryGroupBind(baseInput, {
      bind: async (input) => {
        binds.push(input);
        return { ok: true, code: null, message: null };
      },
    });
    expect(result).toEqual({ ok: true, code: null, message: null });
    expect(binds).toEqual([{
      memberId: 'mem-1', sessionId: 'ses_new', directory: '/repo/a', promptDispatched: true, rebind: false, workspaceId: 'ws-1',
    }]);
  });

  test('a conflict retries once with rebind=true on the same sessionId when allowed', async () => {
    const binds: GroupBindInput[] = [];
    const result = await retryGroupBind({ ...baseInput, allowRebindOnConflict: true }, {
      bind: async (input) => {
        binds.push(input);
        return binds.length === 1
          ? { ok: false, code: 'conflict', message: 'bound to another session' }
          : { ok: true, code: null, message: null };
      },
    });
    expect(result).toEqual({ ok: true, code: null, message: null });
    expect(binds).toHaveLength(2);
    expect(binds[0]).toMatchObject({ sessionId: 'ses_new', rebind: false, promptDispatched: true });
    expect(binds[1]).toMatchObject({ sessionId: 'ses_new', rebind: true, promptDispatched: true });
  });

  test('does not promote a conflict when rebind is already true or promotion is not allowed', async () => {
    for (const input of [
      { ...baseInput, allowRebindOnConflict: true, rebind: true },
      { ...baseInput, allowRebindOnConflict: false },
      baseInput,
    ]) {
      const binds: GroupBindInput[] = [];
      const result = await retryGroupBind(input, {
        bind: async (request) => {
          binds.push(request);
          return { ok: false, code: 'conflict', message: 'still conflict' };
        },
      });
      expect(result).toEqual({ ok: false, code: 'conflict', message: 'still conflict' });
      expect(binds).toHaveLength(1);
    }
  });

  test('a non-conflict bind failure is returned without a second call', async () => {
    const binds: GroupBindInput[] = [];
    const result = await retryGroupBind(baseInput, {
      bind: async (request) => {
        binds.push(request);
        return { ok: false, code: 'server', message: '500' };
      },
    });
    expect(result).toEqual({ ok: false, code: 'server', message: '500' });
    expect(binds).toHaveLength(1);
  });
});
