import { useCallback, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { closeLandingPanel, watchLandingSession, type OpenLanding } from '../lib/landingPanel';
import { inlineLandingCopy } from '../lib/landingPolicy';
import { useLocale } from '../lib/locale';
import { useRightSlot, useSlotOccupant } from '../lib/rightSlot';
import { isSessionPage } from '../lib/taskInPlace';
import { useTaskColumnFit } from '../lib/useMediaQuery';
import { LandingDetails } from './LandingDetails';
import { SidePanel } from './ui/SidePanel';

/**
 * A landing's details at the right of the page (docs/mocks/landing-details-side-panel). It takes the slot a task
 * takes (TaskOverPagePanel), and its classes with it: in the project column's place when that is open, with
 * "‹ project" back to it; otherwise a column beside the conversation; and where there is no room for one, or over
 * another page, it floats at the right edge.
 */
export function LandingDetailsPanel({ landing }: { landing: OpenLanding }): JSX.Element | null {
  const { t } = useLocale();
  const title = inlineLandingCopy(t).LANDING_DETAILS;
  const [shell, setShell] = useState<HTMLElement | null>(null);
  const attach = useCallback((el: HTMLDivElement | null) => setShell(el?.closest<HTMLElement>('.app-shell') ?? null), []);
  const roomy = useTaskColumnFit(shell);
  const [helpHost, setHelpHost] = useState<HTMLDivElement | null>(null);
  const slot = useRightSlot();
  useSlotOccupant('landing', true, closeLandingPanel, title, helpHost ?? undefined);
  const beside = isSessionPage(landing.pathname) && roomy;
  if (slot.top?.id !== 'landing') {
    // Help or the Assistant opened over it draws in its place.
    if (beside && slot.below?.id === 'landing' && (!slot.top?.host || slot.top.host === helpHost)) {
      return <div ref={setHelpHost} className="project-task-slot" style={{ width: 420, flex: 'none' }} />;
    }
    return null;
  }
  const inColumn = slot.below?.id === 'project';
  const host = inColumn ? slot.top.host : undefined;
  // The column draws its place on the next commit.
  if (inColumn && !host) return null;
  const docked = inColumn || beside;
  const { onOpenSession } = landing;
  const panel = (
    <div ref={attach} className={`project-task-panel${docked ? ' is-docked' : ''}${host ? ' is-in-column' : ''}`}>
      <SidePanel
        mode={docked ? 'docked' : 'over'}
        className="task-detail-panel landing-details-panel"
        width={docked ? undefined : 420}
        label={title}
        onClose={closeLandingPanel}
        data-landing-panel={landing.candidate.id}
      >
        <LandingDetails
          candidate={landing.candidate}
          projectId={landing.projectId}
          onOpenSession={onOpenSession ? (id) => { closeLandingPanel(); onOpenSession(id); } : undefined}
          onWatchSession={docked && onOpenSession ? (id) => { watchLandingSession(id); onOpenSession(id); } : undefined}
          onLeave={closeLandingPanel}
          back={inColumn && slot.below?.backLabel ? { label: slot.below.backLabel, onBack: slot.back } : null}
          onClose={docked ? slot.closeAll : closeLandingPanel}
        />
      </SidePanel>
    </div>
  );
  return host ? createPortal(panel, host) : panel;
}
