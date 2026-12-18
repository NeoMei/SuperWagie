import React from 'react';
import { hasGuestPage, resolveAttachMode, type AttachMode } from '@openchamber/sdk';

import type { IconName } from '@/components/icon/icons';
import { isVSCodeRuntime } from '@/lib/desktop';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { guestActionEntries, type GuestActionEntry } from '@/lib/guests/actions';
import { isGuestActive } from '@/lib/guests/capabilities';
import { useIsGuestPageDirty } from '@/lib/guests/page-dirty';
import { localizeBuiltInGuest } from '@/lib/guests/built-in-copy';
import { useI18n } from '@/lib/i18n';
import { guestCommandEntries, type GuestCommandEntry } from '@/lib/guests/commands';
import { guestPackageIconSrc, resolveGuestIconName } from '@/lib/guests/icon';
import { enabledGuestSurfaces } from '@/lib/guests/surfaces';
import { CREATION_GUEST_ID } from '@/lib/creation';
import { loadGuestCatalog } from '@/lib/guests/load-catalog';
import { useGuestsStore } from '@/lib/guests/store';
import type { InstalledGuest } from '@/lib/guests/types';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import type { ContextSurfaceDescriptor } from '@/lib/surfaces/registry';

export type GuestAttachItem = {
  id: string;
  name: string;
  icon: IconName;
  iconSrc?: string;
  mode: AttachMode;
};

const EMPTY_ACTIONS: GuestActionEntry[] = [];
const EMPTY_COMMANDS: GuestCommandEntry[] = [];

const useGuestEntries = () => {
  const guests = useGuestsStore((state) => state.guests);
  const { t } = useI18n();
  return React.useMemo(() => guests.map((guest) => localizeBuiltInGuest(guest, t)), [guests, t]);
};

/** The catalog, loaded on mount and reloaded on a runtime switch. */
const useGuestCatalog = () => {
  const guests = useGuestEntries();
  const [runtimeKey, setRuntimeKey] = React.useState(getRuntimeKey);

  React.useEffect(() => {
    void loadGuestCatalog();
    return subscribeRuntimeEndpointChanged((detail) => {
      setRuntimeKey(detail.runtimeKey);
      void loadGuestCatalog();
    });
  }, []);

  return { guests, runtimeKey };
};

export const useGuestSurfaces = (): ContextSurfaceDescriptor[] => {
  const { guests, runtimeKey } = useGuestCatalog();

  return React.useMemo(() => {
    // The workbench and creation are pages reached from the session list; their
    // panel entries only exist because a page needs one, and neither takes a
    // rail slot.
    return enabledGuestSurfaces(guests, getRuntimeUrlResolver().authenticatedAsset)
      .filter((surface) => surface.id !== `plugin:${CREATION_GUEST_ID}`
        && surface.id !== 'plugin:openchamber-builtin-workbench');
    // runtimeKey: the asset resolver answers for the active runtime, so a switch recomputes the list.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [guests, runtimeKey]);
};

export const useGuestPages = () => {
  const guests = useGuestEntries();
  return React.useMemo(() => {
    if (isVSCodeRuntime() || isMobileSurfaceRuntime()) return [];
    return guests.filter((guest) => guest.pageEntry && isGuestActive(guest));
  }, [guests]);
};

export const useOpenGuestPage = (openGuestPageId: string | null): InstalledGuest | null => {
  const scopedPages = useGuestPages();
  const allGuests = useGuestsStore((state) => state.guests);
  const dirty = useIsGuestPageDirty(openGuestPageId);
  const { t } = useI18n();
  return React.useMemo(() => {
    if (!openGuestPageId || isVSCodeRuntime() || isMobileSurfaceRuntime()) return null;
    const scoped = scopedPages.find((guest) => guest.id === openGuestPageId);
    if (scoped) return scoped;
    if (!dirty) return null;
    const fallback = allGuests.find((guest) => guest.id === openGuestPageId);
    return fallback && fallback.pageEntry && isGuestActive(fallback)
      ? localizeBuiltInGuest(fallback, t)
      : null;
  }, [allGuests, dirty, openGuestPageId, scopedPages, t]);
};

const EMPTY_STATUS_SECTIONS: InstalledGuest[] = [];

/**
 * Active guests that contribute a Work Status section. Empty on VS Code and
 * mobile, which never mount guests (the panel itself is web/desktop only).
 * Reads the store only; the rail owns loading the catalog.
 */
export const useGuestStatusSections = (): InstalledGuest[] => {
  const guests = useGuestEntries();
  return React.useMemo(() => {
    if (isVSCodeRuntime() || isMobileSurfaceRuntime()) return EMPTY_STATUS_SECTIONS;
    const sections = guests.filter((guest) => (guest.statusEntry || guest.statusSource) && isGuestActive(guest));
    return sections.length > 0 ? sections : EMPTY_STATUS_SECTIONS;
  }, [guests]);
};

/**
 * Message and session menu entries from active guests. Empty on VS Code and
 * mobile, which never mount guests. Reads the store only: every transcript
 * row and sidebar row calls this, and the rail (`useGuestSurfaces`) already
 * owns loading the catalog and following runtime switches. The store is
 * emptied on a switch, so a memo on `guests` alone stays current.
 */
export const useGuestActions = (): GuestActionEntry[] => {
  const guests = useGuestsStore((state) => state.guests);

  return React.useMemo(() => {
    if (isVSCodeRuntime() || isMobileSurfaceRuntime()) return EMPTY_ACTIONS;
    const entries = guestActionEntries(guests, getRuntimeUrlResolver().authenticatedAsset);
    return entries.length > 0 ? entries : EMPTY_ACTIONS;
  }, [guests]);
};

/**
 * Slash commands from active guests, minus any name in `reservedNames` (the
 * composer's own commands, OpenCode commands, skills). Empty on VS Code and
 * mobile. Store read only, like `useGuestActions`.
 */
export const useGuestCommands = (reservedNames: ReadonlySet<string>): GuestCommandEntry[] => {
  const guests = useGuestEntries();

  return React.useMemo(() => {
    if (isVSCodeRuntime() || isMobileSurfaceRuntime()) return EMPTY_COMMANDS;
    const entries = guestCommandEntries(guests, reservedNames);
    return entries.length > 0 ? entries : EMPTY_COMMANDS;
  }, [guests, reservedNames]);
};

export const useGuestAttachItems = (): GuestAttachItem[] => {
  const { guests, runtimeKey } = useGuestCatalog();

  return React.useMemo(() => {
    if (isVSCodeRuntime() || isMobileSurfaceRuntime()) return [];
    const authenticatedAsset = getRuntimeUrlResolver().authenticatedAsset;
    const items: GuestAttachItem[] = [];
    for (const guest of guests) {
      if (!isGuestActive(guest) || !hasGuestPage({ panel: guest })) continue;
      const mode = resolveAttachMode(guest.attach);
      if (!mode) continue;
      items.push({
        id: guest.id,
        name: guest.name,
        icon: resolveGuestIconName(guest.icon),
        iconSrc: guestPackageIconSrc(guest.id, guest.icon, authenticatedAsset),
        mode,
      });
    }
    return items;
    // runtimeKey: the asset resolver answers for the active runtime, so a switch recomputes the list.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [guests, runtimeKey]);
};
