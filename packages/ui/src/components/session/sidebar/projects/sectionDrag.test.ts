import { describe, expect, test } from 'bun:test';
import { sectionDragId, sectionIdOfRow } from './sectionDrag';

describe('sectionDrag', () => {
  test('maps activity header rows to section ids and ignores other rows', () => {
    expect(sectionDragId('pinned')).toBe('section-drag:pinned');
    expect(sectionIdOfRow({ kind: 'activity-header', key: 'k', estimateSize: 32, activityKey: 'pinned', collapsed: false, forceExpanded: false })).toBe('pinned');
    expect(sectionIdOfRow({ kind: 'activity-header', key: 'k', estimateSize: 32, activityKey: 'timeline', collapsed: false, forceExpanded: false })).toBe('projects');
    expect(sectionIdOfRow({ kind: 'activity-header', key: 'k', estimateSize: 32, activityKey: 'section:mine', collapsed: false, forceExpanded: false })).toBe('mine');
    expect(sectionIdOfRow({ kind: 'empty', key: 'k', estimateSize: 32, emptyKind: 'section' })).toBeNull();
  });
});
