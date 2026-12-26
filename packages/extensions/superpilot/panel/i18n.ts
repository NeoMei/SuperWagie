export type PanelLocale = 'zh-CN' | 'en';

let currentLocale: PanelLocale = 'zh-CN';

export const setPanelLocale = (raw?: string | null): PanelLocale => {
  currentLocale = raw && raw.toLowerCase().startsWith('en') ? 'en' : 'zh-CN';
  return currentLocale;
};

const DICT: Record<PanelLocale, Record<string, string>> = {
  'zh-CN': {
    title: 'SuperPilot 领航伴侣',
    subtitle: '内嵌 Rust 全双工实时音视频桌面协同引擎（共享犇马 TCC 授权链与 UniHub 模型路由）',
    stateReady: '运行就绪',
    stateStopped: '守护进程未运行',
    statePermNeeded: '需授予录屏与辅助功能权限',
    stateMissing: '未检测到引擎二进制',
    stateEnterprise: '企业管控模式已禁用',
    startDaemon: '启动引擎',
    restartDaemon: '重启引擎',
    stopDaemon: '停止引擎',
    emergencyStop: '紧急制动 (Esc×2)',
    testHud: '测试屏幕透明圈点',
    watchScreen: '持续屏幕帧差监控 (密码窗口自动涂黑)',
    liveMic: '原生 16kHz 麦克风流式打断监听',
    mcpMount: '挂载 SuperPilot 本地 MCP 工具集',
    modeTitle: '鼠标与三通道执行路由模式',
    mode_smart_hybrid: '智能混合 (默认后台免抢 · 无效时单步自动降级)',
    mode_background: '纯后台无感 (真实鼠标不动 · 焦点不抢)',
    mode_drive: '前台物理接管 (手碰键鼠毫秒级退让)',
    mode_guide: '屏幕画笔教学 (仅透明圈点讲解 · 禁点击)',
    mode_dry_run: '演练预演 (仅规划轨迹不注入系统事件)',
    memoryTitle: '128K 滚动计算机记忆与环形帧库',
    driversTitle: '内嵌驱动与隐私护栏探针',
    unihubManaged: '模型与语音路由由犇马 UniHub 统一托管',
    actionFailed: '操作执行失败',
  },
  en: {
    title: 'SuperPilot Companion',
    subtitle: 'Embedded Rust full-duplex voice & vision desktop engine (shared TCC & UniHub routing)',
    stateReady: 'Ready',
    stateStopped: 'Daemon Stopped',
    statePermNeeded: 'Permissions Required',
    stateMissing: 'Binary Missing',
    stateEnterprise: 'Disabled by Enterprise Policy',
    startDaemon: 'Start Engine',
    restartDaemon: 'Restart Engine',
    stopDaemon: 'Stop Engine',
    emergencyStop: 'Emergency Stop (Esc×2)',
    testHud: 'Test Click-Through HUD Ink',
    watchScreen: 'Continuous Screen Watch (Auto Password Blackout)',
    liveMic: 'Native 16kHz Microphone Barge-In Stream',
    mcpMount: 'Mount SuperPilot Local MCP Tools',
    modeTitle: 'Pointer & 3-Tier Execution Mode',
    mode_smart_hybrid: 'Smart Hybrid (Background first · auto-escalate on noop)',
    mode_background: 'Background Only (Zero cursor move or focus steal)',
    mode_drive: 'Foreground Drive (Instant yield on human touch)',
    mode_guide: 'Visual Guide (Transparent HUD ink only · never clicks)',
    mode_dry_run: 'Dry Run (Simulate actions without OS injection)',
    memoryTitle: '128K Rolling Computer Memory & Bounded Frame Ring',
    driversTitle: 'Embedded Drivers & Privacy Guardrail Probes',
    unihubManaged: 'Models & speech managed automatically via SuperWagie UniHub',
    actionFailed: 'Action failed',
  },
};

export const t = (key: string): string => DICT[currentLocale][key] ?? key;
