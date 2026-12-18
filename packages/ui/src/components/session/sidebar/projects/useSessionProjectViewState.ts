import React from 'react';
import { updateDesktopSettings } from '@/lib/persistence';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { z } from 'zod';
import { useGroupOrdering } from './useGroupOrdering';
import { SIDEBAR_ACTIVITY_KEYS } from '../sessionSidebarRowModel';

const PROJECT_COLLAPSE_STORAGE_KEY = 'oc.sessions.projectCollapse';
const GROUP_ORDER_STORAGE_KEY = 'oc.sessions.groupOrder';
const GROUP_COLLAPSE_STORAGE_KEY = 'oc.sessions.groupCollapse';
const ACTIVITY_COLLAPSE_STORAGE_KEY = 'oc.sessions.activityCollapse';
const CATEGORY_COLLAPSE_STORAGE_KEY = 'oc.sessions.categoryCollapse';
const XUANGENE_COLLAPSE_STORAGE_KEY = 'oc.sessions.xuangeneCollapse';

type Project = { id: string };

type SessionProjectViewStateArgs = {
  isVSCode: boolean;
  projects: readonly Project[];
};

const parseStringSet = (raw: string | null): Set<string> => {
  if (!raw) return new Set();
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(raw));
    return new Set(parsed.success ? parsed.data : []);
  } catch {
    return new Set();
  }
};

const parseGroupOrder = (raw: string | null): Map<string, string[]> => {
  if (!raw) return new Map();
  try {
    const parsed = z.record(z.string(), z.array(z.string())).safeParse(JSON.parse(raw));
    if (!parsed.success) return new Map();
    const next = new Map<string, string[]>();
    for (const [projectId, order] of Object.entries(parsed.data)) {
      next.set(projectId, order);
    }
    return next;
  } catch {
    return new Map();
  }
};

