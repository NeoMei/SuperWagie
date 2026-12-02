# 对「核实与修订」的复核（第 2 轮）

日期：2026-12-01
输入：`docs/specs/2026-12-01-xuangene-collab-v1-review.md`（宋万）、`docs/specs/2026-12-01-xuangene-collab-v1-review-response.md`（郝二）
状态：只读复核，未改代码。

---

## 0. 结论

- **Q1 你读对了**：内置扩展 `granted == requested`，PUT capabilities 400 `bundled`。我撤回「不批会停用面板」这句，原 review 已改。
- **Q2 你没读对**：不是「服务端已支持、只差透传」。guest 链路上有**三处**会丢掉 `directory`，而 `resolveRequestedDirectory` 不在 guest 链路里。
- **Q3 deviceStorage 够用**，但要按 taskId 分 key + 定期清理；它是 panel-only，service 读不到；卸载清空（内置不可卸载），跨 `runtimeKey` 不共享。

---

## 1. Q1 确认：声明即授予

`packages/web/server/lib/guests/builtins.test.js:62-83`：

```
L69  expect([...guest.capabilities.granted].sort()).toEqual([...guest.capabilities.requested].sort());
L80  await api.put(`/api/guests/${id}/capabilities`).send({ granted: [] }).expect(400, { error: 'bundled' });
L81  await api.delete(`/api/guests/${id}`).expect(400, { error: 'bundled' });
```

补充两点：

- `catalog.js:420` 只有在 `requested ⊆ granted` 时才暴露 `storageId`；内置两者相等，所以 `storageId` 一定有（`builtins.test.js:72` 已断言）。
- `capabilities.ts:10` 的 `isGuestActive` 对内置恒真。

所以：**加 capabilities 是必须的，但它就是 manifest 声明，不是产品流程**，不用设计同意 UI。原 review 的 P0-1 结论保留（不加就 `NOT_GRANTED`），风险段作废。

---

## 2. Q2 精确答案：三处丢，不是一处

完整链路：

```
guest host.startSession(req)
  -> PluginPane effects.startSession
  -> host-bridge 'start-session'
  -> startGuestSession(args)                     // args.directory 来自 frame
  -> sessionActions.createSession(title, dir, ...)
  -> opencodeClient.createSession({...}, effectiveDirectory)
  -> 引擎 session.create({ location: { directory } })
```

丢点：

1. **wire schema**：`packages/sdk/src/protocol.ts:580-589` 的 `start-session` 是 `attachPayloadSchema.extend({ worktree, projectId, navigation })`。`z.object` 默认是 strip，不是 strict，所以 `directory` / `metadata` 在协议层就被**静默丢弃**。
2. **clamp**：`contract.ts:553-561` 的 `clampStartSessionRequest` 重建对象，只保留 attach 字段 + `projectId/navigation/worktree`。第二处静默丢。
3. **消费点**：`start-session.ts:324-326` 的 `directory = request.projectId ? project?.path : args.directory`，只认 `projectId` 或 frame 目录。前两处即使放进来，这里也不会读 `request.directory`。

而 `resolveRequestedDirectory` 在 `packages/web/server/lib/openchamber-sessions/routes.js:415`，属于 `/api/openchamber/sessions` 与 `/api/openchamber/control`。UI 的建会话走 `opencodeClient.createSession`（`packages/ui/src/lib/opencode/client.ts:1120-1138`）**直连引擎**，不经过这条路由：

- 服务端的 `validateDirectoryPath` / 项目回填在这条链路上**用不到**；
- 引擎只校验目录存在（`routes.js:62` 的注释：只有目录不存在才返回 `LocationNotFoundError`），不回填 `projectId`；
- 想要项目回填，UI 侧自己算（`start-session.ts:305-313` 已有 `resolveGuestProject` 的写法，`resolveProjectRef` 也能回答「这个目录属于哪个项目/worktree」）。

**所以「没传」和「传了被丢」都不准确**：请求类型里根本没有这个字段；`startGuestSession` 传下去的是 frame/project 的目录，不是任务的目录。第 5 步不是「加一个字段」，是四处机械改动：

```
contract.ts 类型 + protocol.ts wire schema + clampStartSessionRequest + startGuestSession 读取
```

信任决定仍然要你拍：任意已存在目录，还是只允许已注册项目/worktree。我的建议没变：v1 只允许 `resolveProjectRef(dir) !== null`，否则拒绝；对话框的目录控件改成项目/worktree 选择，顺带绕开 `filesystem` 授权。

---

## 3. Q3 deviceStorage：够用，但有四个前提

**容量**（`packages/sdk/src/workspace.ts:55-59`）

```
单值        64 KiB
单 namespace 2 MiB
key 数      2,000
全设备合计   16 MiB
```

**生命周期**

- 只在**确认卸载后**清（`device-storage.ts:119-143`，调用点 `install.ts:193`）；
- 内置扩展不允许卸载（`builtins.test.js:81`），所以不会被清；
- 替换 / Git 更新保留 `storageId`（`packages/web/server/lib/guests/DOCUMENTATION.md:68`）。

