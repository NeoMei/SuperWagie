import * as React from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { useI18n } from '@/lib/i18n';
import {
  closeXiashuoAddAgentDialog,
  getXiashuoAddAgentDialogSnapshot,
  subscribeXiashuoAddAgentDialog,
} from './xiashuoAddAgentDialogStore';

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';

const localAgentSchema = z.object({
  name: z.string().min(1),
  path: z.string().optional().default(''),
});

type LocalAgent = z.infer<typeof localAgentSchema>;

const localAgentsResponseSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  detail: z.string().optional(),
  message: z.string().optional(),
  agents: z.array(localAgentSchema).optional(),
});

const bindConflictSchema = z.object({
  agent: z.string().min(1),
  ownerName: z.string().optional().default(''),
  ownerAccount: z.string().optional().default(''),
  ownerId: z.string().optional().default(''),
});

type BindConflict = z.infer<typeof bindConflictSchema>;
const emptyConflicts: BindConflict[] = [];

const pairPlatformsStartSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  detail: z.string().optional(),
  message: z.string().optional(),
});

const pairPlatformsResultSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  warning: z.string().optional(),
  data: z.object({
    bound: z.array(z.object({ agent: z.string().optional() })).optional(),
  }).nullable().optional(),
  detail: z.union([
    z.string().transform((text) => ({ detailText: text, conflicts: emptyConflicts })),
    z.object({ conflicts: z.array(bindConflictSchema).optional() }).transform((obj) => ({
      detailText: undefined,
      conflicts: obj.conflicts ?? emptyConflicts,
    })),
  ]).nullable().optional(),
});

const pairPlatformsStateSchema = z.object({
  running: z.boolean().optional(),
  phase: z.string().optional(),
  result: pairPlatformsResultSchema.nullable().optional(),
});

type ErrorFields = {
  code?: string;
  detail?: string;
  message?: string;
};

const requestRawService = async (
  method: 'GET' | 'POST',
  path: string,
  body?: string,
): Promise<{ ok: true; text: string } | { ok: false; code: string; message: string }> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, {
      method,
      path,
      body,
    });
    if (!proxy.ok) return { ok: false, code: proxy.code, message: proxy.message };
    return { ok: true, text: 'body' in proxy.result ? proxy.result.body : '' };
  } catch (error) {
    return {
      ok: false,
      code: 'request-failed',
      message: error instanceof Error ? error.message : String(error),
    };
  }
};

