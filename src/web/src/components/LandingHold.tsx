import { useRef, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type {
  LandingHoldDto,
  LandingHoldLineItem,
  MergeFirstBody,
  MergeFirstResponse,
  ProjectLandingCandidateDto,
  QueuedMergeDto,
  SessionMergeHoldDto,
} from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import {
  approveLandingHold,
  cancelQueuedMerge,
  declineExtension,
  declineLandingHold,
  extendLandingHold,
  extensionDeclined,
  heldWork,
  holdResult,
  holdTime,
  includeNewerCommits,
  landingHoldLineQuery,
  limitChoices,
  mergeFirst,
  minutesForARound,
  minutesLabel,
  refreshHolds,
  releaseLandingHold,
  skipWords,
  startLandingHold,
} from '../lib/landingHold';
import { isCandidateTerminal, shortSha } from '../lib/landingPolicy';
import { renderSegments, useLocale } from '../lib/locale';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { Menu, type MenuItem } from './ui/Menu';
import { Popover } from './ui/Popover';
import { Select } from './ui/Select';
import './LandingHold.css';

/**
 * Hold main on the web (docs/landing-hold-design.md §6 A–D and F, docs/mocks/landing-hold/board.png). Every figure,
 * place and permission is the server's; a time is a time of day, never a countdown.
 */

/** One press at a time, with the server's words when it refuses. Whatever came of it, what is on screen is read again. */
function useHoldAction() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const action = useMutation({
    mutationFn: (send: () => Promise<unknown>) => send(),
    onMutate: () => setError(null),
    onError: (cause: Error) => setError(cause.message),
    onSettled: () => refreshHolds(qc),
  });
  return { run: action.mutateAsync, press: action.mutate, busy: action.isPending, error };
}

const MINUTE = 60_000;

/** "2 hours ▾  until 16:36": a length of time, with when it would end. */
function MinutesChoice({ label, value, choices, from, onChange }: {
  label: string; value: number; choices: number[]; from: number; onChange: (minutes: number) => void;
}) {
  const { t } = useLocale();
  return (
    <div className="hold-choice">
      <span>{label}</span>
      <Select
        aria-label={label}
        size="small"
        matchTriggerWidth={false}
        value={String(value)}
        options={choices.map((minutes) => ({ value: String(minutes), label: minutesLabel(minutes, t) }))}
        onValueChange={(next) => next && onChange(Number(next))}
      />
      <span className="hold-quiet">{t('projects.holdUntil', { time: holdTime(from + value * MINUTE) })}</span>
    </div>
  );
}

/** What a hold adds to its landing's card: the request to answer, the row while it holds the branch, then its result. */
export function CandidateHold({ candidate, projectId, now }: {
  candidate: ProjectLandingCandidateDto; projectId: string; now: number;
}) {
  const sent = candidate.hold ?? null;
  // A landing card stops reading once its landing is over, while the line behind it is still going in.
  const draining = useQuery({
    ...landingHoldLineQuery(sent?.id ?? ''),
    enabled: sent?.state === 'DRAINING',
    refetchIntervalInBackground: false,
    refetchInterval: (query) => (query.state.data?.hold.state === 'FREE' ? false : 5_000),
  });
  const hold = sent?.state === 'DRAINING' ? draining.data?.hold ?? sent : sent;
  const first = useMergeFirst();
  if (hold?.state === 'REQUESTED') return <HoldRequest key={hold.id} hold={hold} now={now} />;
  if (hold?.state === 'TAKING' || hold?.state === 'HELD') {
    return <><HoldingRow hold={hold} candidate={candidate} now={now} onFirst={first.ask} />{first.dialog}</>;
  }
  return (
    <>
      {first.dialog}
      {hold ? <HoldResult hold={hold} landingOver={isCandidateTerminal(candidate.state)} /> : null}
      {candidate.canHold ? <HoldStart candidate={candidate} projectId={projectId} now={now} /> : null}
    </>
  );
}

