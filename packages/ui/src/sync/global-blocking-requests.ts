import { create } from 'zustand';
import type { SyncEvent } from '@/lib/opencode/events';
import { normalizeProjectPath } from '@/lib/projectResolution';
import type { FormField, FormRequest, PermissionRequest } from '@/lib/opencode/model';
import { formAnswerableSchema, type HostSessionStatusSnapshot } from '@/lib/opencode/session-status';
import { isSpaceDirectory } from '@/lib/spaces/space-route';

// Cross-directory index of permission requests and forms still waiting for an
// answer. Directory stores remain the source for open directories; this index
// exists for the ones that are never bootstrapped, whose pending requests
// would otherwise be invisible to the tray and to any surface that does not
// mount a row for them.
export type BlockingPermissionRequest = Pick<PermissionRequest, 'id' | 'sessionID' | 'action' | 'resources' | 'save' | 'message'>;
export type BlockingFormRequest = Pick<FormRequest, 'id' | 'sessionID' | 'title' | 'metadata'> & { fields?: FormField[] };
/**
 * A page an agent showed that waits for the user's answer (render.page with
 * awaitAnswer). It blocks the agent like a form, so every surface shows it as
 * one, but it is answered on the page in the chat: it is kept apart from
 * forms so nothing tries to answer it as a form. `id` is the tool call id.
 */
type BlockingPageRequest = { id: string; sessionID: string; title: string };

export type PendingBlockingRequests = {
  directory: string;
  permissions: readonly BlockingPermissionRequest[];
  forms: readonly BlockingFormRequest[];
  pages: readonly BlockingPageRequest[];
};

type GlobalBlockingRequestsState = {
  bySession: ReadonlyMap<string, PendingBlockingRequests>;
};

const EMPTY: readonly never[] = [];
type WaitingPageEvent = Extract<SyncEvent, { type: 'openchamber.page-waiting' | 'openchamber.page-settled' | 'session.deleted' }>;
const settledRequests = new Map<string, number>();
let settledCount = 0;
const settledKey = (kind: 'permissions' | 'forms', sessionId: string, requestId: string): string => `${kind}:${sessionId}:${requestId}`;
const markSettled = (key: string): void => {
  settledRequests.set(key, ++settledCount);
};
const pageSnapshotObservers = new Set<(event: WaitingPageEvent) => void>();

const recordWaitingPageEvent = (event: WaitingPageEvent): void => {
  for (const observer of pageSnapshotObservers) observer(event);
};

export const useGlobalBlockingRequestsStore = create<GlobalBlockingRequestsState>(() => ({
  bySession: new Map(),
}));

/** Whether a page or a secret card in this session waits for the user's answer. */
export const useIsPageWaiting = (sessionId: string | null | undefined, pageId?: string): boolean => (
  useGlobalBlockingRequestsStore((state) => {
    const pages = sessionId ? state.bySession.get(sessionId)?.pages ?? EMPTY : EMPTY;
    return pageId ? pages.some((page) => page.id === pageId) : pages.length > 0;
  })
);

/**
 * The pages that stopped waiting between two states of the index, as
 * `sessionID:pageID`: answered, settled by the host's snapshot after a missed
 * end, or gone with their session.
 */
export const settledPageKeys = (
  previous: ReadonlyMap<string, PendingBlockingRequests>,
  next: ReadonlyMap<string, PendingBlockingRequests>,
): string[] => {
  const settled: string[] = [];
  for (const [sessionId, entry] of previous) {
    if (entry.pages.length === 0) continue;
    const remaining = next.get(sessionId)?.pages;
    if (remaining === entry.pages) continue;
    const kept = new Set(remaining?.map((page) => page.id));
    for (const page of entry.pages) if (!kept.has(page.id)) settled.push(`${sessionId}:${page.id}`);
  }
  return settled;
};

export const resetGlobalBlockingRequests = (): void => {
  settledRequests.clear();
  settledCount = 0;
  pageSnapshotObservers.clear();
  useGlobalBlockingRequestsStore.setState({ bySession: new Map() });
};

