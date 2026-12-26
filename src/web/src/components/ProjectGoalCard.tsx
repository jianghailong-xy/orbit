import { useId, useState } from 'react';
import { AimOutlined } from '@ant-design/icons';
import { MD } from './Transcript';
import './ui/Typography.css';
import { useLocale } from '../lib/locale';

/**
 * The goal the owner handed over. It leads the project page, under the title, so `folded` shows its
 * first two lines with a disclosure for the rest: the goal is what every other block reports on, and
 * the owner's definition of success should not cost a scroll past the work to reach.
 */
export function ProjectGoalCard({ goal, folded = false }: { goal?: string | null; folded?: boolean }) {
  const { t } = useLocale();
  const headingId = useId();
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const body = goal?.trim();
  const clamp = folded && !expanded;

  return (
    <section className="project-goal-card" aria-labelledby={headingId}>
      <header className="project-goal-head">
        <div className="project-goal-heading">
          <AimOutlined className="project-goal-icon" aria-hidden="true" />
          <h5 id={headingId} className="orbit-typography">
            {t('projects.projectGoal')}
          </h5>
        </div>
      </header>

      {body ? (
        <>
          <div id={contentId} className={`project-goal-content${clamp ? ' is-folded' : ''}`}>
            <MD breaks>{body}</MD>
          </div>
          {folded ? (
            <button
              type="button"
              className="project-goal-toggle"
              aria-expanded={expanded}
              aria-controls={contentId}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded ? t('common.showLess') : t('projects.projectShowFullGoal')}
            </button>
          ) : null}
        </>
      ) : (
        <div className="project-goal-empty orbit-typography orbit-typography-secondary">
          {t('projects.projectNoGoal')}
        </div>
      )}
    </section>
  );
}
