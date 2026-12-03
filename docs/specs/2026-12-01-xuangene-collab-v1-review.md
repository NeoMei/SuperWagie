# 璇玑人机协同 v1 · 研发侧实施评审

日期：2026-12-01
评审对象：`docs/specs/2026-12-01-xuangene-collab-ui.md`、`docs/specs/2026-12-01-xuangene-collab-v1-brief.md`
状态：只读评审，未改代码。

---

## 0. 结论

方向没问题，但按现在这份任务书直接写，**「接手」这条主链路会卡在四个没有接口的位置**，其中三个是宿主 API 缺口，不是 CLI 缺口。

- 第 6 步现在就能做，且建议第一个做（一行 + 单测，防回归）。
- 第 1 步可以现在写（契约已冻结，用注入的 runner 测）。
- 第 2 步能写实现，但**路径不能按任务书定**：扩展 service 拿不到 `OPENCHAMBER_DATA_DIR`。
- 第 3 步视图可以先写，但要先改现有「整树重绘」的渲染策略，否则长列表每 30 秒跳回顶部。
- 第 4 步只有纯状态机可以先写；它要调的四个东西（模型列表 / 目录选择 / 指定目录建会话 / 向指定会话补发）今天都没有 guest API。
- 第 5 步不是「加三个字段」，实际要动目录、taskId、capabilities、首轮 selection 四处，建议先补一小段 spec。
- 第 7 步基本被契约挡住：没有释放命令、没有向指定会话发消息的能力、没有 bind 重试队列的存储。

关于「1、2、5、6 先做，3、4 等 CLI」：我建议把「等 CLI」换成「等接口决定」。3、4 真正卡住的不是 CLI 输出，是宿主没给的四个能力；CLI 输出只影响验收，不影响视图开发。

---

## 1. 可实施性

### 1.1 第 3 步：分区能插进去，但现有 render 会把长列表打回顶部

现状：

- `panel/main.ts:586` `render()` 第一行就是 `root.replaceChildren()`，整棵 DOM 每次重画。
- `.panel` 自身就是滚动容器：`main.ts:26` `height:100%;overflow:auto`。
- 刷新频率：空闲 30 秒、作业中 2 秒（`main.ts:197-202`）。

插进三分区后，每次 `render()` 都会新建一个 `.panel`，`scrollTop` 回到 0。任务列表短的时候看不出来，长起来就是「每 30 秒跳回顶部」。同理，任何展开态、焦点、hover 都会丢。

对话框如果挂在 `root` 里（`panel/main.ts:76-92` 的 `root`），同样会被重建。

这不是「加一个分区」的代码量能盖住的问题，建议先定渲染策略，二选一：

1. 分区内容只更新 `.slice`，容器不重建；或
2. `render()` 前后保存/恢复 `scrollTop`（最小改动），对话框挂在独立 overlay 节点，不进 `root`。

另外，`/tasks` 不要塞进现有 `refresh()`：`panel/main.ts:204-242` 是串行的一次刷新，`/status` 是本地 CLI，`/tasks` 是网络 CLI，混在一起会让状态卡被网络耗时拖住。单独一个轮询即可。

### 1.2 第 4 步：状态机可写，但它要调用的东西大多没有接口

| 对话框需要 | 今天的宿主能力 | 结论 |
|---|---|---|
| 摘要 / 附件 / 仓库 | 扩展 service → CLI | 可做 |
| 可用模型列表 | 无 guest API；`HostReadyContext`/`GuestSettings` 只有主题和字符串设置（`contract.ts:217-244`、`contract.ts:85`） | **缺** |
| 目录「选择…」 | 无目录选择器；`listDir` 需要 `files`/`filesystem` 授权（`manifest.ts:603-604`、`PluginPane.tsx:904`） | **缺** |
| 在指定目录建会话 | `StartSessionRequest` 没有 `directory`（`contract.ts:385-390`），只认 frame 目录或 `projectId` | **缺** |
| 向指定会话补发首轮 | `PromptRequest` 只有 `text/send`（`contract.ts:115-118`），`host.prompt` 作用于当前会话 | **缺** |
| 打开会话 | `openSession` 需要 `sessions` 授权（`PluginPane.tsx:710`） | 需要授权 |

状态机本身建议写成纯函数 + effects 注入（和 `swapInstalledBinary` 同一款测试写法），这样今天就能把「show 失败可取消 / 模型失效被拦 / 目录不存在禁用确定 / claim 失败回退」测掉，不被界面依赖拖住。

---

## 2. 漏洞（按「按它写完会出错」的严重度排）

### P0-1 扩展没有 `sessions` / `prompt` 授权，接手指令今天会 `NOT_GRANTED`

`packages/extensions/xuangene/package.json` 只声明了 panel 和 service，`contributes.capabilities` 是空的。

