import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { extractRootEntry } from './archive.ts';

const FIXTURE_DIR = process.env.XUANGENE_FIXTURE_DIR ?? 'D:\\cq\\work\\code\\openky\\multica\\tmp\\release-fixture';
const fixtureReady = fs.existsSync(path.join(FIXTURE_DIR, 'v0.4.37'));

const storedZip = (name: string, data: Buffer): Buffer => {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  const nameBuffer = Buffer.from(name, 'utf8');
  const centralDir = Buffer.concat([central, nameBuffer]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(local.length + nameBuffer.length + data.length, 16);
  return Buffer.concat([local, nameBuffer, data, centralDir, eocd]);
};

const tarGz = (name: string, data: Buffer): Buffer => {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write('0000644\0', 100, 'utf8');
  header.write('0000000\0', 108, 'utf8');
  header.write('0000000\0', 116, 'utf8');
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'utf8');
  header.write('00000000000\0', 136, 'utf8');
  header.write('        ', 148, 'utf8');
  header.write('0', 156, 'utf8');
  header.write('ustar\0', 257, 'utf8');
  header.write('00', 263, 'utf8');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'utf8');
  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  data.copy(padded);
  return zlib.gzipSync(Buffer.concat([header, padded, Buffer.alloc(1024)]));
};

describe('extractRootEntry', () => {
  test('zip：按根条目名取，不脱层', () => {
    const data = Buffer.from('fake binary');
    const zip = storedZip('xuangene.exe', data);
    expect(extractRootEntry(zip, 'zip', 'xuangene.exe')?.toString()).toBe('fake binary');
    expect(extractRootEntry(zip, 'zip', 'xuangene')).toBe(null);
  });

  test('tar.gz：按根条目名取', () => {
    const data = Buffer.from('tar binary');
    expect(extractRootEntry(tarGz('xuangene', data), 'tar.gz', 'xuangene')?.toString()).toBe('tar binary');
  });

  test('binary 格式原样返回', () => {
    expect(extractRootEntry(Buffer.from('raw'), 'binary', 'xuangene')?.toString()).toBe('raw');
  });

  test.skipIf(!fixtureReady)('fixture zip：条目是 PE，归档 sha256 与 checksums.txt 一致', () => {
    const dir = path.join(FIXTURE_DIR, 'v0.4.37');
    const zip = fs.readFileSync(path.join(dir, 'xuangene-cli-0.4.37-windows-amd64.zip'));
    const checksums = fs.readFileSync(path.join(dir, 'checksums.txt'), 'utf8');
    const expected = checksums.split('\n').find((item) => item.includes('windows-amd64'))?.split(/\s+/)[0];
    expect(createHash('sha256').update(zip).digest('hex')).toBe(expected);
    const binary = extractRootEntry(zip, 'zip', 'xuangene.exe');
    expect(binary?.length).toBeGreaterThan(20 * 1024 * 1024);
    expect(binary?.subarray(0, 2).toString()).toBe('MZ');
  });

  test.skipIf(!fixtureReady)('fixture tar.gz：条目是 ELF，归档 sha256 与 checksums.txt 一致', () => {
    const dir = path.join(FIXTURE_DIR, 'v0.4.37');
    const tarball = fs.readFileSync(path.join(dir, 'xuangene-cli-0.4.37-linux-amd64.tar.gz'));
    const checksums = fs.readFileSync(path.join(dir, 'checksums.txt'), 'utf8');
    const expected = checksums.split('\n').find((item) => item.includes('linux-amd64'))?.split(/\s+/)[0];
    expect(createHash('sha256').update(tarball).digest('hex')).toBe(expected);
    const binary = extractRootEntry(tarball, 'tar.gz', 'xuangene');
    expect(binary?.subarray(0, 4).toString('hex')).toBe('7f454c46');
  });
});
