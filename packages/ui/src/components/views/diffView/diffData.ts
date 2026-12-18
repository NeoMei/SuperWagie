import { parseDiffFromFile, type FileDiffMetadata } from '@pierre/diffs';
import type { GitSubmoduleState } from '@/lib/api/types';
import { fileDiffFromPatch, isBinaryPatch } from '@/lib/diff/patchFileDiff';

export type DiffContextMode = 'patch' | 'full';

export type DiffData = {
    original: string;
    modified: string;
    isBinary?: boolean;
    patch?: string;
    fileDiff?: FileDiffMetadata;
    contextMode?: DiffContextMode;
    /** Set for a live working or staged diff of a submodule; its patch alone can be empty. */
    submodule?: GitSubmoduleState | null;
};

export const createTextDiffDataFromPatch = (filePath: string, patch: string, contextMode: DiffContextMode): DiffData => {
    if (isBinaryPatch(patch)) {
        return { original: '', modified: '', isBinary: true, patch, contextMode };
    }

    return {
        original: '',
        modified: '',
        patch,
        fileDiff: fileDiffFromPatch(filePath, patch, { complete: contextMode === 'full' }),
        contextMode,
    };
};

/**
 * Searchable metadata for a file from either a patch-backed diff (its
 * `fileDiff` is already parsed) or a turn payload's full contents (parsed here).
 * Binary and submodule entries have no lines to search and resolve to null.
 */
export const diffDataToFileDiff = (
    filePath: string,
    data: { original: string; modified: string; isBinary?: boolean; submodule?: GitSubmoduleState | null; fileDiff?: FileDiffMetadata },
): FileDiffMetadata | null => {
    // A submodule entry renders as a summary, not as lines, whatever it parsed to.
    if (data.isBinary || data.submodule) return null;
    if (data.fileDiff) return data.fileDiff;
    if (!data.original && !data.modified) return null;
    return parseDiffFromFile({ name: filePath, contents: data.original }, { name: filePath, contents: data.modified });
};

export const findDataToFileDiff = (filePath: string, data: DiffData): FileDiffMetadata | null => {
    if (data.isBinary || data.submodule) return null;
    if (data.contextMode === 'full' && data.patch) return fileDiffFromPatch(filePath, data.patch, { complete: false });
    return diffDataToFileDiff(filePath, data);
};
