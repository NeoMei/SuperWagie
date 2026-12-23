import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import type { PlatformCommerceState, PlatformCommerceIntent } from '@/lib/platformCommerce';
import { z } from 'zod';
import nativeRequestSummary from '../../../../../web/server/lib/platform-account/fixtures/native-request-summary.json';

const browser = new Window({ url: 'http://localhost/' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({ window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement, Element: browser.Element, MouseEvent: browser.MouseEvent, PointerEvent: browser.PointerEvent, KeyboardEvent: browser.KeyboardEvent, DocumentFragment: browser.DocumentFragment, Node: browser.Node, Event: browser.Event, CustomEvent: browser.CustomEvent, MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, localStorage: browser.localStorage, sessionStorage: browser.sessionStorage, requestAnimationFrame: browser.requestAnimationFrame.bind(browser), cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), getComputedStyle: browser.getComputedStyle.bind(browser), IS_REACT_ACT_ENVIRONMENT: true })) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true });
}
const signedIn = {
  status: 'signed-in', user: { id: 'actor-a', name: 'Alice', email: 'alice@example.test' },
  accounts: [{ id: 'team-a', kind: 'team', name: 'Team A', role: 'member' }], accountId: 'team-a', expiresAt: '2026-10-24T15:00:00Z',
  membership: [{ id: 'sub-a', product_id: 'superwagie', status: 'active', paid_through: new Date(Date.now() + 30 * 86_400_000).toISOString(), offer: { name: 'Fixture plan' } }],
  credits: { available: '9007199254740993', reserved: '7' }, consoleUrl: 'http://localhost:8088/?account=team-a', modelService: 'unavailable',
};
const profile = { id: 'actor-a', username: 'alice', displayName: 'Alice', email: 'alice@example.test', avatarAvailable: false, version: '1' };
let profileFail = false;
const profileWrites: Array<{ displayName: string }> = [];
const passwordWrites: Array<{ currentPassword: string; newPassword: string }> = [];
let avatarWrites = 0;
let identityUser: typeof signedIn.user | null = null;
let failed = false; let readCount = 0; let logoutCount = 0; let modelEnabled = false; let modelRecoveryAvailable = false; let reconcileCount = 0; let unboundTask = false; let scopeRestart = false;
let mediaHistory = false; let mediaHistoryRequests = 0;
let mediaHistoryResponse: Promise<Response> | null = null;
const taskState = { sessionID: 'ses-platform', taskID: 'task-a', actorID: 'actor-a', accountID: 'team-a', model: 'fixture-model', blocked: true, calls: [{ callID: 'call-a', status: 'UNKNOWN' }] };
let authSignedOut = false;
let registrationUnknown = true;
let registrationPasswordRequired = false;
let registrationPasswordRejection: string[] | null = null;
let lostRegistrationResponse = false;
let expiredAccount = false;
let lostLogoutResponse = false;
let registrationLimited = false;
let financialAccess = false;
let useProductWallet = false;
const expiredPaidThrough = '2026-09-01T00:00:00Z';
const packExpiry = '2070-01-09T07:13:21Z';
const productWallet = {
  version: 'product_v1', account_id: 'team-a', cash: { asset: 'CNY/6', available: '13200000' }, can_manage: true,
  products: [
    { product_id: 'superwagie', name: 'SuperWagie', subscription_renewal: { enabled: false, version: 6, offer_name: 'Fixture plan', price: '99000000' }, addon_renewal: { enabled: false, version: 0 }, orders: [], addon_offers: [{ id: 'sw-pack', name: 'Fixture pack', price: '8000000' }] },
    { product_id: 'agentwiki', name: 'AgentWiki', subscription_renewal: { enabled: false, version: 0 }, addon_renewal: { enabled: false, version: 2 }, orders: [], addon_offers: [] },
  ],
};
const renewalWrites: string[] = [];
let lostRechargeResponse = false;
let passwordRequests = 0;
let passwordLoginFailed = false;
let rechargeRequests = 0;
let settlementRequests = 0;
let purchaseRequests = 0;
let nextAccountResponse: Promise<Response> | null = null;
let nextPasswordResponse: Promise<Response> | null = null;
let rechargeResponseGate: Promise<void> | null = null;
let usageStatus = 200;
let nativeReportRequests = 0;
const usageSummary = { usage_coverage: { legacy_token_calls: '2', native_metered_calls: '0' }, visibility: 'actor', calls_total: '3', settled_calls: '2', pending_calls: '0', unknown_calls: '1',
  missing_usage_calls: '0', unknown_time: '0', usage: { input: '9007199254740993', output: '19' },
  usage_complete: false, charges_by_asset: { 'CNY/6': '81', 'CREDIT/6': '17' } };
