import { createGunzip } from "node:zlib";
import { z } from "zod";
import {
  TunnelFrameType,
  chunkPayload,
  decodeJsonPayload,
  encodeFragmentedMessage,
  encodeJsonPayload,
  encodeTunnelFrame
} from "./tunnel-codec.js";
const TUNNEL_ACCEPT_ENCODING_HEADER = "x-openchamber-tunnel-accept-encoding";
const TUNNEL_CONTENT_ENCODING_HEADER = "x-openchamber-tunnel-content-encoding";
const TUNNEL_PARSE_BASE = "http://tunnel.invalid";
const WS_CONNECTING = 0;
const WS_OPEN = 1;
const WS_CLOSING = 2;
const WS_CLOSED = 3;
const EMPTY_PAYLOAD = new Uint8Array(0);
const textEncoder = new TextEncoder;
const textDecoder = new TextDecoder;
const responseHeadSchema = z.object({ status: z.number(), headers: z.record(z.string(), z.string()) });
const abortSchema = z.object({ reason: z.string() });
const wsCloseSchema = z.object({ code: z.number(), reason: z.string() });
const wsOpenedSchema = z.object({ protocol: z.string() });
const isResponseHead = (value) => responseHeadSchema.safeParse(value).success;
const isAbortPayload = (value) => abortSchema.safeParse(value).success;
const isWsClosePayload = (value) => wsCloseSchema.safeParse(value).success;
export const isText = (value) => z.string().safeParse(value).success;
export const toError = (value) => value instanceof Error ? value : new Error(String(value));
export const abortError = () => new DOMException("The operation was aborted.", "AbortError");
const MAX_UNREAD_BODY_BYTES = 16 * 1024 * 1024;
const enqueueBounded = (controller, bytes, limit, overflow) => {
  controller.enqueue(bytes);
  if ((controller.desiredSize ?? 0) < -limit)
    overflow();
};
const plainSink = (controller, limit, overflow) => ({
  write(bytes) {
    enqueueBounded(controller, bytes, limit, overflow);
  },
  end() {
    controller.close();
  },
  fail(error) {
    controller.error(error);
  }
});
const gunzipSink = (controller, limit, overflow) => {
  const gunzip = createGunzip();
  let failed = false;
  gunzip.on("data", (chunk) => {
    try {
      enqueueBounded(controller, new Uint8Array(chunk), limit, overflow);
    } catch {
      gunzip.destroy();
    }
  });
  gunzip.on("end", () => {
    try {
      controller.close();
    } catch {
      return;
    }
  });
  gunzip.on("error", (error) => {
    if (failed)
      return;
    failed = true;
    try {
      controller.error(error);
    } catch {
      return;
    }
  });
  return {
    write(bytes) {
      gunzip.write(bytes);
    },
    end() {
      gunzip.end();
    },
    fail(error) {
      failed = true;
      gunzip.destroy();
      try {
        controller.error(error);
      } catch {
        return;
      }
    }
  };
};
const singleChunk = (bytes) => ({
  async* [Symbol.asyncIterator]() {
    yield bytes;
  }
});
const streamChunks = (stream) => ({
  async* [Symbol.asyncIterator]() {
    const reader = stream.getReader();
    try {
      for (;; ) {
        const { done, value } = await reader.read();
        if (done)
          return;
        if (value)
          yield value;
      }
    } finally {
      reader.releaseLock();
    }
  }
});
const bodyChunks = (body) => {
  if (body === null || body === undefined)
    return null;
  if (isText(body))
    return singleChunk(textEncoder.encode(body));
  if (body instanceof ArrayBuffer)
    return singleChunk(new Uint8Array(body.slice(0)));
  if (body instanceof Uint8Array)
    return singleChunk(body);
  if (body instanceof ReadableStream)
    return streamChunks(body);
  return body;
};
const splitPathQuery = (pathWithQuery) => {
  const index = pathWithQuery.indexOf("?");
  if (index === -1)
    return { path: pathWithQuery, query: "" };
  return { path: pathWithQuery.slice(0, index), query: pathWithQuery.slice(index + 1) };
};
const copyBytes = (data) => {
  if (data instanceof ArrayBuffer)
    return new Uint8Array(data.slice(0));
  const copy = new Uint8Array(data.byteLength);
  copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return copy;
};
export const createTunnelFetch = (waitForChannel, maxUnreadBytes = MAX_UNREAD_BODY_BYTES) => async (input, init = {}) => {
  const url = new URL(String(input), TUNNEL_PARSE_BASE);
  const headers = {};
  new Headers(init.headers).forEach((value, key) => {
    headers[key] = value;
  });
  const method = (init.method ?? "GET").toUpperCase();
  const body = bodyChunks(init.body);
  const signal = init.signal ?? null;
  if (signal?.aborted)
    throw abortError();
  const channel = await waitForChannel(signal);
  const streamId = channel.nextStreamId();
  return await new Promise((resolve, reject) => {
    let responseDelivered = false;
    let finished = false;
    let sink = null;
    let onAbort = null;
    const cleanupStream = () => {
      channel.streams.delete(streamId);
      channel.assembler.dropStream(streamId);
      if (onAbort)
        signal?.removeEventListener("abort", onAbort);
    };
    const finishError = (error) => {
      if (finished)
        return;
      finished = true;
      cleanupStream();
      if (!responseDelivered) {
        reject(error);
        return;
      }
      try {
        sink?.fail(error);
      } catch {
        return;
      }
    };
    const sendAbort = (reason) => {
      if (!channel.dead)
        channel.send(encodeTunnelFrame(TunnelFrameType.StreamAbort, streamId, encodeJsonPayload({ reason })));
    };
    onAbort = () => {
      sendAbort("aborted");
      finishError(abortError());
    };
    const overflow = () => {
      sendAbort("response body overflow");
      finishError(new Error(`relay response body left more than ${maxUnreadBytes} bytes unread`));
    };
    channel.streams.set(streamId, {
      handleFrame(frameType, payload) {
        if (frameType === TunnelFrameType.HttpResponse) {
          if (responseDelivered || finished)
            return;
          let head;
          try {
            head = decodeJsonPayload(payload, isResponseHead);
          } catch (error) {
            sendAbort("malformed response head");
            finishError(toError(error));
            return;
          }
          const nullBody = head.status === 204 || head.status === 205 || head.status === 304;
          const { [TUNNEL_CONTENT_ENCODING_HEADER]: contentEncoding, ...responseHeaders } = head.headers;
          let responseBody = null;
          if (!nullBody) {
            responseBody = new ReadableStream({
              start(controller) {
                sink = contentEncoding === "gzip" ? gunzipSink(controller, maxUnreadBytes, overflow) : plainSink(controller, maxUnreadBytes, overflow);
              },
              cancel() {
                if (finished)
                  return;
                finished = true;
                cleanupStream();
                sendAbort("response body cancelled");
              }
            }, new ByteLengthQueuingStrategy({ highWaterMark: 0 }));
          }
          responseDelivered = true;
          resolve(new Response(responseBody, { status: head.status, headers: responseHeaders }));
          if (nullBody) {
            finished = true;
            cleanupStream();
          }
          return;
        }
        if (frameType === TunnelFrameType.HttpBody) {
          if (!responseDelivered || finished)
            return;
          try {
            sink?.write(payload);
          } catch {
            return;
          }
          return;
        }
        if (frameType === TunnelFrameType.StreamEnd) {
          if (finished)
            return;
          if (!responseDelivered) {
            finishError(new Error("tunnel stream ended before response head"));
            return;
          }
          finished = true;
          cleanupStream();
          try {
            sink?.end();
          } catch {
            return;
          }
          return;
        }
        if (frameType === TunnelFrameType.StreamAbort) {
          let reason = "stream aborted by host";
          try {
            reason = decodeJsonPayload(payload, isAbortPayload).reason;
          } catch {
            reason = "stream aborted by host";
          }
          finishError(new Error(reason));
        }
      },
      fail(error) {
        finishError(new Error(error.message));
      }
    });
    if (signal)
      signal.addEventListener("abort", onAbort, { once: true });
    const head = {
      method,
      path: url.pathname,
      query: url.search.startsWith("?") ? url.search.slice(1) : url.search,
      headers: { ...headers, [TUNNEL_ACCEPT_ENCODING_HEADER]: "gzip" },
      hasBody: body !== null
    };
    channel.send(encodeTunnelFrame(TunnelFrameType.HttpRequest, streamId, encodeJsonPayload(head)));
    (async () => {
      try {
        let sentBodyFrame = false;
        if (body) {
          for await (const chunk of body) {
            if (finished || channel.dead)
              return;
            for (const piece of chunkPayload(chunk)) {
              channel.send(encodeTunnelFrame(TunnelFrameType.HttpBody, streamId, piece));
              sentBodyFrame = true;
            }
          }
        }
        if (finished || channel.dead)
          return;
        if (body && !sentBodyFrame)
          channel.send(encodeTunnelFrame(TunnelFrameType.HttpBody, streamId, EMPTY_PAYLOAD));
        channel.send(encodeTunnelFrame(TunnelFrameType.StreamEnd, streamId, EMPTY_PAYLOAD));
      } catch (error) {
        sendAbort("request body failed");
        finishError(toError(error));
      }
    })();
  });
};
export const createTunnelSocketOpener = (waitForChannel) => (pathWithQuery, protocols) => {
  let readyState = WS_CONNECTING;
  let protocol = "";
  let channelRef = null;
  let streamId = 0;
  let finished = false;
  const settleClose = (code, reason, errored = false) => {
    if (finished)
      return;
    finished = true;
    if (channelRef) {
      channelRef.streams.delete(streamId);
      channelRef.assembler.dropStream(streamId);
    }
    readyState = WS_CLOSED;
    if (errored) {
      try {
        socket.onerror?.();
      } catch {
        readyState = WS_CLOSED;
      }
    }
    try {
      socket.onclose?.({ code, reason });
    } catch {
      readyState = WS_CLOSED;
    }
  };
  const socket = {
    get readyState() {
      return readyState;
    },
    get protocol() {
      return protocol;
    },
    get bufferedAmount() {
      return channelRef?.pendingBytes?.() ?? 0;
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data) {
      if (readyState !== WS_OPEN || !channelRef || channelRef.dead)
        throw new Error("relay tunnel socket is not open");
      const frameType = isText(data) ? TunnelFrameType.WsText : TunnelFrameType.WsBinary;
      const bytes = isText(data) ? textEncoder.encode(data) : copyBytes(data);
      for (const frame of encodeFragmentedMessage(frameType, streamId, bytes)) {
        channelRef.send(frame);
      }
    },
    close(code = 1000, reason = "") {
      if (readyState === WS_CLOSED || readyState === WS_CLOSING)
        return;
      if (readyState === WS_OPEN && channelRef && !channelRef.dead) {
        readyState = WS_CLOSING;
        channelRef.send(encodeTunnelFrame(TunnelFrameType.WsClose, streamId, encodeJsonPayload({ code, reason })));
      }
      settleClose(code, reason);
    },
    abort(reason = "aborted") {
      if (readyState === WS_CLOSED)
        return;
      if (channelRef && !channelRef.dead && streamId !== 0) {
        const frame = encodeTunnelFrame(TunnelFrameType.StreamAbort, streamId, encodeJsonPayload({ reason }));
        if (channelRef.abortStream)
          channelRef.abortStream(streamId, frame);
        else
          channelRef.send(frame);
      }
      settleClose(1006, reason);
    }
  };
  (async () => {
    let channel;
    try {
      channel = await waitForChannel();
    } catch (error) {
      settleClose(1006, toError(error).message, true);
      return;
    }
    if (finished)
      return;
    channelRef = channel;
    streamId = channel.nextStreamId();
    channel.streams.set(streamId, {
      handleFrame(frameType, payload) {
        if (frameType === TunnelFrameType.WsOpened) {
          if (readyState !== WS_CONNECTING)
            return;
          readyState = WS_OPEN;
          try {
            const opened = wsOpenedSchema.safeParse(JSON.parse(textDecoder.decode(payload)));
            if (opened.success)
              protocol = opened.data.protocol;
          } catch {
            protocol = "";
          }
          try {
            socket.onopen?.();
          } catch {
            return;
          }
          return;
        }
        if (frameType === TunnelFrameType.WsText || frameType === TunnelFrameType.WsBinary) {
          const data = frameType === TunnelFrameType.WsText ? textDecoder.decode(payload) : payload.slice().buffer;
          try {
            socket.onmessage?.({ data });
          } catch {
            return;
          }
          return;
        }
        if (frameType === TunnelFrameType.WsClose) {
          let close = { code: 1000, reason: "" };
          try {
            close = decodeJsonPayload(payload, isWsClosePayload);
          } catch {
            close = { code: 1000, reason: "" };
          }
          settleClose(close.code, close.reason);
          return;
        }
        if (frameType === TunnelFrameType.StreamAbort) {
          let reason = "stream aborted";
          try {
            reason = decodeJsonPayload(payload, isAbortPayload).reason;
          } catch {
            reason = "stream aborted";
          }
          settleClose(1006, reason, true);
        }
      },
      fail(error) {
        settleClose(1012, error.message, true);
      }
    });
    const { path, query } = splitPathQuery(pathWithQuery);
    const open = protocols && protocols.length > 0 ? { path, query, protocols } : { path, query };
    channel.send(encodeTunnelFrame(TunnelFrameType.WsOpen, streamId, encodeJsonPayload(open)));
  })();
  return socket;
};
