import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  COORDINATOR_HANDOFF_COPY as COPY,
  COORDINATOR_HANDOFF_PROMPT_HEAD,
  COORDINATOR_HANDOFF_SECTIONS,
  coordinatorHandoffFailureSentence,
  coordinatorPendingWaitLine,
  ENGINE_CLI_NAMES,
  isAuthErrorText,
  isEngine,
  isUsageLimitErrorText,
  type CoordinatorHandoffRequest,
  type CoordinatorHandoffSuccessor,
  type CoordinatorHandoffView,
  type CoordinatorPendingWait,
  type SessionCoordinatorHandoff,
  type SessionCoordinatorHandoffReceived,
} from '@orbit/shared';
import { api } from '../api';
import { DownOutlined } from '@ant-design/icons';
import type { AgentProvider } from '@orbit/shared';
import { brandForProvider, engineTitleFor, providerNameOn, type EngineChoice, type ProviderChoice } from '../lib/sessionProviderChoices';
import type { ModelOption } from '../lib/workspaceDefaults';
import { checkSlot, composerModelMenuItems, menuValue } from './composerModelMenu';
import { Menu, type MenuItem } from './ui/Menu';
import { BrandMark, EngineList } from './NewSessionProviderHero';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Popover } from './ui/Popover';
import './CoordinatorHandoff.css';

/**
 * Compact and Start a new coordinator in the composer's Context popover (board 01), and what Start
 * a new coordinator does in the conversation (board 02, docs/coordinator-handoff.md).
 */

/** Board 01's copy, verbatim. */
export const CONTEXT_ACTIONS_COPY = {
  compact: 'Compact',
  compactDetail: 'Summarize earlier turns and keep going here.',
  compactWhileRunning: 'Available when this turn ends.',
  startCoordinator: 'Start a new coordinator',
  startCoordinatorDetail: 'This one writes a handoff note, then the project continues in a fresh conversation.',
  startCoordinatorWhileRunning: 'Begins after this turn ends: a handoff note, then a fresh conversation.',
} as const;

/** From this fill on, Compact leads the popover (board 01 ①): the ring turns amber at the same point. */
export const COMPACT_LEAD_PCT = 75;

export type CoordinatorHandoffAction = 'handoff' | 'skip' | 'cancel' | 'retry';

export function coordinatorHandoffRequest(
  projectId: string,
  action: CoordinatorHandoffAction,
  /** Left out keeps what the handoff has; null is "Same as this one" and clears an earlier pick. */
  successor?: CoordinatorHandoffSuccessor | null,
): Promise<CoordinatorHandoffView> {
  const base = `/projects/${encodeURIComponent(projectId)}/coordinator/handoff`;
  const body: CoordinatorHandoffRequest = successor !== undefined && action !== 'cancel' ? { successor } : {};
  return api<CoordinatorHandoffView>(action === 'handoff' ? base : `${base}/${action}`, { method: 'POST', body });
}

export function coordinatorPendingWaits(projectId: string): Promise<CoordinatorPendingWait[]> {
  return api<CoordinatorPendingWait[]>(`/projects/${encodeURIComponent(projectId)}/coordinator/pending-waits`);
}

/** The note turn's prompt is the platform's, not a message from the owner: the transcript leaves it out. */
export function isCoordinatorHandoffPrompt(text: string): boolean {
  return text.startsWith(COORDINATOR_HANDOFF_PROMPT_HEAD);
}

/** A wait as the dialog and the moved-waits list name it: a paused one says so, and any but a watch names its kind. */
export const pendingWaitLabel = (wait: CoordinatorPendingWait): string => coordinatorPendingWaitLine(wait);

// ── icons (board 01/02) ───────────────────────────────────────────────────────────────────────────
const svg = (children: ReactNode, fill = false) => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke={fill ? undefined : 'currentColor'}
    strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
const CompactIcon = () => svg(<><path d="M4 9h16M4 15h16" /><path d="M9 4l3 3 3-3M9 20l3-3 3 3" /></>);
const HandoffIcon = () => svg(<><path d="M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5" /><path d="M3 12h11M10 8l4 4-4 4" /></>);
const NoteIcon = () => svg(<><path d="M6 3h9l4 4v14H6z" /><path d="M9 12h7M9 16h5" /></>);
const WaitIcon = () => svg(<><circle cx="12" cy="13" r="7" /><path d="M12 9.5V13l2.5 1.5M9 2.5h6" /></>);
const ErrorIcon = () => svg(<path d="M12 1.5a10.5 10.5 0 1 0 0 21 10.5 10.5 0 0 0 0-21zm0 5c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1s-1-.4-1-1v-6c0-.6.4-1 1-1zm0 11.2a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z" />, true);

