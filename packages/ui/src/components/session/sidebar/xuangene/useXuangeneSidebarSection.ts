import React from 'react';

import { isGuestActive } from '@/lib/guests/capabilities';
import { loadGuestServiceStatus, proxyGuestServiceRequest } from '@/lib/guests/service';
import { useGuestsStore } from '@/lib/guests/store';
import {
  XUANGENE_GUEST_ID, parseXuangeneTasks, xuangeneTickPlan,
  type XgSidebarMessageId, type XgSidebarSection,
} from './xuangeneSidebarModel';

const POLL_MS = 30_000;

const message = (messageId: XgSidebarMessageId): XgSidebarSection => ({ kind: 'message', total: 0, messageId });

/**
 * Reads the task list while the sidebar is mounted. The service status is read
 * first: a stopped runtime is a line in the section, never a repeating failed
 * `/tasks` request. A failed refresh keeps the last good list.
 */
export const useXuangeneSidebarSection = (): XgSidebarSection | null => {
  const guest = useGuestsStore((state) => state.guests.find((entry) => entry.id === XUANGENE_GUEST_ID));
  const available = guest !== undefined && isGuestActive(guest) && guest.service !== undefined;
  const [section, setSection] = React.useState<XgSidebarSection | null>(null);

  React.useEffect(() => {
    if (!available) {
      setSection(null);
      return;
    }
    let stopped = false;
    let running = false;
    let timer: number | null = null;

    const later = (): void => {
      if (stopped) return;
      timer = window.setTimeout(() => { void tick(); }, POLL_MS);
    };

    const tick = async (): Promise<void> => {
      timer = null;
      if (stopped || running || document.visibilityState === 'hidden') return;
      running = true;
      try {
        const status = await loadGuestServiceStatus(XUANGENE_GUEST_ID);
        if (stopped) return;
        const service = status.ok ? status.result.status : null;
        const plan = xuangeneTickPlan(service);
        if (!plan.readTasks) {
          const id = plan.messageId;
          setSection((current) => (current?.kind === 'message' && current.messageId === id ? current : message(id)));
          return;
        }
        const answer = await proxyGuestServiceRequest(XUANGENE_GUEST_ID, { method: 'GET', path: '/tasks' });
        if (stopped) return;
        if (!answer.ok || answer.result.status >= 400) {
          // A failed refresh must not empty the section.
          setSection((current) => (current?.kind === 'groups' ? current : message('unreachable')));
          return;
        }
        const next = parseXuangeneTasks(answer.result.body);
        setSection((current) => next ?? (current?.kind === 'groups' ? current : message('unreachable')));
      } finally {
        running = false;
        later();
      }
    };

    void tick();
    const onVisible = (): void => {
      if (document.visibilityState !== 'hidden' && timer === null && !running) void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [available]);

  return available ? section : null;
};
