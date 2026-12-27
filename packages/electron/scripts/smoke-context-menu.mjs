// Run with Electron on an isolated display/clipboard, not the user's desktop.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import electron, { app, BrowserWindow, clipboard, nativeImage, session } from 'electron';
import contextMenu from 'electron-context-menu';
import {
  contextMenuItems,
  createClipboardMenuHook,
  createCopyLinkMenuHook,
  createPasteAndMatchStyleMenuHook,
} from '../context-menu-clipboard.mjs';
import { createContextMenuLabels } from '../menu-locales.mjs';

const clipboardOnly = process.argv.includes('--clipboard-only');
let stage = 'app readiness';
const profile = mkdtempSync(path.join(os.tmpdir(), 'openchamber-copy-link-'));
app.setPath('userData', profile);
const timeout = setTimeout(() => {
  console.error(`Native context menu check timed out during ${stage}`);
  app.exit(1);
}, 90_000);
app.on('window-all-closed', () => {});

const withTimeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([length, body, checksum]);
};
const makePng = (width, height, colorType, bitDepth, pixels) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};
const rgbRows = (width, height, fill) => Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.alloc(1), fill(width * 3)])));
const solidPng = (width, height) => makePng(width, height, 2, 8, rgbRows(width, height, (length) => Buffer.alloc(length, 0x80)));
const noisyPng = (side) => makePng(side, side, 2, 8, rgbRows(side, side, randomBytes));
const oversizedPng = (side) => makePng(side, side, 0, 1, Buffer.alloc((Math.ceil(side / 8) + 1) * side));
const resources = new Map();
const cookiesSent = [];
const imageServer = http.createServer((request, response) => {
  const resource = resources.get(request.url);
  if (resource) {
    if (request.url === '/photo.png') cookiesSent.push(request.headers.cookie);
    response.writeHead(200, { 'content-type': resource.type, 'cache-control': 'no-store' });
    response.end(resource.body);
    return;
  }
  response.writeHead(404);
  response.end();
});

const exerciseClipboardOnly = async () => {
  const hook = createCopyLinkMenuHook({
    clipboard,
    ClipboardItem: electron.ClipboardItem,
    onError: () => { throw new Error('Native clipboard write failed'); },
  });
  for (const [title, url] of [
    ['Read this', 'https://example.com/a%20b?q=one&x=two#section'],
    ['另一个链接', 'https://example.org/%E2%9C%93#two'],
  ]) {
    const item = new electron.MenuItem({ id: 'copyLink', label: 'Copy link' });
    hook({ copyLink: () => item }, { linkURL: url, linkText: title });
    stage = 'native clipboard write';
    console.log(`Native clipboard check: ${stage}`);
    await item.click();
    stage = 'native clipboard readback';
    console.log(`Native clipboard check: ${stage}`);
    assert.equal(await clipboard.readText(), url);
    if (electron.ClipboardItem) {
      const [entry] = await clipboard.read();
      assert.deepEqual(await entry.getType('electron application/bookmark'), { title, url });
    } else {
      assert.deepEqual(clipboard.readBookmark(), { title, url });
    }
  }
  console.log(`PASS: two native clipboard URL/bookmark writes through the production hook on ${process.platform}, Electron ${process.versions.electron}`);
};

