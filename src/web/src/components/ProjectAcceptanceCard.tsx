import { DownOutlined } from '@ant-design/icons';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from './Markdown';
import remarkGfm from 'remark-gfm';
import { api, fetchAttachmentObjectUrl } from '../api';
import { MarkdownImage, MarkdownLink, transcriptUrlTransform } from './Transcript';
import { DEFAULT_MAIN_BRANCH, mainBranchName } from '../lib/projectStart';
import { useMediaQuery } from '../lib/useMediaQuery';
import { criterionTextIn } from '../lib/translation';
import { rehypeReferenceGaps } from '../lib/markdownLinks';
import { useOwnerCardTranslation } from './TranslationParts';
import { AppLink } from './AppLink';
import { ProjectTaskLink } from './ProjectTaskLink';
import { TaskStatusPill } from './TaskStatusPill';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Skeleton } from './ui/Skeleton';
import { Menu } from './ui/Menu';
import { ConfirmCriterionDialog } from './ConfirmCriterionDialog';
import { PROJECT_RULING_COPY, type createTranslator, type ProjectRulingView } from '@orbit/shared';
import {
  criterionLandingHalfSentence,
  movedByLine,
  movedOutLead,
  screenshotCount,
  formatDoneDate,
  formatDoneDateTime,
  startCriterionCheck,
  withdrawCriterionConfirmation,
  type CriterionConfirmationStanding,
  type CriterionConfirmationView,
  type CriterionMovedFrom,
  type CriterionMovedOut,
  type CriterionSatisfiedBy,
  type ProjectDoneCriterion,
} from '../lib/projectDone';
import type { CriterionLandingReason, ProjectTextTranslation } from '@orbit/shared';
import { cardAgo } from '../lib/cardAgo';
import { useLocale } from '../lib/locale';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import './ui/Typography.css';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What this project is held to, drawn from `GET /projects/:id` → `acceptanceCriteriaItems`.
 *
 * The rest of a project page counts tasks, which is a PROCESS measure: it reaches 100% whether or
 * not anything the project was stated for was ever checked. This card is the other half of that
 * question — the stated conditions themselves.
 *
 * Until 2026-09-03 it also drew a verdict per row, a pass ratio and a meter. Migration 0229
 * removed the project acceptance judgment on the account owner's instruction, so there is nothing
 * left that concludes anything about a criterion. A badge reading "Unjudged" on every row forever
 * would be a score dressed as a status, which is why that whole rail went.
 *
 * WHAT A ROW SAYS NOW, AND WHY IT IS NOT THAT COMING BACK
 * ------------------------------------------------------
 * Each row also reports whether the WORK filed under its criterion has met it, and where that
 * work is. NO PRINCIPAL WROTE ANY OF IT. There is no field anybody sets, no decision anybody
 * records and nothing to overrule: `satisfied`, `unmet` and `landing` are COMPUTED by the project
 * read, out of which tasks declare they serve this criterion, whether each of those tasks has
 * settled by the criterion IT declared, and whether a merge receipt exists for that work. Delete
 * the tasks and the answer changes; nobody has an opinion to revise.
 *
 * That distinction is invisible on a screen, so the drawing is what has to carry it, and the rules
 * are the ones 0229's removal implies:
 *
 *  - No ratio. Not in the head, not anywhere: "3 / 5 met" is the pass count under a new name.
 *  - No meter, no bar, no gauge.
 *  - No per-row badge that reads as a score. A row states its condition and then says, in words,
 *    what its work has done — never a pill a reader scans for a colour.
 *  - Nothing here is a verdict on what a criterion SAYS. The text is never judged; only the work
 *    filed under it is read, and the note under the list keeps saying so.
 *
 * `landing` is the fourth fact and the one most easily drawn wrong: it is not a boolean. LANDED
 * means a merge receipt puts the work on the default branch, and UNKNOWN means no receipt says
 * anything either way — never "not landed", because work lands without leaving a receipt. Drawing
 * UNKNOWN as a red "not merged" would be a false red invented by this file.
 *
 * HOW A ROW IS DRAWN, AND WHY IT IS DRAWN THAT WAY
 * -----------------------------------------------
 * The first version of this said all of it at 12px in the third grey. It was true and nobody saw
 * it — a fifty-three row list whose only landmark was an ordinal, with the answer set smaller than
 * the question. What replaced it, and the reason for each:
 *
 *  - ONE mark per row, and it is the ordinal itself: a disc filled for met, a 2px ring for unmet,
 *    a dashed ring for a criterion the read did not answer for. SHAPE BEFORE HUE — fill and stroke
 *    keep the three apart in greyscale and for a reader who cannot separate the colours, so hue is
 *    a second signal and never the only one. The unmet ring is near-black rather than grey because
 *    it then outweighs the filled disc, which puts the visual weight on the rows still wanting
 *    work. Until 2026-09-06 the state was a separate 10px dot BESIDE the number; on a phone, where
 *    the number is a 36px disc, that put two circles in the gutter with the meaningless one 3.6x
 *    the size of the meaningful one, and the dot read as a bullet. Nothing but the ordinal goes
 *    inside the mark: a tick or a cross would turn it into the verdict badge 0229 deleted.
 *  - The state sentence at the standing line's size, not the row text's: it answers the row, it
 *    does not compete with it. UNMET IS NOT RED. A project stated this morning has met none of
 *    its criteria and has failed nothing; fifty-three red rows would tell its owner the project
 *    was broken. It gets weight — full text colour at 600 — which also clears AA at 13px, where
 *    the warning token (3.7 : 1) does not.
 *  - Landing only beside work that HAS met its criterion, where both values are printed and the
 *    receiptless one is drawn heavier. A reader whose criterion is still open is not asking where
 *    the unfinished work merged to.
 *  - `requiredAction` and the clause codes as sentences, with the code kept on `title`. Neither
 *    vocabulary is something a person opening a project page agreed to learn.
 *  - The blocking task as a link, because knowing which task and not being able to open it is the
 *    whole of what that line is for.
 *  - The owner's `verificationMethod` behind a disclosure that renders nothing until it is opened.
 *
 * THIS IS THE PROJECT PAGE'S ONE HOME FOR THE CRITERIA. It used to render them twice, once as the
 * authored legacy `acceptanceCriteria` text under its own heading and again here; 0229 removed
 * that text column too, and the per-item rows are the whole of it.
 *
 * THE CONFIRMATION IS NOT ON THIS CARD
 * ------------------------------------
 * From 2026-09-08 a region under the note carried the account owner's confirmation that the whole
 * set expresses what the project is for (`CONFIRM_ACCEPTANCE_CRITERIA`). The owner removed it on
 * 2026-09-11: the project's goal puts that question in the coordinator conversation, where
 * `AcceptanceConfirmationCard.tsx` asks it, and the same button here would be a second
 * confirmation surface. Nobody writes anything on this card, and it reads only the project
 * document.
 */

