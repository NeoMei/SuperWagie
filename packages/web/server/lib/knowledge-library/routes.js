/**
 * HTTP surface for the knowledge library.
 *
 * Routes here only validate input, call the runtime and map its error codes to
 * status codes. They never touch the backend directly, and they never echo a
 * credential: the runtime's status carries booleans, not values.
 *
 * `express.json()` is mounted in this module because the server has no global
 * JSON parser for `/api` paths outside its allowlist.
 */

import express from 'express';
import path from 'node:path';
import { z } from 'zod';

const addLibrarySchema = z.object({ path: z.string().trim().min(1), previewId: z.string().uuid().optional(), confirmed: z.boolean().optional() });
const productOcrCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preview') }).strict(),
  z.object({ action: z.literal('confirm'), approvalId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('resume') }).strict(),
]);
const updateLibrarySchema = z.object({ enabled: z.boolean() });
const backfillWikiSchema = z.strictObject({ libraryId: z.string().trim().min(1).optional() }).optional();
const searchSchema = z.object({
  query: z.string().trim().min(1),
  libraryId: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const provisionSchema = z.object({ modelApiKey: z.string().trim().min(1) });

const STATUS_BY_ERROR = {
  not_found: 404,
  already_added: 409,
  invalid_request: 400,
  path_not_absolute: 400,
  path_missing: 400,
  path_not_directory: 400,
  path_unreadable: 400,
  not_indexed: 409,
  wiki_disabled: 409,
  wiki_synthesis_model_missing: 409,
  unihub_key_required: 409,
  not_provisioned: 503,
  backend_unavailable: 503,
  backend_unauthorized: 502,
};

const CONTENT_TYPES = {
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
};

const errorCodeSchema = z.object({ code: z.string() });

const sendError = (res, error, fallbackStatus = 400) => {
  const text = z.string().safeParse(error);
  const object = errorCodeSchema.safeParse(error);
  const code = text.success ? text.data : object.success ? object.data.code : 'request_failed';
  res.status(STATUS_BY_ERROR[code] ?? fallbackStatus).json({ error: code });
};

export const registerKnowledgeLibraryRoutes = (app, { runtime }) => {
  if (!runtime) return;

  const json = express.json({ limit: '64kb' });

  const guarded = (handler) => async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      // ProvisionError carries a granular code (`not_provisioned`,
      // `provision_*`); the class name is what says "the backend is not set up
      // yet", so the code alone cannot be compared.
      if (error?.name === 'ProvisionError') {
        return res.status(503).json({ error: error.code ?? 'not_provisioned' });
      }
      if (error?.code === 'not_provisioned') {
        return res.status(503).json({ error: 'not_provisioned' });
      }
      if (error?.code === 'product_membership_expired') return res.status(403).json({ error: error.code });
      if (error?.code === 'platform_model_credits_required') return res.status(402).json({ error: error.code });
      if (error?.code === 'invalid_ocr_document') return res.status(400).json({ error: error.code });
      if (error?.name === 'EmbeddedKnowledgeError') {
        if (error.code === 'not_found') return res.status(404).json({ error: 'not_found' });
        if (error.code === 'bad_request') return res.status(400).json({ error: 'bad_request' });
        if (error.code === 'unauthorized') return res.status(502).json({ error: 'backend_unauthorized' });
        if (error.code === 'timeout' || error.code === 'unavailable') return res.status(503).json({ error: 'backend_unavailable' });
        return res.status(502).json({ error: 'backend_error' });
      }
      if (/^knowledge_work_/.test(error?.code ?? '')) return res.status(error.status >= 400 && error.status < 600 ? error.status : 503).json({ error: error.code });
      res.status(500).json({ error: 'internal_error' });
    }
  };

  app.get('/api/knowledge-library/status', guarded(async (req, res) => {
    res.json(await runtime.getStatus({ includeModelConfiguration: req.query.models === '1' }));
  }));

  app.get('/api/knowledge-library/libraries', guarded(async (req, res) => {
    res.json({ libraries: await runtime.readLibraries({ execution: req.knowledgeExecution }) });
  }));

  app.post('/api/knowledge-library/libraries/preview', json, guarded(async (req, res) => {
    const parsed = addLibrarySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'path_required');
    const result = await runtime.previewLibrary(parsed.data.path, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/rescan', guarded(async (req, res) => {
    const result = await runtime.rescan(undefined, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/libraries', json, guarded(async (req, res) => {
    const parsed = addLibrarySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'path_required');
    const result = await runtime.addLibrary(parsed.data.path, { ...req.knowledgeExecution, previewId: parsed.data.previewId, confirmed: parsed.data.confirmed });
    if (result?.error) return sendError(res, result.error);
    res.status(201).json(result);
  }));

  app.patch('/api/knowledge-library/libraries/:id', json, guarded(async (req, res) => {
    const parsed = updateLibrarySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'enabled_required');
    const result = await runtime.setLibraryEnabled(req.params.id, parsed.data.enabled, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.delete('/api/knowledge-library/libraries/:id', guarded(async (req, res) => {
    const deleteRemote = req.query.deleteRemote === 'true';
    const result = await runtime.removeLibrary(req.params.id, { deleteRemote, execution: req.knowledgeExecution });
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/libraries/:id/rescan', guarded(async (req, res) => {
    const result = await runtime.rescan(req.params.id, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/documents', guarded(async (req, res) => {
    res.json(
      await runtime.listDocuments({
        execution: req.knowledgeExecution,
        libraryId: z.string().optional().safeParse(req.query.libraryId).data,
        state: z.string().optional().safeParse(req.query.state).data,
        limit: Number(req.query.limit) || undefined,
        offset: Number(req.query.offset) || undefined,
      }),
    );
  }));

  app.delete('/api/knowledge-library/documents/:id', guarded(async (req, res) => {
    const result = await runtime.removeDocument(req.params.id, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/documents/:id/ocr', json, guarded(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.knowledgeExecution?.identity) return sendError(res, 'knowledge_work_auth_required', 401);
    const command = productOcrCommand.safeParse(req.body);
    if (!command.success) return sendError(res, 'knowledge_work_request_invalid', 400);
    res.json(await runtime.runProductOcr(req.params.id, req.knowledgeExecution, command.data));
  }));

  app.post('/api/knowledge-library/documents/:id/retry', guarded(async (req, res) => {
    const result = await runtime.retryDocument(req.params.id, req.knowledgeExecution);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/documents/retry-failed', guarded(async (_req, res) => {
    res.json(await runtime.retryFailed());
  }));

  app.post('/api/knowledge-library/clean-missing', guarded(async (_req, res) => {
    res.json(await runtime.cleanMissing());
  }));

  app.post('/api/knowledge-library/search', json, guarded(async (req, res) => {
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'query_required');
    const result = await runtime.search({ ...parsed.data, execution: req.knowledgeExecution });
    if (result?.error) return sendError(res, result.error, 503);
    res.json(result);
  }));

  app.get('/api/knowledge-library/images', guarded(async (req, res) => {
    const page = Number.parseInt(String(req.query.page ?? '1'), 10);
    const pageSize = Number.parseInt(String(req.query.pageSize ?? '24'), 10);
    const result = await runtime.listImages({
      page: Number.isFinite(page) && page > 0 ? page : 1,
      pageSize: Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 60) : 24,
    });
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  const pipeStream = (res, stream) => {
    const cleanup = () => {
      if (!stream.destroyed) stream.destroy();
    };
    res.on('close', cleanup);
    stream.on('error', () => {
      if (!res.headersSent) res.status(502).json({ error: 'stream_failed' });
      else if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
  };

  app.get('/api/knowledge-library/images/content', guarded(async (req, res) => {
    const result = await runtime.readImage(String(req.query.url ?? ''));
    if (result?.error) return sendError(res, result.error);
    if (!result.stream) return sendError(res, 'backend_unavailable');
    res.setHeader('Content-Type', result.contentType ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=60');
    pipeStream(res, result.stream);
  }));

  app.get('/api/knowledge-library/wiki/pages', guarded(async (req, res) => {
    const page = Number.parseInt(String(req.query.page ?? '1'), 10);
    const pageSize = Number.parseInt(String(req.query.pageSize ?? '200'), 10);
    const folderId = z.string().trim().optional().safeParse(req.query.folderId).data || undefined;
    const folderRecursive = req.query.folderRecursive === 'true' || req.query.folderRecursive === '1';
    const query = z.string().trim().optional().safeParse(req.query.query).data || undefined;
    const options = {
      page: Number.isFinite(page) && page > 0 ? page : 1,
      pageSize: Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 200) : 200,
    };
    if (folderId) {
      options.folderId = folderId;
      options.folderRecursive = folderRecursive;
    }
    if (query) {
      options.query = query;
    }
    const result = await runtime.listWikiPages(options);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/wiki/page', guarded(async (req, res) => {
    const slug = String(req.query.slug ?? '').trim();
    if (!slug) return sendError(res, 'not_found');
    const result = await runtime.readWikiPage(slug);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/wiki/folders', guarded(async (req, res) => {
    const parentId = z.string().trim().optional().safeParse(req.query.parentId).data;
    const result = await runtime.listWikiFolders({ parentId });
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/wiki/graph', guarded(async (_req, res) => {
    const result = await runtime.readWikiGraph();
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.patch('/api/knowledge-library/wiki', json, guarded(async (req, res) => {
    const parsed = updateLibrarySchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'enabled_required');
    const result = await runtime.setWikiEnabled(parsed.data.enabled);
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.post('/api/knowledge-library/wiki/backfill', json, guarded(async (req, res) => {
    // Express skips non-JSON bodies. Never interpret an ignored scope as "all".
    const hasPayload = req.headers['transfer-encoding'] || Number(req.headers['content-length']) > 0;
    if (Object.keys(req.query).length || (hasPayload && !req.is('application/json'))) {
      return sendError(res, 'invalid_request');
    }
    const parsed = backfillWikiSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'invalid_request');
    const result = await runtime.backfillWiki(parsed.data ?? {});
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/documents/:id/content', guarded(async (req, res) => {
    const result = await runtime.readContent(req.params.id, { execution: req.knowledgeExecution });
    if (result?.error) return sendError(res, result.error);
    res.json(result);
  }));

  app.get('/api/knowledge-library/documents/:id/file', guarded(async (req, res) => {
    const result = await runtime.getFile(req.params.id, { execution: req.knowledgeExecution });
    if (result?.error) return sendError(res, result.error);
    if (!result.stream) return sendError(res, 'backend_unavailable');
    const extension = path.extname(result.fileName ?? '').slice(1).toLowerCase();
    res.setHeader('Content-Type', result.contentType ?? CONTENT_TYPES[extension] ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename*=utf-8''${encodeURIComponent(result.fileName ?? 'file')}`);
    pipeStream(res, result.stream);
  }));

  app.post('/api/knowledge-library/provision', json, guarded(async (req, res) => {
    const parsed = provisionSchema.safeParse(req.body);
    if (!parsed.success) return sendError(res, 'model_key_required');
    const result = await runtime.provision(parsed.data.modelApiKey);
    if (result?.error) return sendError(res, result.error, 502);
    res.json(result);
  }));

  app.post('/api/knowledge-library/reconnect', guarded(async (_req, res) => {
    res.json(await runtime.reconnect());
  }));

  app.post('/api/knowledge-library/rebuild', guarded(async (_req, res) => {
    res.json(await runtime.rebuild());
  }));
};
