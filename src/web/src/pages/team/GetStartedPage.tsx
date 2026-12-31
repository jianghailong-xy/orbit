import type { ReactNode } from 'react';
import { CheckOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate } from 'react-router-dom';
import { JoinLink } from '../../components/accounts/JoinLink';
import { Button } from '../../components/ui/Button';
import { encodeId } from '../../lib/idCodec';
import { useLocale } from '../../lib/locale';
import { teamMembersQuery } from '../../lib/teamAccount';
import { INVITE_PATH, useTeamSetup } from '../../lib/teamSetup';
import './team.css';

/** What a new team still needs, read from the team itself, so any owner or admin can finish it (docs/team-onboarding-design.md §3). */
export function GetStartedPage() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const setup = useTeamSetup();
  const invites = useQuery({ ...teamMembersQuery(), enabled: !!setup }).data?.invites ?? [];
  if (!setup) return <Navigate to="/" replace />;
  const { team, people, workspace, shared, unfinished } = setup;
  const waiting = invites.filter((invite) => Date.parse(invite.expiresAt) > Date.now()).length;
  return (
    <div className="team-page">
      <h1>{t('settings.teamStartTitle', { team: team.name })}</h1>
      <p className="team-page-lead">{t(workspace ? (unfinished ? 'settings.teamStartLeadReady' : 'settings.teamStartLeadDone') : 'settings.teamStartLead')}</p>
      <ol className="team-lines">
        <Line
          done={people}
          title={t('settings.teamStartInvite')}
          action={<Button onClick={() => navigate(INVITE_PATH)}>{t('settings.teamInviteByEmail')}</Button>}
          below={<JoinLink primary={!people} />}
        >
          {t('settings.teamLinkText')} {waiting > 0 && t('settings.teamStartInviteWaiting', { count: waiting })}
        </Line>
        <Line
          done={!!workspace}
          title={t('settings.teamStartWorkspace')}
          // Home knows which step of setting up comes next: a machine, or the workspace on it.
          action={!workspace && <Button onClick={() => navigate('/', { state: { setUp: true } })}>{t('settings.teamStartWorkspaceAction')}</Button>}
        >
          {t('settings.teamStartWorkspaceText')}
        </Line>
        <Line
          done={shared}
          title={t('settings.teamStartShare')}
          action={!shared && (
            <Button disabled={!workspace} onClick={() => navigate(`/workspaces/${encodeId(workspace!.id)}/new?visibility=team`)}>
              {t('settings.teamNewSession')}
            </Button>
          )}
        >
          {t('settings.teamStartShareText')}
        </Line>
      </ol>
    </div>
  );
}

function Line({ done, title, action, below, children }: { done: boolean; title: string; action: ReactNode; below?: ReactNode; children: ReactNode }) {
  const { t } = useLocale();
  return (
    <li className="team-line" data-done={done || undefined}>
      <span className="team-line-mark" role="img" aria-label={t(done ? 'settings.teamStartDone' : 'settings.teamStartToDo')}>{done && <CheckOutlined aria-hidden />}</span>
      <div className="team-line-text">
        <h2>{title}</h2>
        <p>{children}</p>
        {below}
      </div>
      {action}
    </li>
  );
}
