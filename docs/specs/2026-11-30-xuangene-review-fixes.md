# 璇玑工作台：PR #86 外部评审的 12 条修复任务

日期：2026-11-30
基线：`sw/cq @ d587aea72`（PR #86）
评审来源：`chatgpt-codex-connector[bot]`，行内评论 12 条（P1 × 7 / P2 × 5）
本文件用途：给实施方的任务清单。**只给判据与结构，不写实现代码。**

## 实施状态（2026-11-30）

- **11 条已修**：`d49a8ae90`（105 pass / 1 skip / 0 fail）。
- **`#4` 已获授权**，范围扩到 `packages/ui`，落点见 §4。
- **`#1` 有一处实现偏离规格**，裁决见 §2 #1 末尾。

---

## 0. 结论

12 条**全部成立**。我逐条读到了对应的代码行，没有一条是推测。

但 7 条 P1 里有 6 条属于同一类：**外部动作失败之后，状态没有回到一致**。

```
daemon 停了没起来        #2 #3
job 丢了却报「未知」      #8
日志不存在却当内容显示    #9
装完不核对装的是什么      #11
```

测试 85 个全绿，因为测试打的是「正常路径的解析」；这一类是「副作用失败后的收尾」，没有测试覆盖。**这比 12 条本身更值得记**（见 §5）。

---

## 1. 分批

| 批 | 条目 | 理由 |
|---|---|---|
| **A（阻塞合并）** | #1 #2 #3 #5 #8 #9 | 用户可见的错误 / 安全缺口，改动都在十几行内 |
| **B（同批带上）** | #7 #10 #11 #12 | 正确性与规范，成本低 |
| **C（单独排）** | #4 #6 | #4 触及 `packages/ui`（**2026-11-30 已获授权**，落点见 §4）；#6 要引入跨进程锁 |

---

## 2. A 批

### #1 没探过渠道就启用「一键安装」

- **位置**：`service/main.ts:117`
- **现象**：现在生产渠道 `v1.1.5/manifest.json` 是 404，但面板「一键安装」按钮**可点**，点下去作业必然失败。
- **根因**：`installAvailable: releaseBase() !== null` —— 判的是「常量有没有值」，不是「渠道能不能用」。
- **改法**：`/status` 里带一个**缓存的**渠道探针结果。
  - 探针 = 一次 `GET {base}/latest`（10s 超时，与 `RELEASE_TIMEOUT_MS` 一致）
  - 缓存同一次进程生命周期，失败后 5 分钟内不重试（避免每次 `/status` 都打网络）
  - `installAvailable = 探针成功`
  - `/status` 是 30s 轮询的热路径，**不允许同步阻塞**：首次返回 `installAvailable: false` + `probing: true`，探针完成后的下一轮变成 true
- **验收**：`manifest.json` 为 404 时，按钮 `disabled`，且页面出现可执行的说明（不是「请稍后重试」）。渠道恢复后**不需要重开面板**，30s 内按钮自愈。
- **实施偏离（2026-11-30 裁决：接受）**：实施方没有按上面写的「一次 `GET {base}/latest`」探，而是走 `staticManifest()`（`/latest` + `{tag}/manifest.json` 两读）。理由成立：今天的真渠道 `/latest` 返回 200、`manifest.json` 返回 404——只探 `/latest` 会让按钮保持可点，等于这条没修。**验收标准优先于实现写法**：按钮只有在「点下去能装」时才可点，所以探针必须覆盖安装真正要读的那两个地址。

### #2 daemon 重启失败，job 仍报成功

- **位置**：`service/main.ts:347-350`
- **现象**：升级完成后 `daemon start` 超时或非零退出，job 仍 `done`，面板弹「安装完成」，而 daemon 实际没起来。
- **根因**：`await runCli(target, ['daemon', 'start'], ...)` 的返回值被丢弃。
- **改法**：检查 `timedOut || code !== 0`，失败时抛新错误码 `daemon-restart-failed`。
  - **不回滚二进制**：二进制是好的，问题在 daemon；回滚会把一个能用的版本退回去。
  - 文案必须说明「已安装，但没能启动」，让用户知道下一步是手动 `daemon start`。
- **验收**：用一个必然失败的桩（例如让 `daemon start` 立即 `exit 1`）跑一次升级，job 状态必须是 `failed`，错误码必须是 `daemon-restart-failed`，且磁盘上的二进制是新版本。

### #3 回滚之后 daemon 没人拉起来

