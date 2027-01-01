import { useQuery } from '@tanstack/react-query';
import { Navigate, useNavigate } from 'react-router-dom';
import { useTeam } from '../../lib/accounts';
import { encodeId } from '../../lib/idCodec';
import { useManagedRunner } from '../../lib/managedRunner';
import { runnersQuery, workspacesQuery } from '../../lib/queries';
import { seatsTaken } from '../../lib/teamMachines';
import { ManagedRunnerNotice } from '../ManagedRunnerNotice';
import { Spinner } from '../ui/Spinner';
import { SettingsHeader } from './SettingsBlocks';
import { managedRunnerCopy } from '@orbit/shared';
import { useLocale } from '../../lib/locale';

/**
 * /settings/machines/managed: the Machines group's "Managed runner · Set up" entry
 * (docs/managed-runner-existing-account-entry-design.md, board 2). The existing notice and one sentence;
 * Set up asks first on an account that already has a runner or a workspace, and its answer replaces this
 * address with the runner's own machine page, so Back does not return to Set up. With nothing to set up —
 * the feature off, nothing offered — it is Add a machine; with a mapping, the runner's page.
 */
export function ManagedRunnerSetupPage() {
  const { t } = useLocale();
  const navigate = useNavigate();
  const team = useTeam();
  const setupTitle = team ? t('settings.teamMachineSetUp') : managedRunnerCopy(t).entry.title;
  const { managed, settled } = useManagedRunner();
  const runners = useQuery(runnersQuery()).data ?? [];
  const workspaces = useQuery(workspacesQuery()).data ?? [];
  if (!settled) {
    return (
      <div style={{ padding: 48, textAlign: 'center' }}>
        <Spinner />
      </div>
    );
  }
  const runnerId = managed?.status.runnerId;
  if (managed && !managed.display.ensure && runnerId) {
    return <Navigate to={`/settings/machines/${encodeId(runnerId)}`} replace />;
  }
  // Every seat of the team has its machine: why, in the server's words, and nothing to set up.
  if (managed && seatsTaken(managed.status)) {
    return (
      <div className="managed-runner-setup">
        <SettingsHeader title={managedRunnerCopy(t).entry.title} />
        <ManagedRunnerNotice managed={managed} />
      </div>
    );
  }
  if (!managed?.display.ensure) return <Navigate to="/settings/machines/new" replace />;
  return (
    <div className="managed-runner-setup">
      <SettingsHeader title={setupTitle} />
      <ManagedRunnerNotice
        managed={managed}
        ensureLabel={team ? setupTitle : undefined}
        confirmEnsure={runners.length > 0 || workspaces.length > 0}
        onEnsured={(status) => {
          if (status.runnerId) navigate(`/settings/machines/${encodeId(status.runnerId)}`, { replace: true });
        }}
      />
      <p className="managed-runner-setup-note">{team ? t('settings.teamMachineSetUpDetail') : managedRunnerCopy(t).entry.page}</p>
    </div>
  );
}
