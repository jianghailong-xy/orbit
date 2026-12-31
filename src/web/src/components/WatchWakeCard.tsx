import { createContext, useContext, type ReactNode } from 'react';
import { CloseCircleFilled, EyeOutlined, RightOutlined } from '@ant-design/icons';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { LEAF_COPY, describeReason, linkId, targetHref, type WatchWake } from '../lib/watches';
import { useLocale } from '../lib/locale';
import { SameOriginLink } from './SameOriginLink';
import { relTime } from './Transcript';

/** How many changed targets the card names before "+N more". */
const SHOWN_CHANGES = 5;

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** What happened and why, as catalog keys. */
const TITLE = {
  MATCHED: 'projects.watchWakeTriggered',
  EXPIRED: 'projects.watchWakeExpired',
  REVOKED: 'projects.watchWakeRevoked',
  UNRESOLVABLE: 'projects.watchWakeUnresolvable',
} as const satisfies Record<WatchWake['kind'], string>;

const WHY = {
  EXPIRED: 'projects.watchWakeWhyExpired',
  REVOKED: 'projects.watchWakeWhyRevoked',
  UNRESOLVABLE: 'projects.watchWakeWhyUnresolvable',
} as const satisfies Record<Exclude<WatchWake['kind'], 'MATCHED'>, string>;

const KIND = { SESSION: 'sessions.listSession', TASK: 'sessions.ownerRequestTask' } as const;
const kindWord = (kind: string, t: TranslateFn): string =>
  kind === 'LANDING_HOLD' ? t('projects.watchNounLandingHold', { count: 1 }) : t(kind === 'SESSION' ? KIND.SESSION : KIND.TASK);

/** A target's status as the wake spells it, in the reader's language; one this build does not know, as it came. */
const STATUS = {
  DONE: 'projects.watchWakeStatusDone',
  FAILED: 'projects.watchWakeStatusFailed',
  CANCELLED: 'projects.watchWakeStatusCancelled',
  SUCCEEDED: 'projects.watchWakeStatusSucceeded',
  ENDED: 'projects.watchWakeStatusEnded',
  INTERRUPTED: 'projects.watchWakeStatusInterrupted',
  AWAITING_INPUT: 'projects.watchWakeStatusAwaitingInput',
  RUNNING: 'projects.watchWakeStatusRunning',
  QUEUED: 'projects.watchWakeStatusQueued',
  IN_PROGRESS: 'projects.watchWakeStatusInProgress',
  OPEN: 'projects.watchWakeStatusOpen',
} as const;
const statusWord = (status: string, t: TranslateFn): string =>
  Object.hasOwn(STATUS, status) ? t(STATUS[status as keyof typeof STATUS]) : status;

type ChangedTarget = WatchWake['changedTargets'][number];

/**
 * The title this page holds for a target the wake names, by either spelling of its id — the wake
 * spells it as a UUID. The console provides it from what it has already read: the watches (the
 * server names each watch's targets) and this conversation's Tasks card. The shared page and an
 * export provide none, so their rows name the target by id.
 */
export const WatchWakeNamesCtx = createContext<((watchId: string, target: ChangedTarget) => string | undefined) | null>(
  null,
);

/** What happened, at a glance. Also what a folded exchange says (Transcript `orbitTurnOf`). */
export function watchWakeTitle(kind: WatchWake['kind'], t: TranslateFn = englishT): string {
  return t(TITLE[kind]);
}

/** Why the watch queued this turn: a Match's own account of the condition, or the sentence one of
 *  the three ends is. */
function watchWakeWhy(wake: WatchWake, t: TranslateFn): string {
  if (wake.kind !== 'MATCHED') return t(WHY[wake.kind]);
  return wake.reason ? describeReason(wake.reason, t) : t('projects.watchWakeWhyHeld');
}

/** A target the line draws in its error tone: one the watch saw fail. A watch that ran out or lost
 *  its targets is not a failure — nothing it watched went wrong. */
const isFailed = (target: ChangedTarget) => target.status === 'FAILED';

/** What the line names after its title: the one target that moved — by its title alone, or by its
 *  kind and the end of its id where this page holds no title — or how many moved, in the noun the
 *  Watching strip counts in (`targetNoun`). Nothing when none did. */
function lineName(wake: WatchWake, name: string | undefined, t: TranslateFn): string | null {
  const changed = wake.changedTargets;
  if (changed.length === 1) {
    return name || `${kindWord(changed[0].kind, t)} ${linkId(changed[0].id).slice(-8)}`;
  }
  if (changed.length === 0) return null;
  const kinds = new Set(changed.map((target) => target.kind));
  const noun = t(
    kinds.size !== 1 ? 'projects.watchNounTarget' : kinds.has('LANDING_HOLD') ? 'projects.watchNounLandingHold' : kinds.has('TASK') ? 'projects.watchNounTask' : 'projects.watchNounSession',
    { count: changed.length },
  );
  return t('projects.watchTargetCount', { count: String(changed.length), noun });
}

