import { describe, expect, test } from 'bun:test';
import { setPanelLocale, t } from './i18n.ts';
import { normalizeCuaDoctor, normalizeCuaStatus } from './model.ts';

describe('cua panel model and localization', () => {
  test('normalizes embedded macOS status payload', () => {
    const view = normalizeCuaStatus(JSON.stringify({
      readiness: 'permissions_required',
      enterpriseBlocked: false,
      platform: 'darwin',
      arch: 'arm64',
      mode: 'embedded',
      socketPath: '/tmp/sw-cua-501/cua.sock',
      binary: { found: true, source: 'bundled', path: '/Resources/cua-driver/cua-driver', version: '0.73.7' },
      daemon: { running: true, pid: 12345, lastError: null },
      permissions: { supported: true, accessibility: 'granted', screenRecording: 'denied' },
      mcp: { registered: true, enabled: true, conflict: false },
    }));
    expect(view).not.toBeNull();
    expect(view?.readiness).toBe('permissions_required');
    expect(view?.mode).toBe('embedded');
    expect(view?.accessibility).toBe('granted');
    expect(view?.screenRecording).toBe('denied');
    expect(view?.mcpEnabled).toBe(true);
  });

  test('normalizes doctor probes and switches locales', () => {
    const doc = normalizeCuaDoctor(JSON.stringify({
      ok: true,
      build: { version: '0.73.7' },
      probes: [{ label: 'telemetry', status: 'ok', message: 'disabled via environment' }],
    }));
    expect(doc?.ok).toBe(true);
    expect(doc?.probes).toHaveLength(1);

    setPanelLocale('zh-CN');
    expect(t('title')).toContain('桌面操控');
    setPanelLocale('en-US');
    expect(t('title')).toContain('Computer Use');
  });

  test('unwraps MCP sync response envelopes and rejects non-status objects', () => {
    const wrapped = normalizeCuaStatus(JSON.stringify({
      synced: true,
      enabled: true,
      runtime: {
        readiness: 'ready',
        mode: 'embedded',
        binary: { found: true, source: 'bundled', version: '0.73.7' },
        daemon: { running: true, pid: 42 },
        mcp: { registered: true, enabled: true, conflict: false },
      },
    }));
    expect(wrapped?.readiness).toBe('ready');
    expect(wrapped?.binaryFound).toBe(true);
    expect(wrapped?.mcpEnabled).toBe(true);

    expect(normalizeCuaStatus(JSON.stringify({ ok: true }))).toBeNull();
  });
});
