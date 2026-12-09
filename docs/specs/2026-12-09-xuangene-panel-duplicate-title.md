# 璇玑工作台面板标题重复：删除面板内层标题行

日期：2026-12-09
指派：犇马研发宋万
来源：用户截图（面板顶部「璇玑工作台」出现两次）

## 1. 结论

同一屏把同一个标题画了两遍，删掉**内层**那一条。属于纯删除，不新增任何文案、样式或配置。

## 2. 事实依据

宿主（OpenChamber）的 ContextPanel tab 头已经渲染了图标 + 标题 + 全屏 + 关闭：

```
packages/ui/src/components/layout/ContextPanel.tsx:1046-1051
  getTabIcon(activeTab, faviconByOrigin)      ← guest manifest 的 ✦ 图标
  getModeLabel(activeTab.mode, tabT)          ← 「璇玑工作台」
```

面板自己又画了一遍，图标是同一个星形 path：

```
packages/extensions/xuangene/panel/main.ts:1916-1918
  const head = el('div', 'head');
  head.append(icon(), el('h2', '', t('title')));
  panel.append(head);
```

宿主这一层在所有会显示该面板的桥上都有（ContextPanel、ContextSurfacePanes、GuestAttachDialog 预览、chat 的 work-status 段都自带图标与标题），所以内层标题不是任何位置的唯一标识，删掉不会出现「无名面板」。

## 3. 改动清单

| # | 文件 | 位置 | 动作 |
|---|------|------|------|
| 1 | `packages/extensions/xuangene/panel/main.ts` | `render()` 里 `1916-1918`（`const head` / `head.append` / `panel.append(head)`） | 三行全删 |
| 2 | 同上 | `icon()`（约 `182-193`） | 只被第 1 项引用，整个函数删除（不删会被 Knip 判死代码） |
| 3 | 同上 | CSS `.head{...}`、`.head h2{...}`（约 `45-46`） | 删 |
| 4 | 同上 | `@media (max-width:429px)` 内的 `.head{padding-bottom:8px}`、`.head h2{font-size:13px}`（约 `150-151`） | 删 |
| 5 | `packages/extensions/xuangene/panel/main.test.ts` | `751-753` 三条 `.head` / `.head .ver` 断言 | 删 |

**必须保留**：

- `t('title')` 这个 key —— `main.ts:1959` 的 `document.title = t('title')` 还在用，宿主标题也不读它。
- 测试第 754 行 `(card.textContent.match(/1\.1\.7/g) ?? []).length` —— 那才是版本号的真校验，别顺手删。

## 4. 验收标准

1. `bun test packages/extensions/xuangene/panel/main.test.ts` 全过（改前 53 pass）。
2. `bun run type-check` 无新增错误。
3. Knip / anti-slop 口径下无未使用导出（`icon()` 已删）。
4. 面板顶部直接是「璇玑 CLI」服务卡片，`padding` 仍为 `16px`，不要再调间距。
5. 无新增中英文文案；颜色仍只用 `--oc-*`。

## 5. 不做

- 不改宿主 ContextPanel 的标题栏。
- 不改「关联工作流」列表内容（两个草稿并列是平台侧数据，等璇玑补 `workflowStatus`）。
- 不动 `docs/` 下其它未提交文件。
