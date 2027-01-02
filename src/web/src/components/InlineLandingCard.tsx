import { useEffect, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import {
  inlineLandingCopy,
  isCandidateTerminal,
  projectLandingsQuery,
  resolveLineageCandidate,
} from '../lib/landingPolicy';
import { useLocale } from '../lib/locale';
import { mainBranchName } from '../lib/projectStart';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { Spinner } from './ui/Spinner';
import './LandingPolicy.css';

/**
 * Inline Live Landing Card rendered directly under a Coordinator's `landing_submit_candidate`
 * tool call in `Transcript.tsx` (docs/design/agent-first-landing.md §11.3, mockup 05), or at the
 * live tail of Coordinator chat when an active candidate is unanchored in mounted turns.
 *
 * Polls `GET /projects/:id/landings?candidateId=<id>` at 4s ONLY while the page is visible
 * (`refetchIntervalInBackground: false`) and the resolved lineage candidate is non-terminal.
 * Follows Smart Catch-Up `latestInLineage` so when C1 is superseded by catch-up child C2, the
 * inline card seamlessly displays C2 (with its Smart Catch-Up banner) instead of freezing on
 * `SUPERSEDED`.
 */
export function InlineLandingCard({
  projectId,
  candidateId,
  initialTaskCount = 1,
  initialUpstreamRef = 'refs/heads/main',
  initialCandidate = null,
  onOpenSession,
  onResolvedCandidate,
}: {
  projectId: string | null;
  candidateId: string | null;
  initialTaskCount?: number;
  initialUpstreamRef?: string;
  initialCandidate?: ProjectLandingCandidateDto | null;
  onOpenSession?: (sessionId: string) => void;
  /** Notified when Smart Catch-Up lineage resolves to a candidate ID so Coordinator chat can
   *  deduplicate multi-hop catch-up descendants in its unanchored tail slot. */
  onResolvedCandidate?: (resolvedId: string) => void;
}): JSX.Element {
  const { t } = useLocale();
  const copy = inlineLandingCopy(t);
  const query = useQuery({
    ...projectLandingsQuery(projectId ?? '', candidateId),
    enabled: Boolean(projectId && candidateId && !initialCandidate),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const candidate = resolveLineageCandidate(q.state.data);
      if (!candidate) return 4_000;
      return isCandidateTerminal(candidate.state) ? false : 4_000;
    },
  });

  const candidate = initialCandidate ?? resolveLineageCandidate(query.data);
  useEffect(() => {
    if (candidate?.id && onResolvedCandidate) {
      onResolvedCandidate(candidate.id);
    }
  }, [candidate?.id, onResolvedCandidate]);

  const effectiveTaskCount = candidate
    ? Math.max(1, candidate.sourceTaskIds.length || candidate.sourceCommits.length)
    : initialTaskCount;
  const branch = mainBranchName(candidate?.upstreamRef ?? initialUpstreamRef);

  return (
    <div
      className="inline-landing-wrap"
      data-inline-landing-card={candidateId ?? 'pending'}
      data-resolved-candidate-id={candidate?.id}
    >
      <div className="inline-landing-tool-bar">
        <span>
          <span className="inline-landing-tool-name">{copy.TOOL_LABEL}</span>
          {` · ${t('projects.mergeTaskCount', { count: effectiveTaskCount })}`}
        </span>
      </div>

      {candidate && projectId ? (
        <CandidateReceiptCard
          candidate={candidate}
          projectId={projectId}
          variant="inline"
          compact
          showPictures
          onOpenSession={onOpenSession}
        />
      ) : (
        <section className="candidate-receipt-card" data-candidate-state="PREPARING">
          <div className="candidate-receipt-head">
            <span className="candidate-receipt-title">
              <Spinner size="small" />
              <span>{copy.LANDING_INTO(branch, effectiveTaskCount, true)}</span>
            </span>
            <span className="candidate-status-pill is-running">{t('projects.landingStatePreparing')}</span>
          </div>
        </section>
      )}
    </div>
  );
}
