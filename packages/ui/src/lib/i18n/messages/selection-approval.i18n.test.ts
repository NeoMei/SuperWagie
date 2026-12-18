import { describe, expect, test } from 'bun:test';

import { selectionApprovalI18n } from './selection-approval.i18n';

const locales = ['en', 'zh-CN'] as const;

describe('selection quick replies translations', () => {
  test('provides every key in every supported locale, translated', () => {
    const english: Record<string, string> = selectionApprovalI18n.en;
    const keys = Object.keys(english);
    expect(keys.length).toBeGreaterThan(0);
    for (const locale of locales) {
      const translated: Record<string, string> = selectionApprovalI18n[locale];
      expect(Object.keys(translated)).toEqual(keys);
      for (const key of keys) {
        const value = translated[key];
        expect(value).toBeTruthy();
        if (locale !== 'en') expect(value).not.toBe(english[key]);
      }
    }
  });

  test('indexed aria labels keep their {index} placeholder in every locale', () => {
    const indexedKeys = [
      'settings.openchamber.visual.field.selectionQuickReplyPromptAria',
      'settings.openchamber.visual.field.selectionQuickReplyIconAria',
      'settings.openchamber.visual.field.selectionQuickReplyRemoveAria',
    ] as const;
    for (const locale of locales) {
      for (const key of indexedKeys) {
        expect(selectionApprovalI18n[locale][key]).toContain('{index}');
      }
    }
  });
});
