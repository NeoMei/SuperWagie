# 平台停止 run 后，会话必须真的停

日期：2026-12-04　分支：`sw/xuangene-collab-optimization`　负责人：宋万

## 现象与证据

客户在璇玑点「结束工作流」，犇马这边任务行变成「已结束」，但会话还在跑。

实测（run `18d6f4e3` / task `62769eb9-2501-4a51-9805-0d1eb905cc4b` / session `ses_dc04c17b0ffeV7Yi3jpJ7a4md2`）：

```
06:18:04  会话起跑
06:18:49  平台写 stopped（task 详情 completedAt）
06:20:42  会话 idle，outcome=succeeded        ← 自己跑完，不是被打断
中间又跑了 22 步、1 分 53 秒
```

平台侧已核实（架构师小王，代码行号他给过）：

- 平台在停止时**不向犇马推任何东西**：`pkg/protocol/events.go` 的完整推送清单里没有「任务取消 / run 停止」。
- 璇玑 CLI 守护进程的 WS 只服务 `agent_task_queue`；守护进程日志里连这条人机协同 task id 都没有，本地 `127.0.0.1:19514` 只有 `/health`。
- 所以「已结束」只能来自我们自己 `GET /tasks`。

客户看到的「点了停止立刻变已结束」是我们自己的刷新：面板在 `visibilitychange` 回前台时立刻拉一次列表。窗口不动的话，最多要等一个轮询周期。

## 目标

平台把任务判成 `stopped` / `failed` 之后，**最多 5 秒**内打断它那条会话的当前轮次。

不给平台写任何东西、不发完成评论、不误伤新的一轮。

## 判定规则（核心，先写测试）

对每条 `status ∈ {stopped, failed}` 且 `sessionId` 非空的 task **T**：

```
找同 session、createdAt > T.createdAt 的最新一条 N（按时间比，不按 attempt —— attempt 只在同 run 内递增，
                                                     新开 run 会回到 1，按 attempt 比会把新轮误判成旧轮）

N 不存在                          → 打断 T.session
N.status ∈ {claimed, running}     → 跳过（新一轮已经在用了）
N.status == completed             → 跳过（同 session 一次只跑一轮；N 跑完说明 T 早让出会话，
                                          此刻会话里的活动是 N 的收尾，打断就是砍新轮产出）
N.status ∈ {pending, stopped, failed} → 打断（pending 说明还没人接手，会话里跑的必然是悬空的旧轮）
N.status 读不出 / 认不出          → 跳过
```

再叠三条：

```
同一次判定里，一个 session 只产出 1 个目标：取 createdAt 最新的那条终态任务
打断前要求「这条会话此刻的活动状态是 active」；idle / unknown 都不动（unknown 下一轮再看）
一个 session 只有它自己一条任务时不需要比时间；有多条而任一侧 createdAt 解析不出来 → 跳过
  （跳过只是这次停止不生效，误杀是砍掉正在干活的会话，两者不对称）
```

**记账键是 taskId，不是 sessionId。** 同一个会话的多轮是多个 taskId：

```
第 1 轮  S 运行中 → 停止 → 打断 S，记下 T1
客户重新发起（新 taskId T2，复用同一个 S）→ 又跑起来
第 2 轮  客户再点停 → 目标是 T2（createdAt 更新）→ 必须再打断一次
```

如果按 sessionId 记账，第 2 轮会被当成「这个会话已经打断过」跳过 —— 同一个 bug 原样复发。

`completed` 跳过那条平台的依据：续跑用的 session 只从 `KfLoadPriorTaskInfo` 取，那条 SQL 限定了
`p.node_id = t.node_id`，不同节点不会共享 session；同 session 一次只跑一轮。所以 N completed ⇒ T 早已结束。

## 轮询节奏

```
存在「带 sessionId 且 status 非终态」的任务 → 5s
否则                                      → 30s
隐藏窗口                                  → 60s，但上面那条成立时仍是 5s
```

只认**带 sessionId 的 claimed**：claim 之后会话可能已经起来在跑，但任务还在 claimed 桶里；
没有 sessionId 的 claim 说明会话根本没起，5s 只是空转。

一条任务被判 stopped 之后就退出快轮询（它是终态）。所以打断失败时下一轮重试在 30s 后，不是 5s ——
接受：打断失败是罕见路径，多等 25 秒不改变结论；为它保持 5s 会让平台已停的任务一直空拉。

依据：单次 `xuangene task list` 实测 54ms；5s = 0.2 QPS，平台该路由无限流。不做 2s。

## 改动清单

### A. `packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts`

1. `XgSidebarTask` 加 `createdAt: string | null`（`taskSchema` 已经在读 `row.createdAt`，`toTask` 里带上即可）。
2. 新增纯函数：

```ts
export type XgStopTarget = { taskId: string; sessionId: string; directory: string | null };

/** 平台已判终态、会话却可能还在跑的任务，一条会话最多一个。 */
export const xuangeneStopTargets = (section: XgSidebarSection): XgStopTarget[];
```

