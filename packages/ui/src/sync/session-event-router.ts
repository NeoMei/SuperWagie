import type { SessionPatch, SyncEvent } from "@/lib/opencode/events"
import type { Session } from "@/lib/opencode/model"
import { compact } from "@/lib/opencode/model"
import {
  isGlobalSessionRecencyOnlyUpdate,
  mergeSessionDirectoryMetadata,
  useGlobalSessionsStore,
  type GlobalSessionMutation,
} from "@/stores/useGlobalSessionsStore"
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from "@/lib/runtime-switch"
import { streamPerfCount, streamPerfMark } from "@/stores/utils/streamDebug"
import { stripSessionDiffSnapshots } from "./sanitize"
import { shouldSkipStaleSessionEvent } from "./session-event-freshness"

/**
 * Upstream holds back a running session's spend and recency for a moment: the global list is not
 * republished on every patch, and readers that show it lay the held-back update over the record
 * (lib/guests/workspace.ts). The session's next structural change, or its settling, publishes it.
 */
export type DeferredGlobalSessionUpdate = {
  runtimeKey: string
  base: Session
  updated: number | undefined
  cost: Session["cost"]
  tokens: Session["tokens"]
}

type PendingGlobalSessionUpdate = { runtimeKey: string; base: Session; session: Session }

const sameSpend = (left: Pick<Session, "cost" | "tokens">, right: Pick<Session, "cost" | "tokens">): boolean => (
  left.cost === right.cost && (left.tokens === right.tokens || JSON.stringify(left.tokens ?? null) === JSON.stringify(right.tokens ?? null))
)

export const withDeferredGlobalUpdate = (current: Session, deferred: DeferredGlobalSessionUpdate | undefined): Session => {
  if (!deferred) return current
  const spendStillOurs = current === deferred.base || sameSpend(current, deferred.base)
  const applySpend = spendStillOurs && !sameSpend(current, deferred)
  const updated = deferred.updated !== undefined && deferred.updated > (current.time?.updated ?? 0) ? deferred.updated : null
  if (!applySpend && updated === null) return current
  const next: Session = { ...current }
  if (applySpend) {
    next.cost = deferred.cost
    next.tokens = deferred.tokens
  }
  if (updated !== null) next.time = { ...current.time, updated }
  return next
}

const deferredUpdateOf = (update: PendingGlobalSessionUpdate): DeferredGlobalSessionUpdate => ({
  runtimeKey: update.runtimeKey,
  base: update.base,
  updated: update.session.time?.updated,
  cost: update.session.cost,
  tokens: update.session.tokens,
})

const pendingGlobalSessionUpdates = new Map<string, PendingGlobalSessionUpdate>()

const deferredListeners = new Set<() => void>()
let deferredSnapshot: ReadonlyMap<string, DeferredGlobalSessionUpdate> | null = new Map()

const noteDeferredChange = (): void => {
  deferredSnapshot = null
  for (const listener of deferredListeners) listener()
}

export const readDeferredGlobalUpdates = (): ReadonlyMap<string, DeferredGlobalSessionUpdate> => {
  if (deferredSnapshot) return deferredSnapshot
  const runtimeKey = getRuntimeKey()
  const next = new Map<string, DeferredGlobalSessionUpdate>()
  for (const [sessionId, update] of pendingGlobalSessionUpdates) {
    if (update.runtimeKey === runtimeKey) next.set(sessionId, deferredUpdateOf(update))
  }
  deferredSnapshot = next
  return next
}

export const subscribeDeferredGlobalUpdates = (listener: () => void): (() => void) => {
  deferredListeners.add(listener)
  return () => { deferredListeners.delete(listener) }
}

const dropPendingGlobalSessionUpdate = (sessionId: string): void => {
  if (pendingGlobalSessionUpdates.delete(sessionId)) noteDeferredChange()
}

const clearPendingGlobalSessionUpdates = (): void => {
  pendingGlobalSessionUpdates.clear()
  noteDeferredChange()
}

const scheduleGlobalSessionUpdate = (base: Session, session: Session): void => {
  pendingGlobalSessionUpdates.set(session.id, { runtimeKey: getRuntimeKey(), base, session })
  noteDeferredChange()
  streamPerfCount("ui.global_sessions.event_update_deferred")
}

subscribeRuntimeEndpointWillChange(clearPendingGlobalSessionUpdates)

/**
 * Applies a session patch to the global list's own record.
 *
 * The global list holds whole sessions (the sidebar renders them), while the
 * event stream only reports what changed. The record already in the store is
 * the authoritative base to patch — an event carrying a partial session would
 * otherwise erase the fields it does not mention.
 */
