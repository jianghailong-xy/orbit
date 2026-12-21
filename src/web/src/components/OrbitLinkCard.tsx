import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  BookOutlined,
  BorderOutlined,
  CheckSquareOutlined,
  ClockCircleOutlined,
  CloseSquareOutlined,
  DownOutlined,
  FolderOutlined,
  LoadingOutlined,
  MinusSquareOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  RightOutlined,
  MessageOutlined,
  ProjectOutlined,
  UnorderedListOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import type { Components } from 'react-markdown';
import { keepPreviousData, useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import {
  LINK_PREVIEW_MAX_REFS,
  type LinkPreview,
  type LinkPreviewList,
  type LinkPreviewProject,
  type LinkPreviewRef,
  type LinkPreviewSession,
  type LinkPreviewTask,
  type LinkPreviewWiki,
} from '@orbit/shared';
import { api } from '../api';
import { linkPreviewsQuery } from '../lib/queries';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import { RETRY_ENTRY_LABEL, RUN_ENTRY_LABEL } from '../lib/taskRunHandoff';
import { refreshTaskScheduleViews } from '../lib/taskSchedule';
import { useToast } from '../lib/toast';
import { reportTaskRunConflict } from './TaskRunHandoffNotice';
import { Button } from './ui/Button';
import { sessionCardHref } from '../lib/transcriptDeepLink';
import {
  canonicalId,
  linkKey,
  pathLabel,
  publicId,
  targetHref,
  ORBIT_LINK_CARD_TAG,
  ORBIT_LINK_GROUP_TAG,
  ORBIT_LINK_KINDS,
  writtenId,
  type OrbitLinkKind,
  type OrbitLinkRef,
} from '../lib/orbitLink';
import { wikiAnchorLabel, wikiAnchorMark, wikiKindWord, WIKI_NO_LONGER_PUSHED } from '../lib/wiki';
import { sessionRunStateOf, type SessionRunState, type SessionStateSource } from '../lib/sessionState';
import { WikiAnchorMark, WikiTrustBadge } from './WikiMarks';
import { taskStatusLabel } from './TaskStatusPill';
import { sessionDisplayState, sessionMarks } from '../lib/sessionDisplay';
import { SessionMarkChips } from './SessionStateDisplay';
import { relTime } from './Transcript';
import { Tooltip } from './ui/Tooltip';

/**
 * What an Orbit link card says, from the preview the server sent for it.
 *
 * One skeleton, four contents: the type's icon and name, a title, then one or two lines of status.
 * Every word here is one this app already says somewhere — the task pill is the tasks panel's
 * `TaskStatusPill`, a session's status is the conversation header's own word (`statusLabel`, handed
 * in by the session view below; a failure says its error, as its glyph and the native card do), and
 * the progress line is the tasks page's — so a card and the page it leads to cannot describe the
 * same object in two vocabularies. OrbitKit draws the same four cards; `OrbitLinkCopy` is the list
 * of sentences it is checked against, which is why every one of them is an exported constant rather
 * than a literal in the middle of a builder
 * (`src/macos/OrbitKit/Tests/OrbitKitTests/OrbitLinkCopyParityTests.swift`).
 *
 * Cards are drawn only inside a session view: `OrbitLinkCardsProvider` is what a conversation page
 * mounts, and `MD` asks for that provider before it will split a paragraph. The shared page and the
 * exported file have none, so a link there stays the link it is today and no card data is requested
 * — `OrbitLinkCard.test.tsx`'s two negative cases are exactly that.
 */

// MARK: - every sentence a card can say, in one place

/** The two states a card can be in before (or instead of) showing an object. */
export const ORBIT_LINK_NOT_AVAILABLE = 'Not available';
export const ORBIT_LINK_UNAVAILABLE_REASON = 'Deleted, or not in this account.';

/** What parts two facts on one line. */
export const ORBIT_LINK_SEPARATOR = ' · ';

/** A task's owner, when it has none — the list row's own word. */
export const ORBIT_LINK_UNASSIGNED = 'Unassigned';
/** A task nothing has ever run. */
export const ORBIT_LINK_NEVER_RUN = 'never run';

/** A wiki entry filed under nothing. Not a warning: plenty of notes are true everywhere. */
export const ORBIT_LINK_NO_ANCHOR = 'No anchor';

/** The badge on a session that coordinates a project, and the head of a project card's foot. */
export const ORBIT_LINK_COORDINATOR = 'Coordinator';

/** The progress line's labels, the tasks page's own. */
export const ORBIT_LINK_DONE_LABEL = 'Done';
export const ORBIT_LINK_OPEN_LABEL = 'Open';
export const ORBIT_LINK_RUNNING_LABEL = 'Running';
export const ORBIT_LINK_QUEUED_LABEL = 'Queued';
export const ORBIT_LINK_FAILED_LABEL = 'Failed';
/** A project with no tasks in it, in place of a progress line of zeros. */
export const ORBIT_LINK_NO_TASKS = 'No tasks yet';

/** The type name on the card's first row. */
export const ORBIT_LINK_TYPE_NAMES: Record<OrbitLinkKind, string> = {
  task: 'Task',
  session: 'Session',
  project: 'Project',
  list: 'Task list',
  wiki: 'Wiki',
};

/**
 * The card's first row: the type's name, and for a wiki entry the kind it is.
 *
 * "Wiki · Principle" rather than "Wiki" alone, because the entry's kind is what the note IS — the
 * push block's own lines open the same way (`[Principle] …`), and a card that said only "Wiki" would
 * make a reader open it to learn whether they are looking at a rule or a war story. The kind's word
 * is `lib/wiki`'s, so the card and the Wiki pages cannot name one kind two ways.
 */
export function orbitLinkTypeName(kind: OrbitLinkKind, entryKind: string | undefined): string {
  if (kind !== 'wiki') return ORBIT_LINK_TYPE_NAMES[kind];
  const entry = entryKind ? wikiKindWord(entryKind) : '';
  return entry === '' ? ORBIT_LINK_TYPE_NAMES.wiki : `${ORBIT_LINK_TYPE_NAMES.wiki}${ORBIT_LINK_SEPARATOR}${entry}`;
}

/** Groups thousands the way the app's other counts do (`27,468`). */
export function orbitLinkNumber(value: number): string {
  return value.toLocaleString('en-US');
}

/** `Done 7 / 8 · Open 1 · Failed 1` — the tasks page's progress line, the same parts in the same
 *  order and left out at the same counts (a Running or Failed nobody has is noise). */
export function orbitLinkProgressLine(counts: {
  done: number;
  total: number;
  open: number;
  running?: number;
  queued?: number;
  failed?: number;
}): string {
  const parts = [
    `${ORBIT_LINK_DONE_LABEL} ${orbitLinkNumber(counts.done)} / ${orbitLinkNumber(counts.total)}`,
    `${ORBIT_LINK_OPEN_LABEL} ${orbitLinkNumber(counts.open)}`,
  ];
  if (counts.running) parts.push(`${ORBIT_LINK_RUNNING_LABEL} ${orbitLinkNumber(counts.running)}`);
  if (counts.queued) parts.push(`${ORBIT_LINK_QUEUED_LABEL} ${orbitLinkNumber(counts.queued)}`);
  if (counts.failed) parts.push(`${ORBIT_LINK_FAILED_LABEL} ${orbitLinkNumber(counts.failed)}`);
  return parts.join(ORBIT_LINK_SEPARATOR);
}

/** Ready work exists and nothing is picking it up — the project page's own sentence. */
export function orbitLinkStalled(ready: number): string {
  const noun = ready === 1 ? 'task is' : 'tasks are';
  return `${orbitLinkNumber(ready)} ${noun} ready, but nothing is running.`;
}

/** `2 runs` — a task's runs, and `never run` for a task nothing has run. */
export function orbitLinkRuns(count: number): string {
  if (count === 0) return ORBIT_LINK_NEVER_RUN;
  return count === 1 ? '1 run' : `${orbitLinkNumber(count)} runs`;
}

/** `93 turns`. */
export function orbitLinkTurns(count: number): string {
  return count === 1 ? '1 turn' : `${orbitLinkNumber(count)} turns`;
}

/** `last Succeeded, 93 turns` — how the newest run of a task came out, in the words its own glyph
 *  already uses. */
export function orbitLinkLastRun(word: string, turns: number): string {
  return turns > 0 ? `last ${word}, ${orbitLinkTurns(turns)}` : `last ${word}`;
}

// MARK: - the card

const KIND_ICONS: Record<OrbitLinkKind, ReactNode> = {
  task: <CheckSquareOutlined />,
  session: <MessageOutlined />,
  project: <ProjectOutlined />,
  list: <UnorderedListOutlined />,
  // A closed book, which is the drawer row's glyph too (`WikiMarks` draws the entry's own kind
  // inside the card, so the tile is the wiki rather than the kind).
  wiki: <BookOutlined />,
};

/** One secondary line: what it says, and what it wears. */
interface CardLine {
  text: string;
  glyph?: ReactNode;
  /** A chip in front of the text — the Coordinator badge, and nothing else so far. */
  badge?: string;
  isWarning?: boolean;
}

/** One bar of the card's meter. What each role's colour is is the stylesheet's business. */
type MeterSegment = { role: 'done' | 'ready' | 'failed'; fraction: number };

/** The line under a project card's meter: where the project is coordinated, and how long ago. */
interface CardFoot {
  text: string;
  time: string | null;
}

/**
 * Colour, not vocabulary: the word itself is the conversation page's (`stateWord` below, which is
 * `WorkspaceView`'s `statusLabel`). The five tones are the ones the session list's glyph already
 * uses — brand = working, warning = waiting on you, success = the run reported success, error = a
 * real failure, neutral = a terminal state nobody is waiting on.
 */
function stateTone(state: SessionRunState): 'live' | 'attention' | 'done' | 'failed' | 'idle' {
  if (state === 'RUNNING') return 'live';
  if (state === 'AWAITING_INPUT') return 'attention';
  if (state === 'SUCCEEDED') return 'done';
  if (state === 'FAILED') return 'failed';
  return 'idle';
}

/** Done green, ready orange, failed red, over the whole — the project page's meter. A lane nothing
 *  is in draws no segment at all rather than a zero-width one. */
function meterSegments(done: number, ready: number, failed: number, total: number): MeterSegment[] {
  if (total <= 0) return [];
  const lanes: Array<[MeterSegment['role'], number]> = [
    ['done', done],
    ['ready', ready],
    ['failed', failed],
  ];
  return lanes
    .filter(([, count]) => count > 0)
    .map(([role, count]) => ({ role, fraction: count / total }));
}

/** A card's title, or the id the link wrote when the server sent none: a card with a blank title
 *  row reads as broken, and the id is at least true. */
function cardTitle(sent: string | undefined | null, link: OrbitLinkRef): string {
  return typeof sent === 'string' && sent.trim() !== '' ? sent : writtenId(link);
}

/** The last time anything happened to an object, for the card's relative time. */
function lastActivity(at: Array<string | null | undefined>): string | null {
  for (const candidate of at) if (candidate) return candidate;
  return null;
}

/** `4 tasks` — the count in a task list's header. */
export function orbitLinkTaskCount(count: number): string {
  return count === 1 ? '1 task' : `${orbitLinkNumber(count)} tasks`;
}

/** A task's state as a row draws it: the task list's own word, a tone, and the glyph that carries it. */
function taskState(task: LinkPreviewTask): { word: string; tone: 'live' | 'done' | 'failed' | 'idle'; glyph: ReactNode } {
  const word = taskStatusLabel(task.status, task.running, task.queued);
  if (task.running) return { word, tone: 'live', glyph: <LoadingOutlined /> };
  if (task.queued) return { word, tone: 'idle', glyph: <ClockCircleOutlined /> };
  if (task.status === 'DONE') return { word, tone: 'done', glyph: <CheckSquareOutlined /> };
  if (task.status === 'FAILED') return { word, tone: 'failed', glyph: <CloseSquareOutlined /> };
  if (task.status === 'CANCELLED') return { word, tone: 'idle', glyph: <MinusSquareOutlined /> };
  if (task.status === 'IN_PROGRESS') return { word, tone: 'live', glyph: <BorderOutlined /> };
  return { word, tone: 'idle', glyph: <BorderOutlined /> };
}

/** `run 1` — the active run's ordinal while a task is running, avoiding "1 run · last Running". */
function orbitLinkActiveRun(count: number): string {
  return count > 0 ? `run ${orbitLinkNumber(count)}` : '1 run';
}

/** `orbit-ws01 · run 1 · 4 turns` / `orbit · 2 runs · 93 turns` / `orbit · 1 run · merge check red`:
 *  who has the task and how its runs went, without repeating the card's own live state word. */
function taskFactsParts(
  task: LinkPreviewTask,
  stateWord: (row: SessionStateSource) => string,
): { lead: string; rest: string[]; failureReason?: string } {
  const lead = task.assignee?.name ?? ORBIT_LINK_UNASSIGNED;
  if (task.running) {
    const rest = [orbitLinkActiveRun(task.runs)];
    if (task.lastRun && task.lastRun.numTurns > 0) {
      rest.push(orbitLinkTurns(task.lastRun.numTurns));
    }
    return { lead, rest };
  }
  const rest = [orbitLinkRuns(task.runs)];
  if (task.lastRun) {
    // The newest run's own word, from the same vocabulary the conversation header uses.
    const word = stateWord(task.lastRun);
    const trimmed = word.trim();
    if (task.status === 'DONE' && /^(finished|succeeded|done|idle)$/i.test(trimmed)) {
      if (task.lastRun.numTurns > 0) rest.push(orbitLinkTurns(task.lastRun.numTurns));
    } else if (task.status === 'FAILED') {
      const genericFailed = trimmed === '' || trimmed.toLowerCase() === ORBIT_LINK_FAILED_LABEL.toLowerCase();
      if (task.lastRun.numTurns > 0) rest.push(orbitLinkTurns(task.lastRun.numTurns));
      if (!genericFailed) return { lead, rest, failureReason: trimmed };
    } else {
      rest.push(orbitLinkLastRun(word, task.lastRun.numTurns));
    }
  }
  return { lead, rest };
}

/** `orbit · 2 runs · 93 turns`: who has the task and how its runs went. */
function taskFacts(task: LinkPreviewTask, stateWord: (row: SessionStateSource) => string): string {
  const { lead, rest, failureReason } = taskFactsParts(task, stateWord);
  return [lead, ...rest, failureReason].filter(Boolean).join(ORBIT_LINK_SEPARATOR);
}

/** State glyph for a session display icon (from `lib/sessionDisplay`). */
function displayIconGlyph(icon: 'clock' | 'spinner' | 'message'): ReactNode {
  if (icon === 'spinner') return <LoadingOutlined />;
  if (icon === 'clock') return <ClockCircleOutlined />;
  return <MessageOutlined />;
}

/** State glyph for a legacy session tone in a compact create-project header. */
function sessionStateGlyph(state: SessionRunState): ReactNode {
  if (state === 'RUNNING') return <LoadingOutlined />;
  if (state === 'AWAITING_INPUT') return <WarningOutlined />;
  if (state === 'SUCCEEDED') return <CheckSquareOutlined />;
  if (state === 'FAILED') return <CloseSquareOutlined />;
  return <ProjectOutlined />;
}

/** When anything last happened to a task, relative. */
function taskTime(task: LinkPreviewTask): string | null {
  const at = lastActivity([task.lastRun?.endedAt, task.updatedAt]);
  return at ? relTime(at) : null;
}

/** Whether a press of Run would start the task now: the server's own `runnable` (the task list's
 *  predicate) and nothing already carrying it — the Tasks list's row rule (`canStartTask`). An older
 *  server sends no `runnable`, and gets no button. */
function taskStartable(task: LinkPreviewTask): boolean {
  return task.runnable === true && !task.running && !task.queued && task.status !== 'DONE';
}

/**
 * The Tasks list's row action, on a card: Run, or Retry for a task that failed — the same request the
 * list and the task panel send, named by the press that made it. Once the run is accepted the task's
 * views and every card are read again, so the row turns Running rather than offering a second run.
 */
function TaskRunButton({ link, task }: { link: OrbitLinkRef; task: LinkPreviewTask }) {
  const qc = useQueryClient();
  const message = useToast();
  const id = publicId(link.target);
  const run = useMutation({
    ...runRequestResend,
    mutationFn: ({ triggerId }: { triggerId: string }) =>
      api(`/tasks/${id}/execute`, { method: 'POST', body: { triggerId } }),
    onSuccess: async () => {
      message.success('Run started');
      await Promise.all([
        refreshTaskScheduleViews(qc, id, task.project?.id ?? null),
        qc.invalidateQueries({ queryKey: LINK_PREVIEWS_KEY }),
      ]);
    },
    onError: (e: Error) => reportTaskRunConflict(message, e),
  });
  const retry = task.status === 'FAILED';
  return (
    <Button
      size="small"
      variant="text"
      className="olc-run"
      icon={retry ? <ReloadOutlined /> : <PlayCircleOutlined />}
      loading={run.isPending}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        run.mutate({ triggerId: newRunRequestToken() });
      }}
    >
      {retry ? RETRY_ENTRY_LABEL : RUN_ENTRY_LABEL}
    </Button>
  );
}

