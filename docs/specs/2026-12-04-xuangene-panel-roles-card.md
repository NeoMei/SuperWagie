# 面板「空闲」块重做：关联工作流是一张卡片，不是空状态

日期：2026-12-04　分支：`sw/xuangene-collab-optimization`（HEAD c84df1c62）　负责人：宋万

## 现状与问题

`main.ts:837 idleBlock()` 现在长这样（真机截图）：

```
空闲
人机协同测试1202          模块   查看工作流 ↗
人机协同测试1202（副本）   模块   查看工作流 ↗
平台在线 · 刚刚同步
```

数据是 `roles`：平台把「工作流 + 节点」关联到本机 daemon 后才有（现场两条，见 `xuangene task list` 的 `roles`）。

四个问题：

1. **标题语义错位**。「空闲」是队列状态，下面列的却是身份（这台机器在哪些工作流里待命）。读者容易把两行工作流当成「空闲的待办」。
2. **只在空闲时出现**。`tasksView` 只在 `pending.length === 0 && running.length === 0` 时渲染它。任务一来，最重要的上下文（我在哪些工作流里待命）就消失了。
3. **每行重复一个「查看工作流 ↗」**。N 行就有 N 个同样的链接，右侧一列全是同样的字；而工作流名本身才是该点的地方。
4. **层级靠 `/`**。工作流名和节点名同为 11.5px，用斜杠分隔；节点是工作流里的角色，应该退一层。而且它和上面「璇玑 CLI」那张有边框的卡片视觉上不成一套。

## 目标形态

```
┌ 璇玑 CLI   ● 运行中            [重启][停止][日志] ┐
└ 08:50 启动 · v1.1.7 · 已是最新 · 检查   开机自启 ┘

┌ 关联工作流  2                                    ┐
│ 人机协同测试1202 ↗                    [模块]      │
│ 人机协同测试1202（副本） ↗            [模块]      │
│ LAPTOP-4HLIPI4D · 平台在线 · 刚刚同步             │
└──────────────────────────────────────────────────┘

没有待办任务                        ← 只有当待办和运行中都为空时
```

规则：

1. **身份和队列分开**：`关联工作流` 是常驻卡片（只要 `availability === 'online'` 就渲染，不再要求队列为空）；队列空了只出一行「没有待办任务」，不再有「空闲」这个容器。
2. **一行一个工作流**：按 `workflowId` 分组合并；同一工作流在本机有多个节点时，节点做成右侧的 chip，一行放下。不同 `workflowId` 即使同名也各占一行（现有行为，保留）。
3. **行内只有一个可点区域**：工作流名就是链接，后面跟一个弱化的 `↗`；删掉重复的「查看工作流」。没有 URL 时同一个位置改为复制 ID（保留现在的 fallback），`title`/`aria-label` 说明动作。
4. **层级用字号和颜色**：工作流名 12px/600、单行省略；节点用 10px 的 chip（muted 文字 + 浅色底），右对齐。
5. **卡片底部一行事实**：`daemon.name · 平台在线 · 刚刚同步`（现有 `platformMeta()` 的输出前面拼机器名）。机器名从原来那条兜底行挪到这里。
6. **长列表有上限**：超过 4 个工作流时先显示 4 行，下面一条「还有 N 个」链接，点开显示全部（本面板会话内有效，不持久化）。当前现场只有 2 个，这条是防将来。
7. **空状态说清楚为什么空**：`roles` 为空时卡片仍渲染，正文一行「还没有工作流关联到这台机器」——正好解释用户说的「平台把工作流模块关联到犇马时才有」。

## 改动清单

### A. `panel/platform.ts`

`identityRows()` 换成：

```ts
export type WorkflowRow = {
  key: string;                  // workflowId，或没有 id 时的唯一键
  workflowName: string | null;
  nodeNames: string[];          // 按出现顺序去重
  entry: WorkflowEntry | null;
};
export const workflowRows = (roles: RoleItem[]): WorkflowRow[]
```

