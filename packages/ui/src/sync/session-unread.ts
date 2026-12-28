// ---------------------------------------------------------------------------
// Unread sessions: a turn that finished and nobody has looked at yet.
//
// OpenCode owns the state. Its session record carries `time.idle`, when the
// last turn ended, and `time.viewed`, a monotone watermark of the last idle
// transition a viewer saw. A session is unread while the turn that ended last
// is newer than the watermark. Because the record lives in OpenCode's database
// the mark survives restarts, and every client of the server sees the same one:
// a view recorded on the phone clears it on the desktop through the
// `session.viewed` event.
// ---------------------------------------------------------------------------

import { useCallback, useSyncExternalStore } from "react"
import { compact, type Message, type Session } from "@/lib/opencode/model"
import { opencodeClient } from "@/lib/opencode/client"
import { captureRuntimeInstance, getRuntimeKey } from "@/lib/runtime-switch"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { z } from 'zod'
import { patchSessionMetadata } from './session-actions'

const manualUnreadSchema = z.object({ openchamber: z.object({ manualUnread: z.literal(true) }) })
const namespaceSchema = z.object({ openchamber: z.record(z.string(), z.json()) })
export const hasManualUnread = (session: Session | undefined): boolean => (
  Boolean(session) && manualUnreadSchema.safeParse(session?.metadata).success
)

export type UnreadBoundary = {
  previousViewed: number | undefined
  idle: number
  scrollPending: boolean
}

const unreadBoundaries = new Map<string, UnreadBoundary>()
const boundaryListeners = new Set<() => void>()

const boundaryKey = (sessionId: string, runtimeKey = getRuntimeKey()): string => (
  JSON.stringify([runtimeKey, sessionId])
)

const notifyBoundaryListeners = (): void => {
  for (const listener of boundaryListeners) listener()
}

const subscribeBoundary = (listener: () => void): (() => void) => {
  boundaryListeners.add(listener)
  return () => boundaryListeners.delete(listener)
}

export const rememberUnreadBoundary = (
  sessionId: string,
  boundary: Omit<UnreadBoundary, "scrollPending"> & { scrollPending?: boolean },
): void => {
  const key = boundaryKey(sessionId)
  unreadBoundaries.set(key, {
    previousViewed: boundary.previousViewed,
    idle: boundary.idle,
    scrollPending: boundary.scrollPending ?? true,
  })
  notifyBoundaryListeners()
}

export const getSessionUnreadBoundary = (sessionId: string | null | undefined): UnreadBoundary | null => {
  if (!sessionId) return null
  return unreadBoundaries.get(boundaryKey(sessionId)) ?? null
}

export const consumeSessionUnreadScroll = (sessionId: string): UnreadBoundary | null => {
  const key = boundaryKey(sessionId)
  const existing = unreadBoundaries.get(key)
  if (!existing || !existing.scrollPending) return null
  const updated = { ...existing, scrollPending: false }
  unreadBoundaries.set(key, updated)
  return updated
}

export const clearSessionUnreadBoundary = (sessionId: string | null | undefined): void => {
  if (!sessionId) return
  if (unreadBoundaries.delete(boundaryKey(sessionId))) {
    notifyBoundaryListeners()
  }
}

export const useSessionUnreadBoundary = (sessionId: string | null | undefined): UnreadBoundary | null => (
  useSyncExternalStore(
    subscribeBoundary,
    useCallback(() => getSessionUnreadBoundary(sessionId), [sessionId]),
    () => null,
  )
)

/**
 * Picks the first message that arrived after the previous viewed watermark, so
 * an opened unread session can draw a "New messages" divider right above it.
 * Falls back to the latest assistant (or latest visible) message when there
 * was no prior watermark or timestamps cannot split the transcript.
 */
export const findFirstUnreadMessageId = (
  messages: readonly { info: Message }[],
  boundary: Pick<UnreadBoundary, "previousViewed" | "idle"> | null | undefined,
): string | null => {
  if (!boundary || messages.length === 0) return null
  if (boundary.previousViewed !== undefined) {
    const previousViewed = boundary.previousViewed
    const firstNew = messages.find(({ info }) => {
      if ((info.time?.created ?? 0) > previousViewed) return true
      return info.role === "assistant" && (info.time?.completed ?? 0) > previousViewed
    })
    if (firstNew) return firstNew.info.id
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].info.role === "assistant") return messages[index].info.id
  }
  return messages[messages.length - 1]?.info.id ?? null
}

/**
 * Only top-level sessions are announced; a subtask reports to its parent. An
 * archived session is put away, whichever path archived it, so it is never
 * unread.
 */
