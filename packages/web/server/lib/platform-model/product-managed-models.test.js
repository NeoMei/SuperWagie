import { expect, it } from 'vitest';
import { createPluginSource } from './plugin.js';
import { eligibleChatBackups, readProductManagedModels } from './product-managed-models.js';

it('reads only the bounded public SuperWagie product policy without any payer data', async () => {
  const policy = { product_id: 'superwagie', version: 7, managed_models: { chat: ['deepseek-flash', 'backup'], vision: [] } };
  const result = await readProductManagedModels({
    api: 'https://unihub.example',
    fetchImpl: async (url, init) => {
      expect(url.href).toBe('https://unihub.example/v1/products/superwagie/managed-models');
      expect(init.headers).toEqual({ Accept: 'application/json' });
      expect(init.redirect).toBe('error');
      return Response.json(policy);
    },
  });
  expect(result).toEqual(policy);
});

it('keeps an old UniHub response distinct from service failure or bad policy', async () => {
  const read = (response) => readProductManagedModels({ api: 'https://unihub.example', fetchImpl: async () => response });
  await expect(read(new Response(null, { status: 404 }))).resolves.toBeNull();
  await expect(read(new Response(null, { status: 503 }))).rejects.toThrow('platform_managed_model_policy_unavailable');
  await expect(read(Response.json({ product_id: 'other', version: 6, managed_models: { chat: ['other'] } }))).rejects.toThrow();
  await expect(read(Response.json({ product_id: 'superwagie', version: 6, managed_models: { chat: ['bad', 'bad'] } }))).rejects.toThrow();
});

it('retains product order while excluding incompatible or unpriced streaming backups', () => {
  const catalogEntry = (id, { context = 8192, maxOutput = 2048, asset = 'CREDIT/6', input = ['text'], available = true } = {}) => ({
    id, context, max_output: maxOutput, input_modalities: input,
    capability_metadata: { operations: [{
      id: 'chat.completions.create', executable: true, available, transports: ['sse'], public_tariff: { asset },
    }] },
  });
  const request = { model: 'primary', messages: [{ role: 'user', content: 'hello' }], max_tokens: 1000 };
  const catalog = { models: [
    catalogEntry('last'), catalogEntry('bad-funding', { asset: 'CNY/6' }), catalogEntry('short', { context: 1000 }),
    catalogEntry('disabled', { available: false }), catalogEntry('small-output', { maxOutput: 300 }), catalogEntry('first'),
    catalogEntry('outside-policy'), catalogEntry('image', { input: ['image'] }),
  ] };
  const ids = ['bad-funding', 'missing', 'short', 'disabled', 'small-output', 'first', 'last', 'image'];
  expect(eligibleChatBackups(ids, catalog, request, 'chat')).toEqual(['first', 'last']);
  expect(eligibleChatBackups(ids, catalog, request, 'vision')).toEqual(['image']);
});

it('platform-model plugin preserves image_url content parts alongside text parts', async () => {
  const prevProxy = process.env.OPENCHAMBER_UNIHUB_PROXY_URL;
  const prevSend = process.send;
  const origFetch = globalThis.fetch;
  process.env.OPENCHAMBER_UNIHUB_PROXY_URL = 'http://127.0.0.1:41234/proxy';
  process.send = (msg, cb) => {
    if (msg?.type === 'unihub-platform-handshake') {
      queueMicrotask(() => {
        process.emit('message', { type: 'unihub-platform-handshake-ack', nonce: msg.nonce, sessionID: 'ipc-1' });
      });
    }
    cb?.(null);
    return true;
  };
  let prepared = false;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/prepare')) {
      prepared = true;
      const body = JSON.parse(init.body);
      return Response.json({ callID: body.callID, baseURL: 'http://127.0.0.1:41234/proxy/v1' });
    }
    return new Response('{}', { status: 200 });
  };
  try {
    const source = createPluginSource('bootstrap-token', false);
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
    const mod = await import(moduleUrl);
    const hooks = new Map();
    await mod.default.setup({
      session: { hook: async (name, fn) => { hooks.set(name, fn); } },
    });
    const modelReq = hooks.get('model.request');
    const httpReq = hooks.get('http.request');
    const modelEvent = {
      sessionID: 'sess-1',
      agent: 'build',
      kind: 'primary',
      model: { providerID: 'unihub', id: 'vision-model', variant: 'default' },
      headers: {},
    };
    await modelReq(modelEvent);
    expect(prepared).toBe(true);
    const payload = {
      model: 'vision-model',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: 'describe this' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
          { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
        ],
      }],
    };
    const httpEvent = {
      sessionID: 'sess-1',
      agent: 'build',
      kind: 'primary',
      model: { providerID: 'unihub', id: 'vision-model', variant: 'default' },
      request: new Request('http://127.0.0.1:41234/proxy/v1/chat/completions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': modelEvent.headers['idempotency-key'],
        },
        body: JSON.stringify(payload),
      }),
    };
    await httpReq(httpEvent);
    const sent = JSON.parse(await httpEvent.request.text());
    expect(sent.messages[0].content).toEqual([
      { type: 'text', text: 'describe this' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA', detail: 'high' } },
      { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
    ]);
  } finally {
    if (prevProxy === undefined) delete process.env.OPENCHAMBER_UNIHUB_PROXY_URL;
    else process.env.OPENCHAMBER_UNIHUB_PROXY_URL = prevProxy;
    process.send = prevSend;
    globalThis.fetch = origFetch;
  }
});
