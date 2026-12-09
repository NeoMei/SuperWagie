# 璇玑接手对话框：目录下拉不出现（只剩手输）· 修复单

日期：2026-12-02
来源：客户真机反馈「点击接单时 web 界面无法选择目录，只能把路径输进去」
归属：`packages/extensions/xuangene/panel`（面板侧），不动宿主、不动 sdk、不动 `session-work`。

---

## 1 现象

接手对话框里的「运行目录」只有一行文本框，没有「从已有项目选择…」的下拉。

客户同时问了「桌面端是不是没这个问题」——**不是**。桌面端跑同一份 `packages/ui` 与同一个 host bridge，
差别只在数据目录；项目少的那一份反而更容易没有下拉。

## 2 根因（代码事实）

### 2.1 下拉只在「项目数组非空」时创建

`panel/main.ts:1198`

```ts
if (projects.length > 0) { /* 才 append <select> */ }
directory.append(input);   // 文本框永远在
```

### 2.2 取项目是「一次性、失败即空、且不再重试」

`panel/main.ts:991-1000`

```ts
const ensureProjects = async (): Promise<void> => {
  if (projectsLoaded) return;
  projectsLoaded = true;                                  // ← 先置位
  try { projects = (await host.listProjects()).projects; }
  catch { projects = []; }                                // ← 失败与「真的没有」同形
  render();
};
```

调用点只有 `openHandoff`（`main.ts:1007`）。

### 2.3 快照本来就带 state，面板把它丢了

`packages/ui/src/lib/guests/workspace.ts:88-93`

```ts
const state = projects.serverSnapshotFailed ? 'error'
            : projects.hasServerSnapshot ? 'ready' : 'loading';
const catalogue = projects.hasServerSnapshot ? projects.projects.map(...) : [];
return { kind: 'projects', state, projects: catalogue };
```

三种 state 在面板里被压成同一个空数组：

| state | 实际含义 | 面板现在的表现 |
|---|---|---|
| `loading` | 项目快照还没到，`catalogue` 必然为空 | 不画下拉，且 `projectsLoaded=true` 永不重试 |
| `error` | 读取失败 | 同上，无提示 |
| `ready` + 空 | 这台机器真的没有项目 | 同上，无提示 |

**最常见的触发路径**：面板刚打开，项目快照还在 `loading` → 取到空 → 不画下拉 → 之后无论等多久都不会再取。
所以它是时序问题，与 web / desktop 无关，重启面板可能就出现了——但不是每次。

## 3 改法

### 3.1 订阅代替一次性取

面板启动时订阅一次，`state` 与 `projects` 一起保存：

```ts
// 面板启动
host.onProjects((snapshot) => {
  projectsState = snapshot.state;      // 'loading' | 'ready' | 'error'
  projects = snapshot.projects;
  render();
});
```

- 删除 `ensureProjects`、`projectsLoaded`、`openHandoff` 里的 `void ensureProjects()`（`main.ts:1007`）。
- 订阅在面板生命周期内保留，不写卸载逻辑（面板销毁即失效），与现有轮询同样的处理方式。
- 订阅失败（无 `sessions` 权限 / 宿主不支持）按 `error` 处理。

SDK 侧已有 `onProjects(listener, directory?)`（`packages/sdk/src/host.ts:773`、`packages/sdk/src/host.ts:104`），无需新增契约。

### 3.2 三种状态各有自己的呈现

| state | 对话框里「运行目录」下方 |
|---|---|
| `loading` | 不提示（通常几十毫秒内就过去）；下拉暂不画 |
| `error` | 一行中性提示：`项目列表读取失败，直接填路径也能接手` |
| `ready` 且有项目 | 照旧画下拉 |
| `ready` 且为空 | 一行提示：`这台机器还没有已注册项目，直接填路径` |

提示必须是中性语气的 `.m` 级说明行，不占按钮样式。

### 3.3 候选目录：项目 ∪ 用过的目录

新增纯函数（放 `panel/tasks.ts` 或 `panel/model.ts`，二者都是纯逻辑，便于单测）：

```ts
type DirectoryCandidate = { directory: string; label: string; source: 'project' | 'task' };

directoryCandidates(input: {
  projects: { name: string; directory: string }[];
  tasks: TaskItem[];          // 待办 + 运行中 + 已完成，全部传进来
  current: string;            // 已填的目录
}): DirectoryCandidate[]
```

规则：
- 任务来源取 `task.directory`（`panel/tasks.ts:18` 已有该字段，`string | null`）。
- 按目录去重（Windows 下大小写与分隔符不算差异，复用现有归一化工具；没有就 `toLowerCase()` + 反斜杠归一）。
- 顺序：已注册项目在前（保持宿主给的顺序），任务历史在后（按任务最近活动时间倒序）。
- 当前已填的目录若不在候选里，**不加**——它已经显示在文本框里，重复一行没有意义。
- `label`：项目用 `项目名 — 路径`（与现在 `main.ts:1207` 一致）；任务历史用 `路径（上次用过）`。

下拉里的 `<option>` 由「候选」生成，而不是只由 `projects` 生成；其余交互（`change` → 写 `handoffChoice.directory`、`directoryStatus: 'unknown'` → `render()`）不变。

### 3.4 不变的部分

- 文本框永远是主输入，候选只是快捷方式。
- `submitBlock` 的 `no-directory` / `directory-missing` 判据不变（`panel/handoff.ts:85-89`）。
- 不做目录存在性校验（`handoff.ts` 现在也不做，由引擎 create 失败兜底）。

## 4 验收（必须逐条给出证据）

1. **时序**：把项目快照卡在 `loading`（或在慢机器上冷启动立刻点「接单」），对话框保持打开，快照到达后**下拉自动出现**，不需要关掉重开。
   证据：录屏或控制台日志（`state` 从 loading → ready）。
2. **无项目**：在没有任何项目的机器上打开对话框 → 出现「这台机器还没有已注册项目，直接填路径」，且文本框可提交。
3. **读取失败**：断掉 `/api/guests/...`（或模拟 reject）→ 出现「项目列表读取失败…」，文本框可提交。
4. **历史目录**：用 `D:\cq\work\code\testCode\t5` 完成过一条任务 → 新任务的候选里出现「…t5（上次用过）」，即使它不在项目列表里。
5. **原流程不回退**：手输路径接手成功一次（建会话 → bind → 首轮送达），与修复前一致。
6. **中英双语**：切英文后三条新提示与候选标签都是英文。
7. `bun test packages/extensions/xuangene` 全绿（现有 235 条基线不能少）。

## 5 明确不做

- **模型下拉**：宿主没有 `listModels`（`packages/sdk/src/host.ts` 只有 `generate({ model })`）。再加控件只能造假选项。保持交付说明第 1 条。
- **目录浏览器**：宿主不提供目录列举能力，候选只能来自「已注册项目 + 用过的目录」。
- 不动 `packages/ui`、`packages/sdk`、`session-work/state.js`。

## 6 风险

- 订阅回调里调 `render()` 会重绘整个面板；对话框正在输入时重绘会**丢焦点**吗？现有 `render()` 已经是全量重绘且在轮询里用着，输入中也会触发——需要实测一次「边打字边来快照」不丢焦点。丢的话，把候选更新改成只重建下拉节点。
- `onProjects` 需要 `sessions` 权限（清单已声明 `["sessions","prompt"]`，`package.json`）。若用户机器上未批准，会走到 `error` 分支，属预期。
