/**
 * The sidebar's Xuangene group: section and bucket names, row times, and the
 * one line that explains why the task list is empty. Merged into the English
 * and Simplified Chinese dictionaries; other locales fall back to English.
 */
export const xuangeneSidebarI18n = {

  en: {
    'sessions.sidebar.xuangene.title': 'Xuangene',
    'sessions.sidebar.xuangene.pending': 'To do',
    'sessions.sidebar.xuangene.running': 'Running',
    'sessions.sidebar.xuangene.completed': 'Done',
    'sessions.sidebar.xuangene.runningBadge': 'Running',
    'sessions.sidebar.xuangene.noDirectory': 'No directory',
    'sessions.sidebar.xuangene.justNow': 'just now',
    'sessions.sidebar.xuangene.minutesAgo': '{count}m ago',
    'sessions.sidebar.xuangene.hoursAgo': '{count}h ago',
    'sessions.sidebar.xuangene.daysAgo': '{count}d ago',
    'sessions.sidebar.xuangene.stopped': 'The Xuangene runtime is not running · Open panel',
    'sessions.sidebar.xuangene.failed': 'The Xuangene runtime failed to start · Open panel',
    'sessions.sidebar.xuangene.unbound': 'No runtime is bound on this machine · Open panel',
    'sessions.sidebar.xuangene.unreachable': 'Cannot reach the server · Open panel',
    'sessions.sidebar.xuangene.empty': 'No new tasks right now',
    'sessions.sidebar.xuangene.taskMenu.openSession': 'Open session',
    'sessions.sidebar.xuangene.taskMenu.openPanel': 'Open in the Xuangene workbench',
    'sessions.sidebar.xuangene.taskMenu.copyTaskId': 'Copy task ID',
    'sessions.sidebar.xuangene.taskMenu.copyTaskIdDone': 'Task ID copied',
    'sessions.sidebar.xuangene.taskMenu.copyTaskIdFailed': 'Could not copy the task ID',
    'sessions.sidebar.xuangene.arrival.source': 'Xuangene · New task',
    'sessions.sidebar.xuangene.arrival.notifyTitle': 'Xuangene task arrived',
    'sessions.sidebar.xuangene.arrival.pickUp': 'Pick up',
    'sessions.sidebar.xuangene.arrival.later': 'Later',
    'sessions.sidebar.xuangene.arrival.enableNotifications': 'Turn on desktop notifications',
  },

  'zh-CN': {
    'sessions.sidebar.xuangene.title': '璇玑',
    'sessions.sidebar.xuangene.pending': '待办',
    'sessions.sidebar.xuangene.running': '运行中',
    'sessions.sidebar.xuangene.completed': '已完成',
    'sessions.sidebar.xuangene.runningBadge': '运行中',
    'sessions.sidebar.xuangene.noDirectory': '未指定目录',
    'sessions.sidebar.xuangene.justNow': '刚刚',
    'sessions.sidebar.xuangene.minutesAgo': '{count} 分钟前',
    'sessions.sidebar.xuangene.hoursAgo': '{count} 小时前',
    'sessions.sidebar.xuangene.daysAgo': '{count} 天前',
    'sessions.sidebar.xuangene.stopped': '璇玑运行时没在跑 · 打开面板',
    'sessions.sidebar.xuangene.failed': '璇玑运行时起不来 · 打开面板',
    'sessions.sidebar.xuangene.unbound': '这台机器还没绑定运行时 · 打开面板',
    'sessions.sidebar.xuangene.unreachable': '连不上服务器 · 打开面板',
    'sessions.sidebar.xuangene.empty': '暂时没有新任务',
    'sessions.sidebar.xuangene.taskMenu.openSession': '打开会话',
    'sessions.sidebar.xuangene.taskMenu.openPanel': '在璇玑工作台处理',
    'sessions.sidebar.xuangene.taskMenu.copyTaskId': '复制任务 ID',
    'sessions.sidebar.xuangene.taskMenu.copyTaskIdDone': '已复制任务 ID',
    'sessions.sidebar.xuangene.taskMenu.copyTaskIdFailed': '无法复制任务 ID',
    'sessions.sidebar.xuangene.arrival.source': '璇玑 · 新任务',
    'sessions.sidebar.xuangene.arrival.notifyTitle': '璇玑任务到达',
    'sessions.sidebar.xuangene.arrival.pickUp': '去接手',
    'sessions.sidebar.xuangene.arrival.later': '稍后',
    'sessions.sidebar.xuangene.arrival.enableNotifications': '开启桌面通知',
  },

} as const;