// ── 01: the popover's action area ─────────────────────────────────────────────────────────────────

export interface ContextActionsProps {
  /** Present where the session's engine advertises `compact`. */
  compact?: { onCompact: () => void };
  /** Present only in a project's current, non-completed coordinator. */
  startCoordinator?: { onStart: () => void };
  /** A turn is running: Compact waits for it, Start a new coordinator runs after it. */
  running: boolean;
  /** The window's fill, for Compact's lead styling. */
  pct: number;
  /** Close the popover once an action is picked. */
  onPicked?: () => void;
}

export function ContextActions({ compact, startCoordinator, running, pct, onPicked }: ContextActionsProps) {
  if (!compact && !startCoordinator) return null;
  const lead = !!compact && !running && pct >= COMPACT_LEAD_PCT;
  return (
    <div className="ctx-acts">
      {compact && (
        <button type="button" className={`ctx-act${lead ? ' lead' : ''}`} disabled={running}
          onClick={() => { onPicked?.(); compact.onCompact(); }}>
          <span className="ctx-act-ic"><CompactIcon /></span>
          <span className="ctx-act-tx">
            <b>{CONTEXT_ACTIONS_COPY.compact}</b>
            <span className={running ? 'why' : undefined}>
              {running ? CONTEXT_ACTIONS_COPY.compactWhileRunning : CONTEXT_ACTIONS_COPY.compactDetail}
            </span>
          </span>
        </button>
      )}
      {startCoordinator && (
        <button type="button" className="ctx-act" onClick={() => { onPicked?.(); startCoordinator.onStart(); }}>
          <span className="ctx-act-ic"><HandoffIcon /></span>
          <span className="ctx-act-tx">
            <b>{CONTEXT_ACTIONS_COPY.startCoordinator}</b>
            <span>{running ? CONTEXT_ACTIONS_COPY.startCoordinatorWhileRunning : CONTEXT_ACTIONS_COPY.startCoordinatorDetail}</span>
          </span>
        </button>
      )}
    </div>
  );
}

// ── 02-1: confirm ─────────────────────────────────────────────────────────────────────────────────

/** The confirm body with the project's title in bold, wherever the sentence puts it. */
function confirmBody(projectTitle: string, running: boolean): ReactNode {
  const mark = '\u0000';
  const [before, after] = (running ? COPY.confirmBodyWhileRunning : COPY.confirmBody)(mark).split(mark);
  return <>{before}<b>{projectTitle}</b>{after}</>;
}

/** The model this coordinator failed on, and why it can't run: the picker then preselects nothing and greys it. */
export interface FailedSuccessorModel {
  engine: string;
  provider?: string | null;
  reason: string;
}

/** The model a failed coordinator ran out on or lost its sign-in for, read off its error the way the transcript's
 *  usage-limit card reads it; null when it failed for another reason (board coordinator-replace-model, decided A). */
export function failedSuccessorModelOf(
  session: { engine?: string | null; provider?: string | null; error?: string | null } | null | undefined,
): FailedSuccessorModel | null {
  if (!session?.engine) return null;
  const reason = isUsageLimitErrorText(session.error)
    ? COPY.successorQuotaUsedUp
    : isAuthErrorText(session.error)
      ? COPY.successorSignedOut
      : null;
  return reason ? { engine: session.engine, provider: session.provider ?? null, reason } : null;
}

/** What the runner offers for an engine on one of its credentials: its models (modelOptionsFor) and a model's efforts
 *  (effortOptionsFor), as the composer's model menu lists them. */
export interface SuccessorCatalog {
  models: (engine: AgentProvider, provider: string) => readonly ModelOption[];
  efforts: (engine: AgentProvider, provider: string, model?: string | null) => ReadonlyArray<{ value: string; label: string }>;
}

/**
 * What a new coordinator runs on, picked the way the chat picks it: the engine from the New Session card's own list
 * (EngineList), then the composer's model chip and its menu (composerModelMenuItems: provider, model, effort). Nothing
 * picked is "Same as this one" — unless this one failed on its model, which is then listed greyed with why, and a pick
 * is required (board coordinator-replace-model).
 */
