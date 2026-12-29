import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ENGINE_CLI_NAMES, type AgentProvider, type RunnerMemberLogin } from '@orbit/shared';
import { useState } from 'react';
import { api } from '../../api';
import { ROLE_LABEL, roleAtLeast, useTeam } from '../../lib/accounts';
import { routeId } from '../../lib/idCodec';
import { isMe, useTeamPeople } from '../../lib/teamAccount';
import { machineHolder, type TeamPerson } from '../../lib/teamMachines';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Radio, RadioGroup } from '../ui/Radio';
import { SettingsCard, SettingsRow, SettingsSection } from './SettingsBlocks';

const NOBODY = 'nobody';

/** Whose a team's Cloud Machine is (docs/mocks/team-accounts, board 11), and for its owners and admins the way to assign it. */
export function MachineAssigneeSection({ runnerId, machine, assignedTo }: { runnerId: string; machine: string; assignedTo: TeamPerson | null }) {
  const team = useTeam();
  const [assigning, setAssigning] = useState(false);
  const line = !assignedTo ? 'An admin can assign it to a member.'
    : isMe(assignedTo.id) ? 'Your Cloud Machine. Your sessions start here.'
    : 'Their sessions start here.';
  return (
    <SettingsSection title="Assigned to" className="machine-section-assignee">
      <SettingsCard>
        <SettingsRow
          title={machineHolder({ assignedTo })}
          description={line}
          control={roleAtLeast(team?.role, 'ADMIN')
            ? <Button size="small" onClick={() => setAssigning(true)}>Assign…</Button>
            : undefined}
        />
      </SettingsCard>
      {assigning && <AssignDialog runnerId={runnerId} machine={machine} assignedTo={assignedTo} onClose={() => setAssigning(false)} />}
    </SettingsSection>
  );
}

/** Who has the machine next, and what changes and stays when they do. A refusal is said in the server's words. */
function AssignDialog({ runnerId, machine, assignedTo, onClose }: { runnerId: string; machine: string; assignedTo: TeamPerson | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { members } = useTeamPeople();
  const now = assignedTo ? routeId(assignedTo.id)! : NOBODY;
  const [chosen, setChosen] = useState(now);
  const next = members.find((member) => routeId(member.userId) === chosen);
  const assign = useMutation({
    mutationFn: () => api(`/runners/${runnerId}/assignee`, { method: 'PUT', body: { userId: next?.userId ?? null } }),
    onSuccess: () => {
      onClose();
      void qc.invalidateQueries({ queryKey: ['runners'] });
      // It may have become the reader's own, or stopped being it.
      void qc.invalidateQueries({ queryKey: ['managed-runner'] });
    },
  });
  const effects = [
    next ? `${next.name || next.email}'s next sessions start on this machine.` : "No member's sessions start on this machine by default.",
    'What runs here now goes on.',
    'The disk stays as it is.',
    assignedTo ? `${assignedTo.name}'s sign-ins stay theirs.` : "Members' sign-ins stay theirs.",
    "The machine's browser is cleared.",
  ];
  return (
    <Dialog
      open
      onClose={onClose}
      busy={assign.isPending}
      title={`Assign ${machine}`}
      footer={
        <>
          <Button disabled={assign.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={assign.isPending} disabled={chosen === now} onClick={() => assign.mutate()}>Assign</Button>
        </>
      }
    >
      <div className="runner-team-card">
        <RadioGroup
          className="machine-assign-choices"
          aria-label="Assign to"
          value={chosen}
          disabled={assign.isPending}
          onValueChange={(value) => {
            assign.reset();
            setChosen(value);
          }}
        >
          {members.map((member) => {
            const value = routeId(member.userId)!;
            return (
              <Radio key={value} value={value}>
                {member.name || member.email} <small>{value === now ? 'Has it now' : ROLE_LABEL[member.role]}</small>
              </Radio>
            );
          })}
          <Radio value={NOBODY}>Nobody</Radio>
        </RadioGroup>
        {chosen !== now && <ul className="machine-assign-effects">{effects.map((effect) => <li key={effect}>{effect}</li>)}</ul>}
        {assign.error && <p role="alert">{assign.error.message}</p>}
      </div>
    </Dialog>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** The sign-ins members have on a team's runner, for its admins to read (board 12): whose each is, and nothing to press. */
export function MemberLoginsSection({ logins }: { logins: RunnerMemberLogin[] }) {
  const team = useTeam();
  if (!roleAtLeast(team?.role, 'ADMIN')) return null;
  return (
    <SettingsSection title="Members' sign-ins" className="machine-section-member-logins">
      <SettingsCard>
        {logins.length === 0 && <SettingsRow title="No member has signed in here yet." />}
        {logins.map((login, index) => (
          <SettingsRow
            key={index}
            title={login.member?.name ?? 'Somebody who left the team'}
            description={[
              ENGINE_CLI_NAMES[login.engine as AgentProvider] ?? login.engine,
              `Since ${day(login.signedInAt)}`,
              ...(login.member ? [] : ['Still to be signed out']),
            ].join(' · ')}
          />
        ))}
      </SettingsCard>
      <div className="rd-hint">Only the member who signed in can change a sign-in.</div>
    </SettingsSection>
  );
}
