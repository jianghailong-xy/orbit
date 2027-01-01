import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { copyText } from '../../lib/clipboard';
import { useLocale } from '../../lib/locale';
import { joinLinkQuery, teamRefusal } from '../../lib/teamAccount';
import { useToast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';

/**
 * The team's link and its Copy link, for an owner or admin (docs/team-onboarding-design.md §4). The link is made the
 * first time it is copied. `manage` adds replacing it and turning it off.
 */
export function JoinLink({ manage, primary, compact }: { manage?: boolean; primary?: boolean; compact?: boolean }) {
  const { t } = useLocale();
  const client = useQueryClient();
  const message = useToast();
  const [asking, setAsking] = useState<'replace' | 'end' | null>(null);
  const { queryKey } = joinLinkQuery();
  const link = useQuery(joinLinkQuery()).data?.link;
  const write = (options: { method: string; body?: object }) =>
    api<{ link: string | null }>('/account/join-link', options).then((made) => { client.setQueryData(queryKey, made); return made.link; });
  const copy = useMutation({
    mutationFn: async () => copyText(link ?? (await write({ method: 'POST', body: {} }))!),
    // Not copied, the link is on screen by now, to select or to press Copy link again.
    onSuccess: (copied) => (copied ? message.success(t('settings.teamInviteCopied')) : message.error(t('settings.teamInviteCopyFailed'))),
    onError: (error) => message.error(t('settings.teamLinkFailed'), teamRefusal(error)),
  });
  const confirm = asking && {
    title: t(asking === 'replace' ? 'settings.teamLinkReplaceTitle' : 'settings.teamLinkEndTitle'),
    description: t(asking === 'replace' ? 'settings.teamLinkReplaceText' : 'settings.teamLinkEndText'),
    confirmText: t(asking === 'replace' ? 'settings.teamLinkReplace' : 'settings.teamLinkEnd'),
    onConfirm: async () => {
      await write(asking === 'replace' ? { method: 'POST', body: { replace: true } } : { method: 'DELETE' });
    },
  };
  return (
    <div className={compact ? 'team-link team-link-compact' : 'team-link'}>
      {link && <span className="team-link-url">{link}</span>}
      <Button size={compact ? 'small' : undefined} variant={primary ? 'primary' : 'default'} loading={copy.isPending} disabled={link === undefined} onClick={() => copy.mutate()}>{t('settings.teamInviteCopy')}</Button>
      {manage && link && (
        <>
          <Button size={compact ? 'small' : undefined} onClick={() => setAsking('replace')}>{t('settings.teamLinkReplace')}</Button>
          <Button size={compact ? 'small' : undefined} onClick={() => setAsking('end')}>{t('settings.teamLinkEnd')}</Button>
        </>
      )}
      {confirm && <ConfirmDialog open {...confirm} onClose={() => setAsking(null)} />}
    </div>
  );
}
