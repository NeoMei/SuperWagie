import fs from 'node:fs/promises';
import path from 'node:path';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { digest, grants } from './contract.js';

function origin(value) {
  const url = new URL(value);
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== value || (!local && url.protocol !== 'https:')) throw new Error('origin');
  return url.origin;
}

async function load(file) {
  if (!path.isAbsolute(file)) throw new Error('grant');
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 131072 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
      throw new Error('grant');
    }
    return grants.parse(JSON.parse(await handle.readFile('utf8')));
  } finally {
    await handle.close();
  }
}

async function readJson(response) {
  const parts = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 131072) throw new Error('size');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

export async function sources(env) {
  const service = origin(env.OPENCHAMBER_SUPERBOTS_ORIGIN);
  const model = origin(env.OPENCHAMBER_SUPERBOTS_MODEL_ORIGIN);
  if (service === model) throw new Error('origin');
  const file = env.OPENCHAMBER_SUPERBOTS_GRANT_FILE;
  const entries = await load(file);
  return entries.map(({ token, modelToken, expiresAt, ...binding }) => {
    const scope = digest(service, binding.tenantRef, binding.provider, binding.workspaceRef, binding.remoteAgentRef);
    const grantId = digest(service, model, binding);
    const credentials = async () => {
      const entry = (await load(file)).find((g) => g.inviteId === binding.inviteId);
      if (!entry) throw new Error('revoked');
      const { token: bearer, modelToken: inferenceKey, expiresAt: expiry, ...current } = entry;
      const ttl = Date.parse(expiry) - Date.now();
      if (ttl <= 0 || ttl > 900000 || digest(service, model, current) !== grantId || isEnterpriseMode()) {
        throw new Error('revoked');
      }
      return { bearer, inferenceKey, ttl };
    };

    // Only these two principals cross the process boundary. No incoming headers
    // or URLs are forwarded. Re-read the grant on every crossing for rotation.
    const send = async (resource, { signal, body, key, contextRef, infer = false, beforeSend }) => {
      const { bearer, inferenceKey, ttl } = await credentials();
      const url = infer ? model + '/v1/chat/completions' : service + '/api/v1/bridge/provider' + resource;
      const headers = {
        Authorization: 'Bearer ' + (infer ? inferenceKey : bearer),
        Accept: 'application/json',
      };
      if (key) headers['Idempotency-Key'] = key;
      if (contextRef) headers['X-Context-Ref'] = contextRef;
      if (body) headers['Content-Type'] = 'application/json';
      signal.throwIfAborted();
      beforeSend?.();
      const response = await fetch(url, {
        method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
        cache: 'no-store', redirect: 'error', credentials: 'omit',
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(ttl, infer ? 30000 : 5000))]),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error('refused');
      }
      return readJson(response);
    };
    return { binding, scope, grantId, service, send };
  });
}
