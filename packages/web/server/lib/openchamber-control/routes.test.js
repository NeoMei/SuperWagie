import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { BrowserControlError } from '../browser-control/broker.js';
import { OpenChamberControlError } from './error.js';
import { registerOpenChamberControlRoutes } from './routes.js';

const createApp = (execute, answerPage = vi.fn(), answerSecret = vi.fn(), secretFields = vi.fn(), forgetSavedSecret = vi.fn()) => {
  const app = express();
  registerOpenChamberControlRoutes(app, { controlService: { execute, answerPage, answerSecret, secretFields, forgetSavedSecret } });
  return app;
};

describe('OpenChamber control route', () => {
  it('is a thin adapter over the control service', async () => {
    const execute = vi.fn(async () => ({ projects: [] }));
    const response = await request(createApp(execute))
      .post('/api/openchamber/control')
      .send({ action: 'projects.list', input: {}, contextDirectory: '/repo' })
      .expect(200);
    expect(response.body).toEqual({ projects: [] });
    expect(execute).toHaveBeenCalledWith('projects.list', {}, '/repo', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('preserves service status and partial-result details', async () => {
    const execute = vi.fn(async () => {
      throw new OpenChamberControlError('dispatch failed', 500, {
        partial: true,
        partialAction: 'fork-created',
        sessionId: 'ses_fork',
        directory: '/repo',
      });
    });
    const response = await request(createApp(execute))
      .post('/api/openchamber/control')
      .send({ action: 'session.fork', input: {} })
      .expect(500);
    expect(response.body).toEqual({
      error: 'dispatch failed',
      partial: true,
      partialAction: 'fork-created',
      sessionId: 'ses_fork',
      directory: '/repo',
    });
  });

  it('keeps the status of a browser refusal instead of reporting 500', async () => {
    const execute = vi.fn(async () => {
      throw new BrowserControlError('The user is interacting with this page in the panel right now.', 409);
    });
    const response = await request(createApp(execute))
      .post('/api/openchamber/control')
      .send({ action: 'browser.click', input: {} })
      .expect(409);
    expect(response.body).toEqual({ error: 'The user is interacting with this page in the panel right now.' });
  });
});

describe('page answer route', () => {
  it('hands the answer to the waiting call', async () => {
    const answerPage = vi.fn(() => ({ answered: true }));
    const body = { sessionId: 'ses_1', callId: 'call_1', summary: 'Layout B', data: { layout: 'b' } };
    const response = await request(createApp(vi.fn(), answerPage))
      .post('/api/openchamber/render/answer')
      .send(body)
      .expect(200);
    expect(response.body).toEqual({ answered: true });
    expect(answerPage).toHaveBeenCalledWith(body);
  });

  it('reports a page that no longer waits as an error, never as success', async () => {
    const answerPage = vi.fn(() => {
      throw new OpenChamberControlError('This page is no longer waiting for an answer', 404);
    });
    const response = await request(createApp(vi.fn(), answerPage))
      .post('/api/openchamber/render/answer')
      .send({ sessionId: 'ses_1', callId: 'call_1', summary: 'B' })
      .expect(404);
    expect(response.body).toEqual({ error: 'This page is no longer waiting for an answer' });
  });
});

describe('secret answer routes', () => {
  it('hands a private secret answer to the waiting call', async () => {
    const answerSecret = vi.fn(() => ({ status: 'saved' }));
    const body = { sessionId: 'ses_1', callId: 'call_1', value: 'private-value' };
    const response = await request(createApp(vi.fn(), vi.fn(), answerSecret))
      .post('/api/openchamber/secret/answer')
      .send(body)
      .expect(200);
    expect(response.body).toEqual({ status: 'saved' });
    expect(answerSecret).toHaveBeenCalledWith(body);
  });

  it('accepts a card with eight maximum-length values over the private route', async () => {
    const answerSecret = vi.fn(() => ({ status: 'submitted' }));
    const values = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`TOKEN_${index}`, 'a'.repeat(16_000)]));
    const body = { sessionId: 'ses_1', callId: 'call_1', values };
    await request(createApp(vi.fn(), vi.fn(), answerSecret))
      .post('/api/openchamber/secret/answer')
      .send(body)
      .expect(200);
    expect(answerSecret).toHaveBeenCalledWith(body);
  });

  it('returns secret run fields for the private card, read with the call in the query', async () => {
    const secretFields = vi.fn(() => ({ fields: ['TOKEN'], reused: [] }));
    const query = { sessionId: 'ses_1', callId: 'call_1' };
    const response = await request(createApp(vi.fn(), vi.fn(), vi.fn(), secretFields))
      .get('/api/openchamber/secret/fields')
      .query(query)
      .expect(200);
    expect(response.body).toEqual({ fields: ['TOKEN'], reused: [] });
    expect(secretFields).toHaveBeenCalledWith(query);
  });

  it('forgets a saved secret for the card and reports what the store refused', async () => {
    const forgetSavedSecret = vi.fn(() => ({ fields: ['TOKEN'], reused: [], saved: [], savedGlobally: [], savedInBoth: [], canSave: true, canSaveGlobally: true }));
    const body = { sessionId: 'ses_1', callId: 'call_1', env: 'TOKEN' };
    const response = await request(createApp(vi.fn(), vi.fn(), vi.fn(), vi.fn(), forgetSavedSecret))
      .post('/api/openchamber/secret/forget-saved')
      .send(body)
      .expect(200);
    expect(response.body).toMatchObject({ fields: ['TOKEN'] });
    expect(forgetSavedSecret).toHaveBeenCalledWith(body);
  });

  it('answers a forgotten secret that changed meanwhile with the conflict', async () => {
    const forgetSavedSecret = vi.fn(() => { throw new OpenChamberControlError('The saved secret changed on this card, so nothing was forgotten', 409); });
    await request(createApp(vi.fn(), vi.fn(), vi.fn(), vi.fn(), forgetSavedSecret))
      .post('/api/openchamber/secret/forget-saved')
      .send({ sessionId: 'ses_1', callId: 'call_1', env: 'TOKEN' })
      .expect(409);
  });
});
