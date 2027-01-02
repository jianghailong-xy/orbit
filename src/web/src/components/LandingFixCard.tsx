import { HelpForError } from './help/HelpLearnMore';
import type { JSX, ReactNode } from 'react';
import { WarningFilled } from '@ant-design/icons';
import {
  landingFixCopy,
  landingFixBranchWords,
  landingFixFailureWords,
  landingFixSteps,
  type LandingFixTurn,
} from '../lib/landingFix';
import { EvidenceThumbnailStrip, type EvidenceThumbnailItem } from './CandidateReceiptCard';
import { useLocale } from '../lib/locale';
import './LandingPolicy.css';

/**
 * A failed landing, handed to the session that wrote the work (contract revision 42, §12.5 W6; owner ruling
 * 2026-11-22, docs/mocks/landing-fix-own-session web a ①). The turn's words are written for the agent; the card
 * says the same facts for the reader, from those words alone: which step stopped it and on which commit, the
 * files (or the check's failure lines), that nothing was pushed, the three steps it is asked to take, and the way
 * into the landing. It is Orbit's turn, so it is never drawn as the reader's bubble.
 */
export function LandingFixCard({
  turn,
  seq,
  undelivered,
  queued,
}: {
  turn: LandingFixTurn;
  seq?: number;
  undelivered?: boolean;
  queued?: ReactNode;
}): JSX.Element {
  const { t } = useLocale();
  const copy = landingFixCopy(t);
  const failure = landingFixFailureWords(turn, t);
  const branch = landingFixBranchWords(turn.target, t);
  const helpError = turn.state === 'CONFLICT' ? 'landing.conflict' : 'landing.checks-failed';
  const pillLabel = turn.state === 'CONFLICT'
    ? copy.CONFLICT
    : turn.state === 'AGENT_CHECK_FAILED'
      ? copy.AGENT_CHECK_FAILED
      : copy.CHECKS_FAILED;
  const agentFailures = turn.agentFailures ?? [];
  const evidenceFiles = turn.evidenceFiles ?? [];
  // One row per check, in the turn's order. The card already prints each check's failure above, so the row does not
  // say it again; the viewer, which covers the card, does.
  const byStep = new Map<string, typeof evidenceFiles>();
  for (const file of evidenceFiles) {
    if (file.mimeType.startsWith('image/')) byStep.set(file.stepName, [...(byStep.get(file.stepName) ?? []), file]);
  }
  const evidenceItems = [...byStep].map(([name, files]): EvidenceThumbnailItem => ({
    id: name,
    fileIds: files.map((file) => file.fileId),
    labels: files.map((file) => file.label),
    status: 'FAILED',
    name,
    viewerCaption: agentFailures.find((step) => step.name === name)?.summary,
  }));
  return (
    <div className="landing-fix-card" data-seq={seq} data-landing-fix={turn.state} data-help-error={helpError}>
      <div className="landing-fix-card-eyebrow">
        <WarningFilled aria-hidden="true" />
        <span>{copy.FROM_ORBIT_LANDING}</span>
        <span className="landing-fix-card-pill">{pillLabel}</span>
      </div>
      <div className="landing-fix-card-title">{`${copy.COULD_NOT_LAND_ON} ${turn.target}`}</div>
      <div className="landing-fix-card-line">
        {failure.before}
        {failure.sha ? <code>{failure.sha}</code> : null}
        {failure.after}
        {' '}
        <b>{turn.candidateId ? copy.NOTHING_WAS_MERGED : copy.NOTHING_WAS_PUSHED}</b> <HelpForError object={turn.candidateId ? { objectKind: 'candidate', objectId: turn.candidateId } : undefined} error={helpError} />
      </div>
      {agentFailures.length > 0 ? (
        <div className="landing-fix-agent-list" data-landing-fix-agent="true">
          {agentFailures.map((step, idx) => (
            <div key={idx} className="landing-fix-agent-row">
              <span className="candidate-step-kind is-agent">{t('projects.landingCardAgentBadge')}</span>
              <div className="candidate-step-main">
                <div className="candidate-step-name">{step.name}</div>
                <div className="candidate-step-sub is-error">{step.summary}</div>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {evidenceItems.length > 0 ? <EvidenceThumbnailStrip items={evidenceItems} /> : null}
      {turn.lines.length > 0 ? (
        <pre className="landing-fix-card-files">{turn.lines.join('\n')}</pre>
      ) : null}
      {turn.steps.length > 0 ? (
        <ol className="landing-fix-card-steps">
          {landingFixSteps(turn, t).map((step) => <li key={step}>{step}</li>)}
        </ol>
      ) : null}
      <div className="landing-fix-card-foot">
        {copy.FOOT(branch)}
      </div>
      {undelivered ? <div className="bgwake-undelivered">{t('projects.landingFixUndelivered')}</div> : null}
      {queued ? <div className="bgwake-queued">{queued}</div> : null}
    </div>
  );
}
