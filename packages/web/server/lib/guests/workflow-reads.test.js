import express from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateGuestCatalog } from './catalog.js';
import { registerGuestRoutes } from './routes.js';
import { registerGuestWorkflowReads } from './workflow-reads.js';

const localSession = 'ses_local';
const installation = 'installation-1';
const run = {
  id: 'wf_run',
  parentSessionId: localSession,
  directory: '/project',
  name: 'a'.repeat(90),
  description: 'b'.repeat(600),
  state: 'running',
  attempt: 1,
  createdAt: 1,
  phases: ['c'.repeat(140)],
  agents: [{ key: 'private-key', phase: null, state: 'running', sessionId: null, prompt: 'private-prompt' }],
  result: 'private-result',
  trigger: { secret: 'private-trigger' },
};

const setup = () => {
  const app = express();
  let guest = { id: 'guest', storageId: installation, enabled: true, capabilities: ['workflows'], capabilityGrants: ['workflows'] };
  const list = vi.fn(async () => [run]);
  let enabled = true;
  const resolveSessionDirectory = async (id) => (id === localSession ? '/project' : null);
  registerGuestWorkflowReads(app, {
    loadGuest: async (id) => (id === guest?.id ? guest : null),
    resolveSessionDirectory,
    resolveProjectId: async (directory) => (directory === '/project/worktree' ? '/project' : directory),
    list,
    isEnabled: async () => enabled,
  });
  const call = (fields = {}) => request(app).post('/api/guests/guest/workflow-reads')
    .send({ storageId: installation, operation: 'list', sessionId: localSession, ...fields });
  return {
    call,
    list,
    setGuest: (fields) => { guest = { ...guest, ...fields }; },
    setEnabled: (value) => { enabled = value; },
  };
};

const tempRoots = [];
afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('workflow reads for extension frames', () => {
  it('refuses a different installation, missing session, and disabled or undeclared access', async () => {
    const { call, list, setGuest } = setup();
    await call({ storageId: 'retired' }).expect(404);
    await call({ sessionId: 'missing' }).expect(404);
    setGuest({ enabled: false });
    await call().expect(403);
    setGuest({ enabled: true, capabilities: [] });
    await call().expect(403);
    setGuest({ capabilities: ['workflows', 'files'] });
    await call().expect(403);
    expect(list).not.toHaveBeenCalled();
  });

  it('reports unavailable on list and refuses open when workflows are disabled', async () => {
    const { call, list, setEnabled } = setup();
    setEnabled(false);
    await call().expect(200, {
      kind: 'workflow-runs',
      sessionId: localSession,
      state: 'unavailable',
      runs: [],
      runsTotal: 0,
      complete: false,
    });
    await call({ operation: 'open', runId: run.id, frameDirectory: '/project', visibleDirectory: '/project' })
      .expect(403)
      .expect(({ body }) => expect(body.error).toBe('UNSUPPORTED'));
    expect(list).not.toHaveBeenCalled();
  });

  it('refuses a refresh after withdrawal and never returns data read during withdrawal', async () => {
    const { call, list, setGuest } = setup();
    await call().expect(200);
    list.mockImplementationOnce(async () => {
      setGuest({ capabilityGrants: [] });
      return [run];
    });
    await call().expect(403).expect(({ body }) => {
      expect(body.error).toBe('NOT_GRANTED');
      expect(body).not.toHaveProperty('runs');
    });
    await call().expect(403);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('caps the page and projects only the public fields on each run', async () => {
    const { call, list } = setup();
    list.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({ ...run, id: `wf_${index}` })));
    const { body } = await call().expect(200);
    expect(body.runsTotal).toBe(101);
    expect(body.complete).toBe(false);
    expect(body.runs).toHaveLength(100);
    expect(body.runs[0].id).toBe('wf_1');
    expect(body.runs[0].name).toHaveLength(64);
    expect(body.runs[0].description).toHaveLength(500);
    expect(body.runs[0].phases[0]).toHaveLength(120);
    expect(body.runs[0].agents).toEqual([{ index: 0, phase: null, state: 'running', sessionId: null, startedAt: null, endedAt: null }]);
    expect(body.runs[0]).not.toHaveProperty('directory');
    expect(body.runs[0]).not.toHaveProperty('trigger');
    expect(body.runs[0]).not.toHaveProperty('result');
    const older = await call({ runsOffset: 100 }).expect(200);
    expect(older.body.runs.map(({ id }) => id)).toEqual(['wf_0']);
  });

  it('authorizes opening only a run in the requested session and both project scopes', async () => {
    const { call, list } = setup();
    const input = { operation: 'open', runId: run.id, frameDirectory: '/project/worktree', visibleDirectory: '/project' };
    await call(input).expect(200, { allowed: true });
    await call({ ...input, visibleDirectory: '/another' }).expect(403);
    await call({ ...input, frameDirectory: '/another' }).expect(403);
    list.mockResolvedValueOnce([{ ...run, parentSessionId: 'ses_other' }]);
    await call(input).expect(404);
  });

  it('requires fresh server approval when workflows capability is added to a package', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-workflow-approval-'));
    tempRoots.push(root);
    const dataDir = path.join(root, 'data');
    const packageRoot = path.join(root, 'pkg');
    await fs.mkdir(packageRoot, { recursive: true });
    await fs.writeFile(path.join(packageRoot, 'index.html'), '<!doctype html><script src="main.js"></script>');
    await fs.writeFile(path.join(packageRoot, 'main.js'), 'console.log("ok");');
    const writeManifest = (capabilities) => fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
      name: 'wf-ext',
      version: '1.0.0',
      openchamber: {
        apiVersion: 1,
        contributes: {
          panel: { id: 'wf-ext', name: 'Workflow Ext', icon: 'apps' },
          background: { entry: 'index.html' },
          capabilities,
        },
      },
    }));
    await writeManifest(['files']);

    const app = express();
    registerGuestRoutes(app, {
      openchamberDataDir: dataDir,
      openchamberVersion: '2.10.2',
      resolveGitBinaryForSpawn: () => 'git',
      resolveOptionalProjectDirectory: async () => null,
      getSmallModelService: () => null,
    });
    const installed = await request(app).post('/api/guests').send({ path: packageRoot }).expect(201);
    const requested = installed.body.guest.capabilities.requested;
    expect(requested).toEqual(['files']);
    await request(app).put('/api/guests/wf-ext/capabilities').send({ granted: ['files'] }).expect(200);

    await writeManifest(['files', 'workflows']);
    invalidateGuestCatalog();
    await request(app).put('/api/guests/wf-ext/capabilities').send({ granted: ['files'] }).expect(400, { error: 'invalid-request' });
    const afterReject = await request(app).get('/api/guests').expect(200);
    const rejectedGuest = afterReject.body.guests.find((entry) => entry.id === 'wf-ext');
    expect(rejectedGuest.capabilities.granted).not.toContain('workflows');

    await request(app).put('/api/guests/wf-ext/capabilities').send({ granted: ['files', 'workflows'] }).expect(200);
    const afterApprove = await request(app).get('/api/guests').expect(200);
    const approvedGuest = afterApprove.body.guests.find((entry) => entry.id === 'wf-ext');
    expect(approvedGuest.capabilities.granted).toContain('workflows');
  });
});
