import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { WorkflowAgentStopped } from './agent-session.js';
import { createWorkflowRuntime } from './runtime.js';
import { createWorkflowRunStore } from './store.js';

const directories = [];
const runtimes = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  await Promise.all(directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

const waitFor = async (check, timeoutMs = 5_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

/**
 * Agent sessions without OpenCode: `answer(prompt, attempt)` decides each
 * reply. A prompt listed in `hang` runs until the run stops it.
 */
const fakeAgentSessions = ({ answer = (prompt) => `done: ${prompt}`, hang = [], duringTurn = async () => {} } = {}) => {
  let nextSession = 0;
  let running = 0;
  const fake = {
    started: [],
    allowed: [],
    followUps: [],
    interrupted: [],
    maxRunning: 0,
    reports: [],
    start: async ({ text, allowTools, signal, onSession }) => {
      nextSession += 1;
      const sessionId = `ses_agent${nextSession}`;
      fake.started.push(text);
      fake.allowed.push(allowTools);
      onSession(sessionId);
      running += 1;
      fake.maxRunning = Math.max(fake.maxRunning, running);
      try {
        await duringTurn(sessionId, text);
        if (hang.some((prompt) => text.startsWith(prompt))) {
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new WorkflowAgentStopped()), { once: true }));
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        const reply = answer(text, fake.started.filter((prompt) => prompt === text).length);
        return { sessionId, outcome: reply === null ? { state: 'error', text: '', errorMessage: 'agent failed' } : { state: 'completed', text: reply, errorMessage: '' } };
      } finally {
        running -= 1;
      }
    },
    followUp: async ({ text }) => {
      fake.followUps.push(text);
      return { state: 'completed', text: '{"files":["a.ts"]}', errorMessage: '' };
    },
    interrupt: async (_, sessionId) => {
      fake.interrupted.push(sessionId);
    },
    createSession: async ({ title }) => `ses_new_${title}`,
    readUsage: async ({ sessionId }) => ({
      model: 'openai/gpt-6-luna',
      usage: { cost: 0.01, input: 100, output: sessionId.length, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    }),
  };
  return fake;
};

const setup = async (agentSessions, options = {}) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-workflows-'));
  directories.push(dataDir);
  const store = createWorkflowRunStore({ fsPromises: options.fsPromises ?? fs, path, dataDir, maxRuns: options.maxRuns });
  const events = [];
  const runtime = createWorkflowRuntime({
    store,
    agentSessions,
    postSynthetic: async (sessionId, body) => {
      agentSessions.reports.push({ sessionId, body });
    },
    broadcast: (event) => events.push(event),
    fsPromises: fs,
    path,
    sleep: async () => {},
    ...options,
  });
  runtimes.push(runtime);
  const scope = { sessionId: 'ses_parent', directory: dataDir };
  const act = (action, input = {}) => runtime.executeAction(action, input, scope);
  const finished = (runId) => waitFor(async () => {
    const status = await act('workflow.status', { runId });
    return ['completed', 'failed', 'stopped', 'declined'].includes(status.state) && agentSessions.reports.some((report) => report.body.metadata.runId === runId) ? status : null;
  });
  return { runtime, store, events, act, finished, dataDir };
};

const script = (body, phases = "['Work']") => `export const meta = { name: 'test-flow', description: 'A test', phases: ${phases} }\n${body}`;

