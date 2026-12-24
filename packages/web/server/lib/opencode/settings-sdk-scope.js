export const isSettingsSdkRoute = (pathname) =>
  /^\/api\/(?:agent|command|skill|plugin|provider(?:\/[^/]+)?|config|mcp|experimental\/mcp\/[^/]+\/(?:connect|disconnect)|websearch\/provider|model(?:\/default)?|integration(?:\/[^/]+(?:\/connect\/.*)?)?|credential\/[^/]+(?:\/activate)?|openchamber\/settings\/(?:config-view|catalog\/(?:provider(?:\/[^/]+)?|model(?:\/default)?)))\/?$/.test(pathname);
