import React from 'react';

import { useRecoveredQuestions, useScopedBlockingForms } from '@/sync/sync-context';
import { blockingRequestKey } from '@/sync/scoped-blocking-requests';
import { dispatchPageWaiting } from './lib/scroll/timelineScrollIntent';
import { FormCard } from './FormCard';

export const TranscriptForms: React.FC<{
    sessionId: string;
    directory?: string;
}> = ({ sessionId, directory }) => {
    const forms = useScopedBlockingForms(sessionId, directory);
    const recovered = useRecoveredQuestions(sessionId, directory);

    return (
        <>
            {forms.map((form) => (
                <WaitingForm key={blockingRequestKey(form.sessionID, form.id)} id={form.id}>
                    <FormCard form={form} inChat directory={directory} />
                </WaitingForm>
            ))}
            {recovered.map((question) => (
                <WaitingForm key={blockingRequestKey(question.form.sessionID, question.form.id)} id={question.form.id}>
                    <FormCard form={question.form} recovered={question} inChat directory={directory} />
                </WaitingForm>
            ))}
        </>
    );
};

const WaitingForm: React.FC<{ id: string; children: React.ReactNode }> = ({ id, children }) => {
    const ref = React.useRef<HTMLDivElement | null>(null);

    React.useEffect(() => {
        dispatchPageWaiting(ref.current);
    }, [id]);

    return <div ref={ref} data-waiting-page={id}>{children}</div>;
};
