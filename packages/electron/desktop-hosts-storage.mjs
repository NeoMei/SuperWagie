import { z } from 'zod';
import { sanitizeRuntimeRequestHeaders } from './runtime-request-headers.mjs';

const LOCAL_HOST_ID = 'local';

const nonEmptyString = z.string().transform((value) => value.trim()).pipe(z.string().min(1));
const hostRelaySchema = z.object({
  relayUrl: nonEmptyString,
  serverId: nonEmptyString,
  hostEncPubJwk: z.looseObject({ kty: z.string(), crv: z.string(), x: z.string() }),
});
const storedEntryInputSchema = z.looseObject({
  id: nonEmptyString,
  label: z.string().optional(),
  url: z.string().optional(),
  apiUrl: z.string().optional(),
  clientToken: z.string().optional(),
  requestHeaders: z.unknown().optional(),
  relay: z.unknown().optional(),
  instanceId: z.string().optional(),
});

const normalizeHostUrl = (raw) => {
  const parsedStr = nonEmptyString.safeParse(raw);
  if (!parsedStr.success) return null;
  try {
    const parsed = new URL(parsedStr.data);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
};

const sanitizeClientTokenForStorage = (raw) => {
  const parsed = nonEmptyString.safeParse(raw);
  return parsed.success ? parsed.data : null;
};

const sanitizeHostRelayForStorage = (value) => {
  const parsed = hostRelaySchema.safeParse(value);
  if (!parsed.success) return null;
  try {
    const url = new URL(parsed.data.relayUrl);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
  } catch {
    return null;
  }
  return {
    relayUrl: parsed.data.relayUrl,
    serverId: parsed.data.serverId,
    hostEncPubJwk: parsed.data.hostEncPubJwk,
  };
};

export const buildStoredHostEntry = (entry) => {
  const parsed = storedEntryInputSchema.safeParse(entry);
  if (!parsed.success || parsed.data.id === LOCAL_HOST_ID) return null;
  const data = parsed.data;
  const clientToken = sanitizeClientTokenForStorage(data.clientToken);
  const requestHeaders = sanitizeRuntimeRequestHeaders(data.requestHeaders);
  const labelRaw = data.label?.trim() ?? '';
  const relay = sanitizeHostRelayForStorage(data.relay);
  const directUrl = normalizeHostUrl(data.url);
  const learnedApiUrl = normalizeHostUrl(data.apiUrl);
  const instanceId = data.instanceId?.trim() ?? '';

  if (!directUrl && !relay) return null;
  const stored = directUrl
    ? { id: data.id, label: labelRaw || directUrl, url: directUrl, apiUrl: learnedApiUrl || directUrl }
    : { id: data.id, label: labelRaw || `relay://${relay.serverId}`, url: `relay://${relay.serverId}`, relay };
  if (clientToken) stored.clientToken = clientToken;
  if (Object.keys(requestHeaders).length > 0) stored.requestHeaders = requestHeaders;
  if (directUrl && relay) stored.relay = relay;
  if (!directUrl && learnedApiUrl) stored.apiUrl = learnedApiUrl;
  if (instanceId) stored.instanceId = instanceId;
  return stored;
};