宿主侧：

- `PluginPane.tsx:805` `startSession` 要求 `sessions`，带 `text` 还要 `prompt`；
- `PluginPane.tsx:659` `listProjects`/`workspaceRead` 要求 `sessions`；
- `PluginPane.tsx:710` `openSession` 要求 `sessions`。

也就是说，第 5、7 步以及所有「打开会话」的按钮，在现有 manifest 下都会收到 `NOT_GRANTED`。任务书第 5 步只写了 `start-session.ts` 和 `contract.ts`，漏了这一整块。

这条是 manifest 声明，不是产品流程：内置扩展的 `granted` 恒等于 `requested`，且不允许被改成空（`builtins.test.js:69,80`，PUT capabilities 返回 400 `bundled`）。加 capabilities 不会弹同意框，也不会停用面板；**不加才是 `NOT_GRANTED`**。

> 2026-12-01 复核更正：本条原文误以为存在「用户不批」的同意流程，已撤回。其余证据成立。

### P0-2 首轮会用默认模型覆盖请求的模型

现有代码：

- `start-session.ts:344` `const sendSelection = captureDefaultSendSelection()`，这是当前的默认值；
- `start-session.ts:384-396` 用它建会话；
- `start-session.ts:445` 发首轮时**又把这个 fallback 传进去**：`sendGuestFirstMessage(sessionId, directory, text, sendSelection)`。

第 5 步把建会话改成 `effective = requested ?? fallback` 之后，首轮仍然用 `sendSelection`。结果是：会话创建在请求模型上，第一条消息用默认模型发出去 → **第一轮实际跑在默认模型**。

更麻烦的是任务书的回读公式：`回读 == fallback && 回读 != requested`。回读发生在 create 之后，此时 `session.model` 就是 requested，公式判为通过。**测试全绿，行为是错的。**

修法二选一（建议都做）：

1. `sendFirstMessage` 也用 `effective`；
2. 回读放到首轮之后，或者至少断言首轮用的就是 `effective`。

### P0-3 目标目录无法传入 start-session

- 请求形状：`contract.ts:385-390` 只有 `projectId`，没有目录；
- 宿主解析：`start-session.ts:324-326`，`projectId` → `project.path`，否则用 frame 的 `args.directory`。

任务的目标目录不一定是面板当前所在目录，也不一定是已注册项目。现在的任务书两边都没写，按它写会「把会话建在用户当前项目里」，用户以为建到了任务目录。

两条合法路线，需要拍板：

1. **只允许已注册项目**（推荐 v1）：`projectId` 已经够用，对话框的「选择…」改成项目选择器，不做任意目录。同时避开下面这个信任问题。
2. **加 `directory`**：等于让带 `sessions` 能力的 guest 在任意目录建会话。宿主目前无法区分「用户选的」和「guest 编的」，而会话一旦建在那个目录，agent 就会在那里读写。要加就必须同时限制成「已注册项目 / 已选过的目录」。

### P0-4 失败原因落盘路径拿不到

任务书第 2 步写「`OPENCHAMBER_DATA_DIR` 下的扩展私有文件，与现有 daemon 状态同目录」。两个前提都不成立：

- `packages/web/server/lib/guests/service.js:556-562` 的 `INHERITED_SERVICE_ENV_NAMES` 白名单里**没有** `OPENCHAMBER_DATA_DIR`，服务进程看不到它；
- 扩展 service 现在没有任何状态文件。`install.json` 在 `APPDATA` / `Library` / `~/.config/xuangene`，那是 CLI 的安装记录（`service/cli.ts:62-69`），不是服务的状态目录。

如果服务自己按 `~/.config/openchamber` 兜底：dev / 隔离环境（`OPENCHAMBER_DATA_DIR` 指向临时目录）会把状态写进用户真实数据目录，正是第一阶段我们特意避免的事。

建议：宿主显式给 guest 传一个私有数据目录（新增一个环境变量，小改动、正当），或者把 `OPENCHAMBER_DATA_DIR` 加进继承名单（更省事，但是放宽信任边界）。这条不先定，第 2 步的「损坏 / 并发」测试都没法写。

### P1-5 taskId 没有写入路径

第 5 步说「建会话时写 `metadata.openchamber.xuangene.taskId`」，但：

- 请求里没有 taskId（`contract.ts:385-390`）；
- `clampStartSessionRequest` 会重建对象，只保留 attach 字段 + `projectId/navigation/worktree`（`contract.ts:553-561`），新加的未知字段会被静默丢掉。

所以要么给 `StartSessionRequest` 加任务身份字段（taskId + issueId），要么另找一条写 metadata 的通道——现在没有。

### P1-6 「放回待办」没有对应命令

