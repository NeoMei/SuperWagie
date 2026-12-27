import { describe, expect, test } from 'bun:test';

import {
  guestSessionPermissionMode,
  guestSessionTitle,
  guestWorktreeBranch,
  modelVerdict,
  planLinkGuestSession,
  planPromptGuestSession,
  planStartGuestSession,
  resolveSendSelection,
  runStartGuestSession,
  startDirectory,
  taskMetadata,
  type StartGuestSessionDeps,
} from './start-session.ts';

const request = {
  providerId: 'gitlab',
  id: '!12',
  title: 'Fix login',
  url: 'https://gitlab.com/acme/app/-/merge_requests/12',
  kind: 'pull' as const,
  author: 'ada',
  branches: { head: 'feature', base: 'main' },
  text: 'MR context',
};

const deps = (overrides: Partial<StartGuestSessionDeps> = {}): StartGuestSessionDeps => ({
  createSession: overrides.createSession ?? (async (title, directory) => ({ id: 'ses-1', directory })),
  createWorktree: overrides.createWorktree ?? (async () => ({ id: 'ses-2', directory: '/wt' })),
  initializeSession: overrides.initializeSession ?? (() => {}),
  setLinkedIssue: overrides.setLinkedIssue ?? (async () => {}),
  sendFirstMessage: overrides.sendFirstMessage ?? (async () => 'sent'),
  closeSurfaces: overrides.closeSurfaces ?? (() => {}),
});

describe('guestSessionTitle', () => {
  test('joins id and title', () => {
    expect(guestSessionTitle(request)).toBe('!12 Fix login');
  });

  test('project-group requests keep the clean title without the member id prefix', () => {
    expect(guestSessionTitle({
      ...request,
      id: 'ccbac319-dda8-421b-900d-126ca5bef53c',
      title: '[quukk项目组]开发工程师',
      metadata: {
        openchamber: {
          xuangene: {
            projectGroup: { groupId: 'grp-1', memberId: 'ccbac319-dda8-421b-900d-126ca5bef53c', workspaceId: 'ws-1' },
          },
        },
      },
    })).toBe('[quukk项目组]开发工程师');
  });

  test('other guest metadata keeps the id prefix', () => {
    expect(guestSessionTitle({
      ...request,
      metadata: { openchamber: { xuangene: { taskId: 'tsk_01' } } },
    })).toBe('!12 Fix login');
  });
});

describe('guestWorktreeBranch', () => {
  test('sanitizes the identifier', () => {
    expect(guestWorktreeBranch('!12', 'pull')).toBe('pr-12');
    expect(guestWorktreeBranch('TICKET-1', 'issue')).toBe('issue-ticket-1');
  });
});

describe('planStartGuestSession', () => {
  test('refuses a missing directory', () => {
    expect(planStartGuestSession(request, null, 1)).toEqual({ ok: false, reason: 'no-directory' });
    expect(planStartGuestSession(request, '   ', 1).ok).toBe(false);
  });

  test('builds a linked pull snapshot', () => {
    const plan = planStartGuestSession({ ...request, worktree: true }, '/repo', 42);
    expect(plan.ok).toBe(true);
    if (!plan.ok) {
      return;
    }
    expect(plan.worktree).toBe(true);
    expect(plan.kind).toBe('pr');
    expect(plan.linked).toEqual({
      id: 'guest:gitlab:!12',
      providerId: 'gitlab',
      identifier: '!12',
      title: 'Fix login',
      url: 'https://gitlab.com/acme/app/-/merge_requests/12',
      kind: 'guest',
      thread: 'pull',
      author: 'ada',
      head: 'feature',
      base: 'main',
      linkedAt: 42,
    });
    expect(plan.text).toBe('MR context');
  });

  test('keeps opaque attach data on the snapshot', () => {
    const data = { status: 'open' };
    const plan = planStartGuestSession({ ...request, data }, '/repo', 42);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.linked.data).toEqual(data);
    }
  });
});

