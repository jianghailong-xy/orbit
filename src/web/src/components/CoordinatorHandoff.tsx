import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  coordinatorHandoffCopy,
  COORDINATOR_HANDOFF_PROMPT_HEAD,
  COORDINATOR_HANDOFF_SECTIONS,
  coordinatorHandoffFailureSentence,
  coordinatorPendingWaitLine,
  ENGINE_CLI_NAMES,
  isAuthErrorText,
  isEngine,
  isUsageLimitErrorText,
  t as englishT,
  type CoordinatorHandoffRequest,
  type CoordinatorHandoffSuccessor,
  type CoordinatorHandoffView,
  type CoordinatorPendingWait,
  type SessionCoordinatorHandoff,
  type SessionCoordinatorHandoffReceived,
} from '@orbit/shared';
import { api } from '../api';
import { renderSegments, useLocale, type Translator } from '../lib/locale';
import type { EngineChoice } from '../lib/sessionProviderChoices';
import { dateLocales } from '../lib/timeWords';
import { BrandMark } from './NewSessionProviderHero';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Popover } from './ui/Popover';
import { Select } from './ui/Select';
import './CoordinatorHandoff.css';

/**
 * Compact and Start a new coordinator in the composer's Context popover (board 01), and what Start
 * a new coordinator does in the conversation (board 02, docs/coordinator-handoff.md).
 */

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
export const pendingWaitLabel = (wait: CoordinatorPendingWait, t: Translator['t'] = englishT): string => coordinatorPendingWaitLine(wait, t);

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
  const { t } = useLocale();
  if (!compact && !startCoordinator) return null;
  const lead = !!compact && !running && pct >= COMPACT_LEAD_PCT;
  return (
    <div className="ctx-acts">
      {compact && (
        <button type="button" className={`ctx-act${lead ? ' lead' : ''}`} disabled={running}
          onClick={() => { onPicked?.(); compact.onCompact(); }}>
          <span className="ctx-act-ic"><CompactIcon /></span>
          <span className="ctx-act-tx">
            <b>{t('sessions.composerCompact')}</b>
            <span className={running ? 'why' : undefined}>
              {t(running ? 'sessions.composerCompactWhileRunning' : 'sessions.composerCompactDetail')}
            </span>
          </span>
        </button>
      )}
      {startCoordinator && (
        <button type="button" className="ctx-act" onClick={() => { onPicked?.(); startCoordinator.onStart(); }}>
          <span className="ctx-act-ic"><HandoffIcon /></span>
          <span className="ctx-act-tx">
            <b>{t('sessions.composerNewCoordinator')}</b>
            <span>{t(running ? 'sessions.composerNewCoordinatorWhileRunning' : 'sessions.composerNewCoordinatorDetail')}</span>
          </span>
        </button>
      )}
    </div>
  );
}

// ── 02-1: confirm ─────────────────────────────────────────────────────────────────────────────────

/** The confirm body with the project's title in bold, wherever the sentence puts it. */
function confirmBody(projectTitle: string, running: boolean, t: Translator['t']): ReactNode {
  const mark = '\u0000';
  const copy = coordinatorHandoffCopy(t);
  const [before, after] = (running ? copy.confirmBodyWhileRunning : copy.confirmBody)(mark).split(mark);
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
  t: Translator['t'] = englishT,
): FailedSuccessorModel | null {
  if (!session?.engine) return null;
  const reason = isUsageLimitErrorText(session.error)
    ? t('sessions.consoleHandoffQuotaUsedUp')
    : isAuthErrorText(session.error)
      ? t('sessions.composerSignedOut')
      : null;
  return reason ? { engine: session.engine, provider: session.provider ?? null, reason } : null;
}

