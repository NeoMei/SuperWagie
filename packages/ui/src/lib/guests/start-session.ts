import { toast } from 'sonner';
import type {
  AttachIssueRequest,
  GuestSessionMetadata,
  HostRequestErrorCode,
  JsonValue,
  PromptRequest,
  PromptResult,
  StartSessionRequest,
  StartSessionResult,
  GuestWorktree,
} from '@openchamber/sdk';
import { GUEST_SESSION_METADATA_MAX, HostRequestError, clampPromptRequest, clampStartSessionRequest } from '@openchamber/sdk';

import type { I18nKey, I18nParams } from '@/lib/i18n';
import { CREATION_SKILL_ID, type CreationIntent } from '@/lib/creation';
import { opencodeClient } from '@/lib/opencode/client';
import { isIntegrationDenied } from '@/lib/opencode/projection';
import { generateBranchSlug } from '@/lib/git/branchNameGenerator';
import { buildLinkedGuestIssue, type LinkedGuestIssue } from '@/lib/linkedIssues';
import { captureDefaultSendSelection } from '@/lib/defaultSendSelection';
import { parseModelSelection } from '@/lib/modelIdentifier';
import type { Metadata, ModelRef } from '@/lib/opencode/model';
import { resolveProjectRef } from '@/lib/worktreeSessionCreator';
import { createWorktreeWithDefaults } from '@/lib/worktrees/worktreeCreate';
import { waitForWorktreeBootstrap } from '@/lib/worktrees/worktreeBootstrap';
import { resolveWorktreeStartDirectory } from '@/lib/worktrees/worktreeStartDirectory';
import { getWorktreeSetupWaitEnabled } from '@/lib/openchamberConfig';
import { resolveWorktreeSetupCommands } from '@/lib/sharedTrustConfirmation';
import { guestProject, guestProjectWorktrees, openGuestSession } from './workspace';
import { requestGuestPageLeave, type GuestPageLeaveDecision } from './page-dirty';
import { syncDesktopSettings } from '@/lib/persistence';
import { normalizePath } from '@/lib/pathNormalization';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import type { WorktreeMetadata } from '@/types/worktree';
import { useConfigStore } from '@/stores/useConfigStore';
import type { PermissionMode } from '@/stores/utils/permissionAutoAccept';
import { useUIStore } from '@/stores/useUIStore';
import * as sessionActions from '@/sync/session-actions';
import { useSessionUIStore } from '@/sync/session-ui-store';

type TranslateFn = (key: I18nKey, params?: I18nParams) => string;

type StartGuestSessionPlan =
  | { ok: false; reason: 'no-directory' }
  | {
      ok: true;
      directory: string;
      title: string;
      worktree: boolean;
      branchName: string;
      kind: 'pr' | 'standard';
      linked: LinkedGuestIssue;
      text?: string;
    };

const isDataRow = (value: JsonValue | undefined): value is { [key: string]: JsonValue } => (
  value !== null && value !== undefined && Object.getPrototypeOf(value) === Object.prototype
);

export const guestSessionTitle = (request: StartSessionRequest): string => {
  const xuangene = request.metadata?.openchamber?.xuangene;
  if (isDataRow(xuangene) && xuangene.projectGroup) return request.title.trim();
  return `${request.id} ${request.title}`.trim();
};

export const guestWorktreeBranch = (id: string, kind: 'issue' | 'pull'): string => {
  const slug = id.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
  return `${kind === 'pull' ? 'pr' : 'issue'}-${slug || 'guest'}`;
};

type GuestSendSelection = NonNullable<ReturnType<typeof captureDefaultSendSelection>>;

/** An explicit directory from the guest wins over the project and the open frame. */
export const startDirectory = (
  request: Pick<StartSessionRequest, 'directory'>,
  projectPath: string | null,
  frameDirectory: string | null,
): string | null => {
  const explicit = request.directory?.trim();
  if (explicit) return explicit;
  return projectPath ?? frameDirectory;
};

/**
 * The model, agent and variant both the create call and the first prompt use.
 * The guest's request wins in part; anything it omits stays on the default.
 */
