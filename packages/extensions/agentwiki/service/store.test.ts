import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadLocalConfig,
  loadLocalCredentials,
  removeLocalConnection,
  resolveActiveConnection,
  resolveAgentWikiHome,
  saveConnectionAndCredential,
  setDefaultConnection,
} from './store.ts';

const dirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'agentwiki-store-test-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('agentwiki local store', () => {
  it('saves, loads, switches default, and removes connections atomically', async () => {
    const home = await makeTempHome();
    expect(await resolveActiveConnection(home)).toBeNull();

    await saveConnectionAndCredential(home, {
      id: 'conn_one',
      serverUrl: 'https://agentwiki.quukk.com/api',
      agentId: 'agt_1',
      credentialId: 'cred_1',
      pluginVersion: '0.13.8',
      client: 'opencode',
      mcpName: 'agentwiki',
      spaceId: 'sp_1',
    }, 'agk_secret_one');

    await saveConnectionAndCredential(home, {
      id: 'conn_two',
      serverUrl: 'https://agentwiki.quukk.com/api',
      agentId: 'agt_2',
      credentialId: 'cred_2',
      pluginVersion: '0.13.8',
      client: 'opencode',
      mcpName: 'agentwiki',
    }, 'agk_secret_two');

    const active = await resolveActiveConnection(home);
    expect(active?.connection.id).toBe('conn_two');
    expect(active?.apiKey).toBe('agk_secret_two');

    expect(await setDefaultConnection(home, 'conn_one')).toBe(true);
    const switched = await resolveActiveConnection(home);
    expect(switched?.connection.id).toBe('conn_one');

    const removed = await removeLocalConnection(home, 'conn_one', true);
    expect(removed.removed).toBe(true);

    const cfg = await loadLocalConfig(home);
    const creds = await loadLocalCredentials(home);
    expect(cfg.connections.conn_one).toBeUndefined();
    expect(cfg.defaultConnectionId).toBe('conn_two');
    expect(creds.credentials.cred_1).toBeUndefined();
    expect(creds.credentials.cred_2?.apiKey).toBe('agk_secret_two');
  });

  it('honors absolute AGENTWIKI_HOME overrides', () => {
    expect(resolveAgentWikiHome({ AGENTWIKI_HOME: '/tmp/custom-aw-home' })).toBe('/tmp/custom-aw-home');
    expect(resolveAgentWikiHome({ AGENTWIKI_HOME: 'relative/path' })).not.toBe('relative/path');
  });
});
