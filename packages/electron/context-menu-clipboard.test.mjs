import assert from 'node:assert/strict';
import test from 'node:test';
import { contextMenuItems, createCopyLinkMenuHook, createPasteAndMatchStyleMenuHook } from './context-menu-clipboard.mjs';
import { CONTEXT_MENU_LABEL_DICTIONARIES } from './menu-locales.mjs';

class TestClipboardItem {
  constructor(data) {
    this.data = data;
  }
}

test('each menu copies its own destination and bookmark in one awaited write', async () => {
  const writes = [];
  const pending = Promise.withResolvers();
  const hook = createCopyLinkMenuHook({
    clipboard: { write: (items) => { writes.push(items); return pending.promise; } },
    ClipboardItem: TestClipboardItem,
    onError: () => assert.fail('unexpected copy failure'),
  });
  const first = {};
  const second = {};
  const properties = { linkURL: 'https://example.com/a%20b?q=one&x=two#section', linkText: 'Read this' };
  assert.deepEqual(hook({ copyLink: () => first }, properties), []);
  hook({ copyLink: () => second }, { linkURL: 'https://example.org/', linkText: 'Another link' });

  let settled = false;
  const copy = first.click().then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.deepEqual(writes, [[new TestClipboardItem({
    'text/plain': properties.linkURL,
    'electron application/bookmark': { title: 'Read this', url: properties.linkURL },
  })]]);
  pending.resolve();
  await copy;
  await second.click();
  assert.equal(writes.length, 2);
  assert.equal(writes[1][0].data['text/plain'], 'https://example.org/');
});

for (const failure of ['construct', 'write', 'reject']) {
  test(`handles ${failure} failure once without exposing clipboard data`, async () => {
    const error = new Error('private clipboard URL');
    const reports = [];
    const item = {};
    const hook = createCopyLinkMenuHook({
      clipboard: {
        write: () => {
          if (failure === 'write') throw error;
          return Promise.reject(error);
        },
      },
      ClipboardItem: failure === 'construct' ? class {
        constructor() { throw error; }
      } : TestClipboardItem,
      onError: (...args) => reports.push(args),
    });
    hook({ copyLink: () => item }, { linkURL: 'https://example.com/private', linkText: 'Private' });
    await item.click();
    assert.deepEqual(reports, [[]]);
  });
}

test('Electron 43 copies the destination and bookmark with the object write API', async () => {
  const writes = [];
  const item = {};
  const hook = createCopyLinkMenuHook({
    clipboard: { write: (payload) => writes.push(payload) },
    onError: () => assert.fail('unexpected legacy copy failure'),
  });
  hook({ copyLink: () => item }, {
    linkURL: 'https://example.com/monterey?q=one&x=two#section',
    linkText: 'Monterey link',
  });

  await item.click();

  assert.deepEqual(writes, [{
    text: 'https://example.com/monterey?q=one&x=two#section',
    bookmark: 'Monterey link',
  }]);
});

test('the context menu offers Paste and Match Style, the plain-text paste for formatted clipboards', () => {
  assert.equal(contextMenuItems.showPasteAndMatchStyle, true);
});

test('every other locale labels it in its own words, not in English and not as plain Paste', () => {
  const english = 'Paste and Match Style';
  assert.equal(CONTEXT_MENU_LABEL_DICTIONARIES.en.pasteAndMatchStyle, 'Paste and &Match Style');
  assert.equal(CONTEXT_MENU_LABEL_DICTIONARIES['zh-CN'].pasteAndMatchStyle, '粘贴并匹配样式');
  for (const locale of Object.keys(CONTEXT_MENU_LABEL_DICTIONARIES).filter((entry) => entry !== 'en')) {
    const { paste, pasteAndMatchStyle } = CONTEXT_MENU_LABEL_DICTIONARIES[locale];
    assert.ok(pasteAndMatchStyle, `${locale} has a label`);
    assert.notEqual(pasteAndMatchStyle, english, `${locale} still has the English label`);
    assert.notEqual(pasteAndMatchStyle, paste, `${locale} label equals plain Paste`);
  }
});

test('fallback Paste and Match Style hook adds an editable item only when electron-context-menu lacks a native one', () => {
  const hook = createPasteAndMatchStyleMenuHook();
  let calls = 0;
  const win = { webContents: { pasteAndMatchStyle: () => { calls += 1; } } };

  assert.deepEqual(hook({}, { isEditable: false, editFlags: { canPaste: true } }, win), []);
  assert.deepEqual(hook({ pasteAndMatchStyle: () => ({}) }, { isEditable: true, editFlags: { canPaste: true } }, win), []);

  const disabled = hook({}, { isEditable: true, editFlags: { canPaste: false } }, win);
  assert.equal(disabled.length, 1);
  assert.equal(disabled[0].id, 'pasteAndMatchStyle');
  assert.equal(disabled[0].enabled, false);
  assert.equal(disabled[0].visible, true);

  const [item] = hook({}, { isEditable: true, editFlags: { canPaste: true } }, win);
  assert.equal(item.id, 'pasteAndMatchStyle');
  assert.equal(item.enabled, true);
  item.click();
  assert.equal(calls, 1);
});
