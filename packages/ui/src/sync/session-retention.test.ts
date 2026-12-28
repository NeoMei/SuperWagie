import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Session } from '@/lib/opencode/model';
import * as sessionRoutes from './session-archive-batch';
import { opencodeClient } from '@/lib/opencode/client';
import { createRuntimeUrlAuthFixture } from '@/lib/runtime-url-auth.fixture';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { useSessionUIStore } from './session-ui-store';
import { replaceGlobalSessionStatusById } from './global-session-status';
import {
  buildSessionRetentionCandidates,
  isSessionKeptByUser,
  lastRetentionRunAt,
  recordRetentionRun,
  resetRetentionClock,
  runSessionRetentionCleanup,
  useSessionRetentionRunStore,
} from './session-retention';

const runtimeUrlAuth = createRuntimeUrlAuthFixture([
  'https://retention-other.test',
  'https://retention.test',
]);
const switchRuntimeEndpoint = runtimeUrlAuth.switchEndpoint;

const now = Date.now();
const day = 86_400_000;
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id, projectID: 'project', directory: '/retention-project', title: id, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: now - 60 * day, updated: now - 40 * day }, ...patch,
});
const recent = Array.from({ length: 5 }, (_, index) => session(`recent-${index}`, {
  time: { created: now - day, updated: now - day },
}));
const archived = (id: string, patch: Partial<Session> = {}): Session => session(id, {
  time: { created: now - 60 * day, updated: now - 40 * day, archived: now - 40 * day }, ...patch,
});
const recentArchived = recent.map((item) => ({ ...item, id: `archived-${item.id}`, time: { ...item.time, archived: now - day } }));
const candidates = (sessions: Session[], action: 'archive' | 'delete' = 'delete') => buildSessionRetentionCandidates({
  sessions: [...recent, ...sessions], cutoffDays: 30, currentSessionId: null, action, activeSessionIds: new Set(), now,
});
const seed = (sessions: Session[]) => useGlobalSessionsStore.getState().applySnapshot(
  [...recent, ...sessions.filter((item) => !item.time.archived)],
  sessions.filter((item) => item.time.archived),
);

const CLOCK_KEY = 'openchamber.sessionRetention.clock';
const hostClockKey = (host: string) => `openchamber.sessionRetention.hostClock:${host}`;
const clearRetentionClocks = () => {
  const storage = getSafeStorage();
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && key.startsWith('openchamber.sessionRetention.')) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
};

