export const createHubSubscription = () => {
  let hubConnected = () => true;
  let unsubscribeCurrent = null;

  const attach = (hub, { onPayload, onConnect }) => {
    hubConnected = () => hub?.isConnected?.() ?? true;
    unsubscribeCurrent?.();
    const unsubEvent = hub?.subscribeEvent((event) => {
      for (const payload of event?.translated?.() ?? []) onPayload(payload);
    });
    const unsubStatus = hub?.subscribeStatus((status) => {
      if (status?.type === 'connect') onConnect();
    });
    const unsubscribe = () => {
      unsubEvent?.();
      unsubStatus?.();
      if (unsubscribeCurrent === unsubscribe) unsubscribeCurrent = null;
    };
    unsubscribeCurrent = unsubscribe;
    return unsubscribe;
  };

  const stop = () => {
    unsubscribeCurrent?.();
    unsubscribeCurrent = null;
  };

  return { attach, stop, isConnected: () => hubConnected() };
};
