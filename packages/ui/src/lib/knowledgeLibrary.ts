import React from 'react';
import { create } from 'zustand';
import { z } from 'zod';

import { isVSCodeRuntime } from '@/lib/desktop';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { captureRuntimeInstance, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import type { ContextPanelMode } from '@/lib/surfaces/modes';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
const scopeHeaders = () => ({ 'X-OpenCode-Directory': encodeURIComponent(useDirectoryStore.getState().currentDirectory) });

// Local folders indexed by the embedded knowledge backend
// (packages/web/server/lib/knowledge-library). The server owns the backend and
// the ledger; this module only asks for status and sends the four commands the
// settings page offers.

const backendStateSchema = z.enum([
  'not-installed',
  'stopped',
  'starting',
  'running',
  'unavailable',
  'port-conflict',
]);

const librarySchema = z.object({
  id: z.string(),
  root: z.string(),
  name: z.string(),
  slug: z.string(),
  enabled: z.boolean().optional(),
  lastScanAt: z.number().nullable().optional(),
});

const documentStateSchema = z.enum(['pending', 'queued', 'parsing', 'ready', 'failed', 'skipped', 'missing']);

const documentSchema = z.object({
  id: z.string(),
  libraryId: z.string(),
  relPath: z.string(),
  absPath: z.string(),
  size: z.number(),
  state: documentStateSchema,
  parseStatus: z.string().nullable().optional(),
  productOcr: z.literal(true).optional(),
  lastError: z.object({ code: z.string(), message: z.string().optional() }).nullable().optional(),
});

const searchDocumentSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  path: z.string(),
  relPath: z.string(),
  libraryId: z.string(),
  fileType: z.string(),
  size: z.number(),
  parseStatus: z.string(),
  matched: z.string(),
});

const passageSchema = z.object({
  documentId: z.string(),
  title: z.string(),
  path: z.string(),
  relPath: z.string(),
  libraryId: z.string(),
  content: z.string(),
  score: z.number(),
  chunkIndex: z.number(),
  startAt: z.number(),
  endAt: z.number(),
});

const searchResultSchema = z.object({
  query: z.string(),
  documents: z.array(searchDocumentSchema),
  passages: z.array(passageSchema),
  availability: z.object({ state: z.literal('degraded'), reason: z.string() }).optional(),
});

const statsSchema = z.object({
  libraries: z.number(),
  files: z.number(),
  indexable: z.number(),
  skipped: z.number(),
});

const statusSchema = z.object({
  supported: z.boolean(),
  enabled: z.boolean(),
  provisioned: z.boolean(),
  keyConnected: z.boolean().optional(),
  keyManagedByAccount: z.boolean().optional(),
  backend: z.object({
    state: backendStateSchema,
    port: z.number(),
    error: z.string().nullable().optional(),
    logPath: z.string().nullable().optional(),
  }),
  error: z.string().nullable().optional(),
  wiki: z.object({
    supported: z.boolean(),
    enabled: z.boolean().nullable(),
    synthesisModelConfigured: z.boolean().optional(),
  }).optional(),
  stats: statsSchema.optional(),
  indexing: z.object({
    queued: z.number(),
    parsing: z.number(),
    ready: z.number(),
    failed: z.number(),
    skipped: z.number(),
    missing: z.number(),
  }).optional(),
});

export type KnowledgeLibraryLibrary = z.infer<typeof librarySchema>;
export type KnowledgeLibraryDocument = z.infer<typeof documentSchema>;
export type KnowledgeLibrarySearchResult = z.infer<typeof searchResultSchema>;
export type KnowledgeLibraryStatus = z.infer<typeof statusSchema>;

// Pausing stops new submissions. A parse already accepted by the worker can still finish.
export const isIndexingDocument = (state: KnowledgeLibraryDocument['state'], enabled: boolean) =>
  state === 'parsing' || (enabled && (state === 'pending' || state === 'queued'));

export const summarizeKnowledgeDocuments = (
  documents: readonly KnowledgeLibraryDocument[],
  libraries: readonly KnowledgeLibraryLibrary[],
) => {
  const enabledIds = new Set(libraries.filter((library) => library.enabled !== false).map((library) => library.id));
  const counts = {
    readyCount: 0, activeCount: 0, failedCount: 0, retryableCount: 0,
    skippedCount: 0, missingCount: 0, backfillCandidateCount: 0,
  };
  for (const document of documents) {
    const enabled = enabledIds.has(document.libraryId);
    if (isIndexingDocument(document.state, enabled)) counts.activeCount += 1;
    if (document.state === 'ready') counts.readyCount += 1;
    if (document.state === 'skipped') counts.skippedCount += 1;
    if (document.state === 'missing') counts.missingCount += 1;
    if (document.state === 'failed') {
      counts.failedCount += 1;
      if (enabled) counts.retryableCount += 1;
    }
    if (enabled && (document.state === 'ready' || document.state === 'failed')) counts.backfillCandidateCount += 1;
  }
  return counts;
};

