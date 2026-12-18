import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import * as realChildProcess from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execCalls = [];
const execMock = mock(() => {
  throw new Error('exec should be called through promisify');
});

execMock[promisify.custom] = (command, options) => {
  execCalls.push({ command, options });
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve({ stdout: '/repo/.git\n/repo/.git\n', stderr: '' });
    }, 10);
  });
};

mock.module('child_process', () => ({
  ...realChildProcess,
  exec: execMock,
}));

const uri = (fsPath) => ({ fsPath });
let workspaceMatches;

mock.module('vscode', () => ({
  workspace: {
    workspaceFolders: [{ uri: { fsPath: '/workspace' } }],
    findFiles: async (_include, _exclude, _limit, token) => (
      Array.isArray(workspaceMatches) ? workspaceMatches : workspaceMatches ? workspaceMatches(token) : []
    ),
    fs: {
      readDirectory: async (directory) => (await fs.readdir(directory.fsPath, { withFileTypes: true }))
        .map((entry) => [entry.name, entry.isDirectory() ? 2 : 1]),
    },
  },
  Uri: {
    file: uri,
    joinPath: (base, name) => uri(path.join(base.fsPath, name)),
  },
  FileType: {
    File: 1,
    Directory: 2,
  },
  RelativePattern: class {},
  CancellationTokenSource: class {
    token = { isCancellationRequested: false };
    cancel() { this.token.isCancellationRequested = true; }
    dispose() {}
  },
  window: {},
}));

const { clearGitReadCacheForTests, handleFsBridgeMessage } = await import('./bridge-fs-runtime');

const deps = {
  getOpenCodeConnection: () => ({ mode: 'managed', status: 'connected', serverUrl: 'http://127.0.0.1:4096' }),
  resolveUserPath: (value) => value,
  listDirectoryEntries: mock(),
  normalizeFsPath: (value) => value,
  execGit: mock(),
  listGitIgnored: mock(async () => new Set()),
  searchDirectory: mock(),
  resolveFileReadPath: mock(),
  parseDroppedFileReference: mock(),
  readUriAsAttachment: mock(),
};

describe('bridge fs exec git read cache', () => {
  beforeEach(() => {
    execCalls.length = 0;
    clearGitReadCacheForTests();
  });

  it('dedupes in-flight cacheable git reads and reuses fresh results', async () => {
    const command = 'git rev-parse --absolute-git-dir --git-common-dir';
    const cwd = '/repo';

    const [first, second] = await Promise.all([
      handleFsBridgeMessage({ id: '1', type: 'api:fs:exec', payload: { commands: [command], cwd } }, deps),
      handleFsBridgeMessage({ id: '2', type: 'api:fs:exec', payload: { commands: [command], cwd } }, deps),
    ]);

    expect(first?.success).toBe(true);
    expect(second?.success).toBe(true);
    expect(execCalls).toHaveLength(1);

    const spacedCommand = 'git   rev-parse   --absolute-git-dir   --git-common-dir';
    const cached = await handleFsBridgeMessage({ id: '3', type: 'api:fs:exec', payload: { commands: [spacedCommand], cwd } }, deps);

    expect(execCalls).toHaveLength(1);
    expect(cached?.data?.results?.[0]).toMatchObject({
      command: spacedCommand,
      success: true,
      stdout: '/repo/.git\n/repo/.git',
    });
  });

  it('does not cache arbitrary exec commands', async () => {
    const command = 'git status --porcelain';
    const cwd = '/repo';

    await handleFsBridgeMessage({ id: '1', type: 'api:fs:exec', payload: { commands: [command], cwd } }, deps);
    await handleFsBridgeMessage({ id: '2', type: 'api:fs:exec', payload: { commands: [command], cwd } }, deps);

    expect(execCalls).toHaveLength(2);
  });
});

