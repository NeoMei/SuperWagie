import { useCallback, useEffect } from 'react';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

export function useWalkthroughCommitDraftMigration(
  directory: string,
  runtimeKey: string,
  commitHash: string | null,
  legacyPaths: ReadonlyMap<string, string>,
) {
  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const newSessionDraftOpen = useSessionUIStore((state) => state.newSessionDraft?.open);
  const effectiveDirectory = useEffectiveDirectory();
  const sessionDirectory = useSessionUIStore(
    useCallback(
      (state) => (currentSessionId ? state.getDirectoryForSession(currentSessionId) : null),
      [currentSessionId],
    ),
  );
  const sessionKey = currentSessionId ?? (newSessionDraftOpen ? 'draft' : null);
  const draftDirectory = sessionDirectory ?? effectiveDirectory;

  useEffect(() => {
    if (!commitHash || !sessionKey || draftDirectory !== directory) return;
    useInlineCommentDraftStore.getState().migrateCommitDraftLabels(
      { directory: draftDirectory, sessionKey, runtimeKey },
      commitHash,
      legacyPaths,
    );
  }, [commitHash, directory, draftDirectory, legacyPaths, runtimeKey, sessionKey]);
}
