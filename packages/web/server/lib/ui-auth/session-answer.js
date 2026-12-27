const readServerIdentity = async (getServerId) => {
  try {
    const raw = await getServerId?.();
    const serverId = Object.prototype.toString.call(raw) === '[object String]' ? raw.trim() : '';
    return serverId ? { serverId } : {};
  } catch {
    return {};
  }
};

export const createSessionAnswer = ({ clientAuthController, getServerId }) => (
  async (body, ttlMs, authMethod) => {
    if (body?.issueClientToken !== true || !(clientAuthController?.createClient instanceof Function)) {
      return { authenticated: true };
    }
    const created = await clientAuthController.createClient({
      fallbackLabel: body.clientLabel,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      clientKind: body.clientKind,
      dedupeKey: body.dedupeKey,
      authMethod,
      deviceName: body.deviceName,
      devicePlatform: body.devicePlatform,
      deviceModel: body.deviceModel,
      appVersion: body.appVersion,
    });
    if (!created?.token) return { authenticated: true };
    return {
      authenticated: true,
      clientToken: created.token,
      client: created.client,
      ...(await readServerIdentity(getServerId)),
    };
  }
);
