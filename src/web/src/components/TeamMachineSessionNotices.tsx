import { noTeamKeyOf, noTeamKeyText } from '@orbit/shared';
import { Link } from 'react-router-dom';
import { roleAtLeast, useTeam } from '../lib/accounts';
import { useLocale } from '../lib/locale';
import { useManagedRunnerActions } from '../lib/managedRunner';
import { sessionHoldReasonOf, type SessionStateSource } from '../lib/sessionState';
import { Button } from './ui/Button';
import './ManagedRunnerNotice.css';

export function TeamMachinePrivateNotice({ visibility, teamShared, canEnsureOwnMachine }: {
  visibility: string | null;
  teamShared?: boolean;
  canEnsureOwnMachine?: boolean;
}) {
  const { t } = useLocale();
  const team = useTeam();
  const { ensure } = useManagedRunnerActions();
  if (!teamShared || visibility !== 'PRIVATE' || !roleAtLeast(team?.role, 'MEMBER')) return null;
  return (
    <div className="managed-runner-notice attention team-machine-session-notice" role="status">
      <div className="managed-runner-notice-text">
        <div className="managed-runner-notice-title">{t('sessions.teamMachinePrivateTitle')}</div>
        <div>{t('sessions.teamMachinePrivateNotice')}</div>
        {canEnsureOwnMachine && (
          <Button size="small" loading={ensure.isPending} onClick={() => ensure.mutate()}>
            {t('settings.teamMachineSetUp')}
          </Button>
        )}
      </div>
    </div>
  );
}

export function TeamMachineKeyHold({ session }: { session: (SessionStateSource & { error?: unknown }) | null | undefined }) {
  const { t } = useLocale();
  const team = useTeam();
  if (!session || sessionHoldReasonOf(session) !== 'NO_TEAM_KEY') return null;
  const reason = noTeamKeyOf(typeof session.error === 'string' ? session.error : null);
  const manages = roleAtLeast(team?.role, 'ADMIN');
  return (
    <div className="managed-runner-notice attention team-machine-session-notice" role="status">
      <div className="managed-runner-notice-text">
        <div className="managed-runner-notice-title">{t('sessions.noTeamKeyTitle')}</div>
        <div>
          {reason ? noTeamKeyText(reason.team, reason.engine, t) : t('sessions.noTeamKeyFallback')}
          {!manages && <> {t('sessions.noTeamKeyAdminHelp')}</>}
        </div>
        {manages && <Link to="/settings/providers/new">{t('settings.teamMachineAddKey')}</Link>}
      </div>
    </div>
  );
}
