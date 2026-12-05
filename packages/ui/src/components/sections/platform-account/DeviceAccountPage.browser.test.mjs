import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createBrowserFixture } from '../../../../../../scripts/perf/browser-test-fixture.mjs';
import { wait } from '../../../../../../scripts/perf/cdp.mjs';

test('device store provides WorkBuddy-style sidebar navigation, single-modal recharge, upgrade, seat funding, API key testing and crash recovery without tab jumps', { timeout: 120_000 }, async t => {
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
  const teamAccount = { id: randomUUID(), name: 'Fixture team', kind: 'enterprise', canPurchase: true, canRecharge: true };
  const personalAccount = { id: randomUUID(), name: '个人账户', kind: 'personal', canPurchase: true, canRecharge: true };

  const makePlan = (name, rank, monthly, recurringMonth, yearly, recurringYear, base, bonus, benefit) => [
    {
      tierId: name.toLowerCase() + '_monthly', tierRank: rank, productType: 'membership',
      rule: { priceMinor: monthly * 100, recurringPriceMinor: recurringMonth * 100, billingCycle: 'monthly', baseCredits: base, bonusCredits: bonus },
      display: { name: name + ' 月付', description: '每月发放订阅积分', benefits: [`每月 ${base.toLocaleString('en-US')} 基础积分 + ${bonus.toLocaleString('en-US')} 限时赠送`, benefit] },
    },
    {
      tierId: name.toLowerCase() + '_yearly', tierRank: rank + 10, productType: 'membership',
      rule: { priceMinor: yearly * 100, recurringPriceMinor: recurringYear * 100, billingCycle: 'yearly', baseCredits: base, bonusCredits: bonus },
      display: { name: name + ' 年付', description: '分 12 期按月发放积分', benefits: [`每月 ${base.toLocaleString('en-US')} 基础积分 + ${bonus.toLocaleString('en-US')} 限时赠送`, benefit] },
    },
  ];

  const pack = {
    tierId: 'pack_1000', tierRank: 90, productType: 'credit_pack',
    rule: { priceMinor: 5000, packCredits: 1000, validMonths: 1, packEligibility: 'any_user' },
    display: { name: '加量积分包 1,000', description: '按需补充积分，先到期先扣', benefits: ['到账即用'] },
  };
  const dayPack = {
    tierId: 'day_pack', tierRank: 95, productType: 'credit_pack',
    rule: { priceMinor: 3000, packCredits: 600, validDays: 31, packEligibility: 'any_user' },
    display: { name: 'Day pack', description: 'Short term pack', benefits: [] },
  };

  const fourPersonalPacks = [
    {
      tierId: 'pack_200', tierRank: 80, productType: 'credit_pack',
      rule: { priceMinor: 1000, packCredits: 200, validMonths: 1, packEligibility: 'any_user' },
      display: { name: '加量积分包 200', description: '灵活补充，有效期 1 个月', benefits: ['到账即可使用'] },
    },
    {
      tierId: 'pack_1000', tierRank: 90, productType: 'credit_pack',
      rule: { priceMinor: 5000, packCredits: 1000, validMonths: 1, packEligibility: 'any_user' },
      display: { name: '加量积分包 1,000', description: '日常加量，有效期 1 个月', benefits: ['到账即可使用'] },
    },
    {
      tierId: 'pack_5000', tierRank: 100, productType: 'credit_pack',
      rule: { priceMinor: 25000, memberPriceMinor: 22000, packCredits: 5000, validMonths: 1, packEligibility: 'any_user' },
      display: { name: '加量积分包 5,000', description: '高频使用，会员享 8.8 折，有效期 1 个月', benefits: ['到账即可使用'] },
    },
    {
      tierId: 'pack_10000', tierRank: 110, productType: 'credit_pack',
      rule: { priceMinor: 50000, memberPriceMinor: 42000, packCredits: 10000, validMonths: 1, packEligibility: 'any_user' },
      display: { name: '加量积分包 10,000', description: '重度使用，会员享 8.4 折，有效期 1 个月', benefits: ['到账即可使用'] },
    },
  ];

  const personalCatalog = {
    versionId: randomUUID(),
    cards: [
      ...makePlan('Pro', 20, 99, 70, 840, 672, 2000, 2000, '全五类云 API 模型接入'),
      ...makePlan('Max', 40, 199, 140, 1680, 1344, 4000, 5000, '高额度优先调度'),
      ...makePlan('Ultra', 60, 999, 700, 8400, 6720, 20000, 30000, '高并发配额支持'),
      pack,
      dayPack,
    ],
  };

  const personalFourPackCatalog = {
    versionId: personalCatalog.versionId,
    cards: [
      ...personalCatalog.cards.filter(c => c.productType === 'membership'),
      ...fourPersonalPacks,
    ],
  };

  const teamCatalog = {
    versionId: randomUUID(),
    cards: [
      {
        tierId: 'team_seat', tierRank: 10, productType: 'membership',
        rule: { priceMinor: 150, recurringPriceMinor: 100, baseCredits: 500, billingCycle: 'monthly' },
        display: { name: 'Fixture seat', description: 'Seat subscription', benefits: ['Per-seat monthly grant', 'Published model access'] },
      },
      { ...pack, rule: { ...pack.rule, validMonths: 6 } },
    ],
  };

  const store = {
    user, account: personalAccount, appId: randomUUID(), currency: 'CNY',
    catalog: personalCatalog,
    credits: null, memberships: [], orders: [], topups: [], providers: ['wechat', 'alipay'], errors: ['credits'],
    wallet: { availableMinor: '0', arrearsMinor: '0', frozenReason: null },
  };

  const paths = [];
  const topupBodies = [];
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
  const paymentsById = new Map();
  let lastPayment;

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
        summary: { calls: 1, settled: 1, currency: 'CNY', charged: '0', spent: '7000', toppedUp: '20000' },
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
      if (req.url.startsWith('/device/topups/') && req.method === 'GET') {
        const id = req.url.slice('/device/topups/'.length);
        const found = paymentsById.get(id);
        if (found) return send(found);
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      if (req.url === '/device/topups' && req.method === 'POST') {
        topupBodies.push(body);
        const created = {
          id: randomUUID(),
          ...body,
          status: 'pending',
          checkoutSession: {
            kind: 'qrcode',
            codeUrl: body.provider === 'alipay' ? 'https://qr.alipay.com/fixture-' + topupBodies.length : 'weixin://wxpay/bizpayurl?pr=fixture-' + topupBodies.length,
            expiresAt: new Date(Date.now() + 900000).toISOString(),
          },
        };
        paymentsById.set(created.id, created);
        lastPayment = created;
        store.topups.unshift({ id: created.id, provider: created.provider, amountMinor: created.amountMinor, status: created.status });
        return send(created);
      }
      if (req.url === '/device/checkout' && req.method === 'POST') {
        if (body.tierId === 'pro_monthly' || body.tierId === 'max_monthly' || body.tierId === 'ultra_monthly') {
          assert.equal(body.versionId, store.catalog.versionId);
          if (body.operation === 'quote') {
            quoteModes.push(body.autoRenew);
            const priceMinor = body.tierId === 'ultra_monthly'
              ? (body.autoRenew ? '70000' : '99900')
              : body.tierId === 'max_monthly'
                ? (body.autoRenew ? '14000' : '19900')
                : (body.autoRenew ? '7000' : '9900');
            return send({ quote: { oldSubscriptionId, estimatedReturnMinor: '500', priceMinor } });
          }
          proPurchases.push(body);
          assert.equal(body.quantity, 1);
          const paidMinor = body.tierId === 'ultra_monthly'
            ? (body.autoRenew ? '70000' : '99900')
            : body.tierId === 'max_monthly'
              ? (body.autoRenew ? '14000' : '19900')
              : (body.autoRenew ? '7000' : '9900');
          const order = {
            id: randomUUID(),
            orderNo: body.tierId === 'ultra_monthly'
              ? 'ULTRA-' + (body.autoRenew ? '700' : '999')
              : body.tierId === 'max_monthly'
                ? 'MAX-' + (body.autoRenew ? '140' : '199')
                : 'PRO-' + (body.autoRenew ? '70' : '99'),
            status: 'fulfilled',
            paidMinor,
          };
          store.orders.unshift({ ...order, orderType: 'subscribe', name: body.tierId === 'ultra_monthly' ? 'Ultra 月付' : body.tierId === 'max_monthly' ? 'Max 月付' : 'Pro 月付', refundedMinor: '0', grantStatus: 'fulfilled', createdAt: new Date().toISOString() });
          store.wallet.availableMinor = String(Math.max(0, Number(store.wallet.availableMinor) - Number(paidMinor)));
          return send({ order });
        }
        checkoutBodies.push(body);
        if (checkoutBodies.length === 1) { res.statusCode = 502; return send({ error: 'platform_unavailable' }); }
        const order = { id: randomUUID(), orderNo: 'UH-FIXTURE', status: 'confirmed', paidMinor: '300' };
        store.orders.unshift({ ...order, orderType: 'subscribe', name: 'Fixture seat', refundedMinor: '0', grantStatus: 'pending', createdAt: new Date().toISOString() });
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

    const until = async expr => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) { if (await evaluate(expr)) return; await wait(50); }
      assert.fail(expr + '\n' + (await evaluate('document.body.innerText')) + '\n' + errors.join('\n'));
    };
    const click = async selector => {
      await until(`Boolean(document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled)`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    const button = async label => {
      const expr = `[...document.querySelectorAll('button')].find(b => !b.disabled && b.textContent.includes(${JSON.stringify(label)}))`;
      await until(expr + ' != null');
      await evaluate(expr + '.click()');
    };
    const clickOfferCta = async tierId => {
      const expr = `document.querySelector('[data-device-offer="${tierId}"] button:not(:disabled)')`;
      await until(expr + ' != null');
      await evaluate(expr + '.click()');
    };
    const activeTab = () => evaluate(`document.querySelector('[data-platform-account-tab][aria-current="page"]')?.getAttribute('data-platform-account-tab')`);
    const capture = async name => {
      const directory = process.env.PLATFORM_ACCOUNT_EVIDENCE_DIR;
      if (!directory) return;
      mkdirSync(directory, { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(directory, name + '.png'), Buffer.from(shot.data, 'base64'));
    };

    await navigate();
    await click('button[aria-label="User center"]');
    await until("document.body.innerText.includes('Could not load Remaining credits')");

    // Verify WorkBuddy-style sidebar vertical navigation on desktop (no top horizontal tab bar, no duplicate sidebar summary)
    assert.equal(await evaluate(`(() => {
      const sidebar = document.querySelector('[data-platform-account-sidebar]');
      const tabs = [...sidebar.querySelectorAll('[data-platform-account-tab]')];
      if (tabs.length !== 6) return false;
      const rects = tabs.map(el => el.getBoundingClientRect());
      return rects.every((r, i) => i === 0 || (r.top >= rects[i - 1].bottom - 1 && Math.abs(r.left - rects[0].left) < 2));
    })()`), true, 'Device account tabs should stack vertically inside the left sidebar on desktop');
    assert.equal(await evaluate("!!document.querySelector('[data-platform-account-summary]')"), false, 'Sidebar must not duplicate the benefits summary');

    // Verify clean WorkBuddy-style catalog grouping (monthly vs annual toggle + separate credit packs)
    await until("Boolean(document.querySelector('[data-device-offer=\"pro_monthly\"]') && document.querySelector('[data-device-offer=\"max_monthly\"]') && document.querySelector('[data-device-offer=\"ultra_monthly\"]'))");
    assert.equal(await evaluate("!!document.querySelector('[data-device-offer=\"pro_yearly\"]')"), false);
    assert.equal(await evaluate("document.querySelector('[role=\"dialog\"]').getBoundingClientRect().width >= 1150"), true, 'Enlarged user center dialog should give pricing cards ample horizontal room');
    assert.equal(await evaluate("['pro_monthly', 'max_monthly', 'ultra_monthly'].every(id => Boolean(document.querySelector(`[data-device-offer=\"${id}\"] button:not(:disabled)`)))"), true, 'Free user should be able to purchase any membership tier directly');
    await until("document.querySelector('[data-device-offer=\"pack_1000\"]')?.innerText.includes('Valid for 1 calendar month')");
    await until("document.querySelector('[data-device-offer=\"day_pack\"]')?.innerText.includes('Valid for 31 days')");

    // Switch to zh-CN with the 4-tier personal credit packs and verify clean alignment & badges
    store.credits = { availableUnits: '0', heldUnits: '0' };
    store.catalog = personalFourPackCatalog;
    await click('button[aria-label="Refresh account"]');
    await evaluate("window.setLocale('zh-CN')");
    await until("document.body.innerText.includes('订阅会员') && document.body.innerText.includes('购买加量包') && Boolean(document.querySelector('[data-device-offer=\"pack_10000\"]'))");
    assert.equal(await evaluate("document.querySelector('[data-platform-account-sidebar]')?.innerText.includes('个人账户 个人')"), false, 'Personal account badge should not repeat 个人');
    assert.equal(await evaluate(`(() => {
      const ids = ['pack_200', 'pack_1000', 'pack_5000', 'pack_10000'];
      const cards = ids.map(id => document.querySelector(\`[data-device-offer="\${id}"]\`));
      if (cards.some(c => !c)) return false;
      const rects = cards.map(c => c.getBoundingClientRect());
      const btnRects = cards.map(c => c.querySelector('button').getBoundingClientRect());
      const sameRow = rects.every(r => Math.abs(r.top - rects[0].top) < 2 && Math.abs(r.height - rects[0].height) < 2);
      const buttonsAligned = btnRects.every(r => Math.abs(r.top - btnRects[0].top) < 2 && Math.abs(r.bottom - btnRects[0].bottom) < 2);
      const noOverflow = cards.every(c => c.scrollWidth <= c.clientWidth + 1);
      return sameRow && buttonsAligned && noOverflow;
    })()`), true, 'All four credit pack cards and their CTAs must align horizontally without overflow for free users');
    await capture('redesign-billing-monthly-1280');
    await evaluate("document.querySelector('[data-device-offer=\"pack_10000\"]')?.scrollIntoView({ block: 'end' })");
    await capture('redesign-credit-packs-free-1280');

    await button('按年');
    await until("!!document.querySelector('[data-device-offer=\"pro_yearly\"]') && document.body.innerText.includes('¥56')");
    await capture('redesign-billing-yearly-1280');

    await button('按月');
    await until("!!document.querySelector('[data-device-offer=\"pro_monthly\"]')");

    // 1) SINGLE-MODAL SCAN-TO-PAY + AUTO-ACTIVATION (ZERO TAB JUMPS!)
    await clickOfferCta('pro_monthly');
    await until("document.body.innerText.includes('开通 Pro 月付') && document.body.innerText.includes('连续包月') && document.body.innerText.includes('单月购买')");
    assert.equal(await activeTab(), 'billing');
    assert.equal(paths.includes('/device/topups') || paths.includes('/device/checkout'), false);

    // Choose continuous monthly (¥70) right in the modal
    await button('连续包月');
    await until("document.body.innerText.includes('立即使用微信支付 · ¥70.00')");
    await capture('redesign-checkout-configure-1280');

    // Click Pay -> QR opens IN-PLACE inside the same modal (NEVER jumps to wallet tab!)
    await button('立即使用微信支付 · ¥70.00');
    await until("document.querySelector('img[alt*=\"微信\"]')?.naturalWidth > 0");
    assert.equal(await activeTab(), 'billing', 'Scanning QR must stay on billing tab, never jump to wallet');
    assert.equal(topupBodies.length, 1);
    assert.equal(topupBodies[0].provider, 'wechat');
    assert.equal(topupBodies[0].amountMinor, '7000');
    await capture('redesign-checkout-qr-1280');

    // Switch payment channel WeChat -> Alipay right inside the QR modal!
    await button('支付宝');
    await until("document.querySelector('img[alt*=\"支付宝\"]')?.naturalWidth > 0");
    assert.equal(await activeTab(), 'billing');
    assert.equal(topupBodies.length, 2);
    assert.equal(topupBodies[1].provider, 'alipay');
    assert.equal(topupBodies[1].amountMinor, '7000');

    // Simulate Alipay settlement with fractional credits (3907.55892) -> verifies 2-decimal rounding + exact tooltip + progress bar!
    lastPayment.status = 'succeeded';
    lastPayment.checkoutSession = null;
    store.topups[0].status = 'succeeded';
    store.wallet.availableMinor = '7000';
    store.memberships = [{
      id: oldSubscriptionId, name: 'Pro 月付', tierId: 'pro_monthly', tierRank: 20, billingCycle: 'monthly',
      current: true, seatCount: 1, status: 'active', periodEnd: new Date(Date.now() + 30 * 86400000).toISOString(),
    }];
    store.credits = { availableUnits: '3907558920', heldUnits: '0' };
    await button('我已支付，查询状态');
    await until("document.body.innerText.includes('购买成功') && document.body.innerText.includes('PRO-70')");
    assert.equal(await activeTab(), 'billing', 'Checkout success must stay in-place on billing tab, never jump to orders');
    assert.equal(proPurchases.length, 1);
    assert.equal(proPurchases[0].autoRenew, true);
    await capture('redesign-checkout-success-1280');

    // Click Done -> closes modal right back to updated Billing screen showing Pro active, whole-integer 3,907 credits & progress bar!
    await button('完成');
    await until("!document.body.innerText.includes('PRO-70') && document.querySelector('[data-device-offer=\"pro_monthly\"]')?.innerText.includes('当前方案')");
    assert.equal(await activeTab(), 'billing');
    assert.equal(await evaluate("document.body.innerText.includes('3,907')"), true, 'Credits must display as a whole integer');
    assert.equal(await evaluate("document.body.innerText.includes('3907.55892') || document.body.innerText.includes('3,907.56')"), false, 'Fractional decimals must not clutter the credits display');
    assert.equal(await evaluate("Boolean(document.querySelector('[title=\"3,907.55892\"]'))"), true, 'Exact credit precision should remain available via tooltip');
    assert.equal(await evaluate("Boolean(document.querySelector('[role=\"progressbar\"]'))"), true, 'Active membership should render a credits progress bar');
    assert.equal(await evaluate(`(() => {
      const ids = ['pack_200', 'pack_1000', 'pack_5000', 'pack_10000'];
      const cards = ids.map(id => document.querySelector(\`[data-device-offer="\${id}"]\`));
      if (cards.some(c => !c)) return false;
      const rects = cards.map(c => c.getBoundingClientRect());
      const btnRects = cards.map(c => c.querySelector('button').getBoundingClientRect());
      const sameRow = rects.every(r => Math.abs(r.top - rects[0].top) < 2 && Math.abs(r.height - rects[0].height) < 2);
      const buttonsAligned = btnRects.every(r => Math.abs(r.top - btnRects[0].top) < 2 && Math.abs(r.bottom - btnRects[0].bottom) < 2);
      const noOverflow = cards.every(c => c.scrollWidth <= c.clientWidth + 1);
      const memberDiscountVisible = cards[2].innerText.includes('¥220') && cards[2].innerText.includes('会员省 12%') && cards[3].innerText.includes('¥420') && cards[3].innerText.includes('会员省 16%');
      const noRedundantCopy = cards[0].innerText.includes('灵活补充') && cards[2].innerText.includes('高频使用') && cards.every(c => !c.innerText.includes('有效期 1 个月') && !c.innerText.includes('会员享 '));
      return sameRow && buttonsAligned && noOverflow && memberDiscountVisible && noRedundantCopy;
    })()`), true, 'All four credit pack cards and their CTAs must align cleanly with member pricing badges');
    await capture('redesign-billing-active-1280');
    await evaluate("document.querySelector('[data-device-offer=\"pack_10000\"]')?.scrollIntoView({ block: 'end' })");
    await capture('redesign-credit-packs-member-1280');

    // Verify Pro user can directly upgrade to Ultra (not restricted to Max only)
    assert.equal(await evaluate("Boolean(document.querySelector('[data-device-offer=\"ultra_monthly\"] button:not(:disabled)'))"), true, 'Pro user must be able to purchase Ultra directly');
    await clickOfferCta('ultra_monthly');
    await until("document.body.innerText.includes('升级到 Ultra 月付') && document.body.innerText.includes('¥999.00') && document.body.innerText.includes('¥5.00')");
    await evaluate("[...document.querySelectorAll('[data-slot=\"dialog-close\"]')].at(-1).click()");
    await until("!document.body.innerText.includes('升级到 Ultra 月付')");
    quoteModes.length = 0;

    // Mobile 390px responsive check on Billing
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), true, 'Narrow layout must not overflow viewport');
    await capture('redesign-billing-390');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

    // 2) FROZEN WALLET CHECK & AUTO-QUOTED PERSONAL UPGRADE (Pro -> Max)
    await evaluate("window.setLocale('en')");
    store.wallet.availableMinor = '20000';
    store.wallet.frozenReason = 'internal_fixture_reason';
    await click('button[aria-label="Refresh account"]');
    await clickOfferCta('max_monthly');
    await until("document.body.innerText.includes('This wallet is frozen. Purchases are paused.')");
    assert.equal(await evaluate("document.body.innerText.includes('internal_fixture_reason')"), false);
    // Auto-quote already fired without clicking a separate quote button!
    await until("document.body.innerText.includes('¥5.00')");
    assert.deepEqual(quoteModes, [false]);

    // Unfreeze, toggle auto-renew -> auto-re-quotes for ¥140 -> confirm upgrade in 1 click!
    store.wallet.frozenReason = null;
    await click('button[aria-label="Refresh account"]');
    await until("!document.body.innerText.includes('This wallet is frozen')");
    await button('Auto-renew monthly');
    await until("document.body.innerText.includes('Confirm upgrade for ¥140.00')");
    assert.deepEqual(quoteModes, [false, true]);
    await button('Confirm upgrade for ¥140.00');
    await until("document.body.innerText.includes('Order complete') && document.body.innerText.includes('MAX-140')");
    assert.equal(proPurchases[1].autoRenew, true);
    assert.deepEqual(proPurchases[1].upgrade, { oldSubscriptionId, estimatedReturnMinor: '500' });
    await button('Done');

    // 3) WALLET TAB (Preset chips, styled recharge history)
    await evaluate("window.setLocale('zh-CN')");
    await click('[data-platform-account-tab="wallet"]');
    await until("document.body.innerText.includes('快捷金额') && document.body.innerText.includes('¥100') && document.body.innerText.includes('¥500')");
    await capture('redesign-wallet-1280');

    // 4) ORDERS, USAGE & PROFILE TABS (zh-CN visual captures)
    await click('[data-platform-account-tab="orders"]');
    await until("document.body.innerText.includes('MAX-140') && document.body.innerText.includes('PRO-70')");
    await capture('redesign-orders-1280');

    await click('[data-platform-account-tab="usage"]');
    await until("document.body.innerText.includes('调用明细') && document.body.innerText.includes('已结算') && document.body.innerText.includes('Fixture API call')");
    await capture('redesign-usage-1280');

    await click('[data-platform-account-tab="profile"]');
    await until("document.body.innerText.includes('账号信息') && document.body.innerText.includes('退出当前设备') && document.querySelector('#unihub-profile-username')?.textContent === 'fixture-buyer'");
    await capture('redesign-profile-1280');

    // 5) ENTERPRISE SEATS + WALLET OFFSET + 502 CRASH RECOVERY & ACCOUNT SWITCH ISOLATION
    await evaluate("window.setLocale('en')");
    store.memberships = [];
    store.account = teamAccount;
    store.catalog = teamCatalog;
    store.wallet.availableMinor = '200';
    store.orders = [];
    store.topups = [];
    await click('button[aria-label="Refresh account"]');
    await until("document.body.innerText.includes('Fixture team')");
    await click('[data-platform-account-tab="billing"]');
    await until("document.querySelector('[data-device-offer=\"team_seat\"]')?.innerText.includes('Published model access')");
    await clickOfferCta('team_seat');
    await until("document.body.innerText.includes('Subscribe to Fixture seat')");
    await evaluate(`(() => { const e = document.querySelector('input[type=number]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '3'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until("document.body.innerText.includes('1,500 credits each month') && document.body.innerText.includes('Pay ¥2.50 with Alipay')");
    await button('WeChat Pay');
    await until("document.body.innerText.includes('Pay ¥2.50 with WeChat Pay')");
    await button('Auto-renew monthly');
    await until("document.body.innerText.includes('Pay ¥1.00 with WeChat Pay')");
    await button('Pay ¥1.00 with WeChat Pay');
    await until("document.querySelector('img[alt*=\"WeChat\"]')?.naturalWidth > 0");
    assert.equal(checkoutBodies.length, 0);

    // Responsive check at 390px while QR modal is open
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 750, deviceScaleFactor: 1, mobile: false });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), true);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

    // Top-up succeeds -> auto-checkout hits 502 -> retains idempotent recovery!
    lastPayment.status = 'succeeded';
    lastPayment.checkoutSession = null;
    store.wallet.availableMinor = '300';
    await button("I've paid, check status");
    await until("document.body.innerText.includes('Submit this payment again')");
    assert.equal(checkoutBodies.length, 1);

    // Switch account -> clears recovery & modal state cleanly
    const originalAccount = store.account;
    const originalUser = store.user;
    store.account = { ...teamAccount, id: randomUUID(), name: 'Second payer' };
    store.user = { ...user, id: randomUUID(), name: 'Second actor' };
    await evaluate('window.changeAccount(' + JSON.stringify(store.user) + ')');
    await until("document.body.innerText.includes('Second payer')");
    assert.equal(await evaluate("document.body.innerText.includes('Submit this payment again') || document.body.innerText.includes('Fixture buyer')"), false);

    // Return to original account & reload -> recovers exact original idempotencyKey!
    store.account = originalAccount;
    store.user = originalUser;
    await navigate();
    await click('button[aria-label="User center"]');
    await until("document.body.innerText.includes('Unconfirmed payment') && document.body.innerText.includes('Auto-renew for ¥3.00/month')");
    await button('Submit this payment again');
    await until("!document.body.innerText.includes('Unconfirmed payment')");
    assert.equal(checkoutBodies.length, 2);
    assert.equal(checkoutBodies[0].quantity, 3);
    assert.equal(checkoutBodies[0].autoRenew, true);
    assert.deepEqual(checkoutBodies[1], checkoutBodies[0]);

    // 6) Verify API Keys (dedicated provider testing), Usage, Orders, Profile tabs
    for (const [tab, content] of [['keys', 'Model connection tests'], ['usage', 'Fixture API call'], ['orders', 'UH-FIXTURE'], ['profile', 'buyer@example.test']]) {
      await click('[data-platform-account-tab="' + tab + '"]');
      await until('document.body.innerText.includes(' + JSON.stringify(content) + ')');
    }
    await click('[data-platform-account-tab="keys"]');
    await until("document.body.innerText.includes('deepseek-v4-flash') && document.body.innerText.includes('A9z7')");
    assert.equal(await evaluate("document.body.innerText.includes('Create API key')"), false);
    assert.equal(await evaluate("document.querySelector('[data-new-api-key]')"), null);
    await button('Test all models');
    await until("document.body.innerText.includes('Passed')");
    assert.equal(apiKeys.length, 0);

    assert.equal(paths.includes('/commerce'), false);
    assert.equal(await evaluate("sessionStorage.getItem('unexpectedOpen')"), null);
    assert.deepEqual(popups, []);
    assert.deepEqual([...new Set(navigations)], [url]);
    assert.deepEqual(errors, []);
  }, [api]);
});
