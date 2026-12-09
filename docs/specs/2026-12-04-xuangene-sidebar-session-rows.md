# 侧栏按会话列行：同一个 session 只出现一次

日期：2026-12-04　分支：`sw/xuangene-collab-optimization`（HEAD 9490d5a99）　负责人：宋万

## 现象（用户真机，2026-12-04 截图）

「璇玑 → 已结束」里同一个 #109 出现两次（4 分钟前 / 48 分钟前），「运行中」里还有一次。用户原话：

> 重复的内容复跑的时候，同一个 session 要从已结束挪到运行中。

平台数据（`xuangene task list --output json`，当天）：

```
session ses_dc125094…  completed#109/a1, completed#109/a2, completed#109/a3   ← 3 个 task 同一个会话
已结束共 42 行，其中 4 个 session 有 2~3 行：
  ses_dc125094…  #109 a1,a2,a3
  ses_dc47acb2…  #95  a1,a2
  ses_dc48aca2…  #93  a4,a5
  ses_dc490979…  #93  a1,a2,a3
```

每一轮返工都是**新 taskId + 同一个 session**，而侧栏按 task 列行，于是一个会话被列成三行；它正在跑的时候还会同时在「运行中」再出现一次。点开哪一行都是同一个会话 —— 行之间没有任何区别，只有时间不同。

## 规则（用户给的身份就是 session）

**侧栏的每一行代表一个会话，不代表一个 task。**

1. 会话正在跑（出现在「运行中」组里，含 claimed）→ 已结束里它的行全部不显示，会话只出现在运行中。
2. 会话不在跑 → 已结束里只保留**最新完成的那一轮**，更早的轮次不单独成行。
3. `sessionId` 为空的 task（从没被接手过）没有会话可合并，各自成行。
4. 不同 session 永远分开：同一个 issue 的新 run 会开新会话，那是另一段对话，必须留两行。
   实测：`#93` 就落在两个 session 里（a1–a3 / a4–a5），改完仍然是两行 —— 这不是没合并干净。

现在的 42 行，改完应该是 36 行（42 − 2 − 1 − 1 − 2），#109 从 3 行变 1 行，#93 仍是 2 行。

## 不能踩的坑：toast 需要原始列表

`taskFeed.ts` 的 `noticeResume()` 靠「已结束里 issueNumber 相同、attempt 少 1 的那一行」判断这次是**已续跑**还是**已换用新会话**（比较 sessionId）。这一行恰好就是规则 1 要藏掉的那一行。

所以：

- **解析出的 section 保持原样**（每个 task 一行），toast 仍从它推导；
- **发布给侧栏的 section 才过滤**。

顺序必须是：算 notice / arrivals → 过滤 → publish。

## 改动清单

### A. 纯函数（`packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts`）

```ts
export const xuangeneVisibleSection = (section: XgSidebarSection): XgSidebarSection
```

- `kind === 'message'` 原样返回。
- 收集「运行中」组的 sessionId 集合（claimed + running 已合并过）。
- 已结束：把所有目录里的 task 摊平，按 `newestFirst()`（现有函数，按 time）排序，从头遍历：
  - `sessionId === null` → 保留；
  - 会话在运行集合里 → 丢；
  - 这个会话已经保留过一行 → 丢；
  - 否则保留并记下会话。
- 用现有的 `byDirectory()` 重新分组，`count` 用新长度，`total` = pending + running + 新 completed。
- 不改 `parseXuangeneTasks()` 的返回值；它的注释要补一句「发布前由 `xuangeneVisibleSection` 按会话收行」。

### B. 发布点（`packages/ui/src/lib/guests/xuangene/taskFeed.ts`）

- `applyTasks()` 里现有的 raw 推导（pendingTasks / runningTasks / completedTasks → `noticeResume` → `newArrivals`）全部保持不动；
- `publish(section, pendingCount)` 改成 `publish(xuangeneVisibleSection(section), pendingCount)`。
- 其他消费者（`getXuangeneTasks()`）自动拿到过滤后的 section；`pendingTaskIdsNow()` 只读待办，不受影响。

### C. 不动的东西

- 面板（extension）没有已结束组，不改。
- 面板/侧栏的文案、i18n、CSS、动画都不动；不给行加「第 N 轮」标签。
- 待办行不参与合并（pending 行没有 sessionId，`resumeSessionId` 不在侧栏 schema 里）。
- 不按 issueNumber 合并（会把两段不同的对话并掉）。

## 测试（先红后绿）

`xuangeneSidebarModel.test.ts`（纯函数）：

1. 同一个 session 三个已完成 task → 已结束只有一行（最新的那条），count 1，total 相应减少。
2. 已完成行与运行中的 task 同 session → 已结束没有它，运行中保留。
3. 同一个 issue、两个不同 session 的已完成 task → 两行都留。
4. `sessionId: null` 的已完成 task → 各自成行。
5. message 段原样返回。

`taskFeed.test.ts`（发布层，**最重要的一条**）：

6. running(a2, ses_old) + completed(a1, ses_old)：发布出去的已结束组里**没有** a1，但 `takeXuangeneResumeNotices()` 仍然是 `{ attempt: 2, kind: 'resumed' }`。
7. 同一个 session 完成后：已结束里只剩最新一轮那一行。
8. 现有 23 条 feed 用例全部保持通过（尤其是 notice 那几条，它们现在跑在过滤后的 section 上，不能再依赖已结束里有旧行）。

## 验证

- `node scripts/run-isolated-tests.mjs packages/ui/src/lib/guests packages/ui/src/components/session/sidebar`（必须隔离跑，直接 `bun test` 会被模块单例污染）
- `bun test packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`
- `bun run type-check`
- 真机（不用等返工，现有数据就能验）：刷新 5180 → 已结束从 42 变 36；#109 只剩一行；#93 仍是两行（两个 session）；点开 #109 打开的是同一个会话。
- 真机（等下一次返工）：任务跑起来时，已结束里不再有它的行；跑完后回到已结束一行，toast 仍然说「第 N 轮已续跑」。

## 风险

- 已结束的行数变少，用户如果把它当「每轮一条台账」会觉得信息丢了；但那本来就是平台 issue 页的职责，侧栏是会话列表。
- 一个会话的多轮里，只有最新一轮的标题/时间可见；同一 issue 的新 run（新会话）仍然会是同名两行 —— 按用户「同一个 session」的定义这是对的，但视觉上还是两个一样的标题。
