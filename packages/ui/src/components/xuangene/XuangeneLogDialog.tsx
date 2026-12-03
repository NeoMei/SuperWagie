import React, { useCallback, useEffect, useRef, useState } from 'react';

import { XUANGENE_GUEST_ID } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { copyTextToClipboard } from '@/lib/clipboard';
import { proxyGuestServiceRequest } from '@/lib/guests/service';
import { useXuangeneLogDialogStore } from '@/lib/guests/xuangene/logDialogStore';
import { useI18n } from '@/lib/i18n';

const POLL_MS = 2_000;
const BOTTOM_SLACK_PX = 8;
const NOTICE_MS = 3_000;

const clockOf = (date: Date): string => (
  [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
);

const sizeOf = (text: string): string => {
  const bytes = new TextEncoder().encode(text).length;
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
};

/**
 * The CLI's daemon.log at full size. It reads through the host's service proxy,
 * so it keeps working when the panel that opened it is gone, and it polls only
 * while the window is up and the user is not reading.
 */
export const XuangeneLogDialog: React.FC = () => {
  const { t } = useI18n();
  const isOpen = useXuangeneLogDialogStore((state) => state.isOpen);
  const close = useXuangeneLogDialogStore((state) => state.close);
  const preRef = useRef<HTMLPreElement | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastAt, setLastAt] = useState<string | null>(null);

  // A selection or a scroll away from the bottom freezes the window: replacing
  // the text under a half-dragged selection is how a copy ends up truncated.
  const evaluate = useCallback((): void => {
    const el = preRef.current;
    if (!el) return;
    const selection = document.getSelection();
    const selected = Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0
      && selection.anchorNode !== null && el.contains(selection.anchorNode));
    const away = el.scrollHeight - el.scrollTop - el.clientHeight > BOTTOM_SLACK_PX;
    setHasSelection(selected);
    setPaused(selected || away);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onSelection = (): void => evaluate();
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, [isOpen, evaluate]);

  useEffect(() => {
    if (!isOpen || paused) return;
    let cancelled = false;
    let timer = 0;
    let loading = false;
    const schedule = (): void => {
      if (cancelled || document.visibilityState === 'hidden') return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void load(); }, POLL_MS);
    };
    const load = async (): Promise<void> => {
      if (loading) return;
      loading = true;
      const result = await proxyGuestServiceRequest(XUANGENE_GUEST_ID, { method: 'GET', path: '/logs' });
      loading = false;
      if (cancelled) return;
      if (result.ok && result.result.status < 400) {
        setText(result.result.body);
        setFailed(false);
        setLastAt(clockOf(new Date()));
      } else {
        // Keep the last good text: a failed read is a note, not an empty screen.
        setFailed(true);
      }
      schedule();
    };
    const onVisibility = (): void => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'hidden') void load();
    };
    void load();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isOpen, paused]);

  useEffect(() => {
    if (!isOpen || paused) return;
    const el = preRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, isOpen, paused]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (isOpen) return;
    setText(null);
    setFailed(false);
    setPaused(false);
    setHasSelection(false);
    setNotice(null);
    setLastAt(null);
  }, [isOpen]);

  const follow = (): void => {
    document.getSelection()?.removeAllRanges();
    setHasSelection(false);
    const el = preRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    evaluate();
  };

  const copy = async (): Promise<void> => {
    const el = preRef.current;
    const selection = document.getSelection();
    let selected = '';
    if (selection && !selection.isCollapsed && el
      && selection.anchorNode !== null && el.contains(selection.anchorNode)) {
      selected = selection.toString();
    }
    const value = selected || text || '';
    if (!value) return;
    const result = await copyTextToClipboard(value);
    if (!result.ok) {
      setNotice(t('sessions.sidebar.xuangene.log.copyFailed'));
      return;
    }
    const lines = selected.split('\n').length;
    setNotice(selected
      ? (lines === 1
        ? t('sessions.sidebar.xuangene.log.copiedSelection')
        : t('sessions.sidebar.xuangene.log.copiedSelectionMany', { lines }))
      : t('sessions.sidebar.xuangene.log.copiedAll', { size: sizeOf(value) }));
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('sessions.sidebar.xuangene.log.title')}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={follow}>
            {t('sessions.sidebar.xuangene.log.follow')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { void copy(); }}
          >
            {t(hasSelection ? 'sessions.sidebar.xuangene.log.copySelection' : 'sessions.sidebar.xuangene.log.copy')}
          </Button>
          {paused ? (
            <span className="text-status-warning typography-micro">
              {t(hasSelection
                ? 'sessions.sidebar.xuangene.log.pausedSelection'
                : 'sessions.sidebar.xuangene.log.pausedScroll')}
            </span>
          ) : null}
        </div>
        <pre
          ref={preRef}
          data-xuangene-log
          onScroll={evaluate}
          className="max-h-[60vh] min-h-[30vh] select-text overflow-auto whitespace-pre rounded-md border border-border bg-background p-3 font-mono text-[11px] leading-relaxed"
        >
          {text === null
            ? (failed ? t('sessions.sidebar.xuangene.log.unavailable') : null)
            : (text || t('sessions.sidebar.xuangene.log.empty'))}
        </pre>
        <div className="flex min-h-5 items-center gap-2">
          {notice ? <span role="status" className="text-muted-foreground typography-micro">{notice}</span> : null}
          {failed && text !== null ? (
            <span className="text-status-warning typography-micro">{t('sessions.sidebar.xuangene.log.unavailable')}</span>
          ) : null}
        </div>
        <DialogFooter className="flex-row items-center justify-between gap-3">
          <span className="text-muted-foreground typography-micro">
            {lastAt ? (paused
              ? t('sessions.sidebar.xuangene.log.pausedAt', { time: lastAt })
              : `${t('sessions.sidebar.xuangene.log.every')} · ${lastAt}`) : null}
          </span>
          <Button variant="outline" size="sm" onClick={close}>
            {t('sessions.sidebar.xuangene.log.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
