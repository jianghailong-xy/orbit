import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api';
import { AccountMark } from '../../components/accounts/AccountMark';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { Input } from '../../components/ui/Input';
import { refreshAccounts, useSwitchAccount } from '../../lib/accountLinks';
import type { Account } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { GET_STARTED_PATH } from '../../lib/teamSetup';
import { useGoBack } from '../../lib/useGoBack';
import { compatibleUuid } from '../../lib/uuid';
import './team.css';

/** Naming a team and being its owner (docs/team-onboarding-design.md §3). It opens on what a new team needs next. */
export function CreateTeamPage() {
  const { t } = useLocale();
  const [name, setName] = useState('');
  // One team however often it is sent: an answer that was lost is asked for again, not made again.
  const [key] = useState(() => compatibleUuid());
  const switchTo = useSwitchAccount();
  const goBack = useGoBack();
  const create = useMutation({
    mutationFn: async () => {
      const made = await api<Account>('/accounts', { method: 'POST', body: { name: name.trim(), key } });
      // Made, whatever the next read says: the answer itself is enough to open the team.
      await refreshAccounts().catch(() => {});
      return made;
    },
    onSuccess: (team) => switchTo(team, GET_STARTED_PATH),
  });
  return (
    <form className="team-page team-page-narrow" onSubmit={(event) => { event.preventDefault(); if (name.trim() && !create.isPending) create.mutate(); }}>
      <h1>{t('settings.teamCreateTitle')}</h1>
      <p className="team-page-lead">{t('settings.teamCreateLead')}</p>
      <Field id="team-name" label={t('settings.teamCreateName')}>
        {(control) => (
          <span className="team-name-field">
            {name.trim() ? <AccountMark account={{ kind: 'TEAM', name }} size={32} /> : <span className="team-mark-empty" aria-hidden />}
            <Input {...control} autoFocus value={name} maxLength={80} disabled={create.isPending} onChange={(event) => setName(event.target.value)} />
          </span>
        )}
      </Field>
      <div className="team-facts">
        <p>{t('settings.teamCreateOwnStays')}</p>
        <p>{t('settings.teamCreatePrivate')}</p>
      </div>
      {create.isError && <Alert type="error" title={t('settings.teamCreateFailed')} description={create.error.message} />}
      <div className="team-page-actions">
        <Button type="submit" variant="primary" disabled={!name.trim()} loading={create.isPending}>{t('settings.teamCreateAction')}</Button>
        <Button disabled={create.isPending} onClick={goBack}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
