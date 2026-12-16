import { beforeEach, describe, expect, mock, test } from "bun:test"
import { z } from "zod"
import { isAmbiguousSendFailure } from '@/sync/send-failure-classification'
import { adoptRelayTunnel, deactivateRelayTunnel } from "@/lib/relay/runtime-tunnel"
import type { RelayTunnelClient } from "@/lib/relay/tunnel-client"
import { useSpacesStore } from "@/lib/spaces/spaces-store"

// The generated `@opencode/client` runs for real here; only the runtime
// transport (`runtimeFetch`) and runtime identity are replaced. That keeps
// request fidelity (paths, query, headers, bodies) under test rather than
// whatever a hand-written SDK stub would accept.

type RuntimeFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

type CapturedRequest = {
  url: URL
  method: string
  headers: Headers
  body: unknown
  bytes?: number[]
}

const requests: CapturedRequest[] = []
const responses: Array<Response | Error | ((request: CapturedRequest) => Response | Error | Promise<Response | Error>)> = []
let runtimeKey = "test-runtime"

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })
const noContent = () => new Response(null, { status: 204 })

const runtimeFetchMock = mock<RuntimeFetch>(async (input, init) => {
  const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url, "http://runtime.test")
  const request: CapturedRequest = {
    url,
    method: String(init?.method ?? "GET").toUpperCase(),
    headers: new Headers(init?.headers),
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    bytes: init?.body instanceof Uint8Array ? Array.from(init.body) : undefined,
  }
  requests.push(request)
  const next = responses.shift()
  const resolved = typeof next === "function" ? await next(request) : next
  if (resolved instanceof Error) throw resolved
  if (resolved === HANG) return hangUntilAborted(init?.signal ?? undefined)
  return resolved ?? json({})
})

/** Sentinel response: the transport never answers, only an abort ends the wait. */
const HANG = new Response(null, { status: 599 })
const hangUntilAborted = (signal: AbortSignal | undefined) =>
  new Promise<Response>((_, reject) => {
    if (!signal) return
    // A real pending request keeps the event loop alive. AbortSignal.timeout does
    // not, and Bun on Windows then never fires it, so hold the loop until abort.
    const pending = setInterval(() => undefined, 1_000)
    const abort = () => {
      clearInterval(pending)
      reject(new DOMException("Aborted", "AbortError"))
    }
    if (signal.aborted) abort()
    else signal.addEventListener("abort", abort, { once: true })
  })

;(mock as unknown as { restore?: () => void }).restore?.()

mock.module("@/contexts/runtimeAPIRegistry", () => ({
  getRegisteredRuntimeAPIs: mock(() => null),
}))

mock.module("@/lib/runtime-url", () => ({
  getRuntimeUrlResolver: mock(() => ({
    api: () => "http://runtime.test/api",
  })),
}))

mock.module("@/lib/runtime-switch", () => ({
  getRuntimeApiBaseUrl: mock(() => ""),
  getRuntimeKey: mock(() => runtimeKey),
  captureRuntimeInstance: () => {
    const captured = runtimeKey
    return () => captured === runtimeKey
  },
}))

mock.module("@/lib/runtime-fetch", () => ({
  runtimeFetch: runtimeFetchMock,
}))

mock.module("@/lib/startupTrace", () => ({
  markStartupTrace: mock(() => undefined),
}))

const { OpencodeApiError, createRuntimeOpencodeClient, opencodeClient } = await import(`./client?client-test=${Date.now()}`)
const { readProjectConfigError } = await import("./configError")

const sessionInfo = {
  id: "ses_1",
  projectID: "proj_1",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 2 },
  title: "First",
  location: { directory: "/repo/app" },
}

beforeEach(() => {
  requests.length = 0
  responses.length = 0
  runtimeKey = "test-runtime"
  opencodeClient.setDirectory(undefined)
  opencodeClient.clearConfigCache()
})

describe('UI block answer input', () => {
  test('resumes through synthetic input with a stable caller id, metadata and directory', async () => {
    responses.push(json({ id: 'msg_block_retry' }))
    await opencodeClient.resumeWithSyntheticInput({
      runtimeKey, id: 'msg_block_retry', sessionId: 'ses_block', directory: '/repo/中文 folder',
      text: 'Choice A', metadata: { openchamberUiBlockAnswer: { block: 'block-key', messageId: 'msg_reply' } },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].url.pathname).toBe('/api/session/ses_block/synthetic')
    expect(requests[0].headers.get('x-opencode-directory')).toBe(encodeURIComponent('/repo/中文 folder'))
    expect(requests[0].body).toEqual({
      id: 'msg_block_retry', text: 'Choice A', resume: true,
      metadata: { openchamberUiBlockAnswer: { block: 'block-key', messageId: 'msg_reply' } },
    })
  })

  test('refuses an answer from a previous runtime before writing any input', async () => {
    await expect(opencodeClient.resumeWithSyntheticInput({
      runtimeKey: 'previous-runtime', id: 'msg_old', sessionId: 'ses_block', text: 'Choice A', metadata: {},
    })).rejects.toThrow()
    expect(requests).toHaveLength(0)
  })

  test('commits the staged branch through the official revert endpoint', async () => {
    responses.push(noContent())
    await opencodeClient.commitRevert('ses_block', '/repo/branch')
    expect(requests).toHaveLength(1)
    expect(requests[0].url.pathname).toBe('/api/session/ses_block/revert/commit')
    expect(requests[0].method).toBe('POST')
  })
})

describe('experimental OpenCode requests', () => {
  test('uses the text endpoint with the selected model and directory', async () => {
    responses.push(json({ location: { directory: '/repo/中文 folder' }, data: { text: 'generated' } }))
    expect(await opencodeClient.generateText('synthetic prompt', {
      directory: '/repo/中文 folder', model: { providerID: 'fixture', id: 'fixture-model' },
    })).toBe('generated')
    expect(requests[0].url.pathname).toBe('/api/experimental/generate/text')
    expect(requests[0].headers.get('x-opencode-directory')).toBe(encodeURIComponent('/repo/中文 folder'))
    expect(requests[0].body).toEqual({ prompt: 'synthetic prompt', model: { providerID: 'fixture', id: 'fixture-model' } })
    expect(requests[0].headers.get('x-opencode-capabilities') ?? '').not.toContain('experimental-media-uri')
  })

  test('preserves a typed missing-model response as a 404 generation failure', async () => {
    responses.push(json({ _tag: 'ModelNotFoundError', providerID: 'fixture', modelID: 'missing', message: 'Synthetic model unavailable' }, 404))
    await expect(opencodeClient.generateText('synthetic prompt')).rejects.toMatchObject({
      tag: 'ModelNotFoundError', status: 404, detail: 'Synthetic model unavailable',
    })
    expect(requests).toHaveLength(1)
  })

  test('connects and disconnects MCP on experimental paths', async () => {
    responses.push(noContent(), noContent())
    await opencodeClient.connectMcpServer('fixture/server', '/repo/中文 folder')
    await opencodeClient.disconnectMcpServer('fixture/server', '/repo/中文 folder')
    expect(requests.map(request => [request.method, request.url.pathname])).toEqual([
      ['POST', '/api/experimental/mcp/fixture%2Fserver/connect'],
      ['POST', '/api/experimental/mcp/fixture%2Fserver/disconnect'],
    ])
    expect(requests.every(request => request.headers.get('x-opencode-directory') === encodeURIComponent('/repo/中文 folder'))).toBe(true)
  })

  test('preserves binary temp-file writes and per-file failure', async () => {
    responses.push(
      json({ paths: { tmp: '/fixture/tmp' } }),
      (request) => json({ data: { path: request.url.searchParams.get('path') } }),
      json({ _tag: 'ForbiddenError', message: 'denied' }, 403),
      json({ data: { path: '/fixture/tmp/unrelated.bin' } }),
    )
    const results = await opencodeClient.writeOpenCodeTempFiles('/repo/中文 folder', [
      { filename: 'binary.bin', bytes: new Uint8Array([0, 1, 128, 255]) },
      { filename: 'refused.bin', bytes: new Uint8Array([9]) },
      { filename: 'unconfirmed.bin', bytes: new Uint8Array([2]) },
    ])
    const writes = requests.slice(1)
    const [written, refused, unconfirmed] = results
    expect(results).toHaveLength(3)
    expect(written).toEqual({ filename: 'binary.bin', path: writes[0].url.searchParams.get('path') })
    if (!refused || !unconfirmed || !('error' in refused) || !('error' in unconfirmed)) {
      throw new Error('Expected both writes to return an error')
    }
    expect(refused.filename).toBe('refused.bin')
    expect(unconfirmed.filename).toBe('unconfirmed.bin')
    expect(refused.error).toBeInstanceOf(Error)
    expect(unconfirmed.error).toBeInstanceOf(Error)
    expect(writes.map(request => request.method)).toEqual(['POST', 'POST', 'POST'])
    expect(writes[0].headers.get('content-type')).toBe('application/octet-stream')
    expect(writes.map(request => request.url.pathname)).toEqual(Array(3).fill('/api/experimental/fs/write'))
    expect(writes[0].bytes).toEqual([0, 1, 128, 255])
    expect(writes[0].url.searchParams.get('path')).toMatch(/^\/fixture\/tmp\/openchamber\/[a-f0-9]+\/binary\.bin$/)
    expect(writes.every(request => request.headers.get('x-opencode-directory') === encodeURIComponent('/repo/中文 folder'))).toBe(true)
  })
})