export const isSessionUnread = (session: Session | undefined): boolean => {
  if (!session || session.parentID || session.time.archived !== undefined) return false
  return hasManualUnread(session) || isSessionTurnUnread(session)
}

/** Automatic attention checks react only to completed turns. */
export const isSessionTurnUnread = (session: Session | undefined): boolean => {
  if (!session || session.parentID || session.time.archived !== undefined) return false
  const { idle, viewed } = session.time
  return idle !== undefined && (viewed === undefined || viewed < idle)
}

/** Unread, and the turn that left it unread failed. */
export const isSessionUnreadWithError = (session: Session | undefined): boolean => (
  isSessionUnread(session) && session?.outcome === "failed"
)

export const useSessionUnread = (sessionId: string): boolean => (
  useGlobalSessionsStore(useCallback((state) => isSessionUnread(state.entityById.get(sessionId)), [sessionId]))
)

/** Idle stamps being recorded right now, so repeated calls send one request. */
const pendingViews = new Map<string, { idle: number; request: Promise<void>; ownerCurrent: () => boolean }>()
const pendingManualWrites = new Map<string, { request: Promise<void>; ownerCurrent: () => boolean }>()

/** Writes serialize per runtime/session so a delayed unread cannot undo a read. */
export async function setSessionUnread(sessionId: string, unread: boolean): Promise<void> {
  const runtimeKey = getRuntimeKey()
  const ownerCurrent = captureRuntimeInstance()
  const key = JSON.stringify([runtimeKey, sessionId])
  const session = useGlobalSessionsStore.getState().entityById.get(sessionId)
  if (!session || session.parentID || session.time.archived !== undefined) return
  const pending = pendingManualWrites.get(key)
  const previous = pending?.ownerCurrent() ? pending.request : undefined
  if (unread || hasManualUnread(session) || previous) {
    const write = async () => {
      if (!ownerCurrent()) throw new Error('runtime changed')
      await patchSessionMetadata(sessionId, session.directory, (metadata) => {
        const namespace = namespaceSchema.safeParse(metadata).data?.openchamber ?? {}
        // False is explicit, so a client with an old true value is cleared by
        // the same metadata merge and control event as every other client.
        return { ...metadata, openchamber: { ...namespace, manualUnread: unread } }
      }, runtimeKey)
    }
    const request = previous ? previous.catch(() => {}).then(write) : write()
    const entry = { request, ownerCurrent }
    pendingManualWrites.set(key, entry)
    try { await request } finally {
      if (pendingManualWrites.get(key) === entry) pendingManualWrites.delete(key)
    }
  }
  if (unread) clearSessionUnreadBoundary(sessionId)
  if (!unread && ownerCurrent()) await recordViewedTurn(sessionId)
}

/**
 * Records that the user saw the session's last turn. The local record takes
 * the watermark at once, so the mark clears without waiting for the round
 * trip; a failed write restores it, unless something newer replaced it.
 */
export const markSessionUnreadSeen = (sessionId: string): void => {
  void setSessionUnread(sessionId, false).catch((error) => console.warn("[session-unread] failed to record a view", error))
}

function recordViewedTurn(sessionId: string): Promise<void> {
  const store = useGlobalSessionsStore.getState()
  const session = store.entityById.get(sessionId)
  if (!session || !isSessionTurnUnread(session)) return Promise.resolve()
  const idle = session.time.idle
  const runtimeKey = getRuntimeKey()
  const key = JSON.stringify([runtimeKey, sessionId])
  const pending = pendingViews.get(key)
  if (pending && pending.idle === idle && pending.ownerCurrent()) return pending.request
  if (idle === undefined) return Promise.resolve()

  const previousViewed = session.time.viewed
  const ownerCurrent = captureRuntimeInstance()
  rememberUnreadBoundary(sessionId, { previousViewed, idle })
  store.upsertSession({ ...session, time: { ...session.time, viewed: idle } })

  const request = opencodeClient.viewSession(sessionId, idle, session.directory)
    .catch((error) => {
      if (!ownerCurrent()) return
      const current = useGlobalSessionsStore.getState().entityById.get(sessionId)
      if (current?.time.viewed !== idle) return
      useGlobalSessionsStore.getState().upsertSession({
        ...current,
        time: compact({ ...current.time, viewed: previousViewed }),
      })
      throw error
    })
    .finally(() => {
      if (pendingViews.get(key)?.request === request) pendingViews.delete(key)
    })
  pendingViews.set(key, { idle, request, ownerCurrent })
  return request
}
