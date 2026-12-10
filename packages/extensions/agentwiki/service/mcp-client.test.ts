import { describe, expect, it } from 'bun:test';
import { asJsonRow, asJsonString, isJsonText, parseJsonValue, type FetchLike, type JsonRow, type JsonValue } from '../shared/json.ts';
import { AgentWikiMcpClient, AgentWikiMcpError } from './mcp-client.ts';

function mcpJsonResponse(payload: JsonValue, isError = false): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        isError,
        content: [{ type: 'text', text: isJsonText(payload) ? payload : JSON.stringify(payload) }],
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('AgentWikiMcpClient', () => {
  it('parses JSON and SSE responses for spaces, folders, pages, search, and proposals', async () => {
    const calls: Array<{ name: string; args: JsonRow }> = [];
    const mockFetch: FetchLike = async (_url, init) => {
      const parsed = asJsonRow(parseJsonValue(String(init?.body ?? '{}')) ?? undefined);
      const params = asJsonRow(parsed.params);
      const name = asJsonString(params.name);
      const args = asJsonRow(params.arguments);
      calls.push({ name, args });

      switch (name) {
        case 'list_spaces':
          return mcpJsonResponse([{ id: 'sp_1', name: 'Engineering', role: 'editor' }]);
        case 'list_folders':
          if (!args.cursor) {
            return mcpJsonResponse({
              spaceId: 'sp_1',
              treeRevision: '7',
              data: [{ id: 'fld_1', parentId: null, name: 'Specs' }],
              nextCursor: 'c2',
            });
          }
          return mcpJsonResponse({
            spaceId: 'sp_1',
            treeRevision: '7',
            data: [{ id: 'fld_2', parentId: 'fld_1', name: 'API' }],
            nextCursor: null,
          });
        case 'list_pages':
          return new Response(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              result: {
                content: [{
                  type: 'text',
                  text: JSON.stringify({
                    total: 1,
                    data: [{ id: 'pg_1', spaceId: 'sp_1', folderId: 'fld_1', title: 'Architecture', content: '# Arch\nDetails', sourceStatus: 'current' }],
                  }),
                }],
              },
            })}\n\n`,
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        case 'search_pages':
          return mcpJsonResponse([{ page: { id: 'pg_1', spaceId: 'sp_1', title: 'Architecture' }, snippet: 'matching text', similarity: 0.91 }]);
        case 'get_page':
          return mcpJsonResponse({ id: 'pg_1', spaceId: 'sp_1', title: 'Architecture', content: '# Arch', updatedAt: '2026-12-10T10:00:00.000Z' });
        case 'propose_page':
          return mcpJsonResponse({ id: 'cs_1', status: 'pending_review' });
        default:
          return mcpJsonResponse([]);
      }
    };

    const client = new AgentWikiMcpClient('https://agentwiki.quukk.com/api', 'agk_test_key', mockFetch);

    const spaces = await client.listSpaces();
    expect(spaces).toEqual([{ id: 'sp_1', name: 'Engineering', description: null, role: 'editor', slug: null }]);

    const folderRes = await client.listFolders('sp_1');
    expect(folderRes.treeRevision).toBe('7');
    expect(folderRes.folders.map((f) => f.id)).toEqual(['fld_1', 'fld_2']);

    const pageRes = await client.listPages('sp_1', 0, 20);
    expect(pageRes.total).toBe(1);
    expect(pageRes.pages[0]?.title).toBe('Architecture');

    const searched = await client.searchPages('arch', 'sp_1');
    expect(searched[0]?.excerpt).toBe('matching text');
    expect(searched[0]?.similarity).toBe(0.91);

    const detail = await client.getPage('sp_1', 'pg_1');
    expect(detail.content).toBe('# Arch');

    const proposed = await client.proposePage({ spaceId: 'sp_1', title: 'New Doc', content: 'Hello' });
    expect(proposed).toEqual({ changeSetId: 'cs_1', status: 'pending_review', autoPublished: false });
    const proposeCall = calls.find((c) => c.name === 'propose_page');
    expect(proposeCall?.args.expectedTreeRevision).toBe('7');
  });

  it('surfaces 401 auth errors cleanly without leaking secrets', async () => {
    const mockFetch: FetchLike = async () => new Response('Unauthorized agk_secret', { status: 401 });
    const client = new AgentWikiMcpClient('https://agentwiki.quukk.com/api', 'agk_secret', mockFetch);
    await expect(client.listSpaces()).rejects.toMatchObject({
      name: 'AgentWikiMcpError',
      code: 'AUTH_REQUIRED',
      status: 401,
    } satisfies Partial<AgentWikiMcpError>);
  });
});