describe('runtime routing responses', () => {
  const routingFailureSchema = z.object({ message: z.string(), status: z.number() })
  const html = () => new Response('<!doctype html><title>OpenChamber</title>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
  const rejectedMessage = async (params: Parameters<typeof opencodeClient.sendMessage>[0]) => {
    try {
      await opencodeClient.sendMessage(params)
    } catch (error) {
      return { error, data: routingFailureSchema.parse(error) }
    }
    throw new Error('Expected the prompt to be rejected')
  }

  test('rejects an HTML prompt acknowledgement as a definite failure', async () => {
    responses.push(html())
    const error = await rejectedMessage({ id: 'ses_1', providerID: 'routing-html', text: 'hello' })
    expect(error.error).toBeInstanceOf(OpencodeApiError)
    expect(error.data.message).toContain('returned a web page instead of an API response')
    expect(error.data.status).toBe(200)
    expect(isAmbiguousSendFailure(error.error)).toBe(false)
  })

  test('rejects an HTML slash-command acknowledgement', async () => {
    responses.push(html())
    await expect(opencodeClient.sendCommand({ id: 'ses_1', command: 'review' })).rejects.toThrow('returned a web page instead of an API response')
  })

  test('does not cache an HTML configuration response', async () => {
    responses.push(html())
    await expect(opencodeClient.getConfig('/repo/html')).rejects.toThrow('returned a web page instead of an API response')
    responses.push(json([]))
    expect(await opencodeClient.getConfig('/repo/html')).toEqual({})
    expect(requests).toHaveLength(2)
  })

  test('a packaged routing 503 is definite and never trips the provider circuit', async () => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      responses.push(new Response('{"error":{"code":"runtime_unavailable"}}', {
        status: 503, headers: { 'content-type': 'application/json', 'x-openchamber-error': 'runtime-unavailable' },
      }))
      const error = await rejectedMessage({ id: 'ses_1', providerID: 'routing-unavailable', text: 'hello' })
      expect(error.data.message).toContain('runtime_unavailable')
      expect(error.data.status).toBe(503)
      expect(isAmbiguousSendFailure(error.error)).toBe(false)
    }
    responses.push(json({ data: { id: 'msg_accepted' } }))
    expect(await opencodeClient.sendMessage({ id: 'ses_1', providerID: 'routing-unavailable', text: 'hello', messageId: 'msg_accepted' })).toBe('msg_accepted')
    expect(requests).toHaveLength(7)
  })
})

describe("request fidelity", () => {
  test("project creation uses the OpenChamber directory route", async () => {
    responses.push(json({ success: true, restarted: false, path: "/repo/new" }))
    expect(await opencodeClient.createDirectory("/repo/new", { asProject: true }))
      .toEqual({ success: true, path: "/repo/new" })
    expect(requests[0].url.pathname).toBe("/api/openchamber/directory")
    expect(requests[0].method).toBe("POST")
    expect(requests[0].body).toEqual({ path: "/repo/new", create: true })
  })

  test("project activation uses the OpenChamber directory route without creation", async () => {
    const result = { success: true, restarted: false, path: "/repo/existing" }
    responses.push(json(result))
    expect(await opencodeClient.setOpenCodeWorkingDirectory("/repo/existing")).toEqual(result)
    expect(requests[0].url.pathname).toBe("/api/openchamber/directory")
    expect(requests[0].method).toBe("POST")
    expect(requests[0].body).toEqual({ path: "/repo/existing" })
  })

  test("a directory-scoped call carries the encoded directory header and lists that directory", async () => {
    responses.push(json({ data: [sessionInfo], cursor: { next: "c2" } }))
    const page = await opencodeClient.listSessionsPage({ directory: "/repo/app dir" })
    const request = requests[0]
    expect(request.url.origin + request.url.pathname).toBe("http://runtime.test/api/session")
    expect(request.url.searchParams.get("directory")).toBe("/repo/app dir")
    expect(request.url.searchParams.get("limit")).toBe("100")
    expect(request.headers.get("x-opencode-directory")).toBe(encodeURIComponent("/repo/app dir"))
    expect(page.sessions[0]).toMatchObject({ id: "ses_1", directory: "/repo/app", title: "First" })
    expect(page.cursor).toEqual({ next: "c2" })
  })

  test("a Windows network share reaches OpenCode with backslashes, so it stays a UNC path", async () => {
    responses.push(json({ data: [], cursor: {} }))
    await opencodeClient.listSessionsPage({ directory: "//100.64.0.1/share/repo" })
    expect(requests[0].headers.get("x-opencode-directory")).toBe(encodeURIComponent("\\\\100.64.0.1\\share\\repo"))
    expect(requests[0].url.searchParams.get("directory")).toBe("\\\\100.64.0.1\\share\\repo")

    responses.push(json({ data: sessionInfo }))
    await opencodeClient.createSession({}, "//100.64.0.1/share/repo")
    const { location } = z.object({ location: z.object({ directory: z.string() }) }).parse(requests[1].body)
    expect(location.directory).toBe("\\\\100.64.0.1\\share\\repo")
    responses.push(new Response(null, { status: 204 }))
    await opencodeClient.moveSession("ses_1", "//100.64.0.1/share/repo")
    expect(requests[2].body).toMatchObject({ directory: "\\\\100.64.0.1\\share\\repo" })
  })

  test("a session created on an explicit Default thinking level is created without a variant", async () => {
    responses.push(json({ data: sessionInfo }))
    await opencodeClient.createSession({ model: { id: "gpt-5.6-luna", providerID: "openai", variant: null } }, "/repo/app")
    expect(requests[0].url.pathname).toBe("/api/session")
    const { model } = z.object({ model: z.record(z.string(), z.string()) }).parse(requests[0].body)
    expect(model).toEqual({ id: "gpt-5.6-luna", providerID: "openai" })
  })

  test("releasing a location names its directory, never OpenCode's own", async () => {
    opencodeClient.setDirectory("/repo/current")
    responses.push(noContent())
    await opencodeClient.releaseLocation("/chats/2026-10-03/session-a b")
    expect(requests[0].url.pathname).toBe("/api/debug/location")
    expect(requests[0].method).toBe("DELETE")
    expect(requests[0].headers.get("x-opencode-directory")).toBe(encodeURIComponent("/chats/2026-10-03/session-a b"))

    await expect(opencodeClient.releaseLocation("")).rejects.toThrow()
    expect(requests).toHaveLength(1)
  })

  test("a global list sends no directory scope at all", async () => {
    opencodeClient.setDirectory("/repo/app")
    responses.push(json({ data: [], cursor: {} }))
    await opencodeClient.listSessionsPage({ global: true })
    expect(requests[0].url.searchParams.has("directory")).toBe(false)
    expect(requests[0].headers.has("x-opencode-directory")).toBe(false)
  })

  test("the active-session snapshot is the host's, except for a directory inside an isolated space", async () => {
    responses.push(json({ data: { ses_host: { type: "running" } } }))
    await opencodeClient.getActiveSessionStatuses("/repo/app")
    expect(requests[0].url.pathname).toBe("/api/session/active")
    expect(requests[0].headers.has("x-opencode-directory")).toBe(false)
    responses.push(json({ data: { ses_space: { type: "running" } } }))
    const statuses = await opencodeClient.getActiveSessionStatuses("/spaces/a1b2c3d4e5f6/app")
    // The space's directory travels on the request; `runtimeFetch` turns it into the space's prefix.
    expect(requests[1].url.pathname).toBe("/api/session/active")
    expect(requests[1].headers.get("x-opencode-directory")).toBe(encodeURIComponent("/spaces/a1b2c3d4e5f6/app"))
    expect(statuses).toEqual({ ses_space: { type: "busy" } })
  })

  test("a global page carries the isolated-space marks the host merged in, a directory page never does", async () => {
    const spaces = [{ id: "a1b2c3d4e5f6", name: "One", state: "stale", sessions: 1, projectDirectory: "/repo/app", directory: "/spaces/a1b2c3d4e5f6/app" }]
    responses.push(json({ data: [], cursor: {}, spaces }))
    const page = await opencodeClient.listSessionsPage({ global: true })
    expect(page.spaces).toEqual([{ id: "a1b2c3d4e5f6", name: "One", state: "stale", projectDirectory: "/repo/app", directory: "/spaces/a1b2c3d4e5f6/app" }])
    responses.push(json({ data: [], cursor: {}, spaces }))
    expect((await opencodeClient.listSessionsPage({ directory: "/repo/app" })).spaces).toBeUndefined()
    // A mark the client cannot read is no mark, not a broken list.
    responses.push(json({ data: [], cursor: {}, spaces: [{ id: "bad" }] }))
    expect((await opencodeClient.listSessionsPage({ global: true })).spaces).toBeUndefined()
  })
test('Windows drive roots remain absolute in directory selection and SDK client identity', () => {
  const previous = opencodeClient.getDirectory();
  try {
    opencodeClient.setDirectory('c:\\');
    expect(opencodeClient.getDirectory()).toBe('C:/');
    expect(opencodeClient.getScopedSdkClient('c:\\')).toBe(opencodeClient.getScopedSdkClient('C:/'));
    expect(opencodeClient.getScopedSdkClient('C:/')).not.toBe(opencodeClient.getScopedSdkClient('C:'));
  } finally {
    opencodeClient.setDirectory(previous);
  }
});

test('Windows separators and UNC representations share SDK clients without lowercasing directory names', () => {
  expect(opencodeClient.getScopedSdkClient('c:\\Users\\Developer\\Project\\'))
    .toBe(opencodeClient.getScopedSdkClient('C:/Users/Developer/Project'));
  expect(opencodeClient.getScopedSdkClient('\\\\Server\\Share\\Project\\'))
    .toBe(opencodeClient.getScopedSdkClient('//Server/Share/Project'));
  expect(opencodeClient.getScopedSdkClient('/repo/Project'))
    .not.toBe(opencodeClient.getScopedSdkClient('/repo/project'));
});

test('a drive-root system-info fallback stays absolute', async () => {
  responses.push(json({ directory: 'C:/', project: { id: 'project', directory: 'C:/', canonical: 'C:/' } }));
  expect((await opencodeClient.getSystemInfo()).homeDirectory).toBe('C:/');
});

  test("the current directory scopes calls that pass none", async () => {
    opencodeClient.setDirectory("/repo/current")
    responses.push(json({ location: {}, data: [] }))
    await opencodeClient.listAgents()
    expect(requests[0].url.pathname).toBe("/api/agent")
    expect(requests[0].headers.get("x-opencode-directory")).toBe(encodeURIComponent("/repo/current"))
  })

  test("invalidating an agent list starts a new request without letting the old request clear it", async () => {
    const wireAgent = (id: string) => ({
      id,
      name: id,
      mode: "subagent",
      request: { settings: {}, headers: {}, body: {} },
      hidden: false,
      permissions: [],
    })
    let releaseFirst: (response: Response) => void = () => undefined
    const firstResponse = new Promise<Response>((resolve) => {
      releaseFirst = resolve
    })
    responses.push(() => firstResponse)

    const first = opencodeClient.listAgents("/repo/agents")
    await Promise.resolve()
    expect(requests).toHaveLength(1)

    opencodeClient.invalidateAgentList("/repo/agents")
    responses.push(json({ location: {}, data: [wireAgent("new-agent")] }))
    const fresh = opencodeClient.listAgents("/repo/agents")
    expect(requests).toHaveLength(2)

    releaseFirst(json({ location: {}, data: [wireAgent("old-agent")] }))
    expect((await first)[0]?.name).toBe("old-agent")
    expect((await fresh)[0]?.name).toBe("new-agent")
  })
})

