import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { SettingsFieldRow, SettingsSection, SETTINGS_HELPER_CLASS, SETTINGS_SECTION_TITLE_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { PlatformAccountError } from '@/lib/platformAccount';
import { platformAccountErrorKey } from './platformAccountErrors';
import { deviceMoney, formatDeviceCredits } from './deviceCommerce';
import { createDeviceKey, readDeviceActivity, readDeviceKeys, revokeDeviceKey, rotateDeviceKey, type DeviceActivity, type DeviceIssuedKey, type DeviceKey } from './deviceActivity';

function usageDetails(value: DeviceActivity['entries'][number]['usage']): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const seen = new Set<string>();
  const push = (key: string, entry: unknown) => {
    if (seen.has(key)) return;
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      seen.add(key);
      rows.push([key, String(entry)]);
    }
  };
  for (const [key, entry] of Object.entries(value ?? {})) {
    if (key === 'nativeUsage' && entry && typeof entry === 'object' && !Array.isArray(entry)) {
      for (const [nestedKey, nestedValue] of Object.entries(entry as Record<string, unknown>)) {
        push(nestedKey, nestedValue);
      }
      continue;
    }
    push(key, entry);
  }
  return rows;
}

function signedCredits(value: string, locale: string): string {
  const negative = value.startsWith('-');
  const formatted = formatDeviceCredits(value.replace(/^-/, ''), locale, 'round').display;
  return negative && formatted !== '0' ? `−${formatted}` : formatted;
}

type UsageStatusMeta = { labelKey: I18nKey; badgeClass: string };
type UsageMetricChip = { kind: 'model' | 'metric'; label?: string; value: string };

const USAGE_STATUS_META = {
  settled: {
    labelKey: 'platformAccount.deviceUsageStatusSettled',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-success,var(--chart-2))_14%,transparent)] text-[var(--status-success,var(--chart-2))]',
  },
  authorized: {
    labelKey: 'platformAccount.deviceUsageStatusAuthorized',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_16%,transparent)] text-[var(--status-warning-text,var(--status-warning))]',
  },
  pending: {
    labelKey: 'platformAccount.deviceUsageStatusPending',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-warning,var(--chart-5))_16%,transparent)] text-[var(--status-warning-text,var(--status-warning))]',
  },
  failed: {
    labelKey: 'platformAccount.deviceUsageStatusFailed',
    badgeClass: 'bg-[color-mix(in_srgb,var(--status-error,var(--destructive))_12%,transparent)] text-[var(--status-error-text,var(--destructive))]',
  },
  cancelled: {
    labelKey: 'platformAccount.deviceUsageStatusCancelled',
    badgeClass: 'bg-muted text-muted-foreground',
  },
  canceled: {
    labelKey: 'platformAccount.deviceUsageStatusCancelled',
    badgeClass: 'bg-muted text-muted-foreground',
  },
} as const satisfies Record<string, UsageStatusMeta>;

function lookupUsageStatusMeta(status: string): UsageStatusMeta | undefined {
  const key = status.toLowerCase();
  if (key in USAGE_STATUS_META) {
    return USAGE_STATUS_META[key as keyof typeof USAGE_STATUS_META];
  }
  return undefined;
}

function formatUsageMetric(key: string, value: string, locale: string, t: (key: I18nKey) => string): UsageMetricChip {
  const normalized = key.toLowerCase();
  if (normalized === 'modelid' || normalized === 'model') {
    return { kind: 'model', value };
  }
  const numericValue = /^\d+$/.test(value) ? Number(value).toLocaleString(locale) : value;
  if (normalized === 'input' || normalized === 'inputtokens' || normalized === 'prompttokens' || normalized === 'input_tokens') {
    return { kind: 'metric', label: t('platformAccount.deviceUsageInputTokens'), value: numericValue };
  }
  if (normalized === 'output' || normalized === 'outputtokens' || normalized === 'completiontokens' || normalized === 'output_tokens') {
    return { kind: 'metric', label: t('platformAccount.deviceUsageOutputTokens'), value: numericValue };
  }
  if (normalized === 'total' || normalized === 'totaltokens' || normalized === 'total_tokens') {
    return { kind: 'metric', label: t('platformAccount.deviceUsageTotalTokens'), value: numericValue };
  }
  if (normalized === 'cached' || normalized === 'cachedtokens' || normalized === 'cache_read_tokens' || normalized === 'cacheread') {
    return { kind: 'metric', label: t('platformAccount.deviceUsageCachedTokens'), value: numericValue };
  }
  return { kind: 'metric', label: key, value: numericValue };
}

