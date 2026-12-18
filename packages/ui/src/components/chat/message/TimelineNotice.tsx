/**
 * Timeline rows for the message roles that are not a conversation turn.
 *
 * OpenCode v2 promoted things that used to hide inside a user message — a
 * compaction, a shell command, injected context — to message roles of their
 * own. Only `user` and `assistant` carry parts, so the roles that have
 * something to show render here as small, self-contained rows instead of
 * going through `ChatMessage`. So does a background subagent run, which v2
 * reports as a synthetic message (see `@/lib/opencode/subagent-run`), and the
 * result of a session the agent dispatched with `returnResult` (see
 * `@/lib/opencode/dispatched-session`), and a session notice that landed
 * between turns (see `@/lib/opencode/session-notices`).
 */

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { REWIND_MODES } from './rewindModes';
import { ReasoningTimelineBlock } from './parts/ReasoningPart';
import ToolPart from './parts/ToolPart';
import { CommandActivityGroup } from './parts/CommandActivityGroup';
import { OPENCODE_TOOLS } from '@/lib/opencode/tools';
import { isRunningSubagentRunMessage, readSubagentRun, type SubagentRun } from '@/lib/opencode/subagent-run';
import { readDispatchedSessionResult, type DispatchedSessionResult } from '@/lib/opencode/dispatched-session';
import { readWorkflowReport, type WorkflowReport } from '@/lib/workflows/report';
import { readSessionNotice } from '@/lib/opencode/session-notices';
import { SessionNoticeBlock } from './SessionNoticeBlock';
import { openSessionLink } from '@/lib/router/openSessionFromRoute';
import type { IconName } from '@/components/icon/icons';
import { useUIStore } from '@/stores/useUIStore';
import { useChatSurfaceMode } from '@/components/chat/useChatSurfaceMode';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSession } from '@/sync/sync-context';
import { useI18n } from '@/lib/i18n';
import type { Message, ToolPart as ToolPartType } from '@/lib/opencode/model';
import { cn } from '@/lib/utils';

/** The shared frame every notice row sits in, so they line up with messages. */
const NoticeRow: React.FC<{ children: React.ReactNode; spacingClassName?: string }> = ({ children, spacingClassName = 'pb-2' }) => (
    <div className={cn('w-full', spacingClassName)}>
        <div className="chat-message-column">{children}</div>
    </div>
);

const CompactionNotice: React.FC<{ message: Extract<Message, { role: 'compaction' }> }> = ({ message }) => {
    const { t } = useI18n();
    const expandWhileStreaming = useUIStore((state) => state.expandReasoningWhileStreaming);
    const running = message.status === 'running';
    const failed = message.status === 'failed';
    const summary = message.summary.trim();
    const model = message.status === 'completed' && message.model
        ? `${message.model.providerID}/${message.model.id}`
        : undefined;
    const title = (
        <>
            {running ? t('chat.compaction.running') : failed ? t('chat.compaction.failed') : t('chat.compaction.completed')}
            {model ? <bdi className="font-normal break-all" style={{ color: 'var(--tools-description)' }} title={model}> · {model}</bdi> : null}
        </>
    );

    // A compaction reads like a thinking row: one collapsible tool-style line
    // whose body is the summary as Markdown. The summary streams in while the
    // compaction runs; the reasoning setting decides whether the body opens and
    // follows its end until it settles, or stays folded.
    // The compaction opens a turn, and the activity row under it brings its own
    // top margin, so the row spaces itself above to keep both gaps even.
    return (
        <NoticeRow spacingClassName="pt-1">
            <ReasoningTimelineBlock
                text={summary}
                blockId={message.id}
                isStreaming={running}
                expandWhileStreaming={expandWhileStreaming}
                presentation={{
                    icon: failed ? 'error-warning' : 'scissors',
                    iconClassName: failed ? 'text-[var(--status-error)]' : undefined,
                    title,
                    expandLabel: t('chat.compaction.showSummary'),
                    collapseLabel: t('chat.compaction.hideSummary'),
                    markdownVariant: 'assistant',
                    maxHeightClassName: 'max-h-[60vh]',
                }}
            />
            {!running && !summary ? (
                <div className="flex items-center gap-1.5 py-1.5 ps-px typography-meta" style={{ color: 'var(--tools-description)' }}>
                    <Icon
                        name={failed ? 'error-warning' : 'scissors'}
                        className={cn('h-3.5 w-3.5 shrink-0', failed && 'text-[var(--status-error)]')}
                        style={failed ? undefined : { color: 'var(--tools-icon)' }}
                    />
                    <span>{title}</span>
                </div>
            ) : null}
            {message.error ? (
                <div className="ps-5 typography-meta text-[var(--status-error)] break-words">{message.error.message}</div>
            ) : null}
        </NoticeRow>
    );
};

