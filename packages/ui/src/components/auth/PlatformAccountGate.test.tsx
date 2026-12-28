import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import type { PlatformIdentitySession } from '@/lib/platformAccount';

const browser = new Window({ url: 'http://localhost/' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement,
  Element: browser.Element,
  Event: browser.Event,
  CustomEvent: browser.CustomEvent,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true });
}

const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useI18nStore } = await import('@/lib/i18n/store');
const { PlatformAccountGate } = await import('./PlatformAccountGate');
const { useDeviceAccount, usePlatformServices } = await import('./platformServicesContext');
const { isRetiredPlatformProvider, logoutPlatformAccount, authorizePlatformAccount } = await import('@/lib/platformAccount');
const { changePlatformPassword } = await import('@/lib/platformProfile');
const { switchRuntimeEndpoint } = await import('@/lib/runtime-switch');

let root: Root;
let host: HTMLDivElement;
let response: PlatformIdentitySession;
let readResponse: (() => Promise<Response>) | null;
let logoutResponse: (() => Promise<Response>) | null;
const requests: { path: string; method: string }[] = [];
const passwordWrites: string[] = [];
let deviceFixture: ((path: string, init?: RequestInit) => Promise<Response>) | null;
const fetchFixture = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
  const path = String(input instanceof Request ? input.url : input);
  requests.push({ path, method: init?.method ?? 'GET' });
  if (deviceFixture) return deviceFixture(path, init);
  if (path.endsWith('/api/platform-account/session')) return readResponse ? readResponse() : Response.json(response);
  if (path.endsWith('/api/platform-account/password')) {
    passwordWrites.push(String(init?.body));
    return Response.json({ status: 'signed-out' });
  }
  if (path.endsWith('/api/platform-account/logout')) return logoutResponse ? logoutResponse() : Response.json({ status: 'signed-out' });
  if (path.endsWith('/api/platform-account/password-login')) return Response.json(signedIn);
  if (path.endsWith('/api/platform-account/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
  throw new Error(`Unexpected request: ${path}`);
});

const signedIn = {
  status: 'signed-in',
  user: { id: 'user-a', name: 'Alice', email: 'alice@example.test' },
  accounts: [{ id: 'account-a', kind: 'personal', name: 'Alice', role: 'owner' }],
  accountId: 'account-a',
  expiresAt: '2099-01-01T00:00:00.000Z',
  membership: [],
  credits: { available: '0', reserved: '0' },
  consoleUrl: null,
  modelService: 'unavailable',
} as const;

