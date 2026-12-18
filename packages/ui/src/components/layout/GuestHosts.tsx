import React from 'react';

import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestDialogStore } from '@/lib/guests/dialog-store';
import { useGuestPageDirtyStore } from '@/lib/guests/page-dirty';
import { useGuestResolveHostStore } from '@/lib/guests/run-command';
import { useGuestActionHostStore } from '@/lib/guests/run-action';
import { useGuestsStore } from '@/lib/guests/store';
import { pluginModeFromId } from '@/lib/surfaces/modes';

// Guest surfaces load on demand: nothing here is paid for until an extension
// contributes an action or a command and the user uses it. A background entry
// that declares `when: "always"` is the one exception.
const GuestAttachDialog = React.lazy(() => import('./GuestAttachDialog').then((module) => ({ default: module.GuestAttachDialog })));
const GuestPageLeaveDialog = React.lazy(() => import('./GuestPageLeaveDialog').then((module) => ({ default: module.GuestPageLeaveDialog })));
const PluginPane = React.lazy(() => import('./PluginPane').then((module) => ({ default: module.PluginPane })));

/** Off-screen, inert: a frame the user never sees and the page never reaches. */
const HiddenGuestFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div aria-hidden="true" inert className="pointer-events-none fixed top-0 -inset-s-[9999px] h-px w-px overflow-hidden">
    {children}
  </div>
);

/**
 * Frames that belong to no particular column: attach dialogs, temporary
 * background actions, the hidden pane used by slash commands, and the
 * always-on background entries.
 */
export const GuestHosts: React.FC = () => {
  const dialogRequest = useGuestDialogStore((state) => state.request);
  const closeDialog = useGuestDialogStore((state) => state.close);
  const resolveGuestId = useGuestResolveHostStore((state) => state.guestId);
  const actionRequests = useGuestActionHostStore((state) => state.requests);
  const confirmingPageLeave = useGuestPageDirtyStore((state) => Boolean(state.pendingLeave));
  const guests = useGuestsStore((state) => state.guests);
  // Only the extension that asked for it pays for a permanent frame; the
  // default `action` entry stays on demand.
  const persistent = guests.filter((guest) => guest.backgroundWhen === 'always'
    && guest.backgroundEntry !== undefined && isGuestActive(guest));

  return (
    <>
      {persistent.map((guest) => (
        <HiddenGuestFrame key={guest.id}>
          <React.Suspense fallback={null}>
            <PluginPane mode={pluginModeFromId(guest.id)} surface="background" headless />
          </React.Suspense>
        </HiddenGuestFrame>
      ))}
      {actionRequests.map((request) => (
        <HiddenGuestFrame key={request.id}>
          <React.Suspense fallback={null}>
            <PluginPane mode={pluginModeFromId(request.guestId)} surface="background" headless backgroundAction={request} />
          </React.Suspense>
        </HiddenGuestFrame>
      ))}
      {dialogRequest ? (
        <React.Suspense fallback={null}>
          <GuestAttachDialog
            guestId={dialogRequest.guestId}
            item={dialogRequest.item}
            onOpenChange={(open) => {
              if (!open) closeDialog();
            }}
          />
        </React.Suspense>
      ) : null}
      {confirmingPageLeave ? (
        <React.Suspense fallback={null}>
          <GuestPageLeaveDialog />
        </React.Suspense>
      ) : null}
      {resolveGuestId ? (
        <div aria-hidden="true" className="pointer-events-none fixed top-0 -inset-s-[9999px] h-px w-px overflow-hidden">
          <React.Suspense fallback={null}>
            <PluginPane mode={pluginModeFromId(resolveGuestId)} surface="panel" headless />
          </React.Suspense>
        </div>
      ) : null}
    </>
  );
};