const run = async () => {
  let exitCode = 0;
  try {
    console.log(`Native context menu check: ${stage}`);
    await app.whenReady();
    console.log(`Native context menu check: app ready, Electron ${process.versions.electron}`);
    if (clipboardOnly) {
      await exerciseClipboardOnly();
      return;
    }
    await new Promise((resolve) => imageServer.listen(0, '127.0.0.1', resolve));
    const imageOrigin = `http://127.0.0.1:${imageServer.address().port}`;
    stage = 'context menu window setup';
    const win = new BrowserWindow({ width: 800, height: 500, webPreferences: { sandbox: true } });
    const { labels, apply } = createContextMenuLabels();
    let nextMenu;
    let nextWrite;
    let writes = 0;
    const copyImageReports = [];
    const prepend = createClipboardMenuHook({
      ClipboardItem: electron.ClipboardItem,
      clipboard: {
        write: async (items) => {
          writes += 1;
          await clipboard.write(items);
          nextWrite?.resolve();
        },
      },
      log: { warn: (message, reason) => (message.includes('image') ? copyImageReports.push(reason) : nextWrite?.reject(new Error('Copy link failed'))) },
    });
    const options = {
      window: win,
      labels,
      showInspectElement: true,
      ...contextMenuItems,
      onShow() { nextMenu.resolve(this); },
    };
    let dispose = contextMenu(options);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
      <meta charset="utf-8">
      <p><a id="first" href="https://example.com/a%20b?q=one&amp;x=two#section">Read this</a></p>
      <p><a id="second" href="https://example.org/%E2%9C%93#two">Another link</a></p>
      <p id="plain">Plain text</p>
      <textarea id="field" rows="2"></textarea>
      <div id="editable" contenteditable="true" style="min-height: 2em"></div>
      <img id="image" width="32" height="32" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32'%3E%3Crect width='32' height='32' fill='red'/%3E%3C/svg%3E">
    `)}`);

    const sendRightClick = (point) => {
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'right', clickCount: 1, ...point });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'right', clickCount: 1, ...point });
      return [];
    };
    const openMenu = async (selector, rightClick = sendRightClick) => {
      stage = `native context menu for ${selector}`;
      console.log(`Native context menu check: ${stage}`);
      nextMenu = Promise.withResolvers();
      const point = await win.webContents.executeJavaScript(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      win.focus();
      const pending = rightClick(point);
      const menu = await withTimeout(nextMenu.promise, 8_000, `context menu on ${selector}`);
      menu.closePopup(win);
      await withTimeout(Promise.allSettled(pending), 8_000, `right click on ${selector}`);
      return menu;
    };
    const describe = (menu) => menu.items.map(({ id, label, type, enabled, visible }) => ({ id, label, type, enabled, visible }));

    const baseline = new Map();
    for (const selector of ['#first', '#plain', '#image']) {
      baseline.set(selector, describe(await openMenu(selector)));
    }
    dispose();
    dispose = contextMenu({ ...options, prepend, append: createPasteAndMatchStyleMenuHook() });
    for (const selector of baseline.keys()) {
      assert.deepEqual(describe(await openMenu(selector)), baseline.get(selector));
    }

    for (const [selector, locale, title, url] of [
      ['#first', 'en', 'Read this', 'https://example.com/a%20b?q=one&x=two#section'],
      ['#second', 'de', 'Another link', 'https://example.org/%E2%9C%93#two'],
    ]) {
      apply(locale);
      let nativeSelection;
      if (process.platform === 'linux') {
        // X11 can mirror ordinary clipboard writes to PRIMARY. Preserve the
        // runtime's own writeText semantics instead of restoring selection.
        await clipboard.selection.writeText('previous selection');
        await clipboard.writeText(url);
        nativeSelection = await clipboard.selection.readText();
      }
      await clipboard.writeText('previous clipboard');
      if (process.platform === 'linux') await clipboard.selection.writeText('previous selection');
      const menu = await openMenu(selector);
      assert.equal(menu.items.filter((item) => item.id === 'copyLink').length, 1);
      const item = menu.getMenuItemById('copyLink');
      assert.equal(item.label, labels.copyLink);
      nextWrite = Promise.withResolvers();
      item.click();
      await nextWrite.promise;
      assert.equal(await clipboard.readText(), url);
      if (process.platform === 'linux') {
        assert.equal(await clipboard.selection.readText(), nativeSelection);
      } else if (electron.ClipboardItem) {
        const [entry] = await clipboard.read();
        assert.deepEqual(await entry.getType('electron application/bookmark'), { title, url });
      } else {
        assert.deepEqual(clipboard.readBookmark(), { title, url });
      }
    }
    assert.equal(writes, 2);

    const plainText = 'Some bold words';
    for (const [selector, locale] of [['#field', 'en'], ['#editable', 'zh-CN']]) {
      apply(locale);
      const readTarget = () => win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        return 'value' in el ? el.value : el.innerHTML;
      })()`);
      await win.webContents.executeJavaScript(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if ('value' in el) el.value = ''; else el.textContent = '';
      })()`);
      if (electron.ClipboardItem) {
        await clipboard.write([new electron.ClipboardItem({ 'text/html': '<p>Some <b>bold</b> words</p>', 'text/plain': plainText })]);
        assert.equal(await clipboard.has('text/html'), true);
      } else {
        clipboard.write({ html: '<p>Some <b>bold</b> words</p>', text: plainText });
      }
      const menu = await openMenu(selector);
      assert.equal(menu.items.filter((item) => item.id === 'pasteAndMatchStyle').length, 1);
      const item = menu.getMenuItemById('pasteAndMatchStyle');
      assert.equal(item.label, labels.pasteAndMatchStyle);
      assert.equal(item.visible && item.enabled, true);
      item.click();
      let pasted = '';
      for (let attempt = 0; attempt < 40 && !pasted; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        pasted = await readTarget();
      }
      assert.equal(pasted, plainText, selector);
      assert.doesNotMatch(pasted, /<b>|\*\*/, selector);
    }

    if (electron.ClipboardItem) {
      const frameOrigin = `http://localhost:${imageServer.address().port}`;
      const serve = (pathname, type, body, origin = imageOrigin) => {
        resources.set(pathname, { type, body });
        return `${origin}${pathname}`;
      };
      const escapeAttribute = (value) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
      const dataUrl = (mime, bytes) => `data:${mime};base64,${bytes.toString('base64')}`;
      const imageTag = (source, [width, height]) => `<img src="${source}" width="${width}" height="${height}" style="display:block">`;
      const pngImage = (size) => imageTag(dataUrl('image/png', solidPng(...size)), size);
      const inFrame = (frame, content) => {
        const markup = `<body style="margin:0">${content}</body>`;
        if (frame === 'none') return content;
        if (frame === 'cross-origin') return `<iframe src="${serve('/frame.html', 'text/html', markup, frameOrigin)}"></iframe>`;
        return `<iframe ${frame === 'sandboxed' ? 'sandbox="allow-scripts allow-forms" ' : ''}srcdoc="${escapeAttribute(markup)}"></iframe>`;
      };
      const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
      const copyCases = [
        { id: 'top-level', frame: 'none', content: pngImage, copies: true },
        { id: 'same-process-frame', frame: 'srcdoc', content: pngImage, copies: true },
        { id: 'sandboxed-png', frame: 'sandboxed', content: pngImage, copies: true },
        { id: 'sandboxed-jpeg', frame: 'sandboxed', content: (size) => imageTag(dataUrl('image/jpeg', nativeImage.createFromBuffer(solidPng(...size)).toJPEG(90)), size), copies: true },
        { id: 'sandboxed-http', frame: 'sandboxed', content: (size) => imageTag(serve('/photo.png', 'image/png', solidPng(...size)), size), copies: true },
        { id: 'cross-origin', frame: 'cross-origin', content: pngImage, copies: true },
        { id: 'sandboxed-gif', frame: 'sandboxed', content: (size) => imageTag(dataUrl('image/gif', gif), size), copies: 'unsupported image format' },
        {
          id: 'sandboxed-canvas',
          frame: 'sandboxed',
          content: ([width, height]) => `<canvas width="${width}" height="${height}" style="display:block"></canvas><script>const c = document.querySelector('canvas').getContext('2d'); c.fillStyle = 'teal'; c.fillRect(0, 0, ${width}, ${height});</script>`,
          copies: 'image source unavailable',
        },
        { id: 'sandboxed-large-url', frame: 'sandboxed', content: (size) => imageTag(dataUrl('image/png', noisyPng(800)), size), copies: 'image source unavailable' },
        { id: 'sandboxed-oversized', frame: 'sandboxed', content: (size) => imageTag(dataUrl('image/png', oversizedPng(8200)), size), copies: 'image dimensions too large' },
      ];
      const sizeOf = (index) => [60 + index * 6, 40 + index * 3];
      const cells = copyCases.map(({ id, frame, content }, index) => {
        const [width, height] = sizeOf(index);
        const left = (index % 5) * 130 + 8;
        const top = Math.floor(index / 5) * 90 + 8;
        return `<div id="${id}" style="position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px">${inFrame(frame, content([width, height]))}</div>`;
      });
      await win.loadURL(serve('/page.html', 'text/html', `<!doctype html><meta charset="utf-8"><style>iframe { border: 0; display: block; width: 100%; height: 100% }</style>${cells.join('')}`));

      const devtools = win.webContents.debugger;
      devtools.attach('1.3');
      const devtoolsRightClick = (point) => ['mousePressed', 'mouseReleased'].map((type) => devtools.sendCommand('Input.dispatchMouseEvent', { type, button: 'right', clickCount: 1, ...point }));
      const readClipboardImage = async () => {
        for (const item of await clipboard.read()) {
          const type = item.types.find((candidate) => candidate.startsWith('image/'));
          if (type) {
            const { width, height } = nativeImage.createFromBuffer(Buffer.from(await (await item.getType(type)).arrayBuffer())).getSize();
            return { type, width, height };
          }
        }
        return null;
      };
      const copyImageFrom = async (selector) => {
        await clipboard.writeText('previous clipboard');
        copyImageReports.length = 0;
        (await openMenu(selector, devtoolsRightClick)).getMenuItemById('copyImage').click();
        let image = null;
        for (let attempt = 0; attempt < 40 && !image && !copyImageReports.length; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          image = await readClipboardImage();
        }
        return { image, reports: [...copyImageReports] };
      };

      await session.defaultSession.cookies.set({ url: imageOrigin, name: 'session', value: 'secret' });
      cookiesSent.length = 0;
      await (await session.defaultSession.fetch(`${imageOrigin}/photo.png`, { credentials: 'include' })).arrayBuffer();
      assert.deepEqual(cookiesSent, ['session=secret']);
      cookiesSent.length = 0;
      for (const [index, { id, copies }] of copyCases.entries()) {
        const [width, height] = sizeOf(index);
        const expected = copies === true ? { image: { type: 'image/png', width, height }, reports: [] } : { image: null, reports: [copies] };
        assert.deepEqual(await copyImageFrom(`#${id}`), expected, id);
        if (copies !== true) assert.equal(await clipboard.readText(), 'previous clipboard', id);
      }
      assert.deepEqual(cookiesSent, [undefined]);
      devtools.detach();
    }

    dispose();
    console.log(`PASS: real native menus, visibility/order, live locale, successive URL writes, clipboard formats, Paste and Match Style and Copy Image from sandboxed and cross-origin frames on ${process.platform}, Electron ${process.versions.electron}`);
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    clearTimeout(timeout);
    imageServer.close();
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
    try {
      rmSync(profile, { recursive: true, force: true });
    } finally {
      app.exit(exitCode);
    }
  }
};

// Electron waits for the entry module to evaluate before emitting ready.
void run();