- `kind === 'message'` → `[]`。
- 三个组摊平后按 `createdAt` 选出每条 session 最新的终态任务。
- 按上面的表判断有没有更新的 N。
- 返回 `{ taskId, sessionId, directory }`，不做 IO、不看会话活动。

### B. `packages/ui/src/lib/guests/xuangene/taskFeed.ts`

- `FeedDeps` 加两项（保持可注入、可测）：

```ts
abortSession: (sessionId: string, directory: string | null) => Promise<boolean>;
sessionActivity: (sessionId: string) => 'unknown' | 'idle' | 'active';
```

默认实现：`opencodeClient.abortSession(sessionId, directory ?? undefined)`（**必须带这个会话自己的目录**，
不是当前 UI 的目录）和 `getSessionLiveActivity`（`@/sync/session-actions`）。

- `applyTasks` 里在「body 没变就 return」**之前**调用停止检查：body 不变也要给失败的重试机会。
- 模块级 `stoppedTaskIds: Set<string>`：

```
sessionActivity !== 'active' → 不动
already stoppedTaskIds      → 跳过
abortSession 抛错           → 不记账，下一轮重试
abortSession 返回 false     → 记账（已经没在跑，不用再问）
abortSession 返回 true      → 记账
```

- `clearFeedState()` 里清空这个集合（换 runtime 时不能拿旧机器的任务去打断新机器）。
- 顺序固定：**先 publish，再 await 停止检查**。列表刷新不能被一个打断请求拖住。
- 停止检查是 async，`applyTasks` 跟着变 async；tick 里 `await` 它。每个 `await` 之后检查
  `active` / `generation`，换了 runtime 就丢弃这次记账。
- 快轮询的判据：存在「带 sessionId 且 status 不在 `{stopped, failed, completed}`」的任务 → 5s。

### C. 不动的

- 不改 `xuangeneVisibleSection`（停止任务已经在 completed 里，合并规则不用动）。
- 不改面板、不做平台写入、不发评论、不清理 agent 自己 detach 的后台 shell。
- 不加依赖、不新增轮询器（复用同一个 tick）。

## 测试（先红后绿）

`xuangeneSidebarModel.test.ts`：

1. stopped 任务、同会话没有更新的 → 返回一条。
2. 同会话更新的在 `claimed` / `running` / `completed` → 不返回。
3. 同会话更新的还是 `pending` → 返回。
4. 同会话三条终态（createdAt 不同）→ 只返回最新那条。
5. 新开 run 的场景：旧 stopped `createdAt` 早、新 running 的 `createdAt` 晚但 attempt=1 → **不返回**（这条钉住不用 attempt）。
6. 没有 sessionId 的 stopped 任务 → 不返回；`kind === 'message'` → `[]`。
7. 同会话两条任务、任一侧 `createdAt` 解析不出来 → 不返回（无法排先后就不动手）。

`taskFeed.test.ts`：

8. stopped + 会话 active → `abortSession` 被调用一次，参数是这条任务的 sessionId 和它自己的 directory。
9. 同一个列表连续两轮读到同一条 → 只调用一次（记账键是 taskId）。
10. **同一个 session 的第 2 轮**：先有一条 stopped 的 T1 被成功打断；随后 T2（新 taskId、同 session）也变成 stopped
    → 必须**再打断一次**。这条钉住「不能按 sessionId 记账」，否则第 2 轮的停止会被静默跳过。
11. `sessionActivity` 返回 idle / unknown → 不调用。
12. `abortSession` 抛错 → 下一轮再调用一次（不记账）；返回 `false` → 记账，不再调用。
13. 换 runtime（`clearFeedState`）后，之前记过的 taskId 不影响新机器。
14. 调度节奏：running 组非空 → 5s；`claimed` 且带 sessionId → 5s；`claimed` 不带 sessionId → 30s；
    全是终态 → 30s（沿用现有 schedule spy）。

## 验证

- `node scripts/run-isolated-tests.mjs packages/ui/src/lib/guests packages/ui/src/components/session/sidebar`
- `bun test packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`
- `bun run type-check`，改动文件 oxlint / anti-slop 0
- 真机：造一个运行中的任务 → 平台停止 → 记录停止时刻、interrupt 落地时刻、被打断那一步的 message id、
  会话 idle 的间隔、之后有没有新消息、有没有发完成评论（这四项要给架构师小王写进验收）
- 取证时把「interrupt 返回成功」和「会话真的 idle」当两件事分别记：以会话 idle / 不再有新消息为准

## 已知风险

- 「读列表时 N 还是 pending，打断落地前 N 已被我们自己的自动续跑 claim」这个几十毫秒窗口会让新轮被误打断，
  任务停在 claimed，靠平台 15 分钟 TTL 回收。真被打中再改判据（用「当前这一轮属于谁」判断），不要提前加。
- 5 秒轮询只在有任务在跑时开启，代价是每分钟 12 次列表请求。
- 停止的那一刻如果 agent 正在写文件 / 传附件，可能留下半个产出；平台已判终态，本来也不收。
