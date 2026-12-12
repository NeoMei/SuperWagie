import type { I18nKey, useI18n } from '@/lib/i18n';
import type { KnowledgeLibraryPreview } from '@/lib/knowledgeLibrary';

export type KnowledgeLibraryEstimate = NonNullable<KnowledgeLibraryPreview['estimate']>;

type EstimateDuration =
  | { unit: 'underMinute' }
  | { unit: 'minutes'; min: number; max: number }
  | { unit: 'hours'; min: number; max: number }
  | { unit: 'days'; min: number; max: number };

const COST_RANGE = {
  'zh-CN': { currency: 'CNY', lowPerMillion: 0.5, highPerMillion: 5 },
  en: { currency: 'USD', lowPerMillion: 0.07, highPerMillion: 0.7 },
} as const;

const durationRange = (secondsMin: number, secondsMax: number): EstimateDuration => {
  const max = Math.max(0, Math.ceil(secondsMax));
  if (max < 60) return { unit: 'underMinute' };
  if (max < 3_600) return {
    unit: 'minutes',
    min: Math.max(1, Math.round(secondsMin / 60)),
    max: Math.max(1, Math.round(max / 60)),
  };
  if (max < 86_400) return {
    unit: 'hours',
    min: Math.max(1, Math.round(secondsMin / 3_600)),
    max: Math.max(1, Math.round(max / 3_600)),
  };
  return {
    unit: 'days',
    min: Math.max(1, Math.round(secondsMin / 86_400)),
    max: Math.max(1, Math.round(max / 86_400)),
  };
};

const currency = (value: number, locale: 'zh-CN' | 'en', code: 'CNY' | 'USD'): string => {
  const fractionDigits = value < 0.01 ? 3 : value < 1 ? 2 : 2;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: code,
    minimumFractionDigits: 0,
    maximumFractionDigits: fractionDigits,
  }).format(value);
};

/** Display values only; the provider invoice remains the source of truth. */
export const estimateDisplay = (estimate: KnowledgeLibraryEstimate, locale: 'zh-CN' | 'en') => {
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
  const price = COST_RANGE[locale];
  const costMin = estimate.tokensMin * price.lowPerMillion / 1_000_000;
  const costMax = estimate.tokensMax * price.highPerMillion / 1_000_000;
  return {
    tokensMin: compact.format(estimate.tokensMin),
    tokensMax: compact.format(estimate.tokensMax),
    costMin: currency(costMin, locale, price.currency),
    costMax: currency(Math.max(costMin, costMax), locale, price.currency),
    duration: durationRange(estimate.secondsMin, estimate.secondsMax),
  };
};

const durationKeyOf = (duration: EstimateDuration): I18nKey => {
  if (duration.unit === 'underMinute') return 'knowledgeLibrary.panel.addConfirm.timeUnderMinute';
  if (duration.unit === 'minutes') return 'knowledgeLibrary.panel.addConfirm.timeMinutes';
  if (duration.unit === 'hours') return 'knowledgeLibrary.panel.addConfirm.timeHours';
  return 'knowledgeLibrary.panel.addConfirm.timeDays';
};

export const formatKnowledgeLibraryPreviewMessage = (
  preview: KnowledgeLibraryPreview,
  locale: 'zh-CN' | 'en',
  t: ReturnType<typeof useI18n>['t'],
): string => {
  const countMessage = preview.skipped > 0
    ? t('knowledgeLibrary.panel.addConfirm.bodyWithSkipped', {
        indexable: preview.indexable,
        total: preview.total,
        skipped: preview.skipped,
      })
    : t('knowledgeLibrary.panel.addConfirm.body', { indexable: preview.indexable, total: preview.total });
  const estimateMessages = [t('knowledgeLibrary.panel.addConfirm.costWarning')];
  if (preview.estimate) {
    const display = estimateDisplay(preview.estimate, locale);
    estimateMessages.push(t('knowledgeLibrary.panel.addConfirm.costEstimate', {
      tokensMin: display.tokensMin,
      tokensMax: display.tokensMax,
      costMin: display.costMin,
      costMax: display.costMax,
    }));
    estimateMessages.push(t(durationKeyOf(display.duration), display.duration.unit === 'underMinute' ? undefined : {
      min: display.duration.min,
      max: display.duration.max,
    }));
    if (preview.estimate.imageHeavyFiles > 0) {
      estimateMessages.push(t('knowledgeLibrary.panel.addConfirm.imageHeavy', { count: preview.estimate.imageHeavyFiles }));
    }
    estimateMessages.push(t('knowledgeLibrary.panel.addConfirm.estimateCaveat'));
  } else {
    estimateMessages.push(t('knowledgeLibrary.panel.addConfirm.costUnknown'));
    estimateMessages.push(t('knowledgeLibrary.panel.addConfirm.timeUnknown'));
  }
  return [countMessage, ...estimateMessages].join('\n\n');
};