/** A · The request, with the server's figures. Once another hold has the branch it says so and offers no approval. */
function HoldRequest({ hold, now }: { hold: LandingHoldDto; now: number }) {
  const { t } = useLocale();
  const { press, busy, error } = useHoldAction();
  const request = hold.request!;
  const [limit, setLimit] = useState(request.defaultLimitMinutes);
  const { branch } = hold;
  const taken = request.takenBy;
  return (
    <div className="hold-card" role="group" aria-label={t('projects.holdAskTitle', { branch, work: heldWork(hold.heldFor, t) })} data-hold-request={taken ? 'taken' : 'open'}>
      <div className="hold-title">{t('projects.holdAskTitle', { branch, work: heldWork(hold.heldFor, t) })}</div>
      {taken ? (
        <div className="hold-text">
          <strong>
            {t(request.waitsFor === 'QUEUED_MERGES' ? 'projects.holdTakenDraining' : 'projects.holdTaken', { branch, work: heldWork(taken, t) })}
          </strong>{' '}
          {t('projects.holdTakenNext', { branch })}
        </div>
      ) : (
        <>
          <div className="hold-text">
            {[
              request.movesDuringChecks > 0 ? t('projects.holdAskMoved', { branch, count: request.movesDuringChecks }) : null,
              request.checkMinutes !== null ? t('projects.holdAskCheck', { minutes: String(request.checkMinutes) }) : null,
              t('projects.holdAskMoves', { branch, count: request.movesLast24Hours }),
            ].filter(Boolean).join(' ')}
          </div>
          <div className="hold-text hold-quiet">{t('projects.holdAskMeanwhile', { branch })}</div>
          {hold.actions.approve ? (
            <MinutesChoice
              label={t('projects.holdUpTo')} value={limit} from={now} onChange={setLimit}
              choices={limitChoices(request.defaultLimitMinutes, request.maxLimitMinutes)}
            />
          ) : <div className="hold-text hold-quiet">{t('projects.holdAskWaits')}</div>}
        </>
      )}
      {error ? <Alert type="error" title={error} /> : null}
      {hold.actions.approve || hold.actions.decline ? (
        <div className="hold-actions">
          {hold.actions.decline ? (
            <Button size="small" disabled={busy} onClick={() => press(() => declineLandingHold(hold.id))}>{t('projects.holdNotNow')}</Button>
          ) : null}
          {hold.actions.approve ? (
            <Button size="small" variant="primary" disabled={busy} onClick={() => press(() => approveLandingHold(hold.id, limit))}>
              {t('projects.holdHold', { branch })}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The owner may hold the branch without being asked (R2). */
function HoldStart({ candidate, projectId, now }: { candidate: ProjectLandingCandidateDto; projectId: string; now: number }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(120);
  const { run, busy, error } = useHoldAction();
  const branch = candidate.upstreamRef.replace(/^refs\/heads\//, '');
  return (
    <div className="hold-start">
      <button type="button" className="candidate-link-btn" onClick={() => setOpen(true)}>{t('projects.holdStart', { branch })}</button>
      <Dialog
        open={open} width={416} busy={busy} title={t('projects.holdHold', { branch })} description={t('projects.holdAskMeanwhile', { branch })}
        onClose={() => setOpen(false)}
        footer={<>
          <Button disabled={busy} onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy}
            onClick={() => void run(() => startLandingHold(projectId, candidate.id, limit)).then(() => setOpen(false), () => undefined)}>
            {t('projects.holdHold', { branch })}
          </Button>
        </>}
      >
        <MinutesChoice label={t('projects.holdUpTo')} value={limit} from={now} choices={limitChoices(120, 180)} onChange={setLimit} />
        {error ? <Alert type="error" title={error} /> : null}
      </Dialog>
    </div>
  );
}

/** B · The holder's row, with the reminder over it in its last 15 minutes. */
function HoldingRow({ hold, candidate, now, onFirst }: {
  hold: LandingHoldDto; candidate: ProjectLandingCandidateDto; now: number; onFirst: (ask: MergeFirstAsk) => void;
}) {
  const { t } = useLocale();
  const { press, run, busy, error } = useHoldAction();
  const [extending, setExtending] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [minutes, setMinutes] = useState(30);
  const [, setDeclined] = useState(0);
  const { branch, heldUntil } = hold;
  const minutesLeft = heldUntil ? Math.ceil((new Date(heldUntil).getTime() - now) / MINUTE) : null;
  // A holder that has passed is no longer cut off by its limit, so nothing is asked about it.
  const passed = candidate.state === 'QUEUED_TO_LAND' || candidate.state === 'LANDING';
  const asks = hold.actions.extend && !passed && minutesLeft !== null && minutesLeft > 0 && minutesLeft <= 15 && !extensionDeclined(hold);
  return (
    <>
      {asks ? (
        <div className="hold-card" data-hold-reminder="true">
          <div className="hold-title">{t('projects.holdReminderTitle', { branch, count: minutesLeft })}</div>
          <div className="hold-text">
            {t(candidate.state === 'AWAITING_OWNER' ? 'projects.holdReminderNotDone' : 'projects.holdReminderChecking', { work: heldWork(hold.heldFor, t, true) })}
            {hold.waitingCount > 0 ? ` ${t('projects.holdReminderWaiting', { count: hold.waitingCount })}` : ''}
          </div>
          <div className="hold-actions is-start">
            <Button size="small" disabled={busy} onClick={() => press(() => extendLandingHold(hold.id, 30))}>{t('projects.holdExtend30')}</Button>
            <Button size="small" disabled={busy} onClick={() => { declineExtension(hold); setDeclined((n) => n + 1); }}>{t('projects.holdDontExtend')}</Button>
          </div>
        </div>
      ) : null}
      <div className="hold-row" data-hold-state={hold.state}>
        <span>
          <strong>{t(hold.state === 'HELD' ? 'projects.holdHolding' : 'projects.holdTaking', { branch })}</strong>{' '}
          {heldUntil ? t('projects.holdUntil', { time: holdTime(heldUntil) }) : t('projects.holdTakingNote')}
        </span>
        <HoldLine holdId={hold.id} onFirst={onFirst} trigger={
          <button type="button" className="hold-link">{`${t('projects.holdWaiting', { count: hold.waitingCount })} ›`}</button>
        } />
      </div>
      {error && !extending && !releasing ? <Alert type="error" title={error} /> : null}
      {hold.actions.extend || hold.actions.release ? (
        <div className="hold-actions">
          {hold.actions.extend ? <Button size="small" disabled={busy} onClick={() => setExtending(true)}>{t('projects.holdExtend')}</Button> : null}
          {hold.actions.release ? <Button size="small" disabled={busy} onClick={() => setReleasing(true)}>{t('projects.holdRelease', { branch })}</Button> : null}
        </div>
      ) : null}
      {heldUntil ? (
        <Dialog
          open={extending} width={416} busy={busy} title={t('projects.holdExtendTitle', { branch })} onClose={() => setExtending(false)}
          footer={<>
            <Button disabled={busy} onClick={() => setExtending(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={busy}
              onClick={() => void run(() => extendLandingHold(hold.id, minutes)).then(() => setExtending(false), () => undefined)}>
              {t('projects.holdExtendConfirm')}
            </Button>
          </>}
        >
          <MinutesChoice label={t('projects.holdExtendBy')} value={minutes} from={new Date(heldUntil).getTime()} choices={limitChoices(30, 180)} onChange={setMinutes} />
          {error ? <Alert type="error" title={error} /> : null}
        </Dialog>
      ) : null}
      <ConfirmDialog
        open={releasing} title={t('projects.holdReleaseTitle', { branch })} description={t('projects.holdReleaseBody')}
        confirmText={t('projects.holdRelease', { branch })} onConfirm={() => run(() => releaseLandingHold(hold.id))} onClose={() => setReleasing(false)}
      />
    </>
  );
}

/** F · How it ended, and what goes in next. */
function HoldResult({ hold, landingOver }: { hold: LandingHoldDto; landingOver: boolean }) {
  const { t } = useLocale();
  const result = holdResult(hold, landingOver, t);
  if (!result) return null;
  return (
    <div className="hold-card" data-hold-result={hold.outcome ?? 'CLOSED'}>
      <div className="hold-title">{result.title}</div>
      <div className="hold-text">{result.body}</div>
    </div>
  );
}

const KIND_WORDS = {
  SESSION_MERGE: 'projects.holdKindSession',
  PROJECT_LANDING: 'projects.holdKindLanding',
  PULL_REQUEST: 'projects.holdKindPullRequest',
  LAND_PROMOTION: 'projects.holdKindPromotion',
} as const satisfies Record<LandingHoldLineItem['kind'], string>;

/** A row's own title, without the quotes a sentence puts round it. */
const nameOf = (work: { title: string | null; private: boolean }, t: ReturnType<typeof useLocale>['t']): string =>
  (!work.private && work.title) || heldWork(work, t, true);

type FirstItem = { kind: MergeFirstBody['kind']; id: string };
/** `queue` first puts the merge in line, for one that is not in it yet; see MergeFirstDialog. */
interface MergeFirstAsk { hold: LandingHoldDto; item: FirstItem; queue?: () => Promise<boolean> }

/** Merge now for what a card or a bar shows. It belongs to the whole of it: the place, the note and the row it is asked
 *  from go away as the merge goes in, and the server's answer has to stay until it is read. */
export function useMergeFirst(): { ask: (ask: MergeFirstAsk) => void; dialog: ReactElement | null } {
  const [asked, setAsked] = useState<MergeFirstAsk | null>(null);
  return { ask: setAsked, dialog: asked ? <MergeFirstDialog {...asked} onClose={() => setAsked(null)} /> : null };
}

/** D · The whole line, in a popover opened from the waiting count or from a merge's place. */
export function HoldLine({ holdId, trigger, onFirst }: { holdId: string; trigger: ReactElement; onFirst: (ask: MergeFirstAsk) => void }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const line = useQuery({
    ...landingHoldLineQuery(holdId), enabled: open, refetchInterval: open ? 5_000 : false, refetchIntervalInBackground: false,
  });
  const hold = line.data?.hold;
  const ended = hold?.state === 'DRAINING' || hold?.state === 'FREE';
  return (
    <>
      <Popover
        open={open} onOpenChange={setOpen} side="bottom" align="end" arrow={false} popupClassName="hold-line" trigger={trigger}
        title={hold ? (
          <span className="hold-line-head">
            <span>{hold.branch}</span>
            <span className={`hold-tag${ended ? ' is-ended' : ''}`}>
              {t(ended ? 'projects.holdTagEnded' : hold.state === 'TAKING' ? 'projects.holdTagTaking' : 'projects.holdTagHeld')}
            </span>
            {hold.heldUntil ? <span className="hold-quiet hold-line-until">{t('projects.holdUntil', { time: holdTime(hold.heldUntil) })}</span> : null}
          </span>
        ) : null}
      >
        {line.data && hold ? (
          <ol className="hold-line-list">
            {ended ? null : (
              <li className="hold-line-item" data-holder="true">
                <span className="hold-line-place" aria-hidden="true">●</span>
                <span className="hold-line-what">
                  <strong className="hold-line-title">{nameOf(hold.heldFor, t)}</strong>
                  {hold.heldAt ? <span className="hold-quiet">{t('projects.holdHeldSince', { time: holdTime(hold.heldAt) })}</span> : null}
                </span>
              </li>
            )}
            {line.data.items.map((item) => (
              <LineItem key={`${item.kind}:${item.id ?? item.position}`} item={item}
                onFirst={() => { setOpen(false); onFirst({ hold, item: { kind: item.kind as FirstItem['kind'], id: item.id! } }); }} />
            ))}
            {line.data.items.length === 0 ? <li className="hold-line-item hold-quiet">{t('projects.holdLineEmpty', { branch: hold.branch })}</li> : null}
          </ol>
        ) : line.isError ? (
          <Alert type="error" title={t('projects.holdLineFailed')} description={(line.error as Error).message} />
        ) : <div className="hold-quiet">{t('common.loading')}</div>}
      </Popover>
    </>
  );
}

function LineItem({ item, onFirst }: { item: LandingHoldLineItem; onFirst: () => void }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const title = nameOf(item, t);
  const where = item.state === 'CHECKING'
    ? t('projects.holdItemChecking', { time: item.checkingSince ? holdTime(item.checkingSince) : '' })
    : item.state === 'RUNNING' ? t('projects.holdItemRunning')
      : item.state === 'SKIPPED' ? t('projects.holdItemSkipped', { reason: skipWords(item.skippedReason, t) })
        : item.queuedAt ? t('projects.holdItemQueued', { time: holdTime(item.queuedAt) }) : null;
  const menu: MenuItem[] = [
    ...(item.actions.mergeFirst ? [{ key: 'first', label: t('projects.holdMergeThisFirst'), onSelect: onFirst }] : []),
    ...(item.kind === 'SESSION_MERGE' && item.id
      ? [{ key: 'open', label: t('projects.holdOpenSession'), onSelect: () => navigate(`/sessions/${encodeId(item.id!)}`) }] : []),
  ];
  const sha = shortSha(item.sourceSha);
  return (
    <li className="hold-line-item" data-kind={item.kind} data-state={item.state}>
      <span className="hold-line-place">{item.position}</span>
      <span className="hold-line-what">
        <span className={`hold-line-title${item.private ? ' hold-quiet' : ''}`}>{title}</span>
        <span className="hold-quiet">
          {t(KIND_WORDS[item.kind])}
          {sha ? <>{' · '}<code>{sha}</code></> : null}
          {where ? ` · ${where}` : null}
        </span>
      </span>
      {menu.length > 0 ? (
        <Menu align="end" items={menu} trigger={
          <button type="button" className="hold-more" aria-label={t('projects.holdItemActions', { work: title })}>⋯</button>
        } />
      ) : null}
    </li>
  );
}

/**
 * Merge now: what it costs the holder, then the server's answer in the same dialog. `queue` first puts the merge in line,
 * for one that is not in it yet; it says whether it is in line now, or went straight in because the hold had ended.
 */
function MergeFirstDialog({ hold, item, queue, onClose }: MergeFirstAsk & { onClose: () => void }) {
  const { t } = useLocale();
  const { run, busy } = useHoldAction();
  const queued = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<{ outcome: MergeFirstResponse['outcome']; reason: MergeFirstResponse['reason']; message: string | null; until: string | null } | null>(null);
  const { branch } = hold;
  const work = heldWork(hold.heldFor, t);
  const cost = hold.mergeFirst;
  const extra = cost?.enoughForARound === false ? minutesForARound(cost) : null;
  const send = async (extendMinutes?: number) => {
    setError(null);
    try {
      await run(async () => {
        if (queue && !queued.current && !(queued.current = await queue())) {
          setAnswer({ outcome: 'GOING_IN', reason: null, message: null, until: null });
          return;
        }
        const { outcome, reason, message, hold: after } = await mergeFirst(hold.id, { ...item, ...(extendMinutes ? { extendMinutes } : {}) });
        setAnswer({ outcome, reason, message, until: extendMinutes ? after.heldUntil : null });
      });
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const words = answer && {
    GOING_IN: t('projects.holdFirstGoingIn', { branch }),
    MERGED: t('projects.holdFirstMerged', { branch }),
    STILL_WAITING: t('projects.holdFirstWaits', { reason: skipWords(answer.reason, t) }),
    REFUSED: t('projects.holdFirstRefused'),
  }[answer.outcome];
  return (
    <Dialog
      open width={440} busy={busy} onClose={onClose} title={t('projects.holdFirstTitle', { work })}
      footer={answer ? <Button variant="primary" onClick={onClose}>{t('common.close')}</Button> : <>
        <Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant={extra ? 'default' : 'primary'} disabled={busy} onClick={() => void send()}>{t('projects.holdFirstMerge')}</Button>
        {extra ? <Button variant="primary" disabled={busy} onClick={() => void send(extra)}>{t('projects.holdFirstMergeExtend')}</Button> : null}
      </>}
    >
      {answer ? (
        <div className="hold-text" role="status" data-merge-first={answer.outcome}>
          {words}
          {answer.message ? ` ${answer.message}` : ''}
          {answer.until ? ` ${t('projects.holdFirstExtended', { time: holdTime(answer.until) })}` : ''}
        </div>
      ) : (
        <div className="hold-text">
          {cost?.checkMinutes != null
            ? t('projects.holdFirstCost', { branch, work, minutes: String(cost.checkMinutes) })
            : t('projects.holdFirstCostUnknown', { branch, work })}
          {hold.heldUntil ? ` ${t('projects.holdFirstEnds', { time: holdTime(hold.heldUntil) })}` : ''}
          {extra && hold.heldUntil
            ? ` ${t('projects.holdFirstShort', { minutes: String(extra), time: holdTime(new Date(hold.heldUntil).getTime() + extra * MINUTE) })}` : ''}
        </div>
      )}
      {error ? <Alert type="error" title={error} description={queued.current ? t('projects.holdFirstStillQueued') : undefined} /> : null}
    </Dialog>
  );
}

/** Who has the branch, and until when. */
const heldLine = (hold: Pick<SessionMergeHoldDto, 'heldFor' | 'heldUntil'>, branch: string, t: ReturnType<typeof useLocale>['t']): string =>
  hold.heldUntil
    ? t('projects.holdHeldUntil', { branch, work: heldWork(hold.heldFor, t), time: holdTime(hold.heldUntil) })
    : t('projects.holdHeldFor', { branch, work: heldWork(hold.heldFor, t) });

/** C, before the press: why the button queues, and Merge now for whoever may let a merge in first. */
export function MergeHoldNote({ hold, target, sessionId, queue, onFirst }: {
  hold: SessionMergeHoldDto; target: string; sessionId: string;
  /** Presses the bar's own merge; true when it is in line now. Absent where the bar offers no merge. */
  queue?: () => Promise<boolean>;
  onFirst: (ask: MergeFirstAsk) => void;
}) {
  const { t } = useLocale();
  // The hold as this reader may use it: `mergeFirst` is there only for whoever may let one in first.
  const line = useQuery({ ...landingHoldLineQuery(hold.holdId), enabled: !!queue, refetchInterval: 30_000, refetchIntervalInBackground: false });
  const live = line.data?.hold;
  return (
    <div className="hold-note" data-merge-hold="true">
      <span>{heldLine(hold, hold.branch ?? target, t)}</span>
      {queue && live?.mergeFirst ? (
        <button type="button" className="hold-link" onClick={() => onFirst({ hold: live, item: { kind: 'SESSION_MERGE', id: sessionId }, queue })}>{t('projects.holdMergeNow')}</button>
      ) : null}
    </div>
  );
}

/** C, after the press: its place, which opens the line. */
export function QueuedMergePlace({ queued, onFirst }: { queued: QueuedMergeDto; onFirst: (ask: MergeFirstAsk) => void }) {
  const { t } = useLocale();
  return (
    <span className="hold-place" onClick={(event) => event.stopPropagation()}>
      <HoldLine holdId={queued.holdId} onFirst={onFirst} trigger={
        <button type="button" className="hold-pill">{t('projects.holdQueued', { position: String(queued.position) })}</button>
      } />
    </span>
  );
}

/** C, after the press: the commit that goes in, what it leaves out, whom it waits for, and the way out of the line. */
export function QueuedMergeNote({ queued, target, sessionId }: { queued: QueuedMergeDto; target: string; sessionId: string }) {
  const { t, segments } = useLocale();
  const { press, busy, error } = useHoldAction();
  const branch = queued.branch ?? target;
  const sha = shortSha(queued.sourceSha);
  const held = queued.holdState === 'TAKING' || queued.holdState === 'HELD';
  return (
    <div className="hold-note" data-queued-merge="true">
      <span className="hold-note-lead">
        {sha ? renderSegments(segments('projects.holdQueuedCommit', { sha }), { 0: (commit) => <code>{commit}</code> }) : t('projects.holdQueuedNoCommit')}
      </span>
      <span>{held ? heldLine(queued, branch, t) : t('projects.holdDraining', { branch })}</span>
      {queued.skippedAt ? <span className="hold-warn">{t('projects.holdSkipped', { reason: skipWords(queued.skippedReason, t) })}</span> : null}
      {queued.mayNeedRecheck ? <span>{t('projects.holdRecheck', { branch })}</span> : null}
      {queued.newerCommits > 0 ? (
        <span>
          <span className="hold-warn">{t('projects.holdNewer', { count: queued.newerCommits })}</span>
          {queued.actions.includeNewer ? (
            <>
              {' · '}
              <button type="button" className="hold-link" disabled={busy} onClick={() => press(() => includeNewerCommits(sessionId))}>
                {t('projects.holdInclude', { count: queued.newerCommits })}
              </button>
            </>
          ) : null}
        </span>
      ) : null}
      {error ? <Alert type="error" title={error} /> : null}
      {queued.actions.cancel ? (
        <div className="hold-actions">
          <Button size="small" disabled={busy} onClick={() => press(() => cancelQueuedMerge(sessionId))}>{t('projects.holdCancelQueued')}</Button>
        </div>
      ) : null}
    </div>
  );
}