- **位置**：`service/main.ts:328-343`
- **现象**：`replaceBinary` 失败会恢复旧二进制并抛错，但此前为了替换已经 `daemon stop` 了，旧 daemon 不会自己回来。
- **根因**：`stop` 与 `replaceBinary` 之间没有「失败后恢复」的分支。
- **改法**：记录 `daemonStopped`，只在 `replaceBinary` 抛错时恢复：
  ```text
  stop 成功 → daemonStopped = true
  try  { replaceBinary(...) }
  catch { if (daemonStopped) 用旧二进制 start 一次（失败只记日志，不覆盖原错误） ; throw 原错误 }
  ```
  - **恢复动作的失败不能替换原错误**：用户要知道「升级为什么失败」，而不是「恢复也失败了」。
  - #2 的 `start` 失败**不走**这条恢复路径（二进制已经是新的）。
- **验收**：用一个让 `replaceBinary` 必然失败的桩（例如目标二进制被占用），升级失败后 `daemon status` 必须回到 running，且 job 的错误码是回滚原因而不是 `daemon-error`。

### #5 重定向可以走过 http（安全）

- **位置**：`service/install.ts:62`、`service/install.ts:72`、`service/main.ts:184`、`service/main.ts:187`
- **现象**：`fetch(..., { redirect: 'follow' })` 会先走完全部跳转，之后才 `assertSourceUrl(response.url)`。`https → http → https` 这条链能通过，因为终点是 https。
- **根因**：事后检查代替了逐跳检查。
- **改法**：`redirect: 'manual'`，自己跟：
  ```text
  loop（上限 5 跳）:
    target = assertSourceUrl(current)      // 每一跳都查
    3xx → Location 解析成绝对地址 → current = 它，继续
    非 3xx → 用这个 response
  超过 5 跳 → InstallError('download-failed', 'too many redirects')
  ```
  - **两处都要改**：`fetchJson`（元数据）和 `downloadToFile`（产物）。只改一处等于没改。
  - `assertSourceUrl` 的事后调用可以保留，作为兜底，但不能作为唯一检查。
- **验收**：起一个本地 fixture 服务，链路 `http(loopback) → http(公网 host) → https(公网 host)`，断言在**第二跳**就被拒（`insecure-source`），而不是走到终点才通过。

### #8 job 404 显示「璇玑状态未知」

- **位置**：`panel/main.ts:287-290`、`panel/model.ts:144`
- **现象**：服务重启后 job 丢了，`GET /job/<id>` 返回 404 + `{ok:false, code:'job-interrupted'}`；`serviceRequest` 对 4xx **不抛**，所以 `catch` 里的 `job-interrupted` 文案永远不会执行，用户看到 `errorCopy(null)` 的兜底「璇玑状态未知」。
- **根因**：`normalizeJob` 只读 `value.error.code`，不读顶层 `code`。
- **改法**（最小，一行级）：`normalizeJob` 在 `state === 'unknown'` 时回落到顶层 `code`：
  ```text
  errorCode: jsonText(error.code) ?? (state === 'unknown' ? jsonText(value.code) : null)
  ```
  - **不要**改成「`requestJson` 遇到 4xx 就抛」：它同时服务 `/status` 与 `/release/check`，抛错会改变那两条的语义。
- **验收**：先发起一次安装，杀掉服务进程再拉起，让面板轮询到 404；toast 必须是「安装失败：安装被中断，请重试」，不能出现「璇玑状态未知」。

### #9 日志不存在，把 JSON 当日志显示

- **位置**：`panel/main.ts:269-276`
- **现象**：`/logs` 404 时 `result.body` 是 `{"ok":false,"code":"log-unavailable"}`，被直接塞进 `<pre>`。
- **根因**：只看 body 有没有，不看 status。
- **改法**（一行级）：`logsText = result.status >= 400 ? null : (result.body ?? '')`。`logsChecked` 仍然置 true（否则每轮都重试）。
- **验收**：没有 `daemon.log` 时点「日志」，按钮保持禁用或给出「没有找到 daemon 日志」，页面上**不出现 JSON 字面量**。

---

## 3. B 批

### #7 autostart 能力缓存不随版本失效

