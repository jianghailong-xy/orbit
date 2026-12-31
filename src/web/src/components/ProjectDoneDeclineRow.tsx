import './ProjectDoneDeclineRow.css';
import type { ProjectOpenItemsView } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { formatDoneDateTime, staleDoneRequest } from '../lib/projectDone';
import { useDecidedBy } from '../lib/teamAccount';

export function ProjectDoneDeclineRow({ items }: { items?: ProjectOpenItemsView | null }) {
  const { t, resolved } = useLocale();
  const decidedBy = useDecidedBy();
  const decline = items?.doneRequest ? null : items?.latestDoneRequestDecline;
  if (!decline || staleDoneRequest(items)) return null;
  const name = decidedBy(decline.decidedByUserId);
  return <div className="project-done-decline-row" role="note">
    <strong>{name ? t('projects.doneDeclineHeadingByMember', { name }) : t('projects.doneDeclineHeading')} · {formatDoneDateTime(decline.declinedAt, resolved)}</strong>
    <div>“{decline.note}” {t('projects.doneDeclineHint')}</div>
  </div>;
}