/** The title as a one-line link, its full text on hover when the line cuts it off. */
function RowTitle({ title, href }: { title: string; href: string | null }) {
  return (
    <Tooltip content={title} truncatedOnly>
      <span className="olc-title">{href !== null ? <Link to={href}>{title}</Link> : <span>{title}</span>}</span>
    </Tooltip>
  );
}

/**
 * One card. Pure: everything it draws comes from its props, so the four contents and the two states
 * with nothing to show are each one render in `OrbitLinkCard.test.tsx`.
 *
 * The title is the link to the object's own page, in every state: the reference a card replaced was
 * one, and for an object the server would not describe a page saying "not found" is a truer answer
 * than a title that cannot be pressed.
 */
export function OrbitLinkCard({
  link,
  preview,
  host,
  stateWord,
  compact = false,
}: {
  link: OrbitLinkRef;
  /** The server's answer for this link; undefined while it is still being read. */
  preview?: LinkPreview;
  host: string;
  /** A project in the task card's two lines, as under a "Create project" row
   *  (docs/mocks/task-create-card, A). Tasks are always two lines. */
  compact?: boolean;
  /** The conversation page's own word for a row's state (`WorkspaceView.statusLabel`). */
  stateWord: (row: SessionStateSource) => string;
}) {
  const kind = link.target.kind;
  const answer:
    | LinkPreviewTask
    | LinkPreviewSession
    | LinkPreviewProject
    | LinkPreviewList
    | LinkPreviewWiki
    | undefined =
    preview?.state === 'ok'
      ? preview.kind === 'task'
        ? preview.task
        : preview.kind === 'session'
          ? preview.session
          : preview.kind === 'project'
            ? preview.project
            : preview.kind === 'wiki'
              ? preview.wiki
              : preview.list
      : undefined;
  // An `ok` answer missing the payload it promised draws the unavailable card rather than a
  // half-drawn one: the server did not describe the object, so there is nothing to describe.
  const state = preview === undefined ? 'loading' : answer === undefined ? 'unavailable' : 'ready';
  // Where the title leads. A wiki entry's page is `/wiki/<space>/e/<id>` — both halves, and only
  // the server knows the space — so an entry it would not describe has no page to offer.
  const page = targetHref(link.target, state === 'ready' && kind === 'wiki' ? (answer as LinkPreviewWiki) : undefined);
  // A pasted session URL that named one record of it (`?at=`) leads to that record.
  const href = page !== null && kind === 'session' && link.source.kind === 'url'
    ? sessionCardHref(page, link.source.url)
    : page;

  const lines: CardLine[] = [];
  let title: string | null = null;
  let headRight: ReactNode = null;
  let meter: MeterSegment[] = [];
  let foot: CardFoot | null = null;

  if (state === 'unavailable') {
    title = ORBIT_LINK_NOT_AVAILABLE;
    lines.push({ text: ORBIT_LINK_UNAVAILABLE_REASON });
  } else if (state === 'ready' && kind === 'task') {
    // Two lines (docs/mocks/task-link-card/board.png, A): the state's glyph stands where the type's
    // name was, the title is one line, and the project leads the facts under it.
    const task = answer as LinkPreviewTask;
    const shown = taskState(task);
    const time = taskTime(task);
    const facts = [task.project?.title || null, taskFacts(task, stateWord), time].filter(Boolean);
    return (
      <div className="orbit-link-card is-ready is-compact" data-kind={kind} data-state={state}>
        <div className="olc-row">
          <span className={`olc-glyph is-${shown.tone}`} aria-hidden="true">{shown.glyph}</span>
          <RowTitle title={cardTitle(task.title, link)} href={href} />
          {taskStartable(task) && <TaskRunButton link={link} task={task} />}
          <span className={`olc-word is-${shown.tone}`}>{shown.word}</span>
        </div>
        <div className="olc-meta">{facts.join(ORBIT_LINK_SEPARATOR)}</div>
      </div>
    );
  } else if (state === 'ready' && kind === 'session') {
    const session = answer as LinkPreviewSession;
    // With the facts: the state from `phase` alone in the pill, blue while it runs, and the marks after it
    // (lib/sessionDisplay). From an older control plane, the conversation header's word as before.
    const shown = sessionDisplayState(session);
    if (shown) {
      headRight = (
        <span className="olc-state-group">
          <Tooltip content={shown.word} truncatedOnly>
            <span className={`olc-state is-${shown.phase === 'RUNNING' ? 'live' : 'idle'}`}>
              {shown.word}
            </span>
          </Tooltip>
          <SessionMarkChips marks={sessionMarks(session)} />
        </span>
      );
    } else {
      const word = stateWord(session);
      // A failure's word is its whole error, so the pill truncates where the row runs out (index.css)
      // and keeps the rest for the hover.
      headRight = (
        <Tooltip content={word} truncatedOnly>
          <span className={`olc-state is-${stateTone(sessionRunStateOf(session))}`}>
            {word}
          </span>
        </Tooltip>
      );
    }
    title = cardTitle(session.title, link);
    const parts = [session.workspace?.name ?? ORBIT_LINK_UNASSIGNED];
    if (session.model) parts.push(session.model);
    if (session.numTurns > 0) parts.push(orbitLinkTurns(session.numTurns));
    const at = lastActivity([session.lastTurnAt, session.updatedAt, session.createdAt]);
    if (at) parts.push(relTime(at));
    lines.push({
      text: parts.join(ORBIT_LINK_SEPARATOR),
      badge: session.projectId ? ORBIT_LINK_COORDINATOR : undefined,
    });
  } else if (state === 'ready' && kind === 'project') {
    const project = answer as LinkPreviewProject;
    const buckets = project.buckets;
    const done = buckets?.done ?? 0;
    const running = buckets?.running ?? 0;
    const ready = buckets?.ready ?? 0;
    const failed = buckets?.failed ?? 0;
    // Every lane that is not an outcome — the tasks page's Open, which is the sum of the four it
    // keeps apart and the reason the lanes and the total agree.
    const open = running + ready + (buckets?.blocked ?? 0) + (buckets?.awaitingVerification ?? 0);
    const stalled = ready > 0 && running === 0;
    if (compact) {
      // The task card's two lines: the coordinator's state where a task's is, the counts and the
      // time under the title, and a project with no tasks yet says so rather than `Done 0 / 0`.
      const coordinator = project.coordinator;
      const tone = coordinator ? stateTone(sessionRunStateOf(coordinator)) : 'idle';
      const word = coordinator ? stateWord(coordinator) : null;
      const at = coordinator ? lastActivity([coordinator.lastTurnAt, coordinator.updatedAt]) : null;
      const facts = [
        project.total > 0
          ? orbitLinkProgressLine({ done, total: project.total, open, running, failed })
          : ORBIT_LINK_NO_TASKS,
        coordinator ? ORBIT_LINK_COORDINATOR : null,
        at ? relTime(at) : null,
      ].filter(Boolean);
      return (
        <div className="orbit-link-card is-ready is-compact" data-kind={kind} data-state={state}>
          <div className="olc-row">
            <span className={`olc-glyph is-${tone}`} aria-hidden="true">
              <ProjectOutlined />
            </span>
            <RowTitle title={cardTitle(project.title, link)} href={href} />
            {word && (
              <Tooltip content={word} truncatedOnly>
                <span className={`olc-word is-${tone}`}>{word}</span>
              </Tooltip>
            )}
          </div>
          <div className="olc-meta">{facts.join(ORBIT_LINK_SEPARATOR)}</div>
          {stalled && <div className="olc-meta is-warning">{orbitLinkStalled(ready)}</div>}
        </div>
      );
    }
    title = cardTitle(project.title, link);
    meter = meterSegments(done, ready, failed, project.total);
    lines.push({
      text: orbitLinkProgressLine({ done, total: project.total, open, running, failed }),
    });
    if (stalled) {
      lines.push({ text: orbitLinkStalled(ready), glyph: <WarningOutlined />, isWarning: true });
    }
    if (project.coordinator) {
      const at = lastActivity([project.coordinator.lastTurnAt, project.coordinator.updatedAt]);
      foot = {
        text: `${ORBIT_LINK_COORDINATOR}${ORBIT_LINK_SEPARATOR}${stateWord(project.coordinator)}`,
        time: at ? relTime(at) : null,
      };
    }
  } else if (state === 'ready' && kind === 'wiki') {
    const entry = answer as LinkPreviewWiki;
    // The trust badge the Wiki's own pages wear (`WikiMarks`), so "Owner" means here what it means
    // in the drawer and on Review — the same word, the same deep surface.
    headRight = <WikiTrustBadge trust={entry.trust} />;
    title = cardTitle(entry.title, link);
    if (entry.summary !== '') lines.push({ text: entry.summary });
    // What the entry stands on, and whether it still stands: the entry's own anchor mark (`✓ 4db4f9f`
    // when a re-check found it, the warning word when it did not), then the anchor itself. An entry
    // nothing has re-checked says nothing about its anchors rather than claiming they are fine —
    // `wikiAnchorMark` answers null for exactly that, which is why the mark is not the line's text.
    const mark = wikiAnchorMark(entry);
    const anchorLabel = entry.anchor ? wikiAnchorLabel(entry.anchor) : null;
    lines.push({
      text: anchorLabel ?? ORBIT_LINK_NO_ANCHOR,
      glyph: mark ? <WikiAnchorMark mark={mark} /> : undefined,
      isWarning: mark?.tone === 'amber' || mark?.tone === 'red',
    });
    // A retired or superseded entry still reads, and a card that hid it would keep claiming a note
    // agents are no longer being handed (design §4: agents stop getting a retired entry).
    if (entry.status !== 'active') {
      lines.push({ text: WIKI_NO_LONGER_PUSHED, glyph: <WarningOutlined />, isWarning: true });
    }
  } else if (state === 'ready') {
    const list = answer as LinkPreviewList;
    const counts = list.counts;
    const done = counts?.done ?? 0;
    const failed = counts?.failed ?? 0;
    title = cardTitle(list.title, link);
    meter = meterSegments(done, 0, failed, counts?.total ?? 0);
    lines.push({
      text: orbitLinkProgressLine({
        done,
        total: counts?.total ?? 0,
        open: (counts?.open ?? 0) + (counts?.inProgress ?? 0),
        running: counts?.running,
        queued: counts?.queued,
        failed,
      }),
    });
  }

  return (
    <div className={`orbit-link-card is-${state}`} data-kind={kind} data-state={state}>
      <div className="olc-head">
        <span className="olc-kind">
          <span className="olc-tile" aria-hidden="true">
            {KIND_ICONS[kind]}
          </span>
          {orbitLinkTypeName(kind, state === 'ready' && kind === 'wiki' ? (answer as LinkPreviewWiki).kind : undefined)}
        </span>
        {headRight}
      </div>
      {state === 'loading' && (
        <div className="olc-skeleton" aria-hidden="true">
          <span />
          <span />
        </div>
      )}
      {title !== null && (
        <div className="olc-title">
          {href !== null ? <Link to={href}>{title}</Link> : <span>{title}</span>}
        </div>
      )}
      {meter.length > 0 && (
        <div className="olc-meter" aria-hidden="true">
          {meter.map((segment) => (
            <span
              key={segment.role}
              className={`olc-meter-seg is-${segment.role}`}
              style={{ width: `${segment.fraction * 100}%` }}
            />
          ))}
        </div>
      )}
      {lines.map((line, index) => (
        <div key={index} className={`olc-line${line.isWarning ? ' is-warning' : ''}`}>
          {line.glyph && (
            <span className="olc-line-glyph" aria-hidden="true">
              {line.glyph}
            </span>
          )}
          {line.badge && <span className="olc-badge">{line.badge}</span>}
          <span className="olc-line-text">{line.text}</span>
        </div>
      ))}
      {foot && (
        <div className="olc-foot">
          <span className="olc-foot-text">{foot.text}</span>
          {foot.time && <span className="olc-foot-time">{`${ORBIT_LINK_SEPARATOR}${foot.time}`}</span>}
          <span className="olc-foot-arrow" aria-hidden="true">
            ›
          </span>
        </div>
      )}
      {state !== 'ready' && <div className="olc-path">{pathLabel(link, host)}</div>}
    </div>
  );
}

