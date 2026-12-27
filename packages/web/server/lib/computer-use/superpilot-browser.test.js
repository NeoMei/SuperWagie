import { describe, expect, it } from 'vitest';
import { readBrowserPage, browserCommand } from './superpilot-browser.js';

const window = { owner_name: 'Google Chrome', window_title: 'Fixture - Google Chrome' };
const agent = { tab_id: 21, scope: 'agent', title: 'Fixture', active: true };
const snapshot = { tab_id: 21, text: '@vom 1\nL1 page\n @e1 searchbox "Search"\n @e2 link "First"\n @e3 link "Second"\n @e4 combobox "City"\n @e5 textbox "Password"' };
const read = async (args) => args[0] === 'tab' ? { tabs: [agent] } : snapshot;

describe('scoped BrowserSkill page', () => {
  it('binds search, Enter, second link and selection to observed refs only', async () => {
    const page = await readBrowserPage(window, null, read);
    const action = (act) => JSON.parse(browserCommand(act, page).slice(11));
    expect(action({ type: 'web_fill', ref_id: '@e1', text: 'hello world' }).value).toBe('hello world');
    expect(action({ type: 'web_press', ref_id: '@e1', keys: 'enter' }).value).toBe('Enter');
    expect(action({ type: 'web_click', ref: '@e3' })).toMatchObject({ tab_id: 21, expected_text: 'Second' });
    expect(action({ type: 'web_select', ref: '@e4', value: 'HZ' }).value).toBe('HZ');
    for (const ref of ['@e5', '@e99', '#css']) expect(browserCommand({ type: 'web_click', ref }, page)).toBeNull();
    expect(browserCommand({ type: 'web_press', ref: '@e1', keys: 'Cmd+A' }, page)).toBeNull();
  });
  it('falls back on unavailable, ambiguous, user-owned or mismatched tabs', async () => {
    for (const tabs of [[], [agent, agent], [{ ...agent, scope: 'user' }]]) {
      expect(await readBrowserPage(window, null, async () => ({ tabs }))).toBeNull();
    }
    expect(await readBrowserPage(window, 22, read)).toBeNull();
    expect(await readBrowserPage(window, 21, async () => { throw new Error('offline'); })).toBeNull();
    expect(await readBrowserPage({ owner_name: 'TextEdit' }, null, read)).toBeNull();
  });
});
