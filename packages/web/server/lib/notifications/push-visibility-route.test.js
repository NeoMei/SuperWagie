import { describe, expect, it, vi } from 'vitest';

import { registerNotificationRoutes } from './routes.js';

const createVisibilityRoute = () => {
  const routes = new Map();
  const updateUiVisibility = vi.fn();
  registerNotificationRoutes({
    get: () => {},
    post: (route, handler) => routes.set(route, handler),
    delete: () => {},
  }, {
    ensurePushInitialized: async () => {},
    getUiSessionTokenFromRequest: () => 'ui-token',
    updateUiVisibility,
  });

  const post = async (body) => {
    const res = {
      status: vi.fn(function status() { return this; }),
      json: vi.fn(function json() { return this; }),
    };
    await routes.get('/api/push/visibility')({ headers: {}, body }, res);
    return res;
  };

  return { updateUiVisibility, post };
};

describe('push visibility route', () => {
  it('forwards platform and leaves desktopActive undefined when omitted', async () => {
    const { updateUiVisibility, post } = createVisibilityRoute();

    const res = await post({ visible: true, platform: 'desktop' });

    expect(updateUiVisibility).toHaveBeenCalledWith('ui-token', true, 'desktop', undefined);
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });

  it('forwards a boolean desktop activity and drops anything else', async () => {
    const active = createVisibilityRoute();
    await active.post({ visible: false, desktopActive: true });
    expect(active.updateUiVisibility).toHaveBeenCalledWith('ui-token', false, undefined, true);

    const inactive = createVisibilityRoute();
    await inactive.post({ visible: false, desktopActive: false });
    expect(inactive.updateUiVisibility).toHaveBeenCalledWith('ui-token', false, undefined, false);

    for (const desktopActive of [1, 'true', null, {}, []]) {
      const ignored = createVisibilityRoute();
      await ignored.post({ visible: false, desktopActive });
      expect(ignored.updateUiVisibility).toHaveBeenCalledWith('ui-token', false, undefined, undefined);
    }
  });
});
