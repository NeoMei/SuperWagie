import { expect, test } from 'bun:test';
import { findMatchesInFileDiff } from '@/lib/diff/diffFind';
import { resolveFindDiff } from '../diffFind/useDiffFind';
import { createTextDiffDataFromPatch, findDataToFileDiff } from './diffData';

test('Find includes complete fetched context once per side and returns to patch scope without it', () => {
    const file = 'fixture.txt';
    const header = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`;
    const changed = '-old\n+new\n one\n two\n three\n';
    const compact = createTextDiffDataFromPatch(file, `${header}@@ -1,4 +1,4 @@\n${changed}`, 'patch');
    const complete = createTextDiffDataFromPatch(file, `${header}@@ -1,6 +1,6 @@\n${changed} four\n hidden target\n`, 'full');
    const matches = (data: typeof complete, layout: 'side-by-side' | 'inline') => {
        const diff = findDataToFileDiff(file, data);
        if (!diff) throw new Error('Expected searchable text diff');
        return findMatchesInFileDiff(diff, file, 'hidden target', { layout }).map(({ side, lineNumber }) => [side, lineNumber]);
    };

    expect(complete.fileDiff?.hunks[0]?.additionCount).toBe(4);
    expect(matches(compact, 'side-by-side')).toEqual([]);
    expect(matches(complete, 'side-by-side')).toEqual([['deletions', 6], ['additions', 6]]);
    expect(matches(complete, 'inline')).toEqual([['additions', 6]]);
    expect(matches(compact, 'side-by-side')).toEqual([]);
});

test('Find keeps full context with ignored whitespace and uses the actual offsets on each side', () => {
    const file = 'fixture.txt';
    const patch = [
        `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
        '@@ -1,8 +1,9 @@', '-old', '+new', '+extra', ' one',
        '- token', '+   token', ' two', ' three', ' four', ' five', ' remote target', '',
    ].join('\n');
    const data = createTextDiffDataFromPatch(file, patch, 'full');
    const diff = resolveFindDiff(findDataToFileDiff(file, data), true, true);
    if (!diff) throw new Error('Expected searchable text diff');
    const matches = (query: string, layout: 'side-by-side' | 'inline') =>
        findMatchesInFileDiff(diff, file, query, { layout }).map(({ side, lineNumber, spanStart }) => [side, lineNumber, spanStart]);
    expect(matches('remote target', 'side-by-side')).toEqual([['deletions', 8, 0], ['additions', 9, 0]]);
    expect(matches('remote target', 'inline')).toEqual([['additions', 9, 0]]);
    expect(matches('token', 'side-by-side')).toEqual([['deletions', 3, 1], ['additions', 4, 3]]);
    expect(matches('token', 'inline')).toEqual([['additions', 4, 3]]);
});
