# 璇玑任务到达提醒 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 团队在璇玑平台派来新任务时，犇马在前台弹一张不抢焦点的卡片、在后台发系统通知，并在侧栏留下待办角标。

**Architecture:** 先把 `/tasks` 的读取收成一个模块级 feed（全应用一份轮询），侧栏分组与到达提醒都从它读；到达判定、待办计数都是纯函数；卡片用现有 sonner Toaster 渲染；系统通知走现有 `notifications.notifyAgentCompletion`，只给它加一个 `panelId` 让点击能打开璇玑面板。

**Tech Stack:** React 19 + zustand（`useUIStore`）、sonner（现有 Toaster）、Vitest（`packages/ui`）、bun:test（服务端/扩展）、Electron main（`packages/electron/main.mjs`）。

**Spec:** `docs/superpowers/specs/2026-12-02-xuangene-task-arrival-design.md`

## Global Constraints

- 只动 `packages/ui` + `packages/electron/main.mjs` 的一处点击路由；不改 `packages/sdk`、不改 guest 契约、不改 `session-work`。
- 不新增依赖。浮层复用 `@/components/ui` 的 sonner `toast`，不自己造 overlay。
- 视觉只用 `--oc-*` 变量，13px 基准字号，不新增颜色/图标；按钮高度 27px，卡片圆角 10px。
- 中英文案同时写：`packages/ui/src/lib/i18n/messages/en.ts` 与 `zh-CN.ts` 的 key 集合必须相等（现有测试会对拍）。
- 不改 `changelog/`；不改 `.gitignore`、`docs/specs/2026-11-30-xuangene-workbench.md`（非本批）。
- 验证命令：`bun run type-check`；`bun test <file>`（bun:test）；`bun run --cwd packages/ui test`（vitest）。本机 `bun run check:changed` 不可执行（node spawn 不到 bun shim），改用上面三条。
- 前置：侧栏「璇玑」组批次（`packages/ui/src/components/session/sidebar/xuangene/`）先合入，本计划的 Task 3/4 要改它。

## Review Focus

1. **冷启动**：应用刚起来时已有 5 条待办，不能弹 5 张卡片——首次成功读取只建基线。
2. **服务不可用**：运行时 stopped/failed 时每 30s 报错一次会刷屏——读 `/tasks` 之前必须先看服务状态。
3. **后台**：窗口隐藏时若停止轮询，系统通知永远不会出现——feed 隐藏时也要继续，只是放宽间隔。
4. **焦点**：卡片出现时正在输入，输入框不能丢焦点、不能丢字符。
5. **重复**：同一条任务不能反复提醒（tag 去重 + 每条最多再提醒一次）。
6. **开关**：用户关掉通知后不能再弹系统通知。

---

## File Structure

| 文件 | 责任 |
|---|---|
| `packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts` | 已有。新增纯函数：待办 id 集合、新到任务差集 |
| `packages/ui/src/lib/guests/xuangene/taskFeed.ts` | 新建。全应用一份 `/tasks` 轮询；快照 + 到达队列 |
| `packages/ui/src/lib/guests/xuangene/taskFeed.test.ts` | 新建。feed 的纯逻辑测试 |
| `packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.ts` | 改为消费 feed，删除自己的定时器 |
| `packages/ui/src/components/session/sidebar/xuangene/XuangeneRows.tsx` | 标题数字改用 feed 的 last-good pending |
| `packages/ui/src/components/xuangene/XuangeneArrivalCard.tsx` | 新建。卡片内容（纯渲染） |
| `packages/ui/src/components/xuangene/useXuangeneArrivals.ts` | 新建。订阅 feed 的到达队列 → 卡片 / 系统通知 |
| `packages/ui/src/App.tsx` | 挂 `useXuangeneArrivals()`；监听 `openchamber:open-guest-panel` |
| `packages/ui/src/stores/useUIStore.ts` | 新增 `notifyOnTaskArrival`（默认 `true`） |
| `packages/ui/src/components/sections/openchamber/NotificationSettings.tsx` | 新增一行开关 |
| `packages/ui/src/lib/api/types.ts` | `NotificationPayload` 加 `panelId?` |
| `packages/web/src/api/notifications.ts` | `notifyWithDesktop` 透传 `panelId` |
| `packages/electron/main.mjs` | 通知点击：有 `panelId` 就发 `openchamber:open-guest-panel` |

