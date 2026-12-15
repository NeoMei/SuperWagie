import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { hostMessage, location } from './hostMessage.fixture';

describe('VS Code webview bridge requests', () => {
  test('announces the document once before requests and skips already aborted requests', async () => {
    const originalWindow = globalThis.window;
    const originalAcquire = (globalThis as typeof globalThis & { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
    type PostedBridgeMessage = { id?: string; type?: string; payload?: { streamId?: string; value?: number } };
    const messages: PostedBridgeMessage[] = [];

    try {
      const fakeWindow = Object.assign(new EventTarget(), { location });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: fakeWindow,
      });
      Object.defineProperty(globalThis, 'acquireVsCodeApi', {
        configurable: true,
        value: () => ({
          postMessage: (message: PostedBridgeMessage) => messages.push(message),
          getState: () => undefined,
          setState: () => undefined,
        }),
      });

      const { onCommand, onThemeChange, postBridgeNotification, sendBridgeMessage, sendBridgeMessageWithOptions, startSseProxy } = await import('./bridge');
      const controller = new AbortController();
      controller.abort();

      const result = await Promise.race([
        sendBridgeMessageWithOptions('api:proxy', undefined, { signal: controller.signal }).then(
          () => 'resolved',
          (error: unknown) => error,
        ),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 20)),
      ]);

      assert.ok(result instanceof DOMException);
      assert.equal(result.name, 'AbortError');
      assert.equal(messages.length, 0);

      const startPromise = startSseProxy({ path: '/api/event', streamId: 'sse_webview_1_1' });
      assert.deepEqual(messages[0], { type: 'webview:ready' });
      const request = messages[1] as { id: string; payload?: { streamId?: string } };
      assert.equal(request.payload?.streamId, 'sse_webview_1_1');
      fakeWindow.dispatchEvent(hostMessage({
        id: request.id,
        type: 'api:sse:start',
        success: true,
        data: { status: 200, headers: {}, streamId: 'sse_webview_1_1' },
      }, [fakeWindow]));
      assert.equal((await startPromise).streamId, 'sse_webview_1_1');
      assert.equal(messages.length, 2);
      postBridgeNotification('test:notification', { value: 1 });
      assert.deepEqual(messages.slice(2), [{ type: 'test:notification', payload: { value: 1 } }]);

      const received: unknown[] = [];
      const offCommand = onCommand('test', (value) => received.push(value));
      const offTheme = onThemeChange((value) => received.push(value));
      const pending = sendBridgeMessage('test:read');
      const readRequest = messages.at(-1);
      assert.ok(readRequest?.id);
      const forgedResponse = { id: readRequest.id, success: true, data: 'child', _msgId: 'child' };
      const command = { type: 'command', command: 'test', payload: 'command' };
      const theme = { type: 'themeChange', theme: 'dark' };
      const count = messages.length;
      for (const data of [command, theme, forgedResponse]) {
        fakeWindow.dispatchEvent(hostMessage(data, []));
        fakeWindow.dispatchEvent(hostMessage(data, null));
        fakeWindow.dispatchEvent(hostMessage(data, [fakeWindow], 'null'));
        fakeWindow.dispatchEvent(hostMessage(data, fakeWindow, 'https://other.example'));
      }
      assert.deepEqual(received, []);
      assert.equal(messages.length, count);
      fakeWindow.dispatchEvent(hostMessage(command, [fakeWindow]));
      fakeWindow.dispatchEvent(hostMessage(theme, fakeWindow));
      fakeWindow.dispatchEvent(hostMessage({ id: readRequest.id, success: true, data: 'host' }, fakeWindow));
      assert.equal(await pending, 'host');
      assert.deepEqual(received, ['command', 'dark']);
      offCommand();
      offTheme();
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
      Object.defineProperty(globalThis, 'acquireVsCodeApi', { configurable: true, value: originalAcquire });
    }
  });
});
