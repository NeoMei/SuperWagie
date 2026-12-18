import { z } from 'zod';
import { readLead } from './metadata.js';

const record = z.object({
  id: z.string(),
  type: z.string(),
  outcome: z.string().optional(),
  finish: z.string().optional(),
  error: z.unknown().optional(),
  time: z.object({ completed: z.number().optional() }).optional(),
  content: z.unknown().optional(),
});
const parts = z.array(z.object({ type: z.string(), text: z.string().optional() }));
const request = z.object({ owner: z.string(), anchor: z.string(), mark: z.number() });

export function publicationTarget(messages, anchor) {
  const index = messages.findIndex((message) => message.id === anchor);
  if (index < 0) return null;
  const idle = messages.slice(0, index).findLastIndex((message) => message.type === 'idle');
  if (idle < 0) return undefined;
  if (messages[idle]?.outcome !== 'succeeded' || messages[index]?.type !== 'assistant') return null;
  const steps = messages.slice(idle + 1, index).filter((message) => !['system', 'skill'].includes(message.type));
  const answer = steps[0];
  if (steps.length !== 1 || answer?.type !== 'assistant' || answer.error || answer.finish !== 'stop' || !answer.time?.completed) return null;
  const content = parts.parse(answer.content);
  return content.every((part) => part.type !== 'tool') && content.some((part) => part.type === 'text' && part.text?.trim()) ? answer.id : null;
}

export function createPublications(journal, client, directoryOf, update) {
  const owners = journal.publications;
  const stop = new AbortController();
  const running = new Set();
  const again = new Set();
  const settle = async (owner) => {
    const db = journal.database();
    const pending = request.array().parse(db.all('SELECT * FROM lead_publications WHERE owner=?', [owner]));
    const directory = await directoryOf(owner);
    if (!directory || stop.signal.aborted) return;
    const remaining = new Set(pending.map((item) => item.anchor));
    const targets = new Map();
    const turn = [];
    let cursor;
    do {
      const listQuery = cursor ? { sessionID: owner, limit: 100, cursor } : { sessionID: owner, limit: 100, order: 'desc' };
      const page = await client(directory).message.list(listQuery, { signal: stop.signal });
      for (const message of record.array().parse(page.data)) {
        if (remaining.delete(message.id)) targets.set(message.id, publicationTarget([...turn, message], message.id));
        if (!remaining.size) break;
        if (message.type === 'idle') turn.length = 0;
        if (turn.length < 3 && message.type !== 'system' && message.type !== 'skill') turn.push(message);
      }
      cursor = page.cursor?.next ?? undefined;
    } while (cursor && remaining.size);
    for (const { anchor, mark } of pending) {
      const id = targets.has(anchor) ? targets.get(anchor) : null;
      if (id === undefined || stop.signal.aborted) continue;
      if (id) {
        await update(owner, (current) => (readLead(current)?.at === mark
          ? { openchamber: { leadPublished: { [id]: true } } }
          : null), directory);
      }
      if (stop.signal.aborted) return;
      db.run('DELETE FROM lead_publications WHERE owner=? AND anchor=?', [owner, anchor]);
    }
    if (!stop.signal.aborted && !db.get('SELECT 1 FROM lead_publications WHERE owner=?', [owner])) owners.delete(owner);
  };
  const idle = (owner) => {
    if (!owners.has(owner)) return;
    if (running.has(owner)) { again.add(owner); return; }
    running.add(owner);
    void settle(owner).catch(() => {
      if (!stop.signal.aborted) console.warn('[session-lead] Could not reconcile a pending publication');
    }).finally(() => {
      running.delete(owner);
      if (again.delete(owner) && !stop.signal.aborted) idle(owner);
    });
  };
  const recover = () => {
    for (const row of journal.database().all('SELECT DISTINCT owner FROM lead_publications')) {
      const owner = z.string().parse(row.owner);
      owners.add(owner);
      idle(owner);
    }
  };
  return { idle, recover, stop: () => stop.abort() };
}
