import { describe, expect, test } from 'bun:test';

import { xuangeneSidebarI18n } from './xuangene-sidebar.i18n';

const locales = ['en', 'zh-CN'] as const;

describe('Xuangene sidebar translations', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(xuangeneSidebarI18n.en);
    expect(english.length).toBeGreaterThan(0);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(xuangeneSidebarI18n[locale]));
      expect([...dictionary.keys()]).toEqual(english.map(([key]) => key));
      for (const [key, englishText] of english) {
        expect(dictionary.get(key)?.trim()).toBeTruthy();
        if (locale !== 'en') {
          expect(`${locale} ${key}: ${dictionary.get(key)}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
      }
    }
  });

  test('placeholders survive translation', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(xuangeneSidebarI18n[locale]));
      for (const [key, englishText] of Object.entries(xuangeneSidebarI18n.en)) {
        expect(`${locale} ${key} ${placeholders(dictionary.get(key) ?? '').join(',')}`)
          .toBe(`${locale} ${key} ${placeholders(englishText).join(',')}`);
      }
    }
  });
});
