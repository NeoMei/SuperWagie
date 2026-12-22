/**
 * Read-only indexed-document actions. Document results keep clickable paths
 * and report degraded semantic availability when the backend is offline.
 */

import { asNonEmptyString } from '../shared/guards.js';
import { OpenChamberControlError } from './error.js';

const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_DOCUMENTS = 10;
const MAX_PASSAGES = 5;
const PASSAGE_CHARS = 600;
const DEFAULT_MAX_CHARS = 20_000;
const MIN_MAX_CHARS = 1_000;
const MAX_MAX_CHARS = 200_000;

const boundedInt = (value, fallback, { min, max, field }) => {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new OpenChamberControlError(`${field} must be an integer from ${min} to ${max}`, 400);
  }
  return number;
};

const compact = (result) => {
  const response = {
    query: result.query,
    documents: result.documents.slice(0, MAX_DOCUMENTS).map((document) => ({
      path: document.path,
      title: document.title,
      relPath: document.relPath,
      libraryId: document.libraryId,
    })),
    passages: result.passages.slice(0, MAX_PASSAGES).map((passage) => ({
      path: passage.path,
      title: passage.title,
      content: passage.content.length > PASSAGE_CHARS ? `${passage.content.slice(0, PASSAGE_CHARS)}…` : passage.content,
      startAt: passage.startAt,
      endAt: passage.endAt,
    })),
  };
  if (result.availability) response.availability = result.availability;
  return response;
};

export const createLibraryActions = ({ runtime, isEnabled = async () => true, resolveProjectId = null }) => {
  const requireEnabled = async () => {
    if (!runtime) throw new OpenChamberControlError('The knowledge library is not available on this server', 503);
    if (!(await isEnabled())) {
      throw new OpenChamberControlError('The knowledge library tool is turned off in SuperWagie settings', 403);
    }
  };

  const resolveLibraryId = async (value, scope) => {
    const wanted = asNonEmptyString(value);
    if (!wanted) return undefined;
    const libraries = (await runtime.readLibraries(scope)) ?? [];
    const match =
      libraries.find((library) => library.id === wanted) ??
      libraries.find((library) => library.name === wanted) ??
      libraries.find((library) => library.slug === wanted);
    if (!match) throw new OpenChamberControlError(`Library not found: ${wanted}`, 404);
    return match.id;
  };

  const search = async (input, scope) => {
    const query = asNonEmptyString(input.query);
    if (!query) throw new OpenChamberControlError('query must be a non-empty string', 400);
    const limit = boundedInt(input.limit, DEFAULT_LIMIT, { min: 1, max: MAX_LIMIT, field: 'limit' });
    const libraryId = await resolveLibraryId(input.library, scope);
    const unavailable = () => ({ query, documents: [], passages: [], availability: { state: 'unavailable', reason: 'document_retrieval_unavailable' } });
    let result;
    try {
      result = await runtime.search({ query, libraryId, limit, ...scope });
      if (result?.error) result = unavailable();
    } catch (error) {
      if (scope.execution) throw error;
      result = unavailable();
    }
    const visible = (hit) => hit.managedBy !== 'conversation-memory';
    return compact({ ...result, documents: result.documents.filter(visible), passages: result.passages.filter(visible) });
  };

  const read = async (input, scope) => {
    const documentId = asNonEmptyString(input.documentId);
    const documentPath = asNonEmptyString(input.path);
    if (!documentId && !documentPath) {
      throw new OpenChamberControlError('Pass documentId or path for an indexed document', 400);
    }
    const maxChars = boundedInt(input.maxChars, DEFAULT_MAX_CHARS, {
      min: MIN_MAX_CHARS,
      max: MAX_MAX_CHARS,
      field: 'maxChars',
    });

    const document = await runtime.findDocument({ id: documentId, path: documentPath, projectId: scope.projectId, execution: scope.execution });
    if (!document || document.managedBy === 'conversation-memory') {
      throw new OpenChamberControlError('That document is not in an indexed library', 404);
    }
    if (runtime.isReady?.() === false) throw new OpenChamberControlError('The knowledge library is not running', 503);

    const content = await runtime.readContent(document.id, { maxChars, projectId: scope.projectId, execution: scope.execution });
    if (content?.error === 'not_indexed') {
      throw new OpenChamberControlError('That document has not finished indexing', 409);
    }
    if (content?.error) throw new OpenChamberControlError('The knowledge library is not available', 503);

    return {
      path: document.absPath,
      relPath: document.relPath,
      content: content.content,
      truncated: content.truncated,
    };
  };

  return {
    async execute(action, input = {}, contextDirectory = '', options = {}) {
      await requireEnabled();
      const projectId = contextDirectory && resolveProjectId ? await resolveProjectId(contextDirectory) : undefined;
      const scope = projectId ? { projectId } : {};
      if ((action === 'library.search' || action === 'library.read') && runtime.managedAgentExecution) {
        scope.execution = await runtime.managedAgentExecution({ sessionId: options.contextSessionId, callId: options.contextCallId, input });
      }
      switch (action) {
        case 'library.search': {
          const result = await search(input, scope);
          if (scope.execution) await runtime.managedAgentExecution({ sessionId: options.contextSessionId, callId: options.contextCallId, input });
          return result;
        }
        case 'library.read': {
          const result = await read(input, scope);
          if (scope.execution) await runtime.managedAgentExecution({ sessionId: options.contextSessionId, callId: options.contextCallId, input });
          return result;
        }
        default:
          throw new OpenChamberControlError(`Unsupported knowledge library action: ${action}`, 400);
      }
    },
  };
};
