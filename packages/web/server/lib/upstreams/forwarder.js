import http from "node:http";
import { pipeline } from "node:stream";
import { writeSseChunkWithBackpressure } from "../opencode/proxy.js";
const MAX_SOCKETS_PER_UPSTREAM = 8;
const FREE_SOCKET_TIMEOUT_MS = 4000;
const DROPPED_REQUEST_HEADERS = new Set([
  "cookie",
  "authorization",
  "proxy-authorization",
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "origin",
  "sec-fetch-site",
  "referer",
  "accept-encoding",
  "proxy-connection"
]);
const DROPPED_REQUEST_HEADER_PREFIXES = ["x-forwarded-", "forwarded", "sec-websocket-"];
const FORWARDED_RESPONSE_HEADERS = new Set([
  "content-length",
  "content-disposition",
  "content-range",
  "accept-ranges",
  "cache-control",
  "expires",
  "pragma",
  "etag",
  "last-modified",
  "vary",
  "date",
  "x-accel-buffering",
  "x-next-cursor",
  "x-file-encoding"
]);
const DROPPED_QUERY_PARAMETERS = ["oc_url_token", "oc_client_token"];
const API_CONTENT_TYPES = /^(?:application\/(?:json|x-ndjson|ndjson|octet-stream)|text\/(?:plain|event-stream))(?:[ \t]*;[ \t]*charset=(?:utf-8|"utf-8"))?$/i;
const RAW_FILE_CONTENT_TYPES = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|(?:video|audio)\/[a-z0-9.+-]+)$/i;
const RAW_FILE_ROUTE = "/api/fs/raw";
const isRawFileRoute = (pathname) => pathname.toLowerCase() === RAW_FILE_ROUTE;
const safeDecode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const PERCENT_ESCAPE = /%[0-9a-fA-F]{2}/;
const directoryHeaderValues = (req) => {
  const raw = req.rawHeaders ?? [];
  const values = [];
  for (let index = 0;index < raw.length; index += 2) {
    const value = raw[index + 1];
    if (raw[index]?.toLowerCase() === "x-opencode-directory" && value !== undefined)
      values.push(value);
  }
  if (values.length > 1)
    return values;
  const header = req.headers["x-opencode-directory"];
  if (header === undefined)
    return [];
  return Array.isArray(header) ? header : [header];
};
export const directoryHeaderFailure = (req) => directoryHeaderValues(req).length > 1 ? { status: 400, code: "invalid_directory_header", message: "x-opencode-directory header must appear at most once" } : null;
export function requestedDirectories(req, url) {
  const directories = [];
  for (const key of ["directory", "location[directory]"]) {
    for (const value of url.searchParams.getAll(key))
      directories.push(value);
  }
  for (const header of directoryHeaderValues(req)) {
    if (header.length === 0)
      continue;
    const encoded = req.headers["x-opencode-directory-encoding"] === "uri" || PERCENT_ESCAPE.test(header);
    directories.push(encoded ? safeDecode(header) : header);
  }
  return directories;
}
export const answerFailure = (res, status, code, message) => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.status(status).json({ error: message, code });
};
export const refuseRepeatedDirectoryHeader = (req, res, pathname) => {
  if (!pathname.toLowerCase().startsWith("/api/"))
    return false;
  const failure = directoryHeaderFailure(req);
  if (!failure)
    return false;
  answerFailure(res, failure.status, failure.code, failure.message);
  return true;
};
const hasBody = (req) => ("content-length" in req.headers) || ("transfer-encoding" in req.headers);
const forwardRequestHeaders = (requestHeaders, host, credential) => {
  const headers = {};
  for (const [name, value] of Object.entries(requestHeaders)) {
    const lower = name.toLowerCase();
    if (DROPPED_REQUEST_HEADERS.has(lower) || DROPPED_REQUEST_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix)))
      continue;
    if (value !== undefined)
      headers[lower] = value;
  }
  headers.host = host;
  Object.assign(headers, credential);
  headers["accept-encoding"] = "identity";
  return headers;
};
export const stripCredentialQuery = (url) => {
  for (const parameter of DROPPED_QUERY_PARAMETERS)
    url.searchParams.delete(parameter);
};
function createStreamAgents({ connect, host, freeSocketTimeoutMs = FREE_SOCKET_TIMEOUT_MS }) {
  const agents = new Map;
  return {
    agentFor(id) {
      let agent = agents.get(id);
      if (!agent) {
        agent = new http.Agent({ keepAlive: true, maxSockets: MAX_SOCKETS_PER_UPSTREAM, timeout: freeSocketTimeoutMs });
        Object.assign(agent, {
          createConnection(_options, callback) {
            connect(id).then((stream) => callback(null, stream), (error) => callback(error));
          }
        });
        agents.set(id, agent);
      }
      return agent;
    },
    hostFor: host,
    close() {
      for (const agent of agents.values())
        agent.destroy();
      agents.clear();
    }
  };
}
const MAX_ADAPTED_ANSWER_BYTES = 8 * 1024 * 1024;
const isJsonAnswer = (headers) => /^\s*application\/json\b/i.test(String(headers["content-type"] ?? ""));
const isJsonOrLinesAnswer = (headers) => /^\s*application\/(?:json|x-ndjson)\b/i.test(String(headers["content-type"] ?? ""));
const readCapped = (body, cap) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  let over = false;
  body.on("data", (chunk) => {
    if (over)
      return;
    size += chunk.length;
    if (size > cap) {
      over = true;
      body.destroy();
      resolve(null);
      return;
    }
    chunks.push(chunk);
  });
  body.on("end", () => {
    if (!over)
      resolve(Buffer.concat(chunks));
  });
  body.on("error", (error) => {
    if (!over)
      reject(error);
  });
});
export function createUpstreamForwarder({ connections = null, requester = null, auth, policy, logger = console }) {
  const agentConnections = () => {
    if (!connections)
      throw new TypeError("This forwarder sends through a request function and has no agents");
    return connections;
  };
  const requestInside = async (id, { method = "GET", path: requestPath, headers = {}, body = null, timeoutMs = 0 }) => {
    if (!await policy.isKnown(id))
      throw policy.errors.notFound(id);
    const agents = agentConnections();
    const once = (credential) => new Promise((resolve, reject) => {
      const options = {
        agent: agents.agentFor(id),
        method,
        path: requestPath,
        headers: { ...headers, host: agents.hostFor(id), ...credential, "accept-encoding": "identity" }
      };
      if (timeoutMs > 0)
        options.timeout = timeoutMs;
      const request = http.request(options);
      if (timeoutMs > 0) {
        request.on("timeout", () => request.destroy(policy.errors.timedOut()));
      } else {
        request.setTimeout(0);
      }
      request.on("response", resolve);
      request.on("error", reject);
      request.end(body === null ? undefined : body);
    });
    let response;
    try {
      response = await once(await auth.headersFor(id));
    } catch (error) {
      if (!policy.isStaleStream(error))
        throw error;
      response = await once(await auth.headersFor(id));
    }
    if (response.statusCode !== 401)
      return response;
    response.resume();
    const renewed = await auth.renew(id);
    const again = await once(renewed);
    if (again.statusCode === 401) {
      again.resume();
      throw policy.errors.renewedRefused();
    }
    return again;
  };
  const applyResponseHeaders = (upstream, res, innerPath) => {
    for (const [name, value] of Object.entries(upstream.headers)) {
      if (!FORWARDED_RESPONSE_HEADERS.has(name) || value === undefined)
        continue;
      res.setHeader(name, value);
    }
    res.setHeader("x-content-type-options", "nosniff");
    res.appendHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    const contentType = String(upstream.headers["content-type"] ?? "").trim();
    const raw = isRawFileRoute(innerPath);
    if (RAW_FILE_CONTENT_TYPES.test(contentType) || !raw && API_CONTENT_TYPES.test(contentType)) {
      res.setHeader("content-type", contentType);
    } else if (raw || contentType.includes(",")) {
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("content-disposition", "attachment");
    } else {
      res.setHeader("content-type", "text/plain; charset=utf-8");
    }
  };
  const isEventStream = (upstream) => String(upstream.headers["content-type"] ?? "").toLowerCase().includes("text/event-stream");
  const pipeEventStream = (upstream, res, allows) => {
    const abort = new AbortController;
    let queue = Promise.resolve(true);
    const enqueue = (chunk) => {
      queue = queue.catch(() => false).then((canContinue) => canContinue && allows?.() !== false ? writeSseChunkWithBackpressure(res, chunk, abort.signal) : false);
      return queue;
    };
    res.setHeader("cache-control", "no-cache");
    res.setHeader("connection", "keep-alive");
    res.setHeader("x-accel-buffering", "no");
    res.flushHeaders?.();
    res.socket?.setNoDelay?.(true);
    const stop = () => {
      abort.abort();
      upstream.destroy();
      if (!res.writableEnded)
        res.end();
    };
    res.on("close", stop);
    upstream.on("data", (chunk) => {
      enqueue(chunk).then((canContinue) => {
        if (!canContinue)
          stop();
      });
    });
    upstream.on("end", () => {
      queue.then(() => {
        if (!res.writableEnded)
          res.end();
      });
    });
    upstream.on("error", () => {
      queue.then(() => {
        if (!res.writableEnded)
          res.end();
      });
    });
  };
  const sendAdapted = async (upstream, res, innerPath, adaptJson) => {
    const raw = await readCapped(upstream.body, MAX_ADAPTED_ANSWER_BYTES);
    if (raw === null)
      throw policy.errors.tooLarge?.() ?? new Error("The answer is larger than the host adapts");
    let text = raw.toString("utf8");
    try {
      const payload = JSON.parse(text);
      text = JSON.stringify(adaptJson(payload));
    } catch {
      text = raw.toString("utf8");
    }
    if (res.destroyed)
      return;
    res.status(upstream.statusCode);
    applyResponseHeaders(upstream, res, innerPath);
    res.removeHeader("content-length");
    res.end(text);
  };
  const deliver = (upstream, res, innerPath, { adaptJson, rewriteAnswer }, finish, fail) => {
    if (res.destroyed) {
      upstream.body.destroy();
      finish("done");
      return;
    }
    if (upstream.statusCode === 401 && !upstream.credentialAccepted) {
      upstream.body.resume();
      upstream.body.on("end", () => finish("unauthorized"));
      upstream.body.on("error", () => finish("unauthorized"));
      return;
    }
    if (upstream.statusCode >= 300 && upstream.statusCode < 400 && upstream.statusCode !== 304) {
      upstream.body.resume();
      fail(policy.errors.redirected());
      return;
    }
    if (adaptJson && upstream.statusCode >= 200 && upstream.statusCode < 300 && isJsonAnswer(upstream.headers)) {
      sendAdapted(upstream, res, innerPath, adaptJson).then(() => finish("done"), fail);
      return;
    }
    res.status(upstream.statusCode);
    applyResponseHeaders(upstream, res, innerPath);
    if (rewriteAnswer && upstream.statusCode >= 200 && upstream.statusCode < 300 && isJsonOrLinesAnswer(upstream.headers)) {
      res.removeHeader("content-length");
      pipeline(upstream.body, rewriteAnswer(), res, () => {});
      finish("done");
      return;
    }
    if (isEventStream(upstream)) {
      pipeEventStream(upstream.body, res, policy.eventStreamGuard?.(innerPath));
      finish("done");
      return;
    }
    pipeline(upstream.body, res, () => {});
    finish("done");
  };
  const boundedRead = (res, timeoutMs) => {
    const clientGone = new AbortController;
    res.on("close", () => {
      if (!res.writableFinished)
        clientGone.abort();
    });
    return AbortSignal.any([clientGone.signal, AbortSignal.timeout(timeoutMs)]);
  };
  const settleOnce = (resolve, reject) => {
    let settled = false;
    const settle = (fn) => (value) => {
      if (settled)
        return;
      settled = true;
      fn(value);
    };
    return { finish: settle(resolve), fail: settle(reject) };
  };
  const forwardOnceByAgent = (req, res, { id, innerPath, search, credential, options }) => new Promise((resolve, reject) => {
    if (hasBody(req) && req.readableEnded) {
      reject(policy.errors.bodyConsumed());
      return;
    }
    const agents = agentConnections();
    const upstreamRequest = http.request({
      agent: agents.agentFor(id),
      joinDuplicateHeaders: true,
      method: req.method,
      path: `${innerPath}${search}`,
      headers: forwardRequestHeaders(req.headers, agents.hostFor(id), credential)
    });
    const { finish, fail } = settleOnce(resolve, reject);
    const onClientGone = () => {
      if (!res.writableFinished)
        upstreamRequest.destroy();
    };
    res.on("close", onClientGone);
    upstreamRequest.on("response", (upstream) => {
      deliver({ statusCode: upstream.statusCode, headers: upstream.headers, body: upstream }, res, innerPath, options, finish, fail);
    });
    upstreamRequest.on("error", (error) => {
      if (res.destroyed) {
        finish("done");
        return;
      }
      fail(error);
    });
    if (hasBody(req)) {
      req.pipe(upstreamRequest);
      req.on("error", () => upstreamRequest.destroy());
    } else {
      upstreamRequest.end();
    }
  });
  const forwardOnceByRequest = (sender, req, res, { id, innerPath, search, credential, options }) => new Promise((resolve, reject) => {
    const replaced = options.body ?? null;
    if (replaced === null && hasBody(req) && req.readableEnded) {
      reject(policy.errors.bodyConsumed());
      return;
    }
    const headers = forwardRequestHeaders(req.headers, sender.hostFor(id), credential);
    if (replaced !== null) {
      headers["content-length"] = String(replaced.length);
      delete headers["transfer-encoding"];
    } else if (!hasBody(req)) {
      delete headers["content-length"];
    }
    const body = replaced ?? (hasBody(req) ? req : null);
    const { finish, fail } = settleOnce(resolve, reject);
    const signal = options.timeoutMs ? boundedRead(res, options.timeoutMs) : undefined;
    signal?.addEventListener("abort", () => {
      if (res.destroyed)
        finish("done");
      else
        fail(policy.errors.timedOut());
    }, { once: true });
    const request = { method: req.method ?? "GET", path: `${innerPath}${search}`, headers, body };
    sender.request(id, signal ? { ...request, signal } : request).then(async (answer) => {
      if (signal?.aborted) {
        answer.body.on("error", () => {
          return;
        });
        answer.body.destroy();
        return;
      }
      signal?.addEventListener("abort", () => answer.body.destroy(), { once: true });
      try {
        const credentialAccepted = answer.status === 401 && Boolean(await auth.accepts?.(id, credential));
        deliver({ statusCode: answer.status, headers: answer.headers, body: answer.body, credentialAccepted }, res, innerPath, options, finish, fail);
      } catch (error) {
        answer.body.destroy();
        throw error;
      }
    }).catch((error) => {
      if (res.destroyed) {
        finish("done");
        return;
      }
      fail(error instanceof Error ? error : new Error(String(error)));
    });
  });
  const forwardOnce = (req, res, target) => requester ? forwardOnceByRequest(requester, req, res, target) : forwardOnceByAgent(req, res, target);
  const fail = (res, failure) => answerFailure(res, failure.status, failure.code, failure.message);
  const forward = async (req, res, id, innerPath, search, options = {}) => {
    if (!await policy.isKnown(id)) {
      fail(res, policy.notFound);
      return;
    }
    let credential;
    try {
      credential = await auth.headersFor(id);
    } catch (error) {
      const failure = policy.describeFailure(error);
      logger.warn?.(`${policy.logTag} login to ${policy.name(id)} failed: ${failure.code}`);
      fail(res, failure);
      return;
    }
    const sendsBody = hasBody(req) || (options.body ?? null) !== null;
    try {
      let outcome;
      try {
        outcome = await forwardOnce(req, res, { id, innerPath, search, credential, options });
      } catch (error) {
        if (!policy.isStaleStream(error) || sendsBody || res.headersSent)
          throw error;
        outcome = await forwardOnce(req, res, { id, innerPath, search, credential, options });
      }
      if (outcome !== "unauthorized")
        return;
      const renewed = await auth.renew(id);
      if (sendsBody) {
        fail(res, policy.sessionExpired);
        return;
      }
      const again = await forwardOnce(req, res, { id, innerPath, search, credential: renewed, options });
      if (again === "unauthorized")
        throw policy.errors.renewedRefused();
    } catch (error) {
      const failure = policy.describeFailure(error);
      logger.warn?.(`${policy.logTag} request to ${policy.name(id)} failed: ${failure.code}`);
      fail(res, failure);
    }
  };
  const close = () => {
    connections?.close();
    requester?.close();
    auth.close();
  };
  return { forward, requestInside, close };
}
