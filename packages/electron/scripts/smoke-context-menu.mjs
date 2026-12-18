// Run with Electron on an isolated display/clipboard, not the user's desktop.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import electron, { app, BrowserWindow, clipboard } from 'electron';
import contextMenu from 'electron-context-menu';
import { contextMenuItems, createCopyLinkMenuHook, createPasteAndMatchStyleMenuHook } from '../context-menu-clipboard.mjs';
import { createContextMenuLabels } from '../menu-locales.mjs';

const clipboardOnly = process.argv.includes('--clipboard-only');
let stage = 'app readiness';
const profile = mkdtempSync(path.join(os.tmpdir(), 'openchamber-copy-link-'));
app.setPath('userData', profile);
const timeout = setTimeout(() => {
  console.error(`Native context menu check timed out during ${stage}`);
  app.exit(1);
}, 20_000);
app.on('window-all-closed', () => {});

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
    stage = 'context menu window setup';
    const win = new BrowserWindow({ width: 800, height: 500, webPreferences: { sandbox: true } });
    const { labels, apply } = createContextMenuLabels();
    let nextMenu;
    let nextWrite;
    let writes = 0;
    const hook = createCopyLinkMenuHook({
      ClipboardItem: electron.ClipboardItem,
      clipboard: {
        write: async (items) => {
          writes += 1;
          await clipboard.write(items);
          nextWrite.resolve();
        },
      },
      onError: () => nextWrite.reject(new Error('Copy link failed')),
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

    const openMenu = async (selector) => {
      stage = `native context menu for ${selector}`;
      console.log(`Native context menu check: ${stage}`);
      nextMenu = Promise.withResolvers();
      const point = await win.webContents.executeJavaScript(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      })()`);
      win.focus();
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'right', clickCount: 1, ...point });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'right', clickCount: 1, ...point });
      const menu = await nextMenu.promise;
      menu.closePopup(win);
      return menu;
    };
    const describe = (menu) => menu.items.map(({ id, label, type, enabled, visible }) => ({ id, label, type, enabled, visible }));

    const baseline = new Map();
    for (const selector of ['#first', '#plain', '#image']) {
      baseline.set(selector, describe(await openMenu(selector)));
    }
    dispose();
    dispose = contextMenu({ ...options, prepend: hook, append: createPasteAndMatchStyleMenuHook() });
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

    dispose();
    console.log(`PASS: real native menus, visibility/order, live locale, successive URL writes, clipboard formats and Paste and Match Style on ${process.platform}, Electron ${process.versions.electron}`);
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    clearTimeout(timeout);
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