beforeEach(async () => {
  useI18nStore.getState().setLocale('en');
  response = { status: 'signed-out' };
  readResponse = null;
  deviceFixture = null;
  logoutResponse = null;
  requests.length = 0;
  passwordWrites.length = 0;
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

afterAll(async () => {
  fetchFixture.mockRestore();
  await browser.happyDOM.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const render = async () => {
  await act(async () => {
    root.render(<I18nProvider><PlatformAccountGate><main>Application mounted</main></PlatformAccountGate></I18nProvider>);
  });
};

test('holds the application behind account sign-in', async () => {
  await render();
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('Sign in to SuperWagie');
  expect(host.querySelector('button[aria-label="Quit SuperWagie"]')).toBeNull();
});

test('opens the application for a runtime that explicitly disables platform login', async () => {
  response = { status: 'disabled' };
  await render();
  expect(host.textContent).toContain('Application mounted');
  expect(host.querySelector('form')).toBeNull();
  expect(requests.map(({ path }) => new URL(path, 'http://localhost').pathname)).toEqual(['/api/platform-account/session']);
});

test('preserves a verified standalone workspace until the server reports a different access state', async () => {
  response = { status: 'disabled' };
  await render();
  const workspace = host.querySelector('main');
  expect(workspace).not.toBeNull();

  readResponse = () => Promise.reject(new Error('offline'));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(host.querySelector('main')).toBe(workspace);
  expect(host.querySelector('form')).toBeNull();

  readResponse = null;
  response = { status: 'signed-out' };
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(host.querySelector('main')).toBeNull();
  expect(host.textContent).toContain('Sign in to SuperWagie');
});

test('remembers the username after gate login and clears the password on sign-out', async () => {
  switchRuntimeEndpoint({ apiBaseUrl: 'http://gate-username.test', runtimeKey: 'test-gate-username' });
  await render();
  const fill = async (id: string, value: string) => {
    const field = host.querySelector<HTMLInputElement>(`#${id}`);
    if (!field) throw new Error(`Missing input ${id}`);
    await act(async () => { Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  await fill('unihub-username', 'alice');
  await fill('unihub-password', 'SyntheticPassword9!');
  await act(async () => { host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.textContent).toContain('Application mounted');
  await act(async () => { await logoutPlatformAccount(); });
  expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('alice');
  expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
});

test('clears gate credentials when switching to another signed-out runtime', async () => {
  switchRuntimeEndpoint({ apiBaseUrl: 'http://gate-a.test', runtimeKey: 'test-gate-a' });
  await render();
  await act(async () => {
    for (const [id, value] of [['unihub-username', 'alice'], ['unihub-password', 'SyntheticPassword9!']]) {
      const field = host.querySelector<HTMLInputElement>(`#${id}`);
      if (!field) throw new Error(`Missing input ${id}`);
      Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://gate-b.test', runtimeKey: 'test-gate-b' }));
  expect(host.querySelector<HTMLInputElement>('#unihub-username')?.value).toBe('');
  expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
});

test('mounts the application after the account reports a signed-in session', async () => {
  response = signedIn;
  await render();
  expect(host.textContent).toContain('Application mounted');
});

test('keeps the application blocked when account sign-in is not configured', async () => {
  response = { status: 'unconfigured' };
  await render();
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('Account login is not configured');
});

function AccountContexts() {
  const device = useDeviceAccount();
  const managed = usePlatformServices();
  return <main>{device ? 'Device account' : 'No device account'} / {managed ? 'Managed models' : 'No managed models'}</main>;
}

const deviceMethods = { passwordLogin: false, registration: false, browserLogin: false, deviceLogin: true };
const issuedCode = { authorizationUrl: 'https://portal.example.test/device/verify/11111111-2222-4333-8444-555555555555', userCode: 'ABCD-1234', interval: 1, expiresIn: 10 };
const renderHosted = () => act(async () => root.render(
  <I18nProvider><PlatformAccountGate legacyView={<div>Legacy mobile</div>}><AccountContexts /></PlatformAccountGate></I18nProvider>,
));
const clickButton = async (text: string) => {
  const button = Array.from(host.querySelectorAll('button')).find((item) => item.textContent === text);
  if (!button) throw new Error('Missing button ' + text);
  await act(async () => { button.click(); });
};
const fillNativeField = async (id: string, value: string) => {
  const field = host.querySelector<HTMLInputElement>('#' + id);
  if (!field) throw new Error('Missing input ' + id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submitNativeForm = async () => {
  await act(async () => { host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};
const waitForPoll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 1050)); });

test('Electron keeps the workspace closed when a newly selected server reports standalone mode', async () => {
  const previous = window.__OPENCHAMBER_ELECTRON__;
  window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron', arch: 'arm64' };
  try {
    response = { ...signedIn, deviceAccount: true };
    await render();
    expect(host.textContent).toContain('Application mounted');
    response = { status: 'disabled' };
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://old-host.test', runtimeKey: 'old-host' }));
    expect(host.querySelector('main')).toBeNull();
    expect(host.textContent).toContain('Account login is not configured');
  } finally { window.__OPENCHAMBER_ELECTRON__ = previous; }
});

test('hosted mobile can register, poll a device grant, and sign out without enabling managed models', async () => {
  let polls = 0;
  const intents: string[] = [];
  const open = spyOn(window, 'open').mockReturnValue(null);
  deviceFixture = async (path, init) => {
    if (path.endsWith('/session')) return Response.json({ status: 'expired', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json(deviceMethods);
    if (path.endsWith('/logout')) return Response.json({ status: 'signed-out' });
    if (path.endsWith('/login')) {
      intents.push(String(init?.body));
      return Response.json(issuedCode);
    }
    if (path.endsWith('/device/poll') && init?.method === 'POST') {
      return Response.json(++polls === 1 ? { status: 'pending' } : { ...signedIn, deviceAccount: true });
    }
    throw new Error('Unexpected fixture request');
  };
  try {
    await renderHosted();
    expect(host.querySelector('main')).toBeNull();
    expect(host.textContent).not.toContain('Legacy mobile');
    expect(host.textContent).toContain('Sign in');
    await clickButton('Create account');
    expect(intents).toEqual([JSON.stringify({ intent: 'register' })]);
    expect(open).toHaveBeenCalledWith(issuedCode.authorizationUrl, '_blank', 'noopener,noreferrer');
    expect(host.textContent).toContain(issuedCode.userCode);
    expect(polls).toBe(0);
    await waitForPoll();
    expect(host.querySelector('main')).toBeNull();
    await waitForPoll();
    expect(host.querySelector('main')?.textContent).toBe('Device account / No managed models');
    expect(isRetiredPlatformProvider('unihub')).toBe(true);
    await act(async () => { await logoutPlatformAccount(); });
    expect(host.querySelector('main')).toBeNull();
    expect(host.textContent).toContain('Create account');
  } finally { open.mockRestore(); }
});

test('native login selects a payer and shares a profile without opening a portal', async () => {
  const open = spyOn(window, 'open').mockReturnValue(null);
  let authorizationBody = '';
  deviceFixture = async (path, init) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
    if (path.endsWith('/password-login')) return Response.json({
      status: 'account_required', authorizationId: 'native-authorization',
      user: signedIn.user,
      accounts: [
        { id: 'account-a', kind: 'personal', name: 'Alice' },
        { id: 'account-b', kind: 'enterprise', name: 'Team' },
      ],
    });
    if (path.endsWith('/device/authorize')) {
      authorizationBody = String(init?.body);
      return Response.json({ ...signedIn, deviceAccount: true });
    }
    throw new Error('Unexpected native fixture request ' + path);
  };
  try {
    await renderHosted();
    await fillNativeField('unihub-username', 'alice');
    await fillNativeField('unihub-password', 'SyntheticPassword9!');
    await submitNativeForm();
    expect(host.textContent).toContain('Choose a billing account');
    expect(host.textContent).toContain('Personal · Alice');
    expect(host.querySelector('main')).toBeNull();
    await clickButton('Confirm');
    expect(JSON.parse(authorizationBody)).toMatchObject({ authorizationId: 'native-authorization', accountId: 'account-a', shareProfile: true });
    expect(host.querySelector('main')?.textContent).toBe('Device account / No managed models');
    expect(open).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
});

test('native MFA stays in the SuperWagie form', async () => {
  const open = spyOn(window, 'open').mockReturnValue(null);
  let mfaBody = '';
  deviceFixture = async (path, init) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
    if (path.endsWith('/password-login')) return Response.json({ status: 'mfa_required', authorizationId: 'native-mfa', factors: ['Totp', 'BackupCode'] });
    if (path.endsWith('/device/mfa')) {
      mfaBody = String(init?.body);
      return Response.json({ ...signedIn, deviceAccount: true });
    }
    throw new Error('Unexpected native fixture request ' + path);
  };
  try {
    await renderHosted();
    await fillNativeField('unihub-username', 'alice');
    await fillNativeField('unihub-password', 'SyntheticPassword9!');
    await submitNativeForm();
    expect(host.querySelector('main')).toBeNull();
    await fillNativeField('unihub-mfa-code', '123456');
    await submitNativeForm();
    expect(JSON.parse(mfaBody)).toMatchObject({ authorizationId: 'native-mfa', factor: 'Totp', code: '123456' });
    expect(host.querySelector('main')?.textContent).toBe('Device account / No managed models');
    expect(open).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
});

test('native authorization does not publish an old host identity after a runtime switch', async () => {
  let finish: ((response: Response) => void) | undefined;
  const runtimeA = { apiBaseUrl: 'http://native-a.test', runtimeKey: 'native-a' };
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/device/authorize')) return new Promise<Response>(resolve => { finish = resolve; });
    throw new Error('Unexpected native fixture request ' + path);
  };
  switchRuntimeEndpoint(runtimeA);
  await renderHosted();
  const continuation = authorizePlatformAccount({ authorizationId: 'native-old', accountId: 'account-a', shareProfile: true });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(finish).toBeDefined();
  await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://native-b.test', runtimeKey: 'native-b' }));
  await act(async () => { finish?.(Response.json({ ...signedIn, deviceAccount: true })); });
  const result = await continuation;
  expect(result.status).toBe('signed-in');
  expect(host.querySelector('main')).toBeNull();
});

test('an expired native account selection returns to password login', async () => {
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
    if (path.endsWith('/password-login')) return Response.json({
      status: 'account_required', authorizationId: 'native-expired', user: signedIn.user,
      accounts: [{ id: 'account-a', kind: 'personal', name: 'Alice' }, { id: 'account-b', kind: 'enterprise', name: 'Team' }],
    });
    if (path.endsWith('/device/authorize')) return Response.json({ error: 'platform_login_expired' }, { status: 400 });
    throw new Error('Unexpected native fixture request ' + path);
  };
  await renderHosted();
  await fillNativeField('unihub-username', 'alice');
  await fillNativeField('unihub-password', 'SyntheticPassword9!');
  await submitNativeForm();
  await clickButton('Confirm');
  expect(host.querySelector('#unihub-username')).not.toBeNull();
  expect(host.querySelector('main')).toBeNull();
});

test('an expired native MFA challenge returns to password login', async () => {
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
    if (path.endsWith('/password-login')) return Response.json({ status: 'mfa_required', authorizationId: 'native-expired', factors: ['Totp'] });
    if (path.endsWith('/device/mfa')) return Response.json({ error: 'platform_login_expired' }, { status: 400 });
    throw new Error('Unexpected native fixture request ' + path);
  };
  await renderHosted();
  await fillNativeField('unihub-username', 'alice');
  await fillNativeField('unihub-password', 'SyntheticPassword9!');
  await submitNativeForm();
  await fillNativeField('unihub-mfa-code', '123456');
  await submitNativeForm();
  expect(host.querySelector('#unihub-username')).not.toBeNull();
  expect(host.querySelector('main')).toBeNull();
});

test('Electron registration requests its portal window and reports a rejected URL without opening a browser', async () => {
  const previousIdentity = window.__OPENCHAMBER_ELECTRON__;
  const previousBridge = Object.getOwnPropertyDescriptor(window, '__OPENCHAMBER_DESKTOP__');
  const open = spyOn(window, 'open').mockReturnValue(null);
  const calls: string[] = [];
  window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron' };
  Object.defineProperty(window, '__OPENCHAMBER_DESKTOP__', { configurable: true, value: {
    invoke: async (command: string) => {
      if (command.includes('account_window')) calls.push(command);
      if (command === 'desktop_open_account_window') throw new Error('Invalid account portal');
      return null;
    },
  } });
  deviceFixture = async (path) => {
    if (path.endsWith('/api/platform-account/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json(deviceMethods);
    if (path.endsWith('/login')) return Response.json(issuedCode);
    throw new Error('Unexpected fixture request');
  };
  try {
    await render();
    await clickButton('Create account');
    expect(calls).toEqual(['desktop_open_account_window', 'desktop_close_account_window']);
    expect(open).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not authorize');
    expect(host.querySelector('main')).toBeNull();
  } finally {
    open.mockRestore();
    window.__OPENCHAMBER_ELECTRON__ = previousIdentity;
    if (previousBridge) Object.defineProperty(window, '__OPENCHAMBER_DESKTOP__', previousBridge);
    else Reflect.deleteProperty(window, '__OPENCHAMBER_DESKTOP__');
  }
});

test('a superseded poll cannot unlock a retry or a return visit to the same runtime', async () => {
  const open = spyOn(window, 'open').mockReturnValue(null);
  const stale: Array<(reply: Response) => void> = [];
  const intents: string[] = [];
  deviceFixture = async (path, init) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json(deviceMethods);
    if (path.endsWith('/login')) {
      intents.push(String(init?.body));
      return Response.json(issuedCode);
    }
    if (path.endsWith('/device/poll')) return new Promise(resolve => stale.push(resolve));
    throw new Error('Unexpected fixture request');
  };
  const runtimeA = { apiBaseUrl: 'http://device-a.test', runtimeKey: 'device-a' };
  try {
    switchRuntimeEndpoint(runtimeA);
    await renderHosted();
    await clickButton('Sign in');
    await waitForPoll();
    await clickButton('Create account');
    await act(async () => stale[0](Response.json({ ...signedIn, deviceAccount: true })));
    expect(host.querySelector('main')).toBeNull();
    await waitForPoll();
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://device-b.test', runtimeKey: 'device-b' }));
    await act(async () => switchRuntimeEndpoint(runtimeA));
    await act(async () => stale[1](Response.json({ ...signedIn, deviceAccount: true })));
    expect(host.querySelector('main')).toBeNull();
    expect(host.textContent).not.toContain(issuedCode.userCode);
    expect(intents).toEqual(['{"intent":"login"}', '{"intent":"register"}']);
  } finally { open.mockRestore(); }
});

test('device codes expire while a poll is in flight and non-device success cannot unlock the gate', async () => {
  const open = spyOn(window, 'open').mockReturnValue(null);
  let starts = 0;
  let polls = 0;
  let finish: ((response: Response) => void) | undefined;
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) return Response.json({ status: 'signed-out', deviceAccount: true });
    if (path.endsWith('/auth-methods')) return Response.json(deviceMethods);
    if (path.endsWith('/login')) return Response.json({ ...issuedCode, expiresIn: ++starts === 1 ? 2 : 10 });
    if (path.endsWith('/device/poll')) {
      polls++;
      return starts === 1 ? new Promise(resolve => { finish = resolve; }) : Response.json(signedIn);
    }
    throw new Error('Unexpected fixture request');
  };
  try {
    await renderHosted();
    await clickButton('Sign in');
    await waitForPoll();
    await waitForPoll();
    expect(polls).toBe(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('code expired');
    await act(async () => finish?.(Response.json({ ...signedIn, deviceAccount: true })));
    expect(host.querySelector('main')).toBeNull();
    await clickButton('Sign in');
    await waitForPoll();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not authorize');
    expect(host.querySelector('main')).toBeNull();
  } finally { open.mockRestore(); }
});

test('a short-lived device identity stays gated at expiry without repeated early refreshes', async () => {
  let reads = 0;
  response = { ...signedIn, deviceAccount: true, expiresAt: new Date(Date.now() + 130).toISOString() };
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) { reads++; return Response.json(response); }
    return Response.json(deviceMethods);
  };
  await renderHosted();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(reads).toBe(1);
  const workspace = host.querySelector('main');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });
  expect(reads).toBe(2);
  expect(host.querySelector('main')).toBe(workspace);
  expect(workspace?.closest('[inert]')).not.toBeNull();
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Create account');
  expect(host.querySelector('main')?.textContent).toBe('No device account / No managed models');
});

test('asks the server to renew at expiry before showing re-authentication', async () => {
  let reads = 0;
  const renewedExpiresAt = new Date(Date.now() + 3_600_000).toISOString();
  response = { ...signedIn, deviceAccount: true, expiresAt: new Date(Date.now() + 130).toISOString() };
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) {
      reads += 1;
      return Response.json(reads === 1 ? response : { ...response, expiresAt: renewedExpiresAt });
    }
    return Response.json(deviceMethods);
  };
  await renderHosted();
  const workspace = host.querySelector('main');
  expect(workspace).not.toBeNull();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
  expect(reads).toBe(2);
  expect(host.querySelector('main')).toBe(workspace);
  expect(workspace?.closest('[inert]')).toBeNull();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test('keeps the workspace mounted when an expiry refresh is rate limited', async () => {
  let reads = 0;
  response = { ...signedIn, deviceAccount: true, expiresAt: new Date(Date.now() + 130).toISOString() };
  deviceFixture = async (path) => {
    if (path.endsWith('/session')) {
      reads += 1;
      return reads === 1
        ? Response.json(response)
        : Response.json({ error: 'rate_limited', retry_after: 30 }, { status: 429, headers: { 'Retry-After': '30' } });
    }
    return Response.json(deviceMethods);
  };
  await renderHosted();
  const workspace = host.querySelector('main');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 180)); });
  expect(reads).toBe(2);
  expect(host.querySelector('main')).toBe(workspace);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
});

test('a rejected replacement runtime credential stops after one mint and offers recovery', async () => {
  const previous = window.__OPENCHAMBER_ELECTRON__;
  window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron' };
  let mints = 0;
  let reads = 0;
  deviceFixture = async (path) => {
    if (path.endsWith('/api/platform-account/session')) {
      reads++;
      return Response.json({ error: 'platform_runtime_auth_required' }, { status: 401 });
    }
    if (path.endsWith('/api/client-auth/clients')) {
      mints++;
      return mints === 1 ? Response.json({ token: 'fixture-client' }) : new Response(null, { status: 403 });
    }
    throw new Error('Unexpected fixture request');
  };
  try {
    await render();
    expect(host.querySelector('main')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Reconnect to the server');
    expect(reads).toBe(2);
    expect(mints).toBe(1);
  } finally { window.__OPENCHAMBER_ELECTRON__ = previous; }
});

// A server whose device store lost this desktop's record answers 401 to every
// request the window already had a bearer for. The gate re-mints the credential
// once and reads again, so the account still resolves instead of parking the
// user on a screen whose only action repeats the same failed request.
test('renews a rejected desktop device credential before giving up', async () => {
  const savedDesktop = window.__OPENCHAMBER_ELECTRON__;
  window.__OPENCHAMBER_ELECTRON__ = { runtime: 'electron', arch: 'arm64' };
  const sessionFixture = async (path: string) => {
    if (path.endsWith('/api/platform-account/session')) return Response.json(response);
    throw new Error(`Unexpected request: ${path}`);
  };
  let reads = 0;
  let mints = 0;
  fetchFixture.mockImplementation(async (input, _init) => {
    const path = String(input instanceof Request ? input.url : input);
    if (path.endsWith('/api/platform-account/session')) {
      reads += 1;
      return reads === 1 ? Response.json({ error: 'platform_runtime_auth_required' }, { status: 401 }) : Response.json(signedIn);
    }
    if (path.endsWith('/api/client-auth/clients')) {
      mints += 1;
      return Response.json({ token: 'oc_client_renewed' }, { status: 201 });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  try {
    await render();
    // The first read is rejected, the renewal is minted once, and installing the
    // new bearer re-reads the identity. No further renewal follows.
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(mints).toBe(1);
    expect(host.textContent).toContain('Application mounted');
  } finally {
    fetchFixture.mockImplementation(async (input, init) => {
      const path = String(input instanceof Request ? input.url : input);
      requests.push({ path, method: init?.method ?? 'GET' });
      if (deviceFixture) return deviceFixture(path, init);
      if (path.endsWith('/api/platform-account/session')) return readResponse ? readResponse() : Response.json(response);
      if (path.endsWith('/api/platform-account/password')) {
        passwordWrites.push(String(init?.body));
        return Response.json({ status: 'signed-out' });
      }
      if (path.endsWith('/api/platform-account/logout')) return logoutResponse ? logoutResponse() : Response.json({ status: 'signed-out' });
      if (path.endsWith('/api/platform-account/password-login')) return Response.json(signedIn);
      if (path.endsWith('/api/platform-account/auth-methods')) return Response.json({ passwordLogin: true, registration: true, browserLogin: false });
      return sessionFixture(path);
    });
    if (savedDesktop === undefined) delete window.__OPENCHAMBER_ELECTRON__;
    else window.__OPENCHAMBER_ELECTRON__ = savedDesktop;
  }
});

// Offline is not a sign-out. A reachable local backend that cannot reach the
// account service must still show the sign-in form, and typing credentials
// must submit them.
test('keeps the sign-in form usable while the account service is unreachable', async () => {
  readResponse = async () => Response.json({ error: 'platform_unavailable' }, { status: 502 });
  await render();
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.querySelector('#unihub-username')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not read your account');
});

test('blocks unsupported runtimes without checking platform identity', async () => {
  readResponse = async () => { throw new Error('Unsupported runtime must not read identity'); };
  await act(async () => {
    root.render(<I18nProvider><PlatformAccountGate unsupported><main>Application mounted</main></PlatformAccountGate></I18nProvider>);
  });
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('not supported');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test('does not mount the application while the account read is pending', async () => {
  let complete: (response: Response) => void = () => { throw new Error('Missing read'); };
  readResponse = () => new Promise<Response>((resolve) => { complete = resolve; });
  await render();
  expect(host.textContent).not.toContain('Application mounted');
  await act(async () => complete(Response.json(signedIn)));
  expect(host.textContent).toContain('Application mounted');
});

test('rejects an already expired account before mounting the application', async () => {
  response = { ...signedIn, expiresAt: new Date(Date.now() - 1).toISOString() };
  await render();
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('Sign in to SuperWagie');
});

test('keeps the workspace mounted behind a re-authentication overlay when the known session expires', async () => {
  response = { ...signedIn, expiresAt: new Date(Date.now() + 70).toISOString() };
  let reads = 0;
  readResponse = async () => reads++ === 0 ? Response.json(response) : Response.json({ error: 'platform_session_expired' }, { status: 401 });
  await render();
  expect(host.textContent).toContain('Application mounted');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 90)); });
  expect(host.textContent).toContain('Application mounted');
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain('Your account session expired');
});

test('unmounts the application immediately when its account is signed out', async () => {
  response = signedIn;
  await render();
  await act(async () => { await logoutPlatformAccount(); });
  expect(host.textContent).not.toContain('Application mounted');
});

test('returns to the account sign-in gate after a successful password change', async () => {
  response = signedIn;
  await render();
  await act(async () => { await changePlatformPassword({ currentPassword: 'OriginalPassword123', newPassword: 'ChangedPassword123' }); });
  expect(passwordWrites).toEqual([JSON.stringify({ currentPassword: 'OriginalPassword123', newPassword: 'ChangedPassword123' })]);
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('Sign in to SuperWagie');
});

test('drops the previous runtime account response after a runtime switch', async () => {
  let complete: (response: Response) => void = () => { throw new Error('Missing read'); };
  readResponse = () => new Promise<Response>((resolve) => { complete = resolve; });
  await render();
  readResponse = null;
  await act(async () => window.dispatchEvent(new window.CustomEvent('openchamber:runtime-endpoint-changed')));
  await act(async () => complete(Response.json(signedIn)));
  expect(host.textContent).not.toContain('Application mounted');
});

test('closes the application when the active session check fails on focus', async () => {
  response = signedIn;
  await render();
  readResponse = async () => new Response(null, { status: 503 });
  await act(async () => window.dispatchEvent(new window.Event('focus')));
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
});

test('keeps the sign-in form available after a stale session configuration error', async () => {
  response = signedIn;
  await render();
  readResponse = async () => Response.json({ error: 'platform_session_changed' }, { status: 409 });
  await act(async () => window.dispatchEvent(new window.Event('focus')));
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.textContent).toContain('Username');
});

test('requires explicit server sign-out before recovering an unknown authorization', async () => {
  readResponse = async () => Response.json({ error: 'authorization_result_unknown' }, { status: 502 });
  let complete: (response: Response) => void = () => { throw new Error('Missing sign-out'); };
  logoutResponse = () => new Promise<Response>((resolve) => { complete = resolve; });
  await render();
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).not.toContain('Application mounted');
  expect(requests.some(({ path }) => path.endsWith('/logout'))).toBe(false);
  const signInAgain = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sign in again');
  expect(signInAgain).toBeDefined();
  await act(async () => { signInAgain?.click(); });
  expect(requests.filter(({ path }) => path.endsWith('/logout')).map(({ method }) => method)).toEqual(['POST']);
  expect(signInAgain?.disabled).toBe(true);
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).not.toContain('Application mounted');
  await act(async () => { signInAgain?.click(); });
  expect(requests.filter(({ path }) => path.endsWith('/logout'))).toHaveLength(1);
  await act(async () => complete(Response.json({ status: 'signed-out' })));
  expect(host.querySelector('#unihub-username')).not.toBeNull();
  expect(host.querySelector<HTMLInputElement>('#unihub-password')?.value).toBe('');
  expect(host.textContent).not.toContain('Application mounted');
  expect(requests.filter(({ method }) => method !== 'GET').map(({ path }) => new URL(path, 'http://localhost').pathname)).toEqual(['/api/platform-account/logout']);
});

test('keeps the gate closed and permits another explicit sign-out after recovery fails', async () => {
  readResponse = async () => Response.json({ error: 'authorization_result_unknown' }, { status: 502 });
  logoutResponse = async () => { throw new TypeError('network'); };
  await render();
  const signInAgain = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sign in again');
  expect(signInAgain).toBeDefined();
  await act(async () => { signInAgain?.click(); });
  expect(host.querySelector('form')).toBeNull();
  expect(host.textContent).not.toContain('Application mounted');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not confirm sign-out');
  const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sign in again');
  expect(retry?.disabled).toBe(false);
  logoutResponse = null;
  await act(async () => { retry?.click(); });
  expect(host.querySelector('#unihub-username')).not.toBeNull();
  expect(host.textContent).not.toContain('Application mounted');
  expect(requests.filter(({ path }) => path.endsWith('/logout'))).toHaveLength(2);
});

for (const outcome of ['success', 'failure'] as const) {
  test(`ignores an old runtime sign-out ${outcome} after switching runtimes`, async () => {
    switchRuntimeEndpoint({ apiBaseUrl: 'http://recovery-a.test', runtimeKey: 'test-recovery-a' });
    readResponse = async () => Response.json({ error: 'authorization_result_unknown' }, { status: 502 });
    let complete: (response: Response) => void = () => { throw new Error('Missing sign-out'); };
    logoutResponse = () => new Promise<Response>((resolve) => { complete = resolve; });
    await render();
    const signInAgain = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sign in again');
    expect(signInAgain).toBeDefined();
    await act(async () => { signInAgain?.click(); });
    readResponse = null;
    response = signedIn;
    await act(async () => switchRuntimeEndpoint({ apiBaseUrl: 'http://recovery-b.test', runtimeKey: 'test-recovery-b' }));
    expect(host.textContent).toContain('Application mounted');
    await act(async () => complete(outcome === 'success'
      ? Response.json({ status: 'signed-out' })
      : Response.json({ error: 'platform_unavailable' }, { status: 502 })));
    expect(host.textContent).toContain('Application mounted');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('form')).toBeNull();
    expect(requests.filter(({ path }) => path.endsWith('/logout')).map(({ path }) => new URL(path).origin)).toEqual(['http://recovery-a.test']);
  });
}

