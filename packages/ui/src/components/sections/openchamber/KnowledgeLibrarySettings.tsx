import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { formatKnowledgeLibraryPreviewMessage } from '@/components/layout/panels/knowledgeLibraryEstimate';
import { ConversationMemorySection } from '@/components/layout/panels/ConversationMemorySection';
import {
  SETTINGS_HELPER_CLASS,
  SETTINGS_OPTION_STACK_CLASS,
  SettingsCheckboxRow,
  SettingsControlGroup,
  SettingsFieldRow,
  SettingsSection,
} from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import {
  canRequestNativeDirectoryAccess,
  isDesktopShell,
  requestDirectoryAccess,
} from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import {
  addKnowledgeLibrary,
  backfillKnowledgeLibraryWiki,
  canOpenKnowledgeLibraryPanel,
  cleanMissingKnowledgeDocuments,
  KnowledgeLibraryError,
  listKnowledgeDocuments,
  listKnowledgeLibraries,
  openKnowledgeLibraryPanel,
  previewKnowledgeLibrary,
  provisionKnowledgeLibrary,
  readKnowledgeLibraryStatus,
  rebuildKnowledgeLibraryIndex,
  reconnectKnowledgeLibrary,
  removeKnowledgeLibrary,
  rescanAllKnowledgeLibraries,
  rescanKnowledgeLibrary,
  retryFailedKnowledgeDocuments,
  setKnowledgeLibraryWatching,
  setKnowledgeLibraryWikiEnabled,
  type KnowledgeLibraryDocument,
  type KnowledgeLibraryLibrary,
  type KnowledgeLibraryPreview,
  type KnowledgeLibraryStatus,
} from '@/lib/knowledgeLibrary';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { normalizePath } from '@/lib/pathNormalization';
import { updateDesktopSettings } from '@/lib/persistence';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

// The backend is a child process: starting, retrying, indexing and first-run
// provisioning take a moment, so status is polled while active work runs.
const STATUS_POLL_MS = 2_000;
const ACTIVE_DOCUMENT_STATES = new Set<KnowledgeLibraryDocument['state']>(['pending', 'queued', 'parsing']);

type StatusView = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; status: KnowledgeLibraryStatus };
type Action =
  | 'retry'
  | 'provision'
  | 'rebuild'
  | 'rescan'
  | 'retryFailed'
  | 'cleanMissing'
  | 'backfill'
  | 'folder'
  | 'settings'
  | 'wiki';

/** Server-owned learning is shared; local backend and folder controls render on desktop. */
export const KnowledgeLibrarySettings: React.FC = () => {
  const { runtime } = useRuntimeAPIs();
  const [runtimeEpoch, setRuntimeEpoch] = React.useState(0);
  React.useEffect(() => subscribeRuntimeEndpointChanged(() => {
    setRuntimeEpoch((epoch) => epoch + 1);
  }), []);
  const directory = useSettingsDirectory();
  const sessionId = useSessionUIStore((state) => state.currentSessionId);
  const sessionDirectory = useSessionUIStore((state) => state.currentSessionDirectory);
  const worktrees = useSessionUIStore((state) => state.availableWorktreesByProject);
  const projects = useProjectsStore((state) => state.projects);
  const selectedProject = resolveProjectForSessionDirectory(projects, worktrees, directory);
  const sessionProject = resolveProjectForSessionDirectory(projects, worktrees, sessionDirectory);
  const sameProject = Boolean(directory && sessionDirectory && (
    normalizePath(directory) === normalizePath(sessionDirectory)
    || selectedProject && selectedProject.id === sessionProject?.id
  ));
  if (runtime.isVSCode) return null;
  const isDesktop = runtime.isDesktop || isDesktopShell();
  const panelDirectory = resolveEffectiveDirectory() ?? sessionDirectory ?? directory;
  return (
    <>
      {isDesktop ? <KnowledgeLibraryBackendSettings key={runtimeEpoch} panelDirectory={panelDirectory} /> : null}
      <ConversationMemorySection
        settings
        directory={directory}
        panelDirectory={panelDirectory}
        sessionId={sameProject ? sessionId : null}
        captureDirectory={sameProject ? sessionDirectory : null}
        divider={isDesktop}
      />
    </>
  );
};

