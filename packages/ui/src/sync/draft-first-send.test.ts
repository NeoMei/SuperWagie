import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { FormRequest, ModelSelection, Session, SessionStatus } from "@/lib/opencode/model"
import { opencodeClient } from "@/lib/opencode/client"
import type { MessagePage } from "@/lib/opencode/client"
import type { ComposerSendProgress } from "@/lib/unconfirmedSends"
import { getRuntimeKey, getRuntimeApiBaseUrl, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { createPendingDraftWorktreeRequest, resolvePendingDraftWorktreeRequest } from "@/lib/worktrees/pendingDraftWorktree"
import { useConfigStore } from "@/stores/useConfigStore"
import { useUIStore } from "@/stores/useUIStore"
import { useSessionGoalArmStore } from "@/stores/useSessionGoalArmStore"
import { ChildStoreManager } from "./child-store"
import { sendRecoveredFormAnswer, setActionRefs, setOptimisticRefs } from "./session-actions"
import { applyRecoverableQuestionEvents, noteQuestionFormSnapshot, resetRecoverableQuestions } from "./recoverable-questions"
import { SessionMessageLoader, setImperativeSessionMessageLoader, type SessionMessagePageSource } from "./session-message-loader"
import { DraftSendError, AttachmentPathPreparationError, routeMessage, useSessionUIStore, type NewSessionDraftState, type PendingDraftSend } from "./session-ui-store"
import { setSyncRefs } from "./sync-refs"
import { startFeatureCounts } from "@/lib/featureUsage"

// The first message of a new session, sent from the draft. The real stores,
// loader and send path run; only OpenCode's answers are scripted, and the
// network is refused so every other read fails fast and is swallowed where
// the code expects it to be.

const DIRECTORY = "/repo"

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((next, fail) => {
    resolve = next
    reject = fail
  })
  return { promise, resolve, reject }
}

/** Lets the chain of awaits after a resolved promise run. */
const flush = async (rounds = 12) => {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

const sessionRecord = (id: string, directory: string): Session => ({
  id,
  projectID: "project",
  directory,
  title: "New session",
  model: { providerID: "provider", id: "model" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
})

const openDraft = (draftId: number): NewSessionDraftState => ({
  draftId,
  open: true,
  target: "project",
  selectedProjectId: null,
  directoryOverride: DIRECTORY,
  preparedChatDirectory: null,
  pendingWorktreeRequestId: null,
  bootstrapPendingDirectory: null,
  preserveDirectoryOverride: false,
  parentID: null,
})

const originalClient = {
  getSession: opencodeClient.getSession,
  createSession: opencodeClient.createSession,
  sendMessage: opencodeClient.sendMessage,
  shellSession: opencodeClient.shellSession,
  directory: opencodeClient.getDirectory(),
}
const originalSelection = useSessionUIStore.getState()
const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch")

let childStores: ChildStoreManager
let loader: SessionMessageLoader
let historyReads = 0
let creation = deferred<void>()
let createSessionCalls: Array<{ id: string | undefined; directory: string | null | undefined }> = []
let sendCalls: Array<{
  id: string
  model: ModelSelection | undefined
  text: string
  context: string[]
  pendingAtSend: PendingDraftSend | undefined
  statusAtSend: SessionStatus | undefined
}> = []
let shellCalls: string[] = []
let features: ReturnType<typeof startFeatureCounts> | undefined
const recorded: string[] = []
function trackFeatures() {
  recorded.length = 0
  features = startFeatureCounts(async (events) => {
    recorded.push(...events.map(event => event.name))
    return true
  })
  return features
}

const sdk: SessionMessagePageSource = {
  getSessionMessages: async (): Promise<MessagePage> => {
    historyReads += 1
    return { items: [], cursor: {} }
  },
}

const send = (content: string, inputMode: "normal" | "shell" = "normal", draftSnapshot?: NewSessionDraftState) =>
  useSessionUIStore.getState().sendMessage(content, "provider", "model", "build", undefined, undefined, undefined, undefined, inputMode, {
    userInitiated: true,
    draftSnapshot,
  })

const messagesOf = (sessionId: string) => childStores.getChild(DIRECTORY)?.getState().message[sessionId] ?? []

test("a recovered answer uses the real send path without consuming the main composer's armed goal", async () => {
  const session = sessionRecord("ses_question", DIRECTORY)
  childStores.ensureChild(DIRECTORY, { bootstrap: false }).setState({ session: [session] })
  useSessionGoalArmStore.getState().setArmed(true, "main composer objective")
  resetRecoverableQuestions()
  const form: FormRequest = { id: "frm_question", sessionID: session.id, title: "Question", fields: [{ key: "q0", type: "string" }], metadata: { kind: "question", tool: { messageID: "msg_question", id: "tool_question" } } }
  noteQuestionFormSnapshot(DIRECTORY, [form])
  applyRecoverableQuestionEvents(DIRECTORY, [{ type: "message.tool.transition", properties: {
    sessionID: session.id, messageID: "msg_question", partID: "tool_question",
    transition: { kind: "failed", error: "Tool execution interrupted", errorType: "aborted", executed: false, end: 2 },
  } }])
  try {
    await sendRecoveredFormAnswer({
      form,
      directory: DIRECTORY,
      sessionID: session.id,
      toolMessageID: "msg_question",
      evidence: "tool-interrupted",
    }, "the recovered answer")

    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0]?.id).toBe(session.id)
    expect(sendCalls[0]?.text).toBe("the recovered answer")
    expect(useSessionGoalArmStore.getState().armed).toBe(true)
    expect(useSessionGoalArmStore.getState().objectiveOverride).toBe("main composer objective")
  } finally {
    useSessionGoalArmStore.getState().setArmed(false)
    resetRecoverableQuestions()
  }
})

