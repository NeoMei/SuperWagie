import { describe, expect, it } from 'vitest';
import { autoCandidates } from './auto.js';

const nodeOf = (id, name, { auto = true, agents = true, routes = [{ kind: 'direct', url: `http://${id}.local:3000` }] } = {}) => ({
  id,
  name,
  serverId: `srv_${id}`,
  auto,
  agents,
  routes,
});

const statusOf = ({ busy, total = 4, models = ['p/m'] }) => ({
  v: 1,
  serverId: 'srv',
  name: 'n',
  version: '2.8.9',
  platform: 'darwin',
  capabilities: ['node.hub.v1', 'node.squad.v1'],
  slots: { total, busy, free: Math.max(0, total - busy) },
  models,
  agentsOff: [],
});

describe('autoCandidates', () => {
  it('picks the machine with fewest busy sessions, breaking ties by lowest latency, then local', async () => {
    const nodes = [nodeOf('aaa111bbb222', 'WorkSlow'), nodeOf('ccc333ddd444', 'WorkFast'), nodeOf('eee555fff666', 'WorkBusy')];
    const lives = {
      aaa111bbb222: { reach: 'online', route: 'direct', latencyMs: 80, status: statusOf({ busy: 1 }), projects: [{ identity: 'github.com/o/r', directory: '/w' }], checkedAt: Date.now() },
      ccc333ddd444: { reach: 'online', route: 'direct', latencyMs: 12, status: statusOf({ busy: 1 }), projects: [{ identity: 'github.com/o/r', directory: '/w' }], checkedAt: Date.now() },
      eee555fff666: { reach: 'online', route: 'direct', latencyMs: 5, status: statusOf({ busy: 3 }), projects: [{ identity: 'github.com/o/r', directory: '/w' }], checkedAt: Date.now() },
    };
    const { candidates } = await autoCandidates({
      nodes: async () => nodes,
      liveOf: (id) => lives[id],
      askStatus: async (id) => lives[id].status,
      local: async () => ({ included: true, free: 2, busy: 2, total: 4, models: ['p/m'] }),
    }, { identity: 'github.com/o/r', model: 'p/m', localName: 'This Mac', caller: 'person' });

    expect(candidates.map((c) => (c.kind === 'local' ? 'local' : c.node.name))).toEqual([
      'WorkFast',
      'WorkSlow',
      'local',
      'WorkBusy',
    ]);
  });

  it('falls back to local when remote machines are unreachable or full', async () => {
    const nodes = [nodeOf('aaa111bbb222', 'Offline'), nodeOf('ccc333ddd444', 'Full')];
    const lives = {
      aaa111bbb222: { reach: 'unreachable', route: null, latencyMs: null, status: null, projects: [], checkedAt: Date.now() },
      ccc333ddd444: { reach: 'online', route: 'direct', latencyMs: 10, status: statusOf({ busy: 4, total: 4 }), projects: [{ identity: 'github.com/o/r', directory: '/w' }], checkedAt: Date.now() },
    };
    const { candidates, passed } = await autoCandidates({
      nodes: async () => nodes,
      liveOf: (id) => lives[id],
      askStatus: async () => null,
      local: async () => ({ included: true, free: 1, busy: 3, total: 4, models: ['p/m'] }),
    }, { identity: 'github.com/o/r', model: 'p/m', localName: 'This Mac', caller: 'person' });

    expect(candidates.map((c) => c.kind)).toEqual(['local']);
    expect(passed.map((p) => p.name)).toEqual(['Offline', 'Full']);
  });
});
