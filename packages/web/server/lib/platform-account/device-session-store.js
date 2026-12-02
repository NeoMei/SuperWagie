import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../opencode/atomic-write.js';

// File names bind credentials to one runtime identity, UniHub origin and application.
// Only the server reads the encryption key or the device bearer.
export function createDeviceSessionStore(dataDir) {
  const dir = path.join(dataDir, 'credentials', 'unihub-device');
  const keyPath = path.join(dir, 'key');
  let key;
  function masterKey() {
    if (!key) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      key = fs.readFileSync(keyPath);
    }
    return key;
  }
  const file = (id) => path.join(dir, createHash('sha256').update(id).digest('hex') + '.enc');
  return {
    read(id) {
      let bytes;
      try { bytes = Buffer.from(fs.readFileSync(file(id), 'utf8'), 'base64'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      const cipher = createDecipheriv('aes-256-gcm', masterKey(), bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(id));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
    },
    write(id, value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', masterKey(), nonce);
      cipher.setAAD(Buffer.from(id));
      const content = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      writeFileAtomic(file(id), Buffer.concat([nonce, cipher.getAuthTag(), content]).toString('base64'));
    },
    remove(id) { fs.rmSync(file(id), { force: true }); },
  };
}