// MARK: - the links a conversation view is showing

/** What a card needs from the view it is drawn in. */
export interface OrbitLinkCards {
  /** The host this deployment is served from (`window.location.host`) — the mono hint's text. */
  host: string;
  /** Ask for this link's card. Every card of one conversation view asks, and the view reads the
   *  whole set in one request. */
  register(link: OrbitLinkRef): void;
  /** The answer for a link, or undefined while it is still being read. */
  previewFor(link: OrbitLinkRef): LinkPreview | undefined;
  /** The conversation page's own word for a row's state. */
  stateWord(row: SessionStateSource): string;
}

export const OrbitLinkCardsCtx = createContext<OrbitLinkCards | null>(null);

/** The key prefix every batch of a conversation lives under, so one refresh re-reads them all. */
export const LINK_PREVIEWS_KEY = ['link-previews'] as const;

/**
 * The cards of one conversation view: which links it is showing, read together.
 *
 * A card registers itself as it mounts, and the view reads the whole set in one request — the
 * alternative is a request per link, which is a conversation with six links asking six times on
 * every refresh. Answers are keyed by the object, so the two spellings of one id are one entry and
 * the order the links were written in does not matter.
 *
 * It has no clock of its own: `refreshKey` is the conversation's own refresh signal — WorkspaceView
 * passes its detail query's `dataUpdatedAt` — and the links are re-read when that moves. No
 * interval, so a page nobody is looking at asks the server nothing.
 */