test('device monitoring starts on explicit consent and stops on withdrawal', async () => {
  const { captureFeatureCounter } = await import('@/lib/featureUsage');
  switchRuntimeEndpoint({ apiBaseUrl: 'http://usage.test', runtimeKey: 'test-usage' });
  const { UsageContext } = await import('./platformServicesContext');
  function Control() {
    const usage = React.useContext(UsageContext);
    return usage && <button onClick={() => usage.change(!usage.enabled)}>{usage.enabled ? 'Disable' : 'Allow'}</button>;
  }
  const sent: string[] = [];
  deviceFixture = async (path, init) => {
    if (path.endsWith('/monitor')) {
      sent.push(String(init?.body));
      return new Response(null, { status: 204 });
    }
    return Response.json({ ...signedIn, deviceAccount: true });
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__APP_VERSION__');
  Object.defineProperty(globalThis, '__APP_VERSION__', { configurable: true, value: '2.7.194' });
  try {
    await act(async () => root.render(<I18nProvider><PlatformAccountGate><Control /></PlatformAccountGate></I18nProvider>));
    expect(sent).toHaveLength(0);
    expect(host.textContent).toContain('Allow');
    expect(captureFeatureCounter()).toBeUndefined();
    await clickButton('Allow');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('workspace_opened');
    expect(sent[0]).not.toContain(signedIn.user.id);
    window.dispatchEvent(new Event('error'));
    window.dispatchEvent(new Event('error'));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('app_error');
    const count = captureFeatureCounter();
    count?.('session_created');
    count?.('message_sent');
    expect(sent).toHaveLength(2);
    window.dispatchEvent(new Event('pagehide'));
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(sent).toHaveLength(3);
    const batch = JSON.parse(sent[2]);
    expect(batch.installationId).toBe(JSON.parse(sent[0]).installationId);
    expect(batch.events.map((item: { name: string }) => item.name)).toEqual(['session_created', 'message_sent']);
    count?.('model_switched');
    await clickButton('Disable');
    expect(captureFeatureCounter()).toBeUndefined();
    count?.('message_sent');
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('unhandledrejection'));
    expect(sent).toHaveLength(3);
    expect(host.textContent).toContain('Allow');
  } finally {
    if (previous) Object.defineProperty(globalThis, '__APP_VERSION__', previous);
    else Reflect.deleteProperty(globalThis, '__APP_VERSION__');
  }
});

