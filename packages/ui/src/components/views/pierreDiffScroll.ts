import {
  FileDiff as PierreFileDiff,
  VirtualizedFileDiff,
  Virtualizer,
  type FileDiffMetadata,
} from '@pierre/diffs';
import type { DiffFindSide } from '@/lib/diff/diffFind';

export const FIND_CURRENT_ATTR = 'data-oc-find-current';

export const getDiffShadowRoot = (container: HTMLElement | null): ShadowRoot | null => {
  const host = container?.querySelector('diffs-container');
  return host?.shadowRoot ?? null;
};

export const rowMatchesSide = (row: Element, side: DiffFindSide): boolean => {
  const lineType = row.getAttribute('data-line-type');
  if (lineType === 'deletion' || lineType === 'change-deletion') return side === 'deletions';
  if (lineType === 'addition' || lineType === 'change-addition') return side === 'additions';
  // A context row. Split view renders one in each column, numbered on that
  // column's side, so a row only answers for its own column; the unified
  // column numbers context rows on the additions side.
  const column = row.closest('[data-deletions], [data-additions]');
  if (!column) return side === 'additions';
  return column.hasAttribute('data-deletions') ? side === 'deletions' : side === 'additions';
};

/** A line inside a hunk is always rendered; gaps and trailing context may not be. */
const isWithinHunk = (fileDiff: FileDiffMetadata | undefined, lineNumber: number, side: DiffFindSide): boolean => {
  if (!fileDiff) return false;
  return fileDiff.hunks.some((hunk) => side === 'additions'
    ? lineNumber >= hunk.additionStart && lineNumber < hunk.additionStart + hunk.additionCount
    : lineNumber >= hunk.deletionStart && lineNumber < hunk.deletionStart + hunk.deletionCount);
};

export const scrollDiffInstanceToLine = <T,>({
  instance,
  fileDiff,
  container,
  instanceVirtualizer,
  sharedVirtualizer,
  target,
}: {
  instance: PierreFileDiff<T> | VirtualizedFileDiff<T> | null;
  fileDiff: FileDiffMetadata | undefined;
  container: HTMLElement | null;
  instanceVirtualizer: Virtualizer | null;
  sharedVirtualizer: Virtualizer | null;
  target: { lineNumber: number; side: DiffFindSide; align?: 'start' | 'center' };
}): boolean => {
  const { lineNumber, side, align = 'start' } = target;
  if (!instance || lineNumber < 1) return false;

  if (fileDiff?.isPartial) {
    if (!isWithinHunk(fileDiff, lineNumber, side)) return false;
  } else if (instance.isLineInCollapsedContext(lineNumber, side)) {
    instance.revealLine(lineNumber, side);
    return false;
  }

  const root = getDiffShadowRoot(container);
  for (const row of root?.querySelectorAll(`[data-line="${lineNumber}"]`) ?? []) {
    if (!(row instanceof HTMLElement) || !rowMatchesSide(row, side)) continue;
    // The active mark when it is painted: aligning the whole row would
    // also scroll a wide line sideways, under the line numbers.
    const matchTarget = row.querySelector(`mark[${FIND_CURRENT_ATTR}]`) ?? row;
    matchTarget.scrollIntoView({ block: align === 'center' ? 'center' : 'start', inline: 'nearest' });
    return true;
  }
  if (!(instance instanceof VirtualizedFileDiff)) return false;
  const position = instance.getLinePosition(lineNumber, side);
  const virtualizer = instanceVirtualizer ?? sharedVirtualizer ?? null;
  if (!position || !virtualizer) return false;
  const scrollRoot = virtualizer.getRoot();
  const viewportHeight = scrollRoot instanceof Document ? globalThis.innerHeight : (scrollRoot?.getBoundingClientRect().height ?? 0);
  const base = (instance.top ?? 0) + position.top;
  // Re-read the scroll height the virtualizer clamps against: it predates
  // a file that just expanded.
  virtualizer.markDOMDirty();
  virtualizer.scrollTo({ top: base - Math.max(0, (viewportHeight - position.height) / 2), behavior: 'auto' });
  return false;
};