/** One task standing between a criterion and its work having met it, and the one thing that
 *  would move it. `requiredAction` is the code every completion refusal already quotes, so the
 *  reader is told what settles that task rather than only that it is unfinished. A public project
 *  page is told how the task stands instead (`status`): what settles a task is its owner's to act on. */
export interface CriterionBlockingTask {
  taskId: string;
  title: string;
  requiredAction?: string;
  status?: string;
}

/** One clause that does not hold, and the work holding it open. `heldUpBy` is empty for the
 *  clause whose whole content is that there is nobody to name. A public project page names the
 *  work and not the clause. */
export interface CriterionUnmetReason {
  clause?: string;
  heldUpBy?: CriterionBlockingTask[];
}

/** One stated criterion, as the project document reports it.
 *
 *  Everything below `revision` is DERIVED by the read rather than authored — see the card comment
 *  — and every one of them is optional, because a criterion the read did not answer for arrives
 *  without them, and a card that invented a state for it would be inventing the answer. */
export interface AcceptanceCriterionItem {
  id: string;
  ordinal: number;
  text: string;
  revision: number;
  satisfied?: boolean;
  unmet?: CriterionUnmetReason[];
  landing?: string;
  /** Why its work is where it is (`derivedDone.criteria[].landingReason`), joined in by the project
   *  page. When present it decides the landing half-sentence, in the Done card's words (D2 A); absent
   *  — a public page, an older server — the row falls back to `landing`. */
  landingReason?: CriterionLandingReason | null;
  /** How the OWNER said anybody would know this criterion holds, authored beside the criterion
   *  itself. Not derived and not judged by it: it is the instruction, and until now the card
   *  printed none of it. Null for a criterion whose author left it unanswered. */
  verificationMethod?: string | null;
  /** How it is met (migration 0545): by its tasks (the default) or by a confirmation. */
  satisfiedBy?: CriterionSatisfiedBy;
  /** Where its confirmation stands — a CONFIRMATION criterion only. */
  confirmation?: CriterionConfirmationStanding | null;
  completionCriterionOverrideReason?: string | null;
  /** Where it came from, when it was moved here from another project (board 02 I). */
  movedFrom?: CriterionMovedFrom | null;
}

/** The parts of the project detail document this card reads. */
interface ProjectAcceptanceDetail {
  acceptanceCriteriaItems?: AcceptanceCriterionItem[];
  /** The criteria's text in the owner's language (Settings › Translation). */
  translation?: ProjectTextTranslation | null;
  /** The criteria this project moved out to a follow-up (board 02 G). */
  criteriaMovedOut?: CriterionMovedOut[];
  /** The owner rulings still live, oldest first (coordinator handoff v2 §2). */
  rulings?: ProjectRulingView[];
  /** The settings half of the project's integration line, which this document already carries: the
   *  branch a criterion's work can be met ON without being on main (§7.4 V11), and the project's main
   *  branch, which the landings name. */
  integration?: { ref?: string | null; upstreamRef?: string | null };
  /** The unified done read, whose criteria carry `landingReason` (the items do not). */
  derivedDone?: { criteria?: Pick<ProjectDoneCriterion, 'definitionId' | 'landingReason'>[] };
}

/** Each criterion with its `landingReason` from the done read, matched by id. */
export function withLandingReasons(
  criteria: AcceptanceCriterionItem[],
  derivedDone: ProjectAcceptanceDetail['derivedDone'],
): AcceptanceCriterionItem[] {
  const reasons = derivedDone?.criteria;
  if (!Array.isArray(reasons)) return criteria;
  const byId = new Map(reasons.map((c) => [c.definitionId, c.landingReason]));
  return criteria.map((c) => (byId.has(c.id) ? { ...c, landingReason: byId.get(c.id) ?? null } : c));
}

/** How many criteria a card lists before it stops and says how many more there are. Twelve rather
 *  than all of them because the section sits between the goal and the task list: a 53-criterion
 *  project would otherwise push the rest of the page off the screen. */
export const CRITERIA_PREVIEW = 12;

/** A project detail page on a phone should establish the section and then let the task content
 *  continue. Four rows are enough to show the shape without a seven- or fifty-three-item list
 *  taking over the first visit; the disclosure below names exactly what remains.
 *
 *  This limit is now the ONLY thing bounding the section's height, because a phone row draws its
 *  criterion whole. Until 2026-09-03 each row also clamped to three lines behind a per-row
 *  chevron; on a 393px screen that cut every criterion mid-clause while saving almost nothing —
 *  the rows already ran to three lines, so the clamp bought about a hundred pixels in exchange
 *  for making every condition unreadable until it was tapped. A criterion read half-way is not
 *  read, so the whole of it is what a row shows. */
export const MOBILE_CRITERIA_PREVIEW = 4;

/** Kept identical to the acceptance media block in index.css. This is narrower than the app's
 *  960px master/detail breakpoint: a tablet has enough reading width for the desktop list. */