/** The word the line closes on: the one target's status, or how many of several failed. */
function lineStatus(wake: WatchWake, t: TranslateFn): string | null {
  const changed = wake.changedTargets;
  if (changed.length === 1) return changed[0].status ? statusWord(changed[0].status, t) : null;
  const failed = changed.filter(isFailed);
  return failed.length > 0
    ? t('projects.watchReasonPart', {
        held: String(failed.length), total: String(changed.length), met: t(LEAF_COPY.TASK_FAILED.met),
      })
    : null;
}

/** One target the wake reports moved, by the title this page holds for it, linking to it. */
function ChangedRows({
  targets,
  more,
  name,
}: {
  targets: ChangedTarget[];
  more: number;
  name: (target: ChangedTarget) => string | undefined;
}) {
  const { t } = useLocale();
  return (
    <ul className="watch-wake-changed">
      {targets.map((target) => (
        <li key={`${target.kind}:${target.id}`} className={isFailed(target) ? 'is-failed' : undefined}>
          {kindWord(target.kind, t)}{' '}
          <SameOriginLink href={targetHref(target.kind, target.id)}>{name(target) ?? linkId(target.id)}</SameOriginLink>
          {target.status ? ` ${t('projects.watchWakeIsNow', { status: statusWord(target.status, t) })}` : ''}
        </li>
      ))}
      {more > 0 && <li>{t('common.moreCount', { count: String(more) })}</li>}
    </ul>
  );
}

/**
 * A turn a watch queued into this session (lib/watches `parseWatchWake`), drawn as one event line in
 * the agent's stream — the grammar a background job's news already uses (BackgroundWakeCard), in that
 * line's classes under a root of its own — rather than as a card on the reader's side of the
 * conversation. The card sat where
 * the reader's own messages sit, in a tint, so the reply the agent carried on with read as two
 * answers with somebody cutting in between them.
 *
 * It is no anchor for the sticky bar (no `data-orbit-round`): the bar keeps naming the question
 * the answer around it belongs to. Why it fired, each target that moved, who queued it, the way to
 * the watch and what the agent read open beneath it, behind a native disclosure so they still open
 * in a static export. A target that failed stays loud: the line takes the error tone, and where
 * several moved the failed ones stay in view while the fold is closed.
 *
 * The queued tail draws the same line while the wake waits behind the running turn, dashed, with the
 * queue's status line under it, so it keeps its shape when a runner takes it.
 */
export function WatchWakeCard({
  wake,
  text,
  seq,
  ts,
  undelivered,
  queued,
}: {
  wake: WatchWake;
  text: string;
  /** Unset while the wake is still queued: it is no event yet, so ⌘F has nothing to land on. */
  seq?: number;
  ts?: string;
  /** The runner has not confirmed the engine received the turn. */
  undelivered: boolean;
  /** The queued tail's status line, while the wake still waits for its turn. */
  queued?: ReactNode;
}) {
  const { t } = useLocale();
  const names = useContext(WatchWakeNamesCtx);
  const name = (target: ChangedTarget) => names?.(wake.watchId, target);
  const changed = wake.changedTargets;
  const failed = changed.some(isFailed);
  const title = lineName(wake, changed.length === 1 ? name(changed[0]) : undefined, t);
  const closing = lineStatus(wake, t);
  // The failures that stay out of the fold where several moved — a lone one is the line itself.
  const failures = changed.length > 1 ? changed.filter(isFailed) : [];
  return (
    <div className={`watch-wake ${failed ? 'is-failed' : 'is-ok'}${queued ? ' is-queued' : ''}`} data-seq={seq}>
      <details className="bgwake-fold">
        <summary className="bgwake-row">
          <span className="bgwake-mark">{failed ? <CloseCircleFilled /> : <EyeOutlined />}</span>
          <span className="bgwake-title">{watchWakeTitle(wake.kind, t)}</span>
          {title && <span className="bgwake-name">{title}</span>}
          {closing && <span className="bgwake-status">{closing}</span>}
          {ts && <span className="bgwake-time">{relTime(ts, t)}</span>}
          <span className="bgwake-details-label">
            {t('sessions.transcriptDetails')}
            <RightOutlined className="bgwake-caret" />
          </span>
        </summary>
        <div className="bgwake-body">
          <div className="watch-wake-why">{watchWakeWhy(wake, t)}</div>
          {changed.length > 0 && (
            <ChangedRows targets={changed.slice(0, SHOWN_CHANGES)} more={changed.length - SHOWN_CHANGES} name={name} />
          )}
          <div className="bgwake-meta">
            {t('projects.watchWakeQueuedBy')}
            {wake.generation !== null ? ` · ${t('projects.watchWakeGeneration', { number: String(wake.generation) })}` : ''}
          </div>
          <details className="bgwake-raw">
            <summary>{t('projects.watchWakeReceived')}</summary>
            <pre>{text}</pre>
          </details>
        </div>
      </details>
      {/* The fold lists every target, these among them; closed, the failures stay in view. */}
      {failures.length > 0 && (
        <div className="watch-wake-failures">
          <ChangedRows targets={failures.slice(0, SHOWN_CHANGES)} more={failures.length - SHOWN_CHANGES} name={name} />
        </div>
      )}
      {undelivered && <div className="bgwake-undelivered">{t('sessions.messageUndelivered')}</div>}
      {queued && <div className="bgwake-queued">{queued}</div>}
    </div>
  );
}
