import net from 'node:net';

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

function pickEphemeralPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.once('listening', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
    server.listen(0, '127.0.0.1');
  });
}

export async function findAvailablePort(preferredPort, excludePort) {
  const start = Number.isFinite(preferredPort) && preferredPort > 0 ? preferredPort : 0;
  if (start === 0) {
    // The OS can hand back the port we just released, so retry when it is excluded.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const port = await pickEphemeralPort();
      if (port !== excludePort) {
        return port;
      }
    }
    throw new Error(`No distinct available port found (excluded ${excludePort})`);
  }

  for (let port = start; port < start + 50; port += 1) {
    if (port === excludePort) {
      continue;
    }
    if (await isPortAvailable(port)) {
      if (port !== start) {
        console.warn(`[electron:dev] port ${start} is unavailable, using ${port} instead.`);
      }
      return port;
    }
  }

  throw new Error(`No available port found near ${start}`);
}
