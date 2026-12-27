import { beforeEach, describe, expect, test } from 'bun:test';
import type { SyncEvent } from '@/lib/opencode/events';
import type { FormField, FormRequest } from '@/lib/opencode/model';
import {
  applyGlobalBlockingRequestEvents,
  applyWaitingPageEvent,
  resetGlobalBlockingRequests,
  readHostBlockingRequestsSnapshot,
  settleAbsentBlockingRequests,
  settleBlockingRequest,
  settledPageKeys,
  useGlobalBlockingRequestsStore,
  watchListedForms,
  type BlockingFormRequest,
  type BlockingPermissionRequest,
} from './global-blocking-requests';
import { hostSessionStatusSnapshotSchema, type HostSessionStatusSnapshot } from '@/lib/opencode/session-status';

/** A host status read whose pending map is `pending`, as the poller and mobile sheet receive it. */
const hostSnapshot = (pending: NonNullable<HostSessionStatusSnapshot['pending']>) =>
  async (): Promise<HostSessionStatusSnapshot> => ({ sessions: {}, pending, serverTime: 0 });

const permission = (id: string, sessionID: string): BlockingPermissionRequest => ({
  id, sessionID, action: 'bash', resources: ['rm *'],
});
const answerField: FormField = { key: 'answer', type: 'boolean' };
const form = (id: string, sessionID: string): BlockingFormRequest => ({
  id,
  sessionID,
  title: 'Pick one',
  fields: [answerField],
});
const permissionAsked = (request: BlockingPermissionRequest): SyncEvent => ({ type: 'permission.asked', properties: request });
const nonEmptyFields = (fields: readonly FormField[] | undefined): [FormField, ...FormField[]] => {
  const first = fields?.[0];
  return first ? [first, ...fields.slice(1)] : [answerField];
};
const formCreated = (request: BlockingFormRequest): SyncEvent => ({
  type: 'form.created',
  properties: { form: { ...request, fields: nonEmptyFields(request.fields) } },
});
const bySession = () => useGlobalBlockingRequestsStore.getState().bySession;

beforeEach(() => resetGlobalBlockingRequests());