let nativeScenario = false;
let legacyCoverageUnknown = false;
type NativeFixtureMeasurement = typeof nativeRequestSummary.native_usage[number]['measurements'][number] & { provider_unit?: string };
type NativeFixtureSummary = Omit<typeof nativeRequestSummary, 'native_usage'> & { visibility: string; native_usage: Array<{ operation: string; measurements: NativeFixtureMeasurement[] }> };
let nativeOverride: NativeFixtureSummary | null = null;
let purchaseFailure: 'intent' | 'http' | 'uncertain' | null = null;
let failCommerceAfterPurchase = false;
const registrationBodies: Array<{ username: string; password?: string; idempotencyKey: string; displayName?: string }> = [];
const rechargeKeys: string[] = [];
const rechargeProducts: string[] = [];
const commerce: PlatformCommerceState = {
  accountId: 'team-a', role: 'owner', financialAccess: true, missingScopes: [],
  payments: { mode: 'external', canPurchase: true, providers: ['wechat', 'alipay'] },
  wallets: [{ productId: 'superwagie', asset: 'CNY/6', amount: '9007199254740993' }, { productId: 'llmrouter', asset: 'CNY/6', amount: '0' }],
  offers: [{ id: 'addon-a', productId: 'llmrouter', name: 'Fixture credits', accountKind: 'both', kind: 'addon', period: 'once', price: '10000000', monthlyCredit: '20000000', validityMonths: 12, rank: 1, sandbox: false }],
  orders: [], intents: [],
};
const bodySchema = z.object({ username: z.string().optional(), password: z.string().optional(), idempotencyKey: z.string().optional(), productId: z.string().optional(), amount: z.string().optional(), accountId: z.string().optional(), offerId: z.string().optional() });
const fetchFixture = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
  const path = String(input instanceof Request ? input.url : input);
  if (path.includes('/api/model-configuration/bootstrap/account-key?')) return Response.json({ accountId: 'team-a', enterpriseMode: false, fundingMode: 'credits', nativeCredits: { ready: true }, activation: null });
  if (path.endsWith('/api/platform-account/profile')) {
    if (profileFail) return Response.json({ error: 'platform_unavailable' }, { status: 503 });
    if (init?.method === 'PATCH') {
      const body = z.object({ displayName: z.string() }).parse(JSON.parse(String(init.body)));
      profileWrites.push(body); profile.displayName = body.displayName;
    }
    return Response.json(profile);
  }
  if (path.endsWith('/api/platform-account/password')) {
    passwordWrites.push(z.object({ currentPassword: z.string(), newPassword: z.string() }).parse(JSON.parse(String(init?.body))));
    return Response.json({ status: 'signed-out' });
  }
  if (path.endsWith('/api/platform-account/avatar')) {
    if (init?.method === 'PUT') { avatarWrites += 1; profile.avatarAvailable = true; return Response.json(profile); }
    return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } });
  }
  if (path.endsWith('/api/platform-account/session')) return Response.json(authSignedOut ? { status: 'signed-out' } : expiredAccount ? { status: 'expired' } : { status: 'signed-in', user: identityUser ?? signedIn.user, expiresAt: signedIn.expiresAt });
  if (path.endsWith('/api/platform-account/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false, passwordRecoveryUrl: 'https://unihub.example.test/auth/recovery/request' });
  if (path.endsWith('/api/platform-account/register')) {
    const body = z.object({ username: z.string(), password: z.string().optional(), idempotencyKey: z.string(), displayName: z.string().optional() }).parse(JSON.parse(String(init?.body)));
    if (registrationPasswordRejection) return Response.json({ error: 'invalid_password', password_issues: registrationPasswordRejection }, { status: 400 });
    registrationBodies.push(body);
    if (lostRegistrationResponse) { lostRegistrationResponse = false; throw new TypeError('network'); }
    if (registrationPasswordRequired && !body.password) return Response.json({ error: 'platform_registration_password_required' }, { status: 400 });
    if (registrationLimited) return Response.json({ error: 'rate_limited', retry_after: 125 }, { status: 429, headers: { 'Retry-After': '125' } });
    return Response.json({ registrationId: 'reg-a', status: registrationUnknown ? 'UNKNOWN' : 'CREATED', loginRequired: !registrationUnknown });
  }
  if (path.endsWith('/api/platform-account/password-login')) {
    passwordRequests++;
    if (nextPasswordResponse) { const response = nextPasswordResponse; nextPasswordResponse = null; return response; }
    if (passwordLoginFailed) return Response.json({ error: 'invalid_credentials' }, { status: 401 });
    authSignedOut = false; return Response.json(signedIn);
  }
  if (path.endsWith('/api/platform-account/commerce/recharges')) {
    const body = bodySchema.parse(JSON.parse(String(init?.body)));
    rechargeRequests++; rechargeKeys.push(body.idempotencyKey ?? ''); rechargeProducts.push(body.productId ?? '');
    const intent: PlatformCommerceIntent = { idempotencyKey: body.idempotencyKey ?? '', kind: 'purchase', accountId: 'team-a', productId: body.productId ?? '', amount: body.amount ?? '', status: 'PENDING', resourceId: 'recharge-a', createdAt: '2026-10-25T00:00:00Z' };
    if (!commerce.intents.some((item) => item.idempotencyKey === intent.idempotencyKey)) commerce.intents.push(intent);
    if (rechargeResponseGate) await rechargeResponseGate;
    if (lostRechargeResponse) { lostRechargeResponse = false; throw new TypeError('network'); }
    return Response.json(intent);
  }
  if (path.endsWith('/sandbox-settle')) {
    settlementRequests++;
    const intent = commerce.intents[0];
    if (!intent) throw new Error('Expected recharge');
    intent.status = 'APPLIED';
    const wallet = commerce.wallets?.find((item) => item.productId === intent.productId);
    if (wallet) wallet.amount = (BigInt(wallet.amount) + BigInt(intent.amount)).toString();
    return Response.json(intent);
  }
  if (path.endsWith('/api/platform-account/commerce/purchases')) {
    purchaseRequests++;
    if (purchaseFailure === 'http' || purchaseFailure === 'uncertain') return Response.json({ error: purchaseFailure === 'http' ? 'credit_rates_unavailable' : 'conflict' }, { status: 409 });
    const body = bodySchema.parse(JSON.parse(String(init?.body)));
    const intent: PlatformCommerceIntent = { idempotencyKey: body.idempotencyKey ?? '', kind: 'purchase', accountId: 'team-a', productId: 'llmrouter', amount: '10000000', status: purchaseFailure === 'intent' ? 'FAILED' : 'APPLIED', errorCode: purchaseFailure === 'intent' ? 'credit_rates_unavailable' : undefined, createdAt: '2026-10-25T00:00:00Z' };
    commerce.intents.push(intent); return Response.json(intent);
  }
  if (path.includes('/api/platform-account/commerce/orders?')) return Response.json(commerce.orders ?? []);
  if (path.endsWith('/api/platform-account/commerce/product-wallet/superwagie/renewal')) {
    renewalWrites.push(String(init?.body));
    const [product, ...others] = productWallet.products;
    return Response.json({ ...productWallet, products: [{ ...product, subscription_renewal: { ...product.subscription_renewal, enabled: true, version: 7 } }, ...others] });
  }
  if (path.endsWith('/api/platform-account/commerce?summary=1') && useProductWallet) return Response.json({ ...commerce, productCreditWallet: true, productWallet, wallets: [{ productId: '', asset: 'CNY/6', amount: productWallet.cash.available }] });
  if (path.endsWith('/api/platform-account/commerce?summary=1')) { if (failCommerceAfterPurchase && purchaseRequests) return Response.json({ error: 'service_unavailable' }, { status: 503 }); return Response.json(financialAccess ? commerce : { ...commerce, financialAccess: false, role: 'member', wallets: null, orders: null, intents: [], payments: { mode: 'unconfigured', canPurchase: false } }); }
  if (path.endsWith('/api/platform-account/usage/team-a/summary')) return usageStatus === 200
    ? Response.json(nativeOverride ?? (nativeScenario ? { ...nativeRequestSummary, visibility: 'account' } : { ...usageSummary, usage_coverage: legacyCoverageUnknown ? undefined : usageSummary.usage_coverage })) : Response.json({ error: 'forbidden' }, { status: usageStatus });
  if (path.endsWith('/api/platform-account/usage/team-a/activity')) return usageStatus === 200 ? Response.json({
    visibility: 'actor', from: '2025-11-09T00:00:00Z', to: '2026-11-08T12:00:00Z', asOf: '2026-11-08T12:00:00Z',
    days: Array.from({ length: 365 }, (_, index) => ({ date: new Date(Date.parse('2025-11-09T00:00:00Z') + index * 86_400_000).toISOString().slice(0, 10), calls: index === 364 ? '3' : '0' })),
    total: '3', complete: true, unknownTime: '0',
  }) : Response.json({ error: 'forbidden' }, { status: usageStatus });
  if (path.endsWith('/api/platform-account/usage/team-a/calls')) return Response.json({ error: 'service_unavailable' }, { status: 503 });
  if (path.includes('/api/platform-account/usage/team-a/llmrouter/')) {
    nativeReportRequests++;
    return Response.json({ error: 'unexpected_native_report' }, { status: 403 });
  }
  if (path.includes('/api/platform-model/media-tasks')) {
    mediaHistoryRequests++;
    if (mediaHistoryResponse) { const pending = mediaHistoryResponse; mediaHistoryResponse = null; return pending; }
    if (!mediaHistory) return Response.json({ tasks: [], nextCursor: null });
    const after = new URL(path, 'http://localhost').searchParams.get('after');
    return Response.json(after ? { tasks: [{ sessionID: 'media_' + 'b'.repeat(32), model: 'image-model' }], nextCursor: null } : { tasks: [{ sessionID: 'media_' + 'a'.repeat(32), model: 'voice-model' }], nextCursor: 'media_' + 'a'.repeat(32) });
  }
  if (path.includes('/api/platform-model/sessions/')) {
    if (scopeRestart) return Response.json({error:'platform_model_scope_restart_required'}, {status:403});
    if (path.endsWith('/reconcile')) { reconcileCount += 1; expect(init?.method).toBe('POST'); return Response.json({ ...taskState, blocked: false, calls: [{ callID: 'call-a', status: 'SETTLED', asset: 'CREDIT/6', charged: '80000' }, { callID: 'cash', status: 'SETTLED', asset: 'CNY/6', charged: '1250000' }, { callID: 'quota', status: 'SETTLED', asset: 'LR_QUOTA/0', charged: '33' }, { callID: 'legacy', status: 'SETTLED', charged: '80' }] }); }
    return unboundTask ? Response.json({ error: 'platform_task_unbound' }, { status: 403 }) : Response.json(taskState);
  }
  if (path.includes('/api/platform-account/logout')) { if (lostLogoutResponse) { lostLogoutResponse = false; throw new TypeError('network'); } authSignedOut = true; logoutCount += 1; expect(init?.method).toBe('POST'); return Response.json({ status: 'signed-out' }); }
  if (path.endsWith('/api/platform-account') && useProductWallet && !nextAccountResponse) return Response.json({
    ...signedIn, consoleUrl: null, productCreditWallet: true, membership: [{ ...signedIn.membership[0], status: 'expired', paid_through: expiredPaidThrough }], credits: {
      available: '0', reserved: '0', activeMembership: false, membershipPaidThrough: expiredPaidThrough,
      batches: [{ id: 'sw-pack', kind: 'addon', sourceScope: 'product', productId: 'superwagie', available: '8000000', reserved: '0', frozen: true, startsAt: '2026-08-01T00:00:00Z', expiresAt: packExpiry }],
    },
  });
  if (path.includes('/api/platform-account')) { readCount += 1; if (nextAccountResponse) { const response = nextAccountResponse; nextAccountResponse = null; return response; } if (expiredAccount) return Response.json({ error: 'platform_session_expired' }, { status: 401 }); return failed ? Response.json({ error: 'platform_unavailable' }, { status: 502 }) : Response.json(authSignedOut ? { status: 'signed-out' } : { ...signedIn, modelService: modelEnabled ? 'available' : 'unavailable', modelRecoveryAvailable }); }
  if (path.endsWith('/fs/home')) return Response.json({ home: '/fixture' });
  if (path.endsWith('/location')) return Response.json({ directory: '/fixture', project: { directory: '/fixture' } });
  return Response.json([]);
});
const { createRoot } = await import('react-dom/client');
const { readPlatformUsageSummary } = await import('@/lib/platformAccount');
const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../../web/src/api/index');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { getRuntimeKey, switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
const { ManagedModelFundingNotice } = await import('@/components/chat/ManagedModelFundingNotice');
const { PlatformAccountPage } = await import('./PlatformAccountPage');
const { preparePlatformAccountTarget, usePlatformAccountTabStore } = await import('./platformAccountTabs');
let root: Root; let host: HTMLDivElement;
const render = async (vscode = false, initialTab: 'billing' | 'profile' | 'usage' = 'billing', showFundingNotice = false) => {
  usePlatformAccountTabStore.getState().setTab(initialTab);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  const apis = createWebAPIs();
  await act(async () => root.render(<RuntimeAPIContext.Provider value={{ ...apis, runtime: { ...apis.runtime, isVSCode: vscode } }}><I18nProvider>{showFundingNotice ? <ManagedModelFundingNotice /> : <PlatformAccountPage />}</I18nProvider></RuntimeAPIContext.Provider>));
  if (!vscode && host.querySelector('[data-platform-account-tab]')) await tab(initialTab === 'usage' ? 'Consumption records' : initialTab === 'profile' ? 'Personal details' : 'Membership and usage');
};
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); profileFail = false; profile.username = 'alice'; profile.displayName = 'Alice'; profile.avatarAvailable = false; profileWrites.length = 0; passwordWrites.length = 0; avatarWrites = 0; identityUser = null; failed = false; readCount = 0; logoutCount = 0; reconcileCount = 0; modelEnabled = false; modelRecoveryAvailable = false; mediaHistory = false; mediaHistoryRequests = 0; unboundTask = false; scopeRestart = false; taskState.calls[0].status = 'UNKNOWN'; signedIn.credits.available = '9007199254740993'; authSignedOut = false; registrationUnknown = true; registrationPasswordRequired = false; lostRegistrationResponse = false; registrationLimited = false; expiredAccount = false; lostLogoutResponse = false; financialAccess = false; commerce.payments.mode = 'external'; useProductWallet = false; renewalWrites.length = 0; lostRechargeResponse = false; passwordRequests = 0; passwordLoginFailed = false; rechargeRequests = 0; settlementRequests = 0; purchaseRequests = 0; registrationBodies.length = 0; rechargeKeys.length = 0; rechargeProducts.length = 0; nextAccountResponse = null; nextPasswordResponse = null; rechargeResponseGate = null; usageStatus = 200; nativeReportRequests = 0; nativeScenario = false; legacyCoverageUnknown = false; nativeOverride = null; purchaseFailure = null; failCommerceAfterPurchase = false; if (commerce.offers?.[0]) delete commerce.offers[0].salesReadiness; commerce.intents = []; commerce.orders = []; if (commerce.offers) commerce.offers = commerce.offers.filter((offer) => offer.id === 'addon-a'); if (commerce.wallets) commerce.wallets = commerce.wallets.filter((wallet) => wallet.productId); if (commerce.wallets?.[1]) commerce.wallets[1].amount = '0'; localStorage.clear(); useSessionUIStore.setState({ currentSessionId: null }); });
afterAll(async () => { fetchFixture.mockRestore(); await browser.happyDOM.close(); for (const [name, descriptor] of savedGlobals) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else Reflect.deleteProperty(globalThis, name); } });

