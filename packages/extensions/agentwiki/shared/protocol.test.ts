import { describe, expect, it } from 'bun:test';
import {
  apiEndpoint,
  canonicalBytes,
  connectionIdForCode,
  hashServerPlan,
  normalizeServerBaseUrl,
  redactSecrets,
  scopesForAgentAccessRole,
} from './protocol.ts';

describe('agentwiki protocol helpers', () => {
  it('computes deterministic canonical JSON bytes and server plan hashes', () => {
    const bytes = new TextDecoder().decode(canonicalBytes({ b: 1, a: 'hello', nested: { z: true, a: null } }));
    expect(bytes).toBe('{"a":"hello","b":1,"nested":{"a":null,"z":true}}');

    const hashA = hashServerPlan({
      space: { mode: 'existing', id: 'sp_1' },
      agentName: 'SuperWagie',
      role: 'editor',
      packageVersion: '0.13.8',
    });
    const hashB = hashServerPlan({
      role: 'editor',
      packageVersion: '0.13.8',
      agentName: 'SuperWagie',
      space: { id: 'sp_1', mode: 'existing' },
    });
    expect(hashA).toBe(hashB);
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns sorted role scopes without review:decide', () => {
    for (const role of ['reader', 'editor', 'publisher'] as const) {
      const scopes = scopesForAgentAccessRole(role);
      expect(scopes).not.toContain('review:decide');
      expect(scopes).toEqual([...scopes].sort());
    }
    expect(scopesForAgentAccessRole('publisher')).toContain('review:auto-publish');
    expect(scopesForAgentAccessRole('reader')).not.toContain('pages:write');
  });

  it('normalizes valid server URLs and rejects unsafe schemes or credentials', () => {
    expect(normalizeServerBaseUrl('https://agentwiki.quukk.com')).toBe('https://agentwiki.quukk.com/api');
    expect(normalizeServerBaseUrl('https://agentwiki.quukk.com/api/')).toBe('https://agentwiki.quukk.com/api');
    expect(normalizeServerBaseUrl('http://127.0.0.1:3001')).toBe('http://127.0.0.1:3001/api');
    expect(() => normalizeServerBaseUrl('http://agentwiki.quukk.com')).toThrow('SERVER_INVALID');
    expect(() => normalizeServerBaseUrl('https://user:pass@agentwiki.quukk.com')).toThrow('SERVER_INVALID');
    expect(() => normalizeServerBaseUrl('https://agentwiki.quukk.com?x=1')).toThrow('SERVER_INVALID');
  });

  it('redacts AgentWiki API keys and installation codes', () => {
    const raw = 'Failed for agk_secret123456 and awk_other999 with code AW-ABCD-1234';
    expect(redactSecrets(raw)).toBe('Failed for [REDACTED] and [REDACTED] with code [REDACTED]');
  });

  it('builds deterministic connection IDs and API endpoints', () => {
    expect(connectionIdForCode('AW-1234')).toBe(connectionIdForCode('  AW-1234  '));
    expect(connectionIdForCode('AW-1234')).toMatch(/^conn_[a-f0-9]{24}$/);
    expect(apiEndpoint('https://agentwiki.quukk.com/api', '/mcp')).toBe('https://agentwiki.quukk.com/api/mcp');
    expect(apiEndpoint('https://agentwiki.quukk.com', '/api/mcp')).toBe('https://agentwiki.quukk.com/api/mcp');
  });
});
