import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { toast } from "sonner"
import { clearChatDraft, getChatDraftIdentityKey, readChatDraft } from "@/lib/chatDraftPersistence"
import { opencodeClient, normalizeOpencodeError, type PendingInboxMessage } from "@/lib/opencode/client"
import type { Message, Part, Session, UserMessage } from "@/lib/opencode/model"
import { getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { useMessageQueueStore } from "@/stores/messageQueueStore"
import { useUIStore } from "@/stores/useUIStore"
import { ChildStoreManager } from "./child-store"
import { getDraftAttachedFiles, useInputStore } from "./input-store"
import { runPendingSteerAction } from "./pending-steer-actions"
import { setActionRefs } from "./session-actions"

const directory = "/repo"
const sessionId = "ses_test"
const messageId = "msg_pending"
const session: Session = {
  id: sessionId, projectID: "project", directory, title: "Test", model: { providerID: "provider", id: "model" },
  cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 1, updated: 1 },
}
const target = { runtimeKey: getRuntimeKey(), directory, sessionId }
const draftKey = getChatDraftIdentityKey(target)
const info: UserMessage = { id: messageId, sessionID: sessionId, time: { created: 2 }, role: "user", pending: true }
const parts: Part[] = [
  { messageID: messageId, sessionID: sessionId, id: "p1", type: "text", text: "do this" },
  { messageID: messageId, sessionID: sessionId, id: "p2", type: "file", filename: "a.txt", mime: "text/plain", url: "data:text/plain;base64,YQ==" },
  { messageID: messageId, sessionID: sessionId, id: "p3", type: "agent", name: "plan" },
]
const context: Message = { id: "msg_context", sessionID: sessionId, role: "synthetic", time: { created: 1 }, pending: true, text: "review", metadata: { openchamberPromptID: messageId } }
const missing = () => { throw normalizeOpencodeError("session.message.get", { _tag: "MessageNotFoundError" }) }
const run = (action: "edit" | "delete" | "queue") => runPendingSteerAction(action, sessionId, messageId, (key) => key)
let stores: ChildStoreManager
let inbox: PendingInboxMessage[]
const draft = () => useInputStore.getState().withdrawnPrompts.get(draftKey)?.text

beforeEach(() => {
  clearChatDraft(target)
  useUIStore.setState({ persistChatDraft: true })
  stores = new ChildStoreManager()
  setActionRefs(stores, () => directory)
  inbox = [{ info: context, parts: null }, { info, parts, skills: ["audit"] }]
  stores.ensureChild(directory).setState({ session: [session], message: { [sessionId]: [context, info] } })
  useInputStore.setState({ withdrawnPrompts: new Map(), pinnedSyntheticParts: new Map(), attachmentDrafts: new Map() })
  spyOn(opencodeClient, "getSessionInbox").mockImplementation(async () => inbox)
  spyOn(opencodeClient, "cancelInboxItem").mockResolvedValue(undefined)
  spyOn(opencodeClient, "getSessionMessage").mockImplementation(async () => missing())
  spyOn(useMessageQueueStore.getState(), "addToQueue").mockResolvedValue(undefined)
  spyOn(toast, "error").mockReturnValue(1)
  spyOn(toast, "warning").mockReturnValue(2)
  spyOn(toast, "info").mockReturnValue(3)
})

afterEach(() => {
  mock.restore()
  stores.disposeAll()
})

test("edit restores the complete prompt and context to the original draft only", async () => {
  await run("edit")
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledWith(sessionId, messageId, directory)
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledWith(sessionId, context.id, directory)
  expect(draft()).toBe("@plan do this")
  expect(getDraftAttachedFiles(target)[0]).toMatchObject({ filename: "a.txt", dataUrl: "data:text/plain;base64,YQ==" })
  expect(useInputStore.getState().attachedFiles).toHaveLength(0)
  expect(useInputStore.getState().getPendingSyntheticParts(draftKey)).toEqual([{ text: "review", synthetic: true }])
  expect(useMessageQueueStore.getState().addToQueue).not.toHaveBeenCalled()
})

test("defer keeps the session model, attachment, mention and context and ignores duplicate clicks", async () => {
  const add = spyOn(useMessageQueueStore.getState(), "addToQueue")
  await Promise.all([run("queue"), run("delete"), run("queue")])
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledTimes(2)
  expect(add).toHaveBeenCalledTimes(1)
  expect(add.mock.calls[0][0]).toEqual(target)
  expect(add.mock.calls[0][1]).toMatchObject({
    skills: ["audit"], text: "do this", content: "@plan do this", agentMention: "plan",
    attachments: [{ filename: "a.txt" }],
    context: [{ kind: "synthetic", text: "review" }],
    sendConfig: { providerID: "provider", modelID: "model", keepSessionModel: true, keepSessionAgent: true },
  })
  expect(draft()).toBeUndefined()
})