- 丢掉「用 daemon 主机名兜底」那条（机器名改到卡片页脚）。
- 没有 `workflowId` 的角色各自成行，不猜合并。
- `workflowName` 和 `nodeName` 都空的角色仍然跳过。
- `workflowEntry()` / `platformMeta()` 不动。

### B. `panel/main.ts`

- `idleBlock()` 换成 `workflowsCard(view, now)`：卡片壳复用 `.card`，头部 `关联工作流 + 数量`，行、`还有 N 个`、页脚。
- 渲染位置：`availability === 'online'` 时总是渲染，放在「待办」之前；不再和 `pending/running` 是否为空绑在一起。
- 队列空时（`pending.length === 0 && running.length === 0`）在卡片后面加一行 `tasks.emptyQueue`。
- 展开状态用一个模块级 `let rolesExpanded = false`，点击置 true 后 `render()`。
- `identityLine()` 删除。

### C. `panel/i18n.ts`

| key | zh | en |
|---|---|---|
| `tasks.roles` | 关联工作流 | Linked workflows |
| `tasks.rolesEmpty` | 还没有工作流关联到这台机器 | No workflow is linked to this machine yet |
| `tasks.rolesMore` | 还有 {n} 个 | {n} more |
| `tasks.emptyQueue` | 没有待办任务 | No tasks waiting |
| `tasks.openWorkflow` | 在平台打开工作流 | Open the workflow on the platform |

- 删除 `tasks.idle`、`tasks.viewWorkflow`（没有别的地方用了，删前 grep 确认）。
- `tasks.copyWorkflowId` 保留，作为无 URL 时的 title。

### D. CSS（`main.ts` 内的样式串）

新增：卡片头部用的行、`.chip`（10px、muted、`--oc-muted-surface` 底、6px 圆角、4px 内边距）、`.rlnk`（名字链接：`color:var(--oc-fg)`、无下划线、hover 下划线、`min-width:0` 省略号）、`.rmore`、`.rempty`、`.rfoot`。全部只用现有 `--oc-*`。

## 测试（先红后绿）

`platform.test.ts`：

1. 两个角色同 `workflowId`、不同节点 → 一行，`nodeNames` 两个，chips 两个。
2. 两个角色同名但 `workflowId` 不同 → 两行（现有用例改名保留）。
3. 没有 `workflowId` 的两个角色 → 各自一行，不合并。
4. 名称都空的角色 → 跳过。
5. 无 URL 有 id → `entry.kind === 'copy'`（现有权限保留）。

`main.test.ts`（脚手架 `/tasks` 要能返回 `roles`，`daemon.name` 也要能设）：

6. 有待办任务时，「关联工作流」卡片仍然出现（证明它不再依赖队列为空）。
7. 卡片显示数量、工作流名、节点 chip；没有「查看工作流」这段文字。
8. `roles: []` → `tasks.rolesEmpty` 文案；队列空时同时有「没有待办任务」。
9. 5 个工作流 → 只显示 4 行 + 「还有 1 个」；点一下出现第 5 行。
10. 页脚包含机器名与 `平台在线`。

## 验证

- `bun test packages/extensions/xuangene`（现在 329 跑）
- `bun run --cwd packages/extensions/xuangene build` 后 dev 5180 面板实际打开看
- `bun run type-check`、改动文件 oxlint / anti-slop
- **320px**：最长一条（长工作流名 + 两个 chip + `↗`）不溢出，名字走省略号；页脚可换行。
- 真机：现场 2 个工作流、队列空；再把 `roles` 造到 5 条看「还有 1 个」。

## 不做什么

- 不动上面那张「璇玑 CLI」卡片（它已经是卡片）。
- 不改平台数据、不加设置项、不加「刷新关联」按钮。
- 不改待办/运行中行的结构。
- 不为工作流名做二次换行或 tooltip 之外的花样。

## 风险

- 面板在忙碌时会多出一张卡片（约 90px），队列整体下移；面板本身可滚动，接受。
- `daemon.name · 平台在线 · 刚刚同步` 在 320px 下会折成两行，属预期。
- 「还有 N 个」的展开只在本次面板会话有效，重载后收回——不做持久化。
