import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { I18nProvider } from '@/lib/i18n';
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
