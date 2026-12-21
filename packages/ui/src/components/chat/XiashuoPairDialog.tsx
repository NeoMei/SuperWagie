import * as React from 'react';
import { toast } from 'sonner';
import { z } from 'zod';

import { useChatSurfaceMode } from '@/components/chat/useChatSurfaceMode';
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
import { isDesktopShell } from '@/lib/desktop';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { useI18n } from '@/lib/i18n';
import { openExternalUrl } from '@/lib/url';
import { useUIStore } from '@/stores/useUIStore';
import {
  closeXiashuoPairDialog,
  getXiashuoPairDialogSnapshot,
  subscribeXiashuoPairDialog,
} from './xiashuoPairDialogStore';

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';

const pairInfoDataSchema = z.object({
  user_code: z.string().optional(),
  status: z.string().optional(),
  hostname: z.string().optional(),
  platform: z.string().optional(),
  agents: z.array(z.string()).optional(),
  bound_agents: z.array(z.object({ agent: z.string(), node_id: z.string() })).optional(),
  expires_at: z.string().optional(),
});

type PairInfo = z.infer<typeof pairInfoDataSchema>;

const bindConflictSchema = z.object({
  agent: z.string().optional(),
  ownerName: z.string().optional(),
  ownerAccount: z.string().optional(),
  ownerId: z.string().optional(),
});

type BindConflict = z.infer<typeof bindConflictSchema>;

const pairInfoEnvelopeSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  data: pairInfoDataSchema.nullable().optional(),
});

const pairBindEnvelopeSchema = z.object({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
  detail: z.object({
    conflicts: z.array(bindConflictSchema).optional(),
  }).nullable().optional(),
});

type ServiceErrorEnvelope = {
  code?: string;
  message?: string;
};

