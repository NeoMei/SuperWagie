import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { plugin } from 'bun';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event, FocusEvent: browser.FocusEvent, CustomEvent: browser.CustomEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  return Response.json(url.includes('/config/mcp') ? [] : { home: '/test' });
});

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useAgentsStore } = await import('@/stores/useAgentsStore');
plugin({
  name: 'agent-settings-provider-logos',
  setup(build) {
    build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
      const directory = resolve(dirname(path), '../assets/provider-logos');
      const logos = Object.fromEntries(readdirSync(directory).filter((name) => name.endsWith('.svg')).map((name) => [
        `../assets/provider-logos/${name}`, pathToFileURL(resolve(directory, name)).href,
      ]));
      return { contents: readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`), loader: 'ts' };
    });
  },
});
const { AgentsPage } = await import('./AgentsPage');
let container = document.createElement('div');
let root = createRoot(container);
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(() => {
  fetchSpy.mockRestore();
  browser.close();
});

test('an agent catalog refresh during save preserves the newer blurred draft', async () => {
  let system = 'initial';
  const writes: Array<{ value: string; finish: () => void }> = [];
  const agent = { id: 'test', name: 'test', displayName: 'Test', mode: 'subagent' as const,
    request: { settings: {}, headers: {}, body: {} }, hidden: false, permissions: [] };
  useAgentsStore.setState({
    selectedAgentName: 'test', agentsByDirectory: { __default__: [agent] },
    getAgentByName: () => useAgentsStore.getState().agentsByDirectory.__default__?.[0] ?? null,
    fetchAgentEntity: async () => ({ source: 'json', scope: 'user', path: '/config.json', legacy: false, config: { system } }),
    fetchAgentPermissions: async () => ({ global: [], agent: [], effective: [], source: 'json', path: '/config.json' }),
    updateAgent: async (_name, config) => new Promise((resolve) => {
      writes.push({ value: config.system ?? '', finish: () => resolve({ ok: true }) });
    }),
  });
  await act(async () => { root.render(<I18nProvider><AgentsPage /></I18nProvider>); });
  const field = [...container.querySelectorAll<HTMLTextAreaElement>('textarea')].find((entry) => entry.value === 'initial');
  if (!field) throw new Error('Missing agent system field');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (!setValue) throw new Error('Missing textarea setter');
  const edit = async (value: string) => {
    await act(async () => { setValue.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  };
  await edit('older');
  await edit('newer');
  expect(writes.map((write) => write.value)).toEqual(['older']);
  await act(async () => {
    system = 'older';
    useAgentsStore.setState({ agentsByDirectory: { __default__: [{ ...agent, system }] } });
  });
  expect(field.value).toBe('newer');
  await act(async () => { writes[0].finish(); });
  expect(writes.map((write) => write.value)).toEqual(['older', 'newer']);
  await act(async () => {
    useAgentsStore.setState({ agentsByDirectory: { __default__: [{ ...agent, system }] } });
  });
  expect(field.value).toBe('newer');
  await act(async () => {
    useAgentsStore.setState({ selectedAgentName: 'other', agentsByDirectory: { __default__: [{ ...agent, name: 'other' }] } });
  });
  expect(field.value).toBe('older');
  await act(async () => { writes[1].finish(); });
});

test('temperature, Top P, and Steps save on change without waiting for blur', async () => {
  const writes: Array<{ temperature?: number; top_p?: number; steps?: number | null }> = [];
  const agent = { id: 'nums', name: 'nums', displayName: 'Nums', mode: 'subagent' as const,
    request: { settings: {}, headers: {}, body: {} }, hidden: false, permissions: [] };
  useAgentsStore.setState({
    selectedAgentName: 'nums', agentDraft: null, agentsByDirectory: { __default__: [agent] },
    getAgentByName: () => agent,
    fetchAgentEntity: async () => ({ source: 'json', scope: 'user', path: '/nums.md', legacy: false,
      config: { steps: 20, request: { settings: {}, headers: {}, body: { temperature: 0.5, top_p: 0.9 } } } }),
    fetchAgentPermissions: async () => ({ global: [], agent: [], effective: [], source: 'json', path: '/nums.md' }),
    updateAgent: async (_name, config) => {
      writes.push({ temperature: config.request?.body?.temperature, top_p: config.request?.body?.top_p, steps: config.steps });
      return { ok: true };
    },
  });
  await act(async () => { root.render(<I18nProvider><AgentsPage /></I18nProvider>); });
  const numberInput = (value: string) => [...container.querySelectorAll<HTMLInputElement>('input')]
    .find((entry) => entry.value === value);
  const temperatureInput = numberInput('0.5');
  const topPInput = numberInput('0.9');
  const stepsInput = numberInput('20');
  if (!temperatureInput || !topPInput || !stepsInput) throw new Error('Missing numeric agent fields');
  expect(temperatureInput.disabled).toBe(false);

  // Stepper click (a button, never a text-input blur) must save the new temperature.
  const increase = temperatureInput.parentElement?.querySelectorAll('button')[1];
  if (!increase) throw new Error('Missing temperature increase button');
  await act(async () => { increase.click(); });
  expect(writes).toEqual([{ temperature: 0.6, top_p: 0.9, steps: 20 }]);

  // Typing a new Top P must save without blurring the field.
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setValue) throw new Error('Missing input setter');
  await act(async () => { setValue.call(topPInput, '0.3'); topPInput.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(writes).toEqual([
    { temperature: 0.6, top_p: 0.9, steps: 20 },
    { temperature: 0.6, top_p: 0.3, steps: 20 },
  ]);

  // Stepper click must save the new Steps value.
  const decrease = stepsInput.parentElement?.querySelectorAll('button')[0];
  if (!decrease) throw new Error('Missing steps decrease button');
  await act(async () => { decrease.click(); });
  expect(writes).toEqual([
    { temperature: 0.6, top_p: 0.9, steps: 20 },
    { temperature: 0.6, top_p: 0.3, steps: 20 },
    { temperature: 0.6, top_p: 0.3, steps: 19 },
  ]);
});
