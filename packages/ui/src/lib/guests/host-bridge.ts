import {
  HostRequestError,
  type GuestStorageRequest,
  type GuestStorageResult,
  type GuestStatusControl,
  type GuestResultCardsRequest,
  type GuestWorkspaceQuery,
  type GuestWorkspaceSnapshot,
  type GuestWorkspaceSubscription,
  type GuestShellsSubscription,
  type GuestSessionActivitiesSubscription,
  type GuestShellOutputRequest,
  type GuestShellOutputResult,
  type GuestShellStopResult,
  type GuestWorkflowRunRequest,
  type GuestWorkflowRunsListRequest,
  type GuestWorkflowRunsSnapshot,
  type GuestWorkflowRunsSubscription,
  GUEST_SESSION_AGENT_MAX,
  GUEST_SESSION_MODEL_MAX,
  OPENCHAMBER_SDK_API_VERSION,
  OPENCHAMBER_SDK_CHANNEL,
  type AttachIssueRequest,
  type GuestItem,
  type GuestOpenCodePluginOptionsSnapshot,
  type GuestOpenCodePluginOptionsUpdate,
  type GuestPopoverRequest,
  type OpenCodePluginOptionsResult,
  type PromptRequest,
  type PromptResult,
  type SessionLifecycleEvent,
  type SessionLifecyclePhase,
  type StartSessionRequest,
  type GenerateRequest,
  type GuestConnection,
  type GuestMessage,
  type GuestModelOption,
  type GuestTaskDetail,
  type GuestRequest,
  type GuestServiceRequest,
  type GuestSettings,
  type GuestSessionPromptRequest,
  type GuestSessionPromptResult,
  type HostMessage,
  type HostReadyContext,
  type HostRequestErrorCode,
  type HostResultPayload,
  type LateGenerateResult,
  type ResolveResultPayload,
  type SessionSnapshot,
  type StartSessionResult,
  type ToastRequest,
  type GuestNotifyRequest,
} from '@openchamber/sdk';

import type { GuestFileProxyResult, GuestFileRequest } from '@/lib/guests/files';
import type { GuestGenerateProxyResult } from '@/lib/guests/generate';
import type { GuestNotifyProxyResult } from '@/lib/guests/notify';
import type { GuestOpenCommitResult } from '@/lib/guests/open-commit';
import type { GuestOpenWalkthroughResult } from '@/lib/guests/open-walkthrough';
import type { GuestOpenSurfaceResult } from '@/lib/guests/open-surface';
import type { GuestRequestProxyResult } from '@/lib/guests/oauth';
import type { GuestServiceProxyResult } from '@/lib/guests/service';

import { isContextPanelMode, type ContextPanelMode } from '@/lib/surfaces/modes';

const isProjectRelativePreviewPath = (path: string): boolean => {
  const value = path.trim();
  return value.length > 0 && value.length <= 1024
    && !value.startsWith('/') && !value.startsWith('~/') && !/^[A-Za-z]:/.test(value)
    && !value.includes('\0') && !value.split('/').includes('..');
};

