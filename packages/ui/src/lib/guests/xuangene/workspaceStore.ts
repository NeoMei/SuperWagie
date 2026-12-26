import { create } from 'zustand';
import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type XuangeneWorkspaceSegment = 'local' | 'platform';

export const XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY = 'openchamber.xuangene.workspace.segment';
export const XUANGENE_DEFAULT_WEB_ORIGIN = 'https://www.xuangene.com';

const originResponseSchema = z.object({ origin: z.string().min(1) });
const ORIGIN_REQUEST_TIMEOUT_MS = 5_000;

export const normalizeXuangeneWebOrigin = (raw: string | null | undefined): string | null => {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.pathname !== '/' && parsed.pathname !== '') return null;
    return parsed.origin;
  } catch {
    return null;
  }
};

/**
 * Only the platform's own work pages belong in the embedded platform view.
 * Login pages (and their CLI callback) stay outside it so a stale token never
 * traps the user in a login loop, and API/unihub routes never render as pages.
 */
export const isXuangenePlatformWorkUrl = (rawUrl: string, origin: string): boolean => {
  if (!origin) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== origin) return false;
    if (parsed.username || parsed.password) return false;
    const pathname = parsed.pathname.toLowerCase();
    if (pathname === '/login' || pathname.startsWith('/login/')) return false;
    if (parsed.searchParams.has('cli_callback')) return false;
    if (pathname === '/unihub' || pathname.startsWith('/unihub/')) return false;
    if (pathname === '/api' || pathname.startsWith('/api/')) return false;
    return true;
  } catch {
    return false;
  }
};

const readXuangeneWorkspaceSegment = (): XuangeneWorkspaceSegment => {
  try {
    return globalThis.localStorage?.getItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY) === 'platform'
      ? 'platform'
      : 'local';
  } catch {
    return 'local';
  }
};

const writeXuangeneWorkspaceSegment = (segment: XuangeneWorkspaceSegment): void => {
  try {
    globalThis.localStorage?.setItem(XUANGENE_WORKSPACE_SEGMENT_STORAGE_KEY, segment);
  } catch {
    // Storage unavailable: the segment still lives for this session.
  }
};

type PlatformOpenRequest = { url: string; id: number };
let requestSequence = 0;
let cachedOrigin: { runtimeKey: string; origin: string } | null = null;
let inFlightOrigin: { runtimeKey: string; promise: Promise<string> } | null = null;

type XuangeneCollabOrigin = {
  sessionId: string;
  directory: string | null;
  issueId: string | null;
  workspaceId: string | null;
  taskId: string | null;
  /** Set together with the three null task fields for project-group sessions. */
  projectGroup: { groupId: string; memberId: string; workspaceId: string } | null;
};

type XuangeneWorkspaceState = {
  segment: XuangeneWorkspaceSegment;
  platformRequest: PlatformOpenRequest | null;
  platformOrigin: string | null;
  /** The Xuangene session whose collab entry opened the platform view. */
  collabOrigin: XuangeneCollabOrigin | null;
  setCollabOrigin: (origin: XuangeneCollabOrigin | null) => void;
  setSegment: (segment: XuangeneWorkspaceSegment) => void;
  preferLocal: () => void;
  requestPlatformUrl: (url: string) => void;
  consumePlatformRequest: () => PlatformOpenRequest | null;
  setPlatformOrigin: (origin: string) => void;
};

export const useXuangeneWorkspaceStore = create<XuangeneWorkspaceState>((set, get) => ({
  segment: readXuangeneWorkspaceSegment(),
  platformRequest: null,
  platformOrigin: null,
  collabOrigin: null,
  setCollabOrigin: (origin) => set({ collabOrigin: origin }),
  setSegment: (segment) => {
    writeXuangeneWorkspaceSegment(segment);
    if (get().segment !== segment) set({ segment });
  },
  preferLocal: () => {
    writeXuangeneWorkspaceSegment('local');
    if (get().segment !== 'local' || get().platformRequest !== null) {
      set({ segment: 'local', platformRequest: null });
    }
  },
  requestPlatformUrl: (url) => {
    writeXuangeneWorkspaceSegment('platform');
    set({
      segment: 'platform',
      platformRequest: { url, id: ++requestSequence },
    });
  },
  consumePlatformRequest: () => {
    const request = get().platformRequest;
    if (request) set({ platformRequest: null });
    return request;
  },
  setPlatformOrigin: (origin) => {
    const normalized = normalizeXuangeneWebOrigin(origin);
    if (normalized) set({ platformOrigin: normalized });
  },
}));

/** The server resolves and allowlists the web origin; the UI never picks one from page input. */
export const resolveXuangenePlatformOrigin = (): Promise<string> => {
  const runtimeKey = getRuntimeKey();
  if (cachedOrigin?.runtimeKey === runtimeKey) return Promise.resolve(cachedOrigin.origin);
  if (inFlightOrigin?.runtimeKey === runtimeKey) return inFlightOrigin.promise;
  const promise = (async () => {
    try {
      const response = await runtimeFetch('/api/platform-account/xuangene/web-origin', {
        method: 'GET',
        credentials: 'include',
        signal: AbortSignal.timeout(ORIGIN_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) return XUANGENE_DEFAULT_WEB_ORIGIN;
      const parsed = originResponseSchema.safeParse(await response.json().catch(() => null));
      const origin = parsed.success ? normalizeXuangeneWebOrigin(parsed.data.origin) : null;
      if (!origin) return XUANGENE_DEFAULT_WEB_ORIGIN;
      // Only a server-confirmed origin is cached; a transient failure retries next time.
      if (getRuntimeKey() === runtimeKey) {
        cachedOrigin = { runtimeKey, origin };
        useXuangeneWorkspaceStore.getState().setPlatformOrigin(origin);
      }
      return origin;
    } catch {
      return XUANGENE_DEFAULT_WEB_ORIGIN;
    }
  })();
  inFlightOrigin = { runtimeKey, promise };
  void promise.then(() => {
    if (inFlightOrigin?.promise === promise) inFlightOrigin = null;
  });
  return promise;
};

export const resetXuangenePlatformOriginCache = (): void => {
  cachedOrigin = null;
  inFlightOrigin = null;
};

/**
 * Route a same-origin platform work URL to the embedded platform view.
 * Returns false for links that must keep the normal external/browser handling.
 */
export const openXuangenePlatformUrl = async (url: string, origin?: string): Promise<boolean> => {
  const targetOrigin = origin ?? await resolveXuangenePlatformOrigin();
  if (!isXuangenePlatformWorkUrl(url, targetOrigin)) return false;
  useXuangeneWorkspaceStore.getState().requestPlatformUrl(url);
  return true;
};

export const resetXuangeneWorkspaceStoreForTests = (): void => {
  requestSequence = 0;
  cachedOrigin = null;
  inFlightOrigin = null;
  useXuangeneWorkspaceStore.setState({
    segment: readXuangeneWorkspaceSegment(),
    platformRequest: null,
    platformOrigin: null,
    collabOrigin: null,
  });
};
