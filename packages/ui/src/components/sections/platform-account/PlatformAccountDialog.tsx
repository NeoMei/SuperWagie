import React from 'react';
import { useDeviceAccount } from '@/components/auth/platformServicesContext';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useOnDemandComponent } from '@/hooks/useOnDemandComponent';
import { useI18n } from '@/lib/i18n';
import { shortcutRegistry } from '@/lib/shortcuts/registry';

const loadPlatformAccountPage = () => import('./PlatformAccountPage').then((module) => module.PlatformAccountPage);

const loadDeviceAccountPage = () => import('./DeviceAccountPage').then((module) => module.DeviceAccountPage);

export const PlatformAccountDialog: React.FC<React.PropsWithChildren<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
}>> = ({ open, onOpenChange, children }) => {
  const { t } = useI18n();
  const device = useDeviceAccount();
  const DeviceAccountPage = useOnDemandComponent(open && device, loadDeviceAccountPage, () => onOpenChange(false));
  const PlatformAccountPage = useOnDemandComponent(open && !device, loadPlatformAccountPage, () => onOpenChange(false));
  React.useLayoutEffect(() => {
    if (open) return shortcutRegistry.suspend();
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {children}
      <DialogContent className="h-[min(58rem,92dvh)] max-w-[78rem] gap-0 overflow-hidden p-0 transition-[opacity,scale]" aria-describedby={undefined}>
        <DialogTitle className="sr-only">{t('sessions.sidebar.footer.accountMenu.userCenter')}</DialogTitle>
        {open && device && DeviceAccountPage ? <DeviceAccountPage /> : null}
        {open && !device && PlatformAccountPage ? <PlatformAccountPage /> : null}
      </DialogContent>
    </Dialog>
  );
};