beforeAll(() => {
  const refuse = async () => { throw new Error("network disabled in tests") }
  Object.defineProperty(globalThis, "fetch", { value: refuse, configurable: true, writable: true })
})

afterAll(() => {
  if (originalFetch) Object.defineProperty(globalThis, "fetch", originalFetch)
})

beforeEach(() => {
  historyReads = 0
  creation = deferred<void>()
  createSessionCalls = []
  sendCalls = []
  shellCalls = []
  childStores = new ChildStoreManager()
  loader = new SessionMessageLoader(childStores, { sdk, runtimeKey: getRuntimeKey() })
  setActionRefs(childStores, () => DIRECTORY)
  // The send reads the created record (its model) from the directory store.
  setSyncRefs(opencodeClient.getSdkClient(), childStores, DIRECTORY)
  setOptimisticRefs(
    (input) => loader.optimisticAdd({ ...input, directory: input.directory ?? DIRECTORY }),
    (input) => loader.optimisticRemove({ ...input, directory: input.directory ?? DIRECTORY }),
    (input) => loader.optimisticConfirm({ ...input, directory: input.directory ?? DIRECTORY }),
  )
  setImperativeSessionMessageLoader(loader)
  opencodeClient.setDirectory(DIRECTORY)
  useConfigStore.setState({ isConnected: true, hasEverConnected: true })
  opencodeClient.getSession = async (id, directory) => sessionRecord(id, directory ?? DIRECTORY)
  opencodeClient.createSession = async (params, directory) => {
    createSessionCalls.push({ id: params?.id, directory })
    await creation.promise
    return sessionRecord(params?.id ?? "ses_server", directory ?? DIRECTORY)
  }
  opencodeClient.sendMessage = async (params) => {
    sendCalls.push({
      id: params.id,
      model: params.model,
      text: params.text,
      context: (params.context ?? []).map((item) => item.text),
      pendingAtSend: useSessionUIStore.getState().pendingDraftSends.get(params.id),
      statusAtSend: childStores.getChild(DIRECTORY)?.getState().session_status[params.id],
    })
    params.beforeSend?.()
    return params.messageId ?? "msg_sent"
  }
  // A shell command answers only when it exits.
  opencodeClient.shellSession = async (params) => {
    shellCalls.push(params.sessionId)
    return new Promise<string>(() => undefined)
  }
})

afterEach(() => {
  features?.stop()
  features = undefined
  opencodeClient.getSession = originalClient.getSession
  opencodeClient.createSession = originalClient.createSession
  opencodeClient.sendMessage = originalClient.sendMessage
  opencodeClient.shellSession = originalClient.shellSession
  opencodeClient.setDirectory(originalClient.directory)
  useSessionUIStore.setState({ ...originalSelection, pendingDraftSends: new Map() })
  setImperativeSessionMessageLoader(null)
  loader.dispose()
  childStores.disposeAll()
})

const startDraftSend = async (draftId: number, content = "hello", inputMode: "normal" | "shell" = "normal") => {
  const draft = openDraft(draftId)
  useSessionUIStore.setState({ newSessionDraft: draft, currentSessionId: null, currentSessionDirectory: null })
  const sending = send(content, inputMode, draft)
  // The awaiter is attached now; a rejection asserted later is not unhandled.
  sending.catch(() => undefined)
  await flush()
  const sessionId = useSessionUIStore.getState().currentSessionId
  if (!sessionId) throw new Error("the draft did not become a session")
  return { draft, sending, sessionId }
}

