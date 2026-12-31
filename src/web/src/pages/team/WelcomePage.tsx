import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { AccountMark } from '../../components/accounts/AccountMark';
import { Button } from '../../components/ui/Button';
import { Spinner } from '../../components/ui/Spinner';
import { roleAtLeast, useTeam, type Account } from '../../lib/accounts';
import { encodeId } from '../../lib/idCodec';
import { useListScope } from '../../lib/listScope';
import { useLocale } from '../../lib/locale';
import { workspacesQuery } from '../../lib/queries';
import { useTeamPeople } from '../../lib/teamAccount';
import { sharedWorkQuery, type SharedItem } from '../../lib/teamSetup';
import { firstOpenableWorkspace } from '../../lib/workspaceOrder';
import './team.css';

const SHOWN = 5;

/** The first page of somebody who joined, and their home while the team has no workspace (docs/team-onboarding-design.md §5). */
export function WelcomePage() {
  const team = useTeam();
  return team ? <Welcome team={team} /> : <Navigate to="/" replace />;
}

function Welcome({ team }: { team: Account }) {
  const { t } = useLocale();
  const navigate = useNavigate();
  const { members, nameOf } = useTeamPeople();
  const shared = useQuery(sharedWorkQuery(SHOWN));
  const workspaces = useQuery(workspacesQuery());
  const [, setSessions] = useListScope('sessions');
  const [, setProjects] = useListScope('projects');
  const [, setTasks] = useListScope('tasks');
  const workspace = workspaces.data && firstOpenableWorkspace(workspaces.data);
  const creates = roleAtLeast(team.role, 'MEMBER');
  const managers = members.filter((member) => roleAtLeast(member.role, 'ADMIN')).map((member) => member.name || member.email).join(', ');
  const kinds = shared.data ? [
    { items: shared.data.projects, path: '/projects', kind: t('settings.teamWelcomeProject') },
    { items: shared.data.sessions, path: '/sessions', kind: t('settings.teamWelcomeSession') },
    { items: shared.data.tasks, path: '/tasks', kind: t('settings.teamWelcomeTask') },
  ] : [];
  const rows = kinds.flatMap(({ items, path, kind }) => items.map((item: SharedItem) => ({ item, path, kind })));
  const seeAll = () => {
    setSessions('team');
    setProjects('team');
    setTasks('team');
    const first = kinds.find(({ items }) => items.length > 0)!.path;
    // Sessions have no list of their own: a workspace's is it.
    navigate(first === '/sessions' ? (workspace ? `/workspaces/${encodeId(workspace.id)}` : '/tasks') : first);
  };
  return (
    <div className="team-page">
      <div className="team-page-head">
        <AccountMark account={team} size={32} />
        <h1>{t('settings.teamWelcomeTitle', { team: team.name })}</h1>
      </div>
      <p className="team-page-lead">{t(creates ? 'settings.teamWelcomeMember' : 'settings.teamWelcomeViewer')}</p>
      {workspaces.isSuccess && !workspace && (
        <div className="team-facts">
          <p>{t('settings.teamWelcomeNoWorkspace', { team: team.name })}{managers && ` ${t('settings.teamWelcomeManagers', { names: managers })}`}</p>
        </div>
      )}
      <h2>{t('settings.teamWelcomeShared')}</h2>
      {shared.isPending && <Spinner aria-busy="true" />}
      {shared.isError && (
        <p className="team-page-empty">{t('settings.teamWelcomeLoadFailed')} <Button size="small" onClick={() => void shared.refetch()}>{t('common.retry')}</Button></p>
      )}
      {shared.isSuccess && rows.length === 0 && <p className="team-page-empty">{t('settings.teamWelcomeNothing')}</p>}
      {rows.length > 0 && (
        <ul className="team-shared">
          {rows.map(({ item, path, kind }) => (
            <li key={`${path}/${item.id}`}>
              <Link to={`${path}/${encodeId(item.id)}`}>
                <span className="team-shared-title">{item.title || t('settings.teamWelcomeUntitled')}</span>
                <span className="team-shared-what">{[kind, nameOf(item.responsibleId)].filter(Boolean).join(' · ')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="team-page-actions">
        {creates && workspace && (
          <Button variant="primary" onClick={() => navigate(`/workspaces/${encodeId(workspace.id)}/new`)}>{t('settings.teamNewSession')}</Button>
        )}
        {rows.length > 0 && <Button onClick={seeAll}>{t('settings.teamWelcomeSeeAll')}</Button>}
      </div>
    </div>
  );
}
