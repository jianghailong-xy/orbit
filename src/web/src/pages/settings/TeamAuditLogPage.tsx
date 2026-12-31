import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { SettingsCard, SettingsHeader, SettingsRow } from '../../components/settings';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Select';
import { Spinner } from '../../components/ui/Spinner';
import { useTeam } from '../../lib/accounts';
import { AUDIT_CATEGORY, auditedTeamsQuery, auditTime, teamAuditQuery, type AccountRow } from '../../lib/teamAudit';
import { TEAM_AUDIT_PAGE } from './settingsIndex';

/**
 * Settings → Team → Audit log (docs/team-design.md §8): who changed the team's members, machines, providers, secrets and
 * landing rules, who moved work in and out, and who allowed an agent more than it had. For the team's owners and admins;
 * the server refuses anybody else, and every sentence is the server's. `?team=` says which, for somebody who runs several.
 */
export function TeamAuditLogPage() {
  const activeTeam = useTeam();
  const [params, setParams] = useSearchParams();
  const teams = useQuery(auditedTeamsQuery());
  const team = activeTeam
    ? teams.data?.find(({ id }) => id === activeTeam.id)
    : (teams.data?.find(({ id }) => id === params.get('team')) ?? teams.data?.[0]);
  return (
    <div className="settings-page">
      <SettingsHeader
        title={TEAM_AUDIT_PAGE.label}
        description={
          team
            ? `Who changed what in ${team.name}: its members, machines, providers, secrets and landing rules, and what agents were given access to. Only owners and admins see this.`
            : undefined
        }
        action={
          !activeTeam && team && teams.data!.length > 1 ? (
            <Select
              aria-label="Team"
              options={teams.data!.map(({ id, name }) => ({ value: id, label: name ?? id }))}
              value={team.id}
              onValueChange={(id) => id && setParams({ team: id }, { replace: true })}
            />
          ) : undefined
        }
      />
      {team ? (
        <Entries key={team.id} team={team} />
      ) : teams.isPending ? (
        <div className="following-empty"><Spinner aria-busy="true" /></div>
      ) : teams.isError ? (
        <LoadFailed message={teams.error.message} retry={() => void teams.refetch()} />
      ) : (
        <div className="following-empty">Only the owners and admins of a team can read its audit log.</div>
      )}
    </div>
  );
}

function Entries({ team }: { team: AccountRow }) {
  const log = useInfiniteQuery(teamAuditQuery(team.id));
  if (log.isPending) return <div className="following-empty"><Spinner aria-busy="true" /></div>;
  if (!log.data) return <LoadFailed message={log.error?.message ?? ''} retry={() => void log.refetch()} />;
  const entries = log.data.pages.flatMap((page) => page.entries);
  return (
    <>
      <SettingsCard>
        {entries.map((entry) => (
          <SettingsRow
            key={entry.id}
            title={<span className="team-audit-entry"><strong>{entry.actor.name}</strong> {entry.text}</span>}
            description={<>{AUDIT_CATEGORY[entry.category]} · <time dateTime={entry.at}>{auditTime(entry.at)}</time></>}
          />
        ))}
      </SettingsCard>
      {log.isFetchNextPageError && <LoadFailed message={log.error?.message ?? ''} />}
      {log.hasNextPage && (
        <div className="team-audit-more">
          <Button loading={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>Load older changes</Button>
        </div>
      )}
    </>
  );
}

function LoadFailed({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="following-empty" role="alert">
      Couldn’t load the audit log: {message}{' '}
      {retry && <Button size="small" onClick={retry}>Retry</Button>}
    </div>
  );
}
