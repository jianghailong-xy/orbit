import { useState } from 'react';
import { CaretDownOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { useSwitchAccount } from '../../lib/accountLinks';
import { ACCOUNT_HEADER, roleAtLeast, useAccounts, useCurrentAccount, type Account } from '../../lib/accounts';
import { isMe, teamRefusal } from '../../lib/teamAccount';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Menu, type MenuItem } from '../ui/Menu';
import { AccountChip } from './AccountMark';
import { WorkAccessMenu, type WorkRef } from './WorkInCharge';
import { Lock } from './WorkVisibility';

/** What a task says that keeps it where it is: only one that stands alone and has not started moves (apiserver portableTask). */
export interface MovableTask {
  status?: string;
  autoRunWhenReady?: boolean;
  runAt?: string | null;
  projectId?: string | null;
  listId?: string | null;
  assigneeId?: string | null;
  parentTaskId?: string | null;
  creatorSessionId?: string | null;
  sourceSessionId?: string | null;
}
const standsAlone = (task: MovableTask) => task.status === 'OPEN' && !task.autoRunWhenReady
  && ![task.runAt, task.projectId, task.listId, task.assigneeId, task.parentTaskId, task.creatorSessionId, task.sourceSessionId].some(Boolean);

/**
 * A task's access beside its title, with the way to another of this person's accounts (docs/mocks/team-accounts ⑥): into
 * a team it goes at once and stays theirs alone, and out of one an admin is asked. Nothing for a person in one account.
 */
export function TaskAccess({ work, task, includes }: { work: WorkRef; task: MovableTask; includes?: string }) {
  const accounts = useAccounts();
  const here = useCurrentAccount();
  const [to, setTo] = useState<Account | null>(null);
  const targets = here && work.kind === 'task' && isMe(work.responsibleId) && standsAlone(task)
    ? accounts.filter((account) => roleAtLeast(account.role, 'MEMBER') && (here.kind === 'PERSONAL' ? account.kind === 'TEAM' : account.kind === 'PERSONAL'))
    : [];
  const items: MenuItem[] = targets.map((account) => ({ key: `move-${account.id}`, label: `Move to ${nameOf(account)}…`, onSelect: () => setTo(account) }));
  return (
    <>
      {here?.kind === 'TEAM' ? <WorkAccessMenu work={work} includes={includes} more={items} /> : items.length > 0 && (
        <Menu
          align="start"
          items={items}
          trigger={<button type="button" className="work-access" aria-label="Which account this is in">Personal<CaretDownOutlined aria-hidden /></button>}
        />
      )}
      {to && here && <MoveDialog work={work} from={here} to={to} onClose={() => setTo(null)} />}
    </>
  );
}

const nameOf = (account: Account) => (account.kind === 'TEAM' ? account.name : 'Personal');

function MoveDialog({ work, from, to, onClose }: { work: WorkRef; from: Account; to: Account; onClose: () => void }) {
  const client = useQueryClient();
  const switchTo = useSwitchAccount();
  const message = useToast();
  const joining = to.kind === 'TEAM';
  const path = `/account/work/task/${encodeURIComponent(work.id)}`;
  const move = useMutation({
    // The team is the one asked either way: to take it in, or to let it go.
    mutationFn: () => joining
      ? api(`${path}/move-in`, { method: 'POST', headers: { [ACCOUNT_HEADER]: to.id } })
      : api(`${path}/move-out`, { method: 'POST' }),
    onSuccess: () => {
      onClose();
      if (!joining) {
        message.success(`An admin of ${from.name} was asked`, 'It moves to Personal when they approve.');
        return;
      }
      void client.invalidateQueries({ queryKey: ['tasks'] });
      switchTo(to, `/tasks/${work.id}`, { say: true });
    },
  });
  return (
    <Dialog
      open
      width={460}
      title={`Move task to ${nameOf(to)}`}
      busy={move.isPending}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{joining ? 'Keep it personal' : `Keep it in ${from.name}`}</Button>
          <Button variant="primary" loading={move.isPending} onClick={() => move.mutate()}>{joining ? 'Move' : 'Ask to move'}</Button>
        </>
      }
    >
      <p className="share-what">“{work.title}”</p>
      <p className="card-where">
        <AccountChip account={from} /><span aria-label="to">→</span><AccountChip account={to} />
        <span><Lock />{joining ? `Still only you · it becomes ${to.name}'s` : 'Only you see it there'}</span>
      </p>
      <p className="share-note">
        {joining
          ? `It stays with ${to.name} if you leave the team. Sharing it with the team is a separate step.`
          : `An admin of ${from.name} decides. They see that you ask, and not what is in the task.`}
      </p>
      {move.isError && <p className="team-error" role="alert">{teamRefusal(move.error)}</p>}
    </Dialog>
  );
}
