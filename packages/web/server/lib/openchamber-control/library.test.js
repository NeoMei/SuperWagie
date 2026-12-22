import { describe, expect, it } from 'vitest';
import { createLibraryActions } from './library.js';

const createRuntime = (overrides = {}) => ({
  readLibraries: async () => [{ id: 'l1', name: 'Docs', slug: 'docs' }],
  isReady: () => true,
  search: async (input) => ({
    query: input.query,
    documents: [{ path: '/a/b.md', title: 'b.md', relPath: 'b.md', libraryId: 'l1', matched: 'name' }],
    passages: [
      {
        path: '/a/b.md',
        title: 'b.md',
        content: 'x'.repeat(700),
        startAt: 0,
        endAt: 700,
        score: 1,
        chunkIndex: 0,
      },
    ],
  }),
  findDocument: async ({ id, path }) => (path === '/missing.md' ? null : { id: id ?? 'd1', absPath: path ?? '/a/b.md', relPath: 'b.md' }),
  readContent: async (id) => ({ documentId: id, content: 'indexed text', truncated: false }),
  ...overrides,
});

describe('library agent actions', () => {
  it('compacts search results and keeps the absolute path', async () => {
    const actions = createLibraryActions({ runtime: createRuntime() });
    const result = await actions.execute('library.search', { query: '收益法' });

    expect(result.documents[0]).toEqual({ path: '/a/b.md', title: 'b.md', relPath: 'b.md', libraryId: 'l1' });
    expect(result.passages[0].content).toHaveLength(601);
    expect(result.passages[0].content.endsWith('…')).toBe(true);
  });

  it('filters out legacy conversation-memory records from search and read', async () => {
    const hit = { documentId: 'm1', managedBy: 'conversation-memory', path: '/memory.md', title: 'Build', relPath: 'memory.md', libraryId: 'memory', content: 'Run the build', startAt: 0, endAt: 13 };
    const actions = createLibraryActions({
      runtime: createRuntime({
        search: async () => ({ query: 'build', documents: [hit], passages: [hit] }),
        findDocument: async () => ({ id: 'm1', managedBy: 'conversation-memory', absPath: '/memory.md', relPath: 'memory.md' }),
      }),
    });
    const searched = await actions.execute('library.search', { query: 'build' }, '/project');
    expect(searched.documents).toEqual([]);
    expect(searched.passages).toEqual([]);
    await expect(actions.execute('library.read', { documentId: 'm1' }, '/project')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('reports degraded document availability without leaking backend errors', async () => {
    const actions = createLibraryActions({
      runtime: createRuntime({ search: async () => { throw new Error('private document backend error'); } }),
    });
    const result = await actions.execute('library.search', { query: 'architecture' }, '/work/a');
    expect(result).toEqual({
      query: 'architecture',
      documents: [],
      passages: [],
      availability: { state: 'unavailable', reason: 'document_retrieval_unavailable' },
    });
  });

  it('resolves a library by name and rejects an unknown one', async () => {
    const calls = [];
    const actions = createLibraryActions({
      runtime: createRuntime({
        search: async (input) => {
          calls.push(input);
          return { query: input.query, documents: [], passages: [] };
        },
      }),
    });

    await actions.execute('library.search', { query: 'x', library: 'Docs' });
    expect(calls[0].libraryId).toBe('l1');

    await expect(actions.execute('library.search', { query: 'x', library: 'Other' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('reads a document by path', async () => {
    const actions = createLibraryActions({ runtime: createRuntime() });
    await expect(actions.execute('library.read', { path: '/a/b.md' })).resolves.toMatchObject({
      path: '/a/b.md',
      content: 'indexed text',
      truncated: false,
    });
  });

  it('rejects a read without a document, an unknown path, or removed actions', async () => {
    const actions = createLibraryActions({ runtime: createRuntime() });
    await expect(actions.execute('library.read', {})).rejects.toMatchObject({ statusCode: 400 });
    await expect(actions.execute('library.read', { path: '/missing.md' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(actions.execute('library.inspect', {})).rejects.toMatchObject({ statusCode: 400 });
    await expect(actions.execute('library.status', {})).rejects.toMatchObject({ statusCode: 400 });
  });

  it('refuses document content when the backend is not ready and refuses every action when the tool is off', async () => {
    const down = createLibraryActions({ runtime: createRuntime({ isReady: () => false }) });
    await expect(down.execute('library.read', { documentId: 'd1' })).rejects.toMatchObject({ statusCode: 503 });

    const off = createLibraryActions({ runtime: createRuntime(), isEnabled: async () => false });
    await expect(off.execute('library.search', { query: 'x' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('requires a query', async () => {
    const actions = createLibraryActions({ runtime: createRuntime() });
    await expect(actions.execute('library.search', {})).rejects.toMatchObject({ statusCode: 400 });
  });
});

it('rechecks the current native tool owner after asynchronous search execution', async () => {
  let calls = 0;
  const actions = createLibraryActions({
    resolveProjectId: async () => 'project',
    runtime: createRuntime({
      managedAgentExecution: async () => {
        calls += 1;
        if (calls > 1) throw new Error('actor changed');
        return { identity: 'fixture' };
      },
    }),
  });
  await expect(actions.execute('library.search', { action: 'library.search', query: 'needle' }, '/project', { contextSessionId: 'session', contextCallId: 'call' })).rejects.toThrow('actor changed');
});
