import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Navigate } from 'react-router-dom';
import { api, ApiError } from '../../api';
import { JoinLink } from '../../components/accounts/JoinLink';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { MultiSelect } from '../../components/ui/MultiSelect';
import { Radio, RadioGroup } from '../../components/ui/Radio';
import { roleAtLeast, useTeam } from '../../lib/accounts';
import { copyText } from '../../lib/clipboard';
import { useLocale } from '../../lib/locale';
import { teamMembersQuery, teamRefusal } from '../../lib/teamAccount';
import { useToast } from '../../lib/toast';
import { useGoBack } from '../../lib/useGoBack';
import './team.css';

const SEPARATORS = [',', '，', ';', '；', ' ', '　', '\n', '\t'];
const ADDRESS = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
/** One address each, however it was typed or pasted: `Mei <MEI@acme.com>` gives `mei@acme.com`. */
const addressesOf = (entries: string[]) => [...new Set(entries.map((entry) => entry.replace(/^[<"'(]+|[>"')]+$/g, '').trim().toLowerCase()).filter(Boolean))];

/** Whether the next address would be refused the same way: the day's limit, the seats, or a server that did not answer. */
const stopsAll = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 403 || error.status === 429 || error.status >= 500 || error.code === 'TEAM_SEATS_FULL';

type Role = 'MEMBER' | 'VIEWER';
interface Outcome {
  sent: number;
  /** Invited, but Orbit could not email them: whoever invites sends the link. */
  links: Array<{ email: string; url: string }>;
  refused: Array<{ email: string; reason: string }>;
  stopped: string | null;
}
const NOTHING: Outcome = { sent: 0, links: [], refused: [], stopped: null };

/** Inviting several people by email (docs/team-onboarding-design.md §4). What was sent leaves the field; what was not stays, with why. */
export function InvitePage() {
  const { t } = useLocale();
  const team = useTeam();
  const client = useQueryClient();
  const message = useToast();
  const goBack = useGoBack();
  const [entered, setEntered] = useState<string[]>([]);
  const [typing, setTyping] = useState('');
  const [role, setRole] = useState<Role>('MEMBER');
  const [outcome, setOutcome] = useState(NOTHING);
  const all = addressesOf([...entered, typing]);
  const good = all.filter((email) => ADDRESS.test(email));
  const send = useMutation({
    mutationFn: async (emails: string[]) => {
      const now: Outcome = { sent: 0, links: [], refused: [], stopped: null };
      for (const email of emails) {
        try {
          const made = await api<{ emailQueued: boolean; link: string }>('/account/invites', { method: 'POST', body: { email, role } });
          if (made.emailQueued) now.sent += 1;
          else now.links.push({ email, url: made.link });
          setEntered((before) => before.filter((each) => each !== email));
        } catch (error) {
          if (stopsAll(error)) {
            now.stopped = teamRefusal(error);
            break;
          }
          now.refused.push({ email, reason: teamRefusal(error) });
        }
      }
      return now;
    },
    onSuccess: (now) => {
      // A link is shown this once, so one not copied yet stays.
      setOutcome((before) => ({ ...now, links: [...before.links.filter(({ email }) => !now.links.some((link) => link.email === email)), ...now.links] }));
      void client.invalidateQueries({ queryKey: teamMembersQuery().queryKey });
    },
  });
  if (!team || !roleAtLeast(team.role, 'ADMIN')) return <Navigate to="/" replace />;

  const change = (next: string[]) => {
    setEntered(addressesOf(next));
    setTyping('');
    setOutcome((before) => ({ ...NOTHING, links: before.links }));
  };
  const submit = () => {
    if (good.length === 0 || send.isPending) return;
    setEntered(all);
    setTyping('');
    setOutcome((before) => ({ ...NOTHING, links: before.links }));
    send.mutate(good);
  };
  const copy = (value: string) => void copyText(value).then((ok) => (ok ? message.success(t('settings.teamInviteCopied')) : message.error(t('settings.teamInviteCopyFailed'))));
  const errors = [
    ...addressesOf(entered).filter((email) => !ADDRESS.test(email)).map((email) => t('settings.teamInviteNotAddress', { email })),
    ...outcome.refused.map(({ email, reason }) => `${email}: ${reason}`),
    ...(outcome.stopped ? [outcome.stopped, t('settings.teamInviteNotSent', { count: good.length })] : []),
  ];
  const choices: Array<{ value: Role; title: string; text: string }> = [
    { value: 'MEMBER', title: t('settings.teamInviteMember'), text: t('settings.teamInviteMemberText') },
    { value: 'VIEWER', title: t('settings.teamInviteViewer'), text: t('settings.teamInviteViewerText') },
  ];
  return (
    <form className="team-page team-page-narrow" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <h1>{t('settings.teamInviteTitle', { team: team.name })}</h1>
      <section className="team-links" aria-labelledby="team-invite-link">
        <h2 id="team-invite-link">{t('settings.teamInviteByLink')}</h2>
        <p>{t('settings.teamLinkText')}</p>
        <JoinLink />
      </section>
      <h2>{t('settings.teamInviteByEmail')}</h2>
      <p className="team-page-lead">{t('settings.teamInviteLead')}</p>
      <div role="status">
        {outcome.sent > 0 && !send.isPending && <p className="team-invite-sent">{t('settings.teamInviteSent', { count: outcome.sent })}</p>}
      </div>
      {outcome.links.length > 0 && (
        <section className="team-links" aria-label={t('settings.teamInviteLinks')}>
          <p>{t('settings.teamInviteLinksText')}</p>
          <ul>
            {outcome.links.map(({ email, url }) => (
              <li key={email}>
                <span>{email}</span>
                <Button size="small" aria-label={t('settings.teamInviteCopyFor', { email })} onClick={() => copy(url)}>{t('settings.teamInviteCopy')}</Button>
              </li>
            ))}
          </ul>
          {outcome.links.length > 1 && (
            <Button size="small" onClick={() => copy(outcome.links.map(({ email, url }) => `${email}: ${url}`).join('\n'))}>{t('settings.teamInviteCopyAll')}</Button>
          )}
        </section>
      )}
      <Field id="team-invite-emails" label={t('settings.teamInviteEmails')} errors={errors} extra={t('settings.teamInviteEmailsHint')}>
        {(control) => (
          <MultiSelect
            {...control}
            mode="tags"
            className="team-invite-emails"
            options={[]}
            value={entered}
            onValueChange={change}
            searchValue={typing}
            onSearch={setTyping}
            tokenSeparators={SEPARATORS}
            open={false}
            showArrow={false}
            disabled={send.isPending}
          />
        )}
      </Field>
      <p className="team-choices-label" id="team-invite-role">{t('settings.teamInviteAs')}</p>
      <RadioGroup<Role> className="team-choices" aria-labelledby="team-invite-role" value={role} disabled={send.isPending} onValueChange={setRole}>
        {choices.map((choice) => (
          <Radio key={choice.value} value={choice.value} className="team-choice">
            <span className="team-choice-title">{choice.title}</span>
            <span className="team-choice-description">{choice.text}</span>
          </Radio>
        ))}
      </RadioGroup>
      <div className="team-page-actions">
        <Button type="submit" variant="primary" disabled={good.length === 0} loading={send.isPending}>{t('settings.teamInviteSend', { count: Math.max(good.length, 1) })}</Button>
        <Button disabled={send.isPending} onClick={goBack}>{t(outcome.sent > 0 || outcome.links.length > 0 ? 'common.done' : 'common.back')}</Button>
      </div>
    </form>
  );
}