export const resolveSendSelection = (
  fallback: GuestSendSelection | null,
  request: Pick<StartSessionRequest, 'model' | 'agent' | 'variant'>,
): GuestSendSelection | null => {
  const asked = request.model?.trim() ?? '';
  const requested = asked ? parseModelSelection(asked) : null;
  if (asked && !requested) return null;
  const providerID = requested?.providerID ?? fallback?.providerID;
  const modelID = requested?.modelID ?? fallback?.modelID;
  if (!providerID || !modelID) return null;
  return {
    providerID,
    modelID,
    agentName: request.agent?.trim() || fallback?.agentName,
    variant: request.variant?.trim() || requested?.variant || (requested ? undefined : fallback?.variant),
  };
};

type GuestModelVerdict = 'passed' | 'rolled-back' | 'alias-or-third';

/**
 * A model counts as not applied only when the guest asked for one, a default
 * exists, and the session came back on that default instead. An alias or a
 * third value still runs a model the guest named, so it passes; `variant` is
 * not compared.
 */
export const modelVerdict = (
  requested: { providerID: string; modelID: string } | null,
  fallback: { providerID: string; modelID: string } | null,
  readback: ModelRef | null,
): GuestModelVerdict => {
  if (!requested || !fallback || !readback) return 'passed';
  const actual = `${readback.providerID}/${readback.id}`;
  if (actual === `${requested.providerID}/${requested.modelID}`) return 'passed';
  if (actual === `${fallback.providerID}/${fallback.modelID}`) return 'rolled-back';
  return 'alias-or-third';
};

/**
 * Only `openchamber.xuangene.*` reaches the created session. Anything else is
 * dropped and logged: letting a guest write `openchamber.work` would let it
 * bypass the host's own work-state rules.
 */
export const taskMetadata = (metadata: GuestSessionMetadata | undefined): Metadata | undefined => {
  const openchamber = metadata?.openchamber;
  if (!openchamber) return undefined;
  for (const key of Object.keys(openchamber)) {
    if (key !== 'xuangene') console.warn('[guests] start-session metadata dropped', { key });
  }
  const xuangene = openchamber.xuangene;
  if (!isDataRow(xuangene)) return undefined;
  const kept = { openchamber: { xuangene } };
  if (JSON.stringify(kept).length > GUEST_SESSION_METADATA_MAX) {
    console.warn('[guests] start-session metadata dropped: over the size limit');
    return undefined;
  }
  return kept;
};

/**
 * A task dispatched from the Xuangene panel runs while the user is elsewhere, so
 * its session starts on "accept everything" instead of waiting on a prompt
 * nobody is watching. Every other guest keeps the server's default.
 *
 * The host rewrites the panel's providerId to the installed guest id, so the
 * bare `xuangene` never arrives here; matching it would hand any extension that
 * registers that id the widest permission by default.
 */
export const guestSessionPermissionMode = (providerId: string): PermissionMode | null =>
  providerId === 'openchamber-builtin-xuangene' ? 'auto' : null;

export const planStartGuestSession = (
  request: StartSessionRequest,
  directory: string | null,
  now: number,
): StartGuestSessionPlan => {
  const folder = directory?.trim() ?? '';
  if (!folder) {
    return { ok: false, reason: 'no-directory' };
  }
  const clamped = clampStartSessionRequest(request);
  const kind = clamped.kind === 'pull' ? 'pull' : 'issue';
  const next: Extract<StartGuestSessionPlan, { ok: true }> = {
    ok: true,
    directory: folder,
    title: guestSessionTitle(clamped),
    worktree: Boolean(clamped.worktree),
    branchName: guestWorktreeBranch(clamped.id, kind),
    kind: kind === 'pull' ? 'pr' : 'standard',
    linked: buildLinkedGuestIssue({
      providerId: clamped.providerId,
      identifier: clamped.id,
      title: clamped.title,
      url: clamped.url,
      thread: kind,
      author: clamped.author,
      head: clamped.branches?.head,
      base: clamped.branches?.base,
      data: clamped.data,
      linkedAt: now,
    }),
  };
  if (clamped.text) {
    next.text = clamped.text;
  }
  return next;
};

type CreatedSession = {
  id: string;
  directory: string;
};

export type StartGuestSessionDeps = {
  createSession: (title: string, directory: string) => Promise<CreatedSession | null>;
  createWorktree: (
    directory: string,
    branch: string,
    kind: 'pr' | 'standard',
  ) => Promise<CreatedSession | null>;
  initializeSession: (sessionId: string) => void;
  setLinkedIssue: (sessionId: string, directory: string, issue: LinkedGuestIssue) => Promise<void>;
  sendFirstMessage: (sessionId: string, directory: string, text: string) => Promise<'sent' | 'no-model' | 'failed'>;
  closeSurfaces: () => void;
};

