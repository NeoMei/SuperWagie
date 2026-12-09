# 璇玑人机协同 · 犇马侧 UI 设计定稿

日期：2026-12-01
状态：设计已定稿，可实施。代码零改动。
对端：璇玑平台（架构师小王）· 契约见 `docs/` 对方设计文档 §3 / §6.2 / §8.1

---

## 0. 范围

只覆盖**犇马侧**界面。璇玑平台侧（节点配置面板、运行详情页、任务看板）不在本文档内。

涉及三个面：

| 面 | 宿主 | 说明 |
|---|---|---|
| 侧栏「璇玑」组 | `packages/ui` 原生 | 新增 |
| 璇玑工作台面板 | 扩展自带 iframe（`packages/extensions/xuangene/panel`） | 在既有面板上新增三分区 |
| 接手对话框 | 面板内 | 新增 |

---

## 1. 视觉规格：继承，不新增

全部沿用客户已签字那版工作台面板，**没有新颜色、新组件、新图标**。

- 基准字号 13px，行高 1.45；卡片圆角 9px；按钮高 27px（面板）/ 25px（对话框内）
- 只用 `--oc-*` 变量
- 面板 CSS 见 `packages/extensions/xuangene/panel/main.ts` 顶部 `css` 常量
- 响应式规则沿用既有 429 断点：说明行（`.meta` / `.path` / 行内 `.m`）整行隐藏，按钮 `flex:1` 吃满宽度

新增只有：三个分区标题、任务行、摘要块。

---

## 2. 侧栏「璇玑」组（方案 B：独占）

### 结构

```
璇玑 (N)
  ├ 待办 (n)
  │   └ 任务行（还没有会话，所以没有目录）
  ├ 运行中 (n)
  │   └ 目录 (m)          ← 目录是中间节点
  │        └ 任务行
  └ 已完成 (n)
      └ 目录 (m)
           └ 任务行
```

一级「璇玑」，二级三个分区，**三级是目录，四级是任务**。

**2026-12-02 改**：客户看过真机后按自己的手绘图选了「目录作中间节点」这个结构（原定「目录作行内右对齐标签」作废）。
理由是目录只出现一次、任务名能吃满行宽；代价是行数 = 任务数 + 目录数，只有一个任务的目录会多占一行（客户已知并接受）。

### 行内容

```
目录节点：目录名（过宽截断，保右端）  [该目录下任务数]
待办行：  任务名（截断保左）  [标记]  时间（12 分钟前）
运行中行：任务名（截断保左）  状态标记        ← 目录在上层，行内不重复
已完成行：任务名（截断保左）  时间
```

- 待办没有目录（任务还没有会话），所以不分组
- 有上次失败的行加 `失败` 红色标记
- 运行时升级等作业（job）状态不进侧栏，只在面板里

### 折叠

二级分区可折叠，三级目录节点**也可折叠**（目录多时这一点是选方案 2 的实际收益）。
折叠状态跟着侧栏自己的折叠存储走，不写进任务数据。

### 与「进行中」的关系（关键）

任务会话**不进**「进行中」。实现方式是一处判断，不需要侧栏再过滤：

```
建任务会话时        写 metadata.openchamber.xuangene.taskId
session-work/state.js 的 openPatch 首行
                    if (taskId) return null
```

`suggestDonePatch` 依赖 `state === 'open'`，自动变成空操作，不用改。

### 行内没有按钮（只导航）

| 行 | 点击后 |
|---|---|
| 待办 | 打开右侧面板（**不定位到那一条**，见下） |
| 运行中·有会话 | 直接打开那个会话 |
| 运行中·没会话 | 打开面板（那里有「放回待办」） |
| 已完成·有会话 | 直接打开那个会话 |
| 已完成·没会话 | 不可点（没有会话可开时不画成可点） |

**2026-12-02 收窄**：原定「打开面板并选中该任务」做不成——面板没有接收参数的通道
（`pageIntent` 只对创建扩展接线，`openContextPanelTab` 只收 `{ mode }`）。
v1 只做到「打开面板」；面板待办区本来就把最新的排在最前，找不到再补定位通道（v1.1）。

理由：动作只有一个入口，就不会出现「侧栏点了接手、面板还停在原地」。

### 空态

