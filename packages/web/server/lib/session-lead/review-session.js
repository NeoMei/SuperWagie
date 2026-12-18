import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { reviewPage, reviewResult } from './review-contract.js';
import { REVIEW_AGENT, REVIEW_SYSTEM, reviewPermissions } from '../opencode/review-plugin.js';
import { waitForPluginList } from '../opencode/location-plugins.js';

const messageSchema = z.object({
  type: z.string(),
  outcome: z.string().optional(),
  finish: z.string().optional(),
  error: z.object({ message: z.string().optional() }).nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).catch([]),
});
const messagesSchema = z.object({ data: z.array(z.unknown()) }).transform(({ data }) => data
  .map((message) => messageSchema.safeParse(message))
  .filter((parsed) => parsed.success)
  .map((parsed) => parsed.data));
const createdSessionSchema = z.union([
  z.object({ data: z.object({ id: z.string().min(1) }) }).transform(({ data }) => data.id),
  z.object({ id: z.string().min(1) }).transform(({ id }) => id),
]);
const readTurnFailure = (messages) => {
  const newestIdle = messages.find((message) => message.type === 'idle');
  if (newestIdle?.outcome === 'failed') return newestIdle.error?.message || 'The model run failed';
  const lastAnswer = messages.find((message) => message.type === 'assistant');
  if (!lastAnswer) return 'The model never answered';
  if (lastAnswer.finish === 'error') return lastAnswer.error?.message || 'The model run failed';
  return null;
};
const createReviewRequest = ({ buildOpenCodeUrl, getOpenCodeAuthHeaders, fetchImpl = fetch, requestTimeoutMs = 10_000 }) =>
  async (method, pathname, { directory, body, signal } = {}) => {
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    const headers = { ...getOpenCodeAuthHeaders() };
    if (directory) headers['x-opencode-directory'] = encodeURIComponent(directory);
    const init = { method, headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    if (body) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetchImpl(buildOpenCodeUrl(pathname, ''), init);
    if (!response.ok) throw Object.assign(new Error(`${method} ${pathname} answered ${response.status}`), { statusCode: response.status });
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };

const agent = z.object({ data: z.object({ id: z.literal(REVIEW_AGENT), hidden: z.literal(true), system: z.literal(REVIEW_SYSTEM) }) });
export const reviewCallback = z.strictObject({ sessionID: z.string(), tool: z.enum(['review_read', 'review_submit']), input: z.json() });
const MAX_CHARS = 60_000;
const KIND = 'lead-review';
const privateReview = z.object({
  id: z.string(),
  agent: z.literal(REVIEW_AGENT),
  metadata: z.object({
    hidden: z.literal(true),
    openchamber: z.object({ kind: z.literal(KIND), expires: z.number() }),
  }),
});

export function createReviewSessions({ hide, ...options }) {
  const request = createReviewRequest({ ...options, requestTimeoutMs: 10_000 });
  const active = new Map();
  const handle = (args) => active.get(args.sessionID)?.(args.tool, args.input);
  const pending = new Map();
  let connection;
  let timer;
  let cleaning = false;
  const schedule = () => {
    clearTimeout(timer);
    const signal = connection;
    if (cleaning || !signal || signal.aborted || !pending.size) return;
    let next = Infinity;
    for (const expiry of pending.values()) next = Math.min(next, expiry);
    timer = setTimeout(() => void clean(signal), Math.min(2_000_000_000, Math.max(1, next - Date.now())));
    timer.unref?.();
  };
  const clean = async (signal) => {
    cleaning = true;
    try {
      for (const [id, expires] of pending) {
        if (signal.aborted) return;
        if (expires > Date.now()) continue;
        if (active.has(id)) {
          pending.delete(id);
          continue;
        }
        try {
          const route = `/api/session/${encodeURIComponent(id)}`;
          const answer = await request('GET', route, { signal });
          const current = z.object({ data: privateReview }).safeParse(answer).data?.data;
          if (current?.id === id && !active.has(id)) {
            if (current.metadata.openchamber.expires > Date.now()) {
              pending.set(id, current.metadata.openchamber.expires);
              continue;
            }
            await request('DELETE', route, { signal });
          }
          pending.delete(id);
        } catch (error) {
          if (signal.aborted) return;
          if (z.object({ statusCode: z.literal(404) }).safeParse(error).success) pending.delete(id);
          else pending.set(id, Date.now() + 30_000);
        }
      }
    } finally {
      cleaning = false;
      schedule();
    }
  };
  const observe = (value) => {
    const record = privateReview.safeParse(value).data;
    if (!record || active.has(record.id)) return;
    pending.set(record.id, record.metadata.openchamber.expires);
    schedule();
  };
  const connect = (signal) => {
    connection = signal;
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    schedule();
  };
  const remove = async (id) => {
    try {
      await request('DELETE', `/api/session/${encodeURIComponent(id)}`);
      pending.delete(id);
    } catch (error) {
      pending.set(id, Date.now() + 30_000);
      throw error;
    } finally {
      schedule();
    }
  };
  const run = async ({ directory, model, variant }, context, cancel) => {
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(180_000)]);
    const ready = await waitForPluginList(async (bounded) => z.object({ data: z.array(z.unknown()) })
      .parse(await request('GET', '/api/plugin', { directory, signal: bounded })).data, signal);
    if (!ready) throw new Error('Review plugin unavailable');
    agent.parse(await request('GET', `/api/agent/${REVIEW_AGENT}`, { directory, signal }));
    const slash = model.indexOf('/');
    if (slash < 1 || !model.slice(slash + 1)) throw new Error('No lead model');
    const ref = { providerID: model.slice(0, slash), id: model.slice(slash + 1) };
    const selected = variant ? { ...ref, variant } : ref;
    signal.throwIfAborted();
    const answer = await request('POST', '/api/session', {
      directory,
      body: {
        title: 'Private process review',
        agent: REVIEW_AGENT,
        location: { directory },
        model: selected,
        permissions: reviewPermissions,
        metadata: { hidden: true, openchamber: { kind: KIND, expires: Date.now() + 200_000 } },
      },
    });
    const id = createdSessionSchema.parse(answer);
    const route = `/api/session/${encodeURIComponent(id)}`;
    try {
      hide(id);
      const created = z.object({
        data: z.object({
          agent: z.literal(REVIEW_AGENT),
          model: z.object({
            providerID: z.literal(selected.providerID),
            id: z.literal(selected.id),
            variant: z.string().nullish(),
          }),
        }),
      }).parse(answer);
      if ((created.data.model.variant ?? undefined) !== variant) throw new Error('Lead variant unavailable');
      const text = `PRIVATE_REVIEW\n${context.prompt}`;
      let spent = text.length;
      if (spent > MAX_CHARS) throw new Error('Review context exhausted');
      let reads = 0;
      let calls = 0;
      const delivery = {};
      active.set(id, (tool, input) => {
        if (signal.aborted || delivery.result || (calls += 1) > 8) return { accepted: false, error: 'Review closed' };
        if (tool === 'review_read') {
          const query = reviewPage.safeParse(input).data;
          if (!query || (reads += 1) > 5 || spent + 6500 > MAX_CHARS) return { error: 'Invalid or exhausted page request. Submit with the available evidence.' };
          const page = context.read(query);
          spent += page.length;
          return { page: z.json().parse(JSON.parse(page)), readsLeft: 5 - reads };
        }
        const result = reviewResult.safeParse(input);
        if (!result.success) return { accepted: false, error: result.error.issues.slice(0, 3).map(({ path, message }) => ({ path, message })) };
        const verified = context.accept(result.data);
        if (verified.recommendations.length !== result.data.recommendations.length) {
          return { accepted: false, error: 'Use supplied IDs. Waiting requires the initial reason and later evidence from that session. Drop unsupported suggestions and retry.' };
        }
        delivery.result = verified;
        return { accepted: true, note: 'End the turn now.' };
      });
      signal.throwIfAborted();
      await request('POST', `${route}/prompt`, { directory, body: { text }, signal });
      for (;;) {
        await delay(750, undefined, { signal });
        const states = z.object({ data: z.record(z.string(), z.unknown()) }).parse(
          await request('GET', '/api/session/active', { signal }));
        if (states.data[id]) continue;
        const messages = messagesSchema.parse(await request('GET', `${route}/message`, { directory, signal }));
        if (!messages.some((message) => message.type === 'idle')) continue;
        if (readTurnFailure(messages) || !delivery.result) throw new Error('Review did not submit');
        return delivery.result;
      }
    } catch (error) {
      await request('POST', `${route}/interrupt`, { directory }).catch(() => undefined);
      throw error;
    } finally {
      active.delete(id);
      await remove(id);
    }
  };
  return { run, observe, connect, handle };
}
