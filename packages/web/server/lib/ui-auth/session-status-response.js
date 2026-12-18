export const sendSessionStatus = (res, status, body) => {
  const text = JSON.stringify(body);
  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(text));
  res.end(text);
};

export const createSessionStatusHandler = (tunnelAuth, uiAuth) => async (req, res) => {
  const requestScope = tunnelAuth.classifyRequestScope(req);
  if (requestScope === 'tunnel' || requestScope === 'unknown-public') {
    const tunnelSession = tunnelAuth.getTunnelSessionFromRequest(req);
    if (tunnelSession) return sendSessionStatus(res, 200, { authenticated: true, scope: 'tunnel' });
    tunnelAuth.clearTunnelSessionCookie(req, res);
    return sendSessionStatus(res, 401, { authenticated: false, locked: true, tunnelLocked: true });
  }

  try {
    await uiAuth.handleSessionStatus(req, res);
  } catch {
    res.status(500).json({ error: 'Internal server error' });
  }
};