export function SuccessorPicker({ engines, successor, stored, failed, onChange, disabled }: {
  engines: readonly EngineChoice[];
  successor: CoordinatorHandoffSuccessor | undefined;
  stored?: CoordinatorHandoffSuccessor | null;
  failed?: FailedSuccessorModel | null;
  onChange: (successor?: CoordinatorHandoffSuccessor) => void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  const copy = coordinatorHandoffCopy(t);
  const id = useId();
  const choices = engines.map<{
    value: string;
    label: string;
    disabled: boolean;
    engine?: EngineChoice;
    pick?: CoordinatorHandoffSuccessor;
  }>((engine) => {
    const credential = engine.provider;
    const label = credential && credential.slug !== engine.slug
      ? t('sessions.pickerEngineVia', { engine: engine.label, provider: credential.label })
      : engine.label;
    const isFailed = !!failed && failed.engine === engine.slug && (!failed.provider || failed.provider === credential?.slug);
    return {
      value: engine.slug,
      label: isFailed ? copy.successorFailed(label, failed!.reason) : engine.unavailable ? `${label} · ${engine.unavailable}` : label,
      disabled: isFailed || !!engine.unavailable || !credential,
      engine,
      pick: credential ? { engine: engine.slug, provider: credential.slug } : undefined,
    };
  });
  const valueOf = (target?: CoordinatorHandoffSuccessor | null) => choices.find(({ pick }) => pick && target &&
    pick.engine === target.engine && pick.provider === target.provider && (pick.model ?? null) === (target.model ?? null))?.value;
  if (stored && !valueOf(stored)) {
    const engine = engines.find((choice) => choice.slug === stored.engine);
    const provider = engine?.providers.find((choice) => choice.slug === stored.provider);
    const unavailable = provider?.unavailable ?? (stored.provider && !provider ? t('common.unavailable') : undefined);
    const label = [
      engine?.label ?? stored.engine,
      stored.provider !== stored.engine ? provider?.label ?? stored.provider : undefined,
      stored.model,
      unavailable,
    ].filter(Boolean).join(' · ');
    choices.push({ value: 'stored', label, disabled: !!unavailable, engine, pick: stored });
  }
  // The failed model is listed even when this runner offers it no landing, so the reader sees why it's out.
  if (failed && !choices.some((choice) => choice.engine?.slug === failed.engine)) {
    const engine = engines.find((choice) => choice.slug === failed.engine);
    const label = engine?.label ?? (isEngine(failed.engine) ? ENGINE_CLI_NAMES[failed.engine] : failed.engine);
    choices.unshift({ value: 'failed', label: copy.successorFailed(label, failed.reason), disabled: true, engine });
  }
  const renderChoice = (key: string, label: string) => {
    const engine = choices.find((choice) => choice.value === key)?.engine;
    return engine ? <span className="handoff-successor-choice"><BrandMark choice={engine} size={16} />{label}</span> : label;
  };
  return (
    <div className="handoff-successor">
      <b id={id}>{copy.successorRowTitle}</b>
      <span id={`${id}-detail`} className="sub">{copy.successorRowDetail}</span>
      <Select
        aria-labelledby={id}
        aria-describedby={`${id}-detail`}
        size="small"
        disabled={disabled}
        options={failed ? choices : [{ value: 'keep', label: copy.successorKeep }, ...choices]}
        value={valueOf(successor) ?? (failed ? null : 'keep')}
        placeholder={failed ? copy.successorPick : undefined}
        onValueChange={(key) => {
          const pick = choices.find((choice) => choice.value === key)?.pick;
          if (key === 'keep' || pick) onChange(pick);
        }}
        renderOption={(option) => renderChoice(option.value, option.label)}
        renderValue={(key, option) => renderChoice(key, option?.label ?? key)}
      />
    </div>
  );
}

export function CoordinatorHandoffConfirm({
  projectId,
  projectTitle,
  running,
  engines,
  onClose,
  onHandOver,
}: {
  projectId: string;
  projectTitle: string;
  running: boolean;
  engines: readonly EngineChoice[];
  onClose: () => void;
  onHandOver: (successor?: CoordinatorHandoffSuccessor) => Promise<unknown>;
}) {
  const { t } = useLocale();
  const copy = coordinatorHandoffCopy(t);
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
      setError(`${copy.refused}: ${cause instanceof Error ? cause.message : String(cause)}`);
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
      title={copy.confirmTitle}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>{copy.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void handOver()}>{copy.handOver}</Button>
        </>
      }
    >
      <p className="handoff-confirm-body">{confirmBody(projectTitle, running, t)}</p>
      <ul className="handoff-facts">
        <li>
          <NoteIcon />
          <span><b>{copy.noteRowTitle}</b><span className="sub">{copy.noteRowDetail}</span></span>
        </li>
        {waits.length > 0 && (
          <li>
            <WaitIcon />
            <span>
              <b>{copy.waitsRowTitle(waits.length)}</b>
              {/* One line each: a kind follows its label after " · ", so a joined list would blur them. */}
              {waits.map((w) => <span key={w.id} className="sub">{pendingWaitLabel(w, t)}</span>)}
            </span>
          </li>
        )}
      </ul>
      <SuccessorPicker engines={engines} successor={successor} onChange={setSuccessor} disabled={busy} />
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
  const { t } = useLocale();
  const copy = coordinatorHandoffCopy(t);
  const writing = handoff.state === 'WRITING';
  return (
    <div className="handoff-sys brand" role="status" data-handoff-state={handoff.state}>
      <span className="handoff-spin" aria-hidden="true" />
      <span className="grow">
        {writing ? (
          <>
            {compacting ? copy.compacting : copy.writing}
            <Clock since={handoff.startedAt} />
            <span className="row">
              <Button size="small" disabled={busy} onClick={onSkip}>{copy.skipNote}</Button>
              <Button size="small" disabled={busy} onClick={onCancel}>{copy.cancelHandover}</Button>
            </span>
          </>
        ) : (
          copy.handingOver
        )}
      </span>
    </div>
  );
}

