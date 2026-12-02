import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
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
    { ...pack, tierId: 'legacy_pack', rule: { ...pack.rule, validDays: 31 }, display: { ...pack.display, name: 'Day pack' } },
  ] };
  const paths = [];
  const checkoutBodies = [];
  const proPurchases = [];
  const quoteModes = [];
  const oldSubscriptionId = randomUUID();
  let payment;
  const api = { name: 'device-api-fixture', configureServer(server) {
    server.middlewares.use('/api/platform-account', async (req, res) => {
      paths.push(req.url);
      res.setHeader('content-type', 'application/json');
      const send = value => res.end(JSON.stringify(value));
      if (req.url === '/session') return send({ status: 'signed-in', deviceAccount: true, user, expiresAt: new Date(Date.now() + 60000).toISOString() });
      if (req.url === '/device/store') return send(store);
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
  await run(async ({ cdp, evaluate, navigate, errors }) => {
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
    const renewCheckbox = '[role=dialog] [role=checkbox]';
    await navigate();
    await click('button[aria-label="User center"]');
    await until("document.body.innerText.includes('Could not load Remaining credits')");
    await click('[data-platform-account-tab="profile"]');
    await until("document.body.innerText.includes('buyer@example.test') && document.body.innerText.includes('Sign out')");
    await click('[data-platform-account-tab="billing"]');
    const tile = name => `[...document.querySelectorAll('.oc-tile[aria-pressed]')].find(e => e.querySelector('strong')?.textContent === ${JSON.stringify(name)})`;
    const confirmation = name => `[...document.querySelectorAll('section')].find(e => e.querySelector('h2')?.textContent === ${JSON.stringify(name)})`;
    const hasText = (element, phrase) => `${element}?.innerText.includes(${JSON.stringify(phrase)})`;
    await until(hasText(tile('Pro'), 'Auto-renew for CNY 70.00/month'));
    await until(hasText(tile('Pro'), 'One month CNY 99.00'));
    await until(hasText(tile('Pro'), '4,000 credits each month'));
    await until(hasText(tile('Pro Annual'), 'Auto-renew for CNY 672.00/year'));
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
    await until(hasText(confirmation('Pro'), '连续包月 CNY 70.00/月'));
    await until(hasText(confirmation('Pro'), '每月 4,000 积分'));
    await until(hasText(confirmation('Pro'), '本次为单次购买，不自动续费。'));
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
    await click('button[aria-label="Refresh account"]');
    await until("document.body.innerText.includes('Starter')");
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
    await until(hasText(confirmation('Unconfirmed payment'), 'Auto-renew for CNY 3.00/month'));
    await button('Submit this payment again');
    await until("document.body.innerText.includes('UH-FIXTURE') && document.body.innerText.includes('Activating')");
    assert.equal(checkoutBodies[0].quantity, 3);
    assert.equal(checkoutBodies[0].autoRenew, true);
    assert.deepEqual(checkoutBodies[1], checkoutBodies[0]);
    assert.equal(paths.some(p => ['/profile', '/commerce', '/avatar'].includes(p)), false);
    assert.deepEqual(errors, []);
  }, [api]);
});