- 无任务：`暂时没有新任务`
- 未绑定运行时：`这台机器还没绑定运行时 · 去配置`
- 运行时连不上：`运行时连不上，任务暂时取不到 · 去检查`
- 服务器连不上（CLI 非 0 退出）：`连不上服务器，任务暂时取不到 · 去检查网络`
- 原运行时已被删除：`原运行时已不在了，去节点配置重新选择`（待对方给出可区分的状态值）

---

## 3. 面板三分区

### 3.0 顶部横幅

显示**机器**（daemon），不是进程（runtime）。一台机器可能挂多条 runtime，归属判据是 `daemon_id`。

```
构建机-02 · 已连接    daemon.name 有值时
本机 · 已连接         daemon.name 为 null 时
```

> `daemon.name` 是尽力而为（从 `device_info` 首段取，取不到为 null）。**不要退回 `runtimes[0].name`**——它形如 `Opencode (LAPTOP-4HLIPI4D)`，把 provider 名当成了机器名。面板永远只显示本机的运行时，「本机」不会有歧义。

状态取平台给的聚合值（任一 runtime online 即 online），**面板不做二次判断**。

offline 时**不清空列表**：横幅变黄，下面照常显示已知任务。清空就是「任务消失」。

### 3.1 待办

平铺，不分组。每项：

```
任务名                        12 分钟前
来自节点 构建机-02
[失败原因，若有]               ← 红色，常驻，不是 toast
[接手]
```

失败原因按 taskId 存在本地，下次进来仍可见。文案规则：**读完知道下一步点哪里**。

- `本机没有可用模型，去 设置 › 模型 选一个` ✔
- `No model is configured or available` ✘

### 3.2 运行中（按工作目录分组）

分组标题为目录路径（等宽小字）。四种状态：

| 标记 | 含义 | 按钮 |
|---|---|---|
| `正在准备…` | 已 claim，正在建会话 | 无 |
| `有会话，未确认` | 会话已建，bind 未回执 | 重试确认 / 打开会话 |
| `未确认` | 无 sessionId，bind 未回执 | 放回待办 |
| `未建出会话` | create 失败且没能放回 | 重新接手（带失败原因） |

「正在准备」不放按钮：那一刻确实没有可做的动作，给按钮等于给假承诺。

行右侧显示 `最后回传 12 分钟前`（取 `lastAgentCommentAt`，为空时不显示该段）。该字段**只算 agent / system 写的评论**，人写的评论不参与——否则人在 issue 里回一句就会把这个时间刷新，而这行文字唯一的用途是判断「它是不是卡住了」。

### 3.3 已完成（按工作目录分组）

分区标题右侧标 `最近 30 天`。列表底部一行：`更早的任务不在这里显示，在璇玑平台查`。

---

## 4. 接手对话框

### 4.1 结构

```
接手任务
┌────────────────────────────────────┐
│ 订单中心  issue #1234 · 构建机-02   │
│ 支付回调在网关超时后没有重试……      │  ← 3 行，超出折起
│ 展开全文（还有 1,600 字）           │
│ ────────────────────────────────── │
│ payment-callback.log        18 KB  │
│ timeout-trace.png          240 KB  │
└────────────────────────────────────┘
运行目录
[D:\work\order-center]        [选择…]
本项目已配置仓库 order-center，本机有同名目录
模型
[沿用当前默认 · Hy4 flash Free]  [更改]
                              [取消] [确定]
```

### 4.2 时序（重要）

claim 发生在**点「确定」那一刻**，不是点「接手」。否则 2 分钟 TTL 会在用户挑目录时跑掉。

因此内容必须来自只读命令：

```
点「接手」   → task show <taskId>   （只读，不占位，不改变状态）
点「确定」   → task claim           → 建会话 → bind
```

`show` 与 `claim` 返回同一份内容（对方已把内容固化在流程走到节点时）。

### 4.3 摘要块取数（契约已冻结）

```
task show <taskId> [--max-chars 2000]
  { ...Item, context:{text,truncated}, attachments:[{id,name,contentType,sizeBytes}],
    repos:[{url,fullName?}] }

Item = { taskId, issueId, issueNumber, issueTitle, nodeName,
         project:{id,title}|null, status, createdAt, promptDispatched,
         sessionId?, directory?, claimedAt?, staleSince?,
         lastAgentCommentAt?, completedAt? }

  createdAt        RFC3339 UTC，四个桶都有（任务行预建时刻）
  promptDispatched bool，永远存在，不是三态
                   pending 阶段恒为 false（还没有会话），不要据此在待办行提示「首轮未送达」
                   只在 claimed / running 且为 false 时才提示
  没有 runtimeId   任务归属 daemon；行上存 runtime 只会是历史失真值
```