export const ACCEPTANCE_PHONE_QUERY = '(max-width: 560px)';

/** Said about the WORK, never about the criterion: the read folds task rows, and "met" is those
 *  rows agreeing rather than anybody's finding. Words in the row's own type size — a pill here
 *  would be the badge 0229 deleted, wearing a derivation's clothes. */
const MET = 'projects.acceptMet';
const NOT_MET = 'projects.acceptNotMet';

/** Which way the row's one mark is drawn. THREE states, not two: `satisfied === undefined` is the
 *  read declining to answer, and it gets a dashed ring of its own rather than the unmet ring —
 *  "no answer" and "the answer is no" are different things and the drawing may not merge them. */
function markState(satisfied: boolean | undefined): string {
  if (satisfied === undefined) return 'is-unanswered';
  return satisfied ? 'is-met' : 'is-unmet';
}

/** Each clause as a sentence. The codes are the read's vocabulary and a person looking at a
 *  project page has not agreed to learn it. An unrecognised clause prints as itself rather than
 *  vanishing: a browser held open across a deploy is how that happens, and dropping a reason
 *  would under-report exactly when there is more to say. */
const UNMET_CLAUSE = {
  NO_WORK_SERVES_IT: 'projects.acceptClauseNoWork',
  SERVING_WORK_UNSETTLED: 'projects.acceptClauseUnsettled',
  DECLARATION_STALE: 'projects.acceptClauseStale',
} as const satisfies Record<string, string>;

/** A code's catalog key in a table above or below, or undefined for one this build does not know. */
function keyOf<T extends Record<string, string>>(table: T, code: string): T[keyof T] | undefined {
  return Object.hasOwn(table, code) ? table[code as keyof T] : undefined;
}

function clauseWords(clause: string, t: TranslateFn): string {
  const key = keyOf(UNMET_CLAUSE, clause);
  return key ? t(key) : clause;
}

/** The landing lane, which has no third value to print, said as the tail of the state sentence
 *  rather than as a claim of its own — lower case because it continues "Met by its work ·".
 *  UNKNOWN is the ABSENCE of evidence — work lands without leaving a receipt — so it is drawn as
 *  nobody having said either way, and never as not landed.
 *
 *  It is printed ONLY beside work that has met its criterion. A reader looking at a criterion
 *  nothing has settled yet is not asking where that unfinished work merged to, and answering
 *  anyway put a second sentence on every row that had nothing to do with why the row was open. */
const LANDING = {
  UNKNOWN: 'projects.acceptLandingUnknown',
} as const satisfies Record<string, string>;

/** The third landing value, which needs the branch to say anything at all (contract §7.4 V11).
 *
 *  It is the one this card most needed and could not express: work that HAS met its criterion and
 *  is sitting on the project's own branch. The old vocabulary had two words for it and both were
 *  wrong — `landed on the default branch` claims it shipped, `no merge receipt either way` claims
 *  nobody knows. The tail is drawn warn, not because anything is broken, but because "not on main
 *  yet" is the part a reader skimming a green row has to see. */
const ON_INTEGRATION_LINE = 'ON_INTEGRATION_LINE';

function landingSentence(
  landing: string,
  ref: string | null | undefined,
  main: string,
  t: TranslateFn,
): { text: string; tail?: string } {
  if (landing === ON_INTEGRATION_LINE) {
    return {
      text: ref ? t('projects.acceptLandingOn', { branch: ref }) : t('projects.acceptLandingOnProjectBranch'),
      tail: t('projects.acceptLandingNotOn', { main }),
    };
  }
  // Landed is on the project's main branch, by name.
  if (landing === 'LANDED') return { text: t('projects.acceptLandingOn', { branch: main }) };
  const key = keyOf(LANDING, landing);
  return { text: key ? t(key) : landing };
}

/** The landing value that is drawn heavier than the other. A criterion its work has MET, with no
 *  receipt putting that work on the default branch, is precisely the false green this card exists
 *  to keep visible — so it is given full text colour while the ordinary answer stays receded.
 *  Both are printed: the difference between settled and landed has to be readable, and silence
 *  cannot express a difference. */
const LANDING_FLAGGED = 'UNKNOWN';

/** What would settle one blocking task, as a sentence. `requiredAction` is a code out of the
 *  completion table every refusal quotes, and it reads as one; somebody looking at a project page
 *  has not agreed to learn that vocabulary any more than they agreed to learn the clause codes.
 *  The code stays on `title` for the reader matching this row against an API response, and a code
 *  this build does not recognise prints as itself — the same treatment an unknown clause gets,
 *  for the same reason: a browser held open across a deploy must under-report nothing. */
const REQUIRED_ACTION = {
  RUN_ACCEPTANCE_COMMAND: 'projects.acceptActionCommand',
  OBTAIN_INDEPENDENT_VERIFICATION_PASS: 'projects.acceptActionVerification',
  RECORD_VERIFICATION_VERDICT: 'projects.acceptActionVerdict',
  SUBMIT_EVIDENCE_AND_AWAIT_INDEPENDENT_DECISION: 'projects.acceptActionEvidence',
} as const satisfies Record<string, string>;

/** A criterion is one LINE of the authored field, so it is rendered as inline Markdown: emphasis,
 *  code spans and links come out as themselves, and the block elements a stray `## heading` line
 *  would otherwise produce are flattened, because a row is one row whatever the author typed. */
const Flat = ({ children }: { children?: ReactNode }) => <>{children}</>;
const INLINE_ONLY = { p: Flat, h1: Flat, h2: Flat, h3: Flat, h4: Flat, h5: Flat, h6: Flat };

/** What would move one blocking task, in words. An unrecognised code is printed as the code it
 *  is, in the same monospace the card has always given a raw value: dropping it would say the
 *  task needs nothing. */
