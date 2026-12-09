# 侧栏「璇玑」组 · 实施单（方案 2：分区 → 目录 → 任务）

日期：2026-12-02
定稿：`docs/specs/2026-12-01-xuangene-collab-ui.md` §2（2026-12-02 改）
前置：接手对话框目录修复（`2026-12-02-xuangene-handoff-directory-fix.md`）先合入，避免同批改同一文件两次。

---

## 1 目标

左侧会话侧栏出现一个顶级分区「璇玑」，三级结构，数据来自璇玑扩展：

```
璇玑 (N)
  ├ 待办 (n)          任务行（没有目录，任务还没接手）
  ├ 运行中 (n)        目录节点 → 任务行
  └ 已完成 (n)        目录节点 → 任务行
```

右侧面板（今天的工作台）保持不变，两条入口都能用。

## 2 数据来源（全部已有，不新增契约）

| 用途 | 现成能力 | 位置 |
|---|---|---|
| 任务列表 | `proxyGuestServiceRequest(guestId, { method: 'GET', path: '/tasks' })` | `packages/ui/src/lib/guests/service.ts:54-70` |
| 运行时是否在跑 | `loadGuestServiceStatus(guestId)` → `stopped/starting/ready/failed` | `packages/ui/src/lib/guests/service.ts:72-88` |
| 扩展是否启用 | `isGuestActive(guest)`；guest 列表 `useGuestsStore` | `lib/guests/capabilities.ts:10-18` |
| 打开右侧面板 | `useUIStore.getState().openContextPanelTab(dir, { mode: 'plugin:openchamber-builtin-xuangene' })` | 用法见 `components/layout/ContextSurfacePanes.plugins.test.tsx:81`；mode 定义 `lib/surfaces/modes.ts:18-35` |
| 打开会话 | `useSessionUIStore.getState().setCurrentSession(sessionId, directory)` | `sync/session-ui-store.ts:599-603` |
| 轮询骨架 | `startStatusViewPolling({ read, interval, onRead })`（隐藏页不读、stop 丢迟到结果） | `lib/guests/status-view.ts:157-225` |

guest id：`openchamber-builtin-xuangene`（`packages/extensions/xuangene/package.json`）。

**不要**复用 `useGuestPages()`：它只列有 `pageEntry` 的扩展，璇玑没有，拿不到。
用 `useGuestCatalog/useGuestEntries` 找这条 guest，再用 `isGuestActive` 判断。

## 3 行模型接入（改 `packages/ui`，这是本批唯一动主界面结构的地方）

### 3.1 新行 kind

`components/session/sidebar/sessionSidebarRowModel.ts` 的 `SessionSidebarRow` union（:85-101）加两个：

```ts
| (RowBase & { kind: 'xuangene-header' })                          // 顶级「璇玑」
| (RowBase & { kind: 'xuangene-group'; group: XgGroupHeader })     // 二级分区 / 三级目录
| (RowBase & { kind: 'xuangene-task'; task: XgTaskRow })           // 任务行
```

- `key` 必须唯一：`xuangene:header`、`xuangene:group:<分组id>`、`xuangene:task:<taskId>`；走 `keyFor()`（:382-386）。
- `estimateSize`：header / 分区头用 `HEADER_ESTIMATE`（:244-262 区），任务行用 `SESSION_ESTIMATE`。
- 不扩展 `SessionSidebarActivityKey`（:30-33）——璇玑不是活动分区，不进 `SIDEBAR_ACTIVITY_KEYS`。

### 3.2 间距

`sidebar/sessionSidebarVirtualization.ts:68-75` 的 `sectionSpacingAfter` 只认 `activity-header` 与 `project-header`。
把 `xuangene-header` 加进「同权重顶级分区」判断，分区内的 `xuangene-group` 走 `pb-1.5`（与 `group-header` 同级）。

### 3.3 插入位置

`sessionSidebarRowModel.ts:952-958`（Projects 分类头之前）插一个 `appendXuangene()`。
顺序定：Chats/Pinned/In work → **璇玑** → 项目。理由：它是「正在处理的任务」，比项目列表更该靠上。

**不参与搜索**：侧栏搜索时整段隐藏（任务数据不在会话索引里，硬接会让搜索结果半真半假）。在 `view.hasSessionSearchQuery` 时直接跳过。

### 3.4 数据入参

`SessionSidebarRowModelArgs`（:129-184）加一项 `xuangene?: XgSection | null`，
在 `list/SessionProjectCollection.tsx:898-933` 的 `buildSessionSidebarRowModel({...})` 里传入。
`XgSection | null`：`null` = 不渲染（扩展未启用 / 服务不可达且无缓存）。

## 4 渲染

`projects/SessionProjectScroller.tsx:320-386` 的 `renderRow` 加三个分支。
组件放在新文件 `components/session/sidebar/xuangene/XuangeneSection.tsx` 里，`renderRow` 只做分派。

行内容（与定稿 §2 一致）：

```
璇玑 (N)                        分区头，可折叠
  待办 (n)                      分区头，可折叠
    任务名（截断）        12 分钟前        失败时加红标「失败」
  运行中 (n)
    testCode/t5                目录节点，可折叠，右侧显示该目录下任务数
      #66 [模块] 博客页改版   运行中
  已完成 (n)
    testCode/t5
      #62 [模块] human collab e2e      8 小时前
```

