import { setTimeout as delay } from 'node:timers/promises';
import { ack, admission, artifacts, claimBody, digest, page, validateContext } from './contract.js';
import { infer } from './inference.js';

const deadlineSignal = (deadline) => {
  const remaining = Date.parse(deadline) - Date.now();
  if (remaining <= 0 || remaining > 600000) throw new Error('deadline');
  return AbortSignal.timeout(remaining);
};

export function createWorker(source, journal) {
  const { binding, grantId, scope, send } = source;
  const lifetime = new AbortController();
  const inflight = new Map();
  const keyOf = (id) => digest(scope, id);
  let connection = journal.read(grantId);
  let claiming;
  let polling;

  async function processWork(work, controller, deadline, id, subject) {
    const path = '/work/' + work.requestId;
    const { agentRev, connectionRev } = work;
    const signal = AbortSignal.any([lifetime.signal, controller.signal, deadline]);
    const context = async () => validateContext(
      await send(path + '/context', { signal, contextRef: work.contextRef }), binding, work, connection,
    );
    let ctx;
    let meter;
    let posting = false;

    async function report(result, evidence, allowed) {
      let refs = { proofRefs: [] };
      if (evidence) {
        const payload = {
          admissionId: ctx.admissionId, challenge: ctx.challenge, contextRef: work.contextRef,
          agentRev, connectionRev, result, ...evidence, meter,
        };
        refs = artifacts.parse(await send(path + '/artifacts', {
          signal: allowed, key: digest('artifacts', id, result), body: payload,
        }));
        const content = ['reply', 'draft'].includes(result);
        if (content !== Boolean(refs.contentRef) || Boolean(meter) !== Boolean(refs.usageRef)) throw new Error('artifacts');
      }
      allowed.throwIfAborted();
      if (['reply', 'draft'].includes(result) && Date.now() >= Date.parse(work.deadline)) throw new Error('expired');
      const body = {
        agentRev, connectionRev, modelRef: ctx?.modelRef ?? binding.profiles[0].modelRef,
        result, ...refs,
      };
      posting = true;
      const receipt = ack.parse(await send(path + '/result', {
        signal: allowed, key: digest('result', id), body,
      }));
      journal.finish(id, receipt.recordId);
    }

    try {
      ctx = await context();
      signal.throwIfAborted();
      if (work.kind === 'cancel' || work.kind === 'status') {
        const target = keyOf(ctx.targetRequestId);
        if (id === target) throw new Error('target');
        if (work.kind === 'cancel') {
          const cancelled = journal.cancel(target, subject);
          if (cancelled) inflight.get(target)?.controller.abort();
          await report(cancelled ? 'cancelled' : 'unknown', { targetRequestId: ctx.targetRequestId }, signal);
        } else {
          const status = journal.status(target, subject);
          await report('unknown', { targetRequestId: ctx.targetRequestId, status }, signal);
        }
        return;
      }
      if (ctx.probe) journal.reserveProbe(id, grantId, ctx);
      const outcome = await infer({
        source, ctx, signal, record: (entry) => {
          journal.record(id, entry);
          meter = entry;
        },
      });
      // The service reauthorizes the same immutable snapshot at publication.
      // Do not reuse an earlier answer after a handoff or knowledge withdrawal.
      if (digest(await context()) !== digest(ctx)) throw new Error('changed');
      const { result, ...content } = outcome;
      await report(result, {
        ...content, probe: ctx.probe, effort: ctx.effort,
        instructionRef: ctx.instructionRef, instructionHash: digest(ctx.instruction),
        knowledgeRev: ctx.knowledge.rev, templateRef: ctx.template?.templateRef,
        memoryUsed: Boolean(ctx.memory), tools: [],
      }, signal);
    } catch {
      if (posting || lifetime.signal.aborted) {
        journal.finish(id, null);
        return;
      }
      const cancelled = controller.signal.aborted || deadline.aborted;
      const result = cancelled ? 'cancelled' : meter?.state === 'unknown' ? 'unknown' : 'failed';
      // No content survives an interruption. A fresh, short transport window
      // allows the service to reconcile an attempt after the answer expired.
      await report(result, ctx && { probe: ctx.probe, tools: [], interrupted: cancelled },
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]));
    }
  }

  function schedule(work) {
    if (work.agentRev !== binding.agentRev || work.connectionRev !== binding.connectionRev) return;
    const id = keyOf(work.requestId);
    const subject = digest(grantId, work.opaqueSession);
    if (inflight.has(id)) return;
    const remaining = Date.parse(work.deadline) - Date.now();
    if (remaining <= 0 || remaining > 600000) return;
    const deadline = AbortSignal.timeout(remaining);
    if (!journal.begin(id, digest(grantId, work), subject)) return;
    const controller = new AbortController();
    const done = processWork(work, controller, deadline, id, subject)
      .catch(() => journal.finish(id, null))
      .catch(() => lifetime.abort())
      .finally(() => inflight.delete(id));
    inflight.set(id, { controller, done });
    return done;
  }

  async function poll() {
    let cursor;
    const signal = lifetime.signal;
    while (!signal.aborted) {
      const query = cursor ? '?limit=16&cursor=' + cursor : '?limit=16';
      const response = page.parse(await send('/work' + query, { signal }));
      signal.throwIfAborted();
      if (response.viewRev < connection.viewRev) throw new Error('stale');
      if (response.viewRev > connection.viewRev) {
        journal.advance(grantId, response.viewRev);
        connection.viewRev = response.viewRev;
      }
      // Finish same-page cancellations before admitting a target. Keep four
      // extra slots for control traffic even with all inference slots busy.
      for (const kind of ['cancel', 'status']) {
        const controls = response.items.filter((work) => work.kind === kind);
        for (let offset = 0; offset < controls.length; offset += 4) {
          await Promise.all(controls.slice(offset, offset + 4).map(schedule));
          signal.throwIfAborted();
        }
      }
      for (const work of response.items) {
        if (work.kind === 'cancel' || work.kind === 'status') continue;
        if (inflight.size >= 4) break;
        schedule(work);
      }
      // Scan the entire view for controls even at capacity. Unstarted
      // generations remain outstanding and reappear on the next pass.
      cursor = response.nextCursor;
      await delay(inflight.size ? 250 : 1000, undefined, { signal, ref: false });
    }
  }

  function start() {
    if (!polling) {
      polling = poll().catch(() => {
        // Loss of live authority freezes this worker until revalidation.
        lifetime.abort();
      });
    }
  }

  async function claim() {
    const deadline = deadlineSignal(binding.inviteExpiresAt);
    const signal = AbortSignal.any([lifetime.signal, deadline]);
    const result = admission.parse(await send('/invitations/' + binding.inviteId + '/claim', {
      signal, body: claimBody(binding), key: digest('claim', grantId),
    }));
    signal.throwIfAborted();
    journal.connect(grantId, result);
    connection = journal.read(grantId);
    start();
  }

  if (connection) start();
  return {
    activate() {
      lifetime.signal.throwIfAborted();
      if (connection) return;
      claiming ??= claim().finally(() => { claiming = undefined; });
      return claiming;
    },
    async close() {
      lifetime.abort();
      await Promise.allSettled([claiming, polling, ...Array.from(inflight.values(), (task) => task.done)]);
    },
  };
}