字段用途：

```
issueTitle    任务名（侧栏每行、面板每项的主文案；来源是 issue.title，不是任务表）
issueNumber   显示成 #1284
project       可能为 null → 标签整个不出现，不写「未命名项目」
context.text  默认前 2000 字符；truncated 为 true 时显示「展开全文」
              展开 = 再调一次 task show --max-chars 0（只读，无副作用）
attachments   列前 3 个（name + sizeBytes 格式化），更多写「还有 N 个」
repos         只有 url（可选 fullName），无默认分支、无子目录
```

**内容同源**：issue 描述、`context.text`、agent 读到的，是同一串字符。上游不用 markdown 装饰，只用行首标签 + 空行分节。因此显示层不做任何转换，按纯文本渲染（保留换行）。上游输出若自带 markdown，原样保留，不渲染也不改写。

**仓库信息不在节点上**，来源是项目资源清单 `project_resource`（`resource_type='github_repo'`，`resource_ref.url`）。项目没配则为空数组。

- 有仓库 → 目录行下方给建议：`本项目已配置仓库 order-center，本机有同名目录`
- 无仓库 → 只显示 `上次用的是 D:\work\backend`
- 匹配方式：只按仓库名 / remote 名字符串匹配，命中不了就让用户自己选。**不做「智能推荐」分支**
- 统一规则：**缺一格就少一格，不补占位**

### 4.4 模型行（折叠）

默认一行显示当前默认值，点「更改」展开。展开后**只列可用模型**，首项为「不指定（用当前默认）」。

因为选不出不存在的模型，不需要「模型不存在」这类引擎级报错；唯一残口是打开与提交之间模型被下线，**提交前本地再校验一次**，失败提示重选并刷新下拉。

### 4.5 提交后

三步细进度（claim → 建会话 → 绑定），确定按钮禁用、对话框不可关。不用转圈遮罩。

### 4.6 非理想态

| 情况 | 表现 |
|---|---|
| 目录已不存在 | `这个目录不存在了，重新选一个`，确定禁用 |
| 本机没有可用模型 | 值变红 `本机没有可用模型`，旁挂「去设置」，确定禁用 |
| 模型刚被下线 | `这个模型刚刚不可用了，重新选一个（下拉已刷新）` |
| 上次接手失败 | 红色常驻在对话框顶部摘要块下方，与待办项上的同一份 |

---

## 5. 异常态全集

| 状态 | 位置 | 文案 | 动作 |
|---|---|---|---|
| 归属冲突（409） | 待办 | `已由 构建机-01 接手` | 无按钮。这不是异常，是别人在干 |
| 会话已删除 | 运行中 | `有人把这个会话删了，任务仍由本机持有` | 重新接手 / 打开面板 |
| 首轮未送达 | 运行中 | `会话还没拿到任务说明。打开会话后让它读 #1234 即可` | 打开会话 |
| 模型未能生效 | 待办（转失败原因） | `模型未能生效（请求 A，实际 B）` | 接手 |
| 运行时未绑定 / 离线 | 面板顶部 | 见 §2 空态 | 去节点配置 |
| 任务超过 30 天 | 已完成 | `更早的任务不在这里显示，在璇玑平台查` | 无 |

### 会话已删除的重接（依赖 `--rebind`）

```
幂等键 = (taskId, sessionId)
  同值                → 直接成功
  不同值 + claimed     → 正常固化
  不同值 + running     → 必须带 --rebind，否则 409
```

`--rebind` 成功之后，**我方必须清掉重试队列里该任务的旧 bind 条目**，否则队列拿旧 sessionId 一直撞 409，日志噪音会掩盖真正的 409。

### 重发首轮

必须等 `ready.session.id` 变成目标会话再发，**不做即点即发**。发成功后 `bind --prompt-dispatched=true`（单向 `false → true`，`true → false` 仅 `--rebind` 允许）。

---

## 6. 响应式

- 429 以下：说明行整行隐藏（复用既有规则），标记改短词，两个按钮并排不换行
- 320：任务行标题截断保左、目录让位；对话框摘要固定三行高、目录从中间截断保留盘符与末两段、值省略、按钮吃满
- 全部分区 320 下无横向溢出

---

## 7. 明确不做

