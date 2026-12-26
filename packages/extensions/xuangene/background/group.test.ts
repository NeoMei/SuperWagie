import { describe, expect, test } from 'bun:test';

import type { JsonRow } from '../shared/json.ts';
import type { DeliveryAck } from './deliveries.ts';
import { ackGroupDeliveryBody, readGroupDeliveries, readGroupEvents, type ServiceGet } from './group.ts';

const jsonBody = (payload: JsonRow) => ({ status: 200, body: JSON.stringify(payload) });

describe('readGroupDeliveries', () => {
  test('parses GET /group/deliveries, keeps rows missing sessionId/injectText, drops rows missing identity', async () => {
    const paths: string[] = [];
    const client: ServiceGet = async (path) => {
      paths.push(path);
      return jsonBody({
        ok: true,
        payload: {
          deliveries: [
            {
              messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1',
              injectText: '协作消息', extra: 'ignored',
            },
            { messageId: 'gmsg-2', workspaceId: 'ws-1', leaseToken: 'lease-2' },
            { workspaceId: 'ws-1', leaseToken: 'lease-3', sessionId: 'ses_3', injectText: 'no id' },
            { messageId: 'gmsg-4', workspaceId: 'ws-1', sessionId: 'ses_4', injectText: 'no lease' },
            'not-a-row',
          ],
        },
      });
    };
    expect(await readGroupDeliveries(client)).toEqual({
      kind: 'ok',
      deliveries: [
        { messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '协作消息' },
        { messageId: 'gmsg-2', workspaceId: 'ws-1', leaseToken: 'lease-2', sessionId: null, injectText: null },
      ],
    });
    expect(paths).toEqual(['/group/deliveries']);
  });

  test('daemon-unavailable/timeout back off; other failures and transport errors skip', async () => {
    for (const code of ['daemon-unavailable', 'cli-timeout']) {
      const client: ServiceGet = async () => jsonBody({ ok: false, code, message: 'x' });
      expect(await readGroupDeliveries(client)).toEqual({ kind: 'backoff' });
    }
    const other: ServiceGet = async () => jsonBody({ ok: false, code: 'server', message: 'x' });
    expect(await readGroupDeliveries(other)).toEqual({ kind: 'skip' });
    const empty: ServiceGet = async () => ({ status: 200, body: '' });
    expect(await readGroupDeliveries(empty)).toEqual({ kind: 'skip' });
    const badJson: ServiceGet = async () => ({ status: 200, body: 'not json' });
    expect(await readGroupDeliveries(badJson)).toEqual({ kind: 'skip' });
    const thrown: ServiceGet = async () => { throw new Error('boom'); };
    expect(await readGroupDeliveries(thrown)).toEqual({ kind: 'skip' });
  });
});

describe('ackGroupDeliveryBody', () => {
  const base = { messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1' };

  test('delivered carries identity/status only', () => {
    const input: DeliveryAck = { ...base, status: 'delivered', code: 'IGNORED', error: 'ignored', retryable: false };
    expect(ackGroupDeliveryBody(input)).toEqual({
      messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'delivered',
    });
  });

  test('failed carries code/error/retryable as provided', () => {
    expect(ackGroupDeliveryBody({ ...base, status: 'failed', retryable: true, code: 'NOT_FOUND' })).toEqual({
      messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: true, code: 'NOT_FOUND',
    });
    expect(ackGroupDeliveryBody({ ...base, status: 'failed', retryable: true, error: 'malformed delivery' })).toEqual({
      messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: true, error: 'malformed delivery',
    });
    expect(ackGroupDeliveryBody({ ...base, status: 'failed', retryable: false, code: 'NOT_OWNED', error: 'not yours' })).toEqual({
      messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: false, code: 'NOT_OWNED', error: 'not yours',
    });
    expect(ackGroupDeliveryBody({ ...base, status: 'failed', retryable: false })).toEqual({
      messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', status: 'failed', retryable: false,
    });
  });
});

describe('readGroupEvents', () => {
  const eventRow = {
    messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '协作消息',
  };

  test('requests /group/events with wait and optional after, parses events through the shared mapper', async () => {
    const paths: string[] = [];
    const client: ServiceGet = async (path) => {
      paths.push(path);
      return jsonBody({ ok: true, cursor: 'g2', events: [eventRow], state: 'ok' });
    };
    const read = readGroupEvents(client, 8000);
    expect(await read('g1')).toEqual({
      kind: 'ok',
      cursor: 'g2',
      events: [{ messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '协作消息' }],
      retryAfterMs: null,
    });
    expect(await read(null)).toEqual({
      kind: 'ok',
      cursor: 'g2',
      events: [{ messageId: 'gmsg-1', workspaceId: 'ws-1', leaseToken: 'lease-1', sessionId: 'ses_1', injectText: '协作消息' }],
      retryAfterMs: null,
    });
    expect(paths).toEqual(['/group/events?wait=8000&after=g1', '/group/events?wait=8000']);
  });

  test('429 maps to retryAfterMs, disabled passes through, transport/network maps to unavailable', async () => {
    const read429 = readGroupEvents(async () => ({
      status: 429,
      body: JSON.stringify({ code: 'busy', retry_after_ms: 1500 }),
    }), 8000);
    expect(await read429('g1')).toEqual({ kind: 'ok', cursor: null, events: [], retryAfterMs: 1500 });

    const read429Empty = readGroupEvents(async () => ({ status: 429, body: '' }), 8000);
    expect(await read429Empty(null)).toEqual({ kind: 'ok', cursor: null, events: [], retryAfterMs: 2000 });

    const readDisabled = readGroupEvents(async () => jsonBody({ ok: true, state: 'disabled', events: [] }), 8000);
    expect(await readDisabled(null)).toEqual({ kind: 'disabled' });

    const readUnavailable = readGroupEvents(async () => jsonBody({ ok: true, state: 'unavailable', events: [] }), 8000);
    expect(await readUnavailable(null)).toEqual({ kind: 'unavailable' });

    const readThrows = readGroupEvents(async () => { throw new Error('network'); }, 8000);
    expect(await readThrows('g1')).toEqual({ kind: 'unavailable' });

    const readMalformed = readGroupEvents(async () => ({ status: 200, body: 'not json' }), 8000);
    expect(await readMalformed('g1')).toEqual({ kind: 'unavailable' });
  });
});
