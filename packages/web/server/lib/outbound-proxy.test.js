import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';

import {
  WINDOWS_INTERNET_SETTINGS_KEY,
  applyOutboundProxyFromEnv,
  parseWindowsSystemProxy,
  resolveOutboundProxyEnv,
  windowsSystemProxyQuery,
} from './outbound-proxy.js';

describe('resolveOutboundProxyEnv', () => {
  it('is null without a proxy', () => {
    expect(resolveOutboundProxyEnv({ NO_PROXY: 'internal.example' })).toBeNull();
  });

  it('reads either case and always bypasses loopback', () => {
    expect(resolveOutboundProxyEnv({ https_proxy: 'http://proxy:7897', no_proxy: 'corp.example, 127.0.0.1' })).toEqual({
      HTTPS_PROXY: 'http://proxy:7897',
      NO_PROXY: 'corp.example,127.0.0.1,localhost,::1',
    });
  });

  it.each([
    ['localhost,127.0.0.1,::1', 'localhost,127.0.0.1,::1'],
    ['corp.example,[::1],[fd00::1],.internal:8080', 'corp.example,[fd00::1],.internal:8080,localhost,127.0.0.1,::1'],
    ['[::1],*', '*'],
  ])('keeps the bracketed loopback that httpx rejects out of NO_PROXY=%s', (noProxy, expected) => {
    expect(resolveOutboundProxyEnv({ HTTP_PROXY: 'http://127.0.0.1:2051', NO_PROXY: noProxy }).NO_PROXY).toBe(expected);
  });
});

describe('applyOutboundProxyFromEnv', () => {
  it('leaves the process alone without a proxy', () => {
    const setGlobalProxyFromEnv = vi.fn();
    expect(applyOutboundProxyFromEnv({ env: {}, httpModule: { setGlobalProxyFromEnv } })).toBe(false);
    expect(setGlobalProxyFromEnv).not.toHaveBeenCalled();
  });

  it('writes the loopback bypass back for clients that read the environment', () => {
    const env = { HTTP_PROXY: 'http://proxy:3128' };
    const setGlobalProxyFromEnv = vi.fn();
    expect(applyOutboundProxyFromEnv({ env, httpModule: { setGlobalProxyFromEnv } })).toBe(true);
    expect(env.NO_PROXY).toBe('localhost,127.0.0.1,::1');
    expect(env.no_proxy).toBe('localhost,127.0.0.1,::1');
    expect(setGlobalProxyFromEnv).toHaveBeenCalledWith({ HTTP_PROXY: 'http://proxy:3128', NO_PROXY: 'localhost,127.0.0.1,::1,[::1]' });
  });

  it('sends fetch through the proxy and keeps loopback direct in a real Node process', () => {
    const moduleUrl = new URL('./outbound-proxy.js', import.meta.url).href;
    const timeoutUrl = new URL('./shared/request-timeout.js', import.meta.url).href;
    const result = spawnSync('node', ['--input-type=module', '--eval', `
      import http from 'node:http';
      import assert from 'node:assert/strict';
      const seen = [];
      const proxy = http.createServer((req, res) => { seen.push('proxy ' + req.url); res.end(); });
      proxy.on('connect', (req, socket) => { seen.push('proxy ' + req.url); socket.end('HTTP/1.1 502 Bad Gateway\\r\\n\\r\\n'); });
      const local = http.createServer((req, res) => { seen.push('direct'); res.end('ok'); });
      await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      await new Promise((resolve) => local.listen(0, '127.0.0.1', resolve));
      const { applyOutboundProxyFromEnv } = await import(${JSON.stringify(moduleUrl)});
      const { fetchWithRequestTimeout } = await import(${JSON.stringify(timeoutUrl)});
      const auditFetch = (input, init) => fetchWithRequestTimeout(fetch, input, init, 360_000);
      assert.equal(await (await auditFetch('http://127.0.0.1:' + local.address().port + '/', { signal: AbortSignal.timeout(10_000) })).text(), 'ok');
      assert.equal(applyOutboundProxyFromEnv({ env: { HTTPS_PROXY: 'http://127.0.0.1:' + proxy.address().port, HTTP_PROXY: 'http://127.0.0.1:' + proxy.address().port } }), true);
      await fetch('http://upstream.invalid/usage').catch(() => {});
      await auditFetch('http://upstream.invalid/audit', { signal: AbortSignal.timeout(10_000) }).catch(() => {});
      assert.equal(await (await fetch('http://127.0.0.1:' + local.address().port + '/')).text(), 'ok');
      assert.equal(await (await auditFetch('http://127.0.0.1:' + local.address().port + '/', { signal: AbortSignal.timeout(10_000) })).text(), 'ok');
      // Node may tunnel HTTP with CONNECT or send an absolute-form request.
      assert.equal(seen.length, 5);
      assert.equal(seen[0], 'direct');
      assert.ok(['proxy upstream.invalid:80', 'proxy http://upstream.invalid/usage'].includes(seen[1]));
      assert.ok(['proxy upstream.invalid:80', 'proxy http://upstream.invalid/audit'].includes(seen[2]));
      assert.equal(seen[3], 'direct');
      assert.equal(seen[4], 'direct');
      process.exit(0);
    `], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
  });
});

describe('parseWindowsSystemProxy', () => {
  it('builds a reg.exe query against WinINET Internet Settings', () => {
    expect(windowsSystemProxyQuery('C:\\Windows')).toEqual({
      command: 'C:\\Windows\\System32\\reg.exe',
      args: ['query', WINDOWS_INTERNET_SETTINGS_KEY],
    });
  });

  it('returns empty object when ProxyEnable is 0 or missing', () => {
    expect(parseWindowsSystemProxy('')).toEqual({});
    expect(parseWindowsSystemProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
`)).toEqual({});
  });

  it('normalizes host:port ProxyServer and ProxyOverride with <local> and wildcards', () => {
    expect(parseWindowsSystemProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;127.*;*.corp.example;<local>
`)).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,.corp.example,127.0.0.1,::1',
    });
  });

  it('parses per-protocol WinINET ProxyServer entries', () => {
    expect(parseWindowsSystemProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892
`)).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7891',
      ALL_PROXY: 'socks5://127.0.0.1:7892',
      NO_PROXY: 'localhost,127.0.0.1,::1',
    });
  });
});
