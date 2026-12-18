import { ClientError, OpenCode } from '@opencode/client';
import { z } from 'zod';
import type { ConnectionStatus, OpenCodeManager } from './opencode';

const API_URL_WAIT_TIMEOUT_MS = 30000;
const EXTERNAL_PROBE_TIMEOUT_MS = 3000;
const openCodeVersion = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);
const infoSchema = z.object({ version: openCodeVersion });
const legacyInfoSchema = z.object({ version: openCodeVersion.startsWith('1.'), healthy: z.boolean() });
const notFoundSchema = z.object({ status: z.literal(404) });

export async function probeExternalOpenCode(
  baseUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  refreshAuth?: (signal: AbortSignal) => Promise<Record<string, string> | null>,
): Promise<string | null> {
  if (signal.aborted) return null;
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), EXTERNAL_PROBE_TIMEOUT_MS);
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let currentHeaders = headers;
  let refresh = refreshAuth;
  const request: typeof fetch = async (input, init) => {
    const options: RequestInit = { ...init, headers: currentHeaders, signal: controller.signal, redirect: 'error' };
    const response = await fetch(input, options);
    if (!refresh || (response.status !== 401 && response.status !== 403)) return response;
    const getNewHeaders = refresh;
    refresh = undefined;
    clearTimeout(timer);
    const newHeaders = await getNewHeaders(controller.signal);
    timer = setTimeout(() => controller.abort(), EXTERNAL_PROBE_TIMEOUT_MS);
    if (!newHeaders) return response;
    currentHeaders = newHeaders;
    await response.body?.cancel();
    return fetch(input, { ...options, headers: currentHeaders });
  };
  const client = OpenCode.make({ baseUrl, fetch: request });
  try {
    const info = infoSchema.safeParse(await client.server.info({ signal: controller.signal }));
    return info.data?.version ?? null;
  } catch (error) {
    if (error instanceof ClientError && (
      error.reason === 'UnsupportedContentType'
      || (error.reason === 'UnexpectedStatus' && notFoundSchema.safeParse(error.cause).success)
    )) {
      try {
        const legacyUrl = new URL('global/health', `${baseUrl.replace(/\/+$/, '')}/`);
        const response = await request(legacyUrl);
        if (!response.ok) {
          await response.body?.cancel();
          return null;
        }
        const legacy = legacyInfoSchema.safeParse(await response.json());
        return legacy.data?.version ?? null;
      } catch {
        return null;
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export async function waitForApiUrl(
  manager: OpenCodeManager | undefined,
  timeoutMs = API_URL_WAIT_TIMEOUT_MS,
): Promise<string | null> {
  if (!manager) {
    return null;
  }

  // Only hand out an API URL once OpenCode has actually passed its readiness
  // check. getApiUrl() exposes `server.url` as soon as the process is spawned —
  // BEFORE waitForReady confirms it can serve — so URL-presence alone would
  // forward requests to a not-yet-ready OpenCode (and to a stale port during a
  // workspace-switch restart). Gating on the connected status, which flips only
  // after readiness and clears while restarting, mirrors the web proxy's
  // isOpenCodeReady hold and closes that pre-ready forwarding window.
  const readyUrl = (): string | null => {
    if (manager.getStatus() !== 'connected') {
      return null;
    }
    return manager.getApiUrl();
  };

  const initialUrl = readyUrl();
  if (initialUrl) {
    return initialUrl;
  }

  return new Promise((resolve) => {
    let settled = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let subscription: { dispose(): void } | null = null;
    let disposeAfterSubscribe = false;

    const finish = (value: string | null) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      if (subscription) {
        subscription.dispose();
      } else {
        disposeAfterSubscribe = true;
      }
      resolve(value);
    };

    const handleStatusChange = (status: ConnectionStatus) => {
      // Permanent failure (CLI missing / spawn error) won't recover from holding
      // — fail fast instead of burning the full timeout, matching the web gate's
      // fast 503 for genuinely-down servers.
      if (status === 'error') {
        finish(null);
        return;
      }
      const nextUrl = readyUrl();
      if (nextUrl) {
        finish(nextUrl);
      }
    };

    // onStatusChange invokes the callback synchronously with the current status,
    // so this also covers an already-ready/already-errored manager.
    subscription = manager.onStatusChange(handleStatusChange);
    if (disposeAfterSubscribe) {
      subscription.dispose();
      return;
    }
    if (settled) {
      return;
    }

    timeoutId = setTimeout(() => {
      // Bounded fallback: hand back whatever URL exists (possibly null) so a
      // genuinely-stuck startup surfaces as unavailable rather than hanging.
      finish(manager.getApiUrl());
    }, timeoutMs);
  });
}
