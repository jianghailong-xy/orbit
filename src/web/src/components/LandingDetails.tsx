import { useMemo, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { CloseOutlined, LeftOutlined } from '@ant-design/icons';
import type { ProjectLandingCandidateDto } from '@orbit/shared';
import { api } from '../api';
import { useTeam } from '../lib/accounts';
import { openLandingPanel } from '../lib/landingPanel';
import { inlineLandingCopy, isCandidateTerminal, projectLandingsQuery, resolveLineageCandidate } from '../lib/landingPolicy';
import { useLocale } from '../lib/locale';
import type { WorkAccess } from '../lib/teamAccount';
import { useIsMobile } from '../lib/useMediaQuery';
import { AnsweredBy, useDeciderOf, type WorkRef } from './accounts/WorkInCharge';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { Button } from './ui/Button';
import { Drawer } from './ui/Drawer';
import './LandingPolicy.css';

interface LandingRef {
  /** What the pressed card had, drawn until this one's own read answers. */
  candidate: ProjectLandingCandidateDto;
  projectId: string;
  onOpenSession?: (sessionId: string) => void;
}

/** A landing's receipt under its bar. It reads the landing itself, so it stays live and follows a re-run
 *  whatever becomes of the card that opened it. */
export function LandingDetails({ candidate: pressed, projectId, onOpenSession, onWatchSession, onLeave, back, onClose }: LandingRef & {
  onWatchSession?: (sessionId: string) => void;
  /** Closes the details once a task of the landing is opened from them. */
  onLeave: () => void;
  back?: { label: string; onBack: () => void } | null;
  onClose?: () => void;
}): JSX.Element {
  const { t } = useLocale();
  const team = useTeam();
  const project = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<WorkAccess & { id: string; title: string }>(`/projects/${encodeURIComponent(projectId)}`),
    enabled: Boolean(team && projectId),
  });
  const work = useMemo<WorkRef | null>(() => (project.data ? { ...project.data, kind: 'project' } : null), [project.data]);
  const decider = useDeciderOf(work);
  const { data } = useQuery({
    ...projectLandingsQuery(projectId, pressed.id),
    refetchIntervalInBackground: false,
    refetchInterval: (q) => {
      const candidate = resolveLineageCandidate(q.state.data) ?? pressed;
      return isCandidateTerminal(candidate.state) ? false : 4_000;
    },
  });
  return (
    <>
      <div className="tdp-compact-bar landing-details-bar">
        {back ? (
          <button type="button" className="tdp-compact-kicker tdp-compact-back" onClick={back.onBack}
            aria-label={t('projects.taskBackTo', { label: back.label })}>
            <LeftOutlined aria-hidden />
            <span className="tdp-compact-back-text">{back.label}</span>
          </button>
        ) : (
          <span className="tdp-compact-kicker">{inlineLandingCopy(t).LANDING_DETAILS}</span>
        )}
        {onClose ? <Button variant="text" icon={<CloseOutlined />} onClick={onClose} aria-label={t('common.close')} /> : null}
      </div>
      <div className="landing-details-body">
        <AnsweredBy decider={decider} work={work}>
          <CandidateReceiptCard
            key={pressed.id}
            candidate={resolveLineageCandidate(data) ?? pressed}
            projectId={projectId}
            variant="window"
            details
            onLeave={onLeave}
            onOpenSession={onOpenSession}
            onWatchSession={onWatchSession}
          />
        </AnsweredBy>
      </div>
    </>
  );
}

/** The phone's: a full page, whose "‹" names the project. */
function LandingDetailsPage({ onClose, ...landing }: LandingRef & { onClose: () => void }): JSX.Element {
  const { t } = useLocale();
  const title = inlineLandingCopy(t).LANDING_DETAILS;
  const project = useQuery({
    queryKey: ['project', landing.projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<{ title?: string }>(`/projects/${encodeURIComponent(landing.projectId)}`),
  });
  return (
    <Drawer open onClose={onClose} title={title} width="100%" closable={false} className="landing-details-page">
      <LandingDetails {...landing} onLeave={onClose} back={{ label: project.data?.title?.trim() || title, onBack: onClose }} />
    </Drawer>
  );
}

/**
 * Opens a landing's details where there is room for them (docs/mocks/landing-details-side-panel): the shell's
 * right-hand panel, or on a phone a full page over whatever the card is in, which the caller draws as `page`.
 */
export function useLandingDetails(landing: LandingRef): { open: () => void; page: JSX.Element | null } {
  const { pathname } = useLocation();
  const phone = useIsMobile();
  const [pageOpen, setPageOpen] = useState(false);
  const { onOpenSession } = landing;
  const close = () => setPageOpen(false);
  return {
    open: () => (phone ? setPageOpen(true) : openLandingPanel({ ...landing, pathname })),
    page: phone && pageOpen ? (
      <LandingDetailsPage
        {...landing}
        onClose={close}
        onOpenSession={onOpenSession ? (id) => { close(); onOpenSession(id); } : undefined}
      />
    ) : null,
  };
}
