import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildSwapScript,
  downloadMacUpdateZip,
  findAppBundle,
  hashFile,
  validateStagedApp,
  verifyDownload,
  withMacUpdateStaging,
} from './macos-self-update.mjs';

const withTemp = async (fn) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sw-mac-update-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

test('parallel macOS retries leave the other attempt and legacy Resources intact', async () => {
  await withTemp(async (root) => {
    const legacy = path.join(root, 'superwagie-update-2.7.142', 'unpacked', 'Old.app', 'Contents', 'Resources');
    await mkdir(legacy, { recursive: true });
    await writeFile(path.join(legacy, 'marker'), 'legacy');

    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const first = withMacUpdateStaging(root, async (dir) => {
      const app = path.join(dir, 'Ready.app');
      await mkdir(app);
      started.resolve();
      await finish.promise;
      return app;
    });
    await started.promise;
    try {
      await assert.rejects(withMacUpdateStaging(root, async (dir) => {
        const resources = path.join(dir, 'Partial.app', 'Contents', 'Resources');
        await mkdir(resources, { recursive: true });
        // A valid empty ASAR archive, so Electron mounts it during this test.
        await writeFile(path.join(resources, 'app.asar'), Buffer.from('0400000014000000100000000c0000007b2266696c6573223a7b7d7d', 'hex'));
        throw new Error('unpack failed');
      }), /unpack failed/);
    } finally {
      finish.resolve();
    }
    const ready = await first;
    assert.deepEqual(await readdir(ready.macStagedApp), []);
    assert.equal(await readFile(path.join(legacy, 'marker'), 'utf8'), 'legacy');
    assert.deepEqual((await readdir(root)).sort(), [path.basename(ready.macStagingDir), 'superwagie-update-2.7.142'].sort());
  });
});

// Linux exercises the same swap and rollback script with a directory copy.
const copyCommandForTest = async (dir) => {
  if (process.platform === 'darwin') return undefined;
  const command = path.join(dir, 'test-copy');
  await writeFile(command, '#!/bin/sh\nexec /bin/cp -R "$@"\n', { mode: 0o700 });
  return command;
};

test('resumes an interrupted ZIP from the bytes on disk, or restarts if the server ignores Range', async () => {
  const payload = Buffer.from('verified update bytes');
  for (const honorsRange of [true, false]) {
    await withTemp(async (dir) => {
      const file = path.join(dir, 'update.zip');
      const ranges = [];
      const result = await downloadMacUpdateZip({
        file, url: 'https://example.test/update.zip', size: payload.length,
        sha256: createHash('sha256').update(payload).digest('hex'),
        fetchImpl: async (_url, { headers }) => {
          ranges.push(headers.Range);
          if (ranges.length === 1) return new Response(payload.subarray(0, 5));
          if (!honorsRange) return new Response(payload);
          return new Response(payload.subarray(5), { status: 206, headers: {
            'Content-Range': `bytes 5-${payload.length - 1}/${payload.length}`,
          } });
        },
      });
      assert.deepEqual(ranges, [`bytes=0-${payload.length - 1}`, `bytes=5-${payload.length - 1}`]);
      assert.deepEqual(await readFile(file), payload);
      assert.equal(result.size, payload.length);
    });
  }
});

test('downloads a large ZIP in adjacent ranges and reports progress against the entire ZIP', async () => {
  await withTemp(async (dir) => {
    const rangeSize = 16 * 1024 * 1024;
    const payload = Buffer.alloc(rangeSize + 1, 7);
    const ranges = [];
    const progress = [];
    await downloadMacUpdateZip({
      file: path.join(dir, 'update.zip'), url: 'https://example.test/update.zip', size: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'),
      onProgress: (received, total) => progress.push([received, total]),
      fetchImpl: async (_url, { headers }) => {
        const start = ranges.length === 0 ? 0 : rangeSize;
        const end = start === 0 ? rangeSize - 1 : rangeSize;
        ranges.push(headers.Range);
        return new Response(payload.subarray(start, end + 1), { status: 206, headers: {
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
        } });
      },
    });
    assert.deepEqual(ranges, [`bytes=0-${rangeSize - 1}`, `bytes=${rangeSize}-${rangeSize}`]);
    assert.deepEqual(progress.at(-1), [payload.length, payload.length]);
    assert.ok(progress.every(([, total]) => total === payload.length));
  });
});

test('reports a persistent connection failure after three retries and cleans its staging directory', async () => {
  await withTemp(async (root) => {
    let calls = 0;
    await assert.rejects(withMacUpdateStaging(root, (dir) => downloadMacUpdateZip({
      file: path.join(dir, 'update.zip'), url: 'https://example.test/update.zip', size: 10,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) return new Response('first');
        throw new TypeError('fetch failed');
      },
    })), /E_UPDATE:downloadInterrupted:/);
    assert.equal(calls, 4);
    assert.deepEqual(await readdir(root), []);
  });
});

test('rejects a wrong range, permanent HTTP failure, or corrupted ZIP before unpacking', async () => {
  for (const [response, message] of [
    [new Response('wrong', { status: 206, headers: { 'Content-Range': 'bytes 1-3/4' } }), /E_UPDATE:downloadFailed/],
    [new Response(null, { status: 404 }), /E_UPDATE:downloadFailed:HTTP 404/],
    [new Response('abcd'), /E_UPDATE:checksum/],
  ]) {
    await withTemp(async (dir) => {
      let calls = 0;
      await assert.rejects(downloadMacUpdateZip({
        file: path.join(dir, 'payload'), url: 'https://example.test/update.zip',
        size: 4, sha256: '0'.repeat(64), fetchImpl: async () => { calls++; return response; },
      }), message);
      assert.equal(calls, 1);
    });
  }
});

