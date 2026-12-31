import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { refreshAccounts } from '../../lib/accountLinks';
import { ROLE_LABEL } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { joinRequestsQuery, teamMembersQuery, teamRefusal, type JoinRequest } from '../../lib/teamAccount';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';

type Role = 'MEMBER' | 'VIEWER';
const ROLES = (['MEMBER', 'VIEWER'] as const).map((value) => ({ value, label: ROLE_LABEL[value] }));

/** The answer to somebody who asks to join: with which role they are let in, or not at all. The first answer counts. */
export function JoinRequestAnswer({ request }: { request: JoinRequest }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const message = useToast();
  const [role, setRole] = useState<Role>('MEMBER');
  const answer = useMutation({
    mutationFn: (what: 'approve' | 'decline') =>
      api(`/account/join-requests/${encodeURIComponent(request.id)}/${what}`, { method: 'POST', ...(what === 'approve' && { body: { role } }) }),
    onError: (error) => message.error(t('settings.teamAskAnswerFailed'), teamRefusal(error)),
    // Answered, by this person or by another: either way the list says what is left.
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: joinRequestsQuery().queryKey }),
      client.invalidateQueries({ queryKey: teamMembersQuery().queryKey }),
      refreshAccounts().catch(() => {}),
    ]),
  });
  return (
    <span className="team-person-controls">
      <Select<Role>
        aria-label={t('settings.teamAskRole', { email: request.email })}
        size="small"
        value={role}
        disabled={answer.isPending}
        options={ROLES}
        onValueChange={(next) => { if (next) setRole(next); }}
      />
      <Button size="small" disabled={answer.isPending} onClick={() => answer.mutate('decline')}>{t('settings.teamAskDecline')}</Button>
      <Button size="small" variant="primary" disabled={answer.isPending} onClick={() => answer.mutate('approve')}>{t('settings.teamAskLetIn')}</Button>
    </span>
  );
}
