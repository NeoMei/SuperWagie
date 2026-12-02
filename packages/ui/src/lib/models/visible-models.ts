/** The shape `useUIStore.hiddenModels` holds: a provider/model pair. */
type HiddenModelRef = { providerID: string; modelID: string };

/**
 * Providers reduced to the models the app may offer. This is the one rule
 * behind both the chat picker and a guest model list: a hidden model is
 * offered nowhere, and a provider left with no visible models disappears.
 */
export const providersWithVisibleModels = <
  Provider extends { id: string; models?: readonly { id?: string }[] },
>(
  providers: readonly Provider[],
  hiddenModels: readonly HiddenModelRef[],
): Provider[] => {
  const visible: Provider[] = [];
  for (const provider of providers) {
    const models = (Array.isArray(provider.models) ? provider.models : []).filter((model) => (
      !hiddenModels.some((hidden) => hidden.providerID === provider.id && hidden.modelID === model.id)
    ));
    if (models.length > 0) visible.push({ ...provider, models });
  }
  return visible;
};
