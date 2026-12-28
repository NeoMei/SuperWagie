import React from 'react';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import type { FilesAPI } from '@/lib/api/types';
import { copyTextToClipboard } from '@/lib/clipboard';
import { isDesktopLocalOriginActive } from '@/lib/desktop';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { traitsOf } from '@/lib/locations/traits';
import { getRelativeFilePath, isFilePathWithinDirectory, normalizeFilePath } from '@/lib/path-utils';

import { FileOpenInAppsMenuItems } from './FileOpenInAppsMenuItems';

type FileTreeRowNode = {
  name: string;
  path: string;
  type: 'file' | 'directory';
  extension?: string;
  relativePath?: string;
};

const getDisplayPath = (root: string | null, path: string): string => {
  if (!path) return '';
  const normalizedPath = normalizeFilePath(path);
  if (!root || !isFilePathWithinDirectory(normalizedPath, root)) return normalizedPath;
  return getRelativeFilePath(normalizedPath, root);
};

export const FileTreeRowMenuItems: React.FC<{
  Item: React.ElementType;
  Separator: React.ElementType;
  submenu: (label: string, icon: React.ComponentProps<typeof Icon>['name'], items: React.ReactNode) => React.ReactNode;
  node: FileTreeRowNode;
  root: string;
  isBrowserClient: boolean;
  permissions: { canRename: boolean; canCreateFile: boolean; canCreateFolder: boolean; canDelete: boolean; canReveal: boolean };
  revealLabelKey: I18nKey;
  downloadFile?: FilesAPI['downloadFile'];
  canUploadHere: boolean;
  onOpenDialog: (type: 'createFile' | 'createFolder' | 'rename' | 'delete', data: { path: string; name?: string; type?: 'file' | 'directory' }) => void;
  onRevealPath: (path: string) => void;
  onPickFiles: (directory: string) => void;
  t: ReturnType<typeof useI18n>['t'];
}> = ({
  Item,
  Separator,
  submenu,
  node,
  root,
  isBrowserClient,
  permissions,
  revealLabelKey,
  downloadFile,
  canUploadHere,
  onOpenDialog,
  onRevealPath,
  onPickFiles,
  t,
}) => {
  const isDir = node.type === 'directory';
  const { canRename, canCreateFile, canCreateFolder, canDelete, canReveal } = permissions;
  const stop = (action: () => void) => (event: React.MouseEvent) => { event.stopPropagation(); action(); };
  const copy = (text: string, successMessage: I18nKey) => {
    void copyTextToClipboard(text).then((result) => {
      if (result.ok) {
        toast.success(t(successMessage));
        return;
      }
      toast.error(t('sidebarFilesTree.toast.copyFailed'));
    });
  };
  const canOpenInDesktopApp = !isDir && isDesktopLocalOriginActive() && !traitsOf(root).foreignDisk;
  return (
    <>
      {canRename && (
        <Item onClick={stop(() => onOpenDialog('rename', node))}>
          <Icon name="edit" className="me-2 size-4" /> {t('sidebarFilesTree.menu.rename')}
        </Item>
      )}
      <Item onClick={stop(() => copy(node.path, 'sidebarFilesTree.toast.pathCopied'))}>
        <Icon name="file-copy" className="me-2 size-4" /> {t('sidebarFilesTree.menu.copyPath')}
      </Item>
      <Item onClick={stop(() => copy(getDisplayPath(root, node.path) || node.path, 'filesView.toast.relativePathCopied'))}>
        <Icon name="file-copy-2" className="me-2 size-4" /> {t('filesView.tree.menu.copyRelativePath')}
      </Item>
      {!isDir && downloadFile && (
        <Item onClick={stop(() => {
          void downloadFile(node.path, root ? { directory: root } : undefined).catch((error) => {
            console.error('Download failed:', error);
            toast.error(t('sidebarFilesTree.toast.operationFailed'));
          });
        })}>
          <Icon name="download" className="me-2 size-4" /> {t(isBrowserClient ? 'sidebarFilesTree.menu.download' : 'sidebarFilesTree.menu.save')}
        </Item>
      )}
      {canReveal && (
        <Item onClick={stop(() => onRevealPath(node.path))}>
          <Icon name="folder-received" className="me-2 size-4" /> {t(revealLabelKey)}
        </Item>
      )}
      {canOpenInDesktopApp && submenu(t('filesView.editor.openInDesktopApp'), 'external-link', (
        <FileOpenInAppsMenuItems Item={Item} Separator={Separator} path={node.path} iconClassName="me-2 size-4" />
      ))}
      {isDir && (canCreateFile || canCreateFolder || canUploadHere) && (
        <>
          <Separator />
          {canCreateFile && (
            <Item onClick={stop(() => onOpenDialog('createFile', node))}>
              <Icon name="file-add" className="me-2 size-4" /> {t('sidebarFilesTree.menu.newFile')}
            </Item>
          )}
          {canCreateFolder && (
            <Item onClick={stop(() => onOpenDialog('createFolder', node))}>
              <Icon name="folder-add" className="me-2 size-4" /> {t('sidebarFilesTree.menu.newFolder')}
            </Item>
          )}
          {canUploadHere && (
            <Item onClick={stop(() => onPickFiles(node.path))}>
              <Icon name="upload-2" className="me-2 size-4" /> {t('sidebarFilesTree.menu.uploadFiles')}
            </Item>
          )}
        </>
      )}
      {canDelete && (
        <>
          <Separator />
          <Item onClick={stop(() => onOpenDialog('delete', node))} className="text-destructive focus:text-destructive">
            <Icon name="delete-bin" className="me-2 size-4" /> {t('sidebarFilesTree.menu.delete')}
          </Item>
        </>
      )}
    </>
  );
};