---

### Task 1: 到达判定的纯函数

**Files:**
- Modify: `packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts`
- Test: `packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.test.ts`

**Interfaces:**
- Consumes: `XgSidebarTask`（`{ taskId, title, sessionId, directory, time }`）
- Produces:
  - `pendingTaskIds(tasks: XgSidebarTask[]): string[]`
  - `newArrivals(seen: ReadonlySet<string>, tasks: XgSidebarTask[]): XgSidebarTask[]` — 保持传入顺序，不含 `seen` 里的 id

- [ ] **Step 1: 写失败的测试**

```ts
test('newArrivals returns only ids the caller has not seen', () => {
  const tasks = [task('a'), task('b'), task('c')];
  expect(newArrivals(new Set(['a', 'c']), tasks).map((t) => t.taskId)).toEqual(['b']);
  expect(newArrivals(new Set(), tasks)).toHaveLength(3);
});

test('pendingTaskIds keeps order and drops nothing', () => {
  expect(pendingTaskIds([task('a'), task('b')])).toEqual(['a', 'b']);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.test.ts`
Expected: FAIL — `newArrivals is not a function`

- [ ] **Step 3: 实现两个函数**

放在 `xuangeneSidebarModel.ts` 末尾，纯函数、不读 store。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun test packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.test.ts
git commit -m "Tell new Xuangene tasks apart from the ones already listed"
```

---

### Task 2: 一份取数的 feed

**Files:**
- Create: `packages/ui/src/lib/guests/xuangene/taskFeed.ts`
- Test: `packages/ui/src/lib/guests/xuangene/taskFeed.test.ts`

**Interfaces:**
- Consumes: `pendingTaskIds`, `newArrivals`（Task 1）；`parseXuangeneTasks`, `xuangeneTickPlan`, `XG...`（现有 model）
- Produces:
  ```ts
  export type XgTasksSnapshot = {
    section: XgSidebarSection | null;   // 侧栏直接用
    pending: number;                    // last-good 待办数，失败时不清零
    revision: number;                   // 每次快照变化 +1
  };
  export const getXuangeneTasks = (): XgTasksSnapshot;
  export const subscribeXuangeneTasks = (listener: () => void): () => void;
  export const takeXuangeneArrivals = (): XgSidebarTask[];  // 取走并清空
  export const resetXuangeneTaskFeed = (): void;           // 仅测试用
  ```

- [ ] **Step 1: 写失败的测试**

重点四条：
```ts
test('the first successful read only builds the baseline', ...);      // 已有 3 条 → arrivals 为空
test('a task that appears later is an arrival once', ...);            // 第二次读到新 id → 1 条；再取为空
test('a failed read keeps the last good pending count', ...);         // pending 不清零
test('a not-ready service never requests /tasks', ...);               // 断言 readTasks 未被调用
```
测试用注入的 `read`/`readStatus` 依赖（feed 内部通过参数注入，默认值是真实现），不要模块级 mock 网络。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/lib/guests/xuangene/taskFeed.test.ts`
Expected: FAIL — module not found

- [ ] **Step 3: 实现 feed**

