import type { GuestHostSurface } from '@openchamber/sdk';

import { isVSCodeRuntime } from '@/lib/desktop';

export const canUseGuestPageDirtyGuard = (args: {
  surface: GuestHostSurface;
  headless: boolean;
  isPopover: boolean;
}): boolean => (
  args.surface === 'page' && !args.headless && !args.isPopover && !isVSCodeRuntime()
);
