import { useEffect, useId, useRef, useState, type JSX, type Ref } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert } from './ui/Alert';
import { t as englishT, type createTranslator, type CriteriaChangesSinceConfirmed } from '@orbit/shared';
import { api } from '../api';
import {
  acceptanceConfirmationKey,
  acceptanceConfirmationQuery,
  confirmAcceptanceCriteria,
  type StandardSetConfirmationStanding,
} from '../lib/acceptanceConfirmation';
import {
  criteriaChangeConfirmLabel,
  criteriaChangeMeta,
  criteriaChangeShowAll,
  criteriaChangeSummary,
  criteriaChangeUnchanged,
  projectStarted,
} from '../lib/projectStart';
import {
  type ConfirmationCriterion,
  type ConfirmationProjectDocument,
  type SettlementPlanChat,
} from './AcceptanceConfirmationCard';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, useDecisionCardKeys } from './CardHotkey';
import { CriteriaChangeList, criteriaChangeRows } from './CriteriaChangeList';
import { ReviewCard } from './ReviewCard';
import { useLocale } from '../lib/locale';
import { useIsMobile } from '../lib/useMediaQuery';
import { shortSeal } from './CriteriaDecisionCard';
import { streamPoll } from '../lib/listBudget';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * "Confirm the new criteria?" — a started project whose criteria moved after the owner confirmed
 * them, asked about what moved and nothing else.
 *
 * WHY ONLY THE CHANGES
 * --------------------
 * Two kinds of edit land without asking anybody once a project runs: a criterion ADDED, and a
 * check made STRICTER (its verification method up the ladder, its words untouched). Each used to
 * bring the whole confirmation card back — every criterion again, a button that read like
 * starting the project over, and nothing saying which line had moved. So this card lists the
 * changes the server computed against what the confirmation stored (`changesSinceConfirmed`) and
 * numbers the rest; the whole set is one toggle away. A change landed some other way (an approved
 * proposal, while the confirmation was already behind) is listed too, as changed, rather than
 * counted among the unchanged.
 *
 * NOTHING STOPS
 * -------------
 * The project keeps running while this waits: the confirmation gates DONE and nothing else, and the
 * card says so. The press confirms the version standing now at the confirmation door
 * (`POST /projects/:id/acceptance/confirmation`), which for a started project only confirms. The
 * record of it is the conversation's receipt, which says "You confirmed", and what this press
 * confirmed — how many new, how many stricter — is left for that receipt under the seal it signed.
 *
 * The words are `lib/projectStart.ts`'s, where OrbitKit's copy-parity tests read them.
 */

/** Whether a conversation is asked this: a started, OPEN project with criteria and work, whose set
 *  moved since the confirmation on record — and the server said how. */
export function criteriaChangeHeld(
  standing: StandardSetConfirmationStanding | null,
  project: ConfirmationProjectDocument | null,
): boolean {
  if (standing === null || standing.state !== 'STALE' || !standing.changesSinceConfirmed) return false;
  if (project === null || project.status !== 'OPEN') return false;
  if ((project.acceptanceCriteriaItems ?? []).length === 0) return false;
  if ((project._count?.tasks ?? 0) === 0) return false;
  return projectStarted(project) === true;
}

/** How many of each change a press confirms: what its receipt says after the seal. */
export function criteriaChangeCounts(changes: CriteriaChangesSinceConfirmed, t: TranslateFn = englishT): string {
  return criteriaChangeSummary({
    added: changes.added.length,
    stricter: changes.stricter.length,
    revised: changes.revised.length,
    removed: changes.removed.length,
  }, t);
}

