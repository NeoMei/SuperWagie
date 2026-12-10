import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asJsonRow, asJsonString, parseJsonValue, type FetchLike } from '../shared/json.ts';
import { AgentWikiOnboardManager } from './onboard.ts';
import { resolveActiveConnection } from './store.ts';

const dirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentwiki-onboard-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('AgentWikiOnboardManager', () => {
  it('completes device-flow onboarding end-to-end and persists connection + credential', async () => {
    const home = await makeTempHome();
    let clock = 1_700_000_000_000;
    let pollCount = 0;

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/onboard/device/start')) {
        return new Response(JSON.stringify({
          deviceCode: 'dev_123',
          userCode: 'ABCD-1234',
          verificationUri: 'https://agentwiki.quukk.com/onboard',
          verificationUriComplete: 'https://agentwiki.quukk.com/onboard?code=ABCD-1234',
          expiresIn: 600,
          interval: 2,
        }), { status: 200 });
      }
      if (url.endsWith('/api/onboard/device/poll')) {
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ status: 'authorization_pending' }), { status: 200 });
        }
        return new Response(JSON.stringify({
          status: 'authorized',
          onboardingToken: 'obt_token_xyz',
          expiresIn: 600,
        }), { status: 200 });
      }
      if (url.endsWith('/api/onboard/spaces')) {
        return new Response(JSON.stringify({
          spaces: [{ id: 'sp_team', name: 'Team Wiki' }],
        }), { status: 200 });
      }
      if (url.endsWith('/api/onboard/bootstrap')) {
        const body = asJsonRow(parseJsonValue(String(init?.body ?? '{}')) ?? undefined);
        expect(asJsonString(body.serverPlanHash)).toMatch(/^[a-f0-9]{64}$/);
        return new Response(JSON.stringify({
          space: { id: 'sp_team', name: 'Team Wiki' },
          agent: { id: 'agt_sw', name: 'SuperWagie' },
          grant: { role: 'editor', scopes: ['pages:read'] },
          installation: { code: 'AW-INSTALL-999', installationId: 'inst_1', expiresAt: new Date(clock + 60_000).toISOString() },
        }), { status: 200 });
      }
      if (url.endsWith('/api/integrations/local-sync/exchange')) {
        return new Response(JSON.stringify({
          apiKey: 'agk_live_secret_1',
          agentId: 'agt_sw',
          credentialId: 'cred_sw',
          spaceId: 'sp_team',
          serverUrl: 'https://agentwiki.quukk.com/api',
          pluginVersion: '0.13.8',
        }), { status: 200 });
      }
      if (url.endsWith('/api/mcp')) {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { content: [{ type: 'text', text: JSON.stringify([{ id: 'sp_team', name: 'Team Wiki', role: 'editor' }]) }] },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    };

    const manager = new AgentWikiOnboardManager({
      home,
      fetchImpl: mockFetch,
      now: () => clock,
      detectRuntime: async () => ({
        version: '0.13.8',
        nodePath: '/usr/local/bin/node',
        cliPath: join(home, '.agentwiki/runtime/local-sync-0.13.8/node_modules/@neomei/agentwiki-local-sync/dist/cli.js'),
      }),
    });

    const started = await manager.start('https://agentwiki.quukk.com');
    expect(started.stage).toBe('authorization');
    expect(started.userCode).toBe('ABCD-1234');

    clock += 2500;
    const stillPending = await manager.poll(started.sessionId);
    expect(stillPending.stage).toBe('authorization');

    clock += 2500;
    const authorized = await manager.poll(started.sessionId);
    expect(authorized.stage).toBe('input');
    expect(authorized.spaces).toEqual([{ id: 'sp_team', name: 'Team Wiki' }]);

    const completed = await manager.complete({
      sessionId: started.sessionId,
      spaceMode: 'existing',
      spaceId: 'sp_team',
      agentName: 'SuperWagie',
      role: 'editor',
    });
    expect(completed.stage).toBe('completed');
    expect(completed.connection?.agentId).toBe('agt_sw');
    expect(completed.recommendedCommand?.[0]).toBe('/usr/local/bin/node');

    const stored = await resolveActiveConnection(home);
    expect(stored?.apiKey).toBe('agk_live_secret_1');

    const report = await manager.doctor();
    expect(report.ok).toBe(true);
    expect(report.spacesCount).toBe(1);
  });

  it('rejects cross-origin authorization URLs from server', async () => {
    const home = await makeTempHome();
    const mockFetch: FetchLike = async () => new Response(JSON.stringify({
      deviceCode: 'dev_1',
      verificationUriComplete: 'https://evil.example.com/phish',
    }), { status: 200 });

    const manager = new AgentWikiOnboardManager({ home, fetchImpl: mockFetch });
    await expect(manager.start('https://agentwiki.quukk.com')).rejects.toThrow('SERVER_INVALID');
  });
});