function RequiredAction({ code }: { code: string }) {
  const { t } = useLocale();
  const sentence = keyOf(REQUIRED_ACTION, code);
  if (sentence === undefined) {
    return (
      <span className="acceptance-held-up-action">
        <span className="orbit-typography"><code>{code}</code></span>
      </span>
    );
  }
  return <Tooltip content={code} delay={TEXT_TOOLTIP_DELAY_MS}><span className="acceptance-held-up-action">{t(sentence)}</span></Tooltip>;
}

/** Who confirmed a criterion, as its row's state sentence says it. */
function confirmedState(view: CriterionConfirmationView, t: TranslateFn, name: string | null): string {
  if (view.confirmerKind === 'COORDINATOR') return t('projects.criteriaConfirmedByCoordinator');
  if (view.confirmerKind === 'AGENT_CHECK') return t('projects.criteriaCheckPassed');
  return name ? t('projects.criteriaConfirmedByMember', { name }) : t('projects.criteriaConfirmedByYou');
}

function sessionPath(sessionId: string): string {
  return `/sessions/${sessionId}`;
}

/**
 * A criterion met by confirmation (board 03 ⑤⑥): its state in one sentence — who confirmed it and
 * when, an Agent check's verdict, a check still running, a confirmation of an earlier wording, or
 * nobody yet — with what they said under it and the presses that row offers. The presses are the
 * owner's and are drawn only on the project's own page (`projectId`).
 */
function ConfirmationWork({
  criterion,
  projectId,
}: {
  criterion: AcceptanceCriterionItem;
  projectId?: string;
}) {
  const { t, resolved } = useLocale();
  const standing = criterion.confirmation ?? null;
  const current = standing?.current ?? null;
  const running = standing?.checkRunning ?? null;
  const state = standing?.state ?? 'UNCONFIRMED';
  const name = useDecidedBy()(current?.decidedById);
  let sentence: string;
  let met = false;
  let note: string | null = null;
  if (state === 'CONFIRMED' && current) {
    sentence = confirmedState(current, t, name);
    met = true;
    note = current.confirmerKind === 'AGENT_CHECK'
      ? (current.note ? t('projects.criteriaPassNote', { note: current.note }) : null)
      : (current.note ? `“${current.note}”` : null);
  } else if (state === 'CHECK_FAILED' && current) {
    sentence = t('projects.criteriaCheckFailed');
    note = current.note ? t('projects.criteriaFailNote', { note: current.note }) : null;
  } else if (state === 'STALE' && current) {
    sentence = t('projects.criteriaStale');
    const who = current.confirmerKind === 'OWNER' ? (name ? name.charAt(0).toUpperCase() + name.slice(1) : t('projects.criteriaWhoYou')) : current.confirmerKind === 'COORDINATOR' ? t('projects.criteriaWhoCoordinator') : t('projects.criteriaWhoCheck');
    note = t('projects.criteriaStaleDetail', { who, r: String(current.revision), date: formatDoneDate(current.at, resolved) ?? '' });
  } else {
    sentence = running ? t('projects.criteriaCheckRunning') : t('projects.criteriaWaitsConfirmation');
  }
  const shown = running && state !== 'CONFIRMED' ? running : current;
  const when = shown ? (running && shown === running ? t('projects.criteriaCheckStarted', { ago: cardAgo(shown.at, Date.now(), t) }) : formatDoneDateTime(shown.at, resolved)) : null;
  const run = shown?.confirmerKind === 'AGENT_CHECK' && shown.sessionId ? shown.sessionId : null;
  const conversation = shown?.confirmerKind === 'COORDINATOR' && shown.sessionId ? shown.sessionId : null;
  return (
    <>
      <div className="acceptance-work acceptance-confirmation">
        <span className={`acceptance-work-state ${met ? 'is-met' : 'is-unmet'}${state === 'STALE' ? ' is-stale' : ''}`}>{sentence}</span>
        {when ? <span className="acceptance-landing">{when}</span> : null}
        {run ? <AppLink className="acceptance-held-up-title" to={sessionPath(run)}>{t('projects.criteriaViewRun')}</AppLink> : null}
        {conversation && projectId ? <AppLink className="acceptance-held-up-title" to={sessionPath(conversation)}>{t('projects.criteriaOpenConversation')}</AppLink> : null}
      </div>
      {note ? <div className={`acceptance-confirmation-note${state === 'CHECK_FAILED' ? ' is-failed' : ''}`}>{note}</div> : null}
      {projectId && current && current.attachmentIds.length > 0 ? <ConfirmationShots ids={current.attachmentIds} /> : null}
      {projectId ? (
        <ConfirmationActions
          criterion={criterion}
          projectId={projectId}
          met={met}
          running={running !== null}
          stale={state === 'STALE' ? current : null}
        />
      ) : null}
    </>
  );
}

/** The screenshot a confirmation was given with (board 03 E): a thumbnail that opens the image. */
function ConfirmationShots({ ids }: { ids: readonly string[] }) {
  const { t } = useLocale();
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const id of ids) {
      fetchAttachmentObjectUrl(id).then((url) => { if (live) setUrls((had) => ({ ...had, [id]: url })); }, () => undefined);
    }
    return () => { live = false; };
  }, [ids]);
  return (
    <div className="acceptance-confirmation-shots">
      {ids.map((id) => (urls[id] ? (
        <a key={id} href={urls[id]} target="_blank" rel="noreferrer" className="acceptance-confirmation-shot">
          <img src={urls[id]} alt={t('projects.confirmSheetScreenshot')} />
        </a>
      ) : <span key={id} className="acceptance-confirmation-shot is-loading" aria-label={t('projects.confirmSheetScreenshot')} />))}
      <span className="acceptance-confirmation-shot-count">{screenshotCount(ids.length, t)}</span>
    </div>
  );
}