const button = (text: string) => {
  const found = [...host.querySelectorAll('button')].find((item) => item.textContent === text || item.getAttribute('aria-label') === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
};
const tab = async (text: string) => {
  const found = [...host.querySelectorAll<HTMLButtonElement>('[data-platform-account-tab]')].find((item) => item.textContent?.includes(text));
  if (!found) throw new Error(`Missing tab ${text}`);
  await act(async () => found.click());
};
const tabContent = () => {
  const id = host.querySelector('[data-platform-account-tab][aria-current="page"]')?.getAttribute('aria-controls');
  if (!id) throw new Error('Missing active account tab');
  const content = document.getElementById(id);
  if (!content) throw new Error('Missing account tab content');
  return content;
};
const signOut = async () => {
  await tab('Personal details');
  await act(async () => button('Sign out').click());
};
const fill = async (id: string, value: string, scope: ParentNode = host) => {
  if (id === 'unihub-recharge-amount' && !scope.querySelector('#unihub-recharge-amount')) await act(async () => preparePlatformAccountTarget('platform-account.recharge'));
  const field = scope.querySelector<HTMLInputElement>(`#${id}`);
  if (!field) throw new Error(`Missing input ${id}`);
  await act(async () => { Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
};
const submit = async (scope: ParentNode = host) => {
  const form = scope.querySelector('form');
  if (!form) throw new Error('Missing form');
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};
const chooseOffer = async (name = 'Buy extra credits') => {
  if (name === 'Buy extra credits') await act(async () => button('Buy extra credits').click());
  const option = [...host.querySelectorAll<HTMLButtonElement>('[data-platform-offer]')].find((item) => item.getAttribute('aria-label') === name);
  if (!option) throw new Error(`Missing offer option ${name}`);
  await act(async () => option.click());
};
describe('PlatformAccountPage', () => {
  test('lets a new customer reopen the subscription catalog after closing it', async () => {
    useI18nStore.getState().setLocale('en');
    useProductWallet = true;
    nextAccountResponse = Promise.resolve(Response.json({
      ...signedIn, productCreditWallet: true, consoleUrl: null, membership: [],
      credits: { available: '0', reserved: '0', activeMembership: false, batches: [] },
    }));
    commerce.offers?.push({ id: 'new-monthly-plan', productId: 'superwagie', name: 'Standard', accountKind: 'both', kind: 'membership', period: 'month', price: '99000000', monthlyCredit: '4000000000', validityMonths: 1, rank: 1, sandbox: false });
    await render();
    const offer = () => host.querySelector('[data-platform-offer][aria-label="Standard"]');
    expect(offer()).not.toBeNull();
    await act(async () => button('Close').click());
    expect(offer()).toBeNull();
    await act(async () => button('Subscribe').click());
    expect(offer()).not.toBeNull();
    expect(purchaseRequests).toBe(0);
  });

  test('shows the original expiry for retained credits while their membership is expired', async () => {
    useI18nStore.getState().setLocale('en'); useProductWallet = true;
    await render();
    expect(host.textContent).toContain('SuperWagie credits require an active subscription.');
    expect(host.textContent).toContain('Pack · 8 credits · expires 1/9/2070');
    expect(host.textContent).not.toContain('Other shared credits');
  });

  test('opens the shared wallet and authorizes renewal with the displayed version', async () => {
    useI18nStore.getState().setLocale('en'); useProductWallet = true;
    await render();
    await tab('Wallet');
    expect(host.textContent).toContain('13.20');
    expect(renewalWrites).toHaveLength(0);
    await act(async () => button('Enable subscription renewal').click());
    expect(renewalWrites).toEqual([JSON.stringify({ accountId: 'team-a', kind: 'subscription', enabled: true, expectedVersion: 6 })]);
    expect(button('Disable subscription renewal')).toBeDefined();
  });

  test('keeps the API key page reachable alongside the shared wallet', async () => {
    useI18nStore.getState().setLocale('en');
    useProductWallet = true;
    await render();
    await tab('Wallet');
    expect(host.textContent).toContain('13.20');
    await tab('API Key');
    expect(host.querySelector('[aria-current="page"]')?.getAttribute('data-platform-account-tab')).toBe('keys');
    expect(host.textContent).toContain('Activate and configure');
    expect(host.textContent).not.toContain('13.20');
    await tab('Wallet');
    expect(host.textContent).toContain('13.20');
    expect(rechargeRequests).toBe(0);
    expect(purchaseRequests).toBe(0);
    expect(renewalWrites).toHaveLength(0);
  });

  test('requires an existing subscription before enabling automatic renewal for a wallet product', async () => {
    useI18nStore.getState().setLocale('en'); useProductWallet = true;
    await render();
    await tab('Wallet');
    const agentWiki = [...host.querySelectorAll('section span')].find((label) => label.textContent === 'AgentWiki')?.closest('section');
    const enable = [...(agentWiki?.querySelectorAll('button') ?? [])].find((control) => control.textContent === 'Enable subscription renewal');
    expect(enable?.disabled).toBe(true);
    expect(agentWiki?.textContent).toContain('Subscribe to this product before enabling automatic renewal.');
    await act(async () => enable?.click());
    expect(renewalWrites).toHaveLength(0);
  });

  test('keeps account refresh reachable on the key page after an account read fails', async () => {
    useI18nStore.getState().setLocale('en'); failed = true;
    await render();
    await tab('API Key');
    expect(host.textContent).toContain('Could not read your account.');
    failed = false;
    await act(async () => button('Refresh').click());
    expect(host.textContent).toContain('Activate and configure');
    expect(host.textContent).not.toContain('Could not read your account.');
    expect(rechargeRequests).toBe(0);
    expect(purchaseRequests).toBe(0);
  });
  test('keeps account navigation separate from financial commands', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true;
    await render();
    expect(host.querySelector('#unihub-recharge-amount')).toBeNull();
    expect(host.querySelector('[data-platform-account-tab="keys"]')?.textContent).toBe('API Key');
    expect(/UniHub|LLMRouter/i.test(host.textContent ?? '')).toBe(false);
    await tab('Orders');
    expect(host.textContent).toContain('Requests and purchase orders');
    expect(tabContent().textContent).not.toContain('Fixture plan');
    await tab('Membership and usage');
    expect(host.textContent).toContain('Fixture plan');
    expect(rechargeRequests).toBe(0);
    expect(purchaseRequests).toBe(0);
  });
  test('renders native request billing without fabricating recorded token zero', async () => {
    useI18nStore.getState().setLocale('en'); nativeScenario = true;
    await render(false, 'usage');
    expect([...tabContent().querySelectorAll('dl dt')].map((item) => item.textContent)).toEqual(['Credits used', 'Calls', 'Settled calls']);
    expect([...tabContent().querySelectorAll('dl dd')].map((item) => item.textContent)).toEqual(['0 credits', '1', '1']);
    expect(host.textContent).not.toContain('CNY 0.000073');
    expect(host.textContent).not.toContain('Confirmed refund');
    expect(button('Billing details').getAttribute('aria-expanded')).toBe('false');
    expect(button('Measurement details').getAttribute('aria-expanded')).toBe('false');
    expect(host.textContent).not.toContain('1 requests');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('1 requests');
    expect(host.textContent).toContain('The Token breakdown has no records');
    expect([...host.querySelectorAll('button')].some((item) => item.textContent === 'Token details')).toBe(false);
    expect(host.textContent).not.toContain('CNY 0.000073');
    await act(async () => button('Billing details').click());
    expect(host.textContent).toContain('CNY 0.000073');
    expect(host.textContent).not.toContain('Confirmed refund');
    expect(button('Measurement details').getAttribute('aria-expanded')).toBe('true');
    expect(host.textContent).toContain('1 requests');
  });

  test('keeps image tier names literal across locales instead of reinterpreting semantic key names', async () => {
    useI18nStore.getState().setLocale('en');
    const keys = ['input', 'requests', '输入', ' small ', 'small'];
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', native_usage: [
      { operation: 'image_generation', measurements: keys.map((key) => ({ key, unit: 'image', quantity: { value: '1', scale: 0 } })) },
      { operation: 'video', measurements: [{ key: 'provider', unit: 'provider_unit', provider_unit: ' provider.units ', quantity: { value: '1', scale: 0 } }] },
    ] };
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    await act(async () => {
      useI18nStore.getState().setLocale('zh-CN');
      for (let attempt = 0; attempt < 100 && useI18nStore.getState().loadingLocale; attempt++) await new Promise((resolve) => setTimeout(resolve, 1));
    });
    expect(useI18nStore.getState().loadingLocale).toBe(null);
    for (const key of keys) expect([...host.querySelectorAll('span')].some((span) => span.textContent === `图像生成 · ${key}`)).toBe(true);
    expect([...host.querySelectorAll('span')].some((span) => span.textContent === '图像生成 · 请求数')).toBe(false);
    expect([...host.querySelectorAll('span')].filter((span) => span.textContent === '图像生成 · 输入')).toHaveLength(1);
    expect([...host.querySelectorAll('span')].some((span) => span.textContent === ' provider.units ')).toBe(true);
  });
  test('accepts producer-valid literal measurement identities and rejects blank or overbyte identities', async () => {
    useI18nStore.getState().setLocale('en');
    const image = (key: string) => ({ operation: 'image_generation', measurements: [{ key, unit: 'image', quantity: { value: '1', scale: 0 } }] });
    const video = (provider_unit: string) => ({ operation: 'video', measurements: [{ key: 'provider', unit: 'provider_unit', provider_unit, quantity: { value: '1', scale: 0 } }] });
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', native_usage: [image(' small '), video(' provider.units ')] };
    expect((await readPlatformUsageSummary('team-a', 'superwagie')).native_usage).toEqual([image(' small '), video(' provider.units ')]);
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain(' small '); expect(host.textContent).toContain(' provider.units ');
    expect(host.textContent).not.toContain('CNY 0.000073');
    await act(async () => button('Billing details').click());
    expect(host.textContent).toContain('CNY 0.000073');
    expect(host.textContent).toContain(' small '); expect(host.textContent).toContain(' provider.units ');
    nativeOverride.native_usage = [image(' small ')];
    nativeOverride.native_usage[0]?.measurements.push({ key: 'small', unit: 'image', quantity: { value: '2', scale: 0 } });
    expect((await readPlatformUsageSummary('team-a', 'superwagie')).native_usage?.[0]?.measurements.map((item) => item.key)).toEqual([' small ', 'small']);
    for (const valid of [image('图'.repeat(42)), video('图'.repeat(42)), image('\ufeff')]) {
      nativeOverride.native_usage = [valid];
      expect((await readPlatformUsageSummary('team-a', 'superwagie')).native_usage).toEqual([valid]);
    }
    for (const invalid of [image(' \t\n'), video(' \t\n'), image('\u0085'), video('\u0085'), image('图'.repeat(43)), video('图'.repeat(43))]) {
      nativeOverride.native_usage = [invalid];
      await expect(readPlatformUsageSummary('team-a', 'superwagie')).rejects.toMatchObject({ code: 'platform_response_invalid' });
    }
  });
  test('preserves exact zero and large aggregate quantities and rejects malformed native contracts', async () => {
    const base = { ...nativeRequestSummary, visibility: 'account' };
    const native = (value: string, scale: number, unit = 'request', key = 'requests') => ({ ...base, native_usage: [{ operation: 'chat', measurements: [{ key, unit, quantity: { value, scale } }] }] });
    for (const value of ['0', '9007199254740993', '999999999999999999999999999999999999999']) {
      nativeOverride = native(value, 0);
      expect((await readPlatformUsageSummary('team-a', 'superwagie')).native_usage?.[0]?.measurements[0]?.quantity.value).toBe(value);
    }
    for (const invalid of [native('01', 0), native('-1', 0), native('1.5', 0), native('1', -1), native('1', 10), native('1', 0.5), native('1', 1), native('1', 0, 'unknown'), native('1', 0, 'request', 'input'), native('1'.repeat(1025), 0), { ...base, usage_coverage: { legacy_token_calls: '-1', native_metered_calls: '1' } }]) {
      nativeOverride = invalid;
      await expect(readPlatformUsageSummary('team-a', 'superwagie')).rejects.toMatchObject({ code: 'platform_response_invalid' });
    }
  });
  test('renders covered native zero as an observed quantity without showing unrecorded token zero', async () => {
    useI18nStore.getState().setLocale('en');
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', native_usage: [{ operation: 'chat', measurements: [{ key: 'requests', unit: 'request', quantity: { value: '0', scale: 0 } }] }] };
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('0 requests');
    expect(host.textContent).toContain('The Token breakdown has no records');
  });
  test('separates native Token measurements from the unrecorded Token breakdown and preserves provider dimensions', async () => {
    useI18nStore.getState().setLocale('en');
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', native_usage: [
      { operation: 'chat', measurements: [{ key: 'input', unit: 'token', quantity: { value: '17', scale: 0 } }] },
      { operation: 'video', measurements: [
        { key: 'provider', unit: 'provider_unit', provider_unit: 'fixture:frames', quantity: { value: '1', scale: 9 } },
        { key: 'provider', unit: 'provider_unit', provider_unit: 'fixture:credits', quantity: { value: '1001', scale: 3 } },
      ] },
    ] };
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('17 tokens');
    expect(host.textContent).toContain('The Token breakdown has no records');
    expect(host.textContent).toContain('0.000000001 provider units · fixture:frames');
    expect(host.textContent).toContain('1.001 provider units · fixture:credits');
  });
  test('does not turn a confirmed blocked purchase into an unknown outcome when the follow-up read fails', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true; purchaseFailure = 'intent'; failCommerceAfterPurchase = true; commerce.payments.mode = 'unconfigured';
    if (commerce.wallets?.[1]) commerce.wallets[1].amount = '10000000';
    await render(); await chooseOffer();
    const buy = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.startsWith('Buy Buy extra credits'));
    if (!buy) throw new Error('Missing purchase');
    await act(async () => buy.click());
    expect(purchaseRequests).toBe(1);
    expect(host.textContent).not.toContain('The request outcome is unknown');
    expect(host.textContent).not.toContain('Submit this payment again');
    expect(host.textContent).toContain('Could not read');
  });
  test('does not expose legacy counters when old-server coverage is unknown', async () => {
    useI18nStore.getState().setLocale('en'); legacyCoverageUnknown = true;
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('does not report usage recording coverage');
    expect(host.textContent).not.toContain('9007199254740993');
    expect([...host.querySelectorAll('button')].some((item) => item.textContent === 'Token details')).toBe(false);
  });
  test('keeps native request/token dimensions and explicit recorded legacy zero distinct', async () => {
    useI18nStore.getState().setLocale('en');
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', usage_coverage: { legacy_token_calls: '1', native_metered_calls: '2' },
      native_usage: [{ operation: 'chat', measurements: [
        { key: 'requests', unit: 'request', quantity: { value: '9007199254740993', scale: 0 } },
        { key: 'input', unit: 'token', quantity: { value: '17', scale: 0 } },
      ] }, { operation: 'transcription', measurements: [{ key: 'audio', unit: 'audio_second', quantity: { value: '1001', scale: 3 } }] }] };
    await render(false, 'usage');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('9007199254740993 requests'); expect(host.textContent).toContain('17 tokens');
    expect(host.textContent).toContain('1.001 audio seconds');
    expect(host.textContent).toContain('Reported input tokens0');
  });
  test('rejects malformed native data in the renderer boundary instead of displaying it as zero', async () => {
    useI18nStore.getState().setLocale('en');
    nativeOverride = { ...nativeRequestSummary, visibility: 'account', native_usage: [{ operation: 'chat', measurements: [{ key: 'requests', unit: 'request', quantity: { value: '01', scale: 0 } }] }] };
    await render(false, 'usage');
    expect(host.textContent).toContain('Could not read this consumption report');
    expect(host.textContent).not.toContain('01 requests');
  });
  test('disables only unavailable offers while retaining balances and recovery history', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true;
    const offer = commerce.offers?.[0]; if (!offer) throw new Error('Missing fixture offer');
    offer.salesReadiness = { ready: false, reason: 'credit_rates_unavailable' };
    await render(); await act(async () => button('Buy extra credits').click());
    const option = host.querySelector<HTMLButtonElement>('[data-platform-offer][aria-label="Buy extra credits"]');
    expect(option?.disabled).toBe(true); expect(host.textContent).toContain('complete its model credit rates');
    expect(host.textContent).toContain('9007199254');
    expect(purchaseRequests).toBe(0);
  });
  for (const failure of ['intent', 'http', 'uncertain'] as const) test(`handles stale-catalog purchase ${failure} without treating every 409 as definitive`, async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true; purchaseFailure = failure; commerce.payments.mode = 'unconfigured';
    if (commerce.wallets?.[1]) commerce.wallets[1].amount = '10000000';
    commerce.orders = [{ id: 'paid-before', productId: 'llmrouter', offerName: 'Previously paid benefit', amount: '1000000', paymentStatus: 'PAID', fulfillmentStatus: 'FULFILLED', refundStatus: '' }];
    await render(); await chooseOffer();
    const buy = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.startsWith('Buy Buy extra credits'));
    if (!buy) throw new Error('Missing purchase');
    await act(async () => buy.click());
    expect(purchaseRequests).toBe(1);
    if (failure === 'uncertain') {
      expect(host.textContent).toContain('has no confirmed result yet');
    } else {
      expect(host.textContent).toContain('complete its model credit rates');
      expect(host.textContent).not.toContain('Submit this payment again');
      expect(host.textContent).toContain('9007199254');
      await tab('Orders');
      expect(host.textContent).toContain('Buy extra credits');
      expect(host.textContent).toContain('CNY 1.00');
      expect(host.textContent).toContain('Payment: Paid · Fulfillment: Fulfilled');
    }
  });
  test('loads and refreshes the SuperWagie summary without requesting recent calls', async () => {
    useI18nStore.getState().setLocale('en'); usageStatus = 403;
    const firstRead = fetchFixture.mock.calls.length;
    await render(false, 'usage');
    expect(host.textContent).not.toContain('Recent SuperWagie calls');
    expect(host.textContent).toContain('do not have permission');
    expect(host.textContent).not.toContain('9007199254740993');
    expect(host.textContent).not.toContain('Native Router model');
    expect(/UniHub|LLMRouter/i.test(host.textContent ?? '')).toBe(false);
    expect(nativeReportRequests).toBe(0);
    usageStatus = 200;
    await act(async () => button('Refresh usage').click());
    expect(host.textContent).not.toContain('9007199254740993');
    expect(button('Measurement details').getAttribute('aria-expanded')).toBe('false');
    await act(async () => button('Measurement details').click());
    expect(host.textContent).toContain('9007199254740993');
    expect([...tabContent().querySelectorAll('dl dt')].map((item) => item.textContent)).toEqual(['Credits used', 'Calls', 'Settled calls']);
    expect([...tabContent().querySelectorAll('dl dd')].map((item) => item.textContent)).toEqual(['Unavailable', '3', '2']);
    expect(host.textContent).not.toContain('CNY 0.000081');
    expect(host.textContent).not.toContain('0.000017 credits');
    expect([...host.querySelectorAll('button')].some((item) => item.textContent === 'Billing details')).toBe(false);
    expect(host.textContent).toContain('still incomplete');
    expect(host.textContent).not.toContain('Recent SuperWagie calls');
    expect(host.textContent).not.toContain('Could not read this consumption report');
    const usageReads = fetchFixture.mock.calls.slice(firstRead).map(([path]) => String(path));
    expect(usageReads.some((path) => path.endsWith('/usage/team-a/activity'))).toBe(true);
    expect(usageReads.some((path) => path.endsWith('/usage/team-a/calls'))).toBe(false);
    expect(nativeReportRequests).toBe(0);
    expect(/UniHub|LLMRouter/i.test(host.textContent ?? '')).toBe(false);
  });

  test('shows the server registration cooldown without starting a login request', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; registrationLimited = true;
    await render(); await act(async () => button('Create account').click());
    await fill('unihub-username', 'newuser'); await fill('unihub-password', 'abcdefgh'); await submit();
    expect(host.textContent).toContain('Wait 2m 5s');
    await fill('unihub-password', 'differentpassword');
    expect(host.textContent).toContain('Wait 2m 5s');
    expect(passwordRequests).toBe(0);
    await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
    expect(host.textContent).toContain('请等待 2 分 5 秒');
  });
  test('counts down a login lockout and asks the user to retry when the wait ends', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    const started = Date.now(); const clock = spyOn(Date, 'now'); clock.mockReturnValue(started);
    try {
      nextPasswordResponse = Promise.resolve(Response.json({ error: 'rate_limited', retry_after: 2 }, { status: 429 }));
      await render(); await fill('unihub-username', 'alice'); await fill('unihub-password', 'abcdefgh'); await submit();
      expect(host.textContent).toContain('Wait 0m 2s');
      clock.mockReturnValue(started + 1000);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
      expect(host.textContent).toContain('Wait 0m 1s');
      clock.mockReturnValue(started + 2000);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 1100)); });
      expect(host.textContent).toContain('waiting period has ended');
      expect(passwordRequests).toBe(1);
      expect(host.textContent).not.toContain('Alice');
    } finally { clock.mockRestore(); }
  });
  test('keeps a generic rate limit message when the server sends an invalid wait duration', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    nextPasswordResponse = Promise.resolve(Response.json({ error: 'rate_limited', retry_after: 'untrusted-wait' }, { status: 429 }));
    await render(); await fill('unihub-username', 'alice'); await fill('unihub-password', 'abcdefgh'); await submit();
    expect(host.textContent).toContain('Too many attempts');
    expect(host.textContent).not.toContain('untrusted-wait');
    expect(host.querySelector('[role="timer"]')).toBeNull();
  });
  test('registers with an eight-character lowercase password including the username', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; registrationUnknown = false;
    await render(); await act(async () => button('Create account').click());
    await fill('unihub-username', 'newuser'); await fill('unihub-password', 'newusera');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.minLength).toBe(8);
    await submit();
    expect(registrationBodies[0]?.password).toBe('newusera');
    expect(host.textContent).toContain('Account created');
  });
  test('shows a specific length issue while typing and preserves invalid input for correction', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    await render(); await act(async () => button('Create account').click());
    await fill('unihub-username', 'newuser'); await fill('unihub-password', '😀'.repeat(7));
    expect(host.textContent).toContain('at least 8 characters');
    expect(host.querySelector('#unihub-password')?.getAttribute('aria-invalid')).toBe('true');
    await submit();
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('😀'.repeat(7));
    expect(registrationBodies).toHaveLength(0);
    await fill('unihub-password', '😀'.repeat(8));
    expect(host.querySelector('#unihub-password')?.getAttribute('aria-invalid')).not.toBe('true');
    await submit();
    expect(registrationBodies[0]?.password).toBe('😀'.repeat(8));
  });
  test('explains a control character before creating a registration intent', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    await render(); await act(async () => button('Create account').click());
    await fill('unihub-username', 'newuser'); await fill('unihub-password', 'abcdefgh\u0001');
    expect(host.textContent).toContain('control characters');
    await submit();
    expect(registrationBodies).toHaveLength(0);
  });
  test('explains a provider password requirement without displaying arbitrary upstream content', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    registrationPasswordRejection = ['special_character_required'];
    try {
      await render(); await act(async () => button('Create account').click());
      await fill('unihub-username', 'newuser'); await fill('unihub-password', 'abcdefgh'); await submit();
      expect(host.textContent).toContain('requires a special character');
      registrationPasswordRejection = ['untrusted-password-detail'];
      await fill('unihub-password', 'abcdefgh'); await submit();
      expect(host.textContent).not.toContain('untrusted-password-detail');
      expect(host.textContent).toContain('password was rejected');
    } finally { registrationPasswordRejection = null; }
  });
  test('reveals and hides the registration password without submitting or changing it', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    await render();
    await act(async () => button('Create account').click());
    await fill('unihub-password', 'SyntheticPassword9!');
    const input = host.querySelector<HTMLInputElement>('#unihub-password');
    expect(input?.type).toBe('password');
    const reveal = host.querySelector<HTMLButtonElement>('button[aria-label="Show password"]');
    expect(reveal).not.toBeNull();
    await act(async () => reveal?.click());
    expect(input?.type).toBe('text');
    expect(input?.value).toBe('SyntheticPassword9!');
    expect(registrationBodies).toHaveLength(0);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Hide password"]')?.click());
    expect(input?.type).toBe('password');
  });
  test('keeps model lock recovery guidance actionable without exposing storage internals', async () => {
    useI18nStore.getState().setLocale('en');
    nextAccountResponse = Promise.resolve(Response.json({ ...signedIn, modelUnavailableReason: 'platform_store_busy' }));
    await render();
    expect(host.textContent).toContain('Model calls are temporarily unavailable');
    expect(host.textContent).toContain('Contact your administrator');
    expect(host.textContent).toContain('confirm any unsettled calls before continuing');
    expect(/unihub|writer\.lock|state\.json/i.test(host.textContent ?? '')).toBe(false);
    await tab('Personal details');
    expect(host.textContent).toContain('confirm any unsettled calls before continuing');
    await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
    expect(host.textContent).toContain('请联系管理员核对账户服务');
    expect(host.textContent).toContain('确认未结算调用的状态');
  });
  test('distinguishes an unavailable locking dependency from a lock conflict', async () => {
    useI18nStore.getState().setLocale('en');
    nextAccountResponse = Promise.resolve(Response.json({ ...signedIn, modelUnavailableReason: 'platform_store_lock_unavailable' }));
    await render();
    expect(host.textContent).toContain('check the account service configuration before trying again');
    expect(host.textContent).not.toContain('confirm any unsettled calls before continuing');
    expect(/unihub|writer\.lock/i.test(host.textContent ?? '')).toBe(false);
  });
  test('keeps account details visible for an unfamiliar model failure reason', async () => {
    useI18nStore.getState().setLocale('en');
    nextAccountResponse = Promise.resolve(Response.json({ ...signedIn, modelUnavailableReason: 'future_reason' }));
    await render();
    expect(host.textContent).not.toContain('Platform models are not enabled');
    expect(host.textContent).toContain('Fixture plan');
    expect(host.textContent).not.toContain('locking support is unavailable');
  });
  test('remembers the successful login username across sign-out and remount with an empty password', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    switchRuntimeEndpoint({ apiBaseUrl: 'http://remembered-runtime.test', runtimeKey: 'test-remembered-runtime' });
    await render();
    await fill('unihub-username', ' alice@example.test '); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await signOut();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice@example.test');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    await act(async () => root.unmount()); host.remove(); await render();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice@example.test');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    const storedValues = Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index) ?? ''));
    expect(storedValues).toContain('alice@example.test');
    expect(storedValues.some((value) => value?.includes('SyntheticPassword9!'))).toBe(false);
  });
  test('retains the last successful username after an unsuccessful login', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    switchRuntimeEndpoint({ apiBaseUrl: 'http://failed-login-runtime.test', runtimeKey: 'test-failed-login-runtime' });
    await render();
    await fill('unihub-username', 'alice'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await signOut();
    passwordLoginFailed = true;
    await fill('unihub-username', 'mistyped-account'); await fill('unihub-password', 'WrongSyntheticPassword9!'); await submit();
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    const alertBox = host.querySelector('[role="alert"]');
    expect(alertBox?.textContent).toContain('Create a new account');
    expect(alertBox?.textContent).toContain('Forgot password?');
    await act(async () => root.unmount()); host.remove(); await render();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
  });
  test('keeps usernames isolated when switching connected runtimes', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    switchRuntimeEndpoint({ apiBaseUrl: 'http://username-a.test', runtimeKey: 'test-username-a' });
    await render();
    await fill('unihub-username', 'alice'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await signOut();
    await fill('unihub-password', 'UnsubmittedPassword9!');
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://username-b.test', runtimeKey: 'test-username-b' }));
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    await fill('unihub-username', 'bob'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await signOut();
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://username-a.test', runtimeKey: 'test-username-a' }));
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
  });
  test('allows password login when browser storage is unavailable', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('Storage unavailable'); } });
    try {
      await render();
      expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
      await fill('unihub-username', 'alice'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
      expect(host.textContent).toContain('Alice');
      expect(host.querySelector('#unihub-password')).toBeNull();
    } finally {
      if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });
  test('ignores malformed remembered usernames without blocking login', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    switchRuntimeEndpoint({ apiBaseUrl: 'http://malformed-username.test', runtimeKey: 'test-malformed-username' });
    localStorage.setItem('superwagie.unihub.login-username.v1:test-malformed-username', 'x'.repeat(65));
    await render();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
    await fill('unihub-username', 'alice'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await signOut();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice');
  });
  test('discards a successful login response from a previous runtime', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    switchRuntimeEndpoint({ apiBaseUrl: 'http://late-login-a.test', runtimeKey: 'test-late-login-a' });
    await render();
    let complete: (response: Response) => void = () => { throw new Error('Missing login response'); };
    nextPasswordResponse = new Promise<Response>((resolve) => { complete = resolve; });
    await fill('unihub-username', 'alice'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://late-login-b.test', runtimeKey: 'test-late-login-b' }));
    await act(async () => complete(Response.json(signedIn)));
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://late-login-a.test', runtimeKey: 'test-late-login-a' }));
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
  });
  test('does not use a previous identity’s payer or membership', async () => {
    useI18nStore.getState().setLocale('en');
    identityUser = { id: 'actor-b', name: 'Bob', email: 'bob@example.test' };
    await render();
    expect(host.querySelector('[data-platform-account-name]')?.textContent).toBe('Bob');
    expect(host.querySelector('[aria-label="Billing account"]')).toBeNull();
    expect(host.textContent).not.toContain('Fixture plan');
    await tab('Personal details');
    expect(host.querySelector('#unihub-profile-username')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read');
  });
  test('shows personal details while a financial account read fails', async () => {
    useI18nStore.getState().setLocale('en'); failed = true; await render(false, 'profile');
    expect(host.querySelector('#unihub-profile-username')?.textContent).toBe('alice');
    expect(host.querySelector('input#unihub-profile-username')).toBeNull();
    expect(host.querySelector('#unihub-new-password')).not.toBeNull();
    expect(host.textContent).not.toContain('9007199254');
  });
  test('updates only the display name while the login username stays fixed', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    await fill('unihub-profile-display-name', 'New display name');
    await submit();
    expect(profileWrites).toEqual([{ displayName: 'New display name' }]);
    expect(host.querySelector('#unihub-profile-username')?.textContent).toBe('alice');
    expect(host.querySelector<HTMLInputElement>('#unihub-profile-display-name')?.value).toBe('New display name');
    expect(host.querySelector('[data-platform-account-name]')?.textContent).toBe('New display name');
    await fill('unihub-profile-display-name', '');
    await submit();
    expect(host.querySelector('[data-platform-account-name]')?.textContent).toBe('alice');
  });
  test('omits the username field when the profile has no username', async () => {
    useI18nStore.getState().setLocale('en');
    profile.username = '';
    await render(false, 'profile');
    expect(host.querySelector('#unihub-profile-username')).toBeNull();
    expect(host.textContent).not.toContain('Your sign-in username cannot be changed.');
    expect(host.querySelector('#unihub-profile-email')?.textContent).toBe('alice@example.test');
    expect(host.querySelector<HTMLInputElement>('#unihub-profile-display-name')?.value).toBe('Alice');
  });
  test('keeps profile read failure visible without inventing an empty profile', async () => {
    useI18nStore.getState().setLocale('en'); profileFail = true; await render(false, 'profile');
    expect(host.querySelector('#unihub-profile-username')).toBeNull();
    expect(host.textContent).toContain('Could not read');
    expect(profileWrites).toHaveLength(0);
  });
  test('clears every password field before rejecting mismatched confirmation', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    await fill('unihub-current-password', 'OriginalPassword123');
    await fill('unihub-new-password', 'DifferentPassword123');
    await fill('unihub-confirm-password', 'OtherPassword123');
    const form = host.querySelector('#unihub-new-password')?.closest('form');
    await act(async () => form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(passwordWrites).toHaveLength(0);
    expect(host.textContent).toContain('new passwords do not match');
    for (const id of ['unihub-current-password', 'unihub-new-password', 'unihub-confirm-password']) expect(host.querySelector<HTMLInputElement>(`#${id}`)?.value).toBe('');
  });
  test('sends the current and new password once and returns to sign-in', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    await fill('unihub-current-password', 'OriginalPassword123');
    await fill('unihub-new-password', 'DifferentPassword123');
    await fill('unihub-confirm-password', 'DifferentPassword123');
    const form = host.querySelector('#unihub-new-password')?.closest('form');
    await act(async () => form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(passwordWrites).toEqual([{ currentPassword: 'OriginalPassword123', newPassword: 'DifferentPassword123' }]);
    expect(host.querySelector('#unihub-new-password')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    expect(host.textContent).toContain('Sign in');
  });
  test('rejects oversized or non-image avatars before an upload request', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    for (const file of [new File([new Uint8Array(512 * 1024 + 1)], 'big.png', { type: 'image/png' }), new File(['text'], 'file.txt', { type: 'text/plain' })]) {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error('Avatar input missing');
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    }
    expect(avatarWrites).toBe(0);
    expect(host.textContent).toContain('no larger than 512 KiB');
  });

  test('loads uploaded avatar bytes and revokes its object URL on leaving the profile', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    const revoke = spyOn(URL, 'revokeObjectURL');
    try {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error('Avatar input missing');
      Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([137, 80, 78, 71])], 'avatar.png', { type: 'image/png' })], configurable: true });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
      expect(avatarWrites).toBe(1);
      const image = host.querySelector<HTMLImageElement>('[data-settings-item="platform-account.avatar"] img[alt="Avatar"]');
      expect(image?.src.startsWith('blob:')).toBe(true);
      const objectURL = image?.src;
      await tab('Membership and usage');
      expect(revoke.mock.calls.some(([value]) => value === objectURL)).toBe(true);
      const portrait = host.querySelector<HTMLImageElement>('[data-platform-account-identity] img[alt="Avatar"]');
      expect(portrait?.src.startsWith('blob:')).toBe(true);
      const portraitURL = portrait?.src;
      expect(revoke.mock.calls.some(([value]) => value === portraitURL)).toBe(false);
      await signOut();
      expect(revoke.mock.calls.some(([value]) => value === portraitURL)).toBe(true);
    } finally { revoke.mockRestore(); }
  });

  test('does not upload a selected avatar into a new runtime after its file read finishes', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'profile');
    let complete: (value: ArrayBuffer) => void = () => { throw new Error('File read missing'); };
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'avatar.png', { type: 'image/png' });
    const read = spyOn(file, 'arrayBuffer').mockImplementation(() => new Promise<ArrayBuffer>((resolve) => { complete = resolve; }));
    try {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]');
      if (!input) throw new Error('Avatar input missing');
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
      await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://avatar-runtime.test', runtimeKey: 'test-avatar-runtime' }));
      await act(async () => complete(new Uint8Array([137, 80, 78, 71]).buffer));
      expect(avatarWrites).toBe(0);
    } finally { read.mockRestore(); }
  });

  test('opens personal details for an avatar search result while another tab is selected', async () => {
    useI18nStore.getState().setLocale('en'); await render(false, 'billing');
    expect(host.querySelector('input[type="file"]')).toBeNull();
    await act(async () => preparePlatformAccountTarget('platform-account.avatar'));
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
  });

  test('renders membership and integer credit units and signs out independently', async () => {
    useI18nStore.getState().setLocale('en'); await render();
    expect(host.textContent).toContain('Alice'); expect(host.textContent).toContain('Fixture plan'); expect(host.textContent).toContain('9007199254');
    expect(host.querySelector('[data-settings-item="platform-account.account"]')).not.toBeNull();
    await signOut();
    expect(logoutCount).toBe(1); expect(host.textContent).not.toContain('9007199254'); expect(host.textContent).toContain('Sign in');
  });
  test('shows a signed-in identity label when session details are empty and the profile is unavailable', async () => {
    useI18nStore.getState().setLocale('en');
    identityUser = { ...signedIn.user, name: '', email: '' };
    profileFail = true;
    nextAccountResponse = Promise.resolve(Response.json({ ...signedIn, user: identityUser }));
    await render();
    expect(host.querySelector('[data-settings-item="platform-account.login"]')?.textContent).toContain('Signed in');
    await tab('Personal details');
    expect(button('Sign out')).toBeDefined();
  });
  test('clears prior account data after a failed refresh', async () => {
    useI18nStore.getState().setLocale('en'); await render(); failed = true;
    await act(async () => button('Refresh account').click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read'); expect(host.textContent).not.toContain('9007199254');
  });
  test('recovers from a lost logout request without reporting that the account is signed out', async () => {
    useI18nStore.getState().setLocale('en'); await render(); lostLogoutResponse = true;
    await signOut();
    expect(host.textContent).not.toContain('Alice'); expect(host.querySelector('[data-settings-item="platform-account.login"]')?.textContent).toContain('Could not read');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read');
    await act(async () => button('Refresh').click()); expect(host.textContent).toContain('Alice');
    await signOut(); expect(host.textContent).toContain('Sign in'); expect(logoutCount).toBe(1);
  });
  test('formats CREDIT/6 exactly and renders the selected account name and kind', async () => {
    useI18nStore.getState().setLocale('en'); signedIn.credits.available = '2999920'; await render();
    expect(tabContent().querySelector('dl dd')?.textContent).toBe('2');
    expect(host.querySelector('[data-platform-account-summary] dd')?.textContent).toBe('2');
    expect(host.textContent).not.toContain('0.000007');
    const picker = host.querySelector('[aria-label="Billing account"]');
    expect(picker?.textContent).toContain('Team A'); expect(picker?.textContent).toContain('Team'); expect(picker?.textContent).not.toContain('team-a');
  });
  test('keeps the confirmed expiry and zero spendable credits in the sidebar for an expired membership', async () => {
    useI18nStore.getState().setLocale('en');
    const paidThrough = '2025-01-01T16:30:00Z';
    nextAccountResponse = Promise.resolve(Response.json({
      ...signedIn,
      productCreditWallet: true,
      credits: { ...signedIn.credits, available: '0', activeMembership: false, membershipPaidThrough: paidThrough },
    }));
    await render(false, 'profile');
    const summary = host.querySelector('[data-platform-account-summary]');
    expect(summary?.querySelector('dd')?.textContent).toBe('0');
    expect(summary?.textContent).toContain('Expired');
    expect(summary?.querySelector('time')?.dateTime).toBe(paidThrough);
    expect(summary?.querySelector('time')?.textContent).toBe('Paid through 1/2/2025');
  });
  test('shows enabled model status and reconciles an unknown call without model generation', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = true; useSessionUIStore.setState({ currentSessionId: 'ses-platform' }); await render(false, 'usage');
    expect(/UniHub|LLMRouter/i.test(host.textContent ?? '')).toBe(false); expect(host.textContent).toContain('Outcome unknown'); expect(host.textContent).toContain('Team A');
    expect(host.textContent).not.toContain('not enabled');
    const reconcile = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Check settlement status');
    expect(reconcile).toBeDefined(); await act(async () => reconcile?.click());
    expect(reconcileCount).toBe(1); expect(host.textContent).toContain('Settled'); expect(host.textContent).not.toContain('Outcome unknown');
    expect(host.textContent).toContain('0 credits');
    expect(host.textContent).toContain('CNY 1.25');
    expect(host.textContent).toContain('33 quota units');
    expect(host.textContent).toContain('The original billing unit is unavailable.');
    expect(host.textContent).not.toContain('{points}');
  });
  test('keeps an existing task visible and reconcilable while new model calls are unavailable', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = false; modelRecoveryAvailable = true;
    useSessionUIStore.setState({ currentSessionId: 'ses-platform' }); await render(false, 'usage');
    expect(host.textContent).toContain('Outcome unknown');
    const reconcile = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Check settlement status');
    expect(reconcile).toBeDefined(); await act(async () => reconcile?.click());
    expect(reconcileCount).toBe(1); expect(host.textContent).toContain('Settled');
  });
  test('discovers independent media tasks and only reconciles after a user action', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = false; modelRecoveryAvailable = true; mediaHistory = true;
    await render(false, 'usage');
    expect(host.textContent).toContain('voice-model');
    expect(host.textContent).not.toContain('image-model');
    expect(reconcileCount).toBe(0);
    await act(async () => button('Load more').click());
    expect(host.textContent).toContain('image-model');
    expect(mediaHistoryRequests).toBe(2);
    expect(reconcileCount).toBe(0);
    const reconcile = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Check settlement status');
    expect(reconcile).toBeDefined(); await act(async () => reconcile?.click());
    expect(reconcileCount).toBe(1);
    mediaHistory = false; mediaHistoryRequests = 0;
  });
  test('does not display media history returned after a runtime change', async () => {
    useI18nStore.getState().setLocale('en'); modelRecoveryAvailable = true;
    let complete!: (response: Response) => void;
    mediaHistoryResponse = new Promise<Response>((resolve) => { complete = resolve; });
    await render(false, 'usage');
    authSignedOut = true;
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://media-other-runtime.test', runtimeKey: 'media-other-runtime' }));
    await act(async () => complete(Response.json({ tasks: [{ sessionID: 'media_' + 'a'.repeat(32), model: 'old-private-model' }], nextCursor: null })));
    expect(host.textContent).not.toContain('old-private-model');
  });
  test('explains when account changes require restarting SuperWagie', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = true; scopeRestart = true;
    useSessionUIStore.setState({ currentSessionId: 'ses-platform' }); await render(false, 'usage');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Restart SuperWagie');
    await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('重启犇马');
  });
  test('clears the previous task when reconciliation requires a restart', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = true;
    useSessionUIStore.setState({ currentSessionId: 'ses-platform' }); await render(false, 'usage');
    expect(host.textContent).toContain('Outcome unknown'); scopeRestart = true;
    await act(async () => button('Check settlement status').click());
    expect(host.textContent).toContain('Restart SuperWagie'); expect(host.textContent).not.toContain('Outcome unknown');
  });
  test('shows pending settlement while the task remains blocked', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = true; taskState.calls[0].status = 'DELIVERED'; useSessionUIStore.setState({ currentSessionId: 'ses-platform' }); await render(false, 'usage');
    expect(host.textContent).toContain('Awaiting settlement'); expect(host.textContent).toContain('unsettled call'); expect(host.textContent).not.toContain('Outcome unknown');
  });
  test('omits task details for an unbound session without reporting a failure', async () => {
    useI18nStore.getState().setLocale('en'); modelEnabled = true; unboundTask = true; useSessionUIStore.setState({ currentSessionId: 'ses-unbound' }); await render(false, 'usage');
    expect(/UniHub|LLMRouter/i.test(host.textContent ?? '')).toBe(false); expect(host.querySelector('[role="alert"]')).toBeNull(); expect(host.textContent).not.toContain('Check settlement status');
  });
  test('shows translated unsupported state and makes no account request in VS Code', async () => {
    await render(true); await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
    expect(host.textContent).toContain('暂不支持'); expect(readCount).toBe(0); expect(host.querySelector('[data-settings-item="platform-account.login"]')).not.toBeNull();
  });
  test('recovers uncertain registration with its original key and no password across remount', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true;
    localStorage.setItem(`superwagie.unihub.login-username.v1:${encodeURIComponent(getRuntimeKey())}`, 'previous-account');
    await render();
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('previous-account');
    await act(async () => button('Create account').click());
    await fill('unihub-username', 'new-account'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    expect(registrationBodies).toHaveLength(1); expect(registrationBodies[0]?.password).toBe('SyntheticPassword9!');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
    expect(JSON.stringify([...Array(localStorage.length)].map((_, i) => localStorage.getItem(localStorage.key(i) ?? '')))).not.toContain('SyntheticPassword9!');
    await act(async () => root.unmount()); host.remove(); await render();
    expect(host.textContent).toContain('Registration outcome is unknown');
    expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('new-account');
    registrationLimited = true; await submit();
    expect(host.textContent).toContain('Too many attempts');
    expect(button('Check original registration')).toBeDefined();
    registrationLimited = false;
    registrationUnknown = false; await submit();
    expect(registrationBodies).toHaveLength(3); expect(registrationBodies[1]?.idempotencyKey).toBe(registrationBodies[0]?.idempotencyKey); expect(registrationBodies[2]?.idempotencyKey).toBe(registrationBodies[0]?.idempotencyKey);
    expect(registrationBodies[1]?.password).toBeUndefined(); expect(registrationBodies[2]?.password).toBeUndefined(); expect(host.textContent).toContain('Account created');
    expect(passwordRequests).toBe(0);
    await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    expect(passwordRequests).toBe(1); expect(host.textContent).toContain('Alice'); expect(host.querySelector('#unihub-password')).toBeNull();
  });
  test('recovers a browser-lost registration with the same key after passwordless recovery requires the password', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; lostRegistrationResponse = true; registrationUnknown = false; await render();
    await act(async () => button('Create account').click());
    await fill('unihub-username', 'new-account'); await fill('unihub-password', 'SyntheticPassword9!'); await fill('unihub-display-name', 'Display'); await submit();
    expect(registrationBodies).toHaveLength(1); expect(registrationBodies[0]?.password).toBe('SyntheticPassword9!');
    await act(async () => root.unmount()); host.remove(); await render();
    registrationPasswordRequired = true; await submit();
    expect(host.textContent).toContain('Re-enter the password from your original registration');
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.disabled).toBe(false);
    expect([...host.querySelectorAll('button')].find((item) => item.textContent === 'Create account' && item.type === 'submit')).toBeDefined();
    await fill('unihub-password', 'SyntheticPassword9!');
    expect(JSON.stringify([...Array(localStorage.length)].map((_, i) => localStorage.getItem(localStorage.key(i) ?? '')))).not.toContain('SyntheticPassword9!');
    await act(async () => root.unmount()); host.remove(); await render();
    expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe(''); expect(host.querySelector<HTMLInputElement>('#unihub-password')?.disabled).toBe(true);
    await submit(); expect(registrationBodies[2]?.password).toBeUndefined();
    await fill('unihub-password', 'SyntheticPassword9!'); registrationPasswordRequired = false; await submit();
    expect(registrationBodies).toHaveLength(4);
    expect(registrationBodies[1]?.idempotencyKey).toBe(registrationBodies[0]?.idempotencyKey);
    expect(registrationBodies[2]?.idempotencyKey).toBe(registrationBodies[0]?.idempotencyKey);
    expect(registrationBodies[3]?.idempotencyKey).toBe(registrationBodies[0]?.idempotencyKey);
    expect(registrationBodies[1]?.password).toBeUndefined(); expect(registrationBodies[3]?.password).toBe('SyntheticPassword9!');
    expect(registrationBodies[3]?.username).toBe('new-account'); expect(registrationBodies[3]?.displayName).toBe('Display'); expect(host.textContent).toContain('Account created');
  });
  test('shows the sign-in form when the platform session has expired', async () => {
    useI18nStore.getState().setLocale('en'); expiredAccount = true; await render();
    expect(host.textContent).toContain('Your account session expired'); expect(host.querySelector('#unihub-username')).not.toBeNull();
    expect(button('Forgot password?')).toBeDefined();
  });
  test('opens the UniHub password recovery page from the sign-in form', async () => {
    useI18nStore.getState().setLocale('en'); expiredAccount = true; await render();
    const open = spyOn(browser, 'open').mockImplementation(() => null);
    try {
      await act(async () => button('Forgot password?').click());
      expect(open.mock.calls[0]).toEqual(['https://unihub.example.test/auth/recovery/request', '_blank', 'noopener,noreferrer']);
    } finally { open.mockRestore(); }
  });
  test('rejects an oversized registration password before creating the registration intent', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; await render();
    await act(async () => button('Create account').click());
    await fill('unihub-username', 'new-account'); await fill('unihub-password', `${'a'.repeat(71)}é`); await submit();
    expect(host.textContent).toContain('password is too long');
    expect(registrationBodies).toHaveLength(0); expect(localStorage.length).toBe(0);
  });
  test('accepts a registration password at 72 UTF-8 bytes', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; registrationUnknown = false; await render();
    await act(async () => button('Create account').click());
    await fill('unihub-username', 'new-account'); await fill('unihub-password', `${'a'.repeat(70)}é`); await submit();
    expect(registrationBodies[0]?.password).toBe(`${'a'.repeat(70)}é`); expect(host.textContent).toContain('Account created');
  });
  test('retains login compatibility for passwords longer than 72 UTF-8 bytes', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; await render();
    await fill('unihub-username', 'new-account'); await fill('unihub-password', `${'a'.repeat(71)}é`); await submit();
    expect(passwordRequests).toBe(1); expect(host.textContent).toContain('Alice');
  });
  test('limits the registration display name to 80 Unicode code points', async () => {
    useI18nStore.getState().setLocale('en'); authSignedOut = true; await render();
    await act(async () => button('Create account').click());
    await fill('unihub-display-name', '😀'.repeat(81));
    expect(host.querySelector<HTMLInputElement>('#unihub-display-name')?.value).toBe('😀'.repeat(80));
    await fill('unihub-username', 'new-account'); await fill('unihub-password', 'SyntheticPassword9!'); await submit();
    expect(registrationBodies[0]?.displayName).toBe('😀'.repeat(80));
  });
  test('keeps financial controls restricted while members can read credits', async () => {
    useI18nStore.getState().setLocale('en'); await render();
    expect(host.textContent).toContain('billing administrator'); expect(host.textContent).toContain('9007199254');
    expect(host.querySelector('#unihub-recharge-amount')).toBeNull(); expect(rechargeRequests).toBe(0); expect(settlementRequests).toBe(0);
  });
  test('shows authoritative refunded and unknown membership states even with a future paid-through date', async () => {
    useI18nStore.getState().setLocale('en');
    const membership = signedIn.membership[0];
    const original = { ...membership };
    try {
      membership.status = 'refunded'; membership.paid_through = '2099-06-15T12:00:00Z';
      await render();
      expect(host.textContent).toContain('Refunded');
      expect(host.textContent).toContain('2099');
      expect(host.textContent).not.toContain(' · Active');
      await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
      expect(host.textContent).toContain('已退款');
      membership.status = 'future_membership_state';
      await act(async () => button('刷新账户').click());
      expect(host.textContent).toContain('状态：future_membership_state');
      expect(host.textContent).not.toContain(' · 生效中');
      expect(rechargeRequests).toBe(0); expect(purchaseRequests).toBe(0);
    } finally { Object.assign(membership, original); }
  });

  test('shows the payer on the balance payment screen and waits for an explicit debit', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true; commerce.payments.mode = 'unconfigured';
    if (commerce.wallets?.[1]) commerce.wallets[1].amount = '10000000';
    await render();
    expect(host.querySelector('#unihub-recharge-amount')).toBeNull();
    expect(host.textContent).not.toContain('Confirm purchase');
    expect(host.textContent).not.toContain('Session expires');
    await chooseOffer();
    const checkout = host.querySelector('[data-purchase-checkout]');
    expect(checkout?.textContent).toContain('Team A');
    expect(host.querySelector('[data-platform-offer][aria-current="true"]')).not.toBeNull();
    expect(button('Buy Buy extra credits for CNY 10.00').disabled).toBe(false);
    expect(rechargeRequests).toBe(0); expect(purchaseRequests).toBe(0);
  });

  test('insufficient shared cash opens recharge and preserves the original selection', async () => {
    useI18nStore.getState().setLocale('en');
    useProductWallet = true;
    commerce.payments.canTopUp = true;
    commerce.offers?.push({
      id: 'membership-a', productId: 'superwagie', name: 'Fixture membership', accountKind: 'both',
      kind: 'membership', period: 'month', price: '20000000', monthlyCredit: '100000000', validityMonths: 1, rank: 1, sandbox: false,
    });
    const cashBefore = productWallet.cash.available;
    const topUp: NonNullable<PlatformCommerceState['checkouts']>[number] = {
      id: 'top-up', account_id: 'team-a', product_id: 'superwagie', provider: 'wechat', walletTopUp: true, offer_name: '',
      amount: '10000000', currency: 'CNY', payment_status: 'PENDING', fulfillment_status: 'NOT_STARTED', refund_status: '',
      expires_at: new Date(Date.now() + 600_000).toISOString(), created_at: new Date().toISOString(),
    };
    try {
      await render();
      await chooseOffer('Fixture membership');
      expect(host.querySelector('[data-purchase-checkout] [aria-pressed=true]')?.textContent).toBe('Shared cash balance');
      expect(host.querySelector('[data-purchase-checkout]')?.textContent).not.toContain('Buy Fixture membership for CNY 20.00');
      await act(async () => button('Top up shared cash').click());
      expect(host.querySelector('[data-platform-account-tab="wallet"]')?.getAttribute('aria-current')).toBe('page');
      const amount = host.querySelector('[data-wallet-recharge] input');
      expect(Boolean(amount)).toBe(true);
      expect(document.activeElement === amount).toBe(true);
      commerce.checkouts = [topUp];
      await act(async () => button('Refresh wallets and orders').click());
      expect(host.querySelector('[data-wallet-recharge] [data-payment-checkout]')?.getAttribute('data-payment-checkout')).toBe(topUp.id);
      productWallet.cash.available = '23200000';
      commerce.checkouts = [{ ...topUp, payment_status: 'PAID', fulfillment_status: 'FULFILLED' }];
      await act(async () => button('Refresh wallets and orders').click());
      await act(async () => host.querySelector<HTMLButtonElement>('[data-platform-account-tab="billing"]')?.click());
      expect(host.querySelector('[data-purchase-checkout] h3')?.textContent).toBe('Fixture membership');
      expect(button('Buy Fixture membership for CNY 20.00').disabled).toBe(false);
      expect(rechargeRequests).toBe(0);
      expect(purchaseRequests).toBe(0);
    } finally {
      delete commerce.payments.canTopUp;
      delete commerce.checkouts;
      productWallet.cash.available = cashBefore;
    }
  });

  test('clears a selected offer when the authoritative payer changes', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true; commerce.payments.mode = 'unconfigured';
    await render();
    await chooseOffer();
    expect(button('Buy Buy extra credits for CNY 10.00')).toBeDefined();
    try {
      signedIn.accountId = 'team-b'; commerce.accountId = 'team-b';
      signedIn.accounts.push({ id: 'team-b', kind: 'team', name: 'Team B', role: 'member' });
      await act(async () => button('Refresh account').click());
      expect(host.textContent).not.toContain('Buy Buy extra credits for CNY 10.00');
      expect(host.querySelector('[aria-label="Billing account"]')?.textContent).toContain('Team B');
      await act(async () => button('Buy extra credits').click());
      expect(host.querySelector('[data-platform-offer][aria-label="Buy extra credits"]')).not.toBeNull();
      expect(host.querySelector('[data-purchase-checkout]')).toBeNull();
      expect(rechargeRequests).toBe(0); expect(purchaseRequests).toBe(0);
    } finally {
      signedIn.accountId = 'team-a'; commerce.accountId = 'team-a'; signedIn.accounts.pop();
    }
  });


  test('drops a late account read after switching the runtime endpoint', async () => {
    useI18nStore.getState().setLocale('en');
    let resolveOld = (_value: Response) => {};
    nextAccountResponse = new Promise<Response>((resolve) => { resolveOld = resolve; });
    await render(); authSignedOut = true;
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://other-runtime.test', runtimeKey: 'test-other-runtime' }));
    expect(host.textContent).toContain('Sign in');
    await act(async () => resolveOld(Response.json(signedIn)));
    expect(host.textContent).not.toContain('Alice'); expect(host.textContent).not.toContain('9007199254');
  });
  test('compares monthly, annual and add-on products without starting a purchase', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true;
    commerce.offers?.push(
      { id: 'monthly-plan', productId: 'superwagie', name: 'Monthly plan', accountKind: 'both', kind: 'membership', period: 'month', price: '19000000', monthlyCredit: '7000000', validityMonths: 0, rank: 1, sandbox: false },
      { id: 'annual-plan', productId: 'superwagie', name: 'Annual plan', accountKind: 'both', kind: 'membership', period: 'year', price: '190000000', monthlyCredit: '7000000', validityMonths: 0, rank: 1, sandbox: false },
    );
    await render();
    await act(async () => button('Manage membership').click());
    const membershipGroup = host.querySelector('[role="group"][aria-label="Subscribe"]');
    expect(membershipGroup?.textContent).toContain('¥19.00per month');
    expect(membershipGroup?.textContent).toContain('7 credits each month');
    expect(membershipGroup?.textContent).not.toContain('Buy extra credits');
    expect(host.querySelector('[role="group"][aria-label="Buy extra credits"]')).toBeNull();
    expect(host.textContent).toContain('issue credits monthly');
    await act(async () => button('Annual').click());
    expect(host.querySelector('[role="group"][aria-label="Subscribe"]')?.textContent).toContain('¥190.00per year, paid in full');
    expect(host.querySelector('[data-platform-offer][aria-label="Monthly plan"]')).toBeNull();
    expect([...host.querySelectorAll('button')].some((item) => item.textContent === 'Buy Monthly plan for CNY 19.00')).toBe(false);
    await act(async () => button('Buy extra credits').click());
    expect(host.querySelector('[data-platform-offer][aria-label="Annual plan"]')).toBeNull();
    expect(host.querySelector('[data-platform-offer][aria-label="Buy extra credits"]')).not.toBeNull();
    expect(host.querySelector('[data-purchase-checkout]')).toBeNull();
    expect(Boolean(host.querySelector('[aria-label="Payment method"]'))).toBe(false);
    expect(purchaseRequests).toBe(0); expect(rechargeRequests).toBe(0);
    await act(async () => { useI18nStore.getState().setLocale('zh-CN'); await import('@/lib/i18n/messages/zh-CN'); });
    expect(host.textContent).toContain('订阅会员'); expect(host.textContent).toContain('加量包');
    expect(host.textContent).not.toContain('人民币 19.00 元 / 月');
    expect(host.textContent).toContain('有效期 12 个月');
    expect(host.querySelector('[data-platform-offer][aria-label="购买加量包"]')).not.toBeNull();
  });

  test('omits an unavailable annual period while keeping addons available', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true; await render();
    await act(async () => button('Manage membership').click());
    expect([...host.querySelectorAll('button')].some((item) => item.textContent === 'Annual')).toBe(false);
    expect(host.textContent).toContain('No membership offers are published for this billing period.');
    await act(async () => button('Buy extra credits').click());
    expect(host.querySelector('[role="group"][aria-label="Buy extra credits"]')?.textContent).toContain('Buy extra credits');
    expect(purchaseRequests).toBe(0);
  });

  test('shows annual membership billing and translated order states without a zero-month term', async () => {
    useI18nStore.getState().setLocale('en'); financialAccess = true;
    commerce.offers?.push({ id: 'membership-a', productId: 'superwagie', name: 'Annual membership', accountKind: 'both', kind: 'membership', period: 'year', price: '100000000', monthlyCredit: '20000000', validityMonths: 0, rank: 1, sandbox: false });
    commerce.wallets?.push({ productId: '', asset: 'CNY/6', amount: '1230000' });
    commerce.orders?.push({ id: 'order-a', productId: 'superwagie', offerName: 'Annual membership', amount: '100000000', paymentStatus: 'PAID', fulfillmentStatus: 'FULFILLED', refundStatus: '' });
    await render();
    await act(async () => button('Manage membership').click());
    expect(host.querySelector('[role="group"][aria-label="Subscribe"]')?.textContent).toContain('¥100.00per year, paid in full');
    expect(host.querySelector('[data-platform-offer][aria-label="Annual membership"]')?.textContent).toContain('20 credits each month');
    expect(host.textContent).not.toContain('0 months'); expect(host.textContent).not.toContain('Account balance');
    expect(purchaseRequests).toBe(0);
    await tab('Orders');
    expect(host.textContent).toContain('Payment: Paid · Fulfillment: Fulfilled · Refund: None');
  });

});