/** The server's stable error code, so the page can name the failure. */
export class KnowledgeLibraryError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'KnowledgeLibraryError';
    this.code = code;
  }
}

const errorBodySchema = z.object({ error: z.string() });

const errorCodeOf = async (response: Response): Promise<string> => {
  try {
    const parsed = errorBodySchema.safeParse(await response.json());
    if (parsed.success) return parsed.data.error;
  } catch {
    /* not JSON */
  }
  return `http_${response.status}`;
};

type LibraryAvailabilityState = {
  available: boolean;
  setFromStatus: (status: KnowledgeLibraryStatus) => void;
  reset: () => void;
};

const useKnowledgeLibraryAvailabilityStore = create<LibraryAvailabilityState>((set) => ({
  available: false,
  setFromStatus: (status) => set({ available: Boolean(status.supported && (status.keyConnected ?? status.provisioned)) }),
  reset: () => set({ available: false }),
}));

const readStatus = async (response: Response, runtimeCurrent: () => boolean): Promise<KnowledgeLibraryStatus> => {
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const body = await response.json();
  const parsed = statusSchema.safeParse(body);
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  if (runtimeCurrent()) useKnowledgeLibraryAvailabilityStore.getState().setFromStatus(parsed.data);
  return parsed.data;
};

export const readKnowledgeLibraryStatus = async (signal?: AbortSignal): Promise<KnowledgeLibraryStatus> => {
  const runtimeCurrent = captureRuntimeInstance();
  const response = await runtimeFetch('/api/knowledge-library/status', { signal });
  return readStatus(response, runtimeCurrent);
};

export const useKnowledgeLibrarySurfaceShown = (tabs: readonly { mode: ContextPanelMode }[]): boolean => {
  const available = useKnowledgeLibraryAvailabilityStore((state) => state.available);
  React.useEffect(() => {
    if (isVSCodeRuntime()) return;
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const runtimeCurrent = captureRuntimeInstance();
      void readKnowledgeLibraryStatus(controller.signal).catch(() => {
        if (!controller.signal.aborted && runtimeCurrent()) {
          useKnowledgeLibraryAvailabilityStore.getState().reset();
        }
      });
    };
    const scheduleRefresh = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        refresh();
      }, 1_200);
    };
    refresh();
    const unsubscribe = subscribeOpenchamberEvents((event) => {
      if (event.type === 'event-stream-ready') {
        refresh();
      } else if (event.type === 'knowledge-library-changed') {
        scheduleRefresh();
      }
    });
    const offEndpoint = subscribeRuntimeEndpointChanged(() => {
      controller.abort();
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      controller = new AbortController();
      useKnowledgeLibraryAvailabilityStore.getState().reset();
      refresh();
    });
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe();
      offEndpoint();
    };
  }, []);
  return !isVSCodeRuntime() && (available || tabs.some((tab) => tab.mode === 'library'));
};

export type KnowledgeLibraryTab = 'documents' | 'wiki' | 'graph' | 'gallery' | 'experiences';

type KnowledgeLibraryTabIntentState = {
  tab: KnowledgeLibraryTab | null;
  nonce: number;
  request: (tab: KnowledgeLibraryTab) => void;
  clear: () => void;
};

export const useKnowledgeLibraryTabIntentStore = create<KnowledgeLibraryTabIntentState>((set) => ({
  tab: null,
  nonce: 0,
  request: (tab) => set((state) => ({ tab, nonce: state.nonce + 1 })),
  clear: () => set({ tab: null }),
}));

export const canOpenKnowledgeLibraryPanel = (directory: string | null | undefined): boolean => (
  !isVSCodeRuntime() && !isMobileSurfaceRuntime() && Boolean(directory?.trim())
);

export const openKnowledgeLibraryPanel = (
  directory: string | null | undefined,
  tab?: KnowledgeLibraryTab,
): boolean => {
  const trimmed = directory?.trim();
  if (!trimmed || isVSCodeRuntime() || isMobileSurfaceRuntime()) return false;
  if (tab) {
    useKnowledgeLibraryTabIntentStore.getState().request(tab);
  }
  const ui = useUIStore.getState();
  ui.setSettingsDialogOpen(false);
  ui.closeMainSurfaces();
  ui.openContextPanelTab(normalizeContextPanelDirectoryKey(trimmed), { mode: 'library' });
  return true;
};

