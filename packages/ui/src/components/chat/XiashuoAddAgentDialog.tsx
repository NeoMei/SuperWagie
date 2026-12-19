import * as React from 'react';
import { toast } from 'sonner';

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
import {
  closeXiashuoAddAgentDialog,
  getXiashuoAddAgentDialogSnapshot,
  subscribeXiashuoAddAgentDialog,
} from './xiashuoAddAgentDialogStore';

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';

type LocalAgent = { name: string; path: string };
type BindConflict = { agent: string; ownerName: string; ownerAccount: string; ownerId: string };

const asRecord = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);

const parseBody = (raw: unknown): Record<string, unknown> => {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return {};
  }
};

const requestService = async (
  method: 'GET' | 'POST',
  path: string,
  options?: { body?: string },
): Promise<Record<string, unknown>> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, {
      method,
      path,
      ...(options?.body ? { body: options.body } : {}),
    });
    if (!proxy.ok) return { ok: false, code: proxy.code, message: proxy.message };
    const result = proxy.result as { body?: string };
    return parseBody(result.body);
  } catch (error) {
    return { ok: false, code: 'request-failed', message: error instanceof Error ? error.message : String(error) };
  }
};

const errorText = (body: Record<string, unknown>): string => {
  const code = typeof body.code === 'string' ? body.code : '';
  const message = typeof body.message === 'string' ? body.message : '';
  switch (code) {
    case 'cli-not-installed':
      return '未检测到虾说 CLI，请先安装后再添加智能体。';
    case 'no-assert-secret':
      return '当前设备未配置犇马身份密钥，无法使用免配对码绑定。';
    case 'no-platform-user':
      return '请先在犇马登录 unihub 账号，再绑定智能体。';
    case 'no-agents':
      return '请至少选择一个智能体平台。';
    case 'bad-code':
    case 'pair-start-failed':
    case 'pair-bind-failed':
    case 'pair-platforms-failed':
    case 'agents-list-failed':
      if (typeof body.detail === 'string' && body.detail) return body.detail;
      break;
  }
  if (code === 'conflict') return '部分智能体已绑定其他账号，确认后可改绑到当前账号。';
  return message || '操作失败，请稍后重试。';
};

const PHASE_TEXT: Record<string, string> = {
  starting: '正在识别本机环境并创建配对会话…',
  binding: '正在将所选智能体绑定到当前账号…',
  restarting: '正在重启虾说守护进程，使智能体上线…',
};

/**
 * 犇马内的「添加智能体」。虾说抽屉里的配对码流程在犇马桌面端被接管：
 * 直接列出本机识别到的 agent 平台，勾选后由本地 service 自动配对并用
 * 当前犇马（unihub）用户绑定，不需要用户复制/输入配对码或打开网页。
 */
