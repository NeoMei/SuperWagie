# 璇玑人机协同 v1 · 实施任务书

日期：2026-12-01
设计来源：`docs/specs/2026-12-01-xuangene-collab-ui.md`
视觉参考：`.superpowers/brainstorm/592-1796127101/content/01…09*.html`（9 屏）
约束：零宿主结构改动；不新增依赖；不破坏现有面板功能

---

## 0. 开工前置（第 0 步，不写代码）

拿 `xuangene task list` 与 `task show <id>` 的**真实输出**对着 UI 文档 §8 的字段表核一遍。

核对重点：

```
issueNumber      字符串还是数字？
sizeBytes        bigint 序列化成 "18432" 还是 18432？
project          真实是 null 还是缺字段？
repos            url 形态（https / ssh / 带 .git）
attachments      contentType 是 MIME 还是枚举
```

核不上就先问清楚，不要按文档猜着写解析。这一步省不掉。

---

## 1. 数据层（扩展 service）

**改**：`packages/extensions/xuangene/service/cli.ts`、`service/main.ts`

- 四个子命令封装：`taskList({kind,since,limit})` / `taskShow(taskId,maxChars?)` / `taskClaim(taskId)` / `taskBind(taskId,{session,dir,promptDispatched,rebind})`
- 统一解析：**非 0 退出 = 服务器不可达**，返回 `{ kind: 'unreachable' }`；退出 0 但无 JSON = `{ kind: 'bad-output' }`
- 四态来自 `daemon.status`，不加派生状态
- 现有 `/status`、`/install`、`/update`、`/logs` 路由**不动**

**验收**：`service/*.test.ts` 覆盖 —— 四态各一例、非 0 退出、坏 JSON、`--limit` 不传时默认 200 透传。

---

## 2. 失败原因落盘

**改**：`service/main.ts` + 新增一个小的状态文件读写

- 路径：`OPENCHAMBER_DATA_DIR` 下的扩展私有文件（与现有 daemon 状态同目录）
- 形状：`{ [taskId]: { code, message, at } }`，按 taskId 覆盖写
- 只写不改结构；读不到文件当作空对象，不抛错，不建空文件

**不要**用 localStorage：guest iframe 的存储在面板重开/换宿主时会丢。

**验收**：单测 —— 写后读回、文件损坏时返回空、并发写不互相覆盖（后写合并）。

---

## 3. 面板三分区

**改**：`packages/extensions/xuangene/panel/main.ts`、`model.ts`、`i18n.ts`

- 在现有 `statusCard` 之后插入三分区；现有状态卡、更新行、开机自启行、日志按钮**全部保留原样**
- 新增 `normalizeTaskList`（宽容）：字段缺失一律落 `unknown`，禁止链式取值
- `taskId` 只当**不透明字符串**：不 split、不推断前缀、不当数字排序、不截取当短标识。它不等于任何队列行 id
- 分组：运行中/已完成按 `directory` 分组，组内按时间倒序；待办平铺
- 四种 claimed 标记与按钮严格按 UI 文档 §3.2 的表；`正在准备` **不给按钮**
- 行右侧 `最后回传 N 分钟前`（`lastAgentCommentAt`，为空不显示）
- 已完成分区右上角 `最近 30 天`，列表底部一行「更早的任务不在这里显示，在璇玑平台查」
- 后缀 `.superpowers/brainstorm/592-1796127101/content/07-panel-final.html` 的 320 那版是对齐基准

**别动**：`css` 常量里的既有选择器与 429 断点；只追加新类。

**验收**：竞态/边界单测 —— 缺字段、空桶、`daemon.status=offline` 时桶不清空、30 天外条目、目录含中文与空格。

---

## 4. 接手对话框

**新增**：`panel/handoff.ts`（视图与状态机）+ 在 `main.ts` 挂载

时序必须按这个顺序，错了就会踩 TTL：

```
点「接手」   → task show  （只读）
点「确定」   → task claim → 建会话 → 回读校验 → bind
```

- 摘要块：`project.title` 与 `nodeName` 缺一个就少一格；`context.truncated` 时给「展开全文」（再调一次 `task show --max-chars 0`）
- 附件列前 3 个（`name` + `sizeBytes` 格式化），更多写「还有 N 个」
- 目录建议：只在犇马已有项目里按仓库名 / remote 名匹配，命中不了只显示「上次用的」
- 模型折叠行；展开只列可用模型，首项「不指定」
- **提交前再校验一次模型是否仍可用**，不可用则提示重选并刷新，不发请求
- 确定后三步细进度；确定按钮禁用、对话框不可关

**验收**：状态机单测 —— show 失败仍可取消、模型失效被本地拦下、目录不存在时确定禁用、claim 失败回退文案。

---

## 5. 建会话（宿主侧）

**改**：`packages/ui/src/lib/guests/start-session.ts`、`packages/sdk/src/contract.ts`

- `StartSessionRequest` 加可选 `model` / `agent` / `variant`
- 宿主：`const fallback = captureDefaultSendSelection()` **先单独取一次**；`effective = requested ?? fallback`
- 建会话后**回读比对**，判定公式（照抄，别改写）：

```
失败 = requested 有 && fallback 有 && 回读 == fallback && 回读 != requested
其余一律放行（别名 / 第三值 / 没有默认），只记日志
```