const requestRawService = async (
  method: 'GET' | 'POST',
  path: string,
  query?: Record<string, string>,
  body?: string,
): Promise<{ ok: true; text: string } | { ok: false; code: string; message: string }> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, {
      method,
      path,
      query,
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

const platformLabel = (platform?: string): string => {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return platform || '';
};

export const XiashuoPairDialog = () => {
  const { t } = useI18n();
  const request = React.useSyncExternalStore(
    subscribeXiashuoPairDialog,
    getXiashuoPairDialogSnapshot,
    getXiashuoPairDialogSnapshot,
  );
  const code = request?.code ?? '';
  const chatSurfaceMode = useChatSurfaceMode();
  const [loading, setLoading] = React.useState(false);
  const [info, setInfo] = React.useState<PairInfo | null>(null);
  const [selected, setSelected] = React.useState<string[]>([]);
  const [error, setError] = React.useState('');
  const [waitingClaim, setWaitingClaim] = React.useState(false);
  const [submittingBind, setSubmittingBind] = React.useState(false);
  const [conflicts, setConflicts] = React.useState<BindConflict[]>([]);
  const [done, setDone] = React.useState(false);
  const [claimed, setClaimed] = React.useState(false);
  const attemptRef = React.useRef(0);
  const wakePollRef = React.useRef<(() => void) | null>(null);

  const abortPendingClaim = React.useCallback(() => {
    attemptRef.current += 1;
    const wake = wakePollRef.current;
    wakePollRef.current = null;
    wake?.();
    setWaitingClaim(false);
  }, []);

  const resolveErrorText = React.useCallback((envelope: ServiceErrorEnvelope): string => {
    switch (envelope.code) {
      case 'no-assert-secret':
        return t('builtins.clawmessenger.pair.errorNoSecret');
      case 'no-platform-user':
        return t('builtins.clawmessenger.pair.errorNoUser');
      case 'untrusted-origin':
        return t('builtins.clawmessenger.pair.errorUntrustedOrigin');
      case 'bad-code':
        return t('builtins.clawmessenger.pair.errorBadCode');
      case 'conflict':
        return t('builtins.clawmessenger.pair.errorConflict');
      case 'no-agents':
        return t('builtins.clawmessenger.pair.errorNoAgents');
      default:
        return envelope.message || t('builtins.clawmessenger.pair.errorGeneric');
    }
  }, [t]);

  React.useEffect(() => {
    abortPendingClaim();
    if (!request) {
      setSubmittingBind(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setInfo(null);
    setSelected([]);
    setError('');
    setConflicts([]);
    setDone(false);
    setClaimed(false);
    setSubmittingBind(false);
    void requestRawService('GET', '/pair-info', { code: request.code, origin: request.origin }).then((raw) => {
      if (cancelled) return;
      setLoading(false);
      if (!raw.ok) {
        setError(resolveErrorText(raw));
        return;
      }
      let parsedJson: ReturnType<typeof pairInfoEnvelopeSchema.safeParse>;
      try {
        parsedJson = pairInfoEnvelopeSchema.safeParse(JSON.parse(raw.text));
      } catch {
        setError(t('builtins.clawmessenger.pair.errorGeneric'));
        return;
      }
      if (!parsedJson.success || parsedJson.data.ok !== true || !parsedJson.data.data) {
        setError(resolveErrorText(parsedJson.success ? parsedJson.data : {}));
        return;
      }
      const data = parsedJson.data.data;
      setInfo(data);
      setClaimed(data.status === 'claimed');
      setSelected(data.agents ?? []);
      if (data.bound_agents && data.bound_agents.length > 0) {
        setDone(true);
      } else if (data.status === 'expired' || data.status === 'cancelled') {
        setError(t('builtins.clawmessenger.pair.sessionExpired'));
      }
    });
    return () => {
      cancelled = true;
      abortPendingClaim();
    };
  }, [abortPendingClaim, request, resolveErrorText, t]);

  const dismissDialog = () => {
    if (submittingBind) return;
    abortPendingClaim();
    closeXiashuoPairDialog();
  };

  const toggleAgent = (agent: string, on: boolean) => {
    setSelected((prev) => (on ? Array.from(new Set([...prev, agent])) : prev.filter((item) => item !== agent)));
  };

  const sleepWithAbort = (ms: number, attemptId: number): Promise<boolean> => new Promise((resolve) => {
    if (attemptRef.current !== attemptId) {
      resolve(false);
      return;
    }
    const timer = window.setTimeout(() => {
      if (wakePollRef.current === abort) wakePollRef.current = null;
      resolve(attemptRef.current === attemptId);
    }, ms);
    const abort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    wakePollRef.current = abort;
  });

  const bind = async (force: boolean) => {
    if (!request || waitingClaim || submittingBind) return;
    if (selected.length === 0) {
      setError(t('builtins.clawmessenger.pair.errorNoAgents'));
      return;
    }
    const capturedRequest = request;
    const capturedSelected = [...selected];
    const attemptId = attemptRef.current + 1;
    attemptRef.current = attemptId;
    const isActive = (): boolean => (
      attemptRef.current === attemptId && getXiashuoPairDialogSnapshot() === capturedRequest
    );

    if (!claimed) {
      setWaitingClaim(true);
      setError(t('builtins.clawmessenger.pair.waitingClaim'));
      const deadline = Date.now() + 20_000;
      let nowClaimed = false;
      try {
        while (Date.now() < deadline) {
          const alive = await sleepWithAbort(1000, attemptId);
          if (!alive || !isActive()) return;
          const raw = await requestRawService('GET', '/pair-info', {
            code: capturedRequest.code,
            origin: capturedRequest.origin,
          });
          if (!isActive()) return;
          if (!raw.ok) continue;
          let parsedInfo: ReturnType<typeof pairInfoEnvelopeSchema.safeParse>;
          try {
            parsedInfo = pairInfoEnvelopeSchema.safeParse(JSON.parse(raw.text));
          } catch {
            continue;
          }
          if (!parsedInfo.success || parsedInfo.data.ok !== true || !parsedInfo.data.data) {
            if (
              parsedInfo.success
              && (parsedInfo.data.code === 'no-assert-secret'
                || parsedInfo.data.code === 'no-platform-user'
                || parsedInfo.data.code === 'untrusted-origin')
            ) {
              setError(resolveErrorText(parsedInfo.data));
              return;
            }
            continue;
          }
          const data = parsedInfo.data.data;
          if (data.status === 'claimed') {
            setClaimed(true);
            setInfo(data);
            nowClaimed = true;
            break;
          }
          if (data.status === 'expired' || data.status === 'cancelled') {
            setError(t('builtins.clawmessenger.pair.sessionExpired'));
            return;
          }
        }
      } finally {
        if (attemptRef.current === attemptId) setWaitingClaim(false);
      }
      if (!isActive()) return;
      if (!nowClaimed) {
        setError(t('builtins.clawmessenger.pair.notClaimed'));
        return;
      }
    }

    if (!isActive()) return;
    setSubmittingBind(true);
    setError('');
    try {
      const raw = await requestRawService(
        'POST',
        '/pair-bind',
        undefined,
        JSON.stringify({
          code: capturedRequest.code,
          origin: capturedRequest.origin,
          agents: capturedSelected,
          force,
        }),
      );
      if (!isActive()) return;
      if (!raw.ok) {
        setError(resolveErrorText(raw));
        return;
      }
      let parsedBind: ReturnType<typeof pairBindEnvelopeSchema.safeParse>;
      try {
        parsedBind = pairBindEnvelopeSchema.safeParse(JSON.parse(raw.text));
      } catch {
        setError(t('builtins.clawmessenger.pair.errorGeneric'));
        return;
      }
      if (!parsedBind.success) {
        setError(t('builtins.clawmessenger.pair.errorGeneric'));
        return;
      }
      if (parsedBind.data.ok === true) {
        setConflicts([]);
        setDone(true);
        toast.success(t('builtins.clawmessenger.pair.doneToast'));
        return;
      }
      if (parsedBind.data.code === 'conflict') {
        setConflicts(parsedBind.data.detail?.conflicts ?? []);
        setError(resolveErrorText(parsedBind.data));
        return;
      }
      setError(resolveErrorText(parsedBind.data));
    } finally {
      if (attemptRef.current === attemptId) setSubmittingBind(false);
    }
  };

  const openInBrowser = () => {
    if (!request || submittingBind) return;
    abortPendingClaim();
    const directory = request.directory;
    if (isDesktopShell() && directory && chatSurfaceMode !== 'mini-chat') {
      useUIStore.getState().openContextPreview(directory, request.url);
    } else {
      void openExternalUrl(request.url);
    }
    closeXiashuoPairDialog();
  };

  const agents = info?.agents ?? [];
  const binding = waitingClaim || submittingBind;
  const busy = loading || binding;

  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={(open: boolean) => {
        if (!open) dismissDialog();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('builtins.clawmessenger.pair.title')}</DialogTitle>
          <DialogDescription>
            {t('builtins.clawmessenger.pair.description')}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="text-sm text-muted-foreground">{t('builtins.clawmessenger.pair.loading')}</div>
        ) : done ? (
          <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm leading-relaxed">
            {t('builtins.clawmessenger.pair.done')}
          </div>
        ) : (
          <div className="space-y-3">
            {info ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium">{info.hostname || t('builtins.clawmessenger.pair.defaultHost')}</div>
                <div className="text-xs text-muted-foreground">
                  {[
                    platformLabel(info.platform),
                    t('builtins.clawmessenger.pair.codeLabel', { code: info.user_code || code }),
                  ].filter(Boolean).join(' · ')}
                </div>
              </div>
            ) : null}
            {agents.length > 0 ? (
              <div className="space-y-2">
                <div className="text-sm font-medium">{t('builtins.clawmessenger.pair.selectAgents')}</div>
                <div className="max-h-56 space-y-1 overflow-auto rounded-lg border border-border p-2">
                  {agents.map((agent) => (
                    <label key={agent} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-[var(--interactive-hover)]">
                      <Checkbox
                        checked={selected.includes(agent)}
                        onChange={(on) => toggleAgent(agent, on)}
                        disabled={busy}
                        ariaLabel={agent}
                      />
                      <span>{agent}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            {conflicts.length > 0 ? (
              <div className="space-y-1 rounded-lg border border-border p-2 text-xs">
                <div className="font-medium">{t('builtins.clawmessenger.pair.conflictsTitle')}</div>
                {conflicts.map((conflict) => (
                  <div key={`${conflict.agent ?? ''}-${conflict.ownerId ?? ''}`}>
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
          <Button variant="ghost" disabled={loading || submittingBind} onClick={openInBrowser}>
            {t('builtins.clawmessenger.openInBrowser')}
          </Button>
          {done ? (
            <Button variant="default" onClick={dismissDialog}>{t('builtins.clawmessenger.pair.finish')}</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={submittingBind} onClick={dismissDialog}>
                {t('builtins.clawmessenger.pair.cancel')}
              </Button>
              {conflicts.length > 0 ? (
                <Button variant="default" disabled={busy} onClick={() => void bind(true)}>
                  {binding ? t('builtins.clawmessenger.pair.rebinding') : t('builtins.clawmessenger.pair.rebind')}
                </Button>
              ) : (
                <Button variant="default" disabled={busy || !info || selected.length === 0} onClick={() => void bind(false)}>
                  {binding ? t('builtins.clawmessenger.pair.authorizing') : t('builtins.clawmessenger.pair.authorize')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