test("delete leaves unrelated and delivered messages alone", async () => {
  const notice: Message = { ...context, id: "msg_notice", metadata: { stopped: true } }
  stores.ensureChild(directory).setState({ message: { [sessionId]: [notice, info] } })
  inbox = [{ info: notice, parts: null }, { info, parts }]
  await run("delete")
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledTimes(1)
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledWith(sessionId, messageId, directory)
  expect(draft()).toBeUndefined()
  expect(useMessageQueueStore.getState().addToQueue).not.toHaveBeenCalled()
})

test("an unconfirmed optimistic row, a stale inbox and a missing model cannot trigger cancellation", async () => {
  const store = stores.ensureChild(directory)
  store.setState({ message: { [sessionId]: [{ ...info, pending: undefined }] } })
  await run("edit")
  expect(opencodeClient.getSessionInbox).not.toHaveBeenCalled()
  store.setState({ session: [], message: { [sessionId]: [info] } })
  await run("queue")
  expect(toast.error).toHaveBeenCalledWith("chat.pendingSteer.toast.queueUnavailable")
  inbox = []
  await run("delete")
  expect(opencodeClient.cancelInboxItem).not.toHaveBeenCalled()
})

test("a delivery racing cancellation never duplicates the prompt or cancels context", async () => {
  spyOn(opencodeClient, "getSessionMessage").mockResolvedValue({ info: { ...info, pending: undefined }, parts })
  await run("queue")
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledTimes(1)
  expect(toast.info).toHaveBeenCalledWith("chat.pendingSteer.toast.noLongerPending")
  expect(draft()).toBeUndefined()
  expect(useMessageQueueStore.getState().addToQueue).not.toHaveBeenCalled()
})

test("a refused withdrawal leaves the original untouched", async () => {
  spyOn(opencodeClient, "cancelInboxItem").mockRejectedValue(new Error("refused"))
  await run("edit")
  expect(opencodeClient.getSessionMessage).not.toHaveBeenCalled()
  expect(draft()).toBeUndefined()
  expect(toast.error).toHaveBeenCalledWith("chat.pendingSteer.toast.withdrawFailed")
})

test("uncertain delivery retries once and recovers to draft without an automatic resend", async () => {
  spyOn(opencodeClient, "getSessionMessage").mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValue(normalizeOpencodeError("session.message.get", { _tag: "SessionNotFoundError" }))
  await run("queue")
  expect(opencodeClient.getSessionMessage).toHaveBeenCalledTimes(2)
  expect(opencodeClient.cancelInboxItem).toHaveBeenCalledTimes(1)
  expect(useMessageQueueStore.getState().addToQueue).not.toHaveBeenCalled()
  expect(draft()).toBe("@plan do this")
  expect(toast.warning).toHaveBeenCalledWith("chat.pendingSteer.toast.outcomeUnknown")
})

test("an uncertain delete warns without restoring or resending", async () => {
  spyOn(opencodeClient, "getSessionMessage").mockRejectedValue(new Error("offline"))
  await run("delete")
  expect(toast.warning).toHaveBeenCalledWith("chat.pendingSteer.toast.deleteUnknown")
  expect(draft()).toBeUndefined()
})

test("a queue write failure recovers to the original draft", async () => {
  spyOn(useMessageQueueStore.getState(), "addToQueue").mockRejectedValue(new Error("offline"))
  await run("queue")
  expect(toast.error).toHaveBeenCalledWith("chat.pendingSteer.toast.queueFailed")
  expect(draft()).toBe("@plan do this")
  expect(getDraftAttachedFiles(target)).toHaveLength(1)
})

test("the draft persistence preference applies even without a mounted composer", async () => {
  useUIStore.setState({ persistChatDraft: false })
  await run("edit")
  expect(draft()).toBe("@plan do this")
  expect(readChatDraft(target).text).toBe("")
})

test("a runtime switch during the inbox read prevents every write", async () => {
  spyOn(opencodeClient, "getSessionInbox").mockImplementation(async () => {
    switchRuntimeEndpoint({ apiBaseUrl: "http://other.test", runtimeKey: "other" })
    return inbox
  })
  await run("queue")
  expect(opencodeClient.cancelInboxItem).not.toHaveBeenCalled()
  expect(useMessageQueueStore.getState().addToQueue).not.toHaveBeenCalled()
})
