/** Panel copy lives inside the guest iframe; host ready events pick the language. */
const messages = {
  'title': { 'zh-CN': '璇玑工作台', en: 'Xuangene Workbench' },
  'footer': { 'zh-CN': '本扩展会在本机执行 xuangene 命令。', en: 'This extension runs xuangene commands on this machine.' },

  'kind.running': { 'zh-CN': '运行中', en: 'Running' },
  'kind.stopped': { 'zh-CN': '已停止', en: 'Stopped' },
  'kind.installing': { 'zh-CN': '安装中', en: 'Installing' },
  'kind.updating': { 'zh-CN': '升级中', en: 'Updating' },
  'kind.notInstalled': { 'zh-CN': '未安装', en: 'Not installed' },
  'kind.unresponsive': { 'zh-CN': '无响应', en: 'Unresponsive' },
  'kind.error': { 'zh-CN': '出错', en: 'Error' },

  'phase.script': { 'zh-CN': '正在下载并安装 CLI', en: 'Downloading and installing the CLI' },
  'phase.setup': { 'zh-CN': '正在配置', en: 'Configuring' },
  'phase.login': { 'zh-CN': '等待浏览器登录', en: 'Waiting for the browser sign-in' },
  'phase.workspace': { 'zh-CN': '正在创建工作区', en: 'Creating the workspace' },
  'phase.daemon': { 'zh-CN': '正在启动守护进程', en: 'Starting the daemon' },
  'phase.done': { 'zh-CN': '已完成', en: 'Finished' },
  'phase.start': { 'zh-CN': '正在启动', en: 'Starting' },
  'phase.update': { 'zh-CN': '正在升级', en: 'Updating' },
  'phase.working': { 'zh-CN': '正在处理', en: 'Working' },

  'installwiz.title': { 'zh-CN': '安装璇玑 CLI', en: 'Install the Xuangene CLI' },
  'installwiz.step.script': { 'zh-CN': '安装 CLI', en: 'Install the CLI' },
  'installwiz.step.login': { 'zh-CN': '登录璇玑账号', en: 'Sign in to Xuangene' },
  'installwiz.step.daemon': { 'zh-CN': '启动守护进程', en: 'Start the daemon' },
  'installwiz.login.hint': { 'zh-CN': '已在浏览器中打开，请完成登录', en: 'The browser is open; finish signing in there' },
  'installwiz.login.handoffHint': {
    'zh-CN': '正在用当前犇马账号登录璇玑…',
    en: 'Signing in to Xuangene as your Ben Ma account…',
  },
  'installwiz.workspace.hint': {
    'zh-CN': '账号下还没有工作区，已在浏览器打开创建页，完成后自动继续',
    en: 'This account has no workspace yet; the creation page is open in your browser and this continues by itself',
  },
  'installwiz.login.reopen': { 'zh-CN': '重新打开登录页 ↗', en: 'Reopen the sign-in page ↗' },
  'installwiz.login.expiry': { 'zh-CN': '5 分钟内有效', en: 'valid for 5 minutes' },
  'installwiz.remote': {
    'zh-CN': '如果犇马跑在另一台机器上，请在运行 CLI 的那台机器上完成登录。',
    en: 'If the app runs on another machine, sign in on the machine that runs the CLI.',
  },
  'installwiz.cancel': { 'zh-CN': '取消', en: 'Cancel' },
  'installwiz.cancelLogin': { 'zh-CN': '登录已完成，取消不会撤销登录', en: 'Signed in already; cancelling does not undo it' },
  'installwiz.cancelConfirm': { 'zh-CN': '确认取消', en: 'Cancel anyway' },
  'installwiz.close': { 'zh-CN': '关闭', en: 'Close' },
  'installwiz.retry': { 'zh-CN': '重试', en: 'Retry' },
  'installwiz.outputs': { 'zh-CN': '查看安装输出', en: 'Show install output' },
  'installwiz.cancelled': { 'zh-CN': '已取消安装', en: 'Install cancelled' },
  'installwiz.done.running': { 'zh-CN': '运行中', en: 'running' },
  'installwiz.done.autostart': { 'zh-CN': '开机自启已开启', en: 'starts at login' },
  'installwiz.done.autostartOff': { 'zh-CN': '开机自启没开成', en: 'starts at login: off' },
  'installwiz.done.autoClose': { 'zh-CN': '2 秒后自动关闭', en: 'Closing automatically in 2 seconds' },
  'installwiz.busy': {
    'zh-CN': '配置已保存，任务结束后需重启守护进程才会生效',
    en: 'Configuration saved; restart the daemon after the running work finishes',
  },
  'installwiz.autostartFailed': {
    'zh-CN': '已装好，开机自启没开成，可在面板里再试',
    en: 'Installed; start at login could not be enabled and can be retried in the panel',
  },
  'installwiz.fail.script': { 'zh-CN': '安装脚本没有跑完：{detail}', en: 'The install script did not finish: {detail}' },
  'installwiz.fail.binary': { 'zh-CN': '装好了但 CLI 起不来，重试或手动安装', en: 'The CLI was installed but will not run; retry or install manually' },
  'installwiz.fail.setup': { 'zh-CN': '登录没有完成，重试或查看安装输出', en: 'The sign-in did not finish; retry or read the install output' },
  'installwiz.fail.timeout': { 'zh-CN': '登录超时，重新打开登录页再试', en: 'The sign-in timed out; reopen the sign-in page and try again' },
  'installwiz.fail.daemon': { 'zh-CN': '已登录，守护进程没有启动，点「启动」再试', en: 'Signed in, but the daemon did not start; press Start and try again' },
  'installwiz.fail.channel': {
    'zh-CN': '连不上发布渠道，检查网络；恢复后按钮会自己出现',
    en: 'Cannot reach the release channel; check the network and the button returns by itself',
  },

  'action.install': { 'zh-CN': '一键安装', en: 'Install' },
  'action.restart': { 'zh-CN': '重启', en: 'Restart' },
  'action.stop': { 'zh-CN': '停止', en: 'Stop' },
  'action.stopConfirm': { 'zh-CN': '确认停止？', en: 'Stop anyway?' },
  'action.start': { 'zh-CN': '启动', en: 'Start' },
  'action.logs': { 'zh-CN': '日志', en: 'Log' },
  'action.check': { 'zh-CN': '检查', en: 'Check' },
  'action.checking': { 'zh-CN': '检查中', en: 'Checking' },
  'action.retry': { 'zh-CN': '重试', en: 'Retry' },
  'action.update': { 'zh-CN': '更新到 {version}', en: 'Update to {version}' },
  'action.autostart': { 'zh-CN': '开机自启', en: 'Start at login' },
  'action.settings': { 'zh-CN': '设置', en: 'Settings' },

  'card.name': { 'zh-CN': '璇玑 CLI', en: 'Xuangene CLI' },
  'card.started': { 'zh-CN': '{time} 启动', en: 'Started {time}' },
  'consequence.autoUpdateOff': {
    'zh-CN': '自动更新已关闭，新版本不会自动安装',
    en: 'Auto-update is off; new versions will not install themselves',
  },
  'consequence.autostartOff': {
    'zh-CN': '开机自启已关闭，重启电脑后不会自动接收任务',
    en: 'Start at login is off; tasks will not arrive after a reboot',
  },
  'consequence.autostartUnavailable': {
    'zh-CN': '开机自启不可用：{reason}',
    en: 'Start at login unavailable: {reason}',
  },
  'settings.region': { 'zh-CN': '自动更新与开机自启', en: 'Auto-update and start at login' },
  'settings.savedHint': {
    'zh-CN': '改动立即生效并自动保存',
    en: 'Changes apply and save immediately',
  },
  'autostart.why': {
    'zh-CN': '登录系统后自动启动璇玑 CLI，重启电脑后也能继续接收任务',
    en: 'Starts the Xuangene CLI when you log in, so tasks keep arriving after a reboot',
  },
  'card.probing': { 'zh-CN': '正在检查发布渠道…', en: 'Checking the release channel…' },
  'card.installPromise': {
    'zh-CN': '自动完成下载、登录和守护进程启动',
    en: 'Downloads, signs in, and starts the daemon.',
  },
  'card.installUnavailable': {
    'zh-CN': '自动安装暂不可用（发布渠道未响应）。请按璇玑官方文档手动安装 CLI，装好后回到本面板；渠道恢复后这里会自动出现安装按钮。',
    en: 'Automatic install is unavailable: the release channel did not answer. Install the CLI manually following the Xuangene documentation, then reopen this panel. The install button returns by itself once the channel is back.',
  },
  'card.using': { 'zh-CN': '当前使用：{path}（{managedBy}）', en: 'In use: {path} ({managedBy})' },
  'card.versionDrift': {
    'zh-CN': '运行的 {running}，磁盘上是 {disk}，重启后生效',
    en: 'Running {running}, on disk {disk}; a restart applies it',
  },
  'card.archDrift': {
    'zh-CN': '当前 CLI 是 {binary}，犇马运行在 {host} 下',
    en: 'The CLI is {binary}; the app runs as {host}',
  },
  'card.stopWarning': {
    'zh-CN': '停止会中断这台机器上正在运行的任务。',
    en: 'Stopping interrupts tasks running on this machine.',
  },
  'card.stoppedHint': {
    'zh-CN': '任务不会被接收，工作流会卡在这一步',
    en: 'Tasks are not accepted; workflows stop at this step',
  },
  'card.relogin': { 'zh-CN': '重新登录…', en: 'Sign in again…' },
  'card.reloginConfirmTitle': { 'zh-CN': '重新登录璇玑 CLI', en: 'Sign in to Xuangene again' },
  'card.reloginConfirmBody': {
    'zh-CN': '这会打开浏览器重新授权。登录完成后守护进程会重启；如果手头有任务在跑，守护进程不会被打断。',
    en: 'This opens the browser to authorize again. When it finishes, the daemon restarts; if a task is running, it is left alone.',
  },
  'card.reloginConfirmOk': { 'zh-CN': '继续登录', en: 'Continue' },
  'card.installHttp': {
    'zh-CN': '连不上发布渠道（HTTP {status}），检查网络；恢复后按钮会自己出现',
    en: 'Cannot reach the release channel (HTTP {status}); check the network and the button returns by itself',
  },
  'card.installNetwork': {
    'zh-CN': '连不上发布渠道：{reason}',
    en: 'Cannot reach the release channel: {reason}',
  },
  'card.wizardHint': { 'zh-CN': '正在安装，点这里查看进度', en: 'Installing; click here for the details' },

  'upd.available': { 'zh-CN': '可更新到 {version}', en: 'Update available: {version}' },
  'upd.latest': { 'zh-CN': '已是最新', en: 'Up to date' },
  'upd.packageHint': {
    'zh-CN': '由系统包管理器维护，请用对应的包管理器升级。',
    en: 'Managed by the system package manager. Upgrade it with that package manager.',
  },
  'upd.unknownHint': {
    'zh-CN': '无法判断安装来源，扩展不会覆盖它。',
    en: 'The install source is unknown; the extension will not overwrite it.',
  },
  'upd.rowFailed': { 'zh-CN': '上次检查没有通过', en: 'The last check failed' },

  'job.done': { 'zh-CN': '安装完成', en: 'Installed' },
  'job.doneNotRunning': { 'zh-CN': '安装完成，daemon 未运行', en: 'Installed, but the daemon is not running' },
  'job.failed': { 'zh-CN': '安装失败：{reason}', en: 'Install failed: {reason}' },
  'job.recoveryFailed': {
    'zh-CN': '旧版本已还原，但 daemon 没能重新启动，可手动执行 xuangene daemon start。',
    en: 'The previous version was restored, but the daemon did not start again. Run xuangene daemon start.',
  },
  'job.rollbackFailed': {
    'zh-CN': '旧版本恢复失败，请重新安装。',
    en: 'Could not restore the previous version. Reinstall it.',
  },
  'job.rollbackAndRecoveryFailed': {
    'zh-CN': '旧版本可能未恢复，且 daemon 未启动；请重新安装。',
    en: 'The previous version may not be restored and the daemon did not start. Reinstall.',
  },
  'job.recordNotWritten': {
    'zh-CN': '已安装，但安装记录未写入；请重新安装以修复。',
    en: 'Installed, but the install record was not written. Reinstall to repair it.',
  },

  'cfg.cliUnsupportedShort': { 'zh-CN': '当前 CLI 版本不支持', en: 'This CLI version is not supported' },
  'cfg.unsupportedShort': { 'zh-CN': '本机不支持', en: 'Not supported here' },
  'cfg.unknownShort': { 'zh-CN': '无法读取', en: 'Unknown' },
  'cfg.toastOn': { 'zh-CN': '已开启开机自启', en: 'Start at login enabled' },
  'cfg.toastOff': { 'zh-CN': '已关闭开机自启', en: 'Start at login disabled' },
  'cfg.toastFailed': { 'zh-CN': '设置开机自启失败', en: 'Could not change the login setting' },

  'autoUpdate.label': { 'zh-CN': '自动更新', en: 'Auto-update' },
  'autoUpdate.why': {
    'zh-CN': '只在没有任务运行时升级到新版本，不会打断正在进行的任务',
    en: 'Updates to a new version only while no task is running, so work is never interrupted',
  },
  'autoUpdate.unsupported': { 'zh-CN': '仅支持本扩展下载安装的 CLI', en: 'Only for CLIs installed by this extension' },
  'autoUpdate.toastFailed': { 'zh-CN': '设置自动更新失败', en: 'Could not change the auto-update setting' },

  'cold.title': { 'zh-CN': '正在启动本地服务…', en: 'Starting the local service…' },
  'cold.body': {
    'zh-CN': '首次打开面板要拉起一个本地进程，通常几秒内完成。',
    en: 'The first open starts a local process; it usually takes a few seconds.',
  },

  'toast.stopped': { 'zh-CN': '已停止', en: 'Stopped' },
  'toast.stopFailed': { 'zh-CN': '停止失败', en: 'Could not stop' },
  'toast.restarted': { 'zh-CN': '已重启', en: 'Restarted' },
  'toast.restartFailed': { 'zh-CN': '重启失败', en: 'Could not restart' },
  'toast.startRequested': { 'zh-CN': '已发起启动', en: 'Start requested' },
  'toast.startFailed': { 'zh-CN': '启动失败', en: 'Could not start' },
  'toast.serviceDown': { 'zh-CN': '本地服务不可用，请稍后重试', en: 'The local service is unavailable. Try again shortly.' },
  'toast.logFailed': { 'zh-CN': '打不开日志窗口，稍后再试', en: 'Could not open the log window. Try again shortly.' },
  'toast.withDetail': { 'zh-CN': '{message}：{detail}', en: '{message}: {detail}' },
  'toast.checkLog': { 'zh-CN': '{message}，请查看 xuangene 日志', en: '{message}. See the xuangene log' },

  'identity.syncing': { 'zh-CN': '正在同步璇玑身份…', en: 'Syncing Xuangene identity…' },
  'identity.handoffFailed': {
    'zh-CN': '没能从犇马取得璇玑登录凭据，请稍后重试',
    en: 'Could not get a Xuangene sign-in code from Bēn Mǎ; try again.',
  },
  'identity.unavailable': {
    'zh-CN': '无法确认犇马登录身份，请稍后重试',
    en: 'Could not confirm the Bēn Mǎ sign-in identity; try again.',
  },
  'identity.setupFallback': {
    'zh-CN': '犇马尚未登录，将使用浏览器完成璇玑登录',
    en: 'Not signed in to Bēn Mǎ; continuing with browser sign-in for Xuangene.',
  },
  'identity.loginFailed': {
    'zh-CN': '璇玑自动登录失败，请稍后重试',
    en: 'Automatic Xuangene sign-in failed; try again.',
  },

  'tasks.todo': { 'zh-CN': '待办', en: 'Todo' },
  'tasks.running': { 'zh-CN': '运行中', en: 'Running' },
  'tasks.completedTag': { 'zh-CN': '已完成', en: 'Completed' },
  'tasks.sessionWorking': { 'zh-CN': '会话处理中', en: 'Session working' },
  'tasks.fromNode': { 'zh-CN': '来自节点 {node}', en: 'From node {node}' },
  'tasks.lastReply': { 'zh-CN': '最后回传 {ago}', en: 'Last reply {ago}' },
  'tasks.handoffFailed': { 'zh-CN': '上次接手失败：{reason}', en: 'Previous handoff failed: {reason}' },
  'tasks.failedTag': { 'zh-CN': '失败', en: 'Failed' },
  'tasks.preparing': { 'zh-CN': '正在准备…', en: 'Preparing…' },
  'tasks.unconfirmedSession': { 'zh-CN': '有会话，未确认', en: 'Session, unconfirmed' },
  'tasks.unconfirmedNone': { 'zh-CN': '未确认', en: 'Unconfirmed' },
  'tasks.createFailed': { 'zh-CN': '未建出会话', en: 'No session' },
  'tasks.createFailedReason': {
    'zh-CN': '建会话失败，也没能放回：{reason}',
    en: 'Could not create the session, and it could not go back: {reason}',
  },
  'tasks.sessionBuilt': {
    'zh-CN': '会话已建好，绑定回执还没到',
    en: 'The session is ready; the bind receipt has not arrived.',
  },
  'tasks.claimedNoSession': { 'zh-CN': '已认领，没有建出会话', en: 'Claimed, but no session was created.' },
  'tasks.action.take': { 'zh-CN': '接手', en: 'Take over' },
  'tasks.action.retryConfirm': { 'zh-CN': '重试确认', en: 'Retry confirm' },
  'tasks.action.openSession': { 'zh-CN': '打开会话', en: 'Open session' },
  'tasks.action.openingSession': { 'zh-CN': '正在打开…', en: 'Opening…' },
  'tasks.action.open': { 'zh-CN': '打开', en: 'Open' },
  'tasks.action.returnTodo': { 'zh-CN': '放回待办', en: 'Return to todo' },
  'tasks.action.retryHandoff': { 'zh-CN': '重新接手', en: 'Try again' },
  'tasks.offline': {
    'zh-CN': '本机任务暂时同步不上，先显示上次取到的列表',
    en: 'Task sync is offline; showing the last list we received.',
  },
  'tasks.notBound': {
    'zh-CN': '这台机器还没绑定璇玑节点',
    en: 'This machine is not bound to a Xuangene node yet.',
  },
  'tasks.notFound': {
    'zh-CN': '节点已绑定，但服务器上找不到这台机器',
    en: 'The node is bound, but the server does not list this machine.',
  },
  'tasks.unknown': { 'zh-CN': '任务状态未知', en: 'Task status unknown.' },
  'tasks.errorOld': {
    'zh-CN': 'xuangene 版本太旧，任务命令用不了，请先升级',
    en: 'xuangene is too old for task commands; update it first.',
  },
  'tasks.errorDaemon': {
    'zh-CN': 'daemon 还没启动，先启动 daemon 再看任务',
    en: 'The daemon is not running; start it to see tasks.',
  },
  'tasks.errorLoad': {
    'zh-CN': '任务列表没读到，稍后会自动重试',
    en: 'Could not read the task list; retrying shortly.',
  },
  'tasks.promptMissing': {
    'zh-CN': '会话已建，但首轮说明没送到；换一个有效目录重试',
    en: 'The session was created but the first prompt never arrived; retry in an existing directory.',
  },
  'tasks.promptMissingTag': { 'zh-CN': '首轮未送达', en: 'Prompt not sent' },
  'tasks.action.retryDirectory': { 'zh-CN': '换目录重试', en: 'Retry in another directory' },
  'tasks.openSessionFailed': {
    'zh-CN': '会话没打开，稍后再试',
    en: 'The session did not open; try again.',
  },
  'tasks.openSessionNotFound': {
    'zh-CN': '找不到这个会话，可能已删除或属于其他运行环境',
    en: 'This session could not be found; it may have been deleted or belong to another runtime.',
  },
  'tasks.roles': { 'zh-CN': '关联工作流', en: 'Linked workflows' },
  'tasks.rolesEmpty': {
    'zh-CN': '还没有工作流关联到这台机器',
    en: 'No workflow is linked to this machine yet',
  },
  'tasks.workspaceEmpty': {
    'zh-CN': '本机在该工作区还没有可接手的工作流',
    en: 'This machine has no workflow it can take in this workspace yet',
  },
  'tasks.workspaceError': {
    'zh-CN': '这个工作区暂时读不到',
    en: 'This workspace could not be read right now',
  },
  'tasks.workspacePrefix': { 'zh-CN': '工作空间', en: 'Workspace' },
  'tasks.workspaceUntitled': { 'zh-CN': '未命名工作空间', en: 'Untitled workspace' },
  'tasks.rolesMore': { 'zh-CN': '还有 {n} 个', en: '{n} more' },
  'tasks.noProject': { 'zh-CN': '未关联项目', en: 'No project' },
  'tasks.untitledProject': { 'zh-CN': '未命名项目', en: 'No title project' },
  'tasks.projectGroup': { 'zh-CN': '项目 · {name}', en: 'Project · {name}' },
  'tasks.emptyQueue': { 'zh-CN': '没有待办任务', en: 'No tasks waiting' },
  'tasks.openWorkflow': { 'zh-CN': '在平台打开工作流', en: 'Open the workflow on the platform' },
  'tasks.copyWorkflowId': { 'zh-CN': '复制工作流 ID', en: 'Copy workflow ID' },
  'tasks.copiedWorkflowId': { 'zh-CN': '已复制工作流 ID', en: 'Copied workflow ID' },
  'tasks.copyFailed': { 'zh-CN': '复制失败', en: 'Could not copy' },
  'tasks.openFailed': { 'zh-CN': '打开失败', en: 'Could not open' },
  'tasks.attempt': { 'zh-CN': '第 {count} 轮', en: 'Round {count}' },
  'tasks.resumedRound': { 'zh-CN': '第 {count} 轮 · 已续跑', en: 'Round {count} · resumed' },
  'tasks.reworkReason': { 'zh-CN': '打回原因：{reason}', en: 'Rework reason: {reason}' },
  'tasks.reworkNoSession': {
    'zh-CN': '上一轮没有留下可以继续的会话',
    en: 'The previous round left no session to continue.',
  },
  'tasks.reworkDirectoryGone': {
    'zh-CN': '上一轮的工作目录不可用',
    en: 'The work directory from the previous round is unusable.',
  },
  'tasks.viewRun': { 'zh-CN': '在璇玑平台查看运行 ↗', en: 'View run on Xuangene ↗' },
  'tasks.viewRunHint': {
    'zh-CN': '在浏览器中打开璇玑平台，查看这次任务在工作流里的运行情况',
    en: "Open the Xuangene platform in the browser to see this task's run in its workflow",
  },
  'tasks.runningFor': { 'zh-CN': '已运行 {duration}', en: 'Running for {duration}' },
  'tasks.runActivity': { 'zh-CN': '{ago}有活动', en: 'Active {ago}' },
  'tasks.byRuntime': { 'zh-CN': '由 {name} 执行', en: 'Run by {name}' },
  'tasks.stale': { 'zh-CN': '可能已失联', en: 'Possibly disconnected' },
  'tasks.platformOnline': { 'zh-CN': '平台在线', en: 'Platform online' },
  'tasks.platformOffline': { 'zh-CN': '平台离线', en: 'Platform offline' },
  'tasks.syncedAt': { 'zh-CN': '{time}同步', en: 'Synced {time}' },
  'tasks.fromWorkflow': { 'zh-CN': '来自工作流 {workflow}', en: 'From workflow {workflow}' },

  'time.now': { 'zh-CN': '刚刚', en: 'just now' },
  'time.started': { 'zh-CN': '刚刚开始', en: 'Just started' },
  'time.minutes': { 'zh-CN': '{n} 分钟前', en: '{n} min ago' },
  'time.hours': { 'zh-CN': '{n} 小时前', en: '{n} h ago' },
  'time.yesterday': { 'zh-CN': '昨天 {time}', en: 'Yesterday {time}' },
  'time.days': { 'zh-CN': '{n} 天前', en: '{n} d ago' },
  'time.durationMinutes': { 'zh-CN': '{n} 分钟', en: '{n} min' },
  'time.durationHours': { 'zh-CN': '{n} 小时', en: '{n} h' },
  'time.durationDays': { 'zh-CN': '{n} 天', en: '{n} d' },

  'handoff.title': { 'zh-CN': '接手任务', en: 'Take over task' },
  'handoff.projectLabel': { 'zh-CN': '项目：', en: 'Project: ' },
  'handoff.workflowLabel': { 'zh-CN': '工作流：', en: 'Workflow: ' },
  'handoff.loading': { 'zh-CN': '正在读取任务…', en: 'Loading the task…' },
  'handoff.loadFailed': {
    'zh-CN': '任务内容没读到，可以关掉重试。',
    en: 'Could not load the task. Close this and try again.',
  },
  'handoff.contextExpand': { 'zh-CN': '展开全文', en: 'Show full text' },
  'handoff.detailExpand': { 'zh-CN': '展开任务描述', en: 'Expand task description' },
  'handoff.attachmentsMore': { 'zh-CN': '还有 {n} 个', en: '{n} more' },
  'handoff.directory': { 'zh-CN': '运行目录', en: 'Working directory' },
  'handoff.directoryPick': { 'zh-CN': '从已有项目选择…', en: 'Pick an existing project…' },
  'handoff.directoryPlaceholder': { 'zh-CN': '输入目录路径', en: 'Type a directory path' },
  'handoff.browse': { 'zh-CN': '浏览…', en: 'Browse…' },
  'handoff.directoryMissing': { 'zh-CN': '这个目录不存在了，重新选一个', en: 'That directory is gone; pick another one' },
  'handoff.promptNotSent': {
    'zh-CN': '首轮说明没送到，任务稍后会自动回到待办',
    en: 'The first prompt was not delivered; the task will return to the queue shortly.',
  },
  'retry.title': { 'zh-CN': '换目录重试', en: 'Retry in another directory' },
  'retry.hint': {
    'zh-CN': '选一个已存在的目录；会在那里新建会话并重发首轮说明。',
    en: 'Pick an existing directory; a new session is created there and the first prompt is sent again.',
  },
  'retry.confirm': { 'zh-CN': '重试', en: 'Retry' },
  'retry.ok': { 'zh-CN': '已换到新目录并重新绑定', en: 'Switched to the new directory' },
  'retry.failed': { 'zh-CN': '换目录失败，稍后再试', en: 'Could not retry in another directory; try again.' },
  'handoff.directoryUsed': { 'zh-CN': '{path}（上次用过）', en: '{path} (used last time)' },
  'handoff.projectsEmpty': {
    'zh-CN': '这台机器还没有已注册项目，直接填路径',
    en: 'No projects on this machine yet; type a path instead',
  },
  'handoff.projectsError': {
    'zh-CN': '项目列表读取失败，直接填路径也能接手',
    en: 'Could not read the project list; typing a path still works',
  },
  'handoff.model': { 'zh-CN': '模型', en: 'Model' },
  'handoff.modelDefault': { 'zh-CN': '沿用当前默认模型', en: 'Current default model' },
  'handoff.modelHint': {
    'zh-CN': '建完会话后仍可在会话里改。',
    en: 'You can change it in the session afterwards.',
  },
  'handoff.failureCreate': {
    'zh-CN': '没能在这个目录建出会话。重试，或换一个目录',
    en: 'Could not create a session in this directory. Try again, or pick another one.',
  },
  'handoff.failureModel': {
    'zh-CN': '模型未能生效，已取消接手，请重选模型重试',
    en: 'The model did not apply; the handoff was cancelled. Pick a model and try again.',
  },
  'handoff.failureBind': {
    'zh-CN': '会话已建好，但绑定回执没有收到，可以重试确认',
    en: 'The session is ready, but the bind receipt did not arrive. Retry the confirmation.',
  },
  'handoff.cancel': { 'zh-CN': '取消', en: 'Cancel' },
  'handoff.confirm': { 'zh-CN': '确定', en: 'Confirm' },
  'handoff.retry': { 'zh-CN': '重试', en: 'Retry' },
  'handoff.step.claim': { 'zh-CN': '认领', en: 'Claim' },
  'handoff.step.session': { 'zh-CN': '建会话', en: 'Create session' },
  'handoff.step.bind': { 'zh-CN': '绑定', en: 'Bind' },
  'handoff.conflictRunning': {
    'zh-CN': '这个任务已经有会话了，去「运行中」打开',
    en: 'This task already has a session; open it from Running.',
  },
  'handoff.conflictUnknown': { 'zh-CN': '这个任务已被接手', en: 'This task was taken over' },
  'handoff.conflictCompleted': { 'zh-CN': '这个任务已经完成了，不能再接手', en: 'This task is already completed.' },
  'handoff.conflictStopped': {
    'zh-CN': '工作流已停止，这个任务不用再接手了',
    en: 'The workflow was stopped; there is nothing left to take over.',
  },
  'handoff.conflictStale': { 'zh-CN': '任务状态刚刚变了，刷新一下再试', en: 'The task just changed; refresh and try again.' },
  'handoff.taskGone': {
    'zh-CN': '这个任务已经不在当前机器上了，刷新一下',
    en: 'This task is no longer on this machine; refresh.',
  },
  'handoff.daemonDown': { 'zh-CN': '本机 daemon 还没启动，先启动 daemon', en: 'The local daemon is not running; start it first.' },
  'handoff.cliTooOld': { 'zh-CN': 'xuangene 版本太旧，先升级', en: 'xuangene is too old; update it first.' },
  'handoff.claimFailed': { 'zh-CN': '认领失败，稍后再试', en: 'Could not claim it; try again.' },
  'handoff.submitFailed': {
    'zh-CN': '提交时出错了，可以重试或取消。',
    en: 'Something failed while submitting; retry or cancel.',
  },
  'handoff.createReleased': { 'zh-CN': '任务已放回待办。', en: 'The task went back to the queue.' },
  'handoff.createHeld': { 'zh-CN': '任务仍由本机持有。', en: 'This machine still holds the task.' },
  'handoff.done': { 'zh-CN': '已接手', en: 'Taken over' },
  'handoff.retryOk': { 'zh-CN': '绑定已确认', en: 'Bind confirmed' },
  'handoff.retryFailed': { 'zh-CN': '确认失败，稍后再试', en: 'Could not confirm the bind; try again.' },
  'tasks.action.returned': { 'zh-CN': '已放回待办', en: 'Returned to the queue' },
  'tasks.action.returnFailed': { 'zh-CN': '放回失败，稍后再试', en: 'Could not return it; try again.' },

  'err.cli-not-installed': { 'zh-CN': '未检测到璇玑 CLI。', en: 'No Xuangene CLI detected.' },
  'err.release-inconsistent': {
    'zh-CN': '发布清单与渠道版本不一致，已拒绝安装。',
    en: 'The manifest does not match the release version; refusing to install.',
  },
  'err.binary-not-runnable': {
    'zh-CN': '检测到璇玑 CLI，但它无法运行（可能被系统策略拦截）。',
    en: 'A Xuangene CLI was found but cannot run (system policy may be blocking it).',
  },
  'err.daemon-timeout': {
    'zh-CN': '璇玑 daemon 无响应：3 秒内没有返回状态。',
    en: 'The Xuangene daemon did not answer within 3 seconds.',
  },
  'err.daemon-error': { 'zh-CN': '璇玑 daemon 命令执行失败。', en: 'The Xuangene daemon command failed.' },
  'err.daemon-probe-failed': {
    'zh-CN': '璇玑 daemon 状态探测失败：CLI 能运行，但读不到 daemon 状态。',
    en: 'The CLI runs, but its daemon status could not be read.',
  },
  'err.daemon-restart-failed': {
    'zh-CN': '已安装，但没能启动 daemon。可手动执行 xuangene daemon start。',
    en: 'Installed, but the daemon did not start. Run xuangene daemon start when convenient.',
  },
  'err.version-mismatch.install': {
    'zh-CN': '安装包版本与清单不一致，已取消安装。',
    en: 'The artifact does not match the version in the manifest; the install was cancelled.',
  },
  'err.version-mismatch.update': {
    'zh-CN': '发布清单与实际产物版本不一致，已回滚到原版本。',
    en: 'The release manifest and the artifact disagree; the previous version was restored.',
  },
  'err.log-unavailable': { 'zh-CN': '没有找到 daemon 日志。', en: 'No daemon log found.' },
  'err.package-managed': {
    'zh-CN': '这个 xuangene 由系统包管理器维护，扩展不能覆盖它。',
    en: 'This xuangene is managed by the system package manager; the extension will not overwrite it.',
  },
  'err.checksums-incomplete': {
    'zh-CN': '发布元数据缺少校验和，扩展拒绝安装。',
    en: 'The release metadata has no checksum; refusing to install.',
  },
  'err.checksum-mismatch': {
    'zh-CN': '下载内容与校验和不一致，已放弃，原版本未改动。',
    en: 'The download did not match its checksum. Nothing was changed.',
  },
  'err.binary-locked': {
    'zh-CN': '文件被占用，替换失败。请先停止 daemon。',
    en: 'The file is in use. Stop the daemon first.',
  },
  'err.busy': { 'zh-CN': '另一个安装作业还在运行，请等它结束。', en: 'Another install is already running.' },
  'err.unsupported-platform': {
    'zh-CN': '发布渠道里没有本平台的产物。',
    en: 'The channel has no build for this platform.',
  },
  'err.download-failed': {
    'zh-CN': '下载失败：网络或代理不可用。',
    en: 'The download failed: network or proxy unavailable.',
  },
  'err.insecure-source': {
    'zh-CN': '发布源不是 https（回环地址除外），扩展拒绝下载。若本机已装 CLI，可用 xuangene update 升级。',
    en: 'The source is not https (loopback excepted); refusing to download. If a CLI is installed, run xuangene update.',
  },
  'err.unknown-source': {
    'zh-CN': '检测到 xuangene，但无法判断安装来源，扩展不会覆盖它。',
    en: 'A xuangene was found but its source is unknown; the extension will not overwrite it.',
  },
  'err.release-check-failed.install': {
    'zh-CN': '发布渠道暂不可用，请稍后重试或手动安装。',
    en: 'The release channel is unavailable. Try again later or install manually.',
  },
  'err.release-check-failed.update': {
    'zh-CN': '检查更新失败：发布渠道不可达。',
    en: 'The release channel is unreachable.',
  },
  'err.cli-too-old': { 'zh-CN': '当前 CLI 版本过旧，请手动升级。', en: 'This CLI is too old; upgrade it manually.' },
  'err.cli-update-timeout': {
    'zh-CN': '升级超时：xuangene update 5 分钟内没有返回。',
    en: 'The upgrade timed out: xuangene update did not return within 5 minutes.',
  },
  'err.cli-updated-daemon-down': {
    'zh-CN': '升级已完成，但守护进程没有重启，请手动运行 xuangene daemon restart。',
    en: 'The upgrade completed, but the daemon did not restart; run xuangene daemon restart.',
  },
  'err.non-release-build': {
    'zh-CN': '当前 CLI 是非发布构建（dev），扩展不会自动覆盖，请手动安装发布版。',
    en: 'This CLI is a non-release (dev) build; the extension will not overwrite it. Install a release build manually.',
  },
  'err.job-interrupted': { 'zh-CN': '安装被中断，请重试。', en: 'The install was interrupted. Try again.' },
  'err.identity_mismatch': {
    'zh-CN': '本机璇玑 CLI 登录的账号与当前犇马账号不一致。',
    en: 'The local Xuangene CLI is signed in with a different account.',
  },
  'err.identity_required': {
    'zh-CN': '本机璇玑 CLI 尚未登录。',
    en: 'The local Xuangene CLI is not signed in.',
  },
  'err.token_invalid': {
    'zh-CN': '本机璇玑 CLI 登录已失效，请重新登录。',
    en: 'The local Xuangene CLI sign-in is no longer valid.',
  },
  'err.auth_status_failed': {
    'zh-CN': '无法读取本机璇玑 CLI 的登录状态，请检查网络后重试。',
    en: 'Could not read the local Xuangene CLI sign-in status; check the network and try again.',
  },
  'err.server_mismatch': {
    'zh-CN': '本机璇玑 CLI 连接的服务器与犇马不一致。',
    en: 'The local Xuangene CLI points at a different server than Bēn Mǎ.',
  },
  'err.login_failed': { 'zh-CN': '璇玑 CLI 登录失败。', en: 'Xuangene CLI sign-in failed.' },
  'err.identity_busy': {
    'zh-CN': '另一个身份操作还在进行，请稍后重试。',
    en: 'Another identity operation is running; try again shortly.',
  },
  'wsinvite.title': { 'zh-CN': '空间邀请', en: 'Space invites' },
  'wsinvite.accept': { 'zh-CN': '接受', en: 'Accept' },
  'wsinvite.decline': { 'zh-CN': '拒绝', en: 'Decline' },
  'wsinvite.invitedTitle': { 'zh-CN': '{inviter} 邀请你加入空间：{space}', en: '{inviter} invited you to join {space}' },
  'wsinvite.role.owner': { 'zh-CN': '拥有者', en: 'Owner' },
  'wsinvite.role.admin': { 'zh-CN': '管理员', en: 'Admin' },
  'wsinvite.role.member': { 'zh-CN': '成员', en: 'Member' },
  'wsinvite.expiry.expiringSoon': { 'zh-CN': '即将失效', en: 'Expiring soon' },
  'wsinvite.expiry.withinHour': { 'zh-CN': '1 小时内过期', en: 'Expires within an hour' },
  'wsinvite.expiry.hours': { 'zh-CN': '{count} 小时后过期', en: 'Expires in {count} hours' },
  'wsinvite.expiry.tomorrow': { 'zh-CN': '明天到期', en: 'Expires tomorrow' },
  'wsinvite.expiry.days': { 'zh-CN': '{count} 天后过期', en: 'Expires in {count} days' },
  'wsinvite.toast.accepted': { 'zh-CN': '已加入空间 {name}', en: 'Joined space {name}' },
  'wsinvite.toast.declined': { 'zh-CN': '已拒绝空间邀请', en: 'Invitation declined' },
  'wsinvite.toast.alreadyMember': { 'zh-CN': '你已是该空间成员', en: 'You are already a member of this space' },
  'wsinvite.toast.gone': {
    'zh-CN': '该邀请已被处理或已过期',
    en: 'This invitation was already handled or expired',
  },
  'wsinvite.toast.failed': {
    'zh-CN': '操作未完成，请稍后重试',
    en: 'Could not complete the action; try again',
  },

  'group.invitesTitle': { 'zh-CN': '待加入工作组', en: 'Project group invites' },
  'group.bindingsTitle': { 'zh-CN': '我的项目组', en: 'My project groups' },
  'group.join': { 'zh-CN': '加入工作组', en: 'Join group' },
  'group.rejoin': { 'zh-CN': '重新加入', en: 'Rejoin' },
  'group.openSession': { 'zh-CN': '打开会话', en: 'Open session' },
  'group.joinTitle': { 'zh-CN': '加入工作组', en: 'Join project group' },
  'group.rejoinTitle': { 'zh-CN': '重新加入项目组', en: 'Rejoin project group' },
  'group.confirm': { 'zh-CN': '确认加入', en: 'Join' },
  'group.retryBind': { 'zh-CN': '重试绑定', en: 'Retry bind' },
  'group.loading': { 'zh-CN': '正在读取加入信息…', en: 'Loading join details…' },
  'group.loadFailed': { 'zh-CN': '读取加入信息失败', en: 'Could not load the join details' },
  'group.invalidInvite': {
    'zh-CN': '加入信息不完整，没有创建会话',
    en: 'The join details are incomplete; no session was created.',
  },
  'group.done': { 'zh-CN': '已加入工作组', en: 'Joined the project group' },
  'err.code': { 'zh-CN': '璇玑返回错误：{code}', en: 'Xuangene returned an error: {code}' },
  'err.unknown': { 'zh-CN': '璇玑状态未知。', en: 'Xuangene status unknown.' },
} as const;

