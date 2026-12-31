import React from 'react';

import { XUANGENE_GUEST_ID, xuangeneGroupTasks, type XgSidebarTask } from '@/components/session/sidebar/xuangene/xuangeneSidebarModel';
import { toast } from '@/components/ui';
import { XuangeneArrivalCard } from '@/components/xuangene/XuangeneArrivalCard';
import { XuangeneGroupInviteCard } from '@/components/xuangene/XuangeneGroupInviteCard';
import { XuangeneWorkspaceInviteCard } from '@/components/xuangene/XuangeneWorkspaceInviteCard';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestBadgeStore } from '@/lib/guests/badge-store';
import { useGuestsStore } from '@/lib/guests/store';
import {
  getXuangeneGroupInvites, subscribeXuangeneGroupInvites, takeXuangeneGroupInviteArrivals,
  type XuangeneGroupInvite,
} from '@/lib/guests/xuangene/groupInviteFeed';
import { openXuangenePanel } from '@/lib/guests/xuangene/openPanel';
import { setOpenTaskIntent } from '@/lib/guests/xuangene/openTaskIntent';
import { getXuangeneTasks, subscribeXuangeneTasks, takeXuangeneArrivals, takeXuangeneResumeNotices } from '@/lib/guests/xuangene/taskFeed';
import {
  getXuangeneWorkspaceInvites, subscribeXuangeneWorkspaceInvites, takeXuangeneWorkspaceInviteArrivals,
  type XuangeneWorkspaceInvite,
} from '@/lib/guests/xuangene/workspaceInviteFeed';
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

const RE_REMIND_AFTER_MS = 5 * 60_000;

/** The tasks waiting right now; a stopped runtime has no pending list. */
const pendingTaskIdsNow = (): string[] => {
  const section = getXuangeneTasks().section;
  if (section?.kind !== 'groups') return [];
  const pending = section.groups.find((group) => group.id === 'pending');
  return pending ? xuangeneGroupTasks(pending).map((task) => task.taskId) : [];
};

