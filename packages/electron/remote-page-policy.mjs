// What a remote host's page may hand to, or read from, the desktop shell.
// These IPC commands are remote-safe (COMMANDS_SAFE_FOR_REMOTE), so
// their payloads are the boundary between one server and the local app.

// Splash colours are written into the splash page's <style>, and that page
// runs on the trusted openchamber-ui://app origin. Only a plain colour value
// is accepted: anything that could close the declaration is not.
const SPLASH_COLOR_PATTERN = /^(?:#[\da-f]{3,8}|(?:rgba?|hsla?|oklch|oklab)\([\d.,%\s/+-]*\))$/i;

export const isSplashColor = (value) => SPLASH_COLOR_PATTERN.test(String(value));

// A remote page may list the saved hosts (its host switcher), but the
// credentials of every host stay with local pages: one server must not read
// the tokens or auth headers the user saved for another.
export const redactHostsConfigForRemote = (config) => ({
  ...config,
  hosts: config.hosts.map(({ clientToken: _clientToken, requestHeaders: _requestHeaders, ...host }) => host),
});

export const COMMANDS_SAFE_FOR_REMOTE = new Set([
  'desktop_hosts_get',
  'desktop_host_probe',
  'desktop_switch_to_local',
  'desktop_new_window',
  'desktop_new_window_at_url',
  'desktop_new_window_for_host',
  'desktop_set_window_title',
  'desktop_set_window_theme',
  'desktop_set_close_tab_target',
  'desktop_is_window_fullscreen',
  'desktop_start_window_drag',
  'desktop_minimize_current_window',
  'desktop_toggle_current_window_maximized',
  'desktop_close_current_window',
  'desktop_get_current_window_state',
  'desktop_get_system_idle_state',
  'desktop_get_app_version',
  'desktop_get_lan_address',
  'desktop_capture_page_rect',
  'desktop_tray_update',
  // A remote page can only dismiss delivered notifications of a session id it names.
  'desktop_clear_session_notifications',
]);
