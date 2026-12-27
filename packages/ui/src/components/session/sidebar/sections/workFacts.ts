import { z } from 'zod';
import type { Session } from '@/lib/opencode/model';
import { getLinkedIssues, isLinkedChange } from '@/lib/linkedIssues';
import { getSessionGoal } from '@/lib/sessionGoalMetadata';
import { isLeadSession } from '@/lib/sessionLead';
import { getSessionPinList, isSessionPinned } from '@/lib/sessionPins';
import { getSessionWork, isDoneSuggested, isWaitingOnYou } from '@/lib/sessionWorkMetadata';
import { DEFAULT_PIN_LIST, type SidebarWorkFacts } from '@/lib/sidebarSections';
import type { WorktreeMetadata } from '@/types/worktree';

export type SidebarWorkRef = {
  key: string;
  rootSessionId: string;
  projectId: string | null;
  chat?: boolean;
  worktree?: WorktreeMetadata | null;
  groupLabel?: string;
  groupBranch?: string | null;
  inSpace?: boolean;
};

export type SidebarLiveFacts = {
  activeIds: ReadonlySet<string>;
  blockingIds: ReadonlySet<string>;
  unreadIds: ReadonlySet<string>;
  failedIds: ReadonlySet<string>;
};

const scheduledRunSchema = z.object({ openchamber: z.object({ kind: z.literal('scheduled') }) });

type SessionRecordFacts = {
  work: 'open' | 'done' | null;
  looksDone: boolean;
  waitingOnYou: boolean;
  lead: boolean;
  scheduled: boolean;
  pin: string | null;
  openGoal: boolean;
  hasChange: boolean;
  hasIssue: boolean;
  hasTrackerItem: boolean;
};

const recordFactsCache = new WeakMap<Session, SessionRecordFacts>();

const recordFacts = (session: Session): SessionRecordFacts => {
  const cached = recordFactsCache.get(session);
  if (cached) return cached;
  const links = getLinkedIssues(session);
  const goal = getSessionGoal(session);
  const facts: SessionRecordFacts = {
    work: getSessionWork(session)?.state ?? null,
    looksDone: isDoneSuggested(session),
    waitingOnYou: isWaitingOnYou(session),
    lead: isLeadSession(session),
    scheduled: scheduledRunSchema.safeParse(session.metadata).success,
    pin: getSessionPinList(session),
    openGoal: goal !== null && goal.status !== 'complete',
    hasChange: links.some(isLinkedChange),
    hasIssue: links.some((link) => !isLinkedChange(link) && link.kind !== 'tracker'),
    hasTrackerItem: links.some((link) => link.kind === 'tracker'),
  };
  recordFactsCache.set(session, facts);
  return facts;
};

export const EMPTY_SIDEBAR_LIVE_FACTS: SidebarLiveFacts = {
  activeIds: new Set(),
  blockingIds: new Set(),
  unreadIds: new Set(),
  failedIds: new Set(),
};

type FactsContext = {
  sessionById: ReadonlyMap<string, Session>;
  childrenMap: ReadonlyMap<string, readonly Session[]>;
  runKeyBySessionId: ReadonlyMap<string, string>;
  live: SidebarLiveFacts;
  planSessionIds: ReadonlySet<string>;
  planKnownProjectIds?: ReadonlySet<string>;
  folderIdBySessionId: ReadonlyMap<string, string>;
  pinnedSessionIds?: ReadonlySet<string>;
  doneHintEnabled: boolean;
};

const collectWorkSessions = (rootSessionId: string, context: FactsContext) => {
  const all: Session[] = [];
  const root = context.sessionById.get(rootSessionId);
  const stack: Session[] = root ? [root] : [];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const session = stack.pop();
    if (!session || seen.has(session.id)) continue;
    seen.add(session.id);
    all.push(session);
    for (const child of context.childrenMap.get(session.id) ?? []) stack.push(child);
  }
  return { all, top: all.filter((session) => !session.parentID) };
};

export const buildSidebarWorkFacts = (ref: SidebarWorkRef, context: FactsContext): SidebarWorkFacts => {
  const { all, top } = collectWorkSessions(ref.rootSessionId, context);
  const root = context.sessionById.get(ref.rootSessionId) ?? null;
  const hasPlan = all.some((session) => context.planSessionIds.has(session.id));
  const planKnown = ref.projectId !== null && context.planKnownProjectIds?.has(ref.projectId) === true;
  const topFacts = top.map(recordFacts);
  const inWork = topFacts.some((facts) => facts.work === 'open');
  let kind: SidebarWorkFacts['kind'] = 'session';
  if (ref.inSpace) kind = 'space';
  else if (ref.worktree) kind = 'worktree';
  else if (context.runKeyBySessionId.has(ref.rootSessionId)) kind = 'run';

  const pins = new Set<string>();
  const rootFacts = root ? recordFacts(root) : null;
  if (rootFacts?.pin !== null && rootFacts?.pin !== undefined) {
    pins.add(rootFacts.pin);
  } else if (root && context.pinnedSessionIds && isSessionPinned(context.pinnedSessionIds, root.directory, root.id)) {
    pins.add(DEFAULT_PIN_LIST);
  }

  return {
    kind,
    lead: topFacts.some((facts) => facts.lead),
    scheduled: topFacts.some((facts) => facts.scheduled),
    projectId: ref.projectId,
    folderId: context.folderIdBySessionId.get(ref.rootSessionId) ?? null,
    pins: [...pins],
    inWork,
    done: !inWork && topFacts.some((facts) => facts.work === 'done'),
    running: all.some((session) => context.live.activeIds.has(session.id)),
    needsAnswer: all.some((session) => context.live.blockingIds.has(session.id)),
    waitingOnYou: top.some((session) => !context.live.activeIds.has(session.id) && recordFacts(session).waitingOnYou),
    unread: top.some((session) => context.live.unreadIds.has(session.id)),
    failed: top.some((session) => context.live.failedIds.has(session.id)),
    looksDone: context.doneHintEnabled && topFacts.some((facts) => facts.looksDone),
    hasPr: ref.worktree?.kind === 'pr' || topFacts.some((facts) => facts.hasChange),
    hasIssue: topFacts.some((facts) => facts.hasIssue),
    hasTrackerItem: topFacts.some((facts) => facts.hasTrackerItem),
    hasPlan,
    planKnown,
    hasGoal: topFacts.some((facts) => facts.openGoal),
    lastActivityAt: all.reduce((latest, session) => Math.max(latest, session.time.updated), 0),
    texts: [
      ...top.map((session) => session.title ?? ''),
      ...(ref.groupLabel ? [ref.groupLabel] : []),
      ...(ref.groupBranch ? [ref.groupBranch] : []),
    ],
  };
};
