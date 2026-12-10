import type { WikiFolder, WikiPageDetail, WikiPageSummary, WikiSpace } from '../shared/types.ts';

export interface FolderTreeNode {
  folder: WikiFolder;
  children: FolderTreeNode[];
  pages: WikiPageSummary[];
  totalPages: number;
}

export interface SpaceTreeModel {
  roots: FolderTreeNode[];
  rootPages: WikiPageSummary[];
}

export function buildSpaceTree(
  folders: readonly WikiFolder[],
  pages: readonly WikiPageSummary[],
): SpaceTreeModel {
  const byId = new Map<string, FolderTreeNode>();
  for (const folder of folders) {
    byId.set(folder.id, { folder, children: [], pages: [], totalPages: 0 });
  }

  const roots: FolderTreeNode[] = [];
  for (const node of byId.values()) {
    const parentId = node.folder.parentId;
    if (parentId && byId.has(parentId) && parentId !== node.folder.id) {
      byId.get(parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const rootPages: WikiPageSummary[] = [];
  for (const page of pages) {
    const target = page.folderId ? byId.get(page.folderId) : undefined;
    if (target) {
      target.pages.push(page);
    } else {
      rootPages.push(page);
    }
  }

  const sortAndCount = (nodes: FolderTreeNode[]): number => {
    nodes.sort((a, b) => a.folder.name.localeCompare(b.folder.name));
    let sum = 0;
    for (const node of nodes) {
      node.pages.sort((a, b) => a.title.localeCompare(b.title));
      const childTotal = sortAndCount(node.children);
      node.totalPages = node.pages.length + childTotal;
      sum += node.totalPages;
    }
    return sum;
  };
  sortAndCount(roots);
  rootPages.sort((a, b) => a.title.localeCompare(b.title));

  return { roots, rootPages };
}

export function buildSpaceWebUrl(webOrigin: string, spaceId?: string | null): string {
  const base = webOrigin.replace(/\/+$/, '');
  return spaceId ? `${base}/spaces/${encodeURIComponent(spaceId)}` : base;
}

export function buildPageWebUrl(webOrigin: string, spaceId: string, pageId: string): string {
  const base = webOrigin.replace(/\/+$/, '');
  return `${base}/spaces/${encodeURIComponent(spaceId)}/pages/${encodeURIComponent(pageId)}`;
}

export function buildReviewWebUrl(webOrigin: string, spaceId: string, changeSetId?: string | null): string {
  const base = webOrigin.replace(/\/+$/, '');
  if (changeSetId) {
    return `${base}/spaces/${encodeURIComponent(spaceId)}/reviews/${encodeURIComponent(changeSetId)}`;
  }
  return `${base}/spaces/${encodeURIComponent(spaceId)}/reviews`;
}

export function buildDiscussPagePrompt(page: WikiPageDetail, space: WikiSpace | null, lang: 'zh' | 'en'): string {
  const spaceLabel = space ? `${space.name} (${space.id})` : page.spaceId;
  if (lang === 'en') {
    return [
      `Please read and discuss the AgentWiki page "${page.title}".`,
      `- Space: ${spaceLabel}`,
      `- Page ID: ${page.id}`,
      'Use `wiki_get_page` if you need full provenance and latest updates.',
    ].join('\n');
  }
  return [
    `请结合 AgentWiki 文档《${page.title}》进行讨论：`,
    `- 所属空间：${spaceLabel}`,
    `- 页面 ID：${page.id}`,
    '如需查看最新正文或来源依据，请通过 `wiki_get_page` 读取。',
  ].join('\n');
}

export function buildProjectSyncPrompt(directory: string, space: WikiSpace, lang: 'zh' | 'en'): string {
  if (lang === 'en') {
    return [
      `Please sync the current local project to AgentWiki using the \`agentwiki\` MCP gateway:`,
      `- Local path: \`${directory}\``,
      `- Target Space: ${space.name} (\`${space.id}\`)`,
      'Follow the two-step confirmation protocol strictly:',
      '1. Call `local_scan_sources` with `analysisMode: "standard"` first, show the scan plan and `localScanPlanHash`, and wait for my confirmation.',
      '2. Only after I confirm, call `knowledge_prepare` to build a Preview, show added/updated/deleted items and `previewHash`, and ask separately before calling `knowledge_confirm_and_sync`.',
    ].join('\n');
  }
  return [
    '请使用 `agentwiki` MCP 网关将当前本地项目同步到 AgentWiki：',
    `- 本地路径：\`${directory}\``,
    `- 目标空间：${space.name}（\`${space.id}\`）`,
    '请严格遵守两步确认流程：',
    '1. 先调用 `local_scan_sources`（`analysisMode: "standard"`），向我展示扫描计划与 `localScanPlanHash`，等待我明确确认。',
    '2. 确认后再调用 `knowledge_prepare` 生成 Preview，展示新增/更新/删除项和 `previewHash`，并单独询问我是否同步，确认后再执行 `knowledge_confirm_and_sync`。',
  ].join('\n');
}
