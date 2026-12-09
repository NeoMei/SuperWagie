// The extension's always-on background entry: one silent poll that resumes a
// reworked task on the session the platform says it came from. No UI, no toast,
// no panel bundle — when nothing is configured every read fails quietly.
import { connectHost } from '@openchamber/sdk';

import { jsonRow, jsonText, parseJson, type JsonRow } from '../shared/json.ts';
import { taskSessionRequest } from '../panel/handoff.ts';
import { taskData } from '../panel/tasks.ts';
import {
  createAutoResume, type BindInput, type BindOutcome, type ClaimOutcome, type PromptOutcome, type ResumeEffects,
} from './resume.ts';

const host = connectHost();

const postJson = async (path: string, body: JsonRow): Promise<JsonRow> => {
  const result = await host.serviceRequest({ method: 'POST', path, body: JSON.stringify(body) });
  const parsed = result.body ? parseJson(result.body) : null;
  return jsonRow(parsed) ?? {};
};

const readTasks: ResumeEffects['readTasks'] = async () => {
  try {
    const result = await host.serviceRequest({ method: 'GET', path: '/tasks' });
    const parsed = result.body ? parseJson(result.body) : null;
    const reply = jsonRow(parsed);
    if (!reply || reply.ok !== true) return null;
    return taskData(reply);
  } catch {
    return null;
  }
};

const claim: ResumeEffects['claim'] = async (taskId, workspaceId): Promise<ClaimOutcome> => {
  try {
    const body: JsonRow = { taskId };
    if (workspaceId) body.workspaceId = workspaceId;
    const reply = await postJson('/task/claim', body);
    if (reply.ok === true) return { kind: 'ok', issueId: jsonText(taskData(reply).issueId) };
    const code = jsonText(reply.code);
    // 404 means it left this machine, 409 that it was taken here. Both are
    // final for this listing; the loop keeps the id out until the list changes.
    return code === 'not-found' || code === 'conflict' ? { kind: 'gone' } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
};

const directoryUsable: ResumeEffects['directoryUsable'] = async (directory) => {
  try {
    const reply = await postJson('/fs/stat', { path: directory });
    return jsonText(reply.kind) === 'directory';
  } catch {
    return false;
  }
};

const prompt: ResumeEffects['prompt'] = async (sessionId, text): Promise<PromptOutcome> => {  try {
    const result = await host.sessionPrompt({ sessionId, text });
    if (result.sent === 'sent') return 'sent';
    return result.code === 'NOT_OWNED' || result.code === 'NOT_FOUND' || result.code === 'LOCATION_MISSING'
      ? 'unavailable'
      : 'failed';
  } catch {
    return 'failed';
  }
};

const startSession: ResumeEffects['startSession'] = async (task, text) => {
  const directory = task.directory?.trim();
  if (!directory) return { sessionId: null, sent: false, directory: null };
  try {
    const started = await host.startSession(taskSessionRequest(task, text, directory, null));
    return { sessionId: started.sessionId, sent: started.sent === 'sent', directory: started.directory ?? directory };
  } catch {
    return { sessionId: null, sent: false, directory };
  }
};

const bind: ResumeEffects['bind'] = async (input: BindInput): Promise<BindOutcome> => {
  try {
    // Never rebind: this is a normal bind, and the TTL retry re-binds what the
    // platform recycled. `rebind` would mean replacing a session someone else
    // just bound.
    const body: JsonRow = {
      taskId: input.taskId,
      session: input.sessionId,
      directory: input.directory,
      promptDispatched: input.promptDispatched,
    };
    if (input.workspaceId) body.workspaceId = input.workspaceId;
    const reply = await postJson('/task/bind', body);
    if (reply.ok !== false) return 'ok';
    return jsonText(reply.code) === 'conflict' ? 'conflict' : 'failed';
  } catch {
    return 'failed';
  }
};

const auto = createAutoResume({ readTasks, claim, directoryUsable, prompt, startSession, bind });

const POLL_MS = 30_000;
let timer: ReturnType<typeof setInterval> | null = null;

host.onReady(() => {
  if (timer !== null) return;
  void auto.runOnce();
  timer = setInterval(() => { void auto.runOnce(); }, POLL_MS);
});

window.addEventListener('pagehide', () => {
  if (timer !== null) clearInterval(timer);
  timer = null;
  host.dispose();
});
