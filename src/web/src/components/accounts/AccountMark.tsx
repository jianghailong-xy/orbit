import type { CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { teamColor, useCurrentAccount, useSeveralAccounts, type Account } from '../../lib/accounts';
import { avatarQuery, meQuery } from '../../lib/queries';
import { Avatar } from '../ui/Avatar';
import './accounts.css';

const initial = (name: string) => ([...name.trim()][0] ?? '?').toUpperCase();

/** A team's colour as the styles read it: the solid, and what stands in for it as text on a dark background. */
export const teamVars = (account: Pick<Account, 'kind' | 'name'> | null | undefined): CSSProperties | undefined => {
  if (account?.kind !== 'TEAM') return undefined;
  const { solid, onDark } = teamColor(account.name);
  return { '--team': solid, '--team-on-dark': onDark } as CSSProperties;
};

/** Which account: a round picture is you, a square with a letter is a team. */
export function AccountMark({ account, size }: { account: Pick<Account, 'kind' | 'name'>; size: number }) {
  if (account.kind === 'PERSONAL') return <OwnMark name={account.name} size={size} />;
  return (
    <span className="account-square" aria-hidden style={{ ...teamVars(account), width: size, height: size, fontSize: Math.round(size * 0.5) }}>
      {initial(account.name)}
    </span>
  );
}

function OwnMark({ name, size }: { name: string; size: number }) {
  const me = useQuery(meQuery());
  const picture = useQuery({ ...avatarQuery(me.data?.avatarUpdatedAt), enabled: !!me.data?.avatarUpdatedAt });
  return (
    <Avatar size={size} src={picture.data} aria-hidden className="account-own" style={{ fontSize: Math.round(size * 0.46) }}>
      {initial(name)}
    </Avatar>
  );
}

/** Another person of a team: round, as every person is. Only one's own picture can be read, so theirs is a letter. */
export function PersonMark({ name, size }: { name: string; size: number }) {
  return <Avatar size={size} aria-hidden className="account-own" style={{ fontSize: Math.round(size * 0.46) }}>{initial(name)}</Avatar>;
}

/** An account with its mark: a team by its name, a person's own as Personal. */
export function AccountChip({ account }: { account: Pick<Account, 'kind' | 'name'> }) {
  return (
    <span className="account-chip" data-kind={account.kind} style={teamVars(account)}>
      <AccountMark account={account} size={16} />
      <span className="account-chip-name">{account.kind === 'TEAM' ? account.name : 'Personal'}</span>
    </span>
  );
}

/** The account a page is in, beside its title. Nothing for a person in one account, who has only one it could be. */
export function PageAccountChip() {
  const account = useCurrentAccount();
  return useSeveralAccounts() && account ? <AccountChip account={account} /> : null;
}
