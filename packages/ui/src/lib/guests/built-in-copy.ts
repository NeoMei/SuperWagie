import { CREATION_GUEST_ID } from '@/lib/creation';
import type { I18nKey } from '@/lib/i18n';
import type { GuestActionContribution } from '@openchamber/sdk';
import type { InstalledGuest } from './types';

/** App-owned manifest copy follows the host language; external manifests stay literal. */
export const localizeBuiltInGuest = (
  guest: InstalledGuest,
  t: (key: I18nKey) => string,
): InstalledGuest => {
  if (guest.source !== 'bundled') return guest;
  if (guest.id === 'openchamber-builtin-workbench') {
    return {
      ...guest,
      name: t('builtins.workbench.name'),
      pageTitle: t('builtins.workbench.page'),
    };
  }
  if (guest.id === 'openchamber-builtin-xuangene') {
    return {
      ...guest,
      name: t('builtins.xuangene.name'),
      pageTitle: t('builtins.xuangene.page'),
    };
  }
  if (guest.id === CREATION_GUEST_ID) {
    return { ...guest, name: t('builtins.creation.name'), pageTitle: t('builtins.creation.name') };
  }
  if (guest.id === 'openchamber-builtin-agentwiki') {
    return {
      ...guest,
      name: t('builtins.agentwiki.name'),
      pageTitle: t('builtins.agentwiki.page'),
    };
  }
  if (guest.id === 'openchamber-builtin-cua') {
    return {
      ...guest,
      name: t('builtins.cua.name'),
      pageTitle: t('builtins.cua.page'),
    };
  }
  if (guest.id === 'openchamber-builtin-browserskill') {
    return {
      ...guest,
      name: t('builtins.browserskill.name'),
      pageTitle: t('builtins.browserskill.page'),
    };
  }
  if (guest.id === 'openchamber-builtin-superpilot') {
    return {
      ...guest,
      name: t('builtins.superpilot.name'),
      pageTitle: t('builtins.superpilot.page'),
    };
  }
  return guest;
};

/** Display copy is separate from the manifest declaration checked by the executor. */
export const guestActionLabel = (guest: InstalledGuest, action: GuestActionContribution, t: (key: I18nKey) => string): string => (
  guest.source === 'bundled' && guest.id === 'openchamber-builtin-workbench' && action.id === 'save-task'
    ? t('builtins.workbench.saveTask')
    : action.label
);