export const XiashuoAddAgentDialog = () => {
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

  React.useEffect(() => {
    if (!open) return;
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
    void requestService('GET', '/local-agents').then((body) => {
      if (cancelled) return;
      setLoadingAgents(false);
      if (body.ok === true && Array.isArray(body.agents)) {
        const list = body.agents
          .map((item) => asRecord(item))
          .map((item) => ({ name: String(item.name ?? ''), path: String(item.path ?? '') }))
          .filter((item) => item.name.length > 0);
        setAgents(list);
        setSelected(list.map((item) => item.name));
      } else {
        setLoadError(typeof body.detail === 'string' && body.detail
          ? body.detail
          : '无法识别本机智能体平台，请确认虾说 CLI 已安装。');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, reloadToken]);

  const toggleAgent = (name: string, on: boolean): void => {
    setSelected((prev) => (on ? Array.from(new Set([...prev, name])) : prev.filter((item) => item !== name)));
  };

  const startBind = async (force: boolean): Promise<void> => {
    if (binding) return;
    if (selected.length === 0) {
      setError('请至少选择一个智能体平台。');
      return;
    }
    setBinding(true);
    setError('');
    setConflicts([]);
    setDone(null);
    setPhase('starting');
    try {
      const start = await requestService('POST', '/pair-platforms', {
        body: JSON.stringify({ agents: selected, force }),
      });
      if (start.ok !== true) {
        setError(errorText(start));
        setBinding(false);
        return;
      }
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
        const state = await requestService('GET', '/pair-platforms-state');
        if (typeof state.phase === 'string' && state.phase) setPhase(state.phase);
        if (state.running === true) continue;
        const result = asRecord(state.result);
        if (result.ok === true) {
          const data = asRecord(result.data);
          const bound = Array.isArray(data.bound)
            ? data.bound.map((item) => String(asRecord(item).agent ?? '')).filter(Boolean)
            : [];
          setDone(bound.length > 0 ? bound : selected);
          const warning = typeof result.warning === 'string' ? result.warning : '';
          toast.success(warning ? `已绑定，但守护进程重启可能未生效：${warning}` : '智能体已绑定到当前犇马账号');
        } else if (result.code === 'conflict') {
          const detail = asRecord(result.detail);
          const list = Array.isArray(detail.conflicts)
            ? detail.conflicts.map((item) => {
                const conflict = asRecord(item);
                return {
                  agent: String(conflict.agent ?? ''),
                  ownerName: String(conflict.ownerName ?? ''),
                  ownerAccount: String(conflict.ownerAccount ?? ''),
                  ownerId: String(conflict.ownerId ?? ''),
                };
              }).filter((item) => item.agent.length > 0)
            : [];
          setConflicts(list);
          setError(errorText(result));
        } else {
          setError(errorText(result));
        }
        break;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBinding(false);
    }
  };

  const busy = binding;
  const phaseLabel = PHASE_TEXT[phase] || '正在绑定智能体…';

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen: boolean) => {
        if (!nextOpen && !busy) closeXiashuoAddAgentDialog();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>添加智能体</DialogTitle>
          <DialogDescription>
            已识别本机已安装的智能体平台。选择要接入虾说的平台并绑定到当前犇马账号，无需配对码。
          </DialogDescription>
        </DialogHeader>
        {loadingAgents ? (
          <div className="text-sm text-muted-foreground">正在识别本机智能体平台…</div>
        ) : done ? (
          <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm leading-relaxed">
            已绑定：{done.join('、')}。守护进程已重启，智能体即将在虾说上线。
          </div>
        ) : (
          <div className="space-y-3">
            {loadError ? (
              <div className="space-y-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-[var(--destructive)]">
                <div>{loadError}</div>
                <Button variant="ghost" size="sm" onClick={() => setReloadToken((value) => value + 1)}>重新识别</Button>
              </div>
            ) : agents.length > 0 ? (
              <div className="space-y-2">
                <div className="text-sm font-medium">选择要绑定的智能体平台</div>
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
              <div className="text-sm text-muted-foreground">未检测到本机智能体 CLI。</div>
            )}
            {busy ? (
              <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                {phaseLabel}
              </div>
            ) : null}
            {conflicts.length > 0 ? (
              <div className="space-y-1 rounded-lg border border-border p-2 text-xs">
                <div className="font-medium">以下智能体当前归属其他账号：</div>
                {conflicts.map((conflict) => (
                  <div key={`${conflict.agent}-${conflict.ownerId}`}>
                    {conflict.agent} → {conflict.ownerName || conflict.ownerAccount || conflict.ownerId || '其他账号'}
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
            <Button variant="default" onClick={closeXiashuoAddAgentDialog}>完成</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={busy} onClick={closeXiashuoAddAgentDialog}>取消</Button>
              {conflicts.length > 0 ? (
                <Button variant="default" disabled={busy} onClick={() => void startBind(true)}>
                  {busy ? '绑定中…' : '改绑到当前账号'}
                </Button>
              ) : (
                <Button
                  variant="default"
                  disabled={busy || loadingAgents || Boolean(loadError) || selected.length === 0}
                  onClick={() => void startBind(false)}
                >
                  {busy ? '绑定中…' : '绑定所选平台'}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
