import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import {
    ActivityRowSkipContext,
    LIVE_ACTIVITY_VISIBLE_ROWS,
    activityRowParts,
    planActivityTrim,
} from '../lib/turns/activityRows';
import type { ChatMessageEntry, TurnRecord } from '../lib/turns/types';
import { getShownPages } from '../lib/turns/liveActivity';
import { summarizeLiveActivity } from '../lib/turns/liveActivitySummary';
import { LiveActivityCollapse } from './LiveActivityCollapse';
import { ShownPartCard } from '../message/parts/ShownToolCard';
import { useActivityRowGlide, useLiveRowsFloor } from './useActivityRowGlide';
import { foldContentId, finalActivityContentId, useTurnFold } from './useTurnFold';
import { dispatchRowExpand } from '../lib/scroll/timelineScrollIntent';
import type { ShownPart } from '../lib/turns/liveActivity';
import { isActivityContinuationOnlyMessage } from '../lib/turns/activityGroups';
import { ActivityGroupsContext } from './activityGroupsContext';

const NO_MESSAGES: ChatMessageEntry[] = [];


interface TurnFoldProps {
    turn: TurnRecord;
    hasLaterAssistant: boolean;
    expanded: boolean;
    finalMessageId: string | undefined;
    keepText?: boolean;
    onToggle: () => void;
    renderMessage: (message: ChatMessageEntry) => React.ReactNode;
}

/**
 * The fold's header. Folded, it also draws what stays in view: a working
 * turn's latest steps, then the pages it showed and the steps after them.
 */
