import React from 'react';
import { SettingsCheckboxRow, SettingsSection, SettingsStackedField, SETTINGS_NUMBER_INPUT_CLASS } from '@/components/sections/shared/SettingsSection';
import { SettingsInlineLink } from '@/components/sections/classification/JevAccessNote';
import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/number-input';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { useAgentSlots } from '@/hooks/useAgentSlots';
import { useAutoIncludesLocal } from '@/hooks/useAutoIncludesLocal';
import { useMachineList } from '@/hooks/useMachineList';
import { useRefreshStaleWindows } from '@/hooks/useRefreshStaleWindows';
import type { DesktopHost } from '@/lib/desktopHosts';
import { MachineRequestError } from '@/lib/locations/nodes-api';
import { useI18n } from '@/lib/i18n';
import { useEnterprisePolicyStore } from '@/stores/useEnterprisePolicyStore';
import { AddMachineDialog } from './AddMachineDialog';
import { MachineRow, type MachineWindowControls } from './MachineRow';
import { ProjectsFolderField } from './ProjectsFolderField';
import { PreviewDomainField } from './PreviewDomainField';
import { machineRequestErrorText } from './machine-error';
import { joinMachineRows } from './machine-rows';

export interface DesktopWindows {
  hosts: DesktopHost[];
  loading: boolean;
  otherServerName?: string | undefined;
  refresh: () => void;
  controlsFor: (host: DesktopHost) => MachineWindowControls;
}

function AgentSlotsField() {
  const { t } = useI18n();
  const { slots, loadFailed, saving, save } = useAgentSlots();
  return (
    <SettingsStackedField label={t('settings.machines.slots.labelPlain')} info={t('settings.machines.slots.info')} settingsItem="machines.local-slots">
      <NumberInput
        value={slots}
        min={1}
        max={64}
        disabled={slots === undefined || saving}
        deferExternalValueWhileFocused
        aria-label={t('settings.machines.slots.labelPlain')}
        className={SETTINGS_NUMBER_INPUT_CLASS}
        onValueChange={(value) => void save(value)}
      />
      {loadFailed && <p role="status" className="typography-meta text-destructive">{t('settings.machines.slots.loadFailed')}</p>}
    </SettingsStackedField>
  );
}

function AutoIncludesLocalField() {
  const { t } = useI18n();
  const { included, loadFailed, saving, save } = useAutoIncludesLocal();
  const label = t('settings.machines.auto');
  return (
    <SettingsCheckboxRow
      checked={included ?? true}
      disabled={included === undefined || saving}
      onChange={(next) => void save(next)}
      label={label}
      ariaLabel={label}
      info={t('settings.machines.autoInfo')}
      settingsItem="machines.auto-local"
      footer={loadFailed ? <p role="status" className="typography-meta text-destructive">{t('settings.machines.autoLocal.loadFailed')}</p> : undefined}
    />
  );
}

export function ThisComputerSection() {
  const { t } = useI18n();
  const remoteMachines = useEnterprisePolicyStore((state) => state.status === 'known' && state.remoteMachines);
  if (!remoteMachines) return null;
  return (
    <SettingsSection title={t('settings.machines.thisComputer')} contentClassName="space-y-4">
      <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-[auto_minmax(0,24rem)] @3xl:gap-10">
        <AgentSlotsField />
        <ProjectsFolderField />
        <PreviewDomainField />
      </div>
      <AutoIncludesLocalField />
    </SettingsSection>
  );
}

export function MachinesSection({ windows, onAdd, canAdd, onConnectPhone, webAdding, onWebAddingDone }: {
  windows?: DesktopWindows;
  onAdd: () => void;
  canAdd: boolean;
  onConnectPhone?: () => void;
  webAdding: boolean;
  onWebAddingDone: () => void;
}) {
  const { t } = useI18n();
  const { machines, error, applyChange } = useMachineList();
  const policyKnown = useEnterprisePolicyStore((state) => state.status === 'known');
  const remoteMachines = useEnterprisePolicyStore((state) => state.remoteMachines);
  const hubOff = error instanceof MachineRequestError && error.code === 'enterprise_mode';
  const rows = joinMachineRows(hubOff ? [] : machines ?? [], windows?.hosts ?? [], windows?.otherServerName === undefined);
  const failureText = error && !hubOff ? machineRequestErrorText(t, error, 'settings.machines.loadFailed') : null;
  const loading = (machines === null && !error) || windows?.loading === true;
  useRefreshStaleWindows(hubOff ? null : machines, windows?.hosts ?? [], windows?.refresh);
  if (!policyKnown) return null;
  if (!remoteMachines) {
    return (
      <SettingsSection title={t('settings.machines.others.title')} info={t('settings.machines.description')} settingsItem="machines.list">
        <p className="typography-meta text-muted-foreground">{t('settings.machines.policyOff')}</p>
      </SettingsSection>
    );
  }
  if (!windows && hubOff) return null;

  return (
    <SettingsSection
      title={t('settings.machines.others.title')}
      info={t('settings.machines.description')}
      headerAction={canAdd ? <AddMachineButton onAdd={onAdd} /> : undefined}
      settingsItem="machines.list"
      contentClassName="space-y-3"
    >
      {failureText && (
        <div role="status" className="typography-meta text-destructive">
          <p dir="auto">{failureText.text}</p>
          {failureText.diagnostic && <p className="whitespace-pre-wrap break-words text-muted-foreground" dir="ltr">{failureText.diagnostic}</p>}
        </div>
      )}
      {loading && rows.length === 0 && <p className="typography-meta text-muted-foreground">{t('settings.machines.loading')}</p>}
      {!loading && rows.length === 0 && (
        <div className="space-y-1 typography-meta text-muted-foreground">
          <p>{t('settings.machines.empty')}</p>
          {onConnectPhone && <SettingsInlineLink onClick={onConnectPhone}>{t('settings.machines.devices.connectPhoneAction')}</SettingsInlineLink>}
        </div>
      )}
      {rows.length > 0 && (
        <div className="grid grid-cols-1 gap-3 @3xl:grid-cols-2">
          {rows.map((row) => (
            <MachineRow
              key={row.key}
              machine={row.machine}
              controls={windows ? row.hosts.map(windows.controlsFor) : []}
              listedOnOtherServer={row.machine && row.hosts.length > 0 ? windows?.otherServerName : undefined}
              onChange={applyChange}
              onPairAgain={onAdd}
            />
          ))}
        </div>
      )}
      {webAdding && (
        <AddMachineDialog
          onClose={onWebAddingDone}
          onAdded={(machine, updated) => {
            onWebAddingDone();
            applyChange(machine.id, () => machine);
            if (updated) toast.success(t('settings.machines.renewed', { name: machine.name }));
          }}
        />
      )}
    </SettingsSection>
  );
}

function AddMachineButton({ onAdd }: { onAdd: () => void }) {
  const { t } = useI18n();
  return (
    <Button type="button" size="sm" variant="outline" onClick={onAdd} data-settings-item="machines.add">
      <Icon name="add" className="size-4" />
      {t('settings.machines.add.short')}
    </Button>
  );
}
