# 璇玑工作台内置扩展 — 实现规格

状态：待实现（规格冻结，CLI 契约由璇玑侧提供）
负责人：宋万
架构评审：郝二

## 1. 目标与范围

犇马随版本内置一个右侧面板扩展，用户打开犇马就有「璇玑工作台」，零安装。面板显示本机璇玑 CLI 的状态，能启停 daemon、开关开机自启、安装与升级 CLI。

**做**：
- 内置扩展（`source: "bundled"`）：面板 + host 侧 service 进程
- service 负责探测 / 调用 / 安装 `xuangene` 二进制
- 面板负责渲染与交互

**不做**：
- `statusSection`（聊天里的状态块）——一期不做，加的时候是一个 manifest 字段 + 一个 GET 路由
- 会话联动、非默认 profile（一律不传 `--profile`）
- 面板内嵌网页（guest CSP 禁止 frame 外部 localhost）
- 扩展自更新（bundled 不可更新也不可卸载）

## 2. 交付物

```
packages/extensions/xuangene/
  package.json          清单，见 §4
  panel/index.html      面板入口
  panel/main.ts         → 构建产出 panel/main.js（browser, iife）
  service/main.ts       → 构建产出 service/main.mjs（node, esm）
packages/extensions/registry.json   加一条登记（见 §3）
```

**不许改**：`packages/web/server/lib/guests/**`、`packages/sdk/**`。扩展只用现有能力。这样其他团队改共享模块时不会互相影响。

构建产物 `packages/web/server/built-in-extensions/` 是 gitignored 的，跑 `bun run extensions:build` 不产生 diff。

## 3. registry 条目

`packages/extensions/registry.json` 里 `extensions` 数组追加：

```json
{
  "id": "openchamber-builtin-xuangene",
  "directory": "xuangene",
  "files": ["panel/index.html", "panel/icon.svg"],
  "build": [
    { "entry": "panel/main.ts", "out": "panel/main.js", "target": "browser" },
    { "entry": "service/main.ts", "out": "service/main.mjs", "target": "node" }
  ]
}
```

规则（构建器会校验，违反直接失败）：
- `files[]` 和 `build[].entry/out` **全部相对包根**，不能有 `..`、绝对路径、反斜杠
- **`package.json` 不要列进 `files`**，构建器自己写它，并强制把 `version` 改写成犇马版本号
- service 输出用 `.mjs` 后缀，避免依赖 `"type": "module"` 字段被 Electron 忽略

## 4. package.json

```json
{
  "name": "@openchamber/builtin-xuangene",
  "version": "1.0.0",
  "private": true,
  "description": "璇玑工作台：本机璇玑 CLI 的状态、启停与升级。",
  "openchamber": {
    "apiVersion": 1,
    "engines": { "openchamber": ">=2.5.0" },
    "contributes": {
      "panel": {
        "id": "openchamber-builtin-xuangene",
        "name": "璇玑工作台",
        "icon": "panel/icon.svg",
        "entry": "panel/index.html"
      },
      "service": {
        "runtime": "host",
        "entry": "service/main.mjs",
        "permissions": { "exec": ["xuangene", "dpkg", "rpm"] }
      }
    }
  }
}
```

