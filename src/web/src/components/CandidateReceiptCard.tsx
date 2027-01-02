import { HelpForError } from './help/HelpLearnMore';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type JSX, type MouseEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ClockCircleOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import type {
  createTranslator,
  LandingDeclineReasonKind,
  ProjectLandingCandidateDto,
  ProjectLandingCandidateState,
  ProjectLandingPlanStepDto,
  ProjectOpenItemRow,
} from '@orbit/shared';
import { api, fetchAttachment } from '../api';
import { userFileUrl } from '../lib/userFile';
import { encodeId } from '../lib/idCodec';
import {
  OWNER_REVIEW_LANDING_COPY,
  amendedPlanSteps,
  approveLandingCandidate,
  boundLandingQuestion,
  cancelLandingCandidate,
  candidateBranchName,
  candidateDurationLabel,
  candidateOwnerActions,
  candidateOwnerBrief,
  candidateStagePills,
  clearInjectionLandingCandidate,
  compactLandingCopy,
  currentPlanSteps,
  declineLandingCandidate,
  formatDurationSeconds,
  inlineLandingCopy,
  isAgentsFixing,
  isCandidateTerminal,
  isLandingMovedOn,
  ownerReviewLandingCopy,
  ownerReviewMode,
  ownerReviewStagePills,
  projectLandingsQuery,
  quietLivenessLabel,
  quietMinutes,
  resolveLineageCandidate,
  shellStepSandboxBadge,
  shortSha,
  stepDurationLabel,
  stepLeftWithoutResult,
  stepNeedsDecision,
  stepNeverRan,
  stepWaitsUpstream,
} from '../lib/landingPolicy';
import { streamPoll } from '../lib/listBudget';
import { useLocale } from '../lib/locale';
import { projectOpenItemsQuery } from '../lib/queries';
import { dateLocales } from '../lib/timeWords';
import { AppLink } from './AppLink';
import { CardAnswer, useAnswersToAnother } from './accounts/WorkInCharge';
import { LandingStepOutput } from './LandingStepOutput';
import { LandingStepTerminal } from './LandingStepTerminal';
import { Alert } from './ui/Alert';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { useLandingDetails } from './LandingDetails';
import { CandidateHold } from './LandingHold';
import { Button } from './ui/Button';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { ImagePreview } from './ui/ImagePreview';
import { Textarea } from './ui/Textarea';
import './LandingPolicy.css';
import { useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** How many of a landing's tasks its details list before "and N more". */
const TASKS_SHOWN = 5;

/** The pill of a candidate on its way, by its state. */
const STATE_WORDS = {
  PREPARING: 'projects.landingStatePreparing',
  PLANNING: 'projects.landingStatePlanning',
  VERIFYING: 'projects.landingStateVerifying',
  JUDGING: 'projects.landingStateJudging',
  QUEUED_TO_LAND: 'projects.landingCardQueuedToLand',
  LANDING: 'projects.landingStateLanding',
  PULL_REQUEST: 'projects.landingStatePullRequest',
  FAILED: 'projects.landingStateFailed',
  CONFLICT: 'projects.landingStateConflict',
} as const satisfies Partial<Record<ProjectLandingCandidateState, string>>;

/** A decline's recorded reason (`Needs changes: <note>`, in English for the coordinator) with its choice in the
 *  reader's words. */
function declineReasonWords(candidate: ProjectLandingCandidateDto, t: TranslateFn): string {
  const field = candidate.declineReasonKind === 'DO_NOT_LAND' ? 'DECLINE_DO_NOT_LAND' : 'DECLINE_NEEDS_CHANGES';
  const recorded = OWNER_REVIEW_LANDING_COPY[field];
  const reason = candidate.declineReason ?? '';
  const chosen = ownerReviewLandingCopy(t)[field];
  if (reason === recorded) return chosen;
  return reason.startsWith(`${recorded}: `)
    ? t('projects.landingReviewDeclineReason', { reason: chosen, note: reason.slice(recorded.length + 2) }) : reason;
}

type StepStatus = ProjectLandingPlanStepDto['status'];

/** One check with the files it attached. */
export interface EvidenceThumbnailItem {
  /** Tells this check from the card's others. */
  id: string;
  fileIds: readonly string[];
  /** The check's own mark, and which rows come first. */
  status: StepStatus;
  /** The check's name; without one the total takes its place. */
  name?: string | null;
  caption?: string | null;
  /** What the viewer says of the check when its row says nothing. */
  viewerCaption?: string | null;
  /** What each of `fileIds` shows, in the uploader's words. */
  labels?: ReadonlyArray<string | null>;
}

/** What one evidence file turned out to be: a picture with its stored name, one that did not load, or nothing to draw. */
type LoadedEvidence = { kind: 'image'; url: string; name: string; tall: boolean } | { kind: 'failed' } | { kind: 'none' };

/** One evidence item with the images among its files, and the places its row holds: loaded, loading and failed. */
export interface EvidenceImageCard {
  item: EvidenceThumbnailItem;
  images: Array<Extract<LoadedEvidence, { kind: 'image' }>>;
  places: Array<{ fileId: string; label: string | null; file: Exclude<LoadedEvidence, { kind: 'none' }> | undefined }>;
}

/** Whether a picture is taller than wide. Rejects when the browser cannot read its bytes. */
async function isTallImage(url: string): Promise<boolean> {
  const img = new Image();
  if (!img.decode) return false;
  img.src = url;
  await img.decode();
  return img.naturalHeight > img.naturalWidth;
}

/** Loads the items' files and keeps the images. `settled` is false while any file is still loading. */
export function useEvidenceImages(items: readonly EvidenceThumbnailItem[]): {
  cards: EvidenceImageCard[];
  settled: boolean;
  retry: (fileId: string) => void;
} {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedEvidence>>(() => new Map());
  const held = useRef<Set<string>>(new Set());
  const asked = useRef<Set<string>>(new Set());

  // Kept across a change of `items`: a file asked for once is not asked for again, so its answer must still count.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = (fileId: string) => {
    const settle = (value: LoadedEvidence) => {
      if (mounted.current) setLoaded((prev) => new Map(prev).set(fileId, value));
    };
    const revoke = (url: string) => {
      if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
    };
    fetchAttachment(fileId)
      .then(async ({ blob, mime, fileName }) => {
        if (!mime.startsWith('image/')) {
          settle({ kind: 'none' });
          return;
        }
        const url = await userFileUrl(blob);
        let tall: boolean;
        try {
          tall = await isTallImage(url);
        } catch (error) {
          revoke(url);
          throw error;
        }
        if (!mounted.current) {
          revoke(url);
          return;
        }
        held.current.add(url);
        settle({ kind: 'image', url, name: fileName?.trim() || '', tall });
      })
      // No stored file: nothing is drawn for it. Anything else can be tried again.
      .catch((error: { status?: number } | null) => settle({ kind: error?.status === 404 ? 'none' : 'failed' }));
  };

  useEffect(() => {
    for (const item of items) {
      for (const fileId of item.fileIds) {
        if (!fileId || asked.current.has(fileId)) continue;
        asked.current.add(fileId);
        load(fileId);
      }
    }
  }, [items]);

  const retry = (fileId: string) => {
    setLoaded((prev) => {
      const next = new Map(prev);
      next.delete(fileId);
      return next;
    });
    load(fileId);
  };

  useEffect(() => () => {
    for (const url of held.current) {
      if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
    }
    held.current.clear();
  }, []);

  const cards = items.map((item) => ({
    item,
    images: item.fileIds.flatMap((id, at) => {
      const file = loaded.get(id);
      return file?.kind === 'image' ? [{ ...file, name: item.labels?.[at] || file.name }] : [];
    }),
    places: item.fileIds.flatMap((fileId, at) => {
      const file = loaded.get(fileId);
      return !fileId || file?.kind === 'none' ? [] : [{ fileId, label: item.labels?.[at] ?? null, file }];
    }),
  }));
  return { cards, settled: items.every((item) => item.fileIds.every((id) => !id || loaded.has(id))), retry };
}

/** How many pictures a row draws; the last one says how many more there are. */
const PLACES_SHOWN = 3;

/** Failed checks, then those that need a decision, then the rest. */
function evidenceRank(status: StepStatus): number {
  return status === 'FAILED' ? 0 : status === 'INCONCLUSIVE' || status === 'NEEDS_OWNER' ? 1 : 2;
}

/** A check's conclusion: two lines, and Show more when that cuts it. */
function EvidenceConclusion({ text, check }: { text: string; check?: string | null }): JSX.Element {
  const { t } = useLocale();
  const line = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const node = line.current;
    // Open, nothing is cut: what was measured closed still holds, so Show less stays.
    if (!node || open) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <>
      <div ref={line} className={`candidate-shots-text${open ? '' : ' is-cut'}`}>{text}</div>
      {cut ? (
        <button
          type="button"
          className="candidate-shots-more"
          aria-expanded={open}
          aria-label={check ? t(open ? 'projects.landingShotShowLessOf' : 'projects.landingShotShowMoreOf', { check }) : undefined}
          onClick={() => setOpen(!open)}
        >
          {t(open ? 'common.showLess' : 'projects.landingChangeShowMore')}
        </button>
      ) : null}
    </>
  );
}

/**
 * The pictures the checks attached (board docs/mocks/landing-card-screenshots): one row per check, and a press on a
 * picture opens the viewer there, which goes through every picture of every row. A place is held while its file
 * loads and when it fails to; a name with no stored file, or a file that is not a picture, takes none.
 */
export function EvidenceThumbnailStrip({
  items,
  title,
}: {
  items: readonly EvidenceThumbnailItem[];
  /** Said over the pictures, once there is one to draw. */
  title?: string;
}): JSX.Element | null {
  const { t } = useLocale();
  const headId = useId();
  const { cards, retry } = useEvidenceImages(items);
  // The picture itself, not its number: a file before it may still turn out not to be one.
  const [preview, setPreview] = useState<{ key: string; at: number } | null>(null);
  const rows = cards
    .filter((card) => card.places.length > 0)
    .sort((a, b) => evidenceRank(a.item.status) - evidenceRank(b.item.status));
  if (rows.length === 0) return null;
  const pictures = rows.flatMap(({ item, places }) => places.map((place, at) => ({
    ...place,
    item,
    key: `${item.id} ${place.fileId}`,
    url: place.file?.kind === 'image' ? place.file.url : undefined,
    alt: item.name
      ? t('projects.landingShotOf', { check: item.name, index: String(at + 1), count: String(places.length) })
      : t('sessions.transcriptImageOf', { index: String(at + 1), count: String(places.length) }),
  })));
  const found = preview ? pictures.findIndex((picture) => picture.key === preview.key) : -1;
  const current = found >= 0 ? found : Math.min(preview?.at ?? 0, pictures.length - 1);
  const shown = pictures[current]!;
  const shownName = [shown.item.name, shown.label].filter(Boolean).join(' · ');
  const report = shown.item.caption || shown.item.viewerCaption || undefined;
  const show = (at: number) => setPreview({ key: pictures[at]!.key, at });

  return (
    <>
      {title ? <div className="candidate-section-head"><strong>{title}</strong></div> : null}
      <div className="candidate-shots" data-evidence-strip="true">
        {rows.map(({ item, places }, row) => {
          const total = t('projects.landingCardScreenshots', { count: places.length });
          const hidden = places.length - PLACES_SHOWN;
          return (
            <div
              key={item.id}
              role="group"
              aria-labelledby={`${headId}-${row}`}
              className={`candidate-shots-row${item.status === 'FAILED' ? ' is-failed' : ''}`}
            >
              <div id={`${headId}-${row}`} className="candidate-shots-head">
                <StepStatusGlyph status={item.status} />
                {' '}
                <span className="candidate-shots-name" title={item.name ?? undefined}>{item.name || total}</span>
                {' '}
                {item.name ? <span className="candidate-shots-total">{total}</span> : null}
              </div>
              <div className={`candidate-shots-places${places.length === 1 ? ' is-one' : ''}`}>
                {places.slice(0, PLACES_SHOWN).map(({ fileId, file }, at) => {
                  const index = pictures.findIndex((picture) => picture.key === `${item.id} ${fileId}`);
                  const { alt } = pictures[index]!;
                  const more = at === PLACES_SHOWN - 1 && hidden > 0 ? `+${hidden}` : null;
                  const failed = file?.kind === 'failed';
                  return (
                    <button
                      key={fileId}
                      type="button"
                      className={`candidate-shot${file?.kind === 'image' && file.tall && places.length === 1 ? ' is-whole' : ''}`}
                      data-evidence-file={fileId}
                      data-evidence-state={file?.kind ?? 'loading'}
                      aria-label={failed ? t('sessions.transcriptRetryOpening', { name: alt }) : alt}
                      aria-busy={file ? undefined : true}
                      aria-description={file ? undefined : t('sessions.transcriptLoadingImage')}
                      onClick={() => (failed ? retry(fileId) : show(index))}
                    >
                      {file?.kind === 'image' ? <img src={file.url} alt="" /> : null}
                      {failed ? (
                        <span className="candidate-shot-failed">
                          <span>{t('drive.viewerPictureFailed')}</span>
                          <b>{t('common.retry')}</b>
                        </span>
                      ) : null}
                      {!file && !more ? <LoadingOutlined className="candidate-shot-loading" spin aria-hidden="true" /> : null}
                      {more ? <span className={failed ? 'candidate-shot-pill' : 'candidate-shot-hidden'}>{more}</span> : null}
                    </button>
                  );
                })}
              </div>
              {item.caption ? <EvidenceConclusion text={item.caption} check={item.name} /> : null}
            </div>
          );
        })}
      </div>
      {preview ? (
        <ImagePreview
          open
          whole
          onClose={() => setPreview(null)}
          current={current}
          onCurrentChange={show}
          group={pictures.length > 1}
          positionLabel={(index, count) => t('sessions.transcriptImageOf', { index: String(index), count: String(count) })}
          items={pictures.map(({ url, alt }) => ({ src: url, alt }))}
          caption={shownName
            ? <span className="candidate-shot-caption"><StepStatusGlyph status={shown.item.status} />{' '}<span>{shownName}</span></span>
            : report ? '' : undefined}
          report={report}
          stage={shown.url ? undefined : (
            <div className="candidate-shot-stage">
              {shown.file ? (
                <>
                  <span>{t('drive.viewerPictureFailed')}</span>
                  <button
                    type="button"
                    onClick={(event) => {
                      // This button goes away; keep the keys in the viewer.
                      event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
                      retry(shown.fileId);
                    }}
                  >
                    {t('common.retry')}
                  </button>
                </>
              ) : <LoadingOutlined spin aria-label={t('sessions.transcriptLoadingImage')} />}
            </div>
          )}
        />
      ) : null}
    </>
  );
}