const normalizeDirectory = (directory: string): string => normalizeProjectPath(directory) ?? directory;

const toBlockingPermission = ({ id, sessionID, action, resources, save, message }: PermissionRequest): BlockingPermissionRequest => (
  { id, sessionID, action, resources, save, ...(message !== undefined ? { message } : {}) }
);
const toBlockingForm = ({ id, sessionID, title, fields, metadata }: FormRequest): BlockingFormRequest => (
  { id, sessionID, title, ...formAnswerableSchema.parse({ fields, metadata }) }
);

/**
 * Returns the list with the request added or replaced, or null when nothing
 * changed. OpenCode re-sends an unanswered ask, and the projection above makes
 * a fresh object every time, so equality is by value: an identical repeat must
 * not publish a new store snapshot to every subscriber.
 */
const upsertRequest = <T extends { id: string }>(list: readonly T[], request: T): readonly T[] | null => {
  const index = list.findIndex((entry) => entry.id === request.id);
  if (index === -1) return [...list, request];
  if (JSON.stringify(list[index]) === JSON.stringify(request)) return null;
  const next = [...list];
  next[index] = request;
  return next;
};

/** Returns the list without the request, or null when nothing changed. A missing id settles the whole kind. */
const withoutRequest = <T extends { id: string }>(list: readonly T[], requestId: string | undefined): readonly T[] | null => {
  if (!requestId) return list.length === 0 ? null : EMPTY;
  const next = list.filter((entry) => entry.id !== requestId);
  return next.length === list.length ? null : next;
};

type Draft = Map<string, PendingBlockingRequests>;

type BlockingRequest =
  | { kind: 'permission'; request: BlockingPermissionRequest }
  | { kind: 'form'; request: BlockingFormRequest }
  | { kind: 'page'; request: BlockingPageRequest };

class Reducer {
  private draft: Draft | null = null;

  constructor(private readonly state: GlobalBlockingRequestsState) {}

  current(sessionId: string): PendingBlockingRequests | undefined {
    return (this.draft ?? this.state.bySession).get(sessionId);
  }

  write(sessionId: string, entry: PendingBlockingRequests): void {
    this.draft ??= new Map(this.state.bySession);
    if (entry.permissions.length === 0 && entry.forms.length === 0 && entry.pages.length === 0) this.draft.delete(sessionId);
    else this.draft.set(sessionId, entry);
  }

  ask(directory: string, sessionId: string, request: BlockingRequest): boolean {
    const existing = this.current(sessionId) ?? { directory, permissions: EMPTY, forms: EMPTY, pages: EMPTY };
    const permissions = request.kind === 'permission' ? upsertRequest(existing.permissions, request.request) : null;
    const forms = request.kind === 'form' ? upsertRequest(existing.forms, request.request) : null;
    const pages = request.kind === 'page' ? upsertRequest(existing.pages, request.request) : null;
    if (!permissions && !forms && !pages && existing.directory === directory) return false;
    this.write(sessionId, {
      directory,
      permissions: permissions ?? existing.permissions,
      forms: forms ?? existing.forms,
      pages: pages ?? existing.pages,
    });
    return true;
  }

  settle(kind: 'permissions' | 'forms' | 'pages', sessionId: string, requestId: string | undefined): void {
    const existing = this.current(sessionId);
    if (!existing) return;
    const remaining = withoutRequest<{ id: string }>(existing[kind], requestId);
    if (remaining) this.write(sessionId, { ...existing, [kind]: remaining });
  }

  remove(sessionId: string): void {
    const existing = this.current(sessionId);
    if (!existing) return;
    this.write(sessionId, { ...existing, permissions: EMPTY, forms: EMPTY, pages: EMPTY });
  }

  publish(): void {
    if (this.draft) useGlobalBlockingRequestsStore.setState({ bySession: this.draft });
  }
}

export const settleBlockingRequest = (kind: 'permissions' | 'forms', sessionId: string, requestId: string): void => {
  markSettled(settledKey(kind, sessionId, requestId));
  const reducer = new Reducer(useGlobalBlockingRequestsStore.getState());
  reducer.settle(kind, sessionId, requestId);
  reducer.publish();
};

