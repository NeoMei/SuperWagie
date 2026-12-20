import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const mainSource = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8');

test('desktop_read_file IPC command stays removed from main.mjs', () => {
  assert.equal(mainSource.includes("case 'desktop_read_file':"), false);
  assert.equal(mainSource.includes('desktop_read_file'), false);
});