/** Board 03 J's "What changed": the wording that was confirmed beside the wording now. */
function WhatChanged({ criterion, confirmed }: { criterion: AcceptanceCriterionItem; confirmed: CriterionConfirmationView }) {
  const { t } = useLocale();
  const methodMoved = confirmed.criterionText !== null && confirmed.criterionText !== undefined
    && (confirmed.criterionVerificationMethod ?? '') !== (criterion.verificationMethod ?? '');
  return (
    <div className="acceptance-what-changed">
      <div className="acceptance-what-changed-side is-then">
        <div className="acceptance-what-changed-label">{t('projects.criteriaWordingConfirmed', { r: String(confirmed.revision) })}</div>
        {confirmed.criterionText ? (
          <>
            <div className="acceptance-what-changed-text">{confirmed.criterionText}</div>
            {methodMoved && confirmed.criterionVerificationMethod ? (
              <div className="acceptance-what-changed-method">{t('projects.confirmSheetHowChecked')} {confirmed.criterionVerificationMethod}</div>
            ) : null}
          </>
        ) : <div className="acceptance-what-changed-missing">{t('projects.criteriaWordingNotKept')}</div>}
      </div>
      <div className="acceptance-what-changed-side is-now">
        <div className="acceptance-what-changed-label">{t('projects.criteriaWordingNow', { r: String(criterion.revision ?? '') })}</div>
        <div className="acceptance-what-changed-text">{criterion.text}</div>
        {methodMoved && criterion.verificationMethod ? (
          <div className="acceptance-what-changed-method">{t('projects.confirmSheetHowChecked')} {criterion.verificationMethod}</div>
        ) : null}
      </div>
    </div>
  );
}

/** The owner's presses on a confirmation row: Withdraw on a standing confirmation; Confirm… (again)
 *  and an Agent check on an unmet one. */