export function OrbitLinkCardsProvider({
  children,
  stateWord,
  host,
  refreshKey,
}: {
  children: ReactNode;
  stateWord: (row: SessionStateSource) => string;
  /** The server this view talks to. Defaults to the one serving the page. */
  host?: string;
  /** Moves when the conversation's own data is re-read. */
  refreshKey?: number;
}) {
  const [links, setLinks] = useState<OrbitLinkRef[]>([]);
  const known = useRef(new Set<string>());
  const register = useCallback((link: OrbitLinkRef) => {
    const key = linkKey(link.target);
    if (known.current.has(key)) return;
    known.current.add(key);
    setLinks((previous) => [...previous, link]);
  }, []);

  // At most `LINK_PREVIEW_MAX_REFS` refs per request, which is what the endpoint accepts: a
  // conversation showing more links than that is read in batches rather than refused whole.
  const batches = useMemo(() => {
    const refs: LinkPreviewRef[] = links.map((link) => ({ kind: link.target.kind, id: link.target.id }));
    const out: LinkPreviewRef[][] = [];
    for (let at = 0; at < refs.length; at += LINK_PREVIEW_MAX_REFS) {
      out.push(refs.slice(at, at + LINK_PREVIEW_MAX_REFS));
    }
    return out;
  }, [links]);

  const results = useQueries({
    queries: batches.map((batch) => ({
      ...linkPreviewsQuery(batch),
      placeholderData: keepPreviousData,
    })),
  });

  // Rebuilt when an answer changes, and not when one is merely in flight: `dataUpdatedAt` moves on
  // every answer, including one that says what the last one said.
  const answers = results.map((result) => String(result.dataUpdatedAt)).join(',');
  const previews = useMemo(() => {
    const map = new Map<string, LinkPreview>();
    for (const result of results) {
      for (const preview of result.data?.previews ?? []) {
        // Keyed off the answer, canonicalised — not off the position it came back in. The server
        // answers in the order it was asked, but a batch held over from an earlier set of links
        // must not be paired with this one.
        const id = canonicalId(preview.id);
        if (id !== null) map.set(linkKey({ kind: preview.kind as OrbitLinkKind, id }), preview);
      }
    }
    return map;
    // `results` is deliberately not a dependency: it is a fresh array every render, and what this
    // map holds is decided by the answers in it (`answers`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [answers]);

  const client = useQueryClient();
  useEffect(() => {
    if (refreshKey === undefined) return;
    void client.invalidateQueries({ queryKey: LINK_PREVIEWS_KEY });
  }, [client, refreshKey]);

  const value = useMemo<OrbitLinkCards>(
    () => ({
      host: host ?? window.location.host,
      register,
      previewFor: (link) => previews.get(linkKey(link.target)),
      stateWord,
    }),
    [host, register, previews, stateWord],
  );

  return <OrbitLinkCardsCtx.Provider value={value}>{children}</OrbitLinkCardsCtx.Provider>;
}

/** The link a card node in the markdown tree stands for: the plugin hands over the object it found
 *  and the text it replaced, so nothing is re-read out of the prose. */
function linkFromProps(props: {
  kind?: unknown;
  id?: unknown;
  url?: unknown;
  reference?: unknown;
}): OrbitLinkRef | null {
  const { kind, id } = props;
  if (typeof kind !== 'string' || typeof id !== 'string') return null;
  if (!(ORBIT_LINK_KINDS as readonly string[]).includes(kind)) return null;
  const target = { kind: kind as OrbitLinkKind, id };
  if (typeof props.url === 'string') return { target, source: { kind: 'url', url: props.url } };
  if (typeof props.reference === 'string') {
    return { target, source: { kind: 'ref', ref: props.reference } };
  }
  return null;
}

/**
 * The card as react-markdown draws it: the tag `orbitLinkRemarkPlugin` gave the node, mapped to
 * this component in `MD`. It registers its link with the conversation view and reads the answer back
 * out of it.
 */
export function OrbitLinkCardNode(props: {
  kind?: unknown;
  id?: unknown;
  url?: unknown;
  reference?: unknown;
}) {
  const cards = useContext(OrbitLinkCardsCtx);
  const { kind, id, url, reference } = props;
  const link = useMemo(() => linkFromProps({ kind, id, url, reference }), [kind, id, url, reference]);
  useEffect(() => {
    if (link) cards?.register(link);
  }, [cards, link]);
  if (!cards || !link) return null;
  return (
    <OrbitLinkCard
      link={link}
      preview={cards.previewFor(link)}
      host={cards.host}
      stateWord={cards.stateWord}
    />
  );
}

/**
 * Unified create-tool card (docs/mocks/task-create-card-polish, Option A): replaces the stacked
 * tool row + 58px-indented card with one purple-railed card so the title appears once at full width,
 * the live task/project state replaces the conflicting green check, and clicking the top bar still
 * expands the prompt/goal/graph inline while clicking the title row opens the created object.
 */
export function OrbitCreatedToolCard({
  seq,
  label,
  icon,
  fallbackTitle,
  batchSummary,
  links,
  hasDetail,
  open,
  onToggle,
  detail,
}: {
  seq: number;
  label: string;
  icon: ReactNode;
  fallbackTitle?: string;
  batchSummary?: string;
  links: OrbitLinkRef[];
  hasDetail: boolean;
  open: boolean;
  onToggle?: () => void;
  detail?: ReactNode;
}) {
  const cards = useContext(OrbitLinkCardsCtx);
  useEffect(() => {
    for (const link of links) cards?.register(link);
  }, [cards, links]);
  if (!cards || links.length === 0) return null;

  const headToggleProps = hasDetail && onToggle
    ? { onClick: onToggle }
    : undefined;
  const headCaret = (
    <span className="chat-tool-caret">
      {hasDetail ? (open ? <DownOutlined /> : <RightOutlined />) : null}
    </span>
  );

  // Batch of two or more created tasks: unified header + integrated task rows (no nested box).
  if (links.length > 1 && links.every((link) => link.target.kind === 'task')) {
    const rows = links.map((link) => {
      const preview = cards.previewFor(link);
      const task = preview?.state === 'ok' && preview.kind === 'task' ? preview.task : undefined;
      return { link, task, loading: preview === undefined };
    });
    const projects = new Set(rows.map(({ task }) => task?.project?.title ?? ''));
    const shared = projects.size === 1 && rows.every(({ task }) => task) ? [...projects][0] : '';
    const loaded = rows.map((r) => r.task).filter((t): t is LinkPreviewTask => !!t);
    const runningCount = loaded.filter((t) => t.running).length;
    const queuedCount = loaded.filter((t) => !t.running && t.queued).length;
    const doneCount = loaded.filter((t) => !t.running && t.status === 'DONE').length;
    const failedCount = loaded.filter((t) => !t.running && t.status === 'FAILED').length;

    const metaParts: string[] = [orbitLinkTaskCount(links.length)];
    if (doneCount > 0 && doneCount < links.length) {
      metaParts.push(`${orbitLinkNumber(doneCount)} done`);
    } else if (batchSummary && runningCount === 0 && doneCount === 0 && failedCount === 0) {
      metaParts.push(batchSummary);
    }

    let aggregate: { tone: 'live' | 'done' | 'failed' | 'idle'; glyph: ReactNode; text: string } | null = null;
    if (runningCount > 0) {
      aggregate = { tone: 'live', glyph: <LoadingOutlined />, text: `${orbitLinkNumber(runningCount)} running` };
    } else if (failedCount > 0) {
      aggregate = { tone: 'failed', glyph: <CloseSquareOutlined />, text: `${orbitLinkNumber(failedCount)} failed` };
    } else if (loaded.length === links.length && doneCount === links.length) {
      aggregate = { tone: 'done', glyph: <CheckSquareOutlined />, text: 'All done' };
    } else if (queuedCount > 0) {
      aggregate = { tone: 'idle', glyph: <ClockCircleOutlined />, text: `${orbitLinkNumber(queuedCount)} queued` };
    }

    return (
      <div
        data-seq={seq}
        className={`chat-tool-card chat-tone-agent chat-tool-create is-batch${hasDetail && open ? ' is-open' : ''}`}
      >
        <div
          className={`chat-tool-create-head${hasDetail ? '' : ' no-detail'}`}
          {...headToggleProps}
        >
          {headCaret}
          <span className="chat-tool-create-icon">{icon}</span>
          <span className="chat-tool-name">{label}</span>
          <span className="chat-tool-create-sep" aria-hidden="true">·</span>
          <span className="chat-tool-create-meta">
            {shared !== '' && (
              <>
                <b>{shared}</b>
                {ORBIT_LINK_SEPARATOR}
              </>
            )}
            {metaParts.join(ORBIT_LINK_SEPARATOR)}
          </span>
          {aggregate && (
            <span className="chat-tool-create-right">
              <span className={`chat-tool-create-status is-${aggregate.tone}`}>
                <span className="chat-tool-create-glyph" aria-hidden="true">{aggregate.glyph}</span>
                <span>{aggregate.text}</span>
              </span>
            </span>
          )}
        </div>
        <div className="chat-tool-create-batch">
          {rows.map(({ link, task, loading }) => {
            const href = targetHref(link.target, undefined);
            if (!task) {
              return (
                <div key={linkKey(link.target)} className={`chat-tool-create-batch-row is-${loading ? 'loading' : 'unavailable'}`}>
                  <span className="olc-glyph is-idle" aria-hidden="true">
                    <CheckSquareOutlined />
                  </span>
                  <div className="olc-group-body">
                    {loading ? (
                      <div className="olc-skeleton" aria-hidden="true">
                        <span />
                      </div>
                    ) : (
                      <>
                        <RowTitle title={ORBIT_LINK_NOT_AVAILABLE} href={href} />
                        <div className="olc-meta">{ORBIT_LINK_UNAVAILABLE_REASON}</div>
                      </>
                    )}
                  </div>
                </div>
              );
            }
            const shown = taskState(task);
            const time = taskTime(task);
            const project = shared === '' ? task.project?.title || null : null;
            const facts = [project, taskFacts(task, cards.stateWord), time].filter(Boolean).join(ORBIT_LINK_SEPARATOR);
            return (
              <div key={linkKey(link.target)} className="chat-tool-create-batch-row is-ready">
                <span className={`olc-glyph is-${shown.tone}`} aria-hidden="true">
                  {shown.glyph}
                </span>
                <div className="olc-group-body">
                  <RowTitle title={cardTitle(task.title, link)} href={href} />
                  <div className="olc-meta">{facts}</div>
                </div>
                <div className="chat-tool-create-batch-side">
                  {taskStartable(task) && <TaskRunButton link={link} task={task} />}
                  <span className={`olc-word is-${shown.tone}`}>{shown.word}</span>
                  {href !== null && <RightOutlined className="chat-tool-create-chev" aria-hidden="true" />}
                </div>
              </div>
            );
          })}
        </div>
        {detail}
      </div>
    );
  }

  // Single created task or project: unified two-line card.
  const link = links[0];
  const preview = cards.previewFor(link);
  const loading = preview === undefined;
  const href = targetHref(link.target, undefined);

  if (link.target.kind === 'project') {
    const project = preview?.state === 'ok' && preview.kind === 'project' ? preview.project : undefined;
    const buckets = project?.buckets;
    const done = buckets?.done ?? 0;
    const running = buckets?.running ?? 0;
    const ready = buckets?.ready ?? 0;
    const failed = buckets?.failed ?? 0;
    const openCount = running + ready + (buckets?.blocked ?? 0) + (buckets?.awaitingVerification ?? 0);
    const stalled = !!project && ready > 0 && running === 0;
    const coordinator = project?.coordinator ?? null;
    const displayShown = coordinator ? sessionDisplayState(coordinator) : null;
    const displayMarks = coordinator && displayShown ? sessionMarks(coordinator) : null;
    const legacyState = coordinator && !displayShown ? sessionRunStateOf(coordinator) : null;
    const tone = displayShown
      ? (displayShown.phase === 'RUNNING' ? 'live' : 'idle')
      : legacyState ? stateTone(legacyState) : 'idle';
    const word = displayShown ? displayShown.word : coordinator ? cards.stateWord(coordinator) : null;
    const statusGlyph = displayShown
      ? displayIconGlyph(displayShown.icon)
      : legacyState ? sessionStateGlyph(legacyState) : null;
    const at = coordinator ? lastActivity([coordinator.lastTurnAt, coordinator.updatedAt]) : null;
    const projectMeta = project
      ? [
          project.total > 0
            ? orbitLinkProgressLine({ done, total: project.total, open: openCount, running, failed })
            : ORBIT_LINK_NO_TASKS,
          at ? relTime(at) : null,
        ]
          .filter(Boolean)
          .join(ORBIT_LINK_SEPARATOR)
      : null;
    const shownTitle = project
      ? cardTitle(project.title, link)
      : fallbackTitle || ORBIT_LINK_NOT_AVAILABLE;
    const clickable = href !== null && (!!project || loading);

    return (
      <div
        data-seq={seq}
        data-kind="project"
        className={`chat-tool-card chat-tone-agent chat-tool-create${hasDetail && open ? ' is-open' : ''}`}
      >
        <div
          className={`chat-tool-create-head${hasDetail ? '' : ' no-detail'}`}
          {...headToggleProps}
        >
          {headCaret}
          <span className="chat-tool-create-icon">{icon}</span>
          <span className="chat-tool-name">{label}</span>
          <span className="chat-tool-create-sep" aria-hidden="true">·</span>
          <span className="chat-tool-create-meta">
            {loading ? (
              <span className="chat-tool-create-skeleton" aria-hidden="true" />
            ) : projectMeta !== null ? (
              projectMeta
            ) : (
              ORBIT_LINK_UNAVAILABLE_REASON
            )}
          </span>
          <span className="chat-tool-create-right">
            {project && coordinator && word && statusGlyph && (
              <>
                <Tooltip content={word} truncatedOnly>
                  <span className={`chat-tool-create-status is-${tone} is-project-status`}>
                    <span className="chat-tool-create-glyph" aria-hidden="true">{statusGlyph}</span>
                    <span className="chat-tool-create-status-word">{word}</span>
                  </span>
                </Tooltip>
                {displayMarks && <SessionMarkChips marks={displayMarks} />}
              </>
            )}
            {!loading && !project && (
              <span className="chat-tool-create-status is-idle">{ORBIT_LINK_NOT_AVAILABLE}</span>
            )}
          </span>
        </div>
        {clickable ? (
          <Link to={href!} className="chat-tool-create-row is-link" data-row-focus>
            <Tooltip content={shownTitle} truncatedOnly>
              <span className="chat-tool-create-title">{shownTitle}</span>
            </Tooltip>
            <RightOutlined className="chat-tool-create-chev" aria-hidden="true" />
          </Link>
        ) : (
          <div className="chat-tool-create-row is-muted">
            <span className="chat-tool-create-title is-muted">{shownTitle}</span>
          </div>
        )}
        {stalled && (
          <div className="chat-tool-create-warning">
            <WarningOutlined aria-hidden="true" />
            <span>{orbitLinkStalled(ready)}</span>
          </div>
        )}
        {detail}
      </div>
    );
  }

  // Single task (default)
  const task = preview?.state === 'ok' && preview.kind === 'task' ? preview.task : undefined;
  const shown = task ? taskState(task) : null;
  const time = task ? taskTime(task) : null;
  const parts = task ? taskFactsParts(task, cards.stateWord) : null;
  const shownTitle = task
    ? cardTitle(task.title, link)
    : fallbackTitle || ORBIT_LINK_NOT_AVAILABLE;
  const clickable = href !== null && (!!task || loading);

  return (
    <div
      data-seq={seq}
      data-kind="task"
      className={`chat-tool-card chat-tone-agent chat-tool-create${hasDetail && open ? ' is-open' : ''}`}
    >
      <div
        className={`chat-tool-create-head${hasDetail ? '' : ' no-detail'}`}
        {...headToggleProps}
      >
        {headCaret}
        <span className="chat-tool-create-icon">{icon}</span>
        <span className="chat-tool-name">{label}</span>
        <span className="chat-tool-create-sep" aria-hidden="true">·</span>
        <span className="chat-tool-create-meta">
          {loading ? (
            <span className="chat-tool-create-skeleton" aria-hidden="true" />
          ) : task && parts ? (
            <>
              {task.project?.title ? (
                <>
                  <b>{task.project.title}</b>
                  {ORBIT_LINK_SEPARATOR}
                  {parts.lead}
                </>
              ) : (
                <b>{parts.lead}</b>
              )}
              {parts.rest.length > 0 && `${ORBIT_LINK_SEPARATOR}${parts.rest.join(ORBIT_LINK_SEPARATOR)}`}
              {parts.failureReason && (
                <>
                  {ORBIT_LINK_SEPARATOR}
                  <span className="is-err">{parts.failureReason}</span>
                </>
              )}
              {time && `${ORBIT_LINK_SEPARATOR}${time}`}
            </>
          ) : (
            ORBIT_LINK_UNAVAILABLE_REASON
          )}
        </span>
        <span className="chat-tool-create-right">
          {task && taskStartable(task) && <TaskRunButton link={link} task={task} />}
          {shown && (
            <span className={`chat-tool-create-status is-${shown.tone}`}>
              <span className="chat-tool-create-glyph" aria-hidden="true">{shown.glyph}</span>
              <span>{shown.word}</span>
            </span>
          )}
          {!loading && !task && (
            <span className="chat-tool-create-status is-idle">{ORBIT_LINK_NOT_AVAILABLE}</span>
          )}
        </span>
      </div>
      {clickable ? (
        <Link to={href!} className="chat-tool-create-row is-link" data-row-focus>
          <Tooltip content={shownTitle} truncatedOnly>
            <span className="chat-tool-create-title">{shownTitle}</span>
          </Tooltip>
          <RightOutlined className="chat-tool-create-chev" aria-hidden="true" />
        </Link>
      ) : (
        <div className="chat-tool-create-row is-muted">
          <span className="chat-tool-create-title is-muted">{shownTitle}</span>
        </div>
      )}
      {detail}
    </div>
  );
}

/**
 * Two or more task cards in a row, as one list (docs/mocks/task-link-card/board.png, B): a header with
 * the project when every row shares it and the count, then one row per task — its state's glyph, the
 * title, the facts under it, the state's word and the time on the right. Pure, like the card.
 */
export function OrbitLinkGroup({
  links,
  previewFor,
  stateWord,
}: {
  links: OrbitLinkRef[];
  previewFor: (link: OrbitLinkRef) => LinkPreview | undefined;
  stateWord: (row: SessionStateSource) => string;
}) {
  const tasks = links.map((link) => {
    const preview = previewFor(link);
    const task = preview?.state === 'ok' && preview.kind === 'task' ? preview.task : undefined;
    return { link, task, loading: preview === undefined };
  });
  // The project is said once when it is the same on every row; otherwise each row says its own.
  const projects = new Set(tasks.map(({ task }) => task?.project?.title ?? ''));
  const shared = projects.size === 1 && tasks.every(({ task }) => task) ? [...projects][0] : '';
  return (
    <div className="olc-group" data-kind="task">
      <div className="olc-group-head">
        {shared !== '' && (
          <>
            <span className="olc-line-glyph" aria-hidden="true">
              <ProjectOutlined />
            </span>
            <span className="olc-group-project">{shared}</span>
          </>
        )}
        <span className="olc-group-count">{orbitLinkTaskCount(links.length)}</span>
      </div>
      {tasks.map(({ link, task, loading }) => {
        const href = targetHref(link.target, undefined);
        if (!task) {
          return (
            <div key={linkKey(link.target)} className={`olc-group-row is-${loading ? 'loading' : 'unavailable'}`}>
              <span className="olc-glyph is-idle" aria-hidden="true">
                <CheckSquareOutlined />
              </span>
              <div className="olc-group-body">
                {loading ? (
                  <div className="olc-skeleton" aria-hidden="true">
                    <span />
                  </div>
                ) : (
                  <>
                    <RowTitle title={ORBIT_LINK_NOT_AVAILABLE} href={href} />
                    <div className="olc-meta">{ORBIT_LINK_UNAVAILABLE_REASON}</div>
                  </>
                )}
              </div>
            </div>
          );
        }
        const shown = taskState(task);
        const time = taskTime(task);
        const project = shared === '' ? task.project?.title || null : null;
        return (
          <div key={linkKey(link.target)} className="olc-group-row is-ready">
            <span className={`olc-glyph is-${shown.tone}`} aria-hidden="true">
              {shown.glyph}
            </span>
            <div className="olc-group-body">
              <RowTitle title={cardTitle(task.title, link)} href={href} />
              <div className="olc-meta">{[project, taskFacts(task, stateWord)].filter(Boolean).join(ORBIT_LINK_SEPARATOR)}</div>
            </div>
            {taskStartable(task) && <TaskRunButton link={link} task={task} />}
            <div className="olc-group-side">
              <span className={`olc-word is-${shown.tone}`}>{shown.word}</span>
              {time && <span className="olc-meta">{time}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The list as react-markdown draws it: the tag `orbitLinkGroupRemarkPlugin` gave it, its rows the
 *  card nodes' own props, read back the way a card reads its own. */
export function OrbitLinkGroupNode({ cards: raw }: { cards?: unknown }) {
  const cards = useContext(OrbitLinkCardsCtx);
  const links = useMemo(() => {
    let rows: unknown;
    try {
      rows = typeof raw === 'string' ? JSON.parse(raw) : [];
    } catch {
      rows = [];
    }
    return (Array.isArray(rows) ? rows : [])
      .map((row) => linkFromProps((row ?? {}) as Record<string, unknown>))
      .filter((link): link is OrbitLinkRef => link !== null);
  }, [raw]);
  useEffect(() => {
    for (const link of links) cards?.register(link);
  }, [cards, links]);
  if (!cards || links.length === 0) return null;
  return <OrbitLinkGroup links={links} previewFor={cards.previewFor} stateWord={cards.stateWord} />;
}

/**
 * The mapping react-markdown needs to draw a card: the tag `orbitLinkRemarkPlugin` gives a card
 * node, and the component above. Spread into `MD`'s overrides rather than written as a key in their
 * literal — `orbit-link-card` is not a JSX intrinsic element, so it has no key of its own in
 * react-markdown's `Components`.
 */
export const orbitLinkCardComponents = {
  [ORBIT_LINK_CARD_TAG]: OrbitLinkCardNode,
  [ORBIT_LINK_GROUP_TAG]: OrbitLinkGroupNode,
} as unknown as Components;
