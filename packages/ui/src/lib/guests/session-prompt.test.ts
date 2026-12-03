import { describe, expect, test } from 'bun:test';

import { GUEST_COMPOSE_TEXT_MAX } from '@openchamber/sdk';
import { OpencodeApiError } from '@/lib/opencode/client';
import { promptExistingSession, type SessionPromptSend, type SessionPromptSession } from './session-prompt';

const session = (overrides: Partial<SessionPromptSession> = {}): SessionPromptSession => ({
  id: 'ses_task',
  directory: '/work/task',
  model: { providerID: 'provider', id: 'model', variant: 'high' },
  agent: 'build',
  metadata: { openchamber: { xuangene: { taskId: 'tsk_1' } } },
  ...overrides,
});

const deps = (options: {
  record?: SessionPromptSession;
  getError?: unknown;
  sendError?: unknown;
} = {}) => {
  const sent: SessionPromptSend[] = [];
  return {
    sent,
    deps: {
      runtimeKey: 'runtime-1',
      getSession: async () => {
        if (options.getError) throw options.getError;
        return options.record ?? session();
      },
      send: async (input: SessionPromptSend) => {
        sent.push(input);
        if (options.sendError) throw options.sendError;
      },
    },
  };
};

describe('promptExistingSession', () => {
  test('sends with the session own model, agent and directory', async () => {
    const harness = deps();
    const result = await promptExistingSession(
      { sessionId: 'ses_task', text: '  Rework the header  ', runtimeKey: 'runtime-1' },
      harness.deps,
    );

    expect(result).toEqual({ sent: 'sent' });
    expect(harness.sent).toEqual([{
      sessionId: 'ses_task',
      directory: '/work/task',
      providerID: 'provider',
      modelID: 'model',
      agent: 'build',
      variant: 'high',
      runtimeKey: 'runtime-1',
      text: 'Rework the header',
    }]);
  });

  test('clamps an overlong text instead of refusing it', async () => {
    const harness = deps();
    await promptExistingSession({ sessionId: 'ses_task', text: 'x'.repeat(GUEST_COMPOSE_TEXT_MAX + 50) }, harness.deps);
    expect(harness.sent[0]?.text).toHaveLength(GUEST_COMPOSE_TEXT_MAX);
  });

  test('refuses a session without the extension metadata', async () => {
    const harness = deps({ record: session({ metadata: { openchamber: { work: { state: 'done' } } } }) });
    expect(await promptExistingSession({ sessionId: 'ses_task', text: 'Rework' }, harness.deps))
      .toEqual({ sent: 'failed', code: 'NOT_OWNED' });
    expect(harness.sent).toEqual([]);
  });

  test('refuses a missing session', async () => {
    const harness = deps({ getError: new OpencodeApiError('session.get', 'Session not found', { status: 404, tag: 'SessionNotFoundError' }) });
    expect(await promptExistingSession({ sessionId: 'ses_gone', text: 'Rework' }, harness.deps))
      .toEqual({ sent: 'failed', code: 'NOT_FOUND' });
  });

  test('refuses a session with no model recorded', async () => {
    const harness = deps({ record: session({ model: null }) });
    expect(await promptExistingSession({ sessionId: 'ses_task', text: 'Rework' }, harness.deps))
      .toEqual({ sent: 'failed', code: 'NO_MODEL' });
    expect(harness.sent).toEqual([]);
  });

  test('reports a missing directory without trying to send', async () => {
    const harness = deps({ record: session({ directory: '   ' }) });
    expect(await promptExistingSession({ sessionId: 'ses_task', text: 'Rework' }, harness.deps))
      .toEqual({ sent: 'failed', code: 'LOCATION_MISSING' });
    expect(harness.sent).toEqual([]);
  });

  test('maps the engine Location not found error to LOCATION_MISSING', async () => {
    const harness = deps({
      sendError: new OpencodeApiError('session.prompt', 'Location not found: /work/task', { tag: 'LocationNotFoundError' }),
    });
    expect(await promptExistingSession({ sessionId: 'ses_task', text: 'Rework' }, harness.deps))
      .toEqual({ sent: 'failed', code: 'LOCATION_MISSING' });
  });

  test('refuses a request from another runtime before reading the session', async () => {
    const harness = deps();
    expect(await promptExistingSession(
      { sessionId: 'ses_task', text: 'Rework', runtimeKey: 'runtime-2' },
      harness.deps,
    )).toEqual({ sent: 'failed', code: 'NOT_OWNED' });
    expect(harness.sent).toEqual([]);
  });

  test('rethrows a send error that is not one of the four refusals', async () => {
    const harness = deps({ sendError: new Error('socket closed') });
    await expect(promptExistingSession({ sessionId: 'ses_task', text: 'Rework' }, harness.deps))
      .rejects.toThrow('socket closed');
  });
});
