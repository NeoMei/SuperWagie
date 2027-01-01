import { createServer } from 'node:http';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { runtimeFetch } from './runtime-fetch';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from './runtime-url';
import { containsSuperBotsInvite, submitSuperBotsInvite } from './superBotsInvite';
import { createChatDraftIdentity, readChatDraft, writeChatDraft } from './chatDraftPersistence';

const prompt = (url: string) => [
  '请将你自己接入 SuperBots，用于客服接待。',
  '打开下方的一次性邀请，按接入说明以当前 Agent 身份连接，配合完成连接测试和能力测试。',
  url,
  '仅使用测试数据，不读取客户资料，不发送消息。请返回接入结果。若不支持连接，请说明原因。',
].join('\n');
const url = 'https://service.invalid/join/demo_123';
const invite = prompt(url);

describe('SuperBots Web invitation', () => {
  test('keeps normal questions, previews and unrelated URLs out of the claim path', () => {
    for (const text of ['What is SuperBots?', url, 'Discuss SuperBots /join/ links', '']) {
      expect(containsSuperBotsInvite(text)).toBe(false);
    }
    expect(containsSuperBotsInvite(invite)).toBe(true);
    expect(containsSuperBotsInvite(invite + '\nExtra command')).toBe(true);
  });

  test('keeps one-time invitations out of persisted drafts, including a partial paste', () => {
    const identity = createChatDraftIdentity('web', '/project', 'thread');
    writeChatDraft(identity, 'ordinary draft', []);
    expect(readChatDraft(identity).text).toBe('ordinary draft');
    writeChatDraft(identity, invite, ['file']);
    expect(readChatDraft(identity).text).toBe('');
    writeChatDraft(identity, invite.split('\n').slice(0, 3).join('\n'), []);
    expect(readChatDraft(identity).text).toBe('');
  });

  test('posts only the local selection and invite coordinates to the current runtime', async () => {
    const calls: string[] = [];
    const server = createServer(async (request, response) => {
      const chunks = [];
      for await (const part of request) chunks.push(part);
      calls.push([request.method, request.url, Buffer.concat(chunks).toString()].join(' '));
      response.writeHead(202, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ state: 'claimed' }));
    });
    const previous = getRuntimeUrlResolver();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = z.object({ port: z.int().positive() }).parse(server.address());
      configureRuntimeUrlResolver({ apiBaseUrl: 'http://127.0.0.1:' + address.port });
      const result = await submitSuperBotsInvite(invite.replaceAll('\n', '\r\n'), 'advisor', runtimeFetch);
      expect(result).toBe('claimed');
      expect(calls).toEqual(['POST /api/openchamber/superbots/claim {"origin":"https://service.invalid","inviteId":"demo_123","agent":"advisor"}']);
    } finally {
      setRuntimeUrlResolver(previous);
      server.closeAllConnections();
      server.close();
    }
  });

  test('rejects ambiguous, modified or unsafe invitations before any request', async () => {
    let calls = 0;
    const refused = async () => { calls++; return new Response(null, { status: 403 }); };
    for (const text of [
      url, invite + '\nExtra command', invite + '\n' + invite, invite.replace('客服', '营销'),
      prompt('http://service.invalid/join/id'), prompt(url + '?key=value'), prompt(url + '#fragment'),
      prompt('https://local@service.invalid/join/id'), prompt('https://service.invalid/join/../join/other'),
      prompt('https://service.invalid/join/ab%20cd'), prompt('https://service.invalid/join/' + 'a'.repeat(129)),
      prompt('file:///join/demo'), prompt('invalid'),
    ]) {
      expect(await submitSuperBotsInvite(text, 'advisor', refused)).toBe('invalid');
    }
    expect(await submitSuperBotsInvite(invite, '', refused)).toBe('invalid');
    expect(calls).toBe(0);
  });

  test('accepts only a precise acknowledgement and does not retry on failure', async () => {
    for (const response of [
      new Response(null, { status: 503 }), Response.json({ state: 'claimed' }),
      Response.json({ state: 'registered' }, { status: 202 }), new Response('invalid', { status: 202 }),
    ]) {
      let calls = 0;
      expect(await submitSuperBotsInvite(invite, 'advisor', async () => {
        calls++;
        return response;
      })).toBe('unavailable');
      expect(calls).toBe(1);
    }
    expect(await submitSuperBotsInvite(invite, 'advisor', async () => { throw new Error('lost'); })).toBe('unavailable');
  });
});
