import React from 'react';
import { z } from 'zod';
import { Icon } from '@/components/icon/Icon';
import { namedBranch } from '@/components/session/sidebar/utils';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import { agentLabel } from '@/lib/agentLabel';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { isChatDirectoryForHome } from '@/lib/chatDirectories';
import { useI18n } from '@/lib/i18n';
import { useDirectoryOffline } from '@/lib/locations/liveness';
import { parseMetadata } from '@/lib/metadataParse';
import type { Session } from '@/lib/opencode/model';
import { normalizePath } from '@/lib/pathNormalization';
import { readLastAssistantIdentity, resolveSessionIdentity, type SessionIdentityFallback } from '@/lib/sessionIdentity';
import { leadParentId } from '@/lib/sessionLead';
import { findWorktreeHoldingDirectory } from '@/lib/worktrees/worktreePaths';
import { selectConfigAgentsForDirectory, useConfigStore } from '@/stores/useConfigStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitBranchLabel, useGitStore } from '@/stores/useGitStore';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useChildStoreManager, useParentSession, useSessionSelector } from '@/sync/sync-context';
import { useChatColumnActions } from './chatColumnSession';

type ReadOnlySessionMetaSnapshot = {
  parentID?: string;
  metadata?: Session['metadata'];
  directory: string | null;
  agent?: string;
  model?: Session['model'];
};

const operatorChildSchema = z.object({
  openchamber: z.object({
    kind: z.string().optional().catch(undefined),
    parentID: z.string().optional().catch(undefined),
  }),
});

const readOperatorParentId = (session: Pick<ReadOnlySessionMetaSnapshot, 'parentID' | 'metadata'>): string | undefined => {
  if (session.parentID) return undefined;
  const openchamber = parseMetadata(operatorChildSchema, session.metadata).data?.openchamber;
  const trimmedParent = openchamber?.parentID?.trim();
  if (openchamber?.kind === 'operator-child' && trimmedParent) {
    return trimmedParent;
  }
  return leadParentId({ parentID: session.parentID, metadata: session.metadata ?? {} });
};

const isOperatorChildSession = (session: Pick<ReadOnlySessionMetaSnapshot, 'parentID' | 'metadata'> | null | undefined): boolean => {
  if (!session) return false;
  const openchamber = parseMetadata(operatorChildSchema, session.metadata).data?.openchamber;
  return openchamber?.kind === 'operator-child' || Boolean(readOperatorParentId(session));
};

const useLiveGitBranch = (directory: string | null): string | null => {
  const git = React.useContext(RuntimeAPIContext)?.git ?? null;
  const ensureStatus = useGitStore((state) => state.ensureStatus);
  const runtimeKey = useGitStore((state) => state.runtimeKey);
  const offline = useDirectoryOffline(directory);
  React.useEffect(() => {
    if (!directory || !git || offline) return;
    void runBackgroundNetworkTask(() => ensureStatus(directory, git)).catch(() => undefined);
  }, [directory, ensureStatus, git, offline, runtimeKey]);
  return useGitBranchLabel(directory);
};

const selectMetaSnapshot = (session: Session | undefined): ReadOnlySessionMetaSnapshot | undefined => (
  session
    ? {
      parentID: session.parentID,
      metadata: session.metadata,
      directory: resolveGlobalSessionDirectory(session),
      agent: session.agent,
      model: session.model,
    }
    : undefined
);

const isSameMetaSnapshot = (
  left: ReadOnlySessionMetaSnapshot | undefined,
  right: ReadOnlySessionMetaSnapshot | undefined,
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.parentID === right.parentID
    && left.metadata === right.metadata
    && left.directory === right.directory
    && left.agent === right.agent
    && left.model?.providerID === right.model?.providerID
    && left.model?.id === right.model?.id
    && left.model?.variant === right.model?.variant;
};

const useSessionMetaSnapshot = (
  sessionId: string | null,
  directory: string | undefined,
): ReadOnlySessionMetaSnapshot | null => {
  const listed = useGlobalSessionsStore(
    React.useCallback((state) => (sessionId ? state.entityById.get(sessionId) : undefined), [sessionId]),
  );
  const live = useSessionSelector(sessionId ?? undefined, directory, selectMetaSnapshot, isSameMetaSnapshot);
  return React.useMemo(() => {
    const listedSnap = selectMetaSnapshot(listed);
    if (!live) return listedSnap ?? null;
    if (!listedSnap) return live;
    return {
      parentID: live.parentID ?? listedSnap.parentID,
      metadata: live.metadata ?? listedSnap.metadata,
      directory: live.directory ?? listedSnap.directory,
      agent: live.agent ?? listedSnap.agent,
      model: live.model ?? listedSnap.model,
    };
  }, [listed, live]);
};

