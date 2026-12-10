import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { asJsonRow, asJsonString, parseJsonValue, type JsonRow } from '../shared/json.ts';
import { AGENT_ACCESS_ROLES, DEFAULT_AGENTWIKI_SERVER_URL, type AgentAccessRole } from '../shared/protocol.ts';
import type {
  DoctorResultPayload,
  HostMcpStatusPayload,
  OnboardSessionView,
  ServiceStatusPayload,
  WikiFolder,
  WikiPageDetail,
  WikiPageSummary,
  WikiReviewItem,
  WikiSource,
  WikiSpace,
} from '../shared/types.ts';
import { getLang, setLang, t } from './i18n.ts';
import { renderMarkdownToDom } from './markdown.ts';
import {
  buildDiscussPagePrompt,
  buildPageWebUrl,
  buildProjectSyncPrompt,
  buildReviewWebUrl,
  buildSpaceTree,
  buildSpaceWebUrl,
  type FolderTreeNode,
} from './tree.ts';

const GUEST_ID = 'openchamber-builtin-agentwiki';
const host = connectHost();
const root = document.querySelector<HTMLDivElement>('#root');
if (!root) throw new Error('missing #root');

const css = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow-wrap:anywhere}
button,input,select,textarea{font:inherit;color:inherit}
#root{height:100%;display:flex;flex-direction:column;overflow:hidden}
.panel{display:flex;flex-direction:column;gap:10px;padding:14px;height:100%;overflow:auto}
.header{display:flex;flex-direction:column;gap:8px;padding:12px 14px 10px;border-bottom:1px solid var(--oc-border);background:var(--oc-bg);flex:none}
.body{flex:1;min-height:0;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.wrap{flex-wrap:wrap}
.row.between{justify-content:space-between}
.grow{flex:1;min-width:0}
.card{display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--oc-border);border-radius:10px;background:var(--oc-elevated)}
.card.compact{padding:9px 11px;gap:6px}
.hero{display:flex;flex-direction:column;gap:6px}
.brand{display:flex;align-items:center;gap:9px}
.logo{width:28px;height:28px;display:flex;align-items:center;justify-content:center;flex:none}
.logo svg{width:26px;height:26px;display:block}
.title{margin:0;font-size:15px;font-weight:600;letter-spacing:-.01em}
.sub{margin:0;font-size:12px;color:var(--oc-muted)}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 18%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 18%,transparent)}
.dot.err{background:var(--oc-error);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-error) 18%,transparent)}
.dot.off{background:var(--oc-muted)}
.btn{height:28px;padding:0 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);color:var(--oc-fg);font-size:12px;white-space:nowrap;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn:disabled{opacity:.48;cursor:default}
.btn.sm{height:24px;padding:0 8px;font-size:11.5px;border-radius:6px}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.pri:hover:not(:disabled){filter:brightness(1.06);background:var(--oc-primary)}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 35%,var(--oc-border))}
.btn.confirm{background:var(--oc-error);border-color:transparent;color:#fff;font-weight:600}
.link{border:none;background:none;padding:2px 0;font-size:11.5px;color:var(--oc-primary-text);text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.link:hover:not(:disabled){opacity:.85}
.link:disabled{opacity:.45;cursor:default}
.segs{display:flex;gap:3px;padding:3px;border-radius:8px;background:var(--oc-muted-surface)}
.seg{flex:1;height:25px;border:none;border-radius:6px;background:transparent;color:var(--oc-muted);font-size:12px;font-weight:500;cursor:pointer}
.seg:hover{color:var(--oc-fg)}
.seg.on{background:var(--oc-elevated);color:var(--oc-fg);font-weight:600;box-shadow:0 1px 2px rgb(0 0 0/.08)}
.field{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--oc-muted)}
.input,.select,.textarea{width:100%;min-width:0;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);color:var(--oc-fg);font-size:12px;padding:0 9px}
.input,.select{height:30px}
.select.compact{height:26px;font-size:12px;padding:0 7px}
.textarea{padding:8px 9px;min-height:130px;resize:vertical;line-height:1.5;font-family:var(--oc-mono)}
.input:focus,.select:focus,.textarea:focus{outline:1.5px solid var(--oc-focus);border-color:var(--oc-focus)}
.banner{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:9px;font-size:11.5px;border:1px solid color-mix(in srgb,var(--oc-warning) 35%,var(--oc-border));background:color-mix(in srgb,var(--oc-warning) 9%,var(--oc-elevated));color:var(--oc-fg)}
.banner.err{border-color:color-mix(in srgb,var(--oc-error) 35%,var(--oc-border));background:color-mix(in srgb,var(--oc-error) 9%,var(--oc-elevated));color:var(--oc-error-text)}
.banner.info{border-color:color-mix(in srgb,var(--oc-primary) 35%,var(--oc-border));background:color-mix(in srgb,var(--oc-primary) 8%,var(--oc-elevated))}
.badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:10.5px;background:var(--oc-muted-surface);color:var(--oc-muted);white-space:nowrap}
.badge.ok{color:var(--oc-success-text);background:color-mix(in srgb,var(--oc-success) 13%,transparent)}
.badge.warn{color:var(--oc-warning-text);background:color-mix(in srgb,var(--oc-warning) 14%,transparent)}
.badge.err{color:var(--oc-error-text);background:color-mix(in srgb,var(--oc-error) 13%,transparent)}
.muted{color:var(--oc-muted);font-size:11.5px}
.mono{font-family:var(--oc-mono);font-size:11px;word-break:break-all}
.code-pill{font-family:var(--oc-mono);font-size:15px;font-weight:700;letter-spacing:.12em;padding:7px 12px;border-radius:8px;border:1px solid var(--oc-border);background:var(--oc-bg);text-align:center;user-select:all}
.sh{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px}
.sh b{font-size:12px;font-weight:600}
.tree-folder{display:flex;align-items:center;gap:6px;width:100%;border:none;background:none;padding:5px 6px;border-radius:7px;cursor:pointer;text-align:left;color:var(--oc-fg)}
.tree-folder:hover{background:var(--oc-hover)}
.tree-chev{width:12px;flex:none;color:var(--oc-muted);font-size:11px}
.tree-children{padding-left:14px;display:flex;flex-direction:column;gap:2px}
.page-item{display:flex;flex-direction:column;gap:3px;width:100%;border:1px solid transparent;border-radius:8px;background:transparent;padding:7px 9px;cursor:pointer;text-align:left}
.page-item:hover{background:var(--oc-hover);border-color:var(--oc-border)}
.page-item .pt{font-size:12.5px;font-weight:600;color:var(--oc-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.page-item .pe{font-size:11.5px;color:var(--oc-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.kv{display:grid;grid-template-columns:82px 1fr;gap:5px 8px;font-size:11.5px;align-items:baseline}
.kv .k{color:var(--oc-muted)}
.kv .v{color:var(--oc-fg);min-width:0;word-break:break-all}
.md-body{display:flex;flex-direction:column;gap:7px;font-size:12.5px;line-height:1.6}
.md-h{margin:8px 0 2px;font-weight:600;line-height:1.35}
.md-h1{font-size:15px}.md-h2{font-size:14px}.md-h3,.md-h4,.md-h5,.md-h6{font-size:13px}
.md-p{margin:0}
.md-pre{margin:2px 0;padding:8px 10px;border-radius:8px;border:1px solid var(--oc-border);background:var(--oc-bg);overflow:auto;font-family:var(--oc-mono);font-size:11px;line-height:1.45}
.md-body code:not(.md-pre code){font-family:var(--oc-mono);font-size:11.5px;padding:1px 4px;border-radius:4px;background:var(--oc-muted-surface)}
.md-quote{margin:2px 0;padding:4px 10px;border-left:3px solid var(--oc-border);color:var(--oc-muted)}
.md-list{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:3px}
.md-hr{border:none;border-top:1px solid var(--oc-border);margin:4px 0}
.md-link{color:var(--oc-primary-text);text-decoration:underline;text-underline-offset:2px}
.empty{padding:18px 10px;text-align:center;color:var(--oc-muted);font-size:12px}
.divider{height:1px;background:var(--oc-border);margin:2px 0}
.mask{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:14px;background:rgb(0 0 0/.45)}
.dlg{width:100%;max-width:460px;max-height:100%;overflow:auto;display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:11px;border:1px solid var(--oc-border);background:var(--oc-elevated)}
.dlg h3{margin:0;font-size:14px;font-weight:600}
`;

const style = document.createElement('style');
style.id = 'agentwiki-panel-style';
style.textContent = css;
document.head.append(style);

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const btn = (label: string, className: string, onClick: () => void, disabled = false): HTMLButtonElement => {
  const node = el('button', `btn${className ? ` ${className}` : ''}`, label);
  node.type = 'button';
  node.disabled = disabled;
  node.addEventListener('click', onClick);
  return node;
};

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    // SAFETY: Caller supplies the exact response DTO matching our own local service/host contract.
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

type MainTab = 'docs' | 'sync' | 'connection';
type OnboardTab = 'browser' | 'code';

interface ModalState {
  mode: 'create' | 'edit';
  title: string;
  content: string;
  folderId: string;
  pageId?: string;
  expectedUpdatedAt?: string;
  submitting: boolean;
  error: string | null;
}

// --- Application state ----------------------------------------------------
let currentDirectory: string | null = null;
let serviceOffline = false;
let loadingStatus = true;
let serviceStatus: ServiceStatusPayload | null = null;
let hostMcpStatus: HostMcpStatusPayload | null = null;

// Onboarding state (kept across locale refreshes)
let forceReconnectView = false;
let onboardTab: OnboardTab = 'browser';
let showCustomServer = false;
let serverUrlInput = DEFAULT_AGENTWIKI_SERVER_URL;
let installCodeInput = '';
let onboardBusy = false;
let onboardProgressText = '';
let onboardError: string | null = null;
let onboardSession: OnboardSessionView | null = null;
let onboardSpaceMode: 'existing' | 'create' = 'existing';
let onboardSelectedSpaceId = '';
let onboardNewSpaceName = '';
let onboardAgentName = 'SuperWagie';
let onboardRole: AgentAccessRole = 'editor';
let onboardPollTimer = 0;

// Connected workspace state
let activeTab: MainTab = 'docs';
let mcpSyncing = false;
let mcpBannerMessage: string | null = null;
let spaces: WikiSpace[] = [];
let spacesLoading = false;
let spacesError: string | null = null;
let selectedSpaceId = '';

// Docs tab state
let searchInput = '';
let activeSearchQuery = '';
let searchResults: WikiPageSummary[] | null = null;
let treeLoading = false;
let treeError: string | null = null;
let folders: WikiFolder[] = [];
let pages: WikiPageSummary[] = [];
let pagesTotal: number | null = null;
const collapsedFolders = new Set<string>();
let selectedPage: WikiPageDetail | null = null;
let pageLoading = false;
let pageError: string | null = null;
let modalState: ModalState | null = null;

// Sync tab state
let sources: WikiSource[] = [];
let reviews: WikiReviewItem[] = [];
let syncMetaLoading = false;
let syncMetaError: string | null = null;
let runningSourceId: string | null = null;

// Connection tab state
let doctorLoading = false;
let doctorResult: DoctorResultPayload | null = null;
let disconnectConfirm = false;
let disconnectConfirmTimer = 0;
let runtimePollTimer = 0;

// --- Service & Host API wrappers ------------------------------------------
async function serviceCall<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  options: { query?: Record<string, string>; body?: JsonRow } = {},
): Promise<T> {
  const req: Parameters<typeof host.serviceRequest>[0] = { method, path };
  if (options.query) req.query = options.query;
  if (options.body) req.body = JSON.stringify(options.body);
  const res = await host.serviceRequest(req);
  if (res.status >= 400) {
    const errRow = asJsonRow(parseJsonValue(res.body) ?? undefined);
    const detail = asJsonString(errRow.error) || `HTTP ${res.status}`;
    throw new Error(detail);
  }
  const parsed = parseJson<T>(res.body);
  if (parsed === null) throw new Error(`Invalid response from ${path}`);
  return parsed;
}

async function fetchHostMcpStatus(): Promise<HostMcpStatusPayload | null> {
  try {
    const res = await host.request({ method: 'GET', path: '/api/agentwiki/mcp-status' });
    if (res.status >= 400) return null;
    return parseJson<HostMcpStatusPayload>(res.body);
  } catch {
    return null;
  }
}

async function syncHostMcp(command: string[], agentWikiHome: string): Promise<{ ok: boolean; external?: boolean; error?: string }> {
  try {
    const res = await host.request({
      method: 'POST',
      path: '/api/agentwiki/mcp-sync',
      body: JSON.stringify({ command, agentWikiHome }),
    });
    const parsed = asJsonRow(parseJsonValue(res.body) ?? undefined);
    if (res.status >= 400) {
      return { ok: false, error: asJsonString(parsed.error) || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      external: parsed.requiresManualRestart === true,
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function deleteHostMcp(): Promise<void> {
  try {
    await host.request({ method: 'DELETE', path: '/api/agentwiki/mcp-sync' });
  } catch {
    // Best-effort cleanup when host doesn't expose the route.
  }
}

async function ensureRuntimeInstalledAndGetCommand(connectionId: string): Promise<string[]> {
  const status = await serviceCall<ServiceStatusPayload>('GET', '/status', { query: { connectionId } });
  if (status.recommendedCommand) return status.recommendedCommand;

  onboardProgressText = t('installingRuntime');
  render();
  await serviceCall('POST', '/runtime/install', { body: { connectionId } });

  for (let attempt = 0; attempt < 200; attempt += 1) {
    await new Promise<void>((resolve) => {
      runtimePollTimer = window.setTimeout(resolve, 1500);
    });
    const job = await serviceCall<{
      running: boolean;
      ok: boolean | null;
      error: string | null;
      command: string[] | null;
    }>('GET', '/runtime/install-status');
    if (job.running) continue;
    if (job.ok && job.command) return job.command;
    throw new Error(job.error || 'Gateway runtime installation failed');
  }
  throw new Error('Gateway runtime installation timed out');
}

async function finalizeMcpRegistration(connectionId: string, silentToast = false): Promise<boolean> {
  mcpSyncing = true;
  mcpBannerMessage = null;
  render();
  try {
    const command = await ensureRuntimeInstalledAndGetCommand(connectionId);
    onboardProgressText = t('syncingMcp');
    render();
    const status = await serviceCall<ServiceStatusPayload>('GET', '/status', { query: { connectionId } });
    const synced = await syncHostMcp(command, status.agentWikiHome);
    hostMcpStatus = await fetchHostMcpStatus();
    serviceStatus = status;
    if (!synced.ok) {
      mcpBannerMessage = synced.error || 'MCP sync failed';
      if (!silentToast) void host.toast({ kind: 'error', message: t('errorGeneric', { detail: mcpBannerMessage }) }).catch(() => {});
      return false;
    }
    if (!silentToast) {
      void host.toast({
        kind: synced.external ? 'info' : 'success',
        message: synced.external ? t('mcpExternalNotice') : t('mcpSyncedToast'),
      }).catch(() => {});
    }
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    mcpBannerMessage = detail;
    if (!silentToast) {
      void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
    }
    return false;
  } finally {
    mcpSyncing = false;
    onboardProgressText = '';
    render();
  }
}

// --- Data loading ---------------------------------------------------------
function currentSpace(): WikiSpace | null {
  return spaces.find((s) => s.id === selectedSpaceId) ?? null;
}

function currentWebOrigin(): string {
  return serviceStatus?.connection?.webUrl || 'https://agentwiki.quukk.com';
}

async function refreshAll(preserveSelection = true): Promise<void> {
  loadingStatus = true;
  render();
  try {
    const [status, mcp] = await Promise.all([
      serviceCall<ServiceStatusPayload>('GET', '/status'),
      fetchHostMcpStatus(),
    ]);
    serviceStatus = status;
    hostMcpStatus = mcp;
    serviceOffline = false;
    loadingStatus = false;
    render();
    if (status.connected && !forceReconnectView) {
      await loadSpaces(preserveSelection);
    }
  } catch {
    serviceOffline = true;
    loadingStatus = false;
    render();
  }
}

async function loadSpaces(preserveSelection = true): Promise<void> {
  spacesLoading = true;
  spacesError = null;
  render();
  try {
    const data = await serviceCall<{ spaces: WikiSpace[] }>('GET', '/spaces');
    spaces = Array.isArray(data.spaces) ? data.spaces : [];
    const stillValid = preserveSelection && selectedSpaceId && spaces.some((s) => s.id === selectedSpaceId);
    if (!stillValid) {
      const legacyDefault = serviceStatus?.connection?.spaceId;
      selectedSpaceId = (legacyDefault && spaces.some((s) => s.id === legacyDefault) ? legacyDefault : spaces[0]?.id) ?? '';
    }
    spacesLoading = false;
    render();
    if (selectedSpaceId) {
      if (activeTab === 'docs') await loadSpaceTree(selectedSpaceId);
      else if (activeTab === 'sync') await loadSyncMetadata(selectedSpaceId);
    }
  } catch (error) {
    spacesError = error instanceof Error ? error.message : String(error);
    spacesLoading = false;
    render();
  }
}

async function loadSpaceTree(spaceId: string, append = false): Promise<void> {
  if (!spaceId) return;
  treeLoading = true;
  treeError = null;
  render();
  try {
    const skip = append ? pages.length : 0;
    const data = await serviceCall<{
      folders: WikiFolder[];
      pages: WikiPageSummary[];
      total: number | null;
    }>('GET', '/tree', {
      query: { spaceId, skip: String(skip), take: '60' },
    });
    folders = Array.isArray(data.folders) ? data.folders : [];
    const incoming = Array.isArray(data.pages) ? data.pages : [];
    pages = append ? [...pages, ...incoming.filter((p) => !pages.some((e) => e.id === p.id))] : incoming;
    pagesTotal = data.total ?? null;
  } catch (error) {
    treeError = error instanceof Error ? error.message : String(error);
  } finally {
    treeLoading = false;
    render();
  }
}

async function runSearch(query: string): Promise<void> {
  const q = query.trim();
  activeSearchQuery = q;
  if (!q) {
    searchResults = null;
    render();
    return;
  }
  treeLoading = true;
  treeError = null;
  render();
  try {
    const searchQuery = selectedSpaceId
      ? { q, spaceId: selectedSpaceId, limit: '25' }
      : { q, limit: '25' };
    const data = await serviceCall<{ pages: WikiPageSummary[] }>('GET', '/search', {
      query: searchQuery,
    });
    searchResults = Array.isArray(data.pages) ? data.pages : [];
  } catch (error) {
    treeError = error instanceof Error ? error.message : String(error);
  } finally {
    treeLoading = false;
    render();
  }
}

async function openPageDetail(spaceId: string, pageId: string): Promise<void> {
  pageLoading = true;
  pageError = null;
  render();
  try {
    const data = await serviceCall<{ page: WikiPageDetail }>('GET', '/page', {
      query: { spaceId, pageId },
    });
    selectedPage = data.page;
  } catch (error) {
    pageError = error instanceof Error ? error.message : String(error);
  } finally {
    pageLoading = false;
    render();
  }
}

async function loadSyncMetadata(spaceId: string): Promise<void> {
  if (!spaceId) return;
  syncMetaLoading = true;
  syncMetaError = null;
  render();
  try {
    const [srcData, revData] = await Promise.all([
      serviceCall<{ sources: WikiSource[] }>('GET', '/sources', { query: { spaceId } }).catch(() => ({ sources: [] })),
      serviceCall<{ reviews: WikiReviewItem[] }>('GET', '/reviews', { query: { spaceId } }).catch(() => ({ reviews: [] })),
    ]);
    sources = Array.isArray(srcData.sources) ? srcData.sources : [];
    reviews = Array.isArray(revData.reviews) ? revData.reviews : [];
  } catch (error) {
    syncMetaError = error instanceof Error ? error.message : String(error);
  } finally {
    syncMetaLoading = false;
    render();
  }
}

// --- Onboarding actions ---------------------------------------------------
function stopOnboardPolling(): void {
  window.clearTimeout(onboardPollTimer);
  onboardPollTimer = 0;
}

async function startBrowserOnboarding(): Promise<void> {
  if (onboardBusy) return;
  stopOnboardPolling();
  onboardBusy = true;
  onboardError = null;
  onboardProgressText = '';
  render();
  try {
    const session = await serviceCall<OnboardSessionView>('POST', '/onboard/start', {
      body: { serverUrl: serverUrlInput.trim() || DEFAULT_AGENTWIKI_SERVER_URL },
    });
    onboardSession = session;
    onboardBusy = false;
    render();
    void host.openUrl(session.authorizationUrl).catch(() => {});
    scheduleOnboardPoll(session.sessionId, Math.max(2000, session.retryAfterMs));
  } catch (error) {
    onboardBusy = false;
    onboardError = error instanceof Error ? error.message : String(error);
    render();
  }
}

function scheduleOnboardPoll(sessionId: string, delayMs: number): void {
  stopOnboardPolling();
  onboardPollTimer = window.setTimeout(() => void pollBrowserOnboarding(sessionId), Math.max(1500, delayMs));
}

async function pollBrowserOnboarding(sessionId: string): Promise<void> {
  if (!onboardSession || onboardSession.sessionId !== sessionId || onboardSession.stage !== 'authorization') return;
  try {
    const next = await serviceCall<OnboardSessionView>('POST', '/onboard/poll', {
      body: { sessionId },
    });
    onboardSession = next;
    if (next.stage === 'input') {
      const avail = next.spaces ?? [];
      if (avail.length > 0) {
        onboardSpaceMode = 'existing';
        onboardSelectedSpaceId = avail[0].id;
      } else {
        onboardSpaceMode = 'create';
      }
      render();
      return;
    }
    if (next.stage === 'authorization') {
      render();
      scheduleOnboardPoll(sessionId, Math.max(2000, next.retryAfterMs));
      return;
    }
    if (next.stage === 'failed') {
      onboardError = next.error?.message || 'Authorization failed';
      render();
    }
  } catch (error) {
    onboardError = error instanceof Error ? error.message : String(error);
    render();
    scheduleOnboardPoll(sessionId, 4000);
  }
}

async function completeBrowserOnboarding(): Promise<void> {
  if (!onboardSession || onboardBusy) return;
  onboardBusy = true;
  onboardError = null;
  onboardProgressText = t('completingConnect');
  render();
  try {
    const completed = await serviceCall<OnboardSessionView>('POST', '/onboard/complete', {
      body: {
        sessionId: onboardSession.sessionId,
        spaceMode: onboardSpaceMode,
        ...(onboardSpaceMode === 'existing' ? { spaceId: onboardSelectedSpaceId } : { spaceName: onboardNewSpaceName.trim() }),
        agentName: onboardAgentName.trim() || 'SuperWagie',
        role: onboardRole,
      },
    });
    onboardSession = completed;
    const connId = completed.connection?.id;
    let mcpOk = false;
    if (connId) {
      mcpOk = await finalizeMcpRegistration(connId, true);
    }
    onboardSession = null;
    forceReconnectView = false;
    onboardBusy = false;
    onboardProgressText = '';
    void host.toast({
      kind: mcpOk ? 'success' : 'info',
      message: mcpOk ? t('connectedToast') : t('connectedWithoutMcpToast'),
    }).catch(() => {});
    await refreshAll(false);
  } catch (error) {
    onboardBusy = false;
    onboardProgressText = '';
    onboardError = error instanceof Error ? error.message : String(error);
    render();
  }
}

async function attachWithInstallCode(): Promise<void> {
  if (onboardBusy) return;
  const code = installCodeInput.trim();
  if (!code) return;
  onboardBusy = true;
  onboardError = null;
  onboardProgressText = t('attachingCode');
  render();
  try {
    const res = await serviceCall<{
      ok: boolean;
      connection: { id: string };
    }>('POST', '/onboard/attach-code', {
      body: {
        serverUrl: serverUrlInput.trim() || DEFAULT_AGENTWIKI_SERVER_URL,
        code,
      },
    });
    let mcpOk = false;
    if (res.connection?.id) {
      mcpOk = await finalizeMcpRegistration(res.connection.id, true);
    }
    installCodeInput = '';
    forceReconnectView = false;
    onboardBusy = false;
    onboardProgressText = '';
    void host.toast({
      kind: mcpOk ? 'success' : 'info',
      message: mcpOk ? t('connectedToast') : t('connectedWithoutMcpToast'),
    }).catch(() => {});
    await refreshAll(false);
  } catch (error) {
    onboardBusy = false;
    onboardProgressText = '';
    onboardError = error instanceof Error ? error.message : String(error);
    render();
  }
}

// --- Connected actions ----------------------------------------------------
async function attachPageToChat(page: WikiPageDetail): Promise<void> {
  const url = buildPageWebUrl(currentWebOrigin(), page.spaceId, page.id);
  const text = `# ${page.title}\n\nSpace ID: ${page.spaceId}\nPage ID: ${page.id}\n\n${page.content}`.slice(0, 12_000);
  try {
    await host.attach({
      providerId: GUEST_ID,
      id: `${page.spaceId}:${page.id}`,
      title: page.title,
      url,
      text,
      data: { spaceId: page.spaceId, pageId: page.id },
    });
    void host.toast({ kind: 'success', message: t('attachedToast') }).catch(() => {});
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  }
}

async function discussPageInChat(page: WikiPageDetail): Promise<void> {
  const text = buildDiscussPagePrompt(page, currentSpace(), getLang());
  try {
    await host.prompt({ text, send: false });
    void host.toast({ kind: 'success', message: t('composedToast') }).catch(() => {});
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  }
}

async function submitProposalModal(): Promise<void> {
  if (!modalState || modalState.submitting || !selectedSpaceId) return;
  const title = modalState.title.trim();
  if (!title) return;
  modalState.submitting = true;
  modalState.error = null;
  render();
  try {
    let result: { status: string; autoPublished: boolean; changeSetId: string | null };
    if (modalState.mode === 'create') {
      result = await serviceCall('POST', '/pages/propose', {
        body: {
          spaceId: selectedSpaceId,
          title,
          content: modalState.content,
          folderId: modalState.folderId || null,
        },
      });
    } else {
      result = await serviceCall('POST', '/pages/propose-update', {
        body: {
          spaceId: selectedSpaceId,
          pageId: modalState.pageId,
          expectedUpdatedAt: modalState.expectedUpdatedAt,
          title,
          content: modalState.content,
          folderId: modalState.folderId || null,
        },
      });
    }
    const editedPageId = modalState.pageId;
    modalState = null;
    void host.toast({
      kind: 'success',
      message: result.autoPublished ? t('proposalPublishedToast') : t('proposalPendingToast'),
    }).catch(() => {});
    render();
    await loadSpaceTree(selectedSpaceId);
    if (editedPageId && selectedPage?.id === editedPageId) {
      await openPageDetail(selectedSpaceId, editedPageId);
    }
  } catch (error) {
    if (modalState) {
      modalState.submitting = false;
      modalState.error = error instanceof Error ? error.message : String(error);
    }
    render();
  }
}

async function triggerProjectSync(sendNow: boolean): Promise<void> {
  const space = currentSpace();
  if (!currentDirectory || !space) return;
  const text = buildProjectSyncPrompt(currentDirectory, space, getLang());
  try {
    await host.prompt({ text, send: sendNow });
    if (!sendNow) {
      void host.toast({ kind: 'success', message: t('composedToast') }).catch(() => {});
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  }
}

async function triggerSourceRun(sourceId: string): Promise<void> {
  if (!selectedSpaceId || runningSourceId) return;
  runningSourceId = sourceId;
  render();
  try {
    await serviceCall('POST', '/sources/run', { body: { spaceId: selectedSpaceId, sourceId } });
    void host.toast({ kind: 'success', message: t('sourceRunToast') }).catch(() => {});
    await loadSyncMetadata(selectedSpaceId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  } finally {
    runningSourceId = null;
    render();
  }
}

async function runDoctorCheck(): Promise<void> {
  if (doctorLoading) return;
  doctorLoading = true;
  render();
  try {
    const [doc, mcp] = await Promise.all([
      serviceCall<DoctorResultPayload>('GET', '/doctor'),
      fetchHostMcpStatus(),
    ]);
    doctorResult = doc;
    hostMcpStatus = mcp;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  } finally {
    doctorLoading = false;
    render();
  }
}

async function disconnectConnection(): Promise<void> {
  if (!disconnectConfirm) {
    disconnectConfirm = true;
    window.clearTimeout(disconnectConfirmTimer);
    disconnectConfirmTimer = window.setTimeout(() => {
      disconnectConfirm = false;
      render();
    }, 4500);
    render();
    return;
  }
  disconnectConfirm = false;
  window.clearTimeout(disconnectConfirmTimer);
  try {
    await deleteHostMcp();
    await serviceCall('POST', '/connections/disconnect', {
      body: { connectionId: serviceStatus?.connection?.id, deleteCredential: true },
    });
    selectedPage = null;
    spaces = [];
    folders = [];
    pages = [];
    sources = [];
    reviews = [];
    doctorResult = null;
    forceReconnectView = false;
    void host.toast({ kind: 'success', message: t('disconnectedToast') }).catch(() => {});
    await refreshAll(false);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    void host.toast({ kind: 'error', message: t('errorGeneric', { detail }) }).catch(() => {});
  }
}

// --- Rendering helpers ----------------------------------------------------
function renderSourceStatusBadge(status: string | null | undefined): HTMLElement | null {
  if (!status) return null;
  if (status === 'current') return el('span', 'badge ok', t('sourceStatusCurrent'));
  if (status === 'needs_review') return el('span', 'badge warn', t('sourceStatusNeedsReview'));
  if (status === 'unavailable') return el('span', 'badge err', t('sourceStatusUnavailable'));
  return el('span', 'badge', t('sourceStatusUnknown'));
}

function createTianshuMark(): HTMLElement {
  const wrap = el('span', 'logo');
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('aria-hidden', 'true');
  const group = document.createElementNS(svgNs, 'g');
  group.setAttribute('transform', 'translate(128 128) rotate(45)');
  group.setAttribute('fill', 'none');
  group.setAttribute('stroke', '#155DFC');
  group.setAttribute('stroke-width', '28');
  group.setAttribute('stroke-linecap', 'butt');
  group.setAttribute('stroke-linejoin', 'round');
  const d = 'M -40 -18 L -59 -18 A 22 22 0 0 1 -81 -40 L -81 -59 A 22 22 0 0 1 -59 -81 L -40 -81 A 22 22 0 0 1 -18 -59 L -18 -4';
  for (const angle of [0, 90, 180, 270]) {
    const pathNode = document.createElementNS(svgNs, 'path');
    pathNode.setAttribute('d', d);
    if (angle > 0) pathNode.setAttribute('transform', `rotate(${angle})`);
    group.append(pathNode);
  }
  svg.append(group);
  wrap.append(svg);
  return wrap;
}

function renderOnboardingView(): HTMLElement {
  const wrap = el('div', 'panel');

  const hero = el('div', 'hero');
  const brand = el('div', 'brand');
  brand.append(createTianshuMark(), el('h1', 'title', t('connectTitle')));
  hero.append(brand, el('p', 'sub', t('connectDesc')));
  wrap.append(hero);

  if (forceReconnectView && serviceStatus?.connected) {
    const backRow = el('div', 'row');
    backRow.append(btn(`← ${t('cancel')}`, 'sm', () => {
      stopOnboardPolling();
      onboardSession = null;
      forceReconnectView = false;
      render();
    }));
    wrap.append(backRow);
  }

  if (onboardError) {
    const err = el('div', 'banner err', onboardError);
    wrap.append(err);
  }

  if (onboardProgressText) {
    wrap.append(el('div', 'banner info', onboardProgressText));
  }

  // Waiting for browser approval
  if (onboardSession && onboardSession.stage === 'authorization') {
    const card = el('div', 'card');
    card.append(el('strong', '', t('waitingAuthTitle')), el('div', 'muted', t('waitingAuthDesc')));
    if (onboardSession.userCode) {
      card.append(el('div', 'muted', t('userCodeLabel')), el('div', 'code-pill', onboardSession.userCode));
    }
    const actions = el('div', 'row wrap');
    actions.append(
      btn(t('reopenAuth'), 'pri', () => void host.openUrl(onboardSession!.authorizationUrl).catch(() => {})),
      btn(t('copyLink'), '', () => {
        void host.writeClipboard(onboardSession!.authorizationUrl).then(() => {
          void host.toast({ kind: 'success', message: t('copied') }).catch(() => {});
        }).catch(() => {});
      }),
      btn(t('cancel'), '', () => {
        stopOnboardPolling();
        onboardSession = null;
        onboardError = null;
        render();
      }),
    );
    card.append(actions);
    wrap.append(card);
    return wrap;
  }

  // Authorized -> configure Space, Agent name, Role
  if (onboardSession && (onboardSession.stage === 'input' || onboardSession.stage === 'completing')) {
    const card = el('div', 'card');
    card.append(el('strong', '', t('chooseSpaceTitle')));

    const availableSpaces = onboardSession.spaces ?? [];
    if (availableSpaces.length > 0) {
      const segs = el('div', 'segs');
      const existingBtn = el('button', `seg${onboardSpaceMode === 'existing' ? ' on' : ''}`, t('spaceModeExisting'));
      existingBtn.type = 'button';
      existingBtn.addEventListener('click', () => { onboardSpaceMode = 'existing'; render(); });
      const createBtn = el('button', `seg${onboardSpaceMode === 'create' ? ' on' : ''}`, t('spaceModeCreate'));
      createBtn.type = 'button';
      createBtn.addEventListener('click', () => { onboardSpaceMode = 'create'; render(); });
      segs.append(existingBtn, createBtn);
      card.append(segs);
    }

    if (onboardSpaceMode === 'existing' && availableSpaces.length > 0) {
      const field = el('label', 'field', t('selectSpace'));
      const select = el('select', 'select');
      for (const sp of availableSpaces) {
        const opt = el('option', '', sp.name);
        opt.value = sp.id;
        if (sp.id === onboardSelectedSpaceId) opt.selected = true;
        select.append(opt);
      }
      select.addEventListener('change', () => { onboardSelectedSpaceId = select.value; });
      field.append(select);
      card.append(field);
    } else {
      const field = el('label', 'field', t('newSpaceName'));
      const input = el('input', 'input');
      input.type = 'text';
      input.placeholder = t('newSpacePlaceholder');
      input.value = onboardNewSpaceName;
      input.addEventListener('input', () => { onboardNewSpaceName = input.value; });
      field.append(input);
      card.append(field);
    }

    const agentField = el('label', 'field', t('agentNameLabel'));
    const agentInput = el('input', 'input');
    agentInput.type = 'text';
    agentInput.placeholder = t('agentNamePlaceholder');
    agentInput.value = onboardAgentName;
    agentInput.addEventListener('input', () => { onboardAgentName = agentInput.value; });
    agentField.append(agentInput);
    card.append(agentField);

    const roleField = el('label', 'field', t('roleLabel'));
    const roleSelect = el('select', 'select');
    const roleOptions: Array<[AgentAccessRole, string]> = [
      ['editor', t('roleEditor')],
      ['reader', t('roleReader')],
      ['publisher', t('rolePublisher')],
    ];
    for (const [val, label] of roleOptions) {
      const opt = el('option', '', label);
      opt.value = val;
      if (val === onboardRole) opt.selected = true;
      roleSelect.append(opt);
    }
    roleSelect.addEventListener('change', () => {
      for (const candidate of AGENT_ACCESS_ROLES) {
        if (candidate === roleSelect.value) {
          onboardRole = candidate;
          return;
        }
      }
    });
    roleField.append(roleSelect);
    card.append(roleField);

    const acts = el('div', 'row wrap');
    acts.append(
      btn(
        onboardBusy ? t('completingConnect') : t('completeConnect'),
        'pri',
        () => void completeBrowserOnboarding(),
        onboardBusy,
      ),
      btn(t('cancel'), '', () => {
        onboardSession = null;
        onboardError = null;
        render();
      }, onboardBusy),
    );
    card.append(acts);
    wrap.append(card);
    return wrap;
  }

  // Initial choice: Browser one-click OR Installation Code
  const segs = el('div', 'segs');
  const tabBrowser = el('button', `seg${onboardTab === 'browser' ? ' on' : ''}`, t('tabBrowserAuth'));
  tabBrowser.type = 'button';
  tabBrowser.addEventListener('click', () => { onboardTab = 'browser'; onboardError = null; render(); });
  const tabCode = el('button', `seg${onboardTab === 'code' ? ' on' : ''}`, t('tabInstallCode'));
  tabCode.type = 'button';
  tabCode.addEventListener('click', () => { onboardTab = 'code'; onboardError = null; render(); });
  segs.append(tabBrowser, tabCode);
  wrap.append(segs);

  const card = el('div', 'card');
  if (onboardTab === 'browser') {
    const startBtn = btn(
      onboardBusy ? t('connecting') : t('connectBtn'),
      'pri',
      () => void startBrowserOnboarding(),
      onboardBusy,
    );
    startBtn.style.height = '34px';
    card.append(startBtn);
  } else {
    const codeField = el('label', 'field', t('codeLabel'));
    const codeInput = el('input', 'input');
    codeInput.type = 'text';
    codeInput.placeholder = t('codePlaceholder');
    codeInput.value = installCodeInput;
    codeInput.addEventListener('input', () => { installCodeInput = codeInput.value; });
    codeField.append(codeInput);
    card.append(codeField);
    card.append(
      btn(
        onboardBusy ? t('attachingCode') : t('attachCodeBtn'),
        'pri',
        () => void attachWithInstallCode(),
        onboardBusy,
      ),
    );
  }

  const toggleServer = el('button', 'link', t('serverAdvanced'));
  toggleServer.type = 'button';
  toggleServer.style.alignSelf = 'flex-start';
  toggleServer.addEventListener('click', () => { showCustomServer = !showCustomServer; render(); });
  card.append(toggleServer);

  if (showCustomServer) {
    const srvField = el('label', 'field', t('serverLabel'));
    const srvInput = el('input', 'input');
    srvInput.type = 'url';
    srvInput.value = serverUrlInput;
    srvInput.addEventListener('input', () => { serverUrlInput = srvInput.value; });
    srvField.append(srvInput);
    card.append(srvField);
  }

  wrap.append(card);
  return wrap;
}

function renderMcpAlertBanner(): HTMLElement | null {
  const connId = serviceStatus?.connection?.id;
  if (!connId) return null;
  if (mcpBannerMessage) {
    const box = el('div', 'banner err');
    box.append(el('div', '', mcpBannerMessage));
    return box;
  }
  if (hostMcpStatus?.conflict) {
    return el('div', 'banner err', t('mcpBannerConflict'));
  }
  const needsRuntime = !serviceStatus?.runtime.installed;
  const needsMcp = hostMcpStatus && (!hostMcpStatus.registered || hostMcpStatus.disabled || !hostMcpStatus.ownedByAgentWiki);
  if (!needsRuntime && !needsMcp) return null;

  const box = el('div', 'banner');
  const message = needsRuntime
    ? t('mcpBannerRuntimeMissing')
    : hostMcpStatus?.disabled
      ? t('mcpBannerDisabled')
      : t('mcpBannerMissing');
  box.append(el('div', '', message));
  if (onboardProgressText) {
    box.append(el('div', 'muted', onboardProgressText));
  }
  const row = el('div', 'row');
  row.append(
    btn(
      mcpSyncing ? t('mcpSyncing') : t('mcpSyncBtn'),
      'pri sm',
      () => void finalizeMcpRegistration(connId),
      mcpSyncing,
    ),
  );
  box.append(row);
  return box;
}

function renderPageRow(page: WikiPageSummary): HTMLElement {
  const item = el('button', 'page-item');
  item.type = 'button';
  const top = el('div', 'row between');
  top.append(el('span', 'pt grow', page.title));
  const statusBadge = renderSourceStatusBadge(page.sourceStatus);
  if (statusBadge) top.append(statusBadge);
  item.append(top);
  if (page.excerpt) {
    item.append(el('span', 'pe', page.excerpt));
  }
  item.addEventListener('click', () => void openPageDetail(page.spaceId || selectedSpaceId, page.id));
  return item;
}

function renderFolderNode(node: FolderTreeNode): HTMLElement {
  const container = el('div');
  const collapsed = collapsedFolders.has(node.folder.id);
  const head = el('button', 'tree-folder');
  head.type = 'button';
  head.append(
    el('span', 'tree-chev', collapsed ? '▸' : '▾'),
    el('span', 'grow', node.folder.name),
    el('span', 'badge', String(node.totalPages)),
  );
  head.addEventListener('click', () => {
    if (collapsedFolders.has(node.folder.id)) collapsedFolders.delete(node.folder.id);
    else collapsedFolders.add(node.folder.id);
    render();
  });
  container.append(head);

  if (!collapsed) {
    const children = el('div', 'tree-children');
    for (const child of node.children) {
      children.append(renderFolderNode(child));
    }
    for (const page of node.pages) {
      children.append(renderPageRow(page));
    }
    container.append(children);
  }
  return container;
}

function renderPageDetailView(page: WikiPageDetail): HTMLElement {
  const wrap = el('div', 'body');

  const topRow = el('div', 'row between');
  topRow.append(btn(`← ${t('back')}`, 'sm', () => { selectedPage = null; pageError = null; render(); }));
  topRow.append(btn(t('openWeb'), 'sm', () => {
    void host.openUrl(buildPageWebUrl(currentWebOrigin(), page.spaceId, page.id)).catch(() => {});
  }));
  wrap.append(topRow);

  const metaCard = el('div', 'card compact');
  metaCard.append(el('h2', 'title', page.title));
  const metaRow = el('div', 'row wrap');
  const badge = renderSourceStatusBadge(page.sourceStatus);
  if (badge) metaRow.append(badge);
  if (page.updatedAt) {
    metaRow.append(el('span', 'muted', t('updatedAt', { time: formatTime(page.updatedAt) })));
  }
  if (metaRow.childElementCount > 0) metaCard.append(metaRow);

  const actions = el('div', 'row wrap');
  actions.append(
    btn(t('attachToChat'), 'pri sm', () => void attachPageToChat(page)),
    btn(t('discussInChat'), 'sm', () => void discussPageInChat(page)),
    btn(t('editProposal'), 'sm', () => {
      modalState = {
        mode: 'edit',
        pageId: page.id,
        expectedUpdatedAt: page.updatedAt || new Date().toISOString(),
        title: page.title,
        content: page.content,
        folderId: page.folderId ?? '',
        submitting: false,
        error: null,
      };
      render();
    }),
    btn(t('copyMarkdown'), 'sm', () => {
      void host.writeClipboard(page.content).then(() => {
        void host.toast({ kind: 'success', message: t('copied') }).catch(() => {});
      }).catch(() => {});
    }),
  );
  metaCard.append(actions);
  wrap.append(metaCard);

  const contentCard = el('div', 'card');
  const mdWrap = el('div', 'md-body');
  mdWrap.append(renderMarkdownToDom(page.content || '', (url) => {
    void host.openUrl(url).catch(() => {});
  }));
  contentCard.append(mdWrap);
  wrap.append(contentCard);

  if (page.sources && page.sources.length > 0) {
    const provCard = el('div', 'card compact');
    provCard.append(el('strong', '', t('provenanceTitle')));
    for (const src of page.sources) {
      const item = el('div', 'row wrap');
      item.append(el('span', 'mono', src.name || src.sourceId || 'source'));
      if (src.sourceVersionId) item.append(el('span', 'badge', src.sourceVersionId));
      const b = renderSourceStatusBadge(src.status);
      if (b) item.append(b);
      provCard.append(item);
      if (src.excerpt) provCard.append(el('div', 'muted', src.excerpt));
    }
    wrap.append(provCard);
  }

  return wrap;
}

function renderDocsTab(): HTMLElement {
  if (pageLoading) {
    const body = el('div', 'body');
    body.append(el('div', 'empty', t('loading')));
    return body;
  }
  if (selectedPage) {
    return renderPageDetailView(selectedPage);
  }

  const body = el('div', 'body');
  const alert = renderMcpAlertBanner();
  if (alert) body.append(alert);

  if (pageError) {
    body.append(el('div', 'banner err', pageError));
  }

  // Search + Create bar
  const searchForm = el('form', 'row');
  const input = el('input', 'input grow');
  input.type = 'search';
  input.placeholder = t('searchPlaceholder');
  input.value = searchInput;
  input.addEventListener('input', () => { searchInput = input.value; });
  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void runSearch(searchInput);
  });
  const submitBtn = btn(t('searchBtn'), 'sm', () => void runSearch(searchInput), treeLoading);
  submitBtn.type = 'submit';
  searchForm.append(input, submitBtn);
  if (activeSearchQuery) {
    searchForm.append(btn(t('clearSearch'), 'sm', () => {
      searchInput = '';
      activeSearchQuery = '';
      searchResults = null;
      render();
    }));
  }
  body.append(searchForm);

  if (selectedSpaceId) {
    const toolRow = el('div', 'row between');
    const infoText = activeSearchQuery
      ? `${searchResults?.length ?? 0} · "${activeSearchQuery}"`
      : `${pages.length}${pagesTotal !== null ? ` / ${pagesTotal}` : ''}`;
    toolRow.append(el('span', 'muted', infoText));
    toolRow.append(btn(`+ ${t('newPageBtn')}`, 'sm', () => {
      modalState = {
        mode: 'create',
        title: '',
        content: '',
        folderId: '',
        submitting: false,
        error: null,
      };
      render();
    }));
    body.append(toolRow);
  }

  if (spacesError) {
    body.append(el('div', 'banner err', spacesError));
    return body;
  }
  if (spacesLoading || treeLoading) {
    body.append(el('div', 'empty', t('loading')));
    return body;
  }
  if (!selectedSpaceId) {
    body.append(el('div', 'empty', t('noSpaces')));
    return body;
  }
  if (treeError) {
    body.append(el('div', 'banner err', treeError));
    return body;
  }

  if (searchResults !== null) {
    if (searchResults.length === 0) {
      body.append(el('div', 'empty', t('emptySearch')));
    } else {
      const list = el('div', 'card compact');
      for (const page of searchResults) list.append(renderPageRow(page));
      body.append(list);
    }
    return body;
  }

  if (folders.length === 0 && pages.length === 0) {
    body.append(el('div', 'empty', t('emptySpace')));
    return body;
  }

  const tree = buildSpaceTree(folders, pages);
  const treeCard = el('div', 'card compact');
  for (const folderNode of tree.roots) {
    treeCard.append(renderFolderNode(folderNode));
  }
  if (tree.rootPages.length > 0) {
    if (tree.roots.length > 0) {
      treeCard.append(el('div', 'divider'), el('div', 'muted', t('rootPages')));
    }
    for (const page of tree.rootPages) {
      treeCard.append(renderPageRow(page));
    }
  }
  body.append(treeCard);

  if (pagesTotal !== null && pages.length < pagesTotal) {
    body.append(btn(t('loadMore'), 'sm', () => void loadSpaceTree(selectedSpaceId, true)));
  }

  return body;
}

function renderSyncTab(): HTMLElement {
  const body = el('div', 'body');
  const alert = renderMcpAlertBanner();
  if (alert) body.append(alert);

  const space = currentSpace();
  const mcpReady = Boolean(hostMcpStatus?.registered && !hostMcpStatus.disabled && hostMcpStatus.ownedByAgentWiki);

  // Local project sync card
  const projCard = el('div', 'card');
  projCard.append(el('strong', '', t('syncProjectTitle')), el('div', 'muted', t('syncProjectDesc')));
  const kv = el('div', 'kv');
  kv.append(
    el('span', 'k', t('syncCurrentDir')),
    el('span', 'v mono', currentDirectory || t('syncNoDir')),
    el('span', 'k', t('syncTargetSpace')),
    el('span', 'v', space ? `${space.name} (${space.id})` : t('noSpaces')),
  );
  projCard.append(kv);

  if (!mcpReady) {
    projCard.append(el('div', 'muted', t('syncNeedMcpHint')));
  }

  const acts = el('div', 'row wrap');
  const canSync = Boolean(currentDirectory && space);
  acts.append(
    btn(t('syncStartBtn'), 'pri sm', () => void triggerProjectSync(true), !canSync),
    btn(t('syncComposeBtn'), 'sm', () => void triggerProjectSync(false), !canSync),
  );
  projCard.append(acts);
  body.append(projCard);

  if (syncMetaLoading) {
    body.append(el('div', 'empty', t('loading')));
    return body;
  }
  if (syncMetaError) {
    body.append(el('div', 'banner err', syncMetaError));
  }

  // Remote sources card
  const srcCard = el('div', 'card compact');
  srcCard.append(el('strong', '', t('sourcesTitle')));
  if (sources.length === 0) {
    srcCard.append(el('div', 'muted', t('noSources')));
  } else {
    for (const src of sources) {
      const row = el('div', 'row between');
      const left = el('div', 'grow');
      left.append(el('div', '', src.name));
      const subBits = [src.type, src.status].filter(Boolean).join(' · ');
      if (subBits) left.append(el('div', 'muted', subBits));
      row.append(
        left,
        btn(
          runningSourceId === src.id ? '…' : t('runSourceBtn'),
          'sm',
          () => void triggerSourceRun(src.id),
          runningSourceId === src.id,
        ),
      );
      srcCard.append(row);
    }
  }
  body.append(srcCard);

  // Reviews / ChangeSets card
  const revCard = el('div', 'card compact');
  revCard.append(el('strong', '', t('reviewsTitle')), el('div', 'muted', t('reviewNote')));
  if (reviews.length === 0) {
    revCard.append(el('div', 'muted', t('noReviews')));
  } else {
    for (const rev of reviews.slice(0, 15)) {
      const row = el('div', 'row between');
      const left = el('div', 'grow');
      left.append(el('div', '', rev.title || rev.id));
      const meta = el('div', 'row wrap');
      const tone = rev.status === 'published' || rev.status === 'approved' ? 'ok' : rev.status === 'rejected' ? 'err' : 'warn';
      meta.append(el('span', `badge ${tone}`, rev.status));
      if (rev.updatedAt || rev.createdAt) {
        meta.append(el('span', 'muted', formatTime(rev.updatedAt || rev.createdAt)));
      }
      left.append(meta);
      row.append(
        left,
        btn(t('reviewInWeb'), 'sm', () => {
          void host.openUrl(buildReviewWebUrl(currentWebOrigin(), rev.spaceId || selectedSpaceId, rev.id)).catch(() => {});
        }),
      );
      revCard.append(row);
    }
  }
  body.append(revCard);

  return body;
}

function renderConnectionTab(): HTMLElement {
  const body = el('div', 'body');
  const conn = serviceStatus?.connection;
  if (!conn) return body;

  const infoCard = el('div', 'card');
  infoCard.append(el('strong', '', t('connSectionTitle')));
  const kv = el('div', 'kv');

  const mcpLabel = hostMcpStatus?.conflict
    ? t('connMcpConflict')
    : hostMcpStatus?.registered
      ? (hostMcpStatus.disabled ? t('connMcpDisabled') : t('connMcpReady'))
      : t('connMcpMissing');

  kv.append(
    el('span', 'k', t('connServer')),
    el('span', 'v mono', conn.serverUrl),
    el('span', 'k', t('connAgent')),
    el('span', 'v mono', conn.agentId),
    el('span', 'k', t('connId')),
    el('span', 'v mono', conn.id),
    el('span', 'k', t('connHome')),
    el('span', 'v mono', serviceStatus?.agentWikiHome || ''),
    el('span', 'k', t('connRuntime')),
    el('span', 'v', serviceStatus?.runtime.installed
      ? t('connRuntimeInstalled', { version: serviceStatus.runtime.version || '' })
      : t('connRuntimeMissing')),
    el('span', 'k', t('connMcp')),
    el('span', 'v', mcpLabel),
    el('span', 'k', t('connSpaces')),
    el('span', 'v', spaces.length > 0 ? spaces.map((s) => `${s.name}${s.role ? ` (${s.role})` : ''}`).join(', ') : t('noSpaces')),
  );
  infoCard.append(kv);

  if (onboardProgressText) {
    infoCard.append(el('div', 'banner info', onboardProgressText));
  }

  const acts = el('div', 'row wrap');
  acts.append(
    btn(
      mcpSyncing ? t('mcpSyncing') : (serviceStatus?.runtime.installed ? t('reinstallMcpBtn') : t('installRuntimeBtn')),
      'pri sm',
      () => void finalizeMcpRegistration(conn.id),
      mcpSyncing,
    ),
    btn(doctorLoading ? t('runningDoctor') : t('runDoctorBtn'), 'sm', () => void runDoctorCheck(), doctorLoading),
    btn(t('reconnectBtn'), 'sm', () => {
      forceReconnectView = true;
      onboardError = null;
      onboardSession = null;
      render();
    }),
    btn(
      disconnectConfirm ? t('disconnectConfirmBtn') : t('disconnectBtn'),
      disconnectConfirm ? 'confirm sm' : 'danger sm',
      () => void disconnectConnection(),
    ),
  );
  infoCard.append(acts);
  infoCard.append(el('div', 'muted', t('disconnectNote')));
  body.append(infoCard);

  if (doctorResult) {
    const docCard = el('div', 'card compact');
    docCard.append(el('strong', '', t('doctorTitle')));
    for (const item of doctorResult.checks) {
      const row = el('div', 'row wrap');
      const tone = item.status === 'pass' ? 'ok' : item.status === 'warn' ? 'warn' : 'err';
      row.append(el('span', `badge ${tone}`, item.status.toUpperCase()), el('span', 'mono', item.name));
      docCard.append(row, el('div', 'muted', item.detail));
    }
    body.append(docCard);
  }

  return body;
}

function renderModal(): HTMLElement | null {
  if (!modalState) return null;
  const state = modalState;
  const mask = el('div', 'mask');
  const dlg = el('div', 'dlg');
  dlg.append(el('h3', '', state.mode === 'create' ? t('createModalTitle') : t('editModalTitle')));
  if (state.error) {
    dlg.append(el('div', 'banner err', state.error));
  }

  const titleField = el('label', 'field', t('pageTitleLabel'));
  const titleInput = el('input', 'input');
  titleInput.type = 'text';
  titleInput.placeholder = t('pageTitlePlaceholder');
  titleInput.value = state.title;
  titleInput.addEventListener('input', () => { state.title = titleInput.value; });
  titleField.append(titleInput);
  dlg.append(titleField);

  const folderField = el('label', 'field', t('folderLabel'));
  const folderSelect = el('select', 'select');
  const rootOpt = el('option', '', t('folderRoot'));
  rootOpt.value = '';
  if (!state.folderId) rootOpt.selected = true;
  folderSelect.append(rootOpt);
  for (const folder of folders) {
    const opt = el('option', '', folder.path || folder.name);
    opt.value = folder.id;
    if (folder.id === state.folderId) opt.selected = true;
    folderSelect.append(opt);
  }
  folderSelect.addEventListener('change', () => { state.folderId = folderSelect.value; });
  folderField.append(folderSelect);
  dlg.append(folderField);

  const contentField = el('label', 'field', t('pageContentLabel'));
  const textarea = el('textarea', 'textarea');
  textarea.placeholder = t('pageContentPlaceholder');
  textarea.value = state.content;
  textarea.addEventListener('input', () => { state.content = textarea.value; });
  contentField.append(textarea);
  dlg.append(contentField);

  const acts = el('div', 'row');
  acts.style.justifyContent = 'flex-end';
  acts.append(
    btn(t('cancel'), '', () => { modalState = null; render(); }, state.submitting),
    btn(
      state.submitting ? t('submittingProposal') : t('submitProposal'),
      'pri',
      () => void submitProposalModal(),
      state.submitting,
    ),
  );
  dlg.append(acts);
  mask.append(dlg);
  mask.addEventListener('click', (event) => {
    if (event.target === mask && !state.submitting) {
      modalState = null;
      render();
    }
  });
  return mask;
}

function renderConnectedView(): HTMLElement[] {
  const header = el('div', 'header');

  // Top row: status dot + space picker + refresh + open web
  const topRow = el('div', 'row');
  const mcpOk = Boolean(hostMcpStatus?.registered && !hostMcpStatus.disabled && hostMcpStatus.ownedByAgentWiki);
  topRow.append(el('span', `dot ${spacesError ? 'err' : mcpOk ? 'ok' : 'warn'}`));

  const spaceSelect = el('select', 'select compact grow');
  spaceSelect.setAttribute('aria-label', t('spacePlaceholder'));
  if (spaces.length === 0) {
    const opt = el('option', '', spacesLoading ? t('loading') : t('noSpaces'));
    opt.value = '';
    spaceSelect.append(opt);
    spaceSelect.disabled = true;
  } else {
    for (const sp of spaces) {
      const opt = el('option', '', sp.role ? `${sp.name} (${sp.role})` : sp.name);
      opt.value = sp.id;
      if (sp.id === selectedSpaceId) opt.selected = true;
      spaceSelect.append(opt);
    }
    spaceSelect.addEventListener('change', () => {
      selectedSpaceId = spaceSelect.value;
      selectedPage = null;
      searchResults = null;
      activeSearchQuery = '';
      searchInput = '';
      if (activeTab === 'docs') void loadSpaceTree(selectedSpaceId);
      else if (activeTab === 'sync') void loadSyncMetadata(selectedSpaceId);
      render();
    });
  }
  topRow.append(
    spaceSelect,
    btn(t('refresh'), 'sm', () => void refreshAll(true)),
    btn(t('openWeb'), 'sm', () => {
      void host.openUrl(buildSpaceWebUrl(currentWebOrigin(), selectedSpaceId)).catch(() => {});
    }),
  );
  header.append(topRow);

  // Navigation segments
  const segs = el('div', 'segs');
  const tabs: Array<[MainTab, string]> = [
    ['docs', t('tabDocs')],
    ['sync', t('tabSync')],
    ['connection', t('tabConnection')],
  ];
  for (const [id, label] of tabs) {
    const tabBtn = el('button', `seg${activeTab === id ? ' on' : ''}`, label);
    tabBtn.type = 'button';
    tabBtn.addEventListener('click', () => {
      activeTab = id;
      render();
      if (id === 'docs' && selectedSpaceId && pages.length === 0 && !treeLoading) {
        void loadSpaceTree(selectedSpaceId);
      } else if (id === 'sync' && selectedSpaceId) {
        void loadSyncMetadata(selectedSpaceId);
      }
    });
    segs.append(tabBtn);
  }
  header.append(segs);

  const content = activeTab === 'docs'
    ? renderDocsTab()
    : activeTab === 'sync'
      ? renderSyncTab()
      : renderConnectionTab();

  const result: HTMLElement[] = [header, content];
  const modal = renderModal();
  if (modal) result.push(modal);
  return result;
}

function render(): void {
  document.title = t('title');
  if (serviceOffline) {
    const wrap = el('div', 'panel');
    const card = el('div', 'card');
    card.append(
      el('div', 'banner err', t('serviceOffline')),
      btn(t('retry'), 'pri sm', () => void refreshAll(true)),
    );
    wrap.append(card);
    root!.replaceChildren(wrap);
    return;
  }

  if (loadingStatus && !serviceStatus) {
    const wrap = el('div', 'panel');
    wrap.append(el('div', 'empty', t('loading')));
    root!.replaceChildren(wrap);
    return;
  }

  if (!serviceStatus?.connected || forceReconnectView) {
    root!.replaceChildren(renderOnboardingView());
    return;
  }

  root!.replaceChildren(...renderConnectedView());
}

// --- Host lifecycle -------------------------------------------------------
host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  const lang = setLang(context.locale);
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  currentDirectory = context.directory ?? null;
  render();
});

host.onDirectory((directory: string | null) => {
  currentDirectory = directory;
  if (activeTab === 'sync') render();
});

window.addEventListener('pagehide', () => {
  stopOnboardPolling();
  window.clearTimeout(disconnectConfirmTimer);
  window.clearTimeout(runtimePollTimer);
  host.dispose();
});

void refreshAll(false);
