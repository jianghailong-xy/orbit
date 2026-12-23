import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RunnerTeamsAnswer, RunnerTeamView } from '@orbit/shared';
import { useState } from 'react';
import { api } from '../../api';
import {
  RUNNER_TEAM_ADD,
  RUNNER_TEAM_SAVE,
  RUNNER_TEAM_TAKE_BACK,
  RUNNER_TEAMS,
  runnerTeamAddTitle,
} from '../../lib/runnerCopy';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Switch } from '../ui/Switch';
import { SettingsCard, SettingsRow, SettingsSection } from './SettingsBlocks';

/**
 * Teams, on the page of a runner in one's own account (docs/mocks/team-accounts, board 8): a row for each team its person is
 * in, saying what the runner does for it. Every sentence is the server's. Nothing for somebody in no team, nor for a runner
 * that is not theirs, whose GET /runners/:id/teams answers 404.
 */
export function RunnerTeamsSection({ runnerId }: { runnerId: string }) {
  const { data } = useQuery({
    queryKey: ['runner-teams', runnerId],
    queryFn: () => api<RunnerTeamsAnswer>(`/runners/${runnerId}/teams`),
    retry: false,
  });
  if (!data?.teams?.length) return null;
  return (
    <SettingsSection title={RUNNER_TEAMS} className="machine-section-teams">
      <SettingsCard>
        {data.teams.map((team) => <TeamRow key={team.id} runnerId={runnerId} team={team} card={data.card} />)}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A team, and the card that adds the runner to it, opens it to the rest of the team and takes it back. */
function TeamRow({ runnerId, team, card }: { runnerId: string; team: RunnerTeamView; card: RunnerTeamsAnswer['card'] }) {
  const qc = useQueryClient();
  const [showing, setShowing] = useState(false);
  const [opened, setOpened] = useState(team.opened);
  const change = useMutation({
    mutationFn: (to: { opened: boolean } | null) =>
      api(`/runners/${runnerId}/teams/${team.id}`, to ? { method: 'PUT', body: to } : { method: 'DELETE' }),
    onSuccess: () => {
      setShowing(false);
      void qc.invalidateQueries({ queryKey: ['runner-teams', runnerId] });
      // The page's notice follows what the runner is open to.
      void qc.invalidateQueries({ queryKey: ['runners'] });
    },
  });
  const added = team.addedAt !== null;
  const label = added ? 'Change…' : 'Add…';
  const show = () => {
    setOpened(team.opened);
    change.reset();
    setShowing(true);
  };
  return (
    <>
      <SettingsRow
        title={team.name}
        description={team.line}
        control={<Button size="small" aria-label={`${label} ${team.name}`} onClick={show}>{label}</Button>}
      />
      <Dialog
        open={showing}
        onClose={() => setShowing(false)}
        busy={change.isPending}
        title={added ? team.name : runnerTeamAddTitle(team.name)}
        footer={
          <>
            {added && (
              <Button danger className="runner-team-take-back" disabled={change.isPending} onClick={() => change.mutate(null)}>
                {RUNNER_TEAM_TAKE_BACK}
              </Button>
            )}
            <Button disabled={change.isPending} onClick={() => setShowing(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={change.isPending}
              disabled={added && opened === team.opened}
              onClick={() => change.mutate({ opened })}
            >
              {added ? RUNNER_TEAM_SAVE : RUNNER_TEAM_ADD}
            </Button>
          </>
        }
      >
        <div className="runner-team-card">
          <p className="runner-team-files">{card.files}</p>
          {!opened && <p>{card.own}</p>}
          <SettingsCard>
            <SettingsRow
              title={card.open}
              description={card.openHint}
              control={<Switch aria-label={card.open} checked={opened} disabled={change.isPending} onCheckedChange={setOpened} />}
            />
          </SettingsCard>
          <p>{card.takeBack}</p>
          {change.error && <p role="alert">{change.error.message}</p>}
        </div>
      </Dialog>
    </>
  );
}