function StepStatusGlyph({ status }: { status: ProjectLandingPlanStepDto['status'] }): JSX.Element {
  const { t } = useLocale();
  const REVIEW = ownerReviewLandingCopy(t);
  switch (status) {
    case 'PASSED':
    case 'REUSED':
    case 'FAST_CARRIED':
      return <CheckCircleFilled className="candidate-step-glyph is-ok" aria-label={t('projects.landingCardStepPassed')} />;
    case 'FAILED':
      return <CloseCircleFilled className="candidate-step-glyph is-failed" aria-label={t('projects.landingCardStepFailed')} />;
    // A rule that needs a person's judgment is not a failure: amber ◆, never the red ✗ (board frame C).
    case 'INCONCLUSIVE':
    case 'NEEDS_OWNER':
      return (
        <span className="candidate-step-glyph is-decision" role="img" aria-label={REVIEW.NEEDS_A_DECISION}>◆</span>
      );
    case 'RUNNING':
      return <LoadingOutlined className="candidate-step-glyph is-running" spin aria-label={t('common.running')} />;
    // Fails the same way on main: slate, not red; it does not count against the change (board frame V).
    case 'PREEXISTING':
      return (
        <span className="candidate-step-glyph is-preexisting" role="img" aria-label={REVIEW.ALREADY_FAILING_ON_MAIN}>=</span>
      );
    default:
      return <ClockCircleOutlined className="candidate-step-glyph is-pending" aria-label={t('projects.landingCardStepPending')} />;
  }
}

