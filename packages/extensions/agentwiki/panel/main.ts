import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { DEFAULT_AGENTWIKI_SERVER_URL, webOriginOfServerUrl } from '../shared/protocol.ts';

// In SuperWagie's main UI, ContextSurfacePanes renders AgentWikiWorkspacePane
// directly (embedding the real responsive AgentWiki web app in a persistent
// webview with top-bar quick actions). This guest entry remains only as a
// lightweight fallback launcher on surfaces without the host webview slot.
const WEB_URL = `${webOriginOfServerUrl(DEFAULT_AGENTWIKI_SERVER_URL)}/dashboard`;

const host = connectHost();
const root = document.querySelector<HTMLDivElement>('#root');
if (!root) throw new Error('missing #root');

let lang: 'zh' | 'en' = 'zh';

const style = document.createElement('style');
style.textContent = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.5}
#root{height:100%;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:10px;padding:18px}
h1{margin:0;font-size:15px;font-weight:600}
p{margin:0;color:var(--oc-muted);font-size:12px}
button{height:30px;padding:0 12px;border-radius:8px;border:none;background:var(--oc-primary);color:var(--oc-primary-fg);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
`;
document.head.append(style);

const render = (): void => {
  const title = document.createElement('h1');
  title.textContent = lang === 'en' ? 'AgentWiki' : 'AgentWiki 知识库';
  const desc = document.createElement('p');
  desc.textContent = lang === 'en'
    ? 'Open the native responsive AgentWiki web workspace.'
    : '打开原生移动端适配的 AgentWiki 知识库界面。';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = lang === 'en' ? 'Open AgentWiki' : '打开 AgentWiki';
  button.addEventListener('click', () => {
    void host.openUrl(WEB_URL).catch(() => {});
  });
  root.replaceChildren(title, desc, button);
};

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  lang = context.locale === 'en' ? 'en' : 'zh';
  document.documentElement.lang = lang;
  render();
});

render();
