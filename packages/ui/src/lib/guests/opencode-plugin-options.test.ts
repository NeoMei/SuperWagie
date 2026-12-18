import { describe, expect, test } from 'bun:test';
import {
  OPENCHAMBER_SDK_API_VERSION,
  OPENCHAMBER_SDK_CHANNEL,
  type GuestMessage,
} from '@openchamber/sdk';

import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { answerGuestMessage } from './host-bridge';
import { parseGuestCatalogJson } from './parse';

class MockEventSource {
  static CLOSED = 2;
  static instances: MockEventSource[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public readonly url: string) {
    MockEventSource.instances.push(this);
  }
  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

describe('UI guest OpenCode plugin options', () => {
  test('parses opencodePluginOptions alongside opencodePlugin: true and keeps row when options are malformed', () => {
    const valid = parseGuestCatalogJson(JSON.stringify({
      guests: [{
        id: 'teapot-tools',
        name: 'Teapot Tools',
        icon: 'cup',
        opencodePlugin: true,
        opencodePluginOptions: [
          { id: 'tone', label: 'Tone', type: 'select', default: 'concise', choices: [{ value: 'concise', label: 'Concise' }] },
          { id: 'apiKey', label: 'API Key', type: 'string', secret: true },
        ],
        capabilities: { requested: ['opencodePlugin'], granted: ['opencodePlugin'] },
      }],
    }));
    expect(valid?.guests).toHaveLength(1);
    expect(valid?.guests[0]?.opencodePlugin).toBe(true);
    expect(valid?.guests[0]?.opencodePluginOptions).toHaveLength(2);

    const malformedOptions = parseGuestCatalogJson(JSON.stringify({
      guests: [{
        id: 'teapot-tools',
        name: 'Teapot Tools',
        icon: 'cup',
        opencodePlugin: true,
        opencodePluginOptions: [{ id: 'bad', type: 'invalid-type' }],
        capabilities: { requested: ['opencodePlugin'], granted: ['opencodePlugin'] },
      }],
    }));
    expect(malformedOptions?.guests).toHaveLength(1);
    expect(malformedOptions?.guests[0]?.opencodePlugin).toBe(true);
    expect(malformedOptions?.guests[0]?.opencodePluginOptions).toBeUndefined();
  });

  test('routes opencode-plugin-options-get and set in host-bridge and dispatches SSE change events', async () => {
    // SAFETY: these tests only exercise the optional opencode plugin options callbacks on HostBridgeEffects.
    const baseEffects = {} as Parameters<typeof answerGuestMessage>[1];
    const getMessage: GuestMessage = {
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'opencode-plugin-options-get',
      id: 'm1',
    };
    const setMessage: GuestMessage = {
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'opencode-plugin-options-set',
      id: 'm2',
      payload: { options: { tone: 'detailed' }, unset: ['apiKey'] },
    };

    const unsupportedGet = await answerGuestMessage(getMessage, baseEffects);
    expect(unsupportedGet).toMatchObject({ type: 'result', id: 'm1', ok: false, code: 'UNSUPPORTED' });

    const supportedGet = await answerGuestMessage(getMessage, {
      ...baseEffects,
      getOpenCodePluginOptions: async () => ({
        ok: true,
        result: { kind: 'opencode-plugin-options', options: { tone: 'concise' }, secretsSet: ['apiKey'] },
      }),
    });
    expect(supportedGet).toMatchObject({
      type: 'result',
      id: 'm1',
      ok: true,
      payload: { kind: 'opencode-plugin-options', options: { tone: 'concise' }, secretsSet: ['apiKey'] },
    });

    const supportedSet = await answerGuestMessage(setMessage, {
      ...baseEffects,
      setOpenCodePluginOptions: async (update) => ({
        ok: true,
        result: { kind: 'opencode-plugin-options', options: update.options ?? {}, secretsSet: [], applied: true },
      }),
    });
    expect(supportedSet).toMatchObject({
      type: 'result',
      id: 'm2',
      ok: true,
      payload: { kind: 'opencode-plugin-options', options: { tone: 'detailed' }, secretsSet: [], applied: true },
    });

    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const previousEventSource = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
    MockEventSource.instances = [];
    Object.defineProperty(globalThis, 'window', {
      value: Object.assign(new EventTarget(), { location: new URL('http://runtime.test') }),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'EventSource', { value: MockEventSource, configurable: true, writable: true });

    const events: string[] = [];
    const unsubscribe = subscribeOpenchamberEvents((event) => {
      if (event.type === 'guest-plugin-options-changed') events.push(event.guestId);
    });
    try {
      MockEventSource.instances.at(-1)?.onmessage?.({
        data: JSON.stringify({ type: 'openchamber:guest-plugin-options-changed', properties: { guestId: 'teapot-tools' } }),
      });
      expect(events).toEqual(['teapot-tools']);
    } finally {
      unsubscribe();
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (previousEventSource) Object.defineProperty(globalThis, 'EventSource', previousEventSource);
      else Reflect.deleteProperty(globalThis, 'EventSource');
    }
  });
});
