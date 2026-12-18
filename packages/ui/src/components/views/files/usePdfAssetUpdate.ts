import { useCallback, useState } from 'react';

export function usePdfAssetUpdate(fileKey: string | null, revision: string, hasError: boolean) {
  const deferredFile = fileKey && !hasError ? fileKey : null;
  const [held, setHeld] = useState<{ fileKey: string; revision: string } | null>(null);
  if ((held?.fileKey ?? null) !== deferredFile) {
    setHeld(deferredFile === null ? null : { fileKey: deferredFile, revision });
  }
  const applied = held?.fileKey === deferredFile ? held.revision : revision;

  const reload = useCallback(() => {
    if (deferredFile) setHeld({ fileKey: deferredFile, revision });
  }, [deferredFile, revision]);

  return { rawAssetRevision: applied, updateAvailable: applied !== revision, deferred: deferredFile !== null, reload };
}
