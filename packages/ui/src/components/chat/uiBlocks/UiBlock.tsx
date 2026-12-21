import React from 'react';
import { z } from 'zod';
import { Icon } from '@/components/icon/Icon';
import { Button as UiButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Radio } from '@/components/ui/radio';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { DatePicker, TimePill } from '@/components/ui/date-time';
import { Input as FieldInput } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { useCalendarPreferences } from '@/components/ui/useCalendarPreferences';
import { useI18n } from '@/lib/i18n';
import { KIT_SHARED_CSS, kitVariables } from '../lib/visualKit';
import {
  formatNumber, formatWithUnit, InCardContext, lastPoint, linePath, plotColor, segmentsOf, seriesOf, stripedFill,
  unitLeads, unitSuffix, useBlockProps, type NodeProps, type Series,
} from './chartKit';
import { ChartFrame } from './ChartFrame';
import { Gantt, Heatmap, Waterfall } from './RangeCharts';
import { Bars, Donut } from './BarPlots';
import { Sparkline } from './Sparkline';
import { TableCellContent } from '../markdown/TableCellContent';
import { cn } from '@/lib/utils';
import { MarkdownContent } from '../MarkdownRenderer';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { axisTicks } from './axisTicks';
import { dispatchTabStep } from '../lib/scroll/timelineScrollIntent';
import {
  blockDecisions, blockFields, blockImageChoiceFields, blockImageChoices, cardDecision, choiceOption, DEFAULT_TIME, decisionOf, decisionTitles, blockName, blockNode, blockPath, blockProps, noteSlot, parseUiBlock, sliderStart, type BlockName, type BlockPath, type BlockValue, type ImageChoiceCatalog, type ImageChoiceOption, tones,
} from './catalog';
import {
  describeUiBlockAnswer,
  pageAnswerNamesButton,
  describeUiBlockReplyAnswer,
  type UiBlockAnswer,
  type UiBlockAnswerData,
  type UiBlockFieldValue,
  type UiBlockReplyAnswerData,
} from './answer';

/**
 * Where a block's answer goes. Without `submit` the fields and buttons show
 * but do nothing (a reply still streaming, a page that no longer waits);
 * `answered` restores an answer already given.
 *
 * - `page`: a block an agent waits on. A press answers that call at once.
 * - `reply`: a block in a finished reply. Presses only choose, one button per
 *   decision; once every decision has a choice, or the user sends what they
 *   chose, the choices go to the agent in one piece and start its next turn.
 */
export type UiBlockHost =
  | { kind: 'page'; submit: ((answer: UiBlockAnswer) => Promise<void>) | null; answered: UiBlockAnswerData | null }
  | {
    kind: 'reply';
    submit: ((answer: UiBlockReplyAnswerData, text: string) => Promise<void>) | null;
    answered: UiBlockReplyAnswerData | null;
  };

const noHost: UiBlockHost = { kind: 'reply', submit: null, answered: null };

/**
 * The answer per decision; a decision is the value its buttons share. A
 * decision answered with its note alone has no button (null).
 */
type Chosen = ReadonlyMap<string, string | null>;
/** The user's note per decision, on a card in a reply. */
type Notes = ReadonlyMap<string, string>;

const chosenFrom = (host: UiBlockHost, imageChoices: ImageChoiceCatalog): Chosen => {
  if (!host.answered) return new Map();
  if (host.kind === 'page') {
    const entries: Array<[string, string | null]> = [];
    for (const [name, options] of imageChoices) {
      const saved = host.answered.values[name];
      if (saved && !Array.isArray(saved) && options.has(saved)) entries.push([name, saved]);
    }
    entries.push([host.answered.value ?? '', host.answered.button]);
    return new Map(entries);
  }
  return new Map(host.answered.picks.map((pick) => [pick.value ?? '', pick.button ?? null]));
};

const notesFrom = (host: UiBlockHost): Notes => (host.kind === 'reply' && host.answered
  ? new Map(host.answered.picks.flatMap((pick) => (pick.note ? [[pick.value ?? '', pick.note]] : [])))
  : new Map());

type FormState = {
  values: Record<string, UiBlockFieldValue>;
  setValue: (name: string, value: UiBlockFieldValue) => void;
  press: (button: string, value?: string) => void;
  selectChoice: (button: string, decision: string) => void;
  disabled: boolean;
  chosen: Chosen;
  /** A reply's decision cards fold once answered and take a note each. */
  folds: boolean;
  /** The card titles that name a decision (`decisionTitles`). */
  titles: ReadonlySet<string>;
  notes: Notes;
  setNote: (decision: string, note: string) => void;
  /** Answers a decision with its note and no button. */
  answerWithNote: (decision: string) => void;
  /** Clears a decision's answer, so its card opens again. */
  reopen: (decision: string) => void;
};

const FormContext = React.createContext<FormState>({
  values: {},
  setValue: () => {},
  press: () => {},
  selectChoice: () => {},
  disabled: true,
  chosen: new Map(),
  folds: false,
  titles: new Set(),
  notes: new Map(),
  setNote: () => {},
  answerWithNote: () => {},
  reopen: () => {},
});

/**
 * Draws one `openui-lang` block of an assistant reply. Every node reads its
 * props through its component's schema. While the block streams, a node's
 * props can be cut mid-value; it then keeps drawing its last props that
 * parsed, and a node that never parsed yet draws nothing.
 */

type Tone = (typeof tones)[number];

const toneText = {
  neutral: 'text-muted-foreground',
  info: 'text-[var(--status-info)]',
  success: 'text-[var(--status-success)]',
  warning: 'text-[var(--status-warning)]',
  error: 'text-[var(--status-error)]',
} satisfies Record<Tone, string>;
const toneFill = {
  neutral: 'oc-tile',
  info: 'bg-[var(--status-info-background)]',
  success: 'bg-[var(--status-success-background)]',
  warning: 'bg-[var(--status-warning-background)]',
  error: 'bg-[var(--status-error-background)]',
} satisfies Record<Tone, string>;

const number = z.number();
/** A value as the reader sees it: numbers grouped, text as written. */
const display = (value: string | number) => {
  const parsed = number.safeParse(value);
  return parsed.success ? formatNumber(parsed.data) : String(value);
};

// A block draws in a reply and on a page an agent showed, so it reads the
// directory itself instead of the reply's Markdown context.
function Markdown({ source, className }: { source?: string; className?: string }) {
  const directory = useEffectiveDirectory() ?? '';
  if (!source) return null;
  return <MarkdownContent content={source} mode="static" settled directory={directory} className={cn('oc-ui-block-text', className)} />;
}

const isButtonNode = (value: BlockValue) => blockNode.safeParse(value).data?.typeName === 'Button';

// The path of the node whose children are drawing (`blockPath`).
const PathContext = React.createContext<BlockPath>('');
/** Something the block itself adds to the tree, drawn before the child at `index` of the node at `parent`. */
/** `trailing` goes at the end of that child when it is a run of buttons, on their line. */
type Slot = { parent: BlockPath; index: number; element: React.ReactNode; trailing?: React.ReactNode };
const SlotContext = React.createContext<Slot | null>(null);
/** What a Row of buttons draws after its own children (`Slot.trailing`). */
const RowTrailingContext = React.createContext<React.ReactNode>(null);

/**
 * Buttons next to each other share a row, whether or not the agent wrapped
 * them in one. The first `skip` nodes are drawn by the parent elsewhere.
 */
function Children({ nodes, skip = 0 }: { nodes: BlockValue[]; skip?: number }) {
  const path = React.useContext(PathContext);
  const slot = React.useContext(SlotContext);
  const groups: Array<Array<{ node: BlockValue; index: number }>> = [];
  nodes.forEach((node, index) => {
    if (index < skip) return;
    const last = groups.at(-1);
    if (last && isButtonNode(node) && isButtonNode(last[0].node)) last.push({ node, index });
    else groups.push([{ node, index }]);
  });
  const child = ({ node, index }: { node: BlockValue; index: number }) => (
    <PathContext.Provider key={index} value={blockPath(path, index)}><Node value={node} /></PathContext.Provider>
  );
  return (
    <>
      {groups.map((group) => {
        const here = slot && slot.parent === path && slot.index === group[0].index ? slot : null;
        const trailing = here?.trailing;
        const drawn = group.length > 1 || (trailing && isButtonNode(group[0].node))
          ? <div className="flex flex-wrap items-center gap-2">{group.map(child)}{trailing}</div>
          : trailing ? <RowTrailingContext.Provider value={trailing}>{child(group[0])}</RowTrailingContext.Provider> : child(group[0]);
        return (
          <React.Fragment key={group[0].index}>
            {here?.element}
            {drawn}
          </React.Fragment>
        );
      })}
    </>
  );
}

function Stack({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Stack, props);
  return value && <div className="flex flex-col gap-3"><Children nodes={value.children} /></div>;
}

function Row({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Row, props);
  const trailing = React.useContext(RowTrailingContext);
  // Cards, tables and charts share the row's width and its height; badges and
  // buttons keep their own size.
  if (!value) return null;
  // Stats sit in equal columns: in a wrapping flex row the last one alone on
  // its line grew to the full width.
  const stats = value.children.length > 0 && value.children.every((child) => blockNode.safeParse(child).data?.typeName === 'Stat');
  return (
    <div
      className={stats
        ? 'grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 [&>div]:w-full'
        : 'flex flex-wrap items-stretch gap-3 [&>div]:min-w-[min(12rem,100%)] [&>div]:flex-1 [&>label]:min-w-[min(12rem,100%)] [&>label]:flex-1 [&>button]:self-center [&>span]:self-center'}
    >
      <RowTrailingContext.Provider value={null}><Children nodes={value.children} /></RowTrailingContext.Provider>
      {trailing}
    </div>
  );
}

