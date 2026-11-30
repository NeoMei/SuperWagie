import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { downloadRuntimeArchive } from './download-runtime-archive.js';

const chunk = 4 * 1024 * 1024;
const data = Buffer.concat([Buffer.alloc(chunk, 1), Buffer.from('final bytes')]);
const integrity = 'sha512-' + createHash('sha512').update(data).digest('base64');
let directory;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'engine-archive-')); });
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });
const download = (fetchImpl) => downloadRuntimeArchive({ file: path.join(directory, 'archive'), url: 'https://registry.npmjs.org/fixture', integrity, fetchImpl });
const partial = (start, end, body = data.subarray(start, end + 1)) => new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${data.length}` } });

it('retries an interrupted range without fetching the completed prefix again', async () => {
  const ranges = [];
  await download(async (_url, { headers }) => {
    ranges.push(headers.Range);
    if (ranges.length === 1) return partial(0, chunk - 1);
    if (ranges.length === 2) return partial(chunk, data.length - 1, data.subarray(chunk, chunk + 2));
    return partial(chunk, data.length - 1);
  });
  expect(ranges).toEqual([`bytes=0-${chunk - 1}`, `bytes=${chunk}-${data.length - 1}`, `bytes=${chunk}-${data.length - 1}`]);
  expect((await fs.stat(path.join(directory, 'archive'))).size).toBe(data.length);
});

it('replaces the partial archive when a later request returns the whole file', async () => {
  await download(async (_url, { headers }) => headers.Range.startsWith('bytes=0-')
    ? partial(0, chunk - 1) : new Response(data));
});

it('rejects a range starting at a different offset', async () => {
  await expect(download(async () => partial(1, chunk))).rejects.toThrow('inconsistent byte range');
});