describe("error normalisation", () => {
  test("an invalid project config keeps its path and message reachable", async () => {
    const body = {
      name: "ConfigInvalidError",
      data: { path: "/repo/bad/opencode.json", message: "bad file reference: {file:./.secrets/token} does not exist" },
    }
    responses.push(json(body, 400))
    const error = await opencodeClient.listAgents("/repo/bad").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpencodeApiError)
    expect(readProjectConfigError(error)).toEqual({
      name: "ConfigInvalidError",
      path: "/repo/bad/opencode.json",
      message: "bad file reference: {file:./.secrets/token} does not exist",
    })
  })

  test("a tagged error body gets its HTTP status restored", async () => {
    responses.push(json({ _tag: "SessionNotFoundError", sessionID: "ses_x", message: "no such session" }, 404))
    const error = await opencodeClient.getSession("ses_x").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpencodeApiError)
    expect(error).toMatchObject({ status: 404, tag: "SessionNotFoundError", operation: "session.get" })
  })

  // Only routes that declare a 500 body deliver it: the generated client
  // cancels an undeclared status' body and reports the status alone.
  test("a declared 500 body keeps the log ref OpenCode printed next to its stack", async () => {
    responses.push(json({ _tag: "UnknownError", message: "Unexpected server error. Check server logs for details.", ref: "err_07817ddc" }, 500))
    const error = await opencodeClient.getSessionMessages("ses_x", { limit: 10 }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpencodeApiError)
    expect(error).toMatchObject({
      status: 500,
      tag: "UnknownError",
      ref: "err_07817ddc",
      detail: "Unexpected server error. Check server logs for details.",
    })
  })

  test("an undeclared 500 arrives without its body, so no ref can be quoted", async () => {
    responses.push(json({ _tag: "UnknownError", message: "boom", ref: "err_07817ddc" }, 500))
    const error = await opencodeClient.renameSession("ses_x", "Title").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpencodeApiError)
    expect(error).toMatchObject({ status: 500, operation: "session.update", ref: undefined })
  })

  test("an undeclared status is reported with that status", async () => {
    responses.push(new Response("boom", { status: 500 }))
    const error = await opencodeClient.getSession("ses_x").catch((e: unknown) => e)
    expect(error).toMatchObject({ status: 500, operation: "session.get" })
  })

  test("a transport failure has no status and stays outcome-unknown", async () => {
    responses.push(new TypeError("Failed to fetch"))
    const error = await opencodeClient.getSession("ses_x").catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpencodeApiError)
    expect((error as { status?: number }).status).toBeUndefined()
    // A lost response proves nothing about whether the server ran the request,
    // so a prompt send it fails must confirm before rolling the message back.
    expect(isAmbiguousSendFailure(error)).toBe(true)
  })

  test("fetchPermission maps 404 to resolved and everything else to unknown", async () => {
    responses.push(json({ _tag: "PermissionNotFoundError", message: "gone" }, 404))
    expect(await opencodeClient.fetchPermission("ses_1", "per_1")).toEqual({ state: "resolved" })
    responses.push(new Response("", { status: 502 }))
    expect(await opencodeClient.fetchPermission("ses_1", "per_1")).toEqual({ state: "unknown" })
    responses.push(json({ data: { id: "per_1", sessionID: "ses_1", action: "bash", resources: ["ls"] } }))
    expect(await opencodeClient.fetchPermission("ses_1", "per_1")).toMatchObject({
      state: "ok",
      permission: { id: "per_1", action: "bash" },
    })
    expect(requests[0].url.pathname).toBe("/api/session/ses_1/permission/per_1")
  })

  test('catalog and missing-location failures keep permission state unknown and form refresh failed', async () => {
    for (const error of [
      { _tag: 'ModelNotFoundError', providerID: 'fixture', modelID: 'missing', message: 'Catalog model missing' },
      { _tag: 'LocationNotFoundError', location: { directory: '/gone' }, message: 'Directory missing' },
    ]) {
      responses.push(json(error, 404))
      expect(await opencodeClient.fetchPermission('ses_1', 'per_1')).toEqual({ state: 'unknown' })
    }
    responses.push(json({ _tag: 'ServiceUnavailableError', service: 'plugin', message: 'Plugins activating' }, 503))
    expect(await opencodeClient.fetchPermission('ses_1', 'per_1')).toEqual({ state: 'unknown' })
    responses.push(json({ _tag: 'ServiceUnavailableError', service: 'plugin', message: 'Plugins activating' }, 503))
    await expect(opencodeClient.listPendingForms({ directories: ['/repo'] })).rejects.toBeInstanceOf(OpencodeApiError)
  })
})