test('accepts a download that matches the feed and rejects tampering', async () => {
  await withTemp(async (dir) => {
    const file = path.join(dir, 'update.zip');
    await writeFile(file, 'release-bytes');
    const { sha256, size } = await hashFile(file);
    assert.equal(size, 13);

    await verifyDownload({ file, sha256, size });

    await assert.rejects(
      verifyDownload({ file, sha256: 'a'.repeat(64), size }),
      /E_UPDATE:checksum/,
    );
    await assert.rejects(
      verifyDownload({ file, sha256, size: size + 1 }),
      /E_UPDATE:size:13\/14/,
    );
  });
});

test('finds exactly one app bundle in the unpacked update', async () => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, '犇马.app'));
    assert.equal(await findAppBundle(dir), path.join(dir, '犇马.app'));

    await mkdir(path.join(dir, 'second.app'));
    await assert.rejects(findAppBundle(dir), /E_UPDATE:bundle:2/);
  });
});

test('rejects a staged bundle that is a different app or version', async () => {
  const readPlist = async () => ({ CFBundleIdentifier: 'com.superwagie.app', CFBundleShortVersionString: '2.8.0' });

  await validateStagedApp({
    stagedAppPath: '/tmp/any.app',
    expectedVersion: '2.8.0',
    expectedBundleId: 'com.superwagie.app',
    readPlist,
  });

  await assert.rejects(
    validateStagedApp({
      stagedAppPath: '/tmp/any.app',
      expectedVersion: '2.8.1',
      expectedBundleId: 'com.superwagie.app',
      readPlist,
    }),
    /E_UPDATE:bundle:2.8.0\/2.8.1/,
  );
  await assert.rejects(
    validateStagedApp({ stagedAppPath: '/tmp/any.app', expectedBundleId: 'com.other.app', readPlist }),
    /E_UPDATE:bundle:id/,
  );
});

test('the swap script replaces the installed bundle after copying succeeds', async () => {
  await withTemp(async (dir) => {
    const appPath = path.join(dir, 'SuperWagie.app');
    const stagedAppPath = path.join(dir, 'staged.app');
    const backupPath = path.join(dir, 'backup.app');
    const logPath = path.join(dir, 'swap.log');
    const scriptPath = path.join(dir, 'swap.sh');

    await mkdir(appPath);
    await writeFile(path.join(appPath, 'old.txt'), 'old');
    await mkdir(stagedAppPath);
    await writeFile(path.join(stagedAppPath, 'new.txt'), 'new');

    const script = buildSwapScript({
      appPath,
      stagedAppPath,
      backupPath,
      pid: 999999,
      logPath,
      openCommand: '/usr/bin/true',
      copyCommand: await copyCommandForTest(dir),
    });
    await writeFile(scriptPath, script);

    const run = spawnSync('/bin/sh', [scriptPath], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);

    assert.equal(await readFile(path.join(appPath, 'new.txt'), 'utf8'), 'new');
    await assert.rejects(readFile(path.join(appPath, 'old.txt'), 'utf8'));
    assert.match(await readFile(logPath, 'utf8'), /installed/);
  });
});

test('the swap script puts the old bundle back when copying the new one fails', async () => {
  await withTemp(async (dir) => {
    const appPath = path.join(dir, 'SuperWagie.app');
    const backupPath = path.join(dir, 'backup.app');
    const logPath = path.join(dir, 'swap.log');
    const scriptPath = path.join(dir, 'swap.sh');

    await mkdir(appPath);
    await writeFile(path.join(appPath, 'old.txt'), 'old');

    const script = buildSwapScript({
      appPath,
      stagedAppPath: path.join(dir, 'missing.app'),
      backupPath,
      pid: 999999,
      logPath,
      openCommand: '/usr/bin/true',
      copyCommand: await copyCommandForTest(dir),
    });
    await writeFile(scriptPath, script);

    const run = spawnSync('/bin/sh', [scriptPath], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.equal(await readFile(path.join(appPath, 'old.txt'), 'utf8'), 'old');
    assert.match(await readFile(logPath, 'utf8'), /restoring/);
  });
});

test('the swap script safely quotes paths containing shell metacharacters', async () => {
  await withTemp(async (dir) => {
    const marker = path.join(dir, 'pwned');
    const trickyDir = path.join(dir, `user$HOME$(touch ${marker})`);
    const appPath = path.join(trickyDir, 'SuperWagie.app');
    const stagedAppPath = path.join(trickyDir, 'staged.app');
    const backupPath = path.join(trickyDir, 'backup.app');
    const logPath = path.join(trickyDir, 'swap.log');
    const scriptPath = path.join(dir, 'swap-quoted.sh');

    await mkdir(appPath, { recursive: true });
    await mkdir(stagedAppPath, { recursive: true });
    await writeFile(path.join(appPath, 'v.txt'), 'old');
    await writeFile(path.join(stagedAppPath, 'v.txt'), 'new');

    const script = buildSwapScript({
      appPath,
      stagedAppPath,
      backupPath,
      pid: 999999,
      logPath,
      openCommand: '/usr/bin/true',
      copyCommand: await copyCommandForTest(dir),
    });
    await writeFile(scriptPath, script);

    const run = spawnSync('/bin/sh', [scriptPath], { encoding: 'utf8' });
    assert.equal(run.status, 0, await readFile(logPath, 'utf8').catch(() => run.stderr));
    assert.equal(await readFile(path.join(appPath, 'v.txt'), 'utf8'), 'new');
    await assert.rejects(() => readFile(marker));
  });
});