type ShellRow = { part: ToolPartType };

/**
 * A `!command` run is shown as the shell tool the agent would have called, so
 * both read the same: the tool row renders it from a synthesized tool part.
 */
const toShellRow = (message: Extract<Message, { role: 'shell' }>): ShellRow => {
    const input = { command: message.command };
    const start = message.time.created;
    const end = message.time.completed ?? start;
    const output = message.output?.output ?? '';
    // A command killed by a signal ends as "exited" with no exit code; the signal is what marks it failed.
    const failed = message.status === 'killed'
        || message.status === 'timeout'
        || message.signal !== undefined
        || (message.exit !== undefined && message.exit !== 0);
    const base = {
        id: `${message.id}:shell`,
        sessionID: message.sessionID,
        messageID: message.id,
        type: 'tool' as const,
        callID: message.shellID,
        tool: OPENCODE_TOOLS.shell,
    };
    if (message.status === 'running') {
        return { part: { ...base, state: { status: 'running', input, metadata: { output }, time: { start } } } };
    }
    if (failed) {
        const detail = message.signal ?? message.exit;
        const reason = detail !== undefined ? `${message.status} (${detail})` : message.status;
        return {
            part: { ...base, state: { status: 'error', input, error: reason, output, time: { start, end } } },
        };
    }
    return { part: { ...base, state: { status: 'completed', input, output, time: { start, end } } } };
};

// A shell row that opens the session gets the top spacing a first user
// message has, so `!pwd` as the first prompt does not sit against the top.
const ShellNotice: React.FC<{ message: Extract<Message, { role: 'shell' }>; isFirstRow: boolean }> = ({ message, isFirstRow }) => {
    const isMobile = useUIStore((state) => state.isMobile);
    const [expanded, setExpanded] = React.useState(false);
    const { part } = React.useMemo(() => toShellRow(message), [message]);
    const toggle = React.useCallback(() => setExpanded((value) => !value), []);

    return (
        <NoticeRow spacingClassName={cn('pb-2', isFirstRow && (isMobile ? 'pt-2' : 'pt-4'))}>
            <CommandActivityGroup id={part.id} parts={[part]} isExpanded={expanded} onToggle={toggle} isMobile={isMobile} />
        </NoticeRow>
    );
};

type SyntheticMessage = Extract<Message, { role: 'synthetic' }>;

/**
 * A background subagent run is shown as the subagent tool call it stands in
 * for, so it reads like one and opens its child session the same way.
 */
const toSubagentToolPart = (message: SyntheticMessage, run: SubagentRun, startedAt: number): ToolPartType => {
    const input = { agent: run.agent ?? 'subagent', description: run.description ?? '' };
    const metadata = { sessionID: run.childSessionID };
    const end = message.time.created;
    const base = {
        id: `${message.id}:subagent`,
        sessionID: message.sessionID,
        messageID: message.id,
        type: 'tool' as const,
        callID: run.childSessionID,
        tool: OPENCODE_TOOLS.subagent,
    };
    switch (run.state) {
        case 'running':
            return { ...base, state: { status: 'running', input, metadata, time: { start: startedAt } } };
        case 'completed':
            return { ...base, state: { status: 'completed', input, metadata, output: run.output, time: { start: startedAt, end } } };
        case 'error':
        case 'cancelled':
            return { ...base, state: { status: 'error', input, metadata, error: run.output, time: { start: startedAt, end } } };
    }
};

const NOTICE_ACTION_BUTTON_CLASS = 'h-6 w-6 text-muted-foreground bg-transparent hover:text-foreground hover:!bg-transparent active:!bg-transparent focus-visible:!bg-transparent focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Revert and fork, cut at this run the way the user message actions cut at a
 * prompt. A run still in progress has no message to cut at yet.
 */
