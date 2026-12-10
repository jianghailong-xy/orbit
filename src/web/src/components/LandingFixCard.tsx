import type { JSX, ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { WarningFilled } from '@ant-design/icons';
import { sessionQuery } from '../lib/queries';
import { routeId } from '../lib/idCodec';
import {
  LANDING_FIX_COPY,
  landingFixAgainSha,
  landingFixBranchWords,
  landingFixFailureWords,
  landingFixSteps,
  type LandingFixTurn,
} from '../lib/landingFix';
import { EvidenceThumbnailStrip } from './CandidateReceiptCard';
import { INLINE_LANDING_COPY } from '../lib/landingPolicy';
import { Glyph } from './ProjectPanoramaHeader';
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
  const failure = landingFixFailureWords(turn);
  const branch = landingFixBranchWords(turn.target);
  const pillLabel = turn.state === 'CONFLICT'
    ? LANDING_FIX_COPY.CONFLICT
    : turn.state === 'AGENT_CHECK_FAILED'
      ? LANDING_FIX_COPY.AGENT_CHECK_FAILED
      : LANDING_FIX_COPY.CHECKS_FAILED;
  const agentFailures = turn.agentFailures ?? [];
  const evidenceFiles = turn.evidenceFiles ?? [];
  const evidenceItems = evidenceFiles.map((file) => ({
    fileId: file.fileId,
    fileName: file.fileName,
    caption: file.label
      ? `${file.label} · ${file.stepName}`
      : `Annotated failing element attached to fix turn · ${file.stepName}`,
    failed: true,
  }));
  return (
    <div className="landing-fix-card" data-seq={seq} data-landing-fix={turn.state}>
      <div className="landing-fix-card-eyebrow">
        <WarningFilled aria-hidden="true" />
        <span>{LANDING_FIX_COPY.FROM_ORBIT_LANDING}</span>
        <span className="landing-fix-card-pill">{pillLabel}</span>
      </div>
      <div className="landing-fix-card-title">{`${LANDING_FIX_COPY.COULD_NOT_LAND_ON} ${turn.target}`}</div>
      <div className="landing-fix-card-line">
        {failure.before}
        {failure.sha ? <code>{failure.sha}</code> : null}
        {failure.after}
        {' '}
        <b>{turn.candidateId ? LANDING_FIX_COPY.NOTHING_WAS_MERGED : LANDING_FIX_COPY.NOTHING_WAS_PUSHED}</b>
      </div>
      {agentFailures.length > 0 ? (
        <div className="landing-fix-agent-list" data-landing-fix-agent="true">
          {agentFailures.map((step, idx) => (
            <div key={idx} className="landing-fix-agent-row">
              <span className="candidate-step-kind is-agent">{INLINE_LANDING_COPY.AGENT_BADGE}</span>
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
          {landingFixSteps(turn).map((step) => <li key={step}>{step}</li>)}
        </ol>
      ) : null}
      <div className="landing-fix-card-foot">
        {LANDING_FIX_COPY.FOOT(branch)}
      </div>
      {undelivered ? <div className="bgwake-undelivered">The session has not confirmed it received this.</div> : null}
      {queued ? <div className="bgwake-queued">{queued}</div> : null}
    </div>
  );
}

/**
 * The one line a session that fixed its own landing gets once its fix is landing again (web a ③):
 * `Landing 4be19c2 again`, in the place of the session's landing label. Read off the landing's own
 * timeline — the newest `Fixed in` row this session wrote — and only while that attempt is the landing's newest and
 * the landing has not settled; otherwise the label the session always had (`fallback`).
 */
export function LandingFixAgainLine({
  landingSessionId,
  sessionId,
  fallback,
}: {
  landingSessionId: string;
  sessionId: string;
  fallback: ReactNode;
}): JSX.Element {
  const landingQ = useQuery(sessionQuery(landingSessionId));
  const landing = landingQ.data?.landing ?? null;
  const newest = landing?.timeline?.sections.at(-1) ?? null;
  const fixedHere = newest?.entries.some((entry) => entry.kind === 'FIXED_BY_SESSION') === true;
  const sha = landing && !landing.settledAt && fixedHere
    ? landingFixAgainSha({ timeline: { ...landing.timeline!, sections: [newest!] } }, sessionId,
      (a, b) => routeId(a) === routeId(b))
    : null;
  if (!sha) return <>{fallback}</>;
  return (
    <div className="session-source-landing">
      <span className="landing-fix-again" data-landing-fix-again={sha}>
        <Glyph shape="spinner" color="currentColor" size={11} />
        {`${LANDING_FIX_COPY.LANDING} `}
        <code>{sha}</code>
        {` ${LANDING_FIX_COPY.AGAIN}`}
      </span>
    </div>
  );
}
