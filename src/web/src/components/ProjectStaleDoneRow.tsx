import type { ProjectOpenItemsView } from '@orbit/shared';
import { useLocale } from '../lib/locale';
import { staleDoneRequest } from '../lib/projectDone';

export function ProjectStaleDoneRow({ view }: { view: ProjectOpenItemsView | null | undefined }) {
  const { t } = useLocale();
  const detail = staleDoneRequest(view, t);
  if (!detail) return null;
  return <div className="session-project-page-card" role="note" style={{ background: 'var(--bg-sunken)', padding: 12, borderRadius: 12 }}>
    <strong>{t('projects.doneRequestStaleHeading')}</strong>
    <div style={{ color: 'var(--text-2)', marginTop: 4 }}>{detail}</div>
  </div>;
}