要求：
- 模块级单例：第一个订阅者启动，最后一个退订时停止（`setTimeout` 链，不用 `setInterval`）。
- 间隔：可见 30s，隐藏 60s；**隐藏时仍然轮询**（与 `status-view.ts` 的做法相反，代码里写一行注释说明这是有意的）。
- 每轮先读 `loadGuestServiceStatus`，`xuangeneTickPlan` 说不能读就直接产出 message 快照，不请求 `/tasks`。
- `/tasks` 失败或状态 ≥400：保留上一份 section 与 pending。
- 解析成功后：`newArrivals(seen, pending)` 入队，`seen` 累积。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun test packages/ui/src/lib/guests/xuangene/taskFeed.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/lib/guests/xuangene/
git commit -m "Read the Xuangene task list once for the whole app"
```

---

### Task 3: 侧栏改用 feed（行为不变）

**Files:**
- Modify: `packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.ts`

**Interfaces:**
- Consumes: `getXuangeneTasks`, `subscribeXuangeneTasks`（Task 2）
- Produces: 同名同签名的 `useXuangeneSidebarSection(): XgSidebarSection | null`（调用方不改）

- [ ] **Step 1: 先跑现有测试做基线并记下数字**

Run: `bun run --cwd packages/ui test`（vitest）
Expected: 记录当前的用例数/文件数，作为 Task 结束时的对照

- [ ] **Step 2: 用 `useSyncExternalStore` 订阅 feed**

删除 hook 里的定时器与 `visibilitychange` 监听（feed 已有，且 Task 2 修过「回到前台立即刷新」），只保留 `available` 判定（guest 未启用时返回 `null`）。

**测试注意**：feed 的快照与 `baselined` 按设计跨订阅保留，同一进程里挂多次会互相污染——每个用例前后调 `resetXuangeneTaskFeed()`。

- [ ] **Step 3: 跑侧栏测试确认不变**

Run: `bun run --cwd packages/ui test`
Expected: 与 Step 1 相同的用例数，全绿

- [ ] **Step 4: 提交**

```bash
git add packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.ts
git commit -m "Let the Xuangene sidebar group read the shared task feed"
```

---

### Task 4: 标题只显示待办数

**Files:**
- Modify: `packages/ui/src/components/session/sidebar/xuangene/XuangeneRows.tsx`（标题数字在 `:38` 附近）
- Modify: `packages/ui/src/components/session/sidebar/xuangene/xuangeneSidebarModel.ts`（`section` 仍带 `total`，不改结构）
- Test: `packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.test.tsx`

**Interfaces:**
- Consumes: `getXuangeneTasks().pending`（last-good）
- Produces: 标题渲染 `璇玑 (n)`，`n = pending`；`n === 0` 时不显示括号

- [ ] **Step 1: 写失败的测试**

```tsx
it('shows the pending count in the header, not the total', ...);
// 快照：pending 2 / running 1 / completed 4 → 标题出现 (2)，不出现 (7)
it('keeps the last good count when the service goes away', ...);
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.test.tsx`
Expected: FAIL — 期望 `(2)`，实际 `(7)`

- [ ] **Step 3: 改标题数字来源**

`total` 字段保留（其它调用可能用），标题改读 feed 的 `pending`。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun test packages/ui/src/components/session/sidebar/xuangene/useXuangeneSidebarSection.test.tsx`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/components/session/sidebar/xuangene/XuangeneRows.tsx`ngit commit -m "Show how many Xuangene tasks are waiting, not everything else too"
```

---

### Task 4b: 璇玑任务行的右键菜单

**背景（2026-12-02 用户真机发现）**：项目区的会话行有右键菜单（改名/归档/删除，`sessions/SessionNodeItem.tsx:11-12`），璇玑的任务行什么都没有。
同一个会话在两处、一处全功能一处只读，用户会当成坏了。

**只放安全项**。改名/归档/删除**不进这个菜单**：它们会打断任务与会话的绑定（任务仍持有 sessionId，删了就是交付说明第 2 条那个洞），而且任务行标题来自平台 `issue.title`，本地改名在璇玑区看不到。

**Files:**
- Modify: `packages/ui/src/components/session/sidebar/xuangene/XuangeneRows.tsx`
- Modify: `packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx`（给 task 行传 `onOpenPanel`）
- Modify: `packages/ui/src/lib/i18n/messages/xuangene-sidebar.i18n.ts`（四个 key，中英）
- Test: `packages/ui/src/components/session/sidebar/xuangene/XuangeneRows.test.tsx`（新建）

**Interfaces:**
- Consumes：`ContextMenu / ContextMenuTrigger / ContextMenuContent / ContextMenuItem / ContextMenuSeparator`（`@/components/ui/context-menu:120-128`）；
  `copyTextToClipboard`（`@/lib/clipboard.ts:6`）；`toast`，照 `components/layout/Header.tsx:466-474` 的现有写法
