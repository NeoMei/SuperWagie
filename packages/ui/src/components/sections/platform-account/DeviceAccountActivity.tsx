import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import { SettingsFieldRow, SettingsSection, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { formatPlatformQuantity, PlatformAccountError } from '@/lib/platformAccount';
import { platformAccountErrorKey } from './platformAccountErrors';
import { deviceMoney } from './deviceCommerce';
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

function signedCredits(value: string): string {
  const negative = value.startsWith('-');
  return (negative ? '−' : '') + formatPlatformQuantity({ value: value.replace(/^-/, ''), scale: 6 });
}

function KeyRow({ item, onIssued, onRevoked }: { item: DeviceKey; onIssued: (plaintext: string, name: string) => void; onRevoked: () => void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const act = async (operation: () => Promise<DeviceIssuedKey | void>) => {
    setBusy(true); setError(null);
    const runtime = captureRuntimeInstance();
    try {
      const result = await operation();
      if (!runtime()) return;
      if (result) onIssued(result.plaintextKey, item.name);
      else onRevoked();
    } catch (cause) { if (runtime()) setError(cause instanceof PlatformAccountError ? cause.code : 'failed'); }
    finally { if (runtime()) setBusy(false); }
  };
  return <div className="space-y-3 border-t border-border/60 pt-3">
    <SettingsFieldRow label={item.name} description={`${item.keyPrefix} · ${item.status === 'active' ? t('platformAccount.membershipStatusActive') : t('platformAccount.membershipExpired')} · ${new Date(item.createdAt).toLocaleDateString(locale)}`}>
      <div className="flex flex-wrap justify-end gap-2">{item.status === 'active' && <>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => rotateDeviceKey(item.id))}>{t('platformAccount.apiKeys.rotate')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => revokeDeviceKey(item.id))}>{t('platformAccount.revoke')}</Button>
      </>}</div>
    </SettingsFieldRow>
    {error && <p role="alert" className="text-sm text-[var(--status-error-text)]">{t(platformAccountErrorKey(new PlatformAccountError(error)))}</p>}
  </div>;
}

function Keys() {
  const { t } = useI18n();
  const [keys, setKeys] = React.useState<DeviceKey[] | null>(null);
  const [name, setName] = React.useState('');
  const [issued, setIssued] = React.useState<{ value: string; name: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<PlatformAccountError | null>(null);
  const [copied, setCopied] = React.useState<boolean | null>(null);
  const refresh = React.useCallback(async () => {
    try { setKeys((await readDeviceKeys()).keys); setError(null); }
    catch (cause) { setKeys(null); setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable')); }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  const issue = (value: string, label: string) => { setIssued({ value, name: label }); setCopied(null); void refresh(); };
  const create = async (event: React.FormEvent) => {
    event.preventDefault(); if (busy || !name.trim()) return;
    setBusy(true); setError(null);
    try { const result = await createDeviceKey(name.trim()); issue(result.plaintextKey, result.key.name); setName(''); }
    catch (cause) { setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable')); }
    finally { setBusy(false); }
  };
  return <>
    <SettingsSection title={t('platformAccount.apiKeysTab')} contentClassName="space-y-4">
      <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceApiKeysDescription')}</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => void create(event)}>
        <label className="min-w-44 flex-1 space-y-1 text-sm">{t('platformAccount.apiKeyName')}<Input value={name} maxLength={80} required onChange={event => setName(event.target.value)} disabled={busy} /></label>
        <Button type="submit" disabled={busy || !name.trim()}>{t('platformAccount.createKey')}</Button>
      </form>
      {issued && <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-4">
        <p className="text-sm font-medium">{issued.name}</p>
        <p className="break-all font-mono text-sm" data-new-api-key>{issued.value}</p>
        <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.keyShownOnce')}</p>
        <div className="flex items-center gap-2"><Button size="sm" onClick={async () => {
          try { await navigator.clipboard.writeText(issued.value); setCopied(true); }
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
  const refresh = React.useCallback(async () => {
    try { setReport(await readDeviceActivity()); setError(null); }
    catch (cause) { setReport(null); setError(cause instanceof PlatformAccountError ? cause : new PlatformAccountError('platform_unavailable')); }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  if (error) return <div className="space-y-3"><p role="alert">{t(platformAccountErrorKey(error))}</p><Button variant="outline" onClick={() => void refresh()}>{t('platformAccount.refresh')}</Button></div>;
  if (!report) return <p role="status">{t('platformAccount.loading')}</p>;
  return <>
    <div className="grid grid-cols-2 gap-3 @xl:grid-cols-4">{[
      [t('platformAccount.usageCalls'), String(report.summary.calls)], [t('platformAccount.usageSettledCalls'), String(report.summary.settled)],
      [t('platformAccount.usageTotalCharge'), deviceMoney(report.summary.spent, report.summary.currency)], [t('platformAccount.productWallet.topUp'), deviceMoney(report.summary.toppedUp, report.summary.currency)],
    ].map(([label, value]) => <div key={label} className="oc-tile min-w-0 space-y-1 rounded-lg px-4 py-3"><p className={SETTINGS_HELPER_CLASS}>{label}</p><p className="break-words text-xl font-semibold tabular-nums">{value}</p></div>)}</div>
    <SettingsSection title={t('platformAccount.usageTab')} contentClassName="space-y-4">
      <p className={SETTINGS_HELPER_CLASS}>{t('platformAccount.deviceUsageDescription')}</p>
      {report.entries.length === 0 && <p>{t('platformAccount.noUsage')}</p>}
      {report.entries.map(entry => <div key={entry.id} className="space-y-2 border-t border-border/60 pt-3">
        <SettingsFieldRow label={entry.requestId} description={`${new Date(entry.createdAt).toLocaleString(locale)} · ${entry.status}`}>
          <span className="text-sm tabular-nums">{t('platformAccount.usageCreditAmount', { amount: formatPlatformQuantity({ value: entry.settledUnits, scale: 6 }) })}</span>
        </SettingsFieldRow>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-sm">{usageDetails(entry.usage).map(([key, value]) => <React.Fragment key={key}><dt className="min-w-0 break-words text-muted-foreground">{key}</dt><dd className="max-w-64 break-words text-end">{value}</dd></React.Fragment>)}</dl>
        {entry.entries.map(item => <p key={item.createdAt + item.entryType} className="text-sm text-muted-foreground">{item.entryType} · {t('platformAccount.available')} {signedCredits(item.deltaAvailable)} · {t('platformAccount.usageSettledCalls')} {signedCredits(item.deltaSettled)} · {new Date(item.createdAt).toLocaleString(locale)}</p>)}
      </div>)}
    </SettingsSection>
  </>;
}

export function DeviceAccountActivity({ view }: { view: 'keys' | 'usage'; userId: string; accountId: string; appId: string }) {
  return view === 'keys' ? <Keys /> : <Activity />;
}
