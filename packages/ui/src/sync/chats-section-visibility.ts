import { getChatsRoot, isChatDirectoryPath, subscribeChatsRoot } from "@/lib/chatDirectories"
import type { Session } from "@/lib/opencode/model"
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from "@/lib/runtime-switch"
import { isBtwSession } from "@/lib/sessionBtwMetadata"
import { useGlobalSessionsStore } from "@/stores/useGlobalSessionsStore"
import { useSessionDisplayStore } from "@/stores/useSessionDisplayStore"

const hasTopLevelChat = (sessions: readonly Session[]): boolean => sessions.some((session) => (
  isChatDirectoryPath(session.directory)
  && !session.parentID
  && !session.time?.archived
  && !isBtwSession(session)
))

const sectionFollowsChats = (): boolean => (
  useSessionDisplayStore.getState().chatsSectionFollowsChats === getRuntimeKey()
)

let settingOwnVisibility = false
let serverSettingsPending = false
let needsInitialReconcile = true

const setChatsSectionShown = (shown: boolean): void => {
  settingOwnVisibility = true
  try {
    useSessionDisplayStore.setState({ showChatsSection: shown })
  } finally {
    settingOwnVisibility = false
  }
  void import("@/lib/persistence")
    .then(({ updateDesktopSettings }) => updateDesktopSettings({ sidebarShowChatsSection: shown }))
    .catch((error) => {
      console.warn("Failed to save the Chats section visibility:", error)
    })
}

const reconcileWithLoadedSessions = (): void => {
  if (!needsInitialReconcile || serverSettingsPending || !sectionFollowsChats()) return
  const state = useGlobalSessionsStore.getState()
  if (!state.hasLoaded || getChatsRoot() === null) return
  needsInitialReconcile = false
  const hasChat = hasTopLevelChat(state.activeSessions)
  if (useSessionDisplayStore.getState().showChatsSection !== hasChat) setChatsSectionShown(hasChat)
}

let stopFollowing: (() => void) | null = null

const followChats = (): void => {
  if (stopFollowing || !sectionFollowsChats()) return
  const stopSessions = useGlobalSessionsStore.subscribe((state, previous) => {
    const justLoaded = !previous.hasLoaded && state.hasLoaded
    if (justLoaded) needsInitialReconcile = true
    if (!justLoaded && state.activeSessions === previous.activeSessions) return
    if (!sectionFollowsChats() || serverSettingsPending || !state.hasLoaded) return
    if (getChatsRoot() === null) return
    const hasChat = hasTopLevelChat(state.activeSessions)
    if (!justLoaded && !needsInitialReconcile && hasChat === hasTopLevelChat(previous.activeSessions)) return
    needsInitialReconcile = false
    if (useSessionDisplayStore.getState().showChatsSection !== hasChat) setChatsSectionShown(hasChat)
  })
  const stopChatsRoot = subscribeChatsRoot(() => {
    reconcileWithLoadedSessions()
  })
  const stopDisplay = useSessionDisplayStore.subscribe((state, previous) => {
    if (
      !settingOwnVisibility
      && !serverSettingsPending
      && state.showChatsSection !== previous.showChatsSection
      && sectionFollowsChats()
    ) {
      useSessionDisplayStore.setState({ chatsSectionFollowsChats: null })
      return
    }
    if (state.chatsSectionFollowsChats === null) stopFollowing?.()
  })
  stopFollowing = () => {
    stopSessions()
    stopChatsRoot()
    stopDisplay()
    stopFollowing = null
  }
  reconcileWithLoadedSessions()
}

queueMicrotask(() => {
  followChats()
  subscribeRuntimeEndpointChanged(({ runtimeKey, previousRuntimeKey }) => {
    if (runtimeKey !== previousRuntimeKey) {
      serverSettingsPending = true
      needsInitialReconcile = true
    }
    followChats()
  })
  const finishSettingsSync = (): void => {
    serverSettingsPending = false
    followChats()
    reconcileWithLoadedSessions()
  }
  globalThis.window?.addEventListener("openchamber:settings-synced", finishSettingsSync)
  globalThis.window?.addEventListener("openchamber:settings-sync-failed", finishSettingsSync)
})

export function showChatsSectionForNewChat(): void {
  if (useSessionDisplayStore.getState().showChatsSection) return
  needsInitialReconcile = false
  useSessionDisplayStore.setState({ chatsSectionFollowsChats: getRuntimeKey() })
  setChatsSectionShown(true)
  followChats()
}
