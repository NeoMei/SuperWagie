import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { ensureLocalTtsModel, isLocalTtsModelInstalled } from '../dictation/local/model-downloader.js';
import { DictationWorkerClient } from '../dictation/local/worker-client.js';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { generateConfiguredSpeech, isBailianSpeechBinding } from '../model-configuration/speech.js';
import { managedAudioCallID, transcribeManagedAudio } from '../tts/managed-audio.js';
import { transcribeAudio } from '../tts/stt.js';
import {
  CUA_SILENT_ENV,
  SUPERWAGIE_MACOS_BUNDLE_ID,
  discoverBskBinary,
  discoverCuaBinary,
  discoverSuperPilotBinary,
  resolveBskHome,
  resolveComputerUseShimDir,
  resolveManagedCuaEndpoint,
  resolveManagedSuperPilotEndpoint,
} from './paths.js';

const execFileAsync = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_FEED_ITEMS = 80;

const canConnectEndpoint = (socketPath, timeoutMs = 200) => new Promise((resolve) => {
  if (!socketPath) {
    resolve(false);
    return;
  }
  let settled = false;
  const finish = (ok, client) => {
    if (settled) return;
    settled = true;
    try {
      client?.destroy();
    } catch {}
    resolve(ok);
  };
  let client;
  try {
    client = net.createConnection(socketPath);
  } catch {
    resolve(false);
    return;
  }
  client.setTimeout(timeoutMs);
  client.once('connect', () => finish(true, client));
  client.once('timeout', () => finish(false, client));
  client.once('error', () => finish(false, client));
});

const LANE_LABELS = {
  instant: '零延迟瞬时指令',
  browser_skill: 'Browser-Skill 后台语义 DOM',
  browser_skill_dom: 'Browser-Skill 后台语义 DOM',
  cua_background: '本机桌面应用操控',
  cua_background_ax: '本机桌面应用操控',
  cua_foreground: '前台接管执行',
  foreground_drive_hid: '前台接管执行',
  guide_overlay: 'AppKit 屏幕透明画笔',
  hud_overlay: 'AppKit 屏幕透明画笔',
  voice_speech: '语音播报',
  dry_run_simulated: '演练沙盒预演',
  workspace_callback: '犇马主工作区协同',
  noop: '系统响应',
};

const normalizeSpeechChars = (raw) =>
  String(raw || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');

const BACKCHANNEL_FILLER_RE = /^(?:(?:嗯+|哦+|噢+|啊+|呃+|额+)(?:对呀|对啊|对的|对+|是呀|是啊|是的|好呀|好的|好吧|行吧|行+|可以)?|嗯+|哦+|噢+|啊+|呃+|额+|唉+|哎+|诶+|哈+|嘿+|唔+|噢噢+|对+|对呀|对啊|对的|(?:对)+|是+|是的|是呀|是啊|是真的呀?|是这样的|好+|好的|好吧|好呀|行+|行吧|可以|没问题|随便吧?|无所谓|没有+|不是|不知道|那就|不过|(?:不过)?(?:那个|这个)+|然后|所以|但是|但他|她|他|我|那|这|我嘞个去|逗死了|那逗死了|我也感觉是|对我也感觉是|ok|okay|yeah|yep|uhhuh|hmm+|uh+|um+)$/i;

const INSTANT_STOP_RE = /^(?:停|停止|停下|别动|算了|取消|打住|闭嘴|安静|stop|cancel)[。！!,.~？?\s]*$/i;

export const isNoiseOrBackchannelUtterance = (rawText) => {
  const clean = String(rawText || '').trim();
  if (!clean) return true;
  if (INSTANT_STOP_RE.test(clean)) return false;
  const norm = normalizeSpeechChars(clean);
  if (!norm) return true;
  if (BACKCHANNEL_FILLER_RE.test(norm)) return true;
  // Single isolated non-command Chinese character (except explicit commands like "停")
  if (norm.length === 1 && !/^[停画看开滚点]$/.test(norm)) return true;
  return false;
};

export const computeBigramContainment = (aNorm, bNorm) => {
  if (!aNorm || !bNorm) return 0;
  if (aNorm.includes(bNorm) || bNorm.includes(aNorm)) return 1;
  if (aNorm.length < 2 || bNorm.length < 2) return 0;
  const shorter = aNorm.length <= bNorm.length ? aNorm : bNorm;
  const longer = aNorm.length <= bNorm.length ? bNorm : aNorm;
  const longerBigrams = new Set();
  for (let i = 0; i < longer.length - 1; i += 1) {
    longerBigrams.add(longer.slice(i, i + 2));
  }
  let hits = 0;
  const total = shorter.length - 1;
  for (let i = 0; i < total; i += 1) {
    if (longerBigrams.has(shorter.slice(i, i + 2))) {
      hits += 1;
    }
  }
  return total > 0 ? hits / total : 0;
};

export const hasComputerDirectedSignal = (
  rawText,
  { hasFreshTarget = false, dictationArmed = false } = {},
) => {
  const clean = String(rawText || '').trim();
  if (!clean) return false;
  if (INSTANT_STOP_RE.test(clean)) return true;
  if (dictationArmed) return true;
  const lower = clean.toLowerCase();

  // 1. Explicit wake-words, direct second-person assistant follow-ups, imperative "把/将...", or polite requests
  if (
    /(小傻犇|傻犇|领航伴侣|领航员|犇马|superpilot|skydive|帮我|帮俺|请帮|麻烦帮|麻烦你|请你|替我|教我|指给我|给我|给俺|你怎么|为什么没|怎么没|你不会|你会不会|你干嘛|你在干嘛|再来一次|再试一次|重新来|重试一下)/.test(lower)
    || /^(?:请|麻烦)?(?:把|将)\S{1,24}(?:打开|关掉|关闭|拿出来|拉出来|调出来|弹出来|放出来|收起来|最小化|最大化|放到|切到|调到|移到|点开)/.test(lower)
  ) {
    return true;
  }

  // 2. Contextual follow-up on recently grounded screen element
  if (hasFreshTarget && /(点一下它|点击它|点它|点那里|点那儿|点刚才|点这个|打开它|确认点击|输入|填入|写上)/.test(lower)) {
    return true;
  }

  // 3. Explicit OS / App / Browser / HUD / Screen Vision / Memory / Reasoning / Daily Task commands & questions
  if (
    /(打开|启动|运行|唤起|关闭|退出|最小化|最大化|全屏|前台|后台|置顶|最前|最前面|前面|拿出来|调出来|弹出来|显示出来|切过来|拉出来|放出来|切到|换到|调到|放到(?:前台|最前|最前面|上面|前面|桌面|屏幕)|点击|点一下|点开|双击|右击|右键|滚动|往下|往上|向下|向上|下滑|上滑|翻页|下一页|上一页|下一个标签|上一个标签|新标签页|新建标签|刷新|后退|返回上一页|网址|网站|地址栏|访问|跳转|百度|必应|谷歌|知乎|b站|github|拖拽|拖动|输入|打字|写字|听写|填写|填入|写上|写一篇|写一段|写一句|再写|接着写|继续写|补充一句|写笔记|写标题|写正文|标题|正文|记一下|记下来|抄下来|添一条|加一条|列一下|整理|翻译|复制|粘贴|选择|选一下|勾选|回车|换行|退格|撤销|保存|搜索|搜一下|查找|查一下|看看|算一下|计算|乘以|除以|加上|减去|等于多少|结果告诉|告诉我|汇报一下|计算器|备忘录|日历|提醒事项|终端|访达|系统设置|音量|亮度|蓝牙|wifi|天气|新建|创建|先建|建一个|建个|来一篇|整一篇|普通笔记|空白笔记|新笔记|建个笔记|写篇笔记|记个笔记|切换|放大|缩小|画个|画一|画圆|画圈|画箭头|圈出|圈点|圈一下|标出|标一下|高亮|擦掉|清除|清空|看屏|识屏|识别|屏幕|画面|桌面|窗口|页面|网页|界面|浏览器|编辑区|按钮|图标|菜单|输入框|搜索框|开关|弹窗|报错|刚才.*(?:画面|屏幕|窗口|页面|内容|软件|应用|标题)|回看|读一下|念一下|总结一下|在哪|在哪里|哪个位置|怎么点|怎么开|怎么找|这是什么|听不懂|听得懂|听到吗|听见吗|在听吗|完成了吗|新建了吗|建好了吗|打开了吗|出来了吗|好了吗|没反应|没动静|没打开|看不到|看不见|没输入|输错|写错|写代码|改代码|跑单测|git\b|open |launch |activate |focus |bring .*front|draw |scroll |click |type |save\b|calculate |where is|what is on)/i.test(lower)
  ) {
    return true;
  }

  return false;
};

export const isLikelyThirdPartyGossip = (rawText = '') => {
  const s = String(rawText || '').trim();
  if (!s) return true;
  if (isNoiseOrBackchannelUtterance(s)) return true;
  if (hasComputerDirectedSignal(s)) return false;
  // Clear third-person conversational gossip / narrative markers from ambient phone calls
  if (
    /(?:对吧[？?]?$|是吧[。？?]?$|他们(?:无所谓|现在)|他批了|老大被抓|纹身性质|发给别人|我让他不要|慢慢修吧|坐到牛马|傻手机|那个视频|那个园子|那个利润|他有钱了)/.test(s)
    || /^(?:就是|毕竟|不过|那你|他们|还有这个)/.test(s)
  ) {
    return true;
  }
  return false;
};

export const isCompoundOrReasoningGoal = (rawText = '') => {
  const s = String(rawText || '').trim();
  if (!s) return false;
  // 1. Multi-step sequential connectors, cross-app data flow, or calculation/extraction/summarization reasoning
  if (
    /(?:然后|接着|并且|之后|随后|紧接着|再把|再去|再打开|再点|再写|再输|再按|先去|先打开|先在|先看|先查|最后|顺便|同时|写完后?|输入完|打开后|跳转后|加载后|搜出来后)/.test(s)
    || /(?:算一下|计算一下|乘以|除以|加上|减去|等于多少|告诉我|汇报一下|读出来|念给我|整理成|总结成|提取出|对比一下|记下来|抄下来|写成笔记|作为标题|看到的.*写)/.test(s)
    || (/(?:标题)/.test(s) && /(?:正文|内容|保存|第一行|第二行)/.test(s))
    || (/(?:新建|创建)/.test(s) && /(?:标题|正文|输入|写上|保存)/.test(s))
    || (/(?:打开|去|访问)/.test(s) && /(?:看看|查查|找找|新建|标题|正文|保存|算一下|乘以|除以|加上|减去)/.test(s))
  ) {
    return true;
  }
  // 2. Two or more distinct action clauses separated by punctuation (exclude single "换行，再写..." continuation!)
  if (!/^(?:请|帮我|给我)?(?:换行|另起一行|回车)[，,\s]*(?:再|接着|继续)?(?:写|输入)/.test(s)) {
    const clauses = s.split(/[，,；;。！!]+/).map((c) => c.trim()).filter(Boolean);
    if (clauses.length >= 2) {
      const actionClauses = clauses.filter((c) =>
        /(打开|启动|切换|访问|跳转|点击|点一下|双击|输入|写|填|新建|创建|搜索|搜|查|看|算|保存|回车|换行|滚动|下滑|上滑|复制|粘贴|选择|把|将|去|到)/.test(c),
      );
      if (actionClauses.length >= 2) return true;
    }
  }
  return false;
};

const PRONOUN_APP_TARGETS = new Set([
  '',
  '它',
  '他',
  '她',
  '这个',
  '那个',
  '该',
  '当前',
  '刚才',
  '刚才那个',
  '刚才的',
  '刚才打开的',
  '刚才启动的',
  '这',
  '那',
  '这款',
  '那款',
  '这个应用',
  '那个应用',
  '这个软件',
  '那个软件',
  '这个程序',
  '这个窗口',
  '那个窗口',
  '当前应用',
  '当前窗口',
  '刚才那个应用',
  '刚才那个软件',
  '刚才打开的应用',
  '刚才打开的软件',
  'it',
  'this',
  'that',
  'this app',
  'that app',
]);

export const extractContextualForegroundIntent = (rawText) => {
  let s = String(rawText || '')
    .trim()
    .replace(/[。！!？?~～，,]+$/g, '')
    .trim();
  if (!s) return null;

  for (let pass = 0; pass < 3; pass += 1) {
    const next = s
      .replace(/^(?:小傻犇|傻犇|领航伴侣|领航员|请帮我|麻烦帮我|麻烦你|请你|帮我|帮俺|给我|麻烦|请|去|现在|立刻|马上)[，,\s]*/i, '')
      .trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/(?:一下吧|一下呗|一下|好吗|可以吗|吧|呗|哈|哦|呀|呢|啦)$/i, '').trim();
  if (!s) return null;

  // 1. Direct contextual foreground requests ("放到前台", "调出来", "拿出来", "前台看不到", "怎么在后台")
  if (
    /^(?:放到前台|放到最前|放到最前面|切到前台|切换到前台|调到前台|拉到前台|显示到前台|显示在最前面|置顶显示|调出来|弹出来|拿出来|拉出来|放出来|显示出来|切过来|前台显示|怎么在后台|在后台看不到|前台看不到|怎么看不到|没在前台)$/i.test(s)
  ) {
    return { kind: 'contextual', appName: '' };
  }

  // 2. "把/将 <target> 放到前台 / 放到最前面 / 调出来 / 拿出来 / 打开到前台"
  const baFg = s.match(
    /^(?:把|将)\s*(.+?)\s*(?:打开到前台|切到前台|切换到前台|放到前台|放到最前|放到最前面|显示在最前面|调到前台|拉到前台|置顶显示|显示到前台|显示出来|调出来|弹出来|切过来|拉出来|拿出来|放出来|放前台|放最前|置顶)$/i,
  );
  if (baFg?.[1]) {
    const rawTarget = baFg[1].trim().replace(/^[“"「『《]|[”"」』》]$/g, '').trim();
    if (PRONOUN_APP_TARGETS.has(rawTarget.toLowerCase())) {
      return { kind: 'contextual', appName: '' };
    }
    const stripped = rawTarget.replace(/(?:应用程序|客户端|软件|应用|窗口|程序)$/i, '').trim();
    if (!stripped || PRONOUN_APP_TARGETS.has(stripped.toLowerCase())) {
      return { kind: 'contextual', appName: '' };
    }
    return { kind: 'named', appName: stripped };
  }

  // 3. Pronoun "把这个应用打开" / "把它打开" / "打开它"
  const baOpenPronoun = s.match(/^(?:把|将)\s*(.+?)\s*(?:打开|唤起|启动)$/i);
  if (baOpenPronoun?.[1]) {
    const rawTarget = baOpenPronoun[1].trim();
    const stripped = rawTarget.replace(/(?:应用程序|客户端|软件|应用|窗口|程序)$/i, '').trim();
    if (PRONOUN_APP_TARGETS.has(rawTarget.toLowerCase()) || PRONOUN_APP_TARGETS.has(stripped.toLowerCase())) {
      return { kind: 'contextual', appName: '' };
    }
  }
  if (/^(?:打开|唤起)(?:它|这个应用|这个软件|这个窗口|刚才那个应用|刚才打开的应用)$/i.test(s)) {
    return { kind: 'contextual', appName: '' };
  }

  return null;
};

export const extractJsonFromText = (raw) => {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const repairVlmQuirks = (str) =>
    str
      // Qwen3-VL frequently emits `"nx":450,250` (omitting `"ny":`) when outputting 2D coordinates
      .replace(/"nx"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?=\s*[,}])/g, '"nx":$1,"ny":$2')
      .replace(/"x"\s*:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?=\s*[,}])/g, '"x":$1,"y":$2')
      .replace(/,\s*([}\]])/g, '$1');

  const cleaned = repairVlmQuirks(raw.replace(/```json|```/gi, '').trim());
  try {
    return JSON.parse(cleaned);
  } catch {}
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(repairVlmQuirks(cleaned.slice(start, end + 1)));
    } catch {}
  }
  return null;
};

export const readNormalizedPoint = (obj) => {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj.point) && obj.point.length >= 2) {
    const px = Number(obj.point[0]);
    const py = Number(obj.point[1]);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      return {
        nx: Math.max(0, Math.min(1000, px)),
        ny: Math.max(0, Math.min(1000, py)),
      };
    }
  }
  if (typeof obj.nx === 'number' && typeof obj.ny === 'number') {
    return {
      nx: Math.max(0, Math.min(1000, Number(obj.nx))),
      ny: Math.max(0, Math.min(1000, Number(obj.ny))),
    };
  }
  return null;
};

export const resolvePointWithAxSnap = (
  obj,
  axElements,
  captureW,
  captureH,
  captureOriginX = 0,
  captureOriginY = 0,
  maxSnapDistancePx = 95,
) => {
  const normPt = readNormalizedPoint(obj);
  const visPt = normPt
    ? {
        cx: Math.round(captureOriginX + (normPt.nx / 1000) * captureW),
        cy: Math.round(captureOriginY + (normPt.ny / 1000) * captureH),
        nx: normPt.nx,
        ny: normPt.ny,
      }
    : null;

  const axId = Number(obj?.ax_id);
  if (Number.isInteger(axId) && axId > 0 && Array.isArray(axElements)) {
    const matched = axElements.find((el) => Number(el.id) === axId);
    if (matched && Number.isFinite(matched.cx) && Number.isFinite(matched.cy)) {
      const axCx = Math.round(Number(matched.cx));
      const axCy = Math.round(Number(matched.cy));
      // Sanity distance guard: when VLM provides both `ax_id` and visual `point`, reject hallucinated
      // `ax_id` entries that are >95px away from the visual target (e.g. when a React portal popup item
      // like "普通笔记" wasn't included in the top-N AX table!).
      const withinSanityRadius =
        !visPt || Math.hypot(axCx - visPt.cx, axCy - visPt.cy) <= maxSnapDistancePx;
      if (withinSanityRadius) {
        const nx = Math.round(((axCx - captureOriginX) / Math.max(1, captureW)) * 1000);
        const ny = Math.round(((axCy - captureOriginY) / Math.max(1, captureH)) * 1000);
        return {
          found: true,
          viaAx: true,
          axElement: matched,
          cx: axCx,
          cy: axCy,
          nx: Math.max(0, Math.min(1000, nx)),
          ny: Math.max(0, Math.min(1000, ny)),
        };
      }
    }
  }
  if (!visPt) return null;
  return {
    found: true,
    viaAx: false,
    axElement: null,
    cx: visPt.cx,
    cy: visPt.cy,
    nx: visPt.nx,
    ny: visPt.ny,
  };
};

export const isUnrequestedDestructiveAction = ({
  goal = '',
  actType = '',
  keys = '',
  stepLabel = '',
  thought = '',
} = {}) => {
  const goalStr = String(goal || '');
  const userExplicitlyAskedDestructive =
    /(删除|删掉|移除|移到废纸篓|移入回收站|清空.*(?:笔记|文档|文章|正文|内容|文字|输入框)|全选|剪切|退格|按删除键|\bcmd\+a\b|\bctrl\+a\b|\bcmd\+x\b)/i.test(goalStr);
  if (userExplicitlyAskedDestructive) {
    return { blocked: false, reason: '' };
  }

  const normAct = String(actType || '').toLowerCase();
  const normKeys = (Array.isArray(keys) ? keys.join('+') : String(keys || ''))
    .toLowerCase()
    .replace(/\s+/g, '');

  if (normAct === 'press') {
    if (
      /(?:^|\+)(?:backspace|delete|forwarddelete)(?:$|\+)/i.test(normKeys)
      || /^(?:cmd\+a|command\+a|ctrl\+a|control\+a|cmd\+x|command\+x|ctrl\+x|control\+x|ctrl\+k|cmd\+shift\+k)$/i.test(normKeys)
    ) {
      return {
        blocked: true,
        reason: `已拦截未经授权的删除/全选快捷键（${normKeys}），严禁抹除或覆盖已有笔记与文档内容。`,
      };
    }
  }

  const metaText = `${stepLabel || ''} ${thought || ''}`;
  // Allow clicking "清空×" specifically for clearing a search filter box ("清空搜索"), while blocking any note/editor wipe!
  const isClearingSearchFilter = /搜索/.test(metaText) && !/(笔记正文|删除笔记|移到废纸篓)/.test(metaText);
  if (
    !isClearingSearchFilter
    && /(全选|清空(?:当前|已有)?(?:笔记|文档|文章|正文|内容|编辑区)|删除(?:当前|已有|该|这篇)?(?:笔记|文档|文章)|移到废纸篓|移入回收站|抹掉|抹除|覆盖(?:原有|已有|旧)(?:笔记|内容))/i.test(metaText)
  ) {
    return {
      blocked: true,
      reason: `已拦截高危涂抹动作「${stepLabel || metaText.slice(0, 24)}」，严禁修改或清空已有笔记内容。`,
    };
  }

  return { blocked: false, reason: '' };
};

export const formatAxElementsTable = (axElements = [], limit = 68) => {
  if (!Array.isArray(axElements) || axElements.length === 0) return '';
  return axElements
    .slice(0, limit)
    .map((el) => {
      const role = String(el.role || '').replace(/^AX/, '');
      const lbl = el.label ? `"${el.label}"` : '';
      const val = el.value && el.value !== el.label ? ` val="${String(el.value).slice(0, 24)}"` : '';
      return `#${el.id} [${role}] ${lbl}${val} @(${el.cx},${el.cy} ${el.w}x${el.h})`;
    })
    .join('\n');
};

const AX_SPOKEN_SYNONYMS = {
  加: ['+', '加', '加号', 'add', 'plus'],
  加号: ['+', '加', '加号', 'add', 'plus'],
  '+': ['+', '加', '加号', 'add', 'plus'],
  减: ['-', '−', '减', '减号', 'subtract', 'minus'],
  减号: ['-', '−', '减', '减号', 'subtract', 'minus'],
  '-': ['-', '−', '减', '减号', 'subtract', 'minus'],
  乘: ['*', '×', '乘', '乘号', 'multiply'],
  乘号: ['*', '×', '乘', '乘号', 'multiply'],
  除: ['/', '÷', '除', '除号', 'divide'],
  除号: ['/', '÷', '除', '除号', 'divide'],
  等于: ['=', '等于', '等号', 'equals'],
  等号: ['=', '等于', '等号', 'equals'],
  '=': ['=', '等于', '等号', 'equals'],
  归零: ['ac', 'c', '全部清除', '清除', 'clear', 'all clear'],
};

