import { useState } from 'react';
import { CaretDownOutlined, CheckOutlined, PlusOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useSwitchAccount } from '../../lib/accountLinks';
import { roleAtLeast, ROLE_LABEL, useAccounts, useCurrentAccount, type Account } from '../../lib/accounts';
import { meQuery } from '../../lib/queries';
import { Menu, type MenuItem } from '../ui/Menu';
import { AccountMark } from './AccountMark';
import { CreateTeamDialog } from './CreateTeamDialog';

export const TEAM_MEMBERS_PATH = '/settings/team/members';
export const WAITING_PATH = '/account/waiting';

export const membersText = (count: number) => `${count} member${count === 1 ? '' : 's'}`;

/**
 * The row at the top of the sidebar: whose account this is, and the way to the others (board 1 ②③). Somebody in no
 * team sees their name in it, and finds Create a team under it.
 */
export function AccountSwitcher({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const accounts = useAccounts();
  const current = useCurrentAccount();
  const me = useQuery(meQuery());
  const navigate = useNavigate();
  const switchTo = useSwitchAccount();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  // A server that keeps no accounts: the person's name, with nothing to switch to.
  const shown: Pick<Account, 'kind' | 'name' | 'memberCount'> =
    current ?? { kind: 'PERSONAL', name: me.data?.name || me.data?.email || 'Orbit', memberCount: 1 };
  const elsewhere = accounts.some((account) => account.id !== current?.id && account.waitingCount > 0);
  const go = (account: Account, path?: string) => {
    onNavigate?.();
    if (account.id !== current?.id) switchTo(account, path);
    else if (path) navigate(path);
  };
  const managed = accounts.filter((account) => account.kind === 'TEAM' && roleAtLeast(account.role, 'ADMIN'));
  const items: MenuItem[] = [
    ...accounts.map((account) => ({
      key: account.id,
      className: 'account-menu-row',
      textValue: account.name,
      selected: account.id === current?.id,
      icon: <AccountMark account={account} size={28} />,
      label: (
        <span className="account-menu-label">
          <span className="account-names">
            <span className="account-name">{account.name}</span>
            <span className="account-kind">
              {account.kind === 'PERSONAL' ? 'Personal · only you' : `Team · ${membersText(account.memberCount)} · ${ROLE_LABEL[account.role]}`}
            </span>
          </span>
          {account.waitingCount > 0 && account.id !== current?.id && (
            <span className="tp-count needs-you" aria-label={`${account.waitingCount} waiting on you`}>{account.waitingCount}</span>
          )}
          {account.id === current?.id && <CheckOutlined className="account-menu-check" aria-label="This account" />}
        </span>
      ),
      onSelect: () => go(account),
    })),
    { type: 'separator', key: 'actions' },
    ...(accounts.length > 1 ? [{ key: 'waiting', label: 'Waiting on you', onSelect: () => { onNavigate?.(); navigate(WAITING_PATH); } }] : []),
    { key: 'create', icon: <PlusOutlined />, label: 'Create a team', onSelect: () => setCreating(true) },
    ...managed.map((team) => ({ key: `manage-${team.id}`, label: `Manage ${team.name}…`, onSelect: () => go(team, TEAM_MEMBERS_PATH) })),
  ];
  return (
    <>
      <Menu
        open={open}
        onOpenChange={setOpen}
        popupClassName="account-menu"
        disabled={accounts.length === 0}
        items={items}
        trigger={
          <button
            type="button"
            className={`account-row${open ? ' open' : ''}`}
            data-collapsed={collapsed || undefined}
            aria-label={`Account: ${shown.name}${shown.kind === 'TEAM' ? ', team' : ', personal'}${elsewhere ? '. Something is waiting on you in another account' : ''}`}
          >
            <AccountMark account={shown} size={28} />
            {!collapsed && (
              <span className="account-names">
                <span className="account-name">{shown.name}</span>
                <span className="account-kind">{shown.kind === 'TEAM' ? `Team · ${membersText(shown.memberCount)}` : 'Personal'}</span>
              </span>
            )}
            {elsewhere && <span className="account-dot" data-elsewhere="" aria-hidden />}
            {!collapsed && accounts.length > 0 && <CaretDownOutlined className="account-caret" aria-hidden />}
          </button>
        }
      />
      {creating && <CreateTeamDialog onClose={() => setCreating(false)} />}
    </>
  );
}
