import './ProjectDoneDeclineRow.css';
import type { ProjectOpenItemsView } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { formatDoneDateTime, staleDoneRequest } from '../lib/projectDone';

export function ProjectDoneDeclineRow({ items }: { items?: ProjectOpenItemsView | null }) {
  const { t, resolved } = useLocale();
  const decline = items?.doneRequest ? null : items?.latestDoneRequestDecline;
  if (!decline || staleDoneRequest(items)) return null;
  return <div className="project-done-decline-row" role="note">
    <strong>{t('projects.doneDeclineHeading')} · {formatDoneDateTime(decline.declinedAt, resolved)}</strong>
    <div>“{decline.note}” {t('projects.doneDeclineHint')}</div>
  </div>;
}