- 只用 `--oc-*` 变量、13px、行高 1.45，不新增颜色/组件/图标（定稿 §1）。
- 任务名过长截断保左；目录名过长截断保右（路径末尾更有信息量）。

## 5 点击行为

| 行 | 点击后 |
|---|---|
| 待办 | 打开右侧面板（**不定位到具体任务**，见 §8） |
| 运行中·有 sessionId | `setCurrentSession(sessionId, directory)` |
| 运行中·无 sessionId | 打开右侧面板 |
| 已完成·有 sessionId | `setCurrentSession(sessionId, directory)` |
| 已完成·无 sessionId | 不准点（任务没有会话可开时不画成可点） |

## 6 折叠

- 分区与目录节点都可折叠。
- 存哪里：**`useSessionProjectViewState` 的折叠集合**（`groupCollapse` / `activityCollapse` / `categoryCollapse` 都在那里），
  新增键 `oc.sessions.xuangeneCollapse`。原稿写「复用 `useSessionDisplayStore` 的集合」是错的——折叠属于 projectView 这一类状态，
  放在它旁边才不用维护两套持久化。
- 默认：三个分区展开；目录节点**默认展开**（目录通常就几个）；超过 5 个目录时默认折叠，最上面那个展开
  （`byDirectory` 按首次出现排序、tasks 已 newestFirst，所以第一个就是最近有活动的目录）。
- **`timeList` 视图（按时间一条流）不显示璇玑组**：那个视图自己的规则是平铺时间序，塞四级树会破坏它。
  只在分组视图出现——这一条要写进交付说明，否则会被当成漏做。

## 7 取数与刷新

- `read()`：`GET /tasks`；失败按「不可达」处理，**保留上一次的成功快照**，不清空（否则面板一闪一闪）。
- 间隔：30s；`document.hidden` 时不读（`startStatusViewPolling` 已带这个行为）。
- 动作后立即刷一次（不接事件，没有事件源）。
- 服务状态不是 `ready` 时：分区头照常显示，内容区一行说明，不轮询 `/tasks`（省得每次报错）。

## 8 空态与隐藏

```
未启用 / 未授权扩展        -> 整个分区不渲染（不要留空盒）
服务 stopped / starting   -> 「璇玑运行时没在跑 · 打开面板」（可点）
服务 failed               -> 「璇玑运行时起不来 · 打开面板」
GET /tasks 失败           -> 有上次快照就显示旧的；没有就「连不上服务器 · 打开面板」
未绑定运行时              -> 「这台机器还没绑定运行时 · 打开面板」
四个桶都空                 -> 「暂时没有新任务」
```

文案落 `lib/i18n/messages/xuangene-sidebar.i18n.ts`（照 `sidebar-work.i18n.ts:1-21` 的拆包方式，中英两套在同一文件），
在 `en.ts:326` / `zh-CN.ts:318` 附近 spread 进主字典。中文缺 key 会被类型检查挡住。

## 9 明确不做（本批）

- **点击待办行不能「面板自动弹出接手对话框并选中该任务」**：面板没有接收参数的通道
  （`pageIntent` 只对创建扩展接线，`components/layout/MainLayout.tsx:264`；`openContextPanelTab` 只收 `{ mode }`）。
  要做得新开一条面板参数通道并改扩展，单列 v1.1。
- 侧栏不显示运行时升级作业（job）状态，那是面板的职责。
- 不做任务行内的按钮（定稿 §2：动作只有一个入口）。

## 10 验收

1. 启用璇玑、有 6 条任务（2 待办 / 1 运行中 / 3 已完成，跨 2 个目录）→ 侧栏结构、行数、缩进与定稿 §2 一致。
2. 目录节点折叠一次，关掉应用重开，折叠状态还在。
3. 点「已完成」里带会话的行 → 打开对应会话；点「待办」行 → 右侧面板打开并显示待办区。
4. 停掉璇玑运行时 → 分区仍在，内容换成「运行时没在跑 · 打开面板」，且不再反复请求 `/tasks`（控制台无报错风暴）。
5. 断网（或让 `/api/guests/...` 失败）→ 保留上次快照，不清空。
6. 侧栏搜索框输入任意字 → 璇玑分区隐藏，搜索结果里没有任务行。
7. 320 宽度 / 折叠侧栏：不出现横向溢出；长目录名截断保右。
8. **回归**：现有侧栏行为不变——Chats / Pinned / In work / 项目 的顺序与折叠、虚拟滚动不跳动、会话选中态不变。
   `bun test packages/ui` 全绿（现有基线不得减少）。
9. 中英双语都看一遍。

## 11 风险

- 虚拟化：新增 kind 若没加进 `sectionSpacingAfter` 与 `treeLevelOf` 的分派，会出现间距错位或缩进错乱——这两处是回归高发点。
- 分区顺序改变会让「项目」区整体下移；用户第一次看到会以为项目丢了，需要一次说明（交付说明里写）。
- 侧栏每 30s 调一次 guest service，服务端代理多一条常规请求；若服务未 ready 必须短路，否则失败会刷屏。