test("routes image paths using the captured model and authoritative session directory", async () => {
  const target = { ...sessionRecord("ses_route_image", "/actual"), model: { providerID: "provider", id: "text-only" } }
  childStores.ensureChild("/actual", { bootstrap: false }).setState({ session: [target] })
  const getMetadata = useConfigStore.getState().getModelMetadata
  const originalWrite = opencodeClient.writeOpenCodeTempFiles
  const originalSend = opencodeClient.sendMessage
  const checkedModels: string[][] = []
  const writes: Array<{ directory: string | null | undefined; files: Array<{ filename: string; bytes: Uint8Array }> }> = []
  const delivered: Array<Parameters<typeof opencodeClient.sendMessage>[0]> = []
  useConfigStore.setState({
    currentModelId: "some-vision-model",
    getModelMetadata: (provider, model) => {
      checkedModels.push([provider, model])
      return { id: model, name: model, providerId: provider, modalities: { input: ["text"] } }
    },
  })
  opencodeClient.writeOpenCodeTempFiles = async (directory, files) => {
    writes.push({ directory, files })
    return [{ filename: "shot.png", path: "/actual/tmp/shot.png" }]
  }
  opencodeClient.sendMessage = async (params) => { delivered.push(params); return "msg_route" }
  const params = {
    sessionId: target.id, directory: DIRECTORY, content: "Review [shot.png]",
    providerID: "provider", modelID: "text-only",
    files: [{ type: "file" as const, mime: "image/png", filename: "shot.png", url: "data:image/png;base64,AQID" }],
  }
  try {
    await routeMessage(params)
    expect(checkedModels).toContainEqual(["provider", "text-only"])
    expect(writes.map(({ directory, files }) => [directory, files.map(({ filename, bytes }) => [filename, [...bytes]])]))
      .toEqual([["/actual", [["shot.png", [1, 2, 3]]]]])
    expect(delivered[0]).toMatchObject({ text: "Review [shot.png](/actual/tmp/shot.png)", files: [], directory: "/actual" })
    opencodeClient.writeOpenCodeTempFiles = async () => [{ filename: "shot.png", error: new Error("offline") }]
    await expect(routeMessage(params)).rejects.toBeInstanceOf(AttachmentPathPreparationError)
    expect(delivered).toHaveLength(1)
  } finally {
    useConfigStore.setState({ getModelMetadata: getMetadata })
    opencodeClient.writeOpenCodeTempFiles = originalWrite
    opencodeClient.sendMessage = originalSend
  }
})

