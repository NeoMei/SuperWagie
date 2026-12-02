# 对 v1 评审的核实与修订

日期：2026-12-01
输入：`docs/specs/2026-12-01-xuangene-collab-v1-review.md`（宋万）
结论：**4 条 P0 成立，1 条不成立，1 条要换实现方式**；v1 任务书需修订后再实施。

---

## 1. 我核过的（附证据）

### 1.1 成立：缺 `sessions` / `prompt` 授权

`packages/extensions/xuangene/package.json` 的 `contributes` 只有 `panel` 和 `service`，没有 `capabilities`。
对照另外两个内置扩展：

```
creation    "capabilities": ["files", "prompt", "sessions"]
workbench   "capabilities": ["files", "sessions", "prompt"]
```

没有授权，panel 调建会话 / 发消息的 guest API 会直接 `NOT_GRANTED`。**必须在 v1 里加。**

### 1.2 不成立：`不批会停用现有面板`

`packages/web/server/lib/guests/builtins.test.js`：

```
L69  expect([...guest.capabilities.granted].sort()).toEqual([...guest.capabilities.requested].sort());
L80  await api.put(`/api/guests/${id}/capabilities`).send({ granted: [] }).expect(400, { error: 'bundled' });
```

内置扩展（bundled）的 `granted` 恒等于 `requested`，且不允许被改成空——
也就是说**声明即授予，不存在「用户不批」这一步**，更不会停用面板。

这条要纠正：把它写进风险会让人以为要设计一个同意流程，凭空多出一块活儿。

### 1.3 成立：`StartSessionRequest` 没有 `directory`

`packages/sdk/src/contract.ts`：

```
export type StartSessionRequest = AttachIssueRequest & {
  projectId?: string;
  worktree?: GuestSessionWorktree;
  navigation?: 'preserve' | 'open';
};
```

### 1.4 但服务端**已经支持**任意目录

`packages/web/server/lib/openchamber-sessions/routes.js` 的 `resolveRequestedDirectory`：

```
payload.projectId -> 从 settings.projects 找项目路径
否则 payload.directory -> validateDirectoryPath() 校验后直接用
   （若该目录属于某个项目, 顺带回填 projectId）
```

所以缺的只是「把这个字段从 guest 请求传到这条路由」，服务端的目录解析、校验、项目回填都是现成的。
**这条比评审里说的轻**：不是「没有目录能力」，是「没接上」。

### 1.5 成立：控制面 API 不该是解法

`/api/openchamber/control` 的 `session.create` 确实支持 `directory` / `model` / `agent` / `variant` / `prompt`，
看着像一条捷径。但：

```
它没有 route 级鉴权（靠 loopback + isNetworkAccessBlocked）
扩展 service 是拿 SERVICE_TOKEN 的沙箱子进程, 只知道自己的监听端口, 不知道主服务地址
```

让 guest service 反过来调这个内部路由 = 开一个新的信任边界，为了省一个字段不值得。**这条排除。**

### 1.6 成立：`OPENCHAMBER_DATA_DIR` 不在 service 环境里

`service-registry.js` 只注入 `OPENCHAMBER_SERVICE_TOKEN`；service 是监听方，不是调用方。
所以「失败原因存 `OPENCHAMBER_DATA_DIR` 下的文件」这条路径不成立。

**换成 guest 的 `deviceStorage`**（`features.deviceStorage`，host 落盘、跨会话保留），
它不是我原先排斥的 localStorage——那是 iframe 自己的存储，这个是宿主提供的。

### 1.7 部分成立：`taskId` 没有写入路径

guest API 没有「给会话写 metadata」的入口。所以要排除任务会话出「进行中」，
必须由 host 在建会话时把标记写进去。

做法：`StartSessionRequest` 增加 `metadata`（只允许 `openchamber` 命名空间下的小对象），
建会话的路由把它合并进 session metadata。比「让扩展自己写」少一个信任边界。

---

## 2. 由此产生的 v1 契约变更（三条，都不大）

```
1  packages/extensions/xuangene/package.json
   + "capabilities": ["sessions", "prompt"]

2  StartSessionRequest
   + directory?: string          // 已有服务端解析，只差透传
   + metadata?: { openchamber?: Record<string, JsonValue> }   // 写 taskId 用

3  失败原因存储
   deviceStorage（guest 能力，host 落盘），不写 OPENCHAMBER_DATA_DIR
```