| 项 | 理由 |
|---|---|
| 任务会话进侧栏「进行中」 | 改为「璇玑」组独占，一个任务只出现一次 |
| 侧栏行内按钮 | 动作只有一个入口 |
| 待办折叠 / 分区标题吸顶 | 积压说明有人在忽略它，藏起来反而看不见 |
| 面板显示模型 | 运行中随时可改，显示一个固定值等于刻舟求剑 |
| 任务完成自动移出「进行中」 | 选了 B 之后不适用 |
| 站内通知 / 任务到达提醒 | 犇马无常驻轮询，发不出这个通知 |
| 把任务目录注册成项目（addProject） | 不需要 |
| 平台侧「强制放回」 | 多一条放回路径 = 多一条新旧会话并跑的路 |

---

## 8. 实施前必须落实的外部依赖

### 冻结版契约

```
task list [--kind human-collab] [--since 30d] [--limit 200]
  { daemon:   { id, name, status },          // status: unbound | detached | offline | online
    runtimes: [{ id, name, status, provider }],
    pending: [Item], claimed: [Item], running: [Item], completed: [Item] }

  Item = { taskId, issueId, issueNumber, issueTitle, nodeName,
           project:{id,title}|null, status, createdAt, promptDispatched,
           sessionId?, directory?, claimedAt?, staleSince?,
           lastAgentCommentAt?, completedAt? }

  claimed[].status ∈ {claimed, stale}
  --since / --limit 只过滤 completed（AC-26：--since 1d 时 30 天前的 pending/stale 仍出现）
  --limit 默认 200

task show <taskId> [--max-chars 2000]
  { ...Item, context:{text,truncated}, attachments:[{id,name,contentType,sizeBytes}],
    repos:[{url,fullName?}] }

  // --max-chars 0 = 不截断（truncated:false）；负数 = 用法错误 exit 2（第二批才落地，别拿当前二进制验）
  // 客户端**不夹**请求值：截断只能由做截断的一方做，只有它知道 truncated 该是 true 还是 false
  // 展开后 truncated 仍为 true，说明没拿到全文，按钮要留着

task claim <taskId>
  { prompt, issueId, issueNumber, issueTitle, nodeName }

  // 幂等成功：status=claimed 且 session_id IS NULL 且 daemon_id=本机
  //   -> 返回与首次完全相同的内容（prompt 在节点到达时固化），并刷新 claimed_at（TTL 重新计时）
  // 409 只剩一种含义「本机持有，但当前状态不允许」：
  //   404（exit 6, not-found）= 任务不存在或不归这台机器 -> 刷新列表
  //   409（exit 3, conflict）  = 是本机的任务但状态不允许 -> 按 taskStatus 提示
  //   body: { error, code:'conflict', taskStatus, holder? }
  //   taskStatus: pending | claimed | running | completed | stopped（一定存在，按它选文案）
  //   holder 一定是本机自己（跨机的任务走 404），所以不要用它写「被别人接手」文案
  // 冲突的四种用户动作（按 taskStatus 分支，不要合并）：
  //   claimed / running  -> 等 / 换绑 / 别接
  //   completed          -> 已经做完了，别再接手
  //   stopped            -> **什么都不用做**：工作流已停止，接手也没意义
  //   pending / unknown  -> 状态刚变，刷新一下
  // 没有「stale 等 7 天」这回事：本机随时可以重新认领自己的 stale，立刻可用，界面不写倒计时
  // 同机并发两次 claim 会都成功 —— 防双击是面板的事，服务端不做互斥

task bind <taskId> --session <sid> --dir <path> --prompt-dispatched=<bool> [--rebind]
  -> { taskId, status, sessionId, directory, promptDispatched }

  // 释放: 唯一合法形状是 `task bind <taskId> --session=`（不带 --dir / --prompt-dispatched）
  //       带了那两个参数 -> exit 2 用法错误，不静默忽略
  //       释放会清 session_id / work_dir / claimed_at / rebound_*，prompt_dispatched 归 false
  //       status -> pending；未清 issue_id / input_data / created_at（任务内容是事实）
  //       仅 claimed / stale 可用；running 上必须走 --rebind
  // 换绑: --rebind，幂等键 (taskId, sessionId)，见 §5
```

退出码与错误形状（失败时 **stdout 必空**，stderr 只有一行 JSON，无 `Error: ` 前缀）：