/** Applies request lifecycle events for one directory. Other event types are ignored cheaply. */
export const applyGlobalBlockingRequestEvents = (rawDirectory: string, payloads: readonly SyncEvent[]): void => {
  if (payloads.length === 0) return;
  const directory = normalizeDirectory(rawDirectory);
  const reducer = new Reducer(useGlobalBlockingRequestsStore.getState());

  for (const payload of payloads) {
    switch (payload.type) {
      case 'permission.asked': {
        const request = payload.properties;
        if (!request.sessionID || !request.id) continue;
        settledRequests.delete(settledKey('permissions', request.sessionID, request.id));
        reducer.ask(directory, request.sessionID, { kind: 'permission', request: toBlockingPermission(request) });
        continue;
      }
      case 'form.created': {
        const { form } = payload.properties;
        if (!form.sessionID || !form.id) continue;
        settledRequests.delete(settledKey('forms', form.sessionID, form.id));
        reducer.ask(directory, form.sessionID, { kind: 'form', request: toBlockingForm(form) });
        continue;
      }
      case 'permission.replied': {
        const { sessionID, requestID } = payload.properties;
        if (sessionID && requestID) markSettled(settledKey('permissions', sessionID, requestID));
        if (sessionID) reducer.settle('permissions', sessionID, requestID);
        continue;
      }
      case 'form.settled': {
        const { sessionID, formID } = payload.properties;
        if (sessionID && formID) markSettled(settledKey('forms', sessionID, formID));
        if (sessionID) reducer.settle('forms', sessionID, formID);
        continue;
      }
      case 'session.deleted': {
        recordWaitingPageEvent(payload);
        const { sessionID } = payload.properties;
        if (sessionID) reducer.remove(sessionID);
        continue;
      }
      default:
        continue;
    }
  }

  reducer.publish();
};

export const watchListedForms = (directory: string): ((listed: readonly FormRequest[], addUnmarked?: boolean) => void) => {
  const settledBeforeRead = settledCount;
  const before = useGlobalBlockingRequestsStore.getState().bySession;
  const changedInGap = (form: FormRequest): boolean => {
    const held = useGlobalBlockingRequestsStore.getState().bySession.get(form.sessionID)?.forms.find(({ id }) => id === form.id);
    return held !== undefined && before.get(form.sessionID)?.forms.includes(held) === true
      && JSON.stringify(held) !== JSON.stringify(toBlockingForm(form));
  };
  return (listed, addUnmarked) => applyGlobalBlockingRequestEvents(directory, listed
    .filter((form) => {
      const settledAt = settledRequests.get(settledKey('forms', form.sessionID, form.id));
      return settledAt === undefined ? addUnmarked || changedInGap(form) : settledAt <= settledBeforeRead;
    })
    .map((form) => ({ type: 'form.created', properties: { form } })));
};

export const settleAbsentBlockingRequests = (
  rawDirectory: string,
  kind: 'permissions' | 'forms',
  coveredSessionIds: Iterable<string>,
  beforeRead: ReadonlyMap<string, PendingBlockingRequests>,
  live: Readonly<Record<string, ReadonlyArray<{ id: string }> | undefined>>,
): void => {
  const directory = normalizeDirectory(rawDirectory);
  const reducer = new Reducer(useGlobalBlockingRequestsStore.getState());
  for (const sessionId of coveredSessionIds) {
    const indexed = beforeRead.get(sessionId);
    if (indexed?.directory !== directory) continue;
    for (const request of indexed[kind]) {
      if (live[sessionId]?.some((entry) => entry.id === request.id)) continue;
      markSettled(settledKey(kind, sessionId, request.id));
      reducer.settle(kind, sessionId, request.id);
    }
  }
  reducer.publish();
};

/**
 * Applies the server's announcement that a page an agent showed started or
 * stopped waiting for the user's answer. The server names the session's
 * directory when it knows it; otherwise `resolveDirectory` finds it, and a
 * page whose session this client cannot place is left out until the next
 * seed.
 */