beforeEach(() => {
  switchRuntimeEndpoint({ apiBaseUrl: 'https://retention.test', runtimeKey: 'retention-test' });
  clearRetentionClocks();
  useGlobalSessionsStore.getState().resetForRuntimeSwitch();
  useSessionUIStore.setState({ currentSessionId: null, isLoading: false });
  replaceGlobalSessionStatusById(new Map());
  useUIStore.setState({ autoDeleteEnabled: true, autoDeleteAfterDays: 30, sessionRetentionAction: 'delete', sessionRetentionOnlyArchived: false, autoDeleteLastRunAt: 0 });
  spyOn(useGlobalSessionsStore.getState(), 'loadSessions').mockImplementation(async () => {
    const state = useGlobalSessionsStore.getState();
    return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
  });
  spyOn(opencodeClient, 'getSession').mockImplementation(async (id) => {
    const item = useGlobalSessionsStore.getState().entityById.get(id);
    if (!item) throw Object.assign(new Error('not found'), { status: 404 });
    return item;
  });
  spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => { await runtimeUrlAuth.restore(); mock.restore(); });

describe('retention eligibility', () => {
  test('retains recent, current, archived and running sessions', () => {
    const sessions = [
      session('old'), session('current'),
      session('archived', { time: { created: 1, updated: 2, archived: 3 } }), session('busy'),
    ];
    expect(buildSessionRetentionCandidates({
      sessions: [...recent, ...sessions], cutoffDays: 30, currentSessionId: 'current', action: 'delete',
      activeSessionIds: new Set(['busy']), now,
    })).toEqual(['old']);
  });

  test('keeps pinned and In work sessions however old they are', () => {
    const pinned = session('pinned', { metadata: { openchamber: { pinned: { at: 1 } } } });
    const inWork = session('in-work', { metadata: { openchamber: { work: { state: 'open', openedAt: 1, openedBy: 'user' } } } });
    const doneWork = session('done-work', { metadata: { openchamber: { work: { state: 'done', openedAt: 1, openedBy: 'user', doneAt: 2 } } } });
    expect(buildSessionRetentionCandidates({
      sessions: [...recent, session('old'), pinned, inWork, doneWork], cutoffDays: 30, currentSessionId: null,
      action: 'archive', activeSessionIds: new Set(), isKept: isSessionKeptByUser, now,
    }).sort()).toEqual(['done-work', 'old']);
  });

  test('protects every ancestor of a recent or archived child from cascade deletion', () => {
    for (const child of [recent[0],
      session('archived', { time: { created: 1, updated: 2, archived: 3 } })]) {
      expect(candidates([
        session('root'), session('middle', { parentID: 'root' }), { ...child, parentID: 'middle' }, session('unrelated'),
      ])).toEqual(['unrelated']);
    }
  });

  test('archives old parents independently because archiving does not cascade', () => {
    expect(candidates([session('root'), { ...recent[0], parentID: 'root' }], 'archive')).toEqual(['root']);
  });

  test('retains parents with an attached side conversation for either action', () => {
    const parent = session('parent', { metadata: { openchamber: { btwSessionID: 'side' } } });
    expect(candidates([parent])).toEqual([]);
    expect(candidates([parent], 'archive')).toEqual([]);
  });

  test('orders descendants before ancestors regardless of timestamps or list order', () => {
    expect(candidates([session('root'), session('child', { parentID: 'root' }), session('leaf', { parentID: 'child' })]))
      .toEqual(['leaf', 'child', 'root']);
  });

  test('never selects a record that carries no timestamps', () => {
    // Models a cached record another build wrote without `time`; the filter
    // must protect it rather than throw on the first render.
    const stale = Object.assign(session('stale'), { time: undefined });
    expect(candidates([stale, session('old')])).toEqual(['old']);
    expect(candidates([stale, session('old')], 'archive')).toEqual(['old']);
  });

  test('rejects invalid retention periods and cycles', () => {
    for (const cutoffDays of [0, -1, NaN, Infinity]) {
      expect(buildSessionRetentionCandidates({
        sessions: [session('old')], cutoffDays, currentSessionId: null, action: 'delete', activeSessionIds: new Set(), now,
      })).toEqual([]);
    }
    expect(candidates([session('a', { parentID: 'b' }), session('b', { parentID: 'a' })])).toEqual([]);
  });
});

describe('retention execution', () => {
  test('claims the shared lock before loading and releases it after failure', async () => {
    let finish!: () => void;
    const loading = new Promise<void>((resolve) => { finish = resolve; });
    seed([session('old')]);
    const load = spyOn(useGlobalSessionsStore.getState(), 'loadSessions').mockImplementation(async () => {
      await loading;
      throw new Error('offline');
    });
    const first = runSessionRetentionCleanup({ force: true });
    expect(useSessionRetentionRunStore.getState().isRunning).toBe(true);
    expect((await runSessionRetentionCleanup({ force: true })).skippedReason).toBe('running');
    expect(load.mock.calls).toHaveLength(1);
    finish();
    await expect(first).rejects.toThrow('offline');
    expect(useSessionRetentionRunStore.getState().isRunning).toBe(false);
  });

  test('refuses a failed global load even when fallback sessions remain', async () => {
    seed([session('old')]);
    useGlobalSessionsStore.setState({ status: 'error' });
    const remove = spyOn(opencodeClient, 'deleteSession');
    await expect(runSessionRetentionCleanup({ force: true })).rejects.toThrow('complete session list');
    expect(remove.mock.calls).toHaveLength(0);
    expect(useGlobalSessionsStore.getState().entityById.has('old')).toBe(true);
  });

  test('does not stamp the run clock when the run never reaches the candidates', async () => {
    seed([session('old')]);
    useUIStore.setState({ autoDeleteLastRunAt: 123 });
    useGlobalSessionsStore.setState({ status: 'error' });
    await expect(runSessionRetentionCleanup({ force: true })).rejects.toThrow('complete session list');
    expect(useUIStore.getState().autoDeleteLastRunAt).toBe(123);
  });

  test('requests fresh authority instead of relying on a previously loaded candidate', async () => {
    seed([session('old')]);
    const remove = spyOn(opencodeClient, 'deleteSession');
    spyOn(useGlobalSessionsStore.getState(), 'loadSessions').mockImplementation(async () => {
      seed([session('old', { time: { created: now - 60 * day, updated: now } })]);
      const state = useGlobalSessionsStore.getState();
      return { activeSessions: state.activeSessions, archivedSessions: state.archivedSessions };
    });
    expect((await runSessionRetentionCleanup({ force: true })).skippedReason).toBe('no-candidates');
    expect(remove.mock.calls).toHaveLength(0);
  });

  test('treats an authoritative 404 as completed and removes stale cached state', async () => {
    seed([session('gone')]);
    spyOn(opencodeClient, 'deleteSession').mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['gone']);
    expect(result.failedIds).toEqual([]);
    expect(useGlobalSessionsStore.getState().entityById.has('gone')).toBe(false);
  });

  test('does not accept a false delete confirmation, and preserves unrelated successes', async () => {
    seed([session('bad'), session('good')]);
    spyOn(opencodeClient, 'deleteSession').mockImplementation(async (id) => id !== 'bad');
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['good']);
    expect(result.failedIds).toEqual(['bad']);
    expect(useGlobalSessionsStore.getState().entityById.has('bad')).toBe(true);
    expect(useGlobalSessionsStore.getState().entityById.has('good')).toBe(false);
  });

  test('keeps a failed child and its ancestors without preventing unrelated deletion', async () => {
    seed([session('root'), session('child', { parentID: 'root' }), session('leaf', { parentID: 'child' }), session('other')]);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async (id) => id !== 'leaf');
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['other']);
    expect(result.failedIds).toEqual(['leaf', 'child', 'root']);
    expect(remove.mock.calls.map(([id]) => id)).toEqual(['leaf', 'other']);
  });

  test('rechecks selection, recent activity and new descendants during the batch', async () => {
    seed([session('first'), session('selected'), session('updated'), session('parent')]);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async () => {
      useSessionUIStore.setState({ currentSessionId: 'selected' });
      useGlobalSessionsStore.getState().upsertSessions([
        session('updated', { time: { created: 1, updated: now } }),
        session('new-child', { parentID: 'parent', time: { created: now, updated: now } }),
      ]);
      return true;
    });
    expect((await runSessionRetentionCleanup({ force: true })).completedIds).toEqual(['first']);
    expect(remove.mock.calls).toHaveLength(1);
    expect(useGlobalSessionsStore.getState().entityById.has('parent')).toBe(true);
  });

  test('stops at a runtime switch without reconciling the destination or its cooldown', async () => {
    seed([session('first'), session('second')]);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async () => {
      switchRuntimeEndpoint({ apiBaseUrl: 'https://retention-other.test', runtimeKey: 'retention-other' });
      seed([session('first'), session('second')]);
      useUIStore.setState({ autoDeleteLastRunAt: 123 });
      return true;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual([]);
    expect(result.failedIds).toEqual(['first', 'second']);
    expect(remove.mock.calls).toHaveLength(1);
    expect(useGlobalSessionsStore.getState().entityById.has('first')).toBe(true);
    expect(useUIStore.getState().autoDeleteLastRunAt).toBe(123);
  });

  test('archives through the canonical action and keeps the whole record with the server stamp', async () => {
    const old = session('old');
    seed([old]);
    useUIStore.setState({ sessionRetentionAction: 'archive' });
    spyOn(sessionRoutes, 'requestSessionArchiveBatch')
      .mockResolvedValue({ outcome: 'archived', archived: [{ id: 'old', archivedAt: now }], failedIds: [] });
    expect((await runSessionRetentionCleanup({ force: true })).completedIds).toEqual(['old']);
    expect(useGlobalSessionsStore.getState().archivedSessions).toEqual([{ ...old, time: { ...old.time, archived: now } }]);
  });

  test('processes 850 hierarchical sessions with one confirmed delete per candidate', async () => {
    const sessions = Array.from({ length: 850 }, (_, index) => {
      const item = session(`old-${index}`);
      if (index % 10) item.parentID = `old-${index - index % 10}`;
      return item;
    });
    seed(sessions);
    const existing = new Set(sessions.map((item) => item.id));
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async (id) => {
      if (!existing.has(id)) throw Object.assign(new Error('cascade already deleted'), { status: 404 });
      existing.delete(id);
      for (const child of sessions) if (child.parentID === id) existing.delete(child.id);
      return true;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toHaveLength(850);
    expect(result.failedIds).toEqual([]);
    expect(remove.mock.calls).toHaveLength(850);
    expect(existing.size).toBe(0);
    expect(useGlobalSessionsStore.getState().activeSessions).toHaveLength(5);
  });
});

