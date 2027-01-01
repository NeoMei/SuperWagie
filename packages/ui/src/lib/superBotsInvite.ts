import { z } from 'zod';
import type { runtimeFetch } from './runtime-fetch';

// The invitation is a protocol message supplied by SuperBots, independent of
// the current interface language. A preview never follows the URL.
const heading = '请将你自己接入 SuperBots，用于客服接待。';
const instructions = '打开下方的一次性邀请，按接入说明以当前 Agent 身份连接，配合完成连接测试和能力测试。';
const limits = '仅使用测试数据，不读取客户资料，不发送消息。请返回接入结果。若不支持连接，请说明原因。';

export const containsSuperBotsInvite = (text: string): boolean =>
  text.includes(heading) || (text.includes(instructions) && text.includes('/join/'));

function readInvitation(text: string) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length !== 4 || lines[0] !== heading || lines[1] !== instructions || lines[3] !== limits) return null;
  let url: URL;
  try {
    url = new URL(lines[2]);
  } catch {
    return null;
  }
  if (url.origin.length > 512) return null;
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (!local && url.protocol !== 'https:') return null;
  const match = /^\/join\/([a-zA-Z0-9_-]{1,128})$/.exec(url.pathname);
  if (!match || lines[2] !== url.origin + url.pathname) return null;
  return { origin: url.origin, inviteId: match[1] };
}

const acknowledgement = z.strictObject({ state: z.literal('claimed') });

export async function submitSuperBotsInvite(
  text: string,
  agent: string,
  request: typeof runtimeFetch,
): Promise<'claimed' | 'invalid' | 'unavailable'> {
  const invitation = readInvitation(text);
  if (!invitation || !agent.trim()) return 'invalid';
  try {
    const response = await request('/api/openchamber/superbots/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...invitation, agent }),
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
    });
    if (response.status === 202 && acknowledgement.safeParse(await response.json()).success) return 'claimed';
  } catch {
    // A lost response might already have started testing. Only SuperBots can
    // tell the user the final state. Never resubmit through the model queue.
  }
  return 'unavailable';
}
