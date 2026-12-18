import { isRecord, isString } from '../shared/guards.js';

const CAPTURE_RESULT_LIMIT = '48mb';

/**
 * Result callback for in-app browser actions.
 *
 * The client that owns the browser view posts here with the outcome of a
 * request it received over the event stream. Only the request id is trusted to
 * correlate; an unknown id is accepted with `matched: false` rather than an
 * error, because a client answering after a timeout has done nothing wrong.
 */
export function registerBrowserControlRoutes(app, { express, broker }) {
  // Claiming is separate from answering so that a client learns whether it may
  // act *before* it acts. Deciding by whose result arrives first would be too
  // late: by then every client has already clicked.
  app.post('/api/browser-control/claim', express.json({ limit: '4kb' }), (req, res) => {
    const requestId = isString(req.body?.requestId) ? req.body.requestId.trim() : '';
    if (!requestId) {
      res.status(400).json({ error: 'requestId is required' });
      return;
    }
    res.json({ granted: broker.claim(requestId) });
  });

  // This server attaches body parsing per route rather than globally. Without
  // it `req.body` is undefined here, the client's result is rejected, and the
  // agent sees an unexplained timeout instead of its answer. A page snapshot
  // carries the visible text plus every interactive element, so `/result` is
  // sized for that, while `/capture-result` accepts full-resolution JPEG captures.
  const result = (req, res) => {
    const body = req.body;
    if (!isRecord(body)) {
      res.status(400).json({ error: 'A JSON body is required' });
      return;
    }

    const requestId = isString(body.requestId) ? body.requestId.trim() : '';
    if (!requestId) {
      res.status(400).json({ error: 'requestId is required' });
      return;
    }

    const matched = broker.resolve(requestId, {
      ok: body.ok === true,
      data: body.data ?? null,
      error: isString(body.error) ? body.error : '',
    });

    res.json({ matched });
  };

  app.post('/api/browser-control/result', express.json({ limit: '2mb' }), result);
  app.post('/api/browser-control/capture-result', express.json({ limit: CAPTURE_RESULT_LIMIT }), result);
}
