import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

export const XUANGENE_WEB_DEFAULT_ORIGIN = 'https://www.xuangene.com';

// The only non-loopback plain-HTTP origins the product has accepted for an
// embedded workbench. Any other HTTP origin is refused even if a local config
// names it, because the handoff carries the platform access token.
const FIXED_TRUSTED_ORIGINS = new Set([
  XUANGENE_WEB_DEFAULT_ORIGIN,
  'https://xuangene.quukk.com',
  'http://113.249.120.24:3001',
  'http://192.168.3.14:3000',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const DEFAULT_RETURN_TO = '/login';
const CONFIG_FETCH_TIMEOUT_MS = 2_000;

const cleanOrigin = (raw) => {
  const candidate = z.string().safeParse(raw);
  if (!candidate.success) return null;
  const trimmed = candidate.data.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash
      || !['https:', 'http:'].includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const envTrustedOrigins = (env) => {
  const values = [
    env.OPENCHAMBER_XUANGENE_WEB_ORIGIN,
    ...(env.OPENCHAMBER_XUANGENE_WEB_ORIGINS ?? '').split(','),
  ];
  const origins = [];
  for (const value of values) {
    const origin = cleanOrigin(value);
    if (origin) origins.push(origin);
  }
  return origins;
};

export const isTrustedXuangeneWebOrigin = (origin, env = process.env) => {
  const candidate = cleanOrigin(origin);
  if (!candidate) return false;
  if (FIXED_TRUSTED_ORIGINS.has(candidate)) return true;
  if (envTrustedOrigins(env).includes(candidate)) return true;
  const parsed = new URL(candidate);
  return parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
};

/** Requested origins are checked against the same allowlist auto-detection uses. */
export const resolveTrustedXuangeneWebOrigin = (requested, env = process.env) => {
  const origin = cleanOrigin(requested);
  return origin && isTrustedXuangeneWebOrigin(origin, env) ? origin : null;
};

export const sanitizeXuangeneReturnTo = (raw, targetOrigin) => {
  const candidate = z.string().safeParse(raw);
  if (!candidate.success) return DEFAULT_RETURN_TO;
  const trimmed = candidate.data.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.startsWith('//')
    || trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return DEFAULT_RETURN_TO;
  }
  let parsed;
  try {
    parsed = new URL(trimmed, targetOrigin);
  } catch {
    return DEFAULT_RETURN_TO;
  }
  if (parsed.origin !== targetOrigin) return DEFAULT_RETURN_TO;
  const pathname = parsed.pathname.toLowerCase();
  if (pathname === '/unihub' || pathname.startsWith('/unihub/')
    || pathname === '/api' || pathname.startsWith('/api/')) {
    return DEFAULT_RETURN_TO;
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
};

const readInstalledConfig = async (env, homedir, readFile) => {
  const root = (env.XUANGENE_TASK_CONFIG_ROOT ?? '').trim() || path.join(homedir, '.xuangene');
  try {
    return JSON.parse(await readFile(path.join(root, 'config.json'), 'utf8'));
  } catch {
    return null;
  }
};

const probeServerConfig = async (serverOrigin, fetchImpl) => {
  try {
    const response = await fetchImpl(new URL('/api/config', serverOrigin), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(CONFIG_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return cleanOrigin(body?.daemon_app_url);
  } catch {
    return null;
  }
};

/**
 * Resolve the embedded Xuangene web origin from this machine's CLI
 * environment. Only the three URL fields are read; the CLI token is never
 * touched or returned. Every discovered origin still has to pass the trust
 * allowlist before the host sends the platform access token to it.
 */
export const resolveXuangeneWebOrigin = async ({
  env = process.env,
  homedir = os.homedir(),
  readFile = fs.readFile,
  fetchImpl = fetch,
} = {}) => {
  const configured = (env.OPENCHAMBER_XUANGENE_WEB_ORIGIN ?? '').trim();
  if (configured) {
    const origin = cleanOrigin(configured);
    if (!origin) throw new Error('Invalid OPENCHAMBER_XUANGENE_WEB_ORIGIN');
    return origin;
  }

  const config = await readInstalledConfig(env, homedir, readFile);
  const configuredAppOrigin = cleanOrigin(config?.app_url);
  if (configuredAppOrigin && isTrustedXuangeneWebOrigin(configuredAppOrigin, env)) {
    return configuredAppOrigin;
  }

  const serverOrigin = cleanOrigin(config?.server_url);
  if (serverOrigin) {
    const daemonOrigin = await probeServerConfig(serverOrigin, fetchImpl);
    if (daemonOrigin && isTrustedXuangeneWebOrigin(daemonOrigin, env)) {
      return daemonOrigin;
    }
    if (new URL(serverOrigin).protocol === 'https:' && isTrustedXuangeneWebOrigin(serverOrigin, env)) {
      return serverOrigin;
    }
  }

  return XUANGENE_WEB_DEFAULT_ORIGIN;
};