const useAssistantIdentityFallback = (
  sessionId: string,
  storeDirectory: string | null,
  enabled: boolean,
): SessionIdentityFallback | null => {
  const childStores = useChildStoreManager();
  const signature = React.useSyncExternalStore(
    React.useCallback((notify: () => void) => {
      if (!enabled || !storeDirectory) return () => undefined;
      return childStores.ensureChild(storeDirectory, { bootstrap: false }).subscribe((state, previous) => {
        if (state.message[sessionId] !== previous.message[sessionId]) notify();
      });
    }, [childStores, enabled, sessionId, storeDirectory]),
    React.useCallback(() => {
      if (!enabled || !storeDirectory) return '';
      const messages = childStores.getChild(storeDirectory)?.getState().message[sessionId];
      const fallback = readLastAssistantIdentity(messages);
      if (!fallback) return '';
      return `${fallback.agent ?? ''}\t${fallback.providerID ?? ''}\t${fallback.modelID ?? ''}\t${fallback.variant ?? ''}`;
    }, [childStores, enabled, sessionId, storeDirectory]),
    () => '',
  );
  return React.useMemo(() => {
    if (!signature) return null;
    const [agent, providerID, modelID, variant] = signature.split('\t');
    return {
      agent: agent || undefined,
      providerID: providerID || undefined,
      modelID: modelID || undefined,
      variant: variant || undefined,
    };
  }, [signature]);
};