function ConfirmationActions({
  criterion,
  projectId,
  met,
  running,
  stale = null,
}: {
  criterion: AcceptanceCriterionItem;
  projectId: string;
  met: boolean;
  running: boolean;
  /** The confirmation of an earlier wording, when the row is STALE: What changed compares it. */
  stale?: CriterionConfirmationView | null;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [comparing, setComparing] = useState(false);
  const reread = () => qc.invalidateQueries({ queryKey: ['project', projectId] });
  const withdraw = useMutation({ mutationFn: () => withdrawCriterionConfirmation(projectId, criterion.id), onSettled: reread });
  const check = useMutation({ mutationFn: () => startCriterionCheck(projectId, criterion.id), onSettled: reread });
  const state = criterion.confirmation?.state ?? 'UNCONFIRMED';
  const error = withdraw.error ?? check.error;
  return (
    <>
      <div className="acceptance-confirmation-actions">
        {met ? (
          <Button size="small" variant="text" loading={withdraw.isPending} onClick={() => withdraw.mutate()}>{t('projects.criteriaWithdraw')}</Button>
        ) : (
          <>
            <Button size="small" onClick={() => setConfirming(true)}>
              {state === 'STALE' ? t('projects.criteriaConfirmAgain') : t('projects.criteriaConfirm')}
            </Button>
            {running ? null : (
              <Button size="small" variant="text" loading={check.isPending} onClick={() => check.mutate()}>
                {state === 'CHECK_FAILED' ? t('projects.criteriaRunCheckAgain') : t('projects.criteriaRunCheck')}
              </Button>
            )}
            {stale ? (
              <Button size="small" variant="text" aria-expanded={comparing} onClick={() => setComparing((open) => !open)}>
                {comparing ? t('projects.criteriaHideChanges') : t('projects.criteriaWhatChanged')}
              </Button>
            ) : null}
          </>
        )}
      </div>
      {stale && comparing ? <WhatChanged criterion={criterion} confirmed={stale} /> : null}
      {error ? <Alert type="error" title={t('projects.criteriaActionFailed')} description={error.message} /> : null}
      {confirming ? (
        <ConfirmCriterionDialog
          open
          onClose={() => setConfirming(false)}
          subject={{
            projectId,
            criterionId: criterion.id,
            ordinal: criterion.ordinal,
            text: criterion.text,
            verificationMethod: criterion.verificationMethod ?? null,
            revision: criterion.revision,
          }}
        />
      ) : null}
    </>
  );
}

/**
 * "Met by: its tasks ▾" (board 03 ③): the owner sets how a criterion is met. The write restates the
 * set with this one criterion's mode changed; a change of mode is a criteria change, so the server
 * may hold it for a decision, and then says so.
 */
function CriterionModeMenu({
  criterion,
  criteria,
  projectId,
}: {
  criterion: AcceptanceCriterionItem;
  criteria: readonly AcceptanceCriterionItem[];
  projectId: string;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const mode = criterion.satisfiedBy ?? 'TASKS';
  const change = useMutation({
    mutationFn: (next: CriterionSatisfiedBy) => api<{ acceptanceCriteriaHold?: { notice?: string } }>(
      `/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'PATCH',
        body: {
          acceptanceCriteriaItems: criteria.map((item) => ({
            id: item.id,
            text: item.text,
            verificationMethod: item.verificationMethod ?? '',
            ...(item.completionCriterionOverrideReason ? { completionCriterionOverrideReason: item.completionCriterionOverrideReason } : {}),
            satisfiedBy: item.id === criterion.id ? next : item.satisfiedBy ?? 'TASKS',
          })),
        },
      },
    ),
    onSettled: () => qc.invalidateQueries({ queryKey: ['project', projectId] }),
  });
  const option = (value: CriterionSatisfiedBy, title: string, hint: string) => ({
    key: value,
    textValue: title,
    selected: mode === value,
    label: (
      <span className="acceptance-mode-option">
        <b>{mode === value ? '✓ ' : ''}{title}</b>
        <span className="acceptance-mode-hint">{hint}</span>
      </span>
    ),
    onSelect: () => { if (value !== mode) change.mutate(value); },
  });
  return (
    <span className="acceptance-mode">
      <Menu
        items={[
          option('TASKS', t('projects.criteriaModeTasks'), t('projects.criteriaModeTasksHint')),
          option('CONFIRMATION', t('projects.criteriaModeConfirmation'), t('projects.criteriaModeConfirmationHint')),
        ]}
        trigger={(
          <button type="button" className="acceptance-mode-trigger" aria-label={`${t('projects.criteriaMetBy')} ${criterion.ordinal}`}>
            {t('projects.criteriaMetBy')}: <b>{mode === 'CONFIRMATION' ? t('projects.criteriaMetByConfirmation') : t('projects.criteriaMetByTasks')}</b> ▾
          </button>
        )}
      />
      {change.data?.acceptanceCriteriaHold?.notice ? (
        <span className="acceptance-mode-held">{change.data.acceptanceCriteriaHold.notice}</span>
      ) : null}
      {change.error ? <Alert type="error" title={t('projects.criteriaModeNotChanged')} description={change.error.message} /> : null}
    </span>
  );
}

/**
 * What the read says about one criterion's work: whether it has met the criterion, where that work
 * is, and, when it has not, every reason it has not — each naming the tasks holding it open and
 * what would settle each of them.
 *
 * Every unmet reason is drawn, not the first: a reader who fixes the one they were shown and comes
 * back to the next has been sent round twice. And a criterion the read did not answer for draws
 * nothing at all, which is also what an older server's document renders as.
 */
function CriterionWork({
  criterion,
  integrationRef,
  mainBranch = DEFAULT_MAIN_BRANCH,
  projectId,
}: {
  criterion: AcceptanceCriterionItem;
  integrationRef?: string | null;
  /** The project's main branch by name, which the landings name. */
  mainBranch?: string;
  /** The project whose page this is: a named task opens over it. Absent on a public page. */
  projectId?: string;
}) {
  const { t } = useLocale();
  if (criterion.satisfiedBy === 'CONFIRMATION') {
    return <ConfirmationWork criterion={criterion} projectId={projectId} />;
  }
  if (criterion.satisfied === undefined) return null;
  const unmet = criterion.unmet ?? [];
  const reasoned = criterion.landingReason !== undefined;
  const landing: { text: string; tail?: string } | null = reasoned
    ? { text: criterionLandingHalfSentence({ satisfied: criterion.satisfied, landingReason: criterion.landingReason ?? null }, mainBranch, t) ?? '' }
    : criterion.landing === undefined
      ? null
      : landingSentence(criterion.landing, integrationRef, mainBranch, t);
  const flagged = reasoned
    ? criterion.landingReason === 'NO_RECEIPT' || criterion.landingReason === 'NO_BRANCH'
    : criterion.landing === LANDING_FLAGGED;
  return (
    <>
      <div className="acceptance-work">
        <span className={`acceptance-work-state ${criterion.satisfied ? 'is-met' : 'is-unmet'}`}>
          {t(criterion.satisfied ? MET : NOT_MET)}
        </span>
        {criterion.satisfied && landing?.text ? (
          <span
            className={
              `acceptance-landing${flagged ? ' is-flagged' : ''}`
            }
          >
            {landing.text}
            {landing.tail ? (
              <>
                {' · '}
                <span className="acceptance-landing-warn">{landing.tail}</span>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      {unmet.length === 0 ? null : (
        <div className="acceptance-unmet">
          {unmet.map((reason, index) => (
            <div key={reason.clause ?? index} className="acceptance-unmet-reason">
              {reason.clause ? (
                <div className="acceptance-unmet-clause">
                  {clauseWords(reason.clause, t)}
                </div>
              ) : null}
              {(reason.heldUpBy ?? []).map((task) => (
                <div key={task.taskId} className="acceptance-held-up">
                  {/* The whole reason this line exists is "who does what next", and the reader's
                      next move after recognising the name is to open it — over this project's
                      page, as its row in the task list opens it; on a public page, only where the
                      link shares that task (AppLink asks the page's resolver). */}
                  {projectId ? (
                    <ProjectTaskLink
                      className="acceptance-held-up-title"
                      projectId={projectId}
                      taskId={task.taskId}
                    >
                      {task.title}
                    </ProjectTaskLink>
                  ) : (
                    <AppLink className="acceptance-held-up-title" to={`/tasks/${task.taskId}`}>
                      {task.title}
                    </AppLink>
                  )}
                  {task.requiredAction ? (
                    <RequiredAction code={task.requiredAction} />
                  ) : task.status ? (
                    <TaskStatusPill status={task.status} />
                  ) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * How the owner said this criterion would be checked, folded away until somebody asks.
 *
 * Collapsed means ABSENT rather than merely out of sight: fifty-three methods sitting in the
 * document under a closed twisty is fifty-three criteria rendered twice, and it is the reader who
 * is about to go and check one who needs it — not the reader going down the list. A native
 * `<details>` keeps its body in the page whatever it is showing, which is the one thing this
 * must not do, so the disclosure is the same `aria-expanded` button the list itself uses.
 */
function CriterionMethod({ method, children }: { method: string | null | undefined; children?: ReactNode }) {
  const { t } = useLocale();
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  if (!method) return children ? <div className="acceptance-mode-row">{children}</div> : null;
  return (
    <div className="acceptance-method">
      <button
        type="button"
        className="acceptance-method-toggle"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="acceptance-method-marker" aria-hidden>{open ? '\u25be' : '\u25b8'}</span>
        {t('projects.acceptHowChecked')}
      </button>
      {children}
      {open ? (
        <div id={bodyId} className="acceptance-method-body">{method}</div>
      ) : null}
    </div>
  );
}

/** Every stated criterion, in the order they were stated. */
export function AcceptanceCriteriaList({
  criteria,
  allCriteria = criteria,
  id,
  integrationRef,
  mainBranch,
  projectId,
  translation,
}: {
  criteria: AcceptanceCriterionItem[];
  /** The project's translation while the list is drawn translated. Only what a row reads: every write
   *  and dialog keeps the criterion's own text. */
  translation?: ProjectTextTranslation;
  /** The whole set, which a change of one criterion's mode restates. Defaults to `criteria`. */
  allCriteria?: AcceptanceCriterionItem[];
  id?: string;
  /** This project's integration branch, so a criterion met on it can NAME it. Absent for a project
   *  with no line, where the only two landings are "on main" and "nobody said". */
  integrationRef?: string | null;
  /** The project's main branch by name — what "on main" says — main when the page does not know. */
  mainBranch?: string;
  /** The project whose page this is (CriterionWork). Absent on a public page. */
  projectId?: string;
}) {
  return (
    <ul id={id} className="acceptance-criteria">
      {criteria.map((c) => (
        <li key={c.id} className="acceptance-row">
          {/* The scanning handle, and the row's ONE mark: the number is drawn as the state
              rather than beside it. It says which criterion, and how it is drawn says what the
              read said about that criterion's work. Nothing but the ordinal goes inside it — a
              tick or a cross would make it a verdict badge, and there is no verdict here. */}
          <span className={`acceptance-row-no ${markState(c.satisfied)}`}>{c.ordinal}</span>
          <div className="acceptance-row-text">
            <Markdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeReferenceGaps]}
              urlTransform={transcriptUrlTransform}
              components={{ ...INLINE_ONLY, a: MarkdownLink, img: MarkdownImage }}
            >
              {criterionTextIn(translation, c.id, c.text)}
            </Markdown>
            {projectId && c.movedFrom ? <MovedFromLine moved={c.movedFrom} /> : null}
            <CriterionWork criterion={c} integrationRef={integrationRef} mainBranch={mainBranch} projectId={projectId} />
            <CriterionMethod method={c.verificationMethod}>
              {projectId ? <CriterionModeMenu criterion={c} criteria={allCriteria} projectId={projectId} /> : null}
            </CriterionMethod>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Board 02 I: "Moved from <project> by you · Nov 11" under a criterion that came from another project. */
function MovedFromLine({ moved }: { moved: CriterionMovedFrom }) {
  const { t, resolved } = useLocale();
  const decidedBy = useDecidedBy();
  return (
    <div className="acceptance-moved">
      {t('projects.criteriaMovedFrom')}{' '}
      <AppLink to={`/projects/${moved.fromProjectId}`}>{moved.fromProjectTitle}</AppLink>{' '}
      {movedByLine(formatDoneDate(moved.movedAt, resolved), t, decidedBy(moved.movedByUserId))}
    </div>
  );
}

/** Board 02 G: the criteria this project moved out — "Criterion 4 moved to <project> by you · <when>". */
export function MovedOutLines({ movedOut, className = 'acceptance-moved-out' }: { movedOut: readonly CriterionMovedOut[]; className?: string }) {
  const { t, resolved } = useLocale();
  const decidedBy = useDecidedBy();
  if (movedOut.length === 0) return null;
  return (
    <ul className={className}>
      {movedOut.map((moved) => (
        <li key={moved.definitionId}>
          {movedOutLead(moved, t)}{' '}
          <AppLink to={`/projects/${moved.toProjectId}`}>{moved.toProjectTitle}</AppLink>{' '}
          {movedByLine(formatDoneDateTime(moved.movedAt, resolved), t, decidedBy(moved.movedByUserId))}
        </li>
      ))}
    </ul>
  );
}

/**
 * The owner rulings still live, under the criteria (coordinator handoff v2 §2, board 2): each one's
 * sentence, the owner's own words, and where they were said. Rulings are not criteria and nothing
 * evaluates them; they are what the coordinator was told. Nothing is drawn when there are none.
 */
export function OwnerRulings({ rulings }: { rulings: readonly ProjectRulingView[] }) {
  const { t, resolved } = useLocale();
  if (rulings.length === 0) return null;
  return (
    <section className="acceptance-rulings" aria-label={t(PROJECT_RULING_COPY.title)}>
      <h4 className="acceptance-rulings-title">{t(PROJECT_RULING_COPY.title)}</h4>
      <ul>
        {rulings.map((ruling) => {
          const when = formatDoneDate(ruling.createdAt, resolved);
          const source = ruling.sourceKind === 'ASK_OWNER' ? t(PROJECT_RULING_COPY.fromQuestion) : t(PROJECT_RULING_COPY.fromConversation);
          return (
            <li key={ruling.id} className="acceptance-ruling">
              <span className="acceptance-ruling-text">{ruling.ruling}</span>
              <q className="acceptance-ruling-quote">{ruling.quote}</q>
              <span className="acceptance-ruling-meta">{when ? `${source} · ${when}` : source}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The card's bottom line, in every loaded state: what the two numbers on this page mean, so the
 *  task tally is not read as the answer. */
function OutcomeNote({ mixed = false }: { mixed?: boolean }) {
  const { t } = useLocale();
  if (mixed) {
    return (
      <div className="acceptance-note">
        <span className="acceptance-note-wide">{t('projects.acceptNoteMixed')}</span>
      </div>
    );
  }
  return (
    <div className="acceptance-note">
      <span className="acceptance-note-wide">
        {t('projects.acceptNote')}
      </span>
      <span className="acceptance-note-compact">
        {t('projects.acceptNoteCompact')}
      </span>
    </div>
  );
}

/** What the list shows before and after the button is pressed. Exported because a static render
 *  cannot press it: the collapsed state is what the card's own suite asserts on, and both
 *  readings are asserted here. */
export function criteriaPreview(
  criteria: AcceptanceCriterionItem[],
  expanded: boolean,
  limit = CRITERIA_PREVIEW,
): AcceptanceCriterionItem[] {
  return expanded ? criteria : criteria.slice(0, limit);
}

/**
 * The stated criteria of one project, fetched here rather than handed in as a prop.
 *
 * The query key and URL are the project detail page's own (`['project', id]`), so the card reads
 * the document that page already holds instead of opening a second read of it — and a write that
 * invalidates the project refreshes both.
 */
export function ProjectAcceptanceCard({
  projectId,
  action,
}: {
  projectId: string;
  action?: ReactNode;
}) {
  const detail = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<ProjectAcceptanceDetail>(`/projects/${encodeURIComponent(projectId)}`),
    enabled: Boolean(projectId),
  });
  return (
    <AcceptanceCriteriaCard
      projectId={projectId}
      action={action}
      pending={detail.isPending}
      error={detail.isError ? detail.error : null}
      criteria={Array.isArray(detail.data?.acceptanceCriteriaItems)
        ? withLandingReasons(detail.data.acceptanceCriteriaItems, detail.data.derivedDone)
        : []}
      translation={detail.data?.translation}
      movedOut={Array.isArray(detail.data?.criteriaMovedOut) ? detail.data.criteriaMovedOut : []}
      rulings={Array.isArray(detail.data?.rulings) ? detail.data.rulings : []}
      integrationRef={detail.data?.integration?.ref ?? null}
      mainBranch={mainBranchName(detail.data?.integration?.upstreamRef)}
    />
  );
}

/**
 * The card itself, from criteria already in hand — the project page's once its document answers, and
 * a public project page's from what its link carries (with no branch to name: a criterion met on the
 * project's branch reads "on the project branch · not on main yet").
 */
export function AcceptanceCriteriaCard({
  criteria,
  integrationRef,
  mainBranch,
  projectId,
  pending = false,
  error = null,
  action,
  movedOut = [],
  rulings = [],
  translation,
}: {
  criteria: AcceptanceCriterionItem[];
  /** The criteria's text in the owner's language (Settings › Translation); the project's own page only. */
  translation?: ProjectTextTranslation | null;
  /** The owner rulings still live (coordinator handoff v2 §2); the project's own page only. */
  rulings?: readonly ProjectRulingView[];
  /** The criteria this project moved out to a follow-up (board 02 G); the project's own page only. */
  movedOut?: readonly CriterionMovedOut[];
  integrationRef: string | null;
  /** The project's main branch by name; main where the page holds no read that names it. */
  mainBranch?: string;
  /** The project whose page this is (CriterionWork). Absent on a public page. */
  projectId?: string;
  pending?: boolean;
  error?: Error | null;
  action?: ReactNode;
}) {
  const { t } = useLocale();
  const phone = useMediaQuery(ACCEPTANCE_PHONE_QUERY);
  const criteriaListId = useId();
  // Collapsed until asked: see CRITERIA_PREVIEW. A static render cannot press the button, which
  // is why the slice is `criteriaPreview` — the function this reads through is the one the suite
  // asserts both readings of.
  const [expanded, setExpanded] = useState(false);

  const previewLimit = phone ? MOBILE_CRITERIA_PREVIEW : CRITERIA_PREVIEW;
  const shown = criteriaPreview(criteria, expanded, previewLimit);
  const hasCriteriaDisclosure = criteria.length > previewLimit;
  const confirmed = criteria.filter((criterion) => criterion.satisfiedBy === 'CONFIRMATION').length;
  const translated = useOwnerCardTranslation(criteria.length > 0 ? translation : null);

  return (
    <Card
      className="acceptance-card"
      title={t('projects.acceptTitle')}
      extra={action}
    >
      {pending ? (
        <div className="acceptance-block">
          <Skeleton rows={3} />
        </div>
      ) : error ? (
        <div className="acceptance-block">
          <Alert
            type="error"
            title={t('projects.acceptNotLoaded')}
            description={error instanceof Error ? error.message : undefined}
          />
        </div>
      ) : criteria.length === 0 ? (
        <>
          <div className="acceptance-standing">
            {t('projects.acceptNone')}
          </div>
          {projectId ? <MovedOutLines movedOut={movedOut} /> : null}
          {projectId ? <OwnerRulings rulings={rulings} /> : null}
        </>
      ) : (
        <>
          <div className="acceptance-standing">
            {confirmed > 0
              ? t('projects.acceptStandingMixed', { n: String(criteria.length), a: String(criteria.length - confirmed), b: String(confirmed) })
              : t('projects.acceptStanding', { count: criteria.length })}
          </div>
          <AcceptanceCriteriaList
            id={criteriaListId}
            criteria={shown}
            allCriteria={criteria}
            integrationRef={integrationRef}
            mainBranch={mainBranch}
            projectId={projectId}
            translation={translated.shown}
          />
          {translated.foot ? <div className="acceptance-block">{translated.foot}</div> : null}
          {hasCriteriaDisclosure ? (
            // Says what it is hiding. A list that stopped at twelve without naming the other
            // forty-one would read as a complete list of twelve. The control remains after it is
            // pressed so keyboard focus has somewhere stable to stay, and the list can fold back.
            <div className="acceptance-block acceptance-more">
              <Button
                size="small"
                style={phone ? { width: '100%' } : undefined}
                className="acceptance-more-button"
                aria-expanded={expanded}
                aria-controls={criteriaListId}
                onClick={() => setExpanded((current) => !current)}
                icon={phone ? (
                  <DownOutlined
                    className={`acceptance-more-icon${expanded ? ' is-expanded' : ''}`}
                    aria-hidden
                  />
                ) : undefined}
                iconPlacement="end"
              >
                {expanded
                  ? t('projects.acceptShowFirst', { count: String(previewLimit) })
                  : phone
                    ? t('projects.acceptViewAll', { count: String(criteria.length) })
                    : t('projects.acceptShowAll', { count: String(criteria.length) })}
              </Button>
              <span className="acceptance-more-meta orbit-typography orbit-typography-secondary">
                {expanded
                  ? t('projects.acceptShowingAll', { count: String(criteria.length) })
                  : t('projects.acceptMoreHidden', { count: String(criteria.length - shown.length) })}
              </span>
            </div>
          ) : null}
          {projectId ? <MovedOutLines movedOut={movedOut} /> : null}
          {projectId ? <OwnerRulings rulings={rulings} /> : null}
          <OutcomeNote mixed={confirmed > 0} />
        </>
      )}
    </Card>
  );
}
