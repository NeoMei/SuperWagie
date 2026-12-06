/** No imports in the generated plugin. OpenCode loads it from its private directory. */
export const createPluginSource = (bootstrap = '', productMedia = false) => `
export default {
  id: 'superwagie-unihub-model',
  setup: async (ctx) => {
    const flows = new Map();
    const base = process.env.OPENCHAMBER_UNIHUB_PROXY_URL;
    const bootstrap = ${JSON.stringify(bootstrap)};
    const encoder = new TextEncoder();
    const b64 = (bytes) => { let value = ''; for (const byte of bytes) value += String.fromCharCode(byte); return btoa(value).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, ''); };
    const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const random = () => b64(crypto.getRandomValues(new Uint8Array(24)));
    const digest = async (body) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(body))));
    const secretBytes = crypto.getRandomValues(new Uint8Array(32));
    const signingKey = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sessionNonce = random();
    let ipcSession = '';
    const handshake = new Promise((resolve, reject) => {
      if (typeof process?.send !== 'function') { reject(Error('platform_ipc_unavailable')); return; }
      const finish = (error) => {
        clearTimeout(timeout); process.off('message', onMessage);
        if (error) reject(error); else resolve();
      };
      const timeout = setTimeout(() => finish(Error('platform_ipc_timeout')), 10000);
      const onMessage = (message) => {
        if (message?.type !== 'unihub-platform-handshake-ack' || message.nonce !== sessionNonce) return;
        if (message.error === 'platform_ipc_session_limit') { finish(Error(message.error)); return; }
        if (!message.sessionID) return;
        ipcSession = message.sessionID; finish();
      };
      process.on('message', onMessage);
      try { process.send({ type: 'unihub-platform-handshake', bootstrap, nonce: sessionNonce, secret: b64(secretBytes) }, (error) => { if (error) finish(error); }); }
      catch (error) { finish(error); }
    });
    // Loading a location need not issue a model request. Observe early refusal
    // while keeping the original rejection for signedHeaders to propagate.
    void handshake.catch(() => {});
    const signedHeaders = async (method, pathname, body, headers = {}) => {
      await handshake;
      const requestNonce = random();
      const signatureInput = sessionNonce + '\\n' + requestNonce + '\\n' + method.toUpperCase() + '\\n' + pathname + '\\n' + await digest(body);
      const signature = b64(new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, encoder.encode(signatureInput))));
      return { ...headers, 'x-unihub-ipc-session': ipcSession, 'x-unihub-ipc-nonce': requestNonce, 'x-unihub-ipc-signature': signature };
    };
    const call = async (pathname, options = {}) => {
      const body = options.body === undefined ? '' : String(options.body);
      const headers = await signedHeaders(options.method || 'POST', pathname, body, options.headers || {});
      return fetch(base + pathname, { ...options, headers, body, redirect: 'error', signal: options.signal ?? AbortSignal.timeout(15000) });
    };
    if (${JSON.stringify(productMedia)} && ctx.tool?.transform) await ctx.tool.transform((tools) => {
      tools.add({
        name: 'superwagie_managed_media',
        description: 'Use the authenticated SuperWagie product media lane. Specify a certified operation and model. Saves results in the current workspace. For pending or interrupted work, recover using the original callID.',
        options: { codemode: false },
        input: {
          type: 'object',
          properties: {
            operation: { type: 'string', enum: ['image_generation', 'image_edit', 'video', 'speech', 'recover'] },
            callID: { type: 'string', description: 'Original call ID when recovering a pending result' },
            model: { type: 'string', description: 'qwen-image-2.0, qwen-image-2.0-pro, wanx2.1-imageedit, wan2.6-t2v, qwen3-tts-flash or qwen3-tts-instruct-flash' },
            prompt: { type: 'string' }, imagePath: { type: 'string', description: 'Source image inside the workspace' },
            maskPath: { type: 'string', description: 'PNG mask inside the workspace' },
            seconds: { type: 'integer', description: 'Video duration in seconds' }, size: { type: 'string', description: 'Provider size such as 1280*720' },
            text: { type: 'string', description: 'Text to narrate' }, voice: { type: 'string', description: 'Bailian voice name, default Cherry' },
          },
          required: ['operation'],
          additionalProperties: false,
        },
        async execute(input, context) {
          const callID = input.callID ?? ('media_' + (await digest(JSON.stringify([context.sessionID, context.id]))).slice(0, 48));
          const recover = input.operation === 'recover' && input.callID;
          const result = (payload) => ({ content: JSON.stringify(payload) });
          if (!base || !context.sessionID || !context.id || input.operation === 'recover' && !recover) {
            return result({ callID, status: 'refused', code: 'platform_media_request_invalid' });
          }
          try {
            const response = await call('/media/tool', {
              method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...input, callID, sessionID: context.sessionID }),
              signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(170000)]) : AbortSignal.timeout(170000),
            });
            const payload = await response.json();
            if (response.ok && payload.callID === callID) return result(payload);
            const code = typeof payload?.error?.code === 'string' ? payload.error.code : 'platform_reconciliation_required';
            const refused = response.status === 400 || response.status === 402 || code === 'product_membership_expired' || code === 'platform_media_call_not_found';
            return result({ callID, status: refused ? 'refused' : 'pending', code });
          } catch {
            return result({ callID, status: 'pending', code: 'platform_reconciliation_required' });
          }
        },
      });
    });
    const normalizeChatBody = (raw) => {
      let input;
      try { input = JSON.parse(raw); } catch { return raw; }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return raw;
      const allowed = ['model', 'messages', 'stream', 'stream_options', 'max_tokens'];
      const output = {};
      for (const key of allowed) if (Object.hasOwn(input, key)) output[key] = input[key];
      const schema = (value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        const result = {};
        for (const key of ['type', 'title', 'description', 'default', 'const', 'enum', 'format', 'additionalProperties', 'required']) if (Object.hasOwn(value, key)) result[key] = value[key];
        if (value.properties && typeof value.properties === 'object' && !Array.isArray(value.properties)) result.properties = Object.fromEntries(Object.entries(value.properties).map(([key, child]) => [key, schema(child)]));
        if (value.items) result.items = schema(value.items);
        for (const key of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(value[key])) result[key] = value[key].map(schema);
        return result;
      };
      if (Array.isArray(input.messages)) output.messages = input.messages.map((message) => {
        const item = {};
        for (const key of ['role', 'name', 'tool_call_id', 'refusal']) if (typeof message?.[key] === 'string') item[key] = message[key];
        if (typeof message?.content === 'string') item.content = message.content;
        else if (Array.isArray(message?.content)) item.content = message.content.flatMap((part) => {
          if (part?.type === 'text' && typeof part.text === 'string') return [{ type: 'text', text: part.text }];
          if (part?.type === 'image_url' && typeof part.image_url?.url === 'string') {
            return [{
              type: 'image_url',
              image_url: {
                url: part.image_url.url,
                ...(typeof part.image_url.detail === 'string' ? { detail: part.image_url.detail } : {}),
              },
            }];
          }
          return [];
        });
        if (Array.isArray(message?.tool_calls)) item.tool_calls = message.tool_calls.map((call) => ({
          ...(typeof call?.id === 'string' ? { id: call.id } : {}),
          type: 'function',
          function: {
            ...(typeof call?.function?.name === 'string' ? { name: call.function.name } : {}),
            ...(typeof call?.function?.arguments === 'string' ? { arguments: call.function.arguments } : {}),
          },
        }));
        return item;
      });
      if (Array.isArray(input.tools)) output.tools = input.tools.filter((tool) => tool?.type === 'function' && typeof tool.function?.name === 'string').map((tool) => ({ type: 'function', function: {
        name: tool.function.name,
        ...(typeof tool.function.description === 'string' ? { description: tool.function.description } : {}),
        ...(tool.function.parameters && typeof tool.function.parameters === 'object' ? { parameters: schema(tool.function.parameters) } : {}),
        ...(typeof tool.function.strict === 'boolean' ? { strict: tool.function.strict } : {}),
      } }));
      if (input.stream_options && typeof input.stream_options === 'object') output.stream_options = { include_usage: true };
      return JSON.stringify(output);
    };
    const keyOf = (e) => e.sessionID + ':' + e.agent + ':' + e.model.id + ':' + (e.model.variant || 'default');
    const platform = (e) => e.model.providerID === 'unihub';
    await ctx.session.hook('model.request', async (e) => {
      if (!platform(e)) return;
      if (!base || e.kind !== 'primary') throw Error('platform_protocol_unsupported');
      const key = keyOf(e);
      // The durable proxy admits a fresh generation only after the old receipt is terminal.
      // This also permits an explicit reconciliation after a plugin reload or interrupted stream.
      const id = crypto.randomUUID();
      const response = await call('/prepare', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionID: e.sessionID, callID: id, model: e.model.id, kind: e.kind }) });
      if (!response.ok) throw Error('platform_call_not_authorized');
      const binding = await response.json();
      if (binding.callID !== id || binding.baseURL !== base + '/v1') throw Error('platform_binding_invalid');
      flows.set(key, { id, phase: 'prepared' });
      e.baseURL = base + '/v1';
      e.headers['x-unihub-session-id'] = e.sessionID;
      e.headers['idempotency-key'] = id;
    });
    await ctx.session.hook('http.request', async (e) => {
      if (!platform(e)) return;
      const flow = flows.get(keyOf(e));
      if (e.kind !== 'primary' || !flow || flow.phase !== 'prepared' || e.request.url !== base + '/v1/chat/completions' || e.request.headers.get('idempotency-key') !== flow.id) throw Error('platform_request_unbound');
      const body = normalizeChatBody(await e.request.clone().text());
      const headers = await signedHeaders('POST', '/v1/chat/completions', body, Object.fromEntries(e.request.headers.entries()));
      delete headers.authorization;
      e.request = new Request(e.request, { headers, body });
      flow.phase = 'submitted';
    });
    await ctx.session.hook('http.response', async (e) => {
      if (!platform(e)) return;
      const flow = flows.get(keyOf(e));
      if (!flow || flow.id !== e.request.headers.get('idempotency-key')) throw Error('platform_response_unbound');
      const response = e.response;
      if (!response.ok || !response.body) { flow.phase = 'unknown'; return; }
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let pending = ''; let done = false;
      e.response = new Response(new ReadableStream({
        async pull(controller) {
          try {
            const item = await reader.read();
            if (item.done) { flow.phase = done && !pending.trim() ? 'complete' : 'unknown'; controller.close(); return; }
            pending += decoder.decode(item.value, { stream: true });
            if (pending.length > 1048576) throw Error('platform_stream_invalid');
            let end;
            while ((end = pending.indexOf('\\n')) >= 0) { const line = pending.slice(0, end).trim(); pending = pending.slice(end + 1); if (line === 'data: [DONE]') done = true; }
            controller.enqueue(item.value);
          } catch (error) { if (flow.phase !== 'complete') flow.phase = 'unknown'; controller.error(error); }
        },
        async cancel(reason) { if (flow.phase !== 'complete') flow.phase = 'unknown'; await reader.cancel(reason); },
      }), { status: response.status, statusText: response.statusText, headers: response.headers });
    });
    await ctx.session.hook('retry', async (e) => {
      if (!platform(e)) return;
      // Gateway retries retain their durable call. A client retry cannot establish no execution.
      e.decision = { retry: false };
      const flow = flows.get(keyOf(e)); if (flow && flow.phase !== 'complete') flow.phase = 'unknown';
    });
  },
};
`;