const ReadOnlyChildMetaRow: React.FC<{
  sessionId: string;
  session: ReadOnlySessionMetaSnapshot;
  storeDirectory: string | undefined;
  folderInBanner: boolean;
  archivedSpace: boolean;
  hideReturnToParent: boolean;
}> = ({ sessionId, session, storeDirectory, folderInBanner, archivedSpace, hideReturnToParent }) => {
  const { t } = useI18n();
  const { openSession } = useChatColumnActions();
  const providers = useConfigStore((state) => state.providers);
  const homeDirectory = useDirectoryStore((state) => state.homeDirectory);
  const normalizedStoreDir = normalizePath(storeDirectory ?? null);

  const needsFallback = !session.agent || !session.model;
  const fallback = useAssistantIdentityFallback(sessionId, normalizedStoreDir, needsFallback);
  const identity = React.useMemo(
    () => resolveSessionIdentity({ session, providers, fallback, showUncatalogedEffort: true }),
    [fallback, providers, session],
  );

  const sessionDirectory = normalizePath(session.directory ?? normalizedStoreDir);
  const agents = useConfigStore((state) => selectConfigAgentsForDirectory(state, sessionDirectory));
  const agentName = React.useMemo(() => {
    if (!identity.agent) return undefined;
    const match = agents.find((entry) => entry.name === identity.agent);
    return agentLabel(match ?? { name: identity.agent, displayName: '' });
  }, [agents, identity.agent]);
  const identityText = [agentName, [identity.modelName, identity.effort].filter(Boolean).join(' / ')].filter(Boolean).join(' · ');
  const isChatContext = React.useMemo(() => Boolean(
    (sessionDirectory && isChatDirectoryForHome(sessionDirectory, homeDirectory))
    || (normalizedStoreDir && isChatDirectoryForHome(normalizedStoreDir, homeDirectory)),
  ), [homeDirectory, normalizedStoreDir, sessionDirectory]);

  const showBranch = !folderInBanner && !archivedSpace && !isChatContext;
  const worktreeMeta = useSessionUIStore(
    React.useCallback((state) => (showBranch ? state.worktreeMetadata.get(sessionId) ?? null : null), [sessionId, showBranch]),
  );
  const metaBranch = worktreeMeta?.branch?.trim() || null;
  const branchDirectory = showBranch
    ? (normalizePath(worktreeMeta?.path ?? null) ?? sessionDirectory ?? normalizedStoreDir)
    : null;

  const liveBranch = useLiveGitBranch(branchDirectory);
  const catalogWorktreeBranch = useSessionUIStore(
    React.useCallback((state) => {
      if (!branchDirectory || liveBranch || metaBranch) return null;
      for (const worktrees of state.availableWorktreesByProject.values()) {
        const match = findWorktreeHoldingDirectory(worktrees, branchDirectory);
        const branch = match?.branch?.trim();
        if (branch) return branch;
      }
      return null;
    }, [branchDirectory, liveBranch, metaBranch]),
  );
  const branchLabel = showBranch
    ? (liveBranch ? namedBranch(liveBranch) : namedBranch(metaBranch) ?? namedBranch(catalogWorktreeBranch))
    : null;

  const directParentSession = useParentSession(hideReturnToParent ? null : sessionId, storeDirectory);
  const operatorParentId = hideReturnToParent ? undefined : readOperatorParentId(session);
  const operatorParentSession = useGlobalSessionsStore(
    React.useCallback(
      (state) => (operatorParentId ? state.entityById.get(operatorParentId) : undefined),
      [operatorParentId],
    ),
  );
  const parentSession = directParentSession ?? operatorParentSession ?? null;
  const parentTitle = parentSession?.title?.trim() || null;
  const parentLabel = parentTitle || t('chat.container.returnToParent.label');
  const parentAria = parentTitle
    ? t('chat.container.returnToParent.titleNamed', { title: parentTitle })
    : t('chat.container.returnToParent.title');

  const handleOpenParent = React.useCallback(() => {
    if (!parentSession) return;
    openSession(parentSession.id, resolveGlobalSessionDirectory(parentSession));
  }, [openSession, parentSession]);

  const hasIdentity = Boolean(identityText);
  const hasTrailing = Boolean(branchLabel || parentSession);
  if (!hasIdentity && !hasTrailing) return null;

  return (
    <div
      data-readonly-session-meta=""
      className="@container border-b border-edge"
    >
      <div className="flex min-h-8 pointer-coarse:min-h-10 flex-wrap items-center justify-between gap-x-2.5 gap-y-0.5 py-1 ps-3 pe-2 typography-meta text-muted-foreground @md:h-8 pointer-coarse:@md:h-10 @md:flex-nowrap @md:py-0">
        {hasIdentity ? (
          <span
            dir="auto"
            title={identityText}
            className={
              hasTrailing
                ? 'oc-ui-start-align block min-w-0 basis-full truncate @md:basis-auto @md:flex-1'
                : 'oc-ui-start-align block min-w-0 flex-1 truncate'
            }
          >
            {agentName}
            {agentName && identity.modelName ? <span className="opacity-60">{' · '}</span> : null}
            {identity.modelName}
            {identity.modelName && identity.effort ? (
              <>
                <span className="opacity-60">{' / '}</span>
                <span>{identity.effort}</span>
              </>
            ) : null}
          </span>
        ) : null}
        {hasTrailing ? (
          <div className="flex min-w-0 max-w-full basis-full items-center justify-between gap-2 @md:basis-auto @md:justify-end">
            {branchLabel ? (
              <span
                title={branchLabel}
                className="inline-flex min-w-0 max-w-48 items-center gap-1"
              >
                <Icon name="git-branch" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span dir="ltr" className="truncate">{branchLabel}</span>
              </span>
            ) : null}
            {parentSession ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={handleOpenParent}
                    onMouseDown={(event) => event.preventDefault()}
                    aria-label={parentAria}
                    className={`min-w-0 max-w-48 shrink gap-1 px-1.5 font-normal${branchLabel ? '' : ' -ms-1.5 @md:ms-0'}`}
                  >
                    <Icon name="arrow-left" className="size-3.5 shrink-0" aria-hidden="true" />
                    <span dir="auto" className="oc-ui-start-align truncate">{parentLabel}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={6}>{parentAria}</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const ReadOnlySessionMetaRow: React.FC<{
  sessionId: string | null;
  directory: string | undefined;
  folderInBanner: boolean;
  archivedSpace: boolean;
  hideReturnToParent?: boolean;
}> = ({ sessionId, directory, folderInBanner, archivedSpace, hideReturnToParent = false }) => {
  const session = useSessionMetaSnapshot(sessionId, directory);
  const isChild = Boolean(session?.parentID) || isOperatorChildSession(session);
  if (!sessionId || !session || !isChild) return null;
  return (
    <ReadOnlyChildMetaRow
      sessionId={sessionId}
      session={session}
      storeDirectory={directory}
      folderInBanner={folderInBanner}
      archivedSpace={archivedSpace}
      hideReturnToParent={hideReturnToParent}
    />
  );
};
