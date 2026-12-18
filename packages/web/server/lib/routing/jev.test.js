import { afterEach, describe, expect, it, vi } from 'vitest';
import { createJevClient } from './jev.js';

const ENDPOINT = { url: 'http://localhost:11434/v1/systemone', model: 'd3:9b', headers: {} };
const ANSWER = { answers: { category: { choice: 'trivial', confidence: 0.9 } } };

// A fetch whose responses the test releases by hand; an abort rejects it the way fetch does.
const pendingFetch = () => {
  const calls = [];
  const fetchImpl = (_url, init) => new Promise((resolve, reject) => {
    const call = {
      signal: init.signal,
      respond: () => resolve({ ok: true, status: 200, text: async () => JSON.stringify(ANSWER) }),
    };
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    calls.push(call);
  });
  return { calls, fetchImpl };
};

const client = (fetchImpl) => createJevClient({ fetchImpl, timeoutMs: 4000 });

afterEach(() => {
  vi.useRealTimers();
});

describe('jev client timeout', () => {
  it('accepts a response at 330 seconds with a 360-second deadline', async () => {
    vi.useFakeTimers();
    const { calls, fetchImpl } = pendingFetch();
    const pending = client(fetchImpl).ask({}, ENDPOINT, { timeoutMs: 360_000 });
    await vi.advanceTimersByTimeAsync(330_000);
    expect(calls[0].signal.aborted).toBe(false);
    calls[0].respond();
    await expect(pending).resolves.toMatchObject({ answers: ANSWER.answers });
  });

  it('applies a per-call deadline instead of the client default', async () => {
    vi.useFakeTimers();
    const { calls, fetchImpl } = pendingFetch();
    const pending = client(fetchImpl).ask({}, ENDPOINT, { timeoutMs: 30_000 });
    const failed = expect(pending).rejects.toMatchObject({ code: 'timeout', message: expect.stringContaining('30000ms') });
    await vi.advanceTimersByTimeAsync(29_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await failed;
    expect(calls[0].signal.aborted).toBe(true);
  });

  it.each([undefined, 360_000])('aborts the request when the caller cancels with deadline %s', async (timeoutMs) => {
    const { calls, fetchImpl } = pendingFetch();
    const cancel = new AbortController();
    const pending = client(fetchImpl).ask({}, ENDPOINT, { timeoutMs, signal: cancel.signal });
    const failed = expect(pending).rejects.toThrow();
    cancel.abort();
    await failed;
    expect(calls[0].signal.aborted).toBe(true);
  });

  it('reports an HTTP error before the timeout as it is', async () => {
    const fetchImpl = async () => ({ ok: false, status: 401, text: async () => '' });
    await expect(client(fetchImpl).ask({}, ENDPOINT)).rejects.toMatchObject({ status: 401 });
  });
});
