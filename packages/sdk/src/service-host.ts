import type { JsonValue } from './contract.ts';
import type { GuestNotifyRequest, GuestNotifyResult } from './notify.ts';
import type {
  GuestOpenCodePluginOptionsSetOptions,
  GuestOpenCodePluginOptionsSnapshot,
  GuestOpenCodePluginOptionsUpdate,
  OpenCodePluginOptionsObject,
} from './opencode-plugin.ts';

export const SERVICE_HOST_PATH = '/service/call';
export const OPENCHAMBER_HOST_CALLBACK_URL_ENV = 'OPENCHAMBER_HOST_CALLBACK_URL';
export const OPENCHAMBER_LOCALE_ENV = 'OPENCHAMBER_LOCALE';
export const OPENCHAMBER_LOCALE_HEADER = 'x-openchamber-locale';
const OPENCHAMBER_LOCALE_MAX = 32;
const isLanguageTag = (value: string) => {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
};

export const isOpenChamberLocale = (value: JsonValue | undefined): value is string => (
  String(value) === value && value.length <= OPENCHAMBER_LOCALE_MAX && isLanguageTag(value)
);

export const SERVICE_EVENT_TOPIC_MAX = 64;
export const SERVICE_EVENT_DATA_MAX = 64_000;
export const SERVICE_EVENT_RATE_MAX = 30;
export const SERVICE_STATUS_MESSAGE_MAX = 200;
export const SERVICE_HOST_TIMEOUT_MS = 30_000;

export type ServiceHostCalls = {
  'panels.emit': { input: { topic: string; data?: JsonValue }; result: { delivered: true } };
  'settings.read': { input: Record<string, never>; result: { settings: Record<string, string> } };
  'locale.read': { input: Record<string, never>; result: { locale: string } };
  'opencodePlugin.getOptions': { input: Record<string, never>; result: GuestOpenCodePluginOptionsSnapshot };
  'opencodePlugin.setOptions': { input: GuestOpenCodePluginOptionsUpdate; result: GuestOpenCodePluginOptionsSnapshot };
  'status.set': { input: { needsConfiguration: string | null }; result: { saved: true } };
  'notifications.send': { input: GuestNotifyRequest; result: GuestNotifyResult };
};

export type ServiceHostMethod = keyof ServiceHostCalls;

export const SERVICE_HOST_METHODS = [
  'panels.emit', 'settings.read', 'locale.read',
  'opencodePlugin.getOptions', 'opencodePlugin.setOptions',
  'status.set', 'notifications.send',
] as const satisfies readonly ServiceHostMethod[];

export class ServiceHostError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status: number) {
    super(message);
    this.name = 'ServiceHostError';
    this.code = code;
    this.status = status;
  }
}

type ServiceHostEnv = Record<string, string | undefined>;

export type ServiceHost = {
  emit: (topic: string, data?: JsonValue) => Promise<{ delivered: true }>;
  readSettings: () => Promise<Record<string, string>>;
  readLocale?: () => Promise<string>;
  opencodePlugin?: {
    getOptions: () => Promise<GuestOpenCodePluginOptionsSnapshot>;
    setOptions: (
      options: OpenCodePluginOptionsObject,
      update?: GuestOpenCodePluginOptionsSetOptions,
    ) => Promise<GuestOpenCodePluginOptionsSnapshot>;
  };
  needsConfiguration: (message: string | null) => Promise<{ saved: true }>;
  notify: (input: GuestNotifyRequest) => Promise<GuestNotifyResult>;
};

export const createServiceHost = ({ env }: { env: ServiceHostEnv }): ServiceHost => {
  const call = async <M extends ServiceHostMethod>(method: M, input: ServiceHostCalls[M]['input']): Promise<ServiceHostCalls[M]['result']> => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token) throw new ServiceHostError('This service was not started by the host.', 'HOST_UNAVAILABLE', 0);
    let response: Response;
    try {
      response = await fetch(`${base.replace(/\/+$/, '')}${SERVICE_HOST_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS),
      });
    } catch {
      throw new ServiceHostError('The host did not answer.', 'HOST_UNAVAILABLE', 0);
    }
    const body: { result?: ServiceHostCalls[M]['result']; error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined) return body.result;
    throw new ServiceHostError(
      body?.error?.message ?? `The host answered HTTP ${response.status}.`,
      body?.error?.code ?? 'HOST_UNAVAILABLE',
      response.status,
    );
  };
  return {
    emit: (topic, data) => call('panels.emit', { topic, data }),
    readSettings: () => call('settings.read', {}).then(({ settings }) => settings),
    readLocale: () => call('locale.read', {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call('opencodePlugin.getOptions', {}),
      setOptions: (options, update) => {
        const input: GuestOpenCodePluginOptionsUpdate = { options };
        if (update?.unset !== undefined) input.unset = update.unset;
        if (update?.replace !== undefined) input.replace = update.replace;
        return call('opencodePlugin.setOptions', input);
      },
    },
    needsConfiguration: (message) => call('status.set', { needsConfiguration: message }),
    notify: (input) => call('notifications.send', input),
  };
};
