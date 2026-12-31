import { CheckOutlined, PlusOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { useSwitchAccount } from '../../lib/accountLinks';
import { roleAtLeast, ROLE_LABEL, useAccounts, useCurrentAccount, waitingIn, type Account } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { myInvitesQuery } from '../../lib/teamAccount';
import { NEW_TEAM_PATH } from '../../lib/teamSetup';
import type { MenuItem } from '../ui/Menu';
import { AccountMark } from './AccountMark';

export const TEAM_MEMBERS_PATH = '/settings/team/members';
export const WAITING_PATH = '/account/waiting';

export const membersText = (count: number) => `${count} member${count === 1 ? '' : 's'}`;

/**
 * The way to a person's other accounts, for the account menu at the foot of the sidebar (board 1 ②③): its rows, and
 * whether something waits in another account, on a team's door here, or in an invitation. Somebody in no team finds only Create a team, and a server that keeps no
 * accounts adds no row at all.
 */
export function useAccountSwitcher(onNavigate?: () => void): { items: MenuItem[]; waitingElsewhere: boolean; waitingHere: boolean } {
  const { t } = useLocale();
  const accounts = useAccounts();
  const current = useCurrentAccount();
  const navigate = useNavigate();
  const switchTo = useSwitchAccount();
  const invites = useQuery({ ...myInvitesQuery(), enabled: accounts.length > 0 }).data ?? [];
  const asking = current?.joinRequests ?? 0;
  const visit = (path: string) => {
    onNavigate?.();
    navigate(path);
  };
  const go = (account: Account, path?: string) => {
    onNavigate?.();
    if (account.id !== current?.id) switchTo(account, path);
    else if (path) navigate(path);
  };
  const managed = accounts.filter((account) => account.kind === 'TEAM' && roleAtLeast(account.role, 'ADMIN'));
  const items: MenuItem[] = accounts.length === 0 ? [] : [
    ...(accounts.length > 1 ? accounts : []).map((account) => ({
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
          {waitingIn(account) > 0 && account.id !== current?.id && (
            <span className="tp-count needs-you" aria-label={`${waitingIn(account)} waiting on you`}>{waitingIn(account)}</span>
          )}
          {account.id === current?.id && <CheckOutlined className="account-menu-check" aria-label="This account" />}
        </span>
      ),
      onSelect: () => go(account),
    })),
    ...(accounts.length > 1 ? [{ type: 'separator' as const, key: 'accounts' }] : []),
    ...invites.map((invite) => ({
      key: `invite-${invite.id}`,
      className: 'account-menu-row',
      textValue: invite.teamName,
      icon: <AccountMark account={{ kind: 'TEAM', name: invite.teamName }} size={28} />,
      label: (
        <span className="account-menu-label">
          <span className="account-names">
            <span className="account-name">{t('settings.teamJoinAction', { team: invite.teamName })}</span>
            <span className="account-kind">{invite.invitedBy ? t('settings.teamInvitedBy', { name: invite.invitedBy }) : t('settings.teamInvitedYou')}</span>
          </span>
          <span className="account-dot" aria-hidden />
        </span>
      ),
      onSelect: () => visit(`/team-invite?id=${encodeURIComponent(invite.id)}`),
    })),
    ...(accounts.length > 1 ? [{
      key: 'waiting',
      label: asking > 0 ? (
        <span className="account-menu-label">
          <span className="account-names">Waiting on you</span>
          <span className="tp-count needs-you" aria-label={t('settings.teamAskCount', { count: asking })}>{asking}</span>
        </span>
      ) : 'Waiting on you',
      onSelect: () => visit(WAITING_PATH),
    }] : []),
    { key: 'create', icon: <PlusOutlined />, label: 'Create a team', onSelect: () => visit(NEW_TEAM_PATH) },
    ...managed.map((team) => ({ key: `manage-${team.id}`, label: `Manage ${team.name}…`, onSelect: () => go(team, TEAM_MEMBERS_PATH) })),
    ...(accounts.length > 1 ? [{ type: 'separator' as const, key: 'switcher' }] : []),
  ];
  return {
    items,
    waitingElsewhere: accounts.some((account) => account.id !== current?.id && waitingIn(account) > 0),
    // The sidebar shows what waits of this account's work, and neither of these.
    waitingHere: asking > 0 || invites.length > 0,
  };
}