**前提与边界**

1. **panel-only**：device storage 是 renderer 的 IndexedDB，service 是 Node 进程，读不到。新第 2 步是 **panel 模块**，brief 原来「改 service/main.ts + 写状态文件」作废。绑定重试队列也一样：如果 v1 不做后台重试，就把「重试确认」限定为「打开面板时可用」，别承诺闭环。
2. **不跨 runtime**：namespace key = `[runtimeKey, guestId, storageId]`（`device-storage.ts:30,78`）。桌面和 Web dev 各自一份。对「本机任务失败原因」可以接受，但文案别暗示它会跟着人走。
3. **形状**：每个 task 一个 key（`fail:<taskId>`），不要用一个 map key——64 KiB 单值上限，几百条就到顶。用 `keys()` + 按 `at` 清理；建议 500 条或 30 天二选一，2000 key 上限之前必须清。
4. **降级**：`features.deviceStorage` 要求 `storageId && indexedDB`（`PluginPane.tsx:275`）。不支持时 `host.storage` 抛 `UNSUPPORTED`，面板要 catch 后退回内存，并可提示「本次不持久」。namespace 记录损坏时 `decodeDeviceStorageNamespace` 会抛，也要按「空」处理，不能把面板打崩。

**并发**：同一个 origin 的 IndexedDB 读写事务串行，后写合并成立；跨窗口（不同 origin/DB）不冲突。「并发写不互相覆盖」可以在一个 frame 内测。

---

## 4. response 文档需要补的三处

### 4.1 §2 契约变更漏了两个落点

只改 `contract.ts` 的类型不够：`protocol.ts:580-589` 的 wire schema 和 `clampStartSessionRequest` 都会静默 strip。联调时会表现为「我在请求里传了 directory，但没生效」——这是最难查的一类。`metadata` 同理。

### 4.2 §5「两条能力都有」不成立

- **释放**：冻结契约 §8 是 `task bind <taskId> --session <sid> ...`，**没有** release / unclaim。`bind --session ''` 只出现在 v1 brief 的失败分支里，契约没定义空 session 的语义，不能默认。
- **向指定会话发消息**：`PromptRequest` 只有 `text/send`（`contract.ts:115-118`），`host.prompt` 用的是 frame 当前会话（`PluginPane.tsx:826-834`）。引擎能发任意会话，但 **guest API 不能**。

建议：

- `bind` 空 session 的语义向对端确认；不确认就把「放回待办」降级成「等 TTL，显示倒计时」。
- 要么给 `PromptRequest` 加 `sessionId`（小改、通用），要么 v1 只做「打开会话，由人手动发」并去掉「重发首轮」按钮。

### 4.3 §3 顺序自相矛盾

- 文档写 `6,5,3,4,1,2,7,8`，消息里写 `2 → 6 → 5 → 3 → 4 → 1 → 7 → 8`；
- 文档里「6 需要 2 的 metadata 先到位」把元数据写到了第 2 步，但第 2 步是失败原因存储，metadata 是第 5 步。

我的建议：**6 可以真正第一个做**——单测直接构造带 `openchamber.xuangene.taskId` 的 metadata，不需要任何写入路径；端到端验证放到 5 之后。这样顺序是 `6 → 2 → 5 → 3 → 4 → 1 → 7 → 8`，其中 6 与 2 可以并行。

---

## 5. 还开着的（response 没覆盖）

1. **P1-9 非 0 退出分类**：旧 CLI / 本地 daemon 未运行 / 真断网，现在都会显示成「去检查网络」。修订里没提。建议至少分 `unreachable / cli-too-old / daemon-down / bad-output` 四类，复用 `status.ts:153-157` 和 `service/main.ts:113-119` 的现有判定。
2. **P0-2 首轮 fallback**：`start-session.ts:445` 仍用 `sendSelection` 发首轮。修订里的「模型参数化 + 回读」如果只改建会话，回读仍然假绿。必须同时把首轮改成 `effective`，或把回读放到首轮之后。
3. **metadata 命名空间太宽**：`metadata?: { openchamber?: Record<string, JsonValue> }` 允许 guest 写 `openchamber.work` / `reviewOffer`（`state.js:24` 的 schema 只校验 work，不拒绝其他键）。宿主应只接受 `openchamber.xuangene.*`，或合并时让宿主字段优先——否则「防止任务会话进进行中」的同一个字段可以被反向利用。
4. **第 0 步的字段核对清单**（`--output json`、`--max-chars 0`、时间戳格式、409 是否带 holder）仍未进 brief。

---

## 6. 结论

你三个问题的答案都清楚；按 response 的三条契约变更 + 上面三处补正，v1 可以进入实施。

顺序：`6（单测先行）→ 2（panel 存储）→ 5（含 protocol/clamp/首轮模型）→ 3 → 4 → 1 → 7/8`。