export type MessageKey = keyof typeof messages;

/**
 * Two complete messages, each written for its own locale: the English ones end
 * in `.`, the Chinese ones do not. Joining with a bare space reads as one
 * run-on sentence in Chinese, so supply the missing full stop.
 */
export const joinSentences = (first: string, second: string): string => (
  /[.!?。！？]$/.test(first) ? `${first} ${second}` : `${first}。${second}`
);

/**
 * Notes say "a second thing is also true". One of them is the whole message
 * (the code it rides on is only a placeholder), the others are added to it.
 */
export type NoteCopy = { key: MessageKey; replacesReason: boolean };

export const noteFor = (note: string | null | undefined): NoteCopy | null => {
  if (note === 'daemon-recovery-failed') return { key: 'job.recoveryFailed', replacesReason: false };
  // A failed rollback makes the code's own copy ("rolled back to the previous
  // version") false, so these two stand alone.
  if (note === 'rollback-failed') return { key: 'job.rollbackFailed', replacesReason: true };
  if (note === 'rollback-and-recovery-failed') return { key: 'job.rollbackAndRecoveryFailed', replacesReason: true };
  if (note === 'record-not-written') return { key: 'job.recordNotWritten', replacesReason: true };
  return null;
};
export type PanelLocale = 'en' | 'zh-CN';
export type PanelPhase = 'install' | 'update';

