import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { isEnterpriseMode } from '../enterprise-mode.js';
import {
  CUA_SILENT_ENV,
  SUPERWAGIE_MACOS_BUNDLE_ID,
  discoverSuperPilotBinary,
  resolveComputerUseShimDir,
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
  cua_background: 'CUA 后台无感操控',
  cua_foreground: '前台接管执行',
  guide_overlay: 'AppKit 屏幕透明画笔',
  dry_run_simulated: '演练沙盒预演',
  workspace_callback: '犇马主工作区协同',
  noop: '系统等待/节流',
};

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

  let latestPerception = null;
  let voiceSessionStartedAt = null;
  let drainingUtterances = false;
  let mascotLoopTimer = null;
  let mascotSyncBusy = false;
  let autoHideOnStart = true;
  let lastKnownHostUrl = '';
  const feedItems = [];
  const pendingApprovals = new Map();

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
    && (env.OPENCHAMBER_RUNTIME === 'desktop' || Boolean(desktopPermissions))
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
    const runtimeEnv = {
      ...env,
      ...CUA_SILENT_ENV,
      SUPERPILOT_RPC_TOKEN: rpcToken,
    };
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

  const pushActiveUniHubBinding = async () => {
    try {
      const resolved = typeof resolveUniHubBinding === 'function'
        ? await resolveUniHubBinding()
        : null;
      await rpcCall('pilot.configure_unihub', {
        base_url: resolved?.baseUrl || 'https://llmrouter.quukk.com/v1',
        api_key: resolved?.apiKey || null,
        fast_model: resolved?.fastModel || 'deepseek-v4.1-flash',
        verify_model: resolved?.verifyModel || 'deepseek-v4.1-flash',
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
    if (mascotLoopTimer) {
      clearInterval(mascotLoopTimer);
      mascotLoopTimer = null;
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
      return rpcCall('pilot.doctor');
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

  const queryUniHubVision = async ({ jpegB64, prompt, activeWindows }) => {
    if (typeof resolveUniHubBinding !== 'function' || typeof fetchImpl !== 'function') return null;
    const binding = await resolveUniHubBinding().catch(() => null);
    if (!binding?.baseUrl || !binding?.apiKey) return null;
    const winSummary = (activeWindows || [])
      .slice(0, 6)
      .map((w) => `${w.owner_name}${w.window_title ? `: "${w.window_title}"` : ''} [${w.x},${w.y} ${w.width}x${w.height}]`)
      .join('; ');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const url = `${String(binding.baseUrl).replace(/\/$/, '')}/chat/completions`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${binding.apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: binding.fastModel || 'deepseek-v4.1-flash',
          max_tokens: 420,
          temperature: 0.2,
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
    }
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
    let targetWin = windowTarget;
    if (!targetWin) {
      const inspected = await rpcCall('pilot.inspect_screen', {
        force: false,
        include_jpeg_b64: false,
      }).catch(() => null);
      const wins = Array.isArray(inspected?.active_windows)
        ? inspected.active_windows
        : (latestPerception?.activeWindows || []);
      const lower = String(queryText || '').toLowerCase();
      targetWin = wins.find((w) => {
        const owner = String(w.owner_name || '').toLowerCase();
        const title = String(w.window_title || '').toLowerCase();
        return (owner && lower.includes(owner)) || (title && title.length >= 2 && lower.includes(title));
      }) || wins[0] || null;
    }

    const cx = targetWin ? Math.round(targetWin.x + targetWin.width / 2) : 855;
    const cy = targetWin ? Math.round(targetWin.y + Math.min(targetWin.height / 2, 220)) : 520;
    const label = targetWin
      ? `${targetWin.owner_name}${targetWin.window_title ? ` · ${targetWin.window_title.slice(0, 18)}` : ''}`
      : '领航伴侣视觉引导焦点';

    await rpcCall('pilot.hud_draw', {
      op: 'circle',
      x: cx,
      y: cy,
      radius: 54,
      label,
      ttl_ms: 3200,
    });

    return { cx, cy, label, targetWin };
  };

  const sendChat = async ({ text = '', attachScreen = true, viaVoice = false } = {}) => {
    const clean = String(text || '').trim();
    if (!clean) return getStatus();

    await startDaemon();
    pushFeedItem({
      kind: 'user',
      role: 'user',
      text: clean,
      viaVoice: Boolean(viaVoice),
      attachedScreen: Boolean(attachScreen),
    });

    const lower = clean.toLowerCase();

    // 1. HUD visual guide / circle target intent
    if (/(圈出|圈点|标出|画圈|指给我看|在哪|高亮|highlight|circle)/.test(lower)) {
      const { cx, cy, label } = await highlightTargetOnHud({ queryText: clean });
      pushFeedItem({
        kind: 'action',
        role: 'assistant',
        lane: 'AppKit 屏幕透明画笔',
        text: `已在桌面物理坐标 (${cx}, ${cy}) 用鼠标穿透透明画笔圈出「${label}」（3.2 秒自动淡出，不拦截任何鼠标点击，也不会污染后续截屏）。`,
      });
      return getStatus();
    }

    // 2. Screen recognition / visual Q&A intent
    const isDslLine = /^(click|double_click|right_click|move|drag|scroll|type|press|wait|open_app|web_|overlay_|delegate_workspace)\b/i.test(clean);
    const isInstant = /^(向下滚动|往下滑|往下滚|向上滚动|往上滑|往上滚|下一个标签|上一个标签|放大|缩小|清除标注|清空画笔|打开.+|启动.+|scroll |next tab|previous tab|zoom |open |clear)/i.test(clean);
    const isVisualQuestion = !isDslLine && !isInstant && (
      /(识别|看屏|屏幕上|当前窗口|正在看|分析一下|这是什么|有什么内容|看到的|总结屏幕|what|screen|window)/.test(lower)
      || (attachScreen && /[?？]/.test(clean))
    );

    if (isVisualQuestion) {
      return recognizeScreen({ prompt: clean, recordInFeed: true });
    }

    // 3. Coding / repository delegation intent
    if (!isDslLine && /(代码|仓库|分支|单测|重构|编译|提交|git|pr|bug|修复.*文件)/i.test(lower)) {
      await executeNormalized({ instruction: clean, delegate_workspace: true });
      pushFeedItem({
        kind: 'workspace',
        role: 'assistant',
        lane: LANE_LABELS.workspace_callback,
        text: `已识别为工程研发任务，领航伴侣可将该任务直接填入犇马主会话由代码智能体执行：`,
        composeText: clean,
      });
      return getStatus();
    }

    // 4. Desktop / Browser action execution (Instant Reflex, DSL, or System-1)
    const execParams = isDslLine ? { commands: [clean] } : { utterance: clean };
    try {
      const report = await executeNormalized(execParams);
      if (report?.blocked_approval_ticket) {
        const ticketId = report.blocked_approval_ticket;
        pendingApprovals.set(ticketId, { execParams, clean });
        pushFeedItem({
          kind: 'approval',
          role: 'assistant',
          lane: 'SafetyGate 高危操作护栏',
          ticketId,
          approvalState: 'pending',
          text: `检测到高风险系统动作「${clean}」，已被安全护栏拦截（票据有效期 30 秒）。请确认是否批准立即放行？`,
        });
        return getStatus();
      }

      const firstOutcome = report?.outcomes?.[0] || null;
      const laneKey = report?.instant_matched ? 'instant' : (firstOutcome?.lane || 'cua_background');
      const laneLabel = LANE_LABELS[laneKey] || laneKey;
      if (firstOutcome) {
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: laneLabel,
          ok: Boolean(firstOutcome.ok),
          text: firstOutcome.ok
            ? `已通过【${laneLabel}】完成指令「${clean}」${firstOutcome.detail ? `（${firstOutcome.detail}）` : ''}。`
            : `指令「${clean}」执行未成功：${firstOutcome.detail || '未知驱动返回'}`,
        });
      } else if (attachScreen) {
        return recognizeScreen({ prompt: clean, recordInFeed: true });
      } else {
        pushFeedItem({
          kind: 'action',
          role: 'assistant',
          lane: '领航伴侣对话',
          text: `已收到「${clean}」。可开启「附带截屏」让我结合实时桌面画面识别分析，或直接输入桌面/浏览器操控指令（如“向下滚动”、“打开飞书”、“圈出前台窗口”）。`,
        });
      }
    } catch (err) {
      if (attachScreen && String(err?.message || '').includes('UniHub API key')) {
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
    if (typeof resolveUniHubBinding !== 'function' || typeof fetchImpl !== 'function') return null;
    const binding = await resolveUniHubBinding().catch(() => null);
    if (!binding?.baseUrl || !binding?.apiKey) return null;
    const wavBuf = Buffer.from(wavB64, 'base64');
    const form = new FormData();
    form.append('file', new Blob([wavBuf], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', binding.asrModel || 'qwen3-asr-flash');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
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
    }
  };

  const drainAndProcessVoiceUtterances = async () => {
    if (drainingUtterances) return;
    drainingUtterances = true;
    try {
      const drained = await rpcCall('pilot.drain_utterances').catch(() => null);
      const list = Array.isArray(drained?.utterances) ? drained.utterances : [];
      for (const utt of list) {
        if (!utt?.wav_b64) continue;
        const transcript = await transcribeVoiceWav(utt.wav_b64);
        if (transcript) {
          await sendChat({ text: transcript, attachScreen: true, viaVoice: true });
        } else {
          const secs = ((Number(utt.duration_ms || 0)) / 1000).toFixed(1);
          pushFeedItem({
            kind: 'voice_event',
            role: 'assistant',
            lane: '16kHz 实时语音捕获',
            text: `已检测到 ${secs} 秒说话片段并完成全双工打断切片（连接 UniHub 语音模型后自动转写执行）。`,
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
    const speaking = micOn && (Boolean(vt.speech_active) || Number(vt.last_rms || 0) > 0.015);

    let state = 'idle';
    let pill = '小傻犇待命';
    if (speaking) {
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
    if (mascotLoopTimer) return;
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
            await recognizeScreen({ recordInFeed: true });
            const front = latestPerception?.frontmostWindow;
            const label = front ? `${front.owner_name}${front.window_title ? ` · ${front.window_title.slice(0, 12)}` : ''}` : '当前桌面';
            await syncMascotHudState({ bubble: `看见啦：${label}` });
          } else if (act === 'highlight') {
            const { label } = await highlightTargetOnHud({});
            await syncMascotHudState({ bubble: `已为你圈出：${label}` });
          } else if (act === 'restore_host') {
            await restoreHostMainWindow();
          } else if (act === 'estop') {
            await rpcCall('pilot.stop').catch(() => null);
            await rpcCall('pilot.mic_control', { enable: false }).catch(() => null);
            await rpcCall('pilot.watch_control', { enable: false }).catch(() => null);
            voiceSessionStartedAt = null;
            await syncMascotHudState({ bubble: '已紧急制动并停用监听！' });
          }
        }

        const st = await rpcCall('pilot.status').catch(() => null);
        if (st?.live_streams?.microphone_active) {
          await drainAndProcessVoiceUtterances().catch(() => null);
        }
        if (st?.live_streams?.mascot_visible) {
          await syncMascotHudState({ liveStatus: st });
        }
      } finally {
        mascotSyncBusy = false;
      }
    }, 700);
    if (typeof mascotLoopTimer?.unref === 'function') {
      mascotLoopTimer.unref();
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
      await rpcCall('pilot.mic_control', { enable: false }).catch(() => null);
      await rpcCall('pilot.watch_control', { enable: false }).catch(() => null);
      await rpcCall('pilot.hud_draw', { op: 'clear' }).catch(() => null);
      voiceSessionStartedAt = null;
      await syncMascotHudState({ bubble: '已结束听音，俺在右下角休息待命~' });
      pushFeedItem({
        kind: 'voice_event',
        role: 'assistant',
        lane: '语音伴侣已结束',
        text: '已停止实时麦克风聆听与屏幕帧监控。',
      });
    }
    return getStatus();
  };

  const clearFeed = () => {
    feedItems.splice(0, feedItems.length);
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
    if (running) {
      liveStatus = await rpcCall('pilot.status').catch(() => null);
      doctorReport = await rpcCall('pilot.doctor').catch(() => null);
      if (liveStatus?.live_streams?.microphone_active) {
        await drainAndProcessVoiceUtterances().catch(() => null);
      }
    } else if (bin.found) {
      doctorReport = await runDoctor().catch(() => null);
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
      unihubConfigured: Boolean(liveStatus?.unihub_key_configured),
      fastModel: liveStatus?.fast_model || 'deepseek-v4.1-flash',
      memory: liveStatus?.memory || null,
      frames: liveStatus?.frames || null,
      liveStreams: liveStatus?.live_streams || null,
      mascotVisible: Boolean(liveStatus?.live_streams?.mascot_visible),
      autoHideOnStart,
      hostCanAutoHide: typeof desktopPermissions?.hideHostWindow === 'function',
      voiceTelemetry: liveStatus?.voice_telemetry || null,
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
    discoverBinary,
    getStatus,
    runDoctor,
    startDaemon,
    stopDaemon,
    restartDaemon,
    setMode: (mode) => rpcCall('pilot.set_mode', { mode }),
    execute: executeNormalized,
    captureFrame: (params = {}) => rpcCall('pilot.capture_frame', params),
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
    approve: (ticketId) => rpcCall('pilot.approve', { ticket_id: ticketId }),
    emergencyStop: () => rpcCall('pilot.stop'),
    syncMcp,
    removeMcp,
  };
};