describe("sendMessage", () => {
  test("switches model and agent, admits context as synthetic messages, then prompts", async () => {
    responses.push(noContent(), noContent(), json({ id: "syn_1" }), json({ id: "msg_1" }))
    const id = await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      model: { id: "gpt-5.6-luna", providerID: "openai" },
      agent: "build",
      text: "hello",
      messageId: "msg_1",
      context: [{ text: "selected code", metadata: { openchamberContext: { kind: "file-quote" } } as never }],
      agentMentions: [{ name: "explore", source: { value: "@explore", start: 0, end: 8 } }],
      directory: "/repo/app",
    })
    expect(id).toBe("msg_1")
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      "POST /api/session/ses_1/model",
      "POST /api/session/ses_1/agent",
      "POST /api/session/ses_1/synthetic",
      "POST /api/session/ses_1/prompt",
    ])
    expect(requests[0].body).toEqual({ model: { id: "gpt-5.6-luna", providerID: "openai" } })
    expect(requests[2].body).toMatchObject({ text: "selected code", resume: false, metadata: { openchamberContext: { kind: "file-quote" } } })
    expect(requests[3].body).toEqual({
      id: "msg_1",
      text: "hello",
      agents: [{ name: "explore", mention: { start: 0, end: 8, text: "@explore" } }],
    })
    expect(requests.every((r) => r.headers.get("x-opencode-directory") === encodeURIComponent("/repo/app"))).toBe(true)
  })

  test("beforeSend runs once every context part was admitted and right before the prompt leaves", async () => {
    const seen: string[] = []
    responses.push(
      json({ id: "syn_1" }),
      // The second context part answers late: beforeSend must still wait for it.
      async () => { await new Promise((resolve) => setTimeout(resolve, 20)); seen.push("context admitted"); return json({ id: "syn_2" }) },
      () => { seen.push("prompt request"); return json({ id: "msg_1" }) },
    )
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "hello",
      messageId: "msg_1",
      context: [{ text: "first" }, { text: "second" }],
      beforeSend: () => { seen.push("beforeSend") },
    })
    expect(seen).toEqual(["context admitted", "beforeSend", "prompt request"])
    expect(requests.map((r) => r.url.pathname)).toEqual([
      "/api/session/ses_1/synthetic",
      "/api/session/ses_1/synthetic",
      "/api/session/ses_1/prompt",
    ])
  })

  test("the inbox read retains resolved skill names for follow-up queue delivery", async () => {
    responses.push(json({ data: [{
      type: "user", id: "msg_skill", sessionID: "ses_1", time: { created: 1 }, delivery: "steer",
      payload: { text: "$audit", skills: [{ id: "code-audit", name: "audit" }] },
    }] }))
    const inbox = await opencodeClient.getSessionInbox("ses_1", "/repo")
    expect(inbox[0]).toMatchObject({ skills: ["audit"], info: { id: "msg_skill", pending: true } })
  })

  test("context ids travel with the synthetic messages and sort below the prompt id", async () => {
    responses.push(json({ id: "a" }), json({ id: "b" }), json({ id: "c" }))
    const id = await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "",
      context: [{ id: "msg_given", text: "first" }, { text: "second" }],
    })
    const [first, second] = requests.slice(0, 2).map((request) => request.body)
    expect(first).toMatchObject({ id: "msg_given", text: "first", metadata: { openchamberPromptID: id } })
    expect(second).toMatchObject({ text: "second", metadata: { openchamberPromptID: id } })
    const mintedID = z.object({ id: z.string().startsWith("msg_") }).parse(second).id
    expect(mintedID < id).toBe(true)
  })

  test("without a selection change only the prompt is sent, with files as URIs", async () => {
    responses.push(json({ id: "msg_2" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "look",
      messageId: "msg_2",
      files: [{ type: "file", mime: "text/markdown", filename: "notes.md", url: "data:text/markdown;base64,QQ==" }],
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].body).toEqual({
      id: "msg_2",
      text: "look",
      files: [{ uri: "data:text/plain;base64,QQ==", name: "notes.md" }],
    })
  })

  // OpenCode's `ModelRef.variant` is an optional string: a `null` is a 400
  // ("Expected string at [model][variant]") and the prompt never goes out.
  test("an explicit Default thinking level switches the model without a variant, never as null", async () => {
    responses.push(noContent(), json({ id: "msg_3" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      model: { id: "gpt-5.6-luna", providerID: "openai", variant: null },
      text: "hello",
      messageId: "msg_3",
    })
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      "POST /api/session/ses_1/model",
      "POST /api/session/ses_1/prompt",
    ])
    expect(requests[0].body).toEqual({ model: { id: "gpt-5.6-luna", providerID: "openai" } })
  })

  test("a chosen thinking level travels with the model switch", async () => {
    responses.push(noContent(), json({ id: "msg_4" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      model: { id: "gpt-5.6-luna", providerID: "openai", variant: "high" },
      text: "hello",
      messageId: "msg_4",
    })
    expect(requests[0].body).toEqual({ model: { id: "gpt-5.6-luna", providerID: "openai", variant: "high" } })
  })

  test("refuses to send when the runtime changed underneath the caller", async () => {
    await expect(
      opencodeClient.sendMessage({ runtimeKey: "other", id: "ses_1", providerID: "openai", text: "x" }),
    ).rejects.toThrow("runtime changed")
    expect(requests).toHaveLength(0)
  })

  // A runtime switch while the model switch is in flight: the agent switch,
  // context and prompt must not go to the new server.
  test("stops between the model and agent switch when the runtime changes mid-send", async () => {
    responses.push(() => {
      runtimeKey = "other"
      return noContent()
    })
    await expect(
      opencodeClient.sendMessage({
        runtimeKey: "test-runtime",
        id: "ses_1",
        providerID: "openai",
        model: { id: "m", providerID: "openai" },
        agent: "build",
        text: "hello",
        context: [{ text: "ctx" }],
      }),
    ).rejects.toThrow("runtime changed")
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/model"])
  })

  test("stops before the prompt when the runtime changes after the agent switch", async () => {
    responses.push(noContent(), () => {
      runtimeKey = "other"
      return noContent()
    })
    await expect(
      opencodeClient.sendMessage({
        runtimeKey: "test-runtime",
        id: "ses_1",
        providerID: "openai",
        model: { id: "m", providerID: "openai" },
        agent: "build",
        text: "hello",
      }),
    ).rejects.toThrow("runtime changed")
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/model", "/api/session/ses_1/agent"])
  })

  test("stops between context messages when the runtime changes", async () => {
    responses.push(() => {
      runtimeKey = "other"
      return json({ id: "syn_1" })
    })
    await expect(
      opencodeClient.sendMessage({
        runtimeKey: "test-runtime",
        id: "ses_1",
        providerID: "openai",
        text: "hello",
        context: [{ text: "one" }, { text: "two" }],
      }),
    ).rejects.toThrow("runtime changed")
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/synthetic"])
  })
})

describe("managed model scope refusal", () => {
  async function expectPromptRefusal(detail: string) {
    try {
      await opencodeClient.sendMessage({ id: "ses_1", providerID: "unihub", text: "hello" })
    } catch (error) {
      expect(error).toBeInstanceOf(OpencodeApiError)
      expect(error).toMatchObject({ detail, status: 403 })
      return
    }
    throw new Error("Expected the prompt to be refused")
  }

  test("preserves the restart-required refusal from the actual prompt response", async () => {
    responses.push(json({ error: "platform_model_scope_restart_required" }, 403))
    await expectPromptRefusal("platform_model_scope_restart_required")
    expect(requests.at(-1)?.url.pathname).toBe("/api/session/ses_1/prompt")
  })
  test("preserves a definite managed dispatch suspension from the prompt response", async () => {
    responses.push(json({ error: "platform_dispatch_suspended" }, 503))
    try {
      await opencodeClient.sendMessage({ id: "ses_1", providerID: "unihub", text: "hello" })
      throw new Error("Expected the prompt to be refused")
    } catch (error) {
      expect(error).toBeInstanceOf(OpencodeApiError)
      expect(error).toMatchObject({ detail: "platform_dispatch_suspended", status: 503 })
    }
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/prompt"])
  })
  test("does not treat unrelated or mismatched 503 responses as a suspension", async () => {
    for (const response of [json({ error: "other_unavailable" }, 503), json({ error: "platform_model_scope_restart_required" }, 503)]) {
      responses.push(response)
      try {
        await opencodeClient.sendMessage({ id: "ses_1", providerID: "unihub", text: "hello" })
        throw new Error("Expected the prompt to be refused")
      } catch (error) {
        expect(error).toBeInstanceOf(OpencodeApiError)
        expect(error).toMatchObject({ detail: "unexpected status", status: 503 })
      }
    }
  })
  test("leaves other session and unrelated 403 responses unchanged", async () => {
    responses.push(json({error:"other_forbidden"}, 403))
    await expectPromptRefusal("unexpected status")
  })

  test("ignores malformed refusal payloads", async () => {
    responses.push(new Response('{"error":', { status: 403, headers: { "content-type": "application/json" } }))
    await expectPromptRefusal("unexpected status")
  })

})

describe("undelivered prompt", () => {
  const unreachable = (status = 503) => new Response(null, {
    status, headers: { "x-openchamber-error": "opencode-unreachable" },
  })
  const path = "/api/session/ses_1/prompt"

  test("retries only the prompt, preserving its message id, files and delivery", async () => {
    const beforeSend = mock(() => undefined)
    const file = { type: "file" as const, mime: "text/plain", filename: "notes.txt", url: "data:text/plain;base64,YQ==" }
    responses.push(json({ id: "ctx" }), unreachable(), json({ id: "msg_retry" }))
    expect(await opencodeClient.sendMessage({
      id: "ses_1", providerID: "retry-fixture", text: "hello", files: [file], delivery: "steer",
      messageId: "msg_retry", context: [{ id: "ctx", text: "context" }], beforeSend,
    })).toBe("msg_retry")
    expect(requests.map((request) => request.url.pathname)).toEqual(["/api/session/ses_1/synthetic", path, path])
    expect(requests[1].body).toEqual({ id: "msg_retry", text: "hello", files: [{ uri: file.url, name: file.filename }], delivery: "steer" })
    expect(requests[2].body).toEqual(requests[1].body)
    expect(beforeSend).toHaveBeenCalledTimes(1)
  })

  test("does not resend on an unmarked 503, wrong status, or lost response", async () => {
    for (const response of [json({}, 503), unreachable(504), new TypeError("lost response")]) {
      responses.push(response)
      await expect(opencodeClient.sendMessage({ id: "ses_1", providerID: "retry-fixture", text: "hello" })).rejects.toThrow()
    }
    expect(requests.map((request) => request.url.pathname)).toEqual([path, path, path])
  })

  test("stops retrying when the runtime changes", async () => {
    responses.push(() => {
      runtimeKey = "other"
      return unreachable()
    })
    await expect(opencodeClient.sendMessage({
      id: "ses_1", providerID: "retry-fixture", text: "hello",
    })).rejects.toThrow("runtime changed")
    expect(requests.map((request) => request.url.pathname)).toEqual([path])
  })

  test("keeps another send behind the original prompt while it retries", async () => {
    let notifyFirst = () => {}
    const firstAttempt = new Promise<void>((resolve) => { notifyFirst = resolve })
    responses.push(() => { notifyFirst(); return unreachable() }, json({ id: "msg_first" }), json({ id: "msg_next" }))
    const first = opencodeClient.sendMessage({
      id: "ses_1", providerID: "retry-order", text: "first", messageId: "msg_first",
    })
    await firstAttempt
    const next = opencodeClient.sendMessage({
      id: "ses_1", providerID: "retry-order", text: "next", messageId: "msg_next",
    })
    expect(await Promise.all([first, next])).toEqual(["msg_first", "msg_next"])
    expect(requests.map((request) => request.body)).toEqual([
      { id: "msg_first", text: "first" },
      { id: "msg_first", text: "first" },
      { id: "msg_next", text: "next" },
    ])
  })

  test("interrupt stops an undelivered prompt from resending", async () => {
    let notifyFirst = () => {}
    const firstAttempt = new Promise<void>((resolve) => { notifyFirst = resolve })
    responses.push(() => { notifyFirst(); return unreachable() }, json({ interrupted: false }))
    const sending = opencodeClient.sendMessage({ id: "ses_1", providerID: "retry-abort", text: "first" })
    const outcome = sending.catch(String)
    await firstAttempt
    await opencodeClient.abortSession("ses_1")
    expect(await outcome).toContain("OpenCode could not be reached")
    expect(requests.map((request) => request.url.pathname)).toEqual([path, "/api/session/ses_1/interrupt"])
  })
})