test("routes original and extracted Office attachments and uses the live scoped model for PDFs", async () => {
  const target = { ...sessionRecord("ses_route_report", "/actual"), model: { providerID: "provider", id: "text-only" } }
  childStores.ensureChild("/actual", { bootstrap: false }).setState({ session: [target] })
  const getMetadata = useConfigStore.getState().getModelMetadata
  const originalModalities = opencodeClient.getModelInputModalities
  const originalWrite = opencodeClient.writeOpenCodeTempFiles
  const originalSend = opencodeClient.sendMessage
  const writes: Array<[string | null | undefined, string, number[]]> = []
  let delivered: Parameters<typeof opencodeClient.sendMessage>[0] | undefined
  useConfigStore.setState({
    getModelMetadata: (provider, model) => ({ id: model, name: model, providerId: provider, modalities: { input: ["text"] } }),
  })
  opencodeClient.getModelInputModalities = async () => undefined
  opencodeClient.writeOpenCodeTempFiles = async (directory, files) => files.map(({ filename, bytes }) => {
    writes.push([directory, filename, [...bytes]])
    return { filename, path: `/actual/tmp/${filename}` }
  })
  opencodeClient.sendMessage = async (params) => { delivered = params; return "msg_route" }
  const original = { type: "file" as const, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", filename: "original.docx", url: "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,AAEC" }
  const pdf = { type: "file" as const, mime: "application/pdf", filename: "report.pdf", url: "data:application/pdf;base64,AQID" }
  const extracted = { type: "file" as const, mime: "text/plain", filename: "extract.docx", url: "data:text/plain;base64,dGV4dA==" }
  try {
    await routeMessage({
      sessionId: target.id, directory: DIRECTORY, content: "Review [original.docx]",
      providerID: "provider", modelID: "text-only", files: [original, pdf, extracted],
    })
    expect(writes).toEqual([["/actual", "original.docx", [0, 1, 2]], ["/actual", "report.pdf", [1, 2, 3]]])
    expect(delivered).toMatchObject({
      directory: "/actual",
      text: "Review [original.docx](/actual/tmp/original.docx)\n\n[report.pdf](/actual/tmp/report.pdf)",
      files: [extracted],
    })
    opencodeClient.getModelInputModalities = async (provider, model, directory) => {
      expect([provider, model, directory]).toEqual(["provider", "text-only", "/actual"])
      return ["text", "pdf"]
    }
    writes.length = 0
    await routeMessage({
      sessionId: target.id, directory: DIRECTORY, content: "Review",
      providerID: "provider", modelID: "text-only", files: [pdf],
    })
    expect(writes).toEqual([])
    expect(delivered).toMatchObject({ directory: "/actual", text: "Review", files: [pdf] })
    const originalMode = useUIStore.getState().attachmentSaveMode
    try {
      useUIStore.getState().setAttachmentSaveMode("pasted-images")
      await routeMessage({
        sessionId: target.id, directory: DIRECTORY, content: "Review",
        providerID: "provider", modelID: "text-only", files: [pdf, extracted],
      })
      expect(writes).toEqual([])
      useUIStore.getState().setAttachmentSaveMode("all")
      const reference = { type: "file" as const, mime: "text/plain", filename: "guide.txt", url: "file:///actual/guide.txt" }
      await routeMessage({
        sessionId: target.id, directory: DIRECTORY, content: "Review",
        providerID: "provider", modelID: "text-only", files: [pdf, extracted, reference],
      })
      expect(writes).toEqual([["/actual", "report.pdf", [1, 2, 3]], ["/actual", "extract.docx", [116, 101, 120, 116]]])
      expect(delivered).toMatchObject({
        directory: "/actual",
        text: "Review\n\n[report.pdf](/actual/tmp/report.pdf) [extract.docx](/actual/tmp/extract.docx)",
        files: [pdf, extracted, reference],
      })
    } finally {
      useUIStore.getState().setAttachmentSaveMode(originalMode)
    }
  } finally {
    useConfigStore.setState({ getModelMetadata: getMetadata })
    opencodeClient.getModelInputModalities = originalModalities
    opencodeClient.writeOpenCodeTempFiles = originalWrite
    opencodeClient.sendMessage = originalSend
  }
})

describe("the first message of a draft", () => {
  test("reports the created session and only records prompt dispatch when the request leaves", async () => {
    const usage = trackFeatures()
    const draft = openDraft(101)
    const progress: ComposerSendProgress[] = []
    let submittedMessageId: string | undefined
    opencodeClient.sendMessage = async (params) => {
      expect(progress.every((event) => event.type === "session")).toBe(true)
      submittedMessageId = params.messageId
      params.beforeSend?.()
      return submittedMessageId ?? "unexpected"
    }
    useSessionUIStore.setState({ newSessionDraft: draft, currentSessionId: null, currentSessionDirectory: null })
    const sending = useSessionUIStore.getState().sendMessage("hello", "provider", "model", "build", undefined, undefined, undefined, undefined, "normal", {
      userInitiated: true,
      draftSnapshot: draft,
      progress: (event) => { progress.push(event) },
    })
    await flush()
    const sessionId = useSessionUIStore.getState().currentSessionId
    expect(progress[0]).toEqual({ type: "session", sessionId, directory: DIRECTORY })
    expect(progress.some((event) => event.type === "dispatch")).toBe(false)
    usage.flush()
    expect(recorded).toEqual([])
    creation.resolve()
    await sending
    usage.flush()
    expect(recorded).toEqual(["session_created", "message_sent"])
    expect(submittedMessageId).toMatch(/^msg_/)
    expect(progress.at(-1)).toEqual({ type: "dispatch", sessionId, directory: DIRECTORY, messageId: submittedMessageId })
  })

  test("shows in the selected session before the server answers, then goes out on the session's own model", async () => {
    const { sending, sessionId } = await startDraftSend(1)
    const state = useSessionUIStore.getState()
    const store = childStores.getChild(DIRECTORY)!

    expect(/^ses_/.test(sessionId)).toBe(true)
    expect(state.newSessionDraft.open).toBe(false)
    expect(state.currentSessionDirectory).toBe(DIRECTORY)
    expect(state.pendingDraftSends.get(sessionId)).toEqual({ draftId: 1, sessionCreated: false })
    const [message] = messagesOf(sessionId)
    expect(messagesOf(sessionId)).toHaveLength(1)
    expect(store.getState().part[message.id]?.[0]).toMatchObject({ type: "text", text: "hello" })
    // No agent works yet: the session shows "Creating session…" alone.
    expect(store.getState().session_status[sessionId]).toBeUndefined()
    expect(createSessionCalls).toEqual([{ id: sessionId, directory: DIRECTORY }])
    expect(sendCalls).toEqual([])
    expect(historyReads).toBe(0)

    creation.resolve()
    await sending

    expect(store.getState().session.map((session) => session.id)).toContain(sessionId)
    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0]).toMatchObject({ id: sessionId, text: "hello", model: undefined })
    // The line "Creating session…" is gone once the session exists; Send
    // waits until the prompt request has left.
    expect(sendCalls[0].pendingAtSend).toEqual({ draftId: 1, sessionCreated: true })
    // Busy from the moment the session exists.
    expect(sendCalls[0].statusAtSend).toEqual({ type: "busy" })
    expect(useSessionUIStore.getState().pendingDraftSends.has(sessionId)).toBe(false)
    expect(messagesOf(sessionId)).toHaveLength(1)
  })

  test("context read for the send is read while the session is being created and travels with the prompt", async () => {
    let reads = 0
    const lateRead = deferred<Array<{ text: string }>>()
    const draft = openDraft(10)
    useSessionUIStore.setState({ newSessionDraft: draft, currentSessionId: null, currentSessionDirectory: null })
    const sending = useSessionUIStore.getState().sendMessage("hello", "provider", "model", "build", undefined, undefined, undefined, undefined, "normal", {
      userInitiated: true,
      draftSnapshot: draft,
      lateContext: () => {
        reads += 1
        return lateRead.promise
      },
    })
    await flush()
    // The read started with the send; the message did not wait for it.
    expect(reads).toBe(1)
    expect(messagesOf(useSessionUIStore.getState().currentSessionId ?? "")).toHaveLength(1)
    expect(sendCalls).toEqual([])

    creation.resolve()
    await flush()
    expect(sendCalls).toEqual([])
    lateRead.resolve([{ text: "style of the moment" }])
    await sending

    expect(sendCalls).toHaveLength(1)
    expect(sendCalls[0].context).toEqual(["style of the moment"])
  })

  test("a goal write that fails after the server created the session keeps the session, with Send free again", async () => {
    // The goal write reaches the network, which is refused here: it fails
    // after the create response.
    useSessionGoalArmStore.getState().setArmed(true)
    try {
      const { sending, sessionId } = await startDraftSend(11)
      creation.resolve()
      const error = await sending.then(() => null, (reason: DraftSendError) => reason)

      expect(error).toBeInstanceOf(DraftSendError)
      expect(error).toMatchObject({ sessionId, sessionCreated: true })
      const state = useSessionUIStore.getState()
      expect(state.currentSessionId).toBe(sessionId)
      expect(state.newSessionDraft.open).toBe(false)
      expect(state.pendingDraftSends.size).toBe(0)
      expect(createSessionCalls).toHaveLength(1)
      expect(sendCalls).toEqual([])
      expect(messagesOf(sessionId)).toEqual([])
      expect(childStores.getChild(DIRECTORY)?.getState().session.map((session) => session.id)).toContain(sessionId)
      // Nothing reached the agent: the session is not working.
      expect(childStores.getChild(DIRECTORY)?.getState().session_status[sessionId]).toEqual({ type: "idle" })
      // The arm comes back for the next try.
      expect(useSessionGoalArmStore.getState().armed).toBe(true)
    } finally {
      useSessionGoalArmStore.getState().setArmed(false)
    }
  })

  test("a session the server created under another id is not this one: the draft comes back, nothing is sent", async () => {
    opencodeClient.createSession = async (params, directory) => {
      createSessionCalls.push({ id: params?.id, directory })
      await creation.promise
      return sessionRecord("ses_server_minted", directory ?? DIRECTORY)
    }
    const { draft, sending, sessionId } = await startDraftSend(12)
    creation.resolve()
    const error = await sending.then(() => null, (reason: DraftSendError) => reason)

    expect(error).toMatchObject({ sessionId, sessionCreated: false })
    const state = useSessionUIStore.getState()
    expect(state.currentSessionId).toBeNull()
    expect(state.newSessionDraft).toMatchObject({ open: true, draftId: draft.draftId })
    expect(sendCalls).toEqual([])
    expect(messagesOf(sessionId)).toEqual([])
  })

  test("refuses a second send of the same draft while the session is being created", async () => {
    const { draft, sending, sessionId } = await startDraftSend(2)

    await expect(send("again", "normal", draft)).rejects.toThrow("still being created")

    expect(createSessionCalls).toHaveLength(1)
    expect(messagesOf(sessionId)).toHaveLength(1)
    creation.resolve()
    await sending
    expect(sendCalls).toHaveLength(1)
  })

  test("a shell command releases Send when it starts, not when it exits", async () => {
    const { sessionId } = await startDraftSend(3, "ls", "shell")
    expect(useSessionUIStore.getState().pendingDraftSends.get(sessionId)).toEqual({ draftId: 3, sessionCreated: false })

    creation.resolve()
    await flush()

    expect(shellCalls).toEqual([sessionId])
    expect(useSessionUIStore.getState().pendingDraftSends.has(sessionId)).toBe(false)
    // As in an existing session, the command's row arrives from the server.
    expect(messagesOf(sessionId)).toEqual([])
  })

  test("a session the server did not create takes the message back and reopens the draft", async () => {
    const { draft, sending, sessionId } = await startDraftSend(4)

    creation.reject(new Error("offline"))
    const error = await sending.then(() => null, (reason: DraftSendError) => reason)

    expect(error).toBeInstanceOf(DraftSendError)
    expect(error).toMatchObject({ sessionId, directory: DIRECTORY, sessionCreated: false, message: "Failed to create session" })
    const state = useSessionUIStore.getState()
    expect(state.currentSessionId).toBeNull()
    expect(state.newSessionDraft).toMatchObject({ open: true, draftId: draft.draftId, directoryOverride: DIRECTORY })
    expect(state.pendingDraftSends.size).toBe(0)
    expect(messagesOf(sessionId)).toEqual([])
    expect(childStores.getChild(DIRECTORY)?.getState().session_status[sessionId]).toEqual({ type: "idle" })
    expect(sendCalls).toEqual([])

    // The same draft can be sent again.
    creation = deferred<void>()
    const retry = send("hello", "normal", draft)
    await flush()
    expect(createSessionCalls).toHaveLength(2)
    creation.resolve()
    await retry
    expect(sendCalls).toHaveLength(1)
  })

  test("a draft that waited for a new worktree reopens on that worktree after a failed creation and can send again", async () => {
    const requestId = createPendingDraftWorktreeRequest()
    const draft: NewSessionDraftState = { ...openDraft(9), directoryOverride: "/repo-root", pendingWorktreeRequestId: requestId }
    useSessionUIStore.setState({ newSessionDraft: draft, currentSessionId: null, currentSessionDirectory: null })
    const sending = send("hello", "normal", draft)
    sending.catch(() => undefined)
    await flush()
    // Still the draft: the worktree is being made.
    expect(useSessionUIStore.getState().currentSessionId).toBeNull()
    expect(createSessionCalls).toEqual([])

    resolvePendingDraftWorktreeRequest(requestId, DIRECTORY)
    await flush()
    const sessionId = useSessionUIStore.getState().currentSessionId
    expect(sessionId).not.toBeNull()
    expect(createSessionCalls).toEqual([{ id: sessionId, directory: DIRECTORY }])

    creation.reject(new Error("offline"))
    await sending.then(() => null, () => null)

    const reopened = useSessionUIStore.getState().newSessionDraft
    expect(reopened).toMatchObject({ open: true, draftId: 9, pendingWorktreeRequestId: null, directoryOverride: DIRECTORY })

    creation = deferred<void>()
    const retry = send("hello", "normal", reopened)
    await flush()
    expect(createSessionCalls).toHaveLength(2)
    expect(createSessionCalls[1].directory).toBe(DIRECTORY)
    creation.resolve()
    await retry
    expect(sendCalls).toHaveLength(1)
  })

  test("a send that fails before the create response waits for it: a created session stays, with Send free again", async () => {
    // "/name" that no store knows gets one live lookup, which fails here
    // before the creation settles.
    const originalListCommands = opencodeClient.listCommands
    opencodeClient.listCommands = async () => { throw new Error("lookup failed") }
    try {
      const { sending, sessionId } = await startDraftSend(8, "/unknown-command")
      let settled = false
      sending.then(() => { settled = true }, () => { settled = true })
      await flush()
      expect(settled).toBe(false)
      expect(useSessionUIStore.getState().pendingDraftSends.get(sessionId)).toEqual({ draftId: 8, sessionCreated: false })

      creation.resolve()
      const error = await sending.then(() => null, (reason: DraftSendError) => reason)

      expect(error).toMatchObject({ sessionId, sessionCreated: true, message: "lookup failed" })
      const state = useSessionUIStore.getState()
      expect(state.currentSessionId).toBe(sessionId)
      expect(state.newSessionDraft.open).toBe(false)
      expect(state.pendingDraftSends.size).toBe(0)
      // The create marked it busy; the failed send takes that back.
      expect(childStores.getChild(DIRECTORY)?.getState().session_status[sessionId]).toEqual({ type: "idle" })
      expect(childStores.getChild(DIRECTORY)?.getState().session.map((session) => session.id)).toContain(sessionId)
    } finally {
      opencodeClient.listCommands = originalListCommands
    }
  })

  test("a created session whose first prompt fails keeps the session and rolls the message back", async () => {
    const usage = trackFeatures()
    opencodeClient.sendMessage = async () => {
      throw Object.assign(new Error("rejected"), { status: 400 })
    }
    const { sending, sessionId } = await startDraftSend(5)

    creation.resolve()
    const error = await sending.then(() => null, (reason: DraftSendError) => reason)

    usage.flush()
    expect(recorded).toEqual(["session_created"])
    expect(error).toBeInstanceOf(DraftSendError)
    expect(error).toMatchObject({ sessionId, sessionCreated: true })
    const state = useSessionUIStore.getState()
    expect(state.currentSessionId).toBe(sessionId)
    expect(state.newSessionDraft.open).toBe(false)
    expect(state.pendingDraftSends.size).toBe(0)
    expect(messagesOf(sessionId)).toEqual([])
    expect(childStores.getChild(DIRECTORY)?.getState().session.map((session) => session.id)).toContain(sessionId)
  })

  test("a draft opened meanwhile keeps the view when the first session gets created", async () => {
    const { sending, sessionId } = await startDraftSend(6)

    useSessionUIStore.getState().openNewSessionDraft()
    const nextDraft = useSessionUIStore.getState().newSessionDraft
    expect(nextDraft.open).toBe(true)
    expect(nextDraft.draftId).not.toBe(6)

    creation.resolve()
    await sending

    const state = useSessionUIStore.getState()
    expect(state.currentSessionId).toBeNull()
    expect(state.newSessionDraft).toBe(nextDraft)
    expect(messagesOf(sessionId)).toHaveLength(1)
    expect(sendCalls).toHaveLength(1)
  })

  test("switching away and back during creation shows the one message without a history read", async () => {
    const { sending, sessionId } = await startDraftSend(7)

    useSessionUIStore.getState().setCurrentSession("ses_other", DIRECTORY)
    creation.resolve()
    await sending
    expect(useSessionUIStore.getState().currentSessionId).toBe("ses_other")

    const readsBefore = historyReads
    useSessionUIStore.getState().setCurrentSession(sessionId, DIRECTORY)
    await flush()

    expect(useSessionUIStore.getState().currentSessionId).toBe(sessionId)
    expect(messagesOf(sessionId)).toHaveLength(1)
    expect(historyReads).toBe(readsBefore)
  })
})