describe('archived-only retention', () => {
  const archivedCandidates = (sessions: Session[]) => buildSessionRetentionCandidates({
    sessions: [...recentArchived, ...sessions], cutoffDays: 30, currentSessionId: null,
    action: 'archive', onlyArchived: true, activeSessionIds: new Set(), now,
  });

  test('filters only archived sessions and uses archive time instead of last activity', () => {
    expect(archivedCandidates([
      archived('old-archive', { time: { created: 1, updated: now, archived: now - 40 * day } }),
      archived('new-archive', { time: { created: 1, updated: 2, archived: now - 2 * day } }),
      session('unarchived'),
      session('restored', { time: { created: 1, updated: 2, archived: 0 } }),
    ])).toEqual(['old-archive']);
  });

  test('preserves the five most recently archived sessions even when all are expired', () => {
    const sessions = Array.from({ length: 7 }, (_, index) => archived(`archived-${index}`, {
      time: { created: 1, updated: now, archived: now - (40 + index) * day },
    }));
    expect(buildSessionRetentionCandidates({
      sessions, cutoffDays: 30, currentSessionId: null, action: 'delete', onlyArchived: true, activeSessionIds: new Set(), now,
    })).toEqual(['archived-5', 'archived-6']);
  });

  test('protects parents of unarchived or recently archived descendants', () => {
    expect(archivedCandidates([
      archived('parent'), session('active-child', { parentID: 'parent' }),
      archived('recent-parent'), { ...recentArchived[0], parentID: 'recent-parent' },
      archived('unrelated'),
    ])).toEqual(['unrelated']);
  });

  test('forces deletion in core even if a stale setting still requests archive', async () => {
    seed([...recentArchived, archived('parent'), archived('child', { parentID: 'parent' }), session('unarchived')]);
    useUIStore.setState({ sessionRetentionOnlyArchived: true, sessionRetentionAction: 'archive' });
    const remove = spyOn(opencodeClient, 'deleteSession').mockResolvedValue(true);
    const update = spyOn(sessionRoutes, 'requestSessionArchiveBatch');
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.action).toBe('delete');
    expect(result.completedIds).toEqual(['child', 'parent']);
    expect(result.failedIds).toEqual([]);
    expect(remove.mock.calls.map(([id]) => id)).toEqual(['child', 'parent']);
    expect(update.mock.calls).toHaveLength(0);
    expect(useGlobalSessionsStore.getState().entityById.has('unarchived')).toBe(true);
    expect(useGlobalSessionsStore.getState().archivedSessions).toHaveLength(5);
  });

  test('keeps failed archived descendants and reports their blocked ancestors', async () => {
    seed([...recentArchived, archived('parent'), archived('child', { parentID: 'parent' }), archived('other')]);
    useUIStore.getState().setSessionRetentionOnlyArchived(true);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async (id) => id !== 'child');
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['other']);
    expect(result.failedIds).toEqual(['child', 'parent']);
    expect(remove.mock.calls.map(([id]) => id)).toEqual(['child', 'other']);
    expect(useGlobalSessionsStore.getState().entityById.has('parent')).toBe(true);
  });

  test('skips sessions restored during cleanup and parents with newly archived children', async () => {
    seed([...recentArchived, archived('first'), archived('restored'), archived('parent')]);
    useUIStore.getState().setSessionRetentionOnlyArchived(true);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async () => {
      useGlobalSessionsStore.getState().upsertSessions([
        session('restored', { time: { created: 1, updated: 2, archived: 0 } }),
        archived('new-child', { parentID: 'parent', time: { created: now, updated: now, archived: now } }),
      ]);
      return true;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['first']);
    expect(result.failedIds).toEqual([]);
    expect(remove.mock.calls).toHaveLength(1);
    expect(useGlobalSessionsStore.getState().entityById.has('parent')).toBe(true);
    expect(useGlobalSessionsStore.getState().entityById.has('restored')).toBe(true);
  });
});

