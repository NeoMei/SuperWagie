import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { literalPathspec } from './directory-entry.js';
import { buildGitEnv, getGitBinary, getRepositoryRoot, runGitCommand } from './service.js';

const fsp = fs.promises;
const MAX_BLAME_BYTES = 1_000_000;
const MAX_BLAME_LINES = 50_000;
const MAX_BLAME_OUTPUT_BYTES = 20 * 1024 * 1024;
const UNCOMMITTED_HASH = /^0+$/;
const BLAME_LINE_HEADER = /^([0-9a-f]{40}(?:[0-9a-f]{24})?) \d+ \d+/;

const WINDOWS_1252_BYTES_80_TO_9F = [
  0x20ac, null, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
  0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, null, 0x017d, null,
  null, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
  0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, null, 0x017e, 0x0178,
];

const isTextControlByte = (byte) => byte === 0x09 || byte === 0x0a || byte === 0x0b || byte === 0x0c || byte === 0x0d || byte === 0x1a || byte === 0x1b;
const THREE_NON_ASCII_LETTERS = /(?:(?=\P{ASCII})\p{L}){3}/u;
const CENTRAL_EUROPEAN_LETTER_AS_SYMBOL = /\p{L}[£¥¯³¹¿]/u;

const decodeWindows1252 = (bytes) => {
  const codeUnits = new Uint16Array(bytes.length);
  let index = 0;
  for (const byte of bytes) {
    if (byte < 0x20 && !isTextControlByte(byte)) return null;
    const codePoint = byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252_BYTES_80_TO_9F[byte - 0x80] ?? null : byte;
    if (codePoint === null) return null;
    codeUnits[index] = codePoint;
    index += 1;
  }
  return Buffer.from(codeUnits.buffer).toString('utf16le');
};

const decodeDetectedText = (bytes) => {
  if (!isUtf8(bytes)) {
    const text = decodeWindows1252(bytes);
    if (text !== null && !THREE_NON_ASCII_LETTERS.test(text) && !CENTRAL_EUROPEAN_LETTER_AS_SYMBOL.test(text)) {
      return text;
    }
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
};

const toGitPath = (value) => value.replace(/\\/g, '/');

const isInsideOrSameDirectory = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

const execBlameGit = (file, args, { input, ...options }) => (
  new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  })
);

const decodeUtf8 = (latin1) => Buffer.from(latin1, 'latin1').toString('utf8');

const parsePorcelainBlame = (output) => {
  const commits = [];
  const indexByHash = new Map();
  const lines = [];
  const annotated = [];
  let currentIndex = -1;
  for (const line of output.split(/\r?\n/)) {
    const header = BLAME_LINE_HEADER.exec(line);
    if (header) {
      const hash = header[1] ?? '';
      if (UNCOMMITTED_HASH.test(hash)) {
        currentIndex = -1;
      } else {
        if (!indexByHash.has(hash)) {
          indexByHash.set(hash, commits.length);
          commits.push({ hash, author: '', authorTime: 0, summary: '' });
        }
        currentIndex = indexByHash.get(hash) ?? -1;
      }
      continue;
    }
    if (line.startsWith('\t')) {
      lines.push(currentIndex);
      annotated.push(line.slice(1));
      continue;
    }
    const current = commits[currentIndex];
    if (current) {
      if (line.startsWith('author ')) current.author = decodeUtf8(line.slice('author '.length));
      else if (line.startsWith('author-time ')) current.authorTime = Number(line.slice('author-time '.length));
      else if (line.startsWith('summary ')) current.summary = decodeUtf8(line.slice('summary '.length));
    }
  }
  return { commits, lines, annotated };
};

const isTextOf = (annotated, bytes) => {
  const lines = bytes.toString('latin1').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines.length === annotated.length && lines.every((line, index) => line === annotated[index]);
};

const notInRepository = () => Object.assign(new Error('File not found in repository'), { code: 'path_not_found' });

const resolveBlameFile = async (directory, repoRoot, filePath) => {
  const requested = path.resolve(directory, filePath);
  const [realRoot, realParent] = await Promise.all([fsp.realpath(repoRoot), fsp.realpath(path.dirname(requested)).catch(() => null)]);
  if (realParent === null || !isInsideOrSameDirectory(realRoot, realParent)) throw notInRepository();
  const absolutePath = path.join(realParent, path.basename(requested));
  return { absolutePath, repoPath: toGitPath(path.relative(realRoot, absolutePath)) };
};

const readBlameBytes = async (absolutePath) => {
  const entry = await fsp.lstat(absolutePath).catch(() => null);
  if (!entry?.isFile()) throw notInRepository();
  const handle = await fsp.open(absolutePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    const named = await fsp.lstat(absolutePath, { bigint: true }).catch(() => null);
    const parent = path.dirname(absolutePath);
    const parentUnmoved = await fsp.realpath(parent).then((real) => real === parent, () => false);
    if (!parentUnmoved || !opened.isFile() || named?.ino !== opened.ino || named.dev !== opened.dev) throw notInRepository();
    const bytes = Buffer.alloc(MAX_BLAME_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > MAX_BLAME_BYTES ? null : bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
};

const hasTooManyLines = (bytes) => {
  let lines = bytes.length > 0 && bytes.at(-1) !== 10 ? 1 : 0;
  for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1)) {
    lines += 1;
  }
  return lines > MAX_BLAME_LINES;
};

const isCommittedFile = async (repoRoot, repoPath, env) => {
  const listing = await runGitCommand(repoRoot, ['ls-tree', '-z', '--full-tree', 'HEAD', '--', literalPathspec(repoPath)], { env });
  if (listing.success) return listing.stdout.split('\0').some((record) => record.startsWith('100') && record.slice(record.indexOf('\t') + 1) === repoPath);
  const head = await runGitCommand(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], { env });
  if (head.exitCode === 1 && !head.stderr.trim()) return false;
  throw new Error(listing.stderr || listing.message || 'Failed to read the committed file');
};

export async function getBlame(directory, filePath) {
  const repoRoot = await getRepositoryRoot(directory);
  const { absolutePath, repoPath } = await resolveBlameFile(directory, repoRoot, filePath);
  const bytes = await readBlameBytes(absolutePath);
  if (!bytes || hasTooManyLines(bytes)) return { kind: 'too-large' };
  const env = { ...await buildGitEnv(repoRoot, false), GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' };
  if (!await isCommittedFile(repoRoot, repoPath, env)) return { kind: 'untracked' };
  try {
    const { stdout } = await execBlameGit(getGitBinary(), ['blame', '--porcelain', '--no-textconv', '--contents', '-', '--', repoPath], {
      cwd: repoRoot, env, input: bytes, encoding: 'buffer', windowsHide: true, maxBuffer: MAX_BLAME_OUTPUT_BYTES,
    });
    const { commits, lines, annotated } = parsePorcelainBlame(stdout.toString('latin1'));
    if (!isTextOf(annotated, bytes)) return { kind: 'converted' };
    return { kind: 'blame', commits, lines, text: decodeDetectedText(bytes) };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { kind: 'too-large' };
    throw error;
  }
}
