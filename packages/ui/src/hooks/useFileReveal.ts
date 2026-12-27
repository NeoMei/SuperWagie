import React from 'react';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { FilesAPI } from '@/lib/api/types';
import { isBrowserClientRuntime, isDesktopLocalOriginActive, isDesktopShell } from '@/lib/desktop';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { traitsOf } from '@/lib/locations/traits';
import { isSshForwardedRuntime, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { getRevealLabelKey } from '@/lib/utils';

type FileManager = 'finder' | 'explorer' | 'other';

const filesOnThisComputer = (directory: string): boolean => {
  if (traitsOf(directory).foreignDisk) return false;
  if (!isDesktopShell()) return true;
  return isDesktopLocalOriginActive() && !isSshForwardedRuntime();
};

function useReportedFileManager(getFileManager: FilesAPI['getFileManager']): FileManager | null {
  const [fileManager, setFileManager] = React.useState<FileManager | null>(null);

  React.useEffect(() => {
    if (!getFileManager) return;
    let query: AbortController | undefined;
    const refresh = () => {
      query?.abort();
      query = new AbortController();
      const { signal } = query;
      setFileManager(null);
      void getFileManager(signal).then((manager) => {
        if (!signal.aborted) setFileManager(manager);
      }).catch(() => {});
    };
    refresh();
    const unsubscribe = subscribeRuntimeEndpointChanged(refresh);
    return () => {
      unsubscribe();
      query?.abort();
    };
  }, [getFileManager]);

  return fileManager;
}

export function useFileReveal(directory: string) {
  const { files, runtime } = useRuntimeAPIs();
  const { t } = useI18n();
  const fileManager = useReportedFileManager(files.getFileManager);
  const canReveal = Boolean(files.revealPath)
    && !isBrowserClientRuntime(runtime.platform)
    && filesOnThisComputer(directory)
    && (!files.getFileManager || Boolean(fileManager));
  const revealLabelKey: I18nKey = fileManager === 'finder' ? 'common.revealPath.finder'
    : fileManager === 'explorer' ? 'common.revealPath.fileExplorer'
    : fileManager === 'other' ? 'common.revealPath.fileManager'
    : getRevealLabelKey();
  const handleRevealPath = React.useCallback((path: string) => {
    const showFailure = () => toast.error(t('sidebarFilesTree.toast.revealFailed'));
    void files.revealPath?.(path).then((result) => {
      if (result && result.success === false) showFailure();
    }, showFailure);
  }, [files, t]);
  return { canReveal, revealLabelKey, handleRevealPath };
}
