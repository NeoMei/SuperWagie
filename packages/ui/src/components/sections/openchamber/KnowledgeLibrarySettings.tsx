import React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  SETTINGS_HELPER_CLASS,
  SettingsCheckboxRow,
  SettingsControlGroup,
  SettingsFieldRow,
  SettingsSection,
} from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { normalizePath } from '@/lib/pathNormalization';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { ConversationMemorySection } from '@/components/layout/panels/ConversationMemorySection';
import {
  KnowledgeLibraryError,
  provisionKnowledgeLibrary,
  readKnowledgeLibraryStatus,
  rebuildKnowledgeLibraryIndex,
  reconnectKnowledgeLibrary,
  setKnowledgeLibraryWikiEnabled,
  type KnowledgeLibraryStatus,
} from '@/lib/knowledgeLibrary';
import { updateDesktopSettings } from '@/lib/persistence';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useUIStore } from '@/stores/useUIStore';

// The backend is a child process: starting, retrying and first-run
// provisioning all take a moment, so the status is read again until it settles.
const STATUS_POLL_MS = 2_000;

type StatusView = { kind: 'loading' } | { kind: 'error' } | { kind: 'ready'; status: KnowledgeLibraryStatus };
type Action = 'retry' | 'provision' | 'rebuild' | 'settings' | 'wiki';

/** Server-owned learning is shared; backend installation controls remain on desktop. */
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
  return <>
    {runtime.isDesktop ? <KnowledgeLibraryBackendSettings key={runtimeEpoch} /> : null}
    <ConversationMemorySection settings directory={directory} sessionId={sameProject ? sessionId : null}
      captureDirectory={sameProject ? sessionDirectory : null} divider={runtime.isDesktop} />
  </>;
};

const KnowledgeLibraryBackendSettings: React.FC = () => {
  const { t } = useI18n();
  const storedEnabled = useUIStore((state) => state.knowledgeLibraryEnabled);
  const setEnabled = useUIStore((state) => state.setKnowledgeLibraryEnabled);

  const [view, setView] = React.useState<StatusView>({ kind: 'loading' });
  const [modelKey, setModelKey] = React.useState('');
  const [deepSeekKey, setDeepSeekKey] = React.useState('');
  const [busy, setBusy] = React.useState<Action | null>(null);
  const [failure, setFailure] = React.useState<{ action: Action; code: string } | null>(null);
  const [pendingEnabled, setPendingEnabled] = React.useState<boolean | null>(null);
  const [pendingWikiEnabled, setPendingWikiEnabled] = React.useState<boolean | null>(null);
  const [pollNonce, setPollNonce] = React.useState(0);
  const enabledIntent = React.useRef(0);
  const wikiIntent = React.useRef(0);

  const load = React.useCallback((signal?: AbortSignal) => (
    readKnowledgeLibraryStatus(signal).then(
      (status) => { if (!signal?.aborted) setView({ kind: 'ready', status }); return status; },
      () => { if (!signal?.aborted) setView({ kind: 'error' }); return null; },
    )
  ), []);

  // Read until the backend settles. A stopped backend stays stopped until the
  // switch or a retry changes it, so polling ends there.
  React.useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sseTimer: ReturnType<typeof setTimeout> | undefined;
    const poll = () => {
      void load(controller.signal).then((status) => {
        if (controller.signal.aborted || !status) return;
        if (status.backend.state === 'starting') {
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
      const status = await load();
      if (status?.backend.state === 'starting') setPollNonce((n) => n + 1);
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
      const status = await load();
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

  const status = view.kind === 'ready' ? view.status : null;
  const enabled = pendingEnabled ?? status?.enabled ?? storedEnabled;
  const supported = status?.supported !== false;
  const running = status?.backend.state === 'running';
  const provisioned = status?.provisioned === true;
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

  let statusText: string;
  if (view.kind === 'loading') statusText = t('knowledgeLibrary.status.starting');
  else if (view.kind === 'error') statusText = t('knowledgeLibrary.status.error');
  else {
    const { state, port } = view.status.backend;
    statusText =
      state === 'running' ? t('knowledgeLibrary.status.running', { port })
      : state === 'starting' ? t('knowledgeLibrary.status.starting')
      : state === 'not-installed' ? t('knowledgeLibrary.status.notInstalled')
      : state === 'port-conflict' ? t('knowledgeLibrary.status.portConflict', { port })
      : state === 'unavailable' ? t('knowledgeLibrary.status.unavailable')
      : !enabled ? t('knowledgeLibrary.status.disabled')
      : t('knowledgeLibrary.status.stopped');
  }

  let failureText = '';
  if (failure?.action === 'provision') {
    failureText = failure.code === 'provision_account_failed'
      ? t('knowledgeLibrary.panel.error.generic', { code: failure.code })
      : t('knowledgeLibrary.key.failed', { code: failure.code });
  }
  else if (failure?.action === 'rebuild') failureText = t('knowledgeLibrary.index.failed', { code: failure.code });
  else if (failure?.action === 'settings') failureText = t('knowledgeLibrary.status.saveFailed', { code: failure.code });
  else if (failure?.action === 'wiki') failureText = t('knowledgeLibrary.wiki.failed', { code: failure.code });
  else if (failure) failureText = t('knowledgeLibrary.status.failed', { code: failure.code });

  const statusError = status?.backend.error || status?.error;
  if (!failureText && statusError) {
    failureText = t('knowledgeLibrary.status.failed', { code: statusError });
  }

  return (
    <SettingsSection
      title={t('knowledgeLibrary.status.title')}
      divider={false}
      settingsItem="knowledge-library.backend"
      info={status?.backend.logPath ?? undefined}
    >
      <SettingsCheckboxRow
        settingsItem="knowledge-library.enabled"
        checked={enabled}
        onChange={changeEnabled}
        disabled={!supported || pendingEnabled !== null}
        label={t('knowledgeLibrary.enabled.label')}
        ariaLabel={t('knowledgeLibrary.enabled.label')}
        info={t('knowledgeLibrary.enabled.info')}
      />

      <div className="flex items-center gap-2">
        <span className={SETTINGS_HELPER_CLASS} aria-live="polite">{statusText}</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="!font-normal"
          disabled={!supported || !status || !enabled || pendingEnabled !== null || busy !== null}
          onClick={() => void run('retry', reconnectKnowledgeLibrary)}
        >
          {busy === 'retry' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.actions.retry')}
        </Button>
      </div>

      {status?.stats ? (
        <p className={SETTINGS_HELPER_CLASS}>
          {t('knowledgeLibrary.panel.stats', {
            libraries: status.stats.libraries,
            indexable: status.stats.indexable,
            skipped: status.stats.skipped,
            failed: status.indexing?.failed ?? 0,
          })}
        </p>
      ) : null}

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
                size="xs"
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
        settingsItem="knowledge-library.rebuild"
        label={t('knowledgeLibrary.index.title')}
        description={t('knowledgeLibrary.index.description')}
      >
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="!font-normal"
          disabled={!enabled || !provisioned || !running || pendingEnabled !== null || busy !== null}
          onClick={() => void run('rebuild', rebuildKnowledgeLibraryIndex)}
        >
          {busy === 'rebuild' ? t('knowledgeLibrary.actions.working') : t('knowledgeLibrary.actions.rebuild')}
        </Button>
      </SettingsFieldRow>

      <p className={SETTINGS_HELPER_CLASS} aria-live="polite">{failureText}</p>
    </SettingsSection>
  );
};
