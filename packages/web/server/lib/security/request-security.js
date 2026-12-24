import { sessionCookieNameForRequest } from '../ui-auth/session-cookie.js';
import { isString } from '../shared/guards.js';
import { hasRelayProvenance } from '../relay/provenance.js';
import { isLoopbackBindHost } from './bind-host.js';

export const needsSocketAuth = (uiAuthEnabled, req) => uiAuthEnabled === true || hasRelayProvenance(req);

/** @param {string | undefined} authority */
const authorityHostname = (authority) => {
  if (!authority || /[\s/\\@?#]/.test(authority)) return null;
  try {
    return new URL(`http://${authority}`).hostname;
  } catch {
    return null;
  }
};

const socketHostname = (address) => {
  if (!address) return null;
  const normalized = address.replace(/^::ffff:(?=\d+\.)/, '');
  return authorityHostname(normalized.includes(':') ? `[${normalized}]` : normalized);
};

const configuredHostname = (origin) => {
  if (!origin) return null;
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
};

/** Remove OpenChamber client credentials before an authenticated request crosses an upstream boundary. */
export const stripClientCredentialQuery = (searchParams) => {
  let removed = false;
  for (const name of ['oc_url_token', 'oc_client_token']) {
    if (!searchParams.has(name)) continue;
    searchParams.delete(name);
    removed = true;
  }
  return removed;
};

/**
 * A sandboxed page (an HTML file preview, an extension frame) sends
 * `Origin: null`. No OpenChamber client connects that way, so every socket
 * refuses it, also when the UI has no password and origins go unchecked.
 */
export const isOpaqueOriginRequest = (req) => {
  const header = req?.headers?.origin;
  const value = Array.isArray(header) ? header[0] : header;
  return String(value ?? '').trim() === 'null';
};

/**
 * Development servers run the UI on its own loopback port (Vite, the Electron
 * HMR window) and call the API across origins. Only a server started that way
 * believes such origins; a released one never does, because any page served
 * from a local port (another dev server, a preview) would otherwise reach the
 * API with the user's cookie. The same list holds the built-in browser's
 * preview host (`openchamber-preview.localhost`) and no other `*.localhost` name.
 */
const PREVIEW_HOSTNAME = 'openchamber-preview.localhost';
const LOCAL_DEV_ORIGIN_HOSTS = ['localhost', '127.0.0.1', PREVIEW_HOSTNAME].map((host) => host.replace(/\./g, '\\.'));
const LOCAL_DEV_ORIGIN = new RegExp(`^https?://(${LOCAL_DEV_ORIGIN_HOSTS.join('|')}):\\d+$`);
export const allowsLocalDevOrigins = (env) => env.OPENCHAMBER_ELECTRON_DEV === '1' || env.OPENCHAMBER_ALLOW_DEV_ORIGINS === '1';
export const isLocalDevClientOrigin = (origin) => LOCAL_DEV_ORIGIN.test(origin);

const CLIENT_CORS_ORIGINS = new Set([
  'openchamber-ui://app',
  'capacitor://localhost',
  'http://localhost',
  'https://localhost',
]);

export const isAllowedClientCorsOrigin = (req, { allowLocalDevOrigins = false } = {}) => {
  const origin = isString(req?.headers?.origin) ? req.headers.origin : '';
  return CLIENT_CORS_ORIGINS.has(origin) || (allowLocalDevOrigins && isLocalDevClientOrigin(origin));
};

const PACKAGED_FRAME_ANCESTORS = ['openchamber-ui://app', 'capacitor://localhost', 'https://localhost'];
const FRAME_ANCESTOR_SOURCE = /^(?:\*|https?:\/\/[a-z0-9.-]+(?::(?:\d{1,5}|\*))?)$/i;

/**
 * The `frame-ancestors` list for the app's own responses: the app itself and
 * its packaged shells, which frame extension panels and HTML previews from the
 * server, and on a development server the HMR window's loopback ports.
 * `OPENCHAMBER_FRAME_ANCESTORS` adds sources for people who embed OpenChamber
 * in a page of their own (`*` allows any); a source that is not a plain
 * origin is ignored rather than spliced into the policy.
 */
export const buildFrameAncestorsPolicy = ({ allowLocalDevOrigins = false, extra = '' } = {}) => {
  const sources = ["'self'", ...PACKAGED_FRAME_ANCESTORS];
  if (allowLocalDevOrigins) sources.push('http://127.0.0.1:*', 'http://localhost:*');
  for (const source of String(extra).split(/[\s,]+/)) {
    if (source && FRAME_ANCESTOR_SOURCE.test(source)) sources.push(source);
  }
  return `frame-ancestors ${sources.join(' ')}`;
};

/**
 * With no UI password nothing else stands between a page open in the user's
 * browser and a socket (a terminal among them). A browser always names the
 * page in `Origin`; a client that sends none is not a page. So a socket that
 * names an origin is accepted only from one the server trusts.
 */
export const isPasswordlessSocketOriginAllowed = async (req, isRequestOriginAllowed) => {
  const header = req?.headers?.origin;
  const origin = String((Array.isArray(header) ? header[0] : header) ?? '').trim();
  if (!origin) return true;
  return Boolean(await isRequestOriginAllowed(req));
};

export const createRequestSecurityRuntime = (deps) => {
  const { readSettingsFromDiskMigrated, allowLocalDevOrigins = false } = deps;
  // Origins of packaged (non-browser) clients whose WebView origin never
  // matches the server host: the desktop shell, the iOS Capacitor WebView
  // (capacitor://localhost), and the Android Capacitor WebView, which uses
  // androidScheme 'https' and therefore reports 'https://localhost'. Missing
  // the Android origin 403'd every WebSocket upgrade from the Android app
  // (message stream, terminal, dictation) while SSE kept working.
  const packagedClientOrigins = new Set([
    'openchamber-ui://app',
    'capacitor://localhost',
    'https://localhost',
  ]);

  const getUiSessionTokenFromRequest = (req) => {
    const cookieHeader = req?.headers?.cookie;
    if (!cookieHeader || typeof cookieHeader !== 'string') {
      return null;
    }
    // Match the exact slot for the host:port this request arrived on. A browser
    // shares cookies across ports on LAN and loopback hosts. This extracts
    // notification/session identity, not a CSRF token, using the same name
    // as ui-auth's session issuance and validation.
    const expected = sessionCookieNameForRequest(req);
    for (const segment of cookieHeader.split(';')) {
      const [rawName, ...rest] = segment.split('=');
      if (rawName?.trim() !== expected) continue;
      const value = rest.join('=').trim();
      try {
        return decodeURIComponent(value || '');
      } catch {
        return value || null;
      }
    }
    return null;
  };

  const isStandaloneRequestHostAllowed = async (req, { bindHost, lanUrl, tunnelHost }) => {
    const host = authorityHostname(req.headers.host);
    if (!host) return false;
    // Trust the bound interface and operator settings. Browser-supplied proxy
    // headers and an Origin agreeing with Host carry no host authority.
    if (isLoopbackBindHost(host) || host === socketHostname(req.socket?.localAddress)
      || host === authorityHostname(bindHost) || host === configuredHostname(lanUrl) || host === tunnelHost) return true;
    try {
      const settings = await readSettingsFromDiskMigrated();
      return host === configuredHostname(settings?.publicOrigin);
    } catch {
      return false;
    }
  };

  const rejectWebSocketUpgrade = (socket, statusCode, reason) => {
    if (!socket || socket.destroyed) {
      return;
    }

    const message = typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : 'Bad Request';
    const body = Buffer.from(message, 'utf8');
    const statusText = {
      400: 'Bad Request',
      401: 'Unauthorized',
      403: 'Forbidden',
      404: 'Not Found',
      500: 'Internal Server Error',
    }[statusCode] || 'Bad Request';

    try {
      socket.write(
        `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        'Connection: close\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${body.length}\r\n\r\n`
      );
      socket.write(body);
    } catch {
    }

    try {
      socket.destroy();
    } catch {
    }
  };

  const isTrustedProxyRequest = (req) => {
    const remoteAddress = String(req.socket?.remoteAddress ?? '').trim().toLowerCase();
    if (!remoteAddress) return true;
    const normalized = remoteAddress.replace(/^::ffff:/, '');
    return normalized === '127.0.0.1'
      || normalized === '::1'
      || normalized.startsWith('10.')
      || normalized.startsWith('192.168.')
      || /^172\.(1[6-9]|2\d|3[01])\./.test(normalized);
  };

  const getRequestOriginCandidates = async (req) => {
    const origins = new Set();
    const hosts = new Set();
    const trustForwarded = isTrustedProxyRequest(req);
    const forwardedProto = trustForwarded && typeof req.headers['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : '';
    const protocol = forwardedProto || (req.socket?.encrypted ? 'https' : 'http');

    const forwardedHost = trustForwarded && typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : '';
    const host = forwardedHost || (typeof req.headers.host === 'string' ? req.headers.host.trim() : '');

    if (host) {
      hosts.add(host.toLowerCase());
      origins.add(`${protocol}://${host}`);
      let normalizedHost = '';
      let portSuffix = '';
      try {
        const parsedHost = new URL(`${protocol}://${host}`);
        normalizedHost = parsedHost.hostname.toLowerCase();
        portSuffix = parsedHost.port ? `:${parsedHost.port}` : '';
      } catch {
        const [hostname, port] = host.split(':');
        normalizedHost = (hostname || '').toLowerCase();
        portSuffix = port ? `:${port}` : '';
      }
      if (normalizedHost === 'localhost') {
        origins.add(`${protocol}://127.0.0.1${portSuffix}`);
        origins.add(`${protocol}://[::1]${portSuffix}`);
      } else if (normalizedHost === '127.0.0.1' || normalizedHost === '[::1]') {
        origins.add(`${protocol}://localhost${portSuffix}`);
      }
    }

    try {
      const settings = await readSettingsFromDiskMigrated();
      if (typeof settings?.publicOrigin === 'string' && settings.publicOrigin.trim().length > 0) {
        origins.add(new URL(settings.publicOrigin.trim()).origin);
      }
    } catch {
    }

    return { origins, hosts };
  };

  const isRequestOriginAllowed = (req) => {
    const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
    if (!originHeader) {
      return false;
    }

    if (packagedClientOrigins.has(originHeader)) {
      return true;
    }
    if (allowLocalDevOrigins && isLocalDevClientOrigin(originHeader)) {
      return true;
    }

    let origin;
    try {
      origin = new URL(originHeader);
    } catch {
      return false;
    }

    const forwardedHostHeader = isTrustedProxyRequest(req) ? req.headers['x-forwarded-host'] : '';
    const forwardedHost = (Array.isArray(forwardedHostHeader) ? forwardedHostHeader[0] : forwardedHostHeader || '')
      .split(',')[0].trim().toLowerCase();
    const hostHeader = req.headers.host;
    const host = forwardedHost || (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader || '').trim().toLowerCase();
    if (host && host === origin.host.toLowerCase()) return true;

    // TLS commonly ends at a cloud edge before an HTTP hop to OpenChamber.
    // In that setup the browser's Origin is https while a generic reverse
    // proxy reports the upstream request as http. The external host remains
    // authoritative, so compare it directly instead of requiring the proxy to
    // preserve the browser-facing protocol.
    return getRequestOriginCandidates(req).then((candidates) => (
      candidates.origins.has(origin.origin) || candidates.hosts.has(origin.host.toLowerCase())
    ));
  };

  return {
    getUiSessionTokenFromRequest,
    isStandaloneRequestHostAllowed,
    rejectWebSocketUpgrade,
    isRequestOriginAllowed,
  };
};
