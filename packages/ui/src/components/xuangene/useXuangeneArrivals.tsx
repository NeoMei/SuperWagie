import React from 'react';

import { XUANGENE_GUEST_ID, type XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { toast } from '@/components/ui';
import { XuangeneArrivalCard } from '@/components/xuangene/XuangeneArrivalCard';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestsStore } from '@/lib/guests/store';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { subscribeXuangeneTasks, takeXuangeneArrivals } from '@/lib/guests/xuangene/taskFeed';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';

// The hint is an onboarding nudge, not a per-task nag: one process shows it once.
let hintShown = false;

/** Test-only: lets each case start from a fresh process. */
export const resetXuangeneArrivalHintForTests = (): void => {
  hintShown = false;
};

const timeOf = (task: XgSidebarTask): number => {
  const at = task.time ? Date.parse(task.time) : Number.NaN;
  return Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY;
};

/**
 * One card at a time. The feed already sorts a batch newest first, while later
 * batches append, so pick by time instead of by position.
 */
const newestArrival = (arrivals: XgSidebarTask[]): XgSidebarTask => arrivals.reduce(
  (latest, task) => (timeOf(task) >= timeOf(latest) ? task : latest),
);

/**
 * The app-wide arrival reminder. It rides the same feed as the sidebar and is
 * gated like the sidebar hook, so an extension nobody enabled costs nothing.
 */
export const useXuangeneArrivals = (): void => {
  const { t } = useI18n();
  const guest = useGuestsStore((state) => state.guests.find((entry) => entry.id === XUANGENE_GUEST_ID));
  const available = guest !== undefined && isGuestActive(guest) && guest.service !== undefined;

  React.useEffect(() => {
    if (!available) return;
    let showing = false;
    const unsubscribe = subscribeXuangeneTasks(() => {
      // While a card is up, leave the new arrivals queued: they are counted by
      // the badge, not stacked as cards.
      if (showing) return;
      const arrivals = takeXuangeneArrivals();
      if (arrivals.length === 0) return;
      const task = newestArrival(arrivals);
      showing = true;
      const ui = useUIStore.getState();
      if (ui.nativeNotificationsEnabled && ui.notifyOnTaskArrival) {
        void getRegisteredRuntimeAPIs()?.notifications?.notifyAgentCompletion({
          title: t('sessions.sidebar.xuangene.arrival.notifyTitle'),
          body: task.title.slice(0, 120),
          tag: 'xuangene-arrival',
          kind: 'xuangene-task-arrival',
          // No sessionId: the click must open the workbench, not a chat.
          panelId: XUANGENE_GUEST_ID,
          directory: task.directory ?? undefined,
          requireHidden: ui.notificationMode !== 'always',
        });
      }
      const showHint = !ui.nativeNotificationsEnabled && !hintShown;
      if (showHint) hintShown = true;
      toast.custom((id) => (
        <XuangeneArrivalCard
          task={task}
          showNotificationHint={showHint}
          onPickUp={() => {
            openXuangenePanel(task.directory);
            toast.dismiss(id);
          }}
          onLater={() => toast.dismiss(id)}
          onEnableNotifications={() => {
            const current = useUIStore.getState();
            current.setSettingsPage('notifications');
            current.setSettingsDialogOpen(true);
            toast.dismiss(id);
          }}
        />
      ), {
        duration: 8000,
        unstyled: true,
        closeButton: false,
        // The card draws its own surface; the toast just carries it to the corner.
        style: {
          width: '266px',
          padding: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: '10px',
        },
        onDismiss: () => { showing = false; },
        onAutoClose: () => { showing = false; },
      });
    });
    return unsubscribe;
  }, [available, t]);
};
