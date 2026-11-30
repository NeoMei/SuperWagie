import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

const RANGE_BYTES = 4 * 1024 * 1024;
const RANGE_TIMEOUT_MS = 5 * 60_000;
const RETRY_DELAYS = [250, 1000, 2500];

// npm gives us a digest. The first response supplies the archive length.
export const downloadRuntimeArchive = async ({ url, integrity, file, fetchImpl }) => {
  let offset = 0;
  let size;
  let failures = 0;
  while (size === undefined || offset < size) {
    const end = Math.min(offset + RANGE_BYTES, size ?? Infinity) - 1;
    try {
      const response = await fetchImpl(url, {
        headers: { Range: `bytes=${offset}-${end}`, 'Accept-Encoding': 'identity' },
        signal: AbortSignal.timeout(RANGE_TIMEOUT_MS),
      });
      if (response.status === 200 && response.body) {
        // A server ignoring Range sends the whole file, even after a retry.
        offset = 0;
        await pipeline(Readable.fromWeb(response.body), createWriteStream(file, { flags: 'w' }));
        break;
      }
      if (response.status !== 206 || !response.body) {
        await response.body?.cancel();
        throw Object.assign(new Error(`Engine download returned HTTP ${response.status}.`), {
          retryable: [408, 429, 500, 502, 503, 504].includes(response.status),
        });
      }
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range'));
      const total = Number(range?.[3]);
      const last = Math.min(end, total - 1);
      if (!range || !Number.isSafeInteger(total) || total <= offset || (size !== undefined && total !== size)
        || Number(range[1]) !== offset || Number(range[2]) !== last) {
        await response.body.cancel();
        throw new Error('Engine download returned an inconsistent byte range.');
      }
      size = total;
      const bytes = Buffer.allocUnsafe(last - offset + 1);
      let received = 0;
      for await (const chunk of response.body) {
        if (chunk.length > bytes.length - received) throw new Error('Engine download exceeded its byte range.');
        bytes.set(chunk, received);
        received += chunk.length;
      }
      if (received !== bytes.length) {
        throw Object.assign(new Error('Engine download returned an incomplete range.'), { retryable: true });
      }
      // Each range is committed only after its response has completed. An
      // interrupted body can retry the same offset without duplicating bytes.
      await writeFile(file, bytes, { flag: offset ? 'a' : 'w' });
      offset = last + 1;
      failures = 0;
    } catch (error) {
      const transient = error instanceof TypeError || error.name === 'TimeoutError'
        || error.name === 'AbortError' || error.code === 'ECONNRESET' || error.retryable;
      if (!transient) throw error;
      if (failures === RETRY_DELAYS.length) {
        throw new Error('Engine download was interrupted after multiple attempts.', { cause: error });
      }
      await delay(RETRY_DELAYS[failures++]);
    }
  }

  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (`sha512-${hash.digest('base64')}` !== integrity) {
    throw new Error('The OpenCode runtime failed its npm integrity check.');
  }
};
