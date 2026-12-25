import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { registerModelBootstrapRoutes } from './bootstrap-routes.js';

describe('model bootstrap account-key routes', () => {
  it('returns an explicit unsupported response when account-key activation is absent', async () => {
    const app = express();
    registerModelBootstrapRoutes(app);
    const response = await request(app).get('/api/model-configuration/bootstrap/account-key?accountId=account-1');
    expect(response.status).toBe(501);
    expect(response.body).toEqual({ error: 'model_configuration_bootstrap_unsupported', code: 'model_configuration_bootstrap_unsupported' });
  });

  it('does not expose removed manual model-configuration or quick-setup wizard routes', async () => {
    const app = express();
    const accept = async () => ({ accepted: true });
    registerModelBootstrapRoutes(app, {
      resolveIdentity: async () => ({ type: 'session', token: 'fixture-owner' }),
      accountKey: { read: accept, activate: accept },
    });
    await request(app).get('/api/model-configuration').expect(404);
    await request(app).post('/api/model-configuration/connections').send({}).expect(404);
    await request(app).put('/api/model-configuration/bindings/embedding').send({}).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/discover').send({ source: 'session' }).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/issue-key').send({}).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/preview').send({}).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/apply').send({}).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/test').send({}).expect(404);
    await request(app).post('/api/model-configuration/bootstrap/rollback').send({}).expect(404);
  });

  it('rejects malformed account-key input without echoing it', async () => {
    const app = express();
    const accept = async () => ({ accepted: true });
    registerModelBootstrapRoutes(app, {
      resolveIdentity: async () => ({ type: 'session', token: 'fixture-owner' }),
      accountKey: { read: accept, activate: accept },
    });
    const response = await request(app).post('/api/model-configuration/bootstrap/account-key').send({ accountId: 'account-1', action: 'activate', extraSecret: 'fixture-secret' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain('fixture-secret');
  });

  it('preserves explicit funding selection at the account-key route', async () => {
    const app = express();
    const seen = [];
    const accept = async (input) => { seen.push(input); return { accepted: true }; };
    registerModelBootstrapRoutes(app, {
      resolveIdentity: async () => ({ type: 'session', token: 'fixture-owner' }),
      accountKey: { read: accept, activate: accept },
    });
    await request(app).get('/api/model-configuration/bootstrap/account-key?accountId=account-1&fundingMode=credits').expect(200);
    await request(app).post('/api/model-configuration/bootstrap/account-key').send({ accountId: 'account-1', action: 'activate', fundingMode: 'credits' }).expect(200);
    await request(app).post('/api/model-configuration/bootstrap/account-key').send({ accountId: 'account-1', action: 'repair', fundingMode: 'credits' }).expect(200);
    expect(seen.map((input) => input.fundingMode)).toEqual(['credits', 'credits', 'credits']);
    await request(app).post('/api/model-configuration/bootstrap/account-key').send({ accountId: 'account-1', action: 'activate', fundingMode: 'unknown' }).expect(400);
    expect(seen).toHaveLength(3);
  });
});