describe('runStartGuestSession', () => {
  test('creates a session and links without sending when text is missing', async () => {
    const linked: string[] = [];
    const plan = planStartGuestSession({ ...request, text: undefined, worktree: false }, '/repo', 1);
    if (!plan.ok) {
      throw new Error('expected a plan');
    }
    const result = await runStartGuestSession(plan, deps({
      setLinkedIssue: async (sessionId) => {
        linked.push(sessionId);
      },
    }));
    expect(result).toEqual({ ok: true, sessionId: 'ses-1', sent: 'skipped' });
    expect(linked).toEqual(['ses-1']);
  });

  test('uses the worktree path and does not leave a session when that create fails', async () => {
    const plan = planStartGuestSession({ ...request, worktree: true }, '/repo', 1);
    if (!plan.ok) {
      throw new Error('expected a plan');
    }
    let linked = 0;
    const result = await runStartGuestSession(plan, deps({
      createWorktree: async () => null,
      setLinkedIssue: async () => {
        linked += 1;
      },
    }));
    expect(result).toEqual({ ok: false, reason: 'worktree-failed' });
    expect(linked).toBe(0);
  });

  test('sends guest text after the session exists', async () => {
    const plan = planStartGuestSession(request, '/repo', 1);
    if (!plan.ok) {
      throw new Error('expected a plan');
    }
    const sent: string[] = [];
    const result = await runStartGuestSession(plan, deps({
      sendFirstMessage: async (_sessionId, _directory, text) => {
        sent.push(text);
        return 'sent';
      },
    }));
    expect(result).toEqual({ ok: true, sessionId: 'ses-1', sent: 'sent' });
    expect(sent).toEqual(['MR context']);
  });
});

describe('planLinkGuestSession', () => {
  test('refuses a missing project or session', () => {
    expect(planLinkGuestSession(request, 'ses-1', null, 1)).toEqual({
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Open a project first.',
      toastKey: 'contextPanel.plugin.startSession.noProject',
    });
    expect(planLinkGuestSession(request, null, '/repo', 1)).toEqual({
      ok: false,
      code: 'NO_SESSION',
      message: 'No open session.',
      toastKey: 'contextPanel.plugin.sessionLink.noSession',
    });
  });

  test('links onto the current session without creating one', () => {
    const plan = planLinkGuestSession(request, 'ses-9', '/repo', 42);
    expect(plan.ok).toBe(true);
    if (!plan.ok) {
      return;
    }
    expect(plan.sessionId).toBe('ses-9');
    expect(plan.directory).toBe('/repo');
    expect(plan.linked.identifier).toBe('!12');
    expect(plan.linked.linkedAt).toBe(42);
  });
});

describe('planPromptGuestSession', () => {
  test('refuses send without a session or while busy', () => {
    expect(planPromptGuestSession({
      request: { text: 'Fix the login', send: true },
      sessionId: null,
      directory: '/repo',
      busy: false,
    })).toEqual({
      ok: false,
      code: 'NO_SESSION',
      message: 'No open session.',
      toastKey: 'contextPanel.plugin.prompt.noSession',
    });
    expect(planPromptGuestSession({
      request: { text: 'Fix the login', send: true },
      sessionId: 'ses-1',
      directory: '/repo',
      busy: true,
    })).toEqual({
      ok: false,
      code: 'SESSION_BUSY',
      message: 'Session is busy.',
      toastKey: 'contextPanel.plugin.prompt.busy',
    });
  });

  test('replace-composes when send is omitted', () => {
    expect(planPromptGuestSession({
      request: { text: 'Draft this' },
      sessionId: 'ses-1',
      directory: '/repo',
      busy: true,
    })).toEqual({ ok: true, action: 'compose', text: 'Draft this' });
  });

  test('sends on the current session', () => {
    expect(planPromptGuestSession({
      request: { text: 'Fix the login', send: true },
      sessionId: 'ses-1',
      directory: '/repo',
      busy: false,
    })).toEqual({
      ok: true,
      action: 'send',
      text: 'Fix the login',
      sessionId: 'ses-1',
      directory: '/repo',
    });
  });
});

const fallback = { providerID: 'anthropic', modelID: 'claude', agentName: 'build', variant: 'low' };