type HostBridgeEffects = {
  workspaceRead: (query: GuestWorkspaceQuery) => GuestWorkspaceSnapshot;
  workspaceSubscribe: (subscription: GuestWorkspaceSubscription) => void;
  workspaceUnsubscribe: (subscriptionId: string) => void;
  shellsSubscribe: (subscription: GuestShellsSubscription) => void;
  shellsUnsubscribe: (subscriptionId: string) => void;
  sessionActivitiesSubscribe: (subscription: GuestSessionActivitiesSubscription) => void;
  sessionActivitiesUnsubscribe: (subscriptionId: string) => void;
  shellOutput: (request: GuestShellOutputRequest) => Promise<GuestShellOutputResult>;
  shellStop: (request: { shellId: string }) => Promise<GuestShellStopResult>;
  workflowRunsList: (request: GuestWorkflowRunsListRequest) => Promise<GuestWorkflowRunsSnapshot>;
  workflowRunsSubscribe: (subscription: GuestWorkflowRunsSubscription) => void;
  workflowRunsUnsubscribe: (subscriptionId: string) => void;
  workflowRunOpen: (request: GuestWorkflowRunRequest) => Promise<void>;
  storage: (request: GuestStorageRequest) => Promise<GuestStorageResult>;
  setResultCards: (request: GuestResultCardsRequest) => void;
  setStatusControls: (controls: GuestStatusControl[]) => void;
  openSession: (sessionId: string) => Promise<void>;
  toast: (request: ToastRequest) => void;
  notify: (request: GuestNotifyRequest) => Promise<GuestNotifyProxyResult>;
  openUrl: (url: string) => Promise<boolean>;
  /** Open a context panel surface; the pane owns directory and runtime support. */
  openSurface: (mode: ContextPanelMode) => GuestOpenSurfaceResult;
  /** Open another extension's full page by its guest id. */
  openPage: (pageId: string, intent?: string, text?: string) => GuestOpenSurfaceResult;
  openProjectDialog: () => GuestOpenSurfaceResult;
  /** Ask the shell for a folder; `path` is null when the user cancelled. */
  pickDirectory: () => Promise<{ path: string | null }>;
  /** The models a handoff may pick, plus the host default. */
  listModels: () => Promise<{ models: GuestModelOption[]; current: string | null }>;
  /** Show a task's description in the host's full-size reader. */
  openTaskDetail: (detail: GuestTaskDetail) => GuestOpenSurfaceResult;
  /** Show the CLI's daemon log in the host's own window. */
  openLogs: () => GuestOpenSurfaceResult;
  /** Show a project file above the page; the guest names a project-relative path. */
  previewFile: (path: string) => GuestOpenSurfaceResult;
  openFile: (path: string) => Promise<boolean>;
  thumbnailFile: (path: string) => Promise<string | null>;
  writeClipboard: (text: string) => Promise<boolean>;
  compose: (text: string, mode: 'replace' | 'append') => void;
  attach: (issue: AttachIssueRequest) => void;
  startSession: (request: StartSessionRequest) => Promise<
    | StartSessionResult
    | { ok: false; code: HostRequestErrorCode; message: string }
    | null
  >;
  prompt: (request: PromptRequest) => Promise<
    | { ok: true; result: PromptResult }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
  sessionPrompt: (request: GuestSessionPromptRequest) => Promise<
    | { ok: true; result: GuestSessionPromptResult }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
  sessionLink: (issue: AttachIssueRequest) => Promise<
    | { ok: true }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
  close: () => void;
  oauthStart: () => Promise<boolean>;
  oauthDisconnect: () => Promise<boolean>;
  request: (request: GuestRequest) => Promise<GuestRequestProxyResult>;
  serviceRequest: (request: GuestServiceRequest) => Promise<GuestServiceProxyResult>;
  serviceStatus: () => Promise<
    | { ok: true; result: { status: import('@openchamber/sdk').ServiceStatus } }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
  /** One handler for read, write, list, and stat; the pane checks scope and grant, the server does the rest. */
  file: (request: GuestFileRequest) => Promise<GuestFileProxyResult>;
  /** One-off Small Model text generation; the pane checks the `model` grant, the server picks and calls the model. */
  generate: (request: GenerateRequest) => Promise<GuestGenerateProxyResult>;
  /** Rail badge for this guest; `null` clears. */
  setBadge: (count: number | null) => void;
  /** Show a commit of the open project in the Diff view; the pane owns directory and runtime support. */
  openCommit: (sha: string) => Promise<GuestOpenCommitResult>;
  openWalkthrough: (base: string) => Promise<GuestOpenWalkthroughResult>;
  /** Content height the guest asked for; only the Work Status section sizes its frame from it. */
  resize: (height: number) => void;
  /** The guest answered a host `resolve` with this id. Not a request, so no `result` goes back. */
  resolveResult: (id: string, payload: ResolveResultPayload) => void;
  openPopover?: (request: GuestPopoverRequest) => void;
  closePopover?: (id: string, reason: 'closed' | 'escape' | undefined) => void;
  setPopoverAnchorActive?: (id: string, active: boolean) => void;
  getOpenCodePluginOptions?: () => Promise<
    | { ok: true; result: OpenCodePluginOptionsResult }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
  setOpenCodePluginOptions?: (update: GuestOpenCodePluginOptionsUpdate) => Promise<
    | { ok: true; result: OpenCodePluginOptionsResult }
    | { ok: false; code: HostRequestErrorCode; message: string }
  >;
};

export const buildReadyMessage = (payload: HostReadyContext): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'ready',
  payload,
});

export const buildDirectoryMessage = (directory: string | null): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'directory',
  payload: { directory },
});

export const buildOpenTaskMessage = (
  taskId: string,
  directory: string | null,
  workspaceId: string | null = null,
): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'open-task',
  payload: { taskId, directory, workspaceId },
});