冻结契约 §8 只有 `task list / show / claim / bind`，**没有 unclaim / release**。

UI §3.2 的「未确认 → 放回待办」和 §5 的「重新接手」都依赖它。任务书里唯一沾边的是 `bind --session ''`，但那是第 5 步 create 失败分支的写法，契约从来没有定义过空 session 的语义。

必须向对端确认：`bind` 空 session 是否等于释放，还是新增 `task release`。否则这个按钮只能做成「等 TTL」，和设计不符。

### P1-7 「重发首轮」发不到指定会话

- `PromptRequest` 只有 `text/send`（`contract.ts:115-118`）；
- `host.prompt` 用的是 frame 当前会话（`PluginPane.tsx:826-834`）；
- 新会话在 `navigation: 'preserve'`（默认，`start-session.ts:342`）下**不会变成当前会话**；
- `ready.session` 只反映宿主当前会话（`PluginPane.tsx:250-263`），用户切走就丢。

所以 UI §5 的「必须等 `ready.session.id` 变成目标会话再发」在现有 API 下实现不了。两个选项：

1. 给 `PromptRequest` 加 `sessionId`（小而通用，推荐）；
2. `openSession` 切过去再发——会把用户从当前页面带走，与「对话框不可关」冲突。

### P1-8 bind 重试队列没有落盘形状

第 2 步的形状是 `{ [taskId]: { code, message, at } }`，只能存失败原因。

但「有会话，未确认 → 重试确认」需要跨服务重启记住 `taskId → sessionId / dir / promptDispatched`。服务重启（或宿主换 runtime）后，这部分全丢，未确认任务只能等 TTL。任务书第 7 步提到「清掉重试队列」，却没有任何一步定义**建**这个队列和它存在哪。

建议同一个文件两个 map：`failures` + `binds`，带 `version` 字段。是否清、何时清，也要写。

### P1-9 「非 0 退出 = 服务器不可达」会把旧 CLI 说成断网

第 1 步的统一解析是「非 0 = unreachable」。实际非 0 至少三种来源：

1. 旧 CLI 没有 `task` 子命令（unknown command）；
2. 本地 daemon 没跑；
3. 真断网 / 服务器 5xx。

面板会把第 1、2 种显示成「连不上服务器，任务暂时取不到 · 去检查网络」，用户按提示修不好。

我们已经有现成的判定可以复用：

- `service/status.ts:153-157` 的 `cli-too-old`；
- `service/main.ts:113-119` 的 `/unknown command/i` 探测。

建议第 1 步的返回至少分四类：`unreachable` / `cli-too-old` / `daemon-down` / `bad-output`。

### P2-10 第 0 步的核对清单还不够

除了任务书列的五个，建议一起核：

- 子命令是否支持 `--output json`（现有所有调用都带，契约片段里没写）；
- `--max-chars 0` 是「不限」还是「空」；
- 时间戳格式：ISO 字符串 / unix 秒 / 毫秒；
- 409 的 payload 是否带持有者 `nodeName`（UI §5 的「已由 构建机-01 接手」需要它）；
- `context.text` 是否可能为 `null` 或空串；
- `repos[].fullName` 缺失时 `url` 的形态（https / ssh / 带 `.git`）。

---

## 3. 边界（没进验收，但写完会遇到的）

**数据映射**

- `claimed[]` 与 `running[]` 谁进「运行中」？UI 的四种标记是本地流水线状态，不是服务端 `status`，需要一张明确的映射表。
- `claimed[].status = stale` 显示成什么？和「未确认」是同一种标记吗？「放回待办」对 stale 可用吗？
- `completed[]` 的 30 天由 `--since 30d` 过滤，按哪个时区？本地时区还是 UTC？

**流程**

- 本机已经持有该任务时再点「确定」：`claim` 会 409，但持有者是自己。文案不能写成「已由 本机 接手」。
- claim 成功、bind 之前超过 2 分钟 TTL，或被别台机器抢走：bind 409 之后，已经建好的会话怎么处理（留着 / 删掉 / 提示用户）？任务书没写。
- 服务重启：内存里的 job、未确认 bind、进行中的 claim 全丢；UI 需要能解释「我明明刚接手过」。
- 同一任务在多窗口同时操作（面板 + 另一个 runtime）。
- `task show` 在点「接手」和点「确定」之间任务消失。

**展示**

- 本地 daemon 没运行：UI 四态里没有这一态（`unbound/detached/offline/online` 都假设命令能连上）。
- `task list` 失败时，横幅的 `daemon.name/status` 没有来源：要么回退到 `/status` 的本地 daemon，要么横幅留空。需要定。
- 失败原因文件会无限增长；完成任务后是否清掉该条。
- 附件 0 个 / 1 个 / 3 个 / 4 个（「还有 N 个」的边界）。
- `context.text` 为空、`repos` 为空、`project` 为 null。
- 长任务名、长目录、中文、空格、320 宽。
- 面板打开时轮询刷新：不能丢对话框输入、不能丢分区滚动位置、不能丢当前选中的任务。
- 用户切到别的会话后，`ready.session` 不再指向目标会话（影响「重发首轮」的等待条件）。

