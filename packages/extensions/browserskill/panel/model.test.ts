import { describe, expect, test } from 'bun:test';
import { setPanelLocale, t } from './i18n.ts';
import { normalizeBskDoctor, normalizeBskStatus, normalizePairingLink } from './model.ts';

describe('browserskill panel model and localization', () => {
  test('normalizes connected browser status and active sessions', () => {
    const view = normalizeBskStatus(JSON.stringify({
      readiness: 'ready',
      enterpriseBlocked: false,
      bskHome: '/Users/demo/.bsk',
      extensionUrls: {
        chrome: 'https://chromewebstore.google.com/detail/hhcmgoofomhgciiibhipgmgkgnoenaoi',
        edge: 'https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg',
        firefoxDocs: 'https://github.com/Tencent/BrowserSkill#browser-extension',
      },
      binary: { found: true, source: 'bundled', path: '/Resources/browserskill/bsk', version: '0.6.0' },
      daemon: { running: true, pid: 52010, wsPort: 52800, localAuth: { mode: 'warn', pairedDevices: 1 }, lastError: null },
      browsers: [{ id: 'b-1', name: 'Google Chrome', version: '136.0', verified: true }],
      sessions: [{ id: 'sess-1', scope: 'research' }],
      mcp: { registered: true, enabled: true, conflict: false },
    }));
    expect(view).not.toBeNull();
    expect(view?.readiness).toBe('ready');
    expect(view?.pairedDevices).toBe(1);
    expect(view?.browsers).toHaveLength(1);
    expect(view?.browsers[0]?.detail).toContain('Verified');
    expect(view?.sessions).toHaveLength(1);
  });

  test('normalizes doctor checks, pairing links, and bilingual copy', () => {
    const doc = normalizeBskDoctor(JSON.stringify({
      ok: false,
      checks: [{ name: 'extension connected', ok: false, detail: '0 browsers connected', hint: 'install extension' }],
    }));
    expect(doc?.ok).toBe(false);
    expect(doc?.checks).toHaveLength(1);
    expect(normalizePairingLink(JSON.stringify({ ok: true, link: 'bsk://pair?code=abc' }))).toBe('bsk://pair?code=abc');

    setPanelLocale('zh-CN');
    expect(t('title')).toContain('浏览器操控');
    setPanelLocale('en');
    expect(t('title')).toContain('Browser Control');
  });

  test('unwraps MCP sync response envelopes and rejects non-status objects', () => {
    const wrapped = normalizeBskStatus(JSON.stringify({
      synced: true,
      enabled: true,
      runtime: {
        readiness: 'ready',
        binary: { found: true, source: 'bundled', version: '0.6.0' },
        daemon: { running: true, pid: 99, wsPort: 52800 },
        mcp: { registered: true, enabled: true, conflict: false },
      },
    }));
    expect(wrapped?.readiness).toBe('ready');
    expect(wrapped?.binaryFound).toBe(true);
    expect(wrapped?.mcpEnabled).toBe(true);

    expect(normalizeBskStatus(JSON.stringify({ ok: true }))).toBeNull();
  });
});
