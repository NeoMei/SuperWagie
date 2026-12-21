import { expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { toast } from '@/components/ui';
import { I18nProvider } from '@/lib/i18n';
import { useMultiRunStore } from '@/stores/useMultiRunStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useParallelComposer, type ParallelComposer } from './useParallelComposer';

test('parallel variants reset undo only when another variant takes the editor', () => {
    const dom = installHookTestDom();
    const root = createRoot(dom.container);
    let result: { parallel: ParallelComposer; message: string; historyRevision: number; setMessage: (text: string) => void } | undefined;

    function Probe() {
        const [message, setMessage] = React.useState('first prompt');
        const [historyRevision, setHistoryRevision] = React.useState(0);
        const resetEditorHistory = React.useCallback(() => setHistoryRevision((revision) => revision + 1), []);
        const parallel = useParallelComposer({
            enabled: true, draftOpen: true, draftProjectId: null, attachmentDraft: null,
            restoreDraft: () => {}, message, setMessage, resetEditorHistory,
        });
        result = { parallel, message, historyRevision, setMessage };
        return null;
    }

    const composer = () => {
        if (!result) throw new Error('Parallel composer is not mounted');
        return result;
    };
    try {
        act(() => root.render(<I18nProvider><Probe /></I18nProvider>));
        act(() => composer().parallel.enter());
        act(() => composer().parallel.addVariant());
        expect(composer().parallel.state?.active).toBe(1);
        expect(composer().message).toBe('first prompt');
        expect(composer().historyRevision).toBe(1);

        act(() => composer().setMessage('second prompt'));
        act(() => composer().parallel.switchVariant(0));
        expect(composer().message).toBe('first prompt');
        expect(composer().historyRevision).toBe(2);
        act(() => composer().parallel.switchVariant(0));
        expect(composer().historyRevision).toBe(2);

        act(() => composer().parallel.addVariant());
        act(() => composer().parallel.removeVariant(1));
        expect(composer().parallel.state?.active).toBe(1);
        expect(composer().message).toBe('first prompt');
        expect(composer().historyRevision).toBe(3);
        act(() => composer().parallel.removeVariant(1));
        expect(composer().message).toBe('first prompt');
        expect(composer().historyRevision).toBe(4);
    } finally {
        act(() => root.unmount());
        dom.restore();
    }
});

test('rejects parallel mode and launch on directory-only unregistered drafts without falling back to an unrelated active project', async () => {
    const dom = installHookTestDom();
    const root = createRoot(dom.container);
    let current: { parallel: ParallelComposer; setDirectoryOnly: (next: boolean) => void } | undefined;
    const prevProjectsState = useProjectsStore.getState();
    useProjectsStore.setState({
        projects: [{ id: 'proj-other', path: '/other', label: 'Other' }],
        activeProjectId: 'proj-other',
    });
    const createMultiRunSpy = spyOn(useMultiRunStore.getState(), 'createMultiRun');
    const toastErrorSpy = spyOn(toast, 'error').mockImplementation(() => 'toast-id');

    function Probe() {
        const [message, setMessage] = React.useState('compare models');
        const [isDirectoryOnlyDraft, setDirectoryOnly] = React.useState(false);
        const resetEditorHistory = React.useCallback(() => {}, []);
        const parallel = useParallelComposer({
            enabled: true,
            draftOpen: true,
            draftProjectId: null,
            isDirectoryOnlyDraft,
            attachmentDraft: null,
            restoreDraft: () => {},
            message,
            setMessage,
            resetEditorHistory,
        });
        current = { parallel, setDirectoryOnly };
        return null;
    }

    try {
        act(() => root.render(<I18nProvider><Probe /></I18nProvider>));
        act(() => {
            current?.parallel.enter();
            current?.parallel.addModel({ providerID: 'anthropic', modelID: 'claude-sonnet-4-5' });
        });
        expect(current?.parallel.isActive).toBe(true);

        // Switching to an unregistered directory-only draft exits parallel mode and refuses re-entry or launch against activeProjectId.
        act(() => current?.setDirectoryOnly(true));
        expect(current?.parallel.isActive).toBe(false);

        act(() => current?.parallel.enter());
        expect(current?.parallel.isActive).toBe(false);
        expect(toastErrorSpy).toHaveBeenCalled();

        await act(async () => {
            await current?.parallel.launch();
        });
        expect(createMultiRunSpy).not.toHaveBeenCalled();
    } finally {
        toastErrorSpy.mockRestore();
        createMultiRunSpy.mockRestore();
        useProjectsStore.setState({
            projects: prevProjectsState.projects,
            activeProjectId: prevProjectsState.activeProjectId,
        });
        act(() => root.unmount());
        dom.restore();
    }
});