function KeyRow({ item, onIssued, onRevoked }: { item: DeviceKey; onIssued: (plaintext: string, name: string) => void; onRevoked: () => void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const act = async (operation: () => Promise<DeviceIssuedKey | void>) => {
    setBusy(true); setError(null);
    const runtime = captureRuntimeInstance();
    try {
      const issued = await operation();
      if (!runtime()) return;
      if (issued) onIssued(issued.plaintextKey, issued.key.name);
      else onRevoked();
    } catch (cause) { if (runtime()) setError(t(platformAccountErrorKey(cause instanceof PlatformAccountError ? cause : null))); }
    finally { if (runtime()) setBusy(false); }
  };
  return <SettingsFieldRow label={item.name} description={`${item.keyPrefix} · ${item.status} · ${new Date(item.createdAt).toLocaleDateString(locale)}`}>
    <div className="flex flex-wrap items-center gap-2">
      {error && <p role="alert" className="text-sm text-[var(--status-error-text)]">{error}</p>}
      {item.status === 'active' && <>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => rotateDeviceKey(item.id))}>{t('platformAccount.rotateApiKey')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => revokeDeviceKey(item.id))}>{t('platformAccount.revokeApiKey')}</Button>
      </>}
    </div>
  </SettingsFieldRow>;
}

