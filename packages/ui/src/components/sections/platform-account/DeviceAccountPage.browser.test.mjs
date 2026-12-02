import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createBrowserFixture } from '../../../../../../scripts/perf/browser-test-fixture.mjs';
import { wait } from '../../../../../../scripts/perf/cdp.mjs';

test('device sidebar opens the scoped store, funds seats in-dialog and recovers the original debit', { timeout: 120_000 }, async t => {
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
    useI18nStore.getState().setLocale('en');
    createRoot(document.getElementById('root')).render(<RuntimeAPIContext.Provider value={createWebAPIs()}><I18nProvider>
      <DeviceAccountContext.Provider value={true}><SidebarFooter showUpdateButton={false} onOpenAbout={() => {}} onOpenSettings={() => {}} onOpenShortcuts={() => {}} /></DeviceAccountContext.Provider>
    </I18nProvider></RuntimeAPIContext.Provider>);
  `);
  const user = { id: randomUUID(), name: 'Fixture buyer', email: 'buyer@example.test' };
  const account = { id: randomUUID(), name: 'Fixture team', kind: 'enterprise', canPurchase: true, canRecharge: true };
  const store = {
    user, account, appId: randomUUID(), currency: 'CNY',
    catalog: { versionId: randomUUID(), cards: [{ tierId: 'team', tierRank: 10, productType: 'membership',
      rule: { priceMinor: 150, baseCredits: 500, billingCycle: 'monthly' },
      display: { name: 'Fixture seat', description: 'Seat subscription', benefits: ['Per-seat monthly grant', 'Published model access'] } }] },
    credits: null, memberships: [], orders: [], topups: [], providers: ['wechat'], errors: ['credits'],
    wallet: { availableMinor: '200', arrearsMinor: '0', frozenReason: null },
  };
  const paths = [];
  const checkoutBodies = [];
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
        assert.equal(body.amountMinor, '250');
        payment = { id: randomUUID(), ...body, status: 'pending', checkoutSession: {
          kind: 'qrcode', codeUrl: 'weixin://wxpay/bizpayurl?pr=fixture', expiresAt: new Date(Date.now() + 900000).toISOString(),
        } };
        store.topups.push(payment);
        return send(payment);
      }
      if (req.url === '/device/checkout') {
        checkoutBodies.push(body);
        if (checkoutBodies.length === 1) { res.statusCode = 502; return send({ error: 'platform_unavailable' }); }
        const order = { id: randomUUID(), orderNo: 'UH-FIXTURE', status: 'confirmed', paidMinor: '450' };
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
    await navigate();
    await click('button[aria-label="User center"]');
    await until("document.body.innerText.includes('Could not load Remaining credits')");
    await click('[data-platform-account-tab="profile"]');
    await until("document.body.innerText.includes('buyer@example.test') && document.body.innerText.includes('Sign out')");
    await click('[data-platform-account-tab="billing"]');
    await until("document.querySelector('[aria-pressed=false].oc-tile')?.innerText.includes('Published model access')");
    await button('Fixture seat');
    await evaluate(`(() => { const e = document.querySelector('input[type=number]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await button('Pay CNY 2.50 to add cash');
    await until("document.querySelector('[role=dialog] img[alt=\"Scan to pay\"]')?.naturalWidth > 0");
    assert.equal(checkoutBodies.length, 0);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 750, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.querySelector('[role=dialog]').scrollWidth <= document.querySelector('[role=dialog]').clientWidth + 1"), true);
    payment.status = 'succeeded'; payment.checkoutSession = null;
    store.wallet.availableMinor = '450';
    await button('Refresh status');
    await button('Continue to payment');
    await button('Buy Fixture seat for CNY 4.50');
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
    await button('Submit this payment again');
    await until("document.body.innerText.includes('UH-FIXTURE') && document.body.innerText.includes('Activating')");
    assert.equal(checkoutBodies[0].quantity, 3);
    assert.deepEqual(checkoutBodies[1], checkoutBodies[0]);
    assert.equal(paths.some(p => ['/profile', '/commerce', '/avatar'].includes(p)), false);
    assert.deepEqual(errors, []);
  }, [api]);
});
