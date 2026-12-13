import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const onPath of [false, true]) {
  test.skipIf(process.platform === 'win32')('uses the installed CLI once per action with PATH lookup ' + onPath, async () => {
    const home = await mkdtemp(join(tmpdir(), 'guest profile '));
    const bin = join(home, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'agentsbb'), `#!/bin/sh
case "$1" in
  --version) echo agentsbb 1.2.3 ;;
  status) echo "exe: $0"; echo "daemon: stopped" ;;
  daemon) echo "$2" >> "$HOME/actions" ;;
  update) echo "$2" >> "$HOME/actions"; echo "lookup unavailable" >&2; exit 2 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const address = socket.address();
    if (!address || typeof address === 'string') throw new Error('missing loopback address');
    socket.close();
    await once(socket, 'close');
    const token = randomUUID();
    const service = spawn(process.execPath, [join(import.meta.dir, 'main.ts')], {
      env: {
        HOME: home,
        PATH: onPath ? bin + ':/usr/bin:/bin' : '/usr/bin:/bin',
        OPENCHAMBER_SERVICE_PORT: String(address.port),
        OPENCHAMBER_SERVICE_TOKEN: token,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const request = async (route: string, method = 'GET') => {
      const res = await fetch('http://127.0.0.1:' + address.port + route, { method, headers: { authorization: 'Bearer ' + token } });
      expect(res.ok).toBe(true);
      return res.json();
    };
    try {
      await once(service.stdout, 'data', { signal: AbortSignal.timeout(3000) });
      expect(await request('/status')).toMatchObject({ cli: { agentsbb: { installed: true, version: '1.2.3', path: join(bin, 'agentsbb') } } });
      expect(await request('/daemon/start', 'POST')).toMatchObject({ ok: true });
      await request('/install', 'POST');
      const deadline = Date.now() + 1500;
      let job = await request('/install-state');
      while (job.running && Date.now() < deadline) {
        await Bun.sleep(10);
        job = await request('/install-state');
      }
      expect(job.result).toMatchObject({ ok: true, code: 'already-installed' });
      expect(await request('/update-check')).toMatchObject({ error: 'lookup unavailable' });
      expect(await readFile(join(home, 'actions'), 'utf8')).toBe('start\n--check\n');
    } finally {
      if (service.kill()) await once(service, 'exit');
      await rm(home, { recursive: true, force: true });
    }
  });
}
