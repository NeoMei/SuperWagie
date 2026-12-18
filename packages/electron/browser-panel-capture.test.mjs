import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createBrowserPanelCapture } from './browser-panel-capture.mjs';

test('full viewport capture selects CDP and returns the measured JPEG dimensions', async () => {
  const fullImage = Buffer.from('full-viewport').toString('base64');
  const debuggerSession = new EventEmitter();
  debuggerSession.isAttached = () => true;
  debuggerSession.sendCommand = async (method, params) => {
    if (method === 'Page.getLayoutMetrics') {
      return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1440, clientHeight: 900 } };
    }
    if (method === 'Page.captureScreenshot') {
      assert.equal(params.captureBeyondViewport, true);
      assert.deepEqual(params.clip, { x: 0, y: 0, width: 1440, height: 900, scale: 1 });
      return { data: fullImage };
    }
    return {};
  };
  const contents = {
    debugger: debuggerSession,
    capturePage: async () => ({
      isEmpty: () => false,
      toJPEG: () => Buffer.from('clipped-viewport'),
      getSize: () => ({ width: 820, height: 900 }),
    }),
  };
  const capture = createBrowserPanelCapture({
    measureCapture: (data) => {
      assert.equal(data, fullImage);
      return { width: 2880, height: 1800 };
    },
  });
  assert.deepEqual(await capture.captureViewport(contents, true), {
    mime: 'image/jpeg', base64: fullImage, width: 2880, height: 1800,
  });
  assert.deepEqual(await capture.captureViewport(contents), {
    mime: 'image/jpeg', base64: Buffer.from('clipped-viewport').toString('base64'), width: 820, height: 900,
  });
});

test('attaches and detaches the debugger when capturing a page without an active session', async () => {
  const fullImage = Buffer.from('full-viewport').toString('base64');
  let attached = false;
  let attachCount = 0;
  let detachCount = 0;
  const debuggerSession = new EventEmitter();
  debuggerSession.isAttached = () => attached;
  debuggerSession.attach = (version) => {
    assert.equal(version, '1.3');
    attached = true;
    attachCount += 1;
  };
  debuggerSession.detach = () => {
    attached = false;
    detachCount += 1;
  };
  debuggerSession.sendCommand = async (method) => {
    if (method === 'Page.getLayoutMetrics') {
      return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 390, clientHeight: 844 } };
    }
    if (method === 'Page.captureScreenshot') {
      return { data: fullImage };
    }
    return {};
  };
  const contents = {
    debugger: debuggerSession,
    capturePage: async () => { throw new Error('UnknownVizError'); },
  };
  const capture = createBrowserPanelCapture({
    measureCapture: () => ({ width: 780, height: 1688 }),
  });
  assert.deepEqual(await capture.captureViewport(contents, true), {
    mime: 'image/jpeg', base64: fullImage, width: 780, height: 1688,
  });
  assert.equal(attachCount, 1);
  assert.equal(detachCount, 1);

  assert.deepEqual(await capture.captureViewport(contents), {
    mime: 'image/jpeg', base64: fullImage, width: 390, height: 844,
  });
  assert.equal(attachCount, 2);
  assert.equal(detachCount, 2);
});
