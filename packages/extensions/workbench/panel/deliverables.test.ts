import { describe, expect, test } from 'bun:test';

import type { GuestProject, HostClient } from '@openchamber/sdk';

import { collectDeliverables } from './deliverables.ts';

const project = (id: string, directory: string): GuestProject => ({ id, name: id, directory });

const hostFor = (
    files: Record<string, Array<{ name: string; kind: 'file' | 'directory' }>>,
    mtimes: Record<string, number>,
    contents: Record<string, string> = {},
) => ({
    listDir: async (path: string) => {
        const entries = files[path];
        if (!entries) throw new Error('missing');
        return { entries };
    },
    stat: async (path: string) => {
        const mtime = mtimes[path];
        if (mtime === undefined) throw new Error('missing');
        return { kind: 'file' as const, size: 1, mtime };
    },
    readFile: async (path: string) => {
        const content = contents[path];
        if (content === undefined) throw new Error('missing');
        return { content };
    },
}) satisfies Pick<HostClient, 'listDir' | 'stat' | 'readFile'>;

describe('collectDeliverables', () => {
    test('keeps at most one final deliverable per project, preferring 交付/导出 over root files', async () => {
        const docWork = '/Users/me/Documents/SuperWagie/文档/方案 2026-10-21';
        const videoWork = '/Users/me/Documents/SuperWagie/视频/宣传片 2026-10-22';
        const host = hostFor({
            [docWork]: [
                { name: '导出', kind: 'directory' },
                { name: '交付', kind: 'directory' },
                { name: 'index.html', kind: 'file' },
            ],
            [`${docWork}/导出`]: [
                { name: '方案.docx', kind: 'file' },
                { name: '方案.pdf', kind: 'file' },
                { name: '需求.md', kind: 'file' },
                { name: '图片', kind: 'directory' },
            ],
            [`${docWork}/交付`]: [{ name: '方案.docx', kind: 'file' }],
            [videoWork]: [{ name: '交付', kind: 'directory' }],
            [`${videoWork}/交付`]: [{ name: '成品.mp4', kind: 'file' }],
        }, {
            [`${docWork}/导出/方案.docx`]: 10,
            [`${docWork}/交付/方案.docx`]: 20,
            [`${docWork}/导出/方案.pdf`]: 30,
            [`${docWork}/index.html`]: 40,
            [`${videoWork}/交付/成品.mp4`]: 50,
        });
        const result = await collectDeliverables(host, [project('doc', docWork), project('vid', videoWork)]);
        expect(result.map((item) => [item.projectId, item.name, item.folder, item.mtime])).toEqual([
            ['vid', '成品.mp4', '交付', 50],
            ['doc', '方案.pdf', '导出', 30],
        ]);
        expect(result[1]?.category).toBe('文档');
    });

    test('excludes intermediate samples, review drafts, and supervideo archive bundles', async () => {
        const work = '/Users/me/Documents/SuperWagie/视频/新视频 2026-12-23';
        const promo = `${work}/犇马宣传片`;
        const host = hostFor({
            [work]: [
                { name: '交付', kind: 'directory' },
                { name: '工程', kind: 'directory' },
                { name: '资料', kind: 'directory' },
                { name: '犇马宣传片', kind: 'directory' },
            ],
            [`${work}/交付`]: [
                { name: 'supervideo-1f3acf49-29bf-4a1f-a574-c15b80034eef', kind: 'directory' },
                { name: 'assets', kind: 'directory' },
                { name: 'renders', kind: 'directory' },
                { name: '指尖说话-参赛视频.mp4', kind: 'file' },
            ],
            [promo]: [
                { name: '交付', kind: 'directory' },
                { name: '工程', kind: 'directory' },
            ],
            [`${promo}/交付`]: [
                { name: 'supervideo-benma-v4', kind: 'directory' },
                { name: '犇马宣传片-代表样片.mp4', kind: 'file' },
                { name: '犇马宣传片-V2-声音对比样片.mp4', kind: 'file' },
                { name: '犇马视频能力宣传片-V4-审阅版.mp4', kind: 'file' },
                { name: '犇马视频能力宣传片-正式版.mp4', kind: 'file' },
            ],
        }, {
            [`${work}/交付/指尖说话-参赛视频.mp4`]: 100,
            [`${promo}/交付/犇马宣传片-代表样片.mp4`]: 200,
            [`${promo}/交付/犇马宣传片-V2-声音对比样片.mp4`]: 300,
            [`${promo}/交付/犇马视频能力宣传片-V4-审阅版.mp4`]: 500,
            [`${promo}/交付/犇马视频能力宣传片-正式版.mp4`]: 400,
        }, {
            [`${work}/工程/project.json`]: JSON.stringify({
                schemaVersion: 1,
                scenes: [{ id: 's1' }],
                approvals: [{ stage: 'final', decision: 'approved' }],
            }),
            [`${promo}/工程/project.json`]: JSON.stringify({
                schemaVersion: 1,
                scenes: [{ id: 's1' }],
                approvals: [{ stage: 'final', decision: 'approved' }],
            }),
        });
        const result = await collectDeliverables(host, [project('v', work)]);
        expect(result.map((item) => [item.name, item.folder, item.category])).toEqual([
            ['犇马视频能力宣传片-正式版.mp4', '犇马宣传片/交付', '视频'],
        ]);
    });

    test('skips unfinished works whose creation state has not reached final delivery', async () => {
        const unfinishedVideo = '/Users/me/Documents/SuperWagie/视频/新视频 2026-12-20';
        const unfinishedPpt = '/Users/me/Documents/SuperWagie/PPT/新 PPT 2026-12-20';
        const finishedPpt = '/Users/me/Documents/SuperWagie/PPT/季度汇报 2026-12-21';
        const host = hostFor({
            [unfinishedVideo]: [
                { name: '工程', kind: 'directory' },
                { name: '交付', kind: 'directory' },
            ],
            [`${unfinishedVideo}/交付`]: [{ name: '荷塘月色.mp4', kind: 'file' }],
            [unfinishedPpt]: [
                { name: 'superppt.json', kind: 'file' },
                { name: '交付', kind: 'directory' },
            ],
            [`${unfinishedPpt}/交付`]: [{ name: '草稿之外.pptx', kind: 'file' }],
            [finishedPpt]: [
                { name: 'superppt.json', kind: 'file' },
                { name: '交付', kind: 'directory' },
            ],
            [`${finishedPpt}/交付`]: [
                { name: '旧版.pptx', kind: 'file' },
                { name: '季度汇报.pptx', kind: 'file' },
            ],
        }, {
            [`${unfinishedVideo}/交付/荷塘月色.mp4`]: 900,
            [`${unfinishedPpt}/交付/草稿之外.pptx`]: 800,
            [`${finishedPpt}/交付/旧版.pptx`]: 700,
            [`${finishedPpt}/交付/季度汇报.pptx`]: 600,
        }, {
            [`${unfinishedVideo}/工程/project.json`]: JSON.stringify({
                schemaVersion: 1,
                scenes: [{ id: 's1' }],
                approvals: [{ stage: 'script', decision: 'approved' }],
            }),
            [`${unfinishedPpt}/superppt.json`]: JSON.stringify({
                schemaVersion: 'superppt-task-vnext',
                stage: 'sample-review',
                delivery: null,
            }),
            [`${finishedPpt}/superppt.json`]: JSON.stringify({
                schemaVersion: 'superppt-task-vnext',
                stage: 'delivered',
                delivery: { relativePath: '交付/季度汇报.pptx' },
            }),
        });
        const result = await collectDeliverables(host, [
            project('uv', unfinishedVideo),
            project('up', unfinishedPpt),
            project('fp', finishedPpt),
        ]);
        expect(result.map((item) => [item.projectId, item.name, item.folder])).toEqual([
            ['fp', '季度汇报.pptx', '交付'],
        ]);
    });

    test('finds a deliverable inside a task folder', async () => {
        const work = '/Users/me/Documents/SuperWagie/PPT/新 PPT 2026-10-21';
        const task = `${work}/task-20261021-polite-fart`;
        const host = hostFor({
            [work]: [{ name: 'task-20261021-polite-fart', kind: 'directory' }],
            [task]: [{ name: '交付', kind: 'directory' }],
            [`${task}/交付`]: [{ name: '怎么礼貌地放屁.pptx', kind: 'file' }],
        }, {
            [`${task}/交付/怎么礼貌地放屁.pptx`]: 50,
        });
        const result = await collectDeliverables(host, [project('ppt', work)]);
        expect(result.map((item) => [item.name, item.folder, item.category])).toEqual([
            ['怎么礼貌地放屁.pptx', 'task-20261021-polite-fart/交付', 'PPT'],
        ]);
    });

    test('ignores projects outside the creation root', async () => {
        const host = hostFor({}, {});
        expect(await collectDeliverables(host, [project('app', '/Users/me/code/app')])).toEqual([]);
        expect(await collectDeliverables(host, [project('cfg', '/Users/me/Documents/SuperWagie/113config')])).toEqual([]);
    });
});