const isBadgeNode = (value: BlockValue) => blockNode.safeParse(value).data?.typeName === 'Badge';

/** A card's title takes inline Markdown, so an issue or a pull request in it can be a link. */
function CardTitle({ title, className }: { title: string; className?: string }) {
  return <Markdown source={title} className={cn('oc-ui-block-title font-medium', className)} />;
}

/** The title of the card a node sits in; it names the decision of the card's buttons (`decisionOf`). */
const CardTitleContext = React.createContext('');

function Card({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Card, props);
  const form = React.useContext(FormContext);
  const path = React.useContext(PathContext);
  if (!value) return null;
  const card: BlockValue = { type: 'element', typeName: 'Card', props: { title: value.title, children: value.children } };
  const decision = form.folds ? cardDecision(card, form.titles) : null;
  if (decision !== null && form.chosen.has(decision)) return <AnsweredCard title={value.title} decision={decision} />;
  // Badges the card opens with sit on its title line.
  const badges = value.title ? value.children.findIndex((child) => !isBadgeNode(child)) : 0;
  const headerBadges = badges === -1 ? value.children.length : badges;
  const body = <Children nodes={value.children} skip={headerBadges} />;
  return (
    <div className="oc-box flex flex-col gap-2">
      {value.title && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <CardTitle title={value.title} className="min-w-0 w-fit! max-w-full" />
          {headerBadges > 0 && (
            <span className="flex min-w-0 flex-wrap gap-2">
              {value.children.slice(0, headerBadges).map((child, index) => (
                <PathContext.Provider key={index} value={blockPath(path, index)}><Badge props={blockNode.parse(child).props} inline /></PathContext.Provider>
              ))}
            </span>
          )}
        </div>
      )}
      <InCardContext.Provider value>
        <CardTitleContext.Provider value={value.title}>
          {decision === null ? body : <CardNoteSlot decision={decision} card={card}>{body}</CardNoteSlot>}
        </CardTitleContext.Provider>
      </InCardContext.Provider>
    </div>
  );
}

/**
 * A decision card's note goes before its buttons, so it is written before one
 * of them is pressed; a note alone answers the card too.
 */
function CardNoteSlot({ decision, card, children }: { decision: string; card: BlockValue; children: React.ReactNode }) {
  const { t } = useI18n();
  const form = React.useContext(FormContext);
  const path = React.useContext(PathContext);
  const note = form.notes.get(decision) ?? '';
  const [open, setOpen] = React.useState(note !== '');
  const place = noteSlot(card);
  if (!place || (form.disabled && !note)) return <>{children}</>;
  // The note opens above the buttons; its toggle, then the way to answer
  // with the note alone, sit at the end of their line, so a card is no taller
  // until the user wants a note.
  const element = open ? (
    <ShortTextarea
      value={note}
      placeholder={t('chat.uiBlock.note.placeholder')}
      aria-label={t('chat.uiBlock.note.label')}
      disabled={form.disabled}
      onChange={(event) => form.setNote(decision, event.target.value)}
      // Notes on several cards are a line or two each.
      rows={1}
      autoFocus
    />
  ) : null;
  const trailing = form.disabled ? null : !open ? (
    <UiButton
      type="button"
      variant="ghost"
      size="icon"
      className="text-muted-foreground hover:bg-transparent hover:text-foreground"
      aria-label={t('chat.uiBlock.note.add')}
      title={t('chat.uiBlock.note.add')}
      onClick={() => setOpen(true)}
    >
      <Icon name="sticky-note" className="size-4" />
    </UiButton>
  ) : (
    // Shown with the field, so the row does not change once typing starts.
    <UiButton
      type="button"
      variant="ghost"
      className="text-muted-foreground hover:bg-transparent hover:text-foreground"
      disabled={!note.trim()}
      onClick={() => form.answerWithNote(decision)}
    >
      {t('chat.uiBlock.note.answerOnly')}
    </UiButton>
  );
  const slot = { parent: place.parent ? `${path}/${place.parent}` : path, index: place.index, element, trailing };
  return <SlotContext.Provider value={slot}>{children}</SlotContext.Provider>;
}

function NoteToggle({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <UiButton
      type="button"
      variant="ghost"
      size="xs"
      className="w-fit px-0 has-[>svg]:px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
      onClick={onOpen}
    >
      <Icon name="add" className="size-3.5" />
      {t('chat.uiBlock.note.add')}
    </UiButton>
  );
}

/** A decision card once answered: one line with the answer, and its note under it. */
function AnsweredCard({ title, decision }: { title: string; decision: string }) {
  const { t } = useI18n();
  const form = React.useContext(FormContext);
  const button = form.chosen.get(decision) ?? null;
  const note = form.notes.get(decision)?.trim() ?? '';
  return (
    <div className="oc-box flex flex-col gap-0.5 py-2">
      <div className="flex items-center gap-2">
        <Icon name="checkbox-circle" className="size-4 shrink-0 text-[var(--status-success)]" />
        <CardTitle title={title} className="min-w-0 flex-1 truncate" />
        <span className="max-w-[50%] shrink-0 truncate typography-ui-label font-medium text-[var(--primary-text)]">
          {button ?? t('chat.uiBlock.note.label')}
        </span>
        {!form.disabled && (
          <UiButton
            type="button"
            variant="ghost"
            size="xs"
            className="shrink-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
            onClick={() => form.reopen(decision)}
          >
            {t('chat.uiBlock.change')}
          </UiButton>
        )}
      </div>
      {note && <div className="line-clamp-2 ps-6 typography-meta text-muted-foreground">{note}</div>}
    </div>
  );
}

function Text({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Text, props);
  return value && <Markdown source={value.markdown} />;
}

function Badge({ props, inline }: NodeProps & { inline?: boolean }) {
  const value = useBlockProps(blockProps.Badge, props);
  if (!value) return null;
  if (inline) {
    const tone = value.tone ?? 'neutral';
    return (
      <span dir="auto" className="inline-flex min-w-0 items-center gap-1.5 typography-meta break-words"
        style={{ color: tone === 'neutral' ? 'var(--muted-foreground)' : `var(--oc-${tone}-text)` }}>
        <span className="size-1.5 shrink-0 rounded-full bg-current" /><span className="min-w-0 [overflow-wrap:anywhere]">{value.label}</span>
      </span>
    );
  }
  return (
    // The badge HTML pages draw too (../lib/visualKit.ts); a flex column would stretch it without w-fit.
    <span dir="auto" className="oc-badge w-fit" data-tone={value.tone && value.tone !== 'neutral' ? value.tone : undefined}>
      {value.label}
    </span>
  );
}

/**
 * Only a warning or an error is a tinted banner with its title in the tone,
 * as the git and MCP banners are; a note, info or success is an icon and text
 * with no box, so a reply with several of them does not turn into stripes.
 */
function Callout({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Callout, props);
  if (!value) return null;
  const tone = value.tone ?? 'neutral';
  const icon = tone === 'error' || tone === 'warning' ? 'error-warning' : tone === 'success' ? 'checkbox-circle' : 'information';
  const banner = tone === 'error' || tone === 'warning';
  return (
    <div className={cn('flex gap-2', banner ? cn('rounded-xl px-3 py-2', toneFill[tone]) : 'px-1')}>
      <Icon name={icon} className={cn('mt-[3px] size-4 shrink-0', toneText[tone])} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5">
        {value.title && <div dir="auto" className={cn('font-medium', banner && toneText[tone])}>{value.title}</div>}
        <div className="min-w-0"><Markdown source={value.markdown} /></div>
      </div>
    </div>
  );
}

/**
 * Labels in one column, values at the end of the other, joined by a dotted
 * leader, as the shortcuts dialog lists keys; narrow, so the eye does not
 * cross a wide reply. A long value wraps within its column: moved to a line
 * of its own, it dangled under the label.
 */
