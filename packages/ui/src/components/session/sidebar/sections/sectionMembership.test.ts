import { describe, expect, test } from 'bun:test';
import { EMPTY_SIDEBAR_SECTION_FILTER, type CustomSidebarSection, type SidebarWorkFacts } from '@/lib/sidebarSections';
import type { SidebarWorkRef } from './workFacts';
import { resolveSidebarSectionMembership, resolveVisibleSidebarSections, type VisibleSidebarSection } from './sectionMembership';

const ref = (id: string, projectId = 'p1'): SidebarWorkRef => ({ key: `session:${id}`, projectId, rootSessionId: id });

const facts = (overrides: Partial<SidebarWorkFacts> = {}): SidebarWorkFacts => ({
  kind: 'session', projectId: 'p1', folderId: null, pins: [], inWork: false, done: false, running: false, needsAnswer: false,
  unread: false, failed: false, looksDone: false, waitingOnYou: false, hasPr: false, hasIssue: false, hasTrackerItem: false, hasPlan: false, planKnown: true, hasGoal: false, lastActivityAt: 0, texts: [], lead: false, scheduled: false, ...overrides,
});

const section = (id: string, overrides: Partial<CustomSidebarSection> = {}): CustomSidebarSection => ({
  kind: 'custom', id, name: id, grouping: 'time', filter: EMPTY_SIDEBAR_SECTION_FILTER, claims: false, hideWhenEmpty: true, ...overrides,
});

const custom = (definition: CustomSidebarSection): VisibleSidebarSection => ({ kind: 'custom', section: definition, preview: false });

describe('resolveSidebarSectionMembership', () => {
  const running = new Set(['a', 'b']);
  const factsOf = (work: SidebarWorkRef): SidebarWorkFacts => facts({
    running: running.has(work.rootSessionId),
    projectId: work.projectId,
  });
  const resolve = (sections: VisibleSidebarSection[], pinned: SidebarWorkRef[] = [], work: SidebarWorkRef[] = []) => resolveSidebarSectionMembership({
    sections,
    pinned,
    work,
    isPinned: (entry) => pinned.some((pin) => pin.key === entry.key),
    all: [ref('a'), ref('b'), ref('c', 'p2')],
    projectIds: new Set(['p1', 'p2']),
    factsOf,
    now: 1_000,
  });

  test('a section that takes its works out of their projects still leaves them to the other sections', () => {
    const result = resolve([
      custom(section('first', { claims: true, filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, states: ['running'] } })),
      custom(section('second', { filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, states: ['running'] } })),
    ]);
    expect(result.custom.get('first')?.map((work) => work.key)).toEqual(['session:a', 'session:b']);
    expect(result.custom.get('second')?.map((work) => work.key)).toEqual(['session:a', 'session:b']);
    expect([...result.claimedKeys]).toEqual(['session:a', 'session:b']);
  });

  test('a section that asks for nothing lists nothing', () => {
    const result = resolve([custom(section('blank', { claims: true }))]);
    expect(result.custom.get('blank')).toEqual([]);
    expect(result.claimedKeys.size).toBe(0);
  });

  test('exclusion-only sections match independently and claim only matching works', () => {
    const result = resolve([
      custom(section('idle', { claims: true, filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, exclude: { ...EMPTY_SIDEBAR_SECTION_FILTER, states: ['running'] } } })),
      { kind: 'work', claims: false },
    ], [], [ref('a'), ref('c', 'p2')]);
    expect(result.custom.get('idle')?.map((work) => work.key)).toEqual(['session:c']);
    expect([...result.claimedKeys]).toEqual(['session:c']);
    // Excluded-state filter does not steal from In work.
    expect(result.work.map((work) => work.key)).toEqual(['session:a', 'session:c']);
  });

  test('a project group claims its projects out of later groups and the projects section', () => {
    const result = resolve([
      custom(section('g1', { grouping: 'project', claims: true, filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, projectIds: ['p1'] } })),
      custom(section('g2', { grouping: 'project', claims: true, filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, projectIds: ['p1', 'p2'] } })),
    ]);
    expect(result.projectGroups.get('g1')).toEqual(['p1']);
    expect(result.projectGroups.get('g2')).toEqual(['p2']);
    expect([...result.claimedProjectIds]).toEqual(['p1', 'p2']);
  });

  test('a new draft previews after Pinned and an edited draft replaces its section in place', () => {
    const draft = section('draft', { filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, states: ['running'] } });
    const existing = section('existing', { filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, states: ['unread'] } });
    const visibleNew = resolveVisibleSidebarSections({
      sections: [{ kind: 'builtin', id: 'chats' }, { kind: 'builtin', id: 'pinned' }, existing, { kind: 'builtin', id: 'projects' }],
      hiddenSections: [],
      draft,
      draftIsNew: true,
      show: { chats: true, pinned: true, work: true },
      keepWorkInPlace: false,
      keepPinnedInPlace: true,
      customSections: true,
    });
    expect(visibleNew.map((entry) => (entry.kind === 'custom' ? `${entry.section.id}:${entry.preview}` : entry.kind))).toEqual([
      'chats', 'pinned', 'draft:true', 'existing:false', 'projects',
    ]);
  });
});
