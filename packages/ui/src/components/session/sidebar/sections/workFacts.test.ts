import { describe, expect, test } from 'bun:test';
import type { Session } from '@/lib/opencode/model';
import { buildSidebarWorkFacts, EMPTY_SIDEBAR_LIVE_FACTS } from './workFacts';

const makeSession = (id: string, overrides: Partial<Session> = {}): Session => ({
  id,
  projectID: 'p',
  directory: '/repo',
  title: id,
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 10 },
  ...overrides,
});

describe('buildSidebarWorkFacts', () => {
  test('collects live, link, pin, folder, and plan facts from a session tree', () => {
    const root = makeSession('root', {
      title: 'Fix relay',
      metadata: {
        openchamber: {
          pinned: { at: 5, list: 'release' },
          work: { state: 'open', at: 5 },
          linked_issues: [
            { id: 'org/repo#42', number: 42, title: 'Fix relay', kind: 'pull', url: 'https://github.com/org/repo/pull/42', linkedAt: 5 },
            { id: 'linear:ENG-7', identifier: 'ENG-7', title: 'Track relay', provider: 'linear', kind: 'tracker', url: 'https://linear.app/t/ENG-7', linkedAt: 5 },
          ],
        },
      },
    });
    const child = makeSession('child', { parentID: 'root', time: { created: 2, updated: 25 } });
    const facts = buildSidebarWorkFacts(
      { key: 'session:root', rootSessionId: 'root', projectId: 'proj-1', groupBranch: 'fix/relay' },
      {
        sessionById: new Map([['root', root], ['child', child]]),
        childrenMap: new Map([['root', [child]]]),
        runKeyBySessionId: new Map(),
        live: {
          ...EMPTY_SIDEBAR_LIVE_FACTS,
          activeIds: new Set(['child']),
          blockingIds: new Set(['child']),
          unreadIds: new Set(['root']),
        },
        planSessionIds: new Set(['child']),
        planKnownProjectIds: new Set(['proj-1']),
        folderIdBySessionId: new Map([['root', 'folder-1']]),
        doneHintEnabled: true,
      },
    );
    expect(facts.pins).toEqual(['release']);
    expect(facts.inWork).toBe(true);
    expect(facts.running).toBe(true);
    expect(facts.needsAnswer).toBe(true);
    expect(facts.unread).toBe(true);
    expect(facts.hasPr).toBe(true);
    expect(facts.hasTrackerItem).toBe(true);
    expect(facts.hasPlan).toBe(true);
    expect(facts.planKnown).toBe(true);
    expect(facts.folderId).toBe('folder-1');
    expect(facts.lastActivityAt).toBe(25);
    expect(facts.texts).toEqual(['Fix relay', 'fix/relay']);
  });

  test('marks planKnown false when project plan snapshot is not yet loaded', () => {
    const root = makeSession('root');
    const facts = buildSidebarWorkFacts(
      { key: 'session:root', rootSessionId: 'root', projectId: 'proj-1' },
      {
        sessionById: new Map([['root', root]]),
        childrenMap: new Map(),
        runKeyBySessionId: new Map(),
        live: EMPTY_SIDEBAR_LIVE_FACTS,
        planSessionIds: new Set(),
        planKnownProjectIds: new Set(),
        folderIdBySessionId: new Map(),
        doneHintEnabled: true,
      },
    );
    expect(facts.hasPlan).toBe(false);
    expect(facts.planKnown).toBe(false);
  });

  test('waits for the reader only for a top-level session with the sign that is not running', () => {
    const turnSigns = { forMessageID: 'msg_a', at: 20, waits_reader: true };
    const signed = makeSession('root', { metadata: { openchamber: { turnSigns } } });
    const child = makeSession('child', { parentID: 'root', metadata: { openchamber: { turnSigns } } });
    const plain = makeSession('root');
    const factsOf = (root: Session, children: Session[], activeIds: string[]) => buildSidebarWorkFacts(
      { key: 'session:root', rootSessionId: 'root', projectId: 'proj-1' },
      {
        sessionById: new Map([[root.id, root], ...children.map((entry) => [entry.id, entry] as const)]),
        childrenMap: new Map([['root', children]]),
        runKeyBySessionId: new Map(),
        live: { ...EMPTY_SIDEBAR_LIVE_FACTS, activeIds: new Set(activeIds) },
        planSessionIds: new Set(),
        folderIdBySessionId: new Map(),
        doneHintEnabled: true,
      },
    ).waitingOnYou;

    expect(factsOf(signed, [], [])).toBe(true);
    expect(factsOf(signed, [], ['root'])).toBe(false);
    expect(factsOf(plain, [child], [])).toBe(false);
  });
});
