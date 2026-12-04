import React from 'react';

import { useGuestScopeSync } from '@/hooks/useGuestScopeSync';
import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestDialogStore } from '@/lib/guests/dialog-store';
import { useGuestResolveHostStore } from '@/lib/guests/run-command';
import { useGuestActionHostStore } from '@/lib/guests/run-action';
import { useGuestsStore } from '@/lib/guests/store';
import { pluginModeFromId } from '@/lib/surfaces/modes';

const GuestAttachDialog = React.lazy(() => import('./GuestAttachDialog').then((module) => ({ default: module.GuestAttachDialog })));
const PluginPane = React.lazy(() => import('./PluginPane').then((module) => ({ default: module.PluginPane })));

const GuestScopeSync: React.FC = () => {
  useGuestScopeSync();
  return null;
};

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
  const guests = useGuestsStore((state) => state.guests);
  // Only the extension that asked for it pays for a permanent frame; the
  // default `action` entry stays on demand.
  const persistent = guests.filter((guest) => guest.backgroundWhen === 'always'
    && guest.backgroundEntry !== undefined && isGuestActive(guest));

  return (
    <>
      <GuestScopeSync />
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