type StartGuestSessionRun =
  | { ok: true; sessionId: string; sent: 'sent' | 'no-model' | 'skipped' | 'failed' }
  | { ok: false; reason: 'create-failed' | 'worktree-failed' };

export const runStartGuestSession = async (
  plan: Extract<StartGuestSessionPlan, { ok: true }>,
  deps: StartGuestSessionDeps,
): Promise<StartGuestSessionRun> => {
  const created = plan.worktree
    ? await deps.createWorktree(plan.directory, plan.branchName, plan.kind)
    : await deps.createSession(plan.title, plan.directory);
  if (!created) {
    return { ok: false, reason: plan.worktree ? 'worktree-failed' : 'create-failed' };
  }
  deps.initializeSession(created.id);
  deps.closeSurfaces();
  await deps.setLinkedIssue(created.id, created.directory, plan.linked);
  if (!plan.text) {
    return { ok: true, sessionId: created.id, sent: 'skipped' };
  }
  const sent = await deps.sendFirstMessage(created.id, created.directory, plan.text);
  return { ok: true, sessionId: created.id, sent };
};

const sendGuestFirstMessage = async (
  sessionId: string,
  directory: string,
  text: string,
  selection = captureDefaultSendSelection(),
  additionalParts?: Array<{ text: string; synthetic: true }>,
): Promise<'sent' | 'no-model' | 'failed'> => {
  if (!selection) return 'no-model';
  try {
    await useSessionUIStore.getState().sendMessage(
      text,
      selection.providerID,
      selection.modelID,
      selection.agentName,
      undefined,
      undefined,
      additionalParts?.length ? additionalParts : undefined,
      selection.variant,
      undefined,
      { sessionId, directory },
    );
    return 'sent';
  } catch {
    return 'failed';
  }
};

type GuestActionFailure = {
  ok: false;
  code: HostRequestErrorCode;
  message: string;
};

type LinkGuestPlan =
  | { ok: false; code: HostRequestErrorCode; message: string; toastKey: I18nKey }
  | { ok: true; sessionId: string; directory: string; linked: LinkedGuestIssue };

export const planLinkGuestSession = (
  request: AttachIssueRequest,
  sessionId: string | null,
  directory: string | null,
  now: number,
): LinkGuestPlan => {
  const folder = directory?.trim() ?? '';
  if (!folder) {
    return {
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Open a project first.',
      toastKey: 'contextPanel.plugin.startSession.noProject',
    };
  }
  const id = sessionId?.trim() ?? '';
  if (!id) {
    return {
      ok: false,
      code: 'NO_SESSION',
      message: 'No open session.',
      toastKey: 'contextPanel.plugin.sessionLink.noSession',
    };
  }
  const plan = planStartGuestSession(request, folder, now);
  if (!plan.ok) {
    return {
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Open a project first.',
      toastKey: 'contextPanel.plugin.startSession.noProject',
    };
  }
  return { ok: true, sessionId: id, directory: folder, linked: plan.linked };
};

export const linkGuestSession = async (args: {
  request: AttachIssueRequest;
  sessionId: string | null;
  directory: string | null;
  t: TranslateFn;
}): Promise<{ ok: true } | GuestActionFailure> => {
  const plan = planLinkGuestSession(args.request, args.sessionId, args.directory, Date.now());
  if (!plan.ok) {
    toast.error(args.t(plan.toastKey));
    return { ok: false, code: plan.code, message: plan.message };
  }
  try {
    await sessionActions.setLinkedIssue(plan.sessionId, plan.directory, plan.linked, true);
    toast.success(args.t('contextPanel.plugin.sessionLink.linked'));
    return { ok: true };
  } catch {
    toast.error(args.t('contextPanel.plugin.sessionLink.failed'));
    return { ok: false, code: 'HOST_REJECTED', message: 'Could not link that item.' };
  }
};

type PromptGuestPlan =
  | { ok: false; code: HostRequestErrorCode; message: string; toastKey: I18nKey }
  | { ok: true; action: 'compose'; text: string }
  | { ok: true; action: 'send'; text: string; sessionId: string; directory: string };

