import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { findAvailablePort } from './hmr-ports.mjs';

test('ephemeral ports stay distinct when the first one is excluded', async () => {
  const first = await findAvailablePort(0);
  const second = await findAvailablePort(0, first);
  assert.notEqual(second, first, 'the excluded port must not be reused');
});

test('an available explicit port is returned as is', async () => {
  const port = await findAvailablePort(0);
  assert.equal(await findAvailablePort(port), port);
});

test('an occupied explicit port falls through to the next available one', async () => {
  const occupied = await findAvailablePort(0);
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(occupied, '127.0.0.1', resolve);
  });
  try {
    const next = await findAvailablePort(occupied);
    assert.notEqual(next, occupied);
    assert.ok(next > occupied && next < occupied + 50, `expected a port after ${occupied}, got ${next}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