describe('workflow runtime', () => {
  it('waits for approval, runs the agents and reports into the session', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act, finished, events } = await setup(agents);
    const proposed = await act('workflow.run', { script: script("phase('Work')\nreturn pipeline(args.items, (item) => agent('check ' + item))"), args: { items: ['a', 'b'] } });
    expect(proposed).toMatchObject({ state: 'awaiting-approval', name: 'test-flow', phases: ['Work'] });
    expect(agents.started).toEqual([]);

    await runtime.approve({ runId: proposed.runId });
    const status = await finished(proposed.runId);

    expect(status.state).toBe('completed');
    expect(status.agents.map((agent) => [agent.label, agent.phase, agent.state])).toEqual([['check a', 'Work', 'completed'], ['check b', 'Work', 'completed']]);
    const [report] = agents.reports;
    expect(report.sessionId).toBe('ses_parent');
    expect(report.body).toMatchObject({ resume: true, delivery: 'steer', metadata: { source: 'openchamber-workflow', runId: proposed.runId, state: 'completed' } });
    expect(report.body.text).toContain('done: check a');
    expect(events.some((event) => event.type === 'openchamber:workflow-run' && event.properties.run.state === 'completed')).toBe(true);
    expect(await act('workflow.result', { runId: proposed.runId, agent: status.agents[1].sessionId })).toMatchObject({ agent: { result: 'done: check b' } });
    // The panel's numbers and its detail reads.
    expect(status.agents[0]).toMatchObject({ model: 'openai/gpt-6-luna', usage: { cost: 0.01, input: 100 } });
    expect(await runtime.detail({ runId: proposed.runId })).toMatchObject({ script: expect.stringContaining('pipeline(args.items'), args: { items: ['a', 'b'] }, result: ['done: check a', 'done: check b'] });
    expect(await runtime.agentDetail({ runId: proposed.runId, key: status.agents[1].key })).toMatchObject({ prompt: 'check b', result: 'done: check b' });
  });

  it('keeps at most the concurrency limit of agents working', async () => {
    const together = Promise.withResolvers(); let reached = 0;
    const agents = fakeAgentSessions({ duringTurn: async () => {
      reached += 1;
      if (reached === 2) together.resolve();
      await together.promise;
    } });
    const { runtime, act, finished } = await setup(agents, { maxConcurrentAgents: 2 });
    const { runId } = await act('workflow.run', { script: script("return parallel([1, 2, 3, 4, 5].map((n) => () => agent('n' + n)))") });
    await runtime.approve({ runId });
    await finished(runId);
    expect(agents.started).toHaveLength(5);
    expect(agents.maxRunning).toBe(2);
  });

  it('asks again in the same session until the answer matches the schema', async () => {
    const agents = fakeAgentSessions({ answer: () => 'not json' });
    const { runtime, act, finished } = await setup(agents);
    const schema = "{ type: 'object', required: ['files'], properties: { files: { type: 'array' } } }";
    const { runId } = await act('workflow.run', { script: script(`return agent('list files', { schema: ${schema} })`) });
    await runtime.approve({ runId });
    const status = await finished(runId);
    expect(agents.started[0]).toContain('openchamber_workflow_answer');
    expect(agents.allowed[0]).toEqual(['openchamber_workflow_answer']);
    expect(agents.followUps).toEqual(['No accepted answer yet: the answer is not JSON. Hand it over with the openchamber_workflow_answer tool, or end your turn with only the JSON value.']);
    expect(await act('workflow.result', { runId })).toMatchObject({ result: { files: ['a.ts'] } });
    expect(status.state).toBe('completed');
  });

  it('takes the answer the tool accepted over the final text, and refuses one that does not match', async () => {
    let runtimeRef = null;
    const replies = [];
    const agents = fakeAgentSessions({
      answer: () => 'Done, see the tool call.',
      duringTurn: async (sessionId) => {
        const submit = (value) => runtimeRef.executeAction('workflow.answer', { answer: value }, { sessionId, directory: '/repo' }).then(
          (data) => replies.push(data),
          (error) => replies.push(error.message),
        );
        await submit('{"files":"a.ts"}');
        await submit('{"files":["b.ts"]}');
      },
    });
    const { runtime, act, finished } = await setup(agents);
    runtimeRef = runtime;
    const schema = "{ type: 'object', required: ['files'], properties: { files: { type: 'array' } } }";
    const { runId } = await act('workflow.run', { script: script(`return agent('list files', { schema: ${schema} })`) });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('completed');
    expect(replies[0]).toContain('does not match the schema');
    expect(replies[1]).toMatchObject({ accepted: true });
    expect(agents.followUps).toEqual([]);
    expect(await act('workflow.result', { runId })).toMatchObject({ result: { files: ['b.ts'] } });
  });

  it('keeps an accepted answer when the turn then ends in an error, and takes "42" as a string where a string is wanted', async () => {
    let runtimeRef = null;
    const replies = [];
    const agents = fakeAgentSessions({
      answer: () => null,
      duringTurn: async (sessionId) => {
        replies.push(await runtimeRef.executeAction('workflow.answer', { answer: '42' }, { sessionId, directory: '/repo' }));
      },
    });
    const { runtime, act, finished } = await setup(agents);
    runtimeRef = runtime;
    const { runId } = await act('workflow.run', { script: script("return agent('pick a number', { schema: { type: 'string' } })") });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('completed');
    expect(replies[0]).toMatchObject({ accepted: true });
    expect(await act('workflow.result', { runId })).toMatchObject({ result: '42' });
  });

  it('counts an agent against the limit only once it starts, and moves the run to the phase its agent names', async () => {
    const agents = fakeAgentSessions({ hang: ['slow'] });
    const { runtime, act, finished, store } = await setup(agents, { maxConcurrentAgents: 1 });
    const body = "return parallel([() => agent('slow', { phase: 'Verify' }), () => agent('b'), () => agent('c')])";
    const { runId } = await act('workflow.run', { script: script(body) });
    await runtime.approve({ runId });
    await waitFor(async () => (await act('workflow.status', { runId })).agents.some((agent) => agent.state === 'running'));
    const running = await act('workflow.status', { runId });
    expect(running.currentPhase).toBe('Verify');
    expect(running.phases).toEqual(['Work', 'Verify']);

    await runtime.stop({ runId });
    await finished(runId);
    await waitFor(async () => (await store.get(runId)).report?.delivered);
    await store.flush();
    // b and c were still waiting for a slot.
    expect((await store.get(runId)).agentsStarted).toBe(1);
  });

  it('deletes a finished run and announces it, and refuses one that is still waiting', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act, finished, store, events } = await setup(agents);
    const waiting = await act('workflow.run', { script: script("return agent('x')") });
    await expect(runtime.remove({ runId: waiting.runId })).rejects.toThrow('Stop or decline');

    const { runId } = await act('workflow.run', { script: script("return agent('y')") });
    await runtime.approve({ runId });
    await finished(runId);
    await expect(runtime.remove({ runId })).resolves.toEqual({ runId, removed: true });
    expect(await store.get(runId)).toBeNull();
    expect(events.at(-1)).toEqual({ type: 'openchamber:workflow-run-removed', properties: { runId, parentSessionId: 'ses_parent' } });
    expect((await runtime.list({ sessionId: 'ses_parent' })).map((run) => run.id)).toEqual([waiting.runId]);
  });

  it('takes an answer as a JSON object, and as { value } for a schema that is not an object', async () => {
    let runtimeRef = null;
    const agents = fakeAgentSessions({
      answer: () => 'done',
      duringTurn: async (sessionId, text) => {
        const answer = text.includes('pick') ? { value: 'blue' } : { files: ['a.ts'] };
        await runtimeRef.executeAction('workflow.answer', { answer }, { sessionId, directory: '/repo' });
      },
    });
    const { runtime, act, finished } = await setup(agents);
    runtimeRef = runtime;
    const body = "return parallel([() => agent('pick a color', { schema: { type: 'string' } }), () => agent('list files', { schema: { type: 'object', required: ['files'] } })])";
    const { runId } = await act('workflow.run', { script: script(body) });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('completed');
    expect(agents.started[0]).toContain('pass { "value": <your value> }');
    expect(await act('workflow.result', { runId })).toMatchObject({ result: ['blue', { files: ['a.ts'] }] });
  });

  it('keeps a run deleted while its report was still on its way', async () => {
    const agents = fakeAgentSessions();
    let release = () => {};
    let markStarted;
    const started = new Promise((resolve) => { markStarted = resolve; });
    const held = new Promise((resolve) => { release = resolve; });
    const { runtime, act, store } = await setup(agents, { postSynthetic: () => { markStarted(); return held; } });
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await runtime.approve({ runId });
    await started;
    expect((await act('workflow.status', { runId })).state).toBe('completed');

    try { await runtime.remove({ runId }); }
    finally { release(); }
    await store.flush();
    expect(await store.get(runId)).toBeNull();
  });

  it('waits for the terminal state save before deleting a visibly finished run', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), release=Promise.withResolvers();
    const io={...fs,writeFile:async(file,data,...options)=>{if(file.includes('workflow-runs') && z.string().safeParse(data).success && JSON.parse(data).state==='completed'){entered.resolve();await release.promise;}return fs.writeFile(file,data,...options);}};
    const {runtime,act,store}=await setup(agents,{fsPromises:io});
    const {runId}=await act('workflow.run',{script:script("return agent('x')")}); await runtime.approve({runId}); await entered.promise;
    expect((await act('workflow.status',{runId})).state).toBe('completed');
    const removing=runtime.remove({runId}); const outcome=removing.then(()=>({success:true}),error=>({error}));
    await Promise.resolve(); release.resolve();
    expect(await outcome).toEqual({success:true}); await store.flush(); expect(await store.get(runId)).toBeNull();
  });

  it('does not delete a run when its in-flight terminal save fails', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), release=Promise.withResolvers();
    const io={...fs,writeFile:async(file,data,...options)=>{if(file.includes('workflow-runs') && z.string().safeParse(data).success && JSON.parse(data).state==='completed'){entered.resolve();await release.promise;throw Object.assign(new Error('disk full'),{code:'ENOSPC'});}return fs.writeFile(file,data,...options);}};
    const {runtime,act,store}=await setup(agents,{fsPromises:io});
    const {runId}=await act('workflow.run',{script:script("return agent('x')")}); await runtime.approve({runId}); await entered.promise;
    const result=runtime.remove({runId}).then(()=>null,error=>error); await Promise.resolve(); release.resolve();
    expect(await result).toMatchObject({code:'ENOSPC'}); expect(await store.get(runId)).not.toBeNull();
  });

  it('rejects later deletion and resume after a terminal save fails', async () => {
    const agents=fakeAgentSessions(), failed=Promise.withResolvers();
    const io={...fs,writeFile:async(file,data,...options)=>{if(file.includes('workflow-runs') && z.string().safeParse(data).success && JSON.parse(data).state==='failed') throw Object.assign(new Error('disk full'),{code:'ENOSPC'});return fs.writeFile(file,data,...options);}};
    const warn=vi.spyOn(console,'warn').mockImplementation((message)=>{if(String(message).includes('ended with an internal error')) failed.resolve();});
    const {runtime,act,store,dataDir}=await setup(agents,{fsPromises:io});
    const {runId}=await act('workflow.run',{script:script("throw new Error('failure')")});
    await runtime.approve({runId}); await failed.promise;
    await expect(runtime.remove({runId})).rejects.toThrow(/persist|save|disk/i);
    await expect(runtime.resume({runId})).rejects.toThrow(/persist|save|disk/i);
    expect(JSON.parse(await fs.readFile(path.join(dataDir,'workflow-runs',`${runId}.json`),'utf8')).state).toBe('running');
    expect(await store.get(runId)).not.toBeNull(); warn.mockRestore();
  });

  it('does not send an unpersisted terminal report on reconnect', async () => {
    const agents=fakeAgentSessions(), failed=Promise.withResolvers(); let failTerminal=true;
    const io={...fs,writeFile:async(file,data,...options)=>{if(failTerminal && file.includes('workflow-runs') && z.string().safeParse(data).success && JSON.parse(data).state==='failed') throw Object.assign(new Error('disk full'),{code:'ENOSPC'});return fs.writeFile(file,data,...options);}};
    vi.spyOn(console,'warn').mockImplementation((message)=>{if(String(message).includes('ended with an internal error')) failed.resolve();});
    const {runtime,act,store}=await setup(agents,{fsPromises:io});
    const {runId}=await act('workflow.run',{script:script("throw new Error('failure')")}); await runtime.approve({runId}); await failed.promise;
    await runtime.deliverPending(); expect(agents.reports).toHaveLength(0);
    failTerminal=false; await store.save(await store.get(runId)); await runtime.deliverPending();
    expect(agents.reports).toHaveLength(1); expect(agents.reports[0].body.metadata.runId).toBe(runId);
  });

  it('waits for an admitted terminal save before sending on reconnect', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), release=Promise.withResolvers();
    const io={...fs,writeFile:async(file,data,...options)=>{if(file.includes('workflow-runs') && z.string().safeParse(data).success && JSON.parse(data).state==='declined'){entered.resolve();await release.promise;}return fs.writeFile(file,data,...options);}};
    const {runtime,act}=await setup(agents,{fsPromises:io});
    const {runId}=await act('workflow.run',{script:script("return 'done'")});
    const declining=runtime.decline({runId}); await entered.promise;
    await runtime.deliverPending(); expect(agents.reports).toHaveLength(0);
    release.resolve(); await declining; expect(agents.reports).toHaveLength(1);
  });

  it('preserves report completion when deletion fails during delivery', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), finish=Promise.withResolvers(), report=Promise.withResolvers(), release=Promise.withResolvers();
    const io={...fs,rm:async(file,options)=>{if(file.endsWith('.json')){entered.resolve();await finish.promise;throw Object.assign(new Error('denied'),{code:'EACCES'});}return fs.rm(file,options);}};
    const {runtime,act,store,dataDir}=await setup(agents,{fsPromises:io,postSynthetic:async()=>{report.resolve();await release.promise;}});
    const {runId}=await act('workflow.run',{script:script("return agent('x')")}); await runtime.approve({runId}); await report.promise;
    const current=await store.get(runId), removal=runtime.remove({runId}), outcome=removal.catch(error=>error);
    await entered.promise; release.resolve(); await waitFor(()=>current.report?.delivered); await Promise.resolve();
    finish.resolve(); expect(await outcome).toMatchObject({code:'EACCES'}); await store.flush();
    const disk=JSON.parse(await fs.readFile(path.join(dataDir,'workflow-runs',`${runId}.json`),'utf8'));
    expect(disk.report.delivered).toBe(true); expect((await store.get(runId)).report.delivered).toBe(true);
  });

  it('takes an answer accepted during a correction even when that turn ends in an error', async () => {
    let runtimeRef = null;
    const agents = fakeAgentSessions({ answer: () => 'not json' });
    agents.followUp = async ({ sessionId }) => {
      await runtimeRef.executeAction('workflow.answer', { answer: { files: ['a.ts'] } }, { sessionId, directory: '/repo' });
      return { state: 'error', text: '', errorMessage: 'provider dropped the stream' };
    };
    const { runtime, act, finished } = await setup(agents);
    runtimeRef = runtime;
    const { runId } = await act('workflow.run', { script: script("return agent('list files', { schema: { type: 'object', required: ['files'] } })") });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('completed');
    expect(await act('workflow.result', { runId })).toMatchObject({ result: { files: ['a.ts'] } });
  });

  it("runs a saved workflow at once in the given session, or in a new one, and lists a directory's runs", async () => {
    const agents = fakeAgentSessions();
    const { runtime, act, dataDir } = await setup(agents);
    await act('workflow.save', { script: script("return agent('x')") });
    expect(await runtime.listSaved({ directory: dataDir })).toEqual({ workflows: [{ name: 'test-flow', description: 'A test' }] });

    const here = await runtime.startSaved({ directory: dataDir, sessionId: 'ses_parent', name: 'test-flow' });
    const fresh = await runtime.startSaved({ directory: dataDir, sessionId: null, name: 'test-flow' });
    expect(here.sessionId).toBe('ses_parent');
    expect(fresh.sessionId).toBe('ses_new_test-flow');
    await waitFor(() => agents.reports.length === 2);
    // OpenCode reports Windows folders with backslashes; the app asks with forward slashes.
    await runtime.startSaved({ directory: dataDir.replaceAll('/', '\\'), scriptDirectory: dataDir, sessionId: 'ses_windows', name: 'test-flow' });
    await waitFor(() => agents.reports.length === 3);
    const runs = await runtime.listByDirectory({ directories: [`${dataDir.replaceAll('\\', '/')}/`, '/elsewhere'] });
    expect(runs.map((run) => [run.parentSessionId, run.state]).sort()).toEqual([['ses_new_test-flow', 'completed'], ['ses_parent', 'completed'], ['ses_windows', 'completed']]);
    // Started by the user's click, yet the session's own run: its report wakes it.
    expect(agents.reports.every((report) => report.body.resume === true)).toBe(true);
  });

  it('refuses the answer tool to a session that is not a workflow agent asked for one', async () => {
    const agents = fakeAgentSessions();
    const { runtime } = await setup(agents);
    await expect(runtime.executeAction('workflow.answer', { answer: '{}' }, { sessionId: 'ses_other', directory: '/repo' }))
      .rejects.toThrow('only for a workflow agent');
  });

  it('resumes a failed run and reuses the agents that completed', async () => {
    const agents = fakeAgentSessions({ answer: (prompt, attempt) => (prompt === 'two' && attempt === 1 ? null : `done: ${prompt}`) });
    const { runtime, act, finished } = await setup(agents);
    const body = "const one = await agent('one')\nconst two = await agent('two')\nif (two === null) throw new Error('two failed')\nreturn [one, two]";
    const { runId } = await act('workflow.run', { script: script(body) });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('failed');
    expect(agents.reports[0].body.text).toContain('two failed');

    await act('workflow.resume', { runId });
    await waitFor(() => agents.reports.length === 2);
    const status = await act('workflow.status', { runId });
    expect(status.state).toBe('completed');
    expect(agents.started).toEqual(['one', 'two', 'two']);
    expect(status.agents.map((agent) => [agent.label, Boolean(agent.replayed)])).toEqual([['one', true], ['two', false]]);
  });

  it('counts the agent limit across attempts, not per attempt', async () => {
    const agents = fakeAgentSessions({ answer: () => null });
    const { runtime, act, finished } = await setup(agents, { maxAgentsPerRun: 3 });
    const body = "const answers = await parallel([() => agent('a'), () => agent('b')])\nif (answers.includes(null)) throw new Error('an agent failed')\nreturn answers";
    const { runId } = await act('workflow.run', { script: script(body) });
    await runtime.approve({ runId });
    expect((await finished(runId)).state).toBe('failed');

    await act('workflow.resume', { runId });
    await waitFor(() => agents.reports.length === 2);
    // Two in the first attempt, one more in the second, then the limit refuses.
    expect(agents.started).toHaveLength(3);
    expect((await act('workflow.status', { runId })).logs.some((line) => line.message.includes('across its attempts'))).toBe(true);
  });

  it('stops a run: running agents are interrupted and the report does not wake the session', async () => {
    const agents = fakeAgentSessions({ hang: ['slow'] });
    const { runtime, act, finished } = await setup(agents);
    const { runId } = await act('workflow.run', { script: script("return parallel([() => agent('slow 1'), () => agent('slow 2')])") });
    await runtime.approve({ runId });
    // Working means in a session: an agent is saved as running just before its session exists.
    await waitFor(async () => (await act('workflow.status', { runId })).agents.filter((agent) => agent.state === 'running' && agent.sessionId).length === 2);

    await runtime.stop({ runId });
    const status = await finished(runId);

    expect(status.state).toBe('stopped');
    expect(status.agents.map((agent) => agent.state)).toEqual(['stopped', 'stopped']);
    expect(agents.interrupted.sort()).toEqual(['ses_agent1', 'ses_agent2']);
    expect(agents.reports[0].body.resume).toBe(false);
  });

  it('honours a stop that arrives right after the approval', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act, finished } = await setup(agents);
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await runtime.approve({ runId });
    await runtime.stop({ runId });
    expect((await finished(runId)).state).toBe('stopped');
  });

  it('resumes only a failed or stopped run', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act, finished } = await setup(agents);
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await runtime.approve({ runId });
    await finished(runId);
    await expect(act('workflow.resume', { runId })).rejects.toThrow(/only a failed or stopped run resumes/);
  });

  it('keeps answers an attempt did not reach for the next attempt', async () => {
    // Attempt 1: A fails, B and C complete, the script then fails on A.
    // Attempt 2: A answers "stop" and the script fails before asking B or C,
    // whose answers must still be there for the attempt after it.
    const agents = fakeAgentSessions({ answer: (prompt, attempt) => (prompt === 'A' ? (attempt === 1 ? null : 'stop') : `done: ${prompt}`) });
    const { runtime, act } = await setup(agents);
    const body = "const a = await agent('A')\nif (a === 'stop') throw new Error('early')\nconst b = await agent('B')\nconst c = await agent('C')\nif (a === null) throw new Error('A failed')\nreturn [a, b, c]";
    const { runId } = await act('workflow.run', { script: script(body) });
    await runtime.approve({ runId });
    await waitFor(() => agents.reports.length === 1);
    await act('workflow.resume', { runId });
    await waitFor(() => agents.reports.length === 2);

    const status = await act('workflow.status', { runId });
    expect(status).toMatchObject({ state: 'failed', error: 'early' });
    expect(status.agents.filter((agent) => agent.state === 'completed').map((agent) => agent.label).sort()).toEqual(['A', 'B', 'C']);
  });

  it('records a decline without waking the session', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act } = await setup(agents);
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await runtime.decline({ runId });
    expect(agents.started).toEqual([]);
    expect(agents.reports[0].body).toMatchObject({ resume: false, metadata: { state: 'declined' } });
    await expect(runtime.approve({ runId })).rejects.toThrow(/declined, not waiting/);
  });

  it('refuses a bad script before anything runs, and another session reading a run', async () => {
    const agents = fakeAgentSessions();
    const { runtime, act } = await setup(agents);
    await expect(act('workflow.run', { script: 'return 1' })).rejects.toThrow(/must start with export const meta/);
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await expect(runtime.executeAction('workflow.status', { runId }, { sessionId: 'ses_other', directory: '/tmp' })).rejects.toThrow(/belongs to another session/);
  });

  it('saves a workflow and runs it by name', async () => {
    const agents = fakeAgentSessions();
    const { act, dataDir } = await setup(agents);
    const saved = await act('workflow.save', { script: script("return agent('x')") });
    expect(saved.path).toBe(path.join(dataDir, '.openchamber', 'workflows', 'test-flow.js'));
    await expect(act('workflow.save', { script: script("return agent('x')") })).rejects.toThrow(/exists/);
    expect(await act('workflow.list')).toMatchObject({ workflows: [{ name: 'test-flow', description: 'A test' }] });
    expect(await act('workflow.run', { name: 'test-flow' })).toMatchObject({ state: 'awaiting-approval', name: 'test-flow' });
  });

  it('waits for an in-flight report and its final save during shutdown', async () => {
    const agents = fakeAgentSessions(); let releaseReport; let reportStarted;
    const started = new Promise((resolve) => { reportStarted = resolve; });
    const release = new Promise((resolve) => { releaseReport = resolve; });
    const { runtime, store, act } = await setup(agents, { postSynthetic: async () => { reportStarted(); await release; } });
    const { runId } = await act('workflow.run', { script: script("return agent('x')") });
    await runtime.approve({ runId }); await started;
    let closed = false; const closing = Promise.resolve(runtime.shutdown()).then(() => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false);
    releaseReport(); await closing;
    expect((await store.get(runId)).report.delivered).toBe(true);
  });

  it('does not approve a run after shutdown starts while authorization is pending', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), resume=Promise.withResolvers(); let hold=false;
    const {runtime,act,store}=await setup(agents,{isEnabled:async()=>{if(hold){entered.resolve();await resume.promise;}return true;}});
    const {runId}=await act('workflow.run',{script:script("return agent('x')")});
    hold=true; const approval=runtime.approve({runId}); await entered.promise;
    await runtime.shutdown(); resume.resolve();
    await expect(approval).rejects.toThrow(/shut.*down|closing/i);
    expect(agents.started).toEqual([]); expect((await store.get(runId)).state).toBe('awaiting-approval');
  });

  it('rejects an in-flight proposal after shutdown while authorization is pending', async () => {
    const entered=Promise.withResolvers(), resume=Promise.withResolvers();
    const {runtime,act,store}=await setup(fakeAgentSessions(),{isEnabled:async()=>{entered.resolve();await resume.promise;return true;}});
    const proposal=act('workflow.run',{script:script("return 'done'")}); await entered.promise;
    await runtime.shutdown(); resume.resolve();
    await expect(proposal).rejects.toThrow(/shut.*down|closing/i); expect(await store.list()).toEqual([]);
  });

  it.each(['decline','remove'])('rejects in-flight %s after shutdown before its mutation starts', async (action) => {
    const {runtime,act,store}=await setup(fakeAgentSessions());
    const {runId}=await act('workflow.run',{script:script("return 'done'")});
    if(action==='remove') await runtime.decline({runId});
    const entered=Promise.withResolvers(), release=Promise.withResolvers(), get=store.get;
    store.get=async(id)=>{entered.resolve();await release.promise;return get(id);};
    const pending=runtime[action]({runId}); await entered.promise;
    await runtime.shutdown(); release.resolve();
    await expect(pending).rejects.toThrow(/shut.*down|closing/i);
    expect((await get(runId)).state).toBe(action==='remove'?'declined':'awaiting-approval');
  });

  it('interrupts report retry delay on shutdown and delivers the saved report after restart', async () => {
    const agents=fakeAgentSessions(), sleeping=Promise.withResolvers();
    const first=await setup(agents,{postSynthetic:async()=>{throw new Error('offline');},sleep:async()=>{sleeping.resolve();await new Promise(()=>{});}});
    const {runId}=await first.act('workflow.run',{script:script("return agent('x')")});
    await first.runtime.approve({runId}); await sleeping.promise;
    const closed=first.runtime.shutdown();
    const result=await Promise.race([closed.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),500))]);
    expect(result).toBe(true);
    expect((await first.store.get(runId)).report.delivered).toBe(false);
    const restarted=createWorkflowRuntime({store:first.store,agentSessions:agents,postSynthetic:async(sessionId,body)=>agents.reports.push({sessionId,body}),fsPromises:fs,path,sleep:async()=>{}});
    runtimes.push(restarted); await restarted.start(); await restarted.deliverPending();
    expect(agents.reports.filter(report=>report.body.metadata.runId===runId)).toHaveLength(1);
    expect((await first.store.get(runId)).report.delivered).toBe(true);
  });

  it('bounds shutdown when OpenCode start, interrupt and usage requests never return', async () => {
    const entered=Promise.withResolvers(), unblock=Promise.withResolvers(); const never=()=>unblock.promise;
    const agents=fakeAgentSessions();
    agents.start=async({onSession})=>{onSession('ses_hung');entered.resolve();await never();return {sessionId:'ses_hung',outcome:{state:'cancelled',text:''}};};
    agents.interrupt=never; agents.readUsage=never;
    const first=await setup(agents,{shutdownNetworkTimeoutMs:30});
    const {runId}=await first.act('workflow.run',{script:script("return agent('hang')")});
    await first.runtime.approve({runId}); await entered.promise;
    const closed=await Promise.race([first.runtime.shutdown().then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),500))]);
    if (!closed) { unblock.resolve(); await first.runtime.shutdown(); }
    expect(closed).toBe(true);
    const disk=JSON.parse(await fs.readFile(path.join(first.dataDir,'workflow-runs',`${runId}.json`),'utf8'));
    expect(disk.state).toBe('stopped'); expect(disk.report.delivered).toBe(false);
    const reports=[]; const restarted=createWorkflowRuntime({store:first.store,agentSessions:agents,postSynthetic:async(_session,body)=>reports.push(body),fsPromises:fs,path,sleep:async()=>{}});
    runtimes.push(restarted); await restarted.start(); await restarted.deliverPending();
    expect(reports).toHaveLength(1); expect(reports[0].metadata.runId).toBe(runId);
  });

  it('persists a retryable report when delivery is still in flight at shutdown', async () => {
    const agents=fakeAgentSessions(), entered=Promise.withResolvers(), unblock=Promise.withResolvers();
    const first=await setup(agents,{shutdownNetworkTimeoutMs:30,postSynthetic:async()=>{entered.resolve();await unblock.promise;}});
    const {runId}=await first.act('workflow.run',{script:script("return agent('x')")}); await first.runtime.approve({runId}); await entered.promise;
    const closed=await Promise.race([first.runtime.shutdown().then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),500))]);
    if (!closed) {unblock.resolve(); await first.runtime.shutdown();}
    expect(closed).toBe(true);
    expect((await first.store.get(runId)).report.delivered).toBe(false);
    unblock.resolve(); await Promise.resolve(); await first.store.flush();
    expect((await first.store.get(runId)).report.delivered).toBe(false);
  });

  it.each([
    ['reused PID', 'old-instance', 'new-instance', true, 'stopped'],
    ['live owner', 'same-instance', 'same-instance', true, 'running'],
    ['dead owner', 'old-instance', null, false, 'stopped'],
    ['legacy live owner', undefined, 'new-instance', true, 'running'],
    ['legacy dead owner', undefined, null, false, 'stopped'],
    ['unreadable live owner', 'old-instance', null, true, 'running'],
    ['current PID without a worker', 'same-instance', 'same-instance', true, 'stopped', 456],
    ['ownerless legacy run', undefined, null, false, 'stopped', null],
  ])('restores a stored run with a %s', async (_, storedStart, liveStart, alive, state, ownerPid = 123) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const agents = fakeAgentSessions();
    const first = await setup(agents);
    const { runId } = await first.act('workflow.run', { script: script('return 1') });
    const run = await first.store.get(runId);
    Object.assign(run, { state: 'running', ownerPid: ownerPid ?? undefined, ownerStartedAt: storedStart });
    await first.store.save(run);
    const store = createWorkflowRunStore({ fsPromises: fs, path, dataDir: first.dataDir });
    const runtime = createWorkflowRuntime({
      store, agentSessions: agents, postSynthetic: async () => {}, fsPromises: fs, path,
      pid: 456, isProcessAlive: () => alive, readProcessStart: async () => liveStart,
    });
    await runtime.start();
    expect(await store.get(runId)).toMatchObject({ state });
    if (state === 'running') {
      expect(info).toHaveBeenCalledWith(expect.stringContaining(`Skipping run ${runId}`));
      expect(await fs.readFile(path.join(first.dataDir, 'workflow-runs', `${runId}.json`), 'utf8')).toBe(JSON.stringify(run));
    }
    if (storedStart && alive && !liveStart) expect(warn).toHaveBeenCalled();
  });

  it('leaves a run alone when the server running it is still alive', async () => {
    const agents = fakeAgentSessions({ hang: ['slow'] });
    const first = await setup(agents);
    const { runId } = await first.act('workflow.run', { script: script("return agent('slow')") });
    await first.runtime.approve({ runId });
    await waitFor(async () => (await first.act('workflow.status', { runId })).agents.length === 1);
    await first.store.flush();

    // A second OpenChamber over the same data directory, while the first still runs it.
    const store = createWorkflowRunStore({ fsPromises: fs, path, dataDir: first.dataDir });
    expect((await store.get(runId)).ownerStartedAt).toEqual(expect.stringMatching(/^(linux|darwin|win32):.+/));
    const second = createWorkflowRuntime({ store, agentSessions: agents, postSynthetic: async () => {}, fsPromises: fs, path, sleep: async () => {}, pid: process.pid + 1 });
    await second.start();
    expect(await second.executeAction('workflow.status', { runId }, { sessionId: 'ses_parent', directory: first.dataDir })).toMatchObject({ state: 'running' });

    first.runtime.shutdown();
    await waitFor(async () => (await first.act('workflow.status', { runId })).state !== 'running');
    await first.store.flush();
  });

  it('treats an EPERM PID probe as a live legacy owner', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const first = await setup(fakeAgentSessions());
    const { runId } = await first.act('workflow.run', { script: script('return 1') });
    const run = await first.store.get(runId);
    Object.assign(run, { state: 'running', ownerPid: 123 });
    await first.store.save(run);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
    const runtime = createWorkflowRuntime({ store: first.store, agentSessions: {}, postSynthetic: async () => {}, fsPromises: fs, path, pid: 456 });
    await runtime.start();
    expect(kill).toHaveBeenCalledWith(123, 0);
    expect((await first.store.get(runId)).state).toBe('running');
  });

  it('protects a live owner when recovery runs in an independent OS process', async () => {
    const agents = fakeAgentSessions({ hang: ['slow'] });
    const first = await setup(agents);
    const { runId } = await first.act('workflow.run', { script: script("return agent('slow')") });
    await first.runtime.approve({ runId });
    await waitFor(async () => (await first.act('workflow.status', { runId })).agents[0]?.sessionId === 'ses_agent1');
    await first.store.flush();
    const file = path.join(first.dataDir, 'workflow-runs', `${runId}.json`);
    const before = await fs.readFile(file, 'utf8');
    const childScript = `
      import fs from 'node:fs/promises';
      import path from 'node:path';
      import { createWorkflowRunStore } from ${JSON.stringify(new URL('./store.js', import.meta.url).href)};
      import { createWorkflowRuntime } from ${JSON.stringify(new URL('./runtime.js', import.meta.url).href)};
      const store = createWorkflowRunStore({ fsPromises: fs, path, dataDir: ${JSON.stringify(first.dataDir)} });
      console.info = () => {};
      const runtime = createWorkflowRuntime({ store, agentSessions: {}, postSynthetic: async () => { throw new Error('Live owner report'); }, fsPromises: fs, path });
      await runtime.start();
      await runtime.deliverPending();
      console.log(JSON.stringify({ pid: process.pid, state: (await store.get(${JSON.stringify(runId)})).state }));
      await runtime.shutdown();
    `;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', childScript], { timeout: 5_000 });
    const child = JSON.parse(stdout);
    expect(child.pid).not.toBe(process.pid);
    expect(child.state).toBe('running');
    expect(await fs.readFile(file, 'utf8')).toBe(before);
    expect(agents.reports).toHaveLength(0);
  });

  it('replaces stale owner identity on resume when the current probe is unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const agents = fakeAgentSessions();
    const first = await setup(agents, { readProcessStart: async () => null });
    const { runId } = await first.act('workflow.run', { script: script('return 1') });
    const run = await first.store.get(runId);
    Object.assign(run, { state: 'stopped', ownerPid: 123, ownerStartedAt: 'old-instance' });
    await first.store.save(run);
    await first.runtime.resume({ runId });
    await first.finished(runId);
    const saved = JSON.parse(await fs.readFile(path.join(first.dataDir, 'workflow-runs', `${runId}.json`), 'utf8'));
    expect(saved.ownerPid).toBe(process.pid);
    expect(saved.ownerStartedAt).toBeUndefined();
  });

  it('recovers and reports independent runs while one save fails, then retries its stable report', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let failedId;
    let failing = false;
    const io = { ...fs, writeFile: async (file, ...args) => {
      if (failing && file.includes(`${failedId}.json`)) throw new Error('recovery save denied');
      return fs.writeFile(file, ...args);
    } };
    const agents = fakeAgentSessions();
    const first = await setup(agents, { fsPromises: io });
    const firstProposal = await first.act('workflow.run', { script: script('return 1') });
    const secondProposal = await first.act('workflow.run', { script: script('return 2') });
    failedId = firstProposal.runId;
    for (const { runId } of [firstProposal, secondProposal]) {
      const run = await first.store.get(runId);
      Object.assign(run, { state: 'running', ownerPid: 123, ownerStartedAt: 'old' });
      await first.store.save(run);
    }
    const recovered = createWorkflowRuntime({ store: first.store, agentSessions: agents,
      postSynthetic: async (_, report) => agents.reports.push(report), fsPromises: io, path, isProcessAlive: () => false });
    runtimes.push(recovered);
    failing = true;
    await recovered.start();
    const reportId = (await first.store.get(failedId)).report.messageId;
    await recovered.deliverPending();
    expect(agents.reports.map((report) => report.metadata.runId)).toEqual([secondProposal.runId]);
    expect((await first.store.get(secondProposal.runId)).state).toBe('stopped');
    expect(JSON.parse(await fs.readFile(path.join(first.dataDir, 'workflow-runs', `${failedId}.json`), 'utf8')).state).toBe('running');
    failing = false;
    await recovered.deliverPending();
    await recovered.deliverPending();
    expect(agents.reports.filter((report) => report.metadata.runId === failedId)).toEqual([expect.objectContaining({ id: reportId })]);
  });

  it('marks a run that was going when the server stopped, and reports it once OpenCode answers', async () => {
    const agents = fakeAgentSessions({ hang: ['slow'] });
    const first = await setup(agents);
    const { runId } = await first.act('workflow.run', { script: script("return agent('slow')") });
    await first.runtime.approve({ runId });
    await waitFor(async () => (await first.act('workflow.status', { runId })).agents.length === 1);
    await first.store.flush();

    // A second runtime over the same directory: the first one's worker is gone.
    const store = createWorkflowRunStore({ fsPromises: fs, path, dataDir: first.dataDir });
    const restarted = createWorkflowRuntime({ store, agentSessions: agents, postSynthetic: async (sessionId, body) => agents.reports.push({ sessionId, body }), fsPromises: fs, path, sleep: async () => {} });
    runtimes.push(restarted);
    await restarted.start();
    const status = await restarted.executeAction('workflow.status', { runId }, { sessionId: 'ses_parent', directory: first.dataDir });
    expect(status).toMatchObject({ state: 'stopped', error: 'SuperWagie restarted while the workflow ran.' });
    await restarted.deliverPending();
    expect(agents.reports.at(-1).body.metadata).toMatchObject({ runId, state: 'stopped' });

    // The old worker finishes without sending another report during shutdown.
    await first.runtime.shutdown();
    expect(agents.reports.filter((report) => report.body.metadata.runId === runId)).toHaveLength(1);
  });

  it('tracks runnable work across local handoffs, waiting sessions, and report delivery', async () => {
    const turnStarted = Promise.withResolvers();
    const releaseTurn = Promise.withResolvers();
    const handoffStarted = Promise.withResolvers();
    const releaseHandoff = Promise.withResolvers();
    const reportStarted = Promise.withResolvers();
    const releaseReport = Promise.withResolvers();
    const agents = fakeAgentSessions({
      duringTurn: async (sessionId) => {
        if (sessionId === 'ses_agent1') {
          turnStarted.resolve();
          await releaseTurn.promise;
        }
      },
    });
    const originalReadUsage = agents.readUsage;
    agents.readUsage = async (input) => {
      if (input.sessionId === 'ses_agent1') {
        handoffStarted.resolve();
        await releaseHandoff.promise;
      }
      return originalReadUsage(input);
    };
    const workChanges = [];
    const { runtime, act, finished } = await setup(agents, {
      onWorkChanged: () => workChanges.push(Date.now()),
      postSynthetic: async (sessionId, body) => {
        reportStarted.resolve();
        await releaseReport.promise;
        agents.reports.push({ sessionId, body });
      },
    });
    const { runId } = await act('workflow.run', {
      script: script(`
        const first = await agent('first')
        return agent(first + ' then second')
      `),
    });
    expect(runtime.hasRunnableWork(() => false)).toBe(false);

    await runtime.approve({ runId });
    await turnStarted.promise;
    // Once the worker parks waiting on ses_agent1, runnable work follows session readiness.
    await waitFor(() => !runtime.hasRunnableWork(() => false));
    expect(runtime.hasRunnableWork(() => true)).toBe(true);

    // Local handoff (readUsage between agent 1 and agent 2) keeps work runnable even with no active session.
    releaseTurn.resolve();
    await handoffStarted.promise;
    expect(runtime.hasRunnableWork(() => false)).toBe(true);

    releaseHandoff.resolve();
    await reportStarted.promise;
    // Report delivery keeps work runnable after the run leaves active.
    expect(runtime.hasRunnableWork(() => false)).toBe(true);

    releaseReport.resolve();
    expect(await finished(runId)).toMatchObject({ state: 'completed' });
    await waitFor(() => !runtime.hasRunnableWork(() => true));
    expect(agents.started).toEqual(['first', 'done: first then second']);
    expect(workChanges.length).toBeGreaterThan(0);
  });

  it('announces retention removals to the session that owned the run', async () => {
    const { runtime, act, events, dataDir } = await setup(fakeAgentSessions(), { maxRuns: 1 });
    const input = { script: script('return 1') };
    const older = await act('workflow.run', input);
    await runtime.decline(older);
    const newer = await runtime.executeAction('workflow.run', input, { sessionId: 'ses_other', directory: dataDir });
    await runtime.decline(newer);

    expect(await runtime.list({ sessionId: 'ses_parent' })).toEqual([]);
    expect((await runtime.list({ sessionId: 'ses_other' })).map(({ id }) => id)).toEqual([newer.runId]);
    expect(events.filter((event) => event.type === 'openchamber:workflow-run-removed')).toEqual([
      { type: 'openchamber:workflow-run-removed', properties: { runId: older.runId, parentSessionId: 'ses_parent' } },
    ]);
  });
});