- Produces：
  - `xuangeneTaskMenuEntries(task: XgSidebarTask): { id: 'open' | 'copy-session' | 'copy-task'; disabled: boolean }[]`（纯函数，便于测）
  - `XuangeneTaskRow` 新增 prop `onOpenPanel: () => void`

**为什么是「复制会话 ID」而不是「复制会话链接」**：仓库里没有现成的会话链接构造器（`sessions.sidebar.session.menu.copyLink` 这个 key 没有任何实现者），而链接要带对的 origin——web 是 `?session=`，桌面端是 `openchamber-ui://`。造一个只会复制出在桌面里打不开的地址。复制 ID 复用现成文案 `sessions.sidebar.session.copyId.success` / `.error`，零风险。

**菜单项（顺序固定）**
```
打开会话            无 sessionId 时 disabled
复制会话 ID         无 sessionId 时不渲染
复制任务 ID
────────────
在璇玑工作台处理       调 onOpenPanel
```

- [ ] **Step 1: 写失败的测试**
  - 纯函数：`xuangeneTaskMenuEntries({ sessionId: null, ... })` 含 `open: disabled` 且不含 `copy-session`；有 sessionId 时两项都可用。
  - DOM 冒烟：渲染行 → 触发右键 → 断言四项文案存在、且**断言菜单里没有「删除 / 归档 / 改名」**（这条防回归最重要）。
- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现**（纯函数 + `ContextMenu` 包裹现有行内容；菜单项文案走 i18n）
- [ ] **Step 4: 跑测试确认通过**；`bun run --cwd packages/ui test` 用例数不少于 Task 3 的记录
- [ ] **Step 5: 提交**
```bash
git add packages/ui/src/components/session/sidebar/xuangene packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx packages/ui/src/lib/i18n/messages/xuangene-sidebar.i18n.ts
git commit -m "Give a Xuangene task the menu items that cannot break it"
```

### Task 5: 到达卡片

**Files:**
- Create: `packages/ui/src/lib/guests/xuangene/openPanel.ts`
- Create: `packages/ui/src/components/xuangene/XuangeneArrivalCard.tsx`
- Create: `packages/ui/src/components/xuangene/useXuangeneArrivals.ts`
- Modify: `packages/ui/src/components/session/sidebar/projects/SessionProjectScroller.tsx`（改调 `openXuangenePanel`，删掉自己那份）
- Modify: `packages/ui/src/App.tsx`（`<Toaster />` 附近挂 hook）
- Test: `packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`

**Interfaces:**
- Consumes: `takeXuangeneArrivals()`（Task 2）；`toast`（house sonner）
- Produces:
  - `openXuangenePanel(directory: string | null): void` — 目录为空时回退到当前生效目录；两者都没有就直接返回。侧栏与卡片共用这一份。
  - `useXuangeneArrivals(): void`

**视觉规格（照 `.superpowers/brainstorm/notify-*/01-arrival-options.html` 的 A 卡，不接受「差不多」）：**

| 项 | 值 |
|---|---|
| 卡片宽 | 266px（Toaster 容器内的固定宽，窄屏跟随容器） |
| 圆角 / 边框 | 10px / `1px solid --oc-border` |
| 内边距 | 11px 12px |
| 来源行 | 10.5px，`--oc-muted`，左边一个品牌小标（复用 `GuestIcon`，14px） |
| 标题 | 12.5px / 600 / `--oc-fg`，单行截断保左 |
| 元信息 | 10.5px / `--oc-muted`，`项目名 · 刚刚` |
| 按钮 | 高 27px，圆角 6px；主按钮实底，次按钮描边；间距 6px |
| 引导链接 | 10.5px 下划线，仅通知关着时出现 |
| 生命 | 8 秒；悬停暂停（sonner 自带）；同一时刻最多一张 |

- [ ] **Step 1: 写失败的测试**

```tsx
it('shows one card for one arrival and not for the baseline', ...);
it('does not steal focus from the input the user is typing in', ...);
// 断言 document.activeElement 仍是原 input
it('dismisses the card after 8 seconds', ...);  // 用假定时器
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`
Expected: FAIL — 组件不存在

