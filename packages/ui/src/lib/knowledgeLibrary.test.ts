import { expect, spyOn, test } from 'bun:test';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { listKnowledgeDocuments } from './knowledgeLibrary';

const row = (index: number) => ({
  id: String(index), libraryId: 'work & notes', relPath: index + '.md',
  absPath: '/work/' + index + '.md', state: index === 5000 ? 'failed' : 'ready', size: 4,
});

test('the document list includes failures beyond the first 5,000 and keeps the folder filter', async () => {
  const offsets: number[] = [];
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://library.test');
    expect(url.searchParams.get('libraryId')).toBe('work & notes');
    const offset = Number(url.searchParams.get('offset'));
    offsets.push(offset);
    const count = Math.min(Number(url.searchParams.get('limit')), 5001 - offset);
    return Response.json({ total: 5001, documents: Array.from({ length: count }, (_, i) => row(offset + i)) });
  });
  try {
    const documents = await listKnowledgeDocuments({ libraryId: 'work & notes' });
    expect(documents).toHaveLength(5001);
    expect(documents.at(-1)).toMatchObject({ id: '5000', state: 'failed' });
    expect(offsets).toEqual([0, 5000]);
  } finally {
    fetch.mockRestore();
  }
});

test('an incomplete or repeated document page cannot supply batch counts', async () => {
  for (const next of [
    { total: 2, documents: [] },
    { total: 2, documents: [row(0)] },
    { total: 3, documents: [row(1)] },
  ]) {
    let calls = 0;
    const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (++calls > 2) throw new Error('Unexpected additional request');
      return Response.json(calls === 1 ? { total: 2, documents: [row(0)] } : next);
    });
    try {
      await expect(listKnowledgeDocuments()).rejects.toMatchObject({ code: 'bad_response' });
      expect(calls).toBe(2);
    } finally {
      fetch.mockRestore();
    }
  }
});

test('cancellation stops a document read between pages', async () => {
  const controller = new AbortController();
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    controller.abort();
    return Response.json({ total: 2, documents: [row(0)] });
  });
  try {
    await expect(listKnowledgeDocuments({ signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

test('a directory change cannot mix document pages from different scopes', async () => {
  const { currentDirectory } = useDirectoryStore.getState();
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(async () => {
    useDirectoryStore.setState({ currentDirectory: '/different-library-scope' });
    return Response.json({ total: 2, documents: [row(0)] });
  });
  try {
    await expect(listKnowledgeDocuments()).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    useDirectoryStore.setState({ currentDirectory });
    fetch.mockRestore();
  }
});
