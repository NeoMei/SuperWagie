# 璇玑工作台 · 阶段 1 验收（状态 / 启停 / 自启）

日期：2026-11-30　实现：宋万　评审：郝二
对照规格：`docs/specs/2026-11-30-xuangene-workbench.md`

## 1. 已实现

| 文件 | 内容 |
|---|---|
| `service/cli.ts` | 二进制解析（install.json → 固定位置 → PATH）、来源判定（dpkg/rpm → Cellar → install.json）、`runProcess`（stdio `ignore/pipe/pipe`、可 kill、区分超时）、spawn 时注入 PATH（仅 download） |
| `service/status.ts` | `/status` 组合：自有探测 + 一次 `daemon status --output json`；缺键一律落 `null`/`unknown`；`ok` 只表示“有没有拿到答案” |
| `service/main.ts` | Bearer 校验（含 `/health`）、`/health`、`/status`、`/daemon/start|stop|restart`、`/autostart/enable|disable`、`/logs`（尾部 64KB、轮转重读） |
| `panel/model.ts` | 缺键宽容的 normalizer + 状态派生 + 版本/架构不一致判定 |
| `panel/main.ts` | 状态卡、版本提示、架构提示、开始/停止/重启、自启开关、两段式停止确认、30s 轮询 / 2s 提速 / 隐藏暂停、两层错误（传输 vs payload）、常显脚注 |

测试：`bun test packages/extensions/xuangene/service/status.test.ts packages/extensions/xuangene/panel/model.test.ts` → 22 pass。

## 2. `process.chdir(os.tmpdir())` 的效果与边界

已按指示加为 service 第一个可执行语句。验证：

1. 用 `cwd = packages/web/server/built-in-extensions/xuangene` 手工启动 service（模拟宿主 spawn），`/health` 200 后重命名 `built-in-extensions` → **成功**。说明 cwd 锁确实解除了。
2. 但 **dev 跑着时 `bun run extensions:build` 仍然 EPERM**。此时没有任何 service 进程（已确认），说明锁的来源不是 service 的 cwd，而是 dev 服务进程本身：`bun --watch server/index.js` 的 watcher 覆盖 `packages/web/server/**`，其中包含构建输出目录。Windows 上“重命名一个被 watcher 持有的目录”同样 EPERM。
3. dev 停掉后构建必然成功，dev 起来后必然失败——复现稳定。

结论：chdir 这条该改（残留 service 不会再钉住目录），但它不足以达到“dev 跑着也能重建”。要真正达到，得改 dev 脚本的 watch 忽略规则（共享文件，`packages/web` 的 `dev:server:watch`），这个决定留给你。

## 3. 验证记录（本机，Windows）