- 日志必须记 `requested / fallback / 回读` 三值 + 结论（`passed|rolled-back|alias-or-third`）
- 建会话时写 `metadata.openchamber.xuangene.taskId`
- 失败即按「create 明确失败」处理：不发首轮，`bind --session ''`

**验收**：三例必须拆开 —— 回读==请求通过 / 回读==默认失败且文案带两值 / 回读是别名写法**必须通过**。`variant` 不参与比对。

---

## 6. 任务会话不进「进行中」

**改**：`packages/web/server/lib/session-work/state.js` 的 `openPatch` 首行

```
任务会话（metadata 里带 xuangene.taskId）→ return null
```

`suggestDonePatch` 依赖 `state === 'open'`，不用改。

**验收**：单测 —— 带 taskId 的会话发消息后 work 仍为空；普通会话行为完全不变（这是回归重点）。

---

## 7. 首轮与补发

- 首轮提示词三要素：任务身份 / 先 `xuangene issue get <issueId>` / **读不到就停下、原样报告错误、不要自行揣测任务内容**
- **模板里取内容用 `claim` 返回的 `issueId`，不是 `taskId`**。`taskId` 是工作流任务行 id，`issue get` 认的是 issue id；写错会让 agent 去读一个不存在的 id，只能落到兜底停下——兜底是保险，不该成为常态
- 协议正文不进首轮，只做入口
- 「重发首轮」必须等 `ready.session.id` 变成目标会话再发；成功后 `bind --prompt-dispatched=true`
- 重试队列：`--rebind` 成功后**清掉该任务的旧 bind 条目**

**验收**：桩测试 —— 目标会话未就绪时不发送；就绪后才发送；rebind 成功清队列。

---

## 8. 文案与视觉

- 中文按 9 屏定稿逐字使用；英文按同一语气重写，不逐字直译
- 只用 `--oc-*` 变量；不新增颜色
- 320 下逐项检查无横向溢出，目录中间截断保留盘符与末两段
- 提交前跑 `bun run check:changed`（type-check / lint / Knip / anti-slop）

---

## 9. 完成判据

```
1  面板四态横幅与四种 claimed 标记，在真机 JSON 下都出现过
2  接手全链路在真机上跑通一次（claim → 建会话 → bind → 首轮）
3  模型回读三例测试全绿
4  普通会话的「进行中」行为零变化（回归）
5  320 宽度下三分区、对话框、异常态均无横向溢出
6  bun run check:changed 通过
```

---

## 10. 不在本批

- 侧栏「璇玑」一级组（需新开宿主扩展点，v1.1 单独评估）
- 站内待办 / 通知（平台侧）
- 任务完成自动移出「进行中」（v1 用侧栏组方案 B 的前提，本批不涉及）

---

## 11. 修订（两轮评审后，与上文冲突处以本节为准）

### 11.1 顺序

```
6  openPatch 排除（单测构造 metadata，不依赖写入路径）
2  失败原因存储（deviceStorage，按 fail:<taskId> 分 key，不用单个 map）
5  建会话（4 处目录透传 + 首轮 selection + 回读覆盖首轮）
3  面板三分区
4  接手对话框
1  数据层（等 golden 样本）
7  首轮提示词
8  文案视觉 + check:changed
```

### 11.2 第 5 步的四处（不是「加一个字段」）

```
sdk/protocol.ts  wire schema 会把未知键 strip 掉  -> 放行 directory / metadata
sdk/contract.ts  clamp 会把未声明字段丢掉          -> 一并保留
ui/lib/guests/start-session.ts:324 只读 frame 的 args.directory，不读 request -> 改用 request.directory
host 建会话处把 directory 交给既有的 validateDirectoryPath 路径
```

### 11.3 回读必须覆盖首轮（否则假绿）

`start-session.ts:344` 的 `sendSelection = captureDefaultSendSelection()` 与建会话模型是两套值。
只比对建会话返回的模型会显示正确，而首轮已经切回默认。
**判定点放在首轮实际发送所用的 selection 上**，公式不变。

### 11.4 「重发首轮」不做

`PromptRequest = { text, send? }` 没有 `sessionId`，guest 无法向指定会话补发。
v1 只留「打开会话」+ 一行说明 `首轮未送达，打开会话后手动发起`。不放点了没反应的按钮。

### 11.5 「放回待办」保留

走 CLI `xuangene task bind <id> --session=`，service 有 `exec` 权限，与 guest 能力无关。
Windows 用 `--session=` 形式，不依赖独立空参数。

### 11.6 metadata 只收 `openchamber.xuangene.*`

其它键一律丢弃并记日志。允许写整个 `openchamber` 等于让 guest 改 `work.state`，
直接绕开 11.1 的第 6 步。

### 11.7 非 0 退出的三级台阶

```
1  本机 daemon 不可用（!status.ok 或 running.state 不在 running/starting）
   -> 「本机璇玑服务没在运行，先启动」+ 现有启动按钮
2  daemon 正常、输出含 unknown command（复用 service/main.ts:113-119 的判定）
   -> cli-too-old -> 现有升级入口
3  其余 -> 「连不上服务器，请检查网络」
```

第 1 级必须单独存在：否则状态卡写「已停止」、任务区写「检查网络」，一屏之内自相矛盾。

