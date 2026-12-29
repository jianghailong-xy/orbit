import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api';
import { refreshAccounts, useSwitchAccount } from '../../lib/accountLinks';
import { useAccounts, type Account } from '../../lib/accounts';
import { teamRefusal } from '../../lib/teamAccount';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';

/** How long after a team is deleted its data is erased at the latest: the server's ACCOUNT_PURGE_DAYS. */
export const TEAM_PURGE_DAYS = 30;

const dayOf = (at: Date) => at.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

/** An owner deletes the team: what goes, who loses access and by when, and the team's name typed to confirm (board 9). */
export function DeleteTeamDialog({ team, members, onClose }: { team: Account; members: number; onClose: () => void }) {
  const [name, setName] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const message = useToast();
  const switchTo = useSwitchAccount();
  const own = useAccounts().find((account) => account.kind === 'PERSONAL');
  const remove = useMutation({
    mutationFn: () => api<{ purgeBy: string }>('/account', { method: 'DELETE', body: { name: name.trim() } }),
    onSuccess: async ({ purgeBy }) => {
      const left = await refreshAccounts().catch(() => null);
      onClose();
      message.success(`${team.name} was deleted`, `Its data is erased by ${dayOf(new Date(purgeBy))}.`);
      const home = left?.find((account) => account.kind === 'PERSONAL') ?? own;
      if (home) switchTo(home);
    },
  });
  const ready = name.trim() === team.name;
  const submit = () => {
    if (ready && !remove.isPending) remove.mutate();
  };
  return (
    <Dialog
      open
      width={480}
      title={`Delete ${team.name}?`}
      busy={remove.isPending}
      onClose={onClose}
      initialFocus={field}
      footer={
        <>
          <Button disabled={remove.isPending} onClick={onClose}>Cancel</Button>
          <Button variant="primary" danger disabled={!ready} loading={remove.isPending} onClick={submit}>Delete team</Button>
        </>
      }
    >
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <p className="team-delete-lead">
          {members > 1 ? `All ${members} members lose access at once, you included.` : 'You lose access at once.'}
          {' Everything the team owns is erased by '}
          <strong>{dayOf(new Date(Date.now() + TEAM_PURGE_DAYS * 86_400_000))}</strong>
          {". This can't be undone."}
        </p>
        <ul className="team-delete-what">
          <li>Its projects, tasks, sessions, workspaces, wiki and files are erased.</li>
          <li>Running sessions, schedules, Cloud Machines and sandboxes stop now.</li>
          <li>Invitations, access tokens, share links and provider keys stop working now.</li>
          <li>Members keep their own accounts, runners and sign-ins. A runner somebody added goes back to serving only them.</li>
        </ul>
        <Field id="delete-team-name" label={`Type ${team.name} to confirm`} errors={remove.isError ? [teamRefusal(remove.error)] : []}>
          {(control) => (
            <Input {...control} ref={field} value={name} autoComplete="off" onChange={(event) => { setName(event.target.value); remove.reset(); }} />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
