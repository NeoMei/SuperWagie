const BUILT_IN_CONTEXT_PANEL_MODES = [
  'diff',
  'walkthrough',
  'file',
  'context',
  'chat',
  'browser',
  'git',
  'pr',
  'notes',
  'terminal',
  'library',
  'product-help',
  'workflows',
  'lead',
] as const;

type BuiltInContextPanelMode = (typeof BUILT_IN_CONTEXT_PANEL_MODES)[number];
export type PluginContextPanelMode = `plugin:${string}`;
export type ContextPanelMode = BuiltInContextPanelMode | PluginContextPanelMode;

// These reserved bundled entries use the panel protocol inside Settings only.
// Exclude their old tab IDs during restore, placement and guest openSurface.
export const CONTROL_SETTINGS_MODES = {
  'computer-use': 'plugin:openchamber-builtin-cua',
  'browser-control': 'plugin:openchamber-builtin-browserskill',
} as const satisfies Record<string, PluginContextPanelMode>;

const PLUGIN_MODE = /^plugin:[a-z][a-z0-9-]*$/;

const BUILT_IN_MODE_SET = new Set<string>(BUILT_IN_CONTEXT_PANEL_MODES);

export const isPluginContextPanelMode = (mode: string): mode is PluginContextPanelMode => {
  return PLUGIN_MODE.test(mode);
};

export const isContextPanelMode = (mode: string): mode is ContextPanelMode => {
  if (mode === CONTROL_SETTINGS_MODES['computer-use'] || mode === CONTROL_SETTINGS_MODES['browser-control']) return false;
  return BUILT_IN_MODE_SET.has(mode) || isPluginContextPanelMode(mode);
};

export const pluginIdFromMode = (mode: PluginContextPanelMode): string => mode.slice('plugin:'.length);

export const pluginModeFromId = (id: string): PluginContextPanelMode => `plugin:${id}`;
