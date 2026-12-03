import React from 'react';

import { MarkdownContent } from '@/components/chat/MarkdownRenderer';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useXuangeneTaskDetailStore } from '@/lib/guests/xuangene/taskDetailStore';
import { useI18n } from '@/lib/i18n';

/**
 * The panel's task description at full size. It renders text the panel sent;
 * Markdown parsing and sanitizing stay in the host's renderer, so the panel
 * never produces HTML.
 */
export const XuangeneTaskDetailDialog: React.FC = () => {
  const { t } = useI18n();
  const detail = useXuangeneTaskDetailStore((state) => state.detail);
  const close = useXuangeneTaskDetailStore((state) => state.close);

  return (
    <Dialog open={detail !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-3xl">
        {detail ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('sessions.sidebar.xuangene.detail.title')}</DialogTitle>
            </DialogHeader>
            <div className="min-w-0 truncate text-foreground typography-ui-label" title={detail.title}>
              {detail.title}
            </div>
            <div data-xuangene-detail-body className="max-h-[60vh] min-w-0 overflow-y-auto">
              <MarkdownContent content={detail.body} />
            </div>
            <DialogFooter className="flex-row items-center justify-between gap-3">
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 text-muted-foreground typography-micro">
                  {t('sessions.sidebar.xuangene.detail.taskId')}
                </span>
                <code className="select-text break-all text-[11px] text-muted-foreground">{detail.taskId}</code>
              </div>
              <Button variant="outline" size="sm" onClick={close}>
                {t('sessions.sidebar.xuangene.detail.close')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