export const useSessionProjectViewState = ({
  isVSCode,
  projects,
}: SessionProjectViewStateArgs) => {
  const safeStorage = React.useMemo(() => getDeferredSafeStorage(), []);
  const [collapsedProjects, setCollapsedProjects] = React.useState<Set<string>>(() => (
    parseStringSet(safeStorage.getItem(PROJECT_COLLAPSE_STORAGE_KEY))
  ));
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => (
    parseStringSet(safeStorage.getItem(GROUP_COLLAPSE_STORAGE_KEY))
  ));
  const [collapsedActivities, setCollapsedActivities] = React.useState<Set<string>>(() => (
    parseStringSet(safeStorage.getItem(ACTIVITY_COLLAPSE_STORAGE_KEY))
  ));
  const [collapsedCategories, setCollapsedCategories] = React.useState<Set<string>>(() => (
    parseStringSet(safeStorage.getItem(CATEGORY_COLLAPSE_STORAGE_KEY))
  ));
  const [collapsedXuangene, setCollapsedXuangene] = React.useState<Set<string>>(() => (
    parseStringSet(safeStorage.getItem(XUANGENE_COLLAPSE_STORAGE_KEY))
  ));
  const [groupOrderByProject, setGroupOrderByProject] = React.useState<Map<string, string[]>>(() => (
    parseGroupOrder(safeStorage.getItem(GROUP_ORDER_STORAGE_KEY))
  ));
  const ignoreIntersectionUntil = React.useRef<number>(0);
  const groupCollapseDirty = React.useRef(false);
  const activityCollapseDirty = React.useRef(false);
  const categoryCollapseDirty = React.useRef(false);
  const xuangeneCollapseDirty = React.useRef(false);
  const groupOrderDirty = React.useRef(false);
  const persistCollapsedProjectsTimer = React.useRef<number | null>(null);
  const pendingCollapsedProjects = React.useRef<Set<string> | null>(null);

  const flushCollapsedProjectsPersist = React.useCallback(() => {
    if (isVSCode) return;
    const collapsed = pendingCollapsedProjects.current;
    pendingCollapsedProjects.current = null;
    persistCollapsedProjectsTimer.current = null;
    if (!collapsed) return;

    const { projects: storedProjects } = useProjectsStore.getState();
    const updatedProjects = storedProjects.map((project) => ({
      ...project,
      sidebarCollapsed: collapsed.has(project.id),
    }));
    void updateDesktopSettings({ projects: updatedProjects }).catch(() => {});
  }, [isVSCode]);

  const scheduleCollapsedProjectsPersist = React.useCallback((collapsed: Set<string>) => {
    if (!globalThis.window || isVSCode) return;
    pendingCollapsedProjects.current = collapsed;
    if (persistCollapsedProjectsTimer.current !== null) {
      window.clearTimeout(persistCollapsedProjectsTimer.current);
    }
    persistCollapsedProjectsTimer.current = window.setTimeout(() => {
      flushCollapsedProjectsPersist();
    }, 700);
  }, [flushCollapsedProjectsPersist, isVSCode]);

  React.useEffect(() => {
    return () => {
      if (globalThis.window && persistCollapsedProjectsTimer.current !== null) {
        window.clearTimeout(persistCollapsedProjectsTimer.current);
      }
      persistCollapsedProjectsTimer.current = null;
      pendingCollapsedProjects.current = null;
    };
  }, []);

  React.useEffect(() => {
    if (!groupOrderDirty.current) return;
    try {
      safeStorage.setItem(GROUP_ORDER_STORAGE_KEY, JSON.stringify(Object.fromEntries(groupOrderByProject.entries())));
    } catch {
      // ignored
    }
  }, [groupOrderByProject, safeStorage]);

  React.useEffect(() => {
    if (!groupCollapseDirty.current) return;
    try {
      safeStorage.setItem(GROUP_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsedGroups)));
    } catch {
      // ignored
    }
  }, [collapsedGroups, safeStorage]);

  React.useEffect(() => {
    if (!activityCollapseDirty.current) return;
    try {
      safeStorage.setItem(ACTIVITY_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsedActivities)));
    } catch {
      // ignored
    }
  }, [collapsedActivities, safeStorage]);

  React.useEffect(() => {
    if (!categoryCollapseDirty.current) return;
    try {
      safeStorage.setItem(CATEGORY_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsedCategories)));
    } catch {
      // ignored
    }
  }, [collapsedCategories, safeStorage]);

  React.useEffect(() => {
    if (!xuangeneCollapseDirty.current) return;
    try {
      safeStorage.setItem(XUANGENE_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(collapsedXuangene)));
    } catch {
      // ignored
    }
  }, [collapsedXuangene, safeStorage]);

  const updateCollapsedActivities = React.useCallback<React.Dispatch<React.SetStateAction<Set<string>>>>((update) => {
    activityCollapseDirty.current = true;
    setCollapsedActivities(update);
  }, []);
  const toggleCategory = React.useCallback((category: string) => {
    categoryCollapseDirty.current = true;
    setCollapsedCategories((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }, []);
  const updateCollapsedXuangene = React.useCallback<React.Dispatch<React.SetStateAction<Set<string>>>>((update) => {
    xuangeneCollapseDirty.current = true;
    setCollapsedXuangene(update);
  }, []);
  const toggleXuangene = React.useCallback((key: string) => {
    xuangeneCollapseDirty.current = true;
    setCollapsedXuangene((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const expandCategory = React.useCallback((category: string) => {
    categoryCollapseDirty.current = true;
    setCollapsedCategories((current) => {
      if (!current.has(category)) return current;
      const next = new Set(current);
      next.delete(category);
      return next;
    });
  }, []);

  const allActivityKeys = (): string[] => [
    ...SIDEBAR_ACTIVITY_KEYS,
    ...useSessionDisplayStore.getState().sections.flatMap((entry) => (entry.kind === 'custom' ? [`section:${entry.id}`] : [])),
  ];

  const collapseAll = React.useCallback(() => {
    ignoreIntersectionUntil.current = Date.now() + 150;
    groupCollapseDirty.current = true;
    activityCollapseDirty.current = true;
    setCollapsedGroups(new Set());
    setCollapsedActivities((current) => new Set([...current, ...allActivityKeys()]));
    setCollapsedProjects(() => {
      const allIds = new Set(projects.map((project) => project.id));
      try {
        safeStorage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(allIds)));
      } catch {
        // ignored
      }
      scheduleCollapsedProjectsPersist(allIds);
      return allIds;
    });
  }, [projects, safeStorage, scheduleCollapsedProjectsPersist]);

  const expandAll = React.useCallback(() => {
    ignoreIntersectionUntil.current = Date.now() + 150;
    groupCollapseDirty.current = true;
    activityCollapseDirty.current = true;
    setCollapsedGroups(new Set());
    setCollapsedActivities((current) => {
      const next = new Set(current);
      for (const key of allActivityKeys()) next.delete(key);
      return next;
    });
    setCollapsedProjects(() => {
      const empty = new Set<string>();
      try {
        safeStorage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, JSON.stringify([]));
      } catch {
        // ignored
      }
      scheduleCollapsedProjectsPersist(empty);
      return empty;
    });
  }, [safeStorage, scheduleCollapsedProjectsPersist]);

  const toggleProject = React.useCallback((projectId: string) => {
    ignoreIntersectionUntil.current = Date.now() + 150;
    setCollapsedProjects((previous) => {
      const next = new Set(previous);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      try {
        safeStorage.setItem(PROJECT_COLLAPSE_STORAGE_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // ignored
      }
      scheduleCollapsedProjectsPersist(next);
      return next;
    });
  }, [safeStorage, scheduleCollapsedProjectsPersist]);

  const toggleGroup = React.useCallback((key: string) => {
    groupCollapseDirty.current = true;
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const updateGroupOrderByProject = React.useCallback<React.Dispatch<React.SetStateAction<Map<string, string[]>>>>((update) => {
    groupOrderDirty.current = true;
    setGroupOrderByProject(update);
  }, []);

  const { getOrderedGroups } = useGroupOrdering(groupOrderByProject);
  const state = React.useMemo(() => ({
    collapsedProjects,
    collapsedGroups,
    collapsedActivities,
    collapsedCategories,
    collapsedXuangene,
    groupOrderByProject,
    toggleCategory,
  }), [collapsedActivities, collapsedCategories, collapsedGroups, collapsedProjects, collapsedXuangene, groupOrderByProject, toggleCategory]);
  const actions = React.useMemo(() => ({
    setCollapsedProjects,
    toggleProject,
    collapseAll,
    expandAll,
    scheduleCollapsedProjectsPersist,
    setCollapsedGroups,
    setCollapsedActivities: updateCollapsedActivities,
    toggleCategory,
    expandCategory,
    toggleGroup,
    toggleXuangene,
    setCollapsedXuangene: updateCollapsedXuangene,
    setGroupOrderByProject: updateGroupOrderByProject,
    getOrderedGroups,
  }), [collapseAll, expandAll, expandCategory, getOrderedGroups, scheduleCollapsedProjectsPersist, toggleCategory, toggleGroup, toggleProject, toggleXuangene, updateCollapsedActivities, updateCollapsedXuangene, updateGroupOrderByProject]);

  return { state, actions };
};