export const buildSessionMessage = (session: SessionSnapshot | null): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'session',
  payload: { session },
});

export const buildConnectionMessage = (connection: GuestConnection): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'connection',
  payload: { connection },
});

export const buildSettingsMessage = (settings: GuestSettings): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'settings',
  payload: { settings },
});

export const buildOpenCodePluginOptionsMessage = (payload: GuestOpenCodePluginOptionsSnapshot): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'opencode-plugin-options',
  payload,
});

export const buildItemMessage = (item: GuestItem | null): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'item',
  payload: { item },
});

export const buildResolveMessage = (id: string, command: string, args: string): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'resolve',
  id,
  payload: { command, args },
});

export const buildGenerateLateMessage = (result: LateGenerateResult): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'generate-late',
  payload: result,
});

export const buildSessionLifecycleMessage = (event: SessionLifecycleEvent): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'session-lifecycle',
  payload: event,
});

export const guestSessionLifecyclePhase = (
  status: { type?: string } | null | undefined,
): SessionLifecyclePhase | null => {
  if (status?.type === 'busy' || status?.type === 'retry') {
    return 'started';
  }
  if (status?.type === 'idle') {
    return 'completed';
  }
  if (status?.type) {
    return 'failure';
  }
  return null;
};

type GuestSessionSource = {
  id: string;
  title?: string | null;
  busy?: boolean;
  model?: string | null;
  agent?: string | null;
};

export const guestSessionModelId = (
  model: { providerID?: string | null; id?: string | null } | null | undefined,
): string | undefined => {
  const provider = model?.providerID?.trim();
  const id = model?.id?.trim();
  if (!provider || !id) return undefined;
  return `${provider}/${id}`;
};

export const toGuestSessionSnapshot = (
  session: GuestSessionSource | null | undefined,
): SessionSnapshot | null => {
  if (!session?.id) return null;
  const title = session.title?.trim();
  const snapshot: SessionSnapshot = {
    id: session.id,
    title: title || session.id,
    busy: Boolean(session.busy),
  };
  const model = session.model?.trim().slice(0, GUEST_SESSION_MODEL_MAX);
  if (model) snapshot.model = model;
  const agent = session.agent?.trim().slice(0, GUEST_SESSION_AGENT_MAX);
  if (agent) snapshot.agent = agent;
  return snapshot;
};

const okResult = (id: string, payload?: HostResultPayload): HostMessage => {
  if (payload) {
    return {
      channel: OPENCHAMBER_SDK_CHANNEL,
      v: OPENCHAMBER_SDK_API_VERSION,
      type: 'result',
      id,
      ok: true,
      payload,
    };
  }
  return {
    channel: OPENCHAMBER_SDK_CHANNEL,
    v: OPENCHAMBER_SDK_API_VERSION,
    type: 'result',
    id,
    ok: true,
  };
};

const errorResult = (id: string, error: string, code: HostRequestErrorCode = 'HOST_REJECTED'): HostMessage => ({
  channel: OPENCHAMBER_SDK_CHANNEL,
  v: OPENCHAMBER_SDK_API_VERSION,
  type: 'result',
  id,
  ok: false,
  error,
  code,
});

const fileResult = (id: string, result: GuestFileProxyResult): HostMessage => (
  result.ok ? okResult(id, result.result) : errorResult(id, result.message, result.code)
);

const isHttpUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const answerGuestMessage = async (
  message: GuestMessage,
  effects: HostBridgeEffects,
): Promise<HostMessage | null> => {
  try {
  switch (message.type) {
    case 'workspace-read': return okResult(message.id, effects.workspaceRead(message.payload));
    case 'workspace-subscribe': effects.workspaceSubscribe(message.payload); return okResult(message.id);
    case 'workspace-unsubscribe': effects.workspaceUnsubscribe(message.payload.subscriptionId); return okResult(message.id);
    case 'shells-subscribe': effects.shellsSubscribe(message.payload); return okResult(message.id);
    case 'shells-unsubscribe': effects.shellsUnsubscribe(message.payload.subscriptionId); return okResult(message.id);
    case 'session-activities-subscribe': effects.sessionActivitiesSubscribe(message.payload); return okResult(message.id);
    case 'session-activities-unsubscribe': effects.sessionActivitiesUnsubscribe(message.payload.subscriptionId); return okResult(message.id);
    case 'shell-output': return okResult(message.id, await effects.shellOutput(message.payload));
    case 'shell-stop': return okResult(message.id, await effects.shellStop(message.payload));
    case 'workflow-runs-list': return okResult(message.id, await effects.workflowRunsList(message.payload));
    case 'workflow-runs-subscribe': effects.workflowRunsSubscribe(message.payload); return okResult(message.id);
    case 'workflow-runs-unsubscribe': effects.workflowRunsUnsubscribe(message.payload.subscriptionId); return okResult(message.id);
    case 'workflow-run-open': await effects.workflowRunOpen(message.payload); return okResult(message.id);
    case 'storage': return okResult(message.id, await effects.storage(message.payload));
    case 'result-cards': effects.setResultCards(message.payload); return okResult(message.id);
    case 'status-controls': effects.setStatusControls(message.payload.controls); return okResult(message.id);
    case 'open-session': await effects.openSession(message.payload.sessionId); return okResult(message.id);
    // No answer: the pane handles these itself. File editor traffic belongs to
    // its file channel, not to a request/result pair.
    case 'hello':
    case 'action-result':
    case 'file-snapshot-result':
    case 'file-change':
    case 'file-save':
    case 'file-unsupported':
    case 'page-dirty':
    case 'generate-late-listen':
      return null;
    case 'toast':
      effects.toast(message.payload);
      return okResult(message.id);
    case 'notify': {
      const outcome = await effects.notify(message.payload);
      return outcome.ok
        ? okResult(message.id, outcome.result)
        : errorResult(message.id, outcome.message, outcome.code);
    }
    case 'open-url': {
      if (!isHttpUrl(message.payload.url)) {
        return errorResult(message.id, 'URL must be http or https.');
      }
      const opened = await effects.openUrl(message.payload.url);
      return opened ? okResult(message.id) : errorResult(message.id, 'Could not open URL.');
    }
    case 'open-surface': {
      if (!isContextPanelMode(message.payload.surfaceId)) {
        return errorResult(message.id, 'Unknown surface.');
      }
      const opened = effects.openSurface(message.payload.surfaceId);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'open-project-dialog': {
      const opened = effects.openProjectDialog();
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'pick-directory':
      return okResult(message.id, await effects.pickDirectory());
    case 'list-models':
      return okResult(message.id, await effects.listModels());
    case 'open-task-detail': {
      const opened = effects.openTaskDetail(message.payload);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'open-logs': {
      const opened = effects.openLogs();
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'open-page': {
      const opened = effects.openPage(message.payload.pageId, message.payload.intent, message.payload.text);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'preview-file': {
      if (!isProjectRelativePreviewPath(message.payload.path)) {
        return errorResult(message.id, 'Preview path must be relative to the open project.', 'BAD_PATH');
      }
      const opened = effects.previewFile(message.payload.path);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'open-file': {
      const opened = await effects.openFile(message.payload.path);
      return opened ? okResult(message.id) : errorResult(message.id, 'File is outside the allowed scope or cannot be opened.', 'BAD_PATH');
    }
    case 'thumbnail-file':
      return okResult(message.id, { dataUrl: await effects.thumbnailFile(message.payload.path) });
    case 'clipboard-write': {
      const copied = await effects.writeClipboard(message.payload.text);
      return copied ? okResult(message.id) : errorResult(message.id, 'Could not write clipboard.');
    }
    case 'compose':
      effects.compose(message.payload.text, message.payload.mode ?? 'append');
      return okResult(message.id);
    case 'attach': {
      if (!isHttpUrl(message.payload.url)) {
        return errorResult(message.id, 'URL must be http or https.');
      }
      effects.attach(message.payload);
      return okResult(message.id);
    }
    case 'start-session': {
      if (!isHttpUrl(message.payload.url)) {
        return errorResult(message.id, 'URL must be http or https.');
      }
      const started = await effects.startSession(message.payload);
      if (!started) {
        return errorResult(message.id, 'Could not start that session.');
      }
      if ('sessionId' in started) {
        return okResult(message.id, started);
      }
      return errorResult(message.id, started.message, started.code);
    }
    case 'prompt': {
      const prompted = await effects.prompt(message.payload);
      if (!prompted.ok) {
        return errorResult(message.id, prompted.message, prompted.code);
      }
      return okResult(message.id, prompted.result);
    }
    case 'session-prompt': {
      const prompted = await effects.sessionPrompt(message.payload);
      if (!prompted.ok) {
        return errorResult(message.id, prompted.message, prompted.code);
      }
      return okResult(message.id, prompted.result);
    }
    case 'session-link': {
      if (!isHttpUrl(message.payload.url)) {
        return errorResult(message.id, 'URL must be http or https.');
      }
      const linked = await effects.sessionLink(message.payload);
      if (!linked.ok) {
        return errorResult(message.id, linked.message, linked.code);
      }
      return okResult(message.id);
    }
    case 'close':
      effects.close();
      return okResult(message.id);
    case 'oauth-start': {
      const started = await effects.oauthStart();
      return started ? okResult(message.id) : errorResult(message.id, 'Could not start OAuth.');
    }
    case 'oauth-disconnect': {
      const disconnected = await effects.oauthDisconnect();
      return disconnected ? okResult(message.id) : errorResult(message.id, 'Could not disconnect.');
    }
    case 'request': {
      const result = await effects.request(message.payload);
      if (!result.ok) {
        return errorResult(message.id, result.message, result.code);
      }
      return okResult(message.id, result.result);
    }
    case 'service-request': {
      const result = await effects.serviceRequest(message.payload);
      if (!result.ok) {
        return errorResult(message.id, result.message, result.code);
      }
      return okResult(message.id, result.result);
    }
    case 'service-status': {
      const result = await effects.serviceStatus();
      if (!result.ok) {
        return errorResult(message.id, result.message, result.code);
      }
      return okResult(message.id, result.result);
    }
    case 'file-read':
      return fileResult(message.id, await effects.file({ op: 'read', path: message.payload.path }));
    case 'file-write':
      return fileResult(message.id, await effects.file({ op: 'write', path: message.payload.path, content: message.payload.content }));
    case 'file-list':
      return fileResult(message.id, await effects.file({ op: 'list', path: message.payload.path }));
    case 'file-stat':
      return fileResult(message.id, await effects.file({ op: 'stat', path: message.payload.path }));
    case 'generate': {
      const result = await effects.generate(message.payload);
      if (!result.ok) {
        return errorResult(message.id, result.message, result.code);
      }
      return okResult(message.id, result.result);
    }
    case 'badge':
      effects.setBadge(message.payload.count);
      return okResult(message.id);
    case 'open-commit': {
      const opened = await effects.openCommit(message.payload.sha);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'open-walkthrough': {
      const opened = await effects.openWalkthrough(message.payload.base);
      return opened.ok ? okResult(message.id) : errorResult(message.id, opened.message, opened.code);
    }
    case 'resize':
      effects.resize(message.payload.height);
      return okResult(message.id);
    case 'resolve-result':
      effects.resolveResult(message.id, message.payload);
      return null;
    case 'popover-open':
      if (!effects.openPopover) return errorResult(message.id, 'This host does not support popovers.', 'UNSUPPORTED');
      effects.openPopover(message.payload);
      return okResult(message.id);
    case 'popover-close':
      if (!effects.closePopover) return errorResult(message.id, 'This host does not support popovers.', 'UNSUPPORTED');
      effects.closePopover(message.payload.id, message.payload.reason);
      return okResult(message.id);
    case 'popover-anchor':
      if (!effects.setPopoverAnchorActive) return errorResult(message.id, 'This host does not support popovers.', 'UNSUPPORTED');
      effects.setPopoverAnchorActive(message.payload.id, message.payload.active);
      return okResult(message.id);
    case 'opencode-plugin-options-get': {
      if (!effects.getOpenCodePluginOptions) {
        return errorResult(message.id, 'This host does not support plugin options.', 'UNSUPPORTED');
      }
      const result = await effects.getOpenCodePluginOptions();
      return result.ok ? okResult(message.id, result.result) : errorResult(message.id, result.message, result.code);
    }
    case 'opencode-plugin-options-set': {
      if (!effects.setOpenCodePluginOptions) {
        return errorResult(message.id, 'This host does not support plugin options.', 'UNSUPPORTED');
      }
      const result = await effects.setOpenCodePluginOptions(message.payload);
      return result.ok ? okResult(message.id, result.result) : errorResult(message.id, result.message, result.code);
    }
  }
  } catch (error) {
    if (!('id' in message)) return null;
    return errorResult(message.id, error instanceof HostRequestError ? error.message : 'Extension operation failed.', error instanceof HostRequestError ? error.code : 'HOST_REJECTED');
  }
};
