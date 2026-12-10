import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { editConfiguredImageFromDisk, generateConfiguredImageFromDisk, listUniHubModelsFromDisk, resolveModelBindingFromDisk, submitConfiguredVideoFromDisk, synthesizeConfiguredSpeechFromDisk } from './resolve-cli.js';
import { createModelBootstrapStore } from './bootstrap-store.js';

const cleanups = [];
const fixture = async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'model-cli-reference-'));
  cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  const state = {
    version: 1, revision: 2,
    connections: [{ id: 'native-openai', name: 'Native', providerId: 'openai', protocol: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', credentialSource: { type: 'opencode', providerId: 'openai' } }],
    bindings: [{ purpose: 'image-generation', connectionId: 'native-openai', model: 'fixture-image-model', parameters: {}, verification: { status: 'untested' } }],
  };
  await fs.writeFile(path.join(dataDir, 'model-configuration.json'), JSON.stringify(state));
  let value = { type: 'key', key: 'fixture-cli-private-key' };
  let integrations = [];
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization, directory: request.headers['x-opencode-directory'] });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/credential') return response.end(JSON.stringify({ data: [{ id: 'credential-fixture', integrationID: 'openai', label: 'Fixture', active: true, value }] }));
    if (request.url === '/api/integration') return response.end(JSON.stringify({ data: integrations }));
    response.statusCode = 404;
    response.end('{}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const environment = { OPENCHAMBER_DATA_DIR: dataDir, SUPERWAGIE_MODEL_OPENCODE_URL: `http://127.0.0.1:${server.address().port}`, OPENCODE_PASSWORD: 'fixture-first-password', OPENCODE_SERVER_PASSWORD: 'fixture-second-password' };
  return { dataDir, requests, environment, setValue: (next) => { value = next; }, setIntegrations: (next) => { integrations = next; } };
};
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())); });