function Keys() {
  const { t } = useI18n();
  const [keys, setKeys] = React.useState<DeviceKey[] | null>(null);
  const [name, setName] = React.useState('');
  const [issued, setIssued] = React.useState<{ key: string; name: string } | null>(null);
  const [copied, setCopied] = React.useState<boolean | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<PlatformAccountError | null>(null);
  const refresh = React.useCallback(async () => {
    const runtime = captureRuntimeInstance();
    try { const next = await readDeviceKeys(); if (runtime()) { setKeys(next); setError(null); } }
    catch (cause) { if (runtime()) { setKeys(null); setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable')); } }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  const issue = (key: string, label: string) => { setIssued({ key, name: label }); setCopied(null); void refresh(); };
  const create = async () => {
    const label = name.trim();
    if (!label || busy) return;
    setBusy(true); setError(null);
    const runtime = captureRuntimeInstance();
    try { const result = await createDeviceKey(label); if (runtime()) { setName(''); issue(result.plaintextKey, result.key.name); } }
    catch (cause) { if (runtime()) setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable')); }
    finally { if (runtime()) setBusy(false); }
  };
  return <>
    <SettingsSection title={t('platformAccount.createApiKey')}>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void create(); }}>
        <Input className="min-w-48 flex-1 border border-border/70 bg-background" value={name} disabled={busy} aria-label={t('platformAccount.apiKeyName')} placeholder={t('platformAccount.apiKeyNamePlaceholder')} onChange={e => setName(e.target.value)} />
        <Button type="submit" disabled={busy || !name.trim()}>{t('platformAccount.createApiKey')}</Button>
      </form>
    </SettingsSection>
    <SettingsSection title={t('platformAccount.apiKeysTab')}>
      {issued && <div className="oc-tile space-y-2 rounded-lg p-3">
        <p className="typography-ui-label font-semibold">{t('platformAccount.newApiKeyTitle')}</p>
        <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.newApiKeyHint')}</p>
        <div className="flex flex-wrap items-center gap-2"><code className="break-all rounded bg-muted px-2 py-1 text-xs">{issued.key}</code><Button size="sm" variant="outline" onClick={async () => {
          try { await navigator.clipboard.writeText(issued.key); setCopied(true); }
          catch { setCopied(false); }
        }}><Icon name="clipboard" className="size-4" />{t(copied === true ? 'platformAccount.copied' : 'platformAccount.copy')}</Button>{copied === false && <span role="alert">{t('platformAccount.copyFailed')}</span>}</div>
      </div>}
      {error && <div className="space-y-2"><p role="alert">{t(platformAccountErrorKey(error))}</p><Button size="sm" variant="outline" onClick={() => void refresh()}>{t('platformAccount.refresh')}</Button></div>}
      {!keys && !error && <p role="status">{t('platformAccount.loading')}</p>}
      {keys?.length === 0 && <p>{t('platformAccount.noApiKeys')}</p>}
      {keys?.map(key => <KeyRow key={key.id} item={key} onIssued={issue} onRevoked={() => void refresh()} />)}
    </SettingsSection>
  </>;
}

function Activity() {
  const { t, locale } = useI18n();
  const [report, setReport] = React.useState<DeviceActivity | null>(null);
  const [error, setError] = React.useState<PlatformAccountError | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);

  const refresh = React.useCallback(async () => {
    setRefreshing(true);
    try {
      setReport(await readDeviceActivity());
      setError(null);
    } catch (cause) {
      setReport(null);
      setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable'));
    } finally {
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => { void refresh(); }, [refresh]);

  if (error) {
    return (
      <div className="oc-tile flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 p-4">
        <p role="alert" className="typography-meta text-[var(--status-error-text)]">
          {t(platformAccountErrorKey(error))}
        </p>
        <Button size="sm" variant="outline" onClick={() => void refresh()}>
          <Icon name="refresh" className="size-3.5" />
          {t('platformAccount.refresh')}
        </Button>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="oc-tile h-22 rounded-xl border border-border/50 opacity-60 p-4" />
          ))}
        </div>
        <p role="status" className={SETTINGS_HELPER_CLASS}>{t('platformAccount.loading')}</p>
      </div>
    );
  }

  const kpis: ReadonlyArray<{ label: string; value: string; icon: IconName; accent?: boolean }> = [
    { label: t('platformAccount.usageCalls'), value: report.summary.calls.toLocaleString(locale), icon: 'pulse', accent: true },
    { label: t('platformAccount.usageSettledCalls'), value: report.summary.settled.toLocaleString(locale), icon: 'checkbox-circle' },
    { label: t('platformAccount.usageTotalCharge'), value: deviceMoney(report.summary.spent, report.summary.currency), icon: 'money-dollar-circle' },
    { label: t('platformAccount.productWallet.topUp'), value: deviceMoney(report.summary.toppedUp, report.summary.currency), icon: 'bank-card' },
  ];

  return (
    <div className="space-y-6">
      {/* 4-Card Summary Strip */}
      <div className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
        {kpis.map(item => (
          <div key={item.label} className="oc-tile flex min-w-0 flex-col justify-between rounded-xl border border-border/60 p-4">
            <span className="inline-flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
              <Icon
                name={item.icon}
                className={`size-3.5 shrink-0 ${item.accent ? 'text-[var(--primary-text,var(--primary))]' : 'text-muted-foreground'}`}
              />
              <span className="truncate">{item.label}</span>
            </span>
            <p className="mt-2.5 truncate text-2xl font-bold leading-none tracking-tight tabular-nums" dir="auto">
              {item.value}
            </p>
          </div>
        ))}
      </div>

      {/* Activity Feed */}
      <section aria-labelledby="device-usage-details-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h2 id="device-usage-details-heading" className={SETTINGS_SECTION_TITLE_CLASS}>
              {t('platformAccount.deviceUsageDetailHeading')}
            </h2>
            <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceUsageDescription')}</p>
          </div>
          <Button size="sm" variant="ghost" disabled={refreshing} onClick={() => void refresh()} className="text-muted-foreground hover:text-foreground">
            <Icon name="refresh" className="size-3.5" />
            {t('platformAccount.refresh')}
          </Button>
        </div>

        {report.entries.length === 0 ? (
          <div className="oc-tile flex flex-col items-center justify-center gap-2 rounded-xl border border-border/60 px-6 py-10 text-center">
            <Icon name="bar-chart" className="size-6 text-muted-foreground/60" />
            <p className="typography-meta text-muted-foreground">{t('platformAccount.noUsage')}</p>
          </div>
        ) : (
          <ul className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60">
            {report.entries.map(entry => {
              const settled = formatDeviceCredits(entry.settledUnits, locale, 'round');
              const statusMeta = lookupUsageStatusMeta(entry.status);
              const details = usageDetails(entry.usage).map(([k, v]) => formatUsageMetric(k, v, locale, t));
              const modelChips = details.filter(d => d.kind === 'model');
              const metricChips = details.filter(d => d.kind === 'metric');

              return (
                <li key={entry.id} className="space-y-2.5 px-4 py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p dir="auto" className="truncate typography-ui-label font-semibold text-foreground">
                          {entry.requestId}
                        </p>
                        <span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 typography-micro font-medium ${statusMeta?.badgeClass ?? 'bg-muted text-muted-foreground'}`}>
                          {statusMeta ? t(statusMeta.labelKey) : entry.status}
                        </span>
                      </div>
                      <p className="typography-micro text-muted-foreground tabular-nums">
                        <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString(locale)}</time>
                      </p>
                    </div>

                    <div
                      title={settled.exact !== settled.display ? settled.exact : undefined}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border/50 bg-muted/45 px-2.5 py-1 typography-ui-label font-semibold tabular-nums text-foreground"
                    >
                      <Icon name="flashlight" className="size-3.5 shrink-0 text-[var(--primary-text,var(--primary))]" />
                      <span>{t('platformAccount.usageCreditAmount', { amount: settled.display })}</span>
                    </div>
                  </div>

                  {(modelChips.length > 0 || metricChips.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {modelChips.map(chip => (
                        <span
                          key={chip.value}
                          className="inline-flex items-center gap-1 rounded-md border border-border/55 bg-background/70 px-2 py-0.5 typography-micro font-medium text-foreground"
                        >
                          <Icon name="ai-generate-2" className="size-3 shrink-0 text-[var(--primary-text,var(--primary))]" />
                          <span className="max-w-52 truncate">{chip.value}</span>
                        </span>
                      ))}
                      {metricChips.map((chip, idx) => (
                        <span
                          key={`${chip.label ?? ''}-${idx}`}
                          className="inline-flex items-center gap-1 rounded-md bg-muted/55 px-2 py-0.5 typography-micro text-muted-foreground tabular-nums"
                        >
                          {chip.label && <span>{chip.label}</span>}
                          <span className="font-medium text-foreground/85">{chip.value}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {entry.entries.length > 0 && (
                    <details className="group pt-0.5">
                      <summary className="inline-flex cursor-pointer list-none items-center gap-1 typography-micro font-medium text-muted-foreground select-none hover:text-foreground">
                        <Icon name="arrow-right-s" className="size-3.5 transition-transform group-open:rotate-90" />
                        <span>{t('platformAccount.deviceUsageLedgerDetails', { count: entry.entries.length })}</span>
                      </summary>
                      <ul className="mt-2 space-y-1 rounded-lg border border-border/50 bg-muted/30 px-3 py-2">
                        {entry.entries.map(item => (
                          <li key={item.createdAt + item.entryType} className="flex flex-wrap items-center justify-between gap-2 typography-micro text-muted-foreground tabular-nums">
                            <span>
                              {item.entryType} · {t('platformAccount.available')} {signedCredits(item.deltaAvailable, locale)} · {t('platformAccount.usageSettledCalls')} {signedCredits(item.deltaSettled, locale)}
                            </span>
                            <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(locale)}</time>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

export function DeviceAccountActivity({ view }: { view: 'keys' | 'usage'; userId: string; accountId: string; appId: string }) {
  return view === 'keys' ? <Keys /> : <Activity />;
}
