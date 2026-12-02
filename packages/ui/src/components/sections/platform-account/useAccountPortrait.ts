import React from 'react';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { readPlatformAvatar, readPlatformProfile, subscribeProfileUpdated, type PlatformProfile } from '@/lib/platformProfile';

export function useAccountPortrait(userId: string | null, revision: number | boolean) {
  const [portrait, setPortrait] = React.useState<{
    profile: PlatformProfile; url: string | null; runtimeCurrent: () => boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!userId) return;
    const runtimeCurrent = captureRuntimeInstance();
    let request: AbortController;
    let objectUrl: string | null = null;
    const clear = () => {
      request?.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    };
    const refresh = async () => {
      clear();
      const controller = new AbortController();
      request = controller;
      const current = () => !controller.signal.aborted && runtimeCurrent();
      setPortrait(null);
      try {
        const profile = await readPlatformProfile(controller.signal);
        if (!current() || profile.id !== userId) return;
        setPortrait({ profile, url: null, runtimeCurrent });
        if (!profile.avatarAvailable) return;
        const avatar = await readPlatformAvatar(controller.signal);
        if (!current()) return;
        objectUrl = URL.createObjectURL(avatar);
        setPortrait({ profile, url: objectUrl, runtimeCurrent });
      } catch { /* Keep the signed-in identity when its optional portrait cannot load. */ }
    };
    void refresh();
    const unsubscribe = subscribeProfileUpdated(id => { if (id === userId && runtimeCurrent()) void refresh(); });
    return () => { unsubscribe(); clear(); };
  }, [userId, revision]);
  return portrait?.profile.id === userId && portrait.runtimeCurrent() ? portrait : null;
}
