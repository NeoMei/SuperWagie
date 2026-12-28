import type { GuestProject, HostClient } from '@openchamber/sdk';

import { isCreationProject } from './sessions.ts';

export type Deliverable = {
    name: string;
    path: string;
    folder: string;
    projectId: string;
    projectName: string;
    category: string;
    mtime: number;
    source?: 'session' | 'filesystem';
};

type RankedDeliverable = {
    item: Deliverable;
    tier: number;
    inDeliveryFolder: boolean;
    formatRank: number;
};

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type JsonRow = { [key: string]: JsonValue };

const OUTPUT_EXTENSIONS = new Set(['docx', 'pdf', 'pptx', 'mp4', 'html', 'htm']);
const OUTPUT_FOLDERS = new Set(['导出', '交付']);
// A deliverable can live under the work root or a task folder such as
// task-01/交付. Do not walk into generation/planning or supervideo archives:
// those trees hold drafts, raw clips, screenshots and previews.
const SKIP_FOLDERS = new Set([
    'generation', 'planning', 'jobs', 'images', 'assets', 'output',
    'node_modules', '.git', '.superppt', 'dist', 'build', 'renders',
    'sources', 'runtime', 'audio', 'fonts', 'qa', '资料', '工程', '素材', '预览',
]);
const INTERMEDIATE_OUTPUT_NAME = /(?:样片|样稿|样页|审阅版|审阅稿|草稿|初稿|过程稿|试听|预览|(?<![a-z0-9])(?:sample|draft|preview|review|wip|temp|tmp)(?![a-z0-9]))/i;
const FORMAT_PRIORITY = ['mp4', 'pptx', 'docx', 'pdf', 'html', 'htm'];

const isSkippedFolder = (name: string): boolean =>
    SKIP_FOLDERS.has(name) || /^supervideo-/i.test(name);
const MAX_SCAN_DEPTH = 4;

const isJsonRow = (value: JsonValue | undefined): value is JsonRow =>
    value !== null
    && value !== undefined
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;

const isText = (value: JsonValue | undefined): value is string => String(value) === value;

const parseJsonRow = (raw: string): JsonRow | null => {
    try {
        // SAFETY: JSON.parse only produces JSON values; isJsonRow narrows to plain objects.
        const parsed = JSON.parse(raw) as JsonValue;
        return isJsonRow(parsed) ? parsed : null;
    } catch {
        return null;
    }
};