const SubagentRunActions: React.FC<{ message: SyntheticMessage; canFork: boolean; alwaysVisible: boolean }> = ({ message, canFork, alwaysVisible }) => {
    const { t } = useI18n();
    const [rewindSheetOpen, setRewindSheetOpen] = React.useState(false);
    const handleRevert = React.useCallback((options: { files: boolean }) => {
        void useSessionUIStore.getState().revertToMessage(message.sessionID, message.id, options).catch(() => undefined);
    }, [message.id, message.sessionID]);
    const handleFork = React.useCallback(() => {
        void useSessionUIStore.getState().forkFromMessage(message.sessionID, message.id);
    }, [message.id, message.sessionID]);

    return (
        <div
            className={cn(
                'flex items-center justify-end gap-1.5',
                alwaysVisible
                    ? 'opacity-100'
                    : 'pointer-events-none opacity-0 transition-opacity duration-150 group-hover/subagent-run:pointer-events-auto group-hover/subagent-run:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100',
            )}
        >
            {alwaysVisible ? (
                <>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={NOTICE_ACTION_BUTTON_CLASS}
                        aria-label={t('chat.messageBody.actions.revertAria')}
                        onClick={() => setRewindSheetOpen(true)}
                    >
                        <Icon name="arrow-go-back" className="h-3 w-3" />
                    </Button>
                    <MobileOverlayPanel
                        open={rewindSheetOpen}
                        onClose={() => setRewindSheetOpen(false)}
                        title={t('chat.messageBody.actions.revert')}
                    >
                        <div className="flex flex-col">
                            {REWIND_MODES.map(({ label, files }) => (
                                <div className="flex min-h-[31px] items-center gap-1 rounded-md [@media(pointer:coarse)]:min-h-11" key={label}>
                                    <button
                                        type="button"
                                        className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch rounded-md px-2 text-start typography-meta font-medium touch-manipulation focus:outline-none active:bg-interactive-hover"
                                        onClick={() => {
                                            setRewindSheetOpen(false);
                                            handleRevert({ files });
                                        }}
                                    >
                                        <span className="flex size-4 flex-shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4">
                                            <Icon name="arrow-go-back" className="h-4 w-4" />
                                        </span>
                                        <span className="min-w-0 flex-1 truncate">{t(label)}</span>
                                    </button>
                                </div>
                            ))}
                        </div>
                    </MobileOverlayPanel>
                </>
            ) : (
                <DropdownMenu>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className={NOTICE_ACTION_BUTTON_CLASS}
                                    aria-label={t('chat.messageBody.actions.revertAria')}
                                    onPointerDown={(event) => event.stopPropagation()}
                                >
                                    <Icon name="arrow-go-back" className="h-3 w-3" />
                                </Button>
                            </DropdownMenuTrigger>
                        </TooltipTrigger>
                        <TooltipContent sideOffset={6}>{t('chat.messageBody.actions.revert')}</TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent align="end" onPointerDown={(event) => event.stopPropagation()}>
                        {REWIND_MODES.map(({ label, files }) => (
                            <DropdownMenuItem
                                key={label}
                                className="typography-meta"
                                onSelect={() => handleRevert({ files })}
                            >
                                <span className="flex size-4 shrink-0 items-center justify-center">
                                    <Icon name="arrow-go-back" className="h-4 w-4" />
                                </span>
                                {t(label)}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
            {canFork ? (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className={NOTICE_ACTION_BUTTON_CLASS}
                            aria-label={t('chat.messageBody.actions.forkAria')}
                            onClick={handleFork}
                        >
                            <Icon name="git-branch" className="h-3 w-3" />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent sideOffset={6}>{t('chat.messageBody.actions.fork')}</TooltipContent>
                </Tooltip>
            ) : null}
        </div>
    );
};

const SubagentRunNotice: React.FC<{ message: SyntheticMessage; run: SubagentRun }> = ({ message, run }) => {
    const isMobile = useUIStore((state) => state.isMobile);
    const chatSurfaceMode = useChatSurfaceMode();
    const [expanded, setExpanded] = React.useState(false);
    const child = useSession(run.childSessionID);
    // The child session starts when the run does; the report lands when it ends.
    const startedAt = child?.time.created ?? message.time.created;
    const part = React.useMemo(() => toSubagentToolPart(message, run, startedAt), [message, run, startedAt]);
    const toggle = React.useCallback(() => setExpanded((value) => !value), []);
    // Same rules as the prompt's own actions: none in peek, no fork in mini chat.
    const canCut = !isRunningSubagentRunMessage(message.id) && chatSurfaceMode !== 'peek';

    return (
        <NoticeRow>
            <div className="group/subagent-run">
                <ToolPart part={part} isExpanded={expanded} onToggle={toggle} isMobile={isMobile} />
                {canCut ? <SubagentRunActions message={message} canFork={chatSurfaceMode !== 'mini-chat'} alwaysVisible={isMobile} /> : null}
            </div>
        </NoticeRow>
    );
};

const dispatchedSessionTitle = (
    result: DispatchedSessionResult,
    t: ReturnType<typeof useI18n>['t'],
): string => {
    const title = result.title?.trim();
    switch (result.state) {
        case 'completed':
            return title ? t('chat.dispatchedSession.completed', { title }) : t('chat.dispatchedSession.completedUntitled');
        case 'error':
            return title ? t('chat.dispatchedSession.failed', { title }) : t('chat.dispatchedSession.failedUntitled');
        case 'cancelled':
            return title ? t('chat.dispatchedSession.cancelled', { title }) : t('chat.dispatchedSession.cancelledUntitled');
    }
};

const DISPATCHED_SESSION_ICONS: Record<DispatchedSessionResult['state'], IconName> = {
    completed: 'chat-ai-3',
    error: 'error-warning',
    cancelled: 'close-circle',
};

/**
 * The result of a session this one dispatched with `returnResult`: one
 * collapsed line saying how it ended, opening to its answer, like a
 * compaction summary. The agent's reaction renders below it as its own turn.
 */
const DispatchedSessionNotice: React.FC<{ message: SyntheticMessage; result: DispatchedSessionResult }> = ({ message, result }) => {
    const { t } = useI18n();
    const handleOpen = React.useCallback(() => {
        void openSessionLink(result.sessionID, null);
    }, [result.sessionID]);

    return (
        <NoticeRow>
            <ReasoningTimelineBlock
                text={result.output}
                blockId={message.id}
                presentation={{
                    icon: DISPATCHED_SESSION_ICONS[result.state],
                    iconClassName: result.state === 'error' ? 'text-[var(--status-error)]' : undefined,
                    title: dispatchedSessionTitle(result, t),
                    expandLabel: t('chat.dispatchedSession.showAnswer'),
                    collapseLabel: t('chat.dispatchedSession.hideAnswer'),
                    markdownVariant: 'assistant',
                    maxHeightClassName: 'max-h-[60vh]',
                }}
                actions={(
                    <Button type="button" variant="ghost" size="xs" onClick={handleOpen}>
                        <Icon name="external-link" className="h-3.5 w-3.5" />
                        {t('chat.dispatchedSession.open')}
                    </Button>
                )}
            />
        </NoticeRow>
    );
};

const WORKFLOW_REPORT_ICONS = {
    completed: 'flow-chart',
    failed: 'error-warning',
    stopped: 'stop',
    declined: 'close-circle',
} satisfies Record<WorkflowReport['state'], IconName>;

const WORKFLOW_REPORT_TITLE_KEYS = {
    completed: 'chat.workflow.report.completed',
    failed: 'chat.workflow.report.failed',
    stopped: 'chat.workflow.report.stopped',
    declined: 'chat.workflow.report.declined',
} as const satisfies Record<WorkflowReport['state'], string>;

/**
 * The report of a workflow run this session proposed: one collapsed line
 * saying how the run ended, opening to the report, like a dispatched
 * session's result. The run itself stays in the card above and the
 * work-status panel.
 */
const WorkflowReportNotice: React.FC<{ message: SyntheticMessage; report: WorkflowReport }> = ({ message, report }) => {
    const { t } = useI18n();
    return (
        <NoticeRow>
            <ReasoningTimelineBlock
                text={report.output}
                blockId={message.id}
                presentation={{
                    icon: WORKFLOW_REPORT_ICONS[report.state],
                    iconClassName: report.state === 'failed' ? 'text-[var(--status-error)]' : undefined,
                    title: t(WORKFLOW_REPORT_TITLE_KEYS[report.state], { name: report.name }),
                    expandLabel: t('chat.workflow.report.show'),
                    collapseLabel: t('chat.workflow.report.hide'),
                    markdownVariant: 'assistant',
                    maxHeightClassName: 'max-h-[60vh]',
                }}
            />
        </NoticeRow>
    );
};

const SubagentNotice: React.FC<{ message: SyntheticMessage }> = ({ message }) => {
    const run = React.useMemo(() => readSubagentRun(message), [message]);
    const dispatched = React.useMemo(() => (run ? undefined : readDispatchedSessionResult(message)), [message, run]);
    const workflow = React.useMemo(() => (run || dispatched ? undefined : readWorkflowReport(message)), [dispatched, message, run]);
    if (run) return <SubagentRunNotice message={message} run={run} />;
    if (dispatched) return <DispatchedSessionNotice message={message} result={dispatched} />;
    return workflow ? <WorkflowReportNotice message={message} report={workflow} /> : null;
};

/**
 * The timeline row for a message, or `null` when the caller should render the
 * message itself.
 */
export const TimelineNotice: React.FC<{ message: Message; isFirstRow?: boolean }> = ({ message, isFirstRow = false }) => {
    const notice = readSessionNotice(message);
    if (notice) {
        return (
            <NoticeRow>
                <SessionNoticeBlock notice={notice} blockId={`notice:${message.id}`} />
            </NoticeRow>
        );
    }
    switch (message.role) {
        case 'synthetic':
            return <SubagentNotice message={message} />;
        case 'compaction':
            return <CompactionNotice message={message} />;
        case 'shell':
            return <ShellNotice message={message} isFirstRow={isFirstRow} />;
        default:
            return null;
    }
};