export const findDeterministicAxTarget = (axElements = [], rawQuery = '') => {
  if (!Array.isArray(axElements) || axElements.length === 0) return null;
  const q = String(rawQuery || '')
    .trim()
    .replace(/[。！!？?~“”"「」]/g, '')
    .trim();
  if (!q) return null;
  const qLower = q.toLowerCase();

  // Never auto-click destructive or window-control targets without explicit intent
  const isSafeControl = (el) => {
    const lbl = String(el.label || '').toLowerCase();
    return !/(删除|移除|废纸篓|回收站|关闭窗口|退出|格式化|erase|delete|trash)/i.test(lbl);
  };

  // Normalize colloquial region descriptions ("笔记标题那个栏" -> "笔记标题", "上面的地址栏" -> "地址栏", "百度的搜索框" -> "搜索框")
  const normRegion = q
    .replace(/^(?:上面|上方|顶部|下面|下方|底部|左边|左侧|右边|右侧|中间|浏览器|网页|百度|有道云笔记|有道笔记|笔记|当前|这个|那个)(?:的|里|里面)?/, '')
    .replace(/(?:那个栏|那一栏|那栏|那个框|那一框|那个地方|那个区域|那个位置|编辑区域|输入区域|区域|位置|一栏|地方)$/, '')
    .replace(/^(?!地址栏$|网址栏$|搜索栏$|查找栏$|标题栏$)(.+?)栏$/, '$1');

  if (/^(?:搜索框|查找框|搜索栏|网页搜索框|搜索)$/.test(q) || /^(?:搜索框|查找框|搜索栏|网页搜索框)$/.test(normRegion)) {
    // 1. Explicit `AXSearchField` or search-labeled input (excluding browser Omnibox `地址和搜索栏`)
    const explicitSearchFields = axElements.filter(
      (el) =>
        (el.role === 'AXSearchField'
          || (['AXTextField', 'AXTextArea', 'AXComboBox'].includes(el.role)
            && /搜索|查找|search/i.test(String(el.label || ''))
            && !/地址和搜索栏|address and search bar/i.test(String(el.label || ''))))
        && isSafeControl(el),
    );
    if (explicitSearchFields.length === 1) return explicitSearchFields[0];

    // 2. Unlabeled webpage search box inside browser viewport (`cy > 155`, height `<= 140` so full document
    //    body editors `h >= 200` are never mistaken for a search bar, e.g. Baidu/Bing homepage search input!)
    const inPageFields = axElements.filter(
      (el) =>
        ['AXSearchField', 'AXTextField', 'AXTextArea', 'AXComboBox'].includes(el.role)
        && !/地址和搜索栏|address and search bar|正文|文档/i.test(String(el.label || ''))
        && Number(el.cy) > 155
        && Number(el.w) >= 160
        && Number(el.h) >= 22
        && Number(el.h) <= 140
        && isSafeControl(el),
    );
    if (inPageFields.length === 1) return inPageFields[0];
  }
  if (/^(?:地址栏|网址栏|浏览器地址栏)$/.test(q) || /^(?:地址栏|网址栏)$/.test(normRegion)) {
    const bars = axElements.filter(
      (el) => el.role === 'AXTextField' && /地址|网址|address|omnibox|url/i.test(String(el.label || '')) && isSafeControl(el),
    );
    if (bars.length === 1) return bars[0];
  }
  if (/^(?:标题|笔记标题|标题栏|文章标题|文档标题)$/.test(q) || /^(?:标题|笔记标题|文章标题|文档标题)$/.test(normRegion)) {
    const titles = axElements.filter(
      (el) =>
        (el.role === 'AXTextArea' || el.role === 'AXTextField')
        && el.role !== 'AXSearchField'
        && !/搜索|查找|地址和搜索栏|search|address/i.test(String(el.label || ''))
        && Number(el.w) >= 180
        && Number(el.h) >= 16
        && Number(el.h) <= 72
        && isSafeControl(el),
    );
    if (titles.length === 1) {
      const t = titles[0];
      const curVal = String(t.value || t.label || '').trim();
      const replaceUntitled = /^(?:无标题(?:笔记|文档)?(?:\(\d+\))?|Untitled(?:\s*\d+)?)$/i.test(curVal);
      return {
        ...t,
        cx: Math.round(Math.min(Number(t.cx), Number(t.x || t.cx) + 110)),
        cy: Math.round(Number(t.cy)),
        replaceUntitled,
      };
    }
  }
  if (
    /^(?:编辑区|正文|笔记正文|正文区|内容区|文本区|输入框|文档正文)$/.test(q)
    || /^(?:编辑区|正文|笔记正文|内容|文本|文档正文)$/.test(normRegion)
  ) {
    const areas = axElements.filter(
      (el) => (el.role === 'AXTextArea' || el.role === 'AXTextField') && el.w >= 160 && el.h >= 80 && isSafeControl(el),
    );
    if (areas.length === 1) return areas[0];

    // Electron rich-text `<div contenteditable>` editors (e.g. Youdao Note ProseMirror):
    const bodyPlaceholder = axElements.find(
      (el) => el.role === 'AXStaticText' && /直接输入正文|请输入正文|开始输入正文|在此输入正文/.test(String(el.label || '')),
    );
    if (bodyPlaceholder) {
      return {
        ...bodyPlaceholder,
        cx: Math.round(Number(bodyPlaceholder.x || bodyPlaceholder.cx) + 64),
        cy: Math.round(Number(bodyPlaceholder.cy)),
      };
    }

    const singleLineTitle = axElements.filter(
      (el) =>
        (el.role === 'AXTextArea' || el.role === 'AXTextField')
        && el.role !== 'AXSearchField'
        && !/搜索|查找|地址和搜索栏|search|address/i.test(String(el.label || ''))
        && Number(el.w) >= 220
        && Number(el.h) >= 16
        && Number(el.h) <= 72,
    );
    if (singleLineTitle.length === 1) {
      const t = singleLineTitle[0];
      return {
        id: t.id,
        role: 'AXGroup',
        label: '笔记正文编辑区',
        cx: Math.round(Number(t.x || t.cx) + 110),
        cy: Math.round(Number(t.cy) + 76),
        w: Number(t.w),
        h: 220,
      };
    }
  }

  const candidates = (AX_SPOKEN_SYNONYMS[qLower] || [qLower]).map((s) => s.toLowerCase());
  const interactive = axElements.filter(
    (el) => el.role !== 'AXStaticText' && isSafeControl(el) && String(el.label || '').trim().length > 0,
  );
  const exact = interactive.filter((el) => {
    const lbl = String(el.label || '').trim().toLowerCase();
    return candidates.includes(lbl);
  });
  if (exact.length === 1) {
    return exact[0];
  }
  return null;
};

export const resolveSpokenUrlTarget = (raw = '') => {
  let s = String(raw || '')
    .trim()
    .replace(/[。！!？?~“”"「」『』《》]+$/g, '')
    .replace(/^[“”"「」『』《》]+/g, '')
    .replace(/(?:并|然后|接着)?(?:打开|跳转|访问|按回车|回车|进入|去看看|看看)$/i, '')
    .trim();
  if (!s) return null;

  s = s
    .replace(/[。．]/g, '.')
    .replace(/^(?:3w|三w)(?:点|\.)/i, 'www.')
    .replace(/点\s*(com|cn|org|net|io|ai|dev|edu|gov|cc|me)\b/gi, '.$1')
    .replace(/\bwww\s*(?:点|\.)\s*/gi, 'www.')
    .replace(/\s*斜杠\s*/g, '/')
    .replace(/(?:^|\.)(?:百度)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.baidu' : 'baidu'))
    .replace(/(?:^|\.)(?:知乎)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.zhihu' : 'zhihu'))
    .replace(/(?:^|\.)(?:必应)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.bing' : 'bing'))
    .replace(/(?:^|\.)(?:谷歌)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.google' : 'google'))
    .replace(/(?:^|\.)(?:哔哩哔哩|b站)(?=\.(?:com|cn)\b)/gi, (m) => (m.startsWith('.') ? '.bilibili' : 'bilibili'))
    .replace(/(?:^|\.)(?:掘金)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.juejin' : 'juejin'))
    .replace(/(?:^|\.)(?:微博)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.weibo' : 'weibo'))
    .replace(/(?:^|\.)(?:淘宝)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.taobao' : 'taobao'))
    .replace(/(?:^|\.)(?:京东)(?=\.(?:com|cn)\b)/g, (m) => (m.startsWith('.') ? '.jd' : 'jd'));

  const lower = s.toLowerCase().trim();
  const siteMap = {
    百度: 'https://www.baidu.com',
    百度网: 'https://www.baidu.com',
    百度网站: 'https://www.baidu.com',
    百度首页: 'https://www.baidu.com',
    baidu: 'https://www.baidu.com',
    必应: 'https://www.bing.com',
    bing: 'https://www.bing.com',
    谷歌: 'https://www.google.com',
    google: 'https://www.google.com',
    github: 'https://github.com',
    知乎: 'https://www.zhihu.com',
    zhihu: 'https://www.zhihu.com',
    b站: 'https://www.bilibili.com',
    bilibili: 'https://www.bilibili.com',
    哔哩哔哩: 'https://www.bilibili.com',
    掘金: 'https://juejin.cn',
    微博: 'https://weibo.com',
    小红书: 'https://www.xiaohongshu.com',
    example: 'https://example.com',
  };
  if (siteMap[lower]) return siteMap[lower];
  if (/^https?:\/\//i.test(s)) return s;
  const compact = s.replace(/\s+/g, '');
  if (
    !/\.app$/i.test(compact)
    && (/^www\.[a-z0-9.-]+\.[a-z]{2,}/i.test(compact)
      || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|org|net|io|ai|dev|edu|gov|cc|me)(?:\/.*)?$/i.test(compact))
  ) {
    return `https://${compact}`;
  }
  return null;
};

const SENSEVOICE_NONSPEECH_TAG_RE = /<\|\s*(?:nospeech|noise|cough|sneeze|breath|laughter|applause|bgm|music)\s*\|>/i;
const SENSEVOICE_ALL_TAG_RE = /<\|[^|>]+\|>/g;

export const cleanSenseVoiceTranscript = (raw) => {
  const str = String(raw || '').trim();
  if (!str) return { text: '', isNonSpeechEvent: false };
  const hasNonSpeechTag = SENSEVOICE_NONSPEECH_TAG_RE.test(str);
  const cleaned = str.replace(SENSEVOICE_ALL_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
  return {
    text: cleaned,
    isNonSpeechEvent: hasNonSpeechTag && cleaned.length <= 2,
  };
};

export const evaluateLocalAsrConfidence = ({
  rawLocalTranscript = '',
  snrDb = 15,
  durationMs = 1000,
  hasFreshTarget = false,
  dictationArmed = false,
} = {}) => {
  const { text, isNonSpeechEvent } = cleanSenseVoiceTranscript(rawLocalTranscript);
  if (isNonSpeechEvent) {
    return { decision: 'drop_local', text: '', reason: 'nonspeech_acoustic_event' };
  }
  if (!text) {
    return { decision: 'escalate_unihub', text: '', reason: 'empty_local_transcript' };
  }
  if (/\uFFFD|\?{2,}/.test(text)) {
    return { decision: 'escalate_unihub', text, reason: 'garbled_tokens' };
  }
  if (Number(snrDb) >= 11.5 && isNoiseOrBackchannelUtterance(text)) {
    return { decision: 'drop_local', text: '', reason: 'backchannel_filler' };
  }
  if (Number(snrDb) < 10.8 || Number(durationMs) > 9_500) {
    return { decision: 'escalate_unihub', text, reason: 'low_snr_or_long_dictation' };
  }
  if (dictationArmed || hasComputerDirectedSignal(text, { hasFreshTarget, dictationArmed })) {
    return { decision: 'accept_local', text, reason: 'high_confidence_command' };
  }
  if (isLikelyThirdPartyGossip(text)) {
    return { decision: 'drop_local', text: '', reason: 'clear_ambient_chatter' };
  }
  // Never blindly drop an unscripted clear sentence just because it lacked a hardcoded keyword —
  // accept the clean local transcript and let the VLM Closed-Loop Brain decide `execute | answer | ignore_ambient`!
  if (Number(snrDb) >= 12.5 && text.length >= 4) {
    return { decision: 'accept_local', text, reason: 'unscripted_utterance_for_brain' };
  }
  return { decision: 'escalate_unihub', text, reason: 'uncertain_intent' };
};

export const extractPointingTargetProbe = (rawQuery = '') => {
  const s = String(rawQuery || '').trim();
  if (!s) return '';
  let probe = s
    .replace(/^(?:小傻犇|傻犇|领航伴侣|请帮我|帮我|麻烦|请)[，,\s]*/i, '')
    .replace(/^(?:把|将)\s*/, '')
    .replace(/(?:这个|那个)?(?:按钮|图标|菜单|开关|选项|标签|入口|位置|控件)?(?:给?(?:我|俺))?(?:在哪儿?|在哪里|在哪个位置|怎么开|怎么找|指给我看|指一下|圈出来|圈出|圈点|圈一下|标出来|标出|标一下|高亮显示|高亮)[。！!？?~呀啊呢吧]*$/i, '')
    .replace(/^(?:找一下|看看|定位一下|指一下|圈一下|圈出|标出)\s*/, '')
    .replace(/(?:按钮|图标|菜单|控件)$/, '')
    .replace(/[“”"「」『』《》（）()？?。！!]/g, '')
    .trim();
  if (probe.length > 20) probe = '';
  return probe;
};

export const findDeterministicOcrTarget = (ocrElements = [], rawQuery = '') => {
  if (!Array.isArray(ocrElements) || ocrElements.length === 0) {
    return { hit: null, ambiguous: false };
  }
  const q = String(rawQuery || '')
    .trim()
    .replace(/[。！!？?~“”"「」]/g, '')
    .trim();
  if (!q) return { hit: null, ambiguous: false };
  const qLower = q.toLowerCase();
  if (/(删除|移除|废纸篓|回收站|关闭窗口|退出|格式化|erase|delete|trash)/i.test(qLower)) {
    return { hit: null, ambiguous: false };
  }

  const candidates = (AX_SPOKEN_SYNONYMS[qLower] || [qLower]).map((s) => s.toLowerCase());
  const valid = ocrElements.filter((el) => {
    const txt = String(el?.text || '').trim();
    const conf = Number(el?.confidence ?? 0);
    return (
      txt.length > 0
      && conf >= 0.45
      && Number.isFinite(el.cx)
      && Number.isFinite(el.cy)
      && !/(删除|移除|废纸篓|回收站|格式化|move to trash)/i.test(txt)
    );
  });

  const dedupBySpatialBucket = (items) => {
    const buckets = [];
    for (const item of items) {
      const near = buckets.find((b) => Math.hypot(Number(b.cx) - Number(item.cx), Number(b.cy) - Number(item.cy)) <= 20);
      if (!near) {
        buckets.push(item);
      } else if (Boolean(item.subbox) && !near.subbox) {
        buckets[buckets.indexOf(near)] = item;
      }
    }
    return buckets;
  };

  // 1. Exact text match (including exact `boundingBoxForRange:` subbox emitted by Apple Vision ANE OCR)
  const exactMatches = dedupBySpatialBucket(
    valid.filter((el) => candidates.includes(String(el.text || '').trim().toLowerCase())),
  );
  if (exactMatches.length === 1) {
    return { hit: exactMatches[0], ambiguous: false };
  }
  if (exactMatches.length > 1) {
    return { hit: null, ambiguous: true, count: exactMatches.length };
  }

  // 2. Short UI button containment (e.g. OCR read "+ 新建笔记" for query "新建笔记")
  if (qLower.length >= 2) {
    const contained = dedupBySpatialBucket(
      valid.filter((el) => {
        const txt = String(el.text || '').trim().toLowerCase();
        return txt.length <= qLower.length + 4 && txt.includes(qLower);
      }),
    );
    if (contained.length === 1) {
      return { hit: contained[0], ambiguous: false };
    }
    if (contained.length > 1) {
      return { hit: null, ambiguous: true, count: contained.length };
    }
  }

  return { hit: null, ambiguous: false };
};

const SENSEVOICE_ARCHIVE_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2';
const SENSEVOICE_DIR_NAME = 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17';
const KOKORO_TTS_MODEL_ID = 'kokoro-multi-lang-v1_1';

const MODE_SHORT_LABELS = {
  smart_hybrid: '智能混合',
  background: '后台无感',
  drive: '前台接管',
  guide: '画笔教学',
  dry_run: '演练沙盒',
};

export const createSuperPilotRuntime = ({
  openchamberDataDir,
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath || '',
  desktopPermissions = null,
  mcpBridge,
  resolveUniHubBinding = null,
  getPlatformModelRuntime = () => null,
  getPlatformAccountRuntime = () => null,
  isProductModelConfigured = () => false,
  resolvePlatformIdentity = null,
  onWorkspaceDelegated = () => {},
  onConfigChanged = () => {},
  spawnImpl = spawn,
  execFileImpl = execFileAsync,
  fetchImpl = globalThis.fetch,
}) => {
  const rpcToken = crypto.randomBytes(32).toString('hex');
  let daemonChild = null;
  let daemonPid = null;
  let daemonStartedAt = null;
  let daemonOwned = false;
  let lastError = null;
  let reqCounter = 1;
  let feedCounter = 1;
  let startPromise = null;
  let latestPlatformIdentity = null;
  let lastResolvedUniHubMeta = null;
  let routingPolicy = 'local_first'; // 'local_first' (default: Local AX/ANE-OCR/Sherpa -> UniHub fallback) | 'cloud_only'
  let localTtsWorker = null;
  let kokoroDownloading = false;
  let kokoroProgress = null;
  let kokoroDownloadErr = null;
  let senseVoiceDownloading = false;
  let senseVoiceProgress = null;
  let senseVoiceDownloadErr = null;
  const speechModelsDir = path.join(openchamberDataDir, 'speech-models');

  let latestPerception = null;
  let voiceSessionStartedAt = null;
  let voiceSessionEpoch = 0;
  let drainingUtterances = false;
  let voiceTranscribingCount = 0;
  let mascotLoopTimer = null;
  let voiceDrainTimer = null;
  let mascotSyncBusy = false;
  let autoHideOnStart = false;
  let ttsEnabledPref = true;
  let lastKnownHostUrl = '';
  let lastGroundedTarget = null;
  let lastTargetAppName = '';
  let dictationArmedUntil = 0;

  const rememberTargetAppFromDetail = (detail = '', fallbackName = '') => {
    const m = String(detail || '').match(/「([^」]{1,32})」/);
    const candidate = String(m?.[1] || fallbackName || '').trim();
    if (
      candidate
      && !/^(?:犇马|superwagie|antigravity)$/i.test(candidate)
    ) {
      lastTargetAppName = candidate;
    }
  };
  let dictationTargetLabel = '';
  let activeLoopToken = 0;
  let activeLoopStepText = '';
  let cachedDoctorReport = null;
  let cachedDoctorAt = 0;
  const inFlightAborts = new Set();
  const recentTtsOutputs = [];
  const conversationTurns = [];
  const feedItems = [];
  const pendingApprovals = new Map();

  const rememberSpokenTts = (text) => {
    const norm = normalizeSpeechChars(text);
    if (!norm) return;
    recentTtsOutputs.push({ norm, at: Date.now() });
    while (recentTtsOutputs.length > 6) {
      recentTtsOutputs.shift();
    }
  };

  const isLikelyTtsSelfEcho = (transcript, liveStatus = null) => {
    const norm = normalizeSpeechChars(transcript);
    if (norm.length < 2) return false;
    const now = Date.now();
    const candidates = recentTtsOutputs
      .filter((item) => now - item.at <= 9_500)
      .map((item) => item.norm);
    const daemonTts = liveStatus?.live_streams?.last_tts_text;
    const daemonElapsed = liveStatus?.live_streams?.tts_elapsed_ms;
    if (daemonTts && (daemonElapsed === null || daemonElapsed === undefined || Number(daemonElapsed) <= 7_500)) {
      const dNorm = normalizeSpeechChars(daemonTts);
      if (dNorm) candidates.push(dNorm);
    }
    return candidates.some((spoken) => computeBigramContainment(norm, spoken) >= 0.52);
  };

  const abortAllInFlightActivity = () => {
    activeLoopToken += 1;
    activeLoopStepText = '';
    dictationArmedUntil = 0;
    dictationTargetLabel = '';
    for (const ctrl of [...inFlightAborts]) {
      try {
        ctrl.abort();
      } catch {}
    }
    inFlightAborts.clear();
  };

  const recordConversationTurn = (role, text) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    conversationTurns.push({ role, text: clean.slice(0, 320), at: Date.now() });
    while (conversationTurns.length > 10) {
      conversationTurns.shift();
    }
  };

  const pushFeedItem = (item) => {
    const entry = {
      id: `sp-msg-${Date.now()}-${feedCounter++}`,
      timestamp: new Date().toISOString(),
      ...item,
    };
    feedItems.push(entry);
    while (feedItems.length > MAX_FEED_ITEMS) {
      feedItems.shift();
    }
    return entry;
  };

  const isEmbeddedMode = () => (
    platform === 'darwin'
    && (
      env.OPENCHAMBER_RUNTIME === 'desktop'
      || Boolean(desktopPermissions)
      || Boolean(env.OPENCHAMBER_BUNDLED_SUPERPILOT_DIR)
    )
  );

  const shimDir = resolveComputerUseShimDir(openchamberDataDir);
  const resolveEndpoint = () => resolveManagedSuperPilotEndpoint({ platform, openchamberDataDir });

  const discoverBinary = () => discoverSuperPilotBinary({
    env,
    platform,
    resourcesPath,
    excludedDirs: [shimDir],
  });

  const buildRuntimeEnv = (socketPath) => {
    const cuaEndpoint = resolveManagedCuaEndpoint({ platform, openchamberDataDir });
    const cuaBin = discoverCuaBinary({ env, platform, resourcesPath, excludedDirs: [shimDir] });
    const bskBin = discoverBskBinary({ env, platform, resourcesPath, excludedDirs: [shimDir] });
    const runtimeEnv = {
      ...env,
      ...CUA_SILENT_ENV,
      SUPERPILOT_RPC_TOKEN: rpcToken,
      BSK_HOME: resolveBskHome(env),
    };
    if (cuaEndpoint?.socketPath) {
      runtimeEnv.SUPERPILOT_CUA_SOCKET = cuaEndpoint.socketPath;
    }
    if (cuaBin?.found && cuaBin.binaryPath) {
      runtimeEnv.SUPERPILOT_CUA_BIN = cuaBin.binaryPath;
    }
    if (bskBin?.found && bskBin.binaryPath) {
      runtimeEnv.SUPERPILOT_BSK_BIN = bskBin.binaryPath;
    }
    if (socketPath) {
      runtimeEnv.SUPERPILOT_SOCKET = socketPath;
    }
    if (resourcesPath) {
      runtimeEnv.SUPERPILOT_RESOURCES_PATH = resourcesPath;
    }
    if (isEmbeddedMode()) {
      runtimeEnv.SUPERPILOT_EMBEDDED = '1';
      runtimeEnv.SUPERPILOT_HOST_BUNDLE_ID = SUPERWAGIE_MACOS_BUNDLE_ID;
    }
    if (runtimeEnv.SUPERPILOT_SENSEVOICE_DIR === undefined) {
      const svDir = path.join(speechModelsDir, SENSEVOICE_DIR_NAME);
      if (fs.existsSync(path.join(svDir, 'tokens.txt'))) {
        runtimeEnv.SUPERPILOT_SENSEVOICE_DIR = svDir;
      }
    }
    return runtimeEnv;
  };

  const rpcCall = (method, params = {}, timeoutMs = 8_000) => new Promise((resolve, reject) => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      reject(error);
      return;
    }
    const { socketPath } = resolveEndpoint();
    const id = reqCounter++;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { ...params, _token: rpcToken },
    }) + '\n';

    const client = net.createConnection(socketPath);
    let buffer = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.destroy();
      reject(new Error(`SuperPilot RPC timeout (${method})`));
    }, timeoutMs);

    client.on('connect', () => {
      client.write(payload);
    });

    client.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const nl = buffer.indexOf('\n');
      if (nl !== -1 && !settled) {
        settled = true;
        clearTimeout(timer);
        const line = buffer.slice(0, nl);
        client.end();
        try {
          const parsed = JSON.parse(line);
          if (parsed.error) {
            const err = new Error(parsed.error.message || 'SuperPilot RPC error');
            err.rpcCode = parsed.error.code;
            reject(err);
          } else {
            const notes = parsed.result?.notifications;
            if (Array.isArray(notes)) {
              for (const n of notes) {
                if (n?.event === 'workspace_delegated' && n.instruction) {
                  onWorkspaceDelegated(n.instruction);
                }
              }
            }
            resolve(parsed.result);
          }
        } catch (err) {
          reject(err);
        }
      }
    });

    client.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });

  const captureHttpContext = async ({ req, res } = {}) => {
    if (!req || typeof resolvePlatformIdentity !== 'function') return;
    const identity = await Promise.resolve(resolvePlatformIdentity(req, res)).catch(() => null);
    if (identity) {
      latestPlatformIdentity = identity;
    }
  };

  const pushActiveUniHubBinding = async () => {
    try {
      const resolved = typeof resolveUniHubBinding === 'function'
        ? await resolveUniHubBinding()
        : null;
      if (resolved) {
        lastResolvedUniHubMeta = {
          unihubMode: resolved.unihubMode || (resolved.apiKey ? 'account_key' : 'unconfigured'),
          fastModel: resolved.fastModel || 'qwen3-vl-plus',
          asrModel: resolved.asrModel || 'qwen3-asr-flash',
          ttsModel: resolved.ttsModel || 'qwen3-tts-flash',
        };
      }
      await rpcCall('pilot.configure_unihub', {
        base_url: resolved?.baseUrl || 'https://llmrouter.quukk.com/v1',
        api_key: resolved?.apiKey || null,
        fast_model: resolved?.fastModel || 'qwen3-vl-plus',
        verify_model: resolved?.verifyModel || 'qwen3-vl-plus',
        asr_model: resolved?.asrModel || 'qwen3-asr-flash',
      });
    } catch (err) {
      lastError = err?.message || String(err);
    }
  };

  const startDaemon = async () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      throw error;
    }
    if (startPromise) return startPromise;

    startPromise = (async () => {
      const bin = discoverBinary();
      if (!bin.found || !bin.binaryPath) {
        throw new Error('SuperPilot binary not installed');
      }
      const { socketPath, directory } = resolveEndpoint();
      if (await canConnectEndpoint(socketPath)) {
        await pushActiveUniHubBinding();
        return getStatus();
      }

      const framesDir = path.join(openchamberDataDir, 'computer-use', 'superpilot-frames');
      fs.mkdirSync(framesDir, { recursive: true, mode: 0o700 });

      const args = [
        'serve',
        ...(isEmbeddedMode() ? ['--embedded'] : []),
        '--host-bundle-id',
        SUPERWAGIE_MACOS_BUNDLE_ID,
        '--socket',
        socketPath,
        '--frames-dir',
        framesDir,
      ];
      if (bin.configPath) {
        args.push('--config', bin.configPath);
      }

      const child = spawnImpl(bin.binaryPath, args, {
        env: buildRuntimeEnv(socketPath),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });

      daemonChild = child;
      daemonPid = child.pid || null;
      daemonStartedAt = new Date().toISOString();
      daemonOwned = true;

      child.stderr?.on?.('data', (chunk) => {
        const text = String(chunk || '').trim();
        if (text) {
          lastError = text.slice(-500);
        }
      });

      child.on('exit', () => {
        if (daemonChild === child) {
          daemonChild = null;
          daemonPid = null;
          daemonOwned = false;
        }
        if (mascotLoopTimer) {
          clearInterval(mascotLoopTimer);
          mascotLoopTimer = null;
        }
        if (voiceDrainTimer) {
          clearInterval(voiceDrainTimer);
          voiceDrainTimer = null;
        }
      });

      const deadline = Date.now() + 6_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (await canConnectEndpoint(socketPath, 150)) {
          ready = true;
          break;
        }
        await sleep(60);
      }
      if (!ready) {
        throw new Error(`SuperPilot daemon did not answer on ${directory}`);
      }

      cachedDoctorReport = null;
      cachedDoctorAt = 0;
      await pushActiveUniHubBinding();
      ensureMascotBackgroundLoop();
      if (!env.VITEST && env.NODE_ENV !== 'test' && env.SUPERPILOT_HUD_DISABLED !== '1') {
        await syncMascotHudState({
          visibleOverride: true,
          bubble: '咴~ 小傻犇领航员已就位！点我可展开快捷操作',
        }).catch(() => null);
      }
      lastError = null;
      onConfigChanged();
      return getStatus();
    })();

    try {
      return await startPromise;
    } finally {
      startPromise = null;
    }
  };

  const stopDaemon = async ({ onlyIfOwned = false } = {}) => {
    if (onlyIfOwned && !daemonOwned) return;
    abortAllInFlightActivity();
    voiceSessionEpoch += 1;
    voiceSessionStartedAt = null;
    cachedDoctorReport = null;
    cachedDoctorAt = 0;
    if (mascotLoopTimer) {
      clearInterval(mascotLoopTimer);
      mascotLoopTimer = null;
    }
    if (voiceDrainTimer) {
      clearInterval(voiceDrainTimer);
      voiceDrainTimer = null;
    }
    const { socketPath } = resolveEndpoint();
    if (await canConnectEndpoint(socketPath, 150)) {
      await rpcCall('pilot.shutdown', {}, 2_000).catch(() => null);
    }
    if (daemonChild) {
      try {
        daemonChild.kill('SIGTERM');
      } catch {}
      daemonChild = null;
      daemonPid = null;
      daemonOwned = false;
    }
    if (localTtsWorker) {
      try {
        localTtsWorker.shutdown();
      } catch {}
      localTtsWorker = null;
    }
    onConfigChanged();
  };

  const restartDaemon = async () => {
    await stopDaemon({ onlyIfOwned: false });
    return startDaemon();
  };

  const runDoctor = async () => {
    if (isEnterpriseMode({ env })) {
      const error = new Error('ENTERPRISE_MODE_SUPERPILOT_DISABLED');
      error.statusCode = 403;
      throw error;
    }
    const { socketPath } = resolveEndpoint();
    if (await canConnectEndpoint(socketPath, 150)) {
      const fresh = await rpcCall('pilot.doctor');
      cachedDoctorReport = fresh;
      cachedDoctorAt = Date.now();
      return fresh;
    }
    const bin = discoverBinary();
    if (!bin.found || !bin.binaryPath) {
      return { ok: false, error: 'binary_missing', probes: [] };
    }
    const args = ['doctor', '--json'];
    if (bin.configPath) {
      args.unshift('--config', bin.configPath);
    }
    const { stdout } = await execFileImpl(bin.binaryPath, args, {
      env: buildRuntimeEnv(socketPath),
      timeout: 8_000,
      windowsHide: true,
    });
    return JSON.parse(stdout);
  };

  const executeNormalized = (params = {}) => {
    const normalized = { ...params };
    if (normalized.delegate_workspace && normalized.instruction && !Array.isArray(normalized.commands)) {
      normalized.commands = [`delegate_workspace ${JSON.stringify(String(normalized.instruction))}`];
    } else if (normalized.instruction && !normalized.utterance) {
      normalized.utterance = String(normalized.instruction);
    }
    return rpcCall('pilot.execute', normalized);
  };

  const buildLocalScreenSummary = ({ frontmost, activeWindows, width, height, maskedWindows, prompt }) => {
    const frontLabel = frontmost
      ? `${frontmost.owner_name}${frontmost.window_title ? `（${frontmost.window_title}）` : ''}`
      : '桌面主屏幕';
    const uniqueApps = [...new Set((activeWindows || []).map((w) => w.owner_name).filter(Boolean))];
    const lines = [
      `当前主焦点窗口为 **${frontLabel}**，抓屏分辨率 ${width}×${height}${maskedWindows > 0 ? `（已自动涂黑保护 ${maskedWindows} 个密码/隐私窗口）` : '（未检测到需遮罩的隐私窗口）'}。`,
    ];
    if (uniqueApps.length > 0) {
      lines.push(`可见活跃应用共 ${activeWindows.length} 个窗口：${uniqueApps.slice(0, 6).join('、')}。`);
    }
    if (prompt && String(prompt).trim()) {
      lines.push(`可点击下方任意识别到的窗口标签直接触发屏幕透明圈点引导，或在连接 UniHub 视觉模型后进行深度图文问答。`);
    }
    return lines.join('\n');
  };

  const synthesizeUniHubSpeech = async (rawText) => {
    const clean = String(rawText || '').trim().slice(0, 240);
    if (!clean || typeof resolveUniHubBinding !== 'function') return null;
    const binding = await resolveUniHubBinding().catch(() => null);
    if (!binding) return null;
    const ttsBinding = binding.ttsBinding || null;
    const ttsModel = binding.ttsModel || ttsBinding?.model || 'qwen3-tts-flash';

    // 1. Official UniHub Product Credits Wallet (`managed-media` via `platformModelRuntime`)
    const platformRuntime = getPlatformModelRuntime?.();
    if (
      (ttsBinding?.protocol === 'managed-media' || isProductModelConfigured())
      && platformRuntime?.admitMediaTask
      && platformRuntime?.mediaDispatch
      && latestPlatformIdentity
      && platformRuntime.isMediaOperationConfigured?.(ttsModel, 'speech') === true
    ) {
      try {
        const admitted = await platformRuntime.admitMediaTask(latestPlatformIdentity, {
          model: { providerID: 'unihub', id: ttsModel },
        });
        const result = await platformRuntime.mediaDispatch({
          identity: latestPlatformIdentity,
          sessionID: admitted.sessionID,
          callID: managedAudioCallID(undefined, 'sp_tts'),
          model: ttsModel,
          operation: 'speech',
          inputs: { text: clean, voice: ttsBinding?.parameters?.voice || 'Cherry' },
        });
        if (result?.buffer?.length) {
          return {
            audioB64: Buffer.from(result.buffer).toString('base64'),
            mimeType: result.contentType || 'audio/wav',
            model: ttsModel,
          };
        }
      } catch {
        // Fall through to configured Account Key or offline fallback
      }
    }

    // 2. UniHub Account Key / LLMRouter configured TTS binding (`qwen3-tts-flash` Bailian or MiniMax)
    if (ttsBinding && (ttsBinding.protocol === 'minimax' || isBailianSpeechBinding(ttsBinding))) {
      try {
        const result = await generateConfiguredSpeech(ttsBinding, { text: clean }, { fetchImpl: fetchImpl || fetch });
        if (result?.buffer?.length) {
          return {
            audioB64: Buffer.from(result.buffer).toString('base64'),
            mimeType: result.contentType || 'audio/wav',
            model: ttsBinding.model || ttsModel,
          };
        }
      } catch {
        // Fall through
      }
    }

    // 3. UniHub Account Key / LLMRouter OpenAI-compatible TTS (`doubao-tts`) or Bailian `/native/bailian/audio/speech`
    if (typeof fetchImpl === 'function') {
      const activeKey = ttsBinding?.apiKey || binding.apiKey;
      const activeBase = String(ttsBinding?.baseUrl || binding.baseUrl || '').replace(/\/$/, '');
      if (activeKey && activeBase) {
        if (ttsBinding?.protocol === 'openai-compatible' && !isBailianSpeechBinding(ttsBinding)) {
          try {
            const res = await fetchImpl(`${activeBase}/audio/speech`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${activeKey}`,
              },
              signal: AbortSignal.timeout(8_000),
              body: JSON.stringify({
                model: ttsBinding.model || ttsModel,
                voice: ttsBinding?.parameters?.voice || 'alloy',
                input: clean,
              }),
            });
            if (res.ok) {
              const buf = Buffer.from(await res.arrayBuffer());
              if (buf.length > 44) {
                return {
                  audioB64: buf.toString('base64'),
                  mimeType: res.headers.get('content-type')?.split(';')[0] || 'audio/mpeg',
                  model: ttsBinding.model || ttsModel,
                };
              }
            }
          } catch {}
        } else {
          try {
            const bailianBinding = {
              protocol: 'openai-compatible',
              baseUrl: activeBase,
              apiKey: activeKey,
              model: 'qwen3-tts-flash',
              parameters: { speechOperation: 'bailian.audio.speech.create', voice: 'Cherry' },
            };
            const result = await generateConfiguredSpeech(bailianBinding, { text: clean }, { fetchImpl });
            if (result?.buffer?.length) {
              return {
                audioB64: Buffer.from(result.buffer).toString('base64'),
                mimeType: result.contentType || 'audio/wav',
                model: 'qwen3-tts-flash',
              };
            }
          } catch {}
        }
      }
    }

    return null;
  };

  const isSenseVoiceInstalledSync = () => {
    const svDir = path.join(speechModelsDir, SENSEVOICE_DIR_NAME);
    return (
      fs.existsSync(path.join(svDir, 'tokens.txt'))
      && (fs.existsSync(path.join(svDir, 'model.int8.onnx')) || fs.existsSync(path.join(svDir, 'model.onnx')))
    );
  };

  const ensureSenseVoiceInstalled = async () => {
    const svDir = path.join(speechModelsDir, SENSEVOICE_DIR_NAME);
    if (isSenseVoiceInstalledSync()) {
      await rpcCall('pilot.reload_local_asr', { model_dir: svDir }).catch(() => null);
      return svDir;
    }
    if (senseVoiceDownloading) return null;
    senseVoiceDownloading = true;
    senseVoiceProgress = 0;
    senseVoiceDownloadErr = null;
    try {
      const downloadsDir = path.join(speechModelsDir, '.downloads');
      const archivePath = path.join(downloadsDir, `${SENSEVOICE_DIR_NAME}.tar.bz2`);
      await fsPromises.mkdir(downloadsDir, { recursive: true });
      if (!fs.existsSync(archivePath)) {
        const res = await (fetchImpl || fetch)(SENSEVOICE_ARCHIVE_URL);
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const total = Number.parseInt(res.headers.get('content-length') || '', 10) || null;
        let loaded = 0;
        const tmpFile = `${archivePath}.tmp-${Date.now()}`;
        const nodeStream = Readable.fromWeb(res.body);
        nodeStream.on('data', (chunk) => {
          loaded += chunk.length;
          senseVoiceProgress = total ? Math.min(99, Math.round((loaded / total) * 100)) : null;
        });
        await pipeline(nodeStream, fs.createWriteStream(tmpFile));
        await fsPromises.rename(tmpFile, archivePath);
      }
      const staging = path.join(speechModelsDir, `.staging-sv-${Date.now()}`);
      await fsPromises.mkdir(staging, { recursive: true });
      try {
        await execFileImpl('tar', ['xf', archivePath, '-C', staging]);
        await fsPromises.rm(svDir, { recursive: true, force: true }).catch(() => {});
        await fsPromises.rename(path.join(staging, SENSEVOICE_DIR_NAME), svDir);
      } finally {
        await fsPromises.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
      senseVoiceProgress = 100;
      await rpcCall('pilot.reload_local_asr', { model_dir: svDir }).catch(() => null);
      return svDir;
    } catch (err) {
      senseVoiceDownloadErr = err?.message || String(err);
      return null;
    } finally {
      senseVoiceDownloading = false;
    }
  };

  const prepareLocalSpeechModels = async ({ target = 'all' } = {}) => {
    const wantTts = target === 'all' || target === 'tts';
    const wantAsr = target === 'all' || target === 'asr';
    if (wantTts && !kokoroDownloading) {
      kokoroDownloading = true;
      kokoroProgress = 0;
      kokoroDownloadErr = null;
      void ensureLocalTtsModel({
        modelsDir: speechModelsDir,
        modelId: KOKORO_TTS_MODEL_ID,
        onProgress: (loaded, total) => {
          kokoroProgress = total ? Math.min(99, Math.round((loaded / total) * 100)) : null;
        },
      })
        .then(() => {
          kokoroProgress = 100;
        })
        .catch((err) => {
          kokoroDownloadErr = err?.message || String(err);
        })
        .finally(() => {
          kokoroDownloading = false;
        });
    }
    if (wantAsr && !senseVoiceDownloading) {
      void ensureSenseVoiceInstalled();
    }
    return getStatus();
  };

  const setRoutingPolicy = async (input) => {
    const policy = typeof input === 'object' && input !== null ? input.policy : input;
    if (policy === 'local_first' || policy === 'cloud_only') {
      routingPolicy = policy;
    }
    return getStatus();
  };

  const synthesizeLocalKokoroIfReady = async (rawText) => {
    const clean = String(rawText || '').trim().slice(0, 240);
    if (!clean || routingPolicy !== 'local_first') return null;
    const installed = await isLocalTtsModelInstalled(speechModelsDir, KOKORO_TTS_MODEL_ID).catch(() => false);
    if (!installed) return null;
    try {
      if (!localTtsWorker) {
        localTtsWorker = new DictationWorkerClient();
      }
      const isMostlyEnglish = /^[\x00-\x7F\s.,!?'"-]+$/.test(clean);
      const res = await localTtsWorker.synthesizeSpeech({
        modelsDir: speechModelsDir,
        modelId: KOKORO_TTS_MODEL_ID,
        text: clean,
        speakerId: isMostlyEnglish ? 0 : 3,
        speed: 1.05,
      });
      if (res?.audio?.length > 44) {
        return {
          audioB64: Buffer.from(res.audio).toString('base64'),
          mimeType: res.format || 'audio/wav',
          source: 'local_kokoro',
        };
      }
    } catch {
      // Fall back seamlessly to UniHub TTS
    }
    return null;
  };

  const speakWithUniHubOrFallback = async (cleanText) => {
    // 1. Local-First Tier: 0-credit on-device `kokoro-multi-lang-v1_1` neural TTS if already installed
    const localSynth = await synthesizeLocalKokoroIfReady(cleanText).catch(() => null);
    if (localSynth?.audioB64) {
      await rpcCall('pilot.speak', {
        text: cleanText,
        audio_b64: localSynth.audioB64,
        audio_mime: localSynth.mimeType,
        caption: true,
      }).catch(() => null);
      return;
    }
    // 2. Cloud Escalation Tier: UniHub `qwen3-tts-flash` / `doubao-tts`
    const synth = await synthesizeUniHubSpeech(cleanText).catch(() => null);
    if (synth?.audioB64) {
      await rpcCall('pilot.speak', {
        text: cleanText,
        audio_b64: synth.audioB64,
        audio_mime: synth.mimeType,
        caption: true,
      }).catch(() => null);
      return;
    }
    // 3. Offline OS fallback
    await rpcCall('pilot.speak', { text: cleanText, caption: true }).catch(() => null);
  };

  const maybeSpeakReply = async (text, { viaVoice = false, force = false } = {}) => {
    const clean = String(text || '').trim();
    if (!clean || !ttsEnabledPref || env.VITEST || env.NODE_ENV === 'test') return;
    if (force || viaVoice || Boolean(voiceSessionStartedAt)) {
      rememberSpokenTts(clean);
      await speakWithUniHubOrFallback(clean);
    }
  };

  const completeUniHubMultimodal = async ({ messages, maxTokens = 420, temperature = 0.15, timeoutMs = 14_000 }) => {
    if (typeof resolveUniHubBinding !== 'function') return null;
    const binding = await resolveUniHubBinding().catch(() => null);
    if (!binding) return null;
    const model = (!binding.fastModel || /ocr/i.test(binding.fastModel)) ? 'qwen3-vl-plus' : binding.fastModel;
    const controller = new AbortController();
    inFlightAborts.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      // 1. Official UniHub Product Credits Wallet (`productModelProxy` SSE via `platformAccountRuntime`)
      const accountRuntime = getPlatformAccountRuntime?.();
      if (
        isProductModelConfigured()
        && accountRuntime?.proxyProductModel
        && latestPlatformIdentity
        && await accountRuntime.usesProductCreditWallet?.(latestPlatformIdentity).catch(() => false)
      ) {
        const actor = accountRuntime.actor(latestPlatformIdentity);
        if (actor?.billingAccountId) {
          const callId = `sp_vlm_${crypto.randomUUID().replace(/-/g, '')}`;
          const upstream = await accountRuntime.proxyProductModel(latestPlatformIdentity, {
            accountId: actor.billingAccountId,
            model,
            callId,
            operation: 'chat',
            signal: controller.signal,
            body: JSON.stringify({
              model,
              stream: true,
              max_tokens: maxTokens,
              temperature,
              messages,
            }),
          });
          if (upstream?.ok && upstream.body) {
            const reader = upstream.body.getReader();
            const decoder = new TextDecoder();
            let sseBuf = '';
            let assembled = '';
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                sseBuf += decoder.decode(value, { stream: true });
                let nl;
                while ((nl = sseBuf.indexOf('\n')) >= 0) {
                  const line = sseBuf.slice(0, nl).trim();
                  sseBuf = sseBuf.slice(nl + 1);
                  if (!line.startsWith('data:')) continue;
                  const dataStr = line.slice(5).trim();
                  if (!dataStr || dataStr === '[DONE]') continue;
                  try {
                    const evt = JSON.parse(dataStr);
                    const piece = evt?.choices?.[0]?.delta?.content;
                    if (typeof piece === 'string') assembled += piece;
                  } catch {}
                }
              }
            } finally {
              await reader.cancel().catch(() => {});
            }
            if (assembled.trim()) {
              return assembled.trim();
            }
          }
        }
      }

      // 2. UniHub Account Key / LLMRouter OpenAI-compatible `/chat/completions`
      if (!binding.baseUrl || !binding.apiKey || typeof fetchImpl !== 'function') return null;
      const url = `${String(binding.baseUrl).replace(/\/$/, '')}/chat/completions`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${binding.apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          messages,
        }),
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      const content = data?.choices?.[0]?.message?.content;
      return typeof content === 'string' && content.trim() ? content.trim() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlightAborts.delete(controller);
    }
  };

  const callUniHubMultimodalJson = async ({ systemPrompt, userParts, maxTokens = 420, timeoutMs = 14_000 }) => (
    completeUniHubMultimodal({
      maxTokens,
      temperature: 0.15,
      timeoutMs,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userParts },
      ],
    })
  );

  const locateElementOnScreenWithVlm = async ({
    queryText,
    inspected = null,
    includeReply = true,
    preferTargetWindow = false,
  } = {}) => {
    const cleanProbe = includeReply
      ? extractPointingTargetProbe(queryText)
      : String(queryText || '').replace(/（.*?）|\(.*?\)/g, '').trim();

    // Tier L0 (Local-First, 0 UniHub Credits):
    // L0-A (<15ms): Native `AXUIElement` Accessibility Tree
    // L0-B (~42ms): Native Apple `Vision.framework` ANE On-Device OCR (`VNRecognizeTextRequest`)
    // Automatically escalates to UniHub `qwen3-vl-plus` on pure icons, >=2 ambiguous duplicates, or `cloud_only` policy!
    if (routingPolicy === 'local_first' && !inspected && cleanProbe) {
      const fastAxSnap = await rpcCall('pilot.inspect_screen', {
        force: false,
        include_jpeg_b64: false,
        include_ax: true,
        prefer_target_window: preferTargetWindow,
      }).catch(() => null);
      const axHit = findDeterministicAxTarget(fastAxSnap?.ax_elements, cleanProbe);
      if (axHit) {
        const sw = Number(fastAxSnap?.display?.width || 1440);
        const sh = Number(fastAxSnap?.display?.height || 900);
        const cx = Math.round(Number(axHit.cx));
        const cy = Math.round(Number(axHit.cy));
        const nx = Math.round((cx / Math.max(1, sw)) * 1000);
        const ny = Math.round((cy / Math.max(1, sh)) * 1000);
        const label = String(axHit.label || cleanProbe || '目标控件').slice(0, 24);
        return {
          found: true,
          viaAx: true,
          viaLocalOcr: false,
          tierBadge: '⚡ 端侧 AX · 0 积分',
          usingBackgroundTarget: Boolean(fastAxSnap?.using_background_target),
          nx,
          ny,
          cx,
          cy,
          radius: Math.max(30, Math.min(110, Math.round(Math.max(axHit.w || 40, axHit.h || 40) * 0.7))),
          label,
          reply: `已通过端侧无障碍树精确定位「${label}」，需要我直接帮你点一下它吗？`,
          screenW: sw,
          screenH: sh,
        };
      }

      const ocrSnap = await rpcCall('pilot.inspect_screen', {
        force: true,
        include_jpeg_b64: false,
        include_ax: false,
        include_ocr: true,
        ocr_query: cleanProbe,
        prefer_target_window: preferTargetWindow,
      }).catch(() => null);
      const ocrMatch = findDeterministicOcrTarget(ocrSnap?.ocr_elements, cleanProbe);
      if (ocrMatch?.hit && !ocrMatch.ambiguous) {
        const hit = ocrMatch.hit;
        const sw = Number(ocrSnap?.display?.width || 1440);
        const sh = Number(ocrSnap?.display?.height || 900);
        const cx = Math.round(Number(hit.cx));
        const cy = Math.round(Number(hit.cy));
        const nx = Math.round((cx / Math.max(1, sw)) * 1000);
        const ny = Math.round((cy / Math.max(1, sh)) * 1000);
        const label = String(hit.text || cleanProbe || '目标文字').slice(0, 24);
        return {
          found: true,
          viaAx: false,
          viaLocalOcr: true,
          tierBadge: '⚡ 端侧 ANE-OCR · 0 积分',
          usingBackgroundTarget: Boolean(ocrSnap?.using_background_target),
          nx,
          ny,
          cx,
          cy,
          radius: Math.max(32, Math.min(115, Math.round(Math.max(hit.w || 44, hit.h || 32) * 0.65))),
          label,
          reply: `已通过端侧神经引擎 OCR 定位「${label}」，需要我直接帮你点一下它吗？`,
          screenW: sw,
          screenH: sh,
        };
      }
    }

    const snap = inspected || await rpcCall('pilot.inspect_screen', {
      force: true,
      use_prewarmed: !preferTargetWindow,
      include_jpeg_b64: true,
      include_ax: true,
      prefer_target_window: preferTargetWindow,
    }).catch(() => null);
    const jpegB64 = snap?.jpeg_b64;
    if (!jpegB64) return null;

    const screenW = Number(snap?.display?.width || 1440);
    const screenH = Number(snap?.display?.height || 900);
    const capX = Number(snap?.capture_bounds?.x || 0);
    const capY = Number(snap?.capture_bounds?.y || 0);
    const capW = Number(snap?.capture_bounds?.width || screenW);
    const capH = Number(snap?.capture_bounds?.height || screenH);
    const usingBg = Boolean(snap?.using_background_target);
    const wins = Array.isArray(snap?.active_windows) ? snap.active_windows : [];
    const axElements = Array.isArray(snap?.ax_elements) ? snap.ax_elements : [];
    const axTable = formatAxElementsTable(axElements, 65);
    const winSummary = wins
      .slice(0, 6)
      .map((w) => `${w.owner_name}${w.window_title ? `("${w.window_title}")` : ''} [${w.x},${w.y} ${w.width}x${w.height}]`)
      .join('; ');

    const schemaHint = includeReply
      ? '{"found":true,"ax_id":0,"point":[500,300],"radius":44,"label":"控件简短名称","reply":"1句简短口语中文说明位置"}；若画面中确实不存在该目标则输出 {"found":false,"reply":"简短说明当前屏幕未看到该目标"}。'
      : '{"found":true,"ax_id":0,"point":[500,300],"label":"控件简短名称"}；若不存在则输出 {"found":false}。直出JSON，无需解释。';

    const raw = await callUniHubMultimodalJson({
      systemPrompt:
        '你是犇马领航伴侣（SuperPilot）的“原生无障碍树 AX + 屏幕视觉”融合定位引擎。请在截图中精确定位用户询问或要求操作的 UI 控件。'
        + '若目标控件出现在【无障碍控件表】中，请优先填入对应的整数 "ax_id"（将获得操作系统级 100% 零误差坐标！），同时给出整张截图的 0..1000 归一化相对坐标 "point":[x, y]（若不在控件表中则设 "ax_id":0，仅靠 "point":[x, y] 定位）。'
        + '只输出严格 JSON，不要任何额外文字：'
        + schemaHint,
      userParts: [
        {
          type: 'text',
          text:
            `活跃窗口: ${winSummary || '无'}\n`
            + (usingBg && snap?.target_window ? `当前截图为后台无感目标窗口: ${snap.target_window.owner_name} [${capX},${capY} ${capW}x${capH}]\n` : '')
            + (axTable ? `【无障碍控件表(优先匹配 ax_id)】:\n${axTable}\n` : '')
            + `用户定位请求: ${queryText}`,
        },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpegB64}` } },
      ],
      maxTokens: includeReply ? 170 : 80,
      timeoutMs: 9_000,
    });
    const parsed = extractJsonFromText(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const resolved = parsed.found
      ? resolvePointWithAxSnap(parsed, axElements, capW, capH, capX, capY)
      : null;
    if (!parsed.found || !resolved) {
      return {
        found: false,
        reply: typeof parsed.reply === 'string' ? parsed.reply : null,
      };
    }
    const { nx, ny, cx, cy, viaAx } = resolved;
    const radius = Math.max(30, Math.min(130, Number(parsed.radius || 48)));
    const label = String(parsed.label || resolved.axElement?.label || '目标控件').slice(0, 24);
    const reply = String(parsed.reply || `已为你定位并圈出「${label}」，需要我直接帮你点一下它吗？`);
    return {
      found: true,
      viaAx,
      viaLocalOcr: false,
      tierBadge: `☁️ UniHub 升维 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
      usingBackgroundTarget: usingBg,
      nx,
      ny,
      cx,
      cy,
      radius,
      label,
      reply,
      screenW,
      screenH,
    };
  };

  const recallScreenMemoryWithVlm = async ({ prompt, viaVoice = false } = {}) => {
    const [recalled, current] = await Promise.all([
      rpcCall('pilot.recall_frames', { include_jpeg_b64: true, limit: 2 }).catch(() => null),
      rpcCall('pilot.inspect_screen', { force: true, use_prewarmed: true, include_jpeg_b64: true }).catch(() => null),
    ]);
    const snaps = Array.isArray(recalled?.recent_snapshots) ? recalled.recent_snapshots : [];
    const userParts = [
      {
        type: 'text',
        text: `对话上下文: ${conversationTurns.map((t) => `${t.role}:${t.text}`).join(' | ') || '无'}\n用户历史画面回溯提问: ${prompt}`,
      },
    ];
    if (snaps.length > 0 && snaps[0]?.jpeg_b64) {
      userParts.push({ type: 'text', text: '【历史环形帧库记录的较早屏幕画面】：' });
      userParts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${snaps[0].jpeg_b64}` } });
    }
    if (current?.jpeg_b64) {
      userParts.push({ type: 'text', text: '【当前实时屏幕画面】：' });
      userParts.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${current.jpeg_b64}` } });
    }
    const answer = await callUniHubMultimodalJson({
      systemPrompt: '你是犇马领航伴侣（SuperPilot）的 128K 计算机视觉记忆助手。请对比历史帧库画面与当前实时屏幕画面，用 2-4 句简洁准确的中文回答用户的回溯或对比问题。',
      userParts,
      maxTokens: 380,
    });
    const text = answer || (snaps.length > 0
      ? `已回溯环形帧库中的 ${recalled?.frames?.length || snaps.length} 帧历史画面记录。`
      : '当前历史帧库刚开始记录，开启看屏或语音伴侣后会自动保存屏幕状态变化供随时回看。');
    recordConversationTurn('assistant', text);
    pushFeedItem({
      kind: 'recognition',
      role: 'assistant',
      title: '128K 计算机记忆与历史画面回溯',
      tierBadge: `☁️ UniHub 升维 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
      text,
      thumbnailDataUrl: snaps[0]?.jpeg_b64 ? `data:image/jpeg;base64,${snaps[0].jpeg_b64}` : null,
    });
    await maybeSpeakReply(text, { viaVoice });
    return getStatus();
  };

  const isSelfOrProtectedIDE = (ownerName = '', goalText = '') => {
    const owner = String(ownerName || '').trim().toLowerCase();
    if (!owner) return false;
    const goalLower = String(goalText || '').toLowerCase();
    if (owner.includes('antigravity') && !goalLower.includes('antigravity')) {
      return true;
    }
    if ((owner.includes('犇马') || owner.includes('superwagie')) && !/(犇马|superwagie)/.test(goalLower)) {
      return true;
    }
    return false;
  };

  const runSkydiveClosedLoop = async ({ goal, viaVoice = false, maxSteps = 10 } = {}) => {
    const myRunToken = ++activeLoopToken;
    const executedHistory = [];
    const workingMemoryNotes = [];
    let announcedPlan = false;
    let finalSummary = '';
    let reachedDone = false;
    let prevStepWasClick = false;
    let prevClickCoords = '';
    const isStatusVerificationQuestion =
      /(?:了吗|了没|好了吗|好了没|成功了吗|搞定了吗|建好了吗|打开了吗)[？?。！!呀啊呢]*$/.test(goal);
    const isCreateNoteOrDocGoal =
      !isStatusVerificationQuestion
      && /(新建|创建|先建|建一个|建个|写篇|记个).*(?:笔记|文章|文档|页面)/.test(goal);
    const isCompoundGoal = isCompoundOrReasoningGoal(goal);
    const effectiveMaxSteps = Math.max(maxSteps, isCompoundGoal ? 12 : 8);

    const runPreCreateYoudaoCleanup = async () => {
      if (!isCreateNoteOrDocGoal) return;
      const preSnap = await rpcCall('pilot.inspect_screen', {
        force: false,
        include_jpeg_b64: false,
        include_ax: true,
        prefer_target_window: true,
      }).catch(() => null);
      const preOwner = String(
        preSnap?.target_window?.owner_name || preSnap?.frontmost_window?.owner_name || '',
      );
      if (/有道/.test(preOwner) && Array.isArray(preSnap?.ax_elements)) {
        const searchField = preSnap.ax_elements.find(
          (e) => e.label === '搜索' && String(e.value || '').trim().length > 0,
        );
        const clearEl = preSnap.ax_elements.find((e) => e.label === '清空');
        if (searchField && clearEl) {
          await executeNormalized({
            commands: [`click ${Math.round(clearEl.cx)} ${Math.round(clearEl.cy)} left`],
            deterministic_only: true,
          }).catch(() => null);
          executedHistory.push('0.清空左侧搜索框过滤(ok)');
          await sleep(420);
        }
        const refreshedSnap = await rpcCall('pilot.inspect_screen', {
          force: false,
          include_jpeg_b64: false,
          include_ax: true,
          prefer_target_window: true,
        }).catch(() => null);
        const axNow = Array.isArray(refreshedSnap?.ax_elements) ? refreshedSnap.ax_elements : [];
        const allNotesCrumb = axNow.find(
          (e) => e.label === '全部笔记' && Number(e.cy) < 155 && Number(e.cx) > 620,
        );
        if (allNotesCrumb) {
          await executeNormalized({
            commands: [`click ${Math.round(allNotesCrumb.cx)} ${Math.round(allNotesCrumb.cy)} left`],
            deterministic_only: true,
          }).catch(() => null);
          executedHistory.push('0.点击顶部全部笔记面包屑回到新建列表(ok)');
          await sleep(480);
        }
      }
    };

    try {
      const initStatus = await rpcCall('pilot.status').catch(() => null);
      const currentMode = initStatus?.mode || 'smart_hybrid';
      const initialTakeoverEpoch = Number(initStatus?.human_takeover?.epoch || 0);

      if (isCreateNoteOrDocGoal && currentMode !== 'guide' && currentMode !== 'dry_run') {
        await runPreCreateYoudaoCleanup();
      }

      for (let step = 1; step <= effectiveMaxSteps; step += 1) {
        if (myRunToken !== activeLoopToken) {
          break;
        }
        if (step > 1) {
          const stCheck = await rpcCall('pilot.status').catch(() => null);
          if (Number(stCheck?.human_takeover?.epoch || 0) > initialTakeoverEpoch) {
            finalSummary = '检测到你正在操作键鼠，小傻犇已自动礼让并停止后续步骤。';
            reachedDone = true;
            pushFeedItem({
              kind: 'action',
              role: 'assistant',
              lane: '人机鼠标自动礼让',
              ok: true,
              text: finalSummary,
            });
            break;
          }
        }
        activeLoopStepText = `模型思考执行第 ${step}/${effectiveMaxSteps} 步…`;
        await syncMascotHudState({ liveStatus: initStatus }).catch(() => null);

        const snap = await rpcCall('pilot.inspect_screen', {
          force: true,
          use_prewarmed: step === 1 && !isCreateNoteOrDocGoal && !isCompoundGoal,
          include_jpeg_b64: true,
          include_ax: true,
          include_ocr: routingPolicy === 'local_first',
          prefer_target_window: currentMode !== 'guide',
        }).catch(() => null);
        if (!snap?.jpeg_b64 || myRunToken !== activeLoopToken) break;

        if (step > 1 && prevStepWasClick) {
          const diffRatio = Number(snap?.outcome?.raw_changed_ratio ?? 1);
          if (diffRatio < 0.002) {
            executedHistory.push(`⚠️[上一步点击${prevClickCoords}后画面无变化(0%)，未点中有效按钮或弹窗控件不在无障碍表中，严禁原地重复点击或误填无关 ax_id，请改设 "ax_id":0 并用精准视觉坐标 "point":[x,y] 或 OCR 坐标点击目标！]`);
          }
          prevStepWasClick = false;
        }

        const screenW = Number(snap?.display?.width || 1440);
        const screenH = Number(snap?.display?.height || 900);
        const capX = Number(snap?.capture_bounds?.x || 0);
        const capY = Number(snap?.capture_bounds?.y || 0);
        const capW = Number(snap?.capture_bounds?.width || screenW);
        const capH = Number(snap?.capture_bounds?.height || screenH);
        const usingBgTarget = Boolean(snap?.using_background_target);
        const suppressBgHudCursor = usingBgTarget || currentMode === 'background';
        const wins = Array.isArray(snap?.active_windows) ? snap.active_windows : [];
        const axElements = Array.isArray(snap?.ax_elements) ? snap.ax_elements : [];
        const ocrElements = Array.isArray(snap?.ocr_elements) ? snap.ocr_elements : [];
        const axTable = formatAxElementsTable(axElements, 75);
        const ocrHintLines = ocrElements
          .filter((el) => {
            const t = String(el?.text || '').trim();
            return t.length >= 1 && t.length <= 36 && Number(el?.confidence ?? 0) >= 0.5;
          })
          .slice(0, 24)
          .map((el) => {
            const nx = Math.max(0, Math.min(1000, Math.round(((Number(el.cx) - capX) / Math.max(1, capW)) * 1000)));
            const ny = Math.max(0, Math.min(1000, Math.round(((Number(el.cy) - capY) / Math.max(1, capH)) * 1000)));
            return `"${String(el.text).slice(0, 26)}" -> point:[${nx},${ny}] @(${Math.round(el.cx)},${Math.round(el.cy)})`;
          })
          .join('\n');
        const frontOwner = String(snap?.frontmost_window?.owner_name || wins[0]?.owner_name || '');
        const targetWin = snap?.target_window || snap?.frontmost_window || wins[0] || null;
        const activeTargetOwner = String(targetWin?.owner_name || frontOwner);
        if (activeTargetOwner && !isSelfOrProtectedIDE(activeTargetOwner, '')) {
          lastTargetAppName = activeTargetOwner;
        }
        const winSummary = wins
          .slice(0, 7)
          .map((w) => `${w.owner_name}${w.window_title ? `("${w.window_title}")` : ''} [${w.x},${w.y} ${w.width}x${w.height}]`)
          .join('; ');

        const rawPlan = await callUniHubMultimodalJson({
          systemPrompt:
            '你是犇马领航伴侣（SuperPilot）的通用桌面与浏览器自主规划智能体（System-2 Multimodal ReAct Brain）。用户的指令千变万化，绝不能靠死记硬背，你必须先理解用户的完整意图，把任务拆解成清晰的动作序列，结合【实时截图 + 无障碍树 AX + 端侧 ANE-OCR 文字坐标 + 已执行步骤 + 跨步记忆便签】一步步推进并视觉校验最终结果！\n'
            + '请只输出严格合法 JSON（不要代码块或多余文字）：\n'
            + '{"intent":"execute|answer|ignore_ambient","thought":"当前画面观察与推理判断","plan_steps":["1. ...","2. ..."],"memory_note":"需要跨窗口记住的读取信息（如网页标题/计算结果，无则留空）","done":false,"step_label":"本步动作简述","actions":[{"type":"click_and_type|triple_click_and_type|open_app|activate_app|open_url|click|double_click|right_click|type|press|scroll|point|wait|none","ax_id":0,"point":[500,300],"name":"","url":"","text":"","replace_line":false,"press_enter":false,"keys":"","direction":"down","amount":5}],"reply":"完成后给用户的自然口语汇报（含所查询/计算的具体答案）"}\n'
            + '核心思考与执行准则：\n'
            + '1. 【意图拆解与完成判定】：仔细阅读【用户目标】里的每一个子要求（例如：打开A看信息 -> 打开B新建 -> 写标题 -> 写多行正文 -> 保存，或打开计算器算算式 -> 读结果告诉用户）。只有当**所有子要求都已实际执行，且在最新截图/AX表中亲眼确认结果无误**时，才能设 "done":true（此时设 "actions":[{"type":"none"}] 并在 "reply" 中完整汇报结果）！凡是刚执行完打开应用、跳转网页、点击弹窗、输入或计算动作，还未看到执行后的新画面确认时，一律设 "done":false！\n'
            + '2. 【跨应用工作记忆】：若用户要求从当前页面/应用读取某信息（如大标题、数字、文本）再去另一个应用使用，必须在看到该信息时立即写入 "memory_note"（例如 "网页大标题=Example Domain"），后续切换窗口后直接从【跨步记忆便签】取用！\n'
            + '3. 【控件定位与单步连贯动作 actions】：\n'
            + '   - 若控件确切在【无障碍控件表】且位置吻合，填整数 "ax_id":编号；若目标（如弹窗菜单项“普通笔记”或网页无标签元素）不在表中，**必须设 "ax_id":0** 并参考【端侧 ANE-OCR 坐标】或截图 0..1000 归一化坐标填 "point":[x,y]！\n'
            + '   - 当同一窗口内多个目标控件**已经在当前画面全部可见**（例如空白笔记已打开，要依次写标题、写多行正文、按 cmd+s 保存；或计算器已打开，依次点击/按键全部清除、数字、乘号、数字、等于），可在 "actions" 数组中一次给出 1~10 个连贯动作（如：[{"type":"triple_click_and_type","ax_id":标题id,"text":"标题内容"},{"type":"click_and_type","ax_id":0,"point":[520,350],"text":"第一行","press_enter":true},{"type":"type","text":"第二行"},{"type":"press","keys":"cmd+s"}]），一次性连贯完成！注意：在有道云笔记空白页中，value 含“无标题笔记”的 TextField 即为标题框（填其 ax_id），其正下方的正文区不在 AX 表中（必须设 "ax_id":0，point 横坐标取 480~560 居中偏左区域、纵坐标取 340~380，切勿点顶部 y<160 或右侧边缘 x>850）！\n'
            + '   - 替换单行默认占位标题（如“无标题笔记(1)”）时，使用 "type":"triple_click_and_type"（或 "replace_line":true），切勿使用 cmd+a！\n'
            + '   - 凡涉及切换窗口/打开应用(open_app/activate_app)、打开网址(open_url)、或点击会弹出子菜单的按钮（如点击“+”新建），本轮 "actions" **只放这 1 个动作**并设 "done":false，等下一轮看到新画面后再操作下一步！\n'
            + '4. 【新建笔记零数据抹除铁律】：当用户要求“新建笔记/新建文档”时，严禁发送 cmd+a / backspace / delete 清空已有旧笔记冒充新建！在有道云笔记中：若未见“+”号（处于单篇全屏或有搜索词），先点顶部“全部笔记”面包屑或搜索框清空；见到搜索框旁“+”新建按钮则点“+”；画面已弹出“普通笔记”菜单时**绝不可再点“+”**，直接点菜单里的“普通笔记”（设 "ax_id":0，用 OCR/视觉坐标）！\n'
            + '5. 【计算器与通用软件技巧】：操作 macOS 计算器(Calculator)时，将其打开到前台后，既可点击无障碍表中的数字/运算符按钮（"乘"、"加"、"等于"），也可依次发送 press 按键（如 "escape" 清零，或逐个数字/"*"/"+"/"-"/"/"/"return"），下一轮从截图或无障碍表读取显示屏结果并在 "reply" 汇报。\n'
            + '6. 若 viaVoice=true 且明显是与第三方旁人闲聊（非对助手下指令或提问），设 "intent":"ignore_ambient", "done":true, "actions":[{"type":"none"}]。严禁擅自发送 cmd+w / cmd+q / cmd+tab / cmd+space，严禁未点名向 Antigravity / 犇马 输入文字！',
          userParts: [
            {
              type: 'text',
              text:
                `输入来源: ${viaVoice ? 'viaVoice=true' : 'viaVoice=false'} | 模式: ${currentMode}\n`
                + `最近对话: ${conversationTurns.slice(-4).map((t) => `${t.role}:${t.text}`).join(' | ') || '无'}\n`
                + `最近操作应用: ${lastTargetAppName || '无'} | 上次定位: ${lastGroundedTarget ? `${lastGroundedTarget.label}@[${lastGroundedTarget.nx},${lastGroundedTarget.ny}]` : '无'}\n`
                + `跨步记忆便签: ${workingMemoryNotes.join(' | ') || '无'}\n`
                + `前台可见窗口: ${winSummary || '无'}\n`
                + (usingBgTarget && targetWin ? `【当前后台无感绑定目标窗口】: ${targetWin.owner_name}${targetWin.window_title ? `("${targetWin.window_title}")` : ''} [${capX},${capY} ${capW}x${capH}]\n` : '')
                + (ocrHintLines ? `【端侧 ANE-OCR 屏幕文字精确坐标】:\n${ocrHintLines}\n` : '')
                + (axTable ? `【目标窗口无障碍控件表(仅当目标确切在表中时填 ax_id，否则填 0)】:\n${axTable}\n` : '')
                + `已执行步骤: ${executedHistory.join(' -> ') || '无（第1步）'}\n`
                + `用户目标: ${goal}`,
            },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${snap.jpeg_b64}` } },
          ],
          maxTokens: 480,
          timeoutMs: 12_000,
        });

        if (myRunToken !== activeLoopToken) break;
        const plan = extractJsonFromText(rawPlan);
        if (!plan || typeof plan !== 'object') break;

        if (viaVoice && step === 1 && String(plan.intent || '').toLowerCase() === 'ignore_ambient') {
          return { handled: false, ignoredAmbient: true };
        }

        if (typeof plan.memory_note === 'string' && plan.memory_note.trim()) {
          const note = plan.memory_note.trim().slice(0, 140);
          if (!workingMemoryNotes.includes(note)) {
            workingMemoryNotes.push(note);
          }
        }

        if (
          !announcedPlan
          && step === 1
          && (Array.isArray(plan.plan_steps) && plan.plan_steps.length >= 2 || (isCompoundGoal && plan.thought))
        ) {
          announcedPlan = true;
          const stepsList = Array.isArray(plan.plan_steps) && plan.plan_steps.length > 0
            ? plan.plan_steps.map((s) => String(s).trim()).filter(Boolean).join('\n')
            : '';
          const thoughtHdr = String(plan.thought || '').trim();
          pushFeedItem({
            kind: 'action',
            role: 'assistant',
            lane: '🧠 模型意图理解与动作拆解',
            tierBadge: `☁️ UniHub 规划 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
            ok: true,
            text: [thoughtHdr, stepsList].filter(Boolean).join('\n'),
          });
        }

        const rawActions = Array.isArray(plan.actions) && plan.actions.length > 0
          ? plan.actions.slice(0, 10)
          : (plan.action && typeof plan.action === 'object' ? [plan.action] : [{ type: 'none' }]);

        let mutatedUiThisTurn = false;
        let stoppedLoopEarly = false;
        let lastActTypeThisTurn = 'none';

        for (let aIdx = 0; aIdx < rawActions.length; aIdx += 1) {
          const act = (rawActions[aIdx] && typeof rawActions[aIdx] === 'object') ? rawActions[aIdx] : { type: 'none' };
          let actType = String(act.type || 'none').toLowerCase();
          if (actType === 'web_open') actType = 'open_url';
          if (actType === 'click' && typeof act.text === 'string' && act.text.trim().length > 0) {
            actType = act.replace_line ? 'triple_click_and_type' : 'click_and_type';
          }
          if (actType === 'click_and_type' && act.replace_line) {
            actType = 'triple_click_and_type';
          }
          lastActTypeThisTurn = actType;
          const stepLabel = String(
            (rawActions.length > 1 && act.step_label)
              ? act.step_label
              : (plan.step_label || plan.thought || actType),
          ).slice(0, 42);

          if (actType === 'none') continue;

          const destructiveCheck = isUnrequestedDestructiveAction({
            goal,
            actType,
            keys: act.keys,
            stepLabel,
            thought: plan.thought,
          });
          if (destructiveCheck.blocked) {
            finalSummary = destructiveCheck.reason;
            pushFeedItem({
              kind: 'action',
              role: 'assistant',
              lane: '数据防抹除安全护栏',
              ok: false,
              text: finalSummary,
            });
            stoppedLoopEarly = true;
            break;
          }

          let resolvedPt = resolvePointWithAxSnap(act, axElements, capW, capH, capX, capY) || {
            cx: Math.round(capX + 0.5 * capW),
            cy: Math.round(capY + 0.5 * capH),
            nx: 500,
            ny: 500,
            viaAx: false,
          };

          // Sub-pixel ANE-OCR snap for non-AX popup items (such as Youdao Note's "普通笔记" React portal):
          if (
            !resolvedPt.viaAx
            && ocrElements.length > 0
            && ['click', 'double_click'].includes(actType)
          ) {
            const metaHint = `${stepLabel} ${plan.thought || ''}`;
            for (const kw of ['普通笔记', '空白笔记', '空白文档', '新建笔记', 'Markdown']) {
              if (metaHint.includes(kw)) {
                const ocrRes = findDeterministicOcrTarget(ocrElements, kw);
                if (ocrRes?.hit && !ocrRes.ambiguous) {
                  const ocrCx = Math.round(Number(ocrRes.hit.cx));
                  const ocrCy = Math.round(Number(ocrRes.hit.cy));
                  resolvedPt = {
                    found: true,
                    viaAx: false,
                    cx: ocrCx,
                    cy: ocrCy,
                    nx: Math.max(0, Math.min(1000, Math.round(((ocrCx - capX) / Math.max(1, capW)) * 1000))),
                    ny: Math.max(0, Math.min(1000, Math.round(((ocrCy - capY) / Math.max(1, capH)) * 1000))),
                  };
                  break;
                }
              }
            }
          }

          const { nx, ny, cx: px, cy: py, viaAx } = resolvedPt;
          if (['click', 'double_click'].includes(actType)) {
            prevStepWasClick = true;
            prevClickCoords = `${viaAx ? `[AX#${act.ax_id}]` : ''}@(${px},${py})`;
          }

          // Hard guard: never autonomously type or press Enter into Antigravity / SuperWagie unless explicitly asked!
          if (
            (actType === 'type' || actType === 'click_and_type' || actType === 'triple_click_and_type' || (actType === 'press' && /enter|return/i.test(String(act.keys || ''))))
            && isSelfOrProtectedIDE(activeTargetOwner, goal)
          ) {
            finalSummary = `检测到当前目标窗口位于开发环境「${activeTargetOwner}」，为防止误注入消息已停止自动键入；如需在此窗口输入请明确点名。`;
            pushFeedItem({
              kind: 'action',
              role: 'assistant',
              lane: '焦点防误触保护',
              ok: false,
              text: finalSummary,
            });
            stoppedLoopEarly = true;
            break;
          }

          // In Guide mode (`画笔教学`), convert mutating GUI actions into visual step-by-step teaching overlays!
          if (currentMode === 'guide' && ['click', 'click_and_type', 'triple_click_and_type', 'double_click', 'right_click', 'type', 'press'].includes(actType)) {
            await rpcCall('pilot.hud_draw', {
              op: 'cursor',
              x: px,
              y: py,
              label: `教学步骤：${stepLabel}`,
              ripple: true,
              ttl_ms: 6500,
            }).catch(() => null);
            await rpcCall('pilot.hud_draw', {
              op: 'circle',
              x: px,
              y: py,
              radius: 52,
              label: stepLabel,
              ttl_ms: 6500,
            }).catch(() => null);
            lastGroundedTarget = { x: px, y: py, nx, ny, label: stepLabel, at: Date.now() };
            finalSummary = plan.reply || `画笔教学引导：请在屏幕高亮处执行「${stepLabel}」。`;
            pushFeedItem({
              kind: 'action',
              role: 'assistant',
              lane: 'AppKit 画笔教学模式',
              ok: true,
              text: finalSummary,
            });
            stoppedLoopEarly = true;
            break;
          }

          if ((actType === 'click_and_type' || actType === 'triple_click_and_type') && typeof act.text === 'string' && act.text.length > 0) {
            mutatedUiThisTurn = true;
            // Auto-upgrade single-line default placeholder ("无标题笔记(1)") to `triple_click` so title is cleanly replaced!
            const matchedAx = Number.isInteger(Number(act.ax_id)) && Number(act.ax_id) > 0
              ? axElements.find((e) => Number(e.id) === Number(act.ax_id))
              : axElements.find((e) => Math.hypot(Number(e.cx) - px, Number(e.cy) - py) <= 28 && Number(e.h || 0) <= 72);
            const curAxVal = String(matchedAx?.value || matchedAx?.label || '').trim();
            const shouldTripleClick =
              actType === 'triple_click_and_type'
              || Boolean(act.replace_line)
              || /^(?:无标题(?:笔记|文档)?(?:\(\d+\))?|Untitled(?:\s*\d+)?)$/i.test(curAxVal);
            const safeClickX = shouldTripleClick && matchedAx?.x !== undefined
              ? Math.round(Math.min(px, Number(matchedAx.x) + 110))
              : px;

            lastGroundedTarget = {
              x: safeClickX,
              y: py,
              nx,
              ny,
              label: stepLabel,
              ownerName: activeTargetOwner,
              isInputTarget: true,
              at: Date.now(),
            };
            if (!suppressBgHudCursor) {
              await rpcCall('pilot.hud_draw', { op: 'cursor', x: safeClickX, y: py, label: stepLabel, ripple: true, ttl_ms: 3400 }).catch(() => null);
            }
            const focusClickCmd = shouldTripleClick
              ? `triple_click ${safeClickX} ${py}`
              : `click ${safeClickX} ${py} left`;
            await executeNormalized({ commands: [focusClickCmd], deterministic_only: true });
            await sleep(200);
            const typeRep = await executeNormalized({
              commands: [`type ${JSON.stringify(act.text)}`],
              deterministic_only: true,
            });
            if (act.press_enter) {
              await sleep(90);
              await executeNormalized({ commands: ['press return'], deterministic_only: true });
            }
            const out = typeRep?.outcomes?.[0];
            executedHistory.push(`${step}.${stepLabel}(${out?.ok ? 'ok' : 'err'})`);
            pushFeedItem({
              kind: 'action',
              role: 'assistant',
              lane: `Skydive 闭环执行 · 第 ${step} 步`,
              tierBadge: `☁️ UniHub 升维 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
              ok: Boolean(out?.ok ?? true),
              text: `${stepLabel}（已在 (${safeClickX}, ${py}) ${shouldTripleClick ? '替换' : '聚焦并'}输入「${act.text.slice(0, 32)}」${act.press_enter ? ' + 回车' : ''}）`,
            });
          } else {
            let dslCmd = null;
            if (actType === 'open_app' && act.name) {
              dslCmd = `open_app ${JSON.stringify(String(act.name))}`;
            } else if ((actType === 'activate_app' || actType === 'focus_app') && act.name) {
              dslCmd = `activate_app ${JSON.stringify(String(act.name))}`;
            } else if (actType === 'open_url' && act.url) {
              const resolvedUrl = resolveSpokenUrlTarget(String(act.url)) || String(act.url).trim();
              dslCmd = `web_open ${JSON.stringify(resolvedUrl)}`;
            } else if (actType === 'click') {
              lastGroundedTarget = { x: px, y: py, nx, ny, label: stepLabel, ownerName: activeTargetOwner, at: Date.now() };
              if (!suppressBgHudCursor) {
                await rpcCall('pilot.hud_draw', { op: 'cursor', x: px, y: py, label: stepLabel, ripple: true, ttl_ms: 3800 }).catch(() => null);
              }
              dslCmd = `click ${px} ${py} left`;
            } else if (actType === 'double_click') {
              lastGroundedTarget = { x: px, y: py, nx, ny, label: stepLabel, ownerName: activeTargetOwner, at: Date.now() };
              if (!suppressBgHudCursor) {
                await rpcCall('pilot.hud_draw', { op: 'cursor', x: px, y: py, label: stepLabel, ripple: true, ttl_ms: 3800 }).catch(() => null);
              }
              dslCmd = `double_click ${px} ${py}`;
            } else if (actType === 'triple_click') {
              lastGroundedTarget = { x: px, y: py, nx, ny, label: stepLabel, ownerName: activeTargetOwner, at: Date.now() };
              dslCmd = `triple_click ${px} ${py}`;
            } else if (actType === 'right_click') {
              if (!suppressBgHudCursor) {
                await rpcCall('pilot.hud_draw', { op: 'cursor', x: px, y: py, label: stepLabel, ripple: true, ttl_ms: 3800 }).catch(() => null);
              }
              dslCmd = `click ${px} ${py} right`;
            } else if (actType === 'type' && typeof act.text === 'string' && act.text.length > 0) {
              dslCmd = `type ${JSON.stringify(act.text)}`;
            } else if (actType === 'press' && act.keys) {
              const normKeys = Array.isArray(act.keys) ? act.keys.join('+') : String(act.keys).replace(/\s+/g, '');
              if (/^(?:cmd\+tab|cmd\+shift\+tab|cmd\+space)$/i.test(normKeys) && !/(spotlight|切换应用|cmd\+tab|cmd\+space)/i.test(goal)) {
                dslCmd = null;
              } else {
                dslCmd = `press ${normKeys}`;
              }
            } else if (actType === 'scroll') {
              const amt = Math.max(1, Math.min(20, Number(act.amount || 5)));
              const dy = String(act.direction || 'down').toLowerCase() === 'up' ? amt : -amt;
              if (!suppressBgHudCursor) {
                await rpcCall('pilot.hud_draw', { op: 'cursor', x: px, y: py, label: stepLabel, ripple: true, ttl_ms: 2800 }).catch(() => null);
              }
              dslCmd = `scroll ${px} ${py} 0 ${dy}`;
            } else if (actType === 'point') {
              lastGroundedTarget = { x: px, y: py, nx, ny, label: act.text || stepLabel, at: Date.now() };
              await rpcCall('pilot.hud_draw', { op: 'cursor', x: px, y: py, label: act.text || stepLabel, ripple: true, ttl_ms: 6500 }).catch(() => null);
              await rpcCall('pilot.hud_draw', { op: 'circle', x: px, y: py, radius: 50, label: act.text || stepLabel, ttl_ms: 6500 }).catch(() => null);
              finalSummary = plan.reply || `已在屏幕 (${px}, ${py}) 为你指出「${act.text || stepLabel}」。`;
              pushFeedItem({
                kind: 'action',
                role: 'assistant',
                lane: 'Skydive 视觉指点引导',
                ok: true,
                text: finalSummary,
              });
              stoppedLoopEarly = true;
              break;
            } else if (actType === 'wait') {
              await sleep(Math.max(200, Math.min(2000, Number(act.ms || 500))));
            }

            if (dslCmd) {
              mutatedUiThisTurn = true;
              const rep = await executeNormalized({ commands: [dslCmd], deterministic_only: true });
              if (actType === 'type' && act.press_enter) {
                await sleep(90);
                await executeNormalized({ commands: ['press return'], deterministic_only: true });
              }
              if (rep?.blocked_approval_ticket) {
                const ticketId = rep.blocked_approval_ticket;
                const approvalNote = (rep?.notifications || []).find((n) => n?.event === 'approval_required');
                pendingApprovals.set(ticketId, { execParams: { commands: [dslCmd], deterministic_only: true }, clean: `${stepLabel} (${dslCmd})` });
                pushFeedItem({
                  kind: 'approval',
                  role: 'assistant',
                  lane: 'SafetyGate 高危操作护栏',
                  ticketId,
                  approvalState: 'pending',
                  text: `闭环第 ${step} 步检测到需确认的系统动作「${stepLabel}」（${approvalNote?.summary || dslCmd}），票据有效期 30 秒，请确认是否批准放行？`,
                });
                return { handled: true, ignoredAmbient: false };
              }
              const out = rep?.outcomes?.[0];
              if (out?.ok && (actType === 'open_app' || actType === 'activate_app' || actType === 'focus_app')) {
                rememberTargetAppFromDetail(out?.detail, act.name);
                if (/有道/.test(String(act.name || '')) && isCreateNoteOrDocGoal && currentMode !== 'guide' && currentMode !== 'dry_run') {
                  await sleep(450);
                  await runPreCreateYoudaoCleanup();
                }
              }
              if (String(out?.detail || '').includes('human_mouse_busy')) {
                finalSummary = '检测到你正在移动鼠标，小傻犇已自动礼让暂停点击，不与你争抢光标。';
                pushFeedItem({
                  kind: 'action',
                  role: 'assistant',
                  lane: '人机鼠标自动礼让',
                  ok: true,
                  text: finalSummary,
                });
                stoppedLoopEarly = true;
                break;
              }
              executedHistory.push(`${step}.${stepLabel}(${out?.ok ? 'ok' : 'err'})`);
              pushFeedItem({
                kind: 'action',
                role: 'assistant',
                lane: `Skydive 闭环执行 · 第 ${step} 步`,
                tierBadge: `☁️ UniHub 升维 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
                ok: Boolean(out?.ok ?? true),
                text: `${stepLabel}${out?.detail ? `（${out.detail}）` : ''}`,
              });
            }
          }

          // After any window/app/URL transition action, stop the current macro-batch so the next step
          // captures a brand-new screenshot + AX + OCR of the transitioned UI before acting further!
          if (['open_app', 'activate_app', 'focus_app', 'open_url'].includes(actType)) {
            if (actType === 'open_url') {
              await sleep(950);
            }
            break;
          }
          if (aIdx + 1 < rawActions.length) {
            await sleep(110);
          }
        }

        if (stoppedLoopEarly) {
          break;
        }

        // Never allow premature blind `done: true` on the same turn that just performed a UI transition or
        // calculation/creation mutation — require one post-action visual observation turn to verify the screen!
        const needsPostActionVisualVerify =
          step < effectiveMaxSteps
          && mutatedUiThisTurn
          && (
            isCreateNoteOrDocGoal
            || isCompoundGoal
            || ['open_app', 'activate_app', 'focus_app', 'open_url', 'click', 'double_click'].includes(lastActTypeThisTurn)
          );

        if (plan.done && !needsPostActionVisualVerify) {
          reachedDone = true;
          finalSummary = String(plan.reply || '').trim();
          if (finalSummary) {
            pushFeedItem({
              kind: String(plan.intent || '') === 'answer' ? 'recognition' : 'action',
              role: 'assistant',
              title: String(plan.intent || '') === 'answer' ? 'UniHub 多模态视觉回答' : undefined,
              lane: 'Skydive 闭环校验完成',
              tierBadge: `☁️ UniHub 升维 · ${lastResolvedUniHubMeta?.fastModel || 'qwen3-vl-plus'}`,
              ok: true,
              text: finalSummary,
            });
          }
          break;
        }

        await sleep(480);
      }

      if (finalSummary) {
        recordConversationTurn('assistant', finalSummary);
        void maybeSpeakReply(finalSummary, { viaVoice });
      } else if (executedHistory.length > 0) {
        const fallbackDone = reachedDone
          ? `已完成 ${executedHistory.length} 步桌面操控。`
          : `已尝试执行 ${executedHistory.length} 步（${executedHistory[executedHistory.length - 1]}），尚未确认最终完成态，请查看当前窗口或继续口述下一步。`;
        recordConversationTurn('assistant', fallbackDone);
        void maybeSpeakReply(
          reachedDone ? fallbackDone : '已尝试执行操作，请看下当前界面是否已就绪。',
          { viaVoice },
        );
      }
      return {
        handled: executedHistory.length > 0 || Boolean(finalSummary),
        ignoredAmbient: false,
      };
    } finally {
      if (myRunToken === activeLoopToken) {
        activeLoopStepText = '';
      }
    }
  };

  const queryUniHubVision = async ({ jpegB64, prompt, activeWindows }) => {
    const winSummary = (activeWindows || [])
      .slice(0, 6)
      .map((w) => `${w.owner_name}${w.window_title ? `: "${w.window_title}"` : ''} [${w.x},${w.y} ${w.width}x${w.height}]`)
      .join('; ');
    return completeUniHubMultimodal({
      maxTokens: 420,
      temperature: 0.2,
      timeoutMs: 12_000,
      messages: [
        {
          role: 'system',
          content: '你是犇马内置的领航伴侣（SuperPilot）实时视觉与桌面识别助手。请结合屏幕截图与窗口元数据，简洁准确地告诉用户当前屏幕正在展示什么、核心关注点以及下一步可执行的操作建议（使用中文，控制在 3-5 句内）。',
        },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `可见窗口层级: ${winSummary || '无'}\n用户请求: ${prompt || '请识别并概述当前屏幕的核心内容与活跃窗口状态。'}`,
            },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${jpegB64}` },
            },
          ],
        },
      ],
    });
  };

  const recognizeScreen = async ({ prompt = '', recordInFeed = true } = {}) => {
    await startDaemon();
    const inspected = await rpcCall('pilot.inspect_screen', {
      force: true,
      include_jpeg_b64: true,
    });
    const stored = inspected?.outcome?.stored || {};
    const jpegB64 = inspected?.jpeg_b64 || null;
    const thumbnailDataUrl = jpegB64 ? `data:image/jpeg;base64,${jpegB64}` : null;
    const activeWindows = Array.isArray(inspected?.active_windows) ? inspected.active_windows : [];
    const frontmostWindow = inspected?.frontmost_window || activeWindows[0] || null;
    const width = stored.width || 1440;
    const height = stored.height || 900;
    const maskedWindows = stored.masked_windows || 0;

    let vlmText = null;
    if (jpegB64) {
      vlmText = await queryUniHubVision({ jpegB64, prompt, activeWindows });
    }
    const summary = vlmText || buildLocalScreenSummary({
      frontmost: frontmostWindow,
      activeWindows,
      width,
      height,
      maskedWindows,
      prompt,
    });
    const source = vlmText ? 'unihub_vlm' : 'native_sck_cg';

    latestPerception = {
      capturedAt: new Date().toISOString(),
      thumbnailDataUrl,
      width,
      height,
      maskedWindows,
      frontmostWindow,
      activeWindows,
      summary,
      source,
    };

    if (recordInFeed) {
      pushFeedItem({
        kind: 'recognition',
        role: 'assistant',
        title: vlmText ? 'UniHub 多模态视觉识别' : '实时屏幕与窗口结构识别',
        text: summary,
        thumbnailDataUrl,
        windows: activeWindows.slice(0, 6),
        maskedWindows,
        resolution: `${width}×${height}`,
      });
    }

    return getStatus();
  };

  const highlightTargetOnHud = async ({ queryText = '', windowTarget = null } = {}) => {
    await startDaemon();
    const inspected = !windowTarget
      ? await rpcCall('pilot.inspect_screen', { force: false, include_jpeg_b64: false }).catch(() => null)
      : null;
    const doctor = inspected?.display ? null : (cachedDoctorReport || await runDoctor().catch(() => null));
    const screenW = Number(
      inspected?.display?.width
      || doctor?.display?.primary_bounds?.width
      || doctor?.display?.main_width
      || 1440,
    );
    const screenH = Number(
      inspected?.display?.height
      || doctor?.display?.primary_bounds?.height
      || doctor?.display?.main_height
      || 900,
    );
    const wins = Array.isArray(inspected?.active_windows)
      ? inspected.active_windows
      : (latestPerception?.activeWindows || []);

    const rawQuery = String(queryText || '').trim();
    const lower = rawQuery.toLowerCase();

    let matchedWin = windowTarget;
    if (!matchedWin && lower) {
      matchedWin = wins.find((w) => {
        const owner = String(w.owner_name || '').toLowerCase();
        const title = String(w.window_title || '').toLowerCase();
        return (owner && lower.includes(owner)) || (title && title.length >= 2 && lower.includes(title));
      }) || null;
    }

    // Distinguish general "draw a circle on the screen" ("在屏幕上画个圆", "画个大圆", "在左上角画圆")
    // from highlighting a named/focused window ("圈出浏览器", "点芯片圈点窗口").
    const isGenericScreenCircle = !matchedWin && /(画.*(?:圆|圈)|draw.*circle)/i.test(lower);
    const targetWin = isGenericScreenCircle ? null : (matchedWin || wins[0] || null);

    let cx = Math.round(screenW * 0.5);
    let cy = Math.round(screenH * 0.5);
    let radius = lower.includes('大') ? 155 : (lower.includes('小') ? 58 : 112);
    let label = '小傻犇屏幕画笔';
    let autoCenter = false;

    if (lower.includes('左上')) {
      cx = Math.round(screenW * 0.22);
      cy = Math.round(screenH * 0.24);
      label = '屏幕左上角标记';
    } else if (lower.includes('右上')) {
      cx = Math.round(screenW * 0.78);
      cy = Math.round(screenH * 0.24);
      label = '屏幕右上角标记';
    } else if (lower.includes('左下')) {
      cx = Math.round(screenW * 0.22);
      cy = Math.round(screenH * 0.76);
      label = '屏幕左下角标记';
    } else if (lower.includes('右下')) {
      cx = Math.round(screenW * 0.78);
      cy = Math.round(screenH * 0.76);
      label = '屏幕右下角标记';
    } else if (isGenericScreenCircle || /(正中|中间|中心)/.test(lower)) {
      autoCenter = true;
      label = '小傻犇屏幕画笔';
    } else if (targetWin) {
      cx = Math.round(targetWin.x + targetWin.width / 2);
      cy = Math.round(targetWin.y + Math.min(targetWin.height / 2, 240));
      radius = 74;
      label = `${targetWin.owner_name}${targetWin.window_title ? ` · ${targetWin.window_title.slice(0, 18)}` : ''}`;
    } else {
      autoCenter = true;
    }

    await rpcCall('pilot.hud_draw', {
      op: 'circle',
      x: cx,
      y: cy,
      center: autoCenter,
      radius,
      label,
      ttl_ms: 6500,
    });

    return { cx, cy, radius, label, targetWin };
  };

  const sendChat = async ({ text = '', attachScreen = true, viaVoice = false } = {}) => {
    const clean = String(text || '').trim();
    if (!clean) return getStatus();

    const targetFresh = Boolean(lastGroundedTarget && (Date.now() - lastGroundedTarget.at < 180_000));
    const dictationActive = Date.now() < dictationArmedUntil;

    if (viaVoice) {
      if (isNoiseOrBackchannelUtterance(clean)) {
        return getStatus();
      }
      if (isLikelyTtsSelfEcho(clean)) {
        return getStatus();
      }
      if (!hasComputerDirectedSignal(clean, { hasFreshTarget: targetFresh, dictationArmed: dictationActive }) && isLikelyThirdPartyGossip(clean)) {
        return getStatus();
      }
    }

    await startDaemon();

    if (viaVoice) {
      const stCheck = await rpcCall('pilot.status').catch(() => null);
      if (isLikelyTtsSelfEcho(clean, stCheck)) {
        return getStatus();
      }
    }

    const userFeedEntry = pushFeedItem({
      kind: 'user',
      role: 'user',
      text: clean,
      viaVoice: Boolean(viaVoice),
      attachedScreen: Boolean(attachScreen),
    });
    recordConversationTurn('user', clean);

    if (viaVoice) {
      void syncMascotHudState({ bubble: `🎙 “${clean.slice(0, 34)}”` }).catch(() => null);
    }

    const lower = clean.toLowerCase();

    // 0a. Instant voice/text Stop & Cancel ("停", "停止", "别动", "算了", "取消")
    if (INSTANT_STOP_RE.test(clean)) {
      abortAllInFlightActivity();
      await rpcCall('pilot.stop').catch(() => null);
      const stopReply = '好的，已立即停下所有动作并清空屏幕画笔。';
      recordConversationTurn('assistant', stopReply);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '全双工即时打断',
        ok: true,
        text: stopReply,
      });
      return getStatus();
    }

    // 0a-1. Bare wake-word or incomplete polite opener ("小傻犇", "帮我", "请帮我") -> acknowledge immediately without running a 4-step VLM click loop!
    if (/^(?:小傻犇|傻犇|领航伴侣|领航员|帮我|帮俺|请帮我|麻烦帮我|喂|在吗|在不在)[。！!？?~，,\s呀啊呢]*$/i.test(clean)) {
      const wakeMsg = '我在听呢，请直接告诉我你要打开什么应用或做什么操作~';
      recordConversationTurn('assistant', wakeMsg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '全双工语音应答',
        tierBadge: '⚡ 端侧直达 · 0 积分',
        ok: true,
        text: wakeMsg,
      });
      void maybeSpeakReply('我在听，你说~', { viaVoice });
      return getStatus();
    }

    // 0a-2. Exit Voice Dictation Mode ("结束输入", "停止输入", "退出听写")
    if (/^(?:结束|停止|退出|完成|关闭)(?:输入|听写|打字)[。！!,.~]*$/.test(clean)) {
      dictationArmedUntil = 0;
      dictationTargetLabel = '';
      const endMsg = '好的，已退出连续语音听写模式。';
      recordConversationTurn('assistant', endMsg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '实时语音听写键入',
        ok: true,
        text: endMsg,
      });
      void maybeSpeakReply('已退出输入模式。', { viaVoice });
      return getStatus();
    }

    // 0a-2b. Explicit Silent Background Open ("在后台打开有道云笔记", "静默启动计算器")
    const explicitBgOpenMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:在后台|静默|后台无感|悄悄)(?:打开|启动|运行|唤起)\s*[“"「]?([^”"」。！!？?]{1,24})[”"」]?[。！!？?~吧呀呢]*$/,
    );
    if (explicitBgOpenMatch?.[1]) {
      const appQuery = explicitBgOpenMatch[1].trim();
      const prevSt = await rpcCall('pilot.status').catch(() => null);
      const prevMode = prevSt?.mode || 'smart_hybrid';
      if (prevMode !== 'background' && prevMode !== 'dry_run' && prevMode !== 'guide') {
        await rpcCall('pilot.set_mode', { mode: 'background' }).catch(() => null);
      }
      let rep;
      try {
        rep = await executeNormalized({
          commands: [`open_app ${JSON.stringify(appQuery)}`],
          deterministic_only: true,
        });
      } finally {
        if (prevMode !== 'background' && prevMode !== 'dry_run' && prevMode !== 'guide') {
          await rpcCall('pilot.set_mode', { mode: prevMode }).catch(() => null);
        }
      }
      const out = rep?.outcomes?.[0];
      const ok = Boolean(out?.ok);
      if (ok) rememberTargetAppFromDetail(out?.detail, appQuery);
      const msg = ok
        ? (out?.detail || `已在后台静默启动「${appQuery}」。`)
        : `后台打开「${appQuery}」未成功：${out?.detail || '未找到应用'}`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '零延迟瞬时指令',
        tierBadge: '⚡ 端侧直达 · 0 积分',
        ok,
        text: msg,
      });
      void maybeSpeakReply(msg.replace(/（[^）]*）/g, ''), { viaVoice });
      return getStatus();
    }

    // 0a-2c. Contextual Pronoun & Named Foreground Switch ("把这个应用放到前台", "把它调出来", "前台看不到")
    const fgIntent = extractContextualForegroundIntent(clean);
    if (fgIntent) {
      let targetApp = fgIntent.kind === 'named' ? fgIntent.appName : lastTargetAppName;
      if (!targetApp) {
        const quickSnap = await rpcCall('pilot.inspect_screen', {
          force: false,
          include_jpeg_b64: false,
          include_ax: false,
          prefer_target_window: true,
        }).catch(() => null);
        const boundOwner = String(quickSnap?.target_window?.owner_name || '').trim();
        if (boundOwner && !isSelfOrProtectedIDE(boundOwner, '')) {
          targetApp = boundOwner;
        } else if (Array.isArray(quickSnap?.active_windows)) {
          const nonHostWin = quickSnap.active_windows.find(
            (w) => w?.owner_name && !isSelfOrProtectedIDE(w.owner_name, ''),
          );
          if (nonHostWin?.owner_name) {
            targetApp = String(nonHostWin.owner_name).trim();
          }
        }
      }

      if (!targetApp) {
        const askMsg = '还没有记录到刚才打开的目标应用，请直接说应用名（例如：“打开有道云笔记”），我会立刻把它放到屏幕最前台。';
        recordConversationTurn('assistant', askMsg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: '前台窗口唤起',
          ok: false,
          text: askMsg,
        });
        void maybeSpeakReply('请直接告诉我应用名称，我马上帮你放到前台。', { viaVoice });
        return getStatus();
      }

      const rep = await executeNormalized({
        commands: [`activate_app ${JSON.stringify(targetApp)}`],
        deterministic_only: true,
      });
      const out = rep?.outcomes?.[0];
      const ok = Boolean(out?.ok);
      if (ok) {
        rememberTargetAppFromDetail(out?.detail, targetApp);
      }
      const shownName = lastTargetAppName || targetApp;
      const msg = ok
        ? `已将「${shownName}」切换到屏幕最前台显示（零抢鼠标）。`
        : `唤起「${targetApp}」到前台未成功：${out?.detail || '未知错误'}`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '零延迟瞬时指令',
        tierBadge: '⚡ 端侧直达 · 0 积分',
        ok,
        text: msg,
      });
      void maybeSpeakReply(ok ? `已把${shownName}放到前台啦。` : `未能唤起${targetApp}。`, { viaVoice });
      return getStatus();
    }

    const isEarlyDslLine =
      /^(?:click|double_click|triple_click|right_click|move|drag|scroll|type|press|wait|open_app|activate_app|focus_app|open_url|web_(?:open|click|fill)|cua_menu|overlay_(?:circle|arrow|clear)|delegate_workspace)\b/i.test(clean);

    // 0a-3. Active Voice Dictation Fast-Lane (<95ms atomic paste, ZERO VLM wait!):
    //       Triggered ONLY after user explicitly armed continuous dictation ("开始听写")!
    if (dictationActive && viaVoice && !isEarlyDslLine) {
      const isExplicitOtherCommand =
        /^(?:打开|启动|关闭|退出|切换|把|将|在|到|往|写|保存|回车|换行|新建|点击|点一下|双击|右击|擦掉|清除|清空|识别|看屏|识屏|向下|向上|往下|往上|访问|跳转|网址|地址栏|搜索|百度)/.test(clean)
        || /(在哪|在哪里|屏幕有什么|不对|错了|输错|没输入|别输)/.test(lower);
      if (isExplicitOtherCommand) {
        dictationArmedUntil = 0;
        dictationTargetLabel = '';
      } else if (/^(?:输入呀|怎么没输入|怎么不输入|你不会输入|快输入)[。！!？?~啊呢吗]*$/.test(clean)) {
        dictationArmedUntil = Date.now() + 45_000;
        const promptMsg = `当前已在「${dictationTargetLabel || '当前输入框'}」就绪，请直接说出你要写进去的正文内容（例如：“今天下午三点开产品评审会”）。`;
        recordConversationTurn('assistant', promptMsg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: '实时语音听写键入',
          ok: true,
          text: promptMsg,
        });
        void maybeSpeakReply('请直接说出你要写的内容。', { viaVoice });
        return getStatus();
      } else {
        const strippedDictation = clean
          .replace(/^(?:请|帮我|给我)?(?:直接)?(?:输入|写上|填入|打字|内容是)(?:文字|内容)?[，,\s：:“"「]*/, '')
          .replace(/[”"」]$/, '')
          .trim() || clean;
        const quickSnap = await rpcCall('pilot.inspect_screen', {
          force: false,
          include_jpeg_b64: false,
          prefer_target_window: true,
        }).catch(() => null);
        const targetOwner = String(
          quickSnap?.target_window?.owner_name || quickSnap?.frontmost_window?.owner_name || '',
        );
        if (isSelfOrProtectedIDE(targetOwner, clean)) {
          dictationArmedUntil = 0;
          const guardMsg = `当前目标位于「${targetOwner}」，已暂停自动听写以防误发消息；请先指定或打开目标软件窗口。`;
          pushFeedItem({ kind: 'action', role: 'assistant', lane: '焦点防误触保护', ok: false, text: guardMsg });
          void maybeSpeakReply('请先指定要输入的软件窗口。', { viaVoice });
          return getStatus();
        }
        const typeRep = await executeNormalized({
          commands: [`type ${JSON.stringify(strippedDictation)}`],
          deterministic_only: true,
        });
        dictationArmedUntil = Date.now() + 45_000;
        const ok = Boolean(typeRep?.outcomes?.[0]?.ok ?? true);
        const typedMsg = `已向「${dictationTargetLabel || targetOwner || '目标输入框'}」后台无感输入：${strippedDictation}`;
        recordConversationTurn('assistant', typedMsg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: '实时语音听写键入',
          ok,
          text: `${typedMsg}\n（可继续直接口述下一句，或说“结束输入”）`,
        });
        return getStatus();
      }
    }

    // Compound, multi-step, cross-app, or reasoning-required user requests MUST bypass all single-step
    // regex fast-lanes and go straight to the VLM Closed-Loop Planner Brain (`runSkydiveClosedLoop`)!
    const compoundOrReasoning = !isEarlyDslLine && isCompoundOrReasoningGoal(clean);
    if (!compoundOrReasoning) {
    // 0a-4b. Browser URL Typing & Web Navigation Fast-Lane
    //        ("打开浏览器输入网址 baidu.com", "打开浏览器去知乎", "在地址栏输入 github.com 回车", "上百度搜一下 SuperPilot")
    const webSearchMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:(?:打开|切换到)浏览器[，,\s]*(?:然后|并|再)?)?(?:在百度|用百度|去百度|上百度|百度|在浏览器|用浏览器)(?:里面|里|上)?(?:搜索一下|搜索|搜一下|搜|查一下|查询)\s*[“"「]?(.+?)[”"」]?[。！!？?]*$/,
    );
    if (webSearchMatch?.[1]) {
      const q = webSearchMatch[1].trim();
      const searchUrl = `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`;
      const rep = await executeNormalized({
        commands: [`web_open ${JSON.stringify(searchUrl)}`],
        deterministic_only: true,
      });
      const ok = Boolean(rep?.outcomes?.[0]?.ok ?? true);
      lastTargetAppName = 'Google Chrome';
      const msg = `已在浏览器打开并搜索「${q}」（${searchUrl}）。`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '浏览器直达导航',
        tierBadge: '⚡ 端侧直达 · 0 积分',
        ok,
        text: msg,
      });
      void maybeSpeakReply(`已在浏览器为你搜索${q}。`, { viaVoice });
      return getStatus();
    }

    const urlTypeNavMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:(?:打开|切换到|启动)浏览器[，,\s]*(?:然后|并|并且|再)?\s*(?:打开|访问|跳转到|去|进入|输入网址|输入)?|(?:在|到)(?:浏览器(?:的|里|里面)?)?(?:(?:上面|上方|顶部)(?:的)?)?(?:地址栏|网址栏)(?:那个栏|里面|里|上|中)?(?:输入|填入|写上)(?:网址)?|(?:在|到)浏览器(?:里面|里)?(?:输入|填入)(?:网址)?|(?:输入|填入|访问|跳转到|打开)网址|跳转到网站)\s*[：:，,\s“"「]*([^”"」。！!？?]+)[”"」]?[。！!？?]*$/,
    );
    if (urlTypeNavMatch?.[1]) {
      const resolvedUrl = resolveSpokenUrlTarget(urlTypeNavMatch[1]);
      if (resolvedUrl) {
        const quickSnap = await rpcCall('pilot.inspect_screen', {
          force: false,
          include_jpeg_b64: false,
          include_ax: true,
        }).catch(() => null);
        const frontOwner = String(quickSnap?.frontmost_window?.owner_name || '');
        const isBrowserFront = /Chrome|Safari|Arc|Edge|Firefox|Brave|浏览器/i.test(frontOwner);
        if (!isBrowserFront) {
          await executeNormalized({
            commands: ['open_app "Google Chrome"'],
            deterministic_only: true,
          });
          await sleep(280);
        }
        const browserSnap = isBrowserFront
          ? quickSnap
          : await rpcCall('pilot.inspect_screen', {
              force: false,
              include_jpeg_b64: false,
              include_ax: true,
            }).catch(() => null);
        const addrBar = findDeterministicAxTarget(browserSnap?.ax_elements || [], '地址栏');
        const onHostPanelTab = /127\.0\.0\.1:4789|localhost:4789/.test(String(addrBar?.value || ''));
        // Open a fresh tab (`Cmd+T`) if current tab is `127.0.0.1:4789` (犇马) so we never clobber the host UI;
        // otherwise select the existing address bar via `Cmd+L`, paste URL, and press `Return`!
        const focusAddrCmd = onHostPanelTab ? 'press cmd+t' : 'press cmd+l';
        await executeNormalized({ commands: [focusAddrCmd], deterministic_only: true });
        await sleep(160);
        await executeNormalized({ commands: [`type ${JSON.stringify(resolvedUrl)}`], deterministic_only: true });
        await sleep(100);
        const navRep = await executeNormalized({ commands: ['press return'], deterministic_only: true });
        lastTargetAppName = isBrowserFront ? frontOwner : 'Google Chrome';
        const ok = Boolean(navRep?.outcomes?.[0]?.ok ?? true);
        const msg = `已在浏览器地址栏输入网址并跳转到：${resolvedUrl}`;
        recordConversationTurn('assistant', msg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: '浏览器地址栏键入跳转',
          tierBadge: '⚡ 端侧直达 · 0 积分',
          ok,
          text: msg,
        });
        void maybeSpeakReply('已在浏览器输入网址并打开目标页面。', { viaVoice });
        return getStatus();
      }
    }

    // 0a-4c. Structured Note Title / Body Direct Writing
    //        ("写笔记标题 小傻犇测试", "标题就叫 今日纪要", "把标题改成 新标题", "写笔记正文 第一段内容")
    const structuredFieldMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:(?:写|填写|设置|修改)(?:一下)?(笔记标题|文章标题|文档标题|标题|笔记正文|文档正文|正文)|(?:把|将)(笔记标题|文章标题|标题)(?:改成|设为|写成|叫做|定为)|(?:给笔记|给文章|给文档)?(?:起个)?(笔记标题|标题|笔记正文|正文)(?:就叫|叫做|起名叫|叫|定为|写上|写成|输入|填入|是|为))[，,\s：:“"「]*(.+?)[”"」]?[。]?$/,
    );
    const normalizedSpatialFromStructured = structuredFieldMatch?.[4]
      ? {
          area: (structuredFieldMatch[1] || structuredFieldMatch[2] || structuredFieldMatch[3] || '').includes('标题')
            ? '笔记标题'
            : '笔记正文',
          payload: structuredFieldMatch[4].trim(),
        }
      : null;

    // 0a-4d. Newline + Continue Writing ("换行写 第二段...", "换行，再输入...", "另起一行写...")
    const newlineAndWriteMatch = !normalizedSpatialFromStructured && clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:换行|另起一行|回车|下一行)[，,\s]*(?:然后|再|接着|继续)?(?:输入|写上|写一句|写一段|写|填入)?[，,\s：:“"「]*(.+?)[”"」]?[。]?$/,
    );
    if (newlineAndWriteMatch?.[1] && !/^(?:呀|啊|呢|吧|吗)[。！!？?]*$/.test(newlineAndWriteMatch[1].trim())) {
      const linePayload = newlineAndWriteMatch[1].trim();
      await executeNormalized({ commands: ['press return'], deterministic_only: true });
      await sleep(90);
      const typeRep = await executeNormalized({
        commands: [`type ${JSON.stringify(linePayload)}`],
        deterministic_only: true,
      });
      const ok = Boolean(typeRep?.outcomes?.[0]?.ok ?? true);
      const msg = `已换行并继续输入：「${linePayload}」`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '连续段落换行键入',
        tierBadge: '⚡ 端侧直达 · 0 积分',
        ok,
        text: msg,
      });
      void maybeSpeakReply('已换行写好啦。', { viaVoice });
      return getStatus();
    }
    // 0a-4. Arm Voice Dictation Mode ONLY when user explicitly says "开始听写 / 开启连续输入" or "在编辑区里面输入" WITHOUT payload!
    const armDictationMatch = !normalizedSpatialFromStructured && clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:(?:在|到|往)(.+?)(?:里面|里|中|上|内)?)?(?:开始|开启|进入)(?:连续)?(?:输入|打字|写字|听写)(?:模式|文字|内容)?[。！!？?~呀啊吧呢]*$/,
    );
    if (armDictationMatch) {
      const targetArea = String(armDictationMatch[1] || '').trim();
      let focusedLabel = targetArea || '当前输入框';
      if (targetArea) {
        const grounded = await locateElementOnScreenWithVlm({
          queryText: `${targetArea}（可输入文字的编辑区域）`,
          includeReply: false,
          preferTargetWindow: true,
        });
        if (grounded?.found) {
          focusedLabel = grounded.label || targetArea;
          lastGroundedTarget = {
            x: grounded.cx,
            y: grounded.cy,
            nx: grounded.nx,
            ny: grounded.ny,
            label: focusedLabel,
            isInputTarget: true,
            at: Date.now(),
          };
          if (!grounded.usingBackgroundTarget) {
            await rpcCall('pilot.hud_draw', {
              op: 'cursor',
              x: grounded.cx,
              y: grounded.cy,
              label: `聚焦：${focusedLabel}`,
              ripple: true,
              ttl_ms: 3600,
            }).catch(() => null);
          }
          await executeNormalized({ commands: [`click ${grounded.cx} ${grounded.cy} left`], deterministic_only: true });
        }
      } else if (targetFresh && lastGroundedTarget?.isInputTarget) {
        focusedLabel = lastGroundedTarget.label;
        await executeNormalized({
          commands: [`click ${lastGroundedTarget.x} ${lastGroundedTarget.y} left`],
          deterministic_only: true,
        });
      }
      dictationArmedUntil = Date.now() + 45_000;
      dictationTargetLabel = focusedLabel;
      const readyMsg = `已无感聚焦「${focusedLabel}」并开启语音听写，请直接说出你要输入的文字内容（说完可继续口述，说“结束输入”退出）。`;
      recordConversationTurn('assistant', readyMsg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '实时语音听写就绪',
        ok: true,
        text: readyMsg,
      });
      void maybeSpeakReply(`已聚焦${focusedLabel}，请直接说要输入的内容。`, { viaVoice });
      return getStatus();
    }

    // 0a-5. Zero-VLM Direct Typing ("输入 今天下午三点开会" / "输入，AI编程。" / "写上 Hello") -> <250ms!
    const META_PLACEHOLDER_PAYLOAD_RE =
      /^(?:呀|啊|呢|吧|吗|什么|一些文字|点文字|一段文字|一些内容|一段内容|一段话|一句话|文字|内容|看看|试试)[。！!？?~呀啊吧呢嘛]*$/;
    const directTypeMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:直接|接着|继续|再)?(?:输入|写上|填入|打字|键入|写一句|写一段|补充一句)(?:文字|内容|一段话|一句话)?[，,\s：:“"「]*(.+?)[”"」]?[。]?$/,
    );
    if (
      !normalizedSpatialFromStructured
      && directTypeMatch?.[1]
      && !META_PLACEHOLDER_PAYLOAD_RE.test(directTypeMatch[1].trim())
    ) {
      const payloadText = directTypeMatch[1].trim();
      const quickSnap = await rpcCall('pilot.inspect_screen', {
        force: false,
        include_jpeg_b64: false,
        include_ax: true,
        prefer_target_window: true,
      }).catch(() => null);
      const targetOwner = String(
        quickSnap?.target_window?.owner_name || quickSnap?.frontmost_window?.owner_name || '',
      );
      if (isSelfOrProtectedIDE(targetOwner, clean)) {
        const guardMsg = `当前目标位于「${targetOwner}」，为防止误发消息未自动键入；请先打开或切换到目标输入窗口。`;
        pushFeedItem({ kind: 'action', role: 'assistant', lane: '焦点防误触保护', ok: false, text: guardMsg });
        void maybeSpeakReply('请先打开或切到要输入文字的窗口。', { viaVoice });
        return getStatus();
      }
      const axList = Array.isArray(quickSnap?.ax_elements) ? quickSnap.ax_elements : [];
      const hasFocusedEditable = axList.some(
        (el) => el.focused && ['AXTextArea', 'AXTextField', 'AXComboBox'].includes(el.role),
      );
      if (
        targetFresh
        && lastGroundedTarget?.isInputTarget
        && (!lastGroundedTarget.ownerName || !targetOwner || lastGroundedTarget.ownerName === targetOwner)
        && Date.now() - lastGroundedTarget.at < 45_000
      ) {
        await executeNormalized({
          commands: [`click ${lastGroundedTarget.x} ${lastGroundedTarget.y} left`],
          deterministic_only: true,
        });
        await sleep(140);
      } else if (!hasFocusedEditable && axList.length > 0) {
        // NEVER include sidebar `AXSearchField` or browser Omnibox (`cy <= 155` / label `搜索`/`地址和搜索栏`)!
        // In a browser webpage (`Chrome`/`Safari`), if a single prominent webpage input/textarea exists in the
        // page viewport (`cy >= 165`, `w >= 180`), auto-focus it; in desktop apps, only auto-focus a large multiline `AXTextArea`.
        const isBrowserOwner = /Chrome|Safari|Arc|Edge|Firefox|Brave|浏览器/i.test(targetOwner);
        const editableCandidates = isBrowserOwner
          ? axList.filter(
              (el) =>
                ['AXTextArea', 'AXTextField', 'AXSearchField', 'AXComboBox'].includes(el.role)
                && !/地址和搜索栏|address and search bar/i.test(String(el.label || ''))
                && Number(el.cy) >= 165
                && Number(el.w) >= 180
                && Number(el.h) >= 24,
            )
          : axList.filter(
              (el) => el.role === 'AXTextArea' && el.w >= 240 && el.h >= 120,
            );
        if (editableCandidates.length === 1) {
          const ed = editableCandidates[0];
          const safeY = ed.h >= 120 ? Math.round(ed.y + Math.min(ed.h - 24, ed.h * 0.78)) : Math.round(ed.cy);
          await executeNormalized({
            commands: [`click ${Math.round(ed.cx)} ${safeY} left`],
            deterministic_only: true,
          });
          await sleep(160);
        }
      }
      const typeRep = await executeNormalized({
        commands: [`type ${JSON.stringify(payloadText)}`],
        deterministic_only: true,
      });
      const ok = Boolean(typeRep?.outcomes?.[0]?.ok ?? true);
      const msg = quickSnap?.using_background_target
        ? `已向「${targetOwner}」写入文字：「${payloadText}」`
        : `已快速输入文字：「${payloadText}」`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '零延迟文本键入',
        ok,
        text: msg,
      });
      void maybeSpeakReply('已输入完成。', { viaVoice });
      return getStatus();
    }

    // 0a-6. Single-Shot Spatial Typing ("在标题栏输入 小傻犇笔记", "写笔记标题 ...", "写笔记正文 ...", "在搜索框输入 AI编程")
    const spatialTypeMatch = !normalizedSpatialFromStructured && clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(?:在|到|往)(.+?)(?:里面|里|中|上|内)?(?:输入|写上|填入|打字|键入|写)(?:文字|内容|一段话|一句话)?[，,\s：:“"「]*(.+?)[”"」]?[。]?$/,
    );
    const spatialArea = normalizedSpatialFromStructured?.area || (spatialTypeMatch?.[1] ? spatialTypeMatch[1].trim() : '');
    const spatialPayload = normalizedSpatialFromStructured?.payload || (spatialTypeMatch?.[2] ? spatialTypeMatch[2].trim() : '');
    if (
      spatialArea
      && spatialPayload
      && !META_PLACEHOLDER_PAYLOAD_RE.test(spatialPayload)
    ) {
      const targetArea = spatialArea;
      const payloadText = spatialPayload;

      // Fast L0 Deterministic AX lookup (<15ms, 0 credits) for Title / Body / Search / Address Bar before VLM!
      const fastSnap = await rpcCall('pilot.inspect_screen', {
        force: false,
        include_jpeg_b64: false,
        include_ax: true,
        prefer_target_window: true,
      }).catch(() => null);
      const detHit = findDeterministicAxTarget(fastSnap?.ax_elements || [], targetArea);
      const grounded = detHit
        ? {
            found: true,
            cx: Math.round(Number(detHit.cx)),
            cy: Math.round(Number(detHit.cy)),
            nx: Math.round((Number(detHit.cx) / Math.max(1, Number(fastSnap?.display?.width || 1440))) * 1000),
            ny: Math.round((Number(detHit.cy) / Math.max(1, Number(fastSnap?.display?.height || 900))) * 1000),
            label: String(detHit.label || targetArea),
            replaceUntitled: Boolean(detHit.replaceUntitled),
            usingBackgroundTarget: Boolean(fastSnap?.using_background_target),
            tierBadge: '⚡ 端侧 AX · 0 积分',
          }
        : await locateElementOnScreenWithVlm({
            queryText: `${targetArea}（可输入文字的区域）`,
            includeReply: false,
            preferTargetWindow: true,
          });
      if (grounded?.found) {
        const { cx, cy, nx, ny, label, usingBackgroundTarget, replaceUntitled, tierBadge } = grounded;
        lastGroundedTarget = { x: cx, y: cy, nx, ny, label, isInputTarget: true, at: Date.now() };
        if (!usingBackgroundTarget) {
          await rpcCall('pilot.hud_draw', { op: 'cursor', x: cx, y: cy, label: `输入：${targetArea}`, ripple: true, ttl_ms: 3600 }).catch(() => null);
        }
        const clickCmd = replaceUntitled ? `triple_click ${cx} ${cy}` : `click ${cx} ${cy} left`;
        await executeNormalized({ commands: [clickCmd], deterministic_only: true });
        await sleep(220);
        const typeRep = await executeNormalized({
          commands: [`type ${JSON.stringify(payloadText)}`],
          deterministic_only: true,
        });
        const ok = Boolean(typeRep?.outcomes?.[0]?.ok ?? true);
        const msg = `已在「${targetArea}」(${cx}, ${cy}) 精准写入：「${payloadText}」`;
        recordConversationTurn('assistant', msg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: 'Skydive 视觉定位键入',
          tierBadge,
          ok,
          text: msg,
        });
        void maybeSpeakReply('已经帮你写好啦。', { viaVoice });
        return getStatus();
      }
    }

    // 0a-7. Local-First Deterministic AX + Apple Vision ANE OCR Click ("点击 7", "点一下导出", "双击新建空白文档")
    //       Executes in <15ms (AX) or ~42ms (ANE-OCR) at 0 UniHub credits; escalates to UniHub `qwen3-vl-plus`
    //       automatically on pure icons, >=2 ambiguous matches, or `cloud_only` policy!
    const directClickMatch = clean.match(
      /^(?:请|帮我|给我|小傻犇[，,\s]*)?(双击|右击|右键点击|点击|点一下|按一下)\s*[“"「]?([^”"」。！!？?]{1,18})[”"」]?[。！!？?]*$/,
    );
    if (
      routingPolicy === 'local_first'
      && directClickMatch?.[2]
      && !/^(?:它|那里|那儿|刚才|这个|这里)$/.test(directClickMatch[2].trim())
    ) {
      const clickVerb = directClickMatch[1];
      const btnQuery = directClickMatch[2].trim();
      const [modeSt, fastAxSnap] = await Promise.all([
        rpcCall('pilot.status').catch(() => null),
        rpcCall('pilot.inspect_screen', {
          force: false,
          include_jpeg_b64: false,
          include_ax: true,
          prefer_target_window: true,
        }).catch(() => null),
      ]);
      if (modeSt?.mode !== 'guide') {
        let localHit = findDeterministicAxTarget(fastAxSnap?.ax_elements, btnQuery);
        let hitEngine = 'AX';
        let activeSnap = fastAxSnap;

        if (!localHit) {
          const ocrSnap = await rpcCall('pilot.inspect_screen', {
            force: true,
            include_jpeg_b64: false,
            include_ax: false,
            include_ocr: true,
            ocr_query: btnQuery,
            prefer_target_window: true,
          }).catch(() => null);
          const ocrRes = findDeterministicOcrTarget(ocrSnap?.ocr_elements, btnQuery);
          if (ocrRes?.hit && !ocrRes.ambiguous) {
            localHit = ocrRes.hit;
            hitEngine = 'ANE-OCR';
            activeSnap = ocrSnap;
          }
        }

        if (localHit) {
          const cx = Math.round(Number(localHit.cx));
          const cy = Math.round(Number(localHit.cy));
          const sw = Number(activeSnap?.display?.width || 1440);
          const sh = Number(activeSnap?.display?.height || 900);
          const label = String(localHit.label || localHit.text || btnQuery);
          const usingBg = Boolean(activeSnap?.using_background_target);
          lastGroundedTarget = {
            x: cx,
            y: cy,
            nx: Math.round((cx / Math.max(1, sw)) * 1000),
            ny: Math.round((cy / Math.max(1, sh)) * 1000),
            label,
            at: Date.now(),
          };
          if (!usingBg && modeSt?.mode !== 'background') {
            await rpcCall('pilot.hud_draw', {
              op: 'cursor',
              x: cx,
              y: cy,
              label: `${hitEngine}直达：${label}`,
              ripple: true,
              ttl_ms: 2600,
            }).catch(() => null);
          }
          const clickDsl = clickVerb.startsWith('双')
            ? `double_click ${cx} ${cy}`
            : clickVerb.startsWith('右')
              ? `click ${cx} ${cy} right`
              : `click ${cx} ${cy} left`;
          const rep = await executeNormalized({ commands: [clickDsl], deterministic_only: true });
          const ok = Boolean(rep?.outcomes?.[0]?.ok ?? true);
          const engineDesc = hitEngine === 'AX' ? '端侧 AX 无障碍树' : '端侧 Apple ANE 神经引擎 OCR';
          const msg = usingBg
            ? `已在后台「${activeSnap?.target_window?.owner_name || '目标应用'}」通过【${engineDesc}】触发「${label}」（零移鼠·零切屏）。`
            : `已通过【${engineDesc}】精准触发「${label}」(${cx}, ${cy})（零移鼠）。`;
          recordConversationTurn('assistant', msg);
          pushFeedItem({
            kind: 'action',
            role: 'assistant',
            lane: hitEngine === 'AX' ? '端侧 AX 无感直达' : '端侧 ANE-OCR 无感直达',
            tierBadge: `⚡ 端侧 ${hitEngine} · 0 积分`,
            ok,
            text: msg,
          });
          void maybeSpeakReply(`已点击${label}。`, { viaVoice });
          return getStatus();
        }
      }
    }

    // 0b. Clear HUD ink intent ("把圆擦掉", "清除画笔", "清除标注")
    if (/(?:清除|清空|擦掉|关掉|去掉).*(?:圆|圈|画笔|标注|箭头|光标)/.test(lower)) {
      await rpcCall('pilot.hud_draw', { op: 'clear' });
      const msg = '已清除屏幕上的透明画笔标注。';
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'AppKit 屏幕透明画笔',
        ok: true,
        text: msg,
      });
      await maybeSpeakReply(msg, { viaVoice });
      return getStatus();
    }

    // 0c. Contextual follow-up on last visually grounded UI target ("帮我点一下它", "点那里", "点刚才圈的地方", "点它输入...")
    if (
      targetFresh
      && /(点一下它|点击它|点它|点那里|点那儿|点刚才|点这个|打开它|帮我点一下$|确认点击)/.test(lower)
    ) {
      const { x, y, label } = lastGroundedTarget;
      await rpcCall('pilot.hud_draw', { op: 'cursor', x, y, label: `点击：${label}`, ripple: true, ttl_ms: 3600 }).catch(() => null);
      const clickRep = await executeNormalized({ commands: [`click ${x} ${y} left`], deterministic_only: true });
      let ok = Boolean(clickRep?.outcomes?.[0]?.ok ?? true);
      const inputMatch = clean.match(/(?:输入|填入|写上|打字)\s*[“"「]?(.+?)[”"」]?$/);
      if (inputMatch?.[1]) {
        await sleep(280);
        const typeRep = await executeNormalized({
          commands: [`type ${JSON.stringify(inputMatch[1].trim())}`],
          deterministic_only: true,
        });
        ok = ok && Boolean(typeRep?.outcomes?.[0]?.ok ?? true);
      }
      const reply = inputMatch?.[1]
        ? `已帮你点击刚才定位的「${label}」并输入内容。`
        : `好的，已帮你点击刚才定位的「${label}」(${x}, ${y})。`;
      recordConversationTurn('assistant', reply);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'Skydive 指点追问接力',
        ok,
        text: reply,
      });
      await maybeSpeakReply(reply, { viaVoice });
      return getStatus();
    }

    // 0d. Historical 128K Computer Memory & Screen Recall ("刚才那个页面...", "上一个窗口写了什么", "对比刚才和现在")
    if (/(刚才.*(?:画面|屏幕|窗口|页面|写的|内容)|上一个(?:画面|窗口|页面)|前一个(?:窗口|页面)|回看刚才|对比.*刚才)/.test(lower)) {
      return recallScreenMemoryWithVlm({ prompt: clean, viaVoice });
    }

    // 1. HUD visual guide / draw circle / arrow / precise VLM UI element grounding ("X在哪？", "把新建按钮圈出来", "在屏幕上画个圆")
    if (/(画.*箭头|箭头指)/.test(lower)) {
      const snap = await rpcCall('pilot.inspect_screen', { force: false, include_jpeg_b64: false }).catch(() => null);
      const sw = Number(snap?.display?.width || cachedDoctorReport?.display?.primary_bounds?.width || 1440);
      const sh = Number(snap?.display?.height || cachedDoctorReport?.display?.primary_bounds?.height || 900);
      const x2 = lower.includes('左上') ? Math.round(sw * 0.2) : lower.includes('右上') ? Math.round(sw * 0.8) : Math.round(sw * 0.5);
      const y2 = (lower.includes('左上') || lower.includes('右上')) ? Math.round(sh * 0.22) : Math.round(sh * 0.48);
      await rpcCall('pilot.hud_draw', {
        op: 'arrow',
        x1: Math.round(sw * 0.5),
        y1: Math.round(sh * 0.72),
        x2,
        y2,
        label: '小傻犇指示箭头',
        ttl_ms: 6500,
      });
      const msg = `已在屏幕坐标 (${x2}, ${y2}) 绘制发光透明引导箭头。`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'AppKit 屏幕透明画笔',
        ok: true,
        text: msg,
      });
      await maybeSpeakReply('已经在屏幕上给你画出指示箭头啦。', { viaVoice });
      return getStatus();
    }

    const isGenericShapeDraw = /(在屏幕上画.*(?:圆|圈)|^画个?(?:大|小)?(?:圆|圈)|在(?:左上|右上|左下|右下|中间|正中).*画.*(?:圆|圈)|^draw a? ?circle)/i.test(clean);
    const isSemanticElementPointing = !isGenericShapeDraw && (
      /(在哪|在哪里|哪个位置|怎么开|怎么找|指给我看|指一下|圈出|圈点|圈一下|标出|标一下|高亮|where is|point to|highlight)/i.test(lower)
    );

    if (isSemanticElementPointing) {
      const grounded = await locateElementOnScreenWithVlm({ queryText: clean });
      if (grounded?.found) {
        const { cx, cy, nx, ny, radius, label, reply, tierBadge } = grounded;
        lastGroundedTarget = { x: cx, y: cy, nx, ny, label, at: Date.now() };
        await rpcCall('pilot.hud_draw', { op: 'cursor', x: cx, y: cy, label, ripple: true, ttl_ms: 6500 }).catch(() => null);
        await rpcCall('pilot.hud_draw', { op: 'circle', x: cx, y: cy, radius, label, ttl_ms: 6500 }).catch(() => null);
        await syncMascotHudState({ bubble: `🎯 已定位：${label}` }).catch(() => null);
        recordConversationTurn('assistant', reply);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: 'Skydive 视觉控件精确定位',
          tierBadge,
          ok: true,
          text: `${reply}\n（屏幕逻辑坐标: ${cx}, ${cy} · 可直接追问“帮我点一下它”）`,
        });
        await maybeSpeakReply(reply, { viaVoice });
        return getStatus();
      }
      if (grounded && grounded.found === false && grounded.reply) {
        recordConversationTurn('assistant', grounded.reply);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: 'Skydive 视觉控件精确定位',
          ok: false,
          text: grounded.reply,
        });
        await maybeSpeakReply(grounded.reply, { viaVoice });
        return getStatus();
      }
    }

    if (isGenericShapeDraw || /(画.*(?:圆|圈)|\bcircle\b)/i.test(lower)) {
      const { cx, cy, radius, label } = await highlightTargetOnHud({ queryText: clean });
      await syncMascotHudState({ bubble: `已在屏幕画圆：${label}` }).catch(() => null);
      const msg = `已在桌面坐标 (${cx}, ${cy}) 绘制半径 ${radius}px 的双层发光透明圆环「${label}」（持续 6.5 秒自动淡出，鼠标点击可直接穿透）。`;
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'AppKit 屏幕透明画笔',
        ok: true,
        text: msg,
      });
      await maybeSpeakReply('已经在屏幕上给你画好发光圆环啦。', { viaVoice });
      return getStatus();
    }

    const isDslLine = isEarlyDslLine;
    const hasActionVerb = /(打开|启动|运行|唤起|关闭|退出|点击|点一下|双击|右击|滚动|往下|往上|向下|向上|输入|填写|搜索|新建|创建|发送|切换|放大|缩小|拖拽|画|圈|标)/.test(lower);
    const hasScreenTopic = /(屏幕|画面|桌面|窗口|页面|网页|界面|报错|弹窗|按钮|菜单|文字|内容)/.test(lower);
    const isVisualQuestion = !isDslLine && !hasActionVerb && (
      /(识别|看屏|识屏|屏幕有什么|屏幕上有什么|屏幕内容|当前窗口是什么|正在看什么|分析一下屏幕|这是什么|有什么内容|看到的|总结屏幕|读一下|念一下|what is on|describe.*screen)/i.test(lower)
      || (attachScreen && /[?？]/.test(clean) && (!viaVoice || hasScreenTopic))
    );

    if (isVisualQuestion) {
      const st = await recognizeScreen({ prompt: clean, recordInFeed: true });
      if (latestPerception?.summary) {
        recordConversationTurn('assistant', latestPerception.summary);
        await maybeSpeakReply(latestPerception.summary, { viaVoice });
      }
      return st;
    }
    } // end `if (!compoundOrReasoning)`

    const isDslLine = isEarlyDslLine;
    const hasActionVerb = /(打开|启动|运行|唤起|关闭|退出|点击|点一下|双击|右击|滚动|往下|往上|向下|向上|输入|填写|搜索|新建|创建|发送|切换|放大|缩小|拖拽|画|圈|标)/.test(lower);

    // 3. Coding / repository delegation intent
    if (!isDslLine && /(写代码|改代码|仓库|分支|单测|重构|编译|提交|git\b|pr\b|修复.*文件)/i.test(lower)) {
      await executeNormalized({ instruction: clean, delegate_workspace: true, deterministic_only: true });
      const msg = '已识别为工程研发任务，领航伴侣可将该任务直接填入犇马主会话由代码智能体执行：';
      recordConversationTurn('assistant', msg);
      pushFeedItem({
        kind: 'workspace',
        role: 'assistant',
        lane: LANE_LABELS.workspace_callback,
        text: msg,
        composeText: clean,
      });
      await maybeSpeakReply('这是代码工程任务，已经帮你准备好填入犇马主工作区执行。', { viaVoice });
      return getStatus();
    }

    // 3b. In Guide mode (`画笔教学`), ALWAYS teach visually on screen via VLM grounding instead of mutating OS!
    const liveStForMode = await rpcCall('pilot.status').catch(() => null);
    if (!isDslLine && liveStForMode?.mode === 'guide' && hasActionVerb) {
      const grounded = await locateElementOnScreenWithVlm({ queryText: clean });
      if (grounded?.found) {
        const { cx, cy, nx, ny, radius, label } = grounded;
        lastGroundedTarget = { x: cx, y: cy, nx, ny, label, at: Date.now() };
        await rpcCall('pilot.hud_draw', { op: 'cursor', x: cx, y: cy, label: `教学指点：${label}`, ripple: true, ttl_ms: 6500 }).catch(() => null);
        await rpcCall('pilot.hud_draw', { op: 'circle', x: cx, y: cy, radius, label, ttl_ms: 6500 }).catch(() => null);
        const teachReply = `【画笔教学引导】已在屏幕 (${cx}, ${cy}) 为你高亮标出「${label}」（教学模式下仅指点不代点；切换到“智能混合”后说“帮我点一下它”即可直接代为点击）。`;
        recordConversationTurn('assistant', teachReply);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: 'AppKit 画笔教学模式',
          ok: true,
          text: teachReply,
        });
        await maybeSpeakReply(`请点击我给你圈出来的${label}。`, { viaVoice });
        return getStatus();
      }
    }

    // 4. Single-Pass Execution: try <1ms Deterministic Instant Reflex / Explicit DSL first,
    //    otherwise run our [0..1000] Skydive Closed-Loop Brain ONCE (never double-calling VLM!).
    const execParams = isDslLine
      ? { commands: [clean], deterministic_only: true }
      : { utterance: clean, deterministic_only: true };
    try {
      const report = compoundOrReasoning ? null : await executeNormalized(execParams);
      if (report?.blocked_approval_ticket) {
        const ticketId = report.blocked_approval_ticket;
        const approvalNote = (report?.notifications || []).find((n) => n?.event === 'approval_required');
        pendingApprovals.set(ticketId, { execParams, clean });
        pushFeedItem({
          kind: 'approval',
          role: 'assistant',
          lane: 'SafetyGate 高危操作护栏',
          ticketId,
          approvalState: 'pending',
          text: `检测到高风险系统动作「${clean}」（${approvalNote?.summary || '需人工确认'}），已被安全护栏拦截（票据有效期 30 秒）。请确认是否批准立即放行？`,
        });
        return getStatus();
      }

      const outcomes = Array.isArray(report?.outcomes) ? report.outcomes : [];
      if (outcomes.length > 0) {
        const firstOutcome = outcomes[0];
        const laneKey = report?.instant_matched ? 'instant' : (firstOutcome?.lane || 'cua_background');
        const laneLabel = LANE_LABELS[laneKey] || laneKey;
        const allOk = outcomes.every((o) => Boolean(o?.ok));
        const combinedDetails = outcomes
          .map((o) => o?.detail)
          .filter(Boolean)
          .join('；');
        if (
          allOk
          && (
            /(?:已启动|已在后台无感就绪|已切换并唤起|已打开并置顶显示)/.test(combinedDetails)
            || /^(?:open_app|activate_app|focus_app)\b/i.test(clean)
          )
        ) {
          rememberTargetAppFromDetail(combinedDetails);
          lastGroundedTarget = null;
          dictationArmedUntil = 0;
          dictationTargetLabel = '';
        }
        const replyMsg = allOk
          ? `已通过【${laneLabel}】完成指令「${clean}」${combinedDetails ? `（${combinedDetails}）` : ''}。`
          : `指令「${clean}」执行未成功：${combinedDetails || '未知驱动返回'}`;
        recordConversationTurn('assistant', replyMsg);
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: laneLabel,
          tierBadge: report?.instant_matched ? '⚡ 端侧直达 · 0 积分' : undefined,
          ok: allOk,
          text: replyMsg,
        });
        void maybeSpeakReply((firstOutcome.detail || replyMsg).replace(/（[^）]*）/g, ''), { viaVoice });
      } else {
        const isCreateGoal = /(新建|创建|写篇|建个|记个).*(?:笔记|文章|文档|页面)/.test(clean);
        const stepBudget = compoundOrReasoning ? 12 : (isCreateGoal ? 8 : 6);
        const loopRes = await runSkydiveClosedLoop({ goal: clean, viaVoice, maxSteps: stepBudget });
        if (loopRes?.ignoredAmbient) {
          const idx = feedItems.indexOf(userFeedEntry);
          if (idx !== -1) feedItems.splice(idx, 1);
          conversationTurns.pop();
          return getStatus();
        }
        if (!loopRes?.handled) {
          if (attachScreen && !viaVoice) {
            return recognizeScreen({ prompt: clean, recordInFeed: true });
          }
          const fallbackHint = '暂未在当前画面定位到对应操作目标，请具体说明如“在编辑区输入 今日待办”或“把新建按钮圈出来”。';
          recordConversationTurn('assistant', fallbackHint);
          pushFeedItem({
            kind: 'action',
            role: 'assistant',
            lane: '操作提示',
            ok: false,
            text: fallbackHint,
          });
          void maybeSpeakReply('没看清要操作的位置，你可以说在编辑区输入加内容。', { viaVoice });
        }
      }
    } catch (err) {
      if (attachScreen && !viaVoice && String(err?.message || '').includes('UniHub API key')) {
        return recognizeScreen({ prompt: clean, recordInFeed: true });
      }
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '执行提示',
        ok: false,
        text: `指令处理提示：${err?.message || String(err)}`,
      });
    }

    return getStatus();
  };

  const resolveApproval = async ({ ticketId, approve = true } = {}) => {
    await startDaemon();
    const pending = pendingApprovals.get(ticketId);
    const card = feedItems.find((item) => item.ticketId === ticketId);

    if (!approve) {
      pendingApprovals.delete(ticketId);
      if (card) card.approvalState = 'rejected';
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'SafetyGate 高危操作护栏',
        text: `已拒绝并撤销高危动作${pending?.clean ? `「${pending.clean}」` : ''}。`,
      });
      return getStatus();
    }

    const res = await rpcCall('pilot.approve', { ticket_id: ticketId });
    if (!res?.approved) {
      if (card) card.approvalState = 'expired';
      pendingApprovals.delete(ticketId);
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'SafetyGate 高危操作护栏',
        ok: false,
        text: '审批票据已超过 30 秒有效期或不存在，请重新发起指令。',
      });
      return getStatus();
    }

    if (card) card.approvalState = 'approved';
    pendingApprovals.delete(ticketId);

    if (pending?.execParams) {
      const replay = await executeNormalized(pending.execParams);
      const outcome = replay?.outcomes?.[0];
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: '已获批放行执行',
        ok: Boolean(outcome?.ok ?? true),
        text: `已批准并放行执行「${pending.clean}」${outcome?.detail ? `（${outcome.detail}）` : ''}。`,
      });
    }
    return getStatus();
  };

  const transcribeVoiceWav = async (wavB64) => {
    if (typeof resolveUniHubBinding !== 'function') return null;
    const binding = await resolveUniHubBinding().catch(() => null);
    if (!binding) return null;
    const wavBuf = Buffer.from(wavB64, 'base64');
    const model = binding.asrModel || 'qwen3-asr-flash';

    // 1. Official UniHub Product Credits Wallet (`managed-media` via `platformModelRuntime`)
    const platformRuntime = getPlatformModelRuntime?.();
    if (
      (binding.sttBinding?.protocol === 'managed-media' || isProductModelConfigured())
      && platformRuntime?.admitMediaTask
      && platformRuntime?.mediaDispatch
      && latestPlatformIdentity
      && platformRuntime.isMediaOperationConfigured?.(model, 'transcription') === true
    ) {
      try {
        const text = await transcribeManagedAudio({
          runtime: platformRuntime,
          identity: latestPlatformIdentity,
          model,
          callID: managedAudioCallID(undefined, 'sp_stt'),
          audio: wavBuf,
          mimeType: 'audio/wav',
        });
        if (typeof text === 'string' && text.trim()) {
          return text.trim();
        }
      } catch {
        // Fall through to Account Key binding if configured
      }
    }

    if (!binding.baseUrl || !binding.apiKey) return null;

    // 2. UniHub Account Key / LLMRouter OpenAI-SDK transcription service
    if (!fetchImpl || fetchImpl === globalThis.fetch) {
      try {
        const text = await transcribeAudio({
          audioBuffer: wavBuf,
          mimeType: 'audio/wav',
          model,
          baseURL: binding.baseUrl,
          apiKey: binding.apiKey,
          configured: true,
        });
        if (typeof text === 'string' && text.trim()) {
          return text.trim();
        }
      } catch {
        // Fall through to direct multipart fetch fallback below
      }
    }

    if (typeof fetchImpl !== 'function') return null;
    const form = new FormData();
    form.append('file', new Blob([wavBuf], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', model);
    const controller = new AbortController();
    inFlightAborts.add(controller);
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const url = `${String(binding.baseUrl).replace(/\/$/, '')}/audio/transcriptions`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${binding.apiKey}` },
        body: form,
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return typeof data?.text === 'string' && data.text.trim() ? data.text.trim() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlightAborts.delete(controller);
    }
  };

  const drainAndProcessVoiceUtterances = async () => {
    if (drainingUtterances || !voiceSessionStartedAt) return;
    drainingUtterances = true;
    const myEpoch = voiceSessionEpoch;
    try {
      const drained = await rpcCall('pilot.drain_utterances').catch(() => null);
      const rawList = Array.isArray(drained?.utterances) ? drained.utterances : [];
      const list = rawList.length > 4 ? rawList.slice(-4) : rawList;
      const batchTranscripts = [];
      let hadUnrecognizedSpeech = false;
      let lastLongDurationMs = 0;

      for (const utt of list) {
        if (!utt?.wav_b64 || myEpoch !== voiceSessionEpoch || !voiceSessionStartedAt) break;
        const snrDb = utt.snr_db !== undefined ? Number(utt.snr_db) : 15;
        const durationMs = Number(utt.duration_ms || 0);
        if (durationMs < 360 || snrDb < 8.0) {
          continue;
        }

        const targetFreshNow = Boolean(lastGroundedTarget && (Date.now() - lastGroundedTarget.at < 180_000));
        const dictationNow = Date.now() < dictationArmedUntil;
        let transcript = null;

        // Tier 1 (Local-First SenseVoice ONNX): ~25ms 0-credit decode + noise/chatter screen!
        // Automatically escalates the exact same `utt.wav_b64` to UniHub `qwen3-asr-flash` on low confidence!
        if (routingPolicy === 'local_first' && typeof utt.local_transcript === 'string' && utt.local_transcript.trim()) {
          const evalRes = evaluateLocalAsrConfidence({
            rawLocalTranscript: utt.local_transcript,
            snrDb,
            durationMs,
            hasFreshTarget: targetFreshNow,
            dictationArmed: dictationNow,
          });
          if (evalRes.decision === 'drop_local') {
            continue;
          }
          if (evalRes.decision === 'accept_local') {
            transcript = evalRes.text;
          }
        }

        if (!transcript) {
          voiceTranscribingCount += 1;
          try {
            transcript = await transcribeVoiceWav(utt.wav_b64);
          } finally {
            voiceTranscribingCount = Math.max(0, voiceTranscribingCount - 1);
          }
        }
        if (myEpoch !== voiceSessionEpoch || !voiceSessionStartedAt) break;
        if (transcript) {
          batchTranscripts.push(transcript.trim().replace(/[。]+$/, ''));
        } else if (durationMs >= 1200 && snrDb >= 12.0) {
          hadUnrecognizedSpeech = true;
          lastLongDurationMs = durationMs;
        }
      }

      if (myEpoch === voiceSessionEpoch && voiceSessionStartedAt) {
        if (batchTranscripts.length > 0) {
          const combinedTranscript = batchTranscripts.join('，');
          await sendChat({ text: combinedTranscript, attachScreen: true, viaVoice: true });
        } else if (hadUnrecognizedSpeech) {
          const secs = (lastLongDurationMs / 1000).toFixed(1);
          pushFeedItem({
            kind: 'voice_event',
            role: 'assistant',
            lane: '16kHz 实时语音捕获',
            text: `已捕获 ${secs} 秒语音片段，但未识别出清晰指令（请靠近麦克风口述）。`,
          });
        }
      }
    } finally {
      drainingUtterances = false;
    }
  };

  const hideHostMainWindow = async () => {
    if (typeof desktopPermissions?.hideHostWindow === 'function') {
      return desktopPermissions.hideHostWindow().catch(() => ({ hidden: false }));
    }
    return { hidden: false, reason: 'web-host' };
  };

  const restoreHostMainWindow = async () => {
    if (typeof desktopPermissions?.restoreHostWindow === 'function') {
      return desktopPermissions.restoreHostWindow().catch(() => ({ restored: false }));
    }
    if (platform === 'darwin' && lastKnownHostUrl && /^https?:\/\/127\.0\.0\.1:\d+/.test(lastKnownHostUrl)) {
      await execFileImpl('/usr/bin/open', [lastKnownHostUrl]).catch(() => null);
      return { restored: true, method: 'open-url' };
    }
    return { restored: false };
  };

  const formatTimerSec = (startedIso) => {
    if (!startedIso) return '';
    const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startedIso)) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  };

  const syncMascotHudState = async ({ liveStatus = null, visibleOverride = undefined, bubble = undefined } = {}) => {
    const st = liveStatus || await rpcCall('pilot.status').catch(() => null);
    if (!st) return;
    const vis = visibleOverride !== undefined
      ? Boolean(visibleOverride)
      : Boolean(st?.live_streams?.mascot_visible);
    if (!vis && visibleOverride === undefined) return;

    const micOn = Boolean(st?.live_streams?.microphone_active);
    const watchOn = Boolean(st?.live_streams?.screen_watch_active);
    const vt = st?.voice_telemetry || {};
    const speaking = micOn && (Boolean(vt.speech_active) || voiceTranscribingCount > 0);

    let state = 'idle';
    let pill = '小傻犇待命';
    if (activeLoopStepText) {
      state = 'watching';
      pill = activeLoopStepText;
    } else if (voiceTranscribingCount > 0) {
      state = 'speaking';
      pill = '正在转写执行…';
    } else if (speaking) {
      state = 'speaking';
      pill = `正在听辨 ${formatTimerSec(voiceSessionStartedAt)}`.trim();
    } else if (micOn) {
      state = 'listening';
      pill = `听音中 ${formatTimerSec(voiceSessionStartedAt)}`.trim();
    } else if (watchOn) {
      state = 'watching';
      pill = '盯屏感知中';
    }

    const payload = {
      visible: vis,
      voice_active: micOn,
      state,
      pill,
      mode_label: MODE_SHORT_LABELS[st?.mode] || '智能混合',
    };
    if (bubble) {
      payload.bubble = bubble;
      payload.bubble_ms = 3200;
    }
    await rpcCall('pilot.mascot_control', payload).catch(() => null);
  };

  const setMascotVisibility = async ({ visible, autoHide = undefined, hostUrl = '', bubble = '' } = {}) => {
    await startDaemon();
    if (hostUrl) lastKnownHostUrl = String(hostUrl);
    if (typeof autoHide === 'boolean') autoHideOnStart = autoHide;
    await syncMascotHudState({
      visibleOverride: Boolean(visible),
      bubble: bubble || (visible ? '咴~ 俺在屏幕右下角陪你干活啦！点击展开快捷操作' : undefined),
    });
    return getStatus();
  };

  const ensureMascotBackgroundLoop = () => {
    if (!mascotLoopTimer) {
      mascotLoopTimer = setInterval(async () => {
        if (mascotSyncBusy || !daemonChild) return;
        mascotSyncBusy = true;
        try {
          const drained = await rpcCall('pilot.drain_mascot_actions').catch(() => null);
          const actions = Array.isArray(drained?.actions) ? drained.actions : [];
          for (const act of actions) {
            if (act === 'toggle_voice') {
              const st = await rpcCall('pilot.status').catch(() => null);
              const currentlyOn = Boolean(st?.live_streams?.microphone_active);
              await setVoiceSession({ active: !currentlyOn, triggeredFromMascot: true });
            } else if (act === 'recognize') {
              void recognizeScreen({ recordInFeed: true }).then(() => {
                const front = latestPerception?.frontmostWindow;
                const label = front ? `${front.owner_name}${front.window_title ? ` · ${front.window_title.slice(0, 12)}` : ''}` : '当前桌面';
                return syncMascotHudState({ bubble: `看见啦：${label}` });
              }).catch(() => null);
            } else if (act === 'highlight') {
              const { label } = await highlightTargetOnHud({});
              await syncMascotHudState({ bubble: `已为你圈出：${label}` });
            } else if (act === 'restore_host') {
              await restoreHostMainWindow();
            } else if (act === 'estop') {
              voiceSessionEpoch += 1;
              voiceSessionStartedAt = null;
              abortAllInFlightActivity();
              await rpcCall('pilot.stop').catch(() => null);
              await rpcCall('pilot.mic_control', { enable: false }).catch(() => null);
              await rpcCall('pilot.watch_control', { enable: false }).catch(() => null);
              await syncMascotHudState({ bubble: '已紧急制动并停用监听！' });
            }
          }

          const st = await rpcCall('pilot.status').catch(() => null);
          if (st?.live_streams?.mascot_visible) {
            await syncMascotHudState({ liveStatus: st });
          }
        } finally {
          mascotSyncBusy = false;
        }
      }, 220);
      if (typeof mascotLoopTimer?.unref === 'function') {
        mascotLoopTimer.unref();
      }
    }

    if (!voiceDrainTimer) {
      voiceDrainTimer = setInterval(() => {
        if (!daemonChild || !voiceSessionStartedAt || drainingUtterances) return;
        void drainAndProcessVoiceUtterances().catch(() => null);
      }, 120);
      if (typeof voiceDrainTimer?.unref === 'function') {
        voiceDrainTimer.unref();
      }
    }
  };

  const setVoiceSession = async ({
    active,
    hideHost = undefined,
    hostUrl = '',
    triggeredFromMascot = false,
  } = {}) => {
    await startDaemon();
    if (hostUrl) lastKnownHostUrl = String(hostUrl);
    if (typeof hideHost === 'boolean') autoHideOnStart = hideHost;
    const enable = Boolean(active);
    if (enable) {
      voiceSessionEpoch += 1;
      await rpcCall('pilot.drain_utterances').catch(() => null);
      await rpcCall('pilot.watch_control', { enable: true }).catch(() => null);
      await rpcCall('pilot.mic_control', { enable: true });
      voiceSessionStartedAt = voiceSessionStartedAt || new Date().toISOString();
      if (!latestPerception) {
        await recognizeScreen({ recordInFeed: true }).catch(() => null);
      }
      await syncMascotHudState({
        visibleOverride: true,
        bubble: triggeredFromMascot
          ? '开始听音盯屏啦！直接开口说话~'
          : '俺在右下角盯屏听音啦！双击俺可唤回犇马',
      });
      pushFeedItem({
        kind: 'voice_event',
        role: 'assistant',
        lane: '语音伴侣会话已开启',
        text: '小傻犇已在桌面右下角悬浮待命，正在实时聆听麦克风并同步感知屏幕；直接开口说话即可提问或操控。',
      });
      if (autoHideOnStart && !triggeredFromMascot) {
        await hideHostMainWindow();
      }
    } else {
      voiceSessionEpoch += 1;
      voiceSessionStartedAt = null;
      abortAllInFlightActivity();
      await rpcCall('pilot.mic_control', { enable: false }).catch(() => null);
      await rpcCall('pilot.watch_control', { enable: false }).catch(() => null);
      await rpcCall('pilot.stop').catch(() => null);
      await syncMascotHudState({ bubble: '已结束听音，俺在右下角休息待命~' });
      pushFeedItem({
        kind: 'voice_event',
        role: 'assistant',
        lane: '语音伴侣已结束',
        text: '已停止实时麦克风聆听、语音播报与屏幕帧监控。',
      });
    }
    return getStatus();
  };

  const setTts = async ({ enable = undefined, text = '' } = {}) => {
    await startDaemon();
    if (typeof enable === 'boolean') {
      ttsEnabledPref = enable;
      await rpcCall('pilot.tts_control', { enable });
    }
    if (text && String(text).trim()) {
      await speakWithUniHubOrFallback(String(text).trim());
    }
    return getStatus();
  };

  const clearFeed = () => {
    feedItems.splice(0, feedItems.length);
    conversationTurns.splice(0, conversationTurns.length);
    lastGroundedTarget = null;
    void rpcCall('pilot.clear_memory').catch(() => null);
  };

  const getStatus = async () => {
    if (isEnterpriseMode({ env })) {
      return {
        readiness: 'enterprise_blocked',
        running: false,
        binaryFound: false,
        binarySource: 'missing',
        mcp: mcpBridge?.superPilotStatus?.() || null,
        perception: null,
        voiceTelemetry: null,
        feed: [],
      };
    }
    const bin = discoverBinary();
    const { socketPath } = resolveEndpoint();
    const running = bin.found ? await canConnectEndpoint(socketPath, 150) : false;
    let liveStatus = null;
    let doctorReport = null;
    const doctorCacheFresh = cachedDoctorReport && (Date.now() - cachedDoctorAt < 30_000);
    if (running) {
      liveStatus = await rpcCall('pilot.status').catch(() => null);
      if (doctorCacheFresh) {
        doctorReport = cachedDoctorReport;
      } else {
        doctorReport = await rpcCall('pilot.doctor').catch(() => null);
        if (doctorReport) {
          cachedDoctorReport = doctorReport;
          cachedDoctorAt = Date.now();
        }
      }
    } else if (bin.found) {
      doctorReport = doctorCacheFresh ? cachedDoctorReport : await runDoctor().catch(() => null);
      if (doctorReport && !doctorCacheFresh) {
        cachedDoctorReport = doctorReport;
        cachedDoctorAt = Date.now();
      }
    }

    const perms = doctorReport?.permissions || {};
    const permGranted = perms.accessibility !== false && perms.screen_recording !== false;
    let readiness = 'daemon_stopped';
    if (!bin.found) readiness = 'binary_missing';
    else if (!permGranted) readiness = 'permissions_required';
    else if (running && liveStatus?.ok) readiness = 'ready';

    return {
      readiness,
      running: Boolean(running && liveStatus?.ok),
      embedded: isEmbeddedMode(),
      binaryFound: bin.found,
      binarySource: bin.source,
      binaryPath: bin.binaryPath,
      version: liveStatus?.version || doctorReport?.build?.version || bin.manifestVersion || null,
      pid: daemonPid,
      startedAt: daemonStartedAt,
      socketPath,
      mode: liveStatus?.mode || doctorReport?.default_mode || 'smart_hybrid',
      routingPolicy,
      unihubConfigured: Boolean(liveStatus?.unihub_key_configured || isProductModelConfigured()),
      unihubMode: lastResolvedUniHubMeta?.unihubMode || (isProductModelConfigured() ? 'product_credits' : (liveStatus?.unihub_key_configured ? 'account_key' : 'unconfigured')),
      fastModel: lastResolvedUniHubMeta?.fastModel || liveStatus?.fast_model || 'qwen3-vl-plus',
      asrModel: lastResolvedUniHubMeta?.asrModel || 'qwen3-asr-flash',
      ttsModel: lastResolvedUniHubMeta?.ttsModel || 'qwen3-tts-flash',
      localEngines: {
        visionAneReady: platform === 'darwin',
        sherpaDylibFound: Boolean(liveStatus?.local_engines?.sherpa_dylib_found || doctorReport?.drivers?.sherpa_onnx?.found),
        senseVoiceReady: Boolean(liveStatus?.local_engines?.sensevoice_ready || isSenseVoiceInstalledSync()),
        senseVoiceDownloading,
        senseVoiceProgress,
        senseVoiceError: senseVoiceDownloadErr,
        kokoroTtsReady: await isLocalTtsModelInstalled(speechModelsDir, KOKORO_TTS_MODEL_ID).catch(() => false),
        kokoroTtsDownloading: kokoroDownloading,
        kokoroTtsProgress: kokoroProgress,
        kokoroTtsError: kokoroDownloadErr,
      },
      memory: liveStatus?.memory || null,
      frames: liveStatus?.frames || null,
      liveStreams: liveStatus?.live_streams || null,
      mascotVisible: Boolean(liveStatus?.live_streams?.mascot_visible),
      ttsEnabled: liveStatus?.live_streams?.tts_enabled !== undefined
        ? Boolean(liveStatus.live_streams.tts_enabled)
        : ttsEnabledPref,
      ttsSpeaking: Boolean(liveStatus?.live_streams?.tts_speaking),
      agentLoopStep: activeLoopStepText || null,
      autoHideOnStart,
      hostCanAutoHide: typeof desktopPermissions?.hideHostWindow === 'function',
      voiceTelemetry: liveStatus?.voice_telemetry
        ? { ...liveStatus.voice_telemetry, transcribing: voiceTranscribingCount > 0 }
        : null,
      voiceSessionStartedAt: liveStatus?.live_streams?.microphone_active ? voiceSessionStartedAt : null,
      display: doctorReport?.display || null,
      probes: doctorReport?.probes || [],
      mcp: mcpBridge?.superPilotStatus?.() || null,
      perception: latestPerception,
      feed: feedItems,
      lastError,
    };
  };

  const syncMcp = async ({ disabled = false, refresh = true, respectExistingDisabled = false } = {}) => {
    const bin = discoverBinary();
    if (!bin.found || !bin.binaryPath || !mcpBridge?.syncSuperPilot) {
      return { ok: false, conflict: false, changed: false };
    }
    const { socketPath } = resolveEndpoint();
    return mcpBridge.syncSuperPilot({
      binaryPath: bin.binaryPath,
      embedded: isEmbeddedMode(),
      socketPath,
      rpcToken,
      resourcesPath,
      disabled,
      refresh,
      respectExistingDisabled,
    });
  };

  const removeMcp = async ({ refresh = true } = {}) => {
    if (!mcpBridge?.removeSuperPilot) return { ok: true, removed: false, conflict: false };
    return mcpBridge.removeSuperPilot({ refresh });
  };

  return {
    captureHttpContext,
    discoverBinary,
    getStatus,
    runDoctor,
    startDaemon,
    stopDaemon,
    restartDaemon,
    setMode: (mode) => rpcCall('pilot.set_mode', { mode }),
    setRoutingPolicy,
    prepareLocalSpeechModels,
    execute: executeNormalized,
    captureFrame: (params = {}) => rpcCall('pilot.capture_frame', params),
    inspectScreen: (params = {}) => rpcCall('pilot.inspect_screen', params),
    recognizeScreen,
    highlightTargetOnHud,
    sendChat,
    setVoiceSession,
    setMascotVisibility,
    hideHostMainWindow,
    restoreHostMainWindow,
    resolveApproval,
    clearFeed,
    drawHud: (params = {}) => rpcCall('pilot.hud_draw', {
      ...params,
      ...(params.action && !params.op ? { op: params.action } : {}),
    }),
    setScreenWatch: (enable) => rpcCall('pilot.watch_control', { enable: Boolean(enable) }),
    setMicrophone: (enable) => rpcCall('pilot.mic_control', { enable: Boolean(enable) }),
    setTts,
    pushAudioChunk: (pcm16B64) => rpcCall('pilot.audio_chunk', { pcm16_b64: String(pcm16B64 || '') }),
    approve: (ticketId) => rpcCall('pilot.approve', { ticket_id: ticketId }),
    emergencyStop: () => {
      abortAllInFlightActivity();
      return rpcCall('pilot.stop');
    },
    syncMcp,
    removeMcp,
  };
};