export const planPromptGuestSession = (args: {
  request: PromptRequest;
  sessionId: string | null;
  directory: string | null;
  busy: boolean;
}): PromptGuestPlan => {
  const clamped = clampPromptRequest(args.request);
  const sessionId = args.sessionId?.trim() ?? '';
  if (!sessionId) {
    return {
      ok: false,
      code: 'NO_SESSION',
      message: 'No open session.',
      toastKey: 'contextPanel.plugin.prompt.noSession',
    };
  }
  if (!clamped.send) {
    return { ok: true, action: 'compose', text: clamped.text };
  }
  if (args.busy) {
    return {
      ok: false,
      code: 'SESSION_BUSY',
      message: 'Session is busy.',
      toastKey: 'contextPanel.plugin.prompt.busy',
    };
  }
  const folder = args.directory?.trim() ?? '';
  if (!folder) {
    return {
      ok: false,
      code: 'HOST_REJECTED',
      message: 'Open a project first.',
      toastKey: 'contextPanel.plugin.startSession.noProject',
    };
  }
  return { ok: true, action: 'send', text: clamped.text, sessionId, directory: folder };
};

export const promptGuestSession = async (args: {
  request: PromptRequest;
  sessionId: string | null;
  directory: string | null;
  busy: boolean;
  compose: (text: string, mode: 'replace' | 'append') => void;
  t: TranslateFn;
}): Promise<{ ok: true; result: PromptResult } | GuestActionFailure> => {
  const plan = planPromptGuestSession(args);
  if (!plan.ok) {
    toast.error(args.t(plan.toastKey));
    return { ok: false, code: plan.code, message: plan.message };
  }
  if (plan.action === 'compose') {
    args.compose(plan.text, 'replace');
    return { ok: true, result: { sent: 'skipped' } };
  }
  const sent = await sendGuestFirstMessage(plan.sessionId, plan.directory, plan.text);
  if (sent === 'no-model') {
    toast.error(args.t('contextPanel.plugin.prompt.noModel'));
  } else if (sent === 'failed') {
    toast.error(args.t('contextPanel.plugin.prompt.sendFailed'));
  }
  return { ok: true, result: { sent } };
};

// The server registers a project before this client's store hears about it, so a
// just-created project is briefly unknown here. One settings sync refreshes the
// registry; a project still missing after that is really missing.
const resolveGuestProject = async (projectId: string): Promise<ReturnType<typeof guestProject>> => {
  try {
    return guestProject(projectId);
  } catch (error) {
    if (!(error instanceof HostRequestError) || (error.code !== 'NOT_FOUND' && error.code !== 'HOST_UNAVAILABLE')) throw error;
    await syncDesktopSettings();
    return guestProject(projectId);
  }
};