export const applyWaitingPageEvent = (
  event: Extract<SyncEvent, { type: 'openchamber.page-waiting' | 'openchamber.page-settled' }>,
  resolveDirectory: (sessionId: string) => string | null,
): void => {
  recordWaitingPageEvent(event);
  const reducer = new Reducer(useGlobalBlockingRequestsStore.getState());
  if (event.type === 'openchamber.page-settled') {
    reducer.settle('pages', event.properties.sessionID, event.properties.pageID);
  } else {
    const { sessionID, page } = event.properties;
    const directory = event.properties.directory ?? resolveDirectory(sessionID);
    if (!directory) return;
    reducer.ask(normalizeDirectory(directory), sessionID, { kind: 'page', request: { id: page.id, sessionID, title: page.title } });
  }
  reducer.publish();
};

/**
 * The host owns page waits directly, unlike permissions and forms forwarded
 * from OpenCode. Its complete pending map can clear pages after a missed end
 * event. Overlay events received during the read, including settlements whose
 * ask was missed, so a delayed response cannot bring an answered page back.
 * Only this in-flight read retains those mutations.
 */
export const readHostBlockingRequestsSnapshot = async (
  read: () => Promise<HostSessionStatusSnapshot | null>,
  resolveDirectory: (sessionId: string) => string | null,
): Promise<HostSessionStatusSnapshot | null> => {
  const changes = new Map<string, Map<string, BlockingPageRequest | null> | null>();
  const observe = (event: WaitingPageEvent): void => {
    const sessionId = event.properties.sessionID;
    if (event.type === 'session.deleted') {
      changes.set(sessionId, null);
      return;
    }
    const pages = changes.get(sessionId) ?? new Map<string, BlockingPageRequest | null>();
    if (event.type === 'openchamber.page-settled') pages.set(event.properties.pageID, null);
    else pages.set(event.properties.page.id, { id: event.properties.page.id, sessionID: sessionId, title: event.properties.page.title });
    changes.set(sessionId, pages);
  };
  pageSnapshotObservers.add(observe);
  try {
    const snapshot = await read();
    if (!snapshot || !pageSnapshotObservers.has(observe)) return null;
    // Omitted pending is unsupported, not an authoritative empty map.
    if (!snapshot.pending) return snapshot;
    const pending = snapshot.pending;
    const state = useGlobalBlockingRequestsStore.getState();
    const reducer = new Reducer(state);
    const sessionIds = new Set([...state.bySession.keys(), ...Object.keys(pending), ...changes.keys()]);
    for (const sessionId of sessionIds) {
      if (changes.get(sessionId) === null) continue;
      const current = state.bySession.get(sessionId);
      const directory = current?.directory ?? resolveDirectory(sessionId);
      // The host snapshot says nothing about waits owned by a space server.
      if (!directory || isSpaceDirectory(directory)) continue;
      const entry = pending[sessionId];
      const pagesById = new Map((entry?.pages ?? EMPTY).map(page => [page.id, page]));
      for (const [id, page] of changes.get(sessionId) ?? []) {
        if (page) pagesById.set(id, page);
        else pagesById.delete(id);
      }
      const pages = [...pagesById.values()];
      if (current && JSON.stringify(current.pages) === JSON.stringify(pages)) continue;
      const permissions = current?.permissions ?? (entry?.permissions ?? EMPTY)
        .filter((request) => !settledRequests.has(settledKey('permissions', sessionId, request.id)));
      const forms = current?.forms ?? (entry?.forms ?? EMPTY)
        .filter((request) => !settledRequests.has(settledKey('forms', sessionId, request.id)));
      if (!current && permissions.length === 0 && forms.length === 0 && pages.length === 0) continue;
      reducer.write(sessionId, { directory: normalizeDirectory(directory), permissions, forms, pages });
    }
    reducer.publish();
    return snapshot;
  } finally {
    pageSnapshotObservers.delete(observe);
  }
};