describe('bundled model resolver credential source', () => {
  it('routes managed image generation through the private media broker without a supplier key', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'model-cli-managed-image-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(dataDir, 'model-configuration.json'), JSON.stringify({ version: 1, revision: 1,
      connections: [{ id: 'managed', name: 'UniHub', providerId: 'unihub', protocol: 'managed-media', baseUrl: 'https://llmrouter.example.test/platform/v1' }],
      bindings: [{ purpose: 'image-generation', connectionId: 'managed', model: 'qwen-image-2.0', parameters: {}, verification: { status: 'untested' } }],
    }));
    const requests = [];
    const server = http.createServer(async (request, response) => {
      let body = ''; for await (const chunk of request) body += chunk;
      requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ images: [{ data: Buffer.from('fixture-image').toString('base64'), mimeType: 'image/png' }] }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    expect(await resolveModelBindingFromDisk('image-generation', { dataDir, environment: {} })).toBeNull();
    const result = await generateConfiguredImageFromDisk({ prompt: 'slide', expectedModel: 'qwen-image-2.0' }, { dataDir, environment: { OPENCHAMBER_UNIHUB_MODE: 'on', OPENCHAMBER_UNIHUB_PROXY_URL: `http://127.0.0.1:${server.address().port}`, OPENCHAMBER_UNIHUB_PROXY_TOKEN: 'fixture-broker-token' } });
    expect(result.images).toEqual([{ data: Buffer.from('fixture-image').toString('base64'), mimeType: 'image/png' }]);
    expect(requests).toEqual([{ url: '/media/image', authorization: 'Bearer fixture-broker-token', body: { model: 'qwen-image-2.0', prompt: 'slide' } }]);
  });

  it('keeps image editing unavailable until the gateway consumer is complete', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'model-cli-managed-edit-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(dataDir, 'model-configuration.json'), JSON.stringify({ version: 1, revision: 1,
      connections: [{ id: 'managed', name: 'UniHub', providerId: 'unihub', protocol: 'managed-media', baseUrl: 'https://llmrouter.example.test/platform/v1' }],
      bindings: [{ purpose: 'image-editing', connectionId: 'managed', model: 'wanx2.1-imageedit', parameters: {}, verification: { status: 'untested' } }],
    }));
    const requests = [];
    const server = http.createServer(async (request, response) => {
      let body = ''; for await (const chunk of request) body += chunk;
      requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ images: [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }] }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    await expect(editConfiguredImageFromDisk({ callID: 'edit_1', prompt: '替换背景', images: [image], mask: image, expectedModel: 'wanx2.1-imageedit' }, { dataDir, environment: { OPENCHAMBER_UNIHUB_MODE: 'on', OPENCHAMBER_UNIHUB_PROXY_URL: `http://127.0.0.1:${server.address().port}`, OPENCHAMBER_UNIHUB_PROXY_TOKEN: 'fixture-broker-token' } })).rejects.toMatchObject({ code: 'model_configuration_not_connected' });
    expect(requests).toHaveLength(0);
  });

  it('keeps video submission unavailable until task retrieval is complete', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'model-cli-managed-video-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    await fs.writeFile(path.join(dataDir, 'model-configuration.json'), JSON.stringify({ version: 1, revision: 1,
      connections: [{ id: 'managed', name: 'UniHub', providerId: 'unihub', protocol: 'managed-media', baseUrl: 'https://llmrouter.example.test/platform/v1' }],
      bindings: [{ purpose: 'video-generation', connectionId: 'managed', model: 'wan2.6-t2v', parameters: {}, verification: { status: 'untested' } }],
    }));
    const requests = [];
    const server = http.createServer(async (request, response) => {
      let body = ''; for await (const chunk of request) body += chunk;
      requests.push({ url: request.url, authorization: request.headers.authorization, body: JSON.parse(body) });
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ taskId: 'video-task-1' }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => server.close(resolve)));
    await expect(submitConfiguredVideoFromDisk({ callID: 'video_fixture', prompt: '橘猫', seconds: 5, size: '1280*720', expectedModel: 'wan2.6-t2v' }, { dataDir, environment: { OPENCHAMBER_UNIHUB_MODE: 'on', OPENCHAMBER_UNIHUB_PROXY_URL: `http://127.0.0.1:${server.address().port}`, OPENCHAMBER_UNIHUB_PROXY_TOKEN: 'fixture-broker-token' } })).rejects.toMatchObject({ code: 'model_configuration_not_connected' });
    expect(requests).toHaveLength(0);
  });

  it('uses the official SDK with injected loopback endpoint and password precedence, scoped to this working directory', async () => {
    const { environment, requests, setValue } = await fixture();
    expect((await resolveModelBindingFromDisk('image-generation', { environment })).apiKey).toBe('fixture-cli-private-key');
    expect(requests.map((request) => request.url).sort()).toEqual(['/api/credential', '/api/integration']);
    for (const request of requests) expect(request.authorization).toBe(`Basic ${Buffer.from('opencode:fixture-first-password').toString('base64')}`);
    expect(requests.find((request) => request.url === '/api/integration').directory).toBe(encodeURIComponent(process.cwd()));
    setValue({ type: 'key', key: 'fixture-rotated-cli-key' });
    expect((await resolveModelBindingFromDisk('image-generation', { environment })).apiKey).toBe('fixture-rotated-cli-key');
    setValue({ type: 'oauth', methodID: 'browser', access: 'never-use-oauth', refresh: 'private-refresh', expires: Date.now() + 60000 });
    await expect(resolveModelBindingFromDisk('image-generation', { environment })).rejects.toMatchObject({ code: 'model_configuration_credential_missing' });
  });
  it('supports inherited native environment keys but lets a stored OAuth selection exclude them', async () => {
    const { environment, setValue, setIntegrations } = await fixture();
    setIntegrations([{ id: 'openai', connections: [{ type: 'env', name: 'OPENAI_API_KEY' }] }]);
    const nativeEnvironment = { ...environment, OPENAI_API_KEY: 'fixture-environment-key' };
    setValue({ type: 'key', key: 'stored-wins' });
    expect((await resolveModelBindingFromDisk('image-generation', { environment: nativeEnvironment })).apiKey).toBe('stored-wins');
    setValue({ type: 'oauth', methodID: 'browser', access: 'never-use-oauth', refresh: 'private-refresh', expires: Date.now() + 60000 });
    await expect(resolveModelBindingFromDisk('image-generation', { environment: nativeEnvironment })).rejects.toMatchObject({ code: 'model_configuration_credential_missing' });
  });
  it('refuses unavailable and remote injected endpoints without sending a password to them', async () => {
    const { environment, requests } = await fixture();
    for (const value of [undefined, 'https://remote.example.test', 'http://127.0.0.1:1234/path', 'http://user:password@127.0.0.1:1234']) {
      await expect(resolveModelBindingFromDisk('image-generation', { environment: { ...environment, SUPERWAGIE_MODEL_OPENCODE_URL: value } })).rejects.toMatchObject({ code: 'model_configuration_credential_unavailable' });
    }
    expect(requests).toHaveLength(0);
  });

  it('hides third-party connections in UniHub device-account mode and resolves only platform connections', async () => {
    const { environment } = await fixture();
    expect(await resolveModelBindingFromDisk('image-generation', {
      environment: { ...environment, OPENCHAMBER_UNIHUB_MODE: 'device' },
    })).toBeNull();
  });

  it('lists active UniHub models without secrets and resolves superwagie chat bindings for skills', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'model-cli-unihub-summary-'));
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
    const store = createModelBootstrapStore({ dataDir });
    const secret = await store.putSecret('uh_live_superwagie_skill_secret_1234');
    await fs.writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ defaultModel: 'superwagie/qwen3.7-plus' }));
    await fs.writeFile(path.join(dataDir, 'model-configuration.json'), JSON.stringify({
      version: 1,
      revision: 3,
      connections: [{
        id: 'superwagie',
        name: 'SuperWagie',
        providerId: 'superwagie',
        protocol: 'openai-compatible',
        baseUrl: 'https://llmrouter.quukk.com/v1',
        credentialSource: { type: 'model-bootstrap', providerId: 'superwagie', ref: secret.ref },
      }],
      bindings: [{
        purpose: 'image-generation',
        connectionId: 'superwagie',
        model: 'doubao-seedream-5-5-261028',
        parameters: {},
        verification: { status: 'verified' },
      }],
    }));

    const environment = { OPENCHAMBER_DATA_DIR: dataDir, OPENCHAMBER_UNIHUB_MODE: 'device' };
    const summary = await listUniHubModelsFromDisk({ dataDir, environment });
    expect(summary).toEqual({
      unified: true,
      providerId: 'superwagie',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      bindings: {
        chat: { model: 'qwen3.7-plus', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
        'image-generation': { model: 'doubao-seedream-5-5-261028', protocol: 'openai-compatible', baseUrl: 'https://llmrouter.quukk.com/v1' },
      },
    });
    expect(JSON.stringify(summary)).not.toContain('uh_live_');

    const chatBinding = await resolveModelBindingFromDisk('chat', { dataDir, environment, supportedProtocols: ['openai-compatible'] });
    expect(chatBinding).toMatchObject({
      purpose: 'chat',
      providerId: 'superwagie',
      protocol: 'openai-compatible',
      baseUrl: 'https://llmrouter.quukk.com/v1',
      model: 'qwen3.7-plus',
      apiKey: 'uh_live_superwagie_skill_secret_1234',
    });
  });
});