function SessionLinkAction({
  sessionId,
  label,
  onOpenSession,
}: {
  sessionId: string;
  label: string;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element {
  if (onOpenSession) {
    return (
      <button type="button" className="candidate-link-btn" onClick={() => onOpenSession(sessionId)}>
        {label}
      </button>
    );
  }
  return (
    <AppLink className="candidate-link-btn" to={`/sessions/${encodeId(sessionId)}`}>
      {label}
    </AppLink>
  );
}

/**
 * The evidence of a candidate's steps, one item per step in the plan's order. A step the coordinator handles
 * (`stepLeftToCoordinator`) has none: its verifier note is not evidence for the owner. A landed candidate's pictures
 * come without their check, which is the step that lists one of the files, else the one with the same summary.
 */
export function candidateEvidenceItems(
  candidate: ProjectLandingCandidateDto,
  leftToCoordinator: (step: ProjectLandingPlanStepDto) => boolean,
  t: TranslateFn,
): EvidenceThumbnailItem[] {
  const steps = candidate.plan?.steps ?? [];
  if (candidate.evidencePictures) {
    return candidate.evidencePictures.map(({ summary, files }, at) => {
      const step = steps.find((one) => files.some((file) => one.evidenceFileIds.includes(file.id)))
        ?? (summary ? steps.find((one) => one.summary === summary) : undefined);
      return {
        id: String(at),
        fileIds: files.map((file) => file.id),
        labels: files.map((file) => file.label),
        status: 'PASSED',
        name: step?.name,
        caption: summary || t('projects.landingCardVerifiedEvidence'),
      };
    });
  }
  const out: EvidenceThumbnailItem[] = [];
  for (const step of steps) {
    if (step.evidenceFileIds.length === 0 || leftToCoordinator(step)) continue;
    const failed = step.status === 'FAILED' || step.status === 'INCONCLUSIVE';
    const caption = step.summary || t(failed ? 'projects.landingCardFailingElement' : 'projects.landingCardVerifiedEvidence');
    out.push({ id: step.id, fileIds: [...new Set(step.evidenceFileIds)], status: step.status, name: step.name, caption });
  }
  return out;
}

function stepSummaryLine(step: ProjectLandingPlanStepDto, t: TranslateFn): { text: string; mono: boolean; error: boolean } | null {
  const COPY = inlineLandingCopy(t);
  const REVIEW = ownerReviewLandingCopy(t);
  if (step.status === 'FAST_CARRIED' && step.originalReceiptBaseSha) {
    return { text: COPY.FAST_CARRIED_STEP_DETAIL(shortSha(step.originalReceiptBaseSha) ?? step.originalReceiptBaseSha.slice(0, 7)), mono: false, error: false };
  }
  if (step.status === 'PREEXISTING') {
    return { text: REVIEW.FAILS_SAME_ON_MAIN(step.baseline?.baseSha7 ?? null, step.baseline?.summary?.trim() || step.summary?.trim() || null), mono: false, error: false };
  }
  if (step.baseline?.outcome === 'RUNNING') {
    return { text: REVIEW.CHECKING_MAIN(step.exitCode), mono: false, error: false };
  }
  const failed = step.status === 'FAILED';
  if (step.kind === 'SHELL') {
    if ((failed || stepNeedsDecision(step)) && step.summary) return { text: step.summary, mono: false, error: failed };
    const command = step.spec.kind === 'SHELL' ? step.spec.command : '';
    return command ? { text: command, mono: true, error: false } : null;
  }
  if (step.summary) {
    return { text: step.summary, mono: false, error: failed };
  }
  if (step.status === 'RUNNING') {
    return { text: t('projects.landingCardVerifierLive'), mono: false, error: false };
  }
  const instructions = step.spec.kind === 'AGENT_CHECK' ? step.spec.instructions : '';
  return instructions ? { text: instructions, mono: false, error: false } : null;
}

/** The coordinator's avatar mark, as the board draws it beside its rows. */
function CoordinatorMark(): JSX.Element {
  return <span className="candidate-coordinator-mark" aria-hidden="true">C</span>;
}

/** The first sentence of the reviewer's plan, for the folded reviewer row. */
function firstSentence(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  const match = /^(.+?[.!?])(\s|$)/.exec(trimmed);
  return (match ? match[1]! : trimmed).replace(/[.!?]$/, '');
}

/** Opens the landing that took this one's place: its session once read, else its card below in this chat. */
function NewLandingLink({
  candidateId,
  sessionId,
  label,
  onOpenSession,
}: {
  candidateId: string;
  sessionId: string | null;
  label: string;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element {
  return sessionId ? (
    <SessionLinkAction sessionId={sessionId} label={`${label} ›`} onOpenSession={onOpenSession} />
  ) : (
    <button
      type="button"
      className="candidate-link-btn"
      data-new-landing={candidateId}
      onClick={() => document.querySelector(`[data-candidate-id="${CSS.escape(candidateId)}"]`)?.scrollIntoView({ block: 'center' })}
    >
      {`${label} ›`}
    </button>
  );
}

/** What the coordinator did with a decline (board frame G), from the server's own fields. */
function DeclinedCoordinatorLine({
  candidate,
  newLandingSessionId,
  onOpenSession,
}: {
  candidate: ProjectLandingCandidateDto;
  newLandingSessionId: string | null;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const REVIEW = ownerReviewLandingCopy(t);
  let body: JSX.Element;
  let action: JSX.Element | null = null;
  if (candidate.declineReasonKind === 'DO_NOT_LAND') {
    body = <><strong>{REVIEW.COORDINATOR_STOPPED}</strong>{` ${REVIEW.COORDINATOR_STOPPED_TAIL}`}</>;
  } else if (candidate.replacedByCandidateId) {
    body = <><strong>{REVIEW.COORDINATOR_REVISING}</strong>{` ${REVIEW.COORDINATOR_REVISING_TAIL}`}</>;
    action = (
      <NewLandingLink
        candidateId={candidate.replacedByCandidateId}
        sessionId={newLandingSessionId}
        label={REVIEW.NEW_LANDING}
        onOpenSession={onOpenSession}
      />
    );
  } else {
    body = <><strong>{REVIEW.COORDINATOR_NOTIFIED}</strong>{` ${REVIEW.COORDINATOR_NOTIFIED_TAIL}`}</>;
  }
  return (
    <div className="candidate-coordinator-row is-slim" data-declined-next="true">
      <CoordinatorMark />
      <div className="candidate-coordinator-text">{body}</div>
      {action}
    </div>
  );
}

/**
 * "Decline…" (board frame F, owner pick Q3): why the owner says no, as the reason kind the server
 * acts on — Needs changes (the default) lets the coordinator revise, Don't land stops it — plus an
 * optional note, sent together as the decline's `reason`.
 */
export function DeclineLandingDialog({
  open,
  branch,
  busy,
  onClose,
  onDecline,
}: {
  open: boolean;
  branch: string;
  busy: boolean;
  onClose: () => void;
  onDecline: (body: { reasonKind: LandingDeclineReasonKind; reason: string }) => void;
}): JSX.Element {
  const { t } = useLocale();
  const REVIEW = ownerReviewLandingCopy(t);
  const [kind, setKind] = useState<LandingDeclineReasonKind>('NEEDS_CHANGES');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (open) {
      setKind('NEEDS_CHANGES');
      setNote('');
    }
  }, [open]);
  const options: Array<{ kind: LandingDeclineReasonKind; label: string; hint: string }> = [
    { kind: 'NEEDS_CHANGES', label: REVIEW.DECLINE_NEEDS_CHANGES, hint: REVIEW.DECLINE_NEEDS_CHANGES_HINT },
    { kind: 'DO_NOT_LAND', label: REVIEW.DECLINE_DO_NOT_LAND, hint: REVIEW.DECLINE_DO_NOT_LAND_HINT },
  ];
  const submit = () => {
    // The recorded reason stays English: the coordinator reads it.
    const label = kind === 'DO_NOT_LAND' ? OWNER_REVIEW_LANDING_COPY.DECLINE_DO_NOT_LAND : OWNER_REVIEW_LANDING_COPY.DECLINE_NEEDS_CHANGES;
    const trimmed = note.trim();
    onDecline({ reasonKind: kind, reason: trimmed ? `${label}: ${trimmed}` : label });
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={REVIEW.DECLINE_TITLE}
      description={REVIEW.DECLINE_LEAD(branch)}
      width={460}
      busy={busy}
      className="candidate-decline-dialog"
      footer={(
        <>
          <Button size="small" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button size="small" variant="primary" danger loading={busy} onClick={submit} data-decline-submit="true">
            {REVIEW.DECLINE}
          </Button>
        </>
      )}
    >
      <div className="candidate-decline-options" role="radiogroup" aria-label={REVIEW.DECLINE_TITLE}>
        {options.map((option) => (
          <label
            key={option.kind}
            className={`candidate-decline-option${kind === option.kind ? ' is-chosen' : ''}`}
            data-decline-kind={option.kind}
          >
            <input
              type="radio"
              name="candidate-decline-kind"
              checked={kind === option.kind}
              onChange={() => setKind(option.kind)}
            />
            <span>
              <strong>{option.label}</strong>
              <span className="candidate-decline-hint">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <Textarea
        className="candidate-decline-note"
        value={note}
        maxLength={1000}
        autoSize={{ minRows: 2, maxRows: 6 }}
        placeholder={REVIEW.DECLINE_NOTE}
        onChange={(event) => setNote(event.target.value)}
      />
    </Dialog>
  );
}

/**
 * The coordinator's question bound to this candidate, drawn inside the card (board frame D, owner pick
 * Q1): the recommended answer first, and the tree the server bound it to. The answer goes by option
 * index, as on every question card; the server applies the binding (`landingApproval`).
 */
function BoundQuestionBlock({
  projectId,
  row,
  onAnswered,
}: {
  projectId: string;
  row: ProjectOpenItemRow;
  onAnswered: () => void;
}): JSX.Element | null {
  const { t } = useLocale();
  const REVIEW = ownerReviewLandingCopy(t);
  const question = row.question;
  const [chosen, setChosen] = useState<number | null>(question?.recommendedOption ?? null);
  const answer = useMutation({
    mutationFn: (option: number) =>
      api(`/projects/${encodeURIComponent(projectId)}/open-items/${encodeURIComponent(row.itemId)}/answer`, {
        method: 'POST',
        body: { option },
      }),
    onSuccess: onAnswered,
  });
  if (!question) return null;
  const order = question.options.map((_, index) => index);
  const recommended = question.recommendedOption;
  if (recommended != null && recommended >= 0 && recommended < order.length) {
    order.splice(order.indexOf(recommended), 1);
    order.unshift(recommended);
  }
  const treeSha7 = shortSha(row.landingApproval?.candidateTreeSha ?? null);
  return (
    <div className="candidate-question" data-bound-question={row.itemId}>
      <div className="candidate-question-from">
        <CoordinatorMark />
        <span>{REVIEW.COORDINATOR_ASKS}</span>
      </div>
      <div className="candidate-question-text">{question.question}</div>
      <div className="candidate-question-options" role="radiogroup" aria-label={question.question}>
        {order.map((index) => {
          const option = question.options[index]!;
          return (
            <label
              key={index}
              className={`candidate-question-option${chosen === index ? ' is-chosen' : ''}`}
              data-option-index={index}
            >
              <input
                type="radio"
                name={`candidate-question-${row.itemId}`}
                checked={chosen === index}
                onChange={() => setChosen(index)}
              />
              <span>
                <strong>{option.label}</strong>
                {index === recommended ? <span className="candidate-question-recommended">{REVIEW.RECOMMENDED}</span> : null}
                {option.description ? <span className="candidate-question-why">{option.description}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      {answer.isError ? (
        <Alert type="error" title={t('projects.landingReviewAnswerNotRecorded')} description={(answer.error as Error).message} />
      ) : null}
      <div className="candidate-question-foot">
        <span className="candidate-question-tree">{treeSha7 ? REVIEW.APPLIES_TO_TREE(treeSha7) : null}</span>
        <Button
          variant="primary"
          size="small"
          disabled={chosen === null || answer.isPending || answer.isSuccess}
          loading={answer.isPending}
          onClick={() => {
            if (chosen !== null) answer.mutate(chosen);
          }}
        >
          {REVIEW.ANSWER}
        </Button>
      </div>
    </div>
  );
}

/** The part of the project document the coordinator row reads (`GET /projects/:id`). */
interface CandidateProjectView {
  title?: string | null;
  coordinatorSessionId?: string | null;
}

/**
 * Shared Agent-First Landing Candidate card rendered in both Coordinator Chat (`variant="inline"`, §11.3)
 * and the Landings Window (`variant="window"`, §11.4).
 *
 * A NEEDS_OWNER candidate is drawn by who holds it (board `docs/mocks/landing-card-needs-owner`):
 * the coordinator (C), the coordinator's question to the owner (D), the owner for untrusted content
 * (E1/E2) or for a mergeable decision (N1, with "What changes for you"). A declined one is one line that says who
 * declined, why, and what the coordinator did next (G).
 */
export function CandidateReceiptCard({
  candidate: initial,
  projectId,
  variant,
  onOpenSession,
  onWatchSession,
  onSettled,
  now = Date.now(),
  defaultExpanded,
  compact = false,
  showPictures = false,
  details = false,
  onLeave,
}: {
  candidate: ProjectLandingCandidateDto;
  projectId: string;
  variant: 'inline' | 'window';
  onOpenSession?: (sessionId: string) => void;
  onWatchSession?: (sessionId: string) => void;
  onSettled?: () => void;
  now?: number;
  defaultExpanded?: boolean;
  /** The conversation's card: always small, with its details in the side panel. */
  compact?: boolean;
  /** Draws the checks' screenshots on the compact card too: the conversation has the room, the project column does not. */
  showPictures?: boolean;
  /** Inside the details panel (board `docs/mocks/landing-details-side-panel`): checks first, the rest folded. */
  details?: boolean;
  /** Closes the details when one of their task links opens the task, which would otherwise lie behind them. */
  onLeave?: () => void;
}): JSX.Element {
  const { t, resolved } = useLocale();
  const COPY = inlineLandingCopy(t);
  const REVIEW = ownerReviewLandingCopy(t);
  const COMPACT = compactLandingCopy(t);
  const qc = useQueryClient();
  const [localCandidate, setLocalCandidate] = useState<ProjectLandingCandidateDto | null>(null);
  // A press on a stale card (CANDIDATE_NOT_AWAITING_OWNER) reads "This landing moved on" until the refetch arrives.
  const [staleCard, setStaleCard] = useState(false);
  useEffect(() => {
    setLocalCandidate(null);
    setStaleCard(false);
  }, [initial]);
  const candidate = localCandidate && localCandidate.id === initial.id ? localCandidate : initial;
  const [expanded, setExpanded] = useState<boolean>(() =>
    defaultExpanded !== undefined ? defaultExpanded : !(variant === 'inline' && candidate.state === 'LANDED'),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [decideMyself, setDecideMyself] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [shellFoldOpen, setShellFoldOpen] = useState(false);
  const [reviewerFoldOpen, setReviewerFoldOpen] = useState(false);
  const [declinedChecksOpen, setDeclinedChecksOpen] = useState(false);
  const landingDetails = useLandingDetails({ candidate, projectId, onOpenSession });
  // What the reader opened or closed in the details: a check's id, a group, or the review.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setToggled((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // The page opens a pressed task link from a capture listener on the document that stops the event (lib/taskInPlace),
  // so no React handler hears it: listen before it, and close once the press has been handled.
  const leave = useRef(onLeave);
  useEffect(() => { leave.current = onLeave; });
  useEffect(() => {
    if (!details) return;
    const onClick = (event: globalThis.MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if ((event.target as Element | null)?.closest?.('[data-landing-task]')) setTimeout(() => leave.current?.(), 0);
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [details]);

  const prevStateRef = useRef(candidate.state);
  useEffect(() => {
    if (variant === 'inline' && prevStateRef.current !== 'LANDED' && candidate.state === 'LANDED') {
      setExpanded(false);
    }
    prevStateRef.current = candidate.state;
  }, [candidate.state, variant]);

  const isAwaiting = candidate.state === 'AWAITING_OWNER';
  const isQueuedToLand = candidate.state === 'QUEUED_TO_LAND';
  const isOwnerQueued = isQueuedToLand && candidate.queuedBy === 'OWNER';
  const isPriorityQueued = isQueuedToLand && (candidate.catchUpAttempt > 0 || Boolean(candidate.catchUpFromId));
  const approvalQueued = isAwaiting && candidate.approvalQueued === true;
  const isDeclined = candidate.state === 'DECLINED';
  const decliner = useDecidedBy()(candidate.decidedById);
  const declinedWords = decliner ? t('projects.landingReviewMemberDeclined', { name: decliner }) : REVIEW.YOU_DECLINED;
  const movedOn = staleCard || isLandingMovedOn(candidate);
  const coordinatorHeld = isAwaiting && candidate.reviewHolder === 'COORDINATOR';

  // The coordinator's question bound to this candidate (frame D) is one of the owner's open items.
  const openItems = useQuery({
    ...projectOpenItemsQuery(projectId),
    enabled: coordinatorHeld && Boolean(projectId),
    refetchInterval: coordinatorHeld ? streamPoll(20_000) : false,
  });
  const boundQuestion = coordinatorHeld ? boundLandingQuestion(openItems.data?.needsYou, candidate.id) : null;
  const mode = ownerReviewMode(candidate, boundQuestion);

  // Frame C names the coordinator and opens its conversation. While the candidate verifies, a check left
  // without a result also reads whether the project has a coordinator to take it over.
  const verifyingWithoutResult = !isAwaiting && !isCandidateTerminal(candidate.state)
    && (candidate.plan?.steps ?? []).some(stepLeftWithoutResult);
  const agentsFixing = isAgentsFixing(candidate);
  const project = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<CandidateProjectView>(`/projects/${encodeURIComponent(projectId)}`),
    enabled: (mode === 'coordinator' || verifyingWithoutResult || agentsFixing) && Boolean(projectId),
  });

  // Frame G's "New landing ›" and a moved-on card's "Newer landing ›" open the resubmission's own landing.
  const replacementId = isDeclined || movedOn ? (candidate.replacedByCandidateId ?? null) : null;
  const replacement = useQuery({
    ...projectLandingsQuery(projectId, replacementId),
    enabled: Boolean(replacementId && projectId),
  });
  const newLandingSessionId = replacementId ? (resolveLineageCandidate(replacement.data)?.landingSessionId ?? null) : null;

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['project-landings', projectId] });
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
    void qc.invalidateQueries({ queryKey: ['project', projectId, 'integration'] });
    void qc.invalidateQueries({ queryKey: ['project', projectId, 'open-items'] });
    void qc.invalidateQueries({ queryKey: ['sessions'] });
    void qc.invalidateQueries({ queryKey: ['projects'] });
    if (candidate.landingSessionId) {
      void qc.invalidateQueries({ queryKey: ['session', candidate.landingSessionId] });
    }
    onSettled?.();
  };

  // The card was stale (superseded, settled, or acted on elsewhere): not a refused decision, so no error.
  const onOwnerActionError = (err: Error) => {
    if ((err as { code?: string }).code === 'CANDIDATE_NOT_AWAITING_OWNER') {
      setActionError(null);
      setStaleCard(true);
      invalidate();
      return;
    }
    setActionError(err.message);
  };

  const approve = useMutation({
    mutationFn: () =>
      approveLandingCandidate(projectId, candidate.id, {
        candidateTreeSha: candidate.candidateTreeSha ?? '',
        policyRevision: candidate.policyRevision,
      }),
    // The door answers with a receipt: LANDING now, or AWAITING_OWNER with the approval queued (J1 busy).
    onSuccess: (receipt) => {
      setActionError(null);
      setLocalCandidate({
        ...candidate,
        state: receipt.state,
        approvalQueued: receipt.approvalQueued === true,
        ...(receipt.state === 'QUEUED_TO_LAND'
          ? {
              queuedBy: 'OWNER',
              queuedToLandAt: receipt.queuedToLandAt ?? candidate.queuedToLandAt ?? null,
              queuePosition: receipt.queuePosition ?? candidate.queuePosition ?? null,
              queueLength: receipt.queueLength ?? candidate.queueLength ?? null,
            }
          : {}),
      });
      invalidate();
    },
    onError: onOwnerActionError,
  });

  const decline = useMutation({
    mutationFn: (body: { reasonKind: LandingDeclineReasonKind; reason: string }) =>
      declineLandingCandidate(projectId, candidate.id, body),
    onSuccess: (updated) => {
      setActionError(null);
      setDeclineOpen(false);
      setLocalCandidate(updated);
      invalidate();
    },
    onError: (err: Error) => {
      setDeclineOpen(false);
      onOwnerActionError(err);
    },
  });

  const clearInjection = useMutation({
    mutationFn: () => clearInjectionLandingCandidate(projectId, candidate.id),
    onSuccess: (updated) => {
      setActionError(null);
      setLocalCandidate(updated);
      invalidate();
    },
    onError: onOwnerActionError,
  });

  const cancel = useMutation({
    mutationFn: () => cancelLandingCandidate(projectId, candidate.id),
    onSuccess: (updated) => {
      setActionError(null);
      setLocalCandidate(updated);
      invalidate();
    },
  });

  const branch = candidateBranchName(candidate);
  const taskCount = Math.max(1, candidate.sourceTaskIds.length || candidate.sourceCommits.length);
  const treeSha7 = shortSha(candidate.candidateTreeSha);
  const baseSha7 = shortSha(candidate.baseSha);
  const fromBaseSha7 = shortSha(candidate.fastCarryFromBaseSha);
  const landedSha7 = shortSha(candidate.landedSha);
  const patchDigest8 = candidate.candidatePatchDigest ? candidate.candidatePatchDigest.slice(0, 8) : null;
  const fastCarriedLabel = candidate.fastCarried ? COPY.FAST_CARRIED_ONTO(branch, fromBaseSha7, baseSha7) : null;
  const approvalCarriedLabel = candidate.approvalCarried ? COPY.APPROVAL_CARRIED(patchDigest8) : null;
  const queuePillText = isOwnerQueued
    ? COPY.APPROVED_QUEUED_POS(candidate.queuePosition)
    : COPY.QUEUED_TO_LAND_POS(candidate.queuePosition, isPriorityQueued);
  const queueSubtitle = isOwnerQueued
    ? COPY.APPROVED_QUEUED_SUBTITLE(branch)
    : isPriorityQueued
      ? COPY.QUEUED_PRIORITY_SUBTITLE(branch)
      : COPY.QUEUED_WAITING_SUBTITLE(branch);
  const duration = candidateDurationLabel(candidate, now, t);
  const steps = currentPlanSteps(candidate);
  const shellCount = steps.filter((s) => s.kind === 'SHELL').length;
  const agentCount = steps.filter((s) => s.kind === 'AGENT_CHECK').length;
  const reusedSteps = steps.filter((s) => s.status === 'REUSED');
  const terminal = isCandidateTerminal(candidate.state);
  // A check the verifier left without a result (it could not run it, or could not decide) is not the
  // owner's to decide while the candidate still verifies in a project with a coordinator (nobody holds it
  // yet), or once the coordinator holds it: one line, the note folded, no "Needs a decision" cue. The
  // owner holding it, or a project with no coordinator, keeps the full note and the cue.
  const noResultLine = (step: ProjectLandingPlanStepDto): string | null => {
    if (terminal || !stepLeftWithoutResult(step)) return null;
    if (isAwaiting) return candidate.reviewHolder === 'COORDINATOR' ? REVIEW.NO_RESULT_COORDINATOR_HANDLES : null;
    return project.data?.coordinatorSessionId ? REVIEW.NO_RESULT_YET : null;
  };
  const leftToCoordinator = (step: ProjectLandingPlanStepDto): boolean => noResultLine(step) !== null;
  const evidenceItems = candidateEvidenceItems(candidate, leftToCoordinator, t);
  const isLanded = candidate.state === 'LANDED';
  const isFailed = candidate.state === 'FAILED' || candidate.state === 'CONFLICT' || candidate.state === 'DECLINED';
  const hasActiveJob = Boolean(candidate.currentJobId && ['QUEUED', 'RUNNING', 'PULL_REQUEST'].includes(candidate.currentJobState ?? ''));
  const verifierRunning = candidate.state === 'VERIFYING' && steps.some(step => step.kind === 'AGENT_CHECK' && step.status === 'RUNNING');
  let waitingLabel: string | null = null;
  if (!hasActiveJob && !verifierRunning && (candidate.state === 'PREPARING' || candidate.state === 'LANDING' || candidate.state === 'VERIFYING')) {
    if (candidate.currentJobId && candidate.currentJobState) {
      waitingLabel = COPY.AWAITING_JOB_RESULT;
    } else if (candidate.state !== 'VERIFYING') {
      waitingLabel = COPY.NO_ACTIVE_JOB;
    } else {
      waitingLabel = COPY.VERIFICATION_PENDING;
    }
  }
  const isRunning = !terminal && !isAwaiting;
  const hasAgentFailure = steps.some((s) => s.kind === 'AGENT_CHECK' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE'));
  const hasShellFailure = steps.some((s) => s.kind === 'SHELL' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE'));
  const hasVerifiedWiki = Boolean(candidate.plan?.wikiSourcesUsed.some((w) => w.verified));
  const isHighRisk = candidate.plan?.riskLevel === 'HIGH';
  // The board's folds (owner pick Q4) apply to the cards it drew: a NEEDS_OWNER review and a decline.
  const folded = mode !== null || isDeclined || agentsFixing;
  const ownerActions = candidateOwnerActions(candidate);
  const ownerBrief = candidateOwnerBrief(candidate);
  const unrunCount = steps.filter(stepNeverRan).length;
  const preexistingCount = steps.filter((s) => s.status === 'PREEXISTING').length;
  // The tree seal only when every check is done (design §3.4); an older server sends no verification.
  const verificationComplete = candidate.verification === undefined || candidate.verification === 'COMPLETE';
  const treeSeal = !treeSha7 || !verificationComplete
    ? null
    : candidate.verification === 'COMPLETE' && steps.length > 0
      ? `✓ ${REVIEW.CHECKS_DONE(steps.length, treeSha7)}${preexistingCount > 0 ? ` · ${REVIEW.ALREADY_ON_MAIN(preexistingCount)}` : ''}`
      : `✓ ${COPY.VERIFIED_TREE(treeSha7)}`;

  // Not again in the details, which open beside the card that says it.
  const hold = details ? null : <CandidateHold candidate={candidate} projectId={projectId} now={now} />;

  // ── Auto-collapsed compact settled receipt in Coordinator Chat (§11.3) ───────────────────────
  const settledSummary = isLanded ? [
    candidate.fastCarried ? COPY.FAST_CARRIED_ONTO(branch) : null,
    shellCount > 0 ? t('projects.landingCardShellDone', { count: String(shellCount) }) : null,
    agentCount > 0
      ? evidenceItems.length > 0
        ? t('projects.landingCardAgentDoneScreenshots', { agents: String(agentCount), count: evidenceItems.length })
        : t('projects.landingCardAgentDone', { count: String(agentCount) })
      : null,
    candidate.gateVerdict ? t('projects.landingCardPolicySigned', { verdict: candidate.gateVerdict }) : null,
  ].filter(Boolean).join(' · ') : '';
  if (variant === 'inline' && !compact && isLanded && !expanded) {

    return (
      <section
        className="candidate-receipt-card is-landed is-compact"
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-collapsed="true"
      >
        <div className="candidate-receipt-head">
          <span className="candidate-receipt-title">
            <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
            <span>{COPY.LANDED_INTO(branch, taskCount, landedSha7)}</span>
          </span>
          <span className="candidate-status-pill is-landed">
            {duration ? t('projects.landingCardAutomatically', { duration }) : COPY.GATE_PASSED}
          </span>
        </div>
        {hold}
        <div className="candidate-receipt-foot">
          {treeSha7 ? (
            <span className="candidate-tree-seal">
              {`✓ ${COPY.VERIFIED_EQUALS_LANDED(treeSha7, treeSha7)}`}
            </span>
          ) : null}
          <span className="candidate-actions">
            <button type="button" className="candidate-link-btn" onClick={() => setExpanded(true)}>
              {`${COPY.EXPAND} ⌄`}
            </button>
          </span>
        </div>
        {settledSummary ? <div className="candidate-settled-summary">{settledSummary}</div> : null}
      </section>
    );
  }

  // ── Shared pieces ─────────────────────────────────────────────────────────────────────────────
  const stepRow = (step: ProjectLandingPlanStepDto): JSX.Element => {
    const waits = folded && (stepWaitsUpstream(step) || ((agentsFixing || candidate.verification === 'INCOMPLETE') && stepNeverRan(step)));
    const waitText = agentsFixing
      ? REVIEW.DIDNT_RUN_YET
      : candidate.verification === 'INCOMPLETE' ? REVIEW.DIDNT_RUN : REVIEW.WAITS_FOR_CHECK_ABOVE;
    const noResult = waits ? null : noResultLine(step);
    const handedOver = noResult !== null;
    const preexisting = step.status === 'PREEXISTING';
    const sub = waits
      ? { text: waitText, mono: false, error: false }
      : noResult !== null
        ? { text: noResult, mono: false, error: false }
        : stepSummaryLine(step, t);
    const stepDur = waits ? null : stepDurationLabel(step, now, t);
    const stepFailed = step.status === 'FAILED';
    const needsDecision = stepNeedsDecision(step) && !handedOver;
    const sandbox = shellStepSandboxBadge(step, t);
    const glyph = waits ? (
      <span className="candidate-step-glyph is-waiting" role="img" aria-label={waitText}>○</span>
    ) : handedOver ? (
      <span className="candidate-step-glyph is-waiting" role="img" aria-label={REVIEW.NO_RESULT}>◇</span>
    ) : !hasActiveJob && step.kind === 'SHELL' && step.status === 'RUNNING' ? (
      <span className="candidate-step-glyph" aria-label={COPY.NO_ACTIVE_JOB}>○</span>
    ) : (
      <StepStatusGlyph status={step.status} />
    );
    const badges = (
      <>
        {needsDecision ? <span className="candidate-decision-chip">{REVIEW.NEEDS_A_DECISION}</span> : null}
        {sandbox ? (
          <span className="candidate-sandbox-badge" title={sandbox.title} data-step-sandbox="true">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 1.75 13.5 4.75v6.5L8 14.25 2.5 11.25v-6.5z" />
              <path d="M2.5 4.75 8 7.75l5.5-3M8 7.75v6.5" />
            </svg>
            <span>{COPY.SANDBOX_BADGE}</span>
            {sandbox.detail && !details ? <span className="candidate-sandbox-image">{`· ${sandbox.detail}`}</span> : null}
          </span>
        ) : null}
        {step.status === 'REUSED' ? (
          <span className="candidate-reused-badge">{COPY.REUSED_BADGE}</span>
        ) : null}
        {step.status === 'FAST_CARRIED' ? (
          <span className="candidate-fast-carried-badge" data-fast-carried-step="true">{COPY.FAST_CARRIED_BADGE}</span>
        ) : null}
        {preexisting ? (
          <span className="candidate-on-main-badge" data-on-main="true">{REVIEW.ON_MAIN_BADGE}</span>
        ) : null}
        {step.quiet && (step.kind === 'AGENT_CHECK' || hasActiveJob) ? (
          <span className="candidate-quiet-badge" data-quiet="true">
            {details ? quietLivenessLabel(step.quietSeconds, t) : `${COPY.QUIET_BADGE} · ${quietLivenessLabel(step.quietSeconds, t)}`}
          </span>
        ) : null}
      </>
    );
    const note = handedOver && step.summary ? (
      <details className="candidate-step-note" data-verifier-note="true">
        <summary>{REVIEW.VERIFIER_NOTE}</summary>
        <div className="candidate-step-note-body">{step.summary}</div>
      </details>
    ) : null;
    const link = step.kind === 'AGENT_CHECK' && step.verifierSessionId ? (
      <SessionLinkAction
        sessionId={step.verifierSessionId}
        label={`${step.status === 'RUNNING' ? COPY.WATCH : stepFailed ? COPY.SCREENSHOT : COPY.REPORT} ›`}
        onOpenSession={step.status === 'RUNNING' && onWatchSession ? onWatchSession : onOpenSession}
      />
    ) : null;
    if (details) {
      // One line per check. What stopped it stays in view; why it was planned and what it ran open on a press.
      const attention = stepFailed || stepNeedsDecision(step) || preexisting || step.baseline?.outcome === 'RUNNING';
      const open = toggled.has(step.id);
      const command = step.spec.kind === 'SHELL' ? step.spec.command : '';
      const said = step.spec.kind === 'AGENT_CHECK' ? (!attention && step.summary) || step.spec.instructions : '';
      return (
        <div
          key={step.id}
          className={`candidate-step-row is-line${stepFailed ? ' is-failed' : ''}${needsDecision ? ' is-needs-decision' : ''}${preexisting ? ' is-preexisting' : ''}`}
          data-step-kind={step.kind}
          data-step-status={step.status}
        >
          <div className="candidate-step-line">
            {glyph}
            <button type="button" className="candidate-step-toggle" aria-expanded={open} onClick={() => toggle(step.id)}>
              {step.name}
            </button>
            {step.kind === 'AGENT_CHECK' ? <span className="candidate-step-kind is-agent">{COPY.AGENT_BADGE}</span> : null}
            {badges}
            <span className="candidate-step-right">
              {stepDur ? <span>{stepDur}</span> : null}
              {link}
              <span className="candidate-step-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
            </span>
          </div>
          {attention && sub ? (
            <div className={`candidate-step-body candidate-step-sub${sub.error ? ' is-error' : ''}${sub.error && command ? ' is-mono' : ''}`}>{sub.text}</div>
          ) : null}
          {note ? <div className="candidate-step-body">{note}</div> : null}
          {open ? (
            <div className="candidate-step-body" data-step-opened={step.id}>
              {step.why ? <div className="candidate-step-sub">{t('projects.landingDetailsWhy', { why: step.why })}</div> : null}
              {sandbox ? <div className="candidate-step-sub">{sandbox.title}</div> : null}
              {said ? <div className="candidate-step-said">{said}</div> : null}
              {command ? (
                <LandingStepTerminal command={command}>
                  {step.integrationJobId && candidate.landingSessionId && step.startedAt ? (
                    <LandingStepOutput
                      sessionId={candidate.landingSessionId}
                      jobId={step.integrationJobId}
                      running={step.status === 'RUNNING'}
                      failed={stepFailed || preexisting}
                      exitCode={step.exitCode}
                    />
                  ) : null}
                </LandingStepTerminal>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    }
    return (
      <div
        key={step.id}
        className={`candidate-step-row${stepFailed ? ' is-failed' : ''}${needsDecision ? ' is-needs-decision' : ''}${preexisting ? ' is-preexisting' : ''}`}
        data-step-kind={step.kind}
        data-step-status={step.status}
      >
        {glyph}
        <span className={`candidate-step-kind ${step.kind === 'SHELL' ? 'is-shell' : 'is-agent'}`}>
          {step.kind === 'SHELL' ? COPY.SHELL_BADGE : COPY.AGENT_BADGE}
        </span>
        <div className="candidate-step-main">
          <div className="candidate-step-name">
            <span>{step.name}</span>
            {badges}
          </div>
          {sub ? (
            <div className={`candidate-step-sub${sub.mono ? ' is-mono' : ''}${sub.error ? ' is-error' : ''}`}>
              {sub.text}
            </div>
          ) : null}
          {note}
        </div>
        <div className="candidate-step-right">
          {stepDur ? <span>{stepDur}</span> : null}
          {link}
        </div>
      </div>
    );
  };

  // Q4: every passed shell check folds into one row; "Show" lists them again.
  const shellSteps = steps.filter((s) => s.kind === 'SHELL');
  const passedShell = shellSteps.filter((s) => s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED');
  const foldShell = folded && passedShell.length >= 2
    && shellSteps.every((s) => s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED' || s.status === 'PREEXISTING');
  const shellSeconds = passedShell.reduce((sum, s) => {
    const start = s.startedAt ? Date.parse(s.startedAt) : NaN;
    const end = s.finishedAt ? Date.parse(s.finishedAt) : NaN;
    return Number.isFinite(start) && Number.isFinite(end) ? sum + (end - start) / 1000 : sum;
  }, 0);

  const pullRequestRow = candidate.pullRequest ? (
    <div className="candidate-step-row" data-step-kind="GITHUB">
      <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
      <span className="candidate-step-kind is-github">{COPY.GITHUB_BADGE}</span>
      <div className="candidate-step-main">
        <div className="candidate-step-name">
          {t('projects.landingCardPrChecks', { number: String(candidate.pullRequest.number) })}
        </div>
      </div>
      <div className="candidate-step-right">
        {candidate.pullRequest.url ? (
          <a
            className="candidate-link-btn"
            href={candidate.pullRequest.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {`${COPY.PR} ›`}
          </a>
        ) : null}
      </div>
    </div>
  ) : null;

  const fullStepsList = steps.length > 0 || candidate.pullRequest ? (
    <div className="candidate-steps-list" data-candidate-steps="true">
      {foldShell ? (
        <>
          <div className="candidate-step-row is-folded" data-step-kind="SHELL" data-shell-fold="true">
            <CheckCircleFilled className="candidate-step-glyph is-ok" aria-label={t('projects.landingCardStepPassed')} />
            <span className="candidate-step-kind is-shell">{COPY.SHELL_BADGE}</span>
            <div className="candidate-step-main">
              <div className="candidate-step-name"><span>{REVIEW.SHELL_CHECKS_PASSED(passedShell.length)}</span></div>
              <div className="candidate-step-sub">{passedShell.map((s) => s.name).join(t('projects.landingDiffComma'))}</div>
            </div>
            <div className="candidate-step-right">
              {shellSeconds > 0 ? <span>{formatDurationSeconds(shellSeconds, t)}</span> : null}
              <button type="button" className="candidate-link-btn" onClick={() => setShellFoldOpen((v) => !v)}>
                {shellFoldOpen ? `${REVIEW.HIDE} ⌃` : `${REVIEW.SHOW} ⌄`}
              </button>
            </div>
          </div>
          {shellFoldOpen ? passedShell.map(stepRow) : null}
          {steps.filter((s) => s.kind !== 'SHELL' || s.status === 'PREEXISTING').map(stepRow)}
        </>
      ) : (
        steps.map(stepRow)
      )}
      {pullRequestRow}
    </div>
  ) : null;

  // ── The details popup's checks: what needs someone, then what runs, then the folded rest ─────────
  const passed = (s: ProjectLandingPlanStepDto) => s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED';
  const settledChecks = terminal || isAwaiting;
  const groups = [
    { key: 'failed', label: 'projects.landingDetailsFailed', fold: false, steps: steps.filter((s) => s.status === 'FAILED') },
    { key: 'decision', label: 'projects.landingDetailsDecision', fold: false, steps: steps.filter(stepNeedsDecision) },
    { key: 'running', label: 'projects.landingDetailsRunning', fold: false, steps: steps.filter((s) => s.status === 'RUNNING') },
    {
      key: 'waiting',
      label: settledChecks ? 'projects.landingDetailsNeverRan' : 'projects.landingDetailsWaiting',
      fold: true,
      steps: steps.filter(stepNeverRan),
    },
    { key: 'on-main', label: 'projects.landingDetailsOnMain', fold: false, steps: steps.filter((s) => s.status === 'PREEXISTING') },
    { key: 'passed', label: 'projects.landingDetailsPassed', fold: true, steps: steps.filter(passed) },
  ] as const;
  const shownGroups = groups.filter((group) => group.steps.length > 0);
  const groupWords = (group: (typeof groups)[number]) =>
    group.key === 'decision'
      ? t('projects.landingDetailsDecision', { count: group.steps.length })
      : t(group.label as 'projects.landingDetailsPassed', { count: String(group.steps.length) });
  const detailsStepsList = steps.length > 0 || candidate.pullRequest ? (
    <div className="candidate-checks" data-details-checks="true">
      {steps.length > 0 ? (
        <>
          <div className="candidate-section-head">
            <strong>{t('projects.landingDetailsChecks')}</strong>
            <span>{shownGroups.map(groupWords).join(' · ')}</span>
          </div>
          <div className="candidate-checks-bar" aria-hidden="true">
            {[...shownGroups].sort((a, b) => Number(b.key === 'passed') - Number(a.key === 'passed'))
              .flatMap((group) => group.steps.map((s) => <i key={s.id} className={`is-${group.key}`} />))}
          </div>
        </>
      ) : null}
      <div className="candidate-steps-list" data-candidate-steps="true">
        {shownGroups.map((group) => {
          // A group folds only to make room for another: the checks of a landing where all passed are listed.
          if (!group.fold || group.steps.length < 2 || shownGroups.length < 2) return group.steps.map(stepRow);
          const open = toggled.has(group.key);
          // A check being read when it passes stays in view under its folded group; closing the group closes its checks.
          const shown = open ? group.steps : group.steps.filter((s) => toggled.has(s.id));
          const toggleGroup = () => {
            if (open) setToggled((prev) => new Set([...prev].filter((key) => !group.steps.some((s) => s.id === key))));
            toggle(group.key);
          };
          return (
            <Fragment key={group.key}>
              <div className="candidate-step-row is-line is-group" data-check-group={group.key}>
                <div className="candidate-step-line">
                  <StepStatusGlyph status={group.key === 'passed' ? 'PASSED' : 'PENDING'} />
                  <button type="button" className="candidate-step-toggle" aria-expanded={open} onClick={toggleGroup}>
                    {groupWords(group)}
                  </button>
                  <span className="candidate-group-names">
                    {open ? null : group.steps.map((s) => s.name).join(t('projects.landingDiffComma'))}
                  </span>
                  <span className="candidate-step-right">
                    <span className="candidate-step-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  </span>
                </div>
              </div>
              {shown.length > 0 ? <div className="candidate-group-steps">{shown.map(stepRow)}</div> : null}
            </Fragment>
          );
        })}
        {pullRequestRow}
      </div>
    </div>
  ) : null;
  const stepsList = details ? detailsStepsList : fullStepsList;

  const sourceTasks = candidate.sourceTasks ?? [];
  const allTasks = toggled.has('tasks');
  const tasksList = details && sourceTasks.length > 0 ? (
    <div className="candidate-tasks" data-details-tasks="true">
      <div className="candidate-section-head"><strong>{t('projects.landingDetailsTasks')}</strong><span>{sourceTasks.length}</span></div>
      <ul>
        {(allTasks ? sourceTasks : sourceTasks.slice(0, TASKS_SHOWN)).map((task) => (
          <li key={task.id}>
            <AppLink data-landing-task={task.id} to={`/tasks/${encodeId(task.id)}`}>{task.title}</AppLink>
          </li>
        ))}
      </ul>
      {sourceTasks.length > TASKS_SHOWN ? (
        <button type="button" className="candidate-link-btn" aria-expanded={allTasks} onClick={() => toggle('tasks')}>
          {allTasks ? t('common.showLess') : t('projects.landedMore', { count: String(sourceTasks.length - TASKS_SHOWN) })}
        </button>
      ) : null}
    </div>
  ) : null;

  const amendedSteps = amendedPlanSteps(candidate);
  const amendedList = amendedSteps.length > 0 ? (
    <ul className="candidate-policy-findings" data-amended-steps="true">
      {amendedSteps.map(({ step, replacedBy }) => (
        <li key={step.id} data-amended-step={step.id}>
          <s>{step.name}</s>
          {` — ${replacedBy ? REVIEW.REPLACED_BY_STEP(replacedBy) : REVIEW.REPLACED_BY_REVIEWER}`}
        </li>
      ))}
    </ul>
  ) : null;
  // Until the plan is written its box has nothing to say, but the agent writing it can be watched.
  const planningWatch = candidate.state === 'PLANNING' && !candidate.plan && candidate.policySessionId ? (
    <SessionLinkAction
      sessionId={candidate.policySessionId}
      label={`${COPY.WATCH} ›`}
      onOpenSession={onWatchSession ?? onOpenSession}
    />
  ) : null;
  const fullPolicyBoxes = (
    <>
      {planningWatch ? (
        <div className="candidate-policy-box" data-policy-planning="true">
          <div className="candidate-policy-box-head">
            <span>{`✦ ${COPY.POLICY_AGENT_TURN1}`}</span>
            {planningWatch}
          </div>
        </div>
      ) : null}
      {candidate.plan ? (
        <div className="candidate-policy-box" data-policy-turn="1">
          <div className="candidate-policy-box-head">
            <span>
              {`✦ ${
                variant === 'inline'
                  ? COPY.POLICY_AGENT_TURN1
                  : isHighRisk
                    ? COPY.POLICY_AGENT_ESCALATED
                    : COPY.POLICY_AGENT_INDEPENDENT
              }`}
            </span>
            <span className="candidate-actions">
              {isHighRisk && hasVerifiedWiki ? (
                <span className="candidate-reused-badge">{COPY.WIKI_TRAP_MATCHED}</span>
              ) : null}
              {candidate.policySessionId ? (
                <SessionLinkAction
                  sessionId={candidate.policySessionId}
                  label={`${COPY.TRANSCRIPT} ›`}
                  onOpenSession={onOpenSession}
                />
              ) : null}
            </span>
          </div>
          <p className="candidate-policy-box-body">{candidate.plan.rationale}</p>
          {candidate.plan.staticDiffFindings.length > 0 ? (
            <ul className="candidate-policy-findings">
              {candidate.plan.staticDiffFindings.map((finding, idx) => (
                <li key={idx}>{finding}</li>
              ))}
            </ul>
          ) : null}
          {amendedList}
        </div>
      ) : null}

      {candidate.gateVerdict || candidate.gateSummary ? (
        <div className="candidate-policy-box" data-policy-turn="2">
          <div className="candidate-policy-box-head">
            <span>{`✦ ${COPY.POLICY_AGENT_TURN2}`}</span>
            {candidate.policySessionId ? (
              <SessionLinkAction
                sessionId={candidate.policySessionId}
                label={`${COPY.TRANSCRIPT} ›`}
                onOpenSession={onOpenSession}
              />
            ) : null}
          </div>
          <p className="candidate-policy-box-body">
            {candidate.gateSummary ? `${candidate.gateSummary} ` : ''}
            {candidate.gateVerdict ? <strong>{t('projects.landingCardVerdict', { verdict: candidate.gateVerdict })}</strong> : null}
          </p>
        </div>
      ) : null}
    </>
  );

  // Q4: the reviewer's plan and sign-off fold into one row with a one-line summary.
  const reviewerSummary = [
    firstSentence(candidate.plan?.rationale),
    candidate.gateVerdict ? t('projects.landingCardVerdictClause', { verdict: candidate.gateVerdict }) : null,
  ].filter(Boolean).join(' · ');
  // The details popup's review: its newest words in two lines, everything it wrote behind one press.
  const findings = candidate.plan?.staticDiffFindings ?? [];
  const rationale = candidate.plan?.rationale?.trim() ?? '';
  const signOff = candidate.gateSummary?.trim() ?? '';
  const reviewOpen = toggled.has('review');
  const reviewFolds = findings.length > 0 || amendedSteps.length > 0 || Boolean(signOff && rationale) || (signOff || rationale).length > 160;
  const reviewFacts = [
    isHighRisk ? t('projects.landingDetailsEscalatedDepth') : null,
    isHighRisk && hasVerifiedWiki ? COPY.WIKI_TRAP_MATCHED : null,
    candidate.gateVerdict ? t('projects.landingCardVerdictLabel', { verdict: candidate.gateVerdict }) : null,
  ].filter(Boolean).join(' · ');
  const detailsReview = (
    <div className="candidate-review" data-details-review="true">
      <div className="candidate-section-head">
        <strong>{t('projects.landingDetailsReviewer')}</strong>
        <span>{reviewFacts}</span>
        {planningWatch ?? (candidate.policySessionId ? (
          <SessionLinkAction sessionId={candidate.policySessionId} label={`${COPY.TRANSCRIPT} ›`} onOpenSession={onOpenSession} />
        ) : null)}
      </div>
      {signOff ? <p className={reviewOpen ? undefined : 'is-clamped'} data-policy-turn="2">{signOff}</p> : null}
      {rationale && (reviewOpen || !signOff) ? <p className={reviewOpen ? undefined : 'is-clamped'} data-policy-turn="1">{rationale}</p> : null}
      {reviewFolds ? (
        <button type="button" className="candidate-link-btn" aria-expanded={reviewOpen} onClick={() => toggle('review')}>
          {reviewOpen
            ? t('common.showLess')
            : findings.length > 0
              ? t('projects.landingDetailsShowReviewFindings', { count: findings.length })
              : t('projects.landingDetailsShowReview')}
        </button>
      ) : null}
      {reviewOpen && findings.length > 0 ? (
        <ul className="candidate-review-findings">
          {findings.map((finding, idx) => {
            const lead = /^[^:.]{2,40}:(?=\s)/.exec(finding)?.[0] ?? '';
            return <li key={idx}>{lead ? <strong>{lead}</strong> : null}{finding.slice(lead.length)}</li>;
          })}
        </ul>
      ) : null}
      {reviewOpen ? amendedList : null}
    </div>
  );
  const hasReviewer = Boolean(candidate.plan || candidate.gateVerdict || candidate.gateSummary);
  const policyBoxes = details ? (hasReviewer || planningWatch ? detailsReview : null) : fullPolicyBoxes;
  const reviewerFold = details ? policyBoxes : hasReviewer ? (
    <>
      <div className="candidate-reviewer-fold" data-reviewer-fold="true">
        <span className="candidate-reviewer-fold-title">{`✦ ${REVIEW.REVIEWER_PLAN_AND_SIGN_OFF}`}</span>
        <span className="candidate-reviewer-fold-summary">{reviewerSummary}</span>
        <button type="button" className="candidate-link-btn" onClick={() => setReviewerFoldOpen((v) => !v)}>
          {reviewerFoldOpen ? `${REVIEW.HIDE} ⌃` : `${REVIEW.SHOW} ⌄`}
        </button>
      </div>
      {reviewerFoldOpen ? policyBoxes : null}
    </>
  ) : null;

  const stageStrip = (pills: ReturnType<typeof candidateStagePills>) => (
    <div className="candidate-stage-strip" data-stage-strip="true">
      {pills.map((stage, index) => (
        <Fragment key={stage.key}>
          <span className={`candidate-stage-pill is-${stage.state}`} data-stage={stage.key}>
            {stage.state === 'done'
              ? '✓ '
              : stage.state === 'failed'
                ? '✗ '
                : stage.state === 'awaiting' || stage.state === 'decision' || stage.state === 'decision-urgent'
                  ? '◆ '
                  : stage.state === 'pending'
                    ? '○ '
                    : ''}
            {stage.label}
          </span>
          {index < pills.length - 1 ? <span className="candidate-stage-arrow" aria-hidden="true">→</span> : null}
        </Fragment>
      ))}
    </div>
  );

  const errorAlert = actionError ? <Alert type="error" title={t('projects.landingCardActionFailed')} description={actionError} /> : null;

  // Cancelling throws away the checks' run, so it asks first; a refused cancel says why in the dialog. The question
  // goes away with the landing's end.
  const cancelDialog = (
    <ConfirmDialog
      open={cancelOpen && isRunning}
      onClose={() => setCancelOpen(false)}
      title={t('projects.landingCancelConfirmTitle')}
      description={t('projects.landingCancelConfirmLead', { branch })}
      confirmText={COPY.CANCEL_LANDING}
      cancelText={t('projects.taskRunKeepRunning')}
      danger
      onConfirm={() => cancel.mutateAsync()}
    />
  );

  const declineDialog = (
    <DeclineLandingDialog
      open={declineOpen}
      branch={branch}
      busy={decline.isPending}
      onClose={() => setDeclineOpen(false)}
      onDecline={(body) => decline.mutate(body)}
    />
  );

  // Only the buttons the server's ownerActions allows (design §2.4): a drawn button is never refused.
  const theirs = useAnswersToAnother();
  const ownerBusy = approve.isPending || decline.isPending || clearInjection.isPending || theirs;
  const ownerButtons = ownerActions ? (
    <CardAnswer>
      <span className="candidate-actions">
        {ownerActions.decline ? (
          <Button size="small" disabled={ownerBusy} onClick={() => setDeclineOpen(true)}>
            {REVIEW.DECLINE_ELLIPSIS}
          </Button>
        ) : null}
        {ownerActions.clearInjection ? (
          <Button
            variant="primary"
            size="small"
            data-clear-injection="true"
            disabled={ownerBusy}
            loading={clearInjection.isPending}
            onClick={() => clearInjection.mutate()}
          >
            {REVIEW.LET_AGENTS_CONTINUE}
          </Button>
        ) : null}
        {candidate.approvalQueued ? (
          <span className="candidate-tree-seal" data-approval-queued="true">{`✓ ${REVIEW.APPROVED_WAITS_FOR_LINE}`}</span>
        ) : null}
        {ownerActions.merge ? (
          <Button
            variant="primary"
            size="small"
            disabled={!candidate.candidateTreeSha || ownerBusy}
            loading={approve.isPending}
            onClick={() => approve.mutate()}
          >
            {COPY.MERGE_INTO(branch)}
          </Button>
        ) : null}
      </span>
    </CardAnswer>
  ) : null;

  const candidateTree = treeSha7 ? t('projects.landingCardCandidateTree', { sha: treeSha7 }) : null;
  const base = baseSha7 ? t('projects.landingCardBase', { sha: baseSha7 }) : null;
  const agentsFixingMeta = candidateTree ? `${candidateTree} · ${COPY.NOTHING_PUSHED(branch)}` : COPY.NOTHING_PUSHED(branch);
  const metaLine = [
    candidateTree,
    base,
    t('projects.mergeTaskCount', { count: taskCount }),
  ].filter(Boolean).join(' · ');
  // The compact card's title already counts the tasks (board docs/mocks/landing-card-compact-popup).
  const compactMetaLine = [
    candidateTree,
    base,
  ].filter(Boolean).join(' · ');

  const decisionStep = steps.find(stepNeedsDecision);
  // A step the coordinator handles gives "Why it stopped" its first sentence only; the rest is in its note.
  const why = candidate.gateSummary?.trim()
    || (decisionStep && leftToCoordinator(decisionStep) ? firstSentence(decisionStep.summary) : decisionStep?.summary?.trim())
    || null;
  const urgent = mode === 'untrusted';
  const coordinatorSessionId = project.data?.coordinatorSessionId ?? null;
  const reviewTitle = mode === 'coordinator'
    ? REVIEW.COORDINATOR_SORTING
    : mode === 'question'
      ? REVIEW.ONE_QUESTION_BEFORE_LANDING(branch)
      : mode === 'untrusted'
        ? REVIEW.UNTRUSTED_TITLE
        : COPY.READY_TO_MERGE(branch, taskCount);
  // E2: an injection whose checks did not all finish says so, and its foot counts them instead of a seal.
  const unfinishedInjection = mode === 'untrusted' && candidate.verification === 'INCOMPLETE' && unrunCount > 0;
  const briefBlock = ownerBrief && (mode === 'decision' || mode === 'untrusted') ? (
    <div className="candidate-owner-brief" data-owner-brief="true">
      <div className="candidate-owner-brief-head">{REVIEW.WHAT_CHANGES_FOR_YOU}</div>
      <div>{ownerBrief}</div>
    </div>
  ) : null;
  const helpError = candidate.state === 'CONFLICT' ? 'landing.conflict'
    : candidate.state !== 'FAILED' ? undefined
    : hasShellFailure || hasAgentFailure ? 'landing.checks-failed' : 'landing.error';
  const stateClass = isLanded || approvalQueued ? 'is-landed' : isAwaiting ? 'is-awaiting' : isFailed ? 'is-failed' : '';
  const headingTitle = isLanded
    ? COPY.LANDED_INTO(branch, taskCount)
    : isAwaiting
      ? (variant === 'inline' ? COPY.READY_TO_MERGE(branch, taskCount) : COPY.READY_FOR_APPROVAL(branch))
      : isFailed
        ? (candidate.state === 'CONFLICT'
          ? COPY.LANDING_BLOCKED_CONFLICT
          : candidate.failureCode === 'STEP_SANDBOX_FAILED'
            ? COPY.LANDING_BLOCKED_SANDBOX
            : hasAgentFailure
            ? COPY.LANDING_BLOCKED_AGENT
            : hasShellFailure
              ? COPY.LANDING_BLOCKED_SHELL
              : COPY.LANDING_BLOCKED)
        : COPY.LANDING_INTO(branch, taskCount, true);

  const stateWord = candidate.state in STATE_WORDS ? t(STATE_WORDS[candidate.state as keyof typeof STATE_WORDS]) : candidate.state;
  const pillText = isLanded
    ? COPY.GATE_PASSED
    : isQueuedToLand
      ? queuePillText
      : approvalQueued
        ? REVIEW.APPROVED
        : isAwaiting
          ? (variant === 'window' && isHighRisk ? COPY.HIGH_RISK_DIFF : COPY.AWAITING_APPROVAL)
          : isFailed
            ? (candidate.failureCode ?? stateWord)
            : waitingLabel ?? `${stateWord}${duration ? ` · ${duration}` : ''}`;

  const pillClass = isLanded || approvalQueued || isOwnerQueued
    ? 'is-landed'
    : isQueuedToLand
      ? 'is-queued'
      : isAwaiting
        ? (variant === 'window' && isHighRisk ? 'is-high-risk' : 'is-awaiting')
        : isFailed
          ? 'is-failed'
          : 'is-running';

  // ── A landing a newer one took over (superseded or re-gated): one line and a link, no buttons ──
  if (movedOn) {
    return (
      <section
        className={`candidate-receipt-card is-moved-on${compact ? ' is-compact-card' : ''}`}
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-moved-on="true"
        data-collapsed="true"
      >
        <div className="candidate-receipt-head">
          <div className="candidate-receipt-title">
            <span className="candidate-handling-glyph" aria-hidden="true">↷</span>
            <span>{REVIEW.MOVED_ON}</span>
          </div>
        </div>
        <div className="candidate-receipt-foot">
          <span className="candidate-foot-quiet">
            {`${REVIEW.MOVED_ON_LINE} ${treeSha7 ? REVIEW.TREE_NOTHING_PUSHED(treeSha7, branch) : COPY.NOTHING_PUSHED(branch)}`}
          </span>
          {replacementId ? (
            <span className="candidate-actions">
              <NewLandingLink
                candidateId={replacementId}
                sessionId={newLandingSessionId}
                label={REVIEW.NEWER_LANDING}
                onOpenSession={onOpenSession}
              />
            </span>
          ) : null}
        </div>
      </section>
    );
  }

  const pictures = evidenceItems.length === 0 ? null
    : <EvidenceThumbnailStrip title={details ? t('projects.landingDetailsPictures') : undefined} items={evidenceItems} />;

  if (compact) {
    // The conversation keeps one small card in every state; its details open beside it (board
    // docs/mocks/landing-details-side-panel). The card keeps where the landing is, one line, and the one action.
    const runningSteps = steps.filter((st) => st.status === 'RUNNING');
    const failedStep = steps.find((st) => st.status === 'FAILED' || st.status === 'INCONCLUSIVE');
    const question = mode === 'question' ? boundQuestion?.question?.question ?? null : null;
    const pills = isDeclined || isLanded ? null : mode !== null ? ownerReviewStagePills(candidate, mode, t) : candidateStagePills(candidate, t);
    const declinedAt = isDeclined && candidate.settledAt ? decisionReceiptTime(candidate.settledAt, new Date(now), dateLocales(resolved)) : null;
    const title = isDeclined
      ? (declinedAt ? `${declinedWords} · ${declinedAt}` : declinedWords)
      : agentsFixing ? REVIEW.AGENTS_FIXING_TITLE
      : mode !== null ? reviewTitle : isLanded ? COPY.LANDED_INTO(branch, taskCount, landedSha7) : headingTitle;
    const glyph = isDeclined ? (
      <span className="candidate-declined-mark" aria-hidden="true">✕</span>
    ) : approvalQueued ? (
      <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
    ) : mode === 'coordinator' || agentsFixing ? (
      <span className="candidate-handling-glyph" aria-hidden="true">◐</span>
    ) : mode !== null ? (
      <span className={`candidate-title-diamond${urgent ? ' is-urgent' : ''}`} aria-hidden="true">◆</span>
    ) : isLanded ? (
      <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
    ) : isFailed ? (
      <CloseCircleFilled className="candidate-step-glyph is-failed" aria-hidden="true" />
    ) : isRunning && !waitingLabel ? (
      <LoadingOutlined className="candidate-step-glyph is-running" spin aria-hidden="true" />
    ) : (
      <span aria-hidden="true">◆</span>
    );
    const pill = isDeclined
      ? { text: REVIEW.DECLINED, cls: 'is-declined' }
      : isQueuedToLand ? { text: queuePillText, cls: isOwnerQueued ? 'is-landed' : 'is-queued' }
      : approvalQueued ? { text: REVIEW.APPROVED, cls: 'is-landed' }
      : agentsFixing ? { text: REVIEW.AGENTS_FIXING, cls: 'is-agents-fixing' }
      : mode !== null
        ? { text: mode === 'coordinator' ? REVIEW.COORDINATOR_HANDLING : REVIEW.NEEDS_YOU, cls: urgent ? 'is-review-urgent' : 'is-review' }
        : isLanded
          ? { text: duration ? t('projects.landingCardAutomatically', { duration }) : COPY.GATE_PASSED, cls: 'is-landed' }
          : { text: pillText, cls: pillClass };
    const cardClass = isDeclined ? 'is-declined' : approvalQueued ? 'is-landed' : agentsFixing ? 'is-agents-fixing' : mode !== null ? (urgent ? 'is-review-urgent' : 'is-review') : stateClass;

    let line: JSX.Element | string | null;
    if (isDeclined) {
      line = treeSha7 ? REVIEW.TREE_NOTHING_PUSHED(treeSha7, branch) : COPY.NOTHING_PUSHED(branch);
    } else if (agentsFixing) {
      line = REVIEW.NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU;
    } else if (mode === 'untrusted') {
      line = <span className="is-error">{REVIEW.UNTRUSTED_LEAD}</span>;
    } else if (question) {
      line = <><strong>{REVIEW.COORDINATOR_ASKS}</strong>{` ${question}`}</>;
    } else if (mode === 'coordinator') {
      line = why ? <><strong>{REVIEW.WHY_IT_STOPPED}</strong>{` ${why}`}</> : null;
    } else if (mode === 'decision') {
      line = ownerBrief
        ? <><strong>{t('projects.landingReviewWhatChangesLead')}</strong>{` ${ownerBrief}`}</>
        : <span className="candidate-tree-seal">{treeSeal}</span>;
    } else if (isLanded) {
      line = settledSummary || (treeSha7 ? `✓ ${COPY.VERIFIED_EQUALS_LANDED(treeSha7, treeSha7)}` : null);
    } else if (isQueuedToLand) {
      line = queueSubtitle;
    } else if (isAwaiting) {
      line = <span className="candidate-tree-seal">{treeSeal ?? COPY.AWAITING_APPROVAL}</span>;
    } else if (isFailed) {
      const sub = failedStep ? stepSummaryLine(failedStep, t) : null;
      line = failedStep
        ? <span className="is-error">{`✕ ${failedStep.name}${sub ? ` — ${sub.text}` : ''}`}</span>
        : (candidateTree ? `${candidateTree} · ${COPY.NOTHING_PUSHED(branch)}` : COPY.NOTHING_PUSHED(branch));
    } else if (waitingLabel) {
      line = waitingLabel;
    } else if (hasActiveJob && candidate.quiet) {
      line = (
        <span className="candidate-quiet-badge" data-quiet="true">
          {COMPACT.QUIET_NO_OUTPUT(quietMinutes(candidate.quietSeconds))}
        </span>
      );
    } else if (runningSteps.length > 0) {
      const first = runningSteps[0]!;
      const dur = stepDurationLabel(first, now, t);
      line = (
        <span className="candidate-compact-now" data-running-step={first.id}>
          {`${first.name}${dur ? ` · ${dur}` : ''}`}
          {runningSteps.length > 1 ? <span className="candidate-foot-quiet">{` ${COPY.MORE_RUNNING(runningSteps.length - 1)}`}</span> : null}
        </span>
      );
    } else {
      line = `${candidateTree ? `${candidateTree} · ` : ''}${COPY.LIVENESS_HEALTHY}`;
    }

    const action = isDeclined || isLanded || isFailed
      ? null
      : mode === 'coordinator'
        ? (coordinatorSessionId ? (
          <SessionLinkAction sessionId={coordinatorSessionId} label={`${REVIEW.OPEN_CONVERSATION} ›`} onOpenSession={onOpenSession} />
        ) : null)
        : mode === 'question'
          ? null
          : mode !== null || isAwaiting
            ? ownerButtons
            : (
              <button type="button" className="candidate-link-btn" disabled={cancel.isPending} onClick={() => setCancelOpen(true)}>
                {COPY.CANCEL}
              </button>
            );

    // A click anywhere on the card opens the details, except on its own buttons, links and screenshot rows, and
    // except clicks that bubble up (through React) from the phone's page, the decline dialog or the image viewer.
    const openFromCard = (e: MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement;
      if (!e.currentTarget.contains(target)) return;
      if (target.closest('button, a, input, label, textarea, select, .candidate-shots')) return;
      landingDetails.open();
    };

    return (
      <section
        className={`candidate-receipt-card is-compact-card ${cardClass}`.trim()}
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-help-error={helpError}
        data-review-mode={mode ?? undefined}
        data-owner-item-id={!approvalQueued && (mode !== null ? mode !== 'coordinator' : isAwaiting) ? candidate.id : undefined}
        data-collapsed="true"
        onClick={openFromCard}
      >
        <div className="candidate-receipt-head">
          <div>
            <div className="candidate-receipt-title">
              {glyph}
              <span>{title}</span>
              <HelpForError object={{ objectKind: 'candidate', objectId: candidate.id }} error={helpError} />
            </div>
            {isDeclined || isLanded || !(agentsFixing || compactMetaLine) ? null : <div className="candidate-receipt-meta">{agentsFixing ? agentsFixingMeta : compactMetaLine}</div>}
          </div>
          <span className={`candidate-status-pill ${pill.cls}`} data-queue-position={isQueuedToLand ? (candidate.queuePosition ?? undefined) : undefined}>{pill.text}</span>
        </div>
        {pills ? stageStrip(pills) : null}
        {errorAlert}
        {hold}
        <div className="candidate-receipt-foot">
          <span className="candidate-compact-line">
            {fastCarriedLabel ? (
              <span className="candidate-fast-carried-badge" data-fast-carried="true">
                {fastCarriedLabel}
              </span>
            ) : candidate.catchUpAttempt > 0 || candidate.catchUpFromId ? (
              <span className="candidate-reused-badge" data-smart-catchup="true">
                {`⚡ ${t('projects.landingCardCatchUpAttempt', { attempt: String(Math.max(1, candidate.catchUpAttempt)) })}`}
              </span>
            ) : null}
            {approvalCarriedLabel ? (
              <span className="candidate-approval-carried-chip" data-approval-carried="true">
                {approvalCarriedLabel}
              </span>
            ) : null}
            {line}
          </span>
          <span className="candidate-actions">
            {action}
            {mode === 'question' ? (
              <Button variant="primary" size="small" onClick={landingDetails.open}>{`${COMPACT.ANSWER} ›`}</Button>
            ) : (
              <button type="button" className="candidate-link-btn" data-landing-details="true" onClick={landingDetails.open}>
                {`${COPY.DETAILS} ›`}
              </button>
            )}
          </span>
        </div>
        {showPictures ? pictures : null}
        {cancelDialog}
        {declineDialog}
        {landingDetails.page}
      </section>
    );
  }

  // ── G · Declined: one line that says who, when, why and what happens next ────────────────────
  if (isDeclined) {
    const at = candidate.settledAt ? decisionReceiptTime(candidate.settledAt, new Date(now), dateLocales(resolved)) : null;
    return (
      <section
        className="candidate-receipt-card is-declined"
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-collapsed={declinedChecksOpen ? 'false' : 'true'}
      >
        <div className="candidate-receipt-head">
          <div className="candidate-receipt-title">
            <span className="candidate-declined-mark" aria-hidden="true">✕</span>
            <span>{at ? `${declinedWords} · ${at}` : declinedWords}</span>
          </div>
          <span className="candidate-status-pill is-declined">{REVIEW.DECLINED}</span>
        </div>
        {candidate.declineReason ? (
          <div className="candidate-declined-reason">{`“${declineReasonWords(candidate, t)}”`}</div>
        ) : null}
        <DeclinedCoordinatorLine
          candidate={candidate}
          newLandingSessionId={newLandingSessionId}
          onOpenSession={onOpenSession}
        />
        {declinedChecksOpen ? (
          <>
            {stepsList}
            {reviewerFold}
          </>
        ) : null}
        {tasksList}
        {hold}
        <div className="candidate-receipt-foot">
          <span className="candidate-declined-tree">
            {treeSha7 ? REVIEW.TREE_NOTHING_PUSHED(treeSha7, branch) : COPY.NOTHING_PUSHED(branch)}
          </span>
          <button type="button" className="candidate-link-btn" onClick={() => setDeclinedChecksOpen((v) => !v)}>
            {declinedChecksOpen ? `${REVIEW.HIDE_CHECKS} ⌃` : `${REVIEW.SHOW_CHECKS} ⌄`}
          </button>
        </div>
      </section>
    );
  }

  // ── C / D / E / owner review of a NEEDS_OWNER verdict ─────────────────────────────────────────
  if (mode !== null) {
    const projectName = project.data?.title?.trim() || null;
    return (
      <section
        className={`candidate-receipt-card ${approvalQueued ? 'is-landed' : urgent ? 'is-review-urgent' : 'is-review'}`}
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-review-mode={mode}
        data-owner-item-id={mode === 'coordinator' || approvalQueued ? undefined : candidate.id}
        data-collapsed="false"
      >
        <div className="candidate-receipt-head">
          <div>
            <div className="candidate-receipt-title">
              {approvalQueued ? (
                <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
              ) : mode === 'coordinator' ? (
                <span className="candidate-handling-glyph" aria-hidden="true">◐</span>
              ) : (
                <span className={`candidate-title-diamond${urgent ? ' is-urgent' : ''}`} aria-hidden="true">◆</span>
              )}
              <span>{reviewTitle}</span>
            </div>
            <div className="candidate-receipt-meta">{metaLine}</div>
          </div>
          <span className={`candidate-status-pill ${approvalQueued ? 'is-landed' : urgent ? 'is-review-urgent' : 'is-review'}`}>
            {approvalQueued ? REVIEW.APPROVED : mode === 'coordinator' ? REVIEW.COORDINATOR_HANDLING : REVIEW.NEEDS_YOU}
          </span>
          {details ? stageStrip(ownerReviewStagePills(candidate, mode, t)) : null}
        </div>

        {details ? null : stageStrip(ownerReviewStagePills(candidate, mode, t))}

        {mode === 'untrusted' ? (
          <div className="candidate-problem is-urgent" data-untrusted-banner="true">
            <strong>{REVIEW.UNTRUSTED_LEAD}</strong>
            {candidate.gateSummary ? ` ${candidate.gateSummary}` : ''}
            {` ${REVIEW.UNTRUSTED_TAIL}`}
            {unfinishedInjection ? ` ${t('projects.landingReviewUnfinished', { count: unrunCount })}` : ''}
          </div>
        ) : mode === 'coordinator' && why ? (
          <div className="candidate-problem" data-why-it-stopped="true">
            <strong>{REVIEW.WHY_IT_STOPPED}</strong>
            {` ${why}`}
          </div>
        ) : null}

        {mode === 'coordinator' ? (
          <div className="candidate-coordinator-row" data-coordinator-row="true">
            <CoordinatorMark />
            <div className="candidate-coordinator-text">
              <div>
                <strong>{REVIEW.COORDINATOR}</strong>
                {projectName ? ` · ${projectName}` : ''}
              </div>
              <div className="candidate-coordinator-sub">{REVIEW.COORDINATOR_WORKING}</div>
            </div>
            {coordinatorSessionId ? (
              <SessionLinkAction
                sessionId={coordinatorSessionId}
                label={`${REVIEW.OPEN_CONVERSATION} ›`}
                onOpenSession={onOpenSession}
              />
            ) : null}
          </div>
        ) : null}

        {mode === 'question' && boundQuestion ? (
          <BoundQuestionBlock projectId={projectId} row={boundQuestion} onAnswered={invalidate} />
        ) : null}

        {briefBlock}

        {stepsList}
        {details ? pictures : null}
        {tasksList}
        {reviewerFold}
        {details ? null : pictures}
        {errorAlert}
        {hold}

        <div className="candidate-receipt-foot">
          {mode === 'coordinator' ? (
            decideMyself ? (
              <>
                <span className="candidate-tree-seal">{treeSeal}</span>
                {ownerButtons}
              </>
            ) : (
              <>
                <span className="candidate-foot-quiet">{REVIEW.NOTHING_TO_DO_YET}</span>
                <button
                  type="button"
                  className="candidate-link-btn is-quiet"
                  data-decide-myself="true"
                  onClick={() => setDecideMyself(true)}
                >
                  {`${REVIEW.DECIDE_MYSELF} ›`}
                </button>
              </>
            )
          ) : (
            <>
              {unfinishedInjection ? (
                <span className="candidate-foot-quiet">{REVIEW.CHECKS_DIDNT_RUN(unrunCount)}</span>
              ) : (
                <span className="candidate-tree-seal">{treeSeal}</span>
              )}
              {mode === 'question' ? null : ownerButtons}
            </>
          )}
        </div>
        {declineDialog}
      </section>
    );
  }

  // ── F · Agents are fixing a check (FAILED · VERIFICATION_INCOMPLETE): not an owner card, no buttons ──
  if (agentsFixing) {
    const projectName = project.data?.title?.trim() || null;
    const fixing = steps.find((st) => st.status === 'FAILED' || st.status === 'INCONCLUSIVE') ?? null;
    return (
      <section
        className="candidate-receipt-card is-agents-fixing"
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-agents-fixing="true"
        data-collapsed="false"
      >
        <div className="candidate-receipt-head">
          <div>
            <div className="candidate-receipt-title">
              <span className="candidate-handling-glyph" aria-hidden="true">◐</span>
              <span>{REVIEW.AGENTS_FIXING_TITLE}</span>
            </div>
            <div className="candidate-receipt-meta">{agentsFixingMeta}</div>
          </div>
          <span className="candidate-status-pill is-agents-fixing">{REVIEW.AGENTS_FIXING}</span>
        </div>
        <div className="candidate-coordinator-row" data-agents-fixing-row="true">
          <CoordinatorMark />
          <div className="candidate-coordinator-text">
            <div>
              <strong>{coordinatorSessionId ? REVIEW.COORDINATOR : REVIEW.AGENTS}</strong>
              {projectName ? ` · ${projectName}` : ''}
            </div>
            <div className="candidate-coordinator-sub">{REVIEW.AGENTS_FIXING_LINE(fixing?.name ?? null, unrunCount)}</div>
          </div>
          {coordinatorSessionId ? (
            <SessionLinkAction
              sessionId={coordinatorSessionId}
              label={`${REVIEW.OPEN_CONVERSATION} ›`}
              onOpenSession={onOpenSession}
            />
          ) : null}
        </div>
        {stepsList}
        {tasksList}
        {reviewerFold}
        {hold}
        <div className="candidate-receipt-foot">
          <span className="candidate-foot-quiet">{REVIEW.NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU}</span>
        </div>
      </section>
    );
  }

  // ── Full card (live in-flight, AWAITING_OWNER, failed, window receipt, or expanded inline) ───
  return (
    <section
      className={`candidate-receipt-card ${stateClass}`.trim()}
      data-candidate-id={candidate.id}
      data-help-error={helpError}
      data-candidate-state={candidate.state}
      data-owner-item-id={isAwaiting && !approvalQueued ? candidate.id : undefined}
      data-collapsed="false"
    >
      <div className="candidate-receipt-head">
        <div>
          <div className="candidate-receipt-title">
            {isLanded || approvalQueued ? (
              <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
            ) : isFailed ? (
              <CloseCircleFilled className="candidate-step-glyph is-failed" aria-hidden="true" />
            ) : isRunning && !waitingLabel ? (
              <LoadingOutlined className="candidate-step-glyph is-running" spin aria-hidden="true" />
            ) : (
              <span aria-hidden="true">◆</span>
            )}
            <span>{headingTitle}</span>
            <HelpForError object={{ objectKind: 'candidate', objectId: candidate.id }} error={helpError} />
          </div>
          <div className="candidate-receipt-meta">
            {[
              isLanded && landedSha7 ? t('projects.landingCardCommit', { sha: landedSha7 }) : candidateTree,
              !isLanded ? base : null,
              isFailed ? COPY.NOTHING_PUSHED(branch) : null,
              isLanded && duration ? t('projects.landingCardTotal', { duration }) : null,
              isAwaiting ? t('projects.mergeTaskCount', { count: taskCount }) : null,
            ].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span className={`candidate-status-pill ${pillClass}`} data-queue-position={isQueuedToLand ? (candidate.queuePosition ?? undefined) : undefined}>{pillText}</span>
        {details ? stageStrip(candidateStagePills(candidate, t)) : null}
      </div>

      {details ? null : stageStrip(candidateStagePills(candidate, t))}

      {fastCarriedLabel ? (
        <div className="candidate-fast-carried-banner" data-fast-carried="true">
          <strong>{fastCarriedLabel}</strong>
          {` — ${COPY.FAST_CARRIED_RATIONALE}`}
        </div>
      ) : candidate.catchUpAttempt > 0 || candidate.catchUpFromId ? (
        <div className="candidate-catchup-banner" data-smart-catchup="true">
          <strong>{`⚡ ${t('projects.landingCardCatchUpLead')} `}</strong>
          {[
            t('projects.landingCardCatchUpMoved', { branch, attempt: String(Math.max(1, candidate.catchUpAttempt)) }),
            t(treeSha7
              ? reusedSteps.length > 0 ? 'projects.landingCardCatchUpTreeReused' : 'projects.landingCardCatchUpTree'
              : reusedSteps.length > 0 ? 'projects.landingCardCatchUpReused' : 'projects.landingCardCatchUpRebased', {
              base: baseSha7 ?? t('projects.landingCardCatchUpNewTip'), tree: treeSha7 ?? '', count: reusedSteps.length,
            }),
          ].join(' ')}
        </div>
      ) : null}

      {isQueuedToLand ? (
        <div className="candidate-queue-banner" data-queued-to-land="true" data-queue-position={candidate.queuePosition ?? undefined}>
          {queueSubtitle}
        </div>
      ) : null}

      {approvalCarriedLabel ? (
        <div className="candidate-approval-carried-chip" data-approval-carried="true">
          {approvalCarriedLabel}
        </div>
      ) : null}

      {details ? <>{stepsList}{pictures}</> : policyBoxes}
      {tasksList}

      {details ? policyBoxes : stepsList}

      {candidate.plan && candidate.plan.explicitlySkipped.length > 0 ? (
        <div className="candidate-skipped-box" data-explicitly-skipped="true">
          <div className="candidate-skipped-head">{COPY.INTENTIONALLY_SKIPPED}</div>
          <ul className="candidate-skipped-list">
            {candidate.plan.explicitlySkipped.map((item, idx) => (
              <li key={idx}>
                <strong>{item.checkName}</strong>
                {` — ${item.reason}`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {details ? null : pictures}

      {errorAlert}
      {hold}

      <div className="candidate-receipt-foot">
        {isLanded ? (
          <>
            <span className="candidate-tree-seal">
              {treeSha7 ? `✓ ${COPY.VERIFIED_EQUALS_LANDED(treeSha7, treeSha7)}` : COPY.GATE_PASSED}
            </span>
            <span className="candidate-actions">
              {variant === 'inline' ? (
                <button type="button" className="candidate-link-btn" onClick={() => setExpanded(false)}>
                  {`${COPY.COLLAPSE} ⌃`}
                </button>
              ) : null}
            </span>
          </>
        ) : isAwaiting ? (
          <>
            <span className="candidate-tree-seal">
              {!treeSha7
                ? COPY.AWAITING_APPROVAL
                : !verificationComplete
                  ? null
                  : candidate.verification === undefined
                    ? (variant === 'window' && steps.length > 0
                      ? `✓ ${COPY.ALL_CHECKS_VERIFIED(steps.length, treeSha7)}`
                      : `✓ ${COPY.VERIFIED_TREE(treeSha7)}`)
                    : treeSeal}
            </span>
            {ownerButtons}
          </>
        ) : isRunning ? (
          <>
            <span>
              {waitingLabel ? null : hasActiveJob && candidate.quiet ? (
                <span className="candidate-quiet-badge" data-quiet="true">
                  {`${COPY.QUIET_BADGE} · ${quietLivenessLabel(candidate.quietSeconds, t)}`}
                </span>
              ) : details && candidate.state !== 'LANDING' ? (
                t('projects.landingDetailsNothingPushed', { branch })
              ) : variant === 'window' ? (
                COPY.LIVENESS_HEALTHY_FULL
              ) : (
                `${candidateTree ? `${candidateTree} · ` : ''}${COPY.LIVENESS_HEALTHY}`
              )}
            </span>
            <button
              type="button"
              className="candidate-link-btn"
              disabled={cancel.isPending}
              onClick={() => setCancelOpen(true)}
            >
              {variant === 'window' ? COPY.CANCEL_LANDING : COPY.CANCEL}
            </button>
          </>
        ) : (
          <>
            <span>{candidateTree ? `${candidateTree} · ${COPY.NOTHING_PUSHED(branch)}` : COPY.NOTHING_PUSHED(branch)}</span>
          </>
        )}
      </div>
      {cancelDialog}
      {isAwaiting ? declineDialog : null}
    </section>
  );
}
