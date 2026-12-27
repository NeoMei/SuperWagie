import { describe, expect, spyOn, test } from "bun:test"
import { opencodeClient } from "@/lib/opencode/client"
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from "@/lib/runtime-switch"
import { useConfigStore } from "@/stores/useConfigStore"
import { waitForConnectionOrThrow } from "./session-actions"

type Probe = ReturnType<typeof useConfigStore.getState>["probeConnection"]

const refusal = async (
  lastDisconnectReason: string | null,
  probeConnection: Probe = async () => false,
): Promise<Error | null> => {
  const before = useConfigStore.getState()
  useConfigStore.setState({
    isConnected: false,
    hasEverConnected: true,
    lastDisconnectReason,
    probeConnection,
  })
  try {
    await waitForConnectionOrThrow()
    return null
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Connection lost")) return error
    throw error
  } finally {
    useConfigStore.setState({
      isConnected: before.isConnected,
      hasEverConnected: before.hasEverConnected,
      lastDisconnectReason: before.lastDisconnectReason,
      probeConnection: before.probeConnection,
    })
  }
}

describe("waitForConnectionOrThrow", () => {
  test("includes lastDisconnectReason when disconnected", async () => {
    const error = await refusal("1006")
    expect(error?.message).toBe("Connection lost (1006). Please wait for reconnection.")
  }, 20_000)

  test("omits reason suffix when lastDisconnectReason is null", async () => {
    const error = await refusal(null)
    expect(error?.message).toBe("Connection lost. Please wait for reconnection.")
  }, 20_000)

  test("waits for a live server that answers its health check slowly", async () => {
    const serverAnswersAfterMs = 2_500
    const error = await refusal("health_probe_unhealthy", async (options) => (options?.timeoutMs ?? 0) >= serverAnswersAfterMs)

    expect(error).toBeNull()
  }, 20_000)

  test("refuses when the health check outlasts the grace window", async () => {
    const health = spyOn(opencodeClient, "checkHealth").mockImplementation(() => new Promise<boolean>(() => {}))
    try {
      const error = await refusal("1006", useConfigStore.getState().probeConnection)

      expect(error?.message).toBe("Connection lost (health_probe_unhealthy). Please wait for reconnection.")
    } finally {
      health.mockRestore()
    }
  }, 20_000)

  test("a live reconnection releases the gate while the health check is still pending", async () => {
    let probes = 0
    let probeSettled = false
    let answerProbe = (_healthy: boolean) => {}
    const gate = refusal("1006", () => {
      probes += 1
      return new Promise<boolean>((resolve) => { answerProbe = resolve }).finally(() => { probeSettled = true })
    })
    await Promise.resolve()
    expect(probes).toBe(1)

    useConfigStore.setState({ isConnected: true, connectionPhase: "connected" })

    expect(await gate).toBeNull()
    expect(probeSettled).toBe(false)
    expect(probes).toBe(1)
    answerProbe(false)
  }, 2_000)

  test("a connection on another runtime does not release the gate", async () => {
    const previous = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() }
    const outcome = refusal("1006", () => new Promise<boolean>(() => {}))
      .then(() => "released", (error: Error) => error.message)
    await Promise.resolve()
    try {
      switchRuntimeEndpoint({ apiBaseUrl: "http://other-runtime.test", runtimeKey: "other-runtime" })
      useConfigStore.setState({ isConnected: true, connectionPhase: "connected" })

      expect(await outcome).toBe("Message was not sent because the runtime changed.")
    } finally {
      switchRuntimeEndpoint(previous)
    }
  }, 2_000)
})

describe("probeConnection", () => {
  test("an answer that arrives after a runtime switch does not mark the new runtime connected", async () => {
    const previous = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() }
    const before = useConfigStore.getState()
    let answerHealth = (_healthy: boolean) => {}
    const health = spyOn(opencodeClient, "checkHealth").mockImplementation(
      () => new Promise<boolean>((resolve) => { answerHealth = resolve }),
    )
    useConfigStore.setState({ isConnected: false })
    try {
      const probe = before.probeConnection({ timeoutMs: 1_000 })
      switchRuntimeEndpoint({ apiBaseUrl: "http://other-runtime.test", runtimeKey: "other-runtime" })
      answerHealth(true)

      expect(await probe).toBe(false)
      expect(useConfigStore.getState().isConnected).toBe(false)
    } finally {
      health.mockRestore()
      switchRuntimeEndpoint(previous)
      useConfigStore.setState({ isConnected: before.isConnected })
    }
  }, 2_000)
})