describe('model handoff', () => {
  test('explicit directory wins over the project and the open frame', () => {
    expect(startDirectory({ directory: '  /tmp/work  ' }, '/repo', '/frame')).toBe('/tmp/work');
    expect(startDirectory({}, '/repo', '/frame')).toBe('/repo');
    expect(startDirectory({}, null, '/frame')).toBe('/frame');
    expect(startDirectory({ directory: '   ' }, '/repo', '/frame')).toBe('/repo');
    expect(startDirectory({}, null, null)).toBeNull();
  });

  test('the request model, agent and variant override the defaults, the rest stays', () => {
    expect(resolveSendSelection(fallback, { model: 'openai/gpt-5', agent: 'plan', variant: 'high' })).toEqual({
      providerID: 'openai',
      modelID: 'gpt-5',
      agentName: 'plan',
      variant: 'high',
    });
    expect(resolveSendSelection(fallback, { model: 'openai/gpt-5' })).toEqual({
      providerID: 'openai',
      modelID: 'gpt-5',
      agentName: 'build',
      variant: undefined,
    });
    expect(resolveSendSelection(fallback, {})).toEqual(fallback);
    expect(resolveSendSelection(null, {})).toBeNull();
  });

  test('a malformed requested model is no selection, not a silent default', () => {
    expect(resolveSendSelection(fallback, { model: 'no-slash' })).toBeNull();
  });

  test('passes when the session came back on the requested model', () => {
    expect(modelVerdict({ providerID: 'openai', modelID: 'gpt-5' }, fallback, { providerID: 'openai', id: 'gpt-5' }))
      .toBe('passed');
  });

  test('fails only when the session came back on the default instead of the request', () => {
    expect(modelVerdict({ providerID: 'openai', modelID: 'gpt-5' }, fallback, { providerID: 'anthropic', id: 'claude' }))
      .toBe('rolled-back');
  });

  test('passes on an alias or third value, and when nothing was asked for or no default exists', () => {
    expect(modelVerdict({ providerID: 'openai', modelID: 'gpt-5' }, fallback, { providerID: 'openai', id: 'gpt-5-2026' }))
      .toBe('alias-or-third');
    expect(modelVerdict(null, fallback, { providerID: 'anthropic', id: 'claude' })).toBe('passed');
    expect(modelVerdict({ providerID: 'openai', modelID: 'gpt-5' }, null, { providerID: 'anthropic', id: 'claude' }))
      .toBe('passed');
    expect(modelVerdict({ providerID: 'openai', modelID: 'gpt-5' }, fallback, null)).toBe('passed');
  });

  test('ignores the variant when comparing', () => {
    expect(modelVerdict(
      { providerID: 'openai', modelID: 'gpt-5' },
      fallback,
      { providerID: 'openai', id: 'gpt-5', variant: 'high' },
    )).toBe('passed');
  });
});

describe('task metadata', () => {
  const captureWarnings = <T>(run: () => T) => {
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      return { value: run(), warnings: warnings.length };
    } finally {
      console.warn = original;
    }
  };

  test('keeps only openchamber.xuangene and logs the keys it drops', () => {
    const { value, warnings } = captureWarnings(() => taskMetadata({
      openchamber: { xuangene: { taskId: 'tsk_01' }, work: { state: 'done' } },
    }));
    expect(value).toEqual({ openchamber: { xuangene: { taskId: 'tsk_01' } } });
    expect(warnings).toBe(1);
  });

  test('drops metadata without a xuangene object', () => {
    expect(taskMetadata(undefined)).toBeUndefined();
    expect(taskMetadata({})).toBeUndefined();
    expect(taskMetadata({ openchamber: {} })).toBeUndefined();
    expect(taskMetadata({ openchamber: { xuangene: 'nope' } })).toBeUndefined();
  });

  test('drops metadata over the size limit instead of shipping it', () => {
    const { value, warnings } = captureWarnings(() => taskMetadata({
      openchamber: { xuangene: { blob: 'x'.repeat(2_100) } },
    }));
    expect(value).toBeUndefined();
    expect(warnings).toBeGreaterThan(0);
  });
});

describe('guestSessionPermissionMode', () => {
  test('a dispatched Xuangene task runs on accept-everything', () => {
    // The host rewrites the panel's providerId to the installed guest id.
    expect(guestSessionPermissionMode('openchamber-builtin-xuangene')).toBe('auto');
  });

  test('the bare panel id never arrives and must not match', () => {
    // withOwnProviderId replaces it before startGuestSession sees the request,
    // so matching it would only hand a third-party guest the widest permission.
    expect(guestSessionPermissionMode('xuangene')).toBeNull();
  });

  test('every other guest keeps the server default', () => {
    expect(guestSessionPermissionMode('gitlab')).toBeNull();
    expect(guestSessionPermissionMode('board')).toBeNull();
    expect(guestSessionPermissionMode('creation')).toBeNull();
  });
});