export const XiashuoAddAgentDialog = () => {
  const { t } = useI18n();
  const open = React.useSyncExternalStore(
    subscribeXiashuoAddAgentDialog,
    getXiashuoAddAgentDialogSnapshot,
    getXiashuoAddAgentDialogSnapshot,
  );
  const [loadingAgents, setLoadingAgents] = React.useState(false);
  const [agents, setAgents] = React.useState<LocalAgent[]>([]);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [loadError, setLoadError] = React.useState('');
  const [binding, setBinding] = React.useState(false);
  const [phase, setPhase] = React.useState('');
  const [error, setError] = React.useState('');
  const [conflicts, setConflicts] = React.useState<BindConflict[]>([]);
  const [done, setDone] = React.useState<string[] | null>(null);
  const [reloadToken, setReloadToken] = React.useState(0);
  const runEpochRef = React.useRef(0);

  const resolveErrorText = React.useCallback((fields: ErrorFields): string => {
    switch (fields.code) {
      case 'cli-not-installed':
        return t('builtins.clawmessenger.addAgent.errorCliMissing');
      case 'no-assert-secret':
        return t('builtins.clawmessenger.addAgent.errorNoSecret');
      case 'no-platform-user':
        return t('builtins.clawmessenger.addAgent.errorNoUser');
      case 'no-agents':
        return t('builtins.clawmessenger.addAgent.errorNoAgents');
      case 'bad-code':
      case 'pair-start-failed':
      case 'pair-bind-failed':
      case 'pair-platforms-failed':
      case 'agents-list-failed':
        if (fields.detail) return fields.detail;
        break;
    }
    if (fields.code === 'conflict') return t('builtins.clawmessenger.pair.errorConflict');
    return fields.message || t('builtins.clawmessenger.pair.errorGeneric');
  }, [t]);

  React.useEffect(() => {
    runEpochRef.current += 1;
    if (!open) {
      setBinding(false);
      return;
    }
    let cancelled = false;
    setLoadingAgents(true);
    setAgents([]);
    setSelected([]);
    setLoadError('');
    setBinding(false);
    setPhase('');
    setError('');
    setConflicts([]);
    setDone(null);
    void requestRawService('GET', '/local-agents').then((raw) => {
      if (cancelled) return;
      setLoadingAgents(false);
      if (!raw.ok) {
        setLoadError(raw.message || t('builtins.clawmessenger.addAgent.loadFailed'));
        return;
      }
      let parsed: ReturnType<typeof localAgentsResponseSchema.safeParse>;
      try {
        parsed = localAgentsResponseSchema.safeParse(JSON.parse(raw.text));
      } catch {
        setLoadError(t('builtins.clawmessenger.addAgent.loadFailed'));
        return;
      }
      if (parsed.success && parsed.data.ok === true && parsed.data.agents) {
        setAgents(parsed.data.agents);
        setSelected(parsed.data.agents.map((item) => item.name));
      } else {
        setLoadError(
          (parsed.success && parsed.data.detail) || t('builtins.clawmessenger.addAgent.loadFailed'),
        );
      }
    });
    return () => {
      cancelled = true;
      runEpochRef.current += 1;
    };
  }, [open, reloadToken, t]);

  const toggleAgent = (name: string, on: boolean): void => {
    setSelected((prev) => (on ? Array.from(new Set([...prev, name])) : prev.filter((item) => item !== name)));
  };

  const startBind = async (force: boolean): Promise<void> => {
    if (binding) return;
    if (selected.length === 0) {
      setError(t('builtins.clawmessenger.addAgent.errorNoAgents'));
      return;
    }
    const epoch = runEpochRef.current + 1;
    runEpochRef.current = epoch;
    const capturedSelected = [...selected];
    setBinding(true);
    setError('');
    setConflicts([]);
    setDone(null);
    setPhase('starting');
    try {
      const startRaw = await requestRawService(
        'POST',
        '/pair-platforms',
        JSON.stringify({ agents: capturedSelected, force }),
      );
      if (runEpochRef.current !== epoch) return;
      if (!startRaw.ok) {
        setError(resolveErrorText(startRaw));
        return;
      }
      let parsedStart: ReturnType<typeof pairPlatformsStartSchema.safeParse>;
      try {
        parsedStart = pairPlatformsStartSchema.safeParse(JSON.parse(startRaw.text));
      } catch {
        setError(t('builtins.clawmessenger.pair.errorGeneric'));
        return;
      }
      if (!parsedStart.success || parsedStart.data.ok !== true) {
        setError(resolveErrorText(parsedStart.success ? parsedStart.data : {}));
        return;
      }
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        if (runEpochRef.current !== epoch || !getXiashuoAddAgentDialogSnapshot()) return;
        const pollRaw = await requestRawService('GET', '/pair-platforms-state');
        if (runEpochRef.current !== epoch) return;
        if (!pollRaw.ok) continue;
        let parsedState: ReturnType<typeof pairPlatformsStateSchema.safeParse>;
        try {
          parsedState = pairPlatformsStateSchema.safeParse(JSON.parse(pollRaw.text));
        } catch {
          continue;
        }
        if (!parsedState.success) continue;
        if (parsedState.data.phase) setPhase(parsedState.data.phase);
        if (parsedState.data.running === true) continue;
        const result = parsedState.data.result;
        if (result?.ok === true) {
          const bound = (result.data?.bound ?? [])
            .map((item) => item.agent ?? '')
            .filter((name) => name.length > 0);
          setDone(bound.length > 0 ? bound : capturedSelected);
          toast.success(
            result.warning
              ? t('builtins.clawmessenger.addAgent.doneWarnToast', { warning: result.warning })
              : t('builtins.clawmessenger.addAgent.doneToast'),
          );
        } else if (result?.code === 'conflict') {
          setConflicts(result.detail?.conflicts ?? []);
          setError(resolveErrorText({ code: result.code, message: result.message }));
        } else {
          setError(resolveErrorText({ code: result?.code, detail: result?.detail?.detailText, message: result?.message }));
        }
        break;
      }
    } catch (err) {
      if (runEpochRef.current === epoch) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (runEpochRef.current === epoch) {
        setBinding(false);
      }
    }
  };

  const busy = binding;
  const phaseLabel = phase === 'starting'
    ? t('builtins.clawmessenger.addAgent.phaseStarting')
    : phase === 'binding'
      ? t('builtins.clawmessenger.addAgent.phaseBinding')
      : phase === 'restarting'
        ? t('builtins.clawmessenger.addAgent.phaseRestarting')
        : t('builtins.clawmessenger.addAgent.phaseDefault');

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen: boolean) => {
        if (!nextOpen && !busy) closeXiashuoAddAgentDialog();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('builtins.clawmessenger.addAgent.title')}</DialogTitle>
          <DialogDescription>
            {t('builtins.clawmessenger.addAgent.description')}
          </DialogDescription>
        </DialogHeader>
        {loadingAgents ? (
          <div className="text-sm text-muted-foreground">{t('builtins.clawmessenger.addAgent.loading')}</div>
        ) : done ? (
          <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm leading-relaxed">
            {t('builtins.clawmessenger.addAgent.done', { agents: done.join('、') })}
          </div>
        ) : (
          <div className="space-y-3">
            {loadError ? (
              <div className="space-y-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--destructive)]">
                <div>{loadError}</div>
                <Button variant="ghost" size="sm" onClick={() => setReloadToken((value) => value + 1)}>
                  {t('builtins.clawmessenger.addAgent.retryDetect')}
                </Button>
              </div>
            ) : agents.length > 0 ? (
              <div className="space-y-2">
                <div className="text-sm font-medium">{t('builtins.clawmessenger.addAgent.selectPlatforms')}</div>
                <div className="max-h-64 space-y-1 overflow-auto rounded-lg border border-border p-2">
                  {agents.map((agent) => (
                    <label
                      key={agent.name}
                      className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 text-sm hover:bg-[var(--interactive-hover)]"
                    >
                      <Checkbox
                        checked={selected.includes(agent.name)}
                        onChange={(on) => toggleAgent(agent.name, on)}
                        disabled={busy}
                        ariaLabel={agent.name}
                      />
                      <span className="flex min-w-0 flex-col">
                        <span>{agent.name}</span>
                        {agent.path ? (
                          <span className="truncate text-[11px] text-muted-foreground">{agent.path}</span>
                        ) : null}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">{t('builtins.clawmessenger.addAgent.empty')}</div>
            )}
            {busy ? (
              <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                {phaseLabel}
              </div>
            ) : null}
            {conflicts.length > 0 ? (
              <div className="space-y-1 rounded-lg border border-border p-2 text-xs">
                <div className="font-medium">{t('builtins.clawmessenger.pair.conflictsTitle')}</div>
                {conflicts.map((conflict) => (
                  <div key={`${conflict.agent}-${conflict.ownerId}`}>
                    {conflict.agent} → {conflict.ownerName || conflict.ownerAccount || conflict.ownerId || t('builtins.clawmessenger.pair.otherAccount')}
                  </div>
                ))}
              </div>
            ) : null}
            {error ? (
              <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--destructive)]">
                {error}
              </div>
            ) : null}
          </div>
        )}
        <DialogFooter>
          {done ? (
            <Button variant="default" onClick={closeXiashuoAddAgentDialog}>
              {t('builtins.clawmessenger.pair.finish')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={closeXiashuoAddAgentDialog}>
                {t('builtins.clawmessenger.pair.cancel')}
              </Button>
              {conflicts.length > 0 ? (
                <Button variant="default" disabled={busy} onClick={() => void startBind(true)}>
                  {busy ? t('builtins.clawmessenger.addAgent.binding') : t('builtins.clawmessenger.pair.rebind')}
                </Button>
              ) : (
                <Button
                  variant="default"
                  disabled={busy || loadingAgents || Boolean(loadError) || selected.length === 0}
                  onClick={() => void startBind(false)}
                >
                  {busy ? t('builtins.clawmessenger.addAgent.binding') : t('builtins.clawmessenger.addAgent.bindSelected')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