/**
 * Copy for the codes we explain; null means "the service message is all we have".
 * The phase matters for the two codes whose meaning depends on what was being
 * attempted: nothing was rolled back when there was nothing to roll back.
 */
export const errorKey = (code: string | null, phase: PanelPhase = 'update'): MessageKey | null => {
  if (code === 'release-check-failed') {
    return phase === 'install' ? 'err.release-check-failed.install' : 'err.release-check-failed.update';
  }
  if (code === 'version-mismatch') {
    return phase === 'install' ? 'err.version-mismatch.install' : 'err.version-mismatch.update';
  }
  switch (code) {
    case 'cli-not-installed': return 'err.cli-not-installed';
    case 'release-inconsistent': return 'err.release-inconsistent';
    case 'binary-not-runnable': return 'err.binary-not-runnable';
    case 'daemon-timeout': return 'err.daemon-timeout';
    case 'daemon-error': return 'err.daemon-error';
    case 'daemon-probe-failed': return 'err.daemon-probe-failed';
    case 'daemon-restart-failed': return 'err.daemon-restart-failed';
    case 'log-unavailable': return 'err.log-unavailable';
    case 'package-managed': return 'err.package-managed';
    case 'checksums-incomplete': return 'err.checksums-incomplete';
    case 'checksum-mismatch': return 'err.checksum-mismatch';
    case 'binary-locked': return 'err.binary-locked';
    case 'busy': return 'err.busy';
    case 'unsupported-platform': return 'err.unsupported-platform';
    case 'download-failed': return 'err.download-failed';
    case 'insecure-source': return 'err.insecure-source';
    case 'unknown-source': return 'err.unknown-source';
    case 'cli-too-old': return 'err.cli-too-old';
    case 'cli-update-timeout': return 'err.cli-update-timeout';
    case 'cli-updated-daemon-down': return 'err.cli-updated-daemon-down';
    case 'non-release-build': return 'err.non-release-build';
    case 'job-interrupted': return 'err.job-interrupted';
    case 'identity_mismatch': return 'err.identity_mismatch';
    case 'identity_required': return 'err.identity_required';
    case 'token_invalid': return 'err.token_invalid';
    case 'auth_status_failed': return 'err.auth_status_failed';
    case 'server_mismatch': return 'err.server_mismatch';
    case 'login_failed': return 'err.login_failed';
    case 'identity_busy': return 'err.identity_busy';
    default: return null;
  }
};

let locale: PanelLocale = 'zh-CN';

/** Returns true when the language actually changed, so callers only re-render then. */
export const setPanelLocale = (value: string): boolean => {
  const next: PanelLocale = value.toLowerCase().startsWith('en') ? 'en' : 'zh-CN';
  if (next === locale) return false;
  locale = next;
  return true;
};

export const panelLocale = (): PanelLocale => locale;

export const t = (key: MessageKey, values: { [name: string]: string | number } = {}): string =>
  messages[key][locale].replace(/\{(\w+)\}/g, (placeholder: string, name: string) => String(values[name] ?? placeholder));
