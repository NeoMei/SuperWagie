import type { SessionSidebarRow } from '../sessionSidebarRowModel';

export const SECTION_SORT_GROUP = 'sections';

export const sectionDragId = (sectionId: string): string => `section-drag:${sectionId}`;

export const sectionIdOfRow = (row: SessionSidebarRow): string | null => {
  if (row.kind !== 'activity-header') return null;
  const key = row.activityKey;
  if (key === 'timeline') return 'projects';
  return key.startsWith('section:') ? key.slice('section:'.length) : key;
};
