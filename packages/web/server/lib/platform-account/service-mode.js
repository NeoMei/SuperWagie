/** The legacy managed model gateway uses a separate protocol from device login. */
export const isPlatformServiceEnabled = (env = process.env) =>
  env.OPENCHAMBER_UNIHUB_MODE === 'on' && env.OPENCHAMBER_UNIHUB_DISABLED !== '1';

export const hasPlatformOwnerPolicy = (env = process.env) =>
  env.OPENCHAMBER_UNIHUB_INSTANCE_OWNER_ISSUER !== undefined
  || env.OPENCHAMBER_UNIHUB_INSTANCE_OWNER_USER_ID !== undefined;

export const requiresDesktopAccount = (env = process.env) =>
  env.OPENCHAMBER_RUNTIME === 'desktop' || env.OPENCHAMBER_ELECTRON_DEV === '1';

export const isDeviceAccountEnabled = (env = process.env) =>
  env.OPENCHAMBER_UNIHUB_DISABLED !== '1' &&
  (env.OPENCHAMBER_UNIHUB_MODE === 'device' || (requiresDesktopAccount(env) && !['off', 'on'].includes(env.OPENCHAMBER_UNIHUB_MODE)));

export const isAccountKeyModelAccessEnabled = (env = process.env) =>
  isPlatformServiceEnabled(env) || isDeviceAccountEnabled(env);
