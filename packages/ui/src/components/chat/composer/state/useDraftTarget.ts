/**
 * Choosing where a new session will run.
 *
 * The new-session draft targets a project and a directory within it — the
 * project root or one of its worktrees. Both are discovered lazily: whether a
 * project is even a git repository is unknown until asked, and its branch list
 * is served stale-while-revalidate so a cached list appears instantly and
 * refreshes behind it.
 *
 * The awkward part this hook contains is that the draft can point at a
 * directory that does not exist yet — a worktree being created. Such a
 * directory must survive not appearing in the list, or the selector would snap
 * back to the project root mid-creation and the session would be started in
 * the wrong place.
 */

import React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useMachineBranch } from '@/hooks/useMachineBranch';
import { useWorktreeBootstrapPending } from '@/hooks/useWorktreeBootstrapPending';
import { formatDirectoryName } from '@/lib/utils';
import { useGitBranches, useGitStore, useIsGitRepo } from '@/stores/useGitStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { buildSessionTargetOptions } from '@/sync/session-worktree-contract';
import {
    listProjectWorktrees,
    partitionWorktreesByRegisteredProject,
    preserveClientTrackedWorktreeStatus,
    replaceRepositoryWorktrees,
    worktreeMapsEqual,
} from '@/lib/worktrees/worktreeManager';
import { normalizePath } from '../attachments/filePaths';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import type { ProjectEntry } from '@/lib/api/types';
import { createProjectIdFromPath } from '@/lib/projectId';
import { resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import type { WorktreeMetadata } from '@/types/worktree';
import { useI18n } from '@/lib/i18n';
import { getGitStatus } from '@/lib/gitApi';
import { isSpaceCreationRequest, spaceOfCreationRequest } from '@/lib/spaces/space-creation-requests';
import { useSpacesStore } from '@/lib/spaces/spaces-store';
import { machinePathOf, nodeIdOfLocation } from '@/lib/locations/location';
import { noteMachineWorktrees, useNodesStore, type NodeMark } from '@/lib/locations/nodes-store';
import { draftMachineOptions, keptMachineProject, listedDraftProjectId, LOCAL_MACHINE_ID, machineDraftProjects, machineTargetOptions, projectsForMachine, sendFirstMachineOf, unavailableMachineOf, type MachineTargetOption } from './machineTargetOptions';
import { useMachineWorktreeOptions } from './useMachineWorktreeOptions';
import { openMachineWorkDialog } from '@/components/machine-work/machineWorkDialogState';
import { isVSCodeRuntime } from '@/lib/desktop';

const NO_MACHINES: ReadonlyMap<string, NodeMark> = new Map();

/** How long a cached branch list is served before it is refreshed. */
const BRANCHES_SWR_TTL_MS = 30_000;
/** Minimum gap between user-triggered Git refreshes of the draft target. */
const DRAFT_TARGET_REFRESH_THROTTLE_MS = 2_000;

export interface DraftTargetProject {
    id: string;
    path: string;
    label?: string;
    icon?: string | null;
    color?: string | null;
    iconImage?: { mime: string; updatedAt: number; source: 'custom' | 'auto' } | null;
    iconBackground?: string | null;
    kind?: 'chat' | 'project';
    unregistered?: boolean;
}

/**
 * A pinned directory (`preserveDirectoryOverride`) stops the app from moving
 * the draft while the directory is unconfirmed; it never overrides the user's
 * own pick. The pin only clears by itself once the directory shows up as a
 * known branch, which a project without git never does.
 */
function releaseDraftDirectoryPin() {
    const store = useSessionUIStore.getState();
    if (store.newSessionDraft?.preserveDirectoryOverride) {
        store.setDraftPreserveDirectoryOverride(false);
    }
}

/** A project's display name, falling back to its directory name. */
export function getProjectDisplayLabel(project: { label?: string; path: string }): string {
    return project.label?.trim() || formatDirectoryName(project.path);
}

export type DraftOverrideResolution =
    | { kind: 'none' }
    | { kind: 'registered'; project: ProjectEntry; directory: string }
    | { kind: 'unregistered'; directory: string };

export function resolveDraftOverrideResolution(
    draft: {
        target?: 'chat' | 'project';
        selectedProjectId?: string | null;
        bootstrapPendingDirectory?: string | null;
        directoryOverride?: string | null;
    } | null | undefined,
    registeredProjects: ProjectEntry[],
    availableWorktreesByProject: Map<string, WorktreeMetadata[]>,
): DraftOverrideResolution {
    if (!draft || draft.target === 'chat') {
        return { kind: 'none' };
    }
    if (draft.selectedProjectId && registeredProjects.some((project) => project.id === draft.selectedProjectId)) {
        return { kind: 'none' };
    }
    const overrideDirectory = normalizePath(draft.bootstrapPendingDirectory ?? null)
        ?? normalizePath(draft.directoryOverride ?? null);
    if (!overrideDirectory) {
        return { kind: 'none' };
    }
    const resolvedProject = resolveProjectForSessionDirectory(registeredProjects, availableWorktreesByProject, overrideDirectory);
    if (resolvedProject) {
        return { kind: 'registered', project: resolvedProject, directory: overrideDirectory };
    }
    return { kind: 'unregistered', directory: overrideDirectory };
}

export function useDraftTarget(enabled: boolean) {
    const registeredProjects = useProjectsStore((state) => state.projects);
    const configuredProjects: readonly DraftTargetProject[] = registeredProjects;
    const { t } = useI18n();
    const spacesJourney = useSpacesStore((state) => state.journey);
    const chatProject = React.useMemo<DraftTargetProject>(() => ({
        id: CHAT_DRAFT_PROJECT_ID,
        path: '',
        label: t('layout.mainTab.chat'),
        kind: 'chat',
    }), [t]);
    const activeProjectId = useProjectsStore((state) => state.activeProjectId);
    const setActiveProjectIdOnly = useProjectsStore((state) => state.setActiveProjectIdOnly);
    const newSessionDraft = useSessionUIStore((s) => s.newSessionDraft);
    const setNewSessionDraftTarget = useSessionUIStore((s) => s.setNewSessionDraftTarget);
    const availableWorktreesByProject = useSessionUIStore((s) => s.availableWorktreesByProject);
    const fetchGitStatus = useGitStore((state) => state.fetchStatus);
    const { git: runtimeGit } = useRuntimeAPIs();

    const draftOverrideResolution = React.useMemo(
        () => resolveDraftOverrideResolution(newSessionDraft, registeredProjects, availableWorktreesByProject),
        [availableWorktreesByProject, newSessionDraft, registeredProjects],
    );

    const unregisteredDraftProject = React.useMemo<DraftTargetProject | null>(() => {
        if (draftOverrideResolution.kind !== 'unregistered') {
            return null;
        }
        const overrideDirectory = draftOverrideResolution.directory;
        return {
            id: createProjectIdFromPath(overrideDirectory),
            path: overrideDirectory,
            label: formatDirectoryName(overrideDirectory),
            unregistered: true,
        };
    }, [draftOverrideResolution]);

    const projects = React.useMemo(
        () => unregisteredDraftProject ? [chatProject, unregisteredDraftProject, ...configuredProjects] : [chatProject, ...configuredProjects],
        [chatProject, configuredProjects, unregisteredDraftProject],
    );
    const machineNodes = useNodesStore((state) => (isVSCodeRuntime() ? NO_MACHINES : state.nodes));
    const machinesLoaded = useNodesStore((state) => !isVSCodeRuntime() && state.loaded);
    const machineProjects = React.useMemo(() => machineDraftProjects(machineNodes, registeredProjects), [machineNodes, registeredProjects]);

    const selectedDraftProject = React.useMemo(() => {
        if (newSessionDraft?.target === 'chat') return chatProject;
        const explicit = newSessionDraft?.selectedProjectId
            ? projects.find((project) => project.id === newSessionDraft.selectedProjectId)
                ?? machineProjects.get(newSessionDraft.selectedProjectId)
                ?? keptMachineProject(newSessionDraft.selectedProjectId, newSessionDraft.directoryOverride ?? null)
            : null;
        if (explicit) {
            return explicit;
        }
        if (draftOverrideResolution.kind === 'registered') {
            const matched = projects.find((project) => project.id === draftOverrideResolution.project.id) ?? null;
            if (matched) {
                return matched;
            }
        }
        if (unregisteredDraftProject) {
            return unregisteredDraftProject;
        }

        const active = activeProjectId
            ? projects.find((project) => project.id === activeProjectId) ?? null
            : null;
        if (active) {
            return active;
        }

        return configuredProjects[0] ?? chatProject;
    }, [activeProjectId, chatProject, configuredProjects, draftOverrideResolution, machineProjects, newSessionDraft?.directoryOverride, newSessionDraft?.selectedProjectId, newSessionDraft?.target, projects, unregisteredDraftProject]);

    const selectedDraftProjectPath = React.useMemo(
        () => selectedDraftProject?.kind === 'chat' ? null : normalizePath(selectedDraftProject?.path ?? null),
        [selectedDraftProject?.kind, selectedDraftProject?.path],
    );
    const draftProjectLabel = selectedDraftProject && selectedDraftProject.kind !== 'chat'
        ? getProjectDisplayLabel(selectedDraftProject)
        : null;

    const selectedDraftProjectBranches = useGitBranches(selectedDraftProjectPath);
    const selectedDraftProjectBranchesFetchedAt = useGitStore(
        (s) => (selectedDraftProjectPath ? s.directories.get(selectedDraftProjectPath)?.lastBranchesFetch ?? 0 : 0),
    );
    const selectedDraftProjectIsGitRepo = useIsGitRepo(selectedDraftProjectPath);
    const hasDraftBranchList = Boolean(selectedDraftProjectBranches?.all);
    const fetchBranches = useGitStore((state) => state.fetchBranches);
    const [isDiscoveringDraftBranches, setIsDiscoveringDraftBranches] = React.useState(false);
    const [dirtyDraftDirectory, setDirtyDraftDirectory] = React.useState<string | null>(null);
    const lastDraftTargetRefreshRef = React.useRef(0);
    const [machineWorktreesRead, setMachineWorktreesRead] = React.useState(0);

    const refreshDraftWorktrees = React.useCallback(async (project: DraftTargetProject) => {
        if (project.kind === 'chat') {
            return;
        }

        try {
            const worktrees = await listProjectWorktrees({ id: project.id, path: project.path }, { force: true });
            // A worktree creation that started while this list was read owns the
            // published list now: this list may not hold the new worktree yet.
            const draft = useSessionUIStore.getState().newSessionDraft;
            if (draft.pendingWorktreeRequestId || draft.bootstrapPendingDirectory) {
                return;
            }
            const published = useSessionUIStore.getState().availableWorktreesByProject;
            const replaced = replaceRepositoryWorktrees(published, project.path, worktrees);
            const partitioned = partitionWorktreesByRegisteredProject(useProjectsStore.getState().projects, replaced);
            const next = preserveClientTrackedWorktreeStatus(partitioned, published);
            if (worktreeMapsEqual(next, published)) {
                return;
            }
            useSessionUIStore.setState({
                availableWorktrees: [...next.values()].flat(),
                availableWorktreesByProject: next,
            });
        } catch {
            // Keep the last known list; the next focus or picker open retries.
        }
    }, []);

    // The branch list carries a staleness window but no timer, so a branch
    // changed outside OpenChamber stayed visible until the project changed.
    // Refresh when the window comes back into view and when the picker opens;
    // a hidden composer does no work.
    const refreshDraftTarget = React.useCallback(() => {
        if (
            !enabled
            || !selectedDraftProject
            || selectedDraftProject.kind === 'chat'
            || !selectedDraftProjectPath
            || !runtimeGit
            || selectedDraftProjectIsGitRepo !== true
            || newSessionDraft?.pendingWorktreeRequestId
            || newSessionDraft?.bootstrapPendingDirectory
        ) {
            return;
        }

        const now = Date.now();
        if (now - lastDraftTargetRefreshRef.current < DRAFT_TARGET_REFRESH_THROTTLE_MS) {
            return;
        }
        lastDraftTargetRefreshRef.current = now;

        void fetchBranches(selectedDraftProjectPath, runtimeGit);
        void refreshDraftWorktrees(selectedDraftProject);
        setMachineWorktreesRead((read) => read + 1);
    }, [
        enabled,
        fetchBranches,
        newSessionDraft?.bootstrapPendingDirectory,
        newSessionDraft?.pendingWorktreeRequestId,
        refreshDraftWorktrees,
        runtimeGit,
        selectedDraftProject,
        selectedDraftProjectIsGitRepo,
        selectedDraftProjectPath,
    ]);

    // A new project starts with a fresh budget: its first focus must not ride
    // out a throttle opened for the project just left.
    React.useEffect(() => {
        lastDraftTargetRefreshRef.current = 0;
    }, [selectedDraftProjectPath]);

    React.useEffect(() => {
        if (!enabled) {
            return;
        }

        const refreshWhenVisible = () => {
            if (document.visibilityState === 'hidden') {
                return;
            }
            refreshDraftTarget();
        };
        window.addEventListener('focus', refreshWhenVisible);
        document.addEventListener('visibilitychange', refreshWhenVisible);
        return () => {
            window.removeEventListener('focus', refreshWhenVisible);
            document.removeEventListener('visibilitychange', refreshWhenVisible);
        };
    }, [enabled, refreshDraftTarget]);

    React.useEffect(() => {
        if (!enabled || !selectedDraftProjectPath || !runtimeGit || selectedDraftProjectIsGitRepo !== null) {
            return;
        }

        void fetchGitStatus(selectedDraftProjectPath, runtimeGit, { silent: true });
    }, [fetchGitStatus, runtimeGit, selectedDraftProjectIsGitRepo, selectedDraftProjectPath, enabled]);

    React.useEffect(() => {
        if (!enabled || !selectedDraftProjectPath || !selectedDraftProject || !runtimeGit || selectedDraftProjectIsGitRepo !== true) {
            setIsDiscoveringDraftBranches(false);
            return;
        }

        // Stale-while-revalidate: branches seeded from the persisted cache show
        // instantly. Refresh based on staleness (not mere presence) so a cached
        // list can't go stale, while only showing the discovering spinner when
        // there is nothing to display yet.
        const isStale =
            !selectedDraftProjectBranchesFetchedAt ||
            Date.now() - selectedDraftProjectBranchesFetchedAt > BRANCHES_SWR_TTL_MS;

        if (hasDraftBranchList && !isStale) {
            setIsDiscoveringDraftBranches(false);
            return;
        }

        let cancelled = false;
        setIsDiscoveringDraftBranches(!hasDraftBranchList);

        void fetchBranches(selectedDraftProjectPath, runtimeGit)
            .finally(() => {
                if (!cancelled) {
                    setIsDiscoveringDraftBranches(false);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [fetchBranches, runtimeGit, selectedDraftProject, selectedDraftProjectBranchesFetchedAt, hasDraftBranchList, selectedDraftProjectIsGitRepo, selectedDraftProjectPath, enabled]);

    const selectedDraftProjectCurrentBranch = selectedDraftProjectBranches?.current?.trim() ?? '';

    const projectRootBranchOption = React.useMemo(() => {
        if (!selectedDraftProject) {
            return null;
        }
        const value = normalizePath(selectedDraftProject.path);
        if (!value) {
            return null;
        }
        if (!selectedDraftProjectCurrentBranch) {
            return null;
        }
        return {
            value,
            label: selectedDraftProjectCurrentBranch,
        };
    }, [selectedDraftProject, selectedDraftProjectCurrentBranch]);

    const worktreeBranchOptions = React.useMemo(() => {
        if (!selectedDraftProject) {
            return [];
        }

        const worktrees = (() => {
            if (!selectedDraftProjectPath) {
                return [];
            }
            return availableWorktreesByProject.get(selectedDraftProjectPath)
                ?? availableWorktreesByProject.get(selectedDraftProject.path)
                ?? [];
        })();

        return buildSessionTargetOptions({
            projectRoot: normalizePath(selectedDraftProject.path) ?? '',
            rootBranch: selectedDraftProjectCurrentBranch,
            worktrees,
            pendingBootstrapDirectory: newSessionDraft?.bootstrapPendingDirectory ?? null,
        }).filter((option) => option.kind === 'worktree');
    }, [availableWorktreesByProject, newSessionDraft?.bootstrapPendingDirectory, selectedDraftProject, selectedDraftProjectCurrentBranch, selectedDraftProjectPath]);

    const selectedDraftDirectory = React.useMemo(
        () => normalizePath(newSessionDraft?.bootstrapPendingDirectory ?? null)
            ?? normalizePath(newSessionDraft?.directoryOverride ?? null)
            ?? selectedDraftProjectPath,
        [newSessionDraft?.bootstrapPendingDirectory, newSessionDraft?.directoryOverride, selectedDraftProjectPath],
    );

    const selectedMachineId = nodeIdOfLocation(selectedDraftDirectory);

    const machineOptions = React.useMemo(
        () => draftMachineOptions(machineNodes, selectedMachineId, t('chat.chatInput.machines.thisComputer'), t('sessions.sidebar.grouping.machineUnnamed')),
        [machineNodes, selectedMachineId, t],
    );

    const visibleProjects = React.useMemo(
        () => selectedMachineId === null
            ? projects
            : projectsForMachine(machineNodes, selectedMachineId, configuredProjects, chatProject),
        [chatProject, configuredProjects, machineNodes, projects, selectedMachineId],
    );

    const machineRootOptions = React.useMemo(() => {
        const base = machineTargetOptions(machineNodes, selectedDraftProjectPath, selectedDraftDirectory, t('sessions.sidebar.grouping.machineUnnamed'));
        if (selectedMachineId && selectedDraftProjectPath && nodeIdOfLocation(selectedDraftProjectPath) === selectedMachineId && !base.some((option) => option.value === selectedDraftProjectPath)) {
            const node = machineNodes.get(selectedMachineId);
            const label = node?.name || t('sessions.sidebar.grouping.machineUnnamed');
            const entry: MachineTargetOption = { value: selectedDraftProjectPath, label };
            if (node?.reach !== 'online') entry.unavailable = true;
            return [...base, entry];
        }
        return base;
    }, [machineNodes, selectedDraftDirectory, selectedDraftProjectPath, selectedMachineId, t]);

    const selectedMachineRoot = selectedMachineId === null
        ? null
        : (machineRootOptions.find((option) => option.value === selectedDraftDirectory)
            ?? machineRootOptions.find((option) => nodeIdOfLocation(option.value) === selectedMachineId))?.value ?? null;
    const selectedMachineRootBranch = useMachineBranch(enabled ? selectedMachineRoot : null);
    const machineBranchOptions = React.useMemo(
        () => machineRootOptions.map((option) => (option.value === selectedMachineRoot
            ? { ...option, label: selectedMachineRootBranch ?? formatDirectoryName(machinePathOf(option.value)) }
            : option)),
        [machineRootOptions, selectedMachineRoot, selectedMachineRootBranch],
    );

    const machineWorktreeOptions = useMachineWorktreeOptions(
        enabled && selectedDraftProject?.kind !== 'chat',
        selectedDraftProject?.id ?? null,
        machineBranchOptions,
        `${machineWorktreesRead}\n${selectedDraftDirectory ?? ''}`,
    );

    const unavailableDraftMachine = unavailableMachineOf(machineNodes, machinesLoaded, selectedDraftDirectory, t('sessions.sidebar.grouping.machineUnnamed'));

    // The draft's own pending flags clear once the directory exists, which is
    // before setup commands and the initial git reset finish; the bootstrap
    // state covers that remaining window (and creations the draft never knew
    // about, such as the New Worktree dialog), so the probe never reads the
    // transient bootstrap files as the branch being dirty.
    const selectedDraftDirectoryBootstrapPending = useWorktreeBootstrapPending(selectedDraftDirectory);
    const draftDirectoryNeedsFreshStatusRef = React.useRef<string | null>(null);

    React.useEffect(() => {
        if (
            !enabled
            || !selectedDraftDirectory
            || selectedDraftProject?.kind === 'chat'
            || newSessionDraft?.pendingWorktreeRequestId
            || newSessionDraft?.bootstrapPendingDirectory
            || selectedDraftDirectoryBootstrapPending
        ) {
            if (selectedDraftDirectoryBootstrapPending && selectedDraftDirectory) {
                draftDirectoryNeedsFreshStatusRef.current = selectedDraftDirectory;
            }
            setDirtyDraftDirectory(null);
            return;
        }

        let cancelled = false;
        setDirtyDraftDirectory(null);
        const needsFreshStatus = draftDirectoryNeedsFreshStatusRef.current === selectedDraftDirectory;
        const statusRequest = needsFreshStatus
            ? getGitStatus(selectedDraftDirectory, { mode: 'light', fresh: true })
            : getGitStatus(selectedDraftDirectory, { mode: 'light' });
        statusRequest
            .then((status) => {
                if (!cancelled && needsFreshStatus && draftDirectoryNeedsFreshStatusRef.current === selectedDraftDirectory) {
                    draftDirectoryNeedsFreshStatusRef.current = null;
                }
                if (!cancelled && (status.files?.length ?? 0) > 0) {
                    setDirtyDraftDirectory(selectedDraftDirectory);
                }
            })
            .catch(() => {
                if (!cancelled) setDirtyDraftDirectory(null);
            });

        return () => {
            cancelled = true;
        };
    }, [enabled, newSessionDraft?.bootstrapPendingDirectory, newSessionDraft?.pendingWorktreeRequestId, selectedDraftDirectory, selectedDraftDirectoryBootstrapPending, selectedDraftProject?.kind]);

    const shouldKeepMissingSelectedDraftDirectory = React.useMemo(() => {
        const pendingDirectory = normalizePath(newSessionDraft?.bootstrapPendingDirectory ?? null);
        return Boolean(
            newSessionDraft?.preserveDirectoryOverride
            ||
            newSessionDraft?.pendingWorktreeRequestId
            // Git lists a created worktree only once its background attach
            // finishes, so a refresh inside that window omits it.
            || selectedDraftDirectoryBootstrapPending
            || (pendingDirectory && pendingDirectory === selectedDraftDirectory)
            || nodeIdOfLocation(selectedDraftDirectory) !== null
        );
    }, [newSessionDraft?.bootstrapPendingDirectory, newSessionDraft?.pendingWorktreeRequestId, newSessionDraft?.preserveDirectoryOverride, selectedDraftDirectory, selectedDraftDirectoryBootstrapPending]);

    const draftBranchItems = React.useMemo(() => {
        const baseItems: Array<{ value: string; label: string }> = [];
        if (projectRootBranchOption) {
            baseItems.push(projectRootBranchOption);
        }
        baseItems.push(...worktreeBranchOptions, ...machineBranchOptions, ...machineWorktreeOptions);

        if (!selectedDraftDirectory) {
            return baseItems;
        }
        if (baseItems.some((option) => option.value === selectedDraftDirectory)) {
            return baseItems;
        }
        if (!shouldKeepMissingSelectedDraftDirectory) {
            return baseItems;
        }
        return [
            ...baseItems,
            { value: selectedDraftDirectory, label: unavailableDraftMachine ?? formatDirectoryName(selectedDraftDirectory) },
        ];
    }, [machineBranchOptions, machineWorktreeOptions, projectRootBranchOption, selectedDraftDirectory, shouldKeepMissingSelectedDraftDirectory, unavailableDraftMachine, worktreeBranchOptions]);

    const selectedDraftBranchLabel = React.useMemo(() => {
        if (newSessionDraft?.pendingWorktreeRequestId) {
            if (!isSpaceCreationRequest(newSessionDraft.pendingWorktreeRequestId)) return t('session.newWorktree.actions.creating');
            const space = spaceOfCreationRequest(newSessionDraft.pendingWorktreeRequestId);
            const entry = space ? spacesJourney?.get(space) : undefined;
            return entry && entry.state === 'running' ? entry.name : t('spaces.draft.preparing');
        }
        const selectedValue = selectedDraftDirectory ?? draftBranchItems[0]?.value ?? null;
        if (!selectedValue) {
            return null;
        }
        return draftBranchItems.find((item) => item.value === selectedValue)?.label ?? formatDirectoryName(selectedValue);
    }, [draftBranchItems, newSessionDraft?.pendingWorktreeRequestId, selectedDraftDirectory, spacesJourney, t]);


    const selectedDraftBranchIsKnown = React.useMemo(() => {
        if (!selectedDraftDirectory) {
            return true;
        }
        if (projectRootBranchOption?.value === selectedDraftDirectory) {
            return true;
        }
        return [...worktreeBranchOptions, ...machineBranchOptions, ...machineWorktreeOptions].some((option) => option.value === selectedDraftDirectory);
    }, [machineBranchOptions, machineWorktreeOptions, projectRootBranchOption?.value, selectedDraftDirectory, worktreeBranchOptions]);

    React.useEffect(() => {
        if (!newSessionDraft?.open || !newSessionDraft?.preserveDirectoryOverride) {
            return;
        }
        if (!selectedDraftDirectory || !selectedDraftBranchIsKnown) {
            return;
        }
        useSessionUIStore.getState().setDraftPreserveDirectoryOverride(false);
    }, [newSessionDraft?.open, newSessionDraft?.preserveDirectoryOverride, selectedDraftBranchIsKnown, selectedDraftDirectory]);

    const shouldShowDraftBranchSelector = React.useMemo(() => {
        if (selectedMachineId !== null) {
            return Boolean(selectedDraftProject && selectedDraftProject.kind !== 'chat');
        }
        if (selectedDraftProjectIsGitRepo !== true) {
            return false;
        }
        if (isDiscoveringDraftBranches) {
            return false;
        }
        if (projectRootBranchOption) {
            return true;
        }
        return worktreeBranchOptions.length > 0;
    }, [isDiscoveringDraftBranches, projectRootBranchOption, selectedDraftProject, selectedDraftProjectIsGitRepo, selectedMachineId, worktreeBranchOptions.length]);

    const handleDraftMachineChange = React.useCallback((machineId: string) => {
        const draft = useSessionUIStore.getState().newSessionDraft;
        if (draft?.pendingWorktreeRequestId || draft?.bootstrapPendingDirectory) {
            return;
        }
        const listedProjectId = listedDraftProjectId(selectedDraftProject, visibleProjects);
        if (machineId === LOCAL_MACHINE_ID) {
            if (selectedMachineId === null) return;
            releaseDraftDirectoryPin();
            const localMatch = configuredProjects.find((entry) => entry.id === listedProjectId);
            const activeMatch = activeProjectId
                ? configuredProjects.find((entry) => entry.id === activeProjectId)
                : undefined;
            const target = localMatch ?? activeMatch ?? configuredProjects[0] ?? chatProject;
            if (target.kind === 'chat') {
                setNewSessionDraftTarget({ projectId: CHAT_DRAFT_PROJECT_ID, directoryOverride: null }, { force: true });
                return;
            }
            if (activeProjectId !== target.id) setActiveProjectIdOnly(target.id);
            setNewSessionDraftTarget({ projectId: target.id, directoryOverride: target.path }, { force: true });
            return;
        }
        if (selectedMachineId === machineId) return;
        const remoteProjects = projectsForMachine(machineNodes, machineId, configuredProjects, chatProject);
        const target = remoteProjects.find((entry) => entry.id === listedProjectId) ?? remoteProjects[0] ?? null;
        if (target) {
            releaseDraftDirectoryPin();
            setNewSessionDraftTarget({ projectId: target.id, directoryOverride: target.path }, { force: true });
            return;
        }
        if (selectedDraftProject && selectedDraftProject.kind !== 'chat' && draft) {
            openMachineWorkDialog({
                kind: 'use-project',
                directory: selectedDraftProject.path,
                label: draftProjectLabel ?? selectedDraftProject.path,
                machineId,
                next: { kind: 'draft', projectId: selectedDraftProject.id, draftId: draft.draftId },
            });
        }
    }, [activeProjectId, chatProject, configuredProjects, draftProjectLabel, machineNodes, selectedDraftProject, selectedMachineId, setActiveProjectIdOnly, setNewSessionDraftTarget, visibleProjects]);

    const handleDraftProjectChange = React.useCallback((projectId: string) => {
        const draft = useSessionUIStore.getState().newSessionDraft;
        if (draft?.pendingWorktreeRequestId || draft?.bootstrapPendingDirectory) {
            return;
        }
        const project = visibleProjects.find((entry) => entry.id === projectId)
            ?? projects.find((entry) => entry.id === projectId);
        if (!project) {
            return;
        }
        // Re-picking the shown project would move a pinned space or worktree
        // draft to the project root, so it changes nothing.
        if (draft?.preserveDirectoryOverride && projectId === selectedDraftProject?.id) {
            return;
        }
        if (project.unregistered) {
            return;
        }
        releaseDraftDirectoryPin();
        if (project.kind === 'chat') {
            setNewSessionDraftTarget({ projectId: CHAT_DRAFT_PROJECT_ID, directoryOverride: null }, { force: true });
            return;
        }
        if (selectedMachineId === null && activeProjectId !== projectId) {
            setActiveProjectIdOnly(projectId);
        }
        setNewSessionDraftTarget({
            projectId,
            directoryOverride: project.path,
        }, { force: true });
    }, [activeProjectId, projects, selectedDraftProject?.id, selectedMachineId, setActiveProjectIdOnly, setNewSessionDraftTarget, visibleProjects]);

    const handleDraftDirectoryChange = React.useCallback((directory: string) => {
        const draft = useSessionUIStore.getState().newSessionDraft;
        if (draft?.pendingWorktreeRequestId || draft?.bootstrapPendingDirectory) {
            return;
        }
        const sendFirst = sendFirstMachineOf(directory);
        if (sendFirst !== null) {
            if (selectedDraftProject && draft) {
                openMachineWorkDialog({
                    kind: 'use-project',
                    directory: selectedDraftProject.path,
                    label: draftProjectLabel ?? selectedDraftProject.path,
                    machineId: sendFirst,
                    next: { kind: 'draft', projectId: selectedDraftProject.id, draftId: draft.draftId },
                });
            }
            return;
        }
        if (!selectedDraftProject) {
            return;
        }
        // Without its pin an unlisted directory leaves the list and the draft
        // snaps to the project root, so re-picking it changes nothing.
        if (draft?.preserveDirectoryOverride && normalizePath(directory) === selectedDraftDirectory) {
            return;
        }
        if (selectedDraftProject.unregistered) {
            if (normalizePath(directory) === selectedDraftDirectory) return;
            releaseDraftDirectoryPin();
            setNewSessionDraftTarget({
                directoryOverride: directory,
            }, { force: true });
            return;
        }
        releaseDraftDirectoryPin();
        const machineWorktree = machineWorktreeOptions.find((option) => option.value === normalizePath(directory));
        if (machineWorktree) noteMachineWorktrees(machineWorktree.root, [machineWorktree.value], 'chosen');
        setNewSessionDraftTarget({
            projectId: selectedDraftProject.id,
            directoryOverride: directory,
        }, { force: true });
    }, [draftProjectLabel, machineWorktreeOptions, selectedDraftDirectory, selectedDraftProject, setNewSessionDraftTarget]);
    return {
        projects: visibleProjects,
        selectedMachineId,
        machineOptions,
        handleDraftMachineChange,
        selectedDraftProject,
        selectedDraftProjectPath,
        draftProjectLabel,
        selectedDraftDirectory,
        selectedDraftBranchLabel,
        selectedDraftBranchIsKnown,
        selectedDraftDirectoryHasUncommittedChanges: dirtyDraftDirectory === selectedDraftDirectory,
        projectRootBranchOption,
        worktreeBranchOptions,
        machineBranchOptions,
        machineWorktreeOptions,
        unavailableDraftMachine,
        draftBranchItems,
        shouldShowDraftBranchSelector,
        handleDraftProjectChange,
        handleDraftDirectoryChange,
        refreshDraftTarget,
    };
}

export function useReconcileDraftTarget(options: {
    showDraftTargetSelectors: boolean;
    selectedDraftProject: DraftTargetProject | null | undefined;
    selectedDraftDirectory: string | null;
    draftBranchItems: ReadonlyArray<{ value: string; label: string }>;
}) {
    const { showDraftTargetSelectors, selectedDraftProject, selectedDraftDirectory, draftBranchItems } = options;
    const newSessionDraft = useSessionUIStore((s) => s.newSessionDraft);
    const setNewSessionDraftTarget = useSessionUIStore((s) => s.setNewSessionDraftTarget);

    React.useEffect(() => {
        if (!showDraftTargetSelectors || !selectedDraftProject || selectedDraftProject.kind === 'chat' || selectedDraftProject.unregistered || !selectedDraftDirectory) {
            return;
        }
        if (nodeIdOfLocation(selectedDraftDirectory) !== null) {
            return;
        }
        if (newSessionDraft?.pendingWorktreeRequestId || newSessionDraft?.bootstrapPendingDirectory || newSessionDraft?.preserveDirectoryOverride) {
            return;
        }
        const valid = draftBranchItems.some((option) => option.value === selectedDraftDirectory);
        if (valid) {
            return;
        }
        setNewSessionDraftTarget({
            projectId: selectedDraftProject.id,
            directoryOverride: selectedDraftProject.path,
        });
    }, [draftBranchItems, newSessionDraft?.bootstrapPendingDirectory, newSessionDraft?.pendingWorktreeRequestId, newSessionDraft?.preserveDirectoryOverride, selectedDraftDirectory, selectedDraftProject, setNewSessionDraftTarget, showDraftTargetSelectors]);
}