- [ ] **Step 3: 实现组件与 hook**

- hook 订阅 feed 的 `revision`，变化后 `takeXuangeneArrivals()`；每条调 `toast.custom(...)`，`id: 'xuangene-arrival'`（同一时刻只留一张，后到的更新内容）。
- **本任务不发系统通知**：那是 Task 6 的事，不要在这里提前写 `notifyAgentCompletion`。
- **App 级挂载必须门控**：`isGuestActive(guest)` 为假时整段不订阅。feed 默认依赖每 30s 打一次 guest service status，无条件挂载会让不用璇玑的用户也每 30s 发一次请求（撞设计 §6.4）。
- 「去接手」：`openContextPanelTab(currentDirectory ?? firstProjectDirectory, { mode: 'plugin:openchamber-builtin-xuangene' })`，然后 `toast.dismiss(id)`。
- 「稍后」：只 `toast.dismiss(id)`。
- 通知关着时（`!nativeNotificationsEnabled`）加引导链接，点击调用设置导航（见 Task 7）。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun test packages/ui/src/components/xuangene/useXuangeneArrivals.test.tsx`
Expected: PASS

- [ ] **Step 5: 视觉核对（人工，必须做）**

打开工作区界面，用 DevTools 造一次到达（或在测试里渲染卡片的静态快照），与 `.superpowers/brainstorm/notify-*/01-arrival-options.html` 并排比对：
字号、间距、按钮高度、边框颜色、悬停时按钮态。差异写进提交说明；不接受「看起来差不多」。

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/components/xuangene packages/ui/src/App.tsx
git commit -m "Show a Xuangene task arriving without taking the keyboard away"
```

---

### Task 6: 后台系统通知 + 点击打开面板

**Files:**
- Modify: `packages/ui/src/lib/api/types.ts`（`NotificationPayload` 加 `panelId?: string`）
- Modify: `packages/web/src/api/notifications.ts`（`notifyWithDesktop` 透传 `panelId`）
- Modify: `packages/electron/main.mjs`（通知 click 里，有 `panelId` 就 `emitToPrimaryWindow('openchamber:open-guest-panel', { panelId })`）
- Modify: `packages/ui/src/App.tsx`（监听 `openchamber:open-guest-panel` → `openContextPanelTab`）
- Modify: `packages/ui/src/components/xuangene/useXuangeneArrivals.ts`（窗口不可见时发系统通知）
- Test: `packages/web/src/api/notifications.test.ts`

**Interfaces:**
- Consumes: `getRegisteredRuntimeAPIs()?.notifications.notifyAgentCompletion`（现有），`useUIStore` 的通知开关
- Produces: `NotificationPayload.panelId?: string`；桌面事件 `openchamber:open-guest-panel`，payload `{ panelId: string }`

- [ ] **Step 1: 写失败的测试**

```ts
it('forwards the panel id to the desktop bridge', async () => {
  await api.notifyAgentCompletion({ title: 'x', tag: 't', panelId: 'openchamber-builtin-xuangene' });
  expect(desktopInvoke).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ panelId: 'openchamber-builtin-xuangene' }));
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test packages/web/src/api/notifications.test.ts`
Expected: FAIL — `panelId` 未透传

- [ ] **Step 3: 实现（四处小改）**

- `notifyAgentCompletion({ title, body, tag: 'xuangene-arrival', panelId, requireHidden: true })`：只在 `document.visibilityState === 'hidden'` 或 `!document.hasFocus()` 时发。
- **「回前台补卡片」要自己的 `visibilitychange` 监听**：feed 只负责取数，不负责补卡时机；切回可见且那条提醒没被点过也没在应用内出现过，才补一张。
- 开关：`nativeNotificationsEnabled === false` 时不发；`notificationMode === 'hidden-only'` 时只在隐藏时发。
- `main.mjs` 的 click 保持现有：先 `focusForegroundWindow()`，再按 `panelId` / `sessionId` 分流。

- [ ] **Step 4: 跑测试确认通过 + 桌面手测**

