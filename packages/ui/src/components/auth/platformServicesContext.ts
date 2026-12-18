import { createContext, useContext } from 'react';

export const PlatformServicesContext = createContext(false);
export const usePlatformServices = () => useContext(PlatformServicesContext);

export const DeviceAccountContext = createContext(false);
export const useDeviceAccount = () => useContext(DeviceAccountContext);

export const useAccountAvatar = () => {
  const managed = usePlatformServices();
  const device = useDeviceAccount();
  return managed || device;
};

type UsageChoice = { enabled: boolean; change: (enabled: boolean) => void };
export const UsageContext = createContext<UsageChoice | null>(null);