```
0  成功                stdout = JSON
1  未分类（cobra 默认） **不得用于业务语义**
2  用法/参数错误
3  状态冲突            conflict 时带 holder
4  本机 daemon 未就绪   没有 daemon.id
5  服务端/网络/认证
6  not-found           任务不存在或不归本机（不带 taskStatus / holder）

stderr: {"error":"…","code":"usage|conflict|daemon-unavailable|server|internal|not-found","taskStatus"?:"pending|claimed|running|completed|stopped","holder"?:{daemonId,daemonName,sessionId?}}
```

`taskStatus` 只在 `conflict` 出现，且一定出现；`holder` 只在「另一个 daemon 占着」时出现。
文案按 `taskStatus` 选，**不要按「holder 在不在」选**——后者把语义藏在字段缺席里。
判成功看「stdout 有没有 JSON」，不要看「JSON 里有没有 error」——后者会写出「空对象当成功」的分支。

四态语义：

```
unbound    本地没有 runtime_id                      exit 0，四桶空
detached   本地有 runtime_id，服务端查不到那一行      exit 0，四桶空
offline    绑了但心跳不通                           exit 0，桶里可能有数据（不清空）
online     任务能到                                 exit 0
（服务器连不上                                          exit != 0，无 JSON）
```

调用失败的三级台阶（判据用 code + stderr 是否 JSON，**不用版本号**）：

```
CLI 太旧        非 0 且 stderr 不是 JSON（cobra unknown command） -> 升级入口（/install | /update）
daemon 未就绪   exit 4 / code=daemon-unavailable                -> 「先启动 daemon」（/daemon/start）
其余            exit 2 / 3 / 5，按 code 分支
```

`exit 1` 不得用来表达业务语义：它是 cobra 的默认出口，一旦占用，「stderr 不是 JSON」这个判据就被污染。

归属判据是 `daemon_id`：**同一台机器上任何一条 runtime 认证都能接手这台机器的任务**。`Item` 里**没有** `runtimeId`（任务归属 daemon，行上存 runtime 只会是历史失真值）；要显示「哪台机器」用顶层 `daemon.name`。

---

## 9.5 v1 范围与分批

### 查证结果：侧栏没有扩展点

`packages/ui/src/components/session/sidebar/` 的会话列表只由 sessions + projects 渲染，**没有给扩展注入分组的钩子**。扩展在侧栏能拿到的只有 header 里的工具按钮（`SidebarHeader.tsx` 的 `availableGuestPages` → `setOpenGuestPage`），而璇玑工作台已经占了一个。

- 「璇玑 ▸ 待办 / 运行中 / 已完成」这个一级组**要新开宿主扩展点**（改 `packages/ui`，动主界面结构）
- 现有能力是「点侧栏顶部按钮 → 打开右侧面板」，今天就能用

### 分批

**v1（本批，零宿主改动）**

```
面板三分区（待办 / 运行中按目录分组 / 已完成按目录分组 + 最近 30 天）
接手对话框（任务摘要 + 目录建议 + 模型可选 + 失败原因回显）
异常态全集（四标记 / 归属冲突 / 会话已删除 / 首轮未送达 / 四态横幅）
入口：侧栏顶部现有的工作台按钮
```

覆盖客户的三个诉求：看见任务、看见任务内容、知道建到哪个目录。

**v1.1（原定待评估）→ 2026-12-02 客户确认提前做**：侧栏「璇玑」组。

```
决定依据：客户在真机上验收 v1 后指出「任务只在工作台面板里出现，侧栏一处都看不到」，
         并按手绘图要了三级结构（分区 → 目录 → 任务）。见 §2 的 2026-12-02 改。
代价：动 packages/ui 的侧栏结构；侧栏没有扩展注入点（§2 查证），只能由宿主自己渲染。
       数据走璇玑 guest service 的 GET /tasks，不新开契约。
```

### v1 实施边界

| 事项 | 定法 |
|---|---|
| 任务会话不进「进行中」 | `session-work/state.js` 的 `openPatch` 首行 `if (taskId) return null`；`metadata.openchamber.xuangene.taskId` 由我方建会话时写入，也只由我方读 |
| 失败原因落盘 | guest `deviceStorage`，key `fail:<taskId>`，clear + tombstone；两个 clear 点（接手成功、回到待办） |
| 目录 | `host.listProjects()` 下拉 + 手填路径；不做存在性校验，由引擎 create 失败兜底并给可读文案 |
| 模型 | v1 **不做控件**：只显示「沿用当前默认模型」；宿主无模型目录 API |
| 首轮提示词 | 三要素：任务身份 / `xuangene issue get <issueId>`（**issueId 取自 claim 返回，不是 taskId**）/ 读不到就停下原样报告 |
| 重发首轮 | **v1 不做**：`PromptRequest` 不带 sessionId，重发只会在新会话里另起一轮 |
| 文案 | 中英双语；9 屏视觉稿是中文定稿，英文按同一语气重写，不逐字直译 |

