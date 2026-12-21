export type XiashuoPairDialogRequest = {
  code: string;
  origin: string;
  url: string;
  directory: string | null;
};

let pending: XiashuoPairDialogRequest | null = null;
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const listener of listeners) listener();
};

export const openXiashuoPairDialog = (request: XiashuoPairDialogRequest): void => {
  pending = request;
  emit();
};

export const closeXiashuoPairDialog = (): void => {
  if (!pending) return;
  pending = null;
  emit();
};

export const subscribeXiashuoPairDialog = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getXiashuoPairDialogSnapshot = (): XiashuoPairDialogRequest | null => pending;