**协议**

- `--limit` 只过滤 `completed`，pending 可能超过 200，面板需要能应付长列表。
- `lastAgentCommentAt` 为空、`claimedAt` 缺失、`staleSince` 与 `claimedAt` 同时存在。
- 未知 `status` 值：`normalizeTaskList` 必须落 `unknown`，不能抛。

---

## 4. 顺序建议

| 步 | 现在能做？ | 真正的依赖 | 建议 |
|---|---|---|---|
| 0 前置核字段 | 等 CLI | 对端落地 | 可以先写采集脚本和核对表（`tmp/`，不入库） |
| 1 数据层封装 | **可以** | 冻结契约 + 错误分类（P1-9） | 注入 runner，先测四态 / 非 0 / 坏 JSON / limit 透传；路由补一条 `GET /tasks`（任务书漏了） |
| 2 失败原因 | 实现可以，**路径不行** | P0-4 数据目录 | 先定目录，再写；形状建议一次带上 binds（P1-8） |
| 3 三分区 | **视图可以** | 渲染策略（1.1）+ 真 JSON 验收 | 先做纯渲染 + fixture；`normalizeTaskList` 等第 0 步再落 |
| 4 对话框 | **状态机可以** | 模型列表 / 目录 / 指定目录 / 补发（1.2、P0-3、P1-7） | 纯函数 + effects 注入先测；UI 四个能力等决定 |
| 5 建会话 | **不建议按现文写** | directory + taskIdentity + capabilities + 首轮 selection + clamp | 先补一小段 spec，再动手 |
| 6 不进「进行中」 | **现在就能** | 无 | 第一个提交：`openPatch` 首行 + 两条单测（带 taskId 仍为 null / 普通会话不变） |
| 7 首轮与补发 | **等契约** | P1-6 / P1-7 / P1-8 | v1 先不做「放回待办」和「重发首轮」也行，但要在 UI 上去掉对应按钮，别给假承诺 |

我的排序：**6 → 1 →（定目录后）2 → 5 补 spec → 3 视图 → 4 状态机；7 等契约**。

第 3、4 步不是「等 CLI 数据」才能动，视图和状态机今天就能写；要等的是字段确认（验收）和上面那几个宿主接口（功能）。

---

## 5. 需要拍板 / 转给对端的清单

**给架构师**

1. 目录：v1 只允许已注册项目？（推荐）还是要任意目录 + 新信任边界。
2. 模型列表：加一个 host API（`listModels`），还是 v1 先不做「更改」、只沿用默认？
3. 授权：在 manifest 加 `sessions` + `prompt`（内置自动授予，无同意流程；只需确认企业策略不拦）。
4. 状态文件放哪：宿主显式传私有目录，还是把 `OPENCHAMBER_DATA_DIR` 加进服务继承名单？
5. 第 5 步是否先扩成一小段 spec（目录 / taskId / capabilities / 首轮模型 / clamp）？

**转给对端 CLI**

6. `bind --session ''` 是否等于释放？否则「放回待办」没有命令。
7. 409 的 payload 是否带持有者 `nodeName`？
8. `--max-chars 0` 的语义；`--output json` 是否支持；时间戳格式。
9. `task list` 在本地 daemon 没跑时，退出码和输出是什么（需要和「断网」区分）。
10. `detached` 之外，还有没有「原运行时已删除」的可区分状态值（UI §2 最后一条空态需要）。

---

## 6. 我核过的 / 没核的

核过（代码）：

`packages/ui/src/lib/guests/start-session.ts`、`packages/sdk/src/contract.ts`、`packages/ui/src/components/layout/PluginPane.tsx`、`packages/ui/src/lib/guests/host-bridge.ts`、`packages/ui/src/lib/guests/capabilities.ts`、`packages/web/server/lib/guests/service.js`、`packages/web/server/lib/session-work/state.js`、`packages/extensions/xuangene/panel/main.ts`、`packages/extensions/xuangene/service/{main,cli,status}.ts`、`packages/extensions/xuangene/package.json`、`packages/extensions/registry.json`。

没核：真实 `task list` / `task show` 输出——本机当前没有安装 xuangene CLI（`LOCALAPPDATA\xuangene\bin\xuangene.exe` 不存在），只能在 CLI 落地后做第 0 步。第 1 步的错误分类（P1-9）也因此只能按现有 `daemon` 命令的行为推。