export const isKnowledgeLibrarySurfaceShown = (tabs: readonly { mode: ContextPanelMode }[]): boolean =>
  !isVSCodeRuntime() && (useKnowledgeLibraryAvailabilityStore.getState().available || tabs.some((tab) => tab.mode === 'library'));

const post = async (path: string, body?: { modelApiKey: string }): Promise<void> => {
  const init: RequestInit = { method: 'POST', headers: scopeHeaders() };
  if (body) {
    init.headers = { ...scopeHeaders(), 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await runtimeFetch(path, init);
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
};

export const provisionKnowledgeLibrary = (modelApiKey: string): Promise<void> =>
  post('/api/knowledge-library/provision', { modelApiKey });

export const reconnectKnowledgeLibrary = (): Promise<void> => post('/api/knowledge-library/reconnect');

export const rebuildKnowledgeLibraryIndex = (): Promise<void> => post('/api/knowledge-library/rebuild');

export const rescanAllKnowledgeLibraries = (): Promise<void> => post('/api/knowledge-library/rescan');


const getJson = async <T,>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> => {
  const response = await runtimeFetch(path, { signal, headers: scopeHeaders() });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

export const listKnowledgeLibraries = async (signal?: AbortSignal): Promise<KnowledgeLibraryLibrary[]> => {
  const body = await getJson('/api/knowledge-library/libraries', z.object({ libraries: z.array(librarySchema) }), signal);
  return body.libraries;
};

const documentPageSchema = z.object({ total: z.number().int().nonnegative(), documents: z.array(documentSchema) });

export const listKnowledgeDocuments = async (
  { libraryId, signal }: { libraryId?: string; signal?: AbortSignal } = {},
): Promise<KnowledgeLibraryDocument[]> => {
  const params = new URLSearchParams({ limit: '5000' });
  if (libraryId) params.set('libraryId', libraryId);
  const currentRuntime = captureRuntimeInstance();
  const directory = useDirectoryStore.getState().currentDirectory;
  const readPage = async () => {
    signal?.throwIfAborted();
    const page = await getJson(`/api/knowledge-library/documents?${params}`, documentPageSchema, signal);
    signal?.throwIfAborted();
    if (!currentRuntime() || useDirectoryStore.getState().currentDirectory !== directory) {
      throw new DOMException('Library scope changed', 'AbortError');
    }
    return page;
  };

  // The panel and settings use this inventory to confirm batch sizes. A partial
  // list would understate the number of files the server can process.
  const { total, documents } = await readPage();
  if (documents.length === total) return documents;
  const ids = new Set(documents.map((document) => document.id));
  if (!ids.size || ids.size !== documents.length || ids.size > total) throw new KnowledgeLibraryError('bad_response');
  while (documents.length < total) {
    params.set('offset', String(documents.length));
    const page = await readPage();
    if (page.total !== total || !page.documents.length || documents.length + page.documents.length > total) {
      throw new KnowledgeLibraryError('bad_response');
    }
    for (const document of page.documents) {
      if (ids.has(document.id)) throw new KnowledgeLibraryError('bad_response');
      ids.add(document.id);
      documents.push(document);
    }
  }
  return documents;
};

type ProductOcrCommand = { action: 'preview' | 'resume' } | { action: 'confirm'; approvalId: string };
const productOcrResult = z.discriminatedUnion('state', [
  z.object({ state: z.literal('confirmation'), id: z.string().uuid(), payer: z.string(), expiresAt: z.number().int() }),
  z.object({ state: z.enum(['pending', 'processing', 'failed']) }),
]);
export const requestProductOcr = async (documentId: string, command: ProductOcrCommand, signal?: AbortSignal) => {
  const response = await runtimeFetch(`/api/knowledge-library/documents/${encodeURIComponent(documentId)}/ocr`, {
    method: 'POST', headers: { ...scopeHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(command), signal,
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const result = productOcrResult.safeParse(await response.json());
  if (!result.success) throw new KnowledgeLibraryError('bad_response');
  return result.data;
};

type SearchPayload = { query: string; libraryId?: string };

export const searchKnowledgeLibrary = async (
  { query, libraryId, signal, intentId }: { query: string; libraryId?: string; signal?: AbortSignal; intentId?: string },
): Promise<KnowledgeLibrarySearchResult> => {
  const payload: SearchPayload = { query };
  if (libraryId) payload.libraryId = libraryId;
  const response = await runtimeFetch('/api/knowledge-library/search', {
    method: 'POST',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json', 'Idempotency-Key': intentId ?? crypto.randomUUID() },
    body: JSON.stringify(payload),
    signal,
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = searchResultSchema.safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

const previewEstimateSchema = z.object({
  tokensMin: z.number().nonnegative(),
  tokensMax: z.number().nonnegative(),
  secondsMin: z.number().nonnegative(),
  secondsMax: z.number().nonnegative(),
  imageHeavyFiles: z.number().int().nonnegative(),
});

export type KnowledgeLibraryPreview = {
  total: number;
  indexable: number;
  skipped: number;
  estimate?: z.infer<typeof previewEstimateSchema>;
  previewId?: string;
};

export const previewKnowledgeLibrary = async (path: string): Promise<KnowledgeLibraryPreview> => {
  const response = await runtimeFetch('/api/knowledge-library/libraries/preview', {
    method: 'POST',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = z.object({ total: z.number(), indexable: z.number(), skipped: z.number(), estimate: previewEstimateSchema.optional(), previewId: z.string().optional() })
    .safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

export const addKnowledgeLibrary = async (path: string, previewId?: string, intentId = crypto.randomUUID()): Promise<KnowledgeLibraryLibrary> => {
  const response = await runtimeFetch('/api/knowledge-library/libraries', {
    method: 'POST',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json', 'Idempotency-Key': intentId },
    body: JSON.stringify({ path, ...(previewId ? { previewId, confirmed: true } : {}) }),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = z.object({ library: librarySchema }).safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data.library;
};

export const removeKnowledgeLibrary = async (id: string, { deleteRemote = false } = {}): Promise<void> => {
  const response = await runtimeFetch(
    `/api/knowledge-library/libraries/${encodeURIComponent(id)}?deleteRemote=${deleteRemote ? 'true' : 'false'}`,
    { method: 'DELETE', headers: scopeHeaders() },
  );
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
};

export const removeKnowledgeDocument = async (id: string): Promise<void> => {
  const response = await runtimeFetch(`/api/knowledge-library/documents/${encodeURIComponent(id)}`, { method: 'DELETE', headers: scopeHeaders() });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
};

export const setKnowledgeLibraryWatching = async (id: string, enabled: boolean): Promise<void> => {
  const response = await runtimeFetch(`/api/knowledge-library/libraries/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
};

export const rescanKnowledgeLibrary = (id: string): Promise<void> =>
  post(`/api/knowledge-library/libraries/${encodeURIComponent(id)}/rescan`);

export const retryKnowledgeDocument = (id: string): Promise<void> =>
  post(`/api/knowledge-library/documents/${encodeURIComponent(id)}/retry`);

export const retryFailedKnowledgeDocuments = async (): Promise<{ queued: number }> => {
  const response = await runtimeFetch('/api/knowledge-library/documents/retry-failed', {
    method: 'POST',
    headers: scopeHeaders(),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = z.object({ queued: z.number().int().nonnegative() }).safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

export const cleanMissingKnowledgeDocuments = async (): Promise<{ removed: number }> => {
  const response = await runtimeFetch('/api/knowledge-library/clean-missing', {
    method: 'POST',
    headers: scopeHeaders(),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = z.object({ removed: z.number().int().nonnegative() }).safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};


// ── wiki and gallery ────────────────────────────────────────────────────────

const imageSchema = z.object({
  id: z.string(),
  source: z.object({
    documentId: z.string(),
    path: z.string(),
    relPath: z.string(),
  }).nullable().default(null),
  sourceName: z.string(),
  caption: z.string(),
  url: z.string(),
});

const imagesSchema = z.object({ images: z.array(imageSchema), total: z.number() });

export type KnowledgeLibraryImage = z.infer<typeof imageSchema>;
type KnowledgeLibraryImagePage = z.infer<typeof imagesSchema>;

export const listKnowledgeImagesPage = async (
  { page = 1, pageSize = 24, signal }: { page?: number; pageSize?: number; signal?: AbortSignal } = {},
): Promise<KnowledgeLibraryImagePage> => {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return getJson(`/api/knowledge-library/images?${params.toString()}`, imagesSchema, signal);
};

/** Image bytes need the server's tenant session, so they travel as a blob URL. */
export const loadKnowledgeImage = async (url: string, signal?: AbortSignal): Promise<string> => {
  const response = await runtimeFetch(
    `/api/knowledge-library/images/content?url=${encodeURIComponent(url)}`,
    { signal },
  );
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  return URL.createObjectURL(await response.blob());
};

const wikiSourceSchema = z.object({
  knowledgeId: z.string(),
  title: z.string(),
  source: z.object({
    documentId: z.string(),
    path: z.string(),
    relPath: z.string(),
  }).nullable().default(null),
});

const wikiInLinkSchema = z.object({
  slug: z.string(),
  title: z.string(),
});

const wikiPageSchema = z.object({
  slug: z.string(),
  title: z.string(),
  pageType: z.string(),
  status: z.string().optional(),
  summary: z.string().optional(),
  content: z.string().optional(),
  folderId: z.string().optional(),
  categoryPath: z.array(z.string()).optional(),
  sources: z.array(wikiSourceSchema).optional(),
  inLinks: z.array(wikiInLinkSchema).optional(),
  updatedAt: z.string(),
});

const wikiPagesSchema = z.object({
  enabled: z.boolean(),
  pages: z.array(wikiPageSchema),
  total: z.number(),
});

export type KnowledgeLibraryWikiPage = z.infer<typeof wikiPageSchema>;
export type KnowledgeLibraryWikiPages = z.infer<typeof wikiPagesSchema>;

export const readKnowledgeWikiPages = (
  {
    page = 1,
    pageSize = 200,
    folderId,
    folderRecursive = false,
    query,
    signal,
  }: {
    page?: number;
    pageSize?: number;
    folderId?: string;
    folderRecursive?: boolean;
    query?: string;
    signal?: AbortSignal;
  } = {},
): Promise<KnowledgeLibraryWikiPages> => {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  const trimmedFolderId = folderId?.trim();
  if (trimmedFolderId) {
    params.set('folderId', trimmedFolderId);
    if (folderRecursive) params.set('folderRecursive', 'true');
  }
  const trimmedQuery = query?.trim();
  if (trimmedQuery) {
    params.set('query', trimmedQuery);
  }
  return getJson(`/api/knowledge-library/wiki/pages?${params.toString()}`, wikiPagesSchema, signal);
};

export const readKnowledgeWikiPage = (slug: string, signal?: AbortSignal): Promise<KnowledgeLibraryWikiPage> =>
  getJson(`/api/knowledge-library/wiki/page?slug=${encodeURIComponent(slug)}`, wikiPageSchema, signal);

const wikiFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  parentId: z.string(),
  pageCount: z.number(),
  hasChildren: z.boolean().optional(),
});

const wikiFoldersSchema = z.object({
  enabled: z.boolean(),
  folders: z.array(wikiFolderSchema),
});

export type KnowledgeLibraryWikiFolders = z.infer<typeof wikiFoldersSchema>;

export const readKnowledgeWikiFolders = (signal?: AbortSignal): Promise<KnowledgeLibraryWikiFolders> =>
  getJson('/api/knowledge-library/wiki/folders', wikiFoldersSchema, signal);

const wikiGraphSchema = z.object({
  enabled: z.boolean(),
  nodes: z.array(
    z.object({
      slug: z.string(),
      title: z.string(),
      page_type: z.string().optional(),
      link_count: z.number().optional(),
    }),
  ),
  edges: z.array(z.object({ source: z.string(), target: z.string() })),
});

export type KnowledgeLibraryWikiGraph = z.infer<typeof wikiGraphSchema>;

const wikiToggleSchema = z.object({
  supported: z.boolean().optional(),
  enabled: z.boolean(),
  synthesisModelConfigured: z.boolean().optional(),
});

type KnowledgeLibraryWikiState = z.infer<typeof wikiToggleSchema>;

export const setKnowledgeLibraryWikiEnabled = async (enabled: boolean): Promise<KnowledgeLibraryWikiState> => {
  const response = await runtimeFetch('/api/knowledge-library/wiki', {
    method: 'PATCH',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = wikiToggleSchema.safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

export const backfillKnowledgeLibraryWiki = async (libraryId?: string): Promise<{ queued: number }> => {
  const response = await runtimeFetch('/api/knowledge-library/wiki/backfill', {
    method: 'POST',
    headers: { ...scopeHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(libraryId ? { libraryId } : {}),
  });
  if (!response.ok) throw new KnowledgeLibraryError(await errorCodeOf(response));
  const parsed = z.object({ queued: z.number().int().nonnegative() }).safeParse(await response.json());
  if (!parsed.success) throw new KnowledgeLibraryError('bad_response');
  return parsed.data;
};

export const readKnowledgeWikiGraph = (signal?: AbortSignal): Promise<KnowledgeLibraryWikiGraph> =>
  getJson('/api/knowledge-library/wiki/graph', wikiGraphSchema, signal);
