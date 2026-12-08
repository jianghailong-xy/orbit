import { type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import { encodeId } from '../lib/idCodec';
import {
  INLINE_LANDING_COPY as COPY,
  isCandidateTerminal,
  projectLandingsQuery,
} from '../lib/landingPolicy';
import { mainBranchName } from '../lib/projectStart';
import { AppLink } from './AppLink';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { Spinner } from './ui/Spinner';
import './LandingPolicy.css';

/**
 * Inline Live Landing Card rendered directly under a Coordinator's `landing_submit_candidate`
 * tool call in `Transcript.tsx` (docs/design/agent-first-landing.md §11.3, mockup 05).
 *
 * Polls `GET /projects/:id/landings?candidateId=<id>` at 4s ONLY while the page is visible
 * (`refetchIntervalInBackground: false`) and the candidate is non-terminal.
 */
export function InlineLandingCard({
  projectId,
  candidateId,
  landingSessionId = null,
  initialTaskCount = 1,
  initialUpstreamRef = 'refs/heads/main',
  initialCandidate = null,
  onOpenSession,
}: {
  projectId: string | null;
  candidateId: string | null;
  landingSessionId?: string | null;
  initialTaskCount?: number;
  initialUpstreamRef?: string;
  initialCandidate?: ProjectLandingCandidateDto | null;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element {
  const query = useQuery({
    ...projectLandingsQuery(projectId ?? '', candidateId),
    enabled: Boolean(projectId && candidateId && !initialCandidate),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const candidate = q.state.data?.candidates?.[0];
      if (!candidate) return 4_000;
      return isCandidateTerminal(candidate.state) ? false : 4_000;
    },
  });

  const candidate = initialCandidate ?? query.data?.candidates?.[0] ?? null;
  const effectiveSessionId = candidate?.landingSessionId ?? landingSessionId;
  const effectiveTaskCount = candidate
    ? Math.max(1, candidate.sourceTaskIds.length || candidate.sourceCommits.length)
    : initialTaskCount;
  const branch = mainBranchName(candidate?.upstreamRef ?? initialUpstreamRef);
  const landingsHref = effectiveSessionId
    ? `/sessions/${encodeId(effectiveSessionId)}`
    : projectId
      ? `/projects/${encodeId(projectId)}`
      : null;

  return (
    <div className="inline-landing-wrap" data-inline-landing-card={candidateId ?? 'pending'}>
      <div className="inline-landing-tool-bar">
        <span>
          <span className="inline-landing-tool-name">{COPY.TOOL_LABEL}</span>
          {` · ${effectiveTaskCount} ${effectiveTaskCount === 1 ? 'task' : 'tasks'}`}
        </span>
        {landingsHref ? (
          effectiveSessionId && onOpenSession ? (
            <button
              type="button"
              className="candidate-link-btn"
              onClick={() => onOpenSession(effectiveSessionId)}
            >
              {`${COPY.OPEN_LANDINGS} ›`}
            </button>
          ) : (
            <AppLink className="candidate-link-btn" to={landingsHref}>
              {`${COPY.OPEN_LANDINGS} ›`}
            </AppLink>
          )
        ) : null}
      </div>

      {candidate && projectId ? (
        <CandidateReceiptCard
          candidate={candidate}
          projectId={projectId}
          variant="inline"
          onOpenSession={onOpenSession}
        />
      ) : (
        <section className="candidate-receipt-card" data-candidate-state="PREPARING">
          <div className="candidate-receipt-head">
            <span className="candidate-receipt-title">
              <Spinner size="small" />
              <span>{COPY.LANDING_INTO(branch, effectiveTaskCount, true)}</span>
            </span>
            <span className="candidate-status-pill is-running">Preparing</span>
          </div>
        </section>
      )}
    </div>
  );
}
