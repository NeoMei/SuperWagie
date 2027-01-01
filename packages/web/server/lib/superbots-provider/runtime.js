import express from 'express';
import { z } from 'zod';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { digest, ref } from './contract.js';
import { openJournal } from './journal.js';
import { sources } from './transport.js';
import { createWorker } from './worker.js';

const invitation = z.strictObject({
  agent: z.string().min(1).max(128), inviteId: ref, origin: z.string().max(512),
});

export async function registerSuperBotsProvider(app, {
  dataDir, resolveOwner, isRequestOriginAllowed, env = process.env,
}) {
  let journal;
  const workers = [];
  let closed = false;
  const close = async () => {
    closed = true;
    await Promise.all(workers.map(({ worker }) => worker.close()));
    journal?.close();
    journal = undefined;
  };
  if (env.OPENCHAMBER_SUPERBOTS_PROVIDER === '1' && !isEnterpriseMode()) {
    try {
      const configured = await sources(env);
      journal = await openJournal(dataDir);
      for (const source of configured) {
        workers.push({ source, worker: createWorker(source, journal) });
      }
    } catch {
      await close();
      console.warn('[superbots] Provider unavailable. Check the grant and data directory.');
    }
  }

  // Only an explicit submission by the signed-in grant owner can start a
  // claim. A preview, an agent tool or a URL access token cannot start one.
  const route = '/api/openchamber/superbots/claim';
  app.post(route, express.json({ limit: '2kb', inflate: false }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isEnterpriseMode()) return res.status(403).json({ code: 'enterprise_mode' });
    if (closed || !journal) return res.sendStatus(503);
    if (!req.is('application/json') || !req.headers.origin || !await isRequestOriginAllowed(req)) return res.sendStatus(403);
    const input = invitation.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    try {
      const owner = await resolveOwner(req, res);
      if (!owner?.issuer || !owner.userId) return res.sendStatus(403);
      const entry = workers.find(({ source: { binding, service } }) =>
        service === input.data.origin && binding.agentName === input.data.agent
        && binding.inviteId === input.data.inviteId && binding.ownerRef === digest(owner.issuer, owner.userId));
      if (!entry) return res.sendStatus(403);
      await entry.worker.activate();
      return res.status(202).json({ state: 'claimed' });
    } catch {
      return res.sendStatus(503);
    }
  });
  app.all(route, (_req, res) => res.sendStatus(405));
  return { close };
}