Run: `bun test packages/web/src/api/notifications.test.ts`
手测：`bun run electron:dev`，最小化窗口，从平台派一条任务 → 系统通知出现 → 点击 → 窗口前置且璇玑面板打开。

- [ ] **Step 5: 提交**

```bash
git add packages/ui/src/lib/api/types.ts packages/web/src/api/notifications.ts packages/electron/main.mjs packages/ui/src/App.tsx packages/ui/src/components/xuangene/useXuangeneArrivals.ts`ngit commit -m "Let a task notification open the Xuangene panel when it is clicked"
```

---

### Task 7: 设置项与引导链接

**Files:**
- Modify: `packages/ui/src/stores/useUIStore.ts`（`notifyOnTaskArrival: boolean`，默认 `true`；`setNotifyOnTaskArrival`）
- Modify: `packages/ui/src/components/sections/openchamber/NotificationSettings.tsx`（新增一行，与 `notifyOnCompletion` 同级）
- Modify: `packages/ui/src/lib/i18n/messages/en.ts`、`zh-CN.ts`
- Modify: `packages/ui/src/components/xuangene/XuangeneArrivalCard.tsx`（引导链接）

**Interfaces:**
- Consumes: 设置导航（打开设置 → 通知分区）
- Produces: `notifyOnTaskArrival` / `setNotifyOnTaskArrival`；i18n key `settings.notifications.taskArrival.*`、`xuangene.arrival.*`

- [ ] **Step 1: 写失败的测试**

```ts
it('defaults to on', () => expect(useUIStore.getState().notifyOnTaskArrival).toBe(true));
it('has the same keys in both locales', () => ...);  // 若已有对拍测试，补 key 即可
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run --cwd packages/ui test`
Expected: FAIL — 字段不存在

- [ ] **Step 3: 实现设置项与文案**

中文文案（英文同语气，不逐字直译）：

```
settings.notifications.taskArrival.title   璇玑来了新任务时通知我
settings.notifications.taskArrival.hint    团队在璇玑平台派单时，应用在后台会发系统通知
xuangene.arrival.kicker                    璇玑 · 新任务
xuangene.arrival.ago                       刚刚 / {time} 分钟前
xuangene.arrival.take                      去接手
xuangene.arrival.later                     稍后
xuangene.arrival.enableNotifications       开启桌面通知
xuangene.arrival.waiting                   已等待 {minutes} 分钟
```

- [ ] **Step 4: 引导链接**

`!nativeNotificationsEnabled` 时卡片底部出现链接；点击打开设置的通知分区。**同一进程只出现一次**（模块级 `boolean`，不落盘）。

- [ ] **Step 5: 跑测试确认通过**

Run: `bun run --cwd packages/ui test`
Expected: 全绿，用例数 ≥ Task 3 记录的基线

- [ ] **Step 6: 提交**

```bash
git add packages/ui/src/stores/useUIStore.ts packages/ui/src/components/sections/openchamber/NotificationSettings.tsx packages/ui/src/lib/i18n/messages packages/ui/src/components/xuangene`ngit commit -m "Let the user turn on desktop notifications from the arrival card"
```

---

### Task 8: 五分钟再现 + 真机验收

**Files:**
- Modify: `packages/ui/src/components/xuangene/useXuangeneArrivals.ts`
- Create: `docs/reports/2026-12-02-xuangene-arrival-acceptance.md`

- [ ] **Step 1: 实现 5 分钟再现**

每条任务记 `{ taskId, remindedAt, reRemindedAt }` 在内存；5 分钟后仍未接手（feed 里 pending 仍包含它）→ 再弹一次，标题前缀「已等待 5 分钟」；`reRemindedAt` 置位后不再弹第三次。

- [ ] **Step 2: 跑全量**

Run: `bun test packages/extensions/xuangene`；`bun run --cwd packages/ui test`；`bun run type-check`
Expected: 三条都通过；记录数字

- [ ] **Step 3: 真机逐条验收（设计 §9 的 11 条）**

每条写：现象 + 证据（截图路径或日志片段）。做不成的写「未验证 + 原因」，不写「应该没问题」。

- [ ] **Step 4: 提交**

