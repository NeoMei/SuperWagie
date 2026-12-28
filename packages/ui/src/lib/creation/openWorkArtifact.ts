import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { useUIStore } from '@/stores/useUIStore';
import { resolveEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { getImperativeSessionMessageLoader } from '@/sync/session-message-loader';
import { getSyncMessages } from '@/sync/sync-refs';
import { useSpacesStore } from '@/lib/spaces/spaces-store';
import { draftSpaceTarget, panelContentDirectory } from '@/lib/spaces/space-creation-requests';
import { spaceIdOfDirectory } from '@/lib/spaces/space-route';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { getFileExtension } from '@/lib/toolHelpers';
import { latestArtifactPaths } from './latestArtifact';

const OUTPUT_EXTENSIONS = new Set(['docx', 'doc', 'pdf', 'pptx', 'ppt', 'xlsx', 'xls', 'mp4', 'mov', 'html', 'htm']);
const OUTPUT_FOLDERS = new Set(['导出', '交付']);
const SKIP_FOLDERS = new Set([
  'generation', 'planning', 'jobs', 'images', 'assets', 'output', 'node_modules',
  '.git', '.superppt', 'dist', 'build', 'renders', 'sources', 'runtime',
  'audio', 'fonts', 'qa', '资料', '工程', '素材', '预览',
]);
const MAX_NAMED_STATS = 8;
const MAX_HISTORY_PAGES = 6;
const INTERMEDIATE_OUTPUT_NAME = /(?:样片|样稿|样页|审阅版|审阅稿|草稿|初稿|过程稿|试听|预览|(?<![a-z0-9])(?:sample|draft|preview|review|wip|temp|tmp)(?![a-z0-9]))/i;

const isSkippedFolder = (name: string): boolean =>
  SKIP_FOLDERS.has(name) || /^supervideo-/i.test(name);
const finalNameRank = (name: string): number => (INTERMEDIATE_OUTPUT_NAME.test(name) ? 0 : 1);

const isFinalDeliverableName = (name: string): boolean => (
  !name.startsWith('.')
  && !name.startsWith('~$')
  && OUTPUT_EXTENSIONS.has(getFileExtension(name))
  && !INTERMEDIATE_OUTPUT_NAME.test(name)
);

/**
 * Checks whether a creation work directory already contains at least one final
 * (non-intermediate) deliverable file in its root or under `交付/` / `导出/`.
 * Stops as soon as one matching file is found and never runs `statFile`.
 */
export const hasFinalWorkArtifactFile = async (directory: string): Promise<boolean> => {
  const files = getRegisteredRuntimeAPIs()?.files;
  if (!files?.listDirectory) return false;
  const walk = async (path: string, depth: number, output: boolean): Promise<boolean> => {
    const listing = await files.listDirectory(path).catch(() => null);
    if (!listing) return false;
    for (const entry of listing.entries) {
      if (entry.isDirectory) {
        if (depth >= 4 || entry.name.startsWith('.') || isSkippedFolder(entry.name)) continue;
        if (await walk(entry.path, depth + 1, output || OUTPUT_FOLDERS.has(entry.name))) return true;
        continue;
      }
      if (!output && depth > 0) continue;
      if (isFinalDeliverableName(entry.name)) return true;
    }
    return false;
  };
  return walk(directory, 0, false);
};

type FoundFile = { path: string; name: string; depth: number; mtime?: number };
type WorkArtifactOpenResult =
  | { opened: true }
  | { opened: false; reason: 'refused' }
  | { opened: false; reason: 'not-found'; panelDirectory: string; contentDirectory: string; canOpenFolder: () => boolean };

// Imperative equivalent of FilesView's hook inputs for the main chat. A
// pending space changes the content route, not the directory owning its tabs.
const currentPanel = () => {
  const directory = resolveEffectiveDirectory();
  const { currentSessionId, newSessionDraft } = useSessionUIStore.getState();
  const requestId = currentSessionId === null && newSessionDraft.open ? newSessionDraft.pendingWorktreeRequestId : null;
  const draftSpace = draftSpaceTarget(requestId, useSpacesStore.getState().journey);
  return { directory, contentDirectory: panelContentDirectory(draftSpace, directory) };
};

const fileExists = async (path: string, directory: string): Promise<boolean> => {
  const files = getRegisteredRuntimeAPIs()?.files;
  if (!files?.statFile) return true;
  return files.statFile(path, { directory }).then((stat) => stat.isFile).catch(() => false);
};

/**
 * Open the newest deliverable of a work, preferring the path named in the
 * session's own answers (loading cold or older pages when needed). The folder
 * convention is only the fallback when the session has not named an existing
 * deliverable file.
 */
export const openLatestWorkArtifact = async (directory: string, sessionId?: string | null): Promise<WorkArtifactOpenResult> => {
  const panel = currentPanel();
  const panelDirectory = panel.directory;
  const contentDirectory = panel.contentDirectory;
  if (!panelDirectory || !contentDirectory) return { opened: false, reason: 'refused' };
  const runtimeKey = getRuntimeKey();
  const canOpen = (path: string) => {
    const current = currentPanel();
    return getRuntimeKey() === runtimeKey && current.directory === panelDirectory
      && current.contentDirectory === contentDirectory
      && spaceIdOfDirectory(contentDirectory) === spaceIdOfDirectory(path);
  };
  if (!canOpen(directory)) return { opened: false, reason: 'refused' };
  const openFileInPanel = (path: string): WorkArtifactOpenResult => {
    if (!canOpen(path) || path.lastIndexOf('/') <= 0) return { opened: false, reason: 'refused' };
    useUIStore.getState().setOpenGuestPage(null);
    useUIStore.getState().openContextFile(panelDirectory, path, { preview: true });
    return { opened: true };
  };
  if (sessionId) {
    const checked = new Set<string>();
    let statCount = 0;
    const tryLoadedCandidates = async (): Promise<
      | { status: 'found'; path: string }
      | { status: 'refused' }
      | { status: 'none' }
    > => {
      for (const named of latestArtifactPaths(sessionId, directory)) {
        if (checked.has(named)) continue;
        checked.add(named);
        if (!canOpen(named)) return { status: 'refused' };
        if (statCount >= MAX_NAMED_STATS) break;
        statCount += 1;
        const exists = await fileExists(named, directory);
        if (!canOpen(named)) return { status: 'refused' };
        if (exists) return { status: 'found', path: named };
      }
      return { status: 'none' };
    };

    const initial = await tryLoadedCandidates();
    if (initial.status === 'refused') return { opened: false, reason: 'refused' };
    if (initial.status === 'found') return openFileInPanel(initial.path);

    const loader = getImperativeSessionMessageLoader();
    if (loader && statCount < MAX_NAMED_STATS && canOpen(directory)) {
      const target = { directory, sessionID: sessionId };
      const release = loader.retainSessionHistory(target);
      try {
        if (getSyncMessages(sessionId, directory).length === 0 || !loader.getSnapshot(target).resolved) {
          await loader.prefetch(target).catch(() => undefined);
          if (!canOpen(directory)) return { opened: false, reason: 'refused' };
          const afterPrefetch = await tryLoadedCandidates();
          if (afterPrefetch.status === 'refused') return { opened: false, reason: 'refused' };
          if (afterPrefetch.status === 'found') return openFileInPanel(afterPrefetch.path);
        }
        for (let page = 0; page < MAX_HISTORY_PAGES && statCount < MAX_NAMED_STATS; page += 1) {
          const snapshot = loader.getSnapshot(target);
          if (snapshot.complete || !snapshot.cursor) break;
          const beforeCount = getSyncMessages(sessionId, directory).length;
          await loader.loadOlder(target).catch(() => undefined);
          if (!canOpen(directory)) return { opened: false, reason: 'refused' };
          if (getSyncMessages(sessionId, directory).length <= beforeCount) break;
          const afterOlder = await tryLoadedCandidates();
          if (afterOlder.status === 'refused') return { opened: false, reason: 'refused' };
          if (afterOlder.status === 'found') return openFileInPanel(afterOlder.path);
        }
      } finally {
        release();
      }
    }
  }
  const files = getRegisteredRuntimeAPIs()?.files;
  const notFound = (): WorkArtifactOpenResult => ({
    opened: false, reason: 'not-found', panelDirectory, contentDirectory, canOpenFolder: () => canOpen(directory),
  });
  if (!files?.listDirectory) return notFound();
  const found: FoundFile[] = [];
  let refused = false;
  const walk = async (path: string, depth: number, output: boolean): Promise<void> => {
    if (refused || !canOpen(path)) return;
    const listing = await files.listDirectory(path).catch(() => null);
    if (!listing || !canOpen(path)) return;
    for (const entry of listing.entries) {
      if (refused) return;
      if (!canOpen(entry.path)) { refused = true; return; }
      if (entry.isDirectory) {
        if (depth >= 4 || entry.name.startsWith('.') || isSkippedFolder(entry.name)) continue;
        const nextOutput = output || OUTPUT_FOLDERS.has(entry.name);
        await walk(entry.path, depth + 1, nextOutput);
        continue;
      }
      if (!output && depth > 0) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue;
      if (!OUTPUT_EXTENSIONS.has(getFileExtension(entry.name))) continue;
      found.push({ path: entry.path, name: entry.name, depth, mtime: entry.modifiedTime });
    }
  };
  await walk(directory, 0, false);
  if (refused || !canOpen(directory)) return { opened: false, reason: 'refused' };
  const statFile = files.statFile;
  if (found.length > 1 && statFile && found.some((item) => item.mtime === undefined)) {
    await Promise.all(found.map(async (item) => {
      if (item.mtime !== undefined) return;
      item.mtime = await statFile(item.path, { directory })
        .then((stat) => (stat.isFile ? (stat.mtimeMs ?? 0) : -1))
        .catch(() => 0);
    }));
    if (!canOpen(directory)) return { opened: false, reason: 'refused' };
  }
  const newest = found
    .filter((item) => (item.mtime ?? 0) >= 0)
    .sort((left, right) =>
      (finalNameRank(right.name) - finalNameRank(left.name))
      || ((right.mtime ?? 0) - (left.mtime ?? 0))
      || (left.depth - right.depth),
    )[0];
  return newest ? openFileInPanel(newest.path) : notFound();
};
