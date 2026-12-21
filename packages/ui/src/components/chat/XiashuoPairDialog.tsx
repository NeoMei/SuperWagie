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
import { isDesktopShell } from '@/lib/desktop';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { openExternalUrl } from '@/lib/url';
import { useChatSurfaceMode } from '@/components/chat/useChatSurfaceMode';
import { useUIStore } from '@/stores/useUIStore';
import {
  closeXiashuoPairDialog,
  getXiashuoPairDialogSnapshot,
  subscribeXiashuoPairDialog,
} from './xiashuoPairDialogStore';

const CLAW_GUEST_ID = 'openchamber-builtin-clawmessenger';

type PairInfo = {
  user_code?: string;
  status?: string;
  hostname?: string;
  platform?: string;
  agents?: string[];
  bound_agents?: { agent: string; node_id: string }[];
  expires_at?: string;
};

type BindConflict = {
  agent?: string;
  ownerName?: string;
  ownerAccount?: string;
  ownerId?: string;
};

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
  options?: { query?: Record<string, string>; body?: string },
): Promise<Record<string, unknown>> => {
  try {
    const proxy = await proxyGuestServiceRequest(CLAW_GUEST_ID, {
      method,
      path,
      ...(options?.query ? { query: options.query } : {}),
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
    case 'no-assert-secret':
      return '当前设备未配置犇马身份密钥，请在犇马内置浏览器中打开授权页完成绑定。';
    case 'no-platform-user':
      return '请先在犇马登录 unihub 账号，再授权接入。';
    case 'bad-code':
      return '配对码格式不正确。';
    case 'conflict':
      return '部分智能体已绑定其他账号，确认后可改绑到当前犇马账号。';
    case 'no-agents':
      return '请至少选择一个智能体。';
    default:
      return message || '操作失败，请稍后重试。';
  }
};

const platformLabel = (platform?: string): string => {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return platform || '';
};

/**
 * 犇马面板内的「接入虾说」授权弹窗。`agentsbb pair` 的授权链接不再交给
 * 系统浏览器（那里登录的虾说账号可能与犇马不一致）；这里由本地 service
 * 用当前犇马（unihub）用户签断言直接完成配对绑定。
 */
export const XiashuoPairDialog = () => {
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
  const [binding, setBinding] = React.useState(false);
  const [conflicts, setConflicts] = React.useState<BindConflict[]>([]);
  const [done, setDone] = React.useState(false);
  /** Track when the pairing session has been claimed; bind is gated on it. */
  const [claimed, setClaimed] = React.useState(false);

  React.useEffect(() => {
    if (!request) return;
    let cancelled = false;
    setLoading(true);
    setInfo(null);
    setSelected([]);
    setError('');
    setConflicts([]);
    setDone(false);
    void requestService('GET', '/pair-info', { query: { code: request.code, origin: request.origin } }).then((body) => {
      if (cancelled) return;
      setLoading(false);
      if (body.ok === true) {
        const data = asRecord(body.data) as PairInfo;
        setInfo(data);
        setSelected(Array.isArray(data.agents) ? data.agents : []);
        if (Array.isArray(data.bound_agents) && data.bound_agents.length > 0) setDone(true);
      } else {
        setError(errorText(body));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [request]);

  const toggleAgent = (agent: string, on: boolean) => {
    setSelected((prev) => (on ? Array.from(new Set([...prev, agent])) : prev.filter((item) => item !== agent)));
  };

  const bind = async (force: boolean) => {
    if (!request || binding) return;
    // A link opened right after `agentsbb pair` can still be pending; poll
    // until the session is claimed so /pair-bind never hits the 409.
    if (!claimed) {
      setError('正在等待设备完成注册…');
      const deadline = Date.now() + 20000;
      let nowClaimed = false;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        const body = await requestService('GET', '/pair-info', { query: { code: request.code, origin: request.origin } });
        const data = asRecord(body.data) as PairInfo;
        if (body.ok === true && data.status === 'claimed') {
          setClaimed(true);
          setInfo(data);
          nowClaimed = true;
          break;
        }
      }
      if (!nowClaimed) {
        setError('设备尚未完成注册，请稍后重试。');
        return;
      }
    }
    if (selected.length === 0) {
      setError('请至少选择一个智能体。');
      return;
    }
    setBinding(true);
    setError('');
    try {
      const body = await requestService('POST', '/pair-bind', {
        body: JSON.stringify({ code: request.code, origin: request.origin, agents: selected, force }),
      });
      if (body.ok === true) {
        setConflicts([]);
        setDone(true);
        toast.success('已授权接入，终端中的 agentsbb 会自动上线');
        return;
      }
      if (body.code === 'conflict') {
        const detail = asRecord(body.detail);
        const list = Array.isArray(detail.conflicts) ? detail.conflicts as BindConflict[] : [];
        setConflicts(list);
        setError(errorText(body));
        return;
      }
      setError(errorText(body));
    } finally {
      setBinding(false);
    }
  };

  const openInBrowser = () => {
    if (!request) return;
    const directory = request.directory;
    // Mini-chat has no rendered browser panel: openContextPreview would only
    // set state that never displays. Route that surface to the system browser.
    if (isDesktopShell() && directory && chatSurfaceMode !== 'mini-chat') {
      useUIStore.getState().openContextPreview(directory, request.url);
    } else {
      void openExternalUrl(request.url);
    }
    closeXiashuoPairDialog();
  };

  const agents = Array.isArray(info?.agents) ? info.agents : [];
  const busy = loading || binding;

  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={(open: boolean) => {
        if (!open && !binding) closeXiashuoPairDialog();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>接入虾说</DialogTitle>
          <DialogDescription>
            将本机智能体绑定到当前犇马登录的账号（以犇马账号为准，不依赖浏览器里登录的虾说账号）。
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="text-sm text-muted-foreground">正在读取配对信息…</div>
        ) : done ? (
          <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-sm leading-relaxed">
            授权完成，终端中的 agentsbb 将自动上线。
          </div>
        ) : (
          <div className="space-y-3">
            {info ? (
              <div className="space-y-1 text-sm">
                <div className="font-medium">{info.hostname || '本机设备'}</div>
                <div className="text-xs text-muted-foreground">
                  {[platformLabel(info.platform), `配对码 ${info.user_code || code}`].filter(Boolean).join(' · ')}
                </div>
              </div>
            ) : null}
            {agents.length > 0 ? (
              <div className="space-y-2">
                <div className="text-sm font-medium">选择要接入的智能体</div>
                <div className="max-h-56 space-y-1 overflow-auto rounded-lg border border-border p-2">
                  {agents.map((agent) => (
                    <label key={agent} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-[var(--interactive-hover)]">
                      <Checkbox
                        checked={selected.includes(agent)}
                        onChange={(on) => toggleAgent(agent, on)}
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
                <div className="font-medium">以下智能体当前归属其他账号：</div>
                {conflicts.map((conflict) => (
                  <div key={`${conflict.agent ?? ''}-${conflict.ownerId ?? ''}`}>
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
          <Button variant="ghost" disabled={busy} onClick={openInBrowser}>
            在浏览器中打开
          </Button>
          {done ? (
            <Button variant="default" onClick={closeXiashuoPairDialog}>完成</Button>
          ) : (
            <>
              <Button variant="ghost" disabled={binding} onClick={closeXiashuoPairDialog}>取消</Button>
              {conflicts.length > 0 ? (
                <Button variant="default" disabled={busy} onClick={() => void bind(true)}>
                  {binding ? '改绑中…' : '改绑到当前账号'}
                </Button>
              ) : (
                <Button variant="default" disabled={busy || !info || selected.length === 0} onClick={() => void bind(false)}>
                  {binding ? '授权中…' : '授权绑定'}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