function KeyValue({ props }: NodeProps) {
  const value = useBlockProps(blockProps.KeyValue, props);
  if (!value) return null;
  return (
    <dl className="m-0 grid max-w-lg grid-cols-[fit-content(55%)_minmax(0,1fr)] items-baseline gap-x-6 gap-y-1.5 typography-meta">
      {value.items.map((item, index) => (
        <React.Fragment key={index}>
          <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]"><bdi>{item.label}</bdi></dt>
          <dd className={cn('m-0 min-w-0 font-medium tabular-nums [overflow-wrap:anywhere]', number.safeParse(item.value).success && 'text-end')}>
            <bdi>{display(item.value)}</bdi>
          </dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

const tableCell = (cell: string | number | undefined) => (cell === undefined ? '' : number.safeParse(cell).success
  ? display(cell)
  // A pipe splits a GFM cell, also inside code, unless an odd run of
  // backslashes escapes it; backslashes are otherwise the cell's own text.
  : String(cell).replace(/(\\*)\|/g, (match, slashes: string) => (slashes.length % 2 ? match : `${slashes}\\|`)).replace(/\r?\n/g, ' '));

/**
 * The chat's own Markdown table: the same column fitting, copy and download
 * as a table written straight into a reply.
 */
function Table({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Table, props);
  if (!value || value.columns.length === 0) return null;
  const numeric = value.columns.map((_, index) => value.rows.length > 0 && value.rows.every((row) => number.safeParse(row[index]).success));
  const charts = new Map<string, React.ReactNode>();
  const cellText = (cell: typeof value.rows[number][number] | undefined) => {
    if (!Array.isArray(cell)) return tableCell(cell);
    const text = `\u200B${JSON.stringify(cell)}`;
    charts.set(text, <Sparkline values={cell} />);
    return text;
  };
  const lines = [
    `| ${value.columns.map((column) => tableCell(column)).join(' | ')} |`,
    `| ${numeric.map((isNumeric) => (isNumeric ? '---:' : '---')).join(' | ')} |`,
    ...value.rows.map((row) => `| ${value.columns.map((_, index) => cellText(row[index])).join(' | ')} |`),
  ];
  const table = <TableMarkdown source={lines.join('\n')} />;
  return charts.size ? <TableCellContent.Provider value={charts}>{table}</TableCellContent.Provider> : table;
}

/**
 * In a card the table spans the card and drops its own frame and column
 * lines: the card is the frame, rows keep their dividers. Elsewhere it is the
 * chat's table as written in a reply. The chat's table rules are unlayered,
 * so these overrides need `!`.
 */
const TABLE_IN_CARD = [
  '[&_[data-streamdown=table-wrapper]]:w-full! [&_[data-streamdown=table]]:w-full!',
  '[&_[data-streamdown=table-wrapper]>div]:border-0! [&_[data-streamdown=table-wrapper]>div]:bg-transparent!',
  '[&_[data-streamdown=table-cell]]:border-e-0! [&_[data-streamdown=table-header-cell]]:border-e-0!',
  '[&_tr>*:first-child]:ps-0! [&_tr>*:last-child]:pe-0!',
].join(' ');

function TableMarkdown({ source }: { source: string }) {
  const inCard = React.useContext(InCardContext);
  return <Markdown source={source} className={inCard ? TABLE_IN_CARD : undefined} />;
}

/** A delta's direction from its sign; the agent's tone says whether that is good. */
const deltaDirection = (delta: string) => (/^\+/.test(delta) ? 'up' : /^[-\u2212]/.test(delta) ? 'down' : null);

function Stat({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Stat, props);
  const [point, setPoint] = React.useState<number | null>(null);
  if (!value) return null;
  const history = value.history;
  const current = history && point !== null && point < history.length ? history[point] : value.value;
  const direction = value.delta ? deltaDirection(value.delta) : null;
  return (
    // Alone it keeps its own width; in a Row it shares the row (Row's flex-1 wins over w-fit).
    <div className={cn('oc-box flex max-w-full min-w-0 items-center justify-between gap-3', history ? 'w-80' : 'w-fit min-w-[min(10rem,100%)]')}>
      <div className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
        <span dir="auto" className="typography-meta text-muted-foreground">{value.label}</span>
        <span className="text-[1.625rem] font-semibold leading-tight tracking-[-0.01em] tabular-nums">{current === null ? '–' : display(current)}</span>
        {value.delta && (
          // The badge of the shared kit, so a page and a block show a change alike.
          <span className="oc-badge w-fit gap-0.5 tabular-nums" data-tone={value.tone && value.tone !== 'neutral' ? value.tone : undefined}>
            {direction && <Icon name={direction === 'up' ? 'arrow-up' : 'arrow-down'} className="size-3" />}
            {direction ? value.delta.slice(1) : value.delta}
          </span>
        )}
      </div>
      {history && <Sparkline values={history} onPoint={setPoint} />}
    </div>
  );
}

function Progress({ props }: NodeProps) {
  const { t } = useI18n();
  const value = useBlockProps(blockProps.Progress, props);
  if (!value) return null;
  const max = value.max ?? 100;
  const share = Math.max(0, Math.min(1, value.value / max));
  const done = share >= 1;
  const segmented = Number.isInteger(max) && max >= 2 && max <= 40 && Number.isInteger(value.value);
  // Never 100% before it is done. Multiplying first keeps 29 of 100 at 29
  // (29 / 100 * 100 is 28.999…).
  const percent = done ? 100 : Math.max(0, Math.min(99, Math.floor((value.value * 100) / max)));
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate">{value.label}</span>
        <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
          {/* Out of 100 the count says what the percent already does. */}
          {max !== 100 && (
            <span className="typography-meta text-muted-foreground">
              {t('chat.uiBlock.progress.ofTotal', { value: formatNumber(value.value), max: formatNumber(max) })}
            </span>
          )}
          <span className={cn('flex items-center gap-0.5 font-semibold', done && 'text-[var(--status-success)]')}>
            {done && <Icon name="check" className="size-3.5" />}
            {percent}%
          </span>
        </span>
      </div>
      <div className={cn('oc-track overflow-hidden', segmented ? 'h-3.5 rounded-sm' : 'h-2 rounded-full')}
        style={segmented ? { maskImage: `repeating-linear-gradient(var(--oc-to-inline-end),currentColor 0 calc(${100 / max}% - 2px),transparent calc(${100 / max}% - 2px) ${100 / max}%)` } : undefined}
        role="progressbar" aria-valuenow={share * max} aria-valuemax={max} aria-label={value.label}>
        <div
          className="oc-bar-grow h-full rounded-[inherit]"
          style={{ width: `${share * 100}%`, background: done ? 'var(--status-success)' : plotColor(0) }}
        />
      </div>
    </div>
  );
}

type StepStatus = z.infer<typeof blockProps.Steps>['items'][number]['status'];

/**
 * A step's mark on the line. The current step holds still: an accent disc
 * with a halo, no pulse. A block can stay on screen for a whole session, and a
 * loop that never ends keeps the compositor busy all that time.
 *
 * No status is a static step, not a pending one: a flow the reply explains is
 * not running, so its marks and titles read at normal contrast. Only an
 * explicit `todo` says "not started yet".
 */
function StepMark({ status, index }: { status: StepStatus; index: number }) {
  const base = 'flex size-[1.125rem] shrink-0 items-center justify-center rounded-full';
  if (status === 'done') {
    return <span className={cn(base, 'bg-[var(--status-success-background)] text-[var(--status-success-text)]')}><Icon name="check" className="size-3" /></span>;
  }
  if (status === 'blocked') {
    return <span className={cn(base, 'bg-[var(--status-error)] text-[0.6875rem] font-bold text-background')}>!</span>;
  }
  if (status === 'current') {
    return (
      <span className={cn(base, 'bg-[var(--status-info-background)]')}>
        <span className="size-2 rounded-full bg-[var(--status-info)]" />
      </span>
    );
  }
  return (
    <span className={cn(base, 'typography-micro tabular-nums shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--foreground)_22%,transparent)]', status === 'todo' ? 'text-muted-foreground' : 'text-foreground')}>
      {index + 1}
    </span>
  );
}

/** A title's tone: no status is a static step and keeps the normal title colour. */
const stepTitleTone = {
  done: '',
  current: 'text-[var(--status-info-text)]',
  blocked: 'text-[var(--status-error-text)]',
  todo: 'text-muted-foreground',
} satisfies Record<NonNullable<StepStatus>, string>;

/** The minimum width of a step in a row, in rem (`useStepsFitRow`). */
const STEP_MIN_WIDTH_REM = 7;

/** Whether a row of `count` steps fits the width it has, each at its minimum. */
function useStepsFitRow(count: number) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [fits, setFits] = React.useState(true);
  React.useLayoutEffect(() => {
    const element = ref.current;
    const view = element?.ownerDocument.defaultView;
    if (!element || !view || count === 0) return;
    const check = () => {
      const rem = parseFloat(view.getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16;
      setFits(element.clientWidth >= count * STEP_MIN_WIDTH_REM * rem);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [count]);
  return [ref, fits] as const;
}

function Steps({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Steps, props);
  const [ref, fits] = useStepsFitRow(value?.direction === 'row' ? value.items.length : 0);
  if (!value) return null;
  // A row that does not fit the width falls back to a column: scrolled
  // sideways, the steps past the edge went unseen.
  // The current mark's 3px halo reaches past the block's edge, where the reply
  // clips it: the steps leave that much room before and above them.
  return <div ref={ref} className="ps-[3px] pt-[3px]">{value.direction === 'row' && fits ? <StepsRow items={value.items} /> : <StepsColumn items={value.items} />}</div>;
}

type StepItems = z.infer<typeof blockProps.Steps>['items'];

function StepText({ item }: { item: StepItems[number] }) {
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <div dir="auto" className={cn('min-w-0 font-medium break-words', item.status ? stepTitleTone[item.status] : '')}>{item.title}</div>
        {item.duration && <span dir="auto" className="typography-meta text-muted-foreground tabular-nums">{item.duration}</span>}
      </div>
      <Markdown source={item.markdown} className="typography-meta text-muted-foreground" />
    </>
  );
}

function StepsRow({ items }: { items: StepItems }) {
  // Marks on one line joined left to right, each title under its mark.
  return (
    <div className="grid" role="list" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((item, index) => (
        <div key={index} className="flex min-w-0 flex-col gap-1.5" role="listitem">
          <div className="flex items-center">
            <StepMark status={item.status} index={index} />
            {index < items.length - 1 && <span className="mx-1.5 h-px flex-1 bg-edge" />}
          </div>
          <div className="min-w-0 pe-3"><StepText item={item} /></div>
        </div>
      ))}
    </div>
  );
}

function StepsColumn({ items }: { items: StepItems }) {
  // Plain divs: list styles from the surrounding Markdown would take over an ol.
  return (
    <div className="flex flex-col" role="list">
      {items.map((item, index) => (
        <div key={index} className="flex gap-2.5" role="listitem">
          <div className="flex flex-col items-center pt-[3px]">
            <StepMark status={item.status} index={index} />
            {index < items.length - 1 && <span className="my-1 min-h-3 w-px flex-1 bg-edge" />}
          </div>
          <div className={cn('min-w-0 flex-1', index < items.length - 1 && 'pb-3')}><StepText item={item} /></div>
        </div>
      ))}
    </div>
  );
}

/**
 * Which series a chart brings forward: the one under the pointer, else the one
 * the user picked in the legend (a tap, where there is no hover). null keeps
 * them all equal.
 */
type SeriesFocus = {
  focused: number | null;
  picked: number | null;
  /** The legend: brings a series forward at once, it is pointed at on purpose. */
  hover: (index: number | null) => void;
  /** A line: only once the pointer rests on it, so sweeping across the plot does not flicker. */
  rest: (index: number | null) => void;
  toggle: (index: number) => void;
};

const LINE_FOCUS_DELAY_MS = 200;
const LINE_UNFOCUS_DELAY_MS = 120;

function useSeriesFocus(count: number): SeriesFocus {
  const [hovered, setHovered] = React.useState<number | null>(null);
  const [picked, setPicked] = React.useState<number | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  React.useEffect(() => cancel, []);
  // A chart that now has fewer series (another tab, a streamed edit) drops a focus past its end.
  const inRange = (index: number | null) => (index !== null && index < count ? index : null);
  return {
    focused: inRange(hovered) ?? inRange(picked),
    picked: inRange(picked),
    hover: (index) => {
      cancel();
      setHovered(index);
    },
    // Leaving lets go a moment later too: a pointer that slips off a line and
    // back keeps its focus instead of blinking.
    rest: (index) => {
      cancel();
      if (index === hovered) return;
      timer.current = setTimeout(() => setHovered(index), index === null ? LINE_UNFOCUS_DELAY_MS : LINE_FOCUS_DELAY_MS);
    },
    toggle: (index) => setPicked((current) => (current === index ? null : index)),
  };
}

/** Series names when there are several. */
function ChartHeader({ series, focus, bars = false }: { series: Series[]; focus: SeriesFocus; bars?: boolean }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 typography-meta text-muted-foreground">
      {series.length > 1 && series.map((item, index) => {
        const content = (
          <>
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: bars && !index ? stripedFill(plotColor(index)) : plotColor(index) }} />
            {item.name}
          </>
        );
        const dimmed = focus.focused !== null && focus.focused !== index;
        return (
          <button
            key={index}
            type="button"
            aria-pressed={focus.picked === index}
            className={cn(
              'inline-flex min-w-0 items-center gap-1.5 break-words transition-opacity duration-150 hover:text-foreground motion-reduce:transition-none pointer-coarse:min-h-9',
              focus.focused === index && 'text-foreground',
              dimmed && 'opacity-40',
            )}
            onPointerEnter={(event) => { if (event.pointerType === 'mouse') focus.hover(index); }}
            onPointerLeave={(event) => { if (event.pointerType === 'mouse') focus.hover(null); }}
            onClick={() => focus.toggle(index)}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}

/** The unit by a large figure: after it at text size, so the number stays the thing read first, or a currency sign before it. */
function HeadlineUnit({ unit, leading = false }: { unit?: string; leading?: boolean }) {
  if (!unit || unitLeads(unit) !== leading) return null;
  // A leading currency sign reads as part of the amount, at its size.
  if (leading) return unit;
  return <span className="typography-meta font-normal text-muted-foreground">{unitSuffix(unit)}</span>;
}

const pointsOf = (series: Series[]) => series.flatMap((item) => item.values.filter((point) => point !== null));

/**
 * What a single series of bars sums up to at a glance: its largest value and
 * the average, or for parts of a whole the total and the largest.
 */
function BarSummary({ points, unit, total }: { points: number[]; unit?: string; total: number | null }) {
  const { t } = useI18n();
  const average = points.reduce((sum, point) => sum + point, 0) / points.length;
  const figure = (label: string, value: number) => (
    <span className="flex flex-col">
      <span className="typography-meta text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular-nums"><HeadlineUnit unit={unit} leading />{formatNumber(value)}<HeadlineUnit unit={unit} /></span>
    </span>
  );
  // Sum and shares only for parts of a whole, which the agent says: a chart of
  // percentages or averages would show false ones.
  if (total !== null) {
    return (
      <div className="flex items-start gap-5">
        {figure(t('chat.uiBlock.chart.total'), total)}
        {figure(t('chat.uiBlock.chart.largest'), Math.max(...points))}
      </div>
    );
  }
  return (
    <div className="flex items-start gap-5">
      {figure(t('chat.uiBlock.chart.largest'), Math.max(...points))}
      {/* Four significant digits: 69.25 and 0.015 stay as they are, a long fraction does not run on. */}
      {figure(t('chat.uiBlock.chart.average'), Math.abs(average) >= 1000 ? Math.round(average) : Number(average.toPrecision(4)))}
    </div>
  );
}

function BarChart({ props }: NodeProps) {
  const value = useBlockProps(blockProps.BarChart, props);
  const series = value ? seriesOf(value.series) : [];
  const focus = useSeriesFocus(series.length);
  if (!value) return null;
  const points = pointsOf(series);
  if (points.length === 0) return null;
  const single = series.length === 1;
  const smallest = Math.min(...points);
  const sum = points.reduce((total, point) => total + point, 0);
  const total = value.whole && single && smallest >= 0 && sum > 0 ? sum : null;
  const data = { labels: value.labels, series, points, unit: value.unit };
  if (total !== null && points.length === value.labels.length && points.length >= 2 && points.length <= 6
    && smallest / total >= 0.02 && (Math.max(...points) - smallest) / total >= 0.05) {
    return <Donut {...data} total={total} />;
  }
  return (
    <ChartFrame className="flex flex-col gap-3">
      {single ? <BarSummary points={points} unit={value.unit} total={total} /> : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ChartHeader series={series} focus={focus} bars />
          {value.unit?.includes(' ') && <span dir="auto" className="typography-meta text-muted-foreground">{value.unit}</span>}
        </div>
      )}
      <Bars {...data} total={total} focused={focus.focused} />
    </ChartFrame>
  );
}

/**
 * A single trend leads with where it ended and how far it moved: the last
 * value large, then its change from the first point.
 */
function TrendHeader({ series, labels, unit }: { series: Series; labels: string[]; unit?: string }) {
  const { t } = useI18n();
  const values = series.values.slice(0, labels.length);
  const first = values.findIndex((point) => point !== null);
  const last = lastPoint(values);
  if (first < 0 || !last) return null;
  const start = values[first] ?? 0;
  const change = start === 0 || last.index === first ? null : ((last.point - start) / Math.abs(start)) * 100;
  return (
    <div className="flex items-baseline">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-semibold tabular-nums"><HeadlineUnit unit={unit} leading />{formatNumber(last.point)}<HeadlineUnit unit={unit} /></span>
        {change !== null && (
          <span className="typography-meta text-muted-foreground tabular-nums">
            {t('chat.uiBlock.chart.changeSince', { change: `${change > 0 ? '+' : ''}${formatNumber(Math.round(change))}%`, label: labels[first] })}
          </span>
        )}
      </span>
    </div>
  );
}

function LineChart({ props }: NodeProps) {
  const value = useBlockProps(blockProps.LineChart, props);
  const [pointed, setHovered] = React.useState<number | null>(null);
  const series = value ? seriesOf(value.series) : [];
  const focus = useSeriesFocus(series.length);
  const gradientId = `oc-area-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  if (!value) return null;
  const { labels } = value;
  // A tap stays until the next one, so a block that now draws fewer labels
  // (a streamed edit, another tab's chart) must not point past its end.
  const hovered = pointed !== null && pointed < labels.length ? pointed : null;
  // One series draws as an area: a trend, read on an axis that spans its own
  // values. Several stay lines on an axis from zero, so they compare.
  const area = series.length === 1;
  const points = pointsOf(series);
  if (points.length === 0) return null;
  const ticks = area ? axisTicks(Math.min(...points), Math.max(...points)) : axisTicks(Math.min(...points, 0), Math.max(...points, 0));
  const end = area ? lastPoint(series[0].values.slice(0, labels.length)) : null;
  const low = ticks[0];
  const span = ticks[ticks.length - 1] - low || 1;
  const width = 600;
  const height = 140;
  // Shares of the plot box: the SVG stretches to it, the HTML overlays use them as percentages.
  const xShare = (index: number) => (labels.length < 2 ? 0.5 : index / (labels.length - 1));
  const yShare = (point: number) => 1 - (point - low) / span;
  // Up to six labels under the plot, spread evenly and always with both ends.
  const step = Math.max(1, Math.ceil((labels.length - 1) / 5));
  const axisLabels = labels.map((label, index) => ({ label, index }))
    .filter(({ index }) => index % step === 0 || index === labels.length - 1);
  const path = (segment: ReturnType<typeof segmentsOf>[number]) => linePath(segment, (i) => xShare(i) * width, (v) => yShare(v) * height);
  const pointAt = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width <= 0 || labels.length === 0) return;
    const share = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setHovered(labels.length < 2 ? 0 : Math.round(share * (labels.length - 1)));
  };
  const hoveredShare = hovered === null ? 0 : xShare(hovered);
  const dimmedSeries = (index: number) => !area && focus.focused !== null && focus.focused !== index;
  // Several lines have no headline figure, so the top tick carries the unit.
  const tickLabel = (tick: number) => (!area && tick === ticks[ticks.length - 1] ? formatWithUnit(tick, value.unit) : formatNumber(tick));
  // Time runs left to right in every UI language, so the plot and its labels stay LTR.
  return (
    <ChartFrame className="flex flex-col gap-2" dir="ltr">
      {area ? <TrendHeader series={series[0]} labels={labels} unit={value.unit} /> : <ChartHeader series={series} focus={focus} />}
      {/* The top tick's label rises half its height above the plot; the padding keeps it off the header. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1.5 pt-2">
        <div className="relative h-[140px] typography-meta text-muted-foreground tabular-nums">
          {ticks.map((tick) => (
            <span key={tick} className="block whitespace-nowrap text-end leading-none opacity-0" aria-hidden="true">{tickLabel(tick)}</span>
          ))}
          {ticks.map((tick) => (
            <span key={tick} className="absolute end-0 -translate-y-1/2 whitespace-nowrap leading-none" style={{ top: `${yShare(tick) * 100}%` }}>
              {tickLabel(tick)}
            </span>
          ))}
        </div>
        <div
          className="relative h-[140px] touch-pan-y"
          onPointerMove={pointAt}
          onPointerDown={pointAt}
          onPointerLeave={(event) => { if (event.pointerType === 'mouse') setHovered(null); }}
        >
          <svg viewBox={`0 0 ${width} ${height}`} className="oc-chart-enter absolute inset-0 h-full w-full overflow-visible" preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((tick) => (
              <line
                key={tick}
                x1={0} x2={width} y1={yShare(tick) * height} y2={yShare(tick) * height}
                stroke="var(--interactive-border)" strokeDasharray={tick === 0 ? undefined : '3 5'} strokeWidth={1} strokeOpacity={tick === 0 && !area ? 1 : 0.7} vectorEffect="non-scaling-stroke"
              />
            ))}
            {area && (
              <>
                <defs>
                  <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor={plotColor(0)} stopOpacity={0.36} />
                    <stop offset="100%" stopColor={plotColor(0)} stopOpacity={0} />
                  </linearGradient>
                </defs>
                {segmentsOf(series[0].values.slice(0, labels.length)).map((segment, segmentIndex) => (
                  <path
                    key={segmentIndex}
                    fill={`url(#${gradientId})`}
                    d={`${path(segment)} L${xShare(segment[segment.length - 1].index) * width},${height} H${xShare(segment[0].index) * width} Z`}
                  />
                ))}
              </>
            )}
            {hovered !== null && (
              <line x1={hoveredShare * width} x2={hoveredShare * width} y1={0} y2={height} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeWidth={1} strokeOpacity={0.6} vectorEffect="non-scaling-stroke" />
            )}
            {series.map((item, seriesIndex) => (
              // Brought forward, a series stays; the others step back. The wide
              // clear stroke under each line is what the pointer finds.
              <g
                key={seriesIndex}
                className="transition-opacity duration-150 motion-reduce:transition-none"
                opacity={dimmedSeries(seriesIndex) ? 0.15 : 1}
                onPointerEnter={area ? undefined : (event) => { if (event.pointerType === 'mouse') focus.rest(seriesIndex); }}
                onPointerLeave={area ? undefined : (event) => { if (event.pointerType === 'mouse') focus.rest(null); }}
              >
                {segmentsOf(item.values.slice(0, labels.length)).map((segment, segmentIndex) => {
                  const line = path(segment);
                  return (
                    <React.Fragment key={segmentIndex}>
                      {!area && <path fill="none" stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke" d={line} />}
                      <path
                        fill="none"
                        stroke={plotColor(seriesIndex)}
                        strokeWidth={2.5}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                        d={line}
                      />
                    </React.Fragment>
                  );
                })}
              </g>
            ))}
          </svg>
          {/* Dots are HTML: in the stretched SVG a circle would turn into an ellipse. A
              point with no neighbour draws no line, so it always gets one. */}
          {series.map((item, seriesIndex) => item.values.slice(0, labels.length).map((point, index) => {
            if (point === null) return null;
            const alone = (item.values[index - 1] ?? null) === null && (item.values[index + 1] ?? null) === null;
            const isEnd = hovered === null && (end?.index ?? labels.length - 1) === index;
            const gapEdge = item.values[index - 1] === null || item.values[index + 1] === null;
            if (!gapEdge && !alone && !isEnd && hovered !== index) return null;
            return (
              <span
                key={`${seriesIndex}-${index}`}
                className={cn(
                  'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full',
                  hovered === index || isEnd ? 'size-2.5 ring-2 ring-[var(--surface-elevated)]' : 'size-1.5',
                )}
                style={{
                  opacity: dimmedSeries(seriesIndex) ? 0.15 : 1,
                  left: `${xShare(index) * 100}%`,
                  top: `${yShare(point) * 100}%`,
                  background: plotColor(seriesIndex),
                }}
              />
            );
          }))}
          {hovered !== null && (
            <div
              className={cn(
                'pointer-events-none absolute top-0 z-10 flex flex-col gap-0.5 rounded-lg border border-[var(--interactive-border)] bg-[var(--surface-elevated)] px-2 py-1.5 typography-meta shadow-md',
                hoveredShare > 0.5 ? '-translate-x-full -ms-2' : 'ms-2',
              )}
              // It opens toward the wider side and never past the plot's edge.
              style={{ left: `${hoveredShare * 100}%`, width: 'max-content', maxWidth: `calc(${Math.max(hoveredShare, 1 - hoveredShare) * 100}% - 0.5rem)` }}
            >
              <span className="font-medium">{labels[hovered]}</span>
              {series.map((item, seriesIndex) => {
                const point = item.values[hovered];
                return (
                  <span key={seriesIndex} className={cn('flex items-center gap-1.5', dimmedSeries(seriesIndex) && 'opacity-40')}>
                    <span className="size-2 shrink-0 rounded-full" style={{ background: plotColor(seriesIndex) }} />
                    {series.length > 1 && <span className="min-w-0 truncate text-muted-foreground">{item.name}</span>}
                    <span className="ms-auto ps-2 tabular-nums">
                      {point === null || point === undefined ? '–' : formatWithUnit(point, value.unit)}
                    </span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <span />
        <div className="relative h-4 typography-meta text-muted-foreground">
          {axisLabels.map(({ label, index }) => {
            const edge = index === 0 ? 'translate-x-0' : index === labels.length - 1 ? '-translate-x-full' : '-translate-x-1/2';
            return <span key={index} className={cn('absolute top-0 whitespace-nowrap', edge)} style={{ left: `${xShare(index) * 100}%` }}>{label}</span>;
          })}
        </div>
      </div>
    </ChartFrame>
  );
}

/**
 * The form an agent waits on, for the nodes drawn in it; null in a reply and on
 * a page that only shows data. Its Tabs step through their tabs with Next, as
 * the question tool does, and the form's own Send, with the note before it,
 * sits on the last tab of the Tabs at `endPath`: the Tabs the form ends with,
 * when it has no buttons of its own.
 */
const WaitingFormContext = React.createContext<{ endPath: BlockPath | null; end: React.ReactNode } | null>(null);

function Tabs({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Tabs, props);
  const waiting = React.useContext(WaitingFormContext);
  const path = React.useContext(PathContext);
  const slot = React.useContext(SlotContext);
  const { t } = useI18n();
  const [active, setActive] = React.useState('0');
  const panel = React.useRef<HTMLDivElement>(null);
  const block = React.useRef<HTMLDivElement>(null);
  // Next takes focus to the tab it opens: on Next, the next Tab key would
  // leave the box, and the last tab replaces Next with the form's Send. The
  // timeline owns the scroll, so it brings the new tab's start into view.
  const stepped = React.useRef(false);
  React.useEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    panel.current?.focus({ preventScroll: true });
    dispatchTabStep(block.current);
  }, [active]);
  if (!value) return null;
  const tabs = value.tabs.flatMap((node) => {
    const tab = blockProps.Tab.safeParse(blockNode.safeParse(node).data?.props);
    return tab.success ? [{ ...tab.data, node }] : [];
  });
  const activeIndex = Number(active) < tabs.length ? Number(active) : 0;
  const current = tabs[activeIndex];
  const next = !waiting || activeIndex >= tabs.length - 1 ? null : (
    <UiButton
      type="button"
      variant="outline"
      className="w-fit"
      onClick={() => {
        stepped.current = true;
        setActive(String(activeIndex + 1));
      }}
    >
      {t('chat.questionCard.next')}
    </UiButton>
  );
  // A tab that ends with buttons of its own takes Next on their line (`noteSlot`
  // finds them); otherwise, buttons in a card or a closed Details included, under its content.
  const run = next && current ? noteSlot(current.node) : null;
  const tabSlot = run?.parent === '' ? { parent: path, index: run.index, element: null, trailing: next } : null;
  const footer = tabSlot ? null : next ?? (waiting?.endPath === path ? waiting.end : null);
  return (
    <div ref={block} className="flex flex-col gap-2">
      <SortableTabsStrip
        items={tabs.map((tab, index) => ({ id: String(index), label: tab.label }))}
        activeId={current ? String(activeIndex) : null}
        onSelect={setActive}
        variant="active-pill"
        layoutMode="scrollable"
        intrinsicWidth
        pillSize="toolbar"
        className="h-7 max-w-full flex-none self-start"
      />
      {/* In a tile, so the tab's content does not run into the reply's text after the block. */}
      {/* It frames what it holds as a card does: a chart or table inside takes no frame of its own. */}
      {/* Drawn with no tab too, so a form's Send placed here is never lost. */}
      {(current || footer) && (
        <div ref={panel} tabIndex={-1} className="oc-box flex flex-col gap-3 outline-none">
          {current && (
            <InCardContext.Provider value>
              <SlotContext.Provider value={tabSlot || slot}><Children nodes={current.children} /></SlotContext.Provider>
            </InCardContext.Provider>
          )}
          {footer}
        </div>
      )}
    </div>
  );
}

/**
 * Options as the question tool draws them: one per line with our Radio or
 * Checkbox, so one or several is told by the control. The row itself gets no
 * fill on hover or when chosen; the control and a heavier label show the choice.
 */
function Choice({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Choice, props);
  const form = React.useContext(FormContext);
  if (!value) return null;
  const current = form.values[value.name];
  const chosen = Array.isArray(current) ? current : current ? [current] : [];
  const toggle = (option: string) => {
    if (form.disabled) return;
    if (!value.multiple) {
      form.setValue(value.name, option);
      return;
    }
    form.setValue(value.name, chosen.includes(option) ? chosen.filter((item) => item !== option) : [...chosen, option]);
  };
  return (
    <div className="flex flex-col gap-0.5">
      {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
      <div className="flex flex-col gap-0.5" role={value.multiple ? 'group' : 'radiogroup'} aria-label={value.label || value.name}>
        {value.options.map((entry) => {
          const { label: option, description } = choiceOption.parse(entry);
          const selected = chosen.includes(option);
          // The control is the focusable part; a click anywhere on the option
          // toggles too, and the control stops its own click from bubbling here.
          return (
            <div
              key={option}
              onClick={() => toggle(option)}
              className={cn('rounded-lg px-2.5 py-2 pointer-coarse:min-h-11', selected && 'bg-interactive-selection',
                form.disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}
            >
              <div className="flex items-center gap-2">
                {value.multiple
                  ? <Checkbox checked={selected} onChange={() => toggle(option)} disabled={form.disabled} ariaLabel={option} />
                  : <Radio checked={selected} onChange={() => toggle(option)} disabled={form.disabled} ariaLabel={option} />}
                <span className={cn('typography-meta min-w-0', selected ? 'font-medium text-interactive-selection-foreground' : 'text-foreground/80')}>{option}</span>
              </div>
              {/* Under the label, as the question tool hangs an option's description. */}
              {description && <div className="typography-micro break-words ps-[22px] text-muted-foreground">{description}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A short text box, as the note on a decision card draws one: the app's own
 * field, a line or two tall. It already takes what the user types as typed
 * and offers emoji on `:`.
 */
function ShortTextarea(props: React.ComponentProps<typeof Textarea>) {
  return <Textarea className="min-h-10" maxLength={4000} {...props} />;
}

function Input({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Input, props);
  const form = React.useContext(FormContext);
  if (!value) return null;
  const current = form.values[value.name];
  const text = Array.isArray(current) ? current.join(', ') : current ?? '';
  const onChange = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => form.setValue(value.name, event.target.value);
  return (
    <label className="flex flex-col gap-1">
      {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
      {value.multiline
        ? <ShortTextarea rows={2} value={text} placeholder={value.placeholder} disabled={form.disabled} onChange={onChange} />
        : <FieldInput value={text} placeholder={value.placeholder} disabled={form.disabled} onChange={onChange} />}
    </label>
  );
}

/** A date as the scheduled task editor asks for one, with the time beside it when the agent wants it. */
function DateInput({ props }: NodeProps) {
  const value = useBlockProps(blockProps.DateInput, props);
  const form = React.useContext(FormContext);
  const { t } = useI18n();
  const { use24Hour } = useCalendarPreferences();
  const current = value ? form.values[value.name] : undefined;
  const text = Array.isArray(current) ? '' : current ?? '';
  const date = text.slice(0, 10);
  // The time waits here until a date is picked, then travels with it.
  const [pendingTime, setPendingTime] = React.useState(DEFAULT_TIME);
  if (!value) return null;
  const time = text.slice(11, 16) || pendingTime;
  const set = (nextDate: string, nextTime: string) => {
    if (!form.disabled) form.setValue(value.name, value.time ? `${nextDate}T${nextTime}` : nextDate);
  };
  return (
    <div className="flex flex-col gap-1">
      {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
      {/* A fieldset disables the time's own inputs and menu with the form. */}
      <fieldset disabled={form.disabled} className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
        <DatePicker
          value={date}
          onChange={(nextDate) => set(nextDate, time)}
          placeholder={t('sessions.scheduledTasks.editor.date.placeholder')}
          ariaLabel={value.label || value.name}
          disabled={form.disabled}
        />
        {value.time && (
          <TimePill
            value={time}
            use24Hour={use24Hour}
            hourAriaLabel={t('sessions.scheduledTasks.editor.time.hourAria')}
            minuteAriaLabel={t('sessions.scheduledTasks.editor.time.minuteAria')}
            periodAriaLabel={t('sessions.scheduledTasks.editor.time.periodAria')}
            amLabel={t('sessions.scheduledTasks.editor.time.period.am')}
            pmLabel={t('sessions.scheduledTasks.editor.time.period.pm')}
            onChange={(nextTime) => {
              setPendingTime(nextTime);
              if (date) set(date, nextTime);
            }}
          />
        )}
      </fieldset>
    </div>
  );
}

/** The voice settings' slider, with the value it stands at beside the label and the range under the track. */
const SLIDER_CLASS = 'h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--interactive-border)] disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[var(--primary-base)] [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-[var(--primary-base)]';

function Slider({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Slider, props);
  const form = React.useContext(FormContext);
  if (!value) return null;
  const stored = Number(form.values[value.name]);
  const position = Number.isFinite(stored) ? stored : sliderStart(value);
  return (
    <label className="flex max-w-md flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-3 typography-meta">
        <span className="font-medium text-foreground">{value.label || value.name}</span>
        <span className="font-semibold tabular-nums text-foreground">{formatWithUnit(position, value.unit)}</span>
      </span>
      <input
        type="range"
        min={value.min}
        max={value.max}
        step={value.step ?? 1}
        value={position}
        disabled={form.disabled}
        onChange={(event) => form.setValue(value.name, event.target.value)}
        className={SLIDER_CLASS}
      />
      <span className="flex justify-between typography-micro tabular-nums text-muted-foreground">
        <span>{formatWithUnit(value.min, value.unit)}</span>
        <span>{formatWithUnit(value.max, value.unit)}</span>
      </span>
    </label>
  );
}

/** A section folded under its title, as Markdown folds `<details>`: a chevron that turns, the content under it. */
function Details({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Details, props);
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();
  if (!value || value.children.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="flex w-fit items-center gap-1 text-start font-medium text-foreground/80 transition-colors hover:text-foreground"
      >
        <Icon name="arrow-right-s" className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90 rtl:-rotate-90')} />
        <Markdown source={value.title} className="oc-ui-block-title" />
      </button>
      {/* Kept mounted while closed, so a field inside keeps what the user typed. */}
      <div id={panelId} hidden={!open} className="flex flex-col gap-3 ps-5">
        <Children nodes={value.children} />
      </div>
    </div>
  );
}

function Button({ props }: NodeProps) {
  const value = useBlockProps(blockProps.Button, props);
  const form = React.useContext(FormContext);
  const cardTitle = React.useContext(CardTitleContext);
  if (!value) return null;
  // A page answers at once, so there its buttons are told apart by value alone.
  const decision = form.folds ? decisionOf(form.titles, cardTitle, value.value) : value.value ?? '';
  const chosen = form.chosen.get(decision) === value.label;
  // A primary button is the agent's pick and stays tinted until the decision
  // has an answer; then only the chosen one is, with a check.
  const recommended = value.variant === 'primary' && !form.chosen.has(decision);
  return (
    <UiButton
      type="button"
      variant={chosen || recommended ? 'default' : 'outline'}
      className="w-fit"
      aria-pressed={chosen}
      disabled={form.disabled}
      onClick={() => form.press(value.label, form.folds ? decision : value.value)}
    >
      {chosen && <Icon name="check" className="size-3.5" />}
      {value.label}
    </UiButton>
  );
}

/** Image options in a block: pressing tiles switches or clears the draft selection until confirmed. */
function ImageChoice({ props }: NodeProps) {
  const value = useBlockProps(blockProps.ImageChoice, props);
  const form = React.useContext(FormContext);
  if (!value) return null;
  const chosen = form.chosen.get(value.name);
  return (
    <div className="flex flex-col gap-2">
      {value.label && <span className="typography-meta font-medium text-foreground">{value.label}</span>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {value.options.map((option: ImageChoiceOption, index: number) => {
          const answer = option.label;
          const active = chosen === answer;
          return (
            <button
              key={`${answer}-${index}`}
              type="button"
              aria-pressed={active}
              title={option.caption || option.label}
              disabled={form.disabled}
              onClick={() => form.selectChoice(answer, value.name)}
              className={cn(
                "flex min-w-0 flex-col overflow-hidden rounded-md border text-start transition-colors",
                active ? "border-primary bg-primary/5 ring-2 ring-primary/40" : "border-border hover:border-primary/60",
                form.disabled && "cursor-not-allowed opacity-60",
              )}
            >
              {option.image ? (
                <img src={option.image} alt={option.caption || option.label} loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full bg-muted object-cover" />
              ) : (
                <span className="flex aspect-video w-full items-center justify-center bg-muted text-xs text-muted-foreground">?</span>
              )}
              <span className="flex items-center justify-between gap-1 px-2 py-1 text-xs font-medium">
                <span className="truncate">{option.caption || option.label}</span>
                {active ? <Icon name="check" className="size-3.5 shrink-0 text-primary" /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const renderers = {
  Stack, Row, Card, Tabs, Details, Text, Badge, Callout, KeyValue, Table, Stat, Progress, Steps, BarChart, LineChart, Choice, ImageChoice, Input,
  DateInput, Slider, Button, Heatmap, Waterfall, Gantt,
} satisfies Partial<Record<BlockName, React.FC<NodeProps>>>;
const drawn = blockName.extract([
  'Stack', 'Row', 'Card', 'Tabs', 'Details', 'Text', 'Badge', 'Callout', 'KeyValue', 'Table', 'Stat', 'Progress', 'Steps', 'BarChart',
  'LineChart', 'Heatmap', 'Waterfall', 'Gantt', 'Choice', 'ImageChoice', 'Input', 'DateInput', 'Slider', 'Button',
]);

function Node({ value }: { value: BlockValue }) {
  const node = blockNode.safeParse(value);
  const name = drawn.safeParse(node.data?.typeName);
  if (!node.success || !name.success) return null;
  const Renderer = renderers[name.data];
  return <Renderer props={node.data.props} />;
}

/**
 * A block that could not be drawn: why, and its source folded away. Unfolded,
 * a long program filled the reply, and the reasons were nowhere.
 */
function NotDrawn({ source, errors, partial = false }: { source: string; errors: string[]; partial?: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();
  // An agent's block outlives the extension that drew it; the parser's wording is for the agent.
  const shown = errors.map((error) => (/Unknown component "[A-Z]/.test(error) ? t('chat.uiBlocks.extensionBlock.unavailable') : error));
  return (
    <div className="flex flex-col gap-1 typography-meta">
      <div className={partial ? 'text-muted-foreground' : 'text-[var(--status-error)]'}>{t(partial ? 'chat.uiBlock.partial' : 'chat.uiBlock.invalid')}</div>
      {[...new Set(shown)].map((error) => <div key={error} className="text-muted-foreground">{error}</div>)}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="flex w-fit items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        <Icon name="arrow-right-s" className={cn('size-4 shrink-0 transition-transform duration-150', open && 'rotate-90 rtl:-rotate-90')} />
        {t('chat.uiBlock.source')}
      </button>
      <pre id={panelId} hidden={!open} dir="ltr"><code>{source}</code></pre>
    </div>
  );
}

/**
 * A block that fails to draw shows why and its source. The next source text clears
 * the failure without remounting a working tree, so a streamed update keeps
 * the user's chosen tab.
 */
class BlockErrorBoundary extends React.Component<
  { source: string; fallback: React.ReactNode; onFailed?: (errors: string[]) => void; children: React.ReactNode },
  { failed: boolean; source: string }
> {
  state = { failed: false, source: this.props.source };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    this.props.onFailed?.([`The chat failed to draw this block: ${error.message}`]);
  }

  static getDerivedStateFromProps(props: { source: string }, state: { source: string }) {
    return props.source !== state.source ? { source: props.source, failed: false } : null;
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** The kit's CSS (badges, boxes, bars) that HTML pages carry in their own document, added to the app's once. */
function addKitStyles() {
  if (document.querySelector('style[data-oc-visual-kit]')) return;
  const style = document.createElement('style');
  style.dataset.ocVisualKit = '';
  style.textContent = KIT_SHARED_CSS;
  document.head.append(style);
}

export function UiBlock({ source, complete, host = noHost, onNotDrawn, actions }: {
  source: string;
  complete: boolean;
  host?: UiBlockHost;
  /** The host's own controls, under the block on every tab: after the form's Send in the same row, or alone when Send sits on the last tab. */
  actions?: React.ReactNode;
  /** Hears why a finished block could not be drawn: the parser's errors, or a drawing failure. */
  onNotDrawn?: (errors: string[]) => void;
}) {
  const { t } = useI18n();
  const { currentTheme } = useThemeSystem();
  // A broken page goes back to the agent, which draws it again, so only a
  // reply, which has no such second try, draws what it can.
  const salvage = host.kind === 'reply';
  const parsed = React.useMemo(() => parseUiBlock(source, complete, salvage), [source, complete, salvage]);
  // The kit's variables (series colours, tones) land on the block's root before paint, and follow a theme switch.
  const blockRef = React.useRef<HTMLDivElement>(null);
  React.useInsertionEffect(addKitStyles, []);
  React.useLayoutEffect(() => {
    const element = blockRef.current;
    if (!element) return;
    for (const [name, color] of Object.entries(kitVariables(currentTheme))) element.style.setProperty(name, color);
  }, [currentTheme, parsed.kind]);
  const notDrawnErrors = parsed.kind === 'invalid' ? parsed.errors : null;
  React.useEffect(() => {
    if (notDrawnErrors) onNotDrawn?.(notDrawnErrors);
  }, [notDrawnErrors, onNotDrawn]);
  const root = parsed.kind === 'ready' ? parsed.root : null;
  const imageChoices = React.useMemo<ImageChoiceCatalog>(() => (root ? blockImageChoices(root) : new Map()), [root]);
  const [values, setValues] = React.useState<Record<string, UiBlockFieldValue>>(() => host.answered?.values ?? {});
  const [chosen, setChosen] = React.useState<Chosen>(() => chosenFrom(host, imageChoices));
  const [notes, setNotes] = React.useState<Notes>(() => notesFrom(host));
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(host.answered !== null);
  const [failed, setFailed] = React.useState(false);
  const pageNote = (answer: UiBlockHost['answered']) => (answer && 'note' in answer ? answer.note ?? '' : '');
  const [note, setNote] = React.useState(() => pageNote(host.answered));
  const [noteOpen, setNoteOpen] = React.useState(() => pageNote(host.answered) !== '');
  // An answer stored after this block mounted (given on another device, or
  // read back after a reload) shows here too and freezes the block.
  const [shownAnswer, setShownAnswer] = React.useState(host.answered);
  if (host.answered !== shownAnswer) {
    setShownAnswer(host.answered);
    if (host.answered) {
      setValues(host.answered.values);
      setChosen(chosenFrom(host, imageChoices));
      setNotes(notesFrom(host));
      setNote(pageNote(host.answered));
      setNoteOpen(pageNote(host.answered) !== '');
      setSent(true);
    }
  }
  const fields = React.useMemo(() => (root && complete ? blockFields(root) : []), [root, complete]);
  const imageChoiceFields = React.useMemo(() => (root && complete ? blockImageChoiceFields(root) : []), [root, complete]);
  const decisions = React.useMemo(() => (root ? blockDecisions(root) : []), [root]);
  const hasImageChoice = imageChoices.size > 0;
  const titles = React.useMemo(() => (root ? decisionTitles(root) : new Set<string>()), [root]);
  // A field the agent prefilled (a date, a slider's start) answers with that until the user changes it.
  const answerValues = React.useMemo<Record<string, UiBlockFieldValue>>(() => ({
    ...Object.fromEntries(fields.flatMap((field) => (field.initial === undefined ? [] : [[field.name, field.initial]]))),
    ...values,
  }), [fields, values]);
  const disabled = !host.submit || !complete || sending || sent;

  // State arrives a render late, and a frame can answer twice within one.
  // Taken until a send fails: an answered block stays answered.
  const delivering = React.useRef(false);
  const deliver = React.useCallback((send: () => Promise<void>) => {
    if (delivering.current) return Promise.resolve(false);
    delivering.current = true;
    setSending(true);
    setFailed(false);
    return send().then(() => {
      setSent(true);
      return true;
    }, () => {
      delivering.current = false;
      setFailed(true);
      return false;
    }).finally(() => setSending(false));
  }, []);
  const replyAnswer = React.useCallback((choices: Chosen) => {
    const answer: UiBlockReplyAnswerData = {
      picks: [],
      values: answerValues,
      skipped: [],
    };
    // A note written on a card answers it even when no button was pressed.
    for (const decision of decisions) {
      const pick: UiBlockReplyAnswerData['picks'][number] = {};
      const button = choices.get(decision);
      const decisionNote = notes.get(decision)?.trim();
      if (button) pick.button = button;
      if (decision) pick.value = decision;
      if (decisionNote) pick.note = decisionNote;
      if (pick.button || pick.note) answer.picks.push(pick);
      else answer.skipped.push(decision);
    }
    return answer;
  }, [decisions, answerValues, notes]);
  const sendReply = React.useCallback((choices: Chosen) => {
    if (host.kind !== 'reply' || !host.submit) return;
    const { submit } = host;
    const answer = replyAnswer(choices);
    void deliver(() => submit(answer, describeUiBlockReplyAnswer(fields, answer)));
  }, [host, replyAnswer, fields, deliver]);

  const pageAnswerValues = React.useCallback((currentChosen: Chosen): UiBlockAnswerData['values'] => {
    if (!hasImageChoice) return answerValues;
    const staged: UiBlockAnswerData['values'] = { ...answerValues };
    for (const name of imageChoices.keys()) {
      const picked = currentChosen.get(name);
      if (picked) staged[name] = picked;
    }
    return staged;
  }, [answerValues, hasImageChoice, imageChoices]);
  const pageSummaryFields = React.useMemo(
    () => [...fields, ...imageChoiceFields.filter((field) => !fields.some((known) => known.name === field.name))],
    [fields, imageChoiceFields],
  );
  const pageButtonDecisionCount = React.useMemo(
    () => decisions.filter((decision) => !imageChoices.has(decision)).length,
    [decisions, imageChoices],
  );

  const form = React.useMemo<FormState>(() => ({
    values: answerValues,
    disabled,
    chosen,
    folds: host.kind === 'reply',
    titles,
    notes,
    setValue: (name, value) => setValues((previous) => ({ ...previous, [name]: value })),
    setNote: (decision, text) => setNotes((previous) => new Map(previous).set(decision, text)),
    answerWithNote: (decision) => {
      if (disabled) return;
      const next = new Map(chosen).set(decision, null);
      setChosen(next);
      if (!hasImageChoice && decisions.every((item) => next.has(item))) sendReply(next);
    },
    reopen: (decision) => {
      if (disabled) return;
      const next = new Map(chosen);
      next.delete(decision);
      setChosen(next);
    },
    selectChoice: (button, decision) => {
      if (disabled) return;
      const next = new Map(chosen);
      if (next.get(decision) === button) next.delete(decision);
      else next.set(decision, button);
      setChosen(next);
    },
    press: (button, value) => {
      if (disabled) return;
      const decision = value ?? '';
      if (host.kind === 'page') {
        if (!host.submit) return;
        const { submit } = host;
        const trimmedNote = note.trim();
        const nextChosen = new Map(chosen);
        nextChosen.set(decision, button);
        const valuesForPage = pageAnswerValues(nextChosen);
        const data: UiBlockAnswerData = { button, values: valuesForPage };
        if (value) data.value = value;
        if (trimmedNote) data.note = trimmedNote;
        setChosen(nextChosen);
        // The form's own Send, or a lone button that only sends the fields, stays out of the summary.
        void deliver(() => submit({ summary: describeUiBlockAnswer(pageSummaryFields, data, t('chat.uiBlock.note.label'), pageAnswerNamesButton(pageButtonDecisionCount, pageSummaryFields.length)), data }));
        return;
      }
      // A press chooses; pressing the chosen button again clears the choice.
      const next = new Map(chosen);
      if (next.get(decision) === button) next.delete(decision);
      else next.set(decision, button);
      setChosen(next);
      if (!hasImageChoice && decisions.every((item) => next.has(item))) sendReply(next);
    },
  }), [answerValues, disabled, chosen, titles, notes, host, pageAnswerValues, pageSummaryFields, pageButtonDecisionCount, decisions, hasImageChoice, deliver, sendReply, note, t]);
  // Sending what is chosen so far, or again after a failed send.
  // Every waiting form lets the user qualify their answer, whether or not the
  // agent thought to ask: "this option, and also ...". It sits before the
  // form's last buttons, so it is written before one of them is pressed.
  const shownNote = note;
  const showNote = host.kind === 'page' && Boolean(host.submit || shownNote);
  const slotPlace = React.useMemo(() => (root && showNote ? noteSlot(root) : null), [root, showNote]);
  // The form's own fields are compact, so its note is too.
  const noteElement = !showNote ? null : noteOpen ? (
    <ShortTextarea
      value={shownNote}
      placeholder={t('chat.uiBlock.note.placeholder')}
      aria-label={t('chat.uiBlock.note.label')}
      disabled={disabled}
      onChange={(event) => setNote(event.target.value)}
      rows={2}
      autoFocus={!sent}
      maxLength={4000}
    />
  ) : !disabled ? <NoteToggle onOpen={() => setNoteOpen(true)} /> : null;
  const slot = slotPlace && noteElement ? { ...slotPlace, element: noteElement } : null;
  const allImagesChosen = hasImageChoice && [...imageChoices.keys()].every((name) => Boolean(chosen.get(name)));
  const selectedImageSummary = React.useMemo(() => {
    if (!hasImageChoice) return '';
    const captions: string[] = [];
    for (const [name, options] of imageChoices) {
      const picked = chosen.get(name);
      if (picked) captions.push(options.get(picked) ?? picked);
    }
    return captions.join(' · ');
  }, [chosen, hasImageChoice, imageChoices]);
  const canSendChosen = host.kind === 'reply' && !sent && chosen.size > 0
    && (hasImageChoice ? !allImagesChosen : (chosen.size < decisions.length || failed));
  // Only a press answers a page, so a waiting form the agent gave no button
  // gets one; without it the user could not answer at all. A frame that
  // answers is that press already, unless the user wrote a note and no press.
  const sendButton = host.kind === 'page' && complete && decisions.length === 0 && Boolean(host.submit || sent)
    ? { label: host.answered?.button ?? t('chat.uiBlock.send'), variant: 'primary' }
    : null;
  const pageImageOnly = host.kind === 'page' && complete && hasImageChoice && decisions.length === imageChoices.size && Boolean(host.submit || sent);
  const submitPageImageChoice = () => {
    if (host.kind !== 'page' || !host.submit) return;
    const pickedEntries = [...imageChoices.keys()].flatMap((name) => {
      const picked = chosen.get(name);
      return picked ? [[name, picked] as const] : [];
    });
    if (pickedEntries.length === 0) return;
    const [firstDecision, firstPicked] = pickedEntries[0];
    const { submit } = host;
    const trimmedNote = note.trim();
    const data: UiBlockAnswerData = { button: firstPicked, value: firstDecision, values: pageAnswerValues(chosen) };
    if (trimmedNote) data.note = trimmedNote;
    const summaryFields = pageSummaryFields.filter((field) => field.name !== firstDecision || fields.some((known) => known.name === field.name));
    void deliver(() => submit({
      summary: describeUiBlockAnswer(summaryFields, data, t('chat.uiBlock.note.label'), true),
      data,
    }));
  };
  // Fields and image choices in a reply answer through an explicit confirm press.
  const replyForm = host.kind === 'reply' && complete && decisions.length === 0 && fields.length > 0 && Boolean(host.submit || sent);
  const imageReplyForm = host.kind === 'reply' && complete && hasImageChoice && Boolean(host.submit || sent);
  const hasValue = Object.values(answerValues).some((value) => (Array.isArray(value) ? value.length > 0 : value.trim() !== ''));
  const fallback = <NotDrawn source={source} errors={notDrawnErrors ?? []} />;
  // A form that ends with Tabs sends from their last tab, where Next stood on the
  // others. A frame's Send comes with the first letter of its note, and moving
  // the note there would take the field away mid-word, so a frame's form stays
  // under the block.
  const rootChildren = blockProps.Stack.safeParse(blockNode.safeParse(root).data?.props).data?.children ?? [];
  const endsWithTabs = blockNode.safeParse(rootChildren.at(-1)).data?.typeName === 'Tabs';
  const sendInTabs = sendButton !== null && endsWithTabs;
  const sendBelow = sendInTabs ? null : sendButton;
  // A page that only shows data keeps its Tabs as they are.
  const waitingForm = host.kind === 'page' && Boolean(host.submit || sent)
    ? {
        endPath: sendInTabs ? blockPath('', rootChildren.length - 1) : null,
        end: sendInTabs ? <div className="flex flex-col gap-2">{noteElement}<Button props={sendButton} /></div> : null,
      }
    : null;
  if (parsed.kind === 'invalid') return fallback;
  if (parsed.kind === 'empty') return null;
  // A block that fails to draw falls back to its source; the rest of the reply stays.
  return (
    <div ref={blockRef} data-oc-ui-block="" className="oc-ui-block my-3">
      <BlockErrorBoundary source={source} fallback={fallback} onFailed={onNotDrawn}>
        <FormContext.Provider value={form}>
          <SlotContext.Provider value={slot}>
              <WaitingFormContext.Provider value={waitingForm}>
                <Node value={parsed.root} />
              </WaitingFormContext.Provider>
          </SlotContext.Provider>
        </FormContext.Provider>
      </BlockErrorBoundary>
      {showNote && !slot && noteElement && !sendInTabs ? <div className="mt-2">{noteElement}</div> : null}
      {sendBelow || actions ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {sendBelow ? (
            <FormContext.Provider value={form}>
              <Button props={sendBelow} />
            </FormContext.Provider>
          ) : null}
          {/* Nothing else is sent while the form's answer is on its way. */}
          {actions ? <fieldset disabled={disabled} className="contents">{actions}</fieldset> : null}
        </div>
      ) : null}
      {/* The button is the reply's whole answer, so once sent it goes away
          and the Sent line stays alone. */}
      {(replyForm || imageReplyForm || pageImageOnly) && !sent ? (
        <div className="mt-2 flex flex-wrap items-center gap-2.5">
          <UiButton
            type="button"
            className="w-fit"
            disabled={disabled || (hasImageChoice ? !allImagesChosen : !hasValue)}
            onClick={() => (pageImageOnly ? submitPageImageChoice() : sendReply(chosen))}
          >
            {t(hasImageChoice ? 'chat.uiBlock.confirmChoice' : 'chat.uiBlock.send')}
          </UiButton>
          {hasImageChoice && selectedImageSummary ? (
            <span className="typography-meta text-muted-foreground">
              {t('chat.uiBlock.selectedChoice', { choice: selectedImageSummary })}
            </span>
          ) : null}
        </div>
      ) : null}
      {/* A block that sends keeps one line for what happened, so the reply does not jump. */}
      {replyForm || imageReplyForm || (decisions.length > 0 && host.kind === 'reply' && (host.submit || sent)) ? (
        <div className="mt-1 flex min-h-6 items-center gap-2 typography-meta text-muted-foreground" aria-live="polite" data-export-ignore>
          {/* Cleared fields leave a form nothing to retry; a press or a frame can always try again. */}
          {failed && (hasImageChoice ? chosen.size > 0 : (!replyForm || hasValue)) ? <span className="text-[var(--status-error)]">{t('chat.uiBlock.sendFailed')}</span>
            : sent ? <span>{t('chat.uiBlock.sent')}</span>
              : chosen.size > 0 && decisions.length > 1 && (!hasImageChoice || !allImagesChosen)
                ? <span>{t('chat.uiBlock.chosenCount', { count: chosen.size, total: decisions.length })}</span>
                : null}
          {canSendChosen ? (
            <UiButton type="button" variant="ghost" size="xs" className="text-foreground/80 hover:bg-transparent hover:text-foreground" disabled={disabled} onClick={() => sendReply(chosen)}>
              {t('chat.uiBlock.sendChosen')}
            </UiButton>
          ) : null}
        </div>
      ) : null}
      {parsed.dropped.length > 0 ? <div className="mt-2"><NotDrawn source={source} errors={parsed.dropped} partial /></div> : null}
    </div>
  );
}
