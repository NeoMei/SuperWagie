let open = false;
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const listener of listeners) listener();
};

export const openXiashuoAddAgentDialog = (): void => {
  if (open) return;
  open = true;
  emit();
};

export const closeXiashuoAddAgentDialog = (): void => {
  if (!open) return;
  open = false;
  emit();
};

export const subscribeXiashuoAddAgentDialog = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getXiashuoAddAgentDialogSnapshot = (): boolean => open;
