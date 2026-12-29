import { afterEach, describe, expect, test } from 'bun:test';
import { registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import type { RuntimeAPIs } from '@/lib/api/types';
import { hasFinalWorkArtifactFile } from './openWorkArtifact';
import {
  ensureWorkArtifactAvailability,
  resetWorkArtifactAvailabilityForTests,
  setWorkArtifactAvailable,
} from './workArtifactAvailability';

type Entry = { name: string; path: string; isDirectory: boolean };

const mockFiles = (tree: Record<string, Entry[]>) => {
  const calls: string[] = [];
  const listDirectory = async (directory: string) => {
    calls.push(directory);
    return { entries: tree[directory] ?? [] };
  };
  // SAFETY: only `files.listDirectory` is exercised by availability checks.
  registerRuntimeAPIs({ files: { listDirectory } } as unknown as RuntimeAPIs);
  return { calls };
};

afterEach(() => {
  resetWorkArtifactAvailabilityForTests();
  registerRuntimeAPIs(null);
});

describe('hasFinalWorkArtifactFile', () => {
  const root = '/Users/ada/Documents/SuperWagie/视频/测试项目 2026-12-28';

  test('returns false for empty folders, drafts, previews, and skipped internal folders', async () => {
    mockFiles({
      [root]: [
        { name: '需求.md', path: `${root}/需求.md`, isDirectory: false },
        { name: '草稿.docx', path: `${root}/草稿.docx`, isDirectory: false },
        { name: 'draft.pptx', path: `${root}/draft.pptx`, isDirectory: false },
        { name: '审阅版.pdf', path: `${root}/审阅版.pdf`, isDirectory: false },
        { name: '预览', path: `${root}/预览`, isDirectory: true },
        { name: '交付', path: `${root}/交付`, isDirectory: true },
        { name: 'generation', path: `${root}/generation`, isDirectory: true },
      ],
      [`${root}/预览`]: [
        { name: 'index.html', path: `${root}/预览/index.html`, isDirectory: false },
      ],
      [`${root}/交付`]: [
        { name: '样片.mp4', path: `${root}/交付/样片.mp4`, isDirectory: false },
        { name: 'supervideo-tmp', path: `${root}/交付/supervideo-tmp`, isDirectory: true },
      ],
      [`${root}/交付/supervideo-tmp`]: [
        { name: 'final.mp4', path: `${root}/交付/supervideo-tmp/final.mp4`, isDirectory: false },
      ],
      [`${root}/generation`]: [
        { name: 'output.mp4', path: `${root}/generation/output.mp4`, isDirectory: false },
      ],
    });
    expect(await hasFinalWorkArtifactFile(root)).toBe(false);
  });

  test('returns true when a final deliverable exists in root or under 交付/ / 导出/', async () => {
    mockFiles({
      [root]: [{ name: '交付', path: `${root}/交付`, isDirectory: true }],
      [`${root}/交付`]: [{ name: '成片.mp4', path: `${root}/交付/成片.mp4`, isDirectory: false }],
    });
    expect(await hasFinalWorkArtifactFile(root)).toBe(true);

    mockFiles({
      [root]: [{ name: '季度汇报.pptx', path: `${root}/季度汇报.pptx`, isDirectory: false }],
    });
    expect(await hasFinalWorkArtifactFile(root)).toBe(true);
  });
});

describe('ensureWorkArtifactAvailability', () => {
  const root = '/Users/ada/Documents/SuperWagie/文档/方案 2026-12-28';

  test('caches per refreshToken and re-checks when a turn settles', async () => {
    const tree: Record<string, Entry[]> = {
      [root]: [{ name: '需求.md', path: `${root}/需求.md`, isDirectory: false }],
    };
    const { calls } = mockFiles(tree);

    expect(await ensureWorkArtifactAvailability(root, 100)).toBe(false);
    expect(await ensureWorkArtifactAvailability(root, 100)).toBe(false);
    expect(calls).toHaveLength(1);

    tree[root].push({ name: '交付', path: `${root}/交付`, isDirectory: true });
    tree[`${root}/交付`] = [{ name: '方案.docx', path: `${root}/交付/方案.docx`, isDirectory: false }];

    expect(await ensureWorkArtifactAvailability(root, 200)).toBe(true);
    expect(calls).toHaveLength(3);

    setWorkArtifactAvailable(root, false);
    expect(await ensureWorkArtifactAvailability(root, 200)).toBe(false);
  });
});
