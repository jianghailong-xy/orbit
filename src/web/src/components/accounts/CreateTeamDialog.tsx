import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api';
import { refreshAccounts, useSwitchAccount } from '../../lib/accountLinks';
import type { Account } from '../../lib/accounts';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Input } from '../ui/Input';
import { TEAM_MEMBERS_PATH } from './AccountSwitcher';

/** Name a team and be its owner. It opens on its members, since inviting them is what comes next. */
export function CreateTeamDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const switchTo = useSwitchAccount();
  const create = useMutation({
    mutationFn: async () => {
      const made = await api<{ id: string }>('/accounts', { method: 'POST', body: { name: name.trim() } });
      return (await refreshAccounts()).find((account: Account) => account.id === made.id);
    },
    onSuccess: (team) => {
      onClose();
      if (team) switchTo(team, TEAM_MEMBERS_PATH);
    },
  });
  const submit = () => {
    if (name.trim() && !create.isPending) create.mutate();
  };
  return (
    <Dialog
      open
      width={440}
      title="Create a team"
      busy={create.isPending}
      onClose={onClose}
      initialFocus={field}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!name.trim()} loading={create.isPending} onClick={submit}>Create team</Button>
        </>
      }
    >
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <p className="account-dialog-lead">
          A team has its own projects, workspaces and machines, beside your own account. Your own work stays yours, and nobody in the team can see it.
        </p>
        <Field id="team-name" label="Team name" errors={create.isError ? [create.error.message] : []}>
          {(control) => <Input {...control} ref={field} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />}
        </Field>
      </form>
    </Dialog>
  );
}
