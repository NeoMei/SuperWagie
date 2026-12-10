import {
  asJsonArray,
  asJsonNullableString,
  asJsonNumber,
  asJsonRow,
  asJsonString,
  isJsonRow,
  isJsonText,
  parseJsonValue,
  type FetchLike,
  type JsonRow,
  type JsonValue,
} from '../shared/json.ts';
import { apiEndpoint, redactSecrets } from '../shared/protocol.ts';
import type {
  WikiFolder,
  WikiPageDetail,
  WikiPageSummary,
  WikiReviewItem,
  WikiSource,
  WikiSpace,
} from '../shared/types.ts';

export class AgentWikiMcpError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 502) {
    super(redactSecrets(message));
    this.name = 'AgentWikiMcpError';
    this.code = code;
    this.status = status;
  }
}

function parseSseJsonRow(raw: string): JsonRow | null {
  const lines = raw.split(/\r?\n/);
  const dataLines: string[] = [];
  let lastParsed: JsonRow | null = null;
  const flush = () => {
    if (dataLines.length === 0) return;
    const chunk = dataLines.join('\n').trim();
    dataLines.length = 0;
    if (!chunk || chunk === '[DONE]') return;
    const parsed = parseJsonValue(chunk);
    if (parsed && isJsonRow(parsed)) lastParsed = parsed;
  };
  for (const line of lines) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    } else if (line.trim() === '') {
      flush();
    }
  }
  flush();
  return lastParsed;
}

export class AgentWikiMcpClient {
  private reqId = 0;