describe("draft async ownership", () => {
  test("a runtime round trip during worktree preparation cannot create a session", async () => {
    const runtimeKey = getRuntimeKey()
    const apiBaseUrl = getRuntimeApiBaseUrl()
    const request = createPendingDraftWorktreeRequest()
    const draft = { ...openDraft(801), pendingWorktreeRequestId: request }
    useSessionUIStore.setState({ newSessionDraft: draft, currentSessionId: null, currentSessionDirectory: null })
    const pending = send('old runtime', 'normal', draft)
    pending.catch(() => undefined)
    await flush()
    switchRuntimeEndpoint({ apiBaseUrl: 'http://other-runtime.test', runtimeKey: 'other-runtime' })
    switchRuntimeEndpoint({ apiBaseUrl: apiBaseUrl || 'http://localhost', runtimeKey })
    resolvePendingDraftWorktreeRequest(request, DIRECTORY)
    creation.resolve()
    await expect(pending).rejects.toThrow('runtime changed')
    expect(createSessionCalls).toEqual([])
    expect(sendCalls).toEqual([])
  })

  test("an old create response cannot publish into a replaced directory manager", async () => {
    const { sending } = await startDraftSend(802)
    const replacement = new ChildStoreManager()
    const replacementSession = sessionRecord('new-owner', DIRECTORY)
    replacement.ensureChild(DIRECTORY, { bootstrap: false }).setState({ session: [replacementSession] })
    setActionRefs(replacement, () => DIRECTORY)
    setSyncRefs(opencodeClient.getSdkClient(), replacement, DIRECTORY)
    useSessionUIStore.setState({ currentSessionId: 'new-owner', currentSessionDirectory: DIRECTORY })
    creation.resolve()
    try {
      await expect(sending).rejects.toThrow()
      expect(replacement.getChild(DIRECTORY)?.getState().session.map((session) => session.id)).toEqual(['new-owner'])
      expect(useSessionUIStore.getState().currentSessionId).toBe('new-owner')
      expect(replacement.getChild(DIRECTORY)?.getState().session_status).toEqual({})
      expect(sendCalls).toEqual([])
    } finally { replacement.disposeAll() }
  })
})

