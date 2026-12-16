import { toast } from "sonner"
import { createChatDraftIdentity, getChatDraftIdentityKey } from "@/lib/chatDraftPersistence"
import type { useI18n } from "@/lib/i18n"
import { OpencodeApiError, opencodeClient } from "@/lib/opencode/client"
import type { Message, Part } from "@/lib/opencode/model"
import { captureRuntimeInstance, getRuntimeKey } from "@/lib/runtime-switch"
import { createMessageQueueTarget, isServerOwnedMessageQueue, useMessageQueueStore } from "@/stores/messageQueueStore"
import { restoredAttachedFile, useInputStore } from "./input-store"
import { dirStoreForSession, getSessionLastAssistantModel } from "./session-actions"

type Translate = ReturnType<typeof useI18n>["t"]
type Action = "edit" | "queue" | "delete"
const inFlight = new Set<string>()

// Cancel is idempotent even if the turn already consumed the message.
// Only a missing message (not a missing session or transport) permits a resend.
async function withdraw(sessionId: string, messageId: string, directory: string, current: () => boolean) {
  await opencodeClient.cancelInboxItem(sessionId, messageId, directory)
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    try {
      await opencodeClient.getSessionMessage(sessionId, messageId, directory)
      return "delivered"
    } catch (error) {
      if (error instanceof OpencodeApiError && error.tag === "MessageNotFoundError") return "withdrawn"
    }
  }
  return "unknown"
}

function pendingContext(messages: readonly Message[], messageId: string) {
  const context: { id: string; text: string }[] = []
  for (let index = messages.findIndex((message) => message.id === messageId) - 1; index >= 0; index--) {
    const item = messages[index]
    if (item.role !== "synthetic" || !item.pending) break
    context.unshift({ id: item.id, text: item.text })
  }
  return context
}

function promptSnapshot(parts: readonly Part[]) {
  const text = parts.filter((part) => part.type === "text").map((part) => part.text).join("\n")
  const agentMention = parts.find((part) => part.type === "agent")?.name
  const content = agentMention ? ("@" + agentMention + " " + text).trimEnd() : text
  const attachments = parts.filter((part) => part.type === "file").map((part) => {
    if (!part.url) throw new Error("Missing attachment")
    return restoredAttachedFile({ url: part.url, mimeType: part.mime, filename: part.filename ?? "attachment" })
  })
  if (!content && !attachments.length) throw new Error("Missing prompt")
  return { text, content, agentMention, attachments }
}

export async function runPendingSteerAction(action: Action, sessionId: string, messageId: string, t: Translate) {
  const current = captureRuntimeInstance()
  const runtimeKey = getRuntimeKey()
  const key = JSON.stringify([runtimeKey, sessionId, messageId])
  if (inFlight.has(key)) return
  inFlight.add(key)
  try {
    const { store, directory } = dirStoreForSession(sessionId)
    const identity = createChatDraftIdentity(runtimeKey, directory, sessionId)
    if (!identity || !directory) throw new Error("Missing draft target")
    const state = store.getState()
    const messages = state.message[sessionId] ?? []
    const message = messages.find((candidate) => candidate.id === messageId)
    if (message?.role !== "user" || !message.pending) return
    const session = state.session.find((candidate) => candidate.id === sessionId)
    const model = session?.model
      ? { providerID: session.model.providerID, modelID: session.model.id, variant: session.model.variant }
      : getSessionLastAssistantModel(sessionId)
    const sendConfig = model ? { ...model, agent: session?.agent, keepSessionModel: true, keepSessionAgent: true } : undefined
    const target = createMessageQueueTarget(sessionId, directory, runtimeKey)
    if (action === "queue" && (!target || (!sendConfig && isServerOwnedMessageQueue()))) {
      toast.error(t("chat.pendingSteer.toast.queueUnavailable"))
      return
    }

    // A second window may have withdrawn this prompt. Re-read before acting,
    // and use the complete payload even if the parts event hasn't painted yet.
    const inbox = await opencodeClient.getSessionInbox(sessionId, directory)
    if (!current() || dirStoreForSession(sessionId).store !== store) return
    const held = inbox.find(({ info }) => info.id === messageId && info.role === "user")
    if (!held) {
      toast.info(t("chat.pendingSteer.toast.noLongerPending"))
      return
    }
    const context = pendingContext(messages, messageId).filter(({ id }) => inbox.some(({ info }) => info.id === id))
    const prompt = action === "delete" ? null : promptSnapshot(held.parts ?? [])
    const outcome = await withdraw(sessionId, messageId, directory, current)
    if (outcome === "delivered") {
      if (current()) toast.info(t("chat.pendingSteer.toast.noLongerPending"))
      return
    }
    const restore = () => {
      if (!prompt) return
      const input = useInputStore.getState()
      const draftKey = getChatDraftIdentityKey(identity)
      input.restoreAttachedFiles(prompt.attachments, identity)
      if (context.length) {
        const previous = input.getPendingSyntheticParts(draftKey) ?? []
        input.setPendingSyntheticParts([...previous, ...context.map(({ text }) => ({ text, synthetic: true }))], draftKey)
      }
      if (prompt.content) input.appendWithdrawnPrompt(draftKey, prompt.content)
    }
    // Never auto-send if delivery or the withdrawal of attached context is uncertain.
    let confirmed = outcome === "withdrawn"
    for (const { id } of context) {
      if (!confirmed || !current()) break
      confirmed = await withdraw(sessionId, id, directory, current).catch(() => "unknown") === "withdrawn"
    }
    if (!confirmed || !current()) {
      restore()
      if (current()) toast.warning(t(prompt ? "chat.pendingSteer.toast.outcomeUnknown" : "chat.pendingSteer.toast.deleteUnknown"))
      return
    }
    if (!prompt) return
    if (action === "edit" || !target) {
      restore()
      return
    }
    try {
      await useMessageQueueStore.getState().addToQueue(target, {
        ...prompt, sendConfig,
        context: context.map(({ text }) => ({ kind: "synthetic", text })),
      })
    } catch {
      restore()
      if (current()) toast.error(t("chat.pendingSteer.toast.queueFailed"))
    }
  } catch {
    if (current()) toast.error(t("chat.pendingSteer.toast.withdrawFailed"))
  } finally {
    inFlight.delete(key)
  }
}