test("records a creation skill on the target session without resuming it", async () => {
  responses.push(new Response(null, { status: 204 }))
  await opencodeClient.activateSessionSkill("ses_1", "superweb", "/repo/app")
  expect(requests.map((request) => `${request.method} ${request.url.pathname}`)).toEqual([
    "POST /api/experimental/session/ses_1/skill",
  ])
  expect(requests[0].body).toEqual({ id: "superweb", resume: false })
})

describe("sendMessage with inline skills", () => {
  const skillInfo = (id: string, name = id) => ({ id, name, path: `/skills/${id}/SKILL.md`, content: "body" })
  const instructionFor = (names: readonly string[]) => (names.length ? `use: ${names.join(",")}` : null)

  test("attaches known skills to the prompt by id, without an instruction", async () => {
    responses.push(json({}), json({ location: { directory: "/repo/app" }, data: [skillInfo("deploy"), skillInfo("code-audit", "audit")] }), json({ id: "msg_1" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "/audit then /deploy",
      messageId: "msg_1",
      delivery: "steer",
      directory: "/repo/app",
      skills: { names: ["audit", "deploy"], instructionFor },
    })
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual(["GET /api/model/default", "GET /api/skill", "POST /api/session/ses_1/prompt"])
    expect(requests[0].headers.get("x-opencode-directory")).toBe(encodeURIComponent("/repo/app"))
    expect(requests[2].body).toEqual({
      id: "msg_1",
      text: "/audit then /deploy",
      skills: [{ id: "code-audit" }, { id: "deploy" }],
      delivery: "steer",
    })
  })

  test("names OpenCode does not list fall back to an instruction admitted before the prompt", async () => {
    responses.push(json({}), json({ location: { directory: "/repo/app" }, data: [skillInfo("deploy")] }), json({ id: "syn_1" }), json({ id: "msg_1" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "x",
      messageId: "msg_1",
      skills: { names: ["deploy", "ghost"], instructionFor },
    })
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/model/default", "/api/skill", "/api/session/ses_1/synthetic", "/api/session/ses_1/prompt"])
    expect(requests[2].body).toMatchObject({ text: "use: ghost", resume: false })
    expect(requests[3].body).toMatchObject({ skills: [{ id: "deploy" }] })
  })

  test("a failed skill list still sends, naming every skill in the instruction", async () => {
    responses.push(json({}), json({ _tag: "UnknownError", message: "boom" }, 500), json({ id: "syn_1" }), json({ id: "msg_1" }))
    await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "x",
      messageId: "msg_1",
      skills: { names: ["deploy"], instructionFor },
    })
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/model/default", "/api/skill", "/api/session/ses_1/synthetic", "/api/session/ses_1/prompt"])
    expect(requests[2].body).toMatchObject({ text: "use: deploy" })
    const promptBody = requests[3].body
    expect(typeof promptBody === "object" && promptBody !== null && "skills" in promptBody).toBe(false)
  })

  test("a skill removed before the prompt resends the same message with the instruction", async () => {
    responses.push(
      json({}), json({ location: { directory: "/repo/app" }, data: [skillInfo("deploy")] }),
      json({ _tag: "InvalidRequestError", message: "Skill not found: deploy", field: "skills" }, 400),
      json({ id: "syn_1" }),
      json({ id: "msg_1" }),
    )
    const id = await opencodeClient.sendMessage({
      id: "ses_1",
      providerID: "openai",
      text: "x",
      messageId: "msg_1",
      skills: { names: ["deploy"], instructionFor },
    })
    expect(id).toBe("msg_1")
    expect(requests.map((r) => r.url.pathname)).toEqual([
      "/api/model/default",
      "/api/skill",
      "/api/session/ses_1/prompt",
      "/api/session/ses_1/synthetic",
      "/api/session/ses_1/prompt",
    ])
    expect(requests[2].body).toMatchObject({ id: "msg_1", skills: [{ id: "deploy" }] })
    expect(requests[3].body).toMatchObject({ text: "use: deploy" })
    expect(requests[4].body).toEqual({ id: "msg_1", text: "x" })
  })

  test("other prompt rejections are not retried", async () => {
    responses.push(json({}), json({ location: { directory: "/repo/app" }, data: [skillInfo("deploy")] }), json({ _tag: "InvalidRequestError", message: "Attachment too big", field: "files" }, 400))
    await expect(
      opencodeClient.sendMessage({ id: "ses_1", providerID: "openai", text: "x", skills: { names: ["deploy"], instructionFor } }),
    ).rejects.toThrow()
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/model/default", "/api/skill", "/api/session/ses_1/prompt"])
  })
})

describe("Auto attachment preflight", () => {
  const model = { providerID: "openchamber", id: "auto" }
  const files = [{ type: "file" as const, mime: "application/pdf", filename: "scan.pdf", url: "data:application/pdf;base64,AQID", preserveMime: true }]
  const preflight = "/api/routing/sessions/ses_1/prepare-send"
  const session = "/api/session/ses_1"
  const pathText = "Read this\n\n[scan.pdf](</kernel/tmp/scan.pdf>)"
  const attachmentFailure = () => json({ _tag: "InvalidRequestError", message: "Could not prepare attachment paths." }, 400)
  const prepared = () => json({ ticket: "oc-auto-checkpoint", text: pathText, files: [] })

  test("safe retry uses the existing Auto ticket and does not prepare the attachment again", async () => {
    responses.push(
      noContent(), prepared(), json({ id: "ctx" }),
      new Response(null, { status: 503, headers: { "x-openchamber-error": "opencode-unreachable" } }),
      json({ id: "msg_auto_retry" }),
    )
    expect(await opencodeClient.sendMessage({
      id: "ses_1", directory: "/repo", model, providerID: model.providerID, text: "Read this", files,
      messageId: "msg_auto_retry", context: [{ id: "ctx", text: "Context" }],
    })).toBe("msg_auto_retry")
    expect(requests.map((request) => request.url.pathname)).toEqual([
      `${session}/model`, preflight, `${session}/synthetic`, `${session}/prompt`, `${session}/prompt`,
    ])
    expect(requests[3].body).toEqual(requests[4].body)
    expect(requests.slice(3).map((request) => request.headers.get("idempotency-key")))
      .toEqual(["oc-auto-checkpoint", "oc-auto-checkpoint"])
  })

  test("an attachment write failure admits no context and retry preserves memory and skill fallback order", async () => {
    const params = {
      id: "ses_1", directory: "/repo", model, providerID: model.providerID, text: "Read this", files,
      messageId: "msg_attachment",
      context: [{ id: "msg_memory", text: "remembered context", metadata: { memory: true } }],
      skills: { names: ["deploy", "unlisted"], instructionFor: (names: readonly string[]) => names.length ? `use: ${names.join(", ")}` : null },
      delivery: "steer" as const,
    }
    responses.push(noContent(), attachmentFailure())
    await expect(opencodeClient.sendMessage(params)).rejects.toThrow("Could not prepare attachment paths.")
    expect(requests.map((request) => request.url.pathname)).toEqual([`${session}/model`, preflight])
    expect(requests[1].body).toMatchObject({
      id: "msg_attachment", text: "Read this", files: [{ uri: files[0].url, name: "scan.pdf" }],
    })
    expect(requests[1].url.searchParams.get("directory")).toBe("/repo")

    requests.length = 0
    responses.push(
      noContent(), prepared(), json({}),
      json({ location: { directory: "/repo" }, data: [{ id: "deploy", name: "deploy", path: "/skills/deploy/SKILL.md", content: "fixture" }] }),
      json({ id: "msg_memory" }), json({ id: "msg_unlisted" }),
      json({ _tag: "InvalidRequestError", message: "Skill not found: deploy", field: "skills" }, 400),
      json({ id: "msg_skill_fallback" }), json({ id: "msg_attachment" }),
    )
    expect(await opencodeClient.sendMessage(params)).toBe("msg_attachment")
    expect(requests.map((request) => request.url.pathname)).toEqual([
      `${session}/model`, preflight, "/api/model/default", "/api/skill",
      `${session}/synthetic`, `${session}/synthetic`, `${session}/prompt`, `${session}/synthetic`, `${session}/prompt`,
    ])
    expect(requests[4].body).toMatchObject({ id: "msg_memory", text: "remembered context", metadata: { memory: true }, delivery: "steer", resume: false })
    expect(requests[5].body).toMatchObject({ text: "use: unlisted" })
    expect(requests[6].body).toMatchObject({ id: "msg_attachment", text: pathText, skills: [{ id: "deploy" }], delivery: "steer" })
    expect(requests[7].body).toMatchObject({ text: "use: deploy" })
    expect(requests[8].body).toEqual({ id: "msg_attachment", text: pathText, delivery: "steer" })
    expect([requests[6], requests[8]].map((request) => request.headers.get("idempotency-key")))
      .toEqual(["oc-auto-checkpoint", "oc-auto-checkpoint"])
  })

  test("a command retries attachment preparation before carrying its synthetic context", async () => {
    const params = { id: "ses_1", directory: "/repo", model, command: "review", arguments: "Read this", files,
      context: [{ id: "msg_quote", text: "quoted context" }] }
    responses.push(noContent(), attachmentFailure())
    await expect(opencodeClient.sendCommand(params)).rejects.toThrow("Could not prepare attachment paths.")
    expect(requests.map((request) => request.url.pathname)).toEqual([`${session}/model`, preflight])
    expect(requests[1].body).toMatchObject({ name: "review", text: "Read this" })

    requests.length = 0
    responses.push(noContent(), prepared(), json({ id: "msg_quote" }), noContent())
    await opencodeClient.sendCommand(params)
    expect(requests.map((request) => request.url.pathname)).toEqual([`${session}/model`, preflight, `${session}/synthetic`, `${session}/command`])
    expect(requests[2].body).toMatchObject({ id: "msg_quote", text: "quoted context", resume: false })
    expect(requests[3].body).toEqual({ name: "review", text: pathText })
    expect(requests[3].headers.get("idempotency-key")).toBe("oc-auto-checkpoint")
  })
})

