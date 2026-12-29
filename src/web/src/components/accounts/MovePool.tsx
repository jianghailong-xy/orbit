import { useState } from 'react';
import { DownOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { useSwitchAccount } from '../../lib/accountLinks';
import { ACCOUNT_HEADER, roleAtLeast, useAccounts, useCurrentAccount, type Account } from '../../lib/accounts';
import { encodeId } from '../../lib/idCodec';
import { ownsPool, type SharedPool } from '../../lib/sharedPools';
import { teamRefusal } from '../../lib/teamAccount';
import { SettingsCard, SettingsRow, SettingsSection } from '../settings/SettingsBlocks';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Menu } from '../ui/Menu';
import { Spinner } from '../ui/Spinner';
import { AccountMark } from './AccountMark';

/** What moving a pool does, in the server's words (apiserver accounts/pool-move.ts). */
interface PoolMoveCard {
  title: string;
  lines: string[];
  /** Sent back to confirm: it stands for the people, keys and sign-ins the lines were read from. */
  confirm: string;
}

/**
 * "Move to a team" on the page of a shared pool this person made (docs/mocks/team-accounts ㊴ to ㊶). Nothing in a team,
 * nor for a person who is an owner or admin of none.
 */
export function MovePool({ pool }: { pool: SharedPool }) {
  const accounts = useAccounts();
  const here = useCurrentAccount();
  const [to, setTo] = useState<Account | null>(null);
  const teams = accounts.filter((account) => account.kind === 'TEAM' && roleAtLeast(account.role, 'ADMIN'));
  if (here?.kind !== 'PERSONAL' || !pool.shared || !ownsPool(pool) || teams.length === 0) return null;
  return (
    <SettingsSection title="Move to a team" className="pool-move">
      <SettingsCard>
        <SettingsRow
          title="Give this pool to a team"
          description="Everyone in the team can use it, for the team’s work only. You see what changes before it moves."
          control={
            <Menu
              align="end"
              items={teams.map((team) => ({
                key: team.id,
                icon: <AccountMark account={team} size={20} />,
                label: team.name,
                onSelect: () => setTo(team),
              }))}
              trigger={<Button>Choose a team <DownOutlined aria-hidden /></Button>}
            />
          }
        />
      </SettingsCard>
      {to && <MovePoolDialog pool={pool} to={to} onClose={() => setTo(null)} />}
    </SettingsSection>
  );
}

function MovePoolDialog({ pool, to, onClose }: { pool: SharedPool; to: Account; onClose: () => void }) {
  const switchTo = useSwitchAccount();
  const [changed, setChanged] = useState(false);
  const path = `/account/pools/${encodeId(pool.id)}/move-in`;
  // The team is the one asked: it takes the pool in.
  const headers = { [ACCOUNT_HEADER]: to.id };
  const card = useQuery({
    queryKey: ['account', 'pool-move', pool.id, to.id],
    queryFn: () => api<PoolMoveCard>(path, { headers }),
    // Read when it is opened and when the server says it changed, never under the reader's eyes.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const move = useMutation({
    mutationFn: (confirm: string) => api(path, { method: 'POST', headers, body: { confirm } }),
    onSuccess: () => {
      onClose();
      switchTo(to, `/settings/providers/pools/${encodeId(pool.id)}`, { say: true });
    },
    onError: async (error) => {
      if (!(error instanceof ApiError) || error.code !== 'POOL_MOVE_CHANGED') return;
      const read = await card.refetch();
      setChanged(read.isSuccess);
    },
  });
  const refused = card.error ?? (changed ? null : move.error);
  const reading = card.isFetching;
  return (
    <Dialog
      open
      width={520}
      title={card.data?.title ?? `Move to ${to.name}`}
      busy={move.isPending}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!card.data || card.isError || reading}
            loading={move.isPending}
            onClick={() => {
              setChanged(false);
              move.mutate(card.data!.confirm);
            }}
          >
            Move to {to.name}
          </Button>
        </>
      }
    >
      {changed && (
        <p className="pool-move-changed" role="status">
          The pool or the team changed since you read this. Check what moving it does now, and confirm again.
        </p>
      )}
      {reading && !card.data ? <Spinner /> : card.data && (
        <ul className="pool-move-lines">{card.data.lines.map((line) => <li key={line}>{line}</li>)}</ul>
      )}
      {refused && !reading && <p className="team-error" role="alert">{teamRefusal(refused)}</p>}
    </Dialog>
  );
}