export function SuccessorPicker({ engines, successor, stored, failed, onChange, disabled, runnerId = '', catalog }: {
  engines: readonly EngineChoice[];
  successor: CoordinatorHandoffSuccessor | undefined;
  stored?: CoordinatorHandoffSuccessor | null;
  failed?: FailedSuccessorModel | null;
  onChange: (successor?: CoordinatorHandoffSuccessor) => void;
  disabled?: boolean;
  /** The runner the engines are on, for the links that fix an engine that can't run. */
  runnerId?: string;
  /** The model menu's choices; without it there is no model chip and the engine's default runs. */
  catalog?: SuccessorCatalog;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const isFailed = (engine: string, provider?: string | null) =>
    !!failed && failed.engine === engine && (!failed.provider || failed.provider === provider);
  const pickable = (choice: ProviderChoice | null | undefined, engine: string): choice is ProviderChoice =>
    !!choice && !choice.unavailable && !isFailed(engine, choice.slug);
  // Where a pick of an engine lands: where it would land for a new session, unless that is the one that failed.
  const landing = (engine: EngineChoice) =>
    pickable(engine.provider, engine.slug) ? engine.provider : engine.providers.find((choice) => pickable(choice, engine.slug));
  // The failed model is listed even when this runner offers it no landing, so the reader sees why it's out.
  const listed: EngineChoice[] = [...engines];
  if (failed && isEngine(failed.engine) && !listed.some((engine) => engine.slug === failed.engine)) {
    const label = ENGINE_CLI_NAMES[failed.engine];
    listed.unshift({ slug: failed.engine, label, ...brandForProvider(failed.engine, label), providers: [], provider: null });
  }
  const blocked = (engine: EngineChoice) =>
    failed?.engine === engine.slug && !landing(engine) ? COPY.successorFailed('', failed.reason).trim() : null;

  // `stored` needs no row of its own: the chips name whatever is picked, listed here or not.
  void stored;
  const shown = successor;
  const engine = shown?.engine ? listed.find((choice) => choice.slug === shown.engine) : undefined;
  const provider = engine?.providers.find((choice) => choice.slug === shown?.provider);
  const engineLabel = engine?.label ?? (shown?.engine && isEngine(shown.engine) ? ENGINE_CLI_NAMES[shown.engine] : shown?.engine);

  const sameRow = !failed && (
    <button type="button" className={`np-row${shown ? '' : ' on'}`} data-row-focus="" onClick={() => { setOpen(false); onChange(undefined); }}>
      <span className="np-plus">=</span>
      <span className="np-row-name">{COPY.successorKeep}</span>
    </button>
  );
  const engineChip = (
    <button type="button" className="composer-model-chip handoff-chip" disabled={disabled} aria-labelledby={id} aria-haspopup="menu" aria-expanded={open}>
      {engine ? <BrandMark choice={engine} size={16} /> : null}
      <span className={engineLabel ? 'composer-model-name' : 'composer-model-effort'}>
        {engineLabel ?? (failed ? COPY.successorPickEngine : COPY.successorKeep)}
      </span>
      <DownOutlined className="handoff-chip-chev" />
    </button>
  );

  // The composer's model menu, over the picked engine and account.
  let modelChip: ReactNode = null;
  if (engine && provider && catalog) {
    const pick = (next: Partial<CoordinatorHandoffSuccessor>) =>
      onChange({ engine: engine.slug, provider: provider.slug, model: shown?.model ?? null, effort: shown?.effort ?? null, ...next });
    const modelOptions = catalog.models(engine.slug, provider.slug);
    // Nothing picked runs the credential's default, which the menu checks as the composer does for a new session.
    const modelName = shown?.model ?? modelOptions.find((option) => option.label === provider.modelLabel)?.value ?? '';
    const modelLabel = modelOptions.find((option) => option.value === modelName)?.label ?? provider.modelLabel;
    const effortOptions = catalog.efforts(engine.slug, provider.slug, modelName || null);
    const effort = shown?.effort ?? '';
    const effortLabel = effortOptions.find((option) => option.value === effort)?.label ?? (effort || 'Default');
    const providerRow = (choice: ProviderChoice): MenuItem => ({
      key: `provider:${choice.slug}`,
      disabled: !pickable(choice, engine.slug),
      label: (
        <span className="scope-menu-row">
          <span className="composer-provider-name">{providerNameOn(engine.slug, choice)}</span>
          {isFailed(engine.slug, choice.slug)
            ? menuValue(COPY.successorFailed('', failed!.reason).trim())
            : choice.unavailable ? menuValue(choice.unavailable) : null}
          {checkSlot(choice.slug === provider.slug)}
        </span>
      ),
      onSelect: () => onChange({ engine: engine.slug, provider: choice.slug }),
    });
    const items = composerModelMenuItems({
      shownEngine: engine.slug,
      engineTitle: engineTitleFor(engine.slug),
      smartRoute: null,
      providerSwitchable: engine.providers.length > 1,
      shownKeyGone: null,
      shownProviderValue: providerNameOn(engine.slug, provider),
      providerMenuGroups: engine.providers.map(providerRow),
      shownModelOptions: modelOptions,
      shownProviderCapabilitiesResolved: true,
      shownModelName: modelName,
      pickModel: (model) => pick({ model, effort: null }),
      cursorAuto: false,
      shownEffortLabel: effortLabel,
      shownEffortOptions: effortOptions,
      shownEffort: effort,
      pickEffort: (next) => pick({ effort: next || null }),
      cursorSettings: [],
      pickCursorSetting: () => {},
      fastModeUsable: false,
      shownFastMode: false,
      pickFastMode: () => {},
      openTask: () => {},
    });
    modelChip = (
      <Menu
        side="bottom"
        align="start"
        disabled={disabled}
        submenuOverflow="slide"
        popupClassName="composer-model-menu"
        items={items}
        trigger={
          <button type="button" className="composer-model-chip handoff-chip" aria-label={`Model ${modelLabel}, effort ${effortLabel}`}>
            <span className="composer-model-name">{modelLabel}</span>
            <span className="composer-model-effort">{effortLabel}</span>
            <DownOutlined className="handoff-chip-chev" />
          </button>
        }
      />
    );
  }

  return (
    <div className="handoff-successor">
      <b id={id}>{COPY.successorRowTitle}</b>
      <span id={`${id}-detail`} className="sub">{COPY.successorRowDetail}</span>
      <div className="handoff-chips">
        {disabled ? engineChip : (
          <Popover title={null} trigger={engineChip} side="bottom" align="start" open={open} onOpenChange={setOpen} arrow={false} popupClassName="np-pop">
            <EngineList
              engines={listed}
              current={(shown?.engine as AgentProvider | undefined) ?? null}
              runnerId={runnerId}
              blocked={blocked}
              head={sameRow}
              onLeave={() => setOpen(false)}
              onPick={(picked) => {
                setOpen(false);
                const to = landing(picked);
                if (to) onChange({ engine: picked.slug, provider: to.slug });
              }}
            />
          </Popover>
        )}
        {modelChip}
      </div>
    </div>
  );
}

export function CoordinatorHandoffConfirm({
  projectId,
  projectTitle,
  running,
  engines,
  runnerId,
  catalog,
  onClose,
  onHandOver,
}: {
  projectId: string;
  projectTitle: string;
  running: boolean;
  engines: readonly EngineChoice[];
  runnerId?: string;
  catalog?: SuccessorCatalog;
  onClose: () => void;
  onHandOver: (successor?: CoordinatorHandoffSuccessor) => Promise<unknown>;
}) {
  const waitsQ = useQuery({
    queryKey: ['project', projectId, 'coordinator', 'pending-waits'],
    meta: { entities: ['watch'] },
    queryFn: () => coordinatorPendingWaits(projectId),
    staleTime: 0,
  });
  const [busy, setBusy] = useState(false);
  const [successor, setSuccessor] = useState<CoordinatorHandoffSuccessor>();
  const [error, setError] = useState<string | null>(null);
  const waits = Array.isArray(waitsQ.data) ? waitsQ.data : [];
  const handOver = async () => {
    setBusy(true);
    setError(null);
    try {
      await onHandOver(successor);
      onClose();
    } catch (cause) {
      // The same lead as the toast a refused Skip / Cancel / Try again shows, and the phones' and the Mac's line.
      setError(`${COPY.refused}: ${cause instanceof Error ? cause.message : String(cause)}`);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={() => { if (!busy) onClose(); }}
      busy={busy}
      closable={!busy}
      width={440}
      className="handoff-confirm"
      title={COPY.confirmTitle}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{COPY.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void handOver()}>{COPY.handOver}</Button>
        </>
      }
    >
      <p className="handoff-confirm-body">{confirmBody(projectTitle, running)}</p>
      <ul className="handoff-facts">
        <li>
          <NoteIcon />
          <span><b>{COPY.noteRowTitle}</b><span className="sub">{COPY.noteRowDetail}</span></span>
        </li>
        {waits.length > 0 && (
          <li>
            <WaitIcon />
            <span>
              <b>{COPY.waitsRowTitle(waits.length)}</b>
              {/* One line each: a kind follows its label after " · ", so a joined list would blur them. */}
              {waits.map((w) => <span key={w.id} className="sub">{pendingWaitLabel(w)}</span>)}
            </span>
          </li>
        )}
      </ul>
      <SuccessorPicker engines={engines} runnerId={runnerId} catalog={catalog} successor={successor} onChange={setSuccessor} disabled={busy} />
      {error && <div className="orbit-confirm-error" role="alert">{error}</div>}
    </Dialog>
  );
}

// ── 02-2: the outgoing coordinator writing its note ───────────────────────────────────────────────

/** m:ss since `since`, ticking. */
function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const start = Date.parse(since);
  const secs = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  return <span className="handoff-clock">{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</span>;
}

export function CoordinatorHandoffProgress({
  handoff,
  compacting,
  busy,
  onSkip,
  onCancel,
}: {
  handoff: SessionCoordinatorHandoff;
  /** The engine is compacting while it writes: the row says so and the clock keeps running. */
  compacting?: boolean;
  busy?: boolean;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const writing = handoff.state === 'WRITING';
  return (
    <div className="handoff-sys brand" role="status" data-handoff-state={handoff.state}>
      <span className="handoff-spin" aria-hidden="true" />
      <span className="grow">
        {writing ? (
          <>
            {compacting ? COPY.compacting : COPY.writing}
            <Clock since={handoff.startedAt} />
            <span className="row">
              <Button size="small" disabled={busy} onClick={onSkip}>{COPY.skipNote}</Button>
              <Button size="small" disabled={busy} onClick={onCancel}>{COPY.cancelHandover}</Button>
            </span>
          </>
        ) : (
          COPY.handingOver
        )}
      </span>
    </div>
  );
}

// ── 02-5: the note was not written ────────────────────────────────────────────────────────────────

export function CoordinatorHandoffFailure({
  handoff,
  engines,
  runnerId,
  catalog,
  busy,
  onRetry,
  onSkip,
  onKeep,
}: {
  handoff: SessionCoordinatorHandoff;
  engines: readonly EngineChoice[];
  runnerId?: string;
  catalog?: SuccessorCatalog;
  busy?: boolean;
  /** null: "Same as this one", which clears the handoff's saved pick. */
  onRetry: (successor: CoordinatorHandoffSuccessor | null) => void;
  onSkip: (successor: CoordinatorHandoffSuccessor | null) => void;
  onKeep: () => void;
}) {
  // The new coordinator could not be opened, and this one is already completed: only the handover
  // without a note can still work.
  const replaceFailed = handoff.failureCode === 'REPLACE_FAILED';
  const [pick, setPick] = useState<CoordinatorHandoffSuccessor | null>();
  const successor = (pick === undefined ? handoff.successor : pick) ?? null;
  return (
    <div className="handoff-sys err" role="alert" data-handoff-state="FAILED">
      <ErrorIcon />
      <div className="grow">
        {handoff.failureReason ?? coordinatorHandoffFailureSentence(handoff.failureCode ?? 'TURN_FAILED')}
        <SuccessorPicker engines={engines} runnerId={runnerId} catalog={catalog} successor={successor ?? undefined} stored={handoff.successor} onChange={(next) => setPick(next ?? null)} disabled={busy} />
        <span className="row">
          {!replaceFailed && <Button size="small" disabled={busy} onClick={() => onRetry(successor)}>{COPY.tryAgain}</Button>}
          <Button size="small" disabled={busy} onClick={() => onSkip(successor)}>{COPY.handOverWithoutNote}</Button>
          {!replaceFailed && <Button size="small" disabled={busy} onClick={onKeep}>{COPY.keepThisCoordinator}</Button>}
        </span>
      </div>
    </div>
  );
}

// ── 02-4: the outgoing conversation, handed over ──────────────────────────────────────────────────

export function CoordinatorHandedOverBanner({ onOpen }: { onOpen?: () => void }) {
  return (
    <div className="handoff-ended" role="status">
      <span className="grow">{COPY.handedOver}</span>
      {onOpen && <Button size="small" variant="primary" onClick={onOpen}>{COPY.openIt}</Button>}
    </div>
  );
}

// ── 02-3: the successor's opening ─────────────────────────────────────────────────────────────────

export interface HandoffNoteSection {
  title: string;
  items: string[];
}

const plainLine = (line: string): string => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
const headingOf = (line: string): { title: string; rest: string } | null => {
  const bare = line.replace(/^\s*#+\s*/, '').replace(/\*\*/g, '').trim();
  for (const title of COORDINATOR_HANDOFF_SECTIONS) {
    if (bare.toLowerCase() === title.toLowerCase() || bare.toLowerCase() === `${title.toLowerCase()}:`) return { title, rest: '' };
    if (bare.toLowerCase().startsWith(`${title.toLowerCase()}:`)) return { title, rest: bare.slice(title.length + 1).trim() };
  }
  return null;
};

/** The note's four sections, as the card titles them; null when the note does not use them. */
export function handoffNoteSections(note: string): HandoffNoteSection[] | null {
  const sections: HandoffNoteSection[] = [];
  for (const raw of note.split('\n')) {
    if (!raw.trim()) continue;
    const heading = headingOf(raw);
    if (heading) {
      sections.push({ title: heading.title, items: heading.rest ? [heading.rest] : [] });
      continue;
    }
    const last = sections[sections.length - 1];
    if (!last) return null;
    last.items.push(plainLine(raw));
  }
  return sections.length > 0 ? sections : null;
}

const timeOf = (iso: string): string => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

export function CoordinatorHandoffReceivedCard({
  received,
  history,
  onOpenPrevious,
}: {
  received: SessionCoordinatorHandoffReceived;
  /** The decisions and merges stamped before this conversation, which it does not draw (v2 §4). */
  history?: { decisions: number; merges: number };
  onOpenPrevious?: () => void;
}) {
  const sections = received.note ? handoffNoteSections(received.note) : null;
  const before = history ? COPY.historyBefore(history.decisions, history.merges) : null;
  const when = timeOf(received.handedOverAt);
  const waits = Array.isArray(received.movedWaits) ? received.movedWaits : [];
  return (
    <div className="handoff-received">
      <div className="handoff-card" aria-label={COPY.noteCardTitle}>
        <div className="handoff-card-h">
          <HandoffIcon />
          <span>
            <b>Handoff</b> from{' '}
            <a role="link" tabIndex={0} onClick={onOpenPrevious}
              onKeyDown={(e) => { if (e.key === 'Enter') onOpenPrevious?.(); }}>the previous coordinator</a>
            {when && ` · ${when}`}
          </span>
        </div>
        {received.note && (
          <div className="handoff-card-b">
            {sections ? sections.map((s) => (
              <section key={s.title}>
                <h5>{s.title}</h5>
                {s.items.length > 0 && <ul>{s.items.map((item, i) => <li key={i}>{item}</li>)}</ul>}
              </section>
            )) : <p className="handoff-card-plain">{received.note}</p>}
          </div>
        )}
        {/* Board 3: what came before this conversation is not drawn in it; this line says how much,
            and where it is. Omitted when there was nothing. */}
        {before && (
          <div className="handoff-card-history">
            {before} ·{' '}
            <a role="link" tabIndex={0} onClick={onOpenPrevious}
              onKeyDown={(e) => { if (e.key === 'Enter') onOpenPrevious?.(); }}>{COPY.openPrevious} ›</a>
          </div>
        )}
      </div>
      {waits.length > 0 && (
        <Popover
          title={null}
          side="bottom"
          align="start"
          trigger={
            <button type="button" className="handoff-chip">
              <WaitIcon />
              {COPY.waitsMovedHere(waits.length)}
            </button>
          }
        >
          <ul className="handoff-chip-list">
            {waits.map((w) => <li key={w.id}>{pendingWaitLabel(w)}</li>)}
          </ul>
        </Popover>
      )}
    </div>
  );
}