test("review regression: runtime cancellation releases the first-send gate", async () => {
  const runtimeKey = getRuntimeKey()
  const apiBaseUrl = getRuntimeApiBaseUrl()
  const { sending, sessionId } = await startDraftSend(9001)
  useSessionUIStore.getState().prepareForRuntimeSwitch(runtimeKey)
  switchRuntimeEndpoint({ apiBaseUrl: 'http://other-runtime.test', runtimeKey: 'other-runtime' })
  useSessionUIStore.getState().restoreForRuntimeSwitch('other-runtime', runtimeKey)
  creation.resolve()
  await expect(sending).rejects.toThrow()
  switchRuntimeEndpoint({ apiBaseUrl: apiBaseUrl || 'http://localhost', runtimeKey })
  useSessionUIStore.getState().restoreForRuntimeSwitch(runtimeKey, 'other-runtime')
  expect(useSessionUIStore.getState().pendingDraftSends.has(sessionId)).toBe(false)
})


test("review regression: stale failure cannot roll back another owner", async () => {
  const { sending, sessionId } = await startDraftSend(9002)
  const replacement = new ChildStoreManager()
  const otherDirectory = "/replacement"
  const target = replacement.ensureChild(otherDirectory, { bootstrap: false })
  target.setState({ session: [sessionRecord(sessionId, otherDirectory)], session_status: { [sessionId]: {type:"busy"} } })
  setActionRefs(replacement, () => otherDirectory)
  setSyncRefs(opencodeClient.getSdkClient(), replacement, otherDirectory)
  creation.resolve()
  try {
    await expect(sending).rejects.toThrow()
    expect(target.getState().session_status[sessionId]).toEqual({type:"busy"})
  } finally { replacement.disposeAll() }
})