  constructor(
    private readonly serverUrl: string,
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async callTool(name: string, args: JsonRow = {}, timeoutMs = 15_000): Promise<JsonValue | null> {
    this.reqId += 1;
    const url = apiEndpoint(this.serverUrl, '/mcp');
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: this.reqId,
      method: 'tools/call',
      params: { name, arguments: args },
    });

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new AgentWikiMcpError(
        isTimeout ? 'REMOTE_TIMEOUT' : 'REMOTE_UNAVAILABLE',
        isTimeout ? 'AgentWiki server timed out' : (error instanceof Error ? error.message : 'Unable to reach AgentWiki server'),
        504,
      );
    }

    if (response.status === 401) {
      throw new AgentWikiMcpError('AUTH_REQUIRED', 'AgentWiki credential is invalid or revoked', 401);
    }
    if (response.status === 403) {
      throw new AgentWikiMcpError('ACCESS_DENIED', 'AgentWiki denied permission for this operation', 403);
    }

    const rawText = await response.text().catch(() => '');
    if (!response.ok) {
      throw new AgentWikiMcpError('REMOTE_ERROR', `AgentWiki HTTP ${response.status}: ${rawText.slice(0, 300)}`, response.status);
    }

    const contentType = response.headers.get('content-type') ?? '';
    let rpc: JsonRow | null = null;
    if (contentType.includes('text/event-stream')) {
      rpc = parseSseJsonRow(rawText);
    } else {
      const parsed = parseJsonValue(rawText);
      rpc = parsed && isJsonRow(parsed) ? parsed : parseSseJsonRow(rawText);
    }
    if (!rpc) {
      throw new AgentWikiMcpError('INVALID_RESPONSE', 'AgentWiki returned an unreadable MCP response', 502);
    }
    if (isJsonRow(rpc.error)) {
      const errMsg = asJsonString(rpc.error.message) || `MCP error ${asJsonNumber(rpc.error.code) ?? ''}`;
      throw new AgentWikiMcpError('MCP_ERROR', errMsg, 400);
    }

    const resultRow = asJsonRow(rpc.result);
    const contentItems = asJsonArray(resultRow.content);
    let textContent = '';
    for (const item of contentItems) {
      if (!isJsonRow(item)) continue;
      if (asJsonString(item.type) === 'text' && isJsonText(item.text)) {
        textContent = item.text;
        break;
      }
    }
    if (resultRow.isError === true) {
      throw new AgentWikiMcpError('TOOL_ERROR', textContent || `Tool ${name} returned an error`, 400);
    }
    if (!textContent) return null;
    return parseJsonValue(textContent) ?? textContent;
  }

  async listSpaces(): Promise<WikiSpace[]> {
    const raw = await this.callTool('list_spaces', {});
    const list = Array.isArray(raw) ? raw : asJsonArray(asJsonRow(raw ?? undefined).data);
    const result: WikiSpace[] = [];
    for (const entry of list) {
      const row = asJsonRow(entry);
      const space = isJsonRow(row.space) ? row.space : row;
      const id = asJsonString(space.id) || asJsonString(row.spaceId);
      const name = asJsonString(space.name) || asJsonString(row.name) || id;
      if (!id) continue;
      result.push({
        id,
        name,
        description: asJsonNullableString(space.description),
        role: asJsonNullableString(row.role) ?? asJsonNullableString(space.role),
        slug: asJsonNullableString(space.slug),
      });
    }
    return result;
  }

  async listFolders(spaceId: string): Promise<{ treeRevision: string; folders: WikiFolder[] }> {
    const folders: WikiFolder[] = [];
    let cursor: string | undefined;
    let treeRevision = '0';
    for (let page = 0; page < 10; page += 1) {
      const args: JsonRow = { spaceId, take: 200 };
      if (cursor) args.cursor = cursor;
      const raw = await this.callTool('list_folders', args);
      const row = asJsonRow(raw ?? undefined);
      const rev = asJsonString(row.treeRevision);
      if (rev) treeRevision = rev;
      for (const entry of asJsonArray(row.data)) {
        const item = asJsonRow(entry);
        const id = asJsonString(item.id);
        if (!id) continue;
        folders.push({
          id,
          parentId: asJsonNullableString(item.parentId),
          name: asJsonString(item.name) || id,
          path: asJsonString(item.path) || undefined,
          createdAt: asJsonString(item.createdAt) || undefined,
          updatedAt: asJsonString(item.updatedAt) || undefined,
        });
      }
      const nextCursor = asJsonNullableString(row.nextCursor);
      if (!nextCursor) break;
      cursor = nextCursor;
    }
    return { treeRevision, folders };
  }

  async listPages(spaceId: string, skip = 0, take = 50): Promise<{ pages: WikiPageSummary[]; total: number | null }> {
    const raw = await this.callTool('list_pages', { spaceId, skip, take });
    const row = asJsonRow(raw ?? undefined);
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(row.data)
        ? row.data
        : Array.isArray(row.items)
          ? row.items
          : Array.isArray(row.pages)
            ? row.pages
            : [];
    const total = asJsonNumber(row.total);
    const pages: WikiPageSummary[] = [];
    for (const entry of list) {
      const summary = normalizePageSummary(entry, spaceId);
      if (summary) pages.push(summary);
    }
    return { pages, total };
  }

  async searchPages(query: string, spaceId?: string, limit = 20): Promise<WikiPageSummary[]> {
    const args: JsonRow = { query, limit };
    if (spaceId) args.spaceId = spaceId;
    const raw = await this.callTool('search_pages', args);
    const results: WikiPageSummary[] = [];
    for (const entry of asJsonArray(raw ?? undefined)) {
      const row = asJsonRow(entry);
      const pageValue = isJsonRow(row.page) ? row.page : row;
      const summary = normalizePageSummary(pageValue, spaceId || asJsonString(asJsonRow(pageValue).spaceId));
      if (!summary) continue;
      results.push({
        ...summary,
        excerpt: asJsonNullableString(row.snippet) ?? asJsonNullableString(row.excerpt) ?? summary.excerpt,
        similarity: asJsonNumber(row.similarity),
      });
    }
    return results;
  }

  async getPage(spaceId: string, pageId: string): Promise<WikiPageDetail> {
    const raw = await this.callTool('get_page', { spaceId, pageId });
    const row = asJsonRow(raw ?? undefined);
    const summary = normalizePageSummary(row, spaceId);
    if (!summary) {
      throw new AgentWikiMcpError('NOT_FOUND', 'Page not found', 404);
    }
    const rawSources = Array.isArray(row.sources) ? row.sources : asJsonArray(row.evidence);
    const sources: NonNullable<WikiPageDetail['sources']> = [];
    for (const item of rawSources) {
      const s = asJsonRow(item);
      sources.push({
        sourceId: asJsonString(s.sourceId) || asJsonString(s.id) || undefined,
        sourceVersionId: asJsonString(s.sourceVersionId) || undefined,
        name: asJsonString(s.name) || asJsonString(s.title) || undefined,
        status: asJsonString(s.status) || asJsonString(s.sourceStatus) || undefined,
        excerpt: asJsonString(s.excerpt) || asJsonString(s.quote) || undefined,
      });
    }
    const detail: WikiPageDetail = {
      ...summary,
      content: asJsonString(row.content),
      format: asJsonNullableString(row.format),
    };
    if (sources.length > 0) detail.sources = sources;
    return detail;
  }

  async proposePage(input: {
    spaceId: string;
    title: string;
    content: string;
    folderId?: string | null;
  }): Promise<{ changeSetId: string | null; status: string; autoPublished: boolean }> {
    const { treeRevision } = await this.listFolders(input.spaceId);
    const args: JsonRow = {
      spaceId: input.spaceId,
      title: input.title,
      content: input.content,
      expectedTreeRevision: treeRevision,
    };
    if (input.folderId !== undefined) args.folderId = input.folderId;
    const raw = await this.callTool('propose_page', args);
    const row = asJsonRow(raw ?? undefined);
    return {
      changeSetId: asJsonNullableString(row.id) ?? asJsonNullableString(row.changeSetId),
      status: asJsonString(row.status) || 'pending_review',
      autoPublished: row.autoPublished === true || row.status === 'published' || row.status === 'approved',
    };
  }

  async proposePageUpdate(input: {
    spaceId: string;
    pageId: string;
    expectedUpdatedAt: string;
    title?: string;
    content?: string;
    folderId?: string | null;
  }): Promise<{ changeSetId: string | null; status: string; autoPublished: boolean }> {
    const { treeRevision } = await this.listFolders(input.spaceId);
    const args: JsonRow = {
      spaceId: input.spaceId,
      pageId: input.pageId,
      expectedUpdatedAt: input.expectedUpdatedAt,
      expectedTreeRevision: treeRevision,
    };
    if (input.title !== undefined) args.title = input.title;
    if (input.content !== undefined) args.content = input.content;
    if (input.folderId !== undefined) args.folderId = input.folderId;
    const raw = await this.callTool('propose_page_update', args);
    const row = asJsonRow(raw ?? undefined);
    return {
      changeSetId: asJsonNullableString(row.id) ?? asJsonNullableString(row.changeSetId),
      status: asJsonString(row.status) || 'pending_review',
      autoPublished: row.autoPublished === true || row.status === 'published' || row.status === 'approved',
    };
  }

  async listSources(spaceId: string): Promise<WikiSource[]> {
    const raw = await this.callTool('list_sources', { spaceId });
    const list = Array.isArray(raw) ? raw : asJsonArray(asJsonRow(raw ?? undefined).data);
    const sources: WikiSource[] = [];
    for (const entry of list) {
      const row = asJsonRow(entry);
      const id = asJsonString(row.id);
      if (!id) continue;
      sources.push({
        id,
        name: asJsonString(row.name) || asJsonString(row.title) || id,
        type: asJsonString(row.type) || asJsonString(row.kind) || undefined,
        status: asJsonString(row.status) || undefined,
        updatedAt: asJsonNullableString(row.updatedAt),
        lastRunAt: asJsonNullableString(row.lastRunAt) ?? asJsonNullableString(row.lastSyncedAt),
      });
    }
    return sources;
  }

  async startSourceRun(spaceId: string, sourceId: string): Promise<{ runId: string | null; status: string }> {
    const raw = await this.callTool('start_source_run', { spaceId, sourceId });
    const row = asJsonRow(raw ?? undefined);
    return {
      runId: asJsonNullableString(row.id) ?? asJsonNullableString(row.runId),
      status: asJsonString(row.status) || 'queued',
    };
  }

  async listReviews(spaceId?: string): Promise<WikiReviewItem[]> {
    const args: JsonRow = {};
    if (spaceId) args.spaceId = spaceId;
    const raw = await this.callTool('list_reviews', args);
    const list = Array.isArray(raw) ? raw : asJsonArray(asJsonRow(raw ?? undefined).data);
    const reviews: WikiReviewItem[] = [];
    for (const entry of list) {
      const row = asJsonRow(entry);
      const id = asJsonString(row.id);
      if (!id) continue;
      const items = Array.isArray(row.items) ? row.items : null;
      const itemCount = items ? items.length : (asJsonNumber(row.itemCount) ?? undefined);
      reviews.push({
        id,
        spaceId: asJsonString(row.spaceId) || spaceId || undefined,
        status: asJsonString(row.status) || 'pending',
        summary: asJsonString(row.summary) || asJsonString(row.description) || undefined,
        title: asJsonString(row.title) || asJsonString(row.summary) || id,
        createdAt: asJsonNullableString(row.createdAt),
        updatedAt: asJsonNullableString(row.updatedAt),
        itemCount,
      });
    }
    return reviews;
  }
}

function normalizePageSummary(entry: JsonValue, fallbackSpaceId: string): WikiPageSummary | null {
  const row = asJsonRow(entry);
  const id = asJsonString(row.id);
  if (!id) return null;
  const content = asJsonString(row.content);
  const excerpt = asJsonNullableString(row.excerpt)
    ?? asJsonNullableString(row.summary)
    ?? (content ? content.replace(/\s+/g, ' ').trim().slice(0, 140) : null);
  return {
    id,
    spaceId: asJsonString(row.spaceId) || fallbackSpaceId,
    folderId: asJsonNullableString(row.folderId),
    title: asJsonString(row.title) || id,
    slug: asJsonNullableString(row.slug),
    excerpt,
    updatedAt: asJsonNullableString(row.updatedAt),
    createdAt: asJsonNullableString(row.createdAt),
    sourceStatus: asJsonNullableString(row.sourceStatus),
  };
}