describe('sessions of other machines', () => {
  const machine = '/nodes/0123456789ab/work/project';
  const away = (id: string, patch: Partial<Session> = {}) => session(id, { directory: machine, ...patch });
  const awayArchived = (id: string, patch: Partial<Session> = {}) => archived(id, { directory: machine, ...patch });
  const archivedAt = (age: number) => ({ created: now - 90 * day, updated: now - 80 * day, archived: now - age * day });
  const requested = () => {
    const sent: string[] = [];
    spyOn(opencodeClient, 'deleteSession').mockImplementation(async (id) => {
      sent.push(`delete ${id}`);
      return true;
    });
    spyOn(sessionRoutes, 'requestSessionArchiveBatch').mockImplementation(async (_directory, ids) => {
      sent.push(...ids.map((id) => `archive ${id}`));
      return { outcome: 'archived', archived: ids.map((id) => ({ id, archivedAt: now })), failedIds: [] };
    });
    return sent;
  };

  const cases = [
    { name: 'delete archived sessions', onlyArchived: true, action: 'delete', sends: ['delete own'] },
    { name: 'archive unarchived sessions', onlyArchived: false, action: 'archive', sends: ['archive own'] },
    { name: 'delete unarchived sessions', onlyArchived: false, action: 'delete', sends: ['delete own'] },
  ] as const;
  for (const force of [false, true]) {
    for (const { name, onlyArchived, action, sends } of cases) {
      test(`${force ? 'a forced' : 'an automatic'} run leaves them when it would ${name}`, async () => {
        const [own, other] = onlyArchived ? [archived, awayArchived] : [session, away];
        seed([...(onlyArchived ? recentArchived : []), own('own'), other('other')]);
        useUIStore.setState({ sessionRetentionOnlyArchived: onlyArchived, sessionRetentionAction: action, autoDeleteLastRunAt: now - 2 * day });
        const sent = requested();
        const result = await runSessionRetentionCleanup({ force });
        expect(sent).toEqual([...sends]);
        expect(result.completedIds).toEqual(['own']);
      });
    }
  }

  test('their newer sessions take none of the five places that protect this host', async () => {
    seed([
      ...Array.from({ length: 5 }, (_, index) => archived(`own-${index}`, { time: archivedAt(40) })),
      archived('own-oldest', { time: archivedAt(50) }),
      ...Array.from({ length: 5 }, (_, index) => awayArchived(`other-${index}`, { time: archivedAt(35) })),
    ]);
    useUIStore.setState({ sessionRetentionOnlyArchived: true });
    const sent = requested();
    await runSessionRetentionCleanup({ force: true });
    expect(sent).toEqual(['delete own-oldest']);
  });

  test('a session that moves to a machine during the run is kept', async () => {
    seed([session('first'), session('second')]);
    const remove = spyOn(opencodeClient, 'deleteSession').mockImplementation(async () => {
      useGlobalSessionsStore.getState().upsertSessions([away('second')]);
      return true;
    });
    const result = await runSessionRetentionCleanup({ force: true });
    expect(result.completedIds).toEqual(['first']);
    expect(result.failedIds).toEqual([]);
    expect(remove.mock.calls).toHaveLength(1);
  });

  test('a child or parent on a machine still protects its relative on this host', () => {
    expect(candidates([session('parent'), away('child', { parentID: 'parent' })])).toEqual([]);
    expect(candidates([away('parent'), session('child', { parentID: 'parent' }), session('unrelated')])).toEqual(['unrelated']);
  });

  test('a session whose directory is unknown is kept', async () => {
    seed([session('lost', { directory: '' })]);
    const sent = requested();
    await runSessionRetentionCleanup({ force: true });
    expect(sent).toEqual([]);
  });
});