describe('revert restore preflight', () => {
  it('checks the managed workspace and refuses configured loopback endpoints', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-revert-'));
    try {
      await fs.mkdir(path.join(directory, '.git'));
      await fs.mkdir(path.join(directory, 'exports'));
      await fs.writeFile(path.join(directory, 'exports', 'report.csv'), 'keep');
      const request = { id: 'check', type: 'api:fs:reverted-folders:check-restore', payload: { directory, files: ['exports'] } };

      expect(await handleFsBridgeMessage(request, deps)).toMatchObject({ success: true, data: { collision: 'exports' } });
      const forwarded = { ...deps.getOpenCodeConnection(), mode: 'external' };
      expect(await handleFsBridgeMessage(request, { ...deps, getOpenCodeConnection: () => forwarded }))
        .toMatchObject({ success: false, error: 'Cannot verify that OpenCode shares this filesystem' });
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe('folder list with gitignored files hidden', () => {
  it('leaves out ignored files whose names git reads as a pattern or quotes, also with pathspec settings inherited and without an SSH agent lookup', async () => {
    const { execGit } = await import('./bridge-git-process-runtime');
    const { listGitIgnored, normalizeFsPath } = await import('./bridge-fs-helpers-runtime');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-fs-list-'));
    try {
      await execGit(['init', '-q'], root);
      await fs.writeFile(path.join(root, '.gitignore'), 'page*.ts\n*.log\n');
      for (const name of ['page1.ts', 'page[1].ts', 'é.log', 'visible.txt']) await fs.writeFile(path.join(root, name), '');
      await execGit(['add', '-f', '.gitignore', 'page1.ts'], root);
      const listDirectoryEntries = async (directory) => (await fs.readdir(directory, { withFileTypes: true }))
        .map((entry) => ({ name: entry.name, path: path.join(directory, entry.name), isDirectory: entry.isDirectory() }));
      const list = async (directory) => (await handleFsBridgeMessage({ id: 'list', type: 'api:fs:list', payload: { path: directory, respectGitignore: true } }, { ...deps, listGitIgnored, listDirectoryEntries, normalizeFsPath }))
        .data.entries.map((entry) => entry.name).sort();
      expect(await list(root)).toEqual(['.git', '.gitignore', 'page1.ts', 'visible.txt']);
      await fs.mkdir(path.join(root, 'out/hidden'), { recursive: true });
      await fs.writeFile(path.join(root, 'out/.gitignore'), 'hidden/\n');
      await fs.writeFile(path.join(root, 'out/hidden/file1.env'), '');
      await execGit(['add', '-f', 'out'], root);
      await execGit(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Init'], root);
      await execGit(['sparse-checkout', 'set', '--no-cone', '/*', '!/out/'], root);
      await fs.mkdir(path.join(root, 'out/hidden'), { recursive: true });
      for (const name of ['file1.env', 'file[1].env']) await fs.writeFile(path.join(root, 'out/hidden', name), '');
      expect(await list(path.join(root, 'out/hidden'))).toEqual(['file1.env']);
      const saved = { PATH: process.env.PATH, HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK };
      const tools = await fs.mkdtemp(path.join(os.tmpdir(), 'vscode-fs-list-tools-'));
      const askedAgent = path.join(tools, 'gpgconf-ran');
      try {
        await fs.writeFile(path.join(tools, 'gpgconf'), `#!/bin/sh\n: > "${askedAgent}"\n`, { mode: 0o755 });
        Object.assign(process.env, { PATH: `${tools}${path.delimiter}${process.env.PATH}`, HOME: tools, GIT_LITERAL_PATHSPECS: '1', Git_Icase_Pathspecs: '1' });
        delete process.env.SSH_AUTH_SOCK;
        expect(await list(root)).toEqual(['.git', '.gitignore', 'out', 'page1.ts', 'visible.txt']);
        expect(await list(path.join(root, 'out/hidden'))).toEqual(['file1.env']);
        expect(await fs.stat(askedAgent).then(() => true, () => false)).toBe(false);
      } finally {
        for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
        delete process.env.GIT_LITERAL_PATHSPECS;
        delete process.env.Git_Icase_Pathspecs;
        await fs.rm(tools, { recursive: true, force: true });
      }
      if (process.platform === 'win32') return;
      await fs.mkdir(path.join(root, 'a\\b'));
      for (const name of ['nested.log', 'visible.txt']) await fs.writeFile(path.join(root, 'a\\b', name), '');
      expect(await list(path.join(root, 'a\\b'))).toEqual(['visible.txt']);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('workspace file search gitignore and cancellation', () => {
  afterEach(() => {
    workspaceMatches = undefined;
  });

  it('respects ignored Unicode, bracket, sparse-checkout and backslash names and honors abort', async () => {
    const { searchDirectory } = await import('./bridge-fs-helpers-runtime');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-vscode-file-search-'));
    try {
      const git = (...args) => realChildProcess.execFileSync('git', args, { cwd: root });
      git('init', '-q');
      await fs.writeFile(path.join(root, '.gitignore'), '.ігнор.ts\n*ignored.ts\n space.ts\\ \n*].ts\n');
      for (const name of ['.ігнор.ts', '.visible.ts', 'page1.ts', 'page[1].ts', ...(process.platform === 'win32' ? [] : ['.line\nignored.ts', ' space.ts '])]) {
        await fs.writeFile(path.join(root, name), '');
      }
      git('add', 'page1.ts');
      expect((await searchDirectory(root, 'ts', 60, true, true)).map((file) => file.name).sort()).toEqual(['.visible.ts', 'page1.ts']);

      await fs.mkdir(path.join(root, 'out/hidden'), { recursive: true });
      await fs.writeFile(path.join(root, 'out/.gitignore'), 'hidden/\n');
      await fs.writeFile(path.join(root, 'out/hidden/file1.env'), '');
      git('add', '-f', 'out');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Init');
      git('sparse-checkout', 'set', '--no-cone', '/*', '!/out/');
      await fs.mkdir(path.join(root, 'out/hidden'), { recursive: true });
      for (const name of ['file1.env', 'file[1].env']) await fs.writeFile(path.join(root, 'out/hidden', name), '');
      expect((await searchDirectory(path.join(root, 'out/hidden'), '', 60, true, true)).map((file) => file.name)).toEqual(['file1.env']);

      const abort = new AbortController();
      let release;
      const finds = [];
      workspaceMatches = (token) => {
        finds.push(token);
        return new Promise((resolve) => { release = resolve; });
      };
      const pending = searchDirectory(root, 'page', 60, false, true, abort.signal);
      abort.abort();
      expect(finds.map((token) => token.isCancellationRequested)).toEqual([true]);
      release(['page1.ts', 'page[1].ts'].map((name) => uri(path.join(root, name))));
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
