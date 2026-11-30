// Archive readers for the release artifacts. Both formats ship the binary at
// the archive root (no wrapping directory); we take exactly that entry.
import zlib from 'node:zlib';

const tarString = (buffer: Buffer, start: number, length: number): string => (
  buffer.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '').trim()
);

const readTar = (buffer: Buffer, name: string): Buffer | null => {
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) return null;
    const entry = tarString(header, 0, 100);
    const size = Number.parseInt(tarString(header, 124, 12), 8) || 0;
    const flag = String.fromCharCode(header[156] ?? 48);
    const dataStart = offset + 512;
    if ((entry === name || entry === `./${name}`) && (flag === '0' || flag === '\0' || flag === ' ')) {
      return buffer.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
};

const readZip = (buffer: Buffer, name: string): Buffer | null => {
  // End of central directory: scan backwards for the signature.
  let eocd = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 66_000); index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) { eocd = index; break; }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let entry = 0; entry < count; entry += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip: bad central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const entryName = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (entryName === name) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(start, start + compressedSize);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`zip: unsupported compression method ${method}`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
};

export const extractRootEntry = (buffer: Buffer, format: string, name: string): Buffer | null => {
  if (format === 'zip') return readZip(buffer, name);
  if (format === 'tar.gz') return readTar(zlib.gunzipSync(buffer), name);
  if (format === 'binary') return buffer;
  throw new Error(`unsupported artifact format ${format}`);
};