```bash
git add docs/reports/2026-12-02-xuangene-arrival-acceptance.md packages/ui/src/components/xuangene/useXuangeneArrivals.ts
git commit -m "Remind once more when a task has been waiting five minutes"
```

---

## Self-Review

- **Spec coverage**：§6.1 卡片 → Task 5；§6.2 角标 → Task 4；§6.3 点击 → Task 5/6；§6.4 不该提醒 → Task 2/5；§5.3 通知设置 → Task 6/7；§9 验收 → Task 8；§7 一份取数 → Task 2/3。无缺口。
- **类型一致**：`XgTasksSnapshot.pending` 在 Task 2 定义，Task 4 消费；`panelId` 在 Task 6 定义并透传；`notifyOnTaskArrival` 名称在 Task 5/7 一致。
- **Review Focus**：六条各有测试归属（冷启动/失败保留 → Task 2；后台 → Task 2 + Task 6 手测；焦点 → Task 5；重复 → Task 2 + Task 8；开关 → Task 6）。
- **比例**：本计划约 250 行，spec 约 190 行；代码块只保留签名与断言，不抄实现。

---

## Task 9（下一批，用户 2026-12-02 定）：桌面端原生选择执行目录

用户真机反馈：交接对话框的「运行目录」在 web 只能手输路径；桌面端应当能拉起原生目录选择器。
排在 Task 8 验收之后，不混进到达提醒这批。

**结论：可行，底层能力已存在，缺的是面板→宿主的一条通道。**

现状（已核）：
- packages/ui/src/lib/desktop.ts:634 canRequestNativeDirectoryAccess() = 桌面壳 && invoke && 本地 origin；
  :767 equestDirectoryAccess() 弹原生目录选择并返回 { success, path }。
- guest 侧只有 openProjectDialog（打开「添加项目」流程，不返回路径），**不能借用**：选执行目录不等于添加项目。
- 面板编译产物在 packages/web/server/built-in-extensions/xuangene/，改完必须 un run extensions:build。

**改动**
1. packages/sdk：契约加可选动作 pick-directory（返回 { path: string | null }），contract/protocol/host 三处；
   追加式变更，不影响已有面板。
2. packages/ui/src/lib/guests/host-bridge.ts：转发到 equestDirectoryAccess()（门控已在函数内）。
3. packages/extensions/xuangene/panel/：交接对话框「运行目录」行加「浏览…」；宿主返回不支持时不渲染按钮
   （不要自己嗅探 web/desktop）。
4. 重建 built-in extensions 并提交产物。

**边界**
- web 端仍只能手输：浏览器拿不到真实路径（showDirectoryPicker 只给句柄）。
- 远程运行时（SSH/自建 host）不能弹本地目录 —— 会选到错的机器。
- 选目录不改项目列表。

**验收**：桌面壳真机弹选择器并回填；web 无该按钮；远程 host 无该按钮。

## Task 12（下一批，用户 2026-12-02 定，方案 A）：把「接手」提升为宿主动作

用户真机反馈：侧栏「璇玑 → 待办」的行没有接手按钮，只能在工作台面板里接；面板一收起来就没有入口。

**这是设计缺口，不是漏做**：上一轮把「任务动作只有一个入口：面板」写进了定稿，理由是避免两份实现；
但面板是可以被收起的，前提不成立。

**方案 A（用户已选）**
1. 宿主新增 claimXuangeneTask(taskId)：调服务 claim → startSession(directory, model) → bind，
   冲突（已被接走 / claim 过期）与失败分支一起搬过来。
2. 侧栏待办行 hover 出「接手」，调这个宿主动作。
3. 面板的「接手」改成调宿主，**删掉** handoffEffects.claim/create/bind 里被搬走的那份，不许两边并存。

**为什么不能只复制一份到侧栏**：冲突/过期的提示逻辑现在只写在面板里。复制一份意味着
「从侧栏接手的人看不到冲突提示」，会以为接手成功了 —— 比没有按钮更糟。

**验收**：侧栏接手后工作台出现对应会话；两人抢同一条时侧栏也给出冲突提示；
面板上的接手按钮仍然可用且走同一条路径。