test('desktop usage waits for native visibility and excludes time hidden in the tray', async () => {
  const desktop = await import('@/lib/desktop');
  const { UsageMonitor } = await import('./UsageMonitor');
  const { UsageContext } = await import('./platformServicesContext');
  function Control() {
    const usage = React.useContext(UsageContext);
    return <button onClick={() => usage?.change(!usage.enabled)}>{usage?.enabled ? 'Stop' : 'Start'}</button>;
  }
  const shell = spyOn(desktop, 'isDesktopShell').mockReturnValue(true);
  let resolve!: (visible: boolean) => void;
  const state = spyOn(desktop, 'getDesktopWindowVisibility').mockReturnValue(new Promise(r => { resolve = r; }));
  const clock = spyOn(performance, 'now').mockReturnValue(1000);
  const previous = Object.getOwnPropertyDescriptor(globalThis, '__APP_VERSION__');
  Object.defineProperty(globalThis, '__APP_VERSION__', { configurable: true, value: '2.7.194' });
  const sent: string[] = [];
  deviceFixture = async (path, init) => {
    if (path.endsWith('/monitor')) sent.push(String(init?.body));
    return new Response(null, { status: 204 });
  };
  const show = (detail: boolean) => window.dispatchEvent(new CustomEvent('openchamber:window-visibility', { detail }));
  try {
    await act(async () => root.render(<UsageMonitor user="tray-test"><Control /></UsageMonitor>));
    await clickButton('Start');
    await new Promise(r => setTimeout(r, 10));
    expect(sent).toHaveLength(0);
    show(true);
    clock.mockReturnValue(4000);
    show(false);
    resolve(true);
    await new Promise(r => setTimeout(r, 10));
    clock.mockReturnValue(80000);
    show(true);
    clock.mockReturnValue(82000);
    window.dispatchEvent(new Event('pagehide'));
    await new Promise(r => setTimeout(r, 10));
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[0]).event).toBe('workspace_opened');
    expect(JSON.parse(sent[1]).events.map((e: { seconds: number }) => e.seconds)).toEqual([3, 2]);
    await clickButton('Stop');
  } finally {
    state.mockRestore();
    shell.mockRestore();
    clock.mockRestore();
    if (previous) Object.defineProperty(globalThis, '__APP_VERSION__', previous);
    else Reflect.deleteProperty(globalThis, '__APP_VERSION__');
  }
});