- **位置**：`service/main.ts:100-110`（`autostartCapable`）、`service/main.ts:345`
- **现象**：用户手动把旧 CLI 升级到同一路径后，缓存的 `false` 永远返回，面板一直显示「当前 CLI 不支持开机自启」。
- **根因**：缓存 key 是二进制路径；手动升级不改路径。
- **改法**：key 改成 `路径 + 已观测版本`（`/status` 本来就拿到 `installedVersion`）。我们的安装路径里那句 `autostartCapable.delete(target)` 可以保留，作为额外保险。
- **验收**：同一路径下把 vi 的版本号从 A 改成 B（桩），下一次 `/status` 必须重新探测，而不是复用旧值。

### #10 daemon 动作 + 状态探测会超过 20 秒

- **位置**：`service/main.ts:32`（`DAEMON_TIMEOUT_MS = 15_000`）、`service/main.ts:122-140`、`service/status.ts:62`（`STATUS_TIMEOUT_MS = 3_000`）
- **现象**：`daemonAction` 15s 超时后再跑 `status()`，最坏 `3+3+3 = 9s`，合计 24s > SDK 的 `GUEST_REQUEST_TIMEOUT_MS = 20_000`。面板会报「本地服务不可用」，而命令可能随后成功。
- **根因**：endpoint 没有总预算。
- **改法**：两者取一。
  - **首选**：失败路径不再重新探测（返回已有 `status` 或 `null`），成功路径保留 `status()`。语义更好：超时本身就是「探不到」。
  - **次选**：把 `DAEMON_TIMEOUT_MS` 降到 9s（9 + 9 = 18 < 20）。一行常量，但会缩短慢机器上的容忍度。
- **验收**：用一个固定 sleep 6s 的 daemon 桩 + 一个必然超时的 `version` 桩，让 `POST /daemon/stop` 走满预算，断言整个请求在 20s 内返回且带明确错误码。

### #11 装完不核对装的是哪个版本

- **位置**：`service/main.ts:334-343`
- **现象**：`runVersion` 只判断「能不能跑出版本号」。若渠道的 `manifest.json` 里 `version` 与产物实际版本不一致（sha256 描述的就是那个产物，所以 sha256 校验抓不到），job 仍报成功，并且旧备份被删。
- **根因**：没有比较 `selection.version`。
- **改法**：
  - `ReplaceOptions` 增加 `expectVersion?: string`
  - `runVersion` 返回版本后与 `expectVersion`（去掉前导 `v`、小写）比较
  - 不一致 → 回滚 + 抛**新错误码** `version-mismatch`，文案写明「发布清单与实际产物版本不一致」
  - **不要复用 `binary-not-runnable`**：那条文案是「检测到璇玑 CLI，但它无法运行」，会把渠道的元数据错误说成用户机器的问题
- **验收**：构造 `manifest.json`（`version: 1.1.7`）与产物（实际 `1.1.5`）不一致的 fixture，升级必须失败、旧二进制必须还在、错误码是 `version-mismatch`。

### #12 `DOCUMENTATION.md` 没登记这个内置

- **位置**：`packages/extensions/DOCUMENTATION.md:22-45`（Current built-ins）
- **现象**：只列了 `workbench` 与 `creation`。
- **改法**：加一节，写四件：归属与信任边界、安装源（`RELEASE_BASE` 常量 + 本机 env 覆盖）、写盘与回滚不变量、以及「面板只读 CLI 的 JSON 输出」这条外部契约。
- **验收**：`DOCUMENTATION.md` 里能查到 `openchamber-builtin-xuangene`，且不需要去翻 `docs/reports/` 的日期文档才能知道它做什么。

---

## 4. C 批

### #4 面板只有中文，没读 `locale`

> **状态（2026-11-30）**：已获授权，范围扩到 `packages/ui`。落点见本节末尾。

- **位置**：`package.json:12`（manifest `name`）、`panel/main.ts` 全文
- **规范依据**：`packages/extensions/DOCUMENTATION.md:8`
  > Panel translations live with the package and use `HostReadyContext.locale` … **Cover the two supported host languages, English and Simplified Chinese.**
- **范本**：`packages/extensions/workbench/panel/i18n.ts`（`setWorkbenchLocale` / `t`）。
- **改法**：
  1. 新增 `panel/i18n.ts`，词典 `en` / `zh-CN`，所有硬编码文案改成 `t('key')`
  2. `applyHostReady` 里读 `context.locale` → `setLocale(locale)`；**重复的 ready 消息只更新文案，不重建 DOM**（否则会丢用户输入）。xuangene 面板没有表单控件，所以「不重建」的实际含义是：**语言没变就不重绘**，语言变了重绘一次。
  3. 文案里已有的错误码表（`knownCopy`）整体挪进词典，按 code 取 key