describe('a clock per host', () => {
  let time = now;
  const connect = (key: string) => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://retention.test', runtimeKey: key });
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
  };
  const visit = (key: string, ...sessions: Session[]) => {
    connect(key);
    seed([...recentArchived, ...sessions]);
    return runSessionRetentionCleanup();
  };
  const away = [[now - 25 * day, now - 5 * day]] as const;

  beforeEach(() => {
    time = now;
    spyOn(Date, 'now').mockImplementation(() => time);
    spyOn(opencodeClient, 'deleteSession').mockResolvedValue(true);
    useUIStore.setState({ sessionRetentionOnlyArchived: true, autoDeleteLastRunAt: 0 });
  });

  test('a run on one host does not hold back another', async () => {
    connect('host-b');
    recordRetentionRun({ ranAt: now - 2 * day, absences: [], cutoffDays: 30 });
    await visit('host-a');
    time = now + 60 * 60_000;
    expect((await visit('host-b', archived('due-on-b'))).completedIds).toEqual(['due-on-b']);
  });

  test('keeps counting a host as away while another is used daily', async () => {
    const left = now - 14 * day;
    const work = archived('b-work', { time: { created: 1, updated: 2, archived: left - 60 * 60_000 } });
    useUIStore.setState({ autoDeleteAfterDays: 7, autoDeleteLastRunAt: left - 2 * day });
    time = left;
    await visit('host-b', work);
    for (let daysAgo = 13; daysAgo >= 1; daysAgo -= 1) {
      time = now - daysAgo * day + (14 - daysAgo) * 1000;
      await visit('host-a');
    }
    time = now + 60 * 60_000;
    expect((await visit('host-b', work)).completedIds).toEqual([]);
    expect(useGlobalSessionsStore.getState().entityById.has('b-work')).toBe(true);
  });

  test('every host without its own clock starts from the old shared one, absences included', async () => {
    const shared = JSON.stringify({ lastRunAt: now - 2 * day, absences: away });
    getSafeStorage().setItem(CLOCK_KEY, shared);
    expect((await visit('host-a', archived('kept'))).skippedReason).toBe('no-candidates');
    expect((await visit('host-b', archived('kept'))).skippedReason).toBe('no-candidates');
    expect(getSafeStorage().getItem(CLOCK_KEY)).toBe(shared);
  });

  test('a new host deletes nothing on its first automatic run although another host has run', async () => {
    useUIStore.setState({ autoDeleteLastRunAt: now - 2 * day });
    await visit('host-a');
    expect(useUIStore.getState().autoDeleteLastRunAt).toBe(now);
    time = now + 2 * day;
    expect((await visit('host-b', archived('old-on-b'))).skippedReason).toBe('no-history');
    expect(opencodeClient.deleteSession).not.toHaveBeenCalled();
  });

  test('turning cleanup on or off on one host leaves the other hosts their clocks', async () => {
    connect('host-b');
    recordRetentionRun({ ranAt: now - 2 * day, absences: away, cutoffDays: 30 });
    connect('host-a');
    resetRetentionClock();
    useUIStore.setState({ autoDeleteEnabled: false });
    seed(recentArchived);
    await runSessionRetentionCleanup({ force: true });
    useUIStore.setState({ autoDeleteEnabled: true });
    expect((await visit('host-b', archived('kept'))).skippedReason).toBe('no-candidates');
  });

  test('a reset shared clock is no history for a host without its own, however late it is first visited', async () => {
    getSafeStorage().setItem(CLOCK_KEY, JSON.stringify({ lastRunAt: null, absences: [] }));
    expect((await visit('host-a', archived('old'))).skippedReason).toBe('no-history');
    time = now + 10 * day;
    expect((await visit('host-b', archived('old'))).skippedReason).toBe('no-history');
    expect(opencodeClient.deleteSession).not.toHaveBeenCalled();
  });

  test('a write for one host leaves the stored clock of another byte for byte the same', () => {
    const stored = `{ "lastRunAt": ${now - day}, "absences": [] }`;
    getSafeStorage().setItem(hostClockKey('host-b'), stored);
    connect('host-a');
    recordRetentionRun({ ranAt: now, absences: [], cutoffDays: 30 });
    resetRetentionClock();
    expect(getSafeStorage().getItem(hostClockKey('host-b'))).toBe(stored);
    connect('host-b');
    expect(lastRetentionRunAt(null)).toBe(now - day);
  });

  test('a malformed clock of one host does not affect another', async () => {
    getSafeStorage().setItem(hostClockKey('host-a'), JSON.stringify({ lastRunAt: now - 2 * day, absences: away }));
    getSafeStorage().setItem(hostClockKey('host-b'), '{"lastRunAt":"junk"}');
    expect((await visit('host-a', archived('kept'))).skippedReason).toBe('no-candidates');
    useUIStore.setState({ autoDeleteLastRunAt: now - 2 * day });
    expect((await visit('host-b', archived('old-on-b'))).skippedReason).toBe('no-history');
  });
});
