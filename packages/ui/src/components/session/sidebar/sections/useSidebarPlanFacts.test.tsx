import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { installHookTestDom } from '../test-utils/testDom';
import { EMPTY_PROJECT_CONTEXT_ENTRY, useProjectContextStore } from '@/stores/useProjectContextStore';
import { resolveProjectContextId, type ProjectRef } from '@/lib/projectContextApi';
import { EMPTY_SIDEBAR_SECTION_FILTER, matchesSidebarSectionFilter, type SidebarSectionFilter } from '@/lib/sidebarSections';
import type { Session } from '@/lib/opencode/model';
import { buildSidebarWorkFacts, EMPTY_SIDEBAR_LIVE_FACTS } from './workFacts';
import { useSidebarPlanKnownProjects, useSidebarPlanSessions } from './useSidebarLiveFacts';

const project: ProjectRef = { id: 'sidebar-project', path: '/fixture/project' };
const projects: readonly ProjectRef[] = [project];
const disabledProjects: readonly ProjectRef[] = [];
const contextId = resolveProjectContextId(project);
const linkedPlan = {
  id: 'plan', file: 'plan.md', title: 'Plan', createdAt: 1, pinned: false,
  session: { sessionId: 'session', linkedAt: 1 },
};
const session: Session = {
  id: 'session', projectID: 'p', directory: project.path, title: 'Work', cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
};
const notPlan: SidebarSectionFilter = {
  ...EMPTY_SIDEBAR_SECTION_FILTER,
  exclude: { ...EMPTY_SIDEBAR_SECTION_FILTER, links: ['plan'] },
};

let dom: ReturnType<typeof installHookTestDom>;
let root: ReturnType<typeof createRoot>;
type PlanFacts = { sessionIds: ReturnType<typeof useSidebarPlanSessions>; knownProjectIds: ReturnType<typeof useSidebarPlanKnownProjects> };
let result: PlanFacts;

function Harness({ covered = projects }: { covered?: readonly ProjectRef[] }) {
  result = { sessionIds: useSidebarPlanSessions(covered), knownProjectIds: useSidebarPlanKnownProjects(covered) };
  return null;
}

const matchesNotPlan = (projectId: string | null = project.id) => matchesSidebarSectionFilter(
  notPlan,
  buildSidebarWorkFacts({ key: 'session:session', rootSessionId: session.id, projectId }, {
    sessionById: new Map([[session.id, session]]),
    childrenMap: new Map(),
    runKeyBySessionId: new Map(),
    live: EMPTY_SIDEBAR_LIVE_FACTS,
    planSessionIds: result.sessionIds,
    planKnownProjectIds: result.knownProjectIds,
    folderIdBySessionId: new Map(),
    doneHintEnabled: true,
  }),
  3,
);

async function setEntry(overrides: Partial<typeof EMPTY_PROJECT_CONTEXT_ENTRY>) {
  await act(async () => {
    useProjectContextStore.setState({
      entries: { [contextId]: { ...EMPTY_PROJECT_CONTEXT_ENTRY, ...overrides } },
    });
  });
}

beforeEach(() => {
  dom = installHookTestDom();
  root = createRoot(dom.container);
  useProjectContextStore.getState().reset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.restore();
  useProjectContextStore.getState().reset();
});

test('Not Plan withholds sessions until plansLoaded is true and excludes linked sessions once loaded', async () => {
  const realLoad = useProjectContextStore.getState().load;
  const requested: { id: string; force?: boolean }[] = [];
  useProjectContextStore.setState({
    load: async (ref, options) => { requested.push({ id: ref.id, force: options?.force }); },
  });
  try {
    await act(async () => root.render(<Harness covered={disabledProjects} />));
    expect(matchesNotPlan()).toBe(false);

    await setEntry({ loaded: true, plansLoaded: false });
    await act(async () => root.render(<Harness covered={projects} />));
    expect(matchesNotPlan()).toBe(false);
    await act(async () => { await Promise.resolve(); });
    expect(requested).toEqual([{ id: project.id, force: true }]);

    await setEntry({ loaded: true, plansLoaded: true, plans: [linkedPlan] });
    expect(matchesNotPlan()).toBe(false);

    await setEntry({ loaded: true, plansLoaded: true, plans: [] });
    expect(matchesNotPlan()).toBe(true);
    expect(matchesNotPlan(null)).toBe(false);
  } finally {
    useProjectContextStore.setState({ load: realLoad });
  }
});