test("an obsolete first-send completion cannot release a replacement same-id gate", async () => {
  const { sending, sessionId } = await startDraftSend(9003)
  const nextGate = { draftId: 9004, sessionCreated: false }
  const runtimeKey = getRuntimeKey()
  const apiBaseUrl = getRuntimeApiBaseUrl()
  useSessionUIStore.getState().prepareForRuntimeSwitch(runtimeKey)
  switchRuntimeEndpoint({ apiBaseUrl: 'http://next-runtime.test', runtimeKey: 'next-runtime' })
  switchRuntimeEndpoint({ apiBaseUrl: apiBaseUrl || 'http://localhost', runtimeKey })
  useSessionUIStore.setState({ pendingDraftSends: new Map([[sessionId, nextGate]]) })
  creation.resolve()
  await expect(sending).rejects.toThrow()
  expect(useSessionUIStore.getState().pendingDraftSends.get(sessionId)).toBe(nextGate)
})

test("a failed prompt rolls back in a legitimate same-owner canonical directory", async () => {
  const canonical = '/repo/canonical'
  opencodeClient.createSession = async (params, directory) => {
    createSessionCalls.push({ id: params?.id, directory })
    await creation.promise
    return sessionRecord(params?.id ?? 'missing-id', canonical)
  }
  opencodeClient.sendMessage = async () => { throw Object.assign(new Error('rejected'), { status: 400 }) }
  const { sending, sessionId } = await startDraftSend(9005)
  creation.resolve()
  await expect(sending).rejects.toMatchObject({ sessionId, directory: canonical, sessionCreated: true })
  const destination = childStores.getChild(canonical)!
  expect(destination.getState().message[sessionId]).toEqual([])
  expect(destination.getState().session_status[sessionId]).toEqual({ type: 'idle' })
  expect(destination.getState().session.some((session) => session.id === sessionId)).toBe(true)
  expect(childStores.getChild(DIRECTORY)?.getState().message[sessionId]).toBeUndefined()
  expect(useSessionUIStore.getState().pendingDraftSends.has(sessionId)).toBe(false)
})