/** What the rail badge counts: waiting tasks plus project group and space invites. */
const pendingTotal = (): number => getXuangeneTasks().pending
  + getXuangeneGroupInvites().invites.length
  + getXuangeneWorkspaceInvites().invites.length;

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
    const reReminderTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const reRemindedOnce = new Set<string>();
    let inviteQueue: XuangeneGroupInvite[] = [];
    let workspaceInviteQueue: XuangeneWorkspaceInvite[] = [];

    const showCard = (
      task: XgSidebarTask,
      { waitingMinutes, showNotificationHint }: { waitingMinutes?: number; showNotificationHint: boolean },
    ): void => {
      showing = true;
      toast.custom((id) => (
        <XuangeneArrivalCard
          task={task}
          waitingMinutes={waitingMinutes}
          showNotificationHint={showNotificationHint}
          onPickUp={() => {
            // The panel picks the directory; the queued handoff must name that
            // same directory, and the workspace the task came from.
            const target = openXuangenePanel(task.directory, { preferLocal: true });
            setOpenTaskIntent({
              taskId: task.taskId,
              directory: task.directory ?? target,
              workspaceId: task.workspaceId,
            });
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
        onDismiss: () => { showing = false; presentNext(); },
        onAutoClose: () => { showing = false; presentNext(); },
      });
    };

    // One reminder, only while the task is still waiting; a card already up
    // drops this chance instead of queueing a third appearance.
    const scheduleReReminder = (task: XgSidebarTask): void => {
      // A second schedule for the same task replaces the old timer; leaving it
      // running would fire a duplicate and delete the new entry instead.
      const previous = reReminderTimers.get(task.taskId);
      if (previous) clearTimeout(previous);
      const handle = setTimeout(() => {
        if (reReminderTimers.get(task.taskId) === handle) reReminderTimers.delete(task.taskId);
        if (reRemindedOnce.has(task.taskId) || showing) return;
        if (!pendingTaskIdsNow().includes(task.taskId)) return;
        reRemindedOnce.add(task.taskId);
        showCard(task, { waitingMinutes: 5, showNotificationHint: false });
      }, RE_REMIND_AFTER_MS);
      reReminderTimers.set(task.taskId, handle);
    };

    const showInviteCard = (invite: XuangeneGroupInvite, showNotificationHint: boolean): void => {
      showing = true;
      toast.custom((id) => (
        <XuangeneGroupInviteCard
          invite={invite}
          showNotificationHint={showNotificationHint}
          onView={() => {
            openXuangenePanel(null);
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
        style: {
          width: '266px',
          padding: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: '10px',
        },
        onDismiss: () => { showing = false; presentNext(); },
        onAutoClose: () => { showing = false; presentNext(); },
      });
    };

    const nextInvite = (): XuangeneGroupInvite | null => {
      if (inviteQueue.length === 0) inviteQueue = takeXuangeneGroupInviteArrivals();
      return inviteQueue.shift() ?? null;
    };

    const showWorkspaceInviteCard = (invite: XuangeneWorkspaceInvite, showNotificationHint: boolean): void => {
      showing = true;
      toast.custom((id) => (
        <XuangeneWorkspaceInviteCard
          invite={invite}
          showNotificationHint={showNotificationHint}
          onView={() => {
            openXuangenePanel(null, { preferLocal: true });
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
        style: {
          width: '266px',
          padding: 0,
          background: 'transparent',
          border: 'none',
          borderRadius: '10px',
        },
        onDismiss: () => { showing = false; presentNext(); },
        onAutoClose: () => { showing = false; presentNext(); },
      });
    };

    const nextWorkspaceInvite = (): XuangeneWorkspaceInvite | null => {
      if (workspaceInviteQueue.length === 0) workspaceInviteQueue = takeXuangeneWorkspaceInviteArrivals();
      return workspaceInviteQueue.shift() ?? null;
    };

    /** Show the queued arrivals, newest first, one card at a time. */
    const presentNext = (): void => {
      // While a card is up, leave the new arrivals queued: they are counted by
      // the badge, not stacked as cards.
      if (showing) return;
      const arrivals = takeXuangeneArrivals();
      if (arrivals.length > 0) {
        const task = newestArrival(arrivals);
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
        showCard(task, { showNotificationHint: showHint });
        scheduleReReminder(task);
        return;
      }
      const invite = nextInvite();
      if (invite) {
        const ui = useUIStore.getState();
        if (ui.nativeNotificationsEnabled && ui.notifyOnTaskArrival) {
          void getRegisteredRuntimeAPIs()?.notifications?.notifyAgentCompletion({
            title: t('sessions.sidebar.xuangene.invite.notifyTitle'),
            body: `${invite.memberName} · ${invite.groupName}`,
            tag: 'xuangene-group-invite',
            kind: 'xuangene-group-invite',
            // No sessionId: the click must open the workbench, not a chat.
            panelId: XUANGENE_GUEST_ID,
            requireHidden: ui.notificationMode !== 'always',
          });
        }
        const showHint = !ui.nativeNotificationsEnabled && !hintShown;
        if (showHint) hintShown = true;
        showInviteCard(invite, showHint);
        return;
      }
      const wsInvite = nextWorkspaceInvite();
      if (!wsInvite) return;
      const ui = useUIStore.getState();
      if (ui.nativeNotificationsEnabled && ui.notifyOnTaskArrival) {
        void getRegisteredRuntimeAPIs()?.notifications?.notifyAgentCompletion({
          title: t('sessions.sidebar.xuangene.workspaceInvite.notifyTitle'),
          body: [wsInvite.workspaceName, wsInvite.inviterName || wsInvite.inviterEmail]
            .filter(Boolean).join(' · ').slice(0, 120),
          tag: 'xuangene-workspace-invite',
          kind: 'xuangene-workspace-invite',
          // No sessionId: the click must open the workbench, not a chat.
          panelId: XUANGENE_GUEST_ID,
          requireHidden: ui.notificationMode !== 'always',
        });
      }
      const showHint = !ui.nativeNotificationsEnabled && !hintShown;
      if (showHint) hintShown = true;
      showWorkspaceInviteCard(wsInvite, showHint);
    };

    /** A return round reported by the feed; it does not wait for the card slot. */
    const drainResumeNotices = (): void => {
      for (const notice of takeXuangeneResumeNotices()) {
        toast.message(t(notice.kind === 'restarted'
          ? 'sessions.sidebar.xuangene.arrival.reworkRestarted'
          : 'sessions.sidebar.xuangene.arrival.reworkResumed', { count: notice.attempt }));
      }
    };

    const onFeed = (): void => {
      // The count comes from the task-list snapshot this reminder already
      // reads; a failed read keeps its last good count, so the icon never goes
      // quiet by accident.
      useGuestBadgeStore.getState().setBadge(XUANGENE_GUEST_ID, pendingTotal() || null);
      drainResumeNotices();
      presentNext();
    };

    // A notice can be queued before this hook ran (or while the locale changed);
    // the first tick after mount shows it instead of losing it.
    drainResumeNotices();
    // Opening the workbench clears the count, and the list only notifies when
    // its content changes: without this, closing it on an unchanged list would
    // leave the rail blank. The rail hides while the workbench is open, so
    // writing it back cannot make it show a number it should not.
    const restoreBadge = (): void => {
      const badges = useGuestBadgeStore.getState();
      const pending = pendingTotal();
      if (pending > 0 && badges.countByGuest[XUANGENE_GUEST_ID] === undefined) {
        badges.setBadge(XUANGENE_GUEST_ID, pending);
      }
    };
    restoreBadge();
    const unsubscribeBadge = useGuestBadgeStore.subscribe(restoreBadge);
    const unsubscribeTasks = subscribeXuangeneTasks(onFeed);
    const unsubscribeInvites = subscribeXuangeneGroupInvites(onFeed);
    const unsubscribeWsInvites = subscribeXuangeneWorkspaceInvites(onFeed);
    return () => {
      unsubscribeTasks();
      unsubscribeInvites();
      unsubscribeWsInvites();
      unsubscribeBadge();
      for (const handle of reReminderTimers.values()) clearTimeout(handle);
      reReminderTimers.clear();
    };
  }, [available, t]);
};