const applyPatch = (session: Session, patch: SessionPatch): Session => {
  const next: Session = { ...session }
  if (patch.title !== undefined) next.title = patch.title
  if (patch.directory !== undefined) next.directory = patch.directory
  if (patch.projectID !== undefined) next.projectID = patch.projectID
  if (patch.agent !== undefined) next.agent = patch.agent
  if (patch.model !== undefined) next.model = patch.model
  if (patch.cost !== undefined) next.cost = patch.cost
  if (patch.tokens !== undefined) next.tokens = patch.tokens
  if (patch.permissions !== undefined) next.permissions = patch.permissions
  // OpenChamber's metadata broadcasts (in work, recap, goal) replace the whole
  // object; without this the sidebar saw them only on its next full reload.
  if (patch.metadata !== undefined) next.metadata = patch.metadata
  if (patch.outcome !== undefined) next.outcome = patch.outcome
  if (patch.subpath === null) delete next.subpath
  else if (patch.subpath !== undefined) next.subpath = patch.subpath
  if (patch.revert === null) delete next.revert
  else if (patch.revert !== undefined) next.revert = patch.revert
  if (patch.time) {
    const { archived, ...rest } = patch.time
    next.time = compact({ ...session.time, ...rest, archived: archived ?? session.time.archived })
  }
  return next
}

export const applySessionEventsToGlobalSessions = (payloads: readonly SyncEvent[]): void => {
  if (payloads.length === 0) return
  const runtimeKey = getRuntimeKey()
  const store = useGlobalSessionsStore.getState()
  const overlay = new Map(store.entityById)
  const mutations: GlobalSessionMutation[] = []
  let flushedRecency = false

  const appendUpsert = (session: Session): void => {
    const existing = overlay.get(session.id) ?? null
    const merged = mergeSessionDirectoryMetadata(session, existing)
    overlay.set(session.id, merged)
    mutations.push({ type: "upsert", session: merged })
  }

  for (const payload of payloads) {
    if (payload.type === "session.idle" || payload.type === "session.error") {
      const { sessionID } = payload.properties
      const update = pendingGlobalSessionUpdates.get(sessionID)
      dropPendingGlobalSessionUpdate(sessionID)
      if (!update || update.runtimeKey !== runtimeKey) continue
      const currentSession = overlay.get(sessionID) ?? null
      if (!currentSession) continue
      const session = withDeferredGlobalUpdate(currentSession, deferredUpdateOf(update))
      if (
        session === currentSession
        || shouldSkipStaleSessionEvent(currentSession, session)
        || !isGlobalSessionRecencyOnlyUpdate(currentSession, session)
      ) continue
      appendUpsert(session)
      flushedRecency = true
      continue
    }

    if (payload.type === "session.created") {
      const session = stripSessionDiffSnapshots(payload.properties.info)
      const currentSession = overlay.get(session.id) ?? null
      if (!shouldSkipStaleSessionEvent(currentSession, session)) appendUpsert(session)
      continue
    }

    if (payload.type === "session.patched") {
      const { sessionID, patch } = payload.properties
      const currentSession = overlay.get(sessionID) ?? null
      // Nothing to patch: the global list has never seen this session, and a
      // partial patch cannot stand in for the record it is missing.
      if (!currentSession) continue
      const pending = pendingGlobalSessionUpdates.get(sessionID)
      const base = withDeferredGlobalUpdate(currentSession, pending?.runtimeKey === runtimeKey ? deferredUpdateOf(pending) : undefined)
      const session = stripSessionDiffSnapshots(applyPatch(base, patch))
      if (shouldSkipStaleSessionEvent(currentSession, session)) continue
      if (isGlobalSessionRecencyOnlyUpdate(currentSession, session)) {
        scheduleGlobalSessionUpdate(currentSession, session)
      } else {
        dropPendingGlobalSessionUpdate(sessionID)
        appendUpsert(session)
        streamPerfCount("ui.global_sessions.event_update_immediate")
      }
      continue
    }

    if (payload.type === "session.deleted") {
      const { sessionID } = payload.properties
      dropPendingGlobalSessionUpdate(sessionID)
      overlay.delete(sessionID)
      mutations.push({ type: "remove", sessionId: sessionID })
    }
  }

  if (mutations.length === 0 || runtimeKey !== getRuntimeKey()) return
  if (flushedRecency) streamPerfMark("global_sessions.event_update_flush")
  store.applySessionMutations(mutations)
  streamPerfCount("ui.global_sessions.event_update_publication")
}

export const applySessionEventToGlobalSessions = (payload: SyncEvent): void => {
  applySessionEventsToGlobalSessions([payload])
}

