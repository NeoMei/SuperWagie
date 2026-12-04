import type { SkillMentions } from "@/lib/opencode/client"
import type { Metadata } from "@/lib/opencode/model"
import type { QueuedMessageGoal } from "@/stores/messageQueueStore"
import type { InputHistorySubmission } from "@/stores/useInputHistoryStore"
import type { NewSessionDraftState } from "./session-ui-store"

export type SentMessage = { route: 'command' | 'prompt' | 'shell'; sessionId: string }

type CapturedSendTarget = {
  runtimeKey: string
  sessionId: string
  directory: string
}

export type SendProgress = {
  sessionMinted?: (sessionId: string, chatDirectory: string | null) => void
  messageMinted?: (messageId: string) => void
  requestLeaving?: () => void
}

export type SendMessageOptions = {
  userInitiated?: boolean
  target?: CapturedSendTarget
  isCurrentRuntime?: () => boolean
  sessionId?: string
  directory?: string
  historySubmissions?: InputHistorySubmission[]
  draftSnapshot?: NewSessionDraftState
  delivery?: 'steer'
  skills?: SkillMentions
  metadata?: Metadata
  onSent?: (sent: SentMessage) => void
  queuedGoal?: QueuedMessageGoal | null
  recordEffort?: boolean
  effortRevision?: number
  progress?: SendProgress
  keepSessionModel?: boolean
  keepSessionAgent?: boolean
  /**
   * A host-side delivery to a session the user has not opened, as when a guest continues the session it owns.
   * It skips the tab pin and the send animation, so nothing changes in the user's UI; the send itself is the same.
   */
  background?: boolean
}