// ── 02-5: the note was not written ────────────────────────────────────────────────────────────────

export function CoordinatorHandoffFailure({
  handoff,
  engines,
  busy,
  onRetry,
  onSkip,
  onKeep,
}: {
  handoff: SessionCoordinatorHandoff;
  engines: readonly EngineChoice[];
  busy?: boolean;
  /** null: "Same as this one", which clears the handoff's saved pick. */
  onRetry: (successor: CoordinatorHandoffSuccessor | null) => void;
  onSkip: (successor: CoordinatorHandoffSuccessor | null) => void;
  onKeep: () => void;
}) {
  const { t } = useLocale();
  const copy = coordinatorHandoffCopy(t);
  const code = handoff.failureCode ?? 'TURN_FAILED';
  // The server keeps the sentence in English: its code says it again in the reader's language.
  const reason = !handoff.failureReason || handoff.failureReason === coordinatorHandoffFailureSentence(code)
    ? coordinatorHandoffFailureSentence(code, t)
    : handoff.failureReason;
  // The new coordinator could not be opened, and this one is already completed: only the handover
  // without a note can still work.
  const replaceFailed = handoff.failureCode === 'REPLACE_FAILED';
  const [pick, setPick] = useState<CoordinatorHandoffSuccessor | null>();
  const successor = (pick === undefined ? handoff.successor : pick) ?? null;
  return (
    <div className="handoff-sys err" role="alert" data-handoff-state="FAILED">
      <ErrorIcon />
      <div className="grow">
        {reason}
        <SuccessorPicker engines={engines} successor={successor ?? undefined} stored={handoff.successor} onChange={(next) => setPick(next ?? null)} disabled={busy} />
        <span className="row">
          {!replaceFailed && <Button size="small" disabled={busy} onClick={() => onRetry(successor)}>{copy.tryAgain}</Button>}
          <Button size="small" disabled={busy} onClick={() => onSkip(successor)}>{copy.handOverWithoutNote}</Button>
          {!replaceFailed && <Button size="small" disabled={busy} onClick={onKeep}>{copy.keepThisCoordinator}</Button>}
        </span>
      </div>
    </div>
  );
}

// ── 02-4: the outgoing conversation, handed over ──────────────────────────────────────────────────

export function CoordinatorHandedOverBanner({ onOpen }: { onOpen?: () => void }) {
  const { t } = useLocale();
  const copy = coordinatorHandoffCopy(t);
  return (
    <div className="handoff-ended" role="status">
      <span className="grow">{copy.handedOver}</span>
      {onOpen && <Button size="small" variant="primary" onClick={onOpen}>{copy.openIt}</Button>}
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

const timeOf = (iso: string, locales: string[]): string => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleTimeString(locales, { hour: 'numeric', minute: '2-digit' });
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
  const { t, segments, resolved } = useLocale();
  const copy = coordinatorHandoffCopy(t);
  const sections = received.note ? handoffNoteSections(received.note) : null;
  const before = history ? copy.historyBefore(history.decisions, history.merges) : null;
  const when = timeOf(received.handedOverAt, dateLocales(resolved));
  const waits = Array.isArray(received.movedWaits) ? received.movedWaits : [];
  return (
    <div className="handoff-received">
      <div className="handoff-card" aria-label={copy.noteCardTitle}>
        <div className="handoff-card-h">
          <HandoffIcon />
          <span>
            {renderSegments(segments('sessions.consoleHandoffNoteCard'), {
              0: (children) => <b>{children}</b>,
              1: (children) => (
                <a role="link" tabIndex={0} onClick={onOpenPrevious}
                  onKeyDown={(e) => { if (e.key === 'Enter') onOpenPrevious?.(); }}>{children}</a>
              ),
            })}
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
              onKeyDown={(e) => { if (e.key === 'Enter') onOpenPrevious?.(); }}>{copy.openPrevious} ›</a>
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
              {copy.waitsMovedHere(waits.length)}
            </button>
          }
        >
          <ul className="handoff-chip-list">
            {waits.map((w) => <li key={w.id}>{pendingWaitLabel(w, t)}</li>)}
          </ul>
        </Popover>
      )}
    </div>
  );
}