export const startGuestSession = async (args: {
  request: StartSessionRequest;
  /** Set by the host for its own creation entries, never from the SDK request. */
  creationIntent?: CreationIntent;
  /** Host-side synthetic instructions sent ahead of the first prompt and hidden from the user bubble. */
  syntheticParts?: Array<{ text: string; synthetic: true }>;
  directory: string | null;
  t: TranslateFn;
  assertAuthorized: () => void;
}): Promise<StartSessionResult | null> => {
  args.assertAuthorized();
  const project = args.request.projectId ? await resolveGuestProject(args.request.projectId) : args.directory ? resolveProjectRef(args.directory) : null;
  const target = args.request.worktree;
  let directory = startDirectory(
    args.request,
    args.request.projectId ? project?.path ?? null : null,
    args.directory,
  );
  let metadata: WorktreeMetadata | undefined;
  if (target && target !== true && target.kind === 'existing') {
    if (!project) throw new HostRequestError('NO_DIRECTORY', 'Project is not registered.');
    metadata = guestProjectWorktrees(project.path).find((entry) => normalizePath(entry.path) === normalizePath(target.directory));
    if (!metadata) throw new HostRequestError('NOT_FOUND', 'Worktree does not belong to this project or has not loaded yet.');
    if (metadata.worktreeStatus === 'missing' || metadata.worktreeStatus === 'invalid' || metadata.worktreeStatus === 'not-a-repo') throw new HostRequestError('HOST_REJECTED', 'Worktree is unavailable.');
    directory = metadata.path;
  }
  const createNew = target === true || Boolean(target && target.kind === 'new');
  const plan = planStartGuestSession({ ...args.request, worktree: createNew }, directory, Date.now());
  if (!plan.ok) {
    toast.error(args.t('contextPanel.plugin.startSession.noProject'));
    return null;
  }

  const navigation = args.request.navigation ?? 'preserve';
  const creationSkill = args.creationIntent ? CREATION_SKILL_ID[args.creationIntent] : null;
  const fallbackSelection = captureDefaultSendSelection();
  const requestedModel = args.request.model ? parseModelSelection(args.request.model) : null;
  const sendSelection = resolveSendSelection(fallbackSelection, args.request);
  if (args.request.model && !requestedModel) {
    console.warn('[guests] start-session model not parseable', { model: args.request.model });
    return { sessionId: null, sent: 'skipped', directory: plan.directory, failure: 'model-not-applied' };
  }
  let cancelled = false;
  const unsubscribe = subscribeRuntimeEndpointChanged(() => { cancelled = true; });
  const assertCurrent = () => {
    if (cancelled) throw new HostRequestError('DISCONNECTED', 'The connected server changed.');
    args.assertAuthorized();
  };
  let leaveDecision: GuestPageLeaveDecision = { allowed: true, run: (fn) => fn() };
  if (navigation === 'open') {
    try {
      leaveDecision = await requestGuestPageLeave();
      assertCurrent();
    } catch (error) {
      unsubscribe();
      throw error;
    }
    if (!leaveDecision.allowed) {
      unsubscribe();
      throw new HostRequestError('HOST_REJECTED', 'The user chose to stay on the current page with unsaved changes.');
    }
  }
  const requireCreationSkillEnabled = async (skillId: string, directory: string): Promise<void> => {
    const policies = await opencodeClient.getIntegrationPolicies(directory).catch(() => null);
    assertCurrent();
    if (!policies) throw new HostRequestError('HOST_UNAVAILABLE', args.t('creation.start.skillUnavailable', { skill: skillId }));
    if (isIntegrationDenied(policies, `skill:${skillId}`)) {
      throw new HostRequestError('NOT_GRANTED', args.t('creation.start.skillDisabled', { skill: skillId }));
    }
  };
  type StartSessionFailure = 'bootstrap-failed' | 'session-create-failed' | 'model-not-applied';
  let failure: StartSessionFailure = 'session-create-failed';
  // TS narrows a captured `let` to its initializer because the assignments live
  // in nested closures; reading through a call uses the declared union instead.
  const failureCause = (): StartSessionFailure => failure;
  let linked = true;
  let createdDirectory = directory ?? '';
  const worktreeResult = (): GuestWorktree | undefined => {
    if (!metadata) return undefined;
    const latest = project ? guestProjectWorktrees(project.path).find((entry) => entry.path === metadata?.path) ?? metadata : metadata;
    return { directory: latest.path, name: latest.name ?? latest.label, branch: latest.branch,
      status: latest.worktreeStatus === 'not-a-repo' ? 'invalid' : latest.worktreeStatus ?? 'ready' };
  };
  const createTargetSession = async (title: string, requestedDirectory: string): Promise<CreatedSession | null> => {
    let directory = requestedDirectory;
    if (metadata && project) {
      failure = 'bootstrap-failed';
      const wait = await getWorktreeSetupWaitEnabled(project);
      assertCurrent();
      if (wait) await waitForWorktreeBootstrap(metadata.path);
      // Rejects only when the checkout failed to populate: that is `bootstrap-failed`,
      // and the SDK contract keeps the worktree for the guest to decide on (packages/sdk/API.md).
      directory = await resolveWorktreeStartDirectory(project, metadata.path);
    }
    assertCurrent();
    if (creationSkill) await requireCreationSkillEnabled(creationSkill, directory);
    failure = 'session-create-failed';
    // v2 creates the session on a selection, so the first prompt runs on the
    // model the extension asked for without a switch message in the transcript.
    const session = await sessionActions.createSession(
      title,
      directory,
      taskMetadata(args.request.metadata),
      undefined,
      sendSelection
        ? {
            model: { providerID: sendSelection.providerID, id: sendSelection.modelID, variant: sendSelection.variant },
            agent: sendSelection.agentName,
          }
        : undefined,
      creationSkill ? 'preserve' : navigation,
    );
    assertCurrent();
    if (!session) return null;
    const verdict = modelVerdict(requestedModel, fallbackSelection, session.model ?? null);
    console.info('[guests] start-session model', {
      session: session.id,
      requested: args.request.model ?? null,
      fallback: fallbackSelection ? `${fallbackSelection.providerID}/${fallbackSelection.modelID}` : null,
      readback: session.model ? `${session.model.providerID}/${session.model.id}` : null,
      verdict,
    });
    if (verdict === 'rolled-back') {
      failure = 'model-not-applied';
      return null;
    }
    // Before the first prompt: a handoff sends the task text right after this
    // returns, and a permission request that arrives before the policy write
    // would wait for the user.
    const permissionMode = guestSessionPermissionMode(args.request.providerId);
    if (permissionMode) {
      const { usePermissionStore } = await import('@/stores/permissionStore');
      await usePermissionStore.getState()
        .setSessionMode(session.id, permissionMode)
        .catch((error) => console.warn('Failed to apply the dispatched-task permission mode:', error));
    }
    createdDirectory = session.directory ?? directory;
    if (creationSkill) {
      if (createdDirectory !== directory) await requireCreationSkillEnabled(creationSkill, createdDirectory);
      assertCurrent();
      try {
        await opencodeClient.activateSessionSkill(session.id, creationSkill, createdDirectory);
      } catch {
        assertCurrent();
        throw new HostRequestError('NOT_FOUND', args.t('creation.start.skillUnavailable', { skill: creationSkill }));
      }
      assertCurrent();
    }
    if (metadata) {
      const latest = project ? guestProjectWorktrees(project.path).find((entry) => entry.path === metadata?.path) : undefined;
      metadata = { ...metadata, worktreeStatus: latest?.worktreeStatus ?? metadata.worktreeStatus };
      useSessionUIStore.getState().setWorktreeMetadata(session.id, metadata, createdDirectory);
    }
    return { id: session.id, directory: createdDirectory };
  };
  try {
    const result = await runStartGuestSession(plan, {
      createSession: createTargetSession,
      createWorktree: async (_directory, branch, kind) => {
        if (!project) throw new HostRequestError('NO_DIRECTORY', 'Project is not registered.');
        const custom = target && target !== true && target.kind === 'new' ? target : undefined;
        const name = custom?.name ?? `${branch}-${generateBranchSlug()}`;
        const setupCommands = await resolveWorktreeSetupCommands(project);
        assertCurrent();
        metadata = await createWorktreeWithDefaults(project, {
          preferredName: name, mode: 'new', branchName: name, worktreeName: name,
          startRef: custom?.baseBranch, setupCommands, returnAfterDirectoryCreated: true,
        });
        assertCurrent();
        metadata = { ...metadata, kind, createdFromBranch: custom?.baseBranch };
        return createTargetSession(plan.title, metadata.path);
      },
      initializeSession: (sessionId) => {
        useSessionUIStore.getState().initializeNewOpenChamberSession(sessionId, useConfigStore.getState().agents);
      },
      setLinkedIssue: async (sessionId, directory, issue) => {
        assertCurrent();
        await sessionActions.setLinkedIssue(sessionId, directory, issue, true).catch(() => { linked = false; });
        assertCurrent();
      },
      sendFirstMessage: (sessionId, directory, text) => {
        assertCurrent();
        return sendGuestFirstMessage(sessionId, directory, text, sendSelection, args.syntheticParts);
      },
      closeSurfaces: () => {
        if (navigation === 'open' && !creationSkill) {
          leaveDecision.run(() => {
            useUIStore.getState().closeMainSurfaces();
          });
        }
      },
    });

    assertCurrent();
    if (!result.ok) {
      const worktree = worktreeResult();
      if (worktree) return { sessionId: null, sent: 'skipped', directory: worktree.directory, worktree, failure };
      // The guest panel owns this copy; a generic toast here would hide which
      // model was asked for and which one the session came back on.
      if (failureCause() === 'model-not-applied') return { sessionId: null, sent: 'skipped', directory: createdDirectory, failure };
      toast.error(args.t('contextPanel.plugin.startSession.failed'));
      return null;
    }
    if (creationSkill && navigation === 'open') void openGuestSession(result.sessionId, leaveDecision).catch(() => {});
    if (result.sent === 'no-model') toast.error(args.t('contextPanel.plugin.startSession.noModel'));
    else if (result.sent === 'failed') toast.error(args.t('contextPanel.plugin.startSession.sendFailed'));
    else toast.success(args.t('contextPanel.plugin.startSession.created'));
    return { sessionId: result.sessionId, sent: result.sent, directory: createdDirectory, worktree: worktreeResult(), linked };
  } catch (error) {
    assertCurrent();
    const worktree = worktreeResult();
    if (worktree) return { sessionId: null, sent: 'skipped', directory: worktree.directory, worktree, failure };
    throw error;
  } finally {
    unsubscribe();
  }
};
