import http from 'node:http';
import path from 'node:path';

// Outbound requests from the server follow the standard proxy variables
// (HTTP_PROXY, HTTPS_PROXY, NO_PROXY, either case), so usage quotas, catalogs
// and other upstream calls work behind a corporate or local proxy without
// NODE_USE_ENV_PROXY. Loopback always stays direct: OAuth callbacks, the
// managed OpenCode server and SSH forwards live there, and a proxy that
// cannot reach this machine's 127.0.0.1 would break them.

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1'];
const BRACKETED_IPV6_LOOPBACK = '[::1]';
const nodeNoProxy = (noProxy) => (noProxy === '*' ? noProxy : `${noProxy},${BRACKETED_IPV6_LOOPBACK}`);

const readVariable = (env, name) => String(env[name] ?? env[name.toLowerCase()] ?? '').trim();

/**
 * The proxy settings the environment asks for, with loopback added to the
 * bypass list, or null when no proxy is configured.
 */
export const resolveOutboundProxyEnv = (env) => {
  const httpProxy = readVariable(env, 'HTTP_PROXY');
  const httpsProxy = readVariable(env, 'HTTPS_PROXY');
  if (!httpProxy && !httpsProxy) return null;
  const entries = readVariable(env, 'NO_PROXY')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry && entry !== BRACKETED_IPV6_LOOPBACK);
  const bypass = entries.includes('*') ? ['*'] : entries;
  if (bypass[0] !== '*') {
    for (const host of LOOPBACK_HOSTS) {
      if (!bypass.includes(host)) bypass.push(host);
    }
  }
  const proxyEnv = { NO_PROXY: bypass.join(',') };
  if (httpProxy) proxyEnv.HTTP_PROXY = httpProxy;
  if (httpsProxy) proxyEnv.HTTPS_PROXY = httpsProxy;
  return proxyEnv;
};

export const WINDOWS_INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

export const windowsSystemProxyQuery = (systemRoot = process.env.SystemRoot) => ({
  command: path.win32.join(systemRoot || 'C:\\Windows', 'System32', 'reg.exe'),
  args: ['query', WINDOWS_INTERNET_SETTINGS_KEY],
});

const normalizeWinInetProxyEndpoint = (raw, defaultScheme = 'http') => {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `${defaultScheme}://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!parsed.hostname) return '';
    return candidate;
  } catch {
    return '';
  }
};

const normalizeWinInetBypassEntry = (raw) => {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed.toLowerCase() === '<local>') return '';
  if (trimmed === '*') return '*';
  if (trimmed.startsWith('*.') && !trimmed.slice(2).includes('*')) {
    return trimmed.slice(1);
  }
  if (trimmed.includes('*')) return '';
  return trimmed;
};

/**
 * Parse `reg.exe query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"`
 * output into standard HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY env variables.
 * Returns an empty object when ProxyEnable is 0 or absent.
 */
export const parseWindowsSystemProxy = (stdout) => {
  const text = String(stdout ?? '');
  const [, enableRaw = ''] = /^[ \t]*ProxyEnable[ \t]+REG_DWORD[ \t]+(0x[0-9a-f]+|\d+)\s*$/im.exec(text) ?? [];
  if (!enableRaw) return {};
  const enabled = enableRaw.toLowerCase().startsWith('0x')
    ? Number.parseInt(enableRaw, 16)
    : Number.parseInt(enableRaw, 10);
  if (!Number.isFinite(enabled) || enabled === 0) return {};

  const [, serverRaw = ''] = /^[ \t]*ProxyServer[ \t]+REG_\S+[ \t]+(.+?)\s*$/im.exec(text) ?? [];
  const server = serverRaw.trim();
  if (!server) return {};

  let httpProxy = '';
  let httpsProxy = '';
  let allProxy = '';

  if (server.includes('=')) {
    for (const part of server.split(';')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const scheme = part.slice(0, eq).trim().toLowerCase();
      const target = part.slice(eq + 1).trim();
      if (scheme === 'http') {
        httpProxy = normalizeWinInetProxyEndpoint(target, 'http');
      } else if (scheme === 'https') {
        httpsProxy = normalizeWinInetProxyEndpoint(target, 'http');
      } else if (scheme === 'socks' || scheme === 'socks5') {
        allProxy = normalizeWinInetProxyEndpoint(target, 'socks5');
      }
    }
  } else {
    const normalized = normalizeWinInetProxyEndpoint(server, 'http');
    httpProxy = normalized;
    httpsProxy = normalized;
  }

  if (!httpProxy && !httpsProxy && !allProxy) return {};

  const [, overrideRaw = ''] = /^[ \t]*ProxyOverride[ \t]+REG_\S+[ \t]+(.+?)\s*$/im.exec(text) ?? [];
  const bypassEntries = overrideRaw
    .split(/[;,]/u)
    .map(normalizeWinInetBypassEntry)
    .filter(Boolean);

  const resolved = resolveOutboundProxyEnv({
    HTTP_PROXY: httpProxy,
    HTTPS_PROXY: httpsProxy,
    NO_PROXY: bypassEntries.join(','),
  });

  const out = {};
  if (resolved) {
    Object.assign(out, resolved);
  } else {
    const fallbackBypass = bypassEntries.includes('*')
      ? ['*']
      : [...new Set([...bypassEntries, ...LOOPBACK_HOSTS])];
    out.NO_PROXY = fallbackBypass.join(',');
  }
  if (allProxy) out.ALL_PROXY = allProxy;
  return out;
};

/**
 * Route this process's fetch and http(s) requests through the configured
 * proxy. NO_PROXY is written back to the environment so clients that read it
 * themselves (Bun's fetch, child processes) keep loopback direct too.
 * Returns whether a proxy was configured.
 */
export const applyOutboundProxyFromEnv = ({ env = process.env, httpModule = http } = {}) => {
  const proxyEnv = resolveOutboundProxyEnv(env);
  if (!proxyEnv) return false;
  env.NO_PROXY = proxyEnv.NO_PROXY;
  env.no_proxy = proxyEnv.NO_PROXY;
  // Node 24 and Electron's Node apply this to fetch and http(s); Bun's fetch
  // reads the variables directly.
  try {
    httpModule.setGlobalProxyFromEnv?.({ ...proxyEnv, NO_PROXY: nodeNoProxy(proxyEnv.NO_PROXY) });
  } catch (error) {
    console.warn('Could not apply the proxy from HTTP_PROXY/HTTPS_PROXY:', error?.message || error);
    return false;
  }
  return true;
};