| 项 | 命令 / 操作 | 结果 |
|---|---|---|
| `/status` 未安装形状 | 单测 + 真机（初始没有 install.json 时走 unknown） | `ok:true`、`binary:null`、`reason:cli-not-installed`，不调用 CLI |
| `/status` 已安装 | 把 fixture 的 `xuangene-cli-0.4.37-windows-amd64.zip` 解到 `%LOCALAPPDATA%\xuangene\bin\` 并写 `%APPDATA%\xuangene\install.json` | `installedVersion:v0.4.37`、`build:release`、`managedBy:download`、`os/arch` 正确、`autostart.state:enabled` |
| `/daemon/stop` | 经宿主 `/api/guests/.../service/request` | `ok:true`、`exitCode:0`、`state:stopped` |
| `/daemon/start` | 同上 | `ok:false`、`exitCode:1`，CLI 原文：`list workspaces: ... dial tcp 192.168.3.14:8080 ... refused`。**环境问题**：这台机器的璇玑 daemon 指向的内网服务当前不可达，不是本期代码 |
| 自启 enable/disable | 同上 | `disable→ok:true/exit:0/state:disabled`；`enable→ok:true/exit:0/state:enabled`；注册表 `HKCU\...\Run\Xuangene` 随之增删 |
| 面板 | headless Chromium 打开 5180 → 点「璇玑工作台」 | 卡片显示 `已停止`、`已安装 v0.4.37`、`开机自启`（勾选）；按钮齐全，不白屏 |
| 环境已还原 | — | 删除临时 `bin\` 与 `install.json`，Run 键写回原值（指向旧二进制 `…\xuangene\xuangene.exe daemon start --foreground --autostart`） |

**副作用提醒（纪律事故，见 §7）**：验证 `/daemon/stop` 时停掉了本机用户原本在跑的璇玑 daemon（当时 `active_task_count: 0`）。它现在起不来，因为上面那条内网服务不可达；服务恢复后 `xuangene daemon start` 即可。

## 4. 契约差异（实现按真机为准）

1. **自启命令是 `xuangene daemon autostart enable|disable`，不是 `xuangene autostart …`**（璇玑设计文档 §4.1.2 的命令面表写的是后者）。真机 `xuangene autostart` 直接 `unknown command`，退出 1。已按 `daemon autostart` 实现并验证通过。这条要回给璇玑改文档。
2. **`build` 只有 `daemon status` 的 `binary.build` 才有**；`version --output json` 没有该字段。已改为优先取 CLI 的构建标记，版本号正则只做兜底，且兜底不放宽（`v0.4.37`、`dev`、`1.2.0-rc1` 都判 `dev`）。
3. Windows 固定位置：规格只写了 `%LOCALAPPDATA%\xuangene\xuangene.exe`，但我们的安装落点是 `…\xuangene\bin\xuangene.exe`（璇玑 §4.1.1(4)）。解析顺序里把 `bin\` 放在旧路径之前，否则装完找不到自己的二进制。

## 5. 阶段 1 的三条裁决（已由架构师确认，已落地）

1. **「检查更新」单开路由**：`GET /release/check`（10s，只读）与 `GET /release/manifest`（只在安装/升级时调），`/status` 保持 3s 本地查询。已按此实现。
2. **`permissions.exec` 如实列全**：`["xuangene", "dpkg", "rpm"]`。已改。
3. **Windows 装到 `…\xuangene\bin\xuangene.exe`**，旧路径只读保留。已改规格与解析顺序。

## 6. 阶段 2：安装 / 升级（同日完成）

### 6.1 实现

| 文件 | 内容 |
|---|---|
| `service/archive.ts` | 零依赖解包：zip（中央目录 + stored/deflate）与 tar.gz（逐 header 扫描），**按根条目名取**，不脱层 |
| `service/release.ts` | 从 `update --manifest` 的输出里按宿主 os/arch 选一条；缺 `sha256` → `checksums-incomplete`；CLI 失败 code 原样透传 |
| `service/install.ts` | scheme 闸（https，仅回环允许 http）、流式下载边写边算 sha256、30s 空闲超时（逐块重置）、原子替换 + 失败回滚、`install.json` temp+rename |
| `service/main.ts` | `GET /release/check`、`GET /release/manifest`、`POST /install|/update`（202 + jobId，单作业互斥）、`GET /job/<id>`；`/status.busy` 反映运行中作业 |
| `panel/*` | 检查更新 / 升级·安装 / 查看日志按钮；作业进度（有 Content-Length 用条 + 真实字节，没有只用 spinner + 已下载量）；日志 `pre` + `textContent`；打开时按 `status.busy` 续接轮询 |

单测：`bun test packages/extensions/xuangene` → 47 pass（含真 fixture 的 zip/tar 解包与 checksums 对账）。

### 6.2 验证（全部在沙箱 HOME 下）

沙箱：`%TEMP%\xg-sandbox`，`USERPROFILE/HOME/APPDATA/LOCALAPPDATA/XDG_CONFIG_HOME` 全指向它，PATH 去掉真实 `…\Local\xuangene`（否则解析会回落到用户的二进制），手工起 service（端口 39998，token 独立），fixture 渠道 `node serve.mjs 19800`。

| 项 | 结果 |
|---|---|
| 沙箱内 `/status` | `installedVersion:v0.4.37`、`build:release`、`managedBy:download` |
| `/release/check` | `update_available:true`、`latest:0.4.37.1`、`reason:newer-available` |
| `/release/manifest` | 6 平台 artifacts，sha256 齐全 |
| `POST /update` | 202 + jobId；作业走 download→verify→extract→place；`done` |
| 升级结果 | `version --output json` → `v0.4.37.1`；`install.json` 指向 `…\xuangene\bin\xuangene.exe` |
| sha256 不匹配 | 把 fixture 复制一份、翻掉 windows zip 里一个字节（校验和不动）→ 作业 `failed` + `checksum-mismatch`，旧版本仍可执行 |
| 未安装时 `POST /install` | 409 + `cli-not-installed` |
| 面板 | 5180 打开：状态卡 + 开始/停止/重启 + 自启 + 检查更新 + 升级/安装 + 查看日志，不白屏 |

**未验**：真实「未安装 → 一键安装」（见 §6.3）、`managed_by:package` 分支（本机无 dpkg/rpm）、Windows 下 daemon 运行时的替换（本机 daemon 起不来）、作业进行中关面板再打开、Electron 打包后启动。

### 6.3 新发现的洞：未安装时没有发布元数据来源

`update --manifest` 需要一个**已安装的 CLI** 来跑；`binary === null` 时拿不到 `artifacts`。而规格要求「未安装 → 显示安装按钮并可安装」。我们没有自己拼渠道规则（`latest.json` + `checksums.txt`）——那是璇玑明令禁止的「另写命名规则」。现在 `POST /install` 在未安装时返回 `cli-not-installed`，面板如实显示错误。

需要裁决（二选一）：
1. 璇玑提供一个**不依赖 CLI** 的 manifest 端点（同样的 JSON），扩展直接 GET；
2. 扩展内置渠道根常量，按 `/<base>/latest` + `/<base>/<tag>/checksums.txt` 自己取——这等于把他们的命名规则复刻一份，我不建议。

### 6.4 两条 fixture 细节（不是我们的 bug，但会误导后来人）

1. `checksums.txt` 里是**压缩包**的 sha256，不是解出来的二进制的。所以校验对象是下载到的产物，这一点与实现一致。
2. 产物 URL 来自渠道返回的 `latest.json` 内容，**不是**由 `XUANGENE_KF_RELEASE_API_BASE` 拼出来。只把 base 指到另一个端口、却沿用原 `latest.json`，下载仍会打到旧端口（我因此第一次的「坏校验和」测试假通过，已复核）。

### 6.5 错误码增量（需要进规格表）

`insecure-source`（非 https / 非回环 http）、`unknown-source`（存在二进制但来源不可判，拒绝覆盖）、`checksum-mismatch`（下载内容与 manifest 不一致）、`install-failed`（其它意外）、`busy`（已有作业在跑）。

## 7. 纪律事故记录（如实）

- **谁**：研发工程师宋万（本次实现）在阶段 1 验证 `/daemon/stop` 时。
- **什么时候**：2026-11-30 约 13:2x（本机时间）。
- **停了什么**：用户真实运行中的璇玑 daemon（pid 27536，命令 `xuangene.exe daemon start --foreground`，已运行 4h32m）。
- **当时任务数**：`active_task_count: 0`、`running_task_count: 0`、`resource_wait_task_count: 0`。
- **现在什么状态**：`stopped`。用户这台机器的 daemon 指向 `192.168.3.14:8080`，该服务当前不可达，`daemon start` 直接退出 1（`list workspaces: ... connection refused`）。我**不再尝试拉起**，恢复交给用户。
- **根因**：验证时直接对着真实 `~/.xuangene` 和真实注册表跑，没有先做沙箱隔离。
- **现在的做法**：阶段 2 全部在 `%TEMP%\xg-sandbox` + 独立端口下完成（见 §6.2），注册表相关的自启验证只用「读状态」，没有再写用户的 Run 键。

## 8. 阶段 3：存量 CLI、真渠道、视觉与打包

### 8.1 存量 CLI（发布当天的全体用户）

1. **未安装判据**：分支只看我们自己 `resolveBinary()` 的 fs 解析结果，CLI 输出里的 `binary` 只作补充。老 CLI 没有 `binary` 键时仍显示「已安装」。
2. **磁盘版本**：`version --output json` 能解析就取 `version`，不能就从 stdout 抓第一个版本 token；先 trim+去前导 `v` 再套 `^\d+(\.\d+){2,}$`。`dev`/rc/哈希/dirty/拿不到 → 不自动升，报 `cli-too-old`。
3. **自启能力**：`daemon autostart --help` 探一次，按二进制路径缓存；缺失时 `/status` 回 `autostart: {state:"unsupported", detail:"cli-too-old"}`，面板置灰并显示「当前 CLI 不支持」。
4. **`update --check/--manifest` 缺失**：只认 `unknown command` 这一种失败才回落静态清单；网络错误、超时、其它非零一律失败。沙箱用伪造老 CLI（纯文本版本、无 update/autostart）验证：`/status` v0.4.37 + `cli-too-old`，`/release/check` 从 19800 得出 `0.4.37.1`，`/update` 完成后 v0.4.37.1，自启缓存被失效后变为 enabled。

### 8.2 真渠道与负向测试（fixture 19800，全部沙箱 HOME）

| 项 | 结果 |
|---|---|
| A 零安装主路径 | 通过：202 → job done → 二进制 v0.4.37.1、`install.json` 正确、沙箱 HOME 下**没有** `.xuangene` |
| B1 `file=../../evil.zip` | 通过：`checksums-incomplete`，代理日志只有 `/latest` 与 `manifest.json`，**0 次 zip 请求**，无 binary |
| B2 sha 大写 / 63 位 | 通过：两次都是 `checksums-incomplete`，0 次 zip 请求，无 binary |
| B2b 合法文件名但 404 | 通过：`download-failed`，无 binary（该下载确实发出 1 次 zip 请求并 404） |
| B3 zip 翻字节、清单不动 | 通过：`checksum-mismatch`，旧二进制仍可执行 v0.4.37；无 staged 残留 |
| C 作业中再 POST | 通过：409 `{code:"busy"}`；`/status.busy` 有值 |
| 终态断言 | 每个失败作业后 `busy` 已清、`lastError.code` 正确；`workDir` 无归档、`bin` 无 `.xuangene-new-*` |

失败路径新增 `/status.lastError`，新作业启动时清空；作业 `finally` 同时删归档和 staged 文件。

### 8.3 视觉与图标

- 用真实 `panel/main.ts` + stub host 的临时 Vite 工程，在 320/540 跑七态（未安装 / 已停止 / 运行中 / 可更新 / 进行中 / 无响应 / 冷启动）：**全部 `scrollWidth === clientWidth`（无横向溢出）**，断点 430，窄版隐藏说明与路径、按钮撑满。截图在 `tmp/xg-preview/shot-*.png`。
- 未安装态：按钮禁用 + 「自动安装暂不可用，请按璇玑官方文档手动安装 CLI」。
- 图标：`panel/icon.svg` 使用品牌 symbol，viewBox 按内容 bbox 裁成 `226 232 498 498` 并在文件里写了裁剪依据；`package.json` 与 `registry.json files[]` 已加。A24 侧栏截图：`docs/reports/2026-11-30-xuangene-rail.png`（14px，与宿主原生图标同排，第 4 个「环+点」）。

### 8.4 未验 / 已知问题

1. **Electron 打包未验**：本机 `node_modules/electron` 不存在；`bun run electron:dev` 在扩展构建完成后直接报 `bundled OpenCode CLI missing at packages/electron/resources/opencode-cli/opencode.exe`。按纪律没有改依赖。
2. **宿主 dev 面板空白（待复核）**：最新构建在 5180 的侧栏 iframe 里 `#root` 为空；同一份 `panel/index.html` 直接顶层打开可正常渲染冷启动卡，320/540 预览也正常。已排除 bundle 本身，怀疑宿主 sandbox/注入脚本的加载时序，下一步用 OOPIF 注入 `window.onerror` 定位。
3. `managed_by: package` 分支、macOS/Linux 真机、daemon 运行时替换仍未验。
4. 官方 base 已填 `https://xuangene.quukk.com/api/kf/cli/releases`；当前 `/v1.1.5/manifest.json` 仍 404，零安装会显示可见的 `release-check-failed`，等璇玑发版后自然可用。
5. `bun run check:changed` 的 anti-slop 步骤在 Node 24/Windows 无法 `spawnSync('bunx')`（脚本工具问题）；type-check / lint / dead code 通过，手跑 `bunx oxlint -c oxlint.anti-slop.config.ts ... packages/extensions/xuangene` 为 0 findings。

## 9. 阶段 4：真渠道 8080、升级断言、判据细化（2026-11-30 第二轮）

### 9.1 渠道 env 透传（决定性实验）

本地渠道 `http://127.0.0.1:8080/api/kf/cli/releases`，v1.1.6 的 `latest.json` 里 `browser_download_url` 全是 `192.168.3.14:8080`。用 `update --manifest --output json` 跑两组，**断言不是目视**：

- `XUANGENE_KF_RELEASE_API_BASE=http://127.0.0.1:...`：`count===6` 且 6 条 host 全为 `127.0.0.1` → **True**
- `...=http://192.168.3.14:...`：`count===6` 且 6 条 host 全为 `192.168.3.14` → **True**
- 空集合自检：`Assert-Urls @() '127.0.0.1' 6` → **False（会红）**，锁死「0 条 artifacts 不许绿」

结论：**env 已透传到 CLI 子进程，璇玑「asset 非 https 就忽略、按 base 重拼」的修复也生效**。service 侧 `cliEnv` 在 `XUANGENE_KF_RELEASE_API_BASE` 存在时显式写入子进程 env（不存在时不写，生产用编译期常量）。第一行（127）单独就是决定性的：asset 和编译常量的替代路径都指向 192。

### 9.2 安装 / 升级（8080 渠道，沙箱 HOME）

| 项 | 结果 |
|---|---|
| 全新安装 | job done；`version=v1.1.6`、`commit=b1aa51e3`；`install.json` 正确；沙箱 HOME 下**没有** `.xuangene` |
| 升级前 | 模拟老 CLI：`version` 输出 `xuangene version v0.4.37`（exit 0），无 build 键，`update` 缺命令 |
| 升级后 | job done；`version=v1.1.6`、`commit=b1aa51e3`、`daemon status.binary.installed_version=v1.1.6`、`update --check.current=1.1.6` |
| `update --check` 缓存 | 升级后连跑两次，`current` 都是 `1.1.6` —— **未发现缓存** |
| 终态 | `busy` 已清，`lastError` 为空 |

**期望值硬编码为常量**（`v1.1.6` / `b1aa51e3` / `1.1.6`），不从 manifest.json 反读。
**注意：v1.1.6 是 dirty 构建**（对方确认 `main.commit=b1aa51e3 may not describe the exact build`）。`commit` 只作该产物的标识符，**不代表内容指纹**，不可拿它判断两次构建内容一致。

### 9.3 桩来源（如实）

- **模拟桩**：`tmp/xg-fake-old/fake.ts`（编译成 exe），手写输出。用它跑的是**可破坏的升级替换**——因为真实 v1.0.0 的 `daemon status` 会连到本机真实 daemon（沙箱 HOME 也拦不住），有停掉用户 daemon 的风险。所以替换链路验的是**我们的判据实现**，不是真实老 CLI 的措辞。
- **真实老 CLI**：本机有 `multica/dist/kf-release/v1.0.0/…windows-amd64.zip`（真实二进制，非 v0.4.37）。只做**只读**验证：
  - `version --output json` → exit 0，正常 JSON（v1.0.0）
  - `update --check --output json` / `update --manifest --output json` → **`unknown flag: --check` / `unknown flag: --manifest`，exit 1**
  - `daemon status --output json` → 正常，但**无 `binary` 块**（无 build 键）
  - `daemon autostart --help` → 正常（支持自启）
  - service `/status` → `version=v1.0.0`、`build=unknown`、`managedBy=download`
  - service `/release/check` → `ok:true / available:true / latest:1.1.6`，即**能力缺失后成功回落到静态清单**
- **未拿到真实 v0.4.37**：本机没有该 tag 产物（历史目录从 v0.0.11 起），所以「真实 v0.4.37 的确切措辞」仍未验。

### 9.4 由真实 v1.0.0 暴露并修复的 bug

旧回落条件只认 `unknown command`，但真实 v1.0.0 报的是 **`unknown flag: --check`**。若不改，所有 1.0.x 用户的 `/release/check` 和 `/update` 都会直接失败、永不回落静态清单。
现改为复用能力缺失四串（`unknown flag` / `unknown shorthand flag` / `unknown command` / `flag provided but not defined`，大小写不敏感）。真实 v1.0.0 已复测通过。

### 9.5 判据与文案（本轮定稿）

1. **升级闸按 `binary.build` 三档**（来自 `daemon status.binary.build`；`version` 输出里没有 build）：
   - `release` → 允许，**不看版本号正则**（`1.1.6-hotfix` 不被永久判死）
   - `dev` → 拒绝，新码 `non-release-build`
   - 缺键 → 才用版本号兜底：去 `v` 后 `^\d+(\.\d+){2,}$` → 允许；否则 `cli-too-old`
2. **version 探测六行表**（`status.ts: probeVersion`）：带 `--output json` 跑 → 仅能力缺失才不带 flag 重试 → 成功有版本串=已安装；成功有 `xuangene` 无版本串=`cli-too-old`；其他= `binary-not-runnable`。不靠 errno 分支。
3. **`binary-not-runnable` 仅用于 version 探测**。`daemon` 业务失败落 `daemon-error` 或 CLI 自己的 code；`daemon-timeout` 只给真超时（3 秒无返回）。
4. **daemon 失败码**：`daemon start/stop/restart` 没有 `--output` flag，失败只有退出码 + stderr，因此统一落 `daemon-error`；detail 取 stderr 最后一行非空、去尾空白、截 200 字符，原样显示、不解析。真实 v1.1.6 的 `daemon status --output json` 顶层键为 `active_task_count/agents/autostart/binary/cli_version/daemon_id/device_name/ok/os/pid/profile/resource_wait_task_count/running_task_count/server_url/skipped_agents/started_at/status/uptime/workspaces`，**没有 `code` 键**，所以 `probed.code` 的透传分支已删除；`/status` 只用 `timedOut ? daemon-timeout : daemon-error`。`daemon-timeout` 只给真超时。补充：`daemon-start-failed` 是本轮我手写假桩（`tmp/xg-fake-daemon/fake.ts`）返回的字符串，不是 CLI 也不是 service 的输出；对应的面板文案已删除，避免不可达分支。
5. **文案分场景**：`release-check-failed` 在零安装显示「发布渠道暂不可用，请稍后重试或手动安装」，升级场景才是「检查更新失败」；`cli-too-old` 去掉「无法确认来源」（那是 `unknown-source` 的事）；`non-release-build` 单独一条。零安装失败通过 `/status.lastError` 在未安装卡片里常驻显示，不再只靠转瞬即逝的 toast。
6. **URL 闸**（`install.ts: assertSourceUrl`）：https 无条件放行；回环 `http` 放行（`127.0.0.0/8`、`[::1]`、`localhost` 去尾点）；解析失败 / `origin === "null"` 一律 `insecure-source`。开关分支未写（预发 tag 方案撤回后不需要）。

### 9.6 chmod 0755 + 断言（单独一行）

官方 4 个 unix tar.gz 的 tar header mode 是 **000666**，没有执行位；Windows zip 不受影响。实现：

- 解压写临时文件后，**非 Windows** 先 `chmod(staged, 0o755)`，再 `stat` 断言 `(mode & 0o111) !== 0`，为 0 报 `binary-not-runnable`；
- 断言放在**替换之前**，失败时旧二进制保持原样；
- Windows 分支跳过（chmod 空操作、mode 不反映执行位，检查会误报）；
- `replaceBinary` 里对最终路径的 `chmod 0755` 保留。

### 9.7 面板空白：复现结论

不是 bug，是**首次加载慢**：

- 自建 `sandbox="allow-scripts"` 包装页加载同一 guest URL → 正常渲染（`#root` 有内容，storage 被拒无所谓），排除沙箱/opaque origin；
- 真实宿主 iframe：`readyState=loading`、`#root=0` 持续到约 8 秒，之后 `complete` 且渲染完整（运行中 / v1.1.6 / 重启·停止·日志 / 版本更新 / 开机自启）；
- 宿主 dev 页控制台有两次 `WorkerPoolManager: worker initialization timed out after 10000ms`，是宿主 dev 页抢渲染主线程；
- 等宿主页稳定后再打开，**2 秒内**渲染完成；
- `main.js` 请求：`200`、`text/javascript`、`initiator=script`、`took 28–31ms`；iframe 用 `src`（非 `srcdoc`）。

旧 blank 截图是重建扩展后旧 grant 的残留（曾出现同 grant 下 `index.html` 200 而 `main.js` 404）。重开新页面即正常。

### 9.8 本轮验证命令

- `bun test packages/extensions/xuangene` → **75 pass / 0 fail**
- `bun run type-check` → exit 0（3,887 files）
- `bunx oxlint -c oxlint.config.ts packages/extensions/xuangene` → exit 0
- `bunx oxlint -c oxlint.anti-slop.config.ts packages/extensions/xuangene` → **0 findings**
- `bun run dead-code` → 无新增 findings（仅 1 条既有 knip 配置提示）
- `bun run lint` 的 `--filter '*'` 在本机报 `bun: Operation not permitted`（宿主脚本/环境问题，非本扩展）；已用等价 `oxlint` 直跑覆盖本扩展。
- `bun run extensions:build` → `Built 3 built-in extension(s)`

### 9.9 仍未验

1. 真实 v0.4.37 的确切输出（本机无该产物）。
2. 用**真实老二进制**跑可破坏的升级替换（本机真实 v1.0.0 会连真实 daemon，未做）。
3. macOS/Linux 的 chmod 断言真机（本机 Windows 只验了纯函数）。
4. `managed_by: package` 分支。
5. Electron 打包形态（本机缺 `node_modules/electron` 与内置 CLI）。

### 9.10 两处收尾

**静态骨架**：`panel/index.html` 的 `#root` 里预置了一段纯 HTML + 内联 CSS（标题 + 两条灰条），`main.ts` 首次 `render()` 用 `replaceChildren()` 覆盖。JS 排队时不再表现为纯白，最坏情况也能看到标题。

**grant 过期是否自愈（宿主侧，只读分析）**：

- `useGuestFrameUrl.recoverExpiredNavigation()`：`kind === 'document'`（`srcdoc`）直接返回 false；未到 `expiresAt` 返回 false；已过期则**第一次**重新 mint（`reloadGeneration + 1`）并返回 true，**第二次**才置 `error`。
- `PluginPane` 在 iframe `onLoad` 里调用它：`if (recoverExpiredNavigation()) return;`。所以**真过期**时，整棵 grant 资源都会失败、`onLoad` 会触发，下一轮用新 grant 重载，能自愈一次。
- 但本轮看到的 `index.html` 200 / `main.js` 404 **不是过期**：这是重建扩展后，dev 页仍持有旧 grant 的目录快照；`expiresAt` 未到，`recoverExpiredNavigation` 返回 false，**不会自愈**。恢复条件是 `instanceKey` 变化（扩展启用/版本变化）或关掉面板重开（重新 mint）。生产环境扩展文件不会在 grant 生命周期内被替换，所以这是 dev 专属竞态。

### 9.11 码表与诊断字段（第二轮收尾）

- `daemon-start-failed` 的文案已删：该码只存在于我手写的假桩里，没有任何真实路径产生。
- 恢复 `probed?.code` 透传：璇玑确认 `daemon status --output json` 的 `code` 只在探测失败时出现，取值 `daemon-timeout` / `daemon-probe-failed`。`/status` 顶层新增 `detail`。
- **`probeDetail` 的字段顺序是 `message` 在前、`detail` 在后**：CLI 失败分支的实际字段是 `message`（`err.Error()`），不是顶层 `detail`；`autostart` 内层才有 `detail`。没有 `message` 时用 `detail` 防御。都没有则用 stderr 尾行，我们自己的 spawn 超时写「本地 CLI 3 秒未返回」。
- 新增 `daemon-probe-failed` 文案：「璇玑 daemon 状态探测失败：CLI 能运行，但读不到 daemon 状态。」；与 `daemon-timeout` 分开。
- `panel/model.ts` 的 `UpdateView.reason` 改名 `checkReason`（来源是 CLI、只作诊断、当前无 UI 消费）；`status.reason` 不动（来源是我方 service，`kindOf()` 在读）。按 `code` 出文案，不按 `reason` 分支。
- **spawn env 改成显式白名单**：`buildCliEnv(source, binary, managedBy)` 只挑 OS/runtime 必需键（PATH、PATHEXT、COMSPEC、SystemRoot、WINDIR、HOME/USERPROFILE/APPDATA/LOCALAPPDATA/XDG_CONFIG_HOME、TEMP/TMP、LANG/LC_ALL、TZ、USERNAME 等），外加显式 `XUANGENE_KF_RELEASE_API_BASE`。用户的其它 `XUANGENE_*` 不再漏进子进程。
- 本轮测试新增：`probeDetail` 的 message/detail 优先级与 stderr 兜底、`daemon status` 的 `code`/`message` 透传、**真 spawn 读子进程 env** 的白名单负向断言（`node -p JSON.stringify(process.env)` 的输出不含 `XUANGENE_ADMIN_TOKEN`，含显式 base）。
- 本轮命令（对象写清）：`bun test` → **84 pass / 0 fail**；`tsc` service/panel → 0；`oxlint` 本扩展 → 0；`oxlint anti-slop` 本扩展 → 0 findings；`extensions:build` → Built 3。

### 9.12 假桩的证明边界，与一次失败的「真输入」尝试

**边界规则**（可当规则用）：

| 替换了什么 | 输出能不能当证据 |
|---|---|
| 假桩替换**被测对象**（`fake.ts` 换掉真 CLI） | 不能。验的是接收端，而接收端和它读同一份文档；一致不构成证据。 |
| 假环境替换**上游**（假 daemon / 假 HTTP 服务） | 能。被测者仍是真件，它的输出就是待验输入。 |

分界线不是「真不真」，是**被测者有没有被换掉**。

**本轮尝试用真 CLI 打假 daemon，失败**：

- 命令：起一个 127.0.0.1:28111 的临时 HTTP 服务（对任意路径回非 JSON），设 `XUANGENE_DAEMON_PORT=28111`，跑真 v1.1.6 `xuangene.exe daemon status --output json`。
- 分别在**真实 HOME** 和**沙箱 HOME**（无 daemon.pid）下各跑一次。
- 结果：临时服务收到 **0 个请求**；CLI 两次都返回真实运行中 daemon 的状态（pid 18504 / 127.0.0.1:19514）。
- 结论：该 build 的 `daemon status` **不使用 `XUANGENE_DAEMON_PORT`** 选目标，且发现 daemon 的路径不受 HOME 影响（疑似固定命名管道/端口）。要拿到 `daemon-probe-failed` 必须停掉或替换真实 daemon，违反纪律，没有做。

**夹具出处（写到「谁证明、用什么证明」）**：`probeDetail` 的测试夹具用的是 `daemon status` 的失败形状（`{ok:false, status, code, message, binary, autostart}`，顶层无 `detail`）。它的可信度由三条支撑：

1. **形状本身**：璇玑 2026-11-30 在代码与 spec 中确认（`kfDaemonStatusDoc` 的失败分支）。
2. **`message` 字段存在性，两路独立证据**：
   - **真二进制输出**（2026-11-30，本机 v1.1.6）：`XUANGENE_KF_RELEASE_API_BASE=http://127.0.0.1:1/api/kf/cli/releases` + `xuangene.exe update --check --output json` → exit 1，stdout 原文：
     ```
     {"code":"release-check-failed","message":"Get \"http://127.0.0.1:1/...\": dial tcp 127.0.0.1:1: connectex: ... refused it.","ok":false,"reason":"check-failed"}
     ```
     （stderr 另有一行 `Could not check for updates: ...`）
   - **Go 源码 tag**：`server/cmd/xuangene/kf_update_check.go:50-55` 失败分支是 map 字面量 `"message": err.Error()`；`kf_workbench_status.go:305-315` 的 daemon status 失败也是 `"message": err.Error()`；`server/internal/cli/kf_release_manifest.go:33-34` 的 struct tag 是 `json:"code,omitempty"` / `json:"message,omitempty"`。三处都用 `message`。
3. **`daemon status` 失败分支的真样本仍未取得**。原因：该 build 的 `daemon status` 不认 `XUANGENE_DAEMON_PORT`（只在 daemon task identity context 生效），发现 daemon 走 `healthPortForProfile`，与 HOME 无关；要取失败样本必须停用户 daemon，按纪律拒绝。

所以：**形状可信、`message` 有真机与源码双重证据，但这不是 `daemon status` 的真机抓包**。将来若取得，应替换夹具并更新本段。

### 9.13 三条边界补充

**1. spawn 白名单堵的是「继承」，不是「读取」——两条路径要分开写：**

- **继承**：service → CLI 子进程的 env 现在是显式白名单（`buildCliEnv`），用户环境里的其它 `XUANGENE_*` 不再进入子进程。已用真 spawn 读子进程 env 断言。
- **读取**：`service/release.ts:11` 仍是 `process.env.XUANGENE_KF_RELEASE_API_BASE || RELEASE_BASE`，即 **service 自己会读用户设的渠道**，然后显式传给 CLI。这条**没有**被白名单堵住，两条路径独立。
- 后果与取舍：能设本机环境变量的人已经能在本机执行代码，不构成提权；不为此加「生产禁用」（那会毁掉「在要发布的二进制上验渠道」这唯一手段）。对外靠 `channel` 字段可视化（等 CLI 发版），不靠禁用。

**2. 子进程的 base 默认 = `RELEASE_BASE`（行为变化，属可信计算基）：**

之前 `buildCliEnv` 只在用户设了 `XUANGENE_KF_RELEASE_API_BASE` 时才传给 CLI；默认不传时，CLI 用它**编译期烘进去的 base**，于是升级目标由 CLI 的构建决定。现在改为 `用户 env || RELEASE_BASE`，**默认也传**：渠道由我们的常量决定，单一信任根。

**影响面**：生产环境下，升级请求的目标从「CLI 编译期 base」变为 `packages/extensions/xuangene/service/release.ts` 的 `RELEASE_BASE`。这条要单独告诉发布同学。

**3. 升级可用的完整依赖链（四步缺一不可，第 1 步不在我们手上）：**

```
上传 v1.1.5/manifest.json → 静态分支生效 → 用 base 重拼 url → https url → 我方 scheme 闸放行
```

补充实测（2026-11-30，真 v1.1.6）：
- **不设 env** 时，`update --manifest` 返回 `channel: http://192.168.3.14:8080/...`（该 build 烘进的 base，本机实测；不是规格里说的 113.249），6 条 url 也是 192。
- **设 env=`https://xuangene.quukk.com/api/kf/cli/releases`** 时，`channel` 变成该 https 值，但拉到的是 **v1.1.5**，6 条 url 是 `http://113.249.120.24:8981/...`（文件里的**绝对地址**），**没有被 base 重写**。
- 结论：`manifest.json` 仍 404 时走 assets 回落，url 与 base 传什么无关；因此「默认传 `RELEASE_BASE`」这条补丁**要等 manifest 上传后才会体现为 https url**；现在断言 https 会红，红的原因是回落/资产绝对地址路径，不是补丁没生效。对应待启用测试在 `service/release.test.ts` 末尾（`test.skip`，注释写明启用条件）。
- 另：真实 v1.1.6 的 `update --manifest` 输出**已经带 `channel` 字段**（本次实测），与「C2 才有」的说法不符；按诊断字段处理，缺失才不显示。

---

## 勘误（2026-11-30，PR #88 合并后补）

本文 §9.1 与 §9.13 有三处关于渠道覆盖的结论需要更正。**它们不是编造，是验错了层**：验的是 `buildCliEnv`（service → CLI 子进程那一层），却用它证明了另一层（宿主 → service 进程能不能读到用户的 env）。

宿主 spawn 服务进程时只透传固定白名单（`packages/web/server/lib/guests/service.js` 的 `INHERITED_SERVICE_ENV_NAMES`），`XUANGENE_KF_RELEASE_API_BASE` 不在名单里。所以：

| 位置 | 原话 | 事实 |
|---|---|---|
| §9.1 结论（L159） | 「env 已透传到 CLI 子进程」 | 在**直接起服务**的场景成立；经宿主起服务时不成立——那个 env 到不了服务进程 |
| §9.13 读取（L300） | 「service 自己会读用户设的渠道，这条没有被白名单堵住」 | **假**。白名单堵的正是这一层，所以「读取」从来读不到 |
| §9.13 默认值（L305） | 「现在改为 `用户 env \|\| RELEASE_BASE`」 | PR #88 已删掉 `\|\|` 左侧，只剩 `RELEASE_BASE` |

**为什么单测抓不到**：测试里直接 `process.env.X = …`，等于测试自己扮演了那个透传的宿主——生产从来没做这件事，测试替它做了。

处置（PR #88）：删除 `process.env` 读取，`RELEASE_BASE` 是唯一渠道；`buildCliEnv` 的 base 改为显式参数；联调改为临时改常量。**代价是服务进程再也无法指向本地 fixture，安装链路只剩单测。**


**2. daemon 发现路径不读 HOME（实测事实）：**

沙箱 HOME（无 `daemon.pid`）下，真 v1.1.6 `daemon status --output json` 仍返回真实运行中的 daemon（pid 18504 / 127.0.0.1:19514）；`XUANGENE_DAEMON_PORT=28111` 指向的临时 HTTP 服务收到 **0 个请求**。结论：该 build 的 daemon 发现与 HOME、`XUANGENE_DAEMON_PORT` 均无关（疑似固定命名管道/端口）。这也是 §9.12 真输入配方失败的直接原因。