### 联调第一步

拿 `task list` / `task show` 的**真实输出**对着上面的字段表核一遍，再动手写解析。按文档猜字段是这类联调最常见的返工来源。


### 其余依赖

| 依赖 | 状态 |
|---|---|
| `task show` 与 `claim` 内容同源（内容在流程走到节点时固化） | 对方已加验收锁 |
| stale 进 `claimed[]`、TTL 到期**不许从列表消失** | 对方已写死验收 |
| stale 不被别台机器认领；持 sessionId 的机器 bind 一律接受；7 天后回 pending | 对方已改 |
| `promptDispatched` 单向前进 | 对方已加 AC-18 |
| 侧栏扩展点（宿主渲染「璇玑」组） | **已查**：无注入位（`SessionProjectCollection` 只按 sessions + projects 组装分区）。改为宿主直接渲染一个分区，数据走 guest service |

---

## 9. 已知风险

0. **两个待对方答复的分叉**（影响界面，不影响布局）：
   - ~~`unbound` 时 `task list` 是正常返回空桶，还是与非连通用同一种失败？~~ **已答**：exit 0，四桶空，`daemon.status` 区分 unbound / detached / offline。
   - 一台 runtime 是否可能同时挂多个工作区的任务？若会，`Item` 需带 `workspaceName`（`issue.number` 只按工作区唯一）。
1. **stale 盲区**：`task list` 按本机 runtime 过滤，认领它的机器离线时，这条任务在所有犇马面板上消失。对方已撤销「7 天等待」，本机随时可重认领自己的 stale；但离线期间仍然在面板上看不见。
2. **仓库覆盖率未知**：`run.project_id` 可空，且项目未必配置 GitHub 集成。若多数任务两者都缺，摘要块只剩节点名和正文，「知道该建到哪个目录」这个诉求只兑现一半。
3. **侧栏分区是唯一动主界面结构的改动**（2026-12-02 决定做）。风险集中在三处：分区顺序与虚拟化的行计数、折叠状态与现有折叠存储的冲突、服务不可达时不能占着位置显示空盒（要有空态/隐藏规则）。
4. **`openchamber.xuangene.taskId`** 是跨扩展共享字段，谁写、什么形状需与对方约定，避免两边各写各的。
5. **重接会丢上下文**：新会话从空历史开始。可接受（原历史在平台侧仍在），但用户需要被告知一次。

---

## 10. 契约对照（golden）规则

今天两边靠消息改了十几次口径，全部没有自动化对照。下面是把「口头一致」变成「可重跑一致」的规则。

**样本的真实性**
- 每份 golden 都由对方测试**真跑**产生，不得手写示意值（反例：`conflict-holder` 里编出来的 `OFFLINE-BOX` / `ses_golden_old`）。
- 改字段必须同一批改 golden + 设计文档，一次提交。
- **发现假样本的责任在读者，不在作者**——作者看自己的样本永远自洽。
  我方读到值与形状不自洽时，先当样本 bug 报，**不要当契约适配**。

**对照方式**（只在样本为真时才有意义）
- 拷贝进 `packages/extensions/xuangene/testdata/golden/`，同目录 `SOURCE.md` 记来源路径 + 拷贝日期 + 每个文件的 sha256；
  对方重生成后 sha 变化应当在 diff 里看得见。
- 归一化输出对 golden 做 snapshot 对照：golden 变了就红。
- 跨边对照**不会**发现样本本身是假的，只会把假的固化成共识——所以上面那条「读者负责发现假样本」不能省。

**断言写什么**
- 断言主键与不变量，不断言展示值：`holder.daemonId === 本条 fixture 的 daemon_id`，
  **不要**断言 `daemonName`（环境相关、可能为 null、来源是 device_info 首段）。
- `daemon.name` 不作为任何判据：它 null 有两种原因（device_info 为空 / 压根没有 runtime）。
- `pending` 的 `promptDispatched` 恒为 `false`，是正常值，不写成异常断言。