describe("sendCommand", () => {
  test("switches model and agent, then runs the command", async () => {
    responses.push(noContent(), noContent(), noContent())
    await opencodeClient.sendCommand({
      runtimeKey: "test-runtime",
      id: "ses_1",
      model: { id: "m", providerID: "openai" },
      agent: "build",
      command: "review",
      arguments: "src",
    })
    expect(requests.map((r) => r.url.pathname)).toEqual([
      "/api/session/ses_1/model",
      "/api/session/ses_1/agent",
      "/api/session/ses_1/command",
    ])
    expect(requests[2].body).toMatchObject({ name: "review", text: "src" })
  })

  test("stops after the model switch when the runtime changes mid-command", async () => {
    responses.push(() => {
      runtimeKey = "other"
      return noContent()
    })
    await expect(
      opencodeClient.sendCommand({
        runtimeKey: "test-runtime",
        id: "ses_1",
        model: { id: "m", providerID: "openai" },
        agent: "build",
        command: "review",
      }),
    ).rejects.toThrow("runtime changed")
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/model"])
  })

  test("stops before the command when the runtime changes after the agent switch", async () => {
    responses.push(() => {
      runtimeKey = "other"
      return noContent()
    })
    await expect(
      opencodeClient.sendCommand({ runtimeKey: "test-runtime", id: "ses_1", agent: "build", command: "review" }),
    ).rejects.toThrow("runtime changed")
    expect(requests.map((r) => r.url.pathname)).toEqual(["/api/session/ses_1/agent"])
  })
})