const KnowledgeLibraryBackendSettings: React.FC<{ panelDirectory: string | null }> = ({ panelDirectory }) => {
  const { t, locale } = useI18n();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const storedEnabled = useUIStore((state) => state.knowledgeLibraryEnabled);
  const setEnabled = useUIStore((state) => state.setKnowledgeLibraryEnabled);
  const agentLibraryToolEnabled = useUIStore((state) => state.agentLibraryToolEnabled);
  const setAgentLibraryToolEnabled = useUIStore((state) => state.setAgentLibraryToolEnabled);

  const [view, setView] = React.useState<StatusView>({ kind: 'loading' });
  const [libraries, setLibraries] = React.useState<KnowledgeLibraryLibrary[]>([]);
  const [documents, setDocuments] = React.useState<KnowledgeLibraryDocument[]>([]);
  const [modelKey, setModelKey] = React.useState('');
  const [deepSeekKey, setDeepSeekKey] = React.useState('');
  const [busy, setBusy] = React.useState<Action | null>(null);
  const [failure, setFailure] = React.useState<{ action: Action; code: string } | null>(null);
  const [pendingEnabled, setPendingEnabled] = React.useState<boolean | null>(null);
  const [pendingWikiEnabled, setPendingWikiEnabled] = React.useState<boolean | null>(null);
  const [pendingRemoveId, setPendingRemoveId] = React.useState<string | null>(null);
  const [deleteRemoteOnRemove, setDeleteRemoteOnRemove] = React.useState(true);
  const [pollNonce, setPollNonce] = React.useState(0);
  const enabledIntent = React.useRef(0);
  const wikiIntent = React.useRef(0);
  const folderActionInFlight = React.useRef(false);

  const load = React.useCallback(async (signal?: AbortSignal): Promise<{
    status: KnowledgeLibraryStatus | null;
    hasActiveDocuments: boolean;
  }> => {
    try {
      const nextStatus = await readKnowledgeLibraryStatus(signal);
      if (signal?.aborted) return { status: null, hasActiveDocuments: false };
      setView({ kind: 'ready', status: nextStatus });
      if (!nextStatus.enabled || !nextStatus.supported) {
        setLibraries([]);
        setDocuments([]);
        return { status: nextStatus, hasActiveDocuments: false };
      }
      if (!nextStatus.provisioned || nextStatus.backend.state !== 'running') {
        return { status: nextStatus, hasActiveDocuments: false };
      }
      const [nextLibraries, nextDocuments] = await Promise.allSettled([
        listKnowledgeLibraries(signal),
        listKnowledgeDocuments({ signal }),
      ]);
      if (signal?.aborted) return { status: nextStatus, hasActiveDocuments: false };
      if (nextLibraries.status === 'fulfilled') setLibraries(nextLibraries.value);
      let hasActiveDocuments = false;
      if (nextDocuments.status === 'fulfilled') {
        setDocuments(nextDocuments.value);
        hasActiveDocuments = nextDocuments.value.some((doc) => ACTIVE_DOCUMENT_STATES.has(doc.state));
      }
      return { status: nextStatus, hasActiveDocuments };
    } catch {
      if (!signal?.aborted) setView({ kind: 'error' });
      return { status: null, hasActiveDocuments: false };
    }
  }, []);

  // Poll while the backend is starting or documents are actively indexing.
  React.useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sseTimer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void load(controller.signal).then(({ status, hasActiveDocuments }) => {
        if (controller.signal.aborted || !status) return;
        const activeFromStatus = (status.indexing?.queued ?? 0) + (status.indexing?.parsing ?? 0) > 0;
        if (status.backend.state === 'starting' || hasActiveDocuments || activeFromStatus) {
          clearTimeout(timer);
          timer = setTimeout(poll, STATUS_POLL_MS);
        }
      });
    };
    poll();
    const unsubscribe = subscribeOpenchamberEvents((event) => {
      if (event.type === 'knowledge-library-changed' || event.type === 'event-stream-ready') {
        if (sseTimer !== undefined) return;
        sseTimer = setTimeout(() => {
          sseTimer = undefined;
          poll();
        }, 600);
      }
    });
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(sseTimer);
      unsubscribe();
    };
  }, [pollNonce, load]);

  const run = React.useCallback(async (action: Action, work: () => Promise<void>) => {
    setBusy(action);
    setFailure(null);
    try {
      await work();
      const { status, hasActiveDocuments } = await load();
      if (status?.backend.state === 'starting' || hasActiveDocuments) {
        setPollNonce((n) => n + 1);
      }
    } catch (error) {
      setFailure({ action, code: error instanceof KnowledgeLibraryError ? error.code : 'request_failed' });
    } finally {
      setBusy(null);
    }
  }, [load]);

  const changeEnabled = React.useCallback((next: boolean) => {
    const intent = ++enabledIntent.current;
    setPendingEnabled(next);
    setFailure(null);
    void updateDesktopSettings({ knowledgeLibraryEnabled: next }).then(async (result) => {
      if (enabledIntent.current !== intent) return;
      if (!result.ok) {
        setPendingEnabled(null);
        setFailure({ action: 'settings', code: 'settings_unavailable' });
        return;
      }
      setEnabled(next);
      const { status } = await load();
      if (enabledIntent.current !== intent) return;
      setPendingEnabled(null);
      if (!status || status.backend.state === 'starting' || status.enabled !== next) {
        setPollNonce((n) => n + 1);
      }
    }).catch(() => {
      if (enabledIntent.current !== intent) return;
      setPendingEnabled(null);
      setFailure({ action: 'settings', code: 'settings_unavailable' });
    });
  }, [load, setEnabled]);

  const changeAgentToolEnabled = React.useCallback((next: boolean) => {
    setAgentLibraryToolEnabled(next);
    void updateDesktopSettings({ agentLibraryToolEnabled: next });
  }, [setAgentLibraryToolEnabled]);

  const changeWikiEnabled = React.useCallback((next: boolean) => {
    const intent = ++wikiIntent.current;
    setPendingWikiEnabled(next);
    setFailure(null);
    void setKnowledgeLibraryWikiEnabled(next).then(async () => {
      if (wikiIntent.current !== intent) return;
      await load();
      if (wikiIntent.current === intent) setPendingWikiEnabled(null);
    }).catch((error) => {
      if (wikiIntent.current !== intent) return;
      setPendingWikiEnabled(null);
      setFailure({ action: 'wiki', code: error instanceof KnowledgeLibraryError ? error.code : 'request_failed' });
    });
  }, [load]);

  const confirmPreview = React.useCallback((preview: KnowledgeLibraryPreview) => (
    confirm({
      title: t('knowledgeLibrary.panel.addConfirm.title'),
      message: formatKnowledgeLibraryPreviewMessage(preview, locale, t),
      action: t('knowledgeLibrary.panel.addConfirm.confirm'),
    })
  ), [confirm, locale, t]);

  const addFolder = React.useCallback(async () => {
    if (folderActionInFlight.current) return;
    folderActionInFlight.current = true;
    try {
      const picked = await requestDirectoryAccess('');
      const path = picked.success ? picked.path : undefined;
      if (!path) return;
      let previewId: string | undefined;
      try {
        const preview = await previewKnowledgeLibrary(path);
        previewId = preview.previewId;
        const accepted = await confirmPreview(preview);
        if (!accepted) return;
      } catch (previewError) {
        setFailure({ action: 'folder', code: previewError instanceof KnowledgeLibraryError ? previewError.code : 'request_failed' });
        return;
      }
      await run('folder', async () => {
        await addKnowledgeLibrary(path, previewId);
      });
    } finally {
      folderActionInFlight.current = false;
    }
  }, [confirmPreview, run]);

  const rescanFolder = React.useCallback(async (library: KnowledgeLibraryLibrary) => {
    if (folderActionInFlight.current) return;
    folderActionInFlight.current = true;
    try {
      const preview = await previewKnowledgeLibrary(library.root);
      const accepted = preview.previewId
        ? await confirmPreview(preview)
        : await confirm({
            title: t('knowledgeLibrary.panel.rescanConfirm.title'),
            message: t('knowledgeLibrary.panel.rescanConfirm.body'),
            action: t('knowledgeLibrary.panel.rescanConfirm.confirm'),
          });
      if (!accepted) return;
      await run('folder', async () => {
        if (preview.previewId) await addKnowledgeLibrary(library.root, preview.previewId);
        else await rescanKnowledgeLibrary(library.id);
      });
    } catch (error) {
      setFailure({ action: 'folder', code: error instanceof KnowledgeLibraryError ? error.code : 'request_failed' });
    } finally {
      folderActionInFlight.current = false;
    }
  }, [confirm, confirmPreview, run, t]);

  const status = view.kind === 'ready' ? view.status : null;
  const enabled = pendingEnabled ?? status?.enabled ?? storedEnabled;
  const supported = status?.supported !== false;
  const running = status?.backend.state === 'running';
  const provisioned = status?.provisioned === true;
  const keyConnected = status === null ? true : (status.keyConnected ?? status.provisioned);
  const canManageLibraries = Boolean(supported && keyConnected && enabled && running && provisioned);
  const canPickDirectory = canRequestNativeDirectoryAccess();
  const canOpenPanel = canOpenKnowledgeLibraryPanel(panelDirectory) && supported && keyConnected;

  const wikiSupported = status?.wiki?.supported !== false;
  const wikiEnabled = pendingWikiEnabled ?? (status?.wiki?.enabled === true);
  const canToggleWiki = Boolean(
    supported && enabled && running && provisioned && wikiSupported && pendingEnabled === null && pendingWikiEnabled === null && busy === null,
  );
  const wikiDescription = !wikiSupported
    ? t('knowledgeLibrary.wiki.unsupported')
    : wikiEnabled && status?.wiki?.synthesisModelConfigured === false
      ? t('knowledgeLibrary.wiki.noModel')
      : undefined;
  const showKeyForm = Boolean(status?.supported && running && !provisioned && !status?.keyManagedByAccount);

  const byLibrary = React.useMemo(() => {
    const map = new Map<string, KnowledgeLibraryDocument[]>();
    for (const document of documents) {
      const list = map.get(document.libraryId) ?? [];
      list.push(document);
      map.set(document.libraryId, list);
    }
    return map;
  }, [documents]);

  const enabledLibraryIds = React.useMemo(
    () => new Set(libraries.filter((library) => library.enabled !== false).map((library) => library.id)),
    [libraries],
  );

  const readyCount = documents.length > 0
    ? documents.filter((doc) => doc.state === 'ready').length
    : (status?.indexing?.ready ?? 0);
  const activeCount = documents.length > 0
    ? documents.filter((doc) => ACTIVE_DOCUMENT_STATES.has(doc.state)).length
    : ((status?.indexing?.queued ?? 0) + (status?.indexing?.parsing ?? 0));
  const failedCount = documents.length > 0
    ? documents.filter((doc) => doc.state === 'failed').length
    : (status?.indexing?.failed ?? 0);
  const skippedCount = documents.length > 0
    ? documents.filter((doc) => doc.state === 'skipped').length
    : (status?.indexing?.skipped ?? status?.stats?.skipped ?? 0);
  const missingCount = documents.length > 0
    ? documents.filter((doc) => doc.state === 'missing').length
    : (status?.indexing?.missing ?? 0);

  const backfillCandidateCount = React.useMemo(() => {
    if (documents.length > 0) {
      return documents.filter(
        (doc) => enabledLibraryIds.has(doc.libraryId) && (doc.state === 'ready' || doc.state === 'failed'),
      ).length;
    }
    return readyCount + failedCount;
  }, [documents, enabledLibraryIds, failedCount, readyCount]);

  const handleBackfillWiki = React.useCallback(async () => {
    if (backfillCandidateCount <= 0) return;
    const accepted = await confirm({
      title: t('knowledgeLibrary.panel.wiki.backfillConfirm.title'),
      message: t('knowledgeLibrary.panel.wiki.backfillConfirm.body', { count: backfillCandidateCount }),
      action: t('knowledgeLibrary.panel.wiki.backfillConfirm.confirm'),
    });
    if (!accepted) return;
    await run('backfill', async () => {
      await backfillKnowledgeLibraryWiki();
    });
  }, [backfillCandidateCount, confirm, run, t]);

  const handleRescanAll = React.useCallback(async () => {
    const accepted = await confirm({
      title: t('knowledgeLibrary.panel.rescanConfirm.title'),
      message: t('knowledgeLibrary.panel.rescanConfirm.body'),
      action: t('knowledgeLibrary.panel.rescanConfirm.confirm'),
    });
    if (!accepted) return;
    await run('rescan', rescanAllKnowledgeLibraries);
  }, [confirm, run, t]);

  const handleRebuildIndex = React.useCallback(async () => {
    const count = backfillCandidateCount > 0 ? backfillCandidateCount : (status?.stats?.indexable ?? documents.length);
    const accepted = await confirm({
      title: t('knowledgeLibrary.index.confirmTitle'),
      message: t('knowledgeLibrary.index.confirmBody', { count }),
      action: t('knowledgeLibrary.index.confirmAction'),
    });
    if (!accepted) return;
    await run('rebuild', rebuildKnowledgeLibraryIndex);
  }, [backfillCandidateCount, confirm, documents.length, run, status?.stats?.indexable, t]);

  let statusText: string;
  if (view.kind === 'loading') statusText = t('knowledgeLibrary.status.starting');
  else if (view.kind === 'error') statusText = t('knowledgeLibrary.status.error');
  else {
    const { state, port } = view.status.backend;
    statusText =
      !supported || state === 'not-installed' ? t('knowledgeLibrary.status.notInstalled')
      : !enabled ? t('knowledgeLibrary.status.disabled')
      : state === 'starting' ? t('knowledgeLibrary.status.starting')
      : state === 'port-conflict' ? t('knowledgeLibrary.status.portConflict', { port })
      : state === 'unavailable' ? t('knowledgeLibrary.status.unavailable')
      : state !== 'running' ? t('knowledgeLibrary.status.stopped')
      : !provisioned
        ? (!keyConnected && view.status.keyManagedByAccount
          ? t('knowledgeLibrary.status.awaitingAccountKey')
          : t('knowledgeLibrary.status.uninitialized'))
      : activeCount > 0 ? t('knowledgeLibrary.status.indexing', { count: activeCount })
      : t('knowledgeLibrary.status.ready', { ready: readyCount });
  }

  const showSpinner = view.kind === 'loading'
    || status?.backend.state === 'starting'
    || (running && provisioned && activeCount > 0);

  let failureText = '';
  if (failure?.action === 'provision') {
    failureText = failure.code === 'provision_account_failed'
      ? t('knowledgeLibrary.panel.error.generic', { code: failure.code })
      : t('knowledgeLibrary.key.failed', { code: failure.code });
  } else if (failure?.action === 'rebuild') {
    failureText = t('knowledgeLibrary.index.failed', { code: failure.code });
  } else if (failure?.action === 'backfill') {
    failureText = t('knowledgeLibrary.wiki.backfillFailed', { code: failure.code });
  } else if (failure?.action === 'settings') {
    failureText = t('knowledgeLibrary.status.saveFailed', { code: failure.code });
  } else if (failure?.action === 'wiki') {
    failureText = t('knowledgeLibrary.wiki.failed', { code: failure.code });
  } else if (failure?.action === 'folder') {
    failureText = failure.code === 'already_added'
      ? t('knowledgeLibrary.panel.error.alreadyAdded')
      : failure.code === 'path_unreadable' || failure.code === 'http_403'
        ? t('knowledgeLibrary.panel.error.permission')
        : t('knowledgeLibrary.panel.error.generic', { code: failure.code });
  } else if (failure) {
    failureText = t('knowledgeLibrary.status.failed', { code: failure.code });
  }

  const statusError = status?.backend.error || status?.error;
  if (!failureText && statusError) {
    failureText = t('knowledgeLibrary.status.failed', { code: statusError });
  }

  return (
    <>
      <SettingsSection
        title={t('knowledgeLibrary.status.title')}
        divider={false}
        settingsItem="knowledge-library.backend"
        info={status?.backend.logPath ? t('knowledgeLibrary.status.logInfo', { path: status.backend.logPath }) : undefined}
        headerAction={canOpenPanel ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openKnowledgeLibraryPanel(panelDirectory, 'documents')}
          >
            {t('knowledgeLibrary.actions.openPanel')}
          </Button>
        ) : undefined}
      >
        <div className="space-y-4">
          <div className={SETTINGS_OPTION_STACK_CLASS}>
            <SettingsCheckboxRow
              settingsItem="knowledge-library.enabled"
              checked={enabled}
              onChange={changeEnabled}
              disabled={!supported || pendingEnabled !== null}
              label={t('knowledgeLibrary.enabled.label')}
              ariaLabel={t('knowledgeLibrary.enabled.label')}
              info={t('knowledgeLibrary.enabled.info')}
            />
            <SettingsCheckboxRow
              settingsItem="knowledge-library.agent-tool"
              checked={agentLibraryToolEnabled}
              onChange={changeAgentToolEnabled}
              disabled={!supported}
              label={t('knowledgeLibrary.agentTool.label')}
              ariaLabel={t('knowledgeLibrary.agentTool.label')}
              info={t('knowledgeLibrary.agentTool.info')}
            />
          </div>

          <SettingsFieldRow
            label={t('knowledgeLibrary.status.fieldLabel')}
            description={statusText}
          >
            {showSpinner ? <Spinner className="size-3.5 shrink-0" aria-hidden /> : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!supported || !status || !enabled || pendingEnabled !== null || busy !== null}
              onClick={() => void run('retry', reconnectKnowledgeLibrary)}
            >
              {busy === 'retry' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.actions.retry')}
            </Button>
          </SettingsFieldRow>

          {showKeyForm ? (
            <SettingsControlGroup
              settingsItem="knowledge-library.key"
              title={t('knowledgeLibrary.key.title')}
              description={t('knowledgeLibrary.key.description')}
            >
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <Input
                    type="password"
                    value={modelKey}
                    onChange={(event) => setModelKey(event.target.value)}
                    placeholder={t('knowledgeLibrary.key.placeholder')}
                    aria-label={t('knowledgeLibrary.key.label')}
                    className="max-w-[24rem]"
                  />
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null || modelKey.trim().length === 0}
                    onClick={() => void run('provision', async () => {
                      const deepSeek = deepSeekKey.trim();
                      if (deepSeek) {
                        const saved = await updateDesktopSettings({ embeddedKnowledgeDeepSeekApiKey: deepSeek });
                        if (!saved.ok) throw new KnowledgeLibraryError('settings_unavailable');
                      }
                      await provisionKnowledgeLibrary(modelKey.trim());
                      setModelKey('');
                      setDeepSeekKey('');
                    })}
                  >
                    {busy === 'provision' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.actions.activate')}
                  </Button>
                </div>
                <Input
                  type="password"
                  value={deepSeekKey}
                  onChange={(event) => setDeepSeekKey(event.target.value)}
                  placeholder={t('knowledgeLibrary.deepseek.placeholder')}
                  aria-label={t('knowledgeLibrary.deepseek.label')}
                  className="max-w-[24rem]"
                />
                <p className={SETTINGS_HELPER_CLASS}>{t('knowledgeLibrary.deepseek.info')}</p>
              </div>
            </SettingsControlGroup>
          ) : null}

          {failureText ? (
            <p className="typography-meta text-[var(--status-error-text)]" aria-live="polite">{failureText}</p>
          ) : null}
        </div>
      </SettingsSection>

      <SettingsSection
        title={t('knowledgeLibrary.folders.title')}
        info={t('knowledgeLibrary.folders.info')}
        settingsItem="knowledge-library.folders"
        headerAction={(
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canManageLibraries || !canPickDirectory || busy !== null}
            onClick={() => void addFolder()}
          >
            <Icon name="folder-add" className="size-3.5" />
            {t('knowledgeLibrary.folders.add')}
          </Button>
        )}
      >
        {!enabled ? (
          <p className={SETTINGS_HELPER_CLASS}>{t('knowledgeLibrary.folders.disabledHint')}</p>
        ) : !keyConnected && !provisioned ? (
          <p className={SETTINGS_HELPER_CLASS}>{t('knowledgeLibrary.folders.keyRequiredHint')}</p>
        ) : libraries.length === 0 ? (
          <p className={SETTINGS_HELPER_CLASS}>{t('knowledgeLibrary.folders.empty')}</p>
        ) : (
          <div className="max-w-[44rem] oc-tile divide-y divide-[var(--interactive-border)] rounded-xl">
            {libraries.map((library) => {
              const libraryDocs = byLibrary.get(library.id) ?? [];
              const folderReady = libraryDocs.filter((doc) => doc.state === 'ready').length;
              const folderFailed = libraryDocs.filter((doc) => doc.state === 'failed').length;
              const watching = library.enabled !== false;
              const watchLabel = t(watching ? 'knowledgeLibrary.folders.watching' : 'knowledgeLibrary.folders.paused');
              const rowMeta = folderFailed > 0
                ? t('knowledgeLibrary.folders.rowMetaWithFailed', {
                    ready: folderReady,
                    total: libraryDocs.length,
                    failed: folderFailed,
                    watchState: watchLabel,
                  })
                : t('knowledgeLibrary.folders.rowMeta', {
                    ready: folderReady,
                    total: libraryDocs.length,
                    watchState: watchLabel,
                  });
              const confirmingRemove = pendingRemoveId === library.id;

              return (
                <div key={library.id} className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-2">
                        <Icon name="folder" className="size-4 shrink-0 text-muted-foreground" />
                        <span className="truncate typography-ui-label font-medium text-foreground">{library.name}</span>
                        <span className="shrink-0 typography-meta text-muted-foreground">{rowMeta}</span>
                      </div>
                      <p className="truncate ps-6 typography-meta text-muted-foreground" title={library.root}>
                        {library.root}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t(watching ? 'knowledgeLibrary.panel.actions.pause' : 'knowledgeLibrary.panel.actions.resume')}
                        title={t(watching ? 'knowledgeLibrary.panel.actions.pause' : 'knowledgeLibrary.panel.actions.resume')}
                        disabled={!canManageLibraries || busy !== null}
                        onClick={() => void run('folder', () => setKnowledgeLibraryWatching(library.id, !watching))}
                      >
                        <Icon name={watching ? 'pause' : 'play'} className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('knowledgeLibrary.panel.actions.rescan')}
                        title={t('knowledgeLibrary.panel.actions.rescan')}
                        disabled={!canManageLibraries || !watching || busy !== null}
                        onClick={() => void rescanFolder(library)}
                      >
                        <Icon name="refresh" className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('knowledgeLibrary.panel.actions.remove')}
                        title={t('knowledgeLibrary.panel.actions.remove')}
                        disabled={!canManageLibraries || busy !== null}
                        onClick={() => {
                          setDeleteRemoteOnRemove(true);
                          setPendingRemoveId(confirmingRemove ? null : library.id);
                        }}
                      >
                        <Icon name="delete-bin" className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  {confirmingRemove ? (
                    <div className="mt-3 space-y-2.5 ps-6">
                      <p className={SETTINGS_HELPER_CLASS}>
                        {t('knowledgeLibrary.folders.removeConfirm', { name: library.name })}
                      </p>
                      <SettingsCheckboxRow
                        checked={deleteRemoteOnRemove}
                        onChange={setDeleteRemoteOnRemove}
                        disabled={busy !== null}
                        label={t('knowledgeLibrary.folders.removeDeleteIndex')}
                        ariaLabel={t('knowledgeLibrary.folders.removeDeleteIndex')}
                      />
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={busy !== null}
                          onClick={() => void run('folder', async () => {
                            await removeKnowledgeLibrary(library.id, { deleteRemote: deleteRemoteOnRemove });
                            setPendingRemoveId(null);
                          })}
                        >
                          {t('knowledgeLibrary.panel.actions.remove')}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={busy !== null}
                          onClick={() => setPendingRemoveId(null)}
                        >
                          {t('knowledgeLibrary.panel.remove.cancel')}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <SettingsSection title={t('knowledgeLibrary.wiki.sectionTitle')}>
        <div className="space-y-4">
          <SettingsCheckboxRow
            settingsItem="knowledge-library.wiki"
            checked={wikiEnabled}
            onChange={changeWikiEnabled}
            disabled={!canToggleWiki}
            label={t('knowledgeLibrary.wiki.label')}
            description={wikiDescription}
            ariaLabel={t('knowledgeLibrary.wiki.label')}
            info={t('knowledgeLibrary.wiki.info')}
          />

          <SettingsFieldRow
            settingsItem="knowledge-library.wiki-backfill"
            label={t('knowledgeLibrary.wiki.backfillLabel')}
            info={t('knowledgeLibrary.wiki.backfillInfo')}
            description={backfillCandidateCount > 0
              ? t('knowledgeLibrary.wiki.backfillDescriptionReady', { count: backfillCandidateCount })
              : t('knowledgeLibrary.wiki.backfillDescriptionEmpty')}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canManageLibraries || !wikiSupported || !wikiEnabled || backfillCandidateCount === 0 || busy !== null}
              onClick={() => void handleBackfillWiki()}
            >
              {busy === 'backfill' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.wiki.backfillAction')}
            </Button>
          </SettingsFieldRow>
        </div>
      </SettingsSection>

      <SettingsSection
        title={t('knowledgeLibrary.maintenance.title')}
        settingsItem="knowledge-library.maintenance"
      >
        <div>
          <SettingsFieldRow
            label={t('knowledgeLibrary.maintenance.summaryLabel')}
            info={t('knowledgeLibrary.maintenance.rescanAllInfo')}
            description={t('knowledgeLibrary.maintenance.summary', {
              ready: readyCount,
              active: activeCount,
              failed: failedCount,
              skipped: skippedCount,
              missing: missingCount,
            })}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canManageLibraries || libraries.length === 0 || busy !== null}
              onClick={() => void handleRescanAll()}
            >
              {busy === 'rescan' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.maintenance.rescanAll')}
            </Button>
          </SettingsFieldRow>

          <SettingsFieldRow
            label={t('knowledgeLibrary.maintenance.exceptionsLabel')}
            description={failedCount === 0 && missingCount === 0
              ? t('knowledgeLibrary.maintenance.exceptionsNone')
              : undefined}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canManageLibraries || failedCount === 0 || busy !== null}
              onClick={() => void run('retryFailed', async () => { await retryFailedKnowledgeDocuments(); })}
            >
              {t('knowledgeLibrary.panel.actions.retryFailed', { count: failedCount })}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canManageLibraries || missingCount === 0 || busy !== null}
              onClick={() => void run('cleanMissing', async () => { await cleanMissingKnowledgeDocuments(); })}
            >
              {t('knowledgeLibrary.panel.actions.cleanMissing', { count: missingCount })}
            </Button>
          </SettingsFieldRow>

          <SettingsFieldRow
            settingsItem="knowledge-library.rebuild"
            label={t('knowledgeLibrary.index.title')}
            description={t('knowledgeLibrary.index.description')}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!enabled || !provisioned || !running || pendingEnabled !== null || busy !== null}
              onClick={() => void handleRebuildIndex()}
            >
              {busy === 'rebuild' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.actions.rebuild')}
            </Button>
          </SettingsFieldRow>
        </div>
      </SettingsSection>

      {confirmDialog}
    </>
  );
};
