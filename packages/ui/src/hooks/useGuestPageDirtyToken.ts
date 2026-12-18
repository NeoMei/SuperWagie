import React from 'react';

import { clearGuestPageDirty, setGuestPageDirty } from '@/lib/guests/page-dirty';
import { subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

export const useGuestPageDirtyToken = (args: {
  enabled: boolean;
  guestEnabled: boolean;
  guestId: string;
  frameKey: string;
  src: string | null;
  srcDoc: string | undefined;
}) => {
  const { enabled, guestEnabled, guestId, frameKey, src, srcDoc } = args;
  const tokenRef = React.useRef<symbol>(Symbol());
  const loadedOnceRef = React.useRef(false);
  const helloForCurrentLoadRef = React.useRef(false);
  const helloBeforeLoadRef = React.useRef(false);

  React.useEffect(() => {
    loadedOnceRef.current = false;
    helloForCurrentLoadRef.current = false;
    helloBeforeLoadRef.current = false;
    tokenRef.current = Symbol();
    const clearCurrent = () => {
      clearGuestPageDirty(tokenRef.current);
    };
    if (!enabled || !guestEnabled) {
      return clearCurrent;
    }
    const unsubscribeRuntime = subscribeRuntimeEndpointWillChange(({ runtimeKey: next, previousRuntimeKey }) => {
      if (next !== previousRuntimeKey) clearCurrent();
    });
    return () => {
      unsubscribeRuntime();
      clearCurrent();
    };
  }, [enabled, frameKey, guestEnabled, guestId, src, srcDoc]);

  const handleHello = React.useCallback(() => {
    if (!enabled) return;
    if (!helloForCurrentLoadRef.current) {
      helloForCurrentLoadRef.current = true;
      return;
    }
    clearGuestPageDirty(tokenRef.current);
    tokenRef.current = Symbol();
    if (loadedOnceRef.current) {
      helloBeforeLoadRef.current = true;
    }
  }, [enabled]);

  const handleLoad = React.useCallback(() => {
    if (!enabled) return;
    if (!loadedOnceRef.current) {
      loadedOnceRef.current = true;
      return;
    }
    if (helloBeforeLoadRef.current) {
      helloBeforeLoadRef.current = false;
      helloForCurrentLoadRef.current = true;
      return;
    }
    clearGuestPageDirty(tokenRef.current);
    tokenRef.current = Symbol();
    helloForCurrentLoadRef.current = false;
  }, [enabled]);

  const clear = React.useCallback(() => {
    clearGuestPageDirty(tokenRef.current);
  }, []);

  const report = React.useCallback((runtimeKey: string, requestingGuestId: string, dirty: boolean, reason?: string) => {
    if (!enabled) return;
    setGuestPageDirty(tokenRef.current, { guestId: requestingGuestId, runtimeKey, dirty, reason });
  }, [enabled]);

  return React.useMemo(() => ({ handleHello, handleLoad, clear, report }), [clear, handleHello, handleLoad, report]);
};