describe("messages and config", () => {
  test("getSessionMessages projects a page into domain messages and parts", async () => {
    responses.push(
      json({
        data: [
          { id: "msg_u", type: "user", time: { created: 1 }, text: "hi" },
          {
            id: "msg_a",
            type: "assistant",
            time: { created: 2, completed: 3 },
            agent: "build",
            model: { id: "m", providerID: "p" },
            content: [{ type: "text", text: "hello" }],
          },
        ],
        cursor: { previous: "p1" },
      }),
    )
    const page = await opencodeClient.getSessionMessages("ses_1", { limit: 20, order: "asc" })
    expect(requests[0].url.pathname).toBe("/api/session/ses_1/message")
    expect(requests[0].url.searchParams.get("limit")).toBe("20")
    expect(requests[0].url.searchParams.get("order")).toBe("asc")
    expect(page.items.map((item: { info: { role: string } }) => item.info.role)).toEqual(["user", "assistant"])
    expect(page.items[0].parts[0]).toMatchObject({ type: "text", text: "hi", id: "msg_u:text:0" })
    expect(page.items[1].parts[0]).toMatchObject({ type: "text", text: "hello", id: "msg_a:text:0" })
    expect(page.cursor).toEqual({ previous: "p1" })
  })

  test("a page shorter than the limit drops the next cursor the server still attaches", async () => {
    responses.push(json({
      data: [{ id: "msg_only", type: "user", time: { created: 1 }, text: "hi" }],
      cursor: { previous: "p1", next: "n1" },
    }))
    const short = await opencodeClient.getSessionMessages("ses_1", { limit: 20 })
    expect(short.cursor).toEqual({ previous: "p1" })

    responses.push(json({
      data: [{ id: "msg_only", type: "user", time: { created: 1 }, text: "hi" }],
      cursor: { previous: "p1", next: "n1" },
    }))
    const full = await opencodeClient.getSessionMessages("ses_1", { limit: 1 })
    expect(full.cursor).toEqual({ previous: "p1", next: "n1" })
  })

  test("asks for shelled pages only from a server that lists the capability, and stops when the header is refused", async () => {
    const pageRequests = () => requests.filter((request) => request.url.pathname === "/api/session/ses_1/message")
    const learnCapability = async (capabilities: string[]) => {
      responses.push(json({ compatibility: { capabilities } }))
      opencodeClient.learnMessagePageShellsSupport()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    runtimeKey = "shells-old-server"
    await learnCapability(["api.health.v1"])
    responses.push(json({ data: [], cursor: {} }))
    await opencodeClient.getSessionMessages("ses_1", { limit: 20, partShells: true })
    expect(pageRequests().map((request) => request.headers.get("x-openchamber-part-shells"))).toEqual([null])

    requests.length = 0
    runtimeKey = "shells-refused-header"
    await learnCapability(["api.message-part-shells.v1"])
    // The first page's header is refused on the way (CORS, a proxy); the
    // plain page works, so later pages are plain too.
    responses.push(new TypeError("Failed to fetch"), json({ data: [], cursor: {} }), json({ data: [], cursor: {} }))
    await opencodeClient.getSessionMessages("ses_1", { limit: 20, partShells: true })
    await opencodeClient.getSessionMessages("ses_1", { limit: 20, partShells: true })
    expect(pageRequests().map((request) => request.headers.get("x-openchamber-part-shells"))).toEqual(["v1", null, null])
  })

  test("a page lost to a relay tunnel drop keeps asking for shelled pages", async () => {
    const pageRequests = () => requests.filter((request) => request.url.pathname === "/api/session/ses_1/message")
    runtimeKey = "shells-relay"
    responses.push(json({ compatibility: { capabilities: ["api.message-part-shells.v1"] } }))
    opencodeClient.learnMessagePageShellsSupport()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const tunnel: RelayTunnelClient = {
      async fetch() { throw new Error("the client routes through runtimeFetch") },
      openWebSocket() { throw new Error("no sockets here") },
      getStatus: () => ({ state: "connected" }),
      subscribeStatus: () => () => undefined,
      retry: () => undefined,
      close: () => undefined,
    }
    adoptRelayTunnel({ relayUrl: "wss://relay.test", serverId: "fixture", hostEncPubJwk: {} }, tunnel)
    try {
      responses.push(new Error("relay tunnel reset: relay keepalive timeout"), json({ data: [], cursor: {} }))
      await expect(opencodeClient.getSessionMessages("ses_1", { limit: 20, partShells: true })).rejects.toThrow("transport failure")
      await opencodeClient.getSessionMessages("ses_1", { limit: 20, partShells: true })
      expect(pageRequests().map((request) => request.headers.get("x-openchamber-part-shells"))).toEqual(["v1", "v1"])
    } finally {
      deactivateRelayTunnel()
    }
  })

  test("a cursor is never combined with an order", async () => {
    responses.push(json({ data: [], cursor: {} }))
    await opencodeClient.getSessionMessages("ses_1", { cursor: "abc", order: "asc" })
    expect(requests[0].url.searchParams.get("cursor")).toBe("abc")
    expect(requests[0].url.searchParams.has("order")).toBe(false)
  })

  test("getConfig folds documents and serves the fold from cache", async () => {
    responses.push(
      json([
        { type: "document", path: "/g.json", info: { model: "a", agents: { build: {} } } },
        { type: "document", path: "/p.json", info: { model: "b" } },
      ]),
    )
    const first = await opencodeClient.getConfig("/repo/app")
    const second = await opencodeClient.getConfig("/repo/app")
    expect(first).toEqual({ model: "b", agents: { build: {} } })
    expect(second).toBe(first)
    expect(requests).toHaveLength(1)
  })

  test("getProvidersForConfig gathers providers, models, and the default", async () => {
    responses.push(
      (request) =>
        request.url.pathname === "/api/provider"
          ? json({ location: {}, data: [{ id: "openai", name: "OpenAI" }] })
          : request.url.pathname === "/api/model"
            ? json({ location: {}, data: [{ id: "openai/x", modelID: "x", providerID: "openai" }] })
            : json({ location: {}, data: { id: "openai/x", modelID: "x", providerID: "openai" } }),
      (request) =>
        request.url.pathname === "/api/provider"
          ? json({ location: {}, data: [{ id: "openai", name: "OpenAI" }] })
          : request.url.pathname === "/api/model"
            ? json({ location: {}, data: [{ id: "openai/x", modelID: "x", providerID: "openai" }] })
            : json({ location: {}, data: { id: "openai/x", modelID: "x", providerID: "openai" } }),
      (request) =>
        request.url.pathname === "/api/provider"
          ? json({ location: {}, data: [{ id: "openai", name: "OpenAI" }] })
          : request.url.pathname === "/api/model"
            ? json({ location: {}, data: [{ id: "openai/x", modelID: "x", providerID: "openai" }] })
            : json({ location: {}, data: { id: "openai/x", modelID: "x", providerID: "openai" } }),
    )
    const catalog = await opencodeClient.getProvidersForConfig("/repo/app")
    expect(catalog.providers).toEqual([{ id: "openai", name: "OpenAI" }])
    expect(catalog.models).toHaveLength(1)
    expect(catalog.default).toEqual({ id: "x", providerID: "openai" })
  })

  for (const { label, variants } of [
    { label: "missing", variants: undefined },
    { label: "null", variants: null },
    { label: "keyed object", variants: { default: {} } },
  ]) {
    test(`a live model catalog with ${label} variants can be read by the chat renderer`, async () => {
      const model = { id: "opencode-go/glm-5.3-flash", modelID: "glm-5.3-flash", providerID: "opencode-go", variants }
      const answer = (request: CapturedRequest) =>
        request.url.pathname === "/api/provider"
          ? json({ location: {}, data: [{ id: "opencode-go", name: "OpenCode Go" }] })
          : request.url.pathname === "/api/model"
            ? json({ location: {}, data: [model] })
            : json({ location: {}, data: model })
      responses.push(answer, answer, answer)

      const catalog = await opencodeClient.getProvidersForConfig("/repo/app")
      expect(catalog.models[0]?.variants.map((variant: { id: string }) => variant.id) ?? []).toEqual([])
      expect(catalog.models[0]).toEqual({ ...model, variants: [] })
    })
  }

  test("a live model catalog keeps variant ids and settings from valid arrays", async () => {
    const variants = [{ id: "high", settings: { reasoningEffort: "high" } }, { id: "low", settings: {} }]
    const model = { id: "opencode-go/glm-5.3-flash", modelID: "glm-5.3-flash", providerID: "opencode-go", variants }
    const answer = (request: CapturedRequest) =>
      request.url.pathname === "/api/provider"
        ? json({ location: {}, data: [] })
        : request.url.pathname === "/api/model"
          ? json({ location: {}, data: [model] })
          : json({ location: {}, data: model })
    responses.push(answer, answer, answer)

    const catalog = await opencodeClient.getProvidersForConfig("/repo/app")
    expect(catalog.models[0]?.variants.map((variant: { id: string }) => variant.id)).toEqual(["high", "low"])
    expect(catalog.models[0]).toEqual(model)
  })

  test("providers are asked only after the models answered", async () => {
    // OpenCode 2.0.27+ holds the model routes until the directory's plugins are
    // active; a provider read sent alongside answers before them, empty.
    const answer = (request: CapturedRequest) =>
      request.url.pathname === "/api/provider"
        ? json({ location: {}, data: [{ id: "openai", name: "OpenAI" }] })
        : request.url.pathname === "/api/model"
          ? json({ location: {}, data: [{ id: "openai/x", modelID: "x", providerID: "openai" }] })
          : json({ location: {}, data: { id: "openai/x", modelID: "x", providerID: "openai" } })
    responses.push(answer, answer, answer)
    const before = requests.length

    await opencodeClient.getProvidersForConfig("/repo/app")
    expect(requests.slice(before).map((request) => request.url.pathname)).toEqual([
      "/api/model",
      "/api/model/default",
      "/api/provider",
    ])
  })

  test("a fresh provider read waits out the one in flight and reads again", async () => {
    const answer = (request: CapturedRequest) =>
      request.url.pathname === "/api/provider"
        ? json({ location: {}, data: [{ id: "openai", name: "OpenAI" }] })
        : request.url.pathname === "/api/model"
          ? json({ location: {}, data: [{ id: "openai/x", modelID: "x", providerID: "openai" }] })
          : json({ location: {}, data: { id: "openai/x", modelID: "x", providerID: "openai" } })
    responses.push(answer, answer, answer, answer, answer, answer)
    const before = requests.length

    const first = opencodeClient.getProvidersForConfig("/repo/app")
    const joined = opencodeClient.getProvidersForConfig("/repo/app")
    const fresh = opencodeClient.getProvidersForConfig("/repo/app", { fresh: true })
    const [firstCatalog, joinedCatalog, freshCatalog] = await Promise.all([first, joined, fresh])

    // One catalog read is three requests: the joined call adds none, the fresh one three more.
    expect(requests.length - before).toBe(6)
    expect(joinedCatalog).toBe(firstCatalog)
    expect(freshCatalog).not.toBe(firstCatalog)
  })
})

describe("providers of an isolated space", () => {
  const providerAnswer = (request: CapturedRequest) =>
    request.url.pathname.endsWith("/provider")
      ? json({ location: {}, data: [{ id: "lighthouse", name: "Lighthouse" }] })
      : request.url.pathname.endsWith("/model")
        ? json({ location: {}, data: [{ id: "lighthouse/q", modelID: "q", providerID: "lighthouse" }] })
        : json({ location: {}, data: { id: "lighthouse/q", modelID: "q", providerID: "lighthouse" } })

  test("are the host's in the project the space was made from, so a provider of that project's own config is there", async () => {
    const space = "/spaces/a1b2c3d4e5f6/app"
    useSpacesStore.getState().applyMarks([{ id: "a1b2c3d4e5f6", name: "One", state: "complete", projectDirectory: "/repo/app", directory: space }])
    try {
      responses.push(providerAnswer, providerAnswer, providerAnswer, providerAnswer)
      const before = requests.length
      const catalog = await opencodeClient.getProvidersForConfig(space)
      expect(catalog.providers).toEqual([{ id: "lighthouse", name: "Lighthouse" }])
      const made = requests.slice(before)
      const providerIndex = made.findIndex((request) => request.url.pathname.endsWith("/provider"))
      const provider = made[providerIndex]
      expect(provider?.url.pathname).toBe("/api/provider")
      expect(provider?.headers.get("x-opencode-directory")).toBe(encodeURIComponent("/repo/app"))
      // The host project may have stopped: its model route, which waits for the location to start,
      // is read before its providers, as for any folder.
      const projectModels = made.findIndex((request) => request.url.pathname.endsWith("/model") && request.headers.get("x-opencode-directory") === encodeURIComponent("/repo/app"))
      expect(projectModels).toBeGreaterThanOrEqual(0)
      expect(projectModels).toBeLessThan(providerIndex)
    } finally {
      useSpacesStore.getState().applyMarks([])
    }
  })

  test("are the host's, asked with no directory while the space's project is unknown, while models come from the space", async () => {
    const space = "/spaces/a1b2c3d4e5f6/app"
    const answer = (request: CapturedRequest) =>
      request.url.pathname.endsWith("/provider")
        ? json({ location: {}, data: [{ id: "anthropic", name: "Anthropic" }] })
        : request.url.pathname.endsWith("/model")
          ? json({ location: {}, data: [{ id: "anthropic/x", modelID: "x", providerID: "anthropic" }] })
          : json({ location: {}, data: { id: "anthropic/x", modelID: "x", providerID: "anthropic" } })
    responses.push(answer, answer, answer)
    const before = requests.length
    const catalog = await opencodeClient.getProvidersForConfig(space)
    expect(catalog.providers).toEqual([{ id: "anthropic", name: "Anthropic" }])
    const made = requests.slice(before)
    const provider = made.find((request) => request.url.pathname.endsWith("/provider"))
    const model = made.find((request) => request.url.pathname.endsWith("/model"))
    // The host refuses its provider routes across the boundary, and a space directory without the
    // prefix; the provider list names neither.
    expect(provider?.url.pathname).toBe("/api/provider")
    expect(provider?.headers.get("x-opencode-directory")).toBeNull()
    expect(provider?.url.searchParams.get("directory")).toBeNull()
    expect(model?.url.pathname.includes("/spaces/a1b2c3d4e5f6/") || model?.headers.get("x-opencode-directory") === encodeURIComponent(space)).toBe(true)
  })
})

describe("read timeouts (#2470)", () => {
  test("a hanging read fails after the timeout while a POST is left alone", async () => {
    const client = createRuntimeOpencodeClient({ baseUrl: "http://runtime.test/api", requestTimeoutMs: 20 })
    responses.push(HANG)
    // The raw client reports transport failures as ClientError("Transport") with the cause attached.
    const failure = await client.server.info().catch((error: Error) => error)
    expect(failure).toMatchObject({ reason: "Transport", cause: { message: "OpenCode request timed out after 20ms" } })

    let settled = false
    responses.push(HANG)
    void client.session.interrupt({ sessionID: "ses_1" }).then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(settled).toBe(false)
  })
})

describe("sendCommand context", () => {
  test("delivers attached context as non-resuming synthetic messages before the command", async () => {
    responses.push(new Response(null, { status: 204 })) // model switch
    responses.push(new Response(null, { status: 204 })) // agent switch
    responses.push(json({ data: { id: "msg_ctx" } })) // synthetic
    responses.push(new Response(null, { status: 204 })) // command
    await opencodeClient.sendCommand({
      id: "ses_1",
      model: { providerID: "p", modelID: "m" },
      agent: "build",
      command: "review",
      arguments: "src",
      context: [{ text: "quoted selection", description: "Selection" }],
    })
    const paths = requests.map((request) => request.url.pathname)
    expect(paths.at(-2)).toBe("/api/session/ses_1/synthetic")
    expect(paths.at(-1)).toBe("/api/session/ses_1/command")
    expect(requests.at(-2)?.body).toMatchObject({ text: "quoted selection", resume: false })
    expect(requests.at(-1)?.body).toMatchObject({ name: "review", text: "src" })
  })
})

describe("directory availability batching", () => {
  const answerPaths = (request: CapturedRequest) => {
    const paths = (request.body as { paths: string[] }).paths
    return json({
      results: paths.map((path) => path.endsWith("/gone")
        ? { path, isDirectory: false, reason: "not-found" }
        : { path, isDirectory: true }),
    })
  }
  const availabilityCalls = () =>
    requests.filter((request) => request.url.pathname === "/api/fs/directory-stats")

  test("coalesces probes admitted in one window into a single request", async () => {
    responses.push(answerPaths)
    const results = await Promise.all([
      opencodeClient.getDirectoryAvailability("/repo/one"),
      opencodeClient.getDirectoryAvailability("/repo/two"),
      opencodeClient.getDirectoryAvailability("/repo/gone"),
    ])
    expect(results).toEqual(["available", "available", "missing"])
    expect(availabilityCalls().length).toBe(1)
  })

  test("chunks more paths than the server accepts into multiple requests", async () => {
    responses.push(answerPaths, answerPaths)
    const directories = Array.from({ length: 250 }, (_, index) => `/repo/chunk-${index}`)
    const results = await Promise.all(
      directories.map((directory) => opencodeClient.getDirectoryAvailability(directory)),
    )
    expect(results.every((value) => value === "available")).toBe(true)
    const calls = availabilityCalls()
    expect(calls.length).toBe(2)
    for (const call of calls) {
      expect((call.body as { paths: string[] }).paths.length).toBeLessThanOrEqual(200)
    }
  })

  test("reports unknown without a request when the runtime changed before flush", async () => {
    const pending = [
      opencodeClient.getDirectoryAvailability("/repo/one"),
      opencodeClient.getDirectoryAvailability("/repo/two"),
    ]
    runtimeKey = "other"
    const results = await Promise.all(pending)
    expect(results).toEqual(["unknown", "unknown"])
    expect(availabilityCalls().length).toBe(0)
  })

  test("reports unknown when the runtime refuses the probe (VS Code 501)", async () => {
    responses.push(json({ error: "Directory availability probes are not supported in the VS Code runtime" }, 501))
    const results = await Promise.all([
      opencodeClient.getDirectoryAvailability("/repo/one"),
      opencodeClient.getDirectoryAvailability("/repo/two"),
    ])
    expect(results).toEqual(["unknown", "unknown"])
  })
})

describe("a subagent transcript showing a message its parent stores", () => {
  const messageID = "msg_parent_owned"
  const wire = {
    id: messageID,
    type: "assistant",
    time: { created: 1000, completed: 1500 },
    agent: "build",
    model: { id: "gpt-5.6-luna", providerID: "openai" },
    finish: "stop",
    cost: 0,
    tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    content: [{
      type: "tool",
      id: "call_1",
      name: "bash",
      executed: true,
      time: { created: 1003, ran: 1004, completed: 1005 },
      state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "parent-owned output" }] },
    }],
  }
  const session = (id: string, parentID?: string) => json({ data: { ...sessionInfo, id, parentID } })
  const messageNotFound = () => json({ _tag: "MessageNotFoundError", message: "not found" }, 404)
  const messageURL = (sessionID: string) => `/api/session/${sessionID}/message/${messageID}`
  const paths = () => requests.map((r) => r.url.pathname)

  test("pins, references and existence checks read only the requested session", async () => {
    responses.push(messageNotFound(), session("ses_child", "ses_parent"), json({ data: wire }))
    await expect(opencodeClient.getSessionMessage("ses_child", messageID)).rejects.toMatchObject({ status: 404 })
    expect(paths()).toEqual([messageURL("ses_child")])
  })

  test("is read under the parent and stays the child's message", async () => {
    responses.push(messageNotFound(), session("ses_child", "ses_parent"), json({ data: wire }))
    const record = await opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")
    expect(paths()).toEqual([messageURL("ses_child"), "/api/session/ses_child", messageURL("ses_parent")])
    expect(record.info).toMatchObject({ id: messageID, sessionID: "ses_child" })
    expect(record.parts.map((part: { sessionID: string }) => part.sessionID)).toEqual(["ses_child"])
    expect(JSON.stringify(record.parts)).toContain("parent-owned output")
  })

  test("is found through more than one ancestor", async () => {
    responses.push(
      messageNotFound(), session("ses_grandchild", "ses_child"),
      messageNotFound(), session("ses_child", "ses_parent"),
      json({ data: wire }),
    )
    const record = await opencodeClient.getToolContentMessage("ses_grandchild", messageID, "/repo/app")
    expect(paths().at(-1)).toBe(messageURL("ses_parent"))
    expect(record.info).toMatchObject({ sessionID: "ses_grandchild" })
  })

  test("a message the session stores itself takes exactly one read", async () => {
    responses.push(json({ data: wire }))
    const record = await opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")
    expect(paths()).toEqual([messageURL("ses_child")])
    expect(record.info).toMatchObject({ sessionID: "ses_child" })
  })

  test("a message no ancestor has either still fails with the transcript's own 404", async () => {
    responses.push(messageNotFound(), session("ses_child", "ses_parent"), messageNotFound(), session("ses_parent"))
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 404, operation: "session.message.get" })
    expect(paths()).toEqual([messageURL("ses_child"), "/api/session/ses_child", messageURL("ses_parent"), "/api/session/ses_parent"])
  })

  test("a server failure is not taken as absence and reads no other session", async () => {
    responses.push(json({ _tag: "UnknownError", message: "boom" }, 500))
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 500 })
    expect(paths()).toEqual([messageURL("ses_child")])
  })

  test("a parent chain that loops back stops instead of reading again", async () => {
    responses.push(
      messageNotFound(), session("ses_child", "ses_parent"),
      messageNotFound(), session("ses_parent", "ses_child"),
    )
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 404 })
    expect(paths()).toHaveLength(4)
  })

  test("a runtime switch during the lookup ends it", async () => {
    responses.push(messageNotFound(), () => {
      runtimeKey = "other-runtime"
      return session("ses_child", "ses_parent")
    })
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 404 })
    expect(paths()).toEqual([messageURL("ses_child"), "/api/session/ses_child"])
  })

  test("a runtime switch during a successful ancestor read discards the result", async () => {
    responses.push(messageNotFound(), session("ses_child", "ses_parent"), () => {
      runtimeKey = "other-runtime"
      return json({ data: wire })
    })
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 404 })
  })

  test("stops after 32 session reads with the first message 404", async () => {
    for (let index = 0; index < 32; index++) {
      responses.push(messageNotFound(), session(`ses_${index}`, `ses_${index + 1}`))
    }
    await expect(opencodeClient.getToolContentMessage("ses_0", messageID, "/repo/app")).rejects.toMatchObject({ status: 404, operation: "session.message.get" })
    expect(paths().filter((path) => path.includes("/message/"))).toHaveLength(32)
  })

  test("a non-404 ancestor failure stops without reading further", async () => {
    responses.push(messageNotFound(), session("ses_child", "ses_parent"), json({}, 500))
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 500 })
    expect(paths()).toHaveLength(3)
  })

  test("missing parent metadata preserves the initial message 404", async () => {
    responses.push(messageNotFound(), json({ _tag: "SessionNotFoundError", message: "missing session" }, 404))
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 404, operation: "session.message.get", detail: "not found" })
    expect(paths()).toHaveLength(2)
  })

  test("a parent metadata server failure propagates unchanged", async () => {
    responses.push(messageNotFound(), json({}, 500))
    await expect(opencodeClient.getToolContentMessage("ses_child", messageID, "/repo/app")).rejects.toMatchObject({ status: 500, operation: "session.get" })
    expect(paths()).toHaveLength(2)
  })
})