`@openchamber/sdk` 需要按仓库约定 bump 一个版本。

---

## 3. 修订后的实施顺序

评审建议「第 6 步先做」是对的——它是一行判断加回归，先落一个能验证的改动。

```
6  openPatch 排除（需要 2 的 metadata 先到位, 否则没得排除）
5  建会话：+ directory / + metadata / 模型参数化 + 回读
3  面板三分区（视图与状态机今天就能写，数据层等 CLI）
4  接手对话框（同上；claim 时机不变）
1  数据层封装（等 golden 样本再写解析）
2  失败原因落盘（deviceStorage）
7  首轮与补发
8  文案与视觉 + check:changed
```

评审说「把等 CLI 换成等接口决定」——同意。现在的接口决定就是上面第 2 条那三个字段。

---

## 4. 需要宋万复核的三点

1. 内置扩展 capability 声明即授予（`builtins.test.js` L69/L80）——我读对了吗？
2. `resolveRequestedDirectory` 已支持裸 `directory`——`startGuestSession` 那条链路是没传，还是传了被丢？
3. 用 `deviceStorage` 存失败原因，容量与生命周期对你够用吗（会不会随扩展卸载被清）？

---

## 5. 不采纳的

- 用 `/api/openchamber/control` 从 service 建会话（见 1.5，扩大信任边界）
- 给「放回待办 / 重发首轮」降级成不做——它们对应 `bind --session ''` 与向指定会话 `prompt`，
  两条能力都有，只是要接上。若复核后发现接不上，再退回只显示。

---

## 6. 第二轮复核后的最终结论（2026-12-01）

### 6.1 我读错的：`directory` 不是「只差透传」

`start-session.ts:324`：

```
let directory = args.request.projectId ? project?.path ?? null : args.directory;
```

`args.request.directory` **根本没被读**——目录只来自 frame 的 `args.directory`。
加上 wire schema（`protocol.ts` z.object strip）、`contract.ts` 的 clamp，一共 4 处机械改动。
第 5 步的估时要按 4 处算，不按 1 个字段算。

### 6.2 成立且我之前说反的：首轮模型

`start-session.ts:344`：

```
const sendSelection = captureDefaultSendSelection();
L445  sendFirstMessage(sessionId, directory, text) -> sendGuestFirstMessage(..., sendSelection)
```

建会话用的模型与首轮发送用的 selection 是两套值。**只加建会话回读会假绿**：
回读显示模型对了，首轮却已经切回默认。回读必须覆盖到首轮发送所用的 selection。

### 6.3 成立：`重发首轮`做不了

`PromptRequest = { text, send? }`，没有 `sessionId`。
guest 只能 prompt 当前会话，无法向指定会话补发。

v1 降级：**不做「重发首轮」按钮**，只留「打开会话」+ 一行说明
`首轮未送达，打开会话后手动发起`。等有了定向 prompt 再说——比放一个点了没反应的按钮好。

### 6.4 不成立：`放回待办`仍可做

它走的是 CLI `xuangene task bind <id> --session ''`，service 有 `exec` 权限，与 guest 能力无关。
所以「放回待办」保留，「重发首轮」降级，两者分开处理。

### 6.5 采纳的收紧：metadata 只收 `xuangene.*`

`metadata.openchamber` 下已有 `work` / `reviewOffer` 由宿主维护。
guest 可写整个 `openchamber` 就等于能改 `work.state`，直接绕开「任务会话不进进行中」的规则。
**只接受 `metadata.openchamber.xuangene.*`，其它键一律丢弃并记日志。**

### 6.6 顺序（最终）

```
6  openPatch 排除（单测构造 metadata 即可，不依赖写入路径）
2  panel 存储（deviceStorage，按 fail:<taskId> 分 key，不用单个 map）
5  建会话（4 处透传 + 首轮 selection + 回读）
3  面板三分区
4  接手对话框
1  数据层（等 golden）
7  首轮提示词（去掉「重发首轮」按钮）
8  文案视觉 + check:changed
```