export function CriteriaChangeCard({
  ref,
  projectTitle,
  standing,
  changes,
  criteria,
  busy = false,
  error = null,
  keys = false,
  onConfirm,
  onChatAbout,
}: {
  /** The card's own element, which is where its keyboard claim says it is drawn (`CardHotkey.ts`). */
  ref?: Ref<HTMLDivElement>;
  projectTitle: string;
  standing: StandardSetConfirmationStanding;
  changes: CriteriaChangesSinceConfirmed;
  /** Every criterion that stands now, for "Show all"; null when the project could not be read. */
  criteria: ConfirmationCriterion[] | null;
  busy?: boolean;
  error?: Error | null;
  keys?: boolean;
  onConfirm: () => void;
  onChatAbout: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const listId = useId();
  const [all, setAll] = useState(false);
  const count = standing.currentVersion.material.length;
  const confirmedCount = standing.confirmation?.criteriaMaterial.length ?? 0;
  const items = [...(criteria ?? [])].sort((a, b) => a.ordinal - b.ordinal);
  const rows = criteriaChangeRows(changes, t);
  const unchanged = criteriaChangeUnchanged(
    [...changes.unchanged].sort((a, b) => a - b),
    changes.removed.length,
    t,
  );
  const answerable = !busy;
  return (
    <div ref={ref} className="approval-card settlement-card criteria-change-card">
      <div className="approval-head settlement-card-head">
        <span className="settlement-card-heading">{t('projects.criteriaChangeTitle')}</span>
        <Tooltip content={t('projects.confirmProvenanceTitle')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="criteria-provenance prov-brand">
            {t('projects.doneFromOrbit')}
          </span>
        </Tooltip>
      </div>
      <div className="approval-body is-questions settlement-card-body">
        <div className="settlement-card-meta">
          {criteriaChangeMeta(projectTitle, confirmedCount, count, shortSeal(standing.currentVersion.digest, t), t)}
        </div>
        <CriteriaChangeList rows={rows} />
        <div className="criteria-change-rest">
          {unchanged ? <span>{unchanged}</span> : null}
          {items.length > 0 ? (
            <>
              {unchanged ? <span aria-hidden="true">{' · '}</span> : null}
              <button
                type="button"
                className="settlement-card-read"
                aria-expanded={all}
                aria-controls={listId}
                onClick={() => setAll((open) => !open)}
              >
                {all ? t('common.showLess') : criteriaChangeShowAll(items.length, t)}
              </button>
            </>
          ) : null}
        </div>
        {all ? (
          <ol id={listId} className="settlement-card-criteria is-open">
            {items.map((item) => (
              <li key={item.id} value={item.ordinal}>
                <span className="settlement-card-criterion">{item.text}</span>
              </li>
            ))}
          </ol>
        ) : null}
        <p className="settlement-card-explains">{t('projects.criteriaChangeExplains')}</p>
        {error ? (
          <Alert
            className="settlement-card-error"
            type="error"
            title={t('projects.confirmNotRecorded')}
            description={error.message}
          />
        ) : null}
      </div>
      <CardActions className="approval-actions settlement-card-actions">
        <CardActionButton tone="primary" disabled={!answerable} onClick={onConfirm}>
          {criteriaChangeConfirmLabel(count, t)}
          {keys && answerable && <span className="approval-kbd">{ENTER_HINT}</span>}
        </CardActionButton>
        <CardActionButton tone="secondary" onClick={onChatAbout}>
          {t('sessions.ownerRequestChat')}
        </CardActionButton>
      </CardActions>
    </div>
  );
}

/**
 * The wired card for one conversation: drawn while `criteriaChangeHeld` holds, from the same two
 * reads the other settlement cards use, and pressed at the confirmation door with the version it
 * is drawn from. A refusal — the set moved again between the render and the press — re-reads, and
 * the card comes back listing what stands now.
 */
export function SessionCriteriaChangeCard({
  projectId,
  onOpen,
  onChatAbout,
}: {
  projectId: string | null | undefined;
  /** Told whether the card is on screen, each time that changes. A stable function. */
  onOpen?: (open: boolean) => void;
  onChatAbout?: (plan: SettlementPlanChat) => void;
}): JSX.Element | null {
  const { t } = useLocale();
  const [reviewOpen, setReviewOpen] = useState(false);
  const narrow = useIsMobile();
  const qc = useQueryClient();
  const project = projectId ?? '';
  const enabled = Boolean(projectId);
  const standingRead = useQuery({ ...acceptanceConfirmationQuery(project), enabled });
  const documentRead = useQuery({
    queryKey: ['project', project],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<ConfirmationProjectDocument>(`/projects/${encodeURIComponent(project)}`),
    enabled,
    refetchInterval: streamPoll(20_000),
  });
  const standing = standingRead.isError ? null : (standingRead.data ?? null);
  const document = documentRead.isError ? null : (documentRead.data ?? null);
  const held = criteriaChangeHeld(standing, document);

  const confirm = useMutation({
    mutationFn: (press: { digest: string }) =>
      confirmAcceptanceCriteria(project, press.digest),
    onSuccess: (next) => {
      // The answer is the read's own document, and its confirmation carries what this press
      // changed (`confirmation.changes`), so the receipt needs nothing kept by this window.
      qc.setQueryData(acceptanceConfirmationKey(project), next);
    },
    onError: () => qc.invalidateQueries({ queryKey: acceptanceConfirmationKey(project) }),
  });
  const answeredHere =
    confirm.isSuccess
    && (standing === null || standing.currentVersion.digest === confirm.variables?.digest);
  const onScreen = held && !answeredHere;
  useEffect(() => {
    onOpen?.(onScreen);
  }, [onOpen, onScreen]);
  useEffect(() => () => onOpen?.(false), [onOpen]);

  const criteria = document?.acceptanceCriteriaItems ?? null;
  const title = document?.title || project;
  const press = (): void => {
    if (!onScreen || !standing?.changesSinceConfirmed || confirm.isPending) return;
    confirm.mutate({ digest: standing.currentVersion.digest });
  };
  const talkAbout = (): void => {
    if (!standing) return;
    setReviewOpen(false);
    onChatAbout?.({
      projectId: project,
      criteriaDigest: standing.currentVersion.digest,
      projectTitle: title,
      criteria: [...(criteria ?? [])].sort((a, b) => a.ordinal - b.ordinal).map((item) => item.text),
      question: 'CRITERIA_CHANGE',
    });
  };
  const anchor = useRef<HTMLDivElement>(null);
  const keys = useDecisionCardKeys({
    confirmEnabled: (!narrow || reviewOpen) && onScreen && !confirm.isPending,
    onConfirm: press,
    anchor,
  });

  if (!onScreen || !standing?.changesSinceConfirmed) return null;
  return (
    <ReviewCard id="settlement-preview" title={t('projects.criteriaChangeTitle')} summary={title}
      meta={criteriaChangeCounts(standing.changesSinceConfirmed, t)}
      open={reviewOpen} onOpenChange={setReviewOpen}>
    <CriteriaChangeCard
      ref={anchor}
      projectTitle={title}
      standing={standing}
      changes={standing.changesSinceConfirmed}
      criteria={criteria}
      busy={confirm.isPending}
      error={confirm.isError ? confirm.error : null}
      keys={keys}
      onConfirm={press}
      onChatAbout={talkAbout}
    />
    </ReviewCard>
  );
}
