# 返工任务不该被「接手」：第 2 轮 pending 行的动作修正

日期：2026-12-04　分支：`sw/xuangene-collab-optimization`　负责人：宋万

## 现象（真机，用户 2026-12-04 截图）

璇玑工作台里一个 `attempt = 2` 的返工任务，在后台 claim 之前先出现在「待办」里，带一个**接手**按钮；几秒后后台 claim 成功，行移到「运行中」变成「第 2 轮 · 已续跑」，按钮消失。

用户的判断（产品规则）：**第 2 轮返工不该出现接手按钮，它本来就该自己跑起来。**

## 根因

面板的待办行只看「桶」，不看「轮次」：

- `packages/extensions/xuangene/panel/main.ts:867` —— 待办行无条件给 `['take']`。
- `main.ts:707` —— `take` 映射到 `tasks.action.take` =「接手」。
- 同一件事在侧栏还有一份：`packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts:269` 的 `xuangeneTaskClaimable()` 只看 `groupId === 'pending'` 和目录，`XuangeneRows.tsx:142` 据此画悬停「接手」。
- 到货卡片早就按轮次区分了（`XuangeneArrivalCard.tsx:40`：`attempt > 1` 显示「查看」而不是「接手」），所以这是**面板与侧栏没跟上同一条规则**，不是新规则。

后台的归属规则在 `background/resume.ts:55 autoResumeCandidate()` + `runOnce()`：只有 `attempt > 1 && resumeSessionId && directory` **且目录可用**时才会 claim。也就是说「谁能接手」这件事，后台已经有唯一判据；面板现在没有镜像它。

## 为什么不能简单删掉接手

删掉以后有两种任务会变成死行（没有按钮、没有说明、永远 pending）：

1. `attempt > 1` 但 `resumeSessionId` 缺失（平台无上一条会话）——后台的候选条件要求它，永远不会 claim。
2. `attempt > 1` 且目录不可用——`resume.ts:137` 的注释明确写着「check first and leave it pending for a person to fix」，后台每 30 秒跳过它，人在面板上却没有任何动作可用。#97 就是这一类的第 1 轮版本。

所以规则不是「返工一律不给动作」，而是**镜像后台的归属判据**：后台能接的，人不用管；后台接不了的，人才能接，并且要说明为什么。

## 目标规则（唯一判据，三处共用）

对待办行 `task`：

| 条件 | 动作 | 说明行 |
|---|---|---|
| `attempt` 为空或 `<= 1` | `接手` | 无 |
| `attempt > 1` 且（无 `resumeSessionId`） | `接手` | 「上一轮没有留下可以继续的会话」 |
| `attempt > 1` 且目录**确定不可用** | `换目录重试` | 「上一轮的工作目录不可用」 |
| `attempt > 1` 且后台可接（有会话 + 目录可用 / 尚不确定） | **无动作** | 无 |

「确定不可用」必须严格镜像后台：`POST /fs/stat` 的 `kind === 'directory'` 才算可用；`file / other / missing / unknown` 都算不可用；**请求本身抛错算「不确定」，不给动作**（服务不通时整块面板都在报错，不要闪一个修复按钮）。

## 改动清单

### A. 面板：动作按轮次决定（`packages/extensions/xuangene/panel/`）

1. `main.ts` 待办分支（`:849-874`）不再写死 `['take']`，按上表决定。
2. 新增一个纯函数放在 `tasks.ts`（便于单测，不碰 DOM）：
   ```ts
   export type PendingWork = { actions: TaskAction[]; label: MessageKey | null; note: MessageKey | null };
   export const pendingWork = (task: TaskItem, directoryUsable: boolean | null): PendingWork
   ```
   `directoryUsable`：`true / false / null`（null = 没探测或探测失败）。
3. 目录探测：`loadTasks()`（`main.ts:304`）读完列表后，对**待办里** `attempt > 1 && resumeSessionId && directory` 的行各探一次 `directoryUsable()`（`main.ts:936` 已有，直接复用），结果存 `Map<taskId, boolean>`，完成后 `render()`。每次加载后把不在当前待办返工集合里的 key 删掉（防长会话累积）。探测只在这些行上发生——`attempt <= 1` 一行都不探。
4. `taskRow()`（`main.ts:729`）加一个可选的末位参数 `actionLabel?: MessageKey`（只有待办行会传），`take` 用它覆盖 `ACTION_LABEL`；`note` 参数照现有 `.w` 警告行传（`runningNote` 同一条通道）。
5. 动作 id **不新增**：`换目录重试` 仍然是 `take`（点开的是现有的 `openHandoff(taskId)`，目录留空、由用户选），只是标签换成 `tasks.action.retryDirectory`。