describe('global blocking requests index', () => {
  test('keeps a waiting page beside the session\'s forms until the server says it stopped waiting', () => {
    const noDirectory = () => null;
    applyGlobalBlockingRequestEvents('/far', [formCreated(form('q1', 's1'))]);
    applyWaitingPageEvent({ type: 'openchamber.page-waiting', properties: { sessionID: 's1', directory: '/far/', page: { id: 'call_1', title: 'Pick a layout' } } }, noDirectory);

    expect(bySession().get('s1')).toEqual({ directory: '/far', permissions: [], forms: [form('q1', 's1')], pages: [{ id: 'call_1', sessionID: 's1', title: 'Pick a layout' }] });

    // Settling the form leaves the page; settling the page empties the session.
    applyGlobalBlockingRequestEvents('/far', [{ type: 'form.settled', properties: { sessionID: 's1', formID: 'q1' } }]);
    expect(bySession().get('s1')?.pages.map((page) => page.id)).toEqual(['call_1']);
    applyWaitingPageEvent({ type: 'openchamber.page-settled', properties: { sessionID: 's1', pageID: 'call_1' } }, noDirectory);
    expect(bySession().has('s1')).toBe(false);
  });

  test('places a waiting page by its session when the server names no directory, and skips one it cannot place', () => {
    const page = (sessionID: string) => ({ type: 'openchamber.page-waiting' as const, properties: { sessionID, directory: null, page: { id: 'call_1', title: 'Pick' } } });
    applyWaitingPageEvent(page('s1'), (sessionId) => (sessionId === 's1' ? '/known' : null));
    applyWaitingPageEvent(page('s2'), () => null);

    expect(bySession().get('s1')?.directory).toBe('/known');
    expect(bySession().has('s2')).toBe(false);
  });

  test('seeds waiting pages from the host', async () => {
    await readHostBlockingRequestsSnapshot(hostSnapshot({ s1: { permissions: [], forms: [], pages: [{ id: 'call_1', sessionID: 's1', title: 'Pick' }] } }), () => '/other');
    expect(bySession().get('s1')?.pages.map((page) => page.id)).toEqual(['call_1']);
  });

  test('reports a page the host snapshot settled after its end event was missed, and only that one', async () => {
    const waiting = (sessionID: string, id: string) => ({ type: 'openchamber.page-waiting' as const, properties: { sessionID, directory: '/repo', page: { id, title: 'Pick' } } });
    applyWaitingPageEvent(waiting('s1', 'call_1'), () => null);
    applyWaitingPageEvent(waiting('s1', 'call_2'), () => null);
    applyWaitingPageEvent(waiting('s2', 'call_3'), () => null);
    const before = bySession();

    await readHostBlockingRequestsSnapshot(hostSnapshot({
      s1: { permissions: [], forms: [], pages: [{ id: 'call_2', sessionID: 's1', title: 'Pick' }] },
      s2: { permissions: [], forms: [], pages: [{ id: 'call_3', sessionID: 's2', title: 'Pick' }] },
    }), () => '/repo');

    expect(settledPageKeys(before, bySession())).toEqual(['s1:call_1']);
  });

  test('tracks asks per session and settles them by request id', () => {
    applyGlobalBlockingRequestEvents('/far/', [permissionAsked(permission('p1', 's1')), formCreated(form('q1', 's1')), permissionAsked(permission('p2', 's2'))]);

    expect(bySession().get('s1')).toEqual({ directory: '/far', permissions: [permission('p1', 's1')], forms: [form('q1', 's1')], pages: [] });
    expect(bySession().get('s2')?.permissions.map((p) => p.id)).toEqual(['p2']);

    applyGlobalBlockingRequestEvents('/far', [
      { type: 'permission.replied', properties: { sessionID: 's1', requestID: 'p1' } },
      { type: 'form.settled', properties: { sessionID: 's1', formID: 'q1' } },
    ]);
    expect(bySession().has('s1')).toBe(false);
    expect(bySession().has('s2')).toBe(true);
  });

  test('a reply without a request id settles that kind for the session, and deletion clears it', () => {
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(permission('p1', 's1')), permissionAsked(permission('p2', 's1')), formCreated(form('q1', 's1'))]);
    // OpenCode may omit the request id on a reply; the reducer then settles the whole kind.
    applyGlobalBlockingRequestEvents('/far', [{ type: 'permission.replied', properties: { sessionID: 's1', requestID: '' } }]);
    expect(bySession().get('s1')?.permissions).toEqual([]);
    expect(bySession().get('s1')?.forms.map((q) => q.id)).toEqual(['q1']);

    applyGlobalBlockingRequestEvents('/far', [{ type: 'session.deleted', properties: { sessionID: 's1' } }]);
    expect(bySession().has('s1')).toBe(false);
  });

  test('carries the save patterns and safety message an ask arrives with, and keeps answerable form fields', () => {
    const savable: BlockingPermissionRequest = { id: 'p1', sessionID: 's1', action: 'bash', resources: ['git *'], save: ['git *'], message: 'Held by safety net' };
    const oneOff: BlockingPermissionRequest = { id: 'p2', sessionID: 's2', action: 'bash', resources: ['rm *'] };
    const conditionalForm: SyncEvent = {
      type: 'form.created',
      properties: {
        form: {
          id: 'q_cond',
          sessionID: 's2',
          title: 'Conditional',
          fields: [
            { key: 'ok', type: 'boolean' },
            { key: 'why', type: 'string', when: [{ key: 'ok', op: 'eq', value: true }] },
          ],
        },
      },
    };
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(savable), permissionAsked(oneOff), conditionalForm]);

    expect(bySession().get('s1')?.permissions[0]?.save).toEqual(['git *']);
    expect(bySession().get('s1')?.permissions[0]?.message).toBe('Held by safety net');
    expect(bySession().get('s2')?.permissions[0]?.save).toBeUndefined();
    // Conditional forms drop fields completely rather than storing a partial list.
    expect(bySession().get('s2')?.forms).toEqual([{ id: 'q_cond', sessionID: 's2', title: 'Conditional' }]);
  });

  test('drops malformed fields, metadata or message from a host snapshot without failing the snapshot', async () => {
    const choice = (key: string): FormField => ({ key, type: 'string', options: [{ value: 'a', label: 'A' }] });
    const parsed = hostSessionStatusSnapshotSchema.parse({
      sessions: {},
      serverTime: 1,
      pending: {
        s1: {
          permissions: [{ ...permission('p1', 's1'), message: 42 }],
          forms: [{ id: 'bad', sessionID: 's1', title: 'Bad', metadata: 'question', fields: [choice('q0'), { key: 7, type: 'string' }] }],
          pages: [],
        },
        s2: {
          permissions: [permission('p2', 's2')],
          forms: [{ id: 'good', sessionID: 's2', title: 'Good', metadata: { kind: 'question' }, fields: [choice('q0')] }],
          pages: [{ id: 'call_2', sessionID: 's2', title: 'Pick' }],
        },
      },
    });
    await readHostBlockingRequestsSnapshot(async () => parsed, () => '/repo');
    expect(bySession().get('s1')?.permissions).toEqual([permission('p1', 's1')]);
    expect(bySession().get('s1')?.forms).toEqual([{ id: 'bad', sessionID: 's1', title: 'Bad' }]);
    expect(bySession().get('s2')?.forms[0]?.fields).toEqual([choice('q0')]);
    expect(bySession().get('s2')?.pages.map((page) => page.id)).toEqual(['call_2']);
  });

  test('repeated and unrelated events do not publish', () => {
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(permission('p1', 's1'))]);
    const before = bySession();
    applyGlobalBlockingRequestEvents('/far', [
      { type: 'session.status', properties: { sessionID: 's1', status: { type: 'busy' } } },
      { type: 'permission.replied', properties: { sessionID: 'other', requestID: 'nope' } },
    ]);
    expect(bySession()).toBe(before);

    // OpenCode re-sends an unanswered ask; an identical repeat is a no-op.
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(permission('p1', 's1')), formCreated(form('q1', 's1'))]);
    const withForm = bySession();
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(permission('p1', 's1')), formCreated(form('q1', 's1'))]);
    expect(bySession()).toBe(withForm);
  });

  test('seeding adds only sessions without live entries, never resurrects settled requests, and revives re-asked ones', async () => {
    applyGlobalBlockingRequestEvents('/far', [permissionAsked(permission('p1', 's1'))]);
    applyGlobalBlockingRequestEvents('/far', [{ type: 'permission.replied', properties: { sessionID: 's1', requestID: 'p1' } }]);

    await readHostBlockingRequestsSnapshot(hostSnapshot({
      s1: { permissions: [permission('p1', 's1')], forms: [], pages: [] },
      s2: { permissions: [permission('p2', 's2')], forms: [], pages: [] },
      s3: { permissions: [], forms: [], pages: [] },
    }), () => '/other');
    expect([...bySession().keys()]).toEqual(['s2']);

    // Re-asking p1 clears the settled mark so a later snapshot keeps it.
    applyGlobalBlockingRequestEvents('/other', [permissionAsked(permission('p1', 's1'))]);
    applyGlobalBlockingRequestEvents('/other', [{ type: 'session.deleted', properties: { sessionID: 's1' } }]);
    await readHostBlockingRequestsSnapshot(hostSnapshot({
      s1: { permissions: [permission('p1', 's1')], forms: [], pages: [] },
    }), () => '/other');
    expect(bySession().get('s1')?.permissions.map((p) => p.id)).toEqual(['p1']);
  });

  test('watchListedForms revives forms settled before the read and refreshes replaced content', () => {
    const listed = (id: string, title = 'Pick one'): FormRequest => ({ id, sessionID: 'm', title, fields: [answerField] });
    applyGlobalBlockingRequestEvents('/repo', [formCreated(form('absent', 'm'))]);
    settleAbsentBlockingRequests('/repo', 'forms', ['m'], bySession(), {});
    settleBlockingRequest('forms', 'm', 'reply');

    const revive = watchListedForms('/repo');
    applyGlobalBlockingRequestEvents('/repo', [{ type: 'form.settled', properties: { sessionID: 'm', formID: 'during' } }]);
    revive([listed('absent'), listed('reply'), listed('during')]);
    expect(bySession().get('m')?.forms.map(({ id }) => id)).toEqual(['absent', 'reply']);

    watchListedForms('/repo')([listed('absent', 'Updated title')]);
    expect(bySession().get('m')?.forms.find(({ id }) => id === 'absent')?.title).toBe('Updated title');
  });
});