- **授权后的四处落点**：
  1. `packages/extensions/xuangene/panel/i18n.ts`（新建）
  2. `packages/extensions/xuangene/panel/main.ts`（中文全走 `t()`，onReady 读 locale）
  3. `packages/ui/src/lib/guests/built-in-copy.ts`（加 `openchamber-builtin-xuangene` 分支，与 workbench 同形）
  4. `packages/ui/src/lib/i18n/messages/creation.i18n.ts`（en 段 / zh 段各加 `builtins.xuangene.name`、`builtins.xuangene.page`）
- **zh 文案必须与现有完全一致**（客户已签视觉稿）；manifest 的 `panel.name` 保持「璇玑工作台」不动——那是清单字面值，宿主字典负责覆盖。
- **验收**：宿主切成英文后，侧栏标签与面板正文都是英文；切回中文即时生效。**430 断点两版行为不变、320 宽度无横向溢出**（英文比中文长，重点看「未安装」卡片的 hint 与按钮行）。

### #6 两个后端实例会互相破坏安装

> **状态（2026-11-30）**：已修（`d49a8ae90`）。

- **位置**：`service/main.ts:29`（`workDir`）、`service/main.ts:63`（`runningJob` 内存态）、`service/main.ts:466`（启动时 `fs.rm(workDir)`）
- **现象**：两个 OpenChamber 后端跑在同一 OS 用户下时，各自认为「没有作业在跑」，可以同时对同一个机器级 CLI 发起升级。启动时 `fs.rm(workDir, {recursive:true})` 还会**删掉另一个实例正在下载的文件**。
- **根因**：并发控制只在进程内（内存 `Map`），而作用是进程外的（同一个二进制）。
- **改法**：
  1. `workDir` 加进程标识（`tmp/openchamber-xuangene-<pid>`），启动时只删自己的
  2. `installTargetPath()` 旁放 `<target>.lock`，`fs.open(lock, 'wx')` 抢占；拿不到就返回 `busy`（**复用现有错误码**，不要新增）
  3. 锁文件带时间戳，超过 10 分钟视为 stale 并允许接管（否则崩溃一次就永久锁死）
- **验收**：同时起两个服务进程，各自 `POST /install`，必须只有一个返回 202、另一个返回 409 `busy`；且先启动的那个进程的下载文件不会被另一个启动时删掉。

---

## 5. 自查盲区（比 12 条本身更重要）

这 12 条里，**没有一条是「算错了」或「写错了」**，全是同一类：

> **一个动作成功了，后续动作失败了，而状态仍按「全成功」写。**

```
stop 成功 → replace 失败 → 状态还是「已停」        #3
replace 成功 → start 失败 → job 还是 done         #2
job 丢了 → 状态写成「未知」而不是「中断」          #8
404 有 body → 当成内容用                          #9
装完了 → 不问装的是哪个版本                        #11
```

**现有测试覆盖的是「输入 → 解析 → 输出」，缺的是「副作用链的中途失败」。**

下一批测试的写法建议：对每个写操作，先列出它的副作用序列（stop → replace → start → record），再逐点注入失败，断言「回滚后的世界」和「错误码」都对。**顺序注入比状态断言更能抓到这类问题**——因为这些 bug 只在第 N 步失败时才出现。

---

## 6. 新增错误码

| 码 | 何时 | 面板文案方向 |
|---|---|---|
| `daemon-restart-failed` | #2 新二进制已就位，但 daemon 没能启动 | 「已安装，但没能启动 daemon；可手动执行 daemon start」 |
| `version-mismatch` | #11 装完的版本 ≠ 清单声明的版本 | 「发布清单与实际产物版本不一致，已回滚」 |

两条都必须进 `panel/main.ts` 的 `errorCopy`，并在 `model.ts` 的 normalize 路径里不被吞掉。

**`busy` 不新增**（#6 复用），避免同一个意思两个码。

---

## 7. 不做的事

- **不因为 #1 把 `installAvailable` 改成常 false**：那会让渠道恢复后按钮也不自愈。
- **不因为 #5 只改 `downloadToFile`**：元数据那条（`fetchJson`）同样能被重定向带偏。
- **不因为 #11 把 `version-mismatch` 并进 `binary-not-runnable`**：两者指向的责任方不同（渠道 vs 用户机器）。
- **不为 #6 引入跨进程文件队列**：一把锁 + pid 隔离的临时目录足够，多余的机制没有第二个消费者。