### B. 侧栏：返工不给「接手」（`packages/ui/`）

6. `xuangeneTaskClaimable()` 加 `attempt` 参数：`attempt > 1` 一律 `false`。调用点 `SessionProjectScroller.tsx:397` 传 `row.task.attempt`。
7. 行点击不变（点一下打开面板），到货卡片不变（已经是「查看」）。侧栏不探测目录：返工的修复动作只放在面板一处。

### C. 后台：临时 claim 失败不能永久放弃（`background/resume.ts`）

8. 现在 `claim.kind === 'failed'` 也会进 `dropped`，而 `dropped` 只在任务**离开** pending 时才清；一个一直 pending 的任务一次瞬时失败就再也不会被尝试（`resume.ts:91,134-136,151-153`）。这会让 A 的「后台可接 → 不给动作」变成永久死行。
   改成：只有 `gone`（404/409）进 `dropped`；`failed` 下一轮照常重试。`dropped` 的清理逻辑不变。

### D. 文案（`panel/i18n.ts`，中英各一条）

- `tasks.reworkNoSession`：`上一轮没有留下可以继续的会话` / `The previous round left no session to continue.`
- `tasks.reworkDirectoryGone`：`上一轮的工作目录不可用` / `The work directory from the previous round is unusable.`
- 动作标签复用现有的 `tasks.action.retryDirectory`（换目录重试 / Retry in another directory），不新造词。

## 测试（先红后绿）

面板（`panel/main.test.ts` + `panel/tasks.test.ts`）。测试脚手架需要能给出待办内容：现在 `/tasks` 写死 `pending: [pendingTask(null)]`（`main.test.ts:128`），加一个 `pending` 选项；`/fs/stat` 的 `directoryKind` 已经能 mock（`:139`）。

1. `attempt: 2` + `resumeSessionId` + `directoryKind: 'directory'` → 行里没有「接手」，仍显示「第 2 轮」和返工原因；`requests` 里有 `/fs/stat`。
2. `attempt: 2` + `resumeSessionId` + `directoryKind: 'missing'` → 「换目录重试」+ 警告行；点击打开现有的接手对话框。
3. `attempt: 2` 无 `resumeSessionId` → 「接手」+ 警告行。
4. `attempt: 1` / `attempt` 缺失 → 「接手」，且**不请求** `/fs/stat`。
5. `pendingWork()` 纯函数四种分支各一条（含 `directoryUsable === null` → 无动作）。

侧栏（`packages/ui/.../xuangene` 现有测试）：

6. `xuangeneTaskClaimable('pending', dir, eff, 2)` → `false`；`1` / `null` → `true`；非 pending 桶不受影响。

后台（`background/resume.test.ts`）：

7. `claim` 返回 `failed` 后下一次 `runOnce` 会再次 claim；返回 `gone` 后同一份列表不再 claim（现有用例保持）。

## 验证

- `bun test packages/extensions/xuangene`（现在 320 跑，新增后不许有 fail）
- `bun test packages/ui/src/components/session/sidebar`
- `bun test packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`
- `bun run type-check`
- 改动文件过 anti-slop / oxlint
- 真机：让平台打回一次，确认面板待办里只出现「第 2 轮 + 原因」、没有接手，几秒后变「已续跑」；再把 `task.directory` 改成一个不存在的路径造一次，确认出现「换目录重试 + 警告行」，点进去换目录能跑起来。**320px 宽度**下看一眼最长的那条警告行（`.w`）不溢出。

## 不做什么

- 不加「自动续跑」开关、不加新按钮、不调到货 toast/卡片。
- 不把返工 pending 行藏起来（它要能被看见，只是不给动作）。
- 不让侧栏去探测目录，也不给侧栏加修复动作。
- 不改 `runHandoff` / `retryInNewDirectory` 的行为，只换标签。
- 不跨快照记忆：探测结果按当前列表重算，不攒历史。
- 不碰 `changelog/`，不提交工作区里那 9 份过程文档。

## 风险

- 面板与后台各探一次目录：后台是权威（决定 claim），面板只决定显示。探测失败按「不确定」处理，宁可少给按钮也不闪。
- 后台 frame 本身挂掉时，返工 pending 没有任何动作（以前有接手兜底）。这是现有「自动续跑在常驻后台」设计的单点，不在本次修，但要知道。
- 目录恰好在这几秒里被恢复：面板可能先显示「换目录重试」，下一次轮询（≤30s）后变回无动作，任务随后自动跑起来。