export function TurnFold({ turn, hasLaterAssistant, expanded, finalMessageId, keepText = false, onToggle, renderMessage }: TurnFoldProps) {
    const { t } = useI18n();
    const { finalMessage, activityMessages, settled, isExpanded, pages } = useTurnFold(turn, hasLaterAssistant, expanded, finalMessageId, keepText);
    // Folded, a working turn shows only its latest rows (the header counts
    // the earlier ones) and a settled one shows none.
    const showReasoningTraces = useUIStore((state) => state.showReasoningTraces);
    const groups = React.useContext(ActivityGroupsContext);
    const trim = React.useMemo(() => {
        if (expanded) return null;
        const shownBelow = keepText ? new Set(pages.map((part) => part.id)) : null;
        return planActivityTrim(
            activityMessages.map((message) => activityRowParts(message.parts, showReasoningTraces, groups)
                .filter((part) => !shownBelow?.has(part.id)).length),
            LIVE_ACTIVITY_VISIBLE_ROWS,
        );
    }, [activityMessages, expanded, groups, keepText, pages, showReasoningTraces]);
    const shownMessages = React.useMemo(
        () => (trim && trim.hiddenMessages > 0 ? activityMessages.slice(trim.hiddenMessages) : activityMessages),
        [activityMessages, trim],
    );
    const skippedMessageId = trim && trim.skipRows > 0 ? shownMessages[0]?.info.id : undefined;
    const skippedRows = trim?.skipRows ?? 0;
    const rowSkip = React.useMemo(
        () => (skippedMessageId ? { messageId: skippedMessageId, rows: skippedRows, excludeHoisted: keepText } : null),
        [skippedMessageId, skippedRows, keepText],
    );
    const hiddenRows = trim?.hiddenRows ?? 0;
    const rowsRef = React.useRef<HTMLDivElement>(null);
    const previewFloorRef = React.useRef<HTMLDivElement>(null);
    const previewRef = React.useRef<HTMLDivElement>(null);
    useActivityRowGlide(rowsRef, hiddenRows, !settled && !expanded);
    useLiveRowsFloor(previewFloorRef, previewRef, !settled && !expanded);
    // While the turn works, what the agent does after its last page (more
    // steps, the reply it is still writing) is drawn below the page, in the
    // order it happened.
    const lastPageMessageId = React.useMemo(() => {
        if (finalMessage) return undefined;
        // A note (or a form kept alongside it) cannot open up the steps below it.
        const boundaryPages = keepText ? getShownPages(turn.assistantMessages) : pages;
        return boundaryPages.at(-1)?.messageID;
    }, [finalMessage, keepText, pages, turn.assistantMessages]);
    const [messagesAbovePages, messagesBelowPages] = React.useMemo(() => {
        const pageIndex = lastPageMessageId ? activityMessages.findIndex((message) => message.info.id === lastPageMessageId) : -1;
        if (pageIndex < 0) return [shownMessages, NO_MESSAGES];
        // The fold shows the tail of the turn, so the page's message may
        // already be trimmed away; everything still shown then came after it.
        const split = Math.max(0, pageIndex + 1 - (activityMessages.length - shownMessages.length));
        return [shownMessages.slice(0, split), shownMessages.slice(split)];
    }, [activityMessages, lastPageMessageId, shownMessages]);
    // No diff parsing at token frequency. The report is only shown once the
    // turn settles; later authoritative tool metadata can refine it.
    const summary = React.useMemo(() => settled ? summarizeLiveActivity(turn.assistantMessages) : null,
        [settled, turn.assistantMessages]);
    const fileLabel = summary && summary.files > 0
        ? t(summary.files === 1 ? 'chat.liveActivity.changedFile' : 'chat.liveActivity.changedFiles', { count: summary.files })
        : null;
    const failedLabel = summary && summary.failed > 0
        ? t(summary.failed === 1 ? 'chat.liveActivity.failedItem' : 'chat.liveActivity.failedItems', { count: summary.failed })
        : null;
    const hasPrimaryLabel = Boolean(fileLabel || failedLabel);
    const details = summary ? [
        summary.explored ? t('chat.liveActivity.explored') : null,
        summary.commands > 0 ? t(summary.commands === 1 ? 'chat.liveActivity.ranCommand' : 'chat.liveActivity.ranCommands', { count: summary.commands }) : null,
        summary.researched ? t('chat.liveActivity.researched') : null,
        summary.subagents > 0 ? t(summary.subagents === 1 ? 'chat.liveActivity.usedSubagent' : 'chat.liveActivity.usedSubagents', { count: summary.subagents }) : null,
    ].filter(Boolean).join(' · ') : '';
    const label = (
        <>
            <Icon name="stack" className="size-3.5 shrink-0 text-[var(--tools-icon)]" />
            <span className="shrink-0 font-semibold text-[var(--tools-title)]">{t('chat.liveActivity.title')}</span>
            <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3 shrink-0" />
            {fileLabel ? (
                <span className="flex min-w-0 items-center gap-1 typography-meta @min-[560px]:shrink-0">
                    <span className="truncate">{fileLabel}</span>
                    {summary?.hasCompleteDiff && (summary.additions > 0 || summary.deletions > 0) ? (
                        <span className="shrink-0 tabular-nums"><span className="text-[var(--status-success)]">+{summary.additions}</span><span aria-hidden="true">/</span><span className="text-[var(--status-error)]">-{summary.deletions}</span></span>
                    ) : null}
                </span>
            ) : null}
            {failedLabel ? (
                <span className="shrink-0 typography-meta text-[var(--status-error)]">
                    {fileLabel ? '· ' : ''}{failedLabel}
                </span>
            ) : null}
            {details ? (
                <span
                    className={cn(
                        'min-w-0 flex-1 truncate text-start typography-meta',
                        hasPrimaryLabel ? 'hidden @min-[560px]:inline' : 'inline',
                    )}
                    title={details}
                >
                    {hasPrimaryLabel ? '· ' : ''}{details}
                </span>
            ) : null}
            {!settled && hiddenRows > 0 ? (
                <span className="shrink-0 typography-meta">{t('chat.liveActivity.moreRows', { count: hiddenRows })}</span>
            ) : null}
        </>
    );
    // The fold opens below its header, which stays where the reader clicked it.
    const handleToggle = React.useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        if (!expanded) dispatchRowExpand(event.currentTarget);
        onToggle();
    }, [expanded, onToggle]);
    const headerClass = 'w-full justify-start normal-case !ps-px !pe-2 text-[var(--tools-description)] hover:!bg-transparent active:!bg-transparent';
    const contentId = foldContentId(turn.turnId);
    return (
        <div className="relative z-0" data-live-turn-activity={turn.turnId}>
            <div className="chat-message-column @container">
                <div className="mt-1">
                    <Button variant="ghost" size="sm" className={headerClass} onClick={handleToggle}
                        aria-expanded={expanded} aria-controls={finalMessage ? `${contentId} ${finalActivityContentId(turn.turnId)}` : contentId}>
                        {label}
                    </Button>
                </div>
            </div>
            {expanded ? null : (
                // What stays in view, its rows above and below the pages, as
                // one window: the latest rows of the turn.
                <div ref={previewFloorRef}>
                    <div ref={previewRef}>
                        <LiveActivityCollapse expanded={isExpanded} id={contentId}>
                            <div ref={rowsRef}>
                                <ActivityRowSkipContext.Provider value={rowSkip}>
                                    {messagesAbovePages.map((message) => (
                                        groups && isActivityContinuationOnlyMessage(message, groups) ? null
                                            : <React.Fragment key={message.info.id}>{renderMessage(message)}</React.Fragment>
                                    ))}
                                </ActivityRowSkipContext.Provider>
                            </div>
                        </LiveActivityCollapse>
                        {!finalMessage && pages.length > 0 ? <TurnPages pages={pages} /> : null}
                        {messagesBelowPages.length > 0 && (isExpanded || !keepText) ? (
                            <ActivityRowSkipContext.Provider value={rowSkip}>
                                {messagesBelowPages.map((message) => (
                                    groups && isActivityContinuationOnlyMessage(message, groups) ? null
                                        : <React.Fragment key={message.info.id}>{renderMessage(message)}</React.Fragment>
                                ))}
                            </ActivityRowSkipContext.Provider>
                        ) : null}
                    </div>
                </div>
            )}
        </div>
    );
}

/** The pages a turn's agent showed, while the turn has no answer to draw them above. */
function TurnPages({ pages }: { pages: ReturnType<typeof getShownPages> }) {
    return (
        <div className="chat-message-column">
            {pages.map((part) => <TurnPage key={part.id} part={part} />)}
        </div>
    );
}

function TurnPage({ part }: { part: ShownPart }) {
    return <ShownPartCard part={part} />;
}

/** The pages row of an opened fold. */
export function TurnPagesRow({ turn }: { turn: TurnRecord }) {
    const pages = React.useMemo(() => getShownPages(turn.assistantMessages), [turn.assistantMessages]);
    return pages.length > 0 ? <TurnPages pages={pages} /> : null;
}
