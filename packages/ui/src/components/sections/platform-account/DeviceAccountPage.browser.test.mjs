import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createBrowserFixture } from '../../../../../../scripts/perf/browser-test-fixture.mjs';
import { wait } from '../../../../../../scripts/perf/cdp.mjs';

test('device store shows single-term and recurring prices, funds seats and recovers the original debit', { timeout: 120_000 }, async t => {
  const { directory, run } = createBrowserFixture(t, 'device-account');
  writeFileSync(path.join(directory, 'index.html'), '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/fixture.tsx"></script>');
  writeFileSync(path.join(directory, 'fixture.tsx'), `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import '@/index.css';
    import { I18nProvider, useI18nStore } from '@/lib/i18n';
    import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
    import { createWebAPIs } from '@web/api/index';
    import { SidebarFooter } from '@/components/session/sidebar/shell/SidebarFooter';
    import { DeviceAccountContext } from '@/components/auth/platformServicesContext';
    import { notifyPlatformAccountState } from '@/lib/platformAccount';
    import { getRuntimeKey } from '@/lib/runtime-switch';
    window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron' };
    window.__OPENCHAMBER_DESKTOP__ = {
      openExternal: async url => sessionStorage.setItem('unexpectedOpen', url),
      invoke: async command => {
        if (command.startsWith('desktop_open_')) sessionStorage.setItem('unexpectedOpen', command);
        return null;
      },
    };
    window.changeAccount = user => notifyPlatformAccountState({ status: 'signed-in', user, deviceAccount: true,
      expiresAt: new Date(Date.now() + 60000).toISOString() }, getRuntimeKey());
    window.setLocale = locale => useI18nStore.getState().setLocale(locale);
    window.setLocale('en');
    createRoot(document.getElementById('root')).render(<RuntimeAPIContext.Provider value={createWebAPIs()}><I18nProvider>
      <DeviceAccountContext.Provider value={true}><SidebarFooter showUpdateButton={false} onOpenAbout={() => {}} onOpenSettings={() => {}} onOpenShortcuts={() => {}} /></DeviceAccountContext.Provider>
    </I18nProvider></RuntimeAPIContext.Provider>);
  `);
  const user = { id: randomUUID(), name: 'Fixture buyer', email: 'buyer@example.test' };
  const account = { id: randomUUID(), name: 'Fixture team', kind: 'enterprise', canPurchase: true, canRecharge: true };
  const store = {
    user, account, appId: randomUUID(), currency: 'CNY',
    catalog: { versionId: randomUUID(), cards: [{ tierId: 'team', tierRank: 10, productType: 'membership',
      rule: { priceMinor: 150, recurringPriceMinor: 100, baseCredits: 500, billingCycle: 'monthly' },
      display: { name: 'Fixture seat', description: 'Seat subscription', benefits: ['Per-seat monthly grant', 'Published model access'] } }] },
    credits: null, memberships: [], orders: [], topups: [], providers: ['wechat'], errors: ['credits'],
    wallet: { availableMinor: '200', arrearsMinor: '0', frozenReason: null },
  };
  const teamCatalog = store.catalog;
  const pro = { tierId: 'pro_monthly', tierRank: 20, productType: 'membership',
    rule: { priceMinor: 9900, recurringPriceMinor: 7000, billingCycle: 'monthly', baseCredits: 2000, bonusCredits: 2000 },
    display: { name: 'Pro', description: '', benefits: [] } };
  const pack = { tierId: 'pack', tierRank: 90, productType: 'credit_pack',
    rule: { priceMinor: 5000, packCredits: 1000, packEligibility: 'any_user' }, display: { name: 'Pack', description: '', benefits: [] } };
  store.account = { ...account, id: randomUUID(), name: 'Personal', kind: 'personal' };
  store.wallet.availableMinor = '9900';
  store.catalog = { versionId: randomUUID(), cards: [
    pro, { ...pro, tierId: 'pro_yearly', rule: { ...pro.rule, billingCycle: 'yearly', priceMinor: 84000, recurringPriceMinor: 67200 },
      display: { ...pro.display, name: 'Pro Annual' } },
    { ...pro, tierId: 'legacy', rule: { priceMinor: 1200, baseCredits: 500, billingCycle: 'monthly' }, display: { ...pro.display, name: 'Legacy' } },
    { ...pack, rule: { ...pack.rule, validMonths: 1 } },
    ...['Max', 'Ultra'].map(name => ({ ...pro, tierId: name.toLowerCase(), display: { ...pro.display, name } })),
    { ...pack, tierId: 'legacy_pack', rule: { ...pack.rule, validDays: 31 }, display: { ...pack.display, name: 'Day pack' } },
  ] };
  store.orders = [{ id: randomUUID(), orderNo: 'PACK-1', orderType: 'credit_pack', name: 'Pack', paidMinor: '5000', refundedMinor: '0',
    grantStatus: 'pending', createdAt: new Date().toISOString() }];
  const paths = [];
  const checkoutBodies = [];
  const proPurchases = [];
  const quoteModes = [];
  const oldSubscriptionId = randomUUID();
  const profile = { id: user.id, username: 'fixture-buyer', displayName: user.name, email: user.email, avatarAvailable: false, version: '1' };
  const apiKeys = [];
  let keySetupState = {
    accountId: store.account.id,
    enterpriseMode: false,
    mode: 'managed',
    fundingMode: 'credits',
    nativeCredits: { ready: true },
    activation: {
      operationId: 'device-op-1',
      fundingMode: 'credits',
      pricingSource: 'llmrouter_native_credit',
      status: 'unknown',
      stage: 'test',
      key: { id: randomUUID(), last4: 'A9z7', createdAt: new Date().toISOString(), expiresAt: null },
      modelId: 'deepseek-v4-flash',
      connectionId: 'account-key-device-op-1',
      providerId: 'superwagie-account-device-op-1',
      test: null,
      testRunId: null,
      tests: [
        { id: 'account-chat', purpose: 'agent', modelId: 'deepseek-v4-flash', status: 'queued', applied: true, testedAt: null, errorCode: null },
        { id: 'purpose:embedding', purpose: 'embedding', modelId: 'text-embedding-v4', status: 'queued', applied: true, testedAt: null, errorCode: null },
      ],
      errorCode: null,
      actions: ['retest'],
    },
  };
  let payment;
  const api = { name: 'device-api-fixture', configureServer(server) {
    server.middlewares.use('/api/model-configuration/bootstrap/account-key', async (req, res) => {
      res.setHeader('content-type', 'application/json');
      const send = value => res.end(JSON.stringify(value));
      keySetupState = { ...keySetupState, accountId: store.account.id };
      if (req.method === 'POST') {
        const nowIso = new Date().toISOString();
        keySetupState = {
          ...keySetupState,
          activation: {
            ...keySetupState.activation,
            status: 'ready',
            testRunId: 'run-1',
            test: { status: 'verified', testedAt: nowIso, errorCode: null },
            tests: keySetupState.activation.tests.map(row => ({ ...row, status: 'verified', testedAt: nowIso })),
          },
        };
        return send(keySetupState);
      }
      return send(keySetupState);
    });
    server.middlewares.use('/api/platform-account', async (req, res) => {
      paths.push(req.url);
      res.setHeader('content-type', 'application/json');
      const send = value => res.end(JSON.stringify(value));
      if (req.url === '/session') return send({ status: 'signed-in', deviceAccount: true, user, expiresAt: new Date(Date.now() + 60000).toISOString() });
      if (req.url === '/device/store') return send(store);
      if (req.url === '/device/keys' && req.method === 'GET') return send({ keys: apiKeys });
      if (req.url === '/device/keys' && req.method === 'POST') {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        const key = { id: randomUUID(), accountId: store.account.id, appId: store.appId, name: body.name, keyPrefix: 'uh_live_fixture', status: 'active', createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null };
        apiKeys.push(key); res.statusCode = 201; return send({ key, plaintextKey: 'uh_live_fixture_once_only' });
      }
      if (req.url === '/device/activity') return send({ accountId: store.account.id, appId: store.appId,
        summary: { calls: 1, settled: 1, currency: 'CNY', charged: '0', spent: '9900', toppedUp: '20000' },
        entries: [{ id: randomUUID(), requestId: 'Fixture API call', status: 'settled', authorizedUnits: '2500000', settledUnits: '1800000', usage: { modelId: 'fixture-model', input: 12, output: 8 }, createdAt: new Date().toISOString(), settledAt: new Date().toISOString(), entries: [] }] });
      if (req.url === '/profile' && req.method === 'GET') return send(profile);
      if (req.url === '/avatar' && req.method === 'GET') { res.statusCode = 404; return send({ error: 'avatar_not_found' }); }
      if (req.url === '/profile' && req.method === 'PATCH') {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        profile.displayName = JSON.parse(Buffer.concat(chunks)).displayName;
        profile.version = String(Number(profile.version) + 1);
        user.name = profile.displayName;
        return send(profile);
      }
      if (payment && req.url === '/device/topups/' + payment.id) return send(payment);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      if (req.url === '/device/topups') {
        assert.equal(body.amountMinor, '100');
        payment = { id: randomUUID(), ...body, status: 'pending', checkoutSession: {
          kind: 'qrcode', codeUrl: 'weixin://wxpay/bizpayurl?pr=fixture', expiresAt: new Date(Date.now() + 900000).toISOString(),
        } };
        store.topups.push(payment);
        return send(payment);
      }
      if (req.url === '/device/checkout') {
        if (body.tierId === 'pro_monthly') {
          assert.equal(body.versionId, store.catalog.versionId);
          if (body.operation === 'quote') {
            quoteModes.push(body.autoRenew);
            return send({ quote: { oldSubscriptionId, estimatedReturnMinor: '500', priceMinor: body.autoRenew ? '7000' : '9900' } });
          }
          proPurchases.push(body);
          assert.equal(body.quantity, 1);
          const order = { id: randomUUID(), orderNo: body.autoRenew ? 'PRO-70' : 'PRO-99', status: 'fulfilled', paidMinor: body.autoRenew ? '7000' : '9900' };
          store.orders = [{ ...order, orderType: 'subscribe', name: 'Pro', refundedMinor: '0', grantStatus: 'fulfilled', createdAt: new Date().toISOString() }];
          return send({ order });
        }
        checkoutBodies.push(body);
        if (checkoutBodies.length === 1) { res.statusCode = 502; return send({ error: 'platform_unavailable' }); }
        const order = { id: randomUUID(), orderNo: 'UH-FIXTURE', status: 'confirmed', paidMinor: '300' };
        store.orders = [{ ...order, orderType: 'subscribe', name: 'Fixture seat', refundedMinor: '0', grantStatus: 'pending', createdAt: new Date().toISOString() }];
        return send({ order });
      }
      res.statusCode = 404;
      return send({ error: 'not_found' });
    });
  } };
  await run(async ({ cdp, evaluate, navigate, errors, url }) => {
    const popups = [];
    const navigations = [];
    cdp.on('Page.windowOpen', event => popups.push(event.url));
    cdp.on('Page.frameNavigated', ({ frame }) => navigations.push(frame.url));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
    const until = async expr => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) { if (await evaluate(expr)) return; await wait(50); }
      assert.fail(expr + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n'));
    };
    const click = async selector => {
      await until(`document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    const button = async label => {
      const expr = `[...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.includes(${JSON.stringify(label)}))`;
      await until(expr + ' != null');
      await evaluate(expr + '.click()');
    };
    const capture = async name => {
      const directory = process.env.PLATFORM_ACCOUNT_EVIDENCE_DIR;
      if (!directory) return;
      mkdirSync(directory, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(directory, name + '.png'), Buffer.from(shot.data, 'base64'));
    };
    const renewCheckbox = '[role=dialog] [role=checkbox]';
    await navigate();
    await click('button[aria-label="User center"]');
    await until("document.body.innerText.includes('Could not load Remaining credits')");
    await click('[data-platform-account-tab="profile"]');
    await until("document.body.innerText.includes('buyer@example.test') && document.body.innerText.includes('Sign out')");
    await click('[data-platform-account-tab="billing"]');
    const tile = name => `[...document.querySelectorAll('.oc-tile[aria-pressed]')].find(e => e.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
    const section = name => `[...document.querySelectorAll('section')].find(e => e.querySelector('h2')?.textContent === ${JSON.stringify(name)})`;
    const confirmation = (name, locale = 'en') => section(locale === 'en' ? 'Review purchase of ' + name : '确认购买「' + name + '」');
    const hasText = (element, phrase) => `${element}?.innerText.includes(${JSON.stringify(phrase)})`;
    await until(hasText(tile('Pro'), 'Auto-renew for CNY 70.00/month'));
    await until(hasText(tile('Pro'), 'One month CNY 99.00'));
    await until(hasText(tile('Pro'), '4,000 credits each month'));
    await until(hasText(tile('Pro Annual'), 'Auto-renew for CNY 672.00/year'));
    const press = async (key, code, windowsVirtualKeyCode, text) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    };
    for (const width of [1100, 390]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await evaluate(tile('Pro') + '.focus()');
      await until(tile('Pro') + ' === document.activeElement');
      await press('Enter', 'Enter', 13, '\r');
      await until("document.activeElement?.textContent === 'Review purchase of Pro'");
      await until(hasText(confirmation('Pro'), 'Personal'));
      const visible = await evaluate(`(() => {
        const panel = ${confirmation('Pro')};
        const controls = [document.activeElement, [...panel.querySelectorAll('button')].find(b => b.textContent === 'Buy Pro for CNY 99.00')];
        return controls.every(el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
      })()`);
      assert.equal(visible, true, 'Confirmation heading and payment button must be in view at width ' + width);
      assert.equal(paths.includes('/device/checkout') || paths.includes('/device/topups'), false);
      await capture('device-confirmation-' + width);
    }
    await press('Tab', 'Tab', 9);
    const renewalRow = '[role=button][aria-pressed]:has([role=checkbox])';
    await until(`document.activeElement.matches('${renewalRow}')`);
    const rowTop = await evaluate(`document.activeElement.getBoundingClientRect().top`);
    await press(' ', 'Space', 32, ' ');
    await until(hasText(confirmation('Pro'), 'Buy Pro for CNY 70.00'));
    assert.equal(await evaluate(`document.activeElement.matches('${renewalRow}')`), true);
    assert.ok(Math.abs(await evaluate('document.activeElement.getBoundingClientRect().top') - rowTop) <= 1);
    // Read the actual polling response while the buyer is looking back at the first card.
    await evaluate(tile('Pro') + ".scrollIntoView({ block: 'start' })");
    const cardTop = await evaluate(tile('Pro') + '.getBoundingClientRect().top');
    store.wallet.availableMinor = '9901';
    store.wallet.frozenReason = 'internal_fixture_reason';
    store.orders = [];
    await until(hasText(confirmation('Pro'), 'CNY 99.01'));
    await until(hasText(confirmation('Pro'), 'This wallet is frozen. Purchases are paused.'));
    assert.equal(await evaluate(confirmation('Pro') + ".querySelector('button:disabled')?.textContent"), 'Buy Pro for CNY 70.00');
    assert.equal(await evaluate(hasText(confirmation('Pro'), 'internal_fixture_reason')), false);
    await evaluate("window.setLocale('zh-CN')");
    await until(hasText(confirmation('Pro', 'zh-CN'), '钱包已冻结，暂时无法购买。'));
    await until(hasText(confirmation('Pro', 'zh-CN'), '付费账户'));
    await evaluate("window.setLocale('en')");
    store.wallet.frozenReason = null;
    assert.equal(await evaluate(`document.activeElement.matches('${renewalRow}')`), true);
    assert.ok(Math.abs(await evaluate(tile('Pro') + '.getBoundingClientRect().top') - cardTop) <= 1);
    assert.equal(paths.includes('/device/checkout') || paths.includes('/device/topups'), false);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false });
    await click('button[aria-label="Refresh account"]');
    await until('!' + hasText(confirmation('Pro'), 'This wallet is frozen'));
    await button('Legacy');
    await until(hasText(confirmation('Legacy'), 'Auto-renew for CNY 12.00/month'));
    await until(hasText(tile('Day pack'), 'Valid for 31 days'));
    await button('Day pack');
    await until(hasText(confirmation('Day pack'), 'Valid for 31 days'));
    await until(hasText(tile('Pack'), 'Valid for 1 calendar month'));
    await button('Pack');
    await until(hasText(confirmation('Pack'), 'Valid for 1 calendar month'));
    await until(hasText(confirmation('Pack'), 'CNY 50.00'));
    for (const element of [tile('Legacy'), tile('Pack'), confirmation('Pack')]) {
      assert.equal(await evaluate(hasText(element, 'Auto-renew for')), false);
    }
    await button('Pro Annual');
    await until(hasText(confirmation('Pro Annual'), 'Auto-renew for CNY 672.00/year'));
    await until(hasText(confirmation('Pro Annual'), 'CNY 840.00'));
    await evaluate(tile('Pro') + '.click()');
    await evaluate("window.setLocale('zh-CN')");
    await until(hasText(tile('Pack'), '有效期 1 个日历月'));
    await until(hasText(tile('Pro'), '单月购买 CNY 99.00'));
    await until(hasText(tile('Pro'), '连续包月 CNY 70.00/月'));
    await until(hasText(confirmation('Pro', 'zh-CN'), '连续包月 CNY 70.00/月'));
    await until(hasText(confirmation('Pro', 'zh-CN'), '每月 4,000 积分'));
    await until(hasText(confirmation('Pro', 'zh-CN'), '本次为单次购买，不自动续费。'));
    assert.equal(paths.includes('/device/checkout'), false);
    await evaluate("window.setLocale('en')");
    await button('Buy Pro for CNY 99.00');
    await until("document.body.innerText.includes('PRO-99') && document.body.innerText.includes('CNY 99.00')");
    assert.equal(proPurchases[0].autoRenew, false);
    await click('[data-platform-account-tab="billing"]');
    await button('One month CNY 99.00');
    await click(renewCheckbox);
    await button('Buy Pro for CNY 70.00');
    await until("document.body.innerText.includes('PRO-70') && document.body.innerText.includes('CNY 70.00')");
    assert.equal(proPurchases[1].autoRenew, true);
    assert.equal(proPurchases[1].upgrade, undefined);

    store.memberships = [{ id: oldSubscriptionId, name: 'Starter', tierId: 'starter', tierRank: 1, billingCycle: 'monthly',
      current: true, seatCount: 1, status: 'active', periodEnd: new Date(Date.now() + 86400000).toISOString() }];
    store.credits = { availableUnits: '240000000', heldUnits: '500000' };
    await click('button[aria-label="Refresh account"]');
    await until("document.body.innerText.includes('Starter')");
    await evaluate('window.setLocale("zh-CN")');
    const summary = 'document.querySelector("[data-platform-account-summary]")';
    await until(hasText(summary, '240'));
    await until(hasText(summary, 'Starter'));
    assert.equal(await evaluate(summary + '.querySelector("time").dateTime'), store.memberships[0].periodEnd);
    for (const width of [1280, 390]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      await click('[data-platform-account-tab="profile"]');
      await until("!!document.querySelector('[data-settings-item=\"platform-account.avatar\"]')");
      const layout = await evaluate(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const rail = rect('[data-platform-account-sidebar]');
        const nav = rect('nav[aria-label]');
        const avatar = rect('[data-settings-item="platform-account.avatar"] .rounded-full');
        const details = document.querySelector('[data-settings-item="platform-account.avatar"]').parentElement;
        return { beside: rail.right <= nav.left + 1, above: rail.bottom <= nav.top + 1, avatar: avatar.width,
          profile: details.innerText, edits: details.querySelectorAll('input, button').length };
      })()`);
      assert.equal(width === 1280 ? layout.beside : layout.above, true);
      assert.equal(layout.avatar, 64);
      assert.ok(layout.profile.includes('buyer@example.test'), layout.profile);
      assert.ok(layout.edits > 0);
      assert.equal(await evaluate("document.querySelector('#unihub-profile-display-name').value"), 'Fixture buyer');
      await capture('device-profile-' + width);
      await click('[data-platform-account-tab="billing"]');
      await until("document.querySelector('dl .oc-tile')?.innerText.includes('240')");
      await capture('device-billing-' + width);
    }
    await evaluate('window.setLocale("en")');
    await click('[data-platform-account-tab="profile"]');
    await until("!!document.querySelector('#unihub-profile-display-name')");
    await cdp.send('Runtime.evaluate', { expression: "document.querySelector('#unihub-profile-display-name').focus()" });
    await cdp.send('Input.insertText', { text: 'Shared buyer' });
    await evaluate("(() => { const input = document.querySelector('#unihub-profile-display-name'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Shared buyer'); input.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await button('Save profile');
    await until("document.querySelector('#unihub-profile-display-name').value === 'Shared buyer'");
    await click('[data-platform-account-tab="billing"]');
    await button('One month CNY 99.00');
    await button('Check upgrade price');
    await until(hasText(confirmation('Pro'), 'Confirm upgrade for CNY 99.00'));
    await click(renewCheckbox);
    await until(hasText(confirmation('Pro'), 'Check upgrade price'));
    assert.equal(await evaluate(hasText(confirmation('Pro'), 'Confirm upgrade')), false);
    await button('Check upgrade price');
    await button('Confirm upgrade for CNY 70.00');
    await until("document.body.innerText.includes('PRO-70') && !document.body.innerText.includes('Check upgrade price')");
    assert.deepEqual(quoteModes, [false, true]);
    assert.equal(proPurchases[2].autoRenew, true);
    assert.deepEqual(proPurchases[2].upgrade, { oldSubscriptionId, estimatedReturnMinor: '500' });
    store.memberships = [];
    teamCatalog.cards.push({ ...pack, rule: { ...pack.rule, validMonths: 6 } });
    store.account = account; store.catalog = teamCatalog; store.wallet.availableMinor = '200'; store.orders = [];
    await click('button[aria-label="Refresh account"]');
    await until("document.body.innerText.includes('Fixture team')");
    await click('[data-platform-account-tab="billing"]');
    await until("document.querySelector('[aria-pressed=false].oc-tile')?.innerText.includes('Published model access')");
    await until(hasText(tile('Pack'), 'Valid for 6 calendar months'));
    await button('Pack');
    await until(hasText(confirmation('Pack'), 'Valid for 6 calendar months'));
    await button('Fixture seat');
    await evaluate(`(() => { const e = document.querySelector('input[type=number]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(hasText(tile('Fixture seat'), 'Auto-renew for CNY 1.00/month'));
    await until(hasText(confirmation('Fixture seat'), 'Auto-renew for CNY 3.00/month'));
    await until(hasText(confirmation('Fixture seat'), '1,500 credits each month'));
    await until(hasText(confirmation('Fixture seat'), 'Fixture team'));
    await until(hasText(confirmation('Fixture seat'), 'Pay CNY 2.50 to add cash'));
    await click(renewCheckbox);
    await button('Pay CNY 1.00 to add cash');
    await until("document.querySelector('[role=dialog] img[alt=\"Scan to pay\"]')?.naturalWidth > 0");
    assert.equal(checkoutBodies.length, 0);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 750, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.querySelector('[role=dialog]').scrollWidth <= document.querySelector('[role=dialog]').clientWidth + 1"), true);
    payment.status = 'succeeded'; payment.checkoutSession = null;
    store.wallet.availableMinor = '300';
    await button('Refresh status');
    await button('Continue to payment');
    await button('Buy Fixture seat for CNY 3.00');
    await until("document.body.innerText.includes('Unconfirmed payment')");
    const originalAccount = store.account;
    const originalUser = store.user;
    store.account = { ...account, id: randomUUID(), name: 'Second payer' };
    store.user = { ...user, id: randomUUID(), name: 'Second actor' };
    await evaluate('window.changeAccount(' + JSON.stringify(store.user) + ')');
    await until("document.body.innerText.includes('Second payer')");
    assert.equal(await evaluate("document.body.innerText.includes('Unconfirmed payment') || document.body.innerText.includes('Fixture buyer') || !!document.querySelector('input[type=number]')"), false);
    assert.equal(checkoutBodies.length, 1);
    store.account = originalAccount;
    store.user = originalUser;
    await navigate();
    await click('button[aria-label="User center"]');
    await until(hasText(section('Unconfirmed payment'), 'Auto-renew for CNY 3.00/month'));
    await button('Submit this payment again');
    await until("document.body.innerText.includes('UH-FIXTURE') && document.body.innerText.includes('Activating')");
    assert.equal(checkoutBodies[0].quantity, 3);
    assert.equal(checkoutBodies[0].autoRenew, true);
    assert.deepEqual(checkoutBodies[1], checkoutBodies[0]);
    assert.equal(paths.includes('/commerce'), false);
    for (const [tab, content] of [['keys', 'Model connection tests'], ['usage', 'Fixture API call'], ['wallet', 'CNY'], ['orders', 'UH-FIXTURE']]) {
      await click('[data-platform-account-tab="' + tab + '"]');
      await until('document.body.innerText.includes(' + JSON.stringify(content) + ')');
      if (tab === 'wallet') await until("document.body.innerText.includes('CNY 3.00')");
      await capture('device-' + tab + '-1280');
    }
    await click('[data-platform-account-tab="keys"]');
    await until("document.body.innerText.includes('deepseek-v4-flash') && document.body.innerText.includes('A9z7')");
    assert.equal(await evaluate("document.body.innerText.includes('Create API key')"), false);
    assert.equal(await evaluate("document.querySelector('[data-new-api-key]')"), null);
    await button('Test all models');
    await until("document.body.innerText.includes('Passed')");
    assert.equal(apiKeys.length, 0);
    await capture('device-key-tested-1280');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await capture('device-keys-390');
    assert.equal(await evaluate("sessionStorage.getItem('unexpectedOpen')"), null);
    assert.deepEqual(popups, []);
    assert.deepEqual([...new Set(navigations)], [url]);
    assert.deepEqual(errors, []);
  }, [api]);
});
