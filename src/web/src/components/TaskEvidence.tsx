import { useState, type JSX } from 'react';
import { RightOutlined } from '@ant-design/icons';
import { t as englishT, type createTranslator } from '@orbit/shared';
import type { EvidenceFileCitation } from '../lib/evidenceFiles';
import { useLocale } from '../lib/locale';
import { useIsMobile } from '../lib/useMediaQuery';
import { EvidenceFilesArea } from './EvidenceFiles';
import { Dialog } from './ui/Dialog';
import { Drawer } from './ui/Drawer';
import { DECIDED_BY_READER, type DecidedBy, useDecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// A task's completion evidence as the task page shows it (docs/mocks/task-evidence-card): the decision, what the work
// came to and what is not proven, with everything it cites one press away in Details.

/** One version of a task's completion evidence, as `GET /tasks/:id/evidence` lists it. */
export interface TaskEvidenceRevision {
  revision: string;
  submittedAt: string;
  evidence?: {
    claim?: string;
    gaps?: string[];
    checks?: Array<{ kind: string; ref: string; command?: string; succeeded?: boolean }>;
  } | null;
  decision?: {
    decision: 'CONFIRM' | 'SEND_BACK' | string;
    note?: string | null;
    decidedAt: string;
    decidedByType: 'USER' | 'AGENT' | string;
    decidedById?: string | null;
  } | null;
  /** What each of `checks` cites, index for index; `label` is that row in words. */
  citations?: Array<EvidenceFileCitation & { label?: string | null }> | null;
}

/** The evidence card's first word: its decision, or that none has been made yet. */
export function evidenceOutcome(row: TaskEvidenceRevision, t: TranslateFn = englishT): { label: string; tone: 'green' | 'amber' | 'muted' } {
  if (row.decision?.decision === 'CONFIRM') return { label: t('projects.taskEvidenceAccepted'), tone: 'green' };
  if (row.decision?.decision === 'SEND_BACK') return { label: t('projects.taskEvidenceSentBack'), tone: 'amber' };
  return { label: t('projects.taskEvidenceAwaiting'), tone: 'muted' };
}

/** The line over the details: which version, and who decided it when, or when it was submitted. */
export function evidenceMeta(row: TaskEvidenceRevision, when: (iso?: string | null) => string, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  const decision = row.decision;
  if (!decision) return t('projects.taskEvidenceMetaSubmitted', { revision: row.revision, time: when(row.submittedAt) });
  const byYou = decision.decidedByType === 'USER';
  const name = byYou ? decidedBy(decision.decidedById) : null;
  const params = { revision: row.revision, time: when(decision.decidedAt) };
  if (name) {
    return t(decision.decision === 'CONFIRM' ? 'projects.taskEvidenceMetaAcceptedMember' : 'projects.taskEvidenceMetaSentBackMember', { ...params, name });
  }
  const key = decision.decision === 'CONFIRM'
    ? (byYou ? 'projects.taskEvidenceMetaAcceptedYou' : 'projects.taskEvidenceMetaAcceptedAgent')
    : (byYou ? 'projects.taskEvidenceMetaSentBackYou' : 'projects.taskEvidenceMetaSentBackAgent');
  return t(key, params);
}

/** One cited check, in words: the command a tool call ran, else the server's label for the row it cites, else the
 *  kind and its reference. */
export function evidenceCheckText(
  check: { kind: string; ref: string; command?: string }, t: TranslateFn = englishT, label?: string | null,
): string {
  if (check.kind === 'TOOL_CALL' && check.command?.trim()) return check.command.trim();
  if (label?.trim()) return label.trim();
  if (check.kind === 'TOOL_CALL') return t('projects.taskEvidenceToolCall', { ref: check.ref });
  if (check.kind === 'COMMIT') return t('projects.taskEvidenceCommit', { ref: check.ref.slice(0, 9) });
  if (check.kind === 'ARTIFACT') return t('projects.taskEvidenceArtifact', { ref: check.ref });
  if (check.kind === 'FILE') return t('projects.taskEvidenceFile', { ref: check.ref });
  return `${check.kind} ${check.ref}`;
}

/** Who decided it and when, after `evidenceOutcome`'s word; or when it was submitted. */
export function evidenceDecidedLine(row: TaskEvidenceRevision, when: (iso?: string | null) => string, t: TranslateFn = englishT, decidedBy: DecidedBy = DECIDED_BY_READER): string {
  if (!row.decision) return t('projects.taskEvidenceSubmittedAt', { time: when(row.submittedAt) });
  const name = row.decision.decidedByType === 'USER' ? decidedBy(row.decision.decidedById) : null;
  if (name) return t('projects.taskEvidenceByMember', { name, time: when(row.decision.decidedAt) });
  return t(row.decision.decidedByType === 'USER' ? 'projects.taskEvidenceByYou' : 'projects.taskEvidenceByAgent', { time: when(row.decision.decidedAt) });
}

/** What the card says the work came to: the claim's first paragraph, which agents are asked to write for the owner. */
export function evidenceSummary(row: TaskEvidenceRevision): string {
  return (row.evidence?.claim?.trim() ?? '').split(/\n[^\S\n]*\n/)[0].trim();
}

/** How many gaps the card draws, each on two lines, before they are all asked for. */
export const EVIDENCE_GAPS_SHOWN = 3;
const EVIDENCE_GAP_CHARS = 90;

/** Whether the card holds back some of what is not proven. Decided from the text, as the native clients do. */
export function evidenceGapsFold(gaps: readonly string[]): boolean {
  return gaps.length > EVIDENCE_GAPS_SHOWN || gaps.some((gap) => gap.length > EVIDENCE_GAP_CHARS);
}

/** `19 cited runs · 3 attachments · cffa5f8fd`: what Details holds, counted. A run is only cited here: whether each one
 *  passed is the submitter's word, so no number of passes is claimed. */
export function evidenceCounts(row: TaskEvidenceRevision, t: TranslateFn = englishT): string {
  const of = (kind: string) => (row.evidence?.checks ?? []).filter((check) => check.kind === kind);
  const [runs, files, artifacts, commits] = [of('TOOL_CALL'), of('FILE'), of('ARTIFACT'), of('COMMIT')];
  return [
    runs.length > 0 && t('projects.taskEvidenceRuns', { count: runs.length }),
    files.length > 0 && t('projects.taskEvidenceAttachments', { count: files.length }),
    artifacts.length > 0 && t('projects.taskEvidenceArtifacts', { count: artifacts.length }),
    commits.length === 1 ? commits[0].ref.slice(0, 9) : commits.length > 1 && t('projects.taskEvidenceCommits', { count: commits.length }),
  ].filter(Boolean).join(' · ');
}

function CheckRows({ row, kept }: {
  row: TaskEvidenceRevision;
  kept: (check: { kind: string; succeeded?: boolean }) => boolean;
}): JSX.Element | null {
  const { t } = useLocale();
  const checks = (row.evidence?.checks ?? []).map((check, i) => ({ check, i })).filter(({ check }) => kept(check));
  return checks.length === 0 ? null : (
    <ul className="tdp-evidence-checks">
      {checks.map(({ check, i }) => (
        <li key={i}>
          <span className={`tdp-evidence-mark${check.succeeded === false ? ' is-failed' : check.succeeded === true ? '' : ' is-neutral'}`}>
            {check.succeeded === false ? '✕' : check.succeeded === true ? '✓' : '•'}
          </span>
          <span className={check.kind === 'TOOL_CALL' ? 'is-code' : undefined}>{evidenceCheckText(check, t, row.citations?.[i]?.label)}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the card says after its decision: the outcome, any check that failed, what is not proven, and the way to the rest. */
export function TaskEvidenceBody({ taskId, row, when }: {
  taskId: string;
  row: TaskEvidenceRevision;
  when: (iso?: string | null) => string;
}): JSX.Element {
  const { t } = useLocale();
  const [allGaps, setAllGaps] = useState(false);
  const [details, setDetails] = useState(false);
  const summary = evidenceSummary(row);
  const gaps = row.evidence?.gaps ?? [];
  const counts = evidenceCounts(row, t);
  return (
    <>
      {summary ? <p className="tdp-evidence-summary">{summary}</p> : null}
      <CheckRows row={row} kept={(check) => check.succeeded === false} />
      {gaps.length > 0 && (
        <div className="tdp-evidence-gaps">
          <div className="tdp-evidence-gaps-title">{t('projects.taskNotProven')} <span>{gaps.length}</span></div>
          <ul>
            {gaps.slice(0, allGaps ? undefined : EVIDENCE_GAPS_SHOWN).map((gap, i) => (
              <li key={i}><span className={allGaps ? undefined : 'is-folded'}>{gap}</span></li>
            ))}
          </ul>
          {evidenceGapsFold(gaps) && (
            <button type="button" className="tdp-link-button" aria-expanded={allGaps} onClick={() => setAllGaps(!allGaps)}>
              {allGaps ? t('common.showLess')
                : gaps.length > EVIDENCE_GAPS_SHOWN ? t('projects.taskEvidenceShowAll', { count: String(gaps.length) }) : t('sessions.messageShowMore')}
            </button>
          )}
        </div>
      )}
      <button type="button" className="tdp-evidence-details" aria-haspopup="dialog" aria-expanded={details} onClick={() => setDetails(true)}>
        <span><strong>{t('projects.taskEvidenceDetails')}</strong>{counts ? <small>{counts}</small> : null}</span>
        <RightOutlined />
      </button>
      <EvidenceDetailsSheet open={details} onClose={() => setDetails(false)}>
        <TaskEvidenceDetails taskId={taskId} row={row} when={when} />
      </EvidenceDetailsSheet>
    </>
  );
}

/** A sheet from the bottom on a narrow screen and a dialog on a wide one, as the Evidence files page opens. */
function EvidenceDetailsSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: JSX.Element }): JSX.Element {
  const { t } = useLocale();
  const narrow = useIsMobile();
  return narrow ? (
    <Drawer open={open} onClose={onClose} title={t('projects.taskEvidenceTitle')} placement="bottom" height="92%">{children}</Drawer>
  ) : (
    <Dialog open={open} onClose={onClose} title={t('projects.taskEvidenceTitle')} width="clamp(560px, 60vw, 820px)">{children}</Dialog>
  );
}

/** Everything one version submitted, whole. */
export function TaskEvidenceDetails({ taskId, row, when }: {
  taskId: string;
  row: TaskEvidenceRevision;
  when: (iso?: string | null) => string;
}): JSX.Element {
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const checks = row.evidence?.checks ?? [];
  const gaps = row.evidence?.gaps ?? [];
  const has = (...kinds: string[]) => checks.some((check) => kinds.includes(check.kind));
  return (
    <div className="tdp-evidence-page">
      <p className="tdp-evidence-meta">{evidenceMeta(row, when, t, decidedBy)}</p>
      {row.decision?.note?.trim() ? (
        <section><h3>{t('projects.taskEvidenceNoteTitle')}</h3><p className="tdp-evidence-text">{row.decision.note.trim()}</p></section>
      ) : null}
      {row.evidence?.claim?.trim() ? (
        <section><h3>{t('projects.taskEvidenceClaimTitle')}</h3><p className="tdp-evidence-text">{row.evidence.claim.trim()}</p></section>
      ) : null}
      {gaps.length > 0 && (
        <section><h3>{t('projects.taskNotProven')}</h3><ul className="tdp-evidence-gap-list">{gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul></section>
      )}
      {has('FILE') && (
        <section>
          <h3>{t('projects.taskEvidenceFilesTitle')}</h3>
          <EvidenceFilesArea taskId={taskId} revision={row.revision} citations={row.citations ?? []} />
        </section>
      )}
      {has('COMMIT', 'ARTIFACT') && (
        <section><h3>{t('projects.taskEvidenceCommitsTitle')}</h3><CheckRows row={row} kept={(check) => ['COMMIT', 'ARTIFACT'].includes(check.kind)} /></section>
      )}
      {has('TOOL_CALL') && (
        <section><h3>{t('projects.taskEvidenceRunsTitle')}</h3><CheckRows row={row} kept={(check) => check.kind === 'TOOL_CALL'} /></section>
      )}
    </div>
  );
}
