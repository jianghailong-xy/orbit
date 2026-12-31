import { useEffect, useRef, useState, type JSX, type Ref } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t as englishT, type createTranslator, type EvidenceGapClause, type UiLanguage } from '@orbit/shared';
import { ArrowRightOutlined } from '@ant-design/icons';
import { Alert } from './ui/Alert';
import { AppLink } from './AppLink';
import { useOwnerCardTranslation } from './TranslationParts';
import { api } from '../api';
import { citesFiles } from '../lib/evidenceFiles';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { pendingDecisionsQuery, taskEvidenceQuery } from '../lib/queries';
import { streamPoll } from '../lib/listBudget';
import { dateLocales } from '../lib/timeWords';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, useDecisionCardKeys } from './CardHotkey';
import { EvidenceFilesArea } from './EvidenceFiles';
import {
  decisionRowKey,
  type PendingDecisionQueue,
  type PendingDecisionRow,
  type RecordedDecisionRow,
  type SentToCoordinatorRow,
} from './DecisionRail';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The card that asks whether a task's submitted evidence settles it — composed by Orbit from the
 * pending read and answered at the decision door, with no agent between the two.
 *
 * WHY THIS IS NO LONGER A QUESTION AN AGENT ASKS
 * ----------------------------------------------
 * The same judgment used to reach a person as an AskUserQuestion: a submission resumed the project's
 * coordinator session, the model raised the ask, the press went back into the engine, and the model
 * then relayed it to `task_evidence_decide`. Measured on 2026-09-10 that relay alone was a p50 of
 * 15s between the press and the recorded row, and a turn that ended took its card with it. Nothing
 * in the loop needed a model: `GET /tasks/evidence-decisions/pending` already publishes the whole
 * row the question is about, and `POST /tasks/:taskId/evidence/decision` already takes the
 * browser's own credential. So this card is drawn from the one and presses the other — the shape
 * `CriteriaDecisionCard` has for the ruler.
 *
 * THE PROVENANCE MARK
 * -------------------
 * The criteria card's mark, for the criteria card's reason: a transcript is where an agent's words
 * appear, and the mark is the visible difference between Orbit asking and something in the
 * conversation asking. The title, the claim and the gaps ARE words somebody wrote into the record,
 * quoted as fields of the row; the frame around them, and what the buttons do, is Orbit's.
 *
 * NOTHING IS FROZEN INTO THE FRAME EXCEPT THE ADDRESS
 * ---------------------------------------------------
 * A card keeps one thing across renders — which version of which task's evidence it was drawn for,
 * `decisionRowKey`'s taskId@evidenceRevision, which is exactly what the door's compare-and-set is
 * against — and re-derives everything else from the read on every render
 * (`evidenceDecisionStanding`). A version answered in another window, displaced by a newer
 * revision, or not readable right now is therefore a conclusion about the read rather than local
 * state somebody has to remember to clear. The one fact the read cannot supply is this card's own
 * press, so the door's receipt for it is kept too: an answer given HERE reads as recorded, not as
 * answered somewhere else.
 *
 * AND ONE PLACE TO TYPE
 * ---------------------
 * The send-back's reason is an ordinary message to this conversation, and the composer at the
 * bottom of the screen already is one. So the second action grows no box: it arms that composer
 * (`WorkspaceView`'s `replyTo`), the bar there names what the next send answers, and that send
 * reaches this door as SEND_BACK + note instead of starting a turn. The card stays through it,
 * with `Confirm done` still live. The words the button uses are the ones the four other cards
 * that make this handoff use, because it is one control doing one thing.
 *
 * ONE ENTRY FOR ONE QUESTION
 * --------------------------
 * This is the only place on the web a verdict about evidence is pressed. `ApprovalPanel` takes no
 * AskUserQuestion for one — a question offering `Confirm completion` / `Send back` is an ordinary
 * question form — and the pinned strip points here instead of answering (`DecisionRail.tsx`). Two
 * entries for one question raced on 2026-09-09, and the loser came back
 * `EVIDENCE_JUDGMENT_ALREADY_DECIDED`.
 */

/** The card's heading. */
export const DECISION_ASK_HEADING = englishT('projects.evidenceDecisionAsk');
/** 'Confirm done' submits on the click itself. The generic form's pick-then-Submit exists for a form
 *  with several questions and several picks per question; in a two-way judgment it buys nothing
 *  but one more click between a reader and the thing they already decided. */
export const DECISION_CONFIRM_ACTION = englishT('projects.evidenceDecisionConfirm');
/** What the RECORD calls the second answer: the receipt line and the `Decision recorded` line quote
 *  it (`Send back · rev 2 · 09:31`). Deliberately not what the BUTTON says — the button says
 *  `Chat about this`, the word the four other cards that hand their reply to the composer use
 *  (`OWNER_SEND_BACK_ACTION`), because it is one control doing one thing. The record keeps the
 *  answer's own name, as the confirmation card's does (`Asked for more`). */
export const DECISION_SEND_BACK_ACTION = englishT('projects.evidenceDecisionSendBack');
/** What the composer's bar says it is about to send back, ahead of the task's own title. */
export const DECISION_SENDING_BACK_PREFIX = 'Sending back: ';
/** What the armed composer asks for. The door refuses a SEND_BACK carrying no note and writes
 *  nothing at all, and that note is what the next revision has to answer — so the box asks for
 *  exactly that, in the words the door's own refusal action uses. */
export const DECISION_SEND_BACK_LABEL = 'What does the next version have to show?';
/** What the second action promises, printed under the buttons rather than hidden in its tooltip: a
 *  touch screen has no hover, and a reader who cannot see this cannot tell whether pressing it
 *  closes the task. Two facts, and no third: where the sentence goes, and that nothing is settled
 *  by it. It is the same sentence the confirmation card prints, for its own door. */
export const DECISION_SEND_BACK_HINT = englishT('projects.evidenceDecisionSendBackHint');
/** The gaps that did not fit, counted rather than dropped: they are the body of this card. */
export const decisionGapsMore = (rest: number, t: TranslateFn = englishT): string =>
  t('projects.evidenceMore', { count: String(rest) });
/** Evidence from before the envelope has no claim at all; the line says so rather than rendering
 *  a blank where the card's lead should be. */
export const DECISION_NO_CLAIM = englishT('projects.evidenceDecisionNoClaim');
export const DECISION_NO_CRITERION = englishT('projects.evidenceDecisionNoCriterion');
export const DECISION_NO_GAPS = englishT('projects.evidenceDecisionNoGaps');
/** The heading over the criterion's own text. The question this card asks is whether this evidence
 *  settles THAT sentence, and a key is not a sentence — so the text leads the card and the key
 *  stays in the meta line, where identity belongs. */
export const DECISION_CRITERION_HEADING = englishT('projects.evidenceDecisionCriterion');
/** The submitter's own account, folded to one line with its length: the longest field on the card
 *  and the least decisive, kept whole and one press away. */
export const decisionClaimFold = (chars: number, t: TranslateFn = englishT): string =>
  t('projects.evidenceDecisionClaimFold', { count: String(chars) });
export const DECISION_CLAIM_HIDE = englishT('projects.evidenceDecisionClaimHide');

/** How many gaps the card shows before it starts counting. Three is what fits on a phone above the
 *  actions; the rest are one press away and the count is never hidden. */
const DECISION_GAPS_SHOWN = 3;
/** Where a claim stops being shown at rest. A claim is one sentence in the good case and a
 *  thousand-word implementation log in the bad one (measured: 1941 characters, 16× this number),
 *  and the bad one must not push the standard, the gaps and the actions off the screen — so past
 *  this length the account folds to a line saying how much of it there is. */
const DECISION_CLAIM_CLAMP = 120;

/** One machine-checkable statement about the row, in the row's own fields. */
interface DecisionCheck {
  ok: boolean;
  text: string;
  /** What the reader would go and look at: the standard itself, or the door's words for a check
   *  that did not hold. Null when the line says everything there is. */
  detail: string | null;
}

/**
 * The three things nobody has to take on faith, folded into one line.
 *
 * Each is a structured field the server already computed, so this is a reading of the row rather
 * than an opinion about it — which is exactly why they fold and the gaps do not: a check that held
 * is a reason to stop reading, and a gap is a reason to keep going.
 */
function decisionChecks(row: PendingDecisionRow, t: TranslateFn): DecisionCheck[] {
  const resolved = row.citations.filter((citation) => citation.resolved);
  const unresolved = row.citations.filter((citation) => !citation.resolved);
  return [
    {
      ok: row.decidability.decidable,
      text: t('projects.evidenceDecisionCheckCriterion'),
      detail: row.decidability.decidable
        ? (row.criterion ? `${row.criterion.key} · ${row.criterion.text}` : null)
        : row.decidability.refusal,
    },
    {
      ok: row.citations.length > 0 && unresolved.length === 0,
      text: t('projects.evidenceDecisionCheckCitations', { resolved: String(resolved.length), total: String(row.citations.length) }),
      detail:
        unresolved.length === 0
          ? null
          : unresolved.map((citation) => `${citation.ref}: ${citation.reason ?? t('projects.evidenceDecisionUnresolved')}`).join('\n'),
    },
    {
      ok: row.independence.independent,
      text: t('projects.evidenceDecisionCheckIndependent'),
      detail: row.independence.independent ? null : row.independence.disqualification,
    },
  ];
}

/** One row in the order a person decides in: what is claimed, what is admitted missing, and what
 *  was checked for them. Every visible string is a field of the row or a count of one. */
export function EvidenceDecisionFacts({ row }: { row: PendingDecisionRow }): JSX.Element {
  const { t, resolved } = useLocale();
  const [claimOpen, setClaimOpen] = useState(false);
  const [gapsOpen, setGapsOpen] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);

  const claim = row.claim.trim();
  const longClaim = claim.length > DECISION_CLAIM_CLAMP;
  const shownGaps = row.gaps.slice(0, DECISION_GAPS_SHOWN);
  const restGaps = row.gaps.slice(DECISION_GAPS_SHOWN);
  const checks = decisionChecks(row, t);
  const held = checks.filter((check) => check.ok).length;

  return (
    <>
      {/* The sentence being judged, in its own words and first. A reader asked whether this
          evidence settles a criterion cannot answer from the criterion's KEY, which is all this
          card used to carry — the text was two disclosures down, inside a machine check's detail. */}
      <div className="decision-ask-standard">
        <div className="decision-ask-standard-head">{t('projects.evidenceDecisionCriterion')}</div>
        <div className="decision-ask-standard-text">
          {row.criterion ? (
            row.criterion.text
          ) : (
            <span className="decision-ask-quiet">{t('projects.evidenceDecisionNoCriterion')}</span>
          )}
        </div>
      </div>

      {/* What the evidence is, right under what it is measured against. It is a block of its own and
          only when the version cites a file, so a card with none is the card it has always been. */}
      {citesFiles(row.citations) && (
        <EvidenceFilesArea taskId={row.taskId} revision={row.evidenceRevision} citations={row.citations} />
      )}

      {/* The body of the card. What the submitter says they did NOT establish is the part most
          likely to change the answer, so a narrow screen gives up everything folded below it
          before it gives up any of this — and what does not fit is COUNTED rather than dropped,
          one press from being read. */}
      <div className="decision-ask-gaps">
        <div className="decision-ask-gaps-head">
          {row.gaps.length === 0
            ? t('projects.evidenceDecisionNoGaps')
            : t('projects.evidenceDecisionGapsHead', { count: String(row.gaps.length) })}
        </div>
        {row.gaps.length > 0 && (
          <ul className="decision-ask-gaps-list">
            {shownGaps.map((gap, k) => (
              <li key={k}>{gap}</li>
            ))}
          </ul>
        )}
        {restGaps.length > 0 && (
          <>
            <button
              type="button"
              className="decision-ask-toggle"
              aria-expanded={gapsOpen}
              onClick={() => setGapsOpen(!gapsOpen)}
            >
              {gapsOpen ? t('common.showLess') : decisionGapsMore(restGaps.length, t)}
            </button>
            {gapsOpen && (
              <ul className="decision-ask-gaps-rest">
                {restGaps.map((gap, k) => (
                  <li key={k}>{gap}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      <div className="decision-ask-checks">
        <button
          type="button"
          className="decision-ask-toggle"
          aria-expanded={checksOpen}
          onClick={() => setChecksOpen(!checksOpen)}
        >
          {held === checks.length
            ? t('projects.evidenceDecisionChecked', { count: String(held) })
            : t('projects.evidenceDecisionCheckedSomeFailed', { count: String(held), failed: String(checks.length - held) })}
          <span className="decision-ask-caret" aria-hidden="true">{checksOpen ? '▴' : '▾'}</span>
        </button>
        {checksOpen && (
          <ul className="decision-ask-check-list">
            {checks.map((check, k) => (
              <li key={k} className={check.ok ? 'is-held' : 'is-broken'}>
                <span className="decision-ask-check-mark" aria-hidden="true">
                  {check.ok ? '✓' : '!'}
                </span>
                {check.text}
                {check.detail !== null && (
                  <div className="decision-ask-check-detail">{check.detail}</div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* The submitter's own account, last and folded when it is long. It used to lead the card,
          which put a paragraph of implementation detail between the reader and the gaps — the part
          most likely to change the answer — and the actions. A short one is still read where it
          stands; a long one is a line naming its own length. */}
      <div className="decision-ask-account">
        {claim === '' ? (
          <span className="decision-ask-quiet">{t('projects.evidenceDecisionNoClaim')}</span>
        ) : longClaim ? (
          <>
            <button
              type="button"
              className="decision-ask-toggle"
              aria-expanded={claimOpen}
              onClick={() => setClaimOpen(!claimOpen)}
            >
              {claimOpen ? t('projects.evidenceDecisionClaimHide') : decisionClaimFold(claim.length, t)}
              <span className="decision-ask-caret" aria-hidden="true">{claimOpen ? '▴' : '▾'}</span>
            </button>
            {claimOpen && <div className="decision-ask-claim">{claim}</div>}
          </>
        ) : (
          <div className="decision-ask-claim">{claim}</div>
        )}
      </div>

      <div className="decision-ask-meta">
        {`${row.taskId} · ${t('projects.evidenceDecisionRev', { revision: row.evidenceRevision })} · `}
        {row.criterion ? row.criterion.key : t('projects.evidenceDecisionNoCriterion')}
        {row.submittedAt ? ` · ${decisionReceiptTime(row.submittedAt, undefined, dateLocales(resolved))}` : ''}
      </div>
    </>
  );
}

/**
 * The two verdicts: confirm on one press, or say why it is going back — through the composer.
 *
 * There is no third: a press goes to the door, and not deciding yet is simply not pressing.
 *
 * WHY THE SECOND ONE OWNS NO BOX
 * ------------------------------
 * The reason is an ordinary message to this conversation, and the composer at the bottom of the
 * screen already is one. So `Chat about this` grows no textarea here: it arms that composer, the
 * bar there names what the next send answers, and that send reaches the decision door as
 * SEND_BACK + note instead of starting a turn. The door's "no note, no write" rule becomes the
 * composer's own refusal to send an empty line. Two places on screen taking the same sentence is
 * what this avoids — and it is the handoff the other four cards make.
 */
export function EvidenceDecisionActions({
  disabled,
  unproven = false,
  keys = false,
  onConfirm,
  onAcceptUnproven,
  onChatAbout,
}: {
  /** Whether no answer from here could succeed right now. Every control below follows it. */
  disabled: boolean;
  /** Whether the door would refuse a plain confirm (`unprovenClauses`): it goes dead, and accepting
   *  knowingly is offered beside it, with no key of its own. */
  unproven?: boolean;
  /** Whether this card holds the keyboard, and so shows the two keys on its buttons. Both buttons
   *  are one `disabled` here, so both keys come and go with it. */
  keys?: boolean;
  onConfirm: () => void;
  onAcceptUnproven?: () => void;
  /** Hand the reply to the composer; the reason is whatever is sent next. */
  onChatAbout: () => void;
}): JSX.Element {
  const { t } = useLocale();
  return (
    <>
      <CardActions className="decision-ask-actions">
        <CardActionButton tone="primary" disabled={disabled || unproven} onClick={onConfirm}>
          {t('projects.evidenceDecisionConfirm')}
          {keys && !disabled && !unproven && <span className="approval-kbd">{ENTER_HINT}</span>}
        </CardActionButton>
        {unproven && onAcceptUnproven && (
          <CardActionButton tone="secondary" disabled={disabled} onClick={onAcceptUnproven}>
            {t('projects.evidenceDecisionAcceptUnproven')}
          </CardActionButton>
        )}
        <CardActionButton tone="secondary" disabled={disabled} onClick={onChatAbout}>
          {t('sessions.ownerRequestChat')}
        </CardActionButton>
      </CardActions>
      {/* Under the buttons and not inside the second one's tooltip, for the reason the
          confirmation card gives: a touch screen never shows a hover. */}
      <div className="decision-ask-hint">{t('projects.evidenceDecisionSendBackHint')}</div>
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE SYSTEM CARD
   ───────────────────────────────────────────────────────────────────────────────────────────── */

/** The two answers the door takes. There is deliberately no third that leaves it pending. */
export type EvidenceDecision = 'CONFIRM' | 'SEND_BACK';

/** What the door returns once it has recorded one — read back, not recomputed here. */
export interface EvidenceDecisionResult {
  taskId: string;
  evidenceRevision: string;
  decision: EvidenceDecision;
  note: string | null;
  decidedAt: string;
}

/** The door's two refusals that mean "this card is out of date", in the door's own spelling. */
export const EVIDENCE_DECISION_ALREADY_DECIDED = 'EVIDENCE_JUDGMENT_ALREADY_DECIDED';
/** The door's code for a CONFIRM while a clause is unproven and no follow-up task is named for it. */
export const EVIDENCE_DECISION_UNPROVEN = 'EVIDENCE_JUDGMENT_GAP_WITHOUT_FOLLOW_UP';
export const EVIDENCE_DECISION_SUPERSEDED = 'EVIDENCE_JUDGMENT_EVIDENCE_SUPERSEDED';

/** What the mark says about itself: who composed the card, whose words are quoted on it, and where
 *  a press goes. */
export const EVIDENCE_PROVENANCE_TITLE = englishT('projects.evidenceDecisionProvenance');

/** The heading a card that can no longer be answered carries instead of `DECISION_ASK_HEADING`. */
export const EVIDENCE_DECISION_STALE_HEADING = englishT('projects.evidenceDecisionStaleHeading');
/** And the one for a card this browser could not re-derive just now. */
export const EVIDENCE_DECISION_UNREAD_HEADING = englishT('projects.evidenceDecisionUnreadHeading');
/** And the one for a card this reader has just answered. */
export const EVIDENCE_DECISION_RECORDED_HEADING = englishT('projects.evidenceDecisionRecordedHeading');

/** What a card keeps across renders: the version of the evidence it was drawn for, and nothing else. */
export type EvidenceDecisionAddress = Pick<PendingDecisionRow, 'taskId' | 'evidenceRevision'>;

/**
 * The rows this session gets a card for.
 *
 * `pending` is already scoped by the server to rows this session may decide. The first two checks
 * are the second half of that rule, read off the door's own answers carried on the row exactly as
 * the rail reads them; the third is this card's own — a conversation shows the judgments of the
 * project it coordinates, and a row from another project gets no card here. A row of a task a
 * session dispatched outside any project carries the one conversation its card is drawn in
 * (`ownerCard`), and gets a card there and nowhere else. A legacy row in no project, with no
 * `ownerCard`, gets none.
 */
export function evidenceDecisionCardRows(
  queue: PendingDecisionQueue | null | undefined,
  projectId: string | null | undefined,
  sessionId?: string | null,
): PendingDecisionRow[] {
  return (queue?.pending ?? []).filter((row) => drawnHere(row, projectId, sessionId));
}

/** The rule above, for one row of either group a card is drawn from. */
function drawnHere(
  row: PendingDecisionRow,
  projectId: string | null | undefined,
  sessionId: string | null | undefined,
): boolean {
  return (
    row.decidability.decidable
    && row.independence.independent
    && (row.ownerCard
      ? Boolean(sessionId) && row.ownerCard.sessionId === sessionId
      : Boolean(projectId) && row.projectId === projectId)
  );
}

/** The versions that waited and have since been handed to this conversation's coordinator, while
 *  it still holds them: one line each where its card was. This project's rows only. */
function sentToCoordinatorRows(
  queue: PendingDecisionQueue | null | undefined,
  projectId: string | null | undefined,
): SentToCoordinatorRow[] {
  return (queue?.sentToCoordinator ?? []).filter(
    (row) => Boolean(projectId) && row.projectId === projectId,
  );
}

/**
 * The session a press on this row's card decides as: the one its `ownerCard` names — the session
 * that dispatched the task, which did none of the work — or else the conversation it is pressed in.
 */
export function evidenceDecidingSession(
  row: Pick<PendingDecisionRow, 'ownerCard'>,
  sessionId: string,
): string {
  return row.ownerCard?.decidingSessionId ?? sessionId;
}

/**
 * Where one card stands RIGHT NOW, derived from the read and from nothing else.
 *
 *   * DECIDABLE — the version is in the read, and the read still says this session may answer it.
 *   * SUPERSEDED — it is gone, and the same task is in the read at a LATER revision. The door
 *     answers only a task's latest evidence, so every answer to this version would be refused; the
 *     later one is its own card.
 *   * ALREADY_DECIDED — it is gone and nothing later has taken its place: it was answered.
 *
 * `UNREAD` is not a state of the evidence but of this browser — the read has not come back — and a
 * card that cannot re-derive itself offers no action, because it cannot say one would succeed.
 */
export type EvidenceDecisionStanding =
  | { state: 'DECIDABLE'; address: EvidenceDecisionAddress; row: PendingDecisionRow }
  | { state: 'SUPERSEDED'; address: EvidenceDecisionAddress; replacement: PendingDecisionRow }
  | { state: 'ALREADY_DECIDED'; address: EvidenceDecisionAddress }
  | { state: 'UNREAD'; address: EvidenceDecisionAddress };

export function evidenceDecisionStanding(
  queue: PendingDecisionQueue | null | undefined,
  projectId: string | null | undefined,
  address: EvidenceDecisionAddress,
  sessionId?: string | null,
): EvidenceDecisionStanding {
  if (!queue) return { state: 'UNREAD', address };
  return standingAmong(evidenceDecisionCardRows(queue, projectId, sessionId), address);
}

/** The same three conclusions among the rows given. */
function standingAmong(
  rows: PendingDecisionRow[],
  address: EvidenceDecisionAddress,
): EvidenceDecisionStanding {
  const key = decisionRowKey(address);
  const row = rows.find((each) => decisionRowKey(each) === key) ?? null;
  if (row) return { state: 'DECIDABLE', address, row };
  const replacement =
    rows.find(
      (each) =>
        each.taskId === address.taskId
        && isLaterRevision(each.evidenceRevision, address.evidenceRevision),
    ) ?? null;
  if (replacement) return { state: 'SUPERSEDED', address, replacement };
  return { state: 'ALREADY_DECIDED', address };
}

/** Revisions are decimal strings of up to 19 digits, so they are compared as digits: a `Number`
 *  would round the large ones together. */
function isLaterRevision(candidate: string, than: string): boolean {
  return candidate.length === than.length ? candidate > than : candidate.length > than.length;
}

/** Which of three things the reader is looking at: a question, one that has moved on, or a card
 *  this browser could not re-derive. */
export function evidenceDecisionHeading(standing: EvidenceDecisionStanding, t: TranslateFn = englishT): string {
  if (standing.state === 'DECIDABLE') return t('projects.evidenceDecisionAsk');
  if (standing.state === 'UNREAD') return t('projects.evidenceDecisionUnreadHeading');
  return t('projects.evidenceDecisionStaleHeading');
}

/**
 * Why this card cannot be answered, addressed to the reader looking at its dead buttons.
 *
 * Each sentence names the refusal the door would give, because that is the fact: a reader told only
 * "you cannot" has been told the button is broken.
 */
export function evidenceDecisionStaleExplanation(standing: EvidenceDecisionStanding, t: TranslateFn = englishT): string | null {
  switch (standing.state) {
    case 'DECIDABLE':
      return null;
    case 'SUPERSEDED':
      return t('projects.evidenceDecisionSuperseded', {
        latest: standing.replacement.evidenceRevision,
        version: standing.address.evidenceRevision,
        code: EVIDENCE_DECISION_SUPERSEDED,
      });
    case 'ALREADY_DECIDED':
      return t('projects.evidenceDecisionAlreadyDecided', { code: EVIDENCE_DECISION_ALREADY_DECIDED });
    case 'UNREAD':
      return t('projects.evidenceDecisionUnread');
  }
}

/** The clauses of the standard a gap leaves unproven with no follow-up task. While there is one, the
 *  door refuses CONFIRM (`EVIDENCE_DECISION_UNPROVEN`) unless the owner accepts it knowingly. */
export function unprovenClauses(gapClauses: readonly EvidenceGapClause[] | undefined): string[] {
  return (gapClauses ?? []).filter((clause) => !clause.followUpTaskId).map((clause) => clause.criterionClause);
}

/** A refusal of a press, said as staleness when that is what the door's code means. `detail` replaces
 *  the door's own sentence where that one is addressed to an agent. */
export function evidenceDecisionRefusal(
  error: Error,
  t: TranslateFn = englishT,
): { stale: boolean; title: string; detail?: string } {
  // Duck-typed: `api()` rejects with an `ApiError` carrying the body's `code`, and nothing else
  // about the error class matters here.
  const code = (error as { code?: unknown }).code;
  if (code === EVIDENCE_DECISION_ALREADY_DECIDED) {
    return { stale: true, title: t('projects.evidenceDecisionRefusedAnswered') };
  }
  if (code === EVIDENCE_DECISION_SUPERSEDED) {
    return { stale: true, title: t('projects.evidenceDecisionRefusedSuperseded') };
  }
  if (code === EVIDENCE_DECISION_UNPROVEN) {
    return {
      stale: false,
      title: t('projects.evidenceDecisionRefused'),
      detail: t('projects.evidenceDecisionRefusedUnproven'),
    };
  }
  return { stale: false, title: t('projects.evidenceDecisionRefused') };
}

/** What an answer given from this card leaves on it: the door's receipt, in the card's own words. */
export function evidenceDecisionRecordedLine(result: EvidenceDecisionResult, t: TranslateFn = englishT): string {
  const action =
    result.decision === 'CONFIRM' ? t('projects.evidenceDecisionConfirm') : t('projects.evidenceDecisionSendBack');
  const revision = result.evidenceRevision;
  return result.note
    ? t('projects.evidenceDecisionRecordedNote', { action, revision, note: result.note })
    : t('projects.evidenceDecisionRecordedLine', { action, revision });
}

/**
 * The card. Presentational: it takes the standing and issues no request, so a static render can
 * assert what each state puts on screen.
 *
 * The actions are `CardAction`'s, under its one rule — an action that cannot succeed is `disabled`
 * rather than lit-and-refused — and every state but DECIDABLE is one where none can. The sentence
 * saying why sits above the dead row, so it reads as the reason the row is dead.
 */
export function EvidenceDecisionCard({
  ref,
  standing,
  busy = false,
  error = null,
  recorded = null,
  keys = false,
  onConfirm,
  onAcceptUnproven,
  onChatAbout,
}: {
  /** The card's own element, which is where its keyboard claim says it is drawn (`CardHotkey.ts`). */
  ref?: Ref<HTMLDivElement>;
  standing: EvidenceDecisionStanding;
  /** A press from this card is on its way to the door. */
  busy?: boolean;
  /** The door's refusal of the last press, when it refused. */
  error?: Error | null;
  /** The door's receipt for an answer given from this card, once there is one. */
  recorded?: EvidenceDecisionResult | null;
  /** Whether this card holds the keyboard — see `CardHotkey.ts`. A static render never does. */
  keys?: boolean;
  /** `Confirm done` presses the door from here. The other answer does not: it arms the composer,
   *  and the door is pressed by the send that follows. */
  onConfirm: () => void;
  /** `Accept anyway`, offered only while a clause is unproven: the same press, saying so. */
  onAcceptUnproven?: () => void;
  onChatAbout: () => void;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const decidable = standing.state === 'DECIDABLE' ? standing.row : null;
  // The claim and gaps are the agent's words (board 04-owner-cards.html): one flip for both.
  const translated = useOwnerCardTranslation(decidable?.translation);
  const shown = translated.shown;
  const row = decidable && shown
    ? { ...decidable, claim: shown.claim || decidable.claim, gaps: decidable.gaps.map((gap, i) => shown.gaps?.[i] || gap) }
    : decidable;
  const stale = recorded ? null : evidenceDecisionStaleExplanation(standing, t);
  const refusal = error ? evidenceDecisionRefusal(error, t) : null;
  const unproven = recorded ? [] : unprovenClauses(decidable?.gapClauses);
  return (
    // Where the rail's pointer lands: `revealDecisionCard` looks for this key, computed from its own
    // copy of the same row, so there is no map between the two to fall out of step.
    <div
      ref={ref}
      className="approval-card decision-ask evidence-decision"
      data-decision-row={decisionRowKey(standing.address)}
    >
      <div className="approval-head decision-ask-head">
        <span className="evidence-decision-heading">
          {recorded ? t('projects.evidenceDecisionRecordedHeading') : evidenceDecisionHeading(standing, t)}
        </span>
        {/* When the version on the card was submitted, beside the mark (board
            evidence-waits-for-coordinator: `FROM ORBIT · submitted 7:59 PM`). */}
        {decidable?.submittedAt ? (
          <span className="evidence-decision-submitted">{evidenceSubmittedLine(decidable.submittedAt, undefined, t, resolved)}</span>
        ) : null}
        <Tooltip content={t('projects.evidenceDecisionProvenance')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance">
            {t('projects.doneFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions decision-ask-body">
        <section className="decision-ask-q">
          {row ? (
            <>
              <div className="decision-ask-chip">{row.title}</div>
              <EvidenceDecisionFacts row={row} />
              {translated.foot}
            </>
          ) : (
            // The address and nothing else: a version that has left the read is not published any
            // more, and this card kept no copy of what it said.
            <div className="decision-ask-meta">
              {`${standing.address.taskId} · ${t('projects.evidenceDecisionRev', { revision: standing.address.evidenceRevision })}`}
            </div>
          )}
          {stale ? <p className="evidence-decision-stale">{stale}</p> : null}
          {unproven.length > 0 ? (
            <p className="evidence-decision-stale">
              {t('projects.evidenceDecisionUnproven', { clauses: unproven.join('; ') })}
            </p>
          ) : null}
          {error && refusal ? (
            <Alert
              className="evidence-decision-error"
              type={refusal.stale ? 'warning' : 'error'}
              title={refusal.title}
              description={refusal.detail ?? error.message}
            />
          ) : null}
          {recorded ? (
            <div className="decision-ask-picked">{evidenceDecisionRecordedLine(recorded, t)}</div>
          ) : (
            <EvidenceDecisionActions
              disabled={busy || row === null}
              unproven={unproven.length > 0}
              keys={keys}
              onConfirm={onConfirm}
              onAcceptUnproven={onAcceptUnproven}
              onChatAbout={onChatAbout}
            />
          )}
        </section>
      </div>
    </div>
  );
}

/** The body the door takes. `note` rides with a send-back and with nothing else. */
export interface EvidenceDecisionRequestBody {
  decidingSessionId: string;
  evidenceRevision: string;
  decision: EvidenceDecision;
  note?: string;
  sendAsWritten?: true;
  acceptUnproven?: true;
}

/**
 * The request one press makes, as data, so what goes to the door can be asserted without a network.
 *
 * Three bindings, and they are not the same kind of thing: `decidingSessionId` says where the answer
 * is given FROM — the door runs its independence check on that session, so an account owner gets no
 * shorter path than a coordinator does — the credential `api()` carries says WHO, and
 * `evidenceRevision` says WHICH version was read, which is the compare-and-set the door refuses
 * once that version is not the latest.
 */
export function evidenceDecisionRequest(
  row: EvidenceDecisionAddress,
  decidingSessionId: string,
  decision: EvidenceDecision,
  note?: string,
  /** Send as written, after the door refused the owner's note 422 TRANSLATION_FAILED. */
  sendAsWritten?: boolean,
  /** CONFIRM although a clause stays unproven: `Accept anyway`. */
  acceptUnproven?: boolean,
): { path: string; body: EvidenceDecisionRequestBody } {
  const reason = note?.trim() ?? '';
  return {
    path: `/tasks/${encodeURIComponent(row.taskId)}/evidence/decision`,
    body: {
      decidingSessionId,
      evidenceRevision: row.evidenceRevision,
      decision,
      ...(decision === 'SEND_BACK' && reason !== '' ? { note: reason } : {}),
      ...(sendAsWritten ? { sendAsWritten: true } : {}),
      ...(acceptUnproven ? { acceptUnproven: true } : {}),
    },
  };
}

/** The write, with the reader's own credential — no agent between the press and the door. */
export function sendEvidenceDecision(
  row: EvidenceDecisionAddress,
  decidingSessionId: string,
  decision: EvidenceDecision,
  note?: string,
  sendAsWritten?: boolean,
  acceptUnproven?: boolean,
): Promise<EvidenceDecisionResult> {
  const request = evidenceDecisionRequest(row, decidingSessionId, decision, note, sendAsWritten, acceptUnproven);
  return api<EvidenceDecisionResult>(request.path, { method: 'POST', body: request.body });
}

/**
 * One card and its own press: busy, refused and recorded belong to the card that was pressed.
 *
 * The press it makes is `Confirm done` only. A send-back is pressed at the composer, one level up,
 * so its busy, its refusal and its receipt belong to that press — this card is armed and left
 * standing, and its own confirm stays live.
 *
 * It is also where this card's keys are claimed, and the claim is per SLOT because this is the one
 * card of the four that can be on screen more than once — one per version of evidence — and two
 * asking versions must not both answer one press (`CardHotkey.ts`). The address this slot was drawn
 * for is the one the keys answer: a newer version's own slot answers its own.
 */
function EvidenceDecisionSlot({
  sessionId,
  standing,
  onSendBack,
}: {
  sessionId: string;
  standing: EvidenceDecisionStanding;
  /** Hand this version back to the composer to say why. */
  onSendBack: (row: PendingDecisionRow) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const answer = useMutation({
    mutationFn: ({ row, acceptUnproven }: { row: PendingDecisionRow; acceptUnproven: boolean }) =>
      sendEvidenceDecision(row, evidenceDecidingSession(row, sessionId), 'CONFIRM', undefined, undefined, acceptUnproven),
    // Re-read whichever way the door answered: a recorded decision leaves the queue, and a refusal
    // for staleness means the queue has moved. Returned rather than fired off, so the card stays
    // busy until the read it derives from has caught up with the press.
    onSettled: () =>
      qc.invalidateQueries({ queryKey: pendingDecisionsQuery(sessionId).queryKey }),
  });
  const confirm = (): void => {
    if (standing.state !== 'DECIDABLE') return;
    answer.mutate({ row: standing.row, acceptUnproven: false });
  };
  const acceptUnproven = (): void => {
    if (standing.state !== 'DECIDABLE') return;
    answer.mutate({ row: standing.row, acceptUnproven: true });
  };
  const chat = (): void => {
    if (standing.state !== 'DECIDABLE') return;
    onSendBack(standing.row);
  };
  // Enter follows the confirmation button's liveness. Chat about this leaves by the composer.
  const live = standing.state === 'DECIDABLE' && unprovenClauses(standing.row.gapClauses).length === 0
    && !answer.isPending && !answer.isSuccess;
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useDecisionCardKeys({
    confirmEnabled: live,
    onConfirm: confirm,
    anchor,
  });
  return (
    <EvidenceDecisionCard
      ref={anchor}
      standing={standing}
      busy={answer.isPending}
      error={answer.isError ? answer.error : null}
      recorded={answer.isSuccess ? answer.data : null}
      keys={keys}
      onConfirm={confirm}
      onAcceptUnproven={acceptUnproven}
      onChatAbout={chat}
    />
  );
}

/**
 * The wired cards: one per version of evidence this conversation has been shown, each re-derived on
 * every render.
 *
 * WHY THE CONVERSATION REMEMBERS ADDRESSES
 * ----------------------------------------
 * Built from `pending` alone, a card would VANISH the moment its version was answered in another
 * window or displaced by a newer one — indistinguishable, to somebody halfway through reading it,
 * from a render that broke. So the addresses shown here are kept, and only the addresses. A row in
 * the read is drawn on the render it arrives in rather than one render later; remembering it is for
 * after it leaves.
 *
 * Reloading the page forgets them, which is correct: a settled question needs no card.
 *
 */
export function SessionEvidenceDecisionCard({
  sessionId,
  projectId,
  onSendBack,
}: {
  /** The session a press decides FROM — unless the row's `ownerCard` names another — and the one
   *  the pending read is scoped to. */
  sessionId: string;
  /** The project this session coordinates, whose rows it draws cards for. Every session also draws
   *  the cards of tasks dispatched outside any project that the read places in it (`ownerCard`). */
  projectId: string | null | undefined;
  /** Arm the bottom composer to send this version back, given the row it is about: it is handed
   *  the row, and the send that follows presses the door with the typed reason. The card stays
   *  put, with its own `Confirm done` still live — pressing that is the other way out. */
  onSendBack: (row: PendingDecisionRow) => void;
}): JSX.Element | null {
  const [seen, setSeen] = useState<SeenVersion[]>([]);
  const pending = useQuery({
    ...pendingDecisionsQuery(sessionId),
    enabled: Boolean(sessionId),
    refetchInterval: streamPoll(20_000),
  });
  const queue = pending.data ?? null;
  useEffect(() => {
    setSeen((previous) => rememberVersions(previous, queue, projectId, sessionId));
  }, [queue, projectId, sessionId]);

  // A version this conversation has decided is drawn in the transcript as its receipt, at the
  // moment it was decided (`EvidenceDecisionReceipt`), so its card goes — the one just pressed
  // included, which would otherwise sit under that receipt saying the same thing.
  const receipted = new Set((queue?.decided ?? []).map(decisionRowKey));
  // A read that failed is not an empty queue: every card derives UNREAD from it rather than
  // concluding its version was answered.
  const read = pending.isError ? null : queue;
  const slots = rememberVersions(seen, queue, projectId, sessionId)
    .filter((version) => !receipted.has(decisionRowKey(version)))
    .flatMap((version) => {
      const key = decisionRowKey(version);
      const slot = evidenceSlot(read, projectId, version, {
        asked: version.asked,
      }, sessionId);
      return slot === null ? [] : [{ key, slot }];
    });
  if (slots.length === 0) return null;
  return (
    <>
      {slots.map(({ key, slot }) =>
        slot.kind === 'SENT' ? (
          <SentToCoordinatorLine key={key} sent={slot.sent} />
        ) : (
          <EvidenceDecisionSlot
            key={key}
            sessionId={sessionId}
            standing={slot.standing}
            onSendBack={onSendBack}
          />
        ))}
    </>
  );
}

/** A version this conversation has drawn something for, and whether it was ever a question put to
 *  the reader here — in `pending` — rather than a delivery receipt. */
type SeenVersion = EvidenceDecisionAddress & { asked: boolean };

/**
 * The versions remembered so far, with whatever this read adds: the questions first, in the read's
 * order, then the versions handed to the coordinator. Returns the
 * same array when nothing is new, so the effect that keeps it settles.
 */
function rememberVersions(
  previous: SeenVersion[],
  queue: PendingDecisionQueue | null | undefined,
  projectId: string | null | undefined,
  sessionId: string,
): SeenVersion[] {
  const asked = evidenceDecisionCardRows(queue, projectId, sessionId);
  const askedKeys = new Set(asked.map(decisionRowKey));
  const arrived: EvidenceDecisionAddress[] = [
    ...asked,
    ...sentToCoordinatorRows(queue, projectId),
  ];
  const known = new Set<string>();
  let changed = false;
  const next = previous.map((version) => {
    const key = decisionRowKey(version);
    known.add(key);
    if (version.asked || !askedKeys.has(key)) return version;
    // A delivered version is now the reader's question: keep its place, remembered as asked.
    changed = true;
    return { ...version, asked: true };
  });
  for (const row of arrived) {
    const key = decisionRowKey(row);
    if (known.has(key)) continue;
    known.add(key);
    changed = true;
    next.push({ taskId: row.taskId, evidenceRevision: row.evidenceRevision, asked: askedKeys.has(key) });
  }
  return changed ? next : previous;
}

/** How one version this conversation has drawn is drawn now. */
type EvidenceSlot =
  /** A question put to this reader, or one that has since moved on. */
  | { kind: 'CARD'; standing: EvidenceDecisionStanding }
  /** Handed to the coordinator, which holds it. */
  | { kind: 'SENT'; sent: SentToCoordinatorRow };

/** Derive a remembered question or delivery receipt from the current read. */
function evidenceSlot(
  read: PendingDecisionQueue | null,
  projectId: string | null | undefined,
  address: EvidenceDecisionAddress,
  { asked }: { asked: boolean },
  sessionId?: string | null,
): EvidenceSlot | null {
  const card = asked;
  if (!read) return card ? { kind: 'CARD', standing: { state: 'UNREAD', address } } : null;
  const key = decisionRowKey(address);
  const questions = evidenceDecisionCardRows(read, projectId, sessionId);
  if (questions.some((row) => decisionRowKey(row) === key)) {
    return { kind: 'CARD', standing: standingAmong(questions, address) };
  }
  const sent = sentToCoordinatorRows(read, projectId).find((row) => decisionRowKey(row) === key);
  if (sent) return { kind: 'SENT', sent };
  return card
    ? { kind: 'CARD', standing: standingAmong(questions, address) }
    : null;
}

/** What a version that waited says once it is handed over, ahead of when. */
export const EVIDENCE_DECISION_SENT_TO_COORDINATOR = englishT('projects.evidenceDecisionSentToCoordinator');

/** The one line a version that waited leaves once it is handed to the coordinator. */
export function sentToCoordinatorLine(
  deliveredAt: string,
  now?: Date,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
): string {
  return `${t('projects.evidenceDecisionSentToCoordinator')} · ${decisionReceiptTime(deliveredAt, now, dateLocales(language))}`;
}

/** A version that waited, once it is handed to the coordinator: one line where its card was. */
function SentToCoordinatorLine({ sent }: { sent: SentToCoordinatorRow }): JSX.Element {
  const { t, resolved } = useLocale();
  return (
    <div className="evidence-sent" data-sent-row={decisionRowKey(sent)}>
      <Tooltip content={sent.title} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className="evidence-sent-line">
          <ArrowRightOutlined aria-hidden="true" />
          {sentToCoordinatorLine(sent.deliveredAt, undefined, t, resolved)}
        </span>
      </Tooltip>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE RECEIPT
   ───────────────────────────────────────────────────────────────────────────────────────────── */

/** A receipt's heading when a run of this session, rather than the owner, recorded the decision. */
export const EVIDENCE_DECISION_AGENT_RECORDED_HEADING = englishT('projects.evidenceDecisionAgentRecorded');
/** The receipt's verdict-first headings on the compact quiet card. */
export const DECISION_RECEIPT_CONFIRMED = englishT('projects.evidenceReceiptConfirmed');
export const DECISION_RECEIPT_SENT_BACK = englishT('projects.evidenceReceiptSentBack');
/** The fold over the evidence a receipt answered, and what it says while that is read. */
export const DECISION_RECEIPT_OPEN = englishT('projects.evidenceReceiptOpen');
export const DECISION_RECEIPT_HIDE = englishT('projects.evidenceReceiptHide');
export const DECISION_RECEIPT_LOADING = englishT('projects.evidenceReading');
export const DECISION_RECEIPT_UNREAD = englishT('projects.evidenceReceiptUnread');
export const DECISION_RECEIPT_REASON = englishT('projects.evidenceReceiptReasonLabel');
/** The label over a confirm's note: it is not a reason anything was sent back. */
export const DECISION_RECEIPT_NOTE = englishT('projects.evidenceReceiptNoteLabel');
/** Quiet provenance mark for settled receipts (distinct from the amber active-prompt badge). */
export const DECISION_RECEIPT_PROVENANCE = 'ORBIT';

/** When a receipt says it was decided: the clock on the day it happened, the date as well after. `locales` is the
 *  interface's (`dateLocales`), or the browser's own when left out. */
export function decisionReceiptTime(decidedAt: string, now: Date = new Date(), locales: string[] = []): string {
  const at = new Date(decidedAt);
  // `numeric` hour, as the transcript's own times read ("7:14 PM", not "07:14 PM").
  const time = at.toLocaleTimeString(locales, { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.toLocaleDateString(locales, { month: 'numeric', day: 'numeric' })} ${time}`;
}

/** When the card's version was submitted, as the card's head says it. */
export function evidenceSubmittedLine(
  submittedAt: string,
  now?: Date,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
): string {
  return t('projects.evidenceSubmitted', { time: decisionReceiptTime(submittedAt, now, dateLocales(language)) });
}

/** The receipt's line: which answer, to which version, and when. */
export function decisionReceiptLine(
  decided: RecordedDecisionRow,
  now?: Date,
  t: TranslateFn = englishT,
  language: UiLanguage = 'en',
): string {
  const action = decided.decision === 'CONFIRM' ? t('projects.evidenceDecisionConfirm') : t('projects.evidenceDecisionSendBack');
  return [
    action,
    t('projects.evidenceDecisionRev', { revision: decided.evidenceRevision }),
    decisionReceiptTime(decided.decidedAt, now, dateLocales(language)),
  ].join(' · ');
}

/** The claim and gaps of the revision a receipt answered, read out of its stored envelope. */
function receiptFacts(
  evidence: Record<string, unknown> | undefined,
): { claim: string; gaps: string[]; unproven: string[] } {
  const claim = evidence?.claim;
  const gaps = evidence?.gaps;
  const gapClauses = evidence?.gapClauses;
  return {
    claim: typeof claim === 'string' ? claim.trim() : '',
    gaps: Array.isArray(gaps) ? gaps.filter((gap): gap is string => typeof gap === 'string') : [],
    unproven: unprovenClauses(Array.isArray(gapClauses) ? gapClauses as EvidenceGapClause[] : undefined),
  };
}

/**
 * What a decision recorded from this conversation leaves in it, drawn where the decision was made.
 *
 * WHY THIS IS NOT THE CARD
 * ------------------------
 * A card's question leaves the pending read the moment it is answered, and the card remembered it
 * only for as long as the page did — so a reload took the decision out of the conversation
 * altogether. A receipt is drawn from the decision row (`decided` on the same read), which every
 * reload and every device reads back, and it is folded to one line because it is a record now, not
 * a question. The evidence it answered is fetched only when it is opened: receipts ride every poll
 * of the pending read, and the claim and gaps do not need to.
 */
export function EvidenceDecisionReceipt({ decided }: { decided: RecordedDecisionRow }): JSX.Element {
  const { t, resolved } = useLocale();
  const [open, setOpen] = useState(false);
  const revisions = useQuery({ ...taskEvidenceQuery(decided.taskId), enabled: open });
  const answered = revisions.data?.find((each) => each.revision === decided.evidenceRevision);
  const facts = answered ? receiptFacts(answered.evidence) : null;
  const isConfirm = decided.decision === 'CONFIRM';
  const taskPublic = routeId(decided.taskId);
  const name = useDecidedBy()(decided.decidedById);
  const byWho = decided.decidedByType === 'AGENT' ? t('projects.evidenceReceiptByAgent')
    : name ? t('projects.evidenceReceiptByMember', { name }) : t('projects.evidenceReceiptByYou');
  const noteLabel = t(isConfirm ? 'projects.evidenceReceiptNoteLabel' : 'projects.evidenceReceiptReasonLabel');
  return (
    <div
      className="approval-card decision-ask evidence-decision evidence-decision-receipt"
      data-decision-receipt={decisionRowKey(decided)}
      data-decision={decided.decision}
    >
      <div className="evidence-decision-receipt-main">
        <div className="evidence-decision-receipt-top">
          <span
            className={`evidence-decision-receipt-mark ${isConfirm ? 'is-confirm' : 'is-send-back'}`}
            aria-hidden="true"
          >
            {isConfirm ? '✓' : '↩'}
          </span>
          <span className="evidence-decision-receipt-verdict">
            {t(isConfirm ? 'projects.evidenceReceiptConfirmed' : 'projects.evidenceReceiptSentBack')}
          </span>
          <span className="evidence-decision-receipt-meta">
            {`· ${t('projects.evidenceDecisionRev', { revision: decided.evidenceRevision })} · ${byWho}`}
          </span>
          <span className="evidence-decision-receipt-right">
            <span className="evidence-decision-receipt-time">
              {decisionReceiptTime(decided.decidedAt, undefined, dateLocales(resolved))}
            </span>
            <Tooltip content={t('projects.evidenceDecisionProvenance')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
              <span className="criteria-provenance is-quiet">
                {DECISION_RECEIPT_PROVENANCE}
              </span>
            </Tooltip>
          </span>
        </div>
        <div className="evidence-decision-receipt-subject">
          {taskPublic ? (
            <AppLink
              className="evidence-decision-receipt-title"
              to={`/tasks/${encodeURIComponent(taskPublic)}`}
            >
              <span>{decided.title}</span>
              <span className="evidence-decision-receipt-ext" aria-hidden="true">↗</span>
            </AppLink>
          ) : (
            <span className="evidence-decision-receipt-title">{decided.title}</span>
          )}
          <button
            type="button"
            className="decision-ask-toggle evidence-decision-receipt-toggle"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? t('projects.evidenceReceiptHide') : t('projects.evidenceReceiptOpen')}
            <span className="decision-ask-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
          </button>
        </div>
      </div>
      {open ? (
        <div className="evidence-decision-receipt-body">
          {/* Folded with the evidence: a record is two lines at rest, and its note can be thirty. */}
          {decided.note ? (
            <div className="evidence-decision-receipt-note">
              <strong>{`${noteLabel}:`}</strong>{' '}{decided.note}
            </div>
          ) : null}
          {revisions.isPending ? (
            <div className="decision-ask-quiet">{t('projects.evidenceReading')}</div>
          ) : facts === null ? (
            <p className="evidence-decision-stale">{t('projects.evidenceReceiptUnread')}</p>
          ) : (
            <>
              <div className="decision-ask-claim evidence-decision-receipt-claim">
                {facts.claim === '' ? (
                  <span className="decision-ask-quiet">{t('projects.evidenceDecisionNoClaim')}</span>
                ) : (
                  facts.claim
                )}
              </div>
              {/* The one place an older version's files can be seen, and so where they are seen to expire:
                  the latest version's do not (§2.8), and only the latest is ever a card. */}
              {answered?.citations && citesFiles(answered.citations) ? (
                <EvidenceFilesArea
                  taskId={decided.taskId}
                  revision={decided.evidenceRevision}
                  citations={answered.citations}
                />
              ) : null}
              <div className="decision-ask-gaps">
                <div className="decision-ask-gaps-head">
                  {facts.gaps.length === 0
                    ? t('projects.evidenceDecisionNoGaps')
                    : t('projects.evidenceDecisionGapsHead', { count: String(facts.gaps.length) })}
                </div>
                {facts.gaps.length > 0 && (
                  <ul className="decision-ask-gaps-list">
                    {facts.gaps.map((gap, k) => (
                      <li key={k}>{gap}</li>
                    ))}
                  </ul>
                )}
              </div>
              {/* A confirm of a version with such a gap is only ever the owner's knowing acceptance. */}
              {isConfirm && facts.unproven.length > 0 ? (
                <p className="evidence-decision-stale">
                  {t('projects.evidenceReceiptAcceptedUnproven', { clauses: facts.unproven.join('; ') })}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