- `panel.id` 必须等于 registry 的 `id`，否则整包判 invalid 被跳过
- `icon` 用**璇玑自己的图形标志**：`panel/icon.svg`。品牌素材包在 `D:\cq\work\梦创双杨\0项目\多智能体编排\xuangene-logo-kit\`，取 `svg/xuangene-symbol-primary.svg` 原样拷进 `packages/extensions/xuangene/panel/icon.svg`，**不改内容、不改色值、不重排**
  - 宿主把包的 SVG 当 **CSS mask** 画（`GuestRailIcon.tsx`），颜色跟随主题，所以文件里的 `fill` 不影响显示；三种配色版本在我们这里等价，选 `-primary` 只是让人打开文件时看到品牌色
  - 必须要 `registry.json` 的 `files[]` 里有 `panel/icon.svg`，否则 `panel.icon` 以 `.svg` 结尾却解析不到文件，整包判 `invalid-manifest`
  - 图标在侧栏只有 **14px**（`h-3.5 w-3.5`，mask 再缩到 84%），双环+圆点在这个尺寸上是「能认出是个环加点」的程度。如果实施时看实物觉得糊，**回退方案**是侧栏用 sprite 的 `flow-chart`、面板头部继续用品牌图形——不要为了变清楚去改品牌图形的笔画或去掉圆点
- `permissions.exec` 是**展示用**的（内置扩展自动授权、没有审批框），不是沙箱。正因为没人会审，它必须**如实列全**：`xuangene`（status/start/stop/restart/autostart/version/update）+ `dpkg`/`rpm`（来源探测）。`realpath` 不用列，那是进程内的 `fs.realpath`。多一个命令都要在评审里说清
- 不需要声明 `filesystem`：日志走 service 读尾部再返回（见 §6 `GET /logs`），因为 `host.previewFile` **只接受项目内相对路径**（`host.ts` 里 `~/`、`/`、盘符一律 `BAD_PATH`）。这样连 `~/.xuangene/*.log` 都不用声明——那个目录里有 `config.json`，带账号 token，不该给面板任何读权限

## 5. host 怎么跑我们的 service（事实，不要改）

来自 `packages/web/server/lib/guests/service.js`：

- 启动方式：`spawn(process.execPath, [<entry 绝对路径>], { cwd: <包目录>, env: <白名单>, stdio: ['ignore','pipe','pipe'] })`，并设 `ELECTRON_RUN_AS_NODE=1`
- **cwd 是包目录，Linux 下 app 目录只读**（AppImage 挂载 / `/usr/lib`）。service 不许往 cwd 写任何东西
- 环境变量只继承白名单：`PATH HOME USER LOGNAME SHELL TMPDIR TEMP TMP TZ LANG* XDG_* USERPROFILE HOMEDRIVE HOMEPATH APPDATA LOCALAPPDATA PROGRAMDATA SYSTEMROOT SYSTEMDRIVE COMSPEC PATHEXT WINDIR`
  - **没有代理变量**（`HTTPS_PROXY` 等不在白名单）→ 企业代理环境下下载会失败，要给出可诊断的错误
  - **`XUANGENE_*` 不会被继承**，需要时自己往子进程 env 里塞
- 注入 `OPENCHAMBER_SERVICE_PORT` 和 `OPENCHAMBER_SERVICE_TOKEN`（token 名见 `service-registry.js` 的 `SERVICE_TOKEN_ENV`）
- 就绪判定：宿主对 `GET http://127.0.0.1:<port>/health` 带 `Authorization: Bearer <token>` 轮询，**15s 内必须 200**，否则判 `failed`
- 面板 → service：`host.serviceRequest({ method, path, query?, body? })` 返回 `{ status, body: string }`
  - **单次请求 20s 超时，响应上限 8MB**
  - 传输层失败是 `NO_SERVICE` / `SERVICE_FAILED` / `HOST_TIMEOUT` 之类的 code，跟 payload 里的 `ok` 无关
- service 空闲不会被回收（生产代码没传 `idleStopMs`），但**宿主重启会杀掉它**

## 6. service 路由

**service 启动第一行必须是 `process.chdir(os.tmpdir())`。** 宿主用 `cwd = 包目录` 拉起我们，而 Windows 无法重命名「被某个进程当作当前目录」的目录——service 一被拉起过，那个目录就被钉住，构建的 rename 必失败。chdir 出去解掉这一半。代价：service 里所有路径必须用绝对值，不能用相对路径（本来也该这样）。

**另一半解不掉，认了**：dev 跑着时 `bun --watch` 的 watcher 扫 `server/**`（含 `built-in-extensions`），它持有的目录句柄同样阻止 rename。所以**改扩展必须：停 dev → `bun run extensions:build` → 起 dev**。这是所有内置扩展共有的行为，不是我们这个包引入的，也不去改共享的 dev 脚本（改了会让构建不再触发重启，反而变成静默陈旧）。

所有路由都校验 `Authorization: Bearer <token>`，否则同机任意进程都能调你的接口。

| 路由 | 说明 |
|---|---|
| `GET /health` | 200 + `{}`，不查 CLI、不做 IO |
| `GET /status` | 组合：CLI 探测结果 + `daemon status --output json` + 我们的托管信息 |
| `POST /daemon/start` \| `stop` \| `restart` | 调对应 CLI，返回操作后重新读到的 status 块 |
| `POST /autostart/enable` \| `disable` | 调 CLI，返回重读的 `autostart` 块 + 退出码 |
| `POST /install` | 起作业，**立即**返回 `{ jobId }` |
| `POST /update` | 同上 |
| `GET /job/<id>` | `{ state, phase, bytes, total, error }` |
| `GET /release/check` | 透传 `update --check --output json`（只读，10s 超时）。**不放进 `/status`** |
| `GET /release/manifest` | 透传 `update --manifest --output json`，只在安装/升级时调 |
| `GET /logs` | 读 `~/.xuangene/daemon.log` **尾部**（最多 64KB）返回 `text/plain`；文件不存在返回 `ok:false` + `log-unavailable` |

**作业模式是硬要求**：安装 = 下载 + 校验 + 解压 + 替换，不可能在 20s 内完成，同步做必然超时。面板拿到 `jobId` 后自己轮询 `GET /job/<id>`。

作业状态只放内存。service 重启后作业消失，`GET /job/<id>` 返回 404，面板显示「安装被中断，请重试」。service 启动时清掉自己的临时目录。

**作业进入终态（done / failed）必须立刻清掉 `busy`**，失败也一样。否则面板会一直转圈，用户唯一的出路是重启犇马——这是失败路径上最容易被漏的一步。同时：
- 失败时删掉临时文件，**不留半个已落盘的二进制**；旧二进制保持原样
- `GET /status` 里给一个可重试的信号（例如 `busy: false` + `lastError`），面板据此把按钮恢复成可点

**`/release/check` 的调用节奏由面板控制，不进 `/status`**：`/status` 每 30s 轮询一次，必须只读本地、3s 内返回；把网络请求塞进去等于每 30 秒打一次发布渠道，慢网下还会把整个面板拖成「状态未知」。检查更新只在三处触发：打开面板、点「检查更新」、以及距上次检查超过 30 分钟时的第一次刷新。面板不比版本号，只看 `update_available` + `reason`。

临时文件放 `os.tmpdir()/openchamber-xuangene/`，不落包目录。

## 7. 二进制解析与来源判定

按璇玑 §4.1.1，顺序不能变：

1. **解析路径**（命中即停）：`install.json` 记录的绝对路径 → 各平台固定位置（Windows `%LOCALAPPDATA%\xuangene\bin\xuangene.exe`、`%LOCALAPPDATA%\xuangene\xuangene.exe`（旧桌面版留下的）；macOS `/opt/homebrew/bin/xuangene`、`/usr/local/bin/xuangene`、`~/.local/bin/xuangene`；Linux `/usr/local/bin/xuangene`、`~/.local/bin/xuangene`、`/home/linuxbrew/.linuxbrew/bin/xuangene`）→ PATH
   - 固定位置用 `fs.access` 显式查，**不要靠 PATH 猜**
   - **不修改宿主 `process.env.PATH`**，只在 spawn 子进程时注入
2. **判来源**（对解析出的最终绝对路径做一次，不看来源）：
   - `dpkg -S <path>` / `rpm -qf <path>` 有输出 → `package`
   - `realpath` 后落在 `/opt/homebrew/Cellar/`、`/usr/local/Cellar/`、`/home/linuxbrew/.linuxbrew/Cellar/` → `package`
   - 都不中且 `install.json` 里的路径等于当前解析结果 → `download`
   - 否则 `unknown`
3. `unknown` 时**仍然可以查版本、启停**，只是安装/升级按钮降级（见 §9）

`install.json` 位置：`%AppData%\xuangene\install.json`、`~/Library/Application Support/xuangene/install.json`、`~/.config/xuangene/install.json`。内容严格 `{"path":"<绝对路径>"}`，**不加字段**，写入用 temp + rename 原子落盘。

**安装目标**（璇玑 §8，与 §4.1.1 统一后）：
- Windows `%LOCALAPPDATA%\xuangene\bin\xuangene.exe`
- macOS / Linux `~/.local/bin/xuangene`

选 `~/.local/bin` 是因为它本来就在解析列表里，装完普通 shell 也能找到，不用再改 PATH。`%LOCALAPPDATA%\xuangene\xuangene.exe`（旧桌面版留下的位置）**保留在解析列表里**，只读不写。

## 8. CLI 调用规则

- 一律 `--output json`；**自启是 `daemon autostart enable|disable`**（子命令在 `daemon` 下面，不是顶层 `autostart`），没有 JSON，靠退出码
- 不传 `--profile`
- 超时：`daemon status` / `version` **3s**；`daemon start|stop|restart` **15s**；`update --check` / `update --manifest` **10s**
- `build`（release / dev）只在 `daemon status` 的 `binary.build` 里，`version` 命令**没有**这个字段，别去 version 里找
- **退出码 = 这次尝试失没失败；状态块 = 结果是什么**。两条都读，不解析 stderr
  - **唯一例外：识别「能力缺失」**。stderr 里出现下列**四个固定串（大小写不敏感）**之一：`unknown flag` / `unknown shorthand flag` / `unknown command` / `flag provided but not defined`（前三个是 cobra 的措辞，最后一个是 Go 标准 `flag` 包的措辞，两套都要匹配）→ 判为「老 CLI 不支持这个子命令/参数」，走能力探测，**不是** `binary-not-runnable`。这不是「解析人话」，是匹配已知的固定错误形态，且它是老 CLI 唯一的信号来源
  - 这条例外不推翻上一条的原因：原规则要防的是「从自由文本里猜语义」，而这里只是匹配四个固定字符串
  - **少一个串就等于少一条回落路径，而且不报错**：真实 v1.0.0 的 `update --check` 报的是 `unknown flag: --check`（不是 `unknown command`），只认后者会让 1.0.x 用户永远升不上去、而面板一切看起来正常。这条判据唯一的真实数据证据就是它
  - exit≠0 → 失败
  - exit=0 + `autostart.state === "unsupported"` → 这台机器不支持（Linux 无 systemd / loginctl 时就是这样，不要显示成「设置失败」）
- `daemon start` 默认后台运行；`--foreground` 是终端调试用的，不许用
- **`daemon start` 没有 `--output` flag**（只有 `daemon status` 有）：**只认退出码，不解析输出**；失败时从 stderr 取尾行放进 `daemon-error.detail`。不要指望它返回 `code`，也不要为了拿字段去给上游命令加 `--output`
- 替换 Windows 上正在运行的 exe 会 `Access is denied`，替换前必须 `daemon stop`

## 9. 安装 / 升级流程

**第一步永远是「我们自己探到二进制了吗」**，判据用 §7 的解析结果，**不要用 CLI 输出里的 `binary` 字段**——存量 CLI 的 `daemon status` 没有这个键，把缺键读成「没装」会让所有老用户在面板里变成「未安装」。
- 解析不到 → 走静态清单（全新安装）
- 解析到 → 有 CLI，再按能力探测决定走哪条路

**能力探测（每个 service 生命周期探一次并缓存，不要每次轮询都探）**：

| 能力 | 探测方式 | 缺失时的表现 |
|---|---|---|
| `daemon status` / `version` | 直接调 | 老 CLI 都有，只是少字段（按缺键容忍） |
| `update --check` | 调用，识别四个能力缺失串（见 §8） | 不给「可更新」提示 |
| `update --manifest` | 调用，识别四个能力缺失串（见 §8） | **用常量静态清单直接把它升上去**（见下） |
| `daemon autostart` | `daemon autostart --help` | 开关置灰 + 「当前 CLI 不支持开机自启」 |

**`update --manifest` 缺失时用常量清单升级，是「只读常量」的唯一例外**，必须严格限定：
- **只认「四个能力缺失串」这一种失败**（`unknown flag` / `unknown shorthand flag` / `unknown command` / `flag provided but not defined`，大小写不敏感）。网络错误、超时、非零但原因不明的（含 4xx/5xx 状态码、坏 JSON），一律按失败处理，**绝不回落**——否则一次抖动就会绕过 CLI 自己决定的渠道
- 渠道未知的风险由这一点兜住：老 CLI 给不出 `--check`，也就给不出自己的渠道，此时常量是唯一信息源
- **是否自动升级以编译期 `build` 字段为准，不靠版本号正则猜**
  - `daemon status` 的 `binary.build === "release"` → 正式包，允许自动升
  - `binary.build === "dev"` → 开发构建，不自动升，报 `non-release-build`
  - **`build` 缺键（老 CLI）** → 这才走版本号兜底：能取到干净版号（去 `v` 后匹配 `^\d+(\.\d+){2,}$`）就允许走静态清单升级；取不到或不干净才报 `cli-too-old`
  - 正则**只用于「无 build 键」时取版本号**，不用于判 build 类型。`1.1.6-hotfix` 这类包 `build` 是 `release`，若拿正则判类型会把它们永久判成不可信
  - **`cli-too-old`（版本问题）与 `managed_by === "unknown"`（来源问题）不许合并**：版本问题用户要做的是升级，来源问题用户要做的是改安装方式。合成一个码，会把「brew 装的、版本干净」的用户贴成「太旧」，提示他升级，升完还在原地
  - 版号来源用 `xuangene version --output json`（老 CLI 就有，给的是**磁盘二进制**版本，不需要 daemon 在跑）。**不要用 `cli_version`**——那是运行中 daemon 的版本，daemon 停着时根本没有这个键，而「刚开机、daemon 没起」正是存量用户第一次打开面板的状态
  - **判之前先去掉 `v` 前缀和空白**：他们给的是 `v0.4.37.1`，直接套 `^\d+(\.\d+){2,}$` 判不中，会把所有正式版都当成不可信
  - `version` 命令的老版本可能不认 `--output json`，只吐纯文本。两种输出都接受：能从 JSON 取 `version` 就取，取不到就用正则从 stdout 里抓第一个版本号 token

这一节的现实意义：**犇马发布当天，所有已装用户的 CLI 都没有这两个子命令**。所以这不是边角情况，是存量用户的第一次体验路径。

**安装 / 升级主流程：**

1. 取 artifacts：有 CLI 用 `update --manifest --output json`；没有 CLI 用常量静态清单。按**宿主** os/arch 选一条
   - 归一化：`win32→windows`、`darwin→macos`、`linux→linux`；`x64→amd64`、`arm64→arm64`
   - 列表里没有宿主平台 → 面板显示「本平台暂不提供安装」，不报错
   - `manifest.json` 这个文件在 tag 上不存在时 CLI 自己会回落 assets+checksums，我们不用管
2. `managed_by === "package"` → **安装和升级按钮都禁用**，改成「请用系统包管理器」，给一条可复制命令（`sudo apt install --only-upgrade xuangene` / `sudo dnf upgrade xuangene`），并说明扩展无法代为输入系统密码。**不写文件**
3. `managed_by === "unknown"` → 允许「检查更新」，安装/升级仍禁用并说明原因
4. 下载 → 校验 `sha256` → 落临时文件
   - **scheme 规则（判据顺序固定，别把 origin 比对套到 https 上）**：
     1. scheme 为 `https` → 放行
     2. host 为回环（`127.0.0.0/8`、`::1`、`localhost`，含 FQDN 尾点写法 `localhost.`，比较前先去掉尾部点）→ 放行，**不受联调开关影响**。`localhost` 是 `127.0.0.1` 的名字，不是普通域名，按「域名一律非私网」一刀切会拒掉开发者最常敲的写法
     3. 联调开关开启 + host 为私网（`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`fc00::/7`、`fe80::/10`）+ `url.origin === effectiveBase.origin` → 放行并标记 insecure
     4. 其余全部 → `insecure-source`
     - **https 无条件放行**：GitHub 形状的 asset（`objects.githubusercontent.com`）origin 永远不等于 base，套比对会误拒
     - **URL 解析失败一律拒**（`new URL()` 抛错、origin 为 `"null"`）→ `insecure-source`。解析不了就是不知道，不知道就拒
     - 私网判定要求 host 是 IP 字面量；域名（`xuangene.quukk.com`）一律视为非私网
     - 联调开关 `XUANGENE_ALLOW_INSECURE_CHANNEL=1`：默认不存在，只读环境变量，不落配置文件、不进 UI 设置。**它是联调脚手架，不是产品能力，联调结束就删**
     - **升级路径的 base 必须同时传给 CLI 子进程**：宿主 env 白名单不含 `XUANGENE_*`，不会自动继承；症状是「install 成功、update 被拒」——install 的 url 是我们拼的，update 的 url 是 CLI 输出的
   - 这道闸**只是 service 自己的承诺**，不构成「整条链路保证 https」——CLI 自己发的请求（`--check` / `--manifest`）不受我们管辖。出问题时要在 service 这一层指出来，别误以为全链路都在我们手里
   - **校验对象是下载到的压缩包本身**，不是解压出来的二进制（GoReleaser 的 `checksums.txt` 就是这个口径）
   - **sha256 的完整性保证只在 https 渠道成立**：http 渠道（含回环联调）下清单和文件走同一条明文通道，中间人可以同时替换两者，sha256 自洽，只防损坏不防篡改。所以 http 渠道只用于可信网络的联调，生产必须 https；面板在明文渠道下要说出来，不能假装它和 https 等价
   - **闸的位置是「任何 url 进下载之前」，与它来自哪条路径无关**：`--manifest` 的 artifacts、CLI 回落 assets 时的 `browser_download_url`、我们自己用常量拼的静态清单 url，三条来源走同一道判据，不设例外。否则老 CLI 回落旧路径时闸就形同虚设
   - manifest 里没有该产物的 `sha256` 条目 → 整条 `ok:false` + `checksums-incomplete`，**不允许跳过校验**
   - **边下边算 hash、流式写临时文件**，不要整个 21MB 读进内存再写
   - 30s 空闲超时（不是总时长超时，大文件慢网速不该被判死）
5. 解压：**根下直接就是二进制，没有外层目录**。windows zip 里只有一条 `xuangene.exe`（已对 fixture 实物验证）；tar.gz 根下是 `xuangene`。按根条目名取，**不要「脱一层目录」**
6. `daemon stop`（如果原本在跑）→ 原子替换 → unix 上 `chmod 0755` → 重新启动回原状态 → 跑一次 `version --output json` 复验
7. 新二进制验不过 → 回滚到旧二进制，报 `binary-not-runnable`，**不许报成功**
8. 安装成功后写 `install.json`（§7）

`daemon restart` 用 CLI 自己的，不要自己拼 stop+start。

**全新安装（没有 CLI）走静态清单，两次 GET，不依赖任何 CLI 命令**：
1. `GET {base}/latest` → `tag_name`
2. `GET {base}/{tag}/manifest.json` → `{version, artifacts:[{os, arch, format, file, sha256}]}`，按宿主 `os`/`arch` 选一条
- `file` 是**裸文件名**，URL 自己拼 `{base}/{tag}/{file}`。**拼之前必须校验**：`file` 不含 `/`、`\`、`..`；`sha256` 是 64 位小写 hex。不合格一律按 `checksums-incomplete` 拒装——这是信任边界，不能靠「反正下载时校验会失败」兜过去
- 宿主平台不在列表里 = 「本平台暂不提供安装」，不是错误
- **manifest 与 `checksums.txt` 不一致时以 manifest 为准，不做交叉校验**（璇玑侧的取舍：真错了，下载时的 sha256 校验就是答案，不为「打包脚本写错」写防御代码）
- **`base` 常量取 `https://xuangene.quukk.com/api/kf/cli/releases`**（璇玑正式渠道，我方已实测：`/latest` 200、`/{tag}` 200、`/{tag}/checksums.txt` 200）。`XUANGENE_KF_RELEASE_API_BASE` 只作 fixture 覆盖。**不许编造**：他们仓库里的 `OfficialReleaseAPIBase`（GitHub API 形状）和各处 `.local` 主机都是占位/上游默认值

  > **2026-11-30 变更（PR #88）**：这句的「fixture 覆盖」从未在真实宿主生效——宿主 spawn 服务进程只透传固定白名单（`packages/web/server/lib/guests/service.js` 的 `INHERITED_SERVICE_ENV_NAMES`），这个变量不在名单里。已删除 `process.env` 读取，`RELEASE_BASE` 是唯一渠道；fixture 只能通过参数注入（`buildCliEnv(..., base)` / `selectStaticArtifact(...)`），服务进程无法被指向本地渠道。
- **URL 里的 tag 保留 `v`**（`{base}/v1.1.5/...`）；只有做版本比较时才去掉 `v`。这两件事不要混
- **不要用 `/latest` 里的 `assets[].browser_download_url`**：它现在被烘成 `http://113.249.120.24:8981/...`（明文 + 裸 IP）。静态清单路径用 `file` 自拼，天然绕开它
- **两根发布门槛，都在璇玑那边，且必须先于我们发版**：
  1. 正式渠道上必须真的存在 `{base}/{tag}/manifest.json`（今天 404，生成器刚加、还没发过版）
  2. **首次带 `update --manifest` 的那个 CLI 版本必须用 `https` 的 `ReleaseBase` 打包**——否则它返回的 `url` 是上面那个明文 IP，我们会在 scheme 闸上全部拒掉，升级按钮变成永久 `insecure-source`
- **常量只服务「首次安装」**：CLI 已安装时一律走它的 `update --manifest`（返回的是绝对 `url`）。所以只有「全新机器」这一种情况依赖我们编进去的常量
- **`channel` 字段不能反过来当安装源**：它只是排障用的「这台机器在打哪个渠道」，优先级是 `XUANGENE_KF_RELEASE_API_BASE` > 编译期 ldflag > GitHub 默认。本地构建出来的 CLI 会报 GitHub 地址，那是上游默认不是产品渠道。另外 `update --check` 里**没有** `channel`（只有 `--manifest` 有）
- 我们不会消费到 GitHub 那一路：`build === "dev"` 的 CLI 本来就不给升级入口
- 「渠道搬家只做 302」的前提是**旧 base 继续应答**（哪怕只做跳转），不能直接停——这是常量能长期有效的唯一保证，已写进璇玑的契约
- 未拿到值之前：常量留空 → 未安装态按钮禁用。**这不影响升级链路**
- `XUANGENE_KF_RELEASE_API_BASE` 只作联调覆盖（fixture 用 `http://127.0.0.1:19800`），不作为正式机制

  > **2026-11-30 变更（PR #88）**：这条已废除。真实宿主里服务进程读不到这个变量，所以它不是「不作为正式机制」，而是「在任何机制里都不生效」。现在没有联调用的环境变量，也没有测试专用入口；联调只能临时改 `RELEASE_BASE` 常量，跑完改回，不提交。
- CLI 已安装时优先 `update --manifest`（它会自己优先读 `manifest.json`）；静态路径只服务「没有 CLI」这一种情况

**不要自己去读渠道的 `latest.json` 里 assets 然后按文件名猜平台**——那才是脆弱的复刻。静态 `manifest.json` 已经把 `os`/`arch` 归一化好了，直接用。

## 10. 面板

沿用 `packages/extensions/workbench/panel/rail.ts` 的模式：`connectHost()` + 手写 DOM + `installStyles()`，不要引入 React。

**视觉基线（客户已签字，不是参考）**：`D:\cq\work\code\openky\multica\docs\design\2026-11-30-璇玑工作台-面板视觉稿.html`（multica 仓库 commit `3acb5587`）。320 / 540 两版并排，断点 430，五态（未安装 / 已安装未运行 / 运行中 / 可更新 / 进行中）+ 服务冷启动。必须保住三件事：**两版断点行为、五态的信息层级、320 下不出现横向溢出**。

可以按犇马视觉规范重画，但：
- **色值一律走宿主 theme token**，稿里的 hex 只是示意；深色模式不给第二套值
- 稿里的 520px 是画布高度示意，实现用 `height: 100%` + 内部滚动
- 窄版规则照稿：砍说明文字、版本号挪角落、按钮撑满一行、不新增二级页面

**稿里有三处契约填不满，按这里执行：**

1. **账号行（邮箱 / 退出）一期不做。** `daemon status` 里没有账号字段，命令面里也没有 logout。一个点不动的「退出」比没有更糟。等璇玑补字段和命令，或客户明确要，再加。
2. **「查看日志」**：走 service 的 `GET /logs`（复数，跟璇玑文档一致），返回 `text/plain`，面板把返回的文本渲染在一个可滚动的 `pre` 里。
   - **不要用 `host.previewFile`**——它只接受项目内相对路径，`~/.xuangene/daemon.log` 会被 `BAD_PATH` 拒掉（`host.ts:994`）
   - 只读尾部 64KB，不整文件读；**只读当前这一个文件**，不去拼轮转出来的旧文件
   - **轮转可能发生在 open 和 read 之间**：读到 0 字节不要当成「日志为空」，重读一次（lumberjack 转完会重建同名文件）
   - **日志内容一律用 `textContent` 渲染，禁止 `innerHTML`**——那是外部进程写的内容
   - **不做打码，也不提供「复制全部」**：日志里出现 token 是 CLI 的缺陷，打码只会让缺陷永远不被发现
   - 文件不存在时按钮禁用，不报错
3. **进度：稿里画了 62% 的条，和「不编百分比」的结论冲突，按数据来源分两种画法：**
   - 有 `Content-Length`：用条 + 真实字节（`12.3 MB / 48.0 MB`），CSS `transition: width .4s` 平滑，避免每 2s 跳一格
   - 没有总量：换 `mountSpinner` + 只写已下载量（`已下载 12.3 MB`）
   - 「约 20 秒」这类时间预估一律不写

**冷启动**：service 首次被拉起时，第一个请求可能 15–20s 才返回。这段时间显示「正在启动本地服务…」，不要进错误分支。**整段只重试一次**（不是每次轮询都重试，否则 30s 兜底会变成每 30s 两条请求），且**只对传输超时重试**——`SERVICE_FAILED` 是服务起来了但报错，重试只会让用户多等 20 秒。

**结构**（从上到下）：
1. 状态卡：`璇玑 daemon：运行中 / 已停止 / 未安装 / 无响应`；副行给已安装版本、运行版本、二进制路径（`当前使用：<path>（download）`）
2. 版本不一致时一行提示：「运行的 v1.1.7，磁盘上是 v1.2.0，重启后生效」
3. 架构不一致时警告：「当前 CLI 是 arm64，犇马运行在 x64（Rosetta）下」
4. 操作区：开始 / 停止 / 重启 / 开机自启开关 / 检查更新 / 安装·升级
5. 常显脚注：**「本扩展会在本机执行 `xuangene` 命令。」**（无审批框时的唯一知情手段，不是装饰）

**轮询**：打开刷一次 + 每次动作后刷一次 + **30s 兜底**；`starting` / 安装作业进行中临时提到 2s；`document.visibilityState === 'hidden'` 时停，回来再刷。

**缺键宽容**：所有外部 JSON 先过一层 normalizer，字段缺失一律落 `unknown`，禁止 `obj.binary.installed_version` 这种链式取值。用 `{"ok":true,"binary":null}` 这种最小桩测一遍，不能白屏、不能抛异常。

**错误分两层**：先处理传输层（`NO_SERVICE` / `SERVICE_FAILED` / `HOST_TIMEOUT`），再处理 payload 的 `ok`。混在一起写，service 冷启动时用户会看到「状态未知」的错误页。

**确认**：不做弹窗，用两段式按钮——点一次原地变「确认停止？」+ 一行后果说明，3–5s 或点别处回弹。执行完用 `toast` 报结果，成功失败都报。

**进度**：不编百分比。有 `Content-Length` 就写「已下载 12.3 MB / 48.0 MB」，没有就只写已下载量，后面接阶段词（校验中 / 解压中 / 替换中）。用 `mountSpinner`，不要 `mountProgress`。

## 11. 错误码（service → 面板）

**出处**：**只有四条是 CLI 透传**——`release-check-failed` / `checksums-incomplete` / `daemon-timeout` / `daemon-probe-failed`；**其余全部是我方自产**。这个归属必须写死，因为 CLI 侧保证的是「这四个的集合封闭」（新增码 = 解冻），而自产码由我们自己演进。**同名不同源是真实发生过的错**（`checkReason` / `status.reason`），所以归属不清时先说清「这个码是谁产生的」，再说它什么意思。

| code | 含义 |
|---|---|
| `cli-not-installed` | 没找到二进制（`binary: null`） |
| `binary-not-runnable` | 下到了但跑不起来（含签名被拦）。**判据见下方四行表，不要只看 spawn 的 errno** |
| `binary-locked` | Windows 上替换失败，文件被占用 |
| `checksums-incomplete` | manifest 缺 sha256，拒绝安装 |
| `checksum-mismatch` | 下到的压缩包与 sha256 不符（**旧版本保持可用**） |
| `download-failed` | 网络或代理问题 |
| `insecure-source` | 下载地址不是 https，也不是回环 http |
| `unknown-source` | 检测到 CLI 但判不出来源，只允许检查更新，不允许写盘 |
| `install-failed` | 解压 / 替换 / 复验失败的兜底码（`detail` 带原始错误） |
| `busy` | 已有作业在跑（409） |
| `unsupported-platform` | 渠道里没有本平台产物 |
| `package-managed` | 系统包管理器装的，禁止自行覆盖 |
| `daemon-timeout` | **真超时**（3s 硬超时）。两个来源共用这个码名：我方 spawn 子进程超时，或 CLI 自己探测 daemon 超时（它会在 `daemon status` 的 JSON 里回 `code: "daemon-timeout"` 并透传给我们）。**合并的依据是「用户该做的事一样（去看 daemon）」，不是「它们是同一件事」**；两者的 `detail` 不同，必须原样带出。不许拿它兜所有 probe 失败 |
| `daemon-probe-failed` | **CLI 探测 daemon 失败但非超时**（`daemon status` 失败分支原样给的码，`message` 是它自己的 `err.Error()`）。这是**真透传**：CLI 产生、我们不改写。面板必须单独给文案，不许落到「返回错误：<裸码>」兜底（已知含义的码不该退化成裸码） |
| `daemon-error` | **`daemon start` / `stop` / `restart` 执行失败（exit ≠ 0）**。`lastError.detail` 带 stderr 最后一行非空（去除尾空白、截断 200 字符，**原样显示、不解析**）。**这条命令没有 `--output` flag，stdout 一行都没有，失败信息全在 stderr —— 所以拿不到 code，走这个码是唯一路径。** 不要为拿字段去给上游命令加 `--output` |
| `job-interrupted` | service 重启导致作业丢失 |
| `log-unavailable` | 日志文件不存在或读不到 |
| `release-check-failed` | 检查更新失败：渠道不可达、`{base}/{tag}/manifest.json` 不存在，或 CLI 不支持该命令 |
| `cli-too-old` | **只用于老 CLI（`binary.build` 缺键）**：磁盘版本取不到或不是干净版号，无法确认是可升级的正式包。**与「来源不明」无关，两者不许合并** |
| `non-release-build` | `binary.build === "dev"`：开发构建，不做自动升级，提示手动升级 |

**两条命令的输出形态不同，不许合写成一句**：`daemon status` 有 `--output json`，但 **`code` 键只在探测失败时出现**（成功路径和端口冲突分支都没有）；`daemon start` 完全没有 `--output`。合写会让 `daemon start` 看起来也「能拿到 code」——这正是本轮把 service 自造码误当成 CLI 输出的成因。

**面板不传 `--profile`**（见 §8）：传了不存在的 profile 会走上游的 `unknownProfileError` 路径，那份 JSON 只有 `status: "unknown_profile"`，**既没有 `ok` 也没有 `code`**。按缺键宽容规则它只会落成 unknown。这条路径不在我们契约面上，**不要为它去改上游形状**。

**`code` 与 `reason` 是两个命名空间，不许混用**：
- `code` 说「哪一步坏了」——面板**只按 `code` 出文案**（`errorCopy(code, phase)`）。**不要按 `reason` 写分支**：CLI 新增一个 reason 值时，`if/switch` 会静默走 else，而没有任何东西会红。
- `reason` 说「结论是什么」（`newer-available` / `up-to-date` / `dev-build` / `check-failed`），是**诊断字段、不参与决策**，同 `source`。面板模型里存为 `checkReason`（**不叫 `reason`**），因为这个名已被我们自己的状态模型占用（`cli-not-installed` 等状态分类，`kindOf()` 读它），同名不同源必然被读错。
- 反例（对方仓库的真实过期）：其 spec 曾写 `reason ∈ … | unsupported`，而 `unsupported` 从未被 emit 过，grep 零匹配。**「有定义」不等于「有产生」**——枚举里每个值都要有一次 grep 证明它被产生过，否则就是一段永不触发的分支，外加一个「这种情况存在」的错觉。

**透传码必须有文案，未知码才允许裸码**：CLI 侧保证码集合封闭（新增码 = 解冻），我方保证每个已知码有人话。**表只能补漏，封闭才能防漏**——不要指望文案表让界面稳定。

**诊断字段（不参与任何决策，缺失一律不猜）**：

| 字段 | 出处 | 含义 |
|---|---|---|
| `source` | CLI `--manifest` | 这份清单是从 `manifest` 还是 `assets` 拼出来的 |
| `channel` | CLI `--check` / `--manifest` | **实际参与拼接的 base 字符串** |
| `checkReason` | CLI `--check` | 结论词（`newer-available` / `up-to-date` / `dev-build` / `check-failed`），面板不消费 |

三条共同规则：**谁拼的谁填；缺失 = 没人能告诉我，不许回填默认值；不参与决策；面板显示它不改变按钮可用性。**

**`channel` 的定义是三选一里的第三种**：不是「用户设进去的原文」（那是意图，会骗你「我设的就是它」），不是「规范化后的 origin」（那是等价类，会骗你「它们相等」），而是**实际参与拼接的那个值**——只做「裁掉不参与行为的字符」（尾部 `/`），不做「把不同的东西变相等」（不转小写、不去端口、不去 scheme、不补默认路径）。

**威胁模型（渠道）**：渠道可被本机环境 `XUANGENE_KF_RELEASE_API_BASE` 覆盖。能设它的人已经能在本机执行任意代码，**故不构成提权**；面板 spawn 用白名单 env，暴露面只剩用户自己的终端。**处理方式是可见性（靠 `channel` 字段），不是禁止**——加「生产环境禁用」的开关会同时毁掉「在要发布的那个二进制上验渠道」这唯一手段（v1.1.6 的联调正是这么跑的）。

> **2026-11-30 变更（PR #88）**：这条的**前提写错了**。宿主 spawn 服务进程只透传固定白名单，变量不在名单里——面板里的服务进程**本来就**读不到用户的 env，「面板 spawn 用白名单」挡的是这一层，不是只挡子进程。所以真实暴露面一直是「用户自己终端里直接跑 CLI」，比这里描述的更小。PR #88 删除读取后，这条威胁**不再存在**：服务侧的渠道只有编译期常量一个来源；剩余可覆盖点只有 CLI 自身读 env（用户直接跑它时）。

**读字段一律用正向判据（「有 X 就用 X」），不用负向判据（「没有 Y 才用 Z」）**：`daemon status` 成功分支**原样透传 daemon `/health` 的 JSON**，键集由 daemon 决定、不可预先枚举；失败分支的键是 `ok / status / code / message / binary / autostart`（**顶层没有 `detail`，`detail` 只在 `autostart` 内层**）。所以读「CLI 给的失败原因」写 `jsonText(probed?.message) ?? jsonText(probed?.detail)`，不写「没有 detail 就…」——后者只覆盖我们见过的那种形状，**分母是路径不是全部路径**。

> 这是「白名单形状优于枚举允许」在**判据写法**上的形态：正向判据按「要什么」读，分支怎么变都成立；负向判据按「不要什么」排除，只能覆盖见过的分支。

`GET /status` 的可重试信号：作业进入终态后 `busy` 必须为 `false`，失败原因放 `lastError: { code, detail? }`。面板据此把按钮恢复成可点；`lastError` 为 `null` 表示最近一次作业成功或没有作业。

`ok` 语义：**只表示「这次查询有没有拿到答案」**。没装是 `ok:true` + `binary:null` + `reason:"cli-not-installed"`，不是错误。`ok:false` 必带 `code`。

**「文件在，但执行不了」的判据（两步组合，不依赖 errno）**：

| fs 解析 | 执行 `version` | 状态 |
|---|---|---|
| 找不到 | — | 未安装 `cli-not-installed` |
| 找到 | 成功 + 输出里有可辨认版本串（`v?\d+(\.\d+){2,}` 或 JSON 的 `version`） | 已安装 |
| 找到 | 失败（spawn 报错 / 非零退出 / 超时），**但不是能力缺失** | `binary-not-runnable` |
| 找到 | 失败，且 stderr 命中四个能力缺失串之一（`unknown flag` / `unknown shorthand flag` / `unknown command` / `flag provided but not defined`，大小写不敏感） | **不是错误**：老 CLI 不支持该命令，走能力探测（常量静态清单升级） |
| 找到 | 成功（退出码 0）+ 有 `xuangene` 无版本串 | `cli-too-old` |
| 找到 | 成功（退出码 0），但输出完全不像我们的 CLI（无版本串、无 `xuangene`） | `binary-not-runnable` |

**`binary-not-runnable` 只用于 `version` 这条探测命令，不用于业务命令。** `version` 是纯本地命令，不启动 daemon、不占端口，正常情况下必然退出码 0；它失败基本就是文件本身的问题。而 `daemon status` 等业务命令的失败大多是环境问题（`cannot start xuangene: port 8080 in use`、配置损坏、daemon 未起），判成 `binary-not-runnable` 会把用户引向「重新安装」，而重装解决不了端口占用。业务命令的失败走各自错误码（`daemon-timeout` 等）

- **绝不能把这个状态报成「未安装」**：用户会以为自己没装，然后叠装一份，最后两个都坏
- 不要用 errno 分支：Windows 上没有 `EACCES`（无执行位概念），杀软拦截给 `EPERM`/`UNKNOWN`，文件损坏给 `EINVAL`，架构不对是 spawn 成功但退出码非零——四种码各不相同，用 errno 会把一个状态拆成四个分支
- 典型来源：macOS/Linux 用户从官网手动下载 tar.gz 解压（官方包 tar header 是 0666，无执行位），或文件被杀软替换、下错架构

## 12. 本地验收清单

**测试沙箱（硬规矩）**：凡是会改动状态的验证——`daemon stop/restart`、`daemon autostart enable/disable`、安装/升级——**必须在把 `USERPROFILE` / `APPDATA` / `HOME` / `XDG_*` 指向临时目录的子进程里跑**，绝不允许对着开发者自己真实的 `~/.xuangene` 和正在运行的 daemon 做。启动/停止的是用户的生产任务，不是我们的测试对象。

**错误状态的自查项**：每新增或修改一个错误状态，问一句「**用户看到它该做的动作是哪一种**」。动作相同的可以合并，动作不同的必须分开。
- 版本不可识别 → 用户该**升级**
- 文件不可执行 → 用户该**安装/重装**
- 来源不明（`managed_by: unknown`）→ 用户该**改安装方式**
- 环境问题（端口占用等）→ 用户该**处理环境**，不是重装（`daemon-error` + `detail` 透传 stderr）

这个聚合在实现里出现过三次不同入口（`cli-too-old` vs `unknown-source`、`cli-too-old` vs 第五/六行），所以它作为一个固定检查项，而不是一条一次性结论。**`daemon-timeout` 被当成「probe 失败的兜底」就是第四类被错分到第一类**：端口占用会让用户去查 daemon，而该做的是处理端口。

面板与 service（本机可验）：
- [ ] `bun run extensions:build` 通过，启动日志出现 `Built 3 built-in extension(s)`
- [ ] 面板出现「璇玑工作台」图标，打开不白屏
- [ ] 未安装时：显示「未安装」、不报错；`{base}/{tag}/manifest.json` 到位后安装按钮可用（走两次静态 GET），未到位时按钮禁用并给手动指引
- [ ] 沙箱里预置 0.4.37 → 面板出现「可更新到 0.4.37.1」→ 升级 → 版本正确、`install.json` 正确
- [ ] 开始 → 「运行中」；停止 → 「已停止」；重启 → 状态正确
- [ ] **端口被占用时点「开始」→ 面板显示 `daemon-error` 的 `detail`（stderr 尾行），不是「daemon 无响应」**。这条锁的是「错误码把人引向正确动作」：端口问题该处理端口，不是查 daemon
- [ ] 自启 enable/disable 后重读状态一致；`unsupported` 不显示成失败
- [ ] 升级到更高版本 → 「运行的 vX，磁盘上是 vY，重启后生效」；重启后一致
- [ ] **升级后要证明「换了」，不只是「说换了」**：升级前后各读一次，**必须同时满足 `before != after` 且 `after == 期望值`**。只判「变了」会把「升级失败但版本号被别的逻辑改了一下」判成成功
  - 期望值（`current` / `installed_version` 比较前两边都 trim 掉 `v`）：`update --check` 的 `current` → `1.1.6`；`daemon status` 的 `binary.installed_version` → `1.1.6`（原始输出 `v1.1.6`）
  - `version --output json` 的 `commit` → 新包的 commit（**联调期**为 v1.1.6 的 `b1aa51e3`；**正式验收**用发布版本，目前定 v1.1.7、commit 待璇玑准信，届时更新这一处），**不 trim**，哈希原样比
  - **commit 断言的前提是打包时工作树干净**：Go 把 HEAD 写进 `commit` 字段，但 dirty 树下的内容并不描述那个 commit，字符串对上了内容也可能不对（v1.1.6 就是 dirty 打的，自带 `main.commit=b1aa51e3 may not describe the exact build` 警告）。处理方式：
    - 优先：CLI 在 `version --output json` 里输出 Go build info 的 `vcs.modified`（Go 1.18+ 默认嵌入），我们据此判「这次构建是否脏」——这是唯一能从二进制侧自证、不依赖对方声明的路子
    - 兜底：在验收记录里**明写「commit 可信度未验证（打包树状态未知）」**，不要把「字符串对上了」当成「内容对上了」
  - 若 `update --check` 在升级后仍返回旧的 `current`（CLI 缓存），`after` 要重新跑一次 `--check` 再读，不要复用升级前那次
- [ ] sha256 不匹配 → 失败且旧版本仍可用
- [ ] 安装中关闭面板再打开 → 作业状态仍在（service 没重启时）
- [ ] 宿主重启后打开面板 → 不显示幽灵进度条
- [ ] 最小桩 `{"ok":true,"binary":null}` 不抛异常
- [ ] `managed_by: "package"`（手工造一个假 `dpkg -S` 分支测试）→ 两个按钮都禁用
- [ ] 同 id 的旧用户包存在时，内置包正常显示（不去覆盖它）

不可在本机验（标「未验」，交付说明里写清）：
- Linux：`dpkg -S` / `rpm -qf` / systemd user unit / 只读 app 目录实际启动
- macOS：LaunchAgent / Rosetta 架构不一致提示 / ad-hoc 签名的实际可执行性
- Electron 打包后的启动（`electron:dev` 与 `package` 都要跑一次，dev 通过不代表打包通过）

## 13. 与璇玑侧的对接状态

| 项 | 状态 |
|---|---|
| `daemon status --output json` | 已交付（含真机 fixtures） |
| `update --check --output json` | 已交付 |
| `version --output json` | 已交付 |
| 命令面 + 退出码契约 | 冻结 |
| `update --manifest --output json` | 已交付（`bb1c86ce`） |
| 可升级 fixture 渠道（0.4.37 → 0.4.37.1） | 已交付，已用于联调 |
| `installed_version` 的 build 判定修复 | 已交付（`4f876c1f`） |
| **不依赖 CLI 的发布元数据（全新安装）** | 本地渠道已交付（v1.1.6 带 `manifest.json`，6/6 与 `checksums.txt` 一致，已实测）。**正式渠道待发布**：`{base}/v1.1.5/manifest.json` 当前仍是 404 |

`update --manifest` 由已安装的 CLI 执行；**全新安装**走两次静态 GET（§9 末尾），秒级可联调，不依赖任何 CLI 改动。

**当前发布门槛（base 已定 = `https://xuangene.quukk.com/api/kf/cli/releases`，不再是待办）**：

1. **官方渠道上真的存在 `{base}/{tag}/manifest.json`**——正式渠道 v1.1.5 是 404，只能靠发布下一个版本产生
2. **正式版 unix 包的 tar header 必须带执行位**——v1.1.5 / v1.1.6 都是 0666。只影响「官网手动下载 tar.gz」这条路径（`install.sh` 和 CLI auto-update 各自 chmod/继承，已自救），但会以 `Permission denied` 误导用户以为是文件损坏
3. **正式发布的 `-ReleaseBase` 必须传 https 的自家域名**（锚在**输入**，不锚在输出）。CLI 自 `f7be357e` 起会**丢弃非 https 的 asset URL**、改用 `{base}/{tag}/{file}` 重拼（`TestKfReleaseManifestStaticIgnoresPlainHTTPAssetURL` / `TestKfReleaseManifestStaticFallsBackToBaseForLoopbackHTTP` 锁着），所以渠道 JSON 里的 `http://113.249.120.24:8981` **不会进那 6 条 url——它早已被过滤，不是待修项**。真正会关通道的是 **base 本身是 http**：那时 `--manifest` 输出全是 http，我方闸判 `insecure-source`，升级对所有存量用户确定性关闭。检查动作：发布前看打包命令里的 `-ReleaseBase`；`--manifest` 输出全 https 只作**结果验证**
   - **为什么锚输入不锚输出**：输出是「CLI 的过滤逻辑 × 我们的 base」两者的乘积，它绿了你分不清是哪边生效；输入的 base 才是我们能控制、且会被人无意改掉的那个。用输出当判据，等于用一个下游实现的正确性来证明自己的配置有没问题
4. **正式打包时工作树必须干净**——否则 `commit` 只是 HEAD 的名字，不能作为内容指纹（v1.1.6 是 dirty 构建，自带 `may not describe the exact build` 警告）

**排序判据是「收敛性」，不是「严重性」**：只看「发出去撤得回吗」会把 ①③④ 排在一起；加上「事后发现得了吗」才分出高下——**④ 是唯一同时落在两个「不能」里的**（包里没有任何痕迹 + 发出去撤不回），所以它最先，不是因为它更严重，是因为**它的代价不随时间收敛**：放一个月还是那样，且没人会知道。

决策点在**犇马切发布分支之前**。任一门槛未落地时，发「未安装 + 手动安装指引 + 按钮禁用」，并在发版说明里写明——这只是保节奏的降级，不是可接受终态（客户明确否掉的就是「还要自己装一次」）。

> 这四条会随进度变化。**改动本节时同时更新 `tmp/xuangene-ledger.md`**，否则这节会变成第二份互相矛盾的状态记录。

## 2026-12-01 变更注：方案 A，安装归官方脚本

客户 2026-12-01 拍板：**安装统一走官方安装脚本，本扩展只发现、不安装。** 上一节末尾那句「未安装 + 手动安装指引 + 按钮禁用」随之作废——不是把按钮置灰，是整个安装入口被替换。

`resolveBinary()` / `fixedCandidatePaths()` / `detectManagedBy()` 全部保留：发现与复用仍是唯一入口。

### 空态（`kind === 'not-installed'`）契约

1. 不构造安装按钮，不调用 `POST /install`。
2. 展示一段等宽命令块（可选中），主按钮为「复制安装命令」。
3. 命令按宿主 OS 二选一：Windows 用 `install.ps1`（PowerShell），其余用 `install.sh`；命令内 URL 与 `RELEASE_BASE` 同 origin，**合入前手工核实一次 200 并写进 PR**。
4. 复制只在 `writeText` 兑现后提示「已复制」；reject 或 `navigator.clipboard` 不存在时，改为选中命令文本 + 「复制失败，请手动选中上面的命令」。**不得提示未发生的动作。**
5. 文案要承认「可能已经装过」：**未检测到 ≠ 未安装**。

### 同批删除

`card.installUnavailable`、`card.probing`，以及 `if (!view.installAvailable)` 整块分支。理由是它们解释的按钮已不存在；改写成「渠道未响应所以无法生成命令」会重新造一个假因果——安装命令是常量文本，不依赖渠道。

`installAvailable` / `installChannel` 探针本轮**只停止读取，不删除**；与 `/install` 路由、`install.ts` 机制一起在下一次纯删除批次处理。

### 必须保留

`phase.download / verify / extract / place / start`——`/update` 走同一条 `installTask`，进度条依赖这些 key，删掉会让升级进度变空白。

### 已知限制

- `managedBy === 'unknown'` 的用户（已装但无 record）**不落空态**，其可执行指引（重跑一次安装命令即可被识别）必须出现在 `statusCard`；`upd.unknownHint` 所在的 `updateCard` 只在有新版本时渲染，渠道抬 `latest` 之前那句永远不可见。
- Windows 上脚本装在 `%LOCALAPPDATA%\xuangene\xuangene.exe`，不等于 `installTargetPath()`，因此不进认领；重跑安装是那批用户的唯一出路，文案必须替他说出来。

### 门禁

面板不再提供安装入口**合入并给出提交号**之前，客户侧不批准上传 `manifest.json`。两侧都要能核对到对象，口头完成不算。