const extensionOf = (name: string): string => {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

const formatRankOf = (name: string): number => {
    const index = FORMAT_PRIORITY.indexOf(extensionOf(name));
    return index === -1 ? 0 : FORMAT_PRIORITY.length - index;
};

const isFinalOutputFile = (name: string): boolean => (
    !name.startsWith('~$')
    && !name.startsWith('.')
    && OUTPUT_EXTENSIONS.has(extensionOf(name))
    && !INTERMEDIATE_OUTPUT_NAME.test(name)
);

const categoryOf = (directory: string): string => {
    const match = directory.replace(/\\/g, '/').match(/\/Documents\/SuperWagie\/(文档|PPT|视频|网页)\//);
    return match?.[1] ?? '';
};

const relativeFolder = (root: string, directory: string): string => {
    const relative = directory.slice(root.length).replace(/^\/+/, '');
    return relative || '根目录';
};

const joinRelativePath = (directory: string, relativePath: string): string =>
    `${directory}/${relativePath.replace(/\\/g, '/').replace(/^\/+/, '')}`;

const inspectWorkUnitState = async (
    directory: string,
    entries: ReadonlyArray<{ name: string; kind: 'file' | 'directory' }>,
    readFile: HostClient['readFile'] | undefined,
): Promise<{ blocked: boolean; authoritativePaths: Set<string> }> => {
    const authoritativePaths = new Set<string>();
    if (!readFile) return { blocked: false, authoritativePaths };

    const readRow = async (path: string): Promise<JsonRow | null> =>
        readFile(path).then((file) => parseJsonRow(file.content)).catch(() => null);

    const hasFile = (name: string): boolean => entries.some((entry) => entry.kind === 'file' && entry.name === name);
    const hasDir = (name: string): boolean => entries.some((entry) => entry.kind === 'directory' && entry.name === name);

    if (hasFile('协作状态.json')) {
        const state = await readRow(`${directory}/协作状态.json`);
        if (state && state.schema_version === 2 && isJsonRow(state.objects)) {
            const verified = Object.values(state.objects)
                .filter(isJsonRow)
                .filter((obj) => obj.kind === 'delivery' && obj.status === 'verified');
            if (verified.length === 0) return { blocked: true, authoritativePaths };
            for (const obj of verified) {
                if (isText(obj.path) && obj.path) authoritativePaths.add(joinRelativePath(directory, obj.path));
            }
        }
    }

    if (hasFile('superppt.json')) {
        const state = await readRow(`${directory}/superppt.json`);
        if (state && state.schemaVersion === 'superppt-task-vnext') {
            if (state.stage !== 'delivered') return { blocked: true, authoritativePaths };
            const delivery = isJsonRow(state.delivery) ? state.delivery : null;
            if (delivery && isText(delivery.relativePath) && delivery.relativePath) {
                authoritativePaths.add(joinRelativePath(directory, delivery.relativePath));
            }
        }
    }

    if (hasFile('superweb.json')) {
        const state = await readRow(`${directory}/superweb.json`);
        if (state && state.version === 1) {
            if (state.stage !== 'delivered') return { blocked: true, authoritativePaths };
            authoritativePaths.add(`${directory}/交付/index.html`);
        }
    }

    const videoStatePath = hasFile('project.json')
        ? `${directory}/project.json`
        : hasDir('工程')
            ? `${directory}/工程/project.json`
            : null;
    if (videoStatePath) {
        const state = await readRow(videoStatePath);
        if (state && state.schemaVersion === 1 && Array.isArray(state.scenes)) {
            const approvals = Array.isArray(state.approvals) ? state.approvals.filter(isJsonRow) : [];
            const finalApproved = approvals.some(
                (approval) => approval.stage === 'final' && (approval.decision === 'approved' || approval.decision === 'waived'),
            );
            if (!finalApproved) return { blocked: true, authoritativePaths };
        }
    }

    return { blocked: false, authoritativePaths };
};

const outranks = (candidate: RankedDeliverable, existing: RankedDeliverable): boolean => {
    if (candidate.tier !== existing.tier) return candidate.tier > existing.tier;
    if (candidate.item.mtime !== existing.item.mtime) return candidate.item.mtime > existing.item.mtime;
    if (candidate.inDeliveryFolder !== existing.inDeliveryFolder) return candidate.inDeliveryFolder;
    return candidate.formatRank > existing.formatRank;
};

/**
 * Collects at most ONE final deliverable per creation project, newest project
 * first. Unfinished work units and intermediate samples, review drafts, and
 * reproduction archives stay out of the dashboard.
 */
export const collectDeliverables = async (
    host: Pick<HostClient, 'listDir' | 'stat'> & Partial<Pick<HostClient, 'readFile'>>,
    projects: readonly GuestProject[],
): Promise<Deliverable[]> => {
    const found = new Map<string, RankedDeliverable>();

    const addFile = async (
        project: GuestProject,
        path: string,
        folder: string,
        inOutputFolder: boolean,
        authoritativePaths: ReadonlySet<string>,
    ): Promise<void> => {
        const info = await host.stat(path).catch(() => null);
        if (!info || info.kind !== 'file') return;
        const name = path.slice(path.lastIndexOf('/') + 1);
        const candidate: RankedDeliverable = {
            item: {
                name,
                path,
                folder,
                projectId: project.id,
                projectName: project.name,
                category: categoryOf(project.directory),
                mtime: info.mtime,
            },
            tier: authoritativePaths.has(path) ? 2 : inOutputFolder ? 1 : 0,
            inDeliveryFolder: folder === '交付' || folder.endsWith('/交付'),
            formatRank: formatRankOf(name),
        };
        const existing = found.get(project.id);
        if (existing && !outranks(candidate, existing)) return;
        found.set(project.id, candidate);
    };

    const walk = async (
        project: GuestProject,
        directory: string,
        depth: number,
        inOutputFolder: boolean,
        inheritedAuthoritative: ReadonlySet<string>,
    ): Promise<void> => {
        const listing = await host.listDir(directory).catch(() => null);
        if (!listing) return;
        let authoritativePaths = inheritedAuthoritative;
        if (!inOutputFolder) {
            const unitState = await inspectWorkUnitState(directory, listing.entries, host.readFile);
            if (unitState.blocked) return;
            if (unitState.authoritativePaths.size > 0) {
                authoritativePaths = new Set([...inheritedAuthoritative, ...unitState.authoritativePaths]);
            }
        }
        for (const entry of listing.entries) {
            const path = `${directory}/${entry.name}`;
            if (entry.kind === 'file') {
                if ((inOutputFolder || depth === 0) && (authoritativePaths.has(path) || isFinalOutputFile(entry.name))) {
                    await addFile(project, path, relativeFolder(project.directory, directory), inOutputFolder, authoritativePaths);
                }
                continue;
            }
            if (entry.kind !== 'directory' || entry.name.startsWith('.') || depth >= MAX_SCAN_DEPTH || isSkippedFolder(entry.name)) continue;
            const output = inOutputFolder || OUTPUT_FOLDERS.has(entry.name);
            await walk(project, path, depth + 1, output, authoritativePaths);
        }
    };

    // ponytail: one folder listing at a time; parallelize if the creation root grows past dozens of works.
    for (const project of projects) {
        if (!isCreationProject(project)) continue;
        await walk(project, project.directory, 0, false, new Set());
    }
    return [...found.values()]
        .map((entry) => entry.item)
        .sort((left, right) => right.mtime - left.mtime)
        .slice(0, 8);
};
